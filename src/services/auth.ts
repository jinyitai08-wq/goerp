import { taipeiIso, formatTaipeiDateTime } from '../utils/taipeiTime';
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  updatePassword as fbUpdatePassword,
  signOut, 
  onAuthStateChanged,
  User as FirebaseUser
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import app, { db } from './firebase';
import {
  isFirestoreQuotaExhausted,
  setServerAuthToken,
  setActiveSseScope,
  triggerPendingSyncOnLogin,
  fetchApiNoStore
} from './cloudSync';
import { UserAccount, UserPermissions, StoreId } from '../types';
import { api } from './api';
import {
  verifyPasswordCredential,
  hashPasswordCredential,
  DEFAULT_HQ_CREDENTIAL_HASH,
  DEFAULT_CH_CREDENTIAL_HASH,
  DEFAULT_CF_CREDENTIAL_HASH,
  DEFAULT_WR_CREDENTIAL_HASH,
  DEFAULT_BRANCH_CREDENTIAL_HASH
} from '../utils/scratchData';
import {
  ADMIN_FULL_PERMISSIONS as PERM_ADMIN_FULL,
  BRANCH_FULL_PERMISSIONS as PERM_BRANCH_FULL,
  PERMISSIONS_POLICY_VERSION,
  clampBranchPermissions,
} from './permissions';
import { INITIAL_ACCOUNT_PASSWORDS, validatePasswordPolicy } from '../utils/passwordPolicy';

export const auth = getAuth(app);

// 分店進銷存與銷售權限（除「分店掃描簽收調撥」與「帳號與權限分配管理」鎖定關閉外，其餘權限全數開放）
export const SALES_ONLY_PERMISSIONS: UserPermissions = PERM_BRANCH_FULL;

// 總店最高管理員權限 (只有 admin / admin@jyt-aiems.com 擁有)
export const ADMIN_FULL_PERMISSIONS: UserPermissions = PERM_ADMIN_FULL;

// 登入暴力破解防護狀態（同帳號連續錯誤達 3 次鎖定 5 分鐘；存於本機，重新整理頁面不會解除）
const MAX_LOGIN_ATTEMPTS = 3;
const LOGIN_LOCKOUT_MS = 5 * 60 * 1000;
const LOGIN_LOCKOUT_KEY = 'scratch_wms_login_lockouts';
const loginAttemptMap = new Map<string, { count: number; lockUntil: number }>(loadLoginLockouts());

function loadLoginLockouts(): Array<[string, { count: number; lockUntil: number }]> {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(LOGIN_LOCKOUT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter(e => Array.isArray(e) && typeof e[0] === 'string' && e[1]) : [];
  } catch {
    return [];
  }
}

function saveLoginLockouts(): void {
  try {
    globalThis.localStorage?.setItem(LOGIN_LOCKOUT_KEY, JSON.stringify([...loginAttemptMap]));
  } catch {
    // 無法寫入時僅保留記憶體中的鎖定狀態
  }
}

export function resetAllLoginLockouts(): void {
  loginAttemptMap.clear();
  saveLoginLockouts();
}

function checkLoginLockout(accountKey: string): void {
  const key = accountKey.trim().toLowerCase();
  const state = loginAttemptMap.get(key);
  if (!state) return;
  const now = Date.now();
  if (state.lockUntil > now) {
    const remainSec = Math.ceil((state.lockUntil - now) / 1000);
    throw new Error(`帳號 [${key}] 因連續密碼錯誤已暫時鎖定，請於 ${remainSec} 秒後再試`);
  }
  if (state.lockUntil > 0 && state.lockUntil <= now) {
    loginAttemptMap.delete(key);
    saveLoginLockouts();
  }
}

function recordLoginFailure(accountKey: string): number {
  const key = accountKey.trim().toLowerCase();
  const prev = loginAttemptMap.get(key) || { count: 0, lockUntil: 0 };
  const nextCount = prev.count + 1;
  const lockUntil = nextCount >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOGIN_LOCKOUT_MS : 0;
  loginAttemptMap.set(key, { count: nextCount, lockUntil });
  saveLoginLockouts();
  return Math.max(0, MAX_LOGIN_ATTEMPTS - nextCount);
}

function clearLoginLockout(accountKey: string): void {
  loginAttemptMap.delete(accountKey.trim().toLowerCase());
  saveLoginLockouts();
}

/**
 * 統一讀取與寫入目前登入者 Session ID（確保 JSON 格式與純字串雙向相容）
 */
export function getSessionUserId(): string | null {
  if (typeof globalThis === 'undefined' || !globalThis.localStorage) return null;
  try {
    const raw = globalThis.localStorage.getItem('scratch_wms_current_user_id');
    if (!raw || raw === 'null' || raw === 'undefined') return null;
    if (raw.startsWith('"') && raw.endsWith('"')) {
      return JSON.parse(raw);
    }
    return raw.trim();
  } catch {
    return null;
  }
}

export function setSessionUserId(userId: string): void {
  if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
  globalThis.localStorage.setItem('scratch_wms_current_user_id', JSON.stringify(userId));
}

export function clearSessionUserId(): void {
  if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
  globalThis.localStorage.removeItem('scratch_wms_current_user_id');
}

/**
 * 取得系統授權之總店管理員 Email / 帳號清單
 */
export function getValidAdminEmails(): string[] {
  const list = ['admin', 'admin@jyt-aiems.com', 'admin.hq@lottery-wms.com.tw', 'hq_admin'];
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    try {
      const raw = globalThis.localStorage.getItem('scratch_wms_hq_config');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.hqCustomEmail && typeof parsed.hqCustomEmail === 'string') {
          const custom = parsed.hqCustomEmail.trim().toLowerCase();
          if (custom && !list.includes(custom)) {
            list.push(custom);
          }
        }
      }
    } catch (e) {}
  }
  return list;
}

export const STORE_NAME_MAP: Record<StoreId, string> = {
  HQ: '總店',
  BRANCH_C: '彰化店',
  BRANCH_A: '朝富店',
  BRANCH_B: '溪南店'
};

/**
 * 智慧識別輸入之會員帳號屬於「總店管理入口 (HQ: admin)」或「分店銷售入口 (BRANCH: ma-ch / ma-c1 / ma-w)」
 */
export function detectAccountPortalAndStore(identifier: string, fallbackStoreId: StoreId = 'BRANCH_C'): {
  portal: 'HQ' | 'BRANCH';
  storeId: StoreId;
  resolvedEmail: string;
  resolvedUsername: string;
  isSuperAdmin: boolean;
} {
  const clean = (identifier || '').trim().toLowerCase();
  const adminEmails = getValidAdminEmails();

  if (
    clean === 'admin' ||
    clean === 'admin@jyt-aiems.com' ||
    clean === 'hq_admin' ||
    clean === 'admin.hq@lottery-wms.com.tw' ||
    adminEmails.includes(clean)
  ) {
    const resolvedEmail = clean.includes('@') ? clean : 'admin@jyt-aiems.com';
    const resolvedUsername =
      clean.includes('@') && clean !== 'admin@jyt-aiems.com' && clean !== 'admin.hq@lottery-wms.com.tw'
        ? clean.split('@')[0]
        : 'admin';
    return {
      portal: 'HQ',
      storeId: 'HQ',
      resolvedEmail,
      resolvedUsername,
      isSuperAdmin: true
    };
  }

  // 分店：ma-ch (彰化店) — 僅精確比對官方帳號或明確別名，避免誤攔截自建帳號
  if (
    clean === 'ma-ch' ||
    clean === 'ma-ch@jyt-aiems.com' ||
    clean === 'branch_c'
  ) {
    return {
      portal: 'BRANCH',
      storeId: 'BRANCH_C',
      resolvedEmail: 'ma-ch@jyt-aiems.com',
      resolvedUsername: 'ma-ch',
      isSuperAdmin: false
    };
  }

  // 分店：ma-c1 (朝富店)
  if (
    clean === 'ma-c1' ||
    clean === 'ma-c1@jyt-aiems.com' ||
    clean === 'branch_chaofu_mgr' ||
    clean === 'store_branch_a@jyt-aiems.com' ||
    clean === 'branch_a'
  ) {
    return {
      portal: 'BRANCH',
      storeId: 'BRANCH_A',
      resolvedEmail: 'ma-c1@jyt-aiems.com',
      resolvedUsername: 'ma-c1',
      isSuperAdmin: false
    };
  }

  // 分店：ma-w (溪南店)
  if (
    clean === 'ma-w' ||
    clean === 'ma-w@jyt-aiems.com' ||
    clean === 'branch_wuri_mgr' ||
    clean === 'store_branch_b@jyt-aiems.com' ||
    clean === 'branch_b'
  ) {
    return {
      portal: 'BRANCH',
      storeId: 'BRANCH_B',
      resolvedEmail: 'ma-w@jyt-aiems.com',
      resolvedUsername: 'ma-w',
      isSuperAdmin: false
    };
  }

  const effectiveStore: StoreId = fallbackStoreId === 'HQ' ? 'BRANCH_C' : fallbackStoreId;
  const resolvedEmail = clean.includes('@') ? clean : `${clean}@jyt-aiems.com`;
  return {
    portal: 'BRANCH',
    storeId: effectiveStore,
    resolvedEmail,
    resolvedUsername: clean.split('@')[0] || 'branch_staff',
    isSuperAdmin: false
  };
}

/**
 * 嚴格執行角色與權限邊界：
 * - 總店管理帳號 (admin) 擁有全部權限
 * - 分店帳號 (ma-ch 彰化店 / ma-c1 朝富店 / ma-w 溪南店 及自訂分店帳號)
 *   開放除 `canReceiveTransfer` 與 `canManageAccounts` 以外之所有權限（同時尊重管理員對其他權限之微調）
 */
export function enforceUserRoleAndPermissions(user: UserAccount): UserAccount {
  const cleanEmail = (user.email || '').trim().toLowerCase();
  const cleanUsername = (user.username || '').trim().toLowerCase();
  const adminEmails = getValidAdminEmails();

  const isDedicatedBranchSales =
    cleanUsername === 'ma-ch' ||
    cleanUsername === 'ma-c1' ||
    cleanUsername === 'ma-w' ||
    cleanEmail.startsWith('ma-ch@') ||
    cleanEmail.startsWith('ma-c1@') ||
    cleanEmail.startsWith('ma-w@');

  const isSuperAdmin = !isDedicatedBranchSales && (
    cleanUsername === 'admin' ||
    adminEmails.includes(cleanEmail) ||
    adminEmails.includes(cleanUsername) ||
    user.role === 'admin' ||
    user.role === 'hq_admin'
  );

  if (isSuperAdmin) {
    const isPrimaryAdmin =
      cleanUsername === 'admin' ||
      cleanEmail === 'admin@jyt-aiems.com' ||
      user.id === 'usr-admin-00';
    const effectiveAdminUsername = isPrimaryAdmin ? 'admin' : (cleanUsername || 'admin');
    const clone: UserAccount = {
      ...user,
      username: effectiveAdminUsername,
      name: user.name?.includes('admin') || user.name?.includes('管理') ? user.name : '總店管理員 (admin)',
      email: cleanEmail.includes('@') ? cleanEmail : 'admin@jyt-aiems.com',
      role: 'admin',
      title: '總店管理帳號 (全系統最高權限)',
      storeId: 'HQ',
      storeName: '總店',
      permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      permissions: { ...ADMIN_FULL_PERMISSIONS }
    };
    delete (clone as any).password;
    return clone;
  }

  let branchStoreId: StoreId = user.storeId === 'HQ' ? 'BRANCH_C' : user.storeId;
  if (cleanUsername === 'ma-ch' || cleanEmail.startsWith('ma-ch@')) {
    branchStoreId = 'BRANCH_C';
  } else if (cleanUsername === 'ma-c1' || cleanEmail.startsWith('ma-c1@')) {
    branchStoreId = 'BRANCH_A';
  } else if (cleanUsername === 'ma-w' || cleanEmail.startsWith('ma-w@')) {
    branchStoreId = 'BRANCH_B';
  } else if (!['BRANCH_A', 'BRANCH_B', 'BRANCH_C'].includes(branchStoreId)) {
    branchStoreId = 'BRANCH_C';
  }

  const branchStoreName = STORE_NAME_MAP[branchStoreId] || '彰化店';
  const defaultUsername =
    branchStoreId === 'BRANCH_C' ? 'ma-ch' : branchStoreId === 'BRANCH_A' ? 'ma-c1' : 'ma-w';
  const finalUsername = user.username || defaultUsername;

  const clone: UserAccount = {
    ...user,
    username: finalUsername,
    name: user.name || `${branchStoreName}銷售 (${finalUsername})`,
    role: 'branch_staff',
    storeId: branchStoreId,
    storeName: branchStoreName,
    title: user.title || `${branchStoreName}進銷存與銷售帳號 (自主進貨與POS銷售)`,
    permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
    permissions: clampBranchPermissions(user.permissions)
  };
  delete (clone as any).password;
  return clone;
}

function getInitialCredentialHashForAccount(username: string): string {
  const u = (username || '').trim().toLowerCase();
  if (u === 'admin') return DEFAULT_HQ_CREDENTIAL_HASH;
  if (u === 'ma-ch') return DEFAULT_CH_CREDENTIAL_HASH;
  if (u === 'ma-c1') return DEFAULT_CF_CREDENTIAL_HASH;
  if (u === 'ma-w') return DEFAULT_WR_CREDENTIAL_HASH;
  return DEFAULT_BRANCH_CREDENTIAL_HASH;
}

/**
 * 會員登入處理主程式：
 * 1. 登入前檢查暴力破解鎖定狀態並拉取雲端最新帳號設定
 * 2. 優先精確匹配帳號清單中之 username 或 email，確保各帳號完全獨立
 * 3. 驗證各帳號專屬獨立密碼雜湊
 * 4. 首次以初始密碼登入或管理員重設密碼後，標記 mustChangePassword = true 強制變更密碼
 */
export async function login(
  accountInput: string,
  password: string,
  targetStoreId?: StoreId,
  _loginPortal?: 'HQ' | 'BRANCH'
): Promise<UserAccount> {
  const rawInput = (accountInput || '').trim().toLowerCase();
  if (!rawInput) {
    throw new Error('請輸入會員登入帳號 (例如 admin、ma-ch、ma-c1、ma-w)');
  }
  if (!password) {
    throw new Error('請輸入安全密碼');
  }

  // 檢查暴力破解鎖定
  checkLoginLockout(rawInput);

  // 0. 登入驗證前先從雲端同步最新帳號與設定
  await api.pullAuthDataFromCloud(700);

  // 1. 查詢系統會員帳號清冊（先精確比對 username / email，再回退至入口別名解析）
  const allAccounts = await api.getUserAccounts();
  const hqConfig = await api.getHqCustomConfig();
  const adminEmails = getValidAdminEmails();

  const exactMatchedAccount = allAccounts.find(a => {
    const uName = (a.username || '').trim().toLowerCase();
    const uMail = (a.email || '').trim().toLowerCase();
    return uName === rawInput || uMail === rawInput;
  });

  const detected = detectAccountPortalAndStore(rawInput, targetStoreId || 'BRANCH_C');

  const matchedAccountByInput = exactMatchedAccount || allAccounts.find(a => {
    const uName = (a.username || '').trim().toLowerCase();
    const uMail = (a.email || '').trim().toLowerCase();
    return uName === detected.resolvedUsername || uMail === detected.resolvedEmail;
  });

  const authEmail = matchedAccountByInput?.email?.toLowerCase() || detected.resolvedEmail;
  const authUsername = matchedAccountByInput?.username?.toLowerCase() || detected.resolvedUsername;

  // P0-04: 停用帳號立即攔截，嚴禁登入
  if (matchedAccountByInput && matchedAccountByInput.isActive === false) {
    throw new Error(`帳號 [${authUsername}] 目前已被停用，請聯繫總店管理員重新啟用`);
  }

  checkLoginLockout(authUsername);

  const isDedicatedBranchSales =
    authUsername === 'ma-ch' ||
    authUsername === 'ma-c1' ||
    authUsername === 'ma-w';

  const isSuperAdmin = !isDedicatedBranchSales && (
    detected.isSuperAdmin ||
    authUsername === 'admin' ||
    adminEmails.includes(authEmail) ||
    matchedAccountByInput?.role === 'admin' ||
    matchedAccountByInput?.role === 'hq_admin'
  );

  let uid = '';
  let isFirebaseAuthSuccessful = false;

  // 2. 檢查該帳號專屬 Salted SHA-256 雜湊憑證
  let isSystemCredentialValid = false;
  let usedLegacyAdminFallback = false;

  if (isSuperAdmin) {
    const adminAcc =
      matchedAccountByInput ||
      allAccounts.find(a => (a.username || '').toLowerCase() === 'admin' || adminEmails.includes((a.email || '').toLowerCase()));
    const expectedAdminHash =
      adminAcc?.passwordHash ||
      adminAcc?.password ||
      hqConfig.defaultAdminPasswordHash ||
      DEFAULT_HQ_CREDENTIAL_HASH;
    isSystemCredentialValid = verifyPasswordCredential(password, expectedAdminHash);
    if (!isSystemCredentialValid && !adminAcc?.passwordUpdatedAt) {
      if (password.trim() === 'HQ-admin-2026' || password.trim() === INITIAL_ACCOUNT_PASSWORDS['admin'] || password.trim() === 'admin') {
        isSystemCredentialValid = true;
        usedLegacyAdminFallback = password.trim() === 'admin';
      }
    }
    if (isSystemCredentialValid) {
      uid = adminAcc?.id || 'usr-admin-00';
    }
  } else {
    const found = matchedAccountByInput;
    if (found) {
      const storedBranchCred =
        found.passwordHash ||
        found.password ||
        getInitialCredentialHashForAccount(found.username);
      isSystemCredentialValid = verifyPasswordCredential(password, storedBranchCred);
      const uLower = (found.username || '').toLowerCase();
      const branchInitPwd = INITIAL_ACCOUNT_PASSWORDS[uLower];
      const proposalBranchPwd =
        uLower === 'ma-ch' ? 'CH-mach-2026' : uLower === 'ma-w' ? 'WR-maw-2026' : '';
      const allowLegacyAdminFallback = uLower !== 'ma-c1';
      if (!isSystemCredentialValid && !found.passwordUpdatedAt) {
        if (
          (proposalBranchPwd && password.trim() === proposalBranchPwd) ||
          (branchInitPwd && password.trim() === branchInitPwd) ||
          (allowLegacyAdminFallback && password.trim() === 'admin')
        ) {
          isSystemCredentialValid = true;
          usedLegacyAdminFallback = allowLegacyAdminFallback && password.trim() === 'admin';
        }
      }
      if (isSystemCredentialValid) {
        uid = found.id;
      }
    }
  }

  // 若本地雜湊未匹配且密碼 >= 6 碼，嘗試向 Firebase Auth 驗證（僅限已存在於系統帳號表之帳號）
  if (!isSystemCredentialValid && matchedAccountByInput && password.length >= 6) {
    try {
      const cred = await Promise.race([
        signInWithEmailAndPassword(auth, authEmail, password),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('fb_auth_timeout')), 800))
      ]);
      if (cred && cred.user) {
        uid = matchedAccountByInput.id;
        isFirebaseAuthSuccessful = true;
        isSystemCredentialValid = true;
      }
    } catch {
      // handled below
    }
  }

  if (!isSystemCredentialValid) {
    const remainingAttempts = recordLoginFailure(authUsername);
    if (rawInput !== authUsername) {
      recordLoginFailure(rawInput);
    }

    const targetBranchStore: StoreId = isSuperAdmin ? 'HQ' : (matchedAccountByInput?.storeId || detected.storeId || 'BRANCH_C');
    const targetStoreLabel = STORE_NAME_MAP[targetBranchStore] || '分店門市';
    try {
      await api.createLoginLog({
        userId: matchedAccountByInput?.id || 'unknown',
        username: matchedAccountByInput?.username || authUsername,
        userName: matchedAccountByInput?.name || authUsername,
        userRole: isSuperAdmin ? 'admin' : 'branch_staff',
        storeId: targetBranchStore,
        storeName: targetStoreLabel,
        loginMethod: 'PASSWORD',
        loginMethodText: `密碼驗證失敗 (${authUsername})`,
        status: remainingAttempts <= 0 ? 'ACCOUNT_LOCKED' : 'FAILED_PASSWORD',
        statusText: remainingAttempts <= 0 ? `登入失敗：連續錯誤 ${MAX_LOGIN_ATTEMPTS} 次，帳號鎖定 5 分鐘` : '登入失敗：密碼輸入錯誤 (驗證拒絕)',
        sessionDurationMinutes: 0
      });
      await api.createAuditLog({
        userId: matchedAccountByInput?.id || 'unknown',
        userName: matchedAccountByInput?.name || authUsername,
        userRole: isSuperAdmin ? 'admin' : 'branch_staff',
        storeId: targetBranchStore,
        storeName: targetStoreLabel,
        module: 'AUTH',
        moduleText: '會員登入驗證',
        actionType: 'LOGIN',
        actionTypeText: '登入失敗攔截',
        targetDocId: authUsername,
        summary: `會員帳號 [${authUsername}] (${targetStoreLabel}) 登入失敗：密碼輸入錯誤（剩餘嘗試次數：${remainingAttempts}）`,
        riskLevel: 'MEDIUM',
        status: 'FAILED'
      });
    } catch (e) {}

    if (!matchedAccountByInput && !isSuperAdmin) {
      throw new Error(`查無此分店會員帳號 [${rawInput}]，請使用 ma-ch (彰化店)、ma-c1 (朝富店)、ma-w (溪南店) 或 admin (總店) 登入`);
    }
    if (remainingAttempts <= 0) {
      throw new Error(`帳號 [${authUsername}] 連續密碼錯誤達 ${MAX_LOGIN_ATTEMPTS} 次，已鎖定 5 分鐘`);
    }
    throw new Error(`帳號 [${authUsername}] 密碼驗證失敗，請確認輸入此帳號專屬密碼（剩餘可嘗試次數：${remainingAttempts} 次）`);
  }

  clearLoginLockout(authUsername);
  clearLoginLockout(rawInput);

  // 3. 取得帳號資料並決定最終歸屬門市
  const existingUser = matchedAccountByInput || allAccounts.find(
    u => u.username.toLowerCase() === authUsername || u.email.toLowerCase() === authEmail || (uid && u.id === uid)
  );

  let determinedStoreId: StoreId = isSuperAdmin ? 'HQ' : detected.storeId;
  if (!isSuperAdmin) {
    if (authUsername === 'ma-ch') {
      determinedStoreId = 'BRANCH_C';
    } else if (authUsername === 'ma-c1') {
      determinedStoreId = 'BRANCH_A';
    } else if (authUsername === 'ma-w') {
      determinedStoreId = 'BRANCH_B';
    } else if (existingUser?.storeId && existingUser.storeId !== 'HQ') {
      determinedStoreId = existingUser.storeId;
    } else if (targetStoreId && targetStoreId !== 'HQ') {
      determinedStoreId = targetStoreId;
    }
  }

  const nowFormatted = `剛剛 (${taipeiIso().slice(0, 16).replace('T', ' ')})`;
  let userData: UserAccount;

  if (existingUser) {
    userData = {
      ...existingUser,
      id: existingUser.id,
      username: existingUser.username,
      email: existingUser.email || authEmail,
      storeId: isSuperAdmin ? 'HQ' : determinedStoreId,
      storeName: isSuperAdmin ? '總店' : (STORE_NAME_MAP[determinedStoreId] || existingUser.storeName),
      lastLogin: nowFormatted
    };
  } else {
    userData = {
      id: uid || `usr-${Date.now().toString().slice(-6)}`,
      username: isSuperAdmin ? 'admin' : authUsername,
      name: isSuperAdmin ? '總店管理員 (admin)' : `${STORE_NAME_MAP[determinedStoreId]}銷售 (${authUsername})`,
      title: isSuperAdmin ? '總店管理帳號 (全系統最高權限)' : `${STORE_NAME_MAP[determinedStoreId]}進銷存與銷售帳號 (自主進貨與POS銷售)`,
      role: isSuperAdmin ? 'admin' : 'branch_staff',
      storeId: isSuperAdmin ? 'HQ' : determinedStoreId,
      storeName: STORE_NAME_MAP[determinedStoreId],
      avatarColor: isSuperAdmin ? 'bg-rose-600' : determinedStoreId === 'BRANCH_C' ? 'bg-violet-600' : determinedStoreId === 'BRANCH_A' ? 'bg-emerald-600' : 'bg-amber-600',
      phone: '',
      email: authEmail,
      passwordHash: hashPasswordCredential(password),
      lastLogin: nowFormatted,
      permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
      permissions: isSuperAdmin ? { ...ADMIN_FULL_PERMISSIONS } : { ...SALES_ONLY_PERMISSIONS }
    };
  }

  // 4. 嚴格權限邊界約束
  userData = enforceUserRoleAndPermissions(userData);

  userData.mustChangePassword = Boolean(existingUser?.mustChangePassword && existingUser?.passwordUpdatedAt);
  delete (userData as any).password;

  if (uid && isFirebaseAuthSuccessful && !isFirestoreQuotaExhausted()) {
    try {
      const userRef = doc(db, 'users', uid);
      await setDoc(userRef, userData, { merge: true });
    } catch (dbErr) {
      console.warn('Firestore user save note:', dbErr);
    }
  }

  // 5. 若為總店管理員 (admin) 登入，自動清除舊原始殘留紀錄並更新同步資料
  if (isSuperAdmin) {
    try {
      await api.purgeLegacyRecordsAndAutoUpdate();
    } catch (cleanErr) {
      console.warn('Admin auto-clean warning:', cleanErr);
    }
  }

  // 6. 儲存至本地快取與雲端同步，並以統一 JSON 格式設定目前登入 Session ID
  await api.saveOrUpdateAccount(userData);
  setSessionUserId(userData.id);
  setActiveSseScope({ storeId: userData.storeId, role: userData.role });

  // P0-04: 向後端取得 HMAC-SHA256 簽章 Session Token（若離線或純靜態模式則安全降級不阻擋本機登入）
  if (typeof fetch !== 'undefined' && !(import.meta as any)?.env?.VITEST) {
    try {
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), 1500) : null;
      try {
        const res = await fetchApiNoStore('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: userData.username, password }),
          ...(ac ? { signal: ac.signal } : {})
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.ok && typeof data.token === 'string' && data.token) {
            setServerAuthToken(data.token);
          }
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      // 離線或純靜態部署環境略過
    }
  }

  // P1-01: 登入後自動觸發本機待傳離線交易補送
  void triggerPendingSyncOnLogin(userData.storeId).catch(() => {});

  // 7. 紀錄登入日誌與稽核日誌
  try {
    await api.createLoginLog({
      userId: userData.id,
      username: userData.username,
      userName: userData.name,
      userRole: userData.role,
      storeId: userData.storeId,
      storeName: userData.storeName,
      loginMethod: 'PASSWORD',
      loginMethodText: isSuperAdmin
        ? `總店管理帳號登入 (${userData.username})`
        : `分店帳號登入 (${userData.username} - ${userData.storeName})`,
      status: 'SUCCESS',
      statusText: isSuperAdmin ? '登入成功 (進入管理員頁面並自動更新資料)' : `登入成功 (進入 ${userData.storeName} 作業系統)`,
      sessionDurationMinutes: 240
    });

    await api.createAuditLog({
      userId: userData.id,
      userName: userData.name,
      userRole: userData.role,
      storeId: userData.storeId,
      storeName: userData.storeName,
      module: 'AUTH',
      moduleText: '會員登入系統',
      actionType: 'LOGIN',
      actionTypeText: isSuperAdmin ? '總店管理員登入' : '分店帳號登入',
      targetDocId: userData.username,
      summary: isSuperAdmin
        ? `總店管理帳號 [${userData.username}] 登入系統並進入管理員頁面`
        : `分店帳號 [${userData.username}] (${userData.storeName}) 登入系統`,
      detailsBefore: `登入帳號：${userData.username} (${userData.storeName})`,
      detailsAfter: `認證通過 (${taipeiIso().slice(0, 19).replace('T', ' ')})`,
      riskLevel: 'LOW',
      status: 'SUCCESS'
    });
  } catch (logErr) {
    console.warn('Login logging error:', logErr);
  }

  return userData;
}

/**
 * 新增或註冊分店/會員帳號（強制驗證密碼政策與帳號唯一性）
 */
export async function registerStaffAccount(
  usernameOrEmail: string,
  password: string,
  name: string,
  storeId: StoreId = 'BRANCH_C'
): Promise<UserAccount> {
  const cleanInput = (usernameOrEmail || '').trim().toLowerCase();
  if (!cleanInput) {
    throw new Error('請輸入有效的會員帳號');
  }

  const cleanUsername = cleanInput.includes('@') ? cleanInput.split('@')[0] : cleanInput;
  const cleanEmail = cleanInput.includes('@') ? cleanInput : `${cleanUsername}@jyt-aiems.com`;

  const allAccounts = await api.getUserAccounts();
  if (allAccounts.some(a => a.username.toLowerCase() === cleanUsername || a.email.toLowerCase() === cleanEmail)) {
    throw new Error(`帳號 [${cleanUsername}] 或信箱 [${cleanEmail}] 已存在，請使用獨立帳號名稱`);
  }

  const policyCheck = validatePasswordPolicy(password, cleanUsername, allAccounts);
  if (!policyCheck.valid) {
    throw new Error(policyCheck.message);
  }

  let uid = `usr-${Date.now().toString().slice(-6)}`;
  if (password.length >= 6) {
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      uid = cred.user.uid;
    } catch (e) {
      console.warn('Firebase createUser note:', e);
    }
  }

  const storeLabel = STORE_NAME_MAP[storeId] || '彰化店';
  const newAccount: UserAccount = {
    id: uid,
    username: cleanUsername,
    name: name || `${storeLabel}銷售 (${cleanUsername})`,
    title: storeId === 'HQ' ? '總店管理帳號' : `${storeLabel}進銷存與銷售帳號 (自主進貨與POS銷售)`,
    role: storeId === 'HQ' ? 'admin' : 'branch_staff',
    storeId,
    storeName: storeLabel,
    avatarColor: storeId === 'HQ' ? 'bg-rose-600' : storeId === 'BRANCH_C' ? 'bg-violet-600' : storeId === 'BRANCH_A' ? 'bg-emerald-600' : 'bg-amber-600',
    phone: '',
    email: cleanEmail,
    passwordHash: hashPasswordCredential(password),
    passwordUpdatedAt: formatTaipeiDateTime(new Date(), true),
    mustChangePassword: false,
    lastLogin: '尚未登入',
    permissionsPolicyVersion: PERMISSIONS_POLICY_VERSION,
    permissions: storeId === 'HQ' ? { ...ADMIN_FULL_PERMISSIONS } : { ...SALES_ONLY_PERMISSIONS }
  };

  const cleanUser = enforceUserRoleAndPermissions(newAccount);
  cleanUser.passwordHash = newAccount.passwordHash;
  cleanUser.mustChangePassword = false;
  delete (cleanUser as any).password;

  if (!isFirestoreQuotaExhausted()) {
    try {
      await setDoc(doc(db, 'users', uid), cleanUser, { merge: true });
    } catch (e) {
      console.warn('Register Firestore note:', e);
    }
  }

  await api.saveOrUpdateAccount(cleanUser);
  return cleanUser;
}

/**
 * 登入後自行設置/修改安全密碼（或由總店管理員修改分店/總店密碼）：
 * 強制執行密碼安全與帳號獨立政策（至少 8 碼英數混合、不可與其他帳號相同）
 */
export async function updateUserPassword(userId: string, newPassword: string): Promise<boolean> {
  const sessionUser = await api.getSessionUser();
  const currentUser = sessionUser || (await api.getCurrentUser());
  if (!currentUser || currentUser.id === 'usr-guest') {
    throw new Error('未通過有效身分驗證，無法修改密碼');
  }

  const adminEmails = getValidAdminEmails();
  const isSuperAdmin =
    currentUser.role === 'admin' ||
    adminEmails.includes((currentUser.email || '').trim().toLowerCase()) ||
    Boolean(currentUser.permissions?.canManageAccounts);

  if (currentUser.id !== userId && !isSuperAdmin) {
    throw new Error('無權限修改其他使用者的安全密碼');
  }

  const allAccounts = await api.getUserAccounts();
  const targetAcc =
    allAccounts.find(a => a.id === userId || a.username.toLowerCase() === userId.toLowerCase()) || currentUser;

  const policyCheck = validatePasswordPolicy(newPassword, targetAcc.username, allAccounts, targetAcc.id);
  if (!policyCheck.valid) {
    throw new Error(policyCheck.message);
  }

  if (auth.currentUser && auth.currentUser.uid === userId && newPassword.trim().length >= 6) {
    try {
      await fbUpdatePassword(auth.currentUser, newPassword.trim());
    } catch (e) {
      console.warn('Firebase Auth password update note:', e);
    }
  }

  return await api.updateUserPassword(userId, newPassword.trim(), currentUser);
}

/**
 * 登出
 */
export async function logout() {
  // 登出須在清除 Session 前寫入日誌；記錄失敗不可阻擋登出
  try {
    const user = await api.getSessionUser();
    if (user) {
      await api.createLoginLog({
        userId: user.id,
        username: user.username,
        userName: user.name,
        userRole: user.role,
        storeId: user.storeId,
        storeName: user.storeName,
        loginMethod: 'PASSWORD',
        loginMethodText: `帳號登出 (${user.username} - ${user.storeName})`,
        status: 'LOGOUT',
        statusText: '已登出',
        sessionDurationMinutes: 0,
        activeUntil: '—'
      });
    }
  } catch (e) {
    console.warn('Logout log note:', e);
  }
  try {
    await signOut(auth);
  } catch (e) {
    console.warn('SignOut note:', e);
  }
  if (typeof fetch !== 'undefined' && !(import.meta as any)?.env?.VITEST) {
    try {
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), 1200) : null;
      try {
        await fetchApiNoStore('/api/auth/logout', {
          method: 'POST',
          ...(ac ? { signal: ac.signal } : {})
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {}
  }
  setServerAuthToken(null);
  clearSessionUserId();
}

/**
 * 監聽登入狀態並落實角色與權限邊界
 */
export function watchAuth(cb: (user: UserAccount | null) => void) {
  return onAuthStateChanged(auth, async (fbUser: FirebaseUser | null) => {
    if (fbUser && !fbUser.isAnonymous) {
      try {
        const email = (fbUser.email || '').toLowerCase();
        const allAccounts = await api.getUserAccounts();
        const found = allAccounts.find(u => u.email.toLowerCase() === email || u.id === fbUser.uid);

        if (found) {
          if (found.isActive === false) {
            clearSessionUserId();
            setServerAuthToken(null);
            cb(null);
            return;
          }
          const validUser = enforceUserRoleAndPermissions(found);
          delete (validUser as any).password;
          setSessionUserId(validUser.id);
          setActiveSseScope({ storeId: validUser.storeId, role: validUser.role });
          cb(validUser);
          return;
        }

        const snap = !isFirestoreQuotaExhausted() ? await getDoc(doc(db, 'users', fbUser.uid)) : null;
        if (snap && snap.exists()) {
          let userData = { id: fbUser.uid, ...snap.data() } as UserAccount;
          if (userData.isActive === false) {
            clearSessionUserId();
            setServerAuthToken(null);
            cb(null);
            return;
          }
          userData = enforceUserRoleAndPermissions(userData);
          delete (userData as any).password;
          setSessionUserId(userData.id);
          setActiveSseScope({ storeId: userData.storeId, role: userData.role });
          cb(userData);
          return;
        }
      } catch (e) {
        console.warn('watchAuth getDoc failed:', e);
      }
    }

    // 檢查本地授權 Session
    try {
      const curId = getSessionUserId();
      if (curId) {
        const allAccounts = await api.getUserAccounts();
        const localUser = allAccounts.find(a => a.id === curId);
        if (localUser) {
          if (localUser.isActive === false) {
            clearSessionUserId();
            setServerAuthToken(null);
            cb(null);
            return;
          }
          const validUser = enforceUserRoleAndPermissions(localUser);
          delete (validUser as any).password;
          setActiveSseScope({ storeId: validUser.storeId, role: validUser.role });
          cb(validUser);
          return;
        }
      }
    } catch (err) {
      console.warn('watchAuth local check error:', err);
    }

    cb(null);
  });
}
