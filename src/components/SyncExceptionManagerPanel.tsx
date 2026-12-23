import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CloudOff,
  Database,
  HardDrive,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Store,
  Wrench,
  XCircle,
  Check,
  FileWarning
} from 'lucide-react';
import { UserAccount } from '../types';
import {
  getSyncStatus,
  subscribeSyncStatus,
  getPendingAtomicSyncOps,
  getConflictedAtomicSyncOps,
  getFailedReplicaSyncTasks,
  reconcilePendingAtomicOps,
  retrySinglePendingAtomicOp,
  resolveConflictedAtomicSyncOp,
  retryFailedReplicaSyncTasks,
  checkLocalDurableStorageHealth,
  hydrateOfflineQueuesFromIndexedDb,
  getAtomicOpQueueKey,
  CloudStorageSyncInfo,
  DetailedSyncState,
  PendingAtomicSyncOp,
  ConflictedAtomicSyncOp
} from '../services/cloudSync';
import { PersistedReplicaFailure, StorageQuotaStatus } from '../services/offlineTxQueueDb';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { formatTaipeiDateTime, taipeiOffsetIso } from '../utils/taipeiTime';

interface SyncExceptionManagerPanelProps {
  currentUser: UserAccount;
  onSyncStateChanged?: () => Promise<void> | void;
}

const STORE_LABELS: Record<string, string> = {
  HQ: '總店 (HQ)',
  BRANCH_C: '彰化店 (BRANCH_C)',
  BRANCH_A: '朝富店 (BRANCH_A)',
  BRANCH_B: '溪南店 (BRANCH_B)'
};

const DETAILED_STATE_META: Record<
  DetailedSyncState,
  { label: string; className: string }
> = {
  confirmed_synced: {
    label: '已確認同步',
    className: 'bg-emerald-100 text-emerald-800 border-emerald-200'
  },
  syncing: {
    label: '同步處理中',
    className: 'bg-blue-100 text-blue-800 border-blue-200'
  },
  local_saved_pending: {
    label: '本機已保存，等待同步',
    className: 'bg-amber-100 text-amber-800 border-amber-200'
  },
  conflict_manual_review: {
    label: '交易衝突，等待人工核對',
    className: 'bg-rose-100 text-rose-800 border-rose-200'
  },
  cloud_confirmed_notify_pending: {
    label: '雲端成交已確認，推播待補',
    className: 'bg-indigo-100 text-indigo-800 border-indigo-200'
  },
  sync_failed: {
    label: '同步失敗',
    className: 'bg-red-100 text-red-800 border-red-200'
  },
  local_storage_failed: {
    label: '本機儲存失敗',
    className: 'bg-red-900 text-white border-red-950'
  }
};

export const SyncExceptionManagerPanel: React.FC<SyncExceptionManagerPanelProps> = ({
  currentUser,
  onSyncStateChanged
}) => {
  const [syncInfo, setSyncInfo] = useState<CloudStorageSyncInfo>(() => getSyncStatus());
  const [pendingOps, setPendingOps] = useState<PendingAtomicSyncOp[]>(() => getPendingAtomicSyncOps());
  const [conflictedOps, setConflictedOps] = useState<ConflictedAtomicSyncOp[]>(() => getConflictedAtomicSyncOps());
  const [failedReplicas, setFailedReplicas] = useState<PersistedReplicaFailure[]>(() => getFailedReplicaSyncTasks());
  const [storageHealth, setStorageHealth] = useState<(StorageQuotaStatus & { queueStorageFailed: boolean }) | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [busyOpId, setBusyOpId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Manual reconciliation modal state
  const [reconcileTarget, setReconcileTarget] = useState<ConflictedAtomicSyncOp | null>(null);
  const [reconcileOperator, setReconcileOperator] = useState<string>(currentUser.name || currentUser.username || '');
  const [reconcileReason, setReconcileReason] = useState<string>('');
  const [reconcileError, setReconcileError] = useState<string | null>(null);

  const refreshState = useCallback(async () => {
    await hydrateOfflineQueuesFromIndexedDb().catch(() => {});
    setSyncInfo(getSyncStatus());
    setPendingOps(getPendingAtomicSyncOps());
    setConflictedOps(getConflictedAtomicSyncOps());
    setFailedReplicas(getFailedReplicaSyncTasks());
    const health = await checkLocalDurableStorageHealth().catch(() => null);
    if (health) setStorageHealth(health);
  }, []);

  useEffect(() => {
    void refreshState();
    const unsub = subscribeSyncStatus((next) => {
      setSyncInfo(next);
      setPendingOps(getPendingAtomicSyncOps());
      setConflictedOps(getConflictedAtomicSyncOps());
      setFailedReplicas(getFailedReplicaSyncTasks());
    });
    return () => unsub();
  }, [refreshState]);

  const showToast = (text: string, type: 'success' | 'error' | 'info' = 'info') => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 5000);
  };

  const handleBatchRetryPending = async () => {
    setIsBusy(true);
    try {
      const res = await reconcilePendingAtomicOps({ onlyDue: false });
      await refreshState();
      if (onSyncStateChanged) await onSyncStateChanged();
      if (res.skippedDueToLock) {
        showToast('另一分頁或背景排程正在同步中，為避免重複提交已自動略過。', 'info');
      } else {
        soundManager.playSuccess();
        showToast(
          `補送完成：成功確認 ${res.confirmedIds.length} 筆、移入衝突 ${res.conflictedIds.length} 筆、仍待重試 ${res.remainingPendingIds.length} 筆。`,
          res.conflictedIds.length > 0 ? 'error' : 'success'
        );
      }
    } catch (err: any) {
      soundManager.playError();
      showToast(`重新同步失敗：${err?.message || String(err)}`, 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRetrySingleOp = async (op: PendingAtomicSyncOp) => {
    const qKey = getAtomicOpQueueKey(op);
    setBusyOpId(qKey);
    try {
      const res = await retrySinglePendingAtomicOp(qKey, {
        orgId: op.orgId,
        storeId: op.storeId
      });
      await refreshState();
      if (onSyncStateChanged) await onSyncStateChanged();
      if (res.ok) {
        soundManager.playSuccess();
        showToast(`交易 [${op.saleId || op.opId}] 已取得雲端正式確認回條。`, 'success');
      } else if (res.status === 'conflict') {
        soundManager.playError();
        showToast(`交易 [${op.saleId || op.opId}] 發生業務衝突，已轉入衝突核對清單：${res.error || ''}`, 'error');
      } else {
        showToast(`交易 [${op.saleId || op.opId}] 仍未確認，已保留於待傳佇列：${res.error || '網路或伺服器暫時無法回應'}`, 'info');
      }
    } finally {
      setBusyOpId(null);
    }
  };

  const handleRepairReplicas = async () => {
    setIsBusy(true);
    try {
      const res = await retryFailedReplicaSyncTasks();
      await refreshState();
      if (res.recovered > 0) {
        soundManager.playSuccess();
        showToast(`已補寫 ${res.recovered} 筆查詢副本（純索引重建，不重扣庫存與不重複建單），剩餘失敗 ${res.remainingIds.length} 筆。`, 'success');
      } else if (res.remainingIds.length === 0) {
        showToast('目前無待補寫的查詢副本。', 'info');
      } else {
        soundManager.playError();
        showToast(`仍有 ${res.remainingIds.length} 筆查詢副本補寫失敗，請稍後再試。`, 'error');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleSubmitManualReconcile = async () => {
    if (!reconcileTarget) return;
    const opName = reconcileOperator.trim();
    const reason = reconcileReason.trim();
    if (!opName) {
      setReconcileError('請填寫人工核對人員姓名');
      return;
    }
    if (reason.length < 4) {
      setReconcileError('請填寫至少 4 字的核對處置原因（將永久寫入不可竄改稽核日誌）');
      return;
    }
    setReconcileError(null);
    setIsBusy(true);
    try {
      const ok = await resolveConflictedAtomicSyncOp(getAtomicOpQueueKey(reconcileTarget), {
        operatorName: opName,
        reason,
        orgId: reconcileTarget.orgId,
        storeId: reconcileTarget.storeId
      });
      if (ok) {
        await api.createAuditLog({
          module: 'SALES_POS',
          moduleText: '同步異常管理',
          actionType: 'UPDATE',
          actionTypeText: '衝突交易人工核對結案',
          storeId: (reconcileTarget.storeId as any) || currentUser.storeId,
          targetDocId: reconcileTarget.saleId || reconcileTarget.opId,
          workstationId: reconcileTarget.workstationId,
          summary: `管理員 [${opName}] 完成衝突交易 [${reconcileTarget.saleId || reconcileTarget.opId}] 人工核對結案（原錯誤：${reconcileTarget.errorCode} / HTTP ${reconcileTarget.httpStatus}）`,
          detailsBefore: `衝突狀態：${reconcileTarget.errorCode} - ${reconcileTarget.error}`,
          detailsAfter: `核對結案人員：${opName}；處置說明：${reason}`,
          reason,
          syncStatus: 'CONFIRMED',
          cloudConfirmedAt: taipeiOffsetIso(),
          riskLevel: 'HIGH',
          status: 'SUCCESS'
        }).catch(() => {});

        soundManager.playSuccess();
        showToast(`已完成衝突單 [${reconcileTarget.saleId || reconcileTarget.opId}] 人工核對並寫入稽核紀錄。`, 'success');
        setReconcileTarget(null);
        setReconcileReason('');
        await refreshState();
        if (onSyncStateChanged) await onSyncStateChanged();
      } else {
        setReconcileError('核銷失敗，找不到對應衝突紀錄或欄位無效。');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const activeDetailedState: DetailedSyncState =
    syncInfo.detailedState ||
    (syncInfo.queueStorageFailed
      ? 'local_storage_failed'
      : conflictedOps.length > 0
      ? 'conflict_manual_review'
      : pendingOps.some(op => op.maxRetriesReached)
      ? 'sync_failed'
      : pendingOps.some(op => !op.notifyOnly)
      ? 'local_saved_pending'
      : pendingOps.some(op => op.notifyOnly)
      ? 'cloud_confirmed_notify_pending'
      : syncInfo.status === 'syncing'
      ? 'syncing'
      : 'confirmed_synced');

  const stateBadge = DETAILED_STATE_META[activeDetailedState];
  const storeSummaries = syncInfo.storeSyncStatuses || {};
  const orderedStoreIds = ['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'];

  return (
    <div className="space-y-5">
      {/* Header Status & Safe Action Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-rose-600" />
                <span>雲端同步異常管理與離線佇列控制台</span>
              </h3>
              <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${stateBadge.className}`}>
                {stateBadge.label}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              最後已確認同步時間：
              <span className="font-mono font-semibold text-slate-800 ml-1">
                {syncInfo.lastConfirmedSyncTime || syncInfo.lastSyncTime || '尚未取得正式雲端確認回條'}
              </span>
              <span className="ml-3 text-slate-400">
                ｜ IndexedDB 單筆持久化佇列（無 200 筆截斷上限；嚴禁一鍵清空未確認交易）
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => void refreshState()}
              disabled={isBusy}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
              <span>重新讀取佇列</span>
            </button>
            <button
              onClick={() => void handleBatchRetryPending()}
              disabled={isBusy || pendingOps.length === 0}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>立即補送全部待傳 ({pendingOps.length})</span>
            </button>
            <button
              onClick={() => void handleRepairReplicas()}
              disabled={isBusy || failedReplicas.length === 0}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-40"
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>補寫查詢副本 ({failedReplicas.length})</span>
            </button>
          </div>
        </div>

        {/* Storage Quota / Health Warning */}
        {(storageHealth?.queueStorageFailed || storageHealth?.lowSpaceWarning || syncInfo.storageQuotaWarning) && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start gap-2.5">
            <HardDrive className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {storageHealth?.queueStorageFailed
                  ? '【嚴重警告】本機持久化儲存空間異常或寫入失敗，當雲端亦離線時系統已自動禁止新增交易以防遺失！'
                  : '【儲存空間警告】本機瀏覽器持久化空間即將不足，請儘速連網完成同步。'}
              </p>
              {syncInfo.storageQuotaWarning && <p className="mt-0.5 text-rose-700">{syncInfo.storageQuotaWarning}</p>}
              {storageHealth && storageHealth.quotaBytes > 0 && (
                <p className="mt-0.5 font-mono text-[11px] text-rose-700">
                  已使用 {(storageHealth.usageBytes / (1024 * 1024)).toFixed(1)} MB / 配額 {(storageHealth.quotaBytes / (1024 * 1024)).toFixed(1)} MB（剩餘 {(storageHealth.remainingBytes / (1024 * 1024)).toFixed(1)} MB）
                </p>
              )}
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={`p-3 rounded-xl text-xs font-medium border flex items-center justify-between ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : feedback.type === 'error'
                ? 'bg-rose-50 text-rose-900 border-rose-200'
                : 'bg-blue-50 text-blue-900 border-blue-200'
            }`}
          >
            <span>{feedback.text}</span>
            <button onClick={() => setFeedback(null)} className="font-bold opacity-70 hover:opacity-100">✕</button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/70">
            <span className="text-[11px] text-amber-800 font-semibold flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" /> 待同步交易
            </span>
            <span className="text-2xl font-black font-mono text-amber-900 mt-1 block">
              {pendingOps.filter(o => !o.notifyOnly && !o.maxRetriesReached).length}
            </span>
          </div>
          <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/70">
            <span className="text-[11px] text-emerald-800 font-semibold flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> 本階段已確認
            </span>
            <span className="text-2xl font-black font-mono text-emerald-900 mt-1 block">
              {syncInfo.confirmedCount ?? 0}
            </span>
          </div>
          <div className="p-3.5 rounded-xl border border-red-200 bg-red-50/70">
            <span className="text-[11px] text-red-800 font-semibold flex items-center gap-1">
              <XCircle className="w-3.5 h-3.5" /> 同步失敗 / 達上限
            </span>
            <span className="text-2xl font-black font-mono text-red-900 mt-1 block">
              {pendingOps.filter(o => o.maxRetriesReached).length}
            </span>
          </div>
          <div className="p-3.5 rounded-xl border border-rose-300 bg-rose-50">
            <span className="text-[11px] text-rose-800 font-semibold flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> 衝突待人工核對
            </span>
            <span className="text-2xl font-black font-mono text-rose-900 mt-1 block">
              {conflictedOps.length}
            </span>
          </div>
          <div className="p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/70">
            <span className="text-[11px] text-indigo-800 font-semibold flex items-center gap-1">
              <Database className="w-3.5 h-3.5" /> 副本補寫待處理
            </span>
            <span className="text-2xl font-black font-mono text-indigo-900 mt-1 block">
              {failedReplicas.length}
            </span>
          </div>
        </div>
      </div>

      {/* Per-Store Sync Status */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-2 mb-3">
          <Store className="w-4 h-4 text-blue-600" />
          <span>各分店即時同步健康度</span>
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {orderedStoreIds.map(sid => {
            const st = storeSummaries[sid] || {
              storeId: sid,
              pendingCount: pendingOps.filter(o => o.storeId === sid && !o.notifyOnly).length,
              conflictCount: conflictedOps.filter(c => c.storeId === sid).length,
              failedCount: pendingOps.filter(o => o.storeId === sid && o.maxRetriesReached).length,
              notifyPendingCount: pendingOps.filter(o => o.storeId === sid && o.notifyOnly).length,
              lastConfirmedAt: null
            };
            const hasIssue = st.conflictCount > 0 || st.failedCount > 0 || st.pendingCount > 0;
            return (
              <div
                key={sid}
                className={`p-3.5 rounded-xl border ${
                  st.conflictCount > 0 || st.failedCount > 0
                    ? 'border-rose-300 bg-rose-50/40'
                    : st.pendingCount > 0
                    ? 'border-amber-200 bg-amber-50/40'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-xs text-slate-900">{STORE_LABELS[sid] || sid}</span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                      st.conflictCount > 0 || st.failedCount > 0
                        ? 'bg-rose-100 text-rose-800'
                        : st.pendingCount > 0
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {st.conflictCount > 0 ? '有衝突' : st.failedCount > 0 ? '有失敗' : st.pendingCount > 0 ? '待同步' : '正常'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 mt-2.5 text-center text-[11px]">
                  <div className="bg-white rounded-lg p-1.5 border border-slate-100">
                    <span className="text-slate-400 block text-[10px]">待傳</span>
                    <span className="font-mono font-bold text-slate-800">{st.pendingCount}</span>
                  </div>
                  <div className="bg-white rounded-lg p-1.5 border border-slate-100">
                    <span className="text-slate-400 block text-[10px]">衝突</span>
                    <span className={`font-mono font-bold ${st.conflictCount > 0 ? 'text-rose-700' : 'text-slate-800'}`}>{st.conflictCount}</span>
                  </div>
                  <div className="bg-white rounded-lg p-1.5 border border-slate-100">
                    <span className="text-slate-400 block text-[10px]">失敗</span>
                    <span className={`font-mono font-bold ${st.failedCount > 0 ? 'text-red-700' : 'text-slate-800'}`}>{st.failedCount}</span>
                  </div>
                </div>
                <p className="text-[10px] text-slate-400 mt-2 truncate">
                  最近確認：{st.lastConfirmedAt || (hasIssue ? '待補送確認' : syncInfo.lastConfirmedSyncTime || '—')}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Conflicted Transactions Requiring Manual Review */}
      <div className="bg-white rounded-2xl border border-rose-200 p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h4 className="text-sm font-extrabold text-rose-900 flex items-center gap-2">
            <FileWarning className="w-4 h-4 text-rose-600" />
            <span>衝突交易清單（等待人工核對，共 {conflictedOps.length} 筆）</span>
          </h4>
          <span className="text-[11px] text-rose-700">
            衝突交易已自動隔離、不會阻塞其他分店或後續交易同步；核銷時須填寫核對人員與原因。
          </span>
        </div>

        {conflictedOps.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            目前無衝突待核對交易。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-rose-50 text-rose-900 border-b border-rose-200">
                  <th className="p-2.5 font-bold">原始單號 / 操作 ID</th>
                  <th className="p-2.5 font-bold">店別 / 人員</th>
                  <th className="p-2.5 font-bold">原始交易時間</th>
                  <th className="p-2.5 font-bold">錯誤代碼 / 原因</th>
                  <th className="p-2.5 font-bold text-right">處置動作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {conflictedOps.map(op => (
                  <tr key={getAtomicOpQueueKey(op)} className="hover:bg-rose-50/40">
                    <td className="p-2.5 font-mono">
                      <div className="font-bold text-slate-900">{op.saleId || op.opId}</div>
                      <div className="text-[10px] text-slate-400">opId: {op.opId}</div>
                    </td>
                    <td className="p-2.5">
                      <div className="font-semibold text-slate-800">{STORE_LABELS[op.storeId || ''] || op.storeId || '—'}</div>
                      <div className="text-[10px] text-slate-500">{op.operatorName || '—'} {op.workstationId ? `(${op.workstationId})` : ''}</div>
                    </td>
                    <td className="p-2.5 font-mono text-slate-600">
                      {op.originalTimestamp ? formatTaipeiDateTime(op.originalTimestamp, true) : formatTaipeiDateTime(new Date(op.createdAt), true)}
                    </td>
                    <td className="p-2.5">
                      <span className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-mono text-[10px] font-bold mr-1.5">
                        HTTP {op.httpStatus} · {op.errorCode}
                      </span>
                      <span className="text-slate-700">{op.error}</span>
                    </td>
                    <td className="p-2.5 text-right">
                      <button
                        onClick={() => {
                          setReconcileTarget(op);
                          setReconcileOperator(currentUser.name || currentUser.username || '');
                          setReconcileReason('');
                          setReconcileError(null);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition cursor-pointer"
                      >
                        人工核對並結案
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pending Offline Queue */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <CloudOff className="w-4 h-4 text-amber-600" />
            <span>待同步 / 失敗保留交易佇列（共 {pendingOps.length} 筆，永不自動丟棄）</span>
          </h4>
          <span className="text-[11px] text-slate-500">
            重送一律保留原始交易 UUID 與單號，後端以冪等性檢查防止重複扣庫與重複銷售。
          </span>
        </div>

        {pendingOps.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
            目前無待同步或重試失敗交易。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 text-slate-700 border-b border-slate-200">
                  <th className="p-2.5 font-bold">單號 / 交易 ID</th>
                  <th className="p-2.5 font-bold">店別 / 人員</th>
                  <th className="p-2.5 font-bold">狀態</th>
                  <th className="p-2.5 font-bold">重試次數 / 下次重送</th>
                  <th className="p-2.5 font-bold">最近錯誤原因</th>
                  <th className="p-2.5 font-bold text-right">單筆操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pendingOps.map(op => {
                  const rowState: DetailedSyncState = op.maxRetriesReached
                    ? 'sync_failed'
                    : op.notifyOnly
                    ? 'cloud_confirmed_notify_pending'
                    : 'local_saved_pending';
                  const badge = DETAILED_STATE_META[rowState];
                  const opQueueKey = getAtomicOpQueueKey(op);
                  return (
                    <tr key={opQueueKey} className="hover:bg-slate-50">
                      <td className="p-2.5 font-mono">
                        <div className="font-bold text-slate-900">{op.saleId || op.opId}</div>
                        <div className="text-[10px] text-slate-400">UUID: {op.txUuid || op.opId}</div>
                      </td>
                      <td className="p-2.5">
                        <div className="font-semibold text-slate-800">{STORE_LABELS[op.storeId || ''] || op.storeId || '—'}</div>
                        <div className="text-[10px] text-slate-500">{op.operatorName || '—'} {op.workstationId ? `(${op.workstationId})` : ''}</div>
                      </td>
                      <td className="p-2.5">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${badge.className}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="p-2.5 font-mono text-slate-600">
                        <div>{op.attempts} / {op.maxRetries || 12} 次 {op.maxRetriesReached ? '(已達上限保留)' : ''}</div>
                        <div className="text-[10px] text-slate-400">
                          {op.nextRetryAt > 0 ? formatTaipeiDateTime(new Date(op.nextRetryAt), true) : '立即可重送'}
                        </div>
                      </td>
                      <td className="p-2.5 text-slate-600 max-w-xs truncate" title={op.lastError || ''}>
                        {op.lastError || (op.notifyOnly ? '雲端已成交，等待即時推播補發' : '等待連線確認')}
                      </td>
                      <td className="p-2.5 text-right">
                        <button
                          onClick={() => void handleRetrySingleOp(op)}
                          disabled={busyOpId === opQueueKey || isBusy}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition cursor-pointer disabled:opacity-40"
                        >
                          {busyOpId === opQueueKey ? '重送中...' : '立即重送'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Failed Query Replica Rebuild Tasks */}
      {failedReplicas.length > 0 && (
        <div className="bg-white rounded-2xl border border-indigo-200 p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="text-sm font-extrabold text-indigo-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-indigo-600" />
              <span>查詢副本補寫清單（共 {failedReplicas.length} 筆）</span>
            </h4>
            <span className="text-[11px] text-indigo-700">
              主帳已成交，此清單僅補寫正規化查詢副本，絕不重複扣減庫存或重複建立銷售單。
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="bg-indigo-50 text-indigo-900 border-b border-indigo-200">
                  <th className="p-2 font-bold">副本鍵值</th>
                  <th className="p-2 font-bold">集合</th>
                  <th className="p-2 font-bold">重試次數</th>
                  <th className="p-2 font-bold">最後錯誤</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {failedReplicas.map(task => (
                  <tr key={task.id}>
                    <td className="p-2 font-mono text-slate-800">{task.docId}</td>
                    <td className="p-2 font-mono text-slate-600">{task.collectionKey}</td>
                    <td className="p-2 font-mono text-slate-600">{task.attempts}</td>
                    <td className="p-2 text-rose-700">{task.lastError}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Manual Reconciliation Modal */}
      {reconcileTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h4 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <Check className="w-5 h-5 text-rose-600" />
                <span>衝突交易人工核對結案</span>
              </h4>
              <button
                onClick={() => setReconcileTarget(null)}
                className="text-slate-400 hover:text-slate-700 font-bold"
              >
                ✕
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs space-y-1">
              <p><span className="font-bold text-rose-900">單號 / 操作 ID：</span><span className="font-mono">{reconcileTarget.saleId || reconcileTarget.opId}</span></p>
              <p><span className="font-bold text-rose-900">分店：</span>{STORE_LABELS[reconcileTarget.storeId || ''] || reconcileTarget.storeId || '—'}</p>
              <p><span className="font-bold text-rose-900">錯誤代碼：</span><span className="font-mono">HTTP {reconcileTarget.httpStatus} · {reconcileTarget.errorCode}</span></p>
              <p><span className="font-bold text-rose-900">衝突說明：</span>{reconcileTarget.error}</p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">核對人員姓名 *</label>
                <input
                  type="text"
                  value={reconcileOperator}
                  onChange={e => setReconcileOperator(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
                  placeholder="請輸入實際核對主管或管理員姓名"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">人工核對與帳務處置原因 *</label>
                <textarea
                  rows={3}
                  value={reconcileReason}
                  onChange={e => setReconcileReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
                  placeholder="例如：已核對實物票號與 POS 班別現金，確認該票已於 14:02 由 A 台售出，本衝突重送紀錄予以免扣結案。"
                />
              </div>
              {reconcileError && (
                <p className="text-xs font-bold text-rose-600">{reconcileError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => setReconcileTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={() => void handleSubmitManualReconcile()}
                disabled={isBusy}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                確認核對並寫入稽核日誌
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
