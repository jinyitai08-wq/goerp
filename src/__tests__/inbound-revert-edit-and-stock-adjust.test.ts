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
import { ScratchProduct } from '../types';

function makeProduct(overrides: Partial<ScratchProduct> & Pick<ScratchProduct, 'id' | 'gameNo' | 'name' | 'denomination' | 'ticketsPerBook'>): ScratchProduct {
  const bookPrice = overrides.denomination * overrides.ticketsPerBook;
  return {
    id: overrides.id,
    gameNo: overrides.gameNo,
    name: overrides.name,
    denomination: overrides.denomination,
    ticketsPerBook: overrides.ticketsPerBook,
    bookPrice,
    commissionRate: 0.1,
    costPerBook: Math.round(bookPrice * 0.9),
    barcode: overrides.barcode || `${overrides.gameNo}01-001`,
    barcodePrefix: overrides.barcodePrefix || `${overrides.gameNo}01`,
    qrFormat: `GAME=${overrides.gameNo};`,
    winRate: 33,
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
    safetyStockBooks: 5,
    primaryBin: 'HQ-A01',
    activeBookInventory: {},
    updatedAt: '2026-12-07 15:44:00',
    ...overrides
  };
}

describe('進貨驗收編輯/沖正同步雲端、防進錯貨與在席庫存調整驗證測試', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify([]));
  });

  it('1. 重現 IMG_5671：朝富店 (ma-c1) 編輯已完成 (1/1) 採購單之誤刷本號 (024670 金鑽派對 -> 金磚疊疊樂)，即使 poId 失效亦不報「找不到指定的採購進貨單」且舊品項不復活', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5173 = makeProduct({
      id: 'prod-5173',
      gameNo: '5173',
      name: '金鑽派對',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '0028215001',
      barcodePrefix: '028215'
    });
    const prod5166 = makeProduct({
      id: 'prod-5166',
      gameNo: '5166',
      name: '金磚疊疊樂',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '024670-001',
      barcodePrefix: '024670'
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5173, prod5166]));

    // 先模擬誤刷入庫至 5173 金鑽派對 (本號 024670)
    const inboundRes = await api.inboundBatchBooks({
      barcodeOrTicket: '024670-001',
      bookCount: 1,
      productId: prod5173.id,
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(inboundRes.ok).toBe(true);
    expect(inboundRes.po).toBeDefined();

    // 刻意傳入一個不存在/過期的 poId，測試三層智慧定位仍可依 (門市 + 品項 + 本號 024670) 找到並完成修改
    const editRes = await api.updateScannedBookInPO({
      poId: 'po-stale-nonexistent-id',
      oldProductId: prod5173.id,
      oldBookSerial: '024670',
      newProductId: prod5166.id,
      newBookSerial: '024670-001',
      newBookCount: 1
    });
    expect(editRes.ok).toBe(true);
    expect(editRes.message).not.toContain('找不到指定的採購進貨單');

    // 重新讀取 getProducts() & getPurchaseOrders()（觸發 recoverMissingInboundRecords + reconcileProductsWithInboundLedger）
    const [afterProds, afterPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
    const p5173After = afterProds.find(p => p.id === prod5173.id)!;
    const p5166After = afterProds.find(p => p.id === prod5166.id)!;

    expect(p5173After.stockBranchA.books).toBe(0);
    expect((p5173After.activeBookInventory?.BRANCH_A || []).some(b => b.bookSerial === '024670')).toBe(false);
    expect(p5166After.stockBranchA.books).toBe(1);
    expect((p5166After.activeBookInventory?.BRANCH_A || []).some(b => b.bookSerial === '024670')).toBe(true);
    expect(afterPos.some(po => po.items.some(it => it.productId === prod5166.id && it.receivedBooks === 1))).toBe(true);
  });

  it('2. 重現 IMG_5672：單本進貨刪除沖正與同批散裝進貨單張修改/沖正，不誤傷同單其他散張且重新載入後不復活', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5173 = makeProduct({
      id: 'prod-5173',
      gameNo: '5173',
      name: '金鑽派對',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '028230-001',
      barcodePrefix: '028230'
    });
    const prod5166 = makeProduct({
      id: 'prod-5166',
      gameNo: '5166',
      name: '金磚疊疊樂',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '024670-001',
      barcodePrefix: '024670'
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5173, prod5166]));

    // (A) 整本進貨後執行刪除沖正
    const bookIn = await api.inboundBatchBooks({
      barcodeOrTicket: '028230-001',
      bookCount: 1,
      productId: prod5173.id,
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(bookIn.ok).toBe(true);

    const revBook = await api.removeScannedBookFromPO({
      poId: bookIn.po!.id,
      productId: prod5173.id,
      bookSerial: '028230',
      reason: '誤刷沖正測試'
    });
    expect(revBook.ok).toBe(true);

    // (B) 同批刷入 4 張散裝彩券 (096..099)，沖正第 099 張，並將第 098 張修改為 金磚疊疊樂
    const looseIn = await api.inboundLooseTickets({
      tickets: [
        { ticketBarcode: '028230-096', productId: prod5173.id, qty: 1 },
        { ticketBarcode: '028230-097', productId: prod5173.id, qty: 1 },
        { ticketBarcode: '028230-098', productId: prod5173.id, qty: 1 },
        { ticketBarcode: '028230-099', productId: prod5173.id, qty: 1 }
      ],
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(looseIn.ok).toBe(true);

    const looseListBefore = await api.getLooseInboundTransactions('BRANCH_A');
    expect(looseListBefore).toHaveLength(4);

    const tx099 = looseListBefore.find(t => t.barcode === '028230-099')!;
    const tx098 = looseListBefore.find(t => t.barcode === '028230-098')!;

    const revLoose = await api.revertLooseInboundTransaction({
      txId: tx099.id,
      reason: '散裝誤刷沖正'
    });
    expect(revLoose.ok).toBe(true);

    const editLoose = await api.updateLooseInboundTransaction({
      txId: tx098.id,
      newProductId: prod5166.id,
      newBarcode: '024670-098',
      newQtyTickets: 1
    });
    expect(editLoose.ok).toBe(true);

    const [prodsAfter, looseAfter] = await Promise.all([
      api.getProducts(),
      api.getLooseInboundTransactions('BRANCH_A')
    ]);
    const p5173After = prodsAfter.find(p => p.id === prod5173.id)!;
    const p5166After = prodsAfter.find(p => p.id === prod5166.id)!;

    expect(p5173After.stockBranchA.books).toBe(0);
    expect(p5173After.stockBranchA.looseTickets).toBe(2); // 096, 097 保留，未受 099 沖正波及
    expect(p5166After.stockBranchA.looseTickets).toBe(1); // 098 改掛至 5166
    expect(looseAfter).toHaveLength(3);
    expect(looseAfter.some(t => t.barcode === '028230-099')).toBe(false);
  });

  it('3. 掃碼防漏與防進錯貨：當前採購單已滿 (1/1 completed) 時繼續刷入自動建新單入庫；10 碼無期別條碼於多品項未指定時強制要求選擇期別', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prodA = makeProduct({
      id: 'prod-200-a',
      gameNo: '5173',
      name: '金鑽派對',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '028215-001',
      barcodePrefix: '028215'
    });
    const prodB = makeProduct({
      id: 'prod-200-b',
      gameNo: '5166',
      name: '金磚疊疊樂',
      denomination: 200,
      ticketsPerBook: 100,
      barcode: '024670-001',
      barcodePrefix: '024670'
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prodA, prodB]));

    // 先建立一張已完成 1/1 的採購單
    const firstBook = await api.inboundBatchBooks({
      barcodeOrTicket: '028215-001',
      bookCount: 1,
      productId: prodA.id,
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(firstBook.ok).toBe(true);
    expect(firstBook.po?.status).toBe('completed');

    // 帶著已完成之 poId 繼續刷入第二本，系統應自動建立新進貨單並成功入庫 (+1 本)，絕不漏進貨！
    const secondBook = await api.inboundBatchBooks({
      barcodeOrTicket: '024670-001',
      bookCount: 1,
      poId: firstBook.po!.id,
      targetStore: 'BRANCH_A',
      operatorName: chaofuUser.name
    });
    expect(secondBook.ok).toBe(true);
    expect(secondBook.po?.id).not.toBe(firstBook.po!.id);

    const prodsAfterSecond = await api.getProducts();
    expect(prodsAfterSecond.find(p => p.id === prodA.id)?.stockBranchA.books).toBe(1);
    expect(prodsAfterSecond.find(p => p.id === prodB.id)?.stockBranchA.books).toBe(1);

    // 建立一張含 2 款未綁定冊號品項的待驗收採購單，刷入未知 10 碼條碼應阻擋 GAME_NO_SELECTION_REQUIRED，禁止盲猜第一列造成進錯貨
    const openPo = await api.createPurchaseOrder({
      supplierName: '台灣彩券',
      targetStore: 'BRANCH_A',
      storeName: '朝富店',
      totalBooks: 2,
      totalCostAmount: 36000,
      totalFaceValue: 40000,
      items: [
        {
          productId: prodA.id,
          gameNo: prodA.gameNo,
          name: prodA.name,
          denomination: 200,
          barcode: prodA.barcode,
          orderBooks: 1,
          receivedBooks: 0,
          bookPrice: 20000,
          unitCost: 18000,
          ticketsPerBook: 100,
          totalValue: 20000,
          scannedBookSerials: []
        },
        {
          productId: prodB.id,
          gameNo: prodB.gameNo,
          name: prodB.name,
          denomination: 200,
          barcode: prodB.barcode,
          orderBooks: 1,
          receivedBooks: 0,
          bookPrice: 20000,
          unitCost: 18000,
          ticketsPerBook: 100,
          totalValue: 20000,
          scannedBookSerials: []
        }
      ]
    });

    const ambiguousMultiItemScan = await api.receivePurchaseOrderBook(openPo.id, '0099990001');
    expect(ambiguousMultiItemScan.ok).toBe(false);
    expect(ambiguousMultiItemScan.errorCode).toBe('AMBIGUOUS_PO_GAME_NO');

    // 建立僅含 1 款 $200 品項但系統內有多款有效 $200 彩券的待驗收單，刷入未知冊號 10 碼條碼亦須要求確認期別 GAME_NO_SELECTION_REQUIRED
    const singleItemOpenPo = await api.createPurchaseOrder({
      supplierName: '台灣彩券',
      targetStore: 'BRANCH_A',
      storeName: '朝富店',
      totalBooks: 1,
      totalCostAmount: 18000,
      totalFaceValue: 20000,
      items: [
        {
          productId: prodA.id,
          gameNo: prodA.gameNo,
          name: prodA.name,
          denomination: 200,
          barcode: prodA.barcode,
          orderBooks: 1,
          receivedBooks: 0,
          bookPrice: 20000,
          unitCost: 18000,
          ticketsPerBook: 100,
          totalValue: 20000,
          scannedBookSerials: []
        }
      ]
    });
    const ambiguousSingleItemScan = await api.receivePurchaseOrderBook(singleItemOpenPo.id, '0099990001');
    expect(ambiguousSingleItemScan.ok).toBe(false);
    expect(ambiguousSingleItemScan.errorCode).toBe('GAME_NO_SELECTION_REQUIRED');
  });

  it('4. 在席庫存「調整」按鍵 API (adjustStoreOnHandStock)：支援門市人員直接修正整本本數 + 拆零散張並同步資料庫，且嚴格阻擋跨店調整', async () => {
    const chaofuUser = INITIAL_USER_ACCOUNTS.find(u => u.username === 'ma-c1')!;
    setSessionUserId(chaofuUser.id);

    const prod5173 = makeProduct({
      id: 'prod-5173',
      gameNo: '5173',
      name: '金鑽派對',
      denomination: 200,
      ticketsPerBook: 100,
      stockBranchA: { books: 3, looseTickets: 15 }
    });
    const prod5166 = makeProduct({
      id: 'prod-5166',
      gameNo: '5166',
      name: '金磚疊疊樂',
      denomination: 200,
      ticketsPerBook: 100,
      stockBranchA: { books: 0, looseTickets: 4 }
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5173, prod5166]));

    // 跨店調整溪南店 (BRANCH_B) 必須被權限守衛攔截 (403 RBAC_CROSS_STORE_FORBIDDEN)
    const crossStoreDenied = await api.adjustStoreOnHandStock({
      storeId: 'BRANCH_B',
      items: [{ productId: prod5173.id, actualBooks: 1, actualLooseTickets: 0 }],
      reasonText: '跨店測試'
    });
    expect(crossStoreDenied.ok).toBe(false);
    expect((crossStoreDenied as any).errorCode).toBe('RBAC_CROSS_STORE_FORBIDDEN');

    // 調整朝富店 (BRANCH_A) 本店在席庫存：5173 改為 1 本 + 8 張；5166 改為 2 本 + 0 張
    const adjRes = await api.adjustStoreOnHandStock({
      storeId: 'BRANCH_A',
      items: [
        { productId: prod5173.id, actualBooks: 1, actualLooseTickets: 8 },
        { productId: prod5166.id, actualBooks: 2, actualLooseTickets: 0 }
      ],
      reasonText: '朝富店現場盤點在席庫存校正'
    });
    expect(adjRes.ok).toBe(true);
    expect(adjRes.adjustedCount).toBe(2);

    // 重新呼叫 getProducts() 確認在席本數與散張不會被舊流水帳覆寫跳回
    const latestProds = await api.getProducts();
    const p5173After = latestProds.find(p => p.id === prod5173.id)!;
    const p5166After = latestProds.find(p => p.id === prod5166.id)!;

    expect(p5173After.stockBranchA.books).toBe(1);
    expect(p5173After.stockBranchA.looseTickets).toBe(8);
    expect(p5166After.stockBranchA.books).toBe(2);
    expect(p5166After.stockBranchA.looseTickets).toBe(0);
  });
});
