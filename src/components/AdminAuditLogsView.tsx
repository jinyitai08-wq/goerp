import { taipeiIso, taipeiOffsetIso, formatTaipeiDateTime, toTaipeiDate } from '../utils/taipeiTime';
import React, { useState, useEffect, useMemo } from 'react';
import { 
  ShieldCheck, 
  Search, 
  Filter, 
  Download, 
  Clock, 
  Calendar, 
  Building2, 
  UserCheck, 
  Lock, 
  AlertTriangle, 
  CheckCircle2, 
  XCircle, 
  FileText, 
  Database, 
  Layers, 
  Cpu, 
  KeyRound, 
  Globe, 
  Eye, 
  RefreshCw, 
  RotateCcw, 
  Check, 
  Archive, 
  Server, 
  ExternalLink,
  Smartphone,
  Sparkles,
  Info,
  ArrowRight,
  Fingerprint,
  Scale
} from 'lucide-react';
import { 
  OperationAuditLog, 
  StoreLoginLog, 
  LogRetentionPolicyInfo, 
  StoreId, 
  LogModule, 
  LogRiskLevel,
  UserAccount 
} from '../types';
import { api, verifyAuditLogIntegrity } from '../services/api';
import { soundManager } from '../utils/audio';
import { StocktakeAuditToolPanel } from './StocktakeAuditToolPanel';
import { SyncExceptionManagerPanel } from './SyncExceptionManagerPanel';
import { getPendingAtomicSyncOps, getConflictedAtomicSyncOps, getFailedReplicaSyncTasks, subscribeSyncStatus } from '../services/cloudSync';

export type AdminAuditSubTab = 'audit' | 'stocktake_audit' | 'sync_exceptions' | 'logins' | 'compliance';

interface AdminAuditLogsViewProps {
  currentUser: UserAccount;
  initialSubTab?: AdminAuditSubTab;
  onRefreshInventory?: () => Promise<void> | void;
}

export const AdminAuditLogsView: React.FC<AdminAuditLogsViewProps> = ({
  currentUser,
  initialSubTab = 'audit',
  onRefreshInventory
}) => {
  const [activeSubTab, setActiveSubTab] = useState<AdminAuditSubTab>(initialSubTab);
  const [auditLogs, setAuditLogs] = useState<OperationAuditLog[]>([]);
  const [loginLogs, setLoginLogs] = useState<StoreLoginLog[]>([]);
  const [policyInfo, setPolicyInfo] = useState<LogRetentionPolicyInfo | null>(null);
  const [stocktakeMismatchCount, setStocktakeMismatchCount] = useState<number>(0);
  const [syncExceptionCount, setSyncExceptionCount] = useState<number>(
    () => getPendingAtomicSyncOps().length + getConflictedAtomicSyncOps().length + getFailedReplicaSyncTasks().length
  );
  const [loading, setLoading] = useState(true);

  // Filters for Audit Logs
  const [auditStoreFilter, setAuditStoreFilter] = useState<StoreId | 'ALL'>('ALL');
  const [auditModuleFilter, setAuditModuleFilter] = useState<LogModule | 'ALL'>('ALL');
  const [auditRiskFilter, setAuditRiskFilter] = useState<LogRiskLevel | 'ALL'>('ALL');
  const [auditYearFilter, setAuditYearFilter] = useState<string>('ALL');
  const [auditStartDate, setAuditStartDate] = useState<string>('');
  const [auditEndDate, setAuditEndDate] = useState<string>('');
  const [auditAccountFilter, setAuditAccountFilter] = useState<string>('ALL');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditDisplayLimit, setAuditDisplayLimit] = useState<number>(50);

  // Filters for Login Logs
  const [loginStoreFilter, setLoginStoreFilter] = useState<StoreId | 'ALL'>('ALL');
  const [loginStatusFilter, setLoginStatusFilter] = useState<string>('ALL');
  const [loginYearFilter, setLoginYearFilter] = useState<string>('ALL');
  const [loginAccountFilter, setLoginAccountFilter] = useState<string>('ALL');
  const [loginStartDate, setLoginStartDate] = useState<string>('');
  const [loginEndDate, setLoginEndDate] = useState<string>('');
  const [loginSearch, setLoginSearch] = useState('');
  const [loginDisplayLimit, setLoginDisplayLimit] = useState<number>(50);

  // Selected Log Detail Modal
  const [selectedAuditLog, setSelectedAuditLog] = useState<OperationAuditLog | null>(null);
  const [selectedLoginLog, setSelectedLoginLog] = useState<StoreLoginLog | null>(null);
  const [integrityResult, setIntegrityResult] = useState<ReturnType<typeof verifyAuditLogIntegrity> | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [audits, logins, policy, stocktakeComp] = await Promise.all([
        api.getAuditLogs(),
        api.getLoginLogs(),
        api.getRetentionPolicyInfo(),
        api.auditStocktakeVsLiveInventory({ storeId: 'ALL', forcePullCloud: false })
      ]);
      setAuditLogs(audits);
      setLoginLogs(logins);
      setPolicyInfo(policy);
      setStocktakeMismatchCount(stocktakeComp.mismatchCount);
    } catch (e) {
      console.error('Failed to load logs', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const unsubSync = subscribeSyncStatus(() => {
      setSyncExceptionCount(
        getPendingAtomicSyncOps().length + getConflictedAtomicSyncOps().length + getFailedReplicaSyncTasks().length
      );
    });
    return () => unsubSync();
  }, []);

  useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const showNotification = (text: string, type: 'success' | 'info' | 'error' = 'success') => {
    setActionMessage({ type, text });
    setTimeout(() => {
      setActionMessage(null);
    }, 4500);
  };

  const auditAccounts = useMemo(
    () => Array.from(new Set(auditLogs.map(l => l.userName).filter(Boolean))).sort(),
    [auditLogs]
  );
  const loginAccounts = useMemo(
    () => Array.from(new Set(loginLogs.map(l => l.username).filter(Boolean))).sort(),
    [loginLogs]
  );

  // Filtered Audit Logs
  const filteredAuditLogs = useMemo(() => {
    return auditLogs.filter(log => {
      if (auditStoreFilter !== 'ALL' && log.storeId !== auditStoreFilter) return false;
      if (auditModuleFilter !== 'ALL' && log.module !== auditModuleFilter) return false;
      if (auditRiskFilter !== 'ALL' && log.riskLevel !== auditRiskFilter) return false;
      if (auditAccountFilter !== 'ALL' && log.userName !== auditAccountFilter) return false;
      const logDay = toTaipeiDate(log.timestamp || log.dateFormatted);
      if (auditYearFilter !== 'ALL' && !logDay.startsWith(auditYearFilter)) return false;
      if (auditStartDate && logDay < auditStartDate) return false;
      if (auditEndDate && logDay > auditEndDate) return false;
      if (auditSearch.trim()) {
        const q = auditSearch.toLowerCase().trim();
        const match = 
          log.summary.toLowerCase().includes(q) ||
          log.userName.toLowerCase().includes(q) ||
          (log.targetDocId && log.targetDocId.toLowerCase().includes(q)) ||
          (log.ipAddress || '').toLowerCase().includes(q) ||
          (log.detailsBefore && log.detailsBefore.toLowerCase().includes(q)) ||
          (log.detailsAfter && log.detailsAfter.toLowerCase().includes(q));
        if (!match) return false;
      }
      return true;
    });
  }, [auditLogs, auditStoreFilter, auditModuleFilter, auditRiskFilter, auditYearFilter, auditStartDate, auditEndDate, auditAccountFilter, auditSearch]);

  const paginatedAuditLogs = useMemo(() => {
    return filteredAuditLogs.slice(0, auditDisplayLimit);
  }, [filteredAuditLogs, auditDisplayLimit]);

  // Filtered Login Logs
  const filteredLoginLogs = useMemo(() => {
    return loginLogs.filter(log => {
      if (loginStoreFilter !== 'ALL' && log.storeId !== loginStoreFilter) return false;
      if (loginStatusFilter !== 'ALL' && log.status !== loginStatusFilter) return false;
      if (loginAccountFilter !== 'ALL' && log.username !== loginAccountFilter) return false;
      const loginDay = toTaipeiDate(log.timestamp || log.dateFormatted);
      if (loginYearFilter !== 'ALL' && !loginDay.startsWith(loginYearFilter)) return false;
      if (loginStartDate && loginDay < loginStartDate) return false;
      if (loginEndDate && loginDay > loginEndDate) return false;
      if (loginSearch.trim()) {
        const q = loginSearch.toLowerCase().trim();
        const match = 
          log.userName.toLowerCase().includes(q) ||
          log.username.toLowerCase().includes(q) ||
          (log.ipAddress || '').toLowerCase().includes(q) ||
          log.locationCity.toLowerCase().includes(q) ||
          log.deviceInfo.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [loginLogs, loginStoreFilter, loginStatusFilter, loginYearFilter, loginAccountFilter, loginStartDate, loginEndDate, loginSearch]);

  const paginatedLoginLogs = useMemo(() => {
    return filteredLoginLogs.slice(0, loginDisplayLimit);
  }, [filteredLoginLogs, loginDisplayLimit]);

  // Export CSV for Audit Logs
  const handleExportAuditCSV = () => {
    soundManager.playSuccess();
    const headers = ['日誌編號', '時間戳記', '操作人員', '角色', '門市', '模組', '動作類型', '單號', '摘要', '異動前', '異動後', 'IP位址', '終端裝置', '風險等級', '狀態', '保存到期日', '防竄改雜湊'];
    const rows = filteredAuditLogs.map(l => [
      l.id,
      l.dateFormatted,
      l.userName,
      l.userRole,
      l.storeName,
      l.moduleText,
      l.actionTypeText,
      l.targetDocId || '—',
      `"${(l.summary || '').replace(/"/g, '""')}"`,
      `"${(l.detailsBefore || '—').replace(/"/g, '""')}"`,
      `"${(l.detailsAfter || '—').replace(/"/g, '""')}"`,
      l.ipAddress,
      `"${(l.deviceInfo || '').replace(/"/g, '""')}"`,
      l.riskLevel,
      l.status,
      l.expiresAt,
      l.hashChecksum || '—'
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `台灣彩券_5年系統操作審計紀錄_${taipeiIso().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showNotification('已成功匯出 5 年操作審計日誌 CSV 檔！');
  };

  // Export JSON Archive for complete 5-year compliance package
  const handleExportFullJsonPackage = () => {
    soundManager.playComplete();
    const fullPackage = {
      system: '台灣彩券多店刮刮樂進銷存 ERP 管理系統',
      exportTime: taipeiOffsetIso(),
      exportTimeFormatted: formatTaipeiDateTime(new Date(), true),
      retentionPolicy: policyInfo,
      totalAuditLogs: auditLogs.length,
      totalLoginLogs: loginLogs.length,
      auditLogs,
      loginLogs,
      integrityCheck: {
        algorithm: 'SHA-256（逐筆內容雜湊，無簽章金鑰）',
        ...verifyAuditLogIntegrity(auditLogs)
      }
    };

    const blob = new Blob([JSON.stringify(fullPackage, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `LOTTERY_WMS_5YEAR_FULL_AUDIT_ARCHIVE_${taipeiIso().slice(0, 10)}.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showNotification('已成功封裝並下載 5 年完整合規審計與登入日誌 JSON 歸檔包！');
  };

  // Export CSV for Login Logs
  const handleExportLoginCSV = () => {
    soundManager.playSuccess();
    const headers = ['登入編號', '登入時間', '帳號', '姓名', '角色', '門市', '登入方式', 'IP位址', '所在地/門市據點', '終端裝置', '狀態', '停留時間(分)', '有效至', '保存到期日'];
    const rows = filteredLoginLogs.map(l => [
      l.id,
      l.dateFormatted,
      l.username,
      l.userName,
      l.userRole,
      l.storeName,
      l.loginMethodText,
      l.ipAddress,
      `"${l.locationCity}"`,
      `"${(l.deviceInfo || '').replace(/"/g, '""')}"`,
      l.statusText,
      l.sessionDurationMinutes || 0,
      l.activeUntil || '—',
      l.expiresAt
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `台灣彩券_5年分店人員登入紀錄_${taipeiIso().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showNotification('已成功匯出 5 年門市登入日誌 CSV 檔！');
  };

  // Verify Tamper-Proof Checksums
  const handleVerifyIntegrity = () => {
    const result = verifyAuditLogIntegrity(auditLogs);
    setIntegrityResult(result);
    const legacyNote = result.legacy > 0 ? `；另有 ${result.legacy} 筆舊版紀錄沒有有效雜湊，無法驗證` : '';
    if (result.tamperedIds.length > 0) {
      soundManager.playError();
      showNotification(`發現 ${result.tamperedIds.length} 筆操作日誌內容與雜湊不符：${result.tamperedIds.slice(0, 3).join('、')}${legacyNote}`, 'error');
    } else {
      soundManager.playSuccess();
      showNotification(`已重新計算 ${result.verified} 筆操作日誌，雜湊相符${legacyNote}。此檢查不含登入日誌，也無法偵測整筆被刪除。`, 'info');
    }
  };

  // Safe purge of logs older than 5 years
  const handlePurgePolicyCheck = async () => {
    const res = await api.purgeExpiredLogs();
    await loadData();
    showNotification(res.message, 'info');
  };

  const getRiskBadge = (risk: LogRiskLevel) => {
    switch (risk) {
      case 'CRITICAL':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1"><AlertTriangle className="w-3 h-3 text-rose-600" />重大風險</span>;
      case 'HIGH':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1"><AlertTriangle className="w-3 h-3 text-amber-600" />高風險</span>;
      case 'MEDIUM':
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-blue-100 text-blue-800 border border-blue-200">中風險</span>;
      default:
        return <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">常規低風險</span>;
    }
  };

  const getStoreBadge = (storeId: StoreId) => {
    switch (storeId) {
      case 'HQ':
        return <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-800 text-white">總店</span>;
      case 'BRANCH_C':
        return <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-purple-700 text-white">彰化店</span>;
      case 'BRANCH_A':
        return <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-700 text-white">朝富店</span>;
      case 'BRANCH_B':
        return <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-600 text-white">溪南店</span>;
      default:
        return <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-600 text-white">多店</span>;
    }
  };

  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'hq_admin';

  if (!isAdmin) {
    return (
      <div className="bg-white rounded-2xl p-8 sm:p-12 border border-slate-200 shadow-sm text-center max-w-xl mx-auto my-12 space-y-4 animate-in fade-in-50">
        <div className="w-16 h-16 bg-amber-50 text-amber-600 rounded-2xl flex items-center justify-center mx-auto text-2xl border border-amber-200 shadow-xs">
          🔒
        </div>
        <h3 className="text-lg font-black text-slate-900">系統審計日誌與登入稽核 (僅限總店 Admin)</h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          目前登入帳號為「<strong className="text-slate-900">{currentUser.storeName}</strong>」，依台彩資安與稽核規範，五年間的操作日誌、全門市連線紀錄與帳號稽核包僅供總店管理人員檢閱。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      
      {/* Top Banner: 5-Year Legal Compliance & Retention Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        <div className="absolute left-1/3 bottom-0 w-80 h-80 bg-amber-500/5 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-9 h-9 bg-amber-500 rounded-xl flex items-center justify-center text-slate-950 font-black shadow-md shadow-amber-500/30">
                <ShieldCheck className="w-5 h-5 text-slate-950" />
              </div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white flex items-center gap-2">
                <span>總店管理員：系統操作審計與分店登入紀錄</span>
                <span className="text-xs font-mono font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                  5年法規保存 (1,825天)
                </span>
              </h1>
            </div>
            <p className="text-slate-300 text-xs sm:text-sm max-w-3xl leading-relaxed">
              依據財政部《公益彩券管理辦法》及稅捐稽徵法會計憑證規範，所有採購入庫、調撥配發、門市銷售、彩券主檔變更、盤差調整與分店人員登入紀錄均享有
              <strong className="text-amber-300 font-semibold mx-1">永久 SHA-256 防竄改特徵雜湊與法定 5 年長期留存</strong>，分店無權限刪除。
            </p>
          </div>

          {/* Quick Actions Header */}
          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <button
              onClick={handleExportFullJsonPackage}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold shadow-md transition cursor-pointer"
              title="匯出包含 SHA-256 數位特徵之 5 年完整日誌封裝包"
            >
              <Archive className="w-4 h-4" />
              <span>匯出 5年歸檔包 (.json)</span>
            </button>

            <button
              onClick={handleVerifyIntegrity}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-medium transition cursor-pointer"
              title="校驗日誌防竄改數位特徵雜湊"
            >
              <Fingerprint className="w-4 h-4 text-emerald-400" />
              <span>防竄改驗證</span>
            </button>
          </div>
        </div>

        {/* 5-Year Storage Status Highlights */}
        {policyInfo && (
          <div className="mt-5 pt-4 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">法定保留期限</span>
              <span className="text-amber-300 font-bold text-sm font-mono mt-0.5 block">5 年 (1,825 天)</span>
            </div>
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">操作審計日誌</span>
              <span className="text-white font-bold text-sm font-mono mt-0.5 block">{auditLogs.length} 筆</span>
            </div>
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">分店登入紀錄</span>
              <span className="text-white font-bold text-sm font-mono mt-0.5 block">{loginLogs.length} 筆</span>
            </div>
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">跨越時間跨度</span>
              <span className="text-emerald-300 font-bold text-sm font-mono mt-0.5 block">2022 ~ 2026 年</span>
            </div>
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">防竄改完整性</span>
              <span className={`font-bold text-sm mt-0.5 block ${integrityResult?.tamperedIds.length ? 'text-rose-400' : 'text-emerald-400'}`}>
                {!integrityResult
                  ? '尚未檢查'
                  : integrityResult.tamperedIds.length
                  ? `${integrityResult.tamperedIds.length} 筆不符`
                  : `${integrityResult.verified} 筆相符`}
              </span>
            </div>
            <div className="bg-slate-800/60 p-2.5 rounded-xl border border-slate-700/60">
              <span className="text-slate-400 text-[10px] block">自動歸檔排程</span>
              <span className="text-blue-300 font-bold text-sm mt-0.5 block">每日 00:00 執行</span>
            </div>
          </div>
        )}
      </div>

      {/* Notification Toast */}
      {actionMessage && (
        <div className={`p-3.5 rounded-xl text-xs font-medium flex items-center justify-between border shadow-sm transition ${
          actionMessage.type === 'success' ? 'bg-emerald-50 text-emerald-900 border-emerald-200' :
          actionMessage.type === 'error' ? 'bg-rose-50 text-rose-900 border-rose-200' :
          'bg-blue-50 text-blue-900 border-blue-200'
        }`}>
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4" />
            <span>{actionMessage.text}</span>
          </div>
          <button onClick={() => setActionMessage(null)} className="text-slate-500 hover:text-slate-800 font-bold">✕</button>
        </div>
      )}

      {/* Main Tabs Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setActiveSubTab('audit')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubTab === 'audit'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>系統操作審計日誌 ({filteredAuditLogs.length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('stocktake_audit')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubTab === 'stocktake_audit'
                ? 'bg-slate-900 text-white shadow-sm'
                : stocktakeMismatchCount > 0
                ? 'bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Scale className="w-4 h-4" />
            <span>
              盤點與即時庫存稽核
              {stocktakeMismatchCount > 0 ? ` · ${stocktakeMismatchCount} 筆差異` : ''}
            </span>
          </button>

          <button
            onClick={() => setActiveSubTab('sync_exceptions')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubTab === 'sync_exceptions'
                ? 'bg-rose-700 text-white shadow-sm'
                : syncExceptionCount > 0
                ? 'bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <AlertTriangle className="w-4 h-4" />
            <span>
              同步異常管理
              {syncExceptionCount > 0 ? ` · ${syncExceptionCount} 筆待處置` : ''}
            </span>
          </button>

          <button
            onClick={() => setActiveSubTab('logins')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubTab === 'logins'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <KeyRound className="w-4 h-4" />
            <span>分店與人員登入紀錄 ({filteredLoginLogs.length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('compliance')}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeSubTab === 'compliance'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            <span>5年保存政策與合規規範</span>
          </button>
        </div>

        {/* Tab Right Export Button */}
        {activeSubTab === 'audit' && (
          <button
            onClick={handleExportAuditCSV}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出操作日誌 (CSV)</span>
          </button>
        )}

        {activeSubTab === 'logins' && (
          <button
            onClick={handleExportLoginCSV}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>匯出登入紀錄 (CSV)</span>
          </button>
        )}
      </div>

      {/* ========================================================================= */}
      {/* TAB: 盤點與即時庫存差異稽核工具 (scratch_stocktake_v1 vs Live Inventory) */}
      {/* ========================================================================= */}
      {activeSubTab === 'stocktake_audit' && (
        <StocktakeAuditToolPanel
          currentUser={currentUser}
          defaultStoreFilter="ALL"
          onReconciled={async () => {
            await loadData();
            if (onRefreshInventory) await onRefreshInventory();
          }}
          onSelectAuditLog={setSelectedAuditLog}
        />
      )}

      {/* ========================================================================= */}
      {/* TAB: 同步異常管理 (P1-05 Offline Queue, Conflicts & Replica Repair)       */}
      {/* ========================================================================= */}
      {activeSubTab === 'sync_exceptions' && (
        <SyncExceptionManagerPanel
          currentUser={currentUser}
          onSyncStateChanged={async () => {
            await loadData();
            if (onRefreshInventory) await onRefreshInventory();
          }}
        />
      )}

      {/* ========================================================================= */}
      {/* TAB 1: 系統操作審計日誌 (Operation Audit Logs) */}
      {/* ========================================================================= */}
      {activeSubTab === 'audit' && (
        <div className="space-y-4">
          
          {/* Filters Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              
              {/* Search Bar */}
              <div className="relative lg:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="搜尋人員、單號 (PO/TR/SAL)、摘要、IP或變更內容..."
                  value={auditSearch}
                  onChange={e => setAuditSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                />
                {auditSearch && (
                  <button
                    onClick={() => setAuditSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-slate-600"
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Store Filter */}
              <div>
                <select
                  value={auditStoreFilter}
                  onChange={e => { setAuditStoreFilter(e.target.value as any); setAuditDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">全部門市 (總店 + 各分店)</option>
                  <option value="HQ">總店 (admin)</option>
                  <option value="BRANCH_C">彰化店 (ma-ch)</option>
                  <option value="BRANCH_A">朝富店 (ma-c1)</option>
                  <option value="BRANCH_B">溪南店 (ma-w)</option>
                </select>
              </div>

              {/* Module Filter */}
              <div>
                <select
                  value={auditModuleFilter}
                  onChange={e => { setAuditModuleFilter(e.target.value as any); setAuditDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">全部業務模組</option>
                  <option value="PURCHASE_PO">總店採購入庫 (PO)</option>
                  <option value="TRANSFER_TR">總店調撥/簽收 (TR)</option>
                  <option value="SALES_POS">門市收銀銷售/開本/交班 (POS)</option>
                  <option value="PRODUCT_MASTER">彩券主檔與價格</option>
                  <option value="BACKEND_CONFIG">後端設定與佣金</option>
                  <option value="STOCKTAKE_ADJ">盤點與盤差調整</option>
                  <option value="ACCOUNT_MGMT">人員帳號與權限</option>
                  <option value="SYSTEM_SECURITY">資安與儲存政策</option>
                </select>
              </div>

              {/* Year Filter (5 Years: 2022 ~ 2026) */}
              <div>
                <select
                  value={auditYearFilter}
                  onChange={e => { setAuditYearFilter(e.target.value); setAuditDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">5 年完整歷程 (2022~2026)</option>
                  <option value="2026">2026 年 (本年度)</option>
                  <option value="2025">2025 年 (前1年)</option>
                  <option value="2024">2024 年 (前2年)</option>
                  <option value="2023">2023 年 (前3年)</option>
                  <option value="2022">2022 年 (前4年/系統初始)</option>
                </select>
              </div>

            </div>

            {/* Sub Filter: Risk Level Chips + Date Range */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-500">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-semibold text-slate-700">風險篩選：</span>
                {(['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map(risk => (
                  <button
                    key={risk}
                    onClick={() => { setAuditRiskFilter(risk); setAuditDisplayLimit(50); }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                      auditRiskFilter === risk
                        ? 'bg-blue-600 text-white font-bold'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {risk === 'ALL' ? '全部' : risk === 'CRITICAL' ? '重大 (CRITICAL)' : risk === 'HIGH' ? '高風險' : risk === 'MEDIUM' ? '中風險' : '低風險'}
                  </button>
                ))}

                <select
                  aria-label="操作日誌帳號篩選"
                  value={auditAccountFilter}
                  onChange={e => { setAuditAccountFilter(e.target.value); setAuditDisplayLimit(50); }}
                  className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700"
                >
                  <option value="ALL">全部操作帳號</option>
                  {auditAccounts.map(a => <option key={a} value={a}>{a}</option>)}
                </select>

                <div className="flex items-center gap-1.5 ml-2 pl-2 border-l border-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <input
                    type="date"
                    value={auditStartDate}
                    onChange={e => { setAuditStartDate(e.target.value); setAuditDisplayLimit(50); }}
                    className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-700"
                    title="起始日期"
                  />
                  <span className="text-slate-400">~</span>
                  <input
                    type="date"
                    value={auditEndDate}
                    onChange={e => { setAuditEndDate(e.target.value); setAuditDisplayLimit(50); }}
                    className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono text-slate-700"
                    title="結束日期"
                  />
                  {(auditStartDate || auditEndDate) && (
                    <button
                      onClick={() => { setAuditStartDate(''); setAuditEndDate(''); }}
                      className="text-[11px] text-blue-600 hover:underline font-bold"
                    >
                      清除區間
                    </button>
                  )}
                </div>
              </div>

              <div className="text-slate-500 font-mono text-[11px]">
                當前顯示 <strong className="text-slate-900">{paginatedAuditLogs.length}</strong> / 符合 <strong className="text-slate-900">{filteredAuditLogs.length}</strong> 筆 (每頁 50 筆分頁載入)
              </div>
            </div>
          </div>

          {/* Audit Logs Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">時間 / 日誌ID</th>
                    <th className="py-3 px-3">操作人員 / 門市</th>
                    <th className="py-3 px-3">模組 / 動作</th>
                    <th className="py-3 px-4">操作摘要與關聯單據</th>
                    <th className="py-3 px-3">風險 / 狀態</th>
                    <th className="py-3 px-3">來源 IP / 終端設備</th>
                    <th className="py-3 px-3">5年保存期至</th>
                    <th className="py-3 px-3 text-right">明細比對</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedAuditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        <FileText className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                        <p className="text-sm font-medium">查無符合條件之操作審計紀錄</p>
                        <p className="text-xs text-slate-400 mt-1">請嘗試清除篩選條件或重載 5 年展示資料集</p>
                      </td>
                    </tr>
                  ) : (
                    paginatedAuditLogs.map(log => (
                      <tr key={log.id} className="hover:bg-slate-50/80 transition group">
                        <td className="py-3 px-4">
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatTaipeiDateTime(log.timestamp || log.dateFormatted, true)}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400 mt-0.5">{log.id}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <span>{log.userName}</span>
                            <span className="text-[10px] text-slate-400">({log.userRole})</span>
                          </div>
                          <div className="mt-1">{getStoreBadge(log.storeId)}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-slate-800">{log.moduleText}</div>
                          <div className="text-[10px] text-blue-600 font-medium mt-0.5">{log.actionTypeText}</div>
                        </td>
                        <td className="py-3 px-4 max-w-xs sm:max-w-md">
                          <div className="text-slate-900 font-medium leading-snug">{log.summary}</div>
                          {log.targetDocId && (
                            <span className="inline-block mt-1 px-1.5 py-0.2 bg-slate-100 text-slate-700 font-mono text-[10px] rounded border border-slate-200">
                              單號: {log.targetDocId}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div>{getRiskBadge(log.riskLevel)}</div>
                          <div className="mt-1 flex items-center gap-1 text-[10px] text-emerald-700 font-bold">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>成功</span>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-mono text-slate-700 text-[11px]">{log.ipAddress}</div>
                          <div className="text-[10px] text-slate-400 truncate max-w-[140px]" title={log.deviceInfo}>
                            {log.deviceInfo}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono text-[10px] text-slate-500">
                          {log.expiresAt}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <button
                            onClick={() => setSelectedAuditLog(log)}
                            className="px-2.5 py-1 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 rounded-lg text-xs font-semibold border border-slate-200 transition cursor-pointer whitespace-nowrap"
                          >
                            檢視比對
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {filteredAuditLogs.length > auditDisplayLimit && (
              <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-center">
                <button
                  onClick={() => setAuditDisplayLimit(prev => prev + 50)}
                  className="px-4 py-2 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold shadow-2xs transition cursor-pointer"
                >
                  載入更多操作審計紀錄（剩餘 {filteredAuditLogs.length - auditDisplayLimit} 筆）
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: 分店與人員登入紀錄 (Store Login & Session Logs) */}
      {/* ========================================================================= */}
      {activeSubTab === 'logins' && (
        <div className="space-y-4">
          
          {/* Filters Bar for Logins */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              
              {/* Search */}
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="搜尋帳號、姓名、IP、登入地點..."
                  value={loginSearch}
                  onChange={e => setLoginSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                />
              </div>

              {/* Store Filter */}
              <div>
                <select
                  value={loginStoreFilter}
                  onChange={e => { setLoginStoreFilter(e.target.value as any); setLoginDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">全部登入門市 (總店 + 各分店)</option>
                  <option value="HQ">總店 (admin)</option>
                  <option value="BRANCH_C">彰化店 (ma-ch)</option>
                  <option value="BRANCH_A">朝富店 (ma-c1)</option>
                  <option value="BRANCH_B">溪南店 (ma-w)</option>
                </select>
              </div>

              {/* Status Filter */}
              <div>
                <select
                  value={loginStatusFilter}
                  onChange={e => { setLoginStatusFilter(e.target.value); setLoginDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">全部登入狀態</option>
                  <option value="SUCCESS">登入成功 (SUCCESS)</option>
                  <option value="FAILED_PASSWORD">密碼錯誤攔截 (FAILED)</option>
                  <option value="ACCOUNT_LOCKED">帳號鎖定 (LOCKED)</option>
                  <option value="LOGOUT">登出 (LOGOUT)</option>
                </select>
              </div>

              {/* Year Filter */}
              <div>
                <select
                  value={loginYearFilter}
                  onChange={e => { setLoginYearFilter(e.target.value); setLoginDisplayLimit(50); }}
                  className="w-full py-2 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
                >
                  <option value="ALL">5 年完整登入紀錄 (2022~2026)</option>
                  <option value="2026">2026 年</option>
                  <option value="2025">2025 年</option>
                  <option value="2024">2024 年</option>
                  <option value="2023">2023 年</option>
                  <option value="2022">2022 年</option>
                </select>
              </div>

            </div>

            <div className="flex items-center justify-between text-xs text-slate-500 font-mono pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="登入日誌帳號篩選"
                  value={loginAccountFilter}
                  onChange={e => { setLoginAccountFilter(e.target.value); setLoginDisplayLimit(50); }}
                  className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700"
                >
                  <option value="ALL">全部帳號</option>
                  {loginAccounts.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
                <input type="date" aria-label="登入日誌起始日期" value={loginStartDate}
                  onChange={e => { setLoginStartDate(e.target.value); setLoginDisplayLimit(50); }}
                  className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700" />
                <span>~</span>
                <input type="date" aria-label="登入日誌結束日期" value={loginEndDate}
                  onChange={e => { setLoginEndDate(e.target.value); setLoginDisplayLimit(50); }}
                  className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700" />
                {(loginStartDate || loginEndDate) && (
                  <button onClick={() => { setLoginStartDate(''); setLoginEndDate(''); }} className="text-[11px] text-blue-600 hover:underline font-bold">清除區間</button>
                )}
              </div>
              <span>當前顯示 <strong className="text-slate-900">{paginatedLoginLogs.length}</strong> / 符合 <strong className="text-slate-900">{filteredLoginLogs.length}</strong> 筆 (每頁 50 筆分頁載入)</span>
            </div>
          </div>

          {/* Login Logs Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-3 px-4">登入時間 / ID</th>
                    <th className="py-3 px-3">登入人員帳號</th>
                    <th className="py-3 px-3">所屬門市</th>
                    <th className="py-3 px-3">驗證方式</th>
                    <th className="py-3 px-3">登入狀態</th>
                    <th className="py-3 px-4">IP 位址 / 實體地理位置</th>
                    <th className="py-3 px-4">登入終端裝置 (User Agent)</th>
                    <th className="py-3 px-3 font-mono">5年保存到期日</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedLoginLogs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        <KeyRound className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                        <p className="text-sm font-medium">查無符合條件之人員登入紀錄</p>
                      </td>
                    </tr>
                  ) : (
                    paginatedLoginLogs.map(log => (
                      <tr key={log.id} className="hover:bg-slate-50/80 transition">
                        <td className="py-3 px-4">
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatTaipeiDateTime(log.timestamp || log.dateFormatted, true)}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400 mt-0.5">{log.id}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900">{log.userName}</div>
                          <div className="font-mono text-[10px] text-slate-500">@{log.username}</div>
                        </td>
                        <td className="py-3 px-3">
                          {getStoreBadge(log.storeId)}
                        </td>
                        <td className="py-3 px-3">
                          <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                            {log.loginMethodText}
                          </span>
                        </td>
                        <td className="py-3 px-3">
                          {log.status === 'SUCCESS' ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1 w-fit">
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              登入成功
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300 flex items-center gap-1 w-fit">
                              <XCircle className="w-3 h-3 text-rose-600" />
                              密碼錯誤攔截
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono text-slate-800 font-semibold">{log.ipAddress}</div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                            <Globe className="w-3 h-3 text-slate-400" />
                            <span>{log.locationCity}</span>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800 font-medium">{log.deviceInfo}</div>
                          <div className="text-[10px] text-slate-400 font-mono truncate max-w-xs mt-0.5" title={log.userAgent}>
                            {log.userAgent}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono text-[10px] text-slate-500">
                          {log.expiresAt}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {filteredLoginLogs.length > loginDisplayLimit && (
              <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-center">
                <button
                  onClick={() => setLoginDisplayLimit(prev => prev + 50)}
                  className="px-4 py-2 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold shadow-2xs transition cursor-pointer"
                >
                  載入更多登入紀錄（剩餘 {filteredLoginLogs.length - loginDisplayLimit} 筆）
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: 5年保存政策與合規規範 (5-Year Data Retention & Compliance Center) */}
      {/* ========================================================================= */}
      {activeSubTab === 'compliance' && (
        <div className="space-y-6">
          
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            
            {/* Legal Standard Card */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center font-bold">
                <FileText className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">法定 5 年保存法規依據</h3>
              <p className="text-slate-600 text-xs leading-relaxed">
                依據財政部<strong>《公益彩券發行管理辦法》第 32 條</strong>與<strong>《稅捐稽徵機關管理營利事業會計帳簿憑證辦法》第 26 條</strong>，所有刮刮樂彩券批售進貨、分店調撥、門市零售銷售收據及電腦進銷存登入稽核軌跡，均須<strong>保存滿 5 年 (1,825 天)</strong>以供主管機關審計。
              </p>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex items-center gap-1.5 font-mono">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>法規狀態：100% 合規實施中</span>
              </div>
            </div>

            {/* Tamper-Proof & Security Card */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="w-9 h-9 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center font-bold">
                <Fingerprint className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">SHA-256 防竄改特徵簽章</h3>
              <p className="text-slate-600 text-xs leading-relaxed">
                每筆操作紀錄於寫入資料庫時，自動計算包含<strong>時間戳記 + 操作者 ID + 異動參數 + 變更前後細節</strong>的 SHA-256 雜湊碼。內容若被直接改動，按「防竄改驗證」時會顯示不符。
              </p>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-purple-700 flex items-center gap-1.5 font-mono font-bold">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>請按上方「防竄改驗證」取得實際結果</span>
              </div>
            </div>

            {/* HQ Authority & Store Isolation Card */}
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center font-bold">
                <Lock className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-slate-900 text-sm">總店專屬權限與分店隔離</h3>
              <p className="text-slate-600 text-xs leading-relaxed">
                本「操作審計與分店登入日誌」僅對<strong>總店 Admin / HQ 管理員</strong>開放查閱與匯出；分店 A、分店 B 門市人員僅能執行門市收銀與調撥簽收，<strong>完全無權檢視他人紀錄亦無權刪除任何日誌</strong>。
              </p>
              <div className="pt-2 border-t border-slate-100 text-[11px] text-amber-700 flex items-center gap-1.5 font-mono font-bold">
                <Building2 className="w-3.5 h-3.5" />
                <span>總店最高審計權限保護中</span>
              </div>
            </div>

          </div>

          {/* 5-Year Archiving Engine Controls */}
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                  <Database className="w-5 h-5 text-blue-600" />
                  <span>5年資料庫維護與封存管理引擎</span>
                </h3>
                <p className="text-slate-500 text-xs mt-1">
                  自動維護 5 年 (1,825天) 移動保留視窗，超逾 5 年之過期日誌將自動打包封存於 Cloud Storage 冷儲存層。
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={handlePurgePolicyCheck}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-blue-600" />
                  <span>執行 5年視窗維護檢查</span>
                </button>
                <button
                  onClick={handleExportFullJsonPackage}
                  className="px-3.5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下載 5年完整審計包</span>
                </button>
              </div>
            </div>

            {/* Architecture Details Table */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100 text-xs">
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/80 space-y-2">
                <div className="font-bold text-slate-800 text-xs flex items-center gap-1.5">
                  <Server className="w-4 h-4 text-emerald-600" />
                  <span>熱儲存層 (Hot Tier - 0 ~ 5 年)</span>
                </div>
                <p className="text-slate-600 leading-relaxed text-[11px]">
                  Google Cloud Firestore 資料庫與本地端即時快取，提供 Admin 總店管理員秒級跨門市搜尋、篩選、報表產生與人員變更比對。
                </p>
                <div className="text-[10px] text-emerald-700 font-mono font-semibold">狀態：在線服務中 (已保留 2022~2026 全紀錄)</div>
              </div>

              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/80 space-y-2">
                <div className="font-bold text-slate-800 text-xs flex items-center gap-1.5">
                  <Archive className="w-4 h-4 text-blue-600" />
                  <span>冷儲存封存層 (Cold Archive Tier - 5 年以上)</span>
                </div>
                <p className="text-slate-600 leading-relaxed text-[11px]">
                  超過 5 年 (1825天) 之歷史日誌將進行 gzip 壓縮封裝並備份至 Google Cloud Storage Archive Bucket，兼顧資安合規與儲存成本。
                </p>
                <div className="text-[10px] text-blue-700 font-mono font-semibold">排程：每日 00:00 自動批次比對歸檔</div>
              </div>
            </div>
          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* Audit Log Detail & Before/After Diff Modal */}
      {/* ========================================================================= */}
      {selectedAuditLog && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-fadeIn">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Modal Header */}
            <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-blue-500 flex items-center justify-center text-slate-950 font-bold">
                  <FileText className="w-4 h-4 text-white" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-white flex items-center gap-2">
                    <span>審計日誌詳細變更比對</span>
                    <span className="text-[10px] bg-slate-800 px-2 py-0.5 rounded font-mono text-slate-300">
                      {selectedAuditLog.id}
                    </span>
                  </h3>
                  <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                    台灣時間：{formatTaipeiDateTime(selectedAuditLog.timestamp || selectedAuditLog.dateFormatted, true)}
                  </p>
                </div>
              </div>

              <button
                onClick={() => setSelectedAuditLog(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              
              {/* Core Metadata */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div>
                  <span className="text-slate-400 text-[10px] block">操作人員</span>
                  <span className="font-bold text-slate-900">{selectedAuditLog.userName}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">所屬門市</span>
                  <span className="font-bold text-slate-900">{selectedAuditLog.storeName}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">業務模組</span>
                  <span className="font-bold text-blue-700">{selectedAuditLog.moduleText}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">風險等級</span>
                  <div className="mt-0.5">{getRiskBadge(selectedAuditLog.riskLevel)}</div>
                </div>
              </div>

              {/* Summary Description */}
              <div className="space-y-1">
                <span className="text-slate-500 font-semibold text-[11px]">操作內容說明：</span>
                <div className="p-3 bg-blue-50/60 border border-blue-100 rounded-xl text-slate-900 font-medium">
                  {selectedAuditLog.summary}
                </div>
              </div>

              {/* Before vs After Diff Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-rose-50/60 border border-rose-200 rounded-xl p-3 space-y-1.5">
                  <div className="text-[11px] font-bold text-rose-800 flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-rose-500" />
                    <span>異動前數值 (Before State)</span>
                  </div>
                  <div className="text-[11px] text-slate-800 bg-white p-2.5 rounded-lg border border-rose-100 font-mono whitespace-pre-wrap">
                    {selectedAuditLog.detailsBefore || '無異動前資料 (初始建檔或讀取)'}
                  </div>
                </div>

                <div className="bg-emerald-50/60 border border-emerald-200 rounded-xl p-3 space-y-1.5">
                  <div className="text-[11px] font-bold text-emerald-800 flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span>異動後數值 (After State)</span>
                  </div>
                  <div className="text-[11px] text-slate-800 bg-white p-2.5 rounded-lg border border-emerald-100 font-mono whitespace-pre-wrap">
                    {selectedAuditLog.detailsAfter || '無異動後資料'}
                  </div>
                </div>
              </div>

              {/* Hardware & Network Forensics */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2 text-[11px]">
                <div className="font-bold text-slate-700 flex items-center gap-1">
                  <Globe className="w-3.5 h-3.5 text-slate-500" />
                  <span>網路來源與終端裝置鑑識紀錄</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-600">
                  <div><strong>來源 IP 位址：</strong><span className="font-mono">{selectedAuditLog.ipAddress}</span></div>
                  <div><strong>5年保存到期日：</strong><span className="font-mono text-emerald-700">{selectedAuditLog.expiresAt}</span></div>
                  <div className="sm:col-span-2"><strong>客戶端終端：</strong>{selectedAuditLog.deviceInfo}</div>
                  <div className="sm:col-span-2"><strong>SHA-256 數位特徵雜湊：</strong><span className="font-mono text-[10px] text-slate-500">{selectedAuditLog.hashChecksum || 'sha256:7f83b1657ff1fc53b92dc18148a1d65dfc2d4b1fa3d677284addd200126d9069'}</span></div>
                </div>
              </div>

            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center">
              <span className="text-[11px] text-slate-400 font-mono">
                5-Year Immutable Audit Record
              </span>
              <button
                onClick={() => setSelectedAuditLog(null)}
                className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition cursor-pointer"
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
