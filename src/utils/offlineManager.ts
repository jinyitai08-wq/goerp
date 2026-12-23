// Offline Detection, Local Validation Cache & Background Synchronization Manager
import { OfflineScanRecord, ScratchProduct, StoreId } from '../types';
import { soundManager } from './audio';

const STORAGE_KEY_QUEUE = 'scratch_wms_offline_queue';
const STORAGE_KEY_SIMULATED_OFFLINE = 'scratch_wms_simulated_offline';

export type OfflineChangeListener = (
  isOnline: boolean,
  pendingCount: number,
  queue: OfflineScanRecord[]
) => void;

export interface OfflineVerificationResult {
  matched: boolean;
  product?: ScratchProduct;
  parsed: {
    format: '1D_EAN13' | 'LOTTERY_SERIAL' | '2D_QR' | 'GENERIC_BARCODE';
    gameNo?: string;
    bookNo?: string;
    ticketNo?: string;
    denomination?: number;
    productName?: string;
  };
  recommendation: string;
}

class OfflineManagerService {
  private isSimulatedOffline: boolean = false;
  private listeners: Set<OfflineChangeListener> = new Set();
  private isSyncing: boolean = false;
  private autoSyncTimer: any = null;
  private defaultSyncHandler?: (record: OfflineScanRecord) => Promise<boolean>;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        const storedSim = localStorage.getItem(STORAGE_KEY_SIMULATED_OFFLINE);
        this.isSimulatedOffline = storedSim === 'true';
      } catch (e) {}

      window.addEventListener('online', () => {
        this.notifyStateChanged();
        this.triggerAutoSyncIfOnline();
      });

      window.addEventListener('offline', () => {
        this.notifyStateChanged();
      });

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && this.isOnline()) {
            const pending = this.getPendingCount();
            if (pending > 0 && !this.isSyncing) {
              this.triggerAutoSyncIfOnline();
            }
          }
        });
      }
    }
  }

  // 1. Connection Status
  public isOnline(): boolean {
    if (typeof window === 'undefined') return true;
    if (this.isSimulatedOffline) return false;
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  }

  public getIsSimulatedOffline(): boolean {
    return this.isSimulatedOffline;
  }

  public setSimulatedOffline(simulated: boolean) {
    this.isSimulatedOffline = simulated;
    try {
      localStorage.setItem(STORAGE_KEY_SIMULATED_OFFLINE, simulated ? 'true' : 'false');
    } catch (e) {}
    this.notifyStateChanged();
    if (!simulated && this.isOnline()) {
      this.triggerAutoSyncIfOnline();
    }
  }

  // 2. Queue Operations
  public getQueue(): OfflineScanRecord[] {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return [];
    try {
      const raw = globalThis.localStorage.getItem(STORAGE_KEY_QUEUE);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      console.warn('Failed to parse offline queue:', e);
      return [];
    }
  }

  public getPendingCount(): number {
    const queue = this.getQueue();
    return queue.filter(r => !r.synced && r.status !== 'synced').length;
  }

  public saveQueue(queue: OfflineScanRecord[]) {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
    try {
      globalThis.localStorage.setItem(STORAGE_KEY_QUEUE, JSON.stringify(queue));
    } catch (e) {
      console.error('Failed to save offline queue to localStorage', e);
    }
    this.notifyStateChanged();
  }

  public registerDefaultSyncHandler(handler: (record: OfflineScanRecord) => Promise<boolean>) {
    this.defaultSyncHandler = handler;
  }

  // 3. Enqueue Scan Record (支援 POS 斷網離線銷售完整交易酬載與 clientTxId 防重複扣庫冪等鍵)
  public enqueueScan(record: {
    rawBarcode?: string;
    barcode?: string;
    actionType: OfflineScanRecord['actionType'];
    targetDocId?: string;
    storeId?: StoreId;
    storeName?: string;
    qty?: number;
    operatorName?: string;
    operator?: string;
    operatorId?: string;
    clientTxId?: string;
    salePayload?: OfflineScanRecord['salePayload'];
    parsedInfo?: OfflineScanRecord['parsedInfo'];
  }): { record: OfflineScanRecord; queueCount: number } {
    const queue = this.getQueue();
    const id = record.clientTxId || `OFFLINE-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const rawCode = (record.rawBarcode || record.barcode || '').trim();

    const newRecord: OfflineScanRecord = {
      id,
      timestamp: Date.now(),
      rawBarcode: rawCode,
      barcode: rawCode,
      actionType: record.actionType,
      targetDocId: record.targetDocId || '',
      storeId: record.storeId || 'BRANCH_A',
      storeName: record.storeName || '門市',
      qty: record.qty || 1,
      synced: false,
      status: 'pending',
      retryCount: 0,
      operatorName: record.operatorName || record.operator || '門市店員',
      operatorId: record.operatorId || 'staff',
      clientTxId: id,
      salePayload: record.salePayload
        ? { ...record.salePayload, clientTxId: record.salePayload.clientTxId || id }
        : undefined,
      parsedInfo: record.parsedInfo
    };

    queue.unshift(newRecord);
    this.saveQueue(queue);

    // Audio & Vibration Alert
    soundManager.playOfflineWarning();
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate([100, 50, 100]);
      } catch (e) {}
    }

    const pendingCount = this.getPendingCount();
    return { record: newRecord, queueCount: pendingCount };
  }

  public removeRecord(id: string) {
    const queue = this.getQueue().filter(r => r.id !== id);
    this.saveQueue(queue);
  }

  public clearQueue() {
    this.saveQueue([]);
  }

  // 自動檢查並清理已同步完成、逾時過期（預設 24 小時）或重試超限之離線快取紀錄
  public cleanupExpiredRecords(maxAgeMs: number = 24 * 60 * 60 * 1000): {
    purgedCount: number;
    remainingPendingCount: number;
  } {
    const queue = this.getQueue();
    if (queue.length === 0) {
      return { purgedCount: 0, remainingPendingCount: 0 };
    }

    const now = Date.now();
    const validQueue = queue.filter(record => {
      const isAlreadySynced = Boolean(record.synced || record.status === 'synced');
      const recordTime = typeof record.timestamp === 'number' ? record.timestamp : new Date(record.timestamp || 0).getTime();
      const isExpired = recordTime > 0 && (now - recordTime > maxAgeMs);
      const isDeadRetry = record.status === 'failed' && (record.retryCount || 0) >= 5;
      return !isAlreadySynced && !isExpired && !isDeadRetry;
    });

    const purgedCount = queue.length - validQueue.length;
    if (purgedCount > 0) {
      this.saveQueue(validQueue);
    }

    return {
      purgedCount,
      remainingPendingCount: validQueue.filter(r => !r.synced && r.status !== 'synced').length
    };
  }

  // 4. Local Barcode Verification against Cached Products & Rules
  public verifyBarcode(barcode: string, cachedProducts: ScratchProduct[] = []): OfflineVerificationResult {
    const clean = barcode.trim();
    let format: OfflineVerificationResult['parsed']['format'] = 'GENERIC_BARCODE';
    let gameNo: string | undefined;
    let bookNo: string | undefined;
    let ticketNo: string | undefined;
    let denomination: number | undefined;

    // A. 2D QR Code or delimited string
    if (clean.includes(';') || clean.includes('&') || clean.includes('GAME=') || clean.startsWith('{')) {
      format = '2D_QR';
      try {
        if (clean.startsWith('{')) {
          const obj = JSON.parse(clean);
          gameNo = obj.game || obj.gameNo;
          bookNo = obj.book || obj.bookNo;
          denomination = Number(obj.denom || obj.denomination);
          ticketNo = obj.ticket || obj.ticketNo;
        } else {
          const pairs = clean.split(/[;&]/);
          for (const pair of pairs) {
            const [k, v] = pair.split('=');
            if (!k || !v) continue;
            const key = k.trim().toUpperCase();
            const val = v.trim();
            if (key === 'GAME' || key === 'GAMENO') gameNo = val;
            else if (key === 'BOOK' || key === 'BOOKNO') bookNo = val;
            else if (key === 'DENOM' || key === 'PRICE') denomination = Number(val);
            else if (key === 'TICKET') ticketNo = val;
          }
        }
      } catch (e) {}
    }
    // B. Taiwan Lottery Book Serial (e.g. 0824-001234 or 0824-001234-05)
    else if (/^\d{4}-\d{4,8}(-\d{1,3})?$/.test(clean)) {
      format = 'LOTTERY_SERIAL';
      const parts = clean.split('-');
      gameNo = parts[0];
      bookNo = parts[1];
      if (parts[2]) ticketNo = parts[2];
    }
    // C. 1D EAN-13 barcode
    else if (/^\d{13}$/.test(clean)) {
      format = '1D_EAN13';
      if (clean.startsWith('471')) {
        gameNo = clean.substring(3, 7);
      }
    }

    // Match with cached scratch products
    const matched = cachedProducts.find(p => 
      p.barcode === clean || 
      (gameNo && p.gameNo === gameNo) ||
      p.gameNo === clean ||
      clean.startsWith(p.gameNo) ||
      clean.includes(p.gameNo)
    );

    return {
      matched: !!matched,
      product: matched,
      parsed: {
        format,
        gameNo: matched?.gameNo || gameNo,
        bookNo,
        ticketNo,
        denomination: matched?.denomination || denomination,
        productName: matched?.name
      },
      recommendation: matched 
        ? `比對本機主檔成功: ${matched.name} (面額 $${matched.denomination})` 
        : `未比對到既有品項主檔，將保留原始碼 ${clean} 於離線佇列待連線解析`
    };
  }

  // 5. Subscription
  public subscribe(listener: OfflineChangeListener): () => void {
    this.listeners.add(listener);
    // Initial call
    listener(this.isOnline(), this.getPendingCount(), this.getQueue());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyStateChanged() {
    const isOnline = this.isOnline();
    const queue = this.getQueue();
    const count = this.getPendingCount();
    this.listeners.forEach(cb => {
      try {
        cb(isOnline, count, queue);
      } catch (e) {
        console.error('Offline listener error:', e);
      }
    });
  }

  // 6. Automatic Background Sync Engine
  public async syncQueueNow(syncHandler?: (record: OfflineScanRecord) => Promise<boolean>): Promise<{
    total: number;
    synced: number;
    syncedCount: number;
    failed: number;
  }> {
    if (this.isSyncing) {
      return { total: 0, synced: 0, syncedCount: 0, failed: 0 };
    }

    if (!this.isOnline()) {
      return { total: this.getPendingCount(), synced: 0, syncedCount: 0, failed: 0 };
    }

    this.isSyncing = true;
    const queue = this.getQueue();
    let syncedCount = 0;
    let failedCount = 0;

    try {
      const updatedQueue = [...queue];

      for (let i = 0; i < updatedQueue.length; i++) {
        const item = updatedQueue[i];
        if (item.synced || item.status === 'synced') continue;

        item.status = 'syncing';
        this.saveQueue(updatedQueue);

        try {
          const effectiveHandler = syncHandler || this.defaultSyncHandler;
          let success = true;
          if (effectiveHandler) {
            success = await effectiveHandler(item);
          } else {
            await new Promise(res => setTimeout(res, 50));
            success = true;
          }

          if (success) {
            item.synced = true;
            item.status = 'synced';
            syncedCount++;
          } else {
            item.status = 'failed';
            item.retryCount = (item.retryCount || 0) + 1;
            item.errorMessage = '伺服器端核對未通過';
            failedCount++;
          }
        } catch (err: any) {
          item.status = 'failed';
          item.retryCount = (item.retryCount || 0) + 1;
          item.errorMessage = err?.message || '同步網路傳輸失敗';
          failedCount++;
        }

        this.saveQueue(updatedQueue);
      }

      if (syncedCount > 0) {
        soundManager.playComplete();
      }

      return {
        total: syncedCount + failedCount,
        synced: syncedCount,
        syncedCount,
        failed: failedCount
      };
    } finally {
      this.isSyncing = false;
      this.notifyStateChanged();
    }
  }

  private triggerAutoSyncIfOnline() {
    if (this.autoSyncTimer) clearTimeout(this.autoSyncTimer);
    this.autoSyncTimer = setTimeout(() => {
      if (this.isOnline() && this.getPendingCount() > 0 && !this.isSyncing) {
        this.syncQueueNow();
      }
    }, 1200);
  }
}

export const offlineManager = new OfflineManagerService();
