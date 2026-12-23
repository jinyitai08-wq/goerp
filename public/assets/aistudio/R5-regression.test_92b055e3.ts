import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createSharedCloudStore, isStoreDomainError, type FirestoreAdapter } from '../server/sharedCloudStore';
import { storeIdToStockKey } from '../utils/saleStockConsistency';
import { computeDeterministicChecksumHex, stableStringifyForBackup } from '../utils/systemBackup';

// ============================================================================
// 隔離記憶體型 Firestore 交易模擬器（支援完整樂觀鎖版本衝突重試 + increment 原子運算）
// 嚴格與正式環境 Firestore 完全隔離，零正式資料讀寫
// ============================================================================
interface InMemoryFsDoc {
  data: any;
  version: number;
}

const isPlainObj = (v: any): v is Record<string, any> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isInc = (v: any): v is { __op: 'fs_inc'; delta: number } =>
  isPlainObj(v) && v.__op === 'fs_inc' && typeof v.delta === 'number';

function cloneFast<T>(val: T): T {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {}
  }
  return JSON.parse(JSON.stringify(val));
}

function materializeFsValue(input: any): any {
  if (isInc(input)) return input.delta;
  if (Array.isArray(input)) return input;
  if (!isPlainObj(input)) return input;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = materializeFsValue(v);
  }
  return out;
}

function mergeFsWithInc(existing: any, patch: any): any {
  const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (isInc(v)) {
      const prev = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
      out[k] = prev + v.delta;
    } else if (isPlainObj(v) && isPlainObj(out[k])) {
      out[k] = mergeFsWithInc(out[k], v);
    } else {
      out[k] = materializeFsValue(v);
    }
  }
  return out;
}

function createIsolatedInMemoryFirestoreAdapter(options?: { maxTxAttempts?: number }): {
  adapter: FirestoreAdapter;
  rawDocs: Map<string, InMemoryFsDoc>;
  stats: { txCommits: number; txRetries: number };
} {
  const rawDocs = new Map<string, InMemoryFsDoc>();
  const stats = { txCommits: 0, txRetries: 0 };
  const maxAttempts = options?.maxTxAttempts ?? 80;

  const readSnap = (docPath: string) => {
    const rec = rawDocs.get(docPath);
    return {
      id: docPath.split('/').pop() || '',
      exists: () => Boolean(rec),
      data: () => (rec && isPlainObj(rec.data) ? { ...rec.data } : rec?.data),
      metadata: { fromCache: false, hasPendingWrites: false }
    };
  };

  const writeSnap = (docPath: string, payload: any, merge: boolean) => {
    const rec = rawDocs.get(docPath);
    const nextData = merge && rec ? mergeFsWithInc(rec.data, payload) : materializeFsValue(payload);
    rawDocs.set(docPath, { data: nextData, version: (rec?.version || 0) + 1 });
  };

  const adapter: FirestoreAdapter = {
    db: { __isolatedAcceptanceDb: true } as any,
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'fs_inc', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => readSnap(ref.path)) as any,
    getDocFromServer: (async (ref: any) => readSnap(ref.path)) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => {
      writeSnap(ref.path, data, Boolean(opt?.merge));
    }) as any,
    writeBatch: (() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => {
          ops.push(() => writeSnap(ref.path, data, Boolean(opt?.merge)));
        },
        delete: (ref: any) => {
          ops.push(() => rawDocs.delete(ref.path));
        },
        commit: async () => {
          ops.forEach(fn => fn());
        }
      };
    }) as any,
    runTransaction: (async (_db: any, updateFn: (tx: any) => Promise<any>) => {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const readVersions = new Map<string, number>();
        const staged: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => {
            // Yield microtask so concurrent Promise.all transactions interleave realistically
            await Promise.resolve();
            readVersions.set(ref.path, rawDocs.get(ref.path)?.version || 0);
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            staged.push(() => writeSnap(ref.path, data, Boolean(opt?.merge)));
            return tx;
          },
          delete: (ref: any) => {
            staged.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };
        const result = await updateFn(tx);
        let conflicted = false;
        for (const [p, v] of readVersions.entries()) {
          if ((rawDocs.get(p)?.version || 0) !== v) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) {
          stats.txRetries++;
          // Stagger retry microtasks slightly so concurrent transactions don't re-collide in deterministic lockstep
          const yieldTicks = (attempt % 5) + 1;
          for (let y = 0; y < yieldTicks; y++) {
            await Promise.resolve();
          }
          continue;
        }
        staged.forEach(fn => fn());
        stats.txCommits++;
        return result;
      }
      throw new Error(`Exceeded max optimistic transaction retries (${maxAttempts})`);
    }) as any
  };

  return { adapter, rawDocs, stats };
}

const acceptanceMetricsLog: Record<string, any> = {};
const tempDirsToCleanup: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acc-20261218-${prefix}-`));
  tempDirsToCleanup.push(dir);
  return dir;
}

function installIsolatedLocalStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const storageMock: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
  vi.stubGlobal('localStorage', storageMock);
  return map;
}

async function loadFreshCloudSync() {
  vi.resetModules();
  const mod = await import('../services/cloudSync');
  mod.setForceBackendApiForTest(true);
  return mod;
}

afterAll(() => {
  for (const dir of tempDirsToCleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  console.log('[ACCEPTANCE_20261218_METRICS]', JSON.stringify(acceptanceMetricsLog));
});

describe('R5 補充回歸測試', () => {
  let storageMap: Map<string, string>;

  beforeEach(() => {
    storageMap = installIsolatedLocalStorage();
    vi.stubGlobal('indexedDB', undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

it('跨店同號應保留兩筆副本任務', async()=>{
 const s=await loadFreshCloudSync()
 for(const storeId of ['BRANCH_A','BRANCH_B'])await s.recordFailedReplicaIdsDurable(['S-101'],{defaultCollectionKey:'sales',storeId})
 console.log('RESULT tasks',s.getFailedReplicaSyncTasks().map(t=>t.storeId))
expect(s.getFailedReplicaSyncTasks()).toHaveLength(2)
})
  it('銷售資料損壞時不可清除現有銷售', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    const baselineProducts = [
      {
        id: 'prod-gold-500',
        gameNo: '531',
        name: '黃金滿屋',
        denomination: 500,
        ticketsPerBook: 100,
        bookPrice: 50000,
        costPerBook: 45000,
        commissionRate: 0.1,
        barcode: '531',
        stockHQ: { books: 5, looseTickets: 20 },
        stockBranchA: { books: 2, looseTickets: 15 },
        stockBranchB: { books: 1, looseTickets: 0 },
        stockBranchC: { books: 3, looseTickets: 40 },
        currentStock: 1175
      }
    ];
    const baselineSales = [
      {
        id: 'SAL-BASE-01',
        saleNo: 'POS-A-01',
        storeId: 'BRANCH_A',
        saleDate: '2026-12-18T10:00:00+08:00',
        paymentMethod: 'cash',
        totalAmount: 1500,
        items: [{ productId: 'prod-gold-500', qty: 3, unitPrice: 500, subtotal: 1500 }]
      }
    ];

    storageMap.set(STORAGE_KEYS.PRODUCTS, JSON.stringify(baselineProducts));
storageMap.set(STORAGE_KEYS.SALES,'broken')
    const snap = await api.createAutomatedDrSnapshot('獨立驗收基準快照');
    expect(snap.checksum).toMatch(/^dr-sha256:[0-9a-f]{64}$/);

    // 先將現況改為另一組「受保護現有資料」，確認任何失敗還原皆不得覆蓋或污染現有資料
    const liveProtectedProducts = [
      {
        ...baselineProducts[0],
        name: '現有營運中商品（不可被損壞備份覆蓋）',
        stockBranchA: { books: 9, looseTickets: 99 }
      }
    ];
    const liveProtectedSales = [
      {
        ...baselineSales[0],
        id: 'SAL-LIVE-PROTECTED',
        totalAmount: 9500
      }
    ];
    storageMap.set(STORAGE_KEYS.PRODUCTS, JSON.stringify(liveProtectedProducts));
    storageMap.set(STORAGE_KEYS.SALES, JSON.stringify(liveProtectedSales));

const a=await api.restoreFromDrSnapshot(snap.snapshotId)
console.log('RESULT missing',a.ok,storageMap.has(STORAGE_KEYS.SALES))
expect(storageMap.has(STORAGE_KEYS.SALES)).toBe(true)
})
  it('持續寫入失敗後應保留還原前商品', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    const baselineProducts = [
      {
        id: 'prod-gold-500',
        gameNo: '531',
        name: '黃金滿屋',
        denomination: 500,
        ticketsPerBook: 100,
        bookPrice: 50000,
        costPerBook: 45000,
        commissionRate: 0.1,
        barcode: '531',
        stockHQ: { books: 5, looseTickets: 20 },
        stockBranchA: { books: 2, looseTickets: 15 },
        stockBranchB: { books: 1, looseTickets: 0 },
        stockBranchC: { books: 3, looseTickets: 40 },
        currentStock: 1175
      }
    ];
    const baselineSales = [
      {
        id: 'SAL-BASE-01',
        saleNo: 'POS-A-01',
        storeId: 'BRANCH_A',
        saleDate: '2026-12-18T10:00:00+08:00',
        paymentMethod: 'cash',
        totalAmount: 1500,
        items: [{ productId: 'prod-gold-500', qty: 3, unitPrice: 500, subtotal: 1500 }]
      }
    ];

    storageMap.set(STORAGE_KEYS.PRODUCTS, JSON.stringify(baselineProducts));
    storageMap.set(STORAGE_KEYS.SALES, JSON.stringify(baselineSales));

    const snap = await api.createAutomatedDrSnapshot('獨立驗收基準快照');
    expect(snap.checksum).toMatch(/^dr-sha256:[0-9a-f]{64}$/);

    // 先將現況改為另一組「受保護現有資料」，確認任何失敗還原皆不得覆蓋或污染現有資料
    const liveProtectedProducts = [
      {
        ...baselineProducts[0],
        name: '現有營運中商品（不可被損壞備份覆蓋）',
        stockBranchA: { books: 9, looseTickets: 99 }
      }
    ];
    const liveProtectedSales = [
      {
        ...baselineSales[0],
        id: 'SAL-LIVE-PROTECTED',
        totalAmount: 9500
      }
    ];
    storageMap.set(STORAGE_KEYS.PRODUCTS, JSON.stringify(liveProtectedProducts));
    storageMap.set(STORAGE_KEYS.SALES, JSON.stringify(liveProtectedSales));

const origSetItem = globalThis.localStorage.setItem;
    let writeStep = 0;
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      writeStep++;
      if (writeStep >= 2) {
        throw new Error('QuotaExceededError: simulated mid-restore failure');
      }
      return origSetItem.call(globalThis.localStorage, k, v);
    });

const a=await api.restoreFromDrSnapshot(snap.snapshotId)
console.log('RESULT rollback',a.errorCode,JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].name,JSON.parse(storageMap.get(STORAGE_KEYS.SALES)!)[0].totalAmount)
expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].name).toBe(liveProtectedProducts[0].name)
})
})
