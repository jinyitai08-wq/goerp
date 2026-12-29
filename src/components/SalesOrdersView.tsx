import { taipeiIso, toTaipeiDate, formatTaipeiDateTime } from '../utils/taipeiTime';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  ShoppingCart, 
  Barcode, 
  CreditCard, 
  DollarSign, 
  Trash2, 
  Plus, 
  CheckCircle, 
  Printer, 
  Store as StoreIcon, 
  Receipt, 
  Ticket, 
  UserCheck,
  Camera,
  RotateCcw,
  Sparkles,
  Calculator,
  Coins,
  Lock,
  Tv,
  ExternalLink,
  Monitor,
  Keyboard,
  Zap,
  ListFilter,
  FileText,
  History,
  ArrowRight,
  Check,
  Search,
  PackageOpen,
  AlertTriangle,
  Ban,
  ClipboardCheck,
  ChevronDown,
  Pencil,
  X
} from 'lucide-react';
import { ScratchSale, ScratchSaleItem, ScratchProduct, StoreId, UserAccount, ShiftHandoverReport, BookBoundaryStocktakeInput, ShiftTicketStocktakeAuditSummary, RealtimeBarcodeSoldCheckResult } from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { CameraScannerModal } from './CameraScannerModal';
import { customerDisplaySync, calculateCustomerCartStats, mergeConsecutiveSaleItem } from '../services/customerDisplaySync';
import { parseTaiwanLotteryBarcode, expandConsecutiveTicketRange, sortProductsPreferCanonical } from '../utils/scratchBarcodeRules';
import { PosNumericKeypad } from './PosNumericKeypad';
import {
  hardwareService,
  normalizeImeBarcodeInput,
  recordScanLatencyAfterPaint,
  getScanLatencySamples,
  resetScanLatency,
  subscribeScanLatency,
  summarizeScanLatency,
  SCAN_LATENCY_TARGET_MS,
  SLOW_SCANNER_CHAR_MS
} from '../utils/webSerial';
import { offlineManager } from '../utils/offlineManager';
import { canUserViewCostAndProfit, isClerkRoleAccount } from '../services/permissions';
import {
  buildProductBarcodeCache,
  lookupProductInBarcodeCache,
  applyOptimisticProductStockDelta,
  rollbackOptimisticProductStock,
  logBarcodeScanTiming,
  nowHighResMs
} from '../utils/barcodeIndex';
import { generateIdempotencyUuid } from '../utils/perfDiagnostics';

export interface ShiftPreviewRequestToken {
  seq: number;
  storeId: StoreId;
  shiftDate: string;
}

export function createShiftPreviewSequenceGuard() {
  let latestSeq = 0;
  let activeStoreId: StoreId | null = null;
  let activeShiftDate: string | null = null;
  return {
    issue(storeId: StoreId, shiftDate: string): ShiftPreviewRequestToken {
      latestSeq += 1;
      activeStoreId = storeId;
      activeShiftDate = shiftDate;
      return { seq: latestSeq, storeId, shiftDate };
    },
    isCurrent(token: ShiftPreviewRequestToken): boolean {
      return (
        token.seq === latestSeq &&
        token.storeId === activeStoreId &&
        token.shiftDate === activeShiftDate
      );
    }
  };
}

interface SalesOrdersViewProps {
  sales: ScratchSale[];
  products: ScratchProduct[];
  currentUser?: UserAccount;
  shiftHandoverSyncTick?: number;
  onRefresh: (modules?: Array<'products' | 'sales' | 'inventoryTransactions'>) => void;
  onOptimisticProductsUpdate?: React.Dispatch<React.SetStateAction<ScratchProduct[]>>;
  onOptimisticSalesUpdate?: React.Dispatch<React.SetStateAction<ScratchSale[]>>;
  onOpenInvoiceModal: (sale: ScratchSale) => void;
  onOpenScanner?: () => void;
}

export const SalesOrdersView: React.FC<SalesOrdersViewProps> = ({
  sales,
  products,
  currentUser,
  shiftHandoverSyncTick = 0,
  onRefresh,
  onOptimisticProductsUpdate,
  onOptimisticSalesUpdate,
  onOpenInvoiceModal,
  onOpenScanner
}) => {
  const barcodeCache = useMemo(() => buildProductBarcodeCache(products), [products]);
  const optimisticInFlightSerialsRef = useRef<Set<string>>(new Set());
  const optimisticInFlightCountRef = useRef<number>(0);
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const isClerk = isClerkRoleAccount(currentUser);
  const canManageStoreSales = Boolean(currentUser && !isClerk && currentUser.permissions?.canDeleteRecords !== false);
  const canSeeProfit = canUserViewCostAndProfit(currentUser);
  const [selectedStore, setSelectedStore] = useState<StoreId>(currentUser?.storeId || 'BRANCH_A');
  const [cartItems, setCartItems] = useState<ScratchSaleItem[]>([]);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'linepay' | 'taiwanpay' | 'credit_card'>('cash');
  const [cashierName, setCashierName] = useState(currentUser?.name || '門市收銀員');
  const [lastCompletedSale, setLastCompletedSale] = useState<ScratchSale | null>(null);
  // 即掃即銷模式下同一位顧客連刷累計明細與單號清單（確保連刷 2 張以上自動累加在小螢幕與外接客顯）
  const [instantSessionItems, setInstantSessionItems] = useState<ScratchSaleItem[]>([]);
  const [instantSessionSaleNos, setInstantSessionSaleNos] = useState<string[]>([]);
  
  // Quick Cash Received Calculator & Prize Redemption Exchange Offset (中獎兌獎換購折抵)
  const [cashReceived, setCashReceived] = useState<number | ''>('');
  const [prizeRedemptionAmount, setPrizeRedemptionAmount] = useState<number>(0);
  const [lastMatchedInboundLabel, setLastMatchedInboundLabel] = useState<string | null>(null);
  const [selectedDenomFilter, setSelectedDenomFilter] = useState<number | 'ALL'>('ALL');
  const [scanSaleTypeMode, setScanSaleTypeMode] = useState<'whole_book' | 'single_ticket'>('single_ticket');
  const lastKeypadTimeRef = useRef<number>(0);
  // 最近一次條碼掃描：1. 掃描槍尾端自動送出的 Enter 不可被當成「結帳」；2. 同一條碼被重複觸發時去重
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const SCAN_ENTER_GUARD_MS = 400;
  const isScannerEnter = (e: { defaultPrevented: boolean }) =>
    e.defaultPrevented || Date.now() - lastScanRef.current.at < SCAN_ENTER_GUARD_MS;

  const canQuickBindBook = canManageStoreSales;
  const [quickBindProductId, setQuickBindProductId] = useState<string>('');
  const [isQuickBindingBook, setIsQuickBindingBook] = useState<boolean>(false);
  const [isQuickStockingIn, setIsQuickStockingIn] = useState<boolean>(false);

  // Prominent Red Error Warning Banner State (異常條碼 / 重複銷售 / 已售出強制攔截 / 未綁定期別 / 未開本 / 下市退貨 / 庫存不足補登 紅字警告)
  const [posErrorAlert, setPosErrorAlert] = useState<{
    title: string;
    detail: string;
    code?: string;
    isSoldAlarm?: boolean;
    soldMeta?: { serial: string; saleNo?: string; storeName?: string; soldAt?: string };
    unboundBookMeta?: { rawBarcode: string; bookSerial: string; standardTicketCode?: string };
    insufficientStockMeta?: {
      productId: string;
      gameNo: string;
      productName: string;
      denomination: number;
      ticketsPerBook: number;
      rawBarcode?: string;
      bookSerial?: string;
      saleType: 'whole_book' | 'single_ticket';
      neededQty: number;
    };
  } | null>(null);

  // Consecutive Ticket Range Quick Scan State (連號區間快刷：起始張號 ~ 結束張號)
  const [rangeStartInput, setRangeStartInput] = useState<string>('');
  const [rangeEndInput, setRangeEndInput] = useState<string>('');
  const [isSellingRange, setIsSellingRange] = useState<boolean>(false);

  // POS Page Navigation: 開始銷售 POS vs 門市銷售單流水帳 vs 門市每日交班日結
  const [posViewMode, setPosViewMode] = useState<'pos_sell' | 'sales_history' | 'shift_handover'>('pos_sell');

  // Paginated Sales History State (防止歷史單據過多卡頓 + 搜尋防抖)
  const [historyLimit, setHistoryLimit] = useState<number>(50);
  const [historySearch, setHistorySearch] = useState<string>('');
  const [debouncedHistorySearch, setDebouncedHistorySearch] = useState<string>('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'ALL' | 'completed' | 'voided'>('ALL');
  const [historyDateFilter, setHistoryDateFilter] = useState<string>('');
  const isCheckingOutSyncRef = useRef<boolean>(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedHistorySearch(historySearch);
    }, 180);
    return () => clearTimeout(timer);
  }, [historySearch]);

  // Sale Void & Inventory Rollback Modal State (含店長卡 / 店長帳密雙重授權)
  const [voidTargetSale, setVoidTargetSale] = useState<ScratchSale | null>(null);
  const [voidReasonInput, setVoidReasonInput] = useState<string>('刷錯彩券條碼 / 顧客現場退換');
  const [voidManagerCardInput, setVoidManagerCardInput] = useState<string>('');
  const [voidManagerUserInput, setVoidManagerUserInput] = useState<string>('');
  const [voidManagerPassInput, setVoidManagerPassInput] = useState<string>('');
  const [voidErrorMsg, setVoidErrorMsg] = useState<string | null>(null);
  const [isVoidingSale, setIsVoidingSale] = useState<boolean>(false);
  const [isQuickVoidingAlertSale, setIsQuickVoidingAlertSale] = useState<boolean>(false);

  // Edit Sale Amount Modal State (修改單筆銷售金額)
  const [editAmountTargetSale, setEditAmountTargetSale] = useState<ScratchSale | null>(null);
  const [editAmountInput, setEditAmountInput] = useState<string>('');
  const [editCashReceivedInput, setEditCashReceivedInput] = useState<string>('');
  const [editAmountReasonInput, setEditAmountReasonInput] = useState<string>('現場帳務核對調整銷售金額');
  const [editAmountErrorMsg, setEditAmountErrorMsg] = useState<string | null>(null);
  const [isSavingSaleAmount, setIsSavingSaleAmount] = useState<boolean>(false);

  // Go-Live Store Sales Reset Modal State (測試清帳：歸零累計銷售金額與解除已售鎖定)
  const [isResetSalesModalOpen, setIsResetSalesModalOpen] = useState<boolean>(false);
  const [resetRestoreInventory, setResetRestoreInventory] = useState<boolean>(false);
  const [resetSalesReasonInput, setResetSalesReasonInput] = useState<string>('正式上線前清除測試銷售紀錄與歸零累計營收');
  const [resetSalesErrorMsg, setResetSalesErrorMsg] = useState<string | null>(null);
  const [isResettingStoreSales, setIsResettingStoreSales] = useState<boolean>(false);

  // Daily Shift Handover & Range/Boundary Ticket Stocktake State (區間張號自動檢查、首尾張號盤點與管理員簽核密碼)
  const [shiftDate, setShiftDate] = useState<string>(taipeiIso().slice(0, 10));
  const [openingCashInput, setOpeningCashInput] = useState<number>(0);
  const [additionalRedemptionPayoutInput, setAdditionalRedemptionPayoutInput] = useState<number>(0);
  const [actualCashInput, setActualCashInput] = useState<number | ''>(0);
  const actualCashManuallyEditedRef = useRef<boolean>(false);
  const shiftPreviewGuardRef = useRef(createShiftPreviewSequenceGuard());
  const selectedStoreRef = useRef<StoreId>(selectedStore);
  selectedStoreRef.current = selectedStore;
  const shiftDateRef = useRef<string>(shiftDate);
  shiftDateRef.current = shiftDate;
  const [shiftNotesInput, setShiftNotesInput] = useState<string>('');
  const [shiftPreview, setShiftPreview] = useState<any>(null);
  const [shiftHandoverList, setShiftHandoverList] = useState<ShiftHandoverReport[]>([]);
  const [isSubmittingShift, setIsSubmittingShift] = useState<boolean>(false);
  const [boundaryScanInput, setBoundaryScanInput] = useState<string>('');
  const [boundaryEndScanInput, setBoundaryEndScanInput] = useState<string>('');
  const [boundaryTypeInput, setBoundaryTypeInput] = useState<'RANGE' | 'FIRST_REMAINING' | 'LAST_REMAINING'>('RANGE');
  const [boundaryScans, setBoundaryScans] = useState<BookBoundaryStocktakeInput[]>([]);
  const [stocktakeAuditPreview, setStocktakeAuditPreview] = useState<ShiftTicketStocktakeAuditSummary | null>(null);
  const [shiftAdminPasswordInput, setShiftAdminPasswordInput] = useState<string>('');

  // Master POS Control: 預設採用「🛒 掃描累計結帳 (cart)」讓連刷多張彩券即時累加於小鍵盤與外接客顯，亦支援「⚡ 即掃即銷・連刷自動累計」
  const [isPosActive, setIsPosActive] = useState<boolean>(true);
  const [posSellMode, setPosSellMode] = useState<'instant_sell' | 'cart'>('cart');
  
  // Camera Modal & Input Focus & Shortcut Feedback
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [shortcutFeedback, setShortcutFeedback] = useState<string | null>(null);
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const lastRealtimeAlarmCodeRef = useRef<string>('');

  // FIFO Rapid Barcode Scan Queue Refs (支援 10 秒連續快刷 15+ 張不掉單、不阻塞)
  const scanQueueRef = useRef<Array<{ code: string; receivedAtMs: number }>>([]);
  const isProcessingQueueRef = useRef<boolean>(false);
  const latestBarcodeScanRef = useRef<(code: string, scanReceivedAtMs?: number) => Promise<void>>(async () => {});
  const latestBoundaryScanRef = useRef<(code: string) => Promise<void>>(async () => {});
  const posViewModeRef = useRef(posViewMode);
  posViewModeRef.current = posViewMode;

  const triggerPosErrorAlert = useCallback((
    title: string,
    detail: string,
    code?: string,
    isDuplicate: boolean = false,
    isSoldAlarm: boolean = false,
    soldMeta?: { serial: string; saleNo?: string; storeName?: string; soldAt?: string },
    unboundBookMeta?: { rawBarcode: string; bookSerial: string; standardTicketCode?: string },
    insufficientStockMeta?: {
      productId: string;
      gameNo: string;
      productName: string;
      denomination: number;
      ticketsPerBook: number;
      rawBarcode?: string;
      bookSerial?: string;
      saleType: 'whole_book' | 'single_ticket';
      neededQty: number;
    }
  ) => {
    if (isSoldAlarm) {
      soundManager.playSoldTicketAlarm();
    } else if (isDuplicate) {
      soundManager.playDuplicateWarning();
    } else {
      soundManager.playError();
    }
    setLastMatchedInboundLabel(null);
    if (unboundBookMeta) {
      // 不預選期別：預選清單第一項或上次選項，容易讓收銀員直接按確認而把整本綁到錯誤期別
      setQuickBindProductId('');
    }
    setPosErrorAlert({ title, detail, code, isSoldAlarm, soldMeta, unboundBookMeta, insufficientStockMeta });
    setShortcutFeedback(`🚨 【${title}】${detail}`);
    setTimeout(() => setShortcutFeedback(null), 5000);
  }, []);

  const handleQuickBindAndOpenBook = async () => {
    const meta = posErrorAlert?.unboundBookMeta;
    if (!meta || !quickBindProductId) return;
    const targetProd = products.find(p => p.id === quickBindProductId);
    if (!targetProd) return;

    setIsQuickBindingBook(true);
    try {
      const res = await api.inboundProductBookDirectly({
        barcodeOrTicket: meta.rawBarcode,
        productId: targetProd.id,
        storeId: selectedStore,
        operatorName: cashierName,
        strictGameMatch: true,
        openImmediately: true
      });
      if (!res.ok) {
        triggerPosErrorAlert('綁定期別入庫阻擋', res.message, res.errorCode || 'QUICK_BIND_FAILED');
        return;
      }
      onRefresh(['products', 'inventoryTransactions']);
      setPosErrorAlert(null);
      soundManager.playComplete();
      setShortcutFeedback(
        `✅ 已將本號 [${meta.bookSerial}] 綁定至 [期別 ${targetProd.gameNo} · ${targetProd.name}] 並完成拆本開賣！正在重新刷入條碼...`
      );
      setTimeout(() => {
        latestBarcodeScanRef.current(meta.rawBarcode);
      }, 120);
    } catch (err: any) {
      triggerPosErrorAlert('綁定期別入庫異常', err?.message || '未知錯誤', 'QUICK_BIND_ERROR');
    } finally {
      setIsQuickBindingBook(false);
    }
  };

  const handleQuickRestockFromPosAlert = async (mode: 'whole_book_sealed' | 'book_open' | 'loose_tickets') => {
    const meta = posErrorAlert?.insufficientStockMeta;
    if (!meta) return;
    const targetProd = products.find(p => p.id === meta.productId) || products.find(p => p.gameNo === meta.gameNo);
    const fallbackCode =
      meta.rawBarcode ||
      (meta.bookSerial ? `${meta.bookSerial}-001` : targetProd?.barcode || `${meta.gameNo}01-001`);

    setIsQuickStockingIn(true);
    try {
      if (mode === 'loose_tickets') {
        const qtyToStock = Math.max(1, meta.neededQty || 1);
        const res = await api.inboundLooseTickets({
          tickets: [
            {
              ticketBarcode: fallbackCode,
              productId: meta.productId,
              qty: qtyToStock
            }
          ],
          storeId: selectedStore,
          operatorName: cashierName
        });
        if (!res.ok) {
          triggerPosErrorAlert('散張補登入庫阻擋', res.message, 'QUICK_LOOSE_INBOUND_FAILED');
          return;
        }
        onRefresh(['products', 'inventoryTransactions']);
        setPosErrorAlert(null);
        soundManager.playComplete();
        setShortcutFeedback(
          `✅ 已補登 [${meta.productName}] 散張 +${qtyToStock} 張入庫至本店！${cartItems.length > 0 ? '請直接按 Enter 完成結帳。' : '可立即刷碼銷售。'}`
        );
        setTimeout(() => setShortcutFeedback(null), 4000);
      } else {
        const res = await api.inboundProductBookDirectly({
          barcodeOrTicket: fallbackCode,
          productId: meta.productId,
          storeId: selectedStore,
          operatorName: cashierName,
          openImmediately: mode === 'book_open'
        });
        if (!res.ok) {
          triggerPosErrorAlert('整本補登入庫阻擋', res.message, res.errorCode || 'QUICK_BOOK_INBOUND_FAILED');
          return;
        }
        onRefresh(['products', 'inventoryTransactions']);
        setPosErrorAlert(null);
        soundManager.playComplete();
        setShortcutFeedback(
          mode === 'book_open'
            ? `✅ 已補登 [${meta.productName}] 1 本入庫並拆封為散張 (+${meta.ticketsPerBook} 張)！${cartItems.length > 0 ? '請直接按 Enter 完成結帳。' : '可立即刷碼銷售。'}`
            : `✅ 已補登 [${meta.productName}] 未拆封整本 +1 本入庫至本店！${cartItems.length > 0 ? '請直接按 Enter 完成結帳。' : '可立即刷碼銷售。'}`
        );
        setTimeout(() => setShortcutFeedback(null), 4000);
      }
    } catch (err: any) {
      triggerPosErrorAlert('快速補登入庫異常', err?.message || '未知錯誤', 'QUICK_INBOUND_ERROR');
    } finally {
      setIsQuickStockingIn(false);
    }
  };

  // 新增交易「即時重複條碼與已售出狀態檢查」：輸入框達 6 碼以上即時預檢並發出紅字告警音
  const realtimeBarcodeCheck: RealtimeBarcodeSoldCheckResult | null = useMemo(() => {
    const clean = normalizeImeBarcodeInput(barcodeInput).trim();
    if (clean.length < 6) return null;
    return api.checkBarcodeSoldStatusRealtime(clean, {
      storeId: selectedStore,
      currentCartItems: cartItems,
      saleType: scanSaleTypeMode
    });
  }, [barcodeInput, selectedStore, cartItems, scanSaleTypeMode, sales, products]);

  useEffect(() => {
    if (realtimeBarcodeCheck?.isBlocked && realtimeBarcodeCheck.canonicalSerial) {
      if (lastRealtimeAlarmCodeRef.current !== realtimeBarcodeCheck.canonicalSerial) {
        lastRealtimeAlarmCodeRef.current = realtimeBarcodeCheck.canonicalSerial;
        soundManager.playSoldTicketAlarm();
      }
    } else if (!barcodeInput.trim()) {
      lastRealtimeAlarmCodeRef.current = '';
    }
  }, [realtimeBarcodeCheck, barcodeInput]);

  useEffect(() => {
    if (currentUser) {
      setSelectedStore(currentUser.storeId);
      setCashierName(currentUser.name);
    }
  }, [currentUser]);

  // Sync POS Cart & Instant-Sell Consecutive Session State to External Customer Display Screen in real-time
  const effectiveDisplayCompletedSale = useMemo<ScratchSale | null>(() => {
    if (cartItems.length === 0 && instantSessionItems.length > 0 && lastCompletedSale) {
      const sessionTotal = instantSessionItems.reduce((sum, it) => sum + it.totalAmount, 0);
      return {
        ...lastCompletedSale,
        saleNo:
          instantSessionSaleNos.length > 1
            ? `${instantSessionSaleNos[0]} ~ ${instantSessionSaleNos[instantSessionSaleNos.length - 1]} (連刷 ${instantSessionSaleNos.length} 筆)`
            : lastCompletedSale.saleNo,
        items: instantSessionItems,
        subtotalAmount: sessionTotal,
        totalAmount: sessionTotal,
        cashReceived: typeof cashReceived === 'number' ? cashReceived : sessionTotal
      };
    }
    return lastCompletedSale;
  }, [cartItems.length, instantSessionItems, instantSessionSaleNos, lastCompletedSale, cashReceived]);

  useEffect(() => {
    const storeDisplayName = selectedStore === 'HQ' ? '總店' : selectedStore === 'BRANCH_C' ? '彰化店' : selectedStore === 'BRANCH_A' ? '朝富店' : '溪南店';
    const state = calculateCustomerCartStats(
      cartItems,
      paymentMethod,
      cashReceived,
      storeDisplayName,
      cashierName,
      effectiveDisplayCompletedSale
    );
    customerDisplaySync.publishState(state);
  }, [cartItems, paymentMethod, cashReceived, effectiveDisplayCompletedSale, selectedStore, cashierName]);

  const enqueueBarcodeScan = useCallback((code: string, receivedAtMs?: number) => {
    const tReceived = receivedAtMs ?? nowHighResMs();
    const normalized = normalizeImeBarcodeInput(code).trim();
    if (!normalized) return;
    // 同一條碼在 600ms 內被觸發兩次（全域掃描監聽 + 輸入框 Enter 同時收到）只處理一次
    const nowTs = Date.now();
    if (lastScanRef.current.code === normalized && nowTs - lastScanRef.current.at < 600) return;
    lastScanRef.current = { code: normalized, at: nowTs };
    scanQueueRef.current.push({ code: normalized, receivedAtMs: tReceived });
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;
    (async () => {
      try {
        while (scanQueueRef.current.length > 0) {
          const nextItem = scanQueueRef.current.shift();
          if (nextItem) {
            await latestBarcodeScanRef.current(nextItem.code, nextItem.receivedAtMs);
          }
        }
      } finally {
        isProcessingQueueRef.current = false;
      }
    })();
  }, []);

  // Subscribe ONCE to barcode scans from customer display & hardware scanner (FIFO Queue ensures 0 dropped scans in rapid bursts)
  useEffect(() => {
    const unsubscribeDisplay = customerDisplaySync.subscribeBarcodeScan((scannedCode) => {
      enqueueBarcodeScan(scannedCode);
    });
    const unsubscribeHardware = hardwareService.onScan((scanRes) => {
      if (scanRes.isDuplicate) return;
      if (scanRes.isComplete === false) {
        triggerPosErrorAlert(
          '破損或掉字條碼警告',
          `偵測到不完整或破損條碼 [${scanRes.raw}]，系統已攔截，請重新掃描彩券條碼！`,
          'INCOMPLETE_SCAN'
        );
        return;
      }
      if (!scanRes.cleanCode) return;
      if (posViewModeRef.current === 'pos_sell') {
        const scanStartPerfTs = scanRes.source === 'keyboard_wedge' ? hardwareService.lastKeyActivityPerfTs : 0;
        enqueueBarcodeScan(scanRes.cleanCode);
        recordScanLatencyAfterPaint(scanStartPerfTs, scanRes.terminatorDetected, hardwareService.lastBurstStats);
        // 無 Enter 結尾時輸入框仍留著這張券號，需清空以免與下一張相接
        if (scanRes.source === 'keyboard_wedge') setBarcodeInput('');
      } else if (posViewModeRef.current === 'shift_handover') {
        latestBoundaryScanRef.current(scanRes.cleanCode);
      }
    });
    return () => {
      unsubscribeDisplay();
      unsubscribeHardware();
    };
  }, [enqueueBarcodeScan, triggerPosErrorAlert]);

  const handleOpenCustomerDisplay = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('view', 'customer-display');
    const a = document.createElement('a');
    a.href = url.toString();
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  };

  // Add Item to POS Cart & Enforce Single-Ticket Anti-Duplicate Check
  const handleAddToCart = (
    product: ScratchProduct,
    saleType: 'whole_book' | 'single_ticket' = 'whole_book',
    qtyToAdd: number = 1,
    inboundDocNo?: string,
    bookSerialOverride?: string,
    ticketSerialOverride?: string,
    ticketSerialsOverride?: string[],
    rangeMeta?: { start: string; end: string }
  ): boolean => {
    const isBook = saleType === 'whole_book';
    const unitPrice = isBook ? product.bookPrice : product.denomination;
    const incomingSerials = ticketSerialsOverride && ticketSerialsOverride.length > 0
      ? ticketSerialsOverride
      : (ticketSerialOverride ? [ticketSerialOverride] : []);

    // 即時重複條碼與已售出狀態強制攔截 (Real-time Sold & Duplicate Barcode Interception)
    const codesToInspect = incomingSerials.length > 0
      ? incomingSerials
      : (isBook && bookSerialOverride ? [bookSerialOverride] : []);
    for (const checkSerial of codesToInspect) {
      const rtCheck = api.checkBarcodeSoldStatusRealtime(checkSerial, {
        storeId: selectedStore,
        currentCartItems: cartItems,
        saleType
      });
      if (rtCheck.isBlocked) {
        triggerPosErrorAlert(
          rtCheck.title || '已售出或重複條碼強制攔截',
          rtCheck.message,
          rtCheck.errorCode,
          true,
          true,
          {
            serial: rtCheck.canonicalSerial || checkSerial,
            saleNo: rtCheck.matchedSaleNo,
            storeName: rtCheck.soldStoreName,
            soldAt: rtCheck.soldAt
          }
        );
        return false;
      }
    }

    // 購物車層級防重複刷入檢查 (同一張號或同一整本本號不可重複入車)
    if (incomingSerials.length > 0) {
      for (const s of incomingSerials) {
        const dupInCart = cartItems.some(item =>
          item.ticketSerial === s || (Array.isArray(item.ticketSerials) && item.ticketSerials.includes(s))
        );
        if (dupInCart) {
          triggerPosErrorAlert(
            '重複刷入彩券阻擋',
            `單張彩券序號 [${s}] 已經在購物車清單中，嚴禁重複刷單！`,
            'CART_DUPLICATE_TICKET',
            true,
            true,
            { serial: s }
          );
          return false;
        }
      }
    } else if (isBook && bookSerialOverride) {
      const dupBookInCart = cartItems.some(item => item.saleType === 'whole_book' && item.bookSerial === bookSerialOverride);
      if (dupBookInCart) {
        triggerPosErrorAlert(
          '重複刷入整本阻擋',
          `整本本號 [${bookSerialOverride}] 已經在購物車清單中，嚴禁重複刷單！`,
          'CART_DUPLICATE_BOOK',
          true,
          true,
          { serial: bookSerialOverride }
        );
        return false;
      }
    }

    setPosErrorAlert(null);
    if (instantSessionItems.length > 0) {
      setInstantSessionItems([]);
      setInstantSessionSaleNos([]);
    }

    setCartItems(prev => {
      // Double-check inside functional updater for rapid FIFO bursts
      if (incomingSerials.length > 0) {
        const hasDup = incomingSerials.some(s =>
          prev.some(it => it.ticketSerial === s || (Array.isArray(it.ticketSerials) && it.ticketSerials.includes(s)))
        );
        if (hasDup) return prev;
      }

      // 若為連號區間快刷，獨立保留該筆區間明細以便收銀核對；若為同商品散張，合併並完整累積 ticketSerials[]
      const existingIdx = rangeMeta
        ? -1
        : prev.findIndex(item =>
            item.productId === product.id &&
            item.saleType === saleType &&
            !item.rangeStartTicket &&
            (!isBook || !bookSerialOverride || item.bookSerial === bookSerialOverride)
          );

      let nextCart: ScratchSaleItem[];
      if (existingIdx !== -1) {
        const copy = [...prev];
        const prevItem = copy[existingIdx];
        const mergedSerials = Array.from(new Set([
          ...(prevItem.ticketSerials || (prevItem.ticketSerial ? [prevItem.ticketSerial] : [])),
          ...incomingSerials
        ]));
        const newQty = prevItem.qty + qtyToAdd;
        copy[existingIdx] = {
          ...prevItem,
          qty: newQty,
          totalAmount: newQty * prevItem.unitPrice,
          bookSerial: bookSerialOverride || prevItem.bookSerial,
          ticketSerial: mergedSerials.length === 1 ? mergedSerials[0] : prevItem.ticketSerial,
          ticketSerials: mergedSerials.length > 0 ? mergedSerials : prevItem.ticketSerials
        };
        nextCart = copy;
      } else {
        nextCart = [
          ...prev,
          {
            productId: product.id,
            gameNo: product.gameNo,
            name: product.name,
            denomination: product.denomination,
            barcode: incomingSerials[0] || product.barcode,
            saleType,
            qty: qtyToAdd,
            unitPrice,
            totalAmount: unitPrice * qtyToAdd,
            bookSerial: bookSerialOverride || (isBook ? `${product.gameNo}-${Math.floor(1000 + Math.random() * 9000)}` : undefined),
            ticketSerial: incomingSerials.length === 1 ? incomingSerials[0] : undefined,
            ticketSerials: incomingSerials.length > 0 ? incomingSerials : undefined,
            rangeStartTicket: rangeMeta?.start,
            rangeEndTicket: rangeMeta?.end
          }
        ];
      }
      return nextCart;
    });
    // 實收欄重設為「自動 = 應收」：收銀員按小鍵盤時從第一個數字重新輸入，不會接在總額後面
    setCashReceived('');

    setLastMatchedInboundLabel(
      rangeMeta
        ? `[${product.gameNo}] ${product.name} (連號 ${rangeMeta.start} ~ ${rangeMeta.end} 共 ${qtyToAdd} 張 · $${(unitPrice * qtyToAdd).toLocaleString()})`
        : `[${product.gameNo}] ${product.name} (${isBook ? `整本 $${product.bookPrice.toLocaleString()}` : `單張 ${ticketSerialOverride || ''} $${product.denomination.toLocaleString()}`}${inboundDocNo ? ` · 來源:${inboundDocNo}` : ''})`
    );
    soundManager.playSuccess();
    return true;
  };

  // 核心功能：掃描彩券即視為銷售 (Instant Auto-Sell / Auto-Checkout) — O(1) Map 快取 + 0ms 樂觀更新 (Optimistic UI) + 失敗自動回滾
  const handleInstantSellBarcode = async (code: string, scanReceivedAtMs?: number) => {
    const tReceived = scanReceivedAtMs ?? nowHighResMs();
    const target = normalizeImeBarcodeInput(code).trim();
    if (!target) return;

    // 0ms 背景飛行中條碼防重複檢查
    if (optimisticInFlightSerialsRef.current.has(target)) {
      triggerPosErrorAlert(
        '重複刷入彩券阻擋',
        `條碼 [${target}] 正在寫入結帳中，請勿重複刷入！`,
        'IN_FLIGHT_DUPLICATE',
        true,
        true,
        { serial: target }
      );
      return;
    }

    // 銷售新增交易「即時重複條碼檢查」：O(1) 攔截已售出 (SOLD) 狀態條碼並發出紅字告警音
    const soldPreCheck = api.checkBarcodeSoldStatusRealtime(target, {
      storeId: selectedStore,
      currentCartItems: cartItems,
      saleType: scanSaleTypeMode
    });
    if (soldPreCheck.isBlocked) {
      triggerPosErrorAlert(
        soldPreCheck.title || '已售出條碼強制攔截',
        soldPreCheck.message,
        soldPreCheck.errorCode,
        true,
        true,
        {
          serial: soldPreCheck.canonicalSerial || target,
          saleNo: soldPreCheck.matchedSaleNo,
          storeName: soldPreCheck.soldStoreName,
          soldAt: soldPreCheck.soldAt
        }
      );
      return;
    }

    // O(1) 記憶體商品條碼 Map 快取查詢（僅於未命中本號時 fallback 至採購/調撥索引，全程 0 AI 呼叫）
    const cacheHit = lookupProductInBarcodeCache(barcodeCache, target, scanSaleTypeMode, selectedStore);
    const resolved = cacheHit.matched
      ? cacheHit
      : api.resolveInboundLotteryByBarcode(target, scanSaleTypeMode, selectedStore);

    if (!resolved.matched || !resolved.product) {
      if (resolved.errorReason === 'NON_LOTTERY_BARCODE') {
        triggerPosErrorAlert(
          '非刮刮樂彩券條碼阻擋',
          `條碼 [${target}] 為一般零售商品條碼 (EAN-13/8)，非台彩刮刮樂規格，已強制阻擋！`,
          'NON_LOTTERY_BARCODE'
        );
      } else if (resolved.errorReason === 'BOOK_NOT_INBOUND_OR_UNBOUND_GAME') {
        triggerPosErrorAlert(
          '期數防呆攔截：本號尚未綁定期別入庫',
          `已精準讀取台彩券號 [${resolved.standardTicketCode || target}]（本號 ${resolved.bookSerial}），但此本彩券尚未綁定所屬 4 碼期別入庫，系統禁止盲目套用其他期別！請先選擇正確期別完成入庫綁定。`,
          'BOOK_NOT_INBOUND_OR_UNBOUND_GAME',
          false,
          false,
          undefined,
          {
            rawBarcode: target,
            bookSerial: resolved.bookSerial || '',
            standardTicketCode: resolved.standardTicketCode
          }
        );
      } else if (resolved.errorReason === 'INVALID_OR_CORRUPTED_BARCODE') {
        triggerPosErrorAlert(
          '破損或異常條碼警告',
          `條碼 [${target}] 格式不完整或破損無法辨識，請重新掃描！`,
          'INVALID_OR_CORRUPTED_BARCODE'
        );
      } else {
        triggerPosErrorAlert(
          '查無對應彩券主檔',
          `找不到條碼 [${target}] 對應的入庫刮刮樂彩券資料！請確認台彩標準條碼（如 038460-037）`,
          'UNMATCHED_BARCODE'
        );
      }
      return;
    }

    const prod = barcodeCache.byProductId.get(resolved.product.id) || resolved.product;
    const saleType = resolved.saleType;
    const unitPrice = resolved.inboundAmount;
    const qty = 1;
    const totalAmount = unitPrice * qty;
    const activeRedemption = Math.max(0, Number(prizeRedemptionAmount || 0));
    const netCashDue = Math.max(0, totalAmount - activeRedemption);
    const refundDue = activeRedemption > totalAmount ? activeRedemption - totalAmount : 0;
    const clientTxId = generateIdempotencyUuid();

    const saleItem: ScratchSaleItem = {
      productId: prod.id,
      gameNo: prod.gameNo,
      name: prod.name,
      denomination: prod.denomination,
      barcode: target || prod.barcode,
      saleType,
      qty,
      unitPrice,
      totalAmount,
      bookSerial: resolved.bookSerial,
      ticketSerial: saleType === 'single_ticket' ? resolved.ticketSerial : undefined,
      ticketSerials: saleType === 'single_ticket' && resolved.ticketSerial ? [resolved.ticketSerial] : undefined
    };

    // 斷網離線備援：本地暫存交易並於網路恢復 1 分鐘內自動冪等同步
    if (!offlineManager.isOnline()) {
      offlineManager.enqueueScan({
        barcode: target,
        actionType: 'retail_sale',
        storeId: selectedStore,
        operator: cashierName,
        clientTxId,
        salePayload: {
          storeId: selectedStore,
          items: [saleItem],
          totalAmount,
          prizeRedemptionAmount: activeRedemption,
          netCashAmount: totalAmount - activeRedemption,
          paymentMethod: 'cash',
          cashier: cashierName,
          cashReceived: netCashDue,
          changeAmount: refundDue
        }
      });
      setPosErrorAlert(null);
      soundManager.playSuccess();
      setShortcutFeedback(`📡 離線備援已暫存銷售：[${prod.name}] $${totalAmount.toLocaleString()}，網路恢復將自動同步！`);
      setTimeout(() => setShortcutFeedback(null), 4000);
      return;
    }

    // 前置防線庫存檢查 (不允許超賣)
    const targetStock =
      selectedStore === 'HQ'
        ? prod.stockHQ
        : selectedStore === 'BRANCH_C'
        ? prod.stockBranchC || { books: 0, looseTickets: 0 }
        : selectedStore === 'BRANCH_A'
        ? prod.stockBranchA
        : prod.stockBranchB;
    if (saleType === 'whole_book') {
      if (targetStock.books < qty) {
        triggerPosErrorAlert(
          '庫存不足拒絕結帳',
          `[${prod.name}] 現有整本庫存僅剩 ${targetStock.books} 本，欲銷售 ${qty} 本！無法出庫。`,
          'INSUFFICIENT_BOOK_STOCK',
          false,
          false,
          undefined,
          undefined,
          {
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            denomination: prod.denomination,
            ticketsPerBook: prod.ticketsPerBook || 100,
            rawBarcode: target,
            bookSerial: resolved.bookSerial,
            saleType: 'whole_book',
            neededQty: qty
          }
        );
        return;
      }
    } else {
      const totalAvailable = targetStock.looseTickets + targetStock.books * prod.ticketsPerBook;
      if (totalAvailable < qty) {
        triggerPosErrorAlert(
          '庫存不足拒絕結帳',
          `[${prod.name}] 現有總可用張數僅剩 ${totalAvailable} 張，欲銷售 ${qty} 張！無法出庫。`,
          'INSUFFICIENT_TICKET_STOCK',
          false,
          false,
          undefined,
          undefined,
          {
            productId: prod.id,
            gameNo: prod.gameNo,
            productName: prod.name,
            denomination: prod.denomination,
            ticketsPerBook: prod.ticketsPerBook || 100,
            rawBarcode: target,
            bookSerial: resolved.bookSerial,
            saleType: 'single_ticket',
            neededQty: qty
          }
        );
        return;
      }
    }

    // ========= 0ms 樂觀更新 (Optimistic UI)：先更新畫面與庫存數字，背景非同步送出 API 寫入 =========
    const optimisticSaleId = `opt-${clientTxId}`;
    const optimisticSaleNo = `SAL-OPT-${Date.now().toString().slice(-6)}`;
    const optimisticCommission = Math.round(totalAmount * Number(prod.commissionRate || 0.1));
    const optimisticSale: ScratchSale = {
      id: optimisticSaleId,
      saleNo: optimisticSaleNo,
      storeId: selectedStore,
      saleDate: taipeiIso().slice(0, 16).replace('T', ' '),
      items: [saleItem],
      subtotalAmount: totalAmount,
      discountAmount: 0,
      totalAmount,
      totalCommissionProfit: optimisticCommission,
      commissionEarned: optimisticCommission,
      paymentMethod: 'cash',
      invoiceNumber: 'PENDING',
      cashier: cashierName,
      workstationId: hardwareService.getWorkstationConfig().workstationId || 'WS-1024',
      prizeRedemptionAmount: activeRedemption,
      netCashAmount: totalAmount - activeRedemption,
      netReceivedAmount: totalAmount - activeRedemption,
      cashReceived: netCashDue,
      changeAmount: refundDue,
      clientTxId,
      status: 'completed'
    };

    const stockDeltaSpec = [
      {
        productId: prod.id,
        storeId: selectedStore,
        dBooks: saleType === 'whole_book' ? -qty : 0,
        dLoose: saleType === 'single_ticket' ? -qty : 0
      }
    ];
    const { previousByProductId } = applyOptimisticProductStockDelta(products, stockDeltaSpec);
    const prevSessionItemsSnapshot = instantSessionItems;
    const prevSessionSaleNosSnapshot = instantSessionSaleNos;
    const prevCompletedSaleSnapshot = lastCompletedSale;

    const inFlightKeys = [target, resolved.ticketSerial, resolved.bookSerial && saleType === 'whole_book' ? resolved.bookSerial : undefined].filter(Boolean) as string[];
    for (const k of inFlightKeys) optimisticInFlightSerialsRef.current.add(k);
    optimisticInFlightCountRef.current += 1;

    onOptimisticProductsUpdate?.(prev => applyOptimisticProductStockDelta(prev, stockDeltaSpec).updatedProducts);
    onOptimisticSalesUpdate?.(prev => [optimisticSale, ...prev]);
    setPosErrorAlert(null);
    setCashReceived('');
    setInstantSessionItems(prev => {
      const merged = mergeConsecutiveSaleItem(prev, saleItem);
      const sessionTotal = merged.reduce((sum, it) => sum + it.totalAmount, 0);
      const sessionTickets = merged.reduce((sum, it) => sum + it.qty, 0);
      setLastMatchedInboundLabel(
        `本客連刷累計 ${sessionTickets} ${saleType === 'whole_book' ? '本' : '張'} · 共 NT$ ${sessionTotal.toLocaleString()}（最新：[${prod.gameNo}] ${prod.name} ${resolved.ticketSerial || ''}）`
      );
      setShortcutFeedback(
        `⚡ 連刷累計 ${sessionTickets} ${saleType === 'whole_book' ? '本' : '張'}（合計 NT$ ${sessionTotal.toLocaleString()}）！最新：[${prod.gameNo}] ${prod.name}${resolved.ticketSerial ? ` · ${resolved.ticketSerial}` : ''}`
      );
      return merged;
    });
    setInstantSessionSaleNos(prev => [...prev, optimisticSaleNo]);
    setLastCompletedSale(optimisticSale);
    if (activeRedemption > 0) setPrizeRedemptionAmount(0);
    soundManager.playComplete();

    const tUiUpdated = nowHighResMs();
    logBarcodeScanTiming({
      barcode: target,
      action: 'POS_INSTANT_SELL',
      receivedAtMs: tReceived,
      uiUpdatedAtMs: tUiUpdated
    });

    // 背景非同步送出 API 寫入（不阻塞掃描槍連刷與前端畫面；僅失敗時回滾並顯示錯誤訊息）
    void (async () => {
      try {
        const res = await api.createSale({
          storeId: selectedStore,
          clientTxId,
          items: [saleItem],
          totalAmount,
          prizeRedemptionAmount: activeRedemption,
          netCashAmount: totalAmount - activeRedemption,
          paymentMethod: 'cash',
          cashier: cashierName,
          workstationId: hardwareService.getWorkstationConfig().workstationId || 'WS-1024',
          cashReceived: netCashDue,
          changeAmount: refundDue
        });

        const tApiDone = nowHighResMs();
        if (res.ok && res.sale) {
          const confirmedSale = res.sale;
          onOptimisticSalesUpdate?.(prev =>
            prev.map(s => (s.id === optimisticSaleId ? confirmedSale : s))
          );
          setInstantSessionSaleNos(prev =>
            prev.map(no => (no === optimisticSaleNo ? confirmedSale.saleNo : no))
          );
          setLastCompletedSale(prev => (prev?.id === optimisticSaleId ? confirmedSale : prev));
          logBarcodeScanTiming({
            barcode: target,
            action: 'POS_INSTANT_SELL',
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: true
          });
          setTimeout(() => setShortcutFeedback(null), 3500);
        } else {
          // 寫入失敗：精準回滾前端樂觀庫存與單據，並顯示紅字錯誤訊息
          onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
          onOptimisticSalesUpdate?.(prev => prev.filter(s => s.id !== optimisticSaleId));
          setInstantSessionItems(prevSessionItemsSnapshot);
          setInstantSessionSaleNos(prevSessionSaleNosSnapshot);
          setLastCompletedSale(prevCompletedSaleSnapshot);
          if (activeRedemption > 0) setPrizeRedemptionAmount(activeRedemption);

          logBarcodeScanTiming({
            barcode: target,
            action: 'POS_INSTANT_SELL',
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: false,
            note: res.message || res.errorCode
          });

          const isInsufficient =
            res.errorCode === 'INSUFFICIENT_TICKETS' || res.errorCode === 'INSUFFICIENT_BOOKS';
          triggerPosErrorAlert(
            '交易防呆阻擋（已自動回滾畫面庫存）',
            res.message || '銷售失敗',
            res.errorCode,
            res.errorCode === 'TICKET_ALREADY_SOLD' || res.errorCode === 'DUPLICATE_TICKET_IN_ORDER',
            res.errorCode === 'TICKET_ALREADY_SOLD' || res.errorCode === 'BOOK_ALREADY_SOLD' || res.errorCode === 'DUPLICATE_TICKET_IN_ORDER',
            undefined,
            undefined,
            isInsufficient
              ? {
                  productId: prod.id,
                  gameNo: prod.gameNo,
                  productName: prod.name,
                  denomination: prod.denomination,
                  ticketsPerBook: prod.ticketsPerBook || 100,
                  rawBarcode: target,
                  bookSerial: resolved.bookSerial,
                  saleType,
                  neededQty: qty
                }
              : undefined
          );
        }
      } catch (err: any) {
        onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
        onOptimisticSalesUpdate?.(prev => prev.filter(s => s.id !== optimisticSaleId));
        setInstantSessionItems(prevSessionItemsSnapshot);
        setInstantSessionSaleNos(prevSessionSaleNosSnapshot);
        setLastCompletedSale(prevCompletedSaleSnapshot);
        if (activeRedemption > 0) setPrizeRedemptionAmount(activeRedemption);

        logBarcodeScanTiming({
          barcode: target,
          action: 'POS_INSTANT_SELL',
          receivedAtMs: tReceived,
          uiUpdatedAtMs: tUiUpdated,
          apiConfirmedAtMs: nowHighResMs(),
          ok: false,
          note: err?.message || 'EXCEPTION'
        });
        triggerPosErrorAlert('銷售結帳異常（已自動回滾畫面庫存）', err?.message || '未知錯誤', 'EXCEPTION');
      } finally {
        for (const k of inFlightKeys) optimisticInFlightSerialsRef.current.delete(k);
        optimisticInFlightCountRef.current = Math.max(0, optimisticInFlightCountRef.current - 1);
        if (optimisticInFlightCountRef.current === 0) {
          api.getProducts().then(latest => onOptimisticProductsUpdate?.(latest)).catch(() => {});
        }
      }
    })();
  };

  // Handle barcode scanned from barcode gun or manual input into POS cart / instant sell
  const executeBarcodeScan = async (code?: string, scanReceivedAtMs?: number) => {
    const tReceived = scanReceivedAtMs ?? nowHighResMs();
    const raw = code !== undefined ? code : barcodeInput;
    const target = normalizeImeBarcodeInput(raw).trim();
    if (!target) return;

    // O(1) Map 快取查詢（優先從記憶體 Map 讀取，避免每次掃碼 JSON.parse 四張大表）
    const cacheHit = lookupProductInBarcodeCache(barcodeCache, target, scanSaleTypeMode, selectedStore);
    const preResolved = cacheHit.matched
      ? cacheHit
      : cacheHit.errorReason === 'NON_LOTTERY_BARCODE'
      ? cacheHit
      : api.resolveInboundLotteryByBarcode(target, scanSaleTypeMode, selectedStore);

    if (!preResolved.matched && preResolved.errorReason === 'NON_LOTTERY_BARCODE') {
      triggerPosErrorAlert(
        '非刮刮樂彩券條碼阻擋',
        `條碼 [${target}] 為一般零售商品條碼，非台彩刮刮樂條碼，已強制攔截！`,
        'NON_LOTTERY_BARCODE'
      );
      if (code === undefined) setBarcodeInput('');
      return;
    }

    const parsedCheck = parseTaiwanLotteryBarcode(target, barcodeCache.products);
    if (!parsedCheck.isComplete) {
      triggerPosErrorAlert(
        '破損或異常條碼警告',
        `條碼不完整或張號超出該期規格 [${target}]，禁止入帳，請重新掃描！`,
        'CORRUPTED_OR_OUT_OF_RANGE'
      );
      if (code === undefined) setBarcodeInput('');
      return;
    }

    // 新增交易「即時重複條碼檢查」：不論即掃即銷或加入購物車，第一時間 O(1) 攔截已售出 (SOLD) 與重複條碼並觸發紅字告警音
    const soldCheck = api.checkBarcodeSoldStatusRealtime(target, {
      storeId: selectedStore,
      currentCartItems: cartItems,
      saleType: scanSaleTypeMode
    });
    if (soldCheck.isBlocked) {
      triggerPosErrorAlert(
        soldCheck.title || '已售出或重複條碼強制攔截',
        soldCheck.message,
        soldCheck.errorCode,
        true,
        true,
        {
          serial: soldCheck.canonicalSerial || target,
          saleNo: soldCheck.matchedSaleNo,
          storeName: soldCheck.soldStoreName,
          soldAt: soldCheck.soldAt
        }
      );
      if (code === undefined) setBarcodeInput('');
      return;
    }

    if (isPosActive && posSellMode === 'instant_sell') {
      if (code === undefined) setBarcodeInput('');
      await handleInstantSellBarcode(target, tReceived);
      return;
    }

    if (preResolved.matched && preResolved.product) {
      const added = handleAddToCart(
        preResolved.product,
        preResolved.saleType,
        1,
        preResolved.inboundDocNo,
        preResolved.bookSerial,
        preResolved.saleType === 'single_ticket' ? preResolved.ticketSerial : undefined
      );
      if (code === undefined) setBarcodeInput('');
      if (added) {
        const tUiDone = nowHighResMs();
        logBarcodeScanTiming({
          barcode: target,
          action: 'POS_CART_ADD',
          receivedAtMs: tReceived,
          uiUpdatedAtMs: tUiDone,
          apiConfirmedAtMs: tUiDone,
          ok: true
        });
      }
    } else if (preResolved.errorReason === 'BOOK_NOT_INBOUND_OR_UNBOUND_GAME') {
      triggerPosErrorAlert(
        '期數防呆攔截：本號尚未綁定期別入庫',
        `已讀取台彩券號 [${preResolved.standardTicketCode || target}]（本號 ${preResolved.bookSerial}），此本彩券尚未綁定 4 碼期別入庫，請先選擇正確期別完成入庫綁定！`,
        'BOOK_NOT_INBOUND_OR_UNBOUND_GAME',
        false,
        false,
        undefined,
        {
          rawBarcode: target,
          bookSerial: preResolved.bookSerial || '',
          standardTicketCode: preResolved.standardTicketCode
        }
      );
    } else {
      triggerPosErrorAlert(
        '查無對應刮刮樂彩券',
        `找不到條碼 [${target}] 對應的入庫刮刮樂彩券！請確認台彩標準格式（如 038460-037）`,
        preResolved.errorReason || 'UNMATCHED'
      );
    }
  };

  latestBarcodeScanRef.current = executeBarcodeScan;

  const handleBarcodeScan = (code?: string) => {
    const tReceived = nowHighResMs();
    if (code !== undefined) {
      enqueueBarcodeScan(code, tReceived);
    } else {
      const val = barcodeInput;
      setBarcodeInput('');
      enqueueBarcodeScan(val, tReceived);
    }
  };

  // 連號區間快刷處理器 (掃描起始張號 + 結束張號，自動展開連號張數與總金額)
  const handleConsecutiveRangeSubmit = async () => {
    const startCode = normalizeImeBarcodeInput(rangeStartInput).trim();
    const endCode = normalizeImeBarcodeInput(rangeEndInput).trim();
    if (!startCode || !endCode) {
      triggerPosErrorAlert('區間條碼未填寫完整', '請同時掃描或輸入「起始張號」與「結束張號」條碼！', 'RANGE_EMPTY');
      return;
    }

    const expanded = expandConsecutiveTicketRange(startCode, endCode, products);
    if (!expanded.ok) {
      triggerPosErrorAlert('連號區間格式異常', expanded.message || '起訖條碼無法組成同本連號區間', 'INVALID_RANGE');
      return;
    }

    // 連號區間逐張執行「即時重複條碼與已售出檢查」
    for (const serial of expanded.ticketSerials) {
      const rangeSoldCheck = api.checkBarcodeSoldStatusRealtime(serial, {
        storeId: selectedStore,
        currentCartItems: cartItems,
        saleType: 'single_ticket'
      });
      if (rangeSoldCheck.isBlocked) {
        triggerPosErrorAlert(
          rangeSoldCheck.title || '區間內含已售出條碼強制攔截',
          `連號區間 [${expanded.startTicketCode} ~ ${expanded.endTicketCode}] 內發現異常條碼：${rangeSoldCheck.message}`,
          rangeSoldCheck.errorCode,
          true,
          true,
          {
            serial: rangeSoldCheck.canonicalSerial || serial,
            saleNo: rangeSoldCheck.matchedSaleNo,
            storeName: rangeSoldCheck.soldStoreName,
            soldAt: rangeSoldCheck.soldAt
          }
        );
        return;
      }
    }

    if (isPosActive && posSellMode === 'instant_sell') {
      setIsSellingRange(true);
      try {
        const res = await api.sellConsecutiveTicketRange({
          storeId: selectedStore,
          startBarcode: startCode,
          endBarcode: endCode,
          cashier: cashierName,
          paymentMethod,
          prizeRedemptionAmount: Math.max(0, Number(prizeRedemptionAmount || 0))
        });
        if (res.ok && res.sale) {
          setPosErrorAlert(null);
          setInstantSessionItems(prev => {
            let next = prev;
            for (const sItem of res.sale!.items) {
              next = mergeConsecutiveSaleItem(next, sItem);
            }
            const sessionTotal = next.reduce((sum, it) => sum + it.totalAmount, 0);
            const sessionTickets = next.reduce((sum, it) => sum + it.qty, 0);
            setCashReceived('');
            setLastMatchedInboundLabel(
              `本客連刷累計 ${sessionTickets} 張 · 共 NT$ ${sessionTotal.toLocaleString()}（區間 ${expanded.startTicketCode} ~ ${expanded.endTicketCode}）`
            );
            return next;
          });
          setInstantSessionSaleNos(prev => [...prev, res.sale!.saleNo]);
          setLastCompletedSale(res.sale);
          setRangeStartInput('');
          setRangeEndInput('');
          if (prizeRedemptionAmount > 0) setPrizeRedemptionAmount(0);
          onRefresh(['products', 'sales']);
          soundManager.playComplete();
          setShortcutFeedback(res.message);
          setTimeout(() => setShortcutFeedback(null), 4000);
        } else {
          triggerPosErrorAlert(
            '連號區間銷售阻擋',
            res.message || '區間銷售失敗',
            res.errorCode,
            res.errorCode === 'TICKET_ALREADY_SOLD',
            res.errorCode === 'TICKET_ALREADY_SOLD'
          );
        }
      } finally {
        setIsSellingRange(false);
      }
      return;
    }

    // 購物車模式：展開所有張號加入購物車
    const resolved = api.resolveInboundLotteryByBarcode(startCode, 'single_ticket', selectedStore);
    if (!resolved.matched || !resolved.product) {
      triggerPosErrorAlert(
        '查無區間彩券商品（期別未綁定）',
        resolved.errorReason === 'BOOK_NOT_INBOUND_OR_UNBOUND_GAME'
          ? `連號區間本號 [${resolved.bookSerial}] 尚未綁定期別入庫，請先為該本號指定期別入庫！`
          : `找不到條碼 [${startCode}] 對應的刮刮樂商品主檔！`,
        resolved.errorReason || 'RANGE_NO_PRODUCT'
      );
      return;
    }
    const added = handleAddToCart(
      resolved.product,
      'single_ticket',
      expanded.qty,
      resolved.inboundDocNo,
      expanded.bookSerial,
      expanded.ticketSerials[0],
      expanded.ticketSerials,
      { start: expanded.startTicketCode, end: expanded.endTicketCode }
    );
    if (added) {
      setRangeStartInput('');
      setRangeEndInput('');
      setShortcutFeedback(`🛒 已展開連號區間 ${expanded.startTicketCode} ~ ${expanded.endTicketCode}（共 ${expanded.qty} 張，NT$ ${(expanded.qty * resolved.product.denomination).toLocaleString()}）加入購物車！`);
      setTimeout(() => setShortcutFeedback(null), 3500);
    }
  };

  const handleUpdateQty = (idx: number, delta: number) => {
    setCartItems(prev => {
      const copy = [...prev];
      const newQty = copy[idx].qty + delta;
      const nextCart = newQty <= 0
        ? copy.filter((_, i) => i !== idx)
        : copy.map((item, i) => i === idx ? { ...item, qty: newQty, totalAmount: newQty * item.unitPrice } : item);
      const nextTotal = nextCart.reduce((acc, i) => acc + i.totalAmount, 0);
      setCashReceived('');
      return nextCart;
    });
  };

  const handleRemoveItem = (idx: number) => {
    setCartItems(prev => {
      const nextCart = prev.filter((_, i) => i !== idx);
      const nextTotal = nextCart.reduce((acc, i) => acc + i.totalAmount, 0);
      setCashReceived('');
      return nextCart;
    });
  };

  const handleResetInstantSession = useCallback(() => {
    setInstantSessionItems([]);
    setInstantSessionSaleNos([]);
    setLastCompletedSale(null);
    setCashReceived('');
    setPrizeRedemptionAmount(0);
    setLastMatchedInboundLabel(null);
    soundManager.playBeep();
    setShortcutFeedback('已歸零本客連刷累計金額，準備接待下一位顧客 [Esc]');
    setTimeout(() => setShortcutFeedback(null), 2000);
  }, []);

  const handleClearCart = useCallback((_skipConfirm: boolean = false) => {
    if (cartItems.length === 0) {
      if (instantSessionItems.length > 0 || lastCompletedSale) {
        handleResetInstantSession();
      }
      return;
    }
    setCartItems([]);
    setCashReceived('');
    setPrizeRedemptionAmount(0);
    setLastMatchedInboundLabel(null);
    soundManager.playBeep();
    setShortcutFeedback('已清空購物車與兌獎折抵 [Esc]');
    setTimeout(() => setShortcutFeedback(null), 1800);
  }, [cartItems.length, instantSessionItems.length, lastCompletedSale, handleResetInstantSession]);

  // Checkout with 0ms Optimistic UI, synchronous UUID idempotency double-click lock & automatic rollback on API failure
  const handleCheckout = useCallback(async () => {
    if (cartItems.length === 0 || isCheckingOut || isCheckingOutSyncRef.current) return;
    isCheckingOutSyncRef.current = true;
    const tReceived = nowHighResMs();
    const cartSnapshot = [...cartItems];
    const prevCashSnapshot = cashReceived;
    const prevRedemptionSnapshot = prizeRedemptionAmount;
    const prevLastSaleSnapshot = lastCompletedSale;

    const totalAmount = cartSnapshot.reduce((acc, i) => acc + i.totalAmount, 0);
    const activeRedemption = Math.max(0, Math.round(Number(prizeRedemptionAmount || 0)));
    const netCashAmount = totalAmount - activeRedemption;
    const requiredCashFromCustomer = Math.max(0, netCashAmount);
    const finalCashReceived =
      typeof cashReceived === 'number' && cashReceived >= requiredCashFromCustomer
        ? cashReceived
        : requiredCashFromCustomer;
    const finalChangeAmount =
      netCashAmount < 0
        ? Math.abs(netCashAmount) + (typeof cashReceived === 'number' ? cashReceived : 0)
        : Math.max(0, finalCashReceived - requiredCashFromCustomer);

    const clientTxId = generateIdempotencyUuid();

    if (!offlineManager.isOnline()) {
      isCheckingOutSyncRef.current = false;
      offlineManager.enqueueScan({
        barcode: cartSnapshot[0]?.barcode || clientTxId,
        actionType: 'retail_sale',
        storeId: selectedStore,
        operator: cashierName,
        clientTxId,
        salePayload: {
          storeId: selectedStore,
          items: cartSnapshot,
          totalAmount,
          prizeRedemptionAmount: activeRedemption,
          netCashAmount,
          paymentMethod,
          cashier: cashierName,
          cashReceived: finalCashReceived,
          changeAmount: finalChangeAmount
        }
      });
      setPosErrorAlert(null);
      setCartItems([]);
      setCashReceived('');
      setPrizeRedemptionAmount(0);
      soundManager.playComplete();
      setShortcutFeedback(`📡 離線備援已暫存購物車交易（NT$ ${totalAmount.toLocaleString()}），網路恢復 1 分鐘內自動雙向同步！`);
      setTimeout(() => setShortcutFeedback(null), 4000);
      return;
    }

    // 0ms 樂觀更新 (Optimistic UI)：立刻更新畫面與庫存數字，背景送出 API 寫入
    const checkoutDeltas = cartSnapshot
      .filter(it => it.saleType !== 'general_item' && it.category !== 'general_merchandise')
      .map(it => ({
        productId: it.productId,
        storeId: selectedStore,
        dBooks: it.saleType === 'whole_book' ? -it.qty : 0,
        dLoose: it.saleType === 'single_ticket' ? -it.qty : 0
      }));
    const { previousByProductId } = applyOptimisticProductStockDelta(products, checkoutDeltas);

    const optimisticSaleId = `opt-${clientTxId}`;
    const optimisticSale: ScratchSale = {
      id: optimisticSaleId,
      saleNo: `SAL-OPT-${Date.now().toString().slice(-6)}`,
      storeId: selectedStore,
      saleDate: taipeiIso().slice(0, 16).replace('T', ' '),
      items: cartSnapshot,
      subtotalAmount: totalAmount,
      discountAmount: 0,
      totalAmount,
      totalCommissionProfit: Math.round(totalAmount * 0.1),
      commissionEarned: Math.round(totalAmount * 0.1),
      paymentMethod,
      invoiceNumber: 'PENDING',
      cashier: cashierName,
      workstationId: hardwareService.getWorkstationConfig().workstationId || 'WS-1024',
      prizeRedemptionAmount: activeRedemption,
      netCashAmount,
      netReceivedAmount: netCashAmount,
      cashReceived: finalCashReceived,
      changeAmount: finalChangeAmount,
      clientTxId,
      status: 'completed'
    };

    setIsCheckingOut(true);
    optimisticInFlightCountRef.current += 1;
    onOptimisticProductsUpdate?.(prev => applyOptimisticProductStockDelta(prev, checkoutDeltas).updatedProducts);
    onOptimisticSalesUpdate?.(prev => [optimisticSale, ...prev]);
    setPosErrorAlert(null);
    setInstantSessionItems([]);
    setInstantSessionSaleNos([]);
    setLastCompletedSale(optimisticSale);
    setCartItems([]);
    setCashReceived(finalCashReceived);
    setPrizeRedemptionAmount(0);
    soundManager.playComplete();
    setShortcutFeedback(
      activeRedemption > 0
        ? `🎉 換購結帳成功！銷售 $${totalAmount.toLocaleString()}，中獎折抵 $${activeRedemption.toLocaleString()}，${netCashAmount >= 0 ? `實收 $${finalCashReceived.toLocaleString()} / 找零 $${finalChangeAmount.toLocaleString()}` : `應退顧客差額 $${Math.abs(netCashAmount).toLocaleString()}`}`
        : `🎉 結帳成功！實收 NT$ ${finalCashReceived.toLocaleString()}，找零 NT$ ${finalChangeAmount.toLocaleString()} [Enter]`
    );

    const tUiUpdated = nowHighResMs();
    const scanLabel = cartSnapshot[0]?.ticketSerial || cartSnapshot[0]?.barcode || 'CART_CHECKOUT';
    logBarcodeScanTiming({
      barcode: scanLabel,
      action: 'POS_CHECKOUT',
      receivedAtMs: tReceived,
      uiUpdatedAtMs: tUiUpdated
    });

    try {
      const res = await api.createSale({
        storeId: selectedStore,
        clientTxId,
        items: cartSnapshot,
        totalAmount,
        prizeRedemptionAmount: activeRedemption,
        netCashAmount,
        paymentMethod,
        cashier: cashierName,
        workstationId: hardwareService.getWorkstationConfig().workstationId || 'WS-1024',
        cashReceived: finalCashReceived,
        changeAmount: finalChangeAmount
      });

      const tApiDone = nowHighResMs();
      if (res.ok && res.sale) {
        const confirmedSale = res.sale;
        onOptimisticSalesUpdate?.(prev => prev.map(s => (s.id === optimisticSaleId ? confirmedSale : s)));
        setLastCompletedSale(prev => (prev?.id === optimisticSaleId ? confirmedSale : prev));
        logBarcodeScanTiming({
          barcode: scanLabel,
          action: 'POS_CHECKOUT',
          receivedAtMs: tReceived,
          uiUpdatedAtMs: tUiUpdated,
          apiConfirmedAtMs: tApiDone,
          ok: true
        });
        setTimeout(() => setShortcutFeedback(null), 3200);
      } else {
        // 寫入失敗：自動回滾庫存與購物車明細並提示紅字警告
        onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
        onOptimisticSalesUpdate?.(prev => prev.filter(s => s.id !== optimisticSaleId));
        setCartItems(cartSnapshot);
        setCashReceived(prevCashSnapshot);
        setPrizeRedemptionAmount(prevRedemptionSnapshot);
        setLastCompletedSale(prevLastSaleSnapshot);

        logBarcodeScanTiming({
          barcode: scanLabel,
          action: 'POS_CHECKOUT',
          receivedAtMs: tReceived,
          uiUpdatedAtMs: tUiUpdated,
          apiConfirmedAtMs: tApiDone,
          ok: false,
          note: res.message || res.errorCode
        });

        const isInsufficient =
          res.errorCode === 'INSUFFICIENT_TICKETS' || res.errorCode === 'INSUFFICIENT_BOOKS';
        const lackingItem = isInsufficient
          ? cartSnapshot.find(it => res.message?.includes(`[${it.name}]`)) || cartSnapshot[0]
          : undefined;
        const lackingProd = lackingItem
          ? barcodeCache.byProductId.get(lackingItem.productId) || barcodeCache.byGameNo.get(lackingItem.gameNo)
          : undefined;

        triggerPosErrorAlert(
          '結帳防呆阻擋（已自動回滾購物車與庫存）',
          res.message || '結帳失敗',
          res.errorCode,
          res.errorCode === 'TICKET_ALREADY_SOLD' || res.errorCode === 'DUPLICATE_TICKET_IN_ORDER',
          res.errorCode === 'TICKET_ALREADY_SOLD' || res.errorCode === 'BOOK_ALREADY_SOLD' || res.errorCode === 'DUPLICATE_TICKET_IN_ORDER',
          undefined,
          undefined,
          isInsufficient && lackingItem
            ? {
                productId: lackingProd?.id || lackingItem.productId,
                gameNo: lackingProd?.gameNo || lackingItem.gameNo,
                productName: lackingProd?.name || lackingItem.name,
                denomination: lackingProd?.denomination || lackingItem.denomination,
                ticketsPerBook: lackingProd?.ticketsPerBook || 100,
                rawBarcode: lackingItem.ticketSerial || lackingItem.barcode,
                bookSerial: lackingItem.bookSerial,
                saleType: lackingItem.saleType === 'whole_book' ? 'whole_book' : 'single_ticket',
                neededQty: lackingItem.qty
              }
            : undefined
        );
      }
    } catch (err: any) {
      onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
      onOptimisticSalesUpdate?.(prev => prev.filter(s => s.id !== optimisticSaleId));
      setCartItems(cartSnapshot);
      setCashReceived(prevCashSnapshot);
      setPrizeRedemptionAmount(prevRedemptionSnapshot);
      setLastCompletedSale(prevLastSaleSnapshot);

      logBarcodeScanTiming({
        barcode: scanLabel,
        action: 'POS_CHECKOUT',
        receivedAtMs: tReceived,
        uiUpdatedAtMs: tUiUpdated,
        apiConfirmedAtMs: nowHighResMs(),
        ok: false,
        note: err?.message || 'CHECKOUT_ERROR'
      });
      triggerPosErrorAlert('結帳異常（已自動回滾購物車與庫存）', err?.message || '未知錯誤', 'CHECKOUT_ERROR');
    } finally {
      isCheckingOutSyncRef.current = false;
      setIsCheckingOut(false);
      optimisticInFlightCountRef.current = Math.max(0, optimisticInFlightCountRef.current - 1);
      if (optimisticInFlightCountRef.current === 0) {
        api.getProducts().then(latest => onOptimisticProductsUpdate?.(latest)).catch(() => {});
      }
    }
  }, [
    cartItems,
    isCheckingOut,
    selectedStore,
    paymentMethod,
    cashierName,
    cashReceived,
    prizeRedemptionAmount,
    lastCompletedSale,
    products,
    barcodeCache,
    onOptimisticProductsUpdate,
    onOptimisticSalesUpdate,
    triggerPosErrorAlert
  ]);

  // External Physical Keypad Listener (僅限獨立 Numpad 慢速人工找零輸入，嚴禁攔截掃描器高速條碼數字！)
  useEffect(() => {
    const handlePhysicalKeypad = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
      
      // If user is currently typing in the barcode search input, let standard input handle it
      if (isInput) return;
      if (posViewMode !== 'pos_sell') return;
      // 在購物車有品項或即掃即銷連刷累計時，皆支援外接實體 Numpad 慢速人工找零輸入（排除上方 Digit 鍵以保護掃描器）
      if (cartItems.length === 0 && instantSessionItems.length === 0) return;

      const isNumpadDigit = e.code.startsWith('Numpad') && e.code !== 'NumpadEnter' && e.code !== 'NumpadDecimal' && e.code !== 'NumpadAdd';

      if (isNumpadDigit) {
        const now = performance.now();
        const delta = now - lastKeypadTimeRef.current;
        lastKeypadTimeRef.current = now;
        // 若按鍵間隔小於 40ms 代表為掃描器高速連發，絕不可寫入實收現金欄
        if (delta > 0 && delta < 40) {
          return;
        }
        e.preventDefault();
        const digit = e.key;
        setCashReceived(prev => {
          const prevStr = prev === '' ? '' : prev.toString();
          if (prevStr === '' || prevStr === '0') {
            return parseInt(digit, 10) || 0;
          }
          const nextStr = prevStr + digit;
          if (nextStr.length > 6) return prev;
          return parseInt(nextStr, 10) || 0;
        });
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        setCashReceived(prev => {
          const prevStr = prev === '' ? '' : prev.toString();
          if (prevStr.length <= 1) return '';
          return parseInt(prevStr.slice(0, -1), 10) || 0;
        });
        return;
      }

      if (e.code === 'NumpadAdd' || e.key === '+') {
        e.preventDefault();
        setCashReceived(prev => {
          const current = typeof prev === 'number' ? prev : 0;
          return current + 500;
        });
        return;
      }
    };

    window.addEventListener('keydown', handlePhysicalKeypad);
    return () => window.removeEventListener('keydown', handlePhysicalKeypad);
  }, [posViewMode, cartItems.length, instantSessionItems.length]);

  // Global Keyboard Shortcuts (Enter to checkout, Esc to clear cart, / or F2 to focus barcode, F4 for whole/single mode)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 1. ESC: Close camera modal, or clear barcode input, or clear cart / reset consecutive instant session
      if (e.key === 'Escape') {
        if (isCameraModalOpen) {
          setIsCameraModalOpen(false);
          return;
        }
        if (barcodeInput.trim()) {
          setBarcodeInput('');
          setShortcutFeedback('已清除條碼輸入 [Esc]');
          setTimeout(() => setShortcutFeedback(null), 1500);
          return;
        }
        if (cartItems.length > 0 || instantSessionItems.length > 0 || lastCompletedSale) {
          e.preventDefault();
          handleClearCart(true);
          return;
        }
      }

      // 2. ENTER: Checkout (when barcode input is empty or when outside text inputs)
      if (e.key === 'Enter') {
        const target = e.target as HTMLElement;
        const isInputField = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
        const isBarcodeField = target === barcodeInputRef.current;

        // 條碼輸入框的 Enter 由輸入框自己的 onKeyDown 處理（避免同一個 Enter 結帳兩次）
        if (isBarcodeField) return;

        // 掃描槍刷完條碼自動送出的 Enter 只是「條碼結束」，不可觸發結帳
        if (isScannerEnter(e)) return;

        // If outside form text inputs and cart has items, complete checkout
        if (!isInputField && cartItems.length > 0) {
          e.preventDefault();
          handleCheckout();
          return;
        }
      }

      // 3. F2 or '/' (when not typing in an input) -> Focus Barcode input
      if (e.key === 'F2' || (e.key === '/' && (e.target as HTMLElement).tagName !== 'INPUT' && (e.target as HTMLElement).tagName !== 'TEXTAREA')) {
        e.preventDefault();
        barcodeInputRef.current?.focus();
        barcodeInputRef.current?.select();
        setShortcutFeedback('已聚焦條碼槍輸入欄 [/ 或 F2]');
        setTimeout(() => setShortcutFeedback(null), 1500);
      }

      // 4. F4 -> Toggle Whole Book vs Single Ticket mode
      if (e.key === 'F4') {
        e.preventDefault();
        setScanSaleTypeMode(prev => {
          const next = prev === 'whole_book' ? 'single_ticket' : 'whole_book';
          soundManager.playBeep();
          setShortcutFeedback(`已切換模式：${next === 'whole_book' ? '整本批售' : '散張零售'} [F4]`);
          setTimeout(() => setShortcutFeedback(null), 1500);
          return next;
        });
      }

      // 5. F8 -> Quick cash received exact amount
      if (e.key === 'F8' && cartItems.length > 0) {
        e.preventDefault();
        const total = cartItems.reduce((acc, i) => acc + i.totalAmount, 0);
        setCashReceived('');
        soundManager.playBeep();
        setShortcutFeedback(`已帶入剛好實收 NT$ ${total.toLocaleString()} [F8]`);
        setTimeout(() => setShortcutFeedback(null), 1500);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cartItems, instantSessionItems.length, lastCompletedSale, barcodeInput, isCameraModalOpen, scanSaleTypeMode, handleCheckout, handleClearCart]);

  useEffect(() => {
    actualCashManuallyEditedRef.current = false;
  }, [selectedStore, shiftDate]);

  // Load Shift Handover Preview & Reports (附帶店別、營業日與請求序號，自動丟棄晚到的舊結果並保留收銀員手動輸入之實點現金)
  const refreshShiftHandoverData = useCallback(async () => {
    const reqToken = shiftPreviewGuardRef.current.issue(selectedStore, shiftDate);
    try {
      const [preview, list] = await Promise.all([
        api.calculateDailyShiftPreview(reqToken.storeId, reqToken.shiftDate, openingCashInput, additionalRedemptionPayoutInput),
        api.getShiftHandovers(isAdmin ? 'ALL' : reqToken.storeId)
      ]);
      if (
        !shiftPreviewGuardRef.current.isCurrent(reqToken) ||
        selectedStoreRef.current !== reqToken.storeId ||
        shiftDateRef.current !== reqToken.shiftDate
      ) {
        return;
      }
      setShiftPreview(preview);
      setShiftHandoverList(list);
      if (!actualCashManuallyEditedRef.current) {
        setActualCashInput(preview.expectedDrawerCash);
      }
    } catch (e) {
      console.warn('Shift preview load error:', e);
    }
  }, [selectedStore, shiftDate, openingCashInput, additionalRedemptionPayoutInput, isAdmin]);

  useEffect(() => {
    refreshShiftHandoverData();
  }, [refreshShiftHandoverData, sales, products, shiftHandoverSyncTick]);

  // 櫃台拆本開賣登記 (整本未拆封 -1 → 櫃台可售散張 +ticketsPerBook)
  const handleOpenBookAtCounter = async (prod: ScratchProduct) => {
    const res = await api.openBookAtCounter({
      storeId: selectedStore,
      productId: prod.id,
      booksToOpen: 1,
      operator: cashierName
    });
    setShortcutFeedback(res.message);
    setTimeout(() => setShortcutFeedback(null), 4000);
    if (res.ok) {
      onRefresh(['products', 'inventoryTransactions']);
      refreshShiftHandoverData();
    }
  };

  // 交班區間張號自動檢查與首尾張號盤點掃描處理器 (自動比對系統庫存、列出缺失彩券區間、異常觸發紅字告警音)
  const handleAddBoundaryScan = async (overrideCode?: string) => {
    const raw = overrideCode !== undefined ? overrideCode : boundaryScanInput;
    const clean = normalizeImeBarcodeInput(raw).trim();
    if (!clean) return;

    const parsed = parseTaiwanLotteryBarcode(clean, products);
    if (!parsed.isComplete) {
      triggerPosErrorAlert('盤點條碼異常', `盤點條碼 [${clean}] 格式不完整或超出張號上限，請重新掃描！`, 'INVALID_STOCKTAKE_BARCODE');
      return;
    }

    const cleanEnd = boundaryTypeInput === 'RANGE' ? normalizeImeBarcodeInput(boundaryEndScanInput).trim() : '';
    if (cleanEnd) {
      const parsedEnd = parseTaiwanLotteryBarcode(cleanEnd, products);
      if (!parsedEnd.isComplete) {
        triggerPosErrorAlert('盤點結束條碼異常', `盤點結束條碼 [${cleanEnd}] 格式不完整或超出張號上限，請重新掃描！`, 'INVALID_STOCKTAKE_END_BARCODE');
        return;
      }
      if ((parsedEnd.bookSerial || cleanEnd.split('-')[0]) !== (parsed.bookSerial || clean.split('-')[0])) {
        triggerPosErrorAlert('盤點起訖本號不一致', `起始條碼 [${clean}] 與結束條碼 [${cleanEnd}] 非同一本彩券，請確認後重掃！`, 'RANGE_BOOK_MISMATCH');
        return;
      }
    }

    const nextEntry: BookBoundaryStocktakeInput = {
      scannedBarcode: clean,
      barcode: clean,
      endBarcode: cleanEnd || undefined,
      boundaryType: boundaryTypeInput
    };

    const targetBookKey = parsed.bookSerial || clean;
    const filteredPrev = boundaryScans.filter(s => {
      const prevCode = s.scannedBarcode || s.barcode || '';
      const p = parseTaiwanLotteryBarcode(prevCode, products);
      return (p.bookSerial || prevCode) !== targetBookKey;
    });
    const nextScans = [...filteredPrev, nextEntry];
    setBoundaryScans(nextScans);
    if (overrideCode === undefined) {
      setBoundaryScanInput('');
      setBoundaryEndScanInput('');
    }

    const audit = await api.auditShiftBookStocktake({
      storeId: selectedStore,
      scans: nextScans
    });
    setStocktakeAuditPreview(audit);
    if (audit.hasAnyAnomaly) {
      const missingList = audit.items.filter(i => i.hasAnomaly).flatMap(i => i.missingRanges).join('、');
      soundManager.playSoldTicketAlarm();
      setShortcutFeedback(`🚨 區間張號檢查不符強制阻擋！缺失區間：[${missingList}]（共 ${audit.totalShortageTickets} 張 / NT$ ${audit.totalShortageAmount.toLocaleString()}），需輸入管理員簽核密碼`);
    } else {
      soundManager.playSuccess();
      setShortcutFeedback(`✅ 區間張號自動檢查相符 [${clean}${cleanEnd ? ` ~ ${cleanEnd}` : ''}]，推算應售 ${audit.totalExpectedSoldTickets} 張（NT$ ${audit.totalExpectedSalesAmount.toLocaleString()}）無缺失！`);
    }
    setTimeout(() => setShortcutFeedback(null), 4500);
  };

  latestBoundaryScanRef.current = handleAddBoundaryScan;

  const handleRemoveBoundaryScan = async (idx: number) => {
    const nextScans = boundaryScans.filter((_, i) => i !== idx);
    setBoundaryScans(nextScans);
    if (nextScans.length === 0) {
      setStocktakeAuditPreview(null);
      setShiftAdminPasswordInput('');
    } else {
      const audit = await api.auditShiftBookStocktake({
        storeId: selectedStore,
        scans: nextScans
      });
      setStocktakeAuditPreview(audit);
    }
  };

  // 銷售單據作廢與自動回沖庫存 (店長與總店管理員可直接作廢；一般店員強制驗證店長卡或店長帳密雙重授權)
  const handleConfirmVoidSale = async () => {
    if (!voidTargetSale) return;
    if (!voidReasonInput.trim()) {
      setVoidErrorMsg('請輸入單據作廢原因！');
      soundManager.playError();
      return;
    }
    if (!canManageStoreSales && !voidManagerCardInput.trim() && (!voidManagerUserInput.trim() || !voidManagerPassInput.trim())) {
      setVoidErrorMsg('一般店員不可自行作廢交易！請刷入店長權限卡或輸入店長帳號與密碼。');
      soundManager.playError();
      return;
    }
    setIsVoidingSale(true);
    setVoidErrorMsg(null);
    try {
      const res = await api.voidSaleOrder({
        saleId: voidTargetSale.id,
        reason: voidReasonInput.trim(),
        operatorName: cashierName,
        operatorRole: currentUser?.role || 'clerk',
        managerAuth: canManageStoreSales
          ? undefined
          : {
              managerCardCode: voidManagerCardInput.trim() || undefined,
              managerUsername: voidManagerUserInput.trim() || undefined,
              managerPassword: voidManagerPassInput.trim() || undefined
            }
      });
      setShortcutFeedback(res.message);
      setTimeout(() => setShortcutFeedback(null), 4000);
      if (res.ok) {
        if (lastCompletedSale?.id === voidTargetSale.id || instantSessionSaleNos.includes(voidTargetSale.saleNo)) {
          setInstantSessionItems([]);
          setInstantSessionSaleNos([]);
          setLastCompletedSale(null);
          setCashReceived('');
        }
        setVoidTargetSale(null);
        setVoidManagerCardInput('');
        setVoidManagerUserInput('');
        setVoidManagerPassInput('');
        setVoidErrorMsg(null);
        onRefresh(['products', 'sales', 'inventoryTransactions']);
        refreshShiftHandoverData();
      } else {
        setVoidErrorMsg(res.message);
      }
    } finally {
      setIsVoidingSale(false);
    }
  };

  // POS 紅字告警橫幅一鍵作廢原測試單並解鎖該張彩券（限店長／總店管理員）
  const handleQuickVoidSoldAlertSale = async (saleNo: string) => {
    if (!saleNo || !canManageStoreSales) return;
    setIsQuickVoidingAlertSale(true);
    try {
      const res = await api.voidSaleOrder({
        saleId: saleNo,
        reason: '門市測試或刷錯單據現場作廢解鎖重刷',
        operatorName: cashierName,
        operatorRole: currentUser?.role || 'branch_a_manager'
      });
      if (res.ok) {
        setPosErrorAlert(null);
        setInstantSessionItems([]);
        setInstantSessionSaleNos([]);
        setLastCompletedSale(null);
        setCashReceived('');
        onRefresh(['products', 'sales', 'inventoryTransactions']);
        refreshShiftHandoverData();
        setShortcutFeedback(`✅ 已作廢原單 [${saleNo}]、回補庫存並解除已售鎖定！現在可直接重新刷入銷售。`);
        setTimeout(() => setShortcutFeedback(null), 4500);
      } else {
        setShortcutFeedback(`⚠️ ${res.message}`);
        setTimeout(() => setShortcutFeedback(null), 4000);
      }
    } finally {
      setIsQuickVoidingAlertSale(false);
    }
  };

  // 修改單筆銷售單金額（店長／總店管理員）
  const handleConfirmEditSaleAmount = async () => {
    if (!editAmountTargetSale) return;
    const parsedTotal = Math.round(Number(editAmountInput));
    if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
      setEditAmountErrorMsg('請輸入 0 或正整數的修正銷售金額！');
      soundManager.playError();
      return;
    }
    if (!editAmountReasonInput.trim()) {
      setEditAmountErrorMsg('請填寫修改銷售金額原因！');
      soundManager.playError();
      return;
    }
    setIsSavingSaleAmount(true);
    setEditAmountErrorMsg(null);
    try {
      const parsedCash = editCashReceivedInput.trim() === '' ? parsedTotal : Math.max(0, Math.round(Number(editCashReceivedInput)));
      const res = await api.updateSaleOrderAmount({
        saleId: editAmountTargetSale.id,
        newTotalAmount: parsedTotal,
        newCashReceived: parsedCash,
        reason: editAmountReasonInput.trim(),
        operatorName: cashierName
      });
      if (res.ok) {
        setEditAmountTargetSale(null);
        setEditAmountErrorMsg(null);
        onRefresh(['sales']);
        refreshShiftHandoverData();
        setShortcutFeedback(res.message);
        setTimeout(() => setShortcutFeedback(null), 4000);
      } else {
        setEditAmountErrorMsg(res.message);
      }
    } finally {
      setIsSavingSaleAmount(false);
    }
  };

  // 測試上線清帳：歸零門市累計銷售金額並解除所有測試彩券「已售出」鎖定
  const handleConfirmResetStoreSales = async () => {
    setIsResettingStoreSales(true);
    setResetSalesErrorMsg(null);
    try {
      const target = selectedStore === 'HQ' && isAdmin ? 'ALL' : selectedStore;
      const res = await api.resetStoreSalesForGoLive({
        storeId: target,
        restoreInventory: resetRestoreInventory,
        reason: resetSalesReasonInput.trim() || '正式上線前清除測試銷售紀錄與歸零累計營收',
        operatorName: cashierName
      });
      if (res.ok) {
        setIsResetSalesModalOpen(false);
        setPosErrorAlert(null);
        setInstantSessionItems([]);
        setInstantSessionSaleNos([]);
        setLastCompletedSale(null);
        setCashReceived('');
        onRefresh(['products', 'sales', 'inventoryTransactions']);
        refreshShiftHandoverData();
        setShortcutFeedback(res.message);
        setTimeout(() => setShortcutFeedback(null), 4500);
      } else {
        setResetSalesErrorMsg(res.message);
      }
    } finally {
      setIsResettingStoreSales(false);
    }
  };

  // 簽核門市每日交班日結報表 (整合區間張號自動檢查、缺失區間阻擋與管理員簽核密碼)
  const handleCreateShiftHandover = async () => {
    if (!shiftPreview) return;
    if (stocktakeAuditPreview?.hasAnyAnomaly && !shiftAdminPasswordInput.trim()) {
      const missingList = stocktakeAuditPreview.items.filter(i => i.hasAnomaly).flatMap(i => i.missingRanges).join('、');
      triggerPosErrorAlert(
        '盤點區間不符強制阻擋',
        `掃描盤點結果與系統庫存不符，缺失彩券區間：[${missingList}]！請管理員輸入簽核密碼後方可簽核關班。`,
        'STOCKTAKE_MISMATCH_ADMIN_PASSWORD_REQUIRED',
        false,
        true
      );
      return;
    }
    setIsSubmittingShift(true);
    try {
      // 交班送出前先向雲端核對最新版本差異（拉取他機可能剛完成之交易），同時保留收銀員手動輸入的實點現金
      await api.checkCloudVersionDiffAndSync().catch(() => null);
      const counted = actualCashInput === '' ? shiftPreview.expectedDrawerCash : Number(actualCashInput);
      const res = await api.createShiftHandoverReport({
        storeId: selectedStore,
        shiftDate,
        cashierName,
        openingCash: openingCashInput,
        actualCountedCash: counted,
        additionalPrizeRedemptionPayout: additionalRedemptionPayoutInput,
        varianceReason: shiftNotesInput.trim() || undefined,
        notes: shiftNotesInput.trim() || undefined,
        boundaryScans: boundaryScans.length > 0 ? boundaryScans : undefined,
        adminSignoffPassword: shiftAdminPasswordInput.trim() || undefined
      });
      setShortcutFeedback(res.message);
      setTimeout(() => setShortcutFeedback(null), 4500);
      if (res.ok) {
        setPosErrorAlert(null);
        setShiftNotesInput('');
        setShiftAdminPasswordInput('');
        setBoundaryScans([]);
        setStocktakeAuditPreview(null);
        await refreshShiftHandoverData();
        onRefresh(['sales']);
      } else {
        triggerPosErrorAlert(
          '交班盤點簽核攔截',
          res.message,
          res.errorCode,
          false,
          res.errorCode === 'STOCKTAKE_MISMATCH_ADMIN_PASSWORD_REQUIRED'
        );
      }
    } finally {
      setIsSubmittingShift(false);
    }
  };

  const cartTotalAmount = cartItems.reduce((acc, i) => acc + i.totalAmount, 0);
  const instantSessionTotal = instantSessionItems.reduce((acc, i) => acc + i.totalAmount, 0);
  const instantSessionTicketsCount = instantSessionItems.reduce((acc, i) => acc + i.qty, 0);
  const activeDisplayItems = cartItems.length > 0 ? cartItems : instantSessionItems;
  const displaySubtotalAmount = cartItems.length > 0 ? cartTotalAmount : instantSessionTotal;
  const cartNetCashDue = cartTotalAmount - prizeRedemptionAmount;
  const displayNetCashDue = displaySubtotalAmount - prizeRedemptionAmount;
  const cartEstimatedProfit = useMemo(
    () =>
      activeDisplayItems.reduce((sum, item) => {
        if (item.saleType === 'general_item' || item.category === 'general_merchandise') return sum;
        const matchedProd =
          barcodeCache.byProductId.get(item.productId) ||
          (item.gameNo ? barcodeCache.byGameNo.get(item.gameNo) : undefined);
        const rate = typeof matchedProd?.commissionRate === 'number' ? matchedProd.commissionRate : 0.10;
        return sum + Math.round(item.totalAmount * rate);
      }, 0),
    [activeDisplayItems, barcodeCache]
  );
  const changeDue = typeof cashReceived === 'number' && cashReceived >= Math.max(0, displayNetCashDue) ? cashReceived - Math.max(0, displayNetCashDue) : 0;

  const filteredProducts = useMemo(
    () =>
      barcodeCache.orderedProducts.filter(p => {
        if (selectedDenomFilter === 'ALL') return true;
        return p.denomination === selectedDenomFilter;
      }),
    [barcodeCache.orderedProducts, selectedDenomFilter]
  );

  const storeFilteredSales = useMemo(
    () =>
      sales.filter(s => {
        if (selectedStore === 'HQ' && isAdmin) return true;
        return s.storeId === selectedStore;
      }),
    [sales, selectedStore, isAdmin]
  );

  const filteredSales = useMemo(() => {
    const q = debouncedHistorySearch.toLowerCase().trim();
    return storeFilteredSales.filter(s => {
      const effStatus = s.status || 'completed';
      if (historyStatusFilter !== 'ALL' && effStatus !== historyStatusFilter) return false;
      if (historyDateFilter && toTaipeiDate(s.saleDate) !== historyDateFilter) return false;
      if (q) {
        const matchNo = (s.saleNo || '').toLowerCase().includes(q) || (s.invoiceNumber || '').toLowerCase().includes(q);
        const matchCashier = (s.cashier || '').toLowerCase().includes(q);
        const matchItem = (s.items || []).some(it => (it?.name || '').toLowerCase().includes(q) || (it?.gameNo || '').toLowerCase().includes(q));
        if (!matchNo && !matchCashier && !matchItem) return false;
      }
      return true;
    });
  }, [storeFilteredSales, historyStatusFilter, historyDateFilter, debouncedHistorySearch]);

  const paginatedSales = useMemo(() => filteredSales.slice(0, historyLimit), [filteredSales, historyLimit]);

  const {
    activeStoreSales,
    voidedStoreSales,
    todayTotalRevenue,
    todayEstimatedCommission,
    todayTotalCash,
    todayTotalChange,
    todayVoidedAmount
  } = useMemo(() => {
    const activeList: ScratchSale[] = [];
    const voidedList: ScratchSale[] = [];
    let revenue = 0;
    let commission = 0;
    let cash = 0;
    let change = 0;
    let voided = 0;

    for (const s of storeFilteredSales) {
      if (s.status === 'voided') {
        voidedList.push(s);
        voided += Number(s.totalAmount || 0);
        continue;
      }
      activeList.push(s);
      revenue += Number(s.totalAmount || 0);
      cash += Number(s.cashReceived ?? s.totalAmount ?? 0);
      change += Number(s.changeAmount || 0);

      const safeItems = Array.isArray(s.items) ? s.items : [];
      for (const it of safeItems) {
        if (!it || it.saleType === 'general_item' || it.category === 'general_merchandise') continue;
        const p =
          barcodeCache.byProductId.get(it.productId) ||
          (it.gameNo ? barcodeCache.byGameNo.get(it.gameNo) : undefined);
        const rate = typeof p?.commissionRate === 'number' ? p.commissionRate : 0.10;
        commission += Math.round(Number(it.totalAmount || 0) * rate);
      }
    }

    return {
      activeStoreSales: activeList,
      voidedStoreSales: voidedList,
      todayTotalRevenue: revenue,
      todayEstimatedCommission: commission,
      todayTotalCash: cash,
      todayTotalChange: change,
      todayVoidedAmount: voided
    };
  }, [storeFilteredSales, barcodeCache]);

  return (
    <div className="space-y-4 sm:space-y-5 pb-16 lg:pb-0">
      
      {/* 最上層：開始 POS 系統按鍵 (按鍵一起動就是為掃描彩券就視為銷售) */}
      <div className={`p-4 rounded-2xl border transition-all duration-300 shadow-md ${
        isPosActive 
          ? 'bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 border-emerald-500/70 text-white' 
          : 'bg-white border-slate-300 text-slate-900'
      }`}>
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                const next = !isPosActive;
                setIsPosActive(next);
                if (next) {
                  soundManager.playSuccess();
                  setShortcutFeedback('🟢 POS 銷售系統已啟動！掃描彩券即視為銷售');
                  setTimeout(() => barcodeInputRef.current?.focus(), 100);
                } else {
                  soundManager.playBeep();
                  setShortcutFeedback('⏸️ POS 銷售系統已暫停');
                }
                setTimeout(() => setShortcutFeedback(null), 2500);
              }}
              className={`px-4 py-2.5 rounded-xl font-black text-sm transition-all duration-200 shadow-md flex items-center gap-2 cursor-pointer active:scale-95 ${
                isPosActive
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 ring-4 ring-emerald-500/30'
                  : 'bg-blue-600 hover:bg-blue-500 text-white ring-4 ring-blue-500/20'
              }`}
              title="點擊切換啟動/暫停 POS 銷售系統"
            >
              <Zap className={`w-5 h-5 ${isPosActive ? 'fill-current text-slate-950 animate-pulse' : 'text-amber-300'}`} />
              <span>{isPosActive ? '🟢 POS 銷售系統運行中 (掃描即視為銷售)' : '🚀 開始 POS 系統 (掃描彩券即視為銷售)'}</span>
            </button>
            <ScanLatencyBadge />
          </div>

          {/* 模式切換器 */}
          {isPosActive && (
            <div className="flex items-center gap-1.5 self-start md:self-auto bg-black/40 p-1 rounded-xl border border-white/10 text-xs">
              <button
                type="button"
                onClick={() => {
                  setPosSellMode('cart');
                  soundManager.playBeep();
                  setShortcutFeedback('已切換為：🛒 掃描累計結帳（連刷多張即時累加至小螢幕，按 Enter 結帳）');
                  setTimeout(() => setShortcutFeedback(null), 2200);
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  posSellMode === 'cart'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="連刷多張彩券即時累加金額於小鍵盤與外接客顯，確認後按 Enter 一筆結帳"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>🛒 掃描累計結帳 (推薦)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPosSellMode('instant_sell');
                  soundManager.playBeep();
                  setShortcutFeedback('已切換為：⚡ 即掃即銷（每刷一張立即扣庫，並自動累加本客總額於外接小螢幕）');
                  setTimeout(() => setShortcutFeedback(null), 2200);
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  posSellMode === 'instant_sell'
                    ? 'bg-emerald-500 text-slate-950 shadow-xs'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="掃描條碼立即扣庫成交，同時自動累加本客連刷總金額至小鍵盤與外接小螢幕"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>⚡ 即掃即銷 (連刷自動累計)</span>
              </button>
            </div>
          )}

        </div>
      </div>

      {/* Top Banner with Navigation Tabs, Store & Role indicator */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
        {/* Navigation Tabs: 開始銷售 POS vs 門市銷售單據 vs 門市交班日結 */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setPosViewMode('pos_sell')}
            className={`px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
              posViewMode === 'pos_sell'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ShoppingCart className="w-4 h-4" />
            <span>開始銷售 POS (收銀與拆本)</span>
          </button>

          <button
            onClick={() => setPosViewMode('sales_history')}
            className={`px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
              posViewMode === 'sales_history'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            <span>銷售單據與作廢回沖 ({storeFilteredSales.length} 筆)</span>
          </button>

          <button
            onClick={() => setPosViewMode('shift_handover')}
            className={`px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition cursor-pointer whitespace-nowrap ${
              posViewMode === 'shift_handover'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ClipboardCheck className="w-4 h-4" />
            <span>門市每日交班日結 ({shiftHandoverList.length} 份)</span>
          </button>
        </div>

        {/* Store Selector (Locked if Branch Staff, Switchable if Admin) and Customer Display Trigger */}
        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          <button
            onClick={handleOpenCustomerDisplay}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition shadow-xs border border-slate-700 active:scale-95 cursor-pointer"
            title="開啟獨立外接顯示器客顯螢幕 (雙螢幕副屏即時同步)"
          >
            <Tv className="w-3.5 h-3.5 text-amber-400" />
            <span>開啟外接客顯副屏</span>
            <ExternalLink className="w-3 h-3 text-slate-400" />
          </button>

          <div className="flex items-center gap-1.5">
            <span className="text-xs text-slate-500 font-bold">當前門市：</span>
            {isAdmin ? (
              <select
                value={selectedStore}
                onChange={(e) => {
                  const val = e.target.value as StoreId;
                  setSelectedStore(val);
                  setCashierName(val === 'HQ' ? '總店收銀員' : val === 'BRANCH_C' ? '彰化店銷售 (ma-ch)' : val === 'BRANCH_A' ? '朝富店銷售 (ma-c1)' : '溪南店銷售 (ma-w)');
                }}
                className="bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-2xs"
              >
                <option value="HQ">總店</option>
                <option value="BRANCH_C">彰化店 (ma-ch)</option>
                <option value="BRANCH_A">朝富店 (ma-c1)</option>
                <option value="BRANCH_B">溪南店 (ma-w)</option>
              </select>
            ) : (
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs font-bold shadow-2xs">
                <Lock className="w-3.5 h-3.5 text-emerald-600" />
                <span>{currentUser?.storeName || '分店門市'} ({currentUser?.username})</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 醒目紅字異常阻擋警告橫幅 (已售出強制攔截 / 重複條碼 / 破損條碼 / 非彩券條碼 / 盤點區間不符) */}
      {posErrorAlert && (
        <div
          role="alert"
          className={`rounded-2xl p-4 border shadow-lg flex items-start justify-between gap-3 animate-fade-in ${
            posErrorAlert.isSoldAlarm
              ? 'bg-red-700 text-white border-red-300 ring-2 ring-red-500/40'
              : 'bg-rose-600 text-white border-rose-400'
          }`}
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Ban className="w-5 h-5 text-amber-200" />
            </div>
            <div>
              <div className="font-black text-sm flex flex-wrap items-center gap-2">
                <span>紅字告警攔截：{posErrorAlert.title}</span>
                {posErrorAlert.code && (
                  <span className="text-[11px] font-mono font-normal opacity-90">
                    ({posErrorAlert.code})
                  </span>
                )}
                {posErrorAlert.isSoldAlarm && (
                  <span className="text-[11px] font-mono text-amber-200">
                    · 已觸發高分貝告警音並強制鎖定該筆交易
                  </span>
                )}
              </div>
              <p className="text-xs text-rose-50 mt-0.5 leading-relaxed font-medium">
                {posErrorAlert.detail}
              </p>
              {posErrorAlert.soldMeta && (
                <div className="mt-1.5 text-[11px] font-mono text-amber-100 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span>攔截序號：{posErrorAlert.soldMeta.serial}</span>
                  {posErrorAlert.soldMeta.saleNo && <span>· 原銷售單號：{posErrorAlert.soldMeta.saleNo}</span>}
                  {posErrorAlert.soldMeta.storeName && <span>· 售出門市：{posErrorAlert.soldMeta.storeName}</span>}
                  {posErrorAlert.soldMeta.soldAt && <span>· 售出時間：{formatTaipeiDateTime(posErrorAlert.soldMeta.soldAt, true)}</span>}
                  {canManageStoreSales && posErrorAlert.soldMeta.saleNo && (
                    <button
                      type="button"
                      disabled={isQuickVoidingAlertSale}
                      onClick={() => handleQuickVoidSoldAlertSale(posErrorAlert.soldMeta!.saleNo!)}
                      className="px-2.5 py-1 bg-amber-300 hover:bg-amber-200 disabled:opacity-50 text-slate-950 rounded-lg text-[11px] font-sans font-black transition cursor-pointer whitespace-nowrap"
                    >
                      {isQuickVoidingAlertSale
                        ? '作廢解鎖中...'
                        : `作廢原測試單 (${posErrorAlert.soldMeta.saleNo}) 並解鎖此券`}
                    </button>
                  )}
                </div>
              )}
              {posErrorAlert.unboundBookMeta && canQuickBindBook && (
                <div className="mt-2.5 pt-2.5 border-t border-white/20 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-amber-100 whitespace-nowrap">
                    快速綁定本號 [{posErrorAlert.unboundBookMeta.bookSerial}] 至現役期別並拆本開賣：
                  </span>
                  <select
                    value={quickBindProductId}
                    onChange={(e) => setQuickBindProductId(e.target.value)}
                    className="bg-slate-900 text-white border border-white/30 rounded-lg px-2.5 py-1.5 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-amber-300"
                  >
                    <option value="">-- 請選擇正確 4 碼期別 --</option>
                    {products
                      .filter(p => p.status === 'active' && p.category !== 'general_merchandise')
                      .map(p => (
                        <option key={p.id} value={p.id}>
                          [期別 {p.gameNo}] {p.name} (${p.denomination} · 每本{p.ticketsPerBook}張)
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!quickBindProductId || isQuickBindingBook}
                    onClick={handleQuickBindAndOpenBook}
                    className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 rounded-lg text-xs font-black transition cursor-pointer whitespace-nowrap"
                  >
                    {isQuickBindingBook ? '綁定入庫中...' : '確認綁定期別並入庫拆本'}
                  </button>
                </div>
              )}
              {posErrorAlert.insufficientStockMeta && canQuickBindBook && (
                <div className="mt-2.5 pt-2.5 border-t border-white/20 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-amber-100">
                    若此實體彩券已到店但尚未完成入庫確認，可立即補登至本店在席庫存：
                  </span>
                  {posErrorAlert.insufficientStockMeta.saleType === 'whole_book' ? (
                    <button
                      type="button"
                      disabled={isQuickStockingIn}
                      onClick={() => handleQuickRestockFromPosAlert('whole_book_sealed')}
                      className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 rounded-lg text-xs font-black transition cursor-pointer whitespace-nowrap"
                    >
                      {isQuickStockingIn
                        ? '補登入庫中...'
                        : `⚡ 補登 [${posErrorAlert.insufficientStockMeta.productName}] 未拆整本 +1 本入庫`}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={isQuickStockingIn}
                        onClick={() => handleQuickRestockFromPosAlert('book_open')}
                        className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 rounded-lg text-xs font-black transition cursor-pointer whitespace-nowrap"
                      >
                        {isQuickStockingIn
                          ? '補登入庫中...'
                          : `⚡ 補登 [${posErrorAlert.insufficientStockMeta.productName}] 1 本入庫並拆封開賣 (+${posErrorAlert.insufficientStockMeta.ticketsPerBook}張)`}
                      </button>
                      <button
                        type="button"
                        disabled={isQuickStockingIn}
                        onClick={() => handleQuickRestockFromPosAlert('loose_tickets')}
                        className="px-3 py-1.5 bg-white/95 hover:bg-white disabled:opacity-50 text-slate-950 rounded-lg text-xs font-black transition cursor-pointer whitespace-nowrap"
                      >
                        {isQuickStockingIn
                          ? '補登入庫中...'
                          : `⚡ 補登散張 +${Math.max(1, posErrorAlert.insufficientStockMeta.neededQty)} 張入庫`}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPosErrorAlert(null)}
            className="px-2.5 py-1.5 bg-white/15 hover:bg-white/25 rounded-lg text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            <span>關閉警告</span>
          </button>
        </div>
      )}

      {posViewMode === 'pos_sell' ? (
        /* Main Two Column POS Layout */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6">
        
        {/* Left Column: Product Quick Tap Grid & Scanner (7 Cols) */}
        <div className="lg:col-span-7 space-y-4">
          
          {/* Barcode Quick Scan Bar (with Camera trigger & Keyboard Shortcuts bar) */}
          <div className="bg-slate-900 text-white rounded-2xl p-3 sm:p-3.5 space-y-2 shadow-inner">
            
            {/* Keyboard Shortcuts Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1 border-b border-slate-800 text-[11px] font-mono">
              <div className="flex items-center gap-1.5 text-amber-400 font-bold">
                <Keyboard className="w-3.5 h-3.5" />
                <span>收銀快捷鍵：</span>
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                <span className="bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 text-slate-200">
                  <kbd className="font-bold text-amber-300">Enter</kbd> 結帳
                </span>
                <span className="bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 text-slate-200">
                  <kbd className="font-bold text-rose-300">Esc</kbd> 清空車
                </span>
                <span className="bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 text-slate-200">
                  <kbd className="font-bold text-emerald-300">/ 或 F2</kbd> 聚焦條碼
                </span>
                <span className="bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 text-slate-200">
                  <kbd className="font-bold text-blue-300">F4</kbd> 整本/散張
                </span>
                <span className="bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700 text-slate-200">
                  <kbd className="font-bold text-amber-300">F8</kbd> 剛好實收
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Barcode className="w-5 h-5 text-emerald-400 shrink-0" />
              
              {/* Scan Mode Toggle (整本 vs 散張) */}
              <div className="flex bg-slate-800 p-0.5 rounded-lg border border-slate-700 shrink-0 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setScanSaleTypeMode('whole_book')}
                  className={`px-2 py-1 rounded-md transition ${
                    scanSaleTypeMode === 'whole_book'
                      ? 'bg-amber-500 text-slate-950 shadow-xs'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title="掃入時預設加入整本 (快捷鍵 F4 切換)"
                >
                  整本
                </button>
                <button
                  type="button"
                  onClick={() => setScanSaleTypeMode('single_ticket')}
                  className={`px-2 py-1 rounded-md transition ${
                    scanSaleTypeMode === 'single_ticket'
                      ? 'bg-emerald-500 text-slate-950 shadow-xs'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title="掃入時預設加入單張 (快捷鍵 F4 切換)"
                >
                  散張
                </button>
              </div>

              <div className="relative flex-1 min-w-0">
                <input
                  ref={barcodeInputRef}
                  type="text"
                  inputMode="text"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(normalizeImeBarcodeInput(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (isScannerEnter(e)) {
                        // 掃描槍結束符號：條碼已由全域掃描監聽處理，這裡只清空輸入框，不結帳
                        e.preventDefault();
                        setBarcodeInput('');
                        return;
                      }
                      if (barcodeInput.trim()) {
                        handleBarcodeScan();
                        // 慢速輸入不會經過全域掃描監聽，也要列入量測，否則畫面會停在舊數字
                        recordScanLatencyAfterPaint(
                          hardwareService.lastKeyActivityPerfTs,
                          'CR/Enter',
                          hardwareService.lastBurstStats
                        );
                      } else if (cartItems.length > 0) {
                        e.preventDefault();
                        handleCheckout();
                      }
                    }
                  }}
                  placeholder="刷台彩條碼/輸入券號 (自動攔截注音/倉頡轉半形英數)..."
                  className="w-full bg-slate-800 text-white px-3 py-1.5 pr-14 rounded-xl text-xs font-mono border border-slate-700 focus:outline-none focus:border-emerald-500"
                />
                <span className="absolute right-2 top-2 text-[9px] font-mono text-slate-500 pointer-events-none hidden sm:inline">
                  [/ 或 F2]
                </span>
              </div>

              <button
                type="button"
                disabled={Boolean(realtimeBarcodeCheck?.isBlocked)}
                onClick={() => handleBarcodeScan()}
                className="px-3 sm:px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-red-700 disabled:text-red-100 text-white rounded-xl text-xs font-bold transition shadow-xs shrink-0 active:scale-95 cursor-pointer whitespace-nowrap"
              >
                {realtimeBarcodeCheck?.isBlocked ? '已售攔截' : '加入'}
              </button>
            </div>

            {/* 即時重複條碼與已售出狀態檢查紅字告警列 */}
            {realtimeBarcodeCheck?.isBlocked && (
              <div
                role="alert"
                className="p-2.5 rounded-xl bg-red-950/95 border border-red-500 text-red-200 text-xs flex items-start gap-2 font-medium"
              >
                <Ban className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-black text-red-300">
                    即時重複條碼檢查攔截：{realtimeBarcodeCheck.title || '已售出或重複條碼'}
                  </div>
                  <div className="text-[11px] text-red-100 mt-0.5 break-words">
                    {realtimeBarcodeCheck.message}
                  </div>
                </div>
              </div>
            )}

            {/* 連號區間快刷列 (顧客一次購買多張連號彩券：掃描起始張號 + 結束張號自動展開張數與總額) */}
            <div className="pt-2 border-t border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-emerald-300 font-bold">連號區間快刷（掃描起始張號 ～ 結束張號自動計算張數與總額）：</span>
                {(() => {
                  const s = normalizeImeBarcodeInput(rangeStartInput).trim();
                  const e = normalizeImeBarcodeInput(rangeEndInput).trim();
                  if (!s || !e) return null;
                  const preview = expandConsecutiveTicketRange(s, e, products);
                  if (!preview.ok) {
                    return <span className="text-rose-400 font-mono">{preview.message}</span>;
                  }
                  const resolvedProd = api.resolveInboundLotteryByBarcode(s, 'single_ticket').product;
                  const estAmt = resolvedProd ? preview.qty * resolvedProd.denomination : 0;
                  return (
                    <span className="text-amber-300 font-mono font-bold tabular-nums">
                      預覽：{preview.qty} 張 {estAmt > 0 ? `· NT$ ${estAmt.toLocaleString()}` : ''}
                    </span>
                  );
                })()}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  inputMode="text"
                  value={rangeStartInput}
                  onChange={(e) => setRangeStartInput(normalizeImeBarcodeInput(e.target.value))}
                  placeholder="起始張號 (如 123456-001)"
                  className="sm:col-span-4 bg-slate-800 text-white px-2.5 py-1.5 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  inputMode="text"
                  value={rangeEndInput}
                  onChange={(e) => setRangeEndInput(normalizeImeBarcodeInput(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && rangeStartInput.trim() && rangeEndInput.trim()) {
                      e.preventDefault();
                      handleConsecutiveRangeSubmit();
                    }
                  }}
                  placeholder="結束張號 (如 123456-010)"
                  className="sm:col-span-4 bg-slate-800 text-white px-2.5 py-1.5 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  disabled={isSellingRange}
                  onClick={handleConsecutiveRangeSubmit}
                  className="sm:col-span-4 py-1.5 px-3 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-700 text-slate-950 font-black rounded-lg text-xs transition cursor-pointer whitespace-nowrap"
                >
                  {isSellingRange ? '處理中...' : (isPosActive && posSellMode === 'instant_sell' ? '區間快刷結帳' : '區間展開入車')}
                </button>
              </div>
            </div>

            {/* Quick Test Barcode Chips */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
              <span className="text-slate-400 font-medium">台彩樣張條碼測試：</span>
              {[
                { label: '$100 錢進888 (附檔樣張)', code: '123456-001' },
                { label: '$100 錢進888 (第25張散張)', code: '123456-025' },
                { label: '$2000 超級紅包', code: '082401-001' },
                { label: '$1000 大富翁', code: '082501-001' },
                { label: '$500 五路財神', code: '082601-001' }
              ].map((chip, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleBarcodeScan(chip.code)}
                  className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 hover:border-slate-500 rounded-lg font-mono transition cursor-pointer"
                  title={`模擬條碼機刷入 ${chip.code}`}
                >
                  <span className="text-amber-400 font-bold">{chip.label.split(' ')[0]}</span>{' '}
                  <span className="text-slate-400">{chip.code}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Denomination Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
            <span className="text-slate-400 font-semibold text-[11px] whitespace-nowrap">面額快速篩選:</span>
            {(['ALL', 2000, 1000, 500, 300, 200, 100] as const).map(d => (
              <button
                key={d}
                onClick={() => setSelectedDenomFilter(d)}
                className={`px-3 py-1 rounded-lg font-bold transition whitespace-nowrap ${
                  selectedDenomFilter === d
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
                }`}
              >
                {d === 'ALL' ? '全部' : `$${d}`}
              </button>
            ))}
          </div>

          {/* Product Quick Tap Matrix */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
            <h3 className="font-bold text-xs text-slate-700 flex items-center justify-between">
              <span>在店現貨刮刮樂（點擊整本/散張加至購物車）：</span>
              <span className="text-[11px] text-slate-400 font-normal">門市在庫即時動態</span>
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filteredProducts.map(prod => {
                const storeStock = selectedStore === 'HQ' 
                  ? prod.stockHQ 
                  : selectedStore === 'BRANCH_C'
                    ? (prod.stockBranchC || { books: 0, looseTickets: 0 })
                    : selectedStore === 'BRANCH_A' 
                      ? prod.stockBranchA 
                      : prod.stockBranchB;

                const hasStock = storeStock.books > 0 || storeStock.looseTickets > 0;

                return (
                  <div
                    key={prod.id}
                    className={`p-3.5 rounded-xl border transition flex flex-col justify-between ${
                      hasStock 
                        ? 'border-slate-200 bg-slate-50/50 hover:bg-white hover:border-blue-400 hover:shadow-2xs' 
                        : 'border-slate-200/60 bg-slate-100/60 opacity-75'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between">
                        <span className={`px-2.5 py-0.5 rounded-md font-mono font-black text-xs ${
                          prod.denomination === 2000 ? 'bg-rose-100 text-rose-800' :
                          prod.denomination === 1000 ? 'bg-purple-100 text-purple-800' :
                          prod.denomination === 500 ? 'bg-amber-100 text-amber-800' :
                          'bg-blue-100 text-blue-800'
                        }`}>
                          ${prod.denomination}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          期別 {prod.gameNo}
                        </span>
                      </div>

                      <div className="font-bold text-xs text-slate-900 mt-1.5 line-clamp-1">
                        {prod.name}
                      </div>

                      <div className="text-[11px] text-slate-500 mt-1.5 flex justify-between font-mono bg-white/80 p-1.5 rounded-lg border border-slate-100">
                        <span>未拆整本: <strong className={storeStock.books > 0 ? "text-blue-600 font-bold" : "text-slate-400"}>{storeStock.books} 本</strong></span>
                        <span>櫃台散張: <strong className="text-emerald-700 font-bold">{storeStock.looseTickets} 張</strong></span>
                      </div>
                    </div>

                    {/* Action buttons: Whole Book vs Single Ticket + Counter Book Open */}
                    <div className="mt-3 pt-2 border-t border-slate-200/80 space-y-1.5">
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleAddToCart(prod, 'whole_book', 1)}
                          disabled={storeStock.books <= 0}
                          className="flex-1 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-lg text-xs font-bold transition shadow-2xs active:scale-95 cursor-pointer whitespace-nowrap"
                        >
                          整本 (${prod.bookPrice.toLocaleString()})
                        </button>
                        <button
                          onClick={() => handleAddToCart(prod, 'single_ticket', 1)}
                          className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition shadow-2xs active:scale-95 cursor-pointer whitespace-nowrap"
                        >
                          單張 (${prod.denomination})
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleOpenBookAtCounter(prod)}
                        disabled={storeStock.books <= 0}
                        className="w-full py-1.5 px-2.5 bg-amber-50 hover:bg-amber-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:cursor-not-allowed text-amber-800 border border-amber-300 rounded-lg text-[11px] font-bold transition flex items-center justify-center gap-1.5 cursor-pointer"
                        title="從保險箱取出 1 本未拆封整本，登記拆封轉為櫃台可售散張"
                      >
                        <PackageOpen className="w-3.5 h-3.5 shrink-0" />
                        <span>拆本開賣 (-1本 → +{prod.ticketsPerBook}張散張)</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

        </div>

        {/* Right Column: POS Cart & Checkout Register (5 Cols) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 flex flex-col justify-between min-h-[520px]">
            
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
                <div className="flex items-center gap-2">
                  <ShoppingCart className="w-4 h-4 text-blue-600" />
                  <h3 className="font-bold text-sm text-slate-900">
                    {cartItems.length === 0 && instantSessionItems.length > 0
                      ? '本客即掃即銷・連刷累計明細'
                      : '收銀結帳明細'}
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono text-slate-500 tabular-nums">
                    {cartItems.length > 0
                      ? `共 ${cartItems.reduce((s, i) => s + i.qty, 0)} 張/本 (${cartItems.length} 項)`
                      : instantSessionItems.length > 0
                        ? `已連刷 ${instantSessionTicketsCount} 張/本 · 累計 $${instantSessionTotal.toLocaleString()}`
                        : '共 0 項'}
                  </span>
                  {cartItems.length > 0 && (
                    <button
                      onClick={() => handleClearCart(false)}
                      className="text-[11px] text-rose-600 hover:text-rose-700 font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      title="清空購物車 (快捷鍵 Esc)"
                    >
                      <span>清空</span>
                      <kbd className="px-1.5 py-0.2 bg-rose-50 text-rose-700 border border-rose-200 rounded text-[9px] font-mono">
                        Esc
                      </kbd>
                    </button>
                  )}
                  {cartItems.length === 0 && instantSessionItems.length > 0 && (
                    <button
                      type="button"
                      onClick={handleResetInstantSession}
                      className="px-2 py-0.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      title="歸零本客連刷累計金額，接待下一位顧客 (快捷鍵 Esc)"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>下一位顧客歸零</span>
                      <kbd className="px-1 py-0.2 bg-white text-blue-800 border border-blue-200 rounded text-[9px] font-mono">
                        Esc
                      </kbd>
                    </button>
                  )}
                </div>
              </div>

              {/* Cart List or Instant-Sell Consecutive Session List */}
              {cartItems.length === 0 && instantSessionItems.length === 0 ? (
                <div className="py-16 text-center text-slate-400 text-xs space-y-2">
                  <ShoppingCart className="w-8 h-8 mx-auto text-slate-300" />
                  <p>請直接連續掃描多張刮刮樂條碼，金額與張數將即時累加至小鍵盤與外接小螢幕。</p>
                </div>
              ) : cartItems.length === 0 && instantSessionItems.length > 0 ? (
                <div className="space-y-2">
                  <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs">
                    <span className="font-bold text-emerald-900">
                      ⚡ 已即時扣庫成交（外接小螢幕同步顯示本客累計）
                    </span>
                    <span className="font-mono font-black text-emerald-700 tabular-nums">
                      共 {instantSessionTicketsCount} 張/本 · NT$ {instantSessionTotal.toLocaleString()}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-52 overflow-y-auto pr-1">
                    {instantSessionItems.map((item, idx) => (
                      <div key={idx} className="py-2 flex items-center justify-between text-xs">
                        <div className="flex-1 min-w-0 pr-2">
                          <div className="font-bold text-slate-900 truncate">
                            [{item.gameNo}] {item.name}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono truncate mt-0.5">
                            {item.saleType === 'whole_book' ? '整本' : '散張'} · 單價 ${item.unitPrice.toLocaleString()}
                            {item.ticketSerials && item.ticketSerials.length > 0
                              ? ` · 券號: ${item.ticketSerials.join(', ')}`
                              : item.ticketSerial
                                ? ` · 券號: ${item.ticketSerial}`
                                : ''}
                          </div>
                        </div>
                        <span className="font-mono font-bold text-emerald-700 px-2 tabular-nums">
                          x{item.qty}
                        </span>
                        <div className="text-right font-mono font-black text-slate-900 min-w-[72px] tabular-nums">
                          ${item.totalAmount.toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto space-y-1 pr-1">
                  {cartItems.map((item, idx) => (
                    <div key={idx} className="py-2.5 flex items-center justify-between text-xs">
                      <div className="flex-1 min-w-0 pr-2">
                        <div className="font-bold text-slate-900 truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                          <span className={`px-1.5 py-0.2 rounded font-bold ${
                            item.saleType === 'whole_book' ? 'bg-blue-100 text-blue-800' : 'bg-emerald-100 text-emerald-800'
                          }`}>
                            {item.saleType === 'whole_book' ? '整本' : '散張'}
                          </span>
                          <span>單價: ${item.unitPrice.toLocaleString()}</span>
                          {item.ticketSerials && item.ticketSerials.length > 0 && (
                            <span className="font-mono text-slate-400 truncate max-w-[140px]">
                              ({item.ticketSerials.join(', ')})
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Qty Controls */}
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => handleUpdateQty(idx, -1)}
                          className="w-6 h-6 bg-slate-100 hover:bg-slate-200 rounded-md flex items-center justify-center text-slate-700 font-bold active:scale-95"
                        >
                          -
                        </button>
                        <span className="font-mono font-bold w-7 text-center text-slate-900 text-xs tabular-nums">
                          {item.qty}
                        </span>
                        <button
                          onClick={() => handleUpdateQty(idx, 1)}
                          className="w-6 h-6 bg-slate-100 hover:bg-slate-200 rounded-md flex items-center justify-center text-slate-700 font-bold active:scale-95"
                        >
                          +
                        </button>
                      </div>

                      {/* Total */}
                      <div className="text-right font-mono font-bold text-slate-900 ml-3 min-w-[70px] tabular-nums">
                        ${item.totalAmount.toLocaleString()}
                      </div>

                      <button
                        onClick={() => handleRemoveItem(idx)}
                        className="text-slate-300 hover:text-rose-600 p-1.5 ml-1 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payment Summary & Checkout Section */}
            <div className="border-t border-slate-200 pt-3 space-y-3 mt-4">
              
              {/* Payment Method - Cash Only (Non-cash methods hidden per user instruction) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                    <Coins className="w-3.5 h-3.5 text-emerald-600" />
                    付款方式
                  </label>
                  <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                    唯一指定：現金結帳
                  </span>
                </div>
                <div className="w-full py-2.5 px-3 bg-emerald-600 text-white rounded-xl font-bold text-xs flex items-center justify-center gap-2 shadow-xs select-none">
                  <Coins className="w-4 h-4 text-amber-300" />
                  <span>現金結帳 (CASH ONLY)</span>
                </div>
              </div>

              {/* 🏆 中獎彩券兌獎折抵 / 換購計算器 (Prize Redemption & Exchange Offset) */}
              <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-amber-900 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                    <span>中獎兌獎折抵 / 換購金額 (NT$)</span>
                  </label>
                  {prizeRedemptionAmount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPrizeRedemptionAmount(0);
                        setCashReceived('');
                      }}
                      className="text-[10px] font-bold text-rose-600 hover:underline cursor-pointer"
                    >
                      清除折抵 ($0)
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={prizeRedemptionAmount || ''}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value || 0));
                      setPrizeRedemptionAmount(val);
                      setCashReceived('');
                    }}
                    placeholder="輸入顧客中獎彩券兌獎金額 (如 500)..."
                    className="flex-1 px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg font-mono font-bold text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>

                <div className="flex flex-wrap gap-1">
                  {[100, 200, 300, 500, 1000, 2000].map(amt => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => {
                        const next = prizeRedemptionAmount + amt;
                        setPrizeRedemptionAmount(next);
                        setCashReceived('');
                      }}
                      className="px-2 py-1 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-md font-mono font-bold text-[10px] transition cursor-pointer"
                    >
                      +${amt.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>

              {/* 外接數字按鍵與找零計算器組件 (連刷多張彩券自動累加金額，並同步至外接客顯小螢幕) */}
              <div className="mt-2">
                <PosNumericKeypad
                  totalAmount={displaySubtotalAmount > 0 ? Math.max(0, displayNetCashDue) : (effectiveDisplayCompletedSale?.totalAmount || 0)}
                  cashReceived={cashReceived}
                  onChangeCashReceived={setCashReceived}
                  onConfirmCheckout={cartItems.length > 0 ? handleCheckout : handleResetInstantSession}
                  isCheckingOut={isCheckingOut}
                  disabled={cartItems.length === 0 && instantSessionItems.length === 0 && !effectiveDisplayCompletedSale}
                  matchedInboundLabel={lastMatchedInboundLabel || undefined}
                />
              </div>

              {/* Totals Box */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-1.5 text-xs font-mono">
                <div className="flex justify-between text-slate-600">
                  <span>新購彩券面額總計 (Face Value):</span>
                  <span className="font-black text-base text-slate-900 tabular-nums">NT$ {displaySubtotalAmount.toLocaleString()}</span>
                </div>
                {prizeRedemptionAmount > 0 && (
                  <div className="flex justify-between text-amber-700 font-bold">
                    <span>扣除：顧客中獎兌獎折抵:</span>
                    <span className="tabular-nums">- NT$ {prizeRedemptionAmount.toLocaleString()}</span>
                  </div>
                )}
                <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                  <span className="font-bold text-slate-800">
                    {displayNetCashDue >= 0 ? '應收顧客現金淨額:' : '應退還顧客中獎差額:'}
                  </span>
                  <span className={`font-black text-lg tabular-nums ${displayNetCashDue >= 0 ? 'text-blue-700' : 'text-rose-600'}`}>
                    {displayNetCashDue >= 0
                      ? `NT$ ${displayNetCashDue.toLocaleString()}`
                      : `退還 NT$ ${Math.abs(displayNetCashDue).toLocaleString()}`}
                  </span>
                </div>
                {canSeeProfit && (
                  <div className="flex justify-between text-emerald-600 text-[11px]">
                    <span>門市批購佣金預估收益:</span>
                    <span className="font-bold tabular-nums">+NT$ {cartEstimatedProfit.toLocaleString()}</span>
                  </div>
                )}
              </div>

              {/* Checkout Button */}
              <button
                onClick={handleCheckout}
                disabled={cartItems.length === 0 || isCheckingOut}
                className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition shadow-md flex items-center justify-center gap-2 active:scale-98 cursor-pointer"
                title="確認結帳 (快捷鍵 Enter)"
              >
                <CheckCircle className="w-5 h-5" />
                <span>{isCheckingOut ? '結帳扣庫中...' : '確認結帳 (即時扣庫並開立單據)'}</span>
                <kbd className="ml-1.5 px-2 py-0.5 bg-emerald-700 text-emerald-100 text-[10px] font-mono font-black rounded-md border border-emerald-500/50">
                  Enter
                </kbd>
              </button>

            </div>

          </div>

          {/* Last Sale Print Voucher */}
          {lastCompletedSale && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-2xs animate-fade-in">
              <div>
                <span className="font-bold text-emerald-950 text-sm">🎉 結帳成功！銷貨單號：{lastCompletedSale.saleNo}</span>
                <p className="text-[11px] text-emerald-700 font-mono mt-0.5">
                  發票號碼：{lastCompletedSale.invoiceNumber} | 門市：{lastCompletedSale.storeId} | 金額：NT$ {lastCompletedSale.totalAmount.toLocaleString()}
                </p>
              </div>
              <button
                onClick={() => onOpenInvoiceModal(lastCompletedSale)}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 shadow-2xs shrink-0 active:scale-95"
              >
                <Printer className="w-4 h-4" />
                <span>列印收據/發票</span>
              </button>
            </div>
          )}

        </div>

      </div>
      ) : posViewMode === 'sales_history' ? (
        /* 門市銷售單據與作廢自動回沖 (Paginated Sales History & Void Rollback View) */
        <div className="space-y-4 animate-fade-in">
          {/* Summary Stat Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
              <span className="text-xs text-slate-500 font-bold block">有效銷售營業額</span>
              <span className="text-xl font-black font-mono tabular-nums text-slate-900 mt-1 block">NT$ {todayTotalRevenue.toLocaleString()}</span>
              {canSeeProfit ? (
                <span className="text-[11px] text-emerald-600 font-medium mt-0.5 block tabular-nums">預估佣金: NT$ {todayEstimatedCommission.toLocaleString()}</span>
              ) : (
                <span className="text-[11px] text-slate-400 font-medium mt-0.5 block">店員權限（成本與毛利已隱藏）</span>
              )}
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
              <span className="text-xs text-slate-500 font-bold block">實收現金總計</span>
              <span className="text-xl font-black font-mono tabular-nums text-emerald-700 mt-1 block">NT$ {todayTotalCash.toLocaleString()}</span>
              <span className="text-[11px] text-slate-400 font-medium mt-0.5 block">找零支出: NT$ {todayTotalChange.toLocaleString()}</span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
              <span className="text-xs text-slate-500 font-bold block">作廢紅字沖銷總額</span>
              <span className="text-xl font-black font-mono tabular-nums text-rose-600 mt-1 block">NT$ {todayVoidedAmount.toLocaleString()}</span>
              <span className="text-[11px] text-rose-600 font-medium mt-0.5 block">已作廢回沖: {voidedStoreSales.length} 筆</span>
            </div>
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
              <span className="text-xs text-slate-500 font-bold block">有效 / 總單據數</span>
              <span className="text-xl font-black font-mono tabular-nums text-blue-600 mt-1 block">
                {activeStoreSales.length} <span className="text-xs text-slate-400 font-normal">/ {storeFilteredSales.length} 筆</span>
              </span>
              <span className="text-[11px] text-blue-600 font-medium mt-0.5 block">分頁載入防卡頓</span>
            </div>
          </div>

          {/* Search & Pagination Filter Bar */}
          <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="搜尋銷貨單號、發票、彩券名稱..."
                  className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:border-blue-500"
                />
              </div>

              <input
                type="date"
                value={historyDateFilter}
                onChange={(e) => setHistoryDateFilter(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono text-slate-700 focus:outline-none focus:border-blue-500"
              />

              <div className="flex bg-slate-100 p-0.5 rounded-xl border border-slate-200 text-xs font-bold">
                {([
                  { id: 'ALL', label: '全部狀態' },
                  { id: 'completed', label: '有效結帳' },
                  { id: 'voided', label: '已作廢回沖' }
                ] as const).map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setHistoryStatusFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg transition cursor-pointer whitespace-nowrap ${
                      historyStatusFilter === tab.id
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
              <span>目前顯示 {paginatedSales.length} / {filteredSales.length} 筆</span>
              {canManageStoreSales && (
                <button
                  type="button"
                  onClick={() => {
                    setResetRestoreInventory(false);
                    setResetSalesReasonInput('正式上線前清除測試銷售紀錄與歸零累計營收');
                    setResetSalesErrorMsg(null);
                    setIsResetSalesModalOpen(true);
                  }}
                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 rounded-xl text-xs font-sans font-bold transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  title="將本店累計銷售金額歸零並解除測試彩券之已售出鎖定"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>累計歸零 / 測試清帳</span>
                </button>
              )}
              <button
                onClick={() => setPosViewMode('pos_sell')}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-sans font-bold transition flex items-center gap-1.5 cursor-pointer shadow-xs whitespace-nowrap"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>返回 POS</span>
              </button>
            </div>
          </div>

          {/* Sales List Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            {paginatedSales.length === 0 ? (
              <div className="p-12 text-center text-slate-400 space-y-3">
                <Receipt className="w-12 h-12 mx-auto text-slate-300" />
                <p className="text-sm font-bold text-slate-600">無符合篩選條件的銷售單據</p>
                <p className="text-xs text-slate-400">可清除篩選條件或返回 POS 開立新單據。</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase font-mono text-[11px] border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-4">單號 / 狀態</th>
                      <th className="py-3 px-4">時間 / 門市</th>
                      <th className="py-3 px-4">收銀員</th>
                      <th className="py-3 px-4">購買彩券明細</th>
                      <th className="py-3 px-4 text-right">銷售總額</th>
                      <th className="py-3 px-4 text-right">實收 / 找零</th>
                      <th className="py-3 px-4 text-center">單據操作 (重印 / 作廢回沖)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {paginatedSales.map((sale) => {
                      const isVoided = sale.status === 'voided';
                      return (
                        <tr key={sale.id} className={`transition ${isVoided ? 'bg-rose-50/40 opacity-80' : 'hover:bg-slate-50/80'}`}>
                          <td className="py-3 px-4">
                            <div className={`font-bold ${isVoided ? 'line-through text-rose-700' : 'text-slate-900'}`}>
                              {sale.saleNo}
                            </div>
                            <div className="flex items-center gap-1.5 mt-1">
                              {isVoided ? (
                                <span className="px-1.5 py-0.5 bg-rose-100 text-rose-800 border border-rose-300 rounded text-[10px] font-bold">
                                  已作廢回沖
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-bold">
                                  有效結帳
                                </span>
                              )}
                              <span className="text-[10px] text-blue-600">{sale.invoiceNumber}</span>
                            </div>
                            {isVoided && sale.voidReason && (
                              <div className="text-[10px] text-rose-600 font-sans mt-1">
                                原因：{sale.voidReason} ({sale.voidedBy || '主管'})
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="text-slate-700">{formatTaipeiDateTime(sale.saleDate, false)}</div>
                            <div className="text-[11px] text-slate-500">
                              {sale.storeId === 'HQ' ? '總店' : sale.storeId === 'BRANCH_C' ? '彰化店' : sale.storeId === 'BRANCH_A' ? '朝富店' : '溪南店'}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-sans text-slate-700">
                            {sale.cashier || '門市收銀員'}
                          </td>
                          <td className="py-3 px-4 font-sans max-w-xs">
                            <div className="space-y-1">
                              {(Array.isArray(sale.items) ? sale.items : []).map((item, idx) => (
                                <div key={idx} className="text-[11px] flex items-center justify-between gap-2 bg-slate-50 px-2 py-0.5 rounded border border-slate-200/60">
                                  <span className="font-medium text-slate-800 truncate">
                                    [{item?.saleType === 'whole_book' ? '整本' : '散張'}] {item?.name || '商品'}
                                  </span>
                                  <span className="text-slate-600 shrink-0 font-mono">x{item?.qty ?? 0} (${Number(item?.totalAmount || 0).toLocaleString()})</span>
                                </div>
                              ))}
                            </div>
                          </td>
                          <td className={`py-3 px-4 text-right font-black text-sm tabular-nums ${isVoided ? 'line-through text-rose-600' : 'text-slate-900'}`}>
                            <div>NT$ {Number(sale.totalAmount || 0).toLocaleString()}</div>
                            {sale.originalTotalAmount !== undefined && sale.originalTotalAmount !== sale.totalAmount && (
                              <div className="text-[10px] font-sans font-normal text-amber-700 mt-0.5">
                                原 NT$ {Number(sale.originalTotalAmount || 0).toLocaleString()} · 已改帳
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right text-xs tabular-nums">
                            <div className="font-bold text-emerald-700">收: ${Number(sale.cashReceived ?? sale.totalAmount ?? 0).toLocaleString()}</div>
                            <div className="text-[11px] text-slate-500">找: ${Number(sale.changeAmount ?? 0).toLocaleString()}</div>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => onOpenInvoiceModal(sale)}
                                className="px-2.5 py-1.5 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-700 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer border border-slate-200 whitespace-nowrap"
                                title="列印發票/收據"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>重印</span>
                              </button>
                              {!isVoided && canManageStoreSales && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditAmountTargetSale(sale);
                                    setEditAmountInput(String(sale.totalAmount));
                                    setEditCashReceivedInput(String(sale.cashReceived ?? sale.totalAmount));
                                    setEditAmountReasonInput('現場帳務核對調整銷售金額');
                                    setEditAmountErrorMsg(null);
                                  }}
                                  className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-600 hover:text-white text-blue-700 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer border border-blue-200 whitespace-nowrap"
                                  title="修改此筆銷售單金額與累計零售營收"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span>修改金額</span>
                                </button>
                              )}
                              {!isVoided && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setVoidTargetSale(sale);
                                    setVoidReasonInput('刷錯彩券條碼 / 顧客現場退換');
                                    setVoidManagerCardInput('');
                                    setVoidManagerUserInput('');
                                    setVoidManagerPassInput('');
                                    setVoidErrorMsg(null);
                                  }}
                                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-600 hover:text-white text-rose-700 rounded-lg text-[11px] font-bold transition flex items-center gap-1 cursor-pointer border border-rose-200 whitespace-nowrap"
                                  title="作廢此銷售單並自動將彩券數量回沖至門市庫存"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  <span>作廢回沖</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Load More Pagination Bar */}
            {filteredSales.length > historyLimit && (
              <div className="p-3.5 bg-slate-50 border-t border-slate-200 text-center">
                <button
                  type="button"
                  onClick={() => setHistoryLimit(prev => prev + 50)}
                  className="px-5 py-2 bg-white hover:bg-blue-50 text-blue-600 border border-blue-200 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
                >
                  <ChevronDown className="w-4 h-4" />
                  <span>載入更多歷史銷售單據 (+50 筆，尚有 {filteredSales.length - historyLimit} 筆)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* 門市每日交班現金對帳與日結報表 (Shift Handover & Cash Reconciliation View) */
        <div className="space-y-4 animate-fade-in">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left 5 cols: Shift Handover Form & Real-Time Cash Drawer Calculator */}
            <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <ClipboardCheck className="w-5 h-5 text-amber-600" />
                  <div>
                    <h3 className="font-bold text-sm text-slate-900">門市每日交班現金對帳與日結簽核</h3>
                    <p className="text-[11px] text-slate-500">自動彙算當日收銀、作廢回沖、開本數與錢櫃應有現金</p>
                  </div>
                </div>
                <input
                  type="date"
                  value={shiftDate}
                  onChange={(e) => setShiftDate(e.target.value)}
                  className="px-2.5 py-1 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>

              {shiftPreview && (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 min-w-0">
                      <label className="text-[11px] text-slate-500 font-bold block mb-1">1. 期初零用金</label>
                      <input
                        type="number"
                        min={0}
                        value={openingCashInput}
                        onChange={(e) => {
                          actualCashManuallyEditedRef.current = false;
                          setOpeningCashInput(Math.max(0, Number(e.target.value || 0)));
                        }}
                        className="w-full min-w-0 px-2 py-1.5 bg-white border border-slate-300 rounded-lg font-mono font-bold text-sm text-slate-900 tabular-nums"
                      />
                    </div>
                    <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                      <span className="text-[11px] text-emerald-800 font-bold block mb-1">2. 現金銷貨 ({shiftPreview.activeSalesCount}筆)</span>
                      <span className="font-mono font-black text-base text-emerald-700 tabular-nums">
                        + NT$ {shiftPreview.cashSalesTotal.toLocaleString()}
                      </span>
                      {shiftPreview.voidedCount > 0 && (
                        <span className="block text-[10px] text-rose-600 font-mono mt-0.5">
                          已扣作廢 {shiftPreview.voidedCount} 筆 (-${shiftPreview.voidedTotal.toLocaleString()})
                        </span>
                      )}
                    </div>
                    <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200">
                      <label className="text-[11px] text-amber-900 font-bold block mb-1">3. 櫃台兌獎墊付總額</label>
                      <div className="font-mono font-black text-sm text-amber-800 tabular-nums">
                        - NT$ {(shiftPreview.totalPrizeRedemptionPayout || 0).toLocaleString()}
                      </div>
                      <input
                        type="number"
                        min={0}
                        step={100}
                        value={additionalRedemptionPayoutInput || ''}
                        onChange={(e) => {
                          actualCashManuallyEditedRef.current = false;
                          setAdditionalRedemptionPayoutInput(Math.max(0, Number(e.target.value || 0)));
                        }}
                        placeholder="額外純兌獎現金墊付..."
                        className="mt-1 w-full px-2 py-1 bg-white border border-amber-300 rounded text-[11px] font-mono text-slate-900"
                        title="除 POS 換購折抵外，當日直接由錢櫃墊付給顧客之純兌獎現金總額"
                      />
                    </div>
                  </div>

                  {/* Expected vs Actual Counted Cash */}
                  <div className="p-3.5 rounded-xl bg-blue-50/60 border border-blue-200 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-700">4. 應有錢櫃現金 (期初 + 現金銷貨 - 兌獎墊付)：</span>
                      <span className="font-mono font-black text-base text-blue-700 tabular-nums">
                        NT$ {shiftPreview.expectedDrawerCash.toLocaleString()}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-bold text-slate-800">5. 打烊/交班實點錢櫃現金：</label>
                        <button
                          type="button"
                          onClick={() => {
                            actualCashManuallyEditedRef.current = false;
                            setActualCashInput(shiftPreview.expectedDrawerCash);
                          }}
                          className="text-[11px] text-blue-600 hover:underline font-bold cursor-pointer"
                        >
                          帶入應有金額 (${shiftPreview.expectedDrawerCash.toLocaleString()})
                        </button>
                      </div>
                      <input
                        type="number"
                        value={actualCashInput}
                        onChange={(e) => {
                          actualCashManuallyEditedRef.current = e.target.value !== '';
                          setActualCashInput(e.target.value === '' ? '' : Number(e.target.value));
                        }}
                        placeholder="請輸入實點現金金額"
                        className="w-full px-3 py-2 bg-white border border-blue-300 rounded-xl font-mono font-black text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>

                    {(() => {
                      const counted = actualCashInput === '' ? shiftPreview.expectedDrawerCash : Number(actualCashInput);
                      const diff = counted - shiftPreview.expectedDrawerCash;
                      return (
                        <div className={`p-2.5 rounded-lg border flex items-center justify-between font-mono ${
                          diff === 0
                            ? 'bg-emerald-100/80 border-emerald-300 text-emerald-900'
                            : diff > 0
                              ? 'bg-amber-100/80 border-amber-300 text-amber-900'
                              : 'bg-rose-100/80 border-rose-300 text-rose-900'
                        }`}>
                          <span className="font-bold text-xs">現金溢短差額核算：</span>
                          <span className="font-black text-sm">
                            {diff === 0 ? '✅ 帳實完全相符 ($0)' : diff > 0 ? `⚠️ 現金溢收 +NT$ ${diff.toLocaleString()}` : `🚨 現金短少 -NT$ ${Math.abs(diff).toLocaleString()}`}
                          </span>
                        </div>
                      );
                    })()}
                  </div>

                  {/* On-hand Scratch Inventory Summary */}
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-3 gap-2 text-center font-mono">
                    <div>
                      <span className="text-[10px] text-slate-500 block font-sans">今日拆本開賣</span>
                      <span className="font-black text-sm text-amber-700">{shiftPreview.openedBooksToday} 本</span>
                    </div>
                    <div className="border-x border-slate-200">
                      <span className="text-[10px] text-slate-500 block font-sans">在席未拆整本</span>
                      <span className="font-black text-sm text-blue-700">{shiftPreview.totalBooksOnHand} 本</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 block font-sans">在席櫃台散張</span>
                      <span className="font-black text-sm text-emerald-700">{shiftPreview.totalLooseTicketsOnHand} 張</span>
                    </div>
                  </div>

                  {/* 剩餘庫存清單：供下一班或進貨人員逐款核對 */}
                  <details className="rounded-xl border border-slate-200 bg-white">
                    <summary className="p-3 text-xs font-bold text-slate-800 cursor-pointer">
                      剩餘庫存清單（{(shiftPreview.stockList || []).length} 款）
                    </summary>
                    <div className="max-h-64 overflow-y-auto border-t border-slate-100">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-[11px] text-slate-500 bg-slate-50">
                            <th className="p-2 text-left">期別／品名</th>
                            <th className="p-2 text-right">面額</th>
                            <th className="p-2 text-right">整本</th>
                            <th className="p-2 text-right">散張</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {(shiftPreview.stockList || []).map((s: any) => (
                            <tr key={s.productId}>
                              <td className="p-2">{s.gameNo} {s.name}</td>
                              <td className="p-2 text-right font-mono">${s.denomination}</td>
                              <td className="p-2 text-right font-mono">{s.books}</td>
                              <td className="p-2 text-right font-mono">{s.looseTickets}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>

                  {/* 區間張號自動檢查與首尾張號盤點稽核區塊 */}
                  <div className="p-3.5 rounded-xl bg-slate-900 text-white space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-bold text-xs text-amber-300 block">盤點「區間張號自動檢查」與首尾張號防弊稽核</span>
                        <span className="text-[11px] text-slate-300">掃描檯面彩券起訖區間或剩餘首尾張，自動比對系統庫存；不符時強制阻擋、列出缺失區間並要求管理員簽核密碼</span>
                      </div>
                      {boundaryScans.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setBoundaryScans([]);
                            setStocktakeAuditPreview(null);
                            setShiftAdminPasswordInput('');
                          }}
                          className="text-[11px] text-rose-300 hover:underline font-bold cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          清空盤點 ({boundaryScans.length})
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setBoundaryTypeInput('RANGE')}
                        className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer whitespace-nowrap ${
                          boundaryTypeInput === 'RANGE'
                            ? 'bg-blue-500 text-white'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        區間張號自動檢查：起始 ～ 結束
                      </button>
                      <button
                        type="button"
                        onClick={() => setBoundaryTypeInput('FIRST_REMAINING')}
                        className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer whitespace-nowrap ${
                          boundaryTypeInput === 'FIRST_REMAINING'
                            ? 'bg-emerald-500 text-slate-950'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        順向撕票：掃剩餘第一張
                      </button>
                      <button
                        type="button"
                        onClick={() => setBoundaryTypeInput('LAST_REMAINING')}
                        className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer whitespace-nowrap ${
                          boundaryTypeInput === 'LAST_REMAINING'
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        逆向撕票：掃剩餘最後一張
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input
                        type="text"
                        inputMode="text"
                        value={boundaryScanInput}
                        onChange={(e) => setBoundaryScanInput(normalizeImeBarcodeInput(e.target.value))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && boundaryScanInput.trim() && boundaryTypeInput !== 'RANGE') {
                            e.preventDefault();
                            handleAddBoundaryScan();
                          }
                        }}
                        placeholder={boundaryTypeInput === 'RANGE' ? '起始張號條碼 (如 123456-016)' : '掃描檯面剩餘首/尾張條碼 (如 123456-016)'}
                        className={`${boundaryTypeInput === 'RANGE' ? 'sm:col-span-5' : 'sm:col-span-9'} bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-amber-400`}
                      />
                      {boundaryTypeInput === 'RANGE' && (
                        <input
                          type="text"
                          inputMode="text"
                          value={boundaryEndScanInput}
                          onChange={(e) => setBoundaryEndScanInput(normalizeImeBarcodeInput(e.target.value))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && boundaryScanInput.trim()) {
                              e.preventDefault();
                              handleAddBoundaryScan();
                            }
                          }}
                          placeholder="結束張號條碼 (如 123456-100，可留空至本尾)"
                          className="sm:col-span-4 bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-amber-400"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleAddBoundaryScan()}
                        className="sm:col-span-3 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-lg text-xs cursor-pointer whitespace-nowrap"
                      >
                        執行區間檢查
                      </button>
                    </div>

                    {stocktakeAuditPreview && (
                      <div className="space-y-2 pt-1">
                        <div className="grid grid-cols-3 gap-2 p-2 rounded-lg bg-slate-800 text-center font-mono text-[11px] tabular-nums">
                          <div>
                            <span className="text-slate-400 block font-sans text-[10px]">推算應售張數</span>
                            <span className="font-bold text-white">{stocktakeAuditPreview.totalExpectedSoldTickets} 張</span>
                          </div>
                          <div>
                            <span className="text-slate-400 block font-sans text-[10px]">推算應收總額</span>
                            <span className="font-bold text-emerald-300">${stocktakeAuditPreview.totalExpectedSalesAmount.toLocaleString()}</span>
                          </div>
                          <div>
                            <span className="text-slate-400 block font-sans text-[10px]">區間缺失金額</span>
                            <span className={`font-bold ${stocktakeAuditPreview.hasAnyAnomaly ? 'text-rose-400' : 'text-emerald-400'}`}>
                              {stocktakeAuditPreview.hasAnyAnomaly ? `-$${stocktakeAuditPreview.totalShortageAmount.toLocaleString()}` : '$0 相符'}
                            </span>
                          </div>
                        </div>

                        <div className="space-y-1.5 max-h-44 overflow-y-auto">
                          {stocktakeAuditPreview.items.map((b, bIdx) => (
                            <div
                              key={bIdx}
                              className={`p-2 rounded-lg border text-[11px] ${
                                b.hasAnomaly
                                  ? 'bg-rose-950/90 border-rose-500 text-rose-100'
                                  : 'bg-slate-800/90 border-slate-700 text-slate-200'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-bold">
                                  [{b.bookSerial}] {b.productName} (${b.denomination})
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveBoundaryScan(bIdx)}
                                  className="text-slate-400 hover:text-white cursor-pointer"
                                  title="移除此本盤點"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="font-mono text-[10px] mt-0.5 text-slate-300 tabular-nums">
                                上班起點 #{String(b.previousStartTicketNo).padStart(3, '0')} → 目前掃描 {b.scannedTicketCode} · 應售 {b.expectedSoldCount} 張 (${b.expectedSalesAmount.toLocaleString()}) / 系統已入帳 {b.systemRecordedSoldCount} 張
                              </div>
                              {b.hasAnomaly && (
                                <div className="mt-1 p-1.5 rounded bg-red-700 text-white font-mono text-[10px]">
                                  強制阻擋警示：缺失 {b.shortageTicketsCount} 張（短少 NT$ {b.shortageAmount.toLocaleString()}）· 缺失彩券區間：{b.missingRanges.join('、')}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {/* 盤點結果與系統庫存不符時：強制阻擋並要求管理員輸入簽核密碼 */}
                        {stocktakeAuditPreview.hasAnyAnomaly && (
                          <div className="p-3 rounded-xl bg-red-950 border border-red-500 space-y-2 text-xs">
                            <div className="flex items-start gap-2 text-red-200">
                              <Lock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                              <div>
                                <div className="font-black text-red-200">
                                  強制阻擋：盤點結果與系統庫存不符，必須輸入管理員簽核密碼
                                </div>
                                <div className="text-[11px] font-mono text-amber-200 mt-0.5">
                                  缺失彩券區間：{stocktakeAuditPreview.items.filter(i => i.hasAnomaly).flatMap(i => i.missingRanges).join('、')}
                                </div>
                              </div>
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-red-100 mb-1">
                                管理員簽核密碼（總店管理員或該店店長密碼，必填方可放行）：
                              </label>
                              <input
                                type="password"
                                value={shiftAdminPasswordInput}
                                onChange={(e) => setShiftAdminPasswordInput(e.target.value)}
                                placeholder="請輸入管理員簽核密碼..."
                                className="w-full px-3 py-2 bg-slate-950 text-white border border-red-400 rounded-lg text-xs font-mono focus:outline-none focus:border-amber-300"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 block mb-1">
                      交班備註 / 差異異常原因說明 {(() => {
                        const counted = actualCashInput === '' ? shiftPreview.expectedDrawerCash : Number(actualCashInput);
                        return Math.abs(counted - shiftPreview.expectedDrawerCash) > 100 || stocktakeAuditPreview?.hasAnyAnomaly ? '(差異超限必填)' : '(選填)';
                      })()}
                    </label>
                    <input
                      type="text"
                      value={shiftNotesInput}
                      onChange={(e) => setShiftNotesInput(e.target.value)}
                      placeholder="若現金溢短超過 $100 或有跳號短少，請務必填寫異常原因說明..."
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={isSubmittingShift || (Boolean(stocktakeAuditPreview?.hasAnyAnomaly) && !shiftAdminPasswordInput.trim())}
                    onClick={handleCreateShiftHandover}
                    className="w-full py-3 bg-amber-600 hover:bg-amber-500 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold rounded-xl text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ClipboardCheck className="w-4 h-4" />
                    <span>
                      {isSubmittingShift
                        ? '簽核存檔中...'
                        : stocktakeAuditPreview?.hasAnyAnomaly && !shiftAdminPasswordInput.trim()
                          ? '盤點區間不符已鎖定（請輸入管理員簽核密碼）'
                          : '確認簽核交班日結單 (寫入雲端與稽核日誌)'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* Right 7 cols: Historical Shift Handover Reports Table */}
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col">
              <div className="p-4 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-600" />
                  <h3 className="font-bold text-sm text-slate-900">門市歷史交班日結對帳表</h3>
                </div>
                <span className="text-xs font-mono text-slate-500">共 {shiftHandoverList.length} 份簽核紀錄</span>
              </div>

              <div className="overflow-x-auto flex-1">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase font-mono text-[11px] border-b border-slate-200">
                    <tr>
                      <th className="py-3 px-3.5">交班單號 / 日期</th>
                      <th className="py-3 px-3.5">門市 / 收銀員</th>
                      <th className="py-3 px-3.5 text-right">應有錢櫃現金</th>
                      <th className="py-3 px-3.5 text-right">實點現金 / 溢短</th>
                      <th className="py-3 px-3.5 text-center">在席整本 / 散張</th>
                      <th className="py-3 px-3.5">對帳狀態與備註</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {shiftHandoverList.map(rep => (
                      <tr key={rep.id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-3.5">
                          <div className="font-bold text-slate-900">{rep.shiftNo}</div>
                          <div className="text-[11px] text-slate-500">{rep.shiftDate}</div>
                        </td>
                        <td className="py-3 px-3.5 font-sans">
                          <div className="font-bold text-slate-800">{rep.storeName}</div>
                          <div className="text-[11px] text-slate-500">{rep.cashierName}</div>
                        </td>
                        <td className="py-3 px-3.5 text-right tabular-nums">
                          <div className="font-bold text-slate-900">${rep.expectedDrawerCash.toLocaleString()}</div>
                          <div className="text-[10px] text-slate-500">銷貨: +${rep.cashSalesTotal.toLocaleString()}</div>
                        </td>
                        <td className="py-3 px-3.5 text-right tabular-nums">
                          <div className="font-bold text-blue-700">${rep.actualCountedCash.toLocaleString()}</div>
                          <div className={`text-[10px] font-bold ${
                            rep.cashVariance === 0 ? 'text-emerald-600' : rep.cashVariance > 0 ? 'text-amber-600' : 'text-rose-600'
                          }`}>
                            差額: {rep.cashVariance > 0 ? '+' : ''}{rep.cashVariance.toLocaleString()}
                          </div>
                        </td>
                        <td className="py-3 px-3.5 text-center">
                          <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded font-bold">{rep.totalBooksOnHand}本</span>{' '}
                          <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded font-bold">{rep.totalLooseTicketsOnHand}張</span>
                        </td>
                        <td className="py-3 px-3.5 font-sans">
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold mb-0.5 ${
                            rep.status === 'matched'
                              ? 'bg-emerald-100 text-emerald-800'
                              : rep.status === 'over'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-800'
                          }`}>
                            {rep.status === 'matched' ? '帳實相符' : rep.status === 'over' ? '現金溢收' : '現金短少'}
                          </span>
                          {rep.missingRanges && rep.missingRanges.length > 0 && (
                            <div className="text-[10px] font-mono text-rose-600 font-bold">
                              缺失區間: {rep.missingRanges.join('、')}
                            </div>
                          )}
                          {rep.authorizedManager && (
                            <div className="text-[10px] text-slate-600">
                              管理員簽核: {rep.authorizedManager}
                            </div>
                          )}
                          <div className="text-[11px] text-slate-500 line-clamp-1">{rep.notes}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sale Void & Rollback Confirmation Modal */}
      {voidTargetSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">確認作廢銷售單並自動回沖庫存</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  單號 <strong className="font-mono text-slate-800">{voidTargetSale.saleNo}</strong>（金額 NT$ {voidTargetSale.totalAmount.toLocaleString()}）作廢後，原售出之整本/散張數量將自動加回門市庫存，並產生紅字沖銷流水帳。
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">作廢原因說明 (必填，列入 5 年稽核日誌)</label>
              <div className="flex flex-wrap gap-1.5">
                {['刷錯彩券條碼 / 顧客現場退換', '收銀員誤刷重複結帳', '顧客改買整本重開單'].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setVoidReasonInput(preset)}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-medium cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={voidReasonInput}
                onChange={(e) => setVoidReasonInput(e.target.value)}
                placeholder="請輸入作廢原因..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-rose-500"
              />
            </div>

            {/* 店長/主管雙重授權區塊 (僅一般店員必須刷店長權限卡或輸入店長帳密；店長與總店管理員可直接作廢) */}
            {!canManageStoreSales && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <Lock className="w-3.5 h-3.5 text-amber-700" />
                  <span>店長／主管雙重授權驗證（一般店員禁止自行作廢）</span>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-800 mb-1">方式一：刷入主管授權卡條碼</label>
                  <input
                    type="password"
                    value={voidManagerCardInput}
                    onChange={(e) => setVoidManagerCardInput(normalizeImeBarcodeInput(e.target.value))}
                    placeholder="刷入主管權限卡 (如 MGR-CARD-8888)"
                    className="w-full px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-mono focus:outline-none focus:border-amber-600"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 border-t border-amber-200/70">
                  <div>
                    <label className="block text-[11px] font-bold text-amber-800 mb-1">方式二：店長帳號</label>
                    <input
                      type="text"
                      value={voidManagerUserInput}
                      onChange={(e) => setVoidManagerUserInput(e.target.value)}
                      placeholder="例如 admin"
                      className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-amber-800 mb-1">店長授權密碼</label>
                    <input
                      type="password"
                      value={voidManagerPassInput}
                      onChange={(e) => setVoidManagerPassInput(e.target.value)}
                      placeholder="輸入主管密碼"
                      className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-mono"
                    />
                  </div>
                </div>
              </div>
            )}

            {voidErrorMsg && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-xs font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{voidErrorMsg}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setVoidTargetSale(null);
                  setVoidErrorMsg(null);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isVoidingSale}
                onClick={handleConfirmVoidSale}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold shadow-sm cursor-pointer flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isVoidingSale ? '回沖處理中...' : '確認作廢並回沖庫存'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Sale Amount Modal (修改單筆銷售金額與累計零售營收) */}
      {editAmountTargetSale && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
                <Pencil className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">修改銷售單金額（同步更新累計營收）</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  單號 <strong className="font-mono text-slate-800">{editAmountTargetSale.saleNo}</strong> · 原金額{' '}
                  <strong className="font-mono text-slate-900">NT$ {editAmountTargetSale.totalAmount.toLocaleString()}</strong>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">修正後銷售金額 (NT$)</label>
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={editAmountInput}
                  onChange={(e) => {
                    setEditAmountInput(e.target.value);
                    setEditCashReceivedInput(e.target.value);
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono font-black text-sm text-slate-900 focus:outline-none focus:border-blue-500 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">修正後實收現金 (NT$)</label>
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={editCashReceivedInput}
                  onChange={(e) => setEditCashReceivedInput(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono font-bold text-sm text-slate-900 focus:outline-none focus:border-blue-500 tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">改帳原因說明 (必填，寫入稽核日誌)</label>
              <div className="flex flex-wrap gap-1.5">
                {['現場帳務核對調整銷售金額', '測試金額修正歸零', '收銀優惠／換購差額修正'].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setEditAmountReasonInput(preset)}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-medium cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={editAmountReasonInput}
                onChange={(e) => setEditAmountReasonInput(e.target.value)}
                placeholder="請輸入修改金額原因..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-blue-500"
              />
            </div>

            {editAmountErrorMsg && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-xs font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{editAmountErrorMsg}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setEditAmountTargetSale(null);
                  setEditAmountErrorMsg(null);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isSavingSaleAmount}
                onClick={handleConfirmEditSaleAmount}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold shadow-sm cursor-pointer flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                <span>{isSavingSaleAmount ? '更新中...' : '確認修改銷售金額'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Go-Live Store Sales Reset Modal (測試清帳：歸零累計零售營收與解除已售鎖定) */}
      {isResetSalesModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">累計銷售金額歸零／測試上線清帳</h3>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  將目前門市有效銷售（共 <strong className="font-mono text-slate-900">{activeStoreSales.length} 筆 · NT$ {todayTotalRevenue.toLocaleString()}</strong>）沖銷歸零為 <strong className="font-mono text-emerald-700">NT$ 0</strong>，並同步解除測試期間刷過之彩券「已售出 (SOLD)」鎖定，讓彩券可重新正常進貨與刷銷上線。
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="radio"
                  name="resetInventoryOption"
                  checked={!resetRestoreInventory}
                  onChange={() => setResetRestoreInventory(false)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-slate-900">僅歸零累計銷售金額並解除「已售出」鎖定（維持目前庫存數）</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">適合目前庫存已正確（例如 0 本 0 張）但要把測試累計營收清為 NT$ 0 的情境。</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="radio"
                  name="resetInventoryOption"
                  checked={resetRestoreInventory}
                  onChange={() => setResetRestoreInventory(true)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-slate-900">歸零累計銷售、解除已售鎖定，並將已售張數加回門市庫存</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">適合剛進貨後測試刷銷、需要把扣掉的彩券庫存一併回補的情境。</div>
                </div>
              </label>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">清帳原因說明</label>
              <input
                type="text"
                value={resetSalesReasonInput}
                onChange={(e) => setResetSalesReasonInput(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-rose-500"
              />
            </div>

            {resetSalesErrorMsg && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-700 text-xs font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{resetSalesErrorMsg}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setIsResetSalesModalOpen(false);
                  setResetSalesErrorMsg(null);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isResettingStoreSales}
                onClick={handleConfirmResetStoreSales}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold shadow-sm cursor-pointer flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isResettingStoreSales ? '歸零清帳中...' : '確認歸零累計營收並解鎖彩券'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Camera Barcode Scanner Modal */}
      <CameraScannerModal
        isOpen={isCameraModalOpen}
        onClose={() => setIsCameraModalOpen(false)}
        onScanSuccess={(code) => handleBarcodeScan(code)}
        title="POS 櫃台相機條碼掃描"
        subtitle="支援相機鏡頭對準彩券 1D/2D 條碼或 QR 碼自動感應加入購物車"
        defaultAction="POS"
        products={products}
      />

      {/* Floating Keyboard Shortcut Active Notification */}
      {shortcutFeedback && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900/95 text-white px-4 py-2.5 rounded-2xl shadow-xl border border-slate-700 flex items-center gap-2 text-xs font-mono font-bold animate-in fade-in slide-in-from-bottom-2">
          <Zap className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{shortcutFeedback}</span>
        </div>
      )}

    </div>
  );
};

// 獨立小元件：只有它會因量測結果重畫，不拖慢整個收銀畫面
export const ScanLatencyBadge: React.FC = () => {
  const [, setTick] = useState(0);
  useEffect(() => subscribeScanLatency(() => setTick(t => t + 1)), []);

  const stats = summarizeScanLatency(getScanLatencySamples());
  if (!stats) {
    return (
      <div className="text-[11px] text-slate-400 font-mono" data-testid="scan-latency-badge">
        ⏱️ 掃描反應時間：掃一張彩券即顯示（目標 ≤ {SCAN_LATENCY_TARGET_MS} ms）
      </div>
    );
  }

  const lastOk = stats.last.ms <= SCAN_LATENCY_TARGET_MS;
  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums px-2.5 py-1.5 rounded-lg border ${
        lastOk ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10' : 'border-red-500/50 text-red-300 bg-red-500/10'
      }`}
      data-testid="scan-latency-badge"
      title="從掃描器最後一個按鍵（Enter 或最後一碼）到收銀畫面更新完成的時間"
    >
      <span className="font-bold">
        ⏱️ 掃描反應 {stats.last.ms} ms {lastOk ? '✅' : '❌'}
      </span>
      <span>{stats.last.withEnter ? 'Enter 結尾' : '無 Enter（系統需等 140 ms）'}</span>
      <span className="text-slate-400">
        近 {stats.count} 次：中位 {stats.median} ms／最慢 {stats.max} ms／超過 {SCAN_LATENCY_TARGET_MS} ms {stats.overTarget} 次
      </span>
      {stats.last.avgCharMs !== undefined && stats.last.avgCharMs > SLOW_SCANNER_CHAR_MS && (
        <span className="text-amber-300" data-testid="slow-scanner-warning">
          輸入過慢：{((stats.last.transferMs || 0) / 1000).toFixed(1)} 秒（每字約 {stats.last.avgCharMs} ms）。若是用掃描器，請檢查接線並縮短掃描器的「字元間隔」
        </span>
      )}
      {stats.noEnterCount > 0 && (
        <span className="text-amber-300">請將掃描器設定為「後綴 Enter (CR)」</span>
      )}
      <button
        type="button"
        onClick={resetScanLatency}
        className="text-slate-400 hover:text-white underline cursor-pointer"
      >
        重新計算
      </button>
    </div>
  );
};
