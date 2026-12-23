import { UserAccount } from '../types';
import { verifyPasswordCredential } from './scratchData';

/**
 * 各門市與總店初始登入密碼設定：
 * - 總店 (admin)  : admin
 * - 彰化店 (ma-ch): admin
 * - 朝富店 (ma-c1): jie22586887（已依指定變更專屬密碼）
 * - 溪南店 (ma-w) : admin
 */
export const INITIAL_ACCOUNT_PASSWORDS: Record<string, string> = {
  admin: 'admin',
  'ma-ch': 'admin',
  'ma-c1': 'jie22586887',
  'ma-w': 'admin',
};

const WEAK_PASSWORDS = new Set([
  'admin',
  'admin123',
  'admin1234',
  'password',
  'password123',
  '123456',
  '12345678',
  '123456789',
  '88888888',
  '00000000',
  'qwerty123',
  'hq-admin-2026',
  'ch-mach-2026',
  'cf-mac1-2026',
  'wr-maw-2026',
]);

export interface PasswordValidationResult {
  valid: boolean;
  message: string;
}

/**
 * 驗證新密碼是否符合安全與各帳號獨立策略：
 * 1. 長度至少 8 碼
 * 2. 必須同時包含英文字母與數字
 * 3. 不可為常見弱密碼或系統預設初始密碼（如 admin、HQ-admin-2026 等）
 * 4. 不可與帳號名稱相同或直接包含帳號名稱
 * 5. 不可與系統內其他任何帳號目前使用中的密碼相同（確保各帳號密碼完全獨立）
 */
export function validatePasswordPolicy(
  newPassword: string,
  targetUsername: string,
  allAccounts: UserAccount[] = [],
  targetUserId?: string
): PasswordValidationResult {
  const pwd = (newPassword || '').trim();
  const cleanUser = (targetUsername || '').trim().toLowerCase();

  if (pwd.length < 8) {
    return {
      valid: false,
      message: '密碼長度不足：安全密碼至少需 8 個字元以上（須包含英文字母與數字）',
    };
  }

  if (!/[A-Za-z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return {
      valid: false,
      message: '密碼強度不足：必須同時包含「英文字母」與「數字」組合',
    };
  }

  if (WEAK_PASSWORDS.has(pwd.toLowerCase())) {
    return {
      valid: false,
      message: '安全限制：禁止使用常見弱密碼或系統預設初始密碼（如 admin、12345678 或初始配發密碼）',
    };
  }

  if (cleanUser && cleanUser.length >= 3 && pwd.toLowerCase().includes(cleanUser)) {
    return {
      valid: false,
      message: `安全限制：密碼不可直接包含帳號名稱 (${targetUsername})`,
    };
  }

  // 檢查是否與其他帳號目前使用中的密碼重複（確保四組帳號密碼各自獨立）
  for (const acc of allAccounts) {
    if (targetUserId && acc.id === targetUserId) continue;
    if (cleanUser && (acc.username || '').trim().toLowerCase() === cleanUser) continue;
    const otherHash = acc.passwordHash || acc.password;
    if (otherHash && verifyPasswordCredential(pwd, otherHash)) {
      return {
        valid: false,
        message: `帳號獨立原則：此密碼與其他門市帳號 (${acc.username}) 正在使用的密碼相同，請設定專屬獨立密碼`,
      };
    }
  }

  return { valid: true, message: '密碼符合安全規範' };
}
