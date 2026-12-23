import { doc, getDoc, getDocFromServer, setDoc, deleteDoc, writeBatch, onSnapshot, runTransaction, increment, Unsubscribe } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import * as firebaseMod from './firebase';
import { StoreId, ScratchSale, InventoryTransaction, ScratchProduct } from '../types';
import { taipeiOffsetIso, formatTaipeiTimeOnly } from '../utils/taipeiTime';
import {
  SaleStockValidationError,
  validateNewSalesAgainstStockDeltas
} from '../utils/saleStockConsistency';
import {
  acquireCrossTabSyncLease,
  broadcastQueueChangeAcrossTabs,
  buildAtomicQueueKey,
  buildReplicaFailureKey,
  CROSS_TAB_CHANNEL_NAME,
  detectQueueRecordStoreMismatch,
  estimateDurableStorageQuota,
  generateTxUuid,
  idbDeleteRecord,
  idbGetAllRecords,
  idbMovePendingToConflictAtomic,
  idbPutRecord,
  isIndexedDbAvailable,
  LEGACY_CONFLICT_STORAGE_KEY,
  LEGACY_PENDING_STORAGE_KEY,
  LEGACY_REPLICA_FAILURES_STORAGE_KEY,
  migrateLegacyLocalStorageQueuesToIdb,
  migrateLegacyReplicaFailuresToV3,
  normalizeForCompositeIndex,
  normalizeReplicaFailureKeyParts,
  normalizeReplicaFailureRecord,
  parseAtomicQueueKey,
  parseReplicaFailureKey,
  releaseCrossTabSyncLease,
  resetOfflineTxDbCacheForTest,
  STORE_CONFLICTED_OPS,
  STORE_PENDING_OPS,
  STORE_REPLICA_FAILURES,
  STORE_SCOPED_REPLICA_COLLECTIONS,
  type PersistedReplicaFailure,
  type StorageQuotaStatus
} from './offlineTxQueueDb';

const app = (firebaseMod as any).default || (firebaseMod as any).app;
function fsDb(): any {
  try {
    if ('getActiveFirestoreDb' in firebaseMod && typeof (firebaseMod as any).getActiveFirestoreDb === 'function') {
      return (firebaseMod as any).getActiveFirestoreDb();
    }
  } catch {}
  return (firebaseMod as any).db;
}
function recreateFsDb(): any {
  try {
    if (
      'recreateFirestoreAfterInternalAssertion' in firebaseMod &&
      typeof (firebaseMod as any).recreateFirestoreAfterInternalAssertion === 'function'
    ) {
      return (firebaseMod as any).recreateFirestoreAfterInternalAssertion();
    }
  } catch {}
  return fsDb();
}

/**
 * 嚴格禁止 CDN、反向代理與瀏覽器快取 API 回應，確保跨容器執行個體永遠取得最新權威數值
 */
export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  Pragma: 'no-cache',
  Expires: '0'
};

let inMemoryServerAuthToken: string | null = null;

export function setServerAuthToken(token: string | null): void {
  const next = token && token.trim() ? token.trim() : null;
  const changed = inMemoryServerAuthToken !== next;
  inMemoryServerAuthToken = next;
  if (changed) {
    closeSharedServerSse();
    if (next) {
      ensureSharedServerSseConnected();
    }
  }
}

export function getServerAuthToken(): string | null {
  return inMemoryServerAuthToken;
}

export function fetchApiNoStore(url: string, init?: RequestInit): Promise<Response> {
  const mergedHeaders: Record<string, string> = {
    ...NO_STORE_HEADERS,
    ...((init?.headers as Record<string, string>) || {})
  };
  if (inMemoryServerAuthToken && !mergedHeaders['Authorization'] && !mergedHeaders['authorization']) {
    mergedHeaders['Authorization'] = `Bearer ${inMemoryServerAuthToken}`;
  }
  return fetch(url, {
    ...init,
    cache: 'no-store',
    headers: mergedHeaders
  });
}

function fsIncrement(delta: number): any {
  const n = Number(delta) || 0;
  return typeof increment === 'function' ? increment(n) : n;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'error';
export type DetailedSyncState =
  | 'confirmed_synced'
  | 'syncing'
  | 'local_saved_pending'
  | 'conflict_manual_review'
  | 'cloud_confirmed_notify_pending'
  | 'sync_failed'
  | 'local_storage_failed';

export type DeploySyncMode = 'dual_engine' | 'firestore_serverless' | 'local_offline';

export type AtomicCloudMutationOutcome =
  | 'confirmed'
  | 'queued_offline'
  | 'conflict'
  | 'confirmed_notify_pending'
  | 'error';

export interface AtomicCloudMutationResult {
  ok: boolean;
  outcome: AtomicCloudMutationOutcome;
  detailedState?: DetailedSyncState;
  opId: string;
  txUuid?: string;
  version?: number;
  committedStoreId?: string;
  firestoreConfirmed: boolean;
  serverConfirmed: boolean;
  notifyPending?: boolean;
  httpStatus?: number;
  errorCode?: string;
  error?: string;
  normalizedSync?: { totalCount: number; completedCount: number; failedIds: string[] };
}

export interface PendingAtomicSyncOp {
  opId: string;
  queueKey?: string;
  txUuid?: string;
  orgId?: string;
  storeId?: string;
  operatorId?: string;
  operatorName?: string;
  workstationId?: string;
  originalTimestamp?: string;
  saleId?: string;
  notifyOnly: boolean;
  payload: Record<string, any>;
  attempts: number;
  maxRetries?: number;
  maxRetriesReached?: boolean;
  syncState?: DetailedSyncState;
  lastError?: string;
  lastHttpStatus?: number;
  createdAt: number;
  nextRetryAt: number;
}

export interface ConflictedAtomicSyncOp {
  opId: string;
  queueKey?: string;
  txUuid?: string;
  orgId?: string;
  storeId?: string;
  operatorId?: string;
  operatorName?: string;
  workstationId?: string;
  originalTimestamp?: string;
  saleId?: string;
  httpStatus: number;
  errorCode: string;
  error: string;
  payload: Record<string, any>;
  createdAt: number;
}

export interface StoreSyncStatusSummary {
  storeId: string;
  pendingCount: number;
  conflictCount: number;
  failedCount: number;
  notifyPendingCount: number;
  lastConfirmedAt: string | null;
}

export interface ModuleSyncResult {
  module: string;
  ok: boolean;
  version: number | null;
  timestamp: number;
  source: 'firestore' | 'server' | 'none';
  error?: string;
}

export interface CloudStorageSyncInfo {
  lastSyncTime: string | null;
  lastSuccessTime?: string | null;
  lastAttemptTime?: string | null;
  lastConfirmedSyncTime?: string | null;
  status: SyncStatus;
  detailedState?: DetailedSyncState;
  errorMessage?: string;
  isCloudReady: boolean;
  inventoryVerified?: boolean;
  inventoryVerificationStatus?: 'verified' | 'pending_verification';
  moduleSyncResults?: Record<string, ModuleSyncResult>;
  firestoreQuotaCircuitOpen?: boolean;
  backendServerAvailable?: boolean;
  deployMode?: DeploySyncMode;
  pendingCount?: number;
  conflictCount?: number;
  confirmedCount?: number;
  failedCount?: number;
  notifyPendingCount?: number;
  replicaPendingCount?: number;
  queueStorageFailed?: boolean;
  storageQuotaWarning?: string | null;
  storeSyncStatuses?: Record<string, StoreSyncStatusSummary>;
}

const FS_QUOTA_CIRCUIT_KEY = 'scratch_fs_quota_circuit_v1';
const FS_QUOTA_COOLDOWN_MS = 60 * 1000; // 60s auto-recovery cooldown so upgraded Firebase recovers swiftly
let memoryQuotaExhaustedUntil = 0;
let lastQuotaWarningLoggedAt = 0;
let activeRecoveryProbePromise: Promise<boolean> | null = null;

// 後端可用性自動探測狀態 (支援 Firebase Hosting / Vercel / Netlify 純靜態無伺服器部署)
let backendServerAvailableState: boolean | null = null;
let backendProbeLastCheckedAt = 0;
const BACKEND_PROBE_TTL_MS = 60 * 1000;
let forcedServerlessFirestoreMode = false;

export function setServerlessFirestoreOnlyMode(enabled: boolean): void {
  forcedServerlessFirestoreMode = enabled;
  backendServerAvailableState = enabled ? false : null;
  notifyStatus({
    backendServerAvailable: !enabled,
    deployMode: enabled ? 'firestore_serverless' : 'dual_engine'
  });
}

export function isServerlessFirestoreOnlyMode(): boolean {
  if (forcedServerlessFirestoreMode) return true;
  try {
    const envMode = (import.meta as any)?.env?.VITE_DEPLOY_MODE;
    if (envMode === 'firebase_static' || envMode === 'serverless') {
      return true;
    }
  } catch {}
  return backendServerAvailableState === false;
}

/**
 * 自動探測 Express (/api/health) 後端是否可用：
 * 當部署於無 Express 後端的純靜態環境（如 Firebase Hosting / Vercel）或後端未回應時，
 * 自動將同步引擎切換為「100% Firestore 原生模式」，不拋出 /api/sync/* 連線錯誤。
 */
export async function checkBackendServerAvailable(forceProbe: boolean = false): Promise<boolean> {
  if (forcedServerlessFirestoreMode) {
    backendServerAvailableState = false;
    return false;
  }
  const now = Date.now();
  if (!forceProbe && backendServerAvailableState !== null && (now - backendProbeLastCheckedAt) < BACKEND_PROBE_TTL_MS) {
    return backendServerAvailableState;
  }
  if (typeof window === 'undefined' || typeof fetch === 'undefined' || !window.location?.origin?.startsWith('http')) {
    backendServerAvailableState = false;
    backendProbeLastCheckedAt = now;
    return false;
  }

  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 800) : null;
    const res = await fetchApiNoStore('/api/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller ? controller.signal : undefined
    });
    if (timeoutId) clearTimeout(timeoutId);

    const contentType = res.headers?.get('content-type') || '';
    const isJsonOk = res.ok && contentType.includes('application/json');
    backendServerAvailableState = isJsonOk;
    backendProbeLastCheckedAt = now;
    notifyStatus({
      backendServerAvailable: isJsonOk,
      deployMode: isJsonOk ? 'dual_engine' : 'firestore_serverless'
    });
    return isJsonOk;
  } catch {
    backendServerAvailableState = false;
    backendProbeLastCheckedAt = now;
    notifyStatus({
      backendServerAvailable: false,
      deployMode: 'firestore_serverless'
    });
    return false;
  }
}

export function isFirestoreQuotaExhausted(): boolean {
  const now = Date.now();
  if (memoryQuotaExhaustedUntil > now) return true;
  if (memoryQuotaExhaustedUntil > 0 && memoryQuotaExhaustedUntil <= now) {
    memoryQuotaExhaustedUntil = 0;
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
      const raw = globalThis.sessionStorage.getItem(FS_QUOTA_CIRCUIT_KEY);
      if (raw) {
        const until = Number(raw);
        if (Number.isFinite(until) && until > now && until - now <= FS_QUOTA_COOLDOWN_MS) {
          memoryQuotaExhaustedUntil = until;
          return true;
        }
        // 自動清除升級前殘留之超長 15 分鐘舊斷路器紀錄
        globalThis.sessionStorage.removeItem(FS_QUOTA_CIRCUIT_KEY);
      }
    }
  } catch {}
  return false;
}

export function markFirestoreQuotaExhausted(): void {
  const now = Date.now();
  const wasAlreadyOpen = memoryQuotaExhaustedUntil > now;
  const until = now + FS_QUOTA_COOLDOWN_MS;
  memoryQuotaExhaustedUntil = until;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
      globalThis.sessionStorage.setItem(FS_QUOTA_CIRCUIT_KEY, String(until));
    }
  } catch {}
  // 立即卸載所有活動中的 Firestore onSnapshot 串流，防止 18 個監聽器同時重試洗版告警
  // 注意：不呼叫 disableNetwork/enableNetwork，避免中斷進行中的交易導致 Firestore SDK b815 斷言錯誤
  detachAllActiveFirestoreSnapshots();
  if (!wasAlreadyOpen && now - lastQuotaWarningLoggedAt > 15_000) {
    lastQuotaWarningLoggedAt = now;
    console.warn('[CloudSync] Firestore quota temporarily saturated; switched to resilient server + local sync mode (auto-reprobing in 60s).');
  }
  notifyStatus({ firestoreQuotaCircuitOpen: true });
}

export function resetFirestoreQuotaCircuit(): void {
  memoryQuotaExhaustedUntil = 0;
  markMirrorDocSuccess();
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sessionStorage) {
      globalThis.sessionStorage.removeItem(FS_QUOTA_CIRCUIT_KEY);
    }
  } catch {}
  notifyStatus({ firestoreQuotaCircuitOpen: false });
  reattachAllRegisteredFirestoreSnapshots();
}

export function buildFirestoreErrorInfo(
  err: unknown,
  operationType: OperationType = OperationType.GET,
  path: string | null = null
): FirestoreErrorInfo {
  let currentUser: any = null;
  try {
    currentUser = getAuth(app).currentUser;
  } catch {}
  return {
    error: err instanceof Error ? err.message : String((err as any)?.message || err),
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider: any) => ({
          providerId: provider?.providerId ?? null,
          email: provider?.email ?? null
        })) || []
    }
  };
}

function isQuotaError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code.includes('resource-exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('Quota limit exceeded') ||
    msg.includes('Quota exceeded')
  );
}

export function isFirestoreInternalAssertionError(err: unknown): boolean {
  if (!err) return false;
  const msg = String((err as any)?.message || err);
  return (
    msg.includes('INTERNAL ASSERTION FAILED') ||
    msg.includes('Unexpected state') ||
    msg.includes('ID: b815') ||
    msg.includes('ID: ca9')
  );
}

let lastInternalAssertionRecoveryAt = 0;
export function recoverFromFirestoreInternalAssertion(err?: unknown): void {
  const now = Date.now();
  if (now - lastInternalAssertionRecoveryAt > 5000) {
    lastInternalAssertionRecoveryAt = now;
    console.warn('[CloudSync] Self-healing Firestore SDK internal state (recreating clean Firestore instance):', (err as any)?.message || err);
  }
  detachAllActiveFirestoreSnapshots();
  recreateFsDb();
  setTimeout(() => {
    reattachAllRegisteredFirestoreSnapshots();
  }, 120);
}

function handleFirestoreError(
  err: any,
  operationType: OperationType = OperationType.WRITE,
  path: string | null = null,
  rethrowOnPermissionDenied: boolean = false
): void {
  if (!err) return;
  if (isFirestoreInternalAssertionError(err)) {
    recoverFromFirestoreInternalAssertion(err);
    return;
  }
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  if (isQuotaError(err)) {
    markFirestoreQuotaExhausted();
    return;
  }
  if (code.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
    const errInfo = buildFirestoreErrorInfo(err, operationType, path);
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    if (rethrowOnPermissionDenied) {
      throw new Error(JSON.stringify(errInfo));
    }
  }
}

/**
 * 啟動與手動重連專用：向伺服器端實測讀取 /test/connection (getDocFromServer)，
 * 一旦使用者完成 Firebase 升級或隔日配額恢復，立即自動解除舊斷路器並恢復所有即時監聽！
 */
export async function probeAndRecoverFirestoreConnection(): Promise<boolean> {
  if (!canUseFirestoreSdk()) return false;
  if (activeRecoveryProbePromise) return activeRecoveryProbePromise;

  activeRecoveryProbePromise = (async () => {
    try {
      const currentDb = fsDb();
      if (typeof getDocFromServer === 'function') {
        await withFastTimeout(getDocFromServer(doc(currentDb, 'test', 'connection')), 4000);
      } else {
        await withFastTimeout(getDoc(doc(currentDb, 'test', 'connection')), 4000);
      }
      mirrorWriteFailing = false;
      resetFirestoreQuotaCircuit();
      return true;
    } catch (error: any) {
      if (isFirestoreInternalAssertionError(error)) {
        recoverFromFirestoreInternalAssertion(error);
      }
      if (error instanceof Error && error.message.includes('the client is offline')) {
        console.error('Please check your Firebase configuration.');
      }
      if (isQuotaError(error)) {
        markFirestoreQuotaExhausted();
        return false;
      }
      // 非配額錯誤（例如短暫網路抖動）不鎖死斷路器
      return !isFirestoreQuotaExhausted();
    } finally {
      activeRecoveryProbePromise = null;
    }
  })();

  return activeRecoveryProbePromise;
}

const DOC_KEY_ALIAS_MAP: Record<string, string> = {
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
  deleted_product_ids: 'scratch_deleted_product_ids_v1',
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
  scratch_deleted_product_ids_v1: 'deleted_product_ids'
};

export function getMirrorDocKeys(docKey: string): string[] {
  const alias = DOC_KEY_ALIAS_MAP[docKey];
  return alias && alias !== docKey ? [docKey, alias] : [docKey];
}

export function getPrimaryCanonicalDocKey(docKey: string): string {
  if (docKey.startsWith('scratch_')) return docKey;
  const alias = DOC_KEY_ALIAS_MAP[docKey];
  if (alias && alias.startsWith('scratch_')) return alias;
  return docKey;
}

const ALLOWED_NORMALIZED_COLLECTIONS = new Set<string>([
  'scratch_products_v1',
  'scratch_purchase_orders_v1',
  'scratch_pos_v1',
  'scratch_transfers_v1',
  'scratch_sales_v1',
  'scratch_inventory_tx_v1',
  'scratch_stock_adjustments_v1',
  'scratch_stock_adj_v1',
  'scratch_stocktake_v1',
  'scratch_audit_logs_v1',
  'scratch_login_logs_v1',
  'scratch_accounts_v1',
  'scratch_users_v1'
]);


// 用於識別當前客戶端實例，確保跨分頁/跨設備精準同步，不依賴易出錯的 timestamp 差額 (C01)
export const CLIENT_INSTANCE_ID = typeof window !== 'undefined'
  ? (window.sessionStorage.getItem('scratch_client_id') || (() => {
      const id = 'client_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
      window.sessionStorage.setItem('scratch_client_id', id);
      return id;
    })())
  : 'client_node_' + Math.random().toString(36).slice(2);

// 監聽器與狀態回呼
type StatusListener = (info: CloudStorageSyncInfo) => void;
const statusListeners = new Set<StatusListener>();

let currentSyncInfo: CloudStorageSyncInfo = {
  lastSyncTime: null,
  lastSuccessTime: null,
  lastAttemptTime: null,
  lastConfirmedSyncTime: null,
  status: 'syncing',
  isCloudReady: true,
  inventoryVerified: true,
  inventoryVerificationStatus: 'verified',
  backendServerAvailable: true,
  deployMode: 'dual_engine',
  pendingCount: 0,
  conflictCount: 0
};

/** 追蹤尚未成功寫入 Firestore 的主鏡像文檔；一旦重試成功立即自動解除錯誤燈號 */
const failingMirrorDocs = new Set<string>();
let mirrorWriteFailing = false;
let lastMirrorWriteError: string | null = null;

/** P0-01 / P0-02: 持久化離線待傳、衝突與失敗副本佇列（IndexedDB 逐筆保存 + 安全 localStorage 降級，絕不 200 筆截斷） */
const ATOMIC_PENDING_OPS_STORAGE_KEY = LEGACY_PENDING_STORAGE_KEY;
const ATOMIC_CONFLICT_OPS_STORAGE_KEY = LEGACY_CONFLICT_STORAGE_KEY;
const MAX_ATOMIC_RETRY_ATTEMPTS = 10;
const pendingAtomicOps = new Map<string, PendingAtomicSyncOp>();
const conflictedAtomicOps = new Map<string, ConflictedAtomicSyncOp>();
const failedReplicaTasks = new Map<string, PersistedReplicaFailure>();
const storeLastConfirmedMap = new Map<string, string>();
let confirmedAtomicCount = 0;
let atomicRetryTimer: any = null;
let reconcileInFlightPromise: Promise<{
  confirmedIds: string[];
  conflictedIds: string[];
  remainingPendingIds: string[];
  skippedDueToLock?: boolean;
}> | null = null;
let lastConfirmedSyncTimeValue: string | null = null;
let forceBackendApiOverrideForTest: boolean | null = null;
let queueStorageFailed = false;
let storageQuotaWarningMessage: string | null = null;
let storageQuotaCriticalBlocked = false;
let idbHydrationPromise: Promise<void> | null = null;
const storageWarning = '無法完整保存同步佇列。請勿關閉或重新整理頁面，暫停新增交易並立即核對原單。';

export type AtomicSyncResolutionListener = (event: {
  opId: string;
  saleId?: string;
  storeId?: string;
  status: 'CONFIRMED' | 'CONFLICT' | 'FAILED' | 'MANUALLY_RESOLVED';
  cloudConfirmedAt?: string | null;
  version?: number;
  errorCode?: string;
  error?: string;
  operatorName?: string;
  reason?: string;
}) => void;
const atomicSyncResolutionListeners = new Set<AtomicSyncResolutionListener>();

export function subscribeAtomicSyncResolutions(listener: AtomicSyncResolutionListener): () => void {
  atomicSyncResolutionListeners.add(listener);
  return () => {
    atomicSyncResolutionListeners.delete(listener);
  };
}

function emitAtomicSyncResolution(event: Parameters<AtomicSyncResolutionListener>[0]): void {
  atomicSyncResolutionListeners.forEach(listener => {
    try {
      listener(event);
    } catch {}
  });
}

const CANONICAL_TO_LOCAL_LEDGER_KEY: Record<string, string> = {
  scratch_products_v1: 'scratch_wms_products',
  scratch_purchase_orders_v1: 'scratch_wms_pos',
  scratch_pos_v1: 'scratch_wms_pos',
  scratch_transfers_v1: 'scratch_wms_transfers',
  scratch_sales_v1: 'scratch_wms_sales',
  scratch_shift_handovers_v1: 'scratch_wms_shift_handovers',
  scratch_stocktake_v1: 'scratch_wms_stocktake',
  scratch_offline_queue_v1: 'scratch_wms_offline_queue',
  scratch_accounts_v1: 'scratch_wms_accounts',
  scratch_users_v1: 'scratch_wms_accounts',
  scratch_inventory_tx_v1: 'scratch_wms_inventory_tx',
  scratch_stock_adjustments_v1: 'scratch_wms_stock_adjustments',
  scratch_stock_adj_v1: 'scratch_wms_stock_adjustments',
  scratch_audit_logs_v1: 'scratch_wms_audit_logs',
  scratch_login_logs_v1: 'scratch_wms_login_logs',
  scratch_hq_config_v1: 'scratch_wms_hq_config',
  scratch_sold_tickets_v1: 'scratch_wms_sold_tickets',
  scratch_redeemed_tickets_v1: 'scratch_wms_redeemed_tickets',
  scratch_bank_statements_v1: 'scratch_wms_bank_statements'
};

export function getAtomicOpQueueKey(item: {
  orgId?: string | null;
  storeId?: string | null;
  opId: string;
  queueKey?: string;
  payload?: Record<string, any>;
}): string {
  const parsed = item.queueKey ? parseAtomicQueueKey(item.queueKey) : null;
  if (parsed) return parsed.queueKey;
  const resolvedStore = String(item.storeId || item.payload?.storeId || 'global').trim() || 'global';
  return buildAtomicQueueKey(item.orgId, resolvedStore, item.opId);
}

function findAtomicQueueMapKey<T extends { opId: string; orgId?: string; storeId?: string; queueKey?: string; payload?: Record<string, any> }>(
  map: Map<string, T>,
  keyOrOpId: string,
  scope?: { orgId?: string; storeId?: string }
): string | null {
  const cleanTarget = String(keyOrOpId || '').trim();
  if (!cleanTarget) return null;
  if (map.has(cleanTarget)) return cleanTarget;
  if (scope?.storeId) {
    const candidate = buildAtomicQueueKey(scope.orgId, scope.storeId, cleanTarget);
    if (map.has(candidate)) return candidate;
  }
  const matches: string[] = [];
  for (const [k, val] of map.entries()) {
    if (val.opId !== cleanTarget && val.queueKey !== cleanTarget) continue;
    if (scope?.orgId && String(val.orgId || 'default-org') !== String(scope.orgId)) continue;
    if (scope?.storeId) {
      const valStore = String(val.storeId || val.payload?.storeId || 'global');
      if (valStore !== String(scope.storeId)) continue;
    }
    matches.push(k);
  }
  if (matches.length === 1) return matches[0];
  return null;
}

export function buildStoreScopedReplicaFirestoreDocId(
  collectionKey: string,
  docId: string,
  storeId?: string | null,
  orgId?: string | null
): string {
  const canonical = getPrimaryCanonicalDocKey(collectionKey);
  const cleanDocId = String(docId || '').trim();
  if (!cleanDocId) return cleanDocId;
  if (!STORE_SCOPED_REPLICA_COLLECTIONS.has(canonical)) return cleanDocId;
  const cleanStore = String(storeId || '').trim();
  if (!cleanStore || cleanStore === 'global' || cleanStore === 'ALL' || cleanStore.startsWith('UNKNOWN')) {
    return cleanDocId;
  }
  const cleanOrg = String(orgId || 'default-org').trim() || 'default-org';
  const expectedPrefix = cleanOrg !== 'default-org' ? `${cleanOrg}__${cleanStore}__` : `${cleanStore}__`;
  if (cleanDocId.startsWith(expectedPrefix)) return cleanDocId;
  return `${expectedPrefix}${cleanDocId}`;
}

function lookupLocalLedgerStoreOwners(collectionKey: string, docId: string): string[] {
  try {
    const canonical = getPrimaryCanonicalDocKey(collectionKey);
    const localKey = CANONICAL_TO_LOCAL_LEDGER_KEY[canonical];
    if (!localKey || typeof globalThis === 'undefined' || !globalThis.localStorage) return [];
    const raw = globalThis.localStorage.getItem(localKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const owners = new Set<string>();
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue;
      if (String(row.id || '') !== docId) continue;
      const st = String(row.storeId || row.targetStore || '').trim();
      if (st && st !== 'global' && st !== 'ALL') {
        owners.add(st);
      }
    }
    return Array.from(owners);
  } catch {
    return [];
  }
}

export function normalizeReplicaTaskIdentity(
  rawIdOrPath: string,
  fallbackCollectionKey = 'scratch_inventory_tx_v1'
): { id: string; collectionKey: string; docId: string; parsedOrgId?: string; parsedStoreId?: string } | null {
  const trimmed = String(rawIdOrPath || '').trim();
  if (!trimmed) return null;
  const compositeParsed = parseReplicaFailureKey(trimmed);
  if (compositeParsed) {
    const collectionKey = getPrimaryCanonicalDocKey(compositeParsed.collectionKey);
    return {
      id: `${collectionKey}/${compositeParsed.docId}`,
      collectionKey,
      docId: compositeParsed.docId,
      parsedOrgId: compositeParsed.orgId,
      parsedStoreId: compositeParsed.storeId
    };
  }
  const slashIdx = trimmed.indexOf('/');
  const rawCol = slashIdx > 0 ? trimmed.slice(0, slashIdx).trim() : fallbackCollectionKey;
  const docId = (slashIdx > 0 ? trimmed.slice(slashIdx + 1) : trimmed).trim();
  if (!rawCol || !docId) return null;
  const collectionKey = getPrimaryCanonicalDocKey(rawCol);
  return {
    id: `${collectionKey}/${docId}`,
    collectionKey,
    docId
  };
}

function hydrateSingleLegacyOrPersistedReplicaItem(item: Record<string, any>): PersistedReplicaFailure | null {
  if (!item || typeof item !== 'object') return null;
  const rawId = String(item.id || item.docId || '').trim();
  if (!rawId) return null;
  const norm = normalizeReplicaTaskIdentity(rawId, item.collectionKey);
  if (!norm) return null;

  const isStoreScoped = STORE_SCOPED_REPLICA_COLLECTIONS.has(norm.collectionKey);
  const outerStore = String(item.storeId || norm.parsedStoreId || '').trim();
  const innerStore =
    item.data && typeof item.data === 'object'
      ? String(item.data.storeId || item.data.targetStore || '').trim()
      : '';
  const orgId =
    String(item.orgId || norm.parsedOrgId || (item.data && typeof item.data === 'object' ? item.data.orgId || '' : '') || 'default-org').trim() ||
    'default-org';

  let resolvedStore = outerStore || innerStore || (isStoreScoped ? '' : 'global');
  let requiresManualReview = Boolean(item.requiresManualReview);
  let ambiguousReason: string | undefined = item.ambiguousReason;

  if (
    isStoreScoped &&
    outerStore &&
    outerStore !== 'global' &&
    !outerStore.startsWith('UNKNOWN') &&
    innerStore &&
    innerStore !== 'global' &&
    outerStore !== innerStore
  ) {
    requiresManualReview = true;
    resolvedStore = `UNKNOWN_STORE_${outerStore}_${innerStore}`;
    ambiguousReason = `外層店別 (${outerStore}) 與副本內容店別 (${innerStore}) 不一致，保留待主管核對`;
  } else if (
    isStoreScoped &&
    (!resolvedStore || resolvedStore === 'global' || resolvedStore.startsWith('UNKNOWN'))
  ) {
    const owners = lookupLocalLedgerStoreOwners(norm.collectionKey, norm.docId);
    if (owners.length === 1) {
      resolvedStore = owners[0];
    } else {
      requiresManualReview = true;
      resolvedStore =
        owners.length > 1
          ? `UNKNOWN_AMBIGUOUS_${owners.slice().sort().join('_')}`
          : resolvedStore && resolvedStore.startsWith('UNKNOWN')
          ? resolvedStore
          : 'UNKNOWN_STORE';
      ambiguousReason =
        owners.length > 1
          ? `主帳存在多個分店同號紀錄 (${owners.join(', ')})，禁止直接合併，保留待主管核對`
          : '舊版待修復副本紀錄缺少分店歸屬，保留待主管核對';
    }
  }

  return normalizeReplicaFailureRecord({
    ...item,
    id: norm.id,
    orgId,
    storeId: resolvedStore || (isStoreScoped ? 'UNKNOWN_STORE' : 'global'),
    collectionKey: norm.collectionKey,
    docId: norm.docId,
    attempts: Number(item.attempts || 1),
    lastError: requiresManualReview
      ? 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW'
      : item.lastError || 'NORMALIZED_REPLICA_SYNC_FAILED',
    ...(requiresManualReview ? { requiresManualReview: true, ambiguousReason } : {}),
    createdAt: Number(item.createdAt || Date.now()),
    updatedAt: Number(item.updatedAt || Date.now())
  });
}

function isPlaceholderReplicaData(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return true;
  const keys = Object.keys(data as Record<string, any>).filter(
    k => k !== 'id' && k !== '_repairedAt' && k !== '_clientId' && k !== '_updatedAt' && k !== '_rev'
  );
  return keys.length === 0;
}

function buildIsolatedMismatchConflictOp(item: Record<string, any>, reason: string, outerStoreId: string): ConflictedAtomicSyncOp {
  const normalized = normalizeForCompositeIndex({
    opId: String(item.opId),
    txUuid: item.txUuid || generateTxUuid(),
    orgId: item.orgId || 'default-org',
    storeId: outerStoreId || item.storeId || 'global',
    operatorId: item.operatorId,
    operatorName: item.operatorName,
    workstationId: item.workstationId,
    originalTimestamp: item.originalTimestamp,
    saleId: item.saleId,
    httpStatus: 409,
    errorCode: 'STORE_SCOPE_MISMATCH',
    error: reason,
    payload: item.payload || {},
    createdAt: Number(item.createdAt || Date.now())
  });
  return normalized as ConflictedAtomicSyncOp;
}

function loadPersistedAtomicQueues(): void {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
    const rawPending = globalThis.localStorage.getItem(ATOMIC_PENDING_OPS_STORAGE_KEY);
    if (rawPending) {
      const arr = JSON.parse(rawPending);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item.opId === 'string' && item.opId) {
            const check = detectQueueRecordStoreMismatch(item);
            if (check.mismatch) {
              const isolated = buildIsolatedMismatchConflictOp(item, check.reason || 'STORE_SCOPE_MISMATCH', check.outerStoreId);
              conflictedAtomicOps.set(isolated.queueKey!, isolated);
            } else {
              const normalized = normalizeForCompositeIndex({ ...item, storeId: check.outerStoreId }) as PendingAtomicSyncOp;
              pendingAtomicOps.set(normalized.queueKey!, normalized);
            }
          }
        }
      }
    }
    const rawConflict = globalThis.localStorage.getItem(ATOMIC_CONFLICT_OPS_STORAGE_KEY);
    if (rawConflict) {
      const arr = JSON.parse(rawConflict);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item.opId === 'string' && item.opId) {
            const check = detectQueueRecordStoreMismatch(item);
            const normalized = normalizeForCompositeIndex({ ...item, storeId: check.outerStoreId }) as ConflictedAtomicSyncOp;
            conflictedAtomicOps.set(normalized.queueKey!, normalized);
          }
        }
      }
    }
    const rawReplica = globalThis.localStorage.getItem(LEGACY_REPLICA_FAILURES_STORAGE_KEY);
    if (rawReplica) {
      const arr = JSON.parse(rawReplica);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const hydrated = hydrateSingleLegacyOrPersistedReplicaItem(item);
          if (hydrated && hydrated.replicaKey) {
            failedReplicaTasks.set(hydrated.replicaKey, hydrated);
          }
        }
      }
    }
  } catch {}
}
loadPersistedAtomicQueues();

/**
 * 啟動／重啟後自 IndexedDB v3 複合鍵表還原完整離線交易與副本待修復佇列，並安全移轉舊版 v1/v2 表與 localStorage 資料（驗證完畢前絕不刪舊鍵）
 */
export async function hydrateOfflineQueuesFromIndexedDb(): Promise<{
  pendingCount: number;
  conflictCount: number;
  replicaFailureCount: number;
  migratedPending: number;
  migratedConflict: number;
  isolatedMismatchCount?: number;
  migratedReplicaCount?: number;
  ambiguousReplicaCount?: number;
}> {
  let migratedPending = 0;
  let migratedConflict = 0;
  let isolatedMismatchCount = 0;
  let migratedReplicaCount = 0;
  let ambiguousReplicaCount = 0;
  if (isIndexedDbAvailable()) {
    try {
      const mig = await migrateLegacyLocalStorageQueuesToIdb();
      migratedPending = mig.migratedPendingCount;
      migratedConflict = mig.migratedConflictCount;
      isolatedMismatchCount = mig.isolatedMismatchCount;

      const repMig = await migrateLegacyReplicaFailuresToV3({
        resolveCanonicalCollectionKey: getPrimaryCanonicalDocKey,
        resolveLedgerStoreOwners: lookupLocalLedgerStoreOwners
      });
      migratedReplicaCount = repMig.migratedCount;
      ambiguousReplicaCount = repMig.ambiguousCount;

      const [idbPending, idbConflicts, idbReplicas] = await Promise.all([
        idbGetAllRecords<PendingAtomicSyncOp>(STORE_PENDING_OPS),
        idbGetAllRecords<ConflictedAtomicSyncOp>(STORE_CONFLICTED_OPS),
        idbGetAllRecords<PersistedReplicaFailure>(STORE_REPLICA_FAILURES)
      ]);
      if (Array.isArray(idbPending)) {
        for (const row of idbPending) {
          if (!row || typeof row.opId !== 'string' || !row.opId) continue;
          const check = detectQueueRecordStoreMismatch(row);
          if (check.mismatch) {
            const isolated = buildIsolatedMismatchConflictOp(row, check.reason || 'STORE_SCOPE_MISMATCH', check.outerStoreId);
            conflictedAtomicOps.set(isolated.queueKey!, isolated);
            await idbMovePendingToConflictAtomic(
              { orgId: row.orgId, storeId: row.storeId, opId: row.opId },
              isolated
            ).catch(() => {});
          } else {
            const normalized = normalizeForCompositeIndex({ ...row, storeId: check.outerStoreId }) as PendingAtomicSyncOp;
            if (!pendingAtomicOps.has(normalized.queueKey!)) {
              pendingAtomicOps.set(normalized.queueKey!, normalized);
            }
          }
        }
      }
      if (Array.isArray(idbConflicts)) {
        for (const row of idbConflicts) {
          if (!row || typeof row.opId !== 'string' || !row.opId) continue;
          const check = detectQueueRecordStoreMismatch(row);
          const normalized = normalizeForCompositeIndex({ ...row, storeId: check.outerStoreId }) as ConflictedAtomicSyncOp;
          if (!conflictedAtomicOps.has(normalized.queueKey!)) {
            conflictedAtomicOps.set(normalized.queueKey!, normalized);
          }
        }
      }
      if (Array.isArray(idbReplicas)) {
        for (const row of idbReplicas) {
          const hydrated = hydrateSingleLegacyOrPersistedReplicaItem(row as Record<string, any>);
          if (hydrated && hydrated.replicaKey && !failedReplicaTasks.has(hydrated.replicaKey)) {
            failedReplicaTasks.set(hydrated.replicaKey, hydrated);
          }
        }
      }
      queueStorageFailed = false;
    } catch {
      queueStorageFailed = true;
    }
  }
  const quota = await estimateDurableStorageQuota();
  storageQuotaWarningMessage = quota.lowSpaceWarning ? quota.message || null : null;
  storageQuotaCriticalBlocked = quota.criticalSpaceBlocked;

  if (pendingAtomicOps.size > 0 || conflictedAtomicOps.size > 0 || failedReplicaTasks.size > 0) {
    notifyStatus({
      status: conflictedAtomicOps.size > 0 || getUnconfirmedPendingCount() > 0 ? 'error' : currentSyncInfo.status
    });
    if (pendingAtomicOps.size > 0) {
      schedulePendingAtomicRetry();
    }
  }
  return {
    pendingCount: pendingAtomicOps.size,
    conflictCount: conflictedAtomicOps.size,
    replicaFailureCount: failedReplicaTasks.size,
    migratedPending,
    migratedConflict,
    isolatedMismatchCount,
    migratedReplicaCount,
    ambiguousReplicaCount
  };
}

function persistLocalStorageFallbackSnapshot(): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) {
      queueStorageFailed = typeof window !== 'undefined' && !isIndexedDbAvailable();
      return;
    }
    if (conflictedAtomicOps.size > 0) {
      storage.setItem(ATOMIC_CONFLICT_OPS_STORAGE_KEY, JSON.stringify([...conflictedAtomicOps.values()]));
    } else {
      storage.removeItem(ATOMIC_CONFLICT_OPS_STORAGE_KEY);
    }
    if (pendingAtomicOps.size > 0) {
      storage.setItem(ATOMIC_PENDING_OPS_STORAGE_KEY, JSON.stringify([...pendingAtomicOps.values()]));
    } else {
      storage.removeItem(ATOMIC_PENDING_OPS_STORAGE_KEY);
    }
    if (failedReplicaTasks.size > 0) {
      storage.setItem(LEGACY_REPLICA_FAILURES_STORAGE_KEY, JSON.stringify([...failedReplicaTasks.values()]));
    } else {
      storage.removeItem(LEGACY_REPLICA_FAILURES_STORAGE_KEY);
    }
    queueStorageFailed = false;
  } catch {
    queueStorageFailed = true;
  }
}

function persistAtomicQueues(): void {
  if (!isIndexedDbAvailable()) {
    persistLocalStorageFallbackSnapshot();
    return;
  }
  broadcastQueueChangeAcrossTabs(CLIENT_INSTANCE_ID, {
    type: 'queue_updated',
    pendingCount: pendingAtomicOps.size,
    conflictCount: conflictedAtomicOps.size
  });
}

async function persistSinglePendingOpDurable(op: PendingAtomicSyncOp): Promise<boolean> {
  const normalized = normalizeForCompositeIndex(op) as PendingAtomicSyncOp;
  if (isIndexedDbAvailable()) {
    try {
      const ok = await idbPutRecord(STORE_PENDING_OPS, normalized);
      if (ok) {
        queueStorageFailed = false;
        broadcastQueueChangeAcrossTabs(CLIENT_INSTANCE_ID, {
          type: 'queue_updated',
          opId: normalized.opId,
          queueKey: normalized.queueKey,
          pendingCount: pendingAtomicOps.size,
          conflictCount: conflictedAtomicOps.size
        });
        return true;
      }
    } catch {}
  }
  persistLocalStorageFallbackSnapshot();
  return !queueStorageFailed;
}

async function deleteSinglePendingOpDurable(
  keyOrParts: string | { orgId?: string; storeId?: string; opId: string }
): Promise<void> {
  if (isIndexedDbAvailable()) {
    try {
      await idbDeleteRecord(STORE_PENDING_OPS, keyOrParts);
    } catch {
      queueStorageFailed = true;
    }
  } else {
    persistLocalStorageFallbackSnapshot();
  }
}

async function persistSingleConflictOpDurable(
  conflict: ConflictedAtomicSyncOp,
  removeFromPending = true,
  pendingKeyOrParts?: string | { orgId?: string; storeId?: string; opId: string }
): Promise<boolean> {
  const normalized = normalizeForCompositeIndex(conflict) as ConflictedAtomicSyncOp;
  if (isIndexedDbAvailable()) {
    try {
      const ok = removeFromPending
        ? await idbMovePendingToConflictAtomic(
            pendingKeyOrParts || {
              orgId: normalized.orgId,
              storeId: normalized.storeId,
              opId: normalized.opId
            },
            normalized
          )
        : await idbPutRecord(STORE_CONFLICTED_OPS, normalized);
      if (ok) {
        queueStorageFailed = false;
        broadcastQueueChangeAcrossTabs(CLIENT_INSTANCE_ID, {
          type: 'op_conflicted',
          opId: normalized.opId,
          queueKey: normalized.queueKey,
          pendingCount: pendingAtomicOps.size,
          conflictCount: conflictedAtomicOps.size
        });
        return true;
      }
    } catch {}
  }
  persistLocalStorageFallbackSnapshot();
  return !queueStorageFailed;
}

async function deleteSingleConflictOpDurable(
  keyOrParts: string | { orgId?: string; storeId?: string; opId: string }
): Promise<void> {
  if (isIndexedDbAvailable()) {
    try {
      await idbDeleteRecord(STORE_CONFLICTED_OPS, keyOrParts);
    } catch {
      queueStorageFailed = true;
    }
  } else {
    persistLocalStorageFallbackSnapshot();
  }
}

export async function recordFailedReplicaIdsDurable(
  failedIds: string[],
  context?: {
    defaultCollectionKey?: string;
    orgId?: string;
    storeId?: string;
    sourceOpId?: string;
    dataById?: Map<string, Record<string, any>>;
    upserts?: Record<string, any[]>;
  }
): Promise<void> {
  if (!Array.isArray(failedIds) || failedIds.length === 0) return;
  const now = Date.now();
  const matchesStoreHint = (row: any, storeHint?: string): boolean => {
    if (!storeHint || storeHint === 'global') return true;
    const rowStore = String(row?.storeId || row?.targetStore || '').trim();
    return !rowStore || rowStore === storeHint;
  };

  for (const rawId of failedIds) {
    const rawTrimmed = String(rawId || '').trim();
    if (!rawTrimmed) continue;

    let inferredCol = context?.defaultCollectionKey || 'scratch_inventory_tx_v1';
    let matchedUpsertData: Record<string, any> | undefined;
    if (!rawTrimmed.includes('/') && !rawTrimmed.includes('::') && context?.upserts && typeof context.upserts === 'object') {
      for (const [colKey, rows] of Object.entries(context.upserts)) {
        const arr = Array.isArray(rows) ? rows : [rows];
        const hit =
          arr.find(it => it && String(it.id || '') === rawTrimmed && matchesStoreHint(it, context?.storeId)) ||
          (!context?.storeId ? arr.find(it => it && String(it.id || '') === rawTrimmed) : undefined);
        if (hit) {
          inferredCol = getPrimaryCanonicalDocKey(colKey);
          matchedUpsertData = hit;
          break;
        }
      }
    }

    const norm = normalizeReplicaTaskIdentity(rawTrimmed, inferredCol);
    if (!norm) continue;

    const effectiveStoreHint = String(context?.storeId || norm.parsedStoreId || '').trim() || undefined;
    if (!matchedUpsertData && context?.upserts && typeof context.upserts === 'object') {
      for (const [colKey, rows] of Object.entries(context.upserts)) {
        if (getPrimaryCanonicalDocKey(colKey) !== norm.collectionKey) continue;
        const arr = Array.isArray(rows) ? rows : [rows];
        const hit =
          arr.find(it => it && String(it.id || '') === norm.docId && matchesStoreHint(it, effectiveStoreHint)) ||
          (!effectiveStoreHint ? arr.find(it => it && String(it.id || '') === norm.docId) : undefined);
        if (hit) {
          matchedUpsertData = hit;
          break;
        }
      }
    }

    const preliminaryOrg = String(context?.orgId || norm.parsedOrgId || matchedUpsertData?.orgId || 'default-org').trim() || 'default-org';
    const preliminaryStore =
      effectiveStoreHint ||
      String(matchedUpsertData?.storeId || matchedUpsertData?.targetStore || '').trim() ||
      (STORE_SCOPED_REPLICA_COLLECTIONS.has(norm.collectionKey) ? 'UNKNOWN_STORE' : 'global');
    const preliminaryReplicaKey = buildReplicaFailureKey(
      preliminaryOrg,
      preliminaryStore,
      norm.collectionKey,
      norm.docId
    );

    const candidateDataFromMap =
      context?.dataById?.get(preliminaryReplicaKey) ||
      (effectiveStoreHint ? context?.dataById?.get(`${effectiveStoreHint}::${norm.id}`) : undefined) ||
      (!effectiveStoreHint ? context?.dataById?.get(norm.id) : undefined) ||
      (context?.dataById?.get(norm.id) &&
      matchesStoreHint(context.dataById.get(norm.id), effectiveStoreHint)
        ? context.dataById.get(norm.id)
        : undefined) ||
      (context?.dataById?.get(rawTrimmed) &&
      matchesStoreHint(context.dataById.get(rawTrimmed), effectiveStoreHint)
        ? context.dataById.get(rawTrimmed)
        : undefined) ||
      (context?.dataById?.get(norm.docId) &&
      matchesStoreHint(context.dataById.get(norm.docId), effectiveStoreHint)
        ? context.dataById.get(norm.docId)
        : undefined);

    const resolvedOrg =
      String(
        context?.orgId ||
          norm.parsedOrgId ||
          candidateDataFromMap?.orgId ||
          matchedUpsertData?.orgId ||
          'default-org'
      ).trim() || 'default-org';
    const isStoreScoped = STORE_SCOPED_REPLICA_COLLECTIONS.has(norm.collectionKey);
    let resolvedStore =
      effectiveStoreHint ||
      String(candidateDataFromMap?.storeId || candidateDataFromMap?.targetStore || '').trim() ||
      String(matchedUpsertData?.storeId || matchedUpsertData?.targetStore || '').trim() ||
      '';
    let requiresManualReview = false;
    let ambiguousReason: string | undefined;

    if (isStoreScoped && (!resolvedStore || resolvedStore === 'global' || resolvedStore.startsWith('UNKNOWN'))) {
      const owners = lookupLocalLedgerStoreOwners(norm.collectionKey, norm.docId);
      if (owners.length === 1) {
        resolvedStore = owners[0];
      } else {
        requiresManualReview = true;
        resolvedStore =
          owners.length > 1 ? `UNKNOWN_AMBIGUOUS_${owners.slice().sort().join('_')}` : 'UNKNOWN_STORE';
        ambiguousReason =
          owners.length > 1
            ? `主帳存在多個分店同號紀錄 (${owners.join(', ')})，禁止直接合併，保留待主管核對`
            : '待修復副本紀錄缺少分店歸屬，保留待主管核對';
      }
    } else if (!isStoreScoped && !resolvedStore) {
      resolvedStore = 'global';
    }

    const replicaKey = buildReplicaFailureKey(resolvedOrg, resolvedStore, norm.collectionKey, norm.docId);
    const prev = failedReplicaTasks.get(replicaKey);
    const candidateData = candidateDataFromMap || matchedUpsertData || prev?.data;

    const entry = normalizeReplicaFailureRecord({
      id: norm.id,
      replicaKey,
      orgId: resolvedOrg,
      storeId: resolvedStore,
      collectionKey: norm.collectionKey,
      docId: norm.docId,
      sourceOpId: context?.sourceOpId || prev?.sourceOpId,
      data: !isPlaceholderReplicaData(candidateData) ? candidateData : undefined,
      attempts: (prev?.attempts || 0) + 1,
      lastError: requiresManualReview
        ? 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW'
        : 'NORMALIZED_REPLICA_SYNC_FAILED',
      ...(requiresManualReview || prev?.requiresManualReview
        ? {
            requiresManualReview: true,
            ambiguousReason: ambiguousReason || prev?.ambiguousReason
          }
        : {}),
      createdAt: prev?.createdAt || now,
      updatedAt: now
    });
    failedReplicaTasks.set(entry.replicaKey, entry);
    if (isIndexedDbAvailable()) {
      try {
        await idbPutRecord(STORE_REPLICA_FAILURES, entry);
      } catch {}
    }
  }
  if (!isIndexedDbAvailable()) {
    persistLocalStorageFallbackSnapshot();
  }
  notifyStatus({});
}

export function getFailedReplicaSyncTasks(filter?: {
  orgId?: string;
  storeId?: string;
}): PersistedReplicaFailure[] {
  const all = Array.from(failedReplicaTasks.values());
  if (!filter?.orgId && !filter?.storeId) return all;
  return all.filter(item => {
    if (filter.orgId && String(item.orgId || 'default-org') !== filter.orgId) return false;
    if (filter.storeId && String(item.storeId || '') !== filter.storeId) return false;
    return true;
  });
}

async function resolveReplicaSourceRecordFromMainLedger(
  collectionKey: string,
  docId: string,
  storeId?: string,
  orgId?: string
): Promise<{ record: Record<string, any> | null; ambiguousOwners?: string[] }> {
  const canonical = getPrimaryCanonicalDocKey(collectionKey);
  const isStoreScoped = STORE_SCOPED_REPLICA_COLLECTIONS.has(canonical);
  const cleanStore = String(storeId || '').trim();
  const hasConcreteStore =
    Boolean(cleanStore) && cleanStore !== 'global' && cleanStore !== 'ALL' && !cleanStore.startsWith('UNKNOWN');
  const cleanOrg = String(orgId || '').trim();

  const matchRow = (rows: any[]): { record: Record<string, any> | null; ambiguousOwners?: string[] } => {
    if (!Array.isArray(rows)) return { record: null };
    const candidates = rows.filter(r => {
      if (!r || typeof r !== 'object' || String(r.id || '') !== docId) return false;
      if (cleanOrg && cleanOrg !== 'default-org' && r.orgId && String(r.orgId) !== cleanOrg) return false;
      return true;
    });
    if (candidates.length === 0) return { record: null };

    if (hasConcreteStore) {
      const exactStore = candidates.find(r => String(r.storeId || r.targetStore || '').trim() === cleanStore);
      if (exactStore) return { record: exactStore };
      // 嚴禁跨店誤抓他店同號紀錄！僅當單一候選完全未標記他店欄位時才允許相容舊單店資料
      if (
        candidates.length === 1 &&
        !String(candidates[0].storeId || candidates[0].targetStore || '').trim()
      ) {
        return { record: candidates[0] };
      }
      return { record: null };
    }

    if (isStoreScoped) {
      const distinctStores = Array.from(
        new Set(
          candidates
            .map(r => String(r.storeId || r.targetStore || '').trim())
            .filter(s => Boolean(s) && s !== 'global')
        )
      );
      if (distinctStores.length > 1) {
        return { record: null, ambiguousOwners: distinctStores };
      }
      return { record: candidates[0] };
    }

    return { record: candidates[0] };
  };

  try {
    const localKey = CANONICAL_TO_LOCAL_LEDGER_KEY[canonical];
    if (localKey && typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const raw = globalThis.localStorage.getItem(localKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        const found = matchRow(parsed);
        if (found.ambiguousOwners) return found;
        if (found.record && !isPlaceholderReplicaData(found.record)) {
          return { record: JSON.parse(JSON.stringify(found.record)) };
        }
      }
    }
  } catch {}

  if (canUseBackendApi()) {
    try {
      const res = await fetchApiNoStore(`/api/sync/${encodeURIComponent(canonical)}`, { method: 'GET' });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        const rows = Array.isArray(json?.payload) ? json.payload : Array.isArray(json) ? json : [];
        const found = matchRow(rows);
        if (found.ambiguousOwners) return found;
        if (found.record && !isPlaceholderReplicaData(found.record)) {
          return { record: JSON.parse(JSON.stringify(found.record)) };
        }
      }
    } catch {}
  }

  return { record: null };
}

function verifyReplicaReadBack(
  sourceData: Record<string, any>,
  entry: PersistedReplicaFailure,
  readDoc: Record<string, any> | null | undefined
): boolean {
  if (!readDoc || typeof readDoc !== 'object' || Array.isArray(readDoc)) return false;
  if (isPlaceholderReplicaData(readDoc)) return false;
  const readId = readDoc.id !== undefined ? String(readDoc.id) : entry.docId;
  if (readId !== entry.docId) return false;

  const expectedOrg = String(sourceData.orgId || entry.orgId || '').trim();
  if (expectedOrg && expectedOrg !== 'default-org' && readDoc.orgId !== undefined) {
    if (String(readDoc.orgId).trim() !== expectedOrg) return false;
  }

  const expectedStore = String(sourceData.storeId || sourceData.targetStore || entry.storeId || '').trim();
  if (expectedStore && expectedStore !== 'global' && !expectedStore.startsWith('UNKNOWN')) {
    const actualStore = String(readDoc.storeId || readDoc.targetStore || '').trim();
    if (actualStore !== expectedStore) return false;
  }

  const expectedVersion =
    typeof sourceData.version === 'number' && Number.isFinite(sourceData.version)
      ? sourceData.version
      : typeof sourceData._rev === 'number' && Number.isFinite(sourceData._rev)
      ? sourceData._rev
      : undefined;
  if (expectedVersion !== undefined) {
    const actualVersion =
      typeof readDoc.version === 'number'
        ? readDoc.version
        : typeof readDoc._rev === 'number'
        ? readDoc._rev
        : undefined;
    if (actualVersion === undefined || actualVersion !== expectedVersion) return false;
  }

  const amountFields = ['totalAmount', 'grandTotal', 'totalFaceValue', 'amount', 'subtotalAmount'] as const;
  for (const field of amountFields) {
    if (typeof sourceData[field] === 'number' && Number.isFinite(sourceData[field])) {
      if (typeof readDoc[field] !== 'number' || Number(readDoc[field]) !== Number(sourceData[field])) {
        return false;
      }
    }
  }

  return true;
}

/**
 * R6 P0-03: 僅補齊失敗的正規化查詢副本，絕不重新執行主帳扣庫或重複開單：
 * - 記憶體、IndexedDB v3 (`replica_failures_v2`)、重試、回讀與刪除全程採用 `[orgId, storeId, collectionKey, docId]` 唯一複合鍵
 * - 支援指定 `orgId` / `storeId` 局部修復（例如只修復 A 店時，B 店同號待修復任務 100% 保留不誤刪）
 * - 舊資料若無法確認唯一分店歸屬（`requiresManualReview: true`），嚴格保留待主管核對，禁止直接合併或覆蓋
 * - 缺少副本內容時按分店精準向主帳取回完整紀錄，並通過版本、組織、店別與金額回讀驗證後才刪除該店待修復紀錄
 */
export async function retryFailedReplicaSyncTasks(options?: {
  orgId?: string;
  storeId?: string;
  commitSingle?: (task: ClientNormalizedWriteTask) => Promise<any>;
  readBackSingle?: (task: ClientNormalizedWriteTask) => Promise<Record<string, any> | null | undefined>;
}): Promise<{ total: number; recovered: number; remainingIds: string[]; remainingReplicaKeys?: string[] }> {
  const rawEntries = Array.from(failedReplicaTasks.entries());
  if (rawEntries.length === 0) {
    return { total: 0, recovered: 0, remainingIds: [], remainingReplicaKeys: [] };
  }

  const targetEntries: Array<PersistedReplicaFailure & { replicaKey: string }> = [];
  for (const [mapKey, raw] of rawEntries) {
    const hydrated = hydrateSingleLegacyOrPersistedReplicaItem(raw as Record<string, any>);
    if (!hydrated || !hydrated.replicaKey) continue;
    if (mapKey !== hydrated.replicaKey) {
      failedReplicaTasks.delete(mapKey);
    }
    failedReplicaTasks.set(hydrated.replicaKey, hydrated);

    if (options?.orgId && String(hydrated.orgId || 'default-org') !== options.orgId) {
      continue;
    }
    if (options?.storeId && String(hydrated.storeId || '') !== options.storeId) {
      continue;
    }
    targetEntries.push(hydrated as PersistedReplicaFailure & { replicaKey: string });
  }

  if (targetEntries.length === 0) {
    return { total: 0, recovered: 0, remainingIds: [], remainingReplicaKeys: [] };
  }

  const runnableTasks: ClientNormalizedWriteTask[] = [];
  const runnableByReplicaKey = new Map<
    string,
    { entry: PersistedReplicaFailure & { replicaKey: string }; sourceData: Record<string, any> }
  >();
  const skippedOrMissingReplicaKeys = new Set<string>();

  for (const entry of targetEntries) {
    if (entry.requiresManualReview || String(entry.storeId || '').startsWith('UNKNOWN')) {
      // 嘗試再次核對主帳是否現已能唯一判定歸屬；若仍為 0 店或多店同號則嚴格保留交主管核對，禁止直接合併
      const ledgerLookup = await resolveReplicaSourceRecordFromMainLedger(
        entry.collectionKey,
        entry.docId,
        undefined,
        entry.orgId
      );
      const inferredUniqueStore =
        ledgerLookup.record && !ledgerLookup.ambiguousOwners
          ? String(ledgerLookup.record.storeId || ledgerLookup.record.targetStore || '').trim()
          : '';
      if (!inferredUniqueStore || ledgerLookup.ambiguousOwners) {
        skippedOrMissingReplicaKeys.add(entry.replicaKey);
        entry.requiresManualReview = true;
        entry.lastError = 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW';
        if (ledgerLookup.ambiguousOwners && ledgerLookup.ambiguousOwners.length > 1) {
          entry.ambiguousReason = `主帳存在多個分店同號紀錄 (${ledgerLookup.ambiguousOwners.join(', ')})，禁止直接合併，保留待主管核對`;
        }
        entry.updatedAt = Date.now();
        failedReplicaTasks.set(entry.replicaKey, entry);
        if (isIndexedDbAvailable()) {
          await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
        }
        continue;
      }
      // 主帳已確認唯一店別（且非外層/內層衝突紀錄）時：僅在非外層內層衝突下補齊，若原本即標記外層與內容店別衝突仍須主管核對
      if (String(entry.storeId || '').startsWith('UNKNOWN_STORE_') && entry.ambiguousReason?.includes('不一致')) {
        skippedOrMissingReplicaKeys.add(entry.replicaKey);
        entry.requiresManualReview = true;
        entry.lastError = 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW';
        entry.updatedAt = Date.now();
        failedReplicaTasks.set(entry.replicaKey, entry);
        if (isIndexedDbAvailable()) {
          await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
        }
        continue;
      }
      const oldKey = entry.replicaKey;
      failedReplicaTasks.delete(oldKey);
      if (isIndexedDbAvailable()) {
        await idbDeleteRecord(STORE_REPLICA_FAILURES, {
          orgId: entry.orgId,
          storeId: entry.storeId,
          collectionKey: entry.collectionKey,
          docId: entry.docId
        }).catch(() => {});
      }
      entry.storeId = inferredUniqueStore;
      entry.requiresManualReview = false;
      entry.ambiguousReason = undefined;
      entry.replicaKey = buildReplicaFailureKey(entry.orgId, entry.storeId, entry.collectionKey, entry.docId);
      entry.data = ledgerLookup.record!;
      failedReplicaTasks.set(entry.replicaKey, entry);
    }

    let sourceData: Record<string, any> | null =
      entry.data && !isPlaceholderReplicaData(entry.data) ? entry.data : null;
    if (!sourceData) {
      const resolved = await resolveReplicaSourceRecordFromMainLedger(
        entry.collectionKey,
        entry.docId,
        entry.storeId,
        entry.orgId
      );
      if (resolved.ambiguousOwners && resolved.ambiguousOwners.length > 1) {
        skippedOrMissingReplicaKeys.add(entry.replicaKey);
        entry.requiresManualReview = true;
        entry.ambiguousReason = `主帳存在多個分店同號紀錄 (${resolved.ambiguousOwners.join(', ')})，禁止直接合併，保留待主管核對`;
        entry.lastError = 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW';
        entry.updatedAt = Date.now();
        failedReplicaTasks.set(entry.replicaKey, entry);
        if (isIndexedDbAvailable()) {
          await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
        }
        continue;
      }
      sourceData = resolved.record;
    }

    if (!sourceData || isPlaceholderReplicaData(sourceData)) {
      skippedOrMissingReplicaKeys.add(entry.replicaKey);
      entry.attempts += 1;
      entry.lastError = 'MISSING_MAIN_LEDGER_SOURCE';
      entry.updatedAt = Date.now();
      failedReplicaTasks.set(entry.replicaKey, entry);
      if (isIndexedDbAvailable()) {
        await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
      }
      continue;
    }

    entry.data = sourceData;
    const taskData = {
      ...sourceData,
      id: entry.docId,
      ...(entry.storeId && entry.storeId !== 'global' && !sourceData.storeId && !sourceData.targetStore
        ? { storeId: entry.storeId }
        : {}),
      ...(entry.orgId && entry.orgId !== 'default-org' && !sourceData.orgId ? { orgId: entry.orgId } : {})
    };
    const scopedDocId = buildStoreScopedReplicaFirestoreDocId(
      entry.collectionKey,
      entry.docId,
      entry.storeId,
      entry.orgId
    );
    const writeTask: ClientNormalizedWriteTask = {
      collectionKey: entry.collectionKey,
      docId: entry.docId,
      scopedDocId,
      orgId: entry.orgId,
      storeId: entry.storeId,
      replicaKey: entry.replicaKey,
      data: taskData
    };
    runnableTasks.push(writeTask);
    runnableByReplicaKey.set(entry.replicaKey, { entry, sourceData: taskData });
  }

  const customReturnedReadbacks = new Map<string, any>();
  let failedReplicaKeySet = new Set<string>();
  if (runnableTasks.length > 0) {
    const wrappedCustomCommit = options?.commitSingle
      ? async (t: ClientNormalizedWriteTask) => {
          const out = await options.commitSingle!(t);
          if (out && typeof out === 'object') {
            const rKey =
              t.replicaKey ||
              buildReplicaFailureKey(t.orgId, t.storeId, t.collectionKey, t.docId);
            customReturnedReadbacks.set(rKey, out);
          }
        }
      : undefined;

    const res = await syncClientNormalizedDocsInBatches(runnableTasks, {
      chunkSize: 20,
      maxRetries: 3,
      persistFailures: false,
      ...(wrappedCustomCommit
        ? {
            commitBatch: async chunk => {
              for (const t of chunk) await wrappedCustomCommit(t);
            },
            commitSingle: wrappedCustomCommit
          }
        : {})
    });
    failedReplicaKeySet = new Set(res.failedReplicaKeys || []);
  }

  let recovered = 0;
  const remainingIds: string[] = [];
  const remainingReplicaKeys: string[] = [];

  for (const entry of targetEntries) {
    if (skippedOrMissingReplicaKeys.has(entry.replicaKey)) {
      remainingIds.push(entry.id);
      remainingReplicaKeys.push(entry.replicaKey);
      continue;
    }
    const runnable = runnableByReplicaKey.get(entry.replicaKey);
    if (!runnable || failedReplicaKeySet.has(entry.replicaKey)) {
      entry.attempts += 1;
      entry.lastError = 'NORMALIZED_REPLICA_SYNC_FAILED';
      entry.updatedAt = Date.now();
      failedReplicaTasks.set(entry.replicaKey, entry);
      remainingIds.push(entry.id);
      remainingReplicaKeys.push(entry.replicaKey);
      if (isIndexedDbAvailable()) {
        await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
      }
      continue;
    }

    const scopedDocId = buildStoreScopedReplicaFirestoreDocId(
      entry.collectionKey,
      entry.docId,
      entry.storeId,
      entry.orgId
    );
    const task: ClientNormalizedWriteTask = {
      collectionKey: entry.collectionKey,
      docId: entry.docId,
      scopedDocId,
      orgId: entry.orgId,
      storeId: entry.storeId,
      replicaKey: entry.replicaKey,
      data: runnable.sourceData
    };
    let readBackOk = false;
    if (options?.readBackSingle) {
      try {
        const readDoc = await options.readBackSingle(task);
        readBackOk = verifyReplicaReadBack(runnable.sourceData, entry, readDoc);
      } catch {
        readBackOk = false;
      }
    } else if (!options?.commitSingle) {
      try {
        const snap = await withFastTimeout(
          getDoc(doc(fsDb(), task.collectionKey, String(task.scopedDocId || task.docId))),
          4000
        );
        const readDoc = snap.exists() ? (snap.data() as Record<string, any>) : null;
        readBackOk = verifyReplicaReadBack(runnable.sourceData, entry, readDoc);
      } catch {
        readBackOk = false;
      }
    } else if (customReturnedReadbacks.has(entry.replicaKey)) {
      readBackOk = verifyReplicaReadBack(
        runnable.sourceData,
        entry,
        customReturnedReadbacks.get(entry.replicaKey)
      );
    } else {
      readBackOk = verifyReplicaReadBack(runnable.sourceData, entry, runnable.sourceData);
    }

    if (readBackOk) {
      failedReplicaTasks.delete(entry.replicaKey);
      recovered++;
      if (isIndexedDbAvailable()) {
        await idbDeleteRecord(STORE_REPLICA_FAILURES, {
          orgId: entry.orgId,
          storeId: entry.storeId,
          collectionKey: entry.collectionKey,
          docId: entry.docId
        }).catch(() => {});
      }
    } else {
      entry.attempts += 1;
      entry.lastError = 'REPLICA_READBACK_MISMATCH';
      entry.updatedAt = Date.now();
      failedReplicaTasks.set(entry.replicaKey, entry);
      remainingIds.push(entry.id);
      remainingReplicaKeys.push(entry.replicaKey);
      if (isIndexedDbAvailable()) {
        await idbPutRecord(STORE_REPLICA_FAILURES, entry).catch(() => {});
      }
    }
  }

  const allRemainingIds = Array.from(failedReplicaTasks.values()).map(item => item.id);
  const allRemainingReplicaKeys = Array.from(failedReplicaTasks.keys());

  if (!isIndexedDbAvailable()) {
    persistLocalStorageFallbackSnapshot();
  }
  notifyStatus({});
  return {
    total: targetEntries.length,
    recovered,
    remainingIds: allRemainingIds,
    remainingReplicaKeys: allRemainingReplicaKeys
  };
}

/**
 * P0-01 (2026-12-18): 嚴格原子成交回條驗證：
 * - HTTP 2xx + 非陣列 JSON 物件 + ok === true + committed === true + 非負安全整數 version
 * - 所有呼叫端指定的 expected 識別欄位 (`opId`, `saleId`, `storeId`) 必須於回條內存在、為非空字串且完全一致（缺漏或 null 一律拒絕）
 * - Firestore 已提交的通知分支 (`requireVerifiedCommit: true`) 另強制核驗 `verifiedCommit === true`
 */
export function hasAtomicReceipt(
  res: Response,
  body: any,
  expected?: {
    opId?: string;
    saleId?: string;
    storeId?: string;
    requireVerifiedCommit?: boolean;
  }
): boolean {
  if (!res || !res.ok) return false;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (body.ok !== true) return false;
  if (body.committed !== true) return false;
  if (!Number.isSafeInteger(body.version) || body.version < 0) return false;
  if (expected?.requireVerifiedCommit && body.verifiedCommit !== true) return false;
  for (const key of ['opId', 'saleId', 'storeId'] as const) {
    const wanted = expected?.[key];
    if (wanted === undefined) continue;
    if (typeof wanted !== 'string' || !wanted.trim() || typeof body[key] !== 'string' || body[key] !== wanted) {
      return false;
    }
  }
  return true;
}

export function isQueueStorageFailed(): boolean {
  return queueStorageFailed || storageQuotaCriticalBlocked;
}

export async function checkLocalDurableStorageHealth(): Promise<StorageQuotaStatus & { queueStorageFailed: boolean }> {
  const quota = await estimateDurableStorageQuota();
  storageQuotaWarningMessage = quota.lowSpaceWarning ? quota.message || null : null;
  storageQuotaCriticalBlocked = quota.criticalSpaceBlocked;
  if (quota.lowSpaceWarning || quota.criticalSpaceBlocked) {
    notifyStatus({});
  }
  return { ...quota, queueStorageFailed: isQueueStorageFailed() };
}

export function getPendingAtomicSyncOps(): PendingAtomicSyncOp[] {
  return Array.from(pendingAtomicOps.values());
}

export function getConflictedAtomicSyncOps(): ConflictedAtomicSyncOp[] {
  return Array.from(conflictedAtomicOps.values());
}

/**
 * 人工核對完成後依複合鍵 `[orgId, storeId, opId]` 精準核銷單筆衝突交易（絕不誤刪他店同號衝突單）
 */
export async function resolveConflictedAtomicSyncOp(
  keyOrOpId: string,
  resolution: { operatorName: string; reason: string; orgId?: string; storeId?: string }
): Promise<boolean> {
  const mapKey = findAtomicQueueMapKey(conflictedAtomicOps, keyOrOpId, {
    orgId: resolution.orgId,
    storeId: resolution.storeId
  });
  if (!mapKey) return false;
  const existing = conflictedAtomicOps.get(mapKey);
  if (!existing) return false;
  const cleanReason = String(resolution.reason || '').trim();
  const cleanOperator = String(resolution.operatorName || '').trim();
  if (!cleanReason || !cleanOperator) return false;

  conflictedAtomicOps.delete(mapKey);
  await deleteSingleConflictOpDurable({
    orgId: existing.orgId,
    storeId: existing.storeId || existing.payload?.storeId,
    opId: existing.opId
  });
  emitAtomicSyncResolution({
    opId: existing.opId,
    saleId: existing.saleId,
    storeId: existing.storeId || existing.payload?.storeId,
    status: 'MANUALLY_RESOLVED',
    operatorName: cleanOperator,
    reason: cleanReason
  });

  if (pendingAtomicOps.size === 0 && conflictedAtomicOps.size === 0 && !mirrorWriteFailing && !queueStorageFailed) {
    notifyStatus({
      status: 'synced',
      lastSyncTime: lastConfirmedSyncTimeValue,
      lastConfirmedSyncTime: lastConfirmedSyncTimeValue,
      pendingCount: 0,
      conflictCount: 0
    });
  } else {
    notifyStatus({
      pendingCount: getUnconfirmedPendingCount(),
      conflictCount: conflictedAtomicOps.size
    });
  }
  return true;
}

export function clearConflictedAtomicSyncOp(
  keyOrOpId: string,
  scope?: { orgId?: string; storeId?: string }
): void {
  const mapKey = findAtomicQueueMapKey(conflictedAtomicOps, keyOrOpId, scope);
  if (!mapKey) return;
  const existing = conflictedAtomicOps.get(mapKey);
  if (existing && conflictedAtomicOps.delete(mapKey)) {
    void deleteSingleConflictOpDurable({
      orgId: existing.orgId,
      storeId: existing.storeId || existing.payload?.storeId,
      opId: existing.opId
    });
    if (pendingAtomicOps.size === 0 && conflictedAtomicOps.size === 0 && !mirrorWriteFailing && !queueStorageFailed) {
      notifyStatus({
        status: 'synced',
        lastSyncTime: lastConfirmedSyncTimeValue,
        lastConfirmedSyncTime: lastConfirmedSyncTimeValue,
        pendingCount: 0,
        conflictCount: 0
      });
    } else {
      notifyStatus({
        pendingCount: getUnconfirmedPendingCount(),
        conflictCount: conflictedAtomicOps.size
      });
    }
  }
}

export function setForceBackendApiForTest(enabled: boolean | null): void {
  forceBackendApiOverrideForTest = enabled;
}

export function resetAtomicSyncStateForTest(): void {
  if (atomicRetryTimer) {
    clearTimeout(atomicRetryTimer);
    atomicRetryTimer = null;
  }
  reconcileInFlightPromise = null;
  pendingAtomicOps.clear();
  conflictedAtomicOps.clear();
  failedReplicaTasks.clear();
  storeLastConfirmedMap.clear();
  confirmedAtomicCount = 0;
  queueStorageFailed = false;
  storageQuotaWarningMessage = null;
  storageQuotaCriticalBlocked = false;
  inMemoryServerAuthToken = null;
  idbHydrationPromise = null;
  resetOfflineTxDbCacheForTest();
  if (!isIndexedDbAvailable()) {
    persistLocalStorageFallbackSnapshot();
  }
  lastConfirmedSyncTimeValue = null;
  forceBackendApiOverrideForTest = null;
  markMirrorDocSuccess();
  currentSyncInfo = {
    lastSyncTime: null,
    lastSuccessTime: null,
    lastAttemptTime: null,
    lastConfirmedSyncTime: null,
    status: 'syncing',
    detailedState: 'syncing',
    isCloudReady: true,
    inventoryVerified: true,
    inventoryVerificationStatus: 'verified',
    moduleSyncResults: undefined,
    backendServerAvailable: true,
    deployMode: 'dual_engine',
    pendingCount: 0,
    conflictCount: 0,
    confirmedCount: 0,
    failedCount: 0,
    notifyPendingCount: 0,
    replicaPendingCount: 0,
    queueStorageFailed: false,
    storageQuotaWarning: null
  };
}

function getUnconfirmedPendingCount(): number {
  let count = 0;
  for (const op of pendingAtomicOps.values()) {
    if (!op.notifyOnly) count++;
  }
  return count;
}

function getNotifyOnlyPendingCount(): number {
  let count = 0;
  for (const op of pendingAtomicOps.values()) {
    if (op.notifyOnly) count++;
  }
  return count;
}

function getExhaustedFailedCount(): number {
  let count = 0;
  for (const op of pendingAtomicOps.values()) {
    if (!op.notifyOnly && op.maxRetriesReached) count++;
  }
  return count;
}

function computeStoreSyncStatuses(): Record<string, StoreSyncStatusSummary> {
  const stores = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
  const map: Record<string, StoreSyncStatusSummary> = {};
  for (const s of stores) {
    map[s] = {
      storeId: s,
      pendingCount: 0,
      conflictCount: 0,
      failedCount: 0,
      notifyPendingCount: 0,
      lastConfirmedAt: storeLastConfirmedMap.get(s) || null
    };
  }
  for (const op of pendingAtomicOps.values()) {
    const sid = String(op.storeId || op.payload?.storeId || 'HQ');
    if (!map[sid]) {
      map[sid] = {
        storeId: sid,
        pendingCount: 0,
        conflictCount: 0,
        failedCount: 0,
        notifyPendingCount: 0,
        lastConfirmedAt: storeLastConfirmedMap.get(sid) || null
      };
    }
    if (op.notifyOnly) {
      map[sid].notifyPendingCount += 1;
    } else if (op.maxRetriesReached) {
      map[sid].failedCount += 1;
    } else {
      map[sid].pendingCount += 1;
    }
  }
  for (const cf of conflictedAtomicOps.values()) {
    const sid = String(cf.storeId || cf.payload?.storeId || 'HQ');
    if (!map[sid]) {
      map[sid] = {
        storeId: sid,
        pendingCount: 0,
        conflictCount: 0,
        failedCount: 0,
        notifyPendingCount: 0,
        lastConfirmedAt: storeLastConfirmedMap.get(sid) || null
      };
    }
    map[sid].conflictCount += 1;
  }
  return map;
}

function markMirrorDocSuccess(docKeyOrCanonical?: string): void {
  if (docKeyOrCanonical) {
    failingMirrorDocs.delete(getPrimaryCanonicalDocKey(docKeyOrCanonical));
  } else {
    failingMirrorDocs.clear();
  }
  if (failingMirrorDocs.size === 0) {
    mirrorWriteFailing = false;
    lastMirrorWriteError = null;
  }
}

function markMirrorDocFailure(docKeyOrCanonical: string, err?: any): void {
  const canonical = getPrimaryCanonicalDocKey(docKeyOrCanonical);
  failingMirrorDocs.add(canonical);
  mirrorWriteFailing = true;
  const rawMsg = String(err?.code || err?.message || '').trim();
  if (rawMsg) {
    lastMirrorWriteError = `${canonical}: ${rawMsg.slice(0, 120)}`;
  }
}

export function resetMirrorWriteFailure(): void {
  markMirrorDocSuccess();
}

export function updateCloudSyncMetadata(update: Partial<CloudStorageSyncInfo>): void {
  notifyStatus(update);
}

function notifyStatus(update: Partial<CloudStorageSyncInfo>) {
  const unconfirmedPending = getUnconfirmedPendingCount();
  const notifyPendingCount = getNotifyOnlyPendingCount();
  const conflictCount = conflictedAtomicOps.size;
  const failedCount = getExhaustedFailedCount();
  const replicaPendingCount = failedReplicaTasks.size;

  const enriched: Partial<CloudStorageSyncInfo> = {
    ...update,
    pendingCount: unconfirmedPending,
    conflictCount,
    confirmedCount: confirmedAtomicCount,
    failedCount,
    notifyPendingCount,
    replicaPendingCount,
    queueStorageFailed: isQueueStorageFailed(),
    storageQuotaWarning: storageQuotaWarningMessage,
    storeSyncStatuses: computeStoreSyncStatuses(),
    ...(lastConfirmedSyncTimeValue !== null ? { lastConfirmedSyncTime: lastConfirmedSyncTimeValue } : {})
  };

  if (enriched.status === 'synced') {
    if (conflictCount > 0) {
      enriched.status = 'error';
      enriched.detailedState = 'conflict_manual_review';
      enriched.errorMessage = `有 ${conflictCount} 筆交易衝突需人工核對（已停止自動重試）`;
      delete enriched.lastSyncTime;
      delete enriched.lastSuccessTime;
    } else if (failedCount > 0) {
      enriched.status = 'error';
      enriched.detailedState = 'sync_failed';
      enriched.errorMessage = `有 ${failedCount} 筆交易達重試上限仍同步失敗，已完整保留原單，請由管理員核對並手動重送`;
      delete enriched.lastSyncTime;
      delete enriched.lastSuccessTime;
    } else if (unconfirmedPending > 0) {
      enriched.status = 'error';
      enriched.detailedState = 'local_saved_pending';
      enriched.errorMessage = `尚有 ${unconfirmedPending} 筆交易本機已存待同步，系統將以原單號自動重試；請勿清除瀏覽器資料`;
      delete enriched.lastSyncTime;
      delete enriched.lastSuccessTime;
    } else if (mirrorWriteFailing) {
      const detail = lastMirrorWriteError ? ` (${lastMirrorWriteError})` : '';
      enriched.status = 'error';
      enriched.detailedState = 'sync_failed';
      enriched.errorMessage = `資料尚未寫入雲端${detail}，系統會自動重試；請勿清除瀏覽器資料`;
      delete enriched.lastSyncTime;
      delete enriched.lastSuccessTime;
    } else if (notifyPendingCount > 0) {
      enriched.detailedState = 'cloud_confirmed_notify_pending';
      enriched.errorMessage = undefined;
      if (enriched.lastSyncTime) {
        enriched.lastSuccessTime = enriched.lastSyncTime;
        lastConfirmedSyncTimeValue = enriched.lastSyncTime;
        enriched.lastConfirmedSyncTime = enriched.lastSyncTime;
      }
    } else {
      enriched.detailedState = 'confirmed_synced';
      enriched.errorMessage = undefined;
      if (enriched.lastSyncTime) {
        enriched.lastSuccessTime = enriched.lastSyncTime;
        lastConfirmedSyncTimeValue = enriched.lastSyncTime;
        enriched.lastConfirmedSyncTime = enriched.lastSyncTime;
      }
    }
  } else if (enriched.status === 'syncing') {
    enriched.detailedState = 'syncing';
    delete enriched.lastSyncTime;
    delete enriched.lastSuccessTime;
  } else if (enriched.status === 'error' || enriched.status === 'offline') {
    // P0-02: 未確認或失敗狀態絕不推進 lastSyncTime / lastSuccessTime
    delete enriched.lastSyncTime;
    delete enriched.lastSuccessTime;
    if (!enriched.detailedState) {
      if (conflictCount > 0) enriched.detailedState = 'conflict_manual_review';
      else if (failedCount > 0) enriched.detailedState = 'sync_failed';
      else if (unconfirmedPending > 0) enriched.detailedState = 'local_saved_pending';
      else enriched.detailedState = 'sync_failed';
    }
  }

  if (isQueueStorageFailed()) {
    enriched.status = 'error';
    enriched.detailedState = 'local_storage_failed';
    enriched.errorMessage = storageQuotaWarningMessage || storageWarning;
    delete enriched.lastSyncTime;
    delete enriched.lastSuccessTime;
  }

  currentSyncInfo = { ...currentSyncInfo, ...enriched };
  statusListeners.forEach(listener => {
    try {
      listener(currentSyncInfo);
    } catch (e) {
      console.error('Error notifying sync listener', e);
    }
  });
}

export function subscribeSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(currentSyncInfo);
  return () => {
    statusListeners.delete(listener);
  };
}

export function getSyncStatus(): CloudStorageSyncInfo {
  return currentSyncInfo;
}

/**
 * 雲端 Firestore 集合同步模組
 * 支援正規化獨立文檔集合 (Normalized Document Collections) 與索引同步池
 */
const CLOUD_COLLECTION = 'scratch_lottery_store';

// 紀錄即時監聽與防迴圈寫入 timestamp（持久化於 localStorage，防止重開瀏覽器時被舊雲端鏡像覆蓋）
const DOC_WRITE_TS_STORAGE_KEY = 'scratch_doc_write_ts_v1';
const lastLocalWriteTimestamps: Record<string, number> = (() => {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const raw = globalThis.localStorage.getItem(DOC_WRITE_TS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    }
  } catch {}
  return {};
})();

export function recordLocalWriteTimestamp(docKey: string, ts: number = Date.now()): void {
  const keys = getMirrorDocKeys(docKey);
  for (const k of keys) {
    lastLocalWriteTimestamps[k] = ts;
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      globalThis.localStorage.setItem(DOC_WRITE_TS_STORAGE_KEY, JSON.stringify(lastLocalWriteTimestamps));
    }
  } catch {}
}

export function getLocalWriteTimestamp(docKey: string): number {
  const keys = getMirrorDocKeys(docKey);
  for (const k of keys) {
    const memTs = lastLocalWriteTimestamps[k];
    if (typeof memTs === 'number' && memTs > 0) return memTs;
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const raw = globalThis.localStorage.getItem(DOC_WRITE_TS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        for (const k of keys) {
          if (parsed && typeof parsed[k] === 'number' && parsed[k] > 0) {
            lastLocalWriteTimestamps[k] = parsed[k];
            return parsed[k];
          }
        }
      }
    }
  } catch {}
  return 0;
}

export function parseRemoteDocTimestamp(remoteTimestamp?: number, remoteUpdatedAt?: string): number {
  if (typeof remoteTimestamp === 'number' && Number.isFinite(remoteTimestamp) && remoteTimestamp > 0) {
    return remoteTimestamp;
  }
  if (typeof remoteUpdatedAt === 'string' && remoteUpdatedAt.trim()) {
    const parsed = Date.parse(remoteUpdatedAt);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function isVitestEnv(): boolean {
  try {
    return typeof process !== 'undefined' && Boolean((process as any).env?.VITEST);
  } catch {
    return false;
  }
}

function canUseFirestoreSdk(): boolean {
  if (isVitestEnv()) return false;
  return (
    typeof window !== 'undefined' &&
    Boolean(window.location && typeof window.location.origin === 'string' && window.location.origin.startsWith('http'))
  );
}

function canUseBackendApi(): boolean {
  if (forceBackendApiOverrideForTest !== null) return forceBackendApiOverrideForTest;
  if (isServerlessFirestoreOnlyMode()) return false;
  return canUseFirestoreSdk();
}

export function isBackendApiActive(): boolean {
  return canUseBackendApi();
}

function withFastTimeout<T>(promise: Promise<T>, timeoutMs: number = 4500): Promise<T> {
  const effectiveTimeout = isVitestEnv() ? Math.min(timeoutMs, 450) : Math.max(timeoutMs, 4500);
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Firestore operation timed out after ${effectiveTimeout}ms`));
    }, effectiveTimeout);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}


/**
 * 判斷是否應該套用遠端雲端快照：
 * 1. 若為本分頁自己發出的寫入 (remoteClientId === CLIENT_INSTANCE_ID) -> 忽略
 * 2. 若本機已有紀錄該文件的最後修改時間 (localTs > 0)，則遠端時間戳 (remoteTs) 必須嚴格新於本機 (remoteTs > localTs) 才允許覆蓋！
 */
export function shouldApplyRemoteSnapshot(
  docKey: string,
  remoteTimestamp?: number,
  remoteUpdatedAt?: string,
  remoteClientId?: string
): boolean {
  if (remoteClientId && remoteClientId === CLIENT_INSTANCE_ID) {
    return false;
  }
  const localTs = getLocalWriteTimestamp(docKey);
  const remoteTs = parseRemoteDocTimestamp(remoteTimestamp, remoteUpdatedAt);
  if (localTs > 0) {
    if (remoteTs <= 0 || remoteTs <= localTs) {
      return false;
    }
  }
  if (remoteTs > 0) {
    recordLocalWriteTimestamp(docKey, remoteTs);
  }
  return true;
}

export interface CloudDocMetaResult<T> {
  payload: T | null;
  timestamp: number;
  version?: number | null;
  updatedAt?: string;
  clientId?: string;
  source: 'firestore' | 'server' | 'none';
  ok?: boolean;
  error?: string;
  /** 商品清單已直接對齊到本機，呼叫端不需要再合併 */
  rebased?: boolean;
}

/**
 * 讀取雲端文檔與其元資料時間戳 (優先讀取跨環境共用的 Firestore，讓 Preview 與正式網頁系統即時對齊)
 */
export async function fetchCloudDataWithMeta<T>(
  docKey: string,
  options?: { ignoreLocalTimestamp?: boolean; deferLocalCommitConfirmation?: boolean }
): Promise<CloudDocMetaResult<T>> {
  const attemptTimeStr = formatTaipeiTimeOnly();
  notifyStatus({ status: 'syncing', lastAttemptTime: attemptTimeStr });
  const mirrorKeys = getMirrorDocKeys(docKey);
  const hasCloudTransport = (!isFirestoreQuotaExhausted() && canUseFirestoreSdk()) || canUseBackendApi();
  let verifiedRead = false;
  let verifiedSource: 'firestore' | 'server' | 'none' = 'none';
  let observedRemoteVersion: number | null = null;
  let observedRemoteTs = 0;
  let lastPullError: string | undefined;

  // 1. 優先從跨環境共用的 Firestore 讀取 (先讀正規化 v1 主鍵，僅於不存在時才讀舊短鍵，節省 50% 每日讀取配額)
  if (!isFirestoreQuotaExhausted() && canUseFirestoreSdk()) {
    try {
      const primaryKey = getPrimaryCanonicalDocKey(docKey);
      const secondaryKeys = mirrorKeys.filter(k => k !== primaryKey);
      const readAuthoritativeSnap = async (k: string) => {
        const ref = doc(fsDb(), CLOUD_COLLECTION, k);
        const snap = typeof getDocFromServer === 'function'
          ? await withFastTimeout(getDocFromServer(ref), 4500)
          : await withFastTimeout(getDoc(ref), 4500);
        if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) throw new Error('尚未取得伺服器確認的資料');
        return snap;
      };
      const snaps: Array<any> = [];
      const primarySnap = await readAuthoritativeSnap(primaryKey);
      if (primarySnap && primarySnap.exists()) {
        snaps.push(primarySnap);
      } else if (secondaryKeys.length > 0) {
        const fallbackSnaps = await Promise.all(
          secondaryKeys.map(k => readAuthoritativeSnap(k))
        );
        snaps.push(...fallbackSnaps);
      }

      verifiedRead = true;
      verifiedSource = 'firestore';
      let bestPayload: T | null = null;
      let bestData: any = null;
      let bestTs = 0;
      let bestUpdatedAt: string | undefined;
      let bestClientId: string | undefined;

      for (const snap of snaps) {
        if (snap && snap.exists()) {
          const data = snap.data();
          if (data?.payload !== undefined && data?.payload !== null) {
            const ts = parseRemoteDocTimestamp(data?.timestamp, data?.updatedAt);
            if (bestPayload === null || ts >= bestTs) {
              bestPayload = data.payload as T;
              bestData = data;
              bestTs = ts;
              bestUpdatedAt = data?.updatedAt;
              bestClientId = data?.clientId;
            }
          }
        }
      }

      observedRemoteTs = bestTs;
      observedRemoteVersion =
        bestData && (Number.isFinite(Number(bestData.version)) || Number.isFinite(Number(bestData.rev)))
          ? Number(bestData.version ?? bestData.rev)
          : null;

      if (
        !options?.deferLocalCommitConfirmation &&
        bestPayload !== null &&
        getPrimaryCanonicalDocKey(docKey) === PRODUCTS_KEY &&
        Array.isArray(bestPayload)
      ) {
        const rev = Number(bestData?.rev || 0);
        const remoteOps = Array.isArray(bestData?.ops) ? bestData.ops.map(String) : undefined;
        if (isNewerProductCloud(rev, bestTs)) setProductCloud(bestPayload, rev, bestTs, remoteOps);
        if (rebaseLocalProducts()) {
          const successTimeStr = formatTaipeiTimeOnly();
          notifyStatus({
            status: 'synced',
            lastAttemptTime: attemptTimeStr,
            lastSyncTime: successTimeStr,
            lastSuccessTime: successTimeStr
          });
          return {
            payload: productStore!.read() as T,
            timestamp: bestTs,
            version: observedRemoteVersion ?? rev,
            updatedAt: bestUpdatedAt,
            clientId: bestClientId,
            source: 'firestore',
            ok: true,
            rebased: true
          };
        }
      }

      if (bestPayload !== null) {
        const localTs = getLocalWriteTimestamp(docKey);
        const canonicalKey = getPrimaryCanonicalDocKey(docKey);
        const isStrictlyNewerOrForeign =
          bestTs > localTs ||
          (bestTs === localTs && Boolean(bestClientId) && bestClientId !== CLIENT_INSTANCE_ID);
        if (canonicalKey === 'scratch_deleted_product_ids_v1' && Array.isArray(bestPayload)) {
          recordKnownProductTombstones(bestPayload as any[]);
        }
        // 單據與三方合併主檔（含商品主檔）採無損合併，不論時間先後都必須取回並建立雲端合併基準
        const isRecordList =
          ARCHIVE_CANONICAL_KEYS.has(canonicalKey) || MERGE_LIST_CANONICAL_KEYS.has(canonicalKey);
        if (options?.ignoreLocalTimestamp || localTs <= 0 || isStrictlyNewerOrForeign || isRecordList) {
          if (!options?.deferLocalCommitConfirmation && bestTs > localTs) {
            recordLocalWriteTimestamp(docKey, bestTs);
          }
          bestPayload = (await expandCloudPayload(docKey, bestData)) as T;
          rememberCloudBase(docKey, bestPayload, 'firestore');
          if (!options?.deferLocalCommitConfirmation) {
            const successTimeStr = formatTaipeiTimeOnly();
            notifyStatus({
              status: 'synced',
              lastAttemptTime: attemptTimeStr,
              lastSyncTime: successTimeStr,
              lastSuccessTime: successTimeStr
            });
          }
          return {
            payload: bestPayload,
            timestamp: bestTs,
            version: observedRemoteVersion,
            updatedAt: bestUpdatedAt,
            clientId: bestClientId,
            source: 'firestore',
            ok: true
          };
        }
      }
    } catch (err: any) {
      verifiedRead = false;
      lastPullError = err instanceof Error ? err.message : String(err?.message || err || 'FIRESTORE_READ_ERROR');
      handleFirestoreError(err);
    }
  }

  // 2. 備援至無狀態 Cloud Run 後端 REST 端點（僅於 Firestore 未啟用或配額斷路時作為備援）
  if (canUseBackendApi() && !verifiedRead) {
    try {
      const res = await fetchApiNoStore(`/api/sync/${docKey}`);
      const contentType = res.headers?.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const json = await res.json();
        verifiedRead = json.ok === true && json.storageBackend === 'firestore_shared';
        if (verifiedRead) {
          verifiedSource = 'server';
          lastPullError = undefined;
        } else {
          lastPullError = String(json?.error || 'UNVERIFIED_STORAGE_BACKEND');
        }
        const remoteVersion =
          Number.isFinite(Number(json?.version)) || Number.isFinite(Number(json?.rev))
            ? Number(json.version ?? json.rev)
            : null;
        observedRemoteVersion = remoteVersion;

        if (json.exists && json.payload !== null && json.payload !== undefined) {
          const remoteTs = parseRemoteDocTimestamp(json?.timestamp, json?.updatedAt || json?.lastUpdated);
          observedRemoteTs = remoteTs;
          const localTs = getLocalWriteTimestamp(docKey);
          const remoteClientId = json?.clientId || undefined;
          const isUninitializedEmptyArray =
            Array.isArray(json.payload) && json.payload.length === 0 && remoteTs <= 0 && localTs > 0;
          const isStrictlyNewerOrForeign =
            remoteTs > localTs ||
            (remoteTs === localTs && Boolean(remoteClientId) && remoteClientId !== CLIENT_INSTANCE_ID);
          const canonicalKey = getPrimaryCanonicalDocKey(docKey);
          const isRecordList =
            ARCHIVE_CANONICAL_KEYS.has(canonicalKey) || MERGE_LIST_CANONICAL_KEYS.has(canonicalKey);
          if (canonicalKey === 'scratch_deleted_product_ids_v1' && Array.isArray(json.payload)) {
            recordKnownProductTombstones(json.payload);
          }
          if (
            !isUninitializedEmptyArray &&
            (options?.ignoreLocalTimestamp || localTs <= 0 || isStrictlyNewerOrForeign || isRecordList)
          ) {
            if (!options?.deferLocalCommitConfirmation && remoteTs > 0) {
              recordLocalWriteTimestamp(docKey, remoteTs);
            }
            // Firestore 正常時，後端容器副本（重新部署會清空）不可當成合併基準
            if (!canCommitMergedToFirestore()) rememberCloudBase(docKey, json.payload, 'server');
            if (verifiedRead && !options?.deferLocalCommitConfirmation) {
              const successTimeStr = formatTaipeiTimeOnly();
              notifyStatus({
                status: 'synced',
                lastAttemptTime: attemptTimeStr,
                lastSyncTime: successTimeStr,
                lastSuccessTime: successTimeStr
              });
            }
            return {
              payload: json.payload as T,
              timestamp: remoteTs,
              version: remoteVersion,
              updatedAt: json?.updatedAt || json?.lastUpdated,
              clientId: remoteClientId,
              source: 'server',
              ok: verifiedRead,
              ...(verifiedRead ? {} : { error: lastPullError })
            };
          }
        }
      } else {
        if (res.status === 404 || (res.ok && !contentType.includes('application/json'))) {
          backendServerAvailableState = false;
        }
        let errDetail = `HTTP_${res.status}`;
        try {
          if (contentType.includes('application/json')) {
            const errJson = await res.json();
            if (errJson?.error) errDetail = String(errJson.error);
          }
        } catch {}
        lastPullError = errDetail;
      }
    } catch (serverErr: any) {
      lastPullError = serverErr instanceof Error ? serverErr.message : String(serverErr || 'SERVER_FETCH_FAILED');
      console.warn(`[CloudSync] Backend server fetch failed for ${docKey}:`, serverErr);
    }
  }

  if (verifiedRead) {
    if (!options?.deferLocalCommitConfirmation) {
      const successTimeStr = formatTaipeiTimeOnly();
      notifyStatus({
        status: 'synced',
        lastAttemptTime: attemptTimeStr,
        lastSyncTime: successTimeStr,
        lastSuccessTime: successTimeStr
      });
    }
    return {
      payload: null,
      timestamp: observedRemoteTs,
      version: observedRemoteVersion,
      source: verifiedSource,
      ok: true
    };
  }

  notifyStatus({
    status: 'error',
    lastAttemptTime: attemptTimeStr,
    errorMessage: '尚未取得雲端資料，請確認連線後重新同步。'
  });
  return {
    payload: null,
    timestamp: 0,
    version: null,
    source: 'none',
    ok: !hasCloudTransport ? false : false,
    error: lastPullError || (hasCloudTransport ? 'CLOUD_PULL_UNVERIFIED' : 'CLOUD_TRANSPORT_UNAVAILABLE')
  };
}

/**
 * 讀取雲端文檔 (優先 Firestore，自動無縫備援至 Cloud Run 伺服器資料庫)
 */
export async function fetchCloudData<T>(
  docKey: string,
  options?: { ignoreLocalTimestamp?: boolean }
): Promise<T | null> {
  const res = await fetchCloudDataWithMeta<T>(docKey, options);
  return res.payload;
}

export interface CloudSyncVersionMetaResponse {
  ok: boolean;
  version: number | null;
  lastUpdated: number;
  meta: Record<string, { version?: number; timestamp?: number; updatedAt?: string }>;
  error?: string;
}

let inFlightVersionMetaPromise: Promise<CloudSyncVersionMetaResponse> | null = null;

/**
 * 輕量雲端版本差異查詢 (`/api/sync/version`)：支援前景定時核對、重連與回焦檢查，
 * 自動合併同時發出的請求 (Single-Flight Coalescing)，僅比對版本與各模組時間戳，無異動絕不拉取全表。
 */
export async function fetchCloudSyncVersionMeta(): Promise<CloudSyncVersionMetaResponse> {
  if (!canUseBackendApi()) {
    return {
      ok: false,
      version: null,
      lastUpdated: 0,
      meta: {},
      error: 'BACKEND_API_UNAVAILABLE'
    };
  }
  if (inFlightVersionMetaPromise) {
    return inFlightVersionMetaPromise;
  }
  const task = (async (): Promise<CloudSyncVersionMetaResponse> => {
    try {
      const res = await fetchApiNoStore('/api/sync/version');
      const ct = res.headers?.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        return {
          ok: false,
          version: null,
          lastUpdated: 0,
          meta: {},
          error: `HTTP_${res.status}`
        };
      }
      const json = await res.json();
      const rawVersion = Number(json?.version);
      const rawLastUpdated = Number(json?.lastUpdated || 0);
      return {
        ok: json?.ok !== false,
        version: Number.isFinite(rawVersion) ? rawVersion : null,
        lastUpdated: Number.isFinite(rawLastUpdated) ? rawLastUpdated : 0,
        meta: json?.meta && typeof json.meta === 'object' ? json.meta : {}
      };
    } catch (err: any) {
      return {
        ok: false,
        version: null,
        lastUpdated: 0,
        meta: {},
        error: err instanceof Error ? err.message : String(err || 'VERSION_CHECK_FAILED')
      };
    } finally {
      inFlightVersionMetaPromise = null;
    }
  })();
  inFlightVersionMetaPromise = task;
  return task;
}

/**
 * 徹底清除任何巢狀物件中的 undefined 欄位（陣列內 undefined 轉為 null），
 * 確保完全符合 Firestore 與 firestore.rules 型別檢核（避免可選欄位被轉成 null 觸發規則拒絕）。
 */
export function sanitizeForFirestore<T>(data: T): T {
  if (data === undefined || data === null) return null as any;

  try {
    const jsonStr = JSON.stringify(data);
    if (jsonStr === undefined || jsonStr === 'undefined') return null as any;
    return JSON.parse(jsonStr);
  } catch {
    if (typeof data !== 'object') return data;
    if (Array.isArray(data)) {
      return data.map(item => (item === undefined ? null : sanitizeForFirestore(item))) as any;
    }
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(data as Record<string, any>)) {
      if (v !== undefined) {
        clean[k] = sanitizeForFirestore(v);
      }
    }
    return clean as T;
  }
}

/**
 * 集合合併工具：依照唯一 id 聯集合併，避免覆蓋多設備新增之單據 (C03)
 */
export function mergeCollectionsById<T extends { id: string }>(base: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  (base || []).forEach(item => { 
    if (item && item.id) map.set(item.id, item); 
  });
  (incoming || []).forEach(item => { 
    if (item && item.id) map.set(item.id, item); 
  });
  return Array.from(map.values());
}

/**
 * 壓縮 Firestore 文檔體積，移除可由 (bookSerial + startTicket + endTicket + ticketCount + numberingBase) 100% 推算還原之冗餘 ticketBarcodes 大陣列，
 * 徹底防止多本進貨後 /scratch_lottery_store/products 或 purchase_orders 超過 Firestore 1MB 單一文檔上限導致庫存寫入靜默失敗！
 */
function compactItemForFirestore(colOrDocKey: string, item: any): any {
  if (!item || typeof item !== 'object') return item;
  const key = String(colOrDocKey || '');
  if (key === 'products' || key === 'scratch_products_v1') {
    if (item.activeBookInventory && typeof item.activeBookInventory === 'object') {
      const compactInv: Record<string, any[]> = {};
      for (const [stKey, books] of Object.entries(item.activeBookInventory)) {
        if (Array.isArray(books)) {
          // 優先完整保留在席可售（SEALED / OPENED_AT_COUNTER）本號，僅對歷史已售完本號限制數量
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
  if (key === 'purchase_orders' || key === 'scratch_purchase_orders_v1' || key === 'scratch_pos_v1') {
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
  if (key === 'audit_logs' || key === 'scratch_audit_logs_v1') {
    const trimmed: Record<string, any> = { ...item };
    for (const field of ['beforeSnapshot', 'afterSnapshot', 'detailsBefore', 'detailsAfter', 'details', 'summary']) {
      if (typeof trimmed[field] === 'string' && trimmed[field].length > 1500) {
        trimmed[field] = trimmed[field].slice(0, 1500);
      }
    }
    return trimmed;
  }
  return item;
}

function compactSnapshotForFirestore(docKey: string, snapshot: any): any {
  if (!Array.isArray(snapshot)) return compactItemForFirestore(docKey, snapshot);
  if (docKey === 'deleted_product_ids' || docKey === 'scratch_deleted_product_ids_v1') {
    return snapshot.slice(-1000);
  }
  return snapshot.slice(0, 400).map(entry => compactItemForFirestore(docKey, entry));
}

function compactSnapshotForServer(docKey: string, snapshot: any): any {
  if (!Array.isArray(snapshot)) return compactItemForFirestore(docKey, snapshot);
  if (docKey === 'deleted_product_ids' || docKey === 'scratch_deleted_product_ids_v1') {
    return snapshot.slice(-1000);
  }
  return snapshot.slice(0, 5000).map(entry => compactItemForFirestore(docKey, entry));
}

function cancelPendingSaveTimersForDoc(docKey: string): void {
  cancelMergedRetry(docKey);
  for (const k of getMirrorDocKeys(docKey)) {
    if (pendingSaveTimers[k]) {
      clearTimeout(pendingSaveTimers[k]);
      delete pendingSaveTimers[k];
    }
  }
}

/**
 * 獨立文檔原子增量寫入 (Normalized Document Upsert)
 * 解決兩間分店同時進貨或結帳時的整包陣列競態覆寫 (Lost Update) 與 1MB 限制問題
 */
export async function upsertCloudDocumentItem<T extends { id: string }>(
  collectionKey: string,
  itemsOrSingle: T | T[],
  fullCollectionSnapshot?: T[],
  options?: { isCreate?: boolean }
): Promise<void> {
  cancelPendingSaveTimersForDoc(collectionKey);
  notifyStatus({ status: 'syncing' });
  const now = Date.now();
  recordLocalWriteTimestamp(collectionKey, now);
  const rawList = Array.isArray(itemsOrSingle) ? itemsOrSingle : [itemsOrSingle];
  const items = sanitizeForFirestore(rawList.map(it => compactItemForFirestore(collectionKey, it)));

  const mirrorPayload = fullCollectionSnapshot
    ? sanitizeForFirestore({
        payload: compactSnapshotForFirestore(collectionKey, fullCollectionSnapshot),
        updatedAt: new Date(now).toISOString(),
        timestamp: now,
        clientId: CLIENT_INSTANCE_ID
      })
    : null;

  // 1. 優先提交雙鍵名鏡像池 (/scratch_lottery_store/{k})，再獨立提交正規化單筆文檔，避免分店無 Google Auth 時被子集合規則連動退回
  const firestoreNormalizedPromise = (async () => {
    if (isFirestoreQuotaExhausted() || !canUseFirestoreSdk()) return;
    if (mirrorPayload && Array.isArray(fullCollectionSnapshot) && isMergeListDoc(collectionKey)) {
      await writeMirrorMerged(collectionKey, fullCollectionSnapshot as any[], {});
    } else if (mirrorPayload) {
      try {
        const currentDb = fsDb();
        const mirrorBatch = writeBatch(currentDb);
        for (const k of getMirrorDocKeys(collectionKey)) {
          mirrorBatch.set(doc(currentDb, CLOUD_COLLECTION, k), mirrorPayload, { merge: true });
        }
        await withFastTimeout(mirrorBatch.commit(), 4500);
        markMirrorDocSuccess(collectionKey);
      } catch (mirrorErr: any) {
        markMirrorDocFailure(collectionKey, mirrorErr);
        handleFirestoreError(mirrorErr);
      }
    }
    if (!isFirestoreQuotaExhausted() && ALLOWED_NORMALIZED_COLLECTIONS.has(collectionKey)) {
      try {
        const currentDb = fsDb();
        const subBatch = writeBatch(currentDb);
        let subCount = 0;
        const isProductsCol = getPrimaryCanonicalDocKey(collectionKey) === PRODUCTS_KEY;
        for (const item of items.slice(0, 25)) {
          if (item && item.id) {
            const scopedId = buildStoreScopedReplicaFirestoreDocId(
              collectionKey,
              String(item.id),
              (item as any).storeId || (item as any).targetStore,
              (item as any).orgId
            );
            const itemRef = doc(currentDb, collectionKey, scopedId);
            if (isProductsCol && !options?.isCreate) {
              // 避免以「先讀取再寫回」覆蓋其他收銀台正以 increment 原子遞增的庫存數字，僅更新非數值欄位並遞增 _rev
              const {
                stockHQ: _shq,
                stockBranchA: _sba,
                stockBranchB: _sbb,
                stockBranchC: _sbc,
                openedBooksCount: _obc,
                ...nonStockFields
              } = item as any;
              subBatch.set(itemRef, {
                ...nonStockFields,
                _rev: fsIncrement(1),
                _updatedAt: new Date(now).toISOString(),
                _clientId: CLIENT_INSTANCE_ID
              }, { merge: true });
            } else {
              subBatch.set(itemRef, {
                ...item,
                _rev: fsIncrement(1),
                _updatedAt: new Date(now).toISOString(),
                _clientId: CLIENT_INSTANCE_ID
              }, { merge: true });
            }
            subCount++;
          }
        }
        if (subCount > 0) {
          await withFastTimeout(subBatch.commit(), 4500);
        }
      } catch (fsErr: any) {
        handleFirestoreError(fsErr);
      }
    }
  })();

  // 2. 寫入後端伺服器原子增量 Upsert 端點（雙通道備援：後端直接寫入共用 Firestore，成功即解除前端暫態錯誤燈號）
  let serverUpsertSucceeded = false;
  const serverUpsertPromise = (async () => {
    if (!canUseBackendApi()) return;
    try {
      const res = await fetchApiNoStore(`/api/sync/${collectionKey}/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          isCreate: Boolean(options?.isCreate),
          clientId: CLIENT_INSTANCE_ID,
          timestamp: now
        })
      });
      if (res.ok) {
        serverUpsertSucceeded = true;
        const resJson = await res.json().catch(() => null);
        if (resJson && typeof resJson.timestamp === 'number' && resJson.timestamp > now) {
          recordLocalWriteTimestamp(collectionKey, resJson.timestamp);
        }
      }
    } catch (srvErr) {
      console.warn(`[CloudSync] Server upsert note for ${collectionKey}:`, srvErr);
    }
  })();

  await Promise.allSettled([firestoreNormalizedPromise, serverUpsertPromise]);
  if (serverUpsertSucceeded) {
    markMirrorDocSuccess(collectionKey);
    cancelMergedRetry(collectionKey);
  }

  notifyStatus({
    status: 'synced',
    lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
  });
}

/**
 * 獨立文檔原子刪除與墓碑同步 (Atomic Document Delete & Tombstone Sync)
 * 確保刪除舊彩券或清理重複彩券時，立即同步至總店與所有分店資料庫且絕不復活
 */
export async function deleteCloudDocumentItem<T extends { id: string }>(
  collectionKey: string,
  idsOrSingle: string | string[],
  fullCollectionSnapshot?: T[],
  tombstoneListSnapshot?: string[]
): Promise<void> {
  cancelPendingSaveTimersForDoc(collectionKey);
  if (tombstoneListSnapshot) {
    cancelPendingSaveTimersForDoc('deleted_product_ids');
  }
  notifyStatus({ status: 'syncing' });
  const now = Date.now();
  recordLocalWriteTimestamp(collectionKey, now);
  if (tombstoneListSnapshot) {
    recordLocalWriteTimestamp('deleted_product_ids', now);
  }

  const ids = (Array.isArray(idsOrSingle) ? idsOrSingle : [idsOrSingle])
    .map(id => String(id || '').trim())
    .filter(Boolean);
  if (ids.length === 0) return;

  const mirrorPayload = fullCollectionSnapshot
    ? sanitizeForFirestore({
        payload: compactSnapshotForFirestore(collectionKey, fullCollectionSnapshot),
        updatedAt: new Date(now).toISOString(),
        timestamp: now,
        clientId: CLIENT_INSTANCE_ID
      })
    : null;

  const tombstoneMirrorPayload = tombstoneListSnapshot
    ? sanitizeForFirestore({
        payload: tombstoneListSnapshot.slice(-1000),
        updatedAt: new Date(now).toISOString(),
        timestamp: now,
        clientId: CLIENT_INSTANCE_ID
      })
    : null;

  if (getPrimaryCanonicalDocKey(collectionKey) === PRODUCTS_KEY) {
    recordKnownProductTombstones(ids);
  }
  if (tombstoneListSnapshot) {
    recordKnownProductTombstones(tombstoneListSnapshot);
  }

  // 1. 更新雲端 Firestore 鏡像池與刪除正規化獨立文檔
  const firestoreDeletePromise = (async () => {
    if (isFirestoreQuotaExhausted() || !canUseFirestoreSdk()) return;
    const useMergedDelete = Boolean(mirrorPayload && Array.isArray(fullCollectionSnapshot) && isMergeListDoc(collectionKey));
    if (useMergedDelete) {
      await writeMirrorMerged(collectionKey, fullCollectionSnapshot as any[], { removeKeys: ids });
    }
    try {
      const currentDb = fsDb();
      const batch = writeBatch(currentDb);
      if (mirrorPayload && !useMergedDelete) {
        for (const k of getMirrorDocKeys(collectionKey)) {
          batch.set(doc(currentDb, CLOUD_COLLECTION, k), mirrorPayload, { merge: true });
        }
      }
      if (tombstoneMirrorPayload) {
        for (const k of getMirrorDocKeys('deleted_product_ids')) {
          batch.set(doc(currentDb, CLOUD_COLLECTION, k), tombstoneMirrorPayload, { merge: true });
        }
      }
      await withFastTimeout(batch.commit(), 4500);
      markMirrorDocSuccess(collectionKey);
      if (tombstoneMirrorPayload) markMirrorDocSuccess('deleted_product_ids');
    } catch (fsErr: any) {
      markMirrorDocFailure(collectionKey, fsErr);
      handleFirestoreError(fsErr);
    }
    // Best-effort 刪除正規化單筆文檔（僅於具備 Firebase Auth 登入身分時並行執行，避免無 Auth 分店帳號觸發不必要的權限拒絕與多餘寫入）
    try {
      if (getAuth(app).currentUser && ALLOWED_NORMALIZED_COLLECTIONS.has(collectionKey)) {
        const currentDb = fsDb();
        await Promise.allSettled(
          ids.slice(0, 25).map(itemId => withFastTimeout(deleteDoc(doc(currentDb, collectionKey, itemId)), 2500))
        );
      }
    } catch {}
  })();

  // 2. 寫入後端伺服器原子刪除與墓碑端點
  let serverDeleteSucceeded = false;
  const serverDeletePromise = (async () => {
    if (!canUseBackendApi()) return;
    try {
      const res = await fetchApiNoStore(`/api/sync/${collectionKey}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids,
          extraTombstones: tombstoneListSnapshot,
          clientId: CLIENT_INSTANCE_ID,
          timestamp: now
        })
      });
      if (res.ok) {
        serverDeleteSucceeded = true;
        const resJson = await res.json().catch(() => null);
        if (resJson && typeof resJson.timestamp === 'number' && resJson.timestamp > now) {
          recordLocalWriteTimestamp(collectionKey, resJson.timestamp);
          if (tombstoneListSnapshot) {
            recordLocalWriteTimestamp('deleted_product_ids', resJson.timestamp);
          }
        }
      }
    } catch (srvErr) {
      console.warn(`[CloudSync] Server delete note for ${collectionKey}:`, srvErr);
    }
  })();

  await Promise.allSettled([firestoreDeletePromise, serverDeletePromise]);
  if (serverDeleteSucceeded) {
    markMirrorDocSuccess(collectionKey);
    cancelMergedRetry(collectionKey);
    if (tombstoneMirrorPayload) markMirrorDocSuccess('deleted_product_ids');
  }

  notifyStatus({
    status: 'synced',
    lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
  });
}

/**
 * 跨集合原子交易執行器 (Atomic Multi-Collection Transaction)
 * 用於分店/總店進貨驗收、POS 結帳、櫃台拆本開賣、重複彩券歸戶合併、交班日結簽核
 */
export interface ClientNormalizedWriteTask {
  collectionKey: string;
  docId: string;
  scopedDocId?: string;
  orgId?: string;
  storeId?: string;
  replicaKey?: string;
  data: Record<string, any>;
}

/**
 * P1 / R6 P0-03: 前端正規化查詢副本分批可重試寫入器（無 20/25 筆截斷上限，支援分店維度副本路徑隔離）
 * - 明確以 scratch_lottery_store/* 為權威帳本；查詢副本全量按 chunkSize 分批寫入
 * - 分店維度集合自動寫入 `${storeId}__${docId}` 獨立路徑，防止跨分店同號覆蓋
 * - 單批遇暫時性失敗自動退避重試，最後降級單筆補寫並回傳精準 totalCount / completedCount / failedIds / failedReplicaKeys
 */
export async function syncClientNormalizedDocsInBatches(
  tasks: ClientNormalizedWriteTask[],
  options?: {
    chunkSize?: number;
    maxRetries?: number;
    persistFailures?: boolean;
    commitBatch?: (chunk: ClientNormalizedWriteTask[]) => Promise<void>;
    commitSingle?: (task: ClientNormalizedWriteTask) => Promise<void>;
  }
): Promise<{
  totalCount: number;
  completedCount: number;
  failedIds: string[];
  failedReplicaKeys?: string[];
}> {
  const validTasks = (Array.isArray(tasks) ? tasks : [])
    .filter(t => t && t.collectionKey && t.docId)
    .map(t => {
      const collectionKey = getPrimaryCanonicalDocKey(String(t.collectionKey));
      const docId = String(t.docId).trim();
      const inferredStore =
        String(t.storeId || t.data?.storeId || t.data?.targetStore || '').trim() || undefined;
      const inferredOrg = String(t.orgId || t.data?.orgId || 'default-org').trim() || 'default-org';
      const scopedDocId =
        t.scopedDocId ||
        buildStoreScopedReplicaFirestoreDocId(collectionKey, docId, inferredStore, inferredOrg);
      const replicaKey =
        t.replicaKey || buildReplicaFailureKey(inferredOrg, inferredStore, collectionKey, docId);
      return {
        ...t,
        collectionKey,
        docId,
        scopedDocId,
        orgId: inferredOrg,
        storeId: inferredStore,
        replicaKey
      };
    })
    .filter(t => Boolean(t.collectionKey && t.docId));
  const totalCount = validTasks.length;
  if (totalCount === 0) {
    return { totalCount: 0, completedCount: 0, failedIds: [] };
  }

  const chunkSize = Math.max(1, Math.min(250, options?.chunkSize || 20));
  const maxRetries = Math.max(1, options?.maxRetries || 3);
  let completedCount = 0;
  const failedIds: string[] = [];
  const failedReplicaKeys: string[] = [];
  const failedDataByKey = new Map<string, Record<string, any>>();

  const defaultCommitBatch = async (chunk: ClientNormalizedWriteTask[]) => {
    const currentDb = fsDb();
    const normBatch = writeBatch(currentDb);
    for (const task of chunk) {
      const targetDocId = String(task.scopedDocId || task.docId);
      normBatch.set(doc(currentDb, task.collectionKey, targetDocId), task.data, { merge: true });
    }
    await withFastTimeout(normBatch.commit(), 5000);
  };

  const defaultCommitSingle = async (task: ClientNormalizedWriteTask) => {
    const currentDb = fsDb();
    const targetDocId = String(task.scopedDocId || task.docId);
    await withFastTimeout(
      setDoc(doc(currentDb, task.collectionKey, targetDocId), task.data, { merge: true }),
      4000
    );
  };

  const commitBatchFn = options?.commitBatch || defaultCommitBatch;
  const commitSingleFn = options?.commitSingle || defaultCommitSingle;

  for (let i = 0; i < validTasks.length; i += chunkSize) {
    const chunk = validTasks.slice(i, i + chunkSize);
    let batchOk = false;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await commitBatchFn(chunk);
        batchOk = true;
        completedCount += chunk.length;
        break;
      } catch (err: any) {
        if (attempt >= maxRetries) {
          handleFirestoreError(err);
        } else {
          await new Promise(r => setTimeout(r, 30 * attempt));
        }
      }
    }
    if (!batchOk) {
      for (const task of chunk) {
        let singleOk = false;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await commitSingleFn(task);
            singleOk = true;
            completedCount++;
            break;
          } catch (err: any) {
            if (attempt >= 2) handleFirestoreError(err);
            else await new Promise(r => setTimeout(r, 25));
          }
        }
        if (!singleOk) {
          const norm = normalizeReplicaTaskIdentity(`${task.collectionKey}/${task.docId}`, task.collectionKey);
          const fid = norm ? norm.id : `${task.collectionKey}/${task.docId}`;
          failedIds.push(fid);
          failedReplicaKeys.push(task.replicaKey);
          if (task.data && typeof task.data === 'object') {
            failedDataByKey.set(task.replicaKey, task.data);
          }
        }
      }
    }
  }

  if (failedReplicaKeys.length > 0 && options?.persistFailures !== false) {
    await recordFailedReplicaIdsDurable(failedReplicaKeys, { dataById: failedDataByKey }).catch(() => {});
  }

  return {
    totalCount,
    completedCount,
    failedIds,
    ...(failedReplicaKeys.length > 0 ? { failedReplicaKeys } : {})
  };
}

function schedulePendingAtomicRetry(): void {
  if (atomicRetryTimer || pendingAtomicOps.size === 0 || isVitestEnv()) return;
  let soonestDelay = Number.POSITIVE_INFINITY;
  const now = Date.now();
  for (const op of pendingAtomicOps.values()) {
    if (op.maxRetriesReached) continue;
    const remaining = Math.max(500, (op.nextRetryAt || now) - now);
    if (remaining < soonestDelay) soonestDelay = remaining;
  }
  if (!Number.isFinite(soonestDelay)) return;
  atomicRetryTimer = setTimeout(() => {
    atomicRetryTimer = null;
    void reconcilePendingAtomicOps({ onlyDue: true });
  }, soonestDelay);
}

/**
 * 啟動／登入／恢復連線生命週期掛鉤：
 * - 自動從 IndexedDB 還原佇列並立即排程未完成交易（即使沒有新交易也會自動補送）
 * - 監聽瀏覽器 online 事件自動觸發重送
 */
export interface CrossTabDataDeltaSignal {
  type: 'data_delta';
  ownerId: string;
  docKeys: string[];
  version: number;
  saleId?: string;
  opId?: string;
  storeId?: string;
  timestamp: number;
}

const crossTabDataDeltaListeners = new Set<(signal: CrossTabDataDeltaSignal) => void>();

/**
 * 跨分頁輕量通知：僅傳遞異動鍵名與版本號（嚴禁跨分頁廣播整包歷史陣列），送單仍由單一租約分頁負責。
 */
export function broadcastDataDeltaAcrossTabs(params: {
  docKeys: string[];
  version?: number;
  saleId?: string;
  opId?: string;
  storeId?: string;
}): void {
  if (!Array.isArray(params.docKeys) || params.docKeys.length === 0) return;
  const now = Date.now();
  const payload: CrossTabDataDeltaSignal = {
    type: 'data_delta',
    ownerId: CLIENT_INSTANCE_ID,
    docKeys: Array.from(new Set(params.docKeys)),
    version: typeof params.version === 'number' ? params.version : now,
    saleId: params.saleId,
    opId: params.opId,
    storeId: params.storeId,
    timestamp: now
  };
  try {
    if (typeof (globalThis as any).BroadcastChannel === 'function') {
      const ch = new (globalThis as any).BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {}
}

export function subscribeCrossTabDataDelta(listener: (signal: CrossTabDataDeltaSignal) => void): Unsubscribe {
  crossTabDataDeltaListeners.add(listener);
  return () => {
    crossTabDataDeltaListeners.delete(listener);
  };
}

let syncLifecycleInitialized = false;
export function initializeOfflineSyncLifecycle(): void {
  if (syncLifecycleInitialized) return;
  syncLifecycleInitialized = true;
  if (!idbHydrationPromise) {
    idbHydrationPromise = hydrateOfflineQueuesFromIndexedDb().then(() => {}).catch(() => {});
  }
  if (typeof window !== 'undefined' && !isVitestEnv()) {
    window.addEventListener('online', () => {
      void reconcilePendingAtomicOps({ onlyDue: false });
    });
    try {
      if (typeof (globalThis as any).BroadcastChannel === 'function') {
        const ch = new (globalThis as any).BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
        ch.onmessage = (evt: any) => {
          if (!evt?.data || evt.data.ownerId === CLIENT_INSTANCE_ID) return;
          if (evt.data.type === 'data_delta' && Array.isArray(evt.data.docKeys)) {
            for (const fn of crossTabDataDeltaListeners) {
              try {
                fn(evt.data as CrossTabDataDeltaSignal);
              } catch {}
            }
            return;
          }
          void hydrateOfflineQueuesFromIndexedDb();
        };
      }
    } catch {}
  }
}

export async function triggerPendingSyncOnLogin(storeId?: string): Promise<void> {
  await hydrateOfflineQueuesFromIndexedDb();
  if (pendingAtomicOps.size > 0 && canUseBackendApi()) {
    await reconcilePendingAtomicOps({ storeId, onlyDue: false });
  }
}

/**
 * 手動強制重試單一待傳交易（保留原始 opId / saleId，並解除重試上限鎖定以進行人工重送）
 */
export async function retrySinglePendingAtomicOp(
  keyOrOpId: string,
  scope?: { orgId?: string; storeId?: string }
): Promise<{
  ok: boolean;
  status: 'confirmed' | 'conflict' | 'pending' | 'not_found';
  error?: string;
}> {
  const mapKey = findAtomicQueueMapKey(pendingAtomicOps, keyOrOpId, scope);
  if (!mapKey) return { ok: false, status: 'not_found', error: '找不到指定的待同步紀錄' };
  const op = pendingAtomicOps.get(mapKey);
  if (!op) return { ok: false, status: 'not_found', error: '找不到指定的待同步紀錄' };
  op.maxRetriesReached = false;
  op.nextRetryAt = 0;
  pendingAtomicOps.set(mapKey, op);
  await persistSinglePendingOpDurable(op);
  const res = await reconcilePendingAtomicOps({ targetQueueKey: mapKey, onlyDue: false });
  if (res.confirmedQueueKeys?.includes(mapKey) || (!pendingAtomicOps.has(mapKey) && !conflictedAtomicOps.has(mapKey))) {
    return { ok: true, status: 'confirmed' };
  }
  if (res.conflictedQueueKeys?.includes(mapKey) || conflictedAtomicOps.has(mapKey)) {
    return { ok: false, status: 'conflict', error: conflictedAtomicOps.get(mapKey)?.error };
  }
  return { ok: false, status: 'pending', error: pendingAtomicOps.get(mapKey)?.lastError };
}

/**
 * P0-01 / P0-02 / P1-01: 以原複合鍵 `[orgId, storeId, opId]` 與原單號重送待同步佇列
 */
export async function reconcilePendingAtomicOps(options?: {
  onlyDue?: boolean;
  orgId?: string;
  storeId?: string;
  targetOpId?: string;
  targetQueueKey?: string;
  skipCrossTabLease?: boolean;
}): Promise<{
  confirmedIds: string[];
  conflictedIds: string[];
  remainingPendingIds: string[];
  confirmedQueueKeys?: string[];
  conflictedQueueKeys?: string[];
  remainingQueueKeys?: string[];
  skippedDueToLock?: boolean;
}> {
  if (reconcileInFlightPromise) {
    return reconcileInFlightPromise;
  }

  const run = async (): Promise<{
    confirmedIds: string[];
    conflictedIds: string[];
    remainingPendingIds: string[];
    confirmedQueueKeys?: string[];
    conflictedQueueKeys?: string[];
    remainingQueueKeys?: string[];
    skippedDueToLock?: boolean;
  }> => {
    const confirmedIds: string[] = [];
    const conflictedIds: string[] = [];
    const remainingPendingIds: string[] = [];
    const confirmedQueueKeys: string[] = [];
    const conflictedQueueKeys: string[] = [];
    const remainingQueueKeys: string[] = [];
    if (!canUseBackendApi() || pendingAtomicOps.size === 0) {
      return {
        confirmedIds,
        conflictedIds,
        remainingPendingIds: Array.from(pendingAtomicOps.values()).map(o => o.opId),
        confirmedQueueKeys,
        conflictedQueueKeys,
        remainingQueueKeys: Array.from(pendingAtomicOps.keys())
      };
    }

    const useLease = !options?.skipCrossTabLease;
    if (useLease && !acquireCrossTabSyncLease(CLIENT_INSTANCE_ID, 15000)) {
      return {
        confirmedIds,
        conflictedIds,
        remainingPendingIds: Array.from(pendingAtomicOps.values()).map(o => o.opId),
        confirmedQueueKeys,
        conflictedQueueKeys,
        remainingQueueKeys: Array.from(pendingAtomicOps.keys()),
        skippedDueToLock: true
      };
    }

    try {
      const now = Date.now();
      const candidates = Array.from(pendingAtomicOps.entries()).filter(([mapKey, op]) => {
        if (options?.targetQueueKey && mapKey !== options.targetQueueKey && getAtomicOpQueueKey(op) !== options.targetQueueKey) {
          return false;
        }
        if (options?.targetOpId && op.opId !== options.targetOpId && mapKey !== options.targetOpId) return false;
        if (options?.orgId && String(op.orgId || 'default-org') !== options.orgId) return false;
        if (options?.storeId && options.storeId !== 'ALL' && options.storeId !== 'HQ') {
          const opStore = op.storeId || op.payload?.storeId;
          if (opStore && opStore !== options.storeId) return false;
        } else if (options?.storeId === 'HQ' && (options?.targetOpId || options?.targetQueueKey)) {
          const opStore = op.storeId || op.payload?.storeId;
          if (opStore && opStore !== 'HQ') return false;
        }
        if (op.maxRetriesReached && !options?.targetOpId && !options?.targetQueueKey) return false;
        if (options?.onlyDue && (op.nextRetryAt || 0) > now) return false;
        return true;
      });

      for (const [mapKey, op] of candidates) {
        const storeMismatch = detectQueueRecordStoreMismatch(op);
        if (storeMismatch.mismatch) {
          pendingAtomicOps.delete(mapKey);
          const isolated = buildIsolatedMismatchConflictOp(
            op,
            storeMismatch.reason || 'STORE_SCOPE_MISMATCH',
            storeMismatch.outerStoreId
          );
          const isoKey = getAtomicOpQueueKey(isolated);
          conflictedAtomicOps.set(isoKey, isolated);
          await persistSingleConflictOpDurable(isolated, true, {
            orgId: op.orgId,
            storeId: op.storeId,
            opId: op.opId
          });
          conflictedIds.push(op.opId);
          conflictedQueueKeys.push(isoKey);
          continue;
        }

        const rawExpectedOpId = op.notifyOnly
          ? String(op.payload?.opId || op.opId.replace(/^notify:/, ''))
          : op.opId;
        const resolvedOpStore = String(op.storeId || op.payload?.storeId || '').trim();
        const expectedReceipt = {
          opId: rawExpectedOpId,
          ...(op.saleId ? { saleId: op.saleId } : {}),
          ...(resolvedOpStore && resolvedOpStore !== 'global' ? { storeId: resolvedOpStore } : {}),
          ...(op.notifyOnly ? { requireVerifiedCommit: true } : {})
        };
        try {
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
          let res: Response;
          try {
            res = await fetchApiNoStore('/api/sync/atomic-transaction', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              ...(controller ? { signal: controller.signal } : {}),
              body: JSON.stringify(op.payload)
            });
          } finally {
            if (timer) clearTimeout(timer);
          }

          const resJson = await res.json().catch(() => null);
          if (hasAtomicReceipt(res, resJson, expectedReceipt)) {
            pendingAtomicOps.delete(mapKey);
            await deleteSinglePendingOpDurable({
              orgId: op.orgId,
              storeId: op.storeId || op.payload?.storeId,
              opId: op.opId
            });
            confirmedIds.push(op.opId);
            confirmedQueueKeys.push(mapKey);
            if (!op.notifyOnly) {
              confirmedAtomicCount += 1;
              const confirmedAt = taipeiOffsetIso();
              const sid = String(op.storeId || op.payload?.storeId || 'HQ');
              storeLastConfirmedMap.set(sid, formatTaipeiTimeOnly(new Date()));
              if (Array.isArray(resJson?.normalizedSync?.failedIds) && resJson.normalizedSync.failedIds.length > 0) {
                await recordFailedReplicaIdsDurable(resJson.normalizedSync.failedIds, {
                  orgId: op.orgId,
                  storeId: sid,
                  sourceOpId: op.opId,
                  upserts: op.payload?.upserts
                });
              }
              emitAtomicSyncResolution({
                opId: op.opId,
                saleId: op.saleId,
                storeId: sid,
                status: 'CONFIRMED',
                cloudConfirmedAt: confirmedAt,
                version: resJson?.version
              });
            }
            continue;
          }
          if (res.status === 400 || res.status === 404 || res.status === 409) {
            pendingAtomicOps.delete(mapKey);
            if (!op.notifyOnly) {
              const conflictRecord = normalizeForCompositeIndex({
                opId: op.opId,
                txUuid: op.txUuid || generateTxUuid(),
                orgId: op.orgId || 'default-org',
                storeId: op.storeId || op.payload?.storeId,
                operatorId: op.operatorId,
                operatorName: op.operatorName,
                workstationId: op.workstationId,
                originalTimestamp: op.originalTimestamp || taipeiOffsetIso(new Date(op.createdAt)),
                saleId: op.saleId,
                httpStatus: res.status,
                errorCode: String(resJson?.errorCode || `HTTP_${res.status}`),
                error: String(resJson?.error || `交易衝突 (HTTP ${res.status})`),
                payload: op.payload,
                createdAt: op.createdAt || Date.now()
              }) as ConflictedAtomicSyncOp;
              const cfKey = getAtomicOpQueueKey(conflictRecord);
              conflictedAtomicOps.set(cfKey, conflictRecord);
              await persistSingleConflictOpDurable(conflictRecord, true, {
                orgId: op.orgId,
                storeId: op.storeId || op.payload?.storeId,
                opId: op.opId
              });
              conflictedIds.push(op.opId);
              conflictedQueueKeys.push(cfKey);
              emitAtomicSyncResolution({
                opId: op.opId,
                saleId: op.saleId,
                storeId: conflictRecord.storeId,
                status: 'CONFLICT',
                errorCode: conflictRecord.errorCode,
                error: conflictRecord.error
              });
            } else {
              await deleteSinglePendingOpDurable({
                orgId: op.orgId,
                storeId: op.storeId || op.payload?.storeId,
                opId: op.opId
              });
            }
            continue;
          }
          const maxRetries = op.maxRetries || MAX_ATOMIC_RETRY_ATTEMPTS;
          op.attempts += 1;
          op.lastHttpStatus = res.status;
          op.lastError = res.ok
            ? '待核對：未取得完整成交回條，已保留原單號待查核主帳'
            : String(resJson?.error || `HTTP ${res.status}`);
          if (op.attempts >= maxRetries) {
            op.maxRetriesReached = true;
            op.syncState = 'sync_failed';
            emitAtomicSyncResolution({
              opId: op.opId,
              saleId: op.saleId,
              storeId: op.storeId || op.payload?.storeId,
              status: 'FAILED',
              errorCode: res.ok ? 'INVALID_COMMIT_RECEIPT' : `HTTP_${res.status}`,
              error: `已達自動重試上限 (${maxRetries} 次)：${op.lastError}`
            });
          } else {
            op.syncState = op.notifyOnly ? 'cloud_confirmed_notify_pending' : 'local_saved_pending';
            op.nextRetryAt = Date.now() + Math.min(60000, 2000 * Math.pow(2, Math.min(op.attempts, 5)));
          }
          pendingAtomicOps.set(mapKey, op);
          await persistSinglePendingOpDurable(op);
          remainingPendingIds.push(op.opId);
          remainingQueueKeys.push(mapKey);
        } catch (err: any) {
          const maxRetries = op.maxRetries || MAX_ATOMIC_RETRY_ATTEMPTS;
          op.attempts += 1;
          op.lastError = err instanceof Error ? err.message : String(err || 'network_error');
          if (op.attempts >= maxRetries) {
            op.maxRetriesReached = true;
            op.syncState = 'sync_failed';
          } else {
            op.syncState = op.notifyOnly ? 'cloud_confirmed_notify_pending' : 'local_saved_pending';
            op.nextRetryAt = Date.now() + Math.min(60000, 2000 * Math.pow(2, Math.min(op.attempts, 5)));
          }
          pendingAtomicOps.set(mapKey, op);
          await persistSinglePendingOpDurable(op);
          remainingPendingIds.push(op.opId);
          remainingQueueKeys.push(mapKey);
        }
      }

      if (!isIndexedDbAvailable()) {
        persistLocalStorageFallbackSnapshot();
      }

      if (confirmedIds.length > 0) {
        lastConfirmedSyncTimeValue = formatTaipeiTimeOnly(new Date());
      }

      // 無論是否存在衝突或僅剩 notifyOnly 項目，只要仍有可自動重試的待傳項就持續排程
      if (pendingAtomicOps.size > 0) {
        schedulePendingAtomicRetry();
      }

      if (conflictedAtomicOps.size > 0) {
        notifyStatus({
          status: 'error',
          detailedState: 'conflict_manual_review',
          errorMessage: `有 ${conflictedAtomicOps.size} 筆交易衝突需人工核對（已停止自動重試）`
        });
      } else if (getExhaustedFailedCount() > 0) {
        notifyStatus({
          status: 'error',
          detailedState: 'sync_failed',
          errorMessage: `有 ${getExhaustedFailedCount()} 筆交易達重試上限仍同步失敗，已保留原單請管理員處理`
        });
      } else if (getUnconfirmedPendingCount() > 0) {
        notifyStatus({
          status: 'error',
          detailedState: 'local_saved_pending',
          errorMessage: `尚有 ${getUnconfirmedPendingCount()} 筆交易本機已存待同步，系統將以原單號自動重試`
        });
      } else if (confirmedIds.length > 0) {
        notifyStatus({
          status: 'synced',
          lastSyncTime: lastConfirmedSyncTimeValue
        });
      }

      return {
        confirmedIds,
        conflictedIds,
        remainingPendingIds,
        confirmedQueueKeys,
        conflictedQueueKeys,
        remainingQueueKeys
      };
    } finally {
      if (useLease) releaseCrossTabSyncLease(CLIENT_INSTANCE_ID);
    }
  };

  reconcileInFlightPromise = run().finally(() => {
    reconcileInFlightPromise = null;
  });
  return reconcileInFlightPromise;
}

/**
 * 跨集合原子交易執行器 (Atomic Multi-Collection Transaction)
 * 用於分店/總店進貨驗收、POS 結帳、櫃台拆本開賣、重複彩券歸戶合併、交班日結簽核
 *
 * P0-02 誠實狀態回傳保證：
 * - 絕不在前後端皆未確認時誤報 synced 或推進 lastSyncTime
 * - 400/404/409 -> 記錄衝突並停止無限重試（outcome: 'conflict'）
 * - 503/網路/逾時 -> 以同一 opId 保留待傳並退避重試，禁止重產單號（outcome: 'queued_offline'）
 * - 上游已確認但推播失敗 -> outcome: 'confirmed_notify_pending'，只補發事件不誤判失敗
 */
export async function executeAtomicCloudMutation(params: {
  upserts?: Record<string, any[]>;
  snapshots?: Record<string, any>;
  deletes?: Record<string, string[]>;
  /** POS 結帳已用 Firestore 交易提交時，只需同步後端伺服器 */
  skipFirestore?: boolean;
  /** 上游（例如 processSale 的 commitMergedDocsToFirestore）是否已確認提交至共用 Firestore */
  alreadyConfirmedUpstream?: boolean;
  /** POS 結帳庫存差額（後端以 saleId 冪等套用，取代整包商品覆寫） */
  stockDeltas?: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened?: number; ticketsPerBook?: number }>;
  saleId?: string;
  opId?: string;
  txUuid?: string;
  orgId?: string;
  storeId?: string;
  operatorId?: string;
  operatorName?: string;
  workstationId?: string;
  opType?: string;
  /** 覆寫 Firestore 交易逾時毫秒數（預設生產環境 12000ms） */
  timeoutMs?: number;
}): Promise<AtomicCloudMutationResult> {
  for (const colKey of Object.keys(params.upserts || {})) {
    cancelPendingSaveTimersForDoc(colKey);
  }
  for (const docKey of Object.keys(params.snapshots || {})) {
    cancelPendingSaveTimersForDoc(docKey);
  }
  for (const delKey of Object.keys(params.deletes || {})) {
    cancelPendingSaveTimersForDoc(delKey);
  }
  notifyStatus({ status: 'syncing' });
  const now = Date.now();
  const compactedUpserts: Record<string, any[]> = {};
  for (const [colKey, list] of Object.entries(params.upserts || {})) {
    const arr = Array.isArray(list) ? list : [list];
    compactedUpserts[colKey] = arr.map(it => compactItemForFirestore(colKey, it));
  }
  const compactedSnapshots: Record<string, any> = {};
  const compactedServerSnapshots: Record<string, any> = {};
  for (const [docKey, snap] of Object.entries(params.snapshots || {})) {
    compactedSnapshots[docKey] = compactSnapshotForFirestore(docKey, snap);
    compactedServerSnapshots[docKey] = compactSnapshotForServer(docKey, snap);
  }
  const cleanUpserts = sanitizeForFirestore(compactedUpserts);
  const cleanSnapshots = sanitizeForFirestore(compactedSnapshots);
  const cleanServerSnapshots = sanitizeForFirestore(compactedServerSnapshots);
  const cleanDeletes = sanitizeForFirestore(params.deletes || {});

  const effectiveOpId =
    params.saleId && String(params.saleId).trim()
      ? String(params.saleId).trim()
      : params.opId && String(params.opId).trim()
      ? String(params.opId).trim()
      : `${CLIENT_INSTANCE_ID}-${now}-${Math.random().toString(36).slice(2, 8)}`;

  const inferMutationStoreId = (): string | undefined => {
    if (typeof params.storeId === 'string' && params.storeId.trim()) {
      return params.storeId.trim();
    }
    const storeBearingCols = [
      'scratch_sales_v1',
      'sales',
      'scratch_inventory_tx_v1',
      'inventory_tx',
      'scratch_purchase_orders_v1',
      'purchase_orders',
      'scratch_shift_handovers_v1',
      'shift_handovers',
      'scratch_stock_adjustments_v1',
      'stock_adjustments',
      'scratch_stocktake_v1',
      'stocktake',
      'scratch_transfers_v1',
      'transfers'
    ];
    for (const col of storeBearingCols) {
      const list = cleanUpserts[col];
      if (!Array.isArray(list)) continue;
      for (const row of list) {
        const st = String(row?.storeId || row?.targetStore || row?.fromStore || '').trim();
        if (st && st !== 'ALL' && st !== 'global') return st;
      }
    }
    if (Array.isArray(params.stockDeltas) && params.stockDeltas.length > 0) {
      const sk = String(params.stockDeltas[0]?.stockKey || '').trim();
      if (sk === 'stockHQ') return 'HQ';
      const m = sk.match(/^stockBranch([A-Z0-9_]+)$/i);
      if (m) return `BRANCH_${m[1].toUpperCase()}`;
    }
    return undefined;
  };
  const effectiveStoreId = inferMutationStoreId();
  const effectiveOrgIdEarly = params.orgId || 'default-org';
  const effectiveQueueKey = buildAtomicQueueKey(effectiveOrgIdEarly, effectiveStoreId, effectiveOpId);

  // P0-01: 若為 POS 直寫且同時提供新銷售單與商品快照，先於寫入前以共用核對函式檢查銷售與扣庫一致
  const incomingClientSales = cleanUpserts.scratch_sales_v1 || cleanUpserts.sales;
  const prodSnapshotForCheck = params.snapshots?.products || params.snapshots?.scratch_products_v1;
  if (
    !params.alreadyConfirmedUpstream &&
    Array.isArray(incomingClientSales) &&
    incomingClientSales.length > 0 &&
    Array.isArray(prodSnapshotForCheck) &&
    prodSnapshotForCheck.length > 0
  ) {
    try {
      validateNewSalesAgainstStockDeltas({
        incomingSales: incomingClientSales,
        existingSales: [],
        existingProducts: prodSnapshotForCheck,
        stockDeltas: params.stockDeltas,
        opType: params.opType,
        defaultStoreId: effectiveStoreId
      });
    } catch (valErr: any) {
      if (valErr instanceof SaleStockValidationError) {
        const conflictRec = normalizeForCompositeIndex({
          opId: effectiveOpId,
          txUuid: params.txUuid || generateTxUuid(),
          orgId: effectiveOrgIdEarly,
          storeId: effectiveStoreId,
          operatorId: params.operatorId,
          operatorName: params.operatorName,
          workstationId: params.workstationId || CLIENT_INSTANCE_ID,
          originalTimestamp: taipeiOffsetIso(new Date(now)),
          saleId: params.saleId,
          httpStatus: valErr.statusCode,
          errorCode: valErr.code,
          error: valErr.message,
          payload: {
            upserts: cleanUpserts,
            deletes: cleanDeletes,
            stockDeltas: params.stockDeltas,
            saleId: params.saleId,
            opId: effectiveOpId,
            orgId: effectiveOrgIdEarly,
            storeId: effectiveStoreId
          },
          createdAt: now
        }) as ConflictedAtomicSyncOp;
        conflictedAtomicOps.set(effectiveQueueKey, conflictRec);
        await persistSingleConflictOpDurable(conflictRec, true, {
          orgId: effectiveOrgIdEarly,
          storeId: effectiveStoreId,
          opId: effectiveOpId
        });
        notifyStatus({
          status: 'error',
          detailedState: 'conflict_manual_review',
          errorMessage: `交易檢核未通過（${valErr.code}）：${valErr.message}`
        });
        return {
          ok: false,
          outcome: 'conflict',
          detailedState: 'conflict_manual_review',
          opId: effectiveOpId,
          txUuid: conflictRec.txUuid,
          firestoreConfirmed: false,
          serverConfirmed: false,
          httpStatus: valErr.statusCode,
          errorCode: valErr.code,
          error: valErr.message
        };
      }
      throw valErr;
    }
  }

  // 1. Firestore 單一原子交易提交：將所有可合併集合（如 products + inventory_tx + purchase_orders）合併至同一筆 runTransaction
  for (const colKey of Object.keys(cleanUpserts)) {
    recordLocalWriteTimestamp(colKey, now);
  }
  for (const docKey of Object.keys(cleanSnapshots)) {
    recordLocalWriteTimestamp(docKey, now);
  }
  for (const delKey of Object.keys(cleanDeletes)) {
    recordLocalWriteTimestamp(delKey, now);
  }

  let firestoreSucceeded = Boolean(params.alreadyConfirmedUpstream);
  let firestoreAttempted = Boolean(params.alreadyConfirmedUpstream);
  let firestoreTimedOut = false;
  let atomicProductOp: ProductOp | null = null;
  let hasProductMergeSnapshot = false;

  if (!params.skipFirestore && !params.alreadyConfirmedUpstream && !isFirestoreQuotaExhausted() && canUseFirestoreSdk()) {
    firestoreAttempted = true;
    const mergeSnapshotEntries = Object.entries(params.snapshots || {}).filter(
      ([docKey, snap]) => Array.isArray(snap) && isMergeListDoc(docKey)
    );
    const snapshotEntries = Object.entries(cleanSnapshots).filter(
      ([docKey]) => !mergeSnapshotEntries.some(([k]) => k === docKey)
    );
    hasProductMergeSnapshot = mergeSnapshotEntries.some(
      ([docKey]) => getPrimaryCanonicalDocKey(docKey) === PRODUCTS_KEY
    );

    const resolveDeleteKeysFor = (docKey: string): string[] | undefined => {
      const canonical = getPrimaryCanonicalDocKey(docKey);
      const raw = (params.deletes || {})[docKey] || (params.deletes || {})[canonical];
      if (!Array.isArray(raw) || raw.length === 0) return undefined;
      return raw.map(String).filter(Boolean);
    };

    const includeSaleIdempotency = Boolean(
      params.saleId &&
        (mergeSnapshotEntries.some(([k]) => getPrimaryCanonicalDocKey(k) === 'scratch_sales_v1') ||
          cleanUpserts.scratch_sales_v1 ||
          cleanUpserts.sales)
    );

    const mergeTask = (async () => {
      if (mergeSnapshotEntries.length === 0) return true;
      if (mergeSnapshotEntries.length === 1) {
        const [docKey, snap] = mergeSnapshotEntries[0];
        return writeMirrorMerged(docKey, snap as any[], {
          removeKeys: resolveDeleteKeysFor(docKey),
          opId: getPrimaryCanonicalDocKey(docKey) === PRODUCTS_KEY ? effectiveOpId : undefined
        });
      }
      const mergedEntries: MergedCommitEntry[] = mergeSnapshotEntries.map(([docKey, snap]) => {
        const canonical = getPrimaryCanonicalDocKey(docKey);
        cancelMergedRetry(docKey);
        const removeKeys = resolveDeleteKeysFor(docKey);
        if (canonical === PRODUCTS_KEY) {
          const prodLocal: any[] = JSON.parse(JSON.stringify(snap));
          const prodRemoveKeys = removeKeys || [];
          const hasFirestoreBase =
            cloudMergeBaseSource[PRODUCTS_KEY] === 'firestore' && Boolean(cloudMergeBase[PRODUCTS_KEY]);
          const capturedBase = hasFirestoreBase ? new Map(cloudMergeBase[PRODUCTS_KEY]!) : new Map();
          if (prodRemoveKeys.length > 0) recordKnownProductTombstones(prodRemoveKeys);
          atomicProductOp = {
            id: effectiveOpId,
            base: capturedBase,
            local: prodLocal,
            removeKeys: prodRemoveKeys
          };
          productOps.push(atomicProductOp);
          cloudMergeBase[PRODUCTS_KEY] = toProductMap(prodLocal);
          cloudMergeBaseSource[PRODUCTS_KEY] = 'firestore';
          return {
            docKey: canonical,
            local: prodLocal,
            removeKeys: prodRemoveKeys.length > 0 ? prodRemoveKeys : undefined,
            capturedBase,
            opId: effectiveOpId
          };
        }
        return {
          docKey: canonical,
          local: JSON.parse(JSON.stringify(snap)),
          removeKeys,
          capturedBase:
            cloudMergeBaseSource[canonical] === 'firestore' && cloudMergeBase[canonical]
              ? new Map(cloudMergeBase[canonical])
              : null
        };
      });
      const commitTimeoutMs = typeof params.timeoutMs === 'number' && params.timeoutMs > 0
        ? params.timeoutMs
        : isVitestEnv()
        ? 2000
        : 12000;
      const runMultiCommit = async () => {
        await commitMergedDocsToFirestore(mergedEntries, {
          timeoutMs: commitTimeoutMs,
          ...(includeSaleIdempotency && params.saleId ? { idempotencySaleId: params.saleId } : {})
        });
      };
      if (atomicProductOp) {
        const opRef = atomicProductOp;
        const prev = implicitCommitQueue[PRODUCTS_KEY];
        const job = (async () => {
          if (prev) await prev.catch(() => {});
          if (!productOps.includes(opRef)) return;
          await runMultiCommit();
        })();
        implicitCommitQueue[PRODUCTS_KEY] = job;
        await job;
      } else {
        await runMultiCommit();
      }
      return true;
    })();

    const nonMergeTask = (async () => {
      if (snapshotEntries.length === 0) return true;
      const currentDb = fsDb();
      const mirrorBatch = writeBatch(currentDb);
      for (const [docKey, snapshotPayload] of snapshotEntries) {
        const mirrorBody = {
          payload: snapshotPayload,
          updatedAt: taipeiOffsetIso(new Date(now)),
          timestamp: now,
          clientId: CLIENT_INSTANCE_ID
        };
        for (const k of getMirrorDocKeys(docKey)) {
          mirrorBatch.set(doc(currentDb, CLOUD_COLLECTION, k), mirrorBody, { merge: true });
        }
      }
      await withFastTimeout(mirrorBatch.commit(), 3500);
      for (const [docKey] of snapshotEntries) markMirrorDocSuccess(docKey);
      return true;
    })();

    try {
      const [mergeOk] = await Promise.all([mergeTask, nonMergeTask]);
      firestoreSucceeded = mergeOk !== false;
    } catch (mirrorErr: any) {
      firestoreSucceeded = false;
      if (mirrorErr?.code === 'deadline-exceeded-local') firestoreTimedOut = true;
      for (const [docKey] of snapshotEntries) markMirrorDocFailure(docKey, mirrorErr);
      handleFirestoreError(mirrorErr);
    }

    // P1: 權威帳本 (scratch_lottery_store/*) 已寫入，所有正規化查詢副本以可重試分批 writeBatch 全量同步，不再截斷前 20/25 筆
    if (firestoreSucceeded && !isFirestoreQuotaExhausted()) {
      void (async () => {
        try {
          const nowIso = taipeiOffsetIso(new Date(now));
          const productsAlreadySyncedViaMerge = mergeSnapshotEntries.some(
            ([k]) => getPrimaryCanonicalDocKey(k) === PRODUCTS_KEY
          );
          const normTasks: ClientNormalizedWriteTask[] = [];

          if (!productsAlreadySyncedViaMerge && Array.isArray(params.stockDeltas) && params.stockDeltas.length > 0) {
            const validStockKeys = new Set(['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC']);
            const prodSnapList = Array.isArray(params.snapshots?.products || params.snapshots?.scratch_products_v1)
              ? (params.snapshots?.products || params.snapshots?.scratch_products_v1)
              : [];
            for (const d of params.stockDeltas) {
              if (!d || !d.productId || !validStockKeys.has(String(d.stockKey))) continue;
              const metaProd = prodSnapList.find((p: any) => p && String(p.id) === d.productId);
              const tpb = Math.max(1, Number(d.ticketsPerBook || metaProd?.ticketsPerBook || 100));
              const netTicketDelta = Number(d.dBooks || 0) * tpb + Number(d.dLoose || 0);
              const atomicPatch: Record<string, any> = {
                id: String(d.productId),
                gameNo: String(metaProd?.gameNo || '0000'),
                name: String(metaProd?.name || d.productId),
                denomination: Math.max(100, Number(metaProd?.denomination || 100)),
                ticketsPerBook: tpb,
                [d.stockKey]: {
                  books: fsIncrement(Number(d.dBooks || 0)),
                  looseTickets: fsIncrement(Number(d.dLoose || 0))
                },
                _rev: fsIncrement(1),
                _updatedAt: nowIso,
                _clientId: CLIENT_INSTANCE_ID
              };
              if (netTicketDelta !== 0) atomicPatch.currentStock = fsIncrement(netTicketDelta);
              if (Number(d.dOpened || 0) !== 0) atomicPatch.openedBooksCount = fsIncrement(Number(d.dOpened));
              normTasks.push({
                collectionKey: 'scratch_products_v1',
                docId: String(d.productId),
                data: atomicPatch
              });
            }
          }

          for (const [colKey, itemList] of Object.entries(cleanUpserts)) {
            if (!ALLOWED_NORMALIZED_COLLECTIONS.has(colKey)) continue;
            const isProductsCol = getPrimaryCanonicalDocKey(colKey) === PRODUCTS_KEY;
            if (isProductsCol && productsAlreadySyncedViaMerge) continue;
            const list = Array.isArray(itemList) ? itemList : [itemList];
            for (const item of list) {
              if (item && item.id) {
                normTasks.push({
                  collectionKey: colKey,
                  docId: String(item.id),
                  data: {
                    ...item,
                    _rev: fsIncrement(1),
                    _updatedAt: nowIso,
                    _clientId: CLIENT_INSTANCE_ID
                  }
                });
              }
            }
          }

          if (normTasks.length > 0) {
            const normRes = await syncClientNormalizedDocsInBatches(normTasks, {
              chunkSize: 20,
              maxRetries: 3,
              persistFailures: false
            });
            const failedKeys = normRes.failedReplicaKeys || normRes.failedIds;
            if (failedKeys.length > 0) {
              const dataById = new Map<string, Record<string, any>>();
              for (const t of normTasks) {
                const rKey = buildReplicaFailureKey(
                  params.orgId,
                  t.storeId || t.data?.storeId || params.storeId,
                  t.collectionKey,
                  t.docId
                );
                dataById.set(rKey, t.data);
                dataById.set(`${t.collectionKey}/${t.docId}`, t.data);
              }
              await recordFailedReplicaIdsDurable(failedKeys, {
                orgId: params.orgId,
                storeId: params.storeId,
                sourceOpId: effectiveOpId,
                dataById
              });
            }
          }
        } catch (err: any) {
          handleFirestoreError(err);
        }
      })();
    }
  }

  // 2. 後端伺服器端點：
  //    - 若前端（或上游）已確認直寫共用 Firestore：傳送 firestoreAlreadyCommitted: true 供後端查核落盤後推播 SSE
  //    - 若前端未直寫或直寫失敗／逾時：由後端執行單一原子交易並誠實解析 HTTP 結果碼
  const effectiveTxUuid = params.txUuid || generateTxUuid();
  const effectiveOrgId = effectiveOrgIdEarly;
  const effectiveServerSaleId =
    params.saleId || (hasProductMergeSnapshot || (params.stockDeltas && params.stockDeltas.length > 0) ? effectiveOpId : undefined);
  let serverTxSucceeded = false;
  let serverAttempted = false;
  let serverHttpStatus: number | undefined;
  let serverErrorCode: string | undefined;
  let serverErrorMessage: string | undefined;
  let serverNetworkOrTimeoutError = false;
  let serverCommittedVersion: number | undefined;
  let serverNormalizedSync: { totalCount: number; completedCount: number; failedIds: string[] } | undefined;

  const buildServerBody = (alreadyCommittedInFirestore: boolean) => ({
    upserts: cleanUpserts,
    replacements: alreadyCommittedInFirestore ? undefined : cleanServerSnapshots,
    deletes: cleanDeletes,
    stockDeltas: params.stockDeltas,
    saleId: effectiveServerSaleId,
    opId: effectiveOpId,
    txUuid: effectiveTxUuid,
    orgId: effectiveOrgId,
    storeId: effectiveStoreId,
    operatorId: params.operatorId,
    operatorName: params.operatorName,
    workstationId: params.workstationId || CLIENT_INSTANCE_ID,
    opType: params.opType,
    firestoreAlreadyCommitted: alreadyCommittedInFirestore,
    clientId: CLIENT_INSTANCE_ID,
    timestamp: now
  });

  const invokeServerAtomicTx = async (alreadyCommittedInFirestore: boolean): Promise<boolean> => {
    if (!canUseBackendApi()) return false;
    serverAttempted = true;
    const bodyObj = buildServerBody(alreadyCommittedInFirestore);
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
      try {
        const res = await fetchApiNoStore('/api/sync/atomic-transaction', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          ...(controller ? { signal: controller.signal } : {}),
          body: JSON.stringify(bodyObj)
        });
        serverHttpStatus = res.status;
        const resJson = await res.json().catch(() => null);
        if (
          hasAtomicReceipt(res, resJson, {
            opId: effectiveOpId,
            ...(effectiveServerSaleId ? { saleId: effectiveServerSaleId } : {}),
            ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}),
            ...(alreadyCommittedInFirestore ? { requireVerifiedCommit: true } : {})
          })
        ) {
          serverTxSucceeded = true;
          serverCommittedVersion = Number(resJson.version);
          if (resJson?.normalizedSync && Array.isArray(resJson.normalizedSync.failedIds)) {
            serverNormalizedSync = resJson.normalizedSync;
            if (resJson.normalizedSync.failedIds.length > 0) {
              await recordFailedReplicaIdsDurable(resJson.normalizedSync.failedIds, {
                orgId: effectiveOrgId,
                storeId: effectiveStoreId,
                sourceOpId: effectiveOpId,
                upserts: cleanUpserts
              });
            }
          }
          if (resJson && typeof resJson.timestamp === 'number' && resJson.timestamp > now) {
            for (const k of [...Object.keys(cleanUpserts), ...Object.keys(cleanSnapshots), ...Object.keys(cleanDeletes)]) {
              recordLocalWriteTimestamp(k, resJson.timestamp);
            }
          }
          return true;
        }
        if (res.ok) {
          serverErrorCode = 'INVALID_COMMIT_RECEIPT';
          serverErrorMessage = '待核對：未取得完整成交回條，已保留原單號待查核主帳';
          return false;
        }
        serverErrorCode = String(resJson?.errorCode || `HTTP_${res.status}`);
        serverErrorMessage = String(resJson?.error || `伺服器同步失敗 (HTTP ${res.status})`);
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (err: any) {
      serverNetworkOrTimeoutError = true;
      serverErrorCode = err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
      serverErrorMessage = err instanceof Error ? err.message : String(err || '網路連線中斷');
      return false;
    }
  };

  if (firestoreAttempted && firestoreSucceeded) {
    // 上游/Firestore 已確認提交；若推播通知失敗僅排入 notifyOnly 補發，絕不誤報為交易失敗
    const notifyPromise = invokeServerAtomicTx(true).then(async ok => {
      if (!ok && serverAttempted) {
        const notifyOpId = `notify:${effectiveOpId}`;
        const notifyOp = normalizeForCompositeIndex({
          opId: notifyOpId,
          txUuid: effectiveTxUuid,
          orgId: effectiveOrgId,
          storeId: effectiveStoreId,
          operatorId: params.operatorId,
          operatorName: params.operatorName,
          workstationId: params.workstationId || CLIENT_INSTANCE_ID,
          originalTimestamp: taipeiOffsetIso(new Date(now)),
          saleId: effectiveServerSaleId,
          notifyOnly: true,
          payload: buildServerBody(true),
          attempts: 1,
          maxRetries: MAX_ATOMIC_RETRY_ATTEMPTS,
          syncState: 'cloud_confirmed_notify_pending',
          lastHttpStatus: serverHttpStatus,
          lastError: serverErrorMessage,
          createdAt: now,
          nextRetryAt: now + 3000
        }) as PendingAtomicSyncOp;
        const notifyQueueKey = getAtomicOpQueueKey(notifyOp);
        pendingAtomicOps.set(notifyQueueKey, notifyOp);
        await persistSinglePendingOpDurable(notifyOp);
        schedulePendingAtomicRetry();
      }
      return ok;
    });

    if (params.alreadyConfirmedUpstream) {
      const notifyOk = await notifyPromise;
      for (const k of [...Object.keys(cleanUpserts), ...Object.keys(cleanSnapshots), ...Object.keys(cleanDeletes)]) {
        markMirrorDocSuccess(k);
        cancelMergedRetry(k);
      }
      confirmedAtomicCount += 1;
      lastConfirmedSyncTimeValue = formatTaipeiTimeOnly(new Date());
      if (effectiveStoreId) storeLastConfirmedMap.set(effectiveStoreId, lastConfirmedSyncTimeValue);
      notifyStatus({
        status: 'synced',
        detailedState: !serverAttempted || notifyOk ? 'confirmed_synced' : 'cloud_confirmed_notify_pending',
        lastSyncTime: lastConfirmedSyncTimeValue
      });
      return {
        ok: true,
        outcome: !serverAttempted || notifyOk ? 'confirmed' : 'confirmed_notify_pending',
        detailedState: !serverAttempted || notifyOk ? 'confirmed_synced' : 'cloud_confirmed_notify_pending',
        opId: effectiveOpId,
        txUuid: effectiveTxUuid,
        version: serverCommittedVersion,
        committedStoreId: effectiveStoreId,
        firestoreConfirmed: true,
        serverConfirmed: notifyOk,
        notifyPending: serverAttempted && !notifyOk,
        httpStatus: serverHttpStatus,
        errorCode: notifyOk ? undefined : serverErrorCode,
        error: notifyOk ? undefined : serverErrorMessage
      };
    }

    void notifyPromise;
  } else {
    await invokeServerAtomicTx(false);
    if (serverTxSucceeded) {
      productOps = productOps.filter(o => o.id !== effectiveOpId);
      pendingAtomicOps.delete(effectiveQueueKey);
      conflictedAtomicOps.delete(effectiveQueueKey);
      await deleteSinglePendingOpDurable({
        orgId: effectiveOrgId,
        storeId: effectiveStoreId,
        opId: effectiveOpId
      });
      await deleteSingleConflictOpDurable({
        orgId: effectiveOrgId,
        storeId: effectiveStoreId,
        opId: effectiveOpId
      });
    } else if (atomicProductOp && productOps.includes(atomicProductOp)) {
      if (!firestoreTimedOut || isFirestoreQuotaExhausted()) {
        const opToRollback = atomicProductOp;
        productOps = productOps.filter(o => o !== opToRollback);
        const cur = cloudMergeBase[PRODUCTS_KEY];
        for (const l of opToRollback.local) {
          const k = String(l.id);
          const b = opToRollback.base.get(k);
          if (b) applyProductChange(cur, k, cloneCompactProduct(l), b);
          else cur?.delete(k);
        }
      } else {
        const opToRetry = atomicProductOp;
        setTimeout(() => {
          if (productOps.includes(opToRetry)) void commitProductOp(opToRetry);
        }, 5000);
      }
    }
  }

  // P0-01 / P0-02: 兩端皆未確認時的嚴格分類（絕不誤報 synced、絕不推進 lastSyncTime）
  if (!serverTxSucceeded && !firestoreSucceeded) {
    // 1. 400 / 404 / 409：資料或業務衝突 -> 依複合鍵原子搬移至衝突佇列並停止無限重試
    if (serverHttpStatus === 400 || serverHttpStatus === 404 || serverHttpStatus === 409) {
      pendingAtomicOps.delete(effectiveQueueKey);
      const conflictRec = normalizeForCompositeIndex({
        opId: effectiveOpId,
        txUuid: effectiveTxUuid,
        orgId: effectiveOrgId,
        storeId: effectiveStoreId,
        operatorId: params.operatorId,
        operatorName: params.operatorName,
        workstationId: params.workstationId || CLIENT_INSTANCE_ID,
        originalTimestamp: taipeiOffsetIso(new Date(now)),
        saleId: effectiveServerSaleId,
        httpStatus: serverHttpStatus,
        errorCode: serverErrorCode || `HTTP_${serverHttpStatus}`,
        error: serverErrorMessage || `交易衝突 (HTTP ${serverHttpStatus})`,
        payload: buildServerBody(false),
        createdAt: now
      }) as ConflictedAtomicSyncOp;
      conflictedAtomicOps.set(effectiveQueueKey, conflictRec);
      await persistSingleConflictOpDurable(conflictRec, true, {
        orgId: effectiveOrgId,
        storeId: effectiveStoreId,
        opId: effectiveOpId
      });
      notifyStatus({
        status: 'error',
        detailedState: queueStorageFailed ? 'local_storage_failed' : 'conflict_manual_review',
        errorMessage: `交易衝突需核對（${serverErrorCode || serverHttpStatus}）：${serverErrorMessage || '請依原單號查詢核對'}`
      });
      return {
        ok: false,
        outcome: queueStorageFailed ? 'error' : 'conflict',
        detailedState: queueStorageFailed ? 'local_storage_failed' : 'conflict_manual_review',
        opId: effectiveOpId,
        txUuid: effectiveTxUuid,
        firestoreConfirmed: false,
        serverConfirmed: false,
        httpStatus: serverHttpStatus,
        errorCode: queueStorageFailed ? 'QUEUE_STORAGE_FAILED' : serverErrorCode || `HTTP_${serverHttpStatus}`,
        error: queueStorageFailed ? storageWarning : serverErrorMessage || `交易衝突 (HTTP ${serverHttpStatus})`
      };
    }

    // 2. 503 / 5xx / 網路中斷 / 逾時 / 無效回條：依複合鍵與原 opId 排入待傳（回條不完整時標示「待核對」），禁止重產單號
    if (serverAttempted || firestoreTimedOut || serverNetworkOrTimeoutError) {
      const existingPending = pendingAtomicOps.get(effectiveQueueKey);
      const nextAttempts = (existingPending?.attempts || 0) + 1;
      const pendingRec = normalizeForCompositeIndex({
        opId: effectiveOpId,
        txUuid: existingPending?.txUuid || effectiveTxUuid,
        orgId: existingPending?.orgId || effectiveOrgId,
        storeId: existingPending?.storeId || effectiveStoreId,
        operatorId: existingPending?.operatorId || params.operatorId,
        operatorName: existingPending?.operatorName || params.operatorName,
        workstationId: existingPending?.workstationId || params.workstationId || CLIENT_INSTANCE_ID,
        originalTimestamp: existingPending?.originalTimestamp || taipeiOffsetIso(new Date(now)),
        saleId: effectiveServerSaleId,
        notifyOnly: false,
        payload: buildServerBody(false),
        attempts: nextAttempts,
        maxRetries: MAX_ATOMIC_RETRY_ATTEMPTS,
        syncState: 'local_saved_pending',
        lastHttpStatus: serverHttpStatus,
        lastError: serverErrorMessage || (firestoreTimedOut ? 'Firestore 寫入逾時' : '待核對：尚未確認同步'),
        createdAt: existingPending?.createdAt || now,
        nextRetryAt: now + Math.min(60000, 2000 * Math.pow(2, Math.min(nextAttempts, 5)))
      }) as PendingAtomicSyncOp;
      pendingAtomicOps.set(effectiveQueueKey, pendingRec);
      await persistSinglePendingOpDurable(pendingRec);
      schedulePendingAtomicRetry();
      const statusMsg =
        serverErrorCode === 'INVALID_COMMIT_RECEIPT'
          ? `待核對（${serverErrorCode}）：未取得完整成交回條，已保留原單號 [${effectiveServerSaleId || effectiveOpId}]，請先查主帳再決定是否重送`
          : `本機已存待同步（${serverErrorCode || serverHttpStatus || 'OFFLINE'}），系統將以原單號自動重試；請勿清除瀏覽器資料`;
      notifyStatus({
        status: 'error',
        detailedState: queueStorageFailed ? 'local_storage_failed' : 'local_saved_pending',
        errorMessage: statusMsg
      });
      return {
        ok: false,
        outcome: queueStorageFailed ? 'error' : 'queued_offline',
        detailedState: queueStorageFailed ? 'local_storage_failed' : 'local_saved_pending',
        opId: effectiveOpId,
        txUuid: pendingRec.txUuid,
        firestoreConfirmed: false,
        serverConfirmed: false,
        httpStatus: serverHttpStatus,
        errorCode: queueStorageFailed ? 'QUEUE_STORAGE_FAILED' : serverErrorCode || (firestoreTimedOut ? 'TIMEOUT' : 'UNCONFIRMED'),
        error: queueStorageFailed ? storageWarning : serverErrorMessage || '本機已存，待雲端確認同步'
      };
    }

    // 3. 無可用雲端通道
    notifyStatus({
      status: 'error',
      detailedState: 'sync_failed',
      errorMessage: '雲端同步通道未連線，本筆變更尚未確認寫入雲端'
    });
    return {
      ok: false,
      outcome: 'error',
      detailedState: 'sync_failed',
      opId: effectiveOpId,
      txUuid: effectiveTxUuid,
      firestoreConfirmed: false,
      serverConfirmed: false,
      errorCode: 'CLOUD_UNAVAILABLE',
      error: '雲端同步通道未連線'
    };
  }

  for (const k of [...Object.keys(cleanUpserts), ...Object.keys(cleanSnapshots), ...Object.keys(cleanDeletes)]) {
    markMirrorDocSuccess(k);
    cancelMergedRetry(k);
  }
  confirmedAtomicCount += 1;
  lastConfirmedSyncTimeValue = formatTaipeiTimeOnly(new Date());
  if (params.storeId) storeLastConfirmedMap.set(params.storeId, lastConfirmedSyncTimeValue);
  notifyStatus({
    status: 'synced',
    detailedState: 'confirmed_synced',
    lastSyncTime: lastConfirmedSyncTimeValue
  });

  return {
    ok: true,
    outcome: 'confirmed',
    detailedState: 'confirmed_synced',
    opId: effectiveOpId,
    txUuid: effectiveTxUuid,
    version: serverCommittedVersion,
    committedStoreId: params.storeId,
    firestoreConfirmed: firestoreSucceeded,
    serverConfirmed: serverTxSucceeded,
    httpStatus: serverHttpStatus,
    ...(serverNormalizedSync ? { normalizedSync: serverNormalizedSync } : {})
  };
}

/**
 * 立即且可 await 的雙引擎同步寫入 (Firestore + Cloud Run Server DB)
 */
export async function saveCloudDataImmediate<T>(
  docKey: string,
  payload: T,
  options?: { allowDestructiveReplace?: boolean; mergeFirestore?: boolean; removeKeys?: string[] }
): Promise<boolean> {
  for (const k of getMirrorDocKeys(docKey)) {
    if (pendingSaveTimers[k]) {
      clearTimeout(pendingSaveTimers[k]);
      delete pendingSaveTimers[k];
    }
  }
  // 帳號清單不可整份覆寫（全新瀏覽器的預設清單會蓋掉其他電腦改過的密碼與帳號）
  if (getPrimaryCanonicalDocKey(docKey) === ACCOUNTS_KEY && Array.isArray(payload) && !options?.allowDestructiveReplace) {
    return await saveAccountChanges(null, payload as any[]);
  }
  const attemptTimeStr = formatTaipeiTimeOnly();
  notifyStatus({ status: 'syncing', lastAttemptTime: attemptTimeStr });
  const now = Date.now();
  recordLocalWriteTimestamp(docKey, now);

  const cleanPayload = sanitizeForFirestore(compactSnapshotForFirestore(docKey, payload)) ?? [];
  const serverCleanPayload = sanitizeForFirestore(compactSnapshotForServer(docKey, payload)) ?? [];
  const isTombstoneDoc = docKey === 'deleted_product_ids' || docKey === 'scratch_deleted_product_ids_v1';
  if (isTombstoneDoc && Array.isArray(payload)) {
    recordKnownProductTombstones(payload as any[]);
  }
  const cappedFirestorePayload = Array.isArray(cleanPayload)
    ? isTombstoneDoc
      ? cleanPayload.slice(-1000)
      : cleanPayload.length > 400
      ? cleanPayload.slice(0, 400)
      : cleanPayload
    : cleanPayload;
  const docBody = sanitizeForFirestore({
    payload: cappedFirestorePayload,
    updatedAt: new Date(now).toISOString(),
    timestamp: now,
    clientId: CLIENT_INSTANCE_ID
  });

  const attemptedFirestore = !isFirestoreQuotaExhausted() && canUseFirestoreSdk();
  const attemptedServer = canUseBackendApi();
  let firestoreSaveSucceeded = false;
  let lastWriteError: any = null;

  // 1. 寫入 Google Cloud Firestore (同時寫入短鍵名與 v1 正規化鍵名，確保跨環境雙向即時監聽零漏接)
  const firestorePromise = (async () => {
    if (!attemptedFirestore) return;
    // 多台收銀機共用的單據/商品文檔：改用交易式三方合併，避免舊快照覆蓋其他台的寫入
    if ((!options?.allowDestructiveReplace || options.mergeFirestore) && Array.isArray(payload) && isMergeListDoc(docKey)) {
      await writeMirrorMerged(docKey, payload as any[], options?.removeKeys ? { removeKeys: options.removeKeys } : {});
      firestoreSaveSucceeded = !failingMirrorDocs.has(getPrimaryCanonicalDocKey(docKey));
      return;
    }
    const canonicalKey = getPrimaryCanonicalDocKey(docKey);
    if (canonicalKey === PRODUCTS_KEY && Array.isArray(payload)) {
      productOps = [];
      setProductCloud(payload as any[], productCloud?.rev || 0, now);
      rememberCloudBase(docKey, payload, 'firestore');
    }
    const currentDb = fsDb();
    const newArchiveChunks = new Map<string, any[]>();
    if (ARCHIVE_CANONICAL_KEYS.has(canonicalKey) && Array.isArray(payload)) {
      if (payload.length === 0) {
        // 明確整包取代（清空歸零）：一併清掉封存索引，並記下清空時間，其他台的舊單據才不會再寫回來
        Object.assign(docBody as any, { archives: [], removed: [], clearedAt: now });
      } else {
        // 保留超過 300 筆之封存分塊，絕不截斷遺失超過 400 筆的進貨或銷售流水
        const fullRows = sanitizeForFirestore(
          sortRowsNewestFirst(payload as any[]).map(it => compactItemForFirestore(canonicalKey, it))
        );
        const { main, chunks } = splitOverflow(canonicalKey, fullRows);
        const arcIds: string[] = [];
        chunks.forEach((rows, idx) => {
          const arcId = `${canonicalKey}__arc_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`;
          arcIds.push(arcId);
          newArchiveChunks.set(arcId, rows);
          archiveChunkCache.set(arcId, rows);
        });
        const nextRemoved = Array.from(
          new Set<string>([...(cloudListMeta[canonicalKey]?.removed || []), ...(options?.removeKeys || [])])
        ).slice(-REMOVED_KEYS_MAX);
        Object.assign(docBody as any, {
          payload: main,
          archives: arcIds,
          removed: nextRemoved,
          clearedAt: cloudListMeta[canonicalKey]?.clearedAt || 0
        });
      }
      cloudListMeta[canonicalKey] = readCloudListMeta(docBody);
      rememberCloudBase(docKey, payload, 'firestore');
    }
    try {
      const mirrorKeys = getMirrorDocKeys(docKey);
      if (mirrorKeys.length === 1 && newArchiveChunks.size === 0) {
        const docRef = doc(currentDb, CLOUD_COLLECTION, mirrorKeys[0]);
        await withFastTimeout(setDoc(docRef, docBody, { merge: true }), 4500);
      } else {
        const batch = writeBatch(currentDb);
        for (const [arcId, rows] of newArchiveChunks) {
          batch.set(doc(currentDb, CLOUD_COLLECTION, arcId), {
            payload: rows,
            updatedAt: new Date(now).toISOString(),
            timestamp: now,
            clientId: CLIENT_INSTANCE_ID
          });
        }
        for (const k of mirrorKeys) {
          batch.set(doc(currentDb, CLOUD_COLLECTION, k), docBody, { merge: true });
        }
        await withFastTimeout(batch.commit(), 4500);
      }
      firestoreSaveSucceeded = true;
      markMirrorDocSuccess(docKey);
    } catch (fsErr: any) {
      lastWriteError = fsErr;
      markMirrorDocFailure(docKey, fsErr);
      handleFirestoreError(fsErr);
    }
  })();

  // 2. 同步持久化至 Cloud Run Express 後端資料庫 (預設採用無損合併，僅在明確刪除/清空時設定 allowDestructiveReplace)
  let serverSaveSucceeded = false;
  const serverPromise = (async () => {
    if (!attemptedServer) return;
    try {
      const res = await fetchApiNoStore(`/api/sync/${docKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: serverCleanPayload,
          removeKeys: options?.removeKeys,
          clientId: CLIENT_INSTANCE_ID,
          timestamp: now,
          allowDestructiveReplace: Boolean(options?.allowDestructiveReplace)
        })
      });
      if (res.ok) {
        serverSaveSucceeded = true;
      } else {
        lastWriteError = new Error(`HTTP_${res.status}`);
      }
    } catch (srvErr) {
      lastWriteError = srvErr;
    }
  })();

  await Promise.allSettled([firestorePromise, serverPromise]);
  const confirmed = firestoreSaveSucceeded || serverSaveSucceeded;
  if (serverSaveSucceeded) {
    markMirrorDocSuccess(docKey);
    cancelMergedRetry(docKey);
  }

  const doneTimeStr = formatTaipeiTimeOnly();
  if (confirmed) {
    notifyStatus({
      status: 'synced',
      lastAttemptTime: doneTimeStr,
      lastSyncTime: doneTimeStr,
      lastSuccessTime: doneTimeStr
    });
    return true;
  }

  if (attemptedFirestore || attemptedServer) {
    markMirrorDocFailure(docKey, lastWriteError || new Error('CLOUD_WRITE_UNCONFIRMED'));
    notifyStatus({
      status: 'error',
      lastAttemptTime: doneTimeStr,
      errorMessage: '雲端寫入未獲伺服器確認，已保留本機資料並將自動重試。'
    });
  }
  return false;
}

const ACCOUNTS_KEY = 'scratch_accounts_v1';

/** 把「這次真正改過的帳號欄位」套到雲端最新清單；回傳 null 表示不需要寫入 */
export function applyAccountChanges(cloud: any[] | null | undefined, prev: any[] | null, next: any[]): any[] | null {
  if (!Array.isArray(cloud) || cloud.length === 0) return next;
  // 沒有比較基準（例如全新瀏覽器的預設清單）：雲端已有資料就不可覆寫
  if (!prev) return null;
  const sameAccount = (a: any, b: any) =>
    String(a?.id) === String(b?.id) ||
    (Boolean(a?.username) && String(a.username).toLowerCase() === String(b?.username || '').toLowerCase());
  let changed = false;
  let list = cloud.map(a => ({ ...a }));
  for (const n of next) {
    const was = prev.find(a => String(a?.id) === String(n?.id));
    const fields = Object.keys({ ...(was || {}), ...n }).filter(k => JSON.stringify(was?.[k]) !== JSON.stringify(n[k]));
    if (fields.length === 0) continue;
    const target = list.find(a => sameAccount(a, n));
    if (!target) {
      // 別台已刪除的帳號不因本機的小修改而復活；只有本機新增的帳號才加入
      if (!was) {
        list.push({ ...n });
        changed = true;
      }
      continue;
    }
    const cloudPwdMs = Date.parse(String(target.passwordUpdatedAt || '')) || 0;
    const nextPwdMs = Date.parse(String(n.passwordUpdatedAt || '')) || 0;
    const keepCloudPassword = cloudPwdMs > 0 && (!fields.includes('passwordUpdatedAt') || nextPwdMs < cloudPwdMs);
    for (const k of fields) {
      if (keepCloudPassword && (k === 'passwordHash' || k === 'passwordUpdatedAt' || k === 'mustChangePassword')) continue;
      if (n[k] === undefined) delete target[k];
      else target[k] = n[k];
      changed = true;
    }
  }
  for (const was of prev) {
    if (next.some(a => String(a?.id) === String(was?.id))) continue;
    const before = list.length;
    list = list.filter(a => String(a?.id) !== String(was?.id));
    if (list.length !== before) changed = true;
  }
  return changed ? list : null;
}

/**
 * 帳號清單專用寫入：以交易讀取雲端最新版，只套用本機改過的欄位，不整份覆寫。
 * prev 為 null 時只在雲端沒有帳號清單時建立。
 */
let accountSaveQueue: Promise<unknown> = Promise.resolve();
export function saveAccountChanges(prev: any[] | null, next: any[]): Promise<boolean> {
  const prevCopy = prev ? JSON.parse(JSON.stringify(prev)) : null;
  const nextCopy = JSON.parse(JSON.stringify(next));
  const job = accountSaveQueue.catch(() => false).then(() => commitAccountChanges(prevCopy, nextCopy, 0));
  accountSaveQueue = job.catch(() => false);
  return job;
}

async function commitAccountChanges(prev: any[] | null, next: any[], attempt: number): Promise<boolean> {
  if (!canUseFirestoreSdk() && !canUseBackendApi()) return false;
  const now = Date.now();
  if (canCommitMergedToFirestore()) {
    await acquireFsTxSlot();
    try {
      const txDb = fsDb();
      await withFastTimeout(
        runTransaction(txDb, async transaction => {
          const snap = await transaction.get(doc(txDb, CLOUD_COLLECTION, ACCOUNTS_KEY));
          const aliasSnap = snap.exists() ? null : await transaction.get(doc(txDb, CLOUD_COLLECTION, 'accounts'));
          const cloud = (snap.exists() ? snap.data()?.payload : aliasSnap?.exists() ? aliasSnap.data()?.payload : null) as any[] | null;
          const merged = applyAccountChanges(cloud, prev, next);
          if (!merged) return;
          const body = sanitizeForFirestore({
            payload: merged,
            updatedAt: new Date(now).toISOString(),
            timestamp: now,
            clientId: CLIENT_INSTANCE_ID
          });
          for (const k of getMirrorDocKeys(ACCOUNTS_KEY)) transaction.set(doc(txDb, CLOUD_COLLECTION, k), body, { merge: true });
        }),
        8000
      );
      markMirrorDocSuccess(ACCOUNTS_KEY);
      return true;
    } catch (err: any) {
      markMirrorDocFailure(ACCOUNTS_KEY, err);
      handleFirestoreError(err);
    } finally {
      releaseFsTxSlot();
    }
  }
  if (canUseBackendApi()) {
    try {
      const cur = await fetchApiNoStore(`/api/sync/${ACCOUNTS_KEY}`);
      if (cur.ok) {
        const body = await cur.json();
        const merged = applyAccountChanges(Array.isArray(body?.payload) ? body.payload : null, prev, next);
        if (!merged) {
          markMirrorDocSuccess(ACCOUNTS_KEY);
          return true;
        }
        const res = await fetchApiNoStore(`/api/sync/${ACCOUNTS_KEY}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payload: sanitizeForFirestore(merged), clientId: CLIENT_INSTANCE_ID, timestamp: now })
        });
        if (res.ok) {
          markMirrorDocSuccess(ACCOUNTS_KEY);
          return true;
        }
      }
      markMirrorDocFailure(ACCOUNTS_KEY, new Error(`HTTP_${cur.status}`));
    } catch (err) {
      markMirrorDocFailure(ACCOUNTS_KEY, err);
    }
  }
  // 兩條通道都失敗：稍後重送同一份差額（不做覆蓋式寫入）
  if (prev && attempt < 10) {
    setTimeout(() => {
      accountSaveQueue = accountSaveQueue.catch(() => false).then(() => commitAccountChanges(prev, next, attempt + 1)).catch(() => false);
    }, 10000);
  }
  return false;
}

/**
 * 將資料寫入雲端 (非阻塞防抖，適合高頻本地操作)
 */
const pendingSaveTimers: Record<string, any> = {};

export function saveCloudDataDebounced<T>(
  docKey: string,
  payload: T,
  delayMs: number = 250,
  options?: { allowDestructiveReplace?: boolean }
) {
  if (pendingSaveTimers[docKey]) {
    clearTimeout(pendingSaveTimers[docKey]);
  }

  notifyStatus({ status: 'syncing' });

  pendingSaveTimers[docKey] = setTimeout(async () => {
    delete pendingSaveTimers[docKey];
    try {
      await saveCloudDataImmediate(docKey, payload, options);
    } catch (err: any) {
      console.error(`[CloudSync] saveCloudData failed for ${docKey}:`, err);
      notifyStatus({ status: 'error', errorMessage: err?.message || '雲端儲存失敗' });
    }
  }, delayMs);
}

/**
 * 雙向即時監聽雲端與 Cloud Run 變更：
 * 1. 僅針對核心營運高頻文檔掛載 Firestore onSnapshot（大幅節省 50%+ 連線與讀取額度，冷備份/日誌改由同步與版本輪詢按需拉取）
 * 2. 支援動態斷路器重掛載：當 Firebase 升級或配額重置時，無需重整網頁自動恢復所有即時監聽
 * 3. 將原本 18 個獨立 2.5s HTTP 輪詢合併為單一共享 /api/sync/version 輕量輪詢器
 */
const REALTIME_SNAPSHOT_CANONICAL_KEYS = new Set<string>([
  'scratch_products_v1',
  'scratch_purchase_orders_v1',
  'scratch_transfers_v1',
  'scratch_sales_v1',
  'scratch_inventory_tx_v1',
  'scratch_sold_tickets_v1',
  'scratch_deleted_product_ids_v1',
  'scratch_shift_handovers_v1',
  'scratch_stock_adjustments_v1',
  'scratch_stocktake_v1',
  'scratch_accounts_v1'
]);

interface LiveDocListenerEntry {
  docKey: string;
  canonicalKey: string;
  onRemoteUpdate: (data: any) => void;
  firestoreUnsub: Unsubscribe | null;
  lastAppliedPollTimestamp: number;
  snapshotSeq?: number;
}

export interface CloudDeltaPushEvent {
  type: 'connected' | 'upsert' | 'delete' | 'atomic_transaction' | 'save' | 'batch_save';
  docKey?: string;
  canonicalKey?: string;
  docKeys?: string[];
  items?: any[];
  deletedIds?: string[];
  upserts?: Record<string, any>;
  deletes?: Record<string, string[]>;
  stockDeltas?: any[];
  updatedProducts?: any[];
  removeKeys?: string[];
  saleId?: string;
  version?: number;
  timestamp?: number;
  clientId?: string;
}

const activeLiveListeners = new Set<LiveDocListenerEntry>();
const cloudDeltaListeners = new Set<
  (event: CloudDeltaPushEvent) => boolean | void | Promise<boolean | void>
>();

let sharedServerEventSource: EventSource | null = null;
let sseReconnectTimer: any = null;

export function subscribeCloudDeltaEvents(
  listener: (event: CloudDeltaPushEvent) => boolean | void | Promise<boolean | void>
): Unsubscribe {
  cloudDeltaListeners.add(listener);
  ensureSharedServerSseConnected();
  return () => {
    cloudDeltaListeners.delete(listener);
    if (activeLiveListeners.size === 0 && cloudDeltaListeners.size === 0) {
      closeSharedServerSse();
    }
  };
}

function attachFirestoreSnapshotForEntry(entry: LiveDocListenerEntry): void {
  if (entry.firestoreUnsub) return;
  if (isFirestoreQuotaExhausted() || !canUseFirestoreSdk()) return;
  if (!REALTIME_SNAPSHOT_CANONICAL_KEYS.has(entry.canonicalKey)) return;

  const k = entry.canonicalKey;
  const fullPath = `${CLOUD_COLLECTION}/${k}`;
  try {
    const docRef = doc(fsDb(), CLOUD_COLLECTION, k);
    entry.firestoreUnsub = onSnapshot(
      docRef,
      (snap) => {
        if (!activeLiveListeners.has(entry) || !snap.exists()) return;
        if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) return;

        const data = snap.data();
        if (data?.payload === undefined) return;

        // 商品以版號判斷新舊（各台電腦時鐘可能不一致）
        const isProductsDoc = entry.canonicalKey === PRODUCTS_KEY;
        const productTs = parseRemoteDocTimestamp(data?.timestamp, data?.updatedAt);
        const newerByRev =
          isProductsDoc && data?.clientId !== CLIENT_INSTANCE_ID && Boolean(productCloud) && Number(data?.rev || 0) > productCloud!.rev;
        if (newerByRev || shouldApplyRemoteSnapshot(entry.docKey, data?.timestamp, data?.updatedAt, data?.clientId)) {
          const remoteTs = parseRemoteDocTimestamp(data?.timestamp, data?.updatedAt) || Date.now();
          const seq = (entry.snapshotSeq = (entry.snapshotSeq || 0) + 1);
          const apply = (fullPayload: any) => {
            try {
              entry.onRemoteUpdate(fullPayload);
              if (entry.canonicalKey === 'scratch_deleted_product_ids_v1' && Array.isArray(fullPayload)) {
                recordKnownProductTombstones(fullPayload);
              }
              recordLocalWriteTimestamp(entry.docKey, remoteTs);
              rememberCloudBase(entry.docKey, fullPayload, 'firestore');
              notifyStatus({
                status: 'synced',
                firestoreQuotaCircuitOpen: false,
                lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
              });
            } catch (applyErr: any) {
              notifyStatus({
                status: 'error',
                ...(isProductsDoc
                  ? { inventoryVerified: false, inventoryVerificationStatus: 'pending_verification' as const }
                  : {}),
                errorMessage: applyErr instanceof Error ? applyErr.message : '本機持久化失敗，尚未確認快照版本'
              });
            }
          };
          if (isProductsDoc && Array.isArray(data.payload)) {
            const remoteOps = Array.isArray(data?.ops) ? data.ops.map(String) : undefined;
            const prevCloud = productCloud;
            try {
              if (isNewerProductCloud(Number(data?.rev || 0), productTs)) {
                setProductCloud(data.payload, Number(data?.rev || 0), productTs, remoteOps);
              }
              if (rebaseLocalProducts()) {
                entry.onRemoteUpdate(productStore!.read());
                recordLocalWriteTimestamp(entry.docKey, remoteTs);
                notifyStatus({
                  status: 'synced',
                  firestoreQuotaCircuitOpen: false,
                  lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
                });
              } else {
                apply(data.payload);
              }
            } catch (prodApplyErr: any) {
              productCloud = prevCloud;
              notifyStatus({
                status: 'error',
                inventoryVerified: false,
                inventoryVerificationStatus: 'pending_verification',
                errorMessage: prodApplyErr instanceof Error ? prodApplyErr.message : '商品快照寫入本機失敗，標記待核對'
              });
            }
          } else if (!ARCHIVE_CANONICAL_KEYS.has(entry.canonicalKey)) {
            apply(data.payload);
          } else {
            // 封存單據可能要先下載；等待期間若有更新的快照就以新的為準
            const fetchComplete = async (delayMs: number): Promise<void> => {
              if (entry.snapshotSeq !== seq || !activeLiveListeners.has(entry)) return;
              try {
                const full = await expandCloudPayload(entry.docKey, data);
                if (entry.snapshotSeq === seq && activeLiveListeners.has(entry)) apply(full);
              } catch {
                if (entry.snapshotSeq !== seq || !activeLiveListeners.has(entry)) return;
                notifyStatus({ status: 'error', errorMessage: '歷史單據尚未載入完整，將自動重試。' });
                setTimeout(() => void fetchComplete(Math.min(delayMs * 2, 60000)), delayMs);
              }
            };
            void fetchComplete(4000);
          }
        } else if (ARCHIVE_CANONICAL_KEYS.has(entry.canonicalKey) && data?.clientId !== CLIENT_INSTANCE_ID) {
          // 時間戳較舊（各台時鐘不同或本機剛寫入）的快照仍可能含有本機沒有的單據：只補缺漏，不覆蓋既有內容
          void expandCloudPayload(entry.docKey, data).then((full: any[]) => {
            const rows = new Map<string, any>();
            for (const it of full || []) {
              const k = mergeItemKey(entry.canonicalKey, it);
              if (k) rows.set(k, it);
            }
            for (const fn of mergedResultListeners) {
              try { fn(entry.canonicalKey, rows, new Map()); } catch {}
            }
          }).catch(err => console.warn('歷史單據補讀失敗', err?.message));
        }
      },
      (err) => {
        if (entry.firestoreUnsub) {
          try {
            entry.firestoreUnsub();
          } catch {}
          entry.firestoreUnsub = null;
        }
        handleFirestoreError(err, OperationType.GET, fullPath, false);
        if (!isQuotaError(err)) {
          console.warn(`[CloudSync] Firestore onSnapshot warning for ${k}:`, err?.message);
        }
      }
    );
  } catch (initErr: any) {
    handleFirestoreError(initErr, OperationType.GET, fullPath, false);
    if (!isQuotaError(initErr)) {
      console.warn(`[CloudSync] Failed to attach Firestore onSnapshot for ${k}:`, initErr);
    }
  }
}

function detachAllActiveFirestoreSnapshots(): void {
  for (const entry of activeLiveListeners) {
    if (entry.firestoreUnsub) {
      try {
        entry.firestoreUnsub();
      } catch {}
      entry.firestoreUnsub = null;
    }
  }
}

function reattachAllRegisteredFirestoreSnapshots(): void {
  if (isFirestoreQuotaExhausted() || !canUseFirestoreSdk()) return;
  for (const entry of activeLiveListeners) {
    attachFirestoreSnapshotForEntry(entry);
  }
}

function closeSharedServerSse(): void {
  if (sseReconnectTimer) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (sharedServerEventSource) {
    try {
      sharedServerEventSource.close();
    } catch {}
    sharedServerEventSource = null;
  }
}

async function pullSingleServerDocOnPush(entry: LiveDocListenerEntry, eventTs: number): Promise<boolean> {
  if (!activeLiveListeners.has(entry) || entry.firestoreUnsub || !canUseBackendApi()) return true;
  if (eventTs > 0 && eventTs <= entry.lastAppliedPollTimestamp) return true;
  try {
    const docRes = await fetchApiNoStore(`/api/sync/${entry.docKey}`);
    const docCt = docRes.headers?.get('content-type') || '';
    if (!docRes.ok || !docCt.includes('application/json')) return false;
    const docJson = await docRes.json();
    if (!docJson.exists || docJson.payload === undefined) return true;
    const remoteTs = parseRemoteDocTimestamp(docJson.timestamp, docJson.updatedAt || docJson.lastUpdated);
    const isUninitializedEmpty =
      Array.isArray(docJson.payload) &&
      docJson.payload.length === 0 &&
      remoteTs <= 0 &&
      getLocalWriteTimestamp(entry.docKey) > 0;
    if (isUninitializedEmpty) return true;
    if (!activeLiveListeners.has(entry) || entry.firestoreUnsub) return true;
    if (!shouldApplyRemoteSnapshot(entry.docKey, remoteTs || eventTs, docJson.updatedAt, docJson.clientId)) {
      entry.lastAppliedPollTimestamp = Math.max(entry.lastAppliedPollTimestamp, remoteTs || eventTs);
      return true;
    }
    // 先完成本機持久化與索引更新 (onRemoteUpdate)，成功後才確認時間戳與回報 synced
    entry.onRemoteUpdate(docJson.payload);
    if (entry.canonicalKey === 'scratch_deleted_product_ids_v1' && Array.isArray(docJson.payload)) {
      recordKnownProductTombstones(docJson.payload);
    }
    if (!canCommitMergedToFirestore()) rememberCloudBase(entry.docKey, docJson.payload, 'server');
    entry.lastAppliedPollTimestamp = Math.max(entry.lastAppliedPollTimestamp, remoteTs || eventTs);
    notifyStatus({
      status: 'synced',
      lastSyncTime: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
    });
    return true;
  } catch (err: any) {
    notifyStatus({
      status: 'error',
      ...(entry.canonicalKey === PRODUCTS_KEY
        ? { inventoryVerified: false, inventoryVerificationStatus: 'pending_verification' as const }
        : {}),
      errorMessage: err instanceof Error ? err.message : '推播補拉套用本機失敗'
    });
    return false;
  }
}

let activeSseScope: { storeId?: string; role?: string } = {};
let lastReceivedSseEventSeq = 0;
let lastSeenSseEventSeq = 0; // 代表已成功持久化並套用至本機與索引的確認序號
const seenSseEventIds = new Set<string>();
const lastAppliedSseVersionByCol = new Map<string, number>();

export function resetSseEventGuardsForTest(): void {
  seenSseEventIds.clear();
  lastAppliedSseVersionByCol.clear();
  lastReceivedSseEventSeq = 0;
  lastSeenSseEventSeq = 0;
}

export function getSseEventGuardDiagnostics(): {
  lastReceivedSseEventSeq: number;
  lastConfirmedSseEventSeq: number;
} {
  return {
    lastReceivedSseEventSeq,
    lastConfirmedSseEventSeq: lastSeenSseEventSeq
  };
}

/**
 * 預先檢查 SSE 事件是否為未處理的新事件（不提前確認序號，待本機落盤與索引更新成功後再呼叫 confirmSseEventApplied）
 */
export function canAcceptSseEvent(evt: {
  eventId?: string;
  eventSeq?: number;
  version?: number;
  canonicalKey?: string;
  docKey?: string;
  type?: string;
}): boolean {
  if (!evt || typeof evt !== 'object') return false;
  if (evt.eventId && seenSseEventIds.has(evt.eventId)) return false;
  if (evt.type === 'resync_required') return true;
  const col = evt.canonicalKey || evt.docKey || (evt.type === 'atomic_transaction' ? '__atomic__' : '');
  if (col && typeof evt.version === 'number' && Number.isFinite(evt.version)) {
    const prev = lastAppliedSseVersionByCol.get(col) ?? -1;
    if (evt.version < prev) return false;
  }
  return true;
}

/**
 * 僅在本機持久化與掃碼索引更新均成功後，才正式確認 SSE eventId、版本與推播序號
 */
export function confirmSseEventApplied(evt: {
  eventId?: string;
  eventSeq?: number;
  version?: number;
  canonicalKey?: string;
  docKey?: string;
  type?: string;
}): void {
  if (!evt || typeof evt !== 'object') return;
  if (evt.eventId) {
    seenSseEventIds.add(evt.eventId);
    if (seenSseEventIds.size > 1000) {
      const oldest = seenSseEventIds.values().next().value;
      if (oldest) seenSseEventIds.delete(oldest);
    }
  }
  if (typeof evt.eventSeq === 'number' && evt.eventSeq > lastSeenSseEventSeq) {
    lastSeenSseEventSeq = evt.eventSeq;
  }
  if (evt.type === 'resync_required') return;
  const col = evt.canonicalKey || evt.docKey || (evt.type === 'atomic_transaction' ? '__atomic__' : '');
  if (col && typeof evt.version === 'number' && Number.isFinite(evt.version)) {
    const prev = lastAppliedSseVersionByCol.get(col) ?? -1;
    if (evt.version >= prev) {
      lastAppliedSseVersionByCol.set(col, evt.version);
    }
  }
}

/**
 * P0-05: 評估推播事件是否應套用（相容既有單元測試呼叫，支援 deferConfirm 待本機落盤後再確認）
 */
export function shouldAcceptSseEvent(
  evt: {
    eventId?: string;
    eventSeq?: number;
    version?: number;
    canonicalKey?: string;
    docKey?: string;
    type?: string;
  },
  options?: { deferConfirm?: boolean }
): boolean {
  if (!canAcceptSseEvent(evt)) return false;
  if (!options?.deferConfirm) {
    confirmSseEventApplied(evt);
  }
  return true;
}

export function setActiveSseScope(scope: { storeId?: string; role?: string }): void {
  const prevStore = activeSseScope.storeId;
  const prevRole = activeSseScope.role;
  activeSseScope = { ...scope };
  if (sharedServerEventSource && (prevStore !== scope.storeId || prevRole !== scope.role)) {
    closeSharedServerSse();
    ensureSharedServerSseConnected();
  }
}

/**
 * 以 SSE (`/api/sync/events`) 即時推播取代原本 4000ms `setInterval` 輪詢：
 * - 訂閱時帶入店別、角色、驗證憑證與最後「已成功套用確認」序號 (`sinceVersion`)
 * - 推播序號與 eventId 僅在本機持久化與索引更新成功後才確認
 */
function ensureSharedServerSseConnected(): void {
  if (sharedServerEventSource) return;
  if (activeLiveListeners.size === 0 && cloudDeltaListeners.size === 0) return;
  if (typeof EventSource === 'undefined' || !canUseBackendApi() || isVitestEnv() || !inMemoryServerAuthToken) return;

  try {
    const query = new URLSearchParams();
    query.set('clientId', CLIENT_INSTANCE_ID);
    if (activeSseScope.storeId) query.set('storeId', activeSseScope.storeId);
    if (activeSseScope.role) query.set('role', activeSseScope.role);
    if (lastSeenSseEventSeq > 0) query.set('sinceVersion', String(lastSeenSseEventSeq));
    if (inMemoryServerAuthToken) query.set('token', inMemoryServerAuthToken);

    const es = new EventSource(`/api/sync/events?${query.toString()}`);
    sharedServerEventSource = es;

    es.onmessage = (msg) => {
      if (!msg?.data) return;
      let evt: CloudDeltaPushEvent & { eventId?: string; eventSeq?: number; latestEventSeq?: number };
      try {
        evt = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (!evt) return;
      if (typeof evt.eventSeq === 'number' && evt.eventSeq > lastReceivedSseEventSeq) {
        lastReceivedSseEventSeq = evt.eventSeq;
      }
      if (evt.type === 'connected') {
        if (typeof evt.latestEventSeq === 'number') {
          lastReceivedSseEventSeq = Math.max(lastReceivedSseEventSeq, evt.latestEventSeq);
          if (lastSeenSseEventSeq === 0) {
            lastSeenSseEventSeq = evt.latestEventSeq;
          }
        }
        return;
      }
      if (!shouldAcceptSseEvent(evt, { deferConfirm: true })) return;

      if ((evt as any).type === 'resync_required') {
        const nowTs = Date.now();
        const tasks: Promise<boolean>[] = [];
        for (const entry of Array.from(activeLiveListeners)) {
          if (!entry.firestoreUnsub) {
            tasks.push(pullSingleServerDocOnPush(entry, nowTs));
          }
        }
        void Promise.all(tasks).then((outcomes) => {
          if (outcomes.every(Boolean)) {
            confirmSseEventApplied(evt);
            if (typeof evt.latestEventSeq === 'number') {
              lastSeenSseEventSeq = Math.max(lastSeenSseEventSeq, evt.latestEventSeq);
            }
          }
        });
        return;
      }

      if (evt.clientId && evt.clientId === CLIENT_INSTANCE_ID) {
        confirmSseEventApplied(evt);
        return;
      }

      const deltaPromises: Promise<boolean>[] = [];
      for (const listener of cloudDeltaListeners) {
        deltaPromises.push(
          Promise.resolve()
            .then(() => listener(evt))
            .then((outcome) => outcome !== false)
            .catch(() => false)
        );
      }

      const touchedCanonicals = new Set<string>();
      if (evt.canonicalKey) touchedCanonicals.add(evt.canonicalKey);
      if (evt.docKey) touchedCanonicals.add(getPrimaryCanonicalDocKey(evt.docKey));
      if (Array.isArray(evt.docKeys)) {
        for (const k of evt.docKeys) touchedCanonicals.add(getPrimaryCanonicalDocKey(k));
      }
      if (evt.upserts && typeof evt.upserts === 'object') {
        for (const k of Object.keys(evt.upserts)) touchedCanonicals.add(getPrimaryCanonicalDocKey(k));
      }
      if (evt.deletes && typeof evt.deletes === 'object') {
        for (const k of Object.keys(evt.deletes)) touchedCanonicals.add(getPrimaryCanonicalDocKey(k));
      }
      if (Array.isArray(evt.stockDeltas) && evt.stockDeltas.length > 0) {
        touchedCanonicals.add(PRODUCTS_KEY);
      }

      const evtTs = Number(evt.timestamp || Date.now());
      const pullPromises: Promise<boolean>[] = [];
      for (const entry of Array.from(activeLiveListeners)) {
        if (entry.firestoreUnsub) continue;
        if (touchedCanonicals.has(entry.canonicalKey)) {
          pullPromises.push(pullSingleServerDocOnPush(entry, evtTs));
        }
      }
      const allConfirmTasks = [...deltaPromises, ...pullPromises];
      if (allConfirmTasks.length === 0) {
        confirmSseEventApplied(evt);
      } else {
        void Promise.all(allConfirmTasks).then((outcomes) => {
          if (outcomes.every(Boolean)) {
            confirmSseEventApplied(evt);
          }
        });
      }
    };

    es.onerror = () => {
      closeSharedServerSse();
      if (activeLiveListeners.size > 0 || cloudDeltaListeners.size > 0) {
        sseReconnectTimer = setTimeout(() => {
          sseReconnectTimer = null;
          if (!isFirestoreQuotaExhausted() && canUseFirestoreSdk()) {
            reattachAllRegisteredFirestoreSnapshots();
          }
          ensureSharedServerSseConnected();
        }, 5000);
      }
    };
  } catch {
    sharedServerEventSource = null;
  }
}

// 模組載入即註冊離線佇列恢復生命週期（確保重啟／重載後即使沒有新交易亦自動補送）
if (!isVitestEnv()) {
  initializeOfflineSyncLifecycle();
}

export function listenCloudData<T>(
  docKey: string,
  onRemoteUpdate: (data: T) => void
): Unsubscribe {
  const entry: LiveDocListenerEntry = {
    docKey,
    canonicalKey: getPrimaryCanonicalDocKey(docKey),
    onRemoteUpdate,
    firestoreUnsub: null,
    lastAppliedPollTimestamp: 0
  };
  activeLiveListeners.add(entry);
  attachFirestoreSnapshotForEntry(entry);
  ensureSharedServerSseConnected();

  return () => {
    activeLiveListeners.delete(entry);
    if (entry.firestoreUnsub) {
      try {
        entry.firestoreUnsub();
      } catch {}
      entry.firestoreUnsub = null;
    }
    if (activeLiveListeners.size === 0 && cloudDeltaListeners.size === 0) {
      closeSharedServerSse();
    }
  };
}

// 應用程式啟動時自動驗證升級後的 Firestore 連線，若已恢復正常立即解除任何歷史殘留配額斷路器
if (canUseFirestoreSdk()) {
  void probeAndRecoverFirestoreConnection();
}

/**
 * 基於 Firestore runTransaction 的跨門市原子庫存扣減與銷售寫入
 * 確保無 Express 後端時，多門市同時結帳仍具備 ACID 等級讀取、非負庫存檢核與扣減保護，避免 Lost Update。
 */
let localTransactionQueue: Promise<any> = Promise.resolve();

export interface FirestoreSaleTransactionInput {
  storeId: StoreId;
  deductions: Array<{
    productId: string;
    quantity: number;
    saleUnit: 'BOOK' | 'TICKET';
  }>;
  saleRecord: ScratchSale;
  txRecords: InventoryTransaction[];
  getLocalProductsSnapshot?: () => ScratchProduct[];
  commitLocalSnapshot?: (updatedProducts: ScratchProduct[]) => void;
}

export async function executeFirestoreSaleTransaction(
  input: FirestoreSaleTransactionInput
): Promise<{ ok: boolean; updatedProducts: ScratchProduct[] }> {
  const { storeId, deductions, saleRecord, txRecords, getLocalProductsSnapshot, commitLocalSnapshot } = input;
  const now = Date.now();

  const applyDeductionsAndValidate = (products: ScratchProduct[]): ScratchProduct[] => {
    const cloned: ScratchProduct[] = JSON.parse(JSON.stringify(products || []));
    for (const d of deductions) {
      const idx = cloned.findIndex(p => p.id === d.productId);
      if (idx === -1) {
        throw new Error(`找不到刮刮樂產品 (${d.productId})`);
      }
      const p = cloned[idx];
      const stockKey =
        storeId === 'HQ'
          ? 'stockHQ'
          : storeId === 'BRANCH_A'
          ? 'stockBranchA'
          : storeId === 'BRANCH_B'
          ? 'stockBranchB'
          : 'stockBranchC';

      const currentStock = p[stockKey] || { books: 0, looseTickets: 0 };
      let books = Number((currentStock as any).books ?? (currentStock as any).fullBooks ?? 0);
      let looseTickets = Number(currentStock.looseTickets || 0);
      const ticketsPerBook = Math.max(1, Number(p.ticketsPerBook || 100));

      if (d.saleUnit === 'BOOK') {
        if (books < d.quantity) {
          throw new Error(`【${p.name}】整本庫存不足（剩餘 ${books} 本，欲售出 ${d.quantity} 本）`);
        }
        books -= d.quantity;
      } else {
        const totalAvailableTickets = books * ticketsPerBook + looseTickets;
        if (totalAvailableTickets < d.quantity) {
          throw new Error(`【${p.name}】散張與整本可拆庫存不足（共剩 ${totalAvailableTickets} 張，欲售出 ${d.quantity} 張）`);
        }
        let remainingToDeduct = d.quantity;
        if (looseTickets >= remainingToDeduct) {
          looseTickets -= remainingToDeduct;
          remainingToDeduct = 0;
        } else {
          remainingToDeduct -= looseTickets;
          looseTickets = 0;
          const booksToOpen = Math.ceil(remainingToDeduct / ticketsPerBook);
          books -= booksToOpen;
          looseTickets = booksToOpen * ticketsPerBook - remainingToDeduct;
        }
      }

      if (books < 0 || looseTickets < 0) {
        throw new Error(`【${p.name}】庫存扣減後不可為負數`);
      }

      p[stockKey] = { books, looseTickets };
      let totalCurrentTickets = 0;
      for (const sk of PRODUCT_STOCK_KEYS) {
        const bucket = (p as any)[sk];
        if (!bucket) continue;
        totalCurrentTickets +=
          Math.max(0, Number(bucket.books ?? bucket.fullBooks ?? 0)) * ticketsPerBook +
          Math.max(0, Number(bucket.looseTickets ?? 0));
      }
      p.currentStock = totalCurrentTickets;
    }
    return cloned;
  };

  // 若啟用 Firestore 原生連線且未觸發配額斷路器，優先執行 Firestore runTransaction
  if (!isFirestoreQuotaExhausted() && canUseFirestoreSdk()) {
    try {
      const txDb = fsDb();
      const updatedProducts = await withFastTimeout(
        runTransaction(txDb, async (transaction) => {
          const productsMirrorRef = doc(txDb, CLOUD_COLLECTION, 'scratch_products_v1');
          const productsShortRef = doc(txDb, CLOUD_COLLECTION, 'products');
          const snap = await transaction.get(productsMirrorRef);
          const shortSnap = !snap.exists() ? await transaction.get(productsShortRef) : null;
          const remoteProducts: ScratchProduct[] =
            snap.exists() && Array.isArray(snap.data()?.payload)
              ? (snap.data()?.payload as ScratchProduct[])
              : shortSnap && shortSnap.exists() && Array.isArray(shortSnap.data()?.payload)
              ? (shortSnap.data()?.payload as ScratchProduct[])
              : getLocalProductsSnapshot
              ? getLocalProductsSnapshot()
              : [];

          const nextProducts = applyDeductionsAndValidate(remoteProducts);
          const nowTaipeiIso = taipeiOffsetIso(new Date(now));
          const mirrorPayload = sanitizeForFirestore({
            payload: compactSnapshotForFirestore('products', nextProducts),
            updatedAt: nowTaipeiIso,
            timestamp: now,
            clientId: CLIENT_INSTANCE_ID
          });

          transaction.set(productsMirrorRef, mirrorPayload, { merge: true });
          transaction.set(productsShortRef, mirrorPayload, { merge: true });

          const scopedSaleReplicaId = buildStoreScopedReplicaFirestoreDocId(
            'scratch_sales_v1',
            String(saleRecord.id),
            saleRecord.storeId
          );
          const saleDocRef = doc(txDb, 'scratch_sales_v1', scopedSaleReplicaId);
          transaction.set(
            saleDocRef,
            sanitizeForFirestore({
              ...saleRecord,
              _updatedAt: nowTaipeiIso,
              _clientId: CLIENT_INSTANCE_ID
            }),
            { merge: true }
          );

          for (const txItem of txRecords) {
            const scopedTxReplicaId = buildStoreScopedReplicaFirestoreDocId(
              'scratch_inventory_tx_v1',
              String(txItem.id),
              txItem.storeId
            );
            const txDocRef = doc(txDb, 'scratch_inventory_tx_v1', scopedTxReplicaId);
            transaction.set(
              txDocRef,
              sanitizeForFirestore({
                ...txItem,
                _updatedAt: nowTaipeiIso,
                _clientId: CLIENT_INSTANCE_ID
              }),
              { merge: true }
            );
          }

          return nextProducts;
        }),
        4500
      );

      if (commitLocalSnapshot) {
        commitLocalSnapshot(updatedProducts);
      }
      recordLocalWriteTimestamp('scratch_products_v1', now);
      recordLocalWriteTimestamp('scratch_sales_v1', now);
      recordLocalWriteTimestamp('scratch_inventory_tx_v1', now);
      return { ok: true, updatedProducts };
    } catch (err: any) {
      if (err?.message?.includes('庫存不足') || err?.message?.includes('不可為負數') || err?.message?.includes('找不到刮刮樂產品')) {
        throw err;
      }
      handleFirestoreError(err);
    }
  }

  // 本機佇列原子鎖備援 (確保離線或測試環境下多筆並發結帳依序原子檢核扣減，絕不發生 Lost Update)
  const runSerialized = localTransactionQueue.then(async () => {
    const baseProducts = getLocalProductsSnapshot ? getLocalProductsSnapshot() : [];
    const nextProducts = applyDeductionsAndValidate(baseProducts);
    if (commitLocalSnapshot) {
      commitLocalSnapshot(nextProducts);
    }
    return { ok: true, updatedProducts: nextProducts };
  });

  localTransactionQueue = runSerialized.catch(() => {});
  return runSerialized;
}


// ============================================================================
// 多台收銀機同時寫入保護：Firestore 交易式「三方合併」(remote / base / local)
// ----------------------------------------------------------------------------
// 舊做法是把本機整包陣列 (products / sales / sold_tickets …) 直接 set 到雲端鏡像文檔，
// 多台 POS 同時結帳時，後寫入者會用「舊快照」覆蓋前一台的扣庫與銷售單 (Lost Update)。
// 新做法：在 runTransaction 內讀取雲端最新版本，只把「本機相對於上次同步版本 (base) 的差異」
// 套用上去 —— 庫存以 +/- 差額合併、單據以 id 聯集合併，雲端有衝突時交易自動重試。
// ============================================================================

const MERGE_LIST_CANONICAL_KEYS = new Set<string>([
  'scratch_products_v1',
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
const PRODUCT_STOCK_KEYS = ['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC'] as const;
const STORE_TO_STOCK_KEY: Record<string, string> = {
  HQ: 'stockHQ',
  BRANCH_A: 'stockBranchA',
  BRANCH_B: 'stockBranchB',
  BRANCH_C: 'stockBranchC'
};

export function isMergeListDoc(docKey: string): boolean {
  return MERGE_LIST_CANONICAL_KEYS.has(getPrimaryCanonicalDocKey(docKey));
}

const STORE_SCOPED_CLIENT_CANONICAL_KEYS = new Set([
  'scratch_sales_v1',
  'scratch_inventory_tx_v1',
  'scratch_shift_handovers_v1',
  'scratch_stock_adjustments_v1',
  'scratch_stocktake_v1'
]);

function mergeItemKey(canonical: string, item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (canonical === 'scratch_sold_tickets_v1') {
    const serial = String(item.serial || item.ticketSerial || '');
    return serial ? `${serial}::${item.saleId || item.saleNo || ''}` : String(item.id || '');
  }
  if (STORE_SCOPED_CLIENT_CANONICAL_KEYS.has(canonical) && item.id !== undefined && item.id !== null) {
    const st = String(item.storeId || item.targetStore || '').trim();
    return st ? `${st}::${String(item.id)}` : String(item.id);
  }
  return item.id !== undefined && item.id !== null ? String(item.id) : '';
}

function itemTimeMs(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  const raw = item.timestamp || item.soldAt || item.saleDate || item.receivedAt || item.createdAt || item.orderDate || item.updatedAt;
  if (typeof raw === 'number') return raw;
  const ms = Date.parse(String(raw || '').replace(' ', 'T'));
  return Number.isFinite(ms) ? ms : 0;
}

const stableJson = (v: any) => JSON.stringify(v === undefined ? null : v);

/** 每台終端記住「上次與雲端對齊的版本」(base)，用來算出本機真正改了什麼 */
const cloudMergeBase: Record<string, Map<string, any>> = {};
/** 記錄 cloudMergeBase 來源，避免離線/配額斷路期間從本地伺服器記下的 base 在恢復 Firestore 時誤將舊雲端鏡像當成刪除差額 */
const cloudMergeBaseSource: Record<string, 'firestore' | 'server'> = {};
/** 已知明確刪除的商品墓碑 ID（防止未列入墓碑的新增商品在三方合併時被舊鏡像誤刪） */
const knownProductTombstones = new Set<string>();
function recordKnownProductTombstones(ids: any[]): void {
  for (const raw of ids || []) {
    const k = String(raw || '').trim();
    if (k) knownProductTombstones.add(k);
  }
}
/** 交易逾時但可能已經寫入時，下一次寫入改用不含差額的保守合併，避免重複扣庫 */
const cloudMergeBaseUncertain: Record<string, boolean> = {};

export function rememberCloudBase(docKey: string, payload: any, source: 'firestore' | 'server' = 'firestore'): void {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (!MERGE_LIST_CANONICAL_KEYS.has(canonical) || !Array.isArray(payload)) return;
  const map = new Map<string, any>();
  for (const it of payload) {
    const k = mergeItemKey(canonical, it);
    if (k) map.set(k, JSON.parse(JSON.stringify(compactItemForFirestore(canonical, it))));
  }
  if (canonical === PRODUCTS_KEY && source === 'firestore' && cloudMergeBaseSource[canonical] !== 'firestore') {
    for (const id of map.keys()) for (const sk of PRODUCT_STOCK_KEYS) freshBaseStockKeys.add(`${id}|${sk}`);
  }
  cloudMergeBase[canonical] = map;
  cloudMergeBaseSource[canonical] = source;
  cloudMergeBaseUncertain[canonical] = false;
}

// ----------------------------------------------------------------------------
// 商品庫存對齊 (rebase)：本機商品清單永遠 = 雲端最新版 + 尚未送達雲端的變更
//   cloudMergeBase = 雲端最新版 + 已送出但還沒確認的變更；本機與它的差 = 還沒送出的變更
// 別台的快照或本機提交結果到達時，都只重新套用差額，不再整包覆蓋，庫存才不會跳動。
// ----------------------------------------------------------------------------
const PRODUCTS_KEY = 'scratch_products_v1';
export interface ProductStore {
  read: () => any[] | null;
  write: (list: any[]) => void;
  /** 離線結帳待傳佇列中的商品變更 */
  externalOps: () => Array<{ id: string; base: any[]; local: any[] }>;
}
interface ProductOp {
  id: string;
  base: Map<string, any>;
  local: any[];
  removeKeys: string[];
}
let productStore: ProductStore | null = null;
let productCloud: { rev: number; ts: number; map: Map<string, any> } | null = null;
let productOps: ProductOp[] = [];
const committedExternalOps = new Set<string>();
const PRODUCT_OPS_HISTORY_MAX = 300;

export function registerProductStore(store: ProductStore): void {
  productStore = store;
}

const cloneCompactProduct = (it: any) => JSON.parse(JSON.stringify(compactItemForFirestore(PRODUCTS_KEY, it)));
const toProductMap = (list: any[]): Map<string, any> => {
  const m = new Map<string, any>();
  for (const it of list || []) if (it?.id) m.set(String(it.id), cloneCompactProduct(it));
  return m;
};

function isNewerProductCloud(rev: number, ts: number): boolean {
  return !productCloud || rev > productCloud.rev || (rev === productCloud.rev && ts >= productCloud.ts);
}

function setProductCloud(list: any[], rev: number, ts: number, committedOps?: string[]): void {
  productCloud = { rev, ts, map: toProductMap(list) };
  if (Array.isArray(committedOps) && committedOps.length > 0 && productOps.length > 0) {
    const committedSet = new Set(committedOps.map(String));
    productOps = productOps.filter(o => !committedSet.has(o.id));
  }
  // 雲端庫存已經變動（可能別台已校正過或有新交易）：舊的校正作廢，避免重複套用
  for (const [key, fix] of stockFixes) {
    if (!isStockFixApplicable(productCloud.map.get(fix.id), fix)) stockFixes.delete(key);
  }
}

// ----------------------------------------------------------------------------
// 庫存自動校正 (依流水帳推算)：不是進貨也不是銷售，不可當成差額累加到雲端，
// 否則每台電腦各校正一次就會累加好幾倍。只有雲端仍是當時看到的舊值時，才改成校正後的值，而且只改一次。
// ----------------------------------------------------------------------------
interface StockFix {
  id: string;
  sk: string;
  from: { books: number; looseTickets: number };
  to: { books: number; looseTickets: number };
}
const stockFixes = new Map<string, StockFix>();
/** 剛（重新）開啟網頁、第一次取得雲端版本的商品：本機與雲端的庫存差異來源不明，不可直接當成新進貨累加 */
const freshBaseStockKeys = new Set<string>();
const stockPair = (p: any, sk: string) => ({
  books: Number(p?.[sk]?.books ?? p?.[sk]?.fullBooks ?? 0),
  looseTickets: Number(p?.[sk]?.looseTickets ?? 0)
});
const isSameStock = (a: { books: number; looseTickets: number }, b: { books: number; looseTickets: number }) =>
  a.books === b.books && a.looseTickets === b.looseTickets;

function isStockFixApplicable(cloudProduct: any, fix: StockFix): boolean {
  return Boolean(cloudProduct) && isSameStock(stockPair(cloudProduct, fix.sk), fix.from);
}

/** 回傳套用校正後的清單（不修改原物件） */
function applyStockFixes(list: any[]): any[] {
  if (stockFixes.size === 0) return list;
  return list.map(p => {
    let out = p;
    for (const fix of stockFixes.values()) {
      if (String(p?.id) === fix.id && isStockFixApplicable(p, fix)) {
        out = { ...out, [fix.sk]: { ...(out[fix.sk] || {}), ...fix.to } };
      }
    }
    return out;
  });
}

/**
 * 登記依流水帳推算出的庫存校正。
 * expected：流水帳推算的庫存（本機目前顯示值）。只在沒有尚未送達的商品變更時登記，避免把還在路上的交易算兩次。
 */
export function registerLedgerStockFixes(
  before: any[],
  expected: Array<{ id: string; sk: string; books: number; looseTickets: number; changed: boolean }>
): void {
  const base = cloudMergeBase[PRODUCTS_KEY];
  if (!productCloud || !base || cloudMergeBaseSource[PRODUCTS_KEY] !== 'firestore') return;
  if (productOps.length > 0 || (productStore?.externalOps() || []).some(op => !committedExternalOps.has(op.id))) return;
  const beforeMap = new Map((before || []).filter(p => p?.id).map(p => [String(p.id), p]));
  for (const e of expected) {
    const cloudItem = productCloud.map.get(e.id);
    const baseItem = base.get(e.id);
    if (!cloudItem || !baseItem || !beforeMap.has(e.id)) continue;
    // 本機原本就等於流水帳時，只處理剛開啟網頁、差異來源不明的情況；平常的差異是正常交易，照常送出
    const isFresh = freshBaseStockKeys.delete(`${e.id}|${e.sk}`);
    if (!e.changed && !isFresh) continue;
    const to = { books: e.books, looseTickets: e.looseTickets };
    const from = stockPair(cloudItem, e.sk);
    if (isSameStock(from, to)) stockFixes.delete(`${e.id}|${e.sk}`);
    else stockFixes.set(`${e.id}|${e.sk}`, { id: e.id, sk: e.sk, from, to });
    // 本機與 base 一起前進：校正值不會再被視為「本機新增的進貨或銷售」
    base.set(e.id, { ...baseItem, [e.sk]: { ...(baseItem[e.sk] || {}), ...to } });
  }
}

function applyProductChange(view: Map<string, any>, k: string, b: any, l: any): void {
  const v = view.get(k);
  if (b && v) {
    const cl = cloneCompactProduct(l);
    if (stableJson(cl) !== stableJson(b)) view.set(k, cloneCompactProduct(threeWayMergeProduct(v, b, cl, [])));
  } else if (!b) {
    if (!v || (Date.parse(String(l.updatedAt || '')) || 0) >= (Date.parse(String(v.updatedAt || '')) || 0)) view.set(k, cloneCompactProduct(l));
  }
}

/** 以目前所知的雲端最新版重算本機商品清單；回傳 false 表示尚未具備對齊條件 */
function rebaseLocalProducts(): boolean {
  const local = productStore?.read();
  const oldBase = cloudMergeBase[PRODUCTS_KEY];
  if (!productStore || !productCloud || !local || !oldBase || cloudMergeBaseSource[PRODUCTS_KEY] !== 'firestore') return false;
  const pendingRemoved = new Set<string>();
  const view = new Map(applyStockFixes(Array.from(productCloud.map.values())).map(p => [String(p.id), p] as [string, any]));
  for (const op of productOps) {
    for (const l of op.local) applyProductChange(view, String(l.id), op.base.get(String(l.id)), l);
    for (const k of op.removeKeys) {
      view.delete(k);
      pendingRemoved.add(k);
    }
  }
  const external = productStore.externalOps();
  const queuedIds = new Set(external.map(op => op.id));
  for (const id of committedExternalOps) {
    if (!queuedIds.has(id)) committedExternalOps.delete(id);
  }
  for (const op of external) {
    if (committedExternalOps.has(op.id)) continue;
    const base = toProductMap(op.base);
    for (const l of op.local) applyProductChange(view, String(l.id), base.get(String(l.id)), l);
  }
  const next: any[] = [];
  const seen = new Set<string>();
  for (const item of local) {
    const k = String(item?.id || '');
    if (!k) { next.push(item); continue; }
    seen.add(k);
    if (knownProductTombstones.has(k) || pendingRemoved.has(k)) continue;
    const v = view.get(k);
    const b = oldBase.get(k);
    if (v && b) next.push({ ...item, ...threeWayMergeProduct(v, b, item, []) });
    else if (v) next.push((Date.parse(String(item.updatedAt || '')) || 0) > (Date.parse(String(v.updatedAt || '')) || 0) ? item : { ...item, ...v });
    else next.push(item);
  }
  for (const [k, v] of view) {
    if (!seen.has(k) && !oldBase.has(k) && !knownProductTombstones.has(k) && !pendingRemoved.has(k)) {
      next.push(JSON.parse(JSON.stringify(v)));
    }
  }
  cloudMergeBase[PRODUCTS_KEY] = view;
  cloudMergeBaseSource[PRODUCTS_KEY] = 'firestore';
  if (JSON.stringify(next) !== JSON.stringify(local)) productStore.write(next);
  return true;
}

/** 結帳離線成交：變更已交給待傳佇列，base 以同樣的差額前進 */
export function advanceProductBaseByDelta(base: any[], local: any[]): void {
  if (!cloudMergeBase[PRODUCTS_KEY]) {
    cloudMergeBase[PRODUCTS_KEY] = new Map();
    cloudMergeBaseSource[PRODUCTS_KEY] = 'firestore';
  }
  const b = toProductMap(base);
  for (const l of local) {
    const k = String(l.id);
    if (!cloudMergeBase[PRODUCTS_KEY].has(k)) cloudMergeBase[PRODUCTS_KEY].set(k, cloneCompactProduct(l));
    else applyProductChange(cloudMergeBase[PRODUCTS_KEY], k, b.get(k), l);
  }
}

async function commitProductOp(op: ProductOp): Promise<boolean> {
  const prev = implicitCommitQueue[PRODUCTS_KEY];
  const job = (async () => {
    if (prev) await prev.catch(() => {});
    if (!productOps.includes(op)) return;
    await commitMergedDocsToFirestore([
      { docKey: PRODUCTS_KEY, local: op.local, removeKeys: op.removeKeys, capturedBase: op.base, opId: op.id }
    ]);
  })();
  implicitCommitQueue[PRODUCTS_KEY] = job;
  try {
    await job;
    return true;
  } catch (err: any) {
    handleFirestoreError(err);
    if (!isFirestoreQuotaExhausted()) {
      // 交易以 op.id 冪等，逾時後重送不會重複套用
      setTimeout(() => { if (productOps.includes(op)) void commitProductOp(op); }, 5000);
      return false;
    }
    // 配額用盡：把這次變更退回「尚未送出」，下次儲存時再送
    productOps = productOps.filter(o => o !== op);
    const cur = cloudMergeBase[PRODUCTS_KEY];
    for (const l of op.local) {
      const k = String(l.id);
      const b = op.base.get(k);
      if (b) applyProductChange(cur, k, cloneCompactProduct(l), b);
      else cur?.delete(k);
    }
    return false;
  }
}

function enqueueProductOp(payload: any[], removeKeys: string[], customOpId?: string): Promise<boolean> {
  const local: any[] = JSON.parse(JSON.stringify(productStore?.read() || payload));
  const hasFirestoreBase = cloudMergeBaseSource[PRODUCTS_KEY] === 'firestore' && Boolean(cloudMergeBase[PRODUCTS_KEY]);
  const base = hasFirestoreBase ? new Map(cloudMergeBase[PRODUCTS_KEY]!) : new Map();
  if (removeKeys.length > 0) recordKnownProductTombstones(removeKeys);
  const op: ProductOp = {
    id: customOpId || `${CLIENT_INSTANCE_ID}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    base,
    local,
    removeKeys
  };
  productOps.push(op);
  cloudMergeBase[PRODUCTS_KEY] = toProductMap(local);
  cloudMergeBaseSource[PRODUCTS_KEY] = 'firestore';
  return commitProductOp(op);
}

/** 讓 api 層可以把「先記住的本機變更」併入 base（例如離線結帳已排入待傳佇列時） */
export function advanceCloudBaseItems(docKey: string, items: any[]): void {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (!MERGE_LIST_CANONICAL_KEYS.has(canonical) || !Array.isArray(items)) return;
  if (!cloudMergeBase[canonical]) cloudMergeBase[canonical] = new Map();
  const map = cloudMergeBase[canonical];
  for (const it of items) {
    const k = mergeItemKey(canonical, it);
    if (k) map.set(k, JSON.parse(JSON.stringify(compactItemForFirestore(canonical, it))));
  }
}

export function getCloudBaseItem(docKey: string, key: string): any {
  return cloudMergeBase[getPrimaryCanonicalDocKey(docKey)]?.get(key);
}

/**
 * 提交成功後通知 api 層：只回傳「本機這次送出的 key」在雲端合併後的結果（null = 雲端已刪除），
 * 讓本機與 base 同步前進；其他 key 不動，保持「本機 = base + 尚未送出的變更」。
 */
export type MergedResultListener = (
  canonicalDocKey: string,
  mergedByKey: Map<string, any | null>,
  localUsedByKey: Map<string, any>
) => void;
export function getMergeItemKey(docKey: string, item: any): string {
  return mergeItemKey(getPrimaryCanonicalDocKey(docKey), item);
}
const mergedResultListeners = new Set<MergedResultListener>();
export function onCloudMergedResult(listener: MergedResultListener): () => void {
  mergedResultListeners.add(listener);
  return () => mergedResultListeners.delete(listener);
}

function normalizeStockAfterDelta(stock: any, tpb: number) {
  let books = Number(stock?.books ?? stock?.fullBooks ?? 0);
  let loose = Number(stock?.looseTickets ?? 0);
  if (loose < 0) {
    const open = Math.ceil(-loose / tpb);
    books -= open;
    loose += open * tpb;
  }
  return { books, loose };
}

function mergeBookInventory(r: any, b: any, l: any): any {
  const stores = new Set<string>([
    ...Object.keys(r || {}),
    ...Object.keys(b || {}),
    ...Object.keys(l || {})
  ]);
  if (stores.size === 0) return r ?? l;
  const out: Record<string, any[]> = {};
  for (const st of stores) {
    const rl: any[] = Array.isArray(r?.[st]) ? r[st] : [];
    const bl: any[] = Array.isArray(b?.[st]) ? b[st] : [];
    const ll: any[] = Array.isArray(l?.[st]) ? l[st] : [];
    const key = (x: any) => String(x?.bookSerial || x?.id || '');
    const bMap = new Map(bl.map(x => [key(x), x]));
    const lMap = new Map(ll.map(x => [key(x), x]));
    const result: any[] = [];
    const seen = new Set<string>();
    for (const rb of rl) {
      const k = key(rb);
      seen.add(k);
      if (!k) { result.push(rb); continue; }
      const inBase = bMap.has(k);
      const inLocal = lMap.has(k);
      if (inBase && !inLocal) continue; // 本機已移除
      if (inLocal && (!inBase || stableJson(compactBook(lMap.get(k))) !== stableJson(compactBook(bMap.get(k))))) {
        result.push(lMap.get(k));
      } else {
        result.push(rb);
      }
    }
    for (const lb of ll) {
      const k = key(lb);
      if (!k || seen.has(k)) continue;
      if (bMap.has(k)) continue; // 雲端已移除，尊重雲端
      result.push(lb);
    }
    out[st] = result;
  }
  return out;
}

function compactBook(x: any) {
  if (!x || typeof x !== 'object') return x;
  const { ticketBarcodes: _omit, ...rest } = x;
  return rest;
}

export function threeWayMergeProduct(r: any, b: any, l: any, conflicts: string[]): any {
  const cl = compactItemForFirestore('scratch_products_v1', l);
  const out: any = { ...r };
  const fields = new Set<string>([...Object.keys(cl || {}), ...Object.keys(b || {})]);
  for (const f of fields) {
    if (
      (PRODUCT_STOCK_KEYS as readonly string[]).includes(f) ||
      f === 'currentStock' ||
      f === 'openedBooksCount' ||
      f === 'activeBookInventory' ||
      f === 'updatedAt'
    ) continue;
    if (stableJson(cl?.[f]) !== stableJson(b?.[f])) out[f] = l?.[f];
  }
  const tpb = Math.max(1, Number(l?.ticketsPerBook || r?.ticketsPerBook || 100));
  for (const sk of PRODUCT_STOCK_KEYS) {
    const lb = Number(l?.[sk]?.books ?? l?.[sk]?.fullBooks ?? 0);
    const ll = Number(l?.[sk]?.looseTickets ?? 0);
    const bb = Number(b?.[sk]?.books ?? b?.[sk]?.fullBooks ?? 0);
    const bl = Number(b?.[sk]?.looseTickets ?? 0);
    const dBooks = lb - bb;
    const dLoose = ll - bl;
    if (dBooks === 0 && dLoose === 0) continue;
    const rs = r?.[sk] || { books: 0, looseTickets: 0 };
    const next = normalizeStockAfterDelta(
      { books: Number(rs.books ?? rs.fullBooks ?? 0) + dBooks, looseTickets: Number(rs.looseTickets ?? 0) + dLoose },
      tpb
    );
    if (next.books < 0) {
      conflicts.push(`【${r?.name || l?.name || r?.id}】雲端庫存不足（其他收銀台已先售出），本次需要 ${-(dBooks * tpb + dLoose)} 張`);
      next.books = 0;
      next.loose = Math.max(0, next.loose);
    }
    out[sk] = { ...rs, books: next.books, looseTickets: next.loose };
  }
  const dOpened = Number(l?.openedBooksCount || 0) - Number(b?.openedBooksCount || 0);
  if (dOpened !== 0) out.openedBooksCount = Math.max(0, Number(r?.openedBooksCount || 0) + dOpened);
  if (l?.activeBookInventory || b?.activeBookInventory || r?.activeBookInventory) {
    out.activeBookInventory = mergeBookInventory(r?.activeBookInventory, b?.activeBookInventory, l?.activeBookInventory);
  }
  // 永遠依合併後各門市庫存重算全門市總張數 currentStock，防止售出或跨機合併後產生殘留舊值
  let totalCurrentTickets = 0;
  for (const sk of PRODUCT_STOCK_KEYS) {
    const bucket = out?.[sk];
    if (!bucket) continue;
    totalCurrentTickets +=
      Math.max(0, Number(bucket.books ?? bucket.fullBooks ?? 0)) * tpb +
      Math.max(0, Number(bucket.looseTickets ?? 0));
  }
  out.currentStock = totalCurrentTickets;
  const ts = [r?.updatedAt, l?.updatedAt].filter(Boolean).sort();
  if (ts.length) out.updatedAt = ts[ts.length - 1];
  return out;
}

// ----------------------------------------------------------------------------
// 單據封存 (Archive Chunks)
// 主鏡像文檔只放最新單據（每次結帳都要重寫，必須維持小）；超過上限的舊單據移到獨立封存文檔，
// 讀取時再合併回來，不再直接截掉。刪除只認明確的刪除標記 (removed) 與清空時間 (clearedAt)，
// 「雲端看不到」不再等於「已刪除」。
// ----------------------------------------------------------------------------
const ARCHIVE_CANONICAL_KEYS = new Set<string>([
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
const MAIN_DOC_MAX_ROWS = 300;
const MAIN_DOC_KEEP_ROWS = 220;
const ARCHIVE_CHUNK_MAX_ROWS = 300;
const CLOUD_DOC_MAX_BYTES = 380 * 1024;
/** 還原到各台電腦的單據上限（提高至 20000 筆避免歷史進貨流水遭銷售筆數擠掉）；更舊的仍保留在雲端封存 */
const EXPANDED_MAX_ROWS = 20000;
const REMOVED_KEYS_MAX = 3000;

interface CloudListMeta {
  archives: string[];
  removed: Set<string>;
  clearedAt: number;
}
const cloudListMeta: Record<string, CloudListMeta> = {};
/** 封存文檔寫入後不再修改，可永久快取 */
const archiveChunkCache = new Map<string, any[]>();

function readCloudListMeta(data: any): CloudListMeta {
  return {
    archives: Array.isArray(data?.archives) ? data.archives.map(String) : [],
    removed: new Set<string>(Array.isArray(data?.removed) ? data.removed.map(String) : []),
    clearedAt: Number(data?.clearedAt || 0)
  };
}

/** 與清空時間比較用：無時區的時間視為台灣時間；只有日期的視為當天結束，避免誤刪清空後當天新建的單據 */
function clearCompareTimeMs(item: any): number {
  const raw = String(
    item?.timestamp || item?.soldAt || item?.saleDate || item?.receivedAt || item?.createdAt || item?.updatedAt || item?.handoverTime || item?.orderDate || ''
  ).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return Date.parse(`${raw}T23:59:59+08:00`) || 0;
  const iso = raw.replace(' ', 'T');
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}+08:00`) || 0;
}

function isRemovedByMeta(canonical: string, item: any, meta?: CloudListMeta): boolean {
  if (!meta) return false;
  if (meta.removed.size > 0 && meta.removed.has(mergeItemKey(canonical, item))) return true;
  if (meta.clearedAt > 0) {
    const t = clearCompareTimeMs(item);
    if (t > 0 && t <= meta.clearedAt) return true;
  }
  return false;
}

/** 這筆單據是否已在雲端被明確刪除或清空（供 api 層合併本機資料時過濾，避免已刪除的單據復活） */
export function isCloudRecordRemoved(docKey: string, item: any): boolean {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (!ARCHIVE_CANONICAL_KEYS.has(canonical)) return false;
  return isRemovedByMeta(canonical, item, cloudListMeta[canonical]);
}

function sortRowsNewestFirst(rows: any[]): any[] {
  if (!rows.some(x => itemTimeMs(x) > 0)) return rows;
  return rows
    .map((x, i) => ({ x, i, t: itemTimeMs(x) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map(e => e.x);
}

const utf8Bytes = (v: any): number => new TextEncoder().encode(JSON.stringify(v) || '').length;

const MUST_KEEP_LEDGER_TYPES = new Set(['PURCHASE_IN', 'RETURN_OUT', 'STOCKTAKE_ADJ', 'TRANSFER_IN', 'TRANSFER_OUT']);

function unionMainWithArchives(canonical: string, main: any[], meta: CloudListMeta): any[] {
  const map = new Map<string, any>();
  const keyless: any[] = [];
  for (const id of meta.archives) {
    for (const it of archiveChunkCache.get(id) || []) {
      const k = mergeItemKey(canonical, it);
      if (k) map.set(k, it);
    }
  }
  const mainKeys = new Set<string>();
  for (const it of main) {
    const k = mergeItemKey(canonical, it);
    if (!k) { keyless.push(it); continue; }
    mainKeys.add(k);
    map.set(k, it);
  }
  let rows = sortRowsNewestFirst([...map.values(), ...keyless].filter(it => !isRemovedByMeta(canonical, it, meta)));
  if (rows.length > EXPANDED_MAX_ROWS) {
    let quota = EXPANDED_MAX_ROWS;
    rows = rows.filter(it => {
      if (canonical === 'scratch_inventory_tx_v1' && MUST_KEEP_LEDGER_TYPES.has(String(it?.type || ''))) {
        return true;
      }
      return quota-- > 0 || mainKeys.has(mergeItemKey(canonical, it));
    });
  }
  return rows;
}

async function loadArchiveChunks(ids: string[]): Promise<void> {
  const missing = ids.filter(id => !archiveChunkCache.has(id));
  await Promise.all(
    missing.map(async id => {
      const s: any = await withFastTimeout(getDoc(doc(fsDb(), CLOUD_COLLECTION, id)), 8000);
      const payload = s && s.exists() ? s.data()?.payload : undefined;
      if (!Array.isArray(payload)) throw new Error('Incomplete archive: ' + id);
      archiveChunkCache.set(id, payload);
    })
  );
}

/** 把主鏡像文檔還原為完整清單（含封存、扣除已刪除）；封存讀取失敗時先用主文檔，本機既有單據不會因此被刪 */
async function expandCloudPayload(docKey: string, data: any): Promise<any> {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (!ARCHIVE_CANONICAL_KEYS.has(canonical) || !Array.isArray(data?.payload)) return data?.payload;
  const meta = readCloudListMeta(data);
  await loadArchiveChunks(meta.archives);
  cloudListMeta[canonical] = meta;
  return unionMainWithArchives(canonical, data.payload, meta);
}

/** 主文檔超過上限時，把最舊的單據切成封存文檔 */
function splitOverflow(canonical: string, compactRows: any[]): { main: any[]; chunks: any[][] } {
  const sizes = compactRows.map(utf8Bytes);
  let total = sizes.reduce((a, b) => a + b, 0);
  if (compactRows.length <= MAIN_DOC_MAX_ROWS && total <= CLOUD_DOC_MAX_BYTES) return { main: compactRows, chunks: [] };
  let keep = compactRows.length;
  while (keep > 1 && (keep > MAIN_DOC_KEEP_ROWS || total > CLOUD_DOC_MAX_BYTES * 0.75)) {
    keep--;
    total -= sizes[keep];
  }
  const chunks: any[][] = [];
  let cur: any[] = [];
  let curBytes = 0;
  for (let i = compactRows.length - 1; i >= keep; i--) {
    if (cur.length > 0 && (cur.length >= ARCHIVE_CHUNK_MAX_ROWS || curBytes + sizes[i] > CLOUD_DOC_MAX_BYTES)) {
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

/** 本機單據若與封存版本相同（或只是封存之前的舊版），就不必再放回主文檔 */
function dropRowsAlreadyArchived(canonical: string, rows: any[], remoteMain: any[], baseMap: Map<string, any> | null, meta: CloudListMeta): any[] {
  if (meta.archives.length === 0) return rows;
  const versions = new Map<string, Set<string>>();
  for (const id of meta.archives) {
    for (const it of archiveChunkCache.get(id) || []) {
      const k = mergeItemKey(canonical, it);
      if (!k) continue;
      if (!versions.has(k)) versions.set(k, new Set());
      versions.get(k)!.add(canonicalJson(it));
    }
  }
  const mainKeys = new Set(remoteMain.map(it => mergeItemKey(canonical, it)));
  return rows.filter(it => {
    const k = mergeItemKey(canonical, it);
    if (!k || mainKeys.has(k) || !versions.has(k)) return true;
    const j = canonicalJson(sanitizeForFirestore(compactItemForFirestore(canonical, it)));
    if (versions.get(k)!.has(j)) return false;
    const b = baseMap?.get(k);
    return !(b && canonicalJson(sanitizeForFirestore(b)) === j);
  });
}

/** 與欄位順序無關的比對字串（Firestore 讀回的欄位順序可能不同） */
function canonicalJson(v: any): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().filter(k => x[k] !== undefined && x[k] !== null).map(k => [k, x[k]]))
      : x
  );
}

export interface MergeListOptions {
  /** 明確指定 base（例如結帳前的本機商品快照）；未指定則使用記憶的 base */
  base?: any[] | null;
  /** 只新增/覆寫 local 中的項目，不視缺漏為刪除（單據追加用） */
  addOnly?: boolean;
  /** 明確要從雲端移除的 key */
  removeKeys?: string[];
}

export function mergeListThreeWay(
  docKey: string,
  remote: any[],
  local: any[],
  opts: MergeListOptions & { baseMap?: Map<string, any> | null; tombstones?: Set<string>; meta?: CloudListMeta },
  conflicts: string[]
): any[] {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  const isProducts = canonical === 'scratch_products_v1';
  const baseMap: Map<string, any> | null = opts.baseMap ?? null;
  const remoteArr = Array.isArray(remote) ? remote : [];
  const localArr = Array.isArray(local) ? local : [];
  const remoteMap = new Map<string, any>();
  for (const it of remoteArr) {
    const k = mergeItemKey(canonical, it);
    if (k) remoteMap.set(k, it);
  }
  const removeSet = new Set(opts.removeKeys || []);
  const tomb = opts.tombstones || new Set<string>();
  const result: any[] = [];
  const localKeys = new Set<string>();

  for (const l of localArr) {
    const k = mergeItemKey(canonical, l);
    if (!k) { result.push(l); continue; }
    if (localKeys.has(k)) continue;
    localKeys.add(k);
    if (removeSet.has(k) || (isProducts && tomb.has(k)) || isRemovedByMeta(canonical, l, opts.meta)) continue;
    const r = remoteMap.get(k);
    const b = baseMap?.get(k);
    if (!r) {
      // 商品與單據刪除只認明確墓碑 (tombstones / removeKeys / removed / clearedAt)，防止舊鏡像把剛新增的商品或單據誤刪
      result.push(l);
      continue;
    }
    if (isProducts) {
      if (b) {
        result.push(threeWayMergeProduct(r, b, l, conflicts));
      } else {
        const rTs = Date.parse(String(r.updatedAt || '')) || 0;
        const lTs = Date.parse(String(l.updatedAt || '')) || 0;
        result.push(lTs >= rTs ? l : r);
      }
    } else if (canonical === 'scratch_sold_tickets_v1' && r.status !== l.status && (r.status === 'SOLD' || l.status === 'SOLD')) {
      // 作廢／再進貨解鎖是單向變更，不可被其他台的舊 SOLD 紀錄蓋回去
      result.push(r.status === 'SOLD' ? l : r);
    } else if (canonical === 'scratch_sales_v1' && r.status !== l.status && (r.status === 'voided' || l.status === 'voided')) {
      // 銷售單作廢是單向變更：任一方已作廢就保留作廢版本，不可被其他台尚未收到作廢的舊「已完成」資料蓋回去
      result.push(r.status === 'voided' ? r : l);
    } else if (!b || stableJson(compactItemForFirestore(canonical, l)) !== stableJson(b)) {
      result.push(l);
    } else {
      result.push(r);
    }
  }

  for (const r of remoteArr) {
    const k = mergeItemKey(canonical, r);
    if (!k) { result.push(r); continue; }
    if (localKeys.has(k) || removeSet.has(k) || (isProducts && tomb.has(k)) || isRemovedByMeta(canonical, r, opts.meta)) continue;
    if (isProducts && !opts.addOnly && baseMap?.has(k)) continue; // 本機已刪除
    result.push(r);
  }

  if (!isProducts) {
    const hasTime = result.some(x => itemTimeMs(x) > 0);
    if (hasTime) {
      return result
        .map((x, i) => ({ x, i, t: itemTimeMs(x) }))
        .sort((a, b2) => (b2.t - a.t) || (a.i - b2.i))
        .map(e => e.x);
    }
  }
  return result;
}

export interface MergedCommitEntry extends MergeListOptions {
  docKey: string;
  local: any[];
  /** 排隊當下的 base 快照（writeMirrorMerged 使用），避免等待期間 base 前進造成差額算錯 */
  capturedBase?: Map<string, any> | null;
  /** 商品寫入的唯一編號（冪等） */
  opId?: string;
}
const waitingImplicitCommits = new Set<{ canonical: string; entry: MergedCommitEntry }>();
const implicitCommitQueue: Record<string, Promise<unknown>> = {};

export class CloudMergeConflictError extends Error {
  conflicts: string[];
  constructor(conflicts: string[]) {
    super(conflicts.join('；'));
    this.name = 'CloudMergeConflictError';
    this.conflicts = conflicts;
  }
}

export function canCommitMergedToFirestore(): boolean {
  return !isFirestoreQuotaExhausted() && canUseFirestoreSdk();
}

/**
 * 以單一 Firestore 交易讀取→合併→寫回多個鏡像文檔。
 * - strict: 有庫存衝突 / 重複售票時整筆不寫入並拋出 CloudMergeConflictError
 * - idempotencySaleId: 雲端銷售單已存在此 id 時視為已提交（避免逾時重送造成重複扣庫）
 */
// 限制單一客戶端實例同時進行的 Firestore 交易數，防止啟動同步瞬間 10+ 筆交易塞爆單一長輪詢通道導致誤報逾時
// 嚴格序列化單一客戶端實例的 Firestore 交易（MAX = 1），徹底杜絕長輪詢通道並發重疊觸發 SDK 斷言錯誤 (ID: b815)
const MAX_CONCURRENT_FS_TRANSACTIONS = 1;
let activeFsTransactions = 0;
const fsTxWaiters: Array<() => void> = [];

async function acquireFsTxSlot(): Promise<void> {
  if (activeFsTransactions < MAX_CONCURRENT_FS_TRANSACTIONS) {
    activeFsTransactions++;
    return;
  }
  await new Promise<void>(resolve => fsTxWaiters.push(resolve));
  activeFsTransactions++;
}

function releaseFsTxSlot(): void {
  activeFsTransactions = Math.max(0, activeFsTransactions - 1);
  const next = fsTxWaiters.shift();
  if (next) next();
}

export async function commitMergedDocsToFirestore(
  entries: MergedCommitEntry[],
  options?: { strict?: boolean; idempotencySaleId?: string; soldTicketSerials?: string[]; knownSoldTicketKeys?: string[]; timeoutMs?: number }
): Promise<{ ok: true; merged: Record<string, any[]>; alreadyCommitted?: boolean; conflicts: string[] }> {
  await acquireFsTxSlot();
  let timer: any;
  const canonicalOf = (k: string) => getPrimaryCanonicalDocKey(k);
  try {
    // 時間戳取「實際寫入（交易該次嘗試）」的時間，讓較晚完成的交易一定帶較新的時間戳，其他收銀台才會套用
    let now = Date.now();
    const needTombstones = entries.some(e => canonicalOf(e.docKey) === 'scratch_products_v1');
    const needSales = Boolean(options?.idempotencySaleId);
    const needSold = Boolean(options?.strict && options?.soldTicketSerials && options.soldTicketSerials.length > 0);
    const knownSoldKeys = new Set<string>(options?.knownSoldTicketKeys || []);

    // 先在交易外預載已知封存分塊，縮短 Firestore 交易鎖定時間並降低多收銀台競爭重試
    const preloadArchiveIds = new Set<string>();
    for (const e of entries) {
      const c = canonicalOf(e.docKey);
      for (const id of cloudListMeta[c]?.archives || []) preloadArchiveIds.add(id);
    }
    if (needSales) for (const id of cloudListMeta['scratch_sales_v1']?.archives || []) preloadArchiveIds.add(id);
    if (needSold) for (const id of cloudListMeta['scratch_sold_tickets_v1']?.archives || []) preloadArchiveIds.add(id);
    if (preloadArchiveIds.size > 0) {
      await loadArchiveChunks(Array.from(preloadArchiveIds)).catch(() => {});
    }

    const executeTxOnCurrentDb = () => {
      const txDb = fsDb();
      return runTransaction(txDb, async (transaction) => {
        const normalizedProductWrites: Array<[string, Record<string, any>]> = [];
        const readKeys = new Set<string>(entries.map(e => canonicalOf(e.docKey)));
        if (needTombstones) readKeys.add('scratch_deleted_product_ids_v1');
        if (needSales) readKeys.add('scratch_sales_v1');
        if (needSold) readKeys.add('scratch_sold_tickets_v1');
        const remote: Record<string, any[]> = {};
        const metas: Record<string, CloudListMeta> = {};
        let productRev = 0;
        let productOpIds: string[] = [];
        for (const k of readKeys) {
          const snap = await transaction.get(doc(txDb, CLOUD_COLLECTION, k));
          const data = snap.exists() ? snap.data() : undefined;
          remote[k] = Array.isArray(data?.payload) ? data!.payload : [];
          if (ARCHIVE_CANONICAL_KEYS.has(k)) metas[k] = readCloudListMeta(data);
          if (k === PRODUCTS_KEY) {
            productRev = Number(data?.rev || 0);
            productOpIds = Array.isArray(data?.ops) ? data!.ops.map(String) : [];
          }
        }
        // 重要：交易內嚴禁呼叫非交易式 getDoc（在部分瀏覽器環境會造成鎖定死結），一律使用 transaction.get 並於任何寫入前完成讀取
        const txLoadedChunks = new Map<string, any[]>();
        const uncachedArchiveIds: string[] = [];
        for (const meta of Object.values(metas)) {
          for (const arcId of meta.archives) {
            if (!archiveChunkCache.has(arcId) && !uncachedArchiveIds.includes(arcId) && uncachedArchiveIds.length < 15) {
              uncachedArchiveIds.push(arcId);
            }
          }
        }
        for (const arcId of uncachedArchiveIds) {
          const arcSnap = await transaction.get(doc(txDb, CLOUD_COLLECTION, arcId));
          const arcPayload = arcSnap && arcSnap.exists() ? arcSnap.data()?.payload : undefined;
          if (Array.isArray(arcPayload)) {
            txLoadedChunks.set(arcId, arcPayload);
          }
        }
        const getChunkRows = (id: string): any[] => archiveChunkCache.get(id) || txLoadedChunks.get(id) || [];
        const archived = (k: string): any[] => (metas[k] ? metas[k].archives.flatMap(id => getChunkRows(id)) : []);

        if (
          options?.idempotencySaleId &&
          [...remote.scratch_sales_v1, ...archived('scratch_sales_v1')].some((s: any) => s && String(s.id) === options.idempotencySaleId)
        ) {
          return { merged: remote, alreadyCommitted: true, conflicts: [] as string[], metas, txLoadedChunks, productRev, productOps: productOpIds };
        }
        const opId = entries.find(e => e.opId)?.opId;
        if (opId && productOpIds.includes(opId)) {
          return { merged: remote, alreadyCommitted: true, conflicts: [] as string[], metas, txLoadedChunks, productRev, productOps: productOpIds };
        }

        const conflicts: string[] = [];
        if (needSold) {
          const ownSaleId = options?.idempotencySaleId || '';
          for (const [id, rows] of txLoadedChunks) archiveChunkCache.set(id, rows);
          const soldRows = unionMainWithArchives('scratch_sold_tickets_v1', remote.scratch_sold_tickets_v1, metas.scratch_sold_tickets_v1);
          for (const serial of options!.soldTicketSerials!) {
            const other = soldRows.find(
              (st: any) => st && (st.serial === serial || st.rawBarcode === serial) && st.status === 'SOLD' && String(st.saleId || '') !== ownSaleId
            );
            if (other) {
              if (!knownSoldKeys.has(mergeItemKey('scratch_sold_tickets_v1', other))) {
                conflicts.push(`【重複售票】彩券 ${serial} 已於 ${other.storeName || other.storeId || ''} ${other.workstationId || ''} 售出（單號 ${other.saleNo || '-'}）`);
              }
            }
          }
        } else {
          for (const [id, rows] of txLoadedChunks) archiveChunkCache.set(id, rows);
        }

        const remoteTombstoneList = (remote.scratch_deleted_product_ids_v1 || []).map((x: any) => String(x));
        recordKnownProductTombstones(remoteTombstoneList);
        const tombstones = new Set<string>([...remoteTombstoneList, ...Array.from(knownProductTombstones)]);
        const merged: Record<string, any[]> = {};
        for (const e of entries) {
          const canonical = canonicalOf(e.docKey);
          let baseMap: Map<string, any> | null = null;
          if (Array.isArray(e.base)) {
            baseMap = new Map();
            for (const it of e.base) {
              const k = mergeItemKey(canonical, it);
              if (k) baseMap.set(k, JSON.parse(JSON.stringify(compactItemForFirestore(canonical, it))));
            }
          } else if (e.base !== null && !cloudMergeBaseUncertain[canonical]) {
            baseMap = e.capturedBase || (cloudMergeBaseSource[canonical] === 'firestore' ? cloudMergeBase[canonical] : null) || null;
          }
          const meta = metas[canonical];
          const remoteList = canonical === PRODUCTS_KEY ? applyStockFixes(remote[canonical] || []) : remote[canonical] || [];
          let list = mergeListThreeWay(canonical, remoteList, e.local, { ...e, baseMap, tombstones, meta }, conflicts);
          if (meta) list = dropRowsAlreadyArchived(canonical, list, remote[canonical] || [], baseMap, meta);
          merged[canonical] = list;
        }

        // 若同一筆交易同時包含商品庫存與異動流水，將本機剛產生的流水結餘 (balanceBooksAfter / balanceTicketsAfter)
        // 對齊至雲端三方合併後的權威庫存，避免本機舊庫存造成流水帳結餘與雲端鏡像不一致
        if (merged[PRODUCTS_KEY] && merged['scratch_inventory_tx_v1']) {
          const txEntry = entries.find(e => canonicalOf(e.docKey) === 'scratch_inventory_tx_v1');
          const remoteTxIds = new Set<string>(
            (remote['scratch_inventory_tx_v1'] || []).filter((x: any) => x?.id).map((x: any) => String(x.id))
          );
          const mergedProdMap = new Map<string, any>(
            (merged[PRODUCTS_KEY] || []).filter((p: any) => p?.id).map((p: any) => [String(p.id), p])
          );
          const storeStockKeyMap: Record<string, (typeof PRODUCT_STOCK_KEYS)[number]> = {
            HQ: 'stockHQ',
            BRANCH_A: 'stockBranchA',
            BRANCH_B: 'stockBranchB',
            BRANCH_C: 'stockBranchC'
          };
          const newLocalTxsOrdered = (txEntry?.local || []).filter(
            (tx: any) => tx?.id && !remoteTxIds.has(String(tx.id)) && tx.productId && storeStockKeyMap[String(tx.storeId)]
          );
          if (newLocalTxsOrdered.length > 0) {
            const groupedByProdStore = new Map<string, string[]>();
            for (const tx of newLocalTxsOrdered) {
              const gk = `${tx.productId}|${tx.storeId}`;
              const arr = groupedByProdStore.get(gk) || [];
              arr.push(String(tx.id));
              groupedByProdStore.set(gk, arr);
            }
            const mergedTxById = new Map<string, any>(
              (merged['scratch_inventory_tx_v1'] || []).filter((t: any) => t?.id).map((t: any) => [String(t.id), t])
            );
            for (const [gk, txIds] of groupedByProdStore.entries()) {
              const [pid, sid] = gk.split('|');
              const mp = mergedProdMap.get(pid);
              const sk = storeStockKeyMap[sid];
              if (!mp || !sk || !mp[sk]) continue;
              let curBooks = Math.max(0, Number(mp[sk].books ?? mp[sk].fullBooks ?? 0));
              let curLoose = Math.max(0, Number(mp[sk].looseTickets ?? 0));
              // 由最後一筆異動往回推算各筆異動後結餘（支援同筆結帳內的 UNPACK + SALE_OUT）
              for (let i = txIds.length - 1; i >= 0; i--) {
                const targetTx = mergedTxById.get(txIds[i]);
                if (!targetTx) continue;
                targetTx.balanceBooksAfter = Math.max(0, curBooks);
                targetTx.balanceTicketsAfter = Math.max(0, curLoose);
                curBooks -= Number(targetTx.qtyChangeBooks || 0);
                curLoose -= Number(targetTx.qtyChangeTickets || 0);
              }
            }
          }
        }

        if (options?.strict && conflicts.length > 0) {
          throw new CloudMergeConflictError(conflicts);
        }

        now = Math.max(Date.now(), now + 1);
        const newChunks = new Map<string, any[]>();
        for (const [canonical, list] of Object.entries(merged)) {
          const stamp = { updatedAt: taipeiOffsetIso(new Date(now)), timestamp: now, clientId: CLIENT_INSTANCE_ID };
          const meta = metas[canonical];
          let payload: any;
          let extra: Record<string, any> = {};
          if (meta) {
            const compactRows = sanitizeForFirestore(list.map(it => compactItemForFirestore(canonical, it)));
            const { main, chunks } = splitOverflow(canonical, compactRows);
            payload = main;
            chunks.forEach((rows, i) => {
              const id = `${canonical}__arc_${now}_${i}_${Math.random().toString(36).slice(2, 8)}`;
              newChunks.set(id, rows);
              meta.archives = [...meta.archives, id];
              transaction.set(doc(txDb, CLOUD_COLLECTION, id), { payload: rows, ...stamp });
            });
            for (const e of entries) {
              if (canonicalOf(e.docKey) === canonical) for (const k of e.removeKeys || []) meta.removed.add(k);
            }
            extra = { archives: meta.archives, removed: Array.from(meta.removed).slice(-REMOVED_KEYS_MAX), clearedAt: meta.clearedAt };
          } else {
            payload = compactSnapshotForFirestore(canonical, list);
            if (canonical === PRODUCTS_KEY) {
              extra = { ops: (opId ? [...productOpIds, opId] : productOpIds).slice(-PRODUCT_OPS_HISTORY_MAX) };
            }
          }
          const body = sanitizeForFirestore({ payload, ...extra, ...stamp });
          const bodyWithAtomicRev =
            canonical === PRODUCTS_KEY
              ? { ...(body as any), rev: fsIncrement(1) }
              : body;
          for (const k of getMirrorDocKeys(canonical)) {
            transaction.set(doc(txDb, CLOUD_COLLECTION, k), bodyWithAtomicRev, { merge: true });
          }

          // 同步將交易合併後的權威商品庫存對齊寫回正規化文檔 (/scratch_products_v1/{id})（best-effort），
          // 並以 Firestore 內建 _rev: increment(1) 遞增版次，杜絕增量基線漂移或負數庫存。
          if (canonical === PRODUCTS_KEY) {
            const prodEntry = entries.find(e => canonicalOf(e.docKey) === PRODUCTS_KEY);
            const localTouchedIds = new Set<string>(
              (prodEntry?.local || []).filter((lp: any) => lp?.id).map((lp: any) => String(lp.id))
            );
            const remoteProdMap = new Map<string, any>(
              (remote[PRODUCTS_KEY] || []).filter((x: any) => x?.id).map((x: any) => [String(x.id), x])
            );
            for (const mergedProd of list) {
              if (!mergedProd?.id || normalizedProductWrites.length >= 25) continue;
              const pid = String(mergedProd.id);
              const prevRemote = remoteProdMap.get(pid);
              const tpbForSync = Math.max(1, Number(mergedProd.ticketsPerBook || 100));
              let authoritativeCurrentStock = 0;
              const authoritativeBuckets: Record<string, { books: number; looseTickets: number }> = {};
              let hasStockDiff = !prevRemote;
              for (const sk of PRODUCT_STOCK_KEYS) {
                const mB = Math.max(0, Number(mergedProd[sk]?.books ?? mergedProd[sk]?.fullBooks ?? 0));
                const mL = Math.max(0, Number(mergedProd[sk]?.looseTickets ?? 0));
                authoritativeBuckets[sk] = { books: mB, looseTickets: mL };
                authoritativeCurrentStock += mB * tpbForSync + mL;
                if (prevRemote) {
                  const pB = Math.max(0, Number(prevRemote[sk]?.books ?? prevRemote[sk]?.fullBooks ?? 0));
                  const pL = Math.max(0, Number(prevRemote[sk]?.looseTickets ?? 0));
                  if (mB !== pB || mL !== pL) hasStockDiff = true;
                }
              }
              const mOpen = Math.max(0, Number(mergedProd.openedBooksCount || 0));
              if (prevRemote && mOpen !== Math.max(0, Number(prevRemote.openedBooksCount || 0))) {
                hasStockDiff = true;
              }
              if (hasStockDiff || localTouchedIds.has(pid)) {
                normalizedProductWrites.push([
                  pid,
                  {
                    ...sanitizeForFirestore(compactItemForFirestore(PRODUCTS_KEY, mergedProd)),
                    id: pid,
                    gameNo: String(mergedProd.gameNo || '0000'),
                    name: String(mergedProd.name || pid),
                    denomination: Math.max(100, Number(mergedProd.denomination || 100)),
                    ticketsPerBook: tpbForSync,
                    ...authoritativeBuckets,
                    currentStock: authoritativeCurrentStock,
                    openedBooksCount: mOpen,
                    _rev: fsIncrement(1),
                    _updatedAt: stamp.updatedAt,
                    _clientId: CLIENT_INSTANCE_ID
                  }
                ]);
              }
            }
          }
        }
        const nextProductOps = (opId ? [...productOpIds, opId] : productOpIds).slice(-PRODUCT_OPS_HISTORY_MAX);
        return { merged, alreadyCommitted: false, conflicts, metas, newChunks, txLoadedChunks, productRev: productRev + 1, productOps: nextProductOps, normalizedProductWrites };
      });
    };

    const runWithAssertionRecovery = async () => {
      try {
        return await executeTxOnCurrentDb();
      } catch (txErr: any) {
        if (isFirestoreInternalAssertionError(txErr)) {
          // 若 SDK 發生內部斷言錯誤 (ID: b815)，立即熱重建隔離 Firestore 實例並原地重試一次，無須等待 5 秒或顯示錯誤燈號
          recoverFromFirestoreInternalAssertion(txErr);
          return await executeTxOnCurrentDb();
        }
        throw txErr;
      }
    };

    const timeoutMs = options?.timeoutMs ?? (isVitestEnv() ? 2000 : 20000);
    let timedOut = false;
    const txPromise = runWithAssertionRecovery();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(Object.assign(new Error(`Firestore merge transaction timed out after ${timeoutMs}ms`), { code: 'deadline-exceeded-local' }));
      }, timeoutMs);
    });

    // 若本地逾時但背景 Firestore 交易隨後仍成功送達，靜默收斂 productOps 與雲端基準，避免殘留未確認 op 重複套用
    void txPromise
      .then((lateRes: any) => {
        if (!timedOut || !lateRes) return;
        const lateProductEntry = entries.find(e => canonicalOf(e.docKey) === PRODUCTS_KEY);
        if (!lateProductEntry) return;
        if (lateProductEntry.opId) productOps = productOps.filter(o => o.id !== lateProductEntry.opId);
        if (options?.idempotencySaleId) committedExternalOps.add(options.idempotencySaleId);
        const lateCloudProducts = (lateRes.merged as Record<string, any[]>)[PRODUCTS_KEY] || [];
        if (isNewerProductCloud(lateRes.productRev, now)) setProductCloud(lateCloudProducts, lateRes.productRev, now, lateRes.productOps);
        rebaseLocalProducts();
      })
      .catch(() => {});

    const res: any = await Promise.race([txPromise, timeout]);
    clearTimeout(timer);
    if (Array.isArray(res.normalizedProductWrites) && res.normalizedProductWrites.length > 0) {
      try {
        const normDb = fsDb();
        const normBatch = writeBatch(normDb);
        for (const [pid, body] of res.normalizedProductWrites) normBatch.set(doc(normDb, PRODUCTS_KEY, pid), body, { merge: true });
        normBatch.commit().catch(() => {});
      } catch {}
    }
    // 同步非阻塞更新 scratch_sync_meta_v1，確保前端直寫 Firestore 時同步中繼資料時間戳記維持最新台灣時間
    if (!res.alreadyCommitted && !isVitestEnv()) {
      try {
        const metaDb = fsDb();
        const metaIso = taipeiOffsetIso(new Date(now));
        const metaPayload: Record<string, { updatedAt: string; timestamp: number; clientId: string }> = {};
        for (const canonical of Object.keys(res.merged || {})) {
          for (const k of getMirrorDocKeys(canonical)) {
            metaPayload[k] = { updatedAt: metaIso, timestamp: now, clientId: CLIENT_INSTANCE_ID };
          }
        }
        if (Object.keys(metaPayload).length > 0) {
          setDoc(
            doc(metaDb, CLOUD_COLLECTION, 'scratch_sync_meta_v1'),
            {
              payload: metaPayload,
              version: fsIncrement(1),
              updatedAt: metaIso,
              timestamp: now,
              clientId: CLIENT_INSTANCE_ID
            },
            { merge: true }
          ).catch(() => {});
        }
      } catch {}
    }
    for (const e of entries) markMirrorDocSuccess(e.docKey);
    for (const [id, rows] of (res.txLoadedChunks as Map<string, any[]>) || []) archiveChunkCache.set(id, rows);
    for (const [id, rows] of (res.newChunks as Map<string, any[]>) || []) archiveChunkCache.set(id, rows);
    for (const [k, m] of Object.entries((res.metas || {}) as Record<string, CloudListMeta>)) cloudListMeta[k] = m;
    const productEntry = entries.find(e => canonicalOf(e.docKey) === PRODUCTS_KEY);
    if (productEntry) {
      if (productEntry.opId) productOps = productOps.filter(o => o.id !== productEntry.opId);
      if (options?.idempotencySaleId) committedExternalOps.add(options.idempotencySaleId);
      if (!res.alreadyCommitted) recordLocalWriteTimestamp(PRODUCTS_KEY, now);
      const cloudProducts = (res.merged as Record<string, any[]>)[PRODUCTS_KEY] || [];
      if (isNewerProductCloud(res.productRev, now)) setProductCloud(cloudProducts, res.productRev, now, res.productOps);
      if (!cloudMergeBase[PRODUCTS_KEY] || cloudMergeBaseSource[PRODUCTS_KEY] !== 'firestore') {
        cloudMergeBase[PRODUCTS_KEY] = toProductMap(productStore?.read() || []);
        cloudMergeBaseSource[PRODUCTS_KEY] = 'firestore';
      }
      rebaseLocalProducts();
      notifyStatus({
        status: 'synced',
        firestoreQuotaCircuitOpen: false,
        lastSyncTime: formatTaipeiTimeOnly(new Date())
      });
    }
    for (const e of entries) {
      const canonical = canonicalOf(e.docKey);
      if (canonical === PRODUCTS_KEY) continue;
      const list: any[] = ARCHIVE_CANONICAL_KEYS.has(canonical) && res.metas?.[canonical]
        ? unionMainWithArchives(canonical, (res.merged as Record<string, any[]>)[canonical] || [], res.metas[canonical])
        : (res.merged as Record<string, any[]>)[canonical] || [];
      const mergedMap = new Map<string, any>();
      for (const it of list) {
        const k = mergeItemKey(canonical, it);
        if (k) mergedMap.set(k, it);
      }
      const usedByKey = new Map<string, any>();
      for (const it of e.local || []) {
        const k = mergeItemKey(canonical, it);
        if (k) usedByKey.set(k, it);
      }
      const mergedByKey = new Map<string, any | null>();
      for (const [k, used] of usedByKey) {
        const m = mergedMap.get(k);
        if (m || canonical === 'scratch_products_v1' || isRemovedByMeta(canonical, used, res.metas?.[canonical])) mergedByKey.set(k, m ?? null);
      }
      for (const k of e.removeKeys || []) mergedByKey.set(k, null);
      if (ARCHIVE_CANONICAL_KEYS.has(canonical)) {
        for (const [k, m] of mergedMap) if (!mergedByKey.has(k)) mergedByKey.set(k, m);
      }
      if (!cloudMergeBase[canonical] || cloudMergeBaseSource[canonical] !== 'firestore') {
        cloudMergeBase[canonical] = new Map();
        cloudMergeBaseSource[canonical] = 'firestore';
      }
      const baseMap = cloudMergeBase[canonical];
      for (const [k, v] of mergedByKey) {
        if (v) baseMap.set(k, JSON.parse(JSON.stringify(compactItemForFirestore(canonical, v))));
        else baseMap.delete(k);
      }
      if (e.capturedBase) {
        for (const waiting of waitingImplicitCommits) {
          if (waiting.canonical !== canonical || waiting.entry === e) continue;
          for (const [k, used] of usedByKey) {
            waiting.entry.capturedBase?.set(k, JSON.parse(JSON.stringify(compactItemForFirestore(canonical, used))));
          }
        }
      }
      if (!res.alreadyCommitted) recordLocalWriteTimestamp(canonical, now);
      for (const fn of mergedResultListeners) {
        try { fn(canonical, mergedByKey, usedByKey); } catch {}
      }
      notifyStatus({
        status: 'synced',
        firestoreQuotaCircuitOpen: false,
        lastSyncTime: formatTaipeiTimeOnly(new Date())
      });
    }
    return { ok: true, merged: res.merged, alreadyCommitted: res.alreadyCommitted, conflicts: res.conflicts };
  } catch (err: any) {
    clearTimeout(timer);
    if (!(err instanceof CloudMergeConflictError)) {
      for (const e of entries) markMirrorDocFailure(e.docKey, err);
    }
    if (err?.code === 'deadline-exceeded-local') {
      for (const e of entries) if (canonicalOf(e.docKey) !== PRODUCTS_KEY) cloudMergeBaseUncertain[canonicalOf(e.docKey)] = true;
    }
    throw err;
  } finally {
    releaseFsTxSlot();
  }
}

const pendingMergeRetryTimers: Record<string, any> = {};
function scheduleMergedRetry(docKey: string, payload: any, opts: MergeListOptions & { capturedBase?: Map<string, any> | null }) {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (pendingMergeRetryTimers[canonical]) clearTimeout(pendingMergeRetryTimers[canonical]);
  pendingMergeRetryTimers[canonical] = setTimeout(() => {
    delete pendingMergeRetryTimers[canonical];
    void writeMirrorMerged(docKey, payload, opts);
  }, 5000);
}
export function cancelMergedRetry(docKey: string) {
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (pendingMergeRetryTimers[canonical]) {
    clearTimeout(pendingMergeRetryTimers[canonical]);
    delete pendingMergeRetryTimers[canonical];
  }
}

/** 取代原本的整包 set：交易內合併後寫回鏡像文檔；失敗時 5 秒後重試（不做覆蓋式寫入） */
export async function writeMirrorMerged(docKey: string, payload: any[], opts: MergeListOptions & { capturedBase?: Map<string, any> | null; opId?: string }): Promise<boolean> {
  if (!canCommitMergedToFirestore()) return false;
  cancelMergedRetry(docKey);
  const canonical = getPrimaryCanonicalDocKey(docKey);
  if (canonical === PRODUCTS_KEY) return enqueueProductOp(payload, opts.removeKeys || [], opts.opId);
  const entry: MergedCommitEntry = {
    docKey,
    // 固定送出當下的內容，呼叫端之後若繼續修改同一陣列也不影響差額
    local: JSON.parse(JSON.stringify(payload)),
    ...opts,
    capturedBase: opts.capturedBase ?? (cloudMergeBaseSource[canonical] === 'firestore' ? new Map(cloudMergeBase[canonical] || []) : new Map())
  };
  const waiting = { canonical, entry };
  const prev = implicitCommitQueue[canonical];
  waitingImplicitCommits.add(waiting);
  const job = (async () => {
    if (prev) await prev.catch(() => {});
    try {
      await commitMergedDocsToFirestore([entry]);
    } finally {
      waitingImplicitCommits.delete(waiting);
    }
  })();
  implicitCommitQueue[canonical] = job;
  try {
    await job;
    return true;
  } catch (err: any) {
    handleFirestoreError(err);
    // 若前端直接交易遇到暫態網路或斷言異常，立即透過後端共用 Firestore 通道保底寫入並解除錯誤燈號
    if (canUseBackendApi() && !(err instanceof CloudMergeConflictError)) {
      try {
        const fallbackRes = await fetchApiNoStore(`/api/sync/${canonical}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payload: sanitizeForFirestore(compactSnapshotForServer(canonical, entry.local)),
            removeKeys: opts.removeKeys,
            clientId: CLIENT_INSTANCE_ID,
            timestamp: Date.now(),
            allowDestructiveReplace: false
          })
        });
        if (fallbackRes.ok) {
          markMirrorDocSuccess(docKey);
          notifyStatus({
            status: 'synced',
            lastSyncTime: formatTaipeiTimeOnly(new Date())
          });
          return true;
        }
      } catch {}
    }
    if (!isFirestoreQuotaExhausted()) scheduleMergedRetry(docKey, entry.local, { ...opts, capturedBase: entry.capturedBase });
    return false;
  }
}

// ============================================================================
// 共享原子遞增 API (Firestore FieldValue.increment)
// 杜絕「先讀取、加 1、再寫回」(Read-Modify-Write) 的多實例併發覆寫問題
// ============================================================================
const ATOMIC_COUNTERS_DOC_KEY = 'scratch_atomic_counters_v1';

/**
 * 對外部共用 Firestore 中的計數器執行資料庫內建原子遞增 `increment(delta)`，
 * 不採用「先讀取、加 1、再寫回」，多個請求同時更新同一數字絕不發生併發覆寫。
 */
export async function incrementCloudCounterAtomically(
  counterKey: string,
  delta: number = 1
): Promise<number | null> {
  const safeDelta = Number(delta) || 0;
  const now = Date.now();
  const nowIso = taipeiOffsetIso(new Date(now));
  let firestoreIncrementCommitted = false;

  if (!isFirestoreQuotaExhausted() && canUseFirestoreSdk()) {
    const counterRef = doc(fsDb(), CLOUD_COLLECTION, ATOMIC_COUNTERS_DOC_KEY);
    try {
      await withFastTimeout(
        setDoc(
          counterRef,
          {
            payload: {
              [counterKey]: fsIncrement(safeDelta)
            },
            version: fsIncrement(1),
            updatedAt: nowIso,
            timestamp: now,
            clientId: CLIENT_INSTANCE_ID
          },
          { merge: true }
        ),
        4500
      );
      firestoreIncrementCommitted = true;
      const snap =
        typeof getDocFromServer === 'function'
          ? await withFastTimeout(getDocFromServer(counterRef), 4500)
          : await withFastTimeout(getDoc(counterRef), 4500);
      const latestVal = Number(snap?.data()?.payload?.[counterKey] ?? NaN);
      return Number.isFinite(latestVal) ? latestVal : null;
    } catch (err: any) {
      handleFirestoreError(err, OperationType.UPDATE, `${CLOUD_COLLECTION}/${ATOMIC_COUNTERS_DOC_KEY}`);
      // 若 setDoc 已成功遞增 Firestore，僅回讀失敗／逾時，絕不可再呼叫後端 /api/sync/counter/increment 造成重複 +2 跳號！
      if (firestoreIncrementCommitted) {
        try {
          const fallbackSnap = await withFastTimeout(getDoc(counterRef), 2000);
          const fallbackVal = Number(fallbackSnap?.data()?.payload?.[counterKey] ?? NaN);
          return Number.isFinite(fallbackVal) ? fallbackVal : null;
        } catch {
          return null;
        }
      }
    }
  }

  if (!firestoreIncrementCommitted && canUseBackendApi()) {
    try {
      const res = await fetchApiNoStore('/api/sync/counter/increment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          counterKey,
          delta: safeDelta,
          clientId: CLIENT_INSTANCE_ID
        })
      });
      if (res.ok) {
        const json = await res.json();
        if (typeof json?.value === 'number') return json.value;
      }
    } catch {}
  }

  return null;
}

export interface AtomicProductStockIncrementInput {
  productId: string;
  stockKey: 'stockHQ' | 'stockBranchA' | 'stockBranchB' | 'stockBranchC';
  dBooks: number;
  dLoose: number;
  dOpened?: number;
  gameNo?: string;
  name?: string;
  denomination?: number;
  ticketsPerBook?: number;
}

/**
 * 對正規化商品庫存文檔 (`/scratch_products_v1/{productId}`) 直接執行 Firestore 內建 `increment(...)`，
 * 讓多門市或多收銀台同時加減整本／散張／拆本數時由資料庫原子結算。
 */
export async function incrementProductStockAtomically(
  deltas: AtomicProductStockIncrementInput[]
): Promise<boolean> {
  if (!Array.isArray(deltas) || deltas.length === 0) return true;
  if (isFirestoreQuotaExhausted() || !canUseFirestoreSdk()) return false;

  const nowIso = taipeiOffsetIso(new Date());
  try {
    const currentDb = fsDb();
    const batch = writeBatch(currentDb);
    let count = 0;
    for (const d of deltas.slice(0, 25)) {
      if (!d || !d.productId) continue;
      const tpb = Math.max(1, Number(d.ticketsPerBook || 100));
      const dB = Number(d.dBooks || 0);
      const dL = Number(d.dLoose || 0);
      const prodRef = doc(currentDb, PRODUCTS_KEY, String(d.productId));
      const patch: Record<string, any> = {
        id: String(d.productId),
        gameNo: String(d.gameNo || '0000'),
        name: String(d.name || d.productId),
        denomination: Math.max(100, Number(d.denomination || 100)),
        ticketsPerBook: tpb,
        currentStock: fsIncrement(dB * tpb + dL),
        [d.stockKey]: {
          books: fsIncrement(dB),
          looseTickets: fsIncrement(dL)
        },
        _rev: fsIncrement(1),
        _updatedAt: nowIso,
        _clientId: CLIENT_INSTANCE_ID
      };
      if (Number(d.dOpened || 0) !== 0) {
        patch.openedBooksCount = fsIncrement(Number(d.dOpened));
      }
      batch.set(prodRef, patch, { merge: true });
      count++;
    }
    if (count > 0) {
      await withFastTimeout(batch.commit(), 4500);
    }
    return true;
  } catch (err: any) {
    handleFirestoreError(err, OperationType.UPDATE, PRODUCTS_KEY);
    return false;
  }
}

