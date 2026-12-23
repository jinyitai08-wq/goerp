import { describe, it, expect, beforeEach } from 'vitest';

// Node / Vitest 環境模擬 LocalStorage
if (typeof globalThis.localStorage === 'undefined' || !globalThis.localStorage.getItem) {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; }
  } as Storage;
  globalThis.localStorage = mockStorage;
  if (typeof globalThis.window === 'undefined') {
    (globalThis as any).window = { localStorage: mockStorage, dispatchEvent: () => true };
  }
}

import { api, STORAGE_KEYS } from '../services/api';
import { markFirestoreQuotaExhausted } from '../services/cloudSync';
import {
  login,
  logout,
  updateUserPassword,
  getSessionUserId,
  resetAllLoginLockouts,
  enforceUserRoleAndPermissions,
} from '../services/auth';
import {
  BRANCH_FULL_PERMISSIONS,
  ADMIN_FULL_PERMISSIONS,
  clampBranchPermissions,
  getAllowedTabs,
} from '../services/permissions';
import { INITIAL_ACCOUNT_PASSWORDS, validatePasswordPolicy } from '../utils/passwordPolicy';
import {
  hashPasswordCredential,
  verifyPasswordCredential,
  DEFAULT_HQ_CREDENTIAL_HASH,
  DEFAULT_CH_CREDENTIAL_HASH,
  DEFAULT_CF_CREDENTIAL_HASH,
  DEFAULT_WR_CREDENTIAL_HASH,
} from '../utils/scratchData';

describe('台灣彩券刮刮樂雲端進銷存系統｜正式上線優化建議書 驗收測試', () => {
  beforeEach(() => {
    markFirestoreQuotaExhausted();
    localStorage.clear();
    resetAllLoginLockouts();
  });

  // =========================================================================
  // 1. 阻斷型 Bug 修復：分店登入後不跳回 admin、未登入不回退為 admin
  // =========================================================================
  describe('3.1 Session 格式一致性與未登入防護', () => {
    it('未登入狀態下 getSessionUser() 應回傳 null，且 getCurrentUser() 應回傳零權限訪客而非 admin', async () => {
      const sessionUser = await api.getSessionUser();
      expect(sessionUser).toBeNull();

      const curUser = await api.getCurrentUser();
      expect(curUser.id).toBe('usr-guest');
      expect(curUser.role).not.toBe('admin');
      expect(curUser.permissions.canManageAccounts).toBe(false);
      expect(curUser.permissions.canPOSSale).toBe(false);
    });

    it('分店帳號 (ma-ch / ma-c1 / ma-w) 登入後，getSessionUser() 與 getCurrentUser() 必須穩定維持分店身分，絕不跳回 admin', async () => {
      const chUser = await login('ma-ch', INITIAL_ACCOUNT_PASSWORDS['ma-ch']);
      expect(chUser.username).toBe('ma-ch');
      expect(chUser.storeId).toBe('BRANCH_C');

      const sessionAfterLogin = await api.getSessionUser();
      expect(sessionAfterLogin).not.toBeNull();
      expect(sessionAfterLogin?.id).toBe(chUser.id);
      expect(sessionAfterLogin?.username).toBe('ma-ch');

      const currentAfterLoadData = await api.getCurrentUser();
      expect(currentAfterLoadData.id).toBe(chUser.id);
      expect(currentAfterLoadData.username).toBe('ma-ch');
      expect(getSessionUserId()).toBe(chUser.id);
    });
  });

  // =========================================================================
  // 2. 分店權限開放策略：僅鎖定 canReceiveTransfer 與 canManageAccounts，其餘全開
  // =========================================================================
  describe('3.2 分店權限開放與鎖定邊界', () => {
    it('三間分店帳號 (ma-ch, ma-c1, ma-w) 應預設開啟除 canReceiveTransfer 與 canManageAccounts 外的全部 8 項權限', async () => {
      const accounts = await api.getUserAccounts();
      for (const code of ['ma-ch', 'ma-c1', 'ma-w']) {
        const branchAcc = accounts.find(a => a.username === code);
        expect(branchAcc).toBeDefined();
        expect(branchAcc!.permissions).toEqual({
          canPOSSale: true,
          canConfigureBackend: true,
          canCreatePO: true,
          canReceivePO: true,
          canDispatchTransfer: true,
          canReceiveTransfer: false, // 限制：分店不開放掃描簽收調撥
          canStocktake: true,
          canViewReports: true,
          canManageAccounts: false,  // 限制：僅限總店 Admin
          canDeleteRecords: true,
        });
      }
    });

    it('舊版 (v1) 分店權限快取在讀取時應自動遷移至 v2 分店完整權限', async () => {
      // 模擬舊版 localStorage 中 canConfigureBackend 為 false 的舊資料
      localStorage.setItem(
        STORAGE_KEYS.ACCOUNTS,
        JSON.stringify([
          {
            id: 'usr-brc-01',
            username: 'ma-ch',
            name: '彰化店銷售 (ma-ch)',
            title: '彰化店',
            role: 'branch_staff',
            storeId: 'BRANCH_C',
            storeName: '彰化店',
            avatarColor: 'bg-violet-600',
            phone: '04-722-8888',
            email: 'ma-ch@jyt-aiems.com',
            lastLogin: '剛剛',
            // 無 permissionsPolicyVersion (代表 v1)
            permissions: {
              canConfigureBackend: false,
              canCreatePO: true,
              canReceivePO: true,
              canDispatchTransfer: false,
              canReceiveTransfer: false,
              canPOSSale: true,
              canStocktake: true,
              canManageAccounts: false,
              canViewReports: true,
              canDeleteRecords: false,
            },
          },
        ])
      );

      const migrated = await api.getUserAccounts();
      const mach = migrated.find(a => a.username === 'ma-ch')!;
      expect(mach.permissionsPolicyVersion).toBe(2);
      expect(mach.permissions).toEqual(BRANCH_FULL_PERMISSIONS);
    });

    it('管理員微調分店權限後應持久保留，但強制鎖定 canReceiveTransfer 與 canManageAccounts 為 false', async () => {
      await login('admin', INITIAL_ACCOUNT_PASSWORDS['admin']);
      const accounts = await api.getUserAccounts();
      const mach = accounts.find(a => a.username === 'ma-ch')!;

      // 管理員嘗試開啟分店被禁止的 2 項權限，同時關閉 canDeleteRecords
      await api.batchUpdateUserPermissions(mach.id, {
        ...BRANCH_FULL_PERMISSIONS,
        canReceiveTransfer: true, // 應被強制攔截為 false
        canManageAccounts: true,  // 應被強制攔截為 false
        canDeleteRecords: false,  // 應保留管理員設定的 false
      });

      const updatedAccounts = await api.getUserAccounts();
      const updatedMach = updatedAccounts.find(a => a.username === 'ma-ch')!;
      expect(updatedMach.permissions.canReceiveTransfer).toBe(false);
      expect(updatedMach.permissions.canManageAccounts).toBe(false);
      expect(updatedMach.permissions.canDeleteRecords).toBe(false);
      expect(updatedMach.permissions.canConfigureBackend).toBe(true);
    });

    it('分店帳號透過 getAllowedTabs() 應可存取後端彩券設定 (backend_settings)、品項主檔 (products) 與 AI 分析 (ai_advisor)，但不可存取總店審計日誌 (admin_audit_logs)', async () => {
      const cfUser = await login('ma-c1', INITIAL_ACCOUNT_PASSWORDS['ma-c1']);
      const allowed = getAllowedTabs(cfUser);

      expect(allowed).toContain('dashboard');
      expect(allowed).toContain('sales');
      expect(allowed).toContain('purchases');
      expect(allowed).toContain('reports');
      expect(allowed).toContain('backend_settings');
      expect(allowed).toContain('products');
      expect(allowed).toContain('ai_advisor');
      expect(allowed).not.toContain('admin_audit_logs');
    });

    it('分店帳號呼叫帳號管理 API (createUserAccount / deleteUserAccount / batchUpdateUserPermissions) 應被拒絕', async () => {
      await login('ma-w', INITIAL_ACCOUNT_PASSWORDS['ma-w']);

      await expect(
        api.createUserAccount({
          username: 'hacker_branch',
          rawPassword: 'HackerPwd2026',
          storeId: 'BRANCH_B',
        })
      ).rejects.toThrow(/權限拒絕/);

      await expect(api.deleteUserAccount('usr-bra-01')).rejects.toThrow(/權限拒絕/);

      await expect(
        api.batchUpdateUserPermissions('usr-brb-01', ADMIN_FULL_PERMISSIONS)
      ).rejects.toThrow(/權限拒絕/);
    });
  });

  // =========================================================================
  // 3. 帳號完全獨立與密碼安全機制
  // =========================================================================
  describe('3.3 帳號完全獨立與各自密碼設定', () => {
    it('四組核心帳號 (admin, ma-ch, ma-c1, ma-w) 之初始密碼與雜湊鹽值均完全獨立且互不相同', () => {
      const hashes = [
        DEFAULT_HQ_CREDENTIAL_HASH,
        DEFAULT_CH_CREDENTIAL_HASH,
        DEFAULT_CF_CREDENTIAL_HASH,
        DEFAULT_WR_CREDENTIAL_HASH,
      ];
      const uniqueHashes = new Set(hashes);
      expect(uniqueHashes.size).toBe(4);
      hashes.forEach(h => expect(h.startsWith('sha256$v5$')).toBe(true));

      // 相同明文若呼叫 hashPasswordCredential 兩次，因隨機鹽值也應產生不同雜湊字串
      const h1 = hashPasswordCredential('TestPass2026');
      const h2 = hashPasswordCredential('TestPass2026');
      expect(h1).not.toBe(h2);
      expect(verifyPasswordCredential('TestPass2026', h1)).toBe(true);
      expect(verifyPasswordCredential('TestPass2026', h2)).toBe(true);
    });

    it('朝富店 (ma-c1) 已變更專屬密碼為 jie22586887：舊密碼 admin / CF-mac1-2026 一律拒絕，且舊快取自動升級至新密碼雜湊', async () => {
      // 模擬舊版快取（2026-11-23 變更前設定的舊雜湊）
      localStorage.setItem(
        'scratch_wms_accounts_v2',
        JSON.stringify([
          {
            id: 'usr-bra-01',
            username: 'ma-c1',
            name: '朝富店銷售 (ma-c1)',
            title: '朝富店進銷存與銷售帳號',
            role: 'branch_staff',
            storeId: 'BRANCH_A',
            storeName: '朝富店',
            avatarColor: 'bg-emerald-600',
            phone: '04-2258-8888',
            email: 'ma-c1@jyt-aiems.com',
            passwordHash: hashPasswordCredential('admin', 'legacy_old_salt'),
            passwordUpdatedAt: '2026-11-20T00:00:00.000Z',
            mustChangePassword: false,
            permissionsPolicyVersion: 2,
            permissions: BRANCH_FULL_PERMISSIONS,
          },
        ])
      );

      await expect(login('ma-c1', 'admin')).rejects.toThrow(/密碼驗證失敗/);
      await expect(login('ma-c1', 'CF-mac1-2026')).rejects.toThrow(/密碼驗證失敗/);

      const mac1User = await login('ma-c1', 'jie22586887');
      expect(mac1User.username).toBe('ma-c1');
      expect(mac1User.storeId).toBe('BRANCH_A');
      expect(mac1User.storeName).toBe('朝富店');
      expect(mac1User.mustChangePassword).toBe(false);
    });

    it('各分店專屬密碼獨立驗證：當各店自訂專屬密碼後，拿 A 店密碼登入 B 店帳號應被拒絕', async () => {
      const machInit = await login('ma-ch', 'admin');
      expect(machInit.username).toBe('ma-ch');
      expect(machInit.mustChangePassword).toBe(false);

      // 當彰化店 (ma-ch) 設定專屬密碼 Changhua888 後，舊預設密碼 admin 即失效，且不可拿來登入朝富店
      await updateUserPassword(machInit.id, 'Changhua888');
      await logout();

      await expect(login('ma-ch', 'admin')).rejects.toThrow(/密碼驗證失敗/);
      await expect(login('ma-c1', 'Changhua888')).rejects.toThrow(/密碼驗證失敗/);

      const machUser = await login('ma-ch', 'Changhua888');
      expect(machUser.username).toBe('ma-ch');
      expect(machUser.mustChangePassword).toBe(false);
    });

    it('使用者自行設定新密碼時：必須符合 8 碼英數混合，且不可與其他門市帳號密碼相同', async () => {
      // 1. 彰化店 (ma-ch) 登入並設定專屬密碼 Changhua888
      const mach = await login('ma-ch', INITIAL_ACCOUNT_PASSWORDS['ma-ch']);
      await expect(updateUserPassword(mach.id, 'short1')).rejects.toThrow(/至少需 8 個字元/);
      await expect(updateUserPassword(mach.id, '12345678')).rejects.toThrow(/英文字母/);
      await expect(updateUserPassword(mach.id, 'ma-ch2026')).rejects.toThrow(/不可直接包含帳號名稱/);

      const ok1 = await updateUserPassword(mach.id, 'Changhua888');
      expect(ok1).toBe(true);

      const machAfter = await api.getSessionUser();
      expect(machAfter?.mustChangePassword).toBe(false);
      await logout();

      // 2. 朝富店 (ma-c1) 登入並嘗試設定與彰化店相同的密碼 Changhua888 -> 應違反「帳號獨立原則」被攔截！
      const mac1 = await login('ma-c1', INITIAL_ACCOUNT_PASSWORDS['ma-c1']);
      await expect(updateUserPassword(mac1.id, 'Changhua888')).rejects.toThrow(/帳號獨立原則/);

      // 朝富店設定自己的專屬密碼 Chaofu999 -> 成功
      const ok2 = await updateUserPassword(mac1.id, 'Chaofu999');
      expect(ok2).toBe(true);
    });

    it('管理員代為重設分店帳號密碼後，該分店帳號 mustChangePassword 應為 true（下次登入須強制改為個人密碼）', async () => {
      await login('admin', INITIAL_ACCOUNT_PASSWORDS['admin']);
      const accounts = await api.getUserAccounts();
      const maw = accounts.find(a => a.username === 'ma-w')!;

      await updateUserPassword(maw.id, 'TempWuri2026');

      const refreshed = (await api.getUserAccounts()).find(a => a.username === 'ma-w')!;
      expect(refreshed.mustChangePassword).toBe(true);

      await logout();
      const mawLogin = await login('ma-w', 'TempWuri2026');
      expect(mawLogin.mustChangePassword).toBe(true);
    });

    it('重設示範資料 (resetSystemToSampleData) 絕不可覆蓋既有帳號與已設定的獨立密碼', async () => {
      const adminUser = await login('admin', INITIAL_ACCOUNT_PASSWORDS['admin']);
      await updateUserPassword(adminUser.id, 'HqMaster2026');

      // 建立一個新分店獨立帳號
      await api.createUserAccount({
        username: 'ma-ch-2',
        name: '彰化二號櫃',
        rawPassword: 'ChCounter2026',
        storeId: 'BRANCH_C',
      });

      const res = await api.resetSystemToSampleData();
      expect(res.success).toBe(true);

      const accountsAfterReset = await api.getUserAccounts();
      expect(accountsAfterReset.some(a => a.username === 'ma-ch-2')).toBe(true);

      // 驗證自訂密碼 HqMaster2026 依然有效
      await logout();
      const reloginAdmin = await login('admin', 'HqMaster2026');
      expect(reloginAdmin.username).toBe('admin');
      expect(reloginAdmin.mustChangePassword).toBe(false);
    });

    it('配發新帳號時強制檢查 username 與 email 唯一性，且精確匹配帳號不與預設分店帳號混淆', async () => {
      await login('admin', INITIAL_ACCOUNT_PASSWORDS['admin']);

      // 建立名稱含 chaofu 的自訂帳號 chaofu_staff1
      const customAcc = await api.createUserAccount({
        username: 'chaofu_staff1',
        name: '朝富店晚班人員',
        rawPassword: 'NightShift2026',
        storeId: 'BRANCH_A',
      });
      expect(customAcc.username).toBe('chaofu_staff1');

      // 重複建立同 username 應失敗
      await expect(
        api.createUserAccount({
          username: 'chaofu_staff1',
          rawPassword: 'AnotherPass2026',
          storeId: 'BRANCH_A',
        })
      ).rejects.toThrow(/已存在/);

      await logout();

      // 以 chaofu_staff1 登入時，必須精確登入 chaofu_staff1，不會被誤導向為 ma-c1
      const loggedCustom = await login('chaofu_staff1', 'NightShift2026');
      expect(loggedCustom.username).toBe('chaofu_staff1');
      expect(loggedCustom.id).toBe(customAcc.id);
    });

    it('同一帳號連續密碼錯誤達 3 次應觸發 5 分鐘暫時鎖定防護', async () => {
      for (let i = 1; i <= 2; i++) {
        await expect(login('ma-w', 'WrongPass000')).rejects.toThrow(/密碼驗證失敗/);
      }
      // 第 3 次錯誤觸發鎖定
      await expect(login('ma-w', 'WrongPass000')).rejects.toThrow(/已鎖定/);

      // 鎖定期間即使輸入正確密碼也會被阻擋
      await expect(login('ma-w', INITIAL_ACCOUNT_PASSWORDS['ma-w'])).rejects.toThrow(/已暫時鎖定/);
    });

    it('自訂總店管理員 Email (updateHqCustomConfig) 新增之帳號應保留獨立 username，不與主帳號 admin 衝突', async () => {
      await login('admin', INITIAL_ACCOUNT_PASSWORDS['admin']);
      await api.updateHqCustomConfig({ hqCustomEmail: 'boss.hq@jyt-aiems.com' });

      const accounts = await api.getUserAccounts();
      const primaryAdmin = accounts.find(a => a.id === 'usr-admin-00')!;
      const customHq = accounts.find(a => a.email === 'boss.hq@jyt-aiems.com')!;

      expect(primaryAdmin.username).toBe('admin');
      expect(customHq).toBeDefined();
      expect(customHq.username).toBe('boss.hq');
      expect(enforceUserRoleAndPermissions(customHq).username).toBe('boss.hq');
    });

    it('validatePasswordPolicy 應正確驗證密碼長度、英數混合、禁用弱密碼與跨帳號唯一性', async () => {
      const accounts = await api.getUserAccounts();
      expect(validatePasswordPolicy('short1', 'ma-ch', accounts).valid).toBe(false);
      expect(validatePasswordPolicy('onlyletters', 'ma-ch', accounts).valid).toBe(false);
      expect(validatePasswordPolicy('123456789', 'ma-ch', accounts).valid).toBe(false);
      expect(validatePasswordPolicy('HQ-admin-2026', 'ma-ch', accounts).valid).toBe(false);
      expect(validatePasswordPolicy('ValidPass2026', 'ma-ch', accounts).valid).toBe(true);
    });

    it('clampBranchPermissions 應確保任何情況下 canReceiveTransfer 與 canManageAccounts 皆為 false', () => {
      const clamped = clampBranchPermissions({
        canConfigureBackend: true,
        canReceiveTransfer: true,
        canManageAccounts: true,
      });
      expect(clamped.canConfigureBackend).toBe(true);
      expect(clamped.canReceiveTransfer).toBe(false);
      expect(clamped.canManageAccounts).toBe(false);
    });
  });
});
