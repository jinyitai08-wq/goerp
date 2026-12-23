import {
  InventoryTransaction,
  PurchaseOrder,
  ScratchProduct,
  ScratchSale,
  SoldTicketRecord,
  StoreTransfer
} from '../types';
import { buildProductBarcodeCache, type ProductBarcodeIndex } from '../utils/barcodeIndex';

export type ScanIndexReadiness = 'ready' | 'rebuilding' | 'uninitialized' | 'corrupted';
export const INCREMENTAL_LEDGER_TOKEN_PREFIX = '__idb_incremental_ledger_v1__:';

export interface SoldStatusIndexSnapshot {
  version: number;
  soldRaw: string | null;
  salesRaw: string | null;
  txsRaw: string | null;
  soldTickets: SoldTicketRecord[];
  soldTicketsByKey: Map<string, SoldTicketRecord>;
  sales: ScratchSale[];
  salesById: Map<string, ScratchSale>;
  inventoryTxList: InventoryTransaction[];
  inventoryTxIds: Set<string>;
  soldBySerial: Map<string, SoldTicketRecord[]>;
  soldByRawBarcode: Map<string, SoldTicketRecord[]>;
  soldByBookSerial: Map<string, SoldTicketRecord[]>;
  activeSaleByTicket: Map<string, ScratchSale>;
  ticketSaleHistory: Map<string, ScratchSale[]>;
  activeSaleByWholeBook: Map<string, { sale: ScratchSale; itemBarcode?: string }>;
  wholeBookSaleHistory: Map<string, Array<{ sale: ScratchSale; itemBarcode?: string }>>;
}

export interface BarcodeProductIndexSnapshot {
  version: number;
  prodsRaw: string | null;
  posRaw: string | null;
  trsRaw: string | null;
  products: ScratchProduct[];
  purchaseOrders: PurchaseOrder[];
  transfers: StoreTransfer[];
  index: ProductBarcodeIndex;
}

export interface ScanIndexDiagnostics {
  readiness: ScanIndexReadiness;
  notReadyReason: string | null;
  soldIndexVersion: number;
  productIndexVersion: number;
  fullSoldRebuildCount: number;
  incrementalSoldUpdateCount: number;
  fullProductRebuildCount: number;
  incrementalProductUpdateCount: number;
  indexedTicketCount: number;
  indexedWholeBookCount: number;
  cachedSalesCount: number;
}

let activeSoldSnapshot: SoldStatusIndexSnapshot | null = null;
let activeProductSnapshot: BarcodeProductIndexSnapshot | null = null;
let readinessState: ScanIndexReadiness = 'ready';
let forcedNotReadyReason: string | null = null;

let soldVersionSeq = 0;
let productVersionSeq = 0;
let fullSoldRebuildCount = 0;
let incrementalSoldUpdateCount = 0;
let fullProductRebuildCount = 0;
let incrementalProductUpdateCount = 0;

function pushMapArray<K, V>(map: Map<K, V[]>, key: K | undefined, val: V): void {
  if (!key) return;
  const existing = map.get(key);
  if (existing) {
    existing.push(val);
  } else {
    map.set(key, [val]);
  }
}

function unshiftMapArray<K, V>(map: Map<K, V[]>, key: K | undefined, val: V): void {
  if (!key) return;
  const existing = map.get(key);
  if (existing) {
    existing.unshift(val);
  } else {
    map.set(key, [val]);
  }
}

function extractTicketSerialsFromSale(sale: ScratchSale): string[] {
  const serials: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    if (!raw) return;
    if (!seen.has(raw)) {
      seen.add(raw);
      serials.push(raw);
    }
  };
  if (Array.isArray(sale.ticketSerials)) {
    for (const ts of sale.ticketSerials) add(ts);
  }
  for (const sItem of sale.items || []) {
    if (!sItem) continue;
    add(sItem.ticketSerial);
    if (Array.isArray(sItem.ticketSerials)) {
      for (const ts of sItem.ticketSerials) add(ts);
    }
  }
  return serials;
}

function extractWholeBooksFromSale(sale: ScratchSale): Array<{ bookSerial: string; itemBarcode?: string }> {
  const out: Array<{ bookSerial: string; itemBarcode?: string }> = [];
  const seen = new Set<string>();
  for (const sItem of sale.items || []) {
    if (!sItem) continue;
    if (sItem.saleType === 'whole_book' && sItem.bookSerial && !seen.has(sItem.bookSerial)) {
      seen.add(sItem.bookSerial);
      out.push({ bookSerial: sItem.bookSerial, itemBarcode: sItem.barcode });
    }
  }
  return out;
}

export function buildSoldStatusSnapshotFromArrays(params: {
  soldRaw: string | null;
  salesRaw: string | null;
  txsRaw: string | null;
  soldTickets: SoldTicketRecord[];
  sales: ScratchSale[];
  inventoryTxList: InventoryTransaction[];
  version?: number;
}): SoldStatusIndexSnapshot {
  const soldBySerial = new Map<string, SoldTicketRecord[]>();
  const soldByRawBarcode = new Map<string, SoldTicketRecord[]>();
  const soldByBookSerial = new Map<string, SoldTicketRecord[]>();
  const soldTicketsByKey = new Map<string, SoldTicketRecord>();

  for (const st of params.soldTickets) {
    if (!st) continue;
    if (st.serial) {
      soldTicketsByKey.set(`${st.saleId || st.saleNo}::${st.serial}`, st);
    }
    if (st.status !== 'SOLD' && st.status !== 'DAMAGED_LOCKED') continue;
    pushMapArray(soldBySerial, st.serial, st);
    pushMapArray(soldByRawBarcode, st.rawBarcode, st);
    pushMapArray(soldByBookSerial, st.bookSerial, st);
  }

  const inventoryTxIds = new Set<string>();
  for (const tx of params.inventoryTxList) {
    if (tx && tx.id) inventoryTxIds.add(tx.id);
  }

  const salesById = new Map<string, ScratchSale>();
  const activeSaleByTicket = new Map<string, ScratchSale>();
  const ticketSaleHistory = new Map<string, ScratchSale[]>();
  const activeSaleByWholeBook = new Map<string, { sale: ScratchSale; itemBarcode?: string }>();
  const wholeBookSaleHistory = new Map<string, Array<{ sale: ScratchSale; itemBarcode?: string }>>();

  for (const sale of params.sales) {
    if (!sale || !sale.id) continue;
    salesById.set(sale.id, sale);
    if (sale.status === 'voided') continue;

    for (const ts of extractTicketSerialsFromSale(sale)) {
      if (!activeSaleByTicket.has(ts)) {
        activeSaleByTicket.set(ts, sale);
      }
      pushMapArray(ticketSaleHistory, ts, sale);
    }

    for (const wb of extractWholeBooksFromSale(sale)) {
      const entry = { sale, itemBarcode: wb.itemBarcode };
      if (!activeSaleByWholeBook.has(wb.bookSerial)) {
        activeSaleByWholeBook.set(wb.bookSerial, entry);
      }
      pushMapArray(wholeBookSaleHistory, wb.bookSerial, entry);
    }
  }

  soldVersionSeq = params.version ?? soldVersionSeq + 1;
  return {
    version: soldVersionSeq,
    soldRaw: params.soldRaw,
    salesRaw: params.salesRaw,
    txsRaw: params.txsRaw,
    soldTickets: params.soldTickets,
    soldTicketsByKey,
    sales: params.sales,
    salesById,
    inventoryTxList: params.inventoryTxList,
    inventoryTxIds,
    soldBySerial,
    soldByRawBarcode,
    soldByBookSerial,
    activeSaleByTicket,
    ticketSaleHistory,
    activeSaleByWholeBook,
    wholeBookSaleHistory
  };
}

export function getOrBuildSoldStatusSnapshot(params: {
  soldRaw: string | null;
  salesRaw: string | null;
  txsRaw: string | null;
  loadArrays: (preParsed?: {
    soldTickets?: SoldTicketRecord[];
    sales?: ScratchSale[];
    inventoryTxList?: InventoryTransaction[];
  }) => {
    soldTickets: SoldTicketRecord[];
    sales: ScratchSale[];
    inventoryTxList: InventoryTransaction[];
  };
}): SoldStatusIndexSnapshot {
  if (
    activeSoldSnapshot &&
    activeSoldSnapshot.soldRaw === params.soldRaw &&
    activeSoldSnapshot.salesRaw === params.salesRaw &&
    activeSoldSnapshot.txsRaw === params.txsRaw
  ) {
    return activeSoldSnapshot;
  }

  try {
    const parseRawOnce = <T>(rawCandidate: string | null): T[] | undefined => {
      if (typeof rawCandidate !== 'string') return undefined;
      if (rawCandidate.startsWith(INCREMENTAL_LEDGER_TOKEN_PREFIX)) return undefined;
      if (rawCandidate.trim().length === 0) return [];
      const parsed = JSON.parse(rawCandidate);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    };

    const preParsed = {
      soldTickets: parseRawOnce<SoldTicketRecord>(params.soldRaw),
      sales: parseRawOnce<ScratchSale>(params.salesRaw),
      inventoryTxList: parseRawOnce<InventoryTransaction>(params.txsRaw)
    };
    const { soldTickets, sales, inventoryTxList } = params.loadArrays(preParsed);
    fullSoldRebuildCount += 1;
    activeSoldSnapshot = buildSoldStatusSnapshotFromArrays({
      soldRaw: params.soldRaw,
      salesRaw: params.salesRaw,
      txsRaw: params.txsRaw,
      soldTickets,
      sales,
      inventoryTxList
    });
    if (forcedNotReadyReason === null) {
      readinessState = 'ready';
    }
    return activeSoldSnapshot;
  } catch (err: any) {
    readinessState = 'corrupted';
    forcedNotReadyReason = err instanceof Error ? err.message : 'SOLD_INDEX_REBUILD_FAILED';
    throw err;
  }
}

export function getOrBuildProductBarcodeSnapshot(params: {
  prodsRaw: string | null;
  posRaw: string | null;
  trsRaw: string | null;
  loadArrays: () => {
    products: ScratchProduct[];
    purchaseOrders: PurchaseOrder[];
    transfers: StoreTransfer[];
    finalProdsRaw: string | null;
  };
}): BarcodeProductIndexSnapshot {
  if (
    activeProductSnapshot &&
    activeProductSnapshot.prodsRaw === params.prodsRaw &&
    activeProductSnapshot.posRaw === params.posRaw &&
    activeProductSnapshot.trsRaw === params.trsRaw
  ) {
    return activeProductSnapshot;
  }

  // 若僅 PRODUCTS 變動而進貨單/調撥單字串完全未變，直接複用已解析的 purchaseOrders / transfers 免重複 JSON.parse
  if (
    activeProductSnapshot &&
    activeProductSnapshot.posRaw === params.posRaw &&
    activeProductSnapshot.trsRaw === params.trsRaw &&
    typeof params.prodsRaw === 'string'
  ) {
    try {
      const parsedProds = JSON.parse(params.prodsRaw);
      if (Array.isArray(parsedProds)) {
        productVersionSeq += 1;
        incrementalProductUpdateCount += 1;
        activeProductSnapshot = {
          version: productVersionSeq,
          prodsRaw: params.prodsRaw,
          posRaw: params.posRaw,
          trsRaw: params.trsRaw,
          products: parsedProds,
          purchaseOrders: activeProductSnapshot.purchaseOrders,
          transfers: activeProductSnapshot.transfers,
          index: buildProductBarcodeCache(
            parsedProds,
            activeProductSnapshot.purchaseOrders,
            activeProductSnapshot.transfers
          )
        };
        return activeProductSnapshot;
      }
    } catch {}
  }

  const loaded = params.loadArrays();
  fullProductRebuildCount += 1;
  productVersionSeq += 1;
  activeProductSnapshot = {
    version: productVersionSeq,
    prodsRaw: loaded.finalProdsRaw,
    posRaw: params.posRaw,
    trsRaw: params.trsRaw,
    products: loaded.products,
    purchaseOrders: loaded.purchaseOrders,
    transfers: loaded.transfers,
    index: buildProductBarcodeCache(loaded.products, loaded.purchaseOrders, loaded.transfers)
  };
  return activeProductSnapshot;
}

/**
 * 銷售成交後按版本 O(k) 增量更新票號與本號索引（免重新解析 1萬~3萬筆 SALES JSON）
 */
export function applyIncrementalSaleToScanIndex(params: {
  sale: ScratchSale;
  newSoldRecords: SoldTicketRecord[];
  createdTxs: InventoryTransaction[];
  updatedProducts?: ScratchProduct[];
  prevSalesRaw?: string | null;
  prevSoldRaw?: string | null;
  prevTxsRaw?: string | null;
  prevProdsRaw?: string | null;
  salesRaw: string | null;
  soldRaw: string | null;
  txsRaw: string | null;
  prodsRaw?: string | null;
}): { applied: boolean; version: number } {
  if (params.updatedProducts && activeProductSnapshot && params.prodsRaw !== undefined) {
    if (params.prevProdsRaw !== undefined && activeProductSnapshot.prodsRaw !== params.prevProdsRaw) {
      activeProductSnapshot = null;
    } else {
      productVersionSeq += 1;
      incrementalProductUpdateCount += 1;
      activeProductSnapshot = {
        ...activeProductSnapshot,
        version: productVersionSeq,
        prodsRaw: params.prodsRaw,
        products: params.updatedProducts,
        index: buildProductBarcodeCache(
          params.updatedProducts,
          activeProductSnapshot.purchaseOrders,
          activeProductSnapshot.transfers
        )
      };
    }
  }

  if (
    !activeSoldSnapshot ||
    activeSoldSnapshot.salesRaw === null ||
    (params.prevSalesRaw !== undefined && activeSoldSnapshot.salesRaw !== params.prevSalesRaw) ||
    (params.prevSoldRaw !== undefined && activeSoldSnapshot.soldRaw !== params.prevSoldRaw) ||
    (params.prevTxsRaw !== undefined && activeSoldSnapshot.txsRaw !== params.prevTxsRaw)
  ) {
    activeSoldSnapshot = null;
    return { applied: false, version: soldVersionSeq };
  }

  const snap = activeSoldSnapshot;
  const sale = params.sale;

  if (!snap.salesById.has(sale.id)) {
    const headScanLimit = Math.min(snap.sales.length, 8);
    let headIdx = -1;
    for (let h = 0; h < headScanLimit; h++) {
      if (snap.sales[h]?.id === sale.id) {
        headIdx = h;
        break;
      }
    }
    if (headIdx >= 0) {
      snap.sales[headIdx] = sale;
    } else {
      snap.sales.unshift(sale);
    }
  } else {
    const idx = snap.sales.findIndex(s => s && s.id === sale.id);
    if (idx >= 0) snap.sales[idx] = sale;
  }
  snap.salesById.set(sale.id, sale);

  if (sale.status !== 'voided') {
    for (const ts of extractTicketSerialsFromSale(sale)) {
      snap.activeSaleByTicket.set(ts, sale);
      unshiftMapArray(snap.ticketSaleHistory, ts, sale);
    }
    for (const wb of extractWholeBooksFromSale(sale)) {
      const wbEntry = { sale, itemBarcode: wb.itemBarcode };
      snap.activeSaleByWholeBook.set(wb.bookSerial, wbEntry);
      unshiftMapArray(snap.wholeBookSaleHistory, wb.bookSerial, wbEntry);
    }
  }

  if (params.newSoldRecords.length > 0) {
    const headLimit = params.newSoldRecords.length + 8;
    for (let i = params.newSoldRecords.length - 1; i >= 0; i--) {
      const rec = params.newSoldRecords[i];
      if (!rec || !rec.serial) continue;
      const k = `${rec.saleId || rec.saleNo}::${rec.serial}`;
      const alreadyIndexed = snap.soldTicketsByKey.has(k);
      if (!alreadyIndexed) {
        const bound = Math.min(snap.soldTickets.length, headLimit);
        let headMatch = -1;
        for (let h = 0; h < bound; h++) {
          const cur = snap.soldTickets[h];
          if (cur && `${cur.saleId || cur.saleNo}::${cur.serial}` === k) {
            headMatch = h;
            break;
          }
        }
        if (headMatch >= 0) {
          snap.soldTickets[headMatch] = rec;
        } else {
          snap.soldTickets.unshift(rec);
        }
        snap.soldTicketsByKey.set(k, rec);
        if (rec.status === 'SOLD' || rec.status === 'DAMAGED_LOCKED') {
          unshiftMapArray(snap.soldBySerial, rec.serial, rec);
          unshiftMapArray(snap.soldByRawBarcode, rec.rawBarcode, rec);
          unshiftMapArray(snap.soldByBookSerial, rec.bookSerial, rec);
        }
      }
    }
  }

  if (params.createdTxs.length > 0) {
    const txHeadLimit = params.createdTxs.length + 8;
    for (let i = params.createdTxs.length - 1; i >= 0; i--) {
      const tx = params.createdTxs[i];
      if (tx && tx.id && !snap.inventoryTxIds.has(tx.id)) {
        const bound = Math.min(snap.inventoryTxList.length, txHeadLimit);
        let inHead = false;
        for (let h = 0; h < bound; h++) {
          if (snap.inventoryTxList[h]?.id === tx.id) {
            inHead = true;
            break;
          }
        }
        if (!inHead) {
          snap.inventoryTxList.unshift(tx);
        }
        snap.inventoryTxIds.add(tx.id);
      }
    }
  }

  soldVersionSeq += 1;
  incrementalSoldUpdateCount += 1;
  snap.version = soldVersionSeq;
  snap.salesRaw = params.salesRaw;
  snap.soldRaw = params.soldRaw;
  snap.txsRaw = params.txsRaw;

  return { applied: true, version: soldVersionSeq };
}

/**
 * 銷售沖正/作廢後按版本 O(k) 增量解除票號與本號鎖定
 */
export function applyIncrementalVoidToScanIndex(params: {
  voidedSale: ScratchSale;
  voidTxs: InventoryTransaction[];
  updatedProducts?: ScratchProduct[];
  prevSalesRaw?: string | null;
  prevSoldRaw?: string | null;
  prevTxsRaw?: string | null;
  prevProdsRaw?: string | null;
  salesRaw: string | null;
  soldRaw: string | null;
  txsRaw: string | null;
  prodsRaw?: string | null;
}): { applied: boolean; version: number } {
  if (params.updatedProducts && activeProductSnapshot && params.prodsRaw !== undefined) {
    if (params.prevProdsRaw !== undefined && activeProductSnapshot.prodsRaw !== params.prevProdsRaw) {
      activeProductSnapshot = null;
    } else {
      productVersionSeq += 1;
      incrementalProductUpdateCount += 1;
      activeProductSnapshot = {
        ...activeProductSnapshot,
        version: productVersionSeq,
        prodsRaw: params.prodsRaw,
        products: params.updatedProducts,
        index: buildProductBarcodeCache(
          params.updatedProducts,
          activeProductSnapshot.purchaseOrders,
          activeProductSnapshot.transfers
        )
      };
    }
  }

  if (
    !activeSoldSnapshot ||
    activeSoldSnapshot.salesRaw === null ||
    (params.prevSalesRaw !== undefined && activeSoldSnapshot.salesRaw !== params.prevSalesRaw) ||
    (params.prevSoldRaw !== undefined && activeSoldSnapshot.soldRaw !== params.prevSoldRaw) ||
    (params.prevTxsRaw !== undefined && activeSoldSnapshot.txsRaw !== params.prevTxsRaw)
  ) {
    activeSoldSnapshot = null;
    return { applied: false, version: soldVersionSeq };
  }

  const snap = activeSoldSnapshot;
  const target = params.voidedSale;
  const existing = snap.salesById.get(target.id);
  if (existing) {
    Object.assign(existing, target, { status: 'voided' as const });
  } else {
    const voidedObj = { ...target, status: 'voided' as const };
    const headBound = Math.min(snap.sales.length, 8);
    let headIdx = -1;
    for (let h = 0; h < headBound; h++) {
      if (snap.sales[h]?.id === target.id) {
        headIdx = h;
        break;
      }
    }
    if (headIdx >= 0) {
      snap.sales[headIdx] = voidedObj;
      snap.salesById.set(target.id, snap.sales[headIdx]);
    } else {
      snap.sales.unshift(voidedObj);
      snap.salesById.set(target.id, snap.sales[0]);
    }
  }

  const affectedSerials = new Set<string>(extractTicketSerialsFromSale(target));
  const affectedRawCodes = new Set<string>();
  const affectedBooks = new Set<string>(extractWholeBooksFromSale(target).map(w => w.bookSerial));

  for (const st of snap.soldTickets) {
    const isTarget = st.saleId ? st.saleId === target.id : st.saleNo === target.saleNo;
    if (isTarget && st.status === 'SOLD') {
      st.status = 'VOIDED';
      if (st.serial) affectedSerials.add(st.serial);
      if (st.rawBarcode) affectedRawCodes.add(st.rawBarcode);
      if (st.bookSerial) affectedBooks.add(st.bookSerial);
    }
  }

  for (const serial of affectedSerials) {
    const arr = snap.soldBySerial.get(serial);
    if (arr) {
      const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
      if (next.length > 0) snap.soldBySerial.set(serial, next);
      else snap.soldBySerial.delete(serial);
    }
    const hist = (snap.ticketSaleHistory.get(serial) || []).filter(
      s => s.id !== target.id && s.saleNo !== target.saleNo && s.status !== 'voided'
    );
    if (hist.length > 0) {
      snap.ticketSaleHistory.set(serial, hist);
      snap.activeSaleByTicket.set(serial, hist[0]);
    } else {
      snap.ticketSaleHistory.delete(serial);
      if (snap.activeSaleByTicket.get(serial)?.id === target.id || snap.activeSaleByTicket.get(serial)?.saleNo === target.saleNo) {
        snap.activeSaleByTicket.delete(serial);
      }
    }
  }

  for (const raw of affectedRawCodes) {
    const arr = snap.soldByRawBarcode.get(raw);
    if (arr) {
      const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
      if (next.length > 0) snap.soldByRawBarcode.set(raw, next);
      else snap.soldByRawBarcode.delete(raw);
    }
  }

  for (const book of affectedBooks) {
    const arr = snap.soldByBookSerial.get(book);
    if (arr) {
      const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
      if (next.length > 0) snap.soldByBookSerial.set(book, next);
      else snap.soldByBookSerial.delete(book);
    }
    const wbHist = (snap.wholeBookSaleHistory.get(book) || []).filter(
      e => e.sale.id !== target.id && e.sale.saleNo !== target.saleNo && e.sale.status !== 'voided'
    );
    if (wbHist.length > 0) {
      snap.wholeBookSaleHistory.set(book, wbHist);
      snap.activeSaleByWholeBook.set(book, wbHist[0]);
    } else {
      snap.wholeBookSaleHistory.delete(book);
      const curWb = snap.activeSaleByWholeBook.get(book);
      if (curWb && (curWb.sale.id === target.id || curWb.sale.saleNo === target.saleNo)) {
        snap.activeSaleByWholeBook.delete(book);
      }
    }
  }

  if (params.voidTxs.length > 0) {
    for (let i = params.voidTxs.length - 1; i >= 0; i--) {
      const tx = params.voidTxs[i];
      if (tx && tx.id && !snap.inventoryTxIds.has(tx.id)) {
        snap.inventoryTxList.unshift(tx);
        snap.inventoryTxIds.add(tx.id);
      }
    }
  }

  soldVersionSeq += 1;
  incrementalSoldUpdateCount += 1;
  snap.version = soldVersionSeq;
  snap.salesRaw = params.salesRaw;
  snap.soldRaw = params.soldRaw;
  snap.txsRaw = params.txsRaw;

  return { applied: true, version: soldVersionSeq };
}

/**
 * 退貨 / 再進貨解鎖 / 異動流水新增時按版本 O(k) 增量修改索引
 */
export function applyIncrementalReturnOrRestockToScanIndex(params: {
  ticketSerials?: string[];
  bookSerials?: string[];
  docNo?: string;
  restockedAt?: string;
  newTxs?: InventoryTransaction[];
  updatedProducts?: ScratchProduct[];
  prevSoldRaw?: string | null;
  prevTxsRaw?: string | null;
  prevProdsRaw?: string | null;
  soldRaw?: string | null;
  txsRaw?: string | null;
  prodsRaw?: string | null;
}): { applied: boolean; version: number } {
  if (params.updatedProducts && activeProductSnapshot && params.prodsRaw !== undefined) {
    if (params.prevProdsRaw !== undefined && activeProductSnapshot.prodsRaw !== params.prevProdsRaw) {
      activeProductSnapshot = null;
    } else {
      productVersionSeq += 1;
      incrementalProductUpdateCount += 1;
      activeProductSnapshot = {
        ...activeProductSnapshot,
        version: productVersionSeq,
        prodsRaw: params.prodsRaw,
        products: params.updatedProducts,
        index: buildProductBarcodeCache(
          params.updatedProducts,
          activeProductSnapshot.purchaseOrders,
          activeProductSnapshot.transfers
        )
      };
    }
  }

  if (
    !activeSoldSnapshot ||
    (params.soldRaw !== undefined && activeSoldSnapshot.soldRaw === null) ||
    (params.txsRaw !== undefined && activeSoldSnapshot.txsRaw === null) ||
    (params.prevSoldRaw !== undefined && activeSoldSnapshot.soldRaw !== params.prevSoldRaw) ||
    (params.prevTxsRaw !== undefined && activeSoldSnapshot.txsRaw !== params.prevTxsRaw)
  ) {
    activeSoldSnapshot = null;
    return { applied: false, version: soldVersionSeq };
  }

  const snap = activeSoldSnapshot;
  const serialSet = new Set((params.ticketSerials || []).map(s => String(s || '').trim()).filter(Boolean));
  const bookSet = new Set((params.bookSerials || []).map(b => String(b || '').trim()).filter(Boolean));
  const affectedSerials = new Set<string>(serialSet);
  const affectedRaws = new Set<string>();
  const affectedBooks = new Set<string>(bookSet);

  if (serialSet.size > 0 || bookSet.size > 0) {
    const nowIso = params.restockedAt || new Date().toISOString();
    for (const st of snap.soldTickets) {
      if (st.status !== 'SOLD') continue;
      const matchTicket =
        serialSet.has(st.serial) ||
        serialSet.has(st.rawBarcode) ||
        Boolean(st.bookSerial && st.ticketNo && serialSet.has(`${st.bookSerial}-${st.ticketNo}`));
      const matchBook = Boolean(st.bookSerial && bookSet.has(st.bookSerial));
      if (matchTicket || matchBook) {
        st.status = 'RESTOCKED';
        st.restockedAt = nowIso;
        if (params.docNo) st.restockedDocNo = params.docNo;
        if (st.serial) affectedSerials.add(st.serial);
        if (st.rawBarcode) affectedRaws.add(st.rawBarcode);
        if (st.bookSerial) affectedBooks.add(st.bookSerial);
      }
    }

    for (const s of affectedSerials) {
      const arr = snap.soldBySerial.get(s);
      if (arr) {
        const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
        if (next.length > 0) snap.soldBySerial.set(s, next);
        else snap.soldBySerial.delete(s);
      }
    }
    for (const r of affectedRaws) {
      const arr = snap.soldByRawBarcode.get(r);
      if (arr) {
        const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
        if (next.length > 0) snap.soldByRawBarcode.set(r, next);
        else snap.soldByRawBarcode.delete(r);
      }
    }
    for (const b of affectedBooks) {
      const arr = snap.soldByBookSerial.get(b);
      if (arr) {
        const next = arr.filter(st => st.status === 'SOLD' || st.status === 'DAMAGED_LOCKED');
        if (next.length > 0) snap.soldByBookSerial.set(b, next);
        else snap.soldByBookSerial.delete(b);
      }
    }
  }

  if (params.newTxs && params.newTxs.length > 0) {
    for (let i = params.newTxs.length - 1; i >= 0; i--) {
      const tx = params.newTxs[i];
      if (tx && tx.id && !snap.inventoryTxIds.has(tx.id)) {
        snap.inventoryTxList.unshift(tx);
        snap.inventoryTxIds.add(tx.id);
      }
    }
  }

  soldVersionSeq += 1;
  incrementalSoldUpdateCount += 1;
  snap.version = soldVersionSeq;
  if (params.soldRaw !== undefined) snap.soldRaw = params.soldRaw;
  if (params.txsRaw !== undefined) snap.txsRaw = params.txsRaw;

  return { applied: true, version: soldVersionSeq };
}

/**
 * 跨分頁 / SSE 即時差異更新：
 * - 若有帶 expectedBaseVersion 且與本機索引版號不連續（版本缺漏），自動標記需整批重建
 * - 若版號連續或屬無斷層單筆 upsert，直接 O(k) 增量更新
 */
export function applyCrossTabDeltaToScanIndex(params: {
  expectedBaseVersion?: number;
  incomingVersion?: number;
  upsertedSales?: ScratchSale[];
  upsertedSoldTickets?: SoldTicketRecord[];
  upsertedTxs?: InventoryTransaction[];
  updatedProducts?: ScratchProduct[];
  salesRaw?: string | null;
  soldRaw?: string | null;
  txsRaw?: string | null;
  prodsRaw?: string | null;
}): { mode: 'incremental_applied' | 'version_gap_rebuild_scheduled' | 'cold_uninitialized'; version: number } {
  if (!activeSoldSnapshot) {
    return { mode: 'cold_uninitialized', version: soldVersionSeq };
  }

  if (
    typeof params.expectedBaseVersion === 'number' &&
    params.expectedBaseVersion !== activeSoldSnapshot.version
  ) {
    // 版本缺漏：清除舊快照，讓下一次查詢或背景重建程序完整重建後整批切換
    activeSoldSnapshot = null;
    return { mode: 'version_gap_rebuild_scheduled', version: soldVersionSeq };
  }

  const snap = activeSoldSnapshot;

  if (params.updatedProducts && activeProductSnapshot && params.prodsRaw !== undefined) {
    productVersionSeq += 1;
    incrementalProductUpdateCount += 1;
    activeProductSnapshot = {
      ...activeProductSnapshot,
      version: productVersionSeq,
      prodsRaw: params.prodsRaw,
      products: params.updatedProducts,
      index: buildProductBarcodeCache(
        params.updatedProducts,
        activeProductSnapshot.purchaseOrders,
        activeProductSnapshot.transfers
      )
    };
  }

  for (const sale of params.upsertedSales || []) {
    if (!sale || !sale.id) continue;
    if (sale.status === 'voided') {
      applyIncrementalVoidToScanIndex({
        voidedSale: sale,
        voidTxs: [],
        salesRaw: params.salesRaw ?? snap.salesRaw,
        soldRaw: params.soldRaw ?? snap.soldRaw,
        txsRaw: params.txsRaw ?? snap.txsRaw
      });
    } else {
      applyIncrementalSaleToScanIndex({
        sale,
        newSoldRecords: [],
        createdTxs: [],
        salesRaw: params.salesRaw ?? snap.salesRaw,
        soldRaw: params.soldRaw ?? snap.soldRaw,
        txsRaw: params.txsRaw ?? snap.txsRaw
      });
    }
  }

  if (params.upsertedSoldTickets && params.upsertedSoldTickets.length > 0) {
    const headLimit = params.upsertedSoldTickets.length + 8;
    for (const incoming of params.upsertedSoldTickets) {
      if (!incoming || !incoming.serial) continue;
      const key = `${incoming.saleId || incoming.saleNo}::${incoming.serial}`;
      const existing = snap.soldTicketsByKey.get(key);
      if (!existing) {
        const bound = Math.min(snap.soldTickets.length, headLimit);
        let headMatch = -1;
        for (let h = 0; h < bound; h++) {
          const cur = snap.soldTickets[h];
          if (cur && `${cur.saleId || cur.saleNo}::${cur.serial}` === key) {
            headMatch = h;
            break;
          }
        }
        if (headMatch >= 0) {
          snap.soldTickets[headMatch] = incoming;
        } else {
          snap.soldTickets.unshift(incoming);
        }
        snap.soldTicketsByKey.set(key, incoming);
        if (incoming.status === 'SOLD' || incoming.status === 'DAMAGED_LOCKED') {
          unshiftMapArray(snap.soldBySerial, incoming.serial, incoming);
          unshiftMapArray(snap.soldByRawBarcode, incoming.rawBarcode, incoming);
          unshiftMapArray(snap.soldByBookSerial, incoming.bookSerial, incoming);
        }
      } else if (existing.status !== incoming.status) {
        Object.assign(existing, incoming);
        if (incoming.status !== 'SOLD' && incoming.status !== 'DAMAGED_LOCKED') {
          for (const [m, k] of [
            [snap.soldBySerial, incoming.serial],
            [snap.soldByRawBarcode, incoming.rawBarcode],
            [snap.soldByBookSerial, incoming.bookSerial]
          ] as Array<[Map<string, SoldTicketRecord[]>, string | undefined]>) {
            if (!k) continue;
            const arr = m.get(k);
            if (arr) {
              const filtered = arr.filter(x => x.status === 'SOLD' || x.status === 'DAMAGED_LOCKED');
              if (filtered.length > 0) m.set(k, filtered);
              else m.delete(k);
            }
          }
        }
      }
    }
  }

  if (params.upsertedTxs && params.upsertedTxs.length > 0) {
    for (const tx of params.upsertedTxs) {
      if (tx && tx.id && !snap.inventoryTxIds.has(tx.id)) {
        snap.inventoryTxList.unshift(tx);
        snap.inventoryTxIds.add(tx.id);
      }
    }
  }

  soldVersionSeq = typeof params.incomingVersion === 'number' ? params.incomingVersion : soldVersionSeq + 1;
  incrementalSoldUpdateCount += 1;
  snap.version = soldVersionSeq;
  if (params.salesRaw !== undefined) snap.salesRaw = params.salesRaw;
  if (params.soldRaw !== undefined) snap.soldRaw = params.soldRaw;
  if (params.txsRaw !== undefined) snap.txsRaw = params.txsRaw;

  return { mode: 'incremental_applied', version: soldVersionSeq };
}

/**
 * 背景非同步 / Worker 整批建立新索引後原子切換指標（重建期間若無有效舊索引則維持 rebuilding 阻擋未知票號）
 */
export async function rebuildSoldStatusIndexAtomicSwap(params: {
  soldRaw: string | null;
  salesRaw: string | null;
  txsRaw: string | null;
  preloadedArrays?: {
    soldTickets?: SoldTicketRecord[];
    sales?: ScratchSale[];
    inventoryTxList?: InventoryTransaction[];
  };
}): Promise<SoldStatusIndexSnapshot> {
  const hadActiveSnapshot = Boolean(activeSoldSnapshot);
  if (!hadActiveSnapshot) {
    readinessState = 'rebuilding';
  }
  await Promise.resolve();
  const soldTickets: SoldTicketRecord[] =
    params.preloadedArrays?.soldTickets ??
    (params.soldRaw && !params.soldRaw.startsWith(INCREMENTAL_LEDGER_TOKEN_PREFIX)
      ? JSON.parse(params.soldRaw)
      : []);
  const sales: ScratchSale[] =
    params.preloadedArrays?.sales ??
    (params.salesRaw && !params.salesRaw.startsWith(INCREMENTAL_LEDGER_TOKEN_PREFIX)
      ? JSON.parse(params.salesRaw)
      : []);
  const inventoryTxList: InventoryTransaction[] =
    params.preloadedArrays?.inventoryTxList ??
    (params.txsRaw ? JSON.parse(params.txsRaw) : []);

  const nextSnapshot = buildSoldStatusSnapshotFromArrays({
    soldRaw: params.soldRaw,
    salesRaw: params.salesRaw,
    txsRaw: params.txsRaw,
    soldTickets: Array.isArray(soldTickets) ? soldTickets : [],
    sales: Array.isArray(sales) ? sales : [],
    inventoryTxList: Array.isArray(inventoryTxList) ? inventoryTxList : []
  });

  fullSoldRebuildCount += 1;
  // 單一指標整批原子切換
  activeSoldSnapshot = nextSnapshot;
  if (forcedNotReadyReason === null) {
    readinessState = 'ready';
  }
  return nextSnapshot;
}

export function getCachedSalesSnapshotIfRawMatches(salesRaw: string | null): ScratchSale[] | null {
  if (typeof salesRaw === 'string' && salesRaw.length > 0 && activeSoldSnapshot && activeSoldSnapshot.salesRaw === salesRaw) {
    return activeSoldSnapshot.sales;
  }
  return null;
}

export function isScanIndexReady(): { ready: boolean; state: ScanIndexReadiness; reason: string | null } {
  if (forcedNotReadyReason !== null || readinessState !== 'ready') {
    return {
      ready: false,
      state: readinessState === 'ready' ? 'uninitialized' : readinessState,
      reason: forcedNotReadyReason || `SCAN_INDEX_${readinessState.toUpperCase()}`
    };
  }
  return {
    ready: true,
    state: 'ready',
    reason: null
  };
}

export function setScanIndexReadinessState(state: ScanIndexReadiness, reason: string | null = null): void {
  readinessState = state;
  forcedNotReadyReason = state === 'ready' ? null : reason || `SCAN_INDEX_${state.toUpperCase()}`;
}

export function getScanIndexDiagnostics(): ScanIndexDiagnostics {
  return {
    readiness: readinessState,
    notReadyReason: forcedNotReadyReason,
    soldIndexVersion: activeSoldSnapshot?.version ?? soldVersionSeq,
    productIndexVersion: activeProductSnapshot?.version ?? productVersionSeq,
    fullSoldRebuildCount,
    incrementalSoldUpdateCount,
    fullProductRebuildCount,
    incrementalProductUpdateCount,
    indexedTicketCount: activeSoldSnapshot?.activeSaleByTicket.size ?? 0,
    indexedWholeBookCount: activeSoldSnapshot?.activeSaleByWholeBook.size ?? 0,
    cachedSalesCount: activeSoldSnapshot?.sales.length ?? 0
  };
}

export function resetIncrementalScanIndexForTest(): void {
  activeSoldSnapshot = null;
  activeProductSnapshot = null;
  readinessState = 'ready';
  forcedNotReadyReason = null;
  soldVersionSeq = 0;
  productVersionSeq = 0;
  fullSoldRebuildCount = 0;
  incrementalSoldUpdateCount = 0;
  fullProductRebuildCount = 0;
  incrementalProductUpdateCount = 0;
}
