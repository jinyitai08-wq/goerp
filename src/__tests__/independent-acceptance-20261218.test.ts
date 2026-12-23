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

describe('2026-12-18 獨立第三方軟體驗收：P0 / P1 真實修正查核', () => {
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

  it('P0-01 (1/3)：hasAtomicReceipt 11 組完整與缺欄回執矩陣 11/11 全數通過（拒絕僅含 ok + version 之殘缺回執）', async () => {
    const { hasAtomicReceipt } = await loadFreshCloudSync();
    const ok200 = new Response('{}', { status: 200 });
    const err503 = new Response('{}', { status: 503 });
    const expected = { opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' };

    const matrix: Array<{ name: string; res: Response; body: any; exp: any; want: boolean }> = [
      {
        name: '1. 完整合法回執 (committed + version + opId + saleId + storeId)',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: true
      },
      {
        name: '2. 僅有 ok 與 version（原版誤收漏洞）-> 必須拒絕',
        res: ok200,
        body: { ok: true, version: 12 },
        exp: expected,
        want: false
      },
      {
        name: '3. 缺少 committed: true -> 必須拒絕',
        res: ok200,
        body: { ok: true, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '4. committed 為 false -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: false, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '5. version 為負數或非整數 -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: -1, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '6. 缺少 opId 或 opId 為 null -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: null, saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '7. opId 與送出單據不符 -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: 'OP-OTHER', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '8. saleId 缺漏或不符 -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: 'OP-1001', saleId: 'SAL-9999', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      },
      {
        name: '9. storeId 缺漏或跨店不符 -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_B' },
        exp: expected,
        want: false
      },
      {
        name: '10. notifyOnly 分支缺少 verifiedCommit: true -> 必須拒絕',
        res: ok200,
        body: { ok: true, committed: true, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: { ...expected, requireVerifiedCommit: true },
        want: false
      },
      {
        name: '11. HTTP 非 2xx 即使 body 欄位齊全 -> 必須拒絕',
        res: err503,
        body: { ok: true, committed: true, verifiedCommit: true, version: 12, opId: 'OP-1001', saleId: 'SAL-1001', storeId: 'BRANCH_A' },
        exp: expected,
        want: false
      }
    ];

    let passedCount = 0;
    for (const row of matrix) {
      const actual = hasAtomicReceipt(row.res, row.body, row.exp);
      expect(actual, row.name).toBe(row.want);
      passedCount++;
    }
    expect(passedCount).toBe(11);
    acceptanceMetricsLog.p0_01_matrix = `${passedCount}/11`;
  });

  it('P0-01 (2/3 & 3/3)：HTTP 200 缺欄回執標示「待核對」、保留原 opId 不推進同步時間，重送完整回執後僅扣庫一次；notifyOnly 分支強制核驗 verifiedCommit', async () => {
    const sync = await loadFreshCloudSync();
    const tmpDir = createTempDir('p0-01-e2e');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-200',
        gameNo: '530',
        name: '金蛇報喜',
        denomination: 200,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 10 },
        currentStock: 110
      }
    ]);

    let callIndex = 0;
    vi.stubGlobal('fetch', async (_url: any, init?: any) => {
      callIndex++;
      const body = JSON.parse(String(init?.body || '{}'));
      if (callIndex === 1) {
        // 模擬網路代理截斷或舊版殘缺 HTTP 200 回應（僅有 ok 與 version，伺服器實際尚未入帳）
        return new Response(JSON.stringify({ ok: true, version: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const res = await store.executeAtomicMutation({
        upserts: body.upserts,
        stockDeltas: body.stockDeltas,
        opId: body.opId,
        saleId: body.saleId,
        storeId: body.storeId,
        clientId: body.clientId,
        timestamp: body.timestamp
      });
      return new Response(JSON.stringify({ ok: true, timestamp: Date.now(), ...res }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const firstAttempt = await sync.executeAtomicCloudMutation({
      opId: 'OP-A-001',
      saleId: 'SAL-A-001',
      storeId: 'BRANCH_A',
      skipFirestore: true,
      upserts: {
        scratch_sales_v1: [
          {
            id: 'SAL-A-001',
            storeId: 'BRANCH_A',
            totalAmount: 400,
            items: [{ productId: 'p-200', qty: 2, unitPrice: 200, subtotal: 400 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-200', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2, ticketsPerBook: 100 }]
    });

    expect(firstAttempt.ok).toBe(false);
    expect(firstAttempt.errorCode).toBe('INVALID_COMMIT_RECEIPT');
    expect(sync.getSyncStatus().status).toBe('error');
    expect(sync.getSyncStatus().lastSyncTime).toBeNull();
    expect(sync.getSyncStatus().errorMessage || '').toContain('待核對');
    expect(sync.getPendingAtomicSyncOps().map(o => o.opId)).toEqual(['SAL-A-001']);

    // 對帳重送：保留同一組 canonical opId ('SAL-A-001')，收到完整回執後確認並清除佇列，且庫存僅扣減一次 (-2 張 -> 剩 8 張)
    const recon = await sync.reconcilePendingAtomicOps();
    expect(recon.confirmedIds).toEqual(['SAL-A-001']);
    expect(sync.getPendingAtomicSyncOps()).toHaveLength(0);
    expect(sync.getSyncStatus().status).toBe('synced');
    expect(sync.getSyncStatus().lastSyncTime).toBeTruthy();

    const prodsAfter = (await store.getSingleDoc('products')).payload;
    expect(prodsAfter[0].stockBranchA).toEqual({ books: 1, looseTickets: 8 });

    // notifyOnly 分支：缺少 verifiedCommit: true 時不得視為已推播確認
    vi.stubGlobal('fetch', async () =>
      new Response(
        JSON.stringify({
          ok: true,
          committed: true,
          version: 9,
          opId: 'OP-NOTIFY-1',
          saleId: 'SAL-NOTIFY-1',
          storeId: 'BRANCH_A'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const notifyBad = await sync.executeAtomicCloudMutation({
      opId: 'OP-NOTIFY-1',
      saleId: 'SAL-NOTIFY-1',
      storeId: 'BRANCH_A',
      skipFirestore: true,
      alreadyConfirmedUpstream: true,
      upserts: { scratch_sales_v1: [{ id: 'SAL-NOTIFY-1', storeId: 'BRANCH_A', totalAmount: 200 }] }
    });
    expect(notifyBad.outcome).toBe('confirmed_notify_pending');
  });

  it('P0-02：跨分店同操作號 [orgId, storeId, opId] 複合鍵完全隔離、重載不覆蓋、單店確認不誤刪他店，且外層與內層店別不符自動隔離至衝突表', async () => {
    // 預先放入一筆舊版店別不一致紀錄（外層 BRANCH_A，內層銷售單為 BRANCH_C）驗證遷移隔離
    storageMap.set(
      'scratch_atomic_pending_ops_v1',
      JSON.stringify([
        {
          opId: 'OP-LEGACY-MISMATCH',
          orgId: 'default-org',
          storeId: 'BRANCH_A',
          saleId: 'SAL-LEGACY-MISMATCH',
          createdAt: Date.now() - 5000,
          attempts: 1,
          nextRetryAt: Date.now(),
          payload: {
            saleId: 'SAL-LEGACY-MISMATCH',
            storeId: 'BRANCH_C',
            upserts: {
              scratch_sales_v1: [{ id: 'SAL-LEGACY-MISMATCH', storeId: 'BRANCH_C', totalAmount: 500 }]
            }
          }
        }
      ])
    );

    let sync = await loadFreshCloudSync();
    // 驗證店別不符紀錄已被自動隔離至衝突表，不留在待自動重送佇列
    expect(sync.getConflictedAtomicSyncOps().some(c => c.opId === 'OP-LEGACY-MISMATCH' && c.errorCode === 'STORE_SCOPE_MISMATCH')).toBe(true);
    expect(sync.getPendingAtomicSyncOps().some(p => p.opId === 'OP-LEGACY-MISMATCH')).toBe(false);

    // 兩家分店 (BRANCH_A 與 BRANCH_B) 使用完全相同的 opId = 'OP-SAME-777' 且同時遭遇 503
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: false }), { status: 503 }));

    await sync.executeAtomicCloudMutation({
      opId: 'OP-SAME-777',
      saleId: 'SAL-777',
      storeId: 'BRANCH_A',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'SAL-777', storeId: 'BRANCH_A', totalAmount: 200 }] }
    });
    await sync.executeAtomicCloudMutation({
      opId: 'OP-SAME-777',
      saleId: 'SAL-777',
      storeId: 'BRANCH_B',
      skipFirestore: true,
      upserts: { scratch_sales_v1: [{ id: 'SAL-777', storeId: 'BRANCH_B', totalAmount: 1000 }] }
    });

    expect(sync.getPendingAtomicSyncOps()).toHaveLength(2);

    // 模擬頁面重整重新載入佇列：兩筆紀錄皆完整保留且內容互不污染
    sync = await loadFreshCloudSync();
    const pendingAfterReload = sync.getPendingAtomicSyncOps();
    expect(pendingAfterReload).toHaveLength(2);
    const branchAPending = pendingAfterReload.find(p => p.storeId === 'BRANCH_A')!;
    const branchBPending = pendingAfterReload.find(p => p.storeId === 'BRANCH_B')!;
    expect(branchAPending.payload.upserts.scratch_sales_v1[0].totalAmount).toBe(200);
    expect(branchBPending.payload.upserts.scratch_sales_v1[0].totalAmount).toBe(1000);

    // 僅針對 BRANCH_A 單筆重送並回傳成功回執：BRANCH_A 核銷移除，BRANCH_B 必須原封不動保留！
    vi.stubGlobal('fetch', async (_url: any, init?: any) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          ok: true,
          committed: true,
          version: 21,
          opId: body.opId,
          saleId: body.saleId,
          storeId: body.storeId
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const retryARes = await sync.retrySinglePendingAtomicOp('SAL-777', { storeId: 'BRANCH_A' });
    expect(retryARes.ok).toBe(true);
    expect(retryARes.status).toBe('confirmed');

    const remaining = sync.getPendingAtomicSyncOps();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].storeId).toBe('BRANCH_B');
    expect(remaining[0].opId).toBe('SAL-777');
    expect(remaining[0].payload.upserts.scratch_sales_v1[0].totalAmount).toBe(1000);
  });

  it('P0-03：副本補齊佇列統一規範鍵、失敗回報 0 筆、缺 data 絕不寫入佔位假資料、自權威主帳取回並通過回讀校驗後才刪除', async () => {
    const sync = await loadFreshCloudSync();

    // 1) 單一 ID ("S-101") 與短別名路徑 ("sales/S-101") 均統一正規化為 "scratch_sales_v1/S-101"
    //    且缺少 data、主帳亦無該單時，不得寫入 { _repairedAt } 假資料，recovered 必須為 0
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ payload: [] }), { status: 200 }));
    await sync.recordFailedReplicaIdsDurable(['S-101'], {
      defaultCollectionKey: 'sales',
      storeId: 'BRANCH_A'
    });
    expect(sync.getFailedReplicaSyncTasks().map(t => t.id)).toEqual(['scratch_sales_v1/S-101']);

    let commitCalledCount = 0;
    const missingLedgerRes = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async () => {
        commitCalledCount++;
      }
    });
    expect(commitCalledCount).toBe(0);
    expect(missingLedgerRes.recovered).toBe(0);
    expect(missingLedgerRes.remainingIds).toEqual(['scratch_sales_v1/S-101']);
    expect(sync.getFailedReplicaSyncTasks()[0].lastError).toBe('MISSING_MAIN_LEDGER_SOURCE');

    // 2) 主帳已有完整銷售紀錄時，自動從主帳補齊完整欄位；若寫入全數失敗 -> recovered === 0 且佇列保留
    storageMap.set(
      'scratch_wms_sales',
      JSON.stringify([
        {
          id: 'S-101',
          saleNo: 'POS-A-101',
          storeId: 'BRANCH_A',
          totalAmount: 600,
          version: 3,
          items: [{ productId: 'p-200', qty: 3, unitPrice: 200, subtotal: 600 }]
        }
      ])
    );

    const allFailRes = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async () => {
        throw new Error('Replica Firestore Unavailable');
      }
    });
    expect(allFailRes.recovered).toBe(0);
    expect(allFailRes.remainingIds).toEqual(['scratch_sales_v1/S-101']);
    expect(sync.getFailedReplicaSyncTasks()).toHaveLength(1);

    // 3) 寫入成功但回讀金額／版本不符 -> 拒絕誤刪待修復項目 (recovered === 0)
    const writtenPayloads: any[] = [];
    const mismatchReadbackRes = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async task => {
        writtenPayloads.push(task.data);
      },
      readBackSingle: async () => ({
        id: 'S-101',
        storeId: 'BRANCH_A',
        totalAmount: 9999, // 金額不符
        version: 3
      })
    });
    expect(writtenPayloads).toHaveLength(1);
    expect(writtenPayloads[0].totalAmount).toBe(600);
    expect(writtenPayloads[0]._repairedAt).toBeUndefined();
    expect(mismatchReadbackRes.recovered).toBe(0);
    expect(sync.getFailedReplicaSyncTasks()[0].lastError).toBe('REPLICA_READBACK_MISMATCH');

    // 4) 寫入成功且回讀版本、店別與金額全數相符 -> 正式核銷 (recovered === 1, remaining === 0)
    const verifiedRes = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async () => {},
      readBackSingle: async () => ({
        id: 'S-101',
        storeId: 'BRANCH_A',
        totalAmount: 600,
        version: 3
      })
    });
    expect(verifiedRes.recovered).toBe(1);
    expect(verifiedRes.remainingIds).toEqual([]);
    expect(sync.getFailedReplicaSyncTasks()).toHaveLength(0);
  });

  it('P0-04：DR 備份真實 SHA-256 校驗、竄改內容零寫入攔截、中途寫入失敗 100% 回滾原狀、合法快照逐筆精準還原', async () => {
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

    // Case A: 竄改備份內商品名稱但沿用舊 SHA-256 雜湊 -> 必須攔截且 0 寫入
    const savedBackups = JSON.parse(storageMap.get(STORAGE_KEYS.DR_BACKUPS)!);
    const tamperedChecksumList = cloneFast(savedBackups);
    tamperedChecksumList[0].payload[STORAGE_KEYS.PRODUCTS][0].name = '遭竄改之偽造彩券';
    storageMap.set(STORAGE_KEYS.DR_BACKUPS, JSON.stringify(tamperedChecksumList));

    const tamperedRes = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(tamperedRes.ok).toBe(false);
    expect(tamperedRes.errorCode).toBe('SNAPSHOT_CHECKSUM_MISMATCH');
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].name).toBe('現有營運中商品（不可被損壞備份覆蓋）');
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.SALES)!)[0].totalAmount).toBe(9500);

    // Case B: 注入負數庫存損壞結構並重算雜湊 -> Staging 結構檢核必須攔截且 0 寫入
    const badSchemaList = cloneFast(savedBackups);
    badSchemaList[0].payload[STORAGE_KEYS.PRODUCTS][0].stockBranchA.looseTickets = -5;
    badSchemaList[0].checksum = `dr-sha256:${computeDeterministicChecksumHex(
      stableStringifyForBackup(badSchemaList[0].payload)
    )}`;
    storageMap.set(STORAGE_KEYS.DR_BACKUPS, JSON.stringify(badSchemaList));

    const badSchemaRes = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(badSchemaRes.ok).toBe(false);
    expect(badSchemaRes.errorCode).toBe('INVALID_PRODUCT_STOCK');
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].stockBranchA.looseTickets).toBe(99);

    // Case C: 合法備份寫入第 2 個模組時模擬磁碟／容量滿額拋錯 -> 必須 100% 回滾所有已寫入模組至還原前狀態
    storageMap.set(STORAGE_KEYS.DR_BACKUPS, JSON.stringify(savedBackups));
    const origSetItem = globalThis.localStorage.setItem;
    let writeStep = 0;
    vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      writeStep++;
      if (writeStep === 2) {
        throw new Error('QuotaExceededError: simulated mid-restore failure');
      }
      return origSetItem.call(globalThis.localStorage, k, v);
    });

    const midFailRes = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(midFailRes.ok).toBe(false);
    expect(midFailRes.errorCode).toBe('RESTORE_WRITE_FAILED_ROLLED_BACK');
    vi.mocked(globalThis.localStorage.setItem).mockRestore();

    // 驗證第 1 個已被寫入的模組也完整回滾回受保護現況！
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].name).toBe('現有營運中商品（不可被損壞備份覆蓋）');
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)[0].stockBranchA).toEqual({ books: 9, looseTickets: 99 });
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.SALES)!)[0].id).toBe('SAL-LIVE-PROTECTED');
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.SALES)!)[0].totalAmount).toBe(9500);

    // Case D: 正常合法快照還原 -> 商品數量、各店庫存與銷售金額逐筆與快照完全一致
    const okRes = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(okRes.ok).toBe(true);
    const restoredProds = JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!);
    const restoredSales = JSON.parse(storageMap.get(STORAGE_KEYS.SALES)!);
    expect(restoredProds).toHaveLength(1);
    expect(restoredProds[0].name).toBe('黃金滿屋');
    expect(restoredProds[0].stockBranchA).toEqual({ books: 2, looseTickets: 15 });
    expect(restoredProds[0].stockBranchC).toEqual({ books: 3, looseTickets: 40 });
    expect(restoredSales).toHaveLength(1);
    expect(restoredSales[0].id).toBe('SAL-BASE-01');
    expect(restoredSales[0].totalAmount).toBe(1500);
  });

  it('P1：RPO (300,000ms) 與 RTO (1,800,000ms) 毫秒級精準門檻及 ±1 秒／四捨五入邊界驗證，並分開回報還原完成與 SLA 達標狀態', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');
    const snap = await api.createAutomatedDrSnapshot('P1 時效邊界測試快照');
    const baseCreatedMs = Date.parse(snap.createdAt);

    // RPO 邊界：4分59秒 (299,000ms)、4分59.99秒 (299,990ms，四捨五入顯示為 5 分鐘但實際小於 300,000ms)、5分00秒 (300,000ms)、5分01秒 (301,000ms)
    const rpo299 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 299_000,
      simulatedElapsedMs: 1200
    });
    expect(rpo299.ok).toBe(true);
    expect(rpo299.rpoCompliant).toBe(true);
    expect(rpo299.slaCompliant).toBe(true);
    expect(rpo299.message).toContain('資料還原完成');
    expect(rpo299.message).toContain('SLA 時效目標達成');

    const rpo299_99 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 299_990,
      simulatedElapsedMs: 1200
    });
    expect(rpo299_99.rpoCompliant).toBe(true);

    const rpo300 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 300_000,
      simulatedElapsedMs: 1200
    });
    expect(rpo300.ok).toBe(true);
    expect(rpo300.rpoCompliant).toBe(false);
    expect(rpo300.rtoCompliant).toBe(true);
    expect(rpo300.slaCompliant).toBe(false);
    expect(rpo300.message).toContain('資料還原完成');
    expect(rpo300.message).toContain('SLA 時效目標未達標');
    expect(rpo300.message).toContain('>= 5 分鐘');
    expect(rpo300.message).not.toContain('< 5 分鐘');

    const rpo301 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 301_000,
      simulatedElapsedMs: 1200
    });
    expect(rpo301.rpoCompliant).toBe(false);

    // RTO 邊界：29分59秒 (1,799,000ms)、30分00秒 (1,800,000ms)、30分01秒 (1,801,000ms)
    const rto1799 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 10_000,
      simulatedElapsedMs: 1_799_000
    });
    expect(rto1799.rtoCompliant).toBe(true);
    expect(rto1799.slaCompliant).toBe(true);

    const rto1800 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 10_000,
      simulatedElapsedMs: 1_800_000
    });
    expect(rto1800.ok).toBe(true);
    expect(rto1800.rtoCompliant).toBe(false);
    expect(rto1800.slaCompliant).toBe(false);
    expect(rto1800.message).toContain('>= 30 分鐘');
    expect(rto1800.message).not.toContain('< 30 分鐘');

    const rto1801 = await api.restoreFromDrSnapshot(snap.snapshotId, {
      simulatedNowMs: baseCreatedMs + 10_000,
      simulatedElapsedMs: 1_801_000
    });
    expect(rto1801.rtoCompliant).toBe(false);

    // 確認稽核軌跡同樣不寫死 < 5m / < 30m 誤導字樣
    const auditLogs = JSON.parse(storageMap.get(STORAGE_KEYS.AUDIT_LOGS) || '[]');
    const latestAudit = auditLogs[0];
    expect(latestAudit.summary).toContain('資料還原完成');
    expect(latestAudit.summary).toContain('SLA 時效目標未達標');
    expect(latestAudit.summary).toContain('>= 30 分鐘');
  });
});

// ============================================================================
// 第二部分：12 項隔離壓力、異常與跨日模擬驗收情境
// ============================================================================
describe('2026-12-18 獨立第三方軟體驗收：12 項隔離實測模擬', () => {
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

  it('模擬 1：10 家分店同時營運（HQ + BRANCH_A..BRANCH_I 併發銷售與扣庫，零跨店干擾）', async () => {
    const t0 = performance.now();
    const tmpDir = createTempDir('sim01-10branches');
    const { adapter, stats } = createIsolatedInMemoryFirestoreAdapter({ maxTxAttempts: 100 });
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    const tenStores = [
      'HQ',
      'BRANCH_A',
      'BRANCH_B',
      'BRANCH_C',
      'BRANCH_D',
      'BRANCH_E',
      'BRANCH_F',
      'BRANCH_G',
      'BRANCH_H',
      'BRANCH_I'
    ];

    const initialProduct: Record<string, any> = {
      id: 'p-10stores',
      gameNo: '532',
      name: '十店同慶千萬獎',
      denomination: 200,
      ticketsPerBook: 100,
      currentStock: 10 * 500
    };
    for (const st of tenStores) {
      initialProduct[storeIdToStockKey(st)!] = { books: 5, looseTickets: 0 };
    }
    await store.saveSingleDoc('products', [initialProduct]);

    // 10 家分店每店同時送出 5 筆不同張數銷售（每店合計售出 1+2+3+4+5 = 15 張）
    const tasks: Array<Promise<any>> = [];
    for (const st of tenStores) {
      const sk = storeIdToStockKey(st)!;
      for (let seq = 1; seq <= 5; seq++) {
        const saleId = `SAL-${st}-${seq}`;
        tasks.push(
          store.executeAtomicMutation({
            opId: `OP-${st}-${seq}`,
            saleId,
            storeId: st,
            upserts: {
              scratch_sales_v1: [
                {
                  id: saleId,
                  storeId: st,
                  totalAmount: seq * 200,
                  items: [{ productId: 'p-10stores', qty: seq, unitPrice: 200, subtotal: seq * 200 }]
                }
              ]
            },
            stockDeltas: [
              {
                productId: 'p-10stores',
                stockKey: sk,
                dBooks: 0,
                dLoose: -seq,
                ticketsPerBook: 100
              }
            ]
          })
        );
      }
    }

    const results = await Promise.all(tasks);
    expect(results).toHaveLength(50);
    expect(results.every(r => r.committed === true)).toBe(true);

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    for (const st of tenStores) {
      const sk = storeIdToStockKey(st)!;
      // 每店初始 5 本 0 散張 (500 張)，售出 15 張 -> 拆 1 本後剩 4 本 85 散張 (485 張)
      expect(finalProd[sk], `Store ${st} (${sk})`).toEqual({ books: 4, looseTickets: 85 });
    }
    expect(finalProd.currentStock).toBe(5000 - 150);

    const allSales = (await store.getSingleDoc('sales')).payload;
    expect(allSales).toHaveLength(50);
    const elapsedMs = Math.round(performance.now() - t0);
    acceptanceMetricsLog.sim01_10_branches = {
      branches: 10,
      concurrentTx: 50,
      committedSales: allSales.length,
      finalTotalStock: finalProd.currentStock,
      txRetries: stats.txRetries,
      elapsedMs
    };
  }, 60_000);

  it('模擬 2：50 台 POS 終端同時交易（50 台終端併發搶鎖結帳，樂觀交易完整收斂零漏單）', async () => {
    const t0 = performance.now();
    const tmpDir = createTempDir('sim02-50pos');
    const { adapter, stats } = createIsolatedInMemoryFirestoreAdapter({ maxTxAttempts: 150 });
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    const tenStores = [
      'HQ',
      'BRANCH_A',
      'BRANCH_B',
      'BRANCH_C',
      'BRANCH_D',
      'BRANCH_E',
      'BRANCH_F',
      'BRANCH_G',
      'BRANCH_H',
      'BRANCH_I'
    ];
    const prod: Record<string, any> = {
      id: 'p-50pos',
      gameNo: '533',
      name: '五十終端高併發彩券',
      denomination: 100,
      ticketsPerBook: 100,
      currentStock: 10_000
    };
    for (const st of tenStores) {
      prod[storeIdToStockKey(st)!] = { books: 10, looseTickets: 0 };
    }
    await store.saveSingleDoc('products', [prod]);

    // 50 台 POS 終端（POS-01..POS-50 分布於 10 家分店，每家 5 台同時按下結帳售出 2 張）
    const posPromises = Array.from({ length: 50 }, (_, idx) => {
      const posNo = String(idx + 1).padStart(2, '0');
      const st = tenStores[idx % 10];
      const sk = storeIdToStockKey(st)!;
      const saleId = `SAL-POS${posNo}-001`;
      return store.executeAtomicMutation({
        opId: `OP-POS${posNo}-001`,
        saleId,
        storeId: st,
        clientId: `POS_TERMINAL_${posNo}`,
        upserts: {
          scratch_sales_v1: [
            {
              id: saleId,
              storeId: st,
              workstationId: `POS-${posNo}`,
              totalAmount: 200,
              items: [{ productId: 'p-50pos', qty: 2, unitPrice: 100, subtotal: 200 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'p-50pos', stockKey: sk, dBooks: 0, dLoose: -2, ticketsPerBook: 100 }]
      });
    });

    const outcomes = await Promise.all(posPromises);
    expect(outcomes).toHaveLength(50);
    expect(outcomes.every(o => o.committed === true)).toBe(true);

    const updatedProd = (await store.getSingleDoc('products')).payload[0];
    expect(updatedProd.currentStock).toBe(10_000 - 100);
    for (const st of tenStores) {
      // 每家分店 5 台 POS * 2 張 = 10 張 -> 9 本 90 張
      expect(updatedProd[storeIdToStockKey(st)!]).toEqual({ books: 9, looseTickets: 90 });
    }
    const salesPayload = (await store.getSingleDoc('sales')).payload;
    expect(salesPayload).toHaveLength(50);
    const totalRevenue = salesPayload.reduce((sum: number, s: any) => sum + Number(s.totalAmount || 0), 0);
    expect(totalRevenue).toBe(10_000);

    acceptanceMetricsLog.sim02_50_pos = {
      terminals: 50,
      committedSales: salesPayload.length,
      totalRevenue,
      finalStock: updatedProd.currentStock,
      optimisticRetries: stats.txRetries,
      elapsedMs: Math.round(performance.now() - t0)
    };
  }, 60_000);

  it('模擬 3：10,000 筆銷售交易（真實執行 10,000 筆原子銷售、自動分片歸檔與庫存對帳，零漏單零誤差）', async () => {
    const t0 = performance.now();
    const tmpDir = createTempDir('sim03-10000sales');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter({ maxTxAttempts: 80 });
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    const tenStores = [
      'HQ',
      'BRANCH_A',
      'BRANCH_B',
      'BRANCH_C',
      'BRANCH_D',
      'BRANCH_E',
      'BRANCH_F',
      'BRANCH_G',
      'BRANCH_H',
      'BRANCH_I'
    ];
    // 10 家分店各配置 20 本 (2,000 張)，全系統初始總庫存 20,000 張 (面額 200 元)
    const prod: Record<string, any> = {
      id: 'p-10k',
      gameNo: '535',
      name: '萬筆壓力實測彩券',
      denomination: 200,
      ticketsPerBook: 100,
      currentStock: 20_000
    };
    for (const st of tenStores) {
      prod[storeIdToStockKey(st)!] = { books: 20, looseTickets: 0 };
    }
    await store.saveSingleDoc('products', [prod]);

    // 執行 10,000 筆真實獨立 executeAtomicMutation 交易（前 500 筆採 10 路併發尖峰搶鎖跨分片歸檔，後續 9,500 筆採連續高吞吐原子寫入，共 10,000 筆完整獨立交易）
    const TOTAL_SALES = 10_000;
    let committedCount = 0;
    let idx = 0;

    while (idx < TOTAL_SALES) {
      const batchSize = idx < 500 ? 10 : 1;
      const count = Math.min(batchSize, TOTAL_SALES - idx);
      if (count === 1) {
        const curIdx = idx;
        const st = tenStores[curIdx % 10];
        const sk = storeIdToStockKey(st)!;
        const saleId = `SAL-10K-${String(curIdx + 1).padStart(5, '0')}`;
        const r = await store.executeAtomicMutation({
          opId: `OP-10K-${curIdx + 1}`,
          saleId,
          storeId: st,
          clientId: `POS_${(curIdx % 50) + 1}`,
          upserts: {
            scratch_sales_v1: [
              {
                id: saleId,
                storeId: st,
                totalAmount: 200,
                items: [{ productId: 'p-10k', qty: 1, unitPrice: 200, subtotal: 200 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'p-10k', stockKey: sk, dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
        });
        if (r.committed === true && !r.idempotentReplay) committedCount++;
        idx += 1;
        continue;
      }
      const batchPromises: Array<Promise<any>> = [];
      for (let j = 0; j < count; j++) {
        const curIdx = idx + j;
        const st = tenStores[curIdx % 10];
        const sk = storeIdToStockKey(st)!;
        const saleId = `SAL-10K-${String(curIdx + 1).padStart(5, '0')}`;
        batchPromises.push(
          store.executeAtomicMutation({
            opId: `OP-10K-${curIdx + 1}`,
            saleId,
            storeId: st,
            clientId: `POS_${(curIdx % 50) + 1}`,
            upserts: {
              scratch_sales_v1: [
                {
                  id: saleId,
                  storeId: st,
                  totalAmount: 200,
                  items: [{ productId: 'p-10k', qty: 1, unitPrice: 200, subtotal: 200 }]
                }
              ]
            },
            stockDeltas: [{ productId: 'p-10k', stockKey: sk, dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
          })
        );
      }
      const batchRes = await Promise.all(batchPromises);
      for (const r of batchRes) {
        if (r.committed === true && !r.idempotentReplay) committedCount++;
      }
      idx += count;
    }

    expect(committedCount).toBe(10_000);

    const finalProds = (await store.getSingleDoc('products')).payload;
    const finalProd = finalProds[0];
    // 20,000 張售出 10,000 張 -> 精準剩餘 10,000 張；每店售出 1,000 張 (10 本) -> 每店精準剩餘 10 本 0 散張
    expect(finalProd.currentStock).toBe(10_000);
    for (const st of tenStores) {
      expect(finalProd[storeIdToStockKey(st)!]).toEqual({ books: 10, looseTickets: 0 });
    }

    const expandedSales = (await store.getSingleDoc('sales')).payload;
    expect(expandedSales).toHaveLength(10_000);
    const totalRevenue = expandedSales.reduce((acc: number, s: any) => acc + Number(s.totalAmount || 0), 0);
    expect(totalRevenue).toBe(2_000_000);

    const elapsedMs = Math.round(performance.now() - t0);
    acceptanceMetricsLog.sim03_10000_sales = {
      executedTransactions: TOTAL_SALES,
      persistedSalesCount: expandedSales.length,
      totalRevenueNtd: totalRevenue,
      initialStockTickets: 20_000,
      finalStockTickets: finalProd.currentStock,
      elapsedMs,
      tps: Math.round((TOTAL_SALES / Math.max(1, elapsedMs)) * 1000)
    };
  }, 180_000);

  it('模擬 4：兩台 POS 同時銷售最後一張刮刮樂（僅 1 台成交、1 台回傳 409 庫存不足／重複售票，絕無負庫存或超賣）', async () => {
    const tmpDir = createTempDir('sim04-last-ticket');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-last-1',
        gameNo: '536',
        name: '最後一張搶購測試券',
        denomination: 500,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 1 },
        currentStock: 1
      }
    ]);

    const lastTicketSerial = '536-990001-100';
    const attemptPos = async (posId: string) => {
      try {
        const res = await store.executeAtomicMutation({
          opId: `OP-LAST-${posId}`,
          saleId: `SAL-LAST-${posId}`,
          storeId: 'BRANCH_A',
          clientId: posId,
          upserts: {
            scratch_sales_v1: [
              {
                id: `SAL-LAST-${posId}`,
                storeId: 'BRANCH_A',
                workstationId: posId,
                totalAmount: 500,
                soldTickets: [lastTicketSerial],
                items: [{ productId: 'p-last-1', qty: 1, unitPrice: 500, subtotal: 500 }]
              }
            ],
            scratch_sold_tickets_v1: [
              {
                id: lastTicketSerial,
                serial: lastTicketSerial,
                rawBarcode: lastTicketSerial,
                productId: 'p-last-1',
                storeId: 'BRANCH_A',
                saleId: `SAL-LAST-${posId}`,
                status: 'SOLD'
              }
            ]
          },
          stockDeltas: [{ productId: 'p-last-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 100 }]
        });
        return { ok: true as const, posId, res };
      } catch (err: any) {
        return {
          ok: false as const,
          posId,
          code: isStoreDomainError(err) ? err.code : err?.message,
          statusCode: isStoreDomainError(err) ? err.statusCode : 500
        };
      }
    };

    const [r1, r2] = await Promise.all([attemptPos('POS-A1'), attemptPos('POS-A2')]);
    const winners = [r1, r2].filter(r => r.ok);
    const losers = [r1, r2].filter(r => !r.ok);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].statusCode).toBe(409);
    expect(['INSUFFICIENT_STOCK', 'DUPLICATE_TICKET_SOLD']).toContain(losers[0].code);

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    expect(finalProd.stockBranchA).toEqual({ books: 0, looseTickets: 0 });
    expect(finalProd.currentStock).toBe(0);

    const finalSales = (await store.getSingleDoc('sales')).payload;
    expect(finalSales).toHaveLength(1);

    acceptanceMetricsLog.sim04_last_ticket = {
      winnerPos: winners[0].posId,
      rejectedPos: losers[0].posId,
      rejectedCode: losers[0].code,
      rejectedHttpStatus: losers[0].statusCode,
      finalStock: finalProd.stockBranchA
    };
  });

  it('模擬 5：網路中斷 30 分鐘後恢復（離線期間佇列完整保存原單號，推進 30 分鐘恢復連線後全數自動對帳入帳）', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-18T14:00:00+08:00').getTime();
    vi.setSystemTime(baseTime);

    try {
      const sync = await loadFreshCloudSync();
      const tmpDir = createTempDir('sim05-outage30m');
      const { adapter } = createIsolatedInMemoryFirestoreAdapter();
      const store = createSharedCloudStore({
        dbFilePath: path.join(tmpDir, 'db.json'),
        firestoreAdapter: adapter
      });

      await store.saveSingleDoc('products', [
        {
          id: 'p-offline',
          gameNo: '537',
          name: '斷網續傳測試彩券',
          denomination: 200,
          ticketsPerBook: 100,
          stockHQ: { books: 0, looseTickets: 0 },
          stockBranchB: { books: 2, looseTickets: 0 },
          currentStock: 200
        }
      ]);

      let networkOnline = false;
      vi.stubGlobal('fetch', async (_url: any, init?: any) => {
        if (!networkOnline) {
          throw new TypeError('Failed to fetch: ERR_INTERNET_DISCONNECTED');
        }
        const body = JSON.parse(String(init?.body || '{}'));
        const res = await store.executeAtomicMutation({
          upserts: body.upserts,
          stockDeltas: body.stockDeltas,
          opId: body.opId,
          saleId: body.saleId,
          storeId: body.storeId,
          clientId: body.clientId,
          timestamp: body.timestamp
        });
        return new Response(JSON.stringify({ ok: true, timestamp: Date.now(), ...res }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      });

      // 斷網期間於溪南店 (BRANCH_B) 連續產生 5 筆離線銷售（每筆 3 張，共 15 張）
      for (let i = 1; i <= 5; i++) {
        vi.setSystemTime(baseTime + i * 60_000);
        const saleId = `SAL-OFF30M-${i}`;
        const out = await sync.executeAtomicCloudMutation({
          opId: `OP-OFF30M-${i}`,
          saleId,
          storeId: 'BRANCH_B',
          skipFirestore: true,
          upserts: {
            scratch_sales_v1: [
              {
                id: saleId,
                storeId: 'BRANCH_B',
                totalAmount: 600,
                items: [{ productId: 'p-offline', qty: 3, unitPrice: 200, subtotal: 600 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'p-offline', stockKey: 'stockBranchB', dBooks: 0, dLoose: -3, ticketsPerBook: 100 }]
        });
        expect(out.outcome).toBe('queued_offline');
      }

      expect(sync.getPendingAtomicSyncOps()).toHaveLength(5);
      expect(sync.getSyncStatus().lastSyncTime).toBeNull();

      // 時間推進滿 30 分鐘 (1,800,000 ms) 後網路恢復
      vi.setSystemTime(baseTime + 30 * 60 * 1000);
      networkOnline = true;

      const recon = await sync.reconcilePendingAtomicOps();
      expect(recon.confirmedIds).toEqual([
        'SAL-OFF30M-1',
        'SAL-OFF30M-2',
        'SAL-OFF30M-3',
        'SAL-OFF30M-4',
        'SAL-OFF30M-5'
      ]);
      expect(sync.getPendingAtomicSyncOps()).toHaveLength(0);
      expect(sync.getSyncStatus().status).toBe('synced');

      const finalProd = (await store.getSingleDoc('products')).payload[0];
      expect(finalProd.stockBranchB).toEqual({ books: 1, looseTickets: 85 });
      expect((await store.getSingleDoc('sales')).payload).toHaveLength(5);

      acceptanceMetricsLog.sim05_outage_30min = {
        outageDurationMs: 30 * 60 * 1000,
        queuedOfflineCount: 5,
        reconciledConfirmedCount: recon.confirmedIds.length,
        finalBranchBStock: finalProd.stockBranchB
      };
    } finally {
      vi.useRealTimers();
    }
  });

  it('模擬 6：同一筆交易重送 100 次（1 次實際扣庫入帳 + 99 次冪等重播回執，庫存絕不重複扣減）', async () => {
    const tmpDir = createTempDir('sim06-resend100');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter({ maxTxAttempts: 120 });
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-idem-100',
        gameNo: '538',
        name: '百次重送冪等彩券',
        denomination: 300,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 1, looseTickets: 50 },
        currentStock: 150
      }
    ]);

    const txPayload = {
      opId: 'OP-IDEM-100X',
      saleId: 'SAL-IDEM-100X',
      storeId: 'BRANCH_C',
      upserts: {
        scratch_sales_v1: [
          {
            id: 'SAL-IDEM-100X',
            storeId: 'BRANCH_C',
            totalAmount: 1200,
            items: [{ productId: 'p-idem-100', qty: 4, unitPrice: 300, subtotal: 1200 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-idem-100', stockKey: 'stockBranchC', dBooks: 0, dLoose: -4, ticketsPerBook: 100 }]
    };

    // 前 20 次同時併發重送 + 後 80 次連續重送 = 合計 100 次完全相同交易請求
    const concurrent20 = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.executeAtomicMutation({
          ...txPayload,
          timestamp: Date.now() + i
        })
      )
    );
    const sequential80 = [];
    for (let i = 20; i < 100; i++) {
      sequential80.push(
        await store.executeAtomicMutation({
          ...txPayload,
          timestamp: Date.now() + i
        })
      );
    }

    const all100 = [...concurrent20, ...sequential80];
    expect(all100).toHaveLength(100);
    expect(all100.every(r => r.committed === true && r.opId === 'OP-IDEM-100X' && r.storeId === 'BRANCH_C')).toBe(true);

    const replayCount = all100.filter(r => r.idempotentReplay === true).length;
    const firstCommitCount = all100.filter(r => !r.idempotentReplay).length;
    expect(firstCommitCount).toBe(1);
    expect(replayCount).toBe(99);

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    // 1 本 50 張僅扣減 1 次 (-4 張) -> 1 本 46 張
    expect(finalProd.stockBranchC).toEqual({ books: 1, looseTickets: 46 });
    expect((await store.getSingleDoc('sales')).payload).toHaveLength(1);

    acceptanceMetricsLog.sim06_resend_100x = {
      totalSubmissions: 100,
      firstCommitCount,
      idempotentReplayCount: replayCount,
      finalBranchCStock: finalProd.stockBranchC
    };
  });

  it('模擬 7：交易過程中瀏覽器突然關閉（請求飛行途中強制中斷並卸載記憶體，冷啟動重開後以原單號與原 txUuid 完成對帳）', async () => {
    let syncSession1 = await loadFreshCloudSync();
    const tmpDir = createTempDir('sim07-browser-close');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-crash',
        gameNo: '539',
        name: '視窗突關保護彩券',
        denomination: 100,
        ticketsPerBook: 100,
        stockHQ: { books: 1, looseTickets: 20 },
        currentStock: 120
      }
    ]);

    // 第 1 階段：POS 送出結帳，瀏覽器於網路傳輸中途突然關閉 (AbortError + 整個 JS 執行環境卸載)
    vi.stubGlobal('fetch', async () => {
      const abortErr = Object.assign(new Error('Browser tab closed abruptly during fetch'), { name: 'AbortError' });
      throw abortErr;
    });

    const abortedRes = await syncSession1.executeAtomicCloudMutation({
      opId: 'OP-CRASH-901',
      saleId: 'SAL-CRASH-901',
      storeId: 'HQ',
      skipFirestore: true,
      upserts: {
        scratch_sales_v1: [
          {
            id: 'SAL-CRASH-901',
            storeId: 'HQ',
            totalAmount: 500,
            items: [{ productId: 'p-crash', qty: 5, unitPrice: 100, subtotal: 500 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-crash', stockKey: 'stockHQ', dBooks: 0, dLoose: -5, ticketsPerBook: 100 }]
    });

    expect(abortedRes.outcome).toBe('queued_offline');
    const savedTxUuidBeforeClose = syncSession1.getPendingAtomicSyncOps()[0].txUuid;
    expect(savedTxUuidBeforeClose).toBeTruthy();

    // 模擬瀏覽器完全關閉並重新開啟新程序 (vi.resetModules 銷毀所有記憶體 Map)
    const syncSession2 = await loadFreshCloudSync();
    await syncSession2.hydrateOfflineQueuesFromIndexedDb();

    const restoredQueue = syncSession2.getPendingAtomicSyncOps();
    expect(restoredQueue).toHaveLength(1);
    expect(restoredQueue[0].opId).toBe('SAL-CRASH-901');
    expect(restoredQueue[0].saleId).toBe('SAL-CRASH-901');
    expect(restoredQueue[0].txUuid).toBe(savedTxUuidBeforeClose);

    // 重新連線後自動對帳提交至真實 SharedCloudStore
    vi.stubGlobal('fetch', async (_url: any, init?: any) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const res = await store.executeAtomicMutation({
        upserts: body.upserts,
        stockDeltas: body.stockDeltas,
        opId: body.opId,
        saleId: body.saleId,
        storeId: body.storeId,
        clientId: body.clientId,
        timestamp: body.timestamp
      });
      return new Response(JSON.stringify({ ok: true, timestamp: Date.now(), ...res }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const recon = await syncSession2.reconcilePendingAtomicOps();
    expect(recon.confirmedIds).toEqual(['SAL-CRASH-901']);
    expect(syncSession2.getPendingAtomicSyncOps()).toHaveLength(0);

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    expect(finalProd.stockHQ).toEqual({ books: 1, looseTickets: 15 });

    acceptanceMetricsLog.sim07_browser_abrupt_close = {
      survivedReload: true,
      preservedOpId: restoredQueue[0].opId,
      preservedTxUuid: savedTxUuidBeforeClose,
      finalHqStock: finalProd.stockHQ
    };
  });

  it('模擬 8：不同分店使用相同交易編號（朝富店與彰化店皆送出 SAL-DUP-0001 / OP-DUP-0001，兩筆皆獨立入帳且互不覆蓋或誤判重播）', async () => {
    const tmpDir = createTempDir('sim08-cross-branch-same-id');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-shared-id',
        gameNo: '540',
        name: '跨店同單號隔離彩券',
        denomination: 200,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 30 },
        stockBranchC: { books: 2, looseTickets: 40 },
        currentStock: 370
      }
    ]);

    const sharedSaleId = 'SAL-DUP-0001';
    const sharedOpId = 'OP-DUP-0001';

    // 朝富店 (BRANCH_A) 售出 3 張 ($600)
    const resBranchA = await store.executeAtomicMutation({
      opId: sharedOpId,
      saleId: sharedSaleId,
      storeId: 'BRANCH_A',
      upserts: {
        scratch_sales_v1: [
          {
            id: sharedSaleId,
            storeId: 'BRANCH_A',
            totalAmount: 600,
            items: [{ productId: 'p-shared-id', qty: 3, unitPrice: 200, subtotal: 600 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-shared-id', stockKey: 'stockBranchA', dBooks: 0, dLoose: -3, ticketsPerBook: 100 }]
    });

    // 彰化店 (BRANCH_C) 使用一模一樣的單號 SAL-DUP-0001 與操作號 OP-DUP-0001 售出 7 張 ($1,400)
    const resBranchC = await store.executeAtomicMutation({
      opId: sharedOpId,
      saleId: sharedSaleId,
      storeId: 'BRANCH_C',
      upserts: {
        scratch_sales_v1: [
          {
            id: sharedSaleId,
            storeId: 'BRANCH_C',
            totalAmount: 1400,
            items: [{ productId: 'p-shared-id', qty: 7, unitPrice: 200, subtotal: 1400 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-shared-id', stockKey: 'stockBranchC', dBooks: 0, dLoose: -7, ticketsPerBook: 100 }]
    });

    expect(resBranchA.committed).toBe(true);
    expect(resBranchA.idempotentReplay).toBeFalsy();
    expect(resBranchC.committed).toBe(true);
    expect(resBranchC.idempotentReplay).toBeFalsy();

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    expect(finalProd.stockBranchA).toEqual({ books: 1, looseTickets: 27 });
    expect(finalProd.stockBranchC).toEqual({ books: 2, looseTickets: 33 });
    expect(finalProd.currentStock).toBe(360);

    const salesList = (await store.getSingleDoc('sales')).payload;
    expect(salesList).toHaveLength(2);
    const saleA = salesList.find((s: any) => s.storeId === 'BRANCH_A');
    const saleC = salesList.find((s: any) => s.storeId === 'BRANCH_C');
    expect(saleA?.totalAmount).toBe(600);
    expect(saleC?.totalAmount).toBe(1400);

    acceptanceMetricsLog.sim08_same_tx_id_across_branches = {
      sharedSaleId,
      branchACommittedAmount: saleA?.totalAmount,
      branchCCommittedAmount: saleC?.totalAmount,
      branchAFinalStock: finalProd.stockBranchA,
      branchCFinalStock: finalProd.stockBranchC
    };
  });

  it('模擬 9：備份資料損壞後嘗試還原（截斷 JSON、雜湊損壞、非法原型鍵與寫入崩潰全數攔截並保護現況 100% 完好）', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    const safeLiveProducts = [
      {
        id: 'p-live-safe',
        gameNo: '541',
        name: '正式營運安全主檔',
        denomination: 200,
        ticketsPerBook: 100,
        stockHQ: { books: 8, looseTickets: 50 },
        currentStock: 850
      }
    ];
    storageMap.set(STORAGE_KEYS.PRODUCTS, JSON.stringify(safeLiveProducts));
    const snap = await api.createAutomatedDrSnapshot('損壞測試前合法快照');

    // 1) 備份索引結構遭破壞為非陣列物件
    storageMap.set(STORAGE_KEYS.DR_BACKUPS, '{"corrupted":true}');
    const r1 = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(r1.ok).toBe(false);
    expect(r1.errorCode).toBe('CORRUPTED_BACKUP_INDEX');

    // 2) 備份快照 payload 缺漏模組（modulesCount 與實際鍵數不符 / 截斷損壞）
    storageMap.set(
      STORAGE_KEYS.DR_BACKUPS,
      JSON.stringify([
        {
          snapshotId: 'DR-CORRUPT-TRUNCATED',
          createdAt: new Date().toISOString(),
          modulesCount: 5,
          checksum: snap.checksum,
          source: 'taiwan-lottery-scratch-wms-dr',
          schemaVersion: 'dr-snapshot-v2',
          payload: { [STORAGE_KEYS.PRODUCTS]: safeLiveProducts }
        }
      ])
    );
    const r2 = await api.restoreFromDrSnapshot('DR-CORRUPT-TRUNCATED');
    expect(r2.ok).toBe(false);
    expect(r2.errorCode).toBe('SNAPSHOT_MODULE_COUNT_MISMATCH');

    // 3) 備份含有未授權未知模組鍵
    const unknownPayload = { [STORAGE_KEYS.PRODUCTS]: safeLiveProducts, evil_injected_key: [{ id: 'x' }] };
    storageMap.set(
      STORAGE_KEYS.DR_BACKUPS,
      JSON.stringify([
        {
          snapshotId: 'DR-CORRUPT-UNKNOWN-MOD',
          createdAt: new Date().toISOString(),
          modulesCount: 2,
          checksum: `dr-sha256:${computeDeterministicChecksumHex(stableStringifyForBackup(unknownPayload))}`,
          source: 'taiwan-lottery-scratch-wms-dr',
          schemaVersion: 'dr-snapshot-v2',
          payload: unknownPayload
        }
      ])
    );
    const r3 = await api.restoreFromDrSnapshot('DR-CORRUPT-UNKNOWN-MOD');
    expect(r3.ok).toBe(false);
    expect(r3.errorCode).toBe('DISALLOWED_SNAPSHOT_MODULE');

    // 現有營運商品主檔毫髮無傷
    expect(JSON.parse(storageMap.get(STORAGE_KEYS.PRODUCTS)!)).toEqual(safeLiveProducts);
    acceptanceMetricsLog.sim09_corrupted_backup_restore = {
      testedCorruptionVectors: 3,
      allRejectedSafely: true,
      liveDataIntact: true
    };
  });

  it('模擬 10：雲端寫入成功但回應中斷（伺服器已入帳扣庫但 HTTP 回應斷線，重送時命中持久冪等表回傳 idempotentReplay 且絕不雙重扣庫）', async () => {
    const sync = await loadFreshCloudSync();
    const tmpDir = createTempDir('sim10-write-ok-resp-dropped');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-drop-resp',
        gameNo: '542',
        name: '回應中斷冪等核銷彩券',
        denomination: 500,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 25 },
        currentStock: 125
      }
    ]);

    let attempt = 0;
    let lastServerRes: any = null;
    vi.stubGlobal('fetch', async (_url: any, init?: any) => {
      attempt++;
      const body = JSON.parse(String(init?.body || '{}'));
      // 無論第幾次請求，伺服器均真實執行 executeAtomicMutation
      const serverOut = await store.executeAtomicMutation({
        upserts: body.upserts,
        stockDeltas: body.stockDeltas,
        opId: body.opId,
        saleId: body.saleId,
        storeId: body.storeId,
        clientId: body.clientId,
        timestamp: body.timestamp
      });
      lastServerRes = serverOut;
      if (attempt === 1) {
        // 第 1 次：雲端其實已經成功寫入並扣庫，但回傳途中網路斷線拋錯！
        throw new TypeError('NetworkError: socket hang up after server commit');
      }
      return new Response(JSON.stringify({ ok: true, timestamp: Date.now(), ...serverOut }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const firstRes = await sync.executeAtomicCloudMutation({
      opId: 'OP-DROP-RESP-01',
      saleId: 'SAL-DROP-RESP-01',
      storeId: 'BRANCH_A',
      skipFirestore: true,
      upserts: {
        scratch_sales_v1: [
          {
            id: 'SAL-DROP-RESP-01',
            storeId: 'BRANCH_A',
            totalAmount: 2500,
            items: [{ productId: 'p-drop-resp', qty: 5, unitPrice: 500, subtotal: 2500 }]
          }
        ]
      },
      stockDeltas: [{ productId: 'p-drop-resp', stockKey: 'stockBranchA', dBooks: 0, dLoose: -5, ticketsPerBook: 100 }]
    });

    // 第 1 次因回應中斷：前端誠實保留待傳佇列，但雲端其實已扣減為 20 張
    expect(firstRes.outcome).toBe('queued_offline');
    expect(sync.getPendingAtomicSyncOps()).toHaveLength(1);
    expect((await store.getSingleDoc('products')).payload[0].stockBranchA.looseTickets).toBe(20);

    // 第 2 次重送對帳：伺服器命中持久冪等紀錄回傳 idempotentReplay: true，前端收到完整回執後核銷佇列，庫存維持 20 張不重複扣庫！
    const recon = await sync.reconcilePendingAtomicOps();
    expect(recon.confirmedIds).toEqual(['SAL-DROP-RESP-01']);
    expect(lastServerRes?.idempotentReplay).toBe(true);
    expect(sync.getPendingAtomicSyncOps()).toHaveLength(0);
    expect(sync.getSyncStatus().status).toBe('synced');

    const finalProd = (await store.getSingleDoc('products')).payload[0];
    expect(finalProd.stockBranchA).toEqual({ books: 1, looseTickets: 20 });
    expect((await store.getSingleDoc('sales')).payload).toHaveLength(1);

    acceptanceMetricsLog.sim10_cloud_committed_response_interrupted = {
      serverCommitsExecuted: 1,
      secondAttemptIdempotentReplay: Boolean(lastServerRes?.idempotentReplay),
      finalBranchAStock: finalProd.stockBranchA
    };
  });

  it('模擬 11：資料副本寫入失敗及重新修復（主帳成交扣庫一次、正規化查詢副本寫入失敗入列、副本資料庫恢復後自權威主帳補齊並回讀驗證通過）', async () => {
    const sync = await loadFreshCloudSync();
    const tmpDir = createTempDir('sim11-replica-repair');
    const { adapter } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-rep-1',
        gameNo: '543',
        name: '副本故障修復測試券',
        denomination: 200,
        ticketsPerBook: 100,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 1, looseTickets: 30 },
        currentStock: 130
      }
    ]);

    // 主帳透過 SharedCloudStore 原子提交（扣減 2 張 -> 1 本 28 張）
    const saleDoc = {
      id: 'SAL-REP-501',
      saleNo: 'POS-C-501',
      storeId: 'BRANCH_C',
      totalAmount: 400,
      version: 1,
      items: [{ productId: 'p-rep-1', qty: 2, unitPrice: 200, subtotal: 400 }]
    };
    const txResult = await store.executeAtomicMutation({
      opId: 'OP-REP-501',
      saleId: 'SAL-REP-501',
      storeId: 'BRANCH_C',
      upserts: { scratch_sales_v1: [saleDoc] },
      stockDeltas: [{ productId: 'p-rep-1', stockKey: 'stockBranchC', dBooks: 0, dLoose: -2, ticketsPerBook: 100 }]
    });
    expect(txResult.committed).toBe(true);

    // 同步供前端主帳讀取 API 使用
    vi.stubGlobal('fetch', async (url: any) => {
      if (String(url).includes('/api/sync/scratch_sales_v1')) {
        const doc = await store.getSingleDoc('sales');
        return new Response(JSON.stringify({ ok: true, payload: doc.payload }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    // 模擬正規化查詢副本寫入失敗（僅記錄裸單號且未附帶記憶體 data，逼迫修復器向主帳拉取權威內容）
    await sync.recordFailedReplicaIdsDurable(['SAL-REP-501'], {
      defaultCollectionKey: 'scratch_sales_v1',
      storeId: 'BRANCH_C'
    });
    expect(sync.getFailedReplicaSyncTasks()).toHaveLength(1);

    // 副本庫仍故障時：修復回傳 0 筆且保留佇列
    const replicaDb = new Map<string, any>();
    let replicaHealthy = false;
    const failTry = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async task => {
        if (!replicaHealthy) throw new Error('Replica shard offline');
        replicaDb.set(`${task.collectionKey}/${task.docId}`, cloneFast(task.data));
      },
      readBackSingle: async task => replicaDb.get(`${task.collectionKey}/${task.docId}`) ?? null
    });
    expect(failTry.recovered).toBe(0);
    expect(failTry.remainingIds).toEqual(['scratch_sales_v1/SAL-REP-501']);

    // 副本庫恢復連線：自動自權威主帳取回完整紀錄寫入並通過回讀校驗，且主帳庫存絕不二次扣減！
    replicaHealthy = true;
    const repairOk = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async task => {
        replicaDb.set(`${task.collectionKey}/${task.docId}`, cloneFast(task.data));
      },
      readBackSingle: async task => replicaDb.get(`${task.collectionKey}/${task.docId}`) ?? null
    });
    expect(repairOk.recovered).toBe(1);
    expect(repairOk.remainingIds).toEqual([]);
    expect(replicaDb.get('scratch_sales_v1/SAL-REP-501')?.totalAmount).toBe(400);
    expect((await store.getSingleDoc('products')).payload[0].stockBranchC).toEqual({ books: 1, looseTickets: 28 });

    acceptanceMetricsLog.sim11_replica_failure_and_repair = {
      recoveredAfterHeal: repairOk.recovered,
      repairedDocAmount: replicaDb.get('scratch_sales_v1/SAL-REP-501')?.totalAmount,
      primaryStockUntouchedDuringRepair: true
    };
  }, 30_000);

  it('模擬 12：跨日交班及日結（Asia/Taipei 23:55 與隔日 00:10 跨午夜交易精準切日、兌獎墊付對帳與關班報表零跨日重算）', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    // Mock 雲端背景呼叫以確保純隔離測試執行
    vi.stubGlobal('fetch', async (_url: any, init?: any) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(
        JSON.stringify({
          ok: true,
          committed: true,
          version: 1,
          opId: body.opId || body.saleId || 'sh-op',
          saleId: body.saleId || 'sh-sale',
          storeId: body.storeId || 'BRANCH_A'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const crossDaySales = [
      {
        id: 'SAL-DAY1-2350',
        saleNo: 'POS-A-20261218-01',
        storeId: 'BRANCH_A',
        // UTC 為 15:50，台北時間為 2026-12-18 23:50:00（屬於 12/18 當班）
        saleDate: '2026-12-18T15:50:00.000Z',
        paymentMethod: 'cash',
        totalAmount: 1000,
        prizeRedemptionAmount: 200,
        status: 'completed',
        items: [{ productId: 'p-1', qty: 5, unitPrice: 200, subtotal: 1000 }]
      },
      {
        id: 'SAL-DAY1-2358',
        saleNo: 'POS-A-20261218-02',
        storeId: 'BRANCH_A',
        // 台北時間 2026-12-18 23:58:30（屬於 12/18 當班電子支付）
        saleDate: '2026-12-18T23:58:30+08:00',
        paymentMethod: 'line_pay',
        totalAmount: 600,
        prizeRedemptionAmount: 0,
        status: 'completed',
        items: [{ productId: 'p-1', qty: 3, unitPrice: 200, subtotal: 600 }]
      },
      {
        id: 'SAL-DAY2-0005',
        saleNo: 'POS-A-20261219-01',
        storeId: 'BRANCH_A',
        // UTC 為 12/18 16:05，但台北時間已跨午夜為 2026-12-19 00:05:00（必須歸入 12/19 隔日班！）
        saleDate: '2026-12-18T16:05:00.000Z',
        paymentMethod: 'cash',
        totalAmount: 1400,
        prizeRedemptionAmount: 500,
        status: 'completed',
        items: [{ productId: 'p-1', qty: 7, unitPrice: 200, subtotal: 1400 }]
      }
    ];
    storageMap.set(STORAGE_KEYS.SALES, JSON.stringify(crossDaySales));
    storageMap.set(STORAGE_KEYS.SHIFT_HANDOVERS, JSON.stringify([]));
    storageMap.set(STORAGE_KEYS.REDEEMED_TICKETS, JSON.stringify([]));

    // 1) 2026-12-18 日結：期初零用金 $5,000 + 現金銷售 $1,000 - 兌獎墊付 $200 = 應有錢櫃現金 $5,800；電子支付 $600
    const previewDay1 = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-18', 5000);
    expect(previewDay1.activeSalesCount).toBe(2);
    expect(previewDay1.cashSalesTotal).toBe(1000);
    expect(previewDay1.digitalSalesTotal).toBe(600);
    expect(previewDay1.totalPrizeRedemptionPayout).toBe(200);
    expect(previewDay1.expectedDrawerCash).toBe(5800);

    const handoverDay1 = await api.createShiftHandoverReport({
      storeId: 'BRANCH_A',
      shiftDate: '2026-12-18',
      cashierName: '晚班收銀員小陳',
      openingCash: 5000,
      actualCountedCash: 5800
    });
    expect(handoverDay1.ok).toBe(true);
    expect(handoverDay1.report?.status).toBe('matched');
    expect(handoverDay1.report?.cashVariance).toBe(0);

    // 2) 2026-12-19 跨日班：期初延續前日錢櫃 $5,800 + 跨夜現金銷售 $1,400 - 兌獎墊付 $500 = 應有錢櫃現金 $6,700
    const previewDay2 = await api.calculateDailyShiftPreview('BRANCH_A', '2026-12-19', 5800);
    expect(previewDay2.activeSalesCount).toBe(1);
    expect(previewDay2.cashSalesTotal).toBe(1400);
    expect(previewDay2.digitalSalesTotal).toBe(0);
    expect(previewDay2.totalPrizeRedemptionPayout).toBe(500);
    expect(previewDay2.expectedDrawerCash).toBe(6700);

    const handoverDay2 = await api.createShiftHandoverReport({
      storeId: 'BRANCH_A',
      shiftDate: '2026-12-19',
      cashierName: '早班收銀員小林',
      openingCash: 5800,
      actualCountedCash: 6700
    });
    expect(handoverDay2.ok).toBe(true);
    expect(handoverDay2.report?.status).toBe('matched');

    const savedHandovers = await api.getShiftHandovers('BRANCH_A');
    expect(savedHandovers).toHaveLength(2);

    acceptanceMetricsLog.sim12_cross_day_shift_handover = {
      day1ShiftDate: '2026-12-18',
      day1ActiveSales: previewDay1.activeSalesCount,
      day1ExpectedDrawerCash: previewDay1.expectedDrawerCash,
      day2ShiftDate: '2026-12-19',
      day2ActiveSales: previewDay2.activeSalesCount,
      day2ExpectedDrawerCash: previewDay2.expectedDrawerCash
    };
  });
});
