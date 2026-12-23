/**
 * 10 台 POS 同時結帳模擬（隔離環境，不連正式 Firebase）
 * - 每台終端機 = 獨立的 api/cloudSync 模組實例 + 獨立 localStorage/sessionStorage + 獨立 CLIENT_INSTANCE_ID
 * - 共用一個記憶體版 Firestore（具備 merge set / writeBatch / runTransaction 樂觀鎖 / onSnapshot 與網路延遲）
 */
import { describe, it, expect, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';

// ---------- 每台終端機獨立的瀏覽器儲存 ----------
class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
  key(i: number) { return Array.from(this.m.keys())[i] ?? null; }
  get length() { return this.m.size; }
}
type Ctx = { name: string; ls: MemStorage; ss: MemStorage };
const als: AsyncLocalStorage<Ctx> = ((globalThis as any).__simAls ||= new AsyncLocalStorage<Ctx>());
const fallback: Ctx = { name: 'boot', ls: new MemStorage(), ss: new MemStorage() };
const cur = () => als.getStore() || fallback;
const storageProxy = (pick: (c: Ctx) => MemStorage) =>
  new Proxy({}, {
    get(_t, p) {
      const s: any = pick(cur());
      const v = s[p as any];
      return typeof v === 'function' ? v.bind(s) : v;
    }
  }) as Storage;
(globalThis as any).localStorage = storageProxy(c => c.ls);
(globalThis as any).sessionStorage = storageProxy(c => c.ss);
const noop = () => {};
(globalThis as any).window = {
  location: { origin: 'http://sim.test', href: 'http://sim.test/', hostname: 'sim.test' },
  localStorage: (globalThis as any).localStorage,
  sessionStorage: (globalThis as any).sessionStorage,
  addEventListener: noop,
  removeEventListener: noop,
  dispatchEvent: () => true,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: noop,
  navigator: { onLine: true, userAgent: 'sim' }
};

// ---------- 記憶體版 Firestore（全終端共用） ----------
const delay = (min: number, max: number) => new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
type Rec = { data: any; v: number };
const FS: { docs: Map<string, Rec>; listeners: Map<string, Set<(s: any) => void>>; writes: number; txRetries: number; maxAttempts?: number } =
  ((globalThis as any).__simFs ||= { docs: new Map(), listeners: new Map(), writes: 0, txRetries: 0 });
const clone = (x: any) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isPlain = (x: any) => x && typeof x === 'object' && !Array.isArray(x);
function deepMerge(base: any, inc: any) {
  const out = isPlain(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(inc || {})) out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : clone(v);
  return out;
}
const snap = (path: string) => {
  const r = FS.docs.get(path);
  return { id: path.split('/').pop(), exists: () => !!r, data: () => clone(r?.data), metadata: { fromCache: false, hasPendingWrites: false } };
};
function applyWrite(path: string, data: any, merge: boolean) {
  const r = FS.docs.get(path);
  FS.docs.set(path, { data: merge && r ? deepMerge(r.data, data) : clone(data), v: (r?.v || 0) + 1 });
  FS.writes++;
  for (const l of FS.listeners.get(path) || []) setTimeout(() => l(snap(path)), 15 + Math.random() * 40);
}

vi.mock('firebase/firestore', () => {
  const FS = (globalThis as any).__simFs;
  const als = (globalThis as any).__simAls;
  const delay = (min: number, max: number) => new Promise(r => setTimeout(r, min + Math.random() * (max - min)));
  const clone = (x: any) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const isPlain = (x: any): x is Record<string, any> => Boolean(x && typeof x === 'object' && !Array.isArray(x));
  const isInc = (x: any): x is { __fsIncrement: number } => isPlain(x) && typeof x.__fsIncrement === 'number';
  const resolveFresh = (inc: any): any => {
    if (isInc(inc)) return inc.__fsIncrement;
    if (!isPlain(inc)) return clone(inc);
    const out: any = {};
    for (const [k, v] of Object.entries(inc)) out[k] = resolveFresh(v);
    return out;
  };
  const deepMerge = (base: any, inc: any): any => {
    const out = isPlain(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(inc || {})) {
      if (isInc(v)) {
        out[k] = (typeof out[k] === 'number' ? out[k] : 0) + v.__fsIncrement;
      } else {
        out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : resolveFresh(v);
      }
    }
    return out;
  };
  const snap = (path: string) => {
    const r = FS.docs.get(path);
    return { id: path.split('/').pop(), exists: () => !!r, data: () => clone(r?.data), metadata: { fromCache: false, hasPendingWrites: false } };
  };
  const applyWrite = (path: string, data: any, merge: boolean) => {
    const r = FS.docs.get(path);
    FS.docs.set(path, { data: merge && r ? deepMerge(r.data, data) : resolveFresh(data), v: (r?.v || 0) + 1 });
    FS.writes++;
    for (const l of FS.listeners.get(path) || []) setTimeout(() => l(snap(path)), 15 + Math.random() * 40);
  };
  const doc = (_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id });
  const increment = (n: number) => ({ __fsIncrement: Number(n) || 0 });
  return {
    doc,
    increment,
    getDoc: async (ref: any) => { await delay(5, 25); return snap(ref.path); },
    getDocFromServer: async (ref: any) => { await delay(5, 25); return snap(ref.path); },
    setDoc: async (ref: any, data: any, opt?: any) => { await delay(10, 40); applyWrite(ref.path, data, !!opt?.merge); },
    updateDoc: async (ref: any, data: any) => { await delay(10, 40); applyWrite(ref.path, data, true); },
    deleteDoc: async (ref: any) => { await delay(10, 40); FS.docs.delete(ref.path); },
    writeBatch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => { const d = clone(data); ops.push(() => applyWrite(ref.path, d, !!opt?.merge)); },
        update: (ref: any, data: any) => { const d = clone(data); ops.push(() => applyWrite(ref.path, d, true)); },
        delete: (ref: any) => { ops.push(() => FS.docs.delete(ref.path)); },
        commit: async () => { await delay(10, 40); ops.forEach(o => o()); }
      };
    },
    runTransaction: async (_db: any, fn: (tx: any) => Promise<any>) => {
      for (let attempt = 0; attempt < (FS.maxAttempts || 25); attempt++) {
        const reads = new Map<string, number>();
        const ops: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => { await delay(5, 25); reads.set(ref.path, FS.docs.get(ref.path)?.v || 0); return snap(ref.path); },
          set: (ref: any, data: any, opt?: any) => { const d = clone(data); ops.push(() => applyWrite(ref.path, d, !!opt?.merge)); return tx; },
          update: (ref: any, data: any) => { const d = clone(data); ops.push(() => applyWrite(ref.path, d, true)); return tx; },
          delete: (ref: any) => { ops.push(() => FS.docs.delete(ref.path)); return tx; }
        };
        const result = await fn(tx);
        await delay(5, 25);
        let conflict = false;
        for (const [p, v] of reads) if ((FS.docs.get(p)?.v || 0) !== v) conflict = true;
        if (!conflict) { ops.forEach(o => o()); return result; }
        FS.txRetries++;
        await delay(5, 30);
      }
      throw Object.assign(new Error('aborted: too much contention'), { code: 'aborted' });
    },
    onSnapshot: (ref: any, next: (s: any) => void) => {
      const ctx = als.getStore();
      const cb = (s: any) => (ctx ? als.run(ctx, () => next(s)) : next(s));
      if (!FS.listeners.has(ref.path)) FS.listeners.set(ref.path, new Set());
      FS.listeners.get(ref.path).add(cb);
      if (FS.docs.has(ref.path)) setTimeout(() => cb(snap(ref.path)), 10);
      return () => FS.listeners.get(ref.path)?.delete(cb);
    },
    disableNetwork: async () => {},
    enableNetwork: async () => {},
    initializeFirestore: () => ({}),
    getFirestore: () => ({}),
    persistentLocalCache: () => ({}),
    persistentMultipleTabManager: () => ({}),
    setLogLevel: () => {},
    collection: () => ({}),
    query: () => ({}),
    where: () => ({}),
    getDocs: async () => ({ docs: [], empty: true, forEach: () => {} })
  };
});
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: null }), onAuthStateChanged: () => () => {}, signInAnonymously: async () => ({}) }));
vi.mock('../services/firebase', () => ({ default: {}, db: {}, app: {} }));

// 讓 cloudSync 認為「非測試環境」→ 真的走 Firestore 路徑
delete (process.env as any).VITEST;

type Terminal = { name: string; ctx: Ctx; api: any; cs: any; run: <T>(fn: () => Promise<T> | T) => Promise<T> };
async function makeTerminals(n: number, seedFrom: Terminal): Promise<Terminal[]> {
  const out: Terminal[] = [];
  for (let i = 0; i < n; i++) out.push(await makeTerminal(`POS-${i + 1}`, seedFrom));
  const ids = new Set(out.map(t => t.cs.CLIENT_INSTANCE_ID));
  expect(ids.size).toBe(n); // 每台終端機必須是獨立模組實例
  return out;
}
async function makeTerminal(name: string, seedFrom?: Terminal): Promise<Terminal> {
  const ctx: Ctx = { name, ls: new MemStorage(), ss: new MemStorage() };
  if (seedFrom) for (const [k, v] of seedFrom.ctx.ls.m) ctx.ls.m.set(k, v);
  return als.run(ctx, async () => {
    vi.resetModules();
    const apiMod = await import('../services/api');
    const cs = await import('../services/cloudSync');
    cs.setServerlessFirestoreOnlyMode(true);
    apiMod.api.subscribeRemoteCloudUpdates(() => {});
    return { name, ctx, api: apiMod.api, cs, run: (fn: any) => als.run(ctx, fn) };
  });
}

const cloudPayload = (key: string) => FS.docs.get(`scratch_lottery_store/${key}`)?.data?.payload;
const stockA = (list: any[], id: string) => {
  const p = (list || []).find((x: any) => x.id === id);
  const tpb = Number(p?.ticketsPerBook || 100);
  return p ? Number(p.stockBranchA?.books || 0) * tpb + Number(p.stockBranchA?.looseTickets || 0) : NaN;
};

async function setupStore(nProducts: number, ticketsEach: number) {
  FS.docs.clear(); FS.listeners.clear(); FS.writes = 0; FS.txRetries = 0; FS.maxAttempts = 25;
  const t0 = await makeTerminal('T0');
  const prods: any[] = [];
  await t0.run(async () => {
    for (let i = 0; i < nProducts; i++) {
      const gameNo = String(5301 + i);
      const p = await t0.api.createProduct({ name: `模擬彩券${gameNo}`, denomination: 100, gameNo, barcode: `${gameNo}01-001`, ticketsPerBook: 100, status: 'active' });
      const tickets = Array.from({ length: ticketsEach }, (_, j) => ({ ticketBarcode: `${gameNo}0${i}-${String(j + 1).padStart(3, '0')}`, productId: p.id, qty: 1 }));
      const r = await t0.api.inboundLooseTickets({ storeId: 'BRANCH_A', operatorName: '模擬入庫', tickets });
      expect(r.ok).toBe(true);
      prods.push({ ...p, tickets: tickets.map(t => t.ticketBarcode), bookSerial: `${gameNo}0${i}` });
    }
  });
  await delay(600, 700); // 等待 T0 的雲端寫入全部完成
  return { t0, prods };
}

function saleItem(p: any, ticket: string) {
  return {
    productId: p.id, gameNo: p.gameNo, name: p.name, denomination: 100, barcode: ticket,
    saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100,
    bookSerial: p.bookSerial, ticketSerial: ticket, ticketSerials: [ticket]
  };
}

describe('10 台 POS 同時結帳（同一門市 BRANCH_A）', () => {
  it('情境 A：10 台同時各賣 1 張「同一款」彩券 → 雲端庫存應少 10 張、銷售單應有 10 張', async () => {
    const { t0, prods } = await setupStore(1, 30);
    const p = prods[0];
    const before = stockA(cloudPayload('scratch_products_v1') || cloudPayload('products'), p.id);
    const terms = await makeTerminals(10, t0);
    await delay(300, 350);

    const results = await Promise.all(terms.map((t, i) => t.run(() =>
      t.api.createSale({ storeId: 'BRANCH_A', cashier: t.name, workstationId: t.name, items: [saleItem(p, p.tickets[i])] })
    )));
    await delay(2500, 2600);

    const okCount = results.filter((r: any) => r.ok).length;
    const cloudProducts = cloudPayload('scratch_products_v1');
    const cloudSales = (cloudPayload('scratch_sales_v1') || []).filter((s: any) => s.storeId === 'BRANCH_A');
    const after = stockA(cloudProducts, p.id);
    const localStocks = terms.map(t => stockA(JSON.parse(t.ctx.ls.getItem('scratch_wms_products') || '[]'), p.id));
    const report = { okCount, before, after, deducted: before - after, cloudSales: cloudSales.length, localStocks, fsWrites: FS.writes, txRetries: FS.txRetries, errors: results.filter((r: any) => !r.ok).map((r: any) => r.message) };
    console.log('[情境A]', JSON.stringify(report));
    console.log('[debug listeners]', JSON.stringify(Array.from(FS.listeners.entries()).map(([k, v]) => [k, v.size])));
    (globalThis as any).__simReportA = report;

    expect(okCount).toBe(10);
    expect(before - after).toBe(10);
    expect(cloudSales.length).toBe(10);
    for (const s of localStocks) expect(s).toBe(after);
  }, 30000);

  it('情境 B：10 台同時賣「5 款不同」彩券（每款 2 台）→ 每款雲端庫存都應少 2 張', async () => {
    const { t0, prods } = await setupStore(5, 10);
    const before = prods.map(p => stockA(cloudPayload('scratch_products_v1'), p.id));
    const terms = await makeTerminals(10, t0);
    await delay(300, 350);

    const results = await Promise.all(terms.map((t, i) => {
      const p = prods[i % 5];
      return t.run(() => t.api.createSale({ storeId: 'BRANCH_A', cashier: t.name, workstationId: t.name, items: [saleItem(p, p.tickets[Math.floor(i / 5)])] }));
    }));
    await delay(2500, 2600);

    const cloudProducts = cloudPayload('scratch_products_v1');
    const after = prods.map(p => stockA(cloudProducts, p.id));
    const deducted = before.map((b, i) => b - after[i]);
    const cloudSales = (cloudPayload('scratch_sales_v1') || []).filter((s: any) => s.storeId === 'BRANCH_A');
    const report = { ok: results.filter((r: any) => r.ok).length, before, after, deducted, cloudSales: cloudSales.length, fsWrites: FS.writes, txRetries: FS.txRetries };
    console.log('[情境B]', JSON.stringify(report));

    expect(results.every((r: any) => r.ok)).toBe(true);
    expect(deducted).toEqual([2, 2, 2, 2, 2]);
    expect(cloudSales.length).toBe(10);
  }, 30000);

  it('情境 C：2 台同時刷「同一張」彩券 → 只能有 1 台成交', async () => {
    const { t0, prods } = await setupStore(1, 5);
    const p = prods[0];
    const terms = await makeTerminals(2, t0);
    await delay(300, 350);
    const results = await Promise.all(terms.map(t => t.run(() =>
      t.api.createSale({ storeId: 'BRANCH_A', cashier: t.name, workstationId: t.name, items: [saleItem(p, p.tickets[0])] })
    )));
    await delay(1500, 1600);
    const okCount = results.filter((r: any) => r.ok).length;
    console.log('[情境C]', JSON.stringify({ okCount, msgs: results.map((r: any) => r.message) }));
    expect(okCount).toBe(1);
  }, 30000);

  it('情境 D：Firestore 交易只重試 5 次（與正式 SDK 相同）→ 搶不到的收銀台先本機成交、排入待傳佇列，之後自動補送，雲端最終仍正確', async () => {
    const { t0, prods } = await setupStore(1, 30);
    const p = prods[0];
    const before = stockA(cloudPayload('scratch_products_v1'), p.id);
    const terms = await makeTerminals(10, t0);
    await delay(300, 350);
    FS.maxAttempts = 5;
    const results = await Promise.all(terms.map((t, i) => t.run(() =>
      t.api.createSale({ storeId: 'BRANCH_A', cashier: t.name, workstationId: t.name, items: [saleItem(p, p.tickets[i])] })
    )));
    const queued = terms.map(t => JSON.parse(t.ctx.ls.getItem('scratch_wms_sale_cloud_outbox_v1') || '[]').length);
    await delay(16000, 16500); // 待傳佇列 3 秒後補送，失敗再 10 秒後重試
    const after = stockA(cloudPayload('scratch_products_v1'), p.id);
    const cloudSales = (cloudPayload('scratch_sales_v1') || []).filter((s: any) => s.storeId === 'BRANCH_A');
    const queuedAfter = terms.map(t => JSON.parse(t.ctx.ls.getItem('scratch_wms_sale_cloud_outbox_v1') || '[]').length);
    console.log('[情境D]', JSON.stringify({ ok: results.filter((r: any) => r.ok).length, queuedAtSale: queued.reduce((a, b) => a + b, 0), queuedAfter: queuedAfter.reduce((a, b) => a + b, 0), before, after, cloudSales: cloudSales.length, txRetries: FS.txRetries }));
    expect(results.every((r: any) => r.ok)).toBe(true);
    expect(before - after).toBe(10);
    expect(cloudSales.length).toBe(10);
    expect(queuedAfter.reduce((a, b) => a + b, 0)).toBe(0);
  }, 60000);
});
