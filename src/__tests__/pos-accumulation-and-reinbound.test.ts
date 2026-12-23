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

import { api, STORAGE_KEYS } from '../services/api';
import { login, resetAllLoginLockouts } from '../services/auth';
import { markFirestoreQuotaExhausted } from '../services/cloudSync';
import {
  calculateCustomerCartStats,
  mergeConsecutiveSaleItem
} from '../services/customerDisplaySync';
import { InventoryTransaction, ScratchSale, ScratchSaleItem, SoldTicketRecord } from '../types';

describe('實拍驗收修復：連刷金額累計外接小螢幕、二次進貨解鎖已售出、累計銷售金額修改與歸零清帳', () => {
  beforeEach(() => {
    markFirestoreQuotaExhausted();
    localStorage.clear();
    resetAllLoginLockouts();
  });

  it('1. 連刷 2 張刮刮樂：不論「掃描累計結帳 (cart)」或「即掃即銷 (instant_sell)」，金額與張數皆即時累加至收銀小鍵盤與外接小螢幕', async () => {
    const item1: ScratchSaleItem = {
      productId: 'prod-5162',
      gameNo: '5162',
      name: '錢進888',
      denomination: 100,
      barcode: '038460-039',
      saleType: 'single_ticket',
      qty: 1,
      unitPrice: 100,
      totalAmount: 100,
      bookSerial: '038460',
      ticketSerial: '038460-039',
      ticketSerials: ['038460-039']
    };
    const item2: ScratchSaleItem = {
      productId: 'prod-5162',
      gameNo: '5162',
      name: '錢進888',
      denomination: 100,
      barcode: '038460-040',
      saleType: 'single_ticket',
      qty: 1,
      unitPrice: 100,
      totalAmount: 100,
      bookSerial: '038460',
      ticketSerial: '038460-040',
      ticketSerials: ['038460-040']
    };

    // (A) 購物車掃描累計結帳模式 (cartItems)
    const cartAfter1 = mergeConsecutiveSaleItem([], item1);
    const displayCart1 = calculateCustomerCartStats(cartAfter1, 'cash', 100, '朝富店', '朝富店銷售 (ma-c1)');
    expect(displayCart1.totalAmount).toBe(100);
    expect(displayCart1.totalTicketsCount).toBe(1);
    expect(displayCart1.totalLooseCount).toBe(1);

    const cartAfter2 = mergeConsecutiveSaleItem(cartAfter1, item2);
    const displayCart2 = calculateCustomerCartStats(cartAfter2, 'cash', 200, '朝富店', '朝富店銷售 (ma-c1)');
    expect(displayCart2.totalAmount).toBe(200);
    expect(displayCart2.totalTicketsCount).toBe(2);
    expect(displayCart2.totalLooseCount).toBe(2);
    expect(displayCart2.cartItems[0].ticketSerials).toEqual(['038460-039', '038460-040']);

    // (B) 即掃即銷模式 (cartItems 為空，透過 effectiveDisplayCompletedSale 傳遞本客連刷累計品項)
    const sessionSaleAfter2: ScratchSale = {
      id: 'sale-session-2',
      saleNo: 'SAL-C1-001 ~ SAL-C1-002',
      storeId: 'BRANCH_A',
      saleDate: '2026-11-25 08:20',
      items: cartAfter2,
      subtotalAmount: 200,
      totalAmount: 200,
      totalCommissionProfit: 20,
      paymentMethod: 'cash',
      cashier: '朝富店銷售 (ma-c1)',
      status: 'completed'
    };

    const instantDisplay2 = calculateCustomerCartStats(
      [],
      'cash',
      200,
      '朝富店',
      '朝富店銷售 (ma-c1)',
      sessionSaleAfter2
    );
    expect(instantDisplay2.status).toBe('completed');
    expect(instantDisplay2.totalAmount).toBe(200);
    expect(instantDisplay2.totalTicketsCount).toBe(2);
    expect(instantDisplay2.totalLooseCount).toBe(2);
    expect(instantDisplay2.denominationBreakdown[0].totalAmount).toBe(200);
  });

  it('2. 第一次進貨 → 銷售刷出 → 第二次再進貨同一張刮刮樂 (038460-036) → 第二次刷銷售正常成交；未再進貨第三次重複刷仍嚴格阻擋 TICKET_ALREADY_SOLD', async () => {
    const prod5162 = await api.createProduct({
      name: '錢進888',
      denomination: 100,
      gameNo: '5162',
      barcode: '516201-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    // 步驟 1：第一次散票進貨 038460-036 至朝富店 (BRANCH_A)
    const in1 = await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      operatorName: '朝富店銷售 (ma-c1)',
      tickets: [{ ticketBarcode: '038460-036', productId: prod5162.id, qty: 1 }]
    });
    expect(in1.ok).toBe(true);

    // 步驟 2：第一次 POS 刷銷售 038460-036 -> 成功售出
    const sale1 = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [
        {
          productId: prod5162.id,
          gameNo: '5162',
          name: '錢進888',
          denomination: 100,
          barcode: '038460-036',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 100,
          totalAmount: 100,
          bookSerial: '038460',
          ticketSerial: '038460-036',
          ticketSerials: ['038460-036']
        }
      ],
      totalAmount: 100
    });
    expect(sale1.ok).toBe(true);

    // 未再次進貨前直接重複刷 038460-036 -> 必須強制攔截 TICKET_ALREADY_SOLD
    const dupCheckBeforeReInbound = api.checkBarcodeSoldStatusRealtime('038460-036', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(dupCheckBeforeReInbound.isBlocked).toBe(true);
    expect(dupCheckBeforeReInbound.errorCode).toBe('TICKET_ALREADY_SOLD');

    // 步驟 3：第二次再進貨同一張刮刮樂 038460-036 -> 進貨成功且自動解除前次已售鎖定
    const in2 = await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      operatorName: '朝富店銷售 (ma-c1)',
      tickets: [{ ticketBarcode: '038460-036', productId: prod5162.id, qty: 1 }]
    });
    expect(in2.ok).toBe(true);

    const checkAfterReInbound = api.checkBarcodeSoldStatusRealtime('038460-036', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(checkAfterReInbound.isBlocked).toBe(false);

    // 步驟 4：第二次 POS 刷銷售 038460-036 -> 成功成交（不再誤報已售出！）
    const sale2 = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [
        {
          productId: prod5162.id,
          gameNo: '5162',
          name: '錢進888',
          denomination: 100,
          barcode: '038460-036',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 100,
          totalAmount: 100,
          bookSerial: '038460',
          ticketSerial: '038460-036',
          ticketSerials: ['038460-036']
        }
      ],
      totalAmount: 100
    });
    expect(sale2.ok).toBe(true);

    // 步驟 5：第二次售出後若未再次進貨，第三次重複刷仍嚴格攔截 TICKET_ALREADY_SOLD
    const checkAfterSecondSale = api.checkBarcodeSoldStatusRealtime('038460-036', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(checkAfterSecondSale.isBlocked).toBe(true);
    expect(checkAfterSecondSale.errorCode).toBe('TICKET_ALREADY_SOLD');
  });

  it('3. 既有雲端歷史資料自癒：若先前已執行第二次進貨 (PURCHASE_IN 晚於 SALE_OUT) 但舊 SOLD_TICKETS 仍殘留 SOLD，系統自動識別並放行第二次銷售', async () => {
    const prod5162 = await api.createProduct({
      name: '錢進888',
      denomination: 100,
      gameNo: '5162',
      barcode: '516201-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      tickets: [{ ticketBarcode: '038460-036', productId: prod5162.id, qty: 1 }]
    });

    // 模擬舊版殘留：SALE_OUT 在 00:06:12，隨後於 00:10:00 執行了第二次進貨 PURCHASE_IN，但 SOLD_TICKETS 仍維持舊的 status: 'SOLD'
    const legacySold: SoldTicketRecord[] = [
      {
        serial: '038460-036',
        rawBarcode: '038460-036',
        gameNo: '5162',
        productName: '錢進888',
        denomination: 100,
        bookSerial: '038460',
        ticketNo: '036',
        saleId: 'legacy-sale-1',
        saleNo: 'SAL-C1-172678-001',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        cashier: '朝富店銷售 (ma-c1)',
        workstationId: 'WS-1024',
        soldAt: '2026-11-25 00:06:12',
        status: 'SOLD'
      }
    ];
    localStorage.setItem(STORAGE_KEYS.SOLD_TICKETS, JSON.stringify(legacySold));

    const txList = JSON.parse(localStorage.getItem(STORAGE_KEYS.INVENTORY_TX) || '[]') as InventoryTransaction[];
    txList.unshift(
      {
        id: 'tx-re-in',
        timestamp: '2026-11-25T00:10:00.000Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-REINBOUND',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: prod5162.id,
        gameNo: '5162',
        productName: '錢進888',
        denomination: 100,
        barcode: '038460-036',
        bookSerial: '038460',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 90,
        unitPrice: 100,
        totalAmount: 100,
        operator: '朝富店銷售 (ma-c1)',
        notes: '散裝單張進貨 [錢進888] 券號:038460-036'
      },
      {
        id: 'tx-old-sale',
        timestamp: '2026-11-25T00:06:12.000Z',
        type: 'SALE_OUT',
        docNo: 'SAL-C1-172678-001',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: prod5162.id,
        gameNo: '5162',
        productName: '錢進888',
        denomination: 100,
        barcode: '038460-036',
        bookSerial: '038460',
        qtyChangeBooks: 0,
        qtyChangeTickets: -1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 0,
        unitCost: 90,
        unitPrice: 100,
        totalAmount: 100,
        operator: '朝富店銷售 (ma-c1)',
        notes: '散張零售 1 張'
      }
    );
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify(txList));

    // 即時檢查不再誤攔截，且第二次 createSale 順利成交！
    const rt = api.checkBarcodeSoldStatusRealtime('038460-036', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(rt.isBlocked).toBe(false);

    const secondSale = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [
        {
          productId: prod5162.id,
          gameNo: '5162',
          name: '錢進888',
          denomination: 100,
          barcode: '038460-036',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 100,
          totalAmount: 100,
          bookSerial: '038460',
          ticketSerial: '038460-036',
          ticketSerials: ['038460-036']
        }
      ],
      totalAmount: 100
    });
    expect(secondSale.ok).toBe(true);

    // 第二次成交後再次掃描則重新鎖定
    const rtAfterSecondSale = api.checkBarcodeSoldStatusRealtime('038460-036', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(rtAfterSecondSale.isBlocked).toBe(true);
  });

  it('4. 整本彩券二次進貨：在庫未售完時嚴格防重複入庫 (BOOK_ALREADY_IN_INVENTORY)；整本售罄 (SOLD_OUT) 後允許第二次重新進貨並再次銷售', async () => {
    const prod5162 = await api.createProduct({
      name: '錢進888',
      denomination: 100,
      gameNo: '5162',
      barcode: '516201-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    const bookIn1 = await api.inboundProductBookDirectly({
      barcodeOrTicket: '5162-770001-001',
      productId: prod5162.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(bookIn1.ok).toBe(true);

    // 在庫期間重複刷入同本 -> 必須阻擋 BOOK_ALREADY_IN_INVENTORY
    const dupBookIn = await api.inboundProductBookDirectly({
      barcodeOrTicket: '5162-770001-001',
      productId: prod5162.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(dupBookIn.ok).toBe(false);
    expect(dupBookIn.errorCode).toBe('BOOK_ALREADY_IN_INVENTORY');

    // 整本售出 -> 狀態變為 SOLD_OUT
    const bookSale1 = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod5162.id,
          gameNo: '5162',
          name: '錢進888',
          denomination: 100,
          barcode: '5162-770001-001',
          saleType: 'whole_book',
          qty: 1,
          unitPrice: 10000,
          totalAmount: 10000,
          bookSerial: '770001'
        }
      ],
      totalAmount: 10000
    });
    expect(bookSale1.ok).toBe(true);

    // 整本已售罄後第二次重新進貨 -> 允許進貨成功並再次銷售
    const bookIn2 = await api.inboundProductBookDirectly({
      barcodeOrTicket: '5162-770001-001',
      productId: prod5162.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(bookIn2.ok).toBe(true);

    const bookSale2 = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod5162.id,
          gameNo: '5162',
          name: '錢進888',
          denomination: 100,
          barcode: '5162-770001-001',
          saleType: 'whole_book',
          qty: 1,
          unitPrice: 10000,
          totalAmount: 10000,
          bookSerial: '770001'
        }
      ],
      totalAmount: 10000
    });
    expect(bookSale2.ok).toBe(true);
  });

  it('5. 朝富店帳號 (ma-c1 / jie22586887) 可直接修改銷售金額、作廢回沖與將累計零售營收 (NT$ 300 -> NT$ 0) 歸零清帳；一般店員 (clerk) 嚴格禁止', async () => {
    const mac1User = await login('ma-c1', 'jie22586887');
    expect(mac1User.username).toBe('ma-c1');
    expect(mac1User.storeId).toBe('BRANCH_A');

    const prod = await api.createProduct({
      name: '錢進888',
      denomination: 100,
      gameNo: '5162',
      barcode: '516201-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      tickets: [
        { ticketBarcode: '038460-001', productId: prod.id, qty: 1 },
        { ticketBarcode: '038460-002', productId: prod.id, qty: 1 },
        { ticketBarcode: '038460-003', productId: prod.id, qty: 1 }
      ]
    });

    const s1 = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [{ productId: prod.id, gameNo: '5162', name: '錢進888', denomination: 100, barcode: '038460-001', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100, bookSerial: '038460', ticketSerial: '038460-001' }],
      totalAmount: 100
    });
    const s2 = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [{ productId: prod.id, gameNo: '5162', name: '錢進888', denomination: 100, barcode: '038460-002', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100, bookSerial: '038460', ticketSerial: '038460-002' }],
      totalAmount: 100
    });
    const s3 = await api.createSale({
      storeId: 'BRANCH_A',
      cashier: '朝富店銷售 (ma-c1)',
      items: [{ productId: prod.id, gameNo: '5162', name: '錢進888', denomination: 100, barcode: '038460-003', saleType: 'single_ticket', qty: 1, unitPrice: 100, totalAmount: 100, bookSerial: '038460', ticketSerial: '038460-003' }],
      totalAmount: 100
    });
    expect(s1.ok && s2.ok && s3.ok).toBe(true);

    // (A) 修改單筆銷售金額 (100 -> 200)
    const editRes = await api.updateSaleOrderAmount({
      saleId: s1.sale!.id,
      newTotalAmount: 200,
      newCashReceived: 200,
      reason: '測試修改銷售金額'
    });
    expect(editRes.ok).toBe(true);
    expect(editRes.sale?.totalAmount).toBe(200);
    expect(editRes.sale?.originalTotalAmount).toBe(100);

    // (B) 朝富店帳號 ma-c1 (role: branch_staff) 可直接作廢單筆銷售單 (免額外刷卡)
    const voidRes = await api.voidSaleOrder({
      saleId: s2.sale!.id,
      reason: '朝富店直接作廢測試單',
      operatorRole: mac1User.role
    });
    expect(voidRes.ok).toBe(true);

    // (C) 執行測試清帳歸零 (將朝富店累計銷售金額歸零為 NT$ 0，並解除所有已售鎖定)
    const resetRes = await api.resetStoreSalesForGoLive({
      storeId: 'BRANCH_A',
      restoreInventory: false,
      reason: '正式上線前歸零朝富店累計營收'
    });
    expect(resetRes.ok).toBe(true);
    expect(resetRes.clearedSalesCount).toBe(2);
    expect(resetRes.clearedRevenueAmount).toBe(300);

    const allSalesAfter = await api.getSales();
    const activeBranchASales = allSalesAfter.filter(s => s.storeId === 'BRANCH_A' && s.status !== 'voided');
    expect(activeBranchASales.reduce((sum, s) => sum + s.totalAmount, 0)).toBe(0);

    // 已解鎖之彩券可重新正常檢查放行
    const unlockedCheck = api.checkBarcodeSoldStatusRealtime('038460-001', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(unlockedCheck.isBlocked).toBe(false);

    // (D) 驗證一般店員 (clerk) 嘗試修改金額與累計歸零皆被 RBAC 強制阻擋
    const accounts = await api.getUserAccounts();
    const clerkAcc = accounts.find(a => a.role === 'clerk');
    if (clerkAcc) {
      localStorage.setItem(STORAGE_KEYS.CURRENT_USER_ID, clerkAcc.id);
      const clerkEdit = await api.updateSaleOrderAmount({
        saleId: s1.sale!.id,
        newTotalAmount: 0,
        reason: '店員越權改帳'
      });
      expect(clerkEdit.ok).toBe(false);
      expect(clerkEdit.errorCode).toBe('RBAC_CLERK_FORBIDDEN');

      const clerkReset = await api.resetStoreSalesForGoLive({
        storeId: 'BRANCH_A'
      });
      expect(clerkReset.ok).toBe(false);
      expect(clerkReset.errorCode).toBe('RBAC_CLERK_FORBIDDEN');
    }
  });
});
