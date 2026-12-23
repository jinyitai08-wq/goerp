import React, { useState } from 'react';
import { Lock, ShieldAlert, CheckCircle2, KeyRound, LogOut, Eye, EyeOff } from 'lucide-react';
import { UserAccount } from '../types';
import { updateUserPassword } from '../services/auth';
import { soundManager } from '../utils/audio';
import { taipeiOffsetIso } from '../utils/taipeiTime';

interface ForcePasswordChangeViewProps {
  currentUser: UserAccount;
  onPasswordChanged: (updatedUser: UserAccount) => void;
  onLogout: () => void;
}

export const ForcePasswordChangeView: React.FC<ForcePasswordChangeViewProps> = ({
  currentUser,
  onPasswordChanged,
  onLogout,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.trim() !== confirmPassword.trim()) {
      setError('兩次輸入的新密碼不一致，請重新確認');
      soundManager.playError();
      return;
    }

    setSaving(true);
    try {
      await updateUserPassword(currentUser.id, newPassword.trim());
      soundManager.playSuccess();
      onPasswordChanged({
        ...currentUser,
        mustChangePassword: false,
        passwordUpdatedAt: taipeiOffsetIso(),
      });
    } catch (err: any) {
      setError(err?.message || '密碼變更失敗，請檢查密碼規則');
      soundManager.playError();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-slate-950 text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-slate-900 border border-amber-500/40 rounded-3xl shadow-2xl p-6 sm:p-8 space-y-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <span className="text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold">
                首次登入 / 強制變更密碼
              </span>
              <h2 className="text-lg font-black text-white mt-1">請設定專屬獨立安全密碼</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>登出</span>
          </button>
        </div>

        <div className="p-4 rounded-2xl bg-slate-950/90 border border-slate-800 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">目前登入帳號</span>
            <span className="font-mono font-bold text-amber-300">{currentUser.username}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">所屬門市 / 單位</span>
            <span className="font-bold text-white">{currentUser.storeName} ({currentUser.name})</span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/30 text-xs text-amber-200 space-y-1.5">
          <div className="font-bold flex items-center gap-1.5 text-amber-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>帳號獨立安全規範：</span>
          </div>
          <ul className="list-disc list-inside text-[11px] text-amber-200/90 space-y-0.5">
            <li>密碼長度至少 <strong>8 個字元以上</strong>，且須同時包含<strong>英文字母與數字</strong></li>
            <li>禁止使用初始密碼、常見弱密碼或包含帳號名稱 (<span className="font-mono">{currentUser.username}</span>)</li>
            <li>各門市帳號 (<span className="font-mono">admin / ma-ch / ma-c1 / ma-w</span>) 密碼必須各自獨立，不可與其他門市相同</li>
          </ul>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-950/80 border border-rose-500/50 text-rose-200 text-xs font-bold flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-300 mb-1.5">
              設定新個人安全密碼（至少 8 碼英數混合）
            </label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="例如：ChStore2026"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-10 py-3 text-sm font-mono text-white focus:outline-none focus:border-amber-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-300 mb-1.5">
              再次確認新安全密碼
            </label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="請再次輸入相同的新密碼"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-4 py-3 text-sm font-mono text-white focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-slate-950 font-black text-sm shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{saving ? '安全加密寫入中...' : '確認啟用專屬新密碼並進入系統'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onPasswordChanged({
                ...currentUser,
                mustChangePassword: false,
              });
            }}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span>直接使用建議書預設密碼進入系統（稍後再修改）</span>
          </button>
        </form>
      </div>
    </div>
  );
};
