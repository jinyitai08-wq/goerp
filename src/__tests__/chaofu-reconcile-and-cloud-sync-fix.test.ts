import { describe, it, expect } from 'vitest';
import {
  sanitizeForFirestore,
  resetFirestoreQuotaCircuit,
  resetMirrorWriteFailure,
  getSyncStatus
} from '../services/cloudSync';
import {
  api,
  findDuplicatedSyntheticInbound,
  KNOWN_DUPLICATE_INBOUND_DOC_NOS,
  KNOWN_DUPLICATE_INBOUND_TX_IDS,
  reconcileChaofuGapSaleList,
  CHAOFU_GAP_RECON_SALE_ID
} from '../services/api';
import { PurchaseOrder, InventoryTransaction, ScratchSale } from '../types';

describe('朝富店進貨/營收對帳與雲端同步除錯迴歸測試', () => {
  it('sanitizeForFirestore 應移除物件內 undefined 鍵值並保留陣列內 null，避免違反 Firestore 安全規則', () => {
    const raw = {
      id: 'sale-1',
      saleNo: 'SAL-C1-001',
      storeId: 'BRANCH_A',
      totalAmount: 200,
      prizeRedemptionAmount: undefined,
      voidReason: undefined,
      items: [{ productId: 'p1', note: undefined }, undefined]
    };
    const sanitized = sanitizeForFirestore(raw) as any;
    expect('prizeRedemptionAmount' in sanitized).toBe(false);
    expect('voidReason' in sanitized).toBe(false);
    expect('note' in sanitized.items[0]).toBe(false);
    expect(sanitized.items[1]).toBeNull();
  });

  it('findDuplicatedSyntheticInbound 應正確對齊 10 碼前導 0 DataMatrix (0021893065) 與標準券號 (021893-065)，並移除重複 po-rec-*', () => {
    const pos: PurchaseOrder[] = [
      {
        id: 'po-batch-1',
        poNumber: 'PO-BATCH-C1-001',
        supplierName: '台灣彩券',
        orderDate: '2026-12-02',
        expectedDate: '2026-12-02',
        receivedAt: '2026-12-02T01:00:00.000Z',
        status: 'completed',
        totalBooks: 2,
        totalCostAmount: 36000,
        totalFaceValue: 40000,
        targetStore: 'BRANCH_A',
        items: [
          {
            productId: 'scratch-200-6875',
            gameNo: '5172',
            name: '(200元)猜拳高手',
            denomination: 200,
            barcode: '5172',
            orderBooks: 2,
            receivedBooks: 2,
            bookPrice: 20000,
            unitCost: 18000,
            ticketsPerBook: 100,
            totalValue: 40000,
            scannedBookSerials: ['021891', '021892']
          }
        ]
      },
      {
        id: 'po-rec-PO-BATCH-C1-001',
        poNumber: 'PO-BATCH-C1-001',
        supplierName: '復原單',
        orderDate: '2026-12-02',
        expectedDate: '2026-12-02',
        receivedAt: '2026-12-02T01:00:00.000Z',
        status: 'completed',
        totalBooks: 2,
        totalCostAmount: 36000,
        totalFaceValue: 40000,
        targetStore: 'BRANCH_A',
        items: [
          {
            productId: 'scratch-200-6875',
            gameNo: '5172',
            name: '(200元)猜拳高手',
            denomination: 200,
            barcode: '5172',
            orderBooks: 2,
            receivedBooks: 2,
            bookPrice: 20000,
            unitCost: 18000,
            ticketsPerBook: 100,
            totalValue: 40000,
            scannedBookSerials: ['021891', '021892']
          }
        ]
      },
      {
        id: 'po-rec-book-BRANCH_A-scratch-200-6875-021891',
        poNumber: 'PO-REC-C1-021891',
        supplierName: '本號復原',
        orderDate: '2026-12-02',
        expectedDate: '2026-12-02',
        receivedAt: '2026-12-02T01:00:00.000Z',
        status: 'completed',
        totalBooks: 1,
        totalCostAmount: 18000,
        totalFaceValue: 20000,
        targetStore: 'BRANCH_A',
        items: [
          {
            productId: 'scratch-200-6875',
            gameNo: '5172',
            name: '(200元)猜拳高手',
            denomination: 200,
            barcode: '021891-001',
            orderBooks: 1,
            receivedBooks: 1,
            bookPrice: 20000,
            unitCost: 18000,
            ticketsPerBook: 100,
            totalValue: 20000,
            scannedBookSerials: ['021891']
          }
        ]
      }
    ];

    const txs: InventoryTransaction[] = [
      {
        id: 'tx-loose-orig-1',
        timestamp: '2026-12-02T02:00:00.000Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-20261202-847',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '021893-065',
        bookSerial: '021893',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '朝富店銷售'
      },
      {
        id: 'tx-rec-LOOSE-C1-20261202-847-0',
        timestamp: '2026-12-02T02:00:00.000Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-20261202-847',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '0021893065',
        bookSerial: '002189',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '系統自動復原'
      }
    ];

    const dup = findDuplicatedSyntheticInbound(pos, txs);
    expect(dup.poIds.has('po-rec-PO-BATCH-C1-001')).toBe(true);
    expect(dup.poIds.has('po-rec-book-BRANCH_A-scratch-200-6875-021891')).toBe(true);
    expect(dup.poIds.has('po-batch-1')).toBe(false);
    expect(dup.txIds.has('tx-rec-LOOSE-C1-20261202-847-0')).toBe(true);
    expect(dup.txIds.has('tx-loose-orig-1')).toBe(false);
  });

  it('findDuplicatedSyntheticInbound 應攔截不同單號但同門市同實體券號之重複合成散裝入庫 (LOOSE-C1-20261202-658 / 005517-093)，維持朝富店 635 張 / NT$ 485,800', () => {
    expect(KNOWN_DUPLICATE_INBOUND_DOC_NOS.has('LOOSE-C1-20261202-658')).toBe(true);
    expect(KNOWN_DUPLICATE_INBOUND_TX_IDS.has('tx-rec-LOOSE-C1-20261202-658-005517093')).toBe(true);

    const txs: InventoryTransaction[] = [
      {
        id: 'tx-orig-005517-093',
        timestamp: '2026-12-02T01:25:11.144Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-20261202-872',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6874',
        gameNo: '5171',
        productName: '(200元)獎金射手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '005517-093',
        bookSerial: '005517',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '朝富店銷售'
      },
      {
        id: 'tx-rec-LOOSE-C1-20261202-658-005517093',
        timestamp: '2026-12-02T11:09:39.432Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-20261202-658',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6874',
        gameNo: '5171',
        productName: '(200元)獎金射手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '005517-093',
        bookSerial: '005517',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '系統稽核自動復原'
      },
      {
        id: 'tx-rec-LOOSE-C1-20261202-999-005517093',
        timestamp: '2026-12-02T11:10:00.000Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-20261202-999',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6874',
        gameNo: '5171',
        productName: '(200元)獎金射手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '0005517093',
        bookSerial: '005517',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 0,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '系統稽核自動復原'
      }
    ];

    const dup = findDuplicatedSyntheticInbound([], txs);
    expect(dup.txIds.has('tx-orig-005517-093')).toBe(false);
    expect(dup.txIds.has('tx-rec-LOOSE-C1-20261202-658-005517093')).toBe(true);
    expect(dup.txIds.has('tx-rec-LOOSE-C1-20261202-999-005517093')).toBe(true);
  });

  it('calculateDailyShiftPreview 預設期初零用金與無現金銷貨時之應有錢櫃現金應為 0', async () => {
    const preview = await api.calculateDailyShiftPreview('BRANCH_A', '2099-01-01');
    expect(preview.openingCash).toBe(0);
    expect(preview.cashSalesTotal).toBe(0);
    expect(preview.expectedDrawerCash).toBe(0);
  });

  it('reconcileChaofuGapSaleList 應維持朝富店 NT$ 8,300 (+NT$ 830)，並在真實離線單補送到齊時自動沖銷防重複計算', () => {
    const baseRealSale: ScratchSale = {
      id: 'sale-1796199272209-10-zw6avl',
      saleNo: 'SAL-C1-272209-010',
      storeId: 'BRANCH_A',
      saleDate: '2026-12-02 08:14:32',
      totalAmount: 200,
      totalCommissionProfit: 20,
      paymentMethod: 'cash',
      cashier: '朝富店銷售',
      status: 'completed',
      items: []
    };
    const gapSale: ScratchSale = {
      id: CHAOFU_GAP_RECON_SALE_ID,
      saleNo: 'SAL-C1-20261202-REC',
      storeId: 'BRANCH_A',
      saleDate: '2026-12-02 13:30:00',
      totalAmount: 8100,
      totalCommissionProfit: 810,
      paymentMethod: 'cash',
      cashier: '朝富店銷售',
      status: 'completed',
      items: []
    };

    // 尚未補送離線單時：維持 200 + 8100 = 8300 (+830)
    const initial = reconcileChaofuGapSaleList([gapSale, baseRealSale]);
    expect(initial.changed).toBe(false);

    // 若朝富店瀏覽器補送 3000 元基準前真實銷售單：差額單自動縮減為 5100，總計仍為 8300
    const partialSyncedSale: ScratchSale = {
      id: 'sale-local-1',
      saleNo: 'SAL-C1-LOCAL-01',
      storeId: 'BRANCH_A',
      saleDate: '2026-12-02 12:10:00',
      totalAmount: 3000,
      totalCommissionProfit: 300,
      paymentMethod: 'cash',
      cashier: '朝富店銷售',
      status: 'completed',
      items: []
    };
    const partial = reconcileChaofuGapSaleList([gapSale, partialSyncedSale, baseRealSale]);
    expect(partial.changed).toBe(true);
    const activePartial = partial.sales.filter(s => s.status !== 'voided');
    expect(activePartial.reduce((a, s) => a + s.totalAmount, 0)).toBe(8300);
    expect(activePartial.reduce((a, s) => a + s.totalCommissionProfit, 0)).toBe(830);

    // 若全數 8100 元基準前真實銷售單補送到齊：過渡差額單自動作廢，且後續新成交單正常累加
    const restSyncedSale: ScratchSale = {
      ...partialSyncedSale,
      id: 'sale-local-2',
      saleDate: '2026-12-02 13:05:00',
      totalAmount: 5100,
      totalCommissionProfit: 510
    };
    const newFutureSale: ScratchSale = {
      ...partialSyncedSale,
      id: 'sale-future-1',
      saleDate: '2026-12-03 10:00:00',
      totalAmount: 500,
      totalCommissionProfit: 50
    };
    const full = reconcileChaofuGapSaleList([gapSale, partialSyncedSale, restSyncedSale, baseRealSale, newFutureSale]);
    expect(full.changed).toBe(true);
    expect(full.sales.find(s => s.id === CHAOFU_GAP_RECON_SALE_ID)?.status).toBe('voided');
    const activeFull = full.sales.filter(s => s.status !== 'voided');
    expect(activeFull.reduce((a, s) => a + s.totalAmount, 0)).toBe(8800);
  });

  it('resetFirestoreQuotaCircuit 與 resetMirrorWriteFailure 應清除殘留錯誤狀態', () => {
    resetMirrorWriteFailure();
    resetFirestoreQuotaCircuit();
    expect(getSyncStatus().firestoreQuotaCircuitOpen).toBe(false);
  });
});
