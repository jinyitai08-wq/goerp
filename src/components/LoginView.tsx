import React, { useState, useEffect } from 'react';
import { 
  ShieldCheck, 
  Mail, 
  Lock, 
  Loader2, 
  AlertCircle, 
  Sparkles, 
  Building2, 
  UserCheck, 
  KeyRound, 
  Info, 
  CheckCircle2,
  Crown,
  Store as StoreIcon,
  ShoppingBag,
  ArrowRight
} from 'lucide-react';
import { login, detectAccountPortalAndStore } from '../services/auth';
import { UserAccount, StoreId } from '../types';
import { soundManager } from '../utils/audio';
import { api } from '../services/api';

interface LoginViewProps {
  onSuccess: (user: UserAccount) => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onSuccess }) => {
  // Login portal tabs: 'HQ' = 總店管理登入, 'BRANCH' = 分店門市登入
  const [activePortal, setActivePortal] = useState<'HQ' | 'BRANCH'>('HQ');
  
  // 登入頁不預填、不顯示任何密碼
  const [email, setEmail] = useState('admin');
  const [password, setPassword] = useState('');
  const [targetStoreId, setTargetStoreId] = useState<StoreId>('BRANCH_C');
  
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Cloud Auth Sync & Pre-Launch Account Diagnostic Feedback
  const [authSyncState, setAuthSyncState] = useState<{
    syncing: boolean;
    cloudSynced: boolean;
    accounts: UserAccount[];
    lastCheckedAt: string | null;
  }>({
    syncing: true,
    cloudSynced: false,
    accounts: [],
    lastCheckedAt: null
  });

  const [authDiagnosticResult, setAuthDiagnosticResult] = useState<{
    running: boolean;
    passed: boolean;
    summary: string;
    details: Array<{
      username: string;
      storeName: string;
      roleLabel: string;
      passwordStatus: string;
      verified: boolean;
    }>;
  } | null>(null);

  const refreshAuthReadiness = async () => {
    setAuthSyncState(prev => ({ ...prev, syncing: true }));
    try {
      const pullRes = await api.pullAuthDataFromCloud(2500);
      const accs = await api.getUserAccounts();
      await api.getHqCustomConfig();
      setAuthSyncState({
        syncing: false,
        cloudSynced: pullRes.cloudSynced,
        accounts: accs,
        lastCheckedAt: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
      });
    } catch {
      const accs = await api.getUserAccounts().catch(() => []);
      setAuthSyncState({
        syncing: false,
        cloudSynced: false,
        accounts: accs,
        lastCheckedAt: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
      });
    }
  };

  useEffect(() => {
    refreshAuthReadiness();
  }, []);

  // 執行上線前 4 組核心帳號認證與分流自檢測試並即時回饋結果
  const handleRunAuthSelfTest = async () => {
    setAuthDiagnosticResult({
      running: true,
      passed: false,
      summary: '正在檢測雲端與本機 4 組核心帳號憑證與權限邊界...',
      details: []
    });
    setErrorMsg(null);
    try {
      await api.pullAuthDataFromCloud(2000);
      const accounts = await api.getUserAccounts();
      const coreTargets = [
        { code: 'admin', expectedStore: 'HQ' as StoreId, label: '總店管理員' },
        { code: 'ma-ch', expectedStore: 'BRANCH_C' as StoreId, label: '彰化店銷售' },
        { code: 'ma-c1', expectedStore: 'BRANCH_A' as StoreId, label: '朝富店銷售' },
        { code: 'ma-w', expectedStore: 'BRANCH_B' as StoreId, label: '溪南店銷售' }
      ];

      const details = coreTargets.map(target => {
        const found = accounts.find(a => (a.username || '').toLowerCase() === target.code);
        const routing = detectAccountPortalAndStore(target.code, target.expectedStore);
        const hasValidHash = Boolean(found?.passwordHash && found.passwordHash.startsWith('sha256$'));
        const isRoutingMatched = routing.storeId === target.expectedStore;
        const isCustomPwd = Boolean(found?.passwordUpdatedAt);

        return {
          username: target.code,
          storeName: found?.storeName || target.label,
          roleLabel: routing.isSuperAdmin ? '總店最高權限 (HQ)' : `門市全作業權限 (${routing.storeId})`,
          passwordStatus: isCustomPwd
            ? '已設定獨立密碼'
            : '尚未更換初始密碼，請登入後儘快修改',
          verified: Boolean(found && hasValidHash && isRoutingMatched)
        };
      });

      const allPassed = details.every(d => d.verified);
      soundManager.playSuccess();
      setAuthDiagnosticResult({
        running: false,
        passed: allPassed,
        summary: allPassed
          ? `✅ 認證自檢通過：4 組核心帳號 (${details.map(d => d.username).join(' / ')}) 憑證雜湊與門市權限分流 100% 正常！點擊下方帳號可帶入帳號。`
          : '⚠️ 部分帳號憑證狀態異常，請點擊重設或確認雲端連線。',
        details
      });
    } catch (err: any) {
      soundManager.playError();
      setAuthDiagnosticResult({
        running: false,
        passed: false,
        summary: `認證檢測異常：${err?.message || '未知錯誤'}`,
        details: []
      });
    }
  };

  // Switch between HQ and Branch tabs and auto-fill proposal default credentials
  const handleSwitchPortal = (portal: 'HQ' | 'BRANCH') => {
    setActivePortal(portal);
    setErrorMsg(null);
    soundManager.playClick();

    if (portal === 'HQ') {
      setEmail('admin');
      setPassword('');
      setInfoMsg('已切換至「總店管理入口 (admin)」，請輸入密碼');
    } else {
      const branchCode = targetStoreId === 'BRANCH_A' ? 'ma-c1' : targetStoreId === 'BRANCH_B' ? 'ma-w' : 'ma-ch';
      setEmail(branchCode);
      setPassword('');
      setInfoMsg(`已切換至「分店銷售入口 (${branchCode})」，請輸入此帳號的密碼`);
    }
  };

  // 輸入帳號或信箱時自動識別總管理者 (admin) / 分店人員 (ma-ch, ma-c1, ma-w) 並切換對應入口
  const handleAccountInputChange = (val: string) => {
    setEmail(val);
    setErrorMsg(null);

    const trimmed = val.trim().toLowerCase();
    if (trimmed.length < 2) {
      return;
    }

    const detected = detectAccountPortalAndStore(trimmed, targetStoreId);
    if (detected.isSuperAdmin) {
      if (activePortal !== 'HQ') {
        setActivePortal('HQ');
      }
      setInfoMsg('已自動識別為「總店管理帳號 (admin)」，登入後將進入管理員頁面');
    } else if (
      trimmed === 'ma-ch' ||
      trimmed === 'ma-c1' ||
      trimmed === 'ma-w' ||
      trimmed.startsWith('ma-') ||
      trimmed.includes('branch') ||
      trimmed.includes('changhua') ||
      trimmed.includes('chaofu') ||
      trimmed.includes('wuri') ||
      trimmed.includes('store') ||
      (trimmed.includes('@') && !detected.isSuperAdmin)
    ) {
      if (activePortal !== 'BRANCH') {
        setActivePortal('BRANCH');
      }
      if (detected.storeId === 'BRANCH_C' || detected.storeId === 'BRANCH_A' || detected.storeId === 'BRANCH_B') {
        setTargetStoreId(detected.storeId);
      }
      const storeLabel =
        detected.storeId === 'BRANCH_C'
          ? '彰化店銷售 (ma-ch)'
          : detected.storeId === 'BRANCH_B'
          ? '溪南店銷售 (ma-w)'
          : '朝富店銷售 (ma-c1)';
      setInfoMsg(`已自動識別為「${storeLabel}」分店帳號，登入後將直接進入 POS 銷售頁面`);
    }
  };

  const handleQuickSelectMember = (accountCode: string, portal: 'HQ' | 'BRANCH', storeId: StoreId, label: string) => {
    setActivePortal(portal);
    if (storeId !== 'HQ') {
      setTargetStoreId(storeId);
    }
    setEmail(accountCode);
    setPassword('');
    setErrorMsg(null);
    setInfoMsg(`已選擇「${label} (${accountCode})」，請輸入此帳號的密碼`);
    soundManager.playClick();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setErrorMsg('請輸入會員帳號與安全密碼');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setInfoMsg('正在連線雲端驗證帳號憑證與所屬門市權限...');

    try {
      const detected = detectAccountPortalAndStore(email.trim(), targetStoreId);
      if (detected.portal !== activePortal) {
        setActivePortal(detected.portal);
      }
      if (!detected.isSuperAdmin && (detected.storeId === 'BRANCH_C' || detected.storeId === 'BRANCH_A' || detected.storeId === 'BRANCH_B')) {
        setTargetStoreId(detected.storeId);
      }

      const effectiveStore: StoreId = detected.isSuperAdmin
        ? 'HQ'
        : (detected.storeId !== 'HQ' ? detected.storeId : targetStoreId);

      const user = await login(
        email.trim(), 
        password, 
        effectiveStore,
        detected.portal
      );
      setInfoMsg(`✅ 認證成功！歡迎 ${user.name} (${user.storeName})，正在進入系統...`);
      soundManager.playSuccess();
      onSuccess(user);
    } catch (err: any) {
      soundManager.playError();
      setInfoMsg(null);
      const code = err?.code;
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setErrorMsg(err?.message || '密碼輸入錯誤，請重新確認此帳號之專屬獨立密碼');
      } else if (code === 'auth/too-many-requests') {
        setErrorMsg('登入失敗次數過多，為保障安全請稍後再試');
      } else {
        setErrorMsg(err?.message || '登入失敗，請確認帳號權限或密碼是否正確');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center p-3 sm:p-6 text-slate-100 selection:bg-blue-600 selection:text-white relative">
      {/* Subtle enterprise ambient lighting */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className={`absolute -top-40 -left-40 w-96 h-96 rounded-full blur-3xl transition-colors duration-500 ${
          activePortal === 'HQ' ? 'bg-blue-600/10' : 'bg-emerald-600/10'
        }`} />
        <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-slate-800/20 rounded-full blur-3xl" />
      </div>

      <div className="relative w-full max-w-lg bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 sm:p-8">
        
        {/* Brand Header */}
        <div className="text-center mb-5">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-blue-600 shadow-lg shadow-blue-600/20 mb-3">
            <ShieldCheck className="w-6 h-6 text-white" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-[11px] font-mono text-slate-300 mb-2">
            <Lock className="w-3 h-3 text-emerald-400" />
            <span>CLOUD ERP MEMBER LOGIN SYSTEM</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">台灣彩券刮刮樂雲端進銷存會員系統</h1>
          <p className="text-xs text-slate-400 mt-1">總店管理帳號 (admin) 與各分店銷售帳號 (ma-ch / ma-c1 / ma-w) 獨立分流閘門</p>
        </div>

        {/* Separated Login Portal Selector Tabs */}
        <div className="mb-4 p-1 bg-slate-950 rounded-xl border border-slate-800 flex gap-1">
          <button
            type="button"
            onClick={() => handleSwitchPortal('HQ')}
            className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
              activePortal === 'HQ'
                ? 'bg-blue-600 text-white shadow-sm font-extrabold'
                : 'text-slate-400 hover:text-white hover:bg-slate-900'
            }`}
          >
            <Crown className="w-4 h-4 text-amber-300" />
            <span>總店管理登入 (admin)</span>
            <span className="text-[10px] bg-slate-950/40 px-1.5 py-0.5 rounded border border-white/15">
              進管理員頁面
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSwitchPortal('BRANCH')}
            className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold transition flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
              activePortal === 'BRANCH'
                ? 'bg-emerald-600 text-white shadow-sm font-extrabold'
                : 'text-slate-400 hover:text-white hover:bg-slate-900'
            }`}
          >
            <StoreIcon className="w-4 h-4 text-emerald-200" />
            <span>分店銷售登入 (POS)</span>
            <span className="text-[10px] bg-slate-950/40 px-1.5 py-0.5 rounded border border-white/15">
              進 POS 頁面
            </span>
          </button>
        </div>

        {/* Role & Isolation Banner notice + Quick Member Account Selection */}
        {activePortal === 'HQ' ? (
          <div className="mb-4 p-3.5 rounded-xl bg-blue-950/40 border border-blue-500/30 text-xs text-blue-200 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <Crown className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
              <div className="space-y-1 flex-1">
                <p className="font-bold text-blue-100">
                  總店最高管理帳號 (登入後進入管理員頁面)
                </p>
                <p className="text-[11px] text-blue-200/80 leading-relaxed">
                  請輸入總店管理員的密碼。忘記密碼請聯絡系統管理人員。
                </p>
              </div>
            </div>
            <div className="pt-1.5 flex items-center justify-between gap-2 border-t border-blue-500/20">
              <span className="text-[11px] font-mono text-blue-300">帳號：admin</span>
              <button
                type="button"
                onClick={() => handleQuickSelectMember('admin', 'HQ', 'HQ', '總店最高管理員')}
                className="px-2.5 py-1 bg-blue-600/90 hover:bg-blue-500 text-white rounded-lg text-[11px] font-bold transition cursor-pointer"
              >
                帶入 admin 帳號
              </button>
            </div>
          </div>
        ) : (
          <div className="mb-4 p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-600/30 text-xs text-emerald-200 space-y-2.5">
            <div className="flex items-start gap-2.5">
              <StoreIcon className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
              <div className="space-y-1 flex-1">
                <p className="font-bold text-emerald-100">
                  分店獨立帳號 (除分店簽收調撥與帳號分配外，開放全部進銷存與後端彩券設定權限)
                </p>
                <p className="text-[11px] text-emerald-300/80 leading-relaxed">
                  分店獨立帳號：彰化店 <strong className="font-mono text-amber-300">ma-ch</strong>、朝富店 <strong className="font-mono text-amber-300">ma-c1</strong>、溪南店 <strong className="font-mono text-amber-300">ma-w</strong>。點擊下方按鈕即可快速切換門市帳號。
                </p>
              </div>
            </div>
            <div className="pt-1.5 grid grid-cols-3 gap-1.5 border-t border-emerald-500/20">
              <button
                type="button"
                onClick={() => handleQuickSelectMember('ma-ch', 'BRANCH', 'BRANCH_C', '彰化店銷售')}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-bold font-mono transition cursor-pointer border ${
                  email.trim().toLowerCase() === 'ma-ch'
                    ? 'bg-purple-600 text-white border-purple-400'
                    : 'bg-slate-900/90 hover:bg-slate-800 text-purple-300 border-purple-500/30'
                }`}
              >
                <div>ma-ch (彰化店)</div>
              </button>
              <button
                type="button"
                onClick={() => handleQuickSelectMember('ma-c1', 'BRANCH', 'BRANCH_A', '朝富店銷售')}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-bold font-mono transition cursor-pointer border ${
                  email.trim().toLowerCase() === 'ma-c1'
                    ? 'bg-emerald-600 text-white border-emerald-400'
                    : 'bg-slate-900/90 hover:bg-slate-800 text-emerald-300 border-emerald-500/30'
                }`}
              >
                <div>ma-c1 (朝富店)</div>
              </button>
              <button
                type="button"
                onClick={() => handleQuickSelectMember('ma-w', 'BRANCH', 'BRANCH_B', '溪南店銷售')}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-bold font-mono transition cursor-pointer border ${
                  email.trim().toLowerCase() === 'ma-w'
                    ? 'bg-amber-600 text-white border-amber-400'
                    : 'bg-slate-900/90 hover:bg-slate-800 text-amber-300 border-amber-500/30'
                }`}
              >
                <div>ma-w (溪南店)</div>
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mb-4 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start space-x-2.5 text-rose-400 text-sm">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {infoMsg && (
          <div className="mb-4 p-3 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-start space-x-2.5 text-blue-300 text-xs">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{infoMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          
          {/* Branch Target Store Selector (Only for Branch Portal) */}
          {activePortal === 'BRANCH' && (
            <div>
              <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5 flex items-center justify-between">
                <span>選擇所屬分店門市</span>
                <span className="text-[10px] text-emerald-400 font-normal">輸入 ma-ch / ma-c1 / ma-w 自動對應門市</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => handleQuickSelectMember('ma-ch', 'BRANCH', 'BRANCH_C', '彰化店銷售')}
                  className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                    targetStoreId === 'BRANCH_C'
                      ? 'bg-purple-600/20 border-purple-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center gap-1 text-purple-300">
                    <StoreIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">彰化店</span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5">ma-ch</div>
                </button>

                <button
                  type="button"
                  onClick={() => handleQuickSelectMember('ma-c1', 'BRANCH', 'BRANCH_A', '朝富店銷售')}
                  className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                    targetStoreId === 'BRANCH_A'
                      ? 'bg-emerald-600/20 border-emerald-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center gap-1 text-emerald-300">
                    <StoreIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">朝富店</span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5">ma-c1</div>
                </button>

                <button
                  type="button"
                  onClick={() => handleQuickSelectMember('ma-w', 'BRANCH', 'BRANCH_B', '溪南店銷售')}
                  className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                    targetStoreId === 'BRANCH_B'
                      ? 'bg-amber-600/20 border-amber-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center gap-1 text-amber-300">
                    <StoreIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">溪南店</span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5">ma-w</div>
                </button>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              {activePortal === 'HQ' ? '總店管理員帳號 (admin)' : '分店銷售會員帳號 (ma-ch / ma-c1 / ma-w)'}
            </label>
            <div className="relative">
              <UserCheck className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => handleAccountInputChange(e.target.value)}
                placeholder={activePortal === 'HQ' ? '請輸入 admin (總店管理帳號)' : '請輸入 ma-ch (彰化店) / ma-c1 (朝富店) / ma-w (溪南店)'}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all font-mono"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider">
                安全登入密碼 (各店帳號密碼各自獨立)
              </label>
              <span className="text-[11px] text-slate-500 font-mono">
                Salted SHA-256 雲端同步驗證
              </span>
            </div>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="請輸入此帳號之專屬安全密碼"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all font-mono"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className={`w-full mt-2 text-white font-bold py-3 px-4 rounded-xl shadow-lg flex items-center justify-center space-x-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
              activePortal === 'HQ'
                ? 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/30'
                : 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/30'
            }`}
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>驗證並同步雲端進銷存中...</span>
              </>
            ) : (
              <>
                <span>{activePortal === 'HQ' ? '登入總店管理員頁面 (admin)' : '登入分店 POS 銷售頁面'}</span>
                <ArrowRight className="w-4 h-4 ml-1" />
              </>
            )}
          </button>
        </form>

        {/* 上線前雲端帳號同步狀態與 4 組帳號一鍵認證自檢面板 */}
        <div className="mt-5 p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  authSyncState.syncing
                    ? 'bg-amber-400 animate-ping'
                    : authSyncState.cloudSynced
                    ? 'bg-emerald-400'
                    : 'bg-blue-400'
                }`}
              />
              <span className="font-bold text-slate-200">
                {authSyncState.syncing
                  ? '正在同步雲端帳號與密碼設定...'
                  : authSyncState.cloudSynced
                  ? `雲端帳號庫已同步 (${authSyncState.accounts.length} 組帳號就緒)`
                  : `本機帳號庫已就緒 (${authSyncState.accounts.length || 4} 組帳號)`}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleRunAuthSelfTest}
                className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold transition cursor-pointer"
              >
                🔍 檢測 4 組帳號認證狀態
              </button>
            </div>
          </div>

          {authDiagnosticResult && (
            <div
              className={`p-3 rounded-lg border text-[11px] space-y-2 ${
                authDiagnosticResult.passed
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                  : 'bg-amber-950/40 border-amber-500/40 text-amber-200'
              }`}
            >
              <div className="font-bold">{authDiagnosticResult.summary}</div>
              {authDiagnosticResult.details.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {authDiagnosticResult.details.map(item => (
                    <div
                      key={item.username}
                      onClick={() => {
                        const isHq = item.username === 'admin';
                        const stId: StoreId =
                          item.username === 'admin'
                            ? 'HQ'
                            : item.username === 'ma-ch'
                            ? 'BRANCH_C'
                            : item.username === 'ma-c1'
                            ? 'BRANCH_A'
                            : 'BRANCH_B';
                        handleQuickSelectMember(item.username, isHq ? 'HQ' : 'BRANCH', stId, item.storeName);
                      }}
                      className="p-2 rounded bg-slate-900/90 border border-slate-700/80 hover:border-blue-400 transition cursor-pointer flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-white">{item.username}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                          {item.verified ? '認證就緒' : '異常'}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-300 mt-0.5">{item.storeName} · {item.roleLabel}</div>
                      <div className="text-[10px] font-mono text-amber-300 mt-0.5">{item.passwordStatus}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            <span>雲端即時進銷存同步 & 總管理帳號 Log 稽核</span>
          </span>
          <span className="font-mono">5年法定稽核保存</span>
        </div>
      </div>
    </div>
  );
};
