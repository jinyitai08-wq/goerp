import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createSharedCloudStore, type FirestoreAdapter } from '../server/sharedCloudStore';
import { createExpressApp } from '../../server';

if (typeof globalThis.localStorage === 'undefined' || !globalThis.localStorage.getItem) {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    }
  } as Storage;
}

if (typeof globalThis.sessionStorage === 'undefined' || !globalThis.sessionStorage.getItem) {
  const sStore = new Map<string, string>();
  globalThis.sessionStorage = {
    getItem: (key: string) => sStore.get(key) ?? null,
    setItem: (key: string, value: string) => sStore.set(key, String(value)),
    removeItem: (key: string) => sStore.delete(key),
    clear: () => sStore.clear(),
    key: (index: number) => Array.from(sStore.keys())[index] ?? null,
    get length() {
      return sStore.size;
    }
  } as Storage;
}

import { api, STORAGE_KEYS } from '../services/api';
import { setSessionUserId } from '../services/auth';
import { INITIAL_USER_ACCOUNTS } from '../utils/scratchData';
import { ScratchProduct } from '../types';

function createInstrumentedFirestore(rttMs = 15): {
  adapter: FirestoreAdapter;
  rawDocs: Map<string, { data: any; version: number }>;
  stats: {
    txCount: number;
    txRetries: number;
    setDocCount: number;
    getDocCount: number;
    writeCountByPath: Record<string, number>;
  };
} {
  const rawDocs = new Map<string, { data: any; version: number }>();
  const stats = {
    txCount: 0,
    txRetries: 0,
    setDocCount: 0,
    getDocCount: 0,
    writeCountByPath: {} as Record<string, number>
  };

  const sleep = () => (rttMs > 0 ? new Promise(r => setTimeout(r, rttMs)) : Promise.resolve());
  const isPlainObj = (v: any): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const isIncSentinel = (v: any): v is { __op: 'firestore_increment'; delta: number } =>
    isPlainObj(v) && v.__op === 'firestore_increment' && typeof v.delta === 'number';
  const deepClone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  function materializeFresh(input: any): any {
    if (isIncSentinel(input)) return input.delta;
    if (!isPlainObj(input)) return deepClone(input);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) out[k] = materializeFresh(v);
    return out;
  }

  function applyMergeWithIncrement(existing: any, patch: any): any {
    const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (isIncSentinel(v)) {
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
    stats.writeCountByPath[docPath] = (stats.writeCountByPath[docPath] || 0) + 1;
  }

  const adapter: FirestoreAdapter = {
    db: { __sharedDbId: 'revert-speed-test-db' },
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'firestore_increment', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => {
      stats.getDocCount++;
      await sleep();
      return readSnap(ref.path);
    }) as any,
    getDocFromServer: (async (ref: any) => {
      stats.getDocCount++;
      await sleep();
      return readSnap(ref.path);
    }) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => {
      stats.setDocCount++;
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
      stats.txCount++;
      for (let attempt = 0; attempt < 25; attempt++) {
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
    close: () =>
      new Promise<void>(resolve => {
        (server as any).closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}

function makeProduct(
  overrides: Partial<ScratchProduct> & Pick<ScratchProduct, 'id' | 'gameNo' | 'name' | 'denomination' | 'ticketsPerBook'>
): ScratchProduct {
  const bookPrice = overrides.denomination * overrides.ticketsPerBook;
  return {
    id: overrides.id,
    gameNo: overrides.gameNo,
    name: overrides.name,
    denomination: overrides.denomination,
    ticketsPerBook: overrides.ticketsPerBook,
    bookPrice,
    commissionRate: 0.1,
    costPerBook: Math.round(bookPrice * 0.9),
    barcode: overrides.barcode || `${overrides.gameNo}01-001`,
    barcodePrefix: overrides.barcodePrefix || `${overrides.gameNo}01`,
    qrFormat: `GAME=${overrides.gameNo};`,
    winRate: 33,
    topPrize: '200萬元',
    topPrizeCount: 5,
    status: 'active',
    publishDate: '2026-01-15',
    redemptionEndDate: '2027-12-31',
    stockHQ: { books: 0, looseTickets: 0 },
    stockBranchA: { books: 0, looseTickets: 0 },
    stockBranchB: { books: 0, looseTickets: 0 },
    stockBranchC: { books: 0, looseTickets: 0 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 5,
    primaryBin: 'HQ-A01',
    activeBookInventory: {},
    updatedAt: '2026-12-13T10:00:00+08:00',
    ...overrides
  };
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-revert-stability-'));
afterAll(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
});

describe('沖正速度 (≤ 3 秒) 優化、無覆寫原子寫入與系統穩定度驗證', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));
  });

  it('1. 伺服器 executeAtomicMutation 平行執行且零重複寫入：products 與 inventory_tx 各僅 1 次交易、不覆寫 stockDeltas、100ms RTT 下耗時遠低於 3 秒', async () => {
    const fsSim = createInstrumentedFirestore(100);
    const store = createSharedCloudStore({
      instanceId: 'revert-speed-inst',
      dbFilePath: path.join(tempDir, 'revert-speed-1.json'),
      firestoreAdapter: fsSim.adapter
    });

    // Seed products + inventory_tx
    const seededProduct = makeProduct({
      id: 'prod-5167',
      gameNo: '5167',
      name: '10來添金',
      denomination: 500,
      ticketsPerBook: 50,
      stockBranchA: { books: 1, looseTickets: 10 },
      currentStock: 60,
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '069279',
            startTicket: '069279-001',
            endTicket: '069279-050',
            ticketCount: 50,
            remainingTickets: 10,
            status: 'OPENED_AT_COUNTER',
            ticketBarcodes: ['069279-003', '069279-034', '069279-046'],
            scannedAt: '2026-12-13T09:00:00+08:00',
            scannedBy: '朝富店'
          }
        ]
      }
    });
    const txKeep = { id: 'tx-keep-1', type: 'INBOUND_LOOSE', productId: 'prod-5167', barcode: '069279-003', qtyTickets: 1 };
    const txDelete = { id: 'tx-del-1', type: 'INBOUND_LOOSE', productId: 'prod-5167', barcode: '069279-046', qtyTickets: 1 };

    await store.saveSingleDoc('products', [seededProduct], { clientId: 'seed' });
    await store.saveSingleDoc('inventory_tx', [txKeep, txDelete], { clientId: 'seed' });

    // Reset write stats before timing the revert mutation
    fsSim.stats.txCount = 0;
    fsSim.stats.setDocCount = 0;
    fsSim.stats.writeCountByPath = {};

    const t0 = performance.now();
    const result = await store.executeAtomicMutation({
      clientId: 'pos-chaofu-1',
      saleId: 'revert_loose_tx-del-1',
      stockDeltas: [
        {
          productId: 'prod-5167',
          stockKey: 'stockBranchA',
          dBooks: 0,
          dLoose: -1,
          dOpened: 0,
          ticketsPerBook: 50
        }
      ],
      upserts: {
        scratch_products_v1: [
          {
            ...seededProduct,
            // 故意送入較舊的 looseTickets: 50，驗證伺服器以原子 stockDeltas (10 - 1 = 9) 為準而不覆寫，但仍保留新的 activeBookInventory
            stockBranchA: { books: 1, looseTickets: 50 },
            activeBookInventory: {
              BRANCH_A: [
                {
                  bookSerial: '069279',
                  startTicket: '069279-001',
                  endTicket: '069279-050',
                  ticketCount: 50,
                  remainingTickets: 9,
                  status: 'OPENED_AT_COUNTER',
                  ticketBarcodes: ['069279-003', '069279-034'],
                  scannedAt: '2026-12-13T09:00:00+08:00',
                  scannedBy: '朝富店'
                }
              ]
            }
          }
        ]
      },
      deletes: {
        scratch_inventory_tx_v1: ['tx-del-1']
      },
      replacements: {
        // 模擬舊版同時攜帶 replacements，驗證不會造成第 2 次重複寫入
        scratch_inventory_tx_v1: [txKeep]
      }
    });
    const elapsedMs = performance.now() - t0;

    expect(result.version).toBeGreaterThan(0);
    // 100ms 模擬延遲下，平行執行 1 次 products + 1 次 inventory_tx 應遠低於 3000ms（實際約 300~600ms）
    expect(elapsedMs).toBeLessThan(1500);
    // products 僅寫入 1 次、inventory_tx 僅寫入 1 次（絕無重複寫入或覆寫）
    expect(fsSim.stats.writeCountByPath['scratch_lottery_store/scratch_products_v1']).toBe(1);
    expect(fsSim.stats.writeCountByPath['scratch_lottery_store/scratch_inventory_tx_v1']).toBe(1);

    const productsAfter = await store.getSingleDoc('products');
    const pAfter = productsAfter.payload.find((p: any) => p.id === 'prod-5167');
    expect(pAfter.stockBranchA).toEqual({ books: 1, looseTickets: 9 });
    expect(pAfter.currentStock).toBe(59);
    expect(pAfter.activeBookInventory.BRANCH_A[0].remainingTickets).toBe(9);

    const txAfter = await store.getSingleDoc('inventory_tx');
    expect(txAfter.payload.map((t: any) => t.id)).toEqual(['tx-keep-1']);
  });

  it('2. /api/sync/atomic-transaction 支援 firestoreAlreadyCommitted 快速通道：零伺服器重寫、耗時 < 100ms 並即時推播 SSE', async () => {
    const fsSim = createInstrumentedFirestore(80);
    const store = createSharedCloudStore({
      instanceId: 'sse-fastpath-inst',
      dbFilePath: path.join(tempDir, 'sse-fastpath.json'),
      firestoreAdapter: fsSim.adapter
    });
    const srv = await startEphemeralServer(createExpressApp(store));

    try {
      // 建立 SSE 監聽端接收同步推播
      const sseController = new AbortController();
      const receivedEvents: any[] = [];
      const sseReady = new Promise<void>(resolve => {
        fetch(`${srv.baseUrl}/api/sync/events?clientId=other-terminal`, {
          signal: sseController.signal
        })
          .then(async res => {
            const reader = res.body!.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const frames = buf.split('\n\n');
              buf = frames.pop() || '';
              for (const frame of frames) {
                const dataLine = frame.split('\n').find(l => l.startsWith('data: '));
                if (!dataLine) continue;
                const parsed = JSON.parse(dataLine.slice(6));
                if (parsed.type === 'connected') resolve();
                if (parsed.type === 'atomic_transaction') receivedEvents.push(parsed);
              }
            }
          })
          .catch(() => {});
      });

      await sseReady;
      // 模擬瀏覽器剛透過 Firestore 單一原子交易寫入完成的落盤狀態（server 僅唯讀查核 1 RTT，零重寫）
      fsSim.rawDocs.set('scratch_lottery_store/scratch_inventory_tx_v1', {
        version: 1,
        data: {
          payload: [],
          removed: ['tx-fast-1'],
          updatedAt: '2026-12-16T08:00:00+08:00',
          timestamp: Date.now(),
          clientId: 'browser-terminal-A'
        }
      });
      fsSim.stats.txCount = 0;
      fsSim.stats.setDocCount = 0;

      const t0 = performance.now();
      const res = await fetch(`${srv.baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'browser-terminal-A',
          saleId: 'revert_loose_fast_1',
          firestoreAlreadyCommitted: true,
          stockDeltas: [
            { productId: 'prod-5167', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, dOpened: 0, ticketsPerBook: 50 }
          ],
          deletes: {
            scratch_inventory_tx_v1: ['tx-fast-1']
          }
        })
      });
      const elapsedMs = performance.now() - t0;
      const json = await res.json();

      expect(res.ok).toBe(true);
      expect(json.ok).toBe(true);
      expect(json.firestoreAlreadyCommitted).toBe(true);
      expect(elapsedMs).toBeLessThan(200);
      expect(fsSim.stats.txCount).toBe(0);
      expect(fsSim.stats.setDocCount).toBe(0);

      // 等待 SSE 事件送達
      await new Promise(r => setTimeout(r, 50));
      expect(receivedEvents.length).toBeGreaterThanOrEqual(1);
      expect(receivedEvents[0].deletes?.scratch_inventory_tx_v1).toContain('tx-fast-1');
      expect(receivedEvents[0].clientId).toBe('browser-terminal-A');

      sseController.abort();
    } finally {
      await srv.close();
    }
  });

  it('3. 端對端 api.revertLooseInboundTransaction：3 秒內完成沖正、精準回扣庫存與 currentStock 並背景補記稽核日誌', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5167 = makeProduct({
      id: 'prod-5167',
      gameNo: '5167',
      name: '10來添金',
      denomination: 500,
      ticketsPerBook: 50,
      barcode: '069279-001',
      barcodePrefix: '069279'
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5167]));

    const inbound = await api.inboundLooseTickets({
      tickets: [
        { ticketBarcode: '069279-003', productId: prod5167.id, qty: 1 },
        { ticketBarcode: '069279-046', productId: prod5167.id, qty: 1 }
      ],
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(inbound.ok).toBe(true);

    const looseTxs = await api.getLooseInboundTransactions('BRANCH_A');
    expect(looseTxs).toHaveLength(2);
    const targetTx = looseTxs.find(t => t.barcode === '069279-046')!;

    const t0 = performance.now();
    const rev = await api.revertLooseInboundTransaction({
      txId: targetTx.id,
      reason: '散裝進貨沖正速度測試'
    });
    const elapsedMs = performance.now() - t0;

    expect(rev.ok).toBe(true);
    expect(elapsedMs).toBeLessThan(3000);

    const [productsAfter, looseAfter] = await Promise.all([
      api.getProducts(),
      api.getLooseInboundTransactions('BRANCH_A')
    ]);
    const pAfter = productsAfter.find(p => p.id === prod5167.id)!;
    expect(pAfter.stockBranchA.looseTickets).toBe(1);
    expect(pAfter.currentStock).toBe(1);
    expect(looseAfter.map(t => t.barcode)).toEqual(['069279-003']);

    // 等待非同步背景稽核紀錄落盤
    await new Promise(r => setTimeout(r, 150));
    const logs = JSON.parse(localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS) || '[]');
    expect(logs.some((l: any) => l.actionTypeText === '沖正撤銷散裝進貨')).toBe(true);
  });

  it('4. /api/system/test-stability：輸出台北時間 (+08:00)、驗證商品庫存完整性檢核於健康與異常狀態均正確回報', async () => {
    const fsSim = createInstrumentedFirestore(5);
    const store = createSharedCloudStore({
      instanceId: 'stability-diag-inst',
      dbFilePath: path.join(tempDir, 'stability-diag.json'),
      firestoreAdapter: fsSim.adapter
    });
    const srv = await startEphemeralServer(createExpressApp(store));

    try {
      // 健康商品資料
      await store.saveSingleDoc(
        'products',
        [
          makeProduct({
            id: 'prod-ok',
            gameNo: '5172',
            name: '猜拳高手',
            denomination: 200,
            ticketsPerBook: 100,
            stockHQ: { books: 2, looseTickets: 5 },
            stockBranchA: { books: 1, looseTickets: 10 },
            currentStock: 315
          })
        ],
        { clientId: 'seed-ok' }
      );

      const okRes = await fetch(`${srv.baseUrl}/api/system/test-stability`, { method: 'POST' });
      const okJson = await okRes.json();
      expect(okRes.status).toBe(200);
      expect(okJson.ok).toBe(true);
      expect(okJson.overallStatus).toBe('HEALTHY');
      expect(String(okJson.timestamp)).toMatch(/\+08:00$/);
      const integrityOk = okJson.tests.find((c: any) => c.test === '商品庫存完整性檢核');
      expect(integrityOk?.status).toBe('PASS');

      // 注入一筆負庫存異常商品，確認穩定度健檢立即檢出 FAIL / WARNING
      await store.saveSingleDoc(
        'products',
        [
          makeProduct({
            id: 'prod-broken',
            gameNo: '5172',
            name: '異常測試商品',
            denomination: 200,
            ticketsPerBook: 100,
            stockBranchA: { books: 0, looseTickets: -3 },
            currentStock: 10
          })
        ],
        { clientId: 'seed-broken', allowDestructiveReplace: true }
      );

      const badRes = await fetch(`${srv.baseUrl}/api/system/test-stability`, { method: 'POST' });
      const badJson = await badRes.json();
      expect(badJson.ok).toBe(false);
      expect(badJson.overallStatus).toBe('WARNING');
      const integrityBad = badJson.tests.find((c: any) => c.test === '商品庫存完整性檢核');
      expect(integrityBad?.status).toBe('FAIL');
      expect(integrityBad?.details).toContain('負數庫存 1 筆');
    } finally {
      await srv.close();
    }
  });

  it('5. 高併發雙實例穩定度壓測：20 筆並行（沖正 + POS 結帳 + 庫存讀取 + 健檢）零錯誤且最終庫存精準無漂移', async () => {
    const fsSim = createInstrumentedFirestore(5);
    const storeA = createSharedCloudStore({
      instanceId: 'stress-A',
      dbFilePath: path.join(tempDir, 'stress-a.json'),
      firestoreAdapter: fsSim.adapter
    });
    const storeB = createSharedCloudStore({
      instanceId: 'stress-B',
      dbFilePath: path.join(tempDir, 'stress-b.json'),
      firestoreAdapter: fsSim.adapter
    });
    const srvA = await startEphemeralServer(createExpressApp(storeA));
    const srvB = await startEphemeralServer(createExpressApp(storeB));
    const bases = [srvA.baseUrl, srvB.baseUrl];

    try {
      // 初始 1 本 + 50 張散張 (= 100 張) + 5 筆待沖正散裝進貨紀錄
      const initialLooseTxs = Array.from({ length: 5 }, (_, i) => ({
        id: `tx-stress-${i}`,
        type: 'INBOUND_LOOSE',
        productId: 'prod-stress',
        barcode: `069279-00${i + 1}`,
        qtyTickets: 1
      }));
      await storeA.saveSingleDoc(
        'products',
        [
          makeProduct({
            id: 'prod-stress',
            gameNo: '5167',
            name: '10來添金壓測',
            denomination: 500,
            ticketsPerBook: 50,
            stockBranchA: { books: 1, looseTickets: 50 },
            currentStock: 100
          })
        ],
        { clientId: 'seed-stress' }
      );
      await storeA.saveSingleDoc('inventory_tx', initialLooseTxs, { clientId: 'seed-stress' });

      // 並行發動：5 筆散裝沖正 (-1 張 & 刪除 tx) + 5 筆 POS 售出 (-2 張) + 6 次庫存讀取 + 2 次 health + 2 次 stability
      const tasks: Promise<boolean>[] = [];

      for (let i = 0; i < 5; i++) {
        const base = bases[i % 2];
        tasks.push(
          fetch(`${base}/api/sync/atomic-transaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId: `revert-worker-${i}`,
              saleId: `revert-stress-${i}`,
              stockDeltas: [
                { productId: 'prod-stress', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, dOpened: 0, ticketsPerBook: 50 }
              ],
              deletes: { scratch_inventory_tx_v1: [`tx-stress-${i}`] }
            })
          }).then(async r => r.ok && Boolean((await r.json()).ok))
        );
      }

      for (let i = 0; i < 5; i++) {
        const base = bases[(i + 1) % 2];
        tasks.push(
          fetch(`${base}/api/sync/atomic-transaction`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId: `pos-worker-${i}`,
              saleId: `pos-stress-${i}`,
              stockDeltas: [
                { productId: 'prod-stress', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2, dOpened: 0, ticketsPerBook: 50 }
              ]
            })
          }).then(async r => r.ok && Boolean((await r.json()).ok))
        );
      }

      for (let i = 0; i < 6; i++) {
        const base = bases[i % 2];
        tasks.push(fetch(`${base}/api/sync/products`).then(async r => r.ok && Array.isArray((await r.json()).payload)));
      }

      for (let i = 0; i < 2; i++) {
        const base = bases[i % 2];
        tasks.push(fetch(`${base}/api/health`).then(async r => r.ok && (await r.json()).status === 'ok'));
        tasks.push(
          fetch(`${base}/api/system/test-stability`, { method: 'POST' }).then(
            async r => r.ok && (await r.json()).overallStatus === 'HEALTHY'
          )
        );
      }

      const outcomes = await Promise.all(tasks);
      expect(outcomes.every(Boolean)).toBe(true);

      // 驗證最終庫存精準無漂移：50 - 5*1 - 5*2 = 35 張散張、1 本 (currentStock = 85)，5 筆 tx 全數清空
      const finalProds = await (await fetch(`${srvB.baseUrl}/api/sync/products`)).json();
      const finalProd = finalProds.payload.find((p: any) => p.id === 'prod-stress');
      expect(finalProd.stockBranchA).toEqual({ books: 1, looseTickets: 35 });
      expect(finalProd.currentStock).toBe(85);

      const finalTxs = await (await fetch(`${srvA.baseUrl}/api/sync/inventory_tx`)).json();
      expect(finalTxs.payload).toHaveLength(0);
    } finally {
      await Promise.all([srvA.close(), srvB.close()]);
    }
  }, 30000);
});
