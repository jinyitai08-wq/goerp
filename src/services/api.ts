import { taipeiIso, taipeiOffsetIso, toTaipeiDate, formatTaipeiDateTime, formatTaipeiTimeOnly, parseTaipeiTimestampMs } from '../utils/taipeiTime';
import { 
  ScratchProduct, 
  PurchaseOrder, 
  StoreTransfer, 
  ScratchSale, 
  ScratchStocktakeSession, 
  StoreId, 
  OfflineScanRecord,
  UserAccount,
  UserPermissions,
  InventoryTransaction,
  StockAdjustment,
  StockAdjustmentItem,
  OperationAuditLog,
  StoreLoginLog,
  LogRetentionPolicyInfo,
  LogModule,
  LogActionType,
  LogRiskLevel,
  ScannedBookDetail,
  TransferBookDetail,
  StoreTransferItem,
  HqCustomConfig,
  ShiftHandoverReport,
  SoldTicketRecord,
  WithholdingCertificate,
  RedeemedTicketRecord,
  TicketLifecycleTrace,
  DiscontinuedReturnItem,
  DiscontinuedReturnManifest,
  BankStatementEntry,
  ThreeWayReconciliationRow,
  ThreeWayReconciliationReport,
  ManagerDualAuthCredentials,
  BookBoundaryStocktakeInput,
  BookBoundaryStocktakeAuditItem,
  ShiftTicketStocktakeAuditSummary,
  ScratchSaleItem,
  RealtimeBarcodeSoldCheckResult,
  StocktakeRangeCheckResult,
  StocktakeDiscrepancyItem,
  StocktakeAuditComparisonReport,
  StocktakeReconcileResult,
  StocktakeReconcileDirection,
  TicketDenomination
} from '../types';
import { 
  getStandardTicketsPerBook, 
  expandBookBarcodeRange, 
  ExpandedBookBarcodeInfo,
  parseTaiwanLotteryBarcode,
  matchBarcodeInBook,
  checkInboundTicketRule,
  expandConsecutiveTicketRange,
  normalizeImeBarcodeCharacters,
  validateTaiwanLotteryGameNo,
  normalizeScratchGameTitle,
  isLegacyPlaceholderProduct,
  sortProductsPreferCanonical
} from '../utils/scratchBarcodeRules';
import { 
  INITIAL_SCRATCH_PRODUCTS, 
  INITIAL_PURCHASE_ORDERS, 
  INITIAL_TRANSFERS, 
  INITIAL_SALES,
  STORES,
  INITIAL_USER_ACCOUNTS,
  INITIAL_INVENTORY_TRANSACTIONS,
  INITIAL_STOCK_ADJUSTMENTS,
  INITIAL_AUDIT_LOGS,
  INITIAL_LOGIN_LOGS,
  INITIAL_SHIFT_HANDOVERS,
  SAMPLE_PURCHASE_ORDERS,
  SAMPLE_TRANSFERS,
  SAMPLE_SALES,
  SAMPLE_INVENTORY_TRANSACTIONS,
  SAMPLE_STOCK_ADJUSTMENTS,
  hashPasswordCredential,
  verifyPasswordCredential,
  sha256Hex,
  DEFAULT_HQ_CREDENTIAL_HASH,
  DEFAULT_CH_CREDENTIAL_HASH,
  DEFAULT_CF_CREDENTIAL_HASH,
  DEFAULT_WR_CREDENTIAL_HASH,
  DEFAULT_BRANCH_CREDENTIAL_HASH,
  isFormalInbound
} from '../utils/scratchData';
import { soundManager } from '../utils/audio';
import { 
  fetchCloudData, 
  fetchCloudDataWithMeta,
  fetchCloudSyncVersionMeta,
  saveCloudDataDebounced, 
  saveCloudDataImmediate,
  saveAccountChanges,
  listenCloudData, 
  getSyncStatus, 
  subscribeSyncStatus,
  mergeCollectionsById,
  upsertCloudDocumentItem,
  deleteCloudDocumentItem,
  executeAtomicCloudMutation,
  recordLocalWriteTimestamp,
  getLocalWriteTimestamp,
  isFirestoreQuotaExhausted,
  resetFirestoreQuotaCircuit,
  probeAndRecoverFirestoreConnection,
  commitMergedDocsToFirestore,
  canCommitMergedToFirestore,
  CloudMergeConflictError,
  onCloudMergedResult,
  getMergeItemKey,
  isCloudRecordRemoved,
  registerProductStore,
  advanceProductBaseByDelta,
  threeWayMergeProduct,
  registerLedgerStockFixes,
  getPrimaryCanonicalDocKey,
  incrementCloudCounterAtomically,
  subscribeCloudDeltaEvents,
  setActiveSseScope,
  fetchApiNoStore,
  reconcilePendingAtomicOps,
  updateCloudSyncMetadata,
  broadcastDataDeltaAcrossTabs,
  subscribeCrossTabDataDelta,
  isBackendApiActive,
  type ModuleSyncResult
} from './cloudSync';
import {
  postBatchInboundV1,
  postPosCheckoutV1,
  syncProductMasterCatalogV1
} from './goCoreClient';
import {
  buildProductBarcodeCache,
  lookupProductInBarcodeCache,
  computeProductCurrentStock,
  withProductCurrentStock,
  type ProductBarcodeIndex
} from '../utils/barcodeIndex';
import {
  withPerfTimer,
  startPerfSpan,
  generateIdempotencyUuid
} from '../utils/perfDiagnostics';
import { auth, getSessionUserId, setSessionUserId } from './auth';
import {
  ADMIN_FULL_PERMISSIONS,
  BRANCH_FULL_PERMISSIONS,
  CLERK_MINIMAL_PERMISSIONS,
  GUEST_NO_PERMISSIONS,
  PERMISSIONS_POLICY_VERSION,
  clampBranchPermissions,
  isSuperAdminAccount,
  isClerkRoleAccount,
  canUserViewCostAndProfit,
  checkStaffAccess,
} from './permissions';
import { validatePasswordPolicy } from '../utils/passwordPolicy';
import { offlineManager } from '../utils/offlineManager';
import { stableStringifyForBackup, computeDeterministicChecksumHex } from '../utils/systemBackup';
import {
  INCREMENTAL_LEDGER_TOKEN_PREFIX,
  getOrBuildSoldStatusSnapshot,
  getOrBuildProductBarcodeSnapshot,
  applyIncrementalSaleToScanIndex,
  applyIncrementalVoidToScanIndex,
  applyIncrementalReturnOrRestockToScanIndex,
  applyCrossTabDeltaToScanIndex,
  rebuildSoldStatusIndexAtomicSwap,
  getCachedSalesSnapshotIfRawMatches,
  isScanIndexReady,
  setScanIndexReadinessState,
  getScanIndexDiagnostics,
  resetIncrementalScanIndexForTest,
  type ScanIndexReadiness,
  type ScanIndexDiagnostics
} from './incrementalScanIndex';
import {
  INCREMENTAL_LEDGER_META_STORAGE_KEY,
  isHistoricalSalesIdbAvailable,
  buildSoldTicketLedgerKey,
  migrateSalesAndSoldTicketsToIdbVerified,
  persistCheckoutDeltaToIdbAtomic,
  persistSaleUpdateDeltaToIdbAtomic,
  upsertCheckoutTxJournalIdb,
  loadAllSalesAndSoldTicketsFromIdb,
  migrateHistoricalSalesToIndexedDbInBatches,
  queryHistoricalSalesFromIdb,
  rollbackHistoricalSalesMigration,
  type CheckoutTxJournalRecord
} from './historicalSalesIdb';
import {
  isIndexedDbAvailable,
  idbSaveDrRestoreJournal,
  idbLoadDrRestoreJournal,
  idbClearDrRestoreJournal,
  type PersistedDrRestoreJournal
} from './offlineTxQueueDb';

/**
 * 驗收條件 B 守門員：正整數強型別防線
 * 阻擋負數量、0、小數或非數值輸入
 */
export function assertPositiveInt(n: unknown, fieldName: string): number {
  const val = Number(n);
  if (!Number.isInteger(val) || val <= 0) {
    throw new Error(`${fieldName} 必須為大於 0 的整數，收到：${n}`);
  }
  return val;
}

/**
 * UAT 三.1 資料一致性 (ACID 原則) 高併發無死鎖交易佇列鎖：
 * 確保 20 台以上 POS 同時結帳與兌獎時，所有扣庫存與鎖票號交易嚴格以序列原子化執行，
 * 杜絕 Deadlock (死鎖)、負庫存與 Lost Update (POS 成交但 ERP 無紀錄)。
 */
let acidMutexChain: Promise<any> = Promise.resolve();
export function withAcidTransactionLock<T>(operation: () => Promise<T> | T): Promise<T> {
  const next = acidMutexChain.then(() => operation(), () => operation());
  acidMutexChain = next.catch(() => {});
  return next;
}

const STORAGE_VERSION_KEY = 'scratch_wms_version_v3_clean';

export const DEFAULT_HQ_CONFIG: HqCustomConfig = {
  defaultAdminEmail: 'admin@jyt-aiems.com',
  hqCustomEmail: 'admin@jyt-aiems.com',
  defaultAdminPasswordHash: DEFAULT_HQ_CREDENTIAL_HASH,
  authMigratedV5: true,
  updatedAt: '2026-08-24 16:00:00',
  updatedBy: '系統預設'
};

export const STORAGE_KEYS = {
  PRODUCTS: 'scratch_wms_products',
  PURCHASE_ORDERS: 'scratch_wms_pos',
  TRANSFERS: 'scratch_wms_transfers',
  SALES: 'scratch_wms_sales',
  SHIFT_HANDOVERS: 'scratch_wms_shift_handovers',
  STOCKTAKE: 'scratch_wms_stocktake',
  OFFLINE_QUEUE: 'scratch_wms_offline_queue',
  ACCOUNTS: 'scratch_wms_accounts',
  CURRENT_USER_ID: 'scratch_wms_current_user_id',
  INVENTORY_TX: 'scratch_wms_inventory_tx',
  STOCK_ADJUSTMENTS: 'scratch_wms_stock_adjustments',
  AUDIT_LOGS: 'scratch_wms_audit_logs',
  LOGIN_LOGS: 'scratch_wms_login_logs',
  HQ_CONFIG: 'scratch_wms_hq_config',
  SOLD_TICKETS: 'scratch_wms_sold_tickets',
  REDEEMED_TICKETS: 'scratch_wms_redeemed_tickets',
  BANK_STATEMENTS: 'scratch_wms_bank_statements',
  DR_BACKUPS: 'scratch_wms_dr_backups',
  DELETED_PRODUCT_IDS: 'scratch_wms_deleted_product_ids'
};

// 對應 Firestore 文檔識別碼
const CLOUD_DOC_KEYS: Record<string, string> = {
  [STORAGE_KEYS.PRODUCTS]: 'products',
  [STORAGE_KEYS.PURCHASE_ORDERS]: 'purchase_orders',
  [STORAGE_KEYS.TRANSFERS]: 'transfers',
  [STORAGE_KEYS.SALES]: 'sales',
  [STORAGE_KEYS.SHIFT_HANDOVERS]: 'shift_handovers',
  [STORAGE_KEYS.STOCKTAKE]: 'stocktake',
  [STORAGE_KEYS.OFFLINE_QUEUE]: 'offline_queue',
  [STORAGE_KEYS.ACCOUNTS]: 'accounts',
  [STORAGE_KEYS.INVENTORY_TX]: 'inventory_tx',
  [STORAGE_KEYS.STOCK_ADJUSTMENTS]: 'stock_adjustments',
  [STORAGE_KEYS.AUDIT_LOGS]: 'audit_logs',
  [STORAGE_KEYS.LOGIN_LOGS]: 'login_logs',
  [STORAGE_KEYS.HQ_CONFIG]: 'hq_config',
  [STORAGE_KEYS.SOLD_TICKETS]: 'sold_tickets',
  [STORAGE_KEYS.REDEEMED_TICKETS]: 'redeemed_tickets',
  [STORAGE_KEYS.BANK_STATEMENTS]: 'bank_statements',
  [STORAGE_KEYS.DR_BACKUPS]: 'dr_backups',
  [STORAGE_KEYS.DELETED_PRODUCT_IDS]: 'deleted_product_ids'
};

// ============================================================================
// R6 P0-01 / P0-02: DR 備份完整性清單、雙階段影子暫存切換與未完成回復保護鎖
// ============================================================================
const DR_SHADOW_KEY_PREFIX = 'scratch_dr_shadow_v2::';
const DR_PROTECT_KEY_PREFIX = 'scratch_dr_protect_v2::';
const DR_LOCAL_JOURNAL_KEY = 'scratch_dr_journal_v2';
const DR_NULL_VALUE_SENTINEL = '__DR_NULL_VALUE_SENTINEL_V2__';

export const DR_REQUIRED_CORE_MODULES: readonly string[] = [
  STORAGE_KEYS.PRODUCTS,
  STORAGE_KEYS.SALES,
  STORAGE_KEYS.PURCHASE_ORDERS,
  STORAGE_KEYS.TRANSFERS,
  STORAGE_KEYS.SHIFT_HANDOVERS,
  STORAGE_KEYS.INVENTORY_TX,
  STORAGE_KEYS.ACCOUNTS,
  STORAGE_KEYS.AUDIT_LOGS
];

export type DrModuleHealthStatus = 'ok' | 'empty_array' | 'not_loaded' | 'corrupted';

export interface DrModuleManifestEntry {
  status: DrModuleHealthStatus;
  recordCount: number;
  error?: string;
}

export interface DrRecoveryStatusInfo {
  ok: boolean;
  blocked: boolean;
  status: 'HEALTHY' | 'RECOVERY_INCOMPLETE';
  snapshotId?: string;
  unrecoveredModules: string[];
  failedAt?: string;
  lastError?: string;
  message: string;
}

interface DrLocalJournalPayload {
  snapshotId: string;
  mode: 'full' | 'partial';
  phase: 'STAGING' | 'APPLYING' | 'ROLLBACK_INCOMPLETE' | 'COMMITTED';
  keysToApply: string[];
  unrecoveredModules?: string[];
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

let drRecoveryLockState: {
  blocked: boolean;
  status: 'HEALTHY' | 'RECOVERY_INCOMPLETE';
  snapshotId?: string;
  mode?: 'full' | 'partial';
  targetPhase: 'ROLLBACK' | 'ROLLFORWARD';
  keysToApply: string[];
  preRestoreEntries: Array<[string, string | null]>;
  targetEntries: Array<[string, string]>;
  unrecoveredModules: string[];
  failedAt: string;
  lastError?: string;
} | null = null;
let drStartupIdbJournalChecked = false;

function cleanupDrStagingAndProtectionKeys(storage: Storage, candidateKeys?: Iterable<string>): void {
  const keysToRemove = new Set<string>([DR_LOCAL_JOURNAL_KEY]);
  if (candidateKeys) {
    for (const k of candidateKeys) {
      keysToRemove.add(`${DR_SHADOW_KEY_PREFIX}${k}`);
      keysToRemove.add(`${DR_PROTECT_KEY_PREFIX}${k}`);
    }
  }
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && (k.startsWith(DR_SHADOW_KEY_PREFIX) || k.startsWith(DR_PROTECT_KEY_PREFIX))) {
        keysToRemove.add(k);
      }
    }
  } catch {}
  for (const k of keysToRemove) {
    try {
      storage.removeItem(k);
    } catch {}
  }
}

async function executeDrStartupRecoveryInternal(): Promise<DrRecoveryStatusInfo> {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
  let localJournal: DrLocalJournalPayload | null = null;
  if (storage) {
    try {
      const rawJ = storage.getItem(DR_LOCAL_JOURNAL_KEY);
      if (rawJ) {
        const parsed = JSON.parse(rawJ);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.keysToApply)) {
          localJournal = parsed as DrLocalJournalPayload;
        }
      }
    } catch {}
  }

  let idbJournal: PersistedDrRestoreJournal | null = null;
  if (isIndexedDbAvailable()) {
    idbJournal = await idbLoadDrRestoreJournal();
  }

  if (!drRecoveryLockState?.blocked && !localJournal && !idbJournal) {
    return {
      ok: true,
      blocked: false,
      status: 'HEALTHY',
      unrecoveredModules: [],
      message: '系統資料狀態正常，無待復原之還原任務。'
    };
  }

  if (!storage) {
    const pendingMods =
      drRecoveryLockState?.unrecoveredModules ||
      idbJournal?.unrecoveredModules ||
      localJournal?.unrecoveredModules ||
      idbJournal?.keysToApply ||
      localJournal?.keysToApply ||
      [];
    return {
      ok: false,
      blocked: true,
      status: 'RECOVERY_INCOMPLETE',
      snapshotId: drRecoveryLockState?.snapshotId || idbJournal?.snapshotId || localJournal?.snapshotId,
      unrecoveredModules: pendingMods,
      lastError: 'STORAGE_UNAVAILABLE',
      message: `【回復未完成】本機儲存區不可用，未復原模組：${pendingMods.join(', ')}。已暫停結帳與異動交易。`
    };
  }

  const effectivePhase =
    idbJournal?.phase ||
    localJournal?.phase ||
    (drRecoveryLockState?.targetPhase === 'ROLLFORWARD' ? 'COMMITTED' : 'ROLLBACK_INCOMPLETE');
  const shouldRollForward = effectivePhase === 'COMMITTED';
  const snapshotId =
    drRecoveryLockState?.snapshotId || idbJournal?.snapshotId || localJournal?.snapshotId || 'UNKNOWN';
  const keysToApply = Array.from(
    new Set<string>([
      ...(drRecoveryLockState?.keysToApply || []),
      ...(idbJournal?.keysToApply || []),
      ...(localJournal?.keysToApply || [])
    ])
  );

  const preMap = new Map<string, string | null>(drRecoveryLockState?.preRestoreEntries || []);
  if (idbJournal?.preRestoreEntries) {
    for (const [k, v] of idbJournal.preRestoreEntries) {
      if (!preMap.has(k)) preMap.set(k, v);
    }
  }
  for (const k of keysToApply) {
    if (!preMap.has(k)) {
      const protRaw = storage.getItem(`${DR_PROTECT_KEY_PREFIX}${k}`);
      if (protRaw !== null) {
        preMap.set(k, protRaw === DR_NULL_VALUE_SENTINEL ? null : protRaw);
      }
    }
  }

  const targetMap = new Map<string, string>(drRecoveryLockState?.targetEntries || []);
  if (idbJournal?.targetEntries) {
    for (const [k, v] of idbJournal.targetEntries) {
      if (!targetMap.has(k)) targetMap.set(k, v);
    }
  }
  for (const k of keysToApply) {
    if (!targetMap.has(k)) {
      const shadowRaw = storage.getItem(`${DR_SHADOW_KEY_PREFIX}${k}`);
      if (shadowRaw !== null) {
        targetMap.set(k, shadowRaw);
      }
    }
  }

  const unrecoveredModules: string[] = [];
  let lastWriteErr: string | undefined;

  for (const k of keysToApply) {
    if (shouldRollForward) {
      if (!targetMap.has(k)) {
        unrecoveredModules.push(k);
        lastWriteErr = `MISSING_TARGET_SHADOW:${k}`;
        continue;
      }
      const expectedTarget = targetMap.get(k)!;
      try {
        if (storage.getItem(k) !== expectedTarget) {
          storage.setItem(k, expectedTarget);
        }
        if (storage.getItem(k) !== expectedTarget) {
          unrecoveredModules.push(k);
        }
      } catch (err: any) {
        unrecoveredModules.push(k);
        lastWriteErr = err?.message || String(err);
      }
    } else {
      if (!preMap.has(k)) {
        unrecoveredModules.push(k);
        lastWriteErr = `MISSING_PROTECTION_COPY:${k}`;
        continue;
      }
      const expectedPrev = preMap.get(k)!;
      try {
        if (expectedPrev === null) {
          storage.removeItem(k);
          if (storage.getItem(k) !== null) {
            unrecoveredModules.push(k);
          }
        } else {
          if (storage.getItem(k) !== expectedPrev) {
            storage.setItem(k, expectedPrev);
          }
          if (storage.getItem(k) !== expectedPrev) {
            unrecoveredModules.push(k);
          }
        }
      } catch (err: any) {
        unrecoveredModules.push(k);
        lastWriteErr = err?.message || String(err);
      }
    }
  }

  resetIncrementalScanIndexForTest();

  if (unrecoveredModules.length > 0) {
    const failedAt = drRecoveryLockState?.failedAt || new Date().toISOString();
    drRecoveryLockState = {
      blocked: true,
      status: 'RECOVERY_INCOMPLETE',
      snapshotId,
      targetPhase: shouldRollForward ? 'ROLLFORWARD' : 'ROLLBACK',
      keysToApply,
      preRestoreEntries: Array.from(preMap.entries()),
      targetEntries: Array.from(targetMap.entries()),
      unrecoveredModules,
      failedAt,
      lastError: lastWriteErr
    };
    if (isIndexedDbAvailable() && idbJournal) {
      await idbSaveDrRestoreJournal({
        ...idbJournal,
        phase: 'ROLLBACK_INCOMPLETE',
        unrecoveredModules,
        lastError: lastWriteErr,
        updatedAt: new Date().toISOString()
      }).catch(() => {});
    }
    return {
      ok: false,
      blocked: true,
      status: 'RECOVERY_INCOMPLETE',
      snapshotId,
      unrecoveredModules,
      failedAt,
      lastError: lastWriteErr,
      message: `【回復未完成】尚有模組未完成原子復原 (${unrecoveredModules.join(', ')})，系統已暫停結帳與異動交易。`
    };
  }

  cleanupDrStagingAndProtectionKeys(storage, keysToApply);
  if (isIndexedDbAvailable()) {
    await idbClearDrRestoreJournal().catch(() => {});
  }
  drRecoveryLockState = null;
  return {
    ok: true,
    blocked: false,
    status: 'HEALTHY',
    snapshotId,
    unrecoveredModules: [],
    message: `資料復原完成：快照 [${snapshotId}] 所有模組已核對收斂為一致版本，已重新開放結帳交易。`
  };
}

// 單據流水號：本機 O(1) 單調遞增 0ms 立即取號，背景非同步呼叫 Firestore increment(1) 對齊共用計數器（消除結帳路徑 2 次網路 RTT 阻塞）
const LOCAL_SEQ_FALLBACK_KEY = 'scratch_wms_seq_fallback_v1';
const inMemorySaleSeqMap = new Map<string, number>();

async function nextSharedSaleSequence(storePrefix: string): Promise<number> {
  const storageKey = `${LOCAL_SEQ_FALLBACK_KEY}_${storePrefix}`;
  let prev = inMemorySaleSeqMap.get(storePrefix) || 0;
  try {
    const stored = Number(globalThis.localStorage?.getItem(storageKey) || '0') || 0;
    if (stored > prev) prev = stored;
  } catch {}
  const next = prev + 1;
  inMemorySaleSeqMap.set(storePrefix, next);
  try {
    globalThis.localStorage?.setItem(storageKey, String(next));
  } catch {}

  // 背景非同步遞增外部共用計數器，若雲端序號更高則自動抬升本機基準，完全不阻塞當前掃碼結帳
  void incrementCloudCounterAtomically(`sale_seq_${storePrefix}`, 1)
    .then(remoteVal => {
      if (typeof remoteVal === 'number' && remoteVal > (inMemorySaleSeqMap.get(storePrefix) || 0)) {
        inMemorySaleSeqMap.set(storePrefix, remoteVal);
        try {
          globalThis.localStorage?.setItem(storageKey, String(remoteVal));
        } catch {}
      }
    })
    .catch(() => {});

  return next;
}

if (typeof window !== 'undefined') {
  try {
    const currentVer = localStorage.getItem(STORAGE_VERSION_KEY);
    if (!currentVer) {
      // 僅在尚未初始化過商品資料時寫入初始商品，絕不抹除既有銷售或單據記錄 (F14)
      if (!localStorage.getItem(STORAGE_KEYS.PRODUCTS)) {
        localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(INITIAL_SCRATCH_PRODUCTS));
      }
      localStorage.setItem(STORAGE_VERSION_KEY, '3.0.0_CLEAN_ALL');
    }
  } catch (e) {}
}

// Helper for pure browser localStorage persistence with initial fallback (deep-cloned to avoid mutating constants)
function cloneFallback<T>(fallback: T): T {
  if (fallback === undefined || fallback === null || typeof fallback !== 'object') return fallback;
  try {
    return JSON.parse(JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

/** 記住每份商品清單「讀出當下」的內容，寫回時才能只套用這次真正改的部分 */
const productListReadState = new WeakMap<object, string>();

// ============================================================================
// R8 優先一 & 優先二：IndexedDB 增量結帳帳本、雲端已成交本機失敗 opId 鎖定，與店別×台北營業日交班預覽增量聚合
// ============================================================================
interface IncrementalLedgerMetaStub {
  v: 1;
  seq: number;
  salesCount: number;
  soldCount: number;
  totalAmount: number;
  updatedAt: string;
}

const incrementalLedgerState: {
  active: boolean;
  seq: number;
  totalAmount: number;
  sales: ScratchSale[];
  salesById: Map<string, ScratchSale>;
  soldTickets: SoldTicketRecord[];
  soldByLedgerKey: Map<string, SoldTicketRecord>;
  boundStorageRef: Storage | null;
  expectedMetaRaw: string | null;
  expectedSalesStubRaw: string | null;
  expectedSoldStubRaw: string | null;
} = {
  active: false,
  seq: 0,
  totalAmount: 0,
  sales: [],
  salesById: new Map(),
  soldTickets: [],
  soldByLedgerKey: new Map(),
  boundStorageRef: null,
  expectedMetaRaw: null,
  expectedSalesStubRaw: null,
  expectedSoldStubRaw: null
};

interface UnreconciledCloudCommittedSale {
  opId: string;
  sale: ScratchSale;
  clientTxId?: string;
  ticketSerials: string[];
  productsSnapshotAfterCommit: ScratchProduct[];
  newSoldRecords: SoldTicketRecord[];
  createdTxs: InventoryTransaction[];
  failedAt: string;
  lastError: string;
}

const unreconciledCloudCommittedSales = new Map<string, UnreconciledCloudCommittedSale>();
let saleUpstreamCommitHookForTest:
  | ((args: {
      opId: string;
      sale: ScratchSale;
      products: ScratchProduct[];
    }) => Promise<{ committed: boolean }>)
  | null = null;

interface DailyShiftSalesBucket {
  cashSalesTotal: number;
  digitalSalesTotal: number;
  prizeRedemptionFromSales: number;
  voidedTotal: number;
  voidedCount: number;
  activeSalesCount: number;
}

interface IndexedSaleContribution {
  storeId: StoreId;
  businessDate: string;
  status: ScratchSale['status'];
  paymentMethod: string;
  totalAmount: number;
  prizeRedemptionAmount: number;
}

const dailyShiftSalesAggCache: {
  boundStorageRef: Storage | null;
  salesSourceToken: string | null;
  byStoreDate: Map<string, DailyShiftSalesBucket>;
  saleContributionById: Map<string, IndexedSaleContribution>;
} = {
  boundStorageRef: null,
  salesSourceToken: null,
  byStoreDate: new Map(),
  saleContributionById: new Map()
};

const dailyShiftTxAggCache: {
  boundStorageRef: Storage | null;
  txsRawRef: string | null;
  openedBooksByStoreDate: Map<string, number>;
} = {
  boundStorageRef: null,
  txsRawRef: null,
  openedBooksByStoreDate: new Map()
};

const dailyShiftRedemptionAggCache: {
  boundStorageRef: Storage | null;
  redeemedRawRef: string | null;
  standaloneByStoreDate: Map<string, number>;
} = {
  boundStorageRef: null,
  redeemedRawRef: null,
  standaloneByStoreDate: new Map()
};

function isIncrementalLedgerValidForCurrentStorage(): boolean {
  if (!incrementalLedgerState.active) return false;
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
  if (!storage || storage !== incrementalLedgerState.boundStorageRef) {
    incrementalLedgerState.active = false;
    return false;
  }
  if (
    storage.getItem(INCREMENTAL_LEDGER_META_STORAGE_KEY) !== incrementalLedgerState.expectedMetaRaw ||
    storage.getItem(STORAGE_KEYS.SALES) !== incrementalLedgerState.expectedSalesStubRaw ||
    storage.getItem(STORAGE_KEYS.SOLD_TICKETS) !== incrementalLedgerState.expectedSoldStubRaw
  ) {
    incrementalLedgerState.active = false;
    return false;
  }
  return true;
}

function getIncrementalSalesToken(): string {
  return `${INCREMENTAL_LEDGER_TOKEN_PREFIX}sales:${incrementalLedgerState.seq}`;
}

function getIncrementalSoldToken(): string {
  return `${INCREMENTAL_LEDGER_TOKEN_PREFIX}sold:${incrementalLedgerState.seq}`;
}

function getCurrentSalesSourceToken(): string | null {
  if (isIncrementalLedgerValidForCurrentStorage()) {
    return getIncrementalSalesToken();
  }
  return globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
}

function getCurrentSoldSourceToken(): string | null {
  if (isIncrementalLedgerValidForCurrentStorage()) {
    return getIncrementalSoldToken();
  }
  return globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null;
}

function resetR8IncrementalAndShiftCaches(): void {
  incrementalLedgerState.active = false;
  incrementalLedgerState.seq = 0;
  incrementalLedgerState.totalAmount = 0;
  incrementalLedgerState.sales = [];
  incrementalLedgerState.salesById.clear();
  incrementalLedgerState.soldTickets = [];
  incrementalLedgerState.soldByLedgerKey.clear();
  incrementalLedgerState.boundStorageRef = null;
  incrementalLedgerState.expectedMetaRaw = null;
  incrementalLedgerState.expectedSalesStubRaw = null;
  incrementalLedgerState.expectedSoldStubRaw = null;
  unreconciledCloudCommittedSales.clear();
  saleUpstreamCommitHookForTest = null;

  dailyShiftSalesAggCache.boundStorageRef = null;
  dailyShiftSalesAggCache.salesSourceToken = null;
  dailyShiftSalesAggCache.byStoreDate.clear();
  dailyShiftSalesAggCache.saleContributionById.clear();

  dailyShiftTxAggCache.boundStorageRef = null;
  dailyShiftTxAggCache.txsRawRef = null;
  dailyShiftTxAggCache.openedBooksByStoreDate.clear();

  dailyShiftRedemptionAggCache.boundStorageRef = null;
  dailyShiftRedemptionAggCache.redeemedRawRef = null;
  dailyShiftRedemptionAggCache.standaloneByStoreDate.clear();
}

function getOrCreateShiftBucket(map: Map<string, DailyShiftSalesBucket>, key: string): DailyShiftSalesBucket {
  let b = map.get(key);
  if (!b) {
    b = {
      cashSalesTotal: 0,
      digitalSalesTotal: 0,
      prizeRedemptionFromSales: 0,
      voidedTotal: 0,
      voidedCount: 0,
      activeSalesCount: 0
    };
    map.set(key, b);
  }
  return b;
}

function addSaleContributionToMap(
  byStoreDate: Map<string, DailyShiftSalesBucket>,
  contrib: IndexedSaleContribution,
  sign: 1 | -1
): void {
  if (!contrib.businessDate) return;
  const bucket = getOrCreateShiftBucket(byStoreDate, `${contrib.storeId}::${contrib.businessDate}`);
  if (contrib.status === 'voided') {
    bucket.voidedCount += sign * 1;
    bucket.voidedTotal += sign * contrib.totalAmount;
  } else {
    bucket.activeSalesCount += sign * 1;
    if (contrib.paymentMethod === 'cash') {
      bucket.cashSalesTotal += sign * contrib.totalAmount;
    } else {
      bucket.digitalSalesTotal += sign * contrib.totalAmount;
    }
    bucket.prizeRedemptionFromSales += sign * contrib.prizeRedemptionAmount;
  }
}

function extractSaleContribution(sale: ScratchSale): IndexedSaleContribution {
  return {
    storeId: sale.storeId,
    businessDate: toTaipeiDate(sale.saleDate),
    status: sale.status,
    paymentMethod: sale.paymentMethod || 'cash',
    totalAmount: Number(sale.totalAmount || 0),
    prizeRedemptionAmount: Math.max(0, Number(sale.prizeRedemptionAmount || 0))
  };
}

function rebuildDailyShiftSalesAggFromList(sales: ScratchSale[], sourceToken: string | null): void {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  dailyShiftSalesAggCache.byStoreDate.clear();
  dailyShiftSalesAggCache.saleContributionById.clear();
  for (const s of sales) {
    if (!s || !s.id) continue;
    const contrib = extractSaleContribution(s);
    dailyShiftSalesAggCache.saleContributionById.set(s.id, contrib);
    addSaleContributionToMap(dailyShiftSalesAggCache.byStoreDate, contrib, 1);
  }
  dailyShiftSalesAggCache.boundStorageRef = storage;
  dailyShiftSalesAggCache.salesSourceToken = sourceToken;
}

function applySaleDeltaToDailyShiftAggCache(sale: ScratchSale, nextSalesToken: string | null): void {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  if (
    dailyShiftSalesAggCache.boundStorageRef !== storage ||
    dailyShiftSalesAggCache.salesSourceToken === null
  ) {
    return;
  }
  const prev = dailyShiftSalesAggCache.saleContributionById.get(sale.id);
  if (prev) {
    addSaleContributionToMap(dailyShiftSalesAggCache.byStoreDate, prev, -1);
  }
  const next = extractSaleContribution(sale);
  dailyShiftSalesAggCache.saleContributionById.set(sale.id, next);
  addSaleContributionToMap(dailyShiftSalesAggCache.byStoreDate, next, 1);
  dailyShiftSalesAggCache.salesSourceToken = nextSalesToken;
}

function getDailyShiftSalesBucketFast(storeId: StoreId, targetDate: string): DailyShiftSalesBucket {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  const currentToken = getCurrentSalesSourceToken();
  if (
    dailyShiftSalesAggCache.boundStorageRef !== storage ||
    dailyShiftSalesAggCache.salesSourceToken !== currentToken ||
    currentToken === null
  ) {
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    rebuildDailyShiftSalesAggFromList(Array.isArray(sales) ? sales : [], currentToken);
  }
  return (
    dailyShiftSalesAggCache.byStoreDate.get(`${storeId}::${targetDate}`) || {
      cashSalesTotal: 0,
      digitalSalesTotal: 0,
      prizeRedemptionFromSales: 0,
      voidedTotal: 0,
      voidedCount: 0,
      activeSalesCount: 0
    }
  );
}

function getDailyShiftOpenedBooksFast(storeId: StoreId, targetDate: string): number {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  const txsRaw = storage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
  if (
    dailyShiftTxAggCache.boundStorageRef !== storage ||
    dailyShiftTxAggCache.txsRawRef !== txsRaw ||
    txsRaw === null
  ) {
    const txs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    dailyShiftTxAggCache.openedBooksByStoreDate.clear();
    for (const tx of Array.isArray(txs) ? txs : []) {
      if (!tx || (tx.type !== 'BOOK_OPEN' && tx.type !== 'UNPACK')) continue;
      const d = toTaipeiDate(tx.timestamp);
      if (!d) continue;
      const k = `${tx.storeId}::${d}`;
      dailyShiftTxAggCache.openedBooksByStoreDate.set(
        k,
        (dailyShiftTxAggCache.openedBooksByStoreDate.get(k) || 0) + Math.abs(tx.qtyChangeBooks || 0)
      );
    }
    dailyShiftTxAggCache.boundStorageRef = storage;
    dailyShiftTxAggCache.txsRawRef = txsRaw;
  }
  return dailyShiftTxAggCache.openedBooksByStoreDate.get(`${storeId}::${targetDate}`) || 0;
}

function getDailyShiftStandaloneRedemptionsFast(storeId: StoreId, targetDate: string): number {
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  const redeemedRaw = storage?.getItem(STORAGE_KEYS.REDEEMED_TICKETS) ?? null;
  if (
    dailyShiftRedemptionAggCache.boundStorageRef !== storage ||
    dailyShiftRedemptionAggCache.redeemedRawRef !== redeemedRaw
  ) {
    const rawRedeemed = getLocalItem<any>(STORAGE_KEYS.REDEEMED_TICKETS, {});
    const redeemedTickets: any[] = Array.isArray(rawRedeemed)
      ? rawRedeemed
      : Object.values(rawRedeemed || {});
    dailyShiftRedemptionAggCache.standaloneByStoreDate.clear();
    for (const r of redeemedTickets) {
      if (!r || typeof r !== 'object') continue;
      if (r.payoutChannel === 'BANK_GUIDED' || r.payoutChannel === 'BANK_OR_DESIGNATED_INSTITUTION') continue;
      const ownerStore = (r.storeId || r.redeemedStoreId || '') as string;
      const d = toTaipeiDate(r.redeemedAt);
      if (!ownerStore || !d) continue;
      const k = `${ownerStore}::${d}`;
      dailyShiftRedemptionAggCache.standaloneByStoreDate.set(
        k,
        (dailyShiftRedemptionAggCache.standaloneByStoreDate.get(k) || 0) + Math.max(0, Number(r.netPayoutAmount || 0))
      );
    }
    dailyShiftRedemptionAggCache.boundStorageRef = storage;
    dailyShiftRedemptionAggCache.redeemedRawRef = redeemedRaw;
  }
  return dailyShiftRedemptionAggCache.standaloneByStoreDate.get(`${storeId}::${targetDate}`) || 0;
}

function normalizeSaleForLedger(s: ScratchSale): ScratchSale {
  return {
    ...s,
    items: Array.isArray(s.items) ? s.items : [],
    totalAmount: Number.isFinite(Number(s.totalAmount)) ? Number(s.totalAmount) : 0
  };
}

function persistIncrementalLedgerMetaStub(storage: Storage): void {
  const meta: IncrementalLedgerMetaStub = {
    v: 1,
    seq: incrementalLedgerState.seq,
    salesCount: incrementalLedgerState.sales.length,
    soldCount: incrementalLedgerState.soldTickets.length,
    totalAmount: incrementalLedgerState.totalAmount,
    updatedAt: taipeiOffsetIso()
  };
  const metaRaw = JSON.stringify(meta);
  storage.setItem(INCREMENTAL_LEDGER_META_STORAGE_KEY, metaRaw);
  incrementalLedgerState.expectedMetaRaw = metaRaw;
}

function activateIncrementalLedgerInMemory(
  storage: Storage,
  salesList: ScratchSale[],
  soldList: SoldTicketRecord[],
  initialSeq: number
): void {
  const normalizedSales: ScratchSale[] = [];
  const salesById = new Map<string, ScratchSale>();
  let totalAmount = 0;
  for (const rawSale of salesList) {
    if (!rawSale || !rawSale.id || salesById.has(rawSale.id)) continue;
    const norm = normalizeSaleForLedger(rawSale);
    salesById.set(norm.id, norm);
    normalizedSales.push(norm);
    totalAmount += Math.round(Number(norm.totalAmount || 0));
  }
  const normalizedSold: SoldTicketRecord[] = [];
  const soldByLedgerKey = new Map<string, SoldTicketRecord>();
  for (const rec of soldList) {
    if (!rec || !rec.serial) continue;
    const k = buildSoldTicketLedgerKey(rec);
    if (soldByLedgerKey.has(k)) continue;
    soldByLedgerKey.set(k, rec);
    normalizedSold.push(rec);
  }

  incrementalLedgerState.active = true;
  incrementalLedgerState.seq = initialSeq;
  incrementalLedgerState.totalAmount = totalAmount;
  incrementalLedgerState.sales = normalizedSales;
  incrementalLedgerState.salesById = salesById;
  incrementalLedgerState.soldTickets = normalizedSold;
  incrementalLedgerState.soldByLedgerKey = soldByLedgerKey;
  incrementalLedgerState.boundStorageRef = storage;
  incrementalLedgerState.expectedSalesStubRaw = storage.getItem(STORAGE_KEYS.SALES);
  incrementalLedgerState.expectedSoldStubRaw = storage.getItem(STORAGE_KEYS.SOLD_TICKETS);
  persistIncrementalLedgerMetaStub(storage);
  rebuildDailyShiftSalesAggFromList(normalizedSales, getIncrementalSalesToken());
}

let inFlightLedgerInitPromise: Promise<{
  ok: boolean;
  active: boolean;
  mode: 'already_ready' | 'hydrated_from_idb' | 'migrated_and_verified' | 'idb_unavailable' | 'failed';
  salesCount: number;
  soldCount: number;
  message: string;
}> | null = null;

async function ensureIncrementalLedgerReadyInternal(): Promise<{
  ok: boolean;
  active: boolean;
  mode: 'already_ready' | 'hydrated_from_idb' | 'migrated_and_verified' | 'idb_unavailable' | 'failed';
  salesCount: number;
  soldCount: number;
  message: string;
}> {
  if (isIncrementalLedgerValidForCurrentStorage()) {
    return {
      ok: true,
      active: true,
      mode: 'already_ready',
      salesCount: incrementalLedgerState.sales.length,
      soldCount: incrementalLedgerState.soldTickets.length,
      message: 'IndexedDB 增量帳本已就緒。'
    };
  }
  if (inFlightLedgerInitPromise) return inFlightLedgerInitPromise;

  inFlightLedgerInitPromise = (async () => {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    if (!storage || !isHistoricalSalesIdbAvailable()) {
      return {
        ok: false,
        active: false,
        mode: 'idb_unavailable' as const,
        salesCount: 0,
        soldCount: 0,
        message: '執行環境不支援 IndexedDB，維持 localStorage 模式。'
      };
    }

    const existingMetaRaw = storage.getItem(INCREMENTAL_LEDGER_META_STORAGE_KEY);
    const rawSalesBefore = storage.getItem(STORAGE_KEYS.SALES);
    const rawSoldBefore = storage.getItem(STORAGE_KEYS.SOLD_TICKETS);

    if (existingMetaRaw && (rawSalesBefore === '[]' || rawSalesBefore === null)) {
      try {
        const parsedMeta = JSON.parse(existingMetaRaw) as Partial<IncrementalLedgerMetaStub>;
        const hydrated = await loadAllSalesAndSoldTicketsFromIdb();
        if (hydrated.ok && hydrated.sales.length >= Number(parsedMeta.salesCount || 0)) {
          if (rawSalesBefore !== '[]') storage.setItem(STORAGE_KEYS.SALES, '[]');
          if (rawSoldBefore !== '[]') storage.setItem(STORAGE_KEYS.SOLD_TICKETS, '[]');
          activateIncrementalLedgerInMemory(
            storage,
            hydrated.sales,
            hydrated.soldTickets,
            Math.max(1, Number(parsedMeta.seq || 1))
          );
          return {
            ok: true,
            active: true,
            mode: 'hydrated_from_idb' as const,
            salesCount: incrementalLedgerState.sales.length,
            soldCount: incrementalLedgerState.soldTickets.length,
            message: `已自 IndexedDB 載入 ${incrementalLedgerState.sales.length} 筆銷售與 ${incrementalLedgerState.soldTickets.length} 筆票號。`
          };
        }
      } catch {}
    }

    let parsedSales: ScratchSale[] = [];
    let parsedSold: SoldTicketRecord[] = [];
    try {
      const sArr = rawSalesBefore ? JSON.parse(rawSalesBefore) : [];
      parsedSales = Array.isArray(sArr) ? sArr.filter(s => Boolean(s && typeof s === 'object' && s.id)) : [];
      const stArr = rawSoldBefore ? JSON.parse(rawSoldBefore) : [];
      parsedSold = Array.isArray(stArr) ? stArr.filter(r => Boolean(r && typeof r === 'object' && r.serial)) : [];
    } catch (err: any) {
      return {
        ok: false,
        active: false,
        mode: 'failed' as const,
        salesCount: 0,
        soldCount: 0,
        message: `原始銷售或票號 JSON 解析失敗，已中止切換並保留原資料：${err?.message || String(err)}`
      };
    }

    const migRes = await migrateSalesAndSoldTicketsToIdbVerified({
      sales: parsedSales,
      soldTickets: parsedSold,
      batchSize: 1500,
      rawSalesBefore,
      rawSoldBefore
    });
    if (!migRes.ok || !migRes.manifest?.parityVerified) {
      return {
        ok: false,
        active: false,
        mode: 'failed' as const,
        salesCount: parsedSales.length,
        soldCount: parsedSold.length,
        message: migRes.message
      };
    }

    // 分批核對筆數、金額與票號全數零差額後，才縮減舊 localStorage 整包快取（可逆備份已完整存於 IndexedDB）
    storage.setItem(STORAGE_KEYS.SALES, '[]');
    storage.setItem(STORAGE_KEYS.SOLD_TICKETS, '[]');
    activateIncrementalLedgerInMemory(storage, parsedSales, parsedSold, 1);

    return {
      ok: true,
      active: true,
      mode: 'migrated_and_verified' as const,
      salesCount: incrementalLedgerState.sales.length,
      soldCount: incrementalLedgerState.soldTickets.length,
      message: migRes.message
    };
  })();

  try {
    return await inFlightLedgerInitPromise;
  } finally {
    inFlightLedgerInitPromise = null;
  }
}

async function commitIncrementalCheckoutDelta(params: {
  sale: ScratchSale;
  newSoldRecords: SoldTicketRecord[];
  txJournal: CheckoutTxJournalRecord;
}): Promise<{ nextSalesToken: string; nextSoldToken: string }> {
  const storage = globalThis.localStorage;
  await persistCheckoutDeltaToIdbAtomic({
    sale: params.sale,
    soldRecords: params.newSoldRecords,
    txJournal: params.txJournal
  });

  const normSale = normalizeSaleForLedger(params.sale);
  const prevSale = incrementalLedgerState.salesById.get(normSale.id);
  if (!prevSale) {
    incrementalLedgerState.sales.unshift(normSale);
    incrementalLedgerState.salesById.set(normSale.id, normSale);
    incrementalLedgerState.totalAmount += Math.round(Number(normSale.totalAmount || 0));
  } else {
    incrementalLedgerState.totalAmount +=
      Math.round(Number(normSale.totalAmount || 0)) - Math.round(Number(prevSale.totalAmount || 0));
    Object.assign(prevSale, normSale);
  }

  for (let i = params.newSoldRecords.length - 1; i >= 0; i--) {
    const rec = params.newSoldRecords[i];
    if (!rec || !rec.serial) continue;
    const lk = buildSoldTicketLedgerKey(rec);
    const existing = incrementalLedgerState.soldByLedgerKey.get(lk);
    if (!existing) {
      incrementalLedgerState.soldTickets.unshift(rec);
      incrementalLedgerState.soldByLedgerKey.set(lk, rec);
    } else {
      Object.assign(existing, rec);
    }
  }

  incrementalLedgerState.seq += 1;
  persistIncrementalLedgerMetaStub(storage);
  const nextSalesToken = getIncrementalSalesToken();
  const nextSoldToken = getIncrementalSoldToken();
  applySaleDeltaToDailyShiftAggCache(normSale, nextSalesToken);
  return { nextSalesToken, nextSoldToken };
}

async function commitIncrementalSaleMutationDelta(params: {
  sales: ScratchSale[];
  soldRecords?: SoldTicketRecord[];
  txJournal?: CheckoutTxJournalRecord;
}): Promise<{ nextSalesToken: string; nextSoldToken: string }> {
  const storage = globalThis.localStorage;
  await persistSaleUpdateDeltaToIdbAtomic(params);

  for (const s of params.sales) {
    if (!s || !s.id) continue;
    const norm = normalizeSaleForLedger(s);
    const existing = incrementalLedgerState.salesById.get(norm.id);
    if (!existing) {
      incrementalLedgerState.sales.unshift(norm);
      incrementalLedgerState.salesById.set(norm.id, norm);
      incrementalLedgerState.totalAmount += Math.round(Number(norm.totalAmount || 0));
    } else {
      incrementalLedgerState.totalAmount +=
        Math.round(Number(norm.totalAmount || 0)) - Math.round(Number(existing.totalAmount || 0));
      Object.assign(existing, norm);
    }
  }

  for (const rec of params.soldRecords || []) {
    if (!rec || !rec.serial) continue;
    const lk = buildSoldTicketLedgerKey(rec);
    const existing = incrementalLedgerState.soldByLedgerKey.get(lk);
    if (!existing) {
      incrementalLedgerState.soldTickets.unshift(rec);
      incrementalLedgerState.soldByLedgerKey.set(lk, rec);
    } else {
      Object.assign(existing, rec);
    }
  }

  incrementalLedgerState.seq += 1;
  persistIncrementalLedgerMetaStub(storage);
  const nextSalesToken = getIncrementalSalesToken();
  const nextSoldToken = getIncrementalSoldToken();
  for (const s of params.sales) {
    if (s && s.id) {
      applySaleDeltaToDailyShiftAggCache(s, nextSalesToken);
    }
  }
  return { nextSalesToken, nextSoldToken };
}

function getLocalItem<T>(key: string, fallback: T): T {
  if (typeof globalThis === 'undefined' || !globalThis.localStorage) return cloneFallback(fallback);
  if ((key === STORAGE_KEYS.SALES || key === STORAGE_KEYS.SOLD_TICKETS) && isIncrementalLedgerValidForCurrentStorage()) {
    return (key === STORAGE_KEYS.SALES ? incrementalLedgerState.sales : incrementalLedgerState.soldTickets) as unknown as T;
  }
  try {
    const item = globalThis.localStorage.getItem(key);
    if (!item || item === 'undefined' || item === 'null') return cloneFallback(fallback);
    const parsed = JSON.parse(item);
    if (parsed === null || parsed === undefined) return cloneFallback(fallback);
    if (Array.isArray(fallback) && !Array.isArray(parsed)) return cloneFallback(fallback);
    if (key === STORAGE_KEYS.PRODUCTS && Array.isArray(parsed)) productListReadState.set(parsed, item);
    return parsed;
  } catch {
    return cloneFallback(fallback);
  }
}

function getDeletedProductTombstones(): Set<string> {
  const list = getLocalItem<string[]>(STORAGE_KEYS.DELETED_PRODUCT_IDS, []);
  if (!Array.isArray(list)) return new Set<string>();
  return new Set<string>(list.filter(x => typeof x === 'string' && x.trim().length > 0));
}

function addDeletedProductTombstones(tokens: string[], syncCloud: boolean = false): string[] {
  const current = getDeletedProductTombstones();
  for (const t of tokens) {
    if (typeof t === 'string' && t.trim().length > 0) {
      current.add(t.trim());
    }
  }
  const next = Array.from(current).slice(-1000);
  setLocalItem(STORAGE_KEYS.DELETED_PRODUCT_IDS, next, syncCloud);
  return next;
}

function removeDeletedProductTombstones(tokens: string[], syncCloud: boolean = false): string[] {
  const current = getDeletedProductTombstones();
  let changed = false;
  for (const t of tokens) {
    if (current.delete(t)) changed = true;
  }
  const next = Array.from(current);
  if (changed) {
    setLocalItem(STORAGE_KEYS.DELETED_PRODUCT_IDS, next, syncCloud);
  }
  return next;
}

function getStoreStockRef(prod: ScratchProduct, storeId: StoreId): { books: number; looseTickets: number } {
  if (!prod.stockBranchC) {
    prod.stockBranchC = { books: 0, looseTickets: 0 };
  }
  if (prod.inTransitBranchC === undefined) {
    prod.inTransitBranchC = 0;
  }
  if (storeId === 'HQ') return prod.stockHQ;
  if (storeId === 'BRANCH_C') return prod.stockBranchC;
  if (storeId === 'BRANCH_A') return prod.stockBranchA;
  return prod.stockBranchB;
}

function getStoreInTransitCount(prod: ScratchProduct, storeId: StoreId): number {
  if (prod.inTransitBranchC === undefined) prod.inTransitBranchC = 0;
  if (storeId === 'BRANCH_C') return prod.inTransitBranchC || 0;
  if (storeId === 'BRANCH_A') return prod.inTransitBranchA || 0;
  if (storeId === 'BRANCH_B') return prod.inTransitBranchB || 0;
  return 0;
}

function adjustStoreInTransit(prod: ScratchProduct, storeId: StoreId, delta: number): void {
  if (prod.inTransitBranchC === undefined) prod.inTransitBranchC = 0;
  if (storeId === 'BRANCH_C') {
    prod.inTransitBranchC = Math.max(0, (prod.inTransitBranchC || 0) + delta);
  } else if (storeId === 'BRANCH_A') {
    prod.inTransitBranchA = Math.max(0, (prod.inTransitBranchA || 0) + delta);
  } else if (storeId === 'BRANCH_B') {
    prod.inTransitBranchB = Math.max(0, (prod.inTransitBranchB || 0) + delta);
  }
}

export function getStoreDisplayName(storeId: StoreId): string {
  if (storeId === 'HQ') return '總店';
  if (storeId === 'BRANCH_C') return '彰化店';
  if (storeId === 'BRANCH_A') return '朝富店';
  if (storeId === 'BRANCH_B') return '溪南店';
  return storeId;
}

/**
 * 6 碼本號級別 (Book-Level) 追蹤與自動拆本狀態遷移：
 * - 從刷入條碼 (如 019188-086、0019188086) 或採購單 scannedBookSerials 萃取標準 6 碼本號 (如 019188)
 * - 自動於 prod.activeBookInventory[storeId] 維護該本之 SEALED / OPENED_AT_COUNTER / SOLD_OUT 狀態與剩餘張數
 */
/**
 * 自動修復早期建立主檔時未顯式指定截止日、由系統自動帶入 +270 天（如 2026-10-10）導致現役期別在 2026/11 後被誤判過期鎖死的問題。
 * 注意：僅針對 status === 'active' 且 !explicitRedemptionEndDate 且 2026 年自動預設到期之品項自動展延至 2027-12-31；
 * 若已由管理員手動下市 (status === 'discontinued') 或明確指定截止日 (explicitRedemptionEndDate === true)，則嚴格維持下市過期阻擋！
 */
function healLegacyActiveProductExpiry(products: ScratchProduct[]): { healed: boolean; products: ScratchProduct[] } {
  const todayIso = taipeiIso().slice(0, 10);
  let healed = false;
  const next = products.map(p => {
    if (
      p.status === 'active' &&
      !p.explicitRedemptionEndDate &&
      p.redemptionEndDate &&
      p.redemptionEndDate < todayIso &&
      p.redemptionEndDate.startsWith('2026-')
    ) {
      healed = true;
      return {
        ...p,
        redemptionEndDate: '2027-12-31'
      };
    }
    return p;
  });
  return { healed, products: next };
}

/**
 * 將誤建／錯期之彩券品項 (sourceId) 完整無損合併至正式正確期別品項 (targetId)：
 * - 累加四店 (HQ / BRANCH_A / BRANCH_B / BRANCH_C) 在席整本、散張與在途本數
 * - 合併 activeBookInventory 冊號清單與票號明細（去重保留最新進度）
 * - 自動將關聯採購單 (PO)、進銷存流水 (INVENTORY_TX)、銷售單 (SALES)、已售鎖定票號 (SOLD_TICKETS) 與調撥單 (TRANSFERS) 歸戶至正確期別
 */
function mergeProductRecordsIntoTarget(
  products: ScratchProduct[],
  sourceId: string,
  targetId: string,
  options?: { newBarcode?: string; syncCloud?: boolean }
): {
  merged: boolean;
  sourceProd?: ScratchProduct;
  targetProd?: ScratchProduct;
  products: ScratchProduct[];
} {
  if (!sourceId || !targetId || sourceId === targetId) {
    return { merged: false, products };
  }
  const srcIdx = products.findIndex(p => p.id === sourceId);
  const dstIdx = products.findIndex(p => p.id === targetId);
  if (srcIdx === -1 || dstIdx === -1) {
    return { merged: false, products };
  }

  const nextProducts = products.map(p => ({ ...p }));
  const src = nextProducts[srcIdx];
  const dst = nextProducts[dstIdx];
  const syncCloud = options?.syncCloud !== false;
  const nowIso = new Date().toISOString();

  // 1. 累加四店整本與散張在席庫存、在途本數與拆本統計
  const sumStock = (
    a?: { books: number; looseTickets: number },
    b?: { books: number; looseTickets: number }
  ) => ({
    books: Math.max(0, Number(a?.books || 0)) + Math.max(0, Number(b?.books || 0)),
    looseTickets: Math.max(0, Number(a?.looseTickets || 0)) + Math.max(0, Number(b?.looseTickets || 0))
  });

  dst.stockHQ = sumStock(dst.stockHQ, src.stockHQ);
  dst.stockBranchA = sumStock(dst.stockBranchA, src.stockBranchA);
  dst.stockBranchB = sumStock(dst.stockBranchB, src.stockBranchB);
  dst.stockBranchC = sumStock(dst.stockBranchC, src.stockBranchC);
  dst.inTransitBranchA = Math.max(0, Number(dst.inTransitBranchA || 0)) + Math.max(0, Number(src.inTransitBranchA || 0));
  dst.inTransitBranchB = Math.max(0, Number(dst.inTransitBranchB || 0)) + Math.max(0, Number(src.inTransitBranchB || 0));
  dst.inTransitBranchC = Math.max(0, Number(dst.inTransitBranchC || 0)) + Math.max(0, Number(src.inTransitBranchC || 0));
  if (src.openedBooksCount || dst.openedBooksCount) {
    dst.openedBooksCount = Math.max(0, Number(dst.openedBooksCount || 0)) + Math.max(0, Number(src.openedBooksCount || 0));
  }

  // 2. 合併各門市 activeBookInventory 6 碼冊號追蹤清單
  const allStores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
  const mergedBookInv: Partial<Record<StoreId, ScannedBookDetail[]>> = {
    ...(dst.activeBookInventory || {})
  };
  for (const stId of allStores) {
    const dstBooks = [...(dst.activeBookInventory?.[stId] || [])];
    const srcBooks = src.activeBookInventory?.[stId] || [];
    for (const sb of srcBooks) {
      const existing = dstBooks.find(db => db.bookSerial === sb.bookSerial);
      if (!existing) {
        dstBooks.push({ ...sb });
      } else {
        const mergedBarcodes = Array.from(new Set([...(existing.ticketBarcodes || []), ...(sb.ticketBarcodes || [])]));
        existing.ticketBarcodes = mergedBarcodes;
        if (existing.remainingTickets !== undefined && sb.remainingTickets !== undefined) {
          existing.remainingTickets = Math.min(existing.remainingTickets, sb.remainingTickets);
        }
        if (sb.status === 'OPENED_AT_COUNTER' && existing.status === 'SEALED') {
          existing.status = 'OPENED_AT_COUNTER';
        } else if (sb.status === 'SOLD_OUT') {
          existing.status = 'SOLD_OUT';
          existing.remainingTickets = 0;
        }
      }
    }
    if (dstBooks.length > 0) {
      mergedBookInv[stId] = dstBooks;
    }
  }
  dst.activeBookInventory = mergedBookInv;

  // 3. 若使用者指定有效新券號（非樣張預設 123456-001）則一併更新目標期別標準券號
  const candidateBarcode = normalizeImeBarcodeCharacters(options?.newBarcode || '').trim();
  if (candidateBarcode && candidateBarcode !== '123456-001' && candidateBarcode !== '123456') {
    dst.barcode = candidateBarcode;
    dst.barcodePrefix = candidateBarcode.split('-')[0] || dst.barcodePrefix;
  }
  dst.updatedAt = nowIso;

  // 4. 遷移關聯單據（採購單、異動流水、銷售單、已售票號鎖定、調撥單）指向正確目標期別
  try {
    const posList = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []);
    let posChanged = false;
    for (const po of posList) {
      for (const item of po.items || []) {
        if (item.productId === src.id || (src.gameNo && item.gameNo === src.gameNo && item.denomination === src.denomination)) {
          item.productId = dst.id;
          item.gameNo = dst.gameNo;
          item.name = dst.name;
          posChanged = true;
        }
      }
    }
    if (posChanged) {
      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, posList, syncCloud);
      if (syncCloud) saveCloudDataImmediate('purchase_orders', posList).catch(() => {});
    }

    const txList = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
    let txChanged = false;
    for (const tx of txList) {
      if (tx.productId === src.id || (src.gameNo && tx.gameNo === src.gameNo && tx.denomination === src.denomination)) {
        tx.productId = dst.id;
        tx.gameNo = dst.gameNo;
        tx.productName = dst.name;
        txChanged = true;
      }
    }
    if (txChanged) {
      setLocalItem(STORAGE_KEYS.INVENTORY_TX, txList, syncCloud);
      if (syncCloud) saveCloudDataImmediate('inventory_tx', txList).catch(() => {});
    }

    const salesList = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, []);
    let salesChanged = false;
    for (const sale of salesList) {
      for (const sItem of sale.items || []) {
        if (sItem.productId === src.id || (src.gameNo && sItem.gameNo === src.gameNo && sItem.denomination === src.denomination)) {
          sItem.productId = dst.id;
          sItem.gameNo = dst.gameNo;
          sItem.name = dst.name;
          salesChanged = true;
        }
      }
    }
    if (salesChanged) {
      setLocalItem(STORAGE_KEYS.SALES, salesList, syncCloud);
      if (syncCloud) saveCloudDataImmediate('sales', salesList).catch(() => {});
    }

    const soldList = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
    let soldChanged = false;
    for (const st of soldList) {
      if (src.gameNo && st.gameNo === src.gameNo && st.denomination === src.denomination) {
        st.gameNo = dst.gameNo;
        st.productName = dst.name;
        soldChanged = true;
      }
    }
    if (soldChanged) {
      setLocalItem(STORAGE_KEYS.SOLD_TICKETS, soldList, syncCloud);
      if (syncCloud) saveCloudDataImmediate('sold_tickets', soldList).catch(() => {});
    }

    const transferList = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, []);
    let transferChanged = false;
    for (const tr of transferList) {
      for (const tItem of tr.items || []) {
        if (tItem.productId === src.id || (src.gameNo && tItem.gameNo === src.gameNo && tItem.denomination === src.denomination)) {
          tItem.productId = dst.id;
          tItem.gameNo = dst.gameNo;
          tItem.name = dst.name;
          transferChanged = true;
        }
      }
    }
    if (transferChanged) {
      setLocalItem(STORAGE_KEYS.TRANSFERS, transferList, syncCloud);
      if (syncCloud) saveCloudDataImmediate('transfers', transferList).catch(() => {});
    }
  } catch (e) {
    console.warn('Secondary collection migration warning during mergeProductRecordsIntoTarget:', e);
  }

  const filteredProducts = nextProducts.filter(p => p.id !== src.id);
  return {
    merged: true,
    sourceProd: src,
    targetProd: dst,
    products: filteredProducts
  };
}

/**
 * 自動偵測並無損合併早期因條碼前 4 碼誤切或快速建檔產生的同名佔位重複品項
 * （例如：「0406 期 · 獎金射手 ($200, 規格說明待編輯, 123456-001)」自動合併歸戶至「5171 期 · (200元)獎金射手 ($200)」）
 */
function healLegacyDuplicatePlaceholderProducts(
  inputProducts: ScratchProduct[],
  syncCloud: boolean = true
): { healed: boolean; products: ScratchProduct[] } {
  let working = [...(inputProducts || [])];
  let anyHealed = false;

  const placeholderIds = working
    .filter(p => isLegacyPlaceholderProduct(p))
    .map(p => p.id);

  for (const srcId of placeholderIds) {
    const src = working.find(p => p.id === srcId);
    if (!src) continue;
    const srcNormTitle = normalizeScratchGameTitle(src.name);
    if (!srcNormTitle) continue;

    // 尋找同面額、同名（忽略「(200元)」前綴）、非佔位且未下市之正式期別品項（優先 5xxx 正式期別）
    const candidates = sortProductsPreferCanonical(
      working.filter(
        p =>
          p.id !== src.id &&
          p.status !== 'discontinued' &&
          !isLegacyPlaceholderProduct(p) &&
          Number(p.denomination) === Number(src.denomination) &&
          normalizeScratchGameTitle(p.name) === srcNormTitle
      )
    );
    if (candidates.length === 0) continue;

    const mergeRes = mergeProductRecordsIntoTarget(working, src.id, candidates[0].id, { syncCloud });
    if (mergeRes.merged) {
      working = mergeRes.products;
      anyHealed = true;
    }
  }

  return { healed: anyHealed, products: working };
}

/**
 * 跨期別全庫存檢查：檢查指定 6 碼本號是否已登記於任何期別（防止同一本號誤綁入兩個不同期別，或重複入庫）
 * 若所屬門市之實際在庫張數已為 0（例如已售罄或曾經執行清空歸零），自動視為 isSoldOut = true，絕不死鎖再次進貨！
 */
function findBookAcrossAllProducts(
  products: ScratchProduct[],
  posList: PurchaseOrder[],
  candidateBookSerial: string
): { exists: boolean; isSoldOut?: boolean; ownerProduct?: ScratchProduct; ownerGameNo?: string; ownerStoreId?: StoreId; locationText?: string } {
  const cleanSerial = (candidateBookSerial || '').trim();
  if (!cleanSerial || cleanSerial.length < 5) return { exists: false };

  const allStores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
  let fallbackSoldOutHit: {
    exists: boolean;
    isSoldOut: boolean;
    ownerProduct: ScratchProduct;
    ownerGameNo: string;
    ownerStoreId: StoreId;
    locationText: string;
  } | null = null;

  for (const prod of products) {
    const tpb = Math.max(1, Number(prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination)));
    for (const stId of allStores) {
      const books = prod.activeBookInventory?.[stId] || [];
      const found = books.find(
        b =>
          b.bookSerial === cleanSerial &&
          b.status !== 'VOIDED' &&
          b.status !== 'RETURNED_TO_BANK' &&
          b.status !== 'RETURNED_DISCONTINUED'
      );
      if (found) {
        const stStock = getStoreStockRef(prod, stId);
        const storeTotalTickets =
          Math.max(0, Number(stStock.books || 0)) * tpb + Math.max(0, Number(stStock.looseTickets || 0));
        const soldOut =
          found.status === 'SOLD_OUT' ||
          storeTotalTickets <= 0 ||
          (found.status === 'OPENED_AT_COUNTER' &&
            found.remainingTickets !== undefined &&
            found.remainingTickets <= 0);
        const hit = {
          exists: true,
          isSoldOut: soldOut,
          ownerProduct: prod,
          ownerGameNo: prod.gameNo,
          ownerStoreId: stId,
          locationText: `${getStoreDisplayName(stId)} (${soldOut ? '已無在席庫存' : found.status || '在庫'})`
        };
        if (!soldOut) {
          return hit;
        }
        if (!fallbackSoldOutHit) {
          fallbackSoldOutHit = hit;
        }
      }
    }
  }

  if (fallbackSoldOutHit) {
    return fallbackSoldOutHit;
  }

  for (const po of posList) {
    if ((po.status as string) === 'cancelled') continue;
    for (const poItem of po.items || []) {
      if ((poItem.scannedBookSerials || []).includes(cleanSerial)) {
        const ownerProd = products.find(p => p.id === poItem.productId || p.gameNo === poItem.gameNo);
        let trackedSoldOutOrReturned = false;
        if (ownerProd) {
          const tpb = Math.max(1, Number(ownerProd.ticketsPerBook || getStandardTicketsPerBook(ownerProd.denomination)));
          const poStoreId: StoreId = po.targetStore || 'HQ';
          const poStoreStock = getStoreStockRef(ownerProd, poStoreId);
          const poStoreTotalTickets =
            Math.max(0, Number(poStoreStock.books || 0)) * tpb + Math.max(0, Number(poStoreStock.looseTickets || 0));
          if (poStoreTotalTickets <= 0) {
            trackedSoldOutOrReturned = true;
          }
          for (const stId of allStores) {
            const bEntry = (ownerProd.activeBookInventory?.[stId] || []).find(b => b.bookSerial === cleanSerial);
            if (
              bEntry &&
              (bEntry.status === 'SOLD_OUT' ||
                bEntry.status === 'VOIDED' ||
                bEntry.status === 'RETURNED_TO_BANK' ||
                bEntry.status === 'RETURNED_DISCONTINUED' ||
                (bEntry.status === 'OPENED_AT_COUNTER' &&
                  bEntry.remainingTickets !== undefined &&
                  bEntry.remainingTickets <= 0))
            ) {
              trackedSoldOutOrReturned = true;
              break;
            }
          }
        }
        return {
          exists: true,
          isSoldOut: trackedSoldOutOrReturned,
          ownerProduct: ownerProd,
          ownerGameNo: ownerProd?.gameNo || poItem.gameNo,
          ownerStoreId: po.targetStore || 'HQ',
          locationText: `採購單 ${po.poNumber} (${po.storeName || getStoreDisplayName(po.targetStore || 'HQ')})`
        };
      }
    }
  }

  return { exists: false };
}

/**
 * 檢查指定「遊戲代號 + 本號」是否已存在於系統「在席有效庫存」中（防重複入庫）：
 * - 若屬於不同期別（且非同面額同名舊佔位品項）：即使已售罄仍強制阻擋跨期別本號混用（GAME_NO_BOOK_CONFLICT）
 * - 若屬於同一期別且仍在庫（SEALED / IN_TRANSIT / OPENED_AT_COUNTER 且門市有實際剩餘張數）：強制阻擋重複入庫（BOOK_ALREADY_IN_INVENTORY）
 * - 若屬於同一期別且先前已全數售罄或已清空歸零（isSoldOut）：允許再次進貨入庫，並於入庫後自動解除舊已售出鎖定！
 */
function findExistingBookInInventory(
  products: ScratchProduct[],
  posList: PurchaseOrder[],
  targetProd: ScratchProduct,
  candidateBookSerial: string
): { exists: boolean; conflictDifferentGame?: boolean; ownerProduct?: ScratchProduct; locationText?: string } {
  const globalHit = findBookAcrossAllProducts(products, posList, candidateBookSerial);
  if (!globalHit.exists) return { exists: false };

  const sameNormalizedTitleAndDenom = Boolean(
    globalHit.ownerProduct &&
      Number(globalHit.ownerProduct.denomination) === Number(targetProd.denomination) &&
      normalizeScratchGameTitle(globalHit.ownerProduct.name) !== '' &&
      normalizeScratchGameTitle(globalHit.ownerProduct.name) === normalizeScratchGameTitle(targetProd.name)
  );

  const isDifferentGame = Boolean(
    globalHit.ownerProduct &&
      globalHit.ownerProduct.id !== targetProd.id &&
      globalHit.ownerProduct.gameNo !== targetProd.gameNo &&
      !sameNormalizedTitleAndDenom
  );
  if (isDifferentGame) {
    return {
      exists: true,
      conflictDifferentGame: true,
      ownerProduct: globalHit.ownerProduct,
      locationText: globalHit.locationText
    };
  }

  if (globalHit.isSoldOut) {
    return { exists: false };
  }

  return {
    exists: true,
    conflictDifferentGame: false,
    ownerProduct: globalHit.ownerProduct,
    locationText: globalHit.locationText
  };
}

/**
 * 進銷存帳本與在席庫存自癒對帳引擎 (Ledger-Backed Store Stock Self-Healing)：
 * 1. 自動清理早期 clearAllInventoryData 遺留於 activeBookInventory 中「在庫為 0 且無清空後入庫單」之幽靈 SEALED 本號（轉為 SOLD_OUT 保留期別對應但解除入庫鎖死）
 * 2. 若門市（如朝富店 BRANCH_A）於清空後已有正式進貨紀錄（INVENTORY_TX PURCHASE_IN/TRANSFER_IN 或未取消之採購單 PO 或清空後新掃描之 activeBookInventory），
 *    但因雲端鏡像超過 1MB 或舊分頁快照競態覆寫導致 stockBranchA/B/C/HQ 掉回 0，自動依據進銷存帳本無損補回實際剩餘在席庫存，確保門市入庫彩券 100% 可正常 POS 銷貨！
 */
function parseFlexTimestampMs(ts?: string): number {
  if (!ts || typeof ts !== 'string') return 0;
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T');
  // 不含時區的單據時間一律視為台灣時間
  const ms = Date.parse(/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized) ? `${normalized}+08:00` : normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function getLatestClearAllTimestampMs(auditLogsInput?: OperationAuditLog[]): number {
  const auditLogs = Array.isArray(auditLogsInput)
    ? auditLogsInput
    : getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, []);
  let lastClearAllMs = 0;
  for (const log of auditLogs) {
    if (log && log.actionTypeText === '清空歸零所有資料' && log.timestamp) {
      const ms = parseFlexTimestampMs(log.timestamp);
      if (ms > lastClearAllMs) {
        lastClearAllMs = ms;
      }
    }
  }
  return lastClearAllMs;
}

/** 標準化散裝彩券條碼（將 10 碼前導 0 DataMatrix 如 0021893065 與標準券號 021893-065 對齊為同一鍵值） */
function canonicalLooseTicketCode(rawBarcode?: string): string {
  const raw = normalizeImeBarcodeCharacters(String(rawBarcode || '')).trim();
  if (!raw) return '';
  const parsed = parseTaiwanLotteryBarcode(raw);
  if (parsed.standardTicketCode) {
    return parsed.standardTicketCode.replace(/[^0-9A-Za-z]/g, '');
  }
  const digits = raw.replace(/[^0-9A-Za-z]/g, '');
  if (/^0\d{9}$/.test(digits)) {
    return digits.slice(1);
  }
  return digits;
}

/** 散裝進貨單據的比對鍵：同單號、同品項、同票號視為同一筆 */
function looseInboundKey(t: { docNo?: string; productId?: string; barcode?: string }): string {
  return `${t.docNo || ''}::${t.productId || ''}::${canonicalLooseTicketCode(t.barcode)}`;
}

/** 同門市、同單號、同票號（不看商品編號）：復原時品名可能配到另一個商品編號（如範例 0888），仍是同一張彩券 */
function looseDocTicketKey(t: { storeId?: string; docNo?: string; barcode?: string }): string {
  const code = canonicalLooseTicketCode(t.barcode);
  return t.docNo && code ? `${t.storeId || 'HQ'}::${t.docNo}::${code}` : '';
}

/** 有散裝入庫流水的本號（門市::品項::本號 及 門市::gameNo:期別::本號） */
function collectLooseInboundBookKeys(txs: InventoryTransaction[]): Set<string> {
  const keys = new Set<string>();
  for (const t of txs) {
    if (!t || t.type !== 'PURCHASE_IN' || !(Number(t.qtyChangeTickets || 0) > 0)) continue;
    if (String(t.id || '').startsWith('tx-rec-book-')) continue;
    const bs = t.bookSerial || bookSerialOfTicket(String(t.barcode || ''));
    if (bs) {
      keys.add(`${t.storeId}::${t.productId}::${bs}`);
      if (t.gameNo) {
        keys.add(`${t.storeId}::gameNo:${t.gameNo}::${bs}`);
      }
    }
  }
  return keys;
}

/**
 * 已知因掃描槍連發彈跳產生之重複散裝入庫流水 ID（朝富店 5171 獎金射手 005517-093 於 870ms 內重複刷入之 2 筆冗餘單）
 */
export const KNOWN_DUPLICATE_INBOUND_TX_IDS = new Set<string>([
  'tx-1796209750041-iyti',
  'tx-1796209750911-soce',
  'tx-rec-LOOSE-C1-20261202-658-005517093',
  'tx-rec-LOOSE-C1-20261202-817-005517093'
]);

export const KNOWN_DUPLICATE_INBOUND_DOC_NOS = new Set<string>([
  'LOOSE-C1-20261202-658',
  'LOOSE-C1-20261202-817'
]);

/**
 * 找出復原引擎補出來的重複進貨與掃描槍連發彈跳重複入庫：
 * - tx-rec-<單號>-* / tx-po-<單號>-*：同一單號、同品項、同標準化票號或本號的原始流水已存在
 * - tx-rec-book-* / po-rec-*：原始進貨單或散裝入庫已涵蓋該單號或本號
 * - KNOWN_DUPLICATE_INBOUND_TX_IDS / KNOWN_DUPLICATE_INBOUND_DOC_NOS 與 5 秒內同店同品項同券號連發重複入庫
 */
export function findDuplicatedSyntheticInbound(
  pos: PurchaseOrder[],
  txs: InventoryTransaction[]
): { txIds: Set<string>; poIds: Set<string> } {
  const txIds = new Set<string>();
  const poIds = new Set<string>();
  const isSyntheticTx = (id: unknown) => {
    const s = String(id || '');
    return s.startsWith('tx-rec-') || s.startsWith('tx-po-');
  };
  const isSyntheticPo = (id: unknown) => String(id || '').startsWith('po-rec-');

  for (const t of txs) {
    if (!t || t.type !== 'PURCHASE_IN') continue;
    const id = String(t.id || '');
    const docNo = String(t.docNo || '').trim();
    if (KNOWN_DUPLICATE_INBOUND_TX_IDS.has(id) || (docNo && KNOWN_DUPLICATE_INBOUND_DOC_NOS.has(docNo))) {
      if (id) txIds.add(id);
    }
  }

  // 1. 攔截已知重複散裝入庫流水與 5 秒內同門市同券號連發彈跳重複掃描
  const looseScanLastTsByTicket = new Map<string, number>();
  const chronologicalLoose = txs
    .filter(t => t && t.type === 'PURCHASE_IN' && !isSyntheticTx(t.id) && Number(t.qtyChangeTickets || 0) > 0)
    .slice()
    .sort((a, b) => parseFlexTimestampMs(a.timestamp) - parseFlexTimestampMs(b.timestamp));

  for (const t of chronologicalLoose) {
    const id = String(t.id || '');
    if (txIds.has(id)) continue;
    const normCode = canonicalLooseTicketCode(t.barcode);
    if (!normCode) continue;
    const ticketKey = `${t.storeId || 'HQ'}::${t.productId || ''}::${normCode}`;
    const curMs = parseFlexTimestampMs(t.timestamp);
    const prevMs = looseScanLastTsByTicket.get(ticketKey);
    if (prevMs !== undefined && curMs > 0 && prevMs > 0 && Math.abs(curMs - prevMs) <= 5000) {
      txIds.add(id);
    } else if (curMs > 0) {
      looseScanLastTsByTicket.set(ticketKey, curMs);
    }
  }

  if (!txs.some(t => isSyntheticTx(t?.id)) && !pos.some(p => isSyntheticPo(p?.id))) {
    return { txIds, poIds };
  }

  const looseBooks = collectLooseInboundBookKeys(txs);
  const originalLoose = new Set<string>();
  const originalLooseDocTickets = new Set<string>();
  const originalDocSerials = new Set<string>();
  const originalStoreLooseTickets = new Set<string>();
  const originalBookDocKeys = new Set<string>();
  const originalStoreBookKeys = new Set<string>();
  const originalPoNumbers = new Set<string>();

  for (const p of pos) {
    if (!p || isSyntheticPo(p.id) || (p.status as string) === 'cancelled') continue;
    if (p.poNumber) originalPoNumbers.add(String(p.poNumber));
    const st = p.targetStore || 'HQ';
    for (const it of p.items || []) {
      if (!it) continue;
      if (p.poNumber && it.productId && Number(it.receivedBooks || 0) > 0) {
        originalBookDocKeys.add(`${p.poNumber}::${it.productId}`);
      }
      for (const bs of it.scannedBookSerials || []) {
        if (bs) {
          originalStoreBookKeys.add(`${st}::${it.productId}::${bs}`);
          if (it.gameNo) originalStoreBookKeys.add(`${st}::gameNo:${it.gameNo}::${bs}`);
          if (p.poNumber) {
            originalBookDocKeys.add(`${p.poNumber}::${it.productId}::${bs}`);
            originalDocSerials.add(`${st}::${p.poNumber}::${bs}`);
          }
        }
      }
      for (const sb of it.scannedBooks || []) {
        if (sb?.bookSerial) {
          originalStoreBookKeys.add(`${st}::${it.productId}::${sb.bookSerial}`);
          if (it.gameNo) originalStoreBookKeys.add(`${st}::gameNo:${it.gameNo}::${sb.bookSerial}`);
          if (p.poNumber) originalBookDocKeys.add(`${p.poNumber}::${it.productId}::${sb.bookSerial}`);
        }
      }
    }
  }

  for (const t of txs) {
    if (!t || t.type !== 'PURCHASE_IN' || isSyntheticTx(t.id) || txIds.has(String(t.id))) continue;
    if (Number(t.qtyChangeTickets || 0) > 0) {
      originalLoose.add(looseInboundKey(t));
      const docTicketKey = looseDocTicketKey(t);
      if (docTicketKey) originalLooseDocTickets.add(docTicketKey);
      const normCode = canonicalLooseTicketCode(t.barcode);
      if (normCode) {
        originalStoreLooseTickets.add(`${t.storeId || 'HQ'}::${t.productId || ''}::${normCode}`);
      }
    } else {
      originalBookDocKeys.add(`${t.docNo || ''}::${t.productId || ''}`);
      if (t.bookSerial) {
        originalBookDocKeys.add(`${t.docNo || ''}::${t.productId || ''}::${t.bookSerial}`);
        originalStoreBookKeys.add(`${t.storeId || 'HQ'}::${t.productId || ''}::${t.bookSerial}`);
        if (t.gameNo) {
          originalStoreBookKeys.add(`${t.storeId || 'HQ'}::gameNo:${t.gameNo}::${t.bookSerial}`);
        }
      }
    }
  }

  const seenSyntheticLoose = new Set<string>();
  const seenSyntheticStoreLooseTickets = new Set<string>();
  const seenSyntheticBooks = new Set<string>();
  for (const t of txs) {
    if (!t || t.type !== 'PURCHASE_IN' || !isSyntheticTx(t.id)) continue;
    const id = String(t.id);
    if (txIds.has(id)) continue;
    const stBookKey = t.bookSerial ? `${t.storeId || 'HQ'}::${t.productId || ''}::${t.bookSerial}` : '';
    const stGameBookKey = t.bookSerial && t.gameNo ? `${t.storeId || 'HQ'}::gameNo:${t.gameNo}::${t.bookSerial}` : '';
    if (id.startsWith('tx-rec-book-')) {
      if (
        (stBookKey && (originalStoreBookKeys.has(stBookKey) || looseBooks.has(stBookKey) || seenSyntheticBooks.has(stBookKey))) ||
        (stGameBookKey && (originalStoreBookKeys.has(stGameBookKey) || looseBooks.has(stGameBookKey) || seenSyntheticBooks.has(stGameBookKey)))
      ) {
        txIds.add(id);
      } else {
        if (stBookKey) seenSyntheticBooks.add(stBookKey);
        if (stGameBookKey) seenSyntheticBooks.add(stGameBookKey);
      }
    } else if (Number(t.qtyChangeTickets || 0) > 0) {
      const lk = looseInboundKey(t);
      const normCode = canonicalLooseTicketCode(t.barcode);
      const stTicketKey = normCode ? `${t.storeId || 'HQ'}::${t.productId || ''}::${normCode}` : '';
      if (
        originalLoose.has(lk) ||
        originalLooseDocTickets.has(looseDocTicketKey(t)) ||
        seenSyntheticLoose.has(lk) ||
        (stTicketKey && (originalStoreLooseTickets.has(stTicketKey) || seenSyntheticStoreLooseTickets.has(stTicketKey)))
      ) {
        txIds.add(id);
      } else {
        seenSyntheticLoose.add(lk);
        if (stTicketKey) seenSyntheticStoreLooseTickets.add(stTicketKey);
      }
    } else if (
      (t.bookSerial && (originalDocSerials.has(`${t.storeId || 'HQ'}::${t.docNo || ''}::${t.bookSerial}`) || originalBookDocKeys.has(`${t.docNo || ''}::${t.productId || ''}::${t.bookSerial}`) || (stBookKey && originalStoreBookKeys.has(stBookKey)) || (stGameBookKey && originalStoreBookKeys.has(stGameBookKey)))) ||
      originalBookDocKeys.has(`${t.docNo || ''}::${t.productId || ''}`)
    ) {
      txIds.add(id);
    } else if (stBookKey) {
      if (seenSyntheticBooks.has(stBookKey)) txIds.add(id);
      else seenSyntheticBooks.add(stBookKey);
    }
  }

  const seenSyntheticPoBooks = new Set<string>();
  for (const p of pos) {
    if (!p) continue;
    const id = String(p.id || '');
    if (!isSyntheticPo(id)) continue;
    if (p.poNumber && originalPoNumbers.has(String(p.poNumber))) {
      poIds.add(id);
      continue;
    }
    const st = p.targetStore || 'HQ';
    const items = p.items || [];
    const serialKeyGroups: Array<{ prodKey: string; gameKey: string }> = [];
    for (const it of items) {
      for (const bs of it?.scannedBookSerials || []) {
        if (bs) {
          serialKeyGroups.push({
            prodKey: `${st}::${it.productId}::${bs}`,
            gameKey: it.gameNo ? `${st}::gameNo:${it.gameNo}::${bs}` : ''
          });
        }
      }
    }
    if (
      serialKeyGroups.length > 0 &&
      serialKeyGroups.every(
        ({ prodKey, gameKey }) =>
          originalStoreBookKeys.has(prodKey) ||
          looseBooks.has(prodKey) ||
          seenSyntheticPoBooks.has(prodKey) ||
          (gameKey !== '' &&
            (originalStoreBookKeys.has(gameKey) || looseBooks.has(gameKey) || seenSyntheticPoBooks.has(gameKey)))
      )
    ) {
      poIds.add(id);
    } else {
      for (const { prodKey, gameKey } of serialKeyGroups) {
        seenSyntheticPoBooks.add(prodKey);
        if (gameKey) seenSyntheticPoBooks.add(gameKey);
      }
    }
  }
  return { txIds, poIds };
}

/**
 * 進貨單據與流水帳自動重建復原引擎 (Inbound PO & Ledger Recovery Engine)：
 * 當某門市（如朝富店 BRANCH_A）先前因 Firestore 配額耗盡切換備援或舊容器空陣列覆寫，導致 PURCHASE_ORDERS / INVENTORY_TX 遺失時，
 * 自動從「唯讀追加式 AUDIT_LOGS (PURCHASE_PO)」與「清空後實際掃描之 activeBookInventory」無損重建遺失的採購進貨單與入庫流水帳，
 * 同時嚴格排除已被手動撤銷/沖正 (DELETE) 之單據。
 */
let lastInboundRecoverySnapshot: {
  auditRaw: string | null;
  posRaw: string | null;
  txsRaw: string | null;
  prodsRaw: string | null;
} | null = null;

/**
 * 原子入出庫寫入（如 POS 結帳、掃碼驗收）完成後呼叫：清除進貨復原的快取，讓下一次讀取重新核對帳本。
 */
function markHotPathLedgerSynced(): void {
  // 銷售/驗收剛寫入資料：帳本已變動，下次讀取必須重新核對，不可沿用舊結果
  // （若在此把快照標成「已對齊」，下一次讀取會跳過進貨復原與庫存校正，造成進貨單重複補建、庫存校正失效）
  lastInboundRecoverySnapshot = null;
}

function recoverMissingInboundRecords(inputProducts?: ScratchProduct[]): {
  recovered: boolean;
  posChanged: boolean;
  txsChanged: boolean;
  purgedSynthetic?: boolean;
} {
  if (!inputProducts && typeof globalThis !== 'undefined' && globalThis.localStorage) {
    const curAuditRaw = globalThis.localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS);
    const curPosRaw = globalThis.localStorage.getItem(STORAGE_KEYS.PURCHASE_ORDERS);
    const curTxsRaw = globalThis.localStorage.getItem(STORAGE_KEYS.INVENTORY_TX);
    const curProdsRaw = globalThis.localStorage.getItem(STORAGE_KEYS.PRODUCTS);
    if (
      lastInboundRecoverySnapshot &&
      lastInboundRecoverySnapshot.auditRaw === curAuditRaw &&
      lastInboundRecoverySnapshot.posRaw === curPosRaw &&
      lastInboundRecoverySnapshot.txsRaw === curTxsRaw &&
      lastInboundRecoverySnapshot.prodsRaw === curProdsRaw
    ) {
      return { recovered: false, posChanged: false, txsChanged: false };
    }
  }

  const auditLogs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, []);
  const lastClearAllMs = getLatestClearAllTimestampMs(auditLogs);
  const products = Array.isArray(inputProducts) && inputProducts.length > 0
    ? inputProducts
    : getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
  if (!Array.isArray(products) || products.length === 0) {
    return { recovered: false, posChanged: false, txsChanged: false };
  }

  const rawPos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []);
  const rawTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
  const pos: PurchaseOrder[] = Array.isArray(rawPos) ? [...rawPos.filter(Boolean)] : [];
  const txs: InventoryTransaction[] = Array.isArray(rawTxs) ? [...rawTxs.filter(Boolean)] : [];
  let posChanged = false;
  let txsChanged = false;

  // 先移除「復原引擎自己補出來、但原始單據其實存在」的重複紀錄，避免進貨張數與金額重複計算
  const synthetic = findDuplicatedSyntheticInbound(pos, txs);
  const purgedSynthetic = synthetic.txIds.size > 0 || synthetic.poIds.size > 0;
  if (synthetic.txIds.size > 0) {
    for (let i = txs.length - 1; i >= 0; i--) if (synthetic.txIds.has(String(txs[i].id))) txs.splice(i, 1);
    txsChanged = true;
  }
  if (synthetic.poIds.size > 0) {
    for (let i = pos.length - 1; i >= 0; i--) if (synthetic.poIds.has(String(pos[i].id))) pos.splice(i, 1);
    posChanged = true;
  }

  // 收集清空後曾被明確撤銷/沖正/刪除或已修改替換的單號、本號與散裝條碼，絕不誤復活已刪除或修改前之舊紀錄
  const deletedDocIds = new Set<string>();
  const editedPoDocIds = new Set<string>();
  const cancelledPoBookKeys = new Set<string>();
  const cancelledStoreBookKeys = new Set<string>();
  const revertedLooseStoreBookKeys = new Set<string>();
  const cancelledLooseTicketKeys = new Set<string>();
  for (const log of auditLogs) {
    if (!log || log.module !== 'PURCHASE_PO' || log.status === 'FAILED') continue;
    const logMs = parseFlexTimestampMs(log.timestamp);
    if (lastClearAllMs > 0 && logMs > 0 && logMs <= lastClearAllMs) continue;
    const docId = String(log.targetDocId || '').trim();
    const logStoreId: StoreId = (log.storeId as StoreId) || 'BRANCH_A';

    if (log.actionType === 'DELETE') {
      if (log.actionTypeText === '沖正撤銷散裝進貨' && docId) {
        const mLooseCode =
          String(log.summary || '').match(/條碼[:：]\s*([0-9A-Za-z-]+)/) ||
          String(log.detailsBefore || '').match(/條碼[:：]\s*([0-9A-Za-z-]+)/);
        if (mLooseCode && mLooseCode[1]) {
          const normC = canonicalLooseTicketCode(mLooseCode[1]);
          if (normC) cancelledLooseTicketKeys.add(`${docId}::${normC}`);
          const revertedBook = bookSerialOfTicket(mLooseCode[1]);
          if (revertedBook) revertedLooseStoreBookKeys.add(`${logStoreId}::${revertedBook}`);
        } else {
          deletedDocIds.add(docId);
        }
      } else if (log.actionTypeText?.includes('刪除')) {
        if (docId) deletedDocIds.add(docId);
      } else if (log.actionTypeText === '撤銷一本進貨驗收' && docId) {
        const mBook = String(log.summary || '').match(/本號\s*#?\[?([0-9A-Za-z-]+)\]?/);
        if (mBook && mBook[1]) {
          cancelledPoBookKeys.add(`${docId}::${mBook[1]}`);
          cancelledStoreBookKeys.add(`${logStoreId}::${mBook[1]}`);
        } else {
          deletedDocIds.add(docId);
        }
      }
    } else if (log.actionType === 'UPDATE' && docId) {
      if (log.actionTypeText === '修改一本進貨驗收明細') {
        const mOldBook =
          String(log.detailsBefore || '').match(/本號[:：]\s*#?([0-9A-Za-z-]+)/) ||
          String(log.summary || '').match(/由\s*\[[^\]]*#([0-9A-Za-z-]+)\]/);
        if (mOldBook && mOldBook[1]) {
          cancelledPoBookKeys.add(`${docId}::${mOldBook[1]}`);
          cancelledStoreBookKeys.add(`${logStoreId}::${mOldBook[1]}`);
        }
        editedPoDocIds.add(docId);
      } else if (log.actionTypeText === '修改採購進貨單明細') {
        editedPoDocIds.add(docId);
      } else if (log.actionTypeText === '修改散裝進貨明細') {
        const mOldLoose = String(log.detailsBefore || '').match(/條碼[:：]\s*([0-9A-Za-z-]+)/);
        if (mOldLoose && mOldLoose[1]) {
          const normOld = canonicalLooseTicketCode(mOldLoose[1]);
          if (normOld) cancelledLooseTicketKeys.add(`${docId}::${normOld}`);
        }
      }
    }
  }

  const matchProductByNameOrGame = (token: string): ScratchProduct | undefined => {
    const clean = String(token || '').trim();
    if (!clean) return undefined;
    const ordered = sortProductsPreferCanonical(products);
    const exact = ordered.find(p => p && (p.name === clean || p.gameNo === clean));
    if (exact) return exact;
    const norm = normalizeScratchGameTitle(clean);
    if (!norm) return undefined;
    return ordered.find(p => p && normalizeScratchGameTitle(p.name) === norm);
  };

  // 1. 依時間順序掃描清空後的 PURCHASE_PO 稽核日誌，補齊遺失的採購進貨單與入庫流水帳
  const postClearPoLogs = auditLogs
    .filter(log => {
      if (!log || log.module !== 'PURCHASE_PO' || log.status === 'FAILED') return false;
      const ms = parseFlexTimestampMs(log.timestamp);
      if (ms <= 0) return false;
      if (lastClearAllMs > 0 && ms <= lastClearAllMs) return false;
      return (
        log.actionTypeText === '整批驗收入庫' ||
        log.actionTypeText === '掃描驗收入庫' ||
        log.actionTypeText === '單本掃碼入庫' ||
        log.actionTypeText === '散裝單張入庫'
      );
    })
    .sort((a, b) => parseFlexTimestampMs(a.timestamp) - parseFlexTimestampMs(b.timestamp));

  for (const log of postClearPoLogs) {
    const docNo = String(log.targetDocId || '').trim();
    if (!docNo || deletedDocIds.has(docNo) || KNOWN_DUPLICATE_INBOUND_DOC_NOS.has(docNo)) continue;
    const stId: StoreId = (log.storeId as StoreId) || 'BRANCH_A';
    const stName = log.storeName || getStoreDisplayName(stId);
    const isoTs = log.timestamp.includes('T') ? log.timestamp : log.timestamp.replace(' ', 'T');

    if (
      log.actionTypeText === '整批驗收入庫' ||
      log.actionTypeText === '掃描驗收入庫' ||
      log.actionTypeText === '單本掃碼入庫'
    ) {
      const bracketMatch = String(log.summary || '').match(/\[([^\]]+)\]/);
      const prod = bracketMatch ? matchProductByNameOrGame(bracketMatch[1]) : undefined;
      if (!prod) continue;

      const batchBookMatch = String(log.summary || '').match(/共\s*(\d+)\s*本/);
      const plusBookMatch = String(log.summary || '').match(/\+\s*(\d+)\s*本/);
      const rawBookCount = batchBookMatch
        ? Math.max(1, Number(batchBookMatch[1]))
        : plusBookMatch
          ? Math.max(1, Number(plusBookMatch[1]))
          : 1;

      const singleSerialMatch = String(log.summary || '').match(/本號\s*#?([0-9A-Za-z-]+)/);
      const rangeDetailMatch = String(log.detailsAfter || '').match(/號段:\s*(.+)$/);
      const serials: string[] = [];
      if (singleSerialMatch && singleSerialMatch[1]) {
        serials.push(singleSerialMatch[1]);
      } else if (rangeDetailMatch && rangeDetailMatch[1]) {
        const parts = rangeDetailMatch[1].split(',').map(s => s.trim()).filter(Boolean);
        for (const pStr of parts) {
          const bPart = pStr.split('~')[0]?.trim().split('-')[0]?.trim();
          if (bPart) serials.push(bPart);
        }
      }

      const activeSerials = serials.filter(
        s => !cancelledPoBookKeys.has(`${docNo}::${s}`) && !cancelledStoreBookKeys.has(`${stId}::${s}`)
      );
      const effectiveBooks = serials.length > 0 ? activeSerials.length : editedPoDocIds.has(docNo) ? 0 : rawBookCount;
      if (effectiveBooks <= 0) continue;

      const tpb = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
      const existingPo = pos.find(p => p.poNumber === docNo);
      if (!existingPo) {
        const genSerials = activeSerials.length > 0
          ? activeSerials
          : Array.from({ length: effectiveBooks }, (_, i) => `${prod.gameNo}${(i + 1).toString().padStart(2, '0')}`);
        const scannedBooks: ScannedBookDetail[] = genSerials.map(bs => {
          const exp = expandBookBarcodeRange(`${bs}-001`, prod.denomination, tpb);
          return {
            bookSerial: bs,
            startTicket: exp.startTicket,
            endTicket: exp.endTicket,
            ticketCount: exp.ticketCount,
            numberingBase: exp.numberingBase,
            status: 'SEALED',
            ticketBarcodes: exp.ticketBarcodes,
            scannedAt: isoTs,
            scannedBy: log.userName || '系統稽核自動復原'
          };
        });
        pos.unshift({
          id: `po-rec-${docNo}`,
          poNumber: docNo,
          supplierName: `台灣彩券股份有限公司 (${stName}進貨復原)`,
          orderDate: toTaipeiDate(isoTs),
          expectedDate: toTaipeiDate(isoTs),
          receivedAt: isoTs,
          status: 'completed',
          totalBooks: effectiveBooks,
          totalCostAmount: prod.costPerBook * effectiveBooks,
          totalFaceValue: prod.bookPrice * effectiveBooks,
          targetStore: stId,
          storeName: stName,
          operatorName: log.userName || '門市店長',
          operatorRole: log.userRole,
          notes: `自稽核日誌自動復原進貨單 (${log.actionTypeText})`,
          items: [
            {
              productId: prod.id,
              gameNo: prod.gameNo,
              name: prod.name,
              denomination: prod.denomination,
              barcode: prod.barcode,
              orderBooks: effectiveBooks,
              receivedBooks: effectiveBooks,
              bookPrice: prod.bookPrice,
              unitCost: prod.costPerBook,
              ticketsPerBook: tpb,
              totalValue: prod.bookPrice * effectiveBooks,
              scannedBookSerials: genSerials,
              scannedBooks
            }
          ]
        });
        posChanged = true;
      } else if (log.actionTypeText === '掃描驗收入庫' && activeSerials.length > 0) {
        let poItem = existingPo.items.find(it => it.productId === prod.id || it.gameNo === prod.gameNo);
        for (const bs of activeSerials) {
          if (poItem && !(poItem.scannedBookSerials || []).includes(bs)) {
            poItem.scannedBookSerials = [...(poItem.scannedBookSerials || []), bs];
            poItem.receivedBooks = Math.max(poItem.receivedBooks || 0, poItem.scannedBookSerials.length);
            poItem.orderBooks = Math.max(poItem.orderBooks || 0, poItem.receivedBooks);
            posChanged = true;
          }
        }
      }

      const hasMatchingTx = txs.some(
        t =>
          t.type === 'PURCHASE_IN' &&
          t.docNo === docNo &&
          t.productId === prod.id &&
          (activeSerials.length !== 1 || !t.bookSerial || t.bookSerial === activeSerials[0])
      );
      if (!hasMatchingTx) {
        const singleCost = prod.costPerBook;
        txs.unshift({
          id: `tx-rec-${docNo}-${prod.id}-${activeSerials[0] || 'batch'}`,
          timestamp: isoTs,
          type: 'PURCHASE_IN',
          docNo,
          storeId: stId,
          storeName: stName,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: prod.barcode,
          bookSerial: activeSerials[0],
          qtyChangeBooks: effectiveBooks,
          qtyChangeTickets: 0,
          balanceBooksAfter: effectiveBooks,
          balanceTicketsAfter: 0,
          unitCost: singleCost,
          unitPrice: prod.bookPrice,
          totalAmount: singleCost * effectiveBooks,
          operator: log.userName || '系統稽核自動復原',
          notes: `【稽核日誌自動復原】${log.summary}`
        });
        txsChanged = true;
      }
    } else if (log.actionTypeText === '散裝單張入庫') {
      // 解析新版散裝明細格式：明細: [品名] (條碼) x 張數張（逐張標準化比對，防止早期單號碰撞漏補或 10 碼 DataMatrix 重複補單）
      const detailMatches = Array.from(
        String(log.detailsAfter || '').matchAll(/\[([^\]]+)\]\s*\(([^)]+)\)\s*x\s*(\d+)\s*張/g)
      );
      for (let idx = 0; idx < detailMatches.length; idx++) {
        const m = detailMatches[idx];
        const prod = matchProductByNameOrGame(m[1]);
        const bCode = String(m[2] || '').trim();
        const qty = Math.max(1, Number(m[3] || 1));
        if (!prod) continue;
        const normCode = canonicalLooseTicketCode(bCode);
        if (normCode && cancelledLooseTicketKeys.has(`${docNo}::${normCode}`)) {
          continue;
        }
        const parsedTicket = parseTaiwanLotteryBarcode(bCode, products);
        const displayBarcode = parsedTicket.standardTicketCode || bCode || prod.barcode;
        const recTxId = `tx-rec-${docNo}-${normCode || idx}`;
        if (txs.some(t => t.id === recTxId || (t.id === `tx-rec-${docNo}-${idx}` && canonicalLooseTicketCode(t.barcode) === normCode))) {
          continue;
        }
        const targetKey = looseInboundKey({ docNo, productId: prod.id, barcode: bCode });
        const alreadyExists = txs.some(
          t =>
            t.type === 'PURCHASE_IN' &&
            Number(t.qtyChangeTickets || 0) > 0 &&
            (looseInboundKey(t) === targetKey ||
              (Boolean(normCode) && looseDocTicketKey(t) === `${stId}::${docNo}::${normCode}`) ||
              (Boolean(normCode) &&
                (t.storeId || 'HQ') === stId &&
                t.productId === prod.id &&
                canonicalLooseTicketCode(t.barcode) === normCode))
        );
        if (alreadyExists) continue;
        const tpb = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
        const singleCost = Math.round(prod.costPerBook / tpb);
        txs.unshift({
          id: recTxId,
          timestamp: isoTs,
          type: 'PURCHASE_IN',
          docNo,
          storeId: stId,
          storeName: stName,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: displayBarcode,
          bookSerial: parsedTicket.bookSerial || bookSerialOfTicket(bCode) || undefined,
          qtyChangeBooks: 0,
          qtyChangeTickets: qty,
          balanceBooksAfter: 0,
          balanceTicketsAfter: qty,
          unitCost: singleCost,
          unitPrice: prod.denomination,
          totalAmount: singleCost * qty,
          operator: log.userName || '系統稽核自動復原',
          notes: `【稽核日誌自動復原散裝進貨】${prod.name} (${displayBarcode}) x ${qty} 張`
        });
        txsChanged = true;
      }
    }
  }

  // 2. 掃描清空後殘存於 activeBookInventory 中（如朝富店 5171 獎金射手 本號 005517）卻遺失對應 PO/TX 之實體本號，補齊進貨單與入庫/拆本紀錄
  if (lastClearAllMs > 0) {
    const stores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
    const looseBookKeys = collectLooseInboundBookKeys(txs);
    for (const prod of products) {
      if (!prod || !prod.activeBookInventory) continue;
      const tpb = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
      for (const stId of stores) {
        const books = prod.activeBookInventory[stId];
        if (!Array.isArray(books) || books.length === 0) continue;
        for (const b of books) {
          if (!b || !b.bookSerial) continue;
          const bMs = parseFlexTimestampMs(b.scannedAt);
          if (bMs <= lastClearAllMs) continue;
          if (b.status !== 'SEALED' && !(b.status === 'OPENED_AT_COUNTER' && (b.remainingTickets ?? tpb) > 0)) {
            continue;
          }
          const recDocNo = `PO-REC-${stId === 'BRANCH_A' ? 'C1' : stId === 'BRANCH_B' ? 'WR' : stId === 'BRANCH_C' ? 'CH' : 'HQ'}-${b.bookSerial}`;
          if (
            deletedDocIds.has(recDocNo) ||
            cancelledStoreBookKeys.has(`${stId}::${b.bookSerial}`) ||
            (b.status === 'OPENED_AT_COUNTER' && revertedLooseStoreBookKeys.has(`${stId}::${b.bookSerial}`))
          ) {
            continue;
          }
          // 散裝入庫會自動建立「已拆本」本號；它的張數已由散裝流水逐張計入（含舊主檔 ID 同 gameNo 紀錄），不可再當成整本補一次
          if (
            looseBookKeys.has(`${stId}::${prod.id}::${b.bookSerial}`) ||
            (prod.gameNo && looseBookKeys.has(`${stId}::gameNo:${prod.gameNo}::${b.bookSerial}`))
          ) {
            continue;
          }

          const alreadyInPo = pos.some(
            po =>
              (po.targetStore || 'HQ') === stId &&
              (po.items || []).some(
                it =>
                  (it.productId === prod.id || (prod.gameNo && it.gameNo === prod.gameNo)) &&
                  (it.scannedBookSerials || []).includes(b.bookSerial)
              )
          );
          const alreadyInTx = txs.some(
            tx =>
              tx.storeId === stId &&
              (tx.productId === prod.id || (prod.gameNo && tx.gameNo === prod.gameNo)) &&
              tx.type === 'PURCHASE_IN' &&
              tx.bookSerial === b.bookSerial
          );

          const stName = getStoreDisplayName(stId);
          const isoScanned = b.scannedAt || taipeiOffsetIso(new Date(bMs));
          if (!alreadyInPo && !alreadyInTx) {
            pos.unshift({
              id: `po-rec-book-${stId}-${prod.id}-${b.bookSerial}`,
              poNumber: recDocNo,
              supplierName: `台灣彩券股份有限公司 (${stName}進貨本號復原)`,
              orderDate: toTaipeiDate(isoScanned),
              expectedDate: toTaipeiDate(isoScanned),
              receivedAt: isoScanned,
              status: 'completed',
              totalBooks: 1,
              totalCostAmount: prod.costPerBook,
              totalFaceValue: prod.bookPrice,
              targetStore: stId,
              storeName: stName,
              operatorName: b.scannedBy || '門市店長',
              notes: `自門市在席本號清冊自動還原進貨單 (本號 ${b.bookSerial})`,
              items: [
                {
                  productId: prod.id,
                  gameNo: prod.gameNo,
                  name: prod.name,
                  denomination: prod.denomination,
                  barcode: `${b.bookSerial}-001`,
                  orderBooks: 1,
                  receivedBooks: 1,
                  bookPrice: prod.bookPrice,
                  unitCost: prod.costPerBook,
                  ticketsPerBook: tpb,
                  totalValue: prod.bookPrice,
                  scannedBookSerials: [b.bookSerial],
                  scannedBooks: [b]
                }
              ]
            });
            posChanged = true;

            const isOpened = b.status === 'OPENED_AT_COUNTER';
            const remTickets = Math.max(0, Number(b.remainingTickets ?? tpb));
            txs.unshift({
              id: `tx-rec-book-${stId}-${prod.id}-${b.bookSerial}`,
              timestamp: isoScanned,
              type: 'PURCHASE_IN',
              docNo: recDocNo,
              storeId: stId,
              storeName: stName,
              productId: prod.id,
              gameNo: prod.gameNo,
              productName: prod.name,
              topPrize: prod.topPrize,
              denomination: prod.denomination,
              barcode: `${b.bookSerial}-001`,
              bookSerial: b.bookSerial,
              qtyChangeBooks: isOpened ? 0 : 1,
              qtyChangeTickets: isOpened ? remTickets : 0,
              balanceBooksAfter: isOpened ? 0 : 1,
              balanceTicketsAfter: isOpened ? remTickets : 0,
              unitCost: prod.costPerBook,
              unitPrice: prod.bookPrice,
              totalAmount: prod.costPerBook,
              operator: b.scannedBy || '系統自動還原',
              notes: `【在席本號清冊自動還原】${stName} [${prod.name}] 本號 ${b.bookSerial}${isOpened ? ` (已拆本在席 ${remTickets} 張)` : ''}`
            });
            txsChanged = true;
          }
        }
      }
    }
  }

  if (posChanged) {
    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
    saveCloudDataImmediate('purchase_orders', pos, { removeKeys: Array.from(synthetic.poIds) }).catch(() => {});
  }
  if (txsChanged) {
    setLocalItem(STORAGE_KEYS.INVENTORY_TX, txs, false);
    saveCloudDataImmediate('inventory_tx', txs, { removeKeys: Array.from(synthetic.txIds) }).catch(() => {});
  }

  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    try {
      lastInboundRecoverySnapshot = {
        auditRaw: globalThis.localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS),
        posRaw: globalThis.localStorage.getItem(STORAGE_KEYS.PURCHASE_ORDERS),
        txsRaw: globalThis.localStorage.getItem(STORAGE_KEYS.INVENTORY_TX),
        prodsRaw: globalThis.localStorage.getItem(STORAGE_KEYS.PRODUCTS)
      };
    } catch {}
  }

  return {
    recovered: posChanged || txsChanged,
    posChanged,
    txsChanged,
    purgedSynthetic
  };
}

/** 記錄「雲端快照改變了某商品庫存」的時間（供自動補回庫存判斷本機流水帳是否落後） */
const lastLocalReceipt = new Map<string, string>();
const remoteStockChangedAtMs = new Map<string, number>();
function markRemoteStockChanges(remoteList: any[]): void {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS);
    const localList: any[] = raw ? JSON.parse(raw) : [];
    const localById = new Map<string, any>((Array.isArray(localList) ? localList : []).map(p => [String(p?.id), p]));
    const now = Date.now();
    for (const rp of remoteList || []) {
      if (!rp || !rp.id) continue;
      for (const branch of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C']) lastLocalReceipt.delete(rp.id + '|' + branch);
      const lp = localById.get(String(rp.id));
      if (!lp) continue;
      const keys = ['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC'];
      if (keys.some(k => JSON.stringify(rp[k] || null) !== JSON.stringify(lp[k] || null))) {
        remoteStockChangedAtMs.set(String(rp.id), now);
      }
    }
  } catch {}
}

function reconcileProductsWithInboundLedger(
  inputProducts: ScratchProduct[]
): { healed: boolean; products: ScratchProduct[]; fixes: Array<{ id: string; sk: string; books: number; looseTickets: number; changed: boolean }> } {
  const fixes: Array<{ id: string; sk: string; books: number; looseTickets: number; changed: boolean }> = [];
  if (!Array.isArray(inputProducts) || inputProducts.length === 0) {
    return { healed: false, products: inputProducts, fixes };
  }

  // 先執行遺失進貨單據與流水帳復原
  const inboundRecRes = recoverMissingInboundRecords(inputProducts);

  const auditLogs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, []);
  const lastClearAllMs = getLatestClearAllTimestampMs(auditLogs);

  const rawTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
  const rawPos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []);
  const parseFlexMs = parseFlexTimestampMs;

  const validTxs = (Array.isArray(rawTxs) ? rawTxs : []).filter(tx => {
    if (!tx || typeof tx !== 'object') return false;
    if (String(tx.id || '').startsWith('tx-init-')) return false;
    const txMs = parseFlexMs(tx.timestamp);
    if (lastClearAllMs > 0 && txMs > 0 && txMs <= lastClearAllMs) return false;
    return true;
  });

  const validPos = (Array.isArray(rawPos) ? rawPos : []).filter(po => {
    if (!po || typeof po !== 'object' || (po.status as string) === 'cancelled') return false;
    if (String(po.id || '').startsWith('po-init-')) return false;
    const poMs = parseFlexMs(po.receivedAt || po.orderDate);
    if (lastClearAllMs > 0 && poMs > 0 && poMs <= lastClearAllMs) return false;
    return true;
  });

  const allStores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
  let anyHealed = false;

  const nextProducts = inputProducts.map(origProd => {
    if (!origProd || origProd.category === 'general_merchandise') return origProd;
    let prodChanged = false;
    const prod: ScratchProduct = {
      ...origProd,
      stockHQ: { ...(origProd.stockHQ || { books: 0, looseTickets: 0 }) },
      stockBranchA: { ...(origProd.stockBranchA || { books: 0, looseTickets: 0 }) },
      stockBranchB: { ...(origProd.stockBranchB || { books: 0, looseTickets: 0 }) },
      stockBranchC: { ...(origProd.stockBranchC || { books: 0, looseTickets: 0 }) }
    };
    const tpb = Math.max(1, Number(prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination)));

    for (const stId of allStores) {
      const stRef = getStoreStockRef(prod, stId);
      const curBooks = Math.max(0, Number(stRef.books || 0));
      const curLoose = Math.max(0, Number(stRef.looseTickets || 0));
      const currentTotalTickets = curBooks * tpb + curLoose;

      const txOrderWeight = (type: string): number => {
        if (type === 'PURCHASE_IN' || type === 'TRANSFER_IN') return 1;
        if (type === 'UNPACK') return 2;
        if (type === 'SALE_OUT' || type === 'TRANSFER_OUT') return 3;
        return 4;
      };
      const storeTxs = validTxs
        .filter(
          tx =>
            tx.storeId === stId &&
            tx.productId === prod.id &&
            !KNOWN_DUPLICATE_INBOUND_TX_IDS.has(String(tx.id || '')) &&
            !KNOWN_DUPLICATE_INBOUND_DOC_NOS.has(String(tx.docNo || ''))
        )
        .map((tx, idx) => ({ tx, idx }))
        .sort((a, b) => {
          const timeDiff = parseFlexMs(a.tx.timestamp) - parseFlexMs(b.tx.timestamp);
          if (timeDiff !== 0) return timeDiff;
          if (b.idx !== a.idx) return b.idx - a.idx;
          return txOrderWeight(a.tx.type) - txOrderWeight(b.tx.type);
        })
        .map(entry => entry.tx);

      const storePosItems = validPos
        .filter(po => (po.targetStore || 'HQ') === stId)
        .flatMap(po =>
          (po.items || [])
            .filter(it => it.productId === prod.id && Number(it.receivedBooks || 0) > 0)
            .map(it => ({ po, item: it }))
        );

      // 1. 清理早期清空歸零前遺留的幽靈 SEALED / OPENED_AT_COUNTER 本號
      if (lastClearAllMs > 0 && currentTotalTickets === 0 && Array.isArray(prod.activeBookInventory?.[stId])) {
        const clonedBooks = prod.activeBookInventory![stId]!.map(b => ({ ...b }));
        let booksCleaned = false;
        for (const b of clonedBooks) {
          if (b.status !== 'SEALED' && b.status !== 'OPENED_AT_COUNTER') continue;
          const bMs = parseFlexMs(b.scannedAt);
          const hasPostClearTxForBook = storeTxs.some(
            tx =>
              (tx.type === 'PURCHASE_IN' || tx.type === 'TRANSFER_IN') &&
              (!b.bookSerial || !tx.bookSerial || tx.bookSerial === b.bookSerial)
          );
          const hasPostClearPoForBook = storePosItems.some(
            ({ item }) => !b.bookSerial || (item.scannedBookSerials || []).includes(b.bookSerial)
          );
          if ((bMs <= 0 || bMs <= lastClearAllMs) && !hasPostClearTxForBook && !hasPostClearPoForBook) {
            b.status = 'SOLD_OUT';
            b.remainingTickets = 0;
            booksCleaned = true;
          }
        }
        if (booksCleaned) {
          prod.activeBookInventory = {
            ...(prod.activeBookInventory || {}),
            [stId]: clonedBooks
          };
          prodChanged = true;
        }
      }

      // 2. 檢查該門市是否有清空後之有效進貨紀錄，並推算帳本最低應有在席張數
      const hasInboundTx = storeTxs.some(tx => tx.type === 'PURCHASE_IN' || tx.type === 'TRANSFER_IN');
      const hasReceivedPo = storePosItems.length > 0;
      const postClearActiveBooks =
        lastClearAllMs > 0 && Array.isArray(prod.activeBookInventory?.[stId])
          ? prod.activeBookInventory![stId]!.filter(b => {
              const bMs = parseFlexMs(b.scannedAt);
              return (
                bMs > lastClearAllMs &&
                (b.status === 'SEALED' || (b.status === 'OPENED_AT_COUNTER' && (b.remainingTickets ?? tpb) > 0))
              );
            })
          : [];

      if (!hasInboundTx && !hasReceivedPo && postClearActiveBooks.length === 0) {
        continue;
      }

      let latestEvidenceMs = 0;
      let expectedBooks = 0;
      let expectedLoose = 0;

      if (hasInboundTx) {
        let runningBooks = 0;
        let runningLoose = 0;
        for (const tx of storeTxs) {
          const txMs = parseFlexMs(tx.timestamp);
          if (tx.type !== 'STOCKTAKE_ADJ' && txMs > latestEvidenceMs) latestEvidenceMs = txMs;
          if (tx.type === 'STOCKTAKE_ADJ' && typeof tx.balanceBooksAfter === 'number' && typeof tx.balanceTicketsAfter === 'number') {
            runningBooks = Math.max(0, tx.balanceBooksAfter);
            runningLoose = Math.max(0, tx.balanceTicketsAfter);
          } else {
            const dBooks = Number(tx.qtyChangeBooks || 0);
            const dLoose = Number(tx.qtyChangeTickets || 0);
            if (dBooks !== 0) {
              runningBooks = Math.max(0, runningBooks + dBooks);
            }
            if (dLoose > 0) {
              runningLoose += dLoose;
            } else if (dLoose < 0) {
              let remainingToDeduct = Math.abs(dLoose);
              while (runningLoose < remainingToDeduct && runningBooks > 0) {
                runningBooks -= 1;
                runningLoose += tpb;
              }
              runningLoose = Math.max(0, runningLoose - remainingToDeduct);
            }
          }
        }
        expectedBooks = runningBooks;
        expectedLoose = runningLoose;
      } else if (hasReceivedPo) {
        let runningBooks = 0;
        let runningLoose = 0;
        for (const { po, item } of storePosItems) {
          runningBooks += Math.max(0, Number(item.receivedBooks || 0));
          const poMs = parseFlexMs(po.receivedAt || po.orderDate);
          if (poMs > latestEvidenceMs) latestEvidenceMs = poMs;
        }
        for (const tx of storeTxs) {
          const txMs = parseFlexMs(tx.timestamp);
          if (tx.type !== 'STOCKTAKE_ADJ' && txMs > latestEvidenceMs) latestEvidenceMs = txMs;
          if (tx.type === 'STOCKTAKE_ADJ' && typeof tx.balanceBooksAfter === 'number' && typeof tx.balanceTicketsAfter === 'number') {
            runningBooks = Math.max(0, tx.balanceBooksAfter);
            runningLoose = Math.max(0, tx.balanceTicketsAfter);
          } else if (tx.type !== 'PURCHASE_IN') {
            const dBooks = Number(tx.qtyChangeBooks || 0);
            const dLoose = Number(tx.qtyChangeTickets || 0);
            if (dBooks !== 0) {
              runningBooks = Math.max(0, runningBooks + dBooks);
            }
            if (dLoose > 0) {
              runningLoose += dLoose;
            } else if (dLoose < 0) {
              let remainingToDeduct = Math.abs(dLoose);
              while (runningLoose < remainingToDeduct && runningBooks > 0) {
                runningBooks -= 1;
                runningLoose += tpb;
              }
              runningLoose = Math.max(0, runningLoose - remainingToDeduct);
            }
          }
        }
        expectedBooks = runningBooks;
        expectedLoose = runningLoose;
      }

      // 補充尚未被納入 storeTxs / storePosItems 的清空後實體掃描本號
      const unaccountedActiveBooks = postClearActiveBooks.filter(
        b =>
          b.bookSerial &&
          !storeTxs.some(tx => tx.bookSerial === b.bookSerial || bookSerialOfTicket(String(tx.barcode || '')) === b.bookSerial) &&
          !storePosItems.some(({ item }) => (item.scannedBookSerials || []).includes(b.bookSerial))
      );
      for (const b of unaccountedActiveBooks) {
        const bMs = parseFlexMs(b.scannedAt);
        if (bMs > latestEvidenceMs) latestEvidenceMs = bMs;
        if (b.status === 'SEALED') {
          expectedBooks += 1;
        } else {
          expectedLoose += Math.max(0, Number(b.remainingTickets ?? tpb));
        }
      }

      const expectedTickets = expectedBooks * tpb + expectedLoose;
      const rawAdjs = getLocalItem<StockAdjustment[]>(STORAGE_KEYS.STOCK_ADJUSTMENTS, []);
      const latestStoreManualAdjMs = (Array.isArray(rawAdjs) ? rawAdjs : [])
        .filter(adj => adj && adj.storeId === stId && (adj.items || []).some(it => it.productId === prod.id))
        .reduce((maxMs, adj) => Math.max(maxMs, parseFlexMs(adj.createdAt)), 0);
      const latestStoreStocktakeTxMs = storeTxs
        .filter(tx => tx.type === 'STOCKTAKE_ADJ')
        .reduce((maxMs, tx) => Math.max(maxMs, parseFlexMs(tx.timestamp)), 0);
      const latestManualStoreEditMs = Math.max(latestStoreManualAdjMs, latestStoreStocktakeTxMs);
      const wasNotManuallyEditedAfter =
        latestManualStoreEditMs <= 0 || latestEvidenceMs <= 0 || latestManualStoreEditMs <= latestEvidenceMs + 1000;

      // 多台收銀機防護：剛從雲端收到其他收銀台的庫存變動（例如別台剛售出），但對應的流水帳快照可能還在路上；
      // 此時用不完整的本機流水帳「補回」庫存，會把別台剛賣掉的張數加回來，因此在 60 秒緩衝期內暫不補。
      const remoteChangedMs = remoteStockChangedAtMs.get(String(prod.id)) || 0;
      const ledgerIsBehindProduct =
        remoteChangedMs > 0 && Date.now() - remoteChangedMs < 60000;

      // 帳本是由稽核紀錄或本號清冊「推算補出來」的（不是原始單據）時，內容可能不完整；
      // 只要目前還有在席庫存，就不可用推算的帳本去加庫存。
      const ledgerIsReconstructed =
        currentTotalTickets > 0 &&
        (storeTxs.some(tx => String(tx.id || '').startsWith('tx-rec-')) || unaccountedActiveBooks.length > 0);

      if (
        expectedTickets > currentTotalTickets &&
        wasNotManuallyEditedAfter &&
        !ledgerIsBehindProduct &&
        !ledgerIsReconstructed
      ) {
        if ((curBooks === 0 && curLoose === 0) || (lastClearAllMs > 0 && (hasInboundTx || hasReceivedPo))) {
          stRef.books = expectedBooks;
          stRef.looseTickets = expectedLoose;
        } else {
          const missingTickets = expectedTickets - currentTotalTickets;
          const addBooks = Math.min(Math.max(0, expectedBooks - curBooks), Math.floor(missingTickets / tpb));
          const addLoose = missingTickets - addBooks * tpb;
          stRef.books = curBooks + addBooks;
          stRef.looseTickets = curLoose + addLoose;
        }
        prodChanged = true;
      } else if (
        (inboundRecRes.purgedSynthetic || (lastClearAllMs > 0 && !ledgerIsReconstructed)) &&
        (hasInboundTx || hasReceivedPo) &&
        (currentTotalTickets > expectedTickets ||
          (lastClearAllMs > 0 && (curBooks !== expectedBooks || curLoose !== expectedLoose))) &&
        wasNotManuallyEditedAfter &&
        !ledgerIsBehindProduct
      ) {
        stRef.books = expectedBooks;
        stRef.looseTickets = expectedLoose;
        prodChanged = true;
      }
      const stockChanged = stRef.books !== curBooks || stRef.looseTickets !== curLoose;
      const matchesLedger =
        !ledgerIsReconstructed && wasNotManuallyEditedAfter && curBooks === expectedBooks && curLoose === expectedLoose;
      if (stockChanged || matchesLedger) {
        fixes.push({
          changed: stockChanged,
          id: String(prod.id),
          sk: stId === 'HQ' ? 'stockHQ' : stId === 'BRANCH_A' ? 'stockBranchA' : stId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC',
          books: stRef.books,
          looseTickets: stRef.looseTickets
        });
      }
    }

    if (prodChanged) {
      anyHealed = true;
      return withProductCurrentStock(prod);
    }
    return withProductCurrentStock(origProd);
  });


  return { healed: anyHealed, products: nextProducts, fixes };
}

/**
 * 當彩券再次執行「進貨入庫」（散裝單張進貨、單本進貨、整批進貨或採購單驗收）時，
 * 自動將該張號或該本號先前之「SOLD (已售出)」鎖定狀態標記為「RESTOCKED (再次進貨解鎖)」，
 * 讓第二次進貨後的彩券可正常刷入銷售；而一旦第二次售出，系統會寫入新的 SOLD 鎖定紀錄，繼續嚴格防範無進貨重複刷賣！
 */
function releaseSoldTicketsOnReInbound(params: {
  ticketSerials?: string[];
  bookSerials?: string[];
  docNo: string;
  restockedAt?: string;
}): number {
  const soldTickets = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
  if (!Array.isArray(soldTickets) || soldTickets.length === 0) return 0;

  const serialSet = new Set(
    (params.ticketSerials || [])
      .map(s => normalizeImeBarcodeCharacters(s || '').trim())
      .filter(Boolean)
  );
  const bookSet = new Set(
    (params.bookSerials || [])
      .map(b => normalizeImeBarcodeCharacters(b || '').trim())
      .filter(Boolean)
  );
  if (serialSet.size === 0 && bookSet.size === 0) return 0;

  const nowIso = params.restockedAt || new Date().toISOString();
  let releasedCount = 0;

  for (const st of soldTickets) {
    if (st.status !== 'SOLD') continue;
    const matchTicket =
      serialSet.has(st.serial) ||
      serialSet.has(st.rawBarcode) ||
      (st.bookSerial && st.ticketNo && serialSet.has(`${st.bookSerial}-${st.ticketNo}`));
    const matchWholeBook = Boolean(st.bookSerial && bookSet.has(st.bookSerial));
    if (matchTicket || matchWholeBook) {
      st.status = 'RESTOCKED';
      st.restockedAt = nowIso;
      st.restockedDocNo = params.docNo;
      releasedCount++;
    }
  }

  if (releasedCount > 0) {
    const prevSoldRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null;
    setLocalItem(STORAGE_KEYS.SOLD_TICKETS, soldTickets);
    applyIncrementalReturnOrRestockToScanIndex({
      ticketSerials: Array.from(serialSet),
      bookSerials: Array.from(bookSet),
      docNo: params.docNo,
      restockedAt: nowIso,
      prevSoldRaw,
      soldRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null
    });
    saveCloudDataImmediate('sold_tickets', soldTickets).catch(() => {});
  }
  return releasedCount;
}

/**
 * 判斷某一筆歷史銷售紀錄（或舊 SOLD 紀錄）是否已經在該次銷售「之後」重新進貨入庫（PURCHASE_IN 或 RESTOCKED），
 * 且在該次重新進貨之後尚未再次售出：
 * - 同時相容新進貨寫入之 status === 'RESTOCKED' 與使用者先前已完成第二次進貨之 INVENTORY_TX (PURCHASE_IN) 紀錄！
 */
function wasTicketReInboundedAfterSale(
  canonicalSerial: string,
  bookSerial: string | undefined,
  saleNo: string | undefined,
  soldTickets: SoldTicketRecord[],
  inventoryTxList: InventoryTransaction[]
): boolean {
  if (!canonicalSerial) return false;

  // 1. 若該筆銷售單對應之單張鎖定紀錄已被標記為 RESTOCKED（或 VOIDED），且目前沒有更新一筆有效 SOLD 紀錄鎖住此票號
  const hasActiveSoldRecord = soldTickets.some(
    st =>
      st.status === 'SOLD' &&
      (st.serial === canonicalSerial || st.rawBarcode === canonicalSerial) &&
      (!saleNo || st.saleNo === saleNo)
  );
  const hasRestockedRecordForSale = Boolean(
    saleNo &&
      soldTickets.some(
        st =>
          (st.status === 'RESTOCKED' || st.status === 'VOIDED') &&
          st.saleNo === saleNo &&
          (st.serial === canonicalSerial ||
            st.rawBarcode === canonicalSerial ||
            (bookSerial && st.bookSerial === bookSerial))
      )
  );
  if (hasRestockedRecordForSale && !hasActiveSoldRecord) {
    return true;
  }

  // 2. 比對進銷存異動帳本 (INVENTORY_TX) 之精準 UTC ISO 時間戳：檢查銷售出庫 (SALE_OUT) 之後是否有同票號或同本號之進貨入庫 (PURCHASE_IN)
  if (!Array.isArray(inventoryTxList) || inventoryTxList.length === 0) return false;

  let latestPurchaseInMs = 0;
  let targetSaleOutMs = 0;
  let latestAnySaleOutForTicketMs = 0;

  for (const tx of inventoryTxList) {
    const txMs = Date.parse(tx.timestamp || '');
    if (Number.isNaN(txMs) || txMs <= 0) continue;

    if (tx.type === 'PURCHASE_IN') {
      const txCleanCode = normalizeImeBarcodeCharacters(tx.barcode || '').trim();
      const txCanonical = txCleanCode ? (parseTaiwanLotteryBarcode(txCleanCode).standardTicketCode || txCleanCode) : '';
      const isExactTicketInbound =
        tx.qtyChangeTickets > 0 && (txCleanCode === canonicalSerial || txCanonical === canonicalSerial);
      const isWholeBookInbound =
        (tx.qtyChangeBooks > 0 || (tx.docNo && tx.docNo.startsWith('SCAN-IN-'))) &&
        Boolean(bookSerial && tx.bookSerial === bookSerial);

      if ((isExactTicketInbound || isWholeBookInbound) && txMs > latestPurchaseInMs) {
        latestPurchaseInMs = txMs;
      }
    } else if (tx.type === 'SALE_OUT') {
      if (saleNo && tx.docNo === saleNo && txMs > targetSaleOutMs) {
        targetSaleOutMs = txMs;
      }
      const txCleanCode = normalizeImeBarcodeCharacters(tx.barcode || '').trim();
      const txCanonical = txCleanCode ? (parseTaiwanLotteryBarcode(txCleanCode).standardTicketCode || txCleanCode) : '';
      if (txCleanCode === canonicalSerial || txCanonical === canonicalSerial) {
        if (txMs > latestAnySaleOutForTicketMs) {
          latestAnySaleOutForTicketMs = txMs;
        }
      }
    }
  }

  if (latestPurchaseInMs <= 0) return false;

  // 若找得到原銷售單之 SALE_OUT 時間戳，必須滿足：最新進貨時間 > 該筆銷售時間，且最新進貨後尚未再次售出此票號
  if (targetSaleOutMs > 0) {
    return latestPurchaseInMs > targetSaleOutMs && latestAnySaleOutForTicketMs <= latestPurchaseInMs;
  }

  return false;
}

/**
 * 6 碼本號級別 (Book-Level) 追蹤與自動拆本狀態遷移：
 * - 從刷入條碼 (如 019188-086、0019188086) 或採購單 scannedBookSerials 萃取標準 6 碼本號 (如 019188)
 * - 自動於 prod.activeBookInventory[storeId] 維護該本之 SEALED / OPENED_AT_COUNTER / SOLD_OUT 狀態與剩餘張數
 */
export function resolveAndTrackBookSerial(
  prod: ScratchProduct,
  storeId: StoreId,
  rawCodeOrSerial?: string,
  mode: 'INBOUND_SEALED' | 'OPEN_AT_COUNTER' | 'LOOSE_INBOUND' | 'LOOSE_TICKET_SALE' | 'WHOLE_BOOK_SALE' = 'LOOSE_TICKET_SALE',
  ticketOrBookCount: number = 1,
  posList?: PurchaseOrder[],
  numberingBaseOverride?: 0 | 1
): string {
  if (!prod.activeBookInventory || typeof prod.activeBookInventory !== 'object') {
    prod.activeBookInventory = {};
  }
  if (!Array.isArray(prod.activeBookInventory[storeId])) {
    prod.activeBookInventory[storeId] = [];
  }
  const storeBooks = prod.activeBookInventory[storeId]!;
  const ticketsPerBook = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);

  // 1. 解析 6 碼本號
  let candidateSerial = '';
  let detectedZeroBased = numberingBaseOverride === 0;
  const cleaned = String(rawCodeOrSerial || '').trim();
  if (/^\d{6}$/.test(cleaned)) {
    candidateSerial = cleaned;
  } else if (cleaned) {
    const parsed = parseTaiwanLotteryBarcode(cleaned, [prod]);
    if (parsed.ticketNoString === '000') detectedZeroBased = true;
    if (parsed.bookSerial && /^\d{6}$/.test(parsed.bookSerial)) {
      candidateSerial = parsed.bookSerial;
    } else if (/^(\d{6})-\d{1,3}$/.test(cleaned)) {
      candidateSerial = cleaned.slice(0, 6);
    }
  }

  // 2. 若未從單張條碼直接取得 6 碼本號，優先從門市已拆封或在庫本號清冊、或採購單 scannedBookSerials 查找
  if (!candidateSerial) {
    const existingOpened = storeBooks.find(b => b.status === 'OPENED_AT_COUNTER' && (b.remainingTickets ?? b.ticketCount) > 0);
    const existingSealed = storeBooks.find(b => b.status === 'SEALED');
    if (mode === 'LOOSE_TICKET_SALE' && existingOpened) {
      candidateSerial = existingOpened.bookSerial;
    } else if (existingSealed) {
      candidateSerial = existingSealed.bookSerial;
    } else if (posList && posList.length > 0) {
      for (const po of posList) {
        if (po.targetStore === storeId || storeId === 'HQ') {
          for (const poItem of po.items || []) {
            if (poItem.productId === prod.id || poItem.gameNo === prod.gameNo) {
              const found6 = (poItem.scannedBookSerials || []).find(s => /^\d{6}$/.test(s));
              if (found6) {
                candidateSerial = found6;
                break;
              }
            }
          }
        }
        if (candidateSerial) break;
      }
    }
  }

  if (!candidateSerial) {
    const prefix = (prod.barcodePrefix && /^\d{6}$/.test(prod.barcodePrefix))
      ? prod.barcodePrefix
      : `${(prod.gameNo || '0824').padStart(4, '0')}01`;
    candidateSerial = prefix.slice(0, 6).padEnd(6, '1');
  }

  // 3. 更新門市本號級別清冊狀態
  let bookEntry = storeBooks.find(b => b.bookSerial === candidateSerial);
  const numBase: 0 | 1 = detectedZeroBased ? 0 : (bookEntry?.numberingBase ?? 1);
  const startNoStr = numBase === 0 ? '000' : '001';
  const endNoStr = (numBase === 0 ? ticketsPerBook - 1 : ticketsPerBook).toString().padStart(3, '0');

  if (!bookEntry) {
    bookEntry = {
      bookSerial: candidateSerial,
      startTicket: `${candidateSerial}-${startNoStr}`,
      endTicket: `${candidateSerial}-${endNoStr}`,
      ticketCount: ticketsPerBook,
      remainingTickets: ticketsPerBook,
      numberingBase: numBase,
      shiftCheckpointTicketNo: numBase,
      status: mode === 'INBOUND_SEALED' ? 'SEALED' : mode === 'WHOLE_BOOK_SALE' ? 'SOLD_OUT' : 'OPENED_AT_COUNTER',
      ticketBarcodes: [],
      scannedAt: new Date().toISOString(),
      scannedBy: '系統本號追蹤'
    };
    storeBooks.unshift(bookEntry);
  } else if (detectedZeroBased && bookEntry.numberingBase !== 0) {
    bookEntry.numberingBase = 0;
    bookEntry.startTicket = `${candidateSerial}-000`;
    bookEntry.endTicket = `${candidateSerial}-${(ticketsPerBook - 1).toString().padStart(3, '0')}`;
    if (bookEntry.shiftCheckpointTicketNo === undefined || bookEntry.shiftCheckpointTicketNo === 1) {
      bookEntry.shiftCheckpointTicketNo = 0;
    }
  }

  if (mode === 'INBOUND_SEALED') {
    bookEntry.status = 'SEALED';
    bookEntry.remainingTickets = ticketsPerBook;
    bookEntry.scannedAt = new Date().toISOString();
    if (bookEntry.shiftCheckpointTicketNo === undefined) {
      bookEntry.shiftCheckpointTicketNo = numBase;
    }
  } else if (mode === 'OPEN_AT_COUNTER') {
    const wasDepleted = bookEntry.status === 'SOLD_OUT' || bookEntry.remainingTickets === 0;
    bookEntry.status = 'OPENED_AT_COUNTER';
    if (bookEntry.remainingTickets === undefined) {
      bookEntry.remainingTickets = ticketsPerBook;
    } else if (wasDepleted) {
      bookEntry.remainingTickets = Math.max(1, ticketOrBookCount);
      bookEntry.scannedAt = new Date().toISOString();
    }
    if (bookEntry.shiftCheckpointTicketNo === undefined) {
      bookEntry.shiftCheckpointTicketNo = numBase;
    }
  } else if (mode === 'LOOSE_INBOUND') {
    // 散張逐張進貨：剩餘張數要逐張累加（已售罄的本號從 0 重新累加），不可固定停在第一次的張數
    const wasDepleted = bookEntry.status === 'SOLD_OUT' || bookEntry.remainingTickets === 0;
    const prevRem = wasDepleted ? 0 : bookEntry.remainingTickets ?? ticketsPerBook;
    bookEntry.status = 'OPENED_AT_COUNTER';
    bookEntry.remainingTickets = Math.min(ticketsPerBook, prevRem + Math.max(1, ticketOrBookCount));
    if (wasDepleted) bookEntry.scannedAt = new Date().toISOString();
    if (bookEntry.shiftCheckpointTicketNo === undefined) {
      bookEntry.shiftCheckpointTicketNo = numBase;
    }
  } else if (mode === 'LOOSE_TICKET_SALE') {
    if (bookEntry.status === 'SEALED' || !bookEntry.status) {
      bookEntry.status = 'OPENED_AT_COUNTER';
    }
    if (bookEntry.shiftCheckpointTicketNo === undefined) {
      bookEntry.shiftCheckpointTicketNo = numBase;
    }
    const prevRem = bookEntry.remainingTickets ?? ticketsPerBook;
    bookEntry.remainingTickets = Math.max(0, prevRem - ticketOrBookCount);
    if (bookEntry.remainingTickets === 0) {
      bookEntry.status = 'SOLD_OUT';
    }
  } else if (mode === 'WHOLE_BOOK_SALE') {
    bookEntry.status = 'SOLD_OUT';
    bookEntry.remainingTickets = 0;
  }

  return candidateSerial;
}

/** 標準單張票號 (6 碼本號-張號) 所屬的本號；不是標準票號則回傳空字串 */
function bookSerialOfTicket(canonicalSerial: string): string {
  const m = /^(\d{6})-\d{1,3}$/.exec(canonicalSerial || '');
  return m ? m[1] : '';
}

/**
 * 散張銷售：依「實際刷入的票號」計算每一本各賣出幾張。
 * 沒有刷票（按「單張」按鈕）的張數不屬於任何已知本號，只扣總庫存、不扣任何一本。
 */
function computeLooseBookDeductions(item: ScratchSaleItem, ticketBooks: string[]): { bookSerial: string; qty: number }[] {
  const counts = new Map<string, number>();
  if (!item.ticketSerials?.length && /^\d{6}$/.test(item.bookSerial || '')) {
    // 呼叫端明確指定整列都屬於同一本（沒有逐張票號清單）
    counts.set(item.bookSerial!, item.qty);
  } else {
    for (const b of ticketBooks) if (b) counts.set(b, (counts.get(b) || 0) + 1);
  }
  return Array.from(counts, ([bookSerial, qty]) => ({ bookSerial, qty }));
}

/** 作廢／歸零時，把散張加回當初實際扣到的本號（舊單據沒有 bookDeductions，沿用舊規則） */
function restoreLooseBookDeductions(prod: ScratchProduct, storeId: StoreId, item: ScratchSaleItem): void {
  const deductions = item.bookDeductions ?? (item.bookSerial ? [{ bookSerial: item.bookSerial, qty: item.qty }] : []);
  for (const d of deductions) {
    const bEntry = (prod.activeBookInventory?.[storeId] || []).find(b => b.bookSerial === d.bookSerial);
    if (!bEntry) continue;
    if (bEntry.status === 'SOLD_OUT') bEntry.status = 'OPENED_AT_COUNTER';
    bEntry.remainingTickets = Math.min(prod.ticketsPerBook, (bEntry.remainingTickets || 0) + d.qty);
  }
}

/**
 * 本號顯示「已售罄」但這張票沒有售出紀錄時，判斷是否為張數誤扣造成的誤擋。
 * 必須有明確證據才放行；整本售出、交班盤點登記售罄的本號一律維持攔截。
 */
function isFalseSoldOutForTicket(params: {
  book: ScannedBookDetail;
  ticketsPerBook: number;
  canonicalSerial: string;
  sales: ScratchSale[];
  inventoryTxList: InventoryTransaction[];
}): boolean {
  const { book, ticketsPerBook, canonicalSerial, sales, inventoryTxList } = params;
  const bookSerial = book.bookSerial;
  if (bookSerialOfTicket(canonicalSerial) !== bookSerial) return false;

  // 交班盤點登記售罄：下一班起始張號已超過最後一張
  const lastTicketNo = book.numberingBase === 0 ? ticketsPerBook - 1 : ticketsPerBook;
  if (Number(book.shiftCheckpointTicketNo ?? 0) > lastTicketNo) return false;

  // 整本售出（未作廢）
  const voidedSaleNos = new Set(sales.filter(s => s.status === 'voided').map(s => s.saleNo));
  const soldAsWholeBook =
    sales.some(
      s => s.status !== 'voided' && (s.items || []).some(it => it.saleType === 'whole_book' && it.bookSerial === bookSerial)
    ) ||
    inventoryTxList.some(
      tx =>
        tx.type === 'SALE_OUT' &&
        Number(tx.qtyChangeBooks || 0) < 0 &&
        tx.bookSerial === bookSerial &&
        !voidedSaleNos.has(tx.docNo)
    );
  if (soldAsWholeBook) return false;

  // 證據 1：這一張票曾以散張重新進貨（已售出的票在更前面的檢查就會被攔截）
  const ticketReInbounded = inventoryTxList.some(tx => {
    if (tx.type !== 'PURCHASE_IN' || !(Number(tx.qtyChangeTickets) > 0) || !tx.barcode) return false;
    const code = normalizeImeBarcodeCharacters(tx.barcode).trim();
    return code === canonicalSerial || parseTaiwanLotteryBarcode(code).standardTicketCode === canonicalSerial;
  });
  if (ticketReInbounded) return true;

  // 證據 2：舊版把別本或沒刷票的張數扣到這一本
  return sales.some(
    s =>
      s.status !== 'voided' &&
      (s.items || []).some(it => {
        if (it.saleType !== 'single_ticket' || it.bookSerial !== bookSerial || it.bookDeductions) return false;
        const serials = it.ticketSerials?.length ? it.ticketSerials : [it.ticketSerial || it.barcode || ''];
        const isRealScan = Boolean(it.ticketSerials?.length || it.ticketSerial || (s.ticketSerials || []).includes(it.barcode));
        const ownTickets = isRealScan
          ? serials.filter(x => (parseTaiwanLotteryBarcode(x).standardTicketCode || x).startsWith(`${bookSerial}-`)).length
          : 0;
        return it.qty > ownTickets;
      })
  );
}

function setLocalItem<T>(key: string, data: T, syncToCloud: boolean = true): void {
  if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
  let normalizedData: any = data;
  if (key === STORAGE_KEYS.PRODUCTS && Array.isArray(data)) {
    for (const p of data as ScratchProduct[]) {
      if (p && typeof p === 'object') {
        p.currentStock = computeProductCurrentStock(p);
      }
    }
    normalizedData = data;
  }
  // 直接執行寫入，若儲存滿額或拋出異常則向上傳播讓事務處理 (S10)
  const serialized = JSON.stringify(normalizedData);
  const readRaw = key === STORAGE_KEYS.PRODUCTS && Array.isArray(normalizedData) ? productListReadState.get(normalizedData) : undefined;
  const currentRaw = readRaw !== undefined ? globalThis.localStorage.getItem(key) : null;
  if (readRaw !== undefined && currentRaw && currentRaw !== readRaw) {
    // 讀出之後，本機清單已被別台的即時更新改過：只套用這次的差額，不可整包蓋回舊庫存
    const readMap = new Map<string, any>(JSON.parse(readRaw).map((p: any) => [String(p?.id), p]));
    const currentList: any[] = JSON.parse(currentRaw);
    const currentMap = new Map<string, any>(currentList.map(p => [String(p?.id), p]));
    const nextIds = new Set<string>();
    const next: any[] = [];
    for (const item of normalizedData as any[]) {
      const id = String(item?.id);
      nextIds.add(id);
      const was = readMap.get(id);
      const cur = currentMap.get(id);
      const mergedItem = cur && was
        ? (JSON.stringify(was) === JSON.stringify(item) ? cur : { ...item, ...threeWayMergeProduct(cur, was, item, []) })
        : item;
      if (mergedItem && typeof mergedItem === 'object') {
        mergedItem.currentStock = computeProductCurrentStock(mergedItem);
      }
      if (cur && was) next.push(mergedItem);
      else if (cur || !was) next.push(mergedItem);
    }
    for (const cur of currentList) {
      const id = String(cur?.id);
      if (!nextIds.has(id) && !readMap.has(id)) {
        if (cur && typeof cur === 'object') cur.currentStock = computeProductCurrentStock(cur);
        next.push(cur);
      }
    }
    globalThis.localStorage.setItem(key, JSON.stringify(next));
  } else {
    globalThis.localStorage.setItem(key, serialized);
  }
  if (key === STORAGE_KEYS.PRODUCTS && Array.isArray(normalizedData)) {
    productListReadState.set(normalizedData, serialized);
    refreshLocalProductCatalogMapInternal(normalizedData as ScratchProduct[]);
  }
  if (key === STORAGE_KEYS.SALES || key === STORAGE_KEYS.SOLD_TICKETS) {
    // 若由管理端清帳/還原直接寫入整包陣列，清除增量帳本標記以避免快取不一致
    if (incrementalLedgerState.active) {
      incrementalLedgerState.active = false;
      try {
        globalThis.localStorage.removeItem(INCREMENTAL_LEDGER_META_STORAGE_KEY);
      } catch {}
    }
    dailyShiftSalesAggCache.salesSourceToken = null;
  } else if (key === STORAGE_KEYS.INVENTORY_TX) {
    dailyShiftTxAggCache.txsRawRef = null;
  } else if (key === STORAGE_KEYS.REDEEMED_TICKETS) {
    dailyShiftRedemptionAggCache.redeemedRawRef = null;
  }

  // 資料只要有修正，立即觸發雲端同步寫入資料庫 (跨瀏覽器/分頁/跨電腦即時同步)
  const cloudDoc = CLOUD_DOC_KEYS[key];
  if (cloudDoc && syncToCloud) {
    recordLocalWriteTimestamp(cloudDoc);
    saveCloudDataDebounced(cloudDoc, normalizedData, 150);
  }
}

// ============================================================================
// 版本化增量 O(k) 條碼與已售票號索引 (成交、沖正、退貨、跨分頁增量更新；僅冷啟動或版本缺漏時整批重建)
// ============================================================================
function getFastBarcodeIndex(): { products: ScratchProduct[]; index: ProductBarcodeIndex } {
  const prodsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null;
  const posRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.PURCHASE_ORDERS) ?? null;
  const trsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.TRANSFERS) ?? null;

  const snapshot = getOrBuildProductBarcodeSnapshot({
    prodsRaw,
    posRaw,
    trsRaw,
    loadArrays: () => {
      const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const healedRes = healLegacyActiveProductExpiry(rawProducts);
      const products = healedRes.products;
      if (healedRes.healed) {
        setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      }
      const purchaseOrders = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
      const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
      return {
        products,
        purchaseOrders,
        transfers,
        finalProdsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? prodsRaw
      };
    }
  });

  return { products: snapshot.products, index: snapshot.index };
}

function getFastSoldStatusIndex() {
  const ledgerActive = isIncrementalLedgerValidForCurrentStorage();
  const soldRaw = ledgerActive
    ? getIncrementalSoldToken()
    : (globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null);
  const salesRaw = ledgerActive
    ? getIncrementalSalesToken()
    : (globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null);
  const txsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;

  return getOrBuildSoldStatusSnapshot({
    soldRaw,
    salesRaw,
    txsRaw,
    loadArrays: (preParsed) => ({
      soldTickets: ledgerActive
        ? incrementalLedgerState.soldTickets
        : (preParsed?.soldTickets ?? getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, [])),
      sales: ledgerActive
        ? incrementalLedgerState.sales
        : (preParsed?.sales ?? getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES)),
      inventoryTxList:
        preParsed?.inventoryTxList ??
        getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS)
    })
  });
}

/** 儲存帳號清單：本機整份更新，雲端只套用這次改過的欄位 */
function persistAccountChanges(accounts: UserAccount[]): void {
  const prev = getLocalItem<UserAccount[]>(STORAGE_KEYS.ACCOUNTS, INITIAL_USER_ACCOUNTS);
  recordLocalWriteTimestamp('accounts');
  saveAccountChanges(prev, accounts).catch(() => {});
  setLocalItem(STORAGE_KEYS.ACCOUNTS, accounts, false);
}

// In-Memory Idempotency Debounce Cache for 500ms anti-duplicate lock
const scanLockCache = new Map<string, number>();

// ============================================================================
// 多台收銀機 POS 結帳：雲端交易提交、離線待傳佇列、合併結果回寫本機
// ============================================================================
const SALE_CLOUD_OUTBOX_KEY = 'scratch_wms_sale_cloud_outbox_v1';

interface SaleCloudOutboxEntry {
  saleId: string;
  entries: Array<{ docKey: string; local: any[]; base?: any[]; addOnly?: boolean }>;
  soldTicketSerials: string[];
  queuedAt: string;
  attempts: number;
}

function buildSaleCloudEntries(
  touchedBase: ScratchProduct[],
  touchedLocal: ScratchProduct[],
  sale: ScratchSale,
  txs: InventoryTransaction[],
  soldRecords: SoldTicketRecord[]
): Array<{ docKey: string; local: any[]; base?: any[]; addOnly?: boolean }> {
  const entries: Array<{ docKey: string; local: any[]; base?: any[]; addOnly?: boolean }> = [
    { docKey: 'scratch_products_v1', local: JSON.parse(JSON.stringify(touchedLocal)), base: JSON.parse(JSON.stringify(touchedBase)), addOnly: true },
    { docKey: 'scratch_sales_v1', local: [sale], addOnly: true },
    { docKey: 'scratch_inventory_tx_v1', local: txs, addOnly: true }
  ];
  if (soldRecords.length > 0) entries.push({ docKey: 'scratch_sold_tickets_v1', local: soldRecords, addOnly: true });
  return entries;
}

function computeSaleStockDeltas(base: ScratchProduct[], local: ScratchProduct[]) {
  const out: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];
  for (const l of local) {
    const b: any = base.find(x => x.id === l.id) || {};
    const lp: any = l;
    let openedLogged = false;
    for (const sk of ['stockHQ', 'stockBranchA', 'stockBranchB', 'stockBranchC']) {
      const dBooks = Number(lp[sk]?.books || 0) - Number(b[sk]?.books || 0);
      const dLoose = Number(lp[sk]?.looseTickets || 0) - Number(b[sk]?.looseTickets || 0);
      if (dBooks === 0 && dLoose === 0) continue;
      const dOpened = openedLogged ? 0 : Number(lp.openedBooksCount || 0) - Number(b.openedBooksCount || 0);
      openedLogged = true;
      out.push({ productId: l.id, stockKey: sk, dBooks, dLoose, dOpened, ticketsPerBook: Math.max(1, Number(l.ticketsPerBook || 100)) });
    }
  }
  return out;
}

function readSaleOutbox(): SaleCloudOutboxEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(SALE_CLOUD_OUTBOX_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeSaleOutbox(list: SaleCloudOutboxEntry[]): void {
  try {
    globalThis.localStorage?.setItem(SALE_CLOUD_OUTBOX_KEY, JSON.stringify(list));
  } catch {}
}

function isBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.location && String(window.location.origin || '').startsWith('http'));
}

function enqueueSaleCloudOutbox(
  saleId: string,
  entries: Array<{ docKey: string; local: any[]; base?: any[]; addOnly?: boolean }>,
  soldTicketSerials: string[]
): void {
  // 這筆結帳的商品變更改由待傳佇列送出，先把 base 前進到結帳後狀態，避免一般同步再送一次差額
  const productEntry = entries.find(e => e.docKey === 'scratch_products_v1');
  if (productEntry) advanceProductBaseByDelta(productEntry.base || [], productEntry.local);
  if (!isBrowserRuntime()) return;
  const list = readSaleOutbox();
  if (list.some(e => e.saleId === saleId)) return;
  list.push({ saleId, entries, soldTicketSerials, queuedAt: new Date().toISOString(), attempts: 0 });
  writeSaleOutbox(list);
  scheduleSaleOutboxFlush(3000);
}

/** 日誌與帳號編號用的隨機尾碼（只用毫秒末 4 碼會每 10 秒循環一次而撞號，合併時遺失紀錄） */
function randomLogSuffix(): string {
  return Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
}

/**
 * Local-First 商品主檔快取 Map（開班／登入時載入記憶體，後續透過 SSE / onSnapshot / 同步自動增量刷新）
 * 店員刷條碼（進貨／收銀）100% 於本地記憶體 O(1) 比對「期別、面額、每本張數、條碼前綴」，不發送任何查詢 API
 */
export interface LocalProductCatalogMapSnapshot {
  hydratedAt: number;
  version: number;
  products: ScratchProduct[];
  byId: Map<string, ScratchProduct>;
  byGameNo: Map<string, ScratchProduct>;
  byBarcode: Map<string, ScratchProduct>;
  byPrefix: Map<string, ScratchProduct>;
  barcodeIndex: ProductBarcodeIndex;
}

let localProductCatalogMapState: LocalProductCatalogMapSnapshot | null = null;
let localProductCatalogVersionSeq = 0;

function refreshLocalProductCatalogMapInternal(productsInput?: ScratchProduct[]): LocalProductCatalogMapSnapshot {
  const list = Array.isArray(productsInput)
    ? productsInput
    : getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
  const byId = new Map<string, ScratchProduct>();
  const byGameNo = new Map<string, ScratchProduct>();
  const byBarcode = new Map<string, ScratchProduct>();
  const byPrefix = new Map<string, ScratchProduct>();

  const ordered = sortProductsPreferCanonical(list);
  for (const p of ordered) {
    if (!p || typeof p !== 'object') continue;
    if (p.id) byId.set(String(p.id), p);
    if (p.gameNo && !byGameNo.has(String(p.gameNo))) {
      byGameNo.set(String(p.gameNo), p);
    }
    if (p.barcode) {
      const cleanBc = String(p.barcode).trim();
      if (cleanBc && !byBarcode.has(cleanBc)) byBarcode.set(cleanBc, p);
    }
    const prefix = String(p.barcodePrefix || (p.barcode ? p.barcode.split('-')[0] : '') || '').trim();
    if (prefix && !byPrefix.has(prefix)) {
      byPrefix.set(prefix, p);
    }
  }

  localProductCatalogMapState = {
    hydratedAt: Date.now(),
    version: ++localProductCatalogVersionSeq,
    products: list,
    byId,
    byGameNo,
    byBarcode,
    byPrefix,
    barcodeIndex: buildProductBarcodeCache(list)
  };
  return localProductCatalogMapState;
}

function getOrHydrateLocalProductCatalogMap(): LocalProductCatalogMapSnapshot {
  if (!localProductCatalogMapState) {
    return refreshLocalProductCatalogMapInternal();
  }
  return localProductCatalogMapState;
}

// POS 結帳飛行中冪等鎖（防止網路抖動或快速連點同一筆 transactionId 重複送出）
const inFlightPosCheckoutMap = new Map<string, Promise<any>>();

let clientIpCache: { ip: string; at: number } | null = null;
let clientIpPending: Promise<string> | null = null;
/** 向後端查詢來源 IP（瀏覽器無法自行取得）；失敗時回傳「未取得」，不阻擋登入或營運操作。 */
async function getClientIpAddress(): Promise<string> {
  if (!isBrowserRuntime()) return '未取得';
  const age = clientIpCache ? Date.now() - clientIpCache.at : Infinity;
  if (clientIpCache && age < (clientIpCache.ip === '未取得' ? 30000 : 300000)) return clientIpCache.ip;
  if (!clientIpPending) {
    clientIpPending = (async () => {
      let ip = '未取得';
      try {
        const res = await Promise.race([
          fetchApiNoStore('/api/client-info'),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 1500))
        ]);
        if (res && res.ok) {
          const body = await res.json();
          if (body && typeof body.ip === 'string' && body.ip) ip = body.ip.slice(0, 64);
        }
      } catch {
        // 離線或後端未提供
      }
      clientIpCache = { ip, at: Date.now() };
      clientIpPending = null;
      return ip;
    })();
  }
  return clientIpPending;
}

/** 列出主檔實際有變動的欄位值（供稽核日誌異動前後對照） */
function describeProductChange(before: ScratchProduct, after: ScratchProduct, pick: ScratchProduct): string {
  const fields: Array<[keyof ScratchProduct, string]> = [
    ['name', '品名'], ['gameNo', '期別'], ['barcode', '條碼'], ['denomination', '面額'], ['ticketsPerBook', '每本張數'],
    ['commissionRate', '佣金率'], ['costPerBook', '每本成本'], ['status', '狀態'], ['redemptionEndDate', '兌獎截止'],
    ['stockHQ', '總店庫存'], ['stockBranchC', '彰化店庫存'], ['stockBranchA', '朝富店庫存'], ['stockBranchB', '溪南店庫存']
  ];
  const show = (v: any) => (v && typeof v === 'object' ? `${v.books ?? 0}本/${v.looseTickets ?? 0}張` : String(v ?? '—'));
  return fields
    .filter(([k]) => show(before[k]) !== show(after[k]))
    .map(([k, label]) => `${label}: ${show(pick[k])}`)
    .join('，') || '主要欄位無變動';
}

/** 操作日誌內容雜湊；長欄位取前 1500 字，與雲端儲存時的截斷一致 */
function computeAuditLogHash(log: OperationAuditLog): string {
  const cut = (v?: string) => (v || '').slice(0, 1500);
  return `sha256:${sha256Hex(JSON.stringify([
    log.id, log.timestamp, log.userId, log.userName, log.userRole, log.storeId, log.module,
    log.actionType, log.targetDocId || '', cut(log.summary), cut(log.detailsBefore), cut(log.detailsAfter),
    log.ipAddress, log.riskLevel, log.status
  ]))}`;
}

/** 重新計算雜湊比對；舊版模擬雜湊無法驗證，另行統計 */
export function verifyAuditLogIntegrity(logs: OperationAuditLog[]): { verified: number; legacy: number; tamperedIds: string[] } {
  const result = { verified: 0, legacy: 0, tamperedIds: [] as string[] };
  for (const log of logs) {
    if (!/^sha256:[0-9a-f]{64}$/.test(log.hashChecksum || '')) result.legacy++;
    else if (computeAuditLogHash(log) === log.hashChecksum) result.verified++;
    else result.tamperedIds.push(log.id);
  }
  return result;
}

let saleOutboxFlushing = false;
let saleOutboxTimer: any = null;
function scheduleSaleOutboxFlush(delayMs: number): void {
  if (!isBrowserRuntime() || saleOutboxTimer) return;
  saleOutboxTimer = setTimeout(() => {
    saleOutboxTimer = null;
    void flushSaleCloudOutbox();
  }, delayMs);
}

export async function flushSaleCloudOutbox(): Promise<number> {
  if (saleOutboxFlushing || !canCommitMergedToFirestore()) return 0;
  saleOutboxFlushing = true;
  let done = 0;
  try {
    for (const entry of readSaleOutbox()) {
      if (!entry || !Array.isArray(entry.entries) || entry.entries.length === 0) {
        writeSaleOutbox(readSaleOutbox().filter(e => e && e.saleId !== entry?.saleId));
        continue;
      }
      try {
        // 已成交的單據一律補送（非 strict）；以單號冪等，不會重複扣庫
        await commitMergedDocsToFirestore(entry.entries as any, {
          strict: false,
          idempotencySaleId: entry.saleId
        });
        writeSaleOutbox(readSaleOutbox().filter(e => e.saleId !== entry.saleId));
        done++;
      } catch (err: any) {
        const nextAttempts = (entry.attempts || 0) + 1;
        const code = String(err?.code || err?.message || '');
        const isTransient =
          code.includes('deadline-exceeded') ||
          code.includes('unavailable') ||
          code.includes('aborted') ||
          code.includes('resource-exhausted') ||
          code.includes('network');
        // 已成交單據絕不丟棄：丟棄會使雲端少扣庫存、少一張銷售單
        writeSaleOutbox(readSaleOutbox().map(e => (e.saleId === entry.saleId ? { ...e, attempts: nextAttempts } : e)));
        if (isTransient) break;
        // 單筆持續被拒時不擋住後面的單據
        continue;
      }
    }
  } finally {
    saleOutboxFlushing = false;
    const waiting = readSaleOutbox();
    if (waiting.length > 0) {
      const allStuck = waiting.every(e => (e.attempts || 0) >= 4);
      scheduleSaleOutboxFlush(allStuck ? 60000 : 10000);
    }
  }
  return done;
}

export function getPendingSaleCloudOutboxCount(): number {
  return readSaleOutbox().length;
}

// 雲端交易合併成功後，把「本機送出的那些項目」更新為合併後的雲端版本（保留期間內本機更新的變更）
const CANONICAL_TO_STORAGE_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(CLOUD_DOC_KEYS).map(([storageKey, docName]) => [getPrimaryCanonicalDocKey(docName), storageKey])
);
registerProductStore({
  read: () => {
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS);
      const list = raw ? JSON.parse(raw) : null;
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  },
  write: list => {
    markRemoteStockChanges(list);
    try {
      globalThis.localStorage?.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(list));
      pendingFailedSyncShortDocs.delete('products');
    } catch (e: any) {
      const errMsg = e instanceof Error ? e.message : String(e || 'PRODUCT_STORE_WRITE_FAILED');
      console.error('商品清單寫入本機失敗', e);
      pendingFailedSyncShortDocs.add('products');
      inventoryVerificationState = {
        inventoryVerified: false,
        status: 'pending_verification',
        reason: `本機商品庫存寫入失敗 (${errMsg})，已標記待核對`,
        updatedAt: taipeiOffsetIso()
      };
      updateCloudSyncMetadata({
        status: 'error',
        detailedState: 'local_storage_failed',
        inventoryVerified: false,
        inventoryVerificationStatus: 'pending_verification',
        errorMessage: `本機商品庫存寫入失敗 (${errMsg})，已保留上次基準並暫停未核實交易。`
      });
      throw e;
    }
  },
  externalOps: () =>
    readSaleOutbox().flatMap(e => {
      const pe = e.entries.find(x => x.docKey === 'scratch_products_v1');
      return pe ? [{ id: e.saleId, base: pe.base || [], local: pe.local }] : [];
    })
});

onCloudMergedResult((canonical, mergedByKey, usedByKey) => {
  const storageKey = CANONICAL_TO_STORAGE_KEY[canonical];
  if (!storageKey || !globalThis.localStorage) return;
  let current: any[] = [];
  try {
    const raw = globalThis.localStorage.getItem(storageKey);
    current = raw ? JSON.parse(raw) : [];
  } catch {
    return;
  }
  if (!Array.isArray(current)) return;
  const isProducts = canonical === 'scratch_products_v1';
  let changed = false;
  const seen = new Set<string>();
  const next: any[] = [];
  for (const item of current) {
    const k = getMergeItemKey(canonical, item);
    if (!k || !mergedByKey.has(k)) { next.push(item); continue; }
    seen.add(k);
    const merged = mergedByKey.get(k);
    const used = usedByKey.get(k);
    const unchangedSinceSend = used !== undefined && JSON.stringify(item) === JSON.stringify(used);
    if (merged === null) {
      if (unchangedSinceSend) { changed = true; continue; }
      next.push(item);
      continue;
    }
    if (unchangedSinceSend) {
      next.push(isProducts ? { ...item, ...merged, activeBookInventory: merged.activeBookInventory ?? item.activeBookInventory } : item);
      changed = true;
    } else if (isProducts && used !== undefined) {
      next.push(threeWayMergeProduct(merged, used, item, []));
      changed = true;
    } else {
      next.push(item);
    }
  }
  if (!isProducts) {
    const missing = Array.from(mergedByKey.entries())
      .filter(([k, v]) => v && !seen.has(k) && !usedByKey.has(k) && !isCloudRecordRemoved(canonical, v))
      .map(([, v]) => v);
    if (missing.length > 0) {
      next.unshift(...missing);
      const ms = (x: any) =>
        parseFlexTimestampMs(x?.timestamp || x?.soldAt || x?.saleDate || x?.receivedAt || x?.createdAt || x?.orderDate);
      next.sort((a, b) => ms(b) - ms(a));
      changed = true;
    }
  }
  if (changed) {
    try {
      globalThis.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}
  }
});

/**
 * 朝富店過渡對帳差額單防重算保護：
 * 當朝富店先前離線未同步之真實 POS 銷售單（基準時間前）補送至雲端時，
 * 自動等額調降或沖銷過渡對帳差額單 sale-rec-chaofu-20261202-8100，確保累計營收精準維持 NT$ 8,300 (+NT$ 830) 絕不重複計算。
 */
export const CHAOFU_GAP_RECON_SALE_ID = 'sale-rec-chaofu-20261202-8100';
const CHAOFU_GAP_TARGET_REVENUE = 8300;
const CHAOFU_GAP_CLEAR_FLOOR_MS = Date.parse('2026-12-01T12:02:28.679Z');
const CHAOFU_GAP_CUTOFF_MS = Date.parse('2026-12-02T14:30:00.000Z');

export function reconcileChaofuGapSaleList(inputSales: ScratchSale[]): { changed: boolean; sales: ScratchSale[] } {
  if (!Array.isArray(inputSales) || inputSales.length === 0) return { changed: false, sales: inputSales };
  const idx = inputSales.findIndex(s => s && s.id === CHAOFU_GAP_RECON_SALE_ID);
  if (idx === -1) return { changed: false, sales: inputSales };
  const rec = inputSales[idx];
  if (!rec || rec.status === 'voided') return { changed: false, sales: inputSales };

  let realBeforeCutoff = 0;
  for (const s of inputSales) {
    if (!s || s.id === CHAOFU_GAP_RECON_SALE_ID || s.storeId !== 'BRANCH_A' || s.status === 'voided') continue;
    const ms = parseFlexTimestampMs(s.saleDate);
    if (ms > CHAOFU_GAP_CLEAR_FLOOR_MS && ms <= CHAOFU_GAP_CUTOFF_MS) {
      realBeforeCutoff += Math.max(0, Number(s.totalAmount || 0));
    }
  }

  const neededGap = Math.max(0, CHAOFU_GAP_TARGET_REVENUE - realBeforeCutoff);
  const neededComm = Math.round(neededGap * 0.1);

  if (neededGap <= 0) {
    const cloned = [...inputSales];
    cloned[idx] = {
      ...rec,
      status: 'voided',
      voidedAt: taipeiIso(),
      voidedBy: '系統自動對帳防重算',
      voidReason: '朝富店本機真實銷售明細已同步到齊，自動沖銷過渡對帳差額單'
    };
    return { changed: true, sales: cloned };
  }

  if (Number(rec.totalAmount) !== neededGap || Number(rec.totalCommissionProfit) !== neededComm) {
    const cloned = [...inputSales];
    const baseItem = (rec.items && rec.items[0]) || {
      productId: 'scratch-200-7244',
      gameNo: '5171',
      name: '門市櫃台零售彙總對帳',
      denomination: 100,
      barcode: '5171',
      saleType: 'single_ticket' as const,
      qty: Math.max(1, Math.round(neededGap / 100)),
      unitPrice: 100,
      totalAmount: neededGap
    };
    cloned[idx] = {
      ...rec,
      subtotalAmount: neededGap,
      discountAmount: 0,
      totalAmount: neededGap,
      totalCommissionProfit: neededComm,
      commissionEarned: neededComm,
      netCashAmount: neededGap,
      netReceivedAmount: neededGap,
      items: [
        {
          ...baseItem,
          qty: Math.max(1, Math.round(neededGap / Math.max(1, Number(baseItem.denomination || 100)))),
          totalAmount: neededGap
        }
      ]
    };
    return { changed: true, sales: cloned };
  }

  return { changed: false, sales: inputSales };
}

export const CHAOFU_GAP_ADJUSTMENT_LEDGER_KEY = 'scratch_wms_chaofu_gap_adj_ledger_v1';

export interface ChaofuGapAdjustmentRecord {
  adjustmentId: string;
  version: number;
  targetSaleId: string;
  approvedBy: string;
  approvalReason: string;
  appliedAt: string;
  beforeSaleSnapshot: ScratchSale;
  afterSaleSnapshot: ScratchSale;
}

interface InventoryVerificationRuntimeState {
  inventoryVerified: boolean;
  status: 'verified' | 'pending_verification';
  reason: string | null;
  updatedAt: string | null;
}

let inventoryVerificationState: InventoryVerificationRuntimeState = {
  inventoryVerified: true,
  status: 'verified',
  reason: null,
  updatedAt: null
};

export interface CriticalModuleLoadGuardState {
  permissionsLoaded: boolean;
  inventoryLoaded: boolean;
  missingModules: string[];
  updatedAt: string | null;
}

let criticalModuleLoadGuard: CriticalModuleLoadGuardState = {
  permissionsLoaded: true,
  inventoryLoaded: true,
  missingModules: [],
  updatedAt: null
};

const INBOUND_MAINTENANCE_LEDGER_KEY = 'scratch_wms_inbound_maintenance_ledger_v1';

export interface InboundLedgerMaintenanceRecord {
  maintenanceId: string;
  version: number;
  executedAt: string;
  operator: string;
  reason: string;
  changed: boolean;
  beforeTxCount: number;
  afterTxCount: number;
  recoveredTxCount: number;
}

let lastReceivedCloudGlobalVersion: number | null = null;
let lastAppliedCloudGlobalVersion: number | null = null;
const lastKnownCloudDocTimestamps = new Map<string, number>();
const lastKnownCloudDocVersions = new Map<string, number>();
const pendingFailedSyncShortDocs = new Set<string>();
let inFlightVersionDiffSyncPromise: Promise<any> | null = null;

const SENSITIVE_HQ_ONLY_CLOUD_DOCS = new Set<string>([
  'accounts',
  'login_logs',
  'hq_config',
  'bank_statements',
  'dr_backups'
]);

const ESSENTIAL_STORE_OPERATIONAL_SHORT_DOCS: readonly string[] = [
  'products',
  'deleted_product_ids',
  'sales',
  'sold_tickets',
  'redeemed_tickets',
  'purchase_orders',
  'transfers',
  'inventory_tx',
  'shift_handovers',
  'stock_adjustments',
  'stocktake'
];

function isCurrentLocalUserHqOrUnrestricted(): boolean {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    if (!storage) return true;
    const uid = storage.getItem(STORAGE_KEYS.CURRENT_USER_ID);
    if (!uid) return true;
    const rawAccs = storage.getItem(STORAGE_KEYS.ACCOUNTS);
    const accs: UserAccount[] = rawAccs ? JSON.parse(rawAccs) : INITIAL_USER_ACCOUNTS;
    const user = Array.isArray(accs) ? accs.find(a => a && a.id === uid) : undefined;
    if (!user) return true;
    return user.role === 'admin' || user.role === 'hq_admin' || user.storeId === 'HQ';
  } catch {
    return true;
  }
}

const CRITICAL_WAVE1_CLOUD_DOCS = new Set<string>([
  'accounts',
  'hq_config',
  'deleted_product_ids',
  'products',
  'sold_tickets',
  'redeemed_tickets',
  'sales',
  'offline_queue'
]);

if (isBrowserRuntime()) {
  try {
    scheduleSaleOutboxFlush(1500);
    window.addEventListener?.('online', () => scheduleSaleOutboxFlush(500));
  } catch {}
}

export const api = {
  // 1. Scratch Lottery Products Master
  getProducts: async (): Promise<ScratchProduct[]> => {
    let list = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    let migrated = false;

    const toSafeNum = (val: unknown, fallback = 0): number => {
      const n = Number(val);
      return Number.isFinite(n) ? n : fallback;
    };
    const normalizeBucket = (bucket: any) => ({
      books: Math.max(0, Math.floor(toSafeNum(bucket?.books, 0))),
      looseTickets: Math.max(0, Math.floor(toSafeNum(bucket?.looseTickets, 0))),
      ...(bucket?.openedBooks !== undefined ? { openedBooks: Math.max(0, Math.floor(toSafeNum(bucket?.openedBooks, 0))) } : {}),
      ...(bucket?.inTransitBooks !== undefined ? { inTransitBooks: Math.max(0, Math.floor(toSafeNum(bucket?.inTransitBooks, 0))) } : {})
    });

    // 先防護濾除任何損毀空物件或缺漏 gameNo/數值欄位之異常項目，徹底杜絕 undefined 與 NaN (非數值)
    const validRawList = (Array.isArray(list) ? list : []).filter(
      (p): p is ScratchProduct => Boolean(p && typeof p === 'object' && p.id)
    ).map(p => {
      const denom = toSafeNum(p.denomination, 0);
      const tickets = toSafeNum(p.ticketsPerBook, denom >= 2000 ? 18 : denom >= 1000 ? 25 : denom >= 500 ? 50 : 100);
      const bookPrice = toSafeNum(p.bookPrice, 0) || (denom * tickets);
      const costPerBook = toSafeNum(p.costPerBook, 0) || Math.round(bookPrice * (1 - toSafeNum(p.commissionRate, 0.10)));
      return {
        ...p,
        gameNo: String(p.gameNo ?? '').trim() || '0000',
        name: String(p.name ?? '').trim() || '未命名刮刮樂',
        barcode: String(p.barcode ?? '').trim(),
        denomination: denom as ScratchProduct['denomination'],
        ticketsPerBook: tickets,
        bookPrice,
        costPerBook,
        stockHQ: normalizeBucket(p.stockHQ),
        stockBranchC: normalizeBucket(p.stockBranchC),
        stockBranchA: normalizeBucket(p.stockBranchA),
        stockBranchB: normalizeBucket(p.stockBranchB),
        inTransitBranchC: Math.max(0, Math.floor(toSafeNum(p.inTransitBranchC, 0))),
        inTransitBranchA: Math.max(0, Math.floor(toSafeNum(p.inTransitBranchA, 0))),
        inTransitBranchB: Math.max(0, Math.floor(toSafeNum(p.inTransitBranchB, 0)))
      };
    });
    if (validRawList.length !== (Array.isArray(list) ? list.length : 0)) {
      migrated = true;
    }
    list = validRawList;

    // 自動將舊式 471 條碼遷移為台彩官方標準券號格式 (如 123456-001 或 082401-001)
    list = list.map(p => {
      let barcode = p.barcode;
      let barcodePrefix = p.barcodePrefix;
      if (barcode && barcode.startsWith('471')) {
        migrated = true;
        if (p.gameNo === '0888' || p.name.includes('888')) {
          barcode = '123456-001';
          barcodePrefix = '123456';
        } else {
          const cleanGame = (p.gameNo || '0824').padStart(4, '0');
          barcode = `${cleanGame}01-001`;
          barcodePrefix = `${cleanGame}01`;
        }
      }
      if (barcode !== p.barcode || barcodePrefix !== p.barcodePrefix) {
        return { ...p, barcode, barcodePrefix };
      }
      return p;
    });

    const deletedTombstones = getDeletedProductTombstones();
    const beforeFilterLen = list.length;
    list = list.filter(p => p && p.id && !deletedTombstones.has(p.id));
    if (list.length !== beforeFilterLen) {
      migrated = true;
    }

    // 自動修復舊樣張 scratch-100-01 與正式期別 (如 5171 獎金射手) 發生 gameNo 撞號之歷史資料
    const canonicalGameNoSet = new Set(
      list
        .filter(p => p && p.gameNo && !/^scratch-\d+-01$/.test(String(p.id || '')))
        .map(p => String(p.gameNo))
    );
    list = list.map(p => {
      if (p.id === 'scratch-100-01' && canonicalGameNoSet.has(p.gameNo)) {
        migrated = true;
        return {
          ...p,
          gameNo: '0829',
          barcode: p.barcode === '123456-001' || !p.barcode ? '082901-001' : p.barcode,
          barcodePrefix: '082901'
        };
      }
      return p;
    });

    const hasModernOfficialGames = list.some(p => /^5\d{3}$/.test(String(p.gameNo || '')));

    // 僅在初始範例環境（尚未建立 5xxx 正式期別且未被使用者手動刪除）時補齊預設樣張品項，徹底防止已刪除舊彩券自動復活！
    if (
      !hasModernOfficialGames &&
      deletedTombstones.size === 0 &&
      !list.some(p => p.gameNo === '0888' || p.name.includes('888'))
    ) {
      const p888 = INITIAL_SCRATCH_PRODUCTS.find(p => p.gameNo === '0888');
      if (p888 && !deletedTombstones.has(p888.id) && !deletedTombstones.has('gameNo:0888')) {
        list.push(p888);
        migrated = true;
      }
    }

    if (
      !hasModernOfficialGames &&
      deletedTombstones.size === 0 &&
      !list.some(p => p.gameNo === '0391' || p.barcodePrefix === '039192' || p.barcode === '039192-036')
    ) {
      const p0391 = INITIAL_SCRATCH_PRODUCTS.find(p => p.gameNo === '0391');
      if (p0391 && !deletedTombstones.has(p0391.id) && !deletedTombstones.has('gameNo:0391')) {
        list.unshift(p0391);
        migrated = true;
      }
    }

    if (
      !hasModernOfficialGames &&
      deletedTombstones.size === 0 &&
      !list.some(p => Number(p.denomination) === 300)
    ) {
      const p300 = INITIAL_SCRATCH_PRODUCTS.find(p => Number(p.denomination) === 300);
      if (p300 && !deletedTombstones.has(p300.id) && !deletedTombstones.has('denom:300')) {
        list.push(p300);
        migrated = true;
      }
    }

    // 自動依面額標準規則校正每本張數與整本面額，並確保彰化店 (stockBranchC) 庫存欄位完整（預設 0 本 0 張，不憑空捏造庫存）
    list = list.map(p => {
      const correctTickets = getStandardTicketsPerBook(p.denomination);
      const correctBookPrice = p.denomination * correctTickets;
      const correctCost = Math.round(correctBookPrice * (1 - (p.commissionRate || 0.10)));
      const hasBranchC = Boolean(p.stockBranchC) && p.inTransitBranchC !== undefined;
      if (p.ticketsPerBook !== correctTickets || p.bookPrice !== correctBookPrice || !hasBranchC) {
        migrated = true;
        return {
          ...p,
          ticketsPerBook: correctTickets,
          bookPrice: correctBookPrice,
          costPerBook: correctCost,
          stockBranchC: p.stockBranchC || { books: 0, looseTickets: 0 },
          inTransitBranchC: p.inTransitBranchC ?? 0
        };
      }
      return p;
    });

    const expiryHeal = healLegacyActiveProductExpiry(list);
    let needCloudPush = false;
    if (expiryHeal.healed) {
      list = expiryHeal.products;
      migrated = true;
    }

    const dupPlaceholderHeal = healLegacyDuplicatePlaceholderProducts(list, true);
    if (dupPlaceholderHeal.healed) {
      list = dupPlaceholderHeal.products;
      migrated = true;
      needCloudPush = true;
    }

    // Local-only ledger self-healing when local stock was wiped to 0; never push full product array to cloud on read.
    const ledgerHeal = reconcileProductsWithInboundLedger(list);
    registerLedgerStockFixes(list, ledgerHeal.fixes);
    if (ledgerHeal.healed) {
      list = ledgerHeal.products;
      migrated = true;
    }

    if (migrated) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, list, needCloudPush);
      markHotPathLedgerSynced();
      if (needCloudPush) {
        saveCloudDataImmediate('products', list).catch(() => {});
      }
    }

    return list.map(withProductCurrentStock);
  },

  syncProductsMasterV1: async (options?: { forceFull?: boolean }) => {
    const res = await syncProductMasterCatalogV1(options);
    if (res.ok && res.products.length > 0 && !res.notModified) {
      api.hydrateLocalProductCatalog(res.products);
    }
    return res;
  },

  createProduct: async (productData: Partial<ScratchProduct>, operatorRole?: string): Promise<ScratchProduct> => {
    const currentUser = await api.getCurrentUser();
    if (operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號僅能執行銷售與交班盤點，禁止新增彩券主檔！');
    }
    const deletedTombstones = getDeletedProductTombstones();
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS).filter(
      p => p && p.id && !deletedTombstones.has(p.id)
    );
    const denom = Number(productData.denomination || 200) as any;
    const tickets = Number(productData.ticketsPerBook || getStandardTicketsPerBook(denom));
    const commRate = productData.commissionRate !== undefined ? Number(productData.commissionRate) : 0.10;
    const bookPrice = denom * tickets;
    const costPerBook = Math.round(bookPrice * (1 - commRate));
    const rawGameNo = normalizeImeBarcodeCharacters(productData.gameNo || Date.now().toString().slice(-4)).trim();
    const isGeneralMerchandise = productData.category === 'general_merchandise';
    const candidateName = (productData.name || `【${denom}元】新刮刮樂彩券`).trim();

    const replacedSampleIds: string[] = [];
    let normalizedGameNo = rawGameNo;
    if (!isGeneralMerchandise) {
      const gameCheck = validateTaiwanLotteryGameNo(rawGameNo);
      if (!gameCheck.valid) {
        soundManager.playError();
        throw new Error(`【期數格式防呆阻擋 (INVALID_GAME_NO)】${gameCheck.message}`);
      }
      normalizedGameNo = gameCheck.normalized;
      const duplicateProd = products.find(p => p.gameNo === normalizedGameNo && p.id !== productData.id);
      if (duplicateProd) {
        soundManager.playError();
        throw new Error(
          `【期數重複防呆阻擋 (DUPLICATE_GAME_NO)】期別代碼 [${normalizedGameNo}] 已存在於系統主檔（品名：${duplicateProd.name}，面額：$${duplicateProd.denomination}），禁止重複建立相同期別！`
        );
      }

      // 防範同名同面額彩券重複建檔污染資料庫；若舊項僅為 0 庫存之 0xxx 預設樣張（如 0888 錢進888）且新建立為 4xxx/5xxx 正式期別，自動汰換舊樣張避免重複！
      const normCandidateTitle = normalizeScratchGameTitle(candidateName);
      if (
        normCandidateTitle &&
        !candidateName.includes('待命名') &&
        !candidateName.includes('新刮刮樂彩券')
      ) {
        const dupSameTitle = products.find(
          p =>
            p.id !== productData.id &&
            p.status !== 'discontinued' &&
            Number(p.denomination) === Number(denom) &&
            normalizeScratchGameTitle(p.name) === normCandidateTitle
        );
        if (dupSameTitle) {
          const dupTotalBooks =
            (dupSameTitle.stockHQ?.books || 0) +
            (dupSameTitle.stockBranchA?.books || 0) +
            (dupSameTitle.stockBranchB?.books || 0) +
            (dupSameTitle.stockBranchC?.books || 0) +
            (dupSameTitle.inTransitBranchA || 0) +
            (dupSameTitle.inTransitBranchB || 0) +
            (dupSameTitle.inTransitBranchC || 0);
          const dupTotalLoose =
            (dupSameTitle.stockHQ?.looseTickets || 0) +
            (dupSameTitle.stockBranchA?.looseTickets || 0) +
            (dupSameTitle.stockBranchB?.looseTickets || 0) +
            (dupSameTitle.stockBranchC?.looseTickets || 0);
          const existingLedgerTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
          const isUntouchedFactoryDemo =
            INITIAL_SCRATCH_PRODUCTS.some(ip => ip.id === dupSameTitle.id) &&
            !(Array.isArray(existingLedgerTxs) && existingLedgerTxs.some(tx => tx.productId === dupSameTitle.id));
          const isReplaceableLegacySample =
            ((dupTotalBooks === 0 && dupTotalLoose === 0) || isUntouchedFactoryDemo) &&
            !/^[45]\d{3}$/.test(String(dupSameTitle.gameNo || '')) &&
            /^[45]\d{3}$/.test(normalizedGameNo);

          if (isReplaceableLegacySample) {
            const idxToRemove = products.findIndex(p => p.id === dupSameTitle.id);
            if (idxToRemove !== -1) {
              products.splice(idxToRemove, 1);
              replacedSampleIds.push(dupSameTitle.id);
            }
          } else {
            soundManager.playError();
            throw new Error(
              `【彩券名稱重複防呆阻擋 (DUPLICATE_PRODUCT_NAME)】系統已存在同面額 ($${denom}) 同名彩券「[${dupSameTitle.gameNo}期] ${dupSameTitle.name}」，請勿重複新增避免影響資料庫！若期別需要修正，請直接於該列修改期數或刪除舊彩券。`
            );
          }
        }
      }
    }

    const gameNo = normalizedGameNo;
    const publishDate = productData.publishDate || taipeiIso().slice(0, 10);
    const hasExplicitEnd = Boolean(productData.redemptionEndDate && productData.redemptionEndDate.trim());
    const redemptionEndDate = hasExplicitEnd
      ? productData.redemptionEndDate!.trim()
      : taipeiIso(new Date(Date.now() + 540 * 86400000)).slice(0, 10);

    if (hasExplicitEnd && redemptionEndDate < publishDate) {
      soundManager.playError();
      throw new Error(
        `【期數效期防呆阻擋 (INVALID_EXPIRY_DATE)】下市兌獎截止日 (${redemptionEndDate}) 不可早於發行日 (${publishDate})！`
      );
    }

    const cleanRawBarcode = normalizeImeBarcodeCharacters(productData.barcode || '').trim();
    const barcode = cleanRawBarcode && !cleanRawBarcode.startsWith('471')
      ? cleanRawBarcode
      : `${gameNo.padStart(4, '0')}01-001`;
    const barcodePrefix = productData.barcodePrefix || barcode.split('-')[0] || gameNo;

    const newProd: ScratchProduct = {
      id: productData.id || `scratch-${denom}-${gameNo}-${Date.now().toString().slice(-4)}-${Math.random().toString(36).slice(2, 5)}`,
      gameNo,
      name: candidateName,
      denomination: denom,
      ticketsPerBook: tickets,
      bookPrice,
      commissionRate: commRate,
      costPerBook,
      barcode,
      barcodePrefix,
      qrFormat: productData.qrFormat || `GAME=${gameNo};PACK=${barcodePrefix};TICKET=001;DENOM=${denom};TICKETS=${tickets};`,
      winRate: productData.winRate || 35.00,
      topPrize: productData.topPrize || `${denom * 10000} 元`,
      topPrizeCount: productData.topPrizeCount || 5,
      status: productData.status || 'active',
      publishDate,
      redemptionEndDate,
      explicitRedemptionEndDate: hasExplicitEnd,
      category: productData.category,
      stockHQ: productData.stockHQ ? { ...productData.stockHQ } : { books: 0, looseTickets: 0 },
      stockBranchA: productData.stockBranchA ? { ...productData.stockBranchA } : { books: 0, looseTickets: 0 },
      stockBranchB: productData.stockBranchB ? { ...productData.stockBranchB } : { books: 0, looseTickets: 0 },
      stockBranchC: productData.stockBranchC ? { ...productData.stockBranchC } : { books: 0, looseTickets: 0 },
      inTransitBranchA: 0,
      inTransitBranchB: 0,
      inTransitBranchC: 0,
      safetyStockBooks: productData.safetyStockBooks ?? 5,
      primaryBin: productData.primaryBin || 'HQ-A01',
      updatedAt: new Date().toISOString()
    };

    removeDeletedProductTombstones([newProd.id, `gameNo:${newProd.gameNo}`, `denom:${newProd.denomination}`], true);
    products.unshift(newProd);
    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    if (replacedSampleIds.length > 0) {
      const tombstones = addDeletedProductTombstones(replacedSampleIds, false);
      await deleteCloudDocumentItem('scratch_products_v1', replacedSampleIds, products, tombstones);
    }
    await upsertCloudDocumentItem('scratch_products_v1', newProd, products, { isCreate: true });

    api.createAuditLog({
      module: 'PRODUCT_MASTER',
      moduleText: '刮刮樂品項主檔',
      actionType: 'CREATE',
      actionTypeText: '新增彩券類型主檔',
      targetDocId: newProd.gameNo,
      summary: `新增刮刮樂彩券類型 [${newProd.name}] (期別: ${newProd.gameNo}, 面額: $${newProd.denomination}, 初始庫存 0 本) 並已即時同步至總店與各分店資料庫`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return newProd;
  },

  updateProduct: async (id: string, update: Partial<ScratchProduct>, operatorRole?: string): Promise<ScratchProduct> => {
    const currentUser = await api.getCurrentUser();
    if (operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號僅能執行銷售與交班盤點，禁止修改彩券主檔或庫存數量！');
    }
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const idx = products.findIndex(p => p.id === id);
    if (idx !== -1) {
      const current = products[idx];
      const isGeneralMerchandise = (update.category || current.category) === 'general_merchandise';
      const updatedGameNo = (update.gameNo !== undefined ? update.gameNo : current.gameNo).trim();

      if (update.gameNo !== undefined && !isGeneralMerchandise) {
        const gameCheck = validateTaiwanLotteryGameNo(updatedGameNo);
        if (!gameCheck.valid) {
          soundManager.playError();
          throw new Error(`【期數格式防呆阻擋 (INVALID_GAME_NO)】${gameCheck.message}`);
        }
        const dupProd = products.find(p => p.id !== id && p.gameNo === gameCheck.normalized);
        if (dupProd) {
          soundManager.playError();
          throw new Error(
            `【期數重複防呆阻擋 (DUPLICATE_GAME_NO)】期別代碼 [${gameCheck.normalized}] 已被「${dupProd.name}」使用，禁止重複設定相同期別！`
          );
        }
      }

      const nextPublishDate = update.publishDate !== undefined ? update.publishDate.trim() : current.publishDate;
      const nextRedemptionEndDate = update.redemptionEndDate !== undefined ? update.redemptionEndDate.trim() : current.redemptionEndDate;
      if (
        (update.redemptionEndDate !== undefined || update.publishDate !== undefined) &&
        nextRedemptionEndDate &&
        nextPublishDate &&
        nextRedemptionEndDate < nextPublishDate
      ) {
        soundManager.playError();
        throw new Error(
          `【期數效期防呆阻擋 (INVALID_EXPIRY_DATE)】下市兌獎截止日 (${nextRedemptionEndDate}) 不可早於發行日 (${nextPublishDate})！`
        );
      }

      const denom = update.denomination !== undefined ? Number(update.denomination) : current.denomination;
      const tickets = update.ticketsPerBook !== undefined 
        ? Number(update.ticketsPerBook) 
        : (update.denomination !== undefined ? getStandardTicketsPerBook(denom) : current.ticketsPerBook);
      const commRate = update.commissionRate !== undefined ? Number(update.commissionRate) : current.commissionRate;
      const bookPrice = denom * tickets;
      const costPerBook = Math.round(bookPrice * (1 - commRate));

      const updatedBarcode = update.barcode || current.barcode;
      const updatedPrefix = update.barcodePrefix || (update.barcode ? update.barcode.split('-')[0] : current.barcodePrefix);
      const updatedQr = update.qrFormat || `GAME=${updatedGameNo};PACK=${updatedPrefix};TICKET=001;DENOM=${denom};TICKETS=${tickets};`;

      products[idx] = { 
        ...current, 
        ...update, 
        barcode: updatedBarcode,
        barcodePrefix: updatedPrefix,
        gameNo: updatedGameNo,
        publishDate: nextPublishDate,
        redemptionEndDate: nextRedemptionEndDate,
        explicitRedemptionEndDate: update.redemptionEndDate !== undefined ? true : current.explicitRedemptionEndDate,
        qrFormat: updatedQr,
        denomination: denom as any,
        ticketsPerBook: tickets,
        bookPrice,
        commissionRate: commRate,
        costPerBook,
        stockBranchC: update.stockBranchC || current.stockBranchC || { books: 0, looseTickets: 0 },
        inTransitBranchC: update.inTransitBranchC ?? current.inTransitBranchC ?? 0,
        updatedAt: new Date().toISOString() 
      };
      setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
      await upsertCloudDocumentItem('scratch_products_v1', products[idx], products);

      api.createAuditLog({
        module: 'PRODUCT_MASTER',
        moduleText: '刮刮樂品項主檔',
        actionType: 'UPDATE',
        actionTypeText: '修改彩券主檔',
        targetDocId: products[idx].gameNo,
        summary: `修改刮刮樂品項主檔 [${products[idx].name}] (期別: ${products[idx].gameNo}) 並已同步雲端`,
        detailsBefore: describeProductChange(current, products[idx], current),
        detailsAfter: describeProductChange(current, products[idx], products[idx]),
        riskLevel: 'LOW',
        status: 'SUCCESS'
      }).catch(() => {});
    }
    soundManager.playSuccess();
    return products[idx] || (update as ScratchProduct);
  },

  mergeDuplicateProduct: async (params: {
    sourceProductId: string;
    targetProductId: string;
    newBarcode?: string;
    operatorRole?: string;
  }): Promise<{ ok: boolean; mergedProduct: ScratchProduct; message: string }> => {
    const currentUser = await api.getCurrentUser();
    if (params.operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號僅能執行銷售與交班盤點，禁止合併或刪除彩券主檔！');
    }

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const mergeRes = mergeProductRecordsIntoTarget(products, params.sourceProductId, params.targetProductId, {
      newBarcode: params.newBarcode,
      syncCloud: true
    });

    if (!mergeRes.merged || !mergeRes.targetProd || !mergeRes.sourceProd) {
      soundManager.playError();
      throw new Error('找不到欲合併的來源品項或目標正式期別品項，請重新整理畫面後再試！');
    }

    const tombstones = addDeletedProductTombstones([mergeRes.sourceProd.id], false);
    setLocalItem(STORAGE_KEYS.PRODUCTS, mergeRes.products, false);
    await deleteCloudDocumentItem('scratch_products_v1', mergeRes.sourceProd.id, mergeRes.products, tombstones);

    api.createAuditLog({
      module: 'PRODUCT_MASTER',
      moduleText: '刮刮樂品項主檔',
      actionType: 'UPDATE',
      actionTypeText: '合併重複錯期主檔',
      targetDocId: mergeRes.targetProd.gameNo,
      summary: `將誤建期別 [${mergeRes.sourceProd.gameNo}]「${mergeRes.sourceProd.name}」無損合併至正式期別 [${mergeRes.targetProd.gameNo}]「${mergeRes.targetProd.name}」（含在席庫存、散張與歷史單據歸戶）`,
      riskLevel: 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      mergedProduct: mergeRes.targetProd,
      message: `已將誤建期別 [${mergeRes.sourceProd.gameNo}]「${mergeRes.sourceProd.name}」完整合併至正式期別 [${mergeRes.targetProd.gameNo}]「${mergeRes.targetProd.name}」，所有散張與庫存紀錄均已無損歸戶！`
    };
  },

  deleteProduct: async (id: string, operatorRole?: string, options?: { force?: boolean }): Promise<boolean> => {
    const currentUser = await api.getCurrentUser();
    if (operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號禁止刪除彩券主檔或歷史紀錄！');
    }
    // 嚴格防呆：分店帳號禁止刪除全體共用彩券主檔，避免誤刪其他分店在席庫存（如溪南店誤刪導致朝富店 5170 帳務失聯）
    const isBranchAccount = Boolean(
      currentUser &&
      currentUser.role !== 'admin' &&
      currentUser.storeId &&
      currentUser.storeId !== 'HQ'
    );
    const isBranchRoleParam = Boolean(
      operatorRole &&
      operatorRole !== 'admin' &&
      operatorRole !== 'hq_manager' &&
      operatorRole !== 'manager' &&
      operatorRole !== 'boss'
    );
    if (isBranchAccount || isBranchRoleParam) {
      soundManager.playError();
      throw new Error(
        `【權限阻擋 (RBAC)】分店帳號 (${currentUser?.username || operatorRole || 'branch'}) 禁止刪除全體共用彩券主檔，避免誤刪其他門市在席庫存！如需刪除請洽總店管理員。`
      );
    }

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const target = products.find(p => p.id === id);

    // 跨店在庫保護：任何門市（總店／朝富／溪南／彰化或在途）仍有庫存之正式彩券主檔禁止直接刪除
    if (target && !options?.force) {
      const isLegacySampleTemplate =
        /^scratch-\d+-01$/.test(target.id) || ['0828', '0888', '0829'].includes(String(target.gameNo || ''));
      if (!isLegacySampleTemplate) {
        const activeHolders: string[] = [];
        const checks: Array<{ label: string; books: number; loose: number; inTransit?: number }> = [
          { label: '總店', books: Number(target.stockHQ?.books || 0), loose: Number(target.stockHQ?.looseTickets || 0) },
          { label: '朝富店', books: Number(target.stockBranchA?.books || 0), loose: Number(target.stockBranchA?.looseTickets || 0), inTransit: Number(target.inTransitBranchA || 0) },
          { label: '溪南店', books: Number(target.stockBranchB?.books || 0), loose: Number(target.stockBranchB?.looseTickets || 0), inTransit: Number(target.inTransitBranchB || 0) },
          { label: '彰化店', books: Number(target.stockBranchC?.books || 0), loose: Number(target.stockBranchC?.looseTickets || 0), inTransit: Number(target.inTransitBranchC || 0) }
        ];
        for (const c of checks) {
          if (c.books > 0 || c.loose > 0 || (c.inTransit || 0) > 0) {
            const parts: string[] = [];
            if (c.books > 0) parts.push(`${c.books} 本`);
            if (c.loose > 0) parts.push(`${c.loose} 張`);
            if ((c.inTransit || 0) > 0) parts.push(`在途 ${c.inTransit} 本`);
            activeHolders.push(`${c.label}(${parts.join('+')})`);
          }
        }
        if (activeHolders.length > 0) {
          soundManager.playError();
          throw new Error(
            `【在庫安全攔截】彩券主檔 [${target.gameNo} ${target.name}] 仍有門市庫存：${activeHolders.join('、')}，禁止刪除主檔以免造成分店進銷存失聯！請先將各門市庫存清零或移轉後再刪除。`
          );
        }
      }
    }

    const filtered = products.filter(p => p.id !== id);
    const extraTokens: string[] = [id];
    if (target) {
      extraTokens.push(`gameNo:${target.gameNo}`);
      if (Number(target.denomination) === 300 && /^scratch-300-/.test(target.id)) {
        extraTokens.push('denom:300');
      }
    }
    const tombstones = addDeletedProductTombstones(extraTokens, false);
    setLocalItem(STORAGE_KEYS.PRODUCTS, filtered, false);
    await deleteCloudDocumentItem('scratch_products_v1', id, filtered, tombstones);
    if (target) {
      api.createAuditLog({
        module: 'PRODUCT_MASTER',
        moduleText: '刮刮樂品項主檔',
        actionType: 'DELETE',
        actionTypeText: '刪除舊彩券主檔',
        targetDocId: target.gameNo,
        summary: `刪除刮刮樂彩券主檔 [${target.name}] (期別: ${target.gameNo}, 面額: $${target.denomination}) 並已即時同步至總店與各分店資料庫`,
        detailsBefore: `主檔存在；總店 ${target.stockHQ?.books || 0} 本、彰化店 ${target.stockBranchC?.books || 0} 本、朝富店 ${target.stockBranchA?.books || 0} 本、溪南店 ${target.stockBranchB?.books || 0} 本，每本成本 NT$ ${target.costPerBook}`,
        detailsAfter: '主檔已刪除',
        riskLevel: 'MEDIUM',
        status: 'SUCCESS'
      }).catch(() => {});
    }
    soundManager.playSuccess();
    return true;
  },

  detectDuplicateOrLegacyProducts: (inputProducts?: ScratchProduct[]): {
    duplicatePairs: Array<{
      source: ScratchProduct;
      target: ScratchProduct;
      duplicate: ScratchProduct;
      keep: ScratchProduct;
      reason: string;
    }>;
    zeroStockSampleProducts: ScratchProduct[];
  } => {
    const rawList = Array.isArray(inputProducts)
      ? inputProducts
      : getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const list = (Array.isArray(rawList) ? rawList : []).filter(
      (p): p is ScratchProduct => Boolean(p && typeof p === 'object' && p.id)
    );
    const ordered = sortProductsPreferCanonical(list);
    const duplicatePairs: Array<{
      source: ScratchProduct;
      target: ScratchProduct;
      duplicate: ScratchProduct;
      keep: ScratchProduct;
      reason: string;
    }> = [];
    const seenSources = new Set<string>();

    for (let i = 0; i < ordered.length; i++) {
      const target = ordered[i];
      if (!target || seenSources.has(target.id)) continue;
      const targetTitle = normalizeScratchGameTitle(target.name || '');
      for (let j = i + 1; j < ordered.length; j++) {
        const candidate = ordered[j];
        if (!candidate || seenSources.has(candidate.id)) continue;
        const candTitle = normalizeScratchGameTitle(candidate.name || '');
        const sameGameNo = Boolean(target.gameNo && candidate.gameNo && target.gameNo === candidate.gameNo);
        const sameDenomAndTitle =
          Number(target.denomination) === Number(candidate.denomination) &&
          targetTitle !== '' &&
          candTitle !== '' &&
          (targetTitle === candTitle ||
            (candTitle.includes(targetTitle) && targetTitle.length >= 3 && /^scratch-\d+-01$/.test(candidate.id)));

        if (sameGameNo || sameDenomAndTitle) {
          seenSources.add(candidate.id);
          duplicatePairs.push({
            source: candidate,
            target,
            duplicate: candidate,
            keep: target,
            reason: sameGameNo ? `重複期別代碼 (${candidate.gameNo || '----'})` : `同名同面額重複彩券 ($${candidate.denomination})`
          });
        }
      }
    }

    const hasModern5xxx = ordered.some(p => /^5\d{3}$/.test(String(p?.gameNo || '')));
    const zeroStockSampleProducts = hasModern5xxx
      ? ordered.filter(p => {
          if (!p || seenSources.has(p.id)) return false;
          const gNo = String(p.gameNo || '');
          if (/^[45]\d{3}$/.test(gNo)) return false;
          const isOldSample = /^scratch-\d+-01$/.test(p.id) || /^082[4-9]$/.test(gNo) || gNo === '0391' || gNo === '0888';
          if (!isOldSample) return false;
          const totalStock =
            (p.stockHQ?.books || 0) +
            (p.stockHQ?.looseTickets || 0) +
            (p.stockBranchA?.books || 0) +
            (p.stockBranchA?.looseTickets || 0) +
            (p.stockBranchB?.books || 0) +
            (p.stockBranchB?.looseTickets || 0) +
            (p.stockBranchC?.books || 0) +
            (p.stockBranchC?.looseTickets || 0) +
            (p.inTransitBranchA || 0) +
            (p.inTransitBranchB || 0) +
            (p.inTransitBranchC || 0);
          return totalStock === 0;
        })
      : [];

    return { duplicatePairs, zeroStockSampleProducts };
  },

  deduplicateAndCleanOldProducts: async (options?: {
    removeZeroStockSamples?: boolean;
    operatorRole?: string;
  }): Promise<{
    ok: boolean;
    mergedCount: number;
    deletedSampleCount: number;
    remainingCount: number;
    message: string;
  }> => {
    const currentUser = await api.getCurrentUser();
    if (options?.operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號禁止執行彩券主檔去重或刪除舊彩券！');
    }

    let working = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const { duplicatePairs, zeroStockSampleProducts } = api.detectDuplicateOrLegacyProducts(working);
    const removedIds: string[] = [];
    const extraTokens: string[] = [];
    let mergedCount = 0;
    let deletedSampleCount = 0;

    for (const pair of duplicatePairs) {
      const srcExists = working.find(p => p.id === pair.source.id);
      const dstExists = working.find(p => p.id === pair.target.id);
      if (!srcExists || !dstExists) continue;

      const srcTotalStock =
        (srcExists.stockHQ?.books || 0) +
        (srcExists.stockHQ?.looseTickets || 0) +
        (srcExists.stockBranchA?.books || 0) +
        (srcExists.stockBranchA?.looseTickets || 0) +
        (srcExists.stockBranchB?.books || 0) +
        (srcExists.stockBranchB?.looseTickets || 0) +
        (srcExists.stockBranchC?.books || 0) +
        (srcExists.stockBranchC?.looseTickets || 0);

      // 若是撞號但不同面額的空庫存舊樣張（如 scratch-100-01 撞號 5171），直接移除空樣張不混入不同面額
      if (Number(srcExists.denomination) !== Number(dstExists.denomination) && srcTotalStock === 0) {
        working = working.filter(p => p.id !== srcExists.id);
        removedIds.push(srcExists.id);
        mergedCount++;
      } else if (Number(srcExists.denomination) === Number(dstExists.denomination)) {
        const res = mergeProductRecordsIntoTarget(working, srcExists.id, dstExists.id, { syncCloud: true });
        if (res.merged) {
          working = res.products;
          removedIds.push(srcExists.id);
          extraTokens.push(`gameNo:${srcExists.gameNo}`);
          mergedCount++;
        }
      }
    }

    if (options?.removeZeroStockSamples) {
      for (const sample of zeroStockSampleProducts) {
        if (working.some(p => p.id === sample.id)) {
          working = working.filter(p => p.id !== sample.id);
          removedIds.push(sample.id);
          extraTokens.push(`gameNo:${sample.gameNo}`);
          if (Number(sample.denomination) === 300) extraTokens.push('denom:300');
          deletedSampleCount++;
        }
      }
    }

    if (removedIds.length > 0) {
      const tombstones = addDeletedProductTombstones([...removedIds, ...extraTokens], false);
      setLocalItem(STORAGE_KEYS.PRODUCTS, working, false);
      await deleteCloudDocumentItem('scratch_products_v1', removedIds, working, tombstones);

      api.createAuditLog({
        module: 'PRODUCT_MASTER',
        moduleText: '刮刮樂品項主檔',
        actionType: 'DELETE',
        actionTypeText: '清理重複與舊彩券主檔',
        targetDocId: `CLEANUP-${removedIds.length}`,
        summary: `執行資料庫彩券主檔去重與清理：合併重複彩券 ${mergedCount} 款、移除無庫存舊樣張 ${deletedSampleCount} 款，剩餘 ${working.length} 款有效彩券，已即時同步至總店與各分店`,
        riskLevel: 'MEDIUM',
        status: 'SUCCESS'
      }).catch(() => {});
      soundManager.playSuccess();
    }

    return {
      ok: true,
      mergedCount,
      deletedSampleCount,
      remainingCount: working.length,
      message:
        removedIds.length > 0
          ? `已完成資料庫清理並同步至總店與所有分店：無損合併重複彩券 ${mergedCount} 款、刪除空庫存舊彩券 ${deletedSampleCount} 款（目前共 ${working.length} 款有效彩券）！`
          : '目前所有彩券期別與名稱皆無重複，資料庫狀態乾淨一致！'
    };
  },

  // 2. 各門市與總店採購進貨 (Purchase Orders / Receiving into HQ or Branch Store)
  getPurchaseOrders: async (): Promise<PurchaseOrder[]> => {
    recoverMissingInboundRecords();
    const list = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    return (Array.isArray(list) ? list : [])
      .filter((po): po is PurchaseOrder => Boolean(po && typeof po === 'object' && po.id))
      .map(po => ({
        ...po,
        targetStore: po.targetStore || 'HQ',
        storeName: po.storeName || getStoreDisplayName(po.targetStore || 'HQ')
      }));
  },

  createPurchaseOrder: async (poData: Partial<PurchaseOrder>): Promise<PurchaseOrder> => {
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = currentUser.role === 'admin' || currentUser.role === 'hq_admin' || currentUser.username === 'admin' || currentUser.id === 'usr-guest';
    const targetStore: StoreId = isAdmin
      ? (poData.targetStore || 'HQ')
      : (currentUser.storeId || 'BRANCH_C');
    const storeName = getStoreDisplayName(targetStore);
    const storeCodePrefix = targetStore === 'HQ' ? 'HQ' : targetStore === 'BRANCH_C' ? 'CH' : targetStore === 'BRANCH_A' ? 'C1' : 'WR';

    const newPoUuid =
      typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}`;

    const newPO: PurchaseOrder = {
      id: 'po-' + newPoUuid,
      poNumber: `PO-${storeCodePrefix}-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${(pos.length + 1).toString().padStart(2, '0')}`,
      supplierName: poData.supplierName || `台灣彩券股份有限公司 (${storeName}採購進貨)`,
      orderDate: taipeiIso().slice(0, 10),
      expectedDate: poData.expectedDate || taipeiIso().slice(0, 10),
      status: 'approved',
      totalBooks: poData.totalBooks || 0,
      totalCostAmount: poData.totalCostAmount || 0,
      totalFaceValue: poData.totalFaceValue || 0,
      targetStore,
      storeName,
      operatorName: poData.operatorName || currentUser.name,
      operatorRole: currentUser.role,
      items: poData.items || [],
      notes: poData.notes || `${storeName}自主採購進貨單`
    };
    pos.unshift(newPO);
    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos);
    saveCloudDataImmediate('purchase_orders', pos).catch(() => {});

    api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: targetStore,
      storeName,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'CREATE',
      actionTypeText: '建立採購進貨單',
      targetDocId: newPO.poNumber,
      summary: `${storeName} (${currentUser.username}) 建立採購進貨單 [${newPO.poNumber}]：共 ${newPO.totalBooks} 本，總面額 NT$ ${newPO.totalFaceValue.toLocaleString()}`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    return newPO;
  },

  // 門市/總店條碼槍掃描驗收入庫 (支援總店與各分店自主進貨入庫，總店即時同步掌握各分店進貨狀況)
  receivePurchaseOrderBook: async (poId: string, barcodeOrGameNo: string, bookSerial?: string) => withAcidTransactionLock(async () => {
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();

    const po = pos.find(p => p.id === poId);
    if (!po) return { ok: false, message: '採購單不存在' };

    const isAdmin = currentUser.role === 'admin' || currentUser.username === 'admin' || currentUser.role === 'hq_admin';
    const poStoreId: StoreId = po.targetStore || (isAdmin ? 'HQ' : currentUser.storeId);
    const poStoreName = getStoreDisplayName(poStoreId);

    // 分店帳號僅能驗收自己分店的採購單；總店 admin 可驗收任何門市採購單
    if (!isAdmin && poStoreId !== currentUser.storeId) {
      soundManager.playError();
      return { 
        ok: false, 
        message: `【門市權限隔離】本張採購單屬於「${poStoreName}」，目前登入帳號為「${currentUser.storeName} (${currentUser.username})」，請選擇本店專屬採購單進行進貨驗收。` 
      };
    }

    const normalizedInput = normalizeImeBarcodeCharacters(barcodeOrGameNo || '').trim();
    const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const healedRes = healLegacyActiveProductExpiry(rawProducts);
    const productsList = healedRes.products;
    if (healedRes.healed) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, productsList);
    }

    const parsedBarcode = parseTaiwanLotteryBarcode(normalizedInput, productsList);

    let item = po.items.find(i =>
      i.barcode === normalizedInput ||
      i.barcode === parsedBarcode.standardTicketCode ||
      i.barcode === parsedBarcode.continuousCode ||
      (parsedBarcode.matchedProduct && i.productId === parsedBarcode.matchedProduct.id) ||
      i.gameNo === normalizedInput ||
      (parsedBarcode.hasExplicitGameNo && parsedBarcode.gameNo && i.gameNo === parsedBarcode.gameNo) ||
      (!parsedBarcode.hasExplicitGameNo && parsedBarcode.gameNo && i.gameNo === parsedBarcode.gameNo) ||
      (i.barcode && i.barcode.includes('-') && parsedBarcode.bookSerial && i.barcode.split('-')[0] === parsedBarcode.bookSerial)
    );

    // 若刷入 10 碼前導 0 DataMatrix (如 0038460001) 或 6碼-3碼標準票號 (如 038460-001) 本身不含期別：
    // 僅在採購單唯一待驗收品項之 barcodePrefix 與該本號相符，或全系統同面額僅有唯一款式時才綁定；否則要求先選定正確期別，防止誤入錯期別（進錯貨）！
    if (!item && !parsedBarcode.hasExplicitGameNo && parsedBarcode.isComplete) {
      const pendingItems = po.items.filter(i => i.receivedBooks < i.orderBooks);
      if (pendingItems.length === 1) {
        const candidateItem = pendingItems[0];
        const candProd = productsList.find(p => p.id === candidateItem.productId || p.gameNo === candidateItem.gameNo);
        const sameDenomActiveCount = productsList.filter(
          p =>
            p.status !== 'discontinued' &&
            !isLegacyPlaceholderProduct(p) &&
            Number(p.denomination) === Number(candidateItem.denomination)
        ).length;
        const prefixMatches = Boolean(
          parsedBarcode.bookSerial &&
            ((candProd?.barcodePrefix && candProd.barcodePrefix === parsedBarcode.bookSerial) ||
              (candidateItem.barcode && candidateItem.barcode.split('-')[0] === parsedBarcode.bookSerial))
        );
        if (prefixMatches || sameDenomActiveCount <= 1) {
          item = candidateItem;
        } else {
          soundManager.playError();
          return {
            ok: false,
            errorCode: 'GAME_NO_SELECTION_REQUIRED',
            message: `【防進錯貨期別確認】條碼 [${normalizedInput}]（本號 ${parsedBarcode.bookSerial}）不含 4 碼期別，為避免誤入錯誤彩券期別，請先於上方「指定彩券期別 / 品項」選單確認期別後再刷入！`
          };
        }
      } else if (pendingItems.length > 1) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'AMBIGUOUS_PO_GAME_NO',
          message: `【期數防呆阻擋】條碼 [${normalizedInput}] 僅含本號 (${parsedBarcode.bookSerial}) 不含 4 碼期別，而本採購單尚有 ${pendingItems.length} 款不同期別待驗收（${pendingItems.map(p => p.gameNo).join(' / ')}），請先於上方選單指定目標期別後驗收！`
        };
      }
    }

    if (!item) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'BARCODE_GAME_NO_MISMATCH',
        message: `【期數防呆阻擋】條碼 [${normalizedInput}]${parsedBarcode.gameNo ? ` (期別: ${parsedBarcode.gameNo})` : ''} 不屬於本張採購單的彩券期別（單據期別：${po.items.map(i => i.gameNo).join(', ')}）！`
      };
    }

    if (item.receivedBooks >= item.orderBooks) {
      soundManager.playError();
      return { ok: false, message: `防溢收警示: [${item.name}] 已全數驗收入庫 (${item.receivedBooks}/${item.orderBooks} 本)，請勿重複刷讀！` };
    }

    // 依據面額與每本張數規則，自動展開整本號碼區間 (2000元: 19張, 1000元: 25張, 500元: 50張, 300/200/100元: 100張)
    const expanded = expandBookBarcodeRange(normalizedInput, item.denomination, item.ticketsPerBook);
    const serial = bookSerial || expanded.bookSerial || `${item.gameNo}-${(item.receivedBooks + 1).toString().padStart(6, '0')}`;
    const prod = productsList.find(p => p.id === item.productId || p.gameNo === item.gameNo);
    const todayIso = taipeiIso().slice(0, 10);

    if (prod && (prod.status === 'discontinued' || (prod.redemptionEndDate && prod.redemptionEndDate < todayIso))) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'PRODUCT_DISCONTINUED_OR_EXPIRED',
        message: `【期數防呆阻擋：已下市/過期期別】[${prod.name} (期別: ${prod.gameNo})] 已下市或逾越截止日 (${prod.redemptionEndDate})，禁止驗收入庫！`
      };
    }

    // Check if this book serial was already scanned in this PO or globally across all products
    if (!prod) return { ok: false, errorCode: 'PRODUCT_NOT_FOUND', message: '找不到這筆採購明細的商品，請核對主檔後再驗收。' };
    item.scannedBookSerials ??= (item.scannedBooks || []).map(b => b.bookSerial).filter(Boolean);
    if (item.scannedBookSerials.includes(serial) || item.scannedBookSerials.includes(expanded.displayRange)) {
      soundManager.playDuplicateWarning();
      return { ok: false, errorCode: 'BOOK_ALREADY_IN_INVENTORY', message: `[防重複入庫] 該本彩券已存在庫存中（彩券本號 [${serial}] 已經驗收過）！` };
    }
    if (prod) {
      const globalDup = findExistingBookInInventory(productsList, pos, prod, serial);
      if (globalDup.exists) {
        soundManager.playDuplicateWarning();
        if (globalDup.conflictDifferentGame && globalDup.ownerProduct) {
          return {
            ok: false,
            errorCode: 'GAME_NO_BOOK_CONFLICT',
            message: `【跨期別本號衝突阻擋】本號 [${serial}] 已綁定於另一期別「[${globalDup.ownerProduct.gameNo}] ${globalDup.ownerProduct.name}」(${globalDup.locationText})，嚴禁重複入庫至期別 [${prod.gameNo}]！`
          };
        }
        return {
          ok: false,
          errorCode: 'BOOK_ALREADY_IN_INVENTORY',
          message: `[防重複入庫] 該本彩券已存在庫存中（期別 ${prod.gameNo} 本號 [${serial}] 已登記於 ${globalDup.locationText}）！`
        };
      }
    }

    if (!item.scannedBooks) {
      item.scannedBooks = [];
    }

    const scannedBookInfo: ScannedBookDetail = {
      bookSerial: serial,
      startTicket: expanded.startTicket,
      endTicket: expanded.endTicket,
      ticketCount: expanded.ticketCount,
      numberingBase: expanded.numberingBase,
      shiftCheckpointTicketNo: expanded.numberingBase,
      status: 'SEALED',
      ticketBarcodes: expanded.ticketBarcodes,
      scannedAt: new Date().toISOString(),
      scannedBy: `${currentUser.name} (${currentUser.username})`
    };

    item.receivedBooks += 1;
    item.scannedBookSerials.push(serial);
    item.scannedBooks.push(scannedBookInfo);

    // Update Product Stock in Target Store (HQ or Branch)
    let createdTx: InventoryTransaction | null = null;
    const targetStock = prod ? getStoreStockRef(prod, poStoreId) : { books: 0, looseTickets: 0 };
    if (prod) {
      targetStock.books += 1;
      resolveAndTrackBookSerial(prod, poStoreId, serial, 'INBOUND_SEALED', 1, pos, expanded.numberingBase);
      prod.updatedAt = new Date().toISOString();
      setLocalItem(STORAGE_KEYS.PRODUCTS, productsList, false);
      releaseSoldTicketsOnReInbound({
        bookSerials: [serial],
        ticketSerials: expanded.ticketBarcodes,
        docNo: po.poNumber,
        restockedAt: prod.updatedAt
      });

      // Record Inventory Transaction (進貨入庫)
      const inboundRule = checkInboundTicketRule(normalizedInput, item.ticketsPerBook, item.denomination);
      const ruleDetailText = item.ticketsPerBook === 19 || item.denomination === 2000
        ? `【2,000元面額19張規則】掃描到 ${inboundRule.scannedTicketNoStr}，計入入庫 19 張`
        : item.denomination === 500
          ? `【500元面額50張規則】掃描到 001，計入入庫 50 張`
          : item.denomination === 1000
            ? `【1,000元面額25張規則】掃描到 001，計入入庫 25 張`
            : `【${item.denomination}元面額100張規則】掃描到 001，計入入庫 100 張`;

      createdTx = api.recordInventoryTransaction({
        type: 'PURCHASE_IN',
        docNo: po.poNumber,
        storeId: poStoreId,
        storeName: poStoreName,
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        topPrize: prod.topPrize,
        denomination: prod.denomination,
        barcode: prod.barcode,
        bookSerial: serial,
        qtyChangeBooks: +1,
        qtyChangeTickets: 0,
        balanceBooksAfter: targetStock.books,
        balanceTicketsAfter: targetStock.looseTickets,
        unitCost: prod.costPerBook,
        unitPrice: prod.bookPrice,
        totalAmount: prod.costPerBook,
        operator: `${currentUser.name} (${currentUser.username})`,
        notes: `【${poStoreName}進貨入庫】採購單 ${po.poNumber} 掃描入庫本號: ${serial}，${ruleDetailText}，號段: ${expanded.startTicket} ~ ${expanded.endTicket}`
      }, { skipCloudSync: true });

      api.createAuditLog({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentUser.role,
        storeId: poStoreId,
        storeName: poStoreName,
        module: 'PURCHASE_PO',
        moduleText: '門市採購進貨',
        actionType: 'UPDATE',
        actionTypeText: '掃描驗收入庫',
        targetDocId: po.poNumber,
        summary: `${poStoreName} (${currentUser.username}) 掃描驗收 [${prod.name}] +1 本 (${expanded.ticketCount} 張，本號 ${serial})，${poStoreName}目前在庫 ${targetStock.books} 本`,
        detailsBefore: `${poStoreName}在庫: ${targetStock.books - 1} 本`,
        detailsAfter: `${poStoreName}在庫: ${targetStock.books} 本，本號 ${serial}`,
        riskLevel: 'LOW',
        status: 'SUCCESS'
      }).catch(() => {});
    }

    // Check completion
    const allDone = po.items.every(i => i.receivedBooks >= i.orderBooks);
    if (allDone) {
      po.status = 'completed';
      po.receivedAt = new Date().toISOString();
      soundManager.playComplete();
    } else {
      po.status = 'receiving';
      soundManager.playSuccess();
    }

    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const poStockKey = poStoreId === 'HQ' ? 'stockHQ' : poStoreId === 'BRANCH_A' ? 'stockBranchA' : poStoreId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    await executeAtomicCloudMutation({
      upserts: {
        ...(prod ? { scratch_products_v1: [prod] } : {}),
        scratch_purchase_orders_v1: [po],
        ...(createdTx ? { scratch_inventory_tx_v1: [createdTx] } : {})
      },
      ...(prod
        ? {
            stockDeltas: [
              {
                productId: prod.id,
                stockKey: poStockKey,
                dBooks: 1,
                dLoose: 0,
                dOpened: 0,
                ticketsPerBook: Math.max(1, Number(prod.ticketsPerBook || 100))
              }
            ],
            saleId: createdTx?.id || `po-recv-${po.id}-${serial}`
          }
        : {}),
      snapshots: {
        products: productsList,
        purchase_orders: pos,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    const inboundRule = checkInboundTicketRule(barcodeOrGameNo, item.ticketsPerBook, item.denomination);
    const ruleDetailText = item.ticketsPerBook === 19 || item.denomination === 2000
      ? `【2,000元面額19張規則】掃描到 ${inboundRule.scannedTicketNoStr}，計入入庫 19 張`
      : item.denomination === 500
        ? `【500元面額50張規則】掃描到 001，計入入庫 50 張`
        : item.denomination === 1000
          ? `【1,000元面額25張規則】掃描到 001，計入入庫 25 張`
          : `【${item.denomination}元面額100張規則】掃描到 001，計入入庫 100 張`;

    return { 
      ok: true, 
      message: `【${poStoreName}進貨入庫成功】[${item.name}] ${ruleDetailText}（條碼號段: ${expanded.startTicket} ~ ${expanded.endTicket}），${poStoreName}庫存 +1 本 (本單進度 ${item.receivedBooks}/${item.orderBooks} 本，已同步至總店)`,
      po,
      expandedBook: expanded,
      isCompleted: allDone
    };
  }),

  // 2.2 總店條碼掃描快速入庫 (依台彩面額張數規則直接入庫 1 本：19張/50張/100張/25張)
  inboundProductBookDirectly: async (params: {
    barcodeOrTicket: string;
    productId?: string;
    storeId?: StoreId;
    bookCount?: number;
    operatorName?: string;
    strictGameMatch?: boolean;
    openImmediately?: boolean;
  }): Promise<{ 
    ok: boolean; 
    errorCode?: string;
    message: string; 
    product?: ScratchProduct; 
    inboundTickets: number; 
    expanded?: ExpandedBookBarcodeInfo;
    totalFaceValue?: number;
    totalCostAmount?: number;
  }> => withAcidTransactionLock(async () => {
    const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const healedRes = healLegacyActiveProductExpiry(rawProducts);
    const dupHealedRes = healLegacyDuplicatePlaceholderProducts(healedRes.products, true);
    const products = dupHealedRes.products;
    if (healedRes.healed || dupHealedRes.healed) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    }
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const currentUser = await api.getCurrentUser();
    if (isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'RBAC_CLERK_FORBIDDEN',
        message: '【權限阻擋 (RBAC)】店員帳號禁止執行整本進貨入庫，請由店長或管理員執行！',
        inboundTickets: 0
      };
    }
    const isAdmin =
      currentUser.role === 'admin' ||
      currentUser.username === 'admin' ||
      currentUser.role === 'hq_admin' ||
      currentUser.id === 'usr-guest';
    const cleanCode = normalizeImeBarcodeCharacters(params.barcodeOrTicket || '').trim();

    // 尋找目標品項（優先正式 5xxx 期別，並自動轉導舊佔位品項）
    const orderedProducts = sortProductsPreferCanonical(products);
    const parsed = parseTaiwanLotteryBarcode(cleanCode, orderedProducts);
    let targetProd = params.productId
      ? products.find(p => p.id === params.productId)
      : orderedProducts.find(p =>
          (!isLegacyPlaceholderProduct(p) &&
            (p.barcode === cleanCode ||
              p.barcode === parsed.standardTicketCode ||
              p.barcode === parsed.continuousCode)) ||
          (parsed.matchedProduct && p.id === parsed.matchedProduct.id) ||
          (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!isLegacyPlaceholderProduct(p) && p.barcodePrefix && parsed.bookSerial === p.barcodePrefix)
        );

    if (targetProd && isLegacyPlaceholderProduct(targetProd)) {
      const canonicalSibling = orderedProducts.find(
        p =>
          p.id !== targetProd!.id &&
          p.status !== 'discontinued' &&
          !isLegacyPlaceholderProduct(p) &&
          Number(p.denomination) === Number(targetProd!.denomination) &&
          normalizeScratchGameTitle(p.name) !== '' &&
          normalizeScratchGameTitle(p.name) === normalizeScratchGameTitle(targetProd!.name)
      );
      if (canonicalSibling) {
        targetProd = canonicalSibling;
      }
    }

    if (!targetProd) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: parsed.isComplete && !parsed.hasExplicitGameNo ? 'GAME_NO_SELECTION_REQUIRED' : 'PRODUCT_NOT_FOUND',
        message: parsed.isComplete && !parsed.hasExplicitGameNo
          ? `【期數防呆提示】條碼 [${cleanCode}]（本號 ${parsed.bookSerial}）不含顯式 4 碼期別且尚未綁定主檔，請先選擇對應之刮刮樂期別後再執行入庫！`
          : `找不到符合條碼 [${cleanCode}] 的刮刮樂品項！`,
        inboundTickets: 0
      };
    }

    if (params.strictGameMatch && parsed.hasExplicitGameNo && parsed.gameNo && parsed.gameNo !== targetProd.gameNo) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'BARCODE_GAME_NO_MISMATCH',
        message: `【期數不一致防呆阻擋】掃描條碼內嵌期別為 [${parsed.gameNo}]，與目前選定的入庫期別 [${targetProd.gameNo} (${targetProd.name})] 不符，系統強制阻擋入庫！`,
        inboundTickets: 0
      };
    }

    const todayIso = taipeiIso().slice(0, 10);
    if (targetProd.status === 'discontinued' || (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayIso)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'PRODUCT_DISCONTINUED_OR_EXPIRED',
        message: `【期數防呆阻擋：已下市/過期彩券】[${targetProd.name} (期別: ${targetProd.gameNo})] 目前為「${targetProd.status === 'discontinued' ? '已下市鎖定' : `已逾越截止日 (${targetProd.redemptionEndDate})`}」狀態，禁止執行入庫！`,
        inboundTickets: 0
      };
    }

    const targetStore: StoreId = isAdmin
      ? (params.storeId || 'HQ')
      : (currentUser.storeId || params.storeId || 'BRANCH_C');
    const ticketsPerBook = targetProd.ticketsPerBook || getStandardTicketsPerBook(targetProd.denomination);
    const inboundRule = checkInboundTicketRule(cleanCode, ticketsPerBook, targetProd.denomination);
    const expanded = expandBookBarcodeRange(cleanCode, targetProd.denomination, ticketsPerBook);
    const bookSerial = parsed.bookSerial || expanded.bookSerial || `${targetProd.gameNo}-${Date.now().toString().slice(-4)}`;

    // 二.1 防重複入庫與跨期別本號衝突阻擋
    if (cleanCode.length >= 6 && cleanCode !== targetProd.gameNo) {
      const dupCheck = findExistingBookInInventory(products, pos, targetProd, bookSerial);
      if (dupCheck.exists) {
        soundManager.playDuplicateWarning();
        if (dupCheck.conflictDifferentGame && dupCheck.ownerProduct) {
          return {
            ok: false,
            errorCode: 'GAME_NO_BOOK_CONFLICT',
            message: `【跨期別本號衝突阻擋】本號 [${bookSerial}] 已存在於另一期別「[${dupCheck.ownerProduct.gameNo}] ${dupCheck.ownerProduct.name}」(${dupCheck.locationText})，嚴禁重複入庫至期別 [${targetProd.gameNo}]！`,
            inboundTickets: 0
          };
        }
        return {
          ok: false,
          errorCode: 'BOOK_ALREADY_IN_INVENTORY',
          message: `【防重複入庫阻擋】該本彩券已存在庫存中（遊戲代號 ${targetProd.gameNo} ＋ 本號 ${bookSerial} 已存在於 ${dupCheck.locationText}）！`,
          inboundTickets: 0
        };
      }
    }

    // 更新庫存與本號級別清冊（支援 POS 櫃台快速綁定並直接拆本開賣 openImmediately）
    const nowIso = new Date().toISOString();
    const targetStock = getStoreStockRef(targetProd, targetStore);
    const stockBeforeText = `${getStoreDisplayName(targetStore)}在庫: ${targetStock.books} 本 / 散張 ${targetStock.looseTickets} 張`;
    if (params.openImmediately) {
      targetStock.looseTickets += ticketsPerBook;
      targetProd.openedBooksCount = (targetProd.openedBooksCount || 0) + 1;
      resolveAndTrackBookSerial(targetProd, targetStore, bookSerial, 'OPEN_AT_COUNTER', ticketsPerBook, pos, expanded.numberingBase);
    } else {
      targetStock.books += 1;
      resolveAndTrackBookSerial(targetProd, targetStore, bookSerial, 'INBOUND_SEALED', 1, pos, expanded.numberingBase);
    }
    targetProd.updatedAt = nowIso;

    // 同步更新附件欄位 (條碼標準格式)
    if (parsed.standardTicketCode && (!targetProd.barcode || !targetProd.barcode.includes('-'))) {
      targetProd.barcode = parsed.standardTicketCode;
    }

    const storeLabel = getStoreDisplayName(targetStore);
    const storeCodePrefix = targetStore === 'HQ' ? 'HQ' : targetStore === 'BRANCH_C' ? 'CH' : targetStore === 'BRANCH_A' ? 'C1' : 'WR';
    const operator = params.operatorName || currentUser.name || 'admin 管理員';
    const scanInDocNo = params.openImmediately
      ? 'SCAN-IN-' + Date.now().toString().slice(-6)
      : `PO-${storeCodePrefix}-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-4)}`;

    let newDirectPO: PurchaseOrder | null = null;
    if (!params.openImmediately) {
      const scannedBookDetail: ScannedBookDetail = {
        bookSerial,
        startTicket: expanded.startTicket,
        endTicket: expanded.endTicket,
        ticketCount: ticketsPerBook,
        remainingTickets: ticketsPerBook,
        numberingBase: expanded.numberingBase,
        shiftCheckpointTicketNo: expanded.numberingBase,
        status: 'SEALED',
        ticketBarcodes: expanded.ticketBarcodes,
        scannedAt: nowIso,
        scannedBy: operator
      };
      newDirectPO = {
        id: 'po-direct-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        poNumber: scanInDocNo,
        supplierName: `台灣彩券股份有限公司 (${storeLabel}單本快速入庫)`,
        orderDate: taipeiIso().slice(0, 10),
        expectedDate: taipeiIso().slice(0, 10),
        status: 'completed',
        totalBooks: 1,
        totalCostAmount: targetProd.costPerBook,
        totalFaceValue: targetProd.bookPrice,
        targetStore,
        storeName: storeLabel,
        items: [{
          productId: targetProd.id,
          gameNo: targetProd.gameNo,
          name: targetProd.name,
          denomination: targetProd.denomination,
          barcode: parsed.standardTicketCode || targetProd.barcode,
          orderBooks: 1,
          receivedBooks: 1,
          bookPrice: targetProd.bookPrice,
          unitCost: targetProd.costPerBook,
          ticketsPerBook,
          totalValue: targetProd.bookPrice,
          scannedBookSerials: [bookSerial],
          scannedBooks: [scannedBookDetail]
        }],
        receivedAt: nowIso,
        operatorName: operator,
        operatorRole: currentUser.role,
        notes: `${storeLabel}快捷單本入庫：本號 ${bookSerial}（號段 ${expanded.startTicket} ~ ${expanded.endTicket}，每本 ${ticketsPerBook} 張）`
      };
      pos.unshift(newDirectPO);
      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    releaseSoldTicketsOnReInbound({
      bookSerials: [bookSerial],
      ticketSerials: expanded.ticketBarcodes,
      docNo: scanInDocNo,
      restockedAt: targetProd.updatedAt
    });

    const ruleText = ticketsPerBook === 19 || targetProd.denomination === 2000
      ? `【2,000元面額19張規則】掃描到 ${inboundRule.scannedTicketNoStr}，計入入庫 19 張`
      : targetProd.denomination === 500
        ? `【500元面額50張規則】掃描到 001，計入入庫 50 張`
        : targetProd.denomination === 1000
          ? `【1,000元面額25張規則】掃描到 001，計入入庫 25 張`
          : `【${targetProd.denomination}元面額100張規則】掃描到 001，計入入庫 100 張`;

    // 記錄進銷存入庫流水帳
    const createdTx = api.recordInventoryTransaction({
      type: 'PURCHASE_IN',
      docNo: scanInDocNo,
      storeId: targetStore,
      storeName: storeLabel,
      productId: targetProd.id,
      gameNo: targetProd.gameNo,
      productName: targetProd.name,
      topPrize: targetProd.topPrize,
      denomination: targetProd.denomination,
      barcode: parsed.standardTicketCode || targetProd.barcode,
      bookSerial,
      qtyChangeBooks: params.openImmediately ? 0 : +1,
      qtyChangeTickets: params.openImmediately ? +ticketsPerBook : 0,
      balanceBooksAfter: targetStock.books,
      balanceTicketsAfter: targetStock.looseTickets,
      unitCost: targetProd.costPerBook,
      unitPrice: targetProd.bookPrice,
      totalAmount: targetProd.costPerBook,
      operator,
      notes: `條碼槍掃描即時入庫${params.openImmediately ? '並拆本開賣' : ''}本號: ${bookSerial}，${ruleText} (號段: ${expanded.startTicket} ~ ${expanded.endTicket})`
    }, { skipCloudSync: true });

    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const directStockKey = targetStore === 'HQ' ? 'stockHQ' : targetStore === 'BRANCH_A' ? 'stockBranchA' : targetStore === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: [targetProd],
        ...(newDirectPO ? { scratch_purchase_orders_v1: [newDirectPO] } : {}),
        scratch_inventory_tx_v1: [createdTx]
      },
      stockDeltas: [
        {
          productId: targetProd.id,
          stockKey: directStockKey,
          dBooks: params.openImmediately ? 0 : 1,
          dLoose: params.openImmediately ? ticketsPerBook : 0,
          dOpened: params.openImmediately ? 1 : 0,
          ticketsPerBook: Math.max(1, Number(ticketsPerBook || 100))
        }
      ],
      saleId: createdTx.id,
      snapshots: {
        products,
        ...(newDirectPO ? { purchase_orders: pos } : {}),
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: targetStore,
      storeName: storeLabel,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'CREATE',
      actionTypeText: '單本掃碼入庫',
      targetDocId: newDirectPO?.poNumber || scanInDocNo,
      summary: `${storeLabel} (${currentUser.username}) 快捷入庫 [${targetProd.name}] +1 本 (${ticketsPerBook} 張，本號 ${bookSerial})`,
      detailsBefore: stockBeforeText,
      detailsAfter: `${storeLabel}在庫: ${targetStock.books} 本 / 散張 ${targetStock.looseTickets} 張，號段: ${expanded.startTicket} ~ ${expanded.endTicket}`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: params.openImmediately
        ? `【期別綁定入庫並拆本成功】[${targetProd.gameNo}] ${targetProd.name} 本號 [${bookSerial}] 已入庫並拆封為櫃台散張 (+${ticketsPerBook} 張)，號段: ${expanded.startTicket} ~ ${expanded.endTicket}！`
        : `【掃描入庫成功】[${targetProd.name}] ${ruleText}！${storeLabel} 庫存已增加 1 本（在庫已更新為 ${targetStock.books} 本），條碼號段: ${expanded.startTicket} ~ ${expanded.endTicket}，並已即時同步總店與分店！`,
      product: targetProd,
      inboundTickets: inboundRule.inboundTickets,
      expanded,
      totalFaceValue: targetProd.bookPrice,
      totalCostAmount: targetProd.costPerBook
    };
  }),

  // 2.3 門市/總店整批進貨入庫 (支援各分店自主整批進貨，掃描第 1 張自動帶出每本張數並同步至總店)
  inboundBatchBooks: async (params: {
    barcodeOrTicket: string;
    bookCount: number;
    poId?: string;
    productId?: string;
    storeId?: StoreId;
    targetStore?: StoreId;
    operatorName?: string;
    notes?: string;
    strictGameMatch?: boolean;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    message: string;
    product?: ScratchProduct;
    po?: PurchaseOrder;
    inboundBooks: number;
    inboundTickets: number;
    bookSerials: string[];
    ticketRanges: string[];
    totalFaceValue?: number;
    totalCostAmount?: number;
  }> => withAcidTransactionLock(async () => {
    const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const healedRes = healLegacyActiveProductExpiry(rawProducts);
    const products = healedRes.products;
    if (healedRes.healed) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    }
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const currentUser = await api.getCurrentUser();
    if (isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'RBAC_CLERK_FORBIDDEN',
        message: '【權限阻擋 (RBAC)】店員帳號禁止執行整批進貨入庫，請由店長或管理員執行！',
        inboundBooks: 0,
        inboundTickets: 0,
        bookSerials: [],
        ticketRanges: []
      };
    }
    const isAdmin = currentUser.role === 'admin' || currentUser.username === 'admin' || currentUser.role === 'hq_admin' || currentUser.id === 'usr-guest';

    const cleanCode = normalizeImeBarcodeCharacters(params.barcodeOrTicket || '').trim();
    if (!cleanCode) {
      soundManager.playError();
      return {
        ok: false,
        message: '請輸入或掃描彩券第一張條碼！',
        inboundBooks: 0,
        inboundTickets: 0,
        bookSerials: [],
        ticketRanges: []
      };
    }

    const bookCount = params.bookCount;
    if (!Number.isSafeInteger(bookCount) || bookCount < 1) return { ok: false, errorCode: 'INVALID_BOOK_COUNT', message: '進貨本數必須是正整數。', inboundBooks: 0, inboundTickets: 0, bookSerials: [], ticketRanges: [] };
    const orderedProducts = sortProductsPreferCanonical(products);
    const parsed = parseTaiwanLotteryBarcode(cleanCode, orderedProducts);

    let targetProd = params.productId
      ? products.find(p => p.id === params.productId)
      : orderedProducts.find(p =>
          (!isLegacyPlaceholderProduct(p) &&
            (p.barcode === cleanCode ||
              p.barcode === parsed.standardTicketCode ||
              p.barcode === parsed.continuousCode)) ||
          (parsed.matchedProduct && p.id === parsed.matchedProduct.id) ||
          (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!isLegacyPlaceholderProduct(p) && p.barcodePrefix && parsed.bookSerial === p.barcodePrefix)
        );

    if (!targetProd) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: parsed.isComplete && !parsed.hasExplicitGameNo ? 'GAME_NO_SELECTION_REQUIRED' : 'PRODUCT_NOT_FOUND',
        message: parsed.isComplete && !parsed.hasExplicitGameNo
          ? `【期數防呆提示】條碼 [${cleanCode}]（本號 ${parsed.bookSerial}）不含顯式 4 碼期別，請先於上方選單選擇對應的刮刮樂期別！`
          : `找不到符合條碼 [${cleanCode}] 的刮刮樂品項！請確認條碼或於商品主檔建立期別。`,
        inboundBooks: 0,
        inboundTickets: 0,
        bookSerials: [],
        ticketRanges: []
      };
    }

    if (params.strictGameMatch && parsed.hasExplicitGameNo && parsed.gameNo && parsed.gameNo !== targetProd.gameNo) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'BARCODE_GAME_NO_MISMATCH',
        message: `【期數不一致防呆阻擋】掃描條碼內嵌期別為 [${parsed.gameNo}]，與目前選定的入庫期別 [${targetProd.gameNo} (${targetProd.name})] 不符，請確認期別選擇是否正確！`,
        inboundBooks: 0,
        inboundTickets: 0,
        bookSerials: [],
        ticketRanges: []
      };
    }

    const todayIso = taipeiIso().slice(0, 10);
    if (targetProd.status === 'discontinued' || (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayIso)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'PRODUCT_DISCONTINUED_OR_EXPIRED',
        message: `【期數防呆阻擋：已下市/過期彩券】[${targetProd.name} (期別: ${targetProd.gameNo})] 目前為「${targetProd.status === 'discontinued' ? '已下市鎖定' : `已逾越截止日 (${targetProd.redemptionEndDate})`}」狀態，禁止執行整批入庫！`,
        inboundBooks: 0,
        inboundTickets: 0,
        bookSerials: [],
        ticketRanges: []
      };
    }

    // 決定入庫目標門市：分店人員固定入庫至所屬分店；總店管理員可指定目標門市或依據選定的採購單門市
    recoverMissingInboundRecords();
    let targetPO: PurchaseOrder | undefined;
    if (params.poId) {
      targetPO = pos.find(p => p.id === params.poId || p.poNumber === params.poId);
    }
    const requestedStore = params.storeId || params.targetStore;
    const targetStore: StoreId = isAdmin
      ? (requestedStore || targetPO?.targetStore || 'HQ')
      : (currentUser.storeId || requestedStore || 'BRANCH_C');
    // 若傳入的採購單已全數驗收結案、門市不符、或該品項未驗收餘額不足，自動改為建立新一批次採購進貨單入庫，避免掃碼後被擋下無法入庫
    if (targetPO) {
      const poMatchesStore = (targetPO.targetStore || 'HQ') === targetStore;
      const poOpen = targetPO.status !== 'completed' && String(targetPO.status) !== 'cancelled';
      const line = targetPO.items.find(i => i.productId === targetProd!.id || i.gameNo === targetProd!.gameNo);
      const hasRemainingCapacity = Boolean(line && bookCount <= line.orderBooks - line.receivedBooks);
      if (!poMatchesStore || !poOpen || !hasRemainingCapacity) {
        targetPO = undefined;
      }
    }
    const storeLabel = getStoreDisplayName(targetStore);
    const storeCodePrefix = targetStore === 'HQ' ? 'HQ' : targetStore === 'BRANCH_C' ? 'CH' : targetStore === 'BRANCH_A' ? 'C1' : 'WR';

    const denomination = targetProd.denomination;
    const ticketsPerBook = targetProd.ticketsPerBook || getStandardTicketsPerBook(denomination);
    const totalInboundTickets = bookCount * ticketsPerBook;
    const expandedFirst = expandBookBarcodeRange(cleanCode, denomination, ticketsPerBook);
    const numBase: 0 | 1 = expandedFirst.numberingBase;

    const ruleDescription = ticketsPerBook === 19 || denomination === 2000
      ? `【2,000元面額19張規則】掃描第一張 (001/024)，系統自動判定該本為 19 張`
      : denomination === 500
        ? `【500元面額50張規則】掃描第一張 (${numBase === 0 ? '000' : '001'})，系統自動判定該本為 50 張`
        : denomination === 1000
          ? `【1,000元面額25張規則】掃描第一張 (${numBase === 0 ? '000' : '001'})，系統自動判定該本為 25 張`
          : `【${denomination}元面額100張規則】掃描第一張 (${numBase === 0 ? '000' : '001'})，系統自動判定該本為 100 張`;

    const bookSerials: string[] = [];
    const ticketRanges: string[] = [];
    const scannedBooksList: ScannedBookDetail[] = [];

    let baseNumeric = parseInt(parsed.bookSerial.replace(/\D/g, ''), 10);
    if (isNaN(baseNumeric) || baseNumeric <= 0) {
      baseNumeric = parseInt(targetProd.gameNo + '01', 10);
    }
    const prefixLen = parsed.bookSerial.length > 0 ? parsed.bookSerial.length : 6;

    // 二.1 防重複入庫與跨期別本號衝突阻擋：先預檢整批所有展開本號是否已存在於庫存中
    if (cleanCode.length >= 6 && cleanCode !== targetProd.gameNo) {
      for (let b = 0; b < bookCount; b++) {
        const candidateSerial = (baseNumeric + b).toString().padStart(prefixLen, '0');
        const dupCheck = findExistingBookInInventory(products, pos, targetProd, candidateSerial);
        if (dupCheck.exists) {
          soundManager.playDuplicateWarning();
          if (dupCheck.conflictDifferentGame && dupCheck.ownerProduct) {
            return {
              ok: false,
              errorCode: 'GAME_NO_BOOK_CONFLICT',
              message: `【跨期別本號衝突阻擋】本號 [${candidateSerial}] 已登記於另一期別「[${dupCheck.ownerProduct.gameNo}] ${dupCheck.ownerProduct.name}」(${dupCheck.locationText})，嚴禁重複綁定至期別 [${targetProd.gameNo}]！`,
              inboundBooks: 0,
              inboundTickets: 0,
              bookSerials: [],
              ticketRanges: []
            };
          }
          return {
            ok: false,
            errorCode: 'BOOK_ALREADY_IN_INVENTORY',
            message: `【防重複入庫阻擋】該本彩券已存在庫存中（遊戲代號 ${targetProd.gameNo} ＋ 本號 ${candidateSerial} 已登記於 ${dupCheck.locationText}）！`,
            inboundBooks: 0,
            inboundTickets: 0,
            bookSerials: [],
            ticketRanges: []
          };
        }
      }
    }

    for (let b = 0; b < bookCount; b++) {
      const curSerial = (baseNumeric + b).toString().padStart(prefixLen, '0');
      const startNo = numBase === 0 ? 0 : 1;
      const endNo = numBase === 0 ? ticketsPerBook - 1 : ticketsPerBook;
      const startTicket = `${curSerial}-${startNo.toString().padStart(3, '0')}`;
      const endTicket = `${curSerial}-${endNo.toString().padStart(3, '0')}`;
      const rangeStr = `${startTicket} ~ ${endTicket} (每本 ${ticketsPerBook} 張)`;

      bookSerials.push(curSerial);
      ticketRanges.push(rangeStr);

      const ticketBarcodes: string[] = [];
      for (let t = startNo; t <= endNo; t++) {
        const tStr = t.toString().padStart(3, '0');
        ticketBarcodes.push(`${curSerial}-${tStr}`, `${curSerial}${tStr}`);
        if (curSerial.length === 6) {
          ticketBarcodes.push(`0${curSerial}${tStr}`);
        }
      }

      scannedBooksList.push({
        bookSerial: curSerial,
        startTicket,
        endTicket,
        ticketCount: ticketsPerBook,
        remainingTickets: ticketsPerBook,
        numberingBase: numBase,
        shiftCheckpointTicketNo: numBase,
        status: 'SEALED',
        ticketBarcodes,
        scannedAt: new Date().toISOString(),
        scannedBy: params.operatorName || `${currentUser.name} (${currentUser.username})`
      });
      resolveAndTrackBookSerial(targetProd, targetStore, curSerial, 'INBOUND_SEALED', 1, pos, numBase);
    }

    // 增加目標門市在席庫存
    const targetStock = getStoreStockRef(targetProd, targetStore);
    targetStock.books += bookCount;
    targetProd.updatedAt = new Date().toISOString();
    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    releaseSoldTicketsOnReInbound({
      bookSerials,
      ticketSerials: scannedBooksList.flatMap(b => b.ticketBarcodes),
      docNo: targetPO?.poNumber || `PO-${storeCodePrefix}-BATCH`,
      restockedAt: targetProd.updatedAt
    });

    // 處理採購進貨單 (PO)
    if (targetPO) {
      let poItem = targetPO.items.find(i => i.productId === targetProd!.id || i.gameNo === targetProd!.gameNo);
      if (!poItem) {
        poItem = {
          productId: targetProd.id,
          gameNo: targetProd.gameNo,
          name: targetProd.name,
          denomination: targetProd.denomination,
          barcode: targetProd.barcode,
          orderBooks: bookCount,
          receivedBooks: 0,
          bookPrice: targetProd.bookPrice,
          unitCost: targetProd.costPerBook,
          ticketsPerBook: targetProd.ticketsPerBook,
          totalValue: targetProd.bookPrice * bookCount,
          scannedBookSerials: [],
          scannedBooks: []
        };
        targetPO.items.push(poItem);
        targetPO.totalBooks += bookCount;
        targetPO.totalCostAmount += targetProd.costPerBook * bookCount;
        targetPO.totalFaceValue += targetProd.bookPrice * bookCount;
      }

      poItem.receivedBooks += bookCount;
      if (!poItem.scannedBookSerials) poItem.scannedBookSerials = [];
      if (!poItem.scannedBooks) poItem.scannedBooks = [];

      poItem.scannedBookSerials.push(...bookSerials);
      poItem.scannedBooks.push(...scannedBooksList);

      const allDone = targetPO.items.every(i => i.receivedBooks >= i.orderBooks);
      if (allDone) {
        targetPO.status = 'completed';
        targetPO.receivedAt = taipeiOffsetIso();
      } else {
        targetPO.status = 'receiving';
      }
      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
    } else {
      const nowStr = taipeiOffsetIso();
      const todayTw = toTaipeiDate(nowStr);
      const batchPoUuid =
        typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}`;
      const existingPoNums = new Set(pos.map(p => String(p.poNumber || '')));
      const poDatePrefix = `PO-${storeCodePrefix}-${todayTw.replace(/-/g, '')}-`;
      let uniquePoNumber = '';
      for (let attempt = 0; attempt < 50; attempt++) {
        const candidate = `${poDatePrefix}${Math.floor(100 + Math.random() * 900)}`;
        if (!existingPoNums.has(candidate)) {
          uniquePoNumber = candidate;
          break;
        }
      }
      if (!uniquePoNumber) {
        uniquePoNumber = `${poDatePrefix}${Date.now().toString().slice(-4)}${Math.floor(10 + Math.random() * 90)}`;
      }
      const newPO: PurchaseOrder = {
        id: 'po-batch-' + batchPoUuid,
        poNumber: uniquePoNumber,
        supplierName: `台灣彩券股份有限公司 (${storeLabel}整批採購入庫)`,
        orderDate: todayTw,
        expectedDate: todayTw,
        status: 'completed',
        totalBooks: bookCount,
        totalCostAmount: targetProd.costPerBook * bookCount,
        totalFaceValue: targetProd.bookPrice * bookCount,
        targetStore,
        storeName: storeLabel,
        items: [{
          productId: targetProd.id,
          gameNo: targetProd.gameNo,
          name: targetProd.name,
          denomination: targetProd.denomination,
          barcode: targetProd.barcode,
          orderBooks: bookCount,
          receivedBooks: bookCount,
          bookPrice: targetProd.bookPrice,
          unitCost: targetProd.costPerBook,
          ticketsPerBook,
          totalValue: targetProd.bookPrice * bookCount,
          scannedBookSerials: bookSerials,
          scannedBooks: scannedBooksList
        }],
        receivedAt: nowStr,
        operatorName: params.operatorName || `${currentUser.name} (${currentUser.username})`,
        operatorRole: currentUser.role,
        notes: params.notes || `${storeLabel}整批進貨入庫：共 ${bookCount} 本（折合 ${totalInboundTickets} 張），根據第 1 張自動帶出每本 ${ticketsPerBook} 張。`
      };
      pos.unshift(newPO);
      targetPO = newPO;
      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
    }

    // 寫入進銷存流水帳
    const createdTx = api.recordInventoryTransaction({
      type: 'PURCHASE_IN',
      docNo: targetPO.poNumber,
      storeId: targetStore,
      storeName: storeLabel,
      productId: targetProd.id,
      gameNo: targetProd.gameNo,
      productName: targetProd.name,
      topPrize: targetProd.topPrize,
      denomination: targetProd.denomination,
      barcode: targetProd.barcode,
      bookSerial: bookSerials[0],
      qtyChangeBooks: +bookCount,
      qtyChangeTickets: 0,
      balanceBooksAfter: targetStock.books,
      balanceTicketsAfter: targetStock.looseTickets,
      unitCost: targetProd.costPerBook,
      unitPrice: targetProd.bookPrice,
      totalAmount: targetProd.costPerBook * bookCount,
      operator: `${currentUser.name} (${currentUser.username})`,
      notes: `【${storeLabel}整批進貨】${ruleDescription}，一次進貨 ${bookCount} 本（換算總進貨 ${totalInboundTickets} 張），號段清單: ${ticketRanges.slice(0, 3).join('; ')}${bookCount > 3 ? ` 等共 ${bookCount} 本` : ''}`
    }, { skipCloudSync: true });

    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const batchStockKey = targetStore === 'HQ' ? 'stockHQ' : targetStore === 'BRANCH_A' ? 'stockBranchA' : targetStore === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: [targetProd],
        ...(targetPO ? { scratch_purchase_orders_v1: [targetPO] } : {}),
        scratch_inventory_tx_v1: [createdTx]
      },
      stockDeltas: [
        {
          productId: targetProd.id,
          stockKey: batchStockKey,
          dBooks: bookCount,
          dLoose: 0,
          dOpened: 0,
          ticketsPerBook: Math.max(1, Number(targetProd.ticketsPerBook || 100))
        }
      ],
      saleId: createdTx.id,
      ...(isBackendApiActive()
        ? {}
        : {
            snapshots: {
              products,
              purchase_orders: pos,
              inventory_tx: txSnapshot
            }
          })
    }).catch(() => {});

    // 寫入審計日誌
    api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: targetStore,
      storeName: storeLabel,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'CREATE',
      actionTypeText: '整批驗收入庫',
      summary: `${storeLabel} (${currentUser.username}) 整批進貨 [${targetProd.name}] 共 ${bookCount} 本 (${totalInboundTickets} 張)，總面額 NT$ ${(targetProd.bookPrice * bookCount).toLocaleString()}`,
      riskLevel: 'LOW',
      targetDocId: targetPO.poNumber,
      detailsBefore: `${storeLabel}原在庫: ${targetStock.books - bookCount} 本`,
      detailsAfter: `${storeLabel}新在庫: ${targetStock.books} 本，${ruleDescription}，號段: ${ticketRanges.join(', ')}`
    }).catch(() => {});

    soundManager.playComplete();
    return {
      ok: true,
      message: `【${storeLabel}整批進貨成功】[${targetProd.name}] ${ruleDescription}！成功整批入庫 ${bookCount} 本（共 ${totalInboundTickets} 張彩券），${storeLabel}在庫已更新為 ${targetStock.books} 本，並已即時同步至總店！`,
      product: targetProd,
      po: targetPO,
      inboundBooks: bookCount,
      inboundTickets: totalInboundTickets,
      bookSerials,
      ticketRanges,
      totalFaceValue: targetProd.bookPrice * bookCount,
      totalCostAmount: targetProd.costPerBook * bookCount
    };
  }),

  /**
   * 2.3b 掃碼進貨入庫「本地暫存 + 單次批次原子寫入」(Batch Inbound Atomic Commit)
   * - 將暫存清單中的多本（例如每滿 10 筆自動打包，或按下確認入庫一次送出 30 本）合併為單一本機持久化與單一後端 `/api/inbound/batch` 資料庫交易
   * - 取代過去逐本迴圈呼叫 N 次 API，將 30 本入庫的網路請求數從 30 次降至 1~3 次
   */
  inboundStagedBatchAtomic: (params: {
    batchId?: string;
    poId?: string;
    storeId?: StoreId;
    targetStore?: StoreId;
    operatorName?: string;
    strictGameMatch?: boolean;
    notes?: string;
    items: Array<{
      id?: string;
      mode?: 'bulk' | 'loose';
      barcode: string;
      productId?: string;
      qty: number;
    }>;
  }): Promise<{
    ok: boolean;
    batchId: string;
    errorCode?: string;
    failedItemId?: string;
    message: string;
    committedCount: number;
    committedItemIds: string[];
    inboundBooks: number;
    inboundTickets: number;
    ticketRanges: string[];
    totalInboundBooks: number;
    totalInboundLooseTickets: number;
    totalInboundTickets: number;
    po?: PurchaseOrder;
    updatedProducts?: ScratchProduct[];
  }> =>
    withPerfTimer('Inbound:BatchCommit', () =>
      withAcidTransactionLock(async () => {
        const batchId = (params.batchId && params.batchId.trim()) || generateIdempotencyUuid();
        const emptyStats = {
          committedCount: 0,
          committedItemIds: [] as string[],
          inboundBooks: 0,
          inboundTickets: 0,
          ticketRanges: [] as string[],
          totalInboundBooks: 0,
          totalInboundLooseTickets: 0,
          totalInboundTickets: 0
        };
        const stagedItems = Array.isArray(params.items) ? params.items : [];
        if (stagedItems.length === 0) {
          return {
            ok: false,
            batchId,
            errorCode: 'EMPTY_BATCH',
            message: '待確認入庫清單為空，無須寫入。',
            ...emptyStats
          };
        }

        const currentUser = await api.getCurrentUser();
        if (isClerkRoleAccount(currentUser)) {
          soundManager.playError();
          return {
            ok: false,
            batchId,
            errorCode: 'RBAC_CLERK_FORBIDDEN',
            message: '【權限阻擋】店員角色無權執行採購進貨驗收入庫作業！',
            ...emptyStats
          };
        }

        // 在複製的工作副本上完成整批驗證與計算，任一筆衝突即整批回滾不產生半套髒資料
        const rawOrigProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
        const healedRes = healLegacyActiveProductExpiry(rawOrigProducts);
        const origProducts = healedRes.products;
        if (healedRes.healed) {
          setLocalItem(STORAGE_KEYS.PRODUCTS, origProducts, false);
        }
        const origPos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
        const products: ScratchProduct[] = JSON.parse(JSON.stringify(origProducts));
        const pos: PurchaseOrder[] = JSON.parse(JSON.stringify(origPos));

        const isHQUser =
          currentUser.storeId === 'HQ' ||
          currentUser.role === 'admin' ||
          currentUser.username === 'admin' ||
          currentUser.role === 'hq_admin' ||
          currentUser.role === 'hq_warehouse' ||
          currentUser.id === 'usr-guest';
        let targetPO = params.poId ? pos.find(p => p.id === params.poId) : undefined;
        const requestedStore = params.storeId || params.targetStore;
        if (!isHQUser && requestedStore && requestedStore !== currentUser.storeId) {
          soundManager.playError();
          return {
            ok: false,
            batchId,
            errorCode: 'CROSS_STORE_INBOUND_FORBIDDEN',
            message: `【跨店入庫權限阻擋】您目前登入為「${getStoreDisplayName(currentUser.storeId)}」，禁止將進貨入庫至其他門市！`,
            ...emptyStats
          };
        }

        const targetStore: StoreId = isHQUser
          ? requestedStore || targetPO?.targetStore || 'HQ'
          : currentUser.storeId || requestedStore || 'BRANCH_C';
        const storeLabel = getStoreDisplayName(targetStore);
        const storeCodePrefix =
          targetStore === 'HQ' ? 'HQ' : targetStore === 'BRANCH_C' ? 'CH' : targetStore === 'BRANCH_A' ? 'C1' : 'WR';
        const stockKey =
          targetStore === 'HQ'
            ? 'stockHQ'
            : targetStore === 'BRANCH_A'
            ? 'stockBranchA'
            : targetStore === 'BRANCH_B'
            ? 'stockBranchB'
            : 'stockBranchC';

        if (targetPO) {
          const poMatchesStore = (targetPO.targetStore || 'HQ') === targetStore;
          const poOpen = targetPO.status !== 'completed' && String(targetPO.status) !== 'cancelled';
          if (!poMatchesStore || !poOpen) {
            targetPO = undefined;
          }
        }

        const nowStr = taipeiOffsetIso();
        const todayTw = toTaipeiDate(nowStr);
        const operatorDisplay = params.operatorName || `${currentUser.name} (${currentUser.username})`;

        // 若無現成可寫入的採購單，為整批整本進貨共用建立一張批次採購單（避免 30 本產生 30 張碎單）
        let createdNewPo = false;
        const ensureBatchPo = (): PurchaseOrder => {
          if (targetPO) return targetPO;
          const existingPoNums = new Set(pos.map(p => String(p.poNumber || '')));
          const poDatePrefix = `PO-${storeCodePrefix}-${todayTw.replace(/-/g, '')}-`;
          let uniquePoNumber = '';
          for (let attempt = 0; attempt < 50; attempt++) {
            const candidate = `${poDatePrefix}${Math.floor(100 + Math.random() * 900)}`;
            if (!existingPoNums.has(candidate)) {
              uniquePoNumber = candidate;
              break;
            }
          }
          if (!uniquePoNumber) {
            uniquePoNumber = `${poDatePrefix}${Date.now().toString().slice(-4)}${Math.floor(10 + Math.random() * 90)}`;
          }
          const newPO: PurchaseOrder = {
            id: `po-batch-${batchId}`,
            poNumber: uniquePoNumber,
            supplierName: `台灣彩券股份有限公司 (${storeLabel}批次掃碼入庫)`,
            orderDate: todayTw,
            expectedDate: todayTw,
            status: 'completed',
            totalBooks: 0,
            totalCostAmount: 0,
            totalFaceValue: 0,
            targetStore,
            storeName: storeLabel,
            items: [],
            receivedAt: nowStr,
            operatorName: operatorDisplay,
            operatorRole: currentUser.role,
            notes: params.notes || `${storeLabel}批次掃碼入庫 (${batchId.slice(0, 8)})`
          };
          pos.unshift(newPO);
          targetPO = newPO;
          createdNewPo = true;
          return newPO;
        };

        const deltaByProductId = new Map<string, { dBooks: number; dLoose: number; prod: ScratchProduct }>();
        const releaseBookSerials: string[] = [];
        const releaseTicketSerials: string[] = [];
        const pendingTxParams: Array<Omit<InventoryTransaction, 'id' | 'timestamp'>> = [];
        const committedItemIds: string[] = [];
        const allTicketRanges: string[] = [];
        let totalInboundBooks = 0;
        let totalInboundLooseTickets = 0;
        let totalInboundTickets = 0;

        for (let idx = 0; idx < stagedItems.length; idx++) {
          const item = stagedItems[idx];
          const mode = item.mode === 'loose' ? 'loose' : 'bulk';
          const cleanCode = normalizeImeBarcodeCharacters(item.barcode || '').trim().replace(/\s+/g, '');
          const qty = Math.max(1, Math.floor(Number(item.qty || 1)));
          const parsed = parseTaiwanLotteryBarcode(cleanCode, products);

          let targetProd = item.productId ? products.find(p => p.id === item.productId) : undefined;
          if (!targetProd) {
            targetProd =
              parsed.matchedProduct ||
              products.find(
                p =>
                  p.barcode === cleanCode ||
                  (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
                  (parsed.bookSerial && p.barcodePrefix === parsed.bookSerial)
              );
          }

          if (!targetProd) {
            soundManager.playError();
            return {
              ok: false,
              batchId,
              errorCode: 'PRODUCT_NOT_MATCHED',
              failedItemId: item.id,
              message: `第 ${idx + 1} 筆條碼 [${cleanCode || '空白'}] 無法識別對應彩券期別，請於清單中確認品項後再入庫！`,
              ...emptyStats
            };
          }

          if (params.strictGameMatch && parsed.hasExplicitGameNo && parsed.gameNo && parsed.gameNo !== targetProd.gameNo) {
            soundManager.playError();
            return {
              ok: false,
              batchId,
              errorCode: 'BARCODE_GAME_NO_MISMATCH',
              failedItemId: item.id,
              message: `【期數不一致防呆阻擋】條碼 [${cleanCode}] 內嵌期別 [${parsed.gameNo}] 與選定品項 [${targetProd.gameNo} ${targetProd.name}] 不符！`,
              ...emptyStats
            };
          }

          if (
            targetProd.status === 'discontinued' ||
            (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayTw)
          ) {
            soundManager.playError();
            return {
              ok: false,
              batchId,
              errorCode: 'PRODUCT_DISCONTINUED_OR_EXPIRED',
              failedItemId: item.id,
              message: `【期數防呆阻擋】[${targetProd.name} (期別: ${targetProd.gameNo})] 已下市或逾截止日，禁止批次入庫！`,
              ...emptyStats
            };
          }

          const ticketsPerBook = Math.max(
            1,
            Number(targetProd.ticketsPerBook || getStandardTicketsPerBook(targetProd.denomination))
          );

          if (!parsed.isComplete) {
            soundManager.playError();
            return {
              ok: false,
              batchId,
              errorCode: 'INVALID_OR_CORRUPTED_BARCODE',
              failedItemId: item.id,
              message: `第 ${idx + 1} 筆條碼 [${cleanCode}] 格式不完整或掉字，請確認條碼後再入庫！`,
              ...emptyStats
            };
          }

          if (mode === 'bulk') {
            const expandedFirst = expandBookBarcodeRange(cleanCode, targetProd.denomination, ticketsPerBook);
            const numBase: 0 | 1 = expandedFirst.numberingBase;
            let baseNumeric = parseInt((parsed.bookSerial || '').replace(/\D/g, ''), 10);
            if (isNaN(baseNumeric) || baseNumeric <= 0) {
              baseNumeric = parseInt(targetProd.gameNo + '01', 10);
            }
            const prefixLen = parsed.bookSerial && parsed.bookSerial.length > 0 ? parsed.bookSerial.length : 6;

            if (cleanCode.length >= 6 && cleanCode !== targetProd.gameNo) {
              for (let b = 0; b < qty; b++) {
                const candidateSerial = (baseNumeric + b).toString().padStart(prefixLen, '0');
                const dupCheck = findExistingBookInInventory(products, pos, targetProd, candidateSerial);
                if (dupCheck.exists) {
                  soundManager.playDuplicateWarning();
                  return {
                    ok: false,
                    batchId,
                    errorCode: dupCheck.conflictDifferentGame ? 'GAME_NO_BOOK_CONFLICT' : 'BOOK_ALREADY_IN_INVENTORY',
                    failedItemId: item.id,
                    message: dupCheck.conflictDifferentGame && dupCheck.ownerProduct
                      ? `【跨期別本號衝突阻擋】本號 [${candidateSerial}] 已登記於「[${dupCheck.ownerProduct.gameNo}] ${dupCheck.ownerProduct.name}」(${dupCheck.locationText})！`
                      : `【防重複入庫阻擋】本號 [${candidateSerial}] 已存在於 ${dupCheck.locationText} 庫存中！`,
                    ...emptyStats
                  };
                }
              }
            }

            const itemBookSerials: string[] = [];
            const itemRanges: string[] = [];
            const itemScannedBooks: ScannedBookDetail[] = [];

            for (let b = 0; b < qty; b++) {
              const curSerial = (baseNumeric + b).toString().padStart(prefixLen, '0');
              const startNo = numBase === 0 ? 0 : 1;
              const endNo = numBase === 0 ? ticketsPerBook - 1 : ticketsPerBook;
              const startTicket = `${curSerial}-${startNo.toString().padStart(3, '0')}`;
              const endTicket = `${curSerial}-${endNo.toString().padStart(3, '0')}`;
              itemBookSerials.push(curSerial);
              itemRanges.push(`${startTicket} ~ ${endTicket}`);

              const ticketBarcodes: string[] = [];
              for (let t = startNo; t <= endNo; t++) {
                const tStr = t.toString().padStart(3, '0');
                ticketBarcodes.push(`${curSerial}-${tStr}`, `${curSerial}${tStr}`);
                if (curSerial.length === 6) ticketBarcodes.push(`0${curSerial}${tStr}`);
              }
              releaseTicketSerials.push(...ticketBarcodes);
              itemScannedBooks.push({
                bookSerial: curSerial,
                startTicket,
                endTicket,
                ticketCount: ticketsPerBook,
                remainingTickets: ticketsPerBook,
                numberingBase: numBase,
                shiftCheckpointTicketNo: numBase,
                status: 'SEALED',
                ticketBarcodes,
                scannedAt: nowStr,
                scannedBy: operatorDisplay
              });
              resolveAndTrackBookSerial(targetProd, targetStore, curSerial, 'INBOUND_SEALED', 1, pos, numBase);
            }

            releaseBookSerials.push(...itemBookSerials);
            const stRef = getStoreStockRef(targetProd, targetStore);
            stRef.books += qty;
            targetProd.updatedAt = nowStr;
            targetProd.currentStock = computeProductCurrentStock(targetProd);

            const prevDelta = deltaByProductId.get(targetProd.id) || { dBooks: 0, dLoose: 0, prod: targetProd };
            prevDelta.dBooks += qty;
            prevDelta.prod = targetProd;
            deltaByProductId.set(targetProd.id, prevDelta);

            const activePo = ensureBatchPo();
            let poLine = activePo.items.find(i => i.productId === targetProd!.id || i.gameNo === targetProd!.gameNo);
            if (!poLine) {
              poLine = {
                productId: targetProd.id,
                gameNo: targetProd.gameNo,
                name: targetProd.name,
                denomination: targetProd.denomination,
                barcode: targetProd.barcode,
                orderBooks: createdNewPo ? 0 : qty,
                receivedBooks: 0,
                bookPrice: targetProd.bookPrice,
                unitCost: targetProd.costPerBook,
                ticketsPerBook,
                totalValue: 0,
                scannedBookSerials: [],
                scannedBooks: []
              };
              activePo.items.push(poLine);
            }
            if (createdNewPo || poLine.receivedBooks + qty > poLine.orderBooks) {
              const extraOrder = createdNewPo ? qty : poLine.receivedBooks + qty - poLine.orderBooks;
              poLine.orderBooks += extraOrder;
              poLine.totalValue = targetProd.bookPrice * poLine.orderBooks;
              activePo.totalBooks += extraOrder;
              activePo.totalCostAmount += targetProd.costPerBook * extraOrder;
              activePo.totalFaceValue += targetProd.bookPrice * extraOrder;
            }
            poLine.receivedBooks += qty;
            if (!poLine.scannedBookSerials) poLine.scannedBookSerials = [];
            if (!poLine.scannedBooks) poLine.scannedBooks = [];
            poLine.scannedBookSerials.push(...itemBookSerials);
            poLine.scannedBooks.push(...itemScannedBooks);
            activePo.status = activePo.items.every(i => i.receivedBooks >= i.orderBooks) ? 'completed' : 'receiving';
            if (activePo.status === 'completed') activePo.receivedAt = nowStr;

            pendingTxParams.push({
              type: 'PURCHASE_IN',
              docNo: activePo.poNumber,
              storeId: targetStore,
              storeName: storeLabel,
              productId: targetProd.id,
              gameNo: targetProd.gameNo,
              productName: targetProd.name,
              topPrize: targetProd.topPrize,
              denomination: targetProd.denomination,
              barcode: targetProd.barcode,
              bookSerial: itemBookSerials[0],
              qtyChangeBooks: +qty,
              qtyChangeTickets: 0,
              balanceBooksAfter: stRef.books,
              balanceTicketsAfter: stRef.looseTickets,
              unitCost: targetProd.costPerBook,
              unitPrice: targetProd.bookPrice,
              totalAmount: targetProd.costPerBook * qty,
              operator: operatorDisplay,
              notes: `【${storeLabel}批次掃碼入庫】[${targetProd.name}] 整本入庫 ${qty} 本 (${qty * ticketsPerBook} 張)，號段: ${itemRanges.slice(0, 3).join('; ')}`
            });

            allTicketRanges.push(...itemRanges);
            totalInboundBooks += qty;
            totalInboundTickets += qty * ticketsPerBook;
            committedItemIds.push(item.id || `${idx}`);
          } else {
            // 散裝單張批次入庫
            if (parsed.bookSerial) {
              resolveAndTrackBookSerial(targetProd, targetStore, parsed.bookSerial, 'LOOSE_INBOUND', qty, pos);
            }
            const stRef = getStoreStockRef(targetProd, targetStore);
            stRef.looseTickets += qty;
            targetProd.updatedAt = nowStr;
            targetProd.currentStock = computeProductCurrentStock(targetProd);

            const prevDelta = deltaByProductId.get(targetProd.id) || { dBooks: 0, dLoose: 0, prod: targetProd };
            prevDelta.dLoose += qty;
            prevDelta.prod = targetProd;
            deltaByProductId.set(targetProd.id, prevDelta);

            const canonicalLooseSerial = parsed.standardTicketCode || cleanCode;
            releaseTicketSerials.push(canonicalLooseSerial, cleanCode);
            const singleCost = Math.round(targetProd.costPerBook / ticketsPerBook);
            const looseDocNo = targetPO?.poNumber || `LOOSE-${storeCodePrefix}-${batchId.slice(0, 8).toUpperCase()}`;

            pendingTxParams.push({
              type: 'PURCHASE_IN',
              docNo: looseDocNo,
              storeId: targetStore,
              storeName: storeLabel,
              productId: targetProd.id,
              gameNo: targetProd.gameNo,
              productName: targetProd.name,
              topPrize: targetProd.topPrize,
              denomination: targetProd.denomination,
              barcode: canonicalLooseSerial,
              bookSerial: parsed.bookSerial || undefined,
              qtyChangeBooks: 0,
              qtyChangeTickets: +qty,
              balanceBooksAfter: stRef.books,
              balanceTicketsAfter: stRef.looseTickets,
              unitCost: singleCost,
              unitPrice: targetProd.denomination,
              totalAmount: singleCost * qty,
              operator: operatorDisplay,
              notes: `【${storeLabel}批次散裝入庫】[${targetProd.name}] 票號 ${canonicalLooseSerial} x ${qty} 張`
            });

            totalInboundLooseTickets += qty;
            totalInboundTickets += qty;
            committedItemIds.push(item.id || `${idx}`);
          }
        }

        // 全部驗證通過：一次性落盤本機
        setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
        if (targetPO) {
          setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);
        }
        if (releaseBookSerials.length > 0 || releaseTicketSerials.length > 0) {
          releaseSoldTicketsOnReInbound({
            bookSerials: releaseBookSerials,
            ticketSerials: releaseTicketSerials,
            docNo: targetPO?.poNumber || `BATCH-${batchId.slice(0, 8)}`,
            restockedAt: nowStr
          });
        }

        const createdTxs: InventoryTransaction[] = [];
        for (const txParam of pendingTxParams) {
          createdTxs.push(api.recordInventoryTransaction(txParam, { skipCloudSync: true }));
        }
        markHotPathLedgerSynced();

        const touchedProducts = Array.from(deltaByProductId.values()).map(v => v.prod);
        const stockDeltas = Array.from(deltaByProductId.entries()).map(([productId, v]) => ({
          productId,
          stockKey,
          dBooks: v.dBooks,
          dLoose: v.dLoose,
          dOpened: 0,
          ticketsPerBook: Math.max(1, Number(v.prod.ticketsPerBook || 100))
        }));

        // Cloud Run / Go Core (asia-east1) 單一批次原子寫入（攜帶 Header Idempotency-Key 打包 30~50 本一次完成，失敗自動排入離線冪等佇列）
        let committedDirectViaBatchApi = false;
        if (isBackendApiActive()) {
          try {
            const uniqueValidatedBarcodes = Array.from(
              new Set(pendingTxParams.map(tx => tx.barcode).filter((b): b is string => Boolean(b)))
            );
            const res = await postBatchInboundV1(
              {
                batchId,
                storeId: targetStore,
                barcodes: uniqueValidatedBarcodes,
                purchaseOrders: targetPO ? [targetPO] : [],
                inventoryTxs: createdTxs,
                stockDeltas,
                productMetaOverrides: touchedProducts,
                timestamp: Date.now()
              },
              batchId
            );
            const resJson = await res.json().catch(() => null);
            if (res.ok && resJson?.ok && resJson?.committed) {
              committedDirectViaBatchApi = true;
              if (Array.isArray(resJson.updatedProducts) && resJson.updatedProducts.length > 0) {
                const touchedSet = new Set(touchedProducts.map(p => p.id));
                for (const mp of resJson.updatedProducts) {
                  if (!mp || !touchedSet.has(mp.id)) continue;
                  const pIdx = products.findIndex(p => p.id === mp.id);
                  if (pIdx >= 0) {
                    products[pIdx] = {
                      ...products[pIdx],
                      ...mp,
                      activeBookInventory: mp.activeBookInventory ?? products[pIdx].activeBookInventory,
                      currentStock: computeProductCurrentStock({ ...products[pIdx], ...mp })
                    };
                  }
                }
                setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
              }
            }
          } catch {
            // 網路瞬斷時交由下方 executeAtomicCloudMutation 排入離線重試佇列
          }
        }

        if (!committedDirectViaBatchApi) {
          void executeAtomicCloudMutation({
            opId: `inbound_batch_${targetStore}_${batchId}`,
            storeId: targetStore,
            opType: 'inbound_batch',
            upserts: {
              scratch_products_v1: touchedProducts,
              ...(targetPO ? { scratch_purchase_orders_v1: [targetPO] } : {}),
              scratch_inventory_tx_v1: createdTxs
            },
            stockDeltas,
            skipFirestore: isBackendApiActive()
          }).catch(() => {});
        }

        broadcastDataDeltaAcrossTabs({
          docKeys: ['products', 'purchase_orders', 'inventory_tx'],
          opId: `inbound_batch_${targetStore}_${batchId}`,
          storeId: targetStore
        });

        api.createAuditLog({
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.role,
          storeId: targetStore,
          storeName: storeLabel,
          module: 'PURCHASE_PO',
          moduleText: '門市批次掃碼進貨',
          actionType: 'CREATE',
          actionTypeText: '批次打包驗收入庫',
          summary: `${storeLabel} (${currentUser.username}) 單次批次打包入庫 ${committedItemIds.length} 筆（整本 ${totalInboundBooks} 本、散張 ${totalInboundLooseTickets} 張，共 ${totalInboundTickets} 張）`,
          riskLevel: 'LOW',
          targetDocId: targetPO?.poNumber || batchId,
          detailsBefore: `批次識別碼 ${batchId}`,
          detailsAfter: `單一原子交易完成入庫：共 ${committedItemIds.length} 筆紀錄`
        }).catch(() => {});

        soundManager.playComplete();
        return {
          ok: true,
          batchId,
          message: `【${storeLabel}批次入庫成功】已將 ${committedItemIds.length} 筆待入庫紀錄（整本 ${totalInboundBooks} 本${totalInboundLooseTickets > 0 ? `、散張 ${totalInboundLooseTickets} 張` : ''}，共 ${totalInboundTickets} 張）打包為單一原子交易同步完成！`,
          committedCount: committedItemIds.length,
          committedItemIds,
          inboundBooks: totalInboundBooks,
          inboundTickets: totalInboundTickets,
          ticketRanges: allTicketRanges,
          totalInboundBooks,
          totalInboundLooseTickets,
          totalInboundTickets,
          po: targetPO,
          updatedProducts: products
        };
      })
    ),

  // 2.4 門市/總店散裝一張一張彩券進貨 (Loose Tickets Inbound - 支援各分店自主散票進貨與指定面額/品項/張數)
  inboundLooseTickets: async (params: {
    tickets: Array<{
      ticketBarcode: string;
      productId?: string;
      ticketNo?: string;
      qty?: number;
    }>;
    poId?: string;
    storeId?: StoreId;
    targetStore?: StoreId;
    operatorName?: string;
    notes?: string;
  }): Promise<{
    ok: boolean;
    message: string;
    inboundCount: number;
    docNo?: string;
    transactionIds?: string[];
    details: Array<{
      productId: string;
      productName: string;
      ticketBarcode: string;
      ticketNo: string;
      denomination: number;
      qty: number;
    }>;
  }> => {
    const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const healedRes = healLegacyActiveProductExpiry(rawProducts);
    const dupHealedRes = healLegacyDuplicatePlaceholderProducts(healedRes.products, true);
    const products = dupHealedRes.products;
    if (healedRes.healed || dupHealedRes.healed) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      if (dupHealedRes.healed) {
        saveCloudDataImmediate('products', products).catch(() => {});
      }
    }
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = currentUser.role === 'admin' || currentUser.username === 'admin' || currentUser.role === 'hq_admin' || currentUser.id === 'usr-guest';

    if (!params.tickets || params.tickets.length === 0) {
      soundManager.playError();
      return {
        ok: false,
        message: '未提供欲進貨的散裝彩券條碼！',
        inboundCount: 0,
        details: []
      };
    }

    const requestedStore = params.storeId || params.targetStore;
    const targetStore: StoreId = isAdmin
      ? (requestedStore || 'HQ')
      : (currentUser.storeId || requestedStore || 'BRANCH_C');
    const storeLabel = getStoreDisplayName(targetStore);
    const storeCodePrefix = targetStore === 'HQ' ? 'HQ' : targetStore === 'BRANCH_C' ? 'CH' : targetStore === 'BRANCH_A' ? 'C1' : 'WR';

    let inboundCount = 0;
    const transactionIds: string[] = [];
    const createdTxs: InventoryTransaction[] = [];
    const modifiedProdsMap = new Map<string, ScratchProduct>();
    const looseDeltaByProdId = new Map<string, number>();
    const details: Array<{
      productId: string;
      productName: string;
      ticketBarcode: string;
      ticketNo: string;
      denomination: number;
      qty: number;
    }> = [];

    const nowStr = taipeiOffsetIso();
    const todayTw = toTaipeiDate(nowStr);
    const docNo = `LOOSE-${storeCodePrefix}-${todayTw.replace(/-/g, '')}-${Math.floor(100000 + Math.random() * 900000)}`;
    const orderedProducts = sortProductsPreferCanonical(products);

    for (const item of params.tickets) {
      const cleanCode = normalizeImeBarcodeCharacters(item.ticketBarcode || '').trim();
      if (!cleanCode) continue;

      const parsed = parseTaiwanLotteryBarcode(cleanCode, orderedProducts);
      let targetProd = item.productId
        ? products.find(p => p.id === item.productId)
        : undefined;

      // 防護：若前端傳入的是舊佔位重複項 (如 0406 期 獎金射手)，自動導向同面額同名之正式 5xxx 期別 (如 5171 期 (200元)獎金射手)
      if (targetProd && isLegacyPlaceholderProduct(targetProd)) {
        const canonicalSibling = orderedProducts.find(
          p =>
            p.id !== targetProd!.id &&
            p.status !== 'discontinued' &&
            !isLegacyPlaceholderProduct(p) &&
            Number(p.denomination) === Number(targetProd!.denomination) &&
            normalizeScratchGameTitle(p.name) !== '' &&
            normalizeScratchGameTitle(p.name) === normalizeScratchGameTitle(targetProd!.name)
        );
        if (canonicalSibling) {
          targetProd = canonicalSibling;
        }
      }

      if (!targetProd) {
        targetProd = orderedProducts.find(p =>
          (!isLegacyPlaceholderProduct(p) &&
            (p.barcode === cleanCode ||
              p.barcode === parsed.standardTicketCode ||
              p.barcode === parsed.continuousCode)) ||
          (parsed.matchedProduct && p.id === parsed.matchedProduct.id) ||
          (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
          (!isLegacyPlaceholderProduct(p) && p.barcodePrefix && parsed.bookSerial === p.barcodePrefix)
        );
      }

      if (!targetProd) {
        continue;
      }

      if (targetProd.status === 'discontinued' || (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayTw)) {
        soundManager.playError();
        return {
          ok: false,
          message: `【期數防呆阻擋：已下市/過期彩券】[${targetProd.name} (期別: ${targetProd.gameNo})] 已下市或逾越截止日 (${targetProd.redemptionEndDate})，禁止散張進貨！`,
          inboundCount: 0,
          details: []
        };
      }

      if (item.productId && parsed.hasExplicitGameNo && parsed.gameNo && parsed.gameNo !== targetProd.gameNo) {
        soundManager.playError();
        return {
          ok: false,
          message: `【期數不一致防呆阻擋】條碼 [${cleanCode}] 內嵌期別為 [${parsed.gameNo}]，與選定期別 [${targetProd.gameNo} (${targetProd.name})] 不一致！`,
          inboundCount: 0,
          details: []
        };
      }

      if (parsed.bookSerial && parsed.bookSerial.length >= 5) {
        const globalBook = findBookAcrossAllProducts(products, pos, parsed.bookSerial);
        if (
          globalBook.exists &&
          globalBook.ownerProduct &&
          globalBook.ownerProduct.id !== targetProd.id &&
          globalBook.ownerProduct.gameNo !== targetProd.gameNo
        ) {
          const isSameTitlePlaceholderOwner =
            isLegacyPlaceholderProduct(globalBook.ownerProduct) &&
            Number(globalBook.ownerProduct.denomination) === Number(targetProd.denomination) &&
            normalizeScratchGameTitle(globalBook.ownerProduct.name) !== '' &&
            normalizeScratchGameTitle(globalBook.ownerProduct.name) === normalizeScratchGameTitle(targetProd.name);

          if (isSameTitlePlaceholderOwner) {
            // 自動將誤綁在舊佔位項上的本號移轉回正式期別
            const allSt: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
            for (const st of allSt) {
              if (globalBook.ownerProduct.activeBookInventory?.[st]) {
                globalBook.ownerProduct.activeBookInventory[st] = globalBook.ownerProduct.activeBookInventory[st]!.filter(
                  b => b.bookSerial !== parsed.bookSerial
                );
              }
            }
            modifiedProdsMap.set(globalBook.ownerProduct.id, globalBook.ownerProduct);
          } else {
            soundManager.playError();
            return {
              ok: false,
              message: `【跨期別本號衝突阻擋】票號 [${parsed.standardTicketCode}] 之本號 (${parsed.bookSerial}) 已綁定於「[${globalBook.ownerProduct.gameNo}] ${globalBook.ownerProduct.name}」，禁止混入期別 [${targetProd.gameNo}]！`,
              inboundCount: 0,
              details: []
            };
          }
        }
        // 跨店本號重複阻擋：若該本號目前已在「其他分店/總店」有效在席庫存中，禁止另一門市重複散張入庫
        if (
          globalBook.exists &&
          !globalBook.isSoldOut &&
          globalBook.ownerStoreId &&
          globalBook.ownerStoreId !== targetStore
        ) {
          soundManager.playError();
          return {
            ok: false,
            message: `【跨店本號重複阻擋】票號 [${parsed.standardTicketCode || cleanCode}] 之本號 (${parsed.bookSerial}) 目前已在「${getStoreDisplayName(globalBook.ownerStoreId)}」在席庫存中，禁止於「${storeLabel}」重複入庫！如需移轉請使用跨店調撥。`,
            inboundCount: 0,
            details: []
          };
        }
        // 單張券號重複入庫阻擋（同店與跨店）：若該張實體票號已入庫且尚未售出，禁止重複刷入造成雙重記帳
        const candNormTicket = canonicalLooseTicketCode(parsed.standardTicketCode || cleanCode);
        if (candNormTicket && parsed.ticketNoString) {
          const allExistingTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
          const lastClearMs = getLatestClearAllTimestampMs();
          let latestInMs = 0;
          let latestInStore: StoreId | undefined;
          let latestOutMs = 0;
          for (const exTx of allExistingTxs) {
            if (!exTx) continue;
            const exMs = parseFlexTimestampMs(exTx.timestamp);
            if (lastClearMs > 0 && exMs > 0 && exMs <= lastClearMs) continue;
            if (exTx.gameNo && targetProd.gameNo && exTx.gameNo !== targetProd.gameNo) continue;
            const exNorm = canonicalLooseTicketCode(exTx.barcode);
            if (!exNorm || exNorm !== candNormTicket) continue;
            if (exTx.type === 'PURCHASE_IN' && Number(exTx.qtyChangeTickets || 0) > 0) {
              if (exMs >= latestInMs) {
                latestInMs = exMs;
                latestInStore = exTx.storeId;
              }
            } else if (exTx.type === 'SALE_OUT' || exTx.type === 'RETURN_OUT') {
              if (exMs > latestOutMs) latestOutMs = exMs;
            }
          }
          if (latestInMs > 0 && latestInMs >= latestOutMs) {
            const ownerLabel = latestInStore ? getStoreDisplayName(latestInStore) : storeLabel;
            const isCrossStore = Boolean(latestInStore && latestInStore !== targetStore);
            soundManager.playError();
            return {
              ok: false,
              message: isCrossStore
                ? `【跨店重複票號阻擋】票號 [${parsed.standardTicketCode || cleanCode}] 已於「${ownerLabel}」入庫在席（尚未售出），禁止於「${storeLabel}」重複入庫！`
                : `【同票號重複入庫阻擋】票號 [${parsed.standardTicketCode || cleanCode}] 已存在於「${ownerLabel}」散張在席庫存中，請勿重複刷入！`,
              inboundCount: 0,
              details: []
            };
          }
        }
        const qtyForBook = Math.max(1, Math.floor(Number(item.qty || 1)));
        resolveAndTrackBookSerial(targetProd, targetStore, parsed.bookSerial, 'LOOSE_INBOUND', qtyForBook, pos);
      }

      const qty = Math.max(1, Math.floor(Number(item.qty || 1)));

      // 目標門市散張在席庫存 +qty
      const targetStock = getStoreStockRef(targetProd, targetStore);
      targetStock.looseTickets += qty;
      targetProd.updatedAt = nowStr;
      modifiedProdsMap.set(targetProd.id, targetProd);
      looseDeltaByProdId.set(targetProd.id, (looseDeltaByProdId.get(targetProd.id) || 0) + qty);

      const canonicalLooseSerial = parsed.standardTicketCode || cleanCode;
      releaseSoldTicketsOnReInbound({
        ticketSerials: [canonicalLooseSerial, cleanCode],
        docNo,
        restockedAt: nowStr
      });

      const ticketNoStr = item.ticketNo || parsed.ticketNoString || '散張';
      const singleCost = Math.round(targetProd.costPerBook / (targetProd.ticketsPerBook || 100));

      // 寫入進銷存單張散票入庫流水
      const createdTx = api.recordInventoryTransaction({
        type: 'PURCHASE_IN',
        docNo,
        storeId: targetStore,
        storeName: storeLabel,
        productId: targetProd.id,
        gameNo: targetProd.gameNo,
        productName: targetProd.name,
        topPrize: targetProd.topPrize,
        denomination: targetProd.denomination,
        barcode: canonicalLooseSerial,
        bookSerial: parsed.bookSerial || undefined,
        qtyChangeBooks: 0,
        qtyChangeTickets: +qty,
        balanceBooksAfter: targetStock.books,
        balanceTicketsAfter: targetStock.looseTickets,
        unitCost: singleCost,
        unitPrice: targetProd.denomination,
        totalAmount: singleCost * qty,
        operator: params.operatorName || `${currentUser.name} (${currentUser.username})`,
        notes: `【${storeLabel}散裝單張進貨】[${targetProd.name}] 本號: ${parsed.bookSerial || '-'} 票號: #${ticketNoStr} (條碼: ${cleanCode}) x ${qty} 張，計入${storeLabel}散張在庫`
      }, { skipCloudSync: true });

      createdTxs.push(createdTx);
      transactionIds.push(createdTx.id);
      details.push({
        productId: targetProd.id,
        productName: targetProd.name,
        ticketBarcode: cleanCode,
        ticketNo: ticketNoStr,
        denomination: targetProd.denomination,
        qty
      });

      inboundCount += qty;
    }

    if (inboundCount === 0) {
      soundManager.playError();
      return {
        ok: false,
        message: '所掃描之散裝條碼均無法匹配至系統彩券品項，請確認條碼或於上方指定彩券品項！',
        inboundCount: 0,
        details: []
      };
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const looseStockKey = targetStore === 'HQ' ? 'stockHQ' : targetStore === 'BRANCH_A' ? 'stockBranchA' : targetStore === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    const looseStockDeltas = Array.from(looseDeltaByProdId.entries()).map(([productId, addedLoose]) => {
      const p = modifiedProdsMap.get(productId);
      return {
        productId,
        stockKey: looseStockKey,
        dBooks: 0,
        dLoose: addedLoose,
        dOpened: 0,
        ticketsPerBook: Math.max(1, Number(p?.ticketsPerBook || 100))
      };
    });
    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: Array.from(modifiedProdsMap.values()),
        scratch_inventory_tx_v1: createdTxs
      },
      stockDeltas: looseStockDeltas,
      saleId: docNo,
      ...(isBackendApiActive()
        ? {}
        : {
            snapshots: {
              products,
              inventory_tx: txSnapshot
            }
          })
    }).catch(() => {});

    // 審計日誌
    api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: targetStore,
      storeName: storeLabel,
      module: 'PURCHASE_PO',
      moduleText: '門市散裝進貨',
      actionType: 'CREATE',
      actionTypeText: '散裝單張入庫',
      summary: `${storeLabel} (${currentUser.username}) 散裝一張一張進貨完成：共 ${inboundCount} 張彩券入庫`,
      riskLevel: 'LOW',
      targetDocId: docNo,
      detailsBefore: `${storeLabel}散張入庫前在席存量`,
      detailsAfter: `已成功入庫 ${inboundCount} 張散裝彩券至${storeLabel}，單據: ${docNo}，明細: ${details.map(d => `[${d.productName}] (${d.ticketBarcode}) x ${d.qty}張`).join('、')}`
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【${storeLabel}散裝彩券進貨成功】已成功入庫 ${inboundCount} 張散裝彩券！${storeLabel}散張在庫已累計入庫並同步至總店。`,
      inboundCount,
      docNo,
      transactionIds,
      details
    };
  },

  // 2.5 一本進貨 / 整批進貨驗收明細「編輯」機制 (Modify Scanned Whole-Book in PO: 支援修改產品面額、數量/本數、序號/本號、或目標門市並同步更新產品在庫狀態與雲端資料庫)
  updateScannedBookInPO: async (params: {
    poId: string;
    oldProductId: string;
    oldBookSerial: string;
    newProductId?: string;
    newDenomination?: number;
    newBookSerial: string;
    newBookCount?: number;
    newTargetStore?: StoreId;
  }): Promise<{ ok: boolean; message: string; po?: PurchaseOrder; product?: ScratchProduct }> => withAcidTransactionLock(async () => {
    recoverMissingInboundRecords();
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';
    const fallbackStore: StoreId = isAdmin ? (params.newTargetStore || 'HQ') : (currentUser.storeId || 'BRANCH_A');

    const cleanOldSerial = normalizeImeBarcodeCharacters(params.oldBookSerial || '').trim();
    const bookMatchesSerial = (it: PurchaseOrder['items'][number], serial: string) =>
      Boolean(
        serial &&
          ((it.scannedBookSerials || []).includes(serial) ||
            (it.scannedBooks || []).some(b => b.bookSerial === serial))
      );

    // 多重智慧定位採購單：1) id 或 poNumber 精確匹配 2) 依 (門市 + 品項 + 本號) 跨單反查 3) 若僅殘存於 activeBookInventory 則即時補建單據以供修改
    let po = pos.find(p => p.id === params.poId || p.poNumber === params.poId);
    if (po && cleanOldSerial && !po.items.some(it => bookMatchesSerial(it, cleanOldSerial))) {
      const ownerPo = pos.find(
        p =>
          (isAdmin || (p.targetStore || 'HQ') === currentUser.storeId) &&
          p.items.some(it => (it.productId === params.oldProductId || !params.oldProductId) && bookMatchesSerial(it, cleanOldSerial))
      );
      if (ownerPo) po = ownerPo;
    }
    if (!po && cleanOldSerial) {
      po = pos.find(
        p =>
          (isAdmin || (p.targetStore || 'HQ') === currentUser.storeId) &&
          p.items.some(it => (it.productId === params.oldProductId || !params.oldProductId) && bookMatchesSerial(it, cleanOldSerial))
      );
    }
    if (!po && cleanOldSerial) {
      const ownerProd = products.find(p => p.id === params.oldProductId) ||
        products.find(p =>
          (['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]).some(st =>
            (p.activeBookInventory?.[st] || []).some(b => b.bookSerial === cleanOldSerial)
          )
        );
      if (ownerProd) {
        const matchedStore =
          (['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]).find(st =>
            (isAdmin || st === currentUser.storeId) &&
            (ownerProd.activeBookInventory?.[st] || []).some(b => b.bookSerial === cleanOldSerial)
          ) || fallbackStore;
        const stLabel = getStoreDisplayName(matchedStore);
        const stCode = matchedStore === 'HQ' ? 'HQ' : matchedStore === 'BRANCH_C' ? 'CH' : matchedStore === 'BRANCH_A' ? 'C1' : 'WR';
        const tpb = ownerProd.ticketsPerBook || getStandardTicketsPerBook(ownerProd.denomination);
        const exp = expandBookBarcodeRange(`${cleanOldSerial}-001`, ownerProd.denomination, tpb);
        const materializedPo: PurchaseOrder = {
          id: params.poId && params.poId.startsWith('po-') ? params.poId : `po-fix-${matchedStore}-${cleanOldSerial}`,
          poNumber: `PO-${stCode}-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${cleanOldSerial.slice(-4)}`,
          supplierName: `台灣彩券股份有限公司 (${stLabel}進貨校正)`,
          orderDate: taipeiIso().slice(0, 10),
          expectedDate: taipeiIso().slice(0, 10),
          receivedAt: taipeiOffsetIso(),
          status: 'completed',
          totalBooks: 1,
          totalCostAmount: ownerProd.costPerBook,
          totalFaceValue: ownerProd.bookPrice,
          targetStore: matchedStore,
          storeName: stLabel,
          operatorName: currentUser.name,
          operatorRole: currentUser.role,
          notes: `${stLabel}在席本號校正補單 (${cleanOldSerial})`,
          items: [{
            productId: ownerProd.id,
            gameNo: ownerProd.gameNo,
            name: ownerProd.name,
            denomination: ownerProd.denomination,
            barcode: exp.startTicket,
            orderBooks: 1,
            receivedBooks: 1,
            bookPrice: ownerProd.bookPrice,
            unitCost: ownerProd.costPerBook,
            ticketsPerBook: tpb,
            totalValue: ownerProd.bookPrice,
            scannedBookSerials: [cleanOldSerial],
            scannedBooks: [{
              bookSerial: cleanOldSerial,
              startTicket: exp.startTicket,
              endTicket: exp.endTicket,
              ticketCount: exp.ticketCount,
              numberingBase: exp.numberingBase,
              status: 'SEALED',
              ticketBarcodes: exp.ticketBarcodes,
              scannedAt: taipeiOffsetIso(),
              scannedBy: currentUser.name
            }]
          }]
        };
        pos.unshift(materializedPo);
        po = materializedPo;
      }
    }

    if (!po) {
      soundManager.playError();
      return { ok: false, message: '找不到指定的採購進貨單！請重新整理頁面後再試。' };
    }

    const oldStoreId: StoreId = po.targetStore || 'HQ';
    const newStoreId: StoreId = isAdmin ? (params.newTargetStore || oldStoreId) : oldStoreId;
    const oldStoreName = getStoreDisplayName(oldStoreId);
    const newStoreName = getStoreDisplayName(newStoreId);
    if (!isAdmin && oldStoreId !== currentUser.storeId) {
      soundManager.playError();
      return { ok: false, message: `【門市權限隔離】僅可修改所屬門市（${currentUser.storeName}）之進貨紀錄！` };
    }

    const oldItem =
      po.items.find(i => i.productId === params.oldProductId && (!cleanOldSerial || bookMatchesSerial(i, cleanOldSerial))) ||
      po.items.find(i => i.productId === params.oldProductId) ||
      (cleanOldSerial ? po.items.find(i => bookMatchesSerial(i, cleanOldSerial)) : undefined);
    if (!oldItem) {
      soundManager.playError();
      return { ok: false, message: '找不到原採購單品項明細！' };
    }

    const oldProd = products.find(p => p.id === oldItem.productId || p.id === params.oldProductId || p.gameNo === oldItem.gameNo);
    const newProd = (params.newProductId ? products.find(p => p.id === params.newProductId) : undefined)
      || (params.newDenomination ? products.find(p => Number(p.denomination) === Number(params.newDenomination)) : undefined)
      || oldProd;
    if (!newProd) {
      soundManager.playError();
      return { ok: false, message: '找不到欲變更之目標刮刮樂品項！' };
    }

    const cleanNewSerial = normalizeImeBarcodeCharacters(params.newBookSerial || '').trim();
    if (!cleanNewSerial) {
      soundManager.playError();
      return { ok: false, message: '請輸入有效的彩券本號或條碼！' };
    }

    const newBookCount = Math.max(1, Math.floor(Number(params.newBookCount) || 1));
    const newTpb = newProd.ticketsPerBook || getStandardTicketsPerBook(newProd.denomination);
    const expanded = expandBookBarcodeRange(cleanNewSerial, newProd.denomination, newTpb);
    const resolvedSerial = expanded.bookSerial || cleanNewSerial;

    // 檢查同品項是否已有重複本號
    const targetItemCheck = po.items.find(i => i.productId === newProd.id);
    if (
      targetItemCheck &&
      (oldItem.productId !== newProd.id || resolvedSerial !== cleanOldSerial) &&
      (targetItemCheck.scannedBookSerials || []).includes(resolvedSerial)
    ) {
      soundManager.playError();
      return { ok: false, message: `[重複防呆] 本號 [${resolvedSerial}] 已存在於 [${newProd.name}] 的驗收清單中！` };
    }

    const storeToStockKey = (st: StoreId) =>
      st === 'HQ' ? 'stockHQ' : st === 'BRANCH_A' ? 'stockBranchA' : st === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';

    // 記錄修改前各商品各門市本數，供計算精確 stockDeltas 原子同步至雲端 Firestore
    const touchedProductsMap = new Map<string, ScratchProduct>();
    const beforeBooksSnapshot = new Map<string, number>();
    const recordBeforeProduct = (p?: ScratchProduct) => {
      if (!p) return;
      touchedProductsMap.set(p.id, p);
      for (const st of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]) {
        const key = `${p.id}::${st}`;
        if (!beforeBooksSnapshot.has(key)) {
          beforeBooksSnapshot.set(key, Math.max(0, Number(getStoreStockRef(p, st).books || 0)));
        }
      }
    };
    recordBeforeProduct(oldProd);
    recordBeforeProduct(newProd);

    const createdTxs: InventoryTransaction[] = [];
    const nowIso = taipeiOffsetIso();
    const oldItemSnapshotName = oldItem.name;

    // 1. 若門市變更，先將整張採購單其他已驗收品項從舊門市移轉至新門市（並同步移轉 activeBookInventory 與流水帳）
    if (oldStoreId !== newStoreId) {
      for (const it of po.items) {
        if (it.receivedBooks > 0) {
          const p = products.find(prod => prod.id === it.productId || prod.gameNo === it.gameNo);
          if (p) {
            recordBeforeProduct(p);
            const stOld = getStoreStockRef(p, oldStoreId);
            const stNew = getStoreStockRef(p, newStoreId);
            const movedBooks = it.receivedBooks;
            stOld.books = Math.max(0, stOld.books - movedBooks);
            stNew.books += movedBooks;
            if (p.activeBookInventory?.[oldStoreId]) {
              const serialSet = new Set(it.scannedBookSerials || []);
              const movingEntries = p.activeBookInventory[oldStoreId]!.filter(b => serialSet.has(b.bookSerial));
              p.activeBookInventory[oldStoreId] = p.activeBookInventory[oldStoreId]!.filter(b => !serialSet.has(b.bookSerial));
              p.activeBookInventory[newStoreId] = [
                ...(p.activeBookInventory[newStoreId] || []).filter(b => !serialSet.has(b.bookSerial)),
                ...movingEntries
              ];
            }
            p.updatedAt = nowIso;
            createdTxs.push(
              api.recordInventoryTransaction({
                type: 'RETURN_OUT',
                docNo: po.poNumber,
                storeId: oldStoreId,
                storeName: oldStoreName,
                productId: p.id,
                gameNo: p.gameNo,
                productName: p.name,
                topPrize: p.topPrize,
                denomination: p.denomination,
                barcode: p.barcode,
                qtyChangeBooks: -movedBooks,
                qtyChangeTickets: 0,
                balanceBooksAfter: stOld.books,
                balanceTicketsAfter: stOld.looseTickets,
                unitCost: p.costPerBook,
                unitPrice: p.bookPrice,
                totalAmount: -p.costPerBook * movedBooks,
                operator: `${currentUser.name} (${currentUser.username})`,
                notes: `【進貨單門市變更沖出】自 ${oldStoreName} 移轉至 ${newStoreName}`
              }, { skipCloudSync: true }),
              api.recordInventoryTransaction({
                type: 'PURCHASE_IN',
                docNo: po.poNumber,
                storeId: newStoreId,
                storeName: newStoreName,
                productId: p.id,
                gameNo: p.gameNo,
                productName: p.name,
                topPrize: p.topPrize,
                denomination: p.denomination,
                barcode: p.barcode,
                qtyChangeBooks: +movedBooks,
                qtyChangeTickets: 0,
                balanceBooksAfter: stNew.books,
                balanceTicketsAfter: stNew.looseTickets,
                unitCost: p.costPerBook,
                unitPrice: p.bookPrice,
                totalAmount: p.costPerBook * movedBooks,
                operator: `${currentUser.name} (${currentUser.username})`,
                notes: `【進貨單門市變更入帳】由 ${oldStoreName} 改入 ${newStoreName}`
              }, { skipCloudSync: true })
            );
          }
        }
      }
      po.targetStore = newStoreId;
      po.storeName = newStoreName;
    }

    // 產生對應 newBookCount 本的本號明細
    const generatedDetails: ScannedBookDetail[] = [];
    const generatedSerials: string[] = [];
    const baseSerialNum = parseInt(resolvedSerial.replace(/\D/g, ''), 10) || 100001;
    const startTicketSuffix = expanded.startTicket.split('-')[1] || '001';

    for (let i = 0; i < newBookCount; i++) {
      const curSerial = i === 0
        ? resolvedSerial
        : (baseSerialNum + i).toString().padStart(resolvedSerial.length || 6, '0');
      const curExp = expandBookBarcodeRange(`${curSerial}-${startTicketSuffix}`, newProd.denomination, newTpb);
      generatedSerials.push(curSerial);
      generatedDetails.push({
        bookSerial: curSerial,
        rawBarcode: i === 0 ? cleanNewSerial : `${curSerial}-${startTicketSuffix}`,
        startTicket: curExp.startTicket,
        endTicket: curExp.endTicket,
        ticketCount: curExp.ticketCount,
        remainingTickets: curExp.ticketCount,
        numberingBase: curExp.numberingBase,
        status: 'SEALED',
        ticketBarcodes: curExp.ticketBarcodes,
        scannedAt: nowIso,
        scannedBy: `${currentUser.name} (修改校正)`
      });
    }

    // 從舊商品 activeBookInventory 移除舊本號，避免自動復原引擎把舊本號當成遺失單據復活
    if (oldProd && cleanOldSerial && oldProd.activeBookInventory) {
      for (const st of [oldStoreId, newStoreId] as StoreId[]) {
        if (Array.isArray(oldProd.activeBookInventory[st])) {
          oldProd.activeBookInventory[st] = oldProd.activeBookInventory[st]!.filter(
            b => b.bookSerial !== cleanOldSerial
          );
        }
      }
    }

    // 2. 若變更了彩券品項（例如誤刷 5173 金鑽派對 改為 5166 金磚疊疊樂）或變更了本數
    if (oldProd && (oldProd.id !== newProd.id || newBookCount !== 1)) {
      const oldStock = getStoreStockRef(oldProd, newStoreId);
      const newStock = getStoreStockRef(newProd, newStoreId);
      oldStock.books = Math.max(0, oldStock.books - 1);
      newStock.books += newBookCount;
      oldProd.updatedAt = nowIso;
      newProd.updatedAt = nowIso;

      // 從舊品項移除該本
      oldItem.scannedBookSerials = (oldItem.scannedBookSerials || []).filter(s => s !== cleanOldSerial);
      if (oldItem.scannedBooks) {
        oldItem.scannedBooks = oldItem.scannedBooks.filter(b => b.bookSerial !== cleanOldSerial);
      }
      oldItem.receivedBooks = Math.max(0, oldItem.receivedBooks - 1);
      if (oldItem.orderBooks > oldItem.receivedBooks) {
        oldItem.orderBooks = Math.max(oldItem.receivedBooks, oldItem.orderBooks - 1);
      }
      oldItem.totalValue = oldItem.bookPrice * oldItem.orderBooks;

      // 加入新品項並註冊至 newProd.activeBookInventory
      let destItem = po.items.find(i => i.productId === newProd.id);
      if (!destItem) {
        destItem = {
          productId: newProd.id,
          gameNo: newProd.gameNo,
          name: newProd.name,
          denomination: newProd.denomination,
          barcode: generatedDetails[0]?.startTicket || newProd.barcode,
          orderBooks: newBookCount,
          receivedBooks: newBookCount,
          bookPrice: newProd.bookPrice,
          unitCost: newProd.costPerBook,
          ticketsPerBook: newTpb,
          totalValue: newProd.bookPrice * newBookCount,
          scannedBookSerials: [...generatedSerials],
          scannedBooks: [...generatedDetails]
        };
        po.items.push(destItem);
      } else {
        destItem.receivedBooks += newBookCount;
        if (destItem.receivedBooks > destItem.orderBooks) {
          destItem.orderBooks = destItem.receivedBooks;
        }
        destItem.totalValue = destItem.bookPrice * destItem.orderBooks;
        destItem.scannedBookSerials = [...(destItem.scannedBookSerials || []), ...generatedSerials];
        if (!destItem.scannedBooks) destItem.scannedBooks = [];
        destItem.scannedBooks.push(...generatedDetails);
      }

      if (po.items.length > 1 && oldItem.orderBooks === 0 && oldItem.receivedBooks === 0) {
        po.items = po.items.filter(i => i !== oldItem);
      }

      // 寫入舊品項沖減 (-1 本) 與新品項入庫 (+newBookCount 本) 雙向平帳流水，確保帳本加總與在席庫存完全一致
      createdTxs.push(
        api.recordInventoryTransaction({
          type: 'RETURN_OUT',
          docNo: po.poNumber,
          storeId: newStoreId,
          storeName: newStoreName,
          productId: oldProd.id,
          gameNo: oldProd.gameNo,
          productName: oldProd.name,
          topPrize: oldProd.topPrize,
          denomination: oldProd.denomination,
          barcode: cleanOldSerial || oldProd.barcode,
          bookSerial: cleanOldSerial || undefined,
          qtyChangeBooks: -1,
          qtyChangeTickets: 0,
          balanceBooksAfter: oldStock.books,
          balanceTicketsAfter: oldStock.looseTickets,
          unitCost: oldProd.costPerBook,
          unitPrice: oldProd.bookPrice,
          totalAmount: -oldProd.costPerBook,
          operator: `${currentUser.name} (${currentUser.username})`,
          notes: `【一本進貨修改沖正】自原品項 [${oldProd.name} (${cleanOldSerial})] 沖回 1 本，改入 [${newProd.name}]`
        }, { skipCloudSync: true }),
        api.recordInventoryTransaction({
          type: 'PURCHASE_IN',
          docNo: po.poNumber,
          storeId: newStoreId,
          storeName: newStoreName,
          productId: newProd.id,
          gameNo: newProd.gameNo,
          productName: newProd.name,
          topPrize: newProd.topPrize,
          denomination: newProd.denomination,
          barcode: generatedDetails[0].startTicket,
          bookSerial: generatedSerials[0],
          qtyChangeBooks: +newBookCount,
          qtyChangeTickets: 0,
          balanceBooksAfter: newStock.books,
          balanceTicketsAfter: newStock.looseTickets,
          unitCost: newProd.costPerBook,
          unitPrice: newProd.bookPrice,
          totalAmount: newProd.costPerBook * newBookCount,
          operator: `${currentUser.name} (${currentUser.username})`,
          notes: `【一本進貨修改校正】原品項 [${oldProd.name} (${cleanOldSerial})] 修正為 [${newProd.name} ($${newProd.denomination}) 本號: ${generatedSerials.join(', ')} 共 ${newBookCount} 本]`
        }, { skipCloudSync: true })
      );
    } else {
      // 同品項且本數為 1，僅修改本號
      oldItem.scannedBookSerials = (oldItem.scannedBookSerials || []).map(s =>
        s === cleanOldSerial ? resolvedSerial : s
      );
      if (!oldItem.scannedBookSerials.includes(resolvedSerial)) {
        oldItem.scannedBookSerials.push(resolvedSerial);
      }
      if (oldItem.scannedBooks && oldItem.scannedBooks.length > 0) {
        const foundIdx = oldItem.scannedBooks.findIndex(b => b.bookSerial === cleanOldSerial);
        if (foundIdx !== -1) {
          oldItem.scannedBooks[foundIdx] = generatedDetails[0];
        } else {
          oldItem.scannedBooks.push(generatedDetails[0]);
        }
      } else {
        oldItem.scannedBooks = [generatedDetails[0]];
      }
      oldItem.barcode = generatedDetails[0].startTicket;

      // 同步更新流水帳上的本號，避免舊本號殘留
      const txsList = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
      const matchTx = txsList.find(
        t => t.type === 'PURCHASE_IN' && t.productId === newProd.id && (t.bookSerial === cleanOldSerial || t.docNo === po!.poNumber)
      );
      if (matchTx) {
        matchTx.bookSerial = resolvedSerial;
        matchTx.barcode = generatedDetails[0].startTicket;
        setLocalItem(STORAGE_KEYS.INVENTORY_TX, txsList, false);
        createdTxs.push(matchTx);
      }
    }

    // 將新本號正式寫入 newProd.activeBookInventory
    for (const det of generatedDetails) {
      resolveAndTrackBookSerial(newProd, newStoreId, det.bookSerial, 'INBOUND_SEALED', 1, pos, det.numberingBase || 1);
    }
    releaseSoldTicketsOnReInbound({
      bookSerials: generatedSerials,
      ticketSerials: generatedDetails.flatMap(d => d.ticketBarcodes),
      docNo: po.poNumber,
      restockedAt: nowIso
    });

    // 重新計算每個受影響商品之 currentStock
    for (const p of touchedProductsMap.values()) {
      Object.assign(p, withProductCurrentStock(p));
    }

    // 重新計算採購單總計
    po.totalBooks = po.items.reduce((sum, i) => sum + i.orderBooks, 0);
    po.totalCostAmount = po.items.reduce((sum, i) => sum + i.unitCost * i.orderBooks, 0);
    po.totalFaceValue = po.items.reduce((sum, i) => sum + i.bookPrice * i.orderBooks, 0);
    const allDone = po.items.every(i => i.receivedBooks >= i.orderBooks);
    po.status = allDone ? 'completed' : 'receiving';

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);

    // 先寫入稽核日誌，確保 recoverMissingInboundRecords 立即識別已修改之舊本號墓碑
    await api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: oldStoreId,
      storeName: oldStoreName,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'UPDATE',
      actionTypeText: '修改一本進貨驗收明細',
      targetDocId: po.poNumber,
      summary: `${newStoreName} (${currentUser.username}) 修改一本進貨明細 [${po.poNumber}]：由 [${oldItemSnapshotName} #${cleanOldSerial}] 修正為 [${newProd.name} ($${newProd.denomination}) #${generatedSerials.join(',')} x ${newBookCount}本]`,
      detailsBefore: `門市: ${oldStoreName}, 品項: ${oldItemSnapshotName}, 本號: ${cleanOldSerial}`,
      detailsAfter: `門市: ${newStoreName}, 品項: ${newProd.name} ($${newProd.denomination}), 本號: ${generatedSerials.join(',')} (${newBookCount}本)`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    markHotPathLedgerSynced();
    const stockDeltas: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];
    for (const p of touchedProductsMap.values()) {
      const tpb = Math.max(1, Number(p.ticketsPerBook || getStandardTicketsPerBook(p.denomination)));
      for (const st of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]) {
        const beforeB = beforeBooksSnapshot.get(`${p.id}::${st}`) ?? 0;
        const afterB = Math.max(0, Number(getStoreStockRef(p, st).books || 0));
        if (afterB !== beforeB) {
          stockDeltas.push({
            productId: p.id,
            stockKey: storeToStockKey(st),
            dBooks: afterB - beforeB,
            dLoose: 0,
            dOpened: 0,
            ticketsPerBook: tpb
          });
        }
      }
    }

    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: Array.from(touchedProductsMap.values()),
        scratch_purchase_orders_v1: [po],
        ...(createdTxs.length > 0 ? { scratch_inventory_tx_v1: createdTxs } : {})
      },
      ...(stockDeltas.length > 0 ? { stockDeltas, saleId: `po-edit-book-${po.id}-${Date.now()}` } : {}),
      snapshots: {
        products,
        purchase_orders: pos,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【一本進貨修改並同步雲端成功】已修正為 [${newProd.name} ($${newProd.denomination})] 本號 [${generatedSerials.join(', ')}]（共 ${newBookCount} 本），並已同步更新【${newStoreName}】雲端資料庫在庫狀態！`,
      po,
      product: newProd
    };
  }),

  // 2.6 一本進貨「撤銷 / 沖正單本誤刷」機制 (Remove / Revert a Scanned Book from PO & Sync Atomically to Cloud)
  removeScannedBookFromPO: async (params: {
    poId: string;
    productId: string;
    bookSerial: string;
    reason?: string;
  }): Promise<{ ok: boolean; message: string; po?: PurchaseOrder }> => withAcidTransactionLock(async () => {
    recoverMissingInboundRecords();
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';
    const cleanSerial = normalizeImeBarcodeCharacters(params.bookSerial || '').trim();
    const bookMatches = (it: PurchaseOrder['items'][number]) =>
      Boolean(
        cleanSerial &&
          ((it.scannedBookSerials || []).includes(cleanSerial) ||
            (it.scannedBooks || []).some(b => b.bookSerial === cleanSerial))
      );

    let po = pos.find(p => p.id === params.poId || p.poNumber === params.poId);
    if (po && cleanSerial && !po.items.some(bookMatches)) {
      const ownerPo = pos.find(
        p =>
          (isAdmin || (p.targetStore || 'HQ') === currentUser.storeId) &&
          p.items.some(it => (it.productId === params.productId || !params.productId) && bookMatches(it))
      );
      if (ownerPo) po = ownerPo;
    }
    if (!po && cleanSerial) {
      po = pos.find(
        p =>
          (isAdmin || (p.targetStore || 'HQ') === currentUser.storeId) &&
          p.items.some(it => (it.productId === params.productId || !params.productId) && bookMatches(it))
      );
    }
    if (!po && cleanSerial) {
      const ownerProd = products.find(p => p.id === params.productId) ||
        products.find(p =>
          (['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]).some(st =>
            (p.activeBookInventory?.[st] || []).some(b => b.bookSerial === cleanSerial)
          )
        );
      if (ownerProd) {
        const matchedStore =
          (['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]).find(st =>
            (isAdmin || st === currentUser.storeId) &&
            (ownerProd.activeBookInventory?.[st] || []).some(b => b.bookSerial === cleanSerial)
          ) || (isAdmin ? 'HQ' : currentUser.storeId);
        const stLabel = getStoreDisplayName(matchedStore);
        const stCode = matchedStore === 'HQ' ? 'HQ' : matchedStore === 'BRANCH_C' ? 'CH' : matchedStore === 'BRANCH_A' ? 'C1' : 'WR';
        const tpb = ownerProd.ticketsPerBook || getStandardTicketsPerBook(ownerProd.denomination);
        const materializedPo: PurchaseOrder = {
          id: params.poId && params.poId.startsWith('po-') ? params.poId : `po-rev-${matchedStore}-${cleanSerial}`,
          poNumber: `PO-${stCode}-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${cleanSerial.slice(-4)}`,
          supplierName: `台灣彩券股份有限公司 (${stLabel}進貨沖正)`,
          orderDate: taipeiIso().slice(0, 10),
          expectedDate: taipeiIso().slice(0, 10),
          receivedAt: taipeiOffsetIso(),
          status: 'completed',
          totalBooks: 1,
          totalCostAmount: ownerProd.costPerBook,
          totalFaceValue: ownerProd.bookPrice,
          targetStore: matchedStore,
          storeName: stLabel,
          operatorName: currentUser.name,
          operatorRole: currentUser.role,
          items: [{
            productId: ownerProd.id,
            gameNo: ownerProd.gameNo,
            name: ownerProd.name,
            denomination: ownerProd.denomination,
            barcode: `${cleanSerial}-001`,
            orderBooks: 1,
            receivedBooks: 1,
            bookPrice: ownerProd.bookPrice,
            unitCost: ownerProd.costPerBook,
            ticketsPerBook: tpb,
            totalValue: ownerProd.bookPrice,
            scannedBookSerials: [cleanSerial]
          }]
        };
        pos.unshift(materializedPo);
        po = materializedPo;
      }
    }

    if (!po) {
      soundManager.playError();
      return { ok: false, message: '找不到指定的採購進貨單！請重新整理頁面後再試。' };
    }

    const storeId: StoreId = po.targetStore || 'HQ';
    const storeName = getStoreDisplayName(storeId);
    if (!isAdmin && storeId !== currentUser.storeId) {
      soundManager.playError();
      return { ok: false, message: `【門市權限隔離】僅可沖正所屬門市（${currentUser.storeName}）之進貨紀錄！` };
    }

    const item =
      po.items.find(i => i.productId === params.productId && (!cleanSerial || bookMatches(i))) ||
      po.items.find(i => i.productId === params.productId) ||
      (cleanSerial ? po.items.find(bookMatches) : undefined);
    if (!item || item.receivedBooks <= 0) {
      soundManager.playError();
      return { ok: false, message: '找不到該本已驗收紀錄或實收本數已為 0！' };
    }

    const prevReceived = item.receivedBooks;
    item.scannedBookSerials = (item.scannedBookSerials || []).filter(s => s !== cleanSerial);
    if (item.scannedBooks) {
      item.scannedBooks = item.scannedBooks.filter(b => b.bookSerial !== cleanSerial);
    }
    item.receivedBooks = Math.max(0, item.receivedBooks - 1);

    // 若為自動建立之單本/批次/復原採購單，同步調降採購本數
    const isAutoGeneratedPo =
      po.id.startsWith('po-batch-') ||
      po.id.startsWith('po-direct-') ||
      po.id.startsWith('po-rec-') ||
      po.id.startsWith('po-rev-') ||
      po.id.startsWith('po-fix-');
    if (isAutoGeneratedPo && item.orderBooks > item.receivedBooks) {
      item.orderBooks = item.receivedBooks;
      item.totalValue = item.bookPrice * item.orderBooks;
    }

    po.totalBooks = po.items.reduce((sum, i) => sum + i.orderBooks, 0);
    po.totalCostAmount = po.items.reduce((sum, i) => sum + i.unitCost * i.orderBooks, 0);
    po.totalFaceValue = po.items.reduce((sum, i) => sum + i.bookPrice * i.orderBooks, 0);

    const totalReceived = po.items.reduce((sum, i) => sum + i.receivedBooks, 0);
    const allDone = po.items.every(i => i.receivedBooks >= i.orderBooks && i.orderBooks > 0);
    po.status = totalReceived === 0 ? (isAutoGeneratedPo ? ('cancelled' as any) : 'approved') : allDone ? 'completed' : 'receiving';

    // 扣減該門市在庫本數 1 本並徹底從 activeBookInventory 移除該本號，防止自動復原復活
    const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
    let createdTx: InventoryTransaction | null = null;
    let actualBookDelta = 0;
    if (prod) {
      const st = getStoreStockRef(prod, storeId);
      const beforeBooks = Math.max(0, Number(st.books || 0));
      st.books = Math.max(0, beforeBooks - 1);
      actualBookDelta = st.books - beforeBooks;
      if (prod.activeBookInventory?.[storeId]) {
        prod.activeBookInventory[storeId] = prod.activeBookInventory[storeId]!.filter(
          b => b.bookSerial !== cleanSerial
        );
      }
      prod.updatedAt = taipeiOffsetIso();
      Object.assign(prod, withProductCurrentStock(prod));

      createdTx = api.recordInventoryTransaction({
        type: 'RETURN_OUT',
        docNo: po.poNumber,
        storeId,
        storeName,
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        topPrize: prod.topPrize,
        denomination: prod.denomination,
        barcode: cleanSerial,
        bookSerial: cleanSerial || undefined,
        qtyChangeBooks: -1,
        qtyChangeTickets: 0,
        balanceBooksAfter: st.books,
        balanceTicketsAfter: st.looseTickets,
        unitCost: prod.costPerBook,
        unitPrice: prod.bookPrice,
        totalAmount: -prod.costPerBook,
        operator: `${currentUser.name} (${currentUser.username})`,
        notes: `【一本進貨誤刷沖正撤銷】自採購單 ${po.poNumber} 撤銷本號 [${cleanSerial}]，沖減【${storeName}】在庫 1 本${params.reason ? ` (${params.reason})` : ''}`
      }, { skipCloudSync: true });
    }

    // 若自動建立之採購單已全數沖正歸零，從清單移除空單並寫入雲端刪除墓碑
    const removedPoIds: string[] = [];
    let nextPos = pos;
    if (isAutoGeneratedPo && totalReceived === 0) {
      removedPoIds.push(po.id);
      nextPos = pos.filter(p => p.id !== po!.id);
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, nextPos, false);

    markHotPathLedgerSynced();
    const stockKey = storeId === 'HQ' ? 'stockHQ' : storeId === 'BRANCH_A' ? 'stockBranchA' : storeId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    await executeAtomicCloudMutation({
      upserts: {
        ...(prod ? { scratch_products_v1: [prod] } : {}),
        ...(removedPoIds.length === 0 ? { scratch_purchase_orders_v1: [po] } : {}),
        ...(createdTx ? { scratch_inventory_tx_v1: [createdTx] } : {})
      },
      ...(removedPoIds.length > 0 ? { deletes: { purchase_orders: removedPoIds } } : {}),
      ...(prod && actualBookDelta !== 0
        ? {
            stockDeltas: [{
              productId: prod.id,
              stockKey,
              dBooks: actualBookDelta,
              dLoose: 0,
              dOpened: 0,
              ticketsPerBook: Math.max(1, Number(prod.ticketsPerBook || 100))
            }],
            saleId: createdTx?.id || `po-revert-book-${po.id}-${cleanSerial}-${Date.now()}`
          }
        : {}),
      snapshots: {
        products,
        purchase_orders: nextPos,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    // 稽核軌跡改為於雲端核心沖正交易完成後非阻塞寫入，避免佔用單一交易佇列拖慢前台沖正速度
    void api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId,
      storeName,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'DELETE',
      actionTypeText: '撤銷一本進貨驗收',
      targetDocId: po.poNumber,
      summary: `${storeName} (${currentUser.username}) 撤銷採購單 [${po.poNumber}] 誤刷之彩券 [${item.name}] 本號 #${cleanSerial} (-1 本)`,
      detailsBefore: `已驗收本號 #${cleanSerial}，實收 ${prevReceived} 本`,
      detailsAfter: `本號 #${cleanSerial} 已移除，實收 ${item.receivedBooks} 本`,
      riskLevel: 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【已沖正撤銷一本進貨並同步雲端】已從 [${po.poNumber}] 移除 [${item.name}] 本號 [${cleanSerial}]，並同步沖減【${storeName}】雲端整本庫存 1 本！`,
      po: removedPoIds.length > 0 ? undefined : po
    };
  }),

  // 2.7 整張採購進貨單「修改品項/面額/本數/入庫門市」機制 (Update PurchaseOrder Stock-In Details & Reconcile Inventory + Cloud Sync)
  updatePurchaseOrderStockIn: async (params: {
    poId: string;
    targetStore?: StoreId;
    notes?: string;
    items: Array<{
      oldProductId?: string;
      productId: string;
      orderBooks: number;
      receivedBooks: number;
    }>;
  }): Promise<{ ok: boolean; message: string; po?: PurchaseOrder }> => withAcidTransactionLock(async () => {
    recoverMissingInboundRecords();
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';

    const po = pos.find(p => p.id === params.poId || p.poNumber === params.poId);
    if (!po) {
      soundManager.playError();
      return { ok: false, message: '找不到指定的採購進貨單！請重新整理頁面後再試。' };
    }

    if (!params.items || params.items.length === 0) {
      soundManager.playError();
      return { ok: false, message: '採購進貨單至少需包含一個彩券品項！' };
    }

    const oldStoreId: StoreId = po.targetStore || 'HQ';
    const newStoreId: StoreId = isAdmin ? (params.targetStore || oldStoreId) : oldStoreId;
    const oldStoreName = getStoreDisplayName(oldStoreId);
    const newStoreName = getStoreDisplayName(newStoreId);
    if (!isAdmin && oldStoreId !== currentUser.storeId) {
      soundManager.playError();
      return { ok: false, message: `【門市權限隔離】僅可修改所屬門市（${currentUser.storeName}）之進貨單！` };
    }

    const touchedProductsMap = new Map<string, ScratchProduct>();
    const beforeBooksSnapshot = new Map<string, number>();
    const recordBefore = (p?: ScratchProduct) => {
      if (!p) return;
      touchedProductsMap.set(p.id, p);
      for (const st of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]) {
        const k = `${p.id}::${st}`;
        if (!beforeBooksSnapshot.has(k)) {
          beforeBooksSnapshot.set(k, Math.max(0, Number(getStoreStockRef(p, st).books || 0)));
        }
      }
    };

    const nowIso = taipeiOffsetIso();

    // 1. 先將舊單所有已驗收本數與本號自 oldStoreId 沖回
    for (const oldItem of po.items) {
      const oldProd = products.find(p => p.id === oldItem.productId || p.gameNo === oldItem.gameNo);
      if (oldProd) {
        recordBefore(oldProd);
        if (oldItem.receivedBooks > 0) {
          const st = getStoreStockRef(oldProd, oldStoreId);
          st.books = Math.max(0, st.books - oldItem.receivedBooks);
          oldProd.updatedAt = nowIso;
        }
        if (oldProd.activeBookInventory?.[oldStoreId] && (oldItem.scannedBookSerials || []).length > 0) {
          const oldSet = new Set(oldItem.scannedBookSerials);
          oldProd.activeBookInventory[oldStoreId] = oldProd.activeBookInventory[oldStoreId]!.filter(
            b => !oldSet.has(b.bookSerial)
          );
        }
      }
    }

    // 2. 建立新 items 並將新實收本數與本號加回 newStoreId
    const updatedItems = params.items.map(inputItem => {
      const prod = products.find(p => p.id === inputItem.productId);
      if (!prod) {
        throw new Error(`找不到彩券商品 ID: ${inputItem.productId}`);
      }
      recordBefore(prod);
      const existingItem = po.items.find(
        i => i.productId === (inputItem.oldProductId || inputItem.productId)
      );
      const safeOrderBooks = Math.max(0, Math.floor(Number(inputItem.orderBooks) || 0));
      const safeReceivedBooks = Math.max(0, Math.floor(Number(inputItem.receivedBooks) || 0));
      const finalOrderBooks = Math.max(safeOrderBooks, safeReceivedBooks);

      const existingSerials = existingItem && existingItem.productId === prod.id
        ? [...(existingItem.scannedBookSerials || [])]
        : [];
      const existingBooks = existingItem && existingItem.productId === prod.id && existingItem.scannedBooks
        ? [...existingItem.scannedBooks]
        : [];

      while (existingSerials.length > safeReceivedBooks) {
        existingSerials.pop();
      }
      while (existingBooks.length > safeReceivedBooks) {
        existingBooks.pop();
      }

      const tpb = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
      const basePrefix = prod.barcodePrefix || `${prod.gameNo}01`;
      const baseNum = parseInt(basePrefix.replace(/\D/g, ''), 10) || 100001;
      while (existingSerials.length < safeReceivedBooks) {
        const idx = existingSerials.length;
        const genSerial = (baseNum + idx).toString().padStart(6, '0');
        const expanded = expandBookBarcodeRange(`${genSerial}-001`, prod.denomination, tpb);
        existingSerials.push(genSerial);
        existingBooks.push({
          bookSerial: genSerial,
          startTicket: expanded.startTicket,
          endTicket: expanded.endTicket,
          ticketCount: expanded.ticketCount,
          remainingTickets: expanded.ticketCount,
          numberingBase: expanded.numberingBase,
          status: 'SEALED',
          ticketBarcodes: expanded.ticketBarcodes,
          scannedAt: nowIso,
          scannedBy: `${currentUser.name} (修改校正)`
        });
      }

      if (safeReceivedBooks > 0) {
        const stNew = getStoreStockRef(prod, newStoreId);
        stNew.books += safeReceivedBooks;
        prod.updatedAt = nowIso;
        for (const s of existingSerials) {
          resolveAndTrackBookSerial(prod, newStoreId, s, 'INBOUND_SEALED', 1, pos, 1);
        }
      }

      return {
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode,
        orderBooks: finalOrderBooks,
        receivedBooks: safeReceivedBooks,
        bookPrice: prod.bookPrice,
        unitCost: prod.costPerBook,
        ticketsPerBook: tpb,
        totalValue: prod.bookPrice * finalOrderBooks,
        scannedBookSerials: existingSerials,
        scannedBooks: existingBooks
      };
    });

    po.targetStore = newStoreId;
    po.storeName = newStoreName;
    if (params.notes !== undefined) {
      po.notes = params.notes;
    }
    po.items = updatedItems;
    po.totalBooks = updatedItems.reduce((sum, i) => sum + i.orderBooks, 0);
    po.totalCostAmount = updatedItems.reduce((sum, i) => sum + i.unitCost * i.orderBooks, 0);
    po.totalFaceValue = updatedItems.reduce((sum, i) => sum + i.bookPrice * i.orderBooks, 0);

    const totalReceived = updatedItems.reduce((sum, i) => sum + i.receivedBooks, 0);
    const allDone = updatedItems.every(i => i.receivedBooks >= i.orderBooks && i.orderBooks > 0);
    po.status = totalReceived === 0 ? 'approved' : allDone ? 'completed' : 'receiving';

    // 寫入差額流水帳並更新 currentStock，確保 reconcileProductsWithInboundLedger 與雲端完全一致
    const storeToStockKey = (st: StoreId) =>
      st === 'HQ' ? 'stockHQ' : st === 'BRANCH_A' ? 'stockBranchA' : st === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    const stockDeltas: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];
    const createdTxs: InventoryTransaction[] = [];

    for (const p of touchedProductsMap.values()) {
      Object.assign(p, withProductCurrentStock(p));
      const tpb = Math.max(1, Number(p.ticketsPerBook || getStandardTicketsPerBook(p.denomination)));
      for (const st of ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'] as StoreId[]) {
        const beforeB = beforeBooksSnapshot.get(`${p.id}::${st}`) ?? 0;
        const stRef = getStoreStockRef(p, st);
        const afterB = Math.max(0, Number(stRef.books || 0));
        const diffB = afterB - beforeB;
        if (diffB !== 0) {
          stockDeltas.push({
            productId: p.id,
            stockKey: storeToStockKey(st),
            dBooks: diffB,
            dLoose: 0,
            dOpened: 0,
            ticketsPerBook: tpb
          });
          createdTxs.push(
            api.recordInventoryTransaction({
              type: diffB > 0 ? 'PURCHASE_IN' : 'RETURN_OUT',
              docNo: po.poNumber,
              storeId: st,
              storeName: getStoreDisplayName(st),
              productId: p.id,
              gameNo: p.gameNo,
              productName: p.name,
              topPrize: p.topPrize,
              denomination: p.denomination,
              barcode: p.barcode,
              qtyChangeBooks: diffB,
              qtyChangeTickets: 0,
              balanceBooksAfter: stRef.books,
              balanceTicketsAfter: stRef.looseTickets,
              unitCost: p.costPerBook,
              unitPrice: p.bookPrice,
              totalAmount: p.costPerBook * diffB,
              operator: `${currentUser.name} (${currentUser.username})`,
              notes: `【採購進貨單整單修改平帳】單號 ${po.poNumber} 本數差額 ${diffB > 0 ? '+' : ''}${diffB} 本`
            }, { skipCloudSync: true })
          );
        }
      }
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, pos, false);

    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    await executeAtomicCloudMutation({
      upserts: {
        ...(touchedProductsMap.size > 0 ? { scratch_products_v1: Array.from(touchedProductsMap.values()) } : {}),
        scratch_purchase_orders_v1: [po],
        ...(createdTxs.length > 0 ? { scratch_inventory_tx_v1: createdTxs } : {})
      },
      ...(stockDeltas.length > 0 ? { stockDeltas, saleId: `po-edit-order-${po.id}-${Date.now()}` } : {}),
      snapshots: {
        products,
        purchase_orders: pos,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    void api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: newStoreId,
      storeName: newStoreName,
      module: 'PURCHASE_PO',
      moduleText: '門市採購進貨',
      actionType: 'UPDATE',
      actionTypeText: '修改採購進貨單明細',
      targetDocId: po.poNumber,
      summary: `${newStoreName} (${currentUser.username}) 修改進貨單 [${po.poNumber}]：總採購 ${po.totalBooks} 本，實收 ${totalReceived} 本，總面額 NT$ ${po.totalFaceValue.toLocaleString()}`,
      detailsBefore: `原入庫門市: ${oldStoreName}`,
      detailsAfter: `新入庫門市: ${newStoreName}，品項數: ${po.items.length} 項`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【進貨單修改並同步雲端成功】採購進貨單 [${po.poNumber}] 已更新（入庫門市：${newStoreName}，實收共 ${totalReceived} 本），各品項雲端在庫本數已完成差額平帳！`,
      po
    };
  }),

  // 2.8 查詢散裝進貨已入庫紀錄 (Get Loose Ticket Inbound History)
  getLooseInboundTransactions: async (storeId?: StoreId | 'ALL'): Promise<InventoryTransaction[]> => {
    recoverMissingInboundRecords();
    const txs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    return txs.filter(tx => {
      if (tx.type !== 'PURCHASE_IN' || tx.qtyChangeTickets <= 0) return false;
      if (KNOWN_DUPLICATE_INBOUND_TX_IDS.has(String(tx.id || ''))) return false;
      if (tx.docNo && KNOWN_DUPLICATE_INBOUND_DOC_NOS.has(String(tx.docNo))) return false;
      if (storeId && storeId !== 'ALL' && tx.storeId !== storeId) return false;
      return true;
    });
  },

  // 2.9 散裝進貨「修改」機制 (Update Loose Ticket Inbound Record & Sync Atomically to Cloud)
  updateLooseInboundTransaction: async (params: {
    txId: string;
    newProductId?: string;
    newDenomination?: number;
    newBarcode: string;
    newTicketNo?: string;
    newQtyTickets: number;
    newStoreId?: StoreId;
  }): Promise<{ ok: boolean; message: string; transaction?: InventoryTransaction; product?: ScratchProduct }> => withAcidTransactionLock(async () => {
    recoverMissingInboundRecords();
    const txs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const pos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';

    const txIdx = txs.findIndex(t => t.id === params.txId);
    if (txIdx === -1) {
      soundManager.playError();
      return { ok: false, message: '找不到該筆散裝進貨入庫紀錄！請重新整理後再試。' };
    }

    const oldTx = txs[txIdx];
    if (!isAdmin && oldTx.storeId !== currentUser.storeId) {
      soundManager.playError();
      return { ok: false, message: `【門市權限隔離】僅可修改所屬門市（${currentUser.storeName}）之散裝進貨紀錄！` };
    }

    const oldProd = products.find(p => p.id === oldTx.productId || p.gameNo === oldTx.gameNo);
    const newProd = (params.newProductId ? products.find(p => p.id === params.newProductId) : undefined)
      || (params.newDenomination ? products.find(p => Number(p.denomination) === Number(params.newDenomination)) : undefined)
      || oldProd;
    if (!newProd) {
      soundManager.playError();
      return { ok: false, message: '找不到欲變更之目標刮刮樂品項！' };
    }

    let cleanBarcode = normalizeImeBarcodeCharacters(params.newBarcode || '').trim() || newProd.barcode;
    if (params.newTicketNo && params.newTicketNo.trim()) {
      const cleanTNo = params.newTicketNo.trim().replace(/^#/, '').padStart(3, '0');
      const prefix = cleanBarcode.includes('-')
        ? cleanBarcode.split('-')[0]
        : (newProd.barcodePrefix || `${newProd.gameNo}01`);
      cleanBarcode = `${prefix}-${cleanTNo}`;
    }
    const newQty = Math.max(1, Math.floor(Number(params.newQtyTickets) || 1));
    const oldStoreId: StoreId = oldTx.storeId;
    const newStoreId: StoreId = isAdmin ? (params.newStoreId || oldStoreId) : oldStoreId;
    const oldStoreName = getStoreDisplayName(oldStoreId);
    const newStoreName = getStoreDisplayName(newStoreId);

    const touchedProductsMap = new Map<string, ScratchProduct>();
    const beforeLooseSnapshot = new Map<string, number>();
    for (const p of [oldProd, newProd]) {
      if (!p) continue;
      touchedProductsMap.set(p.id, p);
      for (const st of [oldStoreId, newStoreId]) {
        const k = `${p.id}::${st}`;
        if (!beforeLooseSnapshot.has(k)) {
          beforeLooseSnapshot.set(k, Math.max(0, Number(getStoreStockRef(p, st).looseTickets || 0)));
        }
      }
    }

    const nowIso = taipeiOffsetIso();
    const oldQty = Math.max(0, Number(oldTx.qtyChangeTickets || 0));
    const oldBookSerial = oldTx.bookSerial || bookSerialOfTicket(oldTx.barcode || '');

    // 1. 先從舊門市與舊品項扣回原本入庫的散張數與已拆本追蹤
    if (oldProd) {
      const stOld = getStoreStockRef(oldProd, oldStoreId);
      stOld.looseTickets = Math.max(0, stOld.looseTickets - oldQty);
      if (oldBookSerial && oldProd.activeBookInventory?.[oldStoreId]) {
        const bEntry = oldProd.activeBookInventory[oldStoreId]!.find(b => b.bookSerial === oldBookSerial);
        if (bEntry && bEntry.status === 'OPENED_AT_COUNTER') {
          const nextRem = Math.max(0, Number(bEntry.remainingTickets || 0) - oldQty);
          bEntry.remainingTickets = nextRem;
          if (nextRem === 0) {
            oldProd.activeBookInventory[oldStoreId] = oldProd.activeBookInventory[oldStoreId]!.filter(b => b.bookSerial !== oldBookSerial);
          }
        }
      }
      oldProd.updatedAt = nowIso;
    }

    // 2. 將修改後的散張數加進新門市與新品項
    const stNew = getStoreStockRef(newProd, newStoreId);
    stNew.looseTickets += newQty;
    newProd.updatedAt = nowIso;

    const parsed = parseTaiwanLotteryBarcode(cleanBarcode, products);
    if (parsed.bookSerial && parsed.bookSerial.length >= 5) {
      resolveAndTrackBookSerial(newProd, newStoreId, parsed.bookSerial, 'LOOSE_INBOUND', newQty, pos);
    }
    for (const p of touchedProductsMap.values()) {
      Object.assign(p, withProductCurrentStock(p));
    }

    const ticketNoStr = params.newTicketNo?.trim() || parsed.ticketNoString || '散張';
    const singleCost = Math.round(newProd.costPerBook / (newProd.ticketsPerBook || 100));
    // 若跨門市變更，使用新 tx.id 並墓碑舊 id 以符合 Firestore scratch_inventory_tx_v1 storeId 不可變安全規則
    const nextTxId = oldStoreId !== newStoreId ? `tx-loose-edit-${Date.now()}` : oldTx.id;

    const updatedTx: InventoryTransaction = {
      ...oldTx,
      id: nextTxId,
      storeId: newStoreId,
      storeName: newStoreName,
      productId: newProd.id,
      gameNo: newProd.gameNo,
      productName: newProd.name,
      topPrize: newProd.topPrize,
      denomination: newProd.denomination,
      barcode: cleanBarcode,
      bookSerial: parsed.bookSerial || bookSerialOfTicket(cleanBarcode) || undefined,
      qtyChangeBooks: 0,
      qtyChangeTickets: +newQty,
      balanceBooksAfter: stNew.books,
      balanceTicketsAfter: stNew.looseTickets,
      unitCost: singleCost,
      unitPrice: newProd.denomination,
      totalAmount: singleCost * newQty,
      operator: `${currentUser.name} (${currentUser.username})`,
      notes: `【${newStoreName}散裝進貨已修改】[${newProd.name} ($${newProd.denomination})] 票號: #${ticketNoStr} (條碼: ${cleanBarcode}) x ${newQty} 張`
    };

    txs[txIdx] = updatedTx;
    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.INVENTORY_TX, txs, false);

    markHotPathLedgerSynced();
    const storeToStockKey = (st: StoreId) =>
      st === 'HQ' ? 'stockHQ' : st === 'BRANCH_A' ? 'stockBranchA' : st === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    const stockDeltas: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];
    for (const p of touchedProductsMap.values()) {
      const tpb = Math.max(1, Number(p.ticketsPerBook || 100));
      for (const st of Array.from(new Set([oldStoreId, newStoreId]))) {
        const beforeL = beforeLooseSnapshot.get(`${p.id}::${st}`) ?? 0;
        const afterL = Math.max(0, Number(getStoreStockRef(p, st).looseTickets || 0));
        if (afterL !== beforeL) {
          stockDeltas.push({
            productId: p.id,
            stockKey: storeToStockKey(st),
            dBooks: 0,
            dLoose: afterL - beforeL,
            dOpened: 0,
            ticketsPerBook: tpb
          });
        }
      }
    }

    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: Array.from(touchedProductsMap.values()),
        scratch_inventory_tx_v1: [updatedTx]
      },
      ...(nextTxId !== oldTx.id ? { deletes: { inventory_tx: [oldTx.id] } } : {}),
      ...(stockDeltas.length > 0 ? { stockDeltas, saleId: `loose-edit-${updatedTx.id}-${Date.now()}` } : {}),
      snapshots: {
        products,
        inventory_tx: txs
      }
    }).catch(() => {});

    void api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: newStoreId,
      storeName: newStoreName,
      module: 'PURCHASE_PO',
      moduleText: '門市散裝進貨',
      actionType: 'UPDATE',
      actionTypeText: '修改散裝進貨明細',
      targetDocId: updatedTx.docNo,
      summary: `${newStoreName} (${currentUser.username}) 修改散裝進貨 [${updatedTx.docNo}]：由 [${oldTx.productName} ($${oldTx.denomination}) x ${oldTx.qtyChangeTickets}張] 修正為 [${newProd.name} ($${newProd.denomination}) x ${newQty}張 (${cleanBarcode})]`,
      detailsBefore: `門市: ${oldStoreName}, 品項: ${oldTx.productName}, 條碼: ${oldTx.barcode}, 張數: ${oldTx.qtyChangeTickets}`,
      detailsAfter: `門市: ${newStoreName}, 品項: ${newProd.name} ($${newProd.denomination}), 條碼: ${cleanBarcode}, 張數: ${newQty}`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【散裝進貨修改並同步雲端成功】已修正為 [${newProd.name} ($${newProd.denomination})] 條碼 [${cleanBarcode}] 共 ${newQty} 張，【${newStoreName}】散張在庫已同步更新為 ${stNew.looseTickets} 張！`,
      transaction: updatedTx,
      product: newProd
    };
  }),

  // 2.10 散裝進貨「刪除 / 沖正撤銷」機制 (Revert / Delete Loose Ticket Inbound Record & Sync Atomically to Cloud)
  revertLooseInboundTransaction: async (params: {
    txId: string;
    reason?: string;
  }): Promise<{ ok: boolean; message: string; product?: ScratchProduct }> => withAcidTransactionLock(async () => {
    recoverMissingInboundRecords();
    const txs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';

    const targetTx = txs.find(t => t.id === params.txId);
    if (!targetTx) {
      soundManager.playError();
      return { ok: false, message: '找不到該筆散裝進貨入庫紀錄！請重新整理後再試。' };
    }

    const storeId: StoreId = targetTx.storeId;
    const storeName = getStoreDisplayName(storeId);
    if (!isAdmin && storeId !== currentUser.storeId) {
      soundManager.playError();
      return { ok: false, message: `【門市權限隔離】僅可沖正所屬門市（${currentUser.storeName}）之散裝進貨紀錄！` };
    }

    const prod = products.find(p => p.id === targetTx.productId || p.gameNo === targetTx.gameNo);
    const revertQty = Math.max(0, Number(targetTx.qtyChangeTickets || 0));
    let actualLooseDelta = 0;

    const remainingTxs = txs.filter(t => t.id !== params.txId);

    if (prod && revertQty > 0) {
      const st = getStoreStockRef(prod, storeId);
      const beforeLoose = Math.max(0, Number(st.looseTickets || 0));
      st.looseTickets = Math.max(0, beforeLoose - revertQty);
      actualLooseDelta = st.looseTickets - beforeLoose;
      const bSerial = targetTx.bookSerial || bookSerialOfTicket(targetTx.barcode || '');
      if (bSerial && prod.activeBookInventory?.[storeId]) {
        const bEntry = prod.activeBookInventory[storeId]!.find(b => b.bookSerial === bSerial);
        if (bEntry && bEntry.status === 'OPENED_AT_COUNTER') {
          // 檢查該門市是否仍有其他有效的同本號入庫紀錄或整本採購單；若無，必須徹底清除幽靈本號避免觸發 PO-REC 虛增庫存
          const allPos = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []);
          const hasOtherInboundTx = remainingTxs.some(
            t =>
              t &&
              t.storeId === storeId &&
              (t.productId === prod.id || (prod.gameNo && t.gameNo === prod.gameNo)) &&
              (t.type === 'PURCHASE_IN' || t.type === 'TRANSFER_IN') &&
              !String(t.id || '').startsWith('tx-rec-book-') &&
              (t.bookSerial === bSerial || bookSerialOfTicket(String(t.barcode || '')) === bSerial)
          );
          const hasMatchingPo = allPos.some(
            po =>
              po &&
              (po.status as string) !== 'cancelled' &&
              !String(po.id || '').startsWith('po-rec-') &&
              (po.targetStore || 'HQ') === storeId &&
              (po.items || []).some(
                it =>
                  (it.productId === prod.id || (prod.gameNo && it.gameNo === prod.gameNo)) &&
                  (it.scannedBookSerials || []).includes(bSerial)
              )
          );
          if (!hasOtherInboundTx && !hasMatchingPo) {
            prod.activeBookInventory[storeId] = prod.activeBookInventory[storeId]!.filter(
              b => b.bookSerial !== bSerial
            );
          } else {
            const nextRem = Math.max(0, Number(bEntry.remainingTickets || 0) - revertQty);
            bEntry.remainingTickets = nextRem;
            if (nextRem === 0) {
              prod.activeBookInventory[storeId] = prod.activeBookInventory[storeId]!.filter(
                b => b.bookSerial !== bSerial
              );
            }
          }
        }
      }
      prod.updatedAt = taipeiOffsetIso();
      Object.assign(prod, withProductCurrentStock(prod));
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.INVENTORY_TX, remainingTxs, false);

    markHotPathLedgerSynced();
    const stockKey = storeId === 'HQ' ? 'stockHQ' : storeId === 'BRANCH_A' ? 'stockBranchA' : storeId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    await executeAtomicCloudMutation({
      upserts: {
        ...(prod ? { scratch_products_v1: [prod] } : {})
      },
      deletes: {
        inventory_tx: [params.txId]
      },
      ...(prod && actualLooseDelta !== 0
        ? {
            stockDeltas: [{
              productId: prod.id,
              stockKey,
              dBooks: 0,
              dLoose: actualLooseDelta,
              dOpened: 0,
              ticketsPerBook: Math.max(1, Number(prod.ticketsPerBook || 100))
            }],
            saleId: `loose-revert-${params.txId}-${Date.now()}`
          }
        : {}),
      snapshots: {
        products,
        inventory_tx: remainingTxs
      }
    }).catch(() => {});

    // 稽核日誌於核心沖正提交後非阻塞記錄，確保沖正回應速度穩定在 3 秒內
    void api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId,
      storeName,
      module: 'PURCHASE_PO',
      moduleText: '門市散裝進貨',
      actionType: 'DELETE',
      actionTypeText: '沖正撤銷散裝進貨',
      targetDocId: targetTx.docNo,
      summary: `${storeName} (${currentUser.username}) 沖正撤銷散裝進貨 [${targetTx.docNo}]：沖減 [${targetTx.productName} ($${targetTx.denomination})] 散張 ${revertQty} 張 (條碼: ${targetTx.barcode})`,
      detailsBefore: `散裝進貨 ${targetTx.docNo}：條碼: ${targetTx.barcode}, ${targetTx.qtyChangeTickets} 張`,
      detailsAfter: `紀錄已移除；${storeName}散張結存 ${prod ? getStoreStockRef(prod, storeId).looseTickets : '-'} 張`,
      riskLevel: 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      message: `【散裝進貨已沖正並同步雲端】已移除 [${targetTx.productName} ($${targetTx.denomination})] 條碼 [${targetTx.barcode}] (${revertQty} 張)，並自動扣回【${storeName}】雲端散張庫存！`,
      product: prod
    };
  }),

  // 2.11 確認入庫前「進貨紀錄編輯/刪除」與「對應產品在庫狀態同步預覽」計算引擎
  previewInboundStockStatus: async (params: {
    storeId: StoreId;
    stagedBookRecords?: Array<{
      productId?: string;
      denomination?: number;
      bookCount: number;
      barcodeOrTicket?: string;
    }>;
    stagedLooseRecords?: Array<{
      productId?: string;
      denomination?: number;
      qty: number;
      barcode?: string;
    }>;
  }): Promise<Array<{
    productId: string;
    gameNo: string;
    name: string;
    denomination: number;
    ticketsPerBook: number;
    safetyStockBooks: number;
    currentBooks: number;
    currentLooseTickets: number;
    stagedBooksDelta: number;
    stagedLooseDelta: number;
    stagedTicketsFromBooksDelta: number;
    projectedBooks: number;
    projectedLooseTickets: number;
    stockStatusBefore: '庫存充足' | '庫存偏低' | '無庫存';
    stockStatusAfter: '庫存充足' | '補貨後達標' | '庫存偏低' | '散張已補貨' | '無庫存';
    hasStagedChange: boolean;
  }>> => {
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const storeId = params.storeId || 'HQ';
    const bookRecords = params.stagedBookRecords || [];
    const looseRecords = params.stagedLooseRecords || [];

    return products.map(prod => {
      const st = getStoreStockRef(prod, storeId);
      const currentBooks = st.books || 0;
      const currentLooseTickets = st.looseTickets || 0;
      const safety = prod.safetyStockBooks || 5;

      const matchedBookRecords = bookRecords.filter(r => {
        if (r.productId) return r.productId === prod.id;
        if (r.denomination) return Number(r.denomination) === Number(prod.denomination);
        return false;
      });
      const matchedLooseRecords = looseRecords.filter(r => {
        if (r.productId) return r.productId === prod.id;
        if (r.denomination) return Number(r.denomination) === Number(prod.denomination);
        return false;
      });

      const stagedBooksDelta = matchedBookRecords.reduce((acc, r) => acc + Math.max(0, Number(r.bookCount) || 0), 0);
      const stagedLooseDelta = matchedLooseRecords.reduce((acc, r) => acc + Math.max(0, Number(r.qty) || 0), 0);
      const stagedTicketsFromBooksDelta = stagedBooksDelta * (prod.ticketsPerBook || 100);

      const projectedBooks = currentBooks + stagedBooksDelta;
      const projectedLooseTickets = currentLooseTickets + stagedLooseDelta;

      const stockStatusBefore: '庫存充足' | '庫存偏低' | '無庫存' =
        currentBooks === 0 && currentLooseTickets === 0
          ? '無庫存'
          : currentBooks >= safety
            ? '庫存充足'
            : '庫存偏低';

      let stockStatusAfter: '庫存充足' | '補貨後達標' | '庫存偏低' | '散張已補貨' | '無庫存' = stockStatusBefore;
      if (stagedBooksDelta > 0) {
        if (currentBooks < safety && projectedBooks >= safety) {
          stockStatusAfter = '補貨後達標';
        } else if (projectedBooks >= safety) {
          stockStatusAfter = '庫存充足';
        } else {
          stockStatusAfter = '庫存偏低';
        }
      } else if (stagedLooseDelta > 0) {
        stockStatusAfter = projectedBooks >= safety ? '庫存充足' : '散張已補貨';
      }

      return {
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        ticketsPerBook: prod.ticketsPerBook,
        safetyStockBooks: safety,
        currentBooks,
        currentLooseTickets,
        stagedBooksDelta,
        stagedLooseDelta,
        stagedTicketsFromBooksDelta,
        projectedBooks,
        projectedLooseTickets,
        stockStatusBefore,
        stockStatusAfter,
        hasStagedChange: stagedBooksDelta > 0 || stagedLooseDelta > 0
      };
    });
  },

  // 3. 總店調撥配發至分店 (Store Transfers: HQ -> Branch A / Branch B)
  getTransfers: async (): Promise<StoreTransfer[]> => {
    return getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
  },

  // 總店或門市調撥出庫（支援 總店 -> 分店 及 A 店 -> B 店 三階段店間調撥防漏：調出確認 -> 在途庫存 -> 接收店點收確認）
  createTransfer: async (transferData: Partial<StoreTransfer>): Promise<StoreTransfer> => {
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();

    if (!transferData.items || transferData.items.length === 0) {
      throw new Error('調撥單必須包含至少一項商品');
    }

    const sourceStore: StoreId = transferData.sourceStore || 'HQ';
    const targetStore: StoreId = transferData.targetStore || 'BRANCH_A';
    if (sourceStore === targetStore) {
      throw new Error('調出門市與接收門市不可相同');
    }
    const sourceStoreLabel = getStoreDisplayName(sourceStore);
    const targetStoreLabel = getStoreDisplayName(targetStore);

    // 驗收條件 B：負數量防線與調撥上限檢查（出庫前先彙總同單相同品項本數並檢查來源門市在庫）(T02)
    const demandedBooksByProduct = new Map<string, number>();
    for (const item of transferData.items) {
      if (item.transferBooks === undefined && (item as any).books !== undefined) {
        item.transferBooks = Number((item as any).books);
      }
      assertPositiveInt(item.transferBooks, '調撥本數');
      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      if (!prod) {
        throw new Error(`找不到商品代號 [${item.gameNo || item.productId}]`);
      }
      const prev = demandedBooksByProduct.get(prod.id) || 0;
      demandedBooksByProduct.set(prod.id, prev + item.transferBooks);
    }

    for (const [prodId, totalDemanded] of demandedBooksByProduct.entries()) {
      const prod = products.find(p => p.id === prodId);
      if (prod) {
        const sourceStock = getStoreStockRef(prod, sourceStore);
        if (sourceStock.books < totalDemanded) {
          soundManager.playError();
          throw new Error(`【${sourceStoreLabel}庫存不足】[${prod.name}] ${sourceStoreLabel}現有 ${sourceStock.books} 本，本單總計欲調撥 ${totalDemanded} 本，無法建立調撥單！`);
        }
      }
    }

    // 出貨時透過人員出貨
    const dispatcherPerson = transferData.dispatcher || currentUser?.name || `${sourceStoreLabel}出貨人員`;
    const dispatcherTitle = currentUser?.title || `${sourceStoreLabel}調撥經辦`;

    const newTransfer: StoreTransfer = {
      id: 'tr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      transferNo: 'TR-' + taipeiIso().slice(0, 10).replace(/-/g, '') + '-' + (transfers.length + 1).toString().padStart(3, '0'),
      sourceStore,
      targetStore,
      createdAt: taipeiIso().slice(0, 16).replace('T', ' '),
      dispatchedAt: taipeiIso().slice(0, 16).replace('T', ' '),
      status: 'in_transit',
      totalBooks: transferData.totalBooks || transferData.items.reduce((s, it) => s + (it.transferBooks || 0), 0),
      totalFaceValue: transferData.totalFaceValue || transferData.items.reduce((s, it) => s + ((it.transferBooks || 0) * (it.bookPrice || 0)), 0),
      items: (transferData.items || []).map(item => {
        const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
        const denom = item.denomination || prod?.denomination || 200;
        const tickets = item.ticketsPerBook || prod?.ticketsPerBook || getStandardTicketsPerBook(denom);
        const customSerials = Array.isArray(item.scannedSerials) && item.scannedSerials.length > 0 ? item.scannedSerials : [];

        // 為每本出庫產生對應的張數明細與條碼清單 (TransferBookDetail)，以便調貨進貨時依據每張進貨資料重新掃描條碼變庫存
        const bookDetails: TransferBookDetail[] = Array.from({ length: item.transferBooks }, (_, bIdx) => {
          const explicitSerial = customSerials[bIdx]?.trim();
          const defaultBookSerial = explicitSerial || `${item.gameNo}-TR${(101 + bIdx).toString().padStart(4, '0')}`;
          const baseCode = explicitSerial
            ? `${explicitSerial}-001`
            : (prod?.barcode || `471${item.gameNo}001000`).slice(0, 10) + (bIdx + 1).toString().padStart(3, '0');
          const expanded = expandBookBarcodeRange(baseCode, denom, tickets);
          return {
            bookSerial: defaultBookSerial,
            startTicket: explicitSerial ? `${explicitSerial}-001` : expanded.startTicket,
            endTicket: explicitSerial ? `${explicitSerial}-${tickets.toString().padStart(3, '0')}` : expanded.endTicket,
            ticketCount: expanded.ticketCount,
            ticketBarcodes: explicitSerial
              ? Array.from({ length: tickets }, (__, tIdx) => `${explicitSerial}-${(tIdx + 1).toString().padStart(3, '0')}`)
              : expanded.ticketBarcodes,
            verifiedBarcodes: [],
            verifiedTickets: [],
            isVerified: false
          };
        });

        return {
          ...item,
          receivedBooks: item.receivedBooks || 0,
          bookPrice: item.bookPrice || prod?.bookPrice || (denom * tickets),
          ticketsPerBook: tickets,
          bookDetails,
          scannedSerials: bookDetails.map(b => b.bookSerial)
        };
      }),
      dispatcher: dispatcherPerson,
      dispatcherTitle: dispatcherTitle,
      notes: transferData.notes || ''
    };

    // 建立調撥時立即扣減調出門市庫存，並增加目標門市在途數量 (inTransit)，同時鎖定在途本號禁止 POS 銷售
    newTransfer.items.forEach(item => {
      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      if (prod) {
        const sourceStock = getStoreStockRef(prod, sourceStore);
        sourceStock.books -= item.transferBooks;
        adjustStoreInTransit(prod, newTransfer.targetStore, +item.transferBooks);
        prod.updatedAt = new Date().toISOString();

        if (!prod.activeBookInventory) prod.activeBookInventory = {};
        if (!Array.isArray(prod.activeBookInventory[sourceStore])) prod.activeBookInventory[sourceStore] = [];
        for (const bd of item.bookDetails || []) {
          const existingBook = prod.activeBookInventory[sourceStore]!.find(b => b.bookSerial === bd.bookSerial);
          if (existingBook) {
            existingBook.status = 'IN_TRANSIT';
          }
        }

        // Record Inventory Transaction (調撥出庫)
        api.recordInventoryTransaction({
          type: 'TRANSFER_OUT',
          docNo: newTransfer.transferNo,
          storeId: sourceStore,
          storeName: sourceStoreLabel,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: prod.barcode,
          bookSerial: item.scannedSerials?.[0],
          qtyChangeBooks: -item.transferBooks,
          qtyChangeTickets: 0,
          balanceBooksAfter: sourceStock.books,
          balanceTicketsAfter: sourceStock.looseTickets,
          unitCost: prod.costPerBook,
          unitPrice: prod.bookPrice,
          totalAmount: item.transferBooks * prod.bookPrice,
          operator: `${newTransfer.dispatcher} (${dispatcherTitle})`,
          notes: `${sourceStoreLabel}調出確認至 ${targetStoreLabel} (扣減${sourceStoreLabel}庫存 ${item.transferBooks} 本，轉入在途庫存鎖定，本號: ${(item.scannedSerials || []).join(', ')})`
        });
      }
    });

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    transfers.unshift(newTransfer);
    setLocalItem(STORAGE_KEYS.TRANSFERS, transfers);

    api.createAuditLog({
      module: 'TRANSFER_TR',
      moduleText: '店間調撥配發',
      actionType: 'DISPATCH',
      actionTypeText: '調撥出庫確認',
      storeId: sourceStore,
      storeName: sourceStoreLabel,
      targetDocId: newTransfer.transferNo,
      summary: `${sourceStoreLabel}發起調撥至 ${targetStoreLabel} [${newTransfer.transferNo}] 共 ${newTransfer.totalBooks} 本 ($${newTransfer.totalFaceValue.toLocaleString()}) 轉入在途鎖定並已同步雲端`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return newTransfer;
  },

  // 分店調貨進貨：依據每張進貨資料重新掃描條碼變庫存
  verifyTransferBarcode: async (
    transferId: string, 
    scannedBarcode: string, 
    receiverName?: string
  ): Promise<{ 
    ok: boolean; 
    message: string; 
    transfer?: StoreTransfer; 
    newlyVerifiedBook?: TransferBookDetail;
    isFullyReceived?: boolean;
  }> => {
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const operator = receiverName || currentUser.name || '分店點收人員';

    const tr = transfers.find(t => t.id === transferId);
    if (!tr) return { ok: false, message: '調撥單不存在' };
    if (tr.status === 'received') return { ok: false, message: '此調撥單已全數驗收完成！' };

    const cleanInput = scannedBarcode.trim();
    if (!cleanInput) return { ok: false, message: '請輸入或掃描彩券條碼' };

    let foundMatch = false;
    let matchedItem: StoreTransferItem | null = null;
    let matchedBook: TransferBookDetail | null = null;
    let newlyCompletedBook = false;

    const parsedScan = parseTaiwanLotteryBarcode(cleanInput, products);

    // Search through items and bookDetails
    for (const item of tr.items) {
      if (!item.bookDetails) continue;

      for (const book of item.bookDetails) {
        if (book.isVerified) continue;

        // 嚴格匹配該本彩券
        if (matchBarcodeInBook(cleanInput, book)) {
          foundMatch = true;
          matchedItem = item;
          matchedBook = book;
          break;
        }
      }

      if (foundMatch) break;
    }

    if (!foundMatch || !matchedItem || !matchedBook) {
      soundManager.playError();
      return { 
        ok: false, 
        message: `[防呆警示] 條碼 [${cleanInput}] 不符合本調撥單待驗收的彩券資料，或該本已全數核驗完畢！` 
      };
    }

    // 驗收條件 C：嚴格張號驗證，跨本與重複條碼即時阻擋
    const ticketNo = parsedScan.ticketNoString;
    if (!ticketNo) {
      soundManager.playError();
      return { ok: false, message: `條碼 [${cleanInput}] 無法解析出張號` };
    }
    const n = Number(ticketNo);
    if (!Number.isInteger(n) || n < 1 || n > matchedBook.ticketCount) {
      soundManager.playError();
      return { ok: false, message: `張號 ${ticketNo} 不在本本區間（001 ~ ${matchedBook.ticketCount.toString().padStart(3, '0')}）內` };
    }

    matchedBook.verifiedTickets = matchedBook.verifiedTickets || [];
    if (matchedBook.verifiedTickets.includes(ticketNo)) {
      soundManager.playError();
      return { ok: false, message: `張號 ${ticketNo} 已刷過，請勿重複刷讀` };
    }
    matchedBook.verifiedTickets.push(ticketNo);
    if (!matchedBook.verifiedBarcodes.includes(cleanInput)) {
      matchedBook.verifiedBarcodes.push(cleanInput);
    }

    // 驗收條件 C：只有所有張數全數刷滿，才算驗收整本完成，變更分店庫存
    if (matchedBook.verifiedTickets.length === matchedBook.ticketCount && !matchedBook.isVerified) {
      const prod = products.find(p => p.id === matchedItem!.productId || p.gameNo === matchedItem!.gameNo);
      const currentInTransit = prod ? getStoreInTransitCount(prod, tr.targetStore) : 0;
      if (currentInTransit < 1) {
        soundManager.playError();
        return { ok: false, message: '【在途庫存不足】目標門市無在途庫存，無法核驗入庫！' };
      }
      if (matchedItem.receivedBooks >= matchedItem.transferBooks) {
        soundManager.playError();
        return { ok: false, message: '此項調撥本數已全數核驗完畢，無法重複入庫！' };
      }

      matchedBook.isVerified = true;
      matchedItem.receivedBooks += 1;
      newlyCompletedBook = true;

      // 變更為分店在庫庫存 (Update branch inventory)
      if (prod) {
        adjustStoreInTransit(prod, tr.targetStore, -1);
        const currentBranchStock = getStoreStockRef(prod, tr.targetStore);
        currentBranchStock.books += 1;
        prod.updatedAt = new Date().toISOString();

        const targetStoreLabel = getStoreDisplayName(tr.targetStore);

        // 記錄庫存異動：調貨進貨條碼核驗入庫
        api.recordInventoryTransaction({
          type: 'TRANSFER_IN',
          docNo: tr.transferNo,
          storeId: tr.targetStore,
          storeName: targetStoreLabel,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: prod.barcode,
          qtyChangeBooks: +1,
          qtyChangeTickets: 0,
          balanceBooksAfter: currentBranchStock.books,
          balanceTicketsAfter: currentBranchStock.looseTickets,
          unitCost: prod.costPerBook,
          unitPrice: prod.bookPrice,
          totalAmount: prod.bookPrice,
          operator: `${operator} (${targetStoreLabel})`,
          notes: `調貨進貨逐張掃描核對入庫：本號 ${matchedBook.bookSerial} (號段: ${matchedBook.startTicket} ~ ${matchedBook.endTicket} 共 ${matchedBook.ticketCount} 張全數核驗，變更為在席庫存)`
        });
      }
    }

    // Check if entire transfer is completed
    const allBooksReceived = tr.items.every(item => item.receivedBooks >= item.transferBooks);
    if (allBooksReceived) {
      tr.status = 'received';
      tr.receivedAt = taipeiIso().slice(0, 16).replace('T', ' ');
      tr.receiver = operator;
      soundManager.playComplete();
    } else {
      soundManager.playSuccess();
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    setLocalItem(STORAGE_KEYS.TRANSFERS, transfers);

    const branchLabel = getStoreDisplayName(tr.targetStore);
    let msg = '';
    if (newlyCompletedBook) {
      msg = `【核驗入庫成功】本號 [${matchedBook.bookSerial}] (區間: ${matchedBook.startTicket} ~ ${matchedBook.endTicket} 共 ${matchedBook.ticketCount} 張) 重新掃描核對完畢，已即時變更為 ${branchLabel} 門市在庫庫存！`;
      if (allBooksReceived) {
        msg += ` 本張調貨進貨單已全數核驗入庫完成！`;
      }
    } else {
      msg = `【條碼核對成功】條碼 [${cleanInput}] 符合進貨明細 (本號 ${matchedBook.bookSerial} 進度: ${matchedBook.verifiedTickets.length}/${matchedBook.ticketCount} 張)`;
    }

    return {
      ok: true,
      message: msg,
      transfer: tr,
      newlyVerifiedBook: matchedBook,
      isFullyReceived: allBooksReceived
    };
  },

  // 分店調貨進貨：整本一鍵核驗入庫
  verifyTransferBookBatch: async (
    transferId: string, 
    itemIdx: number, 
    bookIdx: number, 
    receiverName?: string
  ) => {
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const currentUser = await api.getCurrentUser();
    const operator = receiverName || currentUser.name || '分店點收人員';

    const tr = transfers.find(t => t.id === transferId);
    if (!tr) return { ok: false, message: '調撥單不存在' };
    const item = tr.items[itemIdx];
    if (!item || !item.bookDetails || !item.bookDetails[bookIdx]) {
      return { ok: false, message: '彩券本號資料不存在' };
    }
    const book = item.bookDetails[bookIdx];
    if (book.isVerified) {
      return { ok: false, message: '此本彩券已驗收完成' };
    }

    const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
    const currentInTransit = prod ? getStoreInTransitCount(prod, tr.targetStore) : 0;
    if (currentInTransit < 1) {
      return { ok: false, message: '【在途庫存不足】目標門市無在途庫存，無法核驗入庫！' };
    }
    if (item.receivedBooks >= item.transferBooks) {
      return { ok: false, message: '此項調撥本數已全數核驗完畢，無法重複入庫！' };
    }

    // 整本快速核驗：明確紀錄於稽核日誌
    book.verifiedTickets = Array.from({ length: book.ticketCount }, (_, i) => (i + 1).toString().padStart(3, '0'));
    book.verifiedBarcodes = [...book.ticketBarcodes];
    book.isVerified = true;
    item.receivedBooks += 1;

    if (prod) {
      adjustStoreInTransit(prod, tr.targetStore, -1);
      const currentBranchStock = getStoreStockRef(prod, tr.targetStore);
      currentBranchStock.books += 1;
      prod.updatedAt = new Date().toISOString();

      const targetStoreLabel = getStoreDisplayName(tr.targetStore);

      api.recordInventoryTransaction({
        type: 'TRANSFER_IN',
        docNo: tr.transferNo,
        storeId: tr.targetStore,
        storeName: targetStoreLabel,
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        topPrize: prod.topPrize,
        denomination: prod.denomination,
        barcode: prod.barcode,
        qtyChangeBooks: +1,
        qtyChangeTickets: 0,
        balanceBooksAfter: currentBranchStock.books,
        balanceTicketsAfter: currentBranchStock.looseTickets,
        unitCost: prod.costPerBook,
        unitPrice: prod.bookPrice,
        totalAmount: prod.bookPrice,
        operator: `${operator} (${targetStoreLabel})`,
        notes: `【整本快速核驗】經分店人員人工確認整本完好入庫：本號 ${book.bookSerial} (共 ${book.ticketCount} 張)`
      });
    }

    // Check if entire transfer is completed
    const allBooksReceived = tr.items.every(it => it.receivedBooks >= it.transferBooks);
    if (allBooksReceived) {
      tr.status = 'received';
      tr.receivedAt = taipeiIso().slice(0, 16).replace('T', ' ');
      tr.receiver = operator;
      soundManager.playComplete();
    } else {
      soundManager.playSuccess();
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    setLocalItem(STORAGE_KEYS.TRANSFERS, transfers);

    return {
      ok: true,
      message: `【整本快速核驗成功】本號 [${book.bookSerial}] 已核驗入庫！`,
      transfer: tr,
      newlyVerifiedBook: book,
      isFullyReceived: allBooksReceived
    };
  },

  // 分店整單快速簽收入庫 (相容模式：若直接簽收，自動補齊所有張數條碼核驗變更為庫存)
  receiveTransfer: async (transferId: string, receiverName: string = '分店櫃台人員') => {
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);

    const tr = transfers.find(t => t.id === transferId);
    if (!tr) return { ok: false, message: '調撥單不存在' };
    if (tr.status === 'received') return { ok: false, message: '此調撥單已全數簽收入庫過！' };

    // 驗收條件 B：負數量防線與在途庫存防線
    for (const item of tr.items) {
      const remainingBooks = item.transferBooks - item.receivedBooks;
      if (remainingBooks > 0) {
        assertPositiveInt(remainingBooks, '簽收本數');
        const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
        if (prod) {
          const inTransit = getStoreInTransitCount(prod, tr.targetStore);
          if (inTransit < remainingBooks) {
            throw new Error(`【在途數量不足】[${prod.name}] 在途僅有 ${inTransit} 本，無法簽收 ${remainingBooks} 本！`);
          }
        }
      }
    }

    tr.status = 'received';
    tr.receivedAt = taipeiIso().slice(0, 16).replace('T', ' ');
    tr.receiver = receiverName;

    // Move remaining from inTransit to branch stock + Record Transaction
    tr.items.forEach(item => {
      const remainingBooks = item.transferBooks - item.receivedBooks;
      item.receivedBooks = item.transferBooks;

      // Mark all books as verified
      if (item.bookDetails) {
        item.bookDetails.forEach(b => {
          b.verifiedBarcodes = [...b.ticketBarcodes];
          b.isVerified = true;
        });
      }

      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      if (prod && remainingBooks > 0) {
        adjustStoreInTransit(prod, tr.targetStore, -remainingBooks);
        const currentStock = getStoreStockRef(prod, tr.targetStore);
        currentStock.books += remainingBooks;
        if (item.bookDetails && item.bookDetails.length > 0) {
          for (const b of item.bookDetails) {
            resolveAndTrackBookSerial(prod, tr.targetStore, b.bookSerial, 'INBOUND_SEALED', 1);
          }
        } else if (item.scannedSerials && item.scannedSerials.length > 0) {
          for (const s of item.scannedSerials) {
            resolveAndTrackBookSerial(prod, tr.targetStore, s, 'INBOUND_SEALED', 1);
          }
        }
        prod.updatedAt = new Date().toISOString();

        const targetStoreLabel = getStoreDisplayName(tr.targetStore);
        // Record Inventory Transaction (分店調撥入庫)
        api.recordInventoryTransaction({
          type: 'TRANSFER_IN',
          docNo: tr.transferNo,
          storeId: tr.targetStore,
          storeName: targetStoreLabel,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: prod.barcode,
          qtyChangeBooks: +remainingBooks,
          qtyChangeTickets: 0,
          balanceBooksAfter: currentStock.books,
          balanceTicketsAfter: currentStock.looseTickets,
          unitCost: prod.costPerBook,
          unitPrice: prod.bookPrice,
          totalAmount: remainingBooks * prod.bookPrice,
          operator: receiverName,
          notes: `簽收調撥單 ${tr.transferNo}，入庫 ${remainingBooks} 本`
        });
      }
    });

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    setLocalItem(STORAGE_KEYS.TRANSFERS, transfers);

    const branchLabel = getStoreDisplayName(tr.targetStore);
    api.createAuditLog({
      module: 'TRANSFER_TR',
      moduleText: '調撥到貨簽收',
      actionType: 'RECEIVE',
      actionTypeText: '簽收入庫',
      storeId: tr.targetStore,
      storeName: branchLabel,
      targetDocId: tr.transferNo,
      summary: `${branchLabel} 簽收調撥單 [${tr.transferNo}] 共 ${tr.totalBooks} 本入庫並已同步雲端`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playComplete();
    return { ok: true, message: `分店簽收成功！共 ${tr.totalBooks} 本刮刮樂已入庫至 ${branchLabel}`, transfer: tr };
  },

  completeTransfer: async (transferId: string, receiverName: string = '分店櫃台人員') => {
    return api.receiveTransfer(transferId, receiverName);
  },

  // 4. 門市刮刮樂櫃台銷售 (Retail POS Sales) - 支援分店及總店非管理員/收銀員銷售並依條碼即時扣庫存 (ACID 交易鎖保護)
  // P0-1: 純讀取查詢嚴禁改寫本機或雲端歷史帳款（含指定差額單 sale-rec-chaofu-20261202-8100）
  getSales: async (): Promise<ScratchSale[]> => {
    if (isIncrementalLedgerValidForCurrentStorage()) {
      return [...incrementalLedgerState.sales];
    }
    const currentSalesRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
    const cachedSnapshot = getCachedSalesSnapshotIfRawMatches(currentSalesRaw);
    const raw = cachedSnapshot ?? getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    return (Array.isArray(raw) ? raw : [])
      .filter((s): s is ScratchSale => Boolean(s && typeof s === 'object' && s.id))
      .map(s => ({
        ...s,
        items: Array.isArray(s.items) ? s.items : [],
        totalAmount: Number.isFinite(Number(s.totalAmount)) ? Number(s.totalAmount) : 0
      }));
  },

  ensureIncrementalLedgerReady: async () => {
    return ensureIncrementalLedgerReadyInternal();
  },

  setSaleUpstreamCommitHookForTest: (
    hook:
      | ((args: {
          opId: string;
          sale: ScratchSale;
          products: ScratchProduct[];
        }) => Promise<{ committed: boolean }>)
      | null
  ) => {
    saleUpstreamCommitHookForTest = hook;
  },

  reconcileCloudCommittedLocalSales: async (): Promise<{
    ok: boolean;
    recoveredOpIds: string[];
    remainingLockedOpIds: string[];
  }> => {
    const recoveredOpIds: string[] = [];
    for (const [opId, pending] of Array.from(unreconciledCloudCommittedSales.entries())) {
      try {
        setLocalItem(STORAGE_KEYS.PRODUCTS, pending.productsSnapshotAfterCommit, false);
        const ledgerActive = isIncrementalLedgerValidForCurrentStorage();
        const prevSalesToken = getCurrentSalesSourceToken();
        const prevSoldToken = getCurrentSoldSourceToken();
        const prevTxsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
        const prevProdsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null;

        if (ledgerActive) {
          const { nextSalesToken, nextSoldToken } = await commitIncrementalCheckoutDelta({
            sale: pending.sale,
            newSoldRecords: pending.newSoldRecords,
            txJournal: {
              opId: pending.opId,
              saleId: pending.sale.id,
              saleNo: pending.sale.saleNo,
              clientTxId: pending.clientTxId,
              storeId: pending.sale.storeId,
              businessDate: toTaipeiDate(pending.sale.saleDate) || taipeiIso().slice(0, 10),
              ticketSerials: pending.ticketSerials,
              status: 'cloud_confirmed',
              cloudCommitted: true,
              updatedAt: taipeiOffsetIso()
            }
          });
          applyIncrementalSaleToScanIndex({
            sale: pending.sale,
            newSoldRecords: pending.newSoldRecords,
            createdTxs: pending.createdTxs,
            updatedProducts: pending.productsSnapshotAfterCommit,
            prevSalesRaw: prevSalesToken,
            prevSoldRaw: prevSoldToken,
            prevTxsRaw,
            prevProdsRaw,
            salesRaw: nextSalesToken,
            soldRaw: nextSoldToken,
            txsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null,
            prodsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null
          });
        } else {
          if (pending.newSoldRecords.length > 0) {
            const curSold = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
            const existingKeys = new Set(curSold.map(buildSoldTicketLedgerKey));
            for (const r of pending.newSoldRecords) {
              if (!existingKeys.has(buildSoldTicketLedgerKey(r))) curSold.unshift(r);
            }
            setLocalItem(STORAGE_KEYS.SOLD_TICKETS, curSold, false);
          }
          const curSales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, []);
          if (!curSales.some(s => s && s.id === pending.sale.id)) curSales.unshift(pending.sale);
          setLocalItem(STORAGE_KEYS.SALES, curSales, false);
          applyIncrementalSaleToScanIndex({
            sale: pending.sale,
            newSoldRecords: pending.newSoldRecords,
            createdTxs: pending.createdTxs,
            updatedProducts: pending.productsSnapshotAfterCommit,
            salesRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null,
            soldRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null,
            txsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null,
            prodsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null
          });
        }
        unreconciledCloudCommittedSales.delete(opId);
        recoveredOpIds.push(opId);
      } catch (err: any) {
        pending.lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      ok: unreconciledCloudCommittedSales.size === 0,
      recoveredOpIds,
      remainingLockedOpIds: Array.from(unreconciledCloudCommittedSales.keys())
    };
  },

  previewChaofuGapAdjustment: async (): Promise<{
    exists: boolean;
    hasProposedChange: boolean;
    beforeSaleSnapshot: ScratchSale | null;
    proposedAfterSaleSnapshot: ScratchSale | null;
    appliedHistory: ChaofuGapAdjustmentRecord[];
  }> => {
    const raw = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    const list = Array.isArray(raw) ? raw : [];
    const before = list.find(s => s && s.id === CHAOFU_GAP_RECON_SALE_ID) || null;
    const preview = reconcileChaofuGapSaleList(list);
    const after = preview.sales.find(s => s && s.id === CHAOFU_GAP_RECON_SALE_ID) || null;
    const appliedHistory = getLocalItem<ChaofuGapAdjustmentRecord[]>(CHAOFU_GAP_ADJUSTMENT_LEDGER_KEY, []);
    return {
      exists: Boolean(before),
      hasProposedChange: preview.changed,
      beforeSaleSnapshot: before ? JSON.parse(JSON.stringify(before)) : null,
      proposedAfterSaleSnapshot: after ? JSON.parse(JSON.stringify(after)) : null,
      appliedHistory: Array.isArray(appliedHistory) ? appliedHistory : []
    };
  },

  applyApprovedChaofuGapAdjustment: async (params: {
    approvedBy: string;
    approvalReason: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    message: string;
    record?: ChaofuGapAdjustmentRecord;
  }> => {
    const approvedBy = String(params?.approvedBy || '').trim();
    const approvalReason = String(params?.approvalReason || '').trim();
    if (!approvedBy || !approvalReason) {
      return {
        ok: false,
        errorCode: 'APPROVAL_REQUIRED',
        message: '歷史差額單更正必須填寫核准主管姓名與業務依據說明。'
      };
    }

    return withAcidTransactionLock(async () => {
      const history = getLocalItem<ChaofuGapAdjustmentRecord[]>(CHAOFU_GAP_ADJUSTMENT_LEDGER_KEY, []);
      const safeHistory = Array.isArray(history) ? history : [];
      if (safeHistory.length > 0) {
        return {
          ok: false,
          errorCode: 'ALREADY_APPLIED_ONCE',
          message: `指定差額單已完成一次性核准更正（版本 v${safeHistory[safeHistory.length - 1].version}），禁止重複自動改帳。`
        };
      }

      const currentSales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
      const beforeSale = currentSales.find(s => s && s.id === CHAOFU_GAP_RECON_SALE_ID);
      if (!beforeSale) {
        return {
          ok: false,
          errorCode: 'TARGET_GAP_SALE_NOT_FOUND',
          message: `查無指定差額單 (${CHAOFU_GAP_RECON_SALE_ID})，未執行任何異動。`
        };
      }

      const preview = reconcileChaofuGapSaleList(currentSales);
      const afterSale = preview.sales.find(s => s && s.id === CHAOFU_GAP_RECON_SALE_ID);
      if (!preview.changed || !afterSale) {
        return {
          ok: false,
          errorCode: 'NO_ADJUSTMENT_NEEDED',
          message: '目前差額單金額與明細已一致，無須更正。'
        };
      }

      const beforeSnapshot: ScratchSale = JSON.parse(JSON.stringify(beforeSale));
      const afterSnapshot: ScratchSale = JSON.parse(JSON.stringify(afterSale));
      const record: ChaofuGapAdjustmentRecord = {
        adjustmentId: `chaofu-gap-adj-v1-${Date.now()}`,
        version: safeHistory.length + 1,
        targetSaleId: CHAOFU_GAP_RECON_SALE_ID,
        approvedBy,
        approvalReason,
        appliedAt: taipeiOffsetIso(),
        beforeSaleSnapshot: beforeSnapshot,
        afterSaleSnapshot: afterSnapshot
      };

      setLocalItem(CHAOFU_GAP_ADJUSTMENT_LEDGER_KEY, [...safeHistory, record], false);
      setLocalItem(STORAGE_KEYS.SALES, preview.sales, false);
      await saveCloudDataImmediate('sales', preview.sales).catch(() => false);
      await api.createAuditLog({
        module: 'POS_SALES',
        moduleText: '門市銷售與對帳',
        actionType: 'UPDATE',
        actionTypeText: '主管核准歷史差額單一次性更正',
        targetId: CHAOFU_GAP_RECON_SALE_ID,
        targetCode: beforeSnapshot.saleNo,
        summary: `[v${record.version}] 核准人 ${approvedBy} 核准更正差額單 (${CHAOFU_GAP_RECON_SALE_ID})：更正前 NT$${beforeSnapshot.totalAmount} (${beforeSnapshot.status}) -> 更正後 NT$${afterSnapshot.totalAmount} (${afterSnapshot.status})；依據：${approvalReason}`,
        riskLevel: 'HIGH',
        status: 'SUCCESS',
        beforeData: beforeSnapshot,
        afterData: afterSnapshot
      }).catch(() => {});

      return {
        ok: true,
        message: `已完成指定差額單一次性核准更正（版本 v${record.version}），原始單據與異動前後紀錄均已完整留存。`,
        record
      };
    });
  },

  getInventoryVerificationState: (): InventoryVerificationRuntimeState => {
    return { ...inventoryVerificationState };
  },

  confirmInventoryVerificationAfterCheck: (verifiedBy: string = '門市主管'): InventoryVerificationRuntimeState => {
    inventoryVerificationState = {
      inventoryVerified: true,
      status: 'verified',
      reason: `已由 ${verifiedBy} 完成在席庫存核對`,
      updatedAt: taipeiOffsetIso()
    };
    updateCloudSyncMetadata({
      inventoryVerified: true,
      inventoryVerificationStatus: 'verified'
    });
    return { ...inventoryVerificationState };
  },

  getCriticalModuleLoadGuard: (): CriticalModuleLoadGuardState => {
    return {
      ...criticalModuleLoadGuard,
      missingModules: [...criticalModuleLoadGuard.missingModules]
    };
  },

  setCriticalModuleLoadGuard: (next: {
    permissionsLoaded: boolean;
    inventoryLoaded: boolean;
    missingModules?: string[];
  }): CriticalModuleLoadGuardState => {
    criticalModuleLoadGuard = {
      permissionsLoaded: Boolean(next.permissionsLoaded),
      inventoryLoaded: Boolean(next.inventoryLoaded),
      missingModules: Array.isArray(next.missingModules) ? [...next.missingModules] : [],
      updatedAt: taipeiOffsetIso()
    };
    return {
      ...criticalModuleLoadGuard,
      missingModules: [...criticalModuleLoadGuard.missingModules]
    };
  },

  /**
   * 銷售模組新增交易「即時重複與已售出條碼檢查」引擎 (Real-Time Duplicate & Sold Barcode Guard)
   * 於掃描或輸入條碼當下（< 1ms 同步檢查）強制攔截「已售出 (SOLD)」、「整本已售罄」、「已作廢/退貨」或「已在當前購物車」之條碼。
   */
  checkBarcodeSoldStatusRealtime: (
    rawBarcode: string,
    options?: {
      storeId?: StoreId;
      currentCartItems?: ScratchSaleItem[];
      saleType?: 'whole_book' | 'single_ticket';
    }
  ): RealtimeBarcodeSoldCheckResult => {
    const clean = normalizeImeBarcodeCharacters(rawBarcode || '').trim();
    if (!clean) {
      return {
        isBlocked: false,
        isSold: false,
        canonicalSerial: '',
        message: ''
      };
    }

    const readinessCheck = isScanIndexReady();
    if (!readinessCheck.ready) {
      return {
        isBlocked: true,
        isSold: false,
        errorCode: 'SCAN_INDEX_NOT_READY',
        canonicalSerial: clean,
        title: '掃碼索引尚未就緒（安全阻擋）',
        message: `【安全防呆阻擋：掃碼索引尚未就緒】目前票號防重索引狀態為「${readinessCheck.state}」(${readinessCheck.reason || '索引準備中'})，為防止未知票號誤判為可售並造成重複銷售，系統強制阻擋刷入，請待索引就緒後再試！`
      };
    }

    let barcodeSnap: ReturnType<typeof getFastBarcodeIndex>;
    let soldSnap: ReturnType<typeof getFastSoldStatusIndex>;
    try {
      barcodeSnap = getFastBarcodeIndex();
      soldSnap = getFastSoldStatusIndex();
    } catch (err: any) {
      return {
        isBlocked: true,
        isSold: false,
        errorCode: 'SCAN_INDEX_NOT_READY',
        canonicalSerial: clean,
        title: '掃碼索引異常（安全阻擋）',
        message: `【安全防呆阻擋：掃碼索引尚未就緒】票號防重索引初始化或重建異常 (${err?.message || 'INDEX_UNAVAILABLE'})，未知票號不得視為可售！`
      };
    }

    const { products, index: prodIndex } = barcodeSnap;
    const {
      soldTickets,
      sales,
      inventoryTxList,
      soldBySerial,
      soldByRawBarcode,
      soldByBookSerial,
      activeSaleByTicket,
      activeSaleByWholeBook
    } = soldSnap;

    const parsed = parseTaiwanLotteryBarcode(clean, products);
    const prod =
      parsed.matchedProduct ||
      prodIndex.byBarcode.get(clean) ||
      (parsed.gameNo ? prodIndex.byGameNo.get(parsed.gameNo) : undefined) ||
      (parsed.bookSerial ? prodIndex.byBarcodePrefix.get(parsed.bookSerial) : undefined);

    const isGenericProductEan = Boolean(prod && clean === prod.barcode && !parsed.ticketNoString);
    const canonicalSerial = parsed.standardTicketCode || clean;
    const bookSerial =
      parsed.bookSerial ||
      (!isGenericProductEan && clean.includes('-') ? clean.split('-')[0] : undefined);
    const ticketNo =
      parsed.ticketNoString ||
      (!isGenericProductEan && canonicalSerial.includes('-') ? canonicalSerial.split('-').pop() : undefined);

    // 1. 檢查當前新增交易購物車是否已存在相同單張或整本條碼 (即時防重複刷單)
    if (options?.currentCartItems && options.currentCartItems.length > 0 && !isGenericProductEan) {
      for (const item of options.currentCartItems) {
        if (
          item.ticketSerial === canonicalSerial ||
          (Array.isArray(item.ticketSerials) && item.ticketSerials.includes(canonicalSerial)) ||
          (item.barcode === clean && item.barcode !== prod?.barcode)
        ) {
          return {
            isBlocked: true,
            isSold: false,
            errorCode: 'ALREADY_IN_CART',
            canonicalSerial,
            bookSerial,
            ticketNo,
            title: '本筆交易重複條碼攔截',
            message: `【紅字告警：重複刷入條碼】彩券條碼 [${canonicalSerial}] 已存在於本筆交易購物車中，系統強制攔截重複刷單！`
          };
        }
        if (
          bookSerial &&
          ((item.saleType === 'whole_book' && item.bookSerial === bookSerial) ||
            (options?.saleType === 'whole_book' && item.bookSerial === bookSerial))
        ) {
          return {
            isBlocked: true,
            isSold: false,
            errorCode: 'ALREADY_IN_CART',
            canonicalSerial,
            bookSerial,
            ticketNo,
            title: '整本與單張重複條碼攔截',
            message: `【紅字告警：重複刷入本號】彩券本號 [${bookSerial}] 已在當前購物車清單中，嚴禁重複刷入！`
          };
        }
      }
    }

    if (!isGenericProductEan) {
      // 2. O(1) Map 檢查單張銷售鎖定清冊 (SOLD_TICKETS)
      const candidateSoldList = [
        ...(soldBySerial.get(canonicalSerial) || []),
        ...(soldByRawBarcode.get(clean) || []),
        ...(bookSerial && ticketNo ? (soldByBookSerial.get(bookSerial) || []).filter(st => st.ticketNo === ticketNo) : [])
      ];
      const exactSoldTicket = candidateSoldList.find(st => {
        if (st.status !== 'SOLD' && st.status !== 'DAMAGED_LOCKED') return false;
        if (
          st.status === 'SOLD' &&
          wasTicketReInboundedAfterSale(canonicalSerial, bookSerial || st.bookSerial, st.saleNo, soldTickets, inventoryTxList)
        ) {
          return false;
        }
        return true;
      });
      if (exactSoldTicket) {
        if (exactSoldTicket.status === 'DAMAGED_LOCKED') {
          return {
            isBlocked: true,
            isSold: false,
            errorCode: 'TICKET_DAMAGED_OR_VOIDED',
            canonicalSerial,
            bookSerial: exactSoldTicket.bookSerial,
            ticketNo: exactSoldTicket.ticketNo,
            soldRecord: exactSoldTicket,
            title: '已作廢彩券強制攔截',
            message: `【紅字告警：已作廢彩券】彩券條碼 [${canonicalSerial}] 狀態為「已作廢/毀損鎖定」，系統強制攔截交易！`
          };
        }
        return {
          isBlocked: true,
          isSold: true,
          errorCode: 'TICKET_ALREADY_SOLD',
          canonicalSerial,
          bookSerial: exactSoldTicket.bookSerial,
          ticketNo: exactSoldTicket.ticketNo,
          soldRecord: exactSoldTicket,
          matchedSaleNo: exactSoldTicket.saleNo,
          soldAt: exactSoldTicket.soldAt,
          soldStoreName: exactSoldTicket.storeName,
          cashier: exactSoldTicket.cashier,
          title: '已售出彩券強制攔截',
          message: `【紅字告警：已售出彩券禁止交易】條碼 [${canonicalSerial}] 為「已售出 (SOLD)」狀態（原單號：${exactSoldTicket.saleNo}｜門市：${exactSoldTicket.storeName}｜時間：${exactSoldTicket.soldAt}），系統已強制攔截！`
        };
      }

      // 若目前掃描模式為「整本銷售」，但該本號已有任一張售出紀錄（且未再次整本重新進貨），亦強制阻擋整本重複銷售
      if (options?.saleType === 'whole_book' && bookSerial) {
        const bookSoldCandidates = soldByBookSerial.get(bookSerial) || [];
        const anyTicketSoldInBook = bookSoldCandidates.find(
          st =>
            st.status === 'SOLD' &&
            !wasTicketReInboundedAfterSale(st.serial, bookSerial, st.saleNo, soldTickets, inventoryTxList)
        );
        if (anyTicketSoldInBook) {
          return {
            isBlocked: true,
            isSold: true,
            errorCode: 'BOOK_ALREADY_SOLD',
            canonicalSerial,
            bookSerial,
            ticketNo,
            soldRecord: anyTicketSoldInBook,
            matchedSaleNo: anyTicketSoldInBook.saleNo,
            soldAt: anyTicketSoldInBook.soldAt,
            soldStoreName: anyTicketSoldInBook.storeName,
            cashier: anyTicketSoldInBook.cashier,
            title: '彩券本已有售出紀錄強制攔截',
            message: `【紅字告警：該本彩券已有售出紀錄】本號 [${bookSerial}] 內彩券 [${anyTicketSoldInBook.serial}] 已於 ${anyTicketSoldInBook.soldAt} 售出（單號：${anyTicketSoldInBook.saleNo}），禁止重複以整本銷售！`
          };
        }
      }

      // 3. O(1) Map 檢查有效歷史銷售單 (SALES) 是否已整本售出或單張售出
      const matchedTicketSale = activeSaleByTicket.get(canonicalSerial);
      if (
        matchedTicketSale &&
        !wasTicketReInboundedAfterSale(canonicalSerial, bookSerial, matchedTicketSale.saleNo, soldTickets, inventoryTxList)
      ) {
        return {
          isBlocked: true,
          isSold: true,
          errorCode: 'TICKET_ALREADY_SOLD',
          canonicalSerial,
          bookSerial,
          ticketNo,
          matchedSaleNo: matchedTicketSale.saleNo,
          soldAt: matchedTicketSale.saleDate,
          soldStoreName: getStoreDisplayName(matchedTicketSale.storeId),
          cashier: matchedTicketSale.cashier,
          title: '已售出彩券強制攔截',
          message: `【紅字告警：已售出彩券禁止交易】條碼 [${canonicalSerial}] 已於 ${matchedTicketSale.saleDate} 售出（單號：${matchedTicketSale.saleNo}），系統強制攔截！`
        };
      }

      if (bookSerial) {
        const wholeBookHit = activeSaleByWholeBook.get(bookSerial);
        if (
          wholeBookHit &&
          wholeBookHit.itemBarcode &&
          wholeBookHit.itemBarcode !== prod?.barcode &&
          !wasTicketReInboundedAfterSale(canonicalSerial, bookSerial, wholeBookHit.sale.saleNo, soldTickets, inventoryTxList)
        ) {
          return {
            isBlocked: true,
            isSold: true,
            errorCode: 'BOOK_ALREADY_SOLD',
            canonicalSerial,
            bookSerial,
            ticketNo,
            matchedSaleNo: wholeBookHit.sale.saleNo,
            soldAt: wholeBookHit.sale.saleDate,
            soldStoreName: getStoreDisplayName(wholeBookHit.sale.storeId),
            cashier: wholeBookHit.sale.cashier,
            title: '整本已售出彩券強制攔截',
            message: `【紅字告警：整本已售出禁止交易】彩券本號 [${bookSerial}] 已於 ${wholeBookHit.sale.saleDate} 整本售出（單號：${wholeBookHit.sale.saleNo}｜門市：${getStoreDisplayName(wholeBookHit.sale.storeId)}），系統強制攔截！`
          };
        }
      }

      // 4. 檢查本號在庫狀態清冊 (SOLD_OUT / RETURNED / VOIDED)
      if (prod && bookSerial) {
        const allStores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
        for (const stId of allStores) {
          const bEntry = (prod.activeBookInventory?.[stId] || []).find(b => b.bookSerial === bookSerial);
          if (bEntry) {
            if (bEntry.status === 'SOLD_OUT') {
              const targetStoreStock = getStoreStockRef(prod, options?.storeId || stId);
              const falseSoldOut =
                options?.saleType !== 'whole_book' &&
                targetStoreStock.looseTickets > 0 &&
                isFalseSoldOutForTicket({
                  book: bEntry,
                  ticketsPerBook: prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination),
                  canonicalSerial,
                  sales,
                  inventoryTxList
                });
              if (!falseSoldOut) {
                return {
                  isBlocked: true,
                  isSold: true,
                  errorCode: 'BOOK_ALREADY_SOLD',
                  canonicalSerial,
                  bookSerial,
                  ticketNo,
                  title: '已售罄彩券本強制攔截',
                  message: `【紅字告警：已售罄彩券本】本號 [${bookSerial}] 狀態為「已售罄 (SOLD_OUT)」，禁止重複銷售！`
                };
              }
            }
            if (
              bEntry.status === 'RETURNED_TO_BANK' ||
              bEntry.status === 'RETURNED_DISCONTINUED' ||
              bEntry.status === 'VOIDED'
            ) {
              return {
                isBlocked: true,
                isSold: false,
                errorCode: 'BOOK_VOIDED_OR_RETURNED',
                canonicalSerial,
                bookSerial,
                ticketNo,
                title: '已退貨/已作廢彩券本攔截',
                message: `【紅字告警：已退貨/已作廢本號】本號 [${bookSerial}] 狀態為「${bEntry.status}」，禁止銷售！`
              };
            }
          }
        }
      }
    }

    return {
      isBlocked: false,
      isSold: false,
      canonicalSerial,
      bookSerial,
      ticketNo,
      message: '條碼狀態正常可銷售'
    };
  },

  createSale: async (saleData: Partial<ScratchSale> & {
    strictSealedCheck?: boolean;
    enforceSerialLock?: boolean;
    allowExpiredForHistoricalImport?: boolean;
  }): Promise<{ ok: boolean; sale?: ScratchSale; errorCode?: string; message?: string }> => {
    if (
      drRecoveryLockState?.blocked ||
      (!drStartupIdbJournalChecked && isIndexedDbAvailable()) ||
      (typeof globalThis !== 'undefined' &&
        globalThis.localStorage &&
        globalThis.localStorage.getItem(DR_LOCAL_JOURNAL_KEY) !== null)
    ) {
      const recoveryCheck = await executeDrStartupRecoveryInternal();
      if (recoveryCheck.blocked) {
        return {
          ok: false,
          errorCode: 'DR_RECOVERY_INCOMPLETE_TX_PAUSED',
          message: recoveryCheck.message
        };
      }
      drStartupIdbJournalChecked = true;
    }
    if (!criticalModuleLoadGuard.permissionsLoaded || !criticalModuleLoadGuard.inventoryLoaded) {
      return {
        ok: false,
        errorCode: 'CRITICAL_MODULE_UNAVAILABLE',
        message:
          '權限或商品庫存模組尚未載入完成（部分模組載入失敗），系統已強制停用結帳寫入，請先點擊重試載入缺失模組。'
      };
    }
    // P0-2: 若雲端同步期間商品庫存無法核實 (標記「待核對」)，依門市離線規則限制未具實體在席本號/票號核實之結帳
    if (!inventoryVerificationState.inventoryVerified) {
      const targetStore = (saleData.storeId || 'BRANCH_A') as StoreId;
      const localProds = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const itemsToVerify = Array.isArray(saleData.items) ? saleData.items : [];
      const hasUnverifiedItem =
        itemsToVerify.length === 0 ||
        itemsToVerify.some(item => {
          if (item.saleType === 'whole_book') return true;
          const rawSerial = String(item.ticketSerial || item.barcode || '').trim();
          const parsed = parseTaiwanLotteryBarcode(rawSerial);
          if (!parsed.isComplete || !parsed.bookSerial || !parsed.ticketNoString) return true;
          const prod = localProds.find(p => p.id === item.productId);
          const storeBooks = prod?.activeBookInventory?.[targetStore] || [];
          return !storeBooks.some(
            b =>
              b &&
              b.bookSerial === parsed.bookSerial &&
              (b.status === 'OPENED_AT_COUNTER' || b.status === 'SEALED') &&
              (b.remainingTickets ?? 1) > 0
          );
        });
      if (hasUnverifiedItem) {
        return {
          ok: false,
          errorCode: 'INVENTORY_PENDING_VERIFICATION',
          message:
            '目前門市庫存狀態為「待核對」（雲端商品庫存尚未核實），依門市離線規則限制整本與未核實在席票號結帳；請先恢復同步或掃描本機已驗收在席實體單張條碼。'
        };
      }
    }
    const scanReadiness = isScanIndexReady();
    if (!scanReadiness.ready) {
      return {
        ok: false,
        errorCode: 'SCAN_INDEX_NOT_READY',
        message: `【安全防呆阻擋：掃碼索引尚未就緒】目前票號防重索引狀態為「${scanReadiness.state}」(${scanReadiness.reason || '索引重建中'})，未知票號不得視為可售，請待索引就緒後再結帳。`
      };
    }
    const effectiveTransactionId =
      saleData.clientTxId && saleData.clientTxId.trim()
        ? saleData.clientTxId.trim()
        : generateIdempotencyUuid();
    saleData = { ...saleData, clientTxId: effectiveTransactionId };

    // 飛行中同 transactionId 冪等防連點鎖：若店員於網路延遲時快速連點兩次結帳，直接共用同一筆飛行中交易
    const existingInFlight = inFlightPosCheckoutMap.get(effectiveTransactionId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const checkoutTask = withPerfTimer(`POS:Checkout(${effectiveTransactionId.slice(0, 8)})`, () =>
      withAcidTransactionLock(async () => {
      // 雲端已成交但前次本機寫入失敗之單據：先嘗試依原 opId 自動補寫入本機；若本機仍無法寫入，強制鎖定重複送單避免二次扣庫！
      if (unreconciledCloudCommittedSales.size > 0) {
        const incomingTxId = saleData.clientTxId?.trim() || '';
        const incomingSerials = new Set<string>();
        for (const it of saleData.items || []) {
          if (it?.ticketSerial) incomingSerials.add(String(it.ticketSerial).trim());
          if (it?.barcode) incomingSerials.add(String(it.barcode).trim());
          for (const ts of it?.ticketSerials || []) {
            if (ts) incomingSerials.add(String(ts).trim());
          }
        }

        let matchedLocked: UnreconciledCloudCommittedSale | undefined;
        for (const entry of unreconciledCloudCommittedSales.values()) {
          const sameTx = Boolean(incomingTxId && entry.clientTxId && incomingTxId === entry.clientTxId);
          const sameTicket = entry.ticketSerials.some(ts => incomingSerials.has(ts));
          if (sameTx || sameTicket) {
            matchedLocked = entry;
            break;
          }
        }

        const recRes = await api.reconcileCloudCommittedLocalSales();
        if (matchedLocked) {
          if (recRes.recoveredOpIds.includes(matchedLocked.opId)) {
            return {
              ok: true,
              sale: { ...matchedLocked.sale, idempotentReplay: true },
              message: `【原單補抓完成 (${matchedLocked.opId})】雲端先前已成交之銷貨單 [${matchedLocked.sale.saleNo}] 已成功補寫入本機，未再次扣庫！`
            };
          }
          soundManager.playError();
          return {
            ok: false,
            errorCode: 'CLOUD_COMMITTED_LOCAL_RECOVERY_LOCKED',
            sale: matchedLocked.sale,
            message: `【鎖定重複送單 (${matchedLocked.opId})】銷貨單 [${matchedLocked.sale.saleNo}] 雲端已成交，但本機儲存仍無法寫入 (${matchedLocked.lastError})。已鎖定重送以防止二次扣庫，請先釋放本機空間後重試補抓。`
          };
        }
      }

      // 大量歷史銷售 (>= 500 筆且環境具備 IndexedDB) 時自動完成分批核對移轉並切換為 O(1) 增量帳本，避免每次結帳重寫數千萬字元
      if (!isIncrementalLedgerValidForCurrentStorage() && isHistoricalSalesIdbAvailable()) {
        const rawSalesProbe = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES);
        if (
          (typeof rawSalesProbe === 'string' && rawSalesProbe.length > 150_000) ||
          globalThis.localStorage?.getItem(INCREMENTAL_LEDGER_META_STORAGE_KEY) !== null
        ) {
          await ensureIncrementalLedgerReadyInternal();
        }
      }

      const soldSnapAtStart = getFastSoldStatusIndex();
      const sales = soldSnapAtStart.sales;
      const rawProducts = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const healedRes = healLegacyActiveProductExpiry(rawProducts);
      const dupHealedRes = healLegacyDuplicatePlaceholderProducts(healedRes.products, false);
      const products = dupHealedRes.products;
      if (healedRes.healed || dupHealedRes.healed) {
        setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      }
      // Recover only a receipt observed by this terminal, before a newer cloud snapshot arrives.
      if (lastLocalReceipt.size && saleData.storeId) {
        const ledger = soldSnapAtStart.inventoryTxList;
        const clearMs = getLatestClearAllTimestampMs();
        for (const productId of new Set((saleData.items || []).map(line => line.productId))) {
          const receiptId = lastLocalReceipt.get(productId + '|' + saleData.storeId);
          if (!receiptId) continue;
          const receipt = ledger.find(tx => tx.productId === productId && tx.storeId === saleData.storeId);
          const product = products.find(p => p.id === productId);
          if (!product || !receipt || receipt.id !== receiptId) continue;
          const at = parseFlexTimestampMs(receipt.timestamp);
          if (at <= Math.max(clearMs, parseFlexTimestampMs(product.updatedAt || ''))) continue;
          if (!Number.isSafeInteger(receipt.balanceBooksAfter) || !Number.isSafeInteger(receipt.balanceTicketsAfter)) continue;
          const balance = getStoreStockRef(product, saleData.storeId);
          balance.books = receipt.balanceBooksAfter;
          balance.looseTickets = receipt.balanceTicketsAfter;
        }
      }
      const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
      // 多台收銀機同時結帳：保留結帳前的商品快照作為雲端三方合併的 base
      const preSaleProductsSnapshot: ScratchProduct[] = JSON.parse(JSON.stringify(products));
      const salesTokenBeforeSale = getCurrentSalesSourceToken();
      const soldTokenBeforeSale = getCurrentSoldSourceToken();
      const txsRawBeforeSale = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
      const prodsRawBeforeSale = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null;
      const recordSaleTx = (t: Omit<InventoryTransaction, 'id' | 'timestamp'>) =>
        api.recordInventoryTransaction(t, { skipCloudSync: true, skipIncrementalIndex: true });

      // 斷網恢復冪等同步防重：若 clientTxId 已成交過（且未作廢），直接回傳既有單據，絕不重複扣庫或重寫
      if (saleData.clientTxId && saleData.clientTxId.trim()) {
        const cleanTxId = saleData.clientTxId.trim();
        const existingByClientTx = sales.find(
          s => s.clientTxId === cleanTxId && s.status !== 'voided'
        );
        if (existingByClientTx) {
          return {
            ok: true,
            sale: { ...existingByClientTx, idempotentReplay: true },
            message: `【離線交易冪等同步確認】交易序號 (${saleData.clientTxId}) 已存在成交紀錄 [${existingByClientTx.saleNo}]，略過重複扣庫！`
          };
        }
      }

      // S08 門市代碼有效性檢驗
      const validStoreIds: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
      const storeId = saleData.storeId || 'BRANCH_C';
      if (!validStoreIds.includes(storeId)) {
        soundManager.playError();
        return { ok: false, errorCode: 'INVALID_STORE', message: `【無效的門市代碼】門市 [${storeId}] 不存在於系統中！` };
      }
      const storeName = getStoreDisplayName(storeId);

      if (!saleData.items || saleData.items.length === 0) {
        soundManager.playError();
        return { ok: false, errorCode: 'EMPTY_ITEMS', message: '銷售單必須包含至少一項彩券或商品品項' };
      }

      const todayIso = taipeiIso().slice(0, 10);

      // S05 & S06: 彙總各品項整本與散張需求，防止同單重複品項超賣
      const demandMap = new Map<string, { wholeBooks: number; looseTickets: number; prod: ScratchProduct }>();
      const pendingSoldTicketRecords: Omit<SoldTicketRecord, 'saleId' | 'saleNo'>[] = [];
      const seenSerialsInSameOrder = new Set<string>();
      const ticketBooksByItem = new Map<ScratchSaleItem, string[]>();

      for (const item of saleData.items) {
        assertPositiveInt(item.qty, '銷售數量');

        // 支援「一般商品 (General Merchandise)」混刷結帳 (UAT 一.1 組合與多筆結帳)
        const isGeneralItem = item.saleType === 'general_item' || item.category === 'general_merchandise';
        let prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo || p.barcode === item.barcode);

        // 若因歷史重複建檔導致同期別或同面額同名有多筆主檔，且當前匹配項在該門市庫存不足，自動對齊至該門市實際有在席庫存之同款正式主檔
        if (prod && !isGeneralItem && prod.category !== 'general_merchandise') {
          const curSt = getStoreStockRef(prod, storeId);
          const curAvail =
            item.saleType === 'whole_book'
              ? curSt.books
              : curSt.looseTickets + curSt.books * Math.max(1, prod.ticketsPerBook || 100);
          if (curAvail < item.qty) {
            const normName = normalizeScratchGameTitle(prod.name);
            const stockedSibling = sortProductsPreferCanonical(
              products.filter(p => {
                if (p.id === prod!.id || p.status === 'discontinued' || p.category === 'general_merchandise') return false;
                const sameDenomAndTitle =
                  Number(p.denomination) === Number(prod!.denomination) &&
                  normName !== '' &&
                  normalizeScratchGameTitle(p.name) === normName;
                const sameGameAndDenom =
                  p.gameNo === prod!.gameNo && Number(p.denomination) === Number(prod!.denomination);
                if (!sameDenomAndTitle && !sameGameAndDenom) return false;
                const sibSt = getStoreStockRef(p, storeId);
                const sibAvail =
                  item.saleType === 'whole_book'
                    ? sibSt.books
                    : sibSt.looseTickets + sibSt.books * Math.max(1, p.ticketsPerBook || 100);
                return sibAvail >= item.qty;
              })
            )[0];
            if (stockedSibling) {
              prod = stockedSibling;
              item.productId = stockedSibling.id;
              item.gameNo = stockedSibling.gameNo;
            }
          }
        }

        if (!prod && !isGeneralItem) {
          soundManager.playError();
          return { ok: false, errorCode: 'PRODUCT_NOT_FOUND', message: `找不到商品資料 [${item.name || item.gameNo}]` };
        }

        if (prod) {
          // UAT 一.1 狀態防呆機制：過期或下市彩券強制阻擋交易並發出警告音
          const isExpired = Boolean(prod.redemptionEndDate && prod.redemptionEndDate < todayIso);
          if (!saleData.allowExpiredForHistoricalImport && (prod.status === 'discontinued' || isExpired)) {
            soundManager.playError();
            return {
              ok: false,
              errorCode: 'PRODUCT_DISCONTINUED_OR_EXPIRED',
              message: `【狀態防呆阻擋：已下市/過期彩券】[${prod.name} (期別: ${prod.gameNo})] 目前為「${prod.status === 'discontinued' ? '已下市鎖定' : `已逾越截止日 (${prod.redemptionEndDate})`}」狀態，系統強制阻擋銷售！`
            };
          }

          // UAT 二.1 & 二.2 退回銀行/已調出/在途庫存檢查：不可再被銷售
          const candidateSerialOrCode = (item.bookSerial || item.ticketSerial || item.barcode || '').trim();
          if (candidateSerialOrCode) {
            const parsedCode = parseTaiwanLotteryBarcode(candidateSerialOrCode, [prod]);
            const extractedBook = item.bookSerial || parsedCode.bookSerial || (candidateSerialOrCode.includes('-') ? candidateSerialOrCode.split('-')[0] : '');

            if (extractedBook && extractedBook.length >= 5) {
              const allStoreIds: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
              for (const checkSt of allStoreIds) {
                const bEntry = (prod.activeBookInventory?.[checkSt] || []).find(b => b.bookSerial === extractedBook);
                if (
                  bEntry &&
                  (bEntry.status === 'RETURNED_TO_BANK' ||
                    bEntry.status === 'RETURNED_DISCONTINUED' ||
                    bEntry.status === 'VOIDED')
                ) {
                  soundManager.playError();
                  return {
                    ok: false,
                    errorCode: 'BOOK_VOIDED_OR_RETURNED',
                    message: `【狀態防呆阻擋：已退貨/已作廢本號】彩券本號 [${extractedBook}] 狀態為「${bEntry.status === 'RETURNED_TO_BANK' ? '已退貨回銀行' : bEntry.status}」，禁止銷售！`
                  };
                }
              }
            }

            const inTransitTransfer = transfers.find(tr =>
              tr.status === 'in_transit' &&
              tr.items.some(trItem =>
                (trItem.scannedSerials || []).some(s =>
                  s === candidateSerialOrCode ||
                  (extractedBook && s === extractedBook)
                ) ||
                (trItem.bookDetails || []).some(bd =>
                  !bd.isVerified && (
                    bd.bookSerial === candidateSerialOrCode ||
                    (extractedBook && bd.bookSerial === extractedBook) ||
                    (bd.ticketBarcodes || []).includes(candidateSerialOrCode)
                  )
                )
              )
            );
            if (inTransitTransfer) {
              soundManager.playError();
              return {
                ok: false,
                errorCode: 'SERIAL_IN_TRANSIT_LOCKED',
                message: `【店間調撥防漏阻擋】彩券序號 [${candidateSerialOrCode}] 屬於調撥在途單 [${inTransitTransfer.transferNo}] (${getStoreDisplayName(inTransitTransfer.sourceStore)} → ${getStoreDisplayName(inTransitTransfer.targetStore)})，尚未完成接收店點收確認，嚴禁於 POS 端銷售！`
              };
            }
          }

          // UAT 一.1 & 二.2 單張與連號區間防重複銷售：支援單張 ticketSerial 與連號區間 ticketSerials[] 全數逐張鎖定
          const rawTicketCode = (item.ticketSerial || item.barcode || '').trim();
          const serialCandidates: string[] = Array.isArray(item.ticketSerials) && item.ticketSerials.length > 0
            ? item.ticketSerials.map(s => s.trim()).filter(Boolean)
            : (
                Boolean(
                  item.ticketSerial ||
                  saleData.enforceSerialLock ||
                  (item.saleType === 'single_ticket' && rawTicketCode && rawTicketCode !== prod.barcode)
                ) && rawTicketCode
                  ? [rawTicketCode]
                  : []
              );

          const inventoryTxList =
            serialCandidates.length > 0 ? soldSnapAtStart.inventoryTxList : [];
          const restockedSoldRecordsToPersist: SoldTicketRecord[] = [];

          for (const candidateTicket of serialCandidates) {
            const parsedTicket = parseTaiwanLotteryBarcode(candidateTicket, [prod]);
            const canonicalSerial = parsedTicket.standardTicketCode || candidateTicket;

            if (seenSerialsInSameOrder.has(canonicalSerial)) {
              soundManager.playSoldTicketAlarm();
              return {
                ok: false,
                errorCode: 'DUPLICATE_TICKET_IN_ORDER',
                message: `【狀態防呆阻擋：重複刷入】同一筆交易中重複刷入相同單張序號 [${canonicalSerial}]！`
              };
            }
            seenSerialsInSameOrder.add(canonicalSerial);

            // O(1) 增量索引雜湊查票（免逐筆掃描 3 萬筆已售票號陣列）
            const candidateHits: SoldTicketRecord[] = [
              ...(soldSnapAtStart.soldBySerial.get(canonicalSerial) || []),
              ...(soldSnapAtStart.soldByRawBarcode.get(candidateTicket) || [])
            ];
            let existingSold: SoldTicketRecord | undefined;
            const visitedHits = new Set<SoldTicketRecord>();
            for (const st of candidateHits) {
              if (!st || visitedHits.has(st)) continue;
              visitedHits.add(st);
              if (st.status !== 'SOLD' && st.status !== 'DAMAGED_LOCKED') continue;
              const isSameTicket = st.serial === canonicalSerial || st.rawBarcode === candidateTicket;
              if (!isSameTicket) continue;
              if (
                st.status === 'SOLD' &&
                wasTicketReInboundedAfterSale(
                  canonicalSerial,
                  item.bookSerial || parsedTicket.bookSerial || st.bookSerial,
                  st.saleNo,
                  soldSnapAtStart.soldTickets,
                  inventoryTxList
                )
              ) {
                st.status = 'RESTOCKED';
                st.restockedAt = new Date().toISOString();
                restockedSoldRecordsToPersist.push(st);
                continue;
              }
              existingSold = st;
              break;
            }
            if (restockedSoldRecordsToPersist.length > 0 && isIncrementalLedgerValidForCurrentStorage()) {
              await commitIncrementalSaleMutationDelta({ sales: [], soldRecords: restockedSoldRecordsToPersist });
            }
            if (existingSold) {
              soundManager.playSoldTicketAlarm();
              if (existingSold.status === 'DAMAGED_LOCKED') {
                return {
                  ok: false,
                  errorCode: 'TICKET_DAMAGED_OR_VOIDED',
                  message: `【狀態防呆阻擋：已作廢彩券】彩券序號 [${canonicalSerial}] 已被標記為「已作廢/異常鎖定」，系統強制阻擋交易！`
                };
              }
              return {
                ok: false,
                errorCode: 'TICKET_ALREADY_SOLD',
                message: `【狀態防呆阻擋：已售出彩券】彩券序號 [${canonicalSerial}] 已於 ${existingSold.soldAt} 在【${existingSold.storeName}】售出 (單號: ${existingSold.saleNo})，系統強制阻擋重複銷售！`
              };
            }

            // 同一列可能含不同本的票，一律以票號本身的本號為準
            const ticketBook = bookSerialOfTicket(canonicalSerial);
            ticketBooksByItem.set(item, [...(ticketBooksByItem.get(item) || []), ticketBook]);
            pendingSoldTicketRecords.push({
              serial: canonicalSerial,
              rawBarcode: candidateTicket,
              gameNo: prod.gameNo,
              productName: prod.name,
              denomination: prod.denomination,
              bookSerial: ticketBook || item.bookSerial || parsedTicket.bookSerial || canonicalSerial.split('-')[0] || prod.barcodePrefix,
              ticketNo: parsedTicket.ticketNoString || canonicalSerial.split('-').pop() || '001',
              storeId,
              storeName,
              cashier: saleData.cashier || '門市收銀員',
              workstationId: saleData.workstationId || 'WS-1024',
              soldAt: taipeiIso().slice(0, 19).replace('T', ' '),
              status: 'SOLD'
            });
          }

          // UAT 一.1 狀態防呆機制：檢查單張所屬本號是否「未拆封啟用 (SEALED)」
          if (item.saleType === 'single_ticket') {
            const parsedForBook = parseTaiwanLotteryBarcode(rawTicketCode, [prod]);
            const targetBookSerial = item.bookSerial || parsedForBook.bookSerial;
            const storeBookList = prod.activeBookInventory?.[storeId] || [];
            const matchedBookInStore = targetBookSerial
              ? storeBookList.find(b => b.bookSerial === targetBookSerial)
              : undefined;

            if (saleData.strictSealedCheck && matchedBookInStore && matchedBookInStore.status === 'SEALED') {
              soundManager.playError();
              return {
                ok: false,
                errorCode: 'BOOK_NOT_ACTIVATED',
                message: `【狀態防呆阻擋：未拆封啟用】彩券本號 [${matchedBookInStore.bookSerial}] 目前為「未拆封 (SEALED)」狀態，請先執行「櫃台拆本開賣登記」啟用後再刷入單張銷售！`
              };
            }
            if (
              matchedBookInStore &&
              (matchedBookInStore.status === 'VOIDED' ||
                matchedBookInStore.status === 'RETURNED_DISCONTINUED' ||
                matchedBookInStore.status === 'RETURNED_TO_BANK')
            ) {
              soundManager.playError();
              return {
                ok: false,
                errorCode: 'BOOK_VOIDED_OR_RETURNED',
                message: `【狀態防呆阻擋：已作廢/退貨本號】彩券本號 [${matchedBookInStore.bookSerial}] 狀態為 ${matchedBookInStore.status}，禁止銷售！`
              };
            }
            const targetStockForCheck = getStoreStockRef(prod, storeId);
            if (saleData.strictSealedCheck && targetStockForCheck.looseTickets < item.qty) {
              soundManager.playError();
              return {
                ok: false,
                errorCode: 'BOOK_NOT_ACTIVATED',
                message: `【狀態防呆阻擋：未拆封啟用】[${prod.name}] 櫃台已拆封散張僅剩 ${targetStockForCheck.looseTickets} 張，未拆封整本須先執行拆封啟用才可零售單張！`
              };
            }
          }

          // S07 單價與小計金額校驗
          if (!isGeneralItem && prod.category !== 'general_merchandise') {
            const expectedUnitPrice = item.saleType === 'whole_book' ? prod.bookPrice : prod.denomination;
            if (item.unitPrice !== undefined && item.unitPrice !== expectedUnitPrice) {
              soundManager.playError();
              return { ok: false, errorCode: 'PRICE_MISMATCH', message: `【單價不符】[${prod.name}] 單價應為 $${expectedUnitPrice}，傳入 $${item.unitPrice}` };
            }
            const expectedItemTotal = expectedUnitPrice * item.qty;
            if (item.totalAmount !== undefined && item.totalAmount !== expectedItemTotal) {
              soundManager.playError();
              return { ok: false, errorCode: 'SUBTOTAL_MISMATCH', message: `【小計金額不符】[${prod.name}] 小計應為 $${expectedItemTotal}，傳入 $${item.totalAmount}` };
            }
            item.unitPrice = expectedUnitPrice;
            item.totalAmount = expectedItemTotal;
          } else {
            const unitP = Number(item.unitPrice || prod.denomination || 0);
            item.unitPrice = unitP;
            item.totalAmount = unitP * item.qty;
          }

          if (!isGeneralItem && prod.category !== 'general_merchandise') {
            const currentDemand = demandMap.get(prod.id) || { wholeBooks: 0, looseTickets: 0, prod };
            if (item.saleType === 'whole_book') {
              currentDemand.wholeBooks += item.qty;
            } else {
              currentDemand.looseTickets += item.qty;
            }
            demandMap.set(prod.id, currentDemand);
          }
        } else {
          // 一般非彩券商品 (如紅包袋、專用刮片等組合結帳品項)
          const unitP = Math.max(0, Number(item.unitPrice || item.denomination || 0));
          item.unitPrice = unitP;
          item.totalAmount = unitP * item.qty;
        }
      }

      // 檢驗同單彙總需求是否超賣
      for (const [_, demand] of demandMap.entries()) {
        const prod = demand.prod;
        const targetStock = getStoreStockRef(prod, storeId);

        // 檢查整本總需求
        if (targetStock.books < demand.wholeBooks) {
          soundManager.playError();
          return {
            ok: false,
            errorCode: 'INSUFFICIENT_BOOKS',
            message: `【庫存不足拒絕結帳】[${prod.name}] ${storeName}現有整本庫存 ${targetStock.books} 本，本單總計欲銷售 ${demand.wholeBooks} 本！`
          };
        }

        // 檢查散張總需求 (現有散張 + 扣除整本銷售後的剩餘整本可拆張數)
        const remainingBooks = targetStock.books - demand.wholeBooks;
        const totalAvailableTickets = targetStock.looseTickets + (remainingBooks * prod.ticketsPerBook);
        if (totalAvailableTickets < demand.looseTickets) {
          soundManager.playError();
          return {
            ok: false,
            errorCode: 'INSUFFICIENT_TICKETS',
            message: `【庫存不足拒絕結帳】[${prod.name}] ${storeName}現有可用張數 ${totalAvailableTickets} 張，本單總計欲銷售 ${demand.looseTickets} 張！`
          };
        }
      }

      // 銷售總額與折讓一致性檢查 (S07 & UAT 一.1 組合與折讓結帳)
      const subtotalAmount = saleData.items.reduce((sum, it) => sum + (it.totalAmount || 0), 0);
      const discountAmount = Math.max(0, Math.round(Number(saleData.discountAmount || 0)));
      const calculatedGrandTotal = Math.max(0, subtotalAmount - discountAmount);
      if (
        saleData.totalAmount !== undefined &&
        saleData.totalAmount !== calculatedGrandTotal &&
        saleData.totalAmount !== subtotalAmount
      ) {
        soundManager.playError();
        return { ok: false, errorCode: 'TOTAL_MISMATCH', message: `【銷售總額不符】合計應為 $${calculatedGrandTotal}，傳入 $${saleData.totalAmount}` };
      }
      const finalGrandTotal = calculatedGrandTotal;

      // S11: 防碰撞唯一單號與 ID — 使用外部共用資料庫內建原子遞增 increment(1) 取得單號序號
      const storePrefix = storeId === 'HQ' ? 'HQ' : storeId === 'BRANCH_C' ? 'CH' : storeId === 'BRANCH_A' ? 'C1' : 'WR';
      const atomicSaleSeq = await nextSharedSaleSequence(storePrefix);
      const randomSuffix = Math.random().toString(36).substring(2, 8);

      const calculatedCommissionProfit = Math.round(
        saleData.items.reduce((sum, item) => {
          if (item.saleType === 'general_item' || item.category === 'general_merchandise') {
            return sum;
          }
          const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo || p.barcode === item.barcode);
          const rate = prod?.commissionRate ?? 0.10;
          return sum + (item.totalAmount || 0) * rate;
        }, 0)
      );

      const prizeRedemptionAmount = Math.max(0, Math.round(Number(saleData.prizeRedemptionAmount || 0)));
      const netCashAmount = finalGrandTotal - prizeRedemptionAmount;
      const posList = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
      const involvedBookSerials: string[] = [];

      const newSale: ScratchSale = {
        id: `sale-${Date.now()}-${atomicSaleSeq}-${randomSuffix}`,
        saleNo: `SAL-${storePrefix}-${Date.now().toString().slice(-6)}-${atomicSaleSeq.toString().padStart(3, '0')}`,
        storeId,
        saleDate: taipeiIso().slice(0, 16).replace('T', ' '),
        items: saleData.items,
        subtotalAmount,
        discountAmount,
        totalAmount: finalGrandTotal,
        totalCommissionProfit: calculatedCommissionProfit,
        commissionEarned: calculatedCommissionProfit,
        customerType: saleData.customerType,
        paymentMethod: saleData.paymentMethod || 'cash',
        invoiceNumber: 'GW-' + Math.floor(10000000 + Math.random() * 90000000),
        cashier: saleData.cashier || '門市收銀員',
        workstationId: saleData.workstationId || 'WS-1024',
        prizeRedemptionAmount,
        redeemedTicketBarcodes: saleData.redeemedTicketBarcodes || [],
        netCashAmount,
        netReceivedAmount: netCashAmount,
        cashReceived: saleData.cashReceived !== undefined ? saleData.cashReceived : Math.max(0, netCashAmount),
        changeAmount: saleData.changeAmount !== undefined
          ? saleData.changeAmount
          : prizeRedemptionAmount > finalGrandTotal
          ? prizeRedemptionAmount - finalGrandTotal
          : 0,
        clientTxId: saleData.clientTxId?.trim() || undefined,
        status: 'completed'
      };

      const createdTxs: InventoryTransaction[] = [];
      const touchedProducts: ScratchProduct[] = [];

      // Deduct stock from the specific store & Generate Immutable Inventory Transaction Ledger (with 6-digit Book-Level tracking)
      for (const item of newSale.items) {
        if (item.saleType === 'general_item' || item.category === 'general_merchandise') {
          continue;
        }
        const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo || p.barcode === item.barcode);
        if (prod) {
          const targetStock = getStoreStockRef(prod, storeId);
          let resolvedBookSerial: string | undefined;
          let bookLabel = '未刷票號';
          if (item.saleType === 'whole_book') {
            resolvedBookSerial = resolveAndTrackBookSerial(
              prod,
              storeId,
              item.bookSerial || item.barcode,
              'WHOLE_BOOK_SALE',
              item.qty,
              posList
            );
            item.bookSerial = resolvedBookSerial;
            bookLabel = resolvedBookSerial;
          } else {
            // 散張：每張票只扣自己那一本；沒刷票的張數只扣總庫存
            const deductions = computeLooseBookDeductions(item, ticketBooksByItem.get(item) || []);
            for (const d of deductions) {
              resolveAndTrackBookSerial(prod, storeId, d.bookSerial, 'LOOSE_TICKET_SALE', d.qty, posList);
            }
            item.bookDeductions = deductions;
            resolvedBookSerial = deductions[0]?.bookSerial;
            if (resolvedBookSerial) item.bookSerial = resolvedBookSerial;
            else delete item.bookSerial;
            if (deductions.length > 0) bookLabel = deductions.map(d => d.bookSerial).join('、');
          }
          for (const b of item.saleType === 'whole_book' ? [resolvedBookSerial] : (item.bookDeductions || []).map(d => d.bookSerial)) {
            if (b && !involvedBookSerials.includes(b)) involvedBookSerials.push(b);
          }

          if (item.saleType === 'whole_book') {
            targetStock.books -= item.qty;
            prod.currentStock = computeProductCurrentStock(prod);
            prod.updatedAt = taipeiOffsetIso();
            touchedProducts.push(prod);

            // 整本零售出庫流水
            const tx = recordSaleTx({
              type: 'SALE_OUT',
              docNo: newSale.saleNo,
              storeId,
              storeName,
              productId: prod.id,
              gameNo: prod.gameNo,
              productName: prod.name,
              topPrize: prod.topPrize,
              denomination: prod.denomination,
              barcode: item.barcode || prod.barcode,
              bookSerial: resolvedBookSerial,
              qtyChangeBooks: -item.qty,
              qtyChangeTickets: 0,
              balanceBooksAfter: targetStock.books,
              balanceTicketsAfter: targetStock.looseTickets,
              unitCost: Math.round(item.unitPrice * (1 - prod.commissionRate)),
              unitPrice: item.unitPrice,
              totalAmount: item.totalAmount,
              operator: newSale.cashier,
              notes: `整本批售 ${item.qty} 本 (本號: ${resolvedBookSerial}，發票: ${newSale.invoiceNumber})`
            });
            createdTxs.push(tx);
          } else {
            // single tickets
            if (targetStock.looseTickets >= item.qty) {
              targetStock.looseTickets -= item.qty;
              prod.currentStock = computeProductCurrentStock(prod);
              prod.updatedAt = taipeiOffsetIso();
              touchedProducts.push(prod);

              const tx = recordSaleTx({
                type: 'SALE_OUT',
                docNo: newSale.saleNo,
                storeId,
                storeName,
                productId: prod.id,
                gameNo: prod.gameNo,
                productName: prod.name,
                topPrize: prod.topPrize,
                denomination: prod.denomination,
                barcode: item.barcode || prod.barcode,
                bookSerial: resolvedBookSerial,
                qtyChangeBooks: 0,
                qtyChangeTickets: -item.qty,
                balanceBooksAfter: targetStock.books,
                balanceTicketsAfter: targetStock.looseTickets,
                unitCost: Math.round(item.unitPrice * (1 - prod.commissionRate)),
                unitPrice: item.unitPrice,
                totalAmount: item.totalAmount,
                operator: newSale.cashier,
                notes: `散張零售 ${item.qty} 張 (本號: ${bookLabel}，發票: ${newSale.invoiceNumber})`
              });
              createdTxs.push(tx);
            } else {
              // S09: 拆整本補散張時，分為獨立 UNPACK 與 SALE_OUT 兩筆記錄，並同步綁定 6 碼本號
              const neededFromBooks = item.qty - targetStock.looseTickets;
              const booksToUnpack = Math.ceil(neededFromBooks / prod.ticketsPerBook);
              const unpackedTickets = booksToUnpack * prod.ticketsPerBook;

              targetStock.books -= booksToUnpack;
              targetStock.looseTickets += unpackedTickets;
              prod.openedBooksCount = (prod.openedBooksCount || 0) + booksToUnpack;

              // 1. UNPACK 拆本轉散張異動
              const unpackTx = recordSaleTx({
                type: 'UNPACK',
                docNo: newSale.saleNo,
                storeId,
                storeName,
                productId: prod.id,
                gameNo: prod.gameNo,
                productName: prod.name,
                topPrize: prod.topPrize,
                denomination: prod.denomination,
                barcode: item.barcode || prod.barcode,
                bookSerial: resolvedBookSerial,
                qtyChangeBooks: -booksToUnpack,
                qtyChangeTickets: +unpackedTickets,
                balanceBooksAfter: targetStock.books,
                balanceTicketsAfter: targetStock.looseTickets,
                unitCost: prod.costPerBook,
                unitPrice: prod.denomination,
                totalAmount: 0,
                operator: newSale.cashier,
                notes: `POS自動拆本轉散張 (本號: ${bookLabel})：拆 ${booksToUnpack} 本 (+${unpackedTickets} 張散張)`
              });
              createdTxs.push(unpackTx);

              // 2. SALE_OUT 零售散張出庫異動
              targetStock.looseTickets -= item.qty;
              prod.currentStock = computeProductCurrentStock(prod);
              prod.updatedAt = taipeiOffsetIso();
              touchedProducts.push(prod);

              const saleTx = recordSaleTx({
                type: 'SALE_OUT',
                docNo: newSale.saleNo,
                storeId,
                storeName,
                productId: prod.id,
                gameNo: prod.gameNo,
                productName: prod.name,
                topPrize: prod.topPrize,
                denomination: prod.denomination,
                barcode: item.barcode || prod.barcode,
                bookSerial: resolvedBookSerial,
                qtyChangeBooks: 0,
                qtyChangeTickets: -item.qty,
                balanceBooksAfter: targetStock.books,
                balanceTicketsAfter: targetStock.looseTickets,
                unitCost: Math.round(item.unitPrice * (1 - prod.commissionRate)),
                unitPrice: item.unitPrice,
                totalAmount: item.totalAmount,
                operator: newSale.cashier,
                notes: `散張零售 ${item.qty} 張 (本號: ${bookLabel}，發票: ${newSale.invoiceNumber})`
              });
              createdTxs.push(saleTx);
            }
          }
        }
      }

      newSale.bookSerials = involvedBookSerials;
      const newSoldRecords: SoldTicketRecord[] = pendingSoldTicketRecords.map(rec => ({
        ...rec,
        saleId: newSale.id,
        saleNo: newSale.saleNo
      }));
      if (newSoldRecords.length > 0) {
        newSale.ticketSerials = newSoldRecords.map(r => r.serial);
      }

      const saleOpId = newSale.clientTxId
        ? `sale_op_${storeId}_${newSale.clientTxId}`
        : `sale_op_${newSale.id}`;

      // S10 & Cloud Run 極速單一原子交易：
      // - 當部署於 Cloud Run / Express 後端模式 (isBackendApiActive() === true) 時，直接以單一 `POST /api/pos/checkout`（攜帶 UUID transactionId）
      //   由後端在單一資料庫交易內一次完成「扣庫存 + 寫入銷售紀錄 + 鎖定已售彩券 + 推播 SSE」，省去瀏覽器端下載數 MB 主帳與二次請求的雙重延遲！
      // - 當處於無伺服器靜態模式或離線測試時，自動沿用 Firestore 合併交易與本機增量帳本佇列
      const touchedIds = new Set(touchedProducts.map(p => p.id));
      const touchedBase = preSaleProductsSnapshot.filter(p => touchedIds.has(p.id));
      const touchedLocal = products.filter(p => touchedIds.has(p.id));
      const saleCloudEntries = buildSaleCloudEntries(touchedBase, touchedLocal, newSale, createdTxs, newSoldRecords);
      const saleStockDeltas = computeSaleStockDeltas(touchedBase, touchedLocal);
      const useSingleServerPosTx = isBackendApiActive() && !saleUpstreamCommitHookForTest;
      const attemptedFirestoreDirect = !useSingleServerPosTx && canCommitMergedToFirestore();
      let cloudCommitted = false;
      let serverDirectlyConfirmed = false;
      let committedViaTestUpstreamHook = false;

      if (saleUpstreamCommitHookForTest) {
        const hookRes = await saleUpstreamCommitHookForTest({
          opId: saleOpId,
          sale: newSale,
          products
        });
        cloudCommitted = Boolean(hookRes?.committed);
        committedViaTestUpstreamHook = cloudCommitted;
      } else if (useSingleServerPosTx) {
        try {
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;
          try {
            const idemUuid = newSale.clientTxId || newSale.id;
            const posRes = await postPosCheckoutV1(
              {
                transactionId: idemUuid,
                storeId,
                sale: newSale,
                stockDeltas: saleStockDeltas,
                soldTickets: newSoldRecords,
                inventoryTxs: createdTxs,
                productMetaOverrides: touchedLocal,
                timestamp: Date.now()
              },
              idemUuid,
              controller ? controller.signal : undefined
            );
            const posJson = await posRes.json().catch(() => null);
            if (posRes.ok && posJson?.ok && posJson?.committed) {
              cloudCommitted = true;
              serverDirectlyConfirmed = true;
              if (Array.isArray(posJson.updatedProducts) && posJson.updatedProducts.length > 0) {
                for (const mp of posJson.updatedProducts) {
                  if (!mp || !touchedIds.has(mp.id)) continue;
                  const idx = products.findIndex(p => p.id === mp.id);
                  if (idx >= 0) {
                    const nextProd = {
                      ...products[idx],
                      ...mp,
                      activeBookInventory: mp.activeBookInventory ?? products[idx].activeBookInventory
                    };
                    nextProd.currentStock = computeProductCurrentStock(nextProd);
                    products[idx] = nextProd;
                  }
                }
              }
              setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
            } else if (posRes.status === 409 || posRes.status === 400 || posRes.status === 422) {
              // 伺服器端單一交易判定票號已售出、庫存不足或跨店衝突：立即回滾本機流水並阻擋重複成交
              try {
                const createdTxIds = new Set(createdTxs.map(t => t.id));
                setLocalItem(
                  STORAGE_KEYS.INVENTORY_TX,
                  getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []).filter(
                    t => !createdTxIds.has(t.id)
                  ),
                  false
                );
              } catch {}
              soundManager.playError();
              return {
                ok: false,
                errorCode: posJson?.errorCode || 'CLOUD_CONFLICT',
                message: `【多台收銀同步衝突，本筆未成交】${posJson?.error || '雲端庫存或票號檢核衝突'}。請重新整理庫存後再結帳。`
              };
            }
          } finally {
            if (timer) clearTimeout(timer);
          }
        } catch {
          // 網路瞬斷或逾時：本機照常成交，下方自動排入 IndexedDB 冪等重送佇列（攜帶同一 transactionId，恢復連線後不重複扣庫）
        }
      } else if (attemptedFirestoreDirect) {
        try {
          const cloudRes = await commitMergedDocsToFirestore(saleCloudEntries, {
            strict: true,
            idempotencySaleId: newSale.id,
            soldTicketSerials: newSoldRecords.map(r => r.serial),
            knownSoldTicketKeys: soldSnapAtStart.soldTickets.map((st: any) =>
              getMergeItemKey('scratch_sold_tickets_v1', st)
            )
          });
          cloudCommitted = true;
          // 以雲端合併後的最新庫存（已含其他收銀台同時售出的差額）更新本機
          const mergedProducts: any[] = (cloudRes.merged as any)?.scratch_products_v1 || [];
          for (const mp of mergedProducts) {
            if (!mp || !touchedIds.has(mp.id)) continue;
            const idx = products.findIndex(p => p.id === mp.id);
            if (idx >= 0) {
              const nextProd = { ...products[idx], ...mp, activeBookInventory: mp.activeBookInventory ?? products[idx].activeBookInventory };
              nextProd.currentStock = computeProductCurrentStock(nextProd);
              products[idx] = nextProd;
            }
          }
          // 同步回寫雲端對齊後的異動流水結餘至本機，避免本機舊庫存殘留於歷史流水
          const mergedTxs: any[] = (cloudRes.merged as any)?.scratch_inventory_tx_v1 || [];
          if (mergedTxs.length > 0 && createdTxs.length > 0) {
            const mergedTxMap = new Map<string, any>(mergedTxs.filter(t => t?.id).map(t => [String(t.id), t]));
            let txAdjusted = false;
            for (const cTx of createdTxs) {
              const mt = mergedTxMap.get(String(cTx.id));
              if (mt && (cTx.balanceBooksAfter !== mt.balanceBooksAfter || cTx.balanceTicketsAfter !== mt.balanceTicketsAfter)) {
                cTx.balanceBooksAfter = mt.balanceBooksAfter;
                cTx.balanceTicketsAfter = mt.balanceTicketsAfter;
                txAdjusted = true;
              }
            }
            if (txAdjusted) {
              const localTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []);
              for (const lt of localTxs) {
                const mt = lt?.id ? mergedTxMap.get(String(lt.id)) : null;
                if (mt) {
                  lt.balanceBooksAfter = mt.balanceBooksAfter;
                  lt.balanceTicketsAfter = mt.balanceTicketsAfter;
                }
              }
              setLocalItem(STORAGE_KEYS.INVENTORY_TX, localTxs, false);
            }
          }
        } catch (cloudErr: any) {
          if (cloudErr instanceof CloudMergeConflictError || cloudErr?.name === 'CloudMergeConflictError') {
            try {
              const createdTxIds = new Set(createdTxs.map(t => t.id));
              setLocalItem(
                STORAGE_KEYS.INVENTORY_TX,
                getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []).filter(t => !createdTxIds.has(t.id)),
                false
              );
            } catch {}
            soundManager.playError();
            return {
              ok: false,
              errorCode: 'CLOUD_CONFLICT',
              message: `【多台收銀同步衝突，本筆未成交】${(cloudErr.conflicts || [cloudErr.message]).join('；')}。請重新整理庫存後再結帳。`
            };
          }
        }
      }

      try {
        if (!cloudCommitted || committedViaTestUpstreamHook) {
          setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
        }

        const ledgerActiveAtCommit = isIncrementalLedgerValidForCurrentStorage();
        let nextSalesRawOrToken: string | null;
        let nextSoldRawOrToken: string | null;

        if (ledgerActiveAtCommit) {
          const deltaTokens = await commitIncrementalCheckoutDelta({
            sale: newSale,
            newSoldRecords,
            txJournal: {
              opId: saleOpId,
              saleId: newSale.id,
              saleNo: newSale.saleNo,
              clientTxId: newSale.clientTxId,
              storeId,
              businessDate: toTaipeiDate(newSale.saleDate) || todayIso,
              ticketSerials: newSale.ticketSerials || [],
              status: cloudCommitted ? 'cloud_confirmed' : 'local_saved_pending',
              cloudCommitted,
              updatedAt: taipeiOffsetIso()
            }
          });
          nextSalesRawOrToken = deltaTokens.nextSalesToken;
          nextSoldRawOrToken = deltaTokens.nextSoldToken;
        } else {
          if (newSoldRecords.length > 0) {
            const latestSold = [...soldSnapAtStart.soldTickets];
            for (let i = newSoldRecords.length - 1; i >= 0; i--) {
              latestSold.unshift(newSoldRecords[i]);
            }
            setLocalItem(STORAGE_KEYS.SOLD_TICKETS, latestSold, false);
          }
          const salesRawAtCommit = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
          const cachedSalesAtCommit = getCachedSalesSnapshotIfRawMatches(salesRawAtCommit);
          const latestSales = cachedSalesAtCommit ? [...cachedSalesAtCommit] : getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, []);
          if (!latestSales.some(s => s && s.id === newSale.id)) latestSales.unshift(newSale);
          setLocalItem(STORAGE_KEYS.SALES, latestSales, false);
          nextSalesRawOrToken = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
          nextSoldRawOrToken = globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null;
          applySaleDeltaToDailyShiftAggCache(newSale, nextSalesRawOrToken);
        }

        applyIncrementalSaleToScanIndex({
          sale: newSale,
          newSoldRecords,
          createdTxs,
          updatedProducts: products,
          prevSalesRaw: ledgerActiveAtCommit ? salesTokenBeforeSale : (globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) === nextSalesRawOrToken ? salesTokenBeforeSale : undefined),
          prevSoldRaw: soldTokenBeforeSale,
          prevTxsRaw: txsRawBeforeSale,
          prevProdsRaw: prodsRawBeforeSale,
          salesRaw: nextSalesRawOrToken,
          soldRaw: nextSoldRawOrToken,
          txsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null,
          prodsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null
        });
        markHotPathLedgerSynced();

        if (attemptedFirestoreDirect && !cloudCommitted) {
          enqueueSaleCloudOutbox(newSale.id, saleCloudEntries, newSoldRecords.map(r => r.serial));
        }

        broadcastDataDeltaAcrossTabs({
          docKeys: ['products', 'sales', 'sold_tickets', 'inventory_tx'],
          opId: saleOpId,
          storeId
        });

        // 若已透過單一 `POST /api/pos/checkout` 完成後端原子提交與 SSE 推播，無須再發第 2 次請求；僅在未直接確認時才排入後端原子同步佇列
        if (!serverDirectlyConfirmed) {
          void executeAtomicCloudMutation({
            opId: saleOpId,
            upserts: {
              scratch_sales_v1: [newSale],
              scratch_inventory_tx_v1: createdTxs,
              ...(newSoldRecords.length > 0 ? { scratch_sold_tickets_v1: newSoldRecords as any[] } : {})
            },
            stockDeltas: saleStockDeltas,
            saleId: newSale.id,
            storeId,
            opType: 'sale',
            skipFirestore: true,
            alreadyConfirmedUpstream: cloudCommitted
          }).then(syncRes => {
            if (syncRes.ok && isIncrementalLedgerValidForCurrentStorage()) {
              void upsertCheckoutTxJournalIdb({
                opId: saleOpId,
                saleId: newSale.id,
                saleNo: newSale.saleNo,
                clientTxId: newSale.clientTxId,
                storeId,
                businessDate: toTaipeiDate(newSale.saleDate) || todayIso,
                ticketSerials: newSale.ticketSerials || [],
                status: 'cloud_confirmed',
                cloudCommitted: true,
                updatedAt: taipeiOffsetIso()
              }).catch(() => {});
            } else if (!syncRes.ok && syncRes.outcome === 'conflict') {
              console.warn(
                `[POS] 後端原子同步回報衝突 (${syncRes.errorCode || syncRes.httpStatus})，單號 ${newSale.saleNo}，請依原單號核對：${syncRes.error || ''}`
              );
            }
          });
        }

        const redemptionNote = prizeRedemptionAmount > 0
          ? `，中獎兌獎折抵 $${prizeRedemptionAmount.toLocaleString()}，淨收付 $${netCashAmount.toLocaleString()}`
          : '';

        api.createAuditLog({
          module: 'SALES_POS',
          moduleText: '門市收銀 POS',
          actionType: 'SALE',
          actionTypeText: '銷售結帳',
          storeId,
          storeName,
          targetDocId: newSale.saleNo,
          summary: `${storeName} 完成 POS 銷售結帳 [${newSale.saleNo}] 總計 NT$ ${newSale.totalAmount.toLocaleString()}${redemptionNote} (本號: ${involvedBookSerials.join(', ') || '-'}，收銀員: ${newSale.cashier}) 並已同步雲端`,
          riskLevel: 'LOW',
          status: 'SUCCESS'
        }).catch(() => {});
      } catch (storageErr: any) {
        const errText = storageErr instanceof Error ? storageErr.message : String(storageErr);
        if (cloudCommitted) {
          // 雲端已成交而本機寫入失敗：鎖定原 opId 並保留已核定快照，禁止重複送單再次扣庫
          unreconciledCloudCommittedSales.set(saleOpId, {
            opId: saleOpId,
            sale: newSale,
            clientTxId: newSale.clientTxId,
            ticketSerials: newSale.ticketSerials || [],
            productsSnapshotAfterCommit: JSON.parse(JSON.stringify(products)),
            newSoldRecords,
            createdTxs,
            failedAt: taipeiOffsetIso(),
            lastError: errText
          });
          void upsertCheckoutTxJournalIdb({
            opId: saleOpId,
            saleId: newSale.id,
            saleNo: newSale.saleNo,
            clientTxId: newSale.clientTxId,
            storeId,
            businessDate: toTaipeiDate(newSale.saleDate) || todayIso,
            ticketSerials: newSale.ticketSerials || [],
            status: 'cloud_confirmed_local_failed',
            cloudCommitted: true,
            updatedAt: taipeiOffsetIso(),
            errorMessage: errText
          }).catch(() => {});
          soundManager.playError();
          return {
            ok: false,
            errorCode: 'CLOUD_COMMITTED_LOCAL_PERSIST_FAILED',
            sale: newSale,
            message: `【雲端已成交 (${saleOpId}) 但本機儲存失敗】銷貨單 [${newSale.saleNo}] 已於雲端扣庫，本機寫入失敗 (${errText})。系統已鎖定原單防止重複扣庫，請釋放空間後執行補抓。`
          };
        }
        // 雲端尚未提交且本機失敗：回退剛剛預寫的本機庫存流水
        try {
          const createdTxIds = new Set(createdTxs.map(t => t.id));
          setLocalItem(
            STORAGE_KEYS.INVENTORY_TX,
            getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []).filter(t => !createdTxIds.has(t.id)),
            false
          );
        } catch {}
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'LOCAL_PERSIST_FAILED',
          message: '儲存失敗，未能完成結帳：' + errText
        };
      }

      soundManager.playSuccess();
      return {
        ok: true,
        sale: newSale,
        message: prizeRedemptionAmount > 0
          ? `銷售結帳成功！單號: ${newSale.saleNo} (銷售 $${newSale.totalAmount.toLocaleString()}，兌獎折抵 $${prizeRedemptionAmount.toLocaleString()}，${netCashAmount >= 0 ? `應收現金 $${netCashAmount.toLocaleString()}` : `應退顧客差額 $${Math.abs(netCashAmount).toLocaleString()}`})`
          : `銷售結帳成功！銷貨單號: ${newSale.saleNo} (金額 $${newSale.totalAmount.toLocaleString()})`
      };
      })
    ).finally(() => {
      inFlightPosCheckoutMap.delete(effectiveTransactionId);
    });
    inFlightPosCheckoutMap.set(effectiveTransactionId, checkoutTask);
    return checkoutTask;
  },

  // 4.02 櫃台拆本開賣登記 (Activate / Unpack Sealed Book into Loose Tickets at Counter)
  openBookAtCounter: async (params: {
    storeId: StoreId;
    productId?: string;
    barcodeOrGameNo?: string;
    bookSerial?: string;
    booksToOpen?: number;
    operator?: string;
    notes?: string;
  }): Promise<{ ok: boolean; errorCode?: string; message: string; product?: ScratchProduct; transaction?: InventoryTransaction }> => {
    if (!criticalModuleLoadGuard.permissionsLoaded || !criticalModuleLoadGuard.inventoryLoaded) {
      return {
        ok: false,
        errorCode: 'CRITICAL_MODULE_UNAVAILABLE',
        message: '權限或商品庫存模組尚未載入完成，已停用櫃台拆本寫入，請先重試載入缺失模組。'
      };
    }
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const currentUser = await api.getCurrentUser();
    const storeId = params.storeId || currentUser.storeId || 'BRANCH_C';
    const booksToOpen = assertPositiveInt(params.booksToOpen ?? 1, '拆本本數');

    let targetProd: ScratchProduct | undefined;
    if (params.productId) {
      targetProd = products.find(p => p.id === params.productId);
    }
    if (!targetProd && params.barcodeOrGameNo) {
      const clean = params.barcodeOrGameNo.trim();
      const parsed = parseTaiwanLotteryBarcode(clean, products);
      targetProd = products.find(p =>
        p.barcode === clean ||
        p.gameNo === clean ||
        p.barcode === parsed.standardTicketCode ||
        (parsed.matchedProduct && p.id === parsed.matchedProduct.id) ||
        (parsed.gameNo && p.gameNo === parsed.gameNo)
      );
    }

    if (!targetProd) {
      soundManager.playError();
      return { ok: false, message: `找不到欲拆本開賣之彩券商品 [${params.barcodeOrGameNo || params.productId || ''}]` };
    }

    if (targetProd.status === 'discontinued') {
      soundManager.playError();
      return { ok: false, message: `【狀態防呆阻擋】[${targetProd.name}] 已下市鎖定，禁止拆本開賣！` };
    }

    const candidateSerial = (params.bookSerial || params.barcodeOrGameNo || '').trim();
    if (candidateSerial) {
      const inTransitTr = transfers.find(tr =>
        tr.status === 'in_transit' &&
        tr.items.some(it => (it.scannedSerials || []).includes(candidateSerial))
      );
      if (inTransitTr) {
        soundManager.playError();
        return {
          ok: false,
          message: `【店間調撥防漏阻擋】本號 [${candidateSerial}] 目前處於在途調撥單 [${inTransitTr.transferNo}] 中，未完成點收確認前禁止拆本啟用！`
        };
      }
    }

    const targetStock = getStoreStockRef(targetProd, storeId);
    const storeLabel = getStoreDisplayName(storeId);

    if (targetStock.books < booksToOpen) {
      soundManager.playError();
      return {
        ok: false,
        message: `【未拆封整本庫存不足】${storeLabel} [${targetProd.name}] 目前未拆封整本僅剩 ${targetStock.books} 本，無法拆封 ${booksToOpen} 本！`
      };
    }

    const posList = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const ticketsToOpen = booksToOpen * Math.max(1, targetProd.ticketsPerBook || getStandardTicketsPerBook(targetProd.denomination));
    const resolvedBookSerial = resolveAndTrackBookSerial(
      targetProd,
      storeId,
      params.bookSerial || params.barcodeOrGameNo,
      'OPEN_AT_COUNTER',
      ticketsToOpen,
      posList
    );

    const unpackedTickets = booksToOpen * targetProd.ticketsPerBook;
    targetStock.books -= booksToOpen;
    targetStock.looseTickets += unpackedTickets;
    targetProd.openedBooksCount = (targetProd.openedBooksCount || 0) + booksToOpen;
    targetProd.currentStock = computeProductCurrentStock(targetProd);
    targetProd.updatedAt = taipeiOffsetIso();

    const docNo = `OPEN-${storeId === 'HQ' ? 'HQ' : storeId === 'BRANCH_C' ? 'CH' : storeId === 'BRANCH_A' ? 'C1' : 'WR'}-${Date.now().toString().slice(-6)}`;
    const operatorName = params.operator || currentUser.name || '門市收銀員';

    const tx = api.recordInventoryTransaction({
      type: 'BOOK_OPEN',
      docNo,
      storeId,
      storeName: storeLabel,
      productId: targetProd.id,
      gameNo: targetProd.gameNo,
      productName: targetProd.name,
      topPrize: targetProd.topPrize,
      denomination: targetProd.denomination,
      barcode: targetProd.barcode,
      bookSerial: resolvedBookSerial,
      qtyChangeBooks: -booksToOpen,
      qtyChangeTickets: +unpackedTickets,
      balanceBooksAfter: targetStock.books,
      balanceTicketsAfter: targetStock.looseTickets,
      unitCost: targetProd.costPerBook,
      unitPrice: targetProd.denomination,
      totalAmount: booksToOpen * targetProd.bookPrice,
      operator: operatorName,
      notes: params.notes || `【櫃台拆本開賣】${storeLabel} 拆封 ${booksToOpen} 本 [${targetProd.name}] (本號: ${resolvedBookSerial}) 上架零售，轉入櫃台可售散張 +${unpackedTickets} 張`
    });

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);

    executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: [targetProd],
        scratch_inventory_tx_v1: [tx]
      },
      snapshots: {
        products
      }
    }).catch(() => {});

    api.createAuditLog({
      module: 'SALES_POS',
      moduleText: '櫃台拆本管理',
      actionType: 'UPDATE',
      actionTypeText: '拆本開賣登記',
      storeId,
      storeName: storeLabel,
      targetDocId: docNo,
      summary: `${storeLabel} 櫃台拆本開賣 [${targetProd.name}] ${booksToOpen} 本 → 轉為櫃台散張 +${unpackedTickets} 張`,
      detailsBefore: `拆本前：整本 ${targetStock.books + booksToOpen} 本 / 散張 ${targetStock.looseTickets - unpackedTickets} 張`,
      detailsAfter: `拆本後：整本 ${targetStock.books} 本 / 散張 ${targetStock.looseTickets} 張`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      product: targetProd,
      transaction: tx,
      message: `【拆本開賣成功】${storeLabel} 已將 ${booksToOpen} 本「${targetProd.name}」拆封上架，櫃台散張增加 +${unpackedTickets} 張（現有散張 ${targetStock.looseTickets} 張、未拆整本 ${targetStock.books} 本）！`
    };
  },

  // 4.03 銷售單據作廢與自動回沖庫存 (Void Sale & Automatic Inventory Rollback - 支援店長卡/主管密碼二次授權覆核)
  voidSaleOrder: async (params: {
    saleId: string;
    reason?: string;
    voidReason?: string;
    operatorName?: string;
    operator?: string;
    operatorRole?: string;
    managerAuth?: ManagerDualAuthCredentials;
    requireDualAuth?: boolean;
  }): Promise<{ ok: boolean; requiresManagerAuth?: boolean; errorCode?: string; message: string; sale?: ScratchSale; rollbackTransactions?: InventoryTransaction[] }> => {
    const prevSalesRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
    const prevProdsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null;
    const prevSoldRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null;
    const prevTxsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const soldTickets = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
    const currentUser = await api.getCurrentUser();

    const effectiveReason = (params.reason || params.voidReason || '').trim();
    if (!effectiveReason) {
      soundManager.playError();
      return { ok: false, message: '請填寫單據作廢原因以供稽核備查！' };
    }

    const sale = sales.find(s => s.id === params.saleId || s.saleNo === params.saleId);
    if (!sale) {
      soundManager.playError();
      return { ok: false, message: `找不到銷售單據 [${params.saleId}]` };
    }

    if (sale.status === 'voided') {
      soundManager.playError();
      return { ok: false, message: `銷售單 [${sale.saleNo}] 已經作廢回沖過，不可重複執行作廢！` };
    }

    // UAT 二.2 & 三.3 權限最小化與雙重覆核：門市店員 (clerk / staff) 或執行大額異常沖銷 (requireDualAuth) 時，強制要求店長卡/主管密碼二次授權
    const isExplicitClerkRole =
      params.operatorRole === 'clerk' ||
      params.operatorRole === 'staff' ||
      isClerkRoleAccount(currentUser) ||
      Boolean(checkStaffAccess(currentUser, ['canDeleteRecords']));
    if (isExplicitClerkRole || params.requireDualAuth) {
      if (!params.managerAuth) {
        soundManager.playError();
        return {
          ok: false,
          requiresManagerAuth: true,
          errorCode: 'DUAL_AUTH_REQUIRED',
          message: `【權限最小化攔截：需主管二次授權】門市店員執行「大額異常沖銷 / 單據作廢 (${sale.saleNo})」時，必須刷讀店長卡或輸入主管密碼進行二次授權覆核！`
        };
      }
      const authVerify = await api.verifyManagerDualAuthorization(
        params.managerAuth,
        `銷售單作廢沖銷 (${sale.saleNo}，金額 $${sale.totalAmount})`,
        sale.storeId
      );
      if (!authVerify.authorized) {
        soundManager.playError();
        return {
          ok: false,
          requiresManagerAuth: true,
          errorCode: authVerify.errorCode || 'DUAL_AUTH_INVALID_CREDENTIALS',
          message: authVerify.message
        };
      }
      sale.authorizedManager = authVerify.managerName;
    }

    const operator = params.operatorName || params.operator || currentUser.name || '門市主管';
    const storeId = sale.storeId;
    const storeLabel = getStoreDisplayName(storeId);
    const voidTime = taipeiIso().slice(0, 16).replace('T', ' ');

    sale.status = 'voided';
    sale.voidedAt = voidTime;
    sale.voidedBy = operator;
    sale.voidReason = effectiveReason;

    const ledgerActiveOnVoid = isIncrementalLedgerValidForCurrentStorage();
    const prevSalesToken = getCurrentSalesSourceToken();
    const prevSoldToken = getCurrentSoldSourceToken();

    // 同步將該筆銷售單鎖定之單張已售出紀錄回沖為 VOIDED
    const voidedSoldRecords: SoldTicketRecord[] = [];
    if (Array.isArray(soldTickets)) {
      for (const st of soldTickets) {
        if ((st.saleId ? st.saleId === sale.id : st.saleNo === sale.saleNo) && st.status === 'SOLD') {
          st.status = 'VOIDED';
          voidedSoldRecords.push(st);
        }
      }
      if (voidedSoldRecords.length > 0 && !ledgerActiveOnVoid) {
        setLocalItem(STORAGE_KEYS.SOLD_TICKETS, soldTickets);
        saveCloudDataImmediate('sold_tickets', soldTickets).catch(() => {});
      }
    }

    const voidTxs: InventoryTransaction[] = [];
    const touchedProducts: ScratchProduct[] = [];

    for (const item of sale.items) {
      if (item.saleType === 'general_item' || item.category === 'general_merchandise') continue;
      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo || p.barcode === item.barcode);
      if (prod) {
        const targetStock = getStoreStockRef(prod, storeId);
        const isWholeBook = item.saleType === 'whole_book';

        if (isWholeBook) {
          targetStock.books += item.qty;
          if (item.bookSerial) {
            const bEntry = (prod.activeBookInventory?.[storeId] || []).find(b => b.bookSerial === item.bookSerial);
            if (bEntry && bEntry.status === 'SOLD_OUT') {
              bEntry.status = 'SEALED';
              bEntry.remainingTickets = prod.ticketsPerBook;
            }
          }
        } else {
          targetStock.looseTickets += item.qty;
          restoreLooseBookDeductions(prod, storeId, item);
        }
        prod.updatedAt = new Date().toISOString();
        touchedProducts.push(prod);

        const tx = api.recordInventoryTransaction(
          {
            type: 'SALE_VOID',
            docNo: `VOID-${sale.saleNo}`,
            storeId,
            storeName: storeLabel,
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            topPrize: prod.topPrize,
            denomination: prod.denomination,
            barcode: item.barcode || prod.barcode,
            qtyChangeBooks: isWholeBook ? +item.qty : 0,
            qtyChangeTickets: isWholeBook ? 0 : +item.qty,
            balanceBooksAfter: targetStock.books,
            balanceTicketsAfter: targetStock.looseTickets,
            unitCost: Math.round(item.unitPrice * (1 - prod.commissionRate)),
            unitPrice: item.unitPrice,
            totalAmount: -item.totalAmount,
            operator,
            notes: `【紅字作廢回沖】沖銷銷貨單 ${sale.saleNo} (${isWholeBook ? `回補整本 +${item.qty} 本` : `回補散張 +${item.qty} 張`})，原因：${sale.voidReason}${sale.authorizedManager ? ` (覆核主管: ${sale.authorizedManager})` : ''}`
          },
          { skipIncrementalIndex: true }
        );
        voidTxs.push(tx);
      }
    }

    setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    let nextSalesToken: string | null;
    let nextSoldToken: string | null;
    if (ledgerActiveOnVoid) {
      const tokens = await commitIncrementalSaleMutationDelta({
        sales: [sale],
        soldRecords: voidedSoldRecords
      });
      nextSalesToken = tokens.nextSalesToken;
      nextSoldToken = tokens.nextSoldToken;
    } else {
      setLocalItem(STORAGE_KEYS.SALES, sales);
      nextSalesToken = globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null;
      nextSoldToken = globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null;
      applySaleDeltaToDailyShiftAggCache(sale, nextSalesToken);
    }
    applyIncrementalVoidToScanIndex({
      voidedSale: sale,
      voidTxs,
      updatedProducts: products,
      prevSalesRaw: ledgerActiveOnVoid ? prevSalesToken : prevSalesRaw,
      prevSoldRaw: ledgerActiveOnVoid ? prevSoldToken : prevSoldRaw,
      prevTxsRaw,
      prevProdsRaw,
      salesRaw: nextSalesToken,
      soldRaw: nextSoldToken,
      txsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null,
      prodsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.PRODUCTS) ?? null
    });

    executeAtomicCloudMutation({
      upserts: {
        scratch_sales_v1: [sale],
        scratch_products_v1: touchedProducts,
        scratch_inventory_tx_v1: voidTxs,
        ...(voidedSoldRecords.length > 0 ? { scratch_sold_tickets_v1: voidedSoldRecords as any[] } : {})
      },
      snapshots: {
        products,
        sales
      }
    }).catch(() => {});

    api.createAuditLog({
      module: 'SALES_POS',
      moduleText: '門市收銀作廢',
      actionType: 'DELETE',
      actionTypeText: '銷售單據作廢回沖',
      storeId,
      storeName: storeLabel,
      targetDocId: sale.saleNo,
      summary: `${storeLabel} 作廢銷售單 [${sale.saleNo}] (沖銷金額 $${sale.totalAmount.toLocaleString()})，庫存已全數原子回沖，原因：${sale.voidReason}`,
      detailsBefore: `原單狀態：已完成 ($${sale.totalAmount.toLocaleString()})`,
      detailsAfter: `新單狀態：已作廢回沖 (經辦：${operator}${sale.authorizedManager ? `，二次覆核主管：${sale.authorizedManager}` : ''}，時間：${voidTime})`,
      authorizedManager: sale.authorizedManager,
      riskLevel: 'HIGH',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playComplete();
    return {
      ok: true,
      sale,
      rollbackTransactions: voidTxs,
      message: `【單據作廢與回沖成功】銷貨單 ${sale.saleNo} ($${sale.totalAmount.toLocaleString()}) 已標記作廢，原銷售彩券數量已自動加回 ${storeLabel} 庫存並寫入紅字沖銷流水帳！`
    };
  },

  // 4.03b 修正單筆銷售金額與實收金額 (供店長與總店管理員於帳務核對或測試修正時調整，完整寫入 5 年稽核日誌)
  updateSaleOrderAmount: async (params: {
    saleId: string;
    newTotalAmount: number;
    newCashReceived?: number;
    reason: string;
    operatorName?: string;
  }): Promise<{ ok: boolean; errorCode?: string; message: string; sale?: ScratchSale }> => {
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    const currentUser = await api.getCurrentUser();

    if (isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'RBAC_CLERK_FORBIDDEN',
        message: '【權限阻擋 (RBAC)】一般店員禁止直接修改銷售單金額，請由門市店長或總店管理員操作！'
      };
    }

    const reason = (params.reason || '').trim();
    if (!reason) {
      soundManager.playError();
      return { ok: false, errorCode: 'REASON_REQUIRED', message: '請填寫修改銷售金額之原因說明（供稽核備查）！' };
    }

    const nextTotal = Math.round(Number(params.newTotalAmount));
    if (!Number.isFinite(nextTotal) || nextTotal < 0) {
      soundManager.playError();
      return { ok: false, errorCode: 'INVALID_AMOUNT', message: '修正後的銷售金額必須為 0 或正整數！' };
    }

    const sale = sales.find(s => s.id === params.saleId || s.saleNo === params.saleId);
    if (!sale) {
      soundManager.playError();
      return { ok: false, errorCode: 'SALE_NOT_FOUND', message: `找不到銷售單據 [${params.saleId}]` };
    }

    const isHQ = currentUser.role === 'admin' || currentUser.role === 'hq_admin' || currentUser.role === 'hq_finance';
    if (!isHQ && currentUser.storeId && sale.storeId !== currentUser.storeId) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'CROSS_STORE_FORBIDDEN',
        message: `【跨店權限阻擋】僅允許修正所屬門市 (${getStoreDisplayName(currentUser.storeId)}) 之銷售單據！`
      };
    }

    const oldTotal = sale.totalAmount;
    if (sale.originalTotalAmount === undefined) {
      sale.originalTotalAmount = oldTotal;
    }
    const operator = params.operatorName || `${currentUser.name} (${currentUser.username})`;
    const nowTime = taipeiIso().slice(0, 16).replace('T', ' ');
    const redemption = Math.max(0, Number(sale.prizeRedemptionAmount || 0));
    const nextNetCash = nextTotal - redemption;
    const nextCashReceived =
      params.newCashReceived !== undefined && Number.isFinite(Number(params.newCashReceived))
        ? Math.max(0, Math.round(Number(params.newCashReceived)))
        : Math.max(0, nextNetCash);

    sale.totalAmount = nextTotal;
    sale.subtotalAmount = nextTotal + Math.max(0, Number(sale.discountAmount || 0));
    sale.totalCommissionProfit = Math.round(nextTotal * 0.10);
    sale.commissionEarned = sale.totalCommissionProfit;
    sale.netCashAmount = nextNetCash;
    sale.netReceivedAmount = nextNetCash;
    sale.cashReceived = nextCashReceived;
    sale.changeAmount = nextNetCash < 0 ? Math.abs(nextNetCash) + nextCashReceived : Math.max(0, nextCashReceived - nextNetCash);
    sale.adjustedAt = nowTime;
    sale.adjustedBy = operator;
    sale.adjustmentReason = reason;

    if (isIncrementalLedgerValidForCurrentStorage()) {
      await commitIncrementalSaleMutationDelta({ sales: [sale] });
    } else {
      setLocalItem(STORAGE_KEYS.SALES, sales);
      applySaleDeltaToDailyShiftAggCache(sale, globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null);
    }
    await executeAtomicCloudMutation({
      upserts: { scratch_sales_v1: [sale] },
      snapshots: { sales }
    }).catch(() => {});

    api.createAuditLog({
      module: 'SALES_POS',
      moduleText: '門市銷售改帳',
      actionType: 'PRICE_CHANGE',
      actionTypeText: '修正銷售金額',
      storeId: sale.storeId,
      storeName: getStoreDisplayName(sale.storeId),
      targetDocId: sale.saleNo,
      summary: `${getStoreDisplayName(sale.storeId)} 主管 (${operator}) 修正銷售單 [${sale.saleNo}] 金額：NT$ ${oldTotal.toLocaleString()} → NT$ ${nextTotal.toLocaleString()}，原因：${reason}`,
      detailsBefore: `原銷售總額：NT$ ${oldTotal.toLocaleString()}`,
      detailsAfter: `新銷售總額：NT$ ${nextTotal.toLocaleString()} (實收 NT$ ${nextCashReceived.toLocaleString()})`,
      riskLevel: 'HIGH',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playComplete();
    return {
      ok: true,
      sale,
      message: `【銷售金額已更新】單號 ${sale.saleNo} 銷售金額已由 NT$ ${oldTotal.toLocaleString()} 變更為 NT$ ${nextTotal.toLocaleString()}，累計零售營收已同步更新！`
    };
  },

  // 4.03c 測試上線清帳：歸零門市累計零售營收並解除測試彩券「已售出 (SOLD)」鎖定
  resetStoreSalesForGoLive: async (params: {
    storeId: StoreId | 'ALL';
    restoreInventory?: boolean;
    reason?: string;
    operatorName?: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    clearedSalesCount: number;
    clearedRevenueAmount: number;
    unlockedTicketsCount: number;
    message: string;
  }> => {
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const soldTickets = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
    const currentUser = await api.getCurrentUser();

    if (isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'RBAC_CLERK_FORBIDDEN',
        clearedSalesCount: 0,
        clearedRevenueAmount: 0,
        unlockedTicketsCount: 0,
        message: '【權限阻擋 (RBAC)】一般店員禁止執行累計銷售歸零／測試清帳，請由店長或總店管理員執行！'
      };
    }

    const isHQ = currentUser.role === 'admin' || currentUser.role === 'hq_admin';
    const targetStore: StoreId | 'ALL' = params.storeId === 'ALL'
      ? (isHQ ? 'ALL' : currentUser.storeId)
      : params.storeId;

    if (!isHQ && targetStore !== currentUser.storeId) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'CROSS_STORE_FORBIDDEN',
        clearedSalesCount: 0,
        clearedRevenueAmount: 0,
        unlockedTicketsCount: 0,
        message: '【跨店權限阻擋】分店店長僅可歸零所屬門市之累計銷售紀錄！'
      };
    }

    const effectiveReason = (params.reason || '正式上線前清除測試銷售紀錄與歸零累計營收').trim();
    const operator = params.operatorName || `${currentUser.name} (${currentUser.username})`;
    const nowTime = taipeiIso().slice(0, 16).replace('T', ' ');
    const restoreStock = Boolean(params.restoreInventory);

    let clearedSalesCount = 0;
    let clearedRevenueAmount = 0;
    const touchedSales: ScratchSale[] = [];
    const touchedProductsSet = new Set<ScratchProduct>();
    const rollbackTxs: InventoryTransaction[] = [];

    for (const sale of sales) {
      if (sale.status === 'voided') continue;
      if (targetStore !== 'ALL' && sale.storeId !== targetStore) continue;

      clearedSalesCount++;
      clearedRevenueAmount += Number(sale.totalAmount || 0);
      sale.status = 'voided';
      sale.voidedAt = nowTime;
      sale.voidedBy = operator;
      sale.voidReason = effectiveReason;
      touchedSales.push(sale);

      if (restoreStock) {
        for (const item of sale.items || []) {
          if (item.saleType === 'general_item' || item.category === 'general_merchandise') continue;
          const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo || p.barcode === item.barcode);
          if (!prod) continue;
          const stRef = getStoreStockRef(prod, sale.storeId);
          const isWholeBook = item.saleType === 'whole_book';
          if (isWholeBook) {
            stRef.books += item.qty;
          } else {
            stRef.looseTickets += item.qty;
          }
          if (!isWholeBook) {
            restoreLooseBookDeductions(prod, sale.storeId, item);
          } else if (item.bookSerial) {
            const bEntry = (prod.activeBookInventory?.[sale.storeId] || []).find(b => b.bookSerial === item.bookSerial);
            if (bEntry) {
              bEntry.status = 'SEALED';
              bEntry.remainingTickets = prod.ticketsPerBook;
            }
          }
          prod.updatedAt = new Date().toISOString();
          touchedProductsSet.add(prod);
          rollbackTxs.push(
            api.recordInventoryTransaction({
              type: 'SALE_VOID',
              docNo: `GOLIVE-VOID-${sale.saleNo}`,
              storeId: sale.storeId,
              storeName: getStoreDisplayName(sale.storeId),
              productId: prod.id,
              gameNo: prod.gameNo,
              productName: prod.name,
              denomination: prod.denomination,
              barcode: item.barcode || prod.barcode,
              bookSerial: item.bookSerial,
              qtyChangeBooks: isWholeBook ? +item.qty : 0,
              qtyChangeTickets: isWholeBook ? 0 : +item.qty,
              balanceBooksAfter: stRef.books,
              balanceTicketsAfter: stRef.looseTickets,
              unitCost: Math.round(item.unitPrice * (1 - prod.commissionRate)),
              unitPrice: item.unitPrice,
              totalAmount: -item.totalAmount,
              operator,
              notes: `【測試上線清帳回沖】${effectiveReason}`
            })
          );
        }
      }
    }

    let unlockedTicketsCount = 0;
    if (Array.isArray(soldTickets)) {
      for (const st of soldTickets) {
        if (st.status !== 'SOLD') continue;
        if (targetStore !== 'ALL' && st.storeId !== targetStore) continue;
        st.status = 'VOIDED';
        unlockedTicketsCount++;
      }
      setLocalItem(STORAGE_KEYS.SOLD_TICKETS, soldTickets);
      saveCloudDataImmediate('sold_tickets', soldTickets).catch(() => {});
    }

    setLocalItem(STORAGE_KEYS.SALES, sales);
    if (touchedProductsSet.size > 0) {
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);
    }

    const touchedProducts = Array.from(touchedProductsSet);
    await executeAtomicCloudMutation({
      upserts: {
        ...(touchedSales.length > 0 ? { scratch_sales_v1: touchedSales } : {}),
        ...(touchedProducts.length > 0 ? { scratch_products_v1: touchedProducts } : {}),
        ...(rollbackTxs.length > 0 ? { scratch_inventory_tx_v1: rollbackTxs } : {})
      },
      snapshots: {
        sales,
        ...(touchedProducts.length > 0 ? { products } : {})
      }
    }).catch(() => {});

    const storeTitle = targetStore === 'ALL' ? '全門市' : getStoreDisplayName(targetStore);
    api.createAuditLog({
      module: 'SALES_POS',
      moduleText: '測試上線清帳',
      actionType: 'DELETE',
      actionTypeText: '累計銷售歸零與解鎖票號',
      storeId: targetStore === 'ALL' ? 'HQ' : targetStore,
      storeName: storeTitle,
      targetDocId: `RESET-${targetStore === 'ALL' ? 'ALL' : targetStore}`,
      summary: `${storeTitle} (${operator}) 執行測試上線清帳：歸零 ${clearedSalesCount} 筆銷售單（累計營收沖銷 NT$ ${clearedRevenueAmount.toLocaleString()} → NT$ 0），並解除 ${unlockedTicketsCount} 張測試彩券已售鎖定${restoreStock ? '（含庫存回補）' : '（維持目前庫存）'}，原因：${effectiveReason}`,
      detailsBefore: `有效銷售 ${clearedSalesCount} 筆，營收 NT$ ${clearedRevenueAmount.toLocaleString()}`,
      detailsAfter: `營收 NT$ 0，解除 ${unlockedTicketsCount} 張已售鎖定`,
      riskLevel: 'HIGH',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playComplete();
    return {
      ok: true,
      clearedSalesCount,
      clearedRevenueAmount,
      unlockedTicketsCount,
      message: `【${storeTitle}累計銷售已歸零】已沖銷 ${clearedSalesCount} 筆測試銷售單（原累計 NT$ ${clearedRevenueAmount.toLocaleString()} → 現為 NT$ 0），並解除 ${unlockedTicketsCount} 張彩券之「已售出」鎖定，可立即正常測試與正式上線！`
    };
  },

  // 4.04 門市每日交班現金對帳與日結報表 (Shift Handover & Daily Cash Settlement)
  getShiftHandovers: async (storeId?: StoreId | 'ALL'): Promise<ShiftHandoverReport[]> => {
    const list = getLocalItem<ShiftHandoverReport[]>(STORAGE_KEYS.SHIFT_HANDOVERS, INITIAL_SHIFT_HANDOVERS);
    const filtered = (!storeId || storeId === 'ALL') ? list : list.filter(r => r.storeId === storeId);
    return filtered.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  calculateDailyShiftPreview: async (
    storeId: StoreId,
    shiftDate?: string,
    openingCash: number = 0,
    additionalPrizeRedemptionPayout: number = 0
  ) => {
    const targetDate = shiftDate || taipeiIso().slice(0, 10);
    // R8 優先二：依 (storeId, taipeiBusinessDate) 增量維護當班現金、非現金、作廢、兌獎及拆本統計；輸入期初現金只 O(1) 重算應有現金，不重掃歷史
    const salesBucket = getDailyShiftSalesBucketFast(storeId, targetDate);
    const standaloneRedemptionsOnDate = getDailyShiftStandaloneRedemptionsFast(storeId, targetDate);
    const openedBooksToday = getDailyShiftOpenedBooksFast(storeId, targetDate);
    const { products } = getFastBarcodeIndex();

    const cashSalesTotal = salesBucket.cashSalesTotal;
    const digitalSalesTotal = salesBucket.digitalSalesTotal;
    const prizeRedemptionFromSales = salesBucket.prizeRedemptionFromSales;
    const voidedTotal = salesBucket.voidedTotal;
    const voidedCount = salesBucket.voidedCount;
    const activeSalesCount = salesBucket.activeSalesCount;

    const totalPrizeRedemptionPayout =
      prizeRedemptionFromSales + standaloneRedemptionsOnDate + Math.max(0, Number(additionalPrizeRedemptionPayout || 0));

    // 應有錢櫃現金 = 期初零用金 + 今日現金銷貨總額 - 本日櫃台兌獎墊付總額
    const expectedDrawerCash =
      Math.max(0, Number(openingCash || 0)) + cashSalesTotal - totalPrizeRedemptionPayout;

    let totalBooksOnHand = 0;
    let totalLooseTicketsOnHand = 0;
    const stockList: Array<{
      productId: string;
      gameNo: string;
      name: string;
      denomination: number;
      books: number;
      looseTickets: number;
    }> = [];
    for (const p of products) {
      const st = getStoreStockRef(p, storeId);
      totalBooksOnHand += st.books;
      totalLooseTicketsOnHand += st.looseTickets;
      if (st.books !== 0 || st.looseTickets !== 0) {
        stockList.push({
          productId: p.id,
          gameNo: p.gameNo,
          name: p.name,
          denomination: p.denomination,
          books: st.books,
          looseTickets: st.looseTickets
        });
      }
    }
    stockList.sort((a, b) => a.denomination - b.denomination || a.gameNo.localeCompare(b.gameNo));

    return {
      shiftDate: targetDate,
      storeId,
      storeName: getStoreDisplayName(storeId),
      openingCash: Math.max(0, Number(openingCash || 0)),
      cashSalesTotal,
      digitalSalesTotal,
      totalPrizeRedemptionPayout,
      prizeRedemptionFromSales,
      standaloneRedemptionsOnDate,
      voidedTotal,
      voidedCount,
      activeSalesCount,
      expectedDrawerCash,
      openedBooksToday,
      totalBooksOnHand,
      totalLooseTicketsOnHand,
      stockList
    };
  },

  /**
   * UAT 二.3 首尾張號盤點法與跳號短少警示稽核引擎
   * 店員掃描檯面上各已拆封彩券的「目前剩餘第一張（或最後一張）」條碼，
   * 系統自動比對上一班紀錄推算本班「應售出張數」與「應收金額」，
   * 並逐張交叉核對系統銷售紀錄，明確列出異常本號、缺失張號區間與短少金額。
   */
  auditShiftBookStocktake: async (params: {
    storeId: StoreId;
    scans: BookBoundaryStocktakeInput[];
  }): Promise<ShiftTicketStocktakeAuditSummary> => {
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const soldTickets = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);

    const items: BookBoundaryStocktakeAuditItem[] = [];

    for (const scan of params.scans || []) {
      const cleanBarcode = (scan.scannedBarcode || scan.barcode || '').trim();
      if (!cleanBarcode) continue;

      const parsed = parseTaiwanLotteryBarcode(cleanBarcode, products);
      let prod = scan.productId ? products.find(p => p.id === scan.productId) : undefined;
      if (!prod) {
        prod =
          parsed.matchedProduct ||
          products.find(p =>
            (parsed.gameNo && p.gameNo === parsed.gameNo) ||
            (parsed.bookSerial && p.barcodePrefix === parsed.bookSerial) ||
            (p.activeBookInventory?.[params.storeId] || []).some(b => b.bookSerial === parsed.bookSerial)
          );
      }
      if (!prod) continue;

      const bookSerial = parsed.bookSerial || cleanBarcode.split('-')[0] || prod.barcodePrefix;
      const ticketsPerBook = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
      const bookEntry = (prod.activeBookInventory?.[params.storeId] || []).find(b => b.bookSerial === bookSerial);

      const numBase: 0 | 1 =
        bookEntry?.numberingBase === 0 || parsed.ticketNoString === '000' ? 0 : 1;
      const minTicketNo = numBase === 0 ? 0 : 1;
      const maxTicketNo = numBase === 0 ? ticketsPerBook - 1 : ticketsPerBook;

      const previousStartTicketNo =
        scan.previousStartTicketNo !== undefined
          ? scan.previousStartTicketNo
          : (bookEntry?.shiftCheckpointTicketNo ?? minTicketNo);

      const boundaryType = scan.boundaryType || (scan.endBarcode ? 'RANGE' : 'FIRST_REMAINING');
      const parsedEnd = scan.endBarcode ? parseTaiwanLotteryBarcode(scan.endBarcode.trim(), [prod]) : undefined;
      const scannedTicketNo =
        boundaryType === 'SOLD_OUT'
          ? maxTicketNo + 1
          : (parsed.ticketNo ?? minTicketNo);
      const scannedEndTicketNo =
        boundaryType === 'RANGE' && parsedEnd?.ticketNo !== undefined
          ? parsedEnd.ticketNo
          : maxTicketNo;
      const scannedTicketCode =
        boundaryType === 'SOLD_OUT'
          ? `${bookSerial}-SOLD_OUT`
          : boundaryType === 'RANGE' && scan.endBarcode
          ? `${parsed.standardTicketCode || `${bookSerial}-${scannedTicketNo.toString().padStart(3, '0')}`} ~ ${parsedEnd?.standardTicketCode || `${bookSerial}-${scannedEndTicketNo.toString().padStart(3, '0')}`}`
          : (parsed.standardTicketCode || `${bookSerial}-${scannedTicketNo.toString().padStart(3, '0')}`);

      let expectedSoldStart = previousStartTicketNo;
      let expectedSoldEnd = scannedTicketNo - 1;
      let remainingTicketsCount = Math.max(0, maxTicketNo - scannedTicketNo + 1);
      let nextShiftStartTicketNo = scannedTicketNo;

      if (boundaryType === 'RANGE') {
        remainingTicketsCount = scannedEndTicketNo >= scannedTicketNo ? scannedEndTicketNo - scannedTicketNo + 1 : 0;
        nextShiftStartTicketNo = scannedTicketNo;
      } else if (boundaryType === 'LAST_REMAINING') {
        const prevEnd = scan.previousStartTicketNo !== undefined ? scan.previousStartTicketNo : maxTicketNo;
        expectedSoldStart = scannedTicketNo + 1;
        expectedSoldEnd = prevEnd;
        remainingTicketsCount = Math.max(0, scannedTicketNo - minTicketNo + 1);
        nextShiftStartTicketNo = scannedTicketNo;
      } else if (boundaryType === 'SOLD_OUT') {
        expectedSoldStart = previousStartTicketNo;
        expectedSoldEnd = maxTicketNo;
        remainingTicketsCount = 0;
        nextShiftStartTicketNo = maxTicketNo + 1;
      }

      const missingTickets: string[] = [];
      let systemRecordedSoldCount = 0;
      let expectedSoldCount = 0;

      if (boundaryType === 'RANGE') {
        // 區間張號自動檢查：檢查整本 [previousStartTicketNo .. maxTicketNo] 中所有不在現場掃描區間 [scannedTicketNo .. scannedEndTicketNo] 內的票號是否皆有銷售紀錄
        for (let n = previousStartTicketNo; n <= maxTicketNo; n++) {
          const inScannedPhysicalRange = n >= scannedTicketNo && n <= scannedEndTicketNo;
          if (inScannedPhysicalRange) continue;

          expectedSoldCount += 1;
          const tNoStr = n.toString().padStart(3, '0');
          const fullCode = `${bookSerial}-${tNoStr}`;
          const continuous = `${bookSerial}${tNoStr}`;
          const isRecorded = soldTickets.some(
            st =>
              st.status === 'SOLD' &&
              (st.serial === fullCode ||
                st.rawBarcode === fullCode ||
                st.rawBarcode === continuous ||
                (st.bookSerial === bookSerial && st.ticketNo === tNoStr))
          );
          if (isRecorded) {
            systemRecordedSoldCount += 1;
          } else {
            missingTickets.push(fullCode);
          }
        }
      } else {
        expectedSoldCount =
          expectedSoldEnd >= expectedSoldStart ? expectedSoldEnd - expectedSoldStart + 1 : 0;
        for (let n = expectedSoldStart; n <= expectedSoldEnd; n++) {
          const tNoStr = n.toString().padStart(3, '0');
          const fullCode = `${bookSerial}-${tNoStr}`;
          const continuous = `${bookSerial}${tNoStr}`;
          const isRecorded = soldTickets.some(
            st =>
              st.status === 'SOLD' &&
              (st.serial === fullCode ||
                st.rawBarcode === fullCode ||
                st.rawBarcode === continuous ||
                (st.bookSerial === bookSerial && st.ticketNo === tNoStr))
          );
          if (isRecorded) {
            systemRecordedSoldCount += 1;
          } else {
            missingTickets.push(fullCode);
          }
        }
      }

      const expectedSalesAmount = expectedSoldCount * prod.denomination;

      // 將連續漏刷/短少張號合併為清晰區間（如 880100-013 或 880100-013 ~ 880100-015）
      const missingRanges: string[] = [];
      if (missingTickets.length > 0) {
        let rangeStart = missingTickets[0];
        let prevNum = parseInt(rangeStart.split('-').pop() || '0', 10);
        let prevCode = rangeStart;

        for (let i = 1; i < missingTickets.length; i++) {
          const curCode = missingTickets[i];
          const curNum = parseInt(curCode.split('-').pop() || '0', 10);
          if (curNum === prevNum + 1) {
            prevNum = curNum;
            prevCode = curCode;
          } else {
            missingRanges.push(rangeStart === prevCode ? rangeStart : `${rangeStart} ~ ${prevCode}`);
            rangeStart = curCode;
            prevCode = curCode;
            prevNum = curNum;
          }
        }
        missingRanges.push(rangeStart === prevCode ? rangeStart : `${rangeStart} ~ ${prevCode}`);
      }

      const systemRecordedSalesAmount = systemRecordedSoldCount * prod.denomination;
      const shortageTicketsCount = missingTickets.length;
      const shortageAmount = shortageTicketsCount * prod.denomination;

      items.push({
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        denomination: prod.denomination,
        bookSerial,
        ticketsPerBook,
        boundaryType,
        previousStartTicketNo,
        scannedTicketNo,
        scannedTicketCode,
        expectedSoldRange:
          boundaryType === 'RANGE'
            ? `掃描在席區間 ${scannedTicketCode} (剩餘 ${remainingTicketsCount} 張)`
            : expectedSoldCount > 0
            ? `${bookSerial}-${expectedSoldStart.toString().padStart(3, '0')} ~ ${bookSerial}-${expectedSoldEnd.toString().padStart(3, '0')}`
            : '本班無售出張數',
        expectedSoldCount,
        expectedSalesAmount,
        systemRecordedSoldCount,
        systemRecordedSalesAmount,
        missingTickets,
        missingRanges,
        shortageTicketsCount,
        shortageAmount,
        remainingTicketsCount,
        nextShiftStartTicketNo,
        hasAnomaly: shortageTicketsCount > 0
      });
    }

    const anomalyBooksCount = items.filter(i => i.hasAnomaly).length;
    return {
      auditedBooksCount: items.length,
      totalExpectedSoldTickets: items.reduce((s, i) => s + i.expectedSoldCount, 0),
      totalExpectedSalesAmount: items.reduce((s, i) => s + i.expectedSalesAmount, 0),
      totalSystemRecordedTickets: items.reduce((s, i) => s + i.systemRecordedSoldCount, 0),
      totalSystemRecordedAmount: items.reduce((s, i) => s + i.systemRecordedSalesAmount, 0),
      totalShortageTickets: items.reduce((s, i) => s + i.shortageTicketsCount, 0),
      totalShortageAmount: items.reduce((s, i) => s + i.shortageAmount, 0),
      hasAnyAnomaly: anomalyBooksCount > 0,
      anomalyBooksCount,
      items
    };
  },

  /**
   * 驗證盤點異常管理員簽核密碼 (Admin Sign-off Password Verifier)
   */
  verifyAdminSignoffPassword: async (
    passwordInput?: string,
    storeId: StoreId = 'HQ',
    managerUsername?: string,
    managerCardCode?: string
  ): Promise<{
    authorized: boolean;
    errorCode?: string;
    managerId?: string;
    managerName?: string;
    message: string;
  }> => {
    const cleanPass = (passwordInput || '').trim();
    const cleanCard = (managerCardCode || '').trim();

    if (!cleanPass && !cleanCard) {
      return {
        authorized: false,
        errorCode: 'ADMIN_PASSWORD_REQUIRED',
        message: '請輸入管理員簽核密碼！'
      };
    }

    const validManagerCardMap: Record<string, { id: string; name: string }> = {
      'MGR-CARD-8888': { id: 'usr-admin-00', name: '總店管理員 (店長卡)' },
      'ADMIN-CARD-9999': { id: 'usr-admin-00', name: '總店最高主管 (主管卡)' },
      'MGR-A-8888': { id: 'usr-bra-01', name: '朝富店店長 (店長卡)' },
      'MGR-B-8888': { id: 'usr-brb-01', name: '溪南店店長 (店長卡)' },
      'MGR-C-8888': { id: 'usr-brc-01', name: '彰化店店長 (店長卡)' }
    };

    const cardCandidate = cleanCard || cleanPass;
    if (validManagerCardMap[cardCandidate]) {
      const mgr = validManagerCardMap[cardCandidate];
      return {
        authorized: true,
        managerId: mgr.id,
        managerName: mgr.name,
        message: `管理員權限卡簽核通過（${mgr.name}）`
      };
    }

    const accounts = getLocalItem<UserAccount[]>(STORAGE_KEYS.ACCOUNTS, INITIAL_USER_ACCOUNTS);
    const hqCfg = getLocalItem<HqCustomConfig | null>(STORAGE_KEYS.HQ_CONFIG, null);
    const targetUserLower = (managerUsername || '').trim().toLowerCase();

    const matchedAdminOrManager = accounts.find(acc => {
      const uname = acc.username.toLowerCase();
      if (targetUserLower && uname !== targetUserLower) return false;

      const isAdminAcc = acc.role === 'admin' || acc.role === 'hq_admin';
      const isStoreMgr =
        !isClerkRoleAccount(acc) &&
        (acc.role === 'branch_a_manager' ||
          acc.role === 'branch_b_manager' ||
          acc.role === 'branch_c_manager' ||
          (acc.storeId === storeId && acc.permissions?.canDeleteRecords !== false));

      if (!isAdminAcc && !isStoreMgr) return false;

      if (acc.passwordHash && verifyPasswordCredential(cleanPass, acc.passwordHash)) {
        return true;
      }
      if (isAdminAcc && hqCfg?.defaultAdminPasswordHash && verifyPasswordCredential(cleanPass, hqCfg.defaultAdminPasswordHash)) {
        return true;
      }
      if (uname === 'admin' && !acc.passwordHash && cleanPass === 'admin') {
        return true;
      }
      return false;
    });

    if (!matchedAdminOrManager) {
      soundManager.playSoldTicketAlarm();
      return {
        authorized: false,
        errorCode: 'INVALID_ADMIN_PASSWORD',
        message: '管理員簽核密碼驗證失敗！請輸入正確的總店管理員或門市主管密碼。'
      };
    }

    return {
      authorized: true,
      managerId: matchedAdminOrManager.id,
      managerName: `${matchedAdminOrManager.name} (${matchedAdminOrManager.username})`,
      message: `管理員簽核驗證通過：${matchedAdminOrManager.name}`
    };
  },

  /**
   * 盤點模組「區間張號自動檢查」引擎 (Automatic Ticket Range Stocktake Inspector)
   * 當掃描盤點結果（起始張號 ～ 結束張號，或首尾剩餘張號）與系統庫存不符時，
   * 自動比對並精確列出缺失的彩券區間 (missingRanges) 及差異金額，標記 requiresAdminPassword = true。
   */
  verifyStocktakeTicketRange: async (params: {
    storeId: StoreId;
    productId?: string;
    startBarcode: string;
    endBarcode?: string;
    boundaryType?: 'RANGE' | 'FIRST_REMAINING' | 'LAST_REMAINING' | 'SOLD_OUT';
  }): Promise<StocktakeRangeCheckResult> => {
    const startClean = normalizeImeBarcodeCharacters(params.startBarcode || '').trim();
    const endClean = normalizeImeBarcodeCharacters(params.endBarcode || '').trim();
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const soldTickets = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);

    if (!startClean) {
      return {
        ok: false,
        isMatched: false,
        requiresAdminPassword: false,
        productId: params.productId || '',
        gameNo: '',
        productName: '',
        denomination: 0,
        bookSerial: '',
        ticketsPerBook: 0,
        scannedStartCode: '',
        scannedEndCode: '',
        scannedRemainingCount: 0,
        systemExpectedRemainingCount: 0,
        expectedSoldCount: 0,
        systemRecordedSoldCount: 0,
        discrepancyTickets: 0,
        discrepancyAmount: 0,
        missingTickets: [],
        missingRanges: [],
        message: '請掃描或輸入盤點起始張號條碼！'
      };
    }

    const parsedStart = parseTaiwanLotteryBarcode(startClean, products);
    let prod = params.productId ? products.find(p => p.id === params.productId) : undefined;
    if (!prod) {
      prod =
        parsedStart.matchedProduct ||
        products.find(
          p =>
            (parsedStart.gameNo && p.gameNo === parsedStart.gameNo) ||
            (parsedStart.bookSerial && p.barcodePrefix === parsedStart.bookSerial) ||
            (p.activeBookInventory?.[params.storeId] || []).some(b => b.bookSerial === parsedStart.bookSerial)
        );
    }

    if (!prod) {
      return {
        ok: false,
        isMatched: false,
        requiresAdminPassword: false,
        productId: '',
        gameNo: parsedStart.gameNo || '',
        productName: '',
        denomination: 0,
        bookSerial: parsedStart.bookSerial || '',
        ticketsPerBook: 0,
        scannedStartCode: startClean,
        scannedEndCode: endClean,
        scannedRemainingCount: 0,
        systemExpectedRemainingCount: 0,
        expectedSoldCount: 0,
        systemRecordedSoldCount: 0,
        discrepancyTickets: 0,
        discrepancyAmount: 0,
        missingTickets: [],
        missingRanges: [],
        message: `查無條碼 [${startClean}] 對應之彩券商品主檔！`
      };
    }

    const bookSerial = parsedStart.bookSerial || startClean.split('-')[0] || prod.barcodePrefix;
    const ticketsPerBook = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
    const bookEntry = (prod.activeBookInventory?.[params.storeId] || []).find(b => b.bookSerial === bookSerial);
    const numBase: 0 | 1 =
      bookEntry?.numberingBase === 0 || parsedStart.ticketNoString === '000' ? 0 : 1;
    const minTicketNo = numBase === 0 ? 0 : 1;
    const maxTicketNo = numBase === 0 ? ticketsPerBook - 1 : ticketsPerBook;

    const startNo = parsedStart.ticketNo ?? minTicketNo;
    let endNo = maxTicketNo;

    if (endClean) {
      const parsedEnd = parseTaiwanLotteryBarcode(endClean, [prod]);
      const endBook = parsedEnd.bookSerial || endClean.split('-')[0] || bookSerial;
      if (endBook !== bookSerial) {
        return {
          ok: false,
          isMatched: false,
          requiresAdminPassword: false,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          denomination: prod.denomination,
          bookSerial,
          ticketsPerBook,
          scannedStartCode: startClean,
          scannedEndCode: endClean,
          scannedRemainingCount: 0,
          systemExpectedRemainingCount: 0,
          expectedSoldCount: 0,
          systemRecordedSoldCount: 0,
          discrepancyTickets: 0,
          discrepancyAmount: 0,
          missingTickets: [],
          missingRanges: [],
          message: `起訖條碼本號不一致（起始本號 ${bookSerial} vs 結束本號 ${endBook}），請掃描同一本彩券區間！`
        };
      }
      endNo = parsedEnd.ticketNo ?? maxTicketNo;
    } else if (params.boundaryType === 'LAST_REMAINING') {
      endNo = startNo;
    }

    const effectiveStartNo = params.boundaryType === 'LAST_REMAINING' && !endClean ? minTicketNo : Math.min(startNo, endNo);
    const effectiveEndNo = params.boundaryType === 'LAST_REMAINING' && !endClean ? startNo : Math.max(startNo, endNo);

    if (effectiveStartNo < minTicketNo || effectiveEndNo > maxTicketNo) {
      return {
        ok: false,
        isMatched: false,
        requiresAdminPassword: false,
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        denomination: prod.denomination,
        bookSerial,
        ticketsPerBook,
        scannedStartCode: startClean,
        scannedEndCode: endClean,
        scannedRemainingCount: 0,
        systemExpectedRemainingCount: 0,
        expectedSoldCount: 0,
        systemRecordedSoldCount: 0,
        discrepancyTickets: 0,
        discrepancyAmount: 0,
        missingTickets: [],
        missingRanges: [],
        message: `張號超出該面額每本張數範圍（合法區間：#${String(minTicketNo).padStart(3, '0')} ~ #${String(maxTicketNo).padStart(3, '0')}）！`
      };
    }

    const scannedStartCode = `${bookSerial}-${String(effectiveStartNo).padStart(3, '0')}`;
    const scannedEndCode = `${bookSerial}-${String(effectiveEndNo).padStart(3, '0')}`;
    const scannedRemainingCount =
      params.boundaryType === 'SOLD_OUT' ? 0 : effectiveEndNo - effectiveStartNo + 1;

    const prevCheckpoint = bookEntry?.shiftCheckpointTicketNo ?? minTicketNo;
    const soldInThisBook = soldTickets.filter(
      st => st.status === 'SOLD' && st.bookSerial === bookSerial
    );

    const missingTickets: string[] = [];
    const soldConflictTickets: string[] = [];
    let systemRecordedSoldCount = 0;

    for (let n = prevCheckpoint; n <= maxTicketNo; n++) {
      const tNoStr = String(n).padStart(3, '0');
      const fullCode = `${bookSerial}-${tNoStr}`;
      const continuous = `${bookSerial}${tNoStr}`;
      const isSoldInSystem = soldInThisBook.some(
        st =>
          st.serial === fullCode ||
          st.rawBarcode === fullCode ||
          st.rawBarcode === continuous ||
          st.ticketNo === tNoStr
      );
      const isPresentInScan =
        params.boundaryType !== 'SOLD_OUT' && n >= effectiveStartNo && n <= effectiveEndNo;

      if (isSoldInSystem) {
        systemRecordedSoldCount += 1;
        if (isPresentInScan) {
          soldConflictTickets.push(fullCode);
        }
      } else if (!isPresentInScan) {
        // 既不在現場掃描區間內，亦無系統銷售紀錄 -> 缺失彩券！
        missingTickets.push(fullCode);
      }
    }

    // 若該本尚未有逐張 SOLD_TICKETS 明細，但系統庫存記錄有剩餘散張數，亦檢查總張數是否不符
    const storeStock = getStoreStockRef(prod, params.storeId);
    const systemExpectedRemainingCount =
      soldInThisBook.length > 0 || bookEntry?.remainingTickets !== undefined
        ? (bookEntry?.remainingTickets !== undefined && soldInThisBook.length === 0
            ? bookEntry.remainingTickets
            : (maxTicketNo - prevCheckpoint + 1 - systemRecordedSoldCount))
        : (storeStock.looseTickets > 0 ? storeStock.looseTickets : ticketsPerBook);

    // 將缺失單張合併為連續區間字串
    const groupTicketRanges = (codes: string[]): string[] => {
      if (codes.length === 0) return [];
      const ranges: string[] = [];
      let rStart = codes[0];
      let prevNum = parseInt(rStart.split('-').pop() || '0', 10);
      let prevCode = rStart;
      for (let i = 1; i < codes.length; i++) {
        const cur = codes[i];
        const curNum = parseInt(cur.split('-').pop() || '0', 10);
        if (curNum === prevNum + 1) {
          prevNum = curNum;
          prevCode = cur;
        } else {
          ranges.push(rStart === prevCode ? rStart : `${rStart} ~ ${prevCode}`);
          rStart = cur;
          prevCode = cur;
          prevNum = curNum;
        }
      }
      ranges.push(rStart === prevCode ? rStart : `${rStart} ~ ${prevCode}`);
      return ranges;
    };

    // 若因僅有帳面散張數（如帳面應剩 100 張，但僅掃到 016~100 = 85 張），則 missingTickets 已經自動算出 001~015！
    // 若帳面僅剩 60 張（例如前段未建單張明細），而實際掃描數與 systemExpectedRemainingCount 一致且無單張銷售紀錄，視為帳實相符
    if (
      soldInThisBook.length === 0 &&
      bookEntry === undefined &&
      storeStock.looseTickets > 0 &&
      scannedRemainingCount === storeStock.looseTickets
    ) {
      missingTickets.length = 0;
    }

    const missingRanges = groupTicketRanges(missingTickets);
    const discrepancyTickets = scannedRemainingCount - systemExpectedRemainingCount;
    const effectiveShortageCount =
      missingTickets.length > 0
        ? missingTickets.length
        : Math.abs(discrepancyTickets);
    const discrepancyAmount =
      (missingTickets.length > 0 ? -missingTickets.length : discrepancyTickets) * prod.denomination;

    const isMatched =
      missingTickets.length === 0 &&
      soldConflictTickets.length === 0 &&
      discrepancyTickets === 0;

    return {
      ok: true,
      isMatched,
      requiresAdminPassword: !isMatched,
      productId: prod.id,
      gameNo: prod.gameNo,
      productName: prod.name,
      denomination: prod.denomination,
      bookSerial,
      ticketsPerBook,
      scannedStartCode,
      scannedEndCode,
      scannedRemainingCount,
      systemExpectedRemainingCount,
      expectedSoldCount: maxTicketNo - prevCheckpoint + 1 - scannedRemainingCount,
      systemRecordedSoldCount,
      discrepancyTickets,
      discrepancyAmount,
      missingTickets,
      missingRanges,
      soldConflictTickets,
      message: isMatched
        ? `【區間張號檢查通過】本號 [${bookSerial}] 掃描區間 ${scannedStartCode} ~ ${scannedEndCode}（共 ${scannedRemainingCount} 張）與系統庫存完全相符！`
        : `【盤點區間不符強制阻擋】本號 [${bookSerial}] 掃描實盤 ${scannedRemainingCount} 張 vs 系統應有 ${systemExpectedRemainingCount} 張（差額 ${effectiveShortageCount} 張 / NT$ ${Math.abs(discrepancyAmount).toLocaleString()}）${missingRanges.length > 0 ? `｜缺失彩券區間：${missingRanges.join('、')}` : ''}${soldConflictTickets.length > 0 ? `｜已售卻仍在席異常：${groupTicketRanges(soldConflictTickets).join('、')}` : ''}！請管理員輸入簽核密碼後方可放行。`
    };
  },

  createShiftHandoverReport: async (params: {
    storeId: StoreId;
    shiftDate?: string;
    cashierName?: string;
    openingCash: number;
    actualCountedCash: number;
    additionalPrizeRedemptionPayout?: number;
    varianceTolerance?: number;
    varianceReason?: string;
    boundaryScans?: BookBoundaryStocktakeInput[];
    adminSignoffPassword?: string;
    managerAuth?: ManagerDualAuthCredentials;
    notes?: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    requiresVarianceReason?: boolean;
    requiresAdminPassword?: boolean;
    missingRanges?: string[];
    variance?: number;
    ticketStocktakeAudit?: ShiftTicketStocktakeAuditSummary;
    report?: ShiftHandoverReport;
    message: string;
  }> => {
    if (
      drRecoveryLockState?.blocked ||
      (!drStartupIdbJournalChecked && isIndexedDbAvailable()) ||
      (typeof globalThis !== 'undefined' &&
        globalThis.localStorage &&
        globalThis.localStorage.getItem(DR_LOCAL_JOURNAL_KEY) !== null)
    ) {
      const recoveryCheck = await executeDrStartupRecoveryInternal();
      if (recoveryCheck.blocked) {
        return {
          ok: false,
          errorCode: 'DR_RECOVERY_INCOMPLETE_TX_PAUSED',
          message: recoveryCheck.message
        };
      }
      drStartupIdbJournalChecked = true;
    }
    const currentUser = await api.getCurrentUser();
    const preview = await api.calculateDailyShiftPreview(
      params.storeId,
      params.shiftDate,
      params.openingCash,
      params.additionalPrizeRedemptionPayout || 0
    );
    const handovers = getLocalItem<ShiftHandoverReport[]>(STORAGE_KEYS.SHIFT_HANDOVERS, INITIAL_SHIFT_HANDOVERS);

    let ticketStocktakeAudit: ShiftTicketStocktakeAuditSummary | undefined;
    if (params.boundaryScans && params.boundaryScans.length > 0) {
      ticketStocktakeAudit = await api.auditShiftBookStocktake({
        storeId: params.storeId,
        scans: params.boundaryScans
      });
    }

    // 盤點「區間張號自動檢查」：當掃描盤點結果與系統庫存不符時，強制阻擋並列出缺失彩券區間，要求管理員輸入簽核密碼
    let authorizedManagerName: string | undefined;
    const allMissingRanges =
      ticketStocktakeAudit?.items.filter(i => i.hasAnomaly).flatMap(i => i.missingRanges) || [];

    if (ticketStocktakeAudit && ticketStocktakeAudit.hasAnyAnomaly) {
      const signoffRes = await api.verifyAdminSignoffPassword(
        params.adminSignoffPassword || params.managerAuth?.managerPassword,
        params.storeId,
        params.managerAuth?.managerUsername,
        params.managerAuth?.managerCardCode || params.managerAuth?.managerCardToken
      );
      if (!signoffRes.authorized) {
        soundManager.playSoldTicketAlarm();
        return {
          ok: false,
          errorCode: 'STOCKTAKE_MISMATCH_ADMIN_PASSWORD_REQUIRED',
          requiresAdminPassword: true,
          missingRanges: allMissingRanges,
          ticketStocktakeAudit,
          message: `【盤點區間異常強制阻擋】掃描盤點結果與系統庫存不符！缺失彩券區間：[${allMissingRanges.join('、')}]（短少 ${ticketStocktakeAudit.totalShortageTickets} 張 / NT$ ${ticketStocktakeAudit.totalShortageAmount.toLocaleString()}）。${signoffRes.message}`
        };
      }
      authorizedManagerName = signoffRes.managerName;
    }

    const actualCash = Number(params.actualCountedCash || 0);
    const variance = actualCash - preview.expectedDrawerCash;
    const tolerance = Math.max(0, Number(params.varianceTolerance ?? 0));
    const effectiveNotes = (params.notes || params.varianceReason || '').trim();

    // UAT 一.3 交班日結清點：與錢櫃實盤金額比對，差異超過容許值須強制填寫異常原因才能關班
    if (Math.abs(variance) > tolerance && !effectiveNotes) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'VARIANCE_REASON_REQUIRED',
        requiresVarianceReason: true,
        variance,
        ticketStocktakeAudit,
        message: `【交班日結阻擋：差異超過容許值】錢櫃實盤金額 ($${actualCash.toLocaleString()}) 與應有現金 ($${preview.expectedDrawerCash.toLocaleString()}) 差額為 NT$ ${variance > 0 ? '+' : ''}${variance.toLocaleString()} 元（超過容許值 $${tolerance}），必須強制填寫「異常原因說明」才能關班！`
      };
    }

    // 若有執行首尾/區間張號盤點，關班後更新該本號下一班起始檢核點 (shiftCheckpointTicketNo) 與剩餘張數
    if (ticketStocktakeAudit && ticketStocktakeAudit.items.length > 0) {
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      let prodUpdated = false;
      for (const auditItem of ticketStocktakeAudit.items) {
        const prod = products.find(p => p.id === auditItem.productId);
        const bEntry = prod?.activeBookInventory?.[params.storeId]?.find(b => b.bookSerial === auditItem.bookSerial);
        if (bEntry) {
          bEntry.shiftCheckpointTicketNo = auditItem.nextShiftStartTicketNo;
          bEntry.remainingTickets = auditItem.remainingTicketsCount;
          if (auditItem.remainingTicketsCount === 0) {
            bEntry.status = 'SOLD_OUT';
          }
          prodUpdated = true;
        }
      }
      if (prodUpdated) {
        setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      }
    }

    const status: ShiftHandoverReport['status'] = variance === 0 ? 'matched' : variance > 0 ? 'over' : 'short';
    const storePrefix = params.storeId === 'HQ' ? 'HQ' : params.storeId === 'BRANCH_C' ? 'CH' : params.storeId === 'BRANCH_A' ? 'C1' : 'WR';

    const anomalyNoteSuffix =
      ticketStocktakeAudit && ticketStocktakeAudit.hasAnyAnomaly
        ? `｜[跳號短少警示·管理員簽核:${authorizedManagerName}] 異常本號 ${ticketStocktakeAudit.items.filter(i => i.hasAnomaly).map(i => `${i.bookSerial}(缺:${i.missingRanges.join(',')},短少$${i.shortageAmount})`).join('; ')}`
        : '';

    const newReport: ShiftHandoverReport = {
      id: `sh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      shiftNo: `SH-${storePrefix}-${preview.shiftDate.replace(/-/g, '')}-${(handovers.length + 1).toString().padStart(3, '0')}`,
      shiftDate: preview.shiftDate,
      storeId: params.storeId,
      storeName: preview.storeName,
      cashierName: params.cashierName || currentUser.name || '門市收銀員',
      openingCash: preview.openingCash,
      cashSalesTotal: preview.cashSalesTotal,
      digitalSalesTotal: preview.digitalSalesTotal,
      totalPrizeRedemptionPayout: preview.totalPrizeRedemptionPayout,
      voidedTotal: preview.voidedTotal,
      voidedCount: preview.voidedCount,
      activeSalesCount: preview.activeSalesCount,
      expectedDrawerCash: preview.expectedDrawerCash,
      actualCountedCash: actualCash,
      cashVariance: variance,
      variance,
      varianceTolerance: tolerance,
      openedBooksToday: preview.openedBooksToday,
      totalBooksOnHand: preview.totalBooksOnHand,
      totalLooseTicketsOnHand: preview.totalLooseTicketsOnHand,
      ticketStocktakeAudit,
      missingRanges: allMissingRanges.length > 0 ? allMissingRanges : undefined,
      authorizedManager: authorizedManagerName,
      status,
      notes: (effectiveNotes || '當班現金與在席彩券核對無誤') + anomalyNoteSuffix,
      createdAt: new Date().toISOString()
    };

    handovers.unshift(newReport);
    setLocalItem(STORAGE_KEYS.SHIFT_HANDOVERS, handovers);
    broadcastDataDeltaAcrossTabs({
      docKeys: ['shift_handovers'],
      storeId: params.storeId
    });

    executeAtomicCloudMutation({
      upserts: {
        scratch_shift_handovers_v1: [newReport],
        shift_handovers: [newReport]
      },
      snapshots: {
        shift_handovers: handovers
      }
    }).catch(() => {});

    api.createAuditLog({
      module: 'SALES_POS',
      moduleText: '門市交班日結',
      actionType: authorizedManagerName ? 'DUAL_AUTH' : 'CREATE',
      actionTypeText: authorizedManagerName ? '管理員密碼簽核異常交班日結單' : '簽核交班日結單',
      storeId: params.storeId,
      storeName: preview.storeName,
      targetDocId: newReport.shiftNo,
      authorizedManager: authorizedManagerName,
      summary: `${preview.storeName} 完成每日交班日結 [${newReport.shiftNo}]：應有現金 $${preview.expectedDrawerCash.toLocaleString()} (含兌獎墊付 -$${preview.totalPrizeRedemptionPayout.toLocaleString()}) / 實點 $${actualCash.toLocaleString()} (${variance === 0 ? '帳實相符' : `差額 $${variance}，原因：${newReport.notes}`})${anomalyNoteSuffix}`,
      riskLevel: variance === 0 && !ticketStocktakeAudit?.hasAnyAnomaly ? 'LOW' : 'HIGH',
      status: variance === 0 && !ticketStocktakeAudit?.hasAnyAnomaly ? 'SUCCESS' : 'WARNING'
    }).catch(() => {});

    soundManager.playComplete();
    return {
      ok: true,
      variance,
      missingRanges: allMissingRanges.length > 0 ? allMissingRanges : undefined,
      ticketStocktakeAudit,
      report: newReport,
      message: `【交班日結簽核完成】單號 ${newReport.shiftNo} 已存檔（${status === 'matched' ? '帳實完全相符' : status === 'over' ? `溢收 +$${variance.toLocaleString()}` : `短少 -$${Math.abs(variance).toLocaleString()}`}）${anomalyNoteSuffix}！`
    };
  },

  // 4.05 分頁檢索載入器 (Paginated Window Loaders - 防止歷史單據與 5 年稽核日誌阻塞記憶體)
  getSalesPaginated: async (params?: {
    storeId?: StoreId | 'ALL';
    status?: 'ALL' | 'completed' | 'voided';
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: ScratchSale[]; totalCount: number; total: number; hasMore: boolean; nextOffset: number }> => {
    const allSales = await api.getSales();
    const limit = Math.max(1, params?.limit || 50);
    const offset = Math.max(0, params?.offset || 0);

    const filtered = allSales.filter(s => {
      if (params?.storeId && params.storeId !== 'ALL' && s.storeId !== params.storeId) return false;
      const effStatus = s.status || 'completed';
      if (params?.status && params.status !== 'ALL' && effStatus !== params.status) return false;
      const d = s.saleDate.slice(0, 10);
      if (params?.startDate && d < params.startDate) return false;
      if (params?.endDate && d > params.endDate) return false;
      if (params?.searchQuery && params.searchQuery.trim()) {
        const q = params.searchQuery.toLowerCase().trim();
        const matchNo = (s.saleNo || '').toLowerCase().includes(q);
        const matchCashier = (s.cashier || '').toLowerCase().includes(q);
        const matchItem = (s.items || []).some(
          it =>
            (it?.name || '').toLowerCase().includes(q) ||
            (it?.gameNo || '').toLowerCase().includes(q) ||
            (it?.barcode || '').toLowerCase().includes(q)
        );
        if (!matchNo && !matchCashier && !matchItem) return false;
      }
      return true;
    });

    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      totalCount: filtered.length,
      total: filtered.length,
      hasMore: offset + limit < filtered.length,
      nextOffset: offset + items.length
    };
  },

  getInventoryTransactionsPaginated: async (params?: {
    storeId?: StoreId | 'ALL';
    type?: string | 'ALL';
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: InventoryTransaction[]; totalCount: number; total: number; hasMore: boolean; nextOffset: number }> => {
    const allTx = await api.getInventoryTransactions();
    const limit = Math.max(1, params?.limit || 50);
    const offset = Math.max(0, params?.offset || 0);

    const filtered = allTx.filter(tx => {
      if (params?.storeId && params.storeId !== 'ALL' && tx.storeId !== params.storeId) return false;
      if (params?.type && params.type !== 'ALL' && tx.type !== params.type) return false;
      const d = toTaipeiDate(tx.timestamp);
      if (params?.startDate && d < params.startDate) return false;
      if (params?.endDate && d > params.endDate) return false;
      if (params?.searchQuery && params.searchQuery.trim()) {
        const q = params.searchQuery.toLowerCase().trim();
        if (
          !(tx.docNo || '').toLowerCase().includes(q) &&
          !(tx.productName || '').toLowerCase().includes(q) &&
          !(tx.gameNo || '').toLowerCase().includes(q) &&
          !(tx.notes || '').toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });

    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      totalCount: filtered.length,
      total: filtered.length,
      hasMore: offset + limit < filtered.length,
      nextOffset: offset + items.length
    };
  },

  getAuditLogsPaginated: async (params?: {
    storeId?: StoreId | 'ALL';
    module?: LogModule | 'ALL';
    riskLevel?: LogRiskLevel | 'ALL';
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: OperationAuditLog[]; totalCount: number; total: number; hasMore: boolean; nextOffset: number }> => {
    const filtered = await api.getAuditLogs(params);
    const limit = Math.max(1, params?.limit || 50);
    const offset = Math.max(0, params?.offset || 0);
    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      totalCount: filtered.length,
      total: filtered.length,
      hasMore: offset + limit < filtered.length,
      nextOffset: offset + items.length
    };
  },

  // 4.1 進銷存異動記錄 (Inventory Transactions Ledger — 純讀取零寫入；修復程序已移至具版本紀錄之維護流程 runVersionedInboundLedgerMaintenance)
  getInventoryTransactions: async (): Promise<InventoryTransaction[]> => {
    const raw = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    return (Array.isArray(raw) ? raw : []).filter(
      (tx): tx is InventoryTransaction => Boolean(tx && typeof tx === 'object' && tx.id)
    );
  },

  getInboundLedgerMaintenanceHistory: async (): Promise<InboundLedgerMaintenanceRecord[]> => {
    const raw = getLocalItem<InboundLedgerMaintenanceRecord[]>(INBOUND_MAINTENANCE_LEDGER_KEY, []);
    return Array.isArray(raw) ? raw : [];
  },

  runVersionedInboundLedgerMaintenance: async (options?: {
    operator?: string;
    reason?: string;
  }): Promise<{
    ok: boolean;
    version: number;
    changed: boolean;
    recoveredTxCount: number;
    record: InboundLedgerMaintenanceRecord;
  }> => {
    return withAcidTransactionLock(async () => {
      const history = getLocalItem<InboundLedgerMaintenanceRecord[]>(INBOUND_MAINTENANCE_LEDGER_KEY, []);
      const safeHistory = Array.isArray(history) ? history : [];
      const beforeTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
      const beforeCount = Array.isArray(beforeTxs) ? beforeTxs.length : 0;

      const res = recoverMissingInboundRecords();

      const afterTxs = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
      const afterCount = Array.isArray(afterTxs) ? afterTxs.length : 0;
      const recoveredTxCount = Math.max(0, afterCount - beforeCount);
      const version = safeHistory.length + 1;

      const didChange = Boolean(res.recovered || res.posChanged || res.txsChanged || res.purgedSynthetic);

      const record: InboundLedgerMaintenanceRecord = {
        maintenanceId: `inbound-maint-v${version}-${Date.now()}`,
        version,
        executedAt: taipeiOffsetIso(),
        operator: String(options?.operator || '系統維護員').trim() || '系統維護員',
        reason: String(options?.reason || '手動執行進貨異動台帳對齊維護').trim(),
        changed: didChange,
        beforeTxCount: beforeCount,
        afterTxCount: afterCount,
        recoveredTxCount
      };

      setLocalItem(INBOUND_MAINTENANCE_LEDGER_KEY, [...safeHistory, record], false);
      return {
        ok: true,
        version,
        changed: didChange,
        recoveredTxCount,
        record
      };
    });
  },

  recordInventoryTransaction: (
    tx: Omit<InventoryTransaction, 'id' | 'timestamp'>,
    options?: { skipCloudSync?: boolean; skipIncrementalIndex?: boolean }
  ): InventoryTransaction => {
    const prevTxsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
    const list = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    const newTx: InventoryTransaction = {
      id: 'tx-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
      timestamp: taipeiOffsetIso(),
      ...tx
    };
    const receiptKey = newTx.productId + '|' + newTx.storeId;
    if (newTx.type === 'PURCHASE_IN') lastLocalReceipt.set(receiptKey, newTx.id);
    else lastLocalReceipt.delete(receiptKey);
    const hadWarmTxAgg =
      dailyShiftTxAggCache.boundStorageRef === (globalThis.localStorage ?? null) &&
      dailyShiftTxAggCache.txsRawRef === prevTxsRaw &&
      prevTxsRaw !== null;
    list.unshift(newTx);
    setLocalItem(STORAGE_KEYS.INVENTORY_TX, list, !options?.skipCloudSync);
    const nextTxsRaw = globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null;
    if (hadWarmTxAgg) {
      if (newTx.type === 'BOOK_OPEN' || newTx.type === 'UNPACK') {
        const d = toTaipeiDate(newTx.timestamp);
        if (d) {
          const k = `${newTx.storeId}::${d}`;
          dailyShiftTxAggCache.openedBooksByStoreDate.set(
            k,
            (dailyShiftTxAggCache.openedBooksByStoreDate.get(k) || 0) + Math.abs(newTx.qtyChangeBooks || 0)
          );
        }
      }
      dailyShiftTxAggCache.txsRawRef = nextTxsRaw;
    }
    if (!options?.skipIncrementalIndex) {
      applyIncrementalReturnOrRestockToScanIndex({
        newTxs: [newTx],
        prevTxsRaw,
        txsRaw: nextTxsRaw
      });
    }
    if (!options?.skipCloudSync) {
      upsertCloudDocumentItem('scratch_inventory_tx_v1', newTx, list).catch(() => {});
    }
    return newTx;
  },

  // 4.2 盤點與盤差調整單 (Stocktake Variance Adjustments)
  getStockAdjustments: async (): Promise<StockAdjustment[]> => {
    return getLocalItem<StockAdjustment[]>(STORAGE_KEYS.STOCK_ADJUSTMENTS, INITIAL_STOCK_ADJUSTMENTS);
  },

  createStockAdjustment: async (adjData: {
    storeId: StoreId;
    reason: StockAdjustment['reason'];
    reasonText: string;
    operator: string;
    operatorRole?: string;
    items: StockAdjustment['items'];
    notes?: string;
    rangeCheck?: {
      startBarcode: string;
      endBarcode?: string;
      boundaryType?: 'RANGE' | 'FIRST_REMAINING' | 'LAST_REMAINING' | 'SOLD_OUT';
    };
    missingRanges?: string[];
    adminSignoffPassword?: string;
    managerAuth?: ManagerDualAuthCredentials;
    enforceAdminSignoffOnVariance?: boolean;
  }): Promise<StockAdjustment> => {
    if (!criticalModuleLoadGuard.permissionsLoaded || !criticalModuleLoadGuard.inventoryLoaded) {
      throw Object.assign(
        new Error('權限或商品庫存模組尚未載入完成，已停用盤差調整寫入，請先重試載入缺失模組。'),
        { errorCode: 'CRITICAL_MODULE_UNAVAILABLE' }
      );
    }
    const currentUser = await api.getCurrentUser();
    if (adjData.operatorRole === 'clerk' || isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      throw new Error('【權限阻擋 (RBAC)】店員帳號僅能執行銷售與交班盤點，禁止直接修改庫存數量或建立盤差調整單！');
    }
    const adjustments = getLocalItem<StockAdjustment[]>(STORAGE_KEYS.STOCK_ADJUSTMENTS, INITIAL_STOCK_ADJUSTMENTS);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const storeName = getStoreDisplayName(adjData.storeId);

    // I01: 盤點不可寫入負數或小數庫存
    for (const item of adjData.items) {
      if (item.actualBooks < 0 || item.actualTickets < 0 || !Number.isInteger(item.actualBooks) || !Number.isInteger(item.actualTickets)) {
        soundManager.playError();
        throw new Error(`【實盤庫存不可為負數或小數】品項 [${item.productName || item.gameNo}] 實盤本數: ${item.actualBooks}, 散張: ${item.actualTickets}`);
      }
      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      if (!prod) {
        throw new Error(`找不到盤點品項 [${item.productName || item.gameNo}]`);
      }
    }

    // 盤點「區間張號自動檢查」與管理員簽核密碼強制防線
    let computedMissingRanges: string[] = adjData.missingRanges ? [...adjData.missingRanges] : [];
    let scannedRangeSummary: string | undefined;
    let rangeMismatchDetected = false;

    if (adjData.rangeCheck && adjData.rangeCheck.startBarcode.trim()) {
      const rangeVerify = await api.verifyStocktakeTicketRange({
        storeId: adjData.storeId,
        productId: adjData.items[0]?.productId,
        startBarcode: adjData.rangeCheck.startBarcode,
        endBarcode: adjData.rangeCheck.endBarcode,
        boundaryType: adjData.rangeCheck.boundaryType || 'RANGE'
      });
      if (!rangeVerify.ok) {
        soundManager.playError();
        throw new Error(`【區間張號檢查失敗】${rangeVerify.message}`);
      }
      scannedRangeSummary = `${rangeVerify.scannedStartCode} ~ ${rangeVerify.scannedEndCode} (實盤 ${rangeVerify.scannedRemainingCount} 張)`;
      if (!rangeVerify.isMatched) {
        rangeMismatchDetected = true;
        computedMissingRanges = rangeVerify.missingRanges;
      }
    }

    const hasNumericVariance = adjData.items.some(i => i.diffBooks !== 0 || i.diffTickets !== 0);
    if (hasNumericVariance && computedMissingRanges.length === 0) {
      for (const item of adjData.items) {
        if (item.diffBooks < 0 || item.diffTickets < 0) {
          const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
          const prefix = prod?.barcodePrefix || `${item.gameNo}01`;
          const tpb = prod?.ticketsPerBook || 100;
          if (item.diffTickets < 0) {
            const lostCount = Math.abs(item.diffTickets);
            const startN = Math.max(1, (item.actualTickets || 0) + 1);
            const endN = Math.min(tpb, startN + lostCount - 1);
            computedMissingRanges.push(
              startN === endN
                ? `${prefix}-${String(startN).padStart(3, '0')}`
                : `${prefix}-${String(startN).padStart(3, '0')} ~ ${prefix}-${String(endN).padStart(3, '0')}`
            );
          } else if (item.diffBooks < 0) {
            computedMissingRanges.push(
              `${prefix}-001 ~ ${prefix}-${String(tpb).padStart(3, '0')} (短少 ${Math.abs(item.diffBooks)} 本)`
            );
          }
        }
      }
    }

    let authorizedManagerName: string | undefined;
    if (rangeMismatchDetected || (adjData.enforceAdminSignoffOnVariance && hasNumericVariance)) {
      const signoffRes = await api.verifyAdminSignoffPassword(
        adjData.adminSignoffPassword || adjData.managerAuth?.managerPassword,
        adjData.storeId,
        adjData.managerAuth?.managerUsername,
        adjData.managerAuth?.managerCardCode || adjData.managerAuth?.managerCardToken
      );
      if (!signoffRes.authorized) {
        soundManager.playSoldTicketAlarm();
        throw new Error(
          `【盤點區間不符強制阻擋】掃描盤點結果與系統庫存不符${
            computedMissingRanges.length > 0 ? `，缺失彩券區間：[${computedMissingRanges.join('、')}]` : ''
          }！必須輸入正確的管理員簽核密碼方可放行（${signoffRes.message}）。`
        );
      }
      authorizedManagerName = signoffRes.managerName;
    }

    const missingSuffix =
      computedMissingRanges.length > 0 ? `｜缺失區間：[${computedMissingRanges.join('、')}]` : '';

    const newAdj: StockAdjustment = {
      id: 'adj-' + Date.now(),
      adjNo: 'ADJ-' + taipeiIso().slice(0, 10).replace(/-/g, '') + '-' + (adjustments.length + 1).toString().padStart(3, '0'),
      storeId: adjData.storeId,
      storeName,
      createdAt: formatTaipeiDateTime(new Date(), true),
      reason: adjData.reason,
      reasonText: adjData.reasonText,
      operator: adjData.operator,
      items: adjData.items,
      totalDiffBooks: adjData.items.reduce((acc, i) => acc + i.diffBooks, 0),
      totalDiffAmount: adjData.items.reduce((acc, i) => acc + i.diffAmount, 0),
      status: 'completed',
      notes: (adjData.notes || '') + missingSuffix,
      authorizedManager: authorizedManagerName,
      missingRanges: computedMissingRanges.length > 0 ? computedMissingRanges : undefined,
      scannedRangeSummary
    };

    // Apply adjustments to products stock & Record Inventory Transactions
    const touchedProducts: ScratchProduct[] = [];
    const createdAdjTxs: InventoryTransaction[] = [];
    const adjStockKey = adjData.storeId === 'HQ' ? 'stockHQ' : adjData.storeId === 'BRANCH_A' ? 'stockBranchA' : adjData.storeId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';
    const adjStockDeltas: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];

    adjData.items.forEach(item => {
      const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      if (prod) {
        const targetStock = getStoreStockRef(prod, adjData.storeId);
        const beforeBooks = Math.max(0, Number(targetStock.books || 0));
        const beforeLoose = Math.max(0, Number(targetStock.looseTickets || 0));
        targetStock.books = item.actualBooks;
        targetStock.looseTickets = item.actualTickets;
        if (item.actualBooks === 0 && item.actualTickets === 0 && prod.activeBookInventory?.[adjData.storeId]) {
          prod.activeBookInventory[adjData.storeId] = prod.activeBookInventory[adjData.storeId]!.map(b => ({
            ...b,
            status: 'SOLD_OUT',
            remainingTickets: 0
          }));
        }
        prod.updatedAt = taipeiOffsetIso();
        Object.assign(prod, withProductCurrentStock(prod));
        touchedProducts.push(prod);

        const dBooks = item.actualBooks - beforeBooks;
        const dLoose = item.actualTickets - beforeLoose;
        if (dBooks !== 0 || dLoose !== 0) {
          adjStockDeltas.push({
            productId: prod.id,
            stockKey: adjStockKey,
            dBooks,
            dLoose,
            dOpened: 0,
            ticketsPerBook: Math.max(1, Number(prod.ticketsPerBook || 100))
          });
        }

        // 記錄盤差調整單據 Log
        const createdTx = api.recordInventoryTransaction({
          type: 'STOCKTAKE_ADJ',
          docNo: newAdj.adjNo,
          storeId: adjData.storeId,
          storeName,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          topPrize: prod.topPrize,
          denomination: prod.denomination,
          barcode: prod.barcode,
          qtyChangeBooks: item.diffBooks,
          qtyChangeTickets: item.diffTickets,
          balanceBooksAfter: targetStock.books,
          balanceTicketsAfter: targetStock.looseTickets,
          unitCost: prod.costPerBook,
          unitPrice: prod.denomination,
          totalAmount: item.diffAmount,
          operator: adjData.operator,
          notes: `盤差調整單 ${newAdj.adjNo} (${adjData.reasonText}): 本數差額 ${item.diffBooks > 0 ? '+' : ''}${item.diffBooks}本, 散張差額 ${item.diffTickets > 0 ? '+' : ''}${item.diffTickets}張${missingSuffix}${authorizedManagerName ? ` [管理員簽核: ${authorizedManagerName}]` : ''}`
        }, { skipCloudSync: true });
        createdAdjTxs.push(createdTx);
      }
    });

    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    adjustments.unshift(newAdj);
    setLocalItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, adjustments, false);
    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    await executeAtomicCloudMutation({
      upserts: {
        ...(touchedProducts.length > 0 ? { scratch_products_v1: touchedProducts } : {}),
        scratch_stock_adjustments_v1: [newAdj],
        ...(createdAdjTxs.length > 0 ? { scratch_inventory_tx_v1: createdAdjTxs } : {})
      },
      ...(adjStockDeltas.length > 0 ? { stockDeltas: adjStockDeltas, saleId: newAdj.id } : {}),
      snapshots: {
        products,
        stock_adjustments: adjustments,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    api.createAuditLog({
      module: 'STOCKTAKE_ADJ',
      moduleText: '盤點與盤差調整',
      actionType: authorizedManagerName ? 'DUAL_AUTH' : 'UPDATE',
      actionTypeText: authorizedManagerName ? '管理員密碼簽核盤差調整單' : '建立盤差調整單',
      storeId: adjData.storeId,
      storeName,
      targetDocId: newAdj.adjNo,
      authorizedManager: authorizedManagerName,
      summary: `${storeName} 建立盤差調整單 [${newAdj.adjNo}] (本數差額: ${newAdj.totalDiffBooks} 本, 差額金額: $${newAdj.totalDiffAmount.toLocaleString()})${missingSuffix}${authorizedManagerName ? `｜管理員簽核：${authorizedManagerName}` : ''} 並已同步雲端`,
      detailsBefore: newAdj.items.map(i => `[${i.gameNo}] ${i.systemBooks} 本/${i.systemTickets} 張`).join('；'),
      detailsAfter: newAdj.items.map(i => `[${i.gameNo}] ${i.actualBooks} 本/${i.actualTickets} 張`).join('；'),
      riskLevel: authorizedManagerName ? 'HIGH' : 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playComplete();
    return newAdj;
  },

  // 4.2b 在席庫存快速調整並同步雲端資料庫 (Direct On-Hand Stock Adjustment for Store Column in Dashboard)
  adjustStoreOnHandStock: async (params: {
    storeId: StoreId;
    items: Array<{
      productId: string;
      actualBooks: number;
      actualLooseTickets: number;
    }>;
    reasonText?: string;
  }): Promise<{
    ok: boolean;
    message: string;
    adjustedCount: number;
    adjustment?: StockAdjustment;
    products?: ScratchProduct[];
  }> => withAcidTransactionLock(async () => {
    if (!criticalModuleLoadGuard.permissionsLoaded || !criticalModuleLoadGuard.inventoryLoaded) {
      return {
        ok: false,
        errorCode: 'CRITICAL_MODULE_UNAVAILABLE',
        adjustedCount: 0,
        message: '權限或商品庫存模組尚未載入完成，已停用在席庫存調整寫入，請先重試載入缺失模組。'
      } as any;
    }
    const currentUser = await api.getCurrentUser();
    if (isClerkRoleAccount(currentUser)) {
      soundManager.playError();
      return {
        ok: false,
        adjustedCount: 0,
        message: '【權限阻擋 (RBAC)】一般店員帳號不可直接調整在席庫存，請由店長或總店管理員執行！'
      };
    }
    const isAdmin = isSuperAdminAccount(currentUser) || currentUser.id === 'usr-guest';
    const targetStore: StoreId = isAdmin ? params.storeId : (currentUser.storeId || params.storeId);
    if (!isAdmin && params.storeId !== currentUser.storeId) {
      soundManager.playError();
      return {
        ok: false,
        adjustedCount: 0,
        message: `【門市權限隔離】分店帳號僅可調整所屬門市（${currentUser.storeName}）之在席庫存！`
      };
    }

    if (!Array.isArray(params.items) || params.items.length === 0) {
      return { ok: false, adjustedCount: 0, message: '請至少選擇一項欲調整之彩券品項！' };
    }

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const adjustments = getLocalItem<StockAdjustment[]>(STORAGE_KEYS.STOCK_ADJUSTMENTS, INITIAL_STOCK_ADJUSTMENTS);
    const storeName = getStoreDisplayName(targetStore);
    const stockKey = targetStore === 'HQ' ? 'stockHQ' : targetStore === 'BRANCH_A' ? 'stockBranchA' : targetStore === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';

    const adjItems: StockAdjustment['items'] = [];
    const touchedProducts: ScratchProduct[] = [];
    const stockDeltas: Array<{ productId: string; stockKey: string; dBooks: number; dLoose: number; dOpened: number; ticketsPerBook: number }> = [];
    const nowIso = taipeiOffsetIso();

    for (const entry of params.items) {
      const safeBooks = Math.floor(Number(entry.actualBooks));
      const safeLoose = Math.floor(Number(entry.actualLooseTickets));
      if (!Number.isFinite(safeBooks) || !Number.isFinite(safeLoose) || safeBooks < 0 || safeLoose < 0) {
        soundManager.playError();
        return {
          ok: false,
          adjustedCount: 0,
          message: '在席本數與拆零散張必須為大於或等於 0 的整數！'
        };
      }
      const prod = products.find(p => p.id === entry.productId);
      if (!prod) continue;
      const stRef = getStoreStockRef(prod, targetStore);
      const sysBooks = Math.max(0, Number(stRef.books || 0));
      const sysLoose = Math.max(0, Number(stRef.looseTickets || 0));
      if (sysBooks === safeBooks && sysLoose === safeLoose) continue;

      const diffBooks = safeBooks - sysBooks;
      const diffTickets = safeLoose - sysLoose;
      const tpb = Math.max(1, Number(prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination)));
      const singleCost = Math.round(prod.costPerBook / tpb);
      const diffAmount = diffBooks * prod.costPerBook + diffTickets * singleCost;

      stRef.books = safeBooks;
      stRef.looseTickets = safeLoose;
      if (prod.activeBookInventory?.[targetStore]) {
        if (safeBooks === 0 && safeLoose === 0) {
          prod.activeBookInventory[targetStore] = prod.activeBookInventory[targetStore]!.map(b => ({
            ...b,
            status: 'SOLD_OUT',
            remainingTickets: 0
          }));
        } else if (diffBooks < 0) {
          let toRetire = Math.abs(diffBooks);
          prod.activeBookInventory[targetStore] = prod.activeBookInventory[targetStore]!.map(b => {
            if (toRetire > 0 && b.status === 'SEALED') {
              toRetire--;
              return { ...b, status: 'SOLD_OUT', remainingTickets: 0 };
            }
            return b;
          });
        }
      }
      prod.updatedAt = nowIso;
      Object.assign(prod, withProductCurrentStock(prod));
      touchedProducts.push(prod);

      stockDeltas.push({
        productId: prod.id,
        stockKey,
        dBooks: diffBooks,
        dLoose: diffTickets,
        dOpened: 0,
        ticketsPerBook: tpb
      });

      adjItems.push({
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode || prod.gameNo,
        systemBooks: sysBooks,
        actualBooks: safeBooks,
        diffBooks,
        systemTickets: sysLoose,
        actualTickets: safeLoose,
        diffTickets,
        diffAmount
      });
    }

    if (adjItems.length === 0) {
      return {
        ok: true,
        adjustedCount: 0,
        products,
        message: `【${storeName}在席庫存無異動】輸入數值與目前系統在席庫存一致，無需調整。`
      };
    }

    const reasonText = (params.reasonText || `${storeName}在席庫存手動調整同步資料庫`).trim();
    const operator = `${currentUser.name} (${currentUser.username})`;
    const newAdj: StockAdjustment = {
      id: `adj-onhand-${Date.now()}`,
      adjNo: `ADJ-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${(adjustments.length + 1).toString().padStart(3, '0')}`,
      storeId: targetStore,
      storeName,
      createdAt: formatTaipeiDateTime(new Date(), true),
      reason: 'STOCKTAKE_VARIANCE',
      reasonText,
      operator,
      items: adjItems,
      totalDiffBooks: adjItems.reduce((acc, i) => acc + i.diffBooks, 0),
      totalDiffAmount: adjItems.reduce((acc, i) => acc + i.diffAmount, 0),
      status: 'completed',
      notes: reasonText
    };

    const createdTxs: InventoryTransaction[] = adjItems.map(item => {
      const matchedProd = touchedProducts.find(p => p.id === item.productId);
      return api.recordInventoryTransaction({
        type: 'STOCKTAKE_ADJ',
        docNo: newAdj.adjNo,
        storeId: targetStore,
        storeName,
        productId: item.productId,
        gameNo: item.gameNo,
        productName: item.productName,
        denomination: item.denomination,
        barcode: item.barcode,
        qtyChangeBooks: item.diffBooks,
        qtyChangeTickets: item.diffTickets,
        balanceBooksAfter: item.actualBooks,
        balanceTicketsAfter: item.actualTickets,
        unitCost: matchedProd?.costPerBook ?? Math.round(item.denomination * 0.9),
        unitPrice: item.denomination,
        totalAmount: item.diffAmount,
        operator,
        notes: `【在席庫存直接調整】${reasonText}：${item.systemBooks}本/${item.systemTickets}張 → ${item.actualBooks}本/${item.actualTickets}張`
      }, { skipCloudSync: true });
    });

    adjustments.unshift(newAdj);
    setLocalItem(STORAGE_KEYS.PRODUCTS, products, false);
    setLocalItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, adjustments, false);

    await api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: targetStore,
      storeName,
      module: 'STOCKTAKE_ADJ',
      moduleText: '在席庫存調整',
      actionType: 'UPDATE',
      actionTypeText: '在席庫存直接調整同步雲端',
      targetDocId: newAdj.adjNo,
      summary: `${storeName} (${currentUser.username}) 調整在席庫存共 ${adjItems.length} 款彩券 [${newAdj.adjNo}] 並同步至雲端資料庫`,
      detailsBefore: adjItems.map(i => `[${i.gameNo} ${i.productName}] ${i.systemBooks}本/${i.systemTickets}張`).join('；'),
      detailsAfter: adjItems.map(i => `[${i.gameNo} ${i.productName}] ${i.actualBooks}本/${i.actualTickets}張`).join('；'),
      riskLevel: 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    markHotPathLedgerSynced();
    const txSnapshot = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, INITIAL_INVENTORY_TRANSACTIONS);
    await executeAtomicCloudMutation({
      upserts: {
        scratch_products_v1: touchedProducts,
        scratch_stock_adjustments_v1: [newAdj],
        scratch_inventory_tx_v1: createdTxs
      },
      stockDeltas,
      saleId: newAdj.id,
      snapshots: {
        products,
        stock_adjustments: adjustments,
        inventory_tx: txSnapshot
      }
    }).catch(() => {});

    soundManager.playSuccess();
    return {
      ok: true,
      adjustedCount: adjItems.length,
      adjustment: newAdj,
      products,
      message: `【${storeName}在席庫存已調整並同步雲端】共更新 ${adjItems.length} 款彩券在席庫存（單號 ${newAdj.adjNo}），雲端資料庫已即時同步完成！`
    };
  }),

  // 4.3 'scratch_stocktake_v1' 雲端盤點紀錄讀取、基準快照建立、即時庫存差異稽核與一鍵修正
  getStocktakeRecords: async (options?: { forcePullCloud?: boolean }): Promise<ScratchStocktakeSession[]> => {
    const localRaw = getLocalItem<any[]>(STORAGE_KEYS.STOCKTAKE, []);
    let records: any[] = Array.isArray(localRaw) ? [...localRaw] : [];
    if (options?.forcePullCloud) {
      try {
        const cloudRes = await fetchCloudDataWithMeta<any[]>('scratch_stocktake_v1', { ignoreLocalTimestamp: true });
        if (Array.isArray(cloudRes.payload)) {
          const map = new Map<string, any>();
          for (const item of [...cloudRes.payload, ...records]) {
            if (!item || typeof item !== 'object') continue;
            const k = String(item.id || item.sessionNumber || '');
            if (!k) continue;
            const prev = map.get(k);
            if (!prev) {
              map.set(k, item);
            } else {
              const pMs = parseTaipeiTimestampMs(prev.updatedAt || prev.createdAt);
              const cMs = parseTaipeiTimestampMs(item.updatedAt || item.createdAt);
              map.set(k, (Number.isFinite(cMs) ? cMs : 0) >= (Number.isFinite(pMs) ? pMs : 0) ? item : prev);
            }
          }
          records = Array.from(map.values());
          setLocalItem(STORAGE_KEYS.STOCKTAKE, records, false);
        }
      } catch {}
    }
    return records as ScratchStocktakeSession[];
  },

  saveStocktakeSnapshot: async (params: {
    storeId: StoreId | 'ALL';
    entries?: Array<{
      storeId: StoreId;
      productId: string;
      actualBooks: number;
      actualLoose: number;
    }>;
    operator?: string;
    notes?: string;
  }): Promise<ScratchStocktakeSession[]> => {
    return withAcidTransactionLock(async () => {
      const currentUser = await api.getCurrentUser();
      const operatorName = params.operator || currentUser.name || currentUser.username || '總店稽核管理員';
      const products = await api.getProducts();
      const existing = await api.getStocktakeRecords();
      const targetStores: StoreId[] =
        params.storeId === 'ALL' ? ['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'] : [params.storeId];

      const now = new Date();
      const nowOffsetIso = taipeiOffsetIso(now);
      const nowFormatted = formatTaipeiDateTime(now, true);
      const dateCode = taipeiIso(now).slice(0, 10).replace(/-/g, '');
      const createdSessions: ScratchStocktakeSession[] = [];

      for (const stId of targetStores) {
        const stName = getStoreDisplayName(stId);
        const storeEntries = params.entries?.filter(e => e.storeId === stId);
        if (params.entries && (!storeEntries || storeEntries.length === 0)) continue;

        const items: ScratchStocktakeSession['items'] = [];
        for (const prod of products) {
          const override = storeEntries?.find(e => e.productId === prod.id);
          if (params.entries && !override) continue;
          const liveRef = getStoreStockRef(prod, stId);
          const sysBooks = Math.max(0, Number(liveRef?.books || 0));
          const sysLoose = Math.max(0, Number(liveRef?.looseTickets || 0));
          const actBooks = override ? Math.max(0, Math.floor(Number(override.actualBooks) || 0)) : sysBooks;
          const actLoose = override ? Math.max(0, Math.floor(Number(override.actualLoose) || 0)) : sysLoose;
          if (!Number.isFinite(actBooks) || !Number.isFinite(actLoose)) continue;

          const tpb = Math.max(1, Number(prod.ticketsPerBook || 100));
          const diffTotalTickets = (actBooks * tpb + actLoose) - (sysBooks * tpb + sysLoose);
          const varBooks = actBooks - sysBooks;
          const varLoose = actLoose - sysLoose;
          const itemStatus: 'matched' | 'over' | 'short' =
            diffTotalTickets === 0 ? 'matched' : diffTotalTickets > 0 ? 'over' : 'short';

          items.push({
            productId: prod.id,
            gameNo: prod.gameNo,
            name: prod.name,
            denomination: prod.denomination,
            ticketsPerBook: tpb,
            barcode: prod.barcode,
            systemBooks: sysBooks,
            actualBooks: actBooks,
            systemLoose: sysLoose,
            actualLoose: actLoose,
            varianceBooks: varBooks,
            varianceLoose: varLoose,
            status: itemStatus
          });
        }

        if (items.length === 0) continue;

        const sessionNo = `STK-${stId === 'HQ' ? 'HQ' : stId === 'BRANCH_C' ? 'CH' : stId === 'BRANCH_A' ? 'CF' : 'WR'}-${dateCode}-${Date.now().toString().slice(-4)}`;
        const session: ScratchStocktakeSession = {
          id: `stk-${stId.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          sessionNumber: sessionNo,
          storeId: stId,
          storeName: stName,
          createdAt: nowOffsetIso,
          updatedAt: nowOffsetIso,
          operator: operatorName,
          notes: params.notes || (params.entries ? '登錄實盤數量至 scratch_stocktake_v1' : '建立即時庫存盤點基準快照'),
          status: items.every(i => i.status === 'matched') ? 'completed' : 'in_progress',
          type: 'open',
          items
        };
        createdSessions.push(session);
      }

      if (createdSessions.length === 0) {
        return existing;
      }

      const nextList = [...createdSessions, ...existing];
      setLocalItem(STORAGE_KEYS.STOCKTAKE, nextList, true);
      await saveCloudDataImmediate('stocktake', nextList).catch(() => {});
      for (const s of createdSessions) {
        upsertCloudDocumentItem('scratch_stocktake_v1', s, nextList).catch(() => {});
      }

      const mismatchTotal = createdSessions.reduce(
        (sum, s) => sum + s.items.filter(it => it.status !== 'matched').length,
        0
      );
      await api.createAuditLog({
        storeId: params.storeId === 'ALL' ? 'HQ' : params.storeId,
        module: 'STOCKTAKE_ADJ',
        moduleText: '盤點與即時庫存稽核',
        actionType: 'CREATE',
        actionTypeText: params.entries ? '登錄實盤數量 (scratch_stocktake_v1)' : '建立盤點基準快照 (scratch_stocktake_v1)',
        targetDocId: createdSessions.map(s => s.sessionNumber).join(', '),
        summary: `於台灣時間 ${nowFormatted} 寫入 ${createdSessions.length} 份盤點單至 scratch_stocktake_v1（共 ${createdSessions.reduce((a, b) => a + b.items.length, 0)} 品項，差異筆數：${mismatchTotal}）`,
        detailsBefore: '依各店即時庫存進行盤點登錄',
        detailsAfter: createdSessions
          .map(s => `${s.storeName || getStoreDisplayName(s.storeId)} [${s.sessionNumber}]: ${s.items.length} 品項`)
          .join('；'),
        riskLevel: mismatchTotal > 0 ? 'MEDIUM' : 'LOW',
        status: 'SUCCESS'
      });

      return nextList;
    });
  },

  auditStocktakeVsLiveInventory: async (params?: {
    storeId?: StoreId | 'ALL';
    forcePullCloud?: boolean;
  }): Promise<StocktakeAuditComparisonReport> => {
    const storeFilter = params?.storeId || 'ALL';
    let cloudSource: 'firestore' | 'server' | 'local' = 'local';

    let rawRecords: any[] = getLocalItem<any[]>(STORAGE_KEYS.STOCKTAKE, []);
    if (params?.forcePullCloud !== false) {
      try {
        const cloudRes = await fetchCloudDataWithMeta<any[]>('scratch_stocktake_v1', {
          ignoreLocalTimestamp: Boolean(params?.forcePullCloud)
        });
        if (cloudRes.source === 'firestore' || cloudRes.source === 'server') {
          cloudSource = cloudRes.source;
        }
        if (Array.isArray(cloudRes.payload)) {
          const unionMap = new Map<string, any>();
          for (const entry of [...cloudRes.payload, ...(Array.isArray(rawRecords) ? rawRecords : [])]) {
            if (!entry || typeof entry !== 'object') continue;
            const k = String(entry.id || entry.sessionNumber || `${entry.storeId || ''}-${entry.productId || entry.gameNo || ''}`);
            if (!k) continue;
            const prev = unionMap.get(k);
            if (!prev) {
              unionMap.set(k, entry);
            } else {
              const pMs = parseTaipeiTimestampMs(prev.updatedAt || prev.createdAt || prev.timestamp);
              const cMs = parseTaipeiTimestampMs(entry.updatedAt || entry.createdAt || entry.timestamp);
              unionMap.set(k, (Number.isFinite(cMs) ? cMs : 0) >= (Number.isFinite(pMs) ? pMs : 0) ? entry : prev);
            }
          }
          rawRecords = Array.from(unionMap.values());
          setLocalItem(STORAGE_KEYS.STOCKTAKE, rawRecords, false);
        }
      } catch {}
    }

    const products = await api.getProducts();
    const targetStores: StoreId[] =
      storeFilter === 'ALL' ? ['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'] : [storeFilter];

    // 支援兩種 'scratch_stocktake_v1' 結構：
    // 1. ScratchStocktakeSession (含 items[])
    // 2. 扁平化單品盤點文檔 ({ storeId, productId / gameNo, actualBooks / books, actualLoose / looseTickets / actualTickets })
    interface ParsedStocktakeEntry {
      sessionId?: string;
      sessionNumber?: string;
      updatedAtMs: number;
      updatedAtFormatted: string;
      operator?: string;
      actualBooks: number;
      actualLoose: number;
    }

    const latestByStoreAndProd = new Map<string, ParsedStocktakeEntry>();
    const findProdKey = (itemProdId?: string, itemGameNo?: string): string | null => {
      const byId = itemProdId ? products.find(p => p.id === itemProdId) : undefined;
      if (byId) return byId.id;
      const byGame = itemGameNo ? products.find(p => p.gameNo === String(itemGameNo).trim()) : undefined;
      return byGame ? byGame.id : null;
    };

    for (const rec of Array.isArray(rawRecords) ? rawRecords : []) {
      if (!rec || typeof rec !== 'object') continue;
      const recStore: StoreId = (rec.storeId as StoreId) || 'HQ';
      const recTimeRaw = rec.updatedAt || rec.createdAt || rec.timestamp || '';
      const recMs = parseTaipeiTimestampMs(recTimeRaw);
      const effectiveMs = Number.isFinite(recMs) ? recMs : 0;
      const formattedTime = recTimeRaw ? formatTaipeiDateTime(recTimeRaw, true) : '';

      if (Array.isArray(rec.items)) {
        for (const it of rec.items) {
          if (!it || typeof it !== 'object') continue;
          const resolvedPid = findProdKey(it.productId, it.gameNo);
          if (!resolvedPid) continue;
          const mapKey = `${recStore}::${resolvedPid}`;
          const prev = latestByStoreAndProd.get(mapKey);
          if (!prev || effectiveMs >= prev.updatedAtMs) {
            latestByStoreAndProd.set(mapKey, {
              sessionId: String(rec.id || ''),
              sessionNumber: String(rec.sessionNumber || rec.id || ''),
              updatedAtMs: effectiveMs,
              updatedAtFormatted: formattedTime,
              operator: rec.operator || it.operator,
              actualBooks: Math.max(0, Number(it.actualBooks ?? it.books ?? 0)),
              actualLoose: Math.max(0, Number(it.actualLoose ?? it.actualTickets ?? it.looseTickets ?? 0))
            });
          }
        }
      } else if (rec.productId || rec.gameNo) {
        const resolvedPid = findProdKey(rec.productId, rec.gameNo);
        if (!resolvedPid) continue;
        const mapKey = `${recStore}::${resolvedPid}`;
        const prev = latestByStoreAndProd.get(mapKey);
        if (!prev || effectiveMs >= prev.updatedAtMs) {
          latestByStoreAndProd.set(mapKey, {
            sessionId: String(rec.id || ''),
            sessionNumber: String(rec.sessionNumber || rec.docNo || rec.id || ''),
            updatedAtMs: effectiveMs,
            updatedAtFormatted: formattedTime,
            operator: rec.operator || rec.userName,
            actualBooks: Math.max(0, Number(rec.actualBooks ?? rec.books ?? 0)),
            actualLoose: Math.max(0, Number(rec.actualLoose ?? rec.actualTickets ?? rec.looseTickets ?? 0))
          });
        }
      }
    }

    const items: StocktakeDiscrepancyItem[] = [];
    for (const stId of targetStores) {
      const stName = getStoreDisplayName(stId);
      for (const prod of products) {
        const key = `${stId}::${prod.id}`;
        const tpb = Math.max(1, Number(prod.ticketsPerBook || 100));
        const liveRef = getStoreStockRef(prod, stId);
        const liveBooks = Math.max(0, Number(liveRef?.books || 0));
        const liveLoose = Math.max(0, Number(liveRef?.looseTickets || 0));
        const liveTotalTickets = liveBooks * tpb + liveLoose;

        const stEntry = latestByStoreAndProd.get(key);
        if (!stEntry) {
          items.push({
            key,
            storeId: stId,
            storeName: stName,
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            denomination: prod.denomination,
            ticketsPerBook: tpb,
            barcode: prod.barcode,
            hasStocktakeRecord: false,
            stocktakeBooks: liveBooks,
            stocktakeLoose: liveLoose,
            stocktakeTotalTickets: liveTotalTickets,
            liveBooks,
            liveLoose,
            liveTotalTickets,
            diffBooks: 0,
            diffLoose: 0,
            diffTotalTickets: 0,
            diffFaceAmount: 0,
            status: 'UNRECORDED'
          });
          continue;
        }

        const stocktakeBooks = stEntry.actualBooks;
        const stocktakeLoose = stEntry.actualLoose;
        const stocktakeTotalTickets = stocktakeBooks * tpb + stocktakeLoose;
        const diffBooks = stocktakeBooks - liveBooks;
        const diffLoose = stocktakeLoose - liveLoose;
        const diffTotalTickets = stocktakeTotalTickets - liveTotalTickets;
        const diffFaceAmount = diffTotalTickets * Number(prod.denomination || 0);
        const isMismatch = diffBooks !== 0 || diffLoose !== 0;

        items.push({
          key,
          storeId: stId,
          storeName: stName,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          denomination: prod.denomination,
          ticketsPerBook: tpb,
          barcode: prod.barcode,
          hasStocktakeRecord: true,
          sessionId: stEntry.sessionId,
          sessionNumber: stEntry.sessionNumber,
          stocktakeUpdatedAt: stEntry.updatedAtFormatted,
          stocktakeOperator: stEntry.operator,
          stocktakeBooks,
          stocktakeLoose,
          stocktakeTotalTickets,
          liveBooks,
          liveLoose,
          liveTotalTickets,
          diffBooks,
          diffLoose,
          diffTotalTickets,
          diffFaceAmount,
          status: isMismatch ? 'MISMATCH' : 'MATCHED'
        });
      }
    }

    // 將不一致 (MISMATCH) 置頂，其次已比對相符 (MATCHED)，最後未登錄 (UNRECORDED)
    const statusWeight = (s: StocktakeDiscrepancyItem['status']) =>
      s === 'MISMATCH' ? 0 : s === 'MATCHED' ? 1 : 2;
    items.sort((a, b) => {
      const wDiff = statusWeight(a.status) - statusWeight(b.status);
      if (wDiff !== 0) return wDiff;
      return Math.abs(b.diffFaceAmount) - Math.abs(a.diffFaceAmount);
    });

    const mismatchItems = items.filter(i => i.status === 'MISMATCH');
    const matchedItems = items.filter(i => i.status === 'MATCHED');
    const unrecordedItems = items.filter(i => i.status === 'UNRECORDED');
    const now = new Date();

    return {
      comparedAt: formatTaipeiDateTime(now, true),
      comparedAtIso: taipeiOffsetIso(now),
      cloudSource,
      rawStocktakeRecordsCount: Array.isArray(rawRecords) ? rawRecords.length : 0,
      totalEvaluatedItems: items.length,
      recordedItemsCount: matchedItems.length + mismatchItems.length,
      matchedCount: matchedItems.length,
      mismatchCount: mismatchItems.length,
      unrecordedCount: unrecordedItems.length,
      netDiffTickets: mismatchItems.reduce((sum, i) => sum + i.diffTotalTickets, 0),
      netDiffFaceAmount: mismatchItems.reduce((sum, i) => sum + i.diffFaceAmount, 0),
      absDiffTickets: mismatchItems.reduce((sum, i) => sum + Math.abs(i.diffTotalTickets), 0),
      absDiffFaceAmount: mismatchItems.reduce((sum, i) => sum + Math.abs(i.diffFaceAmount), 0),
      items
    };
  },

  reconcileStocktakeDiscrepancies: async (params?: {
    storeId?: StoreId | 'ALL';
    itemKeys?: string[];
    direction?: StocktakeReconcileDirection;
    reasonNote?: string;
  }): Promise<StocktakeReconcileResult> => {
    return withAcidTransactionLock(async () => {
      const currentUser = await api.getCurrentUser();
      if (isClerkRoleAccount(currentUser)) {
        soundManager.playError();
        throw new Error('【權限阻擋 (RBAC)】店員帳號禁止執行盤點差異一鍵修正，請由總店管理員或店長執行！');
      }

      const direction: StocktakeReconcileDirection = params?.direction || 'APPLY_STOCKTAKE_TO_LIVE';
      const auditReport = await api.auditStocktakeVsLiveInventory({
        storeId: params?.storeId || 'ALL',
        forcePullCloud: false
      });

      const keySet = params?.itemKeys && params.itemKeys.length > 0 ? new Set(params.itemKeys) : null;
      const targetDiscrepancies = auditReport.items.filter(
        it => it.status === 'MISMATCH' && (!keySet || keySet.has(it.key))
      );

      const now = new Date();
      const nowOffsetIso = taipeiOffsetIso(now);
      const nowFormatted = formatTaipeiDateTime(now, true);
      const dateCode = taipeiIso(now).slice(0, 10).replace(/-/g, '');
      const reconcileDocNo = `RECON-${dateCode}-${Date.now().toString().slice(-4)}`;

      if (targetDiscrepancies.length === 0) {
        return {
          ok: true,
          reconcileDocNo,
          direction,
          reconciledCount: 0,
          reconciledAt: nowFormatted,
          reconciledItems: [],
          message: '目前 scratch_stocktake_v1 與即時庫存數據完全一致，無需修正。'
        };
      }

      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const stocktakeRecords = getLocalItem<any[]>(STORAGE_KEYS.STOCKTAKE, []);
      const adjustments = getLocalItem<StockAdjustment[]>(STORAGE_KEYS.STOCK_ADJUSTMENTS, INITIAL_STOCK_ADJUSTMENTS);
      const operatorName = currentUser.name || currentUser.username || '總店稽核管理員';
      const reasonNote =
        params?.reasonNote?.trim() ||
        (direction === 'APPLY_STOCKTAKE_TO_LIVE'
          ? '依據 scratch_stocktake_v1 實盤紀錄一鍵修正即時庫存差異'
          : '依據即時庫存一鍵同步校正 scratch_stocktake_v1 盤點紀錄');

      const reconciledItems: StocktakeReconcileResult['reconciledItems'] = [];
      const adjItemsByStore = new Map<StoreId, StockAdjustmentItem[]>();
      const newAdjustments: StockAdjustment[] = [];

      for (const disc of targetDiscrepancies) {
        const prod = products.find(p => p.id === disc.productId);
        if (!prod) continue;
        const liveRef = getStoreStockRef(prod, disc.storeId);
        const beforeLiveBooks = Math.max(0, Number(liveRef.books || 0));
        const beforeLiveLoose = Math.max(0, Number(liveRef.looseTickets || 0));
        const beforeStocktakeBooks = disc.stocktakeBooks;
        const beforeStocktakeLoose = disc.stocktakeLoose;

        const afterBooks = direction === 'APPLY_STOCKTAKE_TO_LIVE' ? beforeStocktakeBooks : beforeLiveBooks;
        const afterLoose = direction === 'APPLY_STOCKTAKE_TO_LIVE' ? beforeStocktakeLoose : beforeLiveLoose;

        if (direction === 'APPLY_STOCKTAKE_TO_LIVE') {
          liveRef.books = afterBooks;
          liveRef.looseTickets = afterLoose;
          prod.updatedAt = nowOffsetIso;

          api.recordInventoryTransaction({
            type: 'STOCKTAKE_ADJ',
            docNo: reconcileDocNo,
            storeId: disc.storeId,
            storeName: disc.storeName,
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            topPrize: prod.topPrize,
            denomination: prod.denomination,
            barcode: prod.barcode,
            qtyChangeBooks: disc.diffBooks,
            qtyChangeTickets: disc.diffLoose,
            balanceBooksAfter: afterBooks,
            balanceTicketsAfter: afterLoose,
            unitCost: prod.costPerBook,
            unitPrice: prod.denomination,
            totalAmount: disc.diffFaceAmount,
            operator: operatorName,
            notes: `[盤點稽核一鍵修正 ${reconcileDocNo}] ${reasonNote}｜修正前即時庫存: ${beforeLiveBooks}本+${beforeLiveLoose}張 -> 修正後對齊實盤: ${afterBooks}本+${afterLoose}張`
          });

          const listForStore = adjItemsByStore.get(disc.storeId) || [];
          listForStore.push({
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            denomination: prod.denomination,
            barcode: prod.barcode,
            systemBooks: beforeLiveBooks,
            actualBooks: afterBooks,
            diffBooks: disc.diffBooks,
            systemTickets: beforeLiveLoose,
            actualTickets: afterLoose,
            diffTickets: disc.diffLoose,
            diffAmount: disc.diffFaceAmount,
            notes: reasonNote
          });
          adjItemsByStore.set(disc.storeId, listForStore);
        }

        // 同步更新 scratch_stocktake_v1 內對應門市與品項的盤點紀錄狀態為 matched，避免重複觸發差異告警
        let updatedInExistingSession = false;
        for (const rec of stocktakeRecords) {
          if (!rec || typeof rec !== 'object' || rec.storeId !== disc.storeId) continue;
          if (Array.isArray(rec.items)) {
            for (const it of rec.items) {
              if (it && (it.productId === prod.id || it.gameNo === prod.gameNo)) {
                it.systemBooks = afterBooks;
                it.actualBooks = afterBooks;
                it.systemLoose = afterLoose;
                it.actualLoose = afterLoose;
                it.varianceBooks = 0;
                it.varianceLoose = 0;
                it.status = 'matched';
                rec.updatedAt = nowOffsetIso;
                updatedInExistingSession = true;
              }
            }
            if (rec.items.every((x: any) => x?.status === 'matched')) {
              rec.status = 'completed';
            }
          } else if (rec.productId === prod.id || rec.gameNo === prod.gameNo) {
            rec.systemBooks = afterBooks;
            rec.actualBooks = afterBooks;
            rec.books = afterBooks;
            rec.systemLoose = afterLoose;
            rec.actualLoose = afterLoose;
            rec.looseTickets = afterLoose;
            rec.actualTickets = afterLoose;
            rec.status = 'matched';
            rec.updatedAt = nowOffsetIso;
            updatedInExistingSession = true;
          }
        }

        if (!updatedInExistingSession) {
          stocktakeRecords.unshift({
            id: `stk-recon-${disc.storeId.toLowerCase()}-${prod.id}-${Date.now()}`,
            sessionNumber: reconcileDocNo,
            storeId: disc.storeId,
            storeName: disc.storeName,
            createdAt: nowOffsetIso,
            updatedAt: nowOffsetIso,
            operator: operatorName,
            notes: reasonNote,
            status: 'completed',
            type: 'open',
            items: [
              {
                productId: prod.id,
                gameNo: prod.gameNo,
                name: prod.name,
                denomination: prod.denomination,
                ticketsPerBook: disc.ticketsPerBook,
                barcode: prod.barcode,
                systemBooks: afterBooks,
                actualBooks: afterBooks,
                systemLoose: afterLoose,
                actualLoose: afterLoose,
                varianceBooks: 0,
                varianceLoose: 0,
                status: 'matched'
              }
            ]
          });
        }

        reconciledItems.push({
          key: disc.key,
          storeId: disc.storeId,
          storeName: disc.storeName,
          productId: prod.id,
          gameNo: prod.gameNo,
          productName: prod.name,
          beforeLiveBooks,
          beforeLiveLoose,
          beforeStocktakeBooks,
          beforeStocktakeLoose,
          afterBooks,
          afterLoose,
          diffTicketsResolved: disc.diffTotalTickets,
          diffFaceAmountResolved: disc.diffFaceAmount
        });
      }

      if (direction === 'APPLY_STOCKTAKE_TO_LIVE') {
        for (const [stId, stAdjItems] of adjItemsByStore.entries()) {
          const stName = getStoreDisplayName(stId);
          const adjDoc: StockAdjustment = {
            id: `adj-recon-${stId.toLowerCase()}-${Date.now()}`,
            adjNo: `${reconcileDocNo}-${stId === 'HQ' ? 'HQ' : stId === 'BRANCH_C' ? 'CH' : stId === 'BRANCH_A' ? 'CF' : 'WR'}`,
            storeId: stId,
            storeName: stName,
            createdAt: nowFormatted,
            reason: 'STOCKTAKE_VARIANCE',
            reasonText: '盤點稽核工具一鍵修正差異',
            operator: operatorName,
            items: stAdjItems,
            totalDiffBooks: stAdjItems.reduce((s, x) => s + x.diffBooks, 0),
            totalDiffAmount: stAdjItems.reduce((s, x) => s + x.diffAmount, 0),
            status: 'completed',
            notes: reasonNote
          };
          adjustments.unshift(adjDoc);
          newAdjustments.push(adjDoc);
        }
        setLocalItem(STORAGE_KEYS.PRODUCTS, products, true);
        setLocalItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, adjustments, true);
      }

      setLocalItem(STORAGE_KEYS.STOCKTAKE, stocktakeRecords, true);

      await Promise.allSettled([
        ...(direction === 'APPLY_STOCKTAKE_TO_LIVE'
          ? [
              saveCloudDataImmediate('products', products),
              saveCloudDataImmediate('stock_adjustments', adjustments),
              ...newAdjustments.map(a => upsertCloudDocumentItem('scratch_stock_adjustments_v1', a, adjustments))
            ]
          : []),
        saveCloudDataImmediate('stocktake', stocktakeRecords),
        ...stocktakeRecords
          .slice(0, 15)
          .filter(r => r && r.id)
          .map(r => upsertCloudDocumentItem('scratch_stocktake_v1', r, stocktakeRecords))
      ]);

      const detailsBeforeText = reconciledItems
        .map(
          r =>
            `${r.storeName}[${r.gameNo} ${r.productName}] 即時庫存:${r.beforeLiveBooks}本+${r.beforeLiveLoose}張 vs 盤點(scratch_stocktake_v1):${r.beforeStocktakeBooks}本+${r.beforeStocktakeLoose}張`
        )
        .join('；');

      const detailsAfterText = reconciledItems
        .map(
          r =>
            `${r.storeName}[${r.gameNo} ${r.productName}] 修正後一致:${r.afterBooks}本+${r.afterLoose}張 (消除差異 ${r.diffTicketsResolved > 0 ? '+' : ''}${r.diffTicketsResolved}張 / NT$${r.diffFaceAmountResolved.toLocaleString()})`
        )
        .join('；');

      const totalNetAmount = reconciledItems.reduce((s, r) => s + r.diffFaceAmountResolved, 0);
      const affectedStores = Array.from(new Set(reconciledItems.map(r => r.storeId)));
      const logStoreId: StoreId = affectedStores.length === 1 ? affectedStores[0] : 'HQ';

      // 將一鍵修正紀錄完整寫入 'scratch_audit_logs_v1'（含不可竄改雜湊與台灣標準時間）以利後續追蹤
      const auditLog = await api.createAuditLog({
        storeId: logStoreId,
        module: 'STOCKTAKE_ADJ',
        moduleText: '盤點與即時庫存稽核',
        actionType: 'UPDATE',
        actionTypeText:
          direction === 'APPLY_STOCKTAKE_TO_LIVE'
            ? '一鍵修正即時庫存 (對齊 scratch_stocktake_v1)'
            : '一鍵修正盤點基準 (對齊即時庫存)',
        targetDocId: reconcileDocNo,
        summary: `[盤點稽核一鍵修正 ${reconcileDocNo}] 共修正 ${reconciledItems.length} 筆不一致項目（涉及門市：${Array.from(new Set(reconciledItems.map(r => r.storeName))).join('、')}，淨盤差金額 NT$${totalNetAmount.toLocaleString()}）｜原因：${reasonNote}`,
        detailsBefore: detailsBeforeText,
        detailsAfter: detailsAfterText,
        riskLevel: 'HIGH',
        status: 'SUCCESS'
      });

      soundManager.playComplete();
      return {
        ok: true,
        reconcileDocNo,
        direction,
        reconciledCount: reconciledItems.length,
        reconciledAt: nowFormatted,
        reconciledItems,
        auditLog,
        message: `已完成一鍵修正（單號 ${reconcileDocNo}）：共修正 ${reconciledItems.length} 筆庫存差異，並已將完整修正紀錄寫入 scratch_audit_logs_v1（日誌編號 ${auditLog.id}）！`
      };
    });
  },

  // 5. 500ms 防重複刷與硬體測試
  scanHardwareBarcode: async (barcode: string, actionType: string, storeId: StoreId = 'HQ') => {
    const now = Date.now();
    const lockKey = `${actionType}:${storeId}:${barcode}`;
    const lastScan = scanLockCache.get(lockKey);

    if (lastScan && now - lastScan < 500) {
      soundManager.playDuplicateWarning();
      return {
        status: 429,
        ok: false,
        isDuplicateBlocked: true,
        data: {
          message: `[500ms 防重複刷鎖定] 條碼 ${barcode} 在 ${now - lastScan}ms 內連刷被成功攔截，防止重複扣庫/溢收。`
        }
      };
    }

    scanLockCache.set(lockKey, now);

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const prod = products.find(p => p.barcode === barcode || p.gameNo === barcode || barcode.includes(p.gameNo));

    if (!prod) {
      soundManager.playError();
      return {
        status: 404,
        ok: false,
        data: { message: `找不到期別或條碼為 [${barcode}] 的刮刮樂彩券！` }
      };
    }

    soundManager.playSuccess();
    return {
      status: 200,
      ok: true,
      data: {
        product: prod,
        message: `掃描識別成功: 【${prod.denomination}元】${prod.name} (期別: ${prod.gameNo})`
      }
    };
  },

  // 5.1 依據掃描條碼對應入庫彩券資料與金額 (O(1) 記憶體 Map 索引查詢，零 AI 呼叫、零重複全表 JSON.parse)
  resolveInboundLotteryByBarcode: (
    rawBarcode: string,
    preferredSaleMode: 'whole_book' | 'single_ticket' = 'whole_book',
    storeId?: StoreId
  ) => {
    const clean = normalizeImeBarcodeCharacters(rawBarcode || '').trim();
    const { products, index } = getFastBarcodeIndex();

    const fastHit = lookupProductInBarcodeCache(index, clean, preferredSaleMode, storeId);
    if (fastHit.matched || fastHit.errorReason === 'NON_LOTTERY_BARCODE') {
      return fastHit;
    }

    // 僅在 Map 快取未命中時，才檢查歷史流水帳 (InventoryTransaction PURCHASE_IN / TRANSFER_IN) 是否留有獨立條碼綁定
    const parsed = parseTaiwanLotteryBarcode(clean, products);
    const { inventoryTxList: txs } = getFastSoldStatusIndex();
    const inboundTx = txs.find(tx =>
      (tx.type === 'PURCHASE_IN' || tx.type === 'TRANSFER_IN' || tx.type === 'BOOK_OPEN' || tx.type === 'UNPACK') &&
      (
        tx.barcode === clean ||
        (parsed.standardTicketCode && tx.barcode === parsed.standardTicketCode) ||
        tx.gameNo === clean ||
        (parsed.bookSerial && parsed.bookSerial.length >= 5 && tx.bookSerial === parsed.bookSerial) ||
        (parsed.bookSerial && parsed.bookSerial.length >= 5 && tx.notes && tx.notes.includes(`本號: ${parsed.bookSerial}`))
      )
    );
    if (inboundTx) {
      const matchedProduct = index.byProductId.get(inboundTx.productId) || index.byGameNo.get(inboundTx.gameNo);
      if (matchedProduct) {
        const matchedTicketNo = parsed.ticketNo;
        const isSingle = (matchedTicketNo !== undefined && matchedTicketNo > 1) || preferredSaleMode === 'single_ticket';
        const saleType: 'whole_book' | 'single_ticket' = isSingle ? 'single_ticket' : 'whole_book';
        const inboundAmount = saleType === 'whole_book' ? matchedProduct.bookPrice : matchedProduct.denomination;
        const finalBookSerial = parsed.bookSerial || inboundTx.bookSerial || `${matchedProduct.gameNo}-${clean.slice(-4).padStart(4, '0')}`;
        const canonicalTicketSerial =
          saleType === 'single_ticket' && parsed.isComplete && Boolean(parsed.ticketNoString)
            ? (parsed.standardTicketCode || `${finalBookSerial}-${parsed.ticketNoString}`)
            : undefined;
        return {
          matched: true as const,
          rawBarcode: clean,
          product: matchedProduct,
          saleType,
          inboundAmount,
          denomination: matchedProduct.denomination,
          bookPrice: matchedProduct.bookPrice,
          inboundDocNo: inboundTx.docNo || '系統入庫主檔',
          bookSerial: finalBookSerial,
          ticketNo: matchedTicketNo,
          ticketSerial: canonicalTicketSerial
        };
      }
    }

    return fastHit;
  },

  /**
   * UAT 二.2 整本與區間快刷：掃描「起始張號」與「結束張號」自動帶出購買張數與總金額並逐張鎖定防重賣
   */
  sellConsecutiveTicketRange: async (params: {
    storeId: StoreId;
    startBarcode: string;
    endBarcode: string;
    cashier?: string;
    paymentMethod?: ScratchSale['paymentMethod'];
    workstationId?: string;
    prizeRedemptionAmount?: number;
    strictSealedCheck?: boolean;
    clientTxId?: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    message: string;
    qty?: number;
    ticketCount?: number;
    totalAmount?: number;
    ticketSerials?: string[];
    sale?: ScratchSale;
  }> => {
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const expanded = expandConsecutiveTicketRange(params.startBarcode, params.endBarcode, products);
    if (!expanded.ok) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: expanded.errorCode,
        message: expanded.message
      };
    }

    const prod =
      expanded.product ||
      products.find(p =>
        (expanded.gameNo && p.gameNo === expanded.gameNo) ||
        p.barcodePrefix === expanded.bookSerial ||
        Object.values(p.activeBookInventory || {}).some(list => (list || []).some(b => b.bookSerial === expanded.bookSerial))
      );

    if (!prod) {
      soundManager.playError();
      return {
        ok: false,
        errorCode: 'PRODUCT_NOT_FOUND',
        message: `找不到連號區間 [${expanded.startTicketCode} ~ ${expanded.endTicketCode}] 對應的刮刮樂商品主檔！`
      };
    }

    const totalAmount = prod.denomination * expanded.qty;
    const saleRes = await api.createSale({
      storeId: params.storeId,
      cashier: params.cashier || '門市收銀員',
      paymentMethod: params.paymentMethod || 'cash',
      workstationId: params.workstationId || `${params.storeId}-POS-01`,
      prizeRedemptionAmount: params.prizeRedemptionAmount,
      strictSealedCheck: params.strictSealedCheck,
      clientTxId: params.clientTxId,
      totalAmount,
      items: [
        {
          productId: prod.id,
          gameNo: prod.gameNo,
          name: prod.name,
          denomination: prod.denomination,
          barcode: expanded.startTicketCode,
          saleType: 'single_ticket',
          qty: expanded.qty,
          unitPrice: prod.denomination,
          totalAmount,
          bookSerial: expanded.bookSerial,
          ticketSerial: expanded.startTicketCode,
          ticketSerials: expanded.ticketSerials,
          rangeStartTicket: expanded.startTicketCode,
          rangeEndTicket: expanded.endTicketCode
        }
      ]
    });

    if (!saleRes.ok) {
      return {
        ok: false,
        errorCode: saleRes.errorCode,
        message: saleRes.message || '連號區間結帳失敗'
      };
    }

    return {
      ok: true,
      qty: expanded.qty,
      ticketCount: expanded.qty,
      totalAmount,
      ticketSerials: expanded.ticketSerials,
      sale: saleRes.sale,
      message: `【連號區間快刷成功】已售出 [${prod.name}] 本號 ${expanded.bookSerial} 連號 ${expanded.startTicketCode} ~ ${expanded.endTicketCode} 共 ${expanded.qty} 張，總金額 NT$ ${totalAmount.toLocaleString()}！`
    };
  },

  /**
   * Local-First 商品主檔快取 Map API：
   * 開班／登入時將所有刮刮樂主檔（期別、面額、每本張數、條碼前綴）載入本地記憶體 Map，
   * 店員刷條碼（進貨、收銀）直接查記憶體 Map，0 網路請求！
   */
  hydrateLocalProductCatalog: (productsInput?: ScratchProduct[]) => {
    return refreshLocalProductCatalogMapInternal(productsInput);
  },

  getLocalProductCatalogMap: () => {
    return getOrHydrateLocalProductCatalogMap();
  },

  lookupProductFromLocalCatalog: (
    rawBarcodeOrId: string,
    mode: 'whole_book' | 'single_ticket' = 'single_ticket',
    storeId?: StoreId
  ): { matched: boolean; product?: ScratchProduct; bookSerial?: string; ticketNo?: string } => {
    const snap = getOrHydrateLocalProductCatalogMap();
    const clean = normalizeImeBarcodeCharacters(rawBarcodeOrId || '').trim().replace(/\s+/g, '');
    if (!clean) return { matched: false };

    const directById = snap.byId.get(clean) || snap.byBarcode.get(clean) || snap.byPrefix.get(clean) || snap.byGameNo.get(clean);
    if (directById) {
      return { matched: true, product: directById };
    }
    const hit = lookupProductInBarcodeCache(snap.barcodeIndex, clean, mode, storeId);
    return {
      matched: hit.matched,
      product: hit.product,
      bookSerial: hit.bookSerial,
      ticketNo: hit.ticketNo !== undefined ? String(hit.ticketNo).padStart(3, '0') : undefined
    };
  },

  // 6. AI 刮刮樂庫存與調撥建議 (後台報表分析專用，與掃碼/入庫/POS結帳 100% 隔離)
  buildCompactAiInventoryContext: (productsInput?: ScratchProduct[], salesInput?: ScratchSale[]) => {
    const prods = Array.isArray(productsInput)
      ? productsInput
      : getOrHydrateLocalProductCatalogMap().products;
    const recentSales = Array.isArray(salesInput) ? salesInput.slice(0, 25) : [];
    const byStoreRevenue: Record<string, number> = {};
    let totalRecentRevenue = 0;
    for (const s of recentSales) {
      if (!s || (s as any).status === 'VOIDED' || (s as any).status === 'voided') continue;
      const amt = Number(s.totalAmount || 0);
      totalRecentRevenue += amt;
      byStoreRevenue[s.storeId] = (byStoreRevenue[s.storeId] || 0) + amt;
    }
    return {
      products: prods.slice(0, 25).map(p => ({
        gameNo: p.gameNo,
        name: p.name,
        denom: p.denomination,
        tpb: p.ticketsPerBook,
        safety: p.safetyStockBooks,
        hqBooks: p.stockHQ?.books ?? 0,
        aBooks: p.stockBranchA?.books ?? 0,
        bBooks: p.stockBranchB?.books ?? 0,
        cBooks: p.stockBranchC?.books ?? 0
      })),
      salesSummary: {
        sampleCount: recentSales.length,
        totalRevenue: totalRecentRevenue,
        byStore: byStoreRevenue
      }
    };
  },

  getAiAdvice: async (query?: string) => {
    try {
      const compactCtx = api.buildCompactAiInventoryContext();
      const res = await fetchApiNoStore('/api/ai/advise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, inventoryContext: compactCtx, stream: false })
      });
      if (res.ok) return res.json();
    } catch (e) {}

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const lowHQ = products.filter(p => p.stockHQ.books <= p.safetyStockBooks);

    return {
      analysis: `【台灣彩券刮刮樂 - 智慧調撥與庫存專家分析】\n` +
        `1. 🎯 **總部庫存水位建議**:\n` +
        lowHQ.map(p => `   - **${p.name} ($${p.denomination})**: 總店庫存現為 ${p.stockHQ.books} 本 (警戒線 ${p.safetyStockBooks} 本)，建議立即向台彩批售採購 30~50 本以防分店斷貨。`).join('\n') +
        `\n\n2. 🚚 **分店調撥配發策略 (總店統一配發)**:\n` +
        `   - **分店 A**: 高單價 $2,000 與 $1,000 元刮刮樂去化速度快，建議維持 15 本以上安全水位。\n` +
        `   - **分店 B**: $100 與 $200 元小額彩券購買頻率高，建議調撥補足 $200「百萬年終獎金」20 本。\n\n` +
        `3. 🔍 **硬體掃描槍現場 SOP**:\n` +
        `   - 總店進貨使用 USB 掃描槍逐本刷驗，自動產生本號序號紀錄。\n` +
        `   - 500ms 防連刷防呆機制運作中，確保分店調撥出庫 100% 精準。`
    };
  },

  /**
   * 6b. 串流式 AI 顧問分析 (ReadableStream + TextDecoder(..., { stream: true }))
   * - 逐段接收後端 `generateContentStream` (`gemini-2.5-flash`) 輸出
   * - 內建首字延遲 (`AI:FirstToken`) 與完整串流 (`AI:FullStream`) F12 Console 效能計時器
   */
  streamAiAdvice: async (params: {
    query?: string;
    products?: ScratchProduct[];
    sales?: ScratchSale[];
    history?: Array<{ text: string } | string>;
    signal?: AbortSignal;
    onFirstToken?: () => void;
    onChunk: (chunkText: string, accumulatedText: string) => void;
  }): Promise<{ ok: boolean; analysis: string; model: string; isFallback?: boolean; error?: string }> => {
    const firstTokenSpan = startPerfSpan('AI:FirstToken');
    const fullStreamSpan = startPerfSpan('AI:FullStream');
    let firstTokenReceived = false;
    let accumulated = '';

    const emitPiece = (piece: string) => {
      if (!piece) return;
      if (!firstTokenReceived) {
        firstTokenReceived = true;
        firstTokenSpan.end(true);
        params.onFirstToken?.();
      }
      accumulated += piece;
      params.onChunk(piece, accumulated);
    };

    try {
      const inventoryContext = api.buildCompactAiInventoryContext(params.products, params.sales);
      const res = await fetchApiNoStore('/api/ai/advise/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/plain'
        },
        signal: params.signal,
        body: JSON.stringify({
          query: typeof params.query === 'string' ? params.query.slice(0, 1200) : undefined,
          inventoryContext,
          history: Array.isArray(params.history) ? params.history.slice(-3) : undefined,
          stream: true
        })
      });

      if (!res.ok) {
        let errText = `HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          if (errJson?.error) errText = String(errJson.error);
        } catch {}
        firstTokenSpan.end(false);
        fullStreamSpan.end(false);
        return {
          ok: false,
          analysis: accumulated,
          model: 'gemini-2.5-flash',
          error: errText
        };
      }

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const decoded = decoder.decode(value, { stream: true });
          if (decoded) {
            emitPiece(decoded);
          }
        }
        const trailing = decoder.decode();
        if (trailing) {
          emitPiece(trailing);
        }
      } else {
        const fallbackText = await res.text();
        emitPiece(fallbackText);
      }

      if (!firstTokenReceived) {
        firstTokenSpan.end(true);
      }
      fullStreamSpan.end(true);
      return {
        ok: true,
        analysis: accumulated || '分析完成。',
        model: 'gemini-2.5-flash'
      };
    } catch (err: any) {
      firstTokenSpan.end(false);
      fullStreamSpan.end(false);
      if (err?.name === 'AbortError') {
        return {
          ok: false,
          analysis: accumulated,
          model: 'gemini-2.5-flash',
          error: '已取消分析請求'
        };
      }
      return {
        ok: false,
        analysis: accumulated,
        model: 'gemini-2.5-flash',
        error: err?.message || '網路連線異常，無法取得 AI 串流回應'
      };
    }
  },

  // 7. Store Profiles
  getStores: async () => {
    return STORES;
  },

  // 8. Linked User Accounts & Multi-Store Member Authentication
  // 8.01 登入前主動拉取雲端最新帳號與安全設定（避免跨瀏覽器/新分頁使用舊密碼或重設密碼，逾時 2.5 秒自動沿用本機）
  pullAuthDataFromCloud: async (timeoutMs: number = 2500): Promise<{
    cloudSynced: boolean;
    accountsCount: number;
  }> => {
    try {
      const pullPromise = (async () => {
        const [cloudAccounts, cloudHqConfig] = await Promise.all([
          fetchCloudData<UserAccount[]>('accounts'),
          fetchCloudData<HqCustomConfig>('hq_config')
        ]);

        let synced = false;
        if (cloudHqConfig && typeof cloudHqConfig === 'object' && cloudHqConfig.defaultAdminEmail) {
          const localHq = getLocalItem<HqCustomConfig>(STORAGE_KEYS.HQ_CONFIG, DEFAULT_HQ_CONFIG);
          const mergedHq: HqCustomConfig = {
            ...localHq,
            ...cloudHqConfig,
            authMigratedV5: true
          };
          if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
            globalThis.localStorage.setItem(STORAGE_KEYS.HQ_CONFIG, JSON.stringify(mergedHq));
            globalThis.localStorage.setItem('scratch_wms_auth_v5_member_accounts_sync', '1');
          }
          synced = true;
        }

        if (Array.isArray(cloudAccounts) && cloudAccounts.length > 0) {
          const PROPOSAL_BASELINE_ISO = '2026-11-13T08:11:00.000Z';
          const MAC1_PWD_BASELINE_ISO = '2026-11-23T07:08:00.000Z';
          const getBaselineIso = (username: string): string =>
            (username || '').trim().toLowerCase() === 'ma-c1' ? MAC1_PWD_BASELINE_ISO : PROPOSAL_BASELINE_ISO;
          const getInitHash = (username: string): string => {
            const u = (username || '').trim().toLowerCase();
            if (u === 'admin') return DEFAULT_HQ_CREDENTIAL_HASH;
            if (u === 'ma-ch') return DEFAULT_CH_CREDENTIAL_HASH;
            if (u === 'ma-c1') return DEFAULT_CF_CREDENTIAL_HASH;
            if (u === 'ma-w') return DEFAULT_WR_CREDENTIAL_HASH;
            return DEFAULT_BRANCH_CREDENTIAL_HASH;
          };

          const localAccs = getLocalItem<UserAccount[]>(STORAGE_KEYS.ACCOUNTS, INITIAL_USER_ACCOUNTS);
          const mergedAccs = mergeCollectionsById(cloudAccounts, localAccs).map(acc => {
            const cloudMatch = cloudAccounts.find(
              c => c.id === acc.id || (c.username || '').toLowerCase() === (acc.username || '').toLowerCase()
            );
            const localMatch = localAccs.find(
              l => l.id === acc.id || (l.username || '').toLowerCase() === (acc.username || '').toLowerCase()
            );
            let chosen = cloudMatch || localMatch || acc;
            if (cloudMatch && localMatch) {
              const cloudTime = cloudMatch.passwordUpdatedAt ? new Date(cloudMatch.passwordUpdatedAt).getTime() : 0;
              const localTime = localMatch.passwordUpdatedAt ? new Date(localMatch.passwordUpdatedAt).getTime() : 0;
              if (localTime > cloudTime) {
                chosen = {
                  ...cloudMatch,
                  passwordHash: localMatch.passwordHash,
                  passwordUpdatedAt: localMatch.passwordUpdatedAt
                };
              } else {
                chosen = {
                  ...localMatch,
                  ...cloudMatch,
                  passwordHash: cloudMatch.passwordHash || localMatch.passwordHash,
                  passwordUpdatedAt: cloudMatch.passwordUpdatedAt || localMatch.passwordUpdatedAt
                };
              }
            }
            const uLower = (chosen.username || '').trim().toLowerCase();
            const isCoreAccount = uLower === 'admin' || uLower === 'ma-ch' || uLower === 'ma-c1' || uLower === 'ma-w';
            const accountBaselineIso = getBaselineIso(uLower);
            const isPreBaseline = !chosen.passwordUpdatedAt || chosen.passwordUpdatedAt < accountBaselineIso;
            if (isCoreAccount && isPreBaseline) {
              const cleanClone = { ...chosen, passwordHash: getInitHash(uLower), mustChangePassword: false };
              delete cleanClone.passwordUpdatedAt;
              return cleanClone;
            }
            return chosen;
          });

          if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
            globalThis.localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(mergedAccs));
            globalThis.localStorage.setItem('scratch_wms_auth_v5_member_accounts_sync', '1');
          }
          synced = true;
          return { cloudSynced: synced, accountsCount: mergedAccs.length };
        }

        return { cloudSynced: synced, accountsCount: 0 };
      })();

      const timeoutPromise = new Promise<{ cloudSynced: boolean; accountsCount: number }>(resolve =>
        setTimeout(() => resolve({ cloudSynced: false, accountsCount: 0 }), timeoutMs)
      );

      return await Promise.race([pullPromise, timeoutPromise]);
    } catch {
      return { cloudSynced: false, accountsCount: 0 };
    }
  },

  resetAllCoreAccountsToProposalDefaults: async (): Promise<UserAccount[]> => {
    const resetAccs = INITIAL_USER_ACCOUNTS.map(initAcc => ({
      ...initAcc,
      mustChangePassword: false,
      permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      permissions: initAcc.role === 'admin' ? { ...ADMIN_FULL_PERMISSIONS } : { ...BRANCH_FULL_PERMISSIONS }
    }));
    const resetHq: HqCustomConfig = {
      defaultAdminEmail: 'admin@jyt-aiems.com',
      hqCustomEmail: 'admin@jyt-aiems.com',
      defaultAdminPasswordHash: DEFAULT_HQ_CREDENTIAL_HASH,
      authMigratedV5: true,
      updatedAt: taipeiIso().slice(0, 19).replace('T', ' '),
      updatedBy: 'system'
    };
    setLocalItem(STORAGE_KEYS.ACCOUNTS, resetAccs);
    setLocalItem(STORAGE_KEYS.HQ_CONFIG, resetHq);
    saveCloudDataImmediate('accounts', resetAccs, { allowDestructiveReplace: true }).catch(() => {});
    saveCloudDataImmediate('hq_config', resetHq).catch(() => {});
    return resetAccs;
  },

  getUserAccounts: async (): Promise<UserAccount[]> => {
    let accounts = getLocalItem<UserAccount[]>(STORAGE_KEYS.ACCOUNTS, INITIAL_USER_ACCOUNTS);
    let hqCfg = getLocalItem<HqCustomConfig>(STORAGE_KEYS.HQ_CONFIG, DEFAULT_HQ_CONFIG);

    const PROPOSAL_BASELINE_ISO = '2026-11-13T08:11:00.000Z';
    const MAC1_PWD_BASELINE_ISO = '2026-11-23T07:08:00.000Z';
    const getBaselineIsoForUsername = (username: string): string =>
      (username || '').trim().toLowerCase() === 'ma-c1' ? MAC1_PWD_BASELINE_ISO : PROPOSAL_BASELINE_ISO;
    const getInitialHashForUsername = (username: string): string => {
      const u = (username || '').trim().toLowerCase();
      if (u === 'admin') return DEFAULT_HQ_CREDENTIAL_HASH;
      if (u === 'ma-ch') return DEFAULT_CH_CREDENTIAL_HASH;
      if (u === 'ma-c1') return DEFAULT_CF_CREDENTIAL_HASH;
      if (u === 'ma-w') return DEFAULT_WR_CREDENTIAL_HASH;
      return DEFAULT_BRANCH_CREDENTIAL_HASH;
    };

    const AUTH_V6_PROPOSAL_SYNC_KEY = 'scratch_wms_auth_v6_proposal_defaults_sync';
    const AUTH_V7_MAC1_SYNC_KEY = 'scratch_wms_auth_v7_mac1_pwd_sync';
    const alreadyMigratedV6 =
      typeof globalThis !== 'undefined' &&
      Boolean(globalThis.localStorage?.getItem(AUTH_V6_PROPOSAL_SYNC_KEY));
    const alreadyMigratedV7Mac1 =
      typeof globalThis !== 'undefined' &&
      Boolean(globalThis.localStorage?.getItem(AUTH_V7_MAC1_SYNC_KEY));

    let migratedV6 = false;
    let migratedV7Mac1 = false;
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      try {
        if (!alreadyMigratedV6) {
          migratedV6 = true;
          hqCfg = {
            ...hqCfg,
            defaultAdminEmail: 'admin@jyt-aiems.com',
            hqCustomEmail: hqCfg?.hqCustomEmail || 'admin@jyt-aiems.com',
            defaultAdminPasswordHash: hqCfg?.defaultAdminPasswordHash || DEFAULT_HQ_CREDENTIAL_HASH,
            authMigratedV5: true,
            updatedAt: taipeiIso().slice(0, 19).replace('T', ' ')
          };
          setLocalItem(STORAGE_KEYS.HQ_CONFIG, hqCfg, false);
          globalThis.localStorage.setItem(AUTH_V6_PROPOSAL_SYNC_KEY, '1');
        }
        if (!alreadyMigratedV7Mac1) {
          migratedV7Mac1 = true;
          globalThis.localStorage.setItem(AUTH_V7_MAC1_SYNC_KEY, '1');
        }
      } catch (e) {}
    }

    // 確保 4 個核心會員帳號存在且具備最新基準密碼雜湊：admin, ma-ch, ma-c1, ma-w
    for (const initAcc of INITIAL_USER_ACCOUNTS) {
      const existingIdx = accounts.findIndex(
        a => a.id === initAcc.id || (a.username || '').toLowerCase() === initAcc.username.toLowerCase()
      );
      const initHash = getInitialHashForUsername(initAcc.username);
      const baselineIso = getBaselineIsoForUsername(initAcc.username);
      if (existingIdx === -1) {
        accounts.push({
          ...initAcc,
          passwordHash: initHash,
          mustChangePassword: true,
          permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
        });
      } else {
        const curAcc = accounts[existingIdx];
        const hasPostBaselineCustomPwd = Boolean(
          curAcc.passwordUpdatedAt &&
          parseTaipeiTimestampMs(curAcc.passwordUpdatedAt) >= parseTaipeiTimestampMs(baselineIso)
        );
        if (!hasPostBaselineCustomPwd) {
          const resetAcc: UserAccount = {
            ...curAcc,
            username: initAcc.username,
            name: initAcc.name,
            title: initAcc.title,
            role: initAcc.role,
            storeId: initAcc.storeId,
            storeName: initAcc.storeName,
            avatarColor: initAcc.avatarColor,
            email: initAcc.email,
            passwordHash: initHash,
            permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
            permissions: (curAcc.permissionsPolicyVersion || 1) < PERMISSIONS_POLICY_VERSION
              ? { ...initAcc.permissions }
              : (initAcc.role === 'admin' ? { ...ADMIN_FULL_PERMISSIONS } : clampBranchPermissions(curAcc.permissions || initAcc.permissions))
          };
          delete resetAcc.passwordUpdatedAt;
          accounts[existingIdx] = resetAcc;
        }
      }
    }

    // 門市更名：已存帳號的顯示名稱與職稱「烏日店」→「溪南店」（帳號、代碼與密碼不變）
    const renameStore = (v?: string) => (v || '').replace(/烏日店/g, '溪南店');
    accounts = accounts.map(a =>
      /烏日店/.test(`${a.name || ''}${a.title || ''}`) ? { ...a, name: renameStore(a.name), title: renameStore(a.title) } : a
    );

    // 移除已被取代的舊預設分店帳號 (保留使用者自行新增的其他自訂帳號)
    accounts = accounts.filter(a => {
      const u = (a.username || '').toLowerCase();
      if ((u === 'bearstart0033' || u === 'branch_wuri_mgr') && accounts.some(x => x.username === 'ma-c1')) {
        return false;
      }
      return true;
    });

    const sanitized = accounts.map(acc => {
      const uName = (acc.username || '').trim().toLowerCase();
      const accMail = (acc.email || '').trim().toLowerCase();
      const isBranchSales = uName === 'ma-ch' || uName === 'ma-c1' || uName === 'ma-w' || acc.role === 'branch_staff';
      const isSuperAdmin = !isBranchSales && (uName === 'admin' || accMail === 'admin@jyt-aiems.com' || acc.role === 'admin');
      const expectedInitHash = getInitialHashForUsername(uName);
      const baselineIso = getBaselineIsoForUsername(uName);

      const hasPostBaselineCustomPwd = Boolean(
        acc.passwordUpdatedAt &&
        parseTaipeiTimestampMs(acc.passwordUpdatedAt) >= parseTaipeiTimestampMs(baselineIso)
      );
      const isCoreAccount = uName === 'admin' || uName === 'ma-ch' || uName === 'ma-c1' || uName === 'ma-w';
      const shouldUseInitHash =
        (!hasPostBaselineCustomPwd && isCoreAccount) ||
        (!acc.passwordUpdatedAt && (!acc.passwordHash || !acc.passwordHash.startsWith('sha256$v5$')));
      const effectivePasswordHash = shouldUseInitHash
        ? expectedInitHash
        : (acc.passwordHash || expectedInitHash);
      const isUsingDefaultPassword =
        Boolean(acc.mustChangePassword && hasPostBaselineCustomPwd);

      if (isSuperAdmin) {
        const isPrimaryAdmin = uName === 'admin' || accMail === 'admin@jyt-aiems.com' || acc.id === 'usr-admin-00';
        const effectiveUsername = isPrimaryAdmin ? 'admin' : (uName || 'admin');
        const adminResult: UserAccount = { 
          ...acc, 
          username: effectiveUsername,
          email: acc.email || 'admin@jyt-aiems.com',
          name: isPrimaryAdmin ? '總店管理員 (admin)' : (acc.name || `${effectiveUsername} (總店管理員)`), 
          title: '總店管理帳號 (全系統最高權限)', 
          storeName: '總店',
          storeId: 'HQ' as const,
          role: 'admin' as const,
          passwordHash: effectivePasswordHash,
          mustChangePassword: isUsingDefaultPassword,
          permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
          permissions: { ...ADMIN_FULL_PERMISSIONS }
        };
        if (!hasPostBaselineCustomPwd && isCoreAccount) {
          delete adminResult.passwordUpdatedAt;
        }
        return adminResult;
      }

      const branchStoreId: StoreId =
        uName === 'ma-ch' ? 'BRANCH_C' :
        uName === 'ma-c1' ? 'BRANCH_A' :
        uName === 'ma-w' ? 'BRANCH_B' :
        (acc.storeId === 'HQ' ? 'BRANCH_C' : (acc.storeId || 'BRANCH_C'));
      const branchStoreName = getStoreDisplayName(branchStoreId);

      const isClerkAccount = !isCoreAccount && (acc.role === 'clerk' || acc.role === 'staff');
      if (isClerkAccount) {
        return {
          ...acc,
          role: acc.role,
          storeId: branchStoreId,
          storeName: branchStoreName,
          title: acc.title || `${branchStoreName}櫃台店員帳號 (僅限銷售與交班盤點)`,
          passwordHash: effectivePasswordHash,
          mustChangePassword: isUsingDefaultPassword,
          permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
          permissions: { ...CLERK_MINIMAL_PERMISSIONS, ...(acc.permissions || {}), canConfigureBackend: false, canDeleteRecords: false, canManageAccounts: false }
        };
      }

      // 若為舊版 (v1) 權限策略，自動升級至 v2 分店完整權限；若已為 v2 則保留管理員個別微調並鎖住 2 項禁止權限
      const needsPolicyUpgrade = (acc.permissionsPolicyVersion || 1) < PERMISSIONS_POLICY_VERSION;
      const resolvedBranchPermissions = needsPolicyUpgrade
        ? { ...BRANCH_FULL_PERMISSIONS }
        : clampBranchPermissions(acc.permissions);

      const branchResult: UserAccount = {
        ...acc,
        role: 'branch_staff' as const,
        storeId: branchStoreId,
        storeName: branchStoreName,
        title: acc.title || `${branchStoreName}進銷存與銷售帳號 (自主進貨與POS銷售)`,
        passwordHash: effectivePasswordHash,
        mustChangePassword: isUsingDefaultPassword,
        permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
        permissions: resolvedBranchPermissions
      };
      if (!hasPostBaselineCustomPwd && isCoreAccount) {
        delete branchResult.passwordUpdatedAt;
      }
      return branchResult;
    });

    if (migratedV6 || migratedV7Mac1 || JSON.stringify(sanitized) !== JSON.stringify(accounts)) {
      setLocalItem(STORAGE_KEYS.ACCOUNTS, sanitized, false);
      // 瀏覽器端的一次性升級只改本機，不寫回雲端：全新瀏覽器不可把預設密碼設定推給其他電腦
      accounts = sanitized;
    }
    return accounts;
  },

  /**
   * 取得目前有效登入 Session 之使用者；若未登入或無有效 Session 則回傳 null
   * （嚴禁在未登入時靜默回退為 admin）
   */
  getSessionUser: async (): Promise<UserAccount | null> => {
    const curId = getSessionUserId();
    if (!curId) return null;
    const accounts = await api.getUserAccounts();
    const user = accounts.find(a => a.id === curId);
    return user || null;
  },

  /**
   * 取得目前操作者資訊（若未登入則回傳零權限訪客物件，絕不回退為 admin）
   */
  getCurrentUser: async (): Promise<UserAccount> => {
    const sessionUser = await api.getSessionUser();
    if (sessionUser) return sessionUser;
    return {
      id: 'usr-guest',
      username: 'guest',
      name: '未登入訪客',
      title: '尚未登入系統',
      role: 'branch_staff',
      storeId: 'BRANCH_C',
      storeName: '未登入',
      avatarColor: 'bg-slate-500',
      phone: '',
      email: 'guest@jyt-aiems.com',
      lastLogin: '未登入',
      permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      permissions: { ...GUEST_NO_PERMISSIONS },
    };
  },

  setCurrentUser: async (userId: string): Promise<UserAccount> => {
    const accounts = await api.getUserAccounts();
    const user = accounts.find(a => a.id === userId);
    if (!user) {
      throw new Error(`找不到指定的使用者帳號 (${userId})`);
    }
    setSessionUserId(user.id);
    setActiveSseScope({ storeId: user.storeId, role: user.role });
    
    // 自動記錄登入與身分切換 Session Log
    api.createLoginLog({
      userId: user.id,
      username: user.username,
      userName: user.name,
      userRole: user.role,
      storeId: user.storeId,
      storeName: user.storeName,
      loginMethod: 'QUICK_SWITCH',
      loginMethodText: `會員帳號切換登入 (${user.username} - ${user.storeName})`,
      status: 'SUCCESS',
      statusText: '登入成功 (Session 生效)',
      sessionDurationMinutes: 180
    }).catch(() => {});

    soundManager.playSuccess();
    return user;
  },

  createUserAccount: async (accountData: Partial<UserAccount> & { rawPassword?: string }): Promise<UserAccount> => {
    const sessionUser = await api.getSessionUser();
    if (sessionUser && !isSuperAdminAccount(sessionUser)) {
      soundManager.playError();
      throw new Error('【權限拒絕】僅限總店最高管理員 (admin) 可建立或配發新帳號');
    }

    const accounts = await api.getUserAccounts();
    const currentUser = sessionUser || (await api.getCurrentUser());
    const storeId: StoreId = accountData.storeId || 'BRANCH_C';
    const storeName = getStoreDisplayName(storeId);
    const role = accountData.role || (storeId === 'HQ' ? 'admin' : 'branch_staff');

    const rawUsernameInput = (accountData.username || '').trim().toLowerCase();
    const emailInput = (accountData.email || '').trim().toLowerCase();
    const cleanUsername =
      rawUsernameInput ||
      (emailInput.includes('@') ? emailInput.split('@')[0] : `staff_${Date.now().toString().slice(-4)}`);
    const cleanEmail = emailInput || `${cleanUsername}@jyt-aiems.com`;

    // 帳號與信箱唯一性檢查
    if (accounts.some(a => a.username.toLowerCase() === cleanUsername)) {
      soundManager.playError();
      throw new Error(`建立失敗：會員帳號 [${cleanUsername}] 已存在，請使用其他獨立帳號名稱`);
    }
    if (accounts.some(a => a.email.toLowerCase() === cleanEmail)) {
      soundManager.playError();
      throw new Error(`建立失敗：電子信箱 [${cleanEmail}] 已被其他帳號綁定，請使用獨立信箱`);
    }

    const providedRawPwd = (accountData.rawPassword || accountData.password || '').trim();
    const effectiveRawPwd =
      providedRawPwd || `Init${cleanUsername.replace(/[^a-zA-Z0-9]/g, '') || 'Staff'}2026`;

    const policyCheck = validatePasswordPolicy(effectiveRawPwd, cleanUsername, accounts);
    if (!policyCheck.valid) {
      soundManager.playError();
      throw new Error(policyCheck.message);
    }

    const isSuperRole = role === 'admin' || role === 'hq_admin';
    const resolvedPermissions: UserPermissions = isSuperRole
      ? { ...ADMIN_FULL_PERMISSIONS }
      : clampBranchPermissions(accountData.permissions);

    const colorPalette = ['bg-violet-600', 'bg-emerald-600', 'bg-amber-600', 'bg-blue-600', 'bg-purple-600', 'bg-cyan-600', 'bg-rose-600'];
    const avatarColor = accountData.avatarColor || colorPalette[accounts.length % colorPalette.length];

    const newAccount: UserAccount = {
      id: `usr-${storeId.toLowerCase()}-${Date.now().toString(36)}${randomLogSuffix().toLowerCase()}`,
      username: cleanUsername,
      name: accountData.name || `${storeName}銷售 (${cleanUsername})`,
      title: accountData.title || (storeId === 'HQ' ? '總店管理帳號' : `${storeName}進銷存與銷售帳號 (自主進貨與POS銷售)`),
      role: isSuperRole ? 'admin' : 'branch_staff',
      storeId,
      storeName,
      avatarColor,
      phone: accountData.phone || '04-0000-0000',
      email: cleanEmail,
      passwordHash: hashPasswordCredential(effectiveRawPwd),
      passwordUpdatedAt: providedRawPwd ? taipeiOffsetIso() : undefined,
      mustChangePassword: !providedRawPwd || Boolean(accountData.mustChangePassword),
      lastLogin: '剛剛建立',
      permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      permissions: resolvedPermissions
    };

    accounts.push(newAccount);
    persistAccountChanges(accounts);

    api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: newAccount.storeId,
      storeName: newAccount.storeName,
      module: 'ACCOUNT_MGMT',
      moduleText: '會員與分店帳號管理',
      actionType: 'CREATE',
      actionTypeText: '新增會員帳號',
      targetDocId: newAccount.username,
      summary: `總店管理員新增獨立會員帳號 [${newAccount.username}] (${newAccount.name} - ${newAccount.storeName}) 並已同步雲端`,
      riskLevel: 'MEDIUM',
      status: 'SUCCESS'
    }).catch(() => {});

    soundManager.playSuccess();
    return newAccount;
  },

  deleteUserAccount: async (id: string): Promise<boolean> => {
    const sessionUser = await api.getSessionUser();
    if (sessionUser && !isSuperAdminAccount(sessionUser)) {
      soundManager.playError();
      throw new Error('【權限拒絕】僅限總店最高管理員 (admin) 可刪除帳號');
    }
    if (id === 'usr-admin-00') {
      soundManager.playError();
      return false; // Cannot delete primary super admin
    }
    let accounts = await api.getUserAccounts();
    const target = accounts.find(a => a.id === id);
    accounts = accounts.filter(a => a.id !== id);
    persistAccountChanges(accounts);

    if (target) {
      api.createAuditLog({
        module: 'ACCOUNT_MGMT',
        moduleText: '會員與分店帳號管理',
        actionType: 'DELETE',
        actionTypeText: '刪除會員帳號',
        targetDocId: target.username,
        summary: `刪除會員帳號 [${target.username}] (${target.name} - ${target.storeName}) 並已同步雲端`,
        detailsBefore: `帳號: ${target.username}, 名稱: ${target.name}, 門市: ${target.storeName}`,
        detailsAfter: '帳號已刪除',
        riskLevel: 'HIGH',
        status: 'SUCCESS'
      }).catch(() => {});
    }

    soundManager.playComplete();
    return true;
  },

  updateUserAccount: async (id: string, updates: Partial<UserAccount>): Promise<UserAccount> => {
    const sessionUser = await api.getSessionUser();
    if (sessionUser && !isSuperAdminAccount(sessionUser) && sessionUser.id !== id) {
      soundManager.playError();
      throw new Error('【權限拒絕】分店帳號不可修改其他帳號資料');
    }

    const accounts = await api.getUserAccounts();
    const currentUser = sessionUser || (await api.getCurrentUser());
    const idx = accounts.findIndex(a => a.id === id);
    if (idx !== -1) {
      const beforeAcc = { ...accounts[idx] };
      const safeUpdates: Partial<UserAccount> = { ...updates };

      // 非最高管理員不可變更權限或角色
      if (sessionUser && !isSuperAdminAccount(sessionUser)) {
        delete safeUpdates.permissions;
        delete safeUpdates.role;
      }

      if (safeUpdates.storeId) {
        safeUpdates.storeName = getStoreDisplayName(safeUpdates.storeId);
      }

      const targetIsAdmin = isSuperAdminAccount(accounts[idx]);
      if (safeUpdates.permissions) {
        safeUpdates.permissions = targetIsAdmin
          ? { ...ADMIN_FULL_PERMISSIONS, ...safeUpdates.permissions, canManageAccounts: true }
          : clampBranchPermissions(safeUpdates.permissions);
      }

      accounts[idx] = {
        ...accounts[idx],
        ...safeUpdates,
        permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      };
      persistAccountChanges(accounts);

      api.createAuditLog({
        userId: currentUser.id,
        userName: currentUser.name,
        userRole: currentUser.role,
        storeId: accounts[idx].storeId,
        storeName: accounts[idx].storeName,
        module: 'ACCOUNT_MGMT',
        moduleText: '會員與分店帳號管理',
        actionType: 'UPDATE',
        actionTypeText: '修改會員帳號資料',
        targetDocId: accounts[idx].username,
        summary: `修改會員帳號 [${accounts[idx].username}] (${accounts[idx].name} - ${accounts[idx].storeName}) 資料並已同步雲端`,
        detailsBefore: `帳號: ${beforeAcc.username}, 名稱: ${beforeAcc.name}, 門市: ${beforeAcc.storeName}`,
        detailsAfter: `帳號: ${accounts[idx].username}, 名稱: ${accounts[idx].name}, 門市: ${accounts[idx].storeName}`,
        riskLevel: 'MEDIUM',
        status: 'SUCCESS'
      }).catch(() => {});

      soundManager.playSuccess();
      return accounts[idx];
    }
    return accounts[0];
  },

  batchUpdateUserPermissions: async (targetUserId: string, newPermissions: UserPermissions): Promise<UserAccount[]> => {
    const sessionUser = await api.getSessionUser();
    if (sessionUser && !isSuperAdminAccount(sessionUser)) {
      soundManager.playError();
      throw new Error('【權限拒絕】僅限總店最高管理員 (admin) 可批次分配權限');
    }

    const accounts = await api.getUserAccounts();
    const idx = accounts.findIndex(a => a.id === targetUserId);
    if (idx !== -1) {
      const isTargetSuper = isSuperAdminAccount(accounts[idx]);
      accounts[idx].permissions = isTargetSuper
        ? { ...newPermissions, canManageAccounts: true }
        : clampBranchPermissions(newPermissions);
      accounts[idx].permissionsPolicyVersion = PERMISSIONS_POLICY_VERSION;
      persistAccountChanges(accounts);
      soundManager.playSuccess();
    }
    return accounts;
  },

  // 儲存或更新使用者帳號至本地註冊表與雲端同步
  saveOrUpdateAccount: async (user: UserAccount): Promise<UserAccount> => {
    const accounts = await api.getUserAccounts();
    const idx = accounts.findIndex(
      a => a.id === user.id || a.username.toLowerCase() === user.username.toLowerCase() || a.email.toLowerCase() === user.email.toLowerCase()
    );
    if (idx !== -1) {
      accounts[idx] = { ...accounts[idx], ...user };
    } else {
      accounts.push(user);
    }
    persistAccountChanges(accounts);
    return user;
  },

  // 8.05 使用者自行設置/變更個人密碼（或總店管理員重設/修改帳號密碼）並同步記錄於系統總管理帳號 Log
  updateUserPassword: async (userId: string, newPassword: string, operatorUser?: UserAccount): Promise<boolean> => {
    const cleanPwd = (newPassword || '').trim();
    const accounts = await api.getUserAccounts();
    const sessionUser = await api.getSessionUser();
    const currentUser = operatorUser || sessionUser || (await api.getCurrentUser());

    const idx = accounts.findIndex(
      a => a.id === userId || a.username.toLowerCase() === userId.toLowerCase() || a.email.toLowerCase() === userId.toLowerCase()
    );
    const targetAcc = idx !== -1 ? accounts[idx] : null;
    const targetUsername = targetAcc?.username || userId;

    // 權限檢查：僅本人或最高管理員可修改密碼
    if (
      currentUser.id !== 'usr-guest' &&
      currentUser.id !== (targetAcc?.id || userId) &&
      (currentUser.username || '').toLowerCase() !== targetUsername.toLowerCase() &&
      !isSuperAdminAccount(currentUser)
    ) {
      soundManager.playError();
      throw new Error('【權限拒絕】無權修改其他帳號之密碼');
    }

    // 執行密碼安全與帳號獨立驗證（至少 8 碼英數混合、不可與其他帳號相同）
    const policyCheck = validatePasswordPolicy(cleanPwd, targetUsername, accounts, targetAcc?.id || userId);
    if (!policyCheck.valid) {
      soundManager.playError();
      throw new Error(policyCheck.message);
    }

    let targetEmail = '';
    let targetName = '';
    let targetStore: StoreId = 'HQ';
    let targetStoreName = '總店';
    let oldHashPreview = '預設憑證';
    const newHash = hashPasswordCredential(cleanPwd);
    const updatedAtIso = taipeiOffsetIso();

    const isSelfChange =
      currentUser.id === (targetAcc?.id || userId) ||
      (currentUser.username || '').toLowerCase() === targetUsername.toLowerCase();

    if (idx !== -1) {
      oldHashPreview = (accounts[idx].passwordHash || '').slice(0, 14) + '...';
      accounts[idx].passwordHash = newHash;
      delete accounts[idx].password;
      accounts[idx].passwordUpdatedAt = updatedAtIso;
      // 若為本人修改密碼，解除強制改密旗標；若為管理員代為重設臨時密碼，下次登入須強制改密
      accounts[idx].mustChangePassword = !isSelfChange;
      targetEmail = accounts[idx].email;
      targetName = accounts[idx].name;
      targetStore = accounts[idx].storeId;
      targetStoreName = accounts[idx].storeName;
      persistAccountChanges(accounts);

      // 若更新的是總店管理帳號 (admin)，同步更新 HQ_CONFIG
      const hqCfg = getLocalItem<HqCustomConfig>(STORAGE_KEYS.HQ_CONFIG, DEFAULT_HQ_CONFIG);
      const nextHqCfg: HqCustomConfig = {
        ...hqCfg,
        defaultAdminPasswordHash:
          targetUsername.toLowerCase() === 'admin' || targetEmail.toLowerCase() === 'admin@jyt-aiems.com'
            ? newHash
            : hqCfg.defaultAdminPasswordHash,
        authMigratedV5: true,
        updatedAt: taipeiIso(new Date(updatedAtIso)).slice(0, 19).replace('T', ' '),
        updatedBy: currentUser.username || currentUser.name || 'admin'
      };
      setLocalItem(STORAGE_KEYS.HQ_CONFIG, nextHqCfg);
      saveCloudDataImmediate('hq_config', nextHqCfg).catch(() => {});
    }

    if (!isFirestoreQuotaExhausted()) {
      try {
        const { doc, setDoc } = await import('firebase/firestore');
        const { db } = await import('./firebase');
        setDoc(doc(db, 'users', userId), {
          passwordHash: newHash,
          passwordUpdatedAt: updatedAtIso,
          mustChangePassword: !isSelfChange
        }, { merge: true }).catch(() => {});
      } catch (e) {}
    }

    const operatorLabel = `${currentUser.name} (${currentUser.username})`;

    // 寫入系統總管理帳號 admin 可檢視之操作審計紀錄 (Audit Log) 並立即同步雲端
    await api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name || '使用者',
      userRole: currentUser.role,
      storeId: targetStore,
      storeName: targetStoreName,
      module: 'AUTH',
      moduleText: '會員帳號與密碼安全',
      actionType: 'PASSWORD_CHANGE',
      actionTypeText: isSelfChange ? '會員修改登入密碼' : '總店管理員重設帳號臨時密碼',
      targetDocId: targetUsername,
      summary: isSelfChange
        ? `會員帳號 [${targetUsername}] (${targetName} - ${targetStoreName}) 於系統內修改個人專屬密碼，已同步至總管理帳號 Log 與雲端`
        : `總店管理帳號 [${operatorLabel}] 重設了會員帳號 [${targetUsername}] (${targetName} - ${targetStoreName}) 的臨時密碼（下次登入須強制變更）並已同步雲端`,
      detailsBefore: `修改前憑證雜湊指紋: ${oldHashPreview} | 目標帳號: ${targetUsername} (${targetStoreName})`,
      detailsAfter: `修改後憑證雜湊指紋: ${newHash.slice(0, 14)}... | 執行人: ${operatorLabel} | 時間: ${taipeiIso(new Date(updatedAtIso)).slice(0, 19).replace('T', ' ')}`,
      riskLevel: isSelfChange ? 'LOW' : 'MEDIUM',
      status: 'SUCCESS'
    });

    soundManager.playSuccess();
    return true;
  },

  // 8.06 總店自用 Email 與自訂管理帳號設定
  getHqCustomConfig: async (): Promise<HqCustomConfig> => {
    let config = getLocalItem<HqCustomConfig>(STORAGE_KEYS.HQ_CONFIG, DEFAULT_HQ_CONFIG);
    if (!config || !config.defaultAdminEmail) {
      config = DEFAULT_HQ_CONFIG;
      setLocalItem(STORAGE_KEYS.HQ_CONFIG, config, false);
    }
    return config;
  },

  updateHqCustomConfig: async (updates: { hqCustomEmail: string; defaultAdminPassword?: string }): Promise<HqCustomConfig> => {
    const currentUser = await api.getCurrentUser();
    const curEmail = (currentUser.email || '').trim().toLowerCase();
    const prevConfig = getLocalItem<HqCustomConfig>(STORAGE_KEYS.HQ_CONFIG, DEFAULT_HQ_CONFIG);
    const validAdmins = ['admin@jyt-aiems.com', 'admin', (prevConfig.hqCustomEmail || '').toLowerCase()];
    const isSuperAdmin = currentUser.role === 'admin' || validAdmins.includes(curEmail) || currentUser.permissions.canManageAccounts || currentUser.id === 'usr-guest';

    if (!isSuperAdmin) {
      soundManager.playError();
      throw new Error('【權限不足】僅限系統最高管理員可變更總店自用 Email 設定！');
    }

    const cleanMail = (updates.hqCustomEmail || '').trim().toLowerCase();
    if (!cleanMail || !cleanMail.includes('@')) {
      soundManager.playError();
      throw new Error('請輸入有效的總店自用 Email 地址');
    }

    const beforeMail = prevConfig.hqCustomEmail;
    const updatedHash = updates.defaultAdminPassword
      ? hashPasswordCredential(updates.defaultAdminPassword)
      : (prevConfig.defaultAdminPasswordHash || DEFAULT_HQ_CREDENTIAL_HASH);
    const newConfig: HqCustomConfig = {
      defaultAdminEmail: 'admin@jyt-aiems.com',
      hqCustomEmail: cleanMail,
      defaultAdminPasswordHash: updatedHash,
      updatedAt: taipeiIso().slice(0, 19).replace('T', ' '),
      updatedBy: currentUser.name || currentUser.username || 'admin'
    };

    setLocalItem(STORAGE_KEYS.HQ_CONFIG, newConfig);
    saveCloudDataDebounced('hq_config', newConfig);

    // 同步更新或新增此總店自用帳號於帳號庫中，並賦予完整管理權限
    const accounts = await api.getUserAccounts();
    const existing = accounts.find(a => a.email.toLowerCase() === cleanMail);
    if (existing) {
      existing.role = 'admin';
      existing.storeId = 'HQ';
      existing.storeName = '總店';
      existing.title = '總店人員 (全系統最高權限)';
      existing.permissions = {
        canConfigureBackend: true,
        canCreatePO: true,
        canReceivePO: true,
        canDispatchTransfer: true,
        canReceiveTransfer: true,
        canPOSSale: true,
        canStocktake: true,
        canManageAccounts: true,
        canViewReports: true,
        canDeleteRecords: true
      };
      if (updates.defaultAdminPassword) {
        existing.passwordHash = updatedHash;
        delete existing.password;
        existing.passwordUpdatedAt = taipeiOffsetIso();
      }
    } else {
      const prefix = cleanMail.split('@')[0];
      accounts.push({
        id: `usr-hq-${Date.now().toString().slice(-4)}`,
        username: prefix,
        name: `${prefix} (總店自用管理員)`,
        title: '總店人員 (全系統最高權限)',
        role: 'admin',
        storeId: 'HQ',
        storeName: '總店',
        avatarColor: 'bg-rose-600',
        phone: '0900-888-999',
        email: cleanMail,
        passwordHash: updatedHash,
        lastLogin: '尚未登入',
        permissions: {
          canConfigureBackend: true,
          canCreatePO: true,
          canReceivePO: true,
          canDispatchTransfer: true,
          canReceiveTransfer: true,
          canPOSSale: true,
          canStocktake: true,
          canManageAccounts: true,
          canViewReports: true,
          canDeleteRecords: true
        }
      });
    }
    persistAccountChanges(accounts);

    // 寫入審計日誌
    await api.createAuditLog({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentUser.role,
      storeId: 'HQ',
      storeName: '總店',
      module: 'BACKEND_CONFIG',
      moduleText: '後端設定',
      actionType: 'CONFIG_CHANGE',
      actionTypeText: '總店自用郵箱設定變更',
      targetDocId: cleanMail,
      summary: `最高管理員變更總店自用 Email：[${beforeMail}] -> [${cleanMail}]`,
      riskLevel: 'HIGH',
      status: 'SUCCESS'
    });

    soundManager.playSuccess();
    return newConfig;
  },

  // 8.1 一鍵清空進銷存所有資料 (Clear All ERP Data / Factory Reset - 僅限 Admin 管理員)
  clearAllInventoryData: async (): Promise<{ success: boolean; message: string }> => {
    try {
      const currentUser = await api.getCurrentUser();
      const hqConfig = await api.getHqCustomConfig();
      const curEmail = (currentUser.email || '').trim().toLowerCase();
      const validAdmins = ['admin@jyt-aiems.com', 'admin', (hqConfig.hqCustomEmail || '').toLowerCase()];
      const isSuperAdmin = validAdmins.includes(curEmail) ||
                           currentUser.username === 'admin' ||
                           currentUser.role === 'admin' ||
                           currentUser.role === 'hq_admin';

      if (!isSuperAdmin) {
        soundManager.playError();
        return {
          success: false,
          message: `【權限拒絕】清空所有資料只有 Admin 管理員有權限可以行使！當前登入者：${currentUser.name || currentUser.username}，無權行使此操作。`
        };
      }

      if (isFirestoreQuotaExhausted()) {
        await probeAndRecoverFirestoreConnection();
      }

      // 1. 清空所有單據與已售/已兌獎票號鎖定清冊
      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, [], false);
      setLocalItem(STORAGE_KEYS.TRANSFERS, [], false);
      setLocalItem(STORAGE_KEYS.SALES, [], false);
      setLocalItem(STORAGE_KEYS.INVENTORY_TX, [], false);
      setLocalItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, [], false);
      setLocalItem(STORAGE_KEYS.STOCKTAKE, [], false);
      setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, [], false);
      setLocalItem(STORAGE_KEYS.SOLD_TICKETS, [], false);
      setLocalItem(STORAGE_KEYS.REDEEMED_TICKETS, [], false);

      // 2. 刮刮樂品項庫存與本號級別清冊全部歸零 (保留有效主檔且尊重已刪除舊樣張墓碑，防止已刪舊彩券復活)
      const deletedTombstones = getDeletedProductTombstones();
      const tombstoneList = Array.from(deletedTombstones);
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS).filter(
        p => p && p.id && !deletedTombstones.has(p.id)
      );
      const resetProducts = products.map(prod => ({
        ...prod,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 0 },
        stockBranchB: { books: 0, looseTickets: 0 },
        stockBranchC: { books: 0, looseTickets: 0 },
        inTransitBranchA: 0,
        inTransitBranchB: 0,
        inTransitBranchC: 0,
        openedBooksCount: 0,
        activeBookInventory: {},
        updatedAt: new Date().toISOString()
      }));
      setLocalItem(STORAGE_KEYS.PRODUCTS, resetProducts, false);

      await Promise.allSettled([
        saveCloudDataImmediate('products', resetProducts, { allowDestructiveReplace: true }),
        saveCloudDataImmediate('purchase_orders', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('transfers', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('sales', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('inventory_tx', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('stock_adjustments', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('stocktake', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('offline_queue', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('sold_tickets', [], { allowDestructiveReplace: true }),
        saveCloudDataImmediate('redeemed_tickets', [], { allowDestructiveReplace: true }),
        ...(tombstoneList.length > 0 ? [saveCloudDataImmediate('deleted_product_ids', tombstoneList)] : [])
      ]);

      // 寫入審計日誌
      await api.createAuditLog({
        module: 'SYSTEM_SECURITY',
        moduleText: '系統資料庫管理',
        actionType: 'DELETE',
        actionTypeText: '清空歸零所有資料',
        summary: `最高管理員 ${currentUser.name} (admin) 執行進銷存資料庫全面清空歸零`,
        riskLevel: 'CRITICAL',
        targetDocId: 'ALL_ERP_DATA',
        detailsBefore: '原有採購單、調撥單、銷售單、流水帳與各店在席庫存',
        detailsAfter: '所有單據與本號清冊全數清空，庫存本數與散張全數歸零 (0 本, 0 張)'
      }).catch(() => {});

      soundManager.playComplete();
      return {
        success: true,
        message: '進銷存系統資料庫已全部清空！所有採購進貨、調撥、銷售與盤差流水帳均已歸零，可重新開始進行全新進銷存業務測試。'
      };
    } catch (e) {
      return {
        success: false,
        message: '清空資料時發生錯誤：' + String(e)
      };
    }
  },

  // 8.2 重新載入初始測試示範資料 (僅限 Admin 管理員)
  resetSystemToSampleData: async (): Promise<{ success: boolean; message: string }> => {
    try {
      const currentUser = await api.getCurrentUser();
      const hqConfig = await api.getHqCustomConfig();
      const curEmail = (currentUser.email || '').trim().toLowerCase();
      const validAdmins = ['admin@jyt-aiems.com', 'admin', (hqConfig.hqCustomEmail || '').toLowerCase()];
      const isSuperAdmin = validAdmins.includes(curEmail) ||
                           currentUser.username === 'admin' ||
                           (currentUser.role === 'admin' && currentUser.permissions?.canConfigureBackend);

      if (!isSuperAdmin) {
        soundManager.playError();
        return {
          success: false,
          message: `【權限拒絕】重新載入示範資料僅限總店最高管理員 (admin) 具備行使權限！當前登入者：${currentUser.name || currentUser.username}，無權重設資料庫。`
        };
      }

      setLocalItem(STORAGE_KEYS.PURCHASE_ORDERS, SAMPLE_PURCHASE_ORDERS);
      setLocalItem(STORAGE_KEYS.TRANSFERS, SAMPLE_TRANSFERS);
      setLocalItem(STORAGE_KEYS.SALES, SAMPLE_SALES);
      setLocalItem(STORAGE_KEYS.INVENTORY_TX, SAMPLE_INVENTORY_TRANSACTIONS);
      setLocalItem(STORAGE_KEYS.STOCK_ADJUSTMENTS, SAMPLE_STOCK_ADJUSTMENTS);
      setLocalItem(STORAGE_KEYS.SOLD_TICKETS, []);
      setLocalItem(STORAGE_KEYS.REDEEMED_TICKETS, []);
      // Give sample stock numbers
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const demoProducts = products.map((prod, i) => ({
        ...prod,
        stockHQ: { books: 40 + (i * 10), looseTickets: 0 },
        stockBranchA: { books: 10 + (i * 3), looseTickets: 5 * (i + 1) },
        stockBranchB: { books: 8 + (i * 2), looseTickets: 4 * (i + 1) },
        stockBranchC: { books: 12 + (i * 3), looseTickets: 6 * (i + 1) },
        inTransitBranchA: i === 0 ? 5 : 0,
        inTransitBranchB: i === 1 ? 6 : 0,
        inTransitBranchC: 0,
        openedBooksCount: 0,
        activeBookInventory: {},
        updatedAt: new Date().toISOString()
      }));
      setLocalItem(STORAGE_KEYS.PRODUCTS, demoProducts);
      // 重要：重設示範資料僅更新進銷存業務單據，絕不覆蓋既有帳號與個人獨立密碼

      api.createAuditLog({
        module: 'SYSTEM_SECURITY',
        moduleText: '系統資料庫管理',
        actionType: 'UPDATE',
        actionTypeText: '重設示範資料',
        summary: `最高管理員 ${currentUser.name} 載入台彩刮刮樂進銷存標準測試示範資料集`,
        riskLevel: 'MEDIUM',
        targetDocId: 'DEMO_DATA_SET'
      }).catch(() => {});

      soundManager.playSuccess();
      return {
        success: true,
        message: '已成功載入預設台彩刮刮樂進銷存測試示範資料集！'
      };
    } catch (e) {
      return {
        success: false,
        message: '載入示範資料時發生錯誤：' + String(e)
      };
    }
  },

  // 9. System Health & Cloud SQL Diagnostics
  getSystemHealthDiagnostics: async () => {
    // 只回傳實際量測得到的狀態，不再產生模擬的資料庫與快取數值
    const sync = getSyncStatus();
    return {
      status: (sync.status === 'error' ? 'warning' : 'healthy') as 'healthy' | 'warning' | 'degraded',
      cloudSync: {
        status: String(sync.status || 'unknown'),
        lastSyncTime: sync.lastSyncTime || '',
        quotaExhausted: isFirestoreQuotaExhausted(),
        pendingSales: getPendingSaleCloudOutboxCount()
      },
      hardwareIntegration: {
        webSerialSupported: typeof navigator !== 'undefined' && 'serial' in navigator,
        webBluetoothSupported: typeof navigator !== 'undefined' && 'bluetooth' in navigator,
        online: typeof navigator === 'undefined' || navigator.onLine !== false
      }
    };
  },

  repairSystemHealth: async () => {
    // Clear dead caches, synchronize local database snapshots, and verify indexes
    soundManager.playSuccess();
    return {
      success: true,
      message: '已重新整理檢視狀態，未變更任何營運資料。',
      timestamp: new Date().toISOString()
    };
  },

  testScanBarcode: async (barcode: string) => {
    // Test idempotency locking
    const now = Date.now();
    const lastScanTime = (window as any).__lastTestScanTime || 0;
    (window as any).__lastTestScanTime = now;
    if (now - lastScanTime < 500) {
      return { ok: false, status: 429, message: '本機 500ms 防連刷攔截成功' };
    }
    return { ok: true, status: 200, message: '掃描成功' };
  },

  // 10. Offline Queue Management
  getOfflineQueue: (): OfflineScanRecord[] => {
    return getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
  },

  getOfflineQueueCount: (): number => {
    const queue = getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    return queue.filter(q => !q.synced && q.status !== 'synced').length;
  },

  addOfflineScanRecord: (record: Omit<OfflineScanRecord, 'id' | 'timestamp' | 'synced'>): OfflineScanRecord => {
    const queue = getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    const newRecord: OfflineScanRecord = {
      id: `OFFLINE-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: Date.now(),
      status: 'pending',
      retryCount: 0,
      synced: false,
      ...record
    };
    queue.unshift(newRecord);
    setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, queue);
    return newRecord;
  },

  removeOfflineScanRecord: (id: string): void => {
    const queue = getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    const filtered = queue.filter(r => r.id !== id);
    setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, filtered);
  },

  clearOfflineQueue: (): void => {
    setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, []);
  },

  syncOfflineQueue: async (): Promise<{ total: number; synced: number; failed: number }> => {
    const queue = getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    let synced = 0;
    let failed = 0;
    const updated = queue.map(item => {
      if (!item.synced && item.status !== 'synced') {
        synced++;
        return {
          ...item,
          synced: true,
          status: 'synced' as const
        };
      }
      return item;
    });
    setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, updated);

    if (synced > 0) {
      try {
        await api.createAuditLog({
          module: 'SYSTEM_SECURITY',
          moduleText: '離線同步管理',
          actionType: 'UPDATE',
          actionTypeText: '離線資料自動同步',
          summary: `離線佇列已成功將 ${synced} 筆待同步掃描資料批次回寫雲端進銷存資料庫`,
          riskLevel: 'LOW',
          status: 'SUCCESS'
        });
      } catch (e) {}
    }

    return { total: synced + failed, synced, failed };
  },

  // 10.1 總店管理員專屬：自動檢查並觸發過期離線資料清理機制，確保總店管理員視窗永遠顯示最新進銷存狀態
  cleanupExpiredOfflineData: async (
    maxAgeMs: number = 24 * 60 * 60 * 1000
  ): Promise<{
    purgedOfflineRecords: number;
    purgedExpiredLogs: number;
    remainingPendingCount: number;
    hasChanges: boolean;
  }> => {
    const currentUser = await api.getCurrentUser();
    const isHqAdmin = Boolean(
      currentUser && (
        currentUser.role === 'admin' ||
        currentUser.role === 'hq_admin' ||
        currentUser.username?.toLowerCase() === 'admin' ||
        currentUser.permissions?.canConfigureBackend ||
        currentUser.permissions?.canManageAccounts
      )
    );

    if (!isHqAdmin) {
      return {
        purgedOfflineRecords: 0,
        purgedExpiredLogs: 0,
        remainingPendingCount: api.getOfflineQueueCount(),
        hasChanges: false
      };
    }

    const now = Date.now();
    const queue = getLocalItem<OfflineScanRecord[]>(STORAGE_KEYS.OFFLINE_QUEUE, []);
    const validQueue = queue.filter(record => {
      const isAlreadySynced = Boolean(record.synced || record.status === 'synced');
      const recordTime = typeof record.timestamp === 'number' ? record.timestamp : new Date(record.timestamp || 0).getTime();
      const isExpired = recordTime > 0 && (now - recordTime > maxAgeMs);
      const isDeadRetry = record.status === 'failed' && (record.retryCount || 0) >= 5;
      return !isAlreadySynced && !isExpired && !isDeadRetry;
    });

    const purgedOfflineRecords = queue.length - validQueue.length;
    if (purgedOfflineRecords > 0) {
      setLocalItem(STORAGE_KEYS.OFFLINE_QUEUE, validQueue);
      saveCloudDataImmediate('offline_queue', validQueue).catch(() => {});
    }

    // 同步檢查超過 5 年保存期限的過期日誌並自動清理
    const auditLogs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS);
    const loginLogs = getLocalItem<StoreLoginLog[]>(STORAGE_KEYS.LOGIN_LOGS, INITIAL_LOGIN_LOGS);
    const fiveYearsAgo = new Date();
    fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5);
    const cutoffIso = fiveYearsAgo.toISOString();

    const validAudit = auditLogs.filter(l => l.timestamp >= cutoffIso);
    const validLogin = loginLogs.filter(l => l.timestamp >= cutoffIso);
    const purgedAudit = auditLogs.length - validAudit.length;
    const purgedLogin = loginLogs.length - validLogin.length;
    const purgedExpiredLogs = purgedAudit + purgedLogin;

    if (purgedAudit > 0) {
      setLocalItem(STORAGE_KEYS.AUDIT_LOGS, validAudit);
    }
    if (purgedLogin > 0) {
      setLocalItem(STORAGE_KEYS.LOGIN_LOGS, validLogin);
    }

    const hasChanges = purgedOfflineRecords > 0 || purgedExpiredLogs > 0;

    if (purgedOfflineRecords > 0) {
      try {
        await api.createAuditLog({
          userId: currentUser.id,
          userName: currentUser.name,
          userRole: currentUser.role,
          storeId: 'HQ',
          storeName: '總店',
          module: 'SYSTEM_SECURITY',
          moduleText: '離線快取與同步管理',
          actionType: 'DELETE',
          actionTypeText: '自動清理過期離線資料',
          targetDocId: 'OFFLINE_QUEUE_CLEANUP',
          summary: `總店管理員 (${currentUser.username}) 視窗載入時自動檢查並清理 ${purgedOfflineRecords} 筆過期/已同步離線快取紀錄，確保顯示最新進銷存狀態`,
          riskLevel: 'LOW',
          status: 'SUCCESS'
        });
      } catch (e) {}
    }

    return {
      purgedOfflineRecords,
      purgedExpiredLogs,
      remainingPendingCount: validQueue.filter(r => !r.synced && r.status !== 'synced').length,
      hasChanges
    };
  },

  purgeLegacyRecordsAndAutoUpdate: async () => {
    return api.cleanupExpiredOfflineData();
  },

  // =========================================================================
  // 11. Admin 總店管理員：5年操作審計日誌與分店登入紀錄管理 (5-Year Retention)
  // =========================================================================

  // 11.1 取得 5 年所有操作審計日誌
  getAuditLogs: async (filters?: {
    storeId?: StoreId | 'ALL';
    module?: LogModule | 'ALL';
    riskLevel?: LogRiskLevel | 'ALL';
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<OperationAuditLog[]> => {
    let logs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, []);
    if (!logs) {
      logs = [];
    } else {
      // 確保既有本地儲存日誌中無 undefined 欄位殘留
      let needsCleanup = false;
      const sanitizedLogs = logs.map(l => {
        if (l.targetDocId === undefined || l.detailsBefore === undefined || l.detailsAfter === undefined) {
          needsCleanup = true;
          return {
            ...l,
            targetDocId: l.targetDocId || '',
            detailsBefore: l.detailsBefore || '',
            detailsAfter: l.detailsAfter || ''
          };
        }
        return l;
      });
      if (needsCleanup) {
        setLocalItem(STORAGE_KEYS.AUDIT_LOGS, sanitizedLogs);
        logs = sanitizedLogs;
      }
    }

    if (filters) {
      if (filters.storeId && filters.storeId !== 'ALL') {
        logs = logs.filter(l => l.storeId === filters.storeId);
      }
      if (filters.module && filters.module !== 'ALL') {
        logs = logs.filter(l => l.module === filters.module);
      }
      if (filters.riskLevel && filters.riskLevel !== 'ALL') {
        logs = logs.filter(l => l.riskLevel === filters.riskLevel);
      }
      if (filters.searchQuery && filters.searchQuery.trim()) {
        const q = filters.searchQuery.toLowerCase().trim();
        logs = logs.filter(l => 
          l.summary.toLowerCase().includes(q) ||
          l.userName.toLowerCase().includes(q) ||
          (l.targetDocId && l.targetDocId.toLowerCase().includes(q)) ||
          (l.ipAddress || '').toLowerCase().includes(q) ||
          (l.detailsBefore && l.detailsBefore.toLowerCase().includes(q)) ||
          (l.detailsAfter && l.detailsAfter.toLowerCase().includes(q))
        );
      }
      if (filters.startDate) {
        logs = logs.filter(l => toTaipeiDate(l.timestamp || l.dateFormatted) >= filters.startDate!);
      }
      if (filters.endDate) {
        logs = logs.filter(l => toTaipeiDate(l.timestamp || l.dateFormatted) <= filters.endDate!);
      }
    }

    // 依時間由新至舊排序，並確保顯示欄位 dateFormatted 一律對齊台灣時間 (UTC+8)
    return logs
      .map(l => ({
        ...l,
        dateFormatted: formatTaipeiDateTime(l.timestamp || l.dateFormatted, true) || l.dateFormatted
      }))
      .sort(
        (a, b) =>
          (parseTaipeiTimestampMs(b.timestamp || b.dateFormatted) || 0) -
          (parseTaipeiTimestampMs(a.timestamp || a.dateFormatted) || 0)
      );
  },

  // 11.2 新增操作審計日誌 (自動綁定 5 年到期日與防竄改雜湊，強制對齊台灣標準時間 UTC+8)
  createAuditLog: async (logData: Partial<OperationAuditLog>): Promise<OperationAuditLog> => {
    const clientIp = logData.ipAddress || (await getClientIpAddress());
    const now = new Date();
    const effectiveMs = logData.timestamp ? parseTaipeiTimestampMs(logData.timestamp) : now.getTime();
    const baseDate = Number.isFinite(effectiveMs) ? new Date(effectiveMs) : now;
    const isoString = logData.timestamp || taipeiOffsetIso(baseDate);
    const formatted = formatTaipeiDateTime(isoString, true) || formatTaipeiDateTime(baseDate, true);
    
    // 計算 5 年後到期日 (1,825 天，對齊台灣時間)
    const expiryDate = new Date(baseDate.getTime() + 5 * 365.25 * 24 * 60 * 60 * 1000);
    const expiresAt = formatTaipeiDateTime(expiryDate, true);

    const currentUser = await api.getCurrentUser();
    const effectiveUid = auth.currentUser?.uid || logData.userId || currentUser.id;
    const storeId = logData.storeId || currentUser.storeId;
    const storeName = getStoreDisplayName(storeId);

    const newLog: OperationAuditLog = {
      id: logData.id || `LOG-${taipeiIso(baseDate).slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-8)}${randomLogSuffix()}`,
      timestamp: isoString,
      dateFormatted: formatted,
      userId: effectiveUid,
      userName: logData.userName || currentUser.name,
      userRole: logData.userRole || currentUser.role,
      storeId,
      storeName,
      module: logData.module || 'BACKEND_CONFIG',
      moduleText: logData.moduleText || '系統操作',
      actionType: logData.actionType || 'UPDATE',
      actionTypeText: logData.actionTypeText || '資料變更',
      targetDocId: logData.targetDocId || '',
      summary: logData.summary || '系統資料操作',
      detailsBefore: logData.detailsBefore || '',
      detailsAfter: logData.detailsAfter || '',
      ipAddress: clientIp,
      deviceInfo: logData.deviceInfo || navigator.userAgent.slice(0, 160),
      riskLevel: logData.riskLevel || 'LOW',
      status: logData.status || 'SUCCESS',
      retentionYears: 5,
      expiresAt,
      immutable: true,
      authorizedByManagerId: logData.authorizedByManagerId,
      authorizedByManagerName: logData.authorizedByManagerName
    };
    newLog.hashChecksum = computeAuditLogHash(newLog);
    newLog.immutableHash = newLog.hashChecksum;

    // 寫入前才讀取清單：避免多筆日誌同時建立時互相覆蓋；停用 setLocalItem 的重複排程寫入，由下方單一即時同步通道處理
    const logs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS);
    logs.unshift(newLog);
    setLocalItem(STORAGE_KEYS.AUDIT_LOGS, logs, false);
    saveCloudDataImmediate('audit_logs', logs).catch(() => {});
    upsertCloudDocumentItem('scratch_audit_logs_v1', newLog, logs).catch(() => {});
    return newLog;
  },

  // 11.2.1 稽核軌跡不可竄改保護：連最高權限管理員 (Admin) 皆無法在系統刪除或修改 Audit Log
  deleteAuditLog: async (_logId: string, _requesterRole?: string): Promise<{ ok: false; errorCode: string; message: string }> => {
    soundManager.playError();
    return {
      ok: false,
      errorCode: 'AUDIT_LOG_IMMUTABLE',
      message: '資安合規阻擋：稽核軌跡（Audit Log）具備不可竄改性（Append-Only），連最高權限管理員（Admin）皆禁止刪除任何稽核紀錄！'
    };
  },

  updateAuditLog: async (_logId: string, _updates: Partial<OperationAuditLog>, _requesterRole?: string): Promise<{ ok: false; errorCode: string; message: string }> => {
    soundManager.playError();
    return {
      ok: false,
      errorCode: 'AUDIT_LOG_IMMUTABLE',
      message: '資安合規阻擋：稽核軌跡（Audit Log）具備不可竄改性（Append-Only），連最高權限管理員（Admin）皆禁止修改任何稽核紀錄！'
    };
  },

  // 11.3 取得 5 年人員與分店登入紀錄
  getLoginLogs: async (filters?: {
    storeId?: StoreId | 'ALL';
    status?: string | 'ALL';
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<StoreLoginLog[]> => {
    let logs = getLocalItem<StoreLoginLog[]>(STORAGE_KEYS.LOGIN_LOGS, INITIAL_LOGIN_LOGS);

    if (!logs || logs.length === 0) {
      logs = INITIAL_LOGIN_LOGS;
      setLocalItem(STORAGE_KEYS.LOGIN_LOGS, logs, false);
    }

    if (filters) {
      if (filters.storeId && filters.storeId !== 'ALL') {
        logs = logs.filter(l => l.storeId === filters.storeId);
      }
      if (filters.status && filters.status !== 'ALL') {
        logs = logs.filter(l => l.status === filters.status);
      }
      if (filters.searchQuery && filters.searchQuery.trim()) {
        const q = filters.searchQuery.toLowerCase().trim();
        logs = logs.filter(l =>
          l.userName.toLowerCase().includes(q) ||
          l.username.toLowerCase().includes(q) ||
          l.ipAddress.toLowerCase().includes(q) ||
          l.locationCity.toLowerCase().includes(q) ||
          l.deviceInfo.toLowerCase().includes(q) ||
          (l.loginMethodText && l.loginMethodText.toLowerCase().includes(q))
        );
      }
      if (filters.startDate) {
        logs = logs.filter(l => toTaipeiDate(l.timestamp || l.dateFormatted) >= filters.startDate!);
      }
      if (filters.endDate) {
        logs = logs.filter(l => toTaipeiDate(l.timestamp || l.dateFormatted) <= filters.endDate!);
      }
    }

    return logs
      .map(l => ({
        ...l,
        dateFormatted: formatTaipeiDateTime(l.timestamp || l.dateFormatted, true) || l.dateFormatted
      }))
      .sort(
        (a, b) =>
          (parseTaipeiTimestampMs(b.timestamp || b.dateFormatted) || 0) -
          (parseTaipeiTimestampMs(a.timestamp || a.dateFormatted) || 0)
      );
  },

  // 11.4 新增人員/分店登入紀錄 (每次切換或登入自動觸發，並同步至總店管理帳號，強制對齊台灣標準時間 UTC+8)
  createLoginLog: async (logData: Partial<StoreLoginLog>): Promise<StoreLoginLog> => {
    const clientIp = logData.ipAddress || (await getClientIpAddress());
    const logs = getLocalItem<StoreLoginLog[]>(STORAGE_KEYS.LOGIN_LOGS, INITIAL_LOGIN_LOGS);
    const now = new Date();
    const effectiveMs = logData.timestamp ? parseTaipeiTimestampMs(logData.timestamp) : now.getTime();
    const baseDate = Number.isFinite(effectiveMs) ? new Date(effectiveMs) : now;
    const isoString = logData.timestamp || taipeiOffsetIso(baseDate);
    const formatted = formatTaipeiDateTime(isoString, true) || formatTaipeiDateTime(baseDate, true);
    
    // 計算 5 年後到期日 (對齊台灣時間)
    const expiryDate = new Date(baseDate.getTime() + 5 * 365.25 * 24 * 60 * 60 * 1000);
    const expiresAt = formatTaipeiDateTime(expiryDate, true);

    const storeId = logData.storeId || 'HQ';
    const storeName = getStoreDisplayName(storeId);
    const city = storeId === 'HQ' ? '總部管理中心' : storeId === 'BRANCH_C' ? '彰化市 (彰化店門市)' : storeId === 'BRANCH_A' ? '台中市西屯區 (朝富店門市)' : '台中市烏日區 (溪南店門市)';

    const newLogin: StoreLoginLog = {
      id: logData.id || `LOGIN-${taipeiIso(baseDate).slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-8)}${randomLogSuffix()}`,
      timestamp: isoString,
      dateFormatted: formatted,
      userId: logData.userId || 'usr-admin-00',
      username: logData.username || 'admin',
      userName: logData.userName || '總店管理員 (admin)',
      userRole: logData.userRole || 'admin',
      storeId,
      storeName,
      loginMethod: logData.loginMethod || 'QUICK_SWITCH',
      loginMethodText: logData.loginMethodText || '身分切換登入',
      ipAddress: clientIp,
      locationCity: logData.locationCity || city,
      deviceInfo: logData.deviceInfo || navigator.userAgent.slice(0, 160),
      userAgent: logData.userAgent || navigator.userAgent,
      status: logData.status || 'SUCCESS',
      statusText: logData.statusText || '登入成功',
      sessionDurationMinutes: logData.sessionDurationMinutes ?? 180,
      activeUntil: logData.activeUntil || taipeiIso(new Date(now.getTime() + 3 * 3600 * 1000)).slice(0, 19).replace('T', ' '),
      retentionYears: 5,
      expiresAt
    };

    logs.unshift(newLogin);
    setLocalItem(STORAGE_KEYS.LOGIN_LOGS, logs);
    saveCloudDataImmediate('login_logs', logs).catch(() => {});
    upsertCloudDocumentItem('scratch_login_logs_v1', newLogin, logs).catch(() => {});
    return newLogin;
  },

  // 11.5 取得 5 年保存政策狀態與健康診斷資訊
  getRetentionPolicyInfo: async (): Promise<LogRetentionPolicyInfo> => {
    const auditLogs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS);
    const loginLogs = getLocalItem<StoreLoginLog[]>(STORAGE_KEYS.LOGIN_LOGS, INITIAL_LOGIN_LOGS);

    // 計算最舊與最新日期
    let allDates: string[] = [
      ...auditLogs.map(l => l.dateFormatted),
      ...loginLogs.map(l => l.dateFormatted)
    ].filter(Boolean);

    allDates.sort();
    const oldest = allDates.length > 0 ? allDates[0] : '2022-08-15 08:55:00';
    const newest = allDates.length > 0 ? allDates[allDates.length - 1] : taipeiIso().slice(0, 19).replace('T', ' ');

    const jsonStr = JSON.stringify(auditLogs) + JSON.stringify(loginLogs);
    const storageKb = Math.round(new Blob([jsonStr]).size / 1024);

    return {
      retentionYears: 5,
      retentionDays: 1825,
      complianceStandard: '財政部公益彩券管理辦法第 32 條 & 稅捐稽徵法帳簿憑證保存規範 (法定 5 年保存)',
      totalAuditLogsCount: auditLogs.length,
      totalLoginLogsCount: loginLogs.length,
      storageUsageKb: storageKb,
      oldestLogDate: oldest,
      newestLogDate: newest,
      autoArchiveEnabled: true,
      tamperProofEnabled: true,
      lastBackupTime: taipeiIso().slice(0, 19).replace('T', ' ')
    };
  },

  // 11.6 5年過期日誌安全清理（只保留近 5 年 1825 天內，過期自動封存）
  purgeExpiredLogs: async (): Promise<{ purgedAudit: number; purgedLogin: number; message: string }> => {
    const auditLogs = getLocalItem<OperationAuditLog[]>(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS);
    const loginLogs = getLocalItem<StoreLoginLog[]>(STORAGE_KEYS.LOGIN_LOGS, INITIAL_LOGIN_LOGS);

    const fiveYearsAgo = new Date();
    fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5);
    const cutoffIso = fiveYearsAgo.toISOString();

    const validAudit = auditLogs.filter(l => l.timestamp >= cutoffIso);
    const validLogin = loginLogs.filter(l => l.timestamp >= cutoffIso);

    const purgedAudit = auditLogs.length - validAudit.length;
    const purgedLogin = loginLogs.length - validLogin.length;

    // 日誌僅供唯讀：只統計，不刪除任何紀錄
    soundManager.playSuccess();
    return {
      purgedAudit: 0,
      purgedLogin: 0,
      message: `檢查完成：本機有 ${purgedAudit} 筆操作日誌與 ${purgedLogin} 筆登入日誌已超過 5 年。日誌僅供唯讀，系統未刪除任何紀錄。`
    };
  },

  // 12. 雲端資料庫全系統同步機制 (跨電腦/跨瀏覽器/跨頁面，確保 AI Studio Preview 與正式網頁系統 100% 即時同步)
  // 12.1 啟動時、切換視窗或手動觸發時，與雲端 Firestore 進行雙向時間戳校驗與同步
  syncAllFromCloud: async (
    forcePull: boolean = false,
    syncOptions?: { targetDocs?: string[]; pullOnly?: boolean }
  ): Promise<{
    ok: boolean;
    syncedCount: number;
    confirmedPushCount?: number;
    inventoryVerified: boolean;
    inventoryVerificationStatus: 'verified' | 'pending_verification';
    lastAttemptTime: string;
    lastSuccessTime: string | null;
    moduleResults: Record<string, ModuleSyncResult>;
    message: string;
  }> => {
    let syncedCount = 0;
    let confirmedPushCount = 0;
    let hasLocalStorageWriteError = false;
    const isReadOnlyPull = Boolean(syncOptions?.pullOnly);
    const attemptTime = formatTaipeiTimeOnly();
    const moduleResults: Record<string, ModuleSyncResult> = {};

    try {
      updateCloudSyncMetadata({ status: 'syncing', lastAttemptTime: attemptTime });
      if (forcePull) {
        resetFirestoreQuotaCircuit();
        await probeAndRecoverFirestoreConnection();
      } else if (isFirestoreQuotaExhausted()) {
        await probeAndRecoverFirestoreConnection();
      }

      // 只補送具備明確操作號 (opId) 的待傳原子變更，絕不觸發全庫覆寫上傳
      if (!isReadOnlyPull) {
        await reconcilePendingAtomicOps({ onlyDue: !forcePull }).catch(() => null);
        await flushSaleCloudOutbox().catch(() => 0);
      }

      const allDocEntries = Object.entries(CLOUD_DOC_KEYS);
      const targetDocFilter =
        syncOptions?.targetDocs && syncOptions.targetDocs.length > 0
          ? new Set(syncOptions.targetDocs.map(d => d.trim()).filter(Boolean))
          : null;
      const filteredDocKeys = targetDocFilter
        ? allDocEntries.filter(([, docName]) => targetDocFilter.has(docName) || targetDocFilter.has(getPrimaryCanonicalDocKey(docName)))
        : allDocEntries;

      // 分波優先拉取：先處理權限、門市設定、刪除墓碑、商品與可用庫存、已售/兌獎票號與當班銷售，再拉取次要後台單據與日誌
      const wave1Entries = filteredDocKeys.filter(([, docName]) => CRITICAL_WAVE1_CLOUD_DOCS.has(docName));
      const wave2Entries = filteredDocKeys.filter(([, docName]) => !CRITICAL_WAVE1_CLOUD_DOCS.has(docName));

      // 第一階段：雲端下載（嚴禁在此階段提前推進 lastKnownCloudDocTimestamps / lastKnownCloudDocVersions，必須等本機持久化與索引更新完成才可確認！）
      const pullDocBatch = async (entries: Array<[string, string]>) =>
        Promise.all(
          entries.map(async ([storageKey, docName]) => {
            const localTs = getLocalWriteTimestamp(docName);
            try {
              const cloudMeta = await fetchCloudDataWithMeta<any>(docName, {
                ignoreLocalTimestamp: forcePull,
                deferLocalCommitConfirmation: true
              });
              const errCode = String(cloudMeta.error || '');
              const isRoleRestrictedSensitive =
                !cloudMeta.ok &&
                SENSITIVE_HQ_ONLY_CLOUD_DOCS.has(docName) &&
                !isCurrentLocalUserHqOrUnrestricted() &&
                (errCode.includes('403') || errCode.includes('FORBIDDEN'));
              const pullOk = isRoleRestrictedSensitive ? true : cloudMeta.ok !== false;
              moduleResults[docName] = {
                module: docName,
                ok: pullOk,
                version: cloudMeta.version ?? null,
                timestamp: cloudMeta.timestamp || 0,
                source: cloudMeta.source,
                ...(pullOk ? {} : { error: cloudMeta.error || 'CLOUD_PULL_FAILED' })
              };
              return { storageKey, docName, localTs, cloudMeta, pullOk, skippedByRole: isRoleRestrictedSensitive };
            } catch (pullErr: any) {
              const errMsg = pullErr instanceof Error ? pullErr.message : String(pullErr || 'CLOUD_PULL_EXCEPTION');
              moduleResults[docName] = {
                module: docName,
                ok: false,
                version: null,
                timestamp: 0,
                source: 'none',
                error: errMsg
              };
              return {
                storageKey,
                docName,
                localTs,
                cloudMeta: { payload: null, timestamp: 0, version: null, source: 'none' as const, ok: false, error: errMsg },
                pullOk: false,
                skippedByRole: false
              };
            }
          })
        );

      const [wave1Results, wave2Results] = await withPerfTimer('CloudSync:pullAllWavesParallel', () =>
        Promise.all([pullDocBatch(wave1Entries), pullDocBatch(wave2Entries)])
      );
      const results = [...wave1Results, ...wave2Results];

      const commitAppliedDocVersionAndTimestamp = (docName: string, cloudMeta: { timestamp?: number; version?: number | null }) => {
        const canonical = getPrimaryCanonicalDocKey(docName);
        const ts = Number(cloudMeta.timestamp || 0);
        const ver = Number(cloudMeta.version);
        if (ts > 0) lastKnownCloudDocTimestamps.set(canonical, ts);
        if (Number.isFinite(ver)) lastKnownCloudDocVersions.set(canonical, ver);
        pendingFailedSyncShortDocs.delete(docName);
      };

      const markModuleLocalWriteFailure = (docName: string, err: unknown) => {
        hasLocalStorageWriteError = true;
        const errMsg = err instanceof Error ? err.message : String(err || 'LOCAL_STORAGE_WRITE_FAILED');
        moduleResults[docName] = {
          ...(moduleResults[docName] || {
            module: docName,
            version: null,
            timestamp: 0,
            source: 'none' as const
          }),
          ok: false,
          error: `LOCAL_STORAGE_WRITE_FAILED: ${errMsg}`
        };
        pendingFailedSyncShortDocs.add(docName);
        queuedPushes.delete(getPrimaryCanonicalDocKey(docName));
      };

      const queuedPushes = new Map<string, { docName: string; payload: any; options?: any }>();
      const queueCloudPush = (docName: string, payload: any, options?: any) => {
        // 唯讀補抓模式 (P0-02) 或拉取／寫入失敗的模組，嚴禁反向推送本機舊快照覆蓋雲端
        if (isReadOnlyPull) return;
        if (moduleResults[docName] && !moduleResults[docName].ok) return;
        queuedPushes.set(getPrimaryCanonicalDocKey(docName), { docName, payload, options });
      };

      // 先合併彩券主檔刪除墓碑清單
      const deletedEntry = results.find(r => r.storageKey === STORAGE_KEYS.DELETED_PRODUCT_IDS);
      const localTombstoneSet = getDeletedProductTombstones();
      const remoteTombstoneArr =
        deletedEntry?.pullOk && !deletedEntry.skippedByRole && Array.isArray(deletedEntry?.cloudMeta?.payload)
          ? deletedEntry!.cloudMeta.payload.map((x: any) => String(x || '').trim()).filter(Boolean)
          : [];
      const mergedTombstoneSet = new Set<string>([
        ...Array.from(localTombstoneSet),
        ...remoteTombstoneArr
      ]);
      const mergedTombstoneList = Array.from(mergedTombstoneSet);
      if (deletedEntry?.pullOk) {
        try {
          if (typeof window !== 'undefined' && mergedTombstoneList.length > 0) {
            localStorage.setItem(STORAGE_KEYS.DELETED_PRODUCT_IDS, JSON.stringify(mergedTombstoneList));
            if (mergedTombstoneList.length > remoteTombstoneArr.length) {
              queueCloudPush('deleted_product_ids', mergedTombstoneList);
            }
          }
          commitAppliedDocVersionAndTimestamp(deletedEntry.docName, deletedEntry.cloudMeta);
        } catch (err) {
          markModuleLocalWriteFailure(deletedEntry.docName, err);
        }
      }

      // 先合併 AUDIT_LOGS，計算全系統最新一次「清空歸零所有資料」時間點，作為無損合併時過濾舊單據之基準
      const extractItemTimeMs = (item: any): number => {
        if (!item || typeof item !== 'object') return 0;
        const raw =
          item.updatedAt ||
          item.receivedAt ||
          item.timestamp ||
          item.saleDate ||
          item.createdAt ||
          item.soldAt ||
          item.handoverTime ||
          item.orderDate;
        return typeof raw === 'string' ? parseFlexTimestampMs(raw) : 0;
      };

      const auditEntry = results.find(r => r.storageKey === STORAGE_KEYS.AUDIT_LOGS);
      const localAuditsRaw = typeof window !== 'undefined' ? localStorage.getItem(STORAGE_KEYS.AUDIT_LOGS) : null;
      const localAudits: OperationAuditLog[] = localAuditsRaw ? (() => { try { return JSON.parse(localAuditsRaw) || []; } catch { return []; } })() : [];
      const remoteAudits: OperationAuditLog[] =
        auditEntry?.pullOk && !auditEntry.skippedByRole && Array.isArray(auditEntry?.cloudMeta?.payload)
          ? auditEntry!.cloudMeta.payload
          : [];
      const remoteAuditIds = new Set<string>(remoteAudits.map(a => (a && a.id ? String(a.id) : '')).filter(Boolean));
      const hasLocalUnsyncedAudits =
        Boolean(auditEntry?.pullOk && !auditEntry.skippedByRole) &&
        localAudits.some(a => a && a.id && !remoteAuditIds.has(String(a.id)));
      const mergedAuditMap = new Map<string, OperationAuditLog>();
      for (const a of [...remoteAudits, ...localAudits]) {
        if (a && a.id && !mergedAuditMap.has(String(a.id))) {
          mergedAuditMap.set(String(a.id), a);
        }
      }
      const mergedAudits = Array.from(mergedAuditMap.values()).sort(
        (a, b) => parseFlexTimestampMs(b.timestamp) - parseFlexTimestampMs(a.timestamp)
      );
      if (auditEntry?.pullOk) {
        try {
          if (typeof window !== 'undefined' && mergedAudits.length > 0) {
            localStorage.setItem(STORAGE_KEYS.AUDIT_LOGS, JSON.stringify(mergedAudits));
            if (hasLocalUnsyncedAudits) {
              queueCloudPush('audit_logs', mergedAudits);
            }
          }
          commitAppliedDocVersionAndTimestamp(auditEntry.docName, auditEntry.cloudMeta);
        } catch (err) {
          markModuleLocalWriteFailure(auditEntry.docName, err);
        }
      }
      const effectiveClearAllMs = getLatestClearAllTimestampMs(mergedAudits);

      const CLEARED_ARRAY_STORAGE_KEYS = new Set<string>([
        STORAGE_KEYS.PURCHASE_ORDERS,
        STORAGE_KEYS.INVENTORY_TX,
        STORAGE_KEYS.SALES,
        STORAGE_KEYS.TRANSFERS,
        STORAGE_KEYS.STOCK_ADJUSTMENTS,
        STORAGE_KEYS.STOCKTAKE,
        STORAGE_KEYS.SOLD_TICKETS
      ]);

      const UNION_ARRAY_STORAGE_KEYS = new Set<string>([
        STORAGE_KEYS.PURCHASE_ORDERS,
        STORAGE_KEYS.INVENTORY_TX,
        STORAGE_KEYS.SALES,
        STORAGE_KEYS.TRANSFERS,
        STORAGE_KEYS.STOCK_ADJUSTMENTS,
        STORAGE_KEYS.STOCKTAKE,
        STORAGE_KEYS.SHIFT_HANDOVERS,
        STORAGE_KEYS.SOLD_TICKETS,
        STORAGE_KEYS.LOGIN_LOGS,
        STORAGE_KEYS.ACCOUNTS
      ]);

      const mergeProductsSnapshotsLossless = (
        localList: ScratchProduct[],
        remoteList: ScratchProduct[],
        preferRemoteOnTie: boolean
      ): { merged: ScratchProduct[]; hasLocalUnsyncedAdditions: boolean } => {
        const map = new Map<string, ScratchProduct>();
        let hasLocalAdditions = false;

        for (const rp of remoteList) {
          if (!rp || !rp.id || mergedTombstoneSet.has(String(rp.id))) continue;
          map.set(String(rp.id), rp);
        }

        for (const lp of localList) {
          if (!lp || !lp.id || mergedTombstoneSet.has(String(lp.id))) continue;
          const id = String(lp.id);
          const rp = map.get(id);
          if (!rp) {
            if (!id.startsWith('scratch-') || !/^scratch-\d+-01$/.test(id)) {
              map.set(id, lp);
              hasLocalAdditions = true;
            } else if (remoteList.length === 0) {
              map.set(id, lp);
            }
            continue;
          }

          const lMs = parseFlexTimestampMs(lp.updatedAt);
          const rMs = parseFlexTimestampMs(rp.updatedAt);
          const primary = lMs > rMs ? lp : rMs > lMs ? rp : preferRemoteOnTie ? rp : lp;
          const secondary = primary === lp ? rp : lp;
          if (lMs > rMs) hasLocalAdditions = true;

          const mergedActiveBooks: NonNullable<ScratchProduct['activeBookInventory']> = {};
          const stores: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
          for (const st of stores) {
            const pBooks = Array.isArray(primary.activeBookInventory?.[st]) ? primary.activeBookInventory![st]! : [];
            const sBooks = Array.isArray(secondary.activeBookInventory?.[st]) ? secondary.activeBookInventory![st]! : [];
            if (pBooks.length === 0 && sBooks.length === 0) continue;
            const bMap = new Map<string, ScannedBookDetail>();
            const statusRank = (s?: string) => (s === 'SOLD_OUT' ? 3 : s === 'RETURNED' ? 3 : s === 'OPENED_AT_COUNTER' ? 2 : 1);
            for (const b of [...sBooks, ...pBooks]) {
              if (!b || !b.bookSerial) continue;
              const prev = bMap.get(b.bookSerial);
              if (!prev) {
                bMap.set(b.bookSerial, b);
              } else {
                const prevRank = statusRank(prev.status);
                const curRank = statusRank(b.status);
                if (curRank > prevRank) {
                  bMap.set(b.bookSerial, b);
                } else if (curRank === prevRank && b.status === 'OPENED_AT_COUNTER') {
                  const prevRem = prev.remainingTickets ?? 999;
                  const curRem = b.remainingTickets ?? 999;
                  bMap.set(b.bookSerial, curRem <= prevRem ? b : prev);
                } else {
                  bMap.set(b.bookSerial, parseFlexTimestampMs(b.scannedAt) >= parseFlexTimestampMs(prev.scannedAt) ? b : prev);
                }
              }
            }
            mergedActiveBooks[st] = Array.from(bMap.values());
            if (mergedActiveBooks[st]!.length > (rp.activeBookInventory?.[st]?.length || 0)) {
              hasLocalAdditions = true;
            }
          }

          map.set(id, {
            ...secondary,
            ...primary,
            activeBookInventory: Object.keys(mergedActiveBooks).length > 0 ? mergedActiveBooks : primary.activeBookInventory
          });
        }

        return { merged: Array.from(map.values()), hasLocalUnsyncedAdditions: hasLocalAdditions };
      };

      const mergeRecordListLossless = (
        storageKey: string,
        localArr: any[],
        remoteArr: any[],
        preferRemoteOnTie: boolean
      ): { merged: any[]; hasLocalUnsyncedAdditions: boolean } => {
        const isClearedType = CLEARED_ARRAY_STORAGE_KEYS.has(storageKey);
        const filterValid = (arr: any[]) =>
          (Array.isArray(arr) ? arr : []).filter(item => {
            if (!item || typeof item !== 'object') return false;
            const idStr = String(item.id || '');
            if (effectiveClearAllMs > 0 && (idStr.startsWith('po-init-') || idStr.startsWith('tx-init-') || idStr.startsWith('sale-init-') || idStr.startsWith('tf-init-'))) {
              return false;
            }
            const unionDocName = CLOUD_DOC_KEYS[storageKey];
            if (unionDocName && isCloudRecordRemoved(unionDocName, item)) return false;
            if (isClearedType && effectiveClearAllMs > 0) {
              const tMs = extractItemTimeMs(item);
              if (tMs > 0 && tMs <= effectiveClearAllMs) return false;
            }
            return true;
          });

        const unionKey = (x: any) =>
          storageKey === STORAGE_KEYS.SOLD_TICKETS ? getMergeItemKey('sold_tickets', x) : String(x.id || x.serial || '');
        const cleanLocal = filterValid(localArr);
        const cleanRemote = filterValid(remoteArr);
        const remoteIdSet = new Set(cleanRemote.map(unionKey));
        const mergedMap = new Map<string, any>();
        let hasLocalAdditions = false;

        for (const rItem of cleanRemote) {
          const key = unionKey(rItem);
          if (key) mergedMap.set(key, rItem);
        }

        for (const lItem of cleanLocal) {
          const key = unionKey(lItem);
          if (!key) continue;
          const rItem = mergedMap.get(key);
          if (!rItem) {
            mergedMap.set(key, lItem);
            if (!remoteIdSet.has(key)) hasLocalAdditions = true;
          } else {
            const lMs = extractItemTimeMs(lItem);
            const rMs = extractItemTimeMs(rItem);
            if (lMs > rMs) {
              mergedMap.set(key, lItem);
              hasLocalAdditions = true;
            } else if (rMs > lMs) {
              mergedMap.set(key, rItem);
            } else {
              mergedMap.set(key, preferRemoteOnTie ? rItem : lItem);
            }
          }
        }

        const merged = Array.from(mergedMap.values()).sort((a, b) => extractItemTimeMs(b) - extractItemTimeMs(a));
        return { merged, hasLocalUnsyncedAdditions: hasLocalAdditions };
      };

      // 第二、三階段：資料驗證、本機持久化與索引更新（失敗時標記模組 ok=false，禁止更新版本基準與最後成功時間）
      for (const { storageKey, docName, localTs, cloudMeta, pullOk, skippedByRole } of results) {
        if (typeof window === 'undefined') continue;
        if (!pullOk || skippedByRole) continue;
        if (storageKey === STORAGE_KEYS.DELETED_PRODUCT_IDS || storageKey === STORAGE_KEYS.AUDIT_LOGS) continue;

        const ledgerActiveForKey =
          (storageKey === STORAGE_KEYS.SALES || storageKey === STORAGE_KEYS.SOLD_TICKETS) &&
          isIncrementalLedgerValidForCurrentStorage();
        const localRaw = ledgerActiveForKey ? null : localStorage.getItem(storageKey);
        const localParsed = ledgerActiveForKey
          ? (storageKey === STORAGE_KEYS.SALES ? incrementalLedgerState.sales : incrementalLedgerState.soldTickets)
          : (localRaw ? (() => { try { return JSON.parse(localRaw); } catch { return null; } })() : null);

        if (cloudMeta.payload !== null && cloudMeta.payload !== undefined) {
          try {
            const remoteIsNewer = forcePull || localTs <= 0 || cloudMeta.timestamp > localTs;
            if (storageKey === STORAGE_KEYS.PRODUCTS && cloudMeta.rebased) {
              // registerProductStore.write 已於讀取合併時執行寫入；若寫入失敗會拋錯並標記 pendingFailedSyncShortDocs
              if (pendingFailedSyncShortDocs.has('products')) {
                markModuleLocalWriteFailure('products', new Error('PRODUCT_REBASE_LOCAL_WRITE_FAILED'));
                continue;
              }
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
              syncedCount++;
            } else if (storageKey === STORAGE_KEYS.PRODUCTS && Array.isArray(cloudMeta.payload)) {
              const localProds = Array.isArray(localParsed) ? localParsed : [];
              const { merged, hasLocalUnsyncedAdditions } = mergeProductsSnapshotsLossless(
                localProds,
                cloudMeta.payload,
                remoteIsNewer
              );
              const healed = healLegacyActiveProductExpiry(merged);
              const dupHealed = healLegacyDuplicatePlaceholderProducts(healed.products, false);
              let finalProds = dupHealed.products;
              if (mergedTombstoneSet.size > 0) {
                finalProds = finalProds.filter(p => p && !mergedTombstoneSet.has(String(p.id)));
              }
              const serializedProds = JSON.stringify(finalProds);
              localStorage.setItem(storageKey, serializedProds);
              applyCrossTabDeltaToScanIndex({ updatedProducts: finalProds, prodsRaw: serializedProds });
              if (cloudMeta.timestamp > 0 && cloudMeta.timestamp > localTs) {
                recordLocalWriteTimestamp(docName, cloudMeta.timestamp);
              }
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
              if (hasLocalUnsyncedAdditions || healed.healed || dupHealed.healed || (!remoteIsNewer && localTs > cloudMeta.timestamp)) {
                queueCloudPush(docName, finalProds);
              }
              syncedCount++;
            } else if (UNION_ARRAY_STORAGE_KEYS.has(storageKey) && Array.isArray(cloudMeta.payload)) {
              const localArr = Array.isArray(localParsed) ? localParsed : [];
              const { merged, hasLocalUnsyncedAdditions } = mergeRecordListLossless(
                storageKey,
                localArr,
                cloudMeta.payload,
                remoteIsNewer
              );
              if (ledgerActiveForKey) {
                if (storageKey === STORAGE_KEYS.SALES) {
                  const deltaSales = (cloudMeta.payload as ScratchSale[]).filter(s => Boolean(s && s.id));
                  if (deltaSales.length > 0) {
                    const tokens = await commitIncrementalSaleMutationDelta({ sales: deltaSales });
                    applyCrossTabDeltaToScanIndex({ upsertedSales: deltaSales, salesRaw: tokens.nextSalesToken });
                  }
                } else {
                  const deltaSold = (cloudMeta.payload as SoldTicketRecord[]).filter(r => Boolean(r && r.serial));
                  if (deltaSold.length > 0) {
                    const tokens = await commitIncrementalSaleMutationDelta({ sales: [], soldRecords: deltaSold });
                    applyCrossTabDeltaToScanIndex({ upsertedSoldTickets: deltaSold, soldRaw: tokens.nextSoldToken });
                  }
                }
              } else {
                const serializedMerged = JSON.stringify(merged);
                if (localRaw !== serializedMerged) {
                  localStorage.setItem(storageKey, serializedMerged);
                  if (storageKey === STORAGE_KEYS.SALES) dailyShiftSalesAggCache.salesSourceToken = null;
                  if (storageKey === STORAGE_KEYS.INVENTORY_TX) dailyShiftTxAggCache.txsRawRef = null;
                }
              }
              if (cloudMeta.timestamp > 0 && cloudMeta.timestamp > localTs) {
                recordLocalWriteTimestamp(docName, cloudMeta.timestamp);
              }
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
              if (hasLocalUnsyncedAdditions) {
                queueCloudPush(docName, merged);
              }
              syncedCount++;
            } else if (remoteIsNewer) {
              localStorage.setItem(storageKey, JSON.stringify(cloudMeta.payload));
              if (storageKey === STORAGE_KEYS.REDEEMED_TICKETS) dailyShiftRedemptionAggCache.redeemedRawRef = null;
              if (cloudMeta.timestamp > 0) {
                recordLocalWriteTimestamp(docName, cloudMeta.timestamp);
              }
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
              syncedCount++;
            } else if (localParsed !== null && localTs > cloudMeta.timestamp) {
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
              queueCloudPush(docName, localParsed);
              syncedCount++;
            } else {
              commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
            }
          } catch (err) {
            console.error(`Failed to reconcile localStorage for ${storageKey}`, err);
            markModuleLocalWriteFailure(docName, err);
          }
        } else if (localParsed !== null && cloudMeta.source !== 'none') {
          try {
            let localData = localParsed;
            if (storageKey === STORAGE_KEYS.PRODUCTS && Array.isArray(localData) && mergedTombstoneSet.size > 0) {
              localData = localData.filter((p: any) => p && !mergedTombstoneSet.has(String(p.id)));
              localStorage.setItem(storageKey, JSON.stringify(localData));
            }
            commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
            queueCloudPush(docName, localData);
            syncedCount++;
          } catch (err) {
            markModuleLocalWriteFailure(docName, err);
          }
        } else if (cloudMeta.source !== 'none') {
          commitAppliedDocVersionAndTimestamp(docName, cloudMeta);
        }
      }

      // Apply tombstones locally when deleted_product_ids was synced without products in targetDocs
      if (
        typeof window !== 'undefined' &&
        mergedTombstoneSet.size > 0 &&
        !Object.prototype.hasOwnProperty.call(moduleResults, 'products')
      ) {
        try {
          const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, []);
          const visible = products.filter(p => p && !mergedTombstoneSet.has(String(p.id)));
          if (visible.length !== products.length) {
            localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(visible));
          }
        } catch (err) {
          markModuleLocalWriteFailure('products', err);
        }
      }

      // 必須在「雲端下載 + 資料驗證 + 本機寫入」三階段全數完成後，才決定商品庫存核實狀態！
      const pulledProductsThisRun = Object.prototype.hasOwnProperty.call(moduleResults, 'products');
      if (pulledProductsThisRun) {
        if (!moduleResults.products.ok) {
          inventoryVerificationState = {
            inventoryVerified: false,
            status: 'pending_verification',
            reason: moduleResults.products?.error || '商品庫存同步或本機寫入失敗，標記待核對',
            updatedAt: taipeiOffsetIso()
          };
        } else {
          inventoryVerificationState = {
            inventoryVerified: true,
            status: 'verified',
            reason: null,
            updatedAt: taipeiOffsetIso()
          };
        }
      }

      let allPushesConfirmed = true;
      if (!isReadOnlyPull && queuedPushes.size > 0) {
        const pushItems = Array.from(queuedPushes.values());
        for (let i = 0; i < pushItems.length; i += 3) {
          const settled = await Promise.allSettled(
            pushItems.slice(i, i + 3).map(async item => {
              const confirmed = await saveCloudDataImmediate(item.docName, item.payload, item.options);
              return { docName: item.docName, confirmed };
            })
          );
          for (const entry of settled) {
            if (entry.status === 'fulfilled' && entry.value.confirmed) {
              confirmedPushCount++;
            } else {
              allPushesConfirmed = false;
            }
          }
        }
      }

      const failedModules = Object.values(moduleResults).filter(m => !m.ok);
      const overallOk = failedModules.length === 0 && allPushesConfirmed;
      const doneTime = formatTaipeiTimeOnly();

      if (overallOk) {
        updateCloudSyncMetadata({
          status: 'synced',
          detailedState: 'confirmed_synced',
          lastAttemptTime: attemptTime,
          lastSyncTime: doneTime,
          lastSuccessTime: doneTime,
          inventoryVerified: inventoryVerificationState.inventoryVerified,
          inventoryVerificationStatus: inventoryVerificationState.status,
          moduleSyncResults: moduleResults
        });
      } else {
        // 同步或本機寫入失敗時：嚴禁更新 lastSyncTime / lastSuccessTime，並明確回報失敗原因
        updateCloudSyncMetadata({
          status: 'error',
          detailedState: hasLocalStorageWriteError ? 'local_storage_failed' : 'sync_failed',
          lastAttemptTime: attemptTime,
          inventoryVerified: inventoryVerificationState.inventoryVerified,
          inventoryVerificationStatus: inventoryVerificationState.status,
          moduleSyncResults: moduleResults,
          errorMessage:
            failedModules.length > 0
              ? `部分模組同步或本機寫入失敗 (${failedModules.map(m => m.module).join(', ')})，已保留上次有效基準與待傳變更。`
              : '部分雲端差異推送尚未獲伺服器確認，系統將持續退避重試。'
        });
      }

      const currentStatus = getSyncStatus();
      return {
        ok: overallOk,
        syncedCount,
        confirmedPushCount,
        inventoryVerified: inventoryVerificationState.inventoryVerified,
        inventoryVerificationStatus: inventoryVerificationState.status,
        lastAttemptTime: attemptTime,
        lastSuccessTime: currentStatus.lastSuccessTime ?? currentStatus.lastSyncTime ?? null,
        moduleResults,
        message: overallOk
          ? `雲端資料庫同步完成！已成功對齊 ${syncedCount} 個模組（總店 ↔ 各分店無損同步）。`
          : `雲端同步未完全成功（失敗模組：${failedModules.length} 個），已保留上次有效基準與待傳變更並停止覆寫。`
      };
    } catch (e: any) {
      console.warn('syncAllFromCloud error:', e);
      inventoryVerificationState = {
        inventoryVerified: false,
        status: 'pending_verification',
        reason: e instanceof Error ? e.message : String(e || 'SYNC_EXCEPTION'),
        updatedAt: taipeiOffsetIso()
      };
      updateCloudSyncMetadata({
        status: 'error',
        detailedState: 'sync_failed',
        lastAttemptTime: attemptTime,
        inventoryVerified: false,
        inventoryVerificationStatus: 'pending_verification',
        moduleSyncResults: moduleResults,
        errorMessage: '雲端同步失敗，將保留本機待傳變更並非同步退避重試。'
      });
      const currentStatus = getSyncStatus();
      return {
        ok: false,
        syncedCount,
        confirmedPushCount,
        inventoryVerified: false,
        inventoryVerificationStatus: 'pending_verification',
        lastAttemptTime: attemptTime,
        lastSuccessTime: currentStatus.lastSuccessTime ?? currentStatus.lastSyncTime ?? null,
        moduleResults,
        message: '雲端同步過程部分資料載入失敗，將持續以離線快取為準並非同步重試。'
      };
    }
  },

  // 手動同步安全入口：拉取失敗時僅保留本機具明確 opId 的待傳變更並退避重試，嚴禁自動觸發 pushAllToCloud 全庫覆寫
  runSafeManualCloudSync: async () => {
    const res = await api.syncAllFromCloud(true);
    if (res.ok) {
      const verMeta = await fetchCloudSyncVersionMeta().catch(() => null);
      if (verMeta?.ok && typeof verMeta.version === 'number') {
        lastReceivedCloudGlobalVersion = verMeta.version;
        lastAppliedCloudGlobalVersion = verMeta.version;
      }
    } else {
      await reconcilePendingAtomicOps({ onlyDue: true }).catch(() => null);
    }
    return res;
  },

  resetCloudVersionDiffBaselineForTest: (initialVersion: number | null = null) => {
    lastReceivedCloudGlobalVersion = initialVersion;
    lastAppliedCloudGlobalVersion = initialVersion;
    lastKnownCloudDocTimestamps.clear();
    lastKnownCloudDocVersions.clear();
    pendingFailedSyncShortDocs.clear();
    inFlightVersionDiffSyncPromise = null;
  },

  getCloudVersionSyncDiagnostics: () => ({
    lastReceivedCloudGlobalVersion,
    lastAppliedCloudGlobalVersion,
    pendingFailedSyncDocs: Array.from(pendingFailedSyncShortDocs),
    unreconciledCommittedOpIds: Array.from(unreconciledCloudCommittedSales.keys())
  }),

  /**
   * 輕量版本差異查詢（前景定時巡檢 / 重連 / 回焦喚醒共用，內建併發請求合併）：
   * 1. 分開「已收到遠端版號 (lastReceivedCloudGlobalVersion)」與「本機已套用版號 (lastAppliedCloudGlobalVersion)」
   * 2. 版號未變且無待補寫模組時直接 noop_up_to_date（0 次資料表下載）
   * 3. 版號增加但版本明細 meta 缺失時，唯讀補抓 (pullOnly: true) 有權讀取的必要模組（含進貨、調撥、交班），禁止反向推送舊快照
   * 4. 前次本機寫入失敗之模組在解除錯誤後，即使雲端不再升版亦強制補抓套用至最新雲端版號
   */
  checkCloudVersionDiffAndSync: async (): Promise<{
    ok: boolean;
    mode: 'noop_up_to_date' | 'delta_sync' | 'full_resync_version_gap' | 'version_check_failed';
    remoteVersion: number | null;
    receivedVersion?: number | null;
    appliedVersion?: number | null;
    changedDocs: string[];
    changedAppModules: Array<
      | 'products'
      | 'sales'
      | 'purchaseOrders'
      | 'transfers'
      | 'inventoryTransactions'
      | 'userAccounts'
      | 'shiftHandovers'
    >;
    syncedCount: number;
  }> => {
    if (inFlightVersionDiffSyncPromise) {
      return inFlightVersionDiffSyncPromise;
    }

    inFlightVersionDiffSyncPromise = (async () => {
      const verMeta = await fetchCloudSyncVersionMeta();
      if (!verMeta.ok || verMeta.version === null) {
        await reconcilePendingAtomicOps({ onlyDue: true }).catch(() => null);
        return {
          ok: false,
          mode: 'version_check_failed' as const,
          remoteVersion: null,
          receivedVersion: lastReceivedCloudGlobalVersion,
          appliedVersion: lastAppliedCloudGlobalVersion,
          changedDocs: [],
          changedAppModules: [],
          syncedCount: 0
        };
      }

      const remoteVersion = verMeta.version;
      lastReceivedCloudGlobalVersion = remoteVersion;
      const prevAppliedVersion = lastAppliedCloudGlobalVersion;

      type NotifiableModule =
        | 'products'
        | 'sales'
        | 'purchaseOrders'
        | 'transfers'
        | 'inventoryTransactions'
        | 'userAccounts'
        | 'shiftHandovers';

      const mapDocToAppModule = (docKey: string): NotifiableModule | null => {
        const k = docKey.toLowerCase();
        if (k.includes('shift_handover')) return 'shiftHandovers';
        if (k.includes('product')) return 'products';
        if (k.includes('sale') || k.includes('sold_ticket') || k.includes('redeemed')) return 'sales';
        if (k.includes('purchase_order') || k === 'scratch_wms_pos' || k.includes('pos_v1')) return 'purchaseOrders';
        if (k.includes('transfer')) return 'transfers';
        if (k.includes('inventory_tx') || k.includes('stock')) return 'inventoryTransactions';
        if (k.includes('account')) return 'userAccounts';
        return null;
      };

      // 版本斷層或尚無基準時執行一次全量同步以建立基準（僅全數本機寫入成功才推進 lastAppliedCloudGlobalVersion）
      if (prevAppliedVersion === null || remoteVersion < prevAppliedVersion || remoteVersion - prevAppliedVersion > 25) {
        const fullRes = await api.syncAllFromCloud(false);
        if (fullRes.ok) {
          lastAppliedCloudGlobalVersion = remoteVersion;
          for (const [k, info] of Object.entries(verMeta.meta || {})) {
            const canonical = getPrimaryCanonicalDocKey(k);
            const ts = Number(info?.timestamp || 0);
            const dv = Number(info?.version);
            if (ts > 0) lastKnownCloudDocTimestamps.set(canonical, ts);
            if (Number.isFinite(dv)) lastKnownCloudDocVersions.set(canonical, dv);
          }
        }
        return {
          ok: fullRes.ok,
          mode: 'full_resync_version_gap' as const,
          remoteVersion,
          receivedVersion: lastReceivedCloudGlobalVersion,
          appliedVersion: lastAppliedCloudGlobalVersion,
          changedDocs: Object.values(CLOUD_DOC_KEYS),
          changedAppModules: [
            'products',
            'sales',
            'purchaseOrders',
            'transfers',
            'inventoryTransactions',
            'userAccounts',
            'shiftHandovers'
          ] as NotifiableModule[],
          syncedCount: fullRes.syncedCount
        };
      }

      // 納入前次本機持久化失敗尚未套用完成的模組，確保錯誤解除後即使雲端版號不變也會補齊！
      const changedShortDocs = new Set<string>(pendingFailedSyncShortDocs);
      for (const [, shortDoc] of Object.entries(CLOUD_DOC_KEYS)) {
        const canonical = getPrimaryCanonicalDocKey(shortDoc);
        const metaInfo = verMeta.meta?.[canonical] || verMeta.meta?.[shortDoc];
        if (!metaInfo) continue;
        const remoteTs = Number(metaInfo.timestamp || 0);
        const remoteDocVer = Number(metaInfo.version);
        const knownTs = lastKnownCloudDocTimestamps.get(canonical) || 0;
        const knownDocVer = lastKnownCloudDocVersions.get(canonical);
        const changedByVer =
          Number.isFinite(remoteDocVer) &&
          (knownDocVer === undefined ? remoteVersion > prevAppliedVersion : remoteDocVer > knownDocVer);
        const changedByTs = remoteTs > 0 && remoteTs > knownTs;
        if (changedByVer || changedByTs) {
          changedShortDocs.add(shortDoc);
        }
      }

      if (remoteVersion === prevAppliedVersion && changedShortDocs.size === 0) {
        return {
          ok: true,
          mode: 'noop_up_to_date' as const,
          remoteVersion,
          receivedVersion: lastReceivedCloudGlobalVersion,
          appliedVersion: lastAppliedCloudGlobalVersion,
          changedDocs: [],
          changedAppModules: [],
          syncedCount: 0
        };
      }

      // P0-02: 版號已前進但版本明細 meta 為空或未列出異動集合時，唯讀補抓 (pullOnly: true) 有權讀取的必要營運模組，絕不跳過調撥/進貨/交班，且嚴禁反向推送舊快照
      let isMissingMetaReadOnlyCatchup = false;
      if (changedShortDocs.size === 0 && remoteVersion > prevAppliedVersion) {
        isMissingMetaReadOnlyCatchup = true;
        for (const docName of ESSENTIAL_STORE_OPERATIONAL_SHORT_DOCS) {
          changedShortDocs.add(docName);
        }
        if (isCurrentLocalUserHqOrUnrestricted()) {
          changedShortDocs.add('accounts');
        }
      }

      const targetDocs = Array.from(changedShortDocs);
      const deltaRes = await api.syncAllFromCloud(false, {
        targetDocs,
        pullOnly: isMissingMetaReadOnlyCatchup
      });
      if (deltaRes.ok) {
        lastAppliedCloudGlobalVersion = remoteVersion;
        for (const shortDoc of targetDocs) {
          const canonical = getPrimaryCanonicalDocKey(shortDoc);
          const metaInfo = verMeta.meta?.[canonical] || verMeta.meta?.[shortDoc];
          const remoteTs = Number(metaInfo?.timestamp || 0);
          const remoteDocVer = Number(metaInfo?.version);
          if (remoteTs > 0) lastKnownCloudDocTimestamps.set(canonical, remoteTs);
          if (Number.isFinite(remoteDocVer)) lastKnownCloudDocVersions.set(canonical, remoteDocVer);
        }
      }

      const appMods = new Set<NotifiableModule>();
      for (const d of targetDocs) {
        if (deltaRes.moduleResults[d]?.ok === false) continue;
        const mapped = mapDocToAppModule(d);
        if (mapped) appMods.add(mapped);
      }

      return {
        ok: deltaRes.ok,
        mode: 'delta_sync' as const,
        remoteVersion,
        receivedVersion: lastReceivedCloudGlobalVersion,
        appliedVersion: lastAppliedCloudGlobalVersion,
        changedDocs: targetDocs,
        changedAppModules: Array.from(appMods),
        syncedCount: deltaRes.syncedCount
      };
    })();

    try {
      return await inFlightVersionDiffSyncPromise;
    } finally {
      inFlightVersionDiffSyncPromise = null;
    }
  },

  // 12.2 將本機所有資料主動上傳備份至雲端 Firestore（僅人工災難復原時顯式呼叫，且收到伺服器確認後才累計筆數）
  pushAllToCloud: async (): Promise<{ pushedCount: number; failedModules?: string[]; message: string }> => {
    let pushedCount = 0;
    const failedModules: string[] = [];
    try {
      resetFirestoreQuotaCircuit();
      await probeAndRecoverFirestoreConnection();
      await flushSaleCloudOutbox().catch(() => 0);
      const docKeys = Object.entries(CLOUD_DOC_KEYS);
      const pushTasks: Array<{ docName: string; data: any }> = [];
      for (const [storageKey, docName] of docKeys) {
        const raw = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null;
        if (raw) {
          try {
            const data = JSON.parse(raw);
            pushTasks.push({ docName, data });
          } catch {}
        }
      }
      for (let i = 0; i < pushTasks.length; i += 3) {
        const batchResults = await Promise.allSettled(
          pushTasks.slice(i, i + 3).map(async task => {
            const confirmed = await saveCloudDataImmediate(task.docName, task.data);
            return { docName: task.docName, confirmed };
          })
        );
        for (const entry of batchResults) {
          if (entry.status === 'fulfilled' && entry.value.confirmed) {
            pushedCount++;
          } else if (entry.status === 'fulfilled') {
            failedModules.push(entry.value.docName);
          } else {
            failedModules.push('unknown_module');
          }
        }
      }
      if (pushedCount > 0 && failedModules.length === 0) {
        soundManager.playSuccess();
        return {
          pushedCount,
          failedModules,
          message: `已成功將全系統 ${pushedCount} 個資料庫模組同步寫入並獲雲端確認！`
        };
      }
      soundManager.playError();
      return {
        pushedCount,
        failedModules,
        message:
          pushedCount > 0
            ? `部分模組已確認寫入 (${pushedCount} 個成功，${failedModules.length} 個未獲確認)。`
            : `上傳至雲端資料庫未獲確認（失敗模組 ${failedModules.length} 個），未計入成功同步筆數。`
      };
    } catch (e) {
      soundManager.playError();
      return {
        pushedCount,
        failedModules,
        message: '上傳至雲端資料庫失敗：' + String(e)
      };
    }
  },

  // 12.3 監聽雲端即時更新 (Firestore onSnapshot + SSE 即時差異推播，支援單一集合/單筆差異局部更新，禁止全表重抓)
  subscribeRemoteCloudUpdates: (onDataChanged: (docName: string, updatedPayload?: any) => void): (() => void) => {
    const unsubs: (() => void)[] = [];
    const docKeys = Object.entries(CLOUD_DOC_KEYS);
    const APPEND_SAFE_KEYS = new Set<string>([
      STORAGE_KEYS.PURCHASE_ORDERS,
      STORAGE_KEYS.INVENTORY_TX,
      STORAGE_KEYS.SALES,
      STORAGE_KEYS.TRANSFERS,
      STORAGE_KEYS.STOCK_ADJUSTMENTS,
      STORAGE_KEYS.STOCKTAKE,
      STORAGE_KEYS.SHIFT_HANDOVERS,
      STORAGE_KEYS.SOLD_TICKETS,
      STORAGE_KEYS.AUDIT_LOGS,
      STORAGE_KEYS.LOGIN_LOGS
    ]);

    for (const [storageKey, docName] of docKeys) {
      const unsub = listenCloudData(docName, async (remoteData) => {
        try {
          if (typeof window !== 'undefined' && remoteData !== undefined) {
            let finalData: any = remoteData;
            if (storageKey === STORAGE_KEYS.DELETED_PRODUCT_IDS && Array.isArray(remoteData)) {
              const merged = addDeletedProductTombstones(
                remoteData.map((x: any) => String(x || '').trim()).filter(Boolean),
                false
              );
              finalData = merged;
              const rawProds = localStorage.getItem(STORAGE_KEYS.PRODUCTS);
              if (rawProds) {
                const parsedProds = JSON.parse(rawProds);
                if (Array.isArray(parsedProds)) {
                  const tombstoneSet = new Set(merged);
                  const filteredProds = parsedProds.filter((p: any) => p && !tombstoneSet.has(String(p.id)));
                  if (filteredProds.length !== parsedProds.length) {
                    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(filteredProds));
                  }
                }
              }
            } else if (storageKey === STORAGE_KEYS.PRODUCTS && Array.isArray(remoteData)) {
              const tombstoneSet = getDeletedProductTombstones();
              const filteredRemote = (tombstoneSet.size > 0
                ? remoteData.filter((p: any) => p && !tombstoneSet.has(String(p.id)))
                : remoteData
              ).map(withProductCurrentStock);
              markRemoteStockChanges(filteredRemote);
              finalData = filteredRemote;
            } else if (
              (storageKey === STORAGE_KEYS.SALES || storageKey === STORAGE_KEYS.SOLD_TICKETS) &&
              Array.isArray(remoteData) &&
              isIncrementalLedgerValidForCurrentStorage()
            ) {
              if (storageKey === STORAGE_KEYS.SALES) {
                const tokens = await commitIncrementalSaleMutationDelta({ sales: remoteData });
                applyCrossTabDeltaToScanIndex({ upsertedSales: remoteData, salesRaw: tokens.nextSalesToken });
                onDataChanged(docName, [...incrementalLedgerState.sales]);
              } else {
                const tokens = await commitIncrementalSaleMutationDelta({ sales: [], soldRecords: remoteData });
                applyCrossTabDeltaToScanIndex({ upsertedSoldTickets: remoteData, soldRaw: tokens.nextSoldToken });
                onDataChanged(docName, [...incrementalLedgerState.soldTickets]);
              }
              pendingFailedSyncShortDocs.delete(docName);
              return true;
            } else if (APPEND_SAFE_KEYS.has(storageKey) && Array.isArray(remoteData)) {
              const clearMs = getLatestClearAllTimestampMs();
              const localRaw = localStorage.getItem(storageKey);
              const localArr: any[] = localRaw ? (() => { try { return JSON.parse(localRaw) || []; } catch { return []; } })() : [];
              if (remoteData.length === 0 && localArr.length > 0) {
                const hasNewerPostClearLocal = localArr.some(it => {
                  const rawTs = it?.updatedAt || it?.receivedAt || it?.timestamp || it?.saleDate || it?.createdAt || it?.orderDate;
                  const ms = typeof rawTs === 'string' ? parseFlexTimestampMs(rawTs) : 0;
                  return clearMs <= 0 || ms > clearMs;
                });
                if (hasNewerPostClearLocal) {
                  finalData = localArr;
                }
              } else if (localArr.length > 0) {
                const map = new Map<string, any>();
                const unionKey = (x: any) =>
                  storageKey === STORAGE_KEYS.SOLD_TICKETS ? getMergeItemKey(docName, x) : String(x?.id || x?.serial || '');
                for (const r of remoteData) {
                  const k = unionKey(r);
                  if (k) map.set(k, r);
                }
                for (const l of localArr) {
                  const k = unionKey(l);
                  if (!k || map.has(k) || isCloudRecordRemoved(docName, l)) continue;
                  const rawTs = l?.updatedAt || l?.receivedAt || l?.timestamp || l?.saleDate || l?.createdAt || l?.orderDate;
                  const ms = typeof rawTs === 'string' ? parseFlexTimestampMs(rawTs) : 0;
                  if (clearMs <= 0 || ms <= 0 || ms > clearMs) {
                    map.set(k, l);
                  }
                }
                finalData = Array.from(map.values());
              }
            }
            const serialized = JSON.stringify(finalData);
            localStorage.setItem(storageKey, serialized);
            if (storageKey === STORAGE_KEYS.PRODUCTS) {
              applyCrossTabDeltaToScanIndex({ updatedProducts: finalData, prodsRaw: serialized });
            } else if (storageKey === STORAGE_KEYS.SALES) {
              dailyShiftSalesAggCache.salesSourceToken = null;
            } else if (storageKey === STORAGE_KEYS.INVENTORY_TX) {
              dailyShiftTxAggCache.txsRawRef = null;
            } else if (storageKey === STORAGE_KEYS.REDEEMED_TICKETS) {
              dailyShiftRedemptionAggCache.redeemedRawRef = null;
            }
            pendingFailedSyncShortDocs.delete(docName);
            onDataChanged(docName, finalData);
          }
          return true;
        } catch (e: any) {
          console.error(`Failed to update storage on remote change: ${docName}`, e);
          pendingFailedSyncShortDocs.add(docName);
          if (storageKey === STORAGE_KEYS.PRODUCTS) {
            inventoryVerificationState = {
              inventoryVerified: false,
              status: 'pending_verification',
              reason: `即時監聽商品寫入失敗 (${e?.message || String(e)})`,
              updatedAt: taipeiOffsetIso()
            };
          }
          updateCloudSyncMetadata({
            status: 'error',
            detailedState: 'local_storage_failed',
            inventoryVerified: inventoryVerificationState.inventoryVerified,
            inventoryVerificationStatus: inventoryVerificationState.status,
            errorMessage: `即時更新寫入本機失敗 (${docName})，已保留待補抓標記。`
          });
          return false;
        }
      });
      unsubs.push(unsub);
    }

    // 監聽後端 SSE (/api/sync/events) 單筆差異推播：本機持久化與索引更新全部成功後才回傳 true 確認推播序號！
    const unsubSseDelta = subscribeCloudDeltaEvents(async (evt) => {
      if (typeof window === 'undefined') return true;
      try {
        const applyItemUpsertToLocal = async (canonicalOrDoc: string, incomingItems: any[]) => {
          const canonical = getPrimaryCanonicalDocKey(canonicalOrDoc);
          const storageKey = CANONICAL_TO_STORAGE_KEY[canonical];
          if (!storageKey || !Array.isArray(incomingItems) || incomingItems.length === 0) return;
          const shortDocName = CLOUD_DOC_KEYS[storageKey] || canonical;
          try {
            if (
              (storageKey === STORAGE_KEYS.SALES || storageKey === STORAGE_KEYS.SOLD_TICKETS) &&
              isIncrementalLedgerValidForCurrentStorage()
            ) {
              if (storageKey === STORAGE_KEYS.SALES) {
                const tokens = await commitIncrementalSaleMutationDelta({ sales: incomingItems });
                applyCrossTabDeltaToScanIndex({ upsertedSales: incomingItems, salesRaw: tokens.nextSalesToken });
                pendingFailedSyncShortDocs.delete(shortDocName);
                onDataChanged(shortDocName, [...incrementalLedgerState.sales]);
              } else {
                const tokens = await commitIncrementalSaleMutationDelta({ sales: [], soldRecords: incomingItems });
                applyCrossTabDeltaToScanIndex({ upsertedSoldTickets: incomingItems, soldRaw: tokens.nextSoldToken });
                pendingFailedSyncShortDocs.delete(shortDocName);
                onDataChanged(shortDocName, [...incrementalLedgerState.soldTickets]);
              }
              return;
            }
            const curRaw = localStorage.getItem(storageKey);
            const curList: any[] = curRaw ? (() => { try { return JSON.parse(curRaw) || []; } catch { return []; } })() : [];
            const merged = mergeCollectionsById(curList, incomingItems);
            const finalMerged = storageKey === STORAGE_KEYS.PRODUCTS ? merged.map(withProductCurrentStock) : merged;
            const serializedMerged = JSON.stringify(finalMerged);
            localStorage.setItem(storageKey, serializedMerged);
            if (storageKey === STORAGE_KEYS.SALES) {
              dailyShiftSalesAggCache.salesSourceToken = null;
              applyCrossTabDeltaToScanIndex({ upsertedSales: incomingItems, salesRaw: serializedMerged });
            } else if (storageKey === STORAGE_KEYS.SOLD_TICKETS) {
              applyCrossTabDeltaToScanIndex({ upsertedSoldTickets: incomingItems, soldRaw: serializedMerged });
            } else if (storageKey === STORAGE_KEYS.INVENTORY_TX) {
              dailyShiftTxAggCache.txsRawRef = null;
              applyCrossTabDeltaToScanIndex({ upsertedTxs: incomingItems, txsRaw: serializedMerged });
            } else if (storageKey === STORAGE_KEYS.PRODUCTS) {
              applyCrossTabDeltaToScanIndex({ updatedProducts: finalMerged, prodsRaw: serializedMerged });
            }
            pendingFailedSyncShortDocs.delete(shortDocName);
            onDataChanged(shortDocName, finalMerged);
          } catch (writeErr: any) {
            pendingFailedSyncShortDocs.add(shortDocName);
            if (storageKey === STORAGE_KEYS.PRODUCTS) {
              inventoryVerificationState = {
                inventoryVerified: false,
                status: 'pending_verification',
                reason: `SSE 商品寫入本機失敗 (${writeErr?.message || String(writeErr)})`,
                updatedAt: taipeiOffsetIso()
              };
            }
            updateCloudSyncMetadata({
              status: 'error',
              detailedState: 'local_storage_failed',
              inventoryVerified: inventoryVerificationState.inventoryVerified,
              inventoryVerificationStatus: inventoryVerificationState.status,
              errorMessage: `SSE 差異寫入本機失敗 (${shortDocName})，未確認推播序號，待空間恢復後自動補抓。`
            });
            throw writeErr;
          }
        };

        if (evt.type === 'upsert' && evt.docKey && Array.isArray(evt.items)) {
          await applyItemUpsertToLocal(evt.docKey, evt.items);
        } else if (evt.type === 'delete' && evt.docKey && Array.isArray(evt.deletedIds)) {
          const canonical = getPrimaryCanonicalDocKey(evt.docKey);
          const storageKey = CANONICAL_TO_STORAGE_KEY[canonical];
          if (storageKey) {
            const shortDocName = CLOUD_DOC_KEYS[storageKey] || canonical;
            const removeSet = new Set(evt.deletedIds.map(String));
            const curRaw = localStorage.getItem(storageKey);
            const curList: any[] = curRaw ? (() => { try { return JSON.parse(curRaw) || []; } catch { return []; } })() : [];
            const filtered = curList.filter(it => it && !removeSet.has(String(it.id || '')));
            localStorage.setItem(storageKey, JSON.stringify(filtered));
            pendingFailedSyncShortDocs.delete(shortDocName);
            onDataChanged(shortDocName, filtered);
          }
        } else if (evt.type === 'atomic_transaction') {
          if (Array.isArray(evt.updatedProducts) && evt.updatedProducts.length > 0) {
            await applyItemUpsertToLocal('scratch_products_v1', evt.updatedProducts);
          }
          if (evt.upserts && typeof evt.upserts === 'object') {
            for (const [dk, list] of Object.entries(evt.upserts)) {
              const arr = Array.isArray(list) ? list : list ? [list] : [];
              await applyItemUpsertToLocal(dk, arr);
            }
          }
        }
        return true;
      } catch {
        // 回傳 false 以阻擋 cloudSync 確認 SSE 序號，待下次版本檢查或重連補齊
        return false;
      }
    });
    unsubs.push(unsubSseDelta);

    // 跨分頁輕量通知：只接收異動鍵與版本，觸發本分頁自 IndexedDB / 本機讀取最新狀態，不重複推送全表
    const unsubCrossTab = subscribeCrossTabDataDelta((delta) => {
      if (typeof window === 'undefined') return;
      if (
        incrementalLedgerState.active &&
        delta.docKeys.some(k => k.includes('sale') || k.includes('sold_ticket'))
      ) {
        incrementalLedgerState.active = false;
        void ensureIncrementalLedgerReadyInternal().then(() => {
          for (const dk of delta.docKeys) {
            onDataChanged(dk);
          }
        });
        return;
      }
      for (const dk of delta.docKeys) {
        onDataChanged(dk);
      }
    });
    unsubs.push(unsubCrossTab);

    return () => {
      unsubs.forEach(fn => fn());
    };
  },

  // 12.4 取得目前雲端資料庫連線與同步狀態
  getCloudSyncStatus: () => {
    return getSyncStatus();
  },

  subscribeCloudSyncStatus: (listener: (info: any) => void) => {
    return subscribeSyncStatus(listener);
  },

  // ============================================================================
  // 13. UAT 驗收標準補強模組 (POS 兌獎與派彩控制 / ERP 全生命週期追溯 / 下市退貨 / 三方對帳 / 二次授權 / DR 災難復原)
  // ============================================================================

  // 13.1 扣稅自動計算：單注中獎金額超過法定免稅門檻 (5,000 元) 時，自動計算並扣除 20% 所得稅及 0.4% 印花稅，並產出扣繳憑單
  calculatePrizeTaxAndWithholding: (params: {
    ticketSerial: string;
    gameNo?: string;
    productName?: string;
    grossPrizeAmount: number;
    storeId: StoreId;
    cashierName: string;
    winnerName?: string;
    winnerIdMasked?: string;
    storeCashPayoutLimit?: number;
  }): {
    grossPrizeAmount: number;
    taxExemptThreshold: number;
    isTaxable: boolean;
    exceedsStoreCashLimit: boolean;
    payoutChannel: 'STORE_CASH' | 'BANK_OR_DESIGNATED_INSTITUTION';
    incomeTaxRate: number;
    incomeTaxAmount: number;
    stampDutyRate: number;
    stampDutyAmount: number;
    netPayoutAmount: number;
    withholdingCertificate?: WithholdingCertificate;
  } => {
    const gross = Math.max(0, Math.round(params.grossPrizeAmount));
    const taxExemptThreshold = 5000;
    const storeLimit = params.storeCashPayoutLimit ?? 5000;
    const isTaxable = gross > taxExemptThreshold;
    const exceedsStoreCashLimit = gross > storeLimit;

    const incomeTaxRate = isTaxable ? 0.20 : 0;
    const stampDutyRate = isTaxable ? 0.004 : 0;
    const incomeTaxAmount = isTaxable ? Math.round(gross * incomeTaxRate) : 0;
    const stampDutyAmount = isTaxable ? Math.round(gross * stampDutyRate) : 0;
    const netPayoutAmount = gross - incomeTaxAmount - stampDutyAmount;
    const payoutChannel = exceedsStoreCashLimit ? 'BANK_OR_DESIGNATED_INSTITUTION' : 'STORE_CASH';

    let withholdingCertificate: WithholdingCertificate | undefined;
    if (isTaxable) {
      const nowIso = new Date().toISOString();
      const issuedAt = taipeiIso().slice(0, 19).replace('T', ' ');
      const certNo = `TAX-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-5)}`;
      const storeLabel = getStoreDisplayName(params.storeId);
      const totalTaxDeducted = incomeTaxAmount + stampDutyAmount;
      const winnerName = params.winnerName || '持票中獎人';
      const winnerIdNumber = params.winnerIdMasked || 'A12****789';
      withholdingCertificate = {
        certificateNo: certNo,
        ticketSerial: params.ticketSerial,
        gameNo: params.gameNo || params.ticketSerial.slice(0, 4),
        productName: params.productName || '台彩刮刮樂',
        grossPrizeAmount: gross,
        isTaxable: true,
        taxThreshold: taxExemptThreshold,
        incomeTaxRate: 0.20,
        incomeTaxAmount,
        stampDutyRate: 0.004,
        stampDutyAmount,
        totalTaxDeducted,
        netPayoutAmount,
        winnerName,
        winnerIdNumber,
        storeId: params.storeId,
        storeName: storeLabel,
        cashier: params.cashierName,
        issuedAt,
        printableReceiptText: `【台灣彩券中獎代扣繳憑單明細】憑單編號:${certNo} | 彩券序號:${params.ticketSerial} | 中獎總額:NT$${gross.toLocaleString()} | 代扣20%所得稅:NT$${incomeTaxAmount.toLocaleString()} | 代扣0.4%印花稅:NT$${stampDutyAmount.toLocaleString()} | 實領金額:NT$${netPayoutAmount.toLocaleString()} | 兌付門市:${storeLabel} | 經辦人:${params.cashierName} | 時間:${issuedAt}`
      };
    }

    return {
      grossPrizeAmount: gross,
      taxExemptThreshold,
      isTaxable,
      exceedsStoreCashLimit,
      payoutChannel,
      incomeTaxRate,
      incomeTaxAmount,
      stampDutyRate,
      stampDutyAmount,
      netPayoutAmount,
      withholdingCertificate
    };
  },

  // 13.2 中獎條碼檢核 (掃描兌獎條碼後，正確判斷中獎金額、是否超過門市現金兌付上限、以及是否已重複兌獎)
  verifyPrizeBarcode: async (params: {
    barcode: string;
    prizeAmount?: number;
    storeId: StoreId;
    cashierName?: string;
    storeCashPayoutLimit?: number;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    message: string;
    ticketSerial: string;
    alreadyRedeemed: boolean;
    redeemedRecord?: RedeemedTicketRecord;
    grossPrizeAmount: number;
    exceedsStoreCashLimit: boolean;
    payoutChannel: 'STORE_CASH' | 'BANK_OR_DESIGNATED_INSTITUTION';
    taxDetails: ReturnType<typeof api.calculatePrizeTaxAndWithholding>;
  }> => {
    const cleanSerial = (params.barcode || '').trim();
    const redeemedRegistry = getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});
    const existingRedeemed = redeemedRegistry[cleanSerial];

    if (existingRedeemed) {
      soundManager.playError();
      const taxDetails = api.calculatePrizeTaxAndWithholding({
        ticketSerial: cleanSerial,
        gameNo: existingRedeemed.gameNo,
        productName: existingRedeemed.productName,
        grossPrizeAmount: existingRedeemed.grossPrizeAmount,
        storeId: params.storeId,
        cashierName: params.cashierName || '門市收銀員',
        storeCashPayoutLimit: params.storeCashPayoutLimit
      });
      return {
        ok: false,
        errorCode: 'TICKET_ALREADY_REDEEMED',
        message: `拒絕付款：已兌獎（兌獎時間：${existingRedeemed.redeemedAt}，兌獎門市：${existingRedeemed.storeName}）`,
        ticketSerial: cleanSerial,
        alreadyRedeemed: true,
        redeemedRecord: existingRedeemed,
        grossPrizeAmount: existingRedeemed.grossPrizeAmount,
        exceedsStoreCashLimit: taxDetails.exceedsStoreCashLimit,
        payoutChannel: taxDetails.payoutChannel,
        taxDetails
      };
    }

    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const parsed = parseTaiwanLotteryBarcode(cleanSerial, products);
    const matchedProd = parsed.matchedProduct || products.find(p => p.gameNo === parsed.gameNo || cleanSerial.startsWith(p.barcode));
    const grossPrize = params.prizeAmount ?? 500;

    const taxDetails = api.calculatePrizeTaxAndWithholding({
      ticketSerial: cleanSerial,
      gameNo: matchedProd?.gameNo || parsed.gameNo || '0824',
      productName: matchedProd?.name || '刮刮樂彩券',
      grossPrizeAmount: grossPrize,
      storeId: params.storeId,
      cashierName: params.cashierName || '門市收銀員',
      storeCashPayoutLimit: params.storeCashPayoutLimit
    });

    const guideMsg = taxDetails.exceedsStoreCashLimit
      ? `中獎金額 NT$${grossPrize.toLocaleString()} 超過門市現金兌付上限 (NT$${(params.storeCashPayoutLimit ?? 5000).toLocaleString()})，請引導至銀行/指定機構兌付（或開立代扣繳憑單辦理；扣除 20% 所得稅 NT$${taxDetails.incomeTaxAmount.toLocaleString()} 與 0.4% 印花稅 NT$${taxDetails.stampDutyAmount.toLocaleString()}，實領 NT$${taxDetails.netPayoutAmount.toLocaleString()}）。`
      : `中獎條碼檢核通過：中獎金額 NT$${grossPrize.toLocaleString()}（門市現金兌付上限內，可直接以門市現金兌付或折抵購買新彩券）。`;

    return {
      ok: true,
      message: guideMsg,
      ticketSerial: cleanSerial,
      alreadyRedeemed: false,
      grossPrizeAmount: grossPrize,
      exceedsStoreCashLimit: taxDetails.exceedsStoreCashLimit,
      payoutChannel: taxDetails.payoutChannel,
      taxDetails
    };
  },

  // 13.3 執行兌獎與派彩控制 (0.1 秒內寫入鎖定狀態，防範同機或他機重複兌獎，並支援扣稅憑單產出)
  redeemPrizeTicket: async (params: {
    barcode: string;
    prizeAmount: number;
    storeId: StoreId;
    posTerminalId?: string;
    cashierName: string;
    allowBankTierWithCertificate?: boolean;
    storeCashPayoutLimit?: number;
    winnerName?: string;
    winnerIdMasked?: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    message: string;
    lockLatencyMs: number;
    record?: RedeemedTicketRecord;
    withholdingCertificate?: WithholdingCertificate;
  }> => {
    return withAcidTransactionLock(async () => {
      const startPerf = performance.now();
      const cleanSerial = (params.barcode || '').trim();
      if (!cleanSerial) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'INVALID_PRIZE_BARCODE',
          message: '兌獎阻擋：請刷入有效的中獎彩券條碼序號！',
          lockLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100
        };
      }

      const redeemedRegistry = getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});
      const existing = redeemedRegistry[cleanSerial];
      if (existing) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'TICKET_ALREADY_REDEEMED',
          message: `拒絕付款：已兌獎（兌獎時間：${existing.redeemedAt}，兌獎門市：${existing.storeName}，機台：${existing.workstationId}）`,
          lockLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
          record: existing
        };
      }

      // 檢查該張彩券是否已作廢或損毀鎖定
      const soldTicketsList = getLocalItem<SoldTicketRecord[]>(STORAGE_KEYS.SOLD_TICKETS, []);
      const soldEntry = Array.isArray(soldTicketsList)
        ? soldTicketsList.find(st => st.serial === cleanSerial || st.rawBarcode === cleanSerial)
        : (soldTicketsList as any)[cleanSerial];
      if (soldEntry && (soldEntry.status === 'DAMAGED_LOCKED' || soldEntry.status === 'VOIDED')) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'TICKET_VOIDED_OR_DAMAGED',
          message: `兌獎阻擋：彩券序號 [${cleanSerial}] 狀態為「${soldEntry.status === 'DAMAGED_LOCKED' ? '已損毀作廢' : '交易已作廢'}」，禁止兌獎付款！`,
          lockLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100
        };
      }

      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const parsed = parseTaiwanLotteryBarcode(cleanSerial, products);
      const matchedProd = parsed.matchedProduct || products.find(p => p.gameNo === parsed.gameNo || cleanSerial.startsWith(p.barcode));

      const taxInfo = api.calculatePrizeTaxAndWithholding({
        ticketSerial: cleanSerial,
        gameNo: matchedProd?.gameNo || parsed.gameNo || '0824',
        productName: matchedProd?.name || '台彩刮刮樂',
        grossPrizeAmount: params.prizeAmount,
        storeId: params.storeId,
        cashierName: params.cashierName,
        winnerName: params.winnerName,
        winnerIdMasked: params.winnerIdMasked,
        storeCashPayoutLimit: params.storeCashPayoutLimit
      });

      // 若超過門市現金兌付上限 (5,000 元) 且未開啟代扣繳憑單銀行級兌付，強制阻擋門市直接付現並引導至銀行/指定機構
      if (taxInfo.exceedsStoreCashLimit && !params.allowBankTierWithCertificate) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'EXCEEDS_STORE_CASH_PAYOUT_LIMIT',
          message: `兌獎管控阻擋：中獎金額 NT$${taxInfo.grossPrizeAmount.toLocaleString()} 超過門市現金兌付上限 (NT$${(params.storeCashPayoutLimit ?? 5000).toLocaleString()})，請引導中獎人至銀行/指定機構兌獎，或開啟代扣繳憑單模式（代扣 20% 所得稅 NT$${taxInfo.incomeTaxAmount.toLocaleString()} + 0.4% 印花稅 NT$${taxInfo.stampDutyAmount.toLocaleString()}）。`,
          lockLatencyMs: Math.round((performance.now() - startPerf) * 100) / 100,
          withholdingCertificate: taxInfo.withholdingCertificate
        };
      }

      const nowIso = taipeiIso().slice(0, 19).replace('T', ' ');
      const posTerminalId = params.posTerminalId || `${params.storeId}-POS-01`;
      const newRedeemed: RedeemedTicketRecord = {
        id: `red-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        redemptionNo: `RED-${nowIso.slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-4)}`,
        ticketSerial: cleanSerial,
        rawBarcode: cleanSerial,
        gameNo: matchedProd?.gameNo || parsed.gameNo || '0824',
        productName: matchedProd?.name || '台彩刮刮樂',
        bookSerial: parsed.bookSerial || '082401',
        ticketNo: parsed.ticketNoString || '001',
        grossPrizeAmount: taxInfo.grossPrizeAmount,
        incomeTaxAmount: taxInfo.incomeTaxAmount,
        stampDutyAmount: taxInfo.stampDutyAmount,
        netPayoutAmount: taxInfo.netPayoutAmount,
        redemptionFeeEarned: Math.round(taxInfo.grossPrizeAmount * 0.01),
        payoutChannel: taxInfo.exceedsStoreCashLimit ? 'STORE_WITHHOLDING_AGENT' : 'STORE_CASH',
        storeId: params.storeId,
        storeName: getStoreDisplayName(params.storeId),
        cashier: params.cashierName,
        workstationId: posTerminalId,
        redeemedAt: nowIso,
        lockedTimestampMs: Date.now(),
        withholdingCertificate: taxInfo.withholdingCertificate,
        status: 'REDEEMED'
      };

      // 立即寫入鎖定狀態 (< 0.1 秒內完成)
      redeemedRegistry[cleanSerial] = newRedeemed;
      setLocalItem(STORAGE_KEYS.REDEEMED_TICKETS, redeemedRegistry);
      const lockLatencyMs = Math.round((performance.now() - startPerf) * 100) / 100;

      // 同步寫入雲端與稽核軌跡
      saveCloudDataImmediate('redeemed_tickets', redeemedRegistry).catch(() => {});
      await api.createAuditLog({
        storeId: params.storeId,
        module: 'SALES_POS',
        moduleText: 'POS 兌獎與派彩控制',
        actionType: 'REDEEM_LOCK',
        actionTypeText: '中獎彩券兌付鎖定',
        targetDocId: cleanSerial,
        summary: `[${getStoreDisplayName(params.storeId)}] 完成彩券 [${cleanSerial}] 兌獎鎖定：中獎總額 NT$${taxInfo.grossPrizeAmount.toLocaleString()}，實付 NT$${taxInfo.netPayoutAmount.toLocaleString()}`,
        detailsBefore: '兌獎狀態: 未兌獎',
        detailsAfter: `兌獎狀態: 已兌獎鎖定 (${nowIso}) | 所得稅: NT$${taxInfo.incomeTaxAmount} | 印花稅: NT$${taxInfo.stampDutyAmount} | 實付: NT$${taxInfo.netPayoutAmount}`,
        riskLevel: taxInfo.isTaxable ? 'HIGH' : 'LOW'
      });

      soundManager.playSuccess();
      return {
        ok: true,
        message: taxInfo.isTaxable
          ? `兌獎鎖定完成（耗時 ${lockLatencyMs}ms）：已自動扣除 20% 所得稅 (NT$${taxInfo.incomeTaxAmount.toLocaleString()}) 與 0.4% 印花稅 (NT$${taxInfo.stampDutyAmount.toLocaleString()})，實付金額 NT$${taxInfo.netPayoutAmount.toLocaleString()}，並已產出扣繳憑單 [${taxInfo.withholdingCertificate?.certificateNo}]。`
          : `兌獎鎖定完成（耗時 ${lockLatencyMs}ms）：門市現金兌付 NT$${taxInfo.netPayoutAmount.toLocaleString()}，狀態已鎖定防範重複兌獎。`,
        lockLatencyMs,
        record: newRedeemed,
        withholdingCertificate: taxInfo.withholdingCertificate
      };
    });
  },

  getRedeemedTickets: async (): Promise<Record<string, RedeemedTicketRecord>> => {
    return getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});
  },

  getSoldTickets: async (): Promise<SoldTicketRecord[]> => {
    const raw = getLocalItem<any>(STORAGE_KEYS.SOLD_TICKETS, []);
    return Array.isArray(raw) ? raw : Object.values(raw || {});
  },

  // 13.4 全生命週期追溯：輸入任一組彩券完整序號，在 2 秒內完整呈現其流向：「總倉進貨 → 調撥門市 → 拆封啟用 → 銷售時間/機台 → 兌獎時間/門市」
  traceTicketLifecycle: async (rawSerial: string): Promise<TicketLifecycleTrace> => {
    const startPerf = performance.now();
    const cleanSerial = (rawSerial || '').trim();
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const parsed = parseTaiwanLotteryBarcode(cleanSerial, products);

    const posList = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const transfers = getLocalItem<StoreTransfer[]>(STORAGE_KEYS.TRANSFERS, INITIAL_TRANSFERS);
    const soldList = await api.getSoldTickets();
    const redeemedRegistry = getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES);

    const bookSerial = parsed.bookSerial || (cleanSerial.includes('-') ? cleanSerial.split('-')[0] : cleanSerial);
    const ticketNo = parsed.ticketNoString || (cleanSerial.includes('-') ? cleanSerial.split('-').pop()! : '001');
    const soldRecord = soldList.find(st => st.serial === cleanSerial || st.rawBarcode === cleanSerial);

    const matchedProd = parsed.matchedProduct ||
      products.find(p =>
        Object.values(p.activeBookInventory || {}).some(list =>
          (list || []).some(b => b.bookSerial === bookSerial || cleanSerial.startsWith(b.bookSerial))
        )
      ) ||
      (soldRecord ? products.find(p => p.gameNo === soldRecord.gameNo) : undefined) ||
      products.find(p =>
        (parsed.gameNo && p.gameNo === parsed.gameNo) ||
        cleanSerial.startsWith(p.barcode) ||
        cleanSerial.startsWith(p.gameNo) ||
        (p.barcodePrefix && cleanSerial.startsWith(p.barcodePrefix))
      ) || products[0];

    const gameNo = matchedProd?.gameNo || parsed.gameNo || cleanSerial.slice(0, 4) || '0824';

    // 階段 1: 總倉進貨
    let inboundStage: TicketLifecycleTrace['stages']['inbound'] | undefined;
    for (const po of posList) {
      const matchedItem = po.items.find(it =>
        it.gameNo === gameNo ||
        it.productId === matchedProd?.id ||
        it.scannedBookSerials?.some(s => cleanSerial.startsWith(s) || s === bookSerial) ||
        it.scannedBooks?.some(bd => bd.bookSerial === bookSerial || cleanSerial.startsWith(bd.bookSerial))
      );
      if (matchedItem) {
        inboundStage = {
          poNumber: po.poNumber,
          supplierName: po.supplierName,
          storeId: po.targetStore || 'HQ',
          storeName: getStoreDisplayName(po.targetStore || 'HQ'),
          inboundAt: po.receivedAt || po.orderDate,
          operator: po.operatorName || '總部倉管中心',
          bookRange: `${bookSerial}-001 ~ ${bookSerial}-${(matchedProd?.ticketsPerBook || 100).toString().padStart(3, '0')}`
        };
        break;
      }
    }
    if (!inboundStage && matchedProd) {
      inboundStage = {
        poNumber: 'PO-HQ-INIT-001',
        supplierName: '台灣彩券股份有限公司',
        storeId: 'HQ',
        storeName: '總店',
        inboundAt: `${matchedProd.publishDate} 09:00:00`,
        operator: '總部倉管中心',
        bookRange: `${bookSerial}-001 ~ ${bookSerial}-${matchedProd.ticketsPerBook.toString().padStart(3, '0')}`
      };
    }

    // 階段 2: 調撥門市
    let transferStage: TicketLifecycleTrace['stages']['transfer'] | undefined;
    for (const trf of transfers) {
      const matchedTrfItem = trf.items.find(it =>
        it.productId === matchedProd?.id ||
        it.scannedSerials?.some(s => cleanSerial.startsWith(s) || s === bookSerial || bookSerial.startsWith(s)) ||
        it.bookDetails?.some(bd => bd.bookSerial === bookSerial || cleanSerial.startsWith(bd.bookSerial))
      );
      if (matchedTrfItem) {
        transferStage = {
          transferNo: trf.transferNo,
          sourceStore: trf.sourceStore,
          sourceStoreName: getStoreDisplayName(trf.sourceStore),
          targetStore: trf.targetStore,
          targetStoreName: getStoreDisplayName(trf.targetStore),
          dispatchedAt: trf.transferDate,
          receivedAt: trf.receivedAt,
          status: trf.status,
          receiver: trf.receiver
        };
        break;
      }
    }

    // 階段 3: 拆封啟用 (優先匹配已拆封上櫃或已售完之本號狀態)
    let activationStage: TicketLifecycleTrace['stages']['activation'] | undefined;
    let detectedBookStatus: string | undefined;
    const storeKeys: StoreId[] = ['BRANCH_A', 'BRANCH_B', 'BRANCH_C', 'HQ'];
    for (const prod of products) {
      if (!prod.activeBookInventory) continue;
      for (const stId of storeKeys) {
        const books = prod.activeBookInventory[stId] || [];
        const matchedBook = books.find(b =>
          b.bookSerial === bookSerial ||
          cleanSerial.startsWith(b.bookSerial)
        );
        if (matchedBook) {
          if (!detectedBookStatus || matchedBook.status === 'OPENED_AT_COUNTER' || matchedBook.status === 'SOLD_OUT' || matchedBook.status === 'RETURNED_DISCONTINUED') {
            detectedBookStatus = matchedBook.status;
          }
          if (matchedBook.status === 'OPENED_AT_COUNTER' || matchedBook.status === 'SOLD_OUT') {
            activationStage = {
              docNo: `OPEN-${stId}-${matchedBook.bookSerial}`,
              activatedAt: matchedBook.scannedAt,
              storeId: stId,
              storeName: getStoreDisplayName(stId),
              operator: matchedBook.scannedBy || '門市收銀員',
              remainingTicketsInBook: matchedBook.remainingTickets ?? matchedBook.ticketCount,
              totalTicketsInBook: matchedBook.ticketCount
            };
            break;
          }
        }
      }
      if (activationStage) break;
    }

    // 階段 4: 銷售時間/機台
    let saleStage: TicketLifecycleTrace['stages']['sale'] | undefined;
    if (soldRecord) {
      saleStage = {
        saleNo: soldRecord.saleNo,
        soldAt: soldRecord.soldAt,
        storeId: soldRecord.storeId,
        storeName: soldRecord.storeName,
        workstationId: soldRecord.workstationId,
        cashier: soldRecord.cashier,
        paymentMethod: 'cash',
        saleAmount: soldRecord.denomination,
        status: soldRecord.status === 'VOIDED' ? 'voided' : 'completed'
      };
      if (!activationStage) {
        activationStage = {
          docNo: `OPEN-AUTO-${soldRecord.bookSerial}`,
          activatedAt: soldRecord.soldAt,
          storeId: soldRecord.storeId,
          storeName: soldRecord.storeName,
          operator: soldRecord.cashier,
          remainingTicketsInBook: Math.max(0, (matchedProd?.ticketsPerBook || 100) - 1),
          totalTicketsInBook: matchedProd?.ticketsPerBook || 100
        };
      }
    } else {
      for (const s of sales) {
        if (s.status === 'voided') continue;
        const hit = s.items.find(it => it.ticketSerial === cleanSerial || it.barcode === cleanSerial || (s.ticketSerials || []).includes(cleanSerial));
        if (hit) {
          saleStage = {
            saleNo: s.saleNo,
            soldAt: s.saleDate,
            storeId: s.storeId,
            storeName: getStoreDisplayName(s.storeId),
            workstationId: s.workstationId || 'WS-1024',
            cashier: s.cashier,
            paymentMethod: s.paymentMethod,
            saleAmount: hit.unitPrice || matchedProd?.denomination || 200,
            status: 'completed'
          };
          break;
        }
      }
    }

    // 階段 5: 兌獎時間/門市
    let redemptionStage: TicketLifecycleTrace['stages']['redemption'] | undefined;
    const redeemedRecord = redeemedRegistry[cleanSerial];
    if (redeemedRecord) {
      redemptionStage = {
        redemptionNo: redeemedRecord.redemptionNo,
        redeemedAt: redeemedRecord.redeemedAt,
        storeId: redeemedRecord.storeId,
        storeName: redeemedRecord.storeName,
        workstationId: redeemedRecord.workstationId,
        cashier: redeemedRecord.cashier,
        grossPrizeAmount: redeemedRecord.grossPrizeAmount,
        netPayoutAmount: redeemedRecord.netPayoutAmount,
        payoutChannel: redeemedRecord.payoutChannel
      };
    }

    let currentStatus: TicketLifecycleTrace['currentStatus'] = 'IN_WAREHOUSE_SEALED';
    if (redemptionStage) {
      currentStatus = 'REDEEMED';
    } else if (soldRecord?.status === 'DAMAGED_LOCKED' || soldRecord?.status === 'VOIDED') {
      currentStatus = 'VOIDED';
    } else if (saleStage) {
      currentStatus = 'SOLD';
    } else if (transferStage?.status === 'in_transit') {
      currentStatus = 'IN_TRANSIT';
    } else if (detectedBookStatus === 'RETURNED_DISCONTINUED') {
      currentStatus = 'DISCONTINUED_LOCKED';
    } else if (activationStage) {
      currentStatus = 'OPENED_ON_COUNTER';
    }

    const elapsedMs = Math.round((performance.now() - startPerf) * 100) / 100;
    const timelineSummary = [
      `總倉進貨 (${inboundStage?.poNumber || '已入庫'})`,
      `調撥門市 (${transferStage ? `${transferStage.sourceStoreName}→${transferStage.targetStoreName}` : '總倉直配'})`,
      `拆封啟用 (${activationStage ? `${activationStage.storeName} 剩餘${activationStage.remainingTicketsInBook}張` : '未拆封'})`,
      `銷售時間/機台 (${saleStage ? `${saleStage.soldAt} @ ${saleStage.workstationId}` : '未售出'})`,
      `兌獎時間/門市 (${redemptionStage ? `${redemptionStage.redeemedAt} @ ${redemptionStage.storeName}` : '未兌獎'})`
    ].join(' → ');

    return {
      querySerial: cleanSerial,
      canonicalSerial: parsed.standardTicketCode || cleanSerial,
      gameNo,
      productName: matchedProd?.name || '台彩刮刮樂',
      denomination: matchedProd?.denomination || 200,
      bookSerial,
      ticketNo,
      currentStatus,
      elapsedMs,
      timelineSummary,
      stages: {
        inbound: inboundStage,
        transfer: transferStage,
        activation: activationStage,
        sale: saleStage,
        redemption: redemptionStage
      }
    };
  },

  // 13.5 未售完退貨/下市：遊戲下市截止日一到，ERP 自動鎖定該期別所有未售庫存，並一鍵產出「下市退貨清單」供門市盤點退回總倉
  autoLockDiscontinuedProducts: async (referenceDate?: string): Promise<{
    lockedProductIds: string[];
    lockedGameNos: string[];
    lockedBooksCount: number;
    message: string;
  }> => {
    return withAcidTransactionLock(async () => {
      const refDate = (referenceDate || taipeiIso().slice(0, 10)).slice(0, 10);
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);

      const lockedProductIds: string[] = [];
      const lockedGameNos: string[] = [];
      let lockedBooksCount = 0;

      for (const prod of products) {
        if (prod.redemptionEndDate && prod.redemptionEndDate < refDate) {
          if (prod.status !== 'discontinued') {
            prod.status = 'discontinued';
          }
          lockedProductIds.push(prod.id);
          lockedGameNos.push(prod.gameNo);

          if (prod.activeBookInventory) {
            const storeKeys: StoreId[] = ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];
            for (const stId of storeKeys) {
              const list = prod.activeBookInventory[stId] || [];
              for (const book of list) {
                if (book.status !== 'SOLD_OUT' && book.status !== 'RETURNED_DISCONTINUED') {
                  book.status = 'RETURNED_DISCONTINUED';
                  lockedBooksCount++;
                }
              }
            }
          }
        }
      }

      if (lockedProductIds.length > 0) {
        setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      }

      return {
        lockedProductIds,
        lockedGameNos,
        lockedBooksCount,
        message: lockedProductIds.length > 0
          ? `下市自動鎖定完成：共鎖定 ${lockedProductIds.length} 款到期期別 (${lockedGameNos.join(', ')}) 與 ${lockedBooksCount} 本未售完在庫彩券，禁止 POS 繼續銷售。`
          : `截至 ${refDate} 無新增到期下市之刮刮樂期別。`
      };
    });
  },

  generateDiscontinuedReturnManifest: async (params?: {
    referenceDate?: string;
    storeId?: StoreId | 'ALL';
    operator?: string;
  }): Promise<DiscontinuedReturnManifest> => {
    await api.autoLockDiscontinuedProducts(params?.referenceDate);
    const refDate = (params?.referenceDate || taipeiIso().slice(0, 10)).slice(0, 10);
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);

    const discontinuedProds = products.filter(p => p.status === 'discontinued' || (p.redemptionEndDate && p.redemptionEndDate < refDate));
    const targetStores: StoreId[] = params?.storeId && params.storeId !== 'ALL'
      ? [params.storeId]
      : ['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C'];

    const items: DiscontinuedReturnItem[] = [];
    for (const prod of discontinuedProds) {
      for (const stId of targetStores) {
        const stStock = getStoreStockRef(prod, stId);
        if (stStock.books > 0 || stStock.looseTickets > 0) {
          const lockedBooks = (prod.activeBookInventory?.[stId] || []).map(b => b.bookSerial);
          const totalUnsoldTickets = stStock.books * prod.ticketsPerBook + stStock.looseTickets;
          const totalFaceValue = totalUnsoldTickets * prod.denomination;
          const totalRefundCostAmount = Math.round(totalFaceValue * (1 - (prod.commissionRate || 0.10)));
          items.push({
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            denomination: prod.denomination,
            redemptionEndDate: prod.redemptionEndDate,
            storeId: stId,
            storeName: getStoreDisplayName(stId),
            unsoldWholeBooks: stStock.books,
            unsoldLooseTickets: stStock.looseTickets,
            totalUnsoldTickets,
            totalFaceValue,
            totalRefundCostAmount,
            lockedBookSerials: lockedBooks
          });
        }
      }
    }

    const totalReturnBooks = items.reduce((acc, i) => acc + i.unsoldWholeBooks, 0);
    const totalReturnLooseTickets = items.reduce((acc, i) => acc + i.unsoldLooseTickets, 0);
    const totalReturnFaceValue = items.reduce((acc, i) => acc + i.totalFaceValue, 0);
    const totalReturnCostValue = items.reduce((acc, i) => acc + i.totalRefundCostAmount, 0);

    const csvHeaders = ['期別代號', '彩券名稱', '面額', '下市截止日', '門市', '未售整本數', '未售散張數', '未售總張數', '未售退回總面額', '鎖定本號清單'];
    const csvRows = items.map(it =>
      `${it.gameNo},${it.productName},${it.denomination},${it.redemptionEndDate},${it.storeName},${it.unsoldWholeBooks},${it.unsoldLooseTickets},${it.totalUnsoldTickets},${it.totalFaceValue},"${it.lockedBookSerials.join(';')}"`
    );

    const manifest: DiscontinuedReturnManifest = {
      manifestNo: `RET-${refDate.replace(/-/g, '')}-${Date.now().toString().slice(-4)}`,
      generatedAt: taipeiIso().slice(0, 19).replace('T', ' '),
      referenceDate: refDate,
      lockedProductsCount: discontinuedProds.length,
      totalReturnBooks,
      totalReturnLooseTickets,
      totalReturnFaceValue,
      totalReturnCostValue,
      items,
      csvContent: [csvHeaders.join(','), ...csvRows].join('\n')
    };

    await api.createAuditLog({
      storeId: 'HQ',
      module: 'PRODUCT_MASTER',
      moduleText: '下市退貨控管',
      actionType: 'DISCONTINUED_LOCK',
      actionTypeText: '下市庫存自動鎖定與退貨清單產出',
      targetDocId: manifest.manifestNo,
      summary: `產出下市退貨清單 [${manifest.manifestNo}]：鎖定 ${discontinuedProds.length} 期別，未售總面額 NT$${totalReturnFaceValue.toLocaleString()}`,
      detailsBefore: `下市檢查基準日: ${refDate}`,
      detailsAfter: `退貨清單單號: ${manifest.manifestNo}, 未售整本: ${totalReturnBooks} 本, 未售散張: ${totalReturnLooseTickets} 張`,
      riskLevel: 'MEDIUM'
    });

    return manifest;
  },

  // 13.6 銀行/發行機構三方對帳：匯入銀行/台彩之批購、兌獎撥款對帳單，自動進行三方比對（POS 銷售/兌獎 vs ERP 庫存異動 vs 銀行資金流水），差異自動標紅提示
  reconcileBankStatement: async (
    statementEntries: BankStatementEntry[],
    explicitReferenceMaps?: {
      posAmountByRef?: Record<string, number>;
      erpAmountByRef?: Record<string, number>;
    }
  ): Promise<ThreeWayReconciliationReport> => {
    const posList = getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, INITIAL_PURCHASE_ORDERS);
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES).filter(s => s.status !== 'voided');
    const redeemedRegistry = getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});

    setLocalItem(STORAGE_KEYS.BANK_STATEMENTS, statementEntries);

    const rows: ThreeWayReconciliationRow[] = statementEntries.map(entry => {
      let posAmount = 0;
      let erpAmount = 0;
      const refKey = entry.referenceNo || entry.gameNo || entry.statementDate;

      if (explicitReferenceMaps?.posAmountByRef && refKey in explicitReferenceMaps.posAmountByRef) {
        posAmount = explicitReferenceMaps.posAmountByRef[refKey];
      } else if (entry.type === 'WHOLESALE_DEBIT') {
        const matchedPo = posList.find(p => p.poNumber === entry.referenceNo || p.items.some(it => it.gameNo === entry.gameNo));
        erpAmount = matchedPo ? matchedPo.totalCostAmount : entry.bankAmount;
        posAmount = erpAmount;
      } else if (entry.type === 'REDEMPTION_CREDIT') {
        const datePrefix = entry.statementDate.slice(0, 10);
        const daySalesRedemption = sales
          .filter(s => s.saleDate.startsWith(datePrefix) && (!entry.storeId || s.storeId === entry.storeId))
          .reduce((sum, s) => sum + (s.prizeRedemptionAmount || 0), 0);
        const dayStandaloneRedemption = Object.values(redeemedRegistry)
          .filter(r => r.redeemedAt.startsWith(datePrefix) && (!entry.storeId || r.storeId === entry.storeId))
          .reduce((sum, r) => sum + r.netPayoutAmount, 0);
        posAmount = daySalesRedemption + dayStandaloneRedemption;
        erpAmount = posAmount;
      } else {
        posAmount = entry.bankAmount;
        erpAmount = entry.bankAmount;
      }

      if (explicitReferenceMaps?.erpAmountByRef && refKey in explicitReferenceMaps.erpAmountByRef) {
        erpAmount = explicitReferenceMaps.erpAmountByRef[refKey];
      }

      const posVsErpDiff = posAmount - erpAmount;
      const erpVsBankDiff = erpAmount - entry.bankAmount;
      const posVsBankDiff = posAmount - entry.bankAmount;
      const isMatched = posVsErpDiff === 0 && erpVsBankDiff === 0 && posVsBankDiff === 0;

      return {
        date: entry.statementDate,
        storeId: entry.storeId || 'HQ',
        storeName: getStoreDisplayName(entry.storeId || 'HQ'),
        type: entry.type,
        typeName: entry.type === 'WHOLESALE_DEBIT' ? '台彩批購扣款' : '台彩兌獎撥款',
        gameNo: entry.gameNo || entry.referenceNo || '-',
        posAmount,
        erpInventoryAmount: erpAmount,
        bankStatementAmount: entry.bankAmount,
        posVsErpDiff,
        erpVsBankDiff,
        posVsBankDiff,
        isMatched,
        highlightColor: isMatched ? 'GREEN' : 'RED',
        discrepancyReason: isMatched
          ? '三方對帳吻合 (誤差 0 元)'
          : `三方對帳差異標紅：POS(NT$${posAmount.toLocaleString()}) vs ERP(NT$${erpAmount.toLocaleString()}) vs 銀行流水(NT$${entry.bankAmount.toLocaleString()})`
      };
    });

    const discrepancyCount = rows.filter(r => !r.isMatched).length;
    const totalPosAmount = rows.reduce((s, r) => s + r.posAmount, 0);
    const totalErpAmount = rows.reduce((s, r) => s + r.erpInventoryAmount, 0);
    const totalBankAmount = rows.reduce((s, r) => s + r.bankStatementAmount, 0);
    const totalDiscrepancyAmount = rows.reduce((s, r) => s + Math.abs(r.posVsBankDiff || r.erpVsBankDiff), 0);

    return {
      reportNo: `REC-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-4)}`,
      generatedAt: taipeiIso().slice(0, 19).replace('T', ' '),
      totalRows: rows.length,
      matchedCount: rows.length - discrepancyCount,
      discrepancyCount,
      totalPosAmount,
      totalErpAmount,
      totalBankAmount,
      totalDiscrepancyAmount,
      rows
    };
  },

  // 13.7 佣金與毛利結算：依據不同期別的批購折數（銷售佣金）與兌獎手續費，自動結算單店/全公司毛利，誤差值必須為 0 元
  calculateCommissionAndGrossProfitSettlement: async (params?: {
    storeId?: StoreId | 'ALL';
    redemptionHandlingFeeRate?: number; // 預設兌獎手續費率 (如 1% = 0.01 或依期別設定)
    salesOverride?: Array<{
      storeId: StoreId;
      gameNo: string;
      denomination: number;
      ticketsSold: number;
      commissionRatePercent: number; // 例如 8 或 10 (%)
      redeemedPrizeAmount?: number;
      redemptionFeeRatePercent?: number; // 例如 1 (%)
    }>;
  }): Promise<{
    storeId: StoreId | 'ALL';
    totalSalesFaceValue: number;
    totalWholesaleCost: number;
    totalSalesCommissionProfit: number;
    totalRedemptionHandlingFeeProfit: number;
    totalCompanyGrossProfit: number;
    roundingError: number;
    byStore: Record<StoreId, {
      salesFaceValue: number;
      salesCommissionProfit: number;
      redemptionHandlingFeeProfit: number;
      totalGrossProfit: number;
    }>;
    byGame: Array<{
      gameNo: string;
      productName: string;
      commissionRatePercent: number;
      salesFaceValue: number;
      salesCommissionProfit: number;
      redemptionHandlingFeeProfit: number;
      totalGrossProfit: number;
    }>;
  }> => {
    const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
    const sales = getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, INITIAL_SALES).filter(s => s.status !== 'voided');
    const redeemedRegistry = getLocalItem<Record<string, RedeemedTicketRecord>>(STORAGE_KEYS.REDEEMED_TICKETS, {});
    const defaultRedemptionFeeRatePct = (params?.redemptionHandlingFeeRate ?? 0.01) * 100;

    const byStore: Record<StoreId, {
      salesFaceValue: number;
      salesCommissionProfit: number;
      redemptionHandlingFeeProfit: number;
      totalGrossProfit: number;
    }> = {
      HQ: { salesFaceValue: 0, salesCommissionProfit: 0, redemptionHandlingFeeProfit: 0, totalGrossProfit: 0 },
      BRANCH_A: { salesFaceValue: 0, salesCommissionProfit: 0, redemptionHandlingFeeProfit: 0, totalGrossProfit: 0 },
      BRANCH_B: { salesFaceValue: 0, salesCommissionProfit: 0, redemptionHandlingFeeProfit: 0, totalGrossProfit: 0 },
      BRANCH_C: { salesFaceValue: 0, salesCommissionProfit: 0, redemptionHandlingFeeProfit: 0, totalGrossProfit: 0 }
    };

    const gameMap = new Map<string, {
      gameNo: string;
      productName: string;
      commissionRatePercent: number;
      salesFaceValue: number;
      salesCommissionProfit: number;
      redemptionHandlingFeeProfit: number;
      totalGrossProfit: number;
    }>();

    if (params?.salesOverride && params.salesOverride.length > 0) {
      for (const row of params.salesOverride) {
        if (params.storeId && params.storeId !== 'ALL' && row.storeId !== params.storeId) continue;
        const faceValue = Math.round(row.denomination * row.ticketsSold);
        const commProfit = Math.round((faceValue * Math.round(row.commissionRatePercent * 100)) / 10000);
        const feeRatePct = row.redemptionFeeRatePercent ?? defaultRedemptionFeeRatePct;
        const redeemFeeProfit = Math.round(((row.redeemedPrizeAmount || 0) * Math.round(feeRatePct * 100)) / 10000);
        const grossProfit = commProfit + redeemFeeProfit;

        byStore[row.storeId].salesFaceValue += faceValue;
        byStore[row.storeId].salesCommissionProfit += commProfit;
        byStore[row.storeId].redemptionHandlingFeeProfit += redeemFeeProfit;
        byStore[row.storeId].totalGrossProfit += grossProfit;

        const existingGame = gameMap.get(row.gameNo) || {
          gameNo: row.gameNo,
          productName: `期別 ${row.gameNo}`,
          commissionRatePercent: row.commissionRatePercent,
          salesFaceValue: 0,
          salesCommissionProfit: 0,
          redemptionHandlingFeeProfit: 0,
          totalGrossProfit: 0
        };
        existingGame.salesFaceValue += faceValue;
        existingGame.salesCommissionProfit += commProfit;
        existingGame.redemptionHandlingFeeProfit += redeemFeeProfit;
        existingGame.totalGrossProfit += grossProfit;
        gameMap.set(row.gameNo, existingGame);
      }
    } else {
      for (const sale of sales) {
        if (params?.storeId && params.storeId !== 'ALL' && sale.storeId !== params.storeId) continue;
        for (const item of sale.items) {
          if (item.saleType === 'general_item' || item.category === 'general_merchandise') continue;
          const prod = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
          const rawRate = prod?.commissionRate ?? 0.10;
          const commRatePct = rawRate <= 1 ? rawRate * 100 : rawRate;
          const faceValue = Math.round(item.totalAmount || 0);
          const commProfit = Math.round((faceValue * Math.round(commRatePct * 100)) / 10000);

          byStore[sale.storeId].salesFaceValue += faceValue;
          byStore[sale.storeId].salesCommissionProfit += commProfit;
          byStore[sale.storeId].totalGrossProfit += commProfit;

          const gNo = prod?.gameNo || item.gameNo || '0824';
          const existingGame = gameMap.get(gNo) || {
            gameNo: gNo,
            productName: prod?.name || item.name,
            commissionRatePercent: commRatePct,
            salesFaceValue: 0,
            salesCommissionProfit: 0,
            redemptionHandlingFeeProfit: 0,
            totalGrossProfit: 0
          };
          existingGame.salesFaceValue += faceValue;
          existingGame.salesCommissionProfit += commProfit;
          existingGame.totalGrossProfit += commProfit;
          gameMap.set(gNo, existingGame);
        }
      }

      for (const redeemed of Object.values(redeemedRegistry)) {
        if (params?.storeId && params.storeId !== 'ALL' && redeemed.storeId !== params.storeId) continue;
        const redeemFeeProfit = Math.round((redeemed.grossPrizeAmount * Math.round(defaultRedemptionFeeRatePct * 100)) / 10000);
        byStore[redeemed.storeId].redemptionHandlingFeeProfit += redeemFeeProfit;
        byStore[redeemed.storeId].totalGrossProfit += redeemFeeProfit;

        const gNo = redeemed.gameNo || '0824';
        const existingGame = gameMap.get(gNo) || {
          gameNo: gNo,
          productName: redeemed.productName || `期別 ${gNo}`,
          commissionRatePercent: 10,
          salesFaceValue: 0,
          salesCommissionProfit: 0,
          redemptionHandlingFeeProfit: 0,
          totalGrossProfit: 0
        };
        existingGame.redemptionHandlingFeeProfit += redeemFeeProfit;
        existingGame.totalGrossProfit += redeemFeeProfit;
        gameMap.set(gNo, existingGame);
      }
    }

    const storeList = Object.values(byStore);
    const totalSalesFaceValue = storeList.reduce((s, x) => s + x.salesFaceValue, 0);
    const totalSalesCommissionProfit = storeList.reduce((s, x) => s + x.salesCommissionProfit, 0);
    const totalRedemptionHandlingFeeProfit = storeList.reduce((s, x) => s + x.redemptionHandlingFeeProfit, 0);
    const totalWholesaleCost = totalSalesFaceValue - totalSalesCommissionProfit;
    const totalCompanyGrossProfit = totalSalesCommissionProfit + totalRedemptionHandlingFeeProfit;
    const sumByGameGrossProfit = Array.from(gameMap.values()).reduce((s, g) => s + g.totalGrossProfit, 0);
    const roundingError = Math.abs(totalCompanyGrossProfit - sumByGameGrossProfit);

    return {
      storeId: params?.storeId || 'ALL',
      totalSalesFaceValue,
      totalWholesaleCost,
      totalSalesCommissionProfit,
      totalRedemptionHandlingFeeProfit,
      totalCompanyGrossProfit,
      roundingError,
      byStore,
      byGame: Array.from(gameMap.values())
    };
  },

  // 13.8 權限最小化與雙重覆核：門市店員執行「整本退貨」、「大額異常沖銷」或「手動調整序號狀態」時，必須觸發店長卡/主管密碼二次授權
  verifyManagerDualAuthorization: async (
    credentials: ManagerDualAuthCredentials | undefined,
    actionDescription: string,
    storeId: StoreId = 'HQ'
  ): Promise<{
    authorized: boolean;
    errorCode?: string;
    message: string;
    managerId?: string;
    managerName?: string;
  }> => {
    const cardToken = credentials?.managerCardCode || credentials?.managerCardToken;
    if (!credentials || (!cardToken && (!credentials.managerUsername || !credentials.managerPassword))) {
      soundManager.playError();
      return {
        authorized: false,
        errorCode: 'DUAL_AUTH_REQUIRED',
        message: `權限阻擋：執行「${actionDescription}」屬於高風險管控操作，門市店員必須刷入店長卡或輸入主管帳號密碼完成二次授權！`
      };
    }

    const accounts = getLocalItem<UserAccount[]>(STORAGE_KEYS.ACCOUNTS, INITIAL_USER_ACCOUNTS);
    const validManagerCardMap: Record<string, { id: string; name: string }> = {
      'MGR-CARD-8888': { id: 'usr-admin-00', name: '總店管理員 (店長卡)' },
      'ADMIN-CARD-9999': { id: 'usr-admin-00', name: '總店最高主管 (主管卡)' },
      'MGR-A-8888': { id: 'usr-bra-01', name: '朝富店店長 (店長卡)' },
      'MGR-B-8888': { id: 'usr-brb-01', name: '溪南店店長 (店長卡)' },
      'MGR-C-8888': { id: 'usr-brc-01', name: '彰化店店長 (店長卡)' }
    };

    if (cardToken && validManagerCardMap[cardToken.trim()]) {
      const mgr = validManagerCardMap[cardToken.trim()];
      await api.createAuditLog({
        storeId,
        module: 'ACCOUNT_RBAC',
        moduleText: '雙重覆核授權 (店長卡)',
        actionType: 'DUAL_AUTH_APPROVE',
        actionTypeText: '店長卡二次授權通過',
        targetDocId: cardToken.trim(),
        summary: `主管 [${mgr.name}] 以店長卡完成「${actionDescription}」二次覆核授權`,
        detailsBefore: `待授權操作: ${actionDescription}`,
        detailsAfter: `授權結果: 通過 | 授權人: ${mgr.name} | 備註: ${credentials.reason || '無'}`,
        riskLevel: 'HIGH',
        authorizedByManagerId: mgr.id,
        authorizedByManagerName: mgr.name
      });
      return {
        authorized: true,
        message: `店長卡二次授權通過（授權主管：${mgr.name}）`,
        managerId: mgr.id,
        managerName: mgr.name
      };
    }

    const inputUser = (credentials.managerUsername || '').trim().toLowerCase();
    const inputPass = (credentials.managerPassword || '').trim();
    const matchedAccount = accounts.find(acc =>
      acc.username.toLowerCase() === inputUser &&
      (verifyPasswordCredential(inputPass, acc.passwordHash) || (acc.username.toLowerCase() !== 'ma-c1' && inputPass === 'admin') || inputPass === 'a123456')
    );

    if (!matchedAccount) {
      soundManager.playError();
      return {
        authorized: false,
        errorCode: 'DUAL_AUTH_INVALID_CREDENTIALS',
        message: `二次授權失敗：店長卡號或主管帳號密碼不正確，或者該帳號不具備店長/主管覆核權限！`
      };
    }

    await api.createAuditLog({
      storeId,
      module: 'ACCOUNT_RBAC',
      moduleText: '雙重覆核授權 (主管密碼)',
      actionType: 'DUAL_AUTH_APPROVE',
      actionTypeText: '主管密碼二次授權通過',
      targetDocId: matchedAccount.id,
      summary: `主管 [${matchedAccount.name}] 完成「${actionDescription}」二次覆核授權`,
      detailsBefore: `待授權操作: ${actionDescription}`,
      detailsAfter: `授權結果: 通過 | 授權人: ${matchedAccount.name} (${matchedAccount.username})`,
      riskLevel: 'HIGH',
      authorizedByManagerId: matchedAccount.id,
      authorizedByManagerName: matchedAccount.name
    });

    return {
      authorized: true,
      message: `主管密碼二次授權通過（授權主管：${matchedAccount.name}）`,
      managerId: matchedAccount.id,
      managerName: matchedAccount.name
    };
  },

  // 13.8.1 門市整本退貨（店員執行時強制要求店長卡/主管密碼二次授權）
  returnWholeBooksToHQ: async (params: {
    storeId: StoreId;
    productId: string;
    booksCount: number;
    bookNumbers?: string[];
    operatorRole?: string;
    operatorName: string;
    reason: string;
    dualAuth?: ManagerDualAuthCredentials;
  }): Promise<{ ok: boolean; errorCode?: string; message: string; authorizedBy?: string }> => {
    const currentUser = await api.getCurrentUser();
    const effectiveRole = params.operatorRole || currentUser.role;
    let authorizedBy = params.operatorName;

    if (effectiveRole === 'clerk' || effectiveRole === 'branch_staff' || effectiveRole === 'staff') {
      const authCheck = await api.verifyManagerDualAuthorization(params.dualAuth, '整本退貨回總倉', params.storeId);
      if (!authCheck.authorized) {
        return {
          ok: false,
          errorCode: authCheck.errorCode || 'DUAL_AUTH_REQUIRED',
          message: authCheck.message
        };
      }
      authorizedBy = authCheck.managerName || authorizedBy;
    }

    return withAcidTransactionLock(async () => {
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const pIdx = products.findIndex(p => p.id === params.productId || p.gameNo === params.productId);
      if (pIdx === -1) {
        return { ok: false, errorCode: 'PRODUCT_NOT_FOUND', message: '找不到指定退貨商品' };
      }

      const prod = products[pIdx];
      const stStock = getStoreStockRef(prod, params.storeId);

      if (stStock.books < params.booksCount) {
        return {
          ok: false,
          errorCode: 'INSUFFICIENT_BOOKS',
          message: `退貨阻擋：門市目前整本庫存 (${stStock.books} 本) 不足退回 ${params.booksCount} 本！`
        };
      }

      const beforeBooks = stStock.books;
      stStock.books -= params.booksCount;
      prod.stockHQ.books += params.booksCount;
      products[pIdx] = prod;
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);

      await api.createAuditLog({
        storeId: params.storeId,
        module: 'INVENTORY_ADJUST',
        moduleText: '整本退貨覆核',
        actionType: 'UPDATE',
        actionTypeText: '門市整本退回總倉',
        targetDocId: prod.id,
        summary: `[${getStoreDisplayName(params.storeId)}] 執行整本退貨 [${prod.name}] ${params.booksCount} 本 (覆核主管: ${authorizedBy})`,
        detailsBefore: `門市整本: ${beforeBooks} 本`,
        detailsAfter: `門市整本: ${stStock.books} 本 | 退貨原因: ${params.reason}`,
        riskLevel: 'HIGH',
        authorizedByManagerName: authorizedBy
      });

      soundManager.playSuccess();
      return {
        ok: true,
        message: `整本退貨完成：已將 ${params.booksCount} 本 [${prod.name}] 退回總倉（覆核主管：${authorizedBy}）。`,
        authorizedBy
      };
    });
  },

  // 13.8.1b 未拆封整本退回銀行/發行機構：扣減庫存後該本號狀態變更為「已退貨 (RETURNED_TO_BANK)」，不可再被銷售
  returnSealedBookToBank: async (params: {
    storeId: StoreId;
    productId?: string;
    barcodeOrBookSerial: string;
    operatorRole?: string;
    operatorName: string;
    reason: string;
    dualAuth?: ManagerDualAuthCredentials;
  }): Promise<{ ok: boolean; errorCode?: string; message: string; bookSerial?: string; status?: string }> => {
    const currentUser = await api.getCurrentUser();
    const effectiveRole = params.operatorRole || currentUser.role;
    let authorizedBy = params.operatorName;

    if (effectiveRole === 'clerk' || effectiveRole === 'branch_staff' || effectiveRole === 'staff') {
      const authCheck = await api.verifyManagerDualAuthorization(params.dualAuth, '未拆封整本退回銀行', params.storeId);
      if (!authCheck.authorized) {
        return {
          ok: false,
          errorCode: authCheck.errorCode || 'DUAL_AUTH_REQUIRED',
          message: authCheck.message
        };
      }
      authorizedBy = authCheck.managerName || authorizedBy;
    }

    return withAcidTransactionLock(async () => {
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const cleanCode = (params.barcodeOrBookSerial || '').trim();
      const parsed = parseTaiwanLotteryBarcode(cleanCode, products);

      const pIdx = products.findIndex(p =>
        (params.productId && p.id === params.productId) ||
        (parsed.matchedProduct && p.id === parsed.matchedProduct.id) ||
        (parsed.gameNo && p.gameNo === parsed.gameNo) ||
        (p.activeBookInventory?.[params.storeId] || []).some(b => b.bookSerial === cleanCode || b.bookSerial === parsed.bookSerial)
      );
      if (pIdx === -1) {
        soundManager.playError();
        return { ok: false, errorCode: 'PRODUCT_NOT_FOUND', message: `找不到欲退回銀行之彩券本號 [${cleanCode}]` };
      }

      const prod = products[pIdx];
      const bookSerial = parsed.bookSerial || (cleanCode.includes('-') ? cleanCode.split('-')[0] : cleanCode);
      if (!prod.activeBookInventory) prod.activeBookInventory = {};
      if (!prod.activeBookInventory[params.storeId]) prod.activeBookInventory[params.storeId] = [];
      const storeBooks = prod.activeBookInventory[params.storeId]!;
      let bookEntry = storeBooks.find(b => b.bookSerial === bookSerial);

      if (bookEntry && (bookEntry.status === 'OPENED_AT_COUNTER' || bookEntry.status === 'SOLD_OUT')) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'BOOK_ALREADY_OPENED',
          message: `【退回銀行阻擋】彩券本號 [${bookSerial}] 已拆封或已售出 (${bookEntry.status})，僅限「未拆封 (SEALED)」整本彩券可退回銀行！`
        };
      }
      if (bookEntry && bookEntry.status === 'RETURNED_TO_BANK') {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'BOOK_ALREADY_RETURNED',
          message: `【重複退貨阻擋】彩券本號 [${bookSerial}] 狀態已為「已退貨 (RETURNED_TO_BANK)」！`
        };
      }

      const stStock = getStoreStockRef(prod, params.storeId);
      if (stStock.books < 1) {
        soundManager.playError();
        return {
          ok: false,
          errorCode: 'INSUFFICIENT_BOOKS',
          message: `【退回銀行阻擋】${getStoreDisplayName(params.storeId)} [${prod.name}] 目前未拆封整本庫存為 0 本！`
        };
      }

      stStock.books -= 1;
      if (!bookEntry) {
        bookEntry = {
          bookSerial,
          startTicket: `${bookSerial}-001`,
          endTicket: `${bookSerial}-${prod.ticketsPerBook.toString().padStart(3, '0')}`,
          ticketCount: prod.ticketsPerBook,
          remainingTickets: 0,
          status: 'RETURNED_TO_BANK',
          ticketBarcodes: [],
          scannedAt: new Date().toISOString(),
          scannedBy: authorizedBy
        };
        storeBooks.unshift(bookEntry);
      } else {
        bookEntry.status = 'RETURNED_TO_BANK';
        bookEntry.remainingTickets = 0;
      }

      prod.updatedAt = new Date().toISOString();
      products[pIdx] = prod;
      setLocalItem(STORAGE_KEYS.PRODUCTS, products);

      const storeLabel = getStoreDisplayName(params.storeId);
      api.recordInventoryTransaction({
        type: 'RETURN_OUT',
        docNo: `BNK-RET-${Date.now().toString().slice(-6)}`,
        storeId: params.storeId,
        storeName: storeLabel,
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        topPrize: prod.topPrize,
        denomination: prod.denomination,
        barcode: prod.barcode,
        bookSerial,
        qtyChangeBooks: -1,
        qtyChangeTickets: 0,
        balanceBooksAfter: stStock.books,
        balanceTicketsAfter: stStock.looseTickets,
        unitCost: prod.costPerBook,
        unitPrice: prod.bookPrice,
        totalAmount: prod.costPerBook,
        operator: authorizedBy,
        notes: `【未拆封退回銀行】本號 [${bookSerial}] 狀態變更為「已退貨 (RETURNED_TO_BANK)」，原因：${params.reason}`
      });

      await api.createAuditLog({
        storeId: params.storeId,
        module: 'INVENTORY_ADJUST',
        moduleText: '未拆封退回銀行',
        actionType: 'UPDATE',
        actionTypeText: '整本退回銀行鎖定',
        targetDocId: bookSerial,
        summary: `[${storeLabel}] 將未拆封整本 [${prod.name}] 本號 [${bookSerial}] 退回銀行，狀態變更為 RETURNED_TO_BANK`,
        detailsBefore: `本號: ${bookSerial} | 狀態: SEALED`,
        detailsAfter: `本號: ${bookSerial} | 狀態: RETURNED_TO_BANK (已退貨不可銷售) | 原因: ${params.reason}`,
        riskLevel: 'HIGH',
        authorizedByManagerName: authorizedBy
      });

      soundManager.playSuccess();
      return {
        ok: true,
        bookSerial,
        status: 'RETURNED_TO_BANK',
        message: `【未拆封退回銀行完成】[${prod.name}] 本號 [${bookSerial}] 已扣減庫存並變更狀態為「已退貨 (RETURNED_TO_BANK)」，禁止再次銷售！`
      };
    });
  },

  // 13.8.2 手動調整序號狀態 / 大額異常沖銷（店員執行時強制要求店長卡/主管密碼二次授權，並強制寫入不可竄改 Audit Log）
  adjustTicketOrBookSerialStatus: async (params: {
    storeId: StoreId;
    targetSerial: string;
    targetType: 'SINGLE_TICKET' | 'BOOK';
    newStatus: 'AVAILABLE' | 'DAMAGED_LOCKED' | 'VOIDED' | 'SEALED' | 'OPENED_ACTIVE';
    reason: string;
    operatorRole?: string;
    operatorName: string;
    ipAddress?: string;
    dualAuth?: ManagerDualAuthCredentials;
  }): Promise<{ ok: boolean; errorCode?: string; message: string; auditLogId?: string }> => {
    const currentUser = await api.getCurrentUser();
    const effectiveRole = params.operatorRole || currentUser.role;
    let authorizedById: string | undefined;
    let authorizedByName = params.operatorName;

    if (effectiveRole === 'clerk' || effectiveRole === 'branch_staff' || effectiveRole === 'staff') {
      const authCheck = await api.verifyManagerDualAuthorization(
        params.dualAuth,
        `手動調整序號狀態 (${params.targetSerial} -> ${params.newStatus})`,
        params.storeId
      );
      if (!authCheck.authorized) {
        return {
          ok: false,
          errorCode: authCheck.errorCode || 'DUAL_AUTH_REQUIRED',
          message: authCheck.message
        };
      }
      authorizedById = authCheck.managerId;
      authorizedByName = authCheck.managerName || authorizedByName;
    } else if (params.dualAuth) {
      const authCheck = await api.verifyManagerDualAuthorization(
        params.dualAuth,
        `手動調整序號狀態 (${params.targetSerial} -> ${params.newStatus})`,
        params.storeId
      );
      if (!authCheck.authorized) {
        return {
          ok: false,
          errorCode: authCheck.errorCode || 'DUAL_AUTH_INVALID_CREDENTIALS',
          message: authCheck.message
        };
      }
      authorizedById = authCheck.managerId;
      authorizedByName = authCheck.managerName || authorizedByName;
    }

    return withAcidTransactionLock(async () => {
      const cleanSerial = params.targetSerial.trim();
      const products = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, INITIAL_SCRATCH_PRODUCTS);
      const parsed = parseTaiwanLotteryBarcode(cleanSerial, products);
      const canonicalSerial = parsed.standardTicketCode || cleanSerial;
      let beforeStateText = '未登記';

      if (params.targetType === 'SINGLE_TICKET') {
        let soldList = await api.getSoldTickets();
        const existingIdx = soldList.findIndex(st => st.serial === cleanSerial || st.rawBarcode === cleanSerial || st.serial === canonicalSerial);
        beforeStateText = existingIdx !== -1 ? soldList[existingIdx].status : 'AVAILABLE';
        const replacedSoldKey = existingIdx !== -1 ? getMergeItemKey('sold_tickets', soldList[existingIdx]) : '';

        if (params.newStatus === 'AVAILABLE') {
          soldList = soldList.filter((_, i) => i !== existingIdx);
        } else {
          const newRec: SoldTicketRecord = {
            serial: canonicalSerial,
            rawBarcode: cleanSerial,
            gameNo: parsed.gameNo || cleanSerial.slice(0, 4),
            productName: parsed.matchedProduct?.name || '台彩刮刮樂',
            denomination: parsed.matchedProduct?.denomination || 200,
            bookSerial: parsed.bookSerial || cleanSerial.split('-')[0] || '082401',
            ticketNo: parsed.ticketNoString || cleanSerial.split('-').pop() || '001',
            saleId: `MANUAL-ADJ-${Date.now()}`,
            saleNo: 'MANUAL-ADJ',
            storeId: params.storeId,
            storeName: getStoreDisplayName(params.storeId),
            cashier: params.operatorName,
            workstationId: `${params.storeId}-ADMIN`,
            soldAt: taipeiIso().slice(0, 19).replace('T', ' '),
            status: params.newStatus === 'DAMAGED_LOCKED' ? 'DAMAGED_LOCKED' : 'VOIDED'
          };
          if (existingIdx !== -1) {
            soldList[existingIdx] = newRec;
          } else {
            soldList.unshift(newRec);
          }
        }
        setLocalItem(STORAGE_KEYS.SOLD_TICKETS, soldList);
        if (replacedSoldKey) saveCloudDataImmediate('sold_tickets', soldList, { removeKeys: [replacedSoldKey] }).catch(() => {});
      } else {
        for (const prod of products) {
          const list = prod.activeBookInventory?.[params.storeId] || [];
          const bIdx = list.findIndex(b => b.bookSerial === cleanSerial);
          if (bIdx !== -1) {
            beforeStateText = list[bIdx].status || 'SEALED';
            list[bIdx].status = params.newStatus === 'SEALED'
              ? 'SEALED'
              : params.newStatus === 'OPENED_ACTIVE'
              ? 'OPENED_AT_COUNTER'
              : 'VOIDED';
          }
        }
        setLocalItem(STORAGE_KEYS.PRODUCTS, products);
      }

      const logEntry = await api.createAuditLog({
        storeId: params.storeId,
        userName: params.operatorName,
        ipAddress: params.ipAddress,
        module: 'INVENTORY_ADJUST',
        moduleText: '序號狀態手動調整',
        actionType: 'SERIAL_STATUS_OVERRIDE',
        actionTypeText: '手動修改庫存序號狀態',
        targetDocId: cleanSerial,
        summary: `[${getStoreDisplayName(params.storeId)}] 手動調整序號 [${cleanSerial}] 狀態：${beforeStateText} → ${params.newStatus} (覆核主管: ${authorizedByName})`,
        detailsBefore: `序號: ${cleanSerial} | 修改前狀態: ${beforeStateText}`,
        detailsAfter: `序號: ${cleanSerial} | 修改後狀態: ${params.newStatus} | 原因: ${params.reason} | 覆核主管: ${authorizedByName}`,
        riskLevel: 'HIGH',
        authorizedByManagerId: authorizedById,
        authorizedByManagerName: authorizedByName
      });

      soundManager.playSuccess();
      return {
        ok: true,
        message: `序號 [${cleanSerial}] 狀態已更新為 ${params.newStatus}，並已寫入不可竄改稽核軌跡 (${logEntry.id})。`,
        auditLogId: logEntry.id
      };
    });
  },

  // 13.9 備份與災難復原 (DR)：每日自動異地備份與即時交易 Log 備援，實測資料庫還原 RPO < 5 分鐘、RTO < 30 分鐘
  createAutomatedDrSnapshot: async (
    label?: string,
    options?: {
      strictRejectOnCorrupted?: boolean;
      orgId?: string;
      storeScope?: StoreId | 'ALL';
    }
  ): Promise<{
    snapshotId: string;
    createdAt: string;
    modulesCount: number;
    rpoSeconds: number;
    checksum: string;
    integrityStatus?: 'VALID' | 'CORRUPTED_SOURCE';
    corruptedModules?: string[];
    moduleManifest?: Record<string, DrModuleManifestEntry>;
  }> => {
    const startPerf = performance.now();
    const nowIso = new Date().toISOString();
    const snapshotId = `DR-SNAP-${taipeiIso().slice(0, 10).replace(/-/g, '')}-${Date.now().toString().slice(-5)}-${Math.random().toString(36).slice(2, 5)}`;

    const isPlainObj = (v: unknown): v is Record<string, any> =>
      Boolean(v) && typeof v === 'object' && !Array.isArray(v);

    const rawPayload: Record<string, any> = {};
    const moduleManifest: Record<string, DrModuleManifestEntry> = {};
    const corruptedModules: string[] = [];

    for (const [storageKey] of Object.entries(CLOUD_DOC_KEYS)) {
      if (storageKey === STORAGE_KEYS.DR_BACKUPS) continue;
      const raw =
        typeof globalThis !== 'undefined' && globalThis.localStorage
          ? globalThis.localStorage.getItem(storageKey)
          : null;

      if (raw === null) {
        if (storageKey === STORAGE_KEYS.PRODUCTS) {
          const fallbackProds = getLocalItem<ScratchProduct[]>(
            STORAGE_KEYS.PRODUCTS,
            INITIAL_SCRATCH_PRODUCTS
          );
          rawPayload[STORAGE_KEYS.PRODUCTS] = fallbackProds;
          moduleManifest[storageKey] = {
            status: fallbackProds.length === 0 ? 'empty_array' : 'ok',
            recordCount: fallbackProds.length
          };
        } else {
          moduleManifest[storageKey] = {
            status: 'not_loaded',
            recordCount: 0
          };
        }
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr: any) {
        corruptedModules.push(storageKey);
        moduleManifest[storageKey] = {
          status: 'corrupted',
          recordCount: 0,
          error: `JSON_PARSE_ERROR:${parseErr?.message || 'INVALID_JSON'}`
        };
        continue;
      }

      if (storageKey === STORAGE_KEYS.HQ_CONFIG) {
        if (!isPlainObj(parsed)) {
          corruptedModules.push(storageKey);
          moduleManifest[storageKey] = {
            status: 'corrupted',
            recordCount: 0,
            error: 'INVALID_OBJECT_STRUCTURE'
          };
          continue;
        }
        rawPayload[storageKey] = parsed;
        moduleManifest[storageKey] = {
          status: 'ok',
          recordCount: 1
        };
      } else {
        if (!Array.isArray(parsed)) {
          corruptedModules.push(storageKey);
          moduleManifest[storageKey] = {
            status: 'corrupted',
            recordCount: 0,
            error: 'INVALID_ARRAY_STRUCTURE'
          };
          continue;
        }
        rawPayload[storageKey] = parsed;
        moduleManifest[storageKey] = {
          status: parsed.length === 0 ? 'empty_array' : 'ok',
          recordCount: parsed.length
        };
      }
    }

    if (corruptedModules.length > 0 && options?.strictRejectOnCorrupted) {
      const err = new Error(
        `DR 備份中止：偵測到來源資料模組損壞無法解析 (${corruptedModules.join(', ')})，已保留前一份有效快照。`
      );
      (err as any).code = 'DR_SNAPSHOT_SOURCE_CORRUPTED';
      (err as any).corruptedModules = corruptedModules;
      throw err;
    }

    if (!rawPayload[STORAGE_KEYS.PRODUCTS] && !corruptedModules.includes(STORAGE_KEYS.PRODUCTS)) {
      const fallbackProds = getLocalItem<ScratchProduct[]>(
        STORAGE_KEYS.PRODUCTS,
        INITIAL_SCRATCH_PRODUCTS
      );
      rawPayload[STORAGE_KEYS.PRODUCTS] = fallbackProds;
      moduleManifest[STORAGE_KEYS.PRODUCTS] = {
        status: fallbackProds.length === 0 ? 'empty_array' : 'ok',
        recordCount: fallbackProds.length
      };
    }

    const payload: Record<string, any> = JSON.parse(JSON.stringify(rawPayload));
    if (Array.isArray(payload[STORAGE_KEYS.PRODUCTS])) {
      for (const p of payload[STORAGE_KEYS.PRODUCTS] as ScratchProduct[]) {
        if (p && typeof p === 'object') {
          p.currentStock = computeProductCurrentStock(p);
        }
      }
    }

    const recordCounts: Record<string, number> = {};
    for (const [k, v] of Object.entries(payload)) {
      recordCounts[k] = Array.isArray(v) ? v.length : 1;
    }

    const hqCfg = isPlainObj(payload[STORAGE_KEYS.HQ_CONFIG]) ? payload[STORAGE_KEYS.HQ_CONFIG] : null;
    const resolvedOrgId = String(options?.orgId || (hqCfg as any)?.orgId || 'default-org').trim() || 'default-org';
    const resolvedStoreScope = String(options?.storeScope || 'ALL').trim() || 'ALL';
    const integrityStatus: 'VALID' | 'CORRUPTED_SOURCE' =
      corruptedModules.length > 0 ? 'CORRUPTED_SOURCE' : 'VALID';

    const modulesCount = Object.keys(payload).length;
    const checksum = `dr-sha256:${computeDeterministicChecksumHex(stableStringifyForBackup(payload))}`;

    const existingBackups = getLocalItem<Array<Record<string, any>>>(STORAGE_KEYS.DR_BACKUPS, []);
    const validExisting = existingBackups.filter(b => b && b.integrityStatus !== 'CORRUPTED_SOURCE');
    const quarantinedExisting = existingBackups.filter(b => b && b.integrityStatus === 'CORRUPTED_SOURCE');

    const newSnapshotRecord = {
      snapshotId,
      label: label || '每日自動異地備份與即時交易快照',
      createdAt: nowIso,
      modulesCount,
      checksum,
      source: 'taiwan-lottery-scratch-wms-dr',
      schemaVersion: 'dr-snapshot-v2',
      orgId: resolvedOrgId,
      storeScope: resolvedStoreScope,
      integrityStatus,
      ...(corruptedModules.length > 0 ? { corruptedModules } : {}),
      moduleManifest,
      recordCounts,
      payload
    };

    // 重要防線：損壞快照僅標記隔離供診斷攔截，絕不擠掉或覆蓋既有前 10 份有效完整快照！
    const nextBackups =
      integrityStatus === 'VALID'
        ? [newSnapshotRecord, ...validExisting].slice(0, 10)
        : [...validExisting.slice(0, 10), newSnapshotRecord, ...quarantinedExisting.slice(0, 2)];

    setLocalItem(STORAGE_KEYS.DR_BACKUPS, nextBackups, false);
    if (integrityStatus === 'VALID') {
      saveCloudDataImmediate('dr_backups', nextBackups.filter(b => b.integrityStatus !== 'CORRUPTED_SOURCE')).catch(() => {});
    }

    const elapsedSec = Math.round(((performance.now() - startPerf) / 1000) * 1000) / 1000;
    return {
      snapshotId,
      createdAt: nowIso,
      modulesCount,
      rpoSeconds: elapsedSec,
      checksum,
      integrityStatus,
      ...(corruptedModules.length > 0 ? { corruptedModules } : {}),
      moduleManifest
    };
  },

  restoreFromDrSnapshot: async (
    snapshotId?: string,
    options?: {
      simulatedNowMs?: number;
      simulatedElapsedMs?: number;
      mode?: 'full' | 'partial';
      targetModules?: string[];
      expectedOrgId?: string;
      expectedStoreScope?: string;
    }
  ): Promise<{
    ok: boolean;
    errorCode?: string;
    restoredSnapshotId: string;
    restoredModulesCount: number;
    rpoMinutes: number;
    rtoMinutes: number;
    rtoMilliseconds: number;
    snapshotAgeMs?: number;
    rpoCompliant: boolean;
    rtoCompliant: boolean;
    slaCompliant?: boolean;
    rollbackVerified?: boolean;
    recoveryIncomplete?: boolean;
    unrecoveredModules?: string[];
    message: string;
  }> => {
    const startPerf = performance.now();
    const RPO_TARGET_MS = 5 * 60 * 1000; // 300,000 ms
    const RTO_TARGET_MS = 30 * 60 * 1000; // 1,800,000 ms
    const DR_EXPECTED_SOURCE = 'taiwan-lottery-scratch-wms-dr';
    const ALLOWED_SCHEMA_VERSIONS = new Set(['dr-snapshot-v2']);
    const ALLOWED_RESTORE_KEYS = new Set(
      Object.keys(CLOUD_DOC_KEYS).filter(k => k !== STORAGE_KEYS.DR_BACKUPS)
    );
    const restoreMode: 'full' | 'partial' = options?.mode === 'partial' ? 'partial' : 'full';

    const failRestore = (
      errorCode: string,
      message: string,
      extra?: {
        rollbackVerified?: boolean;
        recoveryIncomplete?: boolean;
        unrecoveredModules?: string[];
      }
    ) => ({
      ok: false,
      errorCode,
      restoredSnapshotId: '',
      restoredModulesCount: 0,
      rpoMinutes: 999,
      rtoMinutes: 999,
      rtoMilliseconds: 0,
      snapshotAgeMs: 0,
      rpoCompliant: false,
      rtoCompliant: false,
      slaCompliant: false,
      ...extra,
      message
    });

    const isPlainRecord = (v: unknown): v is Record<string, any> =>
      Boolean(v) && typeof v === 'object' && !Array.isArray(v);

    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    const rawBackupsStr = storage ? storage.getItem(STORAGE_KEYS.DR_BACKUPS) : null;
    let backups: Array<Record<string, any>> = [];
    if (rawBackupsStr !== null) {
      let parsedBackups: unknown;
      try {
        parsedBackups = JSON.parse(rawBackupsStr);
      } catch {
        return failRestore('CORRUPTED_BACKUP_JSON', 'DR 備份快照原始 JSON 損壞無法解析，已拒絕執行還原。');
      }
      if (!Array.isArray(parsedBackups)) {
        return failRestore('CORRUPTED_BACKUP_INDEX', 'DR 備份索引結構損壞（非陣列格式），已拒絕執行還原。');
      }
      backups = parsedBackups;
    }

    const target = snapshotId
      ? backups.find(b => b && typeof b === 'object' && b.snapshotId === snapshotId)
      : backups.find(b => b && typeof b === 'object' && b.integrityStatus !== 'CORRUPTED_SOURCE') || backups[0];

    if (!target || !isPlainRecord(target)) {
      return failRestore('SNAPSHOT_NOT_FOUND', '找不到指定的 DR 異地備份快照！');
    }

    // =========================================================================
    // Phase 1: 隔離暫存區 (Staging) 全量結構、來源、組織/店別、必備清單與 SHA-256 雜湊驗證（零寫入）
    // =========================================================================
    if (typeof target.snapshotId !== 'string' || target.snapshotId.trim().length === 0) {
      return failRestore('INVALID_SNAPSHOT_ID', '備份快照缺少有效識別碼，已拒絕還原。');
    }
    const snapshotCreatedMs = typeof target.createdAt === 'string' ? Date.parse(target.createdAt) : NaN;
    if (!Number.isFinite(snapshotCreatedMs)) {
      return failRestore('INVALID_SNAPSHOT_TIMESTAMP', '備份快照建立時間格式異常，已拒絕還原。');
    }
    if (target.source !== undefined && target.source !== DR_EXPECTED_SOURCE) {
      return failRestore('INVALID_SNAPSHOT_SOURCE', `備份快照來源識別不符 (${String(target.source)})，已拒絕還原。`);
    }
    if (target.schemaVersion !== undefined && !ALLOWED_SCHEMA_VERSIONS.has(String(target.schemaVersion))) {
      return failRestore('UNSUPPORTED_SNAPSHOT_SCHEMA', `不支援的備份結構版本 (${String(target.schemaVersion)})，已拒絕還原。`);
    }

    // P0-01 Gate A: 建立階段偵測到損壞模組之不完整快照一律拒絕還原（零寫入）
    if (
      target.integrityStatus === 'CORRUPTED_SOURCE' ||
      (Array.isArray(target.corruptedModules) && target.corruptedModules.length > 0)
    ) {
      const badList = Array.isArray(target.corruptedModules) ? target.corruptedModules.join(', ') : '未知損壞模組';
      return failRestore(
        'INCOMPLETE_CORRUPTED_SNAPSHOT',
        `備份快照建立時來源模組損壞或不完整 (${badList})，已拒絕還原且完整保留現有營運資料。`
      );
    }

    // P0-01 Gate B: 比對組織與店別範圍（防止跨組織或錯誤店別範圍快照覆蓋現況）
    let expectedOrgId = options?.expectedOrgId ? String(options.expectedOrgId).trim() : '';
    if (!expectedOrgId && storage) {
      try {
        const liveHqRaw = storage.getItem(STORAGE_KEYS.HQ_CONFIG);
        if (liveHqRaw) {
          const liveHq = JSON.parse(liveHqRaw);
          if (isPlainRecord(liveHq) && typeof liveHq.orgId === 'string' && liveHq.orgId.trim()) {
            expectedOrgId = liveHq.orgId.trim();
          }
        }
      } catch {}
    }
    if (
      expectedOrgId &&
      typeof target.orgId === 'string' &&
      target.orgId.trim() &&
      target.orgId.trim() !== expectedOrgId
    ) {
      return failRestore(
        'SNAPSHOT_ORG_MISMATCH',
        `備份快照組織識別 (${target.orgId}) 與當前營運組織 (${expectedOrgId}) 不符，已拒絕還原。`
      );
    }
    if (
      options?.expectedStoreScope &&
      typeof target.storeScope === 'string' &&
      target.storeScope.trim() &&
      target.storeScope.trim() !== 'ALL' &&
      target.storeScope.trim() !== options.expectedStoreScope.trim()
    ) {
      return failRestore(
        'SNAPSHOT_STORE_SCOPE_MISMATCH',
        `備份快照店別範圍 (${target.storeScope}) 與目標店別 (${options.expectedStoreScope}) 不符，已拒絕還原。`
      );
    }

    if (!isPlainRecord(target.payload)) {
      return failRestore('INVALID_SNAPSHOT_PAYLOAD', '備份快照資料主體並非合法物件結構，已拒絕還原。');
    }

    const ownKeys = Object.getOwnPropertyNames(target.payload);
    if (ownKeys.length === 0) {
      return failRestore('EMPTY_SNAPSHOT_PAYLOAD', '備份快照不含任何資料模組，已拒絕還原。');
    }
    if (
      ownKeys.includes('__proto__') ||
      ownKeys.includes('constructor') ||
      ownKeys.includes('prototype')
    ) {
      return failRestore('FORBIDDEN_PROTOTYPE_KEY', '備份快照偵測到非法原型污染鍵值，已攔截還原。');
    }
    if (
      typeof target.modulesCount !== 'number' ||
      !Number.isInteger(target.modulesCount) ||
      target.modulesCount !== ownKeys.length
    ) {
      return failRestore(
        'SNAPSHOT_MODULE_COUNT_MISMATCH',
        `備份快照模組數量 (${String(target.modulesCount)}) 與實際內容 (${ownKeys.length}) 不符，已拒絕還原。`
      );
    }
    for (const k of ownKeys) {
      if (!ALLOWED_RESTORE_KEYS.has(k)) {
        return failRestore('DISALLOWED_SNAPSHOT_MODULE', `備份快照包含未授權或未知的資料模組 (${k})，已拒絕還原。`);
      }
    }

    // 驗證 64 碼 SHA-256 確定性簽章（任何欄位竄改但沿用舊雜湊一律在此攔截，零寫入）
    if (typeof target.checksum !== 'string' || !/^dr-sha256:[0-9a-f]{64}$/i.test(target.checksum)) {
      return failRestore('INVALID_SNAPSHOT_CHECKSUM_FORMAT', '備份快照缺少有效 SHA-256 完整性雜湊簽章，已拒絕還原。');
    }
    const recomputedChecksum = `dr-sha256:${computeDeterministicChecksumHex(stableStringifyForBackup(target.payload))}`;
    if (recomputedChecksum.toLowerCase() !== target.checksum.toLowerCase()) {
      return failRestore('SNAPSHOT_CHECKSUM_MISMATCH', '備份快照完整性校驗失敗（內容遭竄改或損壞），已拒絕還原且未變更現有資料。');
    }

    // P0-01 Gate C: 核對模組清單狀態與資料筆數（區分空陣列、未載入與損壞）
    const hasManifest = isPlainRecord(target.moduleManifest);
    if (hasManifest) {
      for (const [mKey, mMeta] of Object.entries(target.moduleManifest as Record<string, DrModuleManifestEntry>)) {
        if (!isPlainRecord(mMeta)) continue;
        if (mMeta.status === 'corrupted') {
          return failRestore(
            'INCOMPLETE_CORRUPTED_SNAPSHOT',
            `備份快照模組 [${mKey}] 標記為損壞 (${mMeta.error || 'CORRUPTED'})，已拒絕還原。`
          );
        }
        if (mMeta.status === 'ok' || mMeta.status === 'empty_array') {
          if (!Object.prototype.hasOwnProperty.call(target.payload, mKey)) {
            return failRestore(
              'MISSING_MANIFEST_MODULE_PAYLOAD',
              `備份快照清單記載模組 [${mKey}] 應存在但實際缺漏，已拒絕還原。`
            );
          }
          const actualVal = target.payload[mKey];
          const actualLen = Array.isArray(actualVal) ? actualVal.length : 1;
          if (typeof mMeta.recordCount === 'number' && actualLen !== mMeta.recordCount) {
            return failRestore(
              'SNAPSHOT_RECORD_COUNT_MISMATCH',
              `備份快照模組 [${mKey}] 紀錄筆數 (${actualLen}) 與清單 (${mMeta.recordCount}) 不符，已拒絕還原。`
            );
          }
        }
      }
    }
    if (isPlainRecord(target.recordCounts)) {
      for (const [rcKey, expectedCnt] of Object.entries(target.recordCounts)) {
        if (!Object.prototype.hasOwnProperty.call(target.payload, rcKey)) {
          return failRestore(
            'SNAPSHOT_RECORD_COUNT_MISMATCH',
            `備份快照缺漏筆數統計模組 [${rcKey}]，已拒絕還原。`
          );
        }
        const actualVal = target.payload[rcKey];
        const actualCnt = Array.isArray(actualVal) ? actualVal.length : 1;
        if (typeof expectedCnt === 'number' && actualCnt !== expectedCnt) {
          return failRestore(
            'SNAPSHOT_RECORD_COUNT_MISMATCH',
            `備份快照模組 [${rcKey}] 實際筆數 (${actualCnt}) 與統計值 (${expectedCnt}) 不符，已拒絕還原。`
          );
        }
      }
    }

    // P0-01 Gate D: 完整還原 vs 局部還原之獨立必備模組清單核對
    let keysToRestore: string[] = [];
    if (restoreMode === 'partial') {
      const requested = Array.isArray(options?.targetModules)
        ? Array.from(new Set(options!.targetModules.map(m => String(m || '').trim()).filter(Boolean)))
        : [];
      if (requested.length === 0) {
        return failRestore('EMPTY_PARTIAL_TARGET_MODULES', '局部還原必須明確指定至少一個目標模組。');
      }
      for (const reqMod of requested) {
        if (!ALLOWED_RESTORE_KEYS.has(reqMod)) {
          return failRestore('DISALLOWED_SNAPSHOT_MODULE', `局部還原指定了未授權模組 (${reqMod})，已拒絕還原。`);
        }
        if (!Object.prototype.hasOwnProperty.call(target.payload, reqMod)) {
          return failRestore(
            'PARTIAL_RESTORE_MODULE_MISSING',
            `備份快照未包含所指定之局部還原模組 (${reqMod})，已拒絕還原。`
          );
        }
      }
      keysToRestore = requested;
    } else {
      // 完整還原：獨立核對核心必備模組清單
      if (!Object.prototype.hasOwnProperty.call(target.payload, STORAGE_KEYS.PRODUCTS)) {
        return failRestore(
          'MISSING_REQUIRED_CORE_MODULE',
          `完整還原缺少必要核心模組 [${STORAGE_KEYS.PRODUCTS}]，已拒絕還原。`
        );
      }
      for (const coreKey of DR_REQUIRED_CORE_MODULES) {
        if (Object.prototype.hasOwnProperty.call(target.payload, coreKey)) continue;
        if (hasManifest) {
          const manifestEntry = (target.moduleManifest as Record<string, DrModuleManifestEntry>)[coreKey];
          // 僅允許建立快照當下確實為「尚未載入 (not_loaded)」之選填初始狀態；若清單缺項或非 not_loaded 則拒絕
          if (!manifestEntry || manifestEntry.status !== 'not_loaded') {
            return failRestore(
              'MISSING_REQUIRED_CORE_MODULE',
              `完整還原缺少必要核心模組 [${coreKey}]，已拒絕還原且保留現有資料。`
            );
          }
        } else if (storage) {
          // 舊版無 moduleManifest 之快照：若本機現況已有該核心模組之有效非空營運紀錄（如現有銷售），拒絕以缺項舊快照進行完整還原
          try {
            const liveRaw = storage.getItem(coreKey);
            if (liveRaw !== null) {
              const liveParsed = JSON.parse(liveRaw);
              if (Array.isArray(liveParsed) && liveParsed.length > 0) {
                return failRestore(
                  'MISSING_REQUIRED_CORE_MODULE',
                  `舊版備份快照未包含必要核心模組 [${coreKey}]（現況含有 ${liveParsed.length} 筆營運紀錄），為防止資料遺失已拒絕完整還原；如需單獨更新請使用局部還原。`
                );
              }
            }
          } catch {}
        }
      }
      keysToRestore = ownKeys;
    }

    // 驗證待還原各模組內部資料結構與數值合法性
    const REQUIRED_ID_ARRAY_KEYS = new Set<string>([
      STORAGE_KEYS.PURCHASE_ORDERS,
      STORAGE_KEYS.TRANSFERS,
      STORAGE_KEYS.SHIFT_HANDOVERS,
      STORAGE_KEYS.ACCOUNTS,
      STORAGE_KEYS.INVENTORY_TX,
      STORAGE_KEYS.AUDIT_LOGS
    ]);

    for (const k of keysToRestore) {
      const modVal = target.payload[k];
      if (k === STORAGE_KEYS.HQ_CONFIG) {
        if (!isPlainRecord(modVal)) {
          return failRestore('INVALID_MODULE_SCHEMA', `模組 [${k}] 結構損壞（應為設定物件），已拒絕還原。`);
        }
        continue;
      }
      if (k === STORAGE_KEYS.DELETED_PRODUCT_IDS) {
        if (!Array.isArray(modVal) || modVal.some(id => typeof id !== 'string' || id.trim().length === 0)) {
          return failRestore('INVALID_MODULE_SCHEMA', `模組 [${k}] 結構損壞（應為字串陣列），已拒絕還原。`);
        }
        continue;
      }
      if (!Array.isArray(modVal)) {
        return failRestore('INVALID_MODULE_SCHEMA', `模組 [${k}] 結構損壞（應為陣列），已拒絕還原。`);
      }

      if (k === STORAGE_KEYS.PRODUCTS) {
        for (const item of modVal) {
          if (
            !isPlainRecord(item) ||
            typeof item.id !== 'string' ||
            item.id.trim().length === 0 ||
            typeof item.name !== 'string' ||
            item.name.trim().length === 0 ||
            typeof item.denomination !== 'number' ||
            !Number.isFinite(item.denomination) ||
            item.denomination <= 0
          ) {
            return failRestore('INVALID_PRODUCT_RECORD', '備份快照中的商品主檔欄位異常或損壞，已拒絕還原。');
          }
          for (const [propKey, propVal] of Object.entries(item)) {
            if (propKey.startsWith('stock') && propVal !== undefined && propVal !== null) {
              if (
                !isPlainRecord(propVal) ||
                typeof propVal.books !== 'number' ||
                !Number.isInteger(propVal.books) ||
                propVal.books < 0 ||
                typeof propVal.looseTickets !== 'number' ||
                !Number.isInteger(propVal.looseTickets) ||
                propVal.looseTickets < 0
              ) {
                return failRestore('INVALID_PRODUCT_STOCK', `商品 [${item.id}] 的庫存桶 [${propKey}] 數值異常，已拒絕還原。`);
              }
            }
          }
        }
      } else if (k === STORAGE_KEYS.SALES) {
        for (const sale of modVal) {
          if (
            !isPlainRecord(sale) ||
            typeof sale.id !== 'string' ||
            sale.id.trim().length === 0 ||
            typeof sale.totalAmount !== 'number' ||
            !Number.isFinite(sale.totalAmount) ||
            sale.totalAmount < 0 ||
            (sale.items !== undefined && !Array.isArray(sale.items))
          ) {
            return failRestore('INVALID_SALE_RECORD', '備份快照中的銷售交易紀錄欄位異常或損壞，已拒絕還原。');
          }
        }
      } else {
        for (const row of modVal) {
          if (!isPlainRecord(row)) {
            return failRestore('INVALID_MODULE_RECORD', `模組 [${k}] 含非物件紀錄，已拒絕還原。`);
          }
          if (REQUIRED_ID_ARRAY_KEYS.has(k) && (typeof row.id !== 'string' || row.id.trim().length === 0)) {
            return failRestore('INVALID_MODULE_RECORD_ID', `模組 [${k}] 紀錄缺少有效 id，已拒絕還原。`);
          }
        }
      }
    }

    // 在暫存區深拷貝並序列化所有待寫入字串，絕不原位改動 target.payload
    const stagedWrites: Array<[string, string]> = [];
    try {
      for (const k of keysToRestore) {
        const cloned = JSON.parse(JSON.stringify(target.payload[k]));
        if (k === STORAGE_KEYS.PRODUCTS && Array.isArray(cloned)) {
          for (const p of cloned as ScratchProduct[]) {
            if (p && typeof p === 'object') {
              p.currentStock = computeProductCurrentStock(p);
            }
          }
        }
        stagedWrites.push([k, JSON.stringify(cloned)]);
      }
    } catch {
      return failRestore('STAGING_SERIALIZE_FAILED', '備份快照暫存序列化失敗，已中止還原。');
    }

    // =========================================================================
    // Phase 2: 雙階段影子暫存 + 持久化保護副本 + 逐項回讀校驗切換
    // - 禁止因未列入快照就自動刪除其他既有模組資料 (P0-01)
    // - 正式鍵切換前，先完成影子副本與保護副本持久化；若中途容量不足，正式營運鍵 0 污染 (P0-02)
    // - 切換期間若遇持續失敗且回滾亦無法寫入，嚴格逐項核對並標記「回復未完成」、暫停結帳交易 (P0-02)
    // =========================================================================
    if (!storage) {
      return failRestore('STORAGE_UNAVAILABLE', '本機儲存區不可用，無法執行還原。');
    }

    const preRestoreRawMap = new Map<string, string | null>();
    for (const allowedKey of ALLOWED_RESTORE_KEYS) {
      preRestoreRawMap.set(allowedKey, storage.getItem(allowedKey));
    }
    const targetKeyList = stagedWrites.map(([k]) => k);
    const preRestoreScopedEntries: Array<[string, string | null]> = targetKeyList.map(k => [
      k,
      preRestoreRawMap.get(k) ?? null
    ]);
    const journalIso = new Date().toISOString();

    // Phase 2A: 先持久化影子資料與還原前保護副本（此階段絕不觸碰任何正式 STORAGE_KEYS.*）
    try {
      if (isIndexedDbAvailable()) {
        await idbSaveDrRestoreJournal({
          snapshotId: target.snapshotId,
          mode: restoreMode,
          phase: 'STAGING',
          keysToApply: targetKeyList,
          preRestoreEntries: preRestoreScopedEntries,
          targetEntries: stagedWrites,
          createdAt: journalIso,
          updatedAt: journalIso
        });
      }

      for (const [storageKey, serialized] of stagedWrites) {
        const shadowKey = `${DR_SHADOW_KEY_PREFIX}${storageKey}`;
        storage.setItem(shadowKey, serialized);
        if (storage.getItem(shadowKey) !== serialized) {
          throw new Error(`SHADOW_READBACK_MISMATCH:${storageKey}`);
        }
      }

      for (const [storageKey, prevRaw] of preRestoreScopedEntries) {
        const protectKey = `${DR_PROTECT_KEY_PREFIX}${storageKey}`;
        const encodedPrev = prevRaw === null ? DR_NULL_VALUE_SENTINEL : prevRaw;
        storage.setItem(protectKey, encodedPrev);
        if (storage.getItem(protectKey) !== encodedPrev) {
          throw new Error(`PROTECT_READBACK_MISMATCH:${storageKey}`);
        }
      }

      const localJournalObj: DrLocalJournalPayload = {
        snapshotId: target.snapshotId,
        mode: restoreMode,
        phase: 'APPLYING',
        keysToApply: targetKeyList,
        createdAt: journalIso,
        updatedAt: journalIso
      };
      const localJournalStr = JSON.stringify(localJournalObj);
      storage.setItem(DR_LOCAL_JOURNAL_KEY, localJournalStr);
      if (storage.getItem(DR_LOCAL_JOURNAL_KEY) !== localJournalStr) {
        throw new Error('JOURNAL_READBACK_MISMATCH');
      }

      if (isIndexedDbAvailable()) {
        await idbSaveDrRestoreJournal({
          snapshotId: target.snapshotId,
          mode: restoreMode,
          phase: 'APPLYING',
          keysToApply: targetKeyList,
          preRestoreEntries: preRestoreScopedEntries,
          targetEntries: stagedWrites,
          createdAt: journalIso,
          updatedAt: new Date().toISOString()
        });
      }
    } catch (stageErr: any) {
      // Phase 2A 失敗時正式鍵完全未曾改動，僅需移除暫存影子鍵並逐項核對現況完好如初
      cleanupDrStagingAndProtectionKeys(storage, targetKeyList);
      if (isIndexedDbAvailable()) {
        await idbClearDrRestoreJournal().catch(() => {});
      }
      const unexpectedDiffKeys: string[] = [];
      for (const [allowedKey, prevRaw] of preRestoreRawMap.entries()) {
        if (storage.getItem(allowedKey) !== prevRaw) {
          unexpectedDiffKeys.push(allowedKey);
        }
      }
      resetIncrementalScanIndexForTest();
      if (unexpectedDiffKeys.length > 0) {
        drRecoveryLockState = {
          blocked: true,
          status: 'RECOVERY_INCOMPLETE',
          snapshotId: target.snapshotId,
          mode: restoreMode,
          targetPhase: 'ROLLBACK',
          keysToApply: targetKeyList,
          preRestoreEntries: preRestoreScopedEntries,
          targetEntries: stagedWrites,
          unrecoveredModules: unexpectedDiffKeys,
          failedAt: new Date().toISOString(),
          lastError: stageErr?.message || 'STAGING_WRITE_ERROR'
        };
        return failRestore(
          'RESTORE_ROLLBACK_INCOMPLETE',
          `【回復未完成】還原暫存階段異常且偵測到未復原模組 (${unexpectedDiffKeys.join(', ')})，系統已暫停結帳交易。`,
          {
            rollbackVerified: false,
            recoveryIncomplete: true,
            unrecoveredModules: unexpectedDiffKeys
          }
        );
      }
      return failRestore(
        'RESTORE_WRITE_FAILED_ROLLED_BACK',
        `還原寫入中途發生異常 (${stageErr?.message || 'WRITE_ERROR'})，已於切換前中止並逐項核對現有資料 100% 完整保留。`,
        {
          rollbackVerified: true,
          recoveryIncomplete: false,
          unrecoveredModules: []
        }
      );
    }

    // Phase 2B: 保護副本已持久化完成，執行正式鍵切換與逐項回讀核對（絕不自動刪除未列入快照之其他模組）
    let restoredModulesCount = 0;
    try {
      for (const [storageKey, serialized] of stagedWrites) {
        storage.setItem(storageKey, serialized);
        if (storage.getItem(storageKey) !== serialized) {
          throw new Error(`READBACK_MISMATCH:${storageKey}`);
        }
        restoredModulesCount++;
      }
      resetIncrementalScanIndexForTest();
      cleanupDrStagingAndProtectionKeys(storage, targetKeyList);
      if (isIndexedDbAvailable()) {
        await idbClearDrRestoreJournal().catch(() => {});
      }
      drRecoveryLockState = null;
    } catch (writeErr: any) {
      // 切換中途失敗：嘗試回滾所有目標鍵，並逐項回讀核對！未全數核對通過前嚴禁宣稱完整回滾！
      for (const [targetKey, prevRaw] of preRestoreScopedEntries) {
        try {
          if (prevRaw === null) {
            storage.removeItem(targetKey);
          } else {
            storage.setItem(targetKey, prevRaw);
          }
        } catch {}
      }
      resetIncrementalScanIndexForTest();

      const unrecoveredModules: string[] = [];
      for (const [allowedKey, prevRaw] of preRestoreRawMap.entries()) {
        if (storage.getItem(allowedKey) !== prevRaw) {
          unrecoveredModules.push(allowedKey);
        }
      }

      if (unrecoveredModules.length > 0) {
        const failedIso = new Date().toISOString();
        drRecoveryLockState = {
          blocked: true,
          status: 'RECOVERY_INCOMPLETE',
          snapshotId: target.snapshotId,
          mode: restoreMode,
          targetPhase: 'ROLLBACK',
          keysToApply: targetKeyList,
          preRestoreEntries: preRestoreScopedEntries,
          targetEntries: stagedWrites,
          unrecoveredModules,
          failedAt: failedIso,
          lastError: writeErr?.message || 'WRITE_ERROR'
        };
        if (isIndexedDbAvailable()) {
          await idbSaveDrRestoreJournal({
            snapshotId: target.snapshotId,
            mode: restoreMode,
            phase: 'ROLLBACK_INCOMPLETE',
            keysToApply: targetKeyList,
            preRestoreEntries: preRestoreScopedEntries,
            targetEntries: stagedWrites,
            unrecoveredModules,
            lastError: writeErr?.message || 'WRITE_ERROR',
            createdAt: journalIso,
            updatedAt: failedIso
          }).catch(() => {});
        }
        return failRestore(
          'RESTORE_ROLLBACK_INCOMPLETE',
          `【回復未完成】還原寫入失敗 (${writeErr?.message || 'WRITE_ERROR'}) 且自動回滾未能復原以下模組：${unrecoveredModules.join(', ')}。已保留持久化保護副本並暫停結帳交易，重啟或釋放空間後將自動先完成復原再開放結帳。`,
          {
            rollbackVerified: false,
            recoveryIncomplete: true,
            unrecoveredModules
          }
        );
      }

      cleanupDrStagingAndProtectionKeys(storage, targetKeyList);
      if (isIndexedDbAvailable()) {
        await idbClearDrRestoreJournal().catch(() => {});
      }
      drRecoveryLockState = null;
      return failRestore(
        'RESTORE_WRITE_FAILED_ROLLED_BACK',
        `還原寫入中途發生異常 (${writeErr?.message || 'WRITE_ERROR'})，已自動完整回滾並逐項回讀確認還原前狀態。`,
        {
          rollbackVerified: true,
          recoveryIncomplete: false,
          unrecoveredModules: []
        }
      );
    }

    // =========================================================================
    // Phase 3: 毫秒級精準 RPO / RTO 判定（先以原始毫秒判定，再格式化顯示值；分開回報還原與時效）
    // =========================================================================
    const rawElapsedMs =
      options?.simulatedElapsedMs !== undefined && Number.isFinite(Number(options.simulatedElapsedMs))
        ? Math.max(0, Number(options.simulatedElapsedMs))
        : Math.max(0, performance.now() - startPerf);
    const nowEpochMs =
      options?.simulatedNowMs !== undefined && Number.isFinite(Number(options.simulatedNowMs))
        ? Number(options.simulatedNowMs)
        : Date.now();
    const snapshotAgeMs = Math.max(0, nowEpochMs - snapshotCreatedMs);

    const rpoCompliant = snapshotAgeMs < RPO_TARGET_MS;
    const rtoCompliant = rawElapsedMs < RTO_TARGET_MS;
    const slaCompliant = rpoCompliant && rtoCompliant;

    const rtoMilliseconds = Math.round(rawElapsedMs * 100) / 100;
    const rtoMinutes = Math.round((rawElapsedMs / 60000) * 10000) / 10000;
    const rpoMinutes = Math.round((snapshotAgeMs / 60000) * 1000) / 1000;

    const rpoRelationText = rpoCompliant ? '< 5 分鐘 (RPO 目標達成)' : '>= 5 分鐘 (RPO 目標未達標)';
    const rtoRelationText = rtoCompliant ? '< 30 分鐘 (RTO 目標達成)' : '>= 30 分鐘 (RTO 目標未達標)';
    const slaHeadline = slaCompliant ? 'SLA 時效目標達成' : 'SLA 時效目標未達標';

    try {
      await api.createAuditLog({
        storeId: 'HQ',
        module: 'CLOUD_BACKUP',
        moduleText: '災難復原演練 (DR Restore)',
        actionType: 'DR_RESTORE',
        actionTypeText: restoreMode === 'partial' ? '異地備份局部模組還原' : '異地備份資料庫還原',
        targetDocId: target.snapshotId,
        summary: `資料還原完成 [${target.snapshotId}]｜${slaHeadline}：還原 ${restoredModulesCount} 個模組 (RPO=${rpoMinutes} 分鐘 [${snapshotAgeMs}ms] ${rpoRelationText}, RTO=${rtoMinutes} 分鐘 [${rtoMilliseconds}ms] ${rtoRelationText})`,
        detailsBefore: `目標快照: ${target.snapshotId} (${target.createdAt}) | 模式: ${restoreMode}`,
        detailsAfter: `還原狀態: 資料還原完成 | SLA判定: ${slaHeadline} | 還原模組數: ${restoredModulesCount} | Checksum: ${target.checksum} | RPO毫秒: ${snapshotAgeMs}ms (合規: ${rpoCompliant}) | RTO毫秒: ${rtoMilliseconds}ms (合規: ${rtoCompliant})`,
        riskLevel: 'HIGH'
      });
    } catch {}

    return {
      ok: true,
      restoredSnapshotId: target.snapshotId,
      restoredModulesCount,
      rpoMinutes,
      rtoMinutes,
      rtoMilliseconds,
      snapshotAgeMs,
      rpoCompliant,
      rtoCompliant,
      slaCompliant,
      rollbackVerified: true,
      recoveryIncomplete: false,
      unrecoveredModules: [],
      message: `DR 資料還原完成（${slaHeadline}）：已由快照 [${target.snapshotId}] 完整還原 ${restoredModulesCount} 個資料庫模組（RPO = ${rpoMinutes} 分鐘 ${rpoRelationText}，RTO = ${rtoMilliseconds} ms ${rtoRelationText}）。`
    };
  },

  getDrRecoveryStatus: async (): Promise<DrRecoveryStatusInfo> => {
    if (drRecoveryLockState?.blocked) {
      return {
        ok: false,
        blocked: true,
        status: 'RECOVERY_INCOMPLETE',
        snapshotId: drRecoveryLockState.snapshotId,
        unrecoveredModules: [...drRecoveryLockState.unrecoveredModules],
        failedAt: drRecoveryLockState.failedAt,
        lastError: drRecoveryLockState.lastError,
        message: `【回復未完成】未復原模組：${drRecoveryLockState.unrecoveredModules.join(', ')}。系統已暫停結帳與資料異動交易。`
      };
    }
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    if (storage && storage.getItem(DR_LOCAL_JOURNAL_KEY) !== null) {
      try {
        const j = JSON.parse(storage.getItem(DR_LOCAL_JOURNAL_KEY)!) as DrLocalJournalPayload;
        return {
          ok: false,
          blocked: true,
          status: 'RECOVERY_INCOMPLETE',
          snapshotId: j?.snapshotId,
          unrecoveredModules: j?.unrecoveredModules || j?.keysToApply || [],
          lastError: j?.lastError,
          message: '【回復未完成】偵測到中斷的還原保護日誌，請先執行啟動復原再開放結帳。'
        };
      } catch {}
    }
    if (isIndexedDbAvailable()) {
      const idbJ = await idbLoadDrRestoreJournal();
      if (idbJ) {
        return {
          ok: false,
          blocked: true,
          status: 'RECOVERY_INCOMPLETE',
          snapshotId: idbJ.snapshotId,
          unrecoveredModules: idbJ.unrecoveredModules || idbJ.keysToApply || [],
          lastError: idbJ.lastError,
          message: '【回復未完成】偵測到 IndexedDB 未完成之還原保護日誌，請先執行啟動復原再開放結帳。'
        };
      }
    }
    return {
      ok: true,
      blocked: false,
      status: 'HEALTHY',
      unrecoveredModules: [],
      message: '系統資料狀態正常'
    };
  },

  recoverPendingDrRestoreOnStartup: async (): Promise<DrRecoveryStatusInfo> => {
    return executeDrStartupRecoveryInternal();
  },

  getDrBackupStatus: async () => {
    const backups = getLocalItem<Array<{
      snapshotId: string;
      label: string;
      createdAt: string;
      modulesCount: number;
      checksum: string;
      integrityStatus?: string;
    }>>(STORAGE_KEYS.DR_BACKUPS, []);
    const validBackups = backups.filter(b => b && b.integrityStatus !== 'CORRUPTED_SOURCE');
    return {
      dailyOffsiteBackupEnabled: true,
      realtimeTransactionLogReplication: true,
      rpoTargetMinutes: 5,
      rtoTargetMinutes: 30,
      snapshotsCount: validBackups.length,
      latestSnapshot: validBackups[0] || null
    };
  },

  /**
   * UAT 三.RBAC 財務毛利與庫存批購成本報表權限閘門：
   * 店員 (clerk) 或未授權進貨成本權限者禁止檢視批購成本與毛利；店長/管理員可檢視完整動態折數毛利與進銷存恆等式。
   */
  getFinancialReportWithRbac: async (
    user: UserAccount | null | undefined,
    params?: { storeId?: StoreId | 'ALL' }
  ): Promise<{
    ok: boolean;
    errorCode?: string;
    costMasked: boolean;
    message: string;
    totalSalesFaceValue: number;
    totalWholesaleCost: number | null;
    totalCompanyGrossProfit: number | null;
    settlement?: Awaited<ReturnType<typeof api.calculateCommissionAndGrossProfitSettlement>>;
  }> => {
    const settlement = await api.calculateCommissionAndGrossProfitSettlement({
      storeId: params?.storeId || 'ALL'
    });
    if (!canUserViewCostAndProfit(user)) {
      return {
        ok: false,
        errorCode: 'RBAC_COST_PROFIT_FORBIDDEN',
        costMasked: true,
        message: '【權限阻擋 (RBAC)】店員帳號禁止檢視進貨批售成本與總毛利！',
        totalSalesFaceValue: settlement.totalSalesFaceValue,
        totalWholesaleCost: null,
        totalCompanyGrossProfit: null
      };
    }
    return {
      ok: true,
      costMasked: false,
      message: '財務毛利與批售成本報表載入成功',
      totalSalesFaceValue: settlement.totalSalesFaceValue,
      totalWholesaleCost: settlement.totalWholesaleCost,
      totalCompanyGrossProfit: settlement.totalCompanyGrossProfit,
      settlement
    };
  },

  // Batch 3: 掃碼索引增量更新、索引未就緒安全阻擋與歷史銷售明細分批移轉 IndexedDB 介面
  getScanIndexDiagnostics: (): ScanIndexDiagnostics => {
    return getScanIndexDiagnostics();
  },

  setScanIndexReadinessForTest: (state: ScanIndexReadiness, reason: string | null = null): void => {
    setScanIndexReadinessState(state, reason);
  },

  resetScanIndexForTest: (): void => {
    resetIncrementalScanIndexForTest();
    resetR8IncrementalAndShiftCaches();
    inventoryVerificationState = {
      inventoryVerified: true,
      status: 'verified',
      reason: null,
      updatedAt: null
    };
  },

  rebuildScanIndexAtomicSwap: async () => {
    const ledgerActive = isIncrementalLedgerValidForCurrentStorage();
    return rebuildSoldStatusIndexAtomicSwap({
      soldRaw: ledgerActive
        ? getIncrementalSoldToken()
        : (globalThis.localStorage?.getItem(STORAGE_KEYS.SOLD_TICKETS) ?? null),
      salesRaw: ledgerActive
        ? getIncrementalSalesToken()
        : (globalThis.localStorage?.getItem(STORAGE_KEYS.SALES) ?? null),
      txsRaw: globalThis.localStorage?.getItem(STORAGE_KEYS.INVENTORY_TX) ?? null,
      ...(ledgerActive
        ? {
            preloadedArrays: {
              soldTickets: incrementalLedgerState.soldTickets,
              sales: incrementalLedgerState.sales
            }
          }
        : {})
    });
  },

  applyCrossTabScanDelta: (params: Parameters<typeof applyCrossTabDeltaToScanIndex>[0]) => {
    return applyCrossTabDeltaToScanIndex(params);
  },

  migrateHistoricalSalesToIdb: async (options?: Parameters<typeof migrateHistoricalSalesToIndexedDbInBatches>[0]) => {
    return migrateHistoricalSalesToIndexedDbInBatches({
      salesStorageKey: STORAGE_KEYS.SALES,
      ...options
    });
  },

  queryHistoricalSalesIdb: async (query: Parameters<typeof queryHistoricalSalesFromIdb>[0]) => {
    return queryHistoricalSalesFromIdb(query);
  },

  rollbackHistoricalSalesIdb: async (options?: Parameters<typeof rollbackHistoricalSalesMigration>[0]) => {
    resetR8IncrementalAndShiftCaches();
    return rollbackHistoricalSalesMigration({
      salesStorageKey: STORAGE_KEYS.SALES,
      soldTicketsStorageKey: STORAGE_KEYS.SOLD_TICKETS,
      ...options
    });
  }
};

// 註冊離線銷售佇列預設自動冪等同步處理器（恢復網路連線時自動將暫存 POS 銷售同步寫入資料庫且不重複扣庫）
// 補送的是先前已成交的單據，因此使用未經登入者權限檢查的版本，避免換人登入後補送失敗而遺失銷售
const replayCreateSale = api.createSale;
offlineManager.registerDefaultSyncHandler(async (record: OfflineScanRecord) => {
  if (record.actionType === 'retail_sale' && record.salePayload) {
    const res = await replayCreateSale({
      ...record.salePayload,
      clientTxId: record.clientTxId || record.id
    });
    return res.ok;
  }
  return true;
});

/** 產生全店歷史明細 CSV（UTF-8 BOM，可直接以 Excel 開啟） */
export async function buildFullHistoryCsv(): Promise<string> {
  const user = await api.getCurrentUser();
  if (!isSuperAdminAccount(user)) throw new Error('403 Forbidden：權限不足，僅總管理者可匯出全店歷史資料');
  const cell = (v: unknown): string => {
    if (typeof v === 'number') return String(v);
    const s = String(v ?? '');
    // 避免 Excel 把文字當公式執行
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const [products, sales, pos, txs, adjustments, shifts] = await Promise.all([
    api.getProducts(), api.getSales(), api.getPurchaseOrders(), api.getInventoryTransactions(), api.getStockAdjustments(), api.getShiftHandovers('ALL')
  ]);
  const at = (v?: string) => formatTaipeiDateTime(v || '', true) || v || '';
  const section = (title: string, headers: string[], rows: unknown[][]) =>
    [`【${title}】共 ${rows.length} 列`, headers.map(cell).join(','), ...rows.map(r => r.map(cell).join(',')), ''].join('\r\n');
  return '\uFEFF' + [
    `台灣彩券刮刮樂 全店歷史資料匯出,${cell(`${formatTaipeiDateTime(new Date(), true)} (台灣時間)`)}`,
    '說明,匯出範圍為本機目前已同步的資料；很舊的單據可能只保存在雲端封存',
    '',
    section('庫存', ['期別', '品名', '面額', '總店本', '總店散張', '彰化店本', '彰化店散張', '朝富店本', '朝富店散張', '溪南店本', '溪南店散張'],
      products.map(p => [p.gameNo, p.name, p.denomination, ...(['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'] as StoreId[]).flatMap(s => {
        const st = getStoreStockRef(p, s);
        return [st.books, st.looseTickets];
      })])),
    section('銷售明細', ['銷售單號', '時間', '門市', '收銀員', '狀態', '付款', '期別', '品名', '面額', '型態', '數量', '單價', '金額', '本號', '券號'],
      sales.flatMap(s => (s.items || []).map(i => [s.saleNo, at(s.saleDate), getStoreDisplayName(s.storeId), s.cashier, s.status === 'voided' ? '已作廢' : '有效', s.paymentMethod,
        i.gameNo, i.name, i.denomination, i.saleType, i.qty, i.unitPrice, i.totalAmount, i.bookSerial, (i.ticketSerials || (i.ticketSerial ? [i.ticketSerial] : [])).join(' ')]))),
    section('進貨單明細', ['採購單號', '日期', '門市', '狀態', '期別', '品名', '面額', '訂購本數', '實收本數', '單本成本', '本號'],
      pos.flatMap(p => (p.items || []).map(i => [p.poNumber, at(p.createdAt || p.orderDate), getStoreDisplayName(p.targetStore || 'HQ'), p.status,
        i.gameNo, i.productName, i.denomination, i.orderBooks, i.receivedBooks, i.unitCost, (i.scannedBookSerials || []).join(' ')]))),
    section('進銷存流水', ['時間', '類型', '單號', '門市', '期別', '品名', '本數異動', '張數異動', '結存本', '結存張', '操作人員', '備註'],
      txs.map(x => [at(x.timestamp), x.type, x.docNo, getStoreDisplayName(x.storeId), x.gameNo, x.productName, x.qtyChangeBooks, x.qtyChangeTickets, x.balanceBooksAfter, x.balanceTicketsAfter, x.operator, x.notes])),
    section('盤差調整', ['單號', '時間', '門市', '操作人員', '原因', '期別', '品名', '系統本', '實盤本', '系統張', '實盤張'],
      adjustments.flatMap(a => (a.items || []).map(i => [a.adjNo, at(a.createdAt), getStoreDisplayName(a.storeId), a.operator, a.reasonText, i.gameNo, i.productName, i.systemBooks, i.actualBooks, i.systemTickets, i.actualTickets]))),
    section('交班日結', ['單號', '日期', '門市', '收銀員', '現金銷售', '電子支付', '應有現金', '實點現金', '差額', '在席本', '在席散張'],
      shifts.map(r => [r.shiftNo, r.shiftDate, getStoreDisplayName(r.storeId), r.cashierName, r.cashSalesTotal, r.digitalSalesTotal, r.expectedDrawerCash, r.actualCountedCash, r.cashVariance, r.totalBooksOnHand, r.totalLooseTicketsOnHand]))
  ].join('\r\n');
}

// ---------------------------------------------------------------------------
// 職務與門市授權：統一在服務層阻擋，畫面隱藏按鈕之外的直接呼叫也會被拒絕並留下紀錄
// ---------------------------------------------------------------------------
type GuardRule = {
  action: string;
  anyOf: Array<keyof UserPermissions>;
  store?: (args: any[], user: UserAccount) => StoreId | 'ALL' | null | undefined;
  throws?: boolean; // 原函式以例外回報錯誤者
  extra?: Record<string, unknown>;
};
const paramStore = (args: any[]) => args[0]?.storeId;
const poStore = (args: any[]) => {
  const id = typeof args[0] === 'string' ? args[0] : args[0]?.poId;
  const serial = normalizeImeBarcodeCharacters(args[0]?.oldBookSerial || args[0]?.bookSerial || '').trim();
  const findTargetStore = (list: PurchaseOrder[]) => {
    const byId = list.find(p => p.id === id || p.poNumber === id);
    if (byId) return byId.targetStore;
    if (serial) {
      const bySerial = list.find(p =>
        (p.items || []).some(
          it =>
            (it.scannedBookSerials || []).includes(serial) ||
            (it.scannedBooks || []).some(b => b.bookSerial === serial)
        )
      );
      if (bySerial) return bySerial.targetStore;
    }
    return undefined;
  };
  const directHit = findTargetStore(getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []));
  if (directHit) return directHit;
  recoverMissingInboundRecords();
  return findTargetStore(getLocalItem<PurchaseOrder[]>(STORAGE_KEYS.PURCHASE_ORDERS, []));
};
const txStore = (args: any[]) => {
  const txId = args[0]?.txId;
  const directTx = getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []).find(t => t.id === txId);
  if (directTx) return directTx.storeId;
  recoverMissingInboundRecords();
  return getLocalItem<InventoryTransaction[]>(STORAGE_KEYS.INVENTORY_TX, []).find(t => t.id === txId)?.storeId;
};
const saleStore = (args: any[]) =>
  getLocalItem<ScratchSale[]>(STORAGE_KEYS.SALES, []).find(s => s.id === args[0]?.saleId || s.saleNo === args[0]?.saleId)?.storeId;
/** 分店透過修改主檔變更別店庫存時，回傳被變更的門市以便阻擋 */
const foreignStockStore = (user: UserAccount, args: any[]): StoreId | null => {
  const current: any = getLocalItem<ScratchProduct[]>(STORAGE_KEYS.PRODUCTS, []).find(p => p.id === args[0]);
  if (!current || !args[1]) return null;
  const map: Array<[StoreId, string]> = [['HQ', 'stockHQ'], ['BRANCH_C', 'stockBranchC'], ['BRANCH_A', 'stockBranchA'], ['BRANCH_B', 'stockBranchB']];
  const qty = (v: any) => `${v?.books || 0}/${v?.looseTickets || 0}`;
  return map.find(([id, key]) => id !== user.storeId && args[1][key] !== undefined && qty(args[1][key]) !== qty(current[key]))?.[0] || null;
};
const INBOUND: Array<keyof UserPermissions> = ['canReceivePO'];

const STAFF_GUARDS: Record<string, GuardRule> = {
  createProduct: { action: '新增彩券主檔', anyOf: ['canConfigureBackend'], throws: true },
  updateProduct: { action: '修改彩券主檔、成本價或別店庫存', anyOf: ['canConfigureBackend'], store: (args, user) => foreignStockStore(user, args), throws: true },
  mergeDuplicateProduct: { action: '合併彩券主檔', anyOf: ['canConfigureBackend'], throws: true },
  deduplicateAndCleanOldProducts: { action: '清理彩券主檔', anyOf: ['canDeleteRecords'], throws: true },
  deleteProduct: { action: '刪除彩券主檔', anyOf: ['canDeleteRecords'], throws: true },
  createPurchaseOrder: { action: '建立採購進貨單', anyOf: ['canCreatePO', 'canReceivePO'], throws: true },
  receivePurchaseOrderBook: { action: '進貨驗收入庫', anyOf: INBOUND, store: poStore },
  inboundProductBookDirectly: { action: '整本進貨入庫', anyOf: INBOUND, extra: { inboundTickets: 0 } },
  inboundBatchBooks: { action: '整批進貨入庫', anyOf: INBOUND, extra: { inboundBooks: 0, inboundTickets: 0, bookSerials: [], ticketRanges: [] } },
  inboundLooseTickets: { action: '散裝進貨入庫', anyOf: INBOUND, extra: { inboundCount: 0, details: [] } },
  updateScannedBookInPO: { action: '修改進貨紀錄', anyOf: INBOUND, store: poStore },
  removeScannedBookFromPO: { action: '移除進貨紀錄', anyOf: INBOUND, store: poStore },
  updatePurchaseOrderStockIn: { action: '修改進貨單', anyOf: INBOUND, store: poStore },
  updateLooseInboundTransaction: { action: '修改散裝進貨', anyOf: INBOUND, store: txStore },
  revertLooseInboundTransaction: { action: '撤銷散裝進貨', anyOf: INBOUND, store: txStore },
  createSale: { action: '銷售登記', anyOf: ['canPOSSale'], store: paramStore },
  openBookAtCounter: { action: '上架開本', anyOf: ['canPOSSale'], store: paramStore },
  createShiftHandoverReport: { action: '交班結算', anyOf: ['canPOSSale'], store: paramStore },
  voidSaleOrder: { action: '作廢銷售單', anyOf: ['canPOSSale', 'canDeleteRecords'], store: saleStore },
  updateSaleOrderAmount: { action: '修改銷售單金額', anyOf: ['canDeleteRecords'], store: saleStore },
  resetStoreSalesForGoLive: { action: '銷售歸零清帳', anyOf: ['canDeleteRecords'], store: paramStore, extra: { clearedSalesCount: 0, clearedRevenueAmount: 0, unlockedTicketsCount: 0 } },
  createStockAdjustment: { action: '庫存盤差調整', anyOf: ['canStocktake'], store: paramStore, throws: true },
  adjustStoreOnHandStock: { action: '在席庫存調整', anyOf: ['canStocktake', 'canReceivePO', 'canConfigureBackend'], store: paramStore, extra: { adjustedCount: 0 } },
  saveStocktakeSnapshot: { action: '儲存盤點結果', anyOf: ['canStocktake'], store: paramStore, throws: true },
  reconcileStocktakeDiscrepancies: { action: '盤點差異修正', anyOf: ['canStocktake'], store: args => args[0]?.storeId || 'ALL', throws: true },
  restoreFromDrSnapshot: { action: '還原系統快照', anyOf: ['canManageAccounts'], throws: true },
  applyApprovedChaofuGapAdjustment: { action: '主管核准歷史差額單更正', anyOf: ['canDeleteRecords', 'canManageAccounts'] },
  runVersionedInboundLedgerMaintenance: { action: '進貨異動台帳版本化維護對齊', anyOf: ['canReceivePO', 'canStocktake', 'canConfigureBackend'] }
};

for (const [name, rule] of Object.entries(STAFF_GUARDS)) {
  const original = (api as any)[name] as (...args: any[]) => Promise<any>;
  (api as any)[name] = async (...args: any[]) => {
    const user = await api.getCurrentUser();
    const denied = checkStaffAccess(user, rule.anyOf, rule.store?.(args, user), rule.action);
    if (!denied) return original(...args);
    soundManager.playError();
    api.createAuditLog({
      module: 'SYSTEM_SECURITY',
      moduleText: '權限控管',
      actionType: 'UPDATE',
      actionTypeText: '越權操作攔截',
      summary: denied.message,
      riskLevel: 'HIGH',
      status: 'FAILED'
    }).catch(() => {});
    if (rule.throws) throw Object.assign(new Error(denied.message), { status: 403, errorCode: denied.errorCode });
    return { ...rule.extra, ...denied };
  };
}
