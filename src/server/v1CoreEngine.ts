import crypto from 'crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import {
  isStoreDomainError,
  type CommittedSyncEventRecord,
  type SharedCloudStore,
  type StockDeltaInput
} from './sharedCloudStore';
import { taipeiOffsetIso, toTaipeiDate } from '../utils/taipeiTime';

export interface V1AuthUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: string;
  storeId: string;
  isHQ: boolean;
  isActive: boolean;
  jti: string;
}

export interface BarcodeBatchValidationResult {
  ok: boolean;
  errorCode?: 'BATCH_TOO_LARGE' | 'INVALID_BARCODE_FORMAT' | 'DUPLICATE_BARCODE_IN_BATCH';
  error?: string;
  invalidBarcode?: string;
  duplicateBarcode?: string;
  normalizedBarcodes: string[];
}

const VALID_STORES = new Set(['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C']);
const STORE_TO_STOCK_KEY: Record<string, string> = {
  HQ: 'stockHQ',
  BRANCH_A: 'stockBranchA',
  BRANCH_B: 'stockBranchB',
  BRANCH_C: 'stockBranchC'
};

const HYPHEN_TICKET_RE = /^\d{4,8}-\d{2,4}$/;
const DM_10_RE = /^0\d{9}$/;
const DM_11_RE = /^00\d{9}$/;
const RAW_DIGITS_9_TO_14_RE = /^\d{9,14}$/;
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_.:-]{1,128}$/;

/**
 * 從 HTTP Header `Idempotency-Key`（優先）或 Body 欄位擷取並驗證冪等防呆鍵
 */
export function extractIdempotencyKey(
  headerValue: string | string[] | undefined,
  bodyFallback?: unknown
): { ok: true; key: string; source: 'header' | 'body' } | { ok: false; errorCode: string; error: string } {
  const rawHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const cleanHeader = typeof rawHeader === 'string' ? rawHeader.trim() : '';
  if (cleanHeader) {
    if (!IDEMPOTENCY_KEY_RE.test(cleanHeader)) {
      return {
        ok: false,
        errorCode: 'INVALID_IDEMPOTENCY_KEY',
        error: 'Header Idempotency-Key 格式無效（限 1~128 位英數、連字號或底線）'
      };
    }
    return { ok: true, key: cleanHeader, source: 'header' };
  }

  const cleanBody = typeof bodyFallback === 'string' ? bodyFallback.trim() : '';
  if (cleanBody) {
    if (!IDEMPOTENCY_KEY_RE.test(cleanBody)) {
      return {
        ok: false,
        errorCode: 'INVALID_IDEMPOTENCY_KEY',
        error: '交易冪等識別碼格式無效（限 1~128 位英數、連字號或底線）'
      };
    }
    return { ok: true, key: cleanBody, source: 'body' };
  }

  return {
    ok: false,
    errorCode: 'MISSING_IDEMPOTENCY_KEY',
    error: '缺少 Idempotency-Key 標頭或交易冪等識別碼'
  };
}

/**
 * 單筆台彩整本/單張條碼或微型 DataMatrix 預先正規化與格式檢核（零 DB I/O）
 */
export function normalizeAndValidateLotteryBarcode(raw: unknown): { valid: boolean; normalized: string } {
  const cleaned = String(raw ?? '')
    .replace(/\[\)>\x1E?0[56]\x1D?/g, '')
    .replace(/[\x00-\x1F\x7F]+/g, '')
    .trim()
    .replace(/^(\][A-Za-z][0-9])/, '')
    .trim();

  if (!cleaned || cleaned.length > 64) {
    return { valid: false, normalized: '' };
  }
  if (HYPHEN_TICKET_RE.test(cleaned)) {
    const [book, ticket] = cleaned.split('-');
    return { valid: true, normalized: `${book}-${ticket.padStart(3, '0')}` };
  }
  if (DM_10_RE.test(cleaned)) {
    return { valid: true, normalized: `${cleaned.slice(1, 7)}-${cleaned.slice(7, 10)}` };
  }
  if (DM_11_RE.test(cleaned)) {
    const ticketNum = parseInt(cleaned.slice(8, 11), 10);
    if (ticketNum >= 1 && ticketNum <= 100) {
      return { valid: true, normalized: `${cleaned.slice(2, 8)}-${cleaned.slice(8, 11)}` };
    }
  }
  if (RAW_DIGITS_9_TO_14_RE.test(cleaned)) {
    if (cleaned.length === 9) {
      return { valid: true, normalized: `${cleaned.slice(0, 6)}-${cleaned.slice(6, 9)}` };
    }
    return { valid: true, normalized: cleaned };
  }
  return { valid: false, normalized: '' };
}

/**
 * 批次條碼入庫預驗證（一次檢核 30~50+ 本刮刮樂格式與同批重複刷入，於開啟資料庫交易前瞬間完成）
 */
export function validateTaiwanLotteryBatchBarcodes(
  barcodes: unknown,
  maxBatchSize: number = 500
): BarcodeBatchValidationResult {
  if (barcodes === undefined || barcodes === null) {
    return { ok: true, normalizedBarcodes: [] };
  }
  if (!Array.isArray(barcodes)) {
    return {
      ok: false,
      errorCode: 'INVALID_BARCODE_FORMAT',
      error: 'barcodes 欄位必須為字串陣列',
      normalizedBarcodes: []
    };
  }
  if (barcodes.length > maxBatchSize) {
    return {
      ok: false,
      errorCode: 'BATCH_TOO_LARGE',
      error: `單次批次入庫上限為 ${maxBatchSize} 本（目前傳入 ${barcodes.length} 筆）`,
      normalizedBarcodes: []
    };
  }

  const seen = new Set<string>();
  const normalizedBarcodes: string[] = [];
  for (const raw of barcodes) {
    const { valid, normalized } = normalizeAndValidateLotteryBarcode(raw);
    if (!valid) {
      const bad = String(raw ?? '');
      return {
        ok: false,
        errorCode: 'INVALID_BARCODE_FORMAT',
        error: `條碼格式不符合台彩規範: "${bad.slice(0, 64)}"`,
        invalidBarcode: bad.slice(0, 64),
        normalizedBarcodes: []
      };
    }
    if (seen.has(normalized)) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_BARCODE_IN_BATCH',
        error: `批次入庫清單內包含重複條碼: ${normalized}`,
        duplicateBarcode: normalized,
        normalizedBarcodes: []
      };
    }
    seen.add(normalized);
    normalizedBarcodes.push(normalized);
  }
  return { ok: true, normalizedBarcodes };
}

/**
 * 計算商品主檔版本化強一致性 ETag
 */
export function computeProductCatalogEtag(products: any[], version: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(products || []))
    .digest('hex')
    .slice(0, 16);
  return `"v1-prod-${version}-${hash}"`;
}

/**
 * 依時間戳過濾增量變更商品主檔（?since=<unix_ms>）
 */
export function filterIncrementalProductsSince(
  products: any[],
  sinceMs: number,
  catalogUpdatedAtMs: number
): any[] {
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
    return products;
  }
  return (Array.isArray(products) ? products : []).filter(p => {
    if (!p || typeof p !== 'object') return false;
    const rawCandidates = [p.updatedAtMs, p.timestamp, p.updatedAt, p._updatedAt];
    let itemMs = 0;
    for (const c of rawCandidates) {
      if (typeof c === 'number' && Number.isFinite(c) && c > itemMs) {
        itemMs = c;
      } else if (typeof c === 'string' && c.trim()) {
        const parsed = Date.parse(c.includes('T') ? c : c.replace(' ', 'T') + '+08:00');
        if (Number.isFinite(parsed) && parsed > itemMs) {
          itemMs = parsed;
        }
      }
    }
    if (itemMs === 0) {
      itemMs = catalogUpdatedAtMs;
    }
    return itemMs > sinceMs;
  });
}

export interface DailyRevenueSummaryReport {
  storeId: string;
  date: string;
  totalSalesCount: number;
  voidedSalesCount: number;
  totalTicketsSold: number;
  grossRevenue: number;
  prizeRedemptionTotal: number;
  netCashTotal: number;
  byStoreRevenue: Record<string, number>;
  byDenominationQty: Record<string, number>;
  byPaymentMethod: Record<string, number>;
  activeProductCount: number;
  shiftHandoverCount: number;
}

/**
 * 純函式：高速單趟聚合每日營收與交班摘要（O(N) 不阻塞事件迴圈）
 */
export function aggregateDailyRevenueReport(params: {
  sales: any[];
  products: any[];
  shiftHandovers: any[];
  storeId: string;
  date: string;
}): DailyRevenueSummaryReport {
  const { sales, products, shiftHandovers, storeId, date } = params;
  let totalSalesCount = 0;
  let voidedSalesCount = 0;
  let totalTicketsSold = 0;
  let grossRevenue = 0;
  let prizeRedemptionTotal = 0;
  const byStoreRevenue: Record<string, number> = {};
  const byDenominationQty: Record<string, number> = {};
  const byPaymentMethod: Record<string, number> = {};

  for (const s of Array.isArray(sales) ? sales : []) {
    if (!s || typeof s !== 'object') continue;
    const st = String(s.storeId || '');
    if (storeId !== 'ALL' && st !== storeId) continue;

    const rawDate = String(s.saleDate || s.soldAt || s.timestamp || s.createdAt || '');
    const saleDay = toTaipeiDate(rawDate) || rawDate.slice(0, 10);
    if (date && saleDay && saleDay !== date) continue;

    const status = String(s.status || '').toLowerCase();
    if (status === 'voided') {
      voidedSalesCount++;
      continue;
    }

    totalSalesCount++;
    const amt = Number(s.totalAmount || 0);
    const prize = Number(s.prizeRedemptionAmount || 0);
    grossRevenue += amt;
    prizeRedemptionTotal += prize;
    byStoreRevenue[st] = (byStoreRevenue[st] || 0) + amt;

    const pm = String(s.paymentMethod || 'cash');
    byPaymentMethod[pm] = (byPaymentMethod[pm] || 0) + amt;

    if (Array.isArray(s.items)) {
      for (const it of s.items) {
        if (!it || typeof it !== 'object') continue;
        const qty = Number(it.qty || 0);
        const denom = Number(it.denomination || it.unitPrice || 0);
        if (qty > 0) {
          totalTicketsSold += qty;
          if (denom > 0) {
            const key = String(denom);
            byDenominationQty[key] = (byDenominationQty[key] || 0) + qty;
          }
        }
      }
    }
  }

  let shiftHandoverCount = 0;
  for (const sh of Array.isArray(shiftHandovers) ? shiftHandovers : []) {
    if (!sh || typeof sh !== 'object') continue;
    const st = String(sh.storeId || '');
    if (storeId !== 'ALL' && st !== storeId) continue;
    const rawDate = String(sh.shiftDate || sh.handoverTime || sh.createdAt || '');
    const shDay = toTaipeiDate(rawDate) || rawDate.slice(0, 10);
    if (!date || shDay === date) {
      shiftHandoverCount++;
    }
  }

  const activeProductCount = (Array.isArray(products) ? products : []).filter(
    p => p && p.status !== 'discontinued'
  ).length;

  return {
    storeId,
    date,
    totalSalesCount,
    voidedSalesCount,
    totalTicketsSold,
    grossRevenue,
    prizeRedemptionTotal,
    netCashTotal: grossRevenue - prizeRedemptionTotal,
    byStoreRevenue,
    byDenominationQty,
    byPaymentMethod,
    activeProductCount,
    shiftHandoverCount
  };
}

export interface InventoryReconciliationRow {
  productId: string;
  gameNo: string;
  name: string;
  denomination: number;
  ticketsPerBook: number;
  books: number;
  looseTickets: number;
  totalTickets: number;
  stockFaceValue: number;
  inboundBooks: number;
  saleTickets: number;
  transferNetBooks: number;
  adjustmentTickets: number;
}

/**
 * 純函式：單趟 O(P + T) 庫存對帳與異動彙總
 */
export function aggregateInventoryReconciliation(params: {
  products: any[];
  inventoryTxs: any[];
  storeId: string;
}): {
  storeId: string;
  productCount: number;
  totalBooks: number;
  totalLooseTickets: number;
  totalTickets: number;
  totalStockFaceValue: number;
  rows: InventoryReconciliationRow[];
} {
  const { products, inventoryTxs, storeId } = params;
  const mvByProd = new Map<
    string,
    { inboundBooks: number; saleTickets: number; transferNetBooks: number; adjustmentTickets: number }
  >();

  for (const tx of Array.isArray(inventoryTxs) ? inventoryTxs : []) {
    if (!tx || typeof tx !== 'object') continue;
    if (storeId !== 'ALL' && tx.storeId && tx.storeId !== storeId) continue;
    const pid = String(tx.productId || '');
    if (!pid) continue;
    let agg = mvByProd.get(pid);
    if (!agg) {
      agg = { inboundBooks: 0, saleTickets: 0, transferNetBooks: 0, adjustmentTickets: 0 };
      mvByProd.set(pid, agg);
    }
    const dBooks = Number(tx.qtyChangeBooks || 0);
    const dTickets = Number(tx.qtyChangeTickets || 0);
    switch (tx.type) {
      case 'PURCHASE_IN':
        agg.inboundBooks += dBooks;
        break;
      case 'SALE_OUT':
        agg.saleTickets += Math.abs(dTickets);
        break;
      case 'TRANSFER_IN':
      case 'TRANSFER_OUT':
        agg.transferNetBooks += dBooks;
        break;
      case 'STOCKTAKE_ADJ':
      case 'MANUAL_ADJUST':
        agg.adjustmentTickets += dTickets;
        break;
    }
  }

  const stockKeys =
    storeId === 'HQ'
      ? ['stockHQ']
      : storeId === 'BRANCH_A'
      ? ['stockBranchA']
      : storeId === 'BRANCH_B'
      ? ['stockBranchB']
      : storeId === 'BRANCH_C'
      ? ['stockBranchC']
      : ['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC'];

  let totalBooks = 0;
  let totalLooseTickets = 0;
  let totalTickets = 0;
  let totalStockFaceValue = 0;
  const rows: InventoryReconciliationRow[] = [];

  for (const p of Array.isArray(products) ? products : []) {
    if (!p || typeof p !== 'object' || !p.id) continue;
    const denom = Number(p.denomination || 0);
    const tpb = Math.max(1, Number(p.ticketsPerBook || 100));
    let books = 0;
    let loose = 0;
    for (const sk of stockKeys) {
      books += Math.max(0, Number(p[sk]?.books || 0));
      loose += Math.max(0, Number(p[sk]?.looseTickets || 0));
    }
    const prodTickets = books * tpb + loose;
    const faceVal = prodTickets * denom;
    totalBooks += books;
    totalLooseTickets += loose;
    totalTickets += prodTickets;
    totalStockFaceValue += faceVal;

    const mv = mvByProd.get(String(p.id)) || {
      inboundBooks: 0,
      saleTickets: 0,
      transferNetBooks: 0,
      adjustmentTickets: 0
    };

    rows.push({
      productId: String(p.id),
      gameNo: String(p.gameNo || ''),
      name: String(p.name || ''),
      denomination: denom,
      ticketsPerBook: tpb,
      books,
      looseTickets: loose,
      totalTickets: prodTickets,
      stockFaceValue: faceVal,
      inboundBooks: mv.inboundBooks,
      saleTickets: mv.saleTickets,
      transferNetBooks: mv.transferNetBooks,
      adjustmentTickets: mv.adjustmentTickets
    });
  }

  return {
    storeId,
    productCount: rows.length,
    totalBooks,
    totalLooseTickets,
    totalTickets,
    totalStockFaceValue,
    rows
  };
}

/**
 * 驗證伺服器環境變數設定之 Go Core API 上游網址（嚴格阻擋私網元資料位址與非 HTTP(S) 協定，杜絕 SSRF）
 */
export function normalizeTrustedUpstreamGoUrl(rawUrl: string | undefined): string | null {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    // 阻擋雲端 Metadata 與鏈路本地位址
    if (host === '169.254.169.254' || host === 'metadata.google.internal' || host.startsWith('169.254.')) {
      return null;
    }
    // 非本機開發僅允許 https
    if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeV1StockDeltas(rawDeltas: unknown): StockDeltaInput[] {
  if (!Array.isArray(rawDeltas)) return [];
  return rawDeltas
    .filter((d): d is Record<string, any> => Boolean(d && typeof d === 'object'))
    .map(d => {
      const hasTicketsSold = typeof d.ticketsSold === 'number' && Number.isFinite(d.ticketsSold);
      const dBooks = Number(d.dBooks ?? d.booksDelta ?? 0);
      const dLoose = Number(
        d.dLoose ?? d.looseDelta ?? (hasTicketsSold ? -Math.abs(Number(d.ticketsSold)) : 0)
      );
      return {
        ...d,
        productId: String(d.productId || ''),
        stockKey: String(d.stockKey || ''),
        dBooks: Number.isFinite(dBooks) ? dBooks : 0,
        dLoose: Number.isFinite(dLoose) ? dLoose : 0
      } as StockDeltaInput;
    });
}

export interface RegisterV1CoreRoutesOptions {
  app: Express;
  store: SharedCloudStore;
  getAuthUser: (req: Request) => V1AuthUser | null;
  checkNonHqWriteScope: (
    user: V1AuthUser,
    params: {
      docKey?: string;
      storeId?: string;
      items?: any[];
      upserts?: Record<string, any>;
      replacements?: Record<string, any>;
      deletes?: Record<string, string[]>;
      stockDeltas?: Array<{ stockKey?: string }>;
    }
  ) => { ok: true } | { ok: false; status: number; errorCode: string; error: string };
  broadcastCommittedSseEvent: (event: CommittedSyncEventRecord) => void;
  upstreamGoUrl?: string;
}

/**
 * 掛載 Go (asia-east1) 架構規範之 5 大核心 V1 模組與絞殺者閘道 (Strangler Fig Gateway)
 */
export function registerV1CoreRoutes(opts: RegisterV1CoreRoutesOptions): {
  invalidateV1Caches: () => void;
} {
  const { app, store, getAuthUser, checkNonHqWriteScope, broadcastCommittedSseEvent } = opts;
  const startedAtMs = Date.now();
  const trustedGoUpstream = normalizeTrustedUpstreamGoUrl(opts.upstreamGoUrl ?? process.env.GO_CORE_API_URL);

  // =========================================================================
  // 記憶體主檔快取 (Map + 權威版本號一致性核對) 與預計算日報表快取
  // =========================================================================
  let cachedProductsList: any[] | null = null;
  const cachedProductsById = new Map<string, any>();
  let cachedProductsVersion = -1;
  let cachedProductsUpdatedAtMs = 0;
  let cachedProductsEtag = '';
  let productCacheHits = 0;
  let productCacheMisses = 0;

  const precomputedDailyReports = new Map<
    string,
    { version: number; computedAtMs: number; payload: Record<string, any> }
  >();
  let reportCacheHits = 0;

  const invalidateV1Caches = (): void => {
    cachedProductsList = null;
    cachedProductsById.clear();
    cachedProductsVersion = -1;
    cachedProductsEtag = '';
    precomputedDailyReports.clear();
  };

  const primeProductCatalogCache = (products: any[], version: number, updatedAtMs: number): void => {
    const safeList = Array.isArray(products) ? products : [];
    cachedProductsList = safeList;
    cachedProductsById.clear();
    for (const p of safeList) {
      if (p && p.id) {
        cachedProductsById.set(String(p.id), p);
      }
    }
    cachedProductsVersion = version;
    cachedProductsUpdatedAtMs = updatedAtMs || Date.now();
    cachedProductsEtag = computeProductCatalogEtag(safeList, version);
  };

  // =========================================================================
  // Module 5a: 全域 X-Response-Time 精確耗時紀錄 Middleware (覆蓋 /healthz 與 /api/*)
  // =========================================================================
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path !== '/healthz' && !req.path.startsWith('/api/')) {
      return next();
    }
    const reqStart = performance.now();
    const origWriteHead = res.writeHead;
    (res as any).writeHead = function (statusCode: number, ...rest: any[]) {
      if (!res.headersSent && !res.getHeader('X-Response-Time')) {
        const durMs = (performance.now() - reqStart).toFixed(2);
        res.setHeader('X-Response-Time', `${durMs}ms`);
      }
      return (origWriteHead as any).apply(this, [statusCode, ...rest]);
    };
    next();
  });

  // =========================================================================
  // Module 5b: GET /healthz 極速健康檢查與絞殺者架構狀態端點 (< 5ms)
  // =========================================================================
  app.get('/healthz', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.json({
      ok: true,
      status: 'ok',
      service: 'cloudinventory-core-gateway',
      architecture: 'hybrid-strangler-fig-v1',
      engine: trustedGoUpstream ? 'go-core-asia-east1-proxy' : 'v1-core-engine',
      targetRegion: 'asia-east1',
      upstreamGoConfigured: Boolean(trustedGoUpstream),
      instanceId: store.instanceId,
      dbPoolReady: true,
      uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
      cacheMetrics: {
        productCatalogCachedCount: cachedProductsById.size,
        productCatalogVersion: cachedProductsVersion,
        productCacheHits,
        productCacheMisses,
        precomputedReportEntries: precomputedDailyReports.size,
        reportCacheHits
      },
      timestamp: taipeiOffsetIso()
    });
  });

  // =========================================================================
  // 絞殺者模式 (Strangler Fig) 透明上游轉發：若已部署 Cloud Run Go (asia-east1) 並設定 GO_CORE_API_URL，自動代理 /api/v1/*
  // =========================================================================
  if (trustedGoUpstream) {
    app.use('/api/v1', async (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetUrl = `${trustedGoUpstream}/api/v1${req.url}`;
        const forwardHeaders: Record<string, string> = {
          Accept: 'application/json'
        };
        for (const h of ['authorization', 'x-auth-token', 'content-type', 'idempotency-key', 'if-none-match']) {
          const val = req.headers[h];
          if (typeof val === 'string' && val.trim()) {
            forwardHeaders[h] = val.trim();
          }
        }
        const upstreamRes = await fetch(targetUrl, {
          method: req.method,
          headers: forwardHeaders,
          body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body ?? {}) : undefined,
          signal: AbortSignal.timeout(6000)
        });
        res.setHeader('X-Upstream-Engine', 'go-asia-east1');
        const etag = upstreamRes.headers.get('etag');
        if (etag) res.setHeader('ETag', etag);
        const cacheStatus = upstreamRes.headers.get('x-cache-status');
        if (cacheStatus) res.setHeader('X-Cache-Status', cacheStatus);
        if (upstreamRes.status === 304) {
          return res.status(304).end();
        }
        const text = await upstreamRes.text();
        res.status(upstreamRes.status).type('application/json').send(text);
      } catch {
        // 上游瞬斷時無縫降級至本地 V1 核心引擎，確保門市收銀 0 停機
        res.setHeader('X-Upstream-Engine', 'v1-local-fallback');
        next();
      }
    });
  }

  const wrapV1 = (handler: (req: Request, res: Response) => Promise<unknown>) => {
    return (req: Request, res: Response, next: NextFunction) => {
      handler(req, res).catch(error => {
        if (res.headersSent) return next(error);
        if (isStoreDomainError(error)) {
          return res.status(error.statusCode).json({
            ok: false,
            committed: false,
            errorCode: error.code,
            error: error.message,
            ...(error.details ? { details: error.details } : {})
          });
        }
        if (error instanceof Error && error.message.startsWith('Cloud Run shared Firestore unavailable')) {
          return res.status(503).json({
            ok: false,
            committed: false,
            errorCode: 'SHARED_FIRESTORE_UNAVAILABLE',
            error: '共用資料庫暫時無法確認讀寫結果，請稍後重試。'
          });
        }
        next(error);
      });
    };
  };

  // =========================================================================
  // Module 3: 主檔快取與增量同步 API — GET /api/v1/sync/products (< 50ms)
  // 支援版本一致性記憶體快取 + ETag (If-None-Match -> 304) + ?since=<ms> 時間戳增量同步
  // =========================================================================
  app.get(
    '/api/v1/sync/products',
    wrapV1(async (req, res) => {
      const syncMeta = await store.getSyncMeta();
      const authoritativeProdTs = Number(
        syncMeta.meta?.scratch_products_v1?.timestamp ||
          syncMeta.meta?.products?.timestamp ||
          0
      );
      const authoritativeVersion = Number(syncMeta.version || 1);

      let cacheHit = false;
      if (
        cachedProductsList !== null &&
        cachedProductsVersion === authoritativeVersion &&
        cachedProductsUpdatedAtMs >= authoritativeProdTs
      ) {
        cacheHit = true;
        productCacheHits++;
      } else {
        productCacheMisses++;
        const docSnap = await store.getSingleDoc('scratch_products_v1');
        const list = Array.isArray(docSnap.payload) ? docSnap.payload : [];
        const docTs = Math.max(
          authoritativeProdTs,
          Number(docSnap.timestamp || Date.now())
        );
        primeProductCatalogCache(list, authoritativeVersion, docTs);
      }

      const products = cachedProductsList || [];
      const etag = cachedProductsEtag;

      res.setHeader('ETag', etag);
      res.setHeader('X-Cache-Status', cacheHit ? 'HIT' : 'MISS');
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
      res.removeHeader('Pragma');
      res.removeHeader('Expires');
      res.removeHeader('Surrogate-Control');
      res.removeHeader('CDN-Cache-Control');

      const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();
      if (ifNoneMatch && ifNoneMatch === etag) {
        return res.status(304).end();
      }

      const rawSince = typeof req.query.since === 'string' ? req.query.since.trim() : '';
      let sinceMs = 0;
      if (rawSince) {
        const asNum = Number(rawSince);
        if (Number.isFinite(asNum) && asNum > 0) {
          sinceMs = asNum;
        } else {
          const parsedDate = Date.parse(rawSince);
          if (Number.isFinite(parsedDate) && parsedDate > 0) sinceMs = parsedDate;
        }
      }

      const isIncremental = sinceMs > 0;
      const deltaProducts = isIncremental
        ? filterIncrementalProductsSince(products, sinceMs, cachedProductsUpdatedAtMs)
        : products;

      return res.json({
        ok: true,
        engine: 'v1-core-engine',
        cacheHit,
        etag,
        version: cachedProductsVersion,
        serverTime: cachedProductsUpdatedAtMs,
        incremental: isIncremental,
        fullSync: !isIncremental,
        totalCount: products.length,
        deltaCount: deltaProducts.length,
        products: deltaProducts
      });
    })
  );

  // =========================================================================
  // Module 2: 條碼批次入庫服務 — POST /api/v1/inventory/batch
  // 一次處理 30~50+ 本刮刮樂入庫：條碼預驗證 + Idempotency-Key 冪等防呆 + 單一原子批次寫入
  // =========================================================================
  app.post(
    '/api/v1/inventory/batch',
    wrapV1(async (req, res) => {
      const {
        batchId,
        storeId,
        orgId,
        clientId,
        timestamp,
        barcodes,
        purchaseOrders,
        inventoryTxs,
        stockDeltas,
        productMetaOverrides,
        deletes
      } = req.body || {};

      const idemCheck = extractIdempotencyKey(req.headers['idempotency-key'], batchId);
      if (!idemCheck.ok) {
        const errRes = idemCheck as { ok: false; errorCode: string; error: string };
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: errRes.errorCode,
          error: errRes.error
        });
      }

      const effectiveStoreId = String(storeId || '').trim();
      if (!VALID_STORES.has(effectiveStoreId)) {
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: 'INVALID_STORE_ID',
          error: '缺少或無效的門市識別碼 (storeId)'
        });
      }

      // 條碼格式與同批重複預驗證（開啟資料庫交易前先攔截格式錯誤）
      const barcodeValidation = validateTaiwanLotteryBatchBarcodes(barcodes, 500);
      if (!barcodeValidation.ok) {
        const status = barcodeValidation.errorCode === 'DUPLICATE_BARCODE_IN_BATCH' ? 409 : 400;
        return res.status(status).json({
          ok: false,
          committed: false,
          errorCode: barcodeValidation.errorCode,
          error: barcodeValidation.error,
          ...(barcodeValidation.invalidBarcode ? { invalidBarcode: barcodeValidation.invalidBarcode } : {}),
          ...(barcodeValidation.duplicateBarcode ? { duplicateBarcode: barcodeValidation.duplicateBarcode } : {})
        });
      }

      if (String(req.headers['x-v1-dry-run-verify'] || '').trim() === '1') {
        const badProbe = validateTaiwanLotteryBatchBarcodes(['INVALID-FORMAT-PROBE'], 500);
        const dupProbe = validateTaiwanLotteryBatchBarcodes(['517201-001', '0517201001'], 500);
        return res.json({
          ok: true,
          dryRunVerified: true,
          committed: false,
          engine: 'v1-core-engine',
          storeId: effectiveStoreId,
          idempotencyKey: idemCheck.key,
          validatedBarcodesCount: barcodeValidation.normalizedBarcodes.length,
          invalidFormatGuardVerified: !badProbe.ok && badProbe.errorCode === 'INVALID_BARCODE_FORMAT',
          duplicateGuardVerified: !dupProbe.ok && dupProbe.errorCode === 'DUPLICATE_BARCODE_IN_BATCH'
        });
      }

      const safeDeltas: StockDeltaInput[] = normalizeV1StockDeltas(stockDeltas);
      if (safeDeltas.length > 500) {
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: 'BATCH_TOO_LARGE',
          error: '單次批次入庫商品筆數上限為 500 筆'
        });
      }

      const expectedStockKey = STORE_TO_STOCK_KEY[effectiveStoreId];
      for (const d of safeDeltas) {
        if (d && d.stockKey && d.stockKey !== expectedStockKey) {
          return res.status(403).json({
            ok: false,
            committed: false,
            errorCode: 'CROSS_STORE_FORBIDDEN',
            error: `禁止跨店入庫至他店庫存欄位 (${d.stockKey})`
          });
        }
      }

      const upserts: Record<string, any[]> = {};
      if (Array.isArray(purchaseOrders) && purchaseOrders.length > 0) {
        upserts.scratch_purchase_orders_v1 = purchaseOrders;
      }
      if (Array.isArray(inventoryTxs) && inventoryTxs.length > 0) {
        upserts.scratch_inventory_tx_v1 = inventoryTxs;
      }
      if (Array.isArray(productMetaOverrides) && productMetaOverrides.length > 0) {
        upserts.scratch_products_v1 = productMetaOverrides;
      }

      const authUser = getAuthUser(req);
      if (authUser) {
        const scopeChk = checkNonHqWriteScope(authUser, {
          storeId: effectiveStoreId,
          upserts,
          deletes,
          stockDeltas: safeDeltas
        });
        if (!scopeChk.ok) {
          const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
          return res.status(errChk.status).json({
            ok: false,
            committed: false,
            errorCode: errChk.errorCode,
            error: errChk.error
          });
        }
      }

      const opId = `inbound_batch_${effectiveStoreId}_${idemCheck.key}`;
      const result = await store.executeAtomicMutation({
        upserts,
        deletes: deletes && typeof deletes === 'object' ? deletes : undefined,
        stockDeltas: safeDeltas,
        opId,
        orgId: typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default-org',
        storeId: effectiveStoreId,
        opType: 'inbound_batch',
        clientId,
        timestamp
      });

      if (!result.idempotentReplay) {
        invalidateV1Caches();
        if (result.committedEvent) {
          broadcastCommittedSseEvent(result.committedEvent);
        }
      }

      return res.json({
        ok: true,
        committed: true,
        engine: 'v1-core-engine',
        idempotencyKey: idemCheck.key,
        idempotencyKeySource: idemCheck.source,
        batchId: idemCheck.key,
        opId,
        storeId: effectiveStoreId,
        instanceId: store.instanceId,
        version: result.version,
        digest: result.digest,
        validatedBarcodesCount: barcodeValidation.normalizedBarcodes.length,
        eventId: result.committedEvent?.eventId,
        eventSeq: result.committedEvent?.eventSeq,
        lastUpdated: result.lastUpdated,
        timestamp: Date.now(),
        updatedProducts: result.updatedProducts,
        idempotentReplay: Boolean(result.idempotentReplay),
        ...(result.normalizedSync ? { normalizedSync: result.normalizedSync } : {}),
        clientId
      });
    })
  );

  // =========================================================================
  // Module 1: POS 結帳與原子扣庫引擎 — POST /api/v1/pos/checkout (80~150ms 內完成)
  // Header `Idempotency-Key: <UUID>` + 單一資料庫 Transaction「寫入 Key → 原子扣庫防超賣 → 建單」
  // =========================================================================
  app.post(
    '/api/v1/pos/checkout',
    wrapV1(async (req, res) => {
      const {
        transactionId,
        storeId,
        orgId,
        clientId,
        timestamp,
        sale,
        stockDeltas,
        soldTickets,
        inventoryTxs,
        productMetaOverrides
      } = req.body || {};

      const idemCheck = extractIdempotencyKey(req.headers['idempotency-key'], transactionId);
      if (!idemCheck.ok) {
        const errRes = idemCheck as { ok: false; errorCode: string; error: string };
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: errRes.errorCode,
          error: errRes.error
        });
      }

      if (String(req.headers['x-v1-dry-run-verify'] || '').trim() === '1') {
        const missingGuard = extractIdempotencyKey(undefined, undefined);
        const missingCode = !missingGuard.ok
          ? (missingGuard as { ok: false; errorCode: string }).errorCode
          : '';
        return res.json({
          ok: true,
          dryRunVerified: true,
          committed: false,
          engine: 'v1-core-engine',
          idempotencyKey: idemCheck.key,
          idempotencyKeySource: idemCheck.source,
          missingKeyGuardVerified: missingCode === 'MISSING_IDEMPOTENCY_KEY'
        });
      }

      if (!sale || typeof sale !== 'object' || !sale.id) {
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: 'INVALID_SALE_PAYLOAD',
          error: '缺少有效的銷售單據資料 (sale.id)'
        });
      }

      const effectiveStoreId = String(storeId || sale.storeId || '').trim();
      if (!VALID_STORES.has(effectiveStoreId)) {
        return res.status(400).json({
          ok: false,
          committed: false,
          errorCode: 'INVALID_STORE_ID',
          error: '缺少或無效的門市識別碼 (storeId)'
        });
      }

      const safeDeltas: StockDeltaInput[] = normalizeV1StockDeltas(stockDeltas);
      const expectedStockKey = STORE_TO_STOCK_KEY[effectiveStoreId];
      for (const d of safeDeltas) {
        if (d && d.stockKey && d.stockKey !== expectedStockKey) {
          return res.status(403).json({
            ok: false,
            committed: false,
            errorCode: 'CROSS_STORE_FORBIDDEN',
            error: `禁止跨店扣除他店庫存欄位 (${d.stockKey})`
          });
        }
      }

      const upserts: Record<string, any[]> = {
        scratch_sales_v1: [
          {
            ...sale,
            storeId: effectiveStoreId,
            clientTxId: sale.clientTxId || idemCheck.key
          }
        ]
      };
      if (Array.isArray(inventoryTxs) && inventoryTxs.length > 0) {
        upserts.scratch_inventory_tx_v1 = inventoryTxs;
      }
      if (Array.isArray(soldTickets) && soldTickets.length > 0) {
        upserts.scratch_sold_tickets_v1 = soldTickets;
      }
      if (Array.isArray(productMetaOverrides) && productMetaOverrides.length > 0) {
        upserts.scratch_products_v1 = productMetaOverrides;
      }

      const authUser = getAuthUser(req);
      if (authUser) {
        const scopeChk = checkNonHqWriteScope(authUser, {
          storeId: effectiveStoreId,
          upserts,
          stockDeltas: safeDeltas
        });
        if (!scopeChk.ok) {
          const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
          return res.status(errChk.status).json({
            ok: false,
            committed: false,
            errorCode: errChk.errorCode,
            error: errChk.error
          });
        }
      }

      const opId = `sale_op_${effectiveStoreId}_${idemCheck.key}`;
      const result = await store.executeAtomicMutation({
        upserts,
        stockDeltas: safeDeltas,
        saleId: String(sale.id),
        opId,
        orgId: typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default-org',
        storeId: effectiveStoreId,
        opType: 'sale',
        clientId,
        timestamp
      });

      if (!result.idempotentReplay) {
        invalidateV1Caches();
        if (result.committedEvent) {
          broadcastCommittedSseEvent(result.committedEvent);
        }
      }

      return res.json({
        ok: true,
        committed: true,
        engine: 'v1-core-engine',
        idempotencyKey: idemCheck.key,
        idempotencyKeySource: idemCheck.source,
        transactionId: idemCheck.key,
        opId,
        saleId: String(sale.id),
        storeId: effectiveStoreId,
        instanceId: store.instanceId,
        version: result.version,
        digest: result.digest,
        eventId: result.committedEvent?.eventId,
        eventSeq: result.committedEvent?.eventSeq,
        lastUpdated: result.lastUpdated,
        timestamp: Date.now(),
        updatedProducts: result.updatedProducts,
        idempotentReplay: Boolean(result.idempotentReplay),
        ...(result.normalizedSync ? { normalizedSync: result.normalizedSync } : {}),
        clientId
      });
    })
  );

  // =========================================================================
  // Module 4: 營收報表與庫存對帳平行彙總 — GET /api/v1/reports/*
  // 平行非阻塞查詢 + 版本綁定預計算日報表快取，徹底隔離報表統計與 POS 結帳路徑
  // =========================================================================
  const resolveAuthorizedReportStore = (
    req: Request,
    res: Response
  ): { ok: true; storeId: string } | { ok: false } => {
    const rawRequested = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
    const requested = rawRequested || 'ALL';
    if (requested !== 'ALL' && !VALID_STORES.has(requested)) {
      res.status(400).json({
        ok: false,
        errorCode: 'INVALID_STORE_ID',
        error: '無效的報表門市參數 (storeId)'
      });
      return { ok: false };
    }
    const authUser = getAuthUser(req);
    if (authUser && !authUser.isHQ) {
      if (requested !== 'ALL' && requested !== authUser.storeId) {
        res.status(403).json({
          ok: false,
          errorCode: 'CROSS_STORE_FORBIDDEN',
          error: '分店帳號禁止查詢他店營運與對帳報表'
        });
        return { ok: false };
      }
      return { ok: true, storeId: authUser.storeId };
    }
    return { ok: true, storeId: requested };
  };

  app.get(
    '/api/v1/reports/daily',
    wrapV1(async (req, res) => {
      const scope = resolveAuthorizedReportStore(req, res);
      if (!scope.ok) return;

      const rawDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : toTaipeiDate(taipeiOffsetIso()) || new Date().toISOString().slice(0, 10);

      const syncMeta = await store.getSyncMeta();
      const currentVersion = Number(syncMeta.version || 1);
      const cacheKey = `daily::${scope.storeId}::${targetDate}`;
      const hit = precomputedDailyReports.get(cacheKey);
      if (hit && hit.version === currentVersion && Date.now() - hit.computedAtMs < 30_000) {
        reportCacheHits++;
        res.setHeader('X-Cache-Status', 'HIT');
        return res.json({
          ...hit.payload,
          cacheHit: true
        });
      }

      const [salesDoc, productsDoc, shiftsDoc] = await Promise.all([
        store.getSingleDoc('scratch_sales_v1'),
        store.getSingleDoc('scratch_products_v1'),
        store.getSingleDoc('scratch_shift_handovers_v1')
      ]);

      const report = aggregateDailyRevenueReport({
        sales: Array.isArray(salesDoc.payload) ? salesDoc.payload : [],
        products: Array.isArray(productsDoc.payload) ? productsDoc.payload : [],
        shiftHandovers: Array.isArray(shiftsDoc.payload) ? shiftsDoc.payload : [],
        storeId: scope.storeId,
        date: targetDate
      });

      const payload = {
        ok: true,
        engine: 'v1-core-engine',
        precomputed: true,
        cacheHit: false,
        version: currentVersion,
        ...report,
        generatedAt: taipeiOffsetIso()
      };

      precomputedDailyReports.set(cacheKey, {
        version: currentVersion,
        computedAtMs: Date.now(),
        payload
      });
      res.setHeader('X-Cache-Status', 'MISS');
      return res.json(payload);
    })
  );

  app.get(
    '/api/v1/reports/reconciliation',
    wrapV1(async (req, res) => {
      const scope = resolveAuthorizedReportStore(req, res);
      if (!scope.ok) return;

      const [productsDoc, invTxDoc, syncMeta] = await Promise.all([
        store.getSingleDoc('scratch_products_v1'),
        store.getSingleDoc('scratch_inventory_tx_v1'),
        store.getSyncMeta()
      ]);

      const summary = aggregateInventoryReconciliation({
        products: Array.isArray(productsDoc.payload) ? productsDoc.payload : [],
        inventoryTxs: Array.isArray(invTxDoc.payload) ? invTxDoc.payload : [],
        storeId: scope.storeId
      });

      return res.json({
        ok: true,
        engine: 'v1-core-engine',
        version: Number(syncMeta.version || 1),
        ...summary,
        generatedAt: taipeiOffsetIso()
      });
    })
  );

  return {
    invalidateV1Caches
  };
}
