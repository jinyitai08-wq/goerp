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

import { api, findDuplicatedSyntheticInbound, STORAGE_KEYS } from '../services/api';
import { setSessionUserId } from '../services/auth';
import { INITIAL_USER_ACCOUNTS } from '../utils/scratchData';
import type { InventoryTransaction, PurchaseOrder, ScratchProduct } from '../types';

const make5170Product = (overrides: Partial<ScratchProduct> = {}): ScratchProduct => ({
  id: 'scratch-100-5170-4772-iew',
  gameNo: '5170',
  name: '金骰子',
  denomination: 100,
  ticketsPerBook: 100,
  bookPrice: 10000,
  commissionRate: 0.1,
  costPerBook: 9000,
  barcode: '517001-001',
  barcodePrefix: '517001',
  qrFormat: 'GAME=5170;PACK=517001;TICKET=001;DENOM=100;TICKETS=100;',
  winRate: 35,
  topPrize: '頭獎30萬',
  topPrizeCount: 5,
  status: 'active',
  publishDate: '2026-12-12',
  redemptionEndDate: '2028-06-04',
  stockHQ: { books: 0, looseTickets: 0 },
  stockBranchA: { books: 6, looseTickets: 59 },
  stockBranchB: { books: 0, looseTickets: 5 },
  stockBranchC: { books: 0, looseTickets: 0 },
  inTransitBranchA: 0,
  inTransitBranchB: 0,
  inTransitBranchC: 0,
  safetyStockBooks: 5,
  primaryBin: 'HQ-A01',
  updatedAt: '2026-12-14T16:00:00+08:00',
  ...overrides
});

describe('Chaofu 5170 Accounting Integrity & Cross-Store Delete Protection', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(INITIAL_USER_ACCOUNTS));
  });

  it('blocks branch accounts (e.g. ma-w / BRANCH_B) from deleting shared global product masters', async () => {
    const branchBUser = INITIAL_USER_ACCOUNTS.find(a => a.storeId === 'BRANCH_B')!;
    expect(branchBUser).toBeDefined();
    setSessionUserId(branchBUser.id);

    const prod5170 = make5170Product();
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5170]));

    await expect(api.deleteProduct(prod5170.id, branchBUser.role)).rejects.toThrow(
      /權限阻擋|RBAC|分店帳號禁止刪除/
    );

    const remaining: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS) || '[]');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].stockBranchA).toEqual({ books: 6, looseTickets: 59 });
  });

  it('blocks HQ admin from deleting an active product that still has non-zero stock in Chaofu (BRANCH_A), and allows deletion once zeroed', async () => {
    const adminUser = INITIAL_USER_ACCOUNTS.find(a => a.role === 'admin')!;
    expect(adminUser).toBeDefined();
    setSessionUserId(adminUser.id);

    const prod5170 = make5170Product();
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5170]));

    await expect(api.deleteProduct(prod5170.id, adminUser.role)).rejects.toThrow(
      /在庫安全攔截|仍有門市庫存|朝富店/
    );

    // Zero out all store stocks -> HQ admin can now safely delete
    const zeroedProd = make5170Product({
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([zeroedProd]));

    await expect(api.deleteProduct(zeroedProd.id, adminUser.role)).resolves.toBe(true);
    const remaining: ScratchProduct[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRODUCTS) || '[]');
    expect(remaining).toHaveLength(0);
  });

  it('purges phantom PO-REC & tx-rec-book records when real LOOSE inbound exists under the same gameNo & bookSerial (even across old/new productId)', () => {
    const realLooseTx: InventoryTransaction = {
      id: 'tx-loose-5170-040175-001',
      timestamp: '2026-12-11T07:34:43.955+08:00',
      type: 'PURCHASE_IN',
      docNo: 'LOOSE-C1-20261210-740095',
      storeId: 'BRANCH_A',
      storeName: '朝富店',
      productId: 'scratch-200-888', // Legacy deleted productId
      gameNo: '5170',
      productName: '金骰子',
      denomination: 100,
      barcode: '040175-001',
      bookSerial: '040175',
      qtyChangeBooks: 0,
      qtyChangeTickets: 1,
      balanceBooksAfter: 0,
      balanceTicketsAfter: 1,
      unitCost: 90,
      unitPrice: 100,
      totalAmount: 90,
      operator: '朝富店銷售 (ma-c1)'
    };

    const phantomTx: InventoryTransaction = {
      id: 'tx-rec-book-BRANCH_A-scratch-100-5170-4772-iew-040175',
      timestamp: '2026-12-12T10:33:48.478Z',
      type: 'PURCHASE_IN',
      docNo: 'PO-REC-C1-040175',
      storeId: 'BRANCH_A',
      storeName: '朝富店',
      productId: 'scratch-100-5170-4772-iew', // Recreated productId
      gameNo: '5170',
      productName: '金骰子',
      denomination: 100,
      barcode: '040175-001',
      bookSerial: '040175',
      qtyChangeBooks: 0,
      qtyChangeTickets: 98,
      balanceBooksAfter: 0,
      balanceTicketsAfter: 98,
      unitCost: 9000,
      unitPrice: 10000,
      totalAmount: 9000,
      operator: '系統自動還原'
    };

    const phantomPo: PurchaseOrder = {
      id: 'po-rec-book-BRANCH_A-scratch-100-5170-4772-iew-040175',
      poNumber: 'PO-REC-C1-040175',
      supplierName: '台灣彩券股份有限公司 (朝富店進貨本號復原)',
      orderDate: '2026-12-12',
      expectedDate: '2026-12-12',
      receivedAt: '2026-12-12T10:33:48.478Z',
      status: 'completed',
      totalBooks: 1,
      totalCostAmount: 9000,
      totalFaceValue: 10000,
      targetStore: 'BRANCH_A',
      storeName: '朝富店',
      operatorName: '系統本號追蹤',
      items: [
        {
          productId: 'scratch-100-5170-4772-iew',
          gameNo: '5170',
          name: '金骰子',
          denomination: 100,
          barcode: '040175-001',
          orderBooks: 1,
          receivedBooks: 1,
          bookPrice: 10000,
          unitCost: 9000,
          ticketsPerBook: 100,
          totalValue: 10000,
          scannedBookSerials: ['040175']
        }
      ]
    };

    const dup = findDuplicatedSyntheticInbound([phantomPo], [realLooseTx, phantomTx]);
    expect(dup.poIds.has(phantomPo.id)).toBe(true);
    expect(dup.txIds.has(phantomTx.id)).toBe(true);
    expect(dup.txIds.has(realLooseTx.id)).toBe(false);
  });

  it('does not fabricate phantom PO-REC during getProducts() when activeBookInventory has loose-inbound books', async () => {
    const adminUser = INITIAL_USER_ACCOUNTS.find(a => a.role === 'admin')!;
    setSessionUserId(adminUser.id);

    localStorage.setItem(
      STORAGE_KEYS.AUDIT_LOGS,
      JSON.stringify([
        {
          id: 'audit-clear-all',
          timestamp: '2026-12-11T04:18:00+08:00',
          userId: 'admin',
          userName: 'admin',
          storeId: 'HQ',
          module: 'SYSTEM',
          actionType: 'DELETE',
          actionTypeText: '清空歸零所有資料',
          summary: '清空歸零所有資料',
          status: 'SUCCESS'
        }
      ])
    );

    const prod5170 = make5170Product({
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '040175',
            startTicket: '040175-001',
            endTicket: '040175-100',
            ticketCount: 100,
            remainingTickets: 45,
            ticketBarcodes: [],
            numberingBase: 1,
            shiftCheckpointTicketNo: 1,
            status: 'OPENED_AT_COUNTER',
            scannedAt: '2026-12-11T07:34:43.955+08:00',
            scannedBy: '朝富店銷售 (ma-c1)'
          }
        ]
      }
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5170]));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(
      STORAGE_KEYS.INVENTORY_TX,
      JSON.stringify([
        {
          id: 'tx-loose-legacy-5170-040175',
          timestamp: '2026-12-11T07:34:43.955+08:00',
          type: 'PURCHASE_IN',
          docNo: 'LOOSE-C1-20261210-740095',
          storeId: 'BRANCH_A',
          storeName: '朝富店',
          productId: 'scratch-200-888',
          gameNo: '5170',
          productName: '金骰子',
          denomination: 100,
          barcode: '040175-001',
          bookSerial: '040175',
          qtyChangeBooks: 0,
          qtyChangeTickets: 66,
          balanceBooksAfter: 0,
          balanceTicketsAfter: 66,
          unitCost: 90,
          unitPrice: 100,
          totalAmount: 5940,
          operator: '朝富店銷售 (ma-c1)'
        }
      ])
    );

    await api.getProducts();
    const posAfter: PurchaseOrder[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PURCHASE_ORDERS) || '[]');
    expect(posAfter.some(po => po.poNumber === 'PO-REC-C1-040175')).toBe(false);
  });

  it('blocks cross-branch duplicate loose inbound when a book or ticket is already active in another branch, and blocks same-store unsold ticket re-scan', async () => {
    const branchAUser = INITIAL_USER_ACCOUNTS.find(a => a.storeId === 'BRANCH_A')!;
    const branchBUser = INITIAL_USER_ACCOUNTS.find(a => a.storeId === 'BRANCH_B')!;

    const prod5170 = make5170Product({
      stockBranchA: { books: 1, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '040174',
            startTicket: '040174-001',
            endTicket: '040174-100',
            ticketCount: 100,
            remainingTickets: 100,
            ticketBarcodes: [],
            numberingBase: 1,
            shiftCheckpointTicketNo: 1,
            status: 'SEALED',
            scannedAt: '2026-12-11T09:16:13+08:00',
            scannedBy: 'ma-c1'
          }
        ]
      }
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5170]));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));

    // Branch B tries to loose-inbound a ticket from Branch A's active book 040174 -> blocked
    setSessionUserId(branchBUser.id);
    const crossBookRes = await api.inboundLooseTickets({
      storeId: 'BRANCH_B',
      tickets: [{ ticketBarcode: '040174-005', productId: prod5170.id, qty: 1 }]
    });
    expect(crossBookRes.ok).toBe(false);
    expect(crossBookRes.message).toMatch(/跨店本號重複阻擋|朝富店/);

    // Branch A receives loose ticket 040175-050 once -> succeeds
    setSessionUserId(branchAUser.id);
    const firstLooseRes = await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      tickets: [{ ticketBarcode: '040175-050', productId: prod5170.id, qty: 1 }]
    });
    expect(firstLooseRes.ok).toBe(true);

    // Branch A scans the exact same unsold ticket 040175-050 again -> blocked
    const dupSameStoreRes = await api.inboundLooseTickets({
      storeId: 'BRANCH_A',
      tickets: [{ ticketBarcode: '040175-050', productId: prod5170.id, qty: 1 }]
    });
    expect(dupSameStoreRes.ok).toBe(false);
    expect(dupSameStoreRes.message).toMatch(/同票號重複入庫阻擋/);
  });

  it('removes ghost activeBookInventory entry on loose revert so recoverMissingInboundRecords never fabricates phantom PO-REC orders', async () => {
    const branchBUser = INITIAL_USER_ACCOUNTS.find(a => a.storeId === 'BRANCH_B')!;
    setSessionUserId(branchBUser.id);

    localStorage.setItem(
      STORAGE_KEYS.AUDIT_LOGS,
      JSON.stringify([
        {
          id: 'audit-clear-all-b',
          timestamp: '2026-12-11T04:18:00+08:00',
          userId: 'admin',
          userName: 'admin',
          storeId: 'HQ',
          module: 'SYSTEM',
          actionType: 'DELETE',
          actionTypeText: '清空歸零所有資料',
          summary: '清空歸零所有資料',
          status: 'SUCCESS'
        }
      ])
    );

    const prod5175 = make5170Product({
      id: 'scratch-100-5175-1102-k8q',
      gameNo: '5175',
      name: '錢包滿滿',
      stockBranchA: { books: 10, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      activeBookInventory: {}
    });
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([prod5175]));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));

    // 1. Branch B scans 1 loose ticket 040961-072
    const inRes = await api.inboundLooseTickets({
      storeId: 'BRANCH_B',
      tickets: [{ ticketBarcode: '040961-072', productId: prod5175.id, qty: 1 }]
    });
    expect(inRes.ok).toBe(true);
    expect(inRes.transactionIds?.length).toBe(1);

    // 2. Branch B reverts that loose ticket
    const revRes = await api.revertLooseInboundTransaction({
      txId: inRes.transactionIds![0]
    });
    expect(revRes.ok).toBe(true);

    // 3. Reload products (triggers recoverMissingInboundRecords + reconcileProductsWithInboundLedger)
    const prodsAfter = await api.getProducts();
    const p5175After = prodsAfter.find(p => p.id === prod5175.id)!;
    expect(p5175After.stockBranchB).toEqual({ books: 0, looseTickets: 0 });
    expect(p5175After.stockBranchA).toEqual({ books: 10, looseTickets: 0 });
    expect((p5175After.activeBookInventory?.BRANCH_B || []).some(b => b.bookSerial === '040961')).toBe(false);

    const posAfter: PurchaseOrder[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.PURCHASE_ORDERS) || '[]');
    expect(posAfter.some(po => po.poNumber === 'PO-REC-WR-040961')).toBe(false);
  });
});
