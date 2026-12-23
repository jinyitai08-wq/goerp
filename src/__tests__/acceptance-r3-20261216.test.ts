import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createExpressApp } from '../../server';
import {
  createSharedCloudStore,
  isStoreDomainError,
  type FirestoreAdapter
} from '../server/sharedCloudStore';
import {
  executeAtomicCloudMutation,
  getConflictedAtomicSyncOps,
  getPendingAtomicSyncOps,
  getSyncStatus,
  reconcilePendingAtomicOps,
  resetAtomicSyncStateForTest,
  setForceBackendApiForTest,
  subscribeSyncStatus,
  syncClientNormalizedDocsInBatches
} from '../services/cloudSync';

const savedKService = process.env.K_SERVICE;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acceptance-r3-20261216-'));

beforeAll(() => {
  delete process.env.K_SERVICE;
});

afterAll(() => {
  if (savedKService !== undefined) process.env.K_SERVICE = savedKService;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  resetAtomicSyncStateForTest();
  vi.restoreAllMocks();
});

function makeProduct(overrides: Partial<Record<string, any>> = {}) {
  return {
    id: 'prod-100',
    gameNo: '0100',
    name: '100元測試款',
    denomination: 100,
    ticketsPerBook: 100,
    costPerBook: 9000,
    commissionRate: 0.1,
    stockHQ: { books: 0, looseTickets: 5 },
    stockBranchA: { books: 0, looseTickets: 0 },
    stockBranchB: { books: 0, looseTickets: 0 },
    stockBranchC: { books: 0, looseTickets: 0 },
    currentStock: 5,
    openedBooksCount: 0,
    updatedAt: '2026-12-16T08:00:00+08:00',
    ...overrides
  };
}

function createInMemoryFirestoreAdapter(options?: { failBatchOnCall?: number }) {
  const backing = new Map<string, any>();
  const stats = { txCount: 0, setDocCount: 0, batchCommitCount: 0, readCount: 0 };
  let failedOnce = false;

  const deepClone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

  const applyInc = (target: any, patch: any): any => {
    if (patch && typeof patch === 'object' && '__inc' in patch) {
      return (Number(target) || 0) + Number(patch.__inc);
    }
    if (patch === null || patch === undefined || typeof patch !== 'object' || Array.isArray(patch)) {
      return deepClone(patch);
    }
    const base = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {};
    for (const [k, v] of Object.entries(patch)) {
      base[k] = applyInc(base[k], v);
    }
    return base;
  };

  const writeKey = (key: string, data: any, merge?: boolean) => {
    if (merge && backing.has(key)) {
      backing.set(key, applyInc(backing.get(key), data));
    } else {
      backing.set(key, applyInc({}, data));
    }
  };

  let txChain = Promise.resolve();

  const adapter: FirestoreAdapter = {
    db: {} as any,
    doc: ((_db: any, ...segs: string[]) => ({ _key: segs.join('/') })) as any,
    getDoc: (async (ref: any) => {
      stats.readCount++;
      const exists = backing.has(ref._key);
      const val = exists ? deepClone(backing.get(ref._key)) : undefined;
      return { exists: () => exists, data: () => val };
    }) as any,
    getDocFromServer: (async (ref: any) => {
      stats.readCount++;
      const exists = backing.has(ref._key);
      const val = exists ? deepClone(backing.get(ref._key)) : undefined;
      return { exists: () => exists, data: () => val };
    }) as any,
    setDoc: (async (ref: any, data: any, opts?: any) => {
      stats.setDocCount++;
      writeKey(ref._key, data, Boolean(opts?.merge));
    }) as any,
    writeBatch: (() => {
      const ops: Array<{ key: string; data: any; merge: boolean }> = [];
      return {
        set: (ref: any, data: any, opts?: any) => {
          ops.push({ key: ref._key, data, merge: Boolean(opts?.merge) });
        },
        commit: async () => {
          stats.batchCommitCount++;
          if (
            options?.failBatchOnCall &&
            stats.batchCommitCount === options.failBatchOnCall &&
            !failedOnce
          ) {
            failedOnce = true;
            throw new Error('simulated transient batch error');
          }
          for (const op of ops) {
            writeKey(op.key, op.data, op.merge);
          }
        }
      };
    }) as any,
    runTransaction: (async (_db: any, fn: (tx: any) => Promise<any>) => {
      let result!: any;
      const run = txChain.then(async () => {
        stats.txCount++;
        const staged: Array<{ key: string; data: any; merge: boolean }> = [];
        const tx = {
          get: async (ref: any) => {
            stats.readCount++;
            const exists = backing.has(ref._key);
            const val = exists ? deepClone(backing.get(ref._key)) : undefined;
            return { exists: () => exists, data: () => val };
          },
          set: (ref: any, data: any, opts?: any) => {
            staged.push({ key: ref._key, data, merge: Boolean(opts?.merge) });
          }
        };
        result = await fn(tx);
        for (const op of staged) {
          writeKey(op.key, op.data, op.merge);
        }
      });
      txChain = run.catch(() => {});
      await run;
      return result;
    }) as any,
    increment: ((n: number) => ({ __inc: n })) as any
  };

  return { adapter, backing, stats };
}

async function startEphemeralServer(app: ReturnType<typeof createExpressApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  };
}

function connectSseClient(url: string) {
  const controller = new AbortController();
  const events: any[] = [];
  let connectedInfo: any = null;
  const ready = new Promise<any>((resolve, reject) => {
    fetch(url, { signal: controller.signal })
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
            if (parsed.type === 'connected') {
              connectedInfo = parsed;
              resolve(parsed);
            } else {
              events.push(parsed);
            }
          }
        }
      })
      .catch(err => {
        if (!connectedInfo) reject(err);
      });
  });

  return {
    ready,
    events,
    close: () => controller.abort()
  };
}

// ============================================================================
// 1. P0-01 首次寫入銷售與扣庫一致性核對（磁碟模式 & Firestore 模式）
// ============================================================================
describe.each(['disk', 'firestore'] as const)('P0-01 銷售與扣庫一致性核對 [%s 模式]', mode => {
  function createStore(name: string) {
    const dbFilePath = path.join(tempDir, `p0-01-${mode}-${name}.json`);
    if (mode === 'firestore') {
      const fsSim = createInMemoryFirestoreAdapter();
      return createSharedCloudStore({
        instanceId: `p0-01-${mode}-${name}`,
        dbFilePath,
        firestoreAdapter: fsSim.adapter
      });
    }
    return createSharedCloudStore({
      instanceId: `p0-01-${mode}-${name}`,
      dbFilePath,
      disableFirestore: true
    });
  }

  it('1. 正常對照：5 張散票售 1 張、扣 1 張 -> 成交剩 4 張且寫入 1 筆銷售', async () => {
    const store = createStore('normal-1-1');
    await store.saveSingleDoc('products', [makeProduct()]);

    await store.executeAtomicMutation({
      saleId: 'sale-ok-1',
      storeId: 'HQ',
      opType: 'sale',
      upserts: {
        scratch_sales_v1: [
          {
            id: 'sale-ok-1',
            saleNo: 'SAL-HQ-001',
            storeId: 'HQ',
            totalAmount: 100,
            items: [{ productId: 'prod-100', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'prod-100', stockKey: 'stockHQ', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
    });

    const prods = await store.getSingleDoc('products');
    const sales = await store.getSingleDoc('sales');
    expect(prods.payload[0].stockHQ).toEqual({ books: 0, looseTickets: 4 });
    expect(sales.payload).toHaveLength(1);
    expect(sales.payload[0].items[0].qty).toBe(1);
  });

  it('2. 異常攔截：5 張散票記售 2 張但只扣 1 張 -> 409 SALE_STOCK_MISMATCH，維持 5 張、無銷售', async () => {
    const store = createStore('mismatch-2-vs-1');
    await store.saveSingleDoc('products', [makeProduct()]);

    let caught: any = null;
    try {
      await store.executeAtomicMutation({
        saleId: 'sale-bad-2-1',
        storeId: 'HQ',
        opType: 'sale',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'sale-bad-2-1',
              saleNo: 'SAL-HQ-002',
              storeId: 'HQ',
              totalAmount: 200,
              items: [{ productId: 'prod-100', saleType: 'single_ticket', qty: 2, unitPrice: 100, totalAmount: 200 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-100', stockKey: 'stockHQ', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
      });
    } catch (err) {
      caught = err;
    }

    expect(isStoreDomainError(caught)).toBe(true);
    expect(caught.code).toBe('SALE_STOCK_MISMATCH');
    expect(caught.statusCode).toBe(409);

    const prods = await store.getSingleDoc('products');
    const sales = await store.getSingleDoc('sales');
    expect(prods.payload[0].stockHQ).toEqual({ books: 0, looseTickets: 5 });
    expect(sales.payload || []).toHaveLength(0);
  });

  it('3. 異常攔截：5 張散票記售 1 張但傳入空陣列 stockDeltas: [] -> 409 SALE_STOCK_MISMATCH，維持 5 張、無銷售', async () => {
    const store = createStore('empty-deltas');
    await store.saveSingleDoc('products', [makeProduct()]);

    let caught: any = null;
    try {
      await store.executeAtomicMutation({
        saleId: 'sale-bad-empty',
        storeId: 'HQ',
        opType: 'sale',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'sale-bad-empty',
              saleNo: 'SAL-HQ-003',
              storeId: 'HQ',
              totalAmount: 100,
              items: [{ productId: 'prod-100', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
            }
          ]
        },
        stockDeltas: []
      });
    } catch (err) {
      caught = err;
    }

    expect(isStoreDomainError(caught)).toBe(true);
    expect(caught.code).toBe('SALE_STOCK_MISMATCH');
    expect(caught.statusCode).toBe(409);

    const prods = await store.getSingleDoc('products');
    const sales = await store.getSingleDoc('sales');
    expect(prods.payload[0].stockHQ).toEqual({ books: 0, looseTickets: 5 });
    expect(sales.payload || []).toHaveLength(0);
  });

  it('4. 整本轉散票拆本銷售：2 本 + 1 張（每本 50 張）售 3 張散票 -> dBooks=-1, dLoose=+47 換算淨扣 3 張通過', async () => {
    const store = createStore('unpack-book');
    await store.saveSingleDoc('products', [
      makeProduct({
        id: 'prod-50',
        ticketsPerBook: 50,
        stockHQ: { books: 2, looseTickets: 1 },
        currentStock: 101
      })
    ]);

    await store.executeAtomicMutation({
      saleId: 'sale-unpack-1',
      storeId: 'HQ',
      opType: 'sale',
      upserts: {
        scratch_sales_v1: [
          {
            id: 'sale-unpack-1',
            saleNo: 'SAL-HQ-UNPACK',
            storeId: 'HQ',
            totalAmount: 300,
            items: [{ productId: 'prod-50', saleType: 'single_ticket', qty: 3, unitPrice: 100, totalAmount: 300 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'prod-50', stockKey: 'stockHQ', dBooks: -1, dLoose: 47, dOpened: 1, ticketsPerBook: 50 }]
    });

    const prods = await store.getSingleDoc('products');
    expect(prods.payload[0].stockHQ).toEqual({ books: 1, looseTickets: 48 });
    expect(prods.payload[0].currentStock).toBe(98);
  });

  it('5. 兩商品錯扣但總量相同（A 售 1 / B 售 2，卻扣 A -2 / B -1）-> 必須拒收 409 SALE_STOCK_MISMATCH', async () => {
    const store = createStore('swapped-two-products');
    await store.saveSingleDoc('products', [
      makeProduct({ id: 'prod-A', stockHQ: { books: 0, looseTickets: 10 }, currentStock: 10 }),
      makeProduct({ id: 'prod-B', stockHQ: { books: 0, looseTickets: 10 }, currentStock: 10 })
    ]);

    let caught: any = null;
    try {
      await store.executeAtomicMutation({
        saleId: 'sale-swapped-1',
        storeId: 'HQ',
        opType: 'sale',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'sale-swapped-1',
              saleNo: 'SAL-HQ-SWAP',
              storeId: 'HQ',
              totalAmount: 300,
              items: [
                { productId: 'prod-A', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 },
                { productId: 'prod-B', saleType: 'single_ticket', qty: 2, unitPrice: 100, totalAmount: 200 }
              ]
            }
          ]
        },
        stockDeltas: [
          { productId: 'prod-A', stockKey: 'stockHQ', dBooks: 0, dLoose: -2, ticketsPerBook: 100 },
          { productId: 'prod-B', stockKey: 'stockHQ', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }
        ]
      });
    } catch (err) {
      caught = err;
    }

    expect(isStoreDomainError(caught)).toBe(true);
    expect(caught.code).toBe('SALE_STOCK_MISMATCH');
    expect(caught.statusCode).toBe(409);

    const prods = await store.getSingleDoc('products');
    expect(prods.payload.find((p: any) => p.id === 'prod-A').stockHQ.looseTickets).toBe(10);
    expect(prods.payload.find((p: any) => p.id === 'prod-B').stockHQ.looseTickets).toBe(10);
    const sales = await store.getSingleDoc('sales');
    expect(sales.payload || []).toHaveLength(0);
  });

  it('6. 同單重送（冪等命中）與作廢沖正（void）不受新售票扣庫核對阻擋', async () => {
    const store = createStore('replay-and-void');
    await store.saveSingleDoc('products', [makeProduct()]);

    const salePayload = {
      saleId: 'sale-replay-void-1',
      storeId: 'HQ',
      opType: 'sale',
      upserts: {
        scratch_sales_v1: [
          {
            id: 'sale-replay-void-1',
            saleNo: 'SAL-HQ-RV1',
            storeId: 'HQ',
            status: 'completed',
            totalAmount: 100,
            items: [{ productId: 'prod-100', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'prod-100', stockKey: 'stockHQ', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
    };

    await store.executeAtomicMutation(salePayload);
    const replayRes = await store.executeAtomicMutation(salePayload);
    expect(replayRes.idempotentReplay).toBe(true);

    // 沖正回補庫存並將原單標記為 voided
    await store.executeAtomicMutation({
      opId: 'void-sale-replay-void-1',
      storeId: 'HQ',
      opType: 'void',
      upserts: {
        scratch_sales_v1: [
          {
            id: 'sale-replay-void-1',
            saleNo: 'SAL-HQ-RV1',
            storeId: 'HQ',
            status: 'voided',
            totalAmount: 100,
            items: [{ productId: 'prod-100', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'prod-100', stockKey: 'stockHQ', dBooks: 0, dLoose: 1, ticketsPerBook: 100 }]
    });

    const prods = await store.getSingleDoc('products');
    const sales = await store.getSingleDoc('sales');
    expect(prods.payload[0].stockHQ.looseTickets).toBe(5);
    expect(sales.payload[0].status).toBe('voided');
  });
});

// ============================================================================
// 2. P0-02 前端同步狀態分類、錯誤碼回傳與重試佇列（200/400/404/409/503/斷線/重啟/逾時已提交）
// ============================================================================
describe('P0-02 前端同步狀態誠實回報與重送對帳機制', () => {
  it('HTTP 200 回報 confirmed + synced 並更新 lastSyncTime；400/404/409 進衝突佇列、停重試且絕不報 synced', async () => {
    setForceBackendApiForTest(true);
    const history: any[] = [];
    const unsub = subscribeSyncStatus(s => history.push({ ...s }));

    // 1) HTTP 200
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: true,
        committed: true,
        version: 2,
        opId: 'sale-http-200',
        saleId: 'sale-http-200',
        storeId: 'HQ',
        timestamp: Date.now()
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const res200 = await executeAtomicCloudMutation({
      saleId: 'sale-http-200',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-http-200', storeId: 'HQ', totalAmount: 100 }] }
    });
    expect(res200.ok).toBe(true);
    expect(res200.outcome).toBe('confirmed');
    expect(getSyncStatus().status).toBe('synced');
    const syncedTimeAfter200 = getSyncStatus().lastSyncTime;
    expect(syncedTimeAfter200).toBeTruthy();

    // 2) HTTP 409 SALE_STOCK_MISMATCH
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, errorCode: 'SALE_STOCK_MISMATCH', error: '銷售與扣庫數量不符' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const res409 = await executeAtomicCloudMutation({
      saleId: 'sale-http-409',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-http-409', storeId: 'HQ', totalAmount: 200 }] }
    });
    expect(res409.ok).toBe(false);
    expect(res409.outcome).toBe('conflict');
    expect(res409.httpStatus).toBe(409);
    expect(res409.errorCode).toBe('SALE_STOCK_MISMATCH');
    expect(getSyncStatus().status).toBe('error');
    expect(getSyncStatus().lastSyncTime).toBe(syncedTimeAfter200);
    expect(getConflictedAtomicSyncOps().map(c => c.opId)).toContain('sale-http-409');
    expect(getPendingAtomicSyncOps().map(p => p.opId)).not.toContain('sale-http-409');

    // 3) HTTP 404 PRODUCT_NOT_FOUND
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, errorCode: 'PRODUCT_NOT_FOUND', error: '商品不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const res404 = await executeAtomicCloudMutation({
      saleId: 'sale-http-404',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-http-404', storeId: 'HQ', totalAmount: 100 }] }
    });
    expect(res404.outcome).toBe('conflict');
    expect(res404.httpStatus).toBe(404);
    expect(getPendingAtomicSyncOps()).toHaveLength(0);

    unsub();
  });

  it('HTTP 503 / 斷線 / 逾時後其實已提交：保留原 opId 待傳、未確認不更新成功時間、對帳成功後才恢復 synced', async () => {
    setForceBackendApiForTest(true);

    // 1) HTTP 503
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: '資料庫暫時不可用' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    const res503 = await executeAtomicCloudMutation({
      saleId: 'sale-retry-503',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-retry-503', storeId: 'BRANCH_A', totalAmount: 100 }] }
    });
    expect(res503.ok).toBe(false);
    expect(res503.outcome).toBe('queued_offline');
    expect(res503.httpStatus).toBe(503);
    expect(getSyncStatus().status).toBe('error');
    expect(getSyncStatus().lastSyncTime).toBeNull();
    expect(getPendingAtomicSyncOps().map(p => p.opId)).toEqual(['sale-retry-503']);

    // 2) 網路中斷 (AbortError / timeout 模擬逾時後其實伺服器已提交)
    const abortErr = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortErr);
    const resTimeout = await executeAtomicCloudMutation({
      saleId: 'sale-timeout-committed',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-timeout-committed', storeId: 'BRANCH_A', totalAmount: 200 }] }
    });
    expect(resTimeout.outcome).toBe('queued_offline');
    expect(resTimeout.errorCode).toBe('TIMEOUT');
    expect(getPendingAtomicSyncOps().map(p => p.opId)).toEqual(['sale-retry-503', 'sale-timeout-committed']);

    // 3) 另有第 3 筆成功時，因為前 2 筆仍待傳，全域狀態不可偽裝成 synced
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: true,
        committed: true,
        version: 5,
        opId: 'sale-other-ok',
        saleId: 'sale-other-ok',
        storeId: 'BRANCH_A'
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    const resOther = await executeAtomicCloudMutation({
      saleId: 'sale-other-ok',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-other-ok', storeId: 'BRANCH_A', totalAmount: 100 }] }
    });
    expect(resOther.ok).toBe(true);
    expect(resOther.outcome).toBe('confirmed');
    expect(getSyncStatus().status).toBe('error');
    expect(getSyncStatus().pendingCount).toBe(2);

    // 4) 恢復連線重送對帳：驗證送出的 saleId 與原單號完全一致（禁止產生新單號）且 idempotentReplay: true 正確核銷
    const sentBodies: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      const isAlreadyCommitted = body.saleId === 'sale-timeout-committed';
      return new Response(
        JSON.stringify({
          ok: true,
          committed: true,
          version: 6,
          opId: body.opId || body.saleId,
          saleId: body.saleId,
          storeId: body.storeId || 'BRANCH_A',
          ...(isAlreadyCommitted ? { idempotentReplay: true } : {})
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const recon = await reconcilePendingAtomicOps();
    expect(recon.confirmedIds).toEqual(['sale-retry-503', 'sale-timeout-committed']);
    expect(sentBodies.map(b => b.saleId)).toEqual(['sale-retry-503', 'sale-timeout-committed']);
    expect(getPendingAtomicSyncOps()).toHaveLength(0);
    expect(getSyncStatus().status).toBe('synced');
    expect(getSyncStatus().lastSyncTime).toBeTruthy();
  });

  it('上游已確認成交但後端推播通知失敗 (503) -> 回傳 confirmed_notify_pending，不誤判交易失敗', async () => {
    setForceBackendApiForTest(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: 'SSE gateway busy' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const res = await executeAtomicCloudMutation({
      saleId: 'sale-upstream-confirmed',
      skipFirestore: true,
      alreadyConfirmedUpstream: true,
      upserts: { scratch_sales_v1: [{ id: 'sale-upstream-confirmed', storeId: 'HQ', totalAmount: 100 }] }
    });

    expect(res.ok).toBe(true);
    expect(res.outcome).toBe('confirmed_notify_pending');
    expect(res.firestoreConfirmed).toBe(true);
    expect(res.notifyPending).toBe(true);
    expect(getSyncStatus().status).toBe('synced');
    expect(getPendingAtomicSyncOps().some(p => p.notifyOnly && p.saleId === 'sale-upstream-confirmed')).toBe(true);
  });
});

// ============================================================================
// 3. P0 安全隔離：未驗證提交拒推播、跨店 SSE 不可見、重連自動補齊
// ============================================================================
describe('P0 後端提交查核與 SSE 跨店隔離／重連補齊', () => {
  it('1. 偽造 firestoreAlreadyCommitted: true（資料庫查無紀錄）-> 409 UNVERIFIED_COMMIT 且 0 則 SSE 推播', async () => {
    const fsSim = createInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      instanceId: 'sse-verify-inst',
      dbFilePath: path.join(tempDir, 'sse-verify.json'),
      firestoreAdapter: fsSim.adapter
    });
    const srv = await startEphemeralServer(createExpressApp(store));
    const sse = connectSseClient(`${srv.baseUrl}/api/sync/events?clientId=listener-1&storeId=BRANCH_A&role=branch_staff`);

    try {
      await sse.ready;
      const res = await fetch(`${srv.baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'forged-client',
          saleId: 'sale-never-written',
          storeId: 'BRANCH_A',
          firestoreAlreadyCommitted: true,
          upserts: { scratch_sales_v1: [{ id: 'sale-never-written', storeId: 'BRANCH_A', totalAmount: 500 }] }
        })
      });
      const json = await res.json();
      expect(res.status).toBe(409);
      expect(json.ok).toBe(false);
      expect(json.errorCode).toBe('UNVERIFIED_COMMIT');

      await new Promise(r => setTimeout(r, 60));
      expect(sse.events).toHaveLength(0);
    } finally {
      sse.close();
      await srv.close();
    }
  });

  it('2. 跨店隔離與斷線重連補齊：BRANCH_A 不會收到 BRANCH_B 銷售或帳號密碼雜湊，斷線重連後自動補齊漏接事件', async () => {
    const store = createSharedCloudStore({
      instanceId: 'sse-scope-inst',
      dbFilePath: path.join(tempDir, 'sse-scope.json'),
      disableFirestore: true
    });
    await store.saveSingleDoc('products', [
      makeProduct({
        id: 'prod-shared',
        stockBranchA: { books: 0, looseTickets: 10 },
        stockBranchB: { books: 0, looseTickets: 10 },
        currentStock: 20
      })
    ]);

    const srv = await startEphemeralServer(createExpressApp(store));
    const sseA = connectSseClient(`${srv.baseUrl}/api/sync/events?clientId=term-A&storeId=BRANCH_A&role=branch_staff`);
    const sseB = connectSseClient(`${srv.baseUrl}/api/sync/events?clientId=term-B&storeId=BRANCH_B&role=branch_staff`);
    const sseHQ = connectSseClient(`${srv.baseUrl}/api/sync/events?clientId=term-HQ&storeId=HQ&role=hq_admin`);

    try {
      const connA = await sseA.ready;
      await sseB.ready;
      await sseHQ.ready;

      // BRANCH_B 成交一筆銷售
      const resB = await fetch(`${srv.baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'pos-B',
          saleId: 'sale-B-1',
          storeId: 'BRANCH_B',
          opType: 'sale',
          upserts: {
            scratch_sales_v1: [
              {
                id: 'sale-B-1',
                saleNo: 'SAL-B-001',
                storeId: 'BRANCH_B',
                totalAmount: 100,
                items: [{ productId: 'prod-shared', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'prod-shared', stockKey: 'stockBranchB', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
        })
      });
      expect(resB.ok).toBe(true);

      // 敏感帳號更新（帶 passwordHash）：分店不得收到，總部亦脫敏不含 passwordHash
      const resAcct = await fetch(`${srv.baseUrl}/api/sync/scratch_accounts_v1/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'hq-console',
          items: [{ id: 'usr-test', username: 'ma-c1', role: 'branch_staff', storeId: 'BRANCH_A', passwordHash: 'secret-sha256-hash' }]
        })
      });
      expect(resAcct.ok).toBe(true);

      await new Promise(r => setTimeout(r, 80));

      // BRANCH_A 不可見 BRANCH_B 銷售，也不可見帳號事件
      expect(sseA.events).toHaveLength(0);
      // BRANCH_B 僅見自己的銷售
      expect(sseB.events).toHaveLength(1);
      expect(sseB.events[0].saleId).toBe('sale-B-1');
      // HQ 皆可見，但帳號事件中的 passwordHash 已被剝除
      expect(sseHQ.events.length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(sseHQ.events)).not.toContain('secret-sha256-hash');

      // 模擬 BRANCH_A 斷線後發生兩筆 BRANCH_A 成交與一筆 BRANCH_B 成交
      const seqBeforeDisconnect = connA.latestEventSeq;
      sseA.close();

      for (const saleId of ['sale-A-miss-1', 'sale-A-miss-2']) {
        const r = await fetch(`${srv.baseUrl}/api/sync/atomic-transaction`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientId: 'pos-A-other',
            saleId,
            storeId: 'BRANCH_A',
            opType: 'sale',
            upserts: {
              scratch_sales_v1: [
                {
                  id: saleId,
                  saleNo: saleId,
                  storeId: 'BRANCH_A',
                  totalAmount: 100,
                  items: [{ productId: 'prod-shared', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
                }
              ]
            },
            stockDeltas: [{ productId: 'prod-shared', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
          })
        });
        expect(r.ok).toBe(true);
      }

      // BRANCH_A 帶著 sinceVersion 重連 -> 自動補齊漏接的兩筆 BRANCH_A 交易，不含 BRANCH_B
      const sseAReconnect = connectSseClient(
        `${srv.baseUrl}/api/sync/events?clientId=term-A&storeId=BRANCH_A&role=branch_staff&sinceVersion=${seqBeforeDisconnect}`
      );
      try {
        await sseAReconnect.ready;
        await new Promise(r => setTimeout(r, 80));
        expect(sseAReconnect.events.map(e => e.saleId)).toEqual(['sale-A-miss-1', 'sale-A-miss-2']);
      } finally {
        sseAReconnect.close();
      }
    } finally {
      sseB.close();
      sseHQ.close();
      await srv.close();
    }
  });

  it('3. firestore.rules 與 firebase-blueprint.json 同步檢核：涵蓋防重集合、停用帳號阻擋與分店店別限制', () => {
    const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'));

    expect(blueprint.entities.IdempotencyOp).toBeDefined();
    expect(blueprint.firestore['/scratch_idempotency_ops_v1/{opId}']).toBeDefined();
    expect(rulesText).toContain('function isActiveUser()');
    expect(rulesText).toContain('function isDisabledAuthUser()');
    expect(rulesText).toContain('function isAuthorizedForStore(targetStoreId)');
    expect(rulesText).toContain('function isValidIdempotencyOpDoc(data, opId)');
    expect(rulesText).toContain('allow list: if false;');
    expect(rulesText).toContain("data.digest.matches('^[a-f0-9]{64}$')");
  });
});

// ============================================================================
// 4. P1 大量明細分批正規化同步（20 / 21 / 25 / 26 筆與中途失敗重試，帳本與查詢副本 100% 一致）
// ============================================================================
describe('P1 消除 20/25 筆正規化截斷上限並支援中途失敗重試', () => {
  it.each([20, 21, 25, 26])('SharedCloudStore.upsertCollectionItems 寫入 %i 筆：權威帳本與正規化查詢副本 100%% 一致', async count => {
    const fsSim = createInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      instanceId: `p1-upsert-${count}`,
      dbFilePath: path.join(tempDir, `p1-upsert-${count}.json`),
      firestoreAdapter: fsSim.adapter
    });

    const items = Array.from({ length: count }, (_, idx) => ({
      id: `tx-batch-${count}-${idx + 1}`,
      storeId: 'BRANCH_A',
      type: 'INBOUND',
      docNo: `PO-${idx + 1}`,
      timestamp: '2026-12-16T08:00:00+08:00'
    }));

    const res = await store.upsertCollectionItems('scratch_inventory_tx_v1', items);
    expect(res.upsertedCount).toBe(count);
    expect(res.normalizedSync).toEqual({ totalCount: count, completedCount: count, failedIds: [] });

    // 逐筆比對權威帳本與正規化副本
    const ledger = await store.getSingleDoc('scratch_inventory_tx_v1');
    expect(ledger.payload).toHaveLength(count);
    for (const it of items) {
      const normDoc = fsSim.backing.get(`scratch_inventory_tx_v1/${it.id}`);
      expect(normDoc).toBeDefined();
      expect(normDoc.id).toBe(it.id);
      expect(normDoc.docNo).toBe(it.docNo);
    }
  });

  it('SharedCloudStore.executeAtomicMutation 寫入 26 筆且第 2 批中途失敗一次：自動重試補齊 26/26', async () => {
    const fsSim = createInMemoryFirestoreAdapter({ failBatchOnCall: 1 });
    const store = createSharedCloudStore({
      instanceId: 'p1-atomic-26',
      dbFilePath: path.join(tempDir, 'p1-atomic-26.json'),
      firestoreAdapter: fsSim.adapter
    });

    const items = Array.from({ length: 26 }, (_, idx) => ({
      id: `tx-atomic-26-${idx + 1}`,
      storeId: 'BRANCH_A',
      type: 'INBOUND',
      docNo: `PO-AT-${idx + 1}`,
      timestamp: '2026-12-16T08:00:00+08:00'
    }));

    const res = await store.executeAtomicMutation({
      opId: 'op-batch-26',
      storeId: 'BRANCH_A',
      upserts: { scratch_inventory_tx_v1: items }
    });

    // 前 25 筆於交易內寫入，第 26 筆於溢位分批遇 1 次失敗後自動重試成功
    expect(res.normalizedSync).toEqual({ totalCount: 1, completedCount: 1, failedIds: [] });
    for (const it of items) {
      expect(fsSim.backing.get(`scratch_inventory_tx_v1/${it.id}`)?.id).toBe(it.id);
    }
  });

  it('前端 syncClientNormalizedDocsInBatches 寫入 26 筆且第 2 批暫時失敗一次：完整寫入 26/26 零遺漏', async () => {
    const written = new Map<string, any>();
    let batchCalls = 0;

    const tasks = Array.from({ length: 26 }, (_, idx) => ({
      collectionKey: 'scratch_inventory_tx_v1',
      docId: `client-tx-${idx + 1}`,
      data: { id: `client-tx-${idx + 1}`, seq: idx + 1 }
    }));

    const res = await syncClientNormalizedDocsInBatches(tasks, {
      chunkSize: 20,
      maxRetries: 3,
      commitBatch: async chunk => {
        batchCalls++;
        if (batchCalls === 2) {
          throw new Error('transient network blip on chunk 2');
        }
        for (const t of chunk) {
          written.set(`${t.collectionKey}/${t.docId}`, t.data);
        }
      },
      commitSingle: async t => {
        written.set(`${t.collectionKey}/${t.docId}`, t.data);
      }
    });

    expect(res).toEqual({ totalCount: 26, completedCount: 26, failedIds: [] });
    expect(written.size).toBe(26);
    expect(batchCalls).toBe(3); // chunk1 ok (1), chunk2 fail (2), chunk2 retry ok (3)
    expect(written.get('scratch_inventory_tx_v1/client-tx-26')?.seq).toBe(26);
  });
});
