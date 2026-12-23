import { StoreId, UserAccount, UserPermissions } from '../types';

/**
 * 權限策略版本號：
 * v2 起，各分店（彰化店 ma-ch、朝富店 ma-c1、溪南店 ma-w）開放除
 * 「分店掃描簽收調撥 (canReceiveTransfer)」與「帳號與權限分配管理 (canManageAccounts)」
 * 以外之全部營運與後端彩券設定權限。
 */
export const PERMISSIONS_POLICY_VERSION = 2;

export const ADMIN_FULL_PERMISSIONS: UserPermissions = {
  canConfigureBackend: true,
  canCreatePO: true,
  canReceivePO: true,
  canDispatchTransfer: true,
  canReceiveTransfer: true,
  canPOSSale: true,
  canStocktake: true,
  canManageAccounts: true,
  canViewReports: true,
  canDeleteRecords: true,
};

/**
 * 分店帳號完整權限模板：
 * 僅鎖定「分店掃描簽收調撥 (canReceiveTransfer)」與「帳號與權限分配管理 (canManageAccounts)」，
 * 其餘 8 項營運與設定權限全數開放。
 */
export const BRANCH_FULL_PERMISSIONS: UserPermissions = {
  canConfigureBackend: true,
  canCreatePO: true,
  canReceivePO: true,
  canDispatchTransfer: true,
  canReceiveTransfer: false, // 限制：分店不開放掃描簽收調撥
  canPOSSale: true,
  canStocktake: true,
  canManageAccounts: false,  // 限制：僅限總店 Admin
  canViewReports: true,
  canDeleteRecords: true,
};

export const GUEST_NO_PERMISSIONS: UserPermissions = {
  canConfigureBackend: false,
  canCreatePO: false,
  canReceivePO: false,
  canDispatchTransfer: false,
  canReceiveTransfer: false,
  canPOSSale: false,
  canStocktake: false,
  canManageAccounts: false,
  canViewReports: false,
  canDeleteRecords: false,
};

/**
 * 一般門市櫃台店員 (clerk) 嚴格最小權限模板：
 * 僅能執行 POS 銷售與交班盤點，不可修改庫存數量、不可檢視進貨成本與總毛利、不可刪除任何歷史紀錄。
 */
export const CLERK_MINIMAL_PERMISSIONS: UserPermissions = {
  canConfigureBackend: false,
  canCreatePO: false,
  canReceivePO: false,
  canDispatchTransfer: false,
  canReceiveTransfer: false,
  canPOSSale: true,
  canStocktake: true,
  canManageAccounts: false,
  canViewReports: false,
  canDeleteRecords: false,
  canViewCostAndProfit: false,
};

/** 分店進貨人員：本店進貨、入庫、盤點與庫存維護；不可收銀、作廢／刪除單據或修改彩券主檔與成本價。 */
export const PURCHASER_PERMISSIONS: UserPermissions = {
  canConfigureBackend: false,
  canCreatePO: true,
  canReceivePO: true,
  canDispatchTransfer: false,
  canReceiveTransfer: false,
  canPOSSale: false,
  canStocktake: true,
  canManageAccounts: false,
  canViewReports: true, // 盤點作業位於「報表與盤點」頁
  canDeleteRecords: false,
  canViewCostAndProfit: true,
};

/** 分店銷售人員：本店銷售登記、上架開本與交班結算。 */
export const SALES_STAFF_PERMISSIONS: UserPermissions = { ...CLERK_MINIMAL_PERMISSIONS };

export type StaffDuty = 'admin' | 'manager' | 'purchaser' | 'sales';

/** 由實際權限判斷職務（不新增帳號欄位，與既有雲端帳號格式及規則相容）。 */
export function getStaffDuty(user?: UserAccount | null): StaffDuty {
  if (isSuperAdminAccount(user)) return 'admin';
  if (isClerkRoleAccount(user)) return 'sales';
  const p = user?.permissions;
  if (p && p.canPOSSale === false && p.canDeleteRecords === false && (p.canReceivePO || p.canCreatePO)) return 'purchaser';
  return 'manager';
}

export const STAFF_DUTY_LABEL: Record<StaffDuty, string> = {
  admin: '總管理者',
  manager: '分店主管（進貨＋銷售）',
  purchaser: '分店進貨人員',
  sales: '分店銷售人員',
};

export interface AccessDenied {
  ok: false;
  status: 403;
  errorCode: string;
  message: string;
}

/**
 * 操作授權檢查：任一權限符合即可，且分店人員只能操作自己的門市。
 * 通過回傳 null，否則回傳 403 結果。
 */
export function checkStaffAccess(
  user: UserAccount | null | undefined,
  anyOf: Array<keyof UserPermissions>,
  storeId?: StoreId | 'ALL' | null,
  action = '此操作'
): AccessDenied | null {
  // 未登入訪客沿用各功能原本的處理；畫面未登入時無法操作
  if (!user || user.id === 'usr-guest' || isSuperAdminAccount(user)) return null;
  if (anyOf.length > 0 && !anyOf.some(k => user.permissions?.[k] === true)) {
    return {
      ok: false,
      status: 403,
      errorCode: isClerkRoleAccount(user) ? 'RBAC_CLERK_FORBIDDEN' : 'RBAC_FORBIDDEN',
      message: `【權限阻擋 (RBAC)】403 Forbidden：權限不足，${user.name || user.username}（${STAFF_DUTY_LABEL[getStaffDuty(user)]}）不可執行「${action}」。`,
    };
  }
  if (storeId && storeId !== user.storeId) {
    return {
      ok: false,
      status: 403,
      errorCode: 'RBAC_CROSS_STORE_FORBIDDEN',
      message: `【權限阻擋 (RBAC)】403 Forbidden：權限不足，${user.storeName || '分店'}人員只能操作所屬門市的資料，不可執行「${action}」。`,
    };
  }
  return null;
}

/**
 * 確保分店權限永不開啟 canReceiveTransfer 與 canManageAccounts，
 * 同時保留管理員對其他 8 項權限的個別調整（若未提供則預設為 BRANCH_FULL_PERMISSIONS）。
 */
export function clampBranchPermissions(perms?: Partial<UserPermissions>): UserPermissions {
  const base = { ...BRANCH_FULL_PERMISSIONS, ...(perms || {}) };
  return {
    ...base,
    canReceiveTransfer: false,
    canManageAccounts: false,
  };
}

export function isClerkRoleAccount(user?: UserAccount | null): boolean {
  if (!user || user.id === 'usr-guest' || user.username === 'guest') return false;
  if (user.role === 'clerk' || user.role === 'staff') return true;
  // 以「銷售人員」權限模板建立的分店帳號（role 為 branch_staff）同樣視為店員
  const p = user.permissions;
  return Boolean(
    user.role === 'branch_staff' && p && p.canPOSSale &&
    p.canCreatePO === false && p.canReceivePO === false &&
    p.canDeleteRecords === false && p.canConfigureBackend === false
  );
}

export function isSuperAdminAccount(user?: UserAccount | null): boolean {
  if (!user) return false;
  const uName = (user.username || '').trim().toLowerCase();
  const uMail = (user.email || '').trim().toLowerCase();
  if (uName === 'ma-ch' || uName === 'ma-c1' || uName === 'ma-w') return false;
  return (
    user.role === 'admin' ||
    user.role === 'hq_admin' ||
    uName === 'admin' ||
    uMail === 'admin@jyt-aiems.com' ||
    Boolean(user.permissions?.canManageAccounts)
  );
}

/**
 * 檢查使用者是否可檢視進貨批售成本與總毛利：
 * 店員 (clerk / staff) 或明確設定 canViewCostAndProfit === false 之帳號一律遮罩進貨成本與毛利；
 * 總店管理員 (Super Admin) 及具備報表權限之分店店長帳號可檢視。
 */
export function canUserViewCostAndProfit(user?: UserAccount | null): boolean {
  if (!user) return false;
  if (isClerkRoleAccount(user)) return false;
  if (user.permissions?.canViewCostAndProfit === false) return false;
  if (isSuperAdminAccount(user)) return true;
  if (user.permissions?.canViewCostAndProfit === true) return true;
  return user.role === 'branch_staff' && user.permissions?.canViewReports !== false;
}

/**
 * 依據使用者實際權限計算可訪問之頁面 Tab 清單
 */
export function getAllowedTabs(user?: UserAccount | null): string[] {
  if (!user) return [];
  if (isSuperAdminAccount(user)) {
    return [
      'dashboard',
      'backend_settings',
      'purchases',
      'transfers',
      'sales',
      'customer_display',
      'reports',
      'admin_audit_logs',
      'products',
      'hardware',
      'ai_advisor',
    ];
  }

  if (user.role === 'clerk') {
    return ['dashboard', 'sales', 'customer_display', 'hardware'];
  }

  const p = clampBranchPermissions(user.permissions);
  const tabs: string[] = ['dashboard'];

  if (p.canPOSSale) {
    tabs.push('sales', 'customer_display');
  }
  if (p.canCreatePO || p.canReceivePO) {
    tabs.push('purchases');
  }
  if (p.canViewReports) {
    tabs.push('reports', 'ai_advisor');
  }
  if (p.canConfigureBackend) {
    tabs.push('backend_settings', 'products');
  }

  tabs.push('hardware');
  return tabs;
}
