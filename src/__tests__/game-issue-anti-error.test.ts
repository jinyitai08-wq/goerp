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
import {
  parseTaiwanLotteryBarcode,
  decodeF6800DataMatrixPayload,
  validateTaiwanLotteryGameNo,
  expandConsecutiveTicketRange,
  normalizeScratchGameTitle,
  isLegacyPlaceholderProduct,
  sortProductsPreferCanonical
} from '../utils/scratchBarcodeRules';

describe('期數防呆 (Game Issue Anti-Error) 與實拍異常修復全套驗收測試', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('1. 實拍照片 2 (0038460037)：10碼前導0 DataMatrix 精準拆解為本號 038460 / 張號 037，絕不誤拆前4碼 0384 當作期別', async () => {
    const products = await api.getProducts();
    const dm = decodeF6800DataMatrixPayload('0038460037');
    expect(dm.isDataMatrix).toBe(true);
    expect(dm.extractedBookSerial).toBe('038460');
    expect(dm.extractedTicketNoStr).toBe('037');
    expect(dm.hasExplicitGameNo).toBe(false);
    expect(dm.extractedGameNo).toBeUndefined();

    const parsed = parseTaiwanLotteryBarcode('0038460037', products);
    expect(parsed.isComplete).toBe(true);
    expect(parsed.bookSerial).toBe('038460');
    expect(parsed.ticketNo).toBe(37);
    expect(parsed.ticketNoString).toBe('037');
    expect(parsed.standardTicketCode).toBe('038460-037');
    expect(parsed.hasExplicitGameNo).toBe(false);
    expect(parsed.matchedProduct).toBeUndefined();
  });

  it('2. 實拍照片 1 & 2 整合：未綁定本號 0038460037 掃描時絕不誤判為 [5162] 錢進888，回傳 BOOK_NOT_INBOUND_OR_UNBOUND_GAME；綁定期別 5171 拆本後即可於 POS 與客顯精準結帳', async () => {
    // 建立朝富店實拍環境中的 [5162] 錢進888 與 [5171] (200元)獎金射手
    const prod5162 = await api.createProduct({
      name: '錢進888',
      denomination: 200,
      gameNo: '5162',
      barcode: '516201-001',
      ticketsPerBook: 100,
      status: 'active'
    });
    const prod5171 = await api.createProduct({
      name: '(200元)獎金射手',
      denomination: 200,
      gameNo: '5171',
      barcode: '517101-001',
      ticketsPerBook: 100,
      status: 'active'
    });

    // 先對 5162 進貨一筆，模擬過去「最後一筆進貨為 5162 錢進888」的現場情境
    await api.inboundProductBookDirectly({
      barcodeOrTicket: '5162-910001-001',
      productId: prod5162.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true,
      openImmediately: true
    });

    // 此時刷入尚未入庫綁定期別的 10 碼條碼 0038460037：
    // 系統必須回傳 BOOK_NOT_INBOUND_OR_UNBOUND_GAME，絕不可靜默 fallback 到 5162 錢進888！
    const unresolved = api.resolveInboundLotteryByBarcode('0038460037', 'single_ticket', 'BRANCH_A');
    expect(unresolved.matched).toBe(false);
    expect(unresolved.errorReason).toBe('BOOK_NOT_INBOUND_OR_UNBOUND_GAME');
    expect(unresolved.bookSerial).toBe('038460');
    expect(unresolved.standardTicketCode).toBe('038460-037');

    // 店長於 POS 將本號 038460 快速綁定至 [5171] (200元)獎金射手 並拆本開賣
    const bindRes = await api.inboundProductBookDirectly({
      barcodeOrTicket: '0038460037',
      productId: prod5171.id,
      storeId: 'BRANCH_A',
      operatorName: '朝富店銷售 (ma-c1)',
      strictGameMatch: true,
      openImmediately: true
    });
    expect(bindRes.ok).toBe(true);
    const tracked = bindRes.product?.activeBookInventory?.BRANCH_A?.find(b => b.bookSerial === '038460');
    expect(tracked?.bookSerial).toBe('038460');
    expect(tracked?.status).toBe('OPENED_AT_COUNTER');

    // 再次刷入 0038460037（同本任一張如 0038460037 或 0038460088）皆能精準識別為 [5171] (200元)獎金射手！
    const resolved = api.resolveInboundLotteryByBarcode('0038460037', 'single_ticket', 'BRANCH_A');
    expect(resolved.matched).toBe(true);
    expect(resolved.product?.gameNo).toBe('5171');
    expect(resolved.product?.name).toBe('(200元)獎金射手');
    expect(resolved.denomination).toBe(200);
    expect(resolved.bookSerial).toBe('038460');
    expect(resolved.ticketSerial).toBe('038460-037');

    // 執行 POS 單張銷售成功扣減庫存
    const saleRes = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: prod5171.id,
          gameNo: '5171',
          name: '(200元)獎金射手',
          denomination: 200,
          barcode: '0038460037',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200,
          bookSerial: '038460',
          ticketSerial: '038460-037',
          ticketSerials: ['038460-037']
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: '朝富店銷售 (ma-c1)',
      cashReceived: 200,
      changeAmount: 0
    });
    expect(saleRes.ok).toBe(true);

    // 再次刷入同一張 0038460037 必須被即時重複銷售防呆強制攔截
    const realtimeSold = api.checkBarcodeSoldStatusRealtime('0038460037', {
      storeId: 'BRANCH_A',
      saleType: 'single_ticket'
    });
    expect(realtimeSold.isBlocked).toBe(true);
    expect(realtimeSold.isSold).toBe(true);
    expect(realtimeSold.errorCode).toBe('TICKET_ALREADY_SOLD');
  });

  it('3. 實拍照片 1 (2026-10-10 舊版自動帶入截止日自癒 vs 明確下市鎖定防呆)：修補誤鎖的現役期別，同時嚴格阻擋真正已下市/明確過期彩券', async () => {
    const products = await api.getProducts();
    // 模擬舊版自動產生的預設 2026-10-10 截止日（無 explicitRedemptionEndDate 標記且 status === active）
    const rawStored = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS) || JSON.stringify(products));
    rawStored.push({
      ...products[0],
      id: 'legacy-5162',
      name: '錢進888',
      gameNo: '5162',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      costPerBook: 18000,
      barcode: '516299-001',
      publishDate: '2026-01-12',
      redemptionEndDate: '2026-10-10', // 舊版 +270d 假截止日
      status: 'active',
      stockBranchA: { books: 0, openedBooks: 1, looseTickets: 100 }
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(rawStored));

    // getProducts() 自動自癒舊版假截止日至 2027-12-31，不再誤擋現役銷售
    const healedList = await api.getProducts();
    const healed5162 = healedList.find(p => p.id === 'legacy-5162')!;
    expect(healed5162.status).toBe('active');
    expect(healed5162.redemptionEndDate).toBe('2027-12-31');

    // 若管理員明確設定為已下市 (discontinued) 或明確設定過去截止日 (explicitRedemptionEndDate: true)，必須強制阻擋銷售與進貨！
    await api.updateProduct(
      'legacy-5162',
      {
        redemptionEndDate: '2026-10-10',
        status: 'discontinued'
      },
      'admin'
    );

    const blockedInbound = await api.inboundProductBookDirectly({
      barcodeOrTicket: '5162-777001-001',
      productId: 'legacy-5162',
      storeId: 'BRANCH_A'
    });
    expect(blockedInbound.ok).toBe(false);
    expect(blockedInbound.errorCode).toBe('PRODUCT_DISCONTINUED_OR_EXPIRED');

    const blockedSale = await api.createSale({
      storeId: 'BRANCH_A',
      items: [
        {
          productId: 'legacy-5162',
          gameNo: '5162',
          name: '錢進888',
          denomination: 200,
          barcode: '516299-001',
          saleType: 'single_ticket',
          qty: 1,
          unitPrice: 200,
          totalAmount: 200
        }
      ],
      totalAmount: 200,
      paymentMethod: 'cash',
      cashier: '朝富店銷售 (ma-c1)'
    });
    expect(blockedSale.ok).toBe(false);
    expect(blockedSale.errorCode).toBe('PRODUCT_DISCONTINUED_OR_EXPIRED');
  });

  it('4. 期數防呆全套檢核：4碼純數字格式、重複期別阻擋、截止日早於發行日阻擋、跨期別本號衝突阻擋、條碼內嵌期別不符阻擋與連號跨期阻擋', async () => {
    // (a) 4 碼期別格式驗證（支援全形數字自動轉半形，阻擋 6 碼本號或英文字母）
    expect(validateTaiwanLotteryGameNo('５１７２').valid).toBe(true);
    expect(validateTaiwanLotteryGameNo('５１７２').normalized).toBe('5172');
    expect(validateTaiwanLotteryGameNo('038460').valid).toBe(false);
    expect(validateTaiwanLotteryGameNo('51A2').valid).toBe(false);
    expect(validateTaiwanLotteryGameNo('').valid).toBe(false);

    await expect(
      api.createProduct({
        name: '錯誤期別長碼測試',
        denomination: 200,
        gameNo: '038460',
        barcode: '038460-001'
      })
    ).rejects.toThrow(/INVALID_GAME_NO/);

    // (b) 建立 5172 期與 5169 期，並驗證重複期別阻擋 (DUPLICATE_GAME_NO)
    const p5172 = await api.createProduct({
      name: '(200元)猜拳高手',
      denomination: 200,
      gameNo: '5172',
      barcode: '517201-001'
    });
    const p5169 = await api.createProduct({
      name: '好運強強滾',
      denomination: 200,
      gameNo: '5169',
      barcode: '516901-001'
    });

    await expect(
      api.createProduct({
        name: '重複期別測試',
        denomination: 200,
        gameNo: '5172',
        barcode: '517299-001'
      })
    ).rejects.toThrow(/DUPLICATE_GAME_NO/);

    await expect(
      api.updateProduct(p5169.id, { gameNo: '5172' }, 'admin')
    ).rejects.toThrow(/DUPLICATE_GAME_NO/);

    // (c) 截止日早於發行日阻擋 (INVALID_EXPIRY_DATE)
    await expect(
      api.createProduct({
        name: '效期顛倒測試',
        denomination: 200,
        gameNo: '5190',
        barcode: '519001-001',
        publishDate: '2026-11-24',
        redemptionEndDate: '2026-10-01'
      })
    ).rejects.toThrow(/INVALID_EXPIRY_DATE/);

    // (d) 跨期別本號衝突阻擋 (GAME_NO_BOOK_CONFLICT)
    const firstIn = await api.inboundProductBookDirectly({
      barcodeOrTicket: '0055660001',
      productId: p5172.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(firstIn.ok).toBe(true);

    const crossGameConflict = await api.inboundProductBookDirectly({
      barcodeOrTicket: '0055660001',
      productId: p5169.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(crossGameConflict.ok).toBe(false);
    expect(crossGameConflict.errorCode).toBe('GAME_NO_BOOK_CONFLICT');

    // (e) 條碼內含明確期別 (5172-880100-001) 卻試圖入庫至 5169 期 -> 強制阻擋 (BARCODE_GAME_NO_MISMATCH)
    const mismatchIn = await api.inboundProductBookDirectly({
      barcodeOrTicket: '5172-880100-001',
      productId: p5169.id,
      storeId: 'BRANCH_A',
      strictGameMatch: true
    });
    expect(mismatchIn.ok).toBe(false);
    expect(mismatchIn.errorCode).toBe('BARCODE_GAME_NO_MISMATCH');

    // (f) 連號區間快刷跨期別阻擋 (CROSS_GAME_RANGE_FORBIDDEN)
    const allProds = await api.getProducts();
    const crossRange = expandConsecutiveTicketRange('5172-880100-001', '5169-880100-010', allProds);
    expect(crossRange.ok).toBe(false);
    expect(crossRange.errorCode).toBe('CROSS_GAME_RANGE_FORBIDDEN');
  });

  it('5. 實拍照片 S__74506275 修復驗收：朝富店第一項誤建 [0406期 獎金射手 (123456-001 / 規格說明待編輯)] 自動無損合併至第二項正式 [5171期 (200元)獎金射手]，散裝進貨與銷售 100% 歸入 5171 期', async () => {
    const baseProducts = await api.getProducts();

    // 模擬朝富店實拍畫面狀態：第一項為早期誤建 0406 期「獎金射手」(含已誤入之散張 12 張與本號 040618)，第二項為正確 5171 期「(200元)獎金射手」
    const legacy0406 = {
      id: 'legacy-0406-shooter',
      gameNo: '0406',
      name: '獎金射手',
      denomination: 200 as const,
      ticketsPerBook: 100,
      bookPrice: 20000,
      commissionRate: 0.1,
      costPerBook: 18000,
      barcode: '123456-001',
      barcodePrefix: '123456',
      qrFormat: 'GAME=0406;PACK=123456;TICKET=001;DENOM=200;TICKETS=100;',
      winRate: 35,
      topPrize: '規格說明待編輯',
      topPrizeCount: 5,
      status: 'active' as const,
      publishDate: '2026-11-01',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 12 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: 5,
      primaryBin: 'HQ-A01',
      updatedAt: '2026-11-29T00:00:00.000Z',
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '040618',
            startTicket: '040618-001',
            endTicket: '040618-100',
            ticketCount: 100,
            remainingTickets: 12,
            status: 'OPENED_AT_COUNTER' as const,
            ticketBarcodes: ['040618-005'],
            scannedAt: '2026-11-29T00:00:00.000Z',
            scannedBy: '朝富店 (ma-c1)'
          }
        ]
      }
    };

    const official5171 = {
      id: 'official-5171-shooter',
      gameNo: '5171',
      name: '(200元)獎金射手',
      denomination: 200 as const,
      ticketsPerBook: 100,
      bookPrice: 20000,
      commissionRate: 0.1,
      costPerBook: 18000,
      barcode: '051712',
      barcodePrefix: '051712',
      qrFormat: 'GAME=5171;PACK=051712;TICKET=001;DENOM=200;TICKETS=100;',
      winRate: 35,
      topPrize: '200萬',
      topPrizeCount: 5,
      status: 'active' as const,
      publishDate: '2026-11-01',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 3 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: 5,
      primaryBin: 'HQ-A01',
      updatedAt: '2026-11-29T00:00:00.000Z'
    };

    expect(normalizeScratchGameTitle(legacy0406.name)).toBe('獎金射手');
    expect(normalizeScratchGameTitle(official5171.name)).toBe('獎金射手');
    expect(isLegacyPlaceholderProduct(legacy0406)).toBe(true);
    expect(isLegacyPlaceholderProduct(official5171)).toBe(false);

    // 確認條碼前4碼為 0406 的真實票號 (如 040699-008) 絕不會被誤判成 0406 期佔位項
    const parsedBeforeHeal = parseTaiwanLotteryBarcode('040699-008', [legacy0406, official5171]);
    expect(parsedBeforeHeal.matchedProduct?.id).not.toBe('legacy-0406-shooter');

    // 排序規則：正式 5171 期永遠優先排在佔位項之前
    const sorted = sortProductsPreferCanonical([legacy0406, official5171]);
    expect(sorted[0].gameNo).toBe('5171');

    localStorage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([legacy0406, official5171, ...baseProducts])
    );
    localStorage.setItem(
      STORAGE_KEYS.INVENTORY_TX,
      JSON.stringify([
        {
          id: 'tx-legacy-0406-1',
          timestamp: new Date().toISOString(),
          type: 'PURCHASE_IN',
          docNo: 'LOOSE-C1-20261129-101',
          storeId: 'BRANCH_A',
          storeName: '朝富店',
          productId: legacy0406.id,
          gameNo: '0406',
          productName: '獎金射手',
          denomination: 200,
          barcode: '040618-005',
          bookSerial: '040618',
          qtyChangeBooks: 0,
          qtyChangeTickets: 12,
          balanceBooksAfter: 0,
          balanceTicketsAfter: 12,
          unitCost: 180,
          unitPrice: 200,
          totalAmount: 2160,
          operator: '朝富店 (ma-c1)',
          notes: '散裝進貨'
        }
      ])
    );

    // 呼叫 getProducts() 時自動無損合併 0406 -> 5171
    const healedProducts = await api.getProducts();
    expect(healedProducts.find(p => p.gameNo === '0406')).toBeUndefined();

    const merged5171 = healedProducts.find(p => p.gameNo === '5171')!;
    expect(merged5171).toBeDefined();
    expect(merged5171.name).toBe('(200元)獎金射手');
    // 朝富店散張應為 3 + 12 = 15 張，且本號 040618 已無損移轉至 5171 期
    expect(merged5171.stockBranchA.looseTickets).toBe(15);
    expect(merged5171.activeBookInventory?.BRANCH_A?.some(b => b.bookSerial === '040618')).toBe(true);

    // 異動流水亦已自動歸戶至 5171 期
    const txAfterHeal = JSON.parse(localStorage.getItem(STORAGE_KEYS.INVENTORY_TX) || '[]');
    expect(txAfterHeal[0].gameNo).toBe('5171');
    expect(txAfterHeal[0].productId).toBe(merged5171.id);

    // 再次執行散裝進貨（刷入 051712-021 與先前同本號 040618-022）-> 皆精準入到 5171 期 (200元)獎金射手
    const looseRes = await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      tickets: [
        { ticketBarcode: '051712-021', qty: 1 },
        { ticketBarcode: '040618-022', productId: merged5171.id, qty: 1 }
      ]
    });
    expect(looseRes.ok).toBe(true);
    expect(looseRes.inboundCount).toBe(2);
    expect(looseRes.details.every(d => d.productId === merged5171.id)).toBe(true);

    const afterLooseProds = await api.getProducts();
    const updated5171 = afterLooseProds.find(p => p.gameNo === '5171')!;
    expect(updated5171.stockBranchA.looseTickets).toBe(17);
  });

  it('6. 手動一鍵合併重複錯期品項 (api.mergeDuplicateProduct) 與店員 RBAC 權限阻擋驗收', async () => {
    const pWrong = await api.createProduct({
      name: '獎金射手(誤建期數)',
      denomination: 200,
      gameNo: '0407',
      barcode: '051799-001',
      topPrize: '200萬元',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 1, looseTickets: 5 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    });
    const pRight = await api.createProduct({
      name: '(200元)獎金射手',
      denomination: 200,
      gameNo: '5171',
      barcode: '051712',
      topPrize: '200萬',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 8 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    });

    // 店員角色 (clerk) 嘗試合併應遭到 RBAC 阻擋
    await expect(
      api.mergeDuplicateProduct({
        sourceProductId: pWrong.id,
        targetProductId: pRight.id,
        operatorRole: 'clerk'
      })
    ).rejects.toThrow(/RBAC/);

    // 店長 / 管理員執行一鍵合併 -> 0407 期庫存 (1本 + 5散張) 無損併入 5171 期 (0本 + 8散張 = 1本 + 13散張)
    const mergeRes = await api.mergeDuplicateProduct({
      sourceProductId: pWrong.id,
      targetProductId: pRight.id,
      newBarcode: '051712-001',
      operatorRole: 'admin'
    });
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.mergedProduct.gameNo).toBe('5171');
    expect(mergeRes.mergedProduct.stockBranchA.books).toBe(1);
    expect(mergeRes.mergedProduct.stockBranchA.looseTickets).toBe(13);
    expect(mergeRes.mergedProduct.barcode).toBe('051712-001');

    const finalList = await api.getProducts();
    expect(finalList.find(p => p.id === pWrong.id)).toBeUndefined();
    expect(finalList.find(p => p.id === pRight.id)?.stockBranchA.looseTickets).toBe(13);
  });
});
