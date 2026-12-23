import { performance } from 'node:perf_hooks';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { api, STORAGE_KEYS } from '../services/api';
import {
  canAcceptSseEvent,
  confirmSseEventApplied,
  getSseEventGuardDiagnostics,
  getSyncStatus,
  resetAtomicSyncStateForTest,
  resetSseEventGuardsForTest,
  setForceBackendApiForTest
} from '../services/cloudSync';
import {
  INCREMENTAL_LEDGER_META_STORAGE_KEY,
  rollbackHistoricalSalesMigration
} from '../services/historicalSalesIdb';
import { aggregateProductStockMovementsSinglePass } from '../components/ReportsView';
import { createShiftPreviewSequenceGuard } from '../components/SalesOrdersView';
import {
  InventoryTransaction,
  PurchaseOrder,
  ScratchProduct,
  ScratchSale,
  ShiftHandoverReport,
  SoldTicketRecord,
  StoreTransfer
} from '../types';

export interface StorageWriteStats {
  localStorageWriteCount: number;
  localStorageChars: number;
  localStorageCharsByKey: Record<string, number>;
  idbPutCount: number;
  idbDeleteCount: number;
  idbChars: number;
  idbCharsByStore: Record<string, number>;
  totalWriteOps: number;
  totalChars: number;
}

function computePercentiles(samples: number[]): {
  p50: number;
  p95: number;
  median: number;
  min: number;
  max: number;
  mean: number;
} {
  if (samples.length === 0) {
    return { p50: 0, p95: 0, median: 0, min: 0, max: 0, mean: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return Number(sorted[idx].toFixed(4));
  };
  const mid = Math.floor(sorted.length / 2);
  const medianRaw =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    p50: pick(0.5),
    p95: pick(0.95),
    median: Number(medianRaw.toFixed(4)),
    min: Number(sorted[0].toFixed(4)),
    max: Number(sorted[sorted.length - 1].toFixed(4)),
    mean: Number((sum / sorted.length).toFixed(4))
  };
}

function createInstrumentedStorageAndIdb() {
  const lsMap = new Map<string, string>();
  let failOnceKey: string | null = null;
  let trackingEnabled = false;
  let currentStats: StorageWriteStats = {
    localStorageWriteCount: 0,
    localStorageChars: 0,
    localStorageCharsByKey: {},
    idbPutCount: 0,
    idbDeleteCount: 0,
    idbChars: 0,
    idbCharsByStore: {},
    totalWriteOps: 0,
    totalChars: 0
  };

  const resetStats = () => {
    currentStats = {
      localStorageWriteCount: 0,
      localStorageChars: 0,
      localStorageCharsByKey: {},
      idbPutCount: 0,
      idbDeleteCount: 0,
      idbChars: 0,
      idbCharsByStore: {},
      totalWriteOps: 0,
      totalChars: 0
    };
  };

  const localStorageMock: Storage & {
    seedRaw: (key: string, val: any) => void;
    failNextSetItemOnce: (key: string) => void;
  } = {
    get length() {
      return lsMap.size;
    },
    clear() {
      lsMap.clear();
    },
    getItem(key: string) {
      return lsMap.has(key) ? lsMap.get(key)! : null;
    },
    key(index: number) {
      return Array.from(lsMap.keys())[index] ?? null;
    },
    removeItem(key: string) {
      lsMap.delete(key);
    },
    setItem(key: string, value: string) {
      if (failOnceKey === key) {
        failOnceKey = null;
        const err: any = new Error(`QuotaExceededError: Failed to execute 'setItem' on 'Storage' for key '${key}'`);
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      const str = String(value);
      lsMap.set(key, str);
      if (trackingEnabled) {
        currentStats.localStorageWriteCount += 1;
        currentStats.localStorageChars += str.length;
        currentStats.localStorageCharsByKey[key] =
          (currentStats.localStorageCharsByKey[key] || 0) + str.length;
        currentStats.totalWriteOps += 1;
        currentStats.totalChars += str.length;
      }
    },
    seedRaw(key: string, val: any) {
      lsMap.set(key, typeof val === 'string' ? val : JSON.stringify(val));
    },
    failNextSetItemOnce(key: string) {
      failOnceKey = key;
    }
  };

  interface MemIndex {
    name: string;
    keyPath: string | string[];
    unique: boolean;
  }
  interface MemStore {
    name: string;
    keyPath: string | string[];
    indexes: Map<string, MemIndex>;
    records: Map<string, any>;
  }
  interface MemDb {
    name: string;
    version: number;
    stores: Map<string, MemStore>;
  }

  const dbs = new Map<string, MemDb>();
  const encodeKey = (k: any): string =>
    Array.isArray(k) ? JSON.stringify(k.map(p => (p === undefined ? null : p))) : JSON.stringify(k);
  const extractKey = (val: any, kp: string | string[]): any =>
    Array.isArray(kp) ? kp.map(p => val?.[p]) : val?.[kp];

  const indexedDbMock: IDBFactory = {
    cmp(a: any, b: any) {
      const sa = encodeKey(a);
      const sb = encodeKey(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    },
    databases: async () => Array.from(dbs.values()).map(d => ({ name: d.name, version: d.version })),
    deleteDatabase(name: string): IDBOpenDBRequest {
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        dbs.delete(name);
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    },
    open(name: string, version = 1): IDBOpenDBRequest {
      const req: any = { result: undefined, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        try {
          let dbState = dbs.get(name);
          const oldVersion = dbState?.version || 0;
          const needsUpgrade = !dbState || version > dbState.version;
          if (!dbState) {
            dbState = { name, version, stores: new Map() };
            dbs.set(name, dbState);
          } else if (needsUpgrade) {
            dbState.version = version;
          }

          const wrapStore = (st: MemStore, scheduleOp?: (fn: () => any) => IDBRequest<any>) => {
            const runOp =
              scheduleOp ||
              (<T>(compute: () => T): IDBRequest<T> => {
                const r: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                  try {
                    r.result = compute();
                    if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                  } catch (e) {
                    r.error = e;
                    if (typeof r.onerror === 'function') r.onerror({ target: r });
                  }
                });
                return r;
              });

            return {
              name: st.name,
              keyPath: st.keyPath,
              indexNames: {
                contains: (idxName: string) => st.indexes.has(idxName),
                length: st.indexes.size
              },
              createIndex(idxName: string, keyPath: string | string[], opts?: IDBIndexParameters) {
                st.indexes.set(idxName, { name: idxName, keyPath, unique: Boolean(opts?.unique) });
                return { name: idxName, keyPath };
              },
              put(value: any) {
                return runOp(() => {
                  const k = encodeKey(extractKey(value, st.keyPath));
                  const serialized = JSON.stringify(value);
                  st.records.set(k, JSON.parse(serialized));
                  if (trackingEnabled) {
                    currentStats.idbPutCount += 1;
                    currentStats.idbChars += serialized.length;
                    currentStats.idbCharsByStore[st.name] =
                      (currentStats.idbCharsByStore[st.name] || 0) + serialized.length;
                    currentStats.totalWriteOps += 1;
                    currentStats.totalChars += serialized.length;
                  }
                  return k;
                });
              },
              delete(key: any) {
                return runOp(() => {
                  const ek = encodeKey(key);
                  st.records.delete(ek);
                  if (trackingEnabled) {
                    currentStats.idbDeleteCount += 1;
                    currentStats.idbChars += ek.length;
                    currentStats.idbCharsByStore[st.name] =
                      (currentStats.idbCharsByStore[st.name] || 0) + ek.length;
                    currentStats.totalWriteOps += 1;
                    currentStats.totalChars += ek.length;
                  }
                  return undefined;
                });
              },
              clear() {
                return runOp(() => {
                  st.records.clear();
                  return undefined;
                });
              },
              count() {
                return runOp(() => st.records.size);
              },
              get(key: any) {
                return runOp(() => {
                  const hit = st.records.get(encodeKey(key));
                  return hit === undefined ? undefined : structuredClone(hit);
                });
              },
              getAll() {
                return runOp(() => Array.from(st.records.values()).map(v => structuredClone(v)));
              },
              index(idxName: string) {
                const idxDef = st.indexes.get(idxName);
                if (!idxDef) throw new Error(`Index not found: ${idxName}`);
                return {
                  name: idxDef.name,
                  keyPath: idxDef.keyPath,
                  get(queryKey: any) {
                    return runOp(() => {
                      const targetEncoded = encodeKey(queryKey);
                      for (const v of st.records.values()) {
                        if (encodeKey(extractKey(v, idxDef.keyPath)) === targetEncoded) {
                          return structuredClone(v);
                        }
                      }
                      return undefined;
                    });
                  },
                  getAll(queryKey?: any) {
                    return runOp(() => {
                      const all = Array.from(st.records.values());
                      if (queryKey === undefined) return all.map(v => structuredClone(v));
                      const targetEncoded = encodeKey(queryKey);
                      return all
                        .filter(v => encodeKey(extractKey(v, idxDef.keyPath)) === targetEncoded)
                        .map(v => structuredClone(v));
                    });
                  }
                };
              }
            };
          };

          const dbHandle: any = {
            name: dbState.name,
            version: dbState.version,
            objectStoreNames: {
              contains: (sName: string) => dbState!.stores.has(sName)
            },
            createObjectStore(sName: string, opts?: IDBObjectStoreParameters) {
              const st: MemStore = {
                name: sName,
                keyPath: (opts?.keyPath as string | string[]) || 'id',
                indexes: new Map(),
                records: new Map()
              };
              dbState!.stores.set(sName, st);
              return wrapStore(st);
            },
            transaction(storeNames: string | string[], _mode: IDBTransactionMode = 'readonly') {
              const names = Array.isArray(storeNames) ? storeNames : [storeNames];
              let pendingOps = 0;
              let settled = false;
              const txObj: any = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore(sName: string) {
                  if (!names.includes(sName)) throw new Error(`Store ${sName} not in transaction`);
                  const st = dbState!.stores.get(sName);
                  if (!st) throw new Error(`Store ${sName} does not exist`);
                  return wrapStore(st, <T>(compute: () => T): IDBRequest<T> => {
                    pendingOps += 1;
                    const r: any = { result: undefined, error: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      try {
                        r.result = compute();
                        if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                        pendingOps -= 1;
                        if (pendingOps === 0 && !settled) {
                          settled = true;
                          queueMicrotask(() => {
                            if (typeof txObj.oncomplete === 'function') txObj.oncomplete({ target: txObj });
                          });
                        }
                      } catch (err) {
                        r.error = err;
                        txObj.error = err;
                        if (typeof r.onerror === 'function') r.onerror({ target: r });
                        if (!settled) {
                          settled = true;
                          queueMicrotask(() => {
                            if (typeof txObj.onerror === 'function') txObj.onerror({ target: txObj });
                          });
                        }
                      }
                    });
                    return r;
                  });
                }
              };
              queueMicrotask(() => {
                if (pendingOps === 0 && !settled) {
                  settled = true;
                  if (typeof txObj.oncomplete === 'function') txObj.oncomplete({ target: txObj });
                }
              });
              return txObj;
            },
            close() {}
          };

          req.result = dbHandle;
          if (needsUpgrade && typeof req.onupgradeneeded === 'function') {
            req.onupgradeneeded({ target: req, oldVersion, newVersion: version });
          }
          if (typeof req.onsuccess === 'function') {
            req.onsuccess({ target: req });
          }
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') req.onerror({ target: req });
        }
      });
      return req;
    }
  };

  return {
    localStorageMock,
    indexedDbMock,
    startTracking() {
      resetStats();
      trackingEnabled = true;
    },
    stopTracking(): StorageWriteStats {
      trackingEnabled = false;
      return JSON.parse(JSON.stringify(currentStats));
    }
  };
}

const baseProduct: ScratchProduct = {
  id: 'prod-5172-200',
  gameNo: '5172',
  name: '(200元)金馬獎',
  denomination: 200,
  ticketsPerBook: 100,
  bookPrice: 20000,
  costPerBook: 18000,
  commissionRate: 0.1,
  topPrize: '200萬元',
  topPrizeCount: 5,
  qrFormat: 'TWL-2D-V1',
  winRate: 0.35,
  publishDate: '2026-01-01',
  redemptionEndDate: '2027-09-30',
  status: 'active',
  barcode: '4710005172001',
  barcodePrefix: '5172',
  safetyStockBooks: 5,
  primaryBin: 'A-01',
  updatedAt: '2026-12-22T00:00:00+08:00',
  currentStock: 1000,
  stockHQ: { books: 5, looseTickets: 0 },
  stockBranchC: { books: 0, looseTickets: 0 },
  stockBranchA: { books: 5, looseTickets: 500 },
  stockBranchB: { books: 0, looseTickets: 0 },
  inTransitBranchA: 0,
  inTransitBranchB: 0,
  inTransitBranchC: 0
};

describe('R8 同步缺陷修復與結帳／交班／報表效能優化驗證 (2026-12-22)', () => {
  const origLocalStorage = globalThis.localStorage;
  const origSessionStorage = (globalThis as any).sessionStorage;
  const origWindow = (globalThis as any).window;
  const origIndexedDb = (globalThis as any).indexedDB;
  const origFetch = globalThis.fetch;

  let harness: ReturnType<typeof createInstrumentedStorageAndIdb>;

  const installHarnessGlobals = (h: ReturnType<typeof createInstrumentedStorageAndIdb>) => {
    const sessionHarness = createInstrumentedStorageAndIdb();
    (globalThis as any).localStorage = h.localStorageMock;
    (globalThis as any).sessionStorage = sessionHarness.localStorageMock;
    (globalThis as any).indexedDB = h.indexedDbMock;
    (globalThis as any).window = {
      ...(origWindow || {}),
      localStorage: h.localStorageMock,
      sessionStorage: sessionHarness.localStorageMock,
      indexedDB: h.indexedDbMock,
      location: {
        origin: 'http://localhost:3000',
        href: 'http://localhost:3000/',
        pathname: '/',
        search: '',
        hash: ''
      },
      navigator: { onLine: true },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    };
  };

  beforeEach(() => {
    harness = createInstrumentedStorageAndIdb();
    installHarnessGlobals(harness);

    resetAtomicSyncStateForTest();
    resetSseEventGuardsForTest();
    setForceBackendApiForTest(true);
    api.resetScanIndexForTest();
    api.resetCloudVersionDiffBaselineForTest(null);
    api.setCriticalModuleLoadGuard({ permissionsLoaded: true, inventoryLoaded: true, missingModules: [] });
  });

  afterEach(() => {
    setForceBackendApiForTest(null);
    globalThis.fetch = origFetch;
    if (origLocalStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = origLocalStorage;
    }
    if (origSessionStorage === undefined) {
      delete (globalThis as any).sessionStorage;
    } else {
      (globalThis as any).sessionStorage = origSessionStorage;
    }
    (globalThis as any).indexedDB = origIndexedDb;
    if (origWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = origWindow;
    }
    vi.restoreAllMocks();
  });

  describe('三項獨立同步案例 (基準版號 10 -> 確認無異動 -> 升版為 11)', () => {
    it('P0-01 本機商品寫入觸發 QuotaExceededError：失敗時回傳 ok=false、inventoryVerified=false 並保留版本基準 10；錯誤解除後雲端不升版仍補齊至版本 11', async () => {
      let cloudVersion = 10;
      let cloudTs = 1766360000000;
      let cloudProducts: ScratchProduct[] = [
        { ...baseProduct, stockBranchA: { books: 5, looseTickets: 10 }, currentStock: 1010, updatedAt: '2026-12-22T09:00:00+08:00' }
      ];
      const reversePushCalls: string[] = [];

      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, cloudProducts);

      globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
          reversePushCalls.push(url);
          return new Response(JSON.stringify({ ok: true, storageBackend: 'firestore_shared' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (url.includes('/api/sync/version')) {
          return new Response(
            JSON.stringify({
              ok: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              lastUpdated: cloudTs,
              meta: {
                scratch_products_v1: { version: cloudVersion, timestamp: cloudTs }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/sync/products') || url.includes('/api/sync/scratch_products_v1')) {
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              timestamp: cloudTs,
              payload: cloudProducts
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ok: true, exists: true, storageBackend: 'firestore_shared', version: cloudVersion, timestamp: 1000, payload: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 1. 以版本 10 建立基準，並確認再次檢查時無異動 (noop_up_to_date)
      const baseRes = await api.checkCloudVersionDiffAndSync();
      expect(baseRes.ok).toBe(true);
      const noopAt10 = await api.checkCloudVersionDiffAndSync();
      expect(noopAt10.ok).toBe(true);
      expect(noopAt10.mode).toBe('noop_up_to_date');

      // 2. 雲端升版為 11（商品散張改為 42），本機商品寫入觸發一次 QuotaExceededError
      cloudVersion = 11;
      cloudTs += 5000;
      cloudProducts = [
        { ...baseProduct, stockBranchA: { books: 5, looseTickets: 42 }, currentStock: 1042, updatedAt: '2026-12-22T09:05:00+08:00' }
      ];
      harness.localStorageMock.failNextSetItemOnce(STORAGE_KEYS.PRODUCTS);

      const failedSync = await api.checkCloudVersionDiffAndSync();
      expect(failedSync.ok).toBe(false);

      const statusAfterFailure = getSyncStatus();
      expect(statusAfterFailure.status).toBe('error');
      expect(statusAfterFailure.inventoryVerified).toBe(false);
      // 失敗模組嚴禁反向推送舊快照覆蓋雲端
      expect(reversePushCalls).toEqual([]);

      // 庫存待核對期間，整本未核實結帳必須暫停攔截
      const blockedCheckout = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '測試員',
        paymentMethod: 'cash',
        items: [
          {
            productId: baseProduct.id,
            gameNo: '5172',
            name: baseProduct.name,
            denomination: 200,
            barcode: '5172-123456',
            bookSerial: '5172-123456',
            saleType: 'whole_book',
            qty: 1,
            unitPrice: 20000,
            totalAmount: 20000
          }
        ]
      });
      expect(blockedCheckout.ok).toBe(false);
      expect(blockedCheckout.errorCode).toBe('INVENTORY_PENDING_VERIFICATION');

      // 3. 儲存空間異常解除後，雲端不再升版（維持 11），下一次版本檢查必須補抓並套用到 11，不得回傳 noop_up_to_date！
      const retryAtSameV11 = await api.checkCloudVersionDiffAndSync();
      expect(retryAtSameV11.mode).not.toBe('noop_up_to_date');
      expect(retryAtSameV11.ok).toBe(true);

      const statusAfterRecover = getSyncStatus();
      expect(statusAfterRecover.status).toBe('synced');
      expect(statusAfterRecover.inventoryVerified).toBe(true);

      const updatedLocalProds = await api.getProducts();
      const targetProd = updatedLocalProds.find(p => p.id === baseProduct.id)!;
      expect(targetProd.stockBranchA.looseTickets).toBe(42);
    });

    it('P0-02 版號 10 -> 11 增加但版本明細 meta 為空：唯讀補抓必要模組（單獨變更調撥單與進貨單皆完整拉回且零反向覆寫）', async () => {
      // 子案例 A：僅調撥單 (transfers) 異動，且 /api/sync/version 的 meta 為空
      let cloudVersion = 10;
      let cloudTs = 1766361000000;
      let cloudTransfers: StoreTransfer[] = [];
      let cloudPos: PurchaseOrder[] = [];
      const reversePushUrls: string[] = [];

      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [baseProduct]);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.TRANSFERS, []);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.PURCHASE_ORDERS, []);

      globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
          reversePushUrls.push(url);
          return new Response(JSON.stringify({ ok: true, storageBackend: 'firestore_shared' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (url.includes('/api/sync/version')) {
          return new Response(
            JSON.stringify({
              ok: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              lastUpdated: cloudTs,
              meta: {} // 模擬版本明細缺失
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/sync/transfers') || url.includes('/api/sync/scratch_transfers_v1')) {
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              timestamp: cloudTs,
              payload: cloudTransfers
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/sync/purchase_orders') || url.includes('/api/sync/scratch_purchase_orders_v1')) {
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              timestamp: cloudTs,
              payload: cloudPos
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/sync/products') || url.includes('/api/sync/scratch_products_v1')) {
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              timestamp: 1000,
              payload: [baseProduct]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ok: true, exists: true, storageBackend: 'firestore_shared', version: cloudVersion, timestamp: 1000, payload: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 建立版號 10 基準並確認無異動
      await api.checkCloudVersionDiffAndSync();
      reversePushUrls.length = 0;
      const noop10 = await api.checkCloudVersionDiffAndSync();
      expect(noop10.mode).toBe('noop_up_to_date');

      // 升版至 11，meta 為空，僅遠端調撥單新增一筆
      cloudVersion = 11;
      cloudTs += 5000;
      cloudTransfers = [
        {
          id: 'tf-v11-catchup-001',
          transferNo: 'TRF-20261222-001',
          sourceStore: 'HQ',
          targetStore: 'BRANCH_A',
          createdAt: '2026-12-22T10:00:00+08:00',
          transferDate: '2026-12-22 10:00',
          status: 'in_transit',
          dispatcher: '總店倉管',
          totalBooks: 2,
          totalFaceValue: 40000,
          items: [
            {
              productId: baseProduct.id,
              gameNo: baseProduct.gameNo,
              name: baseProduct.name,
              denomination: 200,
              barcode: baseProduct.barcode,
              transferBooks: 2,
              receivedBooks: 0,
              ticketsPerBook: 100,
              bookPrice: 20000,
              scannedSerials: []
            }
          ]
        }
      ];

      const resTransfer = await api.checkCloudVersionDiffAndSync();
      expect(resTransfer.ok).toBe(true);
      expect(resTransfer.changedAppModules).toContain('transfers');
      const localTransfers = await api.getTransfers();
      expect(localTransfers.some(t => t.id === 'tf-v11-catchup-001')).toBe(true);
      expect(reversePushUrls).toEqual([]);

      // 子案例 B：重設至版號 10 -> 確認無異動 -> 升版至 11，meta 為空，僅遠端進貨單 (purchase_orders) 新增一筆
      api.resetCloudVersionDiffBaselineForTest(null);
      cloudVersion = 10;
      await api.checkCloudVersionDiffAndSync();
      reversePushUrls.length = 0;
      expect((await api.checkCloudVersionDiffAndSync()).mode).toBe('noop_up_to_date');

      cloudVersion = 11;
      cloudTs += 5000;
      cloudPos = [
        {
          id: 'po-v11-catchup-001',
          poNumber: 'PO-20261222-001',
          supplier: '台灣彩券股份有限公司',
          targetStore: 'BRANCH_A',
          orderDate: '2026-12-22',
          receivedAt: '2026-12-22 10:15',
          status: 'completed',
          totalBooks: 3,
          totalCost: 54000,
          totalFaceValue: 60000,
          items: []
        } as unknown as PurchaseOrder
      ];

      const resPo = await api.checkCloudVersionDiffAndSync();
      expect(resPo.ok).toBe(true);
      expect(resPo.changedAppModules).toContain('purchaseOrders');
      const localPos = await api.getPurchaseOrders();
      expect(localPos.some(p => p.id === 'po-v11-catchup-001')).toBe(true);
      expect(reversePushUrls).toEqual([]);
    });

    it('P1-01 只有交班文件 (shift_handovers) 變動 (10 -> 11)：changedAppModules 包含 shiftHandovers，B 機不切頁立即取得 A 機交班單號', async () => {
      let cloudVersion = 10;
      let cloudTs = 1766362000000;
      let cloudHandovers: ShiftHandoverReport[] = [];

      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [baseProduct]);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SHIFT_HANDOVERS, []);

      globalThis.fetch = vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes('/api/sync/version')) {
          return new Response(
            JSON.stringify({
              ok: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              lastUpdated: cloudTs,
              meta: {
                scratch_shift_handovers_v1: { version: cloudVersion, timestamp: cloudTs }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/api/sync/shift_handovers') || url.includes('/api/sync/scratch_shift_handovers_v1')) {
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              version: cloudVersion,
              timestamp: cloudTs,
              payload: cloudHandovers
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ok: true, exists: true, storageBackend: 'firestore_shared', version: cloudVersion, timestamp: 1000, payload: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 基準 10 -> 確認無異動
      await api.checkCloudVersionDiffAndSync();
      const noop10 = await api.checkCloudVersionDiffAndSync();
      expect(noop10.mode).toBe('noop_up_to_date');

      // A 機單獨送出交班，版號升至 11
      cloudVersion = 11;
      cloudTs += 5000;
      cloudHandovers = [
        {
          id: 'sh-a-20261222-01',
          shiftNo: 'SH-C1-20261222-001',
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          shiftDate: '2026-12-22',
          cashierName: 'A機早班收銀',
          openingCash: 5000,
          cashSalesTotal: 12000,
          digitalSalesTotal: 2000,
          totalPrizeRedemptionPayout: 1000,
          voidedTotal: 0,
          voidedCount: 0,
          activeSalesCount: 8,
          expectedDrawerCash: 16000,
          actualCountedCash: 16000,
          cashVariance: 0,
          openedBooksToday: 1,
          totalBooksOnHand: 5,
          totalLooseTicketsOnHand: 50,
          createdAt: '2026-12-22T15:00:00+08:00',
          status: 'matched'
        }
      ];

      const diffRes = await api.checkCloudVersionDiffAndSync();
      expect(diffRes.ok).toBe(true);
      expect(diffRes.syncedCount).toBe(1);
      expect(diffRes.changedAppModules as string[]).toContain('shiftHandovers');

      const bHandovers = await api.getShiftHandovers('BRANCH_A');
      expect(bHandovers.length).toBe(1);
      expect(bHandovers[0].shiftNo).toBe('SH-C1-20261222-001');
    });
  });

  describe('多機補強、原單 opId 防重補抓、交班 0 元差額、報表單次掃描與移轉回退驗證', () => {
    it('雲端已成交而本機寫入失敗：鎖定重複送單防止二次扣庫，儲存恢復後依原 opId 補抓且只扣一次庫存', async () => {
      const initProd: ScratchProduct = {
        ...baseProduct,
        stockBranchA: { books: 5, looseTickets: 100 },
        currentStock: 1100
      };
      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [initProd]);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SALES, []);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SOLD_TICKETS, []);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.INVENTORY_TX, []);

      const upstreamCommittedOpIds: string[] = [];
      api.setSaleUpstreamCommitHookForTest(async ({ opId }) => {
        upstreamCommittedOpIds.push(opId);
        return { committed: true };
      });

      // 第 1 次送單：雲端成交 (opId = sale_op_BRANCH_A_ctx-op-lock-1)，但本機寫入 PRODUCTS 時觸發 QuotaExceededError
      harness.localStorageMock.failNextSetItemOnce(STORAGE_KEYS.PRODUCTS);
      const firstAttempt = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '測試收銀',
        paymentMethod: 'cash',
        clientTxId: 'ctx-op-lock-1',
        items: [
          {
            productId: initProd.id,
            gameNo: '5172',
            name: initProd.name,
            denomination: 200,
            barcode: '5172-333333-001',
            ticketSerial: '5172-333333-001',
            bookSerial: '5172-333333',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 200,
            totalAmount: 200
          }
        ]
      });
      expect(firstAttempt.ok).toBe(false);
      expect(firstAttempt.errorCode).toBe('CLOUD_COMMITTED_LOCAL_PERSIST_FAILED');
      expect(upstreamCommittedOpIds).toEqual(['sale_op_BRANCH_A_ctx-op-lock-1']);

      // 第 2 次重送同張票（模擬本機儲存空間仍滿）：必須鎖定重複送單，且絕不再次呼叫上游扣庫！
      harness.localStorageMock.failNextSetItemOnce(STORAGE_KEYS.PRODUCTS);
      const lockedRetry = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '測試收銀',
        paymentMethod: 'cash',
        clientTxId: 'ctx-op-lock-1',
        items: [
          {
            productId: initProd.id,
            gameNo: '5172',
            name: initProd.name,
            denomination: 200,
            barcode: '5172-333333-001',
            ticketSerial: '5172-333333-001',
            bookSerial: '5172-333333',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 200,
            totalAmount: 200
          }
        ]
      });
      expect(lockedRetry.ok).toBe(false);
      expect(lockedRetry.errorCode).toBe('CLOUD_COMMITTED_LOCAL_RECOVERY_LOCKED');
      expect(upstreamCommittedOpIds.length).toBe(1);

      // 第 3 次：本機空間恢復後再次重試，自動依原 opId 補抓完成，上游提交仍維持 1 次，本機散張只扣 1 張 (100 -> 99)
      const recoveredRetry = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '測試收銀',
        paymentMethod: 'cash',
        clientTxId: 'ctx-op-lock-1',
        items: [
          {
            productId: initProd.id,
            gameNo: '5172',
            name: initProd.name,
            denomination: 200,
            barcode: '5172-333333-001',
            ticketSerial: '5172-333333-001',
            bookSerial: '5172-333333',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 200,
            totalAmount: 200
          }
        ]
      });
      expect(recoveredRetry.ok).toBe(true);
      expect(recoveredRetry.sale?.idempotentReplay).toBe(true);
      expect(upstreamCommittedOpIds.length).toBe(1);

      const prodsAfter = await api.getProducts();
      expect(prodsAfter.find(p => p.id === initProd.id)!.stockBranchA.looseTickets).toBe(99);
      const salesAfter = await api.getSales();
      expect(salesAfter.length).toBe(1);
      expect(api.checkBarcodeSoldStatusRealtime('5172-333333-001', { storeId: 'BRANCH_A' }).isBlocked).toBe(true);
    });

    it('推播序號延後確認與並發輕量版號請求合併：本機失敗不推進 SSE 序號，6 筆同時查版號僅發送 1 次請求且無異動零全表下載', async () => {
      // 1. SSE 推播序號：先收到 seq=10 並成功確認
      const evt10 = { eventId: 'sse-10', eventSeq: 10, version: 10, canonicalKey: 'products', type: 'doc_updated' };
      expect(canAcceptSseEvent(evt10)).toBe(true);
      confirmSseEventApplied(evt10);
      expect(getSseEventGuardDiagnostics().lastConfirmedSseEventSeq).toBe(10);

      // 收到 seq=11，但模擬本機落盤失敗（未呼叫 confirmSseEventApplied）
      const evt11 = { eventId: 'sse-11', eventSeq: 11, version: 11, canonicalKey: 'products', type: 'doc_updated' };
      expect(canAcceptSseEvent(evt11)).toBe(true);
      expect(getSseEventGuardDiagnostics().lastConfirmedSseEventSeq).toBe(10);

      // 重連後伺服器重送同一筆 evt11：必須仍可被接受套用！套用成功確認後序號才推進至 11，再次重送即被去重攔截
      expect(canAcceptSseEvent(evt11)).toBe(true);
      confirmSseEventApplied(evt11);
      expect(getSseEventGuardDiagnostics().lastConfirmedSseEventSeq).toBe(11);
      expect(canAcceptSseEvent(evt11)).toBe(false);

      // 2. 並發輕量版號查詢合併 (single-flight coalescing) 且無異動不下載全表
      let versionApiCalls = 0;
      let docPullCalls = 0;
      globalThis.fetch = vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes('/api/sync/version')) {
          versionApiCalls += 1;
          await new Promise(r => setTimeout(r, 15));
          return new Response(
            JSON.stringify({
              ok: true,
              storageBackend: 'firestore_shared',
              version: 25,
              lastUpdated: 1766365000000,
              meta: { scratch_products_v1: { version: 25, timestamp: 1766365000000 } }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        docPullCalls += 1;
        return new Response(
          JSON.stringify({ ok: true, exists: true, storageBackend: 'firestore_shared', version: 25, timestamp: 1766365000000, payload: [baseProduct] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 先建立基準 25
      await api.checkCloudVersionDiffAndSync();
      versionApiCalls = 0;
      docPullCalls = 0;

      // 同時觸發 6 個前景/喚醒/重連版本核對
      const results = await Promise.all([
        api.checkCloudVersionDiffAndSync(),
        api.checkCloudVersionDiffAndSync(),
        api.checkCloudVersionDiffAndSync(),
        api.checkCloudVersionDiffAndSync(),
        api.checkCloudVersionDiffAndSync(),
        api.checkCloudVersionDiffAndSync()
      ]);
      expect(results.every(r => r.ok && r.mode === 'noop_up_to_date')).toBe(true);
      expect(versionApiCalls).toBe(1);
      expect(docPullCalls).toBe(0);
    });

    it('交班預覽增量統計 vs 完整重算對照：跨午夜 (Asia/Taipei)、作廢、獨立兌獎、期初現金變更差額均為 0 元，且序號防護自動丟棄過期結果', async () => {
      // 建立跨午夜銷售單：
      // - 2026-12-21T15:30:00Z -> 台北 2026-12-21 23:30:00 (歸屬 12/21)
      // - 2026-12-21T16:30:00Z -> 台北 2026-12-22 00:30:00 (跨午夜歸屬 12/22)
      const crossMidnightSales: ScratchSale[] = [
        {
          id: 's-1221-late',
          saleNo: 'SAL-1221-01',
          storeId: 'BRANCH_A',
          saleDate: '2026-12-21T15:30:00.000Z',
          cashier: '夜班',
          paymentMethod: 'cash',
          status: 'completed',
          subtotalAmount: 1000,
          discountAmount: 0,
          totalAmount: 1000,
          prizeRedemptionAmount: 200,
          totalCommissionProfit: 100,
          items: []
        },
        {
          id: 's-1222-cash',
          saleNo: 'SAL-1222-01',
          storeId: 'BRANCH_A',
          saleDate: '2026-12-21T16:30:00.000Z',
          cashier: '早班',
          paymentMethod: 'cash',
          status: 'completed',
          subtotalAmount: 2000,
          discountAmount: 0,
          totalAmount: 2000,
          prizeRedemptionAmount: 300,
          totalCommissionProfit: 200,
          items: []
        },
        {
          id: 's-1222-digital',
          saleNo: 'SAL-1222-02',
          storeId: 'BRANCH_A',
          saleDate: '2026-12-22T02:00:00.000Z',
          cashier: '早班',
          paymentMethod: 'linepay',
          status: 'completed',
          subtotalAmount: 600,
          discountAmount: 0,
          totalAmount: 600,
          prizeRedemptionAmount: 0,
          totalCommissionProfit: 60,
          items: []
        },
        {
          id: 's-1222-void',
          saleNo: 'SAL-1222-03',
          storeId: 'BRANCH_A',
          saleDate: '2026-12-22T03:00:00.000Z',
          cashier: '早班',
          paymentMethod: 'cash',
          status: 'voided',
          subtotalAmount: 500,
          discountAmount: 0,
          totalAmount: 500,
          prizeRedemptionAmount: 100,
          totalCommissionProfit: 50,
          items: []
        }
      ];

      const standaloneRedemptions = {
        '5172-500001-008': {
          ticketSerial: '5172-500001-008',
          storeId: 'BRANCH_A',
          redeemedAt: '2026-12-21T17:10:00.000Z', // 台北 2026-12-22 01:10
          payoutChannel: 'STORE_CASH',
          netPayoutAmount: 400
        },
        '5172-500001-009': {
          ticketSerial: '5172-500001-009',
          storeId: 'BRANCH_A',
          redeemedAt: '2026-12-22T04:00:00.000Z',
          payoutChannel: 'BANK_GUIDED', // 銀行引導兌獎不扣門市錢櫃
          netPayoutAmount: 10000
        }
      };

      const txs: InventoryTransaction[] = [
        {
          id: 'tx-open-1222',
          timestamp: '2026-12-21T16:45:00.000Z', // 台北 2026-12-22 00:45
          type: 'BOOK_OPEN',
          docNo: 'OPEN-20261222-001',
          productId: baseProduct.id,
          gameNo: baseProduct.gameNo,
          productName: baseProduct.name,
          denomination: 200,
          barcode: baseProduct.barcode,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          qtyChangeBooks: -2,
          qtyChangeTickets: 200,
          balanceBooksAfter: 3,
          balanceTicketsAfter: 700,
          unitCost: 18000,
          unitPrice: 20000,
          totalAmount: 40000,
          operator: '早班'
        }
      ];

      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [baseProduct]);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SALES, crossMidnightSales);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.REDEEMED_TICKETS, standaloneRedemptions);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.INVENTORY_TX, txs);

      const p1221 = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-21', 5000, 0);
      expect(p1221.cashSalesTotal - 1000).toBe(0);
      expect(p1221.totalPrizeRedemptionPayout - 200).toBe(0);
      expect(p1221.expectedDrawerCash - (5000 + 1000 - 200)).toBe(0);

      const p1222 = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-22', 8000, 150);
      // 完整重算真值：現金 2000、數位 600、作廢 500 (1筆)、兌獎 = 單內 300 + 獨立現金兌獎 400 + 額外輸入 150 = 850、拆本 2 本
      const oracleExpectedCash = 8000 + 2000 - (300 + 400 + 150);
      expect(p1222.cashSalesTotal - 2000).toBe(0);
      expect(p1222.digitalSalesTotal - 600).toBe(0);
      expect(p1222.voidedTotal - 500).toBe(0);
      expect(p1222.voidedCount).toBe(1);
      expect(p1222.activeSalesCount).toBe(2);
      expect(p1222.totalPrizeRedemptionPayout - 850).toBe(0);
      expect(p1222.openedBooksToday).toBe(2);
      expect(p1222.expectedDrawerCash - oracleExpectedCash).toBe(0);

      // 僅修改期初現金 (8000 -> 10500)，不重掃歷史，差額依然為 0 元
      const p1222NewOpening = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-22', 10500, 150);
      expect(p1222NewOpening.expectedDrawerCash - (10500 + 2000 - 850)).toBe(0);

      // 驗證非同步預覽請求序號防護：切店或切日期後，晚到的舊請求必須被丟棄
      const seqGuard = createShiftPreviewSequenceGuard();
      const staleToken = seqGuard.issue('BRANCH_A', '2026-12-21');
      const freshToken = seqGuard.issue('BRANCH_B', '2026-12-22');
      expect(seqGuard.isCurrent(staleToken)).toBe(false);
      expect(seqGuard.isCurrent(freshToken)).toBe(true);
    });

    it('報表單次掃描彙總 (aggregateProductStockMovementsSinglePass)：任一鍵匹配語意一致且雙鍵同時命中不重複計入', () => {
      const prodA: ScratchProduct = { ...baseProduct, id: 'prod-a', gameNo: '5172' };
      const prodB: ScratchProduct = { ...baseProduct, id: 'prod-b', gameNo: '5199', name: '(500元)大發財' };
      const txs: InventoryTransaction[] = [
        // 同時命中 prodA.id 與 prodA.gameNo -> 只能算 1 次進貨 (3 本)！
        {
          id: 'tx-both-keys',
          timestamp: '2026-12-22 09:00:00',
          type: 'PURCHASE_IN',
          docNo: 'PO-20261222-001',
          productId: 'prod-a',
          gameNo: '5172',
          productName: prodA.name,
          denomination: 200,
          barcode: prodA.barcode,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          qtyChangeBooks: 3,
          qtyChangeTickets: 0,
          balanceBooksAfter: 8,
          balanceTicketsAfter: 500,
          unitCost: 18000,
          unitPrice: 20000,
          totalAmount: 60000,
          operator: '店長'
        },
        // 僅命中 gameNo ('5172') 而 productId 為舊代碼 -> 仍須算入 prodA (散張售出 4 張)
        {
          id: 'tx-gameno-only',
          timestamp: '2026-12-22 10:00:00',
          type: 'SALE_OUT',
          docNo: 'SAL-20261222-001',
          productId: 'legacy-id-5172',
          gameNo: '5172',
          productName: prodA.name,
          denomination: 200,
          barcode: prodA.barcode,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          qtyChangeBooks: 0,
          qtyChangeTickets: -4,
          balanceBooksAfter: 8,
          balanceTicketsAfter: 496,
          unitCost: 180,
          unitPrice: 200,
          totalAmount: 800,
          operator: '收銀'
        },
        // 調撥與盤點調整命中 prodB
        {
          id: 'tx-trf-b',
          timestamp: '2026-12-22 11:00:00',
          type: 'TRANSFER_IN',
          docNo: 'TRF-20261222-002',
          productId: 'prod-b',
          gameNo: '5199',
          productName: prodB.name,
          denomination: 500,
          barcode: prodB.barcode,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          qtyChangeBooks: 2,
          qtyChangeTickets: 0,
          balanceBooksAfter: 2,
          balanceTicketsAfter: 0,
          unitCost: 27000,
          unitPrice: 30000,
          totalAmount: 60000,
          operator: '店長'
        },
        // 已知重複入庫單 -> 必須排除
        {
          id: 'dup-tx-ignore',
          timestamp: '2026-12-22 11:30:00',
          type: 'PURCHASE_IN',
          docNo: 'DUP-DOC-001',
          productId: 'prod-a',
          gameNo: '5172',
          productName: prodA.name,
          denomination: 200,
          barcode: prodA.barcode,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          qtyChangeBooks: 99,
          qtyChangeTickets: 0,
          balanceBooksAfter: 107,
          balanceTicketsAfter: 496,
          unitCost: 18000,
          unitPrice: 20000,
          totalAmount: 1980000,
          operator: '系統'
        }
      ];

      const list = aggregateProductStockMovementsSinglePass({
        products: [prodA, prodB],
        inventoryTransactions: txs,
        selectedStore: 'BRANCH_A',
        isDateInSelectedPeriod: (ts) => ts.startsWith('2026-12-22'),
        duplicateTxIds: new Set(['dup-tx-ignore']),
        duplicateDocNos: new Set(['DUP-DOC-001']),
        formalInboundCheck: () => true
      });

      const statsA = list[0];
      expect(statsA.purchaseBooksIn).toBe(3); // 絕非 6，也未混入重複單 99
      expect(statsA.salesLooseOut).toBe(4);
      expect(statsA.salesBooksOut).toBe(0);

      const statsB = list[1];
      expect(statsB.netTransferBooks).toBe(2);
    });

    it('歷史銷售與已售票號分批移轉核對及可逆回退測試：筆數、金額與票號完全一致後才縮減快取，且可無損還原舊版備份', async () => {
      const legacySales: ScratchSale[] = [];
      const legacySold: SoldTicketRecord[] = [];
      for (let i = 1; i <= 120; i++) {
        const serial = `5172-410000-${String(i).padStart(3, '0')}`;
        legacySales.push({
          id: `mig-sale-${i}`,
          saleNo: `SAL-MIG-${i}`,
          storeId: 'BRANCH_A',
          saleDate: '2026-12-10T06:00:00.000Z',
          cashier: '歷史收銀',
          paymentMethod: 'cash',
          status: 'completed',
          subtotalAmount: 200,
          discountAmount: 0,
          totalAmount: 200,
          totalCommissionProfit: 20,
          ticketSerials: [serial],
          items: [
            {
              productId: baseProduct.id,
              gameNo: '5172',
              name: baseProduct.name,
              denomination: 200,
              barcode: serial,
              ticketSerial: serial,
              bookSerial: '5172-410000',
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 200,
              totalAmount: 200
            }
          ]
        });
        legacySold.push({
          serial,
          rawBarcode: serial,
          gameNo: '5172',
          productName: baseProduct.name,
          denomination: 200,
          bookSerial: '5172-410000',
          ticketNo: String(i).padStart(3, '0'),
          saleId: `mig-sale-${i}`,
          saleNo: `SAL-MIG-${i}`,
          storeId: 'BRANCH_A',
          storeName: '台中朝富店',
          cashier: '歷史收銀',
          workstationId: 'WS-1024',
          soldAt: '2026-12-10 14:00:00',
          status: 'SOLD'
        });
      }

      harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [baseProduct]);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SALES, legacySales);
      harness.localStorageMock.seedRaw(STORAGE_KEYS.SOLD_TICKETS, legacySold);
      const rawLenBefore = harness.localStorageMock.getItem(STORAGE_KEYS.SALES)!.length;

      const migRes = await api.ensureIncrementalLedgerReady();
      expect(migRes.active).toBe(true);
      expect(harness.localStorageMock.getItem(INCREMENTAL_LEDGER_META_STORAGE_KEY)).not.toBeNull();
      // 驗證核對通過後 localStorage 舊整包快取已縮減為小型摘要，且查詢歷史與查票完全無損
      expect(harness.localStorageMock.getItem(STORAGE_KEYS.SALES)!.length).toBeLessThan(rawLenBefore / 10);
      expect((await api.getSales()).length).toBe(120);
      expect(api.checkBarcodeSoldStatusRealtime('5172-410000-088', { storeId: 'BRANCH_A' }).isBlocked).toBe(true);

      // 執行可逆回退：完整還原 120 筆歷史銷售 (總金額 NT$ 24,000) 與已售票號至 localStorage
      const rollbackRes = await rollbackHistoricalSalesMigration({
        salesStorageKey: STORAGE_KEYS.SALES,
        soldTicketsStorageKey: STORAGE_KEYS.SOLD_TICKETS
      });
      expect(rollbackRes.ok).toBe(true);
      expect(rollbackRes.restoredCount).toBe(120);
      expect(rollbackRes.restoredTotalAmount).toBe(24000);
      api.resetScanIndexForTest();
      expect((await api.getSales()).length).toBe(120);
      expect(api.checkBarcodeSoldStatusRealtime('5172-410000-088', { storeId: 'BRANCH_A' }).isBlocked).toBe(true);
    });
  });

  describe('同機量化基準測試：1,000 / 10,000 / 30,000 筆銷售（冷啟動、結帳、交班預覽、查票 P50/P95 與全儲存介面寫入量）', () => {
    it('量測 1千 / 1萬 / 3萬筆既有銷售下每組 21 次結帳、交班預覽、查票與 500 次連掃效能及 localStorage + IndexedDB 寫入量', async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            ok: true,
            committed: true,
            verifiedCommit: true,
            storageBackend: 'firestore_shared',
            version: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const scaleBenchmarks: Record<string, any> = {};

      for (const scale of [1000, 10000, 30000]) {
        harness = createInstrumentedStorageAndIdb();
        installHarnessGlobals(harness);
        api.resetScanIndexForTest();

        const seededSales: ScratchSale[] = new Array(scale);
        const seededSold: SoldTicketRecord[] = new Array(scale);
        for (let i = 0; i < scale; i++) {
          const bookNo = String(100000 + Math.floor(i / 100));
          const ticketNo = String((i % 100) + 1).padStart(3, '0');
          const serial = `5172-${bookNo}-${ticketNo}`;
          seededSales[i] = {
            id: `bench-sale-${scale}-${i}`,
            saleNo: `SAL-B-${scale}-${i}`,
            storeId: 'BRANCH_A',
            saleDate: '2026-12-15T04:00:00.000Z',
            cashier: '基準測試員',
            paymentMethod: 'cash',
            status: 'completed',
            subtotalAmount: 200,
            discountAmount: 0,
            totalAmount: 200,
            totalCommissionProfit: 20,
            ticketSerials: [serial],
            items: [
              {
                productId: baseProduct.id,
                gameNo: '5172',
                name: baseProduct.name,
                denomination: 200,
                barcode: serial,
                ticketSerial: serial,
                bookSerial: `5172-${bookNo}`,
                saleType: 'single_ticket',
                qty: 1,
                unitPrice: 200,
                totalAmount: 200
              }
            ]
          };
          seededSold[i] = {
            serial,
            rawBarcode: serial,
            gameNo: '5172',
            productName: baseProduct.name,
            denomination: 200,
            bookSerial: `5172-${bookNo}`,
            ticketNo,
            saleId: `bench-sale-${scale}-${i}`,
            saleNo: `SAL-B-${scale}-${i}`,
            storeId: 'BRANCH_A',
            storeName: '台中朝富店',
            cashier: '基準測試員',
            workstationId: 'WS-1024',
            soldAt: '2026-12-15 12:00:00',
            status: 'SOLD'
          };
        }

        const richStockProduct: ScratchProduct = {
          ...baseProduct,
          stockBranchA: { books: 10, looseTickets: 5000 },
          currentStock: 6500
        };
        harness.localStorageMock.seedRaw(STORAGE_KEYS.PRODUCTS, [richStockProduct]);
        harness.localStorageMock.seedRaw(STORAGE_KEYS.SALES, seededSales);
        harness.localStorageMock.seedRaw(STORAGE_KEYS.SOLD_TICKETS, seededSold);
        harness.localStorageMock.seedRaw(STORAGE_KEYS.INVENTORY_TX, []);
        harness.localStorageMock.seedRaw(STORAGE_KEYS.PURCHASE_ORDERS, []);
        harness.localStorageMock.seedRaw(STORAGE_KEYS.TRANSFERS, []);

        // 若系統具備歷史銷售熱冷分層／IndexedDB 增量帳本初始化，先完成驗證歸檔（與門市啟動／背景移轉一致）
        if (typeof (api as any).ensureIncrementalLedgerReady === 'function') {
          await (api as any).ensureIncrementalLedgerReady();
        }

        const tCold0 = performance.now();
        api.checkBarcodeSoldStatusRealtime('5172-999999-001', { storeId: 'BRANCH_A' });
        const coldBuildMs = Number((performance.now() - tCold0).toFixed(4));
        expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);

        const checkoutSamplesMs: number[] = [];
        const shiftPreviewSamplesMs: number[] = [];
        const postCheckoutScanSamplesMs: number[] = [];
        const lsWriteCharsSamples: number[] = [];
        const idbWriteCharsSamples: number[] = [];
        const totalWriteCharsSamples: number[] = [];
        const totalWriteOpsSamples: number[] = [];
        let run11Breakdown: StorageWriteStats | null = null;

        for (let run = 1; run <= 21; run++) {
          const newSerial = `5172-888888-${String(run).padStart(3, '0')}`;
          harness.startTracking();
          const tSale0 = performance.now();
          const saleOut = await api.createSale({
            storeId: 'BRANCH_A',
            cashier: '基準收銀員',
            paymentMethod: 'cash',
            items: [
              {
                productId: richStockProduct.id,
                gameNo: '5172',
                name: richStockProduct.name,
                denomination: 200,
                barcode: newSerial,
                ticketSerial: newSerial,
                bookSerial: '5172-888888',
                saleType: 'single_ticket',
                qty: 1,
                unitPrice: 200,
                totalAmount: 200
              }
            ]
          });
          const saleMs = performance.now() - tSale0;
          const writeStats = harness.stopTracking();
          expect(saleOut.ok).toBe(true);

          checkoutSamplesMs.push(saleMs);
          lsWriteCharsSamples.push(writeStats.localStorageChars);
          idbWriteCharsSamples.push(writeStats.idbChars);
          totalWriteCharsSamples.push(writeStats.totalChars);
          totalWriteOpsSamples.push(writeStats.totalWriteOps);
          if (run === 11) {
            run11Breakdown = writeStats;
          }

          // 交班預覽計時（同一分店與歷史高密度日期 2026-12-15）
          const tPrev0 = performance.now();
          const preview = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-15', 5000 + run * 10);
          shiftPreviewSamplesMs.push(performance.now() - tPrev0);
          expect(preview.activeSalesCount).toBeGreaterThanOrEqual(scale);

          // 結帳後首次查票計時
          const nextProbe = `5172-777777-${String(run).padStart(3, '0')}`;
          const tScan0 = performance.now();
          const checkRes = api.checkBarcodeSoldStatusRealtime(nextProbe, { storeId: 'BRANCH_A' });
          postCheckoutScanSamplesMs.push(performance.now() - tScan0);
          expect(checkRes.isBlocked).toBe(false);

          const soldCheck = api.checkBarcodeSoldStatusRealtime(newSerial, { storeId: 'BRANCH_A' });
          expect(soldCheck.isBlocked).toBe(true);
        }

        // 21 次結帳後仍只有 1 次完整索引重建
        expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);

        // 驗證總銷售筆數零流失（既有歷史 + 新增 21 筆皆可完整讀出）
        const allSalesAfter = await api.getSales();
        expect(allSalesAfter.length).toBe(scale + 21);

        scaleBenchmarks[`sales_${scale}`] = {
          coldInitialIndexBuildMs: coldBuildMs,
          checkoutMs: computePercentiles(checkoutSamplesMs),
          shiftPreviewMs: computePercentiles(shiftPreviewSamplesMs),
          postCheckoutFirstScanMs: computePercentiles(postCheckoutScanSamplesMs),
          localStorageWriteChars: computePercentiles(lsWriteCharsSamples),
          idbWriteChars: computePercentiles(idbWriteCharsSamples),
          totalStorageWriteChars: computePercentiles(totalWriteCharsSamples),
          totalStorageWriteOps: computePercentiles(totalWriteOpsSamples),
          run11Breakdown,
          fullRebuildCountAfter21Sales: api.getScanIndexDiagnostics().fullSoldRebuildCount
        };
      }

      // 連續 500 次模擬掃碼
      const continuousScanSamples: number[] = [];
      const simulatedCart: any[] = [];
      for (let i = 1; i <= 500; i++) {
        const bookPart = String(650000 + Math.floor(i / 100));
        const ticketPart = String((i % 100) + 1).padStart(3, '0');
        const barcode = `5172-${bookPart}-${ticketPart}`;
        const t0 = performance.now();
        const check = api.checkBarcodeSoldStatusRealtime(barcode, {
          storeId: 'BRANCH_A',
          currentCartItems: simulatedCart,
          saleType: 'single_ticket'
        });
        continuousScanSamples.push(performance.now() - t0);
        expect(check.isBlocked).toBe(false);
        simulatedCart.push({
          productId: baseProduct.id,
          gameNo: '5172',
          name: baseProduct.name,
          denomination: 200,
          barcode,
          ticketSerial: check.canonicalSerial,
          bookSerial: `5172-${bookPart}`,
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200
        });
      }

      const continuous500Stats = computePercentiles(continuousScanSamples);
      console.info(
        '[R8_SAME_MACHINE_BENCHMARK]',
        JSON.stringify({
          scaleBenchmarks,
          continuous500ScansMs: continuous500Stats
        })
      );

      // 效能驗收門檻：
      // 1. 30,000 筆時每筆結帳全儲存介面 (localStorage + IndexedDB) 寫入長度中位數較 R7 (27,836,737) 降低 90% 以上 (< 2,783,673)
      expect(scaleBenchmarks.sales_30000.totalStorageWriteChars.median).toBeLessThan(2_783_673);
      // 2. 30,000 筆時交班預覽 P95 降至 20 ms 內
      expect(scaleBenchmarks.sales_30000.shiftPreviewMs.p95).toBeLessThan(20);
      // 3. 結帳後首次查票與 500 次連掃維持毫秒級增量索引
      expect(scaleBenchmarks.sales_30000.postCheckoutFirstScanMs.p95).toBeLessThan(5);
      expect(continuous500Stats.p95).toBeLessThan(5);
    }, 90000);
  });
});
