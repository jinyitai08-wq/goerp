import { describe, it, expect, beforeEach } from 'vitest';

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
    get length() {
      return store.size;
    }
  } as Storage;
}

import { parseTaiwanLotteryBarcode, expandBookBarcodeRange } from '../utils/scratchBarcodeRules';
import {
  recordLocalWriteTimestamp,
  getLocalWriteTimestamp,
  shouldApplyRemoteSnapshot,
  isFirestoreQuotaExhausted,
  markFirestoreQuotaExhausted,
  resetFirestoreQuotaCircuit
} from '../services/cloudSync';
import { api } from '../services/api';
import { login, updateUserPassword } from '../services/auth';
import { hardwareService } from '../utils/webSerial';

describe('實拍 DataMatrix 10 碼前導 0 解析、掉字防呆與雲端同步/帳號密碼持久性測試', () => {
  beforeEach(() => {
    localStorage.clear();
    markFirestoreQuotaExhausted();
  });

  it('應正確解析實拍 DataMatrix 10 碼前導 0 條碼 0019188086 為本號 019188、張號 086 且 isComplete = true', () => {
    const parsed = parseTaiwanLotteryBarcode('0019188086');
    expect(parsed.bookSerial).toBe('019188');
    expect(parsed.ticketNo).toBe(86);
    expect(parsed.ticketNoString).toBe('086');
    expect(parsed.standardTicketCode).toBe('019188-086');
    expect(parsed.isComplete).toBe(true);

    const parsed039192 = parseTaiwanLotteryBarcode('0039192036');
    expect(parsed039192.bookSerial).toBe('039192');
    expect(parsed039192.ticketNo).toBe(36);
    expect(parsed039192.ticketNoString).toBe('036');
    expect(parsed039192.standardTicketCode).toBe('039192-036');
    expect(parsed039192.isComplete).toBe(true);
  });

  it('當 10 碼條碼掉最後一碼變成 9 碼 001918808 (張號 808 > 100) 時，應標記 isComplete = false 防止誤入帳', () => {
    const truncated = parseTaiwanLotteryBarcode('001918808');
    expect(truncated.ticketNo).toBe(808);
    expect(truncated.isComplete).toBe(false);
  });

  it('expandBookBarcodeRange 展開整本號段時應同時包含 10 碼前導 0 條碼變體', () => {
    const expanded = expandBookBarcodeRange('0019188001', 200);
    expect(expanded.bookSerial).toBe('019188');
    expect(expanded.ticketCount).toBe(100);
    expect(expanded.ticketBarcodes).toContain('019188-086');
    expect(expanded.ticketBarcodes).toContain('019188086');
    expect(expanded.ticketBarcodes).toContain('0019188086');
  });

  it('雲端時間戳防護：較舊的遠端快照不得覆蓋較新的本機修改', () => {
    const now = 1793005900000;
    recordLocalWriteTimestamp('products', now);
    expect(getLocalWriteTimestamp('products')).toBe(now);

    // 遠端時間戳較舊 -> 拒絕覆蓋
    expect(shouldApplyRemoteSnapshot('products', now - 5000)).toBe(false);
    // 遠端時間戳較新 -> 允許覆蓋並更新基準
    expect(shouldApplyRemoteSnapshot('products', now + 5000)).toBe(true);
    expect(getLocalWriteTimestamp('products')).toBe(now + 5000);
  });

  it('修改密碼後，即使清除本機 v5 初始化旗標模擬新瀏覽器，亦不得將已修改的密碼重設回 admin', async () => {
    const adminUser = await login('admin', 'admin', 'HQ', 'HQ');
    expect(adminUser.username).toBe('admin');

    // 修改分店 ma-c1 密碼為 chaofu888
    await updateUserPassword('usr-bra-01', 'chaofu888');

    // 模擬另一個瀏覽器或清除本機 localStorage flag 但保留雲端同步下來的帳號與 hq_config
    localStorage.removeItem('scratch_wms_auth_v5_member_accounts_sync');

    // 重新讀取帳號，確認 ma-c1 密碼未被重設為 admin
    await expect(login('ma-c1', 'admin', 'BRANCH_A', 'BRANCH')).rejects.toThrow();
    const branchUser = await login('ma-c1', 'chaofu888', 'BRANCH_A', 'BRANCH');
    expect(branchUser.username).toBe('ma-c1');
    expect(branchUser.storeId).toBe('BRANCH_A');
  });

  it('createSale 應依據各品項實際 commissionRate 計算佣金利潤', async () => {
    const products = await api.getProducts();
    const prod = products[0];
    prod.commissionRate = 0.08;
    prod.stockBranchA.books = 5;
    localStorage.setItem('scratch_wms_products', JSON.stringify(products));

    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          gameNo: prod.gameNo,
          name: prod.name,
          denomination: prod.denomination,
          barcode: prod.barcode,
          saleType: 'whole_book',
          qty: 1,
          unitPrice: prod.bookPrice,
          totalAmount: prod.bookPrice
        }
      ],
      totalAmount: prod.bookPrice,
      paymentMethod: 'cash'
    });

    expect(saleRes.ok).toBe(true);
    expect(saleRes.sale?.totalCommissionProfit).toBe(Math.round(prod.bookPrice * 0.08));
  });

  it('FT-6800 鍵盤緩衝區速率診斷與 50ms DataMatrix 視覺化校準測試應正確判定最佳閾值與異常斷字', () => {
    hardwareService.updateWorkstationConfig({ interKeySpeedThresholdMs: 50 });

    const optimalReport = hardwareService.runKeyboardBufferCalibrationTest('FT6800_10DIGIT_0019188086');
    expect(optimalReport.verdict).toBe('OPTIMAL');
    expect(optimalReport.is50msOptimal).toBe(true);
    expect(optimalReport.isComplete).toBe(true);
    expect(optimalReport.parsedCode).toBe('019188-086');
    expect(optimalReport.maxIntervalMs).toBeLessThan(15);

    const breachReport = hardwareService.runKeyboardBufferCalibrationTest('THRESHOLD_BREACH_65MS');
    expect(breachReport.verdict).toBe('THRESHOLD_EXCEEDED');
    expect(breachReport.is50msOptimal).toBe(false);
    expect(breachReport.bufferResetCount).toBeGreaterThan(0);

    const humanReport = hardwareService.runKeyboardBufferCalibrationTest('HUMAN_TYPING_120MS');
    expect(humanReport.verdict).toBe('HUMAN_REJECTED');
    expect(humanReport.is50msOptimal).toBe(true);
  });

  it('Firestore 配額耗盡斷路器 (Quota Circuit Breaker) 觸發後應阻擋後續直接寫入並支援重置', () => {
    resetFirestoreQuotaCircuit();
    expect(isFirestoreQuotaExhausted()).toBe(false);
    markFirestoreQuotaExhausted();
    expect(isFirestoreQuotaExhausted()).toBe(true);
    resetFirestoreQuotaCircuit();
    expect(isFirestoreQuotaExhausted()).toBe(false);
    markFirestoreQuotaExhausted();
  });

  it('應包含 $300 元刮刮樂品項 (0828 無敵拉霸機) 並支援 $300 元散裝進貨、已入庫修改與沖正回滾', async () => {
    const products = await api.getProducts();
    const p300 = products.find(p => Number(p.denomination) === 300);
    const p200 = products.find(p => Number(p.denomination) === 200);
    expect(p300).toBeDefined();
    expect(p200).toBeDefined();
    expect(p300?.denomination).toBe(300);
    expect(p300?.ticketsPerBook).toBe(100);

    const initialLoose300 = p300!.stockBranchA.looseTickets;
    const initialLoose200 = p200!.stockBranchA.looseTickets;

    // 1. 散裝進貨 $300 元彩券 2 張至 BRANCH_A (朝富店)
    const inboundRes = await api.inboundLooseTickets({
      tickets: [
        {
          productId: p300!.id,
          ticketBarcode: '082801-018',
          ticketNo: '018',
          qty: 2
        }
      ],
      storeId: 'BRANCH_A',
      operatorName: 'ma-c1'
    });
    expect(inboundRes.ok).toBe(true);
    expect(inboundRes.inboundCount).toBe(2);
    expect(inboundRes.transactionIds?.length).toBe(1);
    const txId = inboundRes.transactionIds![0];

    let afterInProducts = await api.getProducts();
    expect(afterInProducts.find(p => p.id === p300!.id)!.stockBranchA.looseTickets).toBe(initialLoose300 + 2);

    // 2. 修改已入庫散裝紀錄：將張數由 2 張改為 5 張，並改為 $200 品項、條碼改為 088801-025
    const updateRes = await api.updateLooseInboundTransaction({
      txId,
      newProductId: p200!.id,
      newBarcode: '088801-025',
      newQtyTickets: 5,
      newStoreId: 'BRANCH_A'
    });
    expect(updateRes.ok).toBe(true);

    afterInProducts = await api.getProducts();
    // 原 $300 品項應扣回 2 張，回到初始值
    expect(afterInProducts.find(p => p.id === p300!.id)!.stockBranchA.looseTickets).toBe(initialLoose300);
    // 新 $200 品項應增加 5 張
    expect(afterInProducts.find(p => p.id === p200!.id)!.stockBranchA.looseTickets).toBe(initialLoose200 + 5);

    // 3. 沖正移除該筆散裝進貨紀錄
    const revertRes = await api.revertLooseInboundTransaction({
      txId,
      reason: '測試沖正散裝入庫'
    });
    expect(revertRes.ok).toBe(true);

    afterInProducts = await api.getProducts();
    expect(afterInProducts.find(p => p.id === p200!.id)!.stockBranchA.looseTickets).toBe(initialLoose200);
  });

  it('一本進貨 (整批進貨) 應支援已入庫本號/面額修改、整單進貨本數修正與單本沖正回滾', async () => {
    const products = await api.getProducts();
    const p200 = products.find(p => Number(p.denomination) === 200)!;
    const p300 = products.find(p => Number(p.denomination) === 300)!;

    const initialBooks200 = p200.stockBranchA.books;
    const initialBooks300 = p300.stockBranchA.books;

    // 1. 先執行一本進貨 ($200 品項刷入 1 本 019188001 至 BRANCH_A)
    const batchRes = await api.inboundBatchBooks({
      barcodeOrTicket: '0019188001',
      bookCount: 1,
      productId: p200.id,
      storeId: 'BRANCH_A',
      operatorName: 'ma-c1'
    });
    expect(batchRes.ok).toBe(true);
    const poId = batchRes.po!.id;
    const oldItem = batchRes.po!.items.find(i => i.productId === p200.id);
    expect(oldItem?.scannedBooks?.length).toBe(1);
    const oldBookSerial = oldItem!.scannedBooks![0].bookSerial;

    let updatedProds = await api.getProducts();
    expect(updatedProds.find(p => p.id === p200.id)!.stockBranchA.books).toBe(initialBooks200 + 1);

    // 2. 修改已入庫之一本進貨：將誤刷為 $200 的整本改為 $300 品項，本號改為 082899001
    const modBookRes = await api.updateScannedBookInPO({
      poId,
      oldProductId: p200.id,
      oldBookSerial,
      newProductId: p300.id,
      newBookSerial: '082899001',
      newTargetStore: 'BRANCH_A'
    });
    expect(modBookRes.ok).toBe(true);
    const newItem = modBookRes.po?.items.find(i => i.productId === p300.id);
    expect(newItem?.scannedBooks?.[0]?.bookSerial).toBe('082899');

    updatedProds = await api.getProducts();
    // $200 應扣回 1 本，$300 應增加 1 本
    expect(updatedProds.find(p => p.id === p200.id)!.stockBranchA.books).toBe(initialBooks200);
    expect(updatedProds.find(p => p.id === p300.id)!.stockBranchA.books).toBe(initialBooks300 + 1);

    // 3. 整單修改進貨單已驗收本數：將 $300 已驗收本數由 1 本改為 3 本
    const currentPO = (await api.getPurchaseOrders()).find(po => po.id === poId)!;
    const modPORes = await api.updatePurchaseOrderStockIn({
      poId,
      targetStore: 'BRANCH_A',
      notes: '修正進貨本數為 3 本',
      items: currentPO.items.map(item =>
        item.productId === p300.id
          ? { productId: item.productId, orderBooks: 3, receivedBooks: 3 }
          : { productId: item.productId, orderBooks: item.orderBooks, receivedBooks: item.receivedBooks }
      )
    });
    expect(modPORes.ok).toBe(true);

    updatedProds = await api.getProducts();
    expect(updatedProds.find(p => p.id === p300.id)!.stockBranchA.books).toBe(initialBooks300 + 3);

    // 4. 沖正移除單本已驗收彩券 (扣減 1 本)
    const removeBookRes = await api.removeScannedBookFromPO({
      poId,
      productId: p300.id,
      bookSerial: '082899',
      reason: '測試單本沖正'
    });
    expect(removeBookRes.ok).toBe(true);

    updatedProds = await api.getProducts();
    expect(updatedProds.find(p => p.id === p300.id)!.stockBranchA.books).toBe(initialBooks300 + 2);
  });

  it('Firebase 升級後應自動清除舊版長時斷路器紀錄並保護 5xxx 正式期別（如 5162 錢進888）不被誤判為舊樣張', () => {
    const store = new Map<string, string>();
    const prevSessionStorage = (globalThis as any).sessionStorage;
    (globalThis as any).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k)
    };
    try {
      resetFirestoreQuotaCircuit();
      // 模擬升級前殘留於 sessionStorage 之 15 分鐘舊斷路器時間戳
      (globalThis as any).sessionStorage.setItem('scratch_fs_quota_circuit_v1', String(Date.now() + 14 * 60 * 1000));
      expect(isFirestoreQuotaExhausted()).toBe(false);
      expect((globalThis as any).sessionStorage.getItem('scratch_fs_quota_circuit_v1')).toBeNull();
    } finally {
      (globalThis as any).sessionStorage = prevSessionStorage;
    }

    // 確認 5xxx 正式期別即使使用舊 ID 也不會被歸類為空庫存舊樣張
    const check = api.detectDuplicateOrLegacyProducts([
      {
        id: 'scratch-200-01',
        gameNo: '5162',
        name: '錢進888',
        denomination: 100,
        ticketsPerBook: 100,
        bookPrice: 10000,
        commissionRate: 0.1,
        costPerBook: 9000,
        barcode: '039192-036',
        barcodePrefix: '039192',
        qrFormat: '',
        winRate: 33.15,
        topPrize: '80萬',
        topPrizeCount: 7,
        status: 'active',
        publishDate: '2026-01-10',
        redemptionEndDate: '2027-12-31',
        safetyStockBooks: 2,
        primaryBin: 'HQ-A01',
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0
      } as any
    ]);
    expect(check.zeroStockSampleProducts.length).toBe(0);
  });
});



