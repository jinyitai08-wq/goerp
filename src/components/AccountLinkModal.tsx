import React, { useState } from 'react';
import { 
  X, 
  Users, 
  Building2, 
  Shield, 
  CheckCircle, 
  ArrowRightLeft, 
  Key, 
  Phone, 
  Mail, 
  Edit2, 
  Save, 
  Plus, 
  Store as StoreIcon,
  Check,
  Lock,
  Smartphone,
  ShieldAlert,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  Trash2,
  AlertTriangle,
  RefreshCw,
  Sparkles,
  UserPlus,
  LogOut,
  KeyRound,
  Info
} from 'lucide-react';
import { UserAccount, StoreId, Store, UserPermissions, UserRole, OperationAuditLog, StoreLoginLog } from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { updateUserPassword, SALES_ONLY_PERMISSIONS } from '../services/auth';
import { BRANCH_FULL_PERMISSIONS, PURCHASER_PERMISSIONS, SALES_STAFF_PERMISSIONS, STAFF_DUTY_LABEL, StaffDuty, clampBranchPermissions, getStaffDuty } from '../services/permissions';

const DUTY_PERMISSIONS: Record<Exclude<StaffDuty, 'admin'>, UserPermissions> = {
  sales: SALES_STAFF_PERMISSIONS,
  purchaser: PURCHASER_PERMISSIONS,
  manager: BRANCH_FULL_PERMISSIONS
};
const DUTY_SHORT = { sales: '銷售', purchaser: '進貨', manager: '主管' } as const;
const STORE_SHORT: Record<StoreId, string> = { HQ: '總店', BRANCH_C: '彰化店', BRANCH_A: '朝富店', BRANCH_B: '溪南店' };

interface AccountLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: UserAccount;
  userAccounts: UserAccount[];
  stores: Store[];
  onSelectUser: (user: UserAccount) => void;
  onRefreshAccounts: () => void;
  onLogout?: () => void;
}

export const AccountLinkModal: React.FC<AccountLinkModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  userAccounts,
  stores,
  onSelectUser,
  onRefreshAccounts,
  onLogout
}) => {
  const isSuperAdmin =
    currentUser.role === 'admin' ||
    currentUser.role === 'hq_admin' ||
    (currentUser.username || '').trim().toLowerCase() === 'admin' ||
    (currentUser.email || '').trim().toLowerCase() === 'admin@jyt-aiems.com';
  const canManage = isSuperAdmin;

  const [activeModalTab, setActiveModalTab] = useState<'password' | 'accounts' | 'auth_logs'>(
    isSuperAdmin ? 'accounts' : 'password'
  );

  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editingPermissionsUserId, setEditingPermissionsUserId] = useState<string | null>(null);
  const [isCreatingAccount, setIsCreatingAccount] = useState(false);
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  // Self-service & Admin password management state
  const [targetPasswordUserId, setTargetPasswordUserId] = useState<string>(currentUser.id);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordSuccessMsg, setPasswordSuccessMsg] = useState<string | null>(null);
  const [passwordErrorMsg, setPasswordErrorMsg] = useState<string | null>(null);

  // HQ Admin Auth & Password Change Audit Logs
  const [authAuditLogs, setAuthAuditLogs] = useState<OperationAuditLog[]>([]);
  const [loginHistoryLogs, setLoginHistoryLogs] = useState<StoreLoginLog[]>([]);

  React.useEffect(() => {
    setTargetPasswordUserId(currentUser.id);
  }, [currentUser.id]);

  const loadAuthLogs = React.useCallback(async () => {
    if (!isSuperAdmin) return;
    try {
      const [audits, logins] = await Promise.all([
        api.getAuditLogs({ module: 'AUTH' }),
        api.getLoginLogs()
      ]);
      setAuthAuditLogs(audits.slice(0, 30));
      setLoginHistoryLogs(logins.slice(0, 30));
    } catch (e) {}
  }, [isSuperAdmin]);

  React.useEffect(() => {
    if (isOpen && isSuperAdmin) {
      loadAuthLogs();
    }
  }, [isOpen, isSuperAdmin, activeModalTab, loadAuthLogs]);

  // Edit user form state
  const [editForm, setEditForm] = useState({
    name: '',
    phone: '',
    email: '',
    title: '',
    storeId: 'BRANCH_A' as StoreId
  });

  // Permissions form state
  const [permissionsForm, setPermissionsForm] = useState<UserPermissions>({
    canConfigureBackend: false,
    canCreatePO: false,
    canReceivePO: false,
    canDispatchTransfer: false,
    canReceiveTransfer: false,
    canPOSSale: true,
    canStocktake: false,
    canManageAccounts: false,
    canViewReports: false,
    canDeleteRecords: false
  });

  // New account provisioning form state
  const [newAccountForm, setNewAccountForm] = useState({
    name: '彰化店銷售人員',
    title: '彰化店銷售人員',
    duty: 'sales' as Exclude<StaffDuty, 'admin'>,
    username: '',
    rawPassword: '',
    storeId: 'BRANCH_C' as StoreId,
    role: 'branch_staff' as UserRole,
    phone: '04-722-8888',
    email: ''
  });

  if (!isOpen) return null;

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordErrorMsg(null);
    setPasswordSuccessMsg(null);

    if (!newPassword || newPassword.trim().length < 8) {
      setPasswordErrorMsg('密碼長度至少需 8 個字元以上，且須同時包含英文字母與數字');
      soundManager.playError();
      return;
    }
    if (newPassword.trim() !== confirmPassword.trim()) {
      setPasswordErrorMsg('兩次輸入的密碼不一致，請重新確認');
      soundManager.playError();
      return;
    }

    const effectiveTargetId = isSuperAdmin ? (targetPasswordUserId || currentUser.id) : currentUser.id;
    const targetAcc = userAccounts.find(u => u.id === effectiveTargetId) || currentUser;

    setPasswordSaving(true);
    try {
      await updateUserPassword(effectiveTargetId, newPassword.trim());
      setPasswordSuccessMsg(`會員帳號 [${targetAcc.username || targetAcc.email}] 密碼修改成功！已即時同步至雲端並寫入系統總管理帳號 Log 紀錄。`);
      setNewPassword('');
      setConfirmPassword('');
      soundManager.playSuccess();
      onRefreshAccounts();
      await loadAuthLogs();
    } catch (err: any) {
      setPasswordErrorMsg(err?.message || '密碼更新失敗，請確認長度或稍後重試');
      soundManager.playError();
    } finally {
      setPasswordSaving(false);
    }
  };

  // 已移除「一鍵將全部帳號密碼重設為 admin」功能，確保各帳號密碼完全獨立

  const handleStartEdit = (user: UserAccount) => {
    setEditingUserId(user.id);
    setEditForm({
      name: user.name,
      phone: user.phone,
      email: user.email,
      title: user.title,
      storeId: user.storeId
    });
  };

  const handleSaveEdit = async (userId: string) => {
    const storeObj = stores.find(s => s.id === editForm.storeId);
    await api.updateUserAccount(userId, {
      ...editForm,
      storeName: storeObj ? storeObj.name : (editForm.storeId === 'HQ' ? '總店' : editForm.storeId === 'BRANCH_C' ? '彰化店' : editForm.storeId === 'BRANCH_A' ? '朝富店' : '溪南店')
    });
    setEditingUserId(null);
    setResetMessage('已成功更新帳號個人資料並同步至雲端！');
    onRefreshAccounts();
  };

  const handleStartEditPermissions = (user: UserAccount) => {
    setEditingPermissionsUserId(user.id);
    setPermissionsForm({
      ...user.permissions
    });
  };

  const handleSavePermissions = async (userId: string) => {
    if (!isSuperAdmin) {
      setResetMessage('權限受限：只有總店最高管理員 (admin) 具備分配權限的資格');
      return;
    }
    await api.batchUpdateUserPermissions(userId, permissionsForm);
    setEditingPermissionsUserId(null);
    setResetMessage('已成功更新帳號權限並同步至雲端！');
    onRefreshAccounts();
  };

  const handleTogglePermission = (key: keyof UserPermissions) => {
    const targetUser = userAccounts.find(u => u.id === editingPermissionsUserId);
    const isTargetAdmin =
      targetUser &&
      (targetUser.role === 'admin' ||
        targetUser.username === 'admin' ||
        targetUser.email.toLowerCase() === 'admin@jyt-aiems.com');

    if (!isTargetAdmin && (key === 'canManageAccounts' || key === 'canReceiveTransfer')) {
      setResetMessage(
        key === 'canManageAccounts'
          ? '權限鎖定：依資安規定，只有總店最高管理員 (admin) 可以具備「帳號與權限分配管理」權限'
          : '權限鎖定：依系統規範，分店帳號不開放「分店掃描簽收調撥」權限'
      );
      return;
    }
    setPermissionsForm(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  const handleDeleteAccount = async (userId: string, userName: string) => {
    if (!isSuperAdmin) {
      setResetMessage('權限受限：僅總店管理員可刪除帳號');
      return;
    }
    const ok = await api.deleteUserAccount(userId);
    if (ok) {
      setResetMessage(`已刪除「${userName}」的帳號並同步雲端`);
      onRefreshAccounts();
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      setResetMessage('權限受限：僅總店最高管理員 (admin@jyt-aiems.com) 可配發新帳號');
      return;
    }
    const username = newAccountForm.username.trim().toLowerCase();
    if (!username) {
      setResetMessage('請輸入新帳號之獨立登入代號 (Username)');
      soundManager.playError();
      return;
    }
    if (!newAccountForm.rawPassword || newAccountForm.rawPassword.trim().length < 8) {
      setResetMessage('請為新帳號設定至少 8 碼英數混合之獨立初始密碼');
      soundManager.playError();
      return;
    }

    const sanitizedPermissions = clampBranchPermissions(DUTY_PERMISSIONS[newAccountForm.duty]);

    try {
      await api.createUserAccount({
        name: newAccountForm.name.trim() || (newAccountForm.storeId === 'HQ' ? '總店人員' : '分店人員'),
        title: newAccountForm.title.trim() || '門市人員',
        username,
        rawPassword: newAccountForm.rawPassword.trim(),
        storeId: newAccountForm.storeId,
        role: newAccountForm.role,
        phone: newAccountForm.phone,
        email: newAccountForm.email.trim() || `${username}@jyt-aiems.com`,
        permissions: sanitizedPermissions
      });

      setIsCreatingAccount(false);
      setNewAccountForm(prev => ({ ...prev, username: '', rawPassword: '', email: '' }));
      setResetMessage(`已成功配發新獨立帳號 [${username}] 並同步至雲端！`);
      onRefreshAccounts();
      soundManager.playSuccess();
    } catch (err: any) {
      setResetMessage(err?.message || '建立帳號失敗');
      soundManager.playError();
    }
  };

  // Clear all data
  const handleClearAllData = async () => {
    if (!isSuperAdmin) {
      setResetMessage('權限受限：僅總店最高管理員可執行資料歸零');
      return;
    }
    const res = await api.clearAllInventoryData();
    setResetMessage(res.message);
    setIsResetConfirmOpen(false);
    onRefreshAccounts();
    await loadAuthLogs();
  };

  const handleResetSampleData = async () => {
    if (!isSuperAdmin) {
      setResetMessage('權限受限：僅總店最高管理員可重設示範資料');
      return;
    }
    const res = await api.resetSystemToSampleData();
    setResetMessage(res.message);
    onRefreshAccounts();
    await loadAuthLogs();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fade-in">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
        
        {/* Modal Header */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center text-white shadow-xs">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] bg-blue-500/30 text-blue-200 border border-blue-400/40 px-2 py-0.5 rounded font-mono font-bold">
                  {isSuperAdmin ? '最高安全管理權限' : '門市人員專屬身分'}
                </span>
                <h3 className="font-bold text-base text-white">人員帳號與安全密碼管理</h3>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {isSuperAdmin 
                  ? '總店最高管理員 (admin@jyt-aiems.com)：具備帳號管理、權限分配與密碼設置權限。'
                  : '總店/分店人員：登入後可自行設置密碼；依安全規則配置專屬櫃台銷售權限。'}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Current Active Account Banner */}
        <div className="bg-blue-50/80 border-b border-blue-200/80 px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5">
            <div className={`w-8 h-8 rounded-full ${currentUser.avatarColor} text-white flex items-center justify-center font-bold text-xs shadow-xs`}>
              {currentUser.name[0]}
            </div>
            <div>
              <div className="text-slate-500 text-[11px]">目前登入帳號：</div>
              <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <span>{currentUser.name}</span>
                <span className="text-blue-700 font-mono text-xs">({currentUser.email})</span>
                {isSuperAdmin ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                    最高管理員
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                    銷售專屬權限
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="text-[11px] text-slate-600 bg-white px-3 py-1.5 rounded-lg border border-blue-200">
              門市：<strong className="text-slate-900">{currentUser.storeName}</strong>
            </div>

            {onLogout && (
              <button
                onClick={() => {
                  onLogout();
                  onClose();
                }}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-xs flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                title="安全登出當前門市帳號"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>登出系統</span>
              </button>
            )}
          </div>
        </div>

        {/* Modal Tab Selector */}
        <div className="bg-slate-100 border-b border-slate-200 px-5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveModalTab('password')}
            className={`py-2.5 px-4 text-xs font-bold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              activeModalTab === 'password'
                ? 'border-blue-600 text-blue-700 bg-white shadow-2xs'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <KeyRound className="w-4 h-4 text-blue-600" />
            <span>🔐 系統密碼修改 {isSuperAdmin ? '(總店/分店密碼管理)' : '(個人密碼設定)'}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveModalTab('accounts')}
            className={`py-2.5 px-4 text-xs font-bold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
              activeModalTab === 'accounts'
                ? 'border-blue-600 text-blue-700 bg-white shadow-2xs'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-4 h-4 text-indigo-600" />
            <span>👥 獨立帳號與權限分配 {isSuperAdmin ? '(管理員)' : '(銷售權限)'}</span>
          </button>

          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => setActiveModalTab('auth_logs')}
              className={`py-2.5 px-4 text-xs font-bold border-b-2 transition flex items-center gap-1.5 cursor-pointer ${
                activeModalTab === 'auth_logs'
                  ? 'border-amber-600 text-amber-800 bg-white shadow-2xs'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Shield className="w-4 h-4 text-amber-600" />
              <span>📋 帳號登入與密碼修改 Log 紀錄 (總店管理專屬)</span>
            </button>
          )}
        </div>

        {/* Feedback Notices */}
        {resetMessage && (
          <div className="mx-5 mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{resetMessage}</span>
            </div>
            <button
              onClick={() => setResetMessage(null)}
              className="text-emerald-700 font-bold hover:underline"
            >
              關閉
            </button>
          </div>
        )}

        {/* TAB 1: 系統密碼修改 (Self-Service & HQ Admin Password Management) */}
        {activeModalTab === 'password' && (
          <div className="p-6 overflow-y-auto space-y-6 flex-1 bg-slate-50/50">
            <div className="max-w-xl mx-auto space-y-5">
              
              {/* Info banner */}
              <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 flex items-start gap-3 text-xs text-blue-800">
                <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1 flex-1">
                  <p className="font-bold text-blue-900">總店管理帳號與分店帳號各自獨立・獨立密碼驗證、雲端同步與 Log 稽核</p>
                  <p className="text-blue-700/90 leading-relaxed">
                    • 總店管理帳號：<strong className="font-mono text-blue-950">admin</strong>（全系統最高權限，獨立密碼保護）<br />
                    • 彰化店帳號：<strong className="font-mono text-blue-950">ma-ch</strong>（獨立密碼保護，除分店掃描簽收調撥與帳號分配外全權限開放）<br />
                    • 朝富店帳號：<strong className="font-mono text-blue-950">ma-c1</strong>（獨立密碼保護，除分店掃描簽收調撥與帳號分配外全權限開放）<br />
                    • 溪南店帳號：<strong className="font-mono text-blue-950">ma-w</strong>（獨立密碼保護，除分店掃描簽收調撥與帳號分配外全權限開放）<br />
                    所有帳號密碼均須至少 8 碼英數混合且互不相同；切換帳號請先登出並使用目標帳號專屬密碼登入。
                  </p>
                </div>
              </div>

              {passwordSuccessMsg && (
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs flex items-center gap-2 font-bold animate-fade-in">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{passwordSuccessMsg}</span>
                </div>
              )}

              {passwordErrorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-800 text-xs flex items-center gap-2 font-bold animate-shake">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{passwordErrorMsg}</span>
                </div>
              )}

              <form onSubmit={handleUpdatePassword} className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2">
                    <Key className="w-4 h-4 text-blue-600" />
                    <span>{isSuperAdmin ? '修改系統會員帳號密碼 (同步雲端與總管理 Log)' : '修改個人安全登入密碼'}</span>
                  </h4>
                </div>

                {isSuperAdmin && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      選擇欲修改密碼之會員帳號
                    </label>
                    <select
                      value={targetPasswordUserId}
                      onChange={(e) => setTargetPasswordUserId(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-blue-600"
                    >
                      {userAccounts.map(acc => (
                        <option key={acc.id} value={acc.id}>
                          {acc.username} ({acc.email}) — {acc.name} ({acc.storeName})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    新獨立安全密碼 (至少 8 個字元以上，須包含英文字母與數字，且不可與其他帳號相同)
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="password"
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="請輸入至少 8 碼英數混合獨立密碼"
                      className="w-full bg-white border border-slate-300 rounded-xl pl-10 pr-4 py-2.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    再次確認新密碼
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="請再次輸入相同密碼"
                      className="w-full bg-white border border-slate-300 rounded-xl pl-10 pr-4 py-2.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    密碼修改後立即同步生效，並自動寫入總店管理帳號 Log 紀錄
                  </span>
                  <button
                    type="submit"
                    disabled={passwordSaving}
                    className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-sm flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                  >
                    <Save className="w-4 h-4" />
                    <span>{passwordSaving ? '密碼更新中...' : '確認修改密碼並寫入 Log'}</span>
                  </button>
                </div>
              </form>

              {/* Password info summary */}
              <div className="bg-slate-100 rounded-xl p-4 text-xs text-slate-600 space-y-1">
                <div className="font-bold text-slate-700">密碼安全與稽核同步守則：</div>
                <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-500">
                  <li>總店管理帳號 (<span className="font-mono">admin</span>) 與分店銷售帳號 (<span className="font-mono">ma-ch / ma-c1 / ma-w</span>) 權限與憑證各自獨立。</li>
                  <li>任何帳號於系統內修改密碼或登入，均自動同步記錄於總店管理帳號之「操作審計 Log」以備查核。</li>
                </ul>
              </div>

            </div>
          </div>
        )}

        {/* TAB 3: 總店管理員專屬 - 帳號登入與密碼修改 Log 紀錄 */}
        {activeModalTab === 'auth_logs' && isSuperAdmin && (
          <div className="p-5 overflow-y-auto space-y-5 flex-1 bg-slate-50/50 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="font-bold text-sm text-slate-900">系統總管理帳號 — 密碼修改與帳號登入同步 Log 紀錄</h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  即時同步顯示總店管理帳號 (admin) 與各分店銷售帳號 (ma-ch 彰化店 / ma-c1 朝富店 / ma-w 溪南店) 之所有密碼變更與登入稽核軌跡
                </p>
              </div>
              <button
                type="button"
                onClick={loadAuthLogs}
                className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg font-bold flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重新整理 Log</span>
              </button>
            </div>

            {/* Password & Auth Audit Logs */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="px-4 py-2.5 bg-slate-900 text-white font-bold flex items-center justify-between">
                <span>🔐 密碼修改與身分驗證審計紀錄 (OperationAuditLog)</span>
                <span className="text-[11px] text-amber-300 font-mono">共 {authAuditLogs.length} 筆近期紀錄</span>
              </div>
              <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                {authAuditLogs.length === 0 ? (
                  <div className="p-6 text-center text-slate-400">尚無密碼修改或驗證紀錄</div>
                ) : (
                  authAuditLogs.map(log => (
                    <div key={log.id} className="p-3 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            log.actionType === 'PASSWORD_CHANGE'
                              ? 'bg-amber-100 text-amber-900 border border-amber-300'
                              : 'bg-blue-100 text-blue-800'
                          }`}>
                            {log.actionTypeText}
                          </span>
                          <span className="font-mono font-bold text-slate-900">{log.targetDocId || log.userName}</span>
                          <span className="text-[11px] text-slate-500">({log.storeName})</span>
                        </div>
                        <p className="text-slate-700 font-medium">{log.summary}</p>
                        {(log.detailsBefore || log.detailsAfter) && (
                          <p className="text-[10px] font-mono text-slate-500">
                            {log.detailsAfter || log.detailsBefore}
                          </p>
                        )}
                      </div>
                      <div className="text-right font-mono text-[11px] text-slate-500 shrink-0">
                        <div>{log.dateFormatted}</div>
                        <div className="text-[10px] text-emerald-600 font-bold">{log.status}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Store Login Logs */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="px-4 py-2.5 bg-slate-800 text-white font-bold flex items-center justify-between">
                <span>🕒 總店與分店帳號登入同步紀錄 (StoreLoginLog)</span>
                <span className="text-[11px] text-emerald-300 font-mono">共 {loginHistoryLogs.length} 筆近期紀錄</span>
              </div>
              <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                {loginHistoryLogs.length === 0 ? (
                  <div className="p-6 text-center text-slate-400">尚無登入紀錄</div>
                ) : (
                  loginHistoryLogs.map(item => (
                    <div key={item.id} className="p-3 hover:bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900">{item.userName}</span>
                          <span className="font-mono text-blue-700">({item.loginMethodText})</span>
                          <span className="px-1.5 py-0.2 bg-slate-100 text-slate-700 rounded text-[10px] font-bold">{item.storeName}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          狀態：{item.statusText} | IP：{item.ipAddress}
                        </div>
                      </div>
                      <div className="text-right font-mono text-[11px] text-slate-500 shrink-0">
                        {item.dateFormatted}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: 系統帳號與權限分配 */}
        {activeModalTab === 'accounts' && (
          <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
            
            {/* Non-Admin Security Explanation Banner */}
            {!canManage && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="font-bold text-sm text-amber-950">
                      權限政策：僅總店最高管理員具備權限管理資格
                    </h4>
                    <p className="text-amber-800 mt-1 leading-relaxed">
                      依系統資安規則：除了 <strong className="font-mono text-amber-950">admin@jyt-aiems.com</strong> 的帳號可以管理並分配權限，其他 mail 帳號登入只能有門市櫃台銷售權限。
                    </p>
                  </div>
                </div>

                <div className="bg-white p-3.5 rounded-lg border border-amber-200/80 space-y-2">
                  <div className="font-bold text-slate-800 text-xs">您目前的權限配置狀態：</div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold text-xs flex items-center justify-between">
                      <span>門市櫃台銷售 (POS)</span>
                      <Check className="w-4 h-4 text-emerald-600" />
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-400 text-xs flex items-center justify-between">
                      <span>後端彩券資料庫設定</span>
                      <span className="text-[10px] text-slate-400">無權限</span>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-400 text-xs flex items-center justify-between">
                      <span>總店採購進貨 (PO)</span>
                      <span className="text-[10px] text-slate-400">無權限</span>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-400 text-xs flex items-center justify-between">
                      <span>總店調撥配發 (TR)</span>
                      <span className="text-[10px] text-slate-400">無權限</span>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-400 text-xs flex items-center justify-between">
                      <span>庫存盤點與核對</span>
                      <span className="text-[10px] text-slate-400">無權限</span>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-slate-400 text-xs flex items-center justify-between">
                      <span>帳號與權限分配</span>
                      <span className="text-[10px] text-rose-500 font-bold">限 Admin</span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Admin Add Account Trigger */}
            {canManage && (
              <div className="flex items-center justify-between pb-1">
                <div className="text-xs text-slate-600">
                  共有 <strong className="text-slate-900">{userAccounts.length}</strong> 組門市與總店帳號
                </div>
                <button
                  onClick={() => setIsCreatingAccount(!isCreatingAccount)}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold text-xs flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>{isCreatingAccount ? '關閉表單' : '➕ 配發新門市帳號'}</span>
                </button>
              </div>
            )}

            {/* New Account Creation / Provisioning Box */}
            {canManage && isCreatingAccount && (
              <form onSubmit={handleCreateAccount} className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl space-y-3.5 text-xs animate-fade-in shadow-xs">
                <div className="flex items-center justify-between border-b border-indigo-200 pb-2">
                  <div className="flex items-center gap-2">
                    <UserPlus className="w-4 h-4 text-indigo-700" />
                    <h4 className="font-bold text-sm text-indigo-950">配發新門市人員帳號 (選擇進貨或銷售職務)</h4>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">所屬門市</label>
                    <select
                      value={newAccountForm.storeId}
                      onChange={(e) => {
                        const sId = e.target.value as StoreId;
                        setNewAccountForm(prev => ({
                          ...prev,
                          storeId: sId,
                          name: sId === 'HQ' ? '總店人員' : `${STORE_SHORT[sId]}${DUTY_SHORT[prev.duty]}人員`,
                          title: sId === 'HQ' ? '總店門市人員' : `${STORE_SHORT[sId]}${DUTY_SHORT[prev.duty]}人員`
                        }));
                      }}
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-bold"
                    >
                      <option value="HQ">總店</option>
                      <option value="BRANCH_C">彰化店 (ma-ch)</option>
                      <option value="BRANCH_A">朝富店 (ma-c1)</option>
                      <option value="BRANCH_B">溪南店 (ma-w)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">職務</label>
                    <select
                      aria-label="職務"
                      value={newAccountForm.duty}
                      disabled={newAccountForm.storeId === 'HQ'}
                      onChange={(e) => {
                        const duty = e.target.value as Exclude<StaffDuty, 'admin'>;
                        setNewAccountForm(prev => ({
                          ...prev,
                          duty,
                          name: `${STORE_SHORT[prev.storeId]}${DUTY_SHORT[duty]}人員`,
                          title: `${STORE_SHORT[prev.storeId]}${DUTY_SHORT[duty]}人員`
                        }));
                      }}
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-bold disabled:opacity-50"
                    >
                      <option value="sales">{STAFF_DUTY_LABEL.sales}</option>
                      <option value="purchaser">{STAFF_DUTY_LABEL.purchaser}</option>
                      <option value="manager">{STAFF_DUTY_LABEL.manager}</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">獨立登入帳號 (Username) *</label>
                    <input
                      type="text"
                      required
                      value={newAccountForm.username}
                      onChange={(e) => setNewAccountForm(prev => ({ ...prev, username: e.target.value }))}
                      placeholder="例如：ma-ch2"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">初始獨立密碼 (8碼英數混合) *</label>
                    <input
                      type="password"
                      required
                      value={newAccountForm.rawPassword}
                      onChange={(e) => setNewAccountForm(prev => ({ ...prev, rawPassword: e.target.value }))}
                      placeholder="至少 8 碼英數混合"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">人員顯示名稱</label>
                    <input
                      type="text"
                      required
                      value={newAccountForm.name}
                      onChange={(e) => setNewAccountForm(prev => ({ ...prev, name: e.target.value }))}
                      placeholder="人員名稱"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">電子信箱 (選填，未填自動產生獨立信箱)</label>
                    <input
                      type="email"
                      value={newAccountForm.email}
                      onChange={(e) => setNewAccountForm(prev => ({ ...prev, email: e.target.value }))}
                      placeholder="留空將自動配置為 帳號@jyt-aiems.com"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                </div>

                {/* Permissions explanation */}
                <div className="p-3 rounded-lg bg-white border border-indigo-200 text-[11px] text-slate-600">
                  <div className="font-bold text-indigo-900 mb-1">分店權限配置原則：</div>
                  銷售人員：本店銷售登記、上架開本、交班結算。進貨人員：本店進貨、入庫、盤點、庫存維護。主管：兩者皆可，並可作廢單據。每個帳號密碼獨立，只能操作所屬門市。
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-indigo-200">
                  <button
                    type="button"
                    onClick={() => setIsCreatingAccount(false)}
                    className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-xs font-bold"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>確認建立帳號</span>
                  </button>
                </div>
              </form>
            )}

            {/* Accounts List Header */}
            <div className="text-xs font-bold text-slate-700 flex items-center justify-between mb-1">
              <span>帳號列表清單 ({userAccounts.length} 組)</span>
              {canManage && (
                <span className="text-[11px] text-slate-500 font-normal">
                  管理員可進行權限微調與人員資料維護
                </span>
              )}
            </div>

            {userAccounts.map(account => {
              const isCurrent = account.id === currentUser.id;
              const isEditing = editingUserId === account.id;
              const isEditingPermissions = editingPermissionsUserId === account.id;
              const isThisAccountSuperAdmin = account.role === 'admin' || account.username === 'admin' || account.email.toLowerCase() === 'admin@jyt-aiems.com';

              return (
                <div
                  key={account.id}
                  className={`rounded-xl border p-4 transition ${
                    isCurrent 
                      ? 'bg-blue-50/40 border-blue-300 ring-2 ring-blue-500/20 shadow-2xs' 
                      : isThisAccountSuperAdmin 
                      ? 'bg-rose-50/20 border-rose-200'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    
                    {/* User Profile Info */}
                    <div className="flex items-start gap-3 flex-1">
                      <div className={`w-10 h-10 rounded-xl ${account.avatarColor} text-white flex items-center justify-center font-bold text-sm shrink-0 shadow-xs`}>
                        {account.name[0]}
                      </div>

                      <div className="space-y-1.5 flex-1">
                        {isEditing ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold block mb-0.5">姓名</label>
                              <input
                                type="text"
                                value={editForm.name}
                                onChange={(e) => setEditForm(prev => ({ ...prev, name: e.target.value }))}
                                placeholder="人員名稱"
                                className="w-full bg-white border border-slate-300 rounded px-2 py-1"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold block mb-0.5">崗位職稱</label>
                              <input
                                type="text"
                                value={editForm.title}
                                onChange={(e) => setEditForm(prev => ({ ...prev, title: e.target.value }))}
                                placeholder="職稱說明"
                                className="w-full bg-white border border-slate-300 rounded px-2 py-1"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold block mb-0.5">電話</label>
                              <input
                                type="text"
                                value={editForm.phone}
                                onChange={(e) => setEditForm(prev => ({ ...prev, phone: e.target.value }))}
                                placeholder="電話"
                                className="w-full bg-white border border-slate-300 rounded px-2 py-1"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-slate-500 font-bold block mb-0.5">所屬門市</label>
                              <select
                                value={editForm.storeId}
                                onChange={(e) => setEditForm(prev => ({ ...prev, storeId: e.target.value as StoreId }))}
                                className="w-full bg-white border border-slate-300 rounded px-2 py-1"
                              >
                                <option value="HQ">總店</option>
                                <option value="BRANCH_C">彰化店 (ma-ch)</option>
                                <option value="BRANCH_A">朝富店 (ma-c1)</option>
                                <option value="BRANCH_B">溪南店 (ma-w)</option>
                              </select>
                            </div>
                          </div>
                        ) : (
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-slate-900 text-sm">{account.name}</span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">{STAFF_DUTY_LABEL[getStaffDuty(account)]}</span>
                              <span className="text-slate-500 text-xs font-mono">({account.title})</span>
                              {isThisAccountSuperAdmin ? (
                                <span className="px-2 py-0.2 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                                  總店最高管理員
                                </span>
                              ) : (
                                <span className="px-2 py-0.2 rounded text-[10px] font-bold bg-blue-100 text-blue-800">
                                  {account.storeName} (銷售權限)
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 mt-1 font-mono">
                              <span className="flex items-center gap-1">
                                <Mail className="w-3 h-3 text-slate-400" />
                                {account.email}
                              </span>
                              {account.phone && (
                                <span className="flex items-center gap-1">
                                  <Phone className="w-3 h-3 text-slate-400" />
                                  {account.phone}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Permissions badges & interactive editor */}
                        {!isEditingPermissions ? (
                          <div className="flex flex-wrap items-center gap-1 pt-1">
                            {account.permissions.canManageAccounts && (
                              <span className="px-1.5 py-0.5 bg-amber-50 text-amber-800 border border-amber-300 rounded text-[10px] font-bold">
                                👑 帳號與權限分配管理 (最高權限)
                              </span>
                            )}
                            {account.permissions.canPOSSale && (
                              <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-semibold">
                                🛒 門市櫃台收銀銷售
                              </span>
                            )}
                            {account.permissions.canConfigureBackend && (
                              <span className="px-1.5 py-0.5 bg-purple-50 text-purple-700 border border-purple-200 rounded text-[10px] font-semibold">
                                🔑 後端彩券設定
                              </span>
                            )}
                            {account.permissions.canCreatePO && (
                              <span className="px-1.5 py-0.5 bg-blue-50 text-blue-700 border border-blue-200 rounded text-[10px] font-semibold">
                                📦 批售採購
                              </span>
                            )}
                            {account.permissions.canReceivePO && (
                              <span className="px-1.5 py-0.5 bg-sky-50 text-sky-700 border border-sky-200 rounded text-[10px] font-semibold">
                                📥 條碼驗收入庫
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="p-3 bg-slate-50 border border-slate-300 rounded-xl space-y-2 mt-2">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-xs text-slate-800">
                                調整 {account.name} 的權限：
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={() => handleSavePermissions(account.id)}
                                  className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-bold flex items-center gap-1"
                                >
                                  <Save className="w-3 h-3" />
                                  <span>確認儲存</span>
                                </button>
                                <button
                                  onClick={() => setEditingPermissionsUserId(null)}
                                  className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[11px] font-bold"
                                >
                                  取消
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 pt-1">
                              {[
                                { key: 'canPOSSale', label: '門市收銀與條碼結帳' },
                                { key: 'canConfigureBackend', label: '後端彩券資料庫設定' },
                                { key: 'canCreatePO', label: '向台彩建立採購單' },
                                { key: 'canReceivePO', label: '總店條碼掃描驗收入庫' },
                                { key: 'canDispatchTransfer', label: '發起總店調撥配發' },
                                { key: 'canReceiveTransfer', label: '分店掃描簽收調撥 (分店不開放)' },
                                { key: 'canStocktake', label: '庫存盤點與條碼核對' },
                                { key: 'canViewReports', label: '檢視日月年報表與帳單' },
                                { key: 'canManageAccounts', label: '帳號與權限分配管理 (限Admin)' },
                                { key: 'canDeleteRecords', label: '刪除與作廢單據' },
                              ].map(({ key, label }) => {
                                const isBranchLocked =
                                  !isThisAccountSuperAdmin &&
                                  (key === 'canReceiveTransfer' || key === 'canManageAccounts');
                                const checked = isBranchLocked
                                  ? false
                                  : permissionsForm[key as keyof UserPermissions];
                                return (
                                  <button
                                    key={key}
                                    type="button"
                                    disabled={isBranchLocked}
                                    onClick={() => handleTogglePermission(key as keyof UserPermissions)}
                                    className={`p-2 rounded-lg border text-left transition flex items-center justify-between ${
                                      isBranchLocked
                                        ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-70'
                                        : checked 
                                        ? 'bg-blue-50 border-blue-300 text-blue-900 font-semibold' 
                                        : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-100'
                                    }`}
                                  >
                                    <span className={`text-[11px] ${isBranchLocked ? 'line-through' : ''}`}>{label}</span>
                                    {checked ? (
                                      <CheckCircle className="w-4 h-4 text-blue-600 shrink-0" />
                                    ) : (
                                      <div className="w-4 h-4 rounded-full border border-slate-300 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Actions on this Account */}
                    <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                      {canManage && (
                        <>
                          {isEditing ? (
                            <button
                              onClick={() => handleSaveEdit(account.id)}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>儲存</span>
                            </button>
                          ) : (
                            <button
                              onClick={() => handleStartEdit(account)}
                              className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition"
                              title="編輯人員資料"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                          )}

                          {!isEditingPermissions && (
                            <button
                              onClick={() => handleStartEditPermissions(account)}
                              className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-bold transition flex items-center gap-1 border border-indigo-200"
                              title="分配權限"
                            >
                              <Shield className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">分配權限</span>
                            </button>
                          )}

                          {!isThisAccountSuperAdmin && (
                            <button
                              onClick={() => handleDeleteAccount(account.id, account.name)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                              title="刪除帳號"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </>
                      )}
                    </div>

                  </div>
                </div>
              );
            })}

          </div>
        )}

        {/* Modal Footer Controls */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            {canManage && (
              <>
                <button
                  onClick={() => setIsResetConfirmOpen(true)}
                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-bold text-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>🧹 清空進銷存所有資料 (歸零)</span>
                </button>

                <button
                  onClick={handleResetSampleData}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-lg font-bold text-xs flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>載入測試示範資料集</span>
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            {onLogout && (
              <button
                onClick={() => {
                  onLogout();
                  onClose();
                }}
                className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-bold text-xs flex items-center gap-1.5 transition cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>登出系統</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg font-bold text-xs transition cursor-pointer"
            >
              完成並關閉
            </button>
          </div>
        </div>

      </div>

      {/* Confirmation Modal for Clearing Database */}
      {isResetConfirmOpen && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-xs animate-fade-in">
          <div className="bg-white rounded-2xl p-6 max-w-md w-full border border-slate-300 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="p-3 bg-rose-100 rounded-full">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h4 className="font-bold text-base text-slate-900">確認清空進銷存所有資料？</h4>
                <p className="text-xs text-slate-500">此動作將執行全面資料庫歸零作業</p>
              </div>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed bg-rose-50 p-3 rounded-lg border border-rose-200">
              系統將會<strong>清空所有採購進貨單 (PO)、總店調撥配發單 (TR)、門市銷售紀錄 (SAL)、進銷存流水帳及盤差單</strong>，並將總店與分店所有在席庫存重設為 0。<br />
              （台彩標準刮刮樂期別品項目錄與帳號將妥善保留，方便您重新開始測試。）
            </p>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => setIsResetConfirmOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold"
              >
                取消
              </button>
              <button
                onClick={handleClearAllData}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-md"
              >
                確定全部清空
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
