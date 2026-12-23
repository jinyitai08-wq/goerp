/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { MobileBottomNav } from './components/MobileBottomNav';
import { BluetoothDisconnectModal } from './components/BluetoothDisconnectModal';
import { LoginView } from './components/LoginView';
import { ForcePasswordChangeView } from './components/ForcePasswordChangeView';
import type { UserManualSectionKey } from './components/UserManualModal';
import type { ReportsSubTab } from './components/ReportsView';
import type { AdminAuditSubTab } from './components/AdminAuditLogsView';
import { ScratchProduct, PurchaseOrder, StoreTransfer, ScratchSale, Store, StoreId, UserAccount, InventoryTransaction } from './types';
import { api } from './services/api';
import { initializeOfflineSyncLifecycle } from './services/cloudSync';
import { watchAuth, logout } from './services/auth';
import { getAllowedTabs, isSuperAdminAccount } from './services/permissions';
import { hardwareService, mapStoreIdToStorePlace } from './utils/webSerial';
import { soundManager } from './utils/audio';
import { offlineManager } from './utils/offlineManager';
import { INITIAL_USER_ACCOUNTS } from './utils/scratchData';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LazyViewBoundary } from './components/LazyViewBoundary';
import { formatTaipeiTimeOnly } from './utils/taipeiTime';
import {
  createRetryableLazyComponent,
  preloadPosChunksForUser
} from './utils/lazyChunkLoader';
import {
  ALL_APP_DATA_MODULES,
  createSessionLoadCoordinator,
  MODULE_DISPLAY_LABELS,
  type AppDataModule,
  type AppModulePayloads
} from './utils/sessionLoadCoordinator';
import { withPerfTimer } from './utils/perfDiagnostics';

const DashboardLazy = createRetryableLazyComponent('dashboard_view', () =>
  import('./components/DashboardView').then(m => ({ default: m.DashboardView }))
);
const ReportsLazy = createRetryableLazyComponent('reports_view', () =>
  import('./components/ReportsView').then(m => ({ default: m.ReportsView }))
);
const BackendSettingsLazy = createRetryableLazyComponent('backend_settings_view', () =>
  import('./components/BackendSettingsView').then(m => ({ default: m.BackendSettingsView }))
);
const PurchaseOrdersLazy = createRetryableLazyComponent('purchase_orders_view', () =>
  import('./components/PurchaseOrdersView').then(m => ({ default: m.PurchaseOrdersView }))
);
const TransfersLazy = createRetryableLazyComponent('transfers_view', () =>
  import('./components/TransfersView').then(m => ({ default: m.TransfersView }))
);
const SalesOrdersLazy = createRetryableLazyComponent('sales_orders_pos', () =>
  import('./components/SalesOrdersView').then(m => ({ default: m.SalesOrdersView }))
);
const CustomerDisplayLazy = createRetryableLazyComponent('customer_display_view', () =>
  import('./components/CustomerDisplayView').then(m => ({ default: m.CustomerDisplayView }))
);
const AdminAuditLogsLazy = createRetryableLazyComponent('admin_audit_logs_view', () =>
  import('./components/AdminAuditLogsView').then(m => ({ default: m.AdminAuditLogsView }))
);
const MasterDataLazy = createRetryableLazyComponent('master_data_view', () =>
  import('./components/MasterDataView').then(m => ({ default: m.MasterDataView }))
);
const AiAdvisorLazy = createRetryableLazyComponent('ai_advisor_view', () =>
  import('./components/AiAdvisorView').then(m => ({ default: m.AiAdvisorView }))
);
const HardwareDrawerLazy = createRetryableLazyComponent('hardware_drawer_modal', () =>
  import('./components/HardwareDrawer').then(m => ({ default: m.HardwareDrawer }))
);
const LabelDesignerModalLazy = createRetryableLazyComponent('label_designer_modal', () =>
  import('./components/LabelDesignerModal').then(m => ({ default: m.LabelDesignerModal }))
);
const InvoicePrintModalLazy = createRetryableLazyComponent('invoice_print_modal', () =>
  import('./components/InvoicePrintModal').then(m => ({ default: m.InvoicePrintModal }))
);
const AccountLinkModalLazy = createRetryableLazyComponent('account_link_modal', () =>
  import('./components/AccountLinkModal').then(m => ({ default: m.AccountLinkModal }))
);
const UserManualModalLazy = createRetryableLazyComponent('user_manual_modal', () =>
  import('./components/UserManualModal').then(m => ({ default: m.UserManualModal }))
);

export default function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [auditInitialSubTab, setAuditInitialSubTab] = useState<AdminAuditSubTab>('audit');
  const [reportsInitialSubTab, setReportsInitialSubTab] = useState<ReportsSubTab>('summary');
  const [isHardwareDrawerOpen, setIsHardwareDrawerOpen] = useState(false);
  const [localAgentUrl, setLocalAgentUrl] = useState('http://localhost:19888');
  const [isSerialConnected, setIsSerialConnected] = useState(false);
  const [isAgentConnected, setIsAgentConnected] = useState(true);
  const [offlineCount, setOfflineCount] = useState(() => offlineManager.getPendingCount());
  const [isOnline, setIsOnline] = useState(() => offlineManager.isOnline());
  const [offlineNoticeToast, setOfflineNoticeToast] = useState<{ text: string; count: number } | null>(null);
  const [selectedStoreFilter, setSelectedStoreFilter] = useState<StoreId | 'ALL'>('ALL');
  const [isCustomerDisplayMode, setIsCustomerDisplayMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      return params.get('view') === 'customer-display' || window.location.hash === '#customer-display';
    }
    return false;
  });

  useEffect(() => {
    const handleHashOrPop = () => {
      const params = new URLSearchParams(window.location.search);
      setIsCustomerDisplayMode(params.get('view') === 'customer-display' || window.location.hash === '#customer-display');
    };
    window.addEventListener('popstate', handleHashOrPop);
    window.addEventListener('hashchange', handleHashOrPop);
    return () => {
      window.removeEventListener('popstate', handleHashOrPop);
      window.removeEventListener('hashchange', handleHashOrPop);
    };
  }, []);

  // 訂閱網路狀態與離線待同步佇列變更，並啟動 IndexedDB 持久化交易佇列生命週期
  useEffect(() => {
    initializeOfflineSyncLifecycle();
    const unsub = offlineManager.subscribe((online, count) => {
      setIsOnline(online);
      setOfflineCount(count);
    });
    return () => {
      unsub();
    };
  }, []);

  // Mobile / Tablet Responsive Drawer & POS Keep-Alive State
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [hasActivatedSalesView, setHasActivatedSalesView] = useState(false);

  // Linked User Accounts & Multi-Store Authentication
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>(INITIAL_USER_ACCOUNTS);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [authFeedbackBanner, setAuthFeedbackBanner] = useState<{
    username: string;
    name: string;
    storeName: string;
    roleLabel: string;
    mustChangePassword?: boolean;
  } | null>(null);

  // Datasets for Taiwan Scratch Lottery WMS / ERP
  const [products, setProducts] = useState<ScratchProduct[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [transfers, setTransfers] = useState<StoreTransfer[]>([]);
  const [sales, setSales] = useState<ScratchSale[]>([]);
  const [inventoryTransactions, setInventoryTransactions] = useState<InventoryTransaction[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Label Designer Modal
  const [isLabelModalOpen, setIsLabelModalOpen] = useState(false);
  const [labelProduct, setLabelProduct] = useState<ScratchProduct | null>(null);
  const [labelTargetBin, setLabelTargetBin] = useState<string | undefined>(undefined);

  // Invoice & Receipt Print Modal
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);
  const [invoiceSale, setInvoiceSale] = useState<ScratchSale | null>(null);

  // User Manual Modal
  const [isUserManualOpen, setIsUserManualOpen] = useState(false);
  const [manualInitialSection, setManualInitialSection] = useState<UserManualSectionKey>('all');

  // Global Scanned Barcode Notification
  const [lastScannedBarcode, setLastScannedBarcode] = useState<string | null>(null);

  // Cloud Database Sync Status & Partial Module Load Guard States
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [cloudLastSynced, setCloudLastSynced] = useState<string | null>(null);
  const [missingModules, setMissingModules] = useState<AppDataModule[]>([]);
  const [writeBlockedReason, setWriteBlockedReason] = useState<string | null>(null);
  const [isRetryingMissingModules, setIsRetryingMissingModules] = useState(false);
  const [shiftHandoverSyncTick, setShiftHandoverSyncTick] = useState(0);

  const loadCoordinatorRef = useRef(createSessionLoadCoordinator());
  const currentUserRef = useRef<UserAccount | null>(null);
  currentUserRef.current = currentUser;
  const selectedStoreFilterRef = useRef<StoreId | 'ALL'>('ALL');
  selectedStoreFilterRef.current = selectedStoreFilter;
  const dataVersionRef = useRef<number>(0);

  const activeTabRef = useRef<string>(activeTab);
  activeTabRef.current = activeTab;
  const productsRef = useRef<ScratchProduct[]>(products);
  productsRef.current = products;
  const transfersRef = useRef<StoreTransfer[]>(transfers);
  transfersRef.current = transfers;
  const preloadedPosUserIdRef = useRef<string | null>(null);

  const commitLoadedPayload = useCallback((partial: AppModulePayloads, stage: 'critical_pos' | 'secondary_backoffice') => {
    if (partial.products !== undefined) {
      api.hydrateLocalProductCatalog(partial.products);
      setProducts(partial.products);
    }
    if (partial.purchaseOrders !== undefined) setPurchaseOrders(partial.purchaseOrders);
    if (partial.transfers !== undefined) setTransfers(partial.transfers);
    if (partial.sales !== undefined) setSales(partial.sales);
    if (partial.inventoryTransactions !== undefined) setInventoryTransactions(partial.inventoryTransactions);
    if (partial.stores !== undefined) setStores(partial.stores);
    if (partial.userAccounts !== undefined) setUserAccounts(partial.userAccounts);
    if (partial.sessionUser) setCurrentUser(partial.sessionUser);
    if (stage === 'critical_pos') {
      // 第一階段核心 POS 資料（權限、門市、商品庫存、銷售）就緒後即可解除初次載入遮罩，無須被次要後台表阻塞
      setIsLoading(false);
    }
  }, []);

  // 以登入工作階段、店別與資料版本合併同一請求，分階段先載入權限/門市/庫存/當班銷售，並在部分失敗時保留最後有效資料與停用危險寫入
  const refreshModules = useCallback(
    async (
      targetModules?: readonly AppDataModule[],
      overrideContext?: { user?: UserAccount | null; storeKey?: StoreId | 'ALL'; bumpVersion?: boolean }
    ) => {
      if (overrideContext?.bumpVersion) {
        dataVersionRef.current += 1;
      }
      const effectiveUser = overrideContext?.user !== undefined ? overrideContext.user : currentUserRef.current;
      const sessionKey = effectiveUser?.id || effectiveUser?.username || 'pending_session';
      const storeKey = overrideContext?.storeKey || selectedStoreFilterRef.current || effectiveUser?.storeId || 'ALL';

      try {
        const outcome = await loadCoordinatorRef.current.loadModules({
          sessionKey,
          storeKey,
          dataVersion: dataVersionRef.current,
          modules: targetModules,
          loaders: {
            sessionUser: () => api.getSessionUser(),
            stores: () => api.getStores(),
            products: () => api.getProducts(),
            sales: () => api.getSales(),
            purchaseOrders: () => api.getPurchaseOrders(),
            transfers: () => api.getTransfers(),
            inventoryTransactions: () => api.getInventoryTransactions(),
            userAccounts: () => api.getUserAccounts()
          },
          onCommitStage: commitLoadedPayload
        });

        // 若切店或登出使該次請求過期，直接忽略不可覆蓋新畫面
        if (outcome.abortedAsStale) {
          return outcome;
        }

        setMissingModules(outcome.missingModules);
        setWriteBlockedReason(outcome.writeBlockedReason);
        api.setCriticalModuleLoadGuard({
          permissionsLoaded: outcome.permissionsAvailable,
          inventoryLoaded: outcome.inventoryAvailable,
          missingModules: outcome.missingModules
        });

        const resolvedUser = outcome.data.sessionUser ?? effectiveUser;
        const isFullLoad = !targetModules || targetModules.length >= ALL_APP_DATA_MODULES.length;
        if (isFullLoad && isSuperAdminAccount(resolvedUser) && !outcome.coalesced) {
          const managerCleanup = offlineManager.cleanupExpiredRecords();
          const apiCleanup = await api.cleanupExpiredOfflineData();
          let syncedPending = 0;
          if (offlineManager.isOnline() && api.getOfflineQueueCount() > 0) {
            const syncRes = await api.syncOfflineQueue();
            syncedPending = syncRes.synced;
            offlineManager.cleanupExpiredRecords();
            await api.cleanupExpiredOfflineData();
          }
          if (managerCleanup.purgedCount > 0 || apiCleanup.hasChanges || syncedPending > 0) {
            dataVersionRef.current += 1;
            await loadCoordinatorRef.current.loadModules({
              sessionKey,
              storeKey,
              dataVersion: dataVersionRef.current,
              modules: ['products', 'purchaseOrders', 'transfers', 'sales', 'inventoryTransactions'],
              loaders: {
                sessionUser: () => api.getSessionUser(),
                stores: () => api.getStores(),
                products: () => api.getProducts(),
                sales: () => api.getSales(),
                purchaseOrders: () => api.getPurchaseOrders(),
                transfers: () => api.getTransfers(),
                inventoryTransactions: () => api.getInventoryTransactions(),
                userAccounts: () => api.getUserAccounts()
              },
              onCommitStage: commitLoadedPayload
            });
          }
        }

        setOfflineCount(api.getOfflineQueueCount());
        const status = api.getCloudSyncStatus();
        if (status.lastSyncTime) {
          setCloudLastSynced(status.lastSyncTime);
        }
        return outcome;
      } catch (err) {
        console.error('Failed to load Scratch Lottery ERP data', err);
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    [commitLoadedPayload]
  );

  const loadData = useCallback(async () => {
    await refreshModules();
  }, [refreshModules]);

  const handleRetryMissingModules = useCallback(async () => {
    const toRetry = missingModules.length > 0 ? missingModules : [...ALL_APP_DATA_MODULES];
    setIsRetryingMissingModules(true);
    try {
      await refreshModules(toRetry, { bumpVersion: true });
    } finally {
      setIsRetryingMissingModules(false);
    }
  }, [missingModules, refreshModules]);

  // Firebase Auth 狀態監聽與雲端資料庫雙向同步核對 (確保 Preview 與正式網頁系統即時對齊，且與 LoginView.onSuccess 合併同一工作階段請求)
  useEffect(() => {
    let isMounted = true;

    const unsubscribeAuth = watchAuth(async (user) => {
      if (!isMounted) return;
      if (user) {
        const isAdmin = isSuperAdminAccount(user);
        const initialStoreKey: StoreId | 'ALL' = isAdmin ? selectedStoreFilterRef.current : user.storeId;
        loadCoordinatorRef.current.advanceContext(user.id || user.username, initialStoreKey);
        const capturedEpoch = loadCoordinatorRef.current.getCurrentEpoch();

        setCurrentUser(user);
        setIsAuthChecking(false);

        // 先載入本機/快取核心模組並與 LoginView.onSuccess 合併同一請求，避免雙重 8+5 次讀取
        void refreshModules(undefined, { user, storeKey: initialStoreKey });

        // 向雲端資料庫拉取/對齊最新狀態（分波優先處理權限/門市/商品/當班銷售）
        let initialSyncOk = false;
        let syncedCount = 0;
        try {
          setIsCloudSyncing(true);
          const syncRes = await withPerfTimer('App:InitialCloudSync', () => api.syncAllFromCloud());
          initialSyncOk = syncRes.ok;
          syncedCount = syncRes.syncedCount;
        } catch (e) {
          console.warn('Initial cloud sync error:', e);
        } finally {
          if (isMounted) setIsCloudSyncing(false);
        }

        if (isMounted && capturedEpoch === loadCoordinatorRef.current.getCurrentEpoch()) {
          if (syncedCount > 0) {
            await refreshModules(undefined, { user, storeKey: initialStoreKey, bumpVersion: true });
          }
          const latestStatus = api.getCloudSyncStatus();
          if (initialSyncOk && latestStatus.status === 'synced' && latestStatus.lastSyncTime) {
            setCloudLastSynced(latestStatus.lastSyncTime);
          }
        }
      } else {
        loadCoordinatorRef.current.invalidateAll();
        api.setCriticalModuleLoadGuard({ permissionsLoaded: true, inventoryLoaded: true, missingModules: [] });
        setMissingModules([]);
        setWriteBlockedReason(null);
        setCurrentUser(null);
        setIsAuthChecking(false);
        setIsLoading(false);
      }
    });

    // 監聽 Firestore / SSE / 跨分頁即時遠端廣播變更：僅局部更新受影響的 React 狀態集合，嚴禁觸發 8 張表全表重查 (loadData)
    const unsubscribeRemote = api.subscribeRemoteCloudUpdates((docName, updatedPayload) => {
      if (!isMounted) return;
      const key = docName.toLowerCase();
      if (key === 'products' || key === 'scratch_products_v1') {
        if (Array.isArray(updatedPayload)) {
          api.hydrateLocalProductCatalog(updatedPayload);
          setProducts(updatedPayload);
        } else {
          void refreshModules(['products'], { bumpVersion: true });
        }
      } else if (key === 'sales' || key === 'scratch_sales_v1') {
        if (Array.isArray(updatedPayload)) setSales(updatedPayload);
        else void refreshModules(['sales'], { bumpVersion: true });
      } else if (key === 'purchase_orders' || key === 'scratch_purchase_orders_v1') {
        if (Array.isArray(updatedPayload)) setPurchaseOrders(updatedPayload);
        else void refreshModules(['purchaseOrders'], { bumpVersion: true });
      } else if (key === 'transfers' || key === 'scratch_transfers_v1') {
        if (Array.isArray(updatedPayload)) setTransfers(updatedPayload);
        else void refreshModules(['transfers'], { bumpVersion: true });
      } else if (key === 'inventory_tx' || key === 'scratch_inventory_tx_v1') {
        if (Array.isArray(updatedPayload)) setInventoryTransactions(updatedPayload);
        else void refreshModules(['inventoryTransactions'], { bumpVersion: true });
      } else if (key === 'accounts' || key === 'scratch_accounts_v1') {
        if (Array.isArray(updatedPayload)) setUserAccounts(updatedPayload);
        else void refreshModules(['userAccounts'], { bumpVersion: true });
      } else if (key === 'shift_handovers' || key === 'scratch_shift_handovers_v1') {
        setShiftHandoverSyncTick(t => t + 1);
      }
      setCloudLastSynced(formatTaipeiTimeOnly());
    });

    // 多機前景與重連輕量版號巡檢：
    // 1. 已登入且分頁可見時，每 20–30 秒附隨機抖動 (jitter) 檢查輕量版號（無異動不下載全表，且 checkCloudVersionDiffAndSync 內部具 single-flight 合併）
    // 2. 網路恢復連線 (online)、視窗喚醒與切回可見分頁 (focus / visibilitychange) 立即核對
    let lastWakeupCheckAt = 0;
    let foregroundTimerId: ReturnType<typeof setTimeout> | null = null;

    const runLightweightVersionCheck = async (reason: 'timer' | 'wakeup' | 'online') => {
      if (!isMounted) return;
      if (!currentUserRef.current) return;
      if (reason !== 'online' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      const now = Date.now();
      if (reason === 'wakeup' && now - lastWakeupCheckAt < 1500) {
        return;
      }
      if (reason === 'wakeup' || reason === 'online') {
        lastWakeupCheckAt = now;
      }

      const capturedEpoch = loadCoordinatorRef.current.getCurrentEpoch();
      try {
        const diffRes = await api.checkCloudVersionDiffAndSync();
        if (!isMounted || capturedEpoch !== loadCoordinatorRef.current.getCurrentEpoch()) return;
        if (diffRes.changedAppModules.length > 0 && diffRes.syncedCount > 0) {
          if (diffRes.changedAppModules.includes('shiftHandovers')) {
            setShiftHandoverSyncTick(t => t + 1);
          }
          const coreModules = diffRes.changedAppModules.filter(
            (m): m is AppDataModule => m !== 'shiftHandovers'
          );
          if (coreModules.length > 0) {
            await refreshModules(coreModules, { bumpVersion: true });
          }
        }
        const latestStatus = api.getCloudSyncStatus();
        if (isMounted && diffRes.ok && latestStatus.status === 'synced' && latestStatus.lastSyncTime) {
          setCloudLastSynced(latestStatus.lastSyncTime);
        }
      } catch {}
    };

    const scheduleNextForegroundCheck = () => {
      if (!isMounted) return;
      if (foregroundTimerId !== null) {
        clearTimeout(foregroundTimerId);
      }
      // 20–30 秒隨機延遲，避免多台 POS 同秒齊發請求
      const jitterDelayMs = 20_000 + Math.floor(Math.random() * 10_000);
      foregroundTimerId = setTimeout(async () => {
        await runLightweightVersionCheck('timer');
        scheduleNextForegroundCheck();
      }, jitterDelayMs);
    };
    scheduleNextForegroundCheck();

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void runLightweightVersionCheck('wakeup');
    };
    const handleOnlineReconnect = () => {
      void runLightweightVersionCheck('online');
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('online', handleOnlineReconnect);

    // 監聽同步狀態事件
    const unsubscribeStatus = api.subscribeCloudSyncStatus((status) => {
      if (status.lastSyncTime) {
        setCloudLastSynced(status.lastSyncTime);
      }
    });

    return () => {
      isMounted = false;
      if (foregroundTimerId !== null) {
        clearTimeout(foregroundTimerId);
      }
      unsubscribeAuth();
      unsubscribeRemote();
      unsubscribeStatus();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('online', handleOnlineReconnect);
    };
  }, [refreshModules]);

  // 登入分店帳號時自動對齊工作站掃描器歸屬門市（避免朝富店/溪南店掃碼日誌誤記為預設彰化總店）
  useEffect(() => {
    const storeId = currentUser?.storeId;
    if (!storeId || storeId === 'HQ') return;
    const expectedPlace = mapStoreIdToStorePlace(storeId);
    const curWs = hardwareService.getWorkstationConfig();
    if (curWs.storeId !== storeId || curWs.storePlace !== expectedPlace) {
      hardwareService.updateWorkstationConfig({ storePlace: expectedPlace });
    }
  }, [currentUser?.storeId]);

  // 手動觸發雲端同步與雙向時間戳對齊 (拉取失敗時僅保留本機具明確 opId 之待傳變更並退避重試，禁止以全庫推送作自動補救)
  const handleManualCloudSync = async () => {
    setIsCloudSyncing(true);
    try {
      const syncRes = await withPerfTimer('App:ManualCloudSync', () => api.runSafeManualCloudSync());
      await refreshModules(undefined, { bumpVersion: true });
      const latestStatus = api.getCloudSyncStatus();
      if (syncRes.ok && latestStatus.status === 'synced' && latestStatus.lastSyncTime) {
        setCloudLastSynced(latestStatus.lastSyncTime);
      }
    } catch (e) {
      console.error('Manual cloud sync failed:', e);
    } finally {
      setIsCloudSyncing(false);
    }
  };

  // Global USB Barcode & 2D DataMatrix Scanner Listener (FT-6800) — 以穩定 Ref 讀取最新分頁與快取，避免每次狀態更新重複拆卸/重綁鍵盤監聽器
  useEffect(() => {
    const cleanup = hardwareService.initGlobalKeyboardListener(async (barcode) => {
      setLastScannedBarcode(barcode);
      setTimeout(() => setLastScannedBarcode(null), 3000);

      const curTab = activeTabRef.current;
      const curProducts = productsRef.current;
      const curTransfers = transfersRef.current;
      const curUser = currentUserRef.current;

      // 離線狀態偵測與佇列防護 (Offline Detection & Local Queueing)
      if (!offlineManager.isOnline()) {
        const verification = offlineManager.verifyBarcode(barcode, curProducts);
        const prod = verification.product;
        const actionType = curTab === 'purchases' 
          ? 'receive_po' 
          : curTab === 'transfers' 
          ? 'receive_transfer' 
          : curTab === 'sales' 
          ? 'retail_sale' 
          : 'general';

        const { queueCount } = offlineManager.enqueueScan({
          rawBarcode: barcode,
          actionType,
          storeId: (curUser?.storeId as StoreId) || 'BRANCH_A',
          storeName: curUser?.storeName || '門市',
          parsedInfo: {
            gameNo: prod?.gameNo || verification.parsed.gameNo,
            productName: prod?.name || verification.parsed.productName,
            denomination: prod?.denomination || verification.parsed.denomination,
            bookNo: verification.parsed.bookNo,
            ticketNo: verification.parsed.ticketNo
          }
        });

        setOfflineNoticeToast({
          text: '目前離線，資料將進入佇列',
          count: queueCount
        });
        setTimeout(() => setOfflineNoticeToast(null), 4000);
        return;
      }

      // Context-aware automatic handling based on current active tab (Online Mode):
      if (curTab === 'purchases') {
        window.dispatchEvent(
          new CustomEvent('scratch-purchases-hardware-scan', {
            detail: { barcode }
          })
        );
      } else if (curTab === 'transfers') {
        const activeTR = curTransfers.find(t => t.status === 'in_transit');
        if (activeTR) {
          const res = await api.receiveTransfer(activeTR.id, '分店門市 (掃描簽收訖)');
          if (res.ok) {
            const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getTransfers()]);
            api.hydrateLocalProductCatalog(latestProds);
            setProducts(latestProds);
            setTransfers(latestPos);
          }
        }
      } else {
        soundManager.playSuccess();
      }
    });

    return () => {
      cleanup();
    };
  }, []);

  const handleOpenLabelModal = (product: ScratchProduct, targetBin?: string) => {
    setLabelProduct(product);
    setLabelTargetBin(targetBin);
    setIsLabelModalOpen(true);
  };

  const handleOpenInvoiceModal = (sale: ScratchSale) => {
    setInvoiceSale(sale);
    setIsInvoiceModalOpen(true);
  };

  const handleSyncOfflineQueue = async () => {
    try {
      setIsCloudSyncing(true);
      const res = await offlineManager.syncQueueNow();
      await loadData();
      if (res.synced > 0) {
        setOfflineNoticeToast({
          text: `離線佇列已成功將 ${res.synced} 筆掃碼同步至雲端！`,
          count: offlineManager.getPendingCount()
        });
        setTimeout(() => setOfflineNoticeToast(null), 3500);
      }
    } catch (e) {
      console.error('Offline queue sync error:', e);
    } finally {
      setIsCloudSyncing(false);
    }
  };

  const handleGlobalScanSuccess = async (barcode: string, targetAction: string = 'AUTO') => {
    setLastScannedBarcode(barcode);
    setTimeout(() => setLastScannedBarcode(null), 4000);

    const matchedProd = products.find(p => 
      p && (
        p.barcode === barcode || 
        (p.gameNo && p.gameNo === barcode) || 
        (p.gameNo && barcode.startsWith(p.gameNo)) ||
        (p.gameNo && barcode.includes(p.gameNo))
      )
    );

    // Determine actual effective action
    const action = targetAction === 'AUTO' 
      ? (activeTab === 'purchases' ? 'PURCHASE' : activeTab === 'transfers' ? 'TRANSFER' : activeTab === 'sales' ? 'POS' : 'LOOKUP')
      : targetAction;

    // 離線防護：若處於離線狀態，直接安全記入佇列並提示使用者
    if (!offlineManager.isOnline()) {
      const verification = offlineManager.verifyBarcode(barcode, products);
      const prod = verification.product || matchedProd;
      const actionType = action === 'PURCHASE' 
        ? 'receive_po' 
        : action === 'TRANSFER' 
        ? 'receive_transfer' 
        : action === 'POS' 
        ? 'retail_sale' 
        : 'general';

      const { queueCount } = offlineManager.enqueueScan({
        rawBarcode: barcode,
        actionType,
        storeId: (currentUser?.storeId as StoreId) || 'BRANCH_A',
        storeName: currentUser?.storeName || '門市',
        parsedInfo: {
          gameNo: prod?.gameNo || verification.parsed.gameNo,
          productName: prod?.name || verification.parsed.productName,
          denomination: prod?.denomination || verification.parsed.denomination,
          bookNo: verification.parsed.bookNo,
          ticketNo: verification.parsed.ticketNo
        }
      });

      setOfflineNoticeToast({
        text: '目前離線，資料將進入佇列',
        count: queueCount
      });
      setTimeout(() => setOfflineNoticeToast(null), 4000);
      return;
    }

    if (action === 'PURCHASE') {
      if (activeTab !== 'purchases') {
        setActiveTab('purchases');
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('scratch-purchases-hardware-scan', {
              detail: { barcode }
            })
          );
        }, 80);
      } else {
        window.dispatchEvent(
          new CustomEvent('scratch-purchases-hardware-scan', {
            detail: { barcode }
          })
        );
      }
    } else if (action === 'TRANSFER') {
      const activeTR = transfers.find(t => t.status === 'in_transit');
      if (activeTR) {
        const res = await api.receiveTransfer(activeTR.id, '分店門市 (相機掃描簽收訖)');
        if (res.ok) {
          setActiveTab('transfers');
          loadData();
        }
      }
    } else if (action === 'POS') {
      setActiveTab('sales');
    } else if (action === 'LOOKUP') {
      setActiveTab('dashboard');
    }
  };

  const handleSimulateScan = (barcode: string) => {
    handleGlobalScanSuccess(barcode, 'AUTO');
  };

  // 帳號完全獨立：禁止未驗證密碼直接切換至其他帳號，切換帳號須登出並輸入目標帳號之專屬密碼
  const handleSwitchToHqAdmin = async () => {
    loadCoordinatorRef.current.invalidateAll();
    await logout();
    setCurrentUser(null);
    soundManager.playClick();
  };

  const handleLogout = async () => {
    loadCoordinatorRef.current.invalidateAll();
    await logout();
    setCurrentUser(null);
    soundManager.playClick();
  };

  // 依據帳號實際權限 (getAllowedTabs) 控制可存取分頁，並在登入後依 canPOSSale 權限自動預載 POS 模組以確保離線營運已快取
  useEffect(() => {
    if (currentUser) {
      const isAdmin = isSuperAdminAccount(currentUser);
      if (!isAdmin) {
        setSelectedStoreFilter(currentUser.storeId);
      }
      const allowed = getAllowedTabs(currentUser);
      if (!allowed.includes(activeTab)) {
        setActiveTab(allowed.includes('sales') ? 'sales' : (allowed[0] || 'dashboard'));
      } else if (activeTab === 'transfers') {
        setActiveTab('purchases');
      }
      const userKey = currentUser.id || currentUser.username;
      if (preloadedPosUserIdRef.current !== userKey) {
        preloadedPosUserIdRef.current = userKey;
        void preloadPosChunksForUser(currentUser, [
          SalesOrdersLazy.preload,
          InvoicePrintModalLazy.preload
        ]).catch(err => {
          console.warn('[POS Preload] Background POS preload deferred:', err);
        });
      }
    } else {
      preloadedPosUserIdRef.current = null;
      setHasActivatedSalesView(false);
    }
  }, [currentUser, activeTab]);

  // 一旦進入 POS 銷售分頁即保持掛載，避免切換分頁查詢或他頁載入重試時清空購物車；切回銷售頁自動還原掃碼輸入焦點
  useEffect(() => {
    if (activeTab === 'sales' && currentUser && !currentUser.mustChangePassword) {
      setHasActivatedSalesView(true);
      const timer = setTimeout(() => {
        if (typeof document === 'undefined') return;
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT')) {
          return;
        }
        const posScanInput = document.querySelector<HTMLInputElement>(
          '[data-pos-scan-input="true"], input[placeholder*="掃描彩券"], input[placeholder*="掃描條碼"], input[placeholder*="條碼"]'
        );
        posScanInput?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [activeTab, currentUser]);

  const handleSelectStoreFilter = (store: StoreId | 'ALL') => {
    if (!currentUser) return;
    const isAdmin = isSuperAdminAccount(currentUser);
    const nextStore = isAdmin ? store : currentUser.storeId;
    loadCoordinatorRef.current.advanceContext(currentUser.id || currentUser.username, nextStore);
    setSelectedStoreFilter(nextStore);
  };

  // 驗證 Firebase Auth 登入狀態中
  if (isAuthChecking) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-900 text-white">
        <div className="flex flex-col items-center space-y-4">
          <div className="w-12 h-12 border-4 border-amber-500 border-t-transparent rounded-full animate-spin"></div>
          <div className="text-sm tracking-wider text-slate-300 font-medium font-mono">台灣彩券 WMS 雲端系統安全驗證中...</div>
        </div>
      </div>
    );
  }

  // 尚未登入時：導向專屬安全性分流登入介面
  if (!currentUser) {
    return (
      <ErrorBoundary>
        <LoginView
          onSuccess={(user) => {
            const isAdmin = user.role === 'admin' || user.role === 'hq_admin';
            const targetStoreKey: StoreId | 'ALL' = isAdmin ? 'ALL' : user.storeId;
            loadCoordinatorRef.current.advanceContext(user.id || user.username, targetStoreKey);
            setCurrentUser(user);
            setAuthFeedbackBanner({
              username: user.username,
              name: user.name,
              storeName: user.storeName,
              roleLabel: isAdmin ? '總店最高管理權限 (全域進銷存與稽核日誌)' : `${user.storeName}專屬進銷存與 POS 收銀權限`,
              mustChangePassword: user.mustChangePassword
            });
            if (isAdmin) {
              setSelectedStoreFilter('ALL');
              setActiveTab('dashboard');
            } else {
              setSelectedStoreFilter(user.storeId);
              setActiveTab('sales');
            }
            void refreshModules(undefined, { user, storeKey: targetStoreKey });
          }}
        />
      </ErrorBoundary>
    );
  }

  // 首次登入或使用臨時/初始密碼時：強制要求先設定符合規範之個人獨立密碼
  if (currentUser.mustChangePassword) {
    return (
      <ErrorBoundary>
        <ForcePasswordChangeView
          currentUser={currentUser}
          onPasswordChanged={(updatedUser) => {
            setCurrentUser(updatedUser);
            setAuthFeedbackBanner(prev =>
              prev ? { ...prev, mustChangePassword: false } : null
            );
            loadData();
          }}
          onLogout={handleLogout}
        />
      </ErrorBoundary>
    );
  }

  // If URL requested dedicated standalone external customer display mode
  if (isCustomerDisplayMode) {
    return (
      <ErrorBoundary>
        <LazyViewBoundary viewTitle="雙螢幕顧客顯示器" onRetryPreload={CustomerDisplayLazy.preload}>
          <CustomerDisplayLazy.Component
            isStandalone={true}
            products={products}
            currentUser={currentUser}
            onCloseStandalone={() => {
              const url = new URL(window.location.href);
              url.searchParams.delete('view');
              window.location.href = url.pathname;
            }}
          />
        </LazyViewBoundary>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="flex h-screen w-screen bg-[#F8FAFC] font-sans overflow-hidden text-slate-800">
        
        {/* High Density Lottery WMS Sidebar (Desktop & Mobile Slide-out Drawer) */}
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          isAgentConnected={isAgentConnected}
          isSerialConnected={isSerialConnected}
          onOpenHardwareDrawer={() => setIsHardwareDrawerOpen(true)}
          onOpenManual={() => {
            setManualInitialSection('hardware');
            setIsUserManualOpen(true);
          }}
          currentUser={currentUser}
          onOpenAccountModal={() => setIsAccountModalOpen(true)}
          isMobileMenuOpen={isMobileMenuOpen}
          onCloseMobileMenu={() => setIsMobileMenuOpen(false)}
        />

        {/* Main Workspace Area */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[#F8FAFC]">
          
          {/* Responsive Header Bar */}
          <Header
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            isSerialConnected={isSerialConnected}
            isAgentConnected={isAgentConnected}
            offlineCount={offlineCount}
            onOpenHardwareDrawer={() => setIsHardwareDrawerOpen(true)}
            onSyncOfflineQueue={handleSyncOfflineQueue}
            selectedStoreFilter={selectedStoreFilter}
            onSelectStoreFilter={handleSelectStoreFilter}
            currentUser={currentUser}
            onOpenAccountModal={() => setIsAccountModalOpen(true)}
            onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            isCloudSyncing={isCloudSyncing}
            cloudLastSynced={cloudLastSynced}
            onManualSyncCloud={handleManualCloudSync}
            onOpenManual={() => {
              setManualInitialSection('all');
              setIsUserManualOpen(true);
            }}
          />

        {/* Global Offline Scan Notification Toast */}
        {offlineNoticeToast && (
          <div className="fixed top-20 right-4 sm:right-6 z-50 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 px-4 py-3 rounded-2xl shadow-2xl border-2 border-amber-300 flex items-center gap-3 animate-fade-in font-bold">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-950 animate-ping shrink-0" />
            <div>
              <div className="text-xs sm:text-sm font-black flex items-center gap-1.5">
                <span>⚠️ {offlineNoticeToast.text}</span>
              </div>
              <div className="text-[11px] font-mono text-amber-950 mt-0.5">
                佇列待同步數量: {offlineNoticeToast.count} 筆（連線恢復後自動在背景依序同步）
              </div>
            </div>
          </div>
        )}

        {/* Global Last Scanned Barcode Floating Notification Banner */}
        {lastScannedBarcode && (
          <div className="fixed bottom-16 lg:bottom-6 right-4 sm:right-6 z-50 bg-blue-600 text-white px-4 py-2.5 rounded-xl shadow-xl flex items-center gap-3 border border-blue-400 animate-bounce">
            <span className="w-2 h-2 rounded-full bg-white animate-ping" />
            <div className="text-xs">
              <span className="text-blue-200">條碼即時讀取：</span>
              <span className="font-mono font-bold ml-1 text-sm tracking-wider">{lastScannedBarcode}</span>
            </div>
          </div>
        )}

        {/* Scrollable Responsive View Area */}
        <main className="flex-1 overflow-y-auto p-3 sm:p-5 md:p-6 space-y-4 sm:space-y-6">
          {authFeedbackBanner && (
            <div className="bg-emerald-950 text-emerald-100 border border-emerald-500/40 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
              <div className="flex items-start sm:items-center gap-2.5 text-xs">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0 mt-1 sm:mt-0" />
                <div>
                  <span className="font-bold text-white">
                    ✅ 身分認證通過：{authFeedbackBanner.name} ({authFeedbackBanner.username})
                  </span>
                  <span className="mx-2 text-emerald-400">|</span>
                  <span>所屬門市：{authFeedbackBanner.storeName}</span>
                  <span className="mx-2 text-emerald-400">|</span>
                  <span className="text-emerald-200">{authFeedbackBanner.roleLabel}</span>
                  {authFeedbackBanner.mustChangePassword && (
                    <span className="ml-2 inline-block px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-300 text-[11px] font-bold">
                      目前使用預設密碼 admin，建議修改為 6 碼以上安全密碼
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsAccountModalOpen(true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer"
                >
                  帳號與密碼設定
                </button>
                <button
                  type="button"
                  onClick={() => setAuthFeedbackBanner(null)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition cursor-pointer"
                >
                  關閉提示
                </button>
              </div>
            </div>
          )}
          {missingModules.length > 0 && (
            <div
              role="alert"
              className="bg-rose-950 text-rose-100 border-2 border-rose-500/70 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-md"
            >
              <div className="space-y-1 text-xs">
                <div className="font-black text-white flex items-center gap-2">
                  <span>⚠️ 部分資料模組尚未載入完成（已保留最後有效資料）</span>
                </div>
                <div className="text-rose-200">
                  缺少模組：
                  <span className="font-bold text-amber-300 ml-1">
                    {missingModules.map(m => MODULE_DISPLAY_LABELS[m] || m).join('、')}
                  </span>
                </div>
                {writeBlockedReason && (
                  <div className="text-amber-300 font-bold">
                    🔒 安全保護：{writeBlockedReason}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={isRetryingMissingModules}
                onClick={handleRetryMissingModules}
                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer shrink-0"
              >
                {isRetryingMissingModules ? '重試載入中...' : '重試載入缺失模組'}
              </button>
            </div>
          )}
          {isLoading ? (
            <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-3">
              <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
              <p className="text-xs text-slate-500 font-mono">載入台灣彩券刮刮樂進銷存數據庫...</p>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && (
                <LazyViewBoundary viewTitle="營運總覽儀表板" onRetryPreload={DashboardLazy.preload}>
                  <DashboardLazy.Component
                    products={products}
                    purchaseOrders={purchaseOrders}
                    transfers={transfers}
                    sales={sales}
                    inventoryTransactions={inventoryTransactions}
                    currentUser={currentUser}
                    lastScannedBarcode={lastScannedBarcode}
                    onRefresh={() => void refreshModules(undefined, { bumpVersion: true })}
                    onOpenAccountModal={() => setIsAccountModalOpen(true)}
                    onNavigateTab={(tab) => {
                      if (tab === 'reports') setReportsInitialSubTab('summary');
                      if (tab === 'admin_audit_logs') setAuditInitialSubTab('audit');
                      setActiveTab(tab);
                    }}
                    onOpenStocktakeAudit={() => {
                      const isHq = currentUser.role === 'admin' || currentUser.role === 'hq_admin';
                      if (isHq) {
                        setAuditInitialSubTab('stocktake_audit');
                        setActiveTab('admin_audit_logs');
                      } else {
                        setReportsInitialSubTab('adjustments');
                        setActiveTab('reports');
                      }
                    }}
                    onOpenLabelModal={handleOpenLabelModal}
                    onSimulateScan={handleSimulateScan}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'reports' && (
                <LazyViewBoundary viewTitle="營收與交班報表中心" onRetryPreload={ReportsLazy.preload}>
                  <ReportsLazy.Component
                    sales={sales}
                    products={products}
                    stores={stores}
                    currentUser={currentUser}
                    initialSubTab={reportsInitialSubTab}
                    onOpenInvoiceModal={handleOpenInvoiceModal}
                    onRefreshData={() => void refreshModules(['products', 'sales', 'inventoryTransactions'], { bumpVersion: true })}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'backend_settings' && (
                <LazyViewBoundary viewTitle="後台系統與帳號設定" onRetryPreload={BackendSettingsLazy.preload}>
                  <BackendSettingsLazy.Component
                    products={products}
                    currentUser={currentUser}
                    userAccounts={userAccounts}
                    stores={stores}
                    onRefresh={() => void refreshModules(['products', 'stores'], { bumpVersion: true })}
                    onRefreshAccounts={() => void refreshModules(['userAccounts', 'sessionUser'], { bumpVersion: true })}
                    onOpenLabelModal={handleOpenLabelModal}
                    onSwitchToHqAdmin={handleSwitchToHqAdmin}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'purchases' && (
                <LazyViewBoundary viewTitle="進貨驗收與採購管理" onRetryPreload={PurchaseOrdersLazy.preload}>
                  <PurchaseOrdersLazy.Component
                    purchaseOrders={purchaseOrders}
                    products={products}
                    currentUser={currentUser}
                    onRefresh={() => void refreshModules(['products', 'purchaseOrders', 'inventoryTransactions'], { bumpVersion: true })}
                    onOptimisticProductsUpdate={setProducts}
                    onOptimisticPurchaseOrdersUpdate={setPurchaseOrders}
                    onOpenLabelModal={handleOpenLabelModal}
                    onSwitchToHqAdmin={handleSwitchToHqAdmin}
                    localAgentUrl={localAgentUrl}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'transfers' && (
                <LazyViewBoundary viewTitle="跨店調撥與簽收" onRetryPreload={TransfersLazy.preload}>
                  <TransfersLazy.Component
                    transfers={transfers}
                    products={products}
                    currentUser={currentUser}
                    onRefresh={() => void refreshModules(['products', 'transfers', 'inventoryTransactions'], { bumpVersion: true })}
                    onOpenLabelModal={handleOpenLabelModal}
                  />
                </LazyViewBoundary>
              )}

              {(activeTab === 'sales' || hasActivatedSalesView) && (
                <div className={activeTab === 'sales' ? 'block' : 'hidden'}>
                  <LazyViewBoundary viewTitle="門市 POS 櫃台銷售收銀" onRetryPreload={SalesOrdersLazy.preload}>
                    <SalesOrdersLazy.Component
                      sales={sales}
                      products={products}
                      currentUser={currentUser}
                      shiftHandoverSyncTick={shiftHandoverSyncTick}
                      onRefresh={(scopedMods) =>
                        void refreshModules(
                          scopedMods && scopedMods.length > 0 ? scopedMods : ['products', 'sales'],
                          { bumpVersion: true }
                        )
                      }
                      onOptimisticProductsUpdate={setProducts}
                      onOptimisticSalesUpdate={setSales}
                      onOpenInvoiceModal={handleOpenInvoiceModal}
                    />
                  </LazyViewBoundary>
                </div>
              )}

              {activeTab === 'customer_display' && (
                <LazyViewBoundary viewTitle="雙螢幕顧客顯示器" onRetryPreload={CustomerDisplayLazy.preload}>
                  <CustomerDisplayLazy.Component
                    isStandalone={false}
                    products={products}
                    currentUser={currentUser}
                    lastScannedBarcode={lastScannedBarcode}
                    onPopOut={() => {
                      const url = new URL(window.location.href);
                      url.searchParams.set('view', 'customer-display');
                      const link = document.createElement('a');
                      link.href = url.toString();
                      link.target = '_blank';
                      link.rel = 'noopener noreferrer';
                      link.click();
                    }}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'admin_audit_logs' && (
                <LazyViewBoundary viewTitle="操作日誌與盤點稽核" onRetryPreload={AdminAuditLogsLazy.preload}>
                  <AdminAuditLogsLazy.Component
                    currentUser={currentUser}
                    initialSubTab={auditInitialSubTab}
                    onRefreshInventory={() => void refreshModules(['products', 'inventoryTransactions'], { bumpVersion: true })}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'products' && (
                <LazyViewBoundary viewTitle="刮刮樂彩券主檔管理" onRetryPreload={MasterDataLazy.preload}>
                  <MasterDataLazy.Component
                    products={products}
                    currentUser={currentUser}
                    onRefresh={() => void refreshModules(['products'], { bumpVersion: true })}
                    onOpenLabelModal={handleOpenLabelModal}
                    onNavigateToSettings={() => setActiveTab('backend_settings')}
                  />
                </LazyViewBoundary>
              )}

              {activeTab === 'ai_advisor' && (
                <LazyViewBoundary viewTitle="智慧庫存與補貨分析" onRetryPreload={AiAdvisorLazy.preload}>
                  <AiAdvisorLazy.Component
                    products={products}
                    transfers={transfers}
                    sales={sales}
                    onNavigateTab={setActiveTab}
                  />
                </LazyViewBoundary>
              )}
            </>
          )}
        </main>
      </div>

      {/* Linked Accounts & Multi-Store Management Modal */}
      {isAccountModalOpen && (
        <Suspense fallback={null}>
          <AccountLinkModalLazy.Component
            isOpen={isAccountModalOpen}
            onClose={() => setIsAccountModalOpen(false)}
            currentUser={currentUser}
            userAccounts={userAccounts}
            stores={stores}
            onSelectUser={(u) => setCurrentUser(u)}
            onRefreshAccounts={loadData}
            onLogout={handleLogout}
          />
        </Suspense>
      )}

      {/* Hardware Drawer / Web Serial Controller */}
      {isHardwareDrawerOpen && (
        <Suspense fallback={null}>
          <HardwareDrawerLazy.Component
            isOpen={isHardwareDrawerOpen}
            onClose={() => setIsHardwareDrawerOpen(false)}
            localAgentUrl={localAgentUrl}
            setLocalAgentUrl={setLocalAgentUrl}
            isSerialConnected={isSerialConnected}
            setIsSerialConnected={setIsSerialConnected}
            isAgentConnected={isAgentConnected}
            setIsAgentConnected={setIsAgentConnected}
          />
        </Suspense>
      )}

      {/* Industrial Label Designer Modal (TSPL / ZPL) */}
      {isLabelModalOpen && (
        <Suspense fallback={null}>
          <LabelDesignerModalLazy.Component
            isOpen={isLabelModalOpen}
            onClose={() => setIsLabelModalOpen(false)}
            product={labelProduct}
            targetBin={labelTargetBin}
            localAgentUrl={localAgentUrl}
          />
        </Suspense>
      )}

      {/* Electronic Invoice (GUI) & Receipt Print Modal */}
      {isInvoiceModalOpen && (
        <Suspense fallback={null}>
          <InvoicePrintModalLazy.Component
            isOpen={isInvoiceModalOpen}
            onClose={() => setIsInvoiceModalOpen(false)}
            sale={invoiceSale}
            localAgentUrl={localAgentUrl}
          />
        </Suspense>
      )}

      {/* Comprehensive System User Manual Modal */}
      {isUserManualOpen && (
        <Suspense fallback={null}>
          <UserManualModalLazy.Component
            isOpen={isUserManualOpen}
            onClose={() => setIsUserManualOpen(false)}
            initialSection={manualInitialSection}
          />
        </Suspense>
      )}

      {/* Global Prominent Bluetooth Disconnect & Re-Pair Alert Modal */}
      <BluetoothDisconnectModal
        onNavigateToManualBarcodes={() => {
          setIsHardwareDrawerOpen(false);
          setManualInitialSection('hardware');
          setIsUserManualOpen(true);
        }}
        onReconnected={() => {}}
      />

      {/* Mobile & Tablet Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        currentUser={currentUser}
      />

    </div>
    </ErrorBoundary>
  );
}
