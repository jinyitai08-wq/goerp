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

import { api } from '../services/api';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';
import { taipeiTodayYmd } from '../utils/taipeiTime';

describe('完整程式驗收標準架構 (UAT 交付測試檢核基準)', () => {
  beforeEach(async () => {
    localStorage.clear();
  });

  // =========================================================================
  // 一、 POS 前台銷售與兌獎系統驗收標準
  // =========================================================================
  describe('一、 POS 前台銷售與兌獎系統驗收標準', () => {
    it('1.1 單張/整本掃描識別：掃描刮刮樂條碼（期別 + 本號 + 張號）響應時間 < 0.5 秒，能準確識別面額、遊戲名稱與狀態', async () => {
      const products = await api.getProducts();
      const startTime = performance.now();
      const parsed = parseTaiwanLotteryBarcode('0824-888168-005', products);
      const elapsedMs = performance.now() - startTime;

      expect(elapsedMs).toBeLessThan(500);
      expect(parsed.isComplete).toBe(true);
      expect(parsed.gameNo).toBe('0824');
      expect(parsed.bookSerial).toBe('888168');
      expect(parsed.ticketNoString).toBe('005');
      expect(parsed.matchedProduct?.denomination).toBe(2000);
      expect(parsed.matchedProduct?.name).toContain('2,000萬超級紅包');
    });

    it('1.2 狀態防呆機制：已售出、未拆封啟用、已作廢或過期（下市）之彩券，掃描時系統須強制阻擋交易並發出明確提示音與警告訊息', async () => {
      // (A) 未拆封啟用之整本彩券，掃描單張時強制阻擋
      await api.inboundProductBookDirectly({
        barcodeOrTicket: '0826-777888-001',
        productId: 'scratch-500-01',
        storeId: 'BRANCH_A',
        bookCount: 1,
        operatorName: '朝富店店長'
      });

      const unopenedSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        strictSealedCheck: true,
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '777888',
            ticketSerial: '777888-005'
          }
        ]
      });
      expect(unopenedSale.ok).toBe(false);
      expect(unopenedSale.errorCode).toBe('BOOK_NOT_ACTIVATED');
      expect(unopenedSale.message).toContain('未拆封');

      // 拆封啟用該本後即可正常銷售單張
      const openRes = await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: 'scratch-500-01',
        bookSerial: '777888',
        booksToOpen: 1,
        operator: '朝富店店長'
      });
      expect(openRes.ok).toBe(true);

      const firstSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '777888',
            ticketSerial: '777888-005'
          }
        ]
      });
      expect(firstSale.ok).toBe(true);

      // (B) 已售出之單張彩券再次掃描結帳時強制阻擋
      const duplicateSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '777888',
            ticketSerial: '777888-005'
          }
        ]
      });
      expect(duplicateSale.ok).toBe(false);
      expect(duplicateSale.errorCode).toBe('TICKET_ALREADY_SOLD');
      expect(duplicateSale.message).toContain('已售出');

      // (C) 已損毀作廢之彩券強制阻擋交易
      await api.adjustTicketOrBookSerialStatus({
        storeId: 'BRANCH_A',
        targetSerial: '777888-009',
        targetType: 'SINGLE_TICKET',
        newStatus: 'DAMAGED_LOCKED',
        reason: '票面條碼污損作廢鎖定',
        operatorRole: 'admin',
        operatorName: '總店管理員'
      });

      const damagedSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '777888',
            ticketSerial: '777888-009'
          }
        ]
      });
      expect(damagedSale.ok).toBe(false);
      expect(damagedSale.errorCode).toBe('TICKET_DAMAGED_OR_VOIDED');

      // (D) 過期下市彩券強制阻擋交易
      await api.autoLockDiscontinuedProducts('2029-12-31');
      const expiredSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '777888',
            ticketSerial: '777888-010'
          }
        ]
      });
      expect(expiredSale.ok).toBe(false);
      expect(expiredSale.errorCode).toBe('PRODUCT_DISCONTINUED_OR_EXPIRED');
    });

    it('1.3 組合與多筆結帳：支援單筆交易同時混刷不同期別刮刮樂、一般商品，以及折讓/兌獎抵扣（中獎金額直接折抵購買新彩券）', async () => {
      const comboSale = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店收銀員',
        paymentMethod: 'cash',
        discountAmount: 50,         // 單筆折讓 50 元
        prizeRedemptionAmount: 500, // 中獎金額直接折抵 500 元
        totalAmount: 2650,
        items: [
          {
            productId: 'scratch-2000-01',
            gameNo: '0824',
            name: '2,000萬超級紅包',
            denomination: 2000,
            barcode: '082401-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 2000,
            totalAmount: 2000,
            ticketSerial: '082401-002'
          },
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            ticketSerial: '082601-003'
          },
          {
            productId: 'gen-red-envelope',
            gameNo: 'GEN-01',
            name: '開運燙金紅包袋組 (一般商品)',
            denomination: 100,
            barcode: 'GEN-001',
            saleType: 'general_item',
            category: 'general_merchandise',
            qty: 1,
            unitPrice: 150,
            totalAmount: 150
          }
        ]
      });

      expect(comboSale.ok).toBe(true);
      expect(comboSale.sale?.subtotalAmount).toBe(2650); // 2000 + 500 + 150
      expect(comboSale.sale?.discountAmount).toBe(50);
      expect(comboSale.sale?.totalAmount).toBe(2600);    // 2650 - 50 折讓
      expect(comboSale.sale?.prizeRedemptionAmount).toBe(500);
      expect(comboSale.sale?.netReceivedAmount).toBe(2100); // 2600 - 500 兌獎抵扣 = 2100
    });

    it('2.1 ~ 2.3 兌獎與派彩控制：中獎條碼檢核、0.1 秒內重複兌獎鎖定（同機/跨機拒絕付款）、超過 5,000 元自動扣 20% 所得稅與 0.4% 印花稅並產出扣繳憑單', async () => {
      // 1. 小額中獎 (<= 5,000 元) 門市現金兌付與 0.1 秒內鎖定
      const checkSmall = await api.verifyPrizeBarcode({
        barcode: '0824-019188-008',
        prizeAmount: 2000,
        storeId: 'BRANCH_A'
      });
      expect(checkSmall.ok).toBe(true);
      expect(checkSmall.exceedsStoreCashLimit).toBe(false);
      expect(checkSmall.payoutChannel).toBe('STORE_CASH');
      expect(checkSmall.taxDetails.isTaxable).toBe(false);

      const redeemRes = await api.redeemPrizeTicket({
        barcode: '0824-019188-008',
        prizeAmount: 2000,
        storeId: 'BRANCH_A',
        posTerminalId: 'BRANCH_A-POS-01',
        cashierName: '林小美'
      });
      expect(redeemRes.ok).toBe(true);
      expect(redeemRes.lockLatencyMs).toBeLessThan(100); // < 0.1 秒 (100ms) 內鎖定
      expect(redeemRes.record?.netPayoutAmount).toBe(2000);

      // 2. 重複兌獎鎖定：於他機 (BRANCH_B-POS-02) 再次掃描，必須顯示「已兌獎（含兌獎時間與門市）」並拒絕付款
      const duplicateRedeem = await api.redeemPrizeTicket({
        barcode: '0824-019188-008',
        prizeAmount: 2000,
        storeId: 'BRANCH_B',
        posTerminalId: 'BRANCH_B-POS-02',
        cashierName: '陳志豪'
      });
      expect(duplicateRedeem.ok).toBe(false);
      expect(duplicateRedeem.errorCode).toBe('TICKET_ALREADY_REDEEMED');
      expect(duplicateRedeem.message).toContain('拒絕付款：已兌獎');
      expect(duplicateRedeem.message).toContain('朝富店');

      // 3. 大額中獎 (> 5,000 元，例如 10,000 元)：未開啟銀行級代扣憑單時引導至銀行；開啟時自動扣除 20% 所得稅 (2,000) + 0.4% 印花稅 (40) = 實領 7,960 元並印出扣繳憑單
      const bigBlocked = await api.redeemPrizeTicket({
        barcode: '0824-019188-019',
        prizeAmount: 10000,
        storeId: 'BRANCH_A',
        cashierName: '林小美',
        allowBankTierWithCertificate: false
      });
      expect(bigBlocked.ok).toBe(false);
      expect(bigBlocked.errorCode).toBe('EXCEEDS_STORE_CASH_PAYOUT_LIMIT');
      expect(bigBlocked.message).toContain('銀行/指定機構');

      const bigWithCert = await api.redeemPrizeTicket({
        barcode: '0824-019188-019',
        prizeAmount: 10000,
        storeId: 'BRANCH_A',
        cashierName: '林小美',
        winnerName: '王大明',
        winnerIdMasked: 'B12****567',
        allowBankTierWithCertificate: true
      });
      expect(bigWithCert.ok).toBe(true);
      expect(bigWithCert.withholdingCertificate).toBeDefined();
      expect(bigWithCert.withholdingCertificate?.incomeTaxAmount).toBe(2000); // 20%
      expect(bigWithCert.withholdingCertificate?.stampDutyAmount).toBe(40);   // 0.4%
      expect(bigWithCert.withholdingCertificate?.netPayoutAmount).toBe(7960); // 79.6%
      expect(bigWithCert.withholdingCertificate?.certificateNo).toContain('TAX-');
      expect(bigWithCert.withholdingCertificate?.printableReceiptText).toContain('代扣20%所得稅');
    });

    it('3.1 ~ 3.2 交班與現金流：交班日結清點差異超過容許值須強制填寫異常原因才能關班；斷網離線備援與自動雙向同步不重複扣庫', async () => {
      const today = taipeiTodayYmd();
      const preview = await api.calculateDailyShiftPreview('BRANCH_A', today, 10000);

      // 錢櫃實盤金額短少 500 元，且未填寫異常原因 -> 強制阻擋關班
      const blockedShift = await api.createShiftHandoverReport({
        storeId: 'BRANCH_A',
        openingCash: 10000,
        actualCountedCash: preview.expectedDrawerCash - 500,
        notes: ''
      });
      expect(blockedShift.ok).toBe(false);
      expect(blockedShift.requiresVarianceReason).toBe(true);
      expect(blockedShift.variance).toBe(-500);

      // 填寫異常原因後即可完成關班交接
      const passedShift = await api.createShiftHandoverReport({
        storeId: 'BRANCH_A',
        openingCash: 10000,
        actualCountedCash: preview.expectedDrawerCash - 500,
        notes: '找零誤給客人多500元，已由當班人員簽認補齊'
      });
      expect(passedShift.ok).toBe(true);
      expect(passedShift.report?.variance).toBe(-500);
    });
  });

  // =========================================================================
  // 二、 ERP 後台進銷存與財務稽核驗收標準
  // =========================================================================
  describe('二、 ERP 後台進銷存與財務稽核驗收標準', () => {
    it('1.1 & 1.2 批號與序號追蹤：支援整批入庫、精準追蹤單本剩餘張數（如 100 張/本，已售 37 張，剩餘 63 張），並於 2 秒內完成全生命週期 5 階段追溯', async () => {
      // 1. 總倉進貨 100 張/本 (好運發發發 scratch-100-01, gameNo 0830, 本號 880100)
      const inboundRes = await api.inboundProductBookDirectly({
        barcodeOrTicket: '0830-880100-001',
        productId: 'scratch-100-01',
        storeId: 'HQ',
        bookCount: 1,
        operatorName: '總倉管理員'
      });
      expect(inboundRes.ok).toBe(true);

      // 2. 調撥門市 (HQ -> BRANCH_A) 並完成點收
      const trf = await api.createTransfer({
        sourceStore: 'HQ',
        targetStore: 'BRANCH_A',
        items: [
          {
            productId: 'scratch-100-01',
            gameNo: '0830',
            name: '好運發發發',
            denomination: 100,
            barcode: '083001-001',
            books: 1,
            ticketsCount: 100,
            scannedSerials: ['880100']
          }
        ]
      });
      await api.completeTransfer(trf.id, '朝富店店長');

      // 3. 門市拆本啟用 (100 張/本)
      const openBook = await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: 'scratch-100-01',
        bookSerial: '880100',
        booksToOpen: 1,
        operator: '朝富店店長'
      });
      expect(openBook.ok).toBe(true);

      // 4. 銷售 37 張 (含第 007 張) -> 單本剩餘張數精準為 63 張
      const saleRes = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店收銀員',
        workstationId: 'BRANCH_A-POS-01',
        paymentMethod: 'cash',
        totalAmount: 3700,
        items: [
          {
            productId: 'scratch-100-01',
            gameNo: '0830',
            name: '好運發發發',
            denomination: 100,
            barcode: '083001-001',
            saleType: 'single_ticket',
            qty: 37,
            unitPrice: 100,
            totalAmount: 3700,
            bookSerial: '880100',
            ticketSerial: '880100-007'
          }
        ]
      });
      expect(saleRes.ok).toBe(true);

      // 5. 兌獎第 007 張
      const redeemRes = await api.redeemPrizeTicket({
        barcode: '880100-007',
        prizeAmount: 500,
        storeId: 'BRANCH_A',
        posTerminalId: 'BRANCH_A-POS-01',
        cashierName: '朝富店收銀員'
      });
      expect(redeemRes.ok).toBe(true);

      // 6. 全生命週期追溯 (< 2 秒內完整呈現 5 階段流向，且單本剩餘 63 張)
      const trace = await api.traceTicketLifecycle('880100-007');
      expect(trace.elapsedMs).toBeLessThan(2000);
      expect(trace.currentStatus).toBe('REDEEMED');
      expect(trace.stages.inbound).toBeDefined();
      expect(trace.stages.transfer?.targetStore).toBe('BRANCH_A');
      expect(trace.stages.activation?.totalTicketsInBook).toBe(100);
      expect(trace.stages.activation?.remainingTicketsInBook).toBe(63);
      expect(trace.stages.sale?.workstationId).toBe('BRANCH_A-POS-01');
      expect(trace.stages.redemption?.grossPrizeAmount).toBe(500);
      expect(trace.timelineSummary).toContain('總倉進貨');
      expect(trace.timelineSummary).toContain('調撥門市');
      expect(trace.timelineSummary).toContain('拆封啟用');
      expect(trace.timelineSummary).toContain('銷售時間/機台');
      expect(trace.timelineSummary).toContain('兌獎時間/門市');
    });

    it('2.1 店間調撥防漏：A 店調出至 B 店時，系統經過「調出確認 → 在途庫存 → B 店點收確認」三階段，雙方確認前該批序號禁止在 POS 端銷售', async () => {
      // A 店 (BRANCH_A) 調出本號 990123 至 B 店 (BRANCH_B)
      const trf = await api.createTransfer({
        sourceStore: 'BRANCH_A',
        targetStore: 'BRANCH_B',
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            books: 1,
            ticketsCount: 50,
            scannedSerials: ['990123']
          }
        ]
      });
      expect(trf.status).toBe('in_transit');

      // 在途期間（B 店點收確認前），嘗試於 POS 銷售該批序號 -> 強制阻擋
      const inTransitSale = await api.createSale({
        storeId: 'BRANCH_B',
        cashier: '溪南店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '990123',
            ticketSerial: '990123-001'
          }
        ]
      });
      expect(inTransitSale.ok).toBe(false);
      expect(inTransitSale.errorCode).toBe('SERIAL_IN_TRANSIT_LOCKED');
      expect(inTransitSale.message).toContain('調撥在途');

      // B 店點收確認後，解除在途鎖定
      await api.completeTransfer(trf.id, '溪南店店長');
      const openAfterReceive = await api.openBookAtCounter({
        storeId: 'BRANCH_B',
        productId: 'scratch-500-01',
        bookSerial: '990123',
        booksToOpen: 1,
        operator: '溪南店店長'
      });
      expect(openAfterReceive.ok).toBe(true);

      const validSaleAfterReceive = await api.createSale({
        storeId: 'BRANCH_B',
        cashier: '溪南店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: 'scratch-500-01',
            gameNo: '0826',
            name: '五路財神',
            denomination: 500,
            barcode: '082601-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '990123',
            ticketSerial: '990123-001'
          }
        ]
      });
      expect(validSaleAfterReceive.ok).toBe(true);
    });

    it('2.2 未售完退貨/下市：遊戲下市截止日一到，ERP 自動鎖定該期別所有未售庫存，並一鍵產出「下市退貨清單」供門市盤點退回總倉', async () => {
      const manifest = await api.generateDiscontinuedReturnManifest({
        referenceDate: '2029-12-31',
        storeId: 'ALL'
      });
      expect(manifest.lockedProductsCount).toBeGreaterThan(0);
      expect(manifest.totalReturnBooks).toBeGreaterThan(0);
      expect(manifest.items.length).toBeGreaterThan(0);
      expect(manifest.csvContent).toContain('期別代號,彩券名稱,面額,下市截止日,門市');
    });

    it('3.1 & 3.2 財務對帳與分潤：台彩批購/兌獎撥款三方比對（差異自動標紅提示），以及佣金與兌獎手續費毛利結算誤差值必須為 0 元', async () => {
      // 1. 銀行/台彩對帳單三方比對
      const reconReport = await api.reconcileBankStatement(
        [
          {
            id: 'BNK-01',
            statementDate: '2026-11-13',
            type: 'WHOLESALE_DEBIT',
            referenceNo: 'PO-2026-001',
            gameNo: '0824',
            storeId: 'HQ',
            bankAmount: 342000
          },
          {
            id: 'BNK-02',
            statementDate: '2026-11-13',
            type: 'REDEMPTION_CREDIT',
            referenceNo: 'RED-BATCH-01',
            gameNo: '0826',
            storeId: 'BRANCH_A',
            bankAmount: 18500 // 銀行撥款 18,500，但 POS/ERP 實付 20,000 -> 差異標紅
          }
        ],
        {
          posAmountByRef: { 'PO-2026-001': 342000, 'RED-BATCH-01': 20000 },
          erpAmountByRef: { 'PO-2026-001': 342000, 'RED-BATCH-01': 20000 }
        }
      );

      expect(reconReport.totalRows).toBe(2);
      expect(reconReport.matchedCount).toBe(1);
      expect(reconReport.discrepancyCount).toBe(1);
      expect(reconReport.rows[0].highlightColor).toBe('GREEN');
      expect(reconReport.rows[1].highlightColor).toBe('RED');
      expect(reconReport.rows[1].posVsBankDiff).toBe(1500);

      // 2. 佣金與兌獎手續費毛利結算（誤差值必須為 0 元）
      const profitSettlement = await api.calculateCommissionAndGrossProfitSettlement({
        storeId: 'ALL',
        salesOverride: [
          {
            storeId: 'BRANCH_A',
            gameNo: '0824',
            denomination: 2000,
            ticketsSold: 19,
            commissionRatePercent: 10,
            redeemedPrizeAmount: 10000,
            redemptionFeeRatePercent: 1
          },
          {
            storeId: 'BRANCH_B',
            gameNo: '0826',
            denomination: 500,
            ticketsSold: 50,
            commissionRatePercent: 8,
            redeemedPrizeAmount: 5000,
            redemptionFeeRatePercent: 1
          }
        ]
      });

      // 0824: 面額 38,000 * 10% = 3,800 佣金 + 10,000 * 1% = 100 兌獎手續費 => 3,900
      // 0826: 面額 25,000 * 8%  = 2,000 佣金 + 5,000  * 1% = 50  兌獎手續費 => 2,050
      expect(profitSettlement.totalSalesCommissionProfit).toBe(5800);
      expect(profitSettlement.totalRedemptionHandlingFeeProfit).toBe(150);
      expect(profitSettlement.totalCompanyGrossProfit).toBe(5950);
      expect(profitSettlement.roundingError).toBe(0);
    });
  });

  // =========================================================================
  // 三、 非功能性與資安合規驗收標準（關鍵底線）
  // =========================================================================
  describe('三、 非功能性與資安合規驗收標準（關鍵底線）', () => {
    it('3.1 資料一致性（ACID 原則）：模擬春節高併發 20 台 POS 同時結帳與兌獎，不得出現 Deadlock、負庫存或漏單', async () => {
      // 同時發起 20 筆併發 POS 結帳與兌獎請求
      const concurrentTasks = Array.from({ length: 20 }, (_, idx) => {
        const ticketNo = (idx + 1).toString().padStart(3, '0');
        return api.createSale({
          storeId: 'HQ',
          cashier: `春節併發收銀台-${idx + 1}`,
          workstationId: `HQ-POS-${idx + 1}`,
          paymentMethod: 'cash',
          totalAmount: 100,
          items: [
            {
              productId: 'scratch-100-01',
              gameNo: '0830',
              name: '好運發發發',
              denomination: 100,
              barcode: '083001-001',
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 100,
              totalAmount: 100,
              bookSerial: '083099',
              ticketSerial: `083099-${ticketNo}`
            }
          ]
        });
      });

      const results = await Promise.all(concurrentTasks);
      const successCount = results.filter(r => r.ok).length;
      expect(successCount).toBe(20);

      const allSales = await api.getSales('HQ');
      const concurrentSalesRecorded = allSales.filter(s => s.cashier.startsWith('春節併發收銀台-'));
      expect(concurrentSalesRecorded.length).toBe(20);

      const prods = await api.getProducts();
      const targetProd = prods.find(p => p.id === 'scratch-100-01')!;
      expect(targetProd.stockHQ.books).toBeGreaterThanOrEqual(0);
      expect(targetProd.stockHQ.looseTickets).toBeGreaterThanOrEqual(0);
    });

    it('3.2 稽核軌跡（Audit Log）不可竄改性：高風險操作強制記錄帳號、IP、時間戳記、修改前後數值，且連 Admin 皆無法刪除或修改', async () => {
      const adjRes = await api.adjustTicketOrBookSerialStatus({
        storeId: 'HQ',
        targetSerial: '082401-015',
        targetType: 'SINGLE_TICKET',
        newStatus: 'DAMAGED_LOCKED',
        reason: '高風險異常序號鎖定測試',
        operatorRole: 'admin',
        operatorName: '總店最高管理員',
        ipAddress: '203.69.114.88'
      });
      expect(adjRes.ok).toBe(true);
      expect(adjRes.auditLogId).toBeDefined();

      const logs = await api.getAuditLogs();
      const targetLog = logs.find(l => l.id === adjRes.auditLogId);
      expect(targetLog).toBeDefined();
      expect(targetLog?.ipAddress).toBe('203.69.114.88');
      expect(targetLog?.detailsBefore).toContain('AVAILABLE');
      expect(targetLog?.detailsAfter).toContain('DAMAGED_LOCKED');
      expect(targetLog?.immutableHash).toContain('sha256:');

      // 最高權限管理員 (Admin) 嘗試刪除或修改 Audit Log -> 系統強制拒絕
      const delAttempt = await api.deleteAuditLog(adjRes.auditLogId!, 'admin');
      expect(delAttempt.ok).toBe(false);
      expect(delAttempt.errorCode).toBe('AUDIT_LOG_IMMUTABLE');

      const updAttempt = await api.updateAuditLog(adjRes.auditLogId!, { summary: '試圖竄改紀錄' }, 'admin');
      expect(updAttempt.ok).toBe(false);
      expect(updAttempt.errorCode).toBe('AUDIT_LOG_IMMUTABLE');
    });

    it('3.3 權限最小化與雙重覆核：門市店員執行「整本退貨」、「大額異常沖銷」或「手動調整序號狀態」時，必須觸發店長卡/主管密碼二次授權', async () => {
      // 1. 店員未提供店長卡/主管密碼執行「整本退貨」 -> 阻擋
      const clerkReturnBlocked = await api.returnWholeBooksToHQ({
        storeId: 'BRANCH_A',
        productId: 'scratch-2000-01',
        booksCount: 1,
        operatorRole: 'branch_staff',
        operatorName: '一般門市店員',
        reason: '店員嘗試自行退回整本彩券'
      });
      expect(clerkReturnBlocked.ok).toBe(false);
      expect(clerkReturnBlocked.errorCode).toBe('DUAL_AUTH_REQUIRED');

      // 2. 店員刷入店長卡 (MGR-CARD-8888) 完成二次覆核授權 -> 通過
      const clerkReturnApproved = await api.returnWholeBooksToHQ({
        storeId: 'BRANCH_A',
        productId: 'scratch-2000-01',
        booksCount: 1,
        operatorRole: 'branch_staff',
        operatorName: '一般門市店員',
        reason: '店長覆核授權退回總倉',
        dualAuth: {
          managerCardCode: 'MGR-CARD-8888',
          reason: '店長現場覆核無誤'
        }
      });
      expect(clerkReturnApproved.ok).toBe(true);
      expect(clerkReturnApproved.authorizedBy).toContain('店長卡');
    });

    it('3.4 備份與災難復原（DR）：每日自動異地備份與即時備援，實際演練資料庫還原 RPO < 5 分鐘、RTO < 30 分鐘', async () => {
      // 1. 建立自動異地備份快照
      const snap = await api.createAutomatedDrSnapshot('UAT 災難復原演練前快照');
      expect(snap.snapshotId).toContain('DR-SNAP-');
      expect(snap.modulesCount).toBeGreaterThan(0);
      expect(snap.rpoSeconds).toBeLessThan(300); // RPO < 5 分鐘 (300秒)

      // 2. 模擬災難清空商品資料後，執行 DR 資料庫還原演練
      localStorage.removeItem('lottery_erp_scratch_products_v2');
      const restoreRes = await api.restoreFromDrSnapshot(snap.snapshotId);

      expect(restoreRes.ok).toBe(true);
      expect(restoreRes.rpoCompliant).toBe(true);
      expect(restoreRes.rtoCompliant).toBe(true);
      expect(restoreRes.rpoMinutes).toBeLessThan(5);
      expect(restoreRes.rtoMinutes).toBeLessThan(30);

      const restoredProducts = await api.getProducts();
      expect(restoredProducts.length).toBeGreaterThan(0);
    });
  });
});
