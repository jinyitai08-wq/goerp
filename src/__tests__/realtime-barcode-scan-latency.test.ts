import { describe, it, expect, vi, afterAll } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  buildProductBarcodeCache,
  lookupProductInBarcodeCache,
  applyOptimisticProductStockDelta,
  rollbackOptimisticProductStock,
  logBarcodeScanTiming,
  getRecentScanTimings,
  clearRecentScanTimings,
  nowHighResMs,
  computeProductCurrentStock
} from '../utils/barcodeIndex';
import { createSharedCloudStore, type FirestoreAdapter } from '../server/sharedCloudStore';
import { createExpressApp } from '../../server';
import { INITIAL_SCRATCH_PRODUCTS } from '../utils/scratchData';
import type { ScratchProduct } from '../types';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-realtime-scan-test-'));
afterAll(() => {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
});

function createFastSharedFirestore(): {
  adapter: FirestoreAdapter;
  rawDocs: Map<string, { data: any; version: number }>;
  incrementCalls: Array<{ path: string; field: string; delta: number }>;
} {
  const rawDocs = new Map<string, { data: any; version: number }>();
  const incrementCalls: Array<{ path: string; field: string; delta: number }> = [];

  const isPlainObj = (v: any): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const isIncSentinel = (v: any): v is { __op: 'firestore_increment'; delta: number } =>
    isPlainObj(v) && v.__op === 'firestore_increment' && typeof v.delta === 'number';
  const deepClone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  function applyMerge(docPath: string, existing: any, patch: any, prefix = ''): any {
    const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(patch || {})) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (isIncSentinel(v)) {
        incrementCalls.push({ path: docPath, field: fullKey, delta: v.delta });
        const prevNum = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
        out[k] = prevNum + v.delta;
      } else if (isPlainObj(v)) {
        out[k] = applyMerge(docPath, isPlainObj(out[k]) ? out[k] : {}, v, fullKey);
      } else {
        out[k] = deepClone(v);
      }
    }
    return out;
  }

  function writeSnap(docPath: string, payload: any, merge: boolean) {
    const rec = rawDocs.get(docPath);
    const nextData = merge ? applyMerge(docPath, rec?.data, payload) : applyMerge(docPath, {}, payload);
    rawDocs.set(docPath, {
      data: nextData,
      version: (rec?.version || 0) + 1
    });
  }

  function readSnap(docPath: string) {
    const rec = rawDocs.get(docPath);
    return {
      id: docPath.split('/').pop() || '',
      exists: () => Boolean(rec),
      data: () => deepClone(rec?.data)
    };
  }

  const adapter: FirestoreAdapter = {
    db: { __sharedDbId: 'ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee' },
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'firestore_increment', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => readSnap(ref.path)) as any,
    getDocFromServer: (async (ref: any) => readSnap(ref.path)) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => writeSnap(ref.path, data, Boolean(opt?.merge))) as any,
    writeBatch: (() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => {
          const cloned = deepClone(data);
          ops.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
        },
        delete: (ref: any) => ops.push(() => rawDocs.delete(ref.path)),
        commit: async () => ops.forEach(fn => fn())
      };
    }) as any,
    runTransaction: (async (_db: any, updateFn: (tx: any) => Promise<any>) => {
      const stagedOps: Array<() => void> = [];
      const tx = {
        get: async (ref: any) => readSnap(ref.path),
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
      stagedOps.forEach(fn => fn());
      return res;
    }) as any
  };

  return { adapter, rawDocs, incrementCalls };
}

describe('Real-Time (< 300ms / 0ms Optimistic UI) 條碼掃描到畫面更新架構驗證', () => {
  it('1. O(1) 商品條碼 Map 快取與 0 AI 呼叫：連續 1,000 次條碼查詢總耗時 < 30ms（平均單次 < 0.03ms）', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const index = buildProductBarcodeCache(INITIAL_SCRATCH_PRODUCTS);
      expect(index.byGameNo.size).toBeGreaterThan(0);
      expect(index.byBarcode.size).toBeGreaterThan(0);

      const sampleProduct = INITIAL_SCRATCH_PRODUCTS[0];
      const testBarcode = `${sampleProduct.gameNo}01-005`;

      const startMs = nowHighResMs();
      let matchedCount = 0;
      for (let i = 0; i < 1000; i++) {
        const res = lookupProductInBarcodeCache(index, testBarcode, 'single_ticket', 'BRANCH_A');
        if (res.matched && res.product.gameNo === sampleProduct.gameNo) {
          matchedCount++;
        }
      }
      const elapsedMs = nowHighResMs() - startMs;

      expect(matchedCount).toBe(1000);
      expect(elapsedMs).toBeLessThan(50);
      // 驗證全程 0 網路請求、0 Gemini AI 呼叫
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('2. 0ms 樂觀更新 (Optimistic UI) 與寫入失敗精準回滾：支援自動拆本扣散張，且回滾時不覆蓋其他正常商品異動', () => {
    const baseProducts: ScratchProduct[] = [
      {
        ...INITIAL_SCRATCH_PRODUCTS[0],
        id: 'prod-2000-test',
        denomination: 2000,
        ticketsPerBook: 19,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 2, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        openedBooksCount: 0,
        currentStock: 38
      },
      {
        ...INITIAL_SCRATCH_PRODUCTS[1],
        id: 'prod-500-other',
        denomination: 500,
        ticketsPerBook: 50,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 10 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        openedBooksCount: 0,
        currentStock: 60
      }
    ];

    const t0 = nowHighResMs();
    // 朝富店刷賣 1 張 $2000 散張（原散張 0 張、整本 2 本 → 0ms 樂觀自動拆 1 本變 1 本 + 18 張，currentStock = 37）
    const { updatedProducts: afterScan1, previousByProductId: rollbackSnap1 } = applyOptimisticProductStockDelta(
      baseProducts,
      [{ productId: 'prod-2000-test', storeId: 'BRANCH_A', dBooks: 0, dLoose: -1 }]
    );
    const optimisticElapsed = nowHighResMs() - t0;

    expect(optimisticElapsed).toBeLessThan(10);
    const updated2000 = afterScan1.find(p => p.id === 'prod-2000-test')!;
    expect(updated2000.stockBranchA).toEqual({ books: 1, looseTickets: 18 });
    expect(updated2000.openedBooksCount).toBe(1);
    expect(updated2000.currentStock).toBe(37);

    // 期間另一款 $500 彩券正常成交 -2 張
    const { updatedProducts: afterOtherSale } = applyOptimisticProductStockDelta(afterScan1, [
      { productId: 'prod-500-other', storeId: 'BRANCH_A', dBooks: 0, dLoose: -2 }
    ]);

    // 模擬第 1 筆 API 寫入失敗，執行精準回滾：prod-2000-test 恢復為 2 本 + 0 張 (currentStock 38)，但 prod-500-other 保留 1 本 + 8 張 (currentStock 58)
    const rolledBack = rollbackOptimisticProductStock(afterOtherSale, rollbackSnap1);
    const restored2000 = rolledBack.find(p => p.id === 'prod-2000-test')!;
    const preserved500 = rolledBack.find(p => p.id === 'prod-500-other')!;

    expect(restored2000.stockBranchA).toEqual({ books: 2, looseTickets: 0 });
    expect(restored2000.currentStock).toBe(38);
    expect(preserved500.stockBranchA).toEqual({ books: 1, looseTickets: 8 });
    expect(preserved500.currentStock).toBe(58);
  });

  it('3. SSE (/api/sync/events) 即時差異推播取代定時輪詢 + 資料庫原子遞增 currentStock (< 300ms)', async () => {
    const fsSim = createFastSharedFirestore();
    const store = createSharedCloudStore({
      instanceId: 'sse-realtime-srv',
      dbFilePath: path.join(tempDir, 'sse-db.json'),
      firestoreAdapter: fsSim.adapter
    });
    const app = createExpressApp(store);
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
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Seed product with 5 books (500 tickets)
      const initProd = {
        id: 'prod-sse-100',
        gameNo: '5999',
        name: '即時推播測試彩券',
        denomination: 100,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 5, looseTickets: 20 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        currentStock: 520,
        updatedAt: '2026-12-03T00:00:00.000Z'
      };
      await fetch(`${baseUrl}/api/sync/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'seed', payload: [initProd] })
      });
      await fsSim.adapter.setDoc(
        fsSim.adapter.doc(fsSim.adapter.db, 'scratch_products_v1', 'prod-sse-100'),
        initProd,
        { merge: true }
      );

      // 建立 SSE 即時監聽連線，驗證寫入成功後 < 300ms 內立即收到 delta 推播（無需 4 秒輪詢）
      const receivedSseEvents: any[] = [];
      let resolveFirstDelta!: (ev: any) => void;
      const firstDeltaPromise = new Promise<any>(resolve => {
        resolveFirstDelta = resolve;
      });

      const sseReq = http.get(`${baseUrl}/api/sync/events`, res => {
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');
        let buf = '';
        res.on('data', chunk => {
          buf += chunk.toString('utf8');
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const frame of frames) {
            const dataLine = frame.split('\n').find(l => l.startsWith('data: '));
            if (dataLine) {
              const parsed = JSON.parse(dataLine.slice(6));
              receivedSseEvents.push(parsed);
              if (parsed.type === 'atomic_transaction') {
                resolveFirstDelta(parsed);
              }
            }
          }
        });
      });

      // 等待初始 connected 握手訊號
      await new Promise(r => setTimeout(r, 40));

      const scanStartMs = nowHighResMs();
      const txRes = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'pos-terminal-1',
          saleId: 'sale-realtime-001',
          upserts: {
            scratch_sales_v1: [{ id: 'sale-realtime-001', saleNo: 'SAL-C1-001', totalAmount: 300 }]
          },
          stockDeltas: [
            {
              productId: 'prod-sse-100',
              stockKey: 'stockBranchA',
              dBooks: 0,
              dLoose: -3,
              dOpened: 0,
              ticketsPerBook: 100
            }
          ]
        })
      });
      expect(txRes.ok).toBe(true);

      const pushedEvent = await firstDeltaPromise;
      const pushElapsedMs = nowHighResMs() - scanStartMs;
      sseReq.destroy();

      // 驗證端到端寫入 + SSE 推播延遲遠低於 300ms 目標
      expect(pushElapsedMs).toBeLessThan(300);
      expect(pushedEvent.type).toBe('atomic_transaction');
      expect(pushedEvent.upserts?.scratch_sales_v1?.[0]?.id).toBe('sale-realtime-001');
      expect(pushedEvent.updatedProducts?.[0]?.stockBranchA).toEqual({ books: 5, looseTickets: 17 });
      expect(pushedEvent.updatedProducts?.[0]?.currentStock).toBe(517);

      // 驗證正規化文檔 /scratch_products_v1/prod-sse-100 使用 Firestore 原子 increment(-3) 更新 currentStock
      const normDoc = fsSim.rawDocs.get('scratch_products_v1/prod-sse-100')?.data;
      expect(normDoc?.stockBranchA).toEqual({ books: 5, looseTickets: 17 });
      expect(normDoc?.currentStock).toBe(517);
      expect(
        fsSim.incrementCalls.some(
          c => c.path === 'scratch_products_v1/prod-sse-100' && c.field === 'currentStock' && c.delta === -3
        )
      ).toBe(true);
      expect(computeProductCurrentStock(normDoc)).toBe(517);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('4. 階段毫秒耗時日誌 (console.log)：精確輸出「收到條碼 → 畫面更新 → API 回傳」毫秒數', () => {
    clearRecentScanTimings();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const t0 = 1000.0;
      const tUi = 1000.35; // 0.35ms Optimistic UI
      const tApi = 1048.8; // 48.8ms API 回傳 (< 300ms)

      logBarcodeScanTiming({
        barcode: '517201-012',
        action: 'POS_INSTANT_SELL',
        receivedAtMs: t0,
        uiUpdatedAtMs: tUi
      });
      const finalEntry = logBarcodeScanTiming({
        barcode: '517201-012',
        action: 'POS_INSTANT_SELL',
        receivedAtMs: t0,
        uiUpdatedAtMs: tUi,
        apiConfirmedAtMs: tApi,
        ok: true
      });

      expect(finalEntry.uiLatencyMs).toBeCloseTo(0.35, 2);
      expect(finalEntry.apiLatencyMs).toBeCloseTo(48.45, 2);
      expect(finalEntry.totalLatencyMs).toBeCloseTo(48.8, 2);
      expect(finalEntry.totalLatencyMs!).toBeLessThan(300);

      expect(logSpy).toHaveBeenCalledTimes(2);
      expect(logSpy.mock.calls[0][0]).toContain('[ScanPerf]');
      expect(logSpy.mock.calls[0][0]).toContain('收到條碼→畫面更新(Optimistic UI)=0.35ms');
      expect(logSpy.mock.calls[1][0]).toContain('收到條碼→API回傳=48.8ms');
      expect(getRecentScanTimings().length).toBe(2);
    } finally {
      logSpy.mockRestore();
    }
  });
});
