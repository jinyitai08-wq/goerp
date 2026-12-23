import { describe, it, expect, beforeEach } from 'vitest';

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

import { api, STORAGE_KEYS } from '../services/api';
import { setSessionUserId } from '../services/auth';
import { INITIAL_USER_ACCOUNTS } from '../utils/scratchData';
import { ScratchProduct } from '../types';

describe('朝富店 (ma-c1 / BRANCH_A) 入庫與 POS 銷貨異常修復全套驗收測試', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
  });

  it('1. 實拍案例重現：早期 clearAllInventoryData 遺留幽靈 SEALED 本號 (041990 喜從天降) 且 stockBranchA 為 0 時，不鎖死朝富店重新入庫，入庫後可立即於 POS 刷碼銷貨', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    expect(chaofuUser).toBeDefined();
    expect(chaofuUser.storeId).toBe('BRANCH_A');

    // 建立 [5168] 喜從天降，模擬資料庫中清空歸零前遺留的幽靈 SEALED 本號 (041990) 但 stockBranchA = 0
    const prod5168: ScratchProduct = {
      id: 'scratch-200-2723',
      gameNo: '5168',
      name: '喜從天降',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      commissionRate: 0.1,
      costPerBook: 18000,
      barcode: '029855-001',
      barcodePrefix: '029855',
      qrFormat: 'GAME=5168;PACK=029855;TICKET=001;DENOM=200;TICKETS=100;',
      winRate: 30,
      topPrize: '200萬元',
      topPrizeCount: 5,
      status: 'active',
      publishDate: '2026-01-15',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: 10,
      primaryBin: 'HQ-A01',
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '041990',
            startTicket: '041990-001',
            endTicket: '041990-100',
            ticketCount: 100,
            remainingTickets: 100,
            numberingBase: 1,
            shiftCheckpointTicketNo: 1,
            status: 'SEALED',
            ticketBarcodes: [],
            scannedAt: '2026-11-11T16:28:18.921Z',
            scannedBy: '朝富店銷售 (ma-c1)'
          }
        ]
      },
      updatedAt: '2026-11-23T10:02:15.891Z'
    };

    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5168]));
    localStorage.setItem(
      STORAGE_KEYS.AUDIT_LOGS,
      JSON.stringify([
        {
          id: 'AUD-CLEAR-001',
          timestamp: '2026-11-23T10:02:15.893Z',
          userId: 'usr-hq-01',
          userName: 'admin',
          userRole: 'admin',
          storeId: 'HQ',
          storeName: '總店',
          module: 'SYSTEM_SECURITY',
          moduleText: '系統資料庫管理',
          actionType: 'DELETE',
          actionTypeText: '清空歸零所有資料',
          summary: '清空歸零',
          riskLevel: 'CRITICAL',
          status: 'SUCCESS'
        }
      ])
    );

    setSessionUserId(chaofuUser.id);

    // 未真正入庫前，朝富店在庫為 0，此時刷賣必須嚴格阻擋 INSUFFICIENT_TICKETS
    const blockedBeforeInbound = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod5168.id,
          gameNo: '5168',
          name: '喜從天降',
          denomination: 200,
          barcode: '041990-001',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '041990',
          ticketSerial: '041990-001',
          ticketSerials: ['041990-001']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: chaofuUser.name
    });
    expect(blockedBeforeInbound.ok).toBe(false);
    expect(blockedBeforeInbound.errorCode).toBe('INSUFFICIENT_TICKETS');

    // 今日朝富店 (ma-c1) 正式將本號 041990 入庫：不可再被幽靈 SEALED 阻擋為 BOOK_ALREADY_IN_INVENTORY！
    const inboundRes = await api.inboundBatchBooks({
      barcodeOrTicket: '041990-001',
      bookCount: 1,
      productId: prod5168.id,
      storeId: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(inboundRes.ok).toBe(true);
    expect(inboundRes.inboundBooks).toBe(1);

    // 入庫完成後，朝富店於 POS 刷碼銷售 [喜從天降] 041990-001 必須順利成交！
    const resolved = api.resolveInboundLotteryByBarcode('041990-001', 'single_ticket', 'BRANCH_A');
    expect(resolved.matched).toBe(true);
    expect(resolved.product?.id).toBe(prod5168.id);

    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: resolved.product!.id,
          gameNo: resolved.product!.gameNo,
          name: resolved.product!.name,
          denomination: resolved.product!.denomination,
          barcode: '041990-001',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '041990',
          ticketSerial: '041990-001',
          ticketSerials: ['041990-001']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: chaofuUser.name
    });
    expect(saleRes.ok).toBe(true);
    expect(saleRes.sale?.storeId).toBe('BRANCH_A');
    expect(saleRes.sale?.totalAmount).toBe(200);

    const afterProds = await api.getProducts();
    const after5168 = afterProds.find(p => p.id === prod5168.id)!;
    expect(after5168.stockBranchA.books).toBe(0);
    expect(after5168.stockBranchA.looseTickets).toBe(99);
  });

  it('2. 雲端鏡像競態覆寫自癒：朝富店今日入庫 [喜從天降] 後，即使 PRODUCTS 快照被舊雲端 0 庫存覆蓋，系統會依據 INVENTORY_TX / PO 自動補回朝富店在席庫存並完成 POS 銷貨', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5168 = await api.createProduct({
      name: '喜從天降',
      denomination: 200,
      gameNo: '5168',
      barcode: '029855-001',
      ticketsPerBook: 100,
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      status: 'active'
    });

    // 朝富店散裝入庫 5 張喜從天降
    const looseRes = await api.inboundLooseTickets({
      tickets: [
        { ticketBarcode: '041990-011', productId: prod5168.id, qty: 5 }
      ],
      storeId: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(looseRes.ok).toBe(true);
    expect(looseRes.inboundCount).toBe(5);

    // 模擬雲端超過 1MB 或舊視窗快照將 PRODUCTS 中 stockBranchA 覆蓋回 0 本 0 張（updatedAt 較舊）
    const rawProds: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS) || '[]');
    const staleProds = rawProds.map(p =>
      p.id === prod5168.id
        ? {
            ...p,
            stockBranchA: { books: 0, looseTickets: 0 },
            updatedAt: '2026-11-23T10:02:15.891Z'
          }
        : p
    );
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(staleProds));

    // 朝富店於 POS 直接結帳 1 張喜從天降：createSale 內建對帳自癒應自動還原 5 張散票並成功扣減為 4 張，絕不報 INSUFFICIENT_TICKETS！
    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod5168.id,
          gameNo: '5168',
          name: '喜從天降',
          denomination: 200,
          barcode: '041990-011',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '041990',
          ticketSerial: '041990-011',
          ticketSerials: ['041990-011']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: chaofuUser.name
    });

    expect(saleRes.ok).toBe(true);
    const healedProds = await api.getProducts();
    const healed5168 = healedProds.find(p => p.id === prod5168.id)!;
    expect(healed5168.stockBranchA.looseTickets).toBe(4);
  });

  it('3. 分店帳號門市自動歸屬防護：以朝富店 (ma-c1) 登入呼叫 inboundProductBookDirectly 未傳 storeId 時，必須入庫至 BRANCH_A 而非誤入總店 HQ', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod = await api.createProduct({
      name: '喜從天降',
      denomination: 200,
      gameNo: '5168',
      barcode: '029855-001',
      ticketsPerBook: 100,
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      status: 'active'
    });

    // 未顯式傳入 storeId
    const directRes = await api.inboundProductBookDirectly({
      barcodeOrTicket: '041995-001',
      productId: prod.id,
      openImmediately: true
    });
    expect(directRes.ok).toBe(true);

    const prods = await api.getProducts();
    const updated = prods.find(p => p.id === prod.id)!;
    expect(updated.stockHQ.books).toBe(0);
    expect(updated.stockHQ.looseTickets).toBe(0);
    expect(updated.stockBranchA.looseTickets).toBe(100);

    // 立即在朝富店 POS 銷售 2 張
    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          gameNo: '5168',
          name: '喜從天降',
          denomination: 200,
          barcode: '041995-001',
          saleType: 'single_ticket',
          qty: 2,
          unitPrice: 200,
          totalAmount: 400,
          bookSerial: '041995',
          ticketSerials: ['041995-001', '041995-002']
        }
      ],
      totalAmount: 400,
      paymentMethod: 'cash',
      cashier: chaofuUser.name
    });
    expect(saleRes.ok).toBe(true);
  });

  it('4. clearAllInventoryData 完整性驗證：管理員執行清空歸零後，activeBookInventory 與 SOLD_TICKETS 必須同步清空，不留任何阻擋後續入庫或銷貨的殘留狀態', async () => {
    const adminUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'admin')!;
    setSessionUserId(adminUser.id);

    const prod = await api.createProduct({
      name: '喜從天降',
      denomination: 200,
      gameNo: '5168',
      barcode: '029855-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    await api.inboundBatchBooks({
      barcodeOrTicket: '041999-001',
      bookCount: 1,
      productId: prod.id,
      storeId: 'BRANCH_A'
    });

    await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          gameNo: '5168',
          name: '喜從天降',
          denomination: 200,
          barcode: '041999-001',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '041999',
          ticketSerial: '041999-001',
          ticketSerials: ['041999-001']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: '朝富店銷售'
    });

    const clearRes = await api.clearAllInventoryData();
    expect(clearRes.success).toBe(true);

    const afterClearProds = await api.getProducts();
    const afterProd = afterClearProds.find(p => p.id === prod.id)!;
    expect(afterProd.stockBranchA).toEqual({ books: 0, looseTickets: 0 });
    expect(afterProd.activeBookInventory).toEqual({});
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.SOLD_TICKETS) || '[]')).toEqual([]);

    // 清空後切換朝富店重新入庫同一本 041999 並銷售同一張 041999-001，必須 100% 順暢無阻
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const reInbound = await api.inboundBatchBooks({
      barcodeOrTicket: '041999-001',
      bookCount: 1,
      productId: prod.id,
      storeId: 'BRANCH_A'
    });
    expect(reInbound.ok).toBe(true);

    const reSale = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod.id,
          gameNo: '5168',
          name: '喜從天降',
          denomination: 200,
          barcode: '041999-001',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '041999',
          ticketSerial: '041999-001',
          ticketSerials: ['041999-001']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: chaofuUser.name
    });
    expect(reSale.ok).toBe(true);
  });
  it('同一台同時重掃一本只增加一次，找不到商品時不得結案', async () => {
    const user = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(user.id);
    const prod = await api.createProduct({name:'掃描驗收測試',gameNo:'5199',denomination:200,barcode:'096321-001',ticketsPerBook:100,status:'active',stockBranchA:{books:0,looseTickets:0}});
    const scan = () => api.inboundProductBookDirectly({barcodeOrTicket:'096322-001',productId:prod.id});
    const results = await Promise.all([scan(),scan()]);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect((await api.getProducts()).find(p => p.id===prod.id)?.stockBranchA.books).toBe(1);
    const missing = {id:'test-missing',poNumber:'test-po',targetStore:'BRANCH_A',status:'receiving',items:[{productId:'absent',gameNo:'5999',barcode:'096324-001',orderBooks:1,receivedBooks:0,ticketsPerBook:100,denomination:200}]};
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS,JSON.stringify([missing]));
    const refused = await api.receivePurchaseOrderBook(missing.id,'096324-001');
    expect(refused.ok).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.PURCHASE_ORDERS)!)[0]).toEqual(missing);
  });
});
