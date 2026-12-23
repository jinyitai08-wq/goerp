import {
  InventoryTransaction,
  PurchaseOrder,
  ScratchProduct,
  ScratchSale,
  Store,
  StoreTransfer,
  UserAccount
} from '../types';

export type AppDataModule =
  | 'sessionUser'
  | 'stores'
  | 'products'
  | 'sales'
  | 'purchaseOrders'
  | 'transfers'
  | 'inventoryTransactions'
  | 'userAccounts';

export const CRITICAL_POS_MODULES: readonly AppDataModule[] = [
  'sessionUser',
  'stores',
  'products',
  'sales'
];

export const SECONDARY_BACKOFFICE_MODULES: readonly AppDataModule[] = [
  'purchaseOrders',
  'transfers',
  'inventoryTransactions',
  'userAccounts'
];

export const ALL_APP_DATA_MODULES: readonly AppDataModule[] = [
  ...CRITICAL_POS_MODULES,
  ...SECONDARY_BACKOFFICE_MODULES
];

export const MODULE_DISPLAY_LABELS: Record<AppDataModule, string> = {
  sessionUser: '權限與登入工作階段',
  stores: '門市基本設定',
  products: '商品與可用庫存',
  sales: '當班銷售單據',
  purchaseOrders: '採購進貨單',
  transfers: '跨店調撥單',
  inventoryTransactions: '庫存異動明細',
  userAccounts: '人員帳號設定'
};

export interface AppModulePayloads {
  sessionUser?: UserAccount | null;
  stores?: Store[];
  products?: ScratchProduct[];
  sales?: ScratchSale[];
  purchaseOrders?: PurchaseOrder[];
  transfers?: StoreTransfer[];
  inventoryTransactions?: InventoryTransaction[];
  userAccounts?: UserAccount[];
}

export type AppModuleLoaders = {
  [K in AppDataModule]: () => Promise<NonNullable<AppModulePayloads[K]> | (K extends 'sessionUser' ? null : never)>;
};

export interface CoalescedLoadRequest {
  sessionKey: string;
  storeKey: string;
  dataVersion?: number | string;
  modules?: readonly AppDataModule[];
  loaders: AppModuleLoaders;
  onCommitStage?: (partial: AppModulePayloads, stage: 'critical_pos' | 'secondary_backoffice') => void;
}

export interface CoalescedLoadOutcome {
  coalesced: boolean;
  abortedAsStale: boolean;
  epoch: number;
  loadedModules: AppDataModule[];
  missingModules: AppDataModule[];
  moduleErrors: Partial<Record<AppDataModule, string>>;
  permissionsAvailable: boolean;
  inventoryAvailable: boolean;
  writeBlockedReason: string | null;
  data: AppModulePayloads;
}

export interface SessionLoadCoordinator {
  getCurrentEpoch: () => number;
  getActiveContext: () => { sessionKey: string; storeKey: string; epoch: number };
  advanceContext: (sessionKey: string, storeKey: string) => number;
  invalidateAll: () => number;
  getMissingModules: () => AppDataModule[];
  getModuleErrors: () => Partial<Record<AppDataModule, string>>;
  loadModules: (req: CoalescedLoadRequest) => Promise<CoalescedLoadOutcome>;
}

export function createSessionLoadCoordinator(): SessionLoadCoordinator {
  let currentEpoch = 1;
  let activeSessionKey = 'anonymous';
  let activeStoreKey = 'ALL';
  const inFlightMap = new Map<string, Promise<Omit<CoalescedLoadOutcome, 'coalesced'>>>();
  const succeededAtLeastOnce = new Set<AppDataModule>();
  const currentMissing = new Map<AppDataModule, string>();

  const computeAvailability = () => {
    const permissionsAvailable = !currentMissing.has('sessionUser');
    const inventoryAvailable = !currentMissing.has('products');
    const missingList = Array.from(currentMissing.keys());
    let writeBlockedReason: string | null = null;
    if (!permissionsAvailable && !inventoryAvailable) {
      writeBlockedReason = '權限與商品庫存模組載入失敗，已停用結帳與庫存寫入，請點擊重試。';
    } else if (!permissionsAvailable) {
      writeBlockedReason = '權限模組載入失敗，已停用結帳與變更寫入，請點擊重試。';
    } else if (!inventoryAvailable) {
      writeBlockedReason = '商品與可用庫存模組載入失敗，已停用結帳與庫存寫入，請點擊重試。';
    }
    return {
      missingModules: missingList,
      moduleErrors: Object.fromEntries(currentMissing.entries()) as Partial<Record<AppDataModule, string>>,
      permissionsAvailable,
      inventoryAvailable,
      writeBlockedReason
    };
  };

  const advanceContext = (sessionKey: string, storeKey: string): number => {
    const nextSession = sessionKey || 'anonymous';
    const nextStore = storeKey || 'ALL';
    if (nextSession !== activeSessionKey || nextStore !== activeStoreKey) {
      currentEpoch += 1;
      activeSessionKey = nextSession;
      activeStoreKey = nextStore;
      inFlightMap.clear();
      if (nextSession === 'anonymous') {
        succeededAtLeastOnce.clear();
        currentMissing.clear();
      }
    }
    return currentEpoch;
  };

  const invalidateAll = (): number => {
    currentEpoch += 1;
    activeSessionKey = 'anonymous';
    activeStoreKey = 'ALL';
    inFlightMap.clear();
    succeededAtLeastOnce.clear();
    currentMissing.clear();
    return currentEpoch;
  };

  const runStage = async (
    stageModules: AppDataModule[],
    loaders: AppModuleLoaders,
    capturedEpoch: number,
    stageLabel: 'critical_pos' | 'secondary_backoffice',
    accumulatedData: AppModulePayloads,
    loadedModules: AppDataModule[],
    onCommitStage?: (partial: AppModulePayloads, stage: 'critical_pos' | 'secondary_backoffice') => void
  ): Promise<boolean> => {
    if (stageModules.length === 0) return true;
    if (capturedEpoch !== currentEpoch) return false;

    const settled = await Promise.allSettled(
      stageModules.map(async mod => {
        const value = await loaders[mod]();
        return { mod, value };
      })
    );

    // 提交狀態前重新比對工作階段 epoch，避免切店或登出後的舊請求覆蓋新畫面
    if (capturedEpoch !== currentEpoch) {
      return false;
    }

    const stagePayload: AppModulePayloads = {};
    let hasStageValue = false;

    for (let i = 0; i < settled.length; i++) {
      const mod = stageModules[i];
      const entry = settled[i];
      if (entry.status === 'fulfilled') {
        (stagePayload as any)[mod] = entry.value.value;
        (accumulatedData as any)[mod] = entry.value.value;
        loadedModules.push(mod);
        succeededAtLeastOnce.add(mod);
        currentMissing.delete(mod);
        hasStageValue = true;
      } else {
        const errMsg =
          entry.reason instanceof Error ? entry.reason.message : String(entry.reason || 'MODULE_LOAD_FAILED');
        currentMissing.set(mod, errMsg);
      }
    }

    if (hasStageValue && onCommitStage && capturedEpoch === currentEpoch) {
      onCommitStage(stagePayload, stageLabel);
    }

    return capturedEpoch === currentEpoch;
  };

  const loadModules = async (req: CoalescedLoadRequest): Promise<CoalescedLoadOutcome> => {
    const normalizedSession = req.sessionKey || activeSessionKey || 'anonymous';
    const normalizedStore = req.storeKey || activeStoreKey || 'ALL';
    if (normalizedSession !== activeSessionKey || normalizedStore !== activeStoreKey) {
      advanceContext(normalizedSession, normalizedStore);
    }

    const capturedEpoch = currentEpoch;
    const requested = req.modules && req.modules.length > 0 ? Array.from(new Set(req.modules)) : [...ALL_APP_DATA_MODULES];
    const sortedKeyModules = [...requested].sort().join(',');
    const versionKey = String(req.dataVersion ?? 'v0');
    const coalesceKey = `${capturedEpoch}::${normalizedSession}::${normalizedStore}::${versionKey}::${sortedKeyModules}`;

    const existingPromise = inFlightMap.get(coalesceKey);
    if (existingPromise) {
      const shared = await existingPromise;
      return {
        ...shared,
        coalesced: true
      };
    }

    const criticalStage = CRITICAL_POS_MODULES.filter(m => requested.includes(m));
    const secondaryStage = SECONDARY_BACKOFFICE_MODULES.filter(m => requested.includes(m));

    const taskPromise = (async (): Promise<Omit<CoalescedLoadOutcome, 'coalesced'>> => {
      const accumulatedData: AppModulePayloads = {};
      const loadedModules: AppDataModule[] = [];
      try {
        const okStage1 = await runStage(
          criticalStage,
          req.loaders,
          capturedEpoch,
          'critical_pos',
          accumulatedData,
          loadedModules,
          req.onCommitStage
        );
        if (!okStage1) {
          const avail = computeAvailability();
          return {
            abortedAsStale: true,
            epoch: capturedEpoch,
            loadedModules,
            ...avail,
            data: accumulatedData
          };
        }

        const okStage2 = await runStage(
          secondaryStage,
          req.loaders,
          capturedEpoch,
          'secondary_backoffice',
          accumulatedData,
          loadedModules,
          req.onCommitStage
        );
        const avail = computeAvailability();
        return {
          abortedAsStale: !okStage2,
          epoch: capturedEpoch,
          loadedModules,
          ...avail,
          data: accumulatedData
        };
      } finally {
        inFlightMap.delete(coalesceKey);
      }
    })();

    inFlightMap.set(coalesceKey, taskPromise);
    const result = await taskPromise;
    return {
      ...result,
      coalesced: false
    };
  };

  return {
    getCurrentEpoch: () => currentEpoch,
    getActiveContext: () => ({
      sessionKey: activeSessionKey,
      storeKey: activeStoreKey,
      epoch: currentEpoch
    }),
    advanceContext,
    invalidateAll,
    getMissingModules: () => Array.from(currentMissing.keys()),
    getModuleErrors: () => Object.fromEntries(currentMissing.entries()) as Partial<Record<AppDataModule, string>>,
    loadModules
  };
}
