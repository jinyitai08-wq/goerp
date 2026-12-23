import { describe, it, expect, beforeEach } from 'vitest';

// Node / Vitest 環境模擬 LocalStorage & Window
if (typeof globalThis.window === 'undefined') {
  (globalThis as any).window = globalThis;
}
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

import { api, STORAGE_KEYS } from '../services/api';
import { mergeCollectionsById } from '../services/cloudSync';

describe('建議驗證 1：銷貨扣庫與自動拆本 (createSale & UNPACK)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('S01: 門市代碼不在系統允許清單時必須直接拒絕', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    const result = await api.createSale({
      storeId: 'INVALID_STORE' as any,
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'whole_book',
        qty: 1,
        unitPrice: prod.denomination * prod.ticketsPerBook,
        totalAmount: prod.denomination * prod.ticketsPerBook
      }],
      totalAmount: prod.denomination * prod.ticketsPerBook,
      paymentMethod: 'cash'
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('無效的門市代碼');
  });

  it('S02: 同單重複品項彙總後若總需求超過在店庫存，必須阻擋並拒絕超賣', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    const availableBooks = prod.stockBranchA.books;

    // 將可用本數拆分為多個明細行，總數超過 availableBooks
    const half = Math.ceil(availableBooks / 2);
    const excess = availableBooks + 2;

    const result = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          name: prod.name,
          gameNo: prod.gameNo,
          denomination: prod.denomination,
          barcode: prod.barcode,
          saleType: 'whole_book',
          qty: half,
          unitPrice: prod.denomination * prod.ticketsPerBook,
          totalAmount: half * prod.denomination * prod.ticketsPerBook
        },
        {
          productId: prod.id,
          name: prod.name,
          gameNo: prod.gameNo,
          denomination: prod.denomination,
          barcode: prod.barcode,
          saleType: 'whole_book',
          qty: excess - half,
          unitPrice: prod.denomination * prod.ticketsPerBook,
          totalAmount: (excess - half) * prod.denomination * prod.ticketsPerBook
        }
      ],
      totalAmount: excess * prod.denomination * prod.ticketsPerBook,
      paymentMethod: 'cash'
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('庫存不足拒絕結帳');
  });

  it('S05: 單價或小計金額異常竄改時必須拒絕結帳', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    const result = await api.createSale({
      storeId: 'BRANCH_A',
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'whole_book',
        qty: 1,
        unitPrice: 10, // 惡意篡改低價
        totalAmount: 10
      }],
      totalAmount: 10,
      paymentMethod: 'cash'
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('單價不符');
  });

  it('S08: 散張庫存充裕時銷售，扣除散張並記錄 SALE_OUT，不觸發 UNPACK', async () => {
    // 預先設定品項散張庫存為 10 張
    const products = await api.getProducts();
    const prod = products[0];
    prod.stockBranchA.looseTickets = 10;
    prod.stockBranchA.books = 5;
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));

    const initialTx = await api.getInventoryTransactions();
    const initialTxCount = initialTx.length;

    const result = await api.createSale({
      storeId: 'BRANCH_A',
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'single_ticket',
        qty: 3,
        unitPrice: prod.denomination,
        totalAmount: 3 * prod.denomination
      }],
      totalAmount: 3 * prod.denomination,
      paymentMethod: 'cash'
    });

    expect(result.ok).toBe(true);

    const updatedProds = await api.getProducts();
    const updatedProd = updatedProds.find(p => p.id === prod.id)!;
    expect(updatedProd.stockBranchA.looseTickets).toBe(7);
    expect(updatedProd.stockBranchA.books).toBe(5);

    const afterTx = await api.getInventoryTransactions();
    expect(afterTx.length).toBe(initialTxCount + 1);
    expect(afterTx[0].type).toBe('SALE_OUT');
    expect(afterTx[0].qtyChangeTickets).toBe(-3);
    expect(afterTx[0].balanceTicketsAfter).toBe(7);
    expect(afterTx[0].balanceBooksAfter).toBe(5);
  });

  it('S09: 散張庫存不足時自動拆本轉散張，產出 UNPACK 與 SALE_OUT 兩筆精準異動', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    // 設定散張為 2 張，整本為 5 本 (每本 prod.ticketsPerBook 張)
    prod.stockBranchA.looseTickets = 2;
    prod.stockBranchA.books = 5;
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));

    // 顧客要買 10 張散張 (需從整本拆 1 本)
    const qtyToBuy = 10;
    const ticketsPerBook = prod.ticketsPerBook;
    const booksBefore = prod.stockBranchA.books;
    const looseBefore = prod.stockBranchA.looseTickets;

    const initialTx = await api.getInventoryTransactions();
    const initialTxCount = initialTx.length;

    const result = await api.createSale({
      storeId: 'BRANCH_A',
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'single_ticket',
        qty: qtyToBuy,
        unitPrice: prod.denomination,
        totalAmount: qtyToBuy * prod.denomination
      }],
      totalAmount: qtyToBuy * prod.denomination,
      paymentMethod: 'cash'
    });

    expect(result.ok).toBe(true);

    const updatedProds = await api.getProducts();
    const updatedProd = updatedProds.find(p => p.id === prod.id)!;

    // 拆了 1 本整本，剩餘 4 本
    const expectedBooksAfter = booksBefore - 1;
    // 散張原 2 張 + 拆出 ticketsPerBook 張 - 賣出 10 張
    const expectedLooseAfter = looseBefore + ticketsPerBook - qtyToBuy;

    expect(updatedProd.stockBranchA.books).toBe(expectedBooksAfter);
    expect(updatedProd.stockBranchA.looseTickets).toBe(expectedLooseAfter);

    const afterTx = await api.getInventoryTransactions();
    expect(afterTx.length).toBe(initialTxCount + 2);

    // 最新一筆應為 SALE_OUT 銷售扣除散張
    const saleTx = afterTx[0];
    expect(saleTx.type).toBe('SALE_OUT');
    expect(saleTx.qtyChangeTickets).toBe(-qtyToBuy);
    expect(saleTx.balanceTicketsAfter).toBe(expectedLooseAfter);
    expect(saleTx.balanceBooksAfter).toBe(expectedBooksAfter);

    // 前一筆應為 UNPACK 拆本轉散張
    const unpackTx = afterTx[1];
    expect(unpackTx.type).toBe('UNPACK');
    expect(unpackTx.qtyChangeBooks).toBe(-1);
    expect(unpackTx.qtyChangeTickets).toBe(ticketsPerBook);
    expect(unpackTx.balanceBooksAfter).toBe(expectedBooksAfter);
    expect(unpackTx.balanceTicketsAfter).toBe(looseBefore + ticketsPerBook);
  });

  it('S07: 銷貨單號與交易ID具備唯一防碰撞特性', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    const sale1 = await api.createSale({
      storeId: 'BRANCH_A',
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'single_ticket',
        qty: 1,
        unitPrice: prod.denomination,
        totalAmount: prod.denomination
      }],
      totalAmount: prod.denomination,
      paymentMethod: 'cash'
    });

    const sale2 = await api.createSale({
      storeId: 'BRANCH_A',
      items: [{
        productId: prod.id,
        name: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        saleType: 'single_ticket',
        qty: 1,
        unitPrice: prod.denomination,
        totalAmount: prod.denomination
      }],
      totalAmount: prod.denomination,
      paymentMethod: 'cash'
    });

    expect(sale1.ok).toBe(true);
    expect(sale2.ok).toBe(true);
    expect(sale1.sale?.id).not.toBe(sale2.sale?.id);
    expect(sale1.sale?.saleNo).not.toBe(sale2.sale?.saleNo);
  });
});

describe('建議驗證 2：調撥與在途防護 (createTransfer & In-Transit Protection)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('T01: 調撥單同一商品多明細行需求彙總大於總店庫存時必須拒絕', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    const hqBooks = prod.stockHQ.books;

    const half = Math.ceil(hqBooks / 2);
    const excess = hqBooks + 5;

    await expect(api.createTransfer({
      targetStore: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          name: prod.name,
          gameNo: prod.gameNo,
          denomination: prod.denomination,
          barcode: prod.barcode,
          transferBooks: half,
          receivedBooks: 0,
          scannedSerials: [],
          bookPrice: prod.bookPrice
        },
        {
          productId: prod.id,
          name: prod.name,
          gameNo: prod.gameNo,
          denomination: prod.denomination,
          barcode: prod.barcode,
          transferBooks: excess - half,
          receivedBooks: 0,
          scannedSerials: [],
          bookPrice: prod.bookPrice
        }
      ]
    })).rejects.toThrow('總店庫存不足');
  });

  it('T03: 在途庫存為 0 時，分店一鍵核驗入庫必須阻擋', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    prod.inTransitBranchA = 0; // 在途庫存強制為 0
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));

    const fakeTransfer = {
      id: 'tr-test-001',
      transferNo: 'TR-20260824-999',
      sourceStore: 'HQ' as const,
      targetStore: 'BRANCH_A' as const,
      createdAt: '2026-08-24 10:00',
      status: 'in_transit' as const,
      totalBooks: 1,
      totalFaceValue: prod.bookPrice,
      items: [{
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode,
        transferBooks: 1,
        receivedBooks: 0,
        bookPrice: prod.bookPrice,
        scannedSerials: ['082401'],
        bookDetails: [{
          bookSerial: '082401',
          startTicket: '001',
          endTicket: '019',
          ticketCount: 19,
          ticketBarcodes: ['4710824001001'],
          verifiedBarcodes: [],
          verifiedTickets: [],
          isVerified: false
        }]
      }]
    };
    localStorage.setItem(STORAGE_KEYS.TRANSFERS, JSON.stringify([fakeTransfer]));

    const result = await api.verifyTransferBookBatch('tr-test-001', 0, 0);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('在途庫存不足');
  });

  it('T04: 在途庫存少於調撥本數時，整單簽收必須拋出在途數量不足異常', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    prod.inTransitBranchA = 0; // 在途庫存不足
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));

    const fakeTransfer = {
      id: 'tr-test-002',
      transferNo: 'TR-20260824-998',
      sourceStore: 'HQ' as const,
      targetStore: 'BRANCH_A' as const,
      createdAt: '2026-08-24 10:00',
      status: 'in_transit' as const,
      totalBooks: 2,
      totalFaceValue: prod.bookPrice * 2,
      items: [{
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode,
        transferBooks: 2,
        receivedBooks: 0,
        bookPrice: prod.bookPrice,
        scannedSerials: []
      }]
    };
    localStorage.setItem(STORAGE_KEYS.TRANSFERS, JSON.stringify([fakeTransfer]));

    await expect(api.receiveTransfer('tr-test-002')).rejects.toThrow('在途數量不足');
  });
});

describe('建議驗證 3：盤點防負數檢核 (I01 - createStockAdjustment)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('I01: 實盤庫存為負數時必須拋出異常並拒絕調整', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    await expect(api.createStockAdjustment({
      storeId: 'BRANCH_A',
      reason: 'STOCKTAKE_VARIANCE',
      reasonText: '測試負數防護',
      operator: 'admin',
      items: [{
        productId: prod.id,
        productName: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        systemBooks: 10,
        actualBooks: -2, // 負數
        diffBooks: -12,
        systemTickets: 0,
        actualTickets: 0,
        diffTickets: 0,
        diffAmount: -12 * prod.bookPrice
      }]
    })).rejects.toThrow('實盤庫存不可為負數或小數');
  });

  it('I01: 實盤庫存為小數時必須拋出異常並拒絕調整', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    await expect(api.createStockAdjustment({
      storeId: 'BRANCH_A',
      reason: 'STOCKTAKE_VARIANCE',
      reasonText: '測試小數防護',
      operator: 'admin',
      items: [{
        productId: prod.id,
        productName: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        systemBooks: 10,
        actualBooks: 5.5, // 小數
        diffBooks: -4.5,
        systemTickets: 0,
        actualTickets: 0,
        diffTickets: 0,
        diffAmount: -4.5 * prod.bookPrice
      }]
    })).rejects.toThrow('實盤庫存不可為負數或小數');
  });

  it('I01: 正確盤點數據能成功更新庫存並記錄 STOCKTAKE_ADJ 帳目', async () => {
    const products = await api.getProducts();
    const prod = products[0];

    const targetBooks = 8;
    const targetTickets = 15;

    const adj = await api.createStockAdjustment({
      storeId: 'BRANCH_A',
      reason: 'STOCKTAKE_VARIANCE',
      reasonText: '年度大盤調整',
      operator: 'admin',
      items: [{
        productId: prod.id,
        productName: prod.name,
        gameNo: prod.gameNo,
        denomination: prod.denomination,
        barcode: prod.barcode,
        systemBooks: prod.stockBranchA.books,
        actualBooks: targetBooks,
        diffBooks: targetBooks - prod.stockBranchA.books,
        systemTickets: prod.stockBranchA.looseTickets,
        actualTickets: targetTickets,
        diffTickets: targetTickets - prod.stockBranchA.looseTickets,
        diffAmount: (targetBooks - prod.stockBranchA.books) * prod.bookPrice
      }]
    });

    expect(adj.status).toBe('completed');

    const updated = (await api.getProducts()).find(p => p.id === prod.id)!;
    expect(updated.stockBranchA.books).toBe(targetBooks);
    expect(updated.stockBranchA.looseTickets).toBe(targetTickets);

    const txs = await api.getInventoryTransactions();
    expect(txs[0].type).toBe('STOCKTAKE_ADJ');
  });
});

describe('建議驗證 4：審計日誌空集合與防竄改雜湊 (L01 - Audit Logs)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('L01: 當本地日誌為空陣列時，不應被初始假資料覆蓋', async () => {
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));
    const logs = await api.getAuditLogs();
    expect(logs).toEqual([]);
  });

  it('新增操作日誌自動包含 SHA-256 格式雜湊與 5 年保存期限', async () => {
    const newLog = await api.createAuditLog({
      module: 'SALES_POS',
      actionType: 'CREATE',
      summary: '測試結帳日誌',
      userName: '測試人員',
      riskLevel: 'LOW'
    });

    expect(newLog.hashChecksum).toMatch(/^sha256:[0-9a-f]+/);
    expect(newLog.expiresAt).toBeDefined();

    // 驗證過期年份大約為 5 年後 (2026 -> 2031)
    const currentYear = new Date().getFullYear();
    const expiryYear = parseInt(newLog.expiresAt.slice(0, 4), 10);
    expect(expiryYear - currentYear).toBeGreaterThanOrEqual(4);
  });
});

describe('建議驗證 5：雲端多端同步資料衝突與合併 (C03 - mergeCollectionsById)', () => {
  it('mergeCollectionsById 以 id 為主鍵，正確將不同端新增的單據合併', () => {
    const cloudList = [
      { id: 'sale-001', amount: 1000, updatedAt: '2026-09-20' },
      { id: 'sale-002', amount: 2000, updatedAt: '2026-09-20' }
    ];

    const localList = [
      { id: 'sale-002', amount: 2500, updatedAt: '2026-09-21' }, // 本地更新版本
      { id: 'sale-003', amount: 3000, updatedAt: '2026-09-21' }  // 本地新增單據
    ];

    const merged = mergeCollectionsById(cloudList, localList);
    expect(merged.length).toBe(3);

    const ids = merged.map(item => item.id);
    expect(ids).toContain('sale-001');
    expect(ids).toContain('sale-002');
    expect(ids).toContain('sale-003');

    // 驗證 sale-002 採用較新本地更新
    const sale2 = merged.find(item => item.id === 'sale-002');
    expect(sale2?.amount).toBe(2500);
  });
});

describe('建議驗證 6：角色權限邊界安全防護 (RBAC & Factory Reset)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('非最高管理員呼叫重設或清空資料庫時必須被拒絕', async () => {
    // 切換身分為一般分店店長 (非 super admin: usr-bra-01)
    await api.setCurrentUser('usr-bra-01');

    const clearResult = await api.clearAllInventoryData();
    expect(clearResult.success).toBe(false);
    expect(clearResult.message).toContain('權限拒絕');

    const resetResult = await api.resetSystemToSampleData();
    expect(resetResult.success).toBe(false);
    expect(resetResult.message).toContain('權限拒絕');
  });
});

describe('建議驗證 7：總店自用 Email 設定、管理員帳號維護與零明文密碼防護', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('預設管理帳號為 admin@jyt-aiems.com，且前端帳號物件不含任何明文 password 欄位', async () => {
    const config = await api.getHqCustomConfig();
    expect(config.defaultAdminEmail).toBe('admin@jyt-aiems.com');
    expect((config as any).defaultAdminPassword).toBeUndefined();
    expect(config.hqCustomEmail).toBe('admin@jyt-aiems.com');

    const accounts = await api.getUserAccounts();
    accounts.forEach(acc => {
      expect((acc as any).password).toBeUndefined();
      expect(acc.passwordHash).toBeDefined();
      expect(acc.passwordHash?.startsWith('sha256$')).toBe(true);
    });
  });

  it('最高管理員可自行設定總店自用 Email，更新後自動取得全系統最高權限', async () => {
    await api.setCurrentUser('usr-admin-00');

    const newHqEmail = 'boss-custom@jyt-aiems.com';
    const updated = await api.updateHqCustomConfig({ hqCustomEmail: newHqEmail });
    expect(updated.hqCustomEmail).toBe(newHqEmail);

    const accounts = await api.getUserAccounts();
    const hqUser = accounts.find(a => a.email.toLowerCase() === newHqEmail);
    expect(hqUser).toBeDefined();
    expect(hqUser?.role).toBe('admin');
    expect(hqUser?.permissions.canManageAccounts).toBe(true);
    expect(hqUser?.permissions.canConfigureBackend).toBe(true);
  });

  it('非最高管理員嘗試更新總店自用 Email 時必須被拒絕', async () => {
    await api.setCurrentUser('usr-bra-01');

    await expect(api.updateHqCustomConfig({ hqCustomEmail: 'hacker@test.com' }))
      .rejects
      .toThrow(/權限不足/);
  });
});

describe('建議驗證 8：櫃台拆本開賣登記 (openBookAtCounter) 與 BOOK_OPEN 流水帳', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('拆本開賣後應扣減 1 本整本庫存並增加對應每本散張數，同時寫入 BOOK_OPEN 流水帳', async () => {
    await api.setCurrentUser('usr-bra-01');
    const productsBefore = await api.getProducts();
    const target = productsBefore.find(p => p.stockBranchA.books >= 2)!;
    const initialBooks = target.stockBranchA.books;
    const initialLoose = target.stockBranchA.looseTickets;

    const result = await api.openBookAtCounter({
      storeId: 'BRANCH_A',
      productId: target.id,
      booksToOpen: 1,
      operator: '朝富路分店人員',
      bookSerial: `${target.gameNo}-999999`
    });

    expect(result.product.stockBranchA.books).toBe(initialBooks - 1);
    expect(result.product.stockBranchA.looseTickets).toBe(initialLoose + target.ticketsPerBook);
    expect(result.transaction.type).toBe('BOOK_OPEN');
    expect(result.transaction.qtyChangeBooks).toBe(-1);
    expect(result.transaction.qtyChangeTickets).toBe(target.ticketsPerBook);
  });
});

describe('建議驗證 9：銷售單據作廢與自動回沖庫存 (voidSaleOrder)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('作廢銷售單後應將單據標記為 voided、自動加回原門市庫存並寫入紅字沖銷 SALE_VOID 流水帳', async () => {
    await api.setCurrentUser('usr-admin-00');
    const products0 = await api.getProducts();
    const prod = products0[0];
    const beforeBooks = prod.stockBranchA.books;

    // 1. 建立一筆整本銷售單
    const createdSale = await api.createSale({
      storeId: 'BRANCH_A',
      saleDate: '2026-08-24 15:00',
      cashier: '朝富路分店人員',
      paymentMethod: 'cash',
      customerType: 'vip_book',
      items: [
        {
          productId: prod.id,
          gameNo: prod.gameNo,
          name: prod.name,
          denomination: prod.denomination,
          barcode: `${prod.gameNo}-888001-001`,
          saleType: 'whole_book',
          qty: 1,
          unitPrice: prod.bookPrice,
          totalAmount: prod.bookPrice,
          bookSerial: `${prod.gameNo}-888001`
        }
      ],
      totalAmount: prod.bookPrice,
      commissionEarned: prod.commissionProfitPerBook
    });

    const productsAfterSale = await api.getProducts();
    const prodAfterSale = productsAfterSale.find(p => p.id === prod.id)!;
    expect(prodAfterSale.stockBranchA.books).toBe(beforeBooks - 1);

    // 2. 執行作廢回沖
    expect(createdSale.ok).toBe(true);
    const voidRes = await api.voidSaleOrder({
      saleId: createdSale.sale!.id,
      voidReason: '客人刷錯面額辦理退換作廢',
      operator: '朝富路分店店長'
    });

    expect(voidRes.ok).toBe(true);
    expect(voidRes.sale?.status).toBe('voided');
    expect(voidRes.sale?.voidReason).toBe('客人刷錯面額辦理退換作廢');
    expect(voidRes.rollbackTransactions?.length).toBeGreaterThan(0);
    expect(voidRes.rollbackTransactions?.[0].type).toBe('SALE_VOID');

    // 3. 驗證庫存已自動加回
    const productsAfterVoid = await api.getProducts();
    const prodAfterVoid = productsAfterVoid.find(p => p.id === prod.id)!;
    expect(prodAfterVoid.stockBranchA.books).toBe(beforeBooks);
  });
});

describe('建議驗證 10：門市每日交班現金對帳與日結報表 (ShiftHandoverReport)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('可即時試算門市當日現金銷售、應有錢櫃現金與溢短差額，並簽核留存交班日結單', async () => {
    await api.setCurrentUser('usr-bra-01');
    const preview = await api.calculateDailyShiftPreview('BRANCH_A', '2026-08-24', 10000);
    expect(preview.openingCash).toBe(10000);
    expect(preview.expectedDrawerCash).toBe(10000 + preview.cashSalesTotal);

    const res = await api.createShiftHandoverReport({
      storeId: 'BRANCH_A',
      shiftDate: '2026-08-24',
      cashierName: '朝富路分店人員',
      openingCash: 10000,
      actualCountedCash: preview.expectedDrawerCash,
      notes: '朝富路分店當日帳實相符'
    });

    expect(res.ok).toBe(true);
    expect(res.report?.storeName).toContain('朝富');
    expect(res.report?.cashVariance).toBe(0);
    expect(res.report?.status).toBe('matched');
  });
});

describe('建議驗證 11：歷史銷售與 5 年稽核日誌分頁載入 (Paginated Loaders)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('支援依 limit / offset 與門市條件分頁載入銷售單與稽核日誌', async () => {
    const salesPage = await api.getSalesPaginated({ storeId: 'ALL', limit: 2, offset: 0 });
    expect(salesPage.items.length).toBeLessThanOrEqual(2);
    expect(salesPage.totalCount).toBeGreaterThanOrEqual(salesPage.items.length);

    const auditPage = await api.getAuditLogsPaginated({ storeId: 'ALL', limit: 5, offset: 0 });
    expect(auditPage.items.length).toBeLessThanOrEqual(5);
    expect(auditPage.totalCount).toBeGreaterThanOrEqual(auditPage.items.length);
  });
});

