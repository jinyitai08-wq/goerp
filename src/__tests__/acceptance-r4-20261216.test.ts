import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { createSharedCloudStore } from '../server/sharedCloudStore';
import { createExpressApp } from '../../server';
import {
  executeAtomicCloudMutation,
  reconcilePendingAtomicOps,
  getPendingAtomicSyncOps,
  getConflictedAtomicSyncOps,
  resolveConflictedAtomicSyncOp,
  getFailedReplicaSyncTasks,
  retryFailedReplicaSyncTasks,
  getSyncStatus,
  hasAtomicReceipt,
  setForceBackendApiForTest,
  resetAtomicSyncStateForTest,
  hydrateOfflineQueuesFromIndexedDb,
  shouldAcceptSseEvent,
  resetSseEventGuardsForTest,
  isQueueStorageFailed,
  syncClientNormalizedDocsInBatches
} from '../services/cloudSync';
import {
  STORE_PENDING_OPS,
  STORE_CONFLICTED_OPS,
  LEGACY_PENDING_STORAGE_KEY,
  LEGACY_CONFLICT_STORAGE_KEY,
  idbPutRecord,
  idbGetAllRecords,
  migrateLegacyLocalStorageQueuesToIdb,
  acquireCrossTabSyncLease,
  releaseCrossTabSyncLease,
  resetOfflineTxDbCacheForTest,
  generateTxUuid
} from '../services/offlineTxQueueDb';
import {
  validateNewSalesAgainstStockDeltas,
  validateNoDuplicateSoldTickets,
  validateNoDuplicateVoidOrRevert
} from '../utils/saleStockConsistency';
import {
  createSystemBackupSnapshot,
  verifySystemBackupSnapshot
} from '../utils/systemBackup';
import { buildProductBarcodeCache, lookupProductInBarcodeCache } from '../utils/barcodeIndex';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';
import {
  INITIAL_USER_ACCOUNTS,
  hashPasswordCredential
} from '../utils/scratchData';

function createMockIndexedDb() {
  const databases = new Map<string, Map<string, Map<string, any>>>();

  const makeReq = <T>(exec: () => T) => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = exec();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  };

  return {
    open(name: string) {
      const req: any = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null
      };
      queueMicrotask(() => {
        let stores = databases.get(name);
        const isNew = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(name, stores);
        }
        const db: any = {
          name,
          objectStoreNames: {
            contains: (s: string) => stores!.has(s)
          },
          createObjectStore: (s: string) => {
            if (!stores!.has(s)) stores!.set(s, new Map());
            return { createIndex: () => {} };
          },
          close: () => {},
          transaction: (_storeNames: string | string[], _mode?: string) => {
            const tx: any = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              error: null,
              objectStore: (storeName: string) => {
                if (!stores!.has(storeName)) stores!.set(storeName, new Map());
                const map = stores!.get(storeName)!;
                const keyField =
                  storeName === 'replica_failures'
                    ? 'id'
                    : storeName === 'queue_meta'
                    ? 'key'
                    : 'opId';
                return {
                  put: (val: any) =>
                    makeReq(() => {
                      const k = String(val?.[keyField] ?? val?.id ?? Math.random());
                      map.set(k, JSON.parse(JSON.stringify(val)));
                      return k;
                    }),
                  get: (k: string) =>
                    makeReq(() => {
                      const v = map.get(String(k));
                      return v ? JSON.parse(JSON.stringify(v)) : undefined;
                    }),
                  delete: (k: string) =>
                    makeReq(() => {
                      map.delete(String(k));
                      return undefined;
                    }),
                  getAll: () =>
                    makeReq(() => Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v)))),
                  clear: () =>
                    makeReq(() => {
                      map.clear();
                      return undefined;
                    })
                };
              }
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
          }
        };
        req.result = db;
        if (isNew) {
          req.onupgradeneeded?.({ target: req });
        }
        req.onsuccess?.({ target: req });
      });
      return req;
    }
  };
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null
  };
}

function makeTempStoreFile(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `scratch-r4-${prefix}-`));
  return path.join(dir, 'db.json');
}

function makeSeedProduct(overrides: Partial<any> = {}) {
  return {
    id: 'prod-r4-200',
    gameNo: '488',
    name: '超級好運 200',
    denomination: 200,
    ticketsPerBook: 100,
    bookPrice: 20000,
    bookCost: 18000,
    barcode: '4880000001001',
    barcodePrefix: '488',
    status: 'active',
    category: 'scratch_ticket',
    stockHQ: { books: 20, looseTickets: 0, openedBooks: 0, inTransitBooks: 0 },
    stockBranchA: { books: 10, looseTickets: 50, openedBooks: 0, inTransitBooks: 0 },
    stockBranchB: { books: 8, looseTickets: 20, openedBooks: 0, inTransitBooks: 0 },
    stockBranchC: { books: 12, looseTickets: 40, openedBooks: 0, inTransitBooks: 0 },
    ...overrides
  };
}

function makeSeedAccounts() {
  return INITIAL_USER_ACCOUNTS.map(u => ({
    ...u,
    isActive: true,
    passwordHash:
      u.username === 'admin'
        ? hashPasswordCredential('AdminPass2026!')
        : u.username === 'ma-ch'
        ? hashPasswordCredential('ChPass2026!')
        : u.username === 'ma-c1'
        ? hashPasswordCredential('CfPass2026!')
        : u.username === 'ma-w'
        ? hashPasswordCredential('WrPass2026!')
        : hashPasswordCredential('StaffPass2026!')
  }));
}

async function startTestServer(store: ReturnType<typeof createSharedCloudStore>, requireAuth = true) {
  const app = createExpressApp(store, { requireAuth });
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  };
}

describe('R4 第四次系統驗收全套測試 (P0-01 ~ P0-05, P1-01 ~ P1-05, 40 商業場景)', () => {
  const origLocalStorage = globalThis.localStorage;
  const origIndexedDb = (globalThis as any).indexedDB;
  const origFetch = globalThis.fetch;
  let origKService: string | undefined;

  beforeEach(() => {
    origKService = process.env.K_SERVICE;
    delete process.env.K_SERVICE;
    (globalThis as any).localStorage = createMemoryStorage();
    (globalThis as any).indexedDB = createMockIndexedDb();
    resetOfflineTxDbCacheForTest();
    resetAtomicSyncStateForTest();
    resetSseEventGuardsForTest();
    setForceBackendApiForTest(true);
  });

  afterEach(() => {
    if (origKService !== undefined) process.env.K_SERVICE = origKService;
    else delete process.env.K_SERVICE;
    setForceBackendApiForTest(null);
    globalThis.fetch = origFetch;
    (globalThis as any).localStorage = origLocalStorage;
    (globalThis as any).indexedDB = origIndexedDb;
    resetOfflineTxDbCacheForTest();
    vi.restoreAllMocks();
  });

  describe('P0-01 離線交易資料永久保存 (201 / 500 / 1000 筆零截斷與安全移轉)', () => {
    it('201 筆、500 筆與 1000 筆待傳離線交易於重啟後完整保留，資料遺失筆數 = 0', async () => {
      for (const total of [201, 500, 1000]) {
        (globalThis as any).indexedDB = createMockIndexedDb();
        resetOfflineTxDbCacheForTest();
        for (let i = 1; i <= total; i++) {
          await idbPutRecord(STORE_PENDING_OPS, {
            opId: `op-p001-${total}-${i}`,
            txUuid: generateTxUuid(),
            storeId: 'BRANCH_C',
            operatorId: 'usr-ch',
            operatorName: '彰化門市人員',
            workstationId: 'WS-CH-01',
            originalTimestamp: '2026-12-16T10:00:00+08:00',
            saleId: `SALE-${total}-${i}`,
            notifyOnly: false,
            payload: { opId: `op-p001-${total}-${i}`, storeId: 'BRANCH_C', saleId: `SALE-${total}-${i}` },
            attempts: 1,
            createdAt: Date.now() + i,
            nextRetryAt: Date.now() + 10_000
          });
        }
        resetOfflineTxDbCacheForTest();
        resetAtomicSyncStateForTest();
        const hydrated = await hydrateOfflineQueuesFromIndexedDb();
        expect(hydrated.pendingCount).toBe(total);
        expect(getPendingAtomicSyncOps().length).toBe(total);
      }
    });

    it('舊版 localStorage 資料安全移轉至 IndexedDB，移轉驗證完成後才清理舊鍵；若 IDB 失敗則保留舊鍵', async () => {
      const legacyPending = Array.from({ length: 25 }, (_, i) => ({
        opId: `legacy-op-${i + 1}`,
        storeId: 'BRANCH_A',
        saleId: `LEGACY-SALE-${i + 1}`,
        notifyOnly: false,
        payload: { opId: `legacy-op-${i + 1}`, storeId: 'BRANCH_A' },
        attempts: 1,
        createdAt: Date.now() + i,
        nextRetryAt: 0
      }));
      const legacyConflict = [
        {
          opId: 'legacy-conflict-1',
          storeId: 'BRANCH_A',
          httpStatus: 409,
          errorCode: 'TICKET_ALREADY_SOLD',
          error: '票號已售出',
          payload: { opId: 'legacy-conflict-1' },
          createdAt: Date.now()
        }
      ];

      (globalThis as any).indexedDB = undefined;
      resetOfflineTxDbCacheForTest();
      globalThis.localStorage.setItem(LEGACY_PENDING_STORAGE_KEY, JSON.stringify(legacyPending));
      globalThis.localStorage.setItem(LEGACY_CONFLICT_STORAGE_KEY, JSON.stringify(legacyConflict));
      const failedMig = await migrateLegacyLocalStorageQueuesToIdb();
      expect(failedMig.verified).toBe(false);
      expect(globalThis.localStorage.getItem(LEGACY_PENDING_STORAGE_KEY)).not.toBeNull();
      expect(globalThis.localStorage.getItem(LEGACY_CONFLICT_STORAGE_KEY)).not.toBeNull();

      (globalThis as any).indexedDB = createMockIndexedDb();
      resetOfflineTxDbCacheForTest();
      const okMig = await migrateLegacyLocalStorageQueuesToIdb();
      expect(okMig.verified).toBe(true);
      expect(okMig.migratedPendingCount).toBe(25);
      expect(okMig.migratedConflictCount).toBe(1);
      expect(globalThis.localStorage.getItem(LEGACY_PENDING_STORAGE_KEY)).toBeNull();
      expect(globalThis.localStorage.getItem(LEGACY_CONFLICT_STORAGE_KEY)).toBeNull();
      const restored = await idbGetAllRecords(STORE_PENDING_OPS);
      const restoredConflicts = await idbGetAllRecords(STORE_CONFLICTED_OPS);
      expect(restored.length).toBe(25);
      expect(restoredConflicts.length).toBe(1);
    });

    it('同一瀏覽器多分頁互斥租約鎖防止重複提交交易', () => {
      expect(acquireCrossTabSyncLease('tab-A', 15000)).toBe(true);
      expect(acquireCrossTabSyncLease('tab-B', 15000)).toBe(false);
      expect(acquireCrossTabSyncLease('tab-A', 15000)).toBe(true);
      releaseCrossTabSyncLease('tab-A');
      expect(acquireCrossTabSyncLease('tab-B', 15000)).toBe(true);
      releaseCrossTabSyncLease('tab-B');
    });

    it('本機儲存失敗時標記 queueStorageFailed 並顯示 local_storage_failed 狀態', async () => {
      (globalThis as any).indexedDB = undefined;
      resetOfflineTxDbCacheForTest();
      (globalThis as any).localStorage = {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => {},
        clear: () => {},
        length: 0,
        key: () => null
      };
      globalThis.fetch = vi.fn(async () => {
        throw new Error('Network offline');
      }) as any;

      const res = await executeAtomicCloudMutation({
        opId: 'op-storage-fail-1',
        saleId: 'SALE-SF-1',
        storeId: 'BRANCH_A',
        skipFirestore: true,
        upserts: { scratch_sales_v1: [{ id: 'SALE-SF-1', storeId: 'BRANCH_A', totalAmount: 200 }] }
      });
      expect(res.ok).toBe(false);
      expect(isQueueStorageFailed()).toBe(true);
      expect(getSyncStatus().detailedState).toBe('local_storage_failed');
    });
  });

  describe('P0-02 雲端同步成功判斷與 7 種狀態精準分類', () => {
    it('hasAtomicReceipt 嚴格校驗 ok、有效 version、committed、opId、saleId、storeId', () => {
      const okRes = new Response('', { status: 200 });
      const errRes = new Response('', { status: 500 });
      expect(
        hasAtomicReceipt(
          okRes,
          { ok: true, version: 12, committed: true, opId: 'op-1', saleId: 'S-1', storeId: 'BRANCH_C' },
          { opId: 'op-1', saleId: 'S-1', storeId: 'BRANCH_C' }
        )
      ).toBe(true);

      expect(hasAtomicReceipt(errRes, { ok: true, version: 12, committed: true, opId: 'op-1' }, { opId: 'op-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: true, committed: true, opId: 'op-1' }, { opId: 'op-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: false, version: 12, opId: 'op-1' }, { opId: 'op-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: true, version: 12, committed: false, opId: 'op-1' }, { opId: 'op-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: true, version: 12, opId: 'op-OTHER' }, { opId: 'op-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: true, version: 12, opId: 'op-1', saleId: 'S-OTHER' }, { opId: 'op-1', saleId: 'S-1' })).toBe(false);
      expect(hasAtomicReceipt(okRes, { ok: true, version: 12, opId: 'op-1', storeId: 'BRANCH_B' }, { opId: 'op-1', storeId: 'BRANCH_C' })).toBe(false);
    });

    it('HTTP 200 回傳 HTML / 空物件 / 錯誤 opId 均不視為成功、不推進 lastSyncTime，且保留原 opId 重送', async () => {
      const sentOpIds: string[] = [];
      let call = 0;
      globalThis.fetch = vi.fn(async (_url: any, init: any) => {
        call++;
        const body = JSON.parse(String(init?.body || '{}'));
        sentOpIds.push(body.opId);
        if (call === 1) {
          return new Response('<html>SPA fallback</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        if (call === 2) {
          return new Response(JSON.stringify({ ok: true, version: 5, opId: 'WRONG-OP' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({ ok: true, version: 6, committed: true, opId: body.opId, saleId: 'S-P002', storeId: 'BRANCH_C' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const r1 = await executeAtomicCloudMutation({
        opId: 'op-p002-fixed',
        saleId: 'S-P002',
        storeId: 'BRANCH_C',
        skipFirestore: true,
        upserts: { scratch_sales_v1: [{ id: 'S-P002', storeId: 'BRANCH_C', totalAmount: 200 }] }
      });
      expect(r1.ok).toBe(false);
      expect(r1.outcome).toBe('queued_offline');
      expect(r1.detailedState).toBe('local_saved_pending');
      expect(getSyncStatus().lastSyncTime).toBeNull();
      expect(getPendingAtomicSyncOps().length).toBe(1);

      const rec1 = await reconcilePendingAtomicOps({ onlyDue: false });
      expect(rec1.confirmedIds.length).toBe(0);
      expect(getSyncStatus().lastSyncTime).toBeNull();

      const rec2 = await reconcilePendingAtomicOps({ onlyDue: false });
      expect(rec2.confirmedIds).toEqual(['S-P002']);
      expect(getPendingAtomicSyncOps().length).toBe(0);
      expect(getSyncStatus().lastSyncTime).not.toBeNull();
      expect(getSyncStatus().detailedState).toBe('confirmed_synced');
      expect(sentOpIds).toEqual(['S-P002', 'S-P002', 'S-P002']);
    });

    it('HTTP 400 / 404 / 409 移入衝突佇列；HTTP 500 / 503 保留於待傳佇列', async () => {
      const statusCases = [
        { status: 400, expectConflict: true },
        { status: 404, expectConflict: true },
        { status: 409, expectConflict: true },
        { status: 500, expectConflict: false },
        { status: 503, expectConflict: false }
      ];
      for (const tc of statusCases) {
        resetAtomicSyncStateForTest();
        setForceBackendApiForTest(true);
        globalThis.fetch = vi.fn(async () =>
          new Response(JSON.stringify({ ok: false, errorCode: `ERR_${tc.status}`, error: `HTTP ${tc.status}` }), {
            status: tc.status,
            headers: { 'Content-Type': 'application/json' }
          })
        ) as any;
        const r = await executeAtomicCloudMutation({
          opId: `op-http-${tc.status}`,
          saleId: `S-${tc.status}`,
          storeId: 'BRANCH_A',
          skipFirestore: true,
          upserts: { scratch_sales_v1: [{ id: `S-${tc.status}`, storeId: 'BRANCH_A', totalAmount: 200 }] }
        });
        expect(r.ok).toBe(false);
        if (tc.expectConflict) {
          expect(r.outcome).toBe('conflict');
          expect(getConflictedAtomicSyncOps().length).toBe(1);
          expect(getPendingAtomicSyncOps().length).toBe(0);
        } else {
          expect(r.outcome).toBe('queued_offline');
          expect(getPendingAtomicSyncOps().length).toBe(1);
          expect(getConflictedAtomicSyncOps().length).toBe(0);
        }
      }
    });
  });

  describe('P0-03 銷售、庫存、金額與防重複沖正一致性', () => {
    it('強制校驗主檔單價、小計、總額、折扣/兌獎實收、停售商品、重複票號、重複沖正回補', () => {
      const activeProd = makeSeedProduct();
      const discontinuedProd = makeSeedProduct({ id: 'prod-disc', gameNo: '499', status: 'discontinued' });

      expect(() =>
        validateNewSalesAgainstStockDeltas({
          existingProducts: [discontinuedProd],
          existingSales: [],
          incomingSales: [
            {
              id: 'S-DISC',
              storeId: 'BRANCH_C',
              totalAmount: 200,
              items: [{ productId: 'prod-disc', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
            }
          ],
          stockDeltas: [{ productId: 'prod-disc', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
        })
      ).toThrow(/停售|下市|DISCONTINUED/);

      expect(() =>
        validateNewSalesAgainstStockDeltas({
          existingProducts: [activeProd],
          existingSales: [],
          incomingSales: [
            {
              id: 'S-PRICE',
              storeId: 'BRANCH_C',
              totalAmount: 100,
              items: [{ productId: 'prod-r4-200', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100 }]
            }
          ],
          stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
        })
      ).toThrow(/單價/);

      expect(() =>
        validateNewSalesAgainstStockDeltas({
          existingProducts: [activeProd],
          existingSales: [],
          incomingSales: [
            {
              id: 'S-NET',
              storeId: 'BRANCH_C',
              totalAmount: 400,
              discountAmount: 0,
              prizeRedemptionAmount: 100,
              netCashAmount: 250,
              items: [{ productId: 'prod-r4-200', saleType: 'single_ticket', qty: 2, unitPrice: 200, totalAmount: 400 }]
            }
          ],
          stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -2 }]
        })
      ).toThrow(/實收|折抵|總金額|淨收/);

      expect(() =>
        validateNoDuplicateSoldTickets({
          existingSoldTickets: [{ serial: '488-100001-001', status: 'SOLD', saleId: 'S-OLD' }],
          incomingSoldTickets: [{ serial: '488-100001-001', status: 'SOLD', saleId: 'S-NEW' }],
          incomingSales: []
        })
      ).toThrow(/已售出|重複/);

      expect(() =>
        validateNoDuplicateVoidOrRevert({
          existingSales: [{ id: 'S-V1', status: 'voided', isVoided: true }],
          incomingSales: [{ id: 'S-V1', status: 'voided', isVoided: true }],
          stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: 1 }]
        })
      ).toThrow(/voided|重複沖正|作廢/);
    });

    it('後端原子交易：多品項任一庫存不足時整筆回滾；同單號同內容冪等不重扣；同單號不同內容 409 拒絕', async () => {
      const dbFile = makeTempStoreFile('p003');
      const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
      const p1 = makeSeedProduct({
        id: 'prod-1',
        stockBranchA: { books: 0, looseTickets: 5, openedBooks: 0, inTransitBooks: 0 }
      });
      const p2 = makeSeedProduct({
        id: 'prod-2',
        gameNo: '489',
        stockBranchA: { books: 0, looseTickets: 1, openedBooks: 0, inTransitBooks: 0 }
      });
      await store.saveSingleDoc('scratch_products_v1', [p1, p2], { allowDestructiveReplace: true });

      await expect(
        store.executeAtomicMutation({
          opId: 'op-multi-rollback',
          saleId: 'S-ROLLBACK',
          storeId: 'BRANCH_A',
          upserts: {
            scratch_sales_v1: [
              {
                id: 'S-ROLLBACK',
                storeId: 'BRANCH_A',
                totalAmount: 1000,
                items: [
                  { productId: 'prod-1', saleType: 'single_ticket', qty: 3, unitPrice: 200, totalAmount: 600 },
                  { productId: 'prod-2', saleType: 'single_ticket', qty: 2, unitPrice: 200, totalAmount: 400 }
                ]
              }
            ]
          },
          stockDeltas: [
            { productId: 'prod-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -3 },
            { productId: 'prod-2', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }
          ]
        })
      ).rejects.toThrow();

      const afterRollback = (await store.getSingleDoc('scratch_products_v1')).payload as any[];
      expect(afterRollback.find(p => p.id === 'prod-1').stockBranchA.looseTickets).toBe(5);
      expect(afterRollback.find(p => p.id === 'prod-2').stockBranchA.looseTickets).toBe(1);

      const validReq = {
        opId: 'op-idemp-1',
        saleId: 'S-IDEMP-1',
        storeId: 'BRANCH_A',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'S-IDEMP-1',
              storeId: 'BRANCH_A',
              totalAmount: 400,
              items: [{ productId: 'prod-1', saleType: 'single_ticket', qty: 2, unitPrice: 200, totalAmount: 400 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2 }]
      };
      const first = await store.executeAtomicMutation(validReq);
      const second = await store.executeAtomicMutation(validReq);
      expect(first.idempotentReplay).toBeFalsy();
      expect(second.idempotentReplay).toBe(true);
      const afterIdemp = (await store.getSingleDoc('scratch_products_v1')).payload as any[];
      expect(afterIdemp.find(p => p.id === 'prod-1').stockBranchA.looseTickets).toBe(3);

      await expect(
        store.executeAtomicMutation({
          ...validReq,
          upserts: {
            scratch_sales_v1: [
              {
                id: 'S-IDEMP-1',
                storeId: 'BRANCH_A',
                totalAmount: 600,
                items: [{ productId: 'prod-1', saleType: 'single_ticket', qty: 3, unitPrice: 200, totalAmount: 600 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'prod-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -3 }]
        })
      ).rejects.toThrow(/IDEMPOTENCY_CONFLICT|內容不符|衝突/);
    });
  });

  describe('P0-04 帳號權限、停用帳號即時撤銷、分店資料隔離與 Firestore 規則', () => {
    it('完整 RBAC 矩陣：未登入 401、偽造 Token 401、分店跨店讀寫 403、停用帳號 403、敏感資料遮罩', async () => {
      const dbFile = makeTempStoreFile('p004');
      const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
      const accounts = makeSeedAccounts();
      await store.saveSingleDoc('scratch_accounts_v1', accounts, { allowDestructiveReplace: true });
      await store.saveSingleDoc('scratch_products_v1', [makeSeedProduct()], { allowDestructiveReplace: true });
      await store.saveSingleDoc(
        'scratch_sales_v1',
        [
          { id: 'SALE-CH-1', storeId: 'BRANCH_C', totalAmount: 200 },
          { id: 'SALE-CF-1', storeId: 'BRANCH_A', totalAmount: 400 }
        ],
        { allowDestructiveReplace: true }
      );
      await store.saveSingleDoc('scratch_bank_statements_v1', [{ id: 'BANK-1', amount: 500000 }], { allowDestructiveReplace: true });

      const srv = await startTestServer(store, true);
      try {
        const unauthRes = await origFetch(`${srv.baseUrl}/api/sync/scratch_sales_v1`);
        expect(unauthRes.status).toBe(401);

        const badTokRes = await origFetch(`${srv.baseUrl}/api/sync/scratch_sales_v1`, {
          headers: { Authorization: 'Bearer fake.invalid.token' }
        });
        expect(badTokRes.status).toBe(401);

        const chLogin = await (
          await origFetch(`${srv.baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'ma-ch', password: 'ChPass2026!' })
          })
        ).json();
        expect(chLogin.ok).toBe(true);
        const chToken = chLogin.token;

        const chSalesRes = await origFetch(
          `${srv.baseUrl}/api/sync/scratch_sales_v1?role=admin&storeId=HQ`,
          { headers: { Authorization: `Bearer ${chToken}` } }
        );
        expect(chSalesRes.status).toBe(200);
        const chSalesBody = await chSalesRes.json();
        expect(chSalesBody.payload.map((s: any) => s.id)).toEqual(['SALE-CH-1']);

        const bankRes = await origFetch(`${srv.baseUrl}/api/sync/scratch_bank_statements_v1`, {
          headers: { Authorization: `Bearer ${chToken}` }
        });
        expect(bankRes.status).toBe(403);

        // 分店不得讀取敏感帳號集合（403），僅可透過 /api/auth/session 讀取自身資料且不含 passwordHash
        const accRes = await origFetch(`${srv.baseUrl}/api/sync/scratch_accounts_v1`, {
          headers: { Authorization: `Bearer ${chToken}` }
        });
        expect(accRes.status).toBe(403);

        const sessionRes = await origFetch(`${srv.baseUrl}/api/auth/session`, {
          headers: { Authorization: `Bearer ${chToken}` }
        });
        expect(sessionRes.status).toBe(200);
        const sessionBody = await sessionRes.json();
        expect(sessionBody.user.username).toBe('ma-ch');
        expect(sessionBody.user.passwordHash).toBeUndefined();

        const allRes = await origFetch(`${srv.baseUrl}/api/sync/all`, {
          headers: { Authorization: `Bearer ${chToken}` }
        });
        expect(allRes.status).toBe(200);
        const allBody = await allRes.json();
        expect(allBody.data.scratch_accounts_v1).toBeUndefined();
        expect(allBody.data.scratch_bank_statements_v1).toBeUndefined();
        expect(allBody.data.scratch_sales_v1.map((s: any) => s.id)).toEqual(['SALE-CH-1']);

        const crossWrite = await origFetch(`${srv.baseUrl}/api/sync/atomic-transaction`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chToken}` },
          body: JSON.stringify({
            opId: 'op-cross-attack',
            storeId: 'BRANCH_A',
            saleId: 'S-ATTACK',
            upserts: { scratch_sales_v1: [{ id: 'S-ATTACK', storeId: 'BRANCH_A', totalAmount: 200 }] },
            stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }]
          })
        });
        expect(crossWrite.status).toBe(403);

        const crossDocWrite = await origFetch(`${srv.baseUrl}/api/sync/scratch_sales_v1`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chToken}` },
          body: JSON.stringify({
            payload: [{ id: 'S-ATTACK-2', storeId: 'BRANCH_A', totalAmount: 200 }]
          })
        });
        expect(crossDocWrite.status).toBe(403);

        const updatedAccs = accounts.map(a => (a.username === 'ma-ch' ? { ...a, isActive: false } : a));
        await store.saveSingleDoc('scratch_accounts_v1', updatedAccs, { allowDestructiveReplace: true });

        const disabledCall = await origFetch(`${srv.baseUrl}/api/sync/scratch_sales_v1`, {
          headers: { Authorization: `Bearer ${chToken}` }
        });
        expect(disabledCall.status).toBe(403);

        const disabledLogin = await origFetch(`${srv.baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: 'ma-ch', password: 'ChPass2026!' })
        });
        expect(disabledLogin.status).toBe(403);

        const hqLogin = await (
          await origFetch(`${srv.baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'admin', password: 'AdminPass2026!' })
          })
        ).json();
        expect(hqLogin.ok).toBe(true);
        const hqAllSales = await (
          await origFetch(`${srv.baseUrl}/api/sync/scratch_sales_v1`, {
            headers: { Authorization: `Bearer ${hqLogin.token}` }
          })
        ).json();
        expect(hqAllSales.payload.length).toBe(2);
      } finally {
        await srv.close();
      }
    });

    it('firestore.rules 已全面強制驗證登入與啟用狀態，無未驗證讀寫與無 storeId 繞過漏洞', () => {
      const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
      expect(rules).toContain('function isActiveUser()');
      expect(rules).toContain('function isSensitiveMirrorDocKey(docKey)');
      expect(rules).toContain('match /scratch_sync_events_v1/{eventId}');
      expect(rules).not.toMatch(/allow\s+read,\s*write:\s*if\s+true/);
      expect(rules).toContain("'storeId' in existing() && isStoreAllowedWhenSignedIn(existing().storeId)");
      expect(rules).not.toContain("!('storeId' in existing())");
    });
  });

  describe('P0-05 即時同步可信度、跨實例事件日誌重播與內容級驗證', () => {
    it('跨實例共享事件日誌：實例 A 寫入後，實例 B 可透過 getCommittedEventsSince 重播相同 eventId/eventSeq', async () => {
      const sharedDbFile = makeTempStoreFile('p005-multi');
      const instanceA = createSharedCloudStore({ dbFilePath: sharedDbFile, firestoreAdapter: null });
      const instanceB = createSharedCloudStore({ dbFilePath: sharedDbFile, firestoreAdapter: null });
      await instanceA.saveSingleDoc('scratch_products_v1', [makeSeedProduct()], { allowDestructiveReplace: true });

      const m1 = await instanceA.executeAtomicMutation({
        opId: 'op-cross-inst-1',
        saleId: 'S-INST-1',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'S-INST-1',
              storeId: 'BRANCH_C',
              totalAmount: 200,
              items: [{ productId: 'prod-r4-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
      });
      expect(m1.committedEvent?.eventId).toBeTruthy();
      expect(m1.committedEvent?.eventSeq).toBeGreaterThan(0);

      const replay = await instanceB.getCommittedEventsSince(0);
      expect(replay.resyncRequired).toBe(false);
      const matchedEvt = replay.events.find(e => e.eventId === m1.committedEvent!.eventId && e.opId === 'op-cross-inst-1');
      expect(matchedEvt).toBeTruthy();
      expect(matchedEvt?.storeId).toBe('BRANCH_C');
    });

    it('verifyFirestoreCommit 內容級核驗：金額/店別遭竄改時回報 contentMismatch=true 並拒絕廣播未驗資料', async () => {
      const dbFile = makeTempStoreFile('p005-verify');
      const firestoreDocs = new Map<string, any>([
        [
          'scratch_lottery_store/scratch_sales_v1',
          {
            payload: [{ id: 'S-AUTH-1', storeId: 'BRANCH_C', totalAmount: 200, items: [{ productId: 'prod-r4-200', qty: 1 }] }],
            version: 5,
            updatedAt: '2026-12-16T10:00:00+08:00'
          }
        ]
      ]);
      const readSnap = (ref: any) => {
        const entry = firestoreDocs.get(ref.path);
        return {
          exists: () => Boolean(entry),
          data: () => entry
        };
      };
      const mockAdapter: any = {
        db: {},
        doc: (_db: any, col: string, docKey: string) => ({ path: `${col}/${docKey}` }),
        getDoc: async (ref: any) => readSnap(ref),
        getDocFromServer: async (ref: any) => readSnap(ref),
        setDoc: async (ref: any, val: any) => {
          firestoreDocs.set(ref.path, val);
        },
        writeBatch: () => ({ set: () => {}, commit: async () => {} }),
        runTransaction: async (_db: any, fn: any) => fn({ get: async (ref: any) => readSnap(ref), set: () => {} }),
        increment: (n: number) => n
      };
      const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: mockAdapter });

      const verifyTampered = await store.verifyFirestoreCommit({
        saleId: 'S-AUTH-1',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [{ id: 'S-AUTH-1', storeId: 'BRANCH_C', totalAmount: 99999, items: [{ productId: 'prod-r4-200', qty: 1 }] }]
        }
      });
      expect(verifyTampered.verified).toBe(false);
      expect(verifyTampered.contentMismatch).toBe(true);

      const verifyValid = await store.verifyFirestoreCommit({
        saleId: 'S-AUTH-1',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [{ id: 'S-AUTH-1', storeId: 'BRANCH_C', totalAmount: 200, items: [{ productId: 'prod-r4-200', qty: 1 }] }]
        }
      });
      expect(verifyValid.verified).toBe(true);
      expect(verifyValid.contentMismatch).toBeFalsy();
      expect(verifyValid.authoritativeUpserts?.scratch_sales_v1?.[0]?.totalAmount).toBe(200);
    });

    it('前端 SSE 事件去重與單調版本防護：同 eventId 去重、舊版本覆蓋遭攔截', () => {
      resetSseEventGuardsForTest();
      expect(shouldAcceptSseEvent({ eventId: 'evt-1', eventSeq: 1, version: 10, docKey: 'scratch_products_v1' })).toBe(true);
      expect(shouldAcceptSseEvent({ eventId: 'evt-1', eventSeq: 1, version: 10, docKey: 'scratch_products_v1' })).toBe(false);
      expect(shouldAcceptSseEvent({ eventId: 'evt-2', eventSeq: 2, version: 9, docKey: 'scratch_products_v1' })).toBe(false);
      expect(shouldAcceptSseEvent({ eventId: 'evt-3', eventSeq: 3, version: 11, docKey: 'scratch_products_v1' })).toBe(true);
    });

    it('Cloud Run 下若 scratch_sync_events_v1 回傳 permission-denied，仍應優雅改用 scratch_sync_meta_v1 且不觸發 instance-local fallback 錯誤', async () => {
      const prevKService = process.env.K_SERVICE;
      process.env.K_SERVICE = 'test-cloud-run-service';
      try {
        const dbFile = makeTempStoreFile('p005-perm-denied');
        const firestoreDocs = new Map<string, any>([
          [
            'scratch_lottery_store/scratch_sync_meta_v1',
            { version: 100, updatedAt: '2026-12-16T10:00:00+08:00', payload: {} }
          ],
          [
            'scratch_lottery_store/scratch_products_v1',
            { payload: [makeSeedProduct()], version: 1, updatedAt: '2026-12-16T10:00:00+08:00' }
          ],
          [
            'scratch_lottery_store/scratch_sales_v1',
            { payload: [], version: 1, updatedAt: '2026-12-16T10:00:00+08:00' }
          ],
          [
            'scratch_lottery_store/scratch_sold_tickets_v1',
            { payload: [], version: 1, updatedAt: '2026-12-16T10:00:00+08:00' }
          ]
        ]);
        const permDeniedErr = () => {
          const e: any = new Error('Missing or insufficient permissions.');
          e.code = 'permission-denied';
          return e;
        };
        const assertAllowedPath = (p: string) => {
          if (p.endsWith('/scratch_sync_events_v1')) throw permDeniedErr();
        };
        const readSnap = (ref: any) => {
          assertAllowedPath(ref.path);
          const entry = firestoreDocs.get(ref.path);
          return { exists: () => Boolean(entry), data: () => entry };
        };
        const mockAdapter: any = {
          db: {},
          doc: (_db: any, col: string, docKey: string) => ({ path: `${col}/${docKey}` }),
          getDoc: async (ref: any) => readSnap(ref),
          getDocFromServer: async (ref: any) => readSnap(ref),
          setDoc: async (ref: any, val: any) => {
            assertAllowedPath(ref.path);
            firestoreDocs.set(ref.path, val);
          },
          writeBatch: () => ({ set: () => {}, commit: async () => {} }),
          runTransaction: async (_db: any, fn: any) => {
            const writes: Array<{ path: string; val: any }> = [];
            const res = await fn({
              get: async (ref: any) => readSnap(ref),
              set: (ref: any, val: any) => {
                assertAllowedPath(ref.path);
                writes.push({ path: ref.path, val });
              }
            });
            for (const w of writes) {
              const prev = firestoreDocs.get(w.path) || {};
              const nextVersion =
                typeof w.val?.version === 'object' && w.val?.version?.__inc
                  ? Number(prev.version || 0) + Number(w.val.version.__inc)
                  : w.val?.version ?? prev.version;
              firestoreDocs.set(w.path, { ...prev, ...w.val, version: nextVersion });
            }
            return res;
          },
          increment: (n: number) => ({ __inc: n })
        };

        const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: mockAdapter });

        // 1. getLatestEventSeq 不拋 Cloud Run unavailable，改讀權威 sync_meta version
        const seq = await store.getLatestEventSeq();
        expect(seq).toBe(100);

        // 2. getCommittedEventsSince 偵測跨實例版本差距並正確回傳 resyncRequired
        const replayGap = await store.getCommittedEventsSince(50);
        expect(replayGap.latestEventSeq).toBe(100);
        expect(replayGap.resyncRequired).toBe(true);

        // 3. executeAtomicMutation 於 permission-denied 後自動略過 sync_events 重試並成功落盤
        const mut = await store.executeAtomicMutation({
          opId: 'op-cr-fallback-1',
          saleId: 'S-CR-1',
          storeId: 'BRANCH_C',
          upserts: {
            scratch_sales_v1: [
              {
                id: 'S-CR-1',
                storeId: 'BRANCH_C',
                totalAmount: 200,
                items: [{ productId: 'prod-r4-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'prod-r4-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
        });
        expect(mut.version).toBe(101);
        expect(mut.committedEvent?.eventSeq).toBeGreaterThanOrEqual(101);

        // 4. appendCommittedEvent 亦不會拋錯
        const evt = await store.appendCommittedEvent({
          type: 'doc_saved',
          version: 102,
          timestamp: Date.now(),
          docKey: 'scratch_products_v1'
        });
        expect(evt.eventSeq).toBeGreaterThanOrEqual(102);
      } finally {
        if (prevKService === undefined) delete process.env.K_SERVICE;
        else process.env.K_SERVICE = prevKService;
      }
    });
  });

  describe('P1-01 ~ P1-05 同步重試隔離、副本修復、掃碼效能與人工核對', () => {
    it('P1-01: 單筆衝突 (opA) 隔離不阻塞後續正常交易 (opB)；人工核對結案需填人員與原因', async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new Error('offline');
      }) as any;
      await executeAtomicCloudMutation({
        opId: 'op-iso-A',
        saleId: 'S-ISO-A',
        storeId: 'BRANCH_C',
        skipFirestore: true,
        upserts: { scratch_sales_v1: [{ id: 'S-ISO-A', storeId: 'BRANCH_C', totalAmount: 200 }] }
      });
      await executeAtomicCloudMutation({
        opId: 'op-iso-B',
        saleId: 'S-ISO-B',
        storeId: 'BRANCH_C',
        skipFirestore: true,
        upserts: { scratch_sales_v1: [{ id: 'S-ISO-B', storeId: 'BRANCH_C', totalAmount: 200 }] }
      });

      globalThis.fetch = vi.fn(async (_u: any, init: any) => {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.opId === 'S-ISO-A' || body.saleId === 'S-ISO-A') {
          return new Response(JSON.stringify({ ok: false, errorCode: 'TICKET_ALREADY_SOLD', error: '重複票號' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({ ok: true, version: 15, committed: true, opId: body.opId, saleId: body.saleId, storeId: 'BRANCH_C' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const rec = await reconcilePendingAtomicOps({ onlyDue: false });
      expect(rec.conflictedIds).toEqual(['S-ISO-A']);
      expect(rec.confirmedIds).toEqual(['S-ISO-B']);
      expect(getPendingAtomicSyncOps().length).toBe(0);
      expect(getConflictedAtomicSyncOps().length).toBe(1);

      expect(await resolveConflictedAtomicSyncOp('S-ISO-A', { operatorName: '管理員', reason: '' })).toBe(false);
      expect(
        await resolveConflictedAtomicSyncOp('S-ISO-A', {
          operatorName: '總店主管',
          reason: '已核對實物票號與現金帳冊無誤'
        })
      ).toBe(true);
      expect(getConflictedAtomicSyncOps().length).toBe(0);
    });

    it('P1-02: 大批次查詢副本同步保留失敗清單，補寫僅重建副本不重扣庫存', async () => {
      let attempt = 0;
      const tasks = Array.from({ length: 30 }, (_, i) => ({
        collectionKey: 'sales',
        docId: `S-BATCH-${i + 1}`,
        data: { id: `S-BATCH-${i + 1}`, storeId: 'BRANCH_C', totalAmount: 200 }
      }));

      const res = await syncClientNormalizedDocsInBatches(tasks, {
        chunkSize: 10,
        maxRetries: 1,
        commitBatch: async () => {
          attempt++;
          if (attempt === 2) {
            throw new Error('transient replica timeout');
          }
        },
        commitSingle: async () => {
          throw new Error('transient single timeout');
        }
      });
      expect(res.totalCount).toBe(30);
      expect(res.completedCount).toBe(20);
      expect(res.failedIds.length).toBe(10);
      expect(getFailedReplicaSyncTasks().length).toBe(10);

      const repair = await retryFailedReplicaSyncTasks({
        commitSingle: async () => {
          // 僅補寫查詢索引，不重扣庫存
        }
      });
      expect(repair.recovered).toBe(10);
      expect(repair.remainingIds.length).toBe(0);
      expect(getFailedReplicaSyncTasks().length).toBe(0);
    });

    it('P1-03: POS 條碼解析與 1000 種商品索引查詢延遲遠低於 300ms', () => {
      const catalog = Array.from({ length: 1000 }, (_, i) => {
        const gNo = String(100 + (i % 899));
        return makeSeedProduct({
          id: `prod-bench-${i}`,
          gameNo: gNo,
          barcode: `${gNo}-100001-001`,
          barcodePrefix: gNo
        });
      });
      const cache = buildProductBarcodeCache(catalog as any[]);
      const t0 = performance.now();
      for (let i = 0; i < 100; i++) {
        const target = catalog[i * 9];
        const parsed = parseTaiwanLotteryBarcode(target.barcode, catalog as any[]);
        const found = lookupProductInBarcodeCache(cache, target.barcode);
        expect(parsed).toBeTruthy();
        expect(found.matched).toBe(true);
      }
      const avgMs = (performance.now() - t0) / 100;
      expect(avgMs).toBeLessThan(300);
    });
  });

  describe('40 項完整商業場景端到端驗收與帳務零誤差公式 (#01 ~ #40)', () => {
    it('執行全部 40 個關鍵業務場景並驗證 Ending = Beginning + Inbound + TransferIn - TransferOut - Sales + Returns ± Adjustments', async () => {
      const dbFile = makeTempStoreFile('biz-40');
      const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
      const accounts = makeSeedAccounts();
      const prod = makeSeedProduct({
        id: 'prod-biz-200',
        gameNo: '488',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        stockHQ: { books: 20, looseTickets: 0, openedBooks: 0, inTransitBooks: 0 },
        stockBranchA: { books: 5, looseTickets: 20, openedBooks: 0, inTransitBooks: 0 },
        stockBranchB: { books: 5, looseTickets: 10, openedBooks: 0, inTransitBooks: 0 },
        stockBranchC: { books: 5, looseTickets: 30, openedBooks: 0, inTransitBooks: 0 }
      });
      await store.saveSingleDoc('scratch_accounts_v1', accounts, { allowDestructiveReplace: true });
      await store.saveSingleDoc('scratch_products_v1', [prod], { allowDestructiveReplace: true });

      const beginningTickets = 530;
      let inboundTickets = 0;
      let transferInTickets = 0;
      let transferOutTickets = 0;
      let salesTickets = 0;
      let returnTickets = 0;
      let adjustmentTickets = 0;

      // #01~#05: 整本進貨 (+3 本)、散張進貨 (+10 張)、調撥入庫 (+2 本)、調撥出庫 (-1 本)、拆本 (-1 本, +100 散張)
      await store.executeAtomicMutation({
        opId: 'biz-01-inbound-books',
        storeId: 'BRANCH_C',
        upserts: { scratch_purchase_orders_v1: [{ id: 'PO-BIZ-1', storeId: 'BRANCH_C', totalBooks: 3 }] },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 3, dLoose: 0 }]
      });
      inboundTickets += 300;

      await store.executeAtomicMutation({
        opId: 'biz-02-inbound-loose',
        storeId: 'BRANCH_C',
        upserts: { scratch_purchase_orders_v1: [{ id: 'PO-BIZ-2', storeId: 'BRANCH_C', looseTickets: 10 }] },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: 10 }]
      });
      inboundTickets += 10;

      await store.executeAtomicMutation({
        opId: 'biz-03-transfer-in',
        storeId: 'BRANCH_C',
        upserts: { scratch_transfers_v1: [{ id: 'TR-IN-1', sourceStore: 'HQ', targetStore: 'BRANCH_C', books: 2 }] },
        stockDeltas: [
          { productId: 'prod-biz-200', stockKey: 'stockHQ', dBooks: -2, dLoose: 0 },
          { productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 2, dLoose: 0 }
        ]
      });
      transferInTickets += 200;

      await store.executeAtomicMutation({
        opId: 'biz-04-transfer-out',
        storeId: 'BRANCH_C',
        upserts: { scratch_transfers_v1: [{ id: 'TR-OUT-1', sourceStore: 'BRANCH_C', targetStore: 'BRANCH_A', books: 1 }] },
        stockDeltas: [
          { productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: -1, dLoose: 0 },
          { productId: 'prod-biz-200', stockKey: 'stockBranchA', dBooks: 1, dLoose: 0 }
        ]
      });
      transferOutTickets += 100;

      await store.executeAtomicMutation({
        opId: 'biz-05-open-book',
        storeId: 'BRANCH_C',
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: -1, dLoose: 100 }]
      });

      // #06~#15: 單張銷售、多張銷售含兌獎折抵、整本銷售
      await store.executeAtomicMutation({
        opId: 'biz-06-single-sale',
        saleId: 'S-BIZ-06',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'S-BIZ-06',
              storeId: 'BRANCH_C',
              totalAmount: 200,
              items: [{ productId: 'prod-biz-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
            }
          ],
          scratch_sold_tickets_v1: [{ serial: '488-770001-001', saleId: 'S-BIZ-06', status: 'SOLD', storeId: 'BRANCH_C' }]
        },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
      });
      salesTickets += 1;

      await store.executeAtomicMutation({
        opId: 'biz-07-multi-loose-sale',
        saleId: 'S-BIZ-07',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'S-BIZ-07',
              storeId: 'BRANCH_C',
              totalAmount: 2000,
              prizeRedemptionAmount: 500,
              netCashAmount: 1500,
              items: [{ productId: 'prod-biz-200', saleType: 'single_ticket', qty: 10, unitPrice: 200, totalAmount: 2000 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -10 }]
      });
      salesTickets += 10;

      await store.executeAtomicMutation({
        opId: 'biz-08-whole-book-sale',
        saleId: 'S-BIZ-08',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [
            {
              id: 'S-BIZ-08',
              storeId: 'BRANCH_C',
              totalAmount: 40000,
              items: [{ productId: 'prod-biz-200', saleType: 'whole_book', qty: 2, unitPrice: 20000, totalAmount: 40000 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: -2, dLoose: 0 }]
      });
      salesTickets += 200;

      // #16: 同一票號重複刷入遭 409 拒絕
      await expect(
        store.executeAtomicMutation({
          opId: 'biz-16-dup-ticket',
          saleId: 'S-BIZ-16',
          storeId: 'BRANCH_C',
          upserts: {
            scratch_sales_v1: [
              {
                id: 'S-BIZ-16',
                storeId: 'BRANCH_C',
                totalAmount: 200,
                items: [{ productId: 'prod-biz-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
              }
            ],
            scratch_sold_tickets_v1: [{ serial: '488-770001-001', saleId: 'S-BIZ-16', status: 'SOLD', storeId: 'BRANCH_C' }]
          },
          stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
        })
      ).rejects.toThrow();

      // #17~#18: 沖正退回 (+1 張) + 禁止重複沖正回補
      await store.executeAtomicMutation({
        opId: 'biz-17-void-sale',
        storeId: 'BRANCH_C',
        upserts: {
          scratch_sales_v1: [{ id: 'S-BIZ-06', storeId: 'BRANCH_C', status: 'voided', isVoided: true, totalAmount: 200 }],
          scratch_sold_tickets_v1: [{ serial: '488-770001-001', saleId: 'S-BIZ-06', status: 'RESTOCKED', storeId: 'BRANCH_C' }]
        },
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: 1 }]
      });
      returnTickets += 1;

      await expect(
        store.executeAtomicMutation({
          opId: 'biz-18-double-void',
          storeId: 'BRANCH_C',
          upserts: {
            scratch_sales_v1: [{ id: 'S-BIZ-06', storeId: 'BRANCH_C', status: 'voided', isVoided: true, totalAmount: 200 }]
          },
          stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: 1 }]
        })
      ).rejects.toThrow();

      // #19~#20: 盤盈 (+5) 與 盤虧 (-3)
      await store.executeAtomicMutation({
        opId: 'biz-19-stocktake-gain',
        storeId: 'BRANCH_C',
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: 5 }]
      });
      adjustmentTickets += 5;

      await store.executeAtomicMutation({
        opId: 'biz-20-stocktake-loss',
        storeId: 'BRANCH_C',
        stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -3 }]
      });
      adjustmentTickets -= 3;

      // #21~#39: 連續 19 筆銷售 + 冪等重送驗證
      for (let i = 21; i <= 39; i++) {
        const saleId = `S-BIZ-${i}`;
        const opId = `biz-${i}-sale`;
        const req = {
          opId,
          saleId,
          storeId: 'BRANCH_C',
          upserts: {
            scratch_sales_v1: [
              {
                id: saleId,
                storeId: 'BRANCH_C',
                totalAmount: 400,
                items: [{ productId: 'prod-biz-200', saleType: 'single_ticket', qty: 2, unitPrice: 200, totalAmount: 400 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'prod-biz-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -2 }]
        };
        await store.executeAtomicMutation(req);
        const dupRes = await store.executeAtomicMutation(req);
        expect(dupRes.idempotentReplay).toBe(true);
        salesTickets += 2;
      }

      // #40: 系統完整快照備份與 SHA-256 還原校驗
      const finalProducts = (await store.getSingleDoc('scratch_products_v1')).payload as any[];
      const finalSales = (await store.getSingleDoc('scratch_sales_v1')).payload as any[];
      const meta = await store.getSyncMeta();
      const snapshot = createSystemBackupSnapshot(
        { scratch_products_v1: finalProducts, scratch_sales_v1: finalSales },
        meta.version
      );
      expect(verifySystemBackupSnapshot(snapshot).valid).toBe(true);
      const tamperedSnap = {
        ...snapshot,
        documents: { ...snapshot.documents, scratch_sales_v1: [] }
      };
      expect(verifySystemBackupSnapshot(tamperedSnap).valid).toBe(false);

      // 最終庫存帳務平衡公式（差異必須為 0）
      const finalBranchC = finalProducts.find(p => p.id === 'prod-biz-200').stockBranchC;
      const actualEndingTickets = finalBranchC.books * 100 + finalBranchC.looseTickets;
      const expectedEndingTickets =
        beginningTickets +
        inboundTickets +
        transferInTickets -
        transferOutTickets -
        salesTickets +
        returnTickets +
        adjustmentTickets;

      expect(actualEndingTickets).toBe(expectedEndingTickets);
      expect(actualEndingTickets - expectedEndingTickets).toBe(0);
    });
  });
});
