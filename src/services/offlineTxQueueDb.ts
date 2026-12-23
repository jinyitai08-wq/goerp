/**
 * P0-01 / P0-02 / P1-02 持久化離線交易與副本補齊佇列引擎 (IndexedDB v2 複合鍵 + 安全遷移 + 跨分頁鎖)
 * ---------------------------------------------------------------------------------
 * - 每筆交易獨立保存於 IndexedDB objectStore，不再整包覆寫也不做 200 筆截斷。
 * - 記憶體、IndexedDB v2 (`pending_ops_v2` / `conflicted_ops_v2`) 與刪除流程統一採用 `[orgId, storeId, opId]` 複合主鍵，
 *   防止兩家分店共用終端且操作號相同時互相覆蓋或誤刪。
 * - 升級至 v2 時完整保留舊版 v1 `pending_ops` / `conflicted_ops` 表（驗證完畢前絕不刪除舊資料），
 *   逐筆比對外層 `storeId` 與交易內容 `storeId`，不一致者自動隔離至衝突表供人工核對。
 * - 待傳 -> 衝突 的搬移於單一 IndexedDB readwrite transaction 內原子完成。
 * - 支援多瀏覽器分頁互斥租約鎖 (BroadcastChannel + localStorage lease) 與儲存容量預警。
 */

export const OFFLINE_TX_DB_NAME = 'scratch_wms_offline_tx_db_v1';
export const OFFLINE_TX_DB_VERSION = 3;
export const LEGACY_V1_STORE_PENDING_OPS = 'pending_ops';
export const LEGACY_V1_STORE_CONFLICTED_OPS = 'conflicted_ops';
export const LEGACY_V2_STORE_REPLICA_FAILURES = 'replica_failures';
export const STORE_PENDING_OPS = 'pending_ops_v2';
export const STORE_CONFLICTED_OPS = 'conflicted_ops_v2';
export const STORE_REPLICA_FAILURES = 'replica_failures_v2';
export const STORE_QUEUE_META = 'queue_meta';
export const DR_IDB_RESTORE_JOURNAL_KEY = 'dr_active_restore_journal_v2';

export const LEGACY_PENDING_STORAGE_KEY = 'scratch_atomic_pending_ops_v1';
export const LEGACY_CONFLICT_STORAGE_KEY = 'scratch_atomic_conflict_ops_v1';
export const LEGACY_REPLICA_FAILURES_STORAGE_KEY = 'scratch_replica_failures_v1';
export const CROSS_TAB_LEASE_KEY = 'scratch_atomic_sync_tab_lease_v1';
export const CROSS_TAB_CHANNEL_NAME = 'scratch_wms_sync_queue_v1';

export const STORE_SCOPED_REPLICA_COLLECTIONS = new Set<string>([
  'scratch_sales_v1',
  'sales',
  'scratch_inventory_tx_v1',
  'inventory_tx',
  'scratch_shift_handovers_v1',
  'shift_handovers',
  'scratch_stock_adjustments_v1',
  'stock_adjustments',
  'scratch_stocktake_v1',
  'stocktake',
  'scratch_purchase_orders_v1',
  'purchase_orders'
]);

export interface AtomicQueueKeyParts {
  orgId: string;
  storeId: string;
  opId: string;
  queueKey: string;
}

export interface ReplicaFailureKeyParts {
  orgId: string;
  storeId: string;
  collectionKey: string;
  docId: string;
  replicaKey: string;
}

export interface PersistedReplicaFailure {
  id: string; // `${canonicalCollectionKey}/${docId}`
  replicaKey?: string; // `${orgId}::${storeId}::${collectionKey}::${docId}`
  orgId?: string;
  storeId?: string;
  collectionKey: string;
  docId: string;
  sourceOpId?: string;
  data?: Record<string, any>;
  attempts: number;
  lastError?: string;
  requiresManualReview?: boolean;
  ambiguousReason?: string;
  createdAt: number;
  updatedAt: number;
}

export interface PersistedDrRestoreJournal {
  key: typeof DR_IDB_RESTORE_JOURNAL_KEY;
  snapshotId: string;
  mode: 'full' | 'partial';
  phase: 'STAGING' | 'APPLYING' | 'ROLLBACK_INCOMPLETE' | 'COMMITTED';
  keysToApply: string[];
  preRestoreEntries: Array<[string, string | null]>;
  targetEntries: Array<[string, string]>;
  unrecoveredModules?: string[];
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorageQuotaStatus {
  supported: boolean;
  usageBytes: number;
  quotaBytes: number;
  usageRatio: number;
  remainingBytes: number;
  lowSpaceWarning: boolean;
  criticalSpaceBlocked: boolean;
  message?: string;
}

export interface MigrationVerificationResult {
  migratedPendingCount: number;
  migratedConflictCount: number;
  isolatedMismatchCount: number;
  migratedReplicaCount?: number;
  ambiguousReplicaCount?: number;
  verified: boolean;
  legacyCleared: boolean;
  error?: string;
}

export function normalizeAtomicQueueKeyParts(input: {
  orgId?: string | null;
  storeId?: string | null;
  opId?: string | null;
}): AtomicQueueKeyParts {
  const orgId = String(input.orgId || 'default-org').trim() || 'default-org';
  const storeId = String(input.storeId || 'global').trim() || 'global';
  const opId = String(input.opId || '').trim();
  return {
    orgId,
    storeId,
    opId,
    queueKey: `${orgId}::${storeId}::${opId}`
  };
}

export function buildAtomicQueueKey(
  orgId?: string | null,
  storeId?: string | null,
  opId?: string | null
): string {
  return normalizeAtomicQueueKeyParts({ orgId, storeId, opId }).queueKey;
}

export function parseAtomicQueueKey(queueKey: string): AtomicQueueKeyParts | null {
  const raw = String(queueKey || '').trim();
  const firstSep = raw.indexOf('::');
  if (firstSep <= 0) return null;
  const secondSep = raw.indexOf('::', firstSep + 2);
  if (secondSep <= firstSep + 2) return null;
  const orgId = raw.slice(0, firstSep).trim();
  const storeId = raw.slice(firstSep + 2, secondSep).trim();
  const opId = raw.slice(secondSep + 2).trim();
  if (!orgId || !storeId || !opId) return null;
  return { orgId, storeId, opId, queueKey: `${orgId}::${storeId}::${opId}` };
}

export function normalizeReplicaFailureKeyParts(input: {
  orgId?: string | null;
  storeId?: string | null;
  collectionKey?: string | null;
  docId?: string | null;
}): ReplicaFailureKeyParts {
  const orgId = String(input.orgId || 'default-org').trim() || 'default-org';
  const collectionKey = String(input.collectionKey || '').trim();
  const docId = String(input.docId || '').trim();
  const rawStore = String(input.storeId || '').trim();
  const defaultStore = STORE_SCOPED_REPLICA_COLLECTIONS.has(collectionKey) ? 'UNKNOWN_STORE' : 'global';
  const storeId = rawStore || defaultStore;
  return {
    orgId,
    storeId,
    collectionKey,
    docId,
    replicaKey: `${orgId}::${storeId}::${collectionKey}::${docId}`
  };
}

export function buildReplicaFailureKey(
  orgId?: string | null,
  storeId?: string | null,
  collectionKey?: string | null,
  docId?: string | null
): string {
  return normalizeReplicaFailureKeyParts({ orgId, storeId, collectionKey, docId }).replicaKey;
}

export function parseReplicaFailureKey(replicaKey: string): ReplicaFailureKeyParts | null {
  const raw = String(replicaKey || '').trim();
  const parts = raw.split('::');
  if (parts.length < 4) return null;
  const orgId = parts[0].trim();
  const storeId = parts[1].trim();
  const collectionKey = parts[2].trim();
  const docId = parts.slice(3).join('::').trim();
  if (!orgId || !storeId || !collectionKey || !docId) return null;
  return {
    orgId,
    storeId,
    collectionKey,
    docId,
    replicaKey: `${orgId}::${storeId}::${collectionKey}::${docId}`
  };
}

export function normalizeReplicaFailureRecord(
  record: PersistedReplicaFailure
): PersistedReplicaFailure & ReplicaFailureKeyParts {
  const inferredDataStore =
    record.data && typeof record.data === 'object'
      ? String(record.data.storeId || record.data.targetStore || '').trim()
      : '';
  const inferredDataOrg =
    record.data && typeof record.data === 'object' ? String(record.data.orgId || '').trim() : '';
  const resolvedStore =
    (typeof record.storeId === 'string' && record.storeId.trim()) ||
    inferredDataStore ||
    (STORE_SCOPED_REPLICA_COLLECTIONS.has(record.collectionKey) ? 'UNKNOWN_STORE' : 'global');
  const resolvedOrg =
    (typeof record.orgId === 'string' && record.orgId.trim()) || inferredDataOrg || 'default-org';
  const parts = normalizeReplicaFailureKeyParts({
    orgId: resolvedOrg,
    storeId: resolvedStore,
    collectionKey: record.collectionKey,
    docId: record.docId
  });
  return {
    ...record,
    id: `${parts.collectionKey}/${parts.docId}`,
    orgId: parts.orgId,
    storeId: parts.storeId,
    collectionKey: parts.collectionKey,
    docId: parts.docId,
    replicaKey: parts.replicaKey
  };
}

/**
 * 檢查佇列紀錄外層店別與內層 payload / 單據明細店別是否一致：
 * 若外層與內容皆明確指定店別但不一致，必須隔離至人工核對衝突表，禁止盲目重送覆蓋他店資料。
 */
export function detectQueueRecordStoreMismatch(record: Record<string, any>): {
  mismatch: boolean;
  outerStoreId: string;
  innerStoreIds: string[];
  reason?: string;
} {
  const outerRaw = typeof record?.storeId === 'string' ? record.storeId.trim() : '';
  const payload = record?.payload;
  const innerSet = new Set<string>();

  if (payload && typeof payload === 'object') {
    if (typeof payload.storeId === 'string' && payload.storeId.trim() && payload.storeId.trim() !== 'global') {
      innerSet.add(payload.storeId.trim());
    }
    const upserts = payload.upserts;
    if (upserts && typeof upserts === 'object') {
      const storeScopedCols = [
        'scratch_sales_v1',
        'sales',
        'scratch_inventory_tx_v1',
        'inventory_tx',
        'scratch_shift_handovers_v1',
        'shift_handovers',
        'scratch_stock_adjustments_v1',
        'stock_adjustments',
        'scratch_stocktake_v1',
        'stocktake',
        'scratch_purchase_orders_v1',
        'purchase_orders'
      ];
      for (const col of storeScopedCols) {
        const rows = upserts[col];
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          const st = String(row.storeId || row.targetStore || '').trim();
          if (st && st !== 'global' && st !== 'ALL') {
            innerSet.add(st);
          }
        }
      }
    }
  }

  const innerStoreIds = Array.from(innerSet);
  if (innerStoreIds.length > 1) {
    return {
      mismatch: true,
      outerStoreId: outerRaw || innerStoreIds[0],
      innerStoreIds,
      reason: `交易內容同時包含多個不一致店別 (${innerStoreIds.join(', ')})，已隔離待人工核對`
    };
  }
  if (
    outerRaw &&
    outerRaw !== 'global' &&
    innerStoreIds.length === 1 &&
    innerStoreIds[0] !== outerRaw
  ) {
    return {
      mismatch: true,
      outerStoreId: outerRaw,
      innerStoreIds,
      reason: `外層店別 (${outerRaw}) 與交易內容店別 (${innerStoreIds[0]}) 不一致，已隔離待人工核對`
    };
  }
  return {
    mismatch: false,
    outerStoreId: outerRaw || innerStoreIds[0] || 'global',
    innerStoreIds
  };
}

export function generateTxUuid(): string {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {}
  const bytes = new Uint8Array(16);
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
  } catch {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof globalThis !== 'undefined' && Boolean((globalThis as any).indexedDB);
  } catch {
    return false;
  }
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let cachedIdbInstanceRef: any = null;

export function resetOfflineTxDbCacheForTest(): void {
  if (cachedDbPromise) {
    cachedDbPromise.then(db => {
      try {
        db?.close();
      } catch {}
    }).catch(() => {});
  }
  cachedDbPromise = null;
  cachedIdbInstanceRef = null;
}

export async function openOfflineTxDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return null;
  const idbFactory: IDBFactory = (globalThis as any).indexedDB;
  if (cachedDbPromise && cachedIdbInstanceRef === idbFactory) {
    return cachedDbPromise;
  }
  cachedIdbInstanceRef = idbFactory;
  cachedDbPromise = new Promise<IDBDatabase | null>(resolve => {
    try {
      const req = idbFactory.open(OFFLINE_TX_DB_NAME, OFFLINE_TX_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        // 保留舊版 v1 表 (LEGACY_V1_STORE_PENDING_OPS / LEGACY_V1_STORE_CONFLICTED_OPS) 不刪除，於啟動移轉並校驗店別後歸檔
        if (!db.objectStoreNames.contains(STORE_PENDING_OPS)) {
          const store = db.createObjectStore(STORE_PENDING_OPS, { keyPath: ['orgId', 'storeId', 'opId'] });
          store.createIndex('by_queueKey', 'queueKey', { unique: true });
          store.createIndex('by_store', 'storeId', { unique: false });
          store.createIndex('by_opId', 'opId', { unique: false });
          store.createIndex('by_nextRetryAt', 'nextRetryAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CONFLICTED_OPS)) {
          const store = db.createObjectStore(STORE_CONFLICTED_OPS, { keyPath: ['orgId', 'storeId', 'opId'] });
          store.createIndex('by_queueKey', 'queueKey', { unique: true });
          store.createIndex('by_store', 'storeId', { unique: false });
          store.createIndex('by_opId', 'opId', { unique: false });
        }
        if (!db.objectStoreNames.contains(LEGACY_V2_STORE_REPLICA_FAILURES)) {
          const legacyReplicaStore = db.createObjectStore(LEGACY_V2_STORE_REPLICA_FAILURES, { keyPath: 'id' });
          legacyReplicaStore.createIndex('by_collection', 'collectionKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_REPLICA_FAILURES)) {
          const store = db.createObjectStore(STORE_REPLICA_FAILURES, {
            keyPath: ['orgId', 'storeId', 'collectionKey', 'docId']
          });
          store.createIndex('by_replicaKey', 'replicaKey', { unique: true });
          store.createIndex('by_store', 'storeId', { unique: false });
          store.createIndex('by_collection', 'collectionKey', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_QUEUE_META)) {
          db.createObjectStore(STORE_QUEUE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

export function normalizeForCompositeIndex<T extends Record<string, any>>(record: T): T & AtomicQueueKeyParts {
  const check = detectQueueRecordStoreMismatch(record);
  const resolvedStore =
    (typeof record.storeId === 'string' && record.storeId.trim()) ||
    check.outerStoreId ||
    String(record.payload?.storeId || 'global');
  const parts = normalizeAtomicQueueKeyParts({
    orgId: record.orgId,
    storeId: resolvedStore,
    opId: record.opId
  });
  return {
    ...record,
    orgId: parts.orgId,
    storeId: parts.storeId,
    opId: parts.opId,
    queueKey: parts.queueKey,
    txUuid: String(record.txUuid || generateTxUuid())
  };
}

function toIdbPrimaryKey(
  storeName: string,
  keyOrParts:
    | string
    | { orgId?: string; storeId?: string; opId: string }
    | { orgId?: string; storeId?: string; collectionKey: string; docId: string }
): IDBValidKey {
  if (storeName === STORE_PENDING_OPS || storeName === STORE_CONFLICTED_OPS) {
    if (typeof keyOrParts !== 'string') {
      const opObj = keyOrParts as { orgId?: string; storeId?: string; opId: string };
      const p = normalizeAtomicQueueKeyParts(opObj);
      return [p.orgId, p.storeId, p.opId];
    }
    const parsed = parseAtomicQueueKey(keyOrParts);
    if (parsed) {
      return [parsed.orgId, parsed.storeId, parsed.opId];
    }
    const p = normalizeAtomicQueueKeyParts({ opId: keyOrParts });
    return [p.orgId, p.storeId, p.opId];
  }
  if (storeName === STORE_REPLICA_FAILURES) {
    if (typeof keyOrParts !== 'string') {
      const repObj = keyOrParts as {
        orgId?: string;
        storeId?: string;
        collectionKey: string;
        docId: string;
      };
      const p = normalizeReplicaFailureKeyParts(repObj);
      return [p.orgId, p.storeId, p.collectionKey, p.docId];
    }
    const parsed = parseReplicaFailureKey(keyOrParts);
    if (parsed) {
      return [parsed.orgId, parsed.storeId, parsed.collectionKey, parsed.docId];
    }
    const slashIdx = keyOrParts.indexOf('/');
    const col = slashIdx > 0 ? keyOrParts.slice(0, slashIdx) : 'scratch_inventory_tx_v1';
    const docId = slashIdx > 0 ? keyOrParts.slice(slashIdx + 1) : keyOrParts;
    const p = normalizeReplicaFailureKeyParts({ collectionKey: col, docId });
    return [p.orgId, p.storeId, p.collectionKey, p.docId];
  }
  if (typeof keyOrParts === 'string') return keyOrParts;
  if ('opId' in keyOrParts) return keyOrParts.opId;
  return `${keyOrParts.collectionKey}/${keyOrParts.docId}`;
}

function idbRequestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB_REQUEST_ERROR'));
  });
}

function idbTransactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB_TX_ERROR'));
    tx.onabort = () => reject(tx.error || new Error('IDB_TX_ABORTED'));
  });
}

export async function idbPutRecord<T extends Record<string, any>>(
  storeName:
    | typeof STORE_PENDING_OPS
    | typeof STORE_CONFLICTED_OPS
    | typeof STORE_REPLICA_FAILURES
    | typeof LEGACY_V2_STORE_REPLICA_FAILURES
    | typeof STORE_QUEUE_META,
  record: T
): Promise<boolean> {
  const db = await openOfflineTxDb();
  if (!db) return false;
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  const value =
    storeName === STORE_PENDING_OPS || storeName === STORE_CONFLICTED_OPS
      ? normalizeForCompositeIndex(record)
      : storeName === STORE_REPLICA_FAILURES
      ? normalizeReplicaFailureRecord(record as unknown as PersistedReplicaFailure)
      : record;
  store.put(value);
  await idbTransactionComplete(tx);
  return true;
}

export async function idbDeleteRecord(
  storeName:
    | typeof STORE_PENDING_OPS
    | typeof STORE_CONFLICTED_OPS
    | typeof STORE_REPLICA_FAILURES
    | typeof LEGACY_V2_STORE_REPLICA_FAILURES
    | typeof STORE_QUEUE_META,
  keyOrParts:
    | string
    | { orgId?: string; storeId?: string; opId: string }
    | { orgId?: string; storeId?: string; collectionKey: string; docId: string }
): Promise<boolean> {
  const db = await openOfflineTxDb();
  if (!db) return false;
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(toIdbPrimaryKey(storeName, keyOrParts));
  await idbTransactionComplete(tx);
  return true;
}

export async function idbGetRecord<T = any>(
  storeName:
    | typeof STORE_PENDING_OPS
    | typeof STORE_CONFLICTED_OPS
    | typeof STORE_REPLICA_FAILURES
    | typeof LEGACY_V2_STORE_REPLICA_FAILURES
    | typeof STORE_QUEUE_META,
  keyOrParts:
    | string
    | { orgId?: string; storeId?: string; opId: string }
    | { orgId?: string; storeId?: string; collectionKey: string; docId: string }
): Promise<T | null> {
  const db = await openOfflineTxDb();
  if (!db) return null;
  const tx = db.transaction(storeName, 'readonly');
  const req = tx.objectStore(storeName).get(toIdbPrimaryKey(storeName, keyOrParts));
  const row = await idbRequestToPromise(req);
  await idbTransactionComplete(tx);
  return (row ?? null) as T | null;
}

export async function idbGetAllRecords<T = any>(
  storeName:
    | typeof STORE_PENDING_OPS
    | typeof STORE_CONFLICTED_OPS
    | typeof STORE_REPLICA_FAILURES
    | typeof LEGACY_V2_STORE_REPLICA_FAILURES
): Promise<T[] | null> {
  const db = await openOfflineTxDb();
  if (!db) return null;
  if (!db.objectStoreNames.contains(storeName)) return [];
  const tx = db.transaction(storeName, 'readonly');
  const req = tx.objectStore(storeName).getAll();
  const rows = await idbRequestToPromise(req);
  await idbTransactionComplete(tx);
  return Array.isArray(rows) ? (rows as T[]) : [];
}

export async function idbSaveDrRestoreJournal(
  journal: Omit<PersistedDrRestoreJournal, 'key'>
): Promise<boolean> {
  try {
    return await idbPutRecord(STORE_QUEUE_META, {
      key: DR_IDB_RESTORE_JOURNAL_KEY,
      ...journal
    });
  } catch {
    return false;
  }
}

export async function idbLoadDrRestoreJournal(): Promise<PersistedDrRestoreJournal | null> {
  try {
    return await idbGetRecord<PersistedDrRestoreJournal>(STORE_QUEUE_META, DR_IDB_RESTORE_JOURNAL_KEY);
  } catch {
    return null;
  }
}

export async function idbClearDrRestoreJournal(): Promise<boolean> {
  try {
    return await idbDeleteRecord(STORE_QUEUE_META, DR_IDB_RESTORE_JOURNAL_KEY);
  } catch {
    return false;
  }
}

/**
 * 單一 IndexedDB 交易內原子完成「依複合鍵移除待傳 + 寫入衝突」，絕不產生半寫入或誤刪他店同號紀錄
 */
export async function idbMovePendingToConflictAtomic<T extends Record<string, any>>(
  pendingKeyOrParts: string | { orgId?: string; storeId?: string; opId: string },
  conflictRecord: T
): Promise<boolean> {
  const db = await openOfflineTxDb();
  if (!db) return false;
  const normalizedConflict = normalizeForCompositeIndex(conflictRecord);
  const pendingPrimaryKey =
    typeof pendingKeyOrParts === 'object' || parseAtomicQueueKey(String(pendingKeyOrParts))
      ? toIdbPrimaryKey(STORE_PENDING_OPS, pendingKeyOrParts)
      : [normalizedConflict.orgId, normalizedConflict.storeId, normalizedConflict.opId];
  const tx = db.transaction([STORE_PENDING_OPS, STORE_CONFLICTED_OPS], 'readwrite');
  tx.objectStore(STORE_CONFLICTED_OPS).put(normalizedConflict);
  tx.objectStore(STORE_PENDING_OPS).delete(pendingPrimaryKey);
  await idbTransactionComplete(tx);
  return true;
}

function toIsolatedMismatchConflict(row: Record<string, any>, reason: string, outerStoreId: string): Record<string, any> {
  return normalizeForCompositeIndex({
    opId: String(row.opId || ''),
    txUuid: String(row.txUuid || generateTxUuid()),
    orgId: String(row.orgId || 'default-org'),
    storeId: outerStoreId || String(row.storeId || 'global'),
    operatorId: row.operatorId,
    operatorName: row.operatorName,
    workstationId: row.workstationId,
    originalTimestamp: row.originalTimestamp,
    saleId: row.saleId,
    httpStatus: 409,
    errorCode: 'STORE_SCOPE_MISMATCH',
    error: reason,
    payload: row.payload || {},
    createdAt: Number(row.createdAt || Date.now())
  });
}

/**
 * 舊版 IndexedDB v1 表 (`pending_ops` / `conflicted_ops`) 與舊版 localStorage 佇列安全移轉至 v2 複合鍵表：
 * 1. 保留舊 v1 objectStore 不刪除，先完整讀出所有舊待傳與舊衝突紀錄。
 * 2. 逐筆比對外層 `storeId` 與交易內容 `storeId`；若不一致，自動隔離轉入 `conflicted_ops_v2` 供人工核對。
 * 3. 寫入 v2 複合鍵表後重新讀回核對每一筆 `queueKey` 皆已確實存在（驗證通過前絕不清除舊 localStorage 鍵！）。
 */
export async function migrateLegacyLocalStorageQueuesToIdb(): Promise<MigrationVerificationResult> {
  const db = await openOfflineTxDb();
  if (!db) {
    return {
      migratedPendingCount: 0,
      migratedConflictCount: 0,
      isolatedMismatchCount: 0,
      verified: false,
      legacyCleared: false
    };
  }

  let v1Pending: any[] = [];
  let v1Conflicts: any[] = [];
  let needV1StoreMigration = false;

  try {
    const hasV1Pending = db.objectStoreNames.contains(LEGACY_V1_STORE_PENDING_OPS);
    const hasV1Conflict = db.objectStoreNames.contains(LEGACY_V1_STORE_CONFLICTED_OPS);
    if (hasV1Pending || hasV1Conflict) {
      const metaTx = db.transaction(STORE_QUEUE_META, 'readonly');
      const metaRec = await idbRequestToPromise(metaTx.objectStore(STORE_QUEUE_META).get('idb_v1_to_v2_migration'));
      await idbTransactionComplete(metaTx);
      if (!metaRec?.completed) {
        needV1StoreMigration = true;
        const storesToRead = [
          ...(hasV1Pending ? [LEGACY_V1_STORE_PENDING_OPS] : []),
          ...(hasV1Conflict ? [LEGACY_V1_STORE_CONFLICTED_OPS] : [])
        ];
        const readV1Tx = db.transaction(storesToRead, 'readonly');
        const [pRows, cRows] = await Promise.all([
          hasV1Pending ? idbRequestToPromise(readV1Tx.objectStore(LEGACY_V1_STORE_PENDING_OPS).getAll()) : Promise.resolve([]),
          hasV1Conflict ? idbRequestToPromise(readV1Tx.objectStore(LEGACY_V1_STORE_CONFLICTED_OPS).getAll()) : Promise.resolve([])
        ]);
        await idbTransactionComplete(readV1Tx);
        if (Array.isArray(pRows)) v1Pending = pRows.filter(x => x && typeof x.opId === 'string' && x.opId);
        if (Array.isArray(cRows)) v1Conflicts = cRows.filter(x => x && typeof x.opId === 'string' && x.opId);
      }
    }
  } catch {
    // 若讀取舊版 v1 表失敗不中斷，繼續處理 localStorage
  }

  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
  let lsPending: any[] = [];
  let lsConflicts: any[] = [];
  if (storage) {
    try {
      const rawP = storage.getItem(LEGACY_PENDING_STORAGE_KEY);
      if (rawP) {
        const parsed = JSON.parse(rawP);
        if (Array.isArray(parsed)) lsPending = parsed.filter(x => x && typeof x.opId === 'string' && x.opId);
      }
      const rawC = storage.getItem(LEGACY_CONFLICT_STORAGE_KEY);
      if (rawC) {
        const parsed = JSON.parse(rawC);
        if (Array.isArray(parsed)) lsConflicts = parsed.filter(x => x && typeof x.opId === 'string' && x.opId);
      }
    } catch (err: any) {
      return {
        migratedPendingCount: 0,
        migratedConflictCount: 0,
        isolatedMismatchCount: 0,
        verified: false,
        legacyCleared: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  const combinedPending = [...v1Pending, ...lsPending];
  const combinedConflicts = [...v1Conflicts, ...lsConflicts];

  if (combinedPending.length === 0 && combinedConflicts.length === 0) {
    if (needV1StoreMigration) {
      await idbPutRecord(STORE_QUEUE_META, {
        key: 'idb_v1_to_v2_migration',
        completed: true,
        migratedAt: Date.now(),
        migratedPendingCount: 0,
        migratedConflictCount: 0,
        isolatedMismatchCount: 0
      }).catch(() => {});
    }
    return {
      migratedPendingCount: 0,
      migratedConflictCount: 0,
      isolatedMismatchCount: 0,
      verified: true,
      legacyCleared: false
    };
  }

  try {
    const expectedPendingKeys = new Set<string>();
    const expectedConflictKeys = new Set<string>();
    let isolatedMismatchCount = 0;

    const writeTx = db.transaction([STORE_PENDING_OPS, STORE_CONFLICTED_OPS], 'readwrite');
    const pendingStore = writeTx.objectStore(STORE_PENDING_OPS);
    const conflictStore = writeTx.objectStore(STORE_CONFLICTED_OPS);

    for (const row of combinedPending) {
      const check = detectQueueRecordStoreMismatch(row);
      if (check.mismatch) {
        const isolated = toIsolatedMismatchConflict(row, check.reason || 'STORE_SCOPE_MISMATCH', check.outerStoreId);
        conflictStore.put(isolated);
        expectedConflictKeys.add(isolated.queueKey);
        isolatedMismatchCount++;
      } else {
        const normalized = normalizeForCompositeIndex({
          ...row,
          storeId: check.outerStoreId
        });
        pendingStore.put(normalized);
        expectedPendingKeys.add(normalized.queueKey);
      }
    }

    for (const row of combinedConflicts) {
      const check = detectQueueRecordStoreMismatch(row);
      const normalized = normalizeForCompositeIndex({
        ...row,
        storeId: check.outerStoreId,
        ...(check.mismatch
          ? {
              errorCode: row.errorCode || 'STORE_SCOPE_MISMATCH',
              error: row.error ? `${row.error} (${check.reason})` : check.reason
            }
          : {})
      });
      conflictStore.put(normalized);
      expectedConflictKeys.add(normalized.queueKey);
    }

    await idbTransactionComplete(writeTx);

    const verifyTx = db.transaction([STORE_PENDING_OPS, STORE_CONFLICTED_OPS], 'readonly');
    const [verifiedPending, verifiedConflicts] = await Promise.all([
      idbRequestToPromise(verifyTx.objectStore(STORE_PENDING_OPS).getAll()),
      idbRequestToPromise(verifyTx.objectStore(STORE_CONFLICTED_OPS).getAll())
    ]);
    await idbTransactionComplete(verifyTx);

    const pendingKeySet = new Set((verifiedPending || []).map((r: any) => String(r?.queueKey || '')));
    const conflictKeySet = new Set((verifiedConflicts || []).map((r: any) => String(r?.queueKey || '')));

    const allPendingVerified = Array.from(expectedPendingKeys).every(k => pendingKeySet.has(k));
    const allConflictsVerified = Array.from(expectedConflictKeys).every(k => conflictKeySet.has(k));

    if (!allPendingVerified || !allConflictsVerified) {
      return {
        migratedPendingCount: expectedPendingKeys.size,
        migratedConflictCount: expectedConflictKeys.size,
        isolatedMismatchCount,
        verified: false,
        legacyCleared: false,
        error: 'MIGRATION_VERIFICATION_MISMATCH'
      };
    }

    await idbPutRecord(STORE_QUEUE_META, {
      key: 'legacy_migration_v2',
      migratedAt: Date.now(),
      migratedPendingCount: expectedPendingKeys.size,
      migratedConflictCount: expectedConflictKeys.size,
      isolatedMismatchCount
    });
    if (needV1StoreMigration) {
      await idbPutRecord(STORE_QUEUE_META, {
        key: 'idb_v1_to_v2_migration',
        completed: true,
        migratedAt: Date.now(),
        migratedPendingCount: expectedPendingKeys.size,
        migratedConflictCount: expectedConflictKeys.size,
        isolatedMismatchCount
      });
    }

    let legacyCleared = false;
    if (storage && (lsPending.length > 0 || lsConflicts.length > 0)) {
      try {
        storage.removeItem(LEGACY_PENDING_STORAGE_KEY);
        storage.removeItem(LEGACY_CONFLICT_STORAGE_KEY);
        legacyCleared = true;
      } catch {}
    }

    return {
      migratedPendingCount: expectedPendingKeys.size,
      migratedConflictCount: expectedConflictKeys.size,
      isolatedMismatchCount,
      verified: true,
      legacyCleared
    };
  } catch (err: any) {
    return {
      migratedPendingCount: 0,
      migratedConflictCount: 0,
      isolatedMismatchCount: 0,
      verified: false,
      legacyCleared: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

/**
 * 舊版 v2 `replica_failures` 表（單鍵 `id`）及 `localStorage` `scratch_replica_failures_v1` 安全移轉至 v3 複合鍵表 `replica_failures_v2`：
 * - 複合主鍵 `[orgId, storeId, collectionKey, docId]`，保留舊表不刪除直至核驗完成。
 * - 若舊紀錄為分店維度集合但無法確認唯一分店歸屬（缺少店別且主帳無單或多店同號，或外層與資料店別衝突），
 *   嚴格保留該紀錄並標記 `requiresManualReview: true` 交由主管核對，禁止直接合併或覆蓋。
 */
export async function migrateLegacyReplicaFailuresToV3(options?: {
  resolveCanonicalCollectionKey?: (rawCol: string) => string;
  resolveLedgerStoreOwners?: (collectionKey: string, docId: string) => string[];
}): Promise<{
  migratedCount: number;
  ambiguousCount: number;
  verified: boolean;
  legacyLocalStorageCleared: boolean;
}> {
  const db = await openOfflineTxDb();
  if (!db || !db.objectStoreNames.contains(STORE_REPLICA_FAILURES)) {
    return { migratedCount: 0, ambiguousCount: 0, verified: false, legacyLocalStorageCleared: false };
  }

  let legacyIdbRows: any[] = [];
  let needIdbV2ReplicaMigration = false;
  try {
    if (db.objectStoreNames.contains(LEGACY_V2_STORE_REPLICA_FAILURES)) {
      const metaRec = await idbGetRecord<{ completed?: boolean }>(
        STORE_QUEUE_META,
        'idb_v2_to_v3_replica_migration'
      );
      if (!metaRec?.completed) {
        needIdbV2ReplicaMigration = true;
        const rows = await idbGetAllRecords<any>(LEGACY_V2_STORE_REPLICA_FAILURES);
        if (Array.isArray(rows)) legacyIdbRows = rows.filter(r => r && typeof r === 'object');
      }
    }
  } catch {}

  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
  let lsRows: any[] = [];
  if (storage) {
    try {
      const raw = storage.getItem(LEGACY_REPLICA_FAILURES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) lsRows = parsed.filter(r => r && typeof r === 'object');
      }
    } catch {}
  }

  const combined = [...legacyIdbRows, ...lsRows];
  if (combined.length === 0) {
    if (needIdbV2ReplicaMigration) {
      await idbPutRecord(STORE_QUEUE_META, {
        key: 'idb_v2_to_v3_replica_migration',
        completed: true,
        migratedAt: Date.now(),
        migratedCount: 0,
        ambiguousCount: 0
      }).catch(() => {});
    }
    return { migratedCount: 0, ambiguousCount: 0, verified: true, legacyLocalStorageCleared: false };
  }

  try {
    const toCanonical = options?.resolveCanonicalCollectionKey || ((c: string) => c);
    const stagedMap = new Map<string, PersistedReplicaFailure & ReplicaFailureKeyParts>();
    let ambiguousCount = 0;

    for (let idx = 0; idx < combined.length; idx++) {
      const item = combined[idx];
      const rawId = String(item.id || '').trim();
      const slashIdx = rawId.indexOf('/');
      const rawCol = String(item.collectionKey || (slashIdx > 0 ? rawId.slice(0, slashIdx) : '')).trim();
      const docId = String(item.docId || (slashIdx > 0 ? rawId.slice(slashIdx + 1) : rawId)).trim();
      if (!rawCol || !docId) continue;
      const collectionKey = toCanonical(rawCol);
      const isStoreScoped = STORE_SCOPED_REPLICA_COLLECTIONS.has(collectionKey);

      const outerStore = typeof item.storeId === 'string' ? item.storeId.trim() : '';
      const innerStore =
        item.data && typeof item.data === 'object'
          ? String(item.data.storeId || item.data.targetStore || '').trim()
          : '';
      const orgId =
        (typeof item.orgId === 'string' && item.orgId.trim()) ||
        (item.data && typeof item.data === 'object' && typeof item.data.orgId === 'string'
          ? item.data.orgId.trim()
          : '') ||
        'default-org';

      let resolvedStore = outerStore || innerStore || (isStoreScoped ? '' : 'global');
      let requiresManualReview = Boolean(item.requiresManualReview);
      let ambiguousReason: string | undefined = item.ambiguousReason;

      if (
        isStoreScoped &&
        outerStore &&
        outerStore !== 'global' &&
        !outerStore.startsWith('UNKNOWN_STORE') &&
        innerStore &&
        innerStore !== 'global' &&
        outerStore !== innerStore
      ) {
        requiresManualReview = true;
        resolvedStore = `UNKNOWN_STORE_${outerStore}_${innerStore}`;
        ambiguousReason = `外層店別 (${outerStore}) 與副本內容店別 (${innerStore}) 不一致，保留待主管核對`;
      } else if (
        isStoreScoped &&
        (!resolvedStore || resolvedStore === 'global' || resolvedStore.startsWith('UNKNOWN_STORE'))
      ) {
        const owners = (options?.resolveLedgerStoreOwners?.(collectionKey, docId) || []).filter(
          s => s && s !== 'global'
        );
        const distinctOwners = Array.from(new Set(owners));
        if (distinctOwners.length === 1) {
          resolvedStore = distinctOwners[0];
        } else {
          requiresManualReview = true;
          resolvedStore =
            distinctOwners.length > 1
              ? `UNKNOWN_AMBIGUOUS_${distinctOwners.slice().sort().join('_')}`
              : resolvedStore && resolvedStore.startsWith('UNKNOWN_STORE')
              ? resolvedStore
              : 'UNKNOWN_STORE';
          ambiguousReason =
            distinctOwners.length > 1
              ? `主帳存在多個分店同號紀錄 (${distinctOwners.join(', ')})，禁止自動合併，保留待主管核對`
              : '舊版副本修復紀錄缺少分店歸屬且主帳查無唯一店別，保留待主管核對';
        }
      }

      if (requiresManualReview) ambiguousCount++;

      const normalized = normalizeReplicaFailureRecord({
        id: `${collectionKey}/${docId}`,
        orgId,
        storeId: resolvedStore || (isStoreScoped ? 'UNKNOWN_STORE' : 'global'),
        collectionKey,
        docId,
        sourceOpId: item.sourceOpId,
        data: item.data,
        attempts: Number(item.attempts || 1),
        lastError: requiresManualReview
          ? 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW'
          : item.lastError || 'NORMALIZED_REPLICA_SYNC_FAILED',
        ...(requiresManualReview ? { requiresManualReview: true, ambiguousReason } : {}),
        createdAt: Number(item.createdAt || Date.now()),
        updatedAt: Number(item.updatedAt || Date.now())
      });
      stagedMap.set(normalized.replicaKey, normalized);
    }

    const writeTx = db.transaction(STORE_REPLICA_FAILURES, 'readwrite');
    const store = writeTx.objectStore(STORE_REPLICA_FAILURES);
    for (const rec of stagedMap.values()) {
      store.put(rec);
    }
    await idbTransactionComplete(writeTx);

    const verifiedRows = await idbGetAllRecords<PersistedReplicaFailure>(STORE_REPLICA_FAILURES);
    const verifiedKeySet = new Set((verifiedRows || []).map(r => String(r?.replicaKey || '')));
    const allVerified = Array.from(stagedMap.keys()).every(k => verifiedKeySet.has(k));
    if (!allVerified) {
      return {
        migratedCount: stagedMap.size,
        ambiguousCount,
        verified: false,
        legacyLocalStorageCleared: false
      };
    }

    if (needIdbV2ReplicaMigration) {
      await idbPutRecord(STORE_QUEUE_META, {
        key: 'idb_v2_to_v3_replica_migration',
        completed: true,
        migratedAt: Date.now(),
        migratedCount: stagedMap.size,
        ambiguousCount
      });
    }

    let legacyLocalStorageCleared = false;
    if (storage && lsRows.length > 0) {
      try {
        storage.removeItem(LEGACY_REPLICA_FAILURES_STORAGE_KEY);
        legacyLocalStorageCleared = true;
      } catch {}
    }

    return {
      migratedCount: stagedMap.size,
      ambiguousCount,
      verified: true,
      legacyLocalStorageCleared
    };
  } catch {
    return {
      migratedCount: 0,
      ambiguousCount: 0,
      verified: false,
      legacyLocalStorageCleared: false
    };
  }
}

export async function estimateDurableStorageQuota(): Promise<StorageQuotaStatus> {
  try {
    const nav = typeof globalThis !== 'undefined' ? (globalThis as any).navigator : undefined;
    if (!nav?.storage || typeof nav.storage.estimate !== 'function') {
      return {
        supported: false,
        usageBytes: 0,
        quotaBytes: 0,
        usageRatio: 0,
        remainingBytes: Number.MAX_SAFE_INTEGER,
        lowSpaceWarning: false,
        criticalSpaceBlocked: false
      };
    }
    const est = await nav.storage.estimate();
    const usageBytes = Math.max(0, Number(est?.usage || 0));
    const quotaBytes = Math.max(0, Number(est?.quota || 0));
    if (quotaBytes <= 0) {
      return {
        supported: true,
        usageBytes,
        quotaBytes,
        usageRatio: 0,
        remainingBytes: Number.MAX_SAFE_INTEGER,
        lowSpaceWarning: false,
        criticalSpaceBlocked: false
      };
    }
    const usageRatio = usageBytes / quotaBytes;
    const remainingBytes = Math.max(0, quotaBytes - usageBytes);
    const lowSpaceWarning = usageRatio >= 0.85 || remainingBytes < 5 * 1024 * 1024;
    const criticalSpaceBlocked = usageRatio >= 0.98 || remainingBytes < 256 * 1024;
    return {
      supported: true,
      usageBytes,
      quotaBytes,
      usageRatio,
      remainingBytes,
      lowSpaceWarning,
      criticalSpaceBlocked,
      ...(criticalSpaceBlocked
        ? { message: '本機儲存空間嚴重不足（剩餘低於 256KB），已禁止新增離線交易，請立即清理磁碟空間並完成雲端同步。' }
        : lowSpaceWarning
        ? { message: '本機儲存空間即將不足，請儘速保持網路連線以完成待傳交易同步。' }
        : {})
    };
  } catch {
    return {
      supported: false,
      usageBytes: 0,
      quotaBytes: 0,
      usageRatio: 0,
      remainingBytes: Number.MAX_SAFE_INTEGER,
      lowSpaceWarning: false,
      criticalSpaceBlocked: false
    };
  }
}

/**
 * 跨瀏覽器分頁同步互斥租約鎖：
 * 確保同一瀏覽器開啟多個分頁時，僅有一個分頁執行 reconcilePendingAtomicOps，杜絕多分頁重複送單。
 */
export function acquireCrossTabSyncLease(ownerId: string, ttlMs = 15000): boolean {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    if (!storage) return true;
    const now = Date.now();
    const raw = storage.getItem(CROSS_TAB_LEASE_KEY);
    if (raw) {
      const existing = JSON.parse(raw);
      if (
        existing &&
        typeof existing.ownerId === 'string' &&
        existing.ownerId !== ownerId &&
        typeof existing.expiresAt === 'number' &&
        existing.expiresAt > now
      ) {
        return false;
      }
    }
    const lease = { ownerId, acquiredAt: now, expiresAt: now + ttlMs };
    storage.setItem(CROSS_TAB_LEASE_KEY, JSON.stringify(lease));
    const verify = storage.getItem(CROSS_TAB_LEASE_KEY);
    if (!verify) return true;
    const parsed = JSON.parse(verify);
    return parsed?.ownerId === ownerId;
  } catch {
    return true;
  }
}

export function releaseCrossTabSyncLease(ownerId: string): void {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    if (!storage) return;
    const raw = storage.getItem(CROSS_TAB_LEASE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed?.ownerId === ownerId) {
      storage.removeItem(CROSS_TAB_LEASE_KEY);
    }
  } catch {}
}

export function broadcastQueueChangeAcrossTabs(
  ownerId: string,
  event: {
    type: 'queue_updated' | 'op_confirmed' | 'op_conflicted';
    opId?: string;
    queueKey?: string;
    pendingCount?: number;
    conflictCount?: number;
  }
): void {
  try {
    if (typeof globalThis !== 'undefined' && typeof (globalThis as any).BroadcastChannel === 'function') {
      const ch = new (globalThis as any).BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
      ch.postMessage({ ...event, ownerId, timestamp: Date.now() });
      ch.close();
    }
  } catch {}
}
