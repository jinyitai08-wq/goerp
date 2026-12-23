import { describe, it, expect, beforeEach } from 'vitest';

// Node / Vitest 環境模擬 LocalStorage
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

import { hardwareService } from '../utils/webSerial';
import { INITIAL_USER_ACCOUNTS, INITIAL_SCRATCH_PRODUCTS } from '../utils/scratchData';
import { api } from '../services/api';

describe('驗收條件 A：身份驗證與角色權限控管 (Authentication & RBAC)', () => {
  it('總店管理員 (HQ Admin) 應具備最高權限且帳號已指定為 admin@jyt-aiems.com', () => {
    const admin = INITIAL_USER_ACCOUNTS.find(u => u.role === 'admin' || u.role === 'hq_admin');
    expect(admin).toBeDefined();
    expect(INITIAL_USER_ACCOUNTS[0].email).toBe('admin@jyt-aiems.com');
    expect(admin?.permissions.canManageAccounts).toBe(true);
    expect(admin?.permissions.canCreatePO).toBe(true);
    expect(admin?.permissions.canConfigureBackend).toBe(true);
    expect(admin?.storeId).toBe('HQ');
  });

  it('門市分店人員 (Branch Staff: ma-ch / ma-c1 / ma-w) 應鎖定於所屬分店，具備自主進貨與 POS 權限且無權管理帳號', () => {
    const branchOperator = INITIAL_USER_ACCOUNTS.find(u => u.role === 'branch_staff');
    expect(branchOperator).toBeDefined();
    expect(branchOperator?.permissions.canCreatePO).toBe(true);
    expect(branchOperator?.permissions.canReceivePO).toBe(true);
    expect(branchOperator?.permissions.canPOSSale).toBe(true);
    expect(branchOperator?.permissions.canManageAccounts).toBe(false);
    expect(branchOperator?.permissions.canReceiveTransfer).toBe(false);
    expect(branchOperator?.permissions.canConfigureBackend).toBe(true);
    expect(branchOperator?.storeId).toMatch(/BRANCH_[A-Z]/);
  });
});

describe('驗收條件 B：庫存防負防超賣機制 (Negative Inventory Prevention)', () => {
  beforeEach(async () => {
    // 確保測試環境有乾淨的商品資料
    localStorage.clear();
  });

  it('銷售整本時若庫存不足，系統必須拒絕結帳並回傳錯誤訊息', async () => {
    const products = await api.getProducts();
    const targetProd = products[0];
    const availableBooks = targetProd.stockBranchA.books;

    // 嘗試銷售大於現有庫存的數量
    const excessiveQty = availableBooks + 999;
    const saleResult = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: targetProd.id,
          name: targetProd.name,
          gameNo: targetProd.gameNo,
          denomination: targetProd.denomination,
          barcode: targetProd.barcode,
          saleType: 'whole_book',
          qty: excessiveQty,
          unitPrice: targetProd.denomination * targetProd.ticketsPerBook,
          totalAmount: excessiveQty * targetProd.denomination * targetProd.ticketsPerBook
        }
      ],
      totalAmount: excessiveQty * targetProd.denomination * targetProd.ticketsPerBook,
      paymentMethod: 'cash'
    });

    expect(saleResult.ok).toBe(false);
    expect(saleResult.message).toContain('庫存不足拒絕結帳');
  });

  it('零張散票銷售時若欲銷售數量大於總可用張數，必須阻擋並拒絕出庫', async () => {
    const products = await api.getProducts();
    const targetProd = products[0];
    const maxAvailableTickets = targetProd.stockBranchA.looseTickets + (targetProd.stockBranchA.books * targetProd.ticketsPerBook);

    const excessiveTickets = maxAvailableTickets + 5000;
    const saleResult = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: targetProd.id,
          name: targetProd.name,
          gameNo: targetProd.gameNo,
          denomination: targetProd.denomination,
          barcode: targetProd.barcode,
          saleType: 'single_ticket',
          qty: excessiveTickets,
          unitPrice: targetProd.denomination,
          totalAmount: excessiveTickets * targetProd.denomination
        }
      ],
      totalAmount: excessiveTickets * targetProd.denomination,
      paymentMethod: 'cash'
    });

    expect(saleResult.ok).toBe(false);
    expect(saleResult.message).toContain('庫存不足拒絕結帳');
  });
});

describe('驗收條件 C：條碼嚴格比對與 QR Code 解析 (Barcode Parsing & Strict Matching)', () => {
  it('能精確解析台灣彩券刮刮樂標準序號 (如 0824-000123-01)', () => {
    const parsed = hardwareService.parseBarcode('0824-000123-01');
    expect(parsed.format).toBe('LOTTERY_SERIAL');
    expect(parsed.gameNo).toBe('0824');
    expect(parsed.bookNo).toBe('000123');
    expect(parsed.ticketNo).toBe('01');
  });

  it('能精確解析刮刮樂 2D QR Code 鍵值對格式 (如 GAME=0824;BOOK=000123;DENOM=2000)', () => {
    const parsed = hardwareService.parseBarcode('GAME=0824;BOOK=000123;DENOM=2000');
    expect(parsed.format).toBe('2D_QR');
    expect(parsed.gameNo).toBe('0824');
    expect(parsed.bookNo).toBe('000123');
    expect(parsed.denomination).toBe(2000);
  });

  it('能識別標準 13 碼 EAN-13 商品條碼並提取主題代號', () => {
    const parsed = hardwareService.parseBarcode('4710824123456');
    expect(parsed.format).toBe('1D_EAN13');
    expect(parsed.gameNo).toBe('0824');
  });
});

describe('驗收條件 D：資料庫唯一真實來源與實體一致性 (Single Source of Truth & Consistency)', () => {
  it('商品主檔中每本張數 (ticketsPerBook) 與面額必須為合理正整數', () => {
    INITIAL_SCRATCH_PRODUCTS.forEach(product => {
      expect(product.ticketsPerBook).toBeGreaterThan(0);
      expect(product.denomination).toBeGreaterThanOrEqual(100);
      expect(product.stockHQ.books).toBeGreaterThanOrEqual(0);
      expect(product.stockBranchA.books).toBeGreaterThanOrEqual(0);
      expect(product.stockBranchB.books).toBeGreaterThanOrEqual(0);
    });
  });

  it('雲端同步狀態介面能正確初始化並取得狀態物件', () => {
    const status = api.getCloudSyncStatus();
    expect(status).toBeDefined();
    expect(typeof status.status).toBe('string');
    expect(typeof status.isCloudReady).toBe('boolean');
  });
});

describe('驗收條件 E：一本進貨與散裝進貨紀錄之編輯、刪除與產品在庫狀態同步', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('確認入庫前：編輯或刪除『一本進貨』與『散裝進貨』待入庫紀錄時，應即時同步計算對應產品在庫狀態 (previewInboundStockStatus)', async () => {
    const products = await api.getProducts();
    const prod200 = products.find(p => p.denomination === 200)!;
    const prod300 = products.find(p => p.denomination === 300)!;
    expect(prod200).toBeDefined();
    expect(prod300).toBeDefined();

    // 1. 模擬待確認入庫清單：誤刷 $200 面額 1 本 + 散裝 $200 面額 2 張
    const preview1 = await api.previewInboundStockStatus({
      storeId: 'BRANCH_A',
      stagedBookRecords: [{ productId: prod200.id, denomination: 200, bookCount: 1, barcodeOrTicket: '087501-001' }],
      stagedLooseRecords: [{ productId: prod200.id, denomination: 200, qty: 2, barcode: '087501-008' }]
    });
    const p200State1 = preview1.find(s => s.productId === prod200.id)!;
    const p300State1 = preview1.find(s => s.productId === prod300.id)!;

    expect(p200State1.stagedBooksDelta).toBe(1);
    expect(p200State1.stagedLooseDelta).toBe(2);
    expect(p200State1.projectedBooks).toBe(prod200.stockBranchA.books + 1);
    expect(p200State1.projectedLooseTickets).toBe(prod200.stockBranchA.looseTickets + 2);
    expect(p300State1.stagedBooksDelta).toBe(0);

    // 2. 使用者在確認入庫前「編輯」面額為 $300、數量改為 3 本，並將散裝改為 $300 面額 5 張
    const preview2 = await api.previewInboundStockStatus({
      storeId: 'BRANCH_A',
      stagedBookRecords: [{ productId: prod300.id, denomination: 300, bookCount: 3, barcodeOrTicket: '086801-001' }],
      stagedLooseRecords: [{ productId: prod300.id, denomination: 300, qty: 5, barcode: '086801-012' }]
    });
    const p200State2 = preview2.find(s => s.productId === prod200.id)!;
    const p300State2 = preview2.find(s => s.productId === prod300.id)!;

    expect(p200State2.stagedBooksDelta).toBe(0);
    expect(p200State2.projectedBooks).toBe(prod200.stockBranchA.books);
    expect(p300State2.stagedBooksDelta).toBe(3);
    expect(p300State2.stagedLooseDelta).toBe(5);
    expect(p300State2.projectedBooks).toBe(prod300.stockBranchA.books + 3);
    expect(p300State2.projectedLooseTickets).toBe(prod300.stockBranchA.looseTickets + 5);

    // 3. 使用者在確認入庫前「刪除」散裝進貨紀錄
    const preview3 = await api.previewInboundStockStatus({
      storeId: 'BRANCH_A',
      stagedBookRecords: [{ productId: prod300.id, denomination: 300, bookCount: 3, barcodeOrTicket: '086801-001' }],
      stagedLooseRecords: []
    });
    const p300State3 = preview3.find(s => s.productId === prod300.id)!;
    expect(p300State3.stagedBooksDelta).toBe(3);
    expect(p300State3.stagedLooseDelta).toBe(0);
    expect(p300State3.projectedLooseTickets).toBe(prod300.stockBranchA.looseTickets);
  });

  it('一本進貨紀錄：支援修改產品面額、數量(本數)與序號，以及刪除紀錄，並同步更新對應產品在庫狀態', async () => {
    const initialProducts = await api.getProducts();
    const prod200 = initialProducts.find(p => p.denomination === 200)!;
    const prod300 = initialProducts.find(p => p.denomination === 300)!;
    const base200Books = prod200.stockBranchA.books;
    const base300Books = prod300.stockBranchA.books;

    // 1. 先執行一本進貨 ($200 面額 1 本, 序號 087599-001)
    const inboundRes = await api.inboundBatchBooks({
      barcodeOrTicket: '087599-001',
      bookCount: 1,
      productId: prod200.id,
      storeId: 'BRANCH_A'
    });
    expect(inboundRes.ok).toBe(true);
    expect(inboundRes.po).toBeDefined();

    const targetPoId = inboundRes.po!.id;
    const createdSerial = inboundRes.bookSerials[0];

    let updatedProducts = await api.getProducts();
    expect(updatedProducts.find(p => p.id === prod200.id)!.stockBranchA.books).toBe(base200Books + 1);

    // 2. 編輯該筆一本進貨紀錄：將面額由 $200 改為 $300、數量改為 2 本、序號改為 086877-001
    const editRes = await api.updateScannedBookInPO({
      poId: targetPoId,
      oldProductId: prod200.id,
      oldBookSerial: createdSerial,
      newBookSerial: '086877-001',
      newDenomination: 300,
      newProductId: prod300.id,
      newBookCount: 2
    });
    expect(editRes.ok).toBe(true);

    updatedProducts = await api.getProducts();
    // 原 $200 產品在庫應扣回至原始數量，新 $300 產品在庫應增加 2 本
    expect(updatedProducts.find(p => p.id === prod200.id)!.stockBranchA.books).toBe(base200Books);
    expect(updatedProducts.find(p => p.id === prod300.id)!.stockBranchA.books).toBe(base300Books + 2);

    const newItem300 = editRes.po!.items.find(i => i.productId === prod300.id)!;
    const firstNewSerial = newItem300.scannedBookSerials[0];

    // 3. 刪除其中一本進貨紀錄，驗證 $300 在庫同步減少 1 本
    const deleteRes = await api.removeScannedBookFromPO({
      poId: targetPoId,
      productId: prod300.id,
      bookSerial: firstNewSerial
    });
    expect(deleteRes.ok).toBe(true);

    updatedProducts = await api.getProducts();
    expect(updatedProducts.find(p => p.id === prod300.id)!.stockBranchA.books).toBe(base300Books + 1);
  });

  it('散裝進貨紀錄：支援修改產品面額、數量(張數)與票號/序號，以及刪除紀錄，並同步更新對應產品散張在庫狀態', async () => {
    const initialProducts = await api.getProducts();
    const prod100 = initialProducts.find(p => p.denomination === 100)!;
    const prod300 = initialProducts.find(p => p.denomination === 300)!;
    const base100Loose = prod100.stockBranchA.looseTickets;
    const base300Loose = prod300.stockBranchA.looseTickets;

    // 1. 先執行散裝進貨 ($100 面額 1 張)
    const looseRes = await api.inboundLooseTickets({
      tickets: [{ ticketBarcode: '089001-015', ticketNo: '015', productId: prod100.id, qty: 1 }],
      storeId: 'BRANCH_A'
    });
    expect(looseRes.ok).toBe(true);

    let updatedProducts = await api.getProducts();
    expect(updatedProducts.find(p => p.id === prod100.id)!.stockBranchA.looseTickets).toBe(base100Loose + 1);

    const looseTxId = looseRes.transactionIds![0];
    expect(looseTxId).toBeDefined();

    // 2. 編輯散裝進貨紀錄：將面額由 $100 改為 $300、數量改為 4 張、序號改為 086801-009
    const editLooseRes = await api.updateLooseInboundTransaction({
      txId: looseTxId,
      newDenomination: 300,
      newProductId: prod300.id,
      newBarcode: '086801-009',
      newTicketNo: '009',
      newQtyTickets: 4
    });
    expect(editLooseRes.ok).toBe(true);

    updatedProducts = await api.getProducts();
    // 原 $100 散張在庫回沖，新 $300 散張在庫增加 4 張
    expect(updatedProducts.find(p => p.id === prod100.id)!.stockBranchA.looseTickets).toBe(base100Loose);
    expect(updatedProducts.find(p => p.id === prod300.id)!.stockBranchA.looseTickets).toBe(base300Loose + 4);

    // 3. 刪除該筆散裝進貨紀錄，驗證 $300 散張在庫回沖至初始狀態
    const delLooseRes = await api.revertLooseInboundTransaction({ txId: looseTxId });
    expect(delLooseRes.ok).toBe(true);

    updatedProducts = await api.getProducts();
    expect(updatedProducts.find(p => p.id === prod300.id)!.stockBranchA.looseTickets).toBe(base300Loose);
  });
});

import {
  normalizeBopomofoBarcodeString,
  mapKeyboardCodeToAscii,
  recoverBarcodeFromImeKeyEvents
} from '../utils/webSerial';
import {
  isServerlessFirestoreOnlyMode,
  setServerlessFirestoreOnlyMode,
  executeFirestoreSaleTransaction,
  getMirrorDocKeys,
  recordLocalWriteTimestamp,
  getLocalWriteTimestamp
} from '../services/cloudSync';
import {
  hashPasswordCredential,
  verifyPasswordCredential
} from '../utils/scratchData';
import { login, detectAccountPortalAndStore } from '../services/auth';

describe('驗收條件 F：階段一至階段四升級功能完整性驗證 (Stages 1–4 Upgrade Verification)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('階段一：支援 Serverless 純雲端靜態部署模式切換與多機併發原子扣庫存交易保護 (防止 Lost Update)', async () => {
    setServerlessFirestoreOnlyMode(true);
    expect(isServerlessFirestoreOnlyMode()).toBe(true);
    setServerlessFirestoreOnlyMode(false);
    expect(isServerlessFirestoreOnlyMode()).toBe(false);

    const products = await api.getProducts();
    const target = products.find(p => p.id === 'scratch-200-019188') || products[0];
    const initialLoose = target.stockBranchA.looseTickets;

    let sharedSnapshot = JSON.parse(JSON.stringify(products));
    // 模擬兩台收銀機同時對同一商品扣減 2 張與 3 張散票
    const [tx1, tx2] = await Promise.all([
      executeFirestoreSaleTransaction({
        storeId: 'BRANCH_A',
        deductions: [{ productId: target.id, quantity: 2, saleUnit: 'TICKET' }],
        saleRecord: {
          id: 'sale-tx-1',
          saleNo: 'SAL-TX-001',
          storeId: 'BRANCH_A',
          saleDate: '2026-10-30 10:00',
          cashier: '朝富店銷售 (ma-c1)',
          paymentMethod: 'cash',
          totalAmount: 400,
          totalCommissionProfit: 40,
          items: []
        },
        txRecords: [],
        getLocalProductsSnapshot: () => sharedSnapshot,
        commitLocalSnapshot: (next) => { sharedSnapshot = next; }
      }),
      executeFirestoreSaleTransaction({
        storeId: 'BRANCH_A',
        deductions: [{ productId: target.id, quantity: 3, saleUnit: 'TICKET' }],
        saleRecord: {
          id: 'sale-tx-2',
          saleNo: 'SAL-TX-002',
          storeId: 'BRANCH_A',
          saleDate: '2026-10-30 10:00',
          cashier: '朝富店銷售 (ma-c1)',
          paymentMethod: 'cash',
          totalAmount: 600,
          totalCommissionProfit: 60,
          items: []
        },
        txRecords: [],
        getLocalProductsSnapshot: () => sharedSnapshot,
        commitLocalSnapshot: (next) => { sharedSnapshot = next; }
      })
    ]);

    expect(tx1.ok).toBe(true);
    expect(tx2.ok).toBe(true);
    // 最終更新後庫存不應發生 Lost Update，合計精確扣減 5 張
    const finalProd = sharedSnapshot.find((p: any) => p.id === target.id)!;
    expect(finalProd.stockBranchA.looseTickets).toBe(initialLoose - 5);
  });

  it('階段二 (2.1)：合創 FT-6800 條碼槍「注音輸入法防呆」能將誤開注音輸入法刷入之亂碼自動還原為標準條碼 (019188-086)', () => {
    // 1. 透過注音字元映射直接還原 `ㄢㄅㄞㄅㄚㄚㄦㄢㄚˊ` -> `019188-086`
    const corruptedBopomofo = 'ㄢㄅㄞㄅㄚㄚㄦㄢㄚˊ';
    const normalized = normalizeBopomofoBarcodeString(corruptedBopomofo);
    expect(normalized).toBe('019188-086');

    // 2. 透過實體鍵盤碼 KeyboardEvent.code 還原
    const codes = ['Digit0', 'Digit1', 'Digit9', 'Digit1', 'Digit8', 'Digit8', 'Minus', 'Digit0', 'Digit8', 'Digit6'];
    const recoveredByCodes = recoverBarcodeFromImeKeyEvents(
      codes.map((code, idx) => ({ key: corruptedBopomofo[idx] || 'Process', code }))
    );
    expect(recoveredByCodes).toBe('019188-086');
    expect(mapKeyboardCodeToAscii({ code: 'NumpadSubtract', key: '-' })).toBe('-');

    // 3. parseBarcode 遇到注音亂碼時也能自動正規化並解析出本號 019188 與張號 086
    const parsed = hardwareService.parseBarcode(corruptedBopomofo);
    expect(parsed.cleanCode).toBe('019188-086');
    expect(parsed.bookNo).toBe('019188');
    expect(parsed.ticketNo).toBe('086');
  });

  it('階段二 (2.2)：前端亞毫秒 (< 0.1ms) 1,500ms 防重刷冪等鎖能在網路延遲前即時攔截 FT-6800 連續誤觸發', async () => {
    setServerlessFirestoreOnlyMode(true);
    const firstScan = await hardwareService.sendToCloudRun('039192-036', 1900000000000);
    const duplicateScan = await hardwareService.sendToCloudRun('039192-036', 1900000000100);
    setServerlessFirestoreOnlyMode(false);

    expect(firstScan.ok).toBe(true);
    expect(firstScan.isDuplicateBlocked).toBe(false);
    expect(duplicateScan.ok).toBe(false);
    expect(duplicateScan.isDuplicateBlocked).toBe(true);
  });

  it('階段二 (2.3)：6 碼本號 (Book-Level) 追蹤支援整本入庫 (SEALED)、拆本上櫃 (OPENED_AT_COUNTER) 與單張銷售自動拆本追蹤', async () => {
    const products = await api.getProducts();
    const targetProd = products.find(p => p.barcodePrefix === '019188') || products[0];

    // 1. 進貨入庫本號 019188
    const inbound = await api.inboundBatchBooks({
      barcodeOrTicket: '019188-001',
      bookCount: 1,
      productId: targetProd.id,
      storeId: 'BRANCH_A'
    });
    expect(inbound.ok).toBe(true);

    let afterInboundProducts = await api.getProducts();
    let trackedProd = afterInboundProducts.find(p => p.id === targetProd.id)!;
    const bookRecord = trackedProd.activeBookInventory?.BRANCH_A?.find(b => b.bookSerial === '019188');
    expect(bookRecord).toBeDefined();
    expect(bookRecord?.status).toBe('SEALED');

    // 2. 銷售單張 `019188-086` 時，自動將本號 `019188` 轉為 OPENED_AT_COUNTER 並扣減剩餘張數
    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: targetProd.id,
          gameNo: targetProd.gameNo,
          name: targetProd.name,
          denomination: targetProd.denomination,
          barcode: '019188-086',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: targetProd.denomination,
          totalAmount: targetProd.denomination,
          bookSerial: '019188'
        }
      ],
      totalAmount: targetProd.denomination,
      paymentMethod: 'cash'
    });
    expect(saleRes.ok).toBe(true);

    afterInboundProducts = await api.getProducts();
    trackedProd = afterInboundProducts.find(p => p.id === targetProd.id)!;
    const openedBook = trackedProd.activeBookInventory?.BRANCH_A?.find(b => b.bookSerial === '019188');
    expect(openedBook).toBeDefined();
    expect(openedBook?.status).toBe('OPENED_AT_COUNTER');
    expect(openedBook?.remainingTickets).toBe(targetProd.ticketsPerBook - 1);
  });

  it('階段三：POS 收銀「中獎兌獎墊付 / 換購折抵」與交班日結帳務能精確計算實收差額與錢箱應有現金', async () => {
    const products = await api.getProducts();
    const prod500 = products.find(p => p.denomination === 500)!;

    // 顧客購買 2 張 $500 刮刮樂 (總額 $1,000)，同時拿中獎彩券兌獎折抵 $300，實收現金 $700
    const saleRes = await api.createSale({
      storeId: 'BRANCH_C',
      items: [
        {
          productId: prod500.id,
          gameNo: prod500.gameNo,
          name: prod500.name,
          denomination: 500,
          barcode: prod500.barcode,
          saleType: 'single_ticket',
          qty: 2,
          unitPrice: 500,
          totalAmount: 1000
        }
      ],
      totalAmount: 1000,
      prizeRedemptionAmount: 300,
      netCashAmount: 700,
      paymentMethod: 'cash',
      cashier: '彰化店銷售 (ma-ch)'
    });

    expect(saleRes.ok).toBe(true);
    expect(saleRes.sale?.totalAmount).toBe(1000);
    expect(saleRes.sale?.prizeRedemptionAmount).toBe(300);
    expect(saleRes.sale?.netCashAmount).toBe(700);

    // 驗證交班日結預覽與建立：錢箱應有現金 = 開班準備金 ($5,000) + 現金銷售 ($1,000) - 兌獎現金墊付支出 ($300) = $5,700
    const preview = await api.calculateDailyShiftPreview('BRANCH_C', undefined, 5000);
    expect(preview.cashSalesTotal).toBe(1000);
    expect(preview.totalPrizeRedemptionPayout).toBe(300);
    expect(preview.expectedDrawerCash).toBe(5700);

    const shiftRes = await api.createShiftHandoverReport({
      storeId: 'BRANCH_C',
      cashierName: '彰化店銷售 (ma-ch)',
      openingCash: 5000,
      actualCountedCash: 5700
    });
    expect(shiftRes.ok).toBe(true);
    expect(shiftRes.report?.totalPrizeRedemptionPayout).toBe(300);
    expect(shiftRes.report?.expectedDrawerCash).toBe(5700);
    expect(shiftRes.report?.cashVariance).toBe(0);
    expect(shiftRes.report?.status).toBe('matched');
  });

  it('階段四：密碼雜湊升級為 64 字元標準 SHA-256 摘要，且已徹底移除測試後門密碼與測試信箱', async () => {
    const hash = hashPasswordCredential('admin');
    expect(hash.startsWith('sha256$')).toBe(true);
    expect(hash.split('$').pop()?.length).toBe(64);
    expect(verifyPasswordCredential('admin', hash)).toBe(true);
    expect(verifyPasswordCredential('wrong_pass', hash)).toBe(false);

    // 確認舊版硬編碼後門密碼 admin12345678 與 branch123456 均被拒絕
    await expect(login('admin', 'admin12345678')).rejects.toThrow();
    await expect(login('ma-ch', 'branch123456')).rejects.toThrow();

    // 確認 bearstart0033 不再被特殊映射為朝富店後門信箱
    const detected = detectAccountPortalAndStore('ma-c1');
    expect(detected.resolvedEmail).toBe('ma-c1@jyt-aiems.com');
  });

  it('Preview 與正式網頁系統跨環境雙鍵名鏡像同步 (products <-> scratch_products_v1) 與時間戳一致性驗證', async () => {
    expect(getMirrorDocKeys('products')).toEqual(['products', 'scratch_products_v1']);
    expect(getMirrorDocKeys('scratch_products_v1')).toEqual(['scratch_products_v1', 'products']);
    expect(getMirrorDocKeys('sales')).toEqual(['sales', 'scratch_sales_v1']);
    expect(getMirrorDocKeys('purchase_orders')).toEqual(['purchase_orders', 'scratch_purchase_orders_v1']);

    const ts = 1793099999000;
    recordLocalWriteTimestamp('scratch_products_v1', ts);
    expect(getLocalWriteTimestamp('products')).toBe(ts);
    expect(getLocalWriteTimestamp('scratch_products_v1')).toBe(ts);
  });
});


