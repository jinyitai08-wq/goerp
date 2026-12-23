import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createSharedCloudStore, type FirestoreAdapter } from '../server/sharedCloudStore';

// Shared in-memory Firestore backing BOTH frontend SDK mock AND backend SharedCloudStore
const rawDocs = new Map<string, { data: any; version: number }>();
const readPathsInTx: string[] = [];
let txArtificialDelayMs = 0;

const isPlainObj = (v: any): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isInc = (v: any): v is { __op: 'fs_inc'; delta: number } =>
  isPlainObj(v) && v.__op === 'fs_inc' && typeof v.delta === 'number';
const deepClone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function materialize(input: any): any {
  if (isInc(input)) return input.delta;
  if (!isPlainObj(input)) return deepClone(input);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input)) out[k] = materialize(v);
  return out;
}

function mergeWithInc(existing: any, patch: any): any {
  const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (isInc(v)) {
      const prev = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
      out[k] = prev + v.delta;
    } else if (isPlainObj(v) && isPlainObj(out[k])) {
      out[k] = mergeWithInc(out[k], v);
    } else {
      out[k] = materialize(v);
    }
  }
  return out;
}

function readSnap(docPath: string) {
  const rec = rawDocs.get(docPath);
  return {
    id: docPath.split('/').pop() || '',
    exists: () => Boolean(rec),
    data: () => deepClone(rec?.data),
    metadata: { fromCache: false, hasPendingWrites: false }
  };
}

function writeSnap(docPath: string, payload: any, merge: boolean) {
  const rec = rawDocs.get(docPath);
  const nextData = merge && rec ? mergeWithInc(rec.data, payload) : materialize(payload);
  rawDocs.set(docPath, { data: nextData, version: (rec?.version || 0) + 1 });
}

const snapshotListeners = new Map<string, Set<(snap: any) => void>>();
function emitSnapshot(docPath: string) {
  const listeners = snapshotListeners.get(docPath);
  if (!listeners) return;
  const snap = readSnap(docPath);
  for (const fn of listeners) fn(snap);
}

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<any>('firebase/firestore');
  return {
    ...actual,
    doc: vi.fn((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })),
    increment: (n: number) => ({ __op: 'fs_inc', delta: Number(n) || 0 }),
    getDoc: vi.fn(async (ref: any) => readSnap(ref.path)),
    getDocFromServer: vi.fn(async (ref: any) => readSnap(ref.path)),
    setDoc: vi.fn(async (ref: any, data: any, opt?: any) => {
      writeSnap(ref.path, data, Boolean(opt?.merge));
    }),
    writeBatch: vi.fn(() => {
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
          ops.forEach(fn => fn());
        }
      };
    }),
    onSnapshot: vi.fn((ref: any, cb: (snap: any) => void) => {
      if (!snapshotListeners.has(ref.path)) snapshotListeners.set(ref.path, new Set());
      snapshotListeners.get(ref.path)!.add(cb);
      return () => {
        snapshotListeners.get(ref.path)?.delete(cb);
      };
    }),
    runTransaction: vi.fn(async (_db: any, updateFn: (tx: any) => Promise<any>) => {
      for (let attempt = 0; attempt < 10; attempt++) {
        const readVersions = new Map<string, number>();
        const staged: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => {
            readPathsInTx.push(ref.path);
            readVersions.set(ref.path, rawDocs.get(ref.path)?.version || 0);
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            const cloned = deepClone(data);
            staged.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
            return tx;
          },
          delete: (ref: any) => {
            staged.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };
        const result = await updateFn(tx);
        if (txArtificialDelayMs > 0) {
          await new Promise(r => setTimeout(r, txArtificialDelayMs));
        }
        // Optimistic concurrency check (matches real Firestore runTransaction)
        let conflicted = false;
        for (const [p, v] of readVersions.entries()) {
          if ((rawDocs.get(p)?.version || 0) !== v) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) continue;
        staged.forEach(fn => fn());
        return result;
      }
      throw new Error('Transaction contention exceeded retries');
    })
  };
});

vi.mock('../services/firebase', () => ({
  default: {},
  app: {},
  db: { __mockDb: true },
  getActiveFirestoreDb: () => ({ __mockDb: true })
}));

import {
  executeAtomicCloudMutation,
  registerProductStore,
  rememberCloudBase,
  listenCloudData,
  fetchCloudDataWithMeta
} from '../services/cloudSync';

function makeProduct(id: string, gameNo: string, name: string, denomination: number) {
  return {
    id,
    gameNo,
    name,
    denomination,
    ticketsPerBook: 100,
    bookPrice: denomination * 100,
    costPerBook: denomination * 90,
    commissionRate: 0.1,
    barcode: gameNo,
    stockHQ: { books: 0, looseTickets: 0 },
    stockBranchA: { books: 0, looseTickets: 0 },
    stockBranchB: { books: 0, looseTickets: 0 },
    stockBranchC: { books: 0, looseTickets: 0 },
    currentStock: 0,
    openedBooksCount: 0,
    updatedAt: '2026-12-16T07:30:00+08:00'
  };
}

function createAdapterOverSharedRawDocs(): FirestoreAdapter {
  return {
    db: { __sharedDbId: 'shared-atomic-test' },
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
          const cloned = deepClone(data);
          ops.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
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
      for (let attempt = 0; attempt < 10; attempt++) {
        const readVersions = new Map<string, number>();
        const staged: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => {
            readVersions.set(ref.path, rawDocs.get(ref.path)?.version || 0);
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            const cloned = deepClone(data);
            staged.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
            return tx;
          },
          delete: (ref: any) => {
            staged.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };
        const res = await updateFn(tx);
        let conflicted = false;
        for (const [p, v] of readVersions.entries()) {
          if ((rawDocs.get(p)?.version || 0) !== v) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) continue;
        staged.forEach(fn => fn());
        return res;
      }
      throw new Error('Backend tx contention');
    }) as any
  };
}

describe('executeAtomicCloudMutation 整本建檔防暴增與 opId 冪等回歸測試', () => {
  let localProducts: any[] = [];
  let localPos: any[] = [];
  let localTxs: any[] = [];
  const tmpDirs: string[] = [];

  const origWindow = (globalThis as any).window;
  const origFetch = globalThis.fetch;
  let suiteSeedRev = 1;

  beforeEach(async () => {
    suiteSeedRev += 100;
    vi.stubEnv('VITEST', '');
    vi.stubEnv('NODE_ENV', 'production');
    (globalThis as any).window = {
      location: { origin: 'https://pos.example.com', hostname: 'pos.example.com' },
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, timestamp: Date.now() }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })) as any;

    rawDocs.clear();
    readPathsInTx.length = 0;
    txArtificialDelayMs = 0;
    snapshotListeners.clear();

    const initialProducts = [
      makeProduct('p-5170', '5170', '金骰子', 100),
      makeProduct('p-5166', '5166', '金磚疊疊樂', 200),
      makeProduct('p-5174', '5174', '財氣旺旺旺', 200),
      makeProduct('p-5163', '5163', '無敵開獎機', 300),
      makeProduct('p-5175', '5175', '錢包滿滿', 100)
    ];

    localProducts = deepClone(initialProducts);
    localPos = [];
    localTxs = [];

    const now = Date.now() + suiteSeedRev * 1000;
    rawDocs.set('scratch_lottery_store/scratch_products_v1', {
      data: { payload: deepClone(initialProducts), rev: suiteSeedRev, ops: [], timestamp: now, updatedAt: new Date(now).toISOString(), clientId: 'seed' },
      version: 1
    });
    rawDocs.set('scratch_lottery_store/scratch_purchase_orders_v1', {
      data: { payload: [], timestamp: now, updatedAt: new Date(now).toISOString(), clientId: 'seed' },
      version: 1
    });
    rawDocs.set('scratch_lottery_store/scratch_inventory_tx_v1', {
      data: { payload: [], timestamp: now, updatedAt: new Date(now).toISOString(), clientId: 'seed' },
      version: 1
    });
    rawDocs.set('scratch_lottery_store/scratch_deleted_product_ids_v1', {
      data: { payload: [], timestamp: now, updatedAt: new Date(now).toISOString(), clientId: 'seed' },
      version: 1
    });

    registerProductStore({
      read: () => deepClone(localProducts),
      write: (list: any[]) => {
        localProducts = deepClone(list);
      },
      externalOps: () => []
    });

    // Establish Firestore baseline exactly as app startup does
    rememberCloudBase('products', initialProducts, 'firestore');
    rememberCloudBase('purchase_orders', [], 'firestore');
    rememberCloudBase('inventory_tx', [], 'firestore');
    await fetchCloudDataWithMeta('products', { ignoreLocalTimestamp: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    (globalThis as any).window = origWindow;
    globalThis.fetch = origFetch;
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  async function scanOneWholeBook(productId: string, seqNo: number, timeoutMs?: number) {
    const prod = localProducts.find(p => p.id === productId)!;
    const beforeBooks = prod.stockBranchC.books;
    prod.stockBranchC.books += 1;
    prod.currentStock = prod.stockBranchC.books * prod.ticketsPerBook;
    prod.updatedAt = new Date(Date.now() + seqNo * 1000).toISOString();

    const po = {
      id: `po-ch-${seqNo}`,
      poNumber: `PO-CH-20261216-${String(seqNo).padStart(3, '0')}`,
      targetStore: 'BRANCH_C',
      totalBooks: 1,
      totalFaceValue: prod.bookPrice,
      items: [{ productId: prod.id, gameNo: prod.gameNo, receivedBooks: 1 }],
      receivedAt: prod.updatedAt
    };
    const tx = {
      id: `tx-ch-${seqNo}`,
      type: 'PURCHASE_IN',
      docNo: po.poNumber,
      storeId: 'BRANCH_C',
      productId: prod.id,
      gameNo: prod.gameNo,
      qtyChangeBooks: 1,
      qtyChangeTickets: 0,
      balanceBooksAfter: prod.stockBranchC.books,
      balanceTicketsAfter: 0,
      timestamp: prod.updatedAt
    };
    localPos.unshift(po);
    localTxs.unshift(tx);

    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: [deepClone(prod)],
        scratch_purchase_orders_v1: [po],
        scratch_inventory_tx_v1: [tx]
      },
      stockDeltas: [
        {
          productId: prod.id,
          stockKey: 'stockBranchC',
          dBooks: 1,
          dLoose: 0,
          dOpened: 0,
          ticketsPerBook: prod.ticketsPerBook
        }
      ],
      saleId: tx.id,
      ...(timeoutMs ? { timeoutMs } : {}),
      snapshots: {
        products: deepClone(localProducts),
        purchase_orders: deepClone(localPos),
        inventory_tx: deepClone(localTxs)
      }
    });

    return { beforeBooks, afterBooks: prod.stockBranchC.books, txId: tx.id };
  }

  it('1. 彰化店連續建檔 20 本（5170×3、5166×2、5174×2、5163×2、5175×11）：每本精準 +1、不波及其他品項、總面值精準 NT$ 280,000', async () => {
    const plan: Array<{ id: string; count: number }> = [
      { id: 'p-5170', count: 3 },
      { id: 'p-5166', count: 2 },
      { id: 'p-5174', count: 2 },
      { id: 'p-5163', count: 2 },
      { id: 'p-5175', count: 11 }
    ];

    let seq = 0;
    const expected: Record<string, number> = {
      'p-5170': 0,
      'p-5166': 0,
      'p-5174': 0,
      'p-5163': 0,
      'p-5175': 0
    };

    for (const step of plan) {
      for (let i = 0; i < step.count; i++) {
        seq++;
        const { beforeBooks, afterBooks } = await scanOneWholeBook(step.id, seq);
        expect(beforeBooks).toBe(expected[step.id]);
        expected[step.id] += 1;
        expect(afterBooks).toBe(expected[step.id]);

        // 驗證每一掃完成後，本機畫面與雲端鏡像對全部 5 款商品皆 100% 一致（杜絕 5163 被 5175 波及暴增至 27 本）
        const cloudProds: any[] = rawDocs.get('scratch_lottery_store/scratch_products_v1')!.data.payload;
        for (const pid of Object.keys(expected)) {
          const lp = localProducts.find(p => p.id === pid)!;
          const cp = cloudProds.find(p => p.id === pid)!;
          expect(lp.stockBranchC.books).toBe(expected[pid]);
          expect(cp.stockBranchC.books).toBe(expected[pid]);
        }
      }
    }

    // 總本數 20 本、總面值 NT$ 280,000（絕非影片中的 96 本 / NT$ 1,540,000）
    const totalLocalBooks = localProducts.reduce((sum, p) => sum + p.stockBranchC.books, 0);
    const totalLocalFaceValue = localProducts.reduce((sum, p) => sum + p.stockBranchC.books * p.bookPrice, 0);
    expect(totalLocalBooks).toBe(20);
    expect(totalLocalFaceValue).toBe(280000);

    // 進貨交易不可無謂讀取 scratch_sales_v1（避免與他店 POS 結帳碰撞拖慢至 >4.5s）
    expect(readPathsInTx.some(p => p.includes('scratch_sales_v1'))).toBe(false);

    // 所有 20 筆建檔 opId 均已寫入 scratch_products_v1.ops[]
    const cloudOps: string[] = rawDocs.get('scratch_lottery_store/scratch_products_v1')!.data.ops || [];
    expect(cloudOps.length).toBe(20);
    expect(cloudOps).toContain('tx-ch-1');
    expect(cloudOps).toContain('tx-ch-20');
  });

  it('2. 本地逾時觸發後端備援且背景 Firestore 交易隨後晚到時，透過共享 opId 冪等去重絕不雙重入庫（1 本就是 1 本）', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-opid-dedup-'));
    tmpDirs.push(tmpDir);
    const sharedStore = createSharedCloudStore({
      dbFilePath: path.join(tmpDir, 'state.json'),
      firestoreAdapter: createAdapterOverSharedRawDocs()
    });

    // 讓前端 Firestore runTransaction 延遲 260ms，並設定本地逾時 120ms（模擬生產逾時觸發後端備援 + 背景交易晚到）
    txArtificialDelayMs = 260;

    let serverAtomicCalls = 0;
    globalThis.fetch = (async (url: any, init?: any) => {
      if (String(url).includes('/api/sync/atomic-transaction')) {
        serverAtomicCalls++;
        const body = JSON.parse(String(init?.body || '{}'));
        const res = await sharedStore.executeAtomicMutation({
          upserts: body.upserts,
          replacements: body.replacements,
          deletes: body.deletes,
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
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any;

    try {
      await scanOneWholeBook('p-5175', 101, 120);
      // 確認確實觸發了後端備援
      expect(serverAtomicCalls).toBe(1);

      // 等待背景未取消的前端 Firestore 交易也跑完（模擬晚到提交／重試）
      await new Promise(r => setTimeout(r, 450));

      // 模擬雲端 onSnapshot 推播回到前端
      const cloudDoc = rawDocs.get('scratch_lottery_store/scratch_products_v1')!;
      const cloud5175 = cloudDoc.data.payload.find((p: any) => p.id === 'p-5175');
      const local5175 = localProducts.find(p => p.id === 'p-5175');

      // 前後端共享同一個 opId (`tx-ch-101`)：後端寫入後，晚到的前端交易偵測到 ops 已含 tx-ch-101 直接冪等跳過！
      expect(cloudDoc.data.ops).toContain('tx-ch-101');
      expect(cloud5175.stockBranchC.books).toBe(1);
      expect(local5175.stockBranchC.books).toBe(1);

      // 恢復正常速度再連續建檔 5 本，驗證總數精準為 6 本
      txArtificialDelayMs = 0;
      for (let i = 102; i <= 106; i++) {
        await scanOneWholeBook('p-5175', i);
      }
      const finalCloud5175 = rawDocs
        .get('scratch_lottery_store/scratch_products_v1')!
        .data.payload.find((p: any) => p.id === 'p-5175');
      const finalLocal5175 = localProducts.find(p => p.id === 'p-5175');
      expect(finalCloud5175.stockBranchC.books).toBe(6);
      expect(finalLocal5175.stockBranchC.books).toBe(6);
    } finally {
      txArtificialDelayMs = 0;
    }
  }, 15000);

  it('3. 連續建檔 25 本並於每筆交錯觸發 onSnapshot 推播與他店併發異動：兩店庫存皆 100% 精準零疊加、零遺失', async () => {
    const unsub = listenCloudData<any[]>('products', (remotePayload: any[]) => {
      if (Array.isArray(remotePayload)) {
        localProducts = deepClone(remotePayload);
      }
    });

    try {
      for (let i = 1; i <= 25; i++) {
        await scanOneWholeBook('p-5175', 200 + i);

        // 模擬每 5 筆就有朝富店 (BRANCH_A) 在另一台收銀機同時進貨 1 本並經 onSnapshot 推播過來
        if (i % 5 === 0) {
          const rec = rawDocs.get('scratch_lottery_store/scratch_products_v1')!;
          const nextPayload = deepClone(rec.data.payload);
          const p5175 = nextPayload.find((p: any) => p.id === 'p-5175');
          p5175.stockBranchA.books += 1;
          p5175.currentStock = (p5175.stockBranchA.books + p5175.stockBranchC.books) * 100;
          rawDocs.set('scratch_lottery_store/scratch_products_v1', {
            data: {
              ...rec.data,
              payload: nextPayload,
              rev: Number(rec.data.rev || 0) + 1,
              timestamp: Date.now() + 5000 + i * 100,
              clientId: 'other-branch-terminal'
            },
            version: rec.version + 1
          });
        }
        emitSnapshot('scratch_lottery_store/scratch_products_v1');
      }

      const cloud5175 = rawDocs
        .get('scratch_lottery_store/scratch_products_v1')!
        .data.payload.find((p: any) => p.id === 'p-5175');
      const local5175 = localProducts.find(p => p.id === 'p-5175');

      expect(cloud5175.stockBranchC.books).toBe(25);
      expect(local5175.stockBranchC.books).toBe(25);
      expect(cloud5175.stockBranchA.books).toBe(5);
      expect(local5175.stockBranchA.books).toBe(5);
    } finally {
      unsub();
    }
  });
});
