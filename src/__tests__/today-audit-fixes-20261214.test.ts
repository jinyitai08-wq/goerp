import { describe, it, expect, beforeEach, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// Node / Vitest 環境模擬 LocalStorage 與 SessionStorage
if (typeof globalThis.localStorage === 'undefined' || !globalThis.localStorage.getItem) {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; }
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
    get length() { return sStore.size; }
  } as Storage;
}

import { normalizeDataMatrixServerSide } from '../../server';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';
import { mapStoreIdToStorePlace } from '../utils/webSerial';
import { threeWayMergeProduct } from '../services/cloudSync';
import { createSharedCloudStore } from '../server/sharedCloudStore';
import { api, STORAGE_KEYS } from '../services/api';
import { setSessionUserId } from '../services/auth';
import { INITIAL_USER_ACCOUNTS } from '../utils/scratchData';
import { ScratchProduct } from '../types';

describe('2026-12-14 系統稽核檢出異常修復回歸測試', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
  });

  it('1. 後端與前端 DataMatrix 解析器正確解析 10 碼前導零與 11 碼冗餘雙零掃碼（含今日 4 筆實測條碼）', () => {
    // 今日 4 筆實際掃碼：0005517045, 0038460070, 0024670005, 00019190094
    expect(normalizeDataMatrixServerSide('0024670005')).toMatchObject({
      standardTicketCode: '024670-005',
      bookSerial: '024670',
      ticketNo: '005'
    });
    expect(normalizeDataMatrixServerSide('0038460070')).toMatchObject({
      standardTicketCode: '038460-070',
      bookSerial: '038460',
      ticketNo: '070'
    });
    expect(normalizeDataMatrixServerSide('0005517045')).toMatchObject({
      standardTicketCode: '005517-045',
      bookSerial: '005517',
      ticketNo: '045'
    });
    expect(normalizeDataMatrixServerSide('00019190094')).toMatchObject({
      standardTicketCode: '019190-094',
      bookSerial: '019190',
      ticketNo: '094'
    });
    // 11 碼但末 3 碼超出合法票號範圍 (001~100) 不得誤判
    expect(normalizeDataMatrixServerSide('00019190999').bookSerial).toBeUndefined();

    const parsed11 = parseTaiwanLotteryBarcode('00019190094');
    expect(parsed11.isComplete).toBe(true);
    expect(parsed11.format).toBe('datamatrix_f6800');
    expect(parsed11.bookSerial).toBe('019190');
    expect(parsed11.ticketNoString).toBe('094');
    expect(parsed11.standardTicketCode).toBe('019190-094');

    const invalid11 = parseTaiwanLotteryBarcode('00019190999');
    expect(invalid11.isComplete).toBe(false);
  });

  it('2. threeWayMergeProduct 三方合併庫存後永遠重算 currentStock，絕不殘留舊總張數', () => {
    const base = {
      id: 'prod-5170',
      gameNo: '5170',
      name: '金骰子',
      ticketsPerBook: 100,
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 5, looseTickets: 95 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      currentStock: 595,
      updatedAt: '2026-12-14T08:00:00+08:00'
    };
    // 另一台收銀機已先在雲端賣掉 5 張（變成 5 本 90 張，假設雲端原本殘留舊 currentStock: 600）
    const remote = {
      ...base,
      stockBranchA: { books: 5, looseTickets: 90 },
      currentStock: 600,
      updatedAt: '2026-12-14T09:00:00+08:00'
    };
    // 本機也賣掉 4 張（相對於 base 5 本 95 張 -> 5 本 91 張）
    const local = {
      ...base,
      stockBranchA: { books: 5, looseTickets: 91 },
      currentStock: 600, // 故意帶入未更新的舊 currentStock 測試防呆
      updatedAt: '2026-12-14T09:01:00+08:00'
    };

    const conflicts: string[] = [];
    const merged = threeWayMergeProduct(remote, base, local, conflicts);
    expect(conflicts).toHaveLength(0);
    expect(merged.stockBranchA).toEqual({ books: 5, looseTickets: 86 });
    expect(merged.currentStock).toBe(586);
  });

  it('3. POS 銷售結帳即時更新 currentStock、保留真實工作站 workstationId，且清帳稽核日誌附帶 targetDocId', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5170: ScratchProduct = {
      id: 'scratch-100-5170',
      gameNo: '5170',
      name: '金骰子',
      denomination: 100,
      ticketsPerBook: 100,
      bookPrice: 10000,
      commissionRate: 0.1,
      costPerBook: 9000,
      barcode: '024670-001',
      barcodePrefix: '024670',
      qrFormat: 'GAME=5170;PACK=024670;TICKET=001;DENOM=100;TICKETS=100;',
      winRate: 30,
      topPrize: '50萬元',
      topPrizeCount: 5,
      status: 'active',
      publishDate: '2026-01-15',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 5, looseTickets: 90 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: 1,
      primaryBin: 'A-01',
      currentStock: 590,
      openedBooksCount: 1,
      updatedAt: '2026-12-14T08:00:00+08:00'
    };
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5170]));
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.SOLD_TICKETS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));

    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      paymentMethod: 'cash',
      workstationId: 'WS-4327',
      items: [
        {
          productId: prod5170.id,
          saleType: 'ticket',
          qty: 4,
          barcode: '024670-005',
          bookSerial: '024670'
        }
      ]
    });

    expect(saleRes.ok).toBe(true);
    expect(saleRes.sale?.workstationId).toBe('WS-4327');

    const storedProds: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS) || '[]');
    expect(storedProds[0].stockBranchA).toEqual({ books: 5, looseTickets: 86 });
    expect(storedProds[0].currentStock).toBe(586);
    expect(storedProds[0].updatedAt).toMatch(/\+08:00$/);

    // 驗證工作站門市對照函式
    expect(mapStoreIdToStorePlace('BRANCH_A')).toBe('朝富店');
    expect(mapStoreIdToStorePlace('BRANCH_B')).toBe('溪南店');
    expect(mapStoreIdToStorePlace('BRANCH_C')).toBe('彰化總店');

    // 驗證 resetStoreSalesForGoLive 稽核日誌不再出現空白 targetDocId
    const resetRes = await api.resetStoreSalesForGoLive({
      storeId: 'BRANCH_A',
      restoreStock: false,
      reason: '單元測試驗證 targetDocId'
    });
    expect(resetRes.ok).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 25));
    const logs = JSON.parse(localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS) || '[]');
    const resetLog = logs.find((l: any) => l.moduleText === '測試上線清帳');
    expect(resetLog).toBeDefined();
    expect(resetLog.targetDocId).toBe('RESET-BRANCH_A');
  });

  it('4. 後端共享儲存時間戳記統一輸出台灣時區 (+08:00)，不再混用 UTC Z', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taipei-ts-test-'));
    vi.stubEnv('K_SERVICE', '');
    try {
      const store = createSharedCloudStore({
        instanceId: 'test-tz-inst',
        dbFilePath: path.join(tmpDir, 'db.json'),
        firestoreAdapter: null
      });
      const meta = await store.getSyncMeta();
      expect(meta.lastUpdated).toMatch(/\+08:00$/);

      const wsRes = await store.upsertWorkstationConfig({
        wsId: 'WS-4327',
        storePlace: '朝富店',
        storeId: 'BRANCH_A'
      });
      expect(wsRes.workstation.updatedAt).toMatch(/\+08:00$/);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
