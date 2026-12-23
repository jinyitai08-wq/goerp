import express, { type Express, type Request, type Response, type RequestHandler } from 'express';
import path from 'path';
import crypto from 'crypto';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import {
  createSharedCloudStore,
  getCanonicalServerDocKey,
  getServerDocKeyAliases,
  isStoreDomainError,
  isValidSyncDocKey,
  type CommittedSyncEventRecord,
  type SharedCloudStore
} from './src/server/sharedCloudStore';
import { taipeiOffsetIso } from './src/utils/taipeiTime';
import { INITIAL_USER_ACCOUNTS, verifyPasswordCredential } from './src/utils/scratchData';
import { extractIdempotencyKey, registerV1CoreRoutes } from './src/server/v1CoreEngine';

dotenv.config();

export { getServerDocKeyAliases };

export interface ServerAuthContext {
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

export interface CreateExpressAppOptions {
  requireAuth?: boolean;
  sessionSecret?: string;
  tokenTtlSeconds?: number;
  geminiClient?: {
    models: {
      generateContentStream: (params: { model: string; contents: string }) => Promise<AsyncIterable<{ text?: string }>>;
    };
  };
}

export function normalizeDataMatrixServerSide(raw: string): {
  cleanCode: string;
  gameNo?: string;
  bookSerial?: string;
  ticketNo?: string;
  standardTicketCode: string;
} {
  const cleaned = String(raw || '')
    .replace(/\[\)>\x1E?0[56]\x1D?/g, '')
    .replace(/[\x00-\x1F\x7F]+/g, '')
    .trim()
    .replace(/^(\][A-Za-z][0-9])/, '')
    .replace(/^([jdQsebcuwxzA-Z])(?=\d{2,8}-\d{2,4}|\d{6,32})/, '')
    .trim();

  if (/^(\d{2,8})-(\d{2,4})$/.test(cleaned)) {
    const [book, ticket] = cleaned.split('-');
    const ticketStr = ticket.padStart(3, '0');
    return {
      cleanCode: cleaned,
      gameNo: book.length >= 4 ? book.slice(0, 4) : undefined,
      bookSerial: book,
      ticketNo: ticketStr,
      standardTicketCode: `${book}-${ticketStr}`
    };
  }
  // 台彩實拍 DataMatrix 標準 10 碼前導 0 格式：0 + 6位本號 + 3位張號 (例如 0024670005 -> 024670-005)
  if (/^0\d{9}$/.test(cleaned)) {
    const book = cleaned.slice(1, 7);
    const ticketStr = cleaned.slice(7, 10);
    return {
      cleanCode: cleaned,
      gameNo: book.slice(0, 4),
      bookSerial: book,
      ticketNo: ticketStr,
      standardTicketCode: `${book}-${ticketStr}`
    };
  }
  // 掃碼槍異常多出 1 碼前導 0 之 11 碼容錯格式：00 + 6位本號 + 3位合法張號 001~100 (例如 00019190094 -> 019190-094)
  if (/^00\d{9}$/.test(cleaned)) {
    const book = cleaned.slice(2, 8);
    const ticketStr = cleaned.slice(8, 11);
    const ticketNum = parseInt(ticketStr, 10);
    if (ticketNum >= 1 && ticketNum <= 100) {
      return {
        cleanCode: cleaned,
        gameNo: book.slice(0, 4),
        bookSerial: book,
        ticketNo: ticketStr,
        standardTicketCode: `${book}-${ticketStr}`
      };
    }
  }
  if (/^\d{9}$/.test(cleaned)) {
    const book = cleaned.slice(0, 6);
    const ticketStr = cleaned.slice(6, 9);
    return {
      cleanCode: cleaned,
      gameNo: book.slice(0, 4),
      bookSerial: book,
      ticketNo: ticketStr,
      standardTicketCode: `${book}-${ticketStr}`
    };
  }
  if (/^\d{13}$/.test(cleaned) && cleaned.startsWith('471')) {
    const gameNo = cleaned.slice(3, 7);
    const book = cleaned.slice(7, 10);
    const ticketStr = cleaned.slice(10, 13);
    return {
      cleanCode: cleaned,
      gameNo,
      bookSerial: book,
      ticketNo: ticketStr,
      standardTicketCode: `${book}-${ticketStr}`
    };
  }
  if (/^\d{12,14}$/.test(cleaned)) {
    const gameNo = cleaned.slice(0, 4);
    const book = cleaned.slice(4, 10);
    const ticketStr = cleaned.slice(10, 13);
    return {
      cleanCode: cleaned,
      gameNo,
      bookSerial: book,
      ticketNo: ticketStr,
      standardTicketCode: `${book}-${ticketStr}`
    };
  }
  return {
    cleanCode: cleaned,
    standardTicketCode: cleaned
  };
}

let aiClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  if (!aiClient && process.env.GEMINI_API_KEY) {
    aiClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
  }
  return aiClient;
}

/**
 * 精簡並截斷傳送給 Gemini 的庫存與銷售摘要，剔除龐大票號陣列與重複歷史紀錄，降低 Token 延遲
 */
export function compactInventoryContextForAi(rawCtx: unknown, maxChars: number = 3000): string {
  if (!rawCtx || typeof rawCtx !== 'object') return '{}';
  try {
    const src = rawCtx as Record<string, any>;
    const compact: Record<string, any> = {};

    if (Array.isArray(src.products)) {
      compact.products = src.products.slice(0, 30).map((p: any) => ({
        gameNo: p?.gameNo,
        name: p?.name,
        denom: p?.denomination,
        tpb: p?.ticketsPerBook,
        safety: p?.safetyStockBooks,
        hqBooks: p?.stockHQ?.books ?? p?.hqBooks ?? 0,
        aBooks: p?.stockBranchA?.books ?? p?.aBooks ?? 0,
        bBooks: p?.stockBranchB?.books ?? p?.bBooks ?? 0,
        cBooks: p?.stockBranchC?.books ?? p?.cBooks ?? 0
      }));
    }

    if (src.salesSummary && typeof src.salesSummary === 'object') {
      compact.salesSummary = src.salesSummary;
    } else if (Array.isArray(src.sales)) {
      const recent = src.sales.slice(0, 25);
      let totalRevenue = 0;
      const byStore: Record<string, number> = {};
      for (const s of recent) {
        if (!s || s.status === 'VOIDED') continue;
        const amt = Number(s.totalAmount || 0);
        totalRevenue += amt;
        const st = String(s.storeId || 'UNKNOWN');
        byStore[st] = (byStore[st] || 0) + amt;
      }
      compact.salesSummary = { sampleCount: recent.length, totalRevenue, byStore };
    }

    for (const [k, v] of Object.entries(src)) {
      if (
        k === 'products' ||
        k === 'sales' ||
        k === 'salesSummary' ||
        k === 'activeBookInventory' ||
        k === 'ticketBarcodes' ||
        k === 'soldTickets' ||
        k === 'inventoryTransactions'
      ) {
        continue;
      }
      if (Array.isArray(v)) {
        compact[k] = v.slice(0, 15);
      } else if (v !== undefined) {
        compact[k] = v;
      }
    }

    const serialized = JSON.stringify(compact);
    return serialized.length > maxChars ? serialized.slice(0, maxChars) : serialized;
  } catch {
    return '{}';
  }
}

/**
 * 建立無狀態 Express 應用程式實例：
 * - 完全不持有任何容器全域變數快取 (No `serverDbCache`, No `workstationBarcodeLockMap`)
 * - 所有讀寫、數值遞增與 SSE 已提交事件流皆委派至外部共用儲存 (`SharedCloudStore`)
 * - 關閉 ETag 並強制所有 `/api/*` 回應加上嚴格防 CDN／瀏覽器快取標頭 (`Cache-Control: no-store`)
 * - P0-04: 後端驗證登入身分、啟用狀態、角色與門市歸屬，即時阻斷停用帳號與跨店存取
 */
function sharedRoute(handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(error => {
      if (res.headersSent) return next(error);
      if (isStoreDomainError(error)) {
        return res.status(error.statusCode).json({
          ok: false,
          errorCode: error.code,
          error: error.message,
          ...(error.details ? { details: error.details } : {})
        });
      }
      if (error instanceof Error && error.message.startsWith('Cloud Run shared Firestore unavailable')) {
        return res.status(503).json({ ok: false, error: '共用資料庫暫時無法確認讀寫結果，請重新查詢同步狀態。' });
      }
      next(error);
    });
  };
}

export function createExpressApp(
  customStore?: SharedCloudStore,
  options: CreateExpressAppOptions = {}
): Express {
  const store = customStore || createSharedCloudStore();
  const app = express();

  const isVitestRuntime = Boolean(process.env.VITEST);
  const requireAuth =
    typeof options.requireAuth === 'boolean'
      ? options.requireAuth
      : !isVitestRuntime && (
          process.env.REQUIRE_API_AUTH === 'true' ||
          Boolean(process.env.K_SERVICE) ||
          process.env.NODE_ENV === 'production'
        );

  const sessionSecret =
    (options.sessionSecret && options.sessionSecret.trim()) ||
    (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) ||
    crypto.randomBytes(32).toString('hex');

  const tokenTtlSeconds = Math.max(60, Number(options.tokenTtlSeconds) || 12 * 3600);

  // 嚴格停用 ETag 與條件式 304 快取，避免 CDN / Reverse Proxy / 瀏覽器回傳舊數值
  app.set('etag', false);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20mb' }));

  // 全域 API 耗時監控標頭 (X-Response-Time)：精確紀錄每次 /healthz 與 /api/* 請求延遲
  app.use((req, res, next) => {
    if (req.path !== '/healthz' && !req.path.startsWith('/api/')) {
      return next();
    }
    const startedAt = performance.now();
    const origWriteHead = res.writeHead;
    (res as any).writeHead = function (statusCode: number, ...rest: any[]) {
      if (!res.headersSent && !res.getHeader('X-Response-Time')) {
        res.setHeader('X-Response-Time', `${(performance.now() - startedAt).toFixed(2)}ms`);
      }
      return (origWriteHead as any).apply(this, [statusCode, ...rest]);
    };
    next();
  });

  const VALID_SSE_STORES = new Set(['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C']);
  const HQ_SSE_ROLES = new Set(['admin', 'hq_admin', 'hq_warehouse', 'hq_finance']);
  const SENSITIVE_COLLECTIONS = new Set([
    'accounts',
    'scratch_accounts_v1',
    'scratch_users_v1',
    'login_logs',
    'scratch_login_logs_v1',
    'hq_config',
    'scratch_hq_config_v1',
    'bank_statements',
    'scratch_bank_statements_v1',
    'dr_backups',
    'scratch_dr_backups_v1'
  ]);
  const SENSITIVE_SSE_COLLECTIONS = new Set([
    'accounts',
    'scratch_accounts_v1',
    'scratch_users_v1',
    'login_logs',
    'scratch_login_logs_v1'
  ]);
  const STORE_SCOPED_SSE_COLLECTIONS = new Set([
    'sales',
    'scratch_sales_v1',
    'purchase_orders',
    'scratch_purchase_orders_v1',
    'scratch_pos_v1',
    'shift_handovers',
    'scratch_shift_handovers_v1',
    'inventory_tx',
    'scratch_inventory_tx_v1',
    'stock_adjustments',
    'scratch_stock_adjustments_v1',
    'scratch_stock_adj_v1',
    'stocktake',
    'scratch_stocktake_v1',
    'transfers',
    'scratch_transfers_v1',
    'sold_tickets',
    'scratch_sold_tickets_v1',
    'redeemed_tickets',
    'scratch_redeemed_tickets_v1'
  ]);
  const STORE_TO_STOCK_KEY: Record<string, string> = {
    HQ: 'stockHQ',
    BRANCH_A: 'stockBranchA',
    BRANCH_B: 'stockBranchB',
    BRANCH_C: 'stockBranchC'
  };

  interface SseClientEntry {
    res: Response;
    storeId?: string;
    role?: string;
    isHQ: boolean;
    clientId?: string;
    userId?: string;
    jti?: string;
    legacyUnscoped?: boolean;
  }

  const sseClients = new Set<SseClientEntry>();
  const revokedJtis = new Set<string>();
  const revokedUserIds = new Set<string>();

  const signSessionToken = (payload: { sub: string; username: string; iat: number; exp: number; jti: string }): string => {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', sessionSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  };

  const verifySignedSessionToken = (
    token: string
  ): { sub: string; username: string; iat: number; exp: number; jti: string } | null => {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;
    try {
      const expected = crypto.createHmac('sha256', sessionSecret).update(encoded).digest('base64url');
      const a = Buffer.from(sig, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!parsed || typeof parsed.sub !== 'string' || typeof parsed.exp !== 'number') return null;
      if (Date.now() / 1000 > parsed.exp) return null;
      if (parsed.jti && revokedJtis.has(String(parsed.jti))) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const loadAuthoritativeAccounts = async (): Promise<any[]> => {
    try {
      const accDoc = await store.getSingleDoc('accounts');
      if (Array.isArray(accDoc.payload) && accDoc.payload.length > 0) {
        return accDoc.payload;
      }
    } catch {}
    return INITIAL_USER_ACCOUNTS;
  };

  const resolveAuthoritativeAccount = async (identifier: {
    id?: string;
    username?: string;
    email?: string;
  }): Promise<any | null> => {
    const accounts = await loadAuthoritativeAccounts();
    const idClean = String(identifier.id || '').trim();
    const uClean = String(identifier.username || '').trim().toLowerCase();
    const eClean = String(identifier.email || '').trim().toLowerCase();
    return (
      accounts.find((a: any) => {
        if (!a || typeof a !== 'object') return false;
        if (idClean && String(a.id || '') === idClean) return true;
        if (uClean && String(a.username || '').trim().toLowerCase() === uClean) return true;
        if (eClean && String(a.email || '').trim().toLowerCase() === eClean) return true;
        return false;
      }) || null
    );
  };

  const terminateSseForUser = (userId: string, reason: string): void => {
    for (const client of Array.from(sseClients)) {
      if (client.userId && client.userId === userId) {
        try {
          client.res.write(
            `data: ${JSON.stringify({ type: 'session_revoked', reason, timestamp: Date.now() })}\n\n`
          );
          client.res.end();
        } catch {}
        sseClients.delete(client);
      }
    }
  };

  const terminateSseForDisabledAccounts = (accountsPayload: any): void => {
    const list = Array.isArray(accountsPayload) ? accountsPayload : accountsPayload ? [accountsPayload] : [];
    for (const acc of list) {
      if (acc && acc.id && acc.isActive === false) {
        terminateSseForUser(String(acc.id), 'account_disabled');
      }
    }
  };

  const extractTokenFromRequest = (req: Request): string | null => {
    const authHeader = String(req.headers.authorization || '').trim();
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      const tok = authHeader.slice(7).trim();
      if (tok) return tok;
    }
    const altHeader = String(req.headers['x-auth-token'] || '').trim();
    if (altHeader) return altHeader;
    if (typeof req.query.token === 'string' && req.query.token.trim()) {
      return req.query.token.trim();
    }
    return null;
  };

  const authenticateRequest = async (
    req: Request
  ): Promise<{ ok: true; user: ServerAuthContext | null } | { ok: false; status: number; errorCode: string; error: string }> => {
    const token = extractTokenFromRequest(req);
    if (!token) {
      if (requireAuth) {
        return { ok: false, status: 401, errorCode: 'UNAUTHENTICATED', error: '請先登入系統並攜帶有效授權憑證' };
      }
      return { ok: true, user: null };
    }
    const claims = verifySignedSessionToken(token);
    if (!claims) {
      return { ok: false, status: 401, errorCode: 'INVALID_TOKEN', error: '登入憑證無效或已過期，請重新登入' };
    }
    if (revokedUserIds.has(claims.sub)) {
      return { ok: false, status: 403, errorCode: 'SESSION_REVOKED', error: '帳號連線授權已被撤銷，請聯絡總部管理員' };
    }
    // 每次請求即時回查權威帳號狀態、角色與門市（不信任前端偽造參數）
    const acc = await resolveAuthoritativeAccount({ id: claims.sub, username: claims.username });
    if (!acc) {
      return { ok: false, status: 401, errorCode: 'ACCOUNT_NOT_FOUND', error: '查無此帳號或帳號已移除' };
    }
    if (acc.isActive === false) {
      terminateSseForUser(String(acc.id), 'account_disabled');
      return { ok: false, status: 403, errorCode: 'ACCOUNT_DISABLED', error: '此帳號已停用，禁止執行任何操作' };
    }
    const role = String(acc.role || 'branch_staff').trim();
    const storeId = String(acc.storeId || '').trim();
    const isHQ = HQ_SSE_ROLES.has(role) || storeId === 'HQ';
    return {
      ok: true,
      user: {
        id: String(acc.id),
        username: String(acc.username || claims.username),
        name: String(acc.name || acc.username || ''),
        email: String(acc.email || ''),
        role,
        storeId: VALID_SSE_STORES.has(storeId) ? storeId : isHQ ? 'HQ' : '',
        isHQ,
        isActive: true,
        jti: String(claims.jti || '')
      }
    };
  };

  const getAuthUser = (req: Request): ServerAuthContext | null => (req as any).authUser || null;

  const stripSensitiveFields = (val: any): any => {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(stripSensitiveFields);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === 'password' || k === 'passwordHash' || k === 'credentialHash') continue;
      out[k] = stripSensitiveFields(v);
    }
    return out;
  };

  const itemBelongsToStore = (item: any, storeId: string): boolean => {
    if (!item || typeof item !== 'object') return false;
    if (item.storeId === storeId || item.targetStore === storeId || item.sourceStore === storeId) return true;
    return false;
  };

  const checkNonHqWriteScope = (
    user: ServerAuthContext,
    params: {
      docKey?: string;
      storeId?: string;
      items?: any[];
      upserts?: Record<string, any>;
      replacements?: Record<string, any>;
      deletes?: Record<string, string[]>;
      stockDeltas?: Array<{ stockKey?: string }>;
    }
  ): { ok: true } | { ok: false; status: number; errorCode: string; error: string } => {
    if (user.isHQ) return { ok: true };
    if (!user.storeId || !VALID_SSE_STORES.has(user.storeId)) {
      return { ok: false, status: 403, errorCode: 'MISSING_STORE_SCOPE', error: '帳號缺少有效門市歸屬，已拒絕寫入' };
    }
    const allowedStore = user.storeId;
    const allowedStockKey = STORE_TO_STOCK_KEY[allowedStore];

    if (params.docKey && SENSITIVE_COLLECTIONS.has(params.docKey)) {
      return { ok: false, status: 403, errorCode: 'FORBIDDEN_SENSITIVE_COLLECTION', error: '分店帳號無權操作系統管理／帳號集合' };
    }
    if (params.storeId && VALID_SSE_STORES.has(params.storeId) && params.storeId !== allowedStore) {
      return { ok: false, status: 403, errorCode: 'CROSS_STORE_FORBIDDEN', error: `禁止跨店操作：僅允許操作所屬門市 (${allowedStore})` };
    }
    if (Array.isArray(params.stockDeltas)) {
      for (const d of params.stockDeltas) {
        if (d && d.stockKey && d.stockKey !== allowedStockKey) {
          return { ok: false, status: 403, errorCode: 'CROSS_STORE_FORBIDDEN', error: `禁止跨店異動庫存：不可異動 ${d.stockKey}` };
        }
      }
    }
    const checkColItems = (colKey: string, val: any): { ok: boolean; error?: string } => {
      const canonical = getCanonicalServerDocKey(colKey);
      if (SENSITIVE_COLLECTIONS.has(colKey) || SENSITIVE_COLLECTIONS.has(canonical)) {
        return { ok: false, error: `分店帳號無權寫入敏感集合 (${colKey})` };
      }
      if (STORE_SCOPED_SSE_COLLECTIONS.has(colKey) || STORE_SCOPED_SSE_COLLECTIONS.has(canonical)) {
        const list = Array.isArray(val) ? val : val ? [val] : [];
        for (const it of list) {
          if (!it || typeof it !== 'object') continue;
          const itemStore = it.storeId || it.targetStore || it.sourceStore;
          if (itemStore && VALID_SSE_STORES.has(String(itemStore)) && !itemBelongsToStore(it, allowedStore)) {
            return { ok: false, error: `禁止跨店寫入他店單據 (${String(itemStore)})` };
          }
        }
      }
      return { ok: true };
    };
    if (params.docKey && params.items) {
      const chk = checkColItems(params.docKey, params.items);
      if (!chk.ok) return { ok: false, status: 403, errorCode: 'CROSS_STORE_FORBIDDEN', error: chk.error! };
    }
    for (const mapObj of [params.upserts, params.replacements]) {
      if (mapObj && typeof mapObj === 'object') {
        for (const [k, v] of Object.entries(mapObj)) {
          const chk = checkColItems(k, v);
          if (!chk.ok) return { ok: false, status: 403, errorCode: 'CROSS_STORE_FORBIDDEN', error: chk.error! };
        }
      }
    }
    if (params.deletes && typeof params.deletes === 'object') {
      for (const k of Object.keys(params.deletes)) {
        const canonical = getCanonicalServerDocKey(k);
        if (SENSITIVE_COLLECTIONS.has(k) || SENSITIVE_COLLECTIONS.has(canonical)) {
          return { ok: false, status: 403, errorCode: 'FORBIDDEN_SENSITIVE_COLLECTION', error: `分店帳號無權刪除集合 (${k})` };
        }
      }
    }
    return { ok: true };
  };

  const filterSseEventForClient = (
    rawEvent: Record<string, any>,
    client: SseClientEntry
  ): Record<string, any> | null => {
    const clean = stripSensitiveFields(rawEvent);

    // 非總部連線一律濾除帳號與登入紀錄集合
    if (!client.isHQ) {
      if (clean.docKey && SENSITIVE_SSE_COLLECTIONS.has(String(clean.docKey))) return null;
      if (clean.canonicalKey && SENSITIVE_SSE_COLLECTIONS.has(String(clean.canonicalKey))) return null;
      if (Array.isArray(clean.docKeys)) {
        clean.docKeys = clean.docKeys.filter((k: any) => !SENSITIVE_SSE_COLLECTIONS.has(String(k)));
        if (clean.docKeys.length === 0) return null;
      }
      if (clean.upserts && typeof clean.upserts === 'object') {
        const nextUpserts: Record<string, any> = {};
        for (const [k, v] of Object.entries(clean.upserts)) {
          if (!SENSITIVE_SSE_COLLECTIONS.has(k)) nextUpserts[k] = v;
        }
        clean.upserts = nextUpserts;
      }
    }

    if (client.isHQ) {
      return clean;
    }

    // P0-04 Default-Deny: 非總部連線若缺少有效 storeId 一律拒收（僅未啟用驗證之舊測試相容旗標例外）
    if (!client.storeId) {
      return client.legacyUnscoped ? clean : null;
    }

    const allowedStore = client.storeId;
    const allowedStockKey = STORE_TO_STOCK_KEY[allowedStore];

    const explicitEventStore =
      typeof clean.storeId === 'string' && VALID_SSE_STORES.has(clean.storeId) ? clean.storeId : undefined;

    if (clean.type === 'upsert') {
      const col = String(clean.canonicalKey || clean.docKey || '');
      if (STORE_SCOPED_SSE_COLLECTIONS.has(col) && Array.isArray(clean.items)) {
        const scopedItems = clean.items.filter((it: any) => itemBelongsToStore(it, allowedStore));
        if (scopedItems.length === 0) return null;
        return { ...clean, items: scopedItems };
      }
      if (explicitEventStore && explicitEventStore !== allowedStore) return null;
      return clean;
    }

    if (clean.type === 'delete') {
      if (explicitEventStore && explicitEventStore !== allowedStore) return null;
      return clean;
    }

    if (clean.type === 'atomic_transaction') {
      const scopedUpserts: Record<string, any[]> = {};
      let hasAnyVisibleUpsert = false;
      let hadStoreScopedUpsert = false;
      if (clean.upserts && typeof clean.upserts === 'object') {
        for (const [colKey, val] of Object.entries(clean.upserts)) {
          const list = Array.isArray(val) ? val : val ? [val] : [];
          if (STORE_SCOPED_SSE_COLLECTIONS.has(colKey)) {
            hadStoreScopedUpsert = true;
            const filtered = list.filter((it: any) => itemBelongsToStore(it, allowedStore));
            if (filtered.length > 0) {
              scopedUpserts[colKey] = filtered;
              hasAnyVisibleUpsert = true;
            }
          } else if (list.length > 0) {
            scopedUpserts[colKey] = list;
            hasAnyVisibleUpsert = true;
          }
        }
      }

      const rawDeltas = Array.isArray(clean.stockDeltas) ? clean.stockDeltas : [];
      const scopedDeltas = allowedStockKey
        ? rawDeltas.filter((d: any) => d && d.stockKey === allowedStockKey)
        : [];
      const hadOtherStoreDeltas = rawDeltas.length > 0 && scopedDeltas.length === 0;

      const scopedDeletes =
        explicitEventStore && explicitEventStore !== allowedStore ? undefined : clean.deletes;
      const hasVisibleDeletes =
        Boolean(scopedDeletes) &&
        Object.values(scopedDeletes || {}).some((arr: any) => Array.isArray(arr) && arr.length > 0);

      // 若本交易全屬他店之銷售／庫存／單據異動，完全不推送給此分店
      if (
        !hasAnyVisibleUpsert &&
        scopedDeltas.length === 0 &&
        !hasVisibleDeletes &&
        (hadStoreScopedUpsert || hadOtherStoreDeltas || (explicitEventStore && explicitEventStore !== allowedStore))
      ) {
        return null;
      }

      return {
        ...clean,
        upserts: Object.keys(scopedUpserts).length > 0 ? scopedUpserts : undefined,
        stockDeltas: scopedDeltas.length > 0 ? scopedDeltas : undefined,
        deletes: hasVisibleDeletes ? scopedDeletes : undefined,
        updatedProducts:
          scopedDeltas.length > 0 || hasAnyVisibleUpsert ? clean.updatedProducts : undefined
      };
    }

    return clean;
  };

  const writeSseFrame = (client: SseClientEntry, eventSeq: number, payload: Record<string, any>): boolean => {
    try {
      client.res.write(`id: ${eventSeq}\ndata: ${JSON.stringify(payload)}\n\n`);
      return true;
    } catch {
      sseClients.delete(client);
      return false;
    }
  };

  // P0-05: 僅廣播由共用資料庫持久化完成之權威已提交事件（內含唯一 eventId 與全域 eventSeq）
  const broadcastCommittedSseEvent = (committedEvent: CommittedSyncEventRecord): void => {
    if (sseClients.size === 0) return;
    for (const client of Array.from(sseClients)) {
      const scoped = filterSseEventForClient(committedEvent, client);
      if (!scoped) continue;
      writeSseFrame(client, committedEvent.eventSeq, scoped);
    }
  };

  // 所有 API 路徑強制禁止瀏覽器、Service Worker、CDN 與反向代理快取
  app.use('/api', (req, res, next) => {
    if (req.path === '/sync/events') {
      return next();
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0, s-maxage=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vary', '*');
    next();
  });

  // P0-04: 後端身分驗證端點（/api/auth/login, /api/auth/session, /api/auth/logout, /api/auth/revoke）
  app.post('/api/auth/login', sharedRoute(async (req, res) => {
    const { identifier, username, email, password } = req.body || {};
    const rawId = String(identifier || username || email || '').trim().toLowerCase();
    const rawPwd = String(password || '');
    if (!rawId || !rawPwd) {
      return res.status(400).json({ ok: false, errorCode: 'MISSING_CREDENTIALS', error: '請輸入帳號與密碼' });
    }
    const acc = await resolveAuthoritativeAccount({ username: rawId, email: rawId });
    if (!acc) {
      return res.status(401).json({ ok: false, errorCode: 'INVALID_CREDENTIALS', error: '帳號或密碼錯誤' });
    }
    if (acc.isActive === false) {
      terminateSseForUser(String(acc.id), 'account_disabled');
      return res.status(403).json({ ok: false, errorCode: 'ACCOUNT_DISABLED', error: '此帳號已停用，禁止登入' });
    }
    const storedHash = acc.passwordHash || acc.password || '';
    const valid = storedHash ? verifyPasswordCredential(rawPwd, storedHash) : false;
    if (!valid) {
      return res.status(401).json({ ok: false, errorCode: 'INVALID_CREDENTIALS', error: '帳號或密碼錯誤' });
    }
    revokedUserIds.delete(String(acc.id));
    const nowSec = Math.floor(Date.now() / 1000);
    const jti = crypto.randomBytes(12).toString('hex');
    const token = signSessionToken({
      sub: String(acc.id),
      username: String(acc.username || rawId),
      iat: nowSec,
      exp: nowSec + tokenTtlSeconds,
      jti
    });
    const role = String(acc.role || 'branch_staff').trim();
    const storeId = String(acc.storeId || '').trim();
    const isHQ = HQ_SSE_ROLES.has(role) || storeId === 'HQ';
    return res.json({
      ok: true,
      token,
      expiresAt: (nowSec + tokenTtlSeconds) * 1000,
      user: {
        id: String(acc.id),
        username: String(acc.username || rawId),
        name: String(acc.name || acc.username || ''),
        email: String(acc.email || ''),
        role,
        storeId: VALID_SSE_STORES.has(storeId) ? storeId : isHQ ? 'HQ' : '',
        isHQ,
        isActive: true
      }
    });
  }));

  app.get('/api/auth/session', sharedRoute(async (req, res) => {
    const authRes = await authenticateRequest(req);
    if (!authRes.ok) {
      const errRes = authRes as { ok: false; status: number; errorCode: string; error: string };
      return res.status(errRes.status).json({ ok: false, errorCode: errRes.errorCode, error: errRes.error });
    }
    if (!authRes.user) {
      return res.status(401).json({ ok: false, errorCode: 'UNAUTHENTICATED', error: '尚未登入' });
    }
    return res.json({ ok: true, user: authRes.user });
  }));

  app.post('/api/auth/logout', sharedRoute(async (req, res) => {
    const token = extractTokenFromRequest(req);
    if (token) {
      const claims = verifySignedSessionToken(token);
      if (claims?.jti) revokedJtis.add(String(claims.jti));
      if (claims?.sub) terminateSseForUser(String(claims.sub), 'logout');
    }
    return res.json({ ok: true });
  }));

  app.post('/api/auth/revoke', sharedRoute(async (req, res) => {
    const authRes = await authenticateRequest(req);
    if (!authRes.ok) {
      const errRes = authRes as { ok: false; status: number; errorCode: string; error: string };
      return res.status(errRes.status).json({ ok: false, errorCode: errRes.errorCode, error: errRes.error });
    }
    if (requireAuth && (!authRes.user || !authRes.user.isHQ)) {
      return res.status(403).json({ ok: false, errorCode: 'HQ_ONLY', error: '僅總部管理員可撤銷帳號連線授權' });
    }
    if (authRes.user && !authRes.user.isHQ) {
      return res.status(403).json({ ok: false, errorCode: 'HQ_ONLY', error: '僅總部管理員可撤銷帳號連線授權' });
    }
    const targetUserId = String(req.body?.userId || '').trim();
    if (!targetUserId) {
      return res.status(400).json({ ok: false, errorCode: 'INVALID_USER_ID', error: '缺少 target userId' });
    }
    revokedUserIds.add(targetUserId);
    terminateSseForUser(targetUserId, 'revoked_by_admin');
    return res.json({ ok: true, revokedUserId: targetUserId });
  }));

  // P0-04: 全域 API 驗證中介層（公開端點 /health, /client-info, /auth/* 除外）
  const PUBLIC_API_PATHS = new Set(['/health', '/client-info', '/auth/login', '/auth/session', '/auth/logout', '/auth/revoke']);
  app.use('/api', (req, res, next) => {
    if (PUBLIC_API_PATHS.has(req.path)) return next();
    authenticateRequest(req)
      .then(authRes => {
        if (!authRes.ok) {
          const errRes = authRes as { ok: false; status: number; errorCode: string; error: string };
          return res.status(errRes.status).json({
            ok: false,
            errorCode: errRes.errorCode,
            error: errRes.error
          });
        }
        (req as any).authUser = authRes.user;
        next();
      })
      .catch(next);
  });

  // 掛載 Go (asia-east1) 混合架構 5 大核心 V1 模組與絞殺者閘道 (/healthz, /api/v1/*)
  const v1Core = registerV1CoreRoutes({
    app,
    store,
    getAuthUser,
    checkNonHqWriteScope,
    broadcastCommittedSseEvent
  });

  // 即時推播端點 (Server-Sent Events)：
  // - P0-04: 認證模式只採用伺服器權威角色與門市，禁止採信前端偽造 role/storeId；缺 storeId 預設拒收
  // - P0-05: 跨容器共享持久化事件重播（sinceVersion / Last-Event-ID）；超出保留視窗發送 resync_required
  app.get('/api/sync/events', sharedRoute(async (req, res) => {
    const authUser = getAuthUser(req);

    let storeId: string | undefined;
    let role: string | undefined;
    let isHQ = false;
    let legacyUnscoped = false;

    if (authUser) {
      // 權威身分：完全忽略前端 query.role / query.storeId
      storeId = authUser.storeId || undefined;
      role = authUser.role;
      isHQ = authUser.isHQ;
    } else {
      const rawStoreId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
      storeId = VALID_SSE_STORES.has(rawStoreId) ? rawStoreId : undefined;
      const rawRole = typeof req.query.role === 'string' ? req.query.role.trim() : '';
      role = rawRole || undefined;
      isHQ = HQ_SSE_ROLES.has(rawRole) || storeId === 'HQ';
      // 僅在未啟用驗證（本地舊測試模式）且完全未帶 role/storeId 時相容舊測試監聽；凡帶非總部 role 卻缺 storeId 一律 default-deny
      legacyUnscoped = !requireAuth && !rawRole && !rawStoreId;
    }

    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId.trim() : undefined;

    const rawSince = req.query.sinceVersion ?? req.headers['last-event-id'];
    const sinceSeq = rawSince !== undefined ? Number(rawSince) : NaN;
    const hasSinceSeq = Number.isFinite(sinceSeq) && sinceSeq >= 0;

    let latestEventSeq = 0;
    let replayEvents: CommittedSyncEventRecord[] = [];
    let resyncRequired = false;
    let minAvailableEventSeq = 0;

    // Fetch authoritative replay state BEFORE flushing SSE headers so any 503 error returns clean JSON
    if (hasSinceSeq) {
      const replay = await store.getCommittedEventsSince(sinceSeq);
      latestEventSeq = replay.latestEventSeq;
      replayEvents = replay.events;
      resyncRequired = replay.resyncRequired;
      minAvailableEventSeq = replay.minAvailableEventSeq;
    } else {
      latestEventSeq = await store.getLatestEventSeq();
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    req.socket?.setKeepAlive?.(true, 15000);

    const clientEntry: SseClientEntry = {
      res,
      storeId,
      role,
      isHQ,
      clientId,
      userId: authUser?.id,
      jti: authUser?.jti,
      legacyUnscoped
    };

    try {
      res.write(
        `id: ${latestEventSeq}\ndata: ${JSON.stringify({
          type: 'connected',
          instanceId: store.instanceId,
          storeId: storeId || null,
          latestEventSeq,
          timestamp: Date.now()
        })}\n\n`
      );
    } catch {}

    if (hasSinceSeq) {
      if (resyncRequired) {
        writeSseFrame(clientEntry, latestEventSeq, {
          type: 'resync_required',
          reason: 'event_window_exceeded',
          requestedSinceSeq: sinceSeq,
          minAvailableEventSeq,
          latestEventSeq,
          timestamp: Date.now()
        });
      } else {
        for (const ev of replayEvents) {
          const scoped = filterSseEventForClient(ev, clientEntry);
          if (!scoped) continue;
          if (!writeSseFrame(clientEntry, ev.eventSeq, scoped)) break;
        }
      }
    }

    sseClients.add(clientEntry);
    const cleanup = () => {
      sseClients.delete(clientEntry);
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  }));

  // 來源 IP：Cloud Run 會把實際連線 IP 附加在 x-forwarded-for 最後一段，前面各段可由用戶端自行填寫，不可採信
  app.get('/api/client-info', (req, res) => {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const ip = (forwarded[forwarded.length - 1] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    res.json({ ok: true, ip });
  });

  // Health check (無狀態查詢外部共用儲存版本)
  app.get('/api/health', sharedRoute(async (_req, res) => {
    const readStart = performance.now();
    const syncMeta = await store.getSyncMeta();
    const sharedReadMs = Number((performance.now() - readStart).toFixed(1));
    res.setHeader('Server-Timing', `sharedread;dur=${sharedReadMs}`);
    res.json({
      status: 'ok',
      timestamp: taipeiOffsetIso(),
      instanceId: store.instanceId,
      sharedReadMs,
      storageBackend: syncMeta.storageBackend,
      statelessNoInMemoryCache: true,
      dbVersion: syncMeta.version,
      docsCount: Object.keys(syncMeta.meta || {}).length
    });
  }));

  // 1. Sync Version endpoint (直接從外部共用資料庫取得最新權威版本，無容器舊快取)
  app.get('/api/sync/version', sharedRoute(async (_req, res) => {
    const syncMeta = await store.getSyncMeta();
    res.json({
      ok: true,
      instanceId: store.instanceId,
      storageBackend: syncMeta.storageBackend,
      version: syncMeta.version,
      lastUpdated: syncMeta.lastUpdated,
      meta: syncMeta.meta
    });
  }));

  // 2. Sync Status endpoint
  app.get('/api/sync/status', sharedRoute(async (_req, res) => {
    const all = await store.getAllDocs();
    res.json({
      ok: true,
      instanceId: store.instanceId,
      storageBackend: all.storageBackend,
      statelessNoInMemoryCache: true,
      version: all.version,
      lastUpdated: all.lastUpdated,
      docKeys: Object.keys(all.data),
      meta: all.meta,
      uptimeSeconds: Math.floor(process.uptime()),
      cloudRunReady: true
    });
  }));

  // 2b. Shared Atomic Counter Increment endpoint (使用 Firestore 內建 increment，絕不先讀再寫)
  app.post('/api/sync/counter/increment', sharedRoute(async (req, res) => {
    const { counterKey, delta, clientId } = req.body || {};
    if (!isValidSyncDocKey(counterKey)) {
      return res.status(400).json({ ok: false, error: '無效的計數器識別碼' });
    }
    const safeDelta = typeof delta === 'number' && Number.isFinite(delta) ? Math.trunc(delta) : 1;
    const value = await store.incrementSharedCounter(counterKey, safeDelta, clientId);
    return res.json({
      ok: true,
      counterKey,
      delta: safeDelta,
      value,
      instanceId: store.instanceId
    });
  }));

  // 3. Batch fetch all documents (P0-04: 非總部分店自動剝除敏感集合與密碼雜湊，並過濾他店單據)
  app.get('/api/sync/all', sharedRoute(async (req, res) => {
    const authUser = getAuthUser(req);
    const all = await store.getAllDocs();
    let responseData = all.data;

    if (authUser && !authUser.isHQ) {
      const scopedData: Record<string, any> = {};
      for (const [k, v] of Object.entries(all.data || {})) {
        const canonical = getCanonicalServerDocKey(k);
        if (SENSITIVE_COLLECTIONS.has(k) || SENSITIVE_COLLECTIONS.has(canonical)) continue;
        if (
          (STORE_SCOPED_SSE_COLLECTIONS.has(k) || STORE_SCOPED_SSE_COLLECTIONS.has(canonical)) &&
          Array.isArray(v)
        ) {
          scopedData[k] = stripSensitiveFields(
            v.filter((item: any) => itemBelongsToStore(item, authUser.storeId))
          );
        } else {
          scopedData[k] = stripSensitiveFields(v);
        }
      }
      responseData = scopedData;
    }

    res.json({
      ok: true,
      instanceId: store.instanceId,
      storageBackend: all.storageBackend,
      version: all.version,
      lastUpdated: all.lastUpdated,
      meta: all.meta,
      data: responseData
    });
  }));

  // 4. Batch save all documents (Enforces Append-Only on audit_logs; HQ only when authenticated)
  app.post('/api/sync/all', sharedRoute(async (req, res) => {
    const authUser = getAuthUser(req);
    if (authUser && !authUser.isHQ) {
      return res.status(403).json({ ok: false, errorCode: 'HQ_ONLY', error: '僅總部管理員可執行全庫批次寫入' });
    }
    const { data, clientId, timestamp, allowDestructiveReplace } = req.body || {};
    if (data && typeof data === 'object') {
      let latestVersion = 1;
      for (const [k, v] of Object.entries(data)) {
        if (!isValidSyncDocKey(k)) continue;
        const saved = await store.saveSingleDoc(k, v, {
          clientId,
          timestamp,
          allowDestructiveReplace: Boolean(allowDestructiveReplace)
        });
        latestVersion = saved.version;
        const canonical = getCanonicalServerDocKey(k);
        if (canonical === 'scratch_accounts_v1') {
          terminateSseForDisabledAccounts(v);
        }
      }
      const committedEvent = await store.appendCommittedEvent({
        type: 'batch_save',
        docKeys: Object.keys(data),
        version: latestVersion,
        timestamp: Date.now(),
        clientId
      });
      v1Core.invalidateV1Caches();
      broadcastCommittedSseEvent(committedEvent);
      return res.json({
        ok: true,
        committed: true,
        instanceId: store.instanceId,
        version: latestVersion,
        eventId: committedEvent.eventId,
        eventSeq: committedEvent.eventSeq,
        message: '全庫資料已成功持久化至外部共用雲端資料庫'
      });
    }
    res.status(400).json({ ok: false, error: '缺少有效的 data 酬載' });
  }));

  // 5. Paginated collection GET
  app.get('/api/sync/:docKey/paginated', sharedRoute(async (req, res) => {
    const { docKey } = req.params;
    if (!isValidSyncDocKey(docKey)) {
      return res.status(400).json({ ok: false, error: '無效的集合識別碼' });
    }
    const authUser = getAuthUser(req);
    const canonical = getCanonicalServerDocKey(docKey);
    if (authUser && !authUser.isHQ && (SENSITIVE_COLLECTIONS.has(docKey) || SENSITIVE_COLLECTIONS.has(canonical))) {
      return res.status(403).json({ ok: false, errorCode: 'FORBIDDEN_SENSITIVE_COLLECTION', error: '分店帳號無權存取敏感集合' });
    }

    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '50'), 10) || 50, 1), 500);
    const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);
    let storeId = req.query.storeId ? String(req.query.storeId) : undefined;
    if (authUser && !authUser.isHQ) {
      if (storeId && storeId !== 'ALL' && storeId !== authUser.storeId) {
        return res.status(403).json({ ok: false, errorCode: 'CROSS_STORE_FORBIDDEN', error: '禁止查詢他店交易紀錄' });
      }
      storeId = authUser.storeId;
    }

    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const search = req.query.search ? String(req.query.search).toLowerCase().trim() : undefined;

    const single = await store.getSingleDoc(docKey);
    const rawList = Array.isArray(single.payload) ? single.payload : [];
    const filtered = rawList.filter((item: any) => {
      if (!item) return false;
      if (storeId && storeId !== 'ALL' && item.storeId && item.storeId !== storeId) return false;
      const itemDate = String(item.saleDate || item.timestamp || item.shiftDate || item.createdAt || '').slice(0, 10);
      if (startDate && itemDate && itemDate < startDate) return false;
      if (endDate && itemDate && itemDate > endDate) return false;
      if (search) {
        const text = JSON.stringify(item).toLowerCase();
        if (!text.includes(search)) return false;
      }
      return true;
    });

    const items = filtered.slice(offset, offset + limit);
    res.json({
      ok: true,
      docKey,
      totalCount: filtered.length,
      offset,
      limit,
      hasMore: offset + limit < filtered.length,
      items: authUser && !authUser.isHQ ? stripSensitiveFields(items) : items,
      version: single.version
    });
  }));

  // 5b. Atomic Upsert into Collection
  app.post('/api/sync/:docKey/upsert', sharedRoute(async (req, res) => {
    const { docKey } = req.params;
    if (!isValidSyncDocKey(docKey)) {
      return res.status(400).json({ ok: false, error: '無效的集合識別碼' });
    }
    const { item, items, isCreate, clientId, timestamp } = req.body || {};
    const incomingList = Array.isArray(items) ? items : item ? [item] : [];
    const authUser = getAuthUser(req);
    if (authUser) {
      const scopeChk = checkNonHqWriteScope(authUser, { docKey, items: incomingList });
      if (!scopeChk.ok) {
        const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
        return res.status(errChk.status).json({ ok: false, errorCode: errChk.errorCode, error: errChk.error });
      }
    }

    const result = await store.upsertCollectionItems(docKey, incomingList, {
      isCreate: Boolean(isCreate),
      clientId,
      timestamp
    });

    const canonical = getCanonicalServerDocKey(docKey);
    if (canonical === 'scratch_accounts_v1') {
      terminateSseForDisabledAccounts(incomingList);
    }

    const committedEvent = await store.appendCommittedEvent({
      type: 'upsert',
      docKey,
      canonicalKey: canonical,
      items: incomingList,
      version: result.version,
      timestamp: result.timestamp,
      clientId
    });
    v1Core.invalidateV1Caches();
    broadcastCommittedSseEvent(committedEvent);

    res.json({
      ok: true,
      committed: true,
      docKey,
      upsertedCount: result.upsertedCount,
      totalCount: result.totalCount,
      version: result.version,
      eventId: committedEvent.eventId,
      eventSeq: committedEvent.eventSeq,
      lastUpdated: result.lastUpdated,
      timestamp: result.timestamp,
      clientId
    });
  }));

  // 5b-2. Atomic Delete from Collection
  app.post('/api/sync/:docKey/delete', sharedRoute(async (req, res) => {
    const { docKey } = req.params;
    if (!isValidSyncDocKey(docKey)) {
      return res.status(400).json({ ok: false, error: '無效的集合識別碼' });
    }
    const authUser = getAuthUser(req);
    if (authUser) {
      const scopeChk = checkNonHqWriteScope(authUser, { docKey });
      if (!scopeChk.ok) {
        const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
        return res.status(errChk.status).json({ ok: false, errorCode: errChk.errorCode, error: errChk.error });
      }
    }
    const aliasKeys = getServerDocKeyAliases(docKey);
    if (['audit_logs', 'scratch_audit_logs_v1', 'login_logs', 'scratch_login_logs_v1'].some(k => aliasKeys.includes(k))) {
      return res.status(403).json({ ok: false, error: '403 Forbidden：操作與登入日誌具備不可竄改性，禁止刪除紀錄' });
    }

    const { id, ids, extraTombstones, clientId, timestamp } = req.body || {};
    const rawIds = Array.isArray(ids) ? ids : typeof id === 'string' ? [id] : [];
    const cleanIds = rawIds
      .filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128)
      .slice(0, 200)
      .map(v => v.trim());

    if (cleanIds.length === 0) {
      return res.status(400).json({ ok: false, error: '未提供有效的刪除項目 ID' });
    }

    const extraTokens = Array.isArray(extraTombstones)
      ? extraTombstones.filter((t: unknown): t is string => typeof t === 'string' && t.length <= 128)
      : [];

    const result = await store.deleteCollectionItems(docKey, cleanIds, {
      extraTombstones: extraTokens,
      clientId,
      timestamp
    });

    const committedEvent = await store.appendCommittedEvent({
      type: 'delete',
      docKey,
      canonicalKey: getCanonicalServerDocKey(docKey),
      deletedIds: result.deletedIds,
      version: result.version,
      timestamp: result.timestamp,
      clientId
    });
    v1Core.invalidateV1Caches();
    broadcastCommittedSseEvent(committedEvent);

    return res.json({
      ok: true,
      committed: true,
      docKey,
      deletedIds: result.deletedIds,
      remainingCount: result.remainingCount,
      version: result.version,
      eventId: committedEvent.eventId,
      eventSeq: committedEvent.eventSeq,
      lastUpdated: result.lastUpdated,
      timestamp: result.timestamp,
      clientId
    });
  }));

  // 5c. Multi-Collection Atomic Transaction (單一交易完成驗證、扣庫、寫單、防重與事件落盤，僅成功後推播權威 SSE)
  app.post('/api/sync/atomic-transaction', sharedRoute(async (req, res) => {
    const {
      upserts,
      replacements,
      deletes,
      clientId,
      timestamp,
      stockDeltas,
      saleId,
      opId,
      orgId,
      storeId,
      opType,
      firestoreAlreadyCommitted
    } = req.body || {};

    const authUser = getAuthUser(req);
    if (authUser) {
      const scopeChk = checkNonHqWriteScope(authUser, {
        storeId,
        upserts,
        replacements,
        deletes,
        stockDeltas
      });
      if (!scopeChk.ok) {
        const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
        return res.status(errChk.status).json({ ok: false, errorCode: errChk.errorCode, error: errChk.error });
      }
    }

    // 當前端宣稱已直寫共用 Firestore（firestoreAlreadyCommitted: true）時，
    // 後端 MUST 先向 Firestore 進行「內容級」唯讀查核（digest / storeId / 金額 / 明細），
    // 未查得回傳 409 UNVERIFIED_COMMIT，內容遭竄改回傳 409 COMMIT_CONTENT_MISMATCH，皆拒絕任何推播！
    if (firestoreAlreadyCommitted === true && store.hasFirestoreAdapter) {
      const verification = await store.verifyFirestoreCommit({
        saleId,
        opId,
        orgId,
        storeId,
        opType,
        upserts,
        deletes,
        stockDeltas
      });
      if (!verification.verified) {
        const errCode = verification.contentMismatch ? 'COMMIT_CONTENT_MISMATCH' : 'UNVERIFIED_COMMIT';
        return res.status(409).json({
          ok: false,
          committed: false,
          errorCode: errCode,
          error: verification.contentMismatch
            ? '前端宣稱內容與共用資料庫已提交紀錄不符，已拒絕廣播事件'
            : '無法於共用資料庫查核到此筆已提交紀錄，已拒絕廣播事件',
          reason: verification.reason
        });
      }
      const nowIso = taipeiOffsetIso();
      const authoritativeStore = verification.authoritativeStoreId || storeId;
      // 僅廣播自共用資料庫讀出之權威已提交內容，絕不直接轉發未驗證之用戶端酬載
      const committedEvent = await store.appendCommittedEvent(
        {
          type: 'atomic_transaction',
          storeId: authoritativeStore,
          upserts: verification.authoritativeUpserts,
          deletes,
          stockDeltas,
          updatedProducts: verification.authoritativeProducts,
          saleId,
          opId,
          digest: verification.digest,
          version: verification.version,
          timestamp: Date.now(),
          clientId
        },
        { skipFirestoreTx: true }
      );
      broadcastCommittedSseEvent(committedEvent);
      res.json({
        ok: true,
        committed: true,
        instanceId: store.instanceId,
        firestoreAlreadyCommitted: true,
        verifiedCommit: true,
        version: verification.version,
        opId,
        saleId,
        storeId: authoritativeStore,
        digest: verification.digest,
        eventId: committedEvent.eventId,
        eventSeq: committedEvent.eventSeq,
        lastUpdated: nowIso,
        timestamp: Date.now(),
        updatedProducts: verification.authoritativeProducts,
        clientId
      });
      return;
    }

    const result = await store.executeAtomicMutation({
      upserts,
      replacements,
      deletes,
      stockDeltas,
      saleId,
      opId,
      orgId,
      storeId,
      opType,
      clientId,
      timestamp
    });

    if (upserts && (upserts.accounts || upserts.scratch_accounts_v1 || upserts.scratch_users_v1)) {
      terminateSseForDisabledAccounts(
        upserts.accounts || upserts.scratch_accounts_v1 || upserts.scratch_users_v1
      );
    }

    // P0-02 / P0-05: 僅於交易正式提交成功且非重複重送時推播交易內產生的權威事件
    if (!result.idempotentReplay) {
      v1Core.invalidateV1Caches();
      if (result.committedEvent) {
        broadcastCommittedSseEvent(result.committedEvent);
      }
    }

    res.json({
      ok: true,
      committed: true,
      instanceId: store.instanceId,
      version: result.version,
      opId: opId ?? saleId,
      saleId,
      storeId: storeId ?? result.committedEvent?.storeId,
      digest: result.digest,
      eventId: result.committedEvent?.eventId,
      eventSeq: result.committedEvent?.eventSeq,
      lastUpdated: result.lastUpdated,
      timestamp: Date.now(),
      updatedProducts: result.updatedProducts,
      ...(result.normalizedSync ? { normalizedSync: result.normalizedSync } : {}),
      ...(result.idempotentReplay ? { idempotentReplay: true } : {}),
      clientId
    });
  }));

  // 5c-pos. POS 櫃台收銀「單一原子交易 + 冪等防呆 (Idempotency Key)」專用端點
  // 於單一資料庫交易內同步完成「檢查並鎖定已售彩券 + 扣除庫存 + 寫入銷售單據 + 寫入異動流水」，並以 transactionId 阻擋連點重複結帳
  app.post('/api/pos/checkout', sharedRoute(async (req, res) => {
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

    const idemRes = extractIdempotencyKey(req.headers['idempotency-key'], transactionId);
    const cleanTxId = idemRes.ok ? idemRes.key : '';
    if (!cleanTxId || cleanTxId.length > 128) {
      return res.status(400).json({
        ok: false,
        committed: false,
        errorCode: 'INVALID_TRANSACTION_ID',
        error: '缺少或無效的結帳冪等識別碼 (Idempotency-Key / transactionId)'
      });
    }

    if (!sale || typeof sale !== 'object' || !sale.id) {
      return res.status(400).json({
        ok: false,
        committed: false,
        errorCode: 'INVALID_SALE_PAYLOAD',
        error: '缺少有效的銷售單據資料'
      });
    }

    const effectiveStoreId = String(storeId || sale.storeId || '').trim();
    if (!effectiveStoreId) {
      return res.status(400).json({
        ok: false,
        committed: false,
        errorCode: 'MISSING_STORE_ID',
        error: '缺少門市識別碼 (storeId)'
      });
    }

    const upserts: Record<string, any[]> = {
      scratch_sales_v1: [
        {
          ...sale,
          clientTxId: sale.clientTxId || cleanTxId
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
        stockDeltas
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

    const opId = `sale_op_${effectiveStoreId}_${cleanTxId}`;
    const result = await store.executeAtomicMutation({
      upserts,
      stockDeltas: Array.isArray(stockDeltas) ? stockDeltas : [],
      saleId: String(sale.id),
      opId,
      orgId: typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default-org',
      storeId: effectiveStoreId,
      opType: 'sale',
      clientId,
      timestamp
    });

    if (!result.idempotentReplay) {
      v1Core.invalidateV1Caches();
      if (result.committedEvent) {
        broadcastCommittedSseEvent(result.committedEvent);
      }
    }

    return res.json({
      ok: true,
      committed: true,
      transactionId: cleanTxId,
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
  }));

  // 5c-inbound. 掃碼進貨入庫「本地暫存 + 單次批次原子寫入」專用端點
  // 將多本（例如每滿 10 筆或按下確認入庫之 30 本）打包為單一資料庫交易寫入，大幅消除逐本 API 請求延遲
  app.post('/api/inbound/batch', sharedRoute(async (req, res) => {
    const {
      batchId,
      storeId,
      orgId,
      clientId,
      timestamp,
      purchaseOrders,
      inventoryTxs,
      stockDeltas,
      productMetaOverrides,
      deletes
    } = req.body || {};

    const idemRes = extractIdempotencyKey(req.headers['idempotency-key'], batchId);
    const cleanBatchId = idemRes.ok ? idemRes.key : '';
    if (!cleanBatchId || cleanBatchId.length > 128) {
      return res.status(400).json({
        ok: false,
        committed: false,
        errorCode: 'INVALID_BATCH_ID',
        error: '缺少或無效的批次入庫冪等識別碼 (Idempotency-Key / batchId)'
      });
    }

    const effectiveStoreId = String(storeId || '').trim();
    if (!effectiveStoreId) {
      return res.status(400).json({
        ok: false,
        committed: false,
        errorCode: 'MISSING_STORE_ID',
        error: '缺少門市識別碼 (storeId)'
      });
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
        stockDeltas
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

    const opId = `inbound_batch_${effectiveStoreId}_${cleanBatchId}`;
    const result = await store.executeAtomicMutation({
      upserts,
      deletes: deletes && typeof deletes === 'object' ? deletes : undefined,
      stockDeltas: Array.isArray(stockDeltas) ? stockDeltas : [],
      opId,
      orgId: typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default-org',
      storeId: effectiveStoreId,
      opType: 'inbound_batch',
      clientId,
      timestamp
    });

    if (!result.idempotentReplay) {
      v1Core.invalidateV1Caches();
      if (result.committedEvent) {
        broadcastCommittedSseEvent(result.committedEvent);
      }
    }

    return res.json({
      ok: true,
      committed: true,
      batchId: cleanBatchId,
      opId,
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
  }));

  // 5d. Single document GET (直接查詢外部共用資料庫最新權威值；P0-04 分店隔離與敏感資料剝除)
  app.get('/api/sync/:docKey', sharedRoute(async (req, res) => {
    const { docKey } = req.params;
    if (!isValidSyncDocKey(docKey)) {
      return res.status(400).json({ ok: false, error: '無效的集合識別碼' });
    }
    const authUser = getAuthUser(req);
    const canonical = getCanonicalServerDocKey(docKey);
    if (authUser && !authUser.isHQ && (SENSITIVE_COLLECTIONS.has(docKey) || SENSITIVE_COLLECTIONS.has(canonical))) {
      return res.status(403).json({ ok: false, errorCode: 'FORBIDDEN_SENSITIVE_COLLECTION', error: '分店帳號無權讀取敏感系統集合' });
    }
    const single = await store.getSingleDoc(docKey);
    let payload = single.payload;
    if (authUser && !authUser.isHQ) {
      if ((STORE_SCOPED_SSE_COLLECTIONS.has(docKey) || STORE_SCOPED_SSE_COLLECTIONS.has(canonical)) && Array.isArray(payload)) {
        payload = stripSensitiveFields(payload.filter((item: any) => itemBelongsToStore(item, authUser.storeId)));
      } else {
        payload = stripSensitiveFields(payload);
      }
    }
    res.json({
      ok: true,
      docKey,
      instanceId: store.instanceId,
      storageBackend: single.storageBackend,
      exists: single.exists,
      payload,
      version: single.version,
      lastUpdated: single.updatedAt,
      updatedAt: single.updatedAt,
      timestamp: single.timestamp,
      clientId: single.clientId
    });
  }));

  // 6. Single document POST
  app.post('/api/sync/:docKey', sharedRoute(async (req, res) => {
    const { docKey } = req.params;
    if (!isValidSyncDocKey(docKey)) {
      return res.status(400).json({ ok: false, error: '無效的集合識別碼' });
    }
    const { payload, removeKeys, clientId, timestamp, allowDestructiveReplace } = req.body || {};
    const authUser = getAuthUser(req);
    if (authUser) {
      const scopeChk = checkNonHqWriteScope(authUser, {
        docKey,
        items: Array.isArray(payload) ? payload : payload ? [payload] : undefined
      });
      if (!scopeChk.ok) {
        const errChk = scopeChk as { ok: false; status: number; errorCode: string; error: string };
        return res.status(errChk.status).json({ ok: false, errorCode: errChk.errorCode, error: errChk.error });
      }
    }
    const cleanRemoveKeys = Array.isArray(removeKeys)
      ? removeKeys.filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128)
      : undefined;
    const saved = await store.saveSingleDoc(docKey, payload, {
      clientId,
      timestamp,
      allowDestructiveReplace: Boolean(allowDestructiveReplace),
      removeKeys: cleanRemoveKeys
    });

    const canonical = getCanonicalServerDocKey(docKey);
    if (canonical === 'scratch_accounts_v1') {
      terminateSseForDisabledAccounts(payload);
    }

    const committedEvent = await store.appendCommittedEvent({
      type: 'save',
      docKey,
      canonicalKey: canonical,
      removeKeys: cleanRemoveKeys,
      version: saved.version,
      timestamp: saved.timestamp,
      clientId
    });
    v1Core.invalidateV1Caches();
    broadcastCommittedSseEvent(committedEvent);

    res.json({
      ok: true,
      committed: true,
      docKey,
      instanceId: store.instanceId,
      version: saved.version,
      eventId: committedEvent.eventId,
      eventSeq: committedEvent.eventSeq,
      lastUpdated: saved.updatedAt,
      updatedAt: saved.updatedAt,
      timestamp: saved.timestamp,
      clientId
    });
  }));

  // 6b. Cloud Run 跨容器共享 Data Matrix 防重刷端點 (以外部共用 Firestore 鎖定與原子 increment 統計)
  app.post('/api/scan/datamatrix', sharedRoute(async (req, res) => {
    const {
      workstation,
      barcode,
      timestamp,
      storePlace,
      storeId,
      lockWindowMs: requestedWindowMs,
      avgKeyIntervalMs,
      bypassLockForTest
    } = req.body || {};

    const authUser = getAuthUser(req);
    const wsId = String(workstation || 'WS-1024').trim();
    const rawBarcode = String(barcode || '').trim();
    const effectiveStorePlace = String(storePlace || '彰化總店').trim();
    const effectiveStoreId = String(storeId || 'BRANCH_C').trim();
    if (authUser && !authUser.isHQ && effectiveStoreId !== authUser.storeId) {
      return res.status(403).json({ ok: false, errorCode: 'CROSS_STORE_FORBIDDEN', error: '禁止跨店執行掃碼作業' });
    }
    const lockWindowMs = Math.min(Math.max(Number(requestedWindowMs) || 1500, 1000), 2000);

    if (!rawBarcode) {
      return res.status(400).json({
        ok: false,
        status: 400,
        error: '缺少有效的 barcode 條碼字串'
      });
    }

    const parsedDm = normalizeDataMatrixServerSide(rawBarcode);
    const canonicalBarcode = parsedDm.standardTicketCode || parsedDm.cleanCode;

    const outcome = await store.processDataMatrixScan({
      wsId,
      rawBarcode,
      canonicalBarcode,
      gameNo: parsedDm.gameNo,
      bookSerial: parsedDm.bookSerial,
      ticketNo: parsedDm.ticketNo,
      storePlace: effectiveStorePlace,
      storeId: effectiveStoreId,
      lockWindowMs,
      timestamp,
      avgKeyIntervalMs,
      bypassLockForTest: Boolean(bypassLockForTest)
    });

    if (outcome.isDuplicateBlocked) {
      return res.status(429).json({
        ok: false,
        status: 429,
        isDuplicateBlocked: true,
        lockKey: outcome.lockKey,
        workstation: wsId,
        storePlace: effectiveStorePlace,
        barcode: rawBarcode,
        standardTicketCode: canonicalBarcode,
        elapsedMs: outcome.elapsedMs,
        lockWindowMs,
        blockedCount: outcome.blockedCount,
        record: outcome.record,
        message: outcome.record.message
      });
    }

    return res.json({
      ok: true,
      status: 200,
      isDuplicateBlocked: false,
      lockKey: outcome.lockKey,
      workstation: wsId,
      storePlace: effectiveStorePlace,
      barcode: rawBarcode,
      standardTicketCode: canonicalBarcode,
      parsed: parsedDm,
      lockWindowMs,
      record: outcome.record,
      message: outcome.record.message
    });
  }));

  app.get('/api/scan/datamatrix/status', sharedRoute(async (_req, res) => {
    const status = await store.getDataMatrixStatus();
    res.json({
      ok: true,
      instanceId: store.instanceId,
      activeLocks: status.activeLocks,
      workstations: status.workstations,
      recentLogs: status.recentLogs,
      serverTime: status.serverTime
    });
  }));

  app.post('/api/scan/workstation-config', sharedRoute(async (req, res) => {
    const { workstation, storePlace, storeId } = req.body || {};
    const authUser = getAuthUser(req);
    const wsId = String(workstation || 'WS-1024').trim();
    const effectiveStorePlace = String(storePlace || '彰化總店').trim();
    const effectiveStoreId = String(storeId || 'BRANCH_C').trim();
    if (authUser && !authUser.isHQ && effectiveStoreId !== authUser.storeId) {
      return res.status(403).json({ ok: false, errorCode: 'CROSS_STORE_FORBIDDEN', error: '禁止跨店修改工作站設定' });
    }

    const updated = await store.upsertWorkstationConfig({
      wsId,
      storePlace: effectiveStorePlace,
      storeId: effectiveStoreId
    });

    res.json({
      ok: true,
      instanceId: store.instanceId,
      workstation: updated.workstation,
      workstations: updated.workstations
    });
  }));

  // 7. System Stability & Distributed Architecture Diagnostics
  app.post('/api/system/test-stability', sharedRoute(async (_req, res) => {
    const testResults: { test: string; status: 'PASS' | 'FAIL'; durationMs: number; details: string }[] = [];

    // A production diagnostic must not write probe data into business storage.
    const started = Date.now();
    try {
      const meta = await store.getSyncMeta();
      const shared = meta.storageBackend === 'firestore_shared';
      testResults.push({ test: '共用資料庫讀取', status: shared ? 'PASS' : 'FAIL',
        durationMs: Date.now() - started, details: meta.storageBackend });
    } catch {
      testResults.push({ test: '共用資料庫讀取', status: 'FAIL',
        durationMs: Date.now() - started, details: '無法讀取共用資料庫' });
    }

    // Test 3: Stateless Container & Anti-CDN/Browser Cache Header Check
    const t3Start = Date.now();
    const cacheCtrl = String(res.getHeader('Cache-Control') || '');
    const etagDisabled = app.get('etag') === false;
    const antiCacheOk = cacheCtrl.includes('no-store') && etagDisabled;
    testResults.push({
      test: 'HTTP 快取標頭檢核',
      status: antiCacheOk ? 'PASS' : 'FAIL',
      durationMs: Date.now() - t3Start,
      details: `ETag 已停用 (${etagDisabled})，Cache-Control="${cacheCtrl}"`
    });

    // Test 4: Read-only Product Inventory Integrity Check (no negative stock, currentStock matches store buckets)
    const t4Start = Date.now();
    try {
      const prodDoc = await store.getSingleDoc('products');
      const prodList: any[] = Array.isArray(prodDoc.payload) ? prodDoc.payload : [];
      let negativeCount = 0;
      let driftCount = 0;
      for (const p of prodList) {
        if (!p || typeof p !== 'object') continue;
        const tpb = Math.max(1, Number(p.ticketsPerBook || 100));
        let sum = 0;
        for (const sk of ['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC']) {
          const b = Number(p[sk]?.books ?? 0);
          const l = Number(p[sk]?.looseTickets ?? 0);
          if (b < 0 || l < 0) negativeCount++;
          sum += Math.max(0, b) * tpb + Math.max(0, l);
        }
        if (p.currentStock !== undefined && Number(p.currentStock) !== sum) {
          driftCount++;
        }
      }
      const integrityOk = negativeCount === 0 && driftCount === 0;
      testResults.push({
        test: '商品庫存完整性檢核',
        status: integrityOk ? 'PASS' : 'FAIL',
        durationMs: Date.now() - t4Start,
        details: `共檢核 ${prodList.length} 款商品：負數庫存 ${negativeCount} 筆、總張數漂移 ${driftCount} 筆`
      });
    } catch {
      testResults.push({
        test: '商品庫存完整性檢核',
        status: 'FAIL',
        durationMs: Date.now() - t4Start,
        details: '無法讀取商品主檔進行完整性檢核'
      });
    }

    const allPassed = testResults.every(r => r.status === 'PASS');
    res.json({
      ok: allPassed,
      overallStatus: allPassed ? 'HEALTHY' : 'WARNING',
      timestamp: taipeiOffsetIso(),
      tests: testResults
    });
  }));

  // Per-instance rate limiter only for AI prompt abuse protection (non-business data)
  const rateLimitMap = new Map<string, { count: number; resetTime: number }>();

  app.post(['/api/ai/advise', '/api/ai/advisor', '/api/ai/advise/stream'], async (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const rateData = rateLimitMap.get(ip) || { count: 0, resetTime: now + 60000 };

    if (now > rateData.resetTime) {
      rateData.count = 0;
      rateData.resetTime = now + 60000;
    }

    if (rateData.count >= 30) {
      return res.status(429).json({
        ok: false,
        status: 'RATE_LIMITED',
        error: '請求頻率過高，請稍後再試。'
      });
    }

    rateData.count++;
    rateLimitMap.set(ip, rateData);

    const { query, inventoryContext, history, stream: requestedStream } = req.body || {};

    if (typeof query === 'string' && query.length > 2000) {
      return res.status(400).json({
        ok: false,
        status: 'BAD_REQUEST',
        error: '查詢字串過長，上限為 2000 字元。'
      });
    }

    const ai = options.geminiClient || getGeminiClient();

    if (!ai) {
      return res.status(503).json({
        ok: false,
        status: 'UNAVAILABLE',
        error: 'Gemini AI 服務目前不可用：未檢測到 GEMINI_API_KEY 金鑰配置。'
      });
    }

    const wantStream = req.path.endsWith('/stream') || requestedStream !== false;
    const targetModel = 'gemini-2.5-flash';

    try {
      const sanitizedContext = compactInventoryContextForAi(inventoryContext, 3000);
      const compactHistory = Array.isArray(history)
        ? history
            .slice(-3)
            .map((h: any) => String(h?.text || h || '').trim().slice(0, 180))
            .filter(Boolean)
            .join('\n')
        : '';

      const cleanQuery =
        typeof query === 'string' && query.trim()
          ? query.trim().slice(0, 1200)
          : '請分析目前彩券庫存水位、熱銷補貨調撥建議、防呆防損措施。';

      const prompt = `你是台灣彩券與連鎖零售 WMS 進銷存顧問專家。請依以下精簡庫存與營運摘要，用繁體中文提供簡潔可執行的建議：
即時資料摘要:
${sanitizedContext}${compactHistory ? `\n近期對話摘要:\n${compactHistory}` : ''}

查詢焦點:
${cleanQuery}

請精要條列輸出：
1. 關鍵缺貨風險與各店調撥建議
2. 庫存週轉與熱銷面額分析
3. 現場掃描防呆與稽核建議`;

      if (wantStream) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('Connection', 'keep-alive');
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        const streamResp = await ai.models.generateContentStream({
          model: targetModel,
          contents: prompt
        });

        let hasWrittenChunk = false;
        for await (const chunk of streamResp) {
          const piece = typeof chunk?.text === 'string' ? chunk.text : '';
          if (piece) {
            hasWrittenChunk = true;
            res.write(piece);
          }
        }
        if (!hasWrittenChunk) {
          res.write('分析完成。');
        }
        res.end();
        return;
      }

      // 非串流相容模式（stream === false）仍統一透過 generateContentStream 聚合回傳，徹底淘汰阻塞式 generateContent
      const streamResp = await ai.models.generateContentStream({
        model: targetModel,
        contents: prompt
      });
      let aggregatedText = '';
      for await (const chunk of streamResp) {
        if (typeof chunk?.text === 'string' && chunk.text) {
          aggregatedText += chunk.text;
        }
      }

      return res.json({
        ok: true,
        analysis: aggregatedText || '分析完成。',
        model: targetModel
      });
    } catch (err: any) {
      console.error('Gemini API stream failed:', err);
      if (res.headersSent) {
        try {
          res.write(`\n\n[系統提示] AI 顧問串流中斷：${err?.message || '未知錯誤'}`);
          res.end();
        } catch {}
        return;
      }
      return res.status(500).json({
        ok: false,
        status: 'ERROR',
        error: 'AI 顧問分析處理失敗：' + (err?.message || '未知錯誤')
      });
    }
  });

  app.use((err: any, _req: Request, res: Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    if (isStoreDomainError(err)) {
      return res.status(err.statusCode).json({
        ok: false,
        errorCode: err.code,
        error: err.message,
        ...(err.details ? { details: err.details } : {})
      });
    }
    if (err instanceof Error && err.message.startsWith('Cloud Run shared Firestore unavailable')) {
      return res.status(503).json({
        ok: false,
        errorCode: 'SHARED_FIRESTORE_UNAVAILABLE',
        error: '共用資料庫暫時無法確認讀寫結果，請重新查詢同步狀態。'
      });
    }
    console.error('[Server] Unhandled API error:', err?.code || err?.message || err);
    return res.status(500).json({
      ok: false,
      errorCode: 'INTERNAL_SERVER_ERROR',
      error: '伺服器暫時發生異常，請稍後重試。'
    });
  });

  return app;
}

async function startServer() {
  const app = createExpressApp();
  const PORT = Number(process.env.PORT) || 3000;

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        etag: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          }
        }
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lottery Cloud WMS stateless server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VITEST && !process.env.NODE_TEST_CONTEXT && !process.argv.includes('--test')) {
  void startServer();
}

