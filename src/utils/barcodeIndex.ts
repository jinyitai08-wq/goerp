import { PurchaseOrder, ScratchProduct, StoreId, StoreTransfer } from '../types';
import {
  matchBarcodeInBook,
  normalizeImeBarcodeCharacters,
  parseTaiwanLotteryBarcode,
  sortProductsPreferCanonical
} from './scratchBarcodeRules';

export interface BookCacheHit {
  prod: ScratchProduct;
  bookSerial: string;
  storeId?: StoreId;
  status?: string;
  docNo?: string;
}

export interface ProductBarcodeIndex {
  products: ScratchProduct[];
  orderedProducts: ScratchProduct[];
  byProductId: Map<string, ScratchProduct>;
  byBarcode: Map<string, ScratchProduct>;
  byGameNo: Map<string, ScratchProduct>;
  byBarcodePrefix: Map<string, ScratchProduct>;
  byBookSerial: Map<string, BookCacheHit[]>;
  byTicketCode: Map<string, BookCacheHit>;
}

export interface ScanTimingLogEntry {
  barcode: string;
  action:
    | 'POS_INSTANT_SELL'
    | 'POS_CART_ADD'
    | 'POS_CHECKOUT'
    | 'PO_INBOUND_BOOK'
    | 'PO_INBOUND_LOOSE'
    | 'PO_INBOUND_BATCH';
  receivedAtMs: number;
  uiUpdatedAtMs: number;
  apiConfirmedAtMs?: number;
  uiLatencyMs: number;
  apiLatencyMs?: number;
  totalLatencyMs?: number;
  ok?: boolean;
  note?: string;
  loggedAtIso: string;
}

const recentScanTimings: ScanTimingLogEntry[] = [];
const MAX_RECENT_SCAN_TIMINGS = 100;

export function nowHighResMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function getRecentScanTimings(): ScanTimingLogEntry[] {
  return [...recentScanTimings];
}

export function clearRecentScanTimings(): void {
  recentScanTimings.length = 0;
}

/**
 * 記錄「收到條碼 → 畫面更新 (Optimistic UI) → API 回傳」各階段毫秒級耗時日誌
 */
export function logBarcodeScanTiming(params: {
  barcode: string;
  action: ScanTimingLogEntry['action'];
  receivedAtMs: number;
  uiUpdatedAtMs: number;
  apiConfirmedAtMs?: number;
  ok?: boolean;
  note?: string;
}): ScanTimingLogEntry {
  const uiLatencyMs = Number(Math.max(0, params.uiUpdatedAtMs - params.receivedAtMs).toFixed(2));
  const hasApi = typeof params.apiConfirmedAtMs === 'number' && Number.isFinite(params.apiConfirmedAtMs);
  const apiLatencyMs = hasApi
    ? Number(Math.max(0, params.apiConfirmedAtMs! - params.uiUpdatedAtMs).toFixed(2))
    : undefined;
  const totalLatencyMs = hasApi
    ? Number(Math.max(0, params.apiConfirmedAtMs! - params.receivedAtMs).toFixed(2))
    : undefined;

  const entry: ScanTimingLogEntry = {
    barcode: params.barcode,
    action: params.action,
    receivedAtMs: params.receivedAtMs,
    uiUpdatedAtMs: params.uiUpdatedAtMs,
    apiConfirmedAtMs: params.apiConfirmedAtMs,
    uiLatencyMs,
    apiLatencyMs,
    totalLatencyMs,
    ok: params.ok,
    note: params.note,
    loggedAtIso: new Date().toISOString()
  };

  recentScanTimings.unshift(entry);
  if (recentScanTimings.length > MAX_RECENT_SCAN_TIMINGS) {
    recentScanTimings.length = MAX_RECENT_SCAN_TIMINGS;
  }

  if (!hasApi) {
    console.log(
      `[ScanPerf] 收到條碼=${params.barcode} | 動作=${params.action} | 收到條碼→畫面更新(Optimistic UI)=${uiLatencyMs}ms`
    );
  } else {
    const statusLabel = params.ok === false ? 'ROLLBACK_ON_ERROR' : 'CONFIRMED';
    const extraNote = params.note ? ` | 備註=${params.note}` : '';
    console.log(
      `[ScanPerf] 收到條碼=${params.barcode} | 動作=${params.action} | 收到條碼→畫面更新=${uiLatencyMs}ms | 畫面更新→API回傳=${apiLatencyMs}ms | 收到條碼→API回傳=${totalLatencyMs}ms | 狀態=${statusLabel}${extraNote}`
    );
  }

  return entry;
}

/**
 * 計算單一商品全門市即時總在席張數 (`currentStock`)
 */
export function computeProductCurrentStock(prod: Partial<ScratchProduct> | null | undefined): number {
  if (!prod) return 0;
  const tpb = Math.max(1, Number(prod.ticketsPerBook || 100));
  const stores = [prod.stockHQ, prod.stockBranchA, prod.stockBranchB, prod.stockBranchC];
  let total = 0;
  for (const st of stores) {
    if (!st) continue;
    const books = Math.max(0, Number(st.books || 0));
    const loose = Math.max(0, Number(st.looseTickets || 0));
    total += books * tpb + loose;
  }
  return total;
}

export function withProductCurrentStock(prod: ScratchProduct): ScratchProduct {
  const computed = computeProductCurrentStock(prod);
  if (prod.currentStock === computed) return prod;
  return {
    ...prod,
    currentStock: computed
  };
}

function getStoreDisplayLabel(st: StoreId): string {
  if (st === 'HQ') return '總店';
  if (st === 'BRANCH_A') return '朝富店';
  if (st === 'BRANCH_B') return '溪南店';
  return '彰化店';
}

function getStoreStockBucket(prod: ScratchProduct, st: StoreId): { books: number; looseTickets: number } {
  if (st === 'HQ') return prod.stockHQ || { books: 0, looseTickets: 0 };
  if (st === 'BRANCH_A') return prod.stockBranchA || { books: 0, looseTickets: 0 };
  if (st === 'BRANCH_B') return prod.stockBranchB || { books: 0, looseTickets: 0 };
  return prod.stockBranchC || { books: 0, looseTickets: 0 };
}

/**
 * 建立 O(1) 商品條碼記憶體快取索引 (`Map`)：
 * 頁面載入或主檔異動時建立一次，掃碼時直接以 O(1) 從記憶體找出品名、面額、期別與本號，不需全表線性搜尋或 JSON.parse
 */
export function buildProductBarcodeCache(
  products: ScratchProduct[],
  purchaseOrders?: PurchaseOrder[],
  transfers?: StoreTransfer[]
): ProductBarcodeIndex {
  const safeProducts = Array.isArray(products) ? products.filter(Boolean) : [];
  const orderedProducts = sortProductsPreferCanonical(safeProducts);

  const byProductId = new Map<string, ScratchProduct>();
  const byBarcode = new Map<string, ScratchProduct>();
  const byGameNo = new Map<string, ScratchProduct>();
  const byBarcodePrefix = new Map<string, ScratchProduct>();
  const byBookSerial = new Map<string, BookCacheHit[]>();
  const byTicketCode = new Map<string, BookCacheHit>();

  const pushBookHit = (bookSerial: string | undefined, hit: BookCacheHit) => {
    if (!bookSerial) return;
    const key = bookSerial.trim();
    if (!key) return;
    const existing = byBookSerial.get(key);
    if (existing) {
      existing.push(hit);
    } else {
      byBookSerial.set(key, [hit]);
    }
  };

  // 使用 orderedProducts 確保正式期別優先寫入 Map，不被舊樣張覆蓋
  for (const prod of orderedProducts) {
    if (!prod || !prod.id) continue;
    byProductId.set(prod.id, prod);

    if (prod.barcode && !byBarcode.has(prod.barcode)) {
      byBarcode.set(prod.barcode, prod);
    }
    if (prod.gameNo && !byGameNo.has(prod.gameNo)) {
      byGameNo.set(prod.gameNo, prod);
    }
    if (prod.barcodePrefix && !byBarcodePrefix.has(prod.barcodePrefix)) {
      byBarcodePrefix.set(prod.barcodePrefix, prod);
    }

    if (prod.activeBookInventory) {
      const storeIds: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
      for (const st of storeIds) {
        const books = prod.activeBookInventory[st];
        if (!Array.isArray(books)) continue;
        for (const b of books) {
          if (!b || !b.bookSerial) continue;
          const docNo = `${getStoreDisplayLabel(st)}在庫清冊 (${b.bookSerial})`;
          const hit: BookCacheHit = {
            prod,
            bookSerial: b.bookSerial,
            storeId: st,
            status: b.status,
            docNo
          };
          pushBookHit(b.bookSerial, hit);
          if (b.rawBarcode && !byTicketCode.has(b.rawBarcode)) {
            byTicketCode.set(b.rawBarcode, hit);
          }
          if (Array.isArray(b.ticketBarcodes)) {
            for (const tb of b.ticketBarcodes) {
              if (tb && !byTicketCode.has(tb)) {
                byTicketCode.set(tb, hit);
              }
            }
          }
        }
      }
    }
  }

  if (Array.isArray(purchaseOrders)) {
    for (const po of purchaseOrders) {
      if (!po || (po.status as string) === 'cancelled') continue;
      for (const item of po.items || []) {
        const prod = byProductId.get(item.productId) || byGameNo.get(item.gameNo);
        if (!prod) continue;
        if (item.barcode && !byBarcode.has(item.barcode)) {
          byBarcode.set(item.barcode, prod);
        }
        for (const bs of item.scannedBookSerials || []) {
          pushBookHit(bs, {
            prod,
            bookSerial: bs,
            storeId: po.targetStore || 'HQ',
            docNo: po.poNumber
          });
        }
        for (const sb of item.scannedBooks || []) {
          const hit: BookCacheHit = {
            prod,
            bookSerial: sb.bookSerial,
            storeId: po.targetStore || 'HQ',
            status: sb.status,
            docNo: po.poNumber
          };
          pushBookHit(sb.bookSerial, hit);
          if (sb.rawBarcode && !byTicketCode.has(sb.rawBarcode)) {
            byTicketCode.set(sb.rawBarcode, hit);
          }
          for (const tb of sb.ticketBarcodes || []) {
            if (tb && !byTicketCode.has(tb)) {
              byTicketCode.set(tb, hit);
            }
          }
        }
      }
    }
  }

  if (Array.isArray(transfers)) {
    for (const tr of transfers) {
      if (!tr || tr.status === 'cancelled') continue;
      for (const item of tr.items || []) {
        const prod = byProductId.get(item.productId) || byGameNo.get(item.gameNo);
        if (!prod) continue;
        for (const bs of item.scannedSerials || []) {
          pushBookHit(bs, {
            prod,
            bookSerial: bs,
            storeId: tr.targetStore,
            docNo: tr.transferNo
          });
        }
        for (const bd of item.bookDetails || []) {
          const hit: BookCacheHit = {
            prod,
            bookSerial: bd.bookSerial,
            storeId: tr.targetStore,
            docNo: tr.transferNo
          };
          pushBookHit(bd.bookSerial, hit);
          for (const tb of bd.ticketBarcodes || []) {
            if (tb && !byTicketCode.has(tb)) {
              byTicketCode.set(tb, hit);
            }
          }
        }
      }
    }
  }

  return {
    products: safeProducts,
    orderedProducts,
    byProductId,
    byBarcode,
    byGameNo,
    byBarcodePrefix,
    byBookSerial,
    byTicketCode
  };
}

/**
 * 以 O(1) Map 快取查詢彩券商品與入庫資訊（0 AI 呼叫、0 全表 JSON.parse）
 */
export function lookupProductInBarcodeCache(
  index: ProductBarcodeIndex,
  rawBarcode: string,
  preferredSaleMode: 'whole_book' | 'single_ticket' = 'whole_book',
  storeId?: StoreId
) {
  const clean = normalizeImeBarcodeCharacters(rawBarcode || '').trim();
  const isRetailCommodityEan =
    /^(471|489|49\d|69\d|880|885)\d{10}$/.test(clean) || /^\d{8}$/.test(clean);
  if (isRetailCommodityEan) {
    return {
      matched: false as const,
      rawBarcode: clean,
      errorReason: 'NON_LOTTERY_BARCODE' as const
    };
  }

  const parsed = parseTaiwanLotteryBarcode(clean, index.products);
  let matchedProduct: ScratchProduct | undefined;
  let inboundDocNo: string | undefined;
  let matchedBookSerial: string | undefined = parsed.bookSerial;
  const matchedTicketNo: number | undefined = parsed.ticketNo;

  // 1. O(1) TicketCode / BookSerial Map Lookup (優先匹配目標門市在庫本號)
  const directTicketHit =
    index.byTicketCode.get(clean) ||
    (parsed.standardTicketCode ? index.byTicketCode.get(parsed.standardTicketCode) : undefined) ||
    (parsed.continuousCode ? index.byTicketCode.get(parsed.continuousCode) : undefined);

  if (directTicketHit) {
    matchedProduct = directTicketHit.prod;
    matchedBookSerial = directTicketHit.bookSerial;
    inboundDocNo = directTicketHit.docNo;
  }

  if (!matchedProduct && parsed.bookSerial && parsed.bookSerial.length >= 5) {
    const candidates = index.byBookSerial.get(parsed.bookSerial) || index.byBookSerial.get(clean) || [];
    if (candidates.length > 0) {
      let fallbackHit: BookCacheHit | undefined;
      // 優先選擇目標門市且有庫存之紀錄
      const sortedCandidates = storeId
        ? [...candidates].sort((a, b) => (a.storeId === storeId ? -1 : b.storeId === storeId ? 1 : 0))
        : candidates;
      for (const hit of sortedCandidates) {
        if (!fallbackHit) fallbackHit = hit;
        const st = hit.storeId || storeId || 'HQ';
        const bucket = getStoreStockBucket(hit.prod, st);
        const totalInStore =
          Math.max(0, Number(bucket.books || 0)) * Math.max(1, Number(hit.prod.ticketsPerBook || 100)) +
          Math.max(0, Number(bucket.looseTickets || 0));
        if (totalInStore > 0 && hit.status !== 'SOLD_OUT' && hit.status !== 'VOIDED') {
          matchedProduct = hit.prod;
          matchedBookSerial = hit.bookSerial;
          inboundDocNo = hit.docNo;
          break;
        }
      }
      if (!matchedProduct && fallbackHit) {
        matchedProduct = fallbackHit.prod;
        matchedBookSerial = fallbackHit.bookSerial;
        inboundDocNo = fallbackHit.docNo;
      }
    }
  }

  // 2. O(1) Barcode / GameNo / Prefix Map Lookup
  if (!matchedProduct) {
    matchedProduct =
      index.byBarcode.get(clean) ||
      (parsed.standardTicketCode ? index.byBarcode.get(parsed.standardTicketCode) : undefined) ||
      (parsed.continuousCode ? index.byBarcode.get(parsed.continuousCode) : undefined) ||
      index.byGameNo.get(clean) ||
      (parsed.hasExplicitGameNo && parsed.gameNo ? index.byGameNo.get(parsed.gameNo) : undefined) ||
      (parsed.bookSerial ? index.byBarcodePrefix.get(parsed.bookSerial) : undefined) ||
      parsed.matchedProduct;
  }

  // 3. Fallback range check only if bookSerial wasn't directly indexed
  if (!matchedProduct && parsed.bookSerial && parsed.bookSerial.length >= 5) {
    for (const prod of index.orderedProducts) {
      if (!prod.activeBookInventory) continue;
      for (const st of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]) {
        const sb = (prod.activeBookInventory[st] || []).find(b =>
          matchBarcodeInBook(clean, {
            bookSerial: b.bookSerial,
            startTicket: b.startTicket,
            endTicket: b.endTicket,
            ticketCount: b.ticketCount,
            ticketBarcodes: b.ticketBarcodes || []
          })
        );
        if (sb) {
          matchedProduct = prod;
          matchedBookSerial = sb.bookSerial;
          inboundDocNo = `${getStoreDisplayLabel(st)}在庫清冊 (${sb.bookSerial})`;
          break;
        }
      }
      if (matchedProduct) break;
    }
  }

  if (!matchedProduct) {
    if (parsed.isComplete && parsed.bookSerial && parsed.bookSerial.length >= 5) {
      return {
        matched: false as const,
        rawBarcode: clean,
        bookSerial: parsed.bookSerial,
        ticketNo: parsed.ticketNo,
        standardTicketCode: parsed.standardTicketCode,
        errorReason: 'BOOK_NOT_INBOUND_OR_UNBOUND_GAME' as const
      };
    }
    return {
      matched: false as const,
      rawBarcode: clean,
      errorReason: 'INVALID_OR_CORRUPTED_BARCODE' as const
    };
  }

  const isSingle = (matchedTicketNo !== undefined && matchedTicketNo > 1) || preferredSaleMode === 'single_ticket';
  const saleType: 'whole_book' | 'single_ticket' = isSingle ? 'single_ticket' : 'whole_book';
  const inboundAmount = saleType === 'whole_book' ? matchedProduct.bookPrice : matchedProduct.denomination;
  const finalBookSerial = matchedBookSerial || `${matchedProduct.gameNo}-${clean.slice(-4).padStart(4, '0')}`;
  const canonicalTicketSerial =
    saleType === 'single_ticket' && parsed.isComplete && Boolean(parsed.ticketNoString)
      ? parsed.standardTicketCode || `${finalBookSerial}-${parsed.ticketNoString}`
      : undefined;

  return {
    matched: true as const,
    rawBarcode: clean,
    product: matchedProduct,
    saleType,
    inboundAmount,
    denomination: matchedProduct.denomination,
    bookPrice: matchedProduct.bookPrice,
    inboundDocNo: inboundDocNo || '系統入庫主檔',
    bookSerial: finalBookSerial,
    ticketNo: matchedTicketNo,
    ticketSerial: canonicalTicketSerial
  };
}

/**
 * 0ms 前端樂觀庫存加減計算器（支援自動拆本扣散張與回滾快照）
 */
export function applyOptimisticProductStockDelta(
  products: ScratchProduct[],
  deltas: Array<{
    productId: string;
    storeId: StoreId;
    dBooks: number;
    dLoose: number;
  }>
): {
  updatedProducts: ScratchProduct[];
  previousByProductId: Map<string, ScratchProduct>;
} {
  const previousByProductId = new Map<string, ScratchProduct>();
  if (!Array.isArray(deltas) || deltas.length === 0) {
    return { updatedProducts: products, previousByProductId };
  }

  const deltaMap = new Map<string, typeof deltas>();
  for (const d of deltas) {
    if (!d?.productId) continue;
    const arr = deltaMap.get(d.productId) || [];
    arr.push(d);
    deltaMap.set(d.productId, arr);
  }

  const nowIso = new Date().toISOString();
  const updatedProducts = products.map(prod => {
    const list = deltaMap.get(prod.id);
    if (!list || list.length === 0) return prod;
    previousByProductId.set(prod.id, prod);

    const next: ScratchProduct = {
      ...prod,
      stockHQ: { ...(prod.stockHQ || { books: 0, looseTickets: 0 }) },
      stockBranchA: { ...(prod.stockBranchA || { books: 0, looseTickets: 0 }) },
      stockBranchB: { ...(prod.stockBranchB || { books: 0, looseTickets: 0 }) },
      stockBranchC: { ...(prod.stockBranchC || { books: 0, looseTickets: 0 }) }
    };
    const tpb = Math.max(1, Number(next.ticketsPerBook || 100));

    for (const d of list) {
      const stockKey =
        d.storeId === 'HQ'
          ? 'stockHQ'
          : d.storeId === 'BRANCH_A'
          ? 'stockBranchA'
          : d.storeId === 'BRANCH_B'
          ? 'stockBranchB'
          : 'stockBranchC';
      const bucket = next[stockKey];
      let books = Math.max(0, Number(bucket.books || 0)) + Number(d.dBooks || 0);
      let loose = Math.max(0, Number(bucket.looseTickets || 0)) + Number(d.dLoose || 0);
      if (loose < 0 && books > 0) {
        const openBooks = Math.min(books, Math.ceil(-loose / tpb));
        books -= openBooks;
        loose += openBooks * tpb;
        next.openedBooksCount = Number(next.openedBooksCount || 0) + openBooks;
      }
      next[stockKey] = {
        books: Math.max(0, books),
        looseTickets: Math.max(0, loose)
      };
    }

    next.currentStock = computeProductCurrentStock(next);
    next.updatedAt = nowIso;
    return next;
  });

  return { updatedProducts, previousByProductId };
}

/**
 * 當背景 API 寫入失敗時，精準回滾先前樂觀更新的特定商品庫存（保留期間其他商品的正常異動）
 */
export function rollbackOptimisticProductStock(
  currentProducts: ScratchProduct[],
  previousByProductId: Map<string, ScratchProduct>
): ScratchProduct[] {
  if (previousByProductId.size === 0) return currentProducts;
  return currentProducts.map(p => previousByProductId.get(p.id) || p);
}
