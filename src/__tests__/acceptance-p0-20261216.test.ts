import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  createSharedCloudStore,
  sellTickets,
  StoreDomainError,
  isStoreDomainError,
  type FirestoreAdapter
} from '../server/sharedCloudStore';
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
import type { ScratchProduct } from '../types';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-acceptance-20261216-'));
let caseCounter = 0;

// Local disk-mode unit tests simulate non-Cloud-Run environment
const prevKService = process.env.K_SERVICE;
delete process.env.K_SERVICE;

afterAll(() => {
  if (prevKService !== undefined) {
    process.env.K_SERVICE = prevKService;
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
});

function freshDbPath(label: string): string {
  caseCounter += 1;
  return path.join(tempDir, `${label}-${caseCounter}.json`);
}

function makeTestProduct(books: number, looseTickets: number, id = 'prod-test-1', ticketsPerBook = 100) {
  return {
    id,
    gameNo: '5501',
    name: '驗收測試彩券',
    denomination: 100,
    ticketsPerBook,
    bookPrice: 100 * ticketsPerBook,
    costPerBook: 90 * ticketsPerBook,
    barcode: '5501000001001',
    stockHQ: { books: 0, looseTickets: 0 },
    stockBranchA: { books, looseTickets },
    stockBranchB: { books: 0, looseTickets: 0 },
    stockBranchC: { books: 0, looseTickets: 0 },
    openedBooksCount: 0,
    currentStock: books * ticketsPerBook + looseTickets,
    updatedAt: '2026-12-16T08:00:00+08:00'
  };
}

function createTransactionalMockFirestore(options: { failCommitOnce?: boolean } = {}): {
  adapter: FirestoreAdapter;
  rawDocs: Map<string, { data: any; version: number }>;
  setFailNextCommit: (v: boolean) => void;
} {
  const rawDocs = new Map<string, { data: any; version: number }>();
  let failNextCommit = Boolean(options.failCommitOnce);

  const isPlainObj = (v: any): v is Record<string, any> =>
    Boolean(v && typeof v === 'object' && !Array.isArray(v));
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

  function applyMerge(existing: any, patch: any): any {
    const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (isIncSentinel(v)) {
        const prevNum = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
        out[k] = prevNum + v.delta;
      } else if (isPlainObj(v) && isPlainObj(out[k])) {
        out[k] = applyMerge(out[k], v);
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
    const nextData = merge && rec ? applyMerge(rec.data, payload) : materializeFresh(payload);
    rawDocs.set(docPath, {
      data: nextData,
      version: (rec?.version || 0) + 1
    });
  }

  let txQueue: Promise<any> = Promise.resolve();

  const adapter: FirestoreAdapter = {
    db: { __sharedDbId: 'acceptance-20261216-db' },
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
      const run = async () => {
        const stagedOps: Array<() => void> = [];
        let writeStarted = false;
        const tx = {
          get: async (ref: any) => {
            if (writeStarted) {
              throw new Error('FIRESTORE_TX_RULE_VIOLATION: get() called after set()');
            }
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            writeStarted = true;
            const cloned = deepClone(data);
            stagedOps.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
            return tx;
          },
          update: (ref: any, data: any) => {
            writeStarted = true;
            const cloned = deepClone(data);
            stagedOps.push(() => writeSnap(ref.path, cloned, true));
            return tx;
          },
          delete: (ref: any) => {
            writeStarted = true;
            stagedOps.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };
        const res = await updateFn(tx);
        if (failNextCommit) {
          failNextCommit = false;
          throw new Error('SIMULATED_PRE_COMMIT_ABORT');
        }
        stagedOps.forEach(fn => fn());
        return res;
      };
      const prev = txQueue;
      const next = prev.then(run, run);
      txQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    }) as any
  };

  return {
    adapter,
    rawDocs,
    setFailNextCommit: (v: boolean) => {
      failNextCommit = v;
    }
  };
}

describe('2026-12-16 複驗報告 12 案全數通過驗證（磁碟模式 + Firestore 交易模式）', () => {
  for (const mode of ['disk', 'firestore'] as const) {
    describe(`[${mode.toUpperCase()} 模式] 原始 SharedCloudStore 12 案`, () => {
      async function setupStore(books: number, looseTickets: number) {
        const dbFilePath = freshDbPath(`case-${mode}`);
        const mockFs = mode === 'firestore' ? createTransactionalMockFirestore() : null;
        const store = createSharedCloudStore({
          instanceId: `inst-${mode}-${caseCounter}`,
          dbFilePath,
          disableFirestore: mode === 'disk',
          ...(mockFs ? { firestoreAdapter: mockFs.adapter } : {})
        });
        await store.saveSingleDoc('products', [makeTestProduct(books, looseTickets)], { clientId: 'seed' });
        await store.saveSingleDoc('sales', [], { clientId: 'seed' });
        return { store, dbFilePath, mockFs };
      }

      async function getStock(store: ReturnType<typeof createSharedCloudStore>, id = 'prod-test-1') {
        const doc = await store.getSingleDoc('products');
        const p = (doc.payload || []).find((x: any) => x.id === id);
        return {
          books: p?.stockBranchA?.books ?? -1,
          loose: p?.stockBranchA?.looseTickets ?? -1,
          total: p?.currentStock ?? -1
        };
      }

      async function getSales(store: ReturnType<typeof createSharedCloudStore>) {
        const doc = await store.getSingleDoc('sales');
        return Array.isArray(doc.payload) ? doc.payload : [];
      }

      it('01: 1 本售 1 張 -> 剩 99 張 (0 本 99 張)', async () => {
        const { store } = await setupStore(1, 0);
        const res = await store.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'case-01' }
        );
        expect(res.applied).toBe(true);
        expect(await getStock(store)).toEqual({ books: 0, loose: 99, total: 99 });
      });

      it('02: 1 張售 1 張 -> 剩 0 張', async () => {
        const { store } = await setupStore(0, 1);
        const res = await store.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'case-02' }
        );
        expect(res.applied).toBe(true);
        expect(await getStock(store)).toEqual({ books: 0, loose: 0, total: 0 });
      });

      it('03: 0 張扣 1 張 -> 拒絕 (INSUFFICIENT_STOCK)，剩 0 張（禁止變 99）', async () => {
        const { store } = await setupStore(0, 0);
        await expect(
          store.applyAtomicStockDeltas(
            [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
            { opId: 'case-03' }
          )
        ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK', statusCode: 409 });
        expect(await getStock(store)).toEqual({ books: 0, loose: 0, total: 0 });
      });

      it('04: 1 張扣 2 張 -> 拒絕 (INSUFFICIENT_STOCK)，剩 1 張（禁止變 99）', async () => {
        const { store } = await setupStore(0, 1);
        await expect(
          store.applyAtomicStockDeltas(
            [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }],
            { opId: 'case-04' }
          )
        ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK', statusCode: 409 });
        expect(await getStock(store)).toEqual({ books: 0, loose: 1, total: 1 });
      });

      it('05: 0 張扣 0.5 張 -> 拒絕 (INVALID_STOCK_INPUT)，剩 0 張（禁止變 99.5）', async () => {
        const { store } = await setupStore(0, 0);
        await expect(
          store.applyAtomicStockDeltas(
            [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -0.5 }],
            { opId: 'case-05' }
          )
        ).rejects.toMatchObject({ code: 'INVALID_STOCK_INPUT', statusCode: 400 });
        expect(await getStock(store)).toEqual({ books: 0, loose: 0, total: 0 });
      });

      it('06: 不存在的商品扣 1 張並建銷售 -> 整筆拒絕 (PRODUCT_NOT_FOUND)，銷售零寫入', async () => {
        const { store } = await setupStore(0, 5);
        await expect(
          store.executeAtomicMutation({
            saleId: 'sale-case-06',
            stockDeltas: [{ productId: 'prod-missing-999', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
            upserts: { sales: [{ id: 'sale-case-06', qty: 1 }] }
          })
        ).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND', statusCode: 404 });
        expect(await getStock(store)).toEqual({ books: 0, loose: 5, total: 5 });
        expect(await getSales(store)).toHaveLength(0);
      });

      it('07: 5 張，正常與不存在的商品各扣 1 張 -> 整筆拒絕，剩 5 張且銷售零寫入', async () => {
        const { store } = await setupStore(0, 5);
        await expect(
          store.executeAtomicMutation({
            saleId: 'sale-case-07',
            stockDeltas: [
              { productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 },
              { productId: 'prod-missing-999', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }
            ],
            upserts: { sales: [{ id: 'sale-case-07', qty: 2 }] }
          })
        ).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND', statusCode: 404 });
        expect(await getStock(store)).toEqual({ books: 0, loose: 5, total: 5 });
        expect(await getSales(store)).toHaveLength(0);
      });

      it('08: 5 張，同單售 1 張重送 -> 剩 4 張、僅一筆銷售（冪等重送）', async () => {
        const { store } = await setupStore(0, 5);
        const first = await store.executeAtomicMutation({
          saleId: 'sale-case-08',
          clientId: 'pos-1',
          timestamp: 1797400001000,
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          upserts: { sales: [{ id: 'sale-case-08', qty: 1 }] }
        });
        expect(first.idempotentReplay).toBeUndefined();

        // Simulate lost-response retry with newer timestamp & different clientId
        const retry = await store.executeAtomicMutation({
          saleId: 'sale-case-08',
          clientId: 'pos-1-retry',
          timestamp: 1797400009000,
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          upserts: { sales: [{ id: 'sale-case-08', qty: 1 }] }
        });
        expect(retry.idempotentReplay).toBe(true);
        expect(await getStock(store)).toEqual({ books: 0, loose: 4, total: 4 });
        const sales = await getSales(store);
        expect(sales).toHaveLength(1);
        expect(sales[0].qty).toBe(1);
      });

      it('09: 5 張，同單先售 1 再改送 2 -> 拒絕改量 (409 IDEMPOTENCY_CONFLICT)，保留原單 qty=1 與剩 4 張', async () => {
        const { store } = await setupStore(0, 5);
        await store.executeAtomicMutation({
          saleId: 'sale-case-09',
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          upserts: { sales: [{ id: 'sale-case-09', qty: 1 }] }
        });

        await expect(
          store.executeAtomicMutation({
            saleId: 'sale-case-09',
            stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }],
            upserts: { sales: [{ id: 'sale-case-09', qty: 2 }] }
          })
        ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', statusCode: 409 });

        expect(await getStock(store)).toEqual({ books: 0, loose: 4, total: 4 });
        const sales = await getSales(store);
        expect(sales).toHaveLength(1);
        expect(sales[0].qty).toBe(1);
      });

      it('10: 5 張，同一儲存實例重送同 opId 扣 1 -> 剩 4 張', async () => {
        const { store } = await setupStore(0, 5);
        const r1 = await store.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'op-case-10' }
        );
        const r2 = await store.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'op-case-10' }
        );
        expect(r1.applied).toBe(true);
        expect(r2.applied).toBe(false);
        expect(r2.idempotentReplay).toBe(true);
        expect(await getStock(store)).toEqual({ books: 0, loose: 4, total: 4 });
      });

      it('11: 5 張，重建儲存實例後同 opId 再扣 1 -> 持久防重，仍剩 4 張', async () => {
        const { store, dbFilePath, mockFs } = await setupStore(0, 5);
        await store.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'op-case-11' }
        );

        // Rebuild a brand-new SharedCloudStore instance on the exact same storage backend
        const rebuiltStore = createSharedCloudStore({
          instanceId: `rebuilt-${mode}-${caseCounter}`,
          dbFilePath,
          disableFirestore: mode === 'disk',
          ...(mockFs ? { firestoreAdapter: mockFs.adapter } : {})
        });
        const replay = await rebuiltStore.applyAtomicStockDeltas(
          [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          { opId: 'op-case-11' }
        );
        expect(replay.applied).toBe(false);
        expect(replay.idempotentReplay).toBe(true);
        expect(await getStock(rebuiltStore)).toEqual({ books: 0, loose: 4, total: 4 });
      });

      it('12: 5 張，同實例並行兩張不同單各售 1 -> 剩 3 張、兩筆銷售', async () => {
        const { store } = await setupStore(0, 5);
        await Promise.all([
          store.executeAtomicMutation({
            saleId: 'sale-case-12-a',
            stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
            upserts: { sales: [{ id: 'sale-case-12-a', qty: 1 }] }
          }),
          store.executeAtomicMutation({
            saleId: 'sale-case-12-b',
            stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
            upserts: { sales: [{ id: 'sale-case-12-b', qty: 1 }] }
          })
        ]);
        expect(await getStock(store)).toEqual({ books: 0, loose: 3, total: 3 });
        const sales = await getSales(store);
        expect(sales).toHaveLength(2);
      });
    });
  }
});

describe('P0-01 / P0-02 / P0-03 延伸壓測：最後一張雙機搶售、>500 筆防重不淘汰、寫入前中斷零寫入、HTTP 400/404/409', () => {
  it('P0-01: sellTickets 純函式與伺服器端 ticketsPerBook 權威值（不採信前端竄改每本張數）', async () => {
    expect(sellTickets(1, 0, 100, 1)).toEqual({ books: 0, looseTickets: 99, opened: 1 });
    expect(sellTickets(0, 1, 100, 1)).toEqual({ books: 0, looseTickets: 0, opened: 0 });
    expect(() => sellTickets(0, 0, 100, 1)).toThrow(StoreDomainError);
    expect(() => sellTickets(0, 1, 100, 2)).toThrow(StoreDomainError);
    expect(() => sellTickets(0, 0, 100, 0.5)).toThrow(StoreDomainError);

    const store = createSharedCloudStore({
      dbFilePath: freshDbPath('perbook-auth'),
      disableFirestore: true
    });
    // Server product has ticketsPerBook = 50, 1 book
    await store.saveSingleDoc('products', [makeTestProduct(1, 0, 'prod-50', 50)], { clientId: 'seed' });
    // Client tries to pass ticketsPerBook: 1000 — server MUST ignore it and use 50!
    await store.applyAtomicStockDeltas(
      [{ productId: 'prod-50', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 1000 }],
      { opId: 'op-perbook' }
    );
    const after = (await store.getSingleDoc('products')).payload[0];
    expect(after.stockBranchA).toEqual({ books: 0, looseTickets: 49 });
  });

  it('P0-01: 最後一張雙機同時搶售 -> 僅 1 筆成交、另 1 筆回傳 INSUFFICIENT_STOCK，期末剩 0 張', async () => {
    const mockFs = createTransactionalMockFirestore();
    const storeA = createSharedCloudStore({
      instanceId: 'pos-a',
      dbFilePath: freshDbPath('race-a'),
      firestoreAdapter: mockFs.adapter
    });
    const storeB = createSharedCloudStore({
      instanceId: 'pos-b',
      dbFilePath: freshDbPath('race-b'),
      firestoreAdapter: mockFs.adapter
    });
    await storeA.saveSingleDoc('products', [makeTestProduct(0, 1)], { clientId: 'seed' });
    await storeA.saveSingleDoc('sales', [], { clientId: 'seed' });

    const results = await Promise.allSettled([
      storeA.executeAtomicMutation({
        saleId: 'sale-last-a',
        clientId: 'pos-a',
        stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
        upserts: { sales: [{ id: 'sale-last-a', qty: 1 }] }
      }),
      storeB.executeAtomicMutation({
        saleId: 'sale-last-b',
        clientId: 'pos-b',
        stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
        upserts: { sales: [{ id: 'sale-last-b', qty: 1 }] }
      })
    ]);

    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(isStoreDomainError(rejected[0].reason) && rejected[0].reason.code).toBe('INSUFFICIENT_STOCK');

    const prodAfter = (await storeA.getSingleDoc('products')).payload[0];
    expect(prodAfter.stockBranchA).toEqual({ books: 0, looseTickets: 0 });
    const salesAfter = (await storeA.getSingleDoc('sales')).payload;
    expect(salesAfter).toHaveLength(1);
  });

  it('P0-02: 寫入前中斷應零寫入（Firestore 交易中止不落盤、不產生半套銷售或半套扣庫）', async () => {
    const mockFs = createTransactionalMockFirestore();
    const store = createSharedCloudStore({
      instanceId: 'abort-test',
      dbFilePath: freshDbPath('abort-test'),
      firestoreAdapter: mockFs.adapter
    });
    await store.saveSingleDoc('products', [makeTestProduct(0, 5)], { clientId: 'seed' });
    await store.saveSingleDoc('sales', [], { clientId: 'seed' });

    mockFs.setFailNextCommit(true);
    await expect(
      store.executeAtomicMutation({
        saleId: 'sale-abort-1',
        stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
        upserts: { sales: [{ id: 'sale-abort-1', qty: 1 }] }
      })
    ).rejects.toThrow('SIMULATED_PRE_COMMIT_ABORT');

    // Zero writes occurred!
    const prodAfter = (await store.getSingleDoc('products')).payload[0];
    expect(prodAfter.stockBranchA).toEqual({ books: 0, looseTickets: 5 });
    expect((await store.getSingleDoc('sales')).payload).toHaveLength(0);

    // Retry with same saleId after transient abort succeeds cleanly
    const retryRes = await store.executeAtomicMutation({
      saleId: 'sale-abort-1',
      stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
      upserts: { sales: [{ id: 'sale-abort-1', qty: 1 }] }
    });
    expect(retryRes.idempotentReplay).toBeUndefined();
    expect((await store.getSingleDoc('products')).payload[0].stockBranchA).toEqual({ books: 0, looseTickets: 4 });
    expect((await store.getSingleDoc('sales')).payload).toHaveLength(1);
  });

  it('P0-03: 超過 500 筆（520 筆）操作後重送第 1 筆 opId 仍具備持久冪等防重（絕不淘汰）、且雙機同時重送同 opId 僅扣一次', async () => {
    const dbFilePath = freshDbPath('over-500-ops');
    const store = createSharedCloudStore({
      instanceId: 'over-500-inst',
      dbFilePath,
      disableFirestore: true
    });
    await store.saveSingleDoc('products', [makeTestProduct(10, 0)], { clientId: 'seed' });

    // Op #1 deducts 1 ticket (1000 -> 999)
    await store.applyAtomicStockDeltas(
      [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
      { opId: 'op-first-ever' }
    );

    // Run 520 distinct ops (+1 loose each -> net +520 tickets)
    for (let i = 1; i <= 520; i++) {
      await store.applyAtomicStockDeltas(
        [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: 1 }],
        { opId: `op-bulk-${i}` }
      );
    }

    const beforeReplay = (await store.getSingleDoc('products')).payload[0].currentStock;
    expect(beforeReplay).toBe(1000 - 1 + 520);

    // Rebuild store instance AND concurrently replay op-first-ever from two terminals
    const rebuiltA = createSharedCloudStore({ instanceId: 'rebuilt-a', dbFilePath, disableFirestore: true });
    const rebuiltB = createSharedCloudStore({ instanceId: 'rebuilt-b', dbFilePath, disableFirestore: true });
    const [resA, resB] = await Promise.all([
      rebuiltA.applyAtomicStockDeltas(
        [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
        { opId: 'op-first-ever' }
      ),
      rebuiltB.applyAtomicStockDeltas(
        [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
        { opId: 'op-first-ever' }
      )
    ]);

    expect(resA.applied).toBe(false);
    expect(resB.applied).toBe(false);
    expect((await rebuiltA.getSingleDoc('products')).payload[0].currentStock).toBe(beforeReplay);

    // Also test dual-terminal concurrent first-send of the exact same brand-new opId -> deducts only ONCE
    await Promise.all([
      rebuiltA.applyAtomicStockDeltas(
        [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }],
        { opId: 'op-concurrent-dup' }
      ),
      rebuiltB.applyAtomicStockDeltas(
        [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }],
        { opId: 'op-concurrent-dup' }
      )
    ]);
    expect((await rebuiltA.getSingleDoc('products')).payload[0].currentStock).toBe(beforeReplay - 2);
  });

  it('P0-01/02/03 HTTP API: /api/sync/atomic-transaction 回傳精確 400/404/409 狀態碼，失敗時絕不推播 SSE', async () => {
    const store = createSharedCloudStore({
      instanceId: 'http-domain-err',
      dbFilePath: freshDbPath('http-domain-err'),
      disableFirestore: true
    });
    await store.saveSingleDoc('products', [makeTestProduct(0, 2)], { clientId: 'seed' });
    await store.saveSingleDoc('sales', [], { clientId: 'seed' });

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
    const sseEvents: any[] = [];
    const sseAbort = new AbortController();

    try {
      // Subscribe SSE
      const sseReady = new Promise<void>(resolve => {
        fetch(`${baseUrl}/api/sync/events`, { signal: sseAbort.signal })
          .then(async res => {
            const reader = res.body?.getReader();
            if (!reader) return;
            const dec = new TextDecoder();
            let buf = '';
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              const chunks = buf.split('\n\n');
              buf = chunks.pop() || '';
              for (const c of chunks) {
                const dataLine = c.split('\n').find(l => l.startsWith('data: '));
                if (!dataLine) continue;
                const parsed = JSON.parse(dataLine.slice(6));
                if (parsed.type === 'connected') resolve();
                else sseEvents.push(parsed);
              }
            }
          })
          .catch(() => {});
      });
      await sseReady;

      // 400 INVALID_STOCK_INPUT (fractional)
      const r400 = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: 'http-s-400',
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -0.5 }],
          upserts: { sales: [{ id: 'http-s-400', qty: 0.5 }] }
        })
      });
      expect(r400.status).toBe(400);
      expect((await r400.json()).errorCode).toBe('INVALID_STOCK_INPUT');

      // 404 PRODUCT_NOT_FOUND
      const r404 = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: 'http-s-404',
          stockDeltas: [{ productId: 'prod-ghost', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          upserts: { sales: [{ id: 'http-s-404', qty: 1 }] }
        })
      });
      expect(r404.status).toBe(404);
      expect((await r404.json()).errorCode).toBe('PRODUCT_NOT_FOUND');

      // 409 INSUFFICIENT_STOCK
      const r409Stock = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: 'http-s-409-stock',
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -5 }],
          upserts: { sales: [{ id: 'http-s-409-stock', qty: 5 }] }
        })
      });
      expect(r409Stock.status).toBe(409);
      expect((await r409Stock.json()).errorCode).toBe('INSUFFICIENT_STOCK');

      // Zero SSE events emitted after 3 failed transactions!
      await new Promise(r => setTimeout(r, 30));
      expect(sseEvents).toHaveLength(0);

      // Valid sale succeeds (200) & emits 1 SSE
      const r200 = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: 'http-s-ok',
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }],
          upserts: { sales: [{ id: 'http-s-ok', qty: 1 }] }
        })
      });
      expect(r200.status).toBe(200);

      // Same saleId with modified qty -> 409 IDEMPOTENCY_CONFLICT
      const r409Conflict = await fetch(`${baseUrl}/api/sync/atomic-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saleId: 'http-s-ok',
          stockDeltas: [{ productId: 'prod-test-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }],
          upserts: { sales: [{ id: 'http-s-ok', qty: 2 }] }
        })
      });
      expect(r409Conflict.status).toBe(409);
      expect((await r409Conflict.json()).errorCode).toBe('IDEMPOTENCY_CONFLICT');

      await new Promise(r => setTimeout(r, 30));
      expect(sseEvents).toHaveLength(1);
    } finally {
      sseAbort.abort();
      await new Promise<void>(resolve => {
        (server as any).closeAllConnections?.();
        server.close(() => resolve());
      });
    }
  });
});

describe('P0-04 採購單 ID 防撞號驗證（固定同一毫秒連開兩單、保留 po-batch- 前綴）', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));
    const branchManager = INITIAL_USER_ACCOUNTS.find(a => a.storeId === 'BRANCH_A') || INITIAL_USER_ACCOUNTS[0];
    setSessionUserId(branchManager.id);
  });

  it('固定同一毫秒連開兩張整批進貨單與標準採購單，ID 必不重複且保留 po-batch- / po- 前綴', async () => {
    const productA: ScratchProduct = {
      id: 'prod-po-collision-a',
      gameNo: '5199',
      name: '好運連連A',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      costPerBook: 18000,
      topPrize: '200萬元',
      barcode: '028215-001',
      barcodePrefix: '028215',
      status: 'active',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      openedBooksCount: 0,
      currentStock: 0,
      createdAt: '2026-12-16T08:00:00+08:00',
      updatedAt: '2026-12-16T08:00:00+08:00'
    } as any;
    const productB: ScratchProduct = {
      id: 'prod-po-collision-b',
      gameNo: '5198',
      name: '好運連連B',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      costPerBook: 18000,
      topPrize: '200萬元',
      barcode: '024670-001',
      barcodePrefix: '024670',
      status: 'active',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      openedBooksCount: 0,
      currentStock: 0,
      createdAt: '2026-12-16T08:00:00+08:00',
      updatedAt: '2026-12-16T08:00:00+08:00'
    } as any;
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([productA, productB]));

    const fixedNow = 1797400000000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const r1 = await api.inboundBatchBooks({
        barcodeOrTicket: '028215-001',
        bookCount: 1,
        productId: productA.id,
        targetStore: 'BRANCH_A',
        operatorName: '朝富店店長'
      });
      const r2 = await api.inboundBatchBooks({
        barcodeOrTicket: '024670-001',
        bookCount: 1,
        poId: r1.po!.id,
        targetStore: 'BRANCH_A',
        operatorName: '朝富店店長'
      });

      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(r1.po?.id).toMatch(/^po-batch-/);
      expect(r2.po?.id).toMatch(/^po-batch-/);
      expect(r2.po?.id).not.toBe(r1.po?.id);

      const po1 = await api.createPurchaseOrder({ targetStore: 'BRANCH_A', totalBooks: 1 });
      const po2 = await api.createPurchaseOrder({ targetStore: 'BRANCH_A', totalBooks: 2 });
      expect(po1.id).toMatch(/^po-/);
      expect(po2.id).toMatch(/^po-/);
      expect(po2.id).not.toBe(po1.id);

      const allPos = await api.getPurchaseOrders();
      const ids = new Set(allPos.map(p => p.id));
      expect(ids.size).toBe(allPos.length);
      expect(allPos.length).toBeGreaterThanOrEqual(4);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
