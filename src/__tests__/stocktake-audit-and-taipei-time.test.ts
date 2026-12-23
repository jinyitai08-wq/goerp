import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  taipeiOffsetIso,
  formatTaipeiDateTime,
  formatTaipeiTimeOnly,
  parseTaipeiTimestampMs,
  toTaipeiDate,
  taipeiTodayYmd
} from '../utils/taipeiTime';

// 隔離瀏覽器記憶體儲存與雲端同步，避免測試連線外部正式 Firestore
class LocalMemStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  get length(): number {
    return this.store.size;
  }
}

const memLs = new LocalMemStorage();
const memSs = new LocalMemStorage();
(globalThis as any).localStorage = memLs;
(globalThis as any).sessionStorage = memSs;
if (typeof (globalThis as any).window === 'undefined') {
  (globalThis as any).window = {
    location: { origin: 'http://localhost:3000', href: 'http://localhost:3000/', hostname: 'localhost' },
    localStorage: memLs,
    sessionStorage: memSs,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    setTimeout,
    clearTimeout,
    navigator: { onLine: true, userAgent: 'vitest' }
  };
}

vi.mock('../services/cloudSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/cloudSync')>();
  return {
    ...actual,
    saveCloudData: vi.fn(),
    saveCloudDataImmediate: vi.fn().mockResolvedValue(true),
    fetchCloudData: vi.fn().mockResolvedValue(null),
    fetchCloudDataWithMeta: vi.fn().mockResolvedValue({ payload: null, updatedAt: 0, source: 'none' }),
    upsertCloudDocumentItem: vi.fn().mockResolvedValue(true),
    deleteCloudDocumentItem: vi.fn().mockResolvedValue(true),
    executeAtomicCloudMutation: vi.fn().mockResolvedValue(true),
    clearAllCloudCollectionsImmediate: vi.fn().mockResolvedValue(true),
    subscribeAllCloudCollections: vi.fn().mockReturnValue(() => {})
  };
});

import { api, STORAGE_KEYS } from '../services/api';
import { INITIAL_SCRATCH_PRODUCTS, INITIAL_USER_ACCOUNTS } from '../utils/scratchData';

describe('台灣時間 (Asia/Taipei, UTC+8) 時區對齊與格式化', () => {
  it('UTC 跨日凌晨時間 (23:45Z) 正確轉換為隔日台灣時間 (07:45+08:00) 且 epoch 毫秒不失真', () => {
    const utcLateNight = new Date('2026-12-01T23:45:12.345Z');
    const offsetIso = taipeiOffsetIso(utcLateNight);
    expect(offsetIso).toBe('2026-12-02T07:45:12.345+08:00');
    expect(Date.parse(offsetIso)).toBe(utcLateNight.getTime());
    expect(taipeiTodayYmd(utcLateNight)).toBe('2026-12-02');
    expect(toTaipeiDate('2026-12-01T23:45:12.345Z')).toBe('2026-12-02');
    expect(formatTaipeiDateTime('2026-12-01T23:45:12.345Z', true)).toBe('2026-12-02 07:45:12');
    expect(formatTaipeiDateTime('2026-12-01T23:45:12.345Z', false)).toBe('2026-12-02 07:45');
    expect(formatTaipeiTimeOnly(utcLateNight)).toBe('07:45:12');
  });

  it('無時區標記之本地字串預設視為台灣時間 UTC+8，不會二次加 8 小時', () => {
    expect(formatTaipeiDateTime('2026-12-02 15:20:09', true)).toBe('2026-12-02 15:20:09');
    expect(formatTaipeiDateTime('2026-12-02 15:20', false)).toBe('2026-12-02 15:20');
    const msLocal = parseTaipeiTimestampMs('2026-12-02 15:20:09');
    const msIso = Date.parse('2026-12-02T15:20:09+08:00');
    expect(msLocal).toBe(msIso);
  });
});

describe('scratch_stocktake_v1 與即時庫存差異稽核及一鍵修正寫入 scratch_audit_logs_v1', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('scratch_wms_data_version_v10', 'clean_empty_v10');

    const adminAcc = INITIAL_USER_ACCOUNTS.find(a => a.role === 'admin' || a.role === 'hq_admin') || INITIAL_USER_ACCOUNTS[0];
    const clerkAcc = {
      ...INITIAL_USER_ACCOUNTS[0],
      id: 'clerk-test',
      username: 'clerk-cf',
      email: 'clerk-cf@jyt-aiems.com',
      name: '測試店員',
      role: 'clerk' as const,
      storeId: 'BRANCH_A' as const,
      storeName: '朝富店',
      permissions: {
        canConfigureBackend: false,
        canCreatePO: false,
        canReceivePO: false,
        canDispatchTransfer: false,
        canReceiveTransfer: false,
        canPOSSale: true,
        canStocktake: true,
        canManageAccounts: false,
        canViewReports: false,
        canDeleteRecords: false,
        canViewCostAndProfit: false
      }
    };
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify([...INITIAL_USER_ACCOUNTS, clerkAcc]));
    await api.setCurrentUser(adminAcc.id);

    const seededProducts = JSON.parse(JSON.stringify(INITIAL_SCRATCH_PRODUCTS.slice(0, 2)));
    seededProducts[0].stockHQ = { books: 5, looseTickets: 10 };
    seededProducts[0].stockBranchC = { books: 2, looseTickets: 0 };
    seededProducts[0].stockBranchA = { books: 6, looseTickets: 25 };
    seededProducts[0].stockBranchB = { books: 1, looseTickets: 0 };

    seededProducts[1].stockHQ = { books: 3, looseTickets: 0 };
    seededProducts[1].stockBranchC = { books: 0, looseTickets: 0 };
    seededProducts[1].stockBranchA = { books: 4, looseTickets: 5 };
    seededProducts[1].stockBranchB = { books: 0, looseTickets: 0 };

    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(seededProducts));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));
  });

  it('可精準檢視 scratch_stocktake_v1 與即時庫存之差異（支援 Session 與扁平結構）並執行一鍵修正寫入 scratch_audit_logs_v1', async () => {
    const products = await api.getProducts();
    expect(products.length).toBeGreaterThanOrEqual(2);
    const p0 = products.find(p => p.id === INITIAL_SCRATCH_PRODUCTS[0].id)!;
    const p1 = products.find(p => p.id === INITIAL_SCRATCH_PRODUCTS[1].id)!;

    // 模擬 scratch_stocktake_v1 內有一筆朝富店 Session（p0 實盤少 1 本、多 5 張；p1 帳實完全相符）
    localStorage.setItem(
      STORAGE_KEYS.STOCKTAKE,
      JSON.stringify([
        {
          id: 'stk-cf-test-1',
          sessionNumber: 'STK-CF-20261202-0001',
          storeId: 'BRANCH_A',
          storeName: '朝富店',
          createdAt: '2026-12-02T14:10:00.000+08:00',
          updatedAt: '2026-12-02T14:10:00.000+08:00',
          operator: '朝富店店長',
          status: 'in_progress',
          type: 'open',
          items: [
            {
              productId: p0.id,
              gameNo: p0.gameNo,
              name: p0.name,
              denomination: p0.denomination,
              ticketsPerBook: p0.ticketsPerBook,
              barcode: p0.barcode,
              systemBooks: 6,
              actualBooks: 5,
              systemLoose: 25,
              actualLoose: 30,
              varianceBooks: -1,
              varianceLoose: 5,
              status: 'short'
            },
            {
              productId: p1.id,
              gameNo: p1.gameNo,
              name: p1.name,
              denomination: p1.denomination,
              ticketsPerBook: p1.ticketsPerBook,
              barcode: p1.barcode,
              systemBooks: 4,
              actualBooks: 4,
              systemLoose: 5,
              actualLoose: 5,
              varianceBooks: 0,
              varianceLoose: 0,
              status: 'matched'
            }
          ]
        }
      ])
    );

    const beforeReport = await api.auditStocktakeVsLiveInventory({
      storeId: 'BRANCH_A',
      forcePullCloud: false
    });

    expect(beforeReport.mismatchCount).toBe(1);
    expect(beforeReport.matchedCount).toBe(1);
    expect(beforeReport.unrecordedCount).toBe(products.length - 2);

    const mismatchRow = beforeReport.items.find(i => i.productId === p0.id)!;
    expect(mismatchRow.status).toBe('MISMATCH');
    expect(mismatchRow.diffBooks).toBe(-1);
    expect(mismatchRow.diffLoose).toBe(5);
    const expectedDiffTickets = -1 * p0.ticketsPerBook + 5;
    expect(mismatchRow.diffTotalTickets).toBe(expectedDiffTickets);
    expect(mismatchRow.diffFaceAmount).toBe(expectedDiffTickets * p0.denomination);
    expect(mismatchRow.stocktakeUpdatedAt).toBe('2026-12-02 14:10:00');

    // 執行一鍵修正（以 scratch_stocktake_v1 實盤為準修正即時庫存，並寫入 scratch_audit_logs_v1）
    const reconRes = await api.reconcileStocktakeDiscrepancies({
      storeId: 'BRANCH_A',
      direction: 'APPLY_STOCKTAKE_TO_LIVE',
      reasonNote: '朝富店下午例行盤點一鍵修正測試'
    });

    expect(reconRes.ok).toBe(true);
    expect(reconRes.reconciledCount).toBe(1);
    expect(reconRes.auditLog).toBeDefined();

    // 驗證即時庫存已更新為實盤 5 本 + 30 張
    const updatedProducts = await api.getProducts();
    const updatedP0 = updatedProducts.find(p => p.id === p0.id)!;
    expect(updatedP0.stockBranchA.books).toBe(5);
    expect(updatedP0.stockBranchA.looseTickets).toBe(30);

    // 再次執行稽核比對，確認差異歸零 (mismatchCount === 0)
    const afterReport = await api.auditStocktakeVsLiveInventory({
      storeId: 'BRANCH_A',
      forcePullCloud: false
    });
    expect(afterReport.mismatchCount).toBe(0);
    expect(afterReport.matchedCount).toBe(2);

    // 驗證修正紀錄已完整寫入 scratch_audit_logs_v1 且時間對齊台灣時間 (+08:00)
    const storedLogsRaw = JSON.parse(localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS) || '[]');
    expect(storedLogsRaw.length).toBeGreaterThanOrEqual(1);
    const reconLog = storedLogsRaw.find((l: any) => l.targetDocId === reconRes.reconcileDocNo);
    expect(reconLog).toBeDefined();
    expect(reconLog.module).toBe('STOCKTAKE_ADJ');
    expect(reconLog.timestamp.endsWith('+08:00')).toBe(true);
    expect(reconLog.dateFormatted).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(reconLog.detailsBefore).toContain('6本+25張');
    expect(reconLog.detailsAfter).toContain('5本+30張');
    expect(reconLog.hashChecksum).toContain('sha256:');
  });

  it('店員帳號 (clerk) 嘗試執行一鍵修正時會被 RBAC 權限阻擋', async () => {
    await api.setCurrentUser('clerk-test');

    await expect(
      api.reconcileStocktakeDiscrepancies({ storeId: 'BRANCH_A' })
    ).rejects.toThrow(/RBAC/);
  });
});
