import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Scale,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Search,
  Check,
  Pencil,
  X,
  FileText,
  Database,
  ArrowRight
} from 'lucide-react';
import {
  StoreId,
  UserAccount,
  OperationAuditLog,
  StocktakeAuditComparisonReport,
  StocktakeDiscrepancyItem,
  StocktakeReconcileDirection
} from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { isClerkRoleAccount } from '../services/permissions';
import { formatTaipeiDateTime } from '../utils/taipeiTime';

interface StocktakeAuditToolPanelProps {
  currentUser?: UserAccount;
  defaultStoreFilter?: StoreId | 'ALL';
  onReconciled?: () => Promise<void> | void;
  onSelectAuditLog?: (log: OperationAuditLog) => void;
}

type StatusFilter = 'ALL' | 'MISMATCH' | 'MATCHED' | 'UNRECORDED';

export const StocktakeAuditToolPanel: React.FC<StocktakeAuditToolPanelProps> = ({
  currentUser,
  defaultStoreFilter = 'ALL',
  onReconciled,
  onSelectAuditLog
}) => {
  const isHqAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const isClerk = isClerkRoleAccount(currentUser);
  const lockedStore: StoreId | 'ALL' = isHqAdmin
    ? defaultStoreFilter
    : (currentUser?.storeId || 'BRANCH_A');

  const [storeFilter, setStoreFilter] = useState<StoreId | 'ALL'>(lockedStore);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [reconcileDirection, setReconcileDirection] = useState<StocktakeReconcileDirection>('APPLY_STOCKTAKE_TO_LIVE');
  const [reasonNote, setReasonNote] = useState<string>('');

  const [report, setReport] = useState<StocktakeAuditComparisonReport | null>(null);
  const [recentAuditLogs, setRecentAuditLogs] = useState<OperationAuditLog[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncingCloud, setSyncingCloud] = useState<boolean>(false);
  const [reconcilingKey, setReconcilingKey] = useState<string | null>(null); // 'ALL' or item.key
  const [creatingSnapshot, setCreatingSnapshot] = useState<boolean>(false);

  // 單列登錄 / 修改實盤數量狀態
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editActualBooks, setEditActualBooks] = useState<number>(0);
  const [editActualLoose, setEditActualLoose] = useState<number>(0);
  const [savingRowKey, setSavingRowKey] = useState<string | null>(null);

  // 詳細稽核視窗（若外部未傳入 onSelectAuditLog 時內建檢視）
  const [internalSelectedLog, setInternalSelectedLog] = useState<OperationAuditLog | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!isHqAdmin && currentUser?.storeId) {
      setStoreFilter(currentUser.storeId);
    }
  }, [isHqAdmin, currentUser?.storeId]);

  const showFeedback = (text: string, type: 'success' | 'warning' | 'error' = 'success') => {
    setFeedback({ type, text });
  };

  const loadComparisonAndLogs = useCallback(
    async (forcePullCloud: boolean = false) => {
      if (forcePullCloud) {
        setSyncingCloud(true);
      } else {
        setLoading(true);
      }
      try {
        const effectiveStore = isHqAdmin ? storeFilter : (currentUser?.storeId || 'BRANCH_A');
        const [comp, logs] = await Promise.all([
          api.auditStocktakeVsLiveInventory({
            storeId: effectiveStore,
            forcePullCloud
          }),
          api.getAuditLogs({
            storeId: effectiveStore,
            module: 'STOCKTAKE_ADJ'
          })
        ]);
        setReport(comp);
        setRecentAuditLogs(logs.slice(0, 15));
      } catch (err: any) {
        showFeedback(err?.message || '載入盤點差異稽核資料失敗', 'error');
      } finally {
        setLoading(false);
        setSyncingCloud(false);
      }
    },
    [isHqAdmin, storeFilter, currentUser?.storeId]
  );

  useEffect(() => {
    loadComparisonAndLogs(true);
  }, [loadComparisonAndLogs]);

  const filteredItems = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();
    return report.items.filter(item => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (q) {
        const hit =
          item.gameNo.toLowerCase().includes(q) ||
          item.productName.toLowerCase().includes(q) ||
          item.barcode.toLowerCase().includes(q) ||
          item.storeName.toLowerCase().includes(q) ||
          (item.sessionNumber && item.sessionNumber.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [report, statusFilter, searchQuery]);

  const handleCreateBaselineSnapshot = async () => {
    if (isClerk) {
      soundManager.playError();
      showFeedback('店員帳號無權限建立盤點基準快照，請由總店管理員或店長操作。', 'error');
      return;
    }
    setCreatingSnapshot(true);
    try {
      const effectiveStore = isHqAdmin ? storeFilter : (currentUser?.storeId || 'BRANCH_A');
      await api.saveStocktakeSnapshot({
        storeId: effectiveStore,
        operator: currentUser?.name || currentUser?.username,
        notes: '建立即時庫存對應 scratch_stocktake_v1 基準快照'
      });
      soundManager.playSuccess();
      await loadComparisonAndLogs(false);
      if (onReconciled) await onReconciled();
      showFeedback('已依目前即時庫存建立 scratch_stocktake_v1 盤點基準快照並同步寫入稽核紀錄。', 'success');
    } catch (err: any) {
      soundManager.playError();
      showFeedback(err?.message || '建立盤點基準快照失敗', 'error');
    } finally {
      setCreatingSnapshot(false);
    }
  };

  const handleStartEditRow = (item: StocktakeDiscrepancyItem) => {
    setEditingRowKey(item.key);
    setEditActualBooks(item.hasStocktakeRecord ? item.stocktakeBooks : item.liveBooks);
    setEditActualLoose(item.hasStocktakeRecord ? item.stocktakeLoose : item.liveLoose);
  };

  const handleSaveRowStocktake = async (item: StocktakeDiscrepancyItem) => {
    if (isClerk) {
      soundManager.playError();
      showFeedback('店員帳號無權限修改 scratch_stocktake_v1 實盤紀錄。', 'error');
      return;
    }
    setSavingRowKey(item.key);
    try {
      const cleanBooks = Math.max(0, Math.floor(Number(editActualBooks) || 0));
      const cleanLoose = Math.max(0, Math.floor(Number(editActualLoose) || 0));
      await api.saveStocktakeSnapshot({
        storeId: item.storeId,
        entries: [
          {
            storeId: item.storeId,
            productId: item.productId,
            actualBooks: cleanBooks,
            actualLoose: cleanLoose
          }
        ],
        operator: currentUser?.name || currentUser?.username,
        notes: `更新 [${item.gameNo} ${item.productName}] 實盤數量為 ${cleanBooks} 本 + ${cleanLoose} 張`
      });
      setEditingRowKey(null);
      soundManager.playSuccess();
      await loadComparisonAndLogs(false);
      if (onReconciled) await onReconciled();
      showFeedback(
        `已將 ${item.storeName} [${item.gameNo}] ${item.productName} 實盤 (${cleanBooks}本 + ${cleanLoose}張) 寫入 scratch_stocktake_v1。`,
        'success'
      );
    } catch (err: any) {
      soundManager.playError();
      showFeedback(err?.message || '儲存實盤紀錄失敗', 'error');
    } finally {
      setSavingRowKey(null);
    }
  };

  const handleReconcile = async (targetItem?: StocktakeDiscrepancyItem) => {
    if (isClerk) {
      soundManager.playError();
      showFeedback('店員帳號禁止執行盤點差異一鍵修正，請由總店管理員或店長執行。', 'error');
      return;
    }
    const lockId = targetItem ? targetItem.key : 'ALL';
    setReconcilingKey(lockId);
    try {
      const effectiveStore = targetItem
        ? targetItem.storeId
        : isHqAdmin
        ? storeFilter
        : (currentUser?.storeId || 'BRANCH_A');

      const res = await api.reconcileStocktakeDiscrepancies({
        storeId: effectiveStore,
        itemKeys: targetItem ? [targetItem.key] : undefined,
        direction: reconcileDirection,
        reasonNote: reasonNote.trim() || undefined
      });

      await loadComparisonAndLogs(false);
      if (onReconciled) await onReconciled();

      if (res.reconciledCount > 0) {
        setReasonNote('');
        showFeedback(res.message, 'success');
      } else {
        showFeedback(res.message, 'warning');
      }
    } catch (err: any) {
      soundManager.playError();
      showFeedback(err?.message || '執行一鍵修正失敗', 'error');
    } finally {
      setReconcilingKey(null);
    }
  };

  const handleInspectLog = (log: OperationAuditLog) => {
    if (onSelectAuditLog) {
      onSelectAuditLog(log);
    } else {
      setInternalSelectedLog(log);
    }
  };

  const cloudSourceLabel =
    report?.cloudSource === 'firestore'
      ? 'Firestore 雲端即時比對'
      : report?.cloudSource === 'server'
      ? '後端備援同步比對'
      : '本地快取與帳本比對';

  return (
    <div className="space-y-5">
      {/* 標題與控制列 (單層邊框平面架構) */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
              <span>scratch_stocktake_v1</span>
              <span aria-hidden="true">·</span>
              <span>scratch_products_v1</span>
              <span aria-hidden="true">·</span>
              <span>scratch_audit_logs_v1</span>
              <span aria-hidden="true">·</span>
              <span>{cloudSourceLabel}</span>
            </div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
              <Scale className="w-5 h-5 text-slate-700 shrink-0" />
              <span>盤點紀錄 (scratch_stocktake_v1) 與即時庫存差異稽核工具</span>
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
              即時核對雲端盤點集合與各門市在席整本、散張庫存。若發現帳實數據不一致，可單筆或全體執行一鍵修正，系統將自動以台灣標準時間 (UTC+8) 寫入不可竄改稽核紀錄至 scratch_audit_logs_v1。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => loadComparisonAndLogs(true)}
              disabled={syncingCloud || loading}
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingCloud ? 'animate-spin' : ''}`} />
              <span>{syncingCloud ? '雲端比對中...' : '重新比對雲端'}</span>
            </button>

            {!isClerk && (
              <button
                type="button"
                onClick={handleCreateBaselineSnapshot}
                disabled={creatingSnapshot || loading}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-lg text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                title="將目前即時庫存寫入 scratch_stocktake_v1 作為最新盤點基準"
              >
                <Database className="w-3.5 h-3.5" />
                <span>{creatingSnapshot ? '寫入中...' : '建立盤點基準快照'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 關鍵稽核指標列 (Tabular Numerals) */}
        <div className="pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          <div>
            <span className="block text-xs text-slate-500">雲端盤點單數</span>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-xl font-bold text-slate-900">
                {report ? report.rawStocktakeRecordsCount.toLocaleString() : '—'}
              </span>
              <span className="text-xs text-slate-500">份 (已登錄 {report?.recordedItemsCount ?? 0} 項)</span>
            </div>
          </div>

          <div>
            <span className="block text-xs text-slate-500">帳實相符品項</span>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-xl font-bold text-emerald-700">
                {report ? report.matchedCount.toLocaleString() : '—'}
              </span>
              <span className="text-xs text-slate-500">/ {report?.totalEvaluatedItems ?? 0} 總評估項</span>
            </div>
          </div>

          <div>
            <span className="block text-xs text-slate-500">發現數據不一致</span>
            <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span
                className={`text-xl font-bold ${
                  (report?.mismatchCount ?? 0) > 0 ? 'text-rose-600' : 'text-slate-900'
                }`}
              >
                {report ? report.mismatchCount.toLocaleString() : '—'}
              </span>
              <span className="text-xs text-slate-500">筆異常差異</span>
            </div>
          </div>

          <div>
            <span className="block text-xs text-slate-500">淨差異張數 / 面額</span>
            <div className="mt-1 font-mono tabular-nums">
              <span
                className={`text-sm font-bold ${
                  (report?.netDiffTickets ?? 0) > 0
                    ? 'text-emerald-700'
                    : (report?.netDiffTickets ?? 0) < 0
                    ? 'text-rose-600'
                    : 'text-slate-900'
                }`}
              >
                {report
                  ? `${report.netDiffTickets > 0 ? '+' : ''}${report.netDiffTickets.toLocaleString()} 張`
                  : '—'}
              </span>
              <span className="mx-1.5 text-slate-300">·</span>
              <span className="text-xs font-semibold text-slate-700">
                {report
                  ? `${report.netDiffFaceAmount >= 0 ? '+' : '-'}NT$ ${Math.abs(report.netDiffFaceAmount).toLocaleString()}`
                  : ''}
              </span>
            </div>
          </div>

          <div className="col-span-2 sm:col-span-1">
            <span className="block text-xs text-slate-500">最後稽核時間 (台灣 UTC+8)</span>
            <div className="mt-1 font-mono tabular-nums text-xs font-semibold text-slate-800">
              {report?.comparedAt || '載入中...'}
            </div>
          </div>
        </div>
      </div>

      {/* 操作回饋訊息 */}
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
              : feedback.type === 'warning'
              ? 'bg-amber-50/80 border-amber-200 text-amber-900'
              : 'bg-rose-50/80 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2 font-medium leading-relaxed">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-500 hover:text-slate-800 px-1.5 py-0.5 cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>
      )}

      {/* 發現不一致時的一鍵修正工具列 */}
      {report && report.mismatchCount > 0 && (
        <div className="bg-rose-50/60 border border-rose-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-rose-900">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>
                  偵測到 {report.mismatchCount} 筆 scratch_stocktake_v1 與即時庫存數據不一致（絕對差異共{' '}
                  <span className="font-mono tabular-nums">{report.absDiffTickets.toLocaleString()}</span> 張 / NT${' '}
                  <span className="font-mono tabular-nums">{report.absDiffFaceAmount.toLocaleString()}</span>）
                </span>
              </div>
              <p className="text-xs text-rose-800">
                選擇修正基準並點擊「一鍵修正全部不一致」，系統將原子性校準庫存、更新盤點狀態並寫入 scratch_audit_logs_v1 供後續追蹤。
              </p>
            </div>

            {!isClerk && (
              <button
                type="button"
                onClick={() => handleReconcile()}
                disabled={reconcilingKey !== null}
                className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>
                  {reconcilingKey === 'ALL'
                    ? '一鍵修正寫入中...'
                    : `一鍵修正全部不一致 (${report.mismatchCount} 筆)`}
                </span>
              </button>
            )}
          </div>

          {!isClerk && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2 border-t border-rose-200/70">
              <div className="md:col-span-5">
                <select
                  value={reconcileDirection}
                  onChange={e => setReconcileDirection(e.target.value as StocktakeReconcileDirection)}
                  className="w-full px-3 py-2 bg-white border border-rose-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  <option value="APPLY_STOCKTAKE_TO_LIVE">
                    修正方向：以 scratch_stocktake_v1 實盤為準，更新即時庫存與盤差單 (預設)
                  </option>
                  <option value="SYNC_LIVE_TO_STOCKTAKE">
                    修正方向：以目前即時庫存為準，同步校正 scratch_stocktake_v1 紀錄
                  </option>
                </select>
              </div>
              <div className="md:col-span-7">
                <input
                  type="text"
                  value={reasonNote}
                  onChange={e => setReasonNote(e.target.value)}
                  placeholder="選填修正原因備註（將一併寫入 scratch_audit_logs_v1 供日後稽核追蹤）..."
                  className="w-full px-3 py-2 bg-white border border-rose-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 篩選與搜尋列 + 比對明細表 */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Segmented Filter Controls */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
            <button
              type="button"
              onClick={() => setStatusFilter('ALL')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === 'ALL' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              全部品項 ({report?.totalEvaluatedItems ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('MISMATCH')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === 'MISMATCH'
                  ? 'bg-white text-rose-700 shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              數據不一致 ({report?.mismatchCount ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('MATCHED')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === 'MATCHED' ? 'bg-white text-emerald-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              帳實相符 ({report?.matchedCount ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('UNRECORDED')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                statusFilter === 'UNRECORDED' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              未登錄盤點 ({report?.unrecordedCount ?? 0})
            </button>
          </div>

          {/* Store Filter & Search */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5">
            {isHqAdmin ? (
              <select
                value={storeFilter}
                onChange={e => setStoreFilter(e.target.value as StoreId | 'ALL')}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 shrink-0"
              >
                <option value="ALL">全部門市 (總店 + 三分店)</option>
                <option value="HQ">總店</option>
                <option value="BRANCH_C">彰化店</option>
                <option value="BRANCH_A">朝富店</option>
                <option value="BRANCH_B">溪南店</option>
              </select>
            ) : (
              <span className="text-xs text-slate-600 font-medium px-2 whitespace-nowrap shrink-0">
                稽核門市：{currentUser?.storeName || '本分店'}
              </span>
            )}

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="搜尋期別、彩券名稱、盤點單號..."
                className="w-full pl-8 pr-7 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </div>

        {/* High-Density Comparison Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <tr>
                <th className="py-2.5 px-4">門市 · 期別品項</th>
                <th className="py-2.5 px-3 text-right">面額 / 每本張數</th>
                <th className="py-2.5 px-3 text-right">盤點紀錄 (scratch_stocktake_v1)</th>
                <th className="py-2.5 px-3 text-right">即時庫存 (scratch_products_v1)</th>
                <th className="py-2.5 px-3 text-right">差異 (實盤 - 即時)</th>
                <th className="py-2.5 px-3">盤點單號 · 台灣時間</th>
                <th className="py-2.5 px-4 text-right">狀態與修正操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="py-3 px-4">
                      <div className="h-4 bg-slate-100 rounded w-44" />
                    </td>
                    <td className="py-3 px-3">
                      <div className="h-4 bg-slate-100 rounded w-16 ml-auto" />
                    </td>
                    <td className="py-3 px-3">
                      <div className="h-4 bg-slate-100 rounded w-24 ml-auto" />
                    </td>
                    <td className="py-3 px-3">
                      <div className="h-4 bg-slate-100 rounded w-24 ml-auto" />
                    </td>
                    <td className="py-3 px-3">
                      <div className="h-4 bg-slate-100 rounded w-20 ml-auto" />
                    </td>
                    <td className="py-3 px-3">
                      <div className="h-4 bg-slate-100 rounded w-32" />
                    </td>
                    <td className="py-3 px-4">
                      <div className="h-4 bg-slate-100 rounded w-20 ml-auto" />
                    </td>
                  </tr>
                ))
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-4 text-center text-slate-500 space-y-2">
                    <p className="text-sm font-semibold text-slate-700">
                      {statusFilter === 'MISMATCH'
                        ? '目前無任何盤點與即時庫存不一致之品項'
                        : '查無符合篩選條件的盤點比對品項'}
                    </p>
                    <p className="text-xs text-slate-500">
                      {report && report.rawStocktakeRecordsCount === 0
                        ? '目前 scratch_stocktake_v1 尚無盤點單紀錄，可點擊右上方「建立盤點基準快照」或於任一品項登錄實盤數量。'
                        : '可切換上方篩選分頁或清除搜尋關鍵字檢視完整清單。'}
                    </p>
                    {report && report.rawStocktakeRecordsCount === 0 && !isClerk && (
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={handleCreateBaselineSnapshot}
                          disabled={creatingSnapshot}
                          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap"
                        >
                          立即建立盤點基準快照
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filteredItems.map(item => {
                  const isEditing = editingRowKey === item.key;
                  const isSavingThis = savingRowKey === item.key;
                  const isReconcilingThis = reconcilingKey === item.key || reconcilingKey === 'ALL';

                  return (
                    <tr
                      key={item.key}
                      className={`transition-colors ${
                        item.status === 'MISMATCH' ? 'bg-rose-50/30 hover:bg-rose-50/60' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      {/* 門市 · 期別品項 */}
                      <td className="py-2.5 px-4">
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-700">{item.storeName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">第 {item.gameNo} 期</span>
                        </div>
                        <div className="font-semibold text-slate-900 mt-0.5">{item.productName}</div>
                      </td>

                      {/* 面額 / 每本張數 */}
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        <div className="font-semibold text-slate-900">${item.denomination.toLocaleString()}</div>
                        <div className="text-[11px] text-slate-500">{item.ticketsPerBook} 張/本</div>
                      </td>

                      {/* 盤點紀錄 (scratch_stocktake_v1) */}
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {isEditing ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <label className="flex items-center gap-1 text-[11px] text-slate-600">
                              <input
                                type="number"
                                min={0}
                                value={editActualBooks}
                                onChange={e => setEditActualBooks(Math.max(0, Number(e.target.value) || 0))}
                                className="w-14 px-1.5 py-1 bg-white border border-blue-400 rounded text-right font-mono text-xs text-slate-900"
                              />
                              <span>本</span>
                            </label>
                            <label className="flex items-center gap-1 text-[11px] text-slate-600">
                              <input
                                type="number"
                                min={0}
                                value={editActualLoose}
                                onChange={e => setEditActualLoose(Math.max(0, Number(e.target.value) || 0))}
                                className="w-16 px-1.5 py-1 bg-white border border-blue-400 rounded text-right font-mono text-xs text-slate-900"
                              />
                              <span>張</span>
                            </label>
                          </div>
                        ) : item.hasStocktakeRecord ? (
                          <>
                            <div className="font-bold text-slate-900">
                              {item.stocktakeBooks} 本 + {item.stocktakeLoose} 張
                            </div>
                            <div className="text-[11px] text-slate-500">
                              共 {item.stocktakeTotalTickets.toLocaleString()} 張
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-400 font-sans">尚未登錄實盤</span>
                        )}
                      </td>

                      {/* 即時庫存 (scratch_products_v1) */}
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <div className="font-bold text-slate-900">
                          {item.liveBooks} 本 + {item.liveLoose} 張
                        </div>
                        <div className="text-[11px] text-slate-500">
                          共 {item.liveTotalTickets.toLocaleString()} 張
                        </div>
                      </td>

                      {/* 差異 (實盤 - 即時) */}
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {!item.hasStocktakeRecord ? (
                          <span className="text-slate-400">—</span>
                        ) : item.status === 'MATCHED' ? (
                          <span className="text-emerald-700 font-semibold">0 (一致)</span>
                        ) : (
                          <>
                            <div
                              className={`font-bold ${
                                item.diffTotalTickets > 0 ? 'text-emerald-700' : 'text-rose-600'
                              }`}
                            >
                              {item.diffBooks !== 0
                                ? `${item.diffBooks > 0 ? '+' : ''}${item.diffBooks}本 `
                                : ''}
                              {item.diffLoose !== 0
                                ? `${item.diffLoose > 0 ? '+' : ''}${item.diffLoose}張`
                                : ''}
                            </div>
                            <div
                              className={`text-[11px] ${
                                item.diffFaceAmount >= 0 ? 'text-emerald-700' : 'text-rose-600'
                              }`}
                            >
                              {item.diffTotalTickets > 0 ? '+' : ''}
                              {item.diffTotalTickets} 張 · {item.diffFaceAmount >= 0 ? '+' : '-'}NT${' '}
                              {Math.abs(item.diffFaceAmount).toLocaleString()}
                            </div>
                          </>
                        )}
                      </td>

                      {/* 盤點單號 · 台灣時間 */}
                      <td className="py-2.5 px-3">
                        {item.hasStocktakeRecord ? (
                          <div className="space-y-0.5">
                            <div className="font-mono tabular-nums text-[11px] text-slate-800">
                              {item.stocktakeUpdatedAt || '—'}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-1">
                              <span className="font-mono">{item.sessionNumber || '單品盤點'}</span>
                              {item.stocktakeOperator && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{item.stocktakeOperator}</span>
                                </>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px]">無盤點紀錄</span>
                        )}
                      </td>

                      {/* 狀態與修正操作 */}
                      <td className="py-2.5 px-4 text-right">
                        {isEditing ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSaveRowStocktake(item)}
                              disabled={isSavingThis}
                              className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {isSavingThis ? '儲存中' : '寫入實盤'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRowKey(null)}
                              disabled={isSavingThis}
                              className="p-1 text-slate-500 hover:text-slate-800 rounded-md cursor-pointer"
                              title="取消"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-2">
                            {item.status === 'MISMATCH' ? (
                              <span className="text-rose-700 font-bold text-[11px] whitespace-nowrap">
                                數據不一致
                              </span>
                            ) : item.status === 'MATCHED' ? (
                              <span className="text-emerald-700 font-semibold text-[11px] whitespace-nowrap">
                                帳實相符
                              </span>
                            ) : (
                              <span className="text-slate-400 text-[11px] whitespace-nowrap">未登錄</span>
                            )}

                            {!isClerk && item.status === 'MISMATCH' && (
                              <button
                                type="button"
                                onClick={() => handleReconcile(item)}
                                disabled={isReconcilingThis}
                                className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                              >
                                {reconcilingKey === item.key ? '修正中...' : '一鍵修正'}
                              </button>
                            )}

                            {!isClerk && (
                              <button
                                type="button"
                                onClick={() => handleStartEditRow(item)}
                                className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md text-xs font-medium transition flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                                title="登錄或修改 scratch_stocktake_v1 實盤數量"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>{item.hasStocktakeRecord ? '改實盤' : '登錄實盤'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 盤點修正稽核追蹤紀錄 (scratch_audit_logs_v1) */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileText className="w-4 h-4 text-slate-700 shrink-0" />
              <span>盤點修正稽核追蹤紀錄 (scratch_audit_logs_v1)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              每次執行「一鍵修正」或建立盤點快照，皆自動以台灣時間記錄修正前後數值與 SHA-256 不可竄改校驗碼。
            </p>
          </div>
          <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
            最近 {recentAuditLogs.length} 筆盤點稽核軌跡
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
              <tr>
                <th className="py-2.5 px-4">台灣時間 (UTC+8) · 日誌編號</th>
                <th className="py-2.5 px-3">門市 · 經辦人</th>
                <th className="py-2.5 px-3">動作 · 關聯單號</th>
                <th className="py-2.5 px-4">修正摘要與前後追蹤</th>
                <th className="py-2.5 px-4 text-right">檢視</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentAuditLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-4 text-center text-slate-500">
                    尚無盤點修正稽核紀錄；執行一鍵修正後將自動寫入 scratch_audit_logs_v1 並顯示於此。
                  </td>
                </tr>
              ) : (
                recentAuditLogs.map(log => (
                  <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-4 font-mono tabular-nums">
                      <div className="font-semibold text-slate-900">
                        {formatTaipeiDateTime(log.timestamp || log.dateFormatted, true)}
                      </div>
                      <div className="text-[11px] text-slate-400">{log.id}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-800">{log.storeName}</div>
                      <div className="text-[11px] text-slate-500">{log.userName}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{log.actionTypeText}</div>
                      {log.targetDocId && (
                        <div className="font-mono tabular-nums text-[11px] text-slate-500">{log.targetDocId}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 max-w-md">
                      <div className="text-slate-900 font-medium leading-snug">{log.summary}</div>
                      {log.detailsAfter && (
                        <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5" title={log.detailsAfter}>
                          {log.detailsAfter}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => handleInspectLog(log)}
                        className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md text-xs font-medium transition inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <span>前後比對</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 內建日誌前後比對視窗（當外部未傳入 onSelectAuditLog 時使用） */}
      {internalSelectedLog && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-2xl w-full border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[88vh]">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h4 className="font-bold text-sm">
                  scratch_audit_logs_v1 修正紀錄明細 · <span className="font-mono">{internalSelectedLog.id}</span>
                </h4>
                <p className="text-xs text-slate-300 font-mono tabular-nums mt-0.5">
                  台灣時間：{formatTaipeiDateTime(internalSelectedLog.timestamp || internalSelectedLog.dateFormatted, true)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInternalSelectedLog(null)}
                className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              <div className="flex flex-wrap items-center gap-2 text-slate-600 pb-3 border-b border-slate-100">
                <span>操作人員：<strong className="text-slate-900">{internalSelectedLog.userName}</strong></span>
                <span aria-hidden="true">·</span>
                <span>門市：<strong className="text-slate-900">{internalSelectedLog.storeName}</strong></span>
                <span aria-hidden="true">·</span>
                <span>關聯單號：<strong className="font-mono text-slate-900">{internalSelectedLog.targetDocId || '—'}</strong></span>
              </div>

              <div>
                <div className="text-slate-500 font-semibold mb-1">修正摘要</div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 font-medium leading-relaxed">
                  {internalSelectedLog.summary}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 bg-rose-50/50 border border-rose-200 rounded-lg space-y-1.5">
                  <div className="font-bold text-rose-900">修正前狀態 (detailsBefore)</div>
                  <div className="font-mono tabular-nums text-[11px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {internalSelectedLog.detailsBefore || '—'}
                  </div>
                </div>
                <div className="p-3 bg-emerald-50/50 border border-emerald-200 rounded-lg space-y-1.5">
                  <div className="font-bold text-emerald-900">修正後狀態 (detailsAfter)</div>
                  <div className="font-mono tabular-nums text-[11px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                    {internalSelectedLog.detailsAfter || '—'}
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 font-mono tabular-nums space-y-1">
                <div>防竄改雜湊：{internalSelectedLog.hashChecksum || internalSelectedLog.immutableHash || '—'}</div>
                <div>法定保存到期日：{internalSelectedLog.expiresAt}</div>
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => setInternalSelectedLog(null)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                關閉視窗
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
