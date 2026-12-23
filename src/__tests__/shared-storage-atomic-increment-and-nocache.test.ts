import { describe, it, expect, vi, afterAll } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createSharedCloudStore, type FirestoreAdapter } from '../server/sharedCloudStore';
import { createExpressApp } from '../../server';
import { fetchApiNoStore, NO_STORE_HEADERS } from '../services/cloudSync';

/**
 * 模擬外部共用 Firestore 資料庫（支援真實語意之 FieldValue.increment、setDoc merge、writeBatch 與 runTransaction 樂觀鎖重試）
 * 用於驗證多個完全隔離的 Cloud Run 容器實例 (Instance A / B / C) 同時讀寫時：
 * 1. 所有實例讀寫同一份外部共用資料（即使各自容器磁碟隔離，數字也絕不跳動）
 * 2. 數值欄位更新透過資料庫內建原子 `increment(...)` 執行，高併發同時加總絕不漏加或覆寫
 * 3. 容器內無 `serverDbCache` 全域記憶體快取，且所有 `/api/*` 回應皆關閉 ETag 並帶有 `Cache-Control: no-store`
 */
function createSimulatedSharedFirestore(jitterMs: [number, number] = [2, 12]): {
  adapter: FirestoreAdapter;
  rawDocs: Map<string, { data: any; version: number }>;
  stats: { incrementOpsCount: number; txRetries: number };
} {
  const rawDocs = new Map<string, { data: any; version: number }>();
  const stats = { incrementOpsCount: 0, txRetries: 0 };

  const sleep = () =>
    new Promise(r => setTimeout(r, jitterMs[0] + Math.random() * (jitterMs[1] - jitterMs[0])));
  const isPlainObj = (v: any): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const isIncSentinel = (v: any): v is { __op: 'firestore_increment'; delta: number } =>
    isPlainObj(v) && v.__op === 'firestore_increment' && typeof v.delta === 'number';
  const deepClone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  function materializeFresh(input: any): any {
    if (isIncSentinel(input)) {
      stats.incrementOpsCount++;
      return input.delta;
    }
    if (!isPlainObj(input)) return deepClone(input);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = materializeFresh(v);
    }
    return out;
  }

  function applyMergeWithIncrement(existing: any, patch: any): any {
    const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (isIncSentinel(v)) {
        stats.incrementOpsCount++;
        const prevNum = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
        out[k] = prevNum + v.delta;
      } else if (isPlainObj(v) && isPlainObj(out[k])) {
        out[k] = applyMergeWithIncrement(out[k], v);
      } else {
        out[k] = materializeFresh(v);
      }
    }
    return out;
  }

  function readSnap(docPath: string) {
    const rec = rawDocs.get(docPath);
    return {
      id: docPath.split('/').pop() || '',
      exists: () => Boolean(rec),
      data: () => deepClone(rec?.data)
    };
  }

  function writeSnap(docPath: string, payload: any, merge: boolean) {
    const rec = rawDocs.get(docPath);
    const nextData = merge && rec ? applyMergeWithIncrement(rec.data, payload) : materializeFresh(payload);
    rawDocs.set(docPath, {
      data: nextData,
      version: (rec?.version || 0) + 1
    });
  }

  const adapter: FirestoreAdapter = {
    db: { __sharedDbId: 'ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee' },
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'firestore_increment', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => {
      await sleep();
      return readSnap(ref.path);
    }) as any,
    getDocFromServer: (async (ref: any) => {
      await sleep();
      return readSnap(ref.path);
    }) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => {
      await sleep();
      writeSnap(ref.path, data, Boolean(opt?.merge));
    }) as any,
    writeBatch: (() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => {
          const cloned = deepClone(data);
          ops.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
        },
        delete: (ref: any) => {
          ops.push(() => rawDocs.delete(ref.path));
        },
        commit: async () => {
          await sleep();
          ops.forEach(fn => fn());
        }
      };
    }) as any,
    runTransaction: (async (_db: any, updateFn: (tx: any) => Promise<any>) => {
      for (let attempt = 0; attempt < 30; attempt++) {
        const readVersions = new Map<string, number>();
        const stagedOps: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => {
            await sleep();
            readVersions.set(ref.path, rawDocs.get(ref.path)?.version || 0);
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            const cloned = deepClone(data);
            stagedOps.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
            return tx;
          },
          update: (ref: any, data: any) => {
            const cloned = deepClone(data);
            stagedOps.push(() => writeSnap(ref.path, cloned, true));
            return tx;
          },
          delete: (ref: any) => {
            stagedOps.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };

        const res = await updateFn(tx);
        await sleep();
        let hasConflict = false;
        for (const [docPath, seenVer] of readVersions.entries()) {
          if ((rawDocs.get(docPath)?.version || 0) !== seenVer) {
            hasConflict = true;
            break;
          }
        }
        if (!hasConflict) {
          stagedOps.forEach(fn => fn());
          return res;
        }
        stats.txRetries++;
        await sleep();
      }
      throw new Error('Transaction max retries exceeded');
    }) as any
  };

  return { adapter, rawDocs, stats };
}

async function startEphemeralServer(app: ReturnType<typeof createExpressApp>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-multi-instance-test-'));
afterAll(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
});

describe('多執行個體外部共用儲存、原子 increment 操作與防快取架構驗證', () => {
  it('1. 外部共用儲存空間與無全域記憶體快取：3 個隔離容器實例讀寫同一份 Firestore，數字絕不跳動或退回舊快取', async () => {
    const sharedFs = createSimulatedSharedFirestore([1, 5]);

    // 模擬 3 台完全獨立的 Cloud Run 執行個體（各自擁有隔離的本機檔案路徑，不共用任何記憶體變數）
    const storeA = createSharedCloudStore({
      instanceId: 'cloudrun-instance-A',
      dbFilePath: path.join(tempDir, 'isolated-a.json'),
      firestoreAdapter: sharedFs.adapter
    });
    const storeB = createSharedCloudStore({
      instanceId: 'cloudrun-instance-B',
      dbFilePath: path.join(tempDir, 'isolated-b.json'),
      firestoreAdapter: sharedFs.adapter
    });
    const storeC = createSharedCloudStore({
      instanceId: 'cloudrun-instance-C',
      dbFilePath: path.join(tempDir, 'isolated-c.json'),
      firestoreAdapter: sharedFs.adapter
    });

    const srvA = await startEphemeralServer(createExpressApp(storeA));
    const srvB = await startEphemeralServer(createExpressApp(storeB));
    const srvC = await startEphemeralServer(createExpressApp(storeC));

    try {
      // Step 1: 請求落在 Instance A 寫入朝富店商品庫存 (24 本 + 635 張)
      const initPost = await fetch(`${srvA.baseUrl}/api/sync/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'pos-chaofu-1',
          payload: [
            {
              id: 'scratch-200-5172',
              gameNo: '5172',
              name: '猜拳高手',
              denomination: 200,
              ticketsPerBook: 100,
              stockHQ: { books: 10, looseTickets: 0 },
              stockBranchA: { books: 24, looseTickets: 635 },
              stockBranchB: { books: 0, looseTickets: 0 },
              stockBranchC: { books: 0, looseTickets: 0 },
              updatedAt: '2026-12-02T08:00:00.000Z'
            }
          ]
        })
      });
      expect(initPost.ok).toBe(true);

      // Step 2: 下一個請求被負載平衡器路由至從未寫入過的 Instance B 與 Instance C，必須立即讀出 24 本 + 635 張
      const readB1 = await (await fetch(`${srvB.baseUrl}/api/sync/products`)).json();
      const readC1 = await (await fetch(`${srvC.baseUrl}/api/sync/products`)).json();
      expect(readB1.storageBackend).toBe('firestore_shared');
      expect(readB1.payload[0].stockBranchA).toEqual({ books: 24, looseTickets: 635 });
      expect(readC1.payload[0].stockBranchA).toEqual({ books: 24, looseTickets: 635 });

      // Step 3: 請求落在 Instance B 執行 POS 原子扣庫 (-5 張)，隨後立刻從 Instance A 與 Instance C 讀取，不得出現舊快取 635 張跳動！
      const saleOnB = await fetch(`${srvB.baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'pos-chaofu-2',
          saleId: 'sale-test-001',
          stockDeltas: [
            {
              productId: 'scratch-200-5172',
              stockKey: 'stockBranchA',
              dBooks: 0,
              dLoose: -5,
              dOpened: 0,
              ticketsPerBook: 100
            }
          ]
        })
      });
      expect(saleOnB.ok).toBe(true);

      // 連續輪詢 A -> B -> C -> A 驗證零數字跳動
      for (const targetUrl of [srvA.baseUrl, srvB.baseUrl, srvC.baseUrl, srvA.baseUrl]) {
        const snap = await (await fetch(`${targetUrl}/api/sync/products`)).json();
        expect(snap.payload[0].stockBranchA).toEqual({ books: 24, looseTickets: 630 });
      }
    } finally {
      await Promise.all([srvA.close(), srvB.close(), srvC.close()]);
    }
  });

  it('2. 原子操作避免覆寫：30 筆跨實例同時遞增同一計數器與多筆並發庫存加減，均使用 Firestore increment 零覆寫', async () => {
    const sharedFs = createSimulatedSharedFirestore([2, 15]);

    const stores = ['inst-1', 'inst-2', 'inst-3'].map(id =>
      createSharedCloudStore({
        instanceId: id,
        dbFilePath: path.join(tempDir, `${id}.json`),
        firestoreAdapter: sharedFs.adapter
      })
    );
    const servers = await Promise.all(stores.map(s => startEphemeralServer(createExpressApp(s))));

    try {
      // (A) 30 個並行請求同時散落至 3 台伺服器更新同一個計數器 `daily_pos_seq`
      const parallelCount = 30;
      const counterResponses = await Promise.all(
        Array.from({ length: parallelCount }, (_, idx) => {
          const target = servers[idx % servers.length].baseUrl;
          return fetch(`${target}/api/sync/counter/increment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              counterKey: 'daily_pos_seq',
              delta: 1,
              clientId: `terminal_${idx}`
            })
          }).then(r => r.json());
        })
      );

      expect(counterResponses.every(r => r.ok)).toBe(true);
      const finalCounterDoc = sharedFs.rawDocs.get('scratch_lottery_store/scratch_atomic_counters_v1')?.data;
      expect(finalCounterDoc?.payload?.daily_pos_seq).toBe(30);
      expect(sharedFs.stats.incrementOpsCount).toBeGreaterThanOrEqual(30);

      // (B) 先初始化一款庫存為 10 本 + 50 張的商品，再由 3 台容器同時發送 6 筆庫存異動（進貨 +2 本、散張入庫 +20 張、4 台收銀各賣 -5 張）
      await fetch(`${servers[0].baseUrl}/api/sync/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'seed-hq',
          payload: [
            {
              id: 'prod-atomic-100',
              gameNo: '5301',
              name: '原子併發測試彩券',
              denomination: 100,
              ticketsPerBook: 100,
              stockHQ: { books: 0, looseTickets: 0 },
              stockBranchA: { books: 10, looseTickets: 50 },
              stockBranchB: { books: 0, looseTickets: 0 },
              stockBranchC: { books: 0, looseTickets: 0 },
              openedBooksCount: 0,
              updatedAt: '2026-12-02T09:00:00.000Z'
            }
          ]
        })
      });
      // Seed normalized doc baseline so we also verify /scratch_products_v1/prod-atomic-100 atomic increment
      await sharedFs.adapter.setDoc(
        sharedFs.adapter.doc(sharedFs.adapter.db, 'scratch_products_v1', 'prod-atomic-100'),
        {
          id: 'prod-atomic-100',
          gameNo: '5301',
          name: '原子併發測試彩券',
          denomination: 100,
          ticketsPerBook: 100,
          stockBranchA: { books: 10, looseTickets: 50 },
          openedBooksCount: 0
        },
        { merge: true }
      );

      const concurrentDeltas = [
        { saleId: 'op-inbound-books', dBooks: +2, dLoose: 0 },
        { saleId: 'op-inbound-loose', dBooks: 0, dLoose: +20 },
        { saleId: 'op-pos-1', dBooks: 0, dLoose: -5 },
        { saleId: 'op-pos-2', dBooks: 0, dLoose: -5 },
        { saleId: 'op-pos-3', dBooks: 0, dLoose: -5 },
        { saleId: 'op-pos-4', dBooks: 0, dLoose: -5 }
      ];

      await Promise.all(
        concurrentDeltas.map((op, i) =>
          fetch(`${servers[i % servers.length].baseUrl}/api/sync/atomic-transaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId: `worker-${i}`,
              saleId: op.saleId,
              stockDeltas: [
                {
                  productId: 'prod-atomic-100',
                  stockKey: 'stockBranchA',
                  dBooks: op.dBooks,
                  dLoose: op.dLoose,
                  dOpened: 0,
                  ticketsPerBook: 100
                }
              ]
            })
          })
        )
      );

      // 預期結果：books = 10 + 2 = 12 本，looseTickets = 50 + 20 - 20 = 50 張
      const checkRes = await (await fetch(`${servers[2].baseUrl}/api/sync/products`)).json();
      expect(checkRes.payload[0].stockBranchA).toEqual({ books: 12, looseTickets: 50 });

      const normalizedDoc = sharedFs.rawDocs.get('scratch_products_v1/prod-atomic-100')?.data;
      expect(normalizedDoc?.stockBranchA).toEqual({ books: 12, looseTickets: 50 });
      expect(normalizedDoc?._rev).toBe(6);

      // 重送相同 saleId 具備冪等保護，不會重複扣庫
      await fetch(`${servers[1].baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'worker-retry',
          saleId: 'op-pos-1',
          stockDeltas: [
            {
              productId: 'prod-atomic-100',
              stockKey: 'stockBranchA',
              dBooks: 0,
              dLoose: -5,
              dOpened: 0,
              ticketsPerBook: 100
            }
          ]
        })
      });
      const afterRetry = await (await fetch(`${servers[0].baseUrl}/api/sync/products`)).json();
      expect(afterRetry.payload[0].stockBranchA).toEqual({ books: 12, looseTickets: 50 });
    } finally {
      await Promise.all(servers.map(s => s.close()));
    }
  });

  it('3. 跨容器共享掃描防重刷鎖與原子統計 + 檢查 API 防 CDN／瀏覽器快取標頭 (Cache-Control: no-store & ETag disabled)', async () => {
    const sharedFs = createSimulatedSharedFirestore([1, 4]);
    const store1 = createSharedCloudStore({
      instanceId: 'scan-inst-1',
      dbFilePath: path.join(tempDir, 'scan-1.json'),
      firestoreAdapter: sharedFs.adapter
    });
    const store2 = createSharedCloudStore({
      instanceId: 'scan-inst-2',
      dbFilePath: path.join(tempDir, 'scan-2.json'),
      firestoreAdapter: sharedFs.adapter
    });

    const srv1 = await startEphemeralServer(createExpressApp(store1));
    const srv2 = await startEphemeralServer(createExpressApp(store2));

    try {
      // 驗證所有關鍵端點皆停用 ETag 並強制輸出防 CDN / 瀏覽器快取標頭
      for (const endpoint of ['/api/health', '/api/sync/version', '/api/sync/products', '/api/scan/datamatrix/status']) {
        const res = await fetch(`${srv1.baseUrl}${endpoint}`, {
          headers: { 'If-None-Match': '"stale-etag-value"' }
        });
        expect(res.status).toBe(200); // 絕不回傳 304 Not Modified
        expect(res.headers.get('etag')).toBeNull();
        const cc = res.headers.get('cache-control') || '';
        expect(cc).toContain('no-store');
        expect(cc).toContain('no-cache');
        expect(cc).toContain('must-revalidate');
        expect(cc).toContain('max-age=0');
        expect(res.headers.get('pragma')).toBe('no-cache');
        expect(res.headers.get('surrogate-control')).toBe('no-store');
        expect(res.headers.get('cdn-cache-control')).toBe('no-store');
      }

      // 驗證跨實例防重刷：第 1 次刷在 Instance 1 通過 (200)，50ms 內第 2 次刷在 Instance 2 立即攔截 (429)！
      const scan1 = await fetch(`${srv1.baseUrl}/api/scan/datamatrix`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workstation: 'WS-CHAOFU-01',
          barcode: '517201-008',
          storePlace: '朝富店',
          storeId: 'BRANCH_A',
          lockWindowMs: 1500
        })
      });
      expect(scan1.status).toBe(200);

      const scan2OnOtherContainer = await fetch(`${srv2.baseUrl}/api/scan/datamatrix`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workstation: 'WS-CHAOFU-01',
          barcode: '517201-008',
          storePlace: '朝富店',
          storeId: 'BRANCH_A',
          lockWindowMs: 1500
        })
      });
      expect(scan2OnOtherContainer.status).toBe(429);
      const scan2Json = await scan2OnOtherContainer.json();
      expect(scan2Json.isDuplicateBlocked).toBe(true);

      // 驗證工作站統計計數由 Firestore increment(1) 原子累加，跨容器查詢完全一致
      const statusFromInst1 = await (await fetch(`${srv1.baseUrl}/api/scan/datamatrix/status`)).json();
      const ws = statusFromInst1.workstations.find((w: any) => w.workstation === 'WS-CHAOFU-01');
      expect(ws?.totalScans).toBe(1);
      expect(ws?.blockedDuplicates).toBe(1);

      // 驗證內建穩定度自我診斷端點 (/api/system/test-stability) 全數 PASS
      const stabilityRes = await fetch(`${srv2.baseUrl}/api/system/test-stability`, { method: 'POST' });
      const stabilityJson = await stabilityRes.json();
      expect(stabilityJson.ok).toBe(true);
      expect(stabilityJson.overallStatus).toBe('HEALTHY');
    } finally {
      await Promise.all([srv1.close(), srv2.close()]);
    }
  });

  it('4. 前端 fetchApiNoStore 請求輔助器強制附帶 cache: "no-store" 與防快取標頭，避免瀏覽器快取舊 API 回應', async () => {
    const spy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const origFetch = globalThis.fetch;
    globalThis.fetch = spy as any;
    try {
      await fetchApiNoStore('/api/sync/version', { headers: { Accept: 'application/json' } });
      expect(spy).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = spy.mock.calls[0];
      expect(calledUrl).toBe('/api/sync/version');
      expect(calledInit.cache).toBe('no-store');
      expect(calledInit.headers['Cache-Control']).toBe(NO_STORE_HEADERS['Cache-Control']);
      expect(calledInit.headers.Pragma).toBe('no-cache');
      expect(calledInit.headers.Accept).toBe('application/json');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

it('isolated HTTP load: concurrent counter writes and inventory reads', async () => {
  const shared = createSimulatedSharedFirestore([1, 4]);
  const servers: Awaited<ReturnType<typeof startEphemeralServer>>[] = [];
  const counterKey = 'load_counter';
  const item = { id: 'load-product', name: 'Load fixture', stockHQ: { books: 7, looseTickets: 3 } };
  const post = (base: string, endpoint: string, body: unknown) => fetch(base + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
  });
  try {
    for (let i = 0; i < 3; i++) {
      const store = createSharedCloudStore({ instanceId: 'load-' + i, firestoreAdapter: shared.adapter, dbFilePath: path.join(tempDir, 'load-' + i + '.json') });
      servers.push(await startEphemeralServer(createExpressApp(store)));
    }
    const seed = await post(servers[0].baseUrl, '/api/sync/products', { payload: [item], clientId: 'load-seed' });
    expect(seed.ok).toBe(true);
    await seed.json();
    let expected = 0;
    for (const concurrency of [1, 8, 24]) {
      const samples: number[] = [];
      let failures = 0;
      const start = performance.now();
      await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
        for (let i = 0; i < 8; i++) {
          const base = servers[(worker + i) % servers.length].baseUrl;
          const began = performance.now();
          try {
            const write = i % 2 === 0;
            const res = write ? await post(base, '/api/sync/counter/increment', { counterKey, delta: 1 }) : await fetch(base + '/api/sync/products', { signal: AbortSignal.timeout(5000) });
            const json = await res.json();
            if (!res.ok || !json.ok || (!write && (json.storageBackend !== 'firestore_shared' || json.payload?.find((p: any) => p.id === item.id)?.stockHQ?.books !== 7))) failures++;
          } catch { failures++; }
          samples.push(performance.now() - began);
        }
      }));
      const elapsed = performance.now() - start;
      samples.sort((a, b) => a - b);
      console.log(JSON.stringify({ concurrency, requests: samples.length, failures, requestsPerSecond: Math.round(samples.length * 1000 / elapsed), p95Ms: Math.ceil(samples[Math.ceil(samples.length * 0.95) - 1]) }));
      expect(failures).toBe(0);
      expected += concurrency * 4;
      for (const server of servers) {
        const check = await post(server.baseUrl, '/api/sync/counter/increment', { counterKey, delta: 0 });
        expect(check.ok).toBe(true);
        expect((await check.json()).value).toBe(expected);
      }
    }
  } finally { await Promise.all(servers.map(s => s.close())); }
}, 90000);

it('retries incomplete archived sales without publishing a partial list', async () => {
  const shared = createSimulatedSharedFirestore([0, 1]);
  const store = createSharedCloudStore({ firestoreAdapter: shared.adapter, dbFilePath: path.join(tempDir, 'archive-test.json') });
  const prefix = 'scratch_lottery_store/';
  const chunkId = 'scratch_sales_v1__arc_1';
  shared.rawDocs.set(prefix + 'scratch_sales_v1', { version: 1, data: { payload: [{ id: 'recent' }], archives: [chunkId] } });
  vi.stubEnv('K_SERVICE', 'archive-test');
  try {
    await expect(store.getSingleDoc('sales')).rejects.toThrow();
    shared.rawDocs.set(prefix + chunkId, { version: 1, data: { payload: [{ id: 'old' }, { id: 'recent' }] } });
    const recovered = await store.getSingleDoc('sales');
    expect(recovered.storageBackend).toBe('firestore_shared');
    expect(recovered.payload.map((sale: any) => sale.id).sort()).toEqual(['old', 'recent']);
  } finally { vi.unstubAllEnvs(); }
});
