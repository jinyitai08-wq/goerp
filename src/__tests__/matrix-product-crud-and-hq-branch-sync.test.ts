import { describe, it, expect, beforeEach } from 'vitest';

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
import { ScratchProduct, UserAccount } from '../types';

describe('三店刮刮樂現貨庫存矩陣：新增彩券類型、刪除舊彩券防復活與總店/分店進貨庫存即時同步驗收測試', () => {
  const hqAdmin = INITIAL_USER_ACCOUNTS.find(u => u.username === 'admin')!;
  const chaofuMgr = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
  const wuriMgr = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-w')!;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
    setSessionUserId(hqAdmin.id);
  });

  it('1. 新增彩券類型：預設全門市 (HQ/彰化/朝富/烏日) 為 0 本 0 張，且嚴格阻擋重複期別與同面額同名彩券', async () => {
    const created = await api.createProduct({
      gameNo: '5178',
      name: '金馬迎春',
      denomination: 500,
      topPrize: '頭獎 500 萬元'
    });

    expect(created.gameNo).toBe('5178');
    expect(created.ticketsPerBook).toBe(50);
    expect(created.bookPrice).toBe(25000);
    expect(created.stockHQ).toEqual({ books: 0, looseTickets: 0 });
    expect(created.stockBranchA).toEqual({ books: 0, looseTickets: 0 });
    expect(created.stockBranchB).toEqual({ books: 0, looseTickets: 0 });
    expect(created.stockBranchC).toEqual({ books: 0, looseTickets: 0 });

    // 防呆 1：重複期別代號必須阻擋
    await expect(
      api.createProduct({
        gameNo: '5178',
        name: '另一個名稱',
        denomination: 200
      })
    ).rejects.toThrow(/DUPLICATE_GAME_NO|已存在/);

    // 防呆 2：同面額同名彩券必須阻擋（忽略括號面額前綴）
    await expect(
      api.createProduct({
        gameNo: '5179',
        name: '(500元)金馬迎春',
        denomination: 500
      })
    ).rejects.toThrow(/DUPLICATE_PRODUCT_NAME|已存在同名/);

    // 分店切換讀取時可立即看到剛新增的彩券且庫存為 0
    setSessionUserId(chaofuMgr.id);
    const branchList = await api.getProducts();
    const syncedProd = branchList.find(p => p.id === created.id);
    expect(syncedProd).toBeDefined();
    expect(syncedProd?.stockBranchA.books).toBe(0);
    expect(syncedProd?.stockHQ.books).toBe(0);
  });

  it('2. 刪除舊彩券與永久墓碑機制：刪除預設樣張彩券 (如 0888 / 0828) 後永不自動復活', async () => {
    const initial = await api.getProducts();
    const targetOld = initial.find(p => p.gameNo === '0828') || initial[0];
    expect(targetOld).toBeDefined();

    await api.deleteProduct(targetOld.id);

    // 連續多次執行 getProducts() 檢查：已刪除的舊彩券絕不會被補回
    const afterFirstCheck = await api.getProducts();
    expect(afterFirstCheck.some(p => p.id === targetOld.id)).toBe(false);

    const afterSecondCheck = await api.getProducts();
    expect(afterSecondCheck.some(p => p.id === targetOld.id)).toBe(false);

    const tombstonesRaw = localStorage.getItem(STORAGE_KEYS.DELETED_PRODUCT_IDS);
    expect(tombstonesRaw).toBeTruthy();
    const tombstones: string[] = JSON.parse(tombstonesRaw!);
    expect(tombstones).toContain(targetOld.id);
  });

  it('3. 一鍵清理重複與舊彩券：自動修正期別碰撞 (5171 衝突) 與合併同名重複彩券，無損保留分店庫存', async () => {
    const duplicateDataset: ScratchProduct[] = [
      {
        id: 'scratch-200-7244',
        gameNo: '5171',
        name: '(200元)獎金射手',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        commissionRate: 0.1,
        costPerBook: 18000,
        barcode: '051712-001',
        barcodePrefix: '051712',
        qrFormat: '',
        winRate: 33,
        topPrize: '200萬元',
        topPrizeCount: 5,
        status: 'active',
        publishDate: '2026-01-01',
        redemptionEndDate: '2027-12-31',
        stockHQ: { books: 1, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 15 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        safetyStockBooks: 5,
        primaryBin: 'E-0200-01',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        // 模擬誤建重複項：0406 期 獎金射手 (散張 10 張在朝富店)
        id: 'prod-dup-0406',
        gameNo: '0406',
        name: '獎金射手',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        commissionRate: 0.1,
        costPerBook: 18000,
        barcode: '123456-001',
        barcodePrefix: '123456',
        qrFormat: '',
        winRate: 30,
        topPrize: '規格說明待編輯',
        topPrizeCount: 5,
        status: 'active',
        publishDate: '2026-01-01',
        redemptionEndDate: '2027-12-31',
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 10 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        safetyStockBooks: 5,
        primaryBin: 'E-0200-02',
        updatedAt: '2026-01-01T00:00:00.000Z'
      },
      {
        // 模擬舊測試樣張 0 本 0 張
        id: 'scratch-100-01',
        gameNo: '0829',
        name: '【100元】好運連發',
        denomination: 100,
        ticketsPerBook: 100,
        bookPrice: 10000,
        commissionRate: 0.1,
        costPerBook: 9000,
        barcode: '082901-001',
        barcodePrefix: '082901',
        qrFormat: '',
        winRate: 33,
        topPrize: '30萬元',
        topPrizeCount: 5,
        status: 'active',
        publishDate: '2026-01-01',
        redemptionEndDate: '2027-12-31',
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        safetyStockBooks: 5,
        primaryBin: 'F-0100-01',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ];
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(duplicateDataset));

    const diag = api.detectDuplicateOrLegacyProducts(duplicateDataset);
    expect(diag.duplicatePairs.length).toBeGreaterThanOrEqual(1);
    expect(diag.zeroStockSampleProducts.some(s => s.id === 'scratch-100-01')).toBe(true);

    const cleanRes = await api.deduplicateAndCleanOldProducts({ removeZeroStockSamples: true });
    expect(cleanRes.ok).toBe(true);

    const finalProds = await api.getProducts();
    expect(finalProds.some(p => p.id === 'prod-dup-0406')).toBe(false);
    expect(finalProds.some(p => p.id === 'scratch-100-01')).toBe(false);

    const canonical = finalProds.find(p => p.id === 'scratch-200-7244')!;
    expect(canonical).toBeDefined();
    expect(canonical.stockHQ.books).toBe(1);
    // 0406 的 1 本 + 10 張散張已無損合併進 5171 朝富店庫存 (0+1=1本, 15+10=25張)
    expect(canonical.stockBranchA.books).toBe(1);
    expect(canonical.stockBranchA.looseTickets).toBe(25);
  });

  it('4. 總店庫存數量與分店進貨數量同步：分店單本快速入庫 (+1本入庫)、整批進貨與散裝進貨皆同步寫入採購單與流水帳，且總店編輯規格不覆蓋分店庫存', async () => {
    const newGame = await api.createProduct({
      gameNo: '5181',
      name: '超級大贏家',
      denomination: 200,
      barcode: '518101-001'
    });

    // Step A: 朝富店 (BRANCH_A) 在矩陣點擊「+1本入庫」
    setSessionUserId(chaofuMgr.id);
    const directRes = await api.inboundProductBookDirectly({
      barcodeOrTicket: '518101-001',
      productId: newGame.id,
      storeId: 'BRANCH_A',
      operatorName: chaofuMgr.name
    });
    expect(directRes.ok).toBe(true);

    // Step B: 溪南店 (BRANCH_B) 執行整批進貨 2 本
    setSessionUserId(wuriMgr.id);
    const batchRes = await api.inboundBatchBooks({
      barcodeOrTicket: '518110-001',
      bookCount: 2,
      productId: newGame.id,
      storeId: 'BRANCH_B',
      operatorName: wuriMgr.name
    });
    expect(batchRes.ok).toBe(true);

    // Step C: 朝富店 (BRANCH_A) 執行散裝單張進貨 5 張
    setSessionUserId(chaofuMgr.id);
    const looseRes = await api.inboundLooseTickets({
      tickets: [
        { ticketBarcode: '518199-001', productId: newGame.id, qty: 5 }
      ],
      storeId: 'BRANCH_A',
      operatorName: chaofuMgr.name
    });
    expect(looseRes.ok).toBe(true);
    expect(looseRes.inboundCount).toBe(5);

    // Step D: 切換回總店管理員 (HQ Admin)，驗證採購進貨單 (PO)、流水帳與各分店庫存 100% 同步對齊
    setSessionUserId(hqAdmin.id);
    const pos = await api.getPurchaseOrders();
    const chaofuPOReceived = pos
      .filter(p => p.targetStore === 'BRANCH_A')
      .reduce((acc, po) => acc + po.items.filter(i => i.productId === newGame.id).reduce((s, i) => s + i.receivedBooks, 0), 0);
    const wuriPOReceived = pos
      .filter(p => p.targetStore === 'BRANCH_B')
      .reduce((acc, po) => acc + po.items.filter(i => i.productId === newGame.id).reduce((s, i) => s + i.receivedBooks, 0), 0);

    // 朝富店 +1本入庫也有對應的 PO 紀錄 (1本)，溪南店整批進貨也有 PO 紀錄 (2本)
    expect(chaofuPOReceived).toBe(1);
    expect(wuriPOReceived).toBe(2);

    // 即使某個舊快取把 stockBranchA 誤寫成 0 且總店管理員剛修改過商品頭獎說明 (prod.updatedAt 更新)，帳本自癒對帳仍會還原分店真實在庫！
    const rawProds: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS)!);
    const staleTarget = rawProds.find(p => p.id === newGame.id)!;
    staleTarget.stockBranchA = { books: 0, looseTickets: 0 };
    staleTarget.updatedAt = new Date(Date.now() + 60_000).toISOString();
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(rawProds));

    const hqReconciledProds = await api.getProducts();
    const syncedGame = hqReconciledProds.find(p => p.id === newGame.id)!;
    expect(syncedGame.stockBranchA.books).toBe(1);
    expect(syncedGame.stockBranchA.looseTickets).toBe(5);
    expect(syncedGame.stockBranchB.books).toBe(2);
    expect(syncedGame.stockHQ.books).toBe(0);
  });

  it('5. RBAC 權限防護：一般店員 (clerk) 嚴禁新增或刪除彩券主檔', async () => {
    const clerkUser: UserAccount = {
      id: 'usr-clerk-test',
      username: 'clerk01',
      name: '測試店員',
      title: '門市店員',
      role: 'clerk',
      storeId: 'BRANCH_A',
      storeName: '朝富店',
      avatarColor: 'bg-slate-600',
      phone: '04-2258-0001',
      email: 'clerk01@lottery.tw',
      lastLogin: '2026-01-01 09:00',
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
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify([...INITIAL_USER_ACCOUNTS, clerkUser]));
    setSessionUserId(clerkUser.id);

    await expect(
      api.createProduct({
        gameNo: '5190',
        name: '店員誤建彩券',
        denomination: 100
      })
    ).rejects.toThrow(/權限阻擋|RBAC/);

    const prods = await api.getProducts();
    await expect(api.deleteProduct(prods[0].id)).rejects.toThrow(/權限阻擋|RBAC/);
  });

  it('6. 阻絕 Cannot read properties of undefined (reading gameNo)：detectDuplicateOrLegacyProducts 同時回傳 source/target 與 duplicate/keep，且面對損毀陣列項目不崩潰', async () => {
    const corruptedAndDupList: any[] = [
      null,
      undefined,
      { id: '' },
      {
        id: 'scratch-200-7244',
        gameNo: '5171',
        name: '(200元)獎金射手',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        commissionRate: 0.1,
        costPerBook: 18000,
        barcode: '051712-001',
        barcodePrefix: '051712',
        qrFormat: '',
        winRate: 33,
        topPrize: '200萬元',
        topPrizeCount: 5,
        status: 'active',
        publishDate: '2026-01-01',
        redemptionEndDate: '2027-12-31',
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 100 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        safetyStockBooks: 5,
        primaryBin: 'E-0200-01',
        updatedAt: '2026-12-01T00:00:00.000Z'
      },
      {
        id: 'scratch-100-01',
        gameNo: '5171',
        name: '獎金射手',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        commissionRate: 0.1,
        costPerBook: 18000,
        barcode: '123456-001',
        barcodePrefix: '123456',
        qrFormat: '',
        winRate: 33,
        topPrize: '200萬元',
        topPrizeCount: 5,
        status: 'active',
        publishDate: '2026-01-01',
        redemptionEndDate: '2027-12-31',
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        safetyStockBooks: 5,
        primaryBin: 'E-0200-02',
        updatedAt: '2026-11-20T00:00:00.000Z'
      }
    ];

    const diag = api.detectDuplicateOrLegacyProducts(corruptedAndDupList as ScratchProduct[]);
    expect(diag.duplicatePairs.length).toBe(1);
    const pair = diag.duplicatePairs[0];
    expect(pair.duplicate?.gameNo).toBe('5171');
    expect(pair.keep?.gameNo).toBe('5171');
    expect(pair.source?.gameNo).toBe('5171');
    expect(pair.target?.gameNo).toBe('5171');
  });

  it('7. 朝富店今日進貨遺失自動復原：當 PURCHASE_ORDERS 與 INVENTORY_TX 曾被異常覆寫為空陣列時，自動從 AUDIT_LOGS 與 activeBookInventory 無損重建進貨單與在席庫存', async () => {
    const prod5171 = await api.createProduct({
      gameNo: '5171',
      name: '(200元)獎金射手',
      denomination: 200,
      barcode: '051712-001'
    });
    const prod5162 = await api.createProduct({
      gameNo: '5162',
      name: '錢進888',
      denomination: 200,
      barcode: '516201-001'
    });

    // 模擬先前曾於 2026-11-23 執行過「清空歸零所有資料」，且今日 (2026-12-01) 朝富店於 AUDIT_LOGS 留有整批進貨 2 本與散裝進貨 15 張紀錄，加上 activeBookInventory 留有 005517 拆本 100 張
    const mockAuditLogs = [
      {
        id: 'log-clear-1123',
        timestamp: '2026-11-23T08:00:00.000Z',
        userId: hqAdmin.id,
        userName: hqAdmin.name,
        userRole: hqAdmin.role,
        storeId: 'HQ',
        storeName: '總店總庫 (HQ)',
        module: 'SYSTEM_SECURITY',
        moduleText: '系統資料庫管理',
        actionType: 'DELETE',
        actionTypeText: '清空歸零所有資料',
        targetDocId: 'ALL_ERP_DATA',
        summary: '清空歸零所有資料',
        riskLevel: 'CRITICAL',
        status: 'SUCCESS'
      },
      {
        id: 'log-po-today-1',
        timestamp: '2026-12-01T02:15:00.000Z',
        userId: chaofuMgr.id,
        userName: chaofuMgr.name,
        userRole: chaofuMgr.role,
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        module: 'PURCHASE_PO',
        moduleText: '門市採購進貨',
        actionType: 'CREATE',
        actionTypeText: '整批驗收入庫',
        targetDocId: 'PO-C1-20261201-01',
        summary: '朝富店 (ma-c1) 整批進貨 [錢進888] 共 2 本 (200 張)，總面額 NT$ 40,000',
        detailsAfter: '朝富店新在庫: 2 本，號段: 516201-001 ~ 516201-100, 516202-001 ~ 516202-100',
        riskLevel: 'LOW',
        status: 'SUCCESS'
      },
      {
        id: 'log-loose-today-1',
        timestamp: '2026-12-01T02:30:00.000Z',
        userId: chaofuMgr.id,
        userName: chaofuMgr.name,
        userRole: chaofuMgr.role,
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        module: 'PURCHASE_PO',
        moduleText: '門市散裝進貨',
        actionType: 'CREATE',
        actionTypeText: '散裝單張入庫',
        targetDocId: 'LOOSE-C1-20261201-888',
        summary: '朝富店 (ma-c1) 散裝一張一張進貨完成：共 15 張彩券入庫',
        detailsAfter: '已成功入庫 15 張散裝彩券至朝富店，單據: LOOSE-C1-20261201-888，明細: [錢進888] (516299-001) x 15張',
        riskLevel: 'LOW',
        status: 'SUCCESS'
      }
    ];
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify(mockAuditLogs));

    // 模擬 PURCHASE_ORDERS、INVENTORY_TX 與 stockBranchA 被舊容器空陣列覆寫遺失，僅 activeBookInventory 留有 005517
    const storedProds: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS)!);
    for (const p of storedProds) {
      p.stockBranchA = { books: 0, looseTickets: 0 };
      if (p.id === prod5171.id) {
        p.activeBookInventory = {
          BRANCH_A: [
            {
              bookSerial: '005517',
              startTicket: '005517-001',
              endTicket: '005517-100',
              ticketCount: 100,
              numberingBase: 1,
              status: 'OPENED_AT_COUNTER',
              remainingTickets: 100,
              ticketBarcodes: [],
              scannedAt: '2026-11-26T09:00:00.000Z',
              scannedBy: '朝富店店長'
            }
          ]
        };
      }
    }
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(storedProds));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));

    // 執行查詢：系統自動從 AUDIT_LOGS 與 activeBookInventory 重建遺失進貨單、流水帳與在席庫存
    const recoveredPos = await api.getPurchaseOrders();
    const recoveredTxs = await api.getInventoryTransactions();
    const recoveredProducts = await api.getProducts();

    expect(recoveredPos.some(po => po.poNumber === 'PO-C1-20261201-01' && po.targetStore === 'BRANCH_A')).toBe(true);
    expect(recoveredPos.some(po => po.poNumber === 'PO-REC-C1-005517' && po.targetStore === 'BRANCH_A')).toBe(true);
    expect(recoveredTxs.some(tx => tx.docNo === 'LOOSE-C1-20261201-888' && tx.qtyChangeTickets === 15)).toBe(true);

    const healed5162 = recoveredProducts.find(p => p.id === prod5162.id)!;
    const healed5171 = recoveredProducts.find(p => p.id === prod5171.id)!;
    expect(healed5162.stockBranchA).toEqual({ books: 2, looseTickets: 15 });
    expect(healed5171.stockBranchA).toEqual({ books: 0, looseTickets: 100 });
  });
});

