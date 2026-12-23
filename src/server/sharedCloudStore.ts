import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  memoryLocalCache,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  writeBatch,
  runTransaction,
  increment,
  type Firestore
} from 'firebase/firestore';
import { DEFAULT_CF_CREDENTIAL_HASH } from '../utils/scratchData';
import { taipeiOffsetIso } from '../utils/taipeiTime';
import {
  SaleStockValidationError,
  buildScopedSaleIdentityKey,
  isValidStockKey,
  validateNewSalesAgainstStockDeltas,
  validateNoDuplicateSoldTickets,
  validateNoDuplicateVoidOrRevert
} from '../utils/saleStockConsistency';

export type StoreDomainErrorCode =
  | 'INVALID_STOCK_INPUT'
  | 'INSUFFICIENT_STOCK'
  | 'INVALID_STOCK_RESULT'
  | 'PRODUCT_NOT_FOUND'
  | 'IDEMPOTENCY_CONFLICT'
  | 'SALE_STOCK_MISMATCH'
  | 'DISCONTINUED_PRODUCT'
  | 'SALE_AMOUNT_MISMATCH'
  | 'DUPLICATE_TICKET_SOLD'
  | 'ALREADY_VOIDED_OR_REVERTED'
  | 'UNVERIFIED_COMMIT'
  | 'COMMIT_CONTENT_MISMATCH';

export class StoreDomainError extends Error {
  readonly code: StoreDomainErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, any>;

  constructor(
    code: StoreDomainErrorCode,
    statusCode: number,
    message?: string,
    details?: Record<string, any>
  ) {
    super(message || code);
    this.name = 'StoreDomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function isStoreDomainError(err: unknown): err is StoreDomainError {
  return (
    err instanceof StoreDomainError ||
    (Boolean(err) &&
      typeof err === 'object' &&
      (err as any).name === 'StoreDomainError' &&
      typeof (err as any).code === 'string' &&
      typeof (err as any).statusCode === 'number')
  );
}

/**
 * P0-01 嚴格散票扣庫純函式：
 * - 驗證本數、散張、每本張數與銷售張數皆為安全整數且範圍合法
 * - 庫存不足時直接拋出 INSUFFICIENT_STOCK，禁止以歸零方式掩蓋負本數
 */
export function sellTickets(
  books: number,
  loose: number,
  perBook: number,
  qty: number
): { books: number; looseTickets: number; opened: number } {
  if (
    ![books, loose, perBook, qty].every(Number.isSafeInteger) ||
    books < 0 ||
    loose < 0 ||
    perBook <= 0 ||
    qty <= 0
  ) {
    throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT', {
      books,
      loose,
      perBook,
      qty
    });
  }
  const opened = Math.max(0, Math.ceil((qty - loose) / perBook));
  if (opened > books) {
    throw new StoreDomainError('INSUFFICIENT_STOCK', 409, 'INSUFFICIENT_STOCK', {
      books,
      loose,
      perBook,
      qty,
      requiredBooks: opened
    });
  }
  const remaining = loose + opened * perBook - qty;
  if (!Number.isSafeInteger(remaining) || remaining < 0) {
    throw new StoreDomainError('INVALID_STOCK_RESULT', 400, 'INVALID_STOCK_RESULT', {
      books,
      loose,
      perBook,
      qty,
      remaining
    });
  }
  return { books: books - opened, looseTickets: remaining, opened };
}

export interface IdempotencyOpRecord {
  id: string;
  opKey: string;
  token: string;
  orgId: string;
  storeId: string;
  opType: string;
  digest: string;
  version: number;
  lastUpdated: string;
  createdAt: string;
  updatedProducts?: any[];
  clientId?: string;
}

export interface DocMetaEntry {
  updatedAt: string;
  timestamp: number;
  clientId?: string;
}

export interface CommittedSyncEventRecord {
  eventId: string;
  eventSeq: number;
  type: string;
  version: number;
  timestamp: number;
  committedAt: string;
  instanceId: string;
  storeId?: string;
  clientId?: string;
  docKey?: string;
  canonicalKey?: string;
  docKeys?: string[];
  saleId?: string;
  opId?: string;
  digest?: string;
  items?: any[];
  deletedIds?: string[];
  removeKeys?: string[];
  upserts?: Record<string, any>;
  deletes?: Record<string, string[]>;
  stockDeltas?: StockDeltaInput[];
  updatedProducts?: any[];
}

export interface ServerDbData {
  version: number;
  lastUpdated: string;
  documents: Record<string, any>;
  __meta?: Record<string, DocMetaEntry>;
  __idempotencyOps?: Record<string, IdempotencyOpRecord>;
  __committedEvents?: CommittedSyncEventRecord[];
  __eventSeq?: number;
  __minAvailableEventSeq?: number;
}

export interface StockDeltaInput {
  productId: string;
  stockKey: 'stockHQ' | 'stockBranchA' | 'stockBranchB' | 'stockBranchC' | string;
  dBooks: number;
  dLoose: number;
  dOpened?: number;
  dInTransit?: number;
  ticketsPerBook?: number;
  gameNo?: string;
  name?: string;
  denomination?: number;
}

export interface WorkstationLockEntry {
  lockKey: string;
  workstation: string;
  barcode: string;
  storePlace: string;
  timestamp: number;
  blockedCount: number;
}

const CLOUD_COLLECTION = 'scratch_lottery_store';
const IDEMPOTENCY_COLLECTION = 'scratch_idempotency_ops_v1';
const SYNC_META_DOC_KEY = 'scratch_sync_meta_v1';
const SYNC_EVENTS_DOC_KEY = 'scratch_sync_events_v1';
const MAX_COMMITTED_EVENTS_RETENTION = 500;
const ATOMIC_COUNTERS_DOC_KEY = 'scratch_atomic_counters_v1';
const DM_LOCKS_DOC_KEY = 'scratch_dm_locks_v1';
const WS_DEVICES_DOC_KEY = 'scratch_workstation_devices_v1';
const SCAN_LOGS_DOC_KEY = 'scratch_ft6800_scan_logs_v1';
const STORE_SCOPED_SERVER_CANONICAL_KEYS = new Set([
  'scratch_sales_v1',
  'scratch_inventory_tx_v1',
  'scratch_shift_handovers_v1',
  'scratch_stock_adjustments_v1',
  'scratch_stocktake_v1'
]);

const VOLATILE_DIGEST_KEYS = new Set([
  'timestamp',
  'updatedAt',
  '_updatedAt',
  'clientId',
  '_clientId',
  'syncedAt',
  'retryCount',
  'lastRetryAt',
  'requestId',
  'lastUpdated'
]);

function stripVolatileForDigest(val: any): any {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(stripVolatileForDigest);
  const out: Record<string, any> = {};
  for (const k of Object.keys(val).sort()) {
    if (VOLATILE_DIGEST_KEYS.has(k)) continue;
    const v = val[k];
    if (v === undefined) continue;
    out[k] = stripVolatileForDigest(v);
  }
  return out;
}

function isProdOpsTokenRecordedForStore(
  prodDocData: any,
  token: string | undefined,
  storeId: string | undefined
): boolean {
  if (!token) return false;
  const opsArr: string[] = Array.isArray(prodDocData?.ops) ? prodDocData.ops.map(String) : [];
  if (!opsArr.includes(token)) return false;
  const cleanStore = typeof storeId === 'string' ? storeId.trim() : '';
  const pairsArr: string[] = Array.isArray(prodDocData?.opStorePairs)
    ? prodDocData.opStorePairs.map(String)
    : [];
  if (pairsArr.length > 0 && cleanStore && cleanStore !== 'global') {
    const suffix = `::${token}`;
    const scopedForToken = pairsArr.filter(entry => entry.endsWith(suffix));
    if (scopedForToken.length > 0) {
      return scopedForToken.includes(`${cleanStore}::${token}`);
    }
  }
  return true;
}

function buildNextProdOpsAndPairs(
  prodDocData: any,
  token: string | undefined,
  storeId: string | undefined
): { nextOps: string[]; nextOpStorePairs?: string[] } {
  const existingOps: string[] = Array.isArray(prodDocData?.ops) ? prodDocData.ops.map(String) : [];
  const existingPairs: string[] = Array.isArray(prodDocData?.opStorePairs)
    ? prodDocData.opStorePairs.map(String)
    : [];
  if (!token) {
    return {
      nextOps: existingOps,
      nextOpStorePairs: existingPairs.length > 0 ? existingPairs.slice(-300) : undefined
    };
  }
  const nextOps = [...existingOps, token].slice(-300);
  const cleanStore = typeof storeId === 'string' ? storeId.trim() : '';
  const nextPairs =
    cleanStore && cleanStore !== 'global'
      ? [...existingPairs, `${cleanStore}::${token}`].slice(-300)
      : existingPairs.slice(-300);
  return {
    nextOps,
    nextOpStorePairs: nextPairs.length > 0 ? nextPairs : undefined
  };
}

function buildIdempotencyKeyParts(params: {
  saleId?: string;
  opId?: string;
  orgId?: string;
  storeId?: string;
  opType?: string;
  defaultOpType: string;
}): {
  token: string;
  orgId: string;
  storeId: string;
  opType: string;
  opKey: string;
  opDocId: string;
} | null {
  const rawToken = typeof params.saleId === 'string' && params.saleId.trim()
    ? params.saleId.trim()
    : typeof params.opId === 'string' && params.opId.trim()
    ? params.opId.trim()
    : '';
  if (!rawToken) return null;
  const orgId = (params.orgId || 'default').trim() || 'default';
  const storeId = (params.storeId || 'global').trim() || 'global';
  const opType = (params.opType || (params.saleId ? 'sale' : params.defaultOpType)).trim();
  const opKey = `org=${orgId}|store=${storeId}|type=${opType}|id=${rawToken}`;
  const opDocId = `op_${crypto.createHash('sha256').update(opKey).digest('hex').slice(0, 48)}`;
  return { token: rawToken, orgId, storeId, opType, opKey, opDocId };
}

function computeCanonicalDigest(payload: any): string {
  const normalized = stripVolatileForDigest(payload);
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

// Per-file async serialization queue so concurrent disk transactions on the same JSON file never race
const diskFileTxChains = new Map<string, Promise<any>>();

const MAC1_SERVER_BASELINE_ISO = '2026-11-23T07:08:00.000Z';

export const SERVER_DOC_ALIASES: Record<string, string> = {
  products: 'scratch_products_v1',
  purchase_orders: 'scratch_purchase_orders_v1',
  transfers: 'scratch_transfers_v1',
  sales: 'scratch_sales_v1',
  shift_handovers: 'scratch_shift_handovers_v1',
  stocktake: 'scratch_stocktake_v1',
  offline_queue: 'scratch_offline_queue_v1',
  accounts: 'scratch_accounts_v1',
  inventory_tx: 'scratch_inventory_tx_v1',
  stock_adjustments: 'scratch_stock_adjustments_v1',
  audit_logs: 'scratch_audit_logs_v1',
  login_logs: 'scratch_login_logs_v1',
  hq_config: 'scratch_hq_config_v1',
  sold_tickets: 'scratch_sold_tickets_v1',
  redeemed_tickets: 'scratch_redeemed_tickets_v1',
  bank_statements: 'scratch_bank_statements_v1',
  dr_backups: 'scratch_dr_backups_v1',
  ft6800_scan_logs: SCAN_LOGS_DOC_KEY,
  workstation_devices: WS_DEVICES_DOC_KEY,
  scratch_products_v1: 'products',
  scratch_purchase_orders_v1: 'purchase_orders',
  scratch_pos_v1: 'purchase_orders',
  scratch_transfers_v1: 'transfers',
  scratch_sales_v1: 'sales',
  scratch_shift_handovers_v1: 'shift_handovers',
  scratch_stocktake_v1: 'stocktake',
  scratch_offline_queue_v1: 'offline_queue',
  scratch_accounts_v1: 'accounts',
  scratch_users_v1: 'accounts',
  scratch_inventory_tx_v1: 'inventory_tx',
  scratch_stock_adjustments_v1: 'stock_adjustments',
  scratch_stock_adj_v1: 'stock_adjustments',
  scratch_audit_logs_v1: 'audit_logs',
  scratch_login_logs_v1: 'login_logs',
  scratch_hq_config_v1: 'hq_config',
  scratch_sold_tickets_v1: 'sold_tickets',
  scratch_redeemed_tickets_v1: 'redeemed_tickets',
  scratch_bank_statements_v1: 'bank_statements',
  scratch_dr_backups_v1: 'dr_backups',
  deleted_product_ids: 'scratch_deleted_product_ids_v1',
  scratch_deleted_product_ids_v1: 'deleted_product_ids',
  [SCAN_LOGS_DOC_KEY]: 'ft6800_scan_logs',
  [WS_DEVICES_DOC_KEY]: 'workstation_devices'
};

const APPEND_MERGE_DOC_KEYS = new Set([
  'purchase_orders',
  'scratch_purchase_orders_v1',
  'scratch_pos_v1',
  'inventory_tx',
  'scratch_inventory_tx_v1',
  'sales',
  'scratch_sales_v1',
  'transfers',
  'scratch_transfers_v1',
  'stock_adjustments',
  'scratch_stock_adjustments_v1',
  'shift_handovers',
  'scratch_shift_handovers_v1',
  'sold_tickets',
  'scratch_sold_tickets_v1',
  'login_logs',
  'scratch_login_logs_v1'
]);

const ARCHIVE_DOC_KEYS = new Set<string>([
  'scratch_sales_v1',
  'scratch_inventory_tx_v1',
  'scratch_sold_tickets_v1',
  'scratch_purchase_orders_v1',
  'scratch_transfers_v1',
  'scratch_stock_adjustments_v1',
  'scratch_stocktake_v1',
  'scratch_shift_handovers_v1',
  'scratch_redeemed_tickets_v1',
  'scratch_audit_logs_v1',
  'scratch_login_logs_v1'
]);
const SERVER_MAIN_MAX_ROWS = 280;
const SERVER_MAIN_KEEP_ROWS = 220;
const SERVER_ARCHIVE_CHUNK_MAX_ROWS = 280;
const SERVER_DOC_MAX_BYTES = 350 * 1024;
const SERVER_REMOVED_MAX = 3000;

const KNOWN_CANONICAL_DOC_KEYS = [
  'scratch_products_v1',
  'scratch_purchase_orders_v1',
  'scratch_transfers_v1',
  'scratch_sales_v1',
  'scratch_shift_handovers_v1',
  'scratch_stocktake_v1',
  'scratch_offline_queue_v1',
  'scratch_accounts_v1',
  'scratch_inventory_tx_v1',
  'scratch_stock_adjustments_v1',
  'scratch_audit_logs_v1',
  'scratch_login_logs_v1',
  'scratch_hq_config_v1',
  'scratch_sold_tickets_v1',
  'scratch_redeemed_tickets_v1',
  'scratch_bank_statements_v1',
  'scratch_dr_backups_v1',
  'scratch_deleted_product_ids_v1',
  SCAN_LOGS_DOC_KEY,
  WS_DEVICES_DOC_KEY
];

export function getCanonicalServerDocKey(docKey: string): string {
  if (docKey.startsWith('scratch_')) return docKey;
  const alias = SERVER_DOC_ALIASES[docKey];
  if (alias && alias.startsWith('scratch_')) return alias;
  return docKey;
}

export function getServerDocKeyAliases(docKey: string): string[] {
  const alias = SERVER_DOC_ALIASES[docKey];
  return alias && alias !== docKey ? [docKey, alias] : [docKey];
}

export function isValidSyncDocKey(docKey: unknown): docKey is string {
  return (
    typeof docKey === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(docKey) &&
    docKey !== '__proto__' &&
    docKey !== 'constructor' &&
    docKey !== 'prototype'
  );
}

function sanitizeFirestoreNode(val: any): any {
  if (val === undefined || val === null) return null;
  const t = typeof val;
  if (t === 'string' || t === 'boolean') return val;
  if (t === 'number') return Number.isFinite(val) ? val : null;
  if (t !== 'object') return null;
  if (val instanceof Date) return Number.isFinite(val.getTime()) ? val.toISOString() : null;
  if (Array.isArray(val)) {
    const arr = new Array(val.length);
    for (let i = 0; i < val.length; i++) {
      arr[i] = sanitizeFirestoreNode(val[i]);
    }
    return arr;
  }
  const out: Record<string, any> = {};
  for (const k of Object.keys(val)) {
    const v = val[k];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    out[k] = sanitizeFirestoreNode(v);
  }
  return out;
}

function sanitizeFirestoreValue<T>(data: T): T {
  if (data === undefined || data === null) return null as any;
  return sanitizeFirestoreNode(data) as T;
}

export function migrateMac1AccountsPayload(payload: any): { updated: boolean; records: any } {
  if (!Array.isArray(payload)) return { updated: false, records: payload };
  let updated = false;
  const records = payload.map((acc: any) => {
    if (!acc || typeof acc !== 'object') return acc;
    const uLower = String(acc.username || '').trim().toLowerCase();
    if (uLower !== 'ma-c1') return acc;
    const hasPostBaselinePwd = Boolean(acc.passwordUpdatedAt && String(acc.passwordUpdatedAt) >= MAC1_SERVER_BASELINE_ISO);
    if (!hasPostBaselinePwd && acc.passwordHash !== DEFAULT_CF_CREDENTIAL_HASH) {
      updated = true;
      const next = { ...acc, passwordHash: DEFAULT_CF_CREDENTIAL_HASH, mustChangePassword: false };
      delete next.passwordUpdatedAt;
      return next;
    }
    return acc;
  });
  return { updated, records };
}

export function mergeAuditLogsAppendOnly(existingLogs: any[], incomingLogs: any[]): any[] {
  const existingArray = Array.isArray(existingLogs) ? existingLogs : [];
  const incomingArray = Array.isArray(incomingLogs) ? incomingLogs : [];
  const existingMap = new Map<string, any>();
  for (const log of existingArray) {
    if (log && log.id) {
      existingMap.set(log.id, { ...log, immutable: true });
    }
  }
  const newEntries: any[] = [];
  for (const inc of incomingArray) {
    if (inc && inc.id && !existingMap.has(inc.id)) {
      newEntries.push({ ...inc, immutable: true });
      existingMap.set(inc.id, { ...inc, immutable: true });
    }
  }
  return [...newEntries, ...Array.from(existingMap.values()).filter(e => !newEntries.some(n => n.id === e.id))];
}

export function inferPayloadTimestampMs(payload: any): number {
  if (!Array.isArray(payload) || payload.length === 0) return 0;
  let maxMs = 0;
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const candidates = [
      item.updatedAt,
      item.receivedAt,
      item.timestamp,
      item.saleDate,
      item.soldAt,
      item.adjustedAt,
      item.voidedAt,
      item.createdAt
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) {
        const ms = Date.parse(c);
        if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
      } else if (typeof c === 'number' && Number.isFinite(c) && c > maxMs) {
        maxMs = c;
      }
    }
  }
  return maxMs;
}

function soldTicketServerKey(item: any): string {
  const serial = String(item?.serial || item?.ticketSerial || '');
  return serial ? `${serial}::${item.saleId || item.saleNo || ''}` : '';
}

export function mergeServerCollectionNonDestructive(existingList: any[], incomingList: any[], docKey: string): any[] {
  const existingArr = Array.isArray(existingList) ? existingList : [];
  const incomingArr = Array.isArray(incomingList) ? incomingList : [];
  if (existingArr.length === 0) return incomingArr;
  if (incomingArr.length === 0) return existingArr;

  const canonical = getCanonicalServerDocKey(docKey);
  const isSoldTickets = canonical === 'scratch_sold_tickets_v1';
  const isStoreScoped = STORE_SCOPED_SERVER_CANONICAL_KEYS.has(canonical);
  const getKey = (item: any): string => {
    if (!item || typeof item !== 'object') return '';
    if (isStoreScoped && item.id) {
      const st = String(item.storeId || item.targetStore || '').trim();
      return st ? `${st}::${String(item.id)}` : String(item.id);
    }
    if (item.id) return String(item.id);
    if (isSoldTickets) return soldTicketServerKey(item);
    return '';
  };

  const mergedMap = new Map<string, any>();
  for (const ex of existingArr) {
    const k = getKey(ex);
    if (k) mergedMap.set(k, ex);
  }
  const newFront: any[] = [];
  for (const inc of incomingArr) {
    const k = getKey(inc);
    if (!k) continue;
    if (!mergedMap.has(k)) {
      newFront.push(inc);
      mergedMap.set(k, inc);
    } else {
      const prev = mergedMap.get(k);
      const prevRec = Array.isArray(prev?.items)
        ? prev.items.reduce((s: number, i: any) => s + Number(i?.receivedBooks || 0), 0)
        : 0;
      const incRec = Array.isArray(inc?.items)
        ? inc.items.reduce((s: number, i: any) => s + Number(i?.receivedBooks || 0), 0)
        : 0;
      const prevTs = inferPayloadTimestampMs([prev]);
      const incTs = inferPayloadTimestampMs([inc]);
      if (isSoldTickets) {
        if (prev?.status === 'SOLD' || inc?.status !== 'SOLD') mergedMap.set(k, { ...prev, ...inc });
      } else if (inc?.status === 'voided' && prev?.status !== 'voided') {
        mergedMap.set(k, { ...prev, ...inc });
      } else if (incRec >= prevRec && incTs >= prevTs) {
        mergedMap.set(k, { ...prev, ...inc });
      }
    }
  }
  const newFrontSet = new Set<any>(newFront);
  return [...newFront, ...Array.from(mergedMap.values()).filter(v => !newFrontSet.has(v))];
}

function compactServerItem(colOrDocKey: string, item: any): any {
  if (!item || typeof item !== 'object') return item;
  const key = getCanonicalServerDocKey(colOrDocKey);
  if (key === 'scratch_products_v1') {
    if (item.activeBookInventory && typeof item.activeBookInventory === 'object') {
      const compactInv: Record<string, any[]> = {};
      for (const [stKey, books] of Object.entries(item.activeBookInventory)) {
        if (Array.isArray(books)) {
          const activeBooks: any[] = [];
          const closedBooks: any[] = [];
          for (const b of books) {
            if (!b || typeof b !== 'object') continue;
            const { ticketBarcodes: _omitBarcodes, ...restBook } = b;
            if (restBook.status === 'SOLD_OUT' || restBook.status === 'RETURNED') {
              closedBooks.push(restBook);
            } else {
              activeBooks.push(restBook);
            }
          }
          compactInv[stKey] = [...activeBooks.slice(0, 150), ...closedBooks.slice(0, 60)];
        }
      }
      return { ...item, activeBookInventory: compactInv };
    }
    return item;
  }
  if (key === 'scratch_purchase_orders_v1') {
    if (Array.isArray(item.items)) {
      return {
        ...item,
        items: item.items.map((poItem: any) => {
          if (!poItem || !Array.isArray(poItem.scannedBooks)) return poItem;
          return {
            ...poItem,
            scannedBooks: poItem.scannedBooks.map((sb: any) => {
              if (!sb || typeof sb !== 'object') return sb;
              const { ticketBarcodes: _omitSbBarcodes, ...restSb } = sb;
              return restSb;
            })
          };
        })
      };
    }
  }
  return item;
}

function compactPayloadForFirestore(docKey: string, payload: any): any {
  if (!Array.isArray(payload)) return compactServerItem(docKey, payload);
  const canonical = getCanonicalServerDocKey(docKey);
  if (canonical === 'scratch_deleted_product_ids_v1') {
    return payload.slice(-1000);
  }
  return payload.slice(0, 400).map(it => compactServerItem(canonical, it));
}

function serverRecordKey(canonical: string, item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (canonical === 'scratch_sold_tickets_v1') {
    return soldTicketServerKey(item) || String(item.id || '');
  }
  if (STORE_SCOPED_SERVER_CANONICAL_KEYS.has(canonical) && item.id !== undefined && item.id !== null) {
    const st = String(item.storeId || item.targetStore || '').trim();
    return st ? `${st}::${String(item.id)}` : String(item.id);
  }
  return item.id !== undefined && item.id !== null ? String(item.id) : '';
}

function buildServerScopedReplicaDocId(canonical: string, item: any): string {
  const rawId = String(item?.id ?? '').trim();
  if (!rawId) return '';
  if (!STORE_SCOPED_SERVER_CANONICAL_KEYS.has(canonical) && canonical !== 'scratch_purchase_orders_v1') {
    return rawId;
  }
  const st = String(item?.storeId || item?.targetStore || '').trim();
  if (!st || st === 'global' || st === 'ALL' || st.startsWith('UNKNOWN')) {
    return rawId;
  }
  const org = String(item?.orgId || '').trim();
  const prefix = org && org !== 'default-org' ? `${org}__${st}__` : `${st}__`;
  return rawId.startsWith(prefix) ? rawId : `${prefix}${rawId}`;
}

function detectCrossStoreSameIdSet(canonical: string, rows: any[]): Set<string> {
  const collisions = new Set<string>();
  if (!Array.isArray(rows) || rows.length === 0) return collisions;
  if (!STORE_SCOPED_SERVER_CANONICAL_KEYS.has(canonical) && canonical !== 'scratch_purchase_orders_v1') {
    return collisions;
  }
  const storesById = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) continue;
    const id = String(r.id).trim();
    if (!id) continue;
    const org = String(r.orgId || 'default-org').trim() || 'default-org';
    const st = String(r.storeId || r.targetStore || '').trim();
    if (!st) continue;
    let set = storesById.get(id);
    if (!set) {
      set = new Set<string>();
      storesById.set(id, set);
    }
    set.add(`${org}::${st}`);
    if (set.size > 1) {
      collisions.add(id);
    }
  }
  return collisions;
}

function serverRecordTimeMs(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  const raw =
    item.timestamp ||
    item.soldAt ||
    item.saleDate ||
    item.receivedAt ||
    item.createdAt ||
    item.orderDate ||
    item.updatedAt ||
    item.handoverTime;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const str = String(raw || '').trim();
  if (!str) return 0;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return Date.parse(`${str}T23:59:59+08:00`) || 0;
  const iso = str.replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}+08:00`) || 0;
}

function sortServerRowsNewestFirst(rows: any[]): any[] {
  if (!rows.some(x => serverRecordTimeMs(x) > 0)) return rows;
  return rows
    .map((x, i) => ({ x, i, t: serverRecordTimeMs(x) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map(e => e.x);
}

function canonicalServerJson(v: any): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .filter(k => x[k] !== undefined && x[k] !== null)
            .map(k => [k, x[k]])
        )
      : x
  );
}

const cachedServerRowByteLength = new WeakMap<object, number>();

function measureServerRowBytes(row: any): number {
  if (row && typeof row === 'object') {
    const hit = cachedServerRowByteLength.get(row);
    if (hit !== undefined) return hit;
    const len = Buffer.byteLength(JSON.stringify(row) || '', 'utf8');
    cachedServerRowByteLength.set(row, len);
    return len;
  }
  return Buffer.byteLength(JSON.stringify(row) || '', 'utf8');
}

function splitServerOverflow(compactRows: any[]): { main: any[]; chunks: any[][] } {
  const sizes = compactRows.map(measureServerRowBytes);
  let total = sizes.reduce((a, b) => a + b, 0);
  if (compactRows.length <= SERVER_MAIN_MAX_ROWS && total <= SERVER_DOC_MAX_BYTES) {
    return { main: compactRows, chunks: [] };
  }
  let keep = compactRows.length;
  while (keep > 1 && (keep > SERVER_MAIN_KEEP_ROWS || total > SERVER_DOC_MAX_BYTES * 0.75)) {
    keep--;
    total -= sizes[keep];
  }
  const chunks: any[][] = [];
  let cur: any[] = [];
  let curBytes = 0;
  for (let i = compactRows.length - 1; i >= keep; i--) {
    if (
      cur.length > 0 &&
      (cur.length >= SERVER_ARCHIVE_CHUNK_MAX_ROWS || curBytes + sizes[i] > SERVER_DOC_MAX_BYTES)
    ) {
      chunks.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(compactRows[i]);
    curBytes += sizes[i];
  }
  if (cur.length > 0) chunks.push(cur);
  return { main: compactRows.slice(0, keep), chunks };
}

export interface FirestoreAdapter {
  db: any;
  doc: typeof doc;
  getDoc: typeof getDoc;
  getDocFromServer: typeof getDocFromServer;
  setDoc: typeof setDoc;
  writeBatch: typeof writeBatch;
  runTransaction: typeof runTransaction;
  increment: typeof increment;
}

function isStrictMultiInstanceCloudRun(): boolean {
  const kSvc = String(process.env.K_SERVICE || '').trim();
  if (!kSvc) return false;
  if (kSvc.startsWith('ais-dev-') && process.env.NODE_ENV !== 'production') {
    return false;
  }
  return true;
}

function createDefaultFirestoreAdapter(): FirestoreAdapter | null {
  try {
    // In single-instance AI Studio preview (ais-dev-*), the browser client connects directly to Firestore with Firebase Auth,
    // whereas the Node server Web SDK has no user auth context against zero-trust firestore.rules.
    if (String(process.env.K_SERVICE || '').startsWith('ais-dev-') && process.env.NODE_ENV !== 'production') {
      return null;
    }
    const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const rawCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    if (!rawCfg?.projectId || !rawCfg?.apiKey) return null;

    const appName = 'server-stateless-firestore';
    const existing = getApps().find(a => a.name === appName);
    const firebaseApp = existing || initializeApp(rawCfg, appName);
    const databaseId = rawCfg.firestoreDatabaseId || '(default)';

    let fsInstance: Firestore;
    try {
      fsInstance = initializeFirestore(
        firebaseApp,
        {
          localCache: memoryLocalCache()
        },
        databaseId
      );
    } catch {
      fsInstance = getFirestore(firebaseApp, databaseId);
    }

    return {
      db: fsInstance,
      doc,
      getDoc,
      getDocFromServer,
      setDoc,
      writeBatch,
      runTransaction,
      increment
    };
  } catch (err) {
    console.warn('[SharedCloudStore] Failed to initialize Firestore adapter, using disk fallback:', err);
    return null;
  }
}

export interface SharedCloudStoreOptions {
  instanceId?: string;
  dbFilePath?: string;
  firestoreAdapter?: FirestoreAdapter | null;
  disableFirestore?: boolean;
  operationTimeoutMs?: number;
}

/**
 * 無狀態外部共用儲存引擎 (Stateless External Shared Storage Engine)
 * ----------------------------------------------------------------------------
 * 1. 移除容器內全域變數快取 (`serverDbCache` / `workstationBarcodeLockMap`)，所有 Cloud Run 執行個體皆直接讀寫同一份外部 Firestore (`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`)。
 * 2. 數值欄位更新全面採用資料庫內建原子遞增指令 `increment(...)` 與 `runTransaction(...)`，杜絕「先讀取、加 1、再寫回」的併發覆寫。
 * 3. 讀取使用 `getDocFromServer` 繞過任何執行個體記憶體快取；本機磁碟僅作為無網路環境的即時讀寫備援（每次按需讀檔，絕不駐留過期全域變數）。
 */
export function createSharedCloudStore(options: SharedCloudStoreOptions = {}) {
  const instanceId =
    options.instanceId ||
    `srv_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

  const dataDir =
    process.env.DATA_DIR ||
    process.env.DATA_MOUNT_PATH ||
    path.join(process.cwd(), 'data');
  const dbFile = options.dbFilePath || path.join(dataDir, 'scratch_db.json');

  if (!fs.existsSync(path.dirname(dbFile))) {
    try {
      fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    } catch {}
  }

  const adapter: FirestoreAdapter | null = options.disableFirestore
    ? null
    : options.firestoreAdapter !== undefined
    ? options.firestoreAdapter
    : createDefaultFirestoreAdapter();

  const opTimeoutMs = options.operationTimeoutMs ?? 10000;
  let diskWriteSeq = 0;

  function isFirestorePermissionDenied(err: any): boolean {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || err || '');
    return (
      code === 'permission-denied' ||
      code === 'permission_denied' ||
      /permission[_-]?denied|missing or insufficient permissions/i.test(msg)
    );
  }

  let syncEventsDocDenied = false;
  const inMemoryCommittedEvents: CommittedSyncEventRecord[] = [];
  let inMemoryFastEventSeq = 0;

  function recordInMemoryCommittedEvent(record: CommittedSyncEventRecord): void {
    if (!record) return;
    inMemoryFastEventSeq = Math.max(inMemoryFastEventSeq, Number(record.eventSeq || 0));
    inMemoryCommittedEvents.push(record);
    if (inMemoryCommittedEvents.length > MAX_COMMITTED_EVENTS_RETENTION) {
      inMemoryCommittedEvents.splice(0, inMemoryCommittedEvents.length - MAX_COMMITTED_EVENTS_RETENTION);
    }
  }

  function withTimeout<T>(promise: Promise<T>, ms: number = opTimeoutMs): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Shared Firestore op timeout (${ms}ms)`)), ms);
      promise.then(
        v => {
          clearTimeout(timer);
          resolve(v);
        },
        e => {
          clearTimeout(timer);
          reject(e);
        }
      );
    });
  }

  const explicitAdapterProvided = options.firestoreAdapter !== undefined;

  // ---- Stateless Disk Fallback (NEVER stored in a module-global variable!) ----
  const resolvedDbFileKey = path.resolve(dbFile);

  function withDiskTxLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const prev = diskFileTxChains.get(resolvedDbFileKey) || Promise.resolve();
    const next = prev.then(
      () => fn(),
      () => fn()
    );
    const tail = next.then(
      () => undefined,
      () => undefined
    );
    diskFileTxChains.set(resolvedDbFileKey, tail);
    return next;
  }

  let lastDiskMtimeNs = -1n;
  let lastDiskSize = -1n;
  let lastReadonlySnap: ServerDbData | null = null;

  function readDiskSnapshotFresh(): ServerDbData {
    if (isStrictMultiInstanceCloudRun()) {
      throw new Error("Cloud Run shared Firestore unavailable; instance-local fallback is disabled.");
    }
    try {
      if (fs.existsSync(dbFile)) {
        const parsed = JSON.parse(fs.readFileSync(dbFile, 'utf-8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            version: typeof parsed.version === 'number' ? parsed.version : 1,
            lastUpdated: typeof parsed.lastUpdated === 'string' ? parsed.lastUpdated : taipeiOffsetIso(),
            documents: parsed.documents && typeof parsed.documents === 'object' ? parsed.documents : {},
            __meta: parsed.__meta && typeof parsed.__meta === 'object' ? parsed.__meta : {},
            __idempotencyOps:
              parsed.__idempotencyOps && typeof parsed.__idempotencyOps === 'object'
                ? parsed.__idempotencyOps
                : {},
            __committedEvents: Array.isArray(parsed.__committedEvents) ? parsed.__committedEvents : [],
            __eventSeq: typeof parsed.__eventSeq === 'number' ? parsed.__eventSeq : 0,
            __minAvailableEventSeq:
              typeof parsed.__minAvailableEventSeq === 'number' ? parsed.__minAvailableEventSeq : 0
          };
        }
      }
    } catch {}
    return {
      version: 1,
      lastUpdated: taipeiOffsetIso(),
      documents: {},
      __meta: {},
      __idempotencyOps: {},
      __committedEvents: [],
      __eventSeq: 0,
      __minAvailableEventSeq: 0
    };
  }

  function readDiskSnapshotReadonly(): ServerDbData {
    if (isStrictMultiInstanceCloudRun()) {
      throw new Error("Cloud Run shared Firestore unavailable; instance-local fallback is disabled.");
    }
    try {
      if (fs.existsSync(dbFile)) {
        const st = fs.statSync(dbFile, { bigint: true });
        if (lastReadonlySnap !== null && st.mtimeNs === lastDiskMtimeNs && st.size === lastDiskSize) {
          return lastReadonlySnap;
        }
        const fresh = readDiskSnapshotFresh();
        lastDiskMtimeNs = st.mtimeNs;
        lastDiskSize = st.size;
        lastReadonlySnap = fresh;
        return fresh;
      }
    } catch {}
    return readDiskSnapshotFresh();
  }

  function writeDiskSnapshotAtomic(snapshot: ServerDbData, opts: { throwOnError?: boolean } = {}): void {
    const seq = ++diskWriteSeq;
    const tmp = `${dbFile}.tmp.${process.pid}.${Date.now()}.${seq}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf-8');
      fs.renameSync(tmp, dbFile);
      try {
        const st = fs.statSync(dbFile, { bigint: true });
        lastDiskMtimeNs = st.mtimeNs;
        lastDiskSize = st.size;
        lastReadonlySnap = snapshot;
      } catch {
        lastReadonlySnap = null;
      }
    } catch (err) {
      lastReadonlySnap = null;
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
      if (opts.throwOnError) throw err;
    }
  }

  // Immutable write-once archive chunks (`scratch_*_v1__arc_*`) never mutate after creation
  const immutableArchiveChunkCache = new Map<string, any[]>();
  const immutableArchivedRowRefs = new WeakSet<object>();
  const immutableArchiveChunkDigestCache = new Map<string, Map<string, Set<string>>>();
  const immutableArchiveChunkRowMapCache = new Map<string, Map<string, any>>();

  function cacheImmutableArchiveChunk(arcId: string, rows: any[]): void {
    immutableArchiveChunkCache.set(arcId, rows);
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (r && typeof r === 'object') immutableArchivedRowRefs.add(r);
      }
    }
  }

  function getArchiveChunkRowMap(
    canonical: string,
    arcId: string,
    rows: any[],
    isCachedImmutable: boolean
  ): Map<string, any> {
    const cacheKey = `${canonical}::${arcId}`;
    if (isCachedImmutable) {
      const hit = immutableArchiveChunkRowMapCache.get(cacheKey);
      if (hit) return hit;
    }
    const rowMap = new Map<string, any>();
    for (const it of rows) {
      const k = serverRecordKey(canonical, it);
      if (k) rowMap.set(k, it);
    }
    if (isCachedImmutable) {
      immutableArchiveChunkRowMapCache.set(cacheKey, rowMap);
    }
    return rowMap;
  }

  function expandMainPlusTargetedArchiveRows(
    canonical: string,
    snapData: any,
    targetKeys: Set<string>,
    txLoadedChunks: Map<string, any[]>
  ): any[] {
    if (!snapData || !Array.isArray(snapData.payload)) return [];
    const mainRows: any[] = snapData.payload;
    if (!ARCHIVE_DOC_KEYS.has(canonical)) return mainRows;
    const archives: string[] = Array.isArray(snapData.archives) ? snapData.archives.map(String) : [];
    if (archives.length === 0 || targetKeys.size === 0) return mainRows;

    const removedSet = new Set<string>(
      Array.isArray(snapData.removed) ? snapData.removed.map(String) : []
    );
    const clearedAt = Number(snapData.clearedAt || 0);
    const mainKeySet = new Set<string>();
    for (const r of mainRows) {
      const k = serverRecordKey(canonical, r);
      if (k) mainKeySet.add(k);
    }

    const matchedFromArchives = new Map<string, any>();
    for (const arcId of archives) {
      const cachedRows = immutableArchiveChunkCache.get(arcId);
      const txRows = cachedRows ? undefined : txLoadedChunks.get(arcId);
      const rows = cachedRows || txRows;
      if (!rows) continue;
      const rowMap = getArchiveChunkRowMap(canonical, arcId, rows, Boolean(cachedRows));
      for (const tk of targetKeys) {
        if (mainKeySet.has(tk) || removedSet.has(tk)) continue;
        const found = rowMap.get(tk);
        if (found) {
          if (clearedAt > 0 && serverRecordTimeMs(found) > 0 && serverRecordTimeMs(found) <= clearedAt) {
            continue;
          }
          matchedFromArchives.set(tk, found);
        }
      }
    }
    if (matchedFromArchives.size === 0) return mainRows;
    return [...mainRows, ...Array.from(matchedFromArchives.values())];
  }

  function getArchiveChunkDigestMap(
    canonical: string,
    arcId: string,
    rows: any[],
    isCachedImmutable: boolean
  ): Map<string, Set<string>> {
    const cacheKey = `${canonical}::${arcId}`;
    if (isCachedImmutable) {
      const hit = immutableArchiveChunkDigestCache.get(cacheKey);
      if (hit) return hit;
    }
    const idx = new Map<string, Set<string>>();
    for (const it of rows) {
      const k = serverRecordKey(canonical, it);
      if (!k) continue;
      let set = idx.get(k);
      if (!set) {
        set = new Set<string>();
        idx.set(k, set);
      }
      set.add(canonicalServerJson(it));
    }
    if (isCachedImmutable) {
      immutableArchiveChunkDigestCache.set(cacheKey, idx);
    }
    return idx;
  }

  function filterUnarchivedRowsFast(
    canonical: string,
    nextPayload: any[],
    snapData: any,
    existingArchives: string[],
    txLoadedChunks: Map<string, any[]>
  ): any[] {
    const existingMainRows: any[] = Array.isArray(snapData?.payload) ? snapData!.payload : [];
    const existingMainRefSet = new WeakSet<object>();
    const existingMainKeys = new Set<string>();
    for (const it of existingMainRows) {
      if (it && typeof it === 'object') existingMainRefSet.add(it);
      const k = serverRecordKey(canonical, it);
      if (k) existingMainKeys.add(k);
    }
    const chunkIndexes: Array<Map<string, Set<string>>> = [];
    for (const arcId of existingArchives) {
      const cachedRows = immutableArchiveChunkCache.get(arcId);
      if (cachedRows) {
        chunkIndexes.push(getArchiveChunkDigestMap(canonical, arcId, cachedRows, true));
      } else {
        const txRows = txLoadedChunks.get(arcId);
        if (txRows) {
          chunkIndexes.push(getArchiveChunkDigestMap(canonical, arcId, txRows, false));
        }
      }
    }
    const hasInArchives = (recordKey: string, canonicalJsonStr: string): boolean => {
      for (const idx of chunkIndexes) {
        const set = idx.get(recordKey);
        if (set && set.has(canonicalJsonStr)) return true;
      }
      return false;
    };
    const hasAnyArchivedKey = (recordKey: string): boolean => {
      for (const idx of chunkIndexes) {
        if (idx.has(recordKey)) return true;
      }
      return false;
    };

    const out: any[] = [];
    for (const rawIt of nextPayload) {
      if (rawIt && typeof rawIt === 'object' && existingMainRefSet.has(rawIt)) {
        out.push(rawIt);
        continue;
      }
      const k = serverRecordKey(canonical, rawIt);
      if (
        k &&
        !existingMainKeys.has(k) &&
        rawIt &&
        typeof rawIt === 'object' &&
        immutableArchivedRowRefs.has(rawIt)
      ) {
        continue;
      }
      const cleaned = sanitizeFirestoreValue(compactServerItem(canonical, rawIt));
      if (!k || existingMainKeys.has(k) || !hasAnyArchivedKey(k)) {
        out.push(cleaned);
        continue;
      }
      if (!hasInArchives(k, canonicalServerJson(cleaned))) {
        out.push(cleaned);
      }
    }
    return out;
  }

  async function readFirestoreDocAuthoritative(collectionName: string, docId: string): Promise<any | null> {
    if (!adapter) return null;
    const ref = adapter.doc(adapter.db, collectionName, docId);
    const snap = await withTimeout(adapter.getDocFromServer(ref));
    return snap && snap.exists() ? snap.data() : null;
  }

  async function loadServerArchiveChunks(archiveIds: string[]): Promise<void> {
    if (!adapter || !Array.isArray(archiveIds) || archiveIds.length === 0) return;
    const missing = [...new Set(archiveIds)].filter(id => id && !immutableArchiveChunkCache.has(id));
    if (missing.length === 0) return;
    await Promise.all(
      missing.map(async id => {
        const chunkData = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, id);
        if (!Array.isArray(chunkData?.payload)) throw new Error('Incomplete archive: ' + id);
        cacheImmutableArchiveChunk(id, chunkData.payload);
      })
    );
  }

  function unionServerMainWithArchives(
    canonical: string,
    mainRows: any[],
    archiveIds: string[],
    removedSet: Set<string>,
    clearedAt: number,
    extraChunks?: Map<string, any[]>
  ): any[] {
    const map = new Map<string, any>();
    const keyless: any[] = [];
    for (const arcId of archiveIds) {
      const chunkRows = immutableArchiveChunkCache.get(arcId) ?? extraChunks?.get(arcId);
      if (!chunkRows) throw new Error('Incomplete archive: ' + arcId);
      for (const it of chunkRows) {
        const k = serverRecordKey(canonical, it);
        if (k) map.set(k, it);
      }
    }
    for (const it of Array.isArray(mainRows) ? mainRows : []) {
      const k = serverRecordKey(canonical, it);
      if (!k) {
        keyless.push(it);
        continue;
      }
      map.set(k, it);
    }
    const filtered = [...map.values(), ...keyless].filter(it => {
      const k = serverRecordKey(canonical, it);
      if (k && removedSet.has(k)) return false;
      if (clearedAt > 0) {
        const t = serverRecordTimeMs(it);
        if (t > 0 && t <= clearedAt) return false;
      }
      return true;
    });
    return sortServerRowsNewestFirst(filtered);
  }

  async function expandServerDocPayload(canonical: string, docData: any): Promise<any> {
    if (!ARCHIVE_DOC_KEYS.has(canonical) || !Array.isArray(docData?.payload)) {
      return docData?.payload;
    }
    const archives = Array.isArray(docData?.archives) ? docData.archives.map(String) : [];
    const removedSet = new Set<string>(Array.isArray(docData?.removed) ? docData.removed.map(String) : []);
    const clearedAt = Number(docData?.clearedAt || 0);
    if (archives.length > 0) {
      await loadServerArchiveChunks(archives);
    }
    return unionServerMainWithArchives(canonical, docData.payload, archives, removedSet, clearedAt);
  }

  /**
   * 使用 Firestore 內建 `increment(delta)` 原子遞增共享計數器（無須先讀取再加 1）
   */
  async function incrementSharedCounter(counterKey: string, delta: number = 1, clientId?: string): Promise<number> {
    const safeDelta = Number(delta) || 0;
    const nowIso = taipeiOffsetIso();
    const effectiveClient = clientId && clientId.length >= 3 ? clientId : instanceId;

    if (adapter) {
      try {
        const counterRef = adapter.doc(adapter.db, CLOUD_COLLECTION, ATOMIC_COUNTERS_DOC_KEY);
        await withTimeout(
          adapter.setDoc(
            counterRef,
            {
              payload: {
                [counterKey]: adapter.increment(safeDelta)
              },
              version: adapter.increment(1),
              updatedAt: nowIso,
              timestamp: Date.now(),
              clientId: effectiveClient
            },
            { merge: true }
          )
        );
        const fresh = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, ATOMIC_COUNTERS_DOC_KEY);
        const val = Number(fresh?.payload?.[counterKey] ?? 0);
        return val;
      } catch (err) {
        // Fallback to disk only if Firestore unreachable
      }
    }

    const disk = readDiskSnapshotFresh();
    const counters =
      disk.documents[ATOMIC_COUNTERS_DOC_KEY] && typeof disk.documents[ATOMIC_COUNTERS_DOC_KEY] === 'object'
        ? { ...disk.documents[ATOMIC_COUNTERS_DOC_KEY] }
        : {};
    const nextVal = Number(counters[counterKey] || 0) + safeDelta;
    counters[counterKey] = nextVal;
    disk.documents[ATOMIC_COUNTERS_DOC_KEY] = counters;
    disk.version = (disk.version || 1) + 1;
    disk.lastUpdated = nowIso;
    writeDiskSnapshotAtomic(disk);
    return nextVal;
  }

  async function bumpSharedSyncVersion(
    touchedDocKeys: string[],
    clientId?: string,
    timestamp?: number
  ): Promise<{ version: number; lastUpdated: string; meta: Record<string, DocMetaEntry> }> {
    const ts = typeof timestamp === 'number' && Number.isFinite(timestamp) ? Math.max(Date.now(), timestamp) : Date.now();
    const iso = taipeiOffsetIso(new Date(ts));
    const effectiveClient = clientId && clientId.length >= 3 ? clientId : instanceId;

    const metaPatch: Record<string, DocMetaEntry> = {};
    for (const rawKey of touchedDocKeys) {
      for (const k of getServerDocKeyAliases(rawKey)) {
        metaPatch[k] = {
          updatedAt: iso,
          timestamp: ts,
          clientId: effectiveClient
        };
      }
    }

    if (adapter) {
      try {
        const metaRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SYNC_META_DOC_KEY);
        await withTimeout(
          adapter.setDoc(
            metaRef,
            {
              payload: metaPatch,
              version: adapter.increment(1),
              updatedAt: iso,
              timestamp: ts,
              clientId: effectiveClient
            },
            { merge: true }
          )
        );
        const freshMeta = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, SYNC_META_DOC_KEY);
        return {
          version: Number(freshMeta?.version || 1),
          lastUpdated: String(freshMeta?.updatedAt || iso),
          meta: (freshMeta?.payload && typeof freshMeta.payload === 'object' ? freshMeta.payload : metaPatch)
        };
      } catch {}
    }

    const disk = readDiskSnapshotFresh();
    disk.version = (disk.version || 1) + 1;
    disk.lastUpdated = iso;
    disk.__meta = { ...(disk.__meta || {}), ...metaPatch };
    writeDiskSnapshotAtomic(disk);
    return {
      version: disk.version,
      lastUpdated: disk.lastUpdated,
      meta: disk.__meta
    };
  }

  async function getSyncMeta(): Promise<{
    version: number;
    lastUpdated: string;
    meta: Record<string, DocMetaEntry>;
    storageBackend: 'firestore_shared' | 'disk_fallback';
  }> {
    if (adapter) {
      try {
        const freshMeta = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, SYNC_META_DOC_KEY);
        if (freshMeta) {
          return {
            version: Number(freshMeta.version || 1),
            lastUpdated: String(freshMeta.updatedAt || taipeiOffsetIso()),
            meta: freshMeta.payload && typeof freshMeta.payload === 'object' ? freshMeta.payload : {},
            storageBackend: 'firestore_shared'
          };
        }
        return {
          version: 1,
          lastUpdated: taipeiOffsetIso(),
          meta: {},
          storageBackend: 'firestore_shared'
        };
      } catch {}
    }

    const disk = readDiskSnapshotReadonly();
    return {
      version: disk.version,
      lastUpdated: disk.lastUpdated,
      meta: disk.__meta || {},
      storageBackend: 'disk_fallback'
    };
  }

  async function getSingleDoc(docKey: string): Promise<{
    exists: boolean;
    payload: any;
    version: number;
    updatedAt: string | null;
    timestamp: number;
    clientId: string | null;
    storageBackend: 'firestore_shared' | 'disk_fallback';
  }> {
    const canonical = getCanonicalServerDocKey(docKey);
    const aliases = getServerDocKeyAliases(docKey);

    if (adapter) {
      try {
        let docData = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, canonical);
        if (!docData) {
          for (const alt of aliases) {
            if (alt === canonical) continue;
            docData = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, alt);
            if (docData) break;
          }
        }
        const syncMeta = await getSyncMeta();
        if (docData && docData.payload !== undefined) {
          const expandedPayload = await expandServerDocPayload(canonical, docData);
          const ts =
            typeof docData.timestamp === 'number' && docData.timestamp > 0
              ? docData.timestamp
              : Date.parse(String(docData.updatedAt || '')) || inferPayloadTimestampMs(expandedPayload);
          const updatedAt = docData.updatedAt || (ts > 0 ? taipeiOffsetIso(new Date(ts)) : null);
          return {
            exists: true,
            payload: expandedPayload,
            version: Number(docData.rev || syncMeta.version || 1),
            updatedAt,
            timestamp: ts,
            clientId: docData.clientId || null,
            storageBackend: 'firestore_shared'
          };
        }
        return {
          exists: false,
          payload: null,
          version: syncMeta.version,
          updatedAt: null,
          timestamp: 0,
          clientId: null,
          storageBackend: 'firestore_shared'
        };
      } catch {}
    }

    const disk = readDiskSnapshotReadonly();
    const matchedKey = aliases.find(k => disk.documents[k] !== undefined) || docKey;
    const rawVal = disk.documents[matchedKey];
    const meta = disk.__meta?.[matchedKey] || disk.__meta?.[docKey];
    const ts = meta?.timestamp || inferPayloadTimestampMs(rawVal);
    const updatedAt = meta?.updatedAt || (ts > 0 ? taipeiOffsetIso(new Date(ts)) : null);
    return {
      exists: rawVal !== undefined,
      payload: rawVal ?? null,
      version: disk.version,
      updatedAt,
      timestamp: ts,
      clientId: meta?.clientId || null,
      storageBackend: 'disk_fallback'
    };
  }

  async function getAllDocs(): Promise<{
    version: number;
    lastUpdated: string;
    meta: Record<string, DocMetaEntry>;
    data: Record<string, any>;
    storageBackend: 'firestore_shared' | 'disk_fallback';
  }> {
    if (adapter) {
      try {
        const syncMeta = await getSyncMeta();
        const entries = await Promise.all(
          KNOWN_CANONICAL_DOC_KEYS.map(async canonical => {
            const d = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, canonical);
            const expanded = d && d.payload !== undefined ? await expandServerDocPayload(canonical, d) : undefined;
            return [canonical, d, expanded] as const;
          })
        );
        const data: Record<string, any> = {};
        for (const [canonical, docData, expanded] of entries) {
          if (docData && expanded !== undefined) {
            for (const k of getServerDocKeyAliases(canonical)) {
              data[k] = expanded;
            }
          }
        }
        return {
          version: syncMeta.version,
          lastUpdated: syncMeta.lastUpdated,
          meta: syncMeta.meta,
          data,
          storageBackend: 'firestore_shared'
        };
      } catch {}
    }

    const disk = readDiskSnapshotReadonly();
    return {
      version: disk.version,
      lastUpdated: disk.lastUpdated,
      meta: disk.__meta || {},
      data: disk.documents,
      storageBackend: 'disk_fallback'
    };
  }

  function computeMergedPayload(
    docKey: string,
    existingPayload: any,
    incomingPayload: any,
    deletedProductIds: Set<string>,
    allowRecreateIds?: Set<string>,
    allowDestructiveReplace?: boolean
  ): { mergedPayload: any; updatedTombstones?: string[] } {
    const aliases = getServerDocKeyAliases(docKey);
    const isAuditLogDoc = aliases.includes('audit_logs') || aliases.includes('scratch_audit_logs_v1');
    const isAccountsDoc = aliases.includes('accounts') || aliases.includes('scratch_accounts_v1');
    const isProductsDoc = aliases.includes('products') || aliases.includes('scratch_products_v1');
    const isAppendMergeDoc = aliases.some(k => APPEND_MERGE_DOC_KEYS.has(k));

    const isInventoryTxDoc = aliases.includes('inventory_tx') || aliases.includes('scratch_inventory_tx_v1');
    const stripBlockedDupTx = (arr: any[]) => {
      const blockedIds = new Set([
        'tx-1796209750041-iyti',
        'tx-1796209750911-soce',
        'tx-rec-LOOSE-C1-20261202-658-005517093',
        'tx-rec-LOOSE-C1-20261202-817-005517093'
      ]);
      const blockedDocs = new Set(['LOOSE-C1-20261202-658', 'LOOSE-C1-20261202-817']);
      return arr.filter(
        it =>
          it &&
          !blockedIds.has(String(it.id || '')) &&
          !blockedDocs.has(String(it.docNo || ''))
      );
    };

    if (isAuditLogDoc) {
      return {
        mergedPayload: mergeAuditLogsAppendOnly(
          Array.isArray(existingPayload) ? existingPayload : [],
          Array.isArray(incomingPayload) ? incomingPayload : []
        )
      };
    }

    if (isAppendMergeDoc && !allowDestructiveReplace && Array.isArray(incomingPayload)) {
      const merged = mergeServerCollectionNonDestructive(
        Array.isArray(existingPayload) ? existingPayload : [],
        incomingPayload,
        docKey
      );
      return {
        mergedPayload: isInventoryTxDoc ? stripBlockedDupTx(merged) : merged
      };
    }

    if (isInventoryTxDoc && Array.isArray(incomingPayload)) {
      return {
        mergedPayload: stripBlockedDupTx(incomingPayload)
      };
    }

    if (isAccountsDoc && Array.isArray(incomingPayload)) {
      return {
        mergedPayload: migrateMac1AccountsPayload(incomingPayload).records
      };
    }

    if (isProductsDoc && Array.isArray(incomingPayload)) {
      const tombstones = new Set<string>(deletedProductIds);
      let updatedTombstones: string[] | undefined;
      if (allowRecreateIds && allowRecreateIds.size > 0) {
        let changed = false;
        for (const id of allowRecreateIds) {
          if (tombstones.delete(id)) changed = true;
        }
        if (changed) updatedTombstones = Array.from(tombstones);
      }

      const filteredIncoming = incomingPayload.filter(
        (item: any) => item && item.id && !tombstones.has(String(item.id))
      );

      if (!allowDestructiveReplace) {
        const currentProds = Array.isArray(existingPayload) ? existingPayload : [];
        const existingById = new Map<string, any>();
        for (const ep of currentProds) {
          if (ep && ep.id && !tombstones.has(String(ep.id))) {
            existingById.set(String(ep.id), ep);
          }
        }
        const mergedProds = filteredIncoming.map((incP: any) => {
          const exP = existingById.get(String(incP.id));
          if (!exP) {
            return { ...incP, currentStock: calculateTotalCurrentStockTickets(incP) };
          }
          existingById.delete(String(incP.id));
          const exTs = Date.parse(String(exP.updatedAt || '')) || 0;
          const incTs = Date.parse(String(incP.updatedAt || '')) || 0;
          const winner = exTs > incTs ? { ...incP, ...exP } : incP;
          return { ...winner, currentStock: calculateTotalCurrentStockTickets(winner) };
        });
        for (const leftover of existingById.values()) {
          mergedProds.push({ ...leftover, currentStock: calculateTotalCurrentStockTickets(leftover) });
        }
        return { mergedPayload: mergedProds, updatedTombstones };
      }

      return {
        mergedPayload: filteredIncoming.map((p: any) => ({
          ...p,
          currentStock: calculateTotalCurrentStockTickets(p)
        })),
        updatedTombstones
      };
    }

    return { mergedPayload: incomingPayload };
  }

  async function saveSingleDoc(
    docKey: string,
    payload: any,
    options: {
      clientId?: string;
      timestamp?: number;
      allowRecreateProductIds?: Set<string>;
      allowDestructiveReplace?: boolean;
      removeKeys?: string[];
    } = {}
  ): Promise<{
    version: number;
    updatedAt: string;
    timestamp: number;
    mergedPayload: any;
  }> {
    const canonical = getCanonicalServerDocKey(docKey);
    const aliases = getServerDocKeyAliases(docKey);
    const isArchiveDoc = ARCHIVE_DOC_KEYS.has(canonical);
    const ts =
      typeof options.timestamp === 'number' && Number.isFinite(options.timestamp)
        ? Math.max(Date.now(), options.timestamp)
        : Date.now();
    const iso = taipeiOffsetIso(new Date(ts));
    const effectiveClient = options.clientId && options.clientId.length >= 3 ? options.clientId : instanceId;

    if (adapter) {
      try {
        // Preload any existing archive chunks outside transaction to keep transaction lock fast
        if (isArchiveDoc) {
          const preDoc = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, canonical).catch(() => null);
          if (Array.isArray(preDoc?.archives) && preDoc.archives.length > 0) {
            await loadServerArchiveChunks(preDoc.archives.map(String)).catch(() => {});
          }
        }

        const txOut = await withTimeout(
          adapter.runTransaction(adapter.db, async transaction => {
            const canonicalRef = adapter.doc(adapter.db, CLOUD_COLLECTION, canonical);
            const tombRef = adapter.doc(adapter.db, CLOUD_COLLECTION, 'scratch_deleted_product_ids_v1');
            const isProducts = canonical === 'scratch_products_v1';

            const snap = await transaction.get(canonicalRef);
            const tombSnap = isProducts ? await transaction.get(tombRef) : null;
            const snapData = snap.exists() ? snap.data() : undefined;

            const existingArchives: string[] = isArchiveDoc && Array.isArray(snapData?.archives)
              ? snapData!.archives.map(String)
              : [];
            const existingRemoved = new Set<string>(
              isArchiveDoc && Array.isArray(snapData?.removed) ? snapData!.removed.map(String) : []
            );
            for (const rk of options.removeKeys || []) {
              if (rk) existingRemoved.add(String(rk));
            }
            const existingClearedAt = isArchiveDoc ? Number(snapData?.clearedAt || 0) : 0;

            const txLoadedChunks = new Map<string, any[]>();
            if (isArchiveDoc && existingArchives.length > 0) {
              const uncached = existingArchives.filter(id => !immutableArchiveChunkCache.has(id)).slice(0, 15);
              for (const arcId of uncached) {
                const arcSnap = await transaction.get(adapter.doc(adapter.db, CLOUD_COLLECTION, arcId));
                const arcPayload = arcSnap && arcSnap.exists() ? arcSnap.data()?.payload : undefined;
                if (Array.isArray(arcPayload)) {
                  txLoadedChunks.set(arcId, arcPayload);
                }
              }
            }

            const existingPayload =
              isArchiveDoc && Array.isArray(snapData?.payload)
                ? unionServerMainWithArchives(
                    canonical,
                    snapData!.payload,
                    existingArchives,
                    existingRemoved,
                    existingClearedAt,
                    txLoadedChunks
                  )
                : snapData?.payload;

            const filteredIncoming =
              isArchiveDoc && Array.isArray(payload) && existingRemoved.size > 0
                ? payload.filter((it: any) => {
                    const k = serverRecordKey(canonical, it);
                    return !k || !existingRemoved.has(k);
                  })
                : payload;

            const tombArr =
              tombSnap && tombSnap.exists() && Array.isArray(tombSnap.data()?.payload)
                ? tombSnap.data()!.payload
                : [];
            const deletedSet = new Set<string>(tombArr.map((x: any) => String(x)));

            const { mergedPayload: rawMergedPayload, updatedTombstones } = computeMergedPayload(
              docKey,
              existingPayload,
              filteredIncoming,
              deletedSet,
              options.allowRecreateProductIds,
              options.allowDestructiveReplace
            );

            const nextPayload =
              isArchiveDoc && Array.isArray(rawMergedPayload)
                ? sortServerRowsNewestFirst(
                    rawMergedPayload.filter((it: any) => {
                      const k = serverRecordKey(canonical, it);
                      return !k || !existingRemoved.has(k);
                    })
                  )
                : rawMergedPayload;

            const newChunks = new Map<string, any[]>();
            let docBodyToWrite: Record<string, any>;

            if (isArchiveDoc && Array.isArray(nextPayload)) {
              if (options.allowDestructiveReplace && nextPayload.length === 0) {
                docBodyToWrite = sanitizeFirestoreValue({
                  payload: [],
                  archives: [],
                  removed: [],
                  clearedAt: ts,
                  updatedAt: iso,
                  timestamp: ts,
                  clientId: effectiveClient
                });
              } else {
                // Drop rows already identically stored in existingArchives so main stays compact
                const unarchivedRows = filterUnarchivedRowsFast(
                  canonical,
                  nextPayload,
                  snapData,
                  existingArchives,
                  txLoadedChunks
                );

                const { main, chunks } = splitServerOverflow(unarchivedRows);
                const nextArchives = [...existingArchives];
                chunks.forEach((rows, idx) => {
                  const arcId = `${canonical}__arc_${ts}_${idx}_${Math.random().toString(36).slice(2, 8)}`;
                  nextArchives.push(arcId);
                  newChunks.set(arcId, rows);
                  transaction.set(
                    adapter.doc(adapter.db, CLOUD_COLLECTION, arcId),
                    sanitizeFirestoreValue({
                      payload: rows,
                      updatedAt: iso,
                      timestamp: ts,
                      clientId: effectiveClient
                    })
                  );
                });

                docBodyToWrite = sanitizeFirestoreValue({
                  payload: main,
                  archives: nextArchives,
                  removed: Array.from(existingRemoved).slice(-SERVER_REMOVED_MAX),
                  clearedAt: existingClearedAt,
                  updatedAt: iso,
                  timestamp: ts,
                  clientId: effectiveClient
                });
              }
            } else {
              docBodyToWrite = sanitizeFirestoreValue({
                payload: compactPayloadForFirestore(canonical, nextPayload),
                updatedAt: iso,
                timestamp: ts,
                clientId: effectiveClient
              });
            }

            for (const k of aliases) {
              transaction.set(
                adapter.doc(adapter.db, CLOUD_COLLECTION, k),
                {
                  ...docBodyToWrite,
                  ...(isProducts ? { rev: adapter.increment(1) } : {})
                },
                { merge: true }
              );
            }

            if (updatedTombstones) {
              const tombBody = sanitizeFirestoreValue({
                payload: updatedTombstones.slice(-1000),
                updatedAt: iso,
                timestamp: ts,
                clientId: effectiveClient
              });
              for (const tk of getServerDocKeyAliases('deleted_product_ids')) {
                transaction.set(adapter.doc(adapter.db, CLOUD_COLLECTION, tk), tombBody, { merge: true });
              }
            }

            return { nextPayload, txLoadedChunks, newChunks };
          })
        );

        for (const [id, rows] of txOut.txLoadedChunks) cacheImmutableArchiveChunk(id, rows);
        for (const [id, rows] of txOut.newChunks) cacheImmutableArchiveChunk(id, rows);
        const mergedPayload = txOut.nextPayload;

        const metaRes = await bumpSharedSyncVersion([docKey], effectiveClient, ts);
        if (!isStrictMultiInstanceCloudRun()) {
          // Mirror to local disk as disaster-recovery backup only (never read as in-memory cache)
          const disk = readDiskSnapshotFresh();
          for (const k of aliases) {
            disk.documents[k] = mergedPayload;
            disk.__meta![k] = { updatedAt: iso, timestamp: ts, clientId: effectiveClient };
          }
          disk.version = metaRes.version;
          disk.lastUpdated = iso;
          writeDiskSnapshotAtomic(disk);
        }

        return {
          version: metaRes.version,
          updatedAt: iso,
          timestamp: ts,
          mergedPayload
        };
      } catch {}
    }

    // Offline disk fallback (read fresh from disk under file lock, update, write atomically)
    return withDiskTxLock(() => {
      const disk = readDiskSnapshotFresh();
      const rawTomb = disk.documents.deleted_product_ids || disk.documents.scratch_deleted_product_ids_v1 || [];
      const deletedSet = new Set<string>(Array.isArray(rawTomb) ? rawTomb.map(String) : []);
      const existingPayload = aliases.map(k => disk.documents[k]).find(v => v !== undefined);
      const { mergedPayload, updatedTombstones } = computeMergedPayload(
        docKey,
        existingPayload,
        payload,
        deletedSet,
        options.allowRecreateProductIds,
        options.allowDestructiveReplace
      );
      for (const k of aliases) {
        disk.documents[k] = mergedPayload;
        disk.__meta![k] = { updatedAt: iso, timestamp: ts, clientId: effectiveClient };
      }
      if (updatedTombstones) {
        disk.documents.deleted_product_ids = updatedTombstones;
        disk.documents.scratch_deleted_product_ids_v1 = updatedTombstones;
      }
      disk.version = (disk.version || 1) + 1;
      disk.lastUpdated = iso;
      writeDiskSnapshotAtomic(disk, { throwOnError: true });

      return {
        version: disk.version,
        updatedAt: iso,
        timestamp: ts,
        mergedPayload
      };
    });
  }

  async function upsertCollectionItems(
    docKey: string,
    incomingList: any[],
    options: { isCreate?: boolean; clientId?: string; timestamp?: number } = {}
  ): Promise<{
    upsertedCount: number;
    totalCount: number;
    version: number;
    lastUpdated: string;
    timestamp: number;
    normalizedSync?: { totalCount: number; completedCount: number; failedIds: string[] };
  }> {
    const canonical = getCanonicalServerDocKey(docKey);
    const aliases = getServerDocKeyAliases(docKey);
    const isProductsDoc = canonical === 'scratch_products_v1';
    const ts =
      typeof options.timestamp === 'number' && Number.isFinite(options.timestamp)
        ? Math.max(Date.now(), options.timestamp)
        : Date.now();
    const iso = taipeiOffsetIso(new Date(ts));
    const effectiveClient = options.clientId && options.clientId.length >= 3 ? options.clientId : instanceId;

    const currentSnap = await getSingleDoc(canonical);
    const currentList: any[] = Array.isArray(currentSnap.payload) ? [...currentSnap.payload] : [];
    const tombSnap = isProductsDoc ? await getSingleDoc('scratch_deleted_product_ids_v1') : null;
    const deletedSet = new Set<string>(
      Array.isArray(tombSnap?.payload) ? tombSnap!.payload.map((x: any) => String(x)) : []
    );
    const allowRecreateIds = new Set<string>();

    const map = new Map<string, any>();
    for (const existing of currentList) {
      if (existing && existing.id && !deletedSet.has(String(existing.id))) {
        const exKey = serverRecordKey(canonical, existing) || String(existing.id);
        map.set(exKey, existing);
      }
    }
    const newFront: any[] = [];
    for (const inc of incomingList) {
      if (inc && inc.id) {
        const incId = String(inc.id);
        const incKey = serverRecordKey(canonical, inc) || incId;
        if (isProductsDoc && deletedSet.has(incId) && !options.isCreate && !inc._isCreate) {
          continue;
        }
        if (options.isCreate || inc._isCreate) {
          allowRecreateIds.add(incId);
        }
        const { _isCreate, ...cleanInc } = inc;
        if (map.has(incKey)) {
          map.set(incKey, { ...map.get(incKey), ...cleanInc });
        } else {
          newFront.push(cleanInc);
        }
      }
    }

    const merged = [...newFront, ...Array.from(map.values())];
    const saved = await saveSingleDoc(docKey, merged, {
      clientId: effectiveClient,
      timestamp: ts,
      allowRecreateProductIds: allowRecreateIds
    });

    // P1: 權威帳本 (scratch_lottery_store/*) 已寫入，所有正規化查詢副本以可重試分批 writeBatch 全數同步，絕不截斷前 25 筆
    let normalizedSync: { totalCount: number; completedCount: number; failedIds: string[] } | undefined;
    if (adapter && aliases.some(k => k.startsWith('scratch_'))) {
      const fullLedgerRows = Array.isArray(saved.mergedPayload) ? saved.mergedPayload : merged;
      normalizedSync = await syncNormalizedUpsertsInChunks({
        canonical,
        items: incomingList,
        fullLedgerRows,
        isProductsDoc,
        isCreate: Boolean(options.isCreate),
        iso,
        effectiveClient
      });
    }

    return {
      upsertedCount: incomingList.length,
      totalCount: Array.isArray(saved.mergedPayload) ? saved.mergedPayload.length : merged.length,
      version: saved.version,
      lastUpdated: saved.updatedAt,
      timestamp: saved.timestamp,
      ...(normalizedSync ? { normalizedSync } : {})
    };
  }

  /**
   * P1 / R6 P0-03: 正規化查詢副本分批可重試同步器（支援分店維度副本路徑隔離）
   * - 明確以 `scratch_lottery_store/*` 為權威帳本，此處負責將全部明細（無 20/25 筆截斷上限）分批寫入正規化查詢集合
   * - 分店維度集合一律寫入 `${storeId}__${id}` 獨立副本路徑以防跨店同號互相覆蓋；僅於無跨店同號碰撞時同步相容單鍵別名
   * - 單批失敗時自動退避重試，最後若仍失敗則回退單筆重試並精準追蹤 completedCount / failedIds
   */
  async function syncNormalizedUpsertsInChunks(params: {
    canonical: string;
    items: any[];
    fullLedgerRows?: any[];
    isProductsDoc: boolean;
    isCreate: boolean;
    iso: string;
    effectiveClient: string;
    chunkSize?: number;
    maxRetries?: number;
  }): Promise<{ totalCount: number; completedCount: number; failedIds: string[] }> {
    const validItems = (Array.isArray(params.items) ? params.items : []).filter(it => it && it.id);
    const totalCount = validItems.length;
    if (!adapter || totalCount === 0) {
      return { totalCount, completedCount: 0, failedIds: [] };
    }
    const collisionIds = detectCrossStoreSameIdSet(
      params.canonical,
      params.fullLedgerRows && params.fullLedgerRows.length > 0 ? params.fullLedgerRows : validItems
    );
    const chunkSize = Math.max(1, Math.min(250, params.chunkSize || 25));
    const maxRetries = Math.max(1, params.maxRetries || 3);
    let completedCount = 0;
    const failedIds: string[] = [];

    const buildNormalizedPayload = (item: any) => {
      const { _isCreate, ...cleanItem } = compactServerItem(params.canonical, item);
      if (params.isProductsDoc && !params.isCreate && !item._isCreate) {
        const {
          stockHQ: _shq,
          stockBranchA: _sba,
          stockBranchB: _sbb,
          stockBranchC: _sbc,
          openedBooksCount: _obc,
          currentStock: _cs,
          ...nonNumericMeta
        } = cleanItem;
        return {
          ...sanitizeFirestoreValue(nonNumericMeta),
          _rev: adapter.increment(1),
          _updatedAt: params.iso,
          _clientId: params.effectiveClient
        };
      }
      return {
        ...sanitizeFirestoreValue(cleanItem),
        _rev: adapter.increment(1),
        _updatedAt: params.iso,
        _clientId: params.effectiveClient
      };
    };

    for (let i = 0; i < validItems.length; i += chunkSize) {
      const chunk = validItems.slice(i, i + chunkSize);
      let chunkCommitted = false;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const batch = adapter.writeBatch(adapter.db);
          for (const item of chunk) {
            const payloadObj = buildNormalizedPayload(item);
            const bareId = String(item.id);
            const scopedId = buildServerScopedReplicaDocId(params.canonical, item);
            batch.set(adapter.doc(adapter.db, params.canonical, scopedId), payloadObj, { merge: true });
            if (scopedId !== bareId && !collisionIds.has(bareId)) {
              batch.set(adapter.doc(adapter.db, params.canonical, bareId), payloadObj, { merge: true });
            }
          }
          await withTimeout(batch.commit());
          chunkCommitted = true;
          completedCount += chunk.length;
          break;
        } catch {
          if (attempt < maxRetries) {
            await new Promise(r => setTimeout(r, 25 * attempt));
          }
        }
      }
      if (!chunkCommitted) {
        for (const item of chunk) {
          let singleOk = false;
          const payloadObj = buildNormalizedPayload(item);
          const bareId = String(item.id);
          const scopedId = buildServerScopedReplicaDocId(params.canonical, item);
          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              await withTimeout(
                adapter.setDoc(adapter.doc(adapter.db, params.canonical, scopedId), payloadObj, {
                  merge: true
                })
              );
              if (scopedId !== bareId && !collisionIds.has(bareId)) {
                await withTimeout(
                  adapter.setDoc(adapter.doc(adapter.db, params.canonical, bareId), payloadObj, {
                    merge: true
                  })
                );
              }
              singleOk = true;
              completedCount++;
              break;
            } catch {
              if (attempt < 2) await new Promise(r => setTimeout(r, 20));
            }
          }
          if (!singleOk) failedIds.push(String(item.id));
        }
      }
    }

    return { totalCount, completedCount, failedIds };
  }

  async function deleteCollectionItems(
    docKey: string,
    cleanIds: string[],
    options: { extraTombstones?: string[]; clientId?: string; timestamp?: number } = {}
  ): Promise<{
    deletedIds: string[];
    remainingCount: number;
    version: number;
    lastUpdated: string;
    timestamp: number;
  }> {
    const canonical = getCanonicalServerDocKey(docKey);
    const isProductsDoc = canonical === 'scratch_products_v1';
    const ts =
      typeof options.timestamp === 'number' && Number.isFinite(options.timestamp)
        ? Math.max(Date.now(), options.timestamp)
        : Date.now();
    const effectiveClient = options.clientId && options.clientId.length >= 3 ? options.clientId : instanceId;

    if (isProductsDoc) {
      const tombSnap = await getSingleDoc('scratch_deleted_product_ids_v1');
      const currentTomb = new Set<string>(
        Array.isArray(tombSnap.payload) ? tombSnap.payload.map((x: any) => String(x)) : []
      );
      for (const id of [...cleanIds, ...(options.extraTombstones || [])]) {
        if (typeof id === 'string' && id.trim().length > 0 && id.length <= 128) {
          currentTomb.add(id.trim());
        }
      }
      await saveSingleDoc('scratch_deleted_product_ids_v1', Array.from(currentTomb).slice(-1000), {
        clientId: effectiveClient,
        timestamp: ts,
        allowDestructiveReplace: true
      });
    }

    // 對於支援封存刪除墓碑的集合（如 inventory_tx、purchase_orders）且啟用共用 Firestore 時，
    // 直接以單一交易透過 removeKeys 移除並寫入 removed，省去前置整包 getSingleDoc 與重複讀取封存分塊（提速 2x+）
    if (adapter && !isProductsDoc && ARCHIVE_DOC_KEYS.has(canonical)) {
      const saved = await saveSingleDoc(docKey, [], {
        clientId: effectiveClient,
        timestamp: ts,
        allowDestructiveReplace: false,
        removeKeys: cleanIds
      });
      return {
        deletedIds: cleanIds,
        remainingCount: Array.isArray(saved.mergedPayload) ? saved.mergedPayload.length : 0,
        version: saved.version,
        lastUpdated: saved.updatedAt,
        timestamp: saved.timestamp
      };
    }

    const currentSnap = await getSingleDoc(canonical);
    const currentList: any[] = Array.isArray(currentSnap.payload) ? currentSnap.payload : [];
    const removeSet = new Set<string>(cleanIds);
    const remaining = currentList.filter((entry: any) => entry && !removeSet.has(String(entry.id || '')));

    const saved = await saveSingleDoc(docKey, remaining, {
      clientId: effectiveClient,
      timestamp: ts,
      allowDestructiveReplace: true,
      removeKeys: cleanIds
    });

    return {
      deletedIds: cleanIds,
      remainingCount: remaining.length,
      version: saved.version,
      lastUpdated: saved.updatedAt,
      timestamp: saved.timestamp
    };
  }

  function calculateTotalCurrentStockTickets(prod: any): number {
    if (!prod || typeof prod !== 'object') return 0;
    const tpb = Math.max(1, Number(prod.ticketsPerBook || 100));
    let total = 0;
    const seenKeys = new Set<string>(['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC']);
    for (const k of Object.keys(prod)) {
      if (isValidStockKey(k)) seenKeys.add(k);
    }
    for (const sk of seenKeys) {
      const b = Math.max(0, Number(prod[sk]?.books || 0));
      const l = Math.max(0, Number(prod[sk]?.looseTickets || 0));
      total += b * tpb + l;
    }
    return total;
  }

  interface AggregatedStockNormUpdate {
    productId: string;
    stockKey: string;
    netDBooks: number;
    netDLoose: number;
    netDOpened: number;
    netTicketDelta: number;
    tpb: number;
    existingProd: any;
    rawDelta: StockDeltaInput;
  }

  function validateRawStockDeltas(stockDeltas: StockDeltaInput[]): Array<{
    productId: string;
    stockKey: string;
    dBooks: number;
    dLoose: number;
    dOpened: number;
    raw: StockDeltaInput;
  }> {
    if (!Array.isArray(stockDeltas)) {
      throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT: stockDeltas must be an array');
    }
    const validated: Array<{
      productId: string;
      stockKey: string;
      dBooks: number;
      dLoose: number;
      dOpened: number;
      raw: StockDeltaInput;
    }> = [];
    for (const d of stockDeltas) {
      if (!d || typeof d !== 'object') {
        throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT: invalid stockDelta item');
      }
      if (typeof d.productId !== 'string' || d.productId.trim().length === 0) {
        throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT: missing productId');
      }
      const stockKey = String(d.stockKey || '').trim();
      if (!isValidStockKey(stockKey)) {
        throw new StoreDomainError('INVALID_STOCK_INPUT', 400, `INVALID_STOCK_INPUT: invalid stockKey ${stockKey}`, {
          stockKey
        });
      }
      const dBooks = d.dBooks === undefined ? 0 : d.dBooks;
      const dLoose = d.dLoose === undefined ? 0 : d.dLoose;
      const dOpened = d.dOpened === undefined ? 0 : d.dOpened;
      if (![dBooks, dLoose, dOpened].every(Number.isSafeInteger)) {
        throw new StoreDomainError(
          'INVALID_STOCK_INPUT',
          400,
          'INVALID_STOCK_INPUT: dBooks/dLoose/dOpened must be safe integers',
          { productId: d.productId, stockKey, dBooks, dLoose, dOpened }
        );
      }
      if (
        d.ticketsPerBook !== undefined &&
        d.ticketsPerBook !== null &&
        (!Number.isSafeInteger(d.ticketsPerBook) || d.ticketsPerBook <= 0)
      ) {
        throw new StoreDomainError(
          'INVALID_STOCK_INPUT',
          400,
          'INVALID_STOCK_INPUT: ticketsPerBook must be a positive safe integer',
          { productId: d.productId, ticketsPerBook: d.ticketsPerBook }
        );
      }
      validated.push({
        productId: d.productId.trim(),
        stockKey,
        dBooks,
        dLoose,
        dOpened,
        raw: d
      });
    }
    return validated;
  }

  function validateAndApplyStockDeltasToList(
    rawProdList: any[],
    stockDeltas: StockDeltaInput[],
    opts: { nowIso: string; productMetaOverrides?: any[] }
  ): {
    nextProdList: any[];
    touchedProducts: any[];
    normUpdates: AggregatedStockNormUpdate[];
  } {
    const validatedRaw = validateRawStockDeltas(stockDeltas);
    const nextProdList: any[] = Array.isArray(rawProdList) ? JSON.parse(JSON.stringify(rawProdList)) : [];
    const prodIdxById = new Map<string, number>();
    for (let i = 0; i < nextProdList.length; i++) {
      const p = nextProdList[i];
      if (p && p.id) prodIdxById.set(String(p.id), i);
    }

    const metaOverrideMap = new Map<string, any>(
      (Array.isArray(opts.productMetaOverrides) ? opts.productMetaOverrides : [])
        .filter(p => p && p.id)
        .map(p => [String(p.id), p])
    );

    // P0-02 #1: 逐項驗證商品存在並彙整同商品同店數量，無效項目一律中止（絕不 continue 略過）
    const aggMap = new Map<
      string,
      {
        productId: string;
        stockKey: string;
        dBooks: number;
        dLoose: number;
        dOpened: number;
        firstRaw: StockDeltaInput;
      }
    >();
    for (const item of validatedRaw) {
      if (!prodIdxById.has(item.productId)) {
        throw new StoreDomainError('PRODUCT_NOT_FOUND', 404, `PRODUCT_NOT_FOUND: ${item.productId}`, {
          productId: item.productId
        });
      }
      const key = `${item.productId}::${item.stockKey}`;
      const existingAgg = aggMap.get(key);
      if (existingAgg) {
        existingAgg.dBooks += item.dBooks;
        existingAgg.dLoose += item.dLoose;
        existingAgg.dOpened += item.dOpened;
      } else {
        aggMap.set(key, {
          productId: item.productId,
          stockKey: item.stockKey,
          dBooks: item.dBooks,
          dLoose: item.dLoose,
          dOpened: item.dOpened,
          firstRaw: item.raw
        });
      }
    }

    const normUpdates: AggregatedStockNormUpdate[] = [];
    const touchedIdSet = new Set<string>();

    for (const agg of aggMap.values()) {
      const idx = prodIdxById.get(agg.productId)!;
      const existingProd = nextProdList[idx];

      // P0-01: 每本張數由伺服器商品主檔取得（禁止由前端任意覆寫）
      const rawServerPerBook =
        existingProd.ticketsPerBook === undefined || existingProd.ticketsPerBook === null
          ? 100
          : existingProd.ticketsPerBook;
      if (!Number.isSafeInteger(rawServerPerBook) || rawServerPerBook <= 0) {
        throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT: invalid product ticketsPerBook', {
          productId: agg.productId,
          ticketsPerBook: rawServerPerBook
        });
      }
      const perBook = rawServerPerBook;

      const cur = existingProd[agg.stockKey] || { books: 0, looseTickets: 0 };
      const prevBooks = cur.books === undefined || cur.books === null ? 0 : cur.books;
      const prevLoose = cur.looseTickets === undefined || cur.looseTickets === null ? 0 : cur.looseTickets;
      if (
        !Number.isSafeInteger(prevBooks) ||
        !Number.isSafeInteger(prevLoose) ||
        prevBooks < 0 ||
        prevLoose < 0
      ) {
        throw new StoreDomainError('INVALID_STOCK_INPUT', 400, 'INVALID_STOCK_INPUT: corrupted existing stock state', {
          productId: agg.productId,
          stockKey: agg.stockKey,
          prevBooks,
          prevLoose
        });
      }

      let targetBooks: number;
      let targetLoose: number;
      let autoOpened = 0;

      if (agg.dBooks === 0 && agg.dLoose < 0) {
        // P0-01 散票銷售扣庫純函式
        const sold = sellTickets(prevBooks, prevLoose, perBook, -agg.dLoose);
        targetBooks = sold.books;
        targetLoose = sold.looseTickets;
        autoOpened = sold.opened;
      } else {
        targetBooks = prevBooks + agg.dBooks;
        targetLoose = prevLoose + agg.dLoose;
        if (targetLoose < 0) {
          autoOpened = Math.ceil(-targetLoose / perBook);
          targetBooks -= autoOpened;
          targetLoose += autoOpened * perBook;
        }
        if (targetBooks < 0 || targetLoose < 0) {
          throw new StoreDomainError('INSUFFICIENT_STOCK', 409, 'INSUFFICIENT_STOCK', {
            productId: agg.productId,
            stockKey: agg.stockKey,
            prevBooks,
            prevLoose,
            dBooks: agg.dBooks,
            dLoose: agg.dLoose
          });
        }
        if (!Number.isSafeInteger(targetBooks) || !Number.isSafeInteger(targetLoose)) {
          throw new StoreDomainError('INVALID_STOCK_RESULT', 400, 'INVALID_STOCK_RESULT', {
            productId: agg.productId,
            targetBooks,
            targetLoose
          });
        }
      }

      const netDBooks = targetBooks - prevBooks;
      const netDLoose = targetLoose - prevLoose;
      const netDOpened = agg.dOpened !== 0 ? agg.dOpened : autoOpened;
      const netTicketDelta = netDBooks * perBook + netDLoose;

      existingProd[agg.stockKey] = { ...cur, books: targetBooks, looseTickets: targetLoose };
      if (netDOpened !== 0) {
        existingProd.openedBooksCount = Math.max(0, Number(existingProd.openedBooksCount || 0) + netDOpened);
      }
      const overrideMeta = metaOverrideMap.get(agg.productId);
      if (overrideMeta && overrideMeta.activeBookInventory && typeof overrideMeta.activeBookInventory === 'object') {
        existingProd.activeBookInventory = overrideMeta.activeBookInventory;
      }
      existingProd.currentStock = calculateTotalCurrentStockTickets(existingProd);
      existingProd.updatedAt = opts.nowIso;
      nextProdList[idx] = existingProd;
      touchedIdSet.add(agg.productId);

      normUpdates.push({
        productId: agg.productId,
        stockKey: agg.stockKey,
        netDBooks,
        netDLoose,
        netDOpened,
        netTicketDelta,
        tpb: perBook,
        existingProd,
        rawDelta: agg.firstRaw
      });
    }

    const touchedProducts = nextProdList.filter(p => p && touchedIdSet.has(String(p.id)));
    return { nextProdList, touchedProducts, normUpdates };
  }

  function normalizeAtomicBusinessDigestInput(params: {
    stockDeltas?: StockDeltaInput[];
    upserts?: Record<string, any>;
    deletes?: Record<string, string[]>;
    replacements?: Record<string, any>;
  }): Record<string, any> {
    const out: Record<string, any> = {};
    if (Array.isArray(params.stockDeltas) && params.stockDeltas.length > 0) {
      out.stockDeltas = params.stockDeltas.map(d => ({
        productId: d?.productId,
        stockKey: d?.stockKey,
        dBooks: d?.dBooks ?? 0,
        dLoose: d?.dLoose ?? 0,
        dOpened: d?.dOpened ?? 0
      }));
    }
    if (params.deletes && typeof params.deletes === 'object') {
      const delNorm: Record<string, string[]> = {};
      for (const [k, ids] of Object.entries(params.deletes)) {
        if (!isValidSyncDocKey(k)) continue;
        const c = getCanonicalServerDocKey(k);
        if (c === 'scratch_audit_logs_v1') continue;
        const clean = (Array.isArray(ids) ? ids : []).filter(
          (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128
        );
        if (clean.length > 0) delNorm[c] = [...clean].sort();
      }
      if (Object.keys(delNorm).length > 0) out.deletes = delNorm;
    }
    if (params.upserts && typeof params.upserts === 'object') {
      const upNorm: Record<string, any[]> = {};
      for (const [k, val] of Object.entries(params.upserts)) {
        if (!isValidSyncDocKey(k)) continue;
        const c = getCanonicalServerDocKey(k);
        const list = Array.isArray(val) ? val : val ? [val] : [];
        if (list.length > 0) upNorm[c] = list;
      }
      if (Object.keys(upNorm).length > 0) out.upserts = upNorm;
    }
    if (params.replacements && typeof params.replacements === 'object') {
      const repNorm: Record<string, any> = {};
      for (const [k, val] of Object.entries(params.replacements)) {
        if (!isValidSyncDocKey(k)) continue;
        const c = getCanonicalServerDocKey(k);
        repNorm[c] = val;
      }
      if (Object.keys(repNorm).length > 0) out.replacements = repNorm;
    }
    return out;
  }

  function checkLegacySaleIdempotency(
    existingSales: any[],
    incomingSales: any[],
    explicitSaleId?: string,
    hasStockDeltas?: boolean,
    explicitStoreId?: string
  ): { isExactReplay: boolean } {
    if (!Array.isArray(existingSales) || existingSales.length === 0) {
      return { isExactReplay: false };
    }
    const inferredIncomingStore =
      String(
        explicitStoreId ||
          (Array.isArray(incomingSales) && incomingSales.length === 1 ? incomingSales[0]?.storeId : '') ||
          ''
      ).trim();

    const existingByScopedKey = new Map<string, any>();
    const existingByUnscopedId = new Map<string, any>();
    for (const s of existingSales) {
      if (!s || !s.id) continue;
      const scoped = buildScopedSaleIdentityKey(s);
      if (scoped) existingByScopedKey.set(scoped, s);
      if (!s.storeId) existingByUnscopedId.set(String(s.id), s);
    }

    let matchedSaleIdReplay = false;
    if (explicitSaleId) {
      const targetKey = inferredIncomingStore ? `${inferredIncomingStore}::${explicitSaleId}` : explicitSaleId;
      const existingSale =
        existingByScopedKey.get(targetKey) ||
        (!inferredIncomingStore
          ? existingSales.find(s => s && String(s.id) === explicitSaleId && !s.storeId)
          : existingByUnscopedId.get(explicitSaleId));
      if (existingSale) {
        const matchingIncoming = (incomingSales || []).find(
          s =>
            s &&
            String(s.id) === explicitSaleId &&
            (!inferredIncomingStore || !s.storeId || String(s.storeId).trim() === inferredIncomingStore)
        );
        if (matchingIncoming) {
          const dExisting = computeCanonicalDigest(existingSale);
          const dIncoming = computeCanonicalDigest(matchingIncoming);
          if (dExisting !== dIncoming) {
            throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
              saleId: explicitSaleId,
              storeId: inferredIncomingStore || undefined
            });
          }
        }
        matchedSaleIdReplay = true;
      }
    }

    if (!explicitSaleId && hasStockDeltas && Array.isArray(incomingSales) && incomingSales.length > 0) {
      for (const inc of incomingSales) {
        if (!inc || !inc.id) continue;
        const incId = String(inc.id);
        const scopedKey = buildScopedSaleIdentityKey(inc, inferredIncomingStore);
        const ex = existingByScopedKey.get(scopedKey) || (!inc.storeId ? existingByUnscopedId.get(incId) : undefined);
        if (!ex) continue;
        if (inc.status === 'voided' || inc.adjustmentReason) continue;
        const dExisting = computeCanonicalDigest(ex);
        const dIncoming = computeCanonicalDigest(inc);
        if (dExisting !== dIncoming) {
          throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
            saleId: incId,
            storeId: inc.storeId || inferredIncomingStore || undefined
          });
        }
      }
    }

    return { isExactReplay: matchedSaleIdReplay };
  }

  function buildFirestoreDocWritePlan(
    canonical: string,
    snapData: any,
    nextPayload: any,
    opts: {
      isArchiveDoc: boolean;
      allowDestructiveReplace?: boolean;
      existingArchives: string[];
      existingRemoved: Set<string>;
      existingClearedAt: number;
      txLoadedChunks: Map<string, any[]>;
      ts: number;
      iso: string;
      effectiveClient: string;
    }
  ): { docBodyToWrite: Record<string, any>; newChunks: Map<string, any[]> } {
    const newChunks = new Map<string, any[]>();
    if (opts.isArchiveDoc && Array.isArray(nextPayload)) {
      if (opts.allowDestructiveReplace && nextPayload.length === 0) {
        return {
          newChunks,
          docBodyToWrite: sanitizeFirestoreValue({
            payload: [],
            archives: [],
            removed: [],
            clearedAt: opts.ts,
            updatedAt: opts.iso,
            timestamp: opts.ts,
            clientId: opts.effectiveClient
          })
        };
      }
      const unarchivedRows = filterUnarchivedRowsFast(
        canonical,
        nextPayload,
        snapData,
        opts.existingArchives,
        opts.txLoadedChunks
      );

      const { main, chunks } = splitServerOverflow(unarchivedRows);
      const nextArchives = [...opts.existingArchives];
      chunks.forEach((rows, idx) => {
        const arcId = `${canonical}__arc_${opts.ts}_${idx}_${Math.random().toString(36).slice(2, 8)}`;
        nextArchives.push(arcId);
        newChunks.set(arcId, rows);
      });

      return {
        newChunks,
        docBodyToWrite: sanitizeFirestoreValue({
          payload: main,
          archives: nextArchives,
          removed: Array.from(opts.existingRemoved).slice(-SERVER_REMOVED_MAX),
          clearedAt: opts.existingClearedAt,
          updatedAt: opts.iso,
          timestamp: opts.ts,
          clientId: opts.effectiveClient
        })
      };
    }

    return {
      newChunks,
      docBodyToWrite: sanitizeFirestoreValue({
        payload: compactPayloadForFirestore(canonical, nextPayload),
        updatedAt: opts.iso,
        timestamp: opts.ts,
        clientId: opts.effectiveClient
      })
    };
  }

  /**
   * P0-01 / P0-02 / P0-03 原子庫存遞增／扣減：
   * - 嚴格安全整數檢核、拒絕負庫存與不存在商品（禁止歸零掩蓋或 continue 略過）
   * - 持久操作紀錄與庫存於同一交易提交，比對標準化業務摘要（同摘要重送冪等回傳，異摘要回傳 409 IDEMPOTENCY_CONFLICT）
   * - 磁碟模式以單一檔案鎖與暫存檔原子替換提交，零記憶體淘汰上限
   */
  async function applyAtomicStockDeltas(
    stockDeltas: StockDeltaInput[],
    options: {
      saleId?: string;
      opId?: string;
      orgId?: string;
      storeId?: string;
      opType?: string;
      clientId?: string;
      timestamp?: number;
      productMetaOverrides?: any[];
    } = {}
  ): Promise<{ applied: boolean; idempotentReplay?: boolean; updatedProducts: any[] }> {
    if (!Array.isArray(stockDeltas) || stockDeltas.length === 0) {
      return { applied: false, updatedProducts: [] };
    }
    // Fail fast on malformed inputs or fractional quantities before touching DB
    validateRawStockDeltas(stockDeltas);

    const ts =
      typeof options.timestamp === 'number' && Number.isFinite(options.timestamp)
        ? Math.max(Date.now(), options.timestamp)
        : Date.now();
    const nowIso = taipeiOffsetIso(new Date(ts));
    const effectiveClient = options.clientId && options.clientId.length >= 3 ? options.clientId : instanceId;
    const idemp = buildIdempotencyKeyParts({
      saleId: options.saleId,
      opId: options.opId,
      orgId: options.orgId,
      storeId: options.storeId,
      opType: options.opType,
      defaultOpType: 'stock_delta'
    });
    const digest = computeCanonicalDigest(normalizeAtomicBusinessDigestInput({ stockDeltas }));

    if (adapter) {
      try {
        const txResult = await withTimeout(
          adapter.runTransaction(adapter.db, async transaction => {
            // Phase 1: ALL reads first
            const prodMirrorRef = adapter.doc(adapter.db, CLOUD_COLLECTION, 'scratch_products_v1');
            const prodShortRef = adapter.doc(adapter.db, CLOUD_COLLECTION, 'products');
            const syncMetaRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SYNC_META_DOC_KEY);
            const opRef = idemp ? adapter.doc(adapter.db, IDEMPOTENCY_COLLECTION, idemp.opDocId) : null;
            const salesRef = options.saleId
              ? adapter.doc(adapter.db, CLOUD_COLLECTION, 'scratch_sales_v1')
              : null;

            const [prodSnap, syncMetaSnap, opSnap, salesSnap] = await Promise.all([
              transaction.get(prodMirrorRef),
              transaction.get(syncMetaRef),
              opRef ? transaction.get(opRef) : Promise.resolve(null),
              salesRef ? transaction.get(salesRef) : Promise.resolve(null)
            ]);

            // Phase 2: ALL validation & computation (zero writes before validation passes)
            const currentProdPayload: any[] = Array.isArray(prodSnap.data()?.payload)
              ? prodSnap.data()!.payload
              : [];

            if (idemp && opSnap && opSnap.exists()) {
              const existingOp = opSnap.data() as IdempotencyOpRecord;
              if (existingOp.digest !== digest) {
                throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
                  opKey: idemp.opKey
                });
              }
              return {
                applied: false,
                idempotentReplay: true,
                updatedProducts: Array.isArray(existingOp.updatedProducts)
                  ? existingOp.updatedProducts
                  : currentProdPayload
              };
            }

            const prodDocData = prodSnap.data();
            if (idemp && isProdOpsTokenRecordedForStore(prodDocData, idemp.token, idemp.storeId)) {
              return { applied: false, idempotentReplay: true, updatedProducts: currentProdPayload };
            }
            if (options.saleId && salesSnap && salesSnap.exists()) {
              const salesArr = Array.isArray(salesSnap.data()?.payload) ? salesSnap.data()!.payload : [];
              const cleanStore = typeof options.storeId === 'string' ? options.storeId.trim() : '';
              if (
                salesArr.some(
                  (s: any) =>
                    s &&
                    String(s.id) === options.saleId &&
                    (!cleanStore || cleanStore === 'global' || !s.storeId || String(s.storeId) === cleanStore)
                )
              ) {
                return { applied: false, idempotentReplay: true, updatedProducts: currentProdPayload };
              }
            }

            const { nextProdList, touchedProducts, normUpdates } = validateAndApplyStockDeltasToList(
              currentProdPayload,
              stockDeltas,
              { nowIso, productMetaOverrides: options.productMetaOverrides }
            );

            const nextVersion = Number(syncMetaSnap?.exists() ? syncMetaSnap.data()?.version || 0 : 0) + 1;
            const metaPatch: Record<string, DocMetaEntry> = {};
            for (const k of getServerDocKeyAliases('products')) {
              metaPatch[k] = { updatedAt: nowIso, timestamp: ts, clientId: effectiveClient };
            }

            // Phase 3: Stage ALL writes atomically in this single transaction
            for (const u of normUpdates) {
              const normProdRef = adapter.doc(adapter.db, 'scratch_products_v1', u.productId);
              const normStockUpdate: Record<string, any> = {
                id: u.productId,
                gameNo: String(u.existingProd?.gameNo || u.rawDelta.gameNo || '0000'),
                name: String(u.existingProd?.name || u.rawDelta.name || u.productId),
                denomination: Math.max(100, Number(u.existingProd?.denomination || u.rawDelta.denomination || 100)),
                ticketsPerBook: u.tpb,
                currentStock: adapter.increment(u.netTicketDelta),
                [u.stockKey]: {
                  books: adapter.increment(u.netDBooks),
                  looseTickets: adapter.increment(u.netDLoose)
                },
                _rev: adapter.increment(1),
                _updatedAt: nowIso,
                _clientId: effectiveClient
              };
              if (u.netDOpened !== 0) {
                normStockUpdate.openedBooksCount = adapter.increment(u.netDOpened);
              }
              transaction.set(normProdRef, normStockUpdate, { merge: true });
            }

            const { nextOps, nextOpStorePairs } = buildNextProdOpsAndPairs(
              prodDocData,
              idemp?.token,
              idemp?.storeId
            );
            const mirrorBody = sanitizeFirestoreValue({
              payload: compactPayloadForFirestore('scratch_products_v1', nextProdList),
              ops: nextOps,
              ...(nextOpStorePairs ? { opStorePairs: nextOpStorePairs } : {}),
              updatedAt: nowIso,
              timestamp: ts,
              clientId: effectiveClient
            });
            transaction.set(prodMirrorRef, { ...mirrorBody, rev: adapter.increment(1) }, { merge: true });
            transaction.set(prodShortRef, { ...mirrorBody, rev: adapter.increment(1) }, { merge: true });

            if (idemp && opRef) {
              const opRecord: IdempotencyOpRecord = {
                id: idemp.opDocId,
                opKey: idemp.opKey,
                token: idemp.token,
                orgId: idemp.orgId,
                storeId: idemp.storeId,
                opType: idemp.opType,
                digest,
                version: nextVersion,
                lastUpdated: nowIso,
                createdAt: nowIso,
                updatedProducts: compactPayloadForFirestore('scratch_products_v1', touchedProducts),
                clientId: effectiveClient
              };
              transaction.set(opRef, sanitizeFirestoreValue(opRecord));
            }

            transaction.set(
              syncMetaRef,
              {
                payload: metaPatch,
                version: adapter.increment(1),
                updatedAt: nowIso,
                timestamp: ts,
                clientId: effectiveClient
              },
              { merge: true }
            );

            return { applied: true, updatedProducts: nextProdList };
          })
        );
        return txResult;
      } catch (err) {
        if (isStoreDomainError(err) || explicitAdapterProvided || isStrictMultiInstanceCloudRun()) {
          throw err;
        }
      }
    }

    // Disk mode: serialized lock + validate everything + persist idempotency ops + single atomic rename
    return withDiskTxLock(() => {
      const disk = readDiskSnapshotFresh();
      const idempMap: Record<string, IdempotencyOpRecord> = { ...(disk.__idempotencyOps || {}) };
      const rawProducts: any[] = Array.isArray(disk.documents.products || disk.documents.scratch_products_v1)
        ? disk.documents.products || disk.documents.scratch_products_v1
        : [];
      const salesList: any[] = Array.isArray(disk.documents.sales || disk.documents.scratch_sales_v1)
        ? disk.documents.sales || disk.documents.scratch_sales_v1
        : [];

      if (idemp) {
        const existingOp = idempMap[idemp.opKey];
        if (existingOp) {
          if (existingOp.digest !== digest) {
            throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
              opKey: idemp.opKey
            });
          }
          return {
            applied: false,
            idempotentReplay: true,
            updatedProducts: rawProducts
          };
        }
      }

      if (options.saleId && salesList.some((s: any) => s && String(s.id) === options.saleId)) {
        return { applied: false, idempotentReplay: true, updatedProducts: rawProducts };
      }

      const { nextProdList, touchedProducts } = validateAndApplyStockDeltasToList(rawProducts, stockDeltas, {
        nowIso,
        productMetaOverrides: options.productMetaOverrides
      });

      const nextVersion = (disk.version || 1) + 1;
      for (const k of getServerDocKeyAliases('products')) {
        disk.documents[k] = nextProdList;
        disk.__meta![k] = { updatedAt: nowIso, timestamp: ts, clientId: effectiveClient };
      }
      if (idemp) {
        idempMap[idemp.opKey] = {
          id: idemp.opDocId,
          opKey: idemp.opKey,
          token: idemp.token,
          orgId: idemp.orgId,
          storeId: idemp.storeId,
          opType: idemp.opType,
          digest,
          version: nextVersion,
          lastUpdated: nowIso,
          createdAt: nowIso,
          updatedProducts: touchedProducts,
          clientId: effectiveClient
        };
      }
      disk.__idempotencyOps = idempMap;
      disk.version = nextVersion;
      disk.lastUpdated = nowIso;
      writeDiskSnapshotAtomic(disk, { throwOnError: true });

      return { applied: true, updatedProducts: nextProdList };
    });
  }

  /**
   * P0-01 / P0-02 / P0-03 單一跨集合原子交易：
   * - 統一銷售、票號、流水帳、商品庫存與持久冪等紀錄的提交時點
   * - 任一品項無效、商品不存在、庫存不足、同單改量衝突或寫入前中斷皆零寫入
   * - Firestore 模式於同一 runTransaction 內先讀後寫；磁碟模式於同一檔案鎖內先檢核再以暫存檔原子替換
   */
  async function executeAtomicMutation(params: {
    upserts?: Record<string, any>;
    replacements?: Record<string, any>;
    deletes?: Record<string, string[]>;
    stockDeltas?: StockDeltaInput[];
    saleId?: string;
    opId?: string;
    orgId?: string;
    storeId?: string;
    opType?: string;
    clientId?: string;
    timestamp?: number;
  }): Promise<{
    committed: boolean;
    version: number;
    lastUpdated: string;
    updatedProducts?: any[];
    digest?: string;
    opId?: string;
    saleId?: string;
    storeId?: string;
    committedEvent?: CommittedSyncEventRecord;
    normalizedSync?: { totalCount: number; completedCount: number; failedIds: string[] };
    idempotentReplay?: boolean;
  }> {
    const ts =
      typeof params.timestamp === 'number' && Number.isFinite(params.timestamp)
        ? Math.max(Date.now(), params.timestamp)
        : Date.now();
    const nowIso = taipeiOffsetIso(new Date(ts));
    const effectiveClient = params.clientId && params.clientId.length >= 3 ? params.clientId : instanceId;

    const hasStockDeltas = Array.isArray(params.stockDeltas) && params.stockDeltas.length > 0;
    if (hasStockDeltas) {
      // Fail fast on malformed inputs or non-integer quantities before touching storage
      validateRawStockDeltas(params.stockDeltas!);
    }

    const rawProductUpserts =
      params.upserts && typeof params.upserts === 'object'
        ? params.upserts.scratch_products_v1 || params.upserts.products
        : undefined;
    const productMetaOverrides = Array.isArray(rawProductUpserts)
      ? rawProductUpserts
      : rawProductUpserts
      ? [rawProductUpserts]
      : undefined;

    // Normalize operations grouped by canonical docKey (never double-write replacements if already handled)
    const handledCanonicals = new Set<string>();
    const deletesByCanonical = new Map<string, string[]>();
    const upsertsByCanonical = new Map<string, any[]>();
    const replacementsByCanonical = new Map<string, any>();

    if (hasStockDeltas) {
      handledCanonicals.add('scratch_products_v1');
    }

    if (params.deletes && typeof params.deletes === 'object') {
      for (const [docKey, idList] of Object.entries(params.deletes)) {
        if (!isValidSyncDocKey(docKey)) continue;
        const canonical = getCanonicalServerDocKey(docKey);
        if (canonical === 'scratch_audit_logs_v1') continue;
        const cleanIds = (Array.isArray(idList) ? idList : []).filter(
          (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128
        );
        if (cleanIds.length > 0) {
          handledCanonicals.add(canonical);
          const prev = deletesByCanonical.get(canonical) || [];
          deletesByCanonical.set(canonical, [...prev, ...cleanIds]);
        }
      }
    }

    if (params.upserts && typeof params.upserts === 'object') {
      for (const [docKey, incoming] of Object.entries(params.upserts)) {
        if (!isValidSyncDocKey(docKey)) continue;
        const canonical = getCanonicalServerDocKey(docKey);
        // stockDeltas 已於同一交易內完成商品庫存原子加減與 activeBookInventory 合併，不可再重複 upsert 覆蓋！
        if (hasStockDeltas && canonical === 'scratch_products_v1') continue;
        const incomingList = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
        if (incomingList.length === 0) continue;
        handledCanonicals.add(canonical);
        const prev = upsertsByCanonical.get(canonical) || [];
        upsertsByCanonical.set(canonical, [...prev, ...incomingList]);
      }
    }

    if (params.replacements && typeof params.replacements === 'object') {
      for (const [docKey, payload] of Object.entries(params.replacements)) {
        if (!isValidSyncDocKey(docKey)) continue;
        const canonical = getCanonicalServerDocKey(docKey);
        if (handledCanonicals.has(canonical)) continue;
        handledCanonicals.add(canonical);
        replacementsByCanonical.set(canonical, payload);
      }
    }

    const idemp = buildIdempotencyKeyParts({
      saleId: params.saleId,
      opId: params.opId,
      orgId: params.orgId,
      storeId: params.storeId,
      opType: params.opType,
      defaultOpType: 'atomic_mutation'
    });
    const digest = computeCanonicalDigest(
      normalizeAtomicBusinessDigestInput({
        stockDeltas: params.stockDeltas,
        upserts: params.upserts,
        deletes: params.deletes,
        replacements: params.replacements
      })
    );

    const incomingSalesList = upsertsByCanonical.get('scratch_sales_v1') || [];

    if (adapter) {
      try {
        // Preload archive chunks outside transaction for any touched archive docs to keep tx RTT minimal
        const touchedArchiveCanonicals = Array.from(handledCanonicals).filter(c => ARCHIVE_DOC_KEYS.has(c));
        if (touchedArchiveCanonicals.length > 0) {
          await Promise.all(
            touchedArchiveCanonicals.map(async c => {
              const preDoc = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, c).catch(() => null);
              if (Array.isArray(preDoc?.archives) && preDoc.archives.length > 0) {
                await loadServerArchiveChunks(preDoc.archives.map(String)).catch(() => {});
              }
            })
          );
        }

        const runAtomicFirestoreTx = (includeSyncEvents: boolean) =>
          withTimeout(
            adapter.runTransaction(adapter.db, async transaction => {
              // Phase 1: ALL reads before ANY write
              const docsToRead = new Set<string>(handledCanonicals);
              if (params.saleId || incomingSalesList.length > 0) {
                docsToRead.add('scratch_sales_v1');
              }
              // P0-01 / P0-03: 有任何新銷售寫入時一律讀取商品主檔與已售票號清冊，檢核售出扣庫一致性與防重複售票
              if (incomingSalesList.length > 0) {
                docsToRead.add('scratch_products_v1');
                docsToRead.add('scratch_sold_tickets_v1');
              }
              if (upsertsByCanonical.has('scratch_sold_tickets_v1')) {
                docsToRead.add('scratch_sold_tickets_v1');
                docsToRead.add('scratch_sales_v1');
              }
              const needTombstoneDoc =
                docsToRead.has('scratch_products_v1') &&
                (deletesByCanonical.has('scratch_products_v1') ||
                  upsertsByCanonical.has('scratch_products_v1') ||
                  replacementsByCanonical.has('scratch_products_v1'));
              if (needTombstoneDoc) {
                docsToRead.add('scratch_deleted_product_ids_v1');
              }

              const readList = Array.from(docsToRead);
              const syncMetaRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SYNC_META_DOC_KEY);
              const syncEventsRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SYNC_EVENTS_DOC_KEY);
              const opRef = idemp ? adapter.doc(adapter.db, IDEMPOTENCY_COLLECTION, idemp.opDocId) : null;

              const [syncMetaSnap, syncEventsSnap, opSnap, ...docSnaps] = await Promise.all([
                transaction.get(syncMetaRef),
                includeSyncEvents ? transaction.get(syncEventsRef) : Promise.resolve(null),
                opRef ? transaction.get(opRef) : Promise.resolve(null),
                ...readList.map(c => transaction.get(adapter.doc(adapter.db, CLOUD_COLLECTION, c)))
              ]);

            const snapByCanonical = new Map<string, any>();
            readList.forEach((c, idx) => {
              const s = docSnaps[idx];
              snapByCanonical.set(c, s && s.exists() ? s.data() : undefined);
            });

            // Load any uncached archive chunks inside Phase 1 (still before any write!)
            const txLoadedChunks = new Map<string, any[]>();
            const uncachedArcIds: string[] = [];
            for (const c of readList) {
              if (!ARCHIVE_DOC_KEYS.has(c)) continue;
              const d = snapByCanonical.get(c);
              if (Array.isArray(d?.archives)) {
                for (const arcId of d.archives.map(String)) {
                  if (arcId && !immutableArchiveChunkCache.has(arcId) && !uncachedArcIds.includes(arcId)) {
                    uncachedArcIds.push(arcId);
                  }
                }
              }
            }
            if (uncachedArcIds.length > 0) {
              const limited = uncachedArcIds.slice(0, 15);
              const arcSnaps = await Promise.all(
                limited.map(id => transaction.get(adapter.doc(adapter.db, CLOUD_COLLECTION, id)))
              );
              limited.forEach((id, idx) => {
                const s = arcSnaps[idx];
                const p = s && s.exists() ? s.data()?.payload : undefined;
                if (Array.isArray(p)) txLoadedChunks.set(id, p);
              });
            }

            // Phase 2: ALL validation & in-memory state transition (zero writes yet!)
            const currentSyncVersion = Number(syncMetaSnap?.exists() ? syncMetaSnap.data()?.version || 0 : 0);
            const prodSnapData = snapByCanonical.get('scratch_products_v1');
            const salesSnapData = snapByCanonical.get('scratch_sales_v1');

            const expandSnapPayload = (canonical: string, snapData: any): any => {
              if (!snapData || snapData.payload === undefined) return undefined;
              if (!ARCHIVE_DOC_KEYS.has(canonical) || !Array.isArray(snapData.payload)) {
                return snapData.payload;
              }
              const archives = Array.isArray(snapData.archives) ? snapData.archives.map(String) : [];
              const removedSet = new Set<string>(
                Array.isArray(snapData.removed) ? snapData.removed.map(String) : []
              );
              const clearedAt = Number(snapData.clearedAt || 0);
              return unionServerMainWithArchives(
                canonical,
                snapData.payload,
                archives,
                removedSet,
                clearedAt,
                txLoadedChunks
              );
            };

            const incomingSoldTicketsList = upsertsByCanonical.get('scratch_sold_tickets_v1') || [];
            const hasIncomingTicketBarcodes =
              incomingSoldTicketsList.length > 0 ||
              incomingSalesList.some((s: any) => Array.isArray(s?.soldTickets) && s.soldTickets.length > 0);

            const targetSaleLookupKeys = new Set<string>();
            if (typeof params.saleId === 'string' && params.saleId.trim()) {
              targetSaleLookupKeys.add(params.saleId.trim());
              if (params.storeId && params.storeId !== 'global') {
                targetSaleLookupKeys.add(`${params.storeId.trim()}::${params.saleId.trim()}`);
              }
            }
            for (const s of incomingSalesList) {
              if (s && s.id !== undefined && s.id !== null) {
                const rk = serverRecordKey('scratch_sales_v1', s);
                if (rk) targetSaleLookupKeys.add(rk);
                targetSaleLookupKeys.add(String(s.id));
                if (params.storeId && params.storeId !== 'global') {
                  targetSaleLookupKeys.add(`${params.storeId.trim()}::${String(s.id)}`);
                }
              }
            }

            const existingSalesList: any[] = hasIncomingTicketBarcodes
              ? Array.isArray(expandSnapPayload('scratch_sales_v1', salesSnapData))
                ? expandSnapPayload('scratch_sales_v1', salesSnapData)
                : []
              : expandMainPlusTargetedArchiveRows(
                  'scratch_sales_v1',
                  salesSnapData,
                  targetSaleLookupKeys,
                  txLoadedChunks
                );

            // 2a. Durable idempotency check
            if (idemp && opSnap && opSnap.exists()) {
              const existingOp = opSnap.data() as IdempotencyOpRecord;
              if (existingOp.digest !== digest) {
                throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
                  opKey: idemp.opKey
                });
              }
              return {
                idempotentReplay: true,
                version: Number(existingOp.version || currentSyncVersion || 1),
                lastUpdated: String(existingOp.lastUpdated || nowIso),
                updatedProducts: existingOp.updatedProducts,
                txLoadedChunks,
                newChunks: new Map<string, any[]>()
              };
            }

            // 2b. Legacy saleId / prod.ops check (prevents silent overwrite even on legacy snapshots)
            const legacySaleCheck = checkLegacySaleIdempotency(
              existingSalesList,
              incomingSalesList,
              params.saleId,
              hasStockDeltas,
              params.storeId
            );
            if (
              legacySaleCheck.isExactReplay ||
              (idemp && hasStockDeltas && isProdOpsTokenRecordedForStore(prodSnapData, idemp.token, idemp.storeId))
            ) {
              const existingProdArr: any[] = Array.isArray(prodSnapData?.payload) ? prodSnapData.payload : [];
              const touchedIds = new Set((params.stockDeltas || []).map(d => String(d.productId)));
              return {
                idempotentReplay: true,
                version: currentSyncVersion || 1,
                lastUpdated: String(syncMetaSnap?.data()?.updatedAt || nowIso),
                updatedProducts: hasStockDeltas
                  ? existingProdArr.filter((p: any) => p && touchedIds.has(String(p.id)))
                  : undefined,
                txLoadedChunks,
                newChunks: new Map<string, any[]>()
              };
            }

            // 2b-2. P0-03 首次寫入新銷售單與扣庫／金額／停售／票號重複／重複作廢一致性核對
            const curProdsForValidation: any[] = Array.isArray(prodSnapData?.payload) ? prodSnapData.payload : [];
            const soldTicketsSnapData = snapByCanonical.get('scratch_sold_tickets_v1');
            const existingSoldTicketsList: any[] = hasIncomingTicketBarcodes
              ? Array.isArray(expandSnapPayload('scratch_sold_tickets_v1', soldTicketsSnapData))
                ? expandSnapPayload('scratch_sold_tickets_v1', soldTicketsSnapData)
                : []
              : [];

            if (incomingSalesList.length > 0 || incomingSoldTicketsList.length > 0) {
              try {
                if (incomingSalesList.length > 0) {
                  validateNoDuplicateVoidOrRevert({
                    incomingSales: incomingSalesList,
                    existingSales: existingSalesList,
                    opType: params.opType,
                    stockDeltas: params.stockDeltas
                  });
                  validateNewSalesAgainstStockDeltas({
                    incomingSales: incomingSalesList,
                    existingSales: existingSalesList,
                    existingProducts: curProdsForValidation,
                    stockDeltas: params.stockDeltas,
                    opType: params.opType,
                    defaultStoreId: params.storeId
                  });
                }
                validateNoDuplicateSoldTickets({
                  incomingSoldTickets: incomingSoldTicketsList,
                  existingSoldTickets: existingSoldTicketsList,
                  incomingSales: incomingSalesList,
                  existingSales: existingSalesList,
                  opType: params.opType
                });
              } catch (valErr) {
                if (valErr instanceof SaleStockValidationError) {
                  throw new StoreDomainError(valErr.code, valErr.statusCode, valErr.message, valErr.details);
                }
                throw valErr;
              }
            }

            // 2c. Validate & compute stockDeltas
            let stockResult: {
              nextProdList: any[];
              touchedProducts: any[];
              normUpdates: AggregatedStockNormUpdate[];
            } | null = null;
            if (hasStockDeltas) {
              stockResult = validateAndApplyStockDeltasToList(curProdsForValidation, params.stockDeltas!, {
                nowIso,
                productMetaOverrides
              });
            }

            // 2d. Compute all other collection deletes / upserts / replacements in memory
            const tombSnapData = snapByCanonical.get('scratch_deleted_product_ids_v1');
            const deletedProdSet = new Set<string>(
              Array.isArray(tombSnapData?.payload) ? tombSnapData.payload.map((x: any) => String(x)) : []
            );
            let updatedTombstones: string[] | undefined;

            const stagedDocWrites: Array<{
              canonical: string;
              aliases: string[];
              docBodyToWrite: Record<string, any>;
              isProducts: boolean;
              normUpserts?: any[];
              fullLedgerRows?: any[];
            }> = [];
            const allNewChunks = new Map<string, any[]>();

            for (const canonical of handledCanonicals) {
              if (hasStockDeltas && canonical === 'scratch_products_v1') continue;
              const snapData = snapByCanonical.get(canonical);
              const isArchiveDoc = ARCHIVE_DOC_KEYS.has(canonical);
              const isProducts = canonical === 'scratch_products_v1';
              const existingArchives: string[] =
                isArchiveDoc && Array.isArray(snapData?.archives) ? snapData.archives.map(String) : [];
              const existingRemoved = new Set<string>(
                isArchiveDoc && Array.isArray(snapData?.removed) ? snapData.removed.map(String) : []
              );
              const existingClearedAt = isArchiveDoc ? Number(snapData?.clearedAt || 0) : 0;

              const upList = upsertsByCanonical.get(canonical);
              const canUseTargetedArchiveWindow =
                isArchiveDoc &&
                !replacementsByCanonical.has(canonical) &&
                canonical !== 'scratch_sold_tickets_v1';
              const upTargetKeys = new Set<string>();
              if (canUseTargetedArchiveWindow && Array.isArray(upList)) {
                for (const inc of upList) {
                  if (inc && inc.id !== undefined && inc.id !== null) {
                    const rk = serverRecordKey(canonical, inc);
                    if (rk) upTargetKeys.add(rk);
                    upTargetKeys.add(String(inc.id));
                  }
                }
              }

              let workingPayload = canUseTargetedArchiveWindow
                ? expandMainPlusTargetedArchiveRows(canonical, snapData, upTargetKeys, txLoadedChunks)
                : expandSnapPayload(canonical, snapData);
              let allowDestructiveReplace = false;
              const allowRecreateIds = new Set<string>();

              const delIds = deletesByCanonical.get(canonical);
              if (delIds && delIds.length > 0) {
                for (const id of delIds) existingRemoved.add(id);
                if (isProducts) {
                  for (const id of delIds) deletedProdSet.add(id);
                  updatedTombstones = Array.from(deletedProdSet);
                }
                const delSet = new Set(delIds);
                workingPayload = (Array.isArray(workingPayload) ? workingPayload : []).filter(
                  (entry: any) => entry && !delSet.has(String(entry.id || ''))
                );
                allowDestructiveReplace = !isArchiveDoc;
              }

              if (upList && upList.length > 0) {
                const cleanedUpList: any[] = [];
                for (const inc of upList) {
                  if (!inc || typeof inc !== 'object') continue;
                  if (inc.id !== undefined && inc.id !== null) {
                    const incId = String(inc.id);
                    if (isProducts && deletedProdSet.has(incId) && !inc._isCreate) continue;
                    if (inc._isCreate) {
                      allowRecreateIds.add(incId);
                      if (deletedProdSet.delete(incId)) {
                        updatedTombstones = Array.from(deletedProdSet);
                      }
                    }
                  }
                  const { _isCreate, ...cleanInc } = inc;
                  cleanedUpList.push(cleanInc);
                }
                const res = computeMergedPayload(
                  canonical,
                  workingPayload,
                  cleanedUpList,
                  deletedProdSet,
                  allowRecreateIds,
                  false
                );
                workingPayload = res.mergedPayload;
                if (res.updatedTombstones) updatedTombstones = res.updatedTombstones;
              }

              if (replacementsByCanonical.has(canonical)) {
                const repPayload = replacementsByCanonical.get(canonical);
                const res = computeMergedPayload(
                  canonical,
                  workingPayload,
                  repPayload,
                  deletedProdSet,
                  allowRecreateIds,
                  false
                );
                workingPayload = res.mergedPayload;
                if (res.updatedTombstones) updatedTombstones = res.updatedTombstones;
              }

              const nextPayload =
                isArchiveDoc && Array.isArray(workingPayload)
                  ? sortServerRowsNewestFirst(
                      workingPayload.filter((it: any) => {
                        const k = serverRecordKey(canonical, it);
                        return !k || !existingRemoved.has(k);
                      })
                    )
                  : workingPayload;

              const { docBodyToWrite, newChunks } = buildFirestoreDocWritePlan(canonical, snapData, nextPayload, {
                isArchiveDoc,
                allowDestructiveReplace,
                existingArchives,
                existingRemoved,
                existingClearedAt,
                txLoadedChunks,
                ts,
                iso: nowIso,
                effectiveClient
              });
              for (const [arcId, rows] of newChunks) allNewChunks.set(arcId, rows);

              stagedDocWrites.push({
                canonical,
                aliases: getServerDocKeyAliases(canonical),
                docBodyToWrite,
                isProducts,
                normUpserts: upList && canonical !== 'scratch_sold_tickets_v1' ? upList : undefined,
                fullLedgerRows: Array.isArray(nextPayload) ? nextPayload : undefined
              });
            }

            // Phase 3: ALL writes execute atomically inside this single Firestore transaction
            const nextVersion = currentSyncVersion + 1;
            const touchedMetaKeys = new Set<string>();

            if (stockResult) {
              touchedMetaKeys.add('products');
              for (const u of stockResult.normUpdates) {
                const normProdRef = adapter.doc(adapter.db, 'scratch_products_v1', u.productId);
                const normStockUpdate: Record<string, any> = {
                  id: u.productId,
                  gameNo: String(u.existingProd?.gameNo || u.rawDelta.gameNo || '0000'),
                  name: String(u.existingProd?.name || u.rawDelta.name || u.productId),
                  denomination: Math.max(100, Number(u.existingProd?.denomination || u.rawDelta.denomination || 100)),
                  ticketsPerBook: u.tpb,
                  currentStock: adapter.increment(u.netTicketDelta),
                  [u.stockKey]: {
                    books: adapter.increment(u.netDBooks),
                    looseTickets: adapter.increment(u.netDLoose)
                  },
                  _rev: adapter.increment(1),
                  _updatedAt: nowIso,
                  _clientId: effectiveClient
                };
                if (u.netDOpened !== 0) {
                  normStockUpdate.openedBooksCount = adapter.increment(u.netDOpened);
                }
                transaction.set(normProdRef, normStockUpdate, { merge: true });
              }

              const { nextOps, nextOpStorePairs } = buildNextProdOpsAndPairs(
                prodSnapData,
                idemp?.token,
                idemp?.storeId
              );
              const mirrorBody = sanitizeFirestoreValue({
                payload: compactPayloadForFirestore('scratch_products_v1', stockResult.nextProdList),
                ops: nextOps,
                ...(nextOpStorePairs ? { opStorePairs: nextOpStorePairs } : {}),
                updatedAt: nowIso,
                timestamp: ts,
                clientId: effectiveClient
              });
              transaction.set(
                adapter.doc(adapter.db, CLOUD_COLLECTION, 'scratch_products_v1'),
                { ...mirrorBody, rev: adapter.increment(1) },
                { merge: true }
              );
              transaction.set(
                adapter.doc(adapter.db, CLOUD_COLLECTION, 'products'),
                { ...mirrorBody, rev: adapter.increment(1) },
                { merge: true }
              );
            }

            for (const [arcId, rows] of allNewChunks) {
              transaction.set(
                adapter.doc(adapter.db, CLOUD_COLLECTION, arcId),
                sanitizeFirestoreValue({
                  payload: rows,
                  updatedAt: nowIso,
                  timestamp: ts,
                  clientId: effectiveClient
                })
              );
            }

            const overflowNormalizedTasks: Array<{
              canonical: string;
              items: any[];
              fullLedgerRows?: any[];
              isProductsDoc: boolean;
            }> = [];
            for (const plan of stagedDocWrites) {
              touchedMetaKeys.add(plan.canonical);
              for (const k of plan.aliases) {
                transaction.set(
                  adapter.doc(adapter.db, CLOUD_COLLECTION, k),
                  {
                    ...plan.docBodyToWrite,
                    ...(plan.isProducts ? { rev: adapter.increment(1) } : {})
                  },
                  { merge: true }
                );
              }
              if (plan.normUpserts && plan.aliases.some(k => k.startsWith('scratch_'))) {
                const collisionIds = detectCrossStoreSameIdSet(
                  plan.canonical,
                  plan.fullLedgerRows && plan.fullLedgerRows.length > 0
                    ? plan.fullLedgerRows
                    : plan.normUpserts
                );
                const inTxNormItems = plan.normUpserts.slice(0, 25);
                const overflowItems = plan.normUpserts.slice(25);
                if (overflowItems.length > 0) {
                  overflowNormalizedTasks.push({
                    canonical: plan.canonical,
                    items: overflowItems,
                    fullLedgerRows: plan.fullLedgerRows,
                    isProductsDoc: plan.isProducts
                  });
                }
                for (const item of inTxNormItems) {
                  if (!item || !item.id) continue;
                  const { _isCreate, ...cleanItem } = compactServerItem(plan.canonical, item);
                  if (plan.isProducts && !item._isCreate) {
                    const {
                      stockHQ: _shq,
                      stockBranchA: _sba,
                      stockBranchB: _sbb,
                      stockBranchC: _sbc,
                      openedBooksCount: _obc,
                      currentStock: _cs,
                      ...nonNumericMeta
                    } = cleanItem;
                    transaction.set(
                      adapter.doc(adapter.db, plan.canonical, String(item.id)),
                      {
                        ...sanitizeFirestoreValue(nonNumericMeta),
                        _rev: adapter.increment(1),
                        _updatedAt: nowIso,
                        _clientId: effectiveClient
                      },
                      { merge: true }
                    );
                  } else {
                    const normBody = {
                      ...sanitizeFirestoreValue(cleanItem),
                      _rev: adapter.increment(1),
                      _updatedAt: nowIso,
                      _clientId: effectiveClient
                    };
                    const bareId = String(item.id);
                    const scopedId = buildServerScopedReplicaDocId(plan.canonical, item);
                    transaction.set(adapter.doc(adapter.db, plan.canonical, scopedId), normBody, {
                      merge: true
                    });
                    if (scopedId !== bareId && !collisionIds.has(bareId)) {
                      transaction.set(adapter.doc(adapter.db, plan.canonical, bareId), normBody, {
                        merge: true
                      });
                    }
                  }
                }
              }
            }

            if (updatedTombstones) {
              const tombBody = sanitizeFirestoreValue({
                payload: updatedTombstones.slice(-1000),
                updatedAt: nowIso,
                timestamp: ts,
                clientId: effectiveClient
              });
              for (const tk of getServerDocKeyAliases('deleted_product_ids')) {
                transaction.set(adapter.doc(adapter.db, CLOUD_COLLECTION, tk), tombBody, { merge: true });
              }
            }

            if (idemp && opRef) {
              const opRecord: IdempotencyOpRecord = {
                id: idemp.opDocId,
                opKey: idemp.opKey,
                token: idemp.token,
                orgId: idemp.orgId,
                storeId: idemp.storeId,
                opType: idemp.opType,
                digest,
                version: nextVersion,
                lastUpdated: nowIso,
                createdAt: nowIso,
                updatedProducts: stockResult
                  ? compactPayloadForFirestore('scratch_products_v1', stockResult.touchedProducts)
                  : undefined,
                clientId: effectiveClient
              };
              transaction.set(opRef, sanitizeFirestoreValue(opRecord));
            }

            const metaPatch: Record<string, DocMetaEntry> = {};
            for (const rawKey of touchedMetaKeys) {
              for (const k of getServerDocKeyAliases(rawKey)) {
                metaPatch[k] = { updatedAt: nowIso, timestamp: ts, clientId: effectiveClient };
              }
            }
            if (Object.keys(metaPatch).length > 0 || idemp) {
              transaction.set(
                syncMetaRef,
                {
                  payload: metaPatch,
                  version: adapter.increment(1),
                  updatedAt: nowIso,
                  timestamp: ts,
                  clientId: effectiveClient
                },
                { merge: true }
              );
            }

            // P0-05: 於同一交易內原子產生全域遞增事件序號與唯一 eventId，並寫入跨實例共享事件表
            const prevEventsDoc = includeSyncEvents && syncEventsSnap?.exists() ? syncEventsSnap.data() : undefined;
            const prevEventSeq = includeSyncEvents
              ? Number(prevEventsDoc?.version || 0)
              : Math.max(inMemoryFastEventSeq, nextVersion - 1);
            const nextEventSeq = prevEventSeq + 1;
            const committedEvent: CommittedSyncEventRecord = {
              eventId: `evt_${nextEventSeq}_${crypto.randomBytes(6).toString('hex')}`,
              eventSeq: nextEventSeq,
              type: 'atomic_transaction',
              version: nextVersion,
              timestamp: ts,
              committedAt: nowIso,
              instanceId,
              storeId: params.storeId,
              clientId: effectiveClient,
              saleId: params.saleId,
              opId: params.opId,
              digest,
              upserts:
                upsertsByCanonical.size > 0
                  ? Object.fromEntries(Array.from(upsertsByCanonical.entries()))
                  : undefined,
              deletes:
                deletesByCanonical.size > 0
                  ? Object.fromEntries(Array.from(deletesByCanonical.entries()))
                  : undefined,
              stockDeltas: hasStockDeltas ? params.stockDeltas : undefined,
              updatedProducts: stockResult
                ? compactPayloadForFirestore('scratch_products_v1', stockResult.touchedProducts)
                : undefined
            };
            if (includeSyncEvents) {
              const existingEventsArr: CommittedSyncEventRecord[] = Array.isArray(prevEventsDoc?.payload)
                ? prevEventsDoc.payload
                : [];
              const sanitizedEvent = sanitizeFirestoreValue(committedEvent);
              const trimmedEvents =
                existingEventsArr.length >= MAX_COMMITTED_EVENTS_RETENTION
                  ? [...existingEventsArr.slice(-(MAX_COMMITTED_EVENTS_RETENTION - 1)), sanitizedEvent]
                  : [...existingEventsArr, sanitizedEvent];
              const minAvailSeq =
                trimmedEvents.length > 0 ? Number(trimmedEvents[0].eventSeq || 1) : nextEventSeq;
              transaction.set(
                syncEventsRef,
                {
                  payload: trimmedEvents,
                  version: nextEventSeq,
                  rev: minAvailSeq,
                  updatedAt: nowIso,
                  timestamp: ts,
                  clientId: effectiveClient
                },
                { merge: false }
              );
            }

            return {
              idempotentReplay: false,
              version: nextVersion,
              lastUpdated: nowIso,
              updatedProducts: stockResult ? stockResult.touchedProducts : undefined,
              committedEvent,
              txLoadedChunks,
              newChunks: allNewChunks,
              overflowNormalizedTasks
            };
          })
        );

        let txOut;
        if (!syncEventsDocDenied) {
          try {
            txOut = await runAtomicFirestoreTx(true);
          } catch (txErr) {
            if (isFirestorePermissionDenied(txErr)) {
              syncEventsDocDenied = true;
              txOut = await runAtomicFirestoreTx(false);
            } else {
              throw txErr;
            }
          }
        } else {
          txOut = await runAtomicFirestoreTx(false);
        }

        if (txOut.committedEvent) {
          recordInMemoryCommittedEvent(txOut.committedEvent);
        }
        for (const [id, rows] of txOut.txLoadedChunks) cacheImmutableArchiveChunk(id, rows);
        for (const [id, rows] of txOut.newChunks) cacheImmutableArchiveChunk(id, rows);

        // P1: 權威交易已提交，若超過 25 筆正規化明細，以可重試分批 writeBatch 補齊所有剩餘查詢副本，不靜默截斷
        let normalizedOverflowSummary:
          | { totalCount: number; completedCount: number; failedIds: string[] }
          | undefined;
        if (Array.isArray(txOut.overflowNormalizedTasks) && txOut.overflowNormalizedTasks.length > 0) {
          let totalCount = 0;
          let completedCount = 0;
          const failedIds: string[] = [];
          for (const task of txOut.overflowNormalizedTasks) {
            const chunkRes = await syncNormalizedUpsertsInChunks({
              canonical: task.canonical,
              items: task.items,
              fullLedgerRows: task.fullLedgerRows,
              isProductsDoc: task.isProductsDoc,
              isCreate: false,
              iso: nowIso,
              effectiveClient
            });
            totalCount += chunkRes.totalCount;
            completedCount += chunkRes.completedCount;
            failedIds.push(
              ...chunkRes.failedIds.map(fid => (fid.includes('/') ? fid : `${task.canonical}/${fid}`))
            );
          }
          normalizedOverflowSummary = { totalCount, completedCount, failedIds };
        }

        return {
          committed: true,
          version: txOut.version,
          lastUpdated: txOut.lastUpdated,
          updatedProducts: txOut.updatedProducts,
          digest,
          ...(params.opId ? { opId: params.opId } : {}),
          ...(params.saleId ? { saleId: params.saleId } : {}),
          ...(params.storeId ? { storeId: params.storeId } : {}),
          ...(txOut.committedEvent ? { committedEvent: txOut.committedEvent } : {}),
          ...(normalizedOverflowSummary ? { normalizedSync: normalizedOverflowSummary } : {}),
          ...(txOut.idempotentReplay ? { idempotentReplay: true } : {})
        };
      } catch (err) {
        if (isStoreDomainError(err) || explicitAdapterProvided || isStrictMultiInstanceCloudRun()) {
          throw err;
        }
      }
    }

    // Disk mode: single file lock -> read once -> validate EVERYTHING -> mutate in memory -> single atomic rename
    return withDiskTxLock(() => {
      const disk = readDiskSnapshotFresh();
      const idempMap: Record<string, IdempotencyOpRecord> = { ...(disk.__idempotencyOps || {}) };

      // 1. Durable idempotency check (persisted in snapshot JSON, unlimited capacity)
      if (idemp) {
        const existingOp = idempMap[idemp.opKey];
        if (existingOp) {
          if (existingOp.digest !== digest) {
            throw new StoreDomainError('IDEMPOTENCY_CONFLICT', 409, 'IDEMPOTENCY_CONFLICT', {
              opKey: idemp.opKey
            });
          }
          return {
            committed: true,
            version: existingOp.version || disk.version,
            lastUpdated: existingOp.lastUpdated || disk.lastUpdated,
            ...(params.opId ? { opId: params.opId } : {}),
            ...(params.saleId ? { saleId: params.saleId } : {}),
            ...(params.storeId ? { storeId: params.storeId } : {}),
            updatedProducts: existingOp.updatedProducts,
            idempotentReplay: true
          };
        }
      }

      // 2. Legacy sale overwrite protection
      const existingSales: any[] = Array.isArray(disk.documents.sales || disk.documents.scratch_sales_v1)
        ? disk.documents.sales || disk.documents.scratch_sales_v1
        : [];
      const legacySaleCheck = checkLegacySaleIdempotency(
        existingSales,
        incomingSalesList,
        params.saleId,
        hasStockDeltas,
        params.storeId
      );
      if (legacySaleCheck.isExactReplay) {
        const curProds: any[] = Array.isArray(disk.documents.products || disk.documents.scratch_products_v1)
          ? disk.documents.products || disk.documents.scratch_products_v1
          : [];
        const touchedIds = new Set((params.stockDeltas || []).map(d => String(d.productId)));
        return {
          committed: true,
          version: disk.version,
          lastUpdated: disk.lastUpdated,
          ...(params.opId ? { opId: params.opId } : {}),
          ...(params.saleId ? { saleId: params.saleId } : {}),
          ...(params.storeId ? { storeId: params.storeId } : {}),
          updatedProducts: hasStockDeltas
            ? curProds.filter((p: any) => p && touchedIds.has(String(p.id)))
            : undefined,
          idempotentReplay: true
        };
      }

      // 2b. P0-03 首次寫入新銷售單與扣庫／金額／停售／票號重複／重複作廢一致性核對（磁碟模式與 Firestore 共用同一套核對規則）
      const curProdsDisk: any[] = Array.isArray(disk.documents.products || disk.documents.scratch_products_v1)
        ? disk.documents.products || disk.documents.scratch_products_v1
        : [];
      const existingSoldTicketsDisk: any[] = Array.isArray(
        disk.documents.sold_tickets || disk.documents.scratch_sold_tickets_v1
      )
        ? disk.documents.sold_tickets || disk.documents.scratch_sold_tickets_v1
        : [];
      const incomingSoldTicketsDisk = upsertsByCanonical.get('scratch_sold_tickets_v1') || [];
      if (incomingSalesList.length > 0 || incomingSoldTicketsDisk.length > 0) {
        try {
          if (incomingSalesList.length > 0) {
            validateNoDuplicateVoidOrRevert({
              incomingSales: incomingSalesList,
              existingSales,
              opType: params.opType,
              stockDeltas: params.stockDeltas
            });
            validateNewSalesAgainstStockDeltas({
              incomingSales: incomingSalesList,
              existingSales,
              existingProducts: curProdsDisk,
              stockDeltas: params.stockDeltas,
              opType: params.opType,
              defaultStoreId: params.storeId
            });
          }
          validateNoDuplicateSoldTickets({
            incomingSoldTickets: incomingSoldTicketsDisk,
            existingSoldTickets: existingSoldTicketsDisk,
            incomingSales: incomingSalesList,
            existingSales,
            opType: params.opType
          });
        } catch (valErr) {
          if (valErr instanceof SaleStockValidationError) {
            throw new StoreDomainError(valErr.code, valErr.statusCode, valErr.message, valErr.details);
          }
          throw valErr;
        }
      }

      // 3. Validate & compute stockDeltas FIRST before modifying any disk documents
      let stockResult: { nextProdList: any[]; touchedProducts: any[] } | null = null;
      if (hasStockDeltas) {
        stockResult = validateAndApplyStockDeltasToList(curProdsDisk, params.stockDeltas!, {
          nowIso,
          productMetaOverrides
        });
      }

      // 4. Compute all collection mutations on working copy of disk snapshot
      const rawTomb = disk.documents.deleted_product_ids || disk.documents.scratch_deleted_product_ids_v1 || [];
      const deletedProdSet = new Set<string>(Array.isArray(rawTomb) ? rawTomb.map(String) : []);
      let updatedTombstones: string[] | undefined;

      if (stockResult) {
        for (const k of getServerDocKeyAliases('products')) {
          disk.documents[k] = stockResult.nextProdList;
          disk.__meta![k] = { updatedAt: nowIso, timestamp: ts, clientId: effectiveClient };
        }
      }

      for (const canonical of handledCanonicals) {
        if (hasStockDeltas && canonical === 'scratch_products_v1') continue;
        const aliases = getServerDocKeyAliases(canonical);
        const isProducts = canonical === 'scratch_products_v1';
        let workingPayload = aliases.map(k => disk.documents[k]).find(v => v !== undefined);
        const allowRecreateIds = new Set<string>();

        const delIds = deletesByCanonical.get(canonical);
        if (delIds && delIds.length > 0) {
          if (isProducts) {
            for (const id of delIds) deletedProdSet.add(id);
            updatedTombstones = Array.from(deletedProdSet);
          }
          const delSet = new Set(delIds);
          workingPayload = (Array.isArray(workingPayload) ? workingPayload : []).filter(
            (entry: any) => entry && !delSet.has(String(entry.id || ''))
          );
        }

        const upList = upsertsByCanonical.get(canonical);
        if (upList && upList.length > 0) {
          if (canonical === 'scratch_sold_tickets_v1') {
            const res = computeMergedPayload(
              canonical,
              workingPayload,
              upList,
              deletedProdSet,
              allowRecreateIds,
              false
            );
            workingPayload = res.mergedPayload;
          } else {
            const curList: any[] = Array.isArray(workingPayload) ? [...workingPayload] : [];
            const map = new Map<string, any>();
            for (const existing of curList) {
              if (existing && existing.id && (!isProducts || !deletedProdSet.has(String(existing.id)))) {
                const exKey = serverRecordKey(canonical, existing) || String(existing.id);
                map.set(exKey, existing);
              }
            }
            const newFront: any[] = [];
            for (const inc of upList) {
              if (inc && inc.id) {
                const incId = String(inc.id);
                const incKey = serverRecordKey(canonical, inc) || incId;
                if (isProducts && deletedProdSet.has(incId) && !inc._isCreate) continue;
                if (inc._isCreate) {
                  allowRecreateIds.add(incId);
                  if (deletedProdSet.delete(incId)) updatedTombstones = Array.from(deletedProdSet);
                }
                const { _isCreate, ...cleanInc } = inc;
                if (map.has(incKey)) {
                  map.set(incKey, { ...map.get(incKey), ...cleanInc });
                } else {
                  newFront.push(cleanInc);
                }
              }
            }
            const combined = [...newFront, ...Array.from(map.values())];
            const res = computeMergedPayload(
              canonical,
              workingPayload,
              combined,
              deletedProdSet,
              allowRecreateIds,
              false
            );
            workingPayload = res.mergedPayload;
            if (res.updatedTombstones) updatedTombstones = res.updatedTombstones;
          }
        }

        if (replacementsByCanonical.has(canonical)) {
          const repPayload = replacementsByCanonical.get(canonical);
          const res = computeMergedPayload(
            canonical,
            workingPayload,
            repPayload,
            deletedProdSet,
            allowRecreateIds,
            false
          );
          workingPayload = res.mergedPayload;
          if (res.updatedTombstones) updatedTombstones = res.updatedTombstones;
        }

        for (const k of aliases) {
          disk.documents[k] = workingPayload;
          disk.__meta![k] = { updatedAt: nowIso, timestamp: ts, clientId: effectiveClient };
        }
      }

      if (updatedTombstones) {
        disk.documents.deleted_product_ids = updatedTombstones;
        disk.documents.scratch_deleted_product_ids_v1 = updatedTombstones;
      }

      const nextVersion = (disk.version || 1) + 1;
      const nextEventSeq = (disk.__eventSeq || 0) + 1;
      const committedEvent: CommittedSyncEventRecord = {
        eventId: `evt_${nextEventSeq}_${crypto.randomBytes(6).toString('hex')}`,
        eventSeq: nextEventSeq,
        type: 'atomic_transaction',
        version: nextVersion,
        timestamp: ts,
        committedAt: nowIso,
        instanceId,
        storeId: params.storeId,
        clientId: effectiveClient,
        saleId: params.saleId,
        opId: params.opId,
        digest,
        upserts:
          upsertsByCanonical.size > 0
            ? Object.fromEntries(Array.from(upsertsByCanonical.entries()))
            : undefined,
        deletes:
          deletesByCanonical.size > 0
            ? Object.fromEntries(Array.from(deletesByCanonical.entries()))
            : undefined,
        stockDeltas: hasStockDeltas ? params.stockDeltas : undefined,
        updatedProducts: stockResult ? stockResult.touchedProducts : undefined
      };
      const prevEventsDisk = Array.isArray(disk.__committedEvents) ? disk.__committedEvents : [];
      const nextEventsDisk = [...prevEventsDisk, committedEvent].slice(-MAX_COMMITTED_EVENTS_RETENTION);
      disk.__committedEvents = nextEventsDisk;
      disk.__eventSeq = nextEventSeq;
      disk.__minAvailableEventSeq =
        nextEventsDisk.length > 0 ? Number(nextEventsDisk[0].eventSeq || 1) : nextEventSeq;

      if (idemp) {
        idempMap[idemp.opKey] = {
          id: idemp.opDocId,
          opKey: idemp.opKey,
          token: idemp.token,
          orgId: idemp.orgId,
          storeId: idemp.storeId,
          opType: idemp.opType,
          digest,
          version: nextVersion,
          lastUpdated: nowIso,
          createdAt: nowIso,
          updatedProducts: stockResult ? stockResult.touchedProducts : undefined,
          clientId: effectiveClient
        };
      }
      disk.__idempotencyOps = idempMap;
      disk.version = nextVersion;
      disk.lastUpdated = nowIso;

      // 5. Commit ENTIRE snapshot atomically via temp file + rename
      writeDiskSnapshotAtomic(disk, { throwOnError: true });

      return {
        committed: true,
        version: nextVersion,
        lastUpdated: nowIso,
        updatedProducts: stockResult ? stockResult.touchedProducts : undefined,
        digest,
        ...(params.opId ? { opId: params.opId } : {}),
        ...(params.saleId ? { saleId: params.saleId } : {}),
        ...(params.storeId ? { storeId: params.storeId } : {}),
        committedEvent
      };
    });
  }

  /**
   * 跨容器共享 DataMatrix 防重刷冪等鎖與工作站原子計數器 (`increment(1)`)
   * 確保 Cloud Run 多容器負載平衡時，不同執行個體共享同一份冪等鎖與掃描統計，不會遺失或覆寫計數。
   */
  async function processDataMatrixScan(params: {
    wsId: string;
    rawBarcode: string;
    canonicalBarcode: string;
    gameNo?: string;
    bookSerial?: string;
    ticketNo?: string;
    storePlace: string;
    storeId: string;
    lockWindowMs: number;
    timestamp?: number;
    avgKeyIntervalMs?: number;
    bypassLockForTest?: boolean;
  }): Promise<{
    ok: boolean;
    status: number;
    isDuplicateBlocked: boolean;
    lockKey: string;
    elapsedMs: number;
    blockedCount: number;
    record: any;
  }> {
    const now = Date.now();
    const nowIso = taipeiOffsetIso(new Date(now));
    const lockKey = `${params.wsId}:${params.canonicalBarcode}`;
    const safeLockKeyField = lockKey.replace(/[./[\]*~]/g, '_');

    if (adapter) {
      try {
        const txOutcome = await withTimeout(
          adapter.runTransaction(adapter.db, async transaction => {
            const locksRef = adapter.doc(adapter.db, CLOUD_COLLECTION, DM_LOCKS_DOC_KEY);
            const wsRef = adapter.doc(adapter.db, CLOUD_COLLECTION, WS_DEVICES_DOC_KEY);
            const logsRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SCAN_LOGS_DOC_KEY);

            const [locksSnap, logsSnap] = await Promise.all([
              transaction.get(locksRef),
              transaction.get(logsRef)
            ]);

            const rawLocks: Record<string, WorkstationLockEntry> =
              locksSnap.exists() && locksSnap.data()?.payload && typeof locksSnap.data()!.payload === 'object'
                ? { ...locksSnap.data()!.payload }
                : {};

            // Clean expired locks older than max(lockWindowMs, 2500)
            const expireThreshold = Math.max(params.lockWindowMs, 2500);
            for (const [k, entry] of Object.entries(rawLocks)) {
              if (!entry || now - Number(entry.timestamp || 0) > expireThreshold) {
                delete rawLocks[k];
              }
            }

            const existingLock = rawLocks[safeLockKeyField];
            const elapsedMs = existingLock ? now - Number(existingLock.timestamp || 0) : Number.POSITIVE_INFINITY;
            const scanLogs: any[] =
              logsSnap.exists() && Array.isArray(logsSnap.data()?.payload)
                ? [...logsSnap.data()!.payload]
                : [];

            if (!params.bypassLockForTest && existingLock && elapsedMs >= 0 && elapsedMs < params.lockWindowMs) {
              const nextBlockedCount = Number(existingLock.blockedCount || 0) + 1;
              rawLocks[safeLockKeyField] = {
                ...existingLock,
                blockedCount: nextBlockedCount
              };

              const blockedRecord = {
                id: `dm-scan-${now}-${Math.random().toString(36).slice(2, 6)}`,
                lockKey,
                workstation: params.wsId,
                storePlace: params.storePlace,
                storeId: params.storeId,
                barcode: params.rawBarcode,
                standardTicketCode: params.canonicalBarcode,
                gameNo: params.gameNo || '',
                bookSerial: params.bookSerial || '',
                ticketNo: params.ticketNo || '',
                timestamp: Number(params.timestamp) || now,
                serverTimestamp: now,
                elapsedSincePreviousMs: elapsedMs,
                lockWindowMs: params.lockWindowMs,
                avgKeyIntervalMs: typeof params.avgKeyIntervalMs === 'number' ? params.avgKeyIntervalMs : 8,
                status: 'BLOCKED_DUPLICATE',
                message: `【Cloud Run 跨實例共享防重刷鎖】工作站 ${params.wsId} (${params.storePlace}) 於 ${elapsedMs}ms 內重複刷入 [${params.canonicalBarcode}]，已觸發 ${params.lockWindowMs}ms 共享冪等鎖攔截，不重複扣庫存`
              };

              scanLogs.unshift(blockedRecord);
              transaction.set(
                locksRef,
                sanitizeFirestoreValue({
                  payload: rawLocks,
                  updatedAt: nowIso,
                  timestamp: now,
                  clientId: instanceId
                }),
                { merge: false }
              );
              transaction.set(
                logsRef,
                sanitizeFirestoreValue({
                  payload: scanLogs.slice(0, 150),
                  updatedAt: nowIso,
                  timestamp: now,
                  clientId: instanceId
                }),
                { merge: true }
              );
              // Use Firestore native atomic increment(1) on blockedDuplicates!
              transaction.set(
                wsRef,
                {
                  payload: {
                    [params.wsId]: {
                      workstation: params.wsId,
                      storePlace: params.storePlace,
                      storeId: params.storeId,
                      lastBarcode: params.canonicalBarcode,
                      lastScanAt: nowIso,
                      blockedDuplicates: adapter.increment(1)
                    }
                  },
                  updatedAt: nowIso,
                  timestamp: now,
                  clientId: instanceId
                },
                { merge: true }
              );

              return {
                ok: false,
                status: 429,
                isDuplicateBlocked: true,
                lockKey,
                elapsedMs,
                blockedCount: nextBlockedCount,
                record: blockedRecord
              };
            }

            rawLocks[safeLockKeyField] = {
              lockKey,
              workstation: params.wsId,
              barcode: params.canonicalBarcode,
              storePlace: params.storePlace,
              timestamp: now,
              blockedCount: 0
            };

            const acceptedRecord = {
              id: `dm-scan-${now}-${Math.random().toString(36).slice(2, 6)}`,
              lockKey,
              workstation: params.wsId,
              storePlace: params.storePlace,
              storeId: params.storeId,
              barcode: params.rawBarcode,
              standardTicketCode: params.canonicalBarcode,
              gameNo: params.gameNo || '',
              bookSerial: params.bookSerial || '',
              ticketNo: params.ticketNo || '',
              timestamp: Number(params.timestamp) || now,
              serverTimestamp: now,
              elapsedSincePreviousMs: Number.isFinite(elapsedMs) ? elapsedMs : null,
              lockWindowMs: params.lockWindowMs,
              avgKeyIntervalMs: typeof params.avgKeyIntervalMs === 'number' ? params.avgKeyIntervalMs : 8,
              status: 'ACCEPTED',
              message: `【Cloud Run 驗收通過】工作站 ${params.wsId} (${params.storePlace}) 刷入 DataMatrix [${params.canonicalBarcode}] (本號: ${params.bookSerial || '-'}, 張號: ${params.ticketNo || '-'})，已寫入跨實例共享防重刷鎖 (${params.lockWindowMs}ms)`
            };

            scanLogs.unshift(acceptedRecord);
            transaction.set(
              locksRef,
              sanitizeFirestoreValue({
                payload: rawLocks,
                updatedAt: nowIso,
                timestamp: now,
                clientId: instanceId
              }),
              { merge: false }
            );
            transaction.set(
              logsRef,
              sanitizeFirestoreValue({
                payload: scanLogs.slice(0, 150),
                updatedAt: nowIso,
                timestamp: now,
                clientId: instanceId
              }),
              { merge: true }
            );
            // Use Firestore native atomic increment(1) on totalScans!
            transaction.set(
              wsRef,
              {
                payload: {
                  [params.wsId]: {
                    workstation: params.wsId,
                    storePlace: params.storePlace,
                    storeId: params.storeId,
                    lastBarcode: params.canonicalBarcode,
                    lastScanAt: nowIso,
                    totalScans: adapter.increment(1)
                  }
                },
                updatedAt: nowIso,
                timestamp: now,
                clientId: instanceId
              },
              { merge: true }
            );

            return {
              ok: true,
              status: 200,
              isDuplicateBlocked: false,
              lockKey,
              elapsedMs,
              blockedCount: 0,
              record: acceptedRecord
            };
          })
        );
        return txOutcome;
      } catch {}
    }

    // Offline disk fallback
    const disk = readDiskSnapshotFresh();
    const rawLocks: Record<string, WorkstationLockEntry> =
      disk.documents[DM_LOCKS_DOC_KEY] && typeof disk.documents[DM_LOCKS_DOC_KEY] === 'object'
        ? { ...disk.documents[DM_LOCKS_DOC_KEY] }
        : {};
    for (const [k, entry] of Object.entries(rawLocks)) {
      if (!entry || now - Number(entry.timestamp || 0) > Math.max(params.lockWindowMs, 2500)) {
        delete rawLocks[k];
      }
    }
    const existingLock = rawLocks[safeLockKeyField];
    const elapsedMs = existingLock ? now - Number(existingLock.timestamp || 0) : Number.POSITIVE_INFINITY;
    const scanLogs: any[] = Array.isArray(disk.documents.ft6800_scan_logs) ? [...disk.documents.ft6800_scan_logs] : [];
    const wsRegistry: Record<string, any> =
      disk.documents.workstation_devices && typeof disk.documents.workstation_devices === 'object'
        ? { ...disk.documents.workstation_devices }
        : {};

    if (!params.bypassLockForTest && existingLock && elapsedMs >= 0 && elapsedMs < params.lockWindowMs) {
      existingLock.blockedCount += 1;
      rawLocks[safeLockKeyField] = existingLock;
      const blockedRecord = {
        id: `dm-scan-${now}-${Math.random().toString(36).slice(2, 6)}`,
        lockKey,
        workstation: params.wsId,
        storePlace: params.storePlace,
        storeId: params.storeId,
        barcode: params.rawBarcode,
        standardTicketCode: params.canonicalBarcode,
        gameNo: params.gameNo || '',
        bookSerial: params.bookSerial || '',
        ticketNo: params.ticketNo || '',
        timestamp: Number(params.timestamp) || now,
        serverTimestamp: now,
        elapsedSincePreviousMs: elapsedMs,
        lockWindowMs: params.lockWindowMs,
        status: 'BLOCKED_DUPLICATE',
        message: `【防重刷鎖定】工作站 ${params.wsId} 於 ${elapsedMs}ms 內重複刷入 [${params.canonicalBarcode}]`
      };
      scanLogs.unshift(blockedRecord);
      wsRegistry[params.wsId] = {
        workstation: params.wsId,
        storePlace: params.storePlace,
        storeId: params.storeId,
        lastBarcode: params.canonicalBarcode,
        lastScanAt: nowIso,
        totalScans: Number(wsRegistry[params.wsId]?.totalScans || 0),
        blockedDuplicates: Number(wsRegistry[params.wsId]?.blockedDuplicates || 0) + 1
      };
      disk.documents[DM_LOCKS_DOC_KEY] = rawLocks;
      disk.documents.ft6800_scan_logs = scanLogs.slice(0, 150);
      disk.documents.workstation_devices = wsRegistry;
      disk.version = (disk.version || 1) + 1;
      disk.lastUpdated = nowIso;
      writeDiskSnapshotAtomic(disk);
      return {
        ok: false,
        status: 429,
        isDuplicateBlocked: true,
        lockKey,
        elapsedMs,
        blockedCount: existingLock.blockedCount,
        record: blockedRecord
      };
    }

    rawLocks[safeLockKeyField] = {
      lockKey,
      workstation: params.wsId,
      barcode: params.canonicalBarcode,
      storePlace: params.storePlace,
      timestamp: now,
      blockedCount: 0
    };
    const acceptedRecord = {
      id: `dm-scan-${now}-${Math.random().toString(36).slice(2, 6)}`,
      lockKey,
      workstation: params.wsId,
      storePlace: params.storePlace,
      storeId: params.storeId,
      barcode: params.rawBarcode,
      standardTicketCode: params.canonicalBarcode,
      gameNo: params.gameNo || '',
      bookSerial: params.bookSerial || '',
      ticketNo: params.ticketNo || '',
      timestamp: Number(params.timestamp) || now,
      serverTimestamp: now,
      elapsedSincePreviousMs: Number.isFinite(elapsedMs) ? elapsedMs : null,
      lockWindowMs: params.lockWindowMs,
      status: 'ACCEPTED',
      message: `【驗收通過】工作站 ${params.wsId} 刷入 [${params.canonicalBarcode}]`
    };
    scanLogs.unshift(acceptedRecord);
    wsRegistry[params.wsId] = {
      workstation: params.wsId,
      storePlace: params.storePlace,
      storeId: params.storeId,
      lastBarcode: params.canonicalBarcode,
      lastScanAt: nowIso,
      totalScans: Number(wsRegistry[params.wsId]?.totalScans || 0) + 1,
      blockedDuplicates: Number(wsRegistry[params.wsId]?.blockedDuplicates || 0)
    };
    disk.documents[DM_LOCKS_DOC_KEY] = rawLocks;
    disk.documents.ft6800_scan_logs = scanLogs.slice(0, 150);
    disk.documents.workstation_devices = wsRegistry;
    disk.version = (disk.version || 1) + 1;
    disk.lastUpdated = nowIso;
    writeDiskSnapshotAtomic(disk);
    return {
      ok: true,
      status: 200,
      isDuplicateBlocked: false,
      lockKey,
      elapsedMs,
      blockedCount: 0,
      record: acceptedRecord
    };
  }

  async function getDataMatrixStatus(): Promise<{
    activeLocks: WorkstationLockEntry[];
    workstations: any[];
    recentLogs: any[];
    serverTime: number;
  }> {
    const now = Date.now();
    if (adapter) {
      try {
        const [locksData, wsData, logsData] = await Promise.all([
          readFirestoreDocAuthoritative(CLOUD_COLLECTION, DM_LOCKS_DOC_KEY),
          readFirestoreDocAuthoritative(CLOUD_COLLECTION, WS_DEVICES_DOC_KEY),
          readFirestoreDocAuthoritative(CLOUD_COLLECTION, SCAN_LOGS_DOC_KEY)
        ]);
        const rawLocks = locksData?.payload && typeof locksData.payload === 'object' ? locksData.payload : {};
        const activeLocks = Object.values(rawLocks).filter(
          (e: any) => e && now - Number(e.timestamp || 0) <= 2500
        ) as WorkstationLockEntry[];
        const wsMap = wsData?.payload && typeof wsData.payload === 'object' ? wsData.payload : {};
        const recentLogs = Array.isArray(logsData?.payload) ? logsData.payload.slice(0, 40) : [];
        return {
          activeLocks,
          workstations: Object.values(wsMap),
          recentLogs,
          serverTime: now
        };
      } catch {}
    }

    const disk = readDiskSnapshotReadonly();
    const rawLocks = disk.documents[DM_LOCKS_DOC_KEY] || {};
    const activeLocks = Object.values(rawLocks).filter(
      (e: any) => e && now - Number(e.timestamp || 0) <= 2500
    ) as WorkstationLockEntry[];
    const wsMap = disk.documents.workstation_devices || {};
    const recentLogs = Array.isArray(disk.documents.ft6800_scan_logs)
      ? disk.documents.ft6800_scan_logs.slice(0, 40)
      : [];
    return {
      activeLocks,
      workstations: Object.values(wsMap),
      recentLogs,
      serverTime: now
    };
  }

  async function upsertWorkstationConfig(params: {
    wsId: string;
    storePlace: string;
    storeId: string;
  }): Promise<{ workstation: any; workstations: any[] }> {
    const nowIso = taipeiOffsetIso();
    if (adapter) {
      try {
        const wsRef = adapter.doc(adapter.db, CLOUD_COLLECTION, WS_DEVICES_DOC_KEY);
        await withTimeout(
          adapter.setDoc(
            wsRef,
            {
              payload: {
                [params.wsId]: {
                  workstation: params.wsId,
                  storePlace: params.storePlace,
                  storeId: params.storeId,
                  updatedAt: nowIso,
                  totalScans: adapter.increment(0),
                  blockedDuplicates: adapter.increment(0)
                }
              },
              updatedAt: nowIso,
              timestamp: Date.now(),
              clientId: instanceId
            },
            { merge: true }
          )
        );
        const wsData = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, WS_DEVICES_DOC_KEY);
        const wsMap = wsData?.payload && typeof wsData.payload === 'object' ? wsData.payload : {};
        return {
          workstation: wsMap[params.wsId],
          workstations: Object.values(wsMap)
        };
      } catch {}
    }

    const disk = readDiskSnapshotFresh();
    const wsRegistry: Record<string, any> =
      disk.documents.workstation_devices && typeof disk.documents.workstation_devices === 'object'
        ? { ...disk.documents.workstation_devices }
        : {};
    wsRegistry[params.wsId] = {
      ...(wsRegistry[params.wsId] || { totalScans: 0, blockedDuplicates: 0, lastBarcode: '-' }),
      workstation: params.wsId,
      storePlace: params.storePlace,
      storeId: params.storeId,
      updatedAt: nowIso
    };
    disk.documents.workstation_devices = wsRegistry;
    disk.version = (disk.version || 1) + 1;
    disk.lastUpdated = nowIso;
    writeDiskSnapshotAtomic(disk);
    return {
      workstation: wsRegistry[params.wsId],
      workstations: Object.values(wsRegistry)
    };
  }

  /**
   * P0-05: 跨容器共享持久化已提交事件流（appendCommittedEvent / getCommittedEventsSince / getLatestEventSeq）
   * 確保 Cloud Run 多實例下，Instance A 提交的事件寫入外部共用儲存後，Instance B 重連或輪詢時可完整補發，
   * 且當差距超出保留視窗（500 筆）時回報 resyncRequired: true 要求用戶端全量對齊。
   */
  async function appendCommittedEvent(
    eventInput: Omit<CommittedSyncEventRecord, 'eventId' | 'eventSeq' | 'committedAt' | 'instanceId'>,
    options?: { skipFirestoreTx?: boolean }
  ): Promise<CommittedSyncEventRecord> {
    const nowTs = typeof eventInput.timestamp === 'number' && Number.isFinite(eventInput.timestamp)
      ? eventInput.timestamp
      : Date.now();
    const nowIso = taipeiOffsetIso(new Date(nowTs));

    if ((options?.skipFirestoreTx || syncEventsDocDenied) && adapter) {
      const nextSeq = Math.max(inMemoryFastEventSeq + 1, Number(eventInput.version || 0));
      const record: CommittedSyncEventRecord = {
        ...eventInput,
        eventId: `evt_${nextSeq}_${crypto.randomBytes(6).toString('hex')}`,
        eventSeq: nextSeq,
        timestamp: nowTs,
        committedAt: nowIso,
        instanceId
      };
      recordInMemoryCommittedEvent(record);
      return record;
    }

    if (adapter) {
      try {
        const committed = await withTimeout(
          adapter.runTransaction(adapter.db, async transaction => {
            const syncEventsRef = adapter.doc(adapter.db, CLOUD_COLLECTION, SYNC_EVENTS_DOC_KEY);
            const snap = await transaction.get(syncEventsRef);
            const prevData = snap.exists() ? snap.data() : undefined;
            const prevSeq = Number(prevData?.version || 0);
            const nextSeq = prevSeq + 1;
            const record: CommittedSyncEventRecord = {
              ...eventInput,
              eventId: `evt_${nextSeq}_${crypto.randomBytes(6).toString('hex')}`,
              eventSeq: nextSeq,
              timestamp: nowTs,
              committedAt: nowIso,
              instanceId
            };
            const prevArr: CommittedSyncEventRecord[] = Array.isArray(prevData?.payload) ? prevData.payload : [];
            const nextArr = [...prevArr, record].slice(-MAX_COMMITTED_EVENTS_RETENTION);
            const minAvail = nextArr.length > 0 ? Number(nextArr[0].eventSeq || 1) : nextSeq;
            transaction.set(
              syncEventsRef,
              sanitizeFirestoreValue({
                payload: nextArr,
                version: nextSeq,
                rev: minAvail,
                updatedAt: nowIso,
                timestamp: nowTs,
                clientId: eventInput.clientId || instanceId
              }),
              { merge: false }
            );
            return record;
          })
        );
        recordInMemoryCommittedEvent(committed);
        return committed;
      } catch (err) {
        if (isFirestorePermissionDenied(err)) {
          syncEventsDocDenied = true;
          const nextSeq = Math.max(inMemoryFastEventSeq + 1, Number(eventInput.version || 0));
          const record: CommittedSyncEventRecord = {
            ...eventInput,
            eventId: `evt_${nextSeq}_${crypto.randomBytes(6).toString('hex')}`,
            eventSeq: nextSeq,
            timestamp: nowTs,
            committedAt: nowIso,
            instanceId
          };
          recordInMemoryCommittedEvent(record);
          return record;
        }
        if (explicitAdapterProvided || isStrictMultiInstanceCloudRun()) throw err;
      }
    }

    return withDiskTxLock(() => {
      const disk = readDiskSnapshotFresh();
      const nextSeq = (disk.__eventSeq || 0) + 1;
      const record: CommittedSyncEventRecord = {
        ...eventInput,
        eventId: `evt_${nextSeq}_${crypto.randomBytes(6).toString('hex')}`,
        eventSeq: nextSeq,
        timestamp: nowTs,
        committedAt: nowIso,
        instanceId
      };
      const prevArr = Array.isArray(disk.__committedEvents) ? disk.__committedEvents : [];
      const nextArr = [...prevArr, record].slice(-MAX_COMMITTED_EVENTS_RETENTION);
      disk.__committedEvents = nextArr;
      disk.__eventSeq = nextSeq;
      disk.__minAvailableEventSeq = nextArr.length > 0 ? Number(nextArr[0].eventSeq || 1) : nextSeq;
      writeDiskSnapshotAtomic(disk);
      return record;
    });
  }

  async function getCommittedEventsSince(sinceSeq: number): Promise<{
    events: CommittedSyncEventRecord[];
    latestEventSeq: number;
    minAvailableEventSeq: number;
    resyncRequired: boolean;
  }> {
    const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? Math.floor(sinceSeq) : 0;

    if (adapter) {
      if (!syncEventsDocDenied) {
        try {
          const data = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, SYNC_EVENTS_DOC_KEY);
          const list: CommittedSyncEventRecord[] = Array.isArray(data?.payload) ? data.payload : [];
          const latestEventSeq = Number(data?.version || (list.length > 0 ? list[list.length - 1].eventSeq : 0));
          const minAvailableEventSeq = Number(data?.rev || (list.length > 0 ? list[0].eventSeq : 0));
          const resyncRequired =
            latestEventSeq > 0 &&
            minAvailableEventSeq > 1 &&
            safeSince < minAvailableEventSeq - 1;
          const events = resyncRequired
            ? []
            : list.filter(ev => ev && typeof ev.eventSeq === 'number' && ev.eventSeq > safeSince);
          return { events, latestEventSeq, minAvailableEventSeq, resyncRequired };
        } catch (err) {
          if (isFirestorePermissionDenied(err)) {
            syncEventsDocDenied = true;
          } else if (explicitAdapterProvided || isStrictMultiInstanceCloudRun()) {
            throw err;
          }
        }
      }

      if (syncEventsDocDenied) {
        const meta = await getSyncMeta();
        const latestEventSeq = Math.max(Number(meta.version || 0), inMemoryFastEventSeq);
        const minBufSeq =
          inMemoryCommittedEvents.length > 0 ? Number(inMemoryCommittedEvents[0].eventSeq || 0) : 0;
        const maxBufSeq =
          inMemoryCommittedEvents.length > 0
            ? Number(inMemoryCommittedEvents[inMemoryCommittedEvents.length - 1].eventSeq || 0)
            : 0;
        if (
          inMemoryCommittedEvents.length > 0 &&
          safeSince >= minBufSeq - 1 &&
          latestEventSeq <= maxBufSeq
        ) {
          return {
            events: inMemoryCommittedEvents.filter(ev => ev.eventSeq > safeSince),
            latestEventSeq,
            minAvailableEventSeq: minBufSeq,
            resyncRequired: false
          };
        }
        return {
          events: [],
          latestEventSeq,
          minAvailableEventSeq: latestEventSeq,
          resyncRequired: latestEventSeq > safeSince
        };
      }
    }

    const disk = readDiskSnapshotReadonly();
    const list: CommittedSyncEventRecord[] = Array.isArray(disk.__committedEvents) ? disk.__committedEvents : [];
    const latestEventSeq = Number(disk.__eventSeq || (list.length > 0 ? list[list.length - 1].eventSeq : 0));
    const minAvailableEventSeq = Number(
      disk.__minAvailableEventSeq || (list.length > 0 ? list[0].eventSeq : 0)
    );
    const resyncRequired =
      latestEventSeq > 0 &&
      minAvailableEventSeq > 1 &&
      safeSince < minAvailableEventSeq - 1;
    const events = resyncRequired
      ? []
      : list.filter(ev => ev && typeof ev.eventSeq === 'number' && ev.eventSeq > safeSince);
    return { events, latestEventSeq, minAvailableEventSeq, resyncRequired };
  }

  async function getLatestEventSeq(): Promise<number> {
    if (adapter) {
      if (!syncEventsDocDenied) {
        try {
          const data = await readFirestoreDocAuthoritative(CLOUD_COLLECTION, SYNC_EVENTS_DOC_KEY);
          return Number(data?.version || 0);
        } catch (err) {
          if (isFirestorePermissionDenied(err)) {
            syncEventsDocDenied = true;
          }
        }
      }
      if (syncEventsDocDenied) {
        const meta = await getSyncMeta();
        return Math.max(Number(meta.version || 0), inMemoryFastEventSeq);
      }
    }
    const disk = readDiskSnapshotReadonly();
    return Number(disk.__eventSeq || 0);
  }

  /**
   * 內容級查核前端宣稱的 `firestoreAlreadyCommitted: true` 是否真的以相符內容落盤於共用 Firestore (P0-05)：
   * - 零寫入（不呼叫 runTransaction / setDoc / writeBatch），不拖慢快速通知通道
   * - 不僅驗證 ID 存在，亦驗證 digest / storeId / 銷售金額與明細張數，防堵竄改假通知
   * - 僅回傳自共用 Firestore 讀出之權威已提交內容供 SSE 廣播，絕不直接轉發未驗證之用戶端欄位
   */
  async function verifyFirestoreCommit(params: {
    saleId?: string;
    opId?: string;
    orgId?: string;
    storeId?: string;
    opType?: string;
    upserts?: Record<string, any>;
    deletes?: Record<string, string[]>;
    stockDeltas?: StockDeltaInput[];
  }): Promise<{
    verified: boolean;
    contentMismatch?: boolean;
    version: number;
    reason?: string;
    digest?: string;
    authoritativeStoreId?: string;
    authoritativeUpserts?: Record<string, any>;
    authoritativeProducts?: any[];
  }> {
    if (!adapter) {
      return { verified: false, version: 0, reason: 'no_firestore_adapter' };
    }

    const token =
      (typeof params.saleId === 'string' && params.saleId.trim()) ||
      (typeof params.opId === 'string' && params.opId.trim()) ||
      '';

    const claimedDigest = computeCanonicalDigest(
      normalizeAtomicBusinessDigestInput({
        stockDeltas: params.stockDeltas,
        upserts: params.upserts,
        deletes: params.deletes
      })
    );
    const hasClaimedPayload = Boolean(
      (params.upserts && Object.keys(params.upserts).length > 0) ||
      (params.deletes && Object.keys(params.deletes).length > 0) ||
      (Array.isArray(params.stockDeltas) && params.stockDeltas.length > 0)
    );

    // 單一 RTT 平行查核所有候選提交依據（零寫入、不增加任何競爭交易）
    const opDocIds: string[] = [];
    if (token) {
      const candidateOpTypes = Array.from(
        new Set([params.opType, params.saleId ? 'sale' : 'atomic_mutation', 'atomic_mutation', 'sale'].filter(Boolean) as string[])
      );
      for (const candidateType of candidateOpTypes) {
        const parts = buildIdempotencyKeyParts({
          saleId: params.saleId,
          opId: params.opId,
          orgId: params.orgId,
          storeId: params.storeId,
          opType: candidateType,
          defaultOpType: candidateType
        });
        if (parts && !opDocIds.includes(parts.opDocId)) opDocIds.push(parts.opDocId);
      }
    }

    const deleteTargets: Array<{ canonical: string; ids: string[] }> = [];
    if (params.deletes && typeof params.deletes === 'object') {
      for (const [docKey, idList] of Object.entries(params.deletes)) {
        if (!isValidSyncDocKey(docKey) || !Array.isArray(idList) || idList.length === 0) continue;
        const cleanIds = idList.map(String).filter(Boolean);
        if (cleanIds.length > 0) {
          deleteTargets.push({ canonical: getCanonicalServerDocKey(docKey), ids: cleanIds });
        }
      }
    }

    const upsertTargets: Array<{ canonical: string; items: any[]; ids: string[] }> = [];
    if (params.upserts && typeof params.upserts === 'object') {
      for (const [docKey, incoming] of Object.entries(params.upserts)) {
        if (!isValidSyncDocKey(docKey)) continue;
        const list = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
        const itemsWithId = list.filter((x: any) => x && x.id);
        const ids = itemsWithId.map((x: any) => String(x.id));
        if (ids.length > 0) {
          upsertTargets.push({ canonical: getCanonicalServerDocKey(docKey), items: itemsWithId, ids });
        }
      }
    }

    const storeDocsToRead = new Set<string>([SYNC_META_DOC_KEY]);
    if (token) storeDocsToRead.add('scratch_products_v1');
    if (typeof params.saleId === 'string' && params.saleId.trim()) storeDocsToRead.add('scratch_sales_v1');
    for (const d of deleteTargets) storeDocsToRead.add(d.canonical);
    for (const u of upsertTargets) storeDocsToRead.add(u.canonical);

    const storeDocKeys = Array.from(storeDocsToRead);
    const [opResults, storeResults] = await Promise.all([
      Promise.all(opDocIds.map(id => readFirestoreDocAuthoritative(IDEMPOTENCY_COLLECTION, id).catch(() => null))),
      Promise.all(storeDocKeys.map(k => readFirestoreDocAuthoritative(CLOUD_COLLECTION, k).catch(() => null)))
    ]);

    const storeDataMap = new Map<string, any>();
    storeDocKeys.forEach((k, idx) => storeDataMap.set(k, storeResults[idx]));
    const syncMeta = storeDataMap.get(SYNC_META_DOC_KEY);
    const currentVersion = Number(syncMeta?.version || Date.now());

    // 內容比對輔助：比對宣稱寫入紀錄與共用 Firestore 內已落盤之權威紀錄關鍵欄位
    const verifyClaimedRecordMatchesCommitted = (canonical: string, claimed: any, committed: any): boolean => {
      if (!claimed || !committed || typeof committed !== 'object') return false;
      if (claimed.storeId && committed.storeId && String(claimed.storeId) !== String(committed.storeId)) {
        return false;
      }
      if (canonical === 'scratch_sales_v1') {
        if (
          claimed.totalAmount !== undefined &&
          committed.totalAmount !== undefined &&
          Number(claimed.totalAmount) !== Number(committed.totalAmount)
        ) {
          return false;
        }
        if (
          claimed.status !== undefined &&
          committed.status !== undefined &&
          String(claimed.status) !== String(committed.status)
        ) {
          return false;
        }
        if (Array.isArray(claimed.items) && Array.isArray(committed.items)) {
          if (claimed.items.length !== committed.items.length) return false;
          for (let idx = 0; idx < claimed.items.length; idx++) {
            const ci = claimed.items[idx];
            const si = committed.items[idx];
            if (!ci || !si) continue;
            if (ci.productId && si.productId && String(ci.productId) !== String(si.productId)) return false;
            const cQty = Number(ci.qty ?? ci.quantity ?? 0);
            const sQty = Number(si.qty ?? si.quantity ?? 0);
            if (cQty !== sQty) return false;
          }
        }
      }
      return true;
    };

    const extractAuthoritativeUpsertsFromFirestore = (): {
      ok: boolean;
      authoritativeUpserts: Record<string, any[]>;
      mismatchReason?: string;
    } => {
      const authoritativeUpserts: Record<string, any[]> = {};
      for (const target of upsertTargets) {
        const docData = storeDataMap.get(target.canonical);
        const payloadArr = Array.isArray(docData?.payload) ? docData.payload : [];
        const byId = new Map<string, any>(
          payloadArr.filter((x: any) => x && x.id).map((x: any) => [String(x.id), x])
        );
        const matchedCommitted: any[] = [];
        for (const claimedItem of target.items) {
          const id = String(claimedItem.id);
          const committedItem = byId.get(id);
          if (!committedItem) {
            return { ok: false, authoritativeUpserts: {}, mismatchReason: `missing_record_${id}` };
          }
          if (!verifyClaimedRecordMatchesCommitted(target.canonical, claimedItem, committedItem)) {
            return { ok: false, authoritativeUpserts: {}, mismatchReason: `content_mismatch_${target.canonical}_${id}` };
          }
          matchedCommitted.push(committedItem);
        }
        authoritativeUpserts[target.canonical] = matchedCommitted;
      }
      return { ok: true, authoritativeUpserts };
    };

    const prodDoc = storeDataMap.get('scratch_products_v1');
    const resolveAuthoritativeProducts = (fallback?: any[]): any[] | undefined => {
      if (Array.isArray(fallback) && fallback.length > 0) return fallback;
      const prodArr = Array.isArray(prodDoc?.payload) ? prodDoc.payload : [];
      if (prodArr.length === 0) return undefined;
      const touchedIds = new Set<string>();
      for (const d of Array.isArray(params.stockDeltas) ? params.stockDeltas : []) {
        if (d?.productId) touchedIds.add(String(d.productId));
      }
      const prodUpserts = upsertTargets.find(t => t.canonical === 'scratch_products_v1');
      if (prodUpserts) {
        for (const id of prodUpserts.ids) touchedIds.add(id);
      }
      if (touchedIds.size === 0) return undefined;
      const matched = prodArr.filter((p: any) => p && touchedIds.has(String(p.id)));
      return matched.length > 0 ? matched : undefined;
    };

    // 1. 優先檢查持久防重紀錄 scratch_idempotency_ops_v1/{opDocId}（含 digest 與 storeId 內容一致性比對）
    for (let i = 0; i < opDocIds.length; i++) {
      const opData = opResults[i];
      if (opData && opData.id === opDocIds[i]) {
        if (
          params.storeId &&
          opData.storeId &&
          opData.storeId !== 'global' &&
          String(params.storeId) !== String(opData.storeId)
        ) {
          return {
            verified: false,
            contentMismatch: true,
            version: Number(opData.version || currentVersion),
            reason: 'commit_store_mismatch'
          };
        }
        if (hasClaimedPayload && typeof opData.digest === 'string' && opData.digest.length === 64) {
          if (opData.digest !== claimedDigest) {
            return {
              verified: false,
              contentMismatch: true,
              version: Number(opData.version || currentVersion),
              reason: 'commit_digest_mismatch'
            };
          }
        }
        const extracted = upsertTargets.length > 0 ? extractAuthoritativeUpsertsFromFirestore() : { ok: true, authoritativeUpserts: {} };
        if (upsertTargets.length > 0 && !extracted.ok && extracted.mismatchReason?.startsWith('content_mismatch_')) {
          return {
            verified: false,
            contentMismatch: true,
            version: Number(opData.version || currentVersion),
            reason: extracted.mismatchReason
          };
        }
        return {
          verified: true,
          version: Number(opData.version || currentVersion),
          digest: opData.digest,
          authoritativeStoreId: opData.storeId && opData.storeId !== 'global' ? opData.storeId : params.storeId,
          authoritativeUpserts:
            Object.keys(extracted.authoritativeUpserts).length > 0 ? extracted.authoritativeUpserts : undefined,
          authoritativeProducts: resolveAuthoritativeProducts(opData.updatedProducts)
        };
      }
    }

    // 2. 檢查商品鏡像 doc.ops 是否已記錄該次提交的 token（若附帶 upserts 仍須通過內容一致性驗證）
    if (token) {
      if (isProdOpsTokenRecordedForStore(prodDoc, token, params.storeId)) {
        if (upsertTargets.length > 0) {
          const extracted = extractAuthoritativeUpsertsFromFirestore();
          if (!extracted.ok && extracted.mismatchReason?.startsWith('content_mismatch_')) {
            return {
              verified: false,
              contentMismatch: true,
              version: Number(prodDoc.rev || prodDoc.timestamp || currentVersion),
              reason: extracted.mismatchReason
            };
          }
          return {
            verified: true,
            version: Number(prodDoc.rev || prodDoc.timestamp || currentVersion),
            authoritativeStoreId: params.storeId,
            authoritativeUpserts:
              Object.keys(extracted.authoritativeUpserts).length > 0 ? extracted.authoritativeUpserts : undefined,
            authoritativeProducts: resolveAuthoritativeProducts()
          };
        }
        return {
          verified: true,
          version: Number(prodDoc.rev || prodDoc.timestamp || currentVersion),
          authoritativeStoreId: params.storeId,
          authoritativeProducts: resolveAuthoritativeProducts()
        };
      }
    }

    // 3. 檢查銷售鏡像 doc.payload / doc.ops 是否已含該筆 saleId 並驗證銷售金額與明細內容
    if (typeof params.saleId === 'string' && params.saleId.trim()) {
      const targetSaleId = params.saleId.trim();
      const salesDoc = storeDataMap.get('scratch_sales_v1');
      const committedSale = Array.isArray(salesDoc?.payload)
        ? (params.storeId && params.storeId !== 'global'
            ? salesDoc.payload.find((s: any) => s && String(s.id) === targetSaleId && String(s.storeId) === String(params.storeId)) ??
              salesDoc.payload.find((s: any) => s && String(s.id) === targetSaleId)
            : salesDoc.payload.find((s: any) => s && String(s.id) === targetSaleId))
        : undefined;
      if (committedSale) {
        const claimedSalesTarget = upsertTargets.find(t => t.canonical === 'scratch_sales_v1');
        const claimedSale = claimedSalesTarget?.items.find((s: any) => s && String(s.id) === targetSaleId);
        if (claimedSale && !verifyClaimedRecordMatchesCommitted('scratch_sales_v1', claimedSale, committedSale)) {
          return {
            verified: false,
            contentMismatch: true,
            version: Number(salesDoc.rev || salesDoc.timestamp || currentVersion),
            reason: 'commit_sale_content_mismatch'
          };
        }
        if (params.storeId && committedSale.storeId && String(params.storeId) !== String(committedSale.storeId)) {
          return {
            verified: false,
            contentMismatch: true,
            version: Number(salesDoc.rev || salesDoc.timestamp || currentVersion),
            reason: 'commit_store_mismatch'
          };
        }
        return {
          verified: true,
          version: Number(salesDoc.rev || salesDoc.timestamp || currentVersion),
          authoritativeStoreId: committedSale.storeId || params.storeId,
          authoritativeUpserts: { scratch_sales_v1: [committedSale] },
          authoritativeProducts: resolveAuthoritativeProducts()
        };
      }
      if (Array.isArray(salesDoc?.ops) && salesDoc.ops.map(String).includes(targetSaleId)) {
        return {
          verified: true,
          version: Number(salesDoc.rev || salesDoc.timestamp || currentVersion),
          authoritativeStoreId: params.storeId,
          authoritativeProducts: resolveAuthoritativeProducts()
        };
      }
    }

    // 4. 檢查 deletes 目標鏡像文檔是否確實已移除該 ID
    for (const target of deleteTargets) {
      const docData = storeDataMap.get(target.canonical);
      if (!docData) continue;
      const removedSet = new Set<string>(Array.isArray(docData.removed) ? docData.removed.map(String) : []);
      if (target.ids.every(id => removedSet.has(id))) {
        return {
          verified: true,
          version: Number(docData.rev || docData.timestamp || currentVersion),
          authoritativeStoreId: params.storeId
        };
      }
    }

    // 5. 檢查 upserts 目標鏡像文檔是否確實已含所有宣稱寫入之 ID 且內容相符
    if (upsertTargets.length > 0) {
      const extracted = extractAuthoritativeUpsertsFromFirestore();
      if (extracted.ok) {
        return {
          verified: true,
          version: currentVersion,
          authoritativeStoreId: params.storeId,
          authoritativeUpserts: extracted.authoritativeUpserts,
          authoritativeProducts: resolveAuthoritativeProducts()
        };
      }
      if (extracted.mismatchReason?.startsWith('content_mismatch_')) {
        return {
          verified: false,
          contentMismatch: true,
          version: currentVersion,
          reason: extracted.mismatchReason
        };
      }
    }

    return { verified: false, version: currentVersion, reason: 'commit_not_found_in_firestore' };
  }

  return {
    instanceId,
    hasFirestoreAdapter: Boolean(adapter),
    getSyncMeta,
    getSingleDoc,
    getAllDocs,
    saveSingleDoc,
    upsertCollectionItems,
    deleteCollectionItems,
    applyAtomicStockDeltas,
    executeAtomicMutation,
    verifyFirestoreCommit,
    appendCommittedEvent,
    getCommittedEventsSince,
    getLatestEventSeq,
    incrementSharedCounter,
    processDataMatrixScan,
    getDataMatrixStatus,
    upsertWorkstationConfig
  };
}

export type SharedCloudStore = ReturnType<typeof createSharedCloudStore>;

