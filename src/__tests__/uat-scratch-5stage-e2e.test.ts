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
import {
  parseTaiwanLotteryBarcode,
  expandBookBarcodeRange,
  expandConsecutiveTicketRange,
  normalizeImeBarcodeCharacters
} from '../utils/scratchBarcodeRules';
import { normalizeImeBarcodeInput } from '../utils/webSerial';
import { offlineManager } from '../utils/offlineManager';
import fs from 'node:fs';
import path from 'node:path';
import { CLERK_MINIMAL_PERMISSIONS, canUserViewCostAndProfit, isClerkRoleAccount } from '../services/permissions';
import { UserAccount } from '../types';
import { taipeiTodayYmd } from '../utils/taipeiTime';

describe('刮刮樂彩券四大構面與五階段端到端 UAT 驗收測試 (9 項補強完整到位)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  // =========================================================================
  // 一、條碼掃描器與硬體整合驗收 (解析 0% 錯誤率、注音/倉頡 IME 防呆、非彩券攔截、10秒15張連刷)
  // =========================================================================
  describe('一、條碼掃描器與硬體整合驗收', () => {
    it('1.1 條碼格式解析：掃描不同面額 (100元~2000元) 與不同期別條碼，精準拆解遊戲代號、本號與張號，錯誤率 0%', async () => {
      const products = await api.getProducts();
      const samples = [
        { code: '0888-123456-001', expectedGame: '0888', expectedBook: '123456', expectedTicket: '001', expectedDenom: 100 },
        { code: '0826-550101-025', expectedGame: '0826', expectedBook: '550101', expectedTicket: '025', expectedDenom: 500 },
        { code: '0825-660202-012', expectedGame: '0825', expectedBook: '660202', expectedTicket: '012', expectedDenom: 1000 },
        { code: '0824-770303-018', expectedGame: '0824', expectedBook: '770303', expectedTicket: '018', expectedDenom: 2000 },
        // 000 ~ 099 (0-based 起始張號規格)
        { code: '0888-990888-000', expectedGame: '0888', expectedBook: '990888', expectedTicket: '000', expectedDenom: 100 }
      ];

      let errorCount = 0;
      for (const s of samples) {
        const res = parseTaiwanLotteryBarcode(s.code, products);
        if (
          !res.isComplete ||
          res.gameNo !== s.expectedGame ||
          res.bookSerial !== s.expectedBook ||
          res.ticketNoString !== s.expectedTicket ||
          res.matchedProduct?.denomination !== s.expectedDenom
        ) {
          errorCount += 1;
        }
      }
      expect(errorCount).toBe(0);
    });

    it('1.2 輸入法防呆 (IME)：在注音、倉頡字根與全形字元狀態下掃碼，自動攔截並強制還原半形英數，零亂碼零漏字', async () => {
      const products = await api.getProducts();

      // 注音模式下掃入 `0826-550101-008` (0=ㄢ, 8=ㄚ, 2=ㄉ, 6=ˊ, -=ㄦ, 5=ㄓ, 1=ㄅ)
      const bopomofoRaw = 'ㄢㄚㄉˊㄦㄓㄓㄢㄅㄢㄅㄦㄢㄢㄚ';
      const normalizedBopomofo = normalizeImeBarcodeInput(bopomofoRaw);
      expect(normalizedBopomofo).toBe('0826-550101-008');
      const parsedBopomofo = parseTaiwanLotteryBarcode(bopomofoRaw, products);
      expect(parsedBopomofo.isComplete).toBe(true);
      expect(parsedBopomofo.gameNo).toBe('0826');
      expect(parsedBopomofo.bookSerial).toBe('550101');
      expect(parsedBopomofo.ticketNoString).toBe('008');

      // 倉頡與全形模式下掃入 `GAME=0824;PACK=770303;TICKET=005` (G=土, A=日, M=一, E=水, P=心, C=金, K=大, T=廿, I=戈)
      const cangjieFullwidthRaw = '土日一水＝０８２４；心日金大＝７７０３０３；廿戈金大水廿＝００５';
      const normalizedCangjie = normalizeImeBarcodeCharacters(cangjieFullwidthRaw);
      expect(normalizedCangjie).toBe('GAME=0824;PACK=770303;TICKET=005');
      const parsedCangjie = parseTaiwanLotteryBarcode(cangjieFullwidthRaw, products);
      expect(parsedCangjie.isComplete).toBe(true);
      expect(parsedCangjie.gameNo).toBe('0824');
      expect(parsedCangjie.bookSerial).toBe('770303');
      expect(parsedCangjie.ticketNoString).toBe('005');
    });

    it('1.3 異常回饋機制：掃描破損條碼、一般超商商品條碼 (EAN-13) 立即精準拒絕並回傳明確錯誤代碼', async () => {
      const products = await api.getProducts();

      // (A) 破損殘缺條碼
      const corrupted = parseTaiwanLotteryBarcode('0888-12', products);
      expect(corrupted.isComplete).toBe(false);
      const corruptedResolved = api.resolveInboundLotteryByBarcode('088', 'single_ticket');
      expect(corruptedResolved.matched).toBe(false);
      expect(corruptedResolved.errorReason).toBe('INVALID_OR_CORRUPTED_BARCODE');

      // (B) 非彩券條碼 (台灣超商飲料 EAN-13: 4710088412345)
      const nonLottery = api.resolveInboundLotteryByBarcode('4710088412345', 'single_ticket');
      expect(nonLottery.matched).toBe(false);
      expect(nonLottery.errorReason).toBe('NON_LOTTERY_BARCODE');
    });

    it('1.4 連續掃描穩定度：10 秒內連續快速掃描 16 張不同彩券，單筆延遲 < 0.5 秒、總耗時 < 10 秒、不卡頓零漏單', async () => {
      // 先入庫並拆封一本 100 張彩券供連刷
      await api.inboundProductBookDirectly({
        barcodeOrTicket: '0888-330100-001',
        productId: 'scratch-100-01',
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      });
      await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: 'scratch-100-01',
        bookSerial: '330100',
        booksToOpen: 1,
        operator: '朝富店店長'
      });

      const batchStart = performance.now();
      const completedTickets: string[] = [];

      for (let i = 1; i <= 16; i++) {
        const ticketNo = String(i).padStart(3, '0');
        const barcode = `0888-330100-${ticketNo}`;
        const t0 = performance.now();

        const resolved = api.resolveInboundLotteryByBarcode(barcode, 'single_ticket');
        expect(resolved.matched).toBe(true);
        expect(resolved.ticketSerial).toBe(`330100-${ticketNo}`);

        const saleRes = await api.createSale({
          storeId: 'BRANCH_A',
          cashier: '朝富店收銀員',
          paymentMethod: 'cash',
          totalAmount: 100,
          items: [
            {
              productId: resolved.product!.id,
              gameNo: resolved.product!.gameNo,
              name: resolved.product!.name,
              denomination: resolved.product!.denomination,
              barcode,
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 100,
              totalAmount: 100,
              bookSerial: resolved.bookSerial,
              ticketSerial: resolved.ticketSerial
            }
          ]
        });

        const singleLatencyMs = performance.now() - t0;
        expect(singleLatencyMs).toBeLessThan(500);
        expect(saleRes.ok).toBe(true);
        completedTickets.push(resolved.ticketSerial!);
      }

      const totalBatchMs = performance.now() - batchStart;
      expect(totalBatchMs).toBeLessThan(10000);
      expect(completedTickets).toHaveLength(16);

      const sales = await api.getSales('BRANCH_A');
      expect(sales.filter(s => s.status !== 'voided').length).toBeGreaterThanOrEqual(16);
    });
  });

  // =========================================================================
  // 五、五階段端到端櫃台實境模擬驗收測試 (準備 100元、500元、2000元 三種不同面額與折數)
  // =========================================================================
  describe('五、五階段端到端櫃台實境模擬驗收測試 (100元 / 500元 / 2000元 三款彩券全生命週期)', () => {
    it('完整通過階段 1～5：建檔進貨防重、未拆封退回銀行、單張防重賣、連號區間快刷、作廢店長雙重授權、首尾盤點跳號警示、動態佣金零誤差與店員 RBAC 遮罩', async () => {
      const today = taipeiTodayYmd();
      // 清空預設展示銷貨與兌獎紀錄，確保本五階段 E2E 櫃台帳務獨立精算
      localStorage.setItem('scratch_wms_sales', '[]');
      localStorage.setItem('scratch_wms_redeemed_tickets', '{}');

      // -----------------------------------------------------------------------
      // 【階段 1】建檔與進貨管理（整本入庫展開 000~099 / 001~050、防重複入庫、整本退回銀行）
      // -----------------------------------------------------------------------
      const game100 = await api.createProduct({
        id: 'uat-g100',
        gameNo: '9100',
        name: 'UAT金喜100',
        denomination: 100,
        ticketsPerBook: 100,
        commissionRate: 0.08, // 8% 佣金 (進貨折數 92%)
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 }
      });
      const game500 = await api.createProduct({
        id: 'uat-g500',
        gameNo: '9500',
        name: 'UAT黃金500',
        denomination: 500,
        ticketsPerBook: 50,
        commissionRate: 0.10, // 10% 佣金 (進貨折數 90%)
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 }
      });
      const game2000 = await api.createProduct({
        id: 'uat-g2000',
        gameNo: '9200',
        name: 'UAT超級2000',
        denomination: 2000,
        ticketsPerBook: 19,
        commissionRate: 0.12, // 12% 佣金 (進貨折數 88%)
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 }
      });

      expect(game100.bookPrice).toBe(10000);
      expect(game100.costPerBook).toBe(9200);
      expect(game500.bookPrice).toBe(25000);
      expect(game500.costPerBook).toBe(22500);
      expect(game2000.bookPrice).toBe(38000);
      expect(game2000.costPerBook).toBe(33440);

      // 驗證 000~099 (0-based) 自動展開起訖張號
      const zeroBasedExpand = expandBookBarcodeRange('9100-100001-000', 100);
      expect(zeroBasedExpand.startTicket).toBe('100001-000');
      expect(zeroBasedExpand.endTicket).toBe('100001-099');
      expect(zeroBasedExpand.ticketCount).toBe(100);

      // 整本掃描入庫：100元入 2 本 (其中 1 本測試退回銀行)、500元入 1 本、2000元入 1 本
      const inb100A = await api.inboundProductBookDirectly({
        barcodeOrTicket: '9100-100001-001',
        productId: game100.id,
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      });
      expect(inb100A.ok).toBe(true);
      expect(inb100A.expanded?.startTicket).toBe('100001-001');
      expect(inb100A.expanded?.endTicket).toBe('100001-100');
      expect(inb100A.totalFaceValue).toBe(10000);
      expect(inb100A.totalCostAmount).toBe(9200);

      // 刻意重複掃描同一「遊戲代號＋本號」(9100 + 100001) -> 必須強制阻擋並提示「該本彩券已存在庫存中」
      const dupInbound = await api.inboundProductBookDirectly({
        barcodeOrTicket: '9100-100001-001',
        productId: game100.id,
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      });
      expect(dupInbound.ok).toBe(false);
      expect(dupInbound.errorCode).toBe('BOOK_ALREADY_IN_INVENTORY');
      expect(dupInbound.message).toContain('該本彩券已存在庫存中');

      // 入庫第 2 本 100元 (9100-100002)，並執行「未拆封整本退回銀行」
      const inb100B = await api.inboundProductBookDirectly({
        barcodeOrTicket: '9100-100002-001',
        productId: game100.id,
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      });
      expect(inb100B.ok).toBe(true);

      const returnBankRes = await api.returnSealedBookToBank({
        storeId: 'BRANCH_A',
        productId: game100.id,
        barcodeOrBookSerial: '100002',
        reason: '期別調整未拆封退回中國信託發行銀行',
        operatorName: '朝富店店長',
        operatorRole: 'admin'
      });
      expect(returnBankRes.ok).toBe(true);
      expect(returnBankRes.status).toBe('RETURNED_TO_BANK');

      // 退回銀行後嘗試銷售該本 -> 必須阻擋，不可再被銷售
      const sellReturnedRes = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 10000,
        items: [
          {
            productId: game100.id,
            gameNo: game100.gameNo,
            name: game100.name,
            denomination: 100,
            barcode: '9100-100002-001',
            saleType: 'whole_book',
            qty: 1,
            unitPrice: 10000,
            totalAmount: 10000,
            bookSerial: '100002'
          }
        ]
      });
      expect(sellReturnedRes.ok).toBe(false);
      expect(sellReturnedRes.errorCode).toBe('BOOK_VOIDED_OR_RETURNED');

      // 入庫 500元 (9500-500001) 與 2000元 (9200-200001) 並拆封三本供櫃台零售
      expect((await api.inboundProductBookDirectly({
        barcodeOrTicket: '9500-500001-001',
        productId: game500.id,
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      })).ok).toBe(true);

      expect((await api.inboundProductBookDirectly({
        barcodeOrTicket: '9200-200001-001',
        productId: game2000.id,
        storeId: 'BRANCH_A',
        operatorName: '朝富店店長'
      })).ok).toBe(true);

      await api.openBookAtCounter({ storeId: 'BRANCH_A', productId: game100.id, bookSerial: '100001', booksToOpen: 1, operator: '朝富店店長' });
      await api.openBookAtCounter({ storeId: 'BRANCH_A', productId: game500.id, bookSerial: '500001', booksToOpen: 1, operator: '朝富店店長' });
      await api.openBookAtCounter({ storeId: 'BRANCH_A', productId: game2000.id, bookSerial: '200001', booksToOpen: 1, operator: '朝富店店長' });

      // -----------------------------------------------------------------------
      // 【階段 3】銷貨作業（單張防重賣、連號區間快刷 10 張、作廢需店長雙重授權且保留紀錄）
      // -----------------------------------------------------------------------
      // (A) 單張銷售 500元 第 001 張
      const sale500Single = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: game500.id,
            gameNo: game500.gameNo,
            name: game500.name,
            denomination: 500,
            barcode: '9500-500001-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '500001',
            ticketSerial: '500001-001'
          }
        ]
      });
      expect(sale500Single.ok).toBe(true);

      // 刻意重刷剛剛已結帳的同一張 (500001-001) -> 必須強制阻擋！
      const resale500Dup = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: game500.id,
            gameNo: game500.gameNo,
            name: game500.name,
            denomination: 500,
            barcode: '9500-500001-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '500001',
            ticketSerial: '500001-001'
          }
        ]
      });
      expect(resale500Dup.ok).toBe(false);
      expect(resale500Dup.errorCode).toBe('TICKET_ALREADY_SOLD');

      // (B) 整本與連號區間快刷：顧客一次買 100元 連號 10 張 (100001-001 ~ 100001-010)
      const rangePreview = expandConsecutiveTicketRange('9100-100001-001', '9100-100001-010', await api.getProducts());
      expect(rangePreview.ok).toBe(true);
      expect(rangePreview.qty).toBe(10);

      const rangeSale100 = await api.sellConsecutiveTicketRange({
        storeId: 'BRANCH_A',
        startBarcode: '9100-100001-001',
        endBarcode: '9100-100001-010',
        cashier: '朝富店店員',
        paymentMethod: 'cash'
      });
      expect(rangeSale100.ok).toBe(true);
      expect(rangeSale100.ticketCount).toBe(10);
      expect(rangeSale100.totalAmount).toBe(1000);

      // 若區間內包含已售出張號 (例如刷 005 ~ 012，其中 005~010 已售出) -> 必須阻擋！
      const overlapRange = await api.sellConsecutiveTicketRange({
        storeId: 'BRANCH_A',
        startBarcode: '9100-100001-005',
        endBarcode: '9100-100001-012',
        cashier: '朝富店店員'
      });
      expect(overlapRange.ok).toBe(false);
      expect(overlapRange.errorCode).toBe('TICKET_ALREADY_SOLD');

      // (C) 銷售 2000元 第 001 張與第 002 張，測試店員自行作廢被阻擋、店長權限卡核准作廢並保留紀錄
      const sale2000ToVoid = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 2000,
        items: [
          {
            productId: game2000.id,
            gameNo: game2000.gameNo,
            name: game2000.name,
            denomination: 2000,
            barcode: '9200-200001-001',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 2000,
            totalAmount: 2000,
            bookSerial: '200001',
            ticketSerial: '200001-001'
          }
        ]
      });
      expect(sale2000ToVoid.ok).toBe(true);

      // 一般店員未輸入店長密碼或主管卡 -> 拒絕作廢！
      const clerkVoidDenied = await api.voidSaleOrder({
        saleId: sale2000ToVoid.sale!.id,
        reason: '顧客反悔退換',
        operatorName: '一般店員小陳',
        operatorRole: 'clerk'
      });
      expect(clerkVoidDenied.ok).toBe(false);
      expect(clerkVoidDenied.errorCode).toBe('DUAL_AUTH_REQUIRED');

      // 刷入主管權限卡 MGR-CARD-8888 -> 核准作廢，庫存回沖且保留原始作廢紀錄！
      const managerVoidOk = await api.voidSaleOrder({
        saleId: sale2000ToVoid.sale!.id,
        reason: '顧客改買其他號碼，店長刷卡核准作廢',
        operatorName: '一般店員小陳',
        operatorRole: 'clerk',
        managerAuth: { managerCardCode: 'MGR-CARD-8888' }
      });
      expect(managerVoidOk.ok).toBe(true);
      expect(managerVoidOk.sale?.status).toBe('voided');

      const allSalesAfterVoid = await api.getSales('BRANCH_A');
      const voidRecordStillExists = allSalesAfterVoid.find(s => s.id === sale2000ToVoid.sale!.id);
      expect(voidRecordStillExists).toBeDefined();
      expect(voidRecordStillExists?.status).toBe('voided');

      // 銷售 2000元 第 002 張 (有效交易)
      const sale2000Valid = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 2000,
        items: [
          {
            productId: game2000.id,
            gameNo: game2000.gameNo,
            name: game2000.name,
            denomination: 2000,
            barcode: '9200-200001-002',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 2000,
            totalAmount: 2000,
            bookSerial: '200001',
            ticketSerial: '200001-002'
          }
        ]
      });
      expect(sale2000Valid.ok).toBe(true);

      // -----------------------------------------------------------------------
      // 【階段 4】交班盤點與跳號短少稽核（首尾張號盤點法：刻意漏刷第 013 張）
      // -----------------------------------------------------------------------
      // 100元彩券 (100001) 目前已售 001~010，接著售出 011、012、014、015（刻意漏刷第 013 張！）
      for (const tNo of ['011', '012', '014', '015']) {
        const res = await api.createSale({
          storeId: 'BRANCH_A',
          cashier: '朝富店店員',
          paymentMethod: 'cash',
          totalAmount: 100,
          items: [
            {
              productId: game100.id,
              gameNo: game100.gameNo,
              name: game100.name,
              denomination: 100,
              barcode: `9100-100001-${tNo}`,
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 100,
              totalAmount: 100,
              bookSerial: '100001',
              ticketSerial: `100001-${tNo}`
            }
          ]
        });
        expect(res.ok).toBe(true);
      }

      // 交班時店員掃描檯面上 100元彩券「目前剩餘第一張」9100-100001-016 與 500元彩券「目前剩餘第一張」9500-500001-002
      const stocktakeAudit = await api.auditShiftBookStocktake({
        storeId: 'BRANCH_A',
        scans: [
          { scannedBarcode: '9100-100001-016', boundaryType: 'FIRST_REMAINING' },
          { scannedBarcode: '9500-500001-002', boundaryType: 'FIRST_REMAINING' }
        ]
      });

      expect(stocktakeAudit.auditedBooksCount).toBe(2);
      expect(stocktakeAudit.hasAnyAnomaly).toBe(true);

      const book100Audit = stocktakeAudit.items.find(b => b.bookSerial === '100001')!;
      expect(book100Audit).toBeDefined();
      expect(book100Audit.expectedSoldCount).toBe(15); // 001 ~ 015 共應售 15 張
      expect(book100Audit.systemRecordedSoldCount).toBe(14); // 系統僅結帳 14 張
      expect(book100Audit.hasAnomaly).toBe(true);
      expect(book100Audit.missingTickets).toEqual(['100001-013']);
      expect(book100Audit.missingRanges).toEqual(['100001-013']);
      expect(book100Audit.shortageTicketsCount).toBe(1);
      expect(book100Audit.shortageAmount).toBe(100); // 精準抓出短少 100 元！

      const book500Audit = stocktakeAudit.items.find(b => b.bookSerial === '500001')!;
      expect(book500Audit.expectedSoldCount).toBe(1);
      expect(book500Audit.systemRecordedSoldCount).toBe(1);
      expect(book500Audit.hasAnomaly).toBe(false);

      // 產出交班結算報表 (包含兌獎支出 $200 與實點現金比對)
      const shiftPreview = await api.calculateDailyShiftPreview('BRANCH_A', today, 20000, 200);
      // 有效銷貨：100元*14張 ($1,400) + 500元*1張 ($500) + 2000元*1張 ($2,000) = $3,900
      expect(shiftPreview.cashSalesTotal).toBe(3900);
      // 應有錢櫃現金 = 期初 $20,000 + 現金銷貨 $3,900 - 兌獎現金支出 $200 = $23,700
      expect(shiftPreview.expectedDrawerCash).toBe(23700);

      // 4.A 未提供管理員簽核密碼時，盤點區間不符必須強制阻擋並列出缺失彩券區間 [100001-013]
      const blockedHandoverRes = await api.createShiftHandoverReport({
        storeId: 'BRANCH_A',
        shiftDate: today,
        cashierName: '朝富店店員',
        openingCash: 20000,
        actualCountedCash: 23700,
        additionalPrizeRedemptionPayout: 200,
        notes: '第 100001 本第 013 張現場漏刷待補登',
        boundaryScans: [
          { scannedBarcode: '9100-100001-016', boundaryType: 'FIRST_REMAINING' },
          { scannedBarcode: '9500-500001-002', boundaryType: 'FIRST_REMAINING' }
        ]
      });
      expect(blockedHandoverRes.ok).toBe(false);
      expect(blockedHandoverRes.errorCode).toBe('STOCKTAKE_MISMATCH_ADMIN_PASSWORD_REQUIRED');
      expect(blockedHandoverRes.requiresAdminPassword).toBe(true);
      expect(blockedHandoverRes.missingRanges).toEqual(['100001-013']);

      // 4.B 輸入錯誤的管理員密碼仍強制阻擋
      const wrongPassHandoverRes = await api.createShiftHandoverReport({
        storeId: 'BRANCH_A',
        shiftDate: today,
        cashierName: '朝富店店員',
        openingCash: 20000,
        actualCountedCash: 23700,
        additionalPrizeRedemptionPayout: 200,
        notes: '第 100001 本第 013 張現場漏刷待補登',
        boundaryScans: [
          { scannedBarcode: '9100-100001-016', boundaryType: 'FIRST_REMAINING' },
          { scannedBarcode: '9500-500001-002', boundaryType: 'FIRST_REMAINING' }
        ],
        adminSignoffPassword: 'wrong_password_999'
      });
      expect(wrongPassHandoverRes.ok).toBe(false);
      expect(wrongPassHandoverRes.errorCode).toBe('STOCKTAKE_MISMATCH_ADMIN_PASSWORD_REQUIRED');

      // 4.C 輸入正確的朝富店店長或總店管理員簽核密碼 (jie22586887 / admin) 後放行並記錄簽核人與缺失區間
      const handoverRes = await api.createShiftHandoverReport({
        storeId: 'BRANCH_A',
        shiftDate: today,
        cashierName: '朝富店店員',
        openingCash: 20000,
        actualCountedCash: 23700,
        additionalPrizeRedemptionPayout: 200,
        notes: '第 100001 本第 013 張現場漏刷待補登',
        boundaryScans: [
          { scannedBarcode: '9100-100001-016', boundaryType: 'FIRST_REMAINING' },
          { scannedBarcode: '9500-500001-002', boundaryType: 'FIRST_REMAINING' }
        ],
        adminSignoffPassword: 'jie22586887'
      });
      expect(handoverRes.ok).toBe(true);
      expect(handoverRes.report?.cashVariance).toBe(0);
      expect(handoverRes.report?.ticketStocktakeAudit?.totalShortageAmount).toBe(100);
      expect(handoverRes.report?.missingRanges).toEqual(['100001-013']);
      expect(handoverRes.report?.authorizedManager).toBeTruthy();

      // -----------------------------------------------------------------------
      // 【階段 5】財務毛利零誤差、進銷存守恆公式、RBAC 權限遮罩與斷網 1 分鐘內自動冪等同步
      // -----------------------------------------------------------------------
      // (A) 依各款刮刮樂實際批購折數計算毛利，誤差值必須為 0 元
      // 100元售 $1,400 * 8% = $112；500元售 $500 * 10% = $50；2000元售 $2,000 * 12% = $240 => 總佣金 = $402
      const profitSettlement = await api.calculateCommissionAndGrossProfitSettlement({ storeId: 'BRANCH_A' });
      expect(profitSettlement.totalSalesFaceValue).toBe(3900);
      expect(profitSettlement.totalSalesCommissionProfit).toBe(112 + 50 + 240);
      expect(profitSettlement.totalWholesaleCost).toBe(3900 - 402);
      expect(profitSettlement.roundingError).toBe(0);

      // 驗證進銷存恆等式：期初(0) + 進貨($10,000*2 + $25,000 + $38,000 = $83,000) - 退貨($10,000) - 銷貨($3,900) = 期末面額($69,100)
      const latestProducts = await api.getProducts();
      const uatProds = latestProducts.filter(p => ['uat-g100', 'uat-g500', 'uat-g2000'].includes(p.id));
      const endingFaceValue = uatProds.reduce(
        (sum, p) => sum + p.stockBranchA.books * p.bookPrice + p.stockBranchA.looseTickets * p.denomination,
        0
      );
      const openingFaceValue = 0;
      const inboundFaceValue = 10000 * 2 + 25000 + 38000;
      const returnedFaceValue = 10000;
      const salesFaceValue = 3900;
      expect(openingFaceValue + inboundFaceValue - returnedFaceValue - salesFaceValue - endingFaceValue).toBe(0);

      // (B) 權限分級 (RBAC)：一般店員不可修改庫存數量、不可檢視進貨成本與毛利、不可刪除稽核紀錄
      const clerkAccount: UserAccount = {
        id: 'u-clerk-test',
        username: 'clerk01',
        name: '櫃台店員小美',
        title: '門市收銀店員',
        role: 'clerk',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        avatarColor: 'bg-slate-600',
        phone: '04-2258-6887',
        email: 'clerk01@jyt-aiems.com',
        lastLogin: today,
        permissions: { ...CLERK_MINIMAL_PERMISSIONS }
      };
      expect(isClerkRoleAccount(clerkAccount)).toBe(true);
      expect(canUserViewCostAndProfit(clerkAccount)).toBe(false);

      const clerkReport = await api.getFinancialReportWithRbac(clerkAccount, { storeId: 'BRANCH_A' });
      expect(clerkReport.costMasked).toBe(true);
      expect(clerkReport.totalWholesaleCost).toBeNull();
      expect(clerkReport.totalCompanyGrossProfit).toBeNull();

      const adminAccount = (await api.getUserAccounts()).find(a => a.username === 'admin')!;
      const managerReport = await api.getFinancialReportWithRbac(adminAccount, { storeId: 'BRANCH_A' });
      expect(managerReport.costMasked).toBe(false);
      expect(managerReport.totalCompanyGrossProfit).toBe(402);

      // 店員嘗試修改庫存數量 -> 強制拒絕
      await expect(
        api.createStockAdjustment({
          storeId: 'BRANCH_A',
          reason: 'STOCKTAKE_VARIANCE',
          reasonText: '店員私自改庫存',
          operator: '櫃台店員小美',
          operatorRole: 'clerk',
          items: []
        })
      ).rejects.toThrow(/權限阻擋/);

      // 任何人嘗試刪除稽核日誌 -> 強制拒絕並留下竄改警告
      const logs = await api.getAuditLogs();
      const tamperAttempt = await api.deleteAuditLog(logs[0].id, '櫃台店員小美');
      expect(tamperAttempt.ok).toBe(false);

      // (C) 斷網離線備援與網路恢復自動雙向冪等同步 (不重複扣庫、不漏單)
      const stockBeforeOffline = (await api.getProducts()).find(p => p.id === game500.id)!.stockBranchA.looseTickets;
      const offlineTxId = 'OFFLINE-TX-9500-005';

      offlineManager.enqueueScan({
        barcode: '9500-500001-005',
        actionType: 'retail_sale',
        storeId: 'BRANCH_A',
        operator: '朝富店店員',
        clientTxId: offlineTxId,
        salePayload: {
          storeId: 'BRANCH_A',
          cashier: '朝富店店員',
          paymentMethod: 'cash',
          totalAmount: 500,
          items: [
            {
              productId: game500.id,
              gameNo: game500.gameNo,
              name: game500.name,
              denomination: 500,
              barcode: '9500-500001-005',
              saleType: 'single_ticket',
              qty: 1,
              unitPrice: 500,
              totalAmount: 500,
              bookSerial: '500001',
              ticketSerial: '500001-005'
            }
          ]
        }
      });
      expect(offlineManager.getPendingCount()).toBe(1);

      // 模擬網路恢復觸發自動同步 (預設由 api.ts 註冊的 defaultSyncHandler 執行)
      const syncStart = performance.now();
      const syncResult = await offlineManager.syncQueueNow();
      const syncElapsedMs = performance.now() - syncStart;
      expect(syncElapsedMs).toBeLessThan(60000); // 遠小於 1 分鐘 (60,000ms)
      expect(syncResult.syncedCount).toBe(1);
      expect(offlineManager.getPendingCount()).toBe(0);

      const stockAfterOfflineSync = (await api.getProducts()).find(p => p.id === game500.id)!.stockBranchA.looseTickets;
      expect(stockAfterOfflineSync).toBe(stockBeforeOffline - 1);

      // 模擬封包重送同一筆 clientTxId -> 冪等保護生效，絕不重複扣第二次庫存！
      const replayRes = await api.createSale({
        clientTxId: offlineTxId,
        storeId: 'BRANCH_A',
        cashier: '朝富店店員',
        paymentMethod: 'cash',
        totalAmount: 500,
        items: [
          {
            productId: game500.id,
            gameNo: game500.gameNo,
            name: game500.name,
            denomination: 500,
            barcode: '9500-500001-005',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: 500,
            totalAmount: 500,
            bookSerial: '500001',
            ticketSerial: '500001-005'
          }
        ]
      });
      expect(replayRes.ok).toBe(true);
      expect(replayRes.sale?.idempotentReplay).toBe(true);
      const stockAfterReplay = (await api.getProducts()).find(p => p.id === game500.id)!.stockBranchA.looseTickets;
      expect(stockAfterReplay).toBe(stockBeforeOffline - 1);
    });
  });

  // =========================================================================
  // 三、最新三項嚴謹防弊與說明書收攏驗收測試
  // =========================================================================
  describe('三、說明書收攏硬體設定圖、銷售即時重複條碼攔截、盤點區間張號自動檢查與管理員密碼簽核', () => {
    it('3.1 附件圖片與硬體設定移入說明書，且在系統導覽列/主畫面不顯示', () => {
      const rootDir = process.cwd();
      const sidebarCode = fs.readFileSync(path.join(rootDir, 'src/components/Sidebar.tsx'), 'utf-8');
      const headerCode = fs.readFileSync(path.join(rootDir, 'src/components/Header.tsx'), 'utf-8');
      const appCode = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf-8');
      const manualModalCode = fs.readFileSync(path.join(rootDir, 'src/components/UserManualModal.tsx'), 'utf-8');
      const zhManualMd = fs.readFileSync(path.join(rootDir, '系統使用說明書.md'), 'utf-8');
      const sysManualMd = fs.readFileSync(path.join(rootDir, 'SYSTEM_MANUAL.md'), 'utf-8');

      // 系統側邊欄、頂部列與 App 主畫面不再顯示「合創 F6800 與硬體中心」與「039192-036」票面區塊
      expect(sidebarCode).not.toContain('合創 F6800 與硬體中心');
      expect(headerCode).not.toContain('合創 F6800 掃描器設定');
      expect(appCode).not.toContain("activeTab === 'hardware'");
      expect(appCode).not.toContain('039192-036');

      // 說明書彈窗與 Markdown 說明書完整收錄兩張附件圖片與 FT-6800 DataMatrix 三步驟設定
      expect(manualModalCode).toContain('/assets/aistudio/__5.22_2026-11-23____1f1b9196.png');
      expect(manualModalCode).toContain('/assets/aistudio/__5.22_2026-11-23____419bd3ef.png');
      expect(manualModalCode).toContain('039192-036');
      expect(zhManualMd).toContain('__5.22_2026-11-23____1f1b9196.png');
      expect(sysManualMd).toContain('__5.22_2026-11-23____1f1b9196.png');
    });

    it('3.2 銷售模組新增交易「即時重複條碼檢查」：強制攔截已售出 (SOLD) 與購物車重複條碼，回傳紅字告警與原單資訊', async () => {
      const products = await api.getProducts();
      const targetProd = products[0];

      // 入庫並拆封一本 880001
      const inbRes = await api.inboundProductBookDirectly({
        storeId: 'BRANCH_A',
        productId: targetProd.id,
        barcodeOrTicket: `${targetProd.gameNo}-880001-001`,
        operatorName: '店長'
      });
      expect(inbRes.ok).toBe(true);
      await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: targetProd.id,
        bookSerial: '880001',
        operator: '店員'
      });

      // 未售出前檢查：放行 (isBlocked === false)
      const beforeSaleCheck = api.checkBarcodeSoldStatusRealtime('880001-007', {
        storeId: 'BRANCH_A',
        saleType: 'single_ticket'
      });
      expect(beforeSaleCheck.isBlocked).toBe(false);

      // 購物車內已存在同一條碼時：即時攔截 ALREADY_IN_CART
      const inCartCheck = api.checkBarcodeSoldStatusRealtime('880001-007', {
        storeId: 'BRANCH_A',
        saleType: 'single_ticket',
        currentCartItems: [
          {
            productId: targetProd.id,
            gameNo: targetProd.gameNo,
            name: targetProd.name,
            denomination: targetProd.denomination,
            barcode: '880001-007',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: targetProd.denomination,
            totalAmount: targetProd.denomination,
            bookSerial: '880001',
            ticketSerial: '880001-007'
          }
        ]
      });
      expect(inCartCheck.isBlocked).toBe(true);
      expect(inCartCheck.errorCode).toBe('ALREADY_IN_CART');
      expect(inCartCheck.message).toContain('紅字告警');

      // 正式結帳售出 880001-007
      const saleRes = await api.createSale({
        storeId: 'BRANCH_A',
        cashier: '朝富店收銀',
        paymentMethod: 'cash',
        totalAmount: targetProd.denomination,
        items: [
          {
            productId: targetProd.id,
            gameNo: targetProd.gameNo,
            name: targetProd.name,
            denomination: targetProd.denomination,
            barcode: '880001-007',
            saleType: 'single_ticket',
            qty: 1,
            unitPrice: targetProd.denomination,
            totalAmount: targetProd.denomination,
            bookSerial: '880001',
            ticketSerial: '880001-007'
          }
        ]
      });
      expect(saleRes.ok).toBe(true);

      // 新增交易再次掃描 880001-007 -> 即時重複條碼檢查強制攔截 TICKET_ALREADY_SOLD 並附帶原單號與門市
      const afterSaleCheck = api.checkBarcodeSoldStatusRealtime(`${targetProd.gameNo}-880001-007`, {
        storeId: 'BRANCH_A',
        saleType: 'single_ticket'
      });
      expect(afterSaleCheck.isBlocked).toBe(true);
      expect(afterSaleCheck.isSold).toBe(true);
      expect(afterSaleCheck.errorCode).toBe('TICKET_ALREADY_SOLD');
      expect(afterSaleCheck.matchedSaleNo).toBe(saleRes.sale?.saleNo);
      expect(afterSaleCheck.message).toContain('已售出');
    });

    it('3.3 盤點功能「區間張號自動檢查」：庫存不符時精確列出缺失彩券區間、強制阻擋，並驗證管理員簽核密碼始可放行', async () => {
      const products = await api.getProducts();
      const targetProd = products.find(p => p.denomination === 100)!;

      // 入庫並拆封一本 770001 (共 100 張: 001 ~ 100)
      const inbRes = await api.inboundProductBookDirectly({
        storeId: 'BRANCH_A',
        productId: targetProd.id,
        barcodeOrTicket: `${targetProd.gameNo}-770001-001`,
        operatorName: '店長'
      });
      expect(inbRes.ok).toBe(true);
      await api.openBookAtCounter({
        storeId: 'BRANCH_A',
        productId: targetProd.id,
        bookSerial: '770001',
        operator: '店員'
      });

      // 僅刷賣 001 ~ 005，故意漏刷 006 ~ 008 (3 張缺失)，並刷賣 009 ~ 010
      await api.sellConsecutiveTicketRange({
        storeId: 'BRANCH_A',
        startBarcode: `${targetProd.gameNo}-770001-001`,
        endBarcode: `${targetProd.gameNo}-770001-005`,
        cashier: '朝富店店員',
        paymentMethod: 'cash'
      });
      await api.sellConsecutiveTicketRange({
        storeId: 'BRANCH_A',
        startBarcode: `${targetProd.gameNo}-770001-009`,
        endBarcode: `${targetProd.gameNo}-770001-010`,
        cashier: '朝富店店員',
        paymentMethod: 'cash'
      });

      // 執行盤點「區間張號自動檢查」：現場掃描剩餘區間 770001-011 ~ 770001-100 (剩 90 張，代表已離席 10 張，但系統僅售 7 張)
      const rangeRes = await api.verifyStocktakeTicketRange({
        storeId: 'BRANCH_A',
        productId: targetProd.id,
        startBarcode: `${targetProd.gameNo}-770001-011`,
        endBarcode: `${targetProd.gameNo}-770001-100`,
        boundaryType: 'RANGE'
      });

      expect(rangeRes.ok).toBe(true);
      expect(rangeRes.isMatched).toBe(false);
      expect(rangeRes.requiresAdminPassword).toBe(true);
      expect(rangeRes.missingRanges).toEqual(['770001-006 ~ 770001-008']);
      expect(rangeRes.discrepancyTickets).toBe(-3);
      expect(rangeRes.discrepancyAmount).toBe(-300);

      const refreshedProd = (await api.getProducts()).find(p => p.id === targetProd.id)!;
      const sysBooks = refreshedProd.stockBranchA.books;
      const sysTickets = refreshedProd.stockBranchA.looseTickets;

      // (1) 未輸入管理員簽核密碼 -> 強制阻擋並拋出包含缺失區間 [770001-006 ~ 770001-008] 之錯誤
      await expect(
        api.createStockAdjustment({
          storeId: 'BRANCH_A',
          reason: 'STOCKTAKE_VARIANCE',
          reasonText: '盤點區間差異調整',
          operator: '朝富店店長',
          operatorRole: 'branch_a_manager',
          items: [
            {
              productId: targetProd.id,
              gameNo: targetProd.gameNo,
              productName: targetProd.name,
              denomination: targetProd.denomination,
              barcode: targetProd.barcode,
              systemBooks: sysBooks,
              actualBooks: sysBooks,
              diffBooks: 0,
              systemTickets: sysTickets,
              actualTickets: sysTickets - 3,
              diffTickets: -3,
              diffAmount: -300
            }
          ],
          rangeCheck: {
            startBarcode: `${targetProd.gameNo}-770001-011`,
            endBarcode: `${targetProd.gameNo}-770001-100`,
            boundaryType: 'RANGE'
          },
          enforceAdminSignoffOnVariance: true
        })
      ).rejects.toThrow(/770001-006 ~ 770001-008/);

      // (2) 輸入錯誤簽核密碼 -> 依然強制阻擋
      await expect(
        api.createStockAdjustment({
          storeId: 'BRANCH_A',
          reason: 'STOCKTAKE_VARIANCE',
          reasonText: '盤點區間差異調整',
          operator: '朝富店店長',
          operatorRole: 'branch_a_manager',
          items: [
            {
              productId: targetProd.id,
              gameNo: targetProd.gameNo,
              productName: targetProd.name,
              denomination: targetProd.denomination,
              barcode: targetProd.barcode,
              systemBooks: sysBooks,
              actualBooks: sysBooks,
              diffBooks: 0,
              systemTickets: sysTickets,
              actualTickets: sysTickets - 3,
              diffTickets: -3,
              diffAmount: -300
            }
          ],
          rangeCheck: {
            startBarcode: `${targetProd.gameNo}-770001-011`,
            endBarcode: `${targetProd.gameNo}-770001-100`,
            boundaryType: 'RANGE'
          },
          adminSignoffPassword: 'bad-password',
          enforceAdminSignoffOnVariance: true
        })
      ).rejects.toThrow(/密碼驗證失敗/);

      // (3) 輸入正確管理員簽核密碼 (admin 或 jie22586887) -> 通過簽核並寫入缺失彩券區間與簽核人
      const signedAdj = await api.createStockAdjustment({
        storeId: 'BRANCH_A',
        reason: 'STOCKTAKE_VARIANCE',
        reasonText: '盤點區間差異調整',
        operator: '朝富店店長',
        operatorRole: 'branch_a_manager',
        items: [
          {
            productId: targetProd.id,
            gameNo: targetProd.gameNo,
            productName: targetProd.name,
            denomination: targetProd.denomination,
            barcode: targetProd.barcode,
            systemBooks: sysBooks,
            actualBooks: sysBooks,
            diffBooks: 0,
            systemTickets: sysTickets,
            actualTickets: sysTickets - 3,
            diffTickets: -3,
            diffAmount: -300
          }
        ],
        rangeCheck: {
          startBarcode: `${targetProd.gameNo}-770001-011`,
          endBarcode: `${targetProd.gameNo}-770001-100`,
          boundaryType: 'RANGE'
        },
        adminSignoffPassword: 'admin',
        enforceAdminSignoffOnVariance: true
      });

      expect(signedAdj.missingRanges).toEqual(['770001-006 ~ 770001-008']);
      expect(signedAdj.authorizedManager).toBeTruthy();
    });
  });
});
