/**
 * 共用銷售與扣庫一致性核對模組 (P0-01)
 * -------------------------------------------------------------------------
 * 同時供：
 * 1. Express / SharedCloudStore（Firestore 交易模式與磁碟交易模式）
 * 2. 前端 POS 直寫（cloudSync.executeAtomicCloudMutation）
 * 共用同一套純函式規則，確保「首次寫入的新成交銷售明細」與「實際扣庫數量」
 * 逐店、逐商品精準一致，絕不允許出現「記售 2 張只扣 1 張」或「記售 1 張不扣庫」的帳實不符。
 */

export type SaleStockValidationErrorCode =
  | 'SALE_STOCK_MISMATCH'
  | 'PRODUCT_NOT_FOUND'
  | 'INVALID_STOCK_INPUT'
  | 'DISCONTINUED_PRODUCT'
  | 'SALE_AMOUNT_MISMATCH'
  | 'DUPLICATE_TICKET_SOLD'
  | 'ALREADY_VOIDED_OR_REVERTED';

export class SaleStockValidationError extends Error {
  readonly code: SaleStockValidationErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, any>;

  constructor(
    code: SaleStockValidationErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, any>
  ) {
    super(message);
    this.name = 'SaleStockValidationError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface StockDeltaLike {
  productId: string;
  stockKey: string;
  dBooks: number;
  dLoose: number;
  dOpened?: number;
  dInTransit?: number;
  ticketsPerBook?: number;
}

export function isValidStockKey(stockKey?: string | null): boolean {
  const s = String(stockKey || '').trim();
  if (!s) return false;
  return s === 'stockHQ' || /^stockBranch[A-Z0-9_]{1,16}$/.test(s);
}

export function storeIdToStockKey(storeId?: string | null): string | null {
  const s = String(storeId || '').trim();
  if (!s) return null;
  if (s === 'HQ' || s === 'stockHQ') return 'stockHQ';
  if (isValidStockKey(s)) return s;
  const branchMatch = s.match(/^(?:BRANCH|STORE)_([A-Z0-9]{1,16})$/i);
  if (branchMatch) {
    return `stockBranch${branchMatch[1].toUpperCase()}`;
  }
  return null;
}

export function buildScopedSaleIdentityKey(sale: any, fallbackStoreId?: string | null): string {
  if (!sale || typeof sale !== 'object') return '';
  const sid = sale.id !== undefined && sale.id !== null ? String(sale.id).trim() : '';
  if (!sid) return '';
  const st = String(sale.storeId || fallbackStoreId || '').trim();
  return st ? `${st}::${sid}` : sid;
}

function isWholeBookSaleItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  return (
    item.saleType === 'whole_book' ||
    item.saleType === 'book' ||
    item.isWholeBook === true ||
    item.unit === 'book' ||
    item.saleMode === 'book' ||
    item.saleMode === 'whole_book'
  );
}

function isNonLotteryInventoryItem(item: any): boolean {
  if (!item || typeof item !== 'object') return true;
  if (item.saleType === 'general_item') return true;
  if (item.category === 'general_merchandise') return true;
  if (item.isGift === true) return true;
  if (item.skipInventoryDeduction === true) return true;
  return false;
}

function isProductDiscontinued(product: any): boolean {
  if (!product || typeof product !== 'object') return false;
  const st = String(product.status || '').trim().toLowerCase();
  return (
    st === 'discontinued' ||
    st === 'inactive' ||
    st === 'delisted' ||
    product.isDiscontinued === true
  );
}

function resolveAuthoritativePerBook(product: any): number {
  const raw = product?.ticketsPerBook;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  if (raw === undefined || raw === null) {
    return 100;
  }
  throw new SaleStockValidationError(
    'INVALID_STOCK_INPUT',
    400,
    `商品主檔每本張數無效 (${String(product?.id || '')})`,
    { productId: product?.id, ticketsPerBook: raw }
  );
}

function resolveAuthoritativeUnitPrice(product: any, isBook: boolean, perBook: number): number | null {
  const denom = product?.denomination;
  if (typeof denom !== 'number' || !Number.isFinite(denom) || denom <= 0) {
    return null;
  }
  if (isBook) {
    const bp = product?.bookPrice;
    if (typeof bp === 'number' && Number.isFinite(bp) && bp > 0) {
      return Math.round(bp);
    }
    return Math.round(denom * perBook);
  }
  return Math.round(denom);
}

export interface ValidateNewSalesParams {
  incomingSales: any[];
  existingSales: any[];
  existingProducts: any[];
  stockDeltas?: StockDeltaLike[];
  opType?: string;
  defaultStoreId?: string;
}

export interface ValidateNewSalesResult {
  checkedNewSaleIds: string[];
  expectedByKey: Record<string, number>;
  actualByKey: Record<string, number>;
}

/**
 * 核對首次寫入的「新成交銷售單」與傳入 `stockDeltas`、商品主檔單價、小計、總金額、折讓與兌獎實收是否完全一致。
 *
 * 區分以下情境：
 * - 既有單據（existingSales 已含相同 id）：屬於補同步／作廢更新／冪等重送，不在此重複要求扣庫。
 * - 作廢／退回／沖正／核准調整（status === 'voided' | 'refunded' 或 opType 為 void/revert/adjustment）：依各自業務規則處理。
 * - 歷史歸檔同步（opType === 'historical_sync' 且具有原提交驗證鍵或已存在原單）：不重複扣庫。
 * - 首次寫入的新成交銷售單：
 *   1. 若有 `items` 陣列：檢核商品存在且未停售、依伺服器商品主檔 `denomination`/`bookPrice`/`ticketsPerBook` 驗證單價/小計/總額/折讓/實收，
 *      並依店別計算每個 `(productId, stockKey)` 應扣總張數，與合併後的 `stockDeltas` 逐組比對完整鍵集合（含整本拆散換算）。
 *   2. 若無 `items` 陣列但明確帶有 `qty` / `quantity`：檢核為正安全整數，並要求總扣庫張數與之相等。
 */
export function validateNewSalesAgainstStockDeltas(
  params: ValidateNewSalesParams
): ValidateNewSalesResult {
  const incomingSales = Array.isArray(params.incomingSales) ? params.incomingSales : [];
  const emptyResult: ValidateNewSalesResult = {
    checkedNewSaleIds: [],
    expectedByKey: {},
    actualByKey: {}
  };
  if (incomingSales.length === 0) return emptyResult;

  const opType = String(params.opType || '').trim().toLowerCase();
  if (opType === 'void' || opType === 'revert' || opType === 'refund' || opType === 'adjustment') {
    return emptyResult;
  }

  const existingScopedSaleIds = new Set<string>(
    (Array.isArray(params.existingSales) ? params.existingSales : [])
      .filter(s => s && s.id)
      .map(s => buildScopedSaleIdentityKey(s, params.defaultStoreId))
      .filter(Boolean)
  );
  const existingUnscopedLegacySaleIds = new Set<string>(
    (Array.isArray(params.existingSales) ? params.existingSales : [])
      .filter(s => s && s.id && !s.storeId)
      .map(s => String(s.id).trim())
  );

  // 篩出「首次寫入的新成交有效銷售單」（依分店 + 單號複合識別，避免不同分店使用相同單號時誤判為舊單）
  const brandNewActiveSales = incomingSales.filter(sale => {
    if (!sale || typeof sale !== 'object') return false;
    const sid = sale.id ? String(sale.id).trim() : '';
    const scopedKey = buildScopedSaleIdentityKey(sale, params.defaultStoreId);
    if (sid && (existingScopedSaleIds.has(scopedKey) || existingUnscopedLegacySaleIds.has(sid))) return false;
    const status = String(sale.status || 'completed').toLowerCase();
    if (status === 'voided' || status === 'refunded' || status === 'cancelled') return false;
    if (sale.adjustmentReason) return false;
    // 歷史單據補同步僅在帶有可驗證之原提交紀錄鍵時才允許跳過扣庫核對
    if (
      (opType === 'historical_sync' || sale.isHistoricalSync === true) &&
      typeof sale.verifiedHistoricalCommitId === 'string' &&
      sale.verifiedHistoricalCommitId.trim().length > 0
    ) {
      return false;
    }
    return true;
  });

  if (brandNewActiveSales.length === 0) {
    return emptyResult;
  }

  const productById = new Map<string, any>();
  for (const p of Array.isArray(params.existingProducts) ? params.existingProducts : []) {
    if (p && p.id) productById.set(String(p.id), p);
  }

  const expectedMap = new Map<string, number>();
  let simplifiedQtyExpectedTotal = 0;
  let hasStructuredItemsSale = false;
  let hasSimplifiedQtySale = false;
  const checkedNewSaleIds: string[] = [];

  for (const sale of brandNewActiveSales) {
    if (sale.id) checkedNewSaleIds.push(String(sale.id));

    if (Array.isArray(sale.items)) {
      hasStructuredItemsSale = true;
      let calculatedSubtotal = 0;
      let allItemsHaveAuthoritativePrice = true;
      let hasAnyPricedItem = false;

      for (const item of sale.items) {
        if (isNonLotteryInventoryItem(item)) {
          if (item && typeof item === 'object') {
            const gAmt = Number(item.totalAmount ?? item.subtotal ?? 0);
            if (!Number.isFinite(gAmt) || gAmt < 0) {
              throw new SaleStockValidationError(
                'SALE_AMOUNT_MISMATCH',
                409,
                '一般商品金額不可為負數或無效值',
                { saleId: sale.id, item }
              );
            }
            calculatedSubtotal += Math.round(gAmt);
          }
          continue;
        }

        const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
        if (!productId) {
          throw new SaleStockValidationError(
            'INVALID_STOCK_INPUT',
            400,
            '銷售明細缺少有效的商品編號',
            { saleId: sale.id, item }
          );
        }

        const prod = productById.get(productId);
        if (!prod) {
          throw new SaleStockValidationError(
            'PRODUCT_NOT_FOUND',
            404,
            `找不到銷售明細對應之商品主檔 (${productId})`,
            { saleId: sale.id, productId }
          );
        }

        if (isProductDiscontinued(prod)) {
          throw new SaleStockValidationError(
            'DISCONTINUED_PRODUCT',
            409,
            `商品 [${String(prod.name || productId)}] 已停售／下架，禁止建立銷售`,
            { saleId: sale.id, productId, status: prod.status }
          );
        }

        const stockKey =
          (typeof item.stockKey === 'string' && isValidStockKey(item.stockKey)
            ? item.stockKey.trim()
            : null) ||
          storeIdToStockKey(item.storeId) ||
          storeIdToStockKey(sale.storeId) ||
          storeIdToStockKey(params.defaultStoreId);

        if (!stockKey || !isValidStockKey(stockKey)) {
          throw new SaleStockValidationError(
            'INVALID_STOCK_INPUT',
            400,
            `銷售單缺少有效門市庫存別 (${String(sale.storeId || params.defaultStoreId || '')})`,
            { saleId: sale.id, productId, storeId: sale.storeId }
          );
        }

        const perBook = resolveAuthoritativePerBook(prod);
        const isBook = isWholeBookSaleItem(item);
        const rawQty = Number(
          isBook
            ? item.qty ?? item.books ?? item.quantity
            : item.qty ?? item.quantity ?? item.tickets
        );
        if (!Number.isSafeInteger(rawQty) || rawQty <= 0) {
          throw new SaleStockValidationError(
            'INVALID_STOCK_INPUT',
            400,
            `銷售數量必須為正安全整數 (${productId})`,
            { saleId: sale.id, productId, qty: rawQty }
          );
        }

        // P0-03: 依商品主檔核對單價與小計
        const authoritativeUnitPrice = resolveAuthoritativeUnitPrice(prod, isBook, perBook);
        if (authoritativeUnitPrice !== null) {
          hasAnyPricedItem = true;
          if (item.unitPrice !== undefined && Number(item.unitPrice) !== authoritativeUnitPrice) {
            throw new SaleStockValidationError(
              'SALE_AMOUNT_MISMATCH',
              409,
              `商品 [${String(prod.name || productId)}] 單價與主檔不符 (主檔 $${authoritativeUnitPrice}，傳入 $${item.unitPrice})`,
              { saleId: sale.id, productId, expectedUnitPrice: authoritativeUnitPrice, actualUnitPrice: item.unitPrice }
            );
          }
          const expectedItemTotal = authoritativeUnitPrice * rawQty;
          if (item.totalAmount !== undefined && Number(item.totalAmount) !== expectedItemTotal) {
            throw new SaleStockValidationError(
              'SALE_AMOUNT_MISMATCH',
              409,
              `商品 [${String(prod.name || productId)}] 小計金額不符 (應為 $${expectedItemTotal}，傳入 $${item.totalAmount})`,
              { saleId: sale.id, productId, expectedItemTotal, actualItemTotal: item.totalAmount }
            );
          }
          if (item.subtotal !== undefined && Number(item.subtotal) !== expectedItemTotal) {
            throw new SaleStockValidationError(
              'SALE_AMOUNT_MISMATCH',
              409,
              `商品 [${String(prod.name || productId)}] 小計金額不符 (應為 $${expectedItemTotal}，傳入 $${item.subtotal})`,
              { saleId: sale.id, productId, expectedItemTotal, actualSubtotal: item.subtotal }
            );
          }
          calculatedSubtotal += expectedItemTotal;
        } else {
          allItemsHaveAuthoritativePrice = false;
        }

        const expectedTickets = isBook ? rawQty * perBook : rawQty;
        if (!Number.isSafeInteger(expectedTickets) || expectedTickets <= 0) {
          throw new SaleStockValidationError(
            'INVALID_STOCK_INPUT',
            400,
            `銷售應扣張數計算溢位或無效 (${productId})`,
            { saleId: sale.id, productId, expectedTickets }
          );
        }

        const groupKey = `${productId}::${stockKey}`;
        expectedMap.set(groupKey, (expectedMap.get(groupKey) || 0) + expectedTickets);
      }

      // P0-03: 銷售總額、折讓、兌獎折抵與實收淨額校驗
      const discountRaw = sale.discountAmount !== undefined ? Number(sale.discountAmount) : 0;
      if (!Number.isFinite(discountRaw) || discountRaw < 0 || !Number.isInteger(discountRaw)) {
        throw new SaleStockValidationError(
          'SALE_AMOUNT_MISMATCH',
          409,
          `折讓金額無效 (${String(sale.discountAmount)})`,
          { saleId: sale.id, discountAmount: sale.discountAmount }
        );
      }
      if (hasAnyPricedItem && allItemsHaveAuthoritativePrice) {
        if (discountRaw > calculatedSubtotal) {
          throw new SaleStockValidationError(
            'SALE_AMOUNT_MISMATCH',
            409,
            `折讓金額 ($${discountRaw}) 不可超過商品小計 ($${calculatedSubtotal})`,
            { saleId: sale.id, discountAmount: discountRaw, calculatedSubtotal }
          );
        }
        const expectedGrandTotal = Math.max(0, calculatedSubtotal - discountRaw);
        if (sale.subtotalAmount !== undefined && Number(sale.subtotalAmount) !== calculatedSubtotal) {
          throw new SaleStockValidationError(
            'SALE_AMOUNT_MISMATCH',
            409,
            `銷售小計不符 (應為 $${calculatedSubtotal}，傳入 $${sale.subtotalAmount})`,
            { saleId: sale.id, expectedSubtotal: calculatedSubtotal, actualSubtotal: sale.subtotalAmount }
          );
        }
        if (sale.totalAmount !== undefined && Number(sale.totalAmount) !== expectedGrandTotal) {
          throw new SaleStockValidationError(
            'SALE_AMOUNT_MISMATCH',
            409,
            `銷售總金額不符 (應為 $${expectedGrandTotal}，傳入 $${sale.totalAmount})`,
            { saleId: sale.id, expectedGrandTotal, actualTotalAmount: sale.totalAmount }
          );
        }
      } else if (sale.totalAmount !== undefined) {
        const totalNum = Number(sale.totalAmount);
        if (!Number.isFinite(totalNum) || totalNum < 0) {
          throw new SaleStockValidationError(
            'SALE_AMOUNT_MISMATCH',
            409,
            `銷售總金額不可為負數或無效值 (${String(sale.totalAmount)})`,
            { saleId: sale.id, totalAmount: sale.totalAmount }
          );
        }
      }

      if (sale.prizeRedemptionAmount !== undefined && sale.prizeRedemptionAmount !== null) {
        const prizeNum = Number(sale.prizeRedemptionAmount);
        if (!Number.isFinite(prizeNum) || prizeNum < 0 || !Number.isInteger(prizeNum)) {
          throw new SaleStockValidationError(
            'SALE_AMOUNT_MISMATCH',
            409,
            `中獎兌獎折抵金額無效 (${String(sale.prizeRedemptionAmount)})`,
            { saleId: sale.id, prizeRedemptionAmount: sale.prizeRedemptionAmount }
          );
        }
        if (sale.netCashAmount !== undefined && sale.totalAmount !== undefined) {
          const expectedNet = Number(sale.totalAmount) - prizeNum;
          if (Number(sale.netCashAmount) !== expectedNet) {
            throw new SaleStockValidationError(
              'SALE_AMOUNT_MISMATCH',
              409,
              `實收現金淨額不符 (應為 $${expectedNet}，傳入 $${sale.netCashAmount})`,
              { saleId: sale.id, expectedNet, actualNet: sale.netCashAmount }
            );
          }
        }
      }
    } else if (sale.qty !== undefined || sale.quantity !== undefined) {
      hasSimplifiedQtySale = true;
      const rawQty = Number(sale.qty ?? sale.quantity);
      if (!Number.isSafeInteger(rawQty) || rawQty <= 0) {
        throw new SaleStockValidationError(
          'INVALID_STOCK_INPUT',
          400,
          '簡化銷售單數量必須為正安全整數',
          { saleId: sale.id, qty: rawQty }
        );
      }
      simplifiedQtyExpectedTotal += rawQty;
    }
  }

  // 若無任何含明細或數量的新銷售單（例如僅為延遲探測之極簡無明細紀錄），則無需核對
  if (!hasStructuredItemsSale && !hasSimplifiedQtySale) {
    return emptyResult;
  }

  // 合併傳入之 stockDeltas（先依 productId + stockKey 歸併，再以主檔 ticketsPerBook 換算成張數）
  const deltas = Array.isArray(params.stockDeltas) ? params.stockDeltas : [];
  const aggDeltaByKey = new Map<string, { productId: string; stockKey: string; dBooks: number; dLoose: number }>();

  for (const d of deltas) {
    if (!d || typeof d !== 'object') {
      throw new SaleStockValidationError('INVALID_STOCK_INPUT', 400, '庫存異動格式無效');
    }
    const productId = typeof d.productId === 'string' ? d.productId.trim() : '';
    const stockKey = typeof d.stockKey === 'string' ? d.stockKey.trim() : '';
    if (!productId || !isValidStockKey(stockKey)) {
      throw new SaleStockValidationError('INVALID_STOCK_INPUT', 400, '庫存異動缺少有效商品或門市庫存別', {
        productId,
        stockKey
      });
    }
    const dBooks = Number(d.dBooks ?? 0);
    const dLoose = Number(d.dLoose ?? 0);
    if (!Number.isSafeInteger(dBooks) || !Number.isSafeInteger(dLoose)) {
      throw new SaleStockValidationError('INVALID_STOCK_INPUT', 400, '庫存變動量必須為安全整數', {
        productId,
        stockKey,
        dBooks,
        dLoose
      });
    }
    const groupKey = `${productId}::${stockKey}`;
    const prev = aggDeltaByKey.get(groupKey) || { productId, stockKey, dBooks: 0, dLoose: 0 };
    prev.dBooks += dBooks;
    prev.dLoose += dLoose;
    aggDeltaByKey.set(groupKey, prev);
  }

  const actualMap = new Map<string, number>();
  let totalActualDeducted = 0;

  for (const [groupKey, agg] of aggDeltaByKey.entries()) {
    const prod = productById.get(agg.productId);
    if (!prod) {
      throw new SaleStockValidationError(
        'PRODUCT_NOT_FOUND',
        404,
        `找不到扣庫對應之商品主檔 (${agg.productId})`,
        { productId: agg.productId }
      );
    }
    const perBook = resolveAuthoritativePerBook(prod);
    const actualDeducted = -(agg.dBooks * perBook + agg.dLoose);
    if (!Number.isSafeInteger(actualDeducted)) {
      throw new SaleStockValidationError('INVALID_STOCK_INPUT', 400, '實際扣庫張數計算溢位', {
        groupKey,
        dBooks: agg.dBooks,
        dLoose: agg.dLoose,
        perBook
      });
    }
    if (actualDeducted !== 0 || expectedMap.has(groupKey)) {
      actualMap.set(groupKey, actualDeducted);
      totalActualDeducted += actualDeducted;
    }
  }

  const expectedObj = Object.fromEntries(expectedMap.entries());
  const actualObj = Object.fromEntries(actualMap.entries());

  if (hasStructuredItemsSale && !hasSimplifiedQtySale) {
    // 嚴格比對完整鍵集合（防止兩商品錯扣但總量相同、缺漏 stockDeltas、或多扣未列品項）
    if (expectedMap.size !== actualMap.size) {
      throw new SaleStockValidationError(
        'SALE_STOCK_MISMATCH',
        409,
        '銷售與扣庫數量不符',
        {
          reason: 'key_set_mismatch',
          expectedByKey: expectedObj,
          actualByKey: actualObj
        }
      );
    }
    for (const [key, expected] of expectedMap.entries()) {
      const actual = actualMap.get(key);
      if (
        actual === undefined ||
        !Number.isSafeInteger(expected) ||
        !Number.isSafeInteger(actual) ||
        expected <= 0 ||
        actual !== expected
      ) {
        throw new SaleStockValidationError(
          'SALE_STOCK_MISMATCH',
          409,
          '銷售與扣庫數量不符',
          {
            reason: 'quantity_mismatch',
            key,
            expected,
            actual,
            expectedByKey: expectedObj,
            actualByKey: actualObj
          }
        );
      }
    }
  } else if (hasSimplifiedQtySale && !hasStructuredItemsSale) {
    if (
      !Number.isSafeInteger(totalActualDeducted) ||
      totalActualDeducted <= 0 ||
      totalActualDeducted !== simplifiedQtyExpectedTotal
    ) {
      throw new SaleStockValidationError(
        'SALE_STOCK_MISMATCH',
        409,
        '銷售與扣庫數量不符',
        {
          reason: 'simplified_qty_mismatch',
          expectedTotal: simplifiedQtyExpectedTotal,
          actualTotal: totalActualDeducted,
          actualByKey: actualObj
        }
      );
    }
  } else {
    // 混合結構化明細與簡化數量時，確認總扣庫量涵蓋兩者且結構化明細每一鍵皆不低於預期
    let structuredTotal = 0;
    for (const [key, expected] of expectedMap.entries()) {
      structuredTotal += expected;
      const actual = actualMap.get(key);
      if (actual === undefined || actual < expected) {
        throw new SaleStockValidationError(
          'SALE_STOCK_MISMATCH',
          409,
          '銷售與扣庫數量不符',
          { expectedByKey: expectedObj, actualByKey: actualObj }
        );
      }
    }
    if (totalActualDeducted !== structuredTotal + simplifiedQtyExpectedTotal) {
      throw new SaleStockValidationError(
        'SALE_STOCK_MISMATCH',
        409,
        '銷售與扣庫數量不符',
        {
          expectedTotal: structuredTotal + simplifiedQtyExpectedTotal,
          actualTotal: totalActualDeducted
        }
      );
    }
  }

  return {
    checkedNewSaleIds,
    expectedByKey: expectedObj,
    actualByKey: actualObj
  };
}

function normalizeTicketSerial(raw: unknown): string {
  return String(raw || '').trim().toUpperCase();
}

function extractSaleTicketSerials(sale: any): string[] {
  if (!sale || typeof sale !== 'object') return [];
  const out: string[] = [];
  if (Array.isArray(sale.ticketSerials)) {
    for (const s of sale.ticketSerials) {
      const n = normalizeTicketSerial(s);
      if (n) out.push(n);
    }
  }
  if (Array.isArray(sale.items)) {
    for (const item of sale.items) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.ticketSerial === 'string') {
        const n = normalizeTicketSerial(item.ticketSerial);
        if (n) out.push(n);
      }
      if (Array.isArray(item.ticketSerials)) {
        for (const s of item.ticketSerials) {
          const n = normalizeTicketSerial(s);
          if (n) out.push(n);
        }
      }
    }
  }
  return Array.from(new Set(out));
}

/**
 * P0-03 #9: 禁止重複銷售相同票號（前後端共用規則）
 */
export function validateNoDuplicateSoldTickets(params: {
  incomingSoldTickets?: any[];
  existingSoldTickets?: any[];
  incomingSales?: any[];
  existingSales?: any[];
  opType?: string;
}): void {
  const opType = String(params.opType || '').trim().toLowerCase();
  if (opType === 'void' || opType === 'revert' || opType === 'refund') return;

  const formatTicketOwner = (record: any, fallback: string) => {
    const rawSale = String(record?.saleId || record?.saleNo || fallback).trim();
    const st = String(record?.storeId || '').trim();
    return st && rawSale ? `${st}::${rawSale}` : rawSale;
  };

  const existingTicketOwner = new Map<string, string>();
  for (const st of Array.isArray(params.existingSoldTickets) ? params.existingSoldTickets : []) {
    if (!st || typeof st !== 'object') continue;
    if (st.status === 'voided' || st.voided === true) continue;
    const serial = normalizeTicketSerial(st.serial || st.ticketSerial || st.id);
    if (serial) {
      existingTicketOwner.set(serial, formatTicketOwner(st, 'existing'));
    }
  }
  for (const s of Array.isArray(params.existingSales) ? params.existingSales : []) {
    if (!s || typeof s !== 'object') continue;
    const st = String(s.status || 'completed').toLowerCase();
    if (st === 'voided' || st === 'refunded' || st === 'cancelled') continue;
    const owner = formatTicketOwner({ saleId: s.id || s.saleNo, storeId: s.storeId }, 'existing');
    for (const serial of extractSaleTicketSerials(s)) {
      if (!existingTicketOwner.has(serial)) {
        existingTicketOwner.set(serial, owner);
      }
    }
  }

  const seenInBatch = new Map<string, string>();

  for (const st of Array.isArray(params.incomingSoldTickets) ? params.incomingSoldTickets : []) {
    if (!st || typeof st !== 'object') continue;
    const serial = normalizeTicketSerial(st.serial || st.ticketSerial || st.id);
    if (!serial) continue;
    const owner = formatTicketOwner(st, '');
    const existingOwner = existingTicketOwner.get(serial);
    if (existingOwner && existingOwner !== owner) {
      throw new SaleStockValidationError(
        'DUPLICATE_TICKET_SOLD',
        409,
        `票號 [${serial}] 已於單據 ${existingOwner} 售出，禁止重複銷售相同票號`,
        { serial, existingSaleId: existingOwner, incomingSaleId: owner }
      );
    }
    const batchOwner = seenInBatch.get(serial);
    if (batchOwner && batchOwner !== owner) {
      throw new SaleStockValidationError(
        'DUPLICATE_TICKET_SOLD',
        409,
        `同一交易批次中票號 [${serial}] 重複出現，禁止重複銷售`,
        { serial, firstSaleId: batchOwner, duplicateSaleId: owner }
      );
    }
    seenInBatch.set(serial, owner || '__batch__');
  }

  for (const s of Array.isArray(params.incomingSales) ? params.incomingSales : []) {
    if (!s || typeof s !== 'object') continue;
    const st = String(s.status || 'completed').toLowerCase();
    if (st === 'voided' || st === 'refunded' || st === 'cancelled') continue;
    const owner = formatTicketOwner({ saleId: s.id || s.saleNo, storeId: s.storeId }, '');
    for (const serial of extractSaleTicketSerials(s)) {
      const existingOwner = existingTicketOwner.get(serial);
      if (existingOwner && existingOwner !== owner) {
        throw new SaleStockValidationError(
          'DUPLICATE_TICKET_SOLD',
          409,
          `票號 [${serial}] 已於單據 ${existingOwner} 售出，禁止重複銷售相同票號`,
          { serial, existingSaleId: existingOwner, incomingSaleId: owner }
        );
      }
      const batchOwner = seenInBatch.get(serial);
      if (batchOwner && batchOwner !== owner) {
        throw new SaleStockValidationError(
          'DUPLICATE_TICKET_SOLD',
          409,
          `同一交易批次中票號 [${serial}] 重複出現，禁止重複銷售`,
          { serial, firstSaleId: batchOwner, duplicateSaleId: owner }
        );
      }
      seenInBatch.set(serial, owner || '__batch__');
    }
  }
}

/**
 * P0-03 #15: 禁止重複沖正、退貨或作廢而重複回補庫存
 */
export function validateNoDuplicateVoidOrRevert(params: {
  incomingSales?: any[];
  existingSales?: any[];
  opType?: string;
  stockDeltas?: StockDeltaLike[];
}): void {
  const incomingSales = Array.isArray(params.incomingSales) ? params.incomingSales : [];
  const existingSales = Array.isArray(params.existingSales) ? params.existingSales : [];
  if (incomingSales.length === 0 || existingSales.length === 0) return;

  const hasPositiveRestock = (Array.isArray(params.stockDeltas) ? params.stockDeltas : []).some(
    d => d && (Number(d.dBooks || 0) > 0 || Number(d.dLoose || 0) > 0)
  );
  if (!hasPositiveRestock) return;

  const existingMap = new Map<string, any>();
  for (const s of existingSales) {
    if (s && s.id) {
      existingMap.set(buildScopedSaleIdentityKey(s), s);
      if (!s.storeId) existingMap.set(String(s.id), s);
    }
  }

  const opType = String(params.opType || '').trim().toLowerCase();
  for (const inc of incomingSales) {
    if (!inc || !inc.id) continue;
    const prev = existingMap.get(buildScopedSaleIdentityKey(inc)) || (!inc.storeId ? existingMap.get(String(inc.id)) : undefined);
    if (!prev) continue;
    const prevStatus = String(prev.status || 'completed').toLowerCase();
    const incStatus = String(inc.status || prevStatus).toLowerCase();
    const isVoidLike =
      incStatus === 'voided' ||
      incStatus === 'refunded' ||
      incStatus === 'cancelled' ||
      opType === 'void' ||
      opType === 'revert' ||
      opType === 'refund';
    if (
      isVoidLike &&
      (prevStatus === 'voided' || prevStatus === 'refunded' || prevStatus === 'cancelled')
    ) {
      throw new SaleStockValidationError(
        'ALREADY_VOIDED_OR_REVERTED',
        409,
        `銷售單 [${String(prev.saleNo || prev.id)}] 已處於 ${prevStatus} 狀態，禁止重複沖正／作廢回補庫存`,
        { saleId: String(inc.id), previousStatus: prevStatus, incomingStatus: incStatus }
      );
    }
  }
}

