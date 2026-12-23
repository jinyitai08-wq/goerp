import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  api,
  CHAOFU_GAP_RECON_SALE_ID,
  reconcileChaofuGapSaleList
} from '../services/api';
import {
  getSyncStatus,
  resetAtomicSyncStateForTest,
  setForceBackendApiForTest,
  saveCloudDataImmediate,
  executeAtomicCloudMutation,
  reconcilePendingAtomicOps
} from '../services/cloudSync';
import { ScratchProduct, ScratchSale, SoldTicketRecord, UserAccount } from '../types';
import {
  ChunkLoadFailureError,
  createRetryableLazyComponent,
  getChunkPreloadDiagnostics,
  preloadPosChunksForUser,
  resetChunkPreloadStateForTest,
  shouldPreloadPosForUser
} from '../utils/lazyChunkLoader';
import {
  createSessionLoadCoordinator,
  type AppModuleLoaders,
  type AppModulePayloads
} from '../utils/sessionLoadCoordinator';
import { createSharedCloudStore, isStoreDomainError } from '../server/sharedCloudStore';

function computePercentiles(samplesMs: number[]): { p50: number; p95: number; min: number; max: number; mean: number } {
  if (samplesMs.length === 0) return { p50: 0, p95: 0, min: 0, max: 0, mean: 0 };
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const pick = (q: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return Number(sorted[idx].toFixed(4));
  };
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    p50: pick(0.5),
    p95: pick(0.95),
    min: Number(sorted[0].toFixed(4)),
    max: Number(sorted[sorted.length - 1].toFixed(4)),
    mean: Number((sum / sorted.length).toFixed(4))
  };
}

function createInMemoryW3cIndexedDb(): IDBFactory {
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

  const makeAsyncReq = <T>(compute: () => T): IDBRequest<T> => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = compute();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req as IDBRequest<T>;
  };

  return {
    open(name: string, version = 1): IDBOpenDBRequest {
      const req: any = { result: undefined, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        try {
          let dbState = dbs.get(name);
          const needsUpgrade = !dbState || version > dbState.version;
          if (!dbState) {
            dbState = { name, version, stores: new Map() };
            dbs.set(name, dbState);
          } else if (needsUpgrade) {
            dbState.version = version;
          }

          const wrapStore = (st: MemStore, onOpScheduled?: () => void) => ({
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
              onOpScheduled?.();
              return makeAsyncReq(() => {
                const k = encodeKey(extractKey(value, st.keyPath));
                st.records.set(k, structuredClone(value));
                return k;
              });
            },
            get(key: any) {
              onOpScheduled?.();
              return makeAsyncReq(() => {
                const hit = st.records.get(encodeKey(key));
                return hit === undefined ? undefined : structuredClone(hit);
              });
            },
            getAll() {
              onOpScheduled?.();
              return makeAsyncReq(() => Array.from(st.records.values()).map(v => structuredClone(v)));
            },
            index(idxName: string) {
              const idxDef = st.indexes.get(idxName);
              if (!idxDef) throw new Error(`Index not found: ${idxName}`);
              return {
                name: idxDef.name,
                keyPath: idxDef.keyPath,
                getAll(queryKey?: any) {
                  onOpScheduled?.();
                  return makeAsyncReq(() => {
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
          });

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
            transaction(storeNames: string | string[]) {
              const names = Array.isArray(storeNames) ? storeNames : [storeNames];
              let scheduledOps = 0;
              const tx: any = {
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore(sName: string) {
                  if (!names.includes(sName)) throw new Error(`Store ${sName} not in transaction`);
                  const st = dbState!.stores.get(sName);
                  if (!st) throw new Error(`ObjectStore ${sName} does not exist`);
                  return wrapStore(st, () => {
                    scheduledOps += 1;
                  });
                }
              };
              // Complete transaction on macrotask after queued microtask requests finish
              setTimeout(() => {
                void scheduledOps;
                if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
              }, 0);
              return tx as IDBTransaction;
            },
            close() {}
          };

          req.result = dbHandle;
          if (needsUpgrade && typeof req.onupgradeneeded === 'function') {
            req.onupgradeneeded({ target: req });
          }
          if (typeof req.onsuccess === 'function') {
            req.onsuccess({ target: req });
          }
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') req.onerror({ target: req });
        }
      });
      return req as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;
}

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  public setCalls: Array<{ key: string; value: string }> = [];

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
    this.setCalls = [];
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    const str = String(value);
    this.setCalls.push({ key, value: str });
    this.store.set(key, str);
  }

  seedRaw(key: string, value: unknown): void {
    this.store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
}

function buildChaofuGapSale(overrides: Partial<ScratchSale> = {}): ScratchSale {
  const amount = overrides.totalAmount ?? 100;
  const comm = overrides.totalCommissionProfit ?? Math.round(amount * 0.1);
  return {
    id: CHAOFU_GAP_RECON_SALE_ID,
    saleNo: 'SAL-CHAOFU-GAP-20261202',
    storeId: 'BRANCH_A',
    saleDate: '2026-12-02T06:00:00.000Z', // 2026-12-02 14:00 Taipei
    cashier: '朝富店過渡對帳',
    paymentMethod: 'cash',
    status: 'completed',
    subtotalAmount: amount,
    discountAmount: 0,
    totalAmount: amount,
    totalCommissionProfit: comm,
    commissionEarned: comm,
    netCashAmount: amount,
    netReceivedAmount: amount,
    items: [
      {
        productId: 'scratch-200-7244',
        gameNo: '5171',
        name: '門市櫃台零售彙總對帳',
        denomination: 100,
        barcode: '5171',
        saleType: 'single_ticket',
        qty: Math.max(1, Math.round(amount / 100)),
        unitPrice: 100,
        totalAmount: amount
      }
    ],
    ...overrides
  };
}

function buildNormalChaofuSale(id: string, amount: number, isoDate = '2026-12-02T03:00:00.000Z'): ScratchSale {
  const comm = Math.round(amount * 0.1);
  return {
    id,
    saleNo: `SAL-C1-${id}`,
    storeId: 'BRANCH_A',
    saleDate: isoDate,
    cashier: '朝富店員A',
    paymentMethod: 'cash',
    status: 'completed',
    subtotalAmount: amount,
    discountAmount: 0,
    totalAmount: amount,
    totalCommissionProfit: comm,
    commissionEarned: comm,
    netCashAmount: amount,
    netReceivedAmount: amount,
    items: [
      {
        productId: 'scratch-200-6875',
        gameNo: '5172',
        name: '(200元)猜拳高手',
        denomination: 200,
        barcode: `5172-021891-001`,
        saleType: 'single_ticket',
        qty: Math.max(1, Math.round(amount / 200)),
        unitPrice: 200,
        totalAmount: amount
      }
    ]
  };
}

describe('R7 P0 營運修正與同步安全回歸測試 (以 R6 為基準)', () => {
  let memStorage: MemoryStorage;
  let origWindow: any;
  let origLocalStorage: any;
  let origSessionStorage: any;
  let origFetch: any;

  beforeEach(() => {
    memStorage = new MemoryStorage();
    const sessionMem = new MemoryStorage();
    origWindow = (globalThis as any).window;
    origLocalStorage = (globalThis as any).localStorage;
    origSessionStorage = (globalThis as any).sessionStorage;
    origFetch = globalThis.fetch;

    (globalThis as any).localStorage = memStorage;
    (globalThis as any).sessionStorage = sessionMem;
    (globalThis as any).window = {
      ...(origWindow || {}),
      localStorage: memStorage,
      sessionStorage: sessionMem,
      location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/', pathname: '/', search: '', hash: '' },
      navigator: { onLine: true },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn()
    };

    resetAtomicSyncStateForTest();
    setForceBackendApiForTest(true);
  });

  afterEach(() => {
    resetAtomicSyncStateForTest();
    setForceBackendApiForTest(null);
    globalThis.fetch = origFetch;
    if (origWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = origWindow;
    }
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
    vi.restoreAllMocks();
  });

  describe('P0-1: 指定差額單 (sale-rec-chaofu-20261202-8100) 讀取零寫入與日結不變', () => {
    it('五種情境（完整明細、部分明細、離線、重複開頁、已沖正）讀取 getSales 與背景同步均須零本機改帳、零雲端寫入、日結金額不變', async () => {
      const cloudWriteRequests: Array<{ url: string; method: string; body?: string }> = [];
      globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        if (method !== 'GET') {
          cloudWriteRequests.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
        }
        if (url.includes('/api/sync/sales') || url.includes('/api/sync/scratch_sales_v1')) {
          const currentLocal = JSON.parse(memStorage.getItem('scratch_wms_sales') || '[]');
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              timestamp: 1764660000000,
              payload: currentLocal
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ok: true, exists: false, storageBackend: 'firestore_shared', timestamp: 0, payload: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const scenarios: Array<{
        name: string;
        online: boolean;
        repeatReads: number;
        runBackgroundSync: boolean;
        initialSales: ScratchSale[];
        expectedCashTotal: number;
        expectedGapAmount: number;
        expectedGapStatus: 'completed' | 'voided';
      }> = [
        {
          name: '1. 完整明細 (真實明細已達 8,300 元 + 既有差額單 8,100 元並存)',
          online: true,
          repeatReads: 1,
          runBackgroundSync: false,
          initialSales: [
            buildNormalChaofuSale('real-1', 5000),
            buildNormalChaofuSale('real-2', 3300),
            buildChaofuGapSale({ totalAmount: 8100, subtotalAmount: 8100, netCashAmount: 8100, netReceivedAmount: 8100 })
          ],
          expectedCashTotal: 16400,
          expectedGapAmount: 8100,
          expectedGapStatus: 'completed'
        },
        {
          name: '2. 部分明細 (僅有差額單 100 元且無其他明細)',
          online: true,
          repeatReads: 1,
          runBackgroundSync: true,
          initialSales: [buildChaofuGapSale({ totalAmount: 100 })],
          expectedCashTotal: 100,
          expectedGapAmount: 100,
          expectedGapStatus: 'completed'
        },
        {
          name: '3. 離線模式 (斷網下讀取部分明細差額單 100 元)',
          online: false,
          repeatReads: 1,
          runBackgroundSync: false,
          initialSales: [buildNormalChaofuSale('real-offline-1', 2000), buildChaofuGapSale({ totalAmount: 100 })],
          expectedCashTotal: 2100,
          expectedGapAmount: 100,
          expectedGapStatus: 'completed'
        },
        {
          name: '4. 重複開頁 (連續 5 次開啟銷售頁讀取部分明細差額單 500 元)',
          online: true,
          repeatReads: 5,
          runBackgroundSync: false,
          initialSales: [buildNormalChaofuSale('real-reopen-1', 1200), buildChaofuGapSale({ totalAmount: 500 })],
          expectedCashTotal: 1700,
          expectedGapAmount: 500,
          expectedGapStatus: 'completed'
        },
        {
          name: '5. 已沖正 (差額單已由人工核准作廢 voided)',
          online: true,
          repeatReads: 2,
          runBackgroundSync: false,
          initialSales: [
            buildNormalChaofuSale('real-voided-1', 8300),
            buildChaofuGapSale({
              totalAmount: 8100,
              status: 'voided',
              voidReason: '主管核對後人工沖正',
              voidedBy: '總店主管'
            })
          ],
          expectedCashTotal: 8300,
          expectedGapAmount: 8100,
          expectedGapStatus: 'voided'
        }
      ];

      for (const sc of scenarios) {
        memStorage.clear();
        memStorage.seedRaw('scratch_wms_sales', sc.initialSales);
        memStorage.seedRaw('scratch_wms_products', []);
        memStorage.seedRaw('scratch_wms_inventory_tx', []);
        memStorage.seedRaw('scratch_wms_redeemed_tickets', {});
        memStorage.setCalls = [];
        cloudWriteRequests.length = 0;
        (globalThis as any).window.navigator.onLine = sc.online;

        const beforePreview = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-02', 5000);
        expect(beforePreview.cashSalesTotal, `${sc.name} - 讀取前日結現金應一致`).toBe(sc.expectedCashTotal);

        let lastReadSales: ScratchSale[] = [];
        for (let i = 0; i < sc.repeatReads; i++) {
          lastReadSales = await api.getSales();
        }

        const salesLocalWritesDuringRead = memStorage.setCalls.filter(c => c.key === 'scratch_wms_sales');
        expect(salesLocalWritesDuringRead.length, `${sc.name} - getSales 必須零本機寫入`).toBe(0);
        expect(cloudWriteRequests.length, `${sc.name} - getSales 必須零雲端寫入`).toBe(0);

        const gapRecord = lastReadSales.find(s => s.id === CHAOFU_GAP_RECON_SALE_ID);
        expect(gapRecord, `${sc.name} - 不得刪除既有差額單`).toBeDefined();
        expect(gapRecord!.totalAmount, `${sc.name} - 差額單金額不得被自動改寫`).toBe(sc.expectedGapAmount);
        expect(gapRecord!.status, `${sc.name} - 差額單狀態不得被自動改寫`).toBe(sc.expectedGapStatus);

        if (sc.runBackgroundSync) {
          cloudWriteRequests.length = 0;
          await api.syncAllFromCloud(false);
          const salesCloudPushes = cloudWriteRequests.filter(
            req => req.url.includes('/api/sync/sales') || req.url.includes('/api/sync/scratch_sales_v1')
          );
          expect(salesCloudPushes.length, `${sc.name} - 背景同步不得因局部資料重算並回寫雲端歷史帳款`).toBe(0);

          const storedAfterSync: ScratchSale[] = JSON.parse(memStorage.getItem('scratch_wms_sales') || '[]');
          const gapAfterSync = storedAfterSync.find(s => s.id === CHAOFU_GAP_RECON_SALE_ID);
          expect(gapAfterSync?.totalAmount, `${sc.name} - 背景同步後本機差額單金額不得被改寫為 8,300`).toBe(sc.expectedGapAmount);
        }

        const afterPreview = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-02', 5000);
        expect(afterPreview.cashSalesTotal, `${sc.name} - 讀取與同步後日結金額不得改變`).toBe(beforePreview.cashSalesTotal);
        expect(afterPreview.expectedDrawerCash, `${sc.name} - 應有錢櫃現金不得改變`).toBe(beforePreview.expectedDrawerCash);
      }

      // 純函式預覽仍保留不刪除既有邏輯，且須支援一次性主管核准有版本與異動前後紀錄的更正程序
      const previewOnly = reconcileChaofuGapSaleList([buildChaofuGapSale({ totalAmount: 100 })]);
      expect(previewOnly.changed).toBe(true);
      expect(previewOnly.sales[0].totalAmount).toBe(8300);

      // 驗證一次性主管核准有版本與異動前後紀錄的更正程序
      memStorage.clear();
      memStorage.seedRaw('scratch_wms_sales', [
        buildNormalChaofuSale('real-a', 3000),
        buildChaofuGapSale({ totalAmount: 8100 })
      ]);
      const missingApproval = await api.applyApprovedChaofuGapAdjustment({
        approvedBy: '',
        approvalReason: ''
      });
      expect(missingApproval.ok).toBe(false);
      expect(missingApproval.errorCode).toBe('APPROVAL_REQUIRED');

      const approvedRes = await api.applyApprovedChaofuGapAdjustment({
        approvedBy: '總店財務主管陳經理',
        approvalReason: '核對 2026-12-02 朝富店實體簽單與台彩日報表後核准調整過渡差額'
      });
      expect(approvedRes.ok).toBe(true);
      expect(approvedRes.record?.version).toBe(1);
      expect(approvedRes.record?.beforeSaleSnapshot.totalAmount).toBe(8100);
      expect(approvedRes.record?.afterSaleSnapshot.totalAmount).toBe(5300);

      // 第二次重複呼叫必須攔截，確保為一次性更正程序
      const duplicateRes = await api.applyApprovedChaofuGapAdjustment({
        approvedBy: '總店財務主管陳經理',
        approvalReason: '重複測試'
      });
      expect(duplicateRes.ok).toBe(false);
      expect(duplicateRes.errorCode).toBe('ALREADY_APPLIED_ONCE');
    });
  });

  describe('P0-2: 拉取失敗不全量上傳、僅補送有明確 opId 之待傳變更且收到確認後才計數', () => {
    it('斷網、部分模組失敗與過期版本下拉取失敗時，禁止自動觸發全量上傳 (pushAllToCloud)，庫存不可核實時標記 inventoryVerified=false (待核對)', async () => {
      memStorage.seedRaw('scratch_wms_sales', [buildNormalChaofuSale('local-sale-1', 200)]);
      memStorage.seedRaw('scratch_wms_products', [
        {
          id: 'scratch-200-6875',
          gameNo: '5172',
          name: '(200元)猜拳高手',
          denomination: 200,
          ticketsPerBook: 100,
          bookPrice: 20000,
          commissionRate: 10,
          status: 'active',
          issueDate: '2026-01-01',
          endDate: '2027-01-01',
          redeemDeadline: '2027-04-01',
          booksOnHand: 1,
          looseTicketsOnHand: 0,
          storeStock: {
            HQ: { books: 0, looseTickets: 0 },
            BRANCH_A: { books: 1, looseTickets: 0 },
            BRANCH_B: { books: 0, looseTickets: 0 },
            BRANCH_C: { books: 0, looseTickets: 0 }
          }
        }
      ]);

      const postUrls: string[] = [];
      let simulateMode: 'offline' | 'partial_products_fail' | 'online_ok' = 'offline';

      globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        if (method !== 'GET') {
          postUrls.push(url);
        }
        if (simulateMode === 'offline') {
          throw new Error('NetworkError: Failed to fetch');
        }
        if (simulateMode === 'partial_products_fail') {
          if (url.includes('products')) {
            return new Response(JSON.stringify({ ok: false, error: 'Upstream timeout' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              storageBackend: 'firestore_shared',
              timestamp: 1764660000000,
              version: 3,
              payload: []
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            exists: true,
            storageBackend: 'firestore_shared',
            timestamp: 1764665000000,
            version: 4,
            payload: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const pushSpy = vi.spyOn(api, 'pushAllToCloud');

      // 1. 完全斷網下拉取失敗
      const offlineRes: any = await api.syncAllFromCloud(true);
      expect(offlineRes.ok).toBe(false);
      expect(offlineRes.inventoryVerified).toBe(false);
      expect(pushSpy).not.toHaveBeenCalled();
      expect(postUrls.length).toBe(0);

      // 手動同步流程在同步失敗時同樣不得觸發 pushAllToCloud 全庫覆寫
      if (typeof (api as any).runSafeManualCloudSync === 'function') {
        const manualRes = await (api as any).runSafeManualCloudSync();
        expect(manualRes.ok).toBe(false);
        expect(pushSpy).not.toHaveBeenCalled();
        expect(postUrls.length).toBe(0);
      }

      // 2. 部分模組失敗 (products 503 無法核實庫存)
      simulateMode = 'partial_products_fail';
      const partialRes: any = await api.syncAllFromCloud(true);
      expect(partialRes.ok).toBe(false);
      expect(partialRes.inventoryVerified).toBe(false);
      expect(partialRes.moduleResults?.products?.ok).toBe(false);
      expect(Boolean(partialRes.moduleResults?.products?.error)).toBe(true);
      expect(pushSpy).not.toHaveBeenCalled();
    });

    it('pushAllToCloud 在寫入未獲伺服器確認時不得預先累計 pushedCount；待傳佇列恢復連線後只補送明確 opId 且不重複扣庫', async () => {
      memStorage.seedRaw('scratch_wms_sales', [buildNormalChaofuSale('s-1', 200)]);
      memStorage.seedRaw('scratch_wms_products', []);

      let allowServerAccept = false;
      const committedOpIds = new Set<string>();
      let stockDeductCount = 0;

      globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        if (url.includes('/api/sync/atomic-transaction') && method === 'POST') {
          if (!allowServerAccept) {
            throw new Error('Network unreachable');
          }
          const body = JSON.parse(String(init?.body || '{}'));
          expect(typeof body.opId).toBe('string');
          expect(body.opId.length).toBeGreaterThan(0);
          if (!committedOpIds.has(body.opId)) {
            committedOpIds.add(body.opId);
            stockDeductCount += 1;
          }
          return new Response(
            JSON.stringify({
              ok: true,
              committed: true,
              verifiedCommit: true,
              opId: body.opId,
              saleId: body.saleId,
              storeId: body.storeId,
              version: 11
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (!allowServerAccept) {
          return new Response(JSON.stringify({ ok: false, error: 'Service Unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({ ok: true, storageBackend: 'firestore_shared', timestamp: Date.now() }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 伺服器回應 503 時，pushAllToCloud 收到確認數為 0，pushedCount 必須是 0 (不可送出前就累計)
      const failedPush = await api.pushAllToCloud();
      expect(failedPush.pushedCount).toBe(0);

      // 離線送出具明確 opId 的原子變更：保留於待傳佇列，confirmedCount 為 0
      const queued = await executeAtomicCloudMutation({
        opId: 'op-sale-branch-a-001',
        storeId: 'BRANCH_A',
        saleId: 'sale-branch-a-001',
        stockDeltas: [{ productId: 'scratch-200-6875', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }],
        upserts: { scratch_sales_v1: [buildNormalChaofuSale('sale-branch-a-001', 200)] }
      });
      expect(queued.outcome).toBe('queued_offline');
      expect(getSyncStatus().confirmedCount || 0).toBe(0);

      // 恢復連線後重送兩次：只以原 opId 補送，收到確認後才計數，且絕不重複扣庫
      allowServerAccept = true;
      const replay1 = await reconcilePendingAtomicOps({ onlyDue: false });
      expect(replay1.confirmedIds).toContain(queued.opId);
      expect(getSyncStatus().confirmedCount).toBe(1);

      const replay2 = await reconcilePendingAtomicOps({ onlyDue: false });
      expect(replay2.confirmedIds.length).toBe(0);
      expect(stockDeductCount).toBe(1);

      // 驗證庫存不可核實標記「待核對」時依門市離線規則限制未核實整本/散張結帳，恢復同步後解除
      allowServerAccept = false;
      await api.syncAllFromCloud(true);
      expect(api.getInventoryVerificationState().inventoryVerified).toBe(false);
      const blockedSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashierName: '朝富店員A',
        paymentMethod: 'cash',
        items: [
          {
            productId: 'scratch-200-6875',
            gameNo: '5172',
            name: '(200元)猜拳高手',
            denomination: 200,
            barcode: '5172',
            saleType: 'whole_book',
            qty: 1,
            unitPrice: 20000,
            totalAmount: 20000
          }
        ]
      });
      expect(blockedSale.ok).toBe(false);
      expect(blockedSale.errorCode).toBe('INVENTORY_PENDING_VERIFICATION');

      api.confirmInventoryVerificationAfterCheck('朝富店長');
      expect(api.getInventoryVerificationState().inventoryVerified).toBe(true);
    });
  });

  describe('P0-3: 同步失敗不更新最後成功時間 (lastAttemptTime 與 lastSuccessTime 分離)', () => {
    it('同步成功時推進 lastSuccessTime / lastSyncTime；後續同步或寫入失敗時僅更新 lastAttemptTime，絕不覆蓋或推進 lastSuccessTime / lastSyncTime', async () => {
      let shouldFail = false;
      globalThis.fetch = vi.fn(async () => {
        if (shouldFail) {
          return new Response(JSON.stringify({ ok: false, error: 'Gateway Timeout' }), {
            status: 504,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            exists: true,
            storageBackend: 'firestore_shared',
            timestamp: 1764660000000,
            version: 2,
            payload: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 第一次同步成功：應記錄 lastSuccessTime 與 lastSyncTime
      const okSync: any = await api.syncAllFromCloud(true);
      expect(okSync.ok).toBe(true);
      const statusAfterSuccess: any = getSyncStatus();
      expect(statusAfterSuccess.status).toBe('synced');
      expect(typeof statusAfterSuccess.lastSyncTime).toBe('string');
      expect(statusAfterSuccess.lastSyncTime.length).toBeGreaterThan(0);
      expect(statusAfterSuccess.lastSuccessTime).toBe(statusAfterSuccess.lastSyncTime);
      expect(typeof statusAfterSuccess.lastAttemptTime).toBe('string');

      const frozenSuccessTime = statusAfterSuccess.lastSyncTime;
      await new Promise(r => setTimeout(r, 1100));

      // 第二次同步失敗 (HTTP 504)：lastAttemptTime 更新，但 lastSyncTime / lastSuccessTime 絕對不可推進！
      shouldFail = true;
      const failSync: any = await api.syncAllFromCloud(true);
      expect(failSync.ok).toBe(false);

      const statusAfterFail: any = getSyncStatus();
      expect(statusAfterFail.status).toBe('error');
      expect(statusAfterFail.lastSyncTime).toBe(frozenSuccessTime);
      expect(statusAfterFail.lastSuccessTime).toBe(frozenSuccessTime);
      expect(typeof statusAfterFail.lastAttemptTime).toBe('string');
      expect(statusAfterFail.lastAttemptTime).not.toBe(frozenSuccessTime);

      // 第三次直接寫入失敗 (saveCloudDataImmediate 遭遇 504)：同樣不得偽裝 status='synced' 或推進 lastSyncTime
      await saveCloudDataImmediate('sales', [buildNormalChaofuSale('s-fail-write', 200)]);
      const statusAfterFailedWrite: any = getSyncStatus();
      expect(statusAfterFailedWrite.status).toBe('error');
      expect(statusAfterFailedWrite.lastSyncTime).toBe(frozenSuccessTime);
      expect(statusAfterFailedWrite.lastSuccessTime).toBe(frozenSuccessTime);
    });
  });

  describe('Batch 1: 畫面分包重試保護與按權限登入後預載 POS', () => {
    beforeEach(() => {
      resetChunkPreloadStateForTest();
    });

    it('createRetryableLazyComponent 遇到暫時性載入失敗自動重試成功，版本切換連續失敗則拋出 ChunkLoadFailureError', async () => {
      let attemptCount = 0;
      const DummyComponent = () => null;
      const handle = createRetryableLazyComponent(
        'sales_orders_pos',
        async () => {
          attemptCount += 1;
          if (attemptCount === 1) {
            throw new Error('Failed to fetch dynamically imported module: /assets/SalesOrdersView.js');
          }
          return { default: DummyComponent };
        },
        { retryDelayMs: 5 }
      );

      expect(handle.isCached()).toBe(false);
      const mod = await handle.preload();
      expect(mod.default).toBe(DummyComponent);
      expect(attemptCount).toBe(2);
      expect(handle.isCached()).toBe(true);

      const brokenHandle = createRetryableLazyComponent(
        'reports_view',
        async () => {
          throw new Error('Failed to fetch dynamically imported module: /assets/ReportsView-oldhash.js');
        },
        { retryDelayMs: 5 }
      );

      await expect(brokenHandle.preload()).rejects.toBeInstanceOf(ChunkLoadFailureError);
      try {
        await brokenHandle.preload();
      } catch (err) {
        expect(err).toBeInstanceOf(ChunkLoadFailureError);
        expect((err as ChunkLoadFailureError).isVersionSkewLikely).toBe(true);
      }
    });

    it('登入後僅對具備 canPOSSale 權限且無需強制改密碼之帳號預載 POS 模組，確保離線營運前快取就緒', async () => {
      const noPosUser: UserAccount = {
        id: 'u-auditor',
        username: 'auditor01',
        name: '財務稽核員',
        title: '財務稽核員',
        role: 'staff',
        storeId: 'HQ',
        storeName: '總店',
        avatarColor: '#3B82F6',
        phone: '04-22550000',
        email: 'auditor01@example.com',
        lastLogin: '2026-12-21 09:00:00',
        isActive: true,
        permissions: {
          canConfigureBackend: false,
          canCreatePO: false,
          canReceivePO: false,
          canDispatchTransfer: false,
          canReceiveTransfer: false,
          canPOSSale: false,
          canStocktake: false,
          canManageAccounts: false,
          canViewReports: true,
          canDeleteRecords: false
        }
      };

      const posCashier: UserAccount = {
        ...noPosUser,
        id: 'u-cashier-a',
        username: 'cashier_a',
        name: '朝富櫃台A',
        storeId: 'BRANCH_A',
        storeName: '台中朝富店',
        permissions: {
          ...noPosUser.permissions,
          canPOSSale: true
        }
      };

      const mustChangePwUser: UserAccount = {
        ...posCashier,
        id: 'u-temp-pw',
        mustChangePassword: true
      };

      expect(shouldPreloadPosForUser(noPosUser)).toBe(false);
      expect(shouldPreloadPosForUser(mustChangePwUser)).toBe(false);
      expect(shouldPreloadPosForUser(posCashier)).toBe(true);

      const DummyPos = () => null;
      const DummyPrint = () => null;
      const posLazy = createRetryableLazyComponent('sales_orders_pos', async () => ({ default: DummyPos }), { retryDelayMs: 1 });
      const printLazy = createRetryableLazyComponent('invoice_print_modal', async () => ({ default: DummyPrint }), { retryDelayMs: 1 });

      const skipped = await preloadPosChunksForUser(noPosUser, [posLazy.preload, printLazy.preload]);
      expect(skipped.preloaded).toBe(false);
      expect(getChunkPreloadDiagnostics().isPosOfflineReady).toBe(false);

      const preloaded = await preloadPosChunksForUser(posCashier, [posLazy.preload, printLazy.preload]);
      expect(preloaded.preloaded).toBe(true);
      expect(getChunkPreloadDiagnostics().isPosOfflineReady).toBe(true);
      expect(getChunkPreloadDiagnostics().posPreloadedForUser).toBe('u-cashier-a');
    });
  });

  describe('Batch 2: 登入請求合併、切店/登出過期請求攔截、部分失敗寫入保護與版本差異同步', () => {
    afterEach(() => {
      api.setCriticalModuleLoadGuard({
        permissionsLoaded: true,
        inventoryLoaded: true,
        missingModules: []
      });
      api.resetCloudVersionDiffBaselineForTest(null);
    });

    it('LoginView.onSuccess 與 watchAuth 同時觸發載入時以 (session, store, version) 合併為單一請求，且第一階段優先提交 POS 核心模組', async () => {
      const coordinator = createSessionLoadCoordinator();
      const callCounts: Record<string, number> = {};
      const stageOrder: string[] = [];

      const makeLoaders = (delayMs = 15): AppModuleLoaders => ({
        sessionUser: async () => {
          callCounts.sessionUser = (callCounts.sessionUser || 0) + 1;
          await new Promise(r => setTimeout(r, delayMs));
          return { id: 'u-cf-01', username: 'chaofu01', role: 'branch_a_manager', storeId: 'BRANCH_A' } as any;
        },
        stores: async () => {
          callCounts.stores = (callCounts.stores || 0) + 1;
          return [{ id: 'BRANCH_A', name: '台中朝富店' }] as any;
        },
        products: async () => {
          callCounts.products = (callCounts.products || 0) + 1;
          return [{ id: 'scratch-200-6875', gameNo: '5172', name: '猜拳高手' }] as any;
        },
        sales: async () => {
          callCounts.sales = (callCounts.sales || 0) + 1;
          return [buildNormalChaofuSale('s-coalesce-1', 200)];
        },
        purchaseOrders: async () => {
          callCounts.purchaseOrders = (callCounts.purchaseOrders || 0) + 1;
          await new Promise(r => setTimeout(r, delayMs));
          return [];
        },
        transfers: async () => {
          callCounts.transfers = (callCounts.transfers || 0) + 1;
          return [];
        },
        inventoryTransactions: async () => {
          callCounts.inventoryTransactions = (callCounts.inventoryTransactions || 0) + 1;
          return [];
        },
        userAccounts: async () => {
          callCounts.userAccounts = (callCounts.userAccounts || 0) + 1;
          return [];
        }
      });

      const loaders = makeLoaders();
      const committedSnapshots: AppModulePayloads[] = [];
      const onCommit = (partial: AppModulePayloads, stage: 'critical_pos' | 'secondary_backoffice') => {
        stageOrder.push(stage);
        committedSnapshots.push(partial);
      };

      const [resFromLogin, resFromWatchAuth] = await Promise.all([
        coordinator.loadModules({
          sessionKey: 'u-cf-01',
          storeKey: 'BRANCH_A',
          dataVersion: 1,
          loaders,
          onCommitStage: onCommit
        }),
        coordinator.loadModules({
          sessionKey: 'u-cf-01',
          storeKey: 'BRANCH_A',
          dataVersion: 1,
          loaders,
          onCommitStage: onCommit
        })
      ]);

      expect(resFromLogin.coalesced || resFromWatchAuth.coalesced).toBe(true);
      expect(callCounts.products).toBe(1);
      expect(callCounts.sales).toBe(1);
      expect(callCounts.purchaseOrders).toBe(1);
      expect(stageOrder).toEqual(['critical_pos', 'secondary_backoffice']);
      expect(committedSnapshots[0].products?.length).toBe(1);
    });

    it('切店或登出時推進工作階段 epoch，進行中的舊請求在提交狀態前被攔截且絕不覆蓋新畫面', async () => {
      const coordinator = createSessionLoadCoordinator();
      let resolveSlowBranchAProducts!: (val: any) => void;
      const slowBranchAPromise = new Promise<any>(resolve => {
        resolveSlowBranchAProducts = resolve;
      });

      let activeScreenProducts: any[] = [{ id: 'branch-b-current', name: '溪南店現有商品' }];

      const staleLoadTask = coordinator.loadModules({
        sessionKey: 'u-admin',
        storeKey: 'BRANCH_A',
        dataVersion: 1,
        modules: ['products'],
        loaders: {
          sessionUser: async () => null,
          stores: async () => [],
          products: () => slowBranchAPromise,
          sales: async () => [],
          purchaseOrders: async () => [],
          transfers: async () => [],
          inventoryTransactions: async () => [],
          userAccounts: async () => []
        },
        onCommitStage: partial => {
          if (partial.products) {
            activeScreenProducts = partial.products;
          }
        }
      });

      // 使用者立即切店至 BRANCH_B（或登出）
      coordinator.advanceContext('u-admin', 'BRANCH_B');

      // 舊請求延遲回傳 BRANCH_A 資料
      resolveSlowBranchAProducts([{ id: 'stale-branch-a', name: '過期朝富店資料' }]);
      const staleOutcome = await staleLoadTask;

      expect(staleOutcome.abortedAsStale).toBe(true);
      expect(activeScreenProducts[0].id).toBe('branch-b-current');
    });

    it('部分模組載入失敗時保留最後有效資料、回報缺少模組，且權限或庫存缺失時強制停用結帳與庫存寫入直至重試成功', async () => {
      const coordinator = createSessionLoadCoordinator();
      let lastValidProducts = [{ id: 'prod-last-valid', name: '最後有效庫存商品' }];
      let shouldFailProducts = true;

      const loaders: AppModuleLoaders = {
        sessionUser: async () => ({ id: 'u-cf-01', username: 'chaofu01', role: 'admin', storeId: 'BRANCH_A' } as any),
        stores: async () => [{ id: 'BRANCH_A', name: '台中朝富店' }] as any,
        products: async () => {
          if (shouldFailProducts) {
            throw new Error('Products storage read timeout');
          }
          return [{ id: 'prod-recovered', name: '重試成功最新商品' }] as any;
        },
        sales: async () => [],
        purchaseOrders: async () => [],
        transfers: async () => [],
        inventoryTransactions: async () => [],
        userAccounts: async () => []
      };

      const partialFail = await coordinator.loadModules({
        sessionKey: 'u-cf-01',
        storeKey: 'BRANCH_A',
        dataVersion: 1,
        loaders,
        onCommitStage: partial => {
          if (partial.products !== undefined) {
            lastValidProducts = partial.products as any;
          }
        }
      });

      // 保留最後有效資料，並明示缺少 products 模組
      expect(lastValidProducts[0].id).toBe('prod-last-valid');
      expect(partialFail.missingModules).toContain('products');
      expect(partialFail.inventoryAvailable).toBe(false);
      expect(Boolean(partialFail.writeBlockedReason)).toBe(true);

      // 套用保護鎖：即使試圖直接呼叫結帳或拆本/調庫存，也必須以 CRITICAL_MODULE_UNAVAILABLE 阻擋
      api.setCriticalModuleLoadGuard({
        permissionsLoaded: partialFail.permissionsAvailable,
        inventoryLoaded: partialFail.inventoryAvailable,
        missingModules: partialFail.missingModules
      });
      api.confirmInventoryVerificationAfterCheck('測試主管');

      const blockedSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashierName: '朝富櫃台',
        paymentMethod: 'cash',
        items: []
      });
      expect(blockedSale.ok).toBe(false);
      expect(blockedSale.errorCode).toBe('CRITICAL_MODULE_UNAVAILABLE');

      const blockedOpenBook = await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: 'scratch-200-6875',
        booksToOpen: 1
      });
      expect(blockedOpenBook.ok).toBe(false);
      expect(blockedOpenBook.errorCode).toBe('CRITICAL_MODULE_UNAVAILABLE');

      // 點擊重試按鈕僅重抓缺失模組 (products)，成功後解除寫入保護鎖
      shouldFailProducts = false;
      const retried = await coordinator.loadModules({
        sessionKey: 'u-cf-01',
        storeKey: 'BRANCH_A',
        dataVersion: 2,
        modules: partialFail.missingModules,
        loaders,
        onCommitStage: partial => {
          if (partial.products !== undefined) {
            lastValidProducts = partial.products as any;
          }
        }
      });
      expect(retried.missingModules).toEqual([]);
      expect(retried.inventoryAvailable).toBe(true);
      expect(lastValidProducts[0].id).toBe('prod-recovered');

      api.setCriticalModuleLoadGuard({
        permissionsLoaded: retried.permissionsAvailable,
        inventoryLoaded: retried.inventoryAvailable,
        missingModules: retried.missingModules
      });
      expect(api.getCriticalModuleLoadGuard().inventoryLoaded).toBe(true);
    });

    it('getInventoryTransactions 純讀取零寫入，進貨台帳修復移至具版本紀錄之 runVersionedInboundLedgerMaintenance；45 秒回焦檢查採用版本差異查詢', async () => {
      memStorage.clear();
      memStorage.seedRaw('scratch_wms_products', [
        {
          id: 'scratch-200-6875',
          gameNo: '5172',
          name: '(200元)猜拳高手',
          denomination: 200,
          ticketsPerBook: 100,
          bookPrice: 20000,
          commissionRate: 10,
          status: 'active',
          issueDate: '2026-01-01',
          endDate: '2027-01-01',
          redeemDeadline: '2027-04-01',
          booksOnHand: 1,
          looseTicketsOnHand: 0,
          activeBookInventory: {
            BRANCH_A: [
              {
                bookSerial: '5172-099111',
                status: 'SEALED',
                scannedAt: '2026-12-01T10:00:00+08:00',
                remainingTickets: 100
              }
            ]
          }
        }
      ]);
      memStorage.seedRaw('scratch_wms_pos', []);
      memStorage.seedRaw('scratch_wms_inventory_tx', []);
      memStorage.setCalls = [];

      // 純讀取 getInventoryTransactions 不得隱式觸發 recoverMissingInboundRecords 寫入本機
      const txsBefore = await api.getInventoryTransactions();
      expect(txsBefore.length).toBe(0);
      expect(memStorage.setCalls.length).toBe(0);

      // 顯式執行具版本紀錄的維護流程
      const maint1 = await api.runVersionedInboundLedgerMaintenance({
        operator: '總店系統管理員',
        reason: '例行進貨台帳對齊檢查'
      });
      expect(maint1.ok).toBe(true);
      expect(maint1.version).toBe(1);
      const maintHistory = await api.getInboundLedgerMaintenanceHistory();
      expect(maintHistory.length).toBe(1);
      expect(maintHistory[0].version).toBe(1);

      // 驗證 45 秒回焦輕量版本差異查詢：版號未變時 0 次集合拉取；僅單一集合變更時只做 delta_sync
      let serverVersion = 10;
      let serverMeta: Record<string, { timestamp: number; version: number }> = {
        scratch_sales_v1: { timestamp: 1765000000000, version: 10 },
        scratch_products_v1: { timestamp: 1765000000000, version: 10 }
      };
      const fetchedCollectionPaths: string[] = [];

      globalThis.fetch = vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes('/api/sync/version')) {
          return new Response(
            JSON.stringify({
              ok: true,
              storageBackend: 'firestore_shared',
              version: serverVersion,
              lastUpdated: 1765000005000,
              meta: serverMeta
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        fetchedCollectionPaths.push(url);
        return new Response(
          JSON.stringify({
            ok: true,
            exists: true,
            storageBackend: 'firestore_shared',
            timestamp: 1765000005000,
            version: serverVersion,
            payload: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      // 初次尚無基準 -> full_resync_version_gap 建立基準
      const initDiff = await api.checkCloudVersionDiffAndSync();
      expect(initDiff.mode).toBe('full_resync_version_gap');
      expect(initDiff.ok).toBe(true);

      // 第二次 45s 回焦版號與時間戳未變 -> noop_up_to_date，0 次集合拉取
      fetchedCollectionPaths.length = 0;
      const noopDiff = await api.checkCloudVersionDiffAndSync();
      expect(noopDiff.mode).toBe('noop_up_to_date');
      expect(fetchedCollectionPaths.length).toBe(0);

      // 第三次僅 scratch_sales_v1 更新 -> delta_sync 只拉取 sales，不觸發 18 張表全量拉取
      serverVersion = 11;
      serverMeta = {
        ...serverMeta,
        scratch_sales_v1: { timestamp: 1765000099000, version: 11 }
      };
      fetchedCollectionPaths.length = 0;
      const deltaDiff = await api.checkCloudVersionDiffAndSync();
      expect(deltaDiff.mode).toBe('delta_sync');
      expect(deltaDiff.changedDocs).toEqual(['sales']);
      expect(deltaDiff.changedAppModules).toEqual(['sales']);
      expect(fetchedCollectionPaths.length).toBe(1);
    });
  });

  describe('Batch 3: 掃碼索引增量更新、索引未就緒安全阻擋、歷史銷售移轉 IndexedDB 與效能基準對帳', () => {
    const baseProduct: ScratchProduct = {
      id: 'scratch-200-6875',
      gameNo: '5172',
      name: '(200元)猜拳高手',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      commissionRate: 0.1,
      costPerBook: 18000,
      barcode: '4710005172001',
      barcodePrefix: '5172',
      qrFormat: 'TWL-5172',
      winRate: 70,
      topPrize: '200萬元',
      topPrizeCount: 5,
      status: 'active',
      publishDate: '2026-01-01',
      redemptionEndDate: '2028-03-31',
      currentStock: 600,
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 1, looseTickets: 500 },
      stockBranchB: { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: 2,
      primaryBin: 'A-01',
      updatedAt: '2026-12-01T10:00:00.000Z',
      activeBookInventory: {
        HQ: [],
        BRANCH_C: [],
        BRANCH_A: [
          {
            bookSerial: '5172-021891',
            startTicket: '5172-021891-001',
            endTicket: '5172-021891-100',
            ticketCount: 100,
            ticketBarcodes: [],
            status: 'OPENED_AT_COUNTER',
            scannedAt: '2026-12-01T10:00:00+08:00',
            scannedBy: 'admin',
            remainingTickets: 100
          }
        ],
        BRANCH_B: []
      }
    };

    const superAdminSession: UserAccount = {
      id: 'u-admin-hq',
      username: 'admin',
      name: '總店最高主管',
      title: '系統總管理員',
      role: 'admin',
      storeId: 'HQ',
      storeName: '總店',
      avatarColor: '#10B981',
      phone: '04-22558888',
      email: 'admin@example.com',
      lastLogin: '2026-12-21 08:00:00',
      isActive: true,
      permissions: {
        canConfigureBackend: true,
        canCreatePO: true,
        canReceivePO: true,
        canDispatchTransfer: true,
        canReceiveTransfer: true,
        canPOSSale: true,
        canStocktake: true,
        canManageAccounts: true,
        canViewReports: true,
        canDeleteRecords: true,
        canViewCostAndProfit: true
      }
    };

    beforeEach(() => {
      api.resetScanIndexForTest();
      api.confirmInventoryVerificationAfterCheck('測試主管');
      api.setCriticalModuleLoadGuard({
        permissionsLoaded: true,
        inventoryLoaded: true,
        missingModules: []
      });
      memStorage.seedRaw('scratch_wms_accounts', [superAdminSession]);
      memStorage.seedRaw('scratch_wms_current_user', superAdminSession);
      (globalThis as any).sessionStorage.setItem('scratch_wms_session_user_id', superAdminSession.id);
    });

    afterEach(() => {
      api.resetScanIndexForTest();
    });

    it('銷售成交、作廢沖正、再進貨解鎖與跨分頁差異更新均採 O(k) 版本化增量更新，僅冷啟動或版本缺漏才整批重建', async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ ok: true, committed: true, verifiedCommit: true, storageBackend: 'firestore_shared', version: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      memStorage.seedRaw('scratch_wms_products', [baseProduct]);
      memStorage.seedRaw('scratch_wms_sales', []);
      memStorage.seedRaw('scratch_wms_sold_tickets', []);
      memStorage.seedRaw('scratch_wms_inventory_tx', []);
      memStorage.seedRaw('scratch_wms_pos', []);
      memStorage.seedRaw('scratch_wms_transfers', []);

      // 1. 冷啟動首次掃碼：建立第 1 次完整快照 (fullSoldRebuildCount === 1)
      const firstCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-001', { storeId: 'BRANCH_A' });
      expect(firstCheck.isBlocked).toBe(false);
      expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);

      // 2. 銷售成交後第 1 次掃碼：O(k) 增量更新，fullSoldRebuildCount 維持 1（零全表重建！）
      const saleRes = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店員A',
        cashierName: '朝富店員A',
        paymentMethod: 'cash',
        items: [
          {
            productId: baseProduct.id,
            gameNo: baseProduct.gameNo,
            name: baseProduct.name,
            denomination: 200,
            barcode: '5172-021891-001',
            ticketSerial: '5172-021891-001',
            bookSerial: '5172-021891',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 200,
            totalAmount: 200
          }
        ]
      });
      expect(saleRes.ok).toBe(true);

      const postSaleSoldCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-001', { storeId: 'BRANCH_A' });
      expect(postSaleSoldCheck.isBlocked).toBe(true);
      expect(postSaleSoldCheck.isSold).toBe(true);
      expect(postSaleSoldCheck.errorCode).toBe('TICKET_ALREADY_SOLD');

      const postSaleNextTicketCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-002', { storeId: 'BRANCH_A' });
      expect(postSaleNextTicketCheck.isBlocked).toBe(false);
      expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);
      expect(api.getScanIndexDiagnostics().incrementalSoldUpdateCount).toBeGreaterThanOrEqual(1);

      // 3. 銷售沖正/作廢後掃碼：O(k) 增量解除票號鎖定，fullSoldRebuildCount 仍維持 1
      const voidRes = await api.voidSaleOrder({
        saleId: saleRes.sale!.id,
        reason: '刷錯張號立即沖正',
        operatorName: '總店最高主管'
      });
      expect(voidRes.ok).toBe(true);

      const postVoidCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-001', { storeId: 'BRANCH_A' });
      expect(postVoidCheck.isBlocked).toBe(false);
      expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);

      // 4. 跨分頁連續版號差異更新：O(k) 增量寫入新票號鎖定，fullSoldRebuildCount 仍維持 1
      const curVersion = api.getScanIndexDiagnostics().soldIndexVersion;
      const crossTabSale: ScratchSale = buildNormalChaofuSale('cross-tab-sale-009', 200);
      crossTabSale.ticketSerials = ['5172-021891-009'];
      crossTabSale.items = [
        {
          productId: baseProduct.id,
          gameNo: baseProduct.gameNo,
          name: baseProduct.name,
          denomination: 200,
          barcode: '5172-021891-009',
          ticketSerial: '5172-021891-009',
          bookSerial: '5172-021891',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200
        }
      ];
      const crossTabSoldRec: SoldTicketRecord = {
        serial: '5172-021891-009',
        rawBarcode: '5172-021891-009',
        gameNo: '5172',
        productName: baseProduct.name,
        denomination: 200,
        bookSerial: '5172-021891',
        ticketNo: '009',
        saleId: crossTabSale.id,
        saleNo: crossTabSale.saleNo,
        storeId: 'BRANCH_A',
        storeName: '台中朝富店',
        cashier: '跨分頁收銀台B',
        workstationId: 'WS-1025',
        soldAt: '2026-12-21 10:00:00',
        status: 'SOLD'
      };
      const nextSalesArr = [crossTabSale, ...JSON.parse(memStorage.getItem('scratch_wms_sales') || '[]')];
      const nextSoldArr = [crossTabSoldRec, ...JSON.parse(memStorage.getItem('scratch_wms_sold_tickets') || '[]')];
      memStorage.setItem('scratch_wms_sales', JSON.stringify(nextSalesArr));
      memStorage.setItem('scratch_wms_sold_tickets', JSON.stringify(nextSoldArr));

      const deltaApplied = api.applyCrossTabScanDelta({
        expectedBaseVersion: curVersion,
        incomingVersion: curVersion + 1,
        upsertedSales: [crossTabSale],
        upsertedSoldTickets: [crossTabSoldRec],
        salesRaw: memStorage.getItem('scratch_wms_sales'),
        soldRaw: memStorage.getItem('scratch_wms_sold_tickets')
      });
      expect(deltaApplied.mode).toBe('incremental_applied');
      expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);
      expect(api.checkBarcodeSoldStatusRealtime('5172-021891-009', { storeId: 'BRANCH_A' }).isBlocked).toBe(true);

      // 5. 版本缺漏時：排程整批原子切換重建 (rebuildScanIndexAtomicSwap)
      const gapRes = api.applyCrossTabScanDelta({
        expectedBaseVersion: 999999,
        upsertedSales: []
      });
      expect(gapRes.mode).toBe('version_gap_rebuild_scheduled');
      await api.rebuildScanIndexAtomicSwap();
      expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(2);
      expect(api.checkBarcodeSoldStatusRealtime('5172-021891-009', { storeId: 'BRANCH_A' }).isBlocked).toBe(true);
    });

    it('掃碼索引未就緒或損毀時強制 Fail-Closed (SCAN_INDEX_NOT_READY)，未知票號絕不視為可售', async () => {
      memStorage.seedRaw('scratch_wms_products', [baseProduct]);
      memStorage.seedRaw('scratch_wms_sales', []);
      memStorage.seedRaw('scratch_wms_sold_tickets', []);
      memStorage.seedRaw('scratch_wms_inventory_tx', []);

      // 模擬背景索引重建尚未就緒
      api.setScanIndexReadinessForTest('rebuilding', 'COLD_START_REBUILDING');

      const unknownSerialCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-088', { storeId: 'BRANCH_A' });
      expect(unknownSerialCheck.isBlocked).toBe(true);
      expect(unknownSerialCheck.isSold).toBe(false);
      expect(unknownSerialCheck.errorCode).toBe('SCAN_INDEX_NOT_READY');

      const blockedCheckout = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店員A',
        paymentMethod: 'cash',
        items: [
          {
            productId: baseProduct.id,
            gameNo: baseProduct.gameNo,
            name: baseProduct.name,
            denomination: 200,
            barcode: '5172-021891-088',
            ticketSerial: '5172-021891-088',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 200,
            totalAmount: 200
          }
        ]
      });
      expect(blockedCheckout.ok).toBe(false);
      expect(blockedCheckout.errorCode).toBe('SCAN_INDEX_NOT_READY');

      // 索引就緒後立即恢復正常可售判定
      api.setScanIndexReadinessForTest('ready');
      const readyCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-088', { storeId: 'BRANCH_A' });
      expect(readyCheck.isBlocked).toBe(false);

      // 模擬本機銷售資料損毀導致重建例外：同樣必須 Fail-Closed 回傳 SCAN_INDEX_NOT_READY
      api.resetScanIndexForTest();
      memStorage.setItem('scratch_wms_sales', '{corrupted-json');
      const corruptedCheck = api.checkBarcodeSoldStatusRealtime('5172-021891-099', { storeId: 'BRANCH_A' });
      expect(corruptedCheck.isBlocked).toBe(true);
      expect(corruptedCheck.errorCode).toBe('SCAN_INDEX_NOT_READY');
    });

    it('歷史銷售明細分批移轉至 IndexedDB：支援店別、營業日、票號索引查詢，移轉前後筆數與總金額零差額且可完整回復', async () => {
      const origIdb = (globalThis as any).indexedDB;
      (globalThis as any).indexedDB = createInMemoryW3cIndexedDb();
      try {
        const stores = ['HQ', 'BRANCH_A', 'BRANCH_B'] as const;
        const dates = ['2026-10-15T04:00:00.000Z', '2026-11-20T04:00:00.000Z', '2026-12-20T04:00:00.000Z'];
        const historicalSales: ScratchSale[] = [];
        let expectedGrandTotal = 0;
        let expectedBranchADec20Amount = 0;

        for (let i = 1; i <= 600; i++) {
          const storeId = stores[i % 3];
          const saleDate = dates[i % 3];
          const amount = (1 + (i % 4)) * 200;
          const serial = `5172-${String(100000 + Math.floor(i / 100)).slice(0, 6)}-${String((i % 100) + 1).padStart(3, '0')}`;
          const sale: ScratchSale = {
            ...buildNormalChaofuSale(`hist-${i}`, amount, saleDate),
            storeId,
            ticketSerials: [serial],
            items: [
              {
                productId: baseProduct.id,
                gameNo: '5172',
                name: baseProduct.name,
                denomination: 200,
                barcode: serial,
                ticketSerial: serial,
                saleType: 'single_ticket',
                qty: amount / 200,
                unitPrice: 200,
                totalAmount: amount
              }
            ]
          };
          historicalSales.push(sale);
          expectedGrandTotal += amount;
          if (storeId === 'BRANCH_A' && saleDate.startsWith('2026-12-20')) {
            expectedBranchADec20Amount += amount;
          }
        }

        memStorage.seedRaw('scratch_wms_sales', historicalSales);

        const migRes = await api.migrateHistoricalSalesToIdb({
          batchSize: 150,
          hotRetentionDays: 14,
          archiveColdFromLocalStorage: true
        });
        expect(migRes.ok).toBe(true);
        expect(migRes.manifest?.parityVerified).toBe(true);
        expect(migRes.manifest?.batchCount).toBe(4);
        expect(migRes.manifest?.beforeCount).toBe(600);
        expect(migRes.manifest?.afterCount).toBe(600);
        expect(migRes.manifest?.beforeTotalAmount).toBe(expectedGrandTotal);
        expect(migRes.manifest?.afterTotalAmount).toBe(expectedGrandTotal);
        expect(migRes.manifest?.reversibleBackupPresent).toBe(true);

        // localStorage 冷資料已歸檔縮減，僅保留近期熱資料
        const remainingHotInLs: ScratchSale[] = JSON.parse(memStorage.getItem('scratch_wms_sales') || '[]');
        expect(remainingHotInLs.length).toBeLessThan(600);
        expect(remainingHotInLs.length).toBe(200);

        // IndexedDB 支援依「店別 + 營業日」與「票號」精準查詢全量歷史明細
        const byStoreAndDate = await api.queryHistoricalSalesIdb({
          storeId: 'BRANCH_A',
          businessDate: '2026-12-20'
        });
        expect(byStoreAndDate.ok).toBe(true);
        expect(byStoreAndDate.totalAmount).toBe(expectedBranchADec20Amount);

        const targetTicket = historicalSales[37].ticketSerials![0];
        const byTicket = await api.queryHistoricalSalesIdb({
          ticketSerial: targetTicket
        });
        expect(byTicket.ok).toBe(true);
        expect(byTicket.items.some(s => s.id === historicalSales[37].id)).toBe(true);

        // 驗證可逆舊資料備份完整回復零流失
        const rollbackRes = await api.rollbackHistoricalSalesIdb();
        expect(rollbackRes.ok).toBe(true);
        expect(rollbackRes.restoredCount).toBe(600);
        expect(rollbackRes.restoredTotalAmount).toBe(expectedGrandTotal);
        const restoredInLs: ScratchSale[] = JSON.parse(memStorage.getItem('scratch_wms_sales') || '[]');
        expect(restoredInLs.length).toBe(600);
      } finally {
        if (origIdb === undefined) delete (globalThis as any).indexedDB;
        else (globalThis as any).indexedDB = origIdb;
      }
    });

    it('同機量化基準測試：1千 / 1萬 / 3萬筆銷售結帳後首次掃碼 P50/P95、連續掃碼 500 次零漏掃零重複、登入合併 30 次冷熱啟動', async () => {
      globalThis.fetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ ok: true, committed: true, verifiedCommit: true, storageBackend: 'firestore_shared', version: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any;

      const scaleBenchmarks: Record<string, any> = {};

      for (const scale of [1000, 10000, 30000]) {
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
          stockBranchA: { books: 10, looseTickets: 5000 }
        };
        memStorage.seedRaw('scratch_wms_products', [richStockProduct]);
        memStorage.seedRaw('scratch_wms_sales', seededSales);
        memStorage.seedRaw('scratch_wms_sold_tickets', seededSold);
        memStorage.seedRaw('scratch_wms_inventory_tx', []);
        memStorage.seedRaw('scratch_wms_pos', []);
        memStorage.seedRaw('scratch_wms_transfers', []);

        // 冷啟動首次全量建立索引計時
        const tCold0 = performance.now();
        api.checkBarcodeSoldStatusRealtime('5172-999999-001', { storeId: 'BRANCH_A' });
        const coldBuildMs = Number((performance.now() - tCold0).toFixed(4));
        const rebuildsBeforeLoop = api.getScanIndexDiagnostics().fullSoldRebuildCount;
        expect(rebuildsBeforeLoop).toBe(1);

        const postCheckoutFirstScanSamples: number[] = [];
        const warmCacheScanSamples: number[] = [];
        const warmGetSalesSamples: number[] = [];

        for (let run = 1; run <= 21; run++) {
          const newSerial = `5172-888888-${String(run).padStart(3, '0')}`;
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
          expect(saleOut.ok).toBe(true);

          // 量測「結帳後首次掃碼」（R6 原本會因 SALES 字串改變而全量重掃 3 萬筆，R7 為增量索引直接命中）
          const nextProbe = `5172-777777-${String(run).padStart(3, '0')}`;
          const tScan0 = performance.now();
          const checkRes = api.checkBarcodeSoldStatusRealtime(nextProbe, { storeId: 'BRANCH_A' });
          postCheckoutFirstScanSamples.push(performance.now() - tScan0);
          expect(checkRes.isBlocked).toBe(false);

          // 量測快取命中下重複檢查剛售出票號
          const tWarm0 = performance.now();
          const soldRes = api.checkBarcodeSoldStatusRealtime(newSerial, { storeId: 'BRANCH_A' });
          warmCacheScanSamples.push(performance.now() - tWarm0);
          expect(soldRes.isBlocked).toBe(true);

          // 量測增量索引命中時 api.getSales()
          const tGet0 = performance.now();
          const readSales = await api.getSales();
          warmGetSalesSamples.push(performance.now() - tGet0);
          expect(readSales.length).toBe(scale + run);
        }

        // 21 筆結帳期間，完整索引重建次數必須維持 1（零額外全表重建！）
        expect(api.getScanIndexDiagnostics().fullSoldRebuildCount).toBe(1);

        scaleBenchmarks[`sales_${scale}`] = {
          coldInitialIndexBuildMs: coldBuildMs,
          postCheckoutFirstScanMs: computePercentiles(postCheckoutFirstScanSamples),
          warmCacheHitScanMs: computePercentiles(warmCacheScanSamples),
          warmGetSalesMs: computePercentiles(warmGetSalesSamples),
          fullRebuildCountAfter21Sales: api.getScanIndexDiagnostics().fullSoldRebuildCount
        };
      }

      // 連續掃碼 500 次壓測：0 漏掃、0 重複入車、計算 P50 / P95
      const continuousScanSamples: number[] = [];
      const simulatedCart: any[] = [];
      let duplicateBlockedCount = 0;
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

        // 立即驗證同碼二次誤刷 100% 攔截不重複入車
        const dupCheck = api.checkBarcodeSoldStatusRealtime(barcode, {
          storeId: 'BRANCH_A',
          currentCartItems: simulatedCart,
          saleType: 'single_ticket'
        });
        if (dupCheck.isBlocked && dupCheck.errorCode === 'ALREADY_IN_CART') {
          duplicateBlockedCount += 1;
        }
      }
      expect(simulatedCart.length).toBe(500);
      expect(duplicateBlockedCount).toBe(500);

      // 登入請求合併協調器 30 次冷載入與 30 次併發合併載入 P50 / P95
      const coldCoordinatorSamples: number[] = [];
      const coalescedCoordinatorSamples: number[] = [];
      let coalescedHitCount = 0;
      for (let i = 1; i <= 30; i++) {
        const coord = createSessionLoadCoordinator();
        const loaders: AppModuleLoaders = {
          sessionUser: async () => superAdminSession,
          stores: async () => [{ id: 'BRANCH_A', name: '台中朝富店' }] as any,
          products: async () => [baseProduct],
          sales: async () => [],
          purchaseOrders: async () => [],
          transfers: async () => [],
          inventoryTransactions: async () => [],
          userAccounts: async () => [superAdminSession]
        };
        const t0 = performance.now();
        await coord.loadModules({
          sessionKey: `cold-u-${i}`,
          storeKey: 'BRANCH_A',
          dataVersion: i,
          loaders
        });
        coldCoordinatorSamples.push(performance.now() - t0);

        const t1 = performance.now();
        const [rA, rB] = await Promise.all([
          coord.loadModules({ sessionKey: `warm-u-${i}`, storeKey: 'BRANCH_A', dataVersion: i, loaders }),
          coord.loadModules({ sessionKey: `warm-u-${i}`, storeKey: 'BRANCH_A', dataVersion: i, loaders })
        ]);
        coalescedCoordinatorSamples.push(performance.now() - t1);
        if (rA.coalesced || rB.coalesced) coalescedHitCount += 1;
      }
      expect(coalescedHitCount).toBe(30);

      const continuous500Stats = computePercentiles(continuousScanSamples);
      const reportSummary = {
        scaleBenchmarks,
        continuous500ScansMs: continuous500Stats,
        coordinator30ColdMs: computePercentiles(coldCoordinatorSamples),
        coordinator30CoalescedMs: computePercentiles(coalescedCoordinatorSamples)
      };
      console.info('[R7_BENCHMARK_METRICS]', JSON.stringify(reportSummary));

      // 驗證 3 萬筆銷售下結帳後首次掃碼 P95 遠低於舊版全量重掃 (>30ms)，維持毫秒級即時回應
      expect(scaleBenchmarks.sales_30000.postCheckoutFirstScanMs.p95).toBeLessThan(15);
      expect(continuous500Stats.p95).toBeLessThan(10);
    }, 60000);

    it('隔離雙機搶售最後一張彩券、離線待傳佇列恢復與日結對帳：票號、營收、庫存及交班日結零差額', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r7-two-pos-race-'));
      const prevKService = process.env.K_SERVICE;
      delete process.env.K_SERVICE;
      try {
        const sharedBackend = createSharedCloudStore({
          dbFilePath: path.join(tmpDir, 'isolated-shared-cloud.json'),
          disableFirestore: true
        });

        const lastTicketProduct: ScratchProduct = {
          ...baseProduct,
          id: 'prod-last-ticket-500',
          gameNo: '611',
          name: '(500元)終極大獎',
          denomination: 500,
          ticketsPerBook: 50,
          bookPrice: 25000,
          commissionRate: 0.1,
          currentStock: 2,
          stockHQ: { books: 0, looseTickets: 0 },
          stockBranchC: { books: 0, looseTickets: 0 },
          stockBranchA: { books: 0, looseTickets: 2 },
          stockBranchB: { books: 0, looseTickets: 0 }
        };

        await sharedBackend.saveSingleDoc('products', [lastTicketProduct]);

        // 先售出第 1 張 (611-088001-049)，使 BRANCH_A 只剩最後 1 張 (611-088001-050)
        const firstSale: ScratchSale = {
          id: 'sale-pos1-first',
          saleNo: 'SAL-C1-RACE-001',
          storeId: 'BRANCH_A',
          saleDate: '2026-12-21T02:00:00.000Z',
          cashier: '朝富POS-1',
          paymentMethod: 'cash',
          status: 'completed',
          subtotalAmount: 500,
          discountAmount: 0,
          totalAmount: 500,
          totalCommissionProfit: 50,
          netCashAmount: 500,
          netReceivedAmount: 500,
          ticketSerials: ['611-088001-049'],
          items: [
            {
              productId: lastTicketProduct.id,
              gameNo: '611',
              name: lastTicketProduct.name,
              denomination: 500,
              barcode: '611-088001-049',
              ticketSerial: '611-088001-049',
              bookSerial: '611-088001',
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 500,
              totalAmount: 500
            }
          ]
        };

        await sharedBackend.executeAtomicMutation({
          opId: 'op-pos1-first',
          saleId: firstSale.id,
          storeId: 'BRANCH_A',
          stockDeltas: [{ productId: lastTicketProduct.id, stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 50 }],
          upserts: {
            scratch_sales_v1: [firstSale],
            scratch_sold_tickets_v1: [
              {
                serial: '611-088001-049',
                rawBarcode: '611-088001-049',
                gameNo: '611',
                productName: lastTicketProduct.name,
                denomination: 500,
                bookSerial: '611-088001',
                ticketNo: '049',
                saleId: firstSale.id,
                saleNo: firstSale.saleNo,
                storeId: 'BRANCH_A',
                storeName: '台中朝富店',
                cashier: '朝富POS-1',
                soldAt: '2026-12-21 10:00:00',
                status: 'SOLD'
              }
            ]
          }
        });

        // 兩台 POS 同時搶售最後 1 張 (611-088001-050)：伺服器最終原子檢查僅允許 1 台成交，另 1 台必須以 409 拒絕且庫存不得變負數
        const buildContenderMutation = (posLabel: string, opId: string, saleId: string) => ({
          opId,
          saleId,
          storeId: 'BRANCH_A' as const,
          stockDeltas: [{ productId: lastTicketProduct.id, stockKey: 'stockBranchA' as const, dBooks: 0, dLoose: -1, ticketsPerBook: 50 }],
          upserts: {
            scratch_sales_v1: [
              {
                ...firstSale,
                id: saleId,
                saleNo: `SAL-${posLabel}`,
                cashier: posLabel,
                ticketSerials: ['611-088001-050'],
                items: [{ ...firstSale.items[0], barcode: '611-088001-050', ticketSerial: '611-088001-050' }]
              }
            ],
            scratch_sold_tickets_v1: [
              {
                serial: '611-088001-050',
                rawBarcode: '611-088001-050',
                gameNo: '611',
                productName: lastTicketProduct.name,
                denomination: 500,
                bookSerial: '611-088001',
                ticketNo: '050',
                saleId,
                saleNo: `SAL-${posLabel}`,
                storeId: 'BRANCH_A',
                storeName: '台中朝富店',
                cashier: posLabel,
                soldAt: '2026-12-21 10:01:00',
                status: 'SOLD'
              }
            ]
          }
        });

        const raceOutcomes = await Promise.allSettled([
          sharedBackend.executeAtomicMutation(buildContenderMutation('POS-1', 'op-race-pos1', 'sale-race-pos1')),
          sharedBackend.executeAtomicMutation(buildContenderMutation('POS-2', 'op-race-pos2', 'sale-race-pos2'))
        ]);

        const winners = raceOutcomes.filter(r => r.status === 'fulfilled');
        const losers = raceOutcomes.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
        expect(winners.length).toBe(1);
        expect(losers.length).toBe(1);
        expect(isStoreDomainError(losers[0].reason)).toBe(true);
        expect(losers[0].reason.statusCode).toBe(409);

        // 離線佇列恢復測試：另一款彩券 (baseProduct 200元) 於斷網時排入佇列，恢復網路後透過 sharedBackend 補送且重複重送不重複扣庫
        await sharedBackend.saveSingleDoc('products', [
          ...(await sharedBackend.getSingleDoc('products')).payload,
          { ...baseProduct, stockBranchA: { books: 0, looseTickets: 10 }, currentStock: 10 }
        ]);

        let networkOnline = false;
        globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
          const url = String(input);
          if (!networkOnline) {
            throw new TypeError('Failed to fetch: offline');
          }
          if (url.includes('/api/sync/atomic-transaction') && init?.method === 'POST') {
            const body = JSON.parse(String(init.body || '{}'));
            const res = await sharedBackend.executeAtomicMutation({
              opId: body.opId,
              saleId: body.saleId,
              storeId: body.storeId,
              stockDeltas: body.stockDeltas,
              upserts: body.upserts
            });
            return new Response(JSON.stringify({ ok: true, committed: true, verifiedCommit: true, ...res }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as any;

        const offlineSale: ScratchSale = {
          ...buildNormalChaofuSale('sale-offline-recover-1', 200, '2026-12-21T03:00:00.000Z'),
          ticketSerials: ['5172-021891-077']
        };
        const queuedOffline = await executeAtomicCloudMutation({
          opId: 'op-offline-recover-1',
          saleId: offlineSale.id,
          storeId: 'BRANCH_A',
          stockDeltas: [{ productId: baseProduct.id, stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }],
          upserts: {
            scratch_sales_v1: [offlineSale],
            scratch_sold_tickets_v1: [
              {
                serial: '5172-021891-077',
                rawBarcode: '5172-021891-077',
                gameNo: '5172',
                productName: baseProduct.name,
                denomination: 200,
                bookSerial: '5172-021891',
                ticketNo: '077',
                saleId: offlineSale.id,
                saleNo: offlineSale.saleNo,
                storeId: 'BRANCH_A',
                storeName: '台中朝富店',
                cashier: '朝富店員A',
                soldAt: '2026-12-21 11:00:00',
                status: 'SOLD'
              }
            ]
          }
        });
        expect(queuedOffline.outcome).toBe('queued_offline');

        networkOnline = true;
        const replayFirst = await reconcilePendingAtomicOps({ onlyDue: false });
        expect(replayFirst.confirmedIds).toContain(queuedOffline.opId);
        const replayDuplicate = await reconcilePendingAtomicOps({ onlyDue: false });
        expect(replayDuplicate.confirmedIds).toEqual([]);

        // 對帳驗證：核對權威後端最終庫存、售出票號數、成交單據總營收與日結交班零差額
        const finalProductsDoc = await sharedBackend.getSingleDoc('products');
        const finalSalesDoc = await sharedBackend.getSingleDoc('sales');
        const finalSoldDoc = await sharedBackend.getSingleDoc('sold_tickets');

        const finalLastProd = (finalProductsDoc.payload as ScratchProduct[]).find(p => p.id === lastTicketProduct.id)!;
        const finalBaseProd = (finalProductsDoc.payload as ScratchProduct[]).find(p => p.id === baseProduct.id)!;
        expect(finalLastProd.stockBranchA.looseTickets).toBe(0);
        expect(finalBaseProd.stockBranchA.looseTickets).toBe(9);

        const committedSales = finalSalesDoc.payload as ScratchSale[];
        const committedSold = finalSoldDoc.payload as SoldTicketRecord[];
        expect(committedSales.length).toBe(3); // 500 + 500 + 200 = 1,200
        expect(committedSold.length).toBe(3);

        // 同步回本機執行日結預覽與正式交班日結對帳
        memStorage.seedRaw('scratch_wms_products', finalProductsDoc.payload);
        memStorage.seedRaw('scratch_wms_sales', committedSales);
        memStorage.seedRaw('scratch_wms_sold_tickets', committedSold);
        memStorage.seedRaw('scratch_wms_inventory_tx', []);
        memStorage.seedRaw('scratch_wms_redeemed_tickets', {});

        const shiftPreview = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-21', 5000);
        expect(shiftPreview.cashSalesTotal).toBe(1200);
        expect(shiftPreview.digitalSalesTotal).toBe(0);
        expect(shiftPreview.expectedDrawerCash).toBe(6200); // 零用金 5,000 + 現金營收 1,200

        const handoverRes = await api.createShiftHandoverReport({
          storeId: 'BRANCH_A',
          shiftDate: '2026-12-21',
          cashierName: '朝富店員A',
          openingCash: 5000,
          actualCountedCash: 6200
        });
        expect(handoverRes.ok).toBe(true);
        expect(handoverRes.report?.cashSalesTotal).toBe(1200);
        expect(handoverRes.report?.expectedDrawerCash).toBe(6200);
        expect(handoverRes.report?.cashVariance).toBe(0);
      } finally {
        if (prevKService === undefined) delete process.env.K_SERVICE;
        else process.env.K_SERVICE = prevKService;
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

