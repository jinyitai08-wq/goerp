import { isFormalInbound } from '../utils/scratchData';
import React, { useState, useEffect, useRef } from 'react';
import { 
  Ticket, 
  TrendingUp, 
  Truck, 
  ArrowLeftRight, 
  AlertTriangle, 
  CheckCircle, 
  Barcode, 
  Store as StoreIcon,
  DollarSign,
  Layers,
  Printer,
  BarChart3,
  Pencil,
  Check,
  X,
  Lock,
  ShieldAlert,
  CheckCircle2,
  AlertCircle,
  ScanLine,
  QrCode,
  ArrowRight,
  RotateCcw,
  Scan,
  Trash2,
  GitMerge,
  Plus,
  Sparkles,
  Scale
} from 'lucide-react';
import { ScratchProduct, PurchaseOrder, StoreTransfer, ScratchSale, StoreId, UserAccount, InventoryTransaction } from '../types';
import { STORES } from '../utils/scratchData';
import { soundManager } from '../utils/audio';
import { api } from '../services/api';
import { isClerkRoleAccount } from '../services/permissions';
import {
  parseTaiwanLotteryBarcode,
  getStandardTicketsPerBook,
  normalizeImeBarcodeCharacters,
  validateTaiwanLotteryGameNo,
  normalizeScratchGameTitle,
  isLegacyPlaceholderProduct,
  sortProductsPreferCanonical
} from '../utils/scratchBarcodeRules';

interface DashboardViewProps {
  products: ScratchProduct[];
  purchaseOrders: PurchaseOrder[];
  transfers: StoreTransfer[];
  sales: ScratchSale[];
  inventoryTransactions?: InventoryTransaction[];
  currentUser?: UserAccount;
  lastScannedBarcode?: string | null;
  onRefresh?: () => Promise<void> | void;
  onOpenAccountModal?: () => void;
  onNavigateTab: (tab: string) => void;
  onOpenStocktakeAudit?: () => void;
  onOpenLabelModal: (product: ScratchProduct) => void;
  onSimulateScan: (barcode: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  products,
  purchaseOrders,
  transfers,
  sales,
  inventoryTransactions = [],
  currentUser,
  lastScannedBarcode,
  onRefresh,
  onOpenAccountModal,
  onNavigateTab,
  onOpenStocktakeAudit,
  onOpenLabelModal,
  onSimulateScan
}) => {
  const [selectedDenomFilter, setSelectedDenomFilter] = useState<number | 'ALL'>('ALL');
  const [scanInputText, setScanInputText] = useState<string>('');
  // 條碼測試工作台（依使用者需求預設收合隱藏，保持畫面簡潔友善）
  const [showBarcodeWorkbench, setShowBarcodeWorkbench] = useState<boolean>(false);

  // Permission Check: 只有總店 Admin 管理員可以修改彩券名稱、規格、期別與條碼
  const isHQAdmin = Boolean(
    currentUser &&
    currentUser.storeId === 'HQ' &&
    (currentUser.role === 'admin' || currentUser.role === 'hq_admin' || currentUser.permissions?.canConfigureBackend || currentUser.permissions?.canManageAccounts)
  );
  const canManageStoreSales = Boolean(currentUser && !isClerkRoleAccount(currentUser) && currentUser.permissions?.canDeleteRecords !== false);
  const canAdjustStoreStock = Boolean(currentUser && !isClerkRoleAccount(currentUser));

  // 在席庫存（整本本數 + 拆零散張）直接調整並同步雲端資料庫 Modal 狀態
  const [isStockAdjustModalOpen, setIsStockAdjustModalOpen] = useState<boolean>(false);
  const [stockAdjustStoreId, setStockAdjustStoreId] = useState<StoreId>('BRANCH_A');
  const [stockAdjustFocusProductId, setStockAdjustFocusProductId] = useState<string | null>(null);
  const [stockAdjustSearch, setStockAdjustSearch] = useState<string>('');
  const [stockAdjustDrafts, setStockAdjustDrafts] = useState<Record<string, { books: number; looseTickets: number }>>({});
  const [stockAdjustReason, setStockAdjustReason] = useState<string>('在席庫存手動校正並同步雲端資料庫');
  const [stockAdjustError, setStockAdjustError] = useState<string | null>(null);
  const [isSubmittingStockAdjust, setIsSubmittingStockAdjust] = useState<boolean>(false);

  // Go-Live Cumulative Sales Reset Modal State (累計零售營收歸零 / 測試清帳)
  const [isResetRevenueModalOpen, setIsResetRevenueModalOpen] = useState<boolean>(false);
  const [resetRevenueTargetStore, setResetRevenueTargetStore] = useState<StoreId | 'ALL'>('BRANCH_A');
  const [resetRevenueRestoreStock, setResetRevenueRestoreStock] = useState<boolean>(false);
  const [resetRevenueReason, setResetRevenueReason] = useState<string>('正式上線前清除測試銷售紀錄與歸零累計營收');
  const [isResettingRevenue, setIsResettingRevenue] = useState<boolean>(false);

  // Inline editing state for 刮刮樂名稱與規格
  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editTopPrize, setEditTopPrize] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Inline editing state for 期別與條碼 (以條碼掃入為基準 + 手動修改 + 確認按鍵)
  const [editingBarcodeProdId, setEditingBarcodeProdId] = useState<string | null>(null);
  const [editGameNo, setEditGameNo] = useState<string>('');
  const [editBarcode, setEditBarcode] = useState<string>('');
  const [isBarcodeSaving, setIsBarcodeSaving] = useState<boolean>(false);

  // Inline editing state for 單張面額 (允許點擊直接修改面額，並依台彩規則自動連動每本張數)
  const [editingDenomProdId, setEditingDenomProdId] = useState<string | null>(null);
  const [editDenomValue, setEditDenomValue] = useState<number>(200);
  const [isDenomSaving, setIsDenomSaving] = useState<boolean>(false);

  // Inline editing state for 全體本數 (依使用者附檔需求：全體本數變成可以修改)
  const [editingTotalBooksProdId, setEditingTotalBooksProdId] = useState<string | null>(null);
  const [editTotalBooksHQ, setEditTotalBooksHQ] = useState<number>(0);
  const [editTotalBooksBranchC, setEditTotalBooksBranchC] = useState<number>(0);
  const [editTotalBooksBranchA, setEditTotalBooksBranchA] = useState<number>(0);
  const [editTotalBooksBranchB, setEditTotalBooksBranchB] = useState<number>(0);
  const [editTotalBooksMode, setEditTotalBooksMode] = useState<'quick' | 'detail'>('quick');
  const [editTargetTotalBooks, setEditTargetTotalBooks] = useState<number>(0);
  const [editTotalBooksReason, setEditTotalBooksReason] = useState<string>('全體庫存本數即時調整');
  const [isTotalBooksSaving, setIsTotalBooksSaving] = useState<boolean>(false);

  const [confirmDeleteProdId, setConfirmDeleteProdId] = useState<string | null>(null);
  const [confirmRowDeleteId, setConfirmRowDeleteId] = useState<string | null>(null);
  const [isDeletingProductId, setIsDeletingProductId] = useState<string | null>(null);

  // 矩陣內嵌「新增彩券類型」與「清理重複/舊彩券」狀態（即時同步總店與分店資料庫）
  const [showAddLotteryForm, setShowAddLotteryForm] = useState<boolean>(false);
  const [newGameNo, setNewGameNo] = useState<string>('');
  const [newLotteryName, setNewLotteryName] = useState<string>('');
  const [newLotteryDenom, setNewLotteryDenom] = useState<number>(200);
  const [newLotteryTopPrize, setNewLotteryTopPrize] = useState<string>('');
  const [newLotteryBarcode, setNewLotteryBarcode] = useState<string>('');
  const [isCreatingLottery, setIsCreatingLottery] = useState<boolean>(false);

  const [showCleanDuplicatesPanel, setShowCleanDuplicatesPanel] = useState<boolean>(false);
  const [cleanIncludeZeroStockSamples, setCleanIncludeZeroStockSamples] = useState<boolean>(true);
  const [isCleaningDuplicates, setIsCleaningDuplicates] = useState<boolean>(false);

  const [notice, setNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    mergeAction?: { sourceId: string; targetId: string; targetLabel: string; newBarcode?: string };
  } | null>(null);

  // 監聽條碼槍掃描事件 (由 App.tsx 傳入 lastScannedBarcode)
  const lastProcessedBarcodeRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastScannedBarcode && lastScannedBarcode !== lastProcessedBarcodeRef.current) {
      lastProcessedBarcodeRef.current = lastScannedBarcode;
      handleProcessScannedBarcode(lastScannedBarcode);
    } else if (!lastScannedBarcode) {
      lastProcessedBarcodeRef.current = null;
    }
  }, [lastScannedBarcode]);

  // 核心功能：當系統掃描到「前 6 碼本號 - 後 3 碼張號」官方標準格式彩券條碼
  // 1. 直接記錄到附件欄位 (期別 / 台彩官方標準券號)
  // 2. 然後再開啟修改刮刮樂名稱與規格
  const handleProcessScannedBarcode = async (rawCode: string) => {
    if (!rawCode || !rawCode.trim()) return;
    const clean = normalizeImeBarcodeCharacters(rawCode).trim().replace(/\s+/g, '');

    // 切換面額過濾至全部，確保目標品項顯示於表格中
    setSelectedDenomFilter('ALL');

    // 1. 先透過全庫存與 activeBookInventory 解析引擎查找是否已綁定既有期別
    const resolved = api.resolveInboundLotteryByBarcode(clean, 'whole_book', currentUser?.storeId);
    const parsed = parseTaiwanLotteryBarcode(clean, products);

    let existingProd =
      (resolved.matched ? resolved.product : undefined) ||
      parsed.matchedProduct ||
      products.find(p =>
        p.barcode === clean ||
        p.barcode === parsed.standardTicketCode ||
        (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
        (parsed.bookSerial && p.barcodePrefix === parsed.bookSerial)
      );

    // 特例相容：024-049 (2000元面額特例號段)
    if (!existingProd && (clean === '024-049' || clean.includes('024-049') || clean.includes('024049'))) {
      existingProd = products.find(p => p.gameNo === '0824' || Number(p.denomination) === 2000);
    }

    try {
      let targetId = '';
      let targetName = '';
      let targetTopPrize = '';
      let finalGameNo = '';
      const formattedBarcode = parsed.isComplete ? parsed.standardTicketCode : clean;

      if (existingProd) {
        // 已匹配既有品項：絕不將 6 碼冊號前 4 碼覆寫掉既有正確 4 碼期別 (如 5171 / 5162)！
        targetId = existingProd.id;
        targetName = existingProd.name;
        targetTopPrize = existingProd.topPrize || '';
        finalGameNo = existingProd.gameNo;

        if (!existingProd.barcode || !existingProd.barcode.includes('-')) {
          await api.updateProduct(existingProd.id, {
            barcode: formattedBarcode,
            barcodePrefix: parsed.bookSerial || existingProd.barcodePrefix
          });
        }
      } else if (parsed.hasExplicitGameNo && parsed.gameNo) {
        // 條碼明確內嵌 4 碼期別 (例如掃描 4 碼期別或 0888-123456-001 / QR GAME=5175)
        const gameCheck = validateTaiwanLotteryGameNo(parsed.gameNo);
        if (!gameCheck.valid) {
          soundManager.playError();
          setNotice({
            type: 'error',
            message: `【期數格式防呆阻擋】${gameCheck.message}`
          });
          return;
        }
        const parsedBookNo = parsed.bookSerial && parsed.bookSerial.length >= 5
          ? parsed.bookSerial
          : `${gameCheck.normalized}01`;
        const newProd = await api.createProduct({
          gameNo: gameCheck.normalized,
          barcode: `${parsedBookNo}-${parsed.ticketNoString || '001'}`,
          barcodePrefix: parsedBookNo,
          name: `第${gameCheck.normalized}期刮刮樂 (待命名)`,
          denomination: 200,
          bookPrice: 20000,
          ticketsPerBook: 100,
          topPrize: '規格說明待編輯',
          safetyStockBooks: 5
        });
        targetId = newProd.id;
        targetName = newProd.name;
        targetTopPrize = newProd.topPrize || '';
        finalGameNo = newProd.gameNo;
      } else {
        // 期數防呆保護：當刷入 10 碼前導 0 DataMatrix (如 0038460037) 或 6碼-3碼票號 (如 038460-037) 時，
        // 條碼本身只含「6 碼冊號 + 3 碼張號」而不含 4 碼期別，嚴禁擷取冊號前 4 碼自動捏造「第0406期刮刮樂 (待命名)」！
        soundManager.playDuplicateWarning();
        setNotice({
          type: 'warning',
          message: `【期數防呆保護】已讀取台彩券號「${formattedBarcode}」（本號 ${parsed.bookSerial}）。因單張票面條碼不含 4 碼期別代碼，系統已阻擋自動捏造錯誤期別！請於下方對應期別點擊「單本入庫」，或前往「進貨驗收」選擇正確期別入庫綁定。`
        });
        return;
      }

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();

      setEditingBarcodeProdId(null);
      setEditingProdId(targetId);
      setEditName(targetName);
      setEditTopPrize(targetTopPrize);

      setNotice({
        type: 'success',
        message: `✅ 已定位彩券券號「${formattedBarcode}」(第 ${finalGameNo} 期 ${targetName})！可於下方檢視或編輯規格。`
      });

      setTimeout(() => {
        const rowEl = document.getElementById(`prod-row-${targetId}`);
        if (rowEl) {
          rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 150);
    } catch (err: any) {
      console.error('Record barcode error:', err);
      soundManager.playError();
      setNotice({
        type: 'error',
        message: err?.message || '記錄彩券條碼時發生錯誤，請稍後重試。'
      });
    }
  };

  // 快捷單本入庫 (依台彩面額張數規則：2000元掃001/024入庫19張，500元入庫50張，300/200/100元入庫100張，1000元入庫25張)
  const handleDirectInbound = async (barcodeToInbound: string, targetProdId?: string) => {
    try {
      const res = await api.inboundProductBookDirectly({
        barcodeOrTicket: barcodeToInbound,
        productId: targetProdId,
        storeId: currentUser?.storeId || 'HQ',
        operatorName: currentUser?.name || '門市人員'
      });
      if (res.ok) {
        soundManager.playSuccess();
        setNotice({
          type: 'success',
          message: `✅ ${res.message}`
        });
        if (onRefresh) {
          await onRefresh();
        }
      } else {
        soundManager.playError();
        setNotice({
          type: 'error',
          message: res.message
        });
      }
    } catch (e) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '驗收入庫失敗，請稍後重試。'
      });
    }
  };

  // Start editing handler for Name & Spec & Denomination
  const handleStartEdit = (prod: ScratchProduct) => {
    setEditingProdId(prod.id);
    setEditName(prod.name);
    setEditTopPrize(prod.topPrize || '');
    setEditDenomValue(prod.denomination);
    setEditingBarcodeProdId(null);
    setEditingDenomProdId(null);
    setNotice(null);
  };

  // Cancel editing handler for Name & Spec
  const handleCancelEdit = () => {
    setEditingProdId(null);
    setEditName('');
    setEditTopPrize('');
  };

  // Save / Confirm editing handler for Name & Spec & Denomination
  const handleSaveEdit = async (prodId: string) => {
    if (!editName.trim()) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '刮刮樂名稱不能為空白，請填寫正確名稱！'
      });
      return;
    }

    try {
      setIsSaving(true);
      const targetProd = products.find(p => p.id === prodId);
      const tickets = getStandardTicketsPerBook(editDenomValue);
      const bookPrice = editDenomValue * tickets;
      const costPerBook = Math.round(bookPrice * (1 - (targetProd?.commissionRate || 0.10)));

      await api.updateProduct(prodId, {
        name: editName.trim(),
        topPrize: editTopPrize.trim(),
        denomination: editDenomValue as any,
        ticketsPerBook: tickets,
        bookPrice,
        costPerBook
      });

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();
      setNotice({
        type: 'success',
        message: `✅ 已成功更新「${editName.trim()}」之名稱、規格與單張面額 $${editDenomValue}（每本自動配置 ${tickets} 張，整本面額 NT$ ${bookPrice.toLocaleString()}）！`
      });
      setEditingProdId(null);
      setEditName('');
      setEditTopPrize('');

      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 4000);
    } catch (e) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '儲存失敗，請重試或檢查網路連線。'
      });
    } finally {
      setIsSaving(false);
    }
  };

  // Start editing handler for 單張面額 (Denomination)
  const handleStartEditDenom = (prod: ScratchProduct) => {
    setEditingDenomProdId(prod.id);
    setEditDenomValue(prod.denomination);
    setEditingProdId(null);
    setEditingBarcodeProdId(null);
    setNotice(null);
  };

  // Cancel editing handler for 單張面額
  const handleCancelEditDenom = () => {
    setEditingDenomProdId(null);
  };

  // Save / Confirm editing handler for 單張面額 (依台彩規則自動換算每本張數)
  const handleSaveDenom = async (prodId: string, newDenom: number) => {
    const targetProd = products.find(p => p.id === prodId);
    if (!targetProd) return;

    try {
      setIsDenomSaving(true);
      const tickets = getStandardTicketsPerBook(newDenom);
      const bookPrice = newDenom * tickets;
      const costPerBook = Math.round(bookPrice * (1 - (targetProd.commissionRate || 0.10)));

      await api.updateProduct(prodId, {
        denomination: newDenom as any,
        ticketsPerBook: tickets,
        bookPrice,
        costPerBook
      });

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();
      setEditingDenomProdId(null);
      setNotice({
        type: 'success',
        message: `✅ 已成功將「${targetProd.name}」單張面額修改為 $${newDenom}！系統已自動配置每本 ${tickets} 張（${
          newDenom === 2000 ? '張號 001~019，例如 024-049 亦累計19張' :
          newDenom === 1000 ? '張號 001~025' :
          newDenom === 500 ? '張號 001~050' :
          '張號 001~100'
        }，整本面額 NT$ ${bookPrice.toLocaleString()}）。`
      });

      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 5000);
    } catch (e) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '修改面額失敗，請稍後重試。'
      });
    } finally {
      setIsDenomSaving(false);
    }
  };

  // Start editing handler for Game No & Barcode (允許使用者自行修改期數與台彩券號)
  const handleStartEditBarcode = (prod: ScratchProduct) => {
    setEditingBarcodeProdId(prod.id);
    setEditGameNo(prod.gameNo);
    setEditBarcode(prod.barcode);
    setConfirmDeleteProdId(null);
    setEditingProdId(null);
    setNotice(null);
  };

  // Cancel editing handler for Game No & Barcode
  const handleCancelEditBarcode = () => {
    setEditingBarcodeProdId(null);
    setConfirmDeleteProdId(null);
    setEditGameNo('');
    setEditBarcode('');
  };

  // 一鍵將誤建/錯期品項（如 0406 期 獎金射手）完整合併至正式期別（如 5171 期 (200元)獎金射手）
  const handleMergeIntoTargetProduct = async (sourceId: string, targetId: string, overrideBarcode?: string) => {
    try {
      setIsBarcodeSaving(true);
      const res = await api.mergeDuplicateProduct({
        sourceProductId: sourceId,
        targetProductId: targetId,
        newBarcode: overrideBarcode
      });
      if (onRefresh) {
        await onRefresh();
      }
      setEditingBarcodeProdId(null);
      setConfirmDeleteProdId(null);
      setEditGameNo('');
      setEditBarcode('');
      setNotice({
        type: 'success',
        message: `✅ ${res.message}`
      });
      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 6000);
    } catch (e: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: e?.message || '合併重複期別失敗，請稍後重試。'
      });
    } finally {
      setIsBarcodeSaving(false);
    }
  };

  // 兩段式內嵌刪除誤建或舊彩券品項（不使用原生彈窗，即時同步總店與所有分店資料庫）
  const handleDeleteMiscreatedProduct = async (prod: ScratchProduct) => {
    if (confirmDeleteProdId !== prod.id) {
      setConfirmDeleteProdId(prod.id);
      return;
    }
    try {
      setIsBarcodeSaving(true);
      await api.deleteProduct(prod.id);
      if (onRefresh) {
        await onRefresh();
      }
      soundManager.playSuccess();
      setEditingBarcodeProdId(null);
      setConfirmDeleteProdId(null);
      setConfirmRowDeleteId(null);
      setNotice({
        type: 'success',
        message: `✅ 已刪除舊彩券「[${prod.gameNo}期] ${prod.name}」，並已即時同步至總店與各分店雲端資料庫！`
      });
      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 5000);
    } catch (e: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: e?.message || '刪除品項失敗，請確認操作權限。'
      });
    } finally {
      setIsBarcodeSaving(false);
    }
  };

  // 矩陣列操作欄：直接兩段式刪除舊彩券（防呆避免重複彩券殘留，並即時同步總店與分店）
  const handleRowDeleteOldProduct = async (prod: ScratchProduct) => {
    if (confirmRowDeleteId !== prod.id) {
      setConfirmRowDeleteId(prod.id);
      return;
    }
    try {
      setIsDeletingProductId(prod.id);
      await api.deleteProduct(prod.id);
      if (onRefresh) {
        await onRefresh();
      }
      soundManager.playSuccess();
      setConfirmRowDeleteId(null);
      setConfirmDeleteProdId(null);
      setNotice({
        type: 'success',
        message: `✅ 已從資料庫移除彩券「[${prod.gameNo}期] ${prod.name}」，總店與所有分店已即時同步更新！`
      });
      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 5000);
    } catch (e: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: e?.message || '刪除彩券失敗，請確認帳號權限。'
      });
    } finally {
      setIsDeletingProductId(null);
    }
  };

  // 矩陣內嵌「新增彩券類型」：防重複檢核 + 0 庫存初始化 + 即時同步總店與分店
  const handleCreateNewLotteryType = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanGame = normalizeImeBarcodeCharacters(newGameNo).trim();
    const cleanTitle = newLotteryName.trim();
    const cleanBarcode = normalizeImeBarcodeCharacters(newLotteryBarcode).trim();

    const gameValidation = validateTaiwanLotteryGameNo(cleanGame);
    if (!gameValidation.valid) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: `【期數防呆阻擋】${gameValidation.message}`
      });
      return;
    }
    if (!cleanTitle) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '請輸入刮刮樂彩券名稱（如：金馬報喜、大發利市）！'
      });
      return;
    }

    try {
      setIsCreatingLottery(true);
      const ticketsPerBook = getStandardTicketsPerBook(newLotteryDenom);
      const bookPrice = newLotteryDenom * ticketsPerBook;
      const defaultBarcode = cleanBarcode || `${gameValidation.normalized}01-001`;
      const barcodePrefix = defaultBarcode.split('-')[0] || `${gameValidation.normalized}01`;

      const created = await api.createProduct({
        gameNo: gameValidation.normalized,
        name: cleanTitle,
        denomination: newLotteryDenom as any,
        ticketsPerBook,
        bookPrice,
        costPerBook: Math.round(bookPrice * 0.9),
        commissionRate: 0.1,
        topPrize: newLotteryTopPrize.trim() || `頭獎依台彩第 ${gameValidation.normalized} 期公告`,
        barcode: defaultBarcode,
        barcodePrefix,
        safetyStockBooks: 5
      });

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();
      setNewGameNo('');
      setNewLotteryName('');
      setNewLotteryTopPrize('');
      setNewLotteryBarcode('');
      setShowAddLotteryForm(false);
      setSelectedDenomFilter('ALL');
      setNotice({
        type: 'success',
        message: `✅ 已新增彩券類型「[${created.gameNo}期] ${created.name}（$${created.denomination}，每本 ${created.ticketsPerBook} 張）」，並已即時同步至總店與各分店資料庫！`
      });
      setTimeout(() => {
        const rowEl = document.getElementById(`prod-row-${created.id}`);
        if (rowEl) rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 150);
    } catch (err: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: err?.message || '新增彩券類型失敗，請確認期別或名稱是否重複。'
      });
    } finally {
      setIsCreatingLottery(false);
    }
  };

  // 一鍵清理重複彩券與空庫存舊樣張，並即時同步總店與分店
  const handleRunCleanDuplicates = async () => {
    try {
      setIsCleaningDuplicates(true);
      const res = await api.deduplicateAndCleanOldProducts({
        removeZeroStockSamples: cleanIncludeZeroStockSamples
      });
      if (onRefresh) {
        await onRefresh();
      }
      setShowCleanDuplicatesPanel(false);
      setNotice({
        type: res.ok ? 'success' : 'error',
        message: res.ok ? `✅ ${res.message}` : res.message
      });
    } catch (err: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: err?.message || '清理重複彩券時發生錯誤。'
      });
    } finally {
      setIsCleaningDuplicates(false);
    }
  };

  // Save / Confirm editing handler for Game No & Barcode
  const handleSaveEditBarcode = async (prodId: string) => {
    const cleanGameNo = normalizeImeBarcodeCharacters(editGameNo).trim();
    const cleanBarcode = normalizeImeBarcodeCharacters(editBarcode).trim();

    const gameValidation = validateTaiwanLotteryGameNo(cleanGameNo);
    if (!gameValidation.valid) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: `【期數防呆阻擋】${gameValidation.message}`
      });
      return;
    }

    const dupGame = products.find(p => p.id !== prodId && p.gameNo === gameValidation.normalized);
    if (dupGame) {
      soundManager.playError();
      setNotice({
        type: 'warning',
        message: `期別代碼 [${gameValidation.normalized}] 已存在正式品項「${dupGame.name}」！若此列為重複或錯期項目，請直接點擊右側「一鍵合併至 [${dupGame.gameNo}期] ${dupGame.name}」，系統將自動把散張與庫存無損歸戶並移除此錯誤期數列。`,
        mergeAction: {
          sourceId: prodId,
          targetId: dupGame.id,
          targetLabel: `[${dupGame.gameNo}期] ${dupGame.name}`,
          newBarcode: cleanBarcode
        }
      });
      return;
    }

    if (!cleanBarcode) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '台彩標準券號不能為空白，請輸入如 123456-001 或 082401-001！'
      });
      return;
    }

    try {
      setIsBarcodeSaving(true);
      const prefix = cleanBarcode.split('-')[0] || gameValidation.normalized;
      await api.updateProduct(prodId, {
        gameNo: gameValidation.normalized,
        barcode: cleanBarcode,
        barcodePrefix: prefix
      });

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();
      setEditingBarcodeProdId(null);
      setEditGameNo('');
      setEditBarcode('');

      const updatedProd = products.find(p => p.id === prodId);
      if (updatedProd) {
        setEditingProdId(prodId);
        setEditName(updatedProd.name);
        setEditTopPrize(updatedProd.topPrize || '');
      }

      setNotice({
        type: 'success',
        message: `✅ 已成功將台彩官方標準券號「${cleanBarcode}」(第 ${gameValidation.normalized} 期) 記錄到欄位！現可直接修改刮刮樂名稱與規格。`
      });

      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 5000);
    } catch (e: any) {
      soundManager.playError();
      setNotice({
        type: 'error',
        message: e?.message || '儲存失敗，請重試或檢查網路連線。'
      });
    } finally {
      setIsBarcodeSaving(false);
    }
  };

  // Start editing handler for 全體本數 (依附檔需求：全體本數變成可以修改)
  const handleStartEditTotalBooks = (prod: ScratchProduct) => {
    setEditingTotalBooksProdId(prod.id);
    setEditTotalBooksHQ(prod.stockHQ.books);
    setEditTotalBooksBranchC(prod.stockBranchC?.books || 0);
    setEditTotalBooksBranchA(prod.stockBranchA.books);
    setEditTotalBooksBranchB(prod.stockBranchB.books);
    const currentTotal = prod.stockHQ.books + (prod.stockBranchC?.books || 0) + prod.stockBranchA.books + prod.stockBranchB.books + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0);
    setEditTargetTotalBooks(currentTotal);
    setEditTotalBooksReason('庫存即時盤校/調整');
    setEditTotalBooksMode('quick');
    setEditingProdId(null);
    setEditingBarcodeProdId(null);
    setEditingDenomProdId(null);
    setNotice(null);
  };

  // Cancel editing handler for 全體本數
  const handleCancelEditTotalBooks = () => {
    setEditingTotalBooksProdId(null);
  };

  // Save / Confirm editing handler for 全體本數
  const handleSaveTotalBooks = async (prodId: string) => {
    const prod = products.find(p => p.id === prodId);
    if (!prod) return;

    try {
      setIsTotalBooksSaving(true);
      let finalHQ = editTotalBooksHQ;
      let finalBranchC = editTotalBooksBranchC;
      let finalBranchA = editTotalBooksBranchA;
      let finalBranchB = editTotalBooksBranchB;

      if (editTotalBooksMode === 'quick') {
        // 快速模式：使用者直接指定「全體本數」目標值，差額自動調配至總店總庫 (HQ)
        const otherBooks = (prod.stockBranchC?.books || 0) + prod.stockBranchA.books + prod.stockBranchB.books + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0);
        finalHQ = Math.max(0, editTargetTotalBooks - otherBooks);
        finalBranchC = prod.stockBranchC?.books || 0;
        finalBranchA = prod.stockBranchA.books;
        finalBranchB = prod.stockBranchB.books;
      }

      const oldTotal = prod.stockHQ.books + (prod.stockBranchC?.books || 0) + prod.stockBranchA.books + prod.stockBranchB.books + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0);
      const newTotal = finalHQ + finalBranchC + finalBranchA + finalBranchB + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0);
      const diffBooks = newTotal - oldTotal;

      await api.updateProduct(prodId, {
        stockHQ: { ...prod.stockHQ, books: Math.max(0, finalHQ) },
        stockBranchC: { ...(prod.stockBranchC || { books: 0, looseTickets: 0 }), books: Math.max(0, finalBranchC) },
        stockBranchA: { ...prod.stockBranchA, books: Math.max(0, finalBranchA) },
        stockBranchB: { ...prod.stockBranchB, books: Math.max(0, finalBranchB) },
      });

      // 寫入庫存異動紀錄與操作審計日誌
      api.recordInventoryTransaction({
        type: 'STOCKTAKE_ADJ',
        docNo: `ADJ-${Date.now().toString().slice(-6)}`,
        storeId: 'HQ',
        storeName: '總店總庫 (HQ)',
        productId: prod.id,
        gameNo: prod.gameNo,
        productName: prod.name,
        topPrize: prod.topPrize,
        denomination: prod.denomination,
        barcode: prod.barcode,
        qtyChangeBooks: diffBooks,
        qtyChangeTickets: 0,
        balanceBooksAfter: finalHQ,
        balanceTicketsAfter: prod.stockHQ.looseTickets,
        unitCost: prod.costPerBook,
        unitPrice: prod.denomination,
        totalAmount: diffBooks * prod.bookPrice,
        operator: currentUser?.name || 'admin 管理員',
        notes: `手動修改全體本數：${oldTotal}本 → ${newTotal}本 (${editTotalBooksReason}) [總庫HQ: ${finalHQ}本, 彰化店: ${finalBranchC}本, 朝富店: ${finalBranchA}本, 溪南店: ${finalBranchB}本]`
      });

      if (onRefresh) {
        await onRefresh();
      }

      soundManager.playSuccess();
      setNotice({
        type: 'success',
        message: `✅ 已成功更新「${prod.name}」全體本數為 ${newTotal} 本（總店 HQ: ${finalHQ} 本、彰化店: ${finalBranchC} 本、朝富店: ${finalBranchA} 本、溪南店: ${finalBranchB} 本）！`
      });

      setEditingTotalBooksProdId(null);
      setTimeout(() => {
        setNotice(prev => (prev?.type === 'success' ? null : prev));
      }, 4000);
    } catch (err) {
      console.error('Save total books error:', err);
      soundManager.playError();
      setNotice({
        type: 'error',
        message: '儲存全體本數失敗，請稍後重試。'
      });
    } finally {
      setIsTotalBooksSaving(false);
    }
  };

  // Multi-Store aggregated calculations (整本 + 散張 + 進貨驗收同步統計)
  const safeNum = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const safeProducts = (Array.isArray(products) ? products : []).filter(
    (p): p is ScratchProduct => Boolean(p && typeof p === 'object' && p.id)
  );
  const totalHQBooks = safeProducts.reduce((acc, p) => acc + safeNum(p.stockHQ?.books), 0);
  const totalBranchCBooks = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchC?.books), 0);
  const totalBranchABooks = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchA?.books), 0);
  const totalBranchBBooks = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchB?.books), 0);
  const totalInTransit = safeProducts.reduce((acc, p) => acc + safeNum(p.inTransitBranchC) + safeNum(p.inTransitBranchA) + safeNum(p.inTransitBranchB), 0);
  const totalAllBooks = totalHQBooks + totalBranchCBooks + totalBranchABooks + totalBranchBBooks + totalInTransit;

  const totalHQLoose = safeProducts.reduce((acc, p) => acc + safeNum(p.stockHQ?.looseTickets), 0);
  const totalBranchCLoose = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchC?.looseTickets), 0);
  const totalBranchALoose = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchA?.looseTickets), 0);
  const totalBranchBLoose = safeProducts.reduce((acc, p) => acc + safeNum(p.stockBranchB?.looseTickets), 0);
  const totalAllLooseTickets = totalHQLoose + totalBranchCLoose + totalBranchALoose + totalBranchBLoose;

  // 對齊總店與各分店「整本進貨 (PO + 掃碼入庫)」與「散裝單張進貨 (LOOSE)」統計，確保總店與分店進貨數字 100% 一致
  const formalOrders = purchaseOrders.filter(po => isFormalInbound(po.targetStore, po.receivedAt));
  const existingPoNumbers = new Set(purchaseOrders.map(po => po.poNumber));
  const duplicateInboundSkipIds = new Set([
    'tx-1796209750041-iyti',
    'tx-1796209750911-soce',
    'tx-rec-LOOSE-C1-20261202-658-005517093',
    'tx-rec-LOOSE-C1-20261202-817-005517093'
  ]);
  const duplicateInboundSkipDocNos = new Set(['LOOSE-C1-20261202-658', 'LOOSE-C1-20261202-817']);
  const getStoreSynchronizedInbound = (storeId?: StoreId, productId?: string) => {
    const matchingPOs = storeId
      ? formalOrders.filter(po => (po.targetStore || 'HQ') === storeId)
      : formalOrders;

    let poBooks = 0;
    let poFaceValue = 0;
    const poBookSerialKeys = new Set<string>();
    for (const po of matchingPOs) {
      const poStore = po.targetStore || 'HQ';
      for (const item of po.items || []) {
        if (!productId || item.productId === productId) {
          const rec = Number(item.receivedBooks || 0);
          poBooks += rec;
          poFaceValue += rec * Number(item.bookPrice || 0);
          for (const bs of item.scannedBookSerials || []) {
            if (bs) poBookSerialKeys.add(`${poStore}::${item.productId}::${bs}`);
          }
        }
      }
    }

    let extraDirectBooks = 0;
    let extraDirectFaceValue = 0;
    let looseInboundTickets = 0;
    let looseInboundFaceValue = 0;
    const looseDocSet = new Set<string>();

    for (const tx of inventoryTransactions) {
      if ((tx.type !== 'PURCHASE_IN' && tx.type !== 'RETURN_OUT') || !isFormalInbound(tx.storeId, tx.timestamp)) continue;
      const txId = String(tx.id || '');
      if (duplicateInboundSkipIds.has(txId)) continue;
      if (tx.docNo && duplicateInboundSkipDocNos.has(String(tx.docNo))) continue;
      if (storeId && tx.storeId !== storeId) continue;
      if (productId && tx.productId !== productId) continue;

      const chgBooks = Number(tx.qtyChangeBooks || 0);
      const chgTickets = Number(tx.qtyChangeTickets || 0);
      const isCoveredByPoSerial = Boolean(
        tx.bookSerial && poBookSerialKeys.has(`${tx.storeId || 'HQ'}::${tx.productId}::${tx.bookSerial}`)
      );
      if (tx.type === 'PURCHASE_IN') {
        if (chgBooks > 0 && !isCoveredByPoSerial && (!tx.docNo || !existingPoNumbers.has(tx.docNo))) {
          extraDirectBooks += chgBooks;
          extraDirectFaceValue += chgBooks * Number(tx.unitPrice || 0);
        }
        if (chgTickets > 0) {
          looseInboundTickets += chgTickets;
          looseInboundFaceValue += chgTickets * Number(tx.denomination || tx.unitPrice || 0);
          if (tx.docNo) looseDocSet.add(tx.docNo);
        }
      } else if (tx.type === 'RETURN_OUT') {
        if (chgBooks < 0 && !isCoveredByPoSerial && (!tx.docNo || !existingPoNumbers.has(tx.docNo))) {
          extraDirectBooks += chgBooks;
          extraDirectFaceValue += chgBooks * Number(tx.unitPrice || 0);
        }
        if (chgTickets < 0) {
          looseInboundTickets += chgTickets;
          looseInboundFaceValue += chgTickets * Number(tx.denomination || tx.unitPrice || 0);
        }
      }
    }

    return {
      totalBooks: Math.max(0, poBooks + extraDirectBooks),
      looseTickets: Math.max(0, looseInboundTickets),
      poCount: matchingPOs.length,
      looseDocCount: looseDocSet.size,
      totalFaceValue: Math.max(0, poFaceValue + extraDirectFaceValue + looseInboundFaceValue)
    };
  };

  const allStoresInboundSummary = getStoreSynchronizedInbound();
  const duplicateDiagnostics = api.detectDuplicateOrLegacyProducts(safeProducts);
  const cleanupCandidateCount =
    duplicateDiagnostics.duplicatePairs.length + duplicateDiagnostics.zeroStockSampleProducts.length;
  const syncStatusInfo = api.getCloudSyncStatus();

  const normalizedDraftGameNo = normalizeImeBarcodeCharacters(newGameNo).trim();
  const draftDupByGameNo = normalizedDraftGameNo
    ? safeProducts.find(p => p.gameNo === normalizedDraftGameNo)
    : undefined;
  const draftDupByName = newLotteryName.trim()
    ? safeProducts.find(
        p =>
          Number(p.denomination) === Number(newLotteryDenom) &&
          normalizeScratchGameTitle(p.name || '') !== '' &&
          normalizeScratchGameTitle(p.name || '') === normalizeScratchGameTitle(newLotteryName)
      )
    : undefined;

  // Face value calculation (HQ View)
  const totalFaceValue = safeProducts.reduce((acc, p) => {
    const denom = safeNum(p.denomination);
    const effectiveBookPrice = safeNum(p.bookPrice) || (denom * safeNum(p.ticketsPerBook));
    const allBooksOfProd =
      safeNum(p.stockHQ?.books) +
      safeNum(p.stockBranchC?.books) +
      safeNum(p.stockBranchA?.books) +
      safeNum(p.stockBranchB?.books) +
      safeNum(p.inTransitBranchC) +
      safeNum(p.inTransitBranchA) +
      safeNum(p.inTransitBranchB);
    const looseVal =
      (safeNum(p.stockHQ?.looseTickets) +
        safeNum(p.stockBranchC?.looseTickets) +
        safeNum(p.stockBranchA?.looseTickets) +
        safeNum(p.stockBranchB?.looseTickets)) *
      denom;
    return acc + (allBooksOfProd * effectiveBookPrice) + looseVal;
  }, 0);

  // Total Sales & Commission (HQ View — 僅計入有效成交單據，自動扣除已作廢回沖與測試清帳單據)
  const activeAllSales = (Array.isArray(sales) ? sales : []).filter(s => s && s.status !== 'voided');
  const totalSalesAmount = activeAllSales.reduce((acc, s) => acc + safeNum(s.totalAmount), 0);
  const totalCommissionProfit = activeAllSales.reduce((acc, s) => acc + safeNum(s.totalCommissionProfit ?? s.commissionEarned), 0);

  // Branch Specific Calculations (Branch View: 嚴格隔離其他分店與總庫成本資料，並排除已作廢單據)
  const userStoreId = currentUser?.storeId || 'BRANCH_C';
  const branchStockBooks = safeProducts.reduce((acc, p) => {
    return acc + (userStoreId === 'BRANCH_C' ? safeNum(p.stockBranchC?.books) : userStoreId === 'BRANCH_A' ? safeNum(p.stockBranchA?.books) : userStoreId === 'BRANCH_B' ? safeNum(p.stockBranchB?.books) : 0);
  }, 0);
  const branchLooseTickets = safeProducts.reduce((acc, p) => {
    return acc + (userStoreId === 'BRANCH_C' ? safeNum(p.stockBranchC?.looseTickets) : userStoreId === 'BRANCH_A' ? safeNum(p.stockBranchA?.looseTickets) : userStoreId === 'BRANCH_B' ? safeNum(p.stockBranchB?.looseTickets) : 0);
  }, 0);
  const branchInTransitBooks = safeProducts.reduce((acc, p) => {
    return acc + (userStoreId === 'BRANCH_C' ? safeNum(p.inTransitBranchC) : userStoreId === 'BRANCH_A' ? safeNum(p.inTransitBranchA) : userStoreId === 'BRANCH_B' ? safeNum(p.inTransitBranchB) : 0);
  }, 0);
  const branchFaceValue = safeProducts.reduce((acc, p) => {
    const denom = safeNum(p.denomination);
    const effectiveBookPrice = safeNum(p.bookPrice) || (denom * safeNum(p.ticketsPerBook));
    const bks = userStoreId === 'BRANCH_C' ? safeNum(p.stockBranchC?.books) : userStoreId === 'BRANCH_A' ? safeNum(p.stockBranchA?.books) : userStoreId === 'BRANCH_B' ? safeNum(p.stockBranchB?.books) : 0;
    const lse = userStoreId === 'BRANCH_C' ? safeNum(p.stockBranchC?.looseTickets) : userStoreId === 'BRANCH_A' ? safeNum(p.stockBranchA?.looseTickets) : userStoreId === 'BRANCH_B' ? safeNum(p.stockBranchB?.looseTickets) : 0;
    return acc + (bks * effectiveBookPrice) + (lse * denom);
  }, 0);
  const branchSales = activeAllSales.filter(s => s.storeId === userStoreId);
  const branchSalesAmount = branchSales.reduce((acc, s) => acc + safeNum(s.totalAmount), 0);
  const branchCommissionProfit = branchSales.reduce((acc, s) => acc + safeNum(s.totalCommissionProfit ?? s.commissionEarned), 0);

  const getProductStoreStockValues = (prod: ScratchProduct, targetStore: StoreId) => {
    const bucket =
      targetStore === 'HQ'
        ? prod.stockHQ
        : targetStore === 'BRANCH_C'
        ? prod.stockBranchC
        : targetStore === 'BRANCH_A'
        ? prod.stockBranchA
        : prod.stockBranchB;
    return {
      books: Math.max(0, Number(bucket?.books || 0)),
      looseTickets: Math.max(0, Number(bucket?.looseTickets || 0))
    };
  };

  const getAdjustStoreLabel = (targetStore: StoreId) => {
    if (targetStore === 'HQ') return '總店總庫 (HQ)';
    if (targetStore === 'BRANCH_C') return '彰化店';
    if (targetStore === 'BRANCH_A') return '朝富店';
    return '溪南店';
  };

  const handleOpenStoreStockAdjustModal = (targetStore: StoreId, focusProductId?: string) => {
    if (!canAdjustStoreStock) return;
    const effectiveStore: StoreId = isHQAdmin ? targetStore : userStoreId;
    const drafts: Record<string, { books: number; looseTickets: number }> = {};
    for (const p of safeProducts) {
      drafts[p.id] = getProductStoreStockValues(p, effectiveStore);
    }
    setStockAdjustStoreId(effectiveStore);
    setStockAdjustFocusProductId(focusProductId || null);
    setStockAdjustSearch('');
    setStockAdjustDrafts(drafts);
    setStockAdjustReason('在席庫存手動校正並同步雲端資料庫');
    setStockAdjustError(null);
    setIsStockAdjustModalOpen(true);
  };

  const handleUpdateStockAdjustDraft = (
    productId: string,
    field: 'books' | 'looseTickets',
    nextVal: number
  ) => {
    const cleanVal = Math.max(0, Math.floor(Number.isFinite(nextVal) ? nextVal : 0));
    setStockAdjustDrafts(prev => ({
      ...prev,
      [productId]: {
        books: field === 'books' ? cleanVal : (prev[productId]?.books ?? 0),
        looseTickets: field === 'looseTickets' ? cleanVal : (prev[productId]?.looseTickets ?? 0)
      }
    }));
  };

  const handleConfirmStoreStockAdjust = async () => {
    if (isSubmittingStockAdjust) return;
    const changedItems: Array<{ productId: string; actualBooks: number; actualLooseTickets: number }> = [];
    for (const p of safeProducts) {
      const orig = getProductStoreStockValues(p, stockAdjustStoreId);
      const draft = stockAdjustDrafts[p.id];
      if (!draft) continue;
      if (draft.books !== orig.books || draft.looseTickets !== orig.looseTickets) {
        changedItems.push({
          productId: p.id,
          actualBooks: draft.books,
          actualLooseTickets: draft.looseTickets
        });
      }
    }

    if (changedItems.length === 0) {
      setStockAdjustError('目前尚未修改任何彩券的整本本數或拆零散張數，請先調整數值後再儲存同步。');
      return;
    }

    setIsSubmittingStockAdjust(true);
    setStockAdjustError(null);
    try {
      const res = await api.adjustStoreOnHandStock({
        storeId: stockAdjustStoreId,
        items: changedItems,
        reasonText: stockAdjustReason.trim() || '在席庫存手動校正並同步雲端資料庫'
      });
      if (res.ok) {
        if (onRefresh) {
          await onRefresh();
        }
        soundManager.playSuccess();
        setIsStockAdjustModalOpen(false);
        setNotice({
          type: 'success',
          message: `✅ ${res.message}`
        });
        setTimeout(() => {
          setNotice(prev => (prev?.type === 'success' ? null : prev));
        }, 6000);
      } else {
        soundManager.playError();
        setStockAdjustError(res.message || '調整在席庫存失敗，請確認權限或網路狀態。');
      }
    } catch (err: any) {
      soundManager.playError();
      setStockAdjustError(err?.message || '同步資料庫時發生例外錯誤，請稍後重試。');
    } finally {
      setIsSubmittingStockAdjust(false);
    }
  };

  const handleConfirmResetRevenue = async () => {
    setIsResettingRevenue(true);
    try {
      const res = await api.resetStoreSalesForGoLive({
        storeId: resetRevenueTargetStore,
        restoreInventory: resetRevenueRestoreStock,
        reason: resetRevenueReason.trim() || '正式上線前清除測試銷售紀錄與歸零累計營收',
        operatorName: currentUser ? `${currentUser.name} (${currentUser.username})` : '門市主管'
      });
      if (res.ok) {
        setIsResetRevenueModalOpen(false);
        if (onRefresh) {
          await onRefresh();
        }
        setNotice({ type: 'success', message: res.message });
      } else {
        setNotice({ type: 'error', message: res.message });
      }
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || '歸零清帳失敗' });
    } finally {
      setIsResettingRevenue(false);
    }
  };

  // Low stock products at HQ
  const lowStockHQ = products.filter(p => p.stockHQ.books <= p.safetyStockBooks);

  // In-transit transfers
  const pendingTransfers = transfers.filter(t => t.status === 'in_transit');

  // Filtered Products (正式 5xxx 期別優先排在上方，避免誤建佔位項搶在第一列)
  const orderedAllProducts = sortProductsPreferCanonical(products);
  const filteredProducts = selectedDenomFilter === 'ALL' 
    ? orderedAllProducts 
    : orderedAllProducts.filter(p => p.denomination === selectedDenomFilter);

  const denominations: (number | 'ALL')[] = ['ALL', 2000, 1000, 500, 300, 200, 100];

  return (
    <div className="space-y-6">
      
      {/* Notice & Feedback Alert Banner */}
      {notice && (
        <div
          className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs shadow-xs animate-in slide-in-from-top-2 ${
            notice.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
              : notice.type === 'warning'
              ? 'bg-amber-50 text-amber-900 border-amber-300'
              : 'bg-rose-50 text-rose-900 border-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
            {notice.type === 'warning' && <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />}
            {notice.type === 'error' && <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />}
            <span className="font-medium">{notice.message}</span>
          </div>

          <div className="flex items-center gap-2">
            {notice.mergeAction && canManageStoreSales && (
              <button
                type="button"
                disabled={isBarcodeSaving}
                onClick={() =>
                  handleMergeIntoTargetProduct(
                    notice.mergeAction!.sourceId,
                    notice.mergeAction!.targetId,
                    notice.mergeAction!.newBarcode
                  )
                }
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold text-xs transition shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <GitMerge className="w-3.5 h-3.5" />
                <span>一鍵合併至 {notice.mergeAction.targetLabel}</span>
              </button>
            )}
            {notice.type === 'warning' && !notice.mergeAction && onOpenAccountModal && (
              <button
                type="button"
                onClick={onOpenAccountModal}
                className="px-2.5 py-1 bg-amber-200/80 hover:bg-amber-300 text-amber-950 rounded font-bold text-[11px] transition shadow-2xs"
              >
                切換至總店管理員帳號 &rarr;
              </button>
            )}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-slate-500 hover:text-slate-800 text-sm font-bold px-1"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Top Banner: Scratch Lottery ERP Notice */}
      <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 rounded-xl p-5 text-white shadow-md border border-blue-800 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 bg-amber-400 text-slate-950 font-bold rounded text-xs">
              {isHQAdmin ? '總店監控 & 各分店獨立進銷存架構' : `${currentUser?.storeName || '分店'} 獨立進銷存作業`}
            </span>
            <span className="text-blue-200 text-xs font-mono">
              Taiwan Lottery Scratch Card WMS
            </span>
          </div>
          <h2 className="text-lg font-bold">
            {isHQAdmin ? '台灣彩券刮刮樂進銷存整合系統 (總店即時掌握各分店進貨與銷售)' : `台灣彩券刮刮樂門市進銷存 (${currentUser?.storeName})`}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-stretch md:self-auto">
          {isHQAdmin ? (
            <>
              <button
                onClick={() => onNavigateTab('purchases')}
                className="flex-1 md:flex-none px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Truck className="w-4 h-4" />
                <span>各店進貨驗收 (PO)</span>
              </button>
              <button
                onClick={() => onNavigateTab('sales')}
                className="flex-1 md:flex-none px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <TrendingUp className="w-4 h-4" />
                <span>POS 銷售收銀</span>
              </button>
              <button
                onClick={() => onNavigateTab('reports')}
                className="flex-1 md:flex-none px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <BarChart3 className="w-4 h-4" />
                <span>進銷存報表</span>
              </button>
              <button
                onClick={() => (onOpenStocktakeAudit ? onOpenStocktakeAudit() : onNavigateTab('admin_audit_logs'))}
                className="flex-1 md:flex-none px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 border border-slate-700 cursor-pointer whitespace-nowrap"
                title="檢視 scratch_stocktake_v1 與即時庫存差異並一鍵修正"
              >
                <Scale className="w-4 h-4 text-amber-400" />
                <span>盤點差異稽核</span>
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => onNavigateTab('purchases')}
                className="flex-1 md:flex-none px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Truck className="w-4 h-4" />
                <span>本店進貨驗收 (PO)</span>
              </button>
              <button
                onClick={() => onNavigateTab('sales')}
                className="flex-1 md:flex-none px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <TrendingUp className="w-4 h-4" />
                <span>門市櫃台收銀 (POS)</span>
              </button>
              <button
                onClick={() => onNavigateTab('reports')}
                className="flex-1 md:flex-none px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 border border-slate-700 cursor-pointer whitespace-nowrap"
              >
                <BarChart3 className="w-4 h-4 text-emerald-400" />
                <span>本店進銷存日報</span>
              </button>
              {canManageStoreSales && (
                <button
                  onClick={() => (onOpenStocktakeAudit ? onOpenStocktakeAudit() : onNavigateTab('reports'))}
                  className="flex-1 md:flex-none px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 border border-slate-700 cursor-pointer whitespace-nowrap"
                  title="檢視本店盤點與即時庫存差異並一鍵修正"
                >
                  <Scale className="w-4 h-4 text-amber-400" />
                  <span>盤點差異稽核</span>
                </button>
              )}
            </>
          )}

          {/* Toggle Barcode Workbench Button (預設收合隱藏，保持畫面簡潔友善) */}
          <button
            type="button"
            onClick={() => setShowBarcodeWorkbench(prev => !prev)}
            className={`flex-1 md:flex-none px-3 py-2 font-bold rounded-lg text-xs transition shadow-sm flex items-center justify-center gap-1.5 border ${
              showBarcodeWorkbench
                ? 'bg-indigo-600 text-white border-indigo-500 shadow-indigo-500/20'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
            title="條碼掃描與入庫測試工作台（收合/展開）"
          >
            <Barcode className="w-3.5 h-3.5" />
            <span>{showBarcodeWorkbench ? '隱藏條碼測試台' : '條碼測試台 (收合)'}</span>
          </button>
        </div>
      </div>

      {/* Zero State Alert Banner if currently empty */}
      {totalAllBooks === 0 && totalAllLooseTickets === 0 && sales.length === 0 && purchaseOrders.length === 0 && (
        <div className="p-4 bg-emerald-50/80 border border-emerald-300 rounded-xl flex items-center justify-between gap-3 text-xs text-emerald-950 shadow-xs">
          <div className="flex items-center gap-2.5">
            <span className="text-xl">✨</span>
            <div>
              <p className="font-bold text-emerald-950">目前系統資料庫已處於全新「完全清空」狀態（庫存 0 本、進貨 0 筆、銷售 0 筆）</p>
              <p className="text-emerald-800 text-[11px] mt-0.5">
                硬體掃描槍與 Web Serial 已待命，各分店或總店皆可隨時至「進貨驗收 (PO)」刷入彩券入庫，或點擊上方「📥 載入示範資料」載入範例。
              </p>
            </div>
          </div>
          <button
            onClick={() => onNavigateTab('purchases')}
            className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold rounded-lg text-xs shrink-0 shadow-2xs transition cursor-pointer"
          >
            開始進貨掃描 &rarr;
          </button>
        </div>
      )}

      {/* KPI Cards Grid (總店全域視圖 vs 分店專屬進銷存視圖) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        
        {isHQAdmin ? (
          <>
            {/* HQ KPI 1: 全體在席庫存本數 + 散張同步總數 */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span>全體彩券庫存總數 (總店同步視圖)</span>
                <div className="p-1.5 bg-blue-50 text-blue-700 rounded">
                  <Ticket className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <span className="text-2xl font-black text-slate-900 font-mono">{totalAllBooks.toLocaleString()}</span>
                <span className="text-xs text-slate-500 font-medium">本</span>
                <span className="text-xs font-mono text-slate-500">
                  (散張 <strong className="text-blue-700">{totalAllLooseTickets.toLocaleString()}</strong> 張)
                </span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-slate-600 font-mono">
                <span>總店: <strong className="text-blue-600">{totalHQBooks}本{totalHQLoose > 0 ? `/${totalHQLoose}張` : ''}</strong></span>
                <span>彰化: <strong className="text-purple-600">{totalBranchCBooks}本{totalBranchCLoose > 0 ? `/${totalBranchCLoose}張` : ''}</strong></span>
                <span>朝富: <strong className="text-emerald-600">{totalBranchABooks}本{totalBranchALoose > 0 ? `/${totalBranchALoose}張` : ''}</strong></span>
                <span>溪南: <strong className="text-amber-600">{totalBranchBBooks}本{totalBranchBLoose > 0 ? `/${totalBranchBLoose}張` : ''}</strong></span>
              </div>
            </div>

            {/* HQ KPI 2: 庫存總面額 (Face Value) */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span>全體彩券面額總值</span>
                <div className="p-1.5 bg-emerald-50 text-emerald-700 rounded">
                  <DollarSign className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xs text-slate-500 font-bold">NT$</span>
                <span className="text-2xl font-black text-slate-900 font-mono">{totalFaceValue.toLocaleString()}</span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span>批售成本約 90%:</span>
                <span className="font-mono font-bold text-slate-700">NT$ {Math.round(totalFaceValue * 0.9).toLocaleString()}</span>
              </div>
            </div>

            {/* HQ KPI 3: 全門市累計進貨驗收 (同步整本 PO + 散裝進貨) */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span>全門市累計進貨驗收 (總店/分店同步)</span>
                <div className="p-1.5 bg-amber-50 text-amber-700 rounded">
                  <Truck className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="text-2xl font-black text-amber-600 font-mono">
                  {allStoresInboundSummary.totalBooks}
                </span>
                <span className="text-xs text-slate-500 font-medium">本</span>
                {allStoresInboundSummary.looseTickets > 0 && (
                  <span className="text-xs font-mono font-bold text-emerald-700">
                    + 散裝 {allStoresInboundSummary.looseTickets} 張
                  </span>
                )}
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-slate-600 font-mono">
                {(() => {
                  const hqIn = getStoreSynchronizedInbound('HQ');
                  const chIn = getStoreSynchronizedInbound('BRANCH_C');
                  const cfIn = getStoreSynchronizedInbound('BRANCH_A');
                  const wrIn = getStoreSynchronizedInbound('BRANCH_B');
                  return (
                    <>
                      <span>總店: <strong className="text-blue-700">{hqIn.totalBooks}本{hqIn.looseTickets > 0 ? `/${hqIn.looseTickets}張` : ''}</strong></span>
                      <span>彰化: <strong className="text-purple-700">{chIn.totalBooks}本{chIn.looseTickets > 0 ? `/${chIn.looseTickets}張` : ''}</strong></span>
                      <span>朝富: <strong className="text-emerald-700">{cfIn.totalBooks}本{cfIn.looseTickets > 0 ? `/${cfIn.looseTickets}張` : ''}</strong></span>
                      <span>溪南: <strong className="text-amber-700">{wrIn.totalBooks}本{wrIn.looseTickets > 0 ? `/${wrIn.looseTickets}張` : ''}</strong></span>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* HQ KPI 4: 門市銷售與佣金獲利 */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span>全門市累計銷售 / 佣金利潤</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onNavigateTab('sales')}
                    className="px-2 py-0.5 text-[10px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition cursor-pointer whitespace-nowrap"
                    title="前往銷售單據修改金額或作廢回沖"
                  >
                    改帳明細
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetRevenueTargetStore('ALL');
                      setResetRevenueRestoreStock(false);
                      setIsResetRevenueModalOpen(true);
                    }}
                    className="px-2 py-0.5 text-[10px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded border border-rose-200 transition cursor-pointer whitespace-nowrap"
                    title="將全門市測試累計銷售歸零並解除彩券已售鎖定"
                  >
                    累計歸零
                  </button>
                </div>
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xs text-slate-500 font-bold">NT$</span>
                <span className="text-2xl font-black text-purple-700 font-mono tabular-nums">{totalSalesAmount.toLocaleString()}</span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-600">
                <span>10% 佣金收益:</span>
                <span className="font-mono font-bold text-emerald-600 tabular-nums">+NT$ {totalCommissionProfit.toLocaleString()}</span>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Branch KPI 1: 本店在席庫存本數 */}
            <div className="bg-white p-4 rounded-xl border border-emerald-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span className="font-bold text-emerald-900">{currentUser?.storeName || '分店'} 在席庫存本數</span>
                <div className="p-1.5 bg-emerald-50 text-emerald-700 rounded">
                  <Ticket className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-black text-emerald-700 font-mono">{branchStockBooks.toLocaleString()}</span>
                <span className="text-xs text-slate-500 font-medium">本</span>
                <span className="text-xs font-mono text-slate-400 font-normal">
                  (散張 {branchLooseTickets} 張)
                </span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-mono">
                <span>門市獨立進銷存庫存</span>
                <span className="text-emerald-600 font-bold">即時同步總店</span>
              </div>
            </div>

            {/* Branch KPI 2: 本店彩券在庫面額總值 */}
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span>{currentUser?.storeName || '分店'} 在席彩券面額總值</span>
                <div className="p-1.5 bg-blue-50 text-blue-700 rounded">
                  <DollarSign className="w-4 h-4" />
                </div>
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xs text-slate-500 font-bold">NT$</span>
                <span className="text-2xl font-black text-slate-900 font-mono">{branchFaceValue.toLocaleString()}</span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span>整本面額 + 散張總計</span>
                <span className="font-mono font-bold text-blue-700">{products.length} 款彩券品項</span>
              </div>
            </div>

            {/* Branch KPI 3: 本店累計自主進貨驗收 (同步整本 + 散裝進貨) */}
            <div className="bg-white p-4 rounded-xl border border-amber-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
                <span className="font-bold text-amber-900">{currentUser?.storeName || '本店'} 自主進貨驗收 (同步總店)</span>
                <div className="p-1.5 bg-amber-50 text-amber-700 rounded">
                  <Truck className="w-4 h-4" />
                </div>
              </div>
              {(() => {
                const myInbound = getStoreSynchronizedInbound(userStoreId);
                return (
                  <>
                    <div className="flex items-baseline gap-1.5 flex-wrap">
                      <span className="text-2xl font-black text-amber-600 font-mono">{myInbound.totalBooks}</span>
                      <span className="text-xs text-slate-500 font-medium">本</span>
                      {myInbound.looseTickets > 0 && (
                        <span className="text-xs font-mono font-bold text-emerald-700">
                          + 散裝 {myInbound.looseTickets} 張
                        </span>
                      )}
                    </div>
                    <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-600">
                      <span>進貨額 NT$ {myInbound.totalFaceValue.toLocaleString()}</span>
                      <button
                        onClick={() => onNavigateTab('purchases')}
                        className="text-indigo-600 hover:underline font-bold text-[10px] cursor-pointer"
                      >
                        前往進貨驗收 &rarr;
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Branch KPI 4: 本店零售業績 (支援店長直接修改單據金額或一鍵累計歸零清帳) */}
            <div className="bg-white p-4 rounded-xl border border-purple-200 shadow-2xs">
              <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2 gap-1">
                <span className="font-bold text-purple-900 truncate">{currentUser?.storeName || '分店'} 累計零售營收</span>
                {canManageStoreSales ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onNavigateTab('sales')}
                      className="px-2 py-0.5 text-[10px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition cursor-pointer whitespace-nowrap"
                      title="前往 POS 銷售單據修改金額或作廢單筆紀錄"
                    >
                      改帳/作廢
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetRevenueTargetStore(userStoreId);
                        setResetRevenueRestoreStock(false);
                        setIsResetRevenueModalOpen(true);
                      }}
                      className="px-2 py-0.5 text-[10px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded border border-rose-200 transition cursor-pointer whitespace-nowrap"
                      title="將本店測試累計零售營收歸零為 NT$ 0 並解除彩券已售鎖定"
                    >
                      累計歸零
                    </button>
                  </div>
                ) : (
                  <div className="p-1.5 bg-purple-50 text-purple-700 rounded">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                )}
              </div>
              <div className="flex items-baseline gap-1">
                <span className="text-xs text-slate-500 font-bold">NT$</span>
                <span className="text-2xl font-black text-purple-700 font-mono tabular-nums">{branchSalesAmount.toLocaleString()}</span>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-600">
                <span>本店 10% 佣金收益:</span>
                <span className="font-mono font-bold text-emerald-600 tabular-nums">+NT$ {branchCommissionProfit.toLocaleString()}</span>
              </div>
            </div>
          </>
        )}

      </div>

      {/* HQ Admin Real-Time Multi-Branch Inbound & Sales Monitoring Panel */}
      {isHQAdmin && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-blue-600 text-white rounded-lg shadow-2xs">
                <StoreIcon className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  總店即時監控：各分店目前進貨與銷售狀況總覽
                </h3>
                <p className="text-[11px] text-slate-500">
                  各分店（彰化店 ma-ch、朝富店 ma-c1、溪南店 ma-w）皆可自行進貨與 POS 銷售，總店於此即時掌握各店進貨本數、在庫水位與銷售業績
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigateTab('purchases')}
                className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-xs font-bold transition cursor-pointer"
              >
                查看各店進貨單明細 &rarr;
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('reports')}
                className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold transition cursor-pointer"
              >
                查看各店銷售報表 &rarr;
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {([
              {
                id: 'HQ' as StoreId,
                title: '總店總庫 (HQ)',
                account: 'admin',
                border: 'border-blue-200 bg-blue-50/30',
                badge: 'bg-blue-100 text-blue-800 border-blue-200',
                stockBooks: totalHQBooks,
                looseTickets: totalHQLoose
              },
              {
                id: 'BRANCH_C' as StoreId,
                title: '彰化店 (分店 C)',
                account: 'ma-ch',
                border: 'border-purple-200 bg-purple-50/30',
                badge: 'bg-purple-100 text-purple-800 border-purple-200',
                stockBooks: totalBranchCBooks,
                looseTickets: totalBranchCLoose
              },
              {
                id: 'BRANCH_A' as StoreId,
                title: '朝富店 (分店 A)',
                account: 'ma-c1',
                border: 'border-emerald-200 bg-emerald-50/30',
                badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
                stockBooks: totalBranchABooks,
                looseTickets: totalBranchALoose
              },
              {
                id: 'BRANCH_B' as StoreId,
                title: '溪南店 (分店 B)',
                account: 'ma-w',
                border: 'border-amber-200 bg-amber-50/30',
                badge: 'bg-amber-100 text-amber-800 border-amber-200',
                stockBooks: totalBranchBBooks,
                looseTickets: totalBranchBLoose
              }
            ]).map(st => {
              const storePOs = formalOrders.filter(po => (po.targetStore || 'HQ') === st.id);
              const stInbound = getStoreSynchronizedInbound(st.id);

              const stSales = activeAllSales.filter(s => s.storeId === st.id);
              const stSalesRevenue = stSales.reduce((acc, s) => acc + Number(s.totalAmount || 0), 0);
              const stSalesProfit = stSales.reduce((acc, s) => acc + Number(s.totalCommissionProfit ?? s.commissionEarned ?? 0), 0);

              return (
                <div key={st.id} className={`p-3.5 rounded-xl border ${st.border} space-y-2.5 shadow-2xs`}>
                  <div className="flex items-center justify-between">
                    <span className={`px-2 py-0.5 rounded text-xs font-bold border ${st.badge}`}>
                      {st.title}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500">
                      帳號: <strong className="text-slate-800">{st.account}</strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-center bg-white/90 p-2 rounded-lg border border-slate-200/80">
                    <div>
                      <div className="text-[10px] text-slate-500">目前庫存</div>
                      <div className="font-mono font-black text-xs text-slate-900 mt-0.5">
                        {st.stockBooks} 本
                      </div>
                      <div className="text-[9px] font-mono text-slate-400">散 {st.looseTickets} 張</div>
                    </div>
                    <div className="border-x border-slate-100 px-1">
                      <div className="text-[10px] text-slate-500">已進貨驗收</div>
                      <div className="font-mono font-black text-xs text-blue-700 mt-0.5">
                        {stInbound.totalBooks} 本
                      </div>
                      <div className="text-[9px] font-mono text-slate-500">
                        {stInbound.looseTickets > 0 ? `散裝+${stInbound.looseTickets}張` : `共 ${storePOs.length} 單`}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">累計銷售</div>
                      <div className="font-mono font-black text-xs text-purple-700 mt-0.5">
                        ${stSalesRevenue.toLocaleString()}
                      </div>
                      <div className="text-[9px] font-mono text-emerald-600 font-bold">
                        {stSales.length} 筆交易
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-600 font-mono pt-0.5">
                    <span>進貨額: <strong className="text-slate-800">${stInbound.totalFaceValue.toLocaleString()}</strong></span>
                    <span>佣金: <strong className="text-emerald-700">+${stSalesProfit.toLocaleString()}</strong></span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 台彩官方標準券號掃描錄入專區 (依使用者需求預設收合隱藏，保持畫面簡潔友善) */}
      {showBarcodeWorkbench && (
        <div className="bg-linear-to-r from-slate-900 via-indigo-950 to-blue-950 rounded-2xl p-4 text-white shadow-md border border-indigo-800/80 space-y-3 animate-fadeIn">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-blue-500/20 rounded-xl text-blue-300 border border-blue-400/30 shrink-0">
                  <Barcode className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black tracking-wide text-white flex flex-wrap items-center gap-2">
                    <span>台彩官方標準格式條碼掃描錄入 & 入庫工作台</span>
                    <span className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-blue-500/30 text-blue-200 border border-blue-400/40">
                      前 6 碼本號 - 後 3 碼張號
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                      硬體條碼槍即刷即錄
                    </span>
                  </h3>
                  <p className="text-xs text-indigo-200/90 mt-0.5">
                    支援掃描第 1 張或特例號段自動整本入庫（2000元掃 001 或 024 入庫 19 張；500元入庫 50 張；300/200/100元入庫 100 張；1000元入庫 25 張），並可直接更新條碼與修改名稱規格。
                  </p>
                </div>
              </div>
            </div>

            {/* 掃描槍 / 手動刷入輸入欄位與雙按鈕 */}
            <div className="flex-1 max-w-2xl">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type="text"
                    value={scanInputText}
                    onChange={(e) => setScanInputText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && scanInputText.trim()) {
                        e.preventDefault();
                        handleDirectInbound(scanInputText.trim());
                        setScanInputText('');
                      }
                    }}
                    placeholder="請用條碼槍刷入或鍵入券號 (如 082401-001 或 082401-024 或 024-049)..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-950/80 border border-indigo-500/50 rounded-xl text-xs font-mono font-bold text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-500/30 transition shadow-inner"
                  />
                  <ScanLine className="w-4 h-4 text-indigo-400 absolute left-3 top-2.5" />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={!scanInputText.trim()}
                    onClick={() => {
                      if (scanInputText.trim()) {
                        handleDirectInbound(scanInputText.trim());
                        setScanInputText('');
                      }
                    }}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95"
                    title="依台彩面額張數規則入庫 1 本（2000元掃001/024入庫19張、500元入庫50張、100元入庫100張）"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>驗收入庫 (+1本)</span>
                  </button>
                  <button
                    type="button"
                    disabled={!scanInputText.trim()}
                    onClick={() => {
                      if (scanInputText.trim()) {
                        handleProcessScannedBarcode(scanInputText.trim());
                        setScanInputText('');
                      }
                    }}
                    className="px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 shadow-sm cursor-pointer active:scale-95"
                    title="記錄彩券條碼，並開啟名稱與規格編輯"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>記錄並修改規格</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 快速模擬刷入測試鈕 (涵蓋 19張/50張/100張/25張 與 024-049 特例) */}
          <div className="pt-2 border-t border-indigo-900/60 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-indigo-300 font-bold flex items-center gap-1 text-[11px]">
              <Scan className="w-3.5 h-3.5 text-amber-400" />
              快速模擬條碼入庫：
            </span>
            <button
              type="button"
              onClick={() => handleDirectInbound('082401-001')}
              className="px-2 py-1 bg-rose-950/80 hover:bg-rose-900 text-rose-200 border border-rose-700/80 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 2,000元面額：掃描 001 計入入庫 19 張"
            >
              <span className="font-bold text-amber-300">$2,000</span>
              <span>掃001 (入庫19張)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDirectInbound('082401-024')}
              className="px-2 py-1 bg-rose-950/80 hover:bg-rose-900 text-rose-200 border border-rose-700/80 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 2,000元面額：掃描 024 計入入庫 19 張"
            >
              <span className="font-bold text-amber-300">$2,000</span>
              <span>掃024 (入庫19張)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDirectInbound('024-049')}
              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-600 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 2,000元特例號段 024-049：計入入庫 19 張"
            >
              <span>024-049 特例 (入庫19張)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDirectInbound('082701-001')}
              className="px-2 py-1 bg-amber-950/80 hover:bg-amber-900 text-amber-200 border border-amber-700/80 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 500元面額：每本 50 張，掃描 001 計入入庫 50 張"
            >
              <span className="font-bold text-amber-300">$500</span>
              <span>掃001 (入庫50張)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDirectInbound('088801-001')}
              className="px-2 py-1 bg-blue-950/80 hover:bg-blue-900 text-blue-200 border border-blue-700/80 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 100元面額：每本 100 張，掃描 001 計入入庫 100 張"
            >
              <span className="font-bold text-blue-300">$100</span>
              <span>掃001 (入庫100張)</span>
            </button>
            <button
              type="button"
              onClick={() => handleDirectInbound('082601-001')}
              className="px-2 py-1 bg-purple-950/80 hover:bg-purple-900 text-purple-200 border border-purple-700/80 rounded-lg text-[11px] font-mono transition flex items-center gap-1 cursor-pointer active:scale-95"
              title="模擬 1,000元面額：每本 25 張，掃描 001 計入入庫 25 張"
            >
              <span className="font-bold text-purple-300">$1,000</span>
              <span>掃001 (入庫25張)</span>
            </button>
          </div>
        </div>
      )}

      {syncStatusInfo.firestoreQuotaCircuitOpen && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              Firebase 雲端連線處於短暫保護模式（每 60 秒自動重連），系統已自動切換至「伺服器 ＋ 本機無損合併保護模式」，所有門市進貨與銷售資料皆安全保留不會遺失。若已完成 Firebase 升級，可點擊右側按鈕立即恢復雲端即時同步。
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                await api.syncAllFromCloud(true);
                if (onRefresh) await onRefresh();
              }}
              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] whitespace-nowrap transition cursor-pointer"
            >
              已升級 Firebase · 立即重連同步
            </button>
            <a
              href="https://console.firebase.google.com/project/gen-lang-client-0932776254/firestore/databases/ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee/data?openUpgradeDialog=true"
              target="_blank"
              rel="noopener noreferrer"
              className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] whitespace-nowrap transition"
            >
              檢視 Firebase 配額設定
            </a>
          </div>
        </div>
      )}

      {/* Multi-Store Architecture Breakdown Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/50">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <StoreIcon className="w-4 h-4 text-blue-600" />
                <span>三店刮刮樂現貨庫存矩陣（總店庫存 vs 分店庫存）</span>
              </h3>
              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                總店 ↔ 分店資料庫即時同步
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              各面額彩券在總店總庫、彰化店、朝富路分店、溪南分店的實體在席本數、散張與進貨驗收同步現況（共 {products.length} 款彩券）
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 新增彩券類型 & 清理重複/舊彩券 工具列 */}
            {canManageStoreSales && (
              <div className="flex flex-wrap items-center gap-1.5 mr-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddLotteryForm(prev => !prev);
                    setShowCleanDuplicatesPanel(false);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-2xs border ${
                    showAddLotteryForm
                      ? 'bg-indigo-700 text-white border-indigo-800'
                      : 'bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-600'
                  }`}
                  title="新增刮刮樂彩券類型並即時同步至總店與各分店資料庫"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddLotteryForm ? '收合新增彩券表單' : '新增彩券類型'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowCleanDuplicatesPanel(prev => !prev);
                    setShowAddLotteryForm(false);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border ${
                    cleanupCandidateCount > 0
                      ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                      : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-200'
                  }`}
                  title="檢查並清除重複期別或無庫存舊彩券，避免重複資料影響總店與分店資料庫"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                  <span>清理重複/舊彩券</span>
                  {cleanupCandidateCount > 0 && (
                    <span className="px-1.5 py-0.2 bg-amber-600 text-white rounded-md font-mono text-[10px]">
                      {cleanupCandidateCount}
                    </span>
                  )}
                </button>
              </div>
            )}

            {/* Denomination Filter Buttons */}
            <div className="flex items-center gap-1 overflow-x-auto pb-1 sm:pb-0 text-xs">
              <span className="text-slate-500 font-medium mr-1 text-[11px]">面額:</span>
              {denominations.map(denom => (
                <button
                  key={denom}
                  onClick={() => setSelectedDenomFilter(denom)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                    selectedDenomFilter === denom
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {denom === 'ALL' ? '全部' : `$${denom}`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 內嵌表單 1：新增彩券類型（防重複檢核 + 即時同步總店與分店資料庫） */}
        {showAddLotteryForm && canManageStoreSales && (
          <form
            onSubmit={handleCreateNewLotteryType}
            className="p-4 bg-indigo-50/70 border-b border-indigo-200 space-y-3 animate-in fade-in-50"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-indigo-600 text-white text-[11px] font-bold">
                  新增彩券類型
                </span>
                <span className="text-xs text-slate-700 font-medium">
                  建立後初始庫存預設為 0 本 0 張，並自動即時同步至總店、彰化店、朝富店與溪南店資料庫（嚴格攔截重複期別與同名彩券）
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowAddLotteryForm(false)}
                className="text-slate-500 hover:text-slate-800 text-xs font-bold px-2 py-0.5 cursor-pointer"
              >
                ✕ 關閉
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  4 碼期別代號 <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  value={newGameNo}
                  onChange={e => setNewGameNo(e.target.value)}
                  placeholder="例如: 5175"
                  maxLength={6}
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-indigo-600"
                />
                {draftDupByGameNo && (
                  <p className="text-[10px] text-rose-600 font-bold mt-1">
                    ⚠️ 期別 [{draftDupByGameNo.gameNo}] 已存在：{draftDupByGameNo.name}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  刮刮樂彩券名稱 <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  value={newLotteryName}
                  onChange={e => setNewLotteryName(e.target.value)}
                  placeholder="例如: 金馬報喜"
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:outline-none focus:border-indigo-600"
                />
                {draftDupByName && (
                  <p className="text-[10px] text-rose-600 font-bold mt-1">
                    ⚠️ 同面額已存在同名彩券：[{draftDupByName.gameNo}期] {draftDupByName.name}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  單張面額（自動帶入每本張數）
                </label>
                <select
                  value={newLotteryDenom}
                  onChange={e => setNewLotteryDenom(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-indigo-600"
                >
                  {[100, 200, 300, 500, 1000, 2000].map(d => (
                    <option key={d} value={d}>
                      ${d} 元（每本 {getStandardTicketsPerBook(d)} 張 / 整本 ${(d * getStandardTicketsPerBook(d)).toLocaleString()}）
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  頭獎與規格說明（選填）
                </label>
                <input
                  type="text"
                  value={newLotteryTopPrize}
                  onChange={e => setNewLotteryTopPrize(e.target.value)}
                  placeholder="例如: 頭獎 200 萬元"
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:border-indigo-600"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  標準券號樣本（選填，可空白自動產生）
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newLotteryBarcode}
                    onChange={e => setNewLotteryBarcode(e.target.value)}
                    placeholder={`${normalizedDraftGameNo && /^\d{4}$/.test(normalizedDraftGameNo) ? normalizedDraftGameNo : '5175'}01-001`}
                    className="flex-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-600"
                  />
                  <button
                    type="submit"
                    disabled={isCreatingLottery || Boolean(draftDupByGameNo) || Boolean(draftDupByName)}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition shadow-xs whitespace-nowrap cursor-pointer"
                  >
                    {isCreatingLottery ? '同步建立中...' : '確認新增'}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* 內嵌面板 2：清理重複彩券與舊彩券（無損合併庫存 + 永久墓碑防復活同步） */}
        {showCleanDuplicatesPanel && canManageStoreSales && (
          <div className="p-4 bg-amber-50/80 border-b border-amber-200 space-y-3 animate-in fade-in-50 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-bold text-amber-950 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-amber-600" />
                  <span>資料庫彩券主檔去重與舊彩券清理（總店與各分店同步生效）</span>
                </div>
                <p className="text-[11px] text-amber-900">
                  偵測到重複期別/同名彩券 <strong className="font-mono">{duplicateDiagnostics.duplicatePairs.length}</strong> 組、0 庫存舊預設彩券 <strong className="font-mono">{duplicateDiagnostics.zeroStockSampleProducts.length}</strong> 款。清理後將寫入雲端刪除紀錄，舊彩券不會再次復活。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCleanDuplicatesPanel(false)}
                className="text-slate-500 hover:text-slate-800 font-bold px-2 py-0.5 cursor-pointer"
              >
                ✕ 關閉
              </button>
            </div>

            {duplicateDiagnostics.duplicatePairs.length > 0 && (
              <div className="bg-white/90 rounded-lg border border-amber-200 p-2.5 space-y-1">
                <div className="font-bold text-slate-800 text-[11px]">待自動無損合併之重複彩券：</div>
                {duplicateDiagnostics.duplicatePairs.map((pair, idx) => {
                  const dupItem = pair.source || pair.duplicate;
                  const keepItem = pair.target || pair.keep;
                  if (!dupItem || !keepItem) return null;
                  return (
                    <div key={idx} className="text-[11px] text-slate-700 font-mono flex flex-wrap items-center gap-1.5">
                      <span className="px-1.5 py-0.5 bg-rose-50 text-rose-700 border border-rose-200 rounded">
                        移除重複 [{dupItem?.gameNo || '----'}期] {dupItem?.name || '未知品項'} (${dupItem?.denomination ?? 0})
                      </span>
                      <span>&rarr;</span>
                      <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                        保留並歸戶 [{keepItem?.gameNo || '----'}期] {keepItem?.name || '未知品項'} (${keepItem?.denomination ?? 0})
                      </span>
                      <span className="text-slate-500 font-sans">({pair.reason})</span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-slate-800 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={cleanIncludeZeroStockSamples}
                  onChange={e => setCleanIncludeZeroStockSamples(e.target.checked)}
                  className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                />
                <span>
                  一併刪除全門市皆為 0 本 0 張之舊預設樣張彩券（共 {duplicateDiagnostics.zeroStockSampleProducts.length} 款：{duplicateDiagnostics.zeroStockSampleProducts.map(s => `${s?.gameNo || '----'}期 ${s?.name || ''}`).slice(0, 4).join('、') || '無'}{duplicateDiagnostics.zeroStockSampleProducts.length > 4 ? '…' : ''}）
                </span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCleanDuplicatesPanel(false)}
                  className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg font-medium cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={isCleaningDuplicates}
                  onClick={handleRunCleanDuplicates}
                  className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-lg font-bold shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isCleaningDuplicates ? '清理同步中...' : '立即清理並同步全店資料庫'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-100/75 text-slate-600 font-semibold">
                <th className="py-2.5 px-3 min-w-[210px]">
                  <div className="flex items-center gap-1.5 text-slate-900 font-bold">
                    <Barcode className="w-4 h-4 text-indigo-600" />
                    <span>期別 / 台彩官方標準券號</span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-normal">
                    前 6 碼本號 - 後 3 碼張號 (掃碼直接記錄)
                  </div>
                </th>
                <th className="py-2.5 px-3 min-w-[250px]">
                  <div className="flex items-center gap-1.5 text-slate-900 font-bold">
                    <Pencil className="w-4 h-4 text-blue-600" />
                    <span>刮刮樂名稱與規格</span>
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-normal px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200">
                      <span>可修改</span>
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-normal">
                    掃碼後自動進入編輯名稱與頭獎規格
                  </div>
                </th>
                <th className="py-2.5 px-3 text-center min-w-[140px]">
                  <div className="flex items-center justify-center gap-1 text-slate-900 font-bold">
                    <DollarSign className="w-3.5 h-3.5 text-amber-600" />
                    <span>單張面額</span>
                    <span className="inline-flex items-center gap-0.5 text-[10px] font-normal px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                      <span>可修改</span>
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-normal">
                    點擊面額可直接修改
                  </div>
                </th>
                <th className="py-2.5 px-3 text-center min-w-[130px]">
                  <div className="text-slate-900 font-bold">每本張數</div>
                  <div className="text-[10px] text-slate-500 font-normal">
                    2000元19張 / 1000元25張 / 500元50張
                  </div>
                </th>
                <th className="py-2.5 px-3 text-right">整本面額</th>
                {isHQAdmin ? (
                  <>
                    <th className="py-2.5 px-3 text-center bg-blue-50/70 border-x border-blue-100 text-blue-900 font-bold">
                      <div className="flex items-center justify-center gap-1">
                        <span>總店總庫 (HQ)</span>
                        <button
                          type="button"
                          onClick={() => handleOpenStoreStockAdjustModal('HQ')}
                          className="px-1.5 py-0.5 bg-blue-600 hover:bg-blue-500 text-white rounded text-[10px] font-bold transition cursor-pointer"
                          title="調整總店總庫在席庫存並同步雲端資料庫"
                        >
                          調整
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3 text-center bg-purple-50/70 border-r border-purple-100 text-purple-900 font-bold">
                      <div className="flex items-center justify-center gap-1">
                        <span>彰化店 (ma-ch)</span>
                        <button
                          type="button"
                          onClick={() => handleOpenStoreStockAdjustModal('BRANCH_C')}
                          className="px-1.5 py-0.5 bg-purple-600 hover:bg-purple-500 text-white rounded text-[10px] font-bold transition cursor-pointer"
                          title="調整彰化店在席庫存並同步雲端資料庫"
                        >
                          調整
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3 text-center bg-emerald-50/70 border-r border-emerald-100 text-emerald-900 font-bold">
                      <div className="flex items-center justify-center gap-1">
                        <span>朝富店 (ma-c1)</span>
                        <button
                          type="button"
                          onClick={() => handleOpenStoreStockAdjustModal('BRANCH_A')}
                          className="px-1.5 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold transition cursor-pointer"
                          title="調整朝富店在席庫存並同步雲端資料庫"
                        >
                          調整
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3 text-center bg-amber-50/70 border-r border-amber-100 text-amber-900 font-bold">
                      <div className="flex items-center justify-center gap-1">
                        <span>溪南店 (ma-w)</span>
                        <button
                          type="button"
                          onClick={() => handleOpenStoreStockAdjustModal('BRANCH_B')}
                          className="px-1.5 py-0.5 bg-amber-600 hover:bg-amber-500 text-white rounded text-[10px] font-bold transition cursor-pointer"
                          title="調整溪南店在席庫存並同步雲端資料庫"
                        >
                          調整
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3 text-center">在途本數</th>
                    <th className="py-2.5 px-3 text-center min-w-[125px]">
                      <div className="flex items-center justify-center gap-1 text-slate-900 font-bold">
                        <span>全體本數</span>
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-normal px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200">
                          可修改
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 font-normal">
                        點擊本數可直接修改
                      </div>
                    </th>
                  </>
                ) : (
                  <>
                    <th className="py-2.5 px-3 text-center bg-emerald-50/90 border-x border-emerald-200 text-emerald-950 font-bold min-w-[165px]">
                      <div className="flex items-center justify-center gap-1.5 flex-wrap">
                        <span>{currentUser?.storeName || '本店'} 在席庫存</span>
                        {canAdjustStoreStock && (
                          <button
                            type="button"
                            onClick={() => handleOpenStoreStockAdjustModal(userStoreId)}
                            className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold shadow-2xs transition cursor-pointer inline-flex items-center gap-0.5"
                            title="調整本店在席庫存（整本本數 + 拆零散張）並同步寫入雲端資料庫"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                            <span>調整</span>
                          </button>
                        )}
                      </div>
                      <div className="text-[10px] text-emerald-800 font-normal mt-0.5">本數 + 拆零散張</div>
                    </th>
                    <th className="py-2.5 px-3 text-center bg-blue-50/80 border-r border-blue-200 text-blue-950 font-bold min-w-[125px]">
                      本店進貨驗收
                      <div className="text-[10px] text-blue-800 font-normal">自主採購已驗收本數</div>
                    </th>
                    <th className="py-2.5 px-3 text-right font-bold text-slate-900 min-w-[120px]">
                      本店在庫面額
                      <div className="text-[10px] text-slate-500 font-normal">整本+散張小計</div>
                    </th>
                  </>
                )}
                <th className="py-2.5 px-3 text-center">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredProducts.map(prod => {
                const isHQAlert = prod.stockHQ.books <= prod.safetyStockBooks;
                const totalBooks = prod.stockHQ.books + (prod.stockBranchC?.books || 0) + prod.stockBranchA.books + prod.stockBranchB.books + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0);
                const totalLooseAllStores =
                  (prod.stockHQ?.looseTickets || 0) +
                  (prod.stockBranchC?.looseTickets || 0) +
                  (prod.stockBranchA?.looseTickets || 0) +
                  (prod.stockBranchB?.looseTickets || 0);
                const isCurrentEditing = editingProdId === prod.id;
                const isBarcodeEditing = editingBarcodeProdId === prod.id;

                const normalizedTypingGameNo = isBarcodeEditing ? normalizeImeBarcodeCharacters(editGameNo).trim() : '';
                const dupTargetProd = isBarcodeEditing && normalizedTypingGameNo
                  ? orderedAllProducts.find(p => p.id !== prod.id && p.gameNo === normalizedTypingGameNo)
                  : undefined;
                const sameNameOfficialProd = !dupTargetProd
                  ? orderedAllProducts.find(
                      p =>
                        p.id !== prod.id &&
                        p.status !== 'discontinued' &&
                        !isLegacyPlaceholderProduct(p) &&
                        Number(p.denomination) === Number(prod.denomination) &&
                        normalizeScratchGameTitle(p.name) !== '' &&
                        normalizeScratchGameTitle(p.name) === normalizeScratchGameTitle(prod.name)
                    )
                  : undefined;
                const mergeSuggestionTarget = dupTargetProd || sameNameOfficialProd;

                return (
                  <tr 
                    key={prod.id} 
                    id={`prod-row-${prod.id}`}
                    className={`transition duration-150 ${
                      isCurrentEditing || isBarcodeEditing 
                        ? 'bg-blue-50/70 ring-2 ring-blue-500 ring-inset shadow-xs' 
                        : 'hover:bg-slate-50/80'
                    }`}
                  >
                    {/* 期別 / 台彩官方標準券號 (支援條碼槍掃入 + 使用者自行修改期數 + 合併重複錯期項 + 確認按鍵) */}
                    <td className="py-2.5 px-3 align-top">
                      {isBarcodeEditing ? (
                        <div className="space-y-2 p-3 bg-white rounded-xl border-2 border-indigo-500 shadow-lg animate-in fade-in-50 min-w-[285px]">
                          <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
                            <span className="text-xs font-bold text-indigo-800 flex items-center gap-1.5">
                              <Barcode className="w-4 h-4 text-indigo-600" />
                              <span>修改彩券期數與券號</span>
                            </span>
                            <span className="text-[10px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded font-mono font-bold">
                              ${prod.denomination} 元券
                            </span>
                          </div>

                          {/* 期數代碼輸入 (可自行修改) */}
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <label className="text-[11px] font-bold text-slate-700">
                                彩券期數 (Game No)：
                              </label>
                              <span className="text-[10px] text-indigo-600 font-medium">4 碼數字（如 5171）</span>
                            </div>
                            <input
                              type="text"
                              value={editGameNo}
                              onChange={e => setEditGameNo(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleSaveEditBarcode(prod.id);
                                if (e.key === 'Escape') handleCancelEditBarcode();
                              }}
                              placeholder="如: 5171, 5172, 0824..."
                              maxLength={10}
                              className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-indigo-600 focus:outline-none"
                            />
                          </div>

                          {/* 偵測到同名或已存在正確期別（如 0406 獎金射手 -> 5171 (200元)獎金射手）時提供一鍵無損合併 */}
                          {mergeSuggestionTarget && canManageStoreSales && (
                            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 space-y-1.5">
                              <div className="text-[11px] text-amber-950 font-semibold leading-snug">
                                系統已有正式期別 <span className="font-mono font-bold">[{mergeSuggestionTarget.gameNo}期]</span>「{mergeSuggestionTarget.name}」：
                              </div>
                              <button
                                type="button"
                                disabled={isBarcodeSaving}
                                onClick={() => handleMergeIntoTargetProduct(prod.id, mergeSuggestionTarget.id, editBarcode)}
                                className="w-full px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-2xs cursor-pointer"
                              >
                                <GitMerge className="w-3.5 h-3.5 shrink-0" />
                                <span>一鍵合併至 [{mergeSuggestionTarget.gameNo}期] {mergeSuggestionTarget.name}</span>
                              </button>
                              <p className="text-[10px] text-amber-800">
                                自動將此列在席本數、散張與單據歸戶至 {mergeSuggestionTarget.gameNo} 期並移除錯誤期數列
                              </p>
                            </div>
                          )}

                          {/* 台彩標準券號輸入 (支援條碼槍直接掃入) */}
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <label className="text-[11px] font-bold text-slate-700">
                                台彩標準券號 (本號-張號)：
                              </label>
                              <span className="text-[10px] text-emerald-600 flex items-center gap-0.5">
                                <ScanLine className="w-2.5 h-2.5" />
                                <span>支援條碼槍掃入</span>
                              </span>
                            </div>
                            <div className="relative">
                              <input
                                type="text"
                                value={editBarcode}
                                onChange={e => setEditBarcode(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter') handleSaveEditBarcode(prod.id);
                                  if (e.key === 'Escape') handleCancelEditBarcode();
                                }}
                                placeholder="如: 082701-001 或 123456-001"
                                className="w-full pl-7 pr-2 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-indigo-600 focus:outline-none"
                                autoFocus
                              />
                              <Barcode className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-2.5" />
                            </div>
                            <p className="text-[10px] text-slate-500 mt-0.5">
                              格式：6碼本號-3碼張號（如 123456-001 或 082401-001）
                            </p>
                          </div>

                          {/* 依期數快捷換算按鈕 */}
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                const clean = editGameNo.trim().padStart(4, '0');
                                setEditBarcode(`${clean}01-001`);
                                soundManager.playBeep();
                              }}
                              className="text-[10px] px-2 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded border border-indigo-200 transition cursor-pointer"
                              title="依當前期數自動帶入標準格式"
                            >
                              ⚡ 依期數換算 ({editGameNo || '0827'}01-001)
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditBarcode('123456-001');
                                soundManager.playBeep();
                              }}
                              className="text-[10px] px-2 py-0.5 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded border border-amber-200 transition cursor-pointer"
                              title="帶入附檔樣張券號 123456-001"
                            >
                              附檔樣張 123456-001
                            </button>
                          </div>

                          {/* 修改後確認按鍵、誤建刪除按鍵 & 取消按鍵 */}
                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-100">
                            {canManageStoreSales && totalBooks === 0 && totalLooseAllStores === 0 ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteMiscreatedProduct(prod)}
                                disabled={isBarcodeSaving}
                                className={`px-2 py-1 rounded text-[11px] font-bold transition flex items-center gap-1 cursor-pointer border ${
                                  confirmDeleteProdId === prod.id
                                    ? 'bg-rose-600 text-white border-rose-700'
                                    : 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                                }`}
                                title="刪除此誤建空庫存品項"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>{confirmDeleteProdId === prod.id ? '點此確認刪除' : '刪除誤建項'}</span>
                              </button>
                            ) : (
                              <span />
                            )}

                            <div className="flex items-center gap-1.5 ml-auto">
                              <button
                                type="button"
                                onClick={handleCancelEditBarcode}
                                disabled={isBarcodeSaving}
                                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-medium transition flex items-center gap-1 border border-slate-300"
                              >
                                <X className="w-3.5 h-3.5 text-slate-500" />
                                <span>取消</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditBarcode(prod.id)}
                                disabled={isBarcodeSaving}
                                className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded text-xs font-bold transition flex items-center gap-1 shadow-xs disabled:opacity-50 cursor-pointer"
                                title="確認並儲存此期數與券號"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>{isBarcodeSaving ? '儲存中...' : '確認修改'}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="group/barcode flex items-start justify-between gap-2 min-w-[170px]">
                          <div 
                            onClick={() => handleStartEditBarcode(prod)}
                            className="cursor-pointer group-hover/barcode:bg-indigo-50/60 p-1 -m-1 rounded-lg transition"
                            title="點擊可自行修改期數與券號"
                          >
                            <div className="font-mono font-bold text-slate-900 flex items-center gap-1.5">
                              <span className="text-sm font-black text-slate-900">{prod.gameNo}</span>
                              <span className="text-xs font-medium text-slate-500">期</span>
                            </div>
                            <div className="font-mono text-xs text-slate-700 flex items-center gap-1 mt-0.5 group-hover/barcode:text-indigo-700">
                              <Barcode className="w-3.5 h-3.5 text-slate-500 group-hover/barcode:text-indigo-500 shrink-0" />
                              <span className="font-bold tracking-tight">{prod.barcode}</span>
                            </div>
                          </div>

                          {/* 修改/掃碼按鍵 (全體使用者皆可修改期數) */}
                          <button
                            type="button"
                            onClick={() => handleStartEditBarcode(prod)}
                            className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded text-xs font-semibold transition flex items-center gap-1 shrink-0 shadow-2xs cursor-pointer active:scale-95"
                            title="點擊以修改期數代碼或台彩官方券號"
                          >
                            <Pencil className="w-3 h-3 text-indigo-600" />
                            <span>修改</span>
                          </button>
                        </div>
                      )}
                    </td>

                    {/* 刮刮樂名稱與規格 (可修改欄位 + 總店 Admin 權限管制 + 確認修改按鍵) */}
                    <td className="py-2.5 px-3 align-top">
                      {isCurrentEditing ? (
                        <div className="space-y-1.5 p-2 bg-white rounded-lg border-2 border-blue-500 shadow-md animate-in fade-in-50 min-w-[260px]">
                          <div className="flex items-center justify-between pb-1 border-b border-slate-100">
                            <span className="text-[11px] font-bold text-blue-800 flex items-center gap-1">
                              <Pencil className="w-3 h-3 text-blue-600" />
                              <span>編輯名稱與規格</span>
                            </span>
                            <span className="text-[10px] text-slate-500 font-mono">期別 {prod.gameNo}</span>
                          </div>

                          <div>
                            <label className="text-[10px] font-bold text-slate-600 block mb-0.5">
                              刮刮樂名稱：
                            </label>
                            <input
                              type="text"
                              value={editName}
                              onChange={e => setEditName(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleSaveEdit(prod.id);
                                if (e.key === 'Escape') handleCancelEdit();
                              }}
                              placeholder="輸入刮刮樂名稱..."
                              className="w-full px-2 py-1 bg-slate-50 border border-slate-300 rounded text-xs font-bold text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                              autoFocus
                            />
                          </div>

                          {/* 單張面額選擇 (連動每本張數) */}
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <label className="text-[10px] font-bold text-slate-600">
                                單張面額 (連動每本張數)：
                              </label>
                              <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                                每本 {getStandardTicketsPerBook(editDenomValue)} 張
                              </span>
                            </div>
                            <div className="grid grid-cols-6 gap-1">
                              {[2000, 1000, 500, 300, 200, 100].map(d => (
                                <button
                                  key={d}
                                  type="button"
                                  onClick={() => setEditDenomValue(d)}
                                  className={`py-1 rounded text-xs font-mono font-bold transition cursor-pointer ${
                                    editDenomValue === d
                                      ? 'bg-amber-600 text-white shadow-xs'
                                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200'
                                  }`}
                                >
                                  ${d}
                                </button>
                              ))}
                            </div>
                            <div className="text-[10px] text-slate-500 mt-1 bg-slate-50 p-1.5 rounded border border-slate-200 leading-tight">
                              {editDenomValue === 2000 && (
                                <span className="text-rose-700 font-semibold">
                                  ★ 2,000元面額：每本 19 張（張號 001~019，024-049等亦累計入庫19張），整本面額 NT$ {(2000 * 19).toLocaleString()}
                                </span>
                              )}
                              {editDenomValue === 1000 && (
                                <span className="text-purple-700 font-semibold">
                                  ★ 1,000元面額：每本 25 張（張號 001~025），整本面額 NT$ {(1000 * 25).toLocaleString()}
                                </span>
                              )}
                              {editDenomValue === 500 && (
                                <span className="text-amber-700 font-semibold">
                                  ★ 500元面額：每本 50 張（張號 001~050），整本面額 NT$ {(500 * 50).toLocaleString()}
                                </span>
                              )}
                              {(editDenomValue === 300 || editDenomValue === 200 || editDenomValue === 100) && (
                                <span className="text-blue-700 font-semibold">
                                  ★ {editDenomValue}元面額：每本 100 張（張號 001~100），整本面額 NT$ {(editDenomValue * 100).toLocaleString()}
                                </span>
                              )}
                            </div>
                          </div>

                          <div>
                            <label className="text-[10px] font-bold text-slate-600 block mb-0.5">
                              規格與頭獎說明：
                            </label>
                            <input
                              type="text"
                              value={editTopPrize}
                              onChange={e => setEditTopPrize(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') handleSaveEdit(prod.id);
                                if (e.key === 'Escape') handleCancelEdit();
                              }}
                              placeholder="輸入規格說明 (如: 2,000 萬元 (8個 + 賓士車 + 100萬))..."
                              className="w-full px-2 py-1 bg-slate-50 border border-slate-300 rounded text-xs text-slate-700 focus:bg-white focus:border-blue-600 focus:outline-none font-mono"
                            />
                          </div>

                          {/* 修改後確認按鍵 & 取消按鍵 */}
                          <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-slate-100">
                            <button
                              type="button"
                              onClick={handleCancelEdit}
                              disabled={isSaving}
                              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-medium transition flex items-center gap-1 border border-slate-300"
                            >
                              <X className="w-3.5 h-3.5 text-slate-500" />
                              <span>取消</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEdit(prod.id)}
                              disabled={isSaving}
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded text-xs font-bold transition flex items-center gap-1 shadow-2xs disabled:opacity-50"
                              title="確認並儲存修改名稱與規格"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isSaving ? '儲存中...' : '確認修改'}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="group/item flex items-start justify-between gap-2 min-w-[200px]">
                          <div>
                            <div className="font-semibold text-slate-900">
                              {prod.name}
                            </div>
                            <div className="text-[10px] text-slate-500 mt-0.5 leading-tight">
                              {prod.topPrize || '未設定規格說明'}
                            </div>
                          </div>

                          {/* 修改按鈕 */}
                          <button
                            type="button"
                            onClick={() => handleStartEdit(prod)}
                            className="px-2 py-0.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded text-[11px] font-semibold transition flex items-center gap-1 shrink-0 shadow-2xs cursor-pointer active:scale-95"
                            title="點擊修改此刮刮樂名稱與規格"
                          >
                            <Pencil className="w-3 h-3 text-blue-600" />
                            <span>修改</span>
                          </button>
                        </div>
                      )}
                    </td>

                    {/* 單張面額 (可修改欄位 + 自動連動每本張數) */}
                    <td className="py-2.5 px-3 text-center align-top">
                      {editingDenomProdId === prod.id ? (
                        <div className="p-2 bg-amber-50/95 border-2 border-amber-400 rounded-lg shadow-md min-w-[170px] space-y-1.5 text-left animate-in fade-in-50">
                          <div className="flex items-center justify-between text-[11px] font-bold text-amber-900 border-b border-amber-200 pb-1">
                            <span className="flex items-center gap-1">
                              <DollarSign className="w-3.5 h-3.5 text-amber-600" />
                              <span>修改單張面額</span>
                            </span>
                            <button
                              type="button"
                              onClick={handleCancelEditDenom}
                              className="text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="grid grid-cols-3 gap-1">
                            {[2000, 1000, 500, 300, 200, 100].map(d => (
                              <button
                                key={d}
                                type="button"
                                onClick={() => setEditDenomValue(d)}
                                className={`py-1 rounded text-xs font-mono font-bold transition cursor-pointer ${
                                  editDenomValue === d
                                    ? 'bg-amber-600 text-white shadow-xs'
                                    : 'bg-white text-slate-700 border border-slate-300 hover:bg-amber-100'
                                }`}
                              >
                                ${d}
                              </button>
                            ))}
                          </div>

                          <div className="text-[10px] text-slate-600 bg-white/90 p-1.5 rounded border border-amber-200 leading-tight">
                            <div>每本張數：<strong className="text-amber-800 font-bold">{getStandardTicketsPerBook(editDenomValue)} 張/本</strong></div>
                            <div>整本面額：<strong className="text-slate-800 font-bold">NT$ ${(editDenomValue * getStandardTicketsPerBook(editDenomValue)).toLocaleString()}</strong></div>
                            {editDenomValue === 2000 && (
                              <div className="text-[9px] text-rose-700 font-semibold mt-0.5">
                                ※ 2,000每本19張（張號001~019，如024-049也累計紀錄入庫19張）
                              </div>
                            )}
                          </div>

                          <div className="flex items-center justify-end gap-1 pt-1 border-t border-amber-200">
                            <button
                              type="button"
                              onClick={handleCancelEditDenom}
                              disabled={isDenomSaving}
                              className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-medium border border-slate-300 transition cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveDenom(prod.id, editDenomValue)}
                              disabled={isDenomSaving}
                              className="px-2.5 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-xs font-bold transition flex items-center gap-0.5 shadow-xs cursor-pointer disabled:opacity-50"
                              title="確認儲存此面額"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isDenomSaving ? '儲存中' : '儲存'}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="inline-flex flex-col items-center group/denom">
                          <button
                            type="button"
                            onClick={() => handleStartEditDenom(prod)}
                            className={`px-2.5 py-1 rounded font-mono font-bold text-xs hover:ring-2 hover:ring-amber-400 hover:shadow-xs transition flex items-center gap-1 cursor-pointer active:scale-95 ${
                              prod.denomination === 2000 ? 'bg-rose-100 text-rose-800 border border-rose-200 hover:bg-rose-200' :
                              prod.denomination === 1000 ? 'bg-purple-100 text-purple-800 border border-purple-200 hover:bg-purple-200' :
                              prod.denomination === 500 ? 'bg-amber-100 text-amber-800 border border-amber-200 hover:bg-amber-200' :
                              'bg-blue-100 text-blue-800 border border-blue-200 hover:bg-blue-200'
                            }`}
                            title="點擊修改單張面額 (將自動重新計算每本張數與整本面額)"
                          >
                            <span>${prod.denomination}</span>
                            <Pencil className="w-2.5 h-2.5 text-slate-500 group-hover/denom:text-amber-800 opacity-70 group-hover/denom:opacity-100" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditDenom(prod)}
                            className="text-[10px] text-slate-400 group-hover/denom:text-amber-700 mt-0.5 transition cursor-pointer hover:underline"
                          >
                            點擊修改
                          </button>
                        </div>
                      )}
                    </td>

                    {/* 每本張數 (顯示台彩官方張號區間規則) */}
                    <td className="py-2.5 px-3 text-center align-top font-mono">
                      <div className="font-bold text-slate-800 text-xs">
                        {prod.ticketsPerBook} 張/本
                      </div>
                      {prod.denomination === 2000 ? (
                        <div className="text-[10px] text-rose-800 bg-rose-50 px-1.5 py-0.5 rounded mt-0.5 border border-rose-200 leading-tight">
                          <span className="font-semibold">001~019</span>
                          <div className="text-[9px] text-rose-700 font-sans mt-0.5 font-medium">
                            掃001或024入庫19張<br/>(024-049亦累計19張)
                          </div>
                        </div>
                      ) : prod.denomination === 1000 ? (
                        <div className="text-[10px] text-purple-800 bg-purple-50 px-1.5 py-0.5 rounded mt-0.5 border border-purple-200 leading-tight">
                          <span className="font-semibold">001~025</span>
                          <div className="text-[9px] text-purple-700 font-sans mt-0.5 font-medium">
                            每本25張，掃001入庫25張
                          </div>
                        </div>
                      ) : prod.denomination === 500 ? (
                        <div className="text-[10px] text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded mt-0.5 border border-amber-200 leading-tight">
                          <span className="font-semibold">001~050</span>
                          <div className="text-[9px] text-amber-700 font-sans mt-0.5 font-medium">
                            每本50張，掃001入庫50張
                          </div>
                        </div>
                      ) : (
                        <div className="text-[10px] text-blue-800 bg-blue-50 px-1.5 py-0.5 rounded mt-0.5 border border-blue-200 leading-tight">
                          <span className="font-semibold">001~100</span>
                          <div className="text-[9px] text-blue-700 font-sans mt-0.5 font-medium">
                            每本100張，掃001入庫100張
                          </div>
                        </div>
                      )}
                    </td>

                    {/* 整本面額 */}
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-800 align-top">
                      <div>${(safeNum(prod.bookPrice) || (safeNum(prod.denomination) * safeNum(prod.ticketsPerBook))).toLocaleString()}</div>
                      <div className="text-[10px] text-slate-400 font-normal">
                        成本 ${(safeNum(prod.costPerBook) || Math.round((safeNum(prod.bookPrice) || (safeNum(prod.denomination) * safeNum(prod.ticketsPerBook))) * 0.9)).toLocaleString()}
                      </div>
                    </td>

                    {isHQAdmin ? (
                      <>
                        {/* HQ Stock */}
                        <td className="py-2.5 px-3 text-center bg-blue-50/40 border-x border-blue-100">
                          <div className="font-mono font-bold text-sm text-blue-700">{safeNum(prod.stockHQ?.books)} 本</div>
                          <div className="text-[10px] text-slate-500 font-mono">散 {safeNum(prod.stockHQ?.looseTickets)} 張</div>
                          {isHQAlert && (
                            <span className="text-[9px] text-rose-600 font-bold bg-rose-50 px-1 rounded border border-rose-200 block mt-0.5">
                              低於安全量
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenStoreStockAdjustModal('HQ', prod.id)}
                            className="mt-1 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 hover:bg-blue-100 border border-blue-200 rounded transition cursor-pointer"
                          >
                            調整
                          </button>
                        </td>

                        {/* Branch C Stock (彰化店) */}
                        <td className="py-2.5 px-3 text-center bg-purple-50/40 border-r border-purple-100">
                          <div className="font-mono font-bold text-sm text-purple-700">{safeNum(prod.stockBranchC?.books)} 本</div>
                          <div className="text-[10px] text-slate-500 font-mono">散 {safeNum(prod.stockBranchC?.looseTickets)} 張</div>
                          <button
                            type="button"
                            onClick={() => handleOpenStoreStockAdjustModal('BRANCH_C', prod.id)}
                            className="mt-1 px-1.5 py-0.5 text-[10px] font-bold text-purple-700 hover:bg-purple-100 border border-purple-200 rounded transition cursor-pointer"
                          >
                            調整
                          </button>
                        </td>

                        {/* Branch A Stock (朝富店) */}
                        <td className="py-2.5 px-3 text-center bg-emerald-50/40 border-r border-emerald-100">
                          <div className="font-mono font-bold text-sm text-emerald-700">{safeNum(prod.stockBranchA?.books)} 本</div>
                          <div className="text-[10px] text-slate-500 font-mono">散 {safeNum(prod.stockBranchA?.looseTickets)} 張</div>
                          <button
                            type="button"
                            onClick={() => handleOpenStoreStockAdjustModal('BRANCH_A', prod.id)}
                            className="mt-1 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded transition cursor-pointer"
                          >
                            調整
                          </button>
                        </td>

                        {/* Branch B Stock (溪南店) */}
                        <td className="py-2.5 px-3 text-center bg-amber-50/40 border-r border-amber-100">
                          <div className="font-mono font-bold text-sm text-amber-700">{safeNum(prod.stockBranchB?.books)} 本</div>
                          <div className="text-[10px] text-slate-500 font-mono">散 {safeNum(prod.stockBranchB?.looseTickets)} 張</div>
                          <button
                            type="button"
                            onClick={() => handleOpenStoreStockAdjustModal('BRANCH_B', prod.id)}
                            className="mt-1 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 hover:bg-amber-100 border border-amber-200 rounded transition cursor-pointer"
                          >
                            調整
                          </button>
                        </td>

                        {/* In Transit */}
                        <td className="py-2.5 px-3 text-center font-mono">
                          {safeNum(prod.inTransitBranchC) + safeNum(prod.inTransitBranchA) + safeNum(prod.inTransitBranchB) > 0 ? (
                            <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded font-bold">
                              {safeNum(prod.inTransitBranchC) + safeNum(prod.inTransitBranchA) + safeNum(prod.inTransitBranchB)} 本
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                      </>
                    ) : (
                      <>
                        {/* Branch Store Stock Cell */}
                        <td className="py-2.5 px-3 text-center bg-emerald-50/40 border-x border-emerald-100">
                          {(() => {
                            const bks = userStoreId === 'BRANCH_C' ? safeNum(prod.stockBranchC?.books) : userStoreId === 'BRANCH_A' ? safeNum(prod.stockBranchA?.books) : safeNum(prod.stockBranchB?.books);
                            const lse = userStoreId === 'BRANCH_C' ? safeNum(prod.stockBranchC?.looseTickets) : userStoreId === 'BRANCH_A' ? safeNum(prod.stockBranchA?.looseTickets) : safeNum(prod.stockBranchB?.looseTickets);
                            return (
                              <div className="flex flex-col items-center">
                                <div className="font-mono font-black text-sm text-emerald-800">{bks} 本</div>
                                <div className="text-[10px] text-slate-500 font-mono mt-0.5">散張: {lse} 張</div>
                                {canAdjustStoreStock && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenStoreStockAdjustModal(userStoreId, prod.id)}
                                    className="mt-1 px-2 py-0.5 bg-white hover:bg-emerald-100 text-emerald-700 border border-emerald-300 rounded text-[10px] font-bold transition cursor-pointer inline-flex items-center gap-0.5"
                                    title="調整此款彩券在席整本本數與拆零散張並同步至雲端資料庫"
                                  >
                                    <Pencil className="w-2.5 h-2.5" />
                                    <span>調整</span>
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </td>

                        {/* Branch Inbound Received Cell (同步整本 PO + 散裝進貨) */}
                        <td className="py-2.5 px-3 text-center bg-blue-50/40 border-r border-blue-100 font-mono">
                          {(() => {
                            const itemInbound = getStoreSynchronizedInbound(userStoreId, prod.id);
                            return itemInbound.totalBooks > 0 || itemInbound.looseTickets > 0 ? (
                              <div className="space-y-0.5">
                                {itemInbound.totalBooks > 0 && (
                                  <div>
                                    <span className="px-2 py-0.5 bg-blue-100 text-blue-900 rounded font-bold text-xs">
                                      已進貨 {itemInbound.totalBooks} 本
                                    </span>
                                  </div>
                                )}
                                {itemInbound.looseTickets > 0 && (
                                  <div>
                                    <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-900 rounded font-bold text-[10px]">
                                      散裝進貨 {itemInbound.looseTickets} 張
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onNavigateTab('purchases')}
                                className="text-[10px] text-blue-600 hover:underline font-bold cursor-pointer"
                              >
                                前往進貨 &rarr;
                              </button>
                            );
                          })()}
                        </td>

                        {/* Branch Subtotal Face Value Cell */}
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-800">
                          {(() => {
                            const bks = userStoreId === 'BRANCH_C' ? (prod.stockBranchC?.books || 0) : userStoreId === 'BRANCH_A' ? prod.stockBranchA.books : prod.stockBranchB.books;
                            const lse = userStoreId === 'BRANCH_C' ? (prod.stockBranchC?.looseTickets || 0) : userStoreId === 'BRANCH_A' ? prod.stockBranchA.looseTickets : prod.stockBranchB.looseTickets;
                            const subtotal = (bks * prod.bookPrice) + (lse * prod.denomination);
                            return (
                              <div>
                                <div className="text-sm font-black text-slate-900">NT$ {subtotal.toLocaleString()}</div>
                                <div className="text-[10px] text-slate-400 font-normal">
                                  ({bks}本 + {lse}張)
                                </div>
                              </div>
                            );
                          })()}
                        </td>
                      </>
                    )}

                    {/* Total Books (根據附檔全體本數變成可以修改需求，僅總店管理員可設定) */}
                    {isHQAdmin && (
                      <td className="py-2.5 px-3 text-center align-top">
                      {editingTotalBooksProdId === prod.id ? (
                        <div className="p-3 bg-blue-50/95 border-2 border-blue-500 rounded-xl shadow-lg min-w-[280px] max-w-[320px] text-left animate-in fade-in-50 space-y-2.5 mx-auto">
                          <div className="flex items-center justify-between text-xs font-bold text-blue-900 border-b border-blue-200 pb-1.5">
                            <span className="flex items-center gap-1.5">
                              <Layers className="w-4 h-4 text-blue-600" />
                              <span>修改全體庫存本數</span>
                            </span>
                            <button
                              type="button"
                              onClick={handleCancelEditTotalBooks}
                              className="text-slate-400 hover:text-slate-600 cursor-pointer p-0.5 rounded hover:bg-blue-100"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>

                          {/* 模式切換：快速總數 or 門市細部調整 */}
                          <div className="grid grid-cols-2 gap-1 p-0.5 bg-blue-100/70 rounded-lg text-[11px] font-bold">
                            <button
                              type="button"
                              onClick={() => setEditTotalBooksMode('quick')}
                              className={`py-1 rounded-md transition cursor-pointer ${
                                editTotalBooksMode === 'quick' ? 'bg-white text-blue-800 shadow-xs' : 'text-blue-700 hover:text-blue-900'
                              }`}
                            >
                              快速設定總本數
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditTotalBooksMode('detail');
                                setEditTotalBooksHQ(prod.stockHQ.books);
                                setEditTotalBooksBranchC(prod.stockBranchC?.books || 0);
                                setEditTotalBooksBranchA(prod.stockBranchA.books);
                                setEditTotalBooksBranchB(prod.stockBranchB.books);
                              }}
                              className={`py-1 rounded-md transition cursor-pointer ${
                                editTotalBooksMode === 'detail' ? 'bg-white text-blue-800 shadow-xs' : 'text-blue-700 hover:text-blue-900'
                              }`}
                            >
                              門市分配調整
                            </button>
                          </div>

                          {editTotalBooksMode === 'quick' ? (
                            <div className="space-y-2">
                              <div>
                                <label className="text-[11px] font-bold text-slate-700 block mb-1">
                                  目標全體總本數 (本)：
                                </label>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditTargetTotalBooks(Math.max(0, editTargetTotalBooks - 1))}
                                    className="w-8 h-8 rounded-lg bg-white border border-slate-300 font-bold text-slate-700 hover:bg-slate-100 cursor-pointer active:scale-95 flex items-center justify-center text-sm"
                                  >
                                    -1
                                  </button>
                                  <input
                                    type="number"
                                    min="0"
                                    value={editTargetTotalBooks}
                                    onChange={e => setEditTargetTotalBooks(Math.max(0, parseInt(e.target.value) || 0))}
                                    className="flex-1 px-3 py-1.5 bg-white border-2 border-blue-400 rounded-lg text-center font-mono font-black text-base text-blue-900 focus:outline-none focus:border-blue-600 shadow-inner"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setEditTargetTotalBooks(editTargetTotalBooks + 1)}
                                    className="w-8 h-8 rounded-lg bg-white border border-slate-300 font-bold text-slate-700 hover:bg-slate-100 cursor-pointer active:scale-95 flex items-center justify-center text-sm"
                                  >
                                    +1
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditTargetTotalBooks(editTargetTotalBooks + 5)}
                                    className="px-2 h-8 rounded-lg bg-blue-100 text-blue-800 font-bold hover:bg-blue-200 cursor-pointer active:scale-95 text-xs flex items-center justify-center"
                                  >
                                    +5本
                                  </button>
                                </div>
                              </div>

                              <div className="text-[10px] text-slate-600 bg-white/90 p-2 rounded-lg border border-blue-200 space-y-1">
                                <div className="flex justify-between">
                                  <span>目前全體本數：</span>
                                  <strong className="font-mono">{totalBooks} 本</strong>
                                </div>
                                <div className="flex justify-between">
                                  <span>調整差額：</span>
                                  <strong className={`font-mono ${editTargetTotalBooks - totalBooks >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                    {editTargetTotalBooks - totalBooks >= 0 ? `+${editTargetTotalBooks - totalBooks}` : editTargetTotalBooks - totalBooks} 本
                                  </strong>
                                </div>
                                <div className="text-slate-500 text-[9px] pt-1 border-t border-slate-100">
                                  ※ 差額將自動調配至【總店總庫 (HQ)】
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="text-[10px] font-bold text-slate-600 mb-1">個別門市庫存本數：</div>
                              
                              <div className="flex items-center justify-between gap-2 bg-blue-100/50 p-1.5 rounded-lg border border-blue-200">
                                <span className="text-xs font-bold text-blue-900">總店總庫 (HQ):</span>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    value={editTotalBooksHQ}
                                    onChange={e => setEditTotalBooksHQ(Math.max(0, parseInt(e.target.value) || 0))}
                                    className="w-16 px-2 py-0.5 bg-white border border-blue-300 rounded font-mono font-bold text-center text-xs text-blue-900"
                                  />
                                  <span className="text-xs text-slate-500">本</span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-purple-100/50 p-1.5 rounded-lg border border-purple-200">
                                <span className="text-xs font-bold text-purple-900">彰化店 (ma-ch):</span>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    value={editTotalBooksBranchC}
                                    onChange={e => setEditTotalBooksBranchC(Math.max(0, parseInt(e.target.value) || 0))}
                                    className="w-16 px-2 py-0.5 bg-white border border-purple-300 rounded font-mono font-bold text-center text-xs text-purple-900"
                                  />
                                  <span className="text-xs text-slate-500">本</span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-emerald-100/50 p-1.5 rounded-lg border border-emerald-200">
                                <span className="text-xs font-bold text-emerald-900">朝富店 (ma-c1):</span>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    value={editTotalBooksBranchA}
                                    onChange={e => setEditTotalBooksBranchA(Math.max(0, parseInt(e.target.value) || 0))}
                                    className="w-16 px-2 py-0.5 bg-white border border-emerald-300 rounded font-mono font-bold text-center text-xs text-emerald-900"
                                  />
                                  <span className="text-xs text-slate-500">本</span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-amber-100/50 p-1.5 rounded-lg border border-amber-200">
                                <span className="text-xs font-bold text-amber-900">溪南店 (ma-w):</span>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    value={editTotalBooksBranchB}
                                    onChange={e => setEditTotalBooksBranchB(Math.max(0, parseInt(e.target.value) || 0))}
                                    className="w-16 px-2 py-0.5 bg-white border border-amber-300 rounded font-mono font-bold text-center text-xs text-amber-900"
                                  />
                                  <span className="text-xs text-slate-500">本</span>
                                </div>
                              </div>

                              <div className="text-[10px] text-slate-600 bg-white/90 p-1.5 rounded border border-slate-200 flex justify-between">
                                <span>加總新全體本數：</span>
                                <strong className="font-mono text-blue-900">
                                  {editTotalBooksHQ + editTotalBooksBranchC + editTotalBooksBranchA + editTotalBooksBranchB + (prod.inTransitBranchC || 0) + (prod.inTransitBranchA ?? 0) + (prod.inTransitBranchB ?? 0)} 本
                                </strong>
                              </div>
                            </div>
                          )}

                          {/* 調整原因/備註 */}
                          <div>
                            <label className="text-[10px] font-bold text-slate-600 block mb-0.5">
                              調整備註 / 原因：
                            </label>
                            <input
                              type="text"
                              value={editTotalBooksReason}
                              onChange={e => setEditTotalBooksReason(e.target.value)}
                              placeholder="如: 盤點校正, 實體清點, 台彩進貨..."
                              className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs text-slate-800 focus:outline-none focus:border-blue-500"
                            />
                          </div>

                          <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-blue-200">
                            <button
                              type="button"
                              onClick={handleCancelEditTotalBooks}
                              disabled={isTotalBooksSaving}
                              className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 rounded-lg text-xs font-medium border border-slate-300 transition cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveTotalBooks(prod.id)}
                              disabled={isTotalBooksSaving}
                              className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 shadow-xs cursor-pointer disabled:opacity-50 active:scale-95"
                              title="確認儲存全體本數"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isTotalBooksSaving ? '儲存中...' : '確認修改'}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="group/totalbooks inline-flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() => handleStartEditTotalBooks(prod)}
                            className={`px-3 py-1 rounded-lg font-mono font-black text-sm transition flex items-center gap-1.5 cursor-pointer active:scale-95 shadow-2xs border ${
                              totalBooks > 0 
                                ? 'bg-blue-50 hover:bg-blue-100 text-blue-900 border-blue-200 hover:border-blue-300' 
                                : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                            title="點擊以修改全體庫存本數"
                          >
                            <span>{totalBooks} 本</span>
                            <Pencil className="w-3 h-3 text-blue-600 opacity-60 group-hover/totalbooks:opacity-100 group-hover/totalbooks:scale-110 transition" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditTotalBooks(prod)}
                            className="text-[10px] text-blue-600 hover:text-blue-800 font-medium group-hover/totalbooks:underline mt-0.5 transition cursor-pointer"
                          >
                            點擊修改
                          </button>
                        </div>
                      )}
                    </td>
                    )}

                    {/* Action */}
                    <td className="py-2.5 px-3 text-center">
                      {confirmRowDeleteId === prod.id && canManageStoreSales ? (
                        <div className="inline-flex flex-col items-center gap-1 p-1.5 bg-rose-50 border border-rose-300 rounded-lg shadow-xs min-w-[145px]">
                          <div className="text-[10px] font-bold text-rose-900 leading-tight">
                            {totalBooks > 0 || totalLooseAllStores > 0
                              ? `尚有 ${totalBooks}本/${totalLooseAllStores}張，確定刪除？`
                              : `確認刪除 [${prod.gameNo}期]？`}
                          </div>
                          <div className="flex items-center gap-1">
                            {mergeSuggestionTarget && (totalBooks > 0 || totalLooseAllStores > 0) && (
                              <button
                                type="button"
                                disabled={isBarcodeSaving || isDeletingProductId === prod.id}
                                onClick={() => handleMergeIntoTargetProduct(prod.id, mergeSuggestionTarget.id)}
                                className="px-1.5 py-0.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                title={`將庫存無損合併至 [${mergeSuggestionTarget.gameNo}期] ${mergeSuggestionTarget.name}`}
                              >
                                合併至{mergeSuggestionTarget.gameNo}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isDeletingProductId === prod.id}
                              onClick={() => handleRowDeleteOldProduct(prod)}
                              className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded text-[10px] font-bold cursor-pointer whitespace-nowrap"
                            >
                              {isDeletingProductId === prod.id ? '刪除中' : '確認刪除'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRowDeleteId(null)}
                              className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded text-[10px] font-medium cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDirectInbound(prod.barcode, prod.id)}
                            className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 rounded text-[10px] font-bold transition flex items-center gap-0.5 cursor-pointer active:scale-95 whitespace-nowrap shadow-2xs"
                            title={`+1本入庫 (${isHQAdmin ? '總店總庫' : currentUser?.storeName || '本店'}進貨驗收並同步總店)`}
                          >
                            <span>+1本入庫</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenLabelModal(prod)}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-bold transition flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            title="列印彩券儲位標籤 (TSPL/ZPL)"
                          >
                            <Printer className="w-3.5 h-3.5 text-blue-600" />
                            <span>標籤</span>
                          </button>
                          {canManageStoreSales && (
                            <button
                              type="button"
                              onClick={() => setConfirmRowDeleteId(prod.id)}
                              className="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded text-[10px] font-bold transition flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                              title="刪除此舊彩券或重複彩券，並即時同步至總店與所有分店資料庫"
                            >
                              <Trash2 className="w-3 h-3 text-rose-600" />
                              <span>刪除</span>
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Two Column Section: Low Stock Warnings & USB Scanner Interactive Simulator */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        
        {/* Left: HQ Safety Stock & Recent Branch Purchase/Sales Status */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              <span>庫存補貨預警與各店最新進貨驗收狀態</span>
            </h3>
            <button 
              onClick={() => onNavigateTab('purchases')}
              className="text-xs text-blue-600 hover:underline font-medium cursor-pointer"
            >
              前往採購進貨 &rarr;
            </button>
          </div>

          <div className="space-y-2.5">
            {lowStockHQ.length === 0 ? (
              <div className="p-3 bg-emerald-50 text-emerald-800 rounded-lg text-xs flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>各面額刮刮樂庫存充足，高於安全庫存量！</span>
              </div>
            ) : (
              lowStockHQ.map(p => (
                <div key={p.id} className="p-3 bg-rose-50/70 border border-rose-200 rounded-lg flex items-center justify-between text-xs">
                  <div>
                    <div className="font-bold text-slate-900">
                      【${p.denomination}元】{p.name} (期別 {p.gameNo})
                    </div>
                    <div className="text-rose-700 text-[11px] mt-0.5">
                      總店現有 <strong className="font-mono">{p.stockHQ.books}</strong> 本 (安全水位 {p.safetyStockBooks} 本)
                    </div>
                  </div>
                  <button
                    onClick={() => onNavigateTab('purchases')}
                    className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded text-[11px] font-bold shadow-2xs cursor-pointer"
                  >
                    前往下單進貨
                  </button>
                </div>
              ))
            )}

            {/* Recent Branch Purchase Orders Details */}
            <div className="pt-2 border-t border-slate-100">
              <h4 className="text-xs font-bold text-slate-700 mb-2 flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5 text-blue-600" />
                <span>最新各門市採購進貨單據：</span>
              </h4>
              {purchaseOrders.length === 0 ? (
                <p className="text-xs text-slate-400">目前尚無採購進貨單據。</p>
              ) : (
                purchaseOrders.slice(0, 4).map(po => {
                  const received = (Array.isArray(po.items) ? po.items : []).reduce((a, i) => a + safeNum(i?.receivedBooks), 0);
                  const storeLabel = po.storeName || (po.targetStore === 'BRANCH_C' ? '彰化店' : po.targetStore === 'BRANCH_A' ? '朝富店' : po.targetStore === 'BRANCH_B' ? '溪南店' : '總店 HQ');
                  return (
                    <div key={po.id} className="p-2.5 mb-1.5 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between text-xs">
                      <div>
                        <span className="font-mono font-bold text-blue-600">{po.poNumber}</span>
                        <span className="px-1.5 py-0.5 ml-2 bg-blue-100 text-blue-800 rounded text-[10px] font-bold">
                          {storeLabel}
                        </span>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          已驗收 {received} / {safeNum(po.totalBooks)} 本 | 面額 NT$ {safeNum(po.totalFaceValue).toLocaleString()}
                        </div>
                      </div>
                      <button
                        onClick={() => onNavigateTab('purchases')}
                        className="px-2.5 py-1 bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 rounded text-[11px] font-semibold cursor-pointer"
                      >
                        查看驗收
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Right: Barcode & QR Code USB Scanner Interactive Simulator */}
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div>
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <Barcode className="w-4 h-4 text-blue-600" />
                <span>USB 條碼槍快速讀取模擬器 (1D / 2D QR)</span>
              </h3>
              <p className="text-[11px] text-slate-500">
                點擊下方按鈕可模擬實體掃描槍刷入彩券條碼或二維 QR 碼
              </p>
            </div>
            <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-bold">
              全域免點選監聽中
            </span>
          </div>

          <div className="space-y-3">
            <p className="text-xs text-slate-600 leading-relaxed">
              實體 USB 條碼槍/二維掃描器只要插入電腦，直接扣動板機掃描彩券即可（本系統已內建全域 HID 攔截與輸入法防干擾機制）。若未攜帶實體槍，可點選下列快捷模擬：
            </p>

            <div className="grid grid-cols-2 gap-2">
              {products.slice(0, 6).map(prod => (
                <button
                  key={prod.id}
                  onClick={() => {
                    handleProcessScannedBarcode(prod.barcode);
                  }}
                  className="p-2.5 bg-slate-50 hover:bg-blue-50/70 border border-slate-200 hover:border-blue-300 rounded-lg text-left transition group cursor-pointer active:scale-98"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs text-slate-800 group-hover:text-blue-700">
                      ${prod.denomination} {prod.name}
                    </span>
                    <span className="text-[10px] font-mono bg-white px-1.5 py-0.5 rounded border border-slate-200 text-slate-600 font-bold">
                      {prod.gameNo} 期
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-slate-500 mt-1 flex items-center justify-between">
                    <span className="font-bold text-slate-700">{prod.barcode}</span>
                    <span className="text-blue-600 font-sans group-hover:underline flex items-center gap-0.5">
                      <span>刷入記錄並修改規格</span>
                      <ArrowRight className="w-2.5 h-2.5" />
                    </span>
                  </div>
                </button>
              ))}
            </div>

            {/* 2D QR Code Simulation */}
            <div className="p-3 bg-indigo-50/60 border border-indigo-200 rounded-lg flex items-center justify-between">
              <div>
                <span className="font-bold text-xs text-indigo-900">二維 QR 碼結構化格式 (台彩標準)</span>
                <p className="text-[10px] text-indigo-700 font-mono mt-0.5">
                  GAME=0824;DENOM=2000;BOOK=00123;
                </p>
              </div>
              <button
                onClick={() => {
                  soundManager.playSuccess();
                  onSimulateScan('GAME=0824;DENOM=2000;BOOK=00123;');
                }}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-bold shadow-2xs"
              >
                模擬掃描 2D QR
              </button>
            </div>
          </div>
        </div>

      </div>

      {/* 累計零售營收歸零 / 測試上線清帳確認彈窗 */}
      {isResetRevenueModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">
                  {resetRevenueTargetStore === 'ALL' ? '全門市累計銷售歸零（測試清帳）' : `${currentUser?.storeName || '本店'} 累計零售營收歸零`}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                  確認後將把目前累計零售營收（
                  <strong className="font-mono text-slate-900">
                    NT$ {(resetRevenueTargetStore === 'ALL' ? totalSalesAmount : branchSalesAmount).toLocaleString()}
                  </strong>
                  ）沖銷歸零為 <strong className="font-mono text-emerald-700">NT$ 0</strong>，並解除測試彩券的「已售出」鎖定狀態。
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="radio"
                  name="dashResetStockMode"
                  checked={!resetRevenueRestoreStock}
                  onChange={() => setResetRevenueRestoreStock(false)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-slate-900">僅將累計銷售金額歸零並解除「已售出」鎖定（維持目前在庫數）</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">適合目前在庫本數／散張已正確（例如 0 本 0 張），只需清除測試累計金額時使用。</div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="radio"
                  name="dashResetStockMode"
                  checked={resetRevenueRestoreStock}
                  onChange={() => setResetRevenueRestoreStock(true)}
                  className="mt-0.5"
                />
                <div>
                  <div className="font-bold text-slate-900">歸零累計銷售、解除已售鎖定，並將測試售出張數加回庫存</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">適合剛進貨後測試刷銷，需要把扣掉的彩券張數一併加回在庫時使用。</div>
                </div>
              </label>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">清帳原因說明（寫入稽核日誌）</label>
              <input
                type="text"
                value={resetRevenueReason}
                onChange={(e) => setResetRevenueReason(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsResetRevenueModalOpen(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isResettingRevenue}
                onClick={handleConfirmResetRevenue}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold shadow-sm cursor-pointer flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isResettingRevenue ? '歸零中...' : '確認歸零累計營收'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 在席庫存（整本本數 + 拆零散張）直接調整並同步雲端資料庫彈窗 */}
      {isStockAdjustModalOpen && (() => {
        const orderedForAdjust = sortProductsPreferCanonical(
          safeProducts.filter(p => p.category !== 'general_merchandise' && !isLegacyPlaceholderProduct(p))
        );
        const searchQ = stockAdjustSearch.trim().toLowerCase();
        const visibleAdjustProducts = orderedForAdjust.filter(p => {
          if (stockAdjustFocusProductId && p.id === stockAdjustFocusProductId && !searchQ) {
            return true;
          }
          if (stockAdjustFocusProductId && !searchQ) {
            return p.id === stockAdjustFocusProductId;
          }
          if (!searchQ) return true;
          return (
            (p.name || '').toLowerCase().includes(searchQ) ||
            (p.gameNo || '').toLowerCase().includes(searchQ) ||
            (p.barcode || '').toLowerCase().includes(searchQ) ||
            String(p.denomination || '').includes(searchQ)
          );
        });

        let changedCount = 0;
        let projectedBooksTotal = 0;
        let projectedLooseTotal = 0;
        let projectedFaceValueTotal = 0;
        for (const p of orderedForAdjust) {
          const orig = getProductStoreStockValues(p, stockAdjustStoreId);
          const draft = stockAdjustDrafts[p.id] ?? orig;
          if (draft.books !== orig.books || draft.looseTickets !== orig.looseTickets) {
            changedCount++;
          }
          projectedBooksTotal += draft.books;
          projectedLooseTotal += draft.looseTickets;
          projectedFaceValueTotal += draft.books * (p.bookPrice || 0) + draft.looseTickets * (p.denomination || 0);
        }

        const targetStoreTitle = getAdjustStoreLabel(stockAdjustStoreId);

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl border border-slate-200 max-w-4xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
              {/* Header */}
              <div className="bg-gradient-to-r from-emerald-700 via-teal-700 to-emerald-800 text-white px-5 py-4 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-white/15 rounded-xl">
                    <Scale className="w-5 h-5 text-emerald-100" />
                  </div>
                  <div>
                    <h3 className="font-bold text-base">
                      {targetStoreTitle} 在席庫存調整（本數 + 拆零散張 同步資料庫）
                    </h3>
                    <p className="text-xs text-emerald-100/90 mt-0.5">
                      直接修正現場實際在席之「整本本數」與「拆零散張」，確認後將以原子交易同步寫入雲端 Firestore 資料庫與盤點調整稽核帳本
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsStockAdjustModalOpen(false)}
                  className="p-1.5 hover:bg-white/15 rounded-lg text-white/80 hover:text-white transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Filter & Store Summary Bar */}
              <div className="px-5 py-3 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {isHQAdmin && (
                    <select
                      value={stockAdjustStoreId}
                      onChange={(e) => handleOpenStoreStockAdjustModal(e.target.value as StoreId, stockAdjustFocusProductId || undefined)}
                      className="bg-white border border-emerald-300 rounded-lg px-2.5 py-1.5 font-bold text-emerald-950"
                    >
                      <option value="HQ">總店總庫 (HQ)</option>
                      <option value="BRANCH_C">彰化店 (ma-ch)</option>
                      <option value="BRANCH_A">朝富店 (ma-c1)</option>
                      <option value="BRANCH_B">溪南店 (ma-w)</option>
                    </select>
                  )}
                  <input
                    type="text"
                    value={stockAdjustSearch}
                    onChange={(e) => setStockAdjustSearch(e.target.value)}
                    placeholder="搜尋期別 / 彩券名稱 / 面額..."
                    className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs w-56 focus:outline-none focus:border-emerald-600"
                  />
                  {stockAdjustFocusProductId && (
                    <button
                      type="button"
                      onClick={() => setStockAdjustFocusProductId(null)}
                      className="px-2.5 py-1.5 bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg font-bold cursor-pointer"
                    >
                      顯示全部彩券品項 ({orderedForAdjust.length} 款)
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
                  <span className="text-slate-700">
                    調整後在席總計：
                    <strong className="text-emerald-800 ml-1">{projectedBooksTotal} 本</strong>
                    <span className="mx-1">+</span>
                    <strong className="text-teal-800">散張 {projectedLooseTotal} 張</strong>
                  </span>
                  <span className="text-slate-600">
                    在庫面額：<strong className="text-slate-900">NT$ {projectedFaceValueTotal.toLocaleString()}</strong>
                  </span>
                  <span className={`px-2 py-0.5 rounded font-bold ${
                    changedCount > 0 ? 'bg-amber-100 text-amber-900 border border-amber-300' : 'bg-slate-200 text-slate-600'
                  }`}>
                    待同步變更 {changedCount} 項
                  </span>
                </div>
              </div>

              {/* Products Stock Table */}
              <div className="p-4 overflow-y-auto flex-1">
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">期別 / 彩券名稱</th>
                        <th className="py-2.5 px-3 font-bold text-center">面額 / 每本張數</th>
                        <th className="py-2.5 px-3 font-bold text-center">目前帳面庫存</th>
                        <th className="py-2.5 px-3 font-bold text-center bg-emerald-50/60">修正後整本本數 (本)</th>
                        <th className="py-2.5 px-3 font-bold text-center bg-teal-50/60">修正後拆零散張 (張)</th>
                        <th className="py-2.5 px-3 font-bold text-center">異動差額 / 快捷</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleAdjustProducts.map(prod => {
                        const orig = getProductStoreStockValues(prod, stockAdjustStoreId);
                        const draft = stockAdjustDrafts[prod.id] ?? orig;
                        const diffB = draft.books - orig.books;
                        const diffL = draft.looseTickets - orig.looseTickets;
                        const isChanged = diffB !== 0 || diffL !== 0;

                        return (
                          <tr key={prod.id} className={isChanged ? 'bg-amber-50/60' : 'hover:bg-slate-50'}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900">{prod.name}</div>
                              <div className="font-mono text-[10px] text-slate-500">期別: {prod.gameNo} | {prod.barcode}</div>
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono">
                              <span className="px-1.5 py-0.5 bg-slate-100 rounded font-bold text-slate-800">
                                ${prod.denomination}
                              </span>
                              <div className="text-[10px] text-slate-400 mt-0.5">每本 {prod.ticketsPerBook} 張</div>
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono">
                              <div className="font-bold text-slate-800">{orig.books} 本</div>
                              <div className="text-[10px] text-slate-500">散張 {orig.looseTickets} 張</div>
                            </td>
                            <td className="py-2.5 px-3 text-center bg-emerald-50/30">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStockAdjustDraft(prod.id, 'books', draft.books - 1)}
                                  className="w-6 h-6 rounded bg-white border border-slate-300 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  max={9999}
                                  value={draft.books}
                                  onChange={(e) =>
                                    handleUpdateStockAdjustDraft(prod.id, 'books', parseInt(e.target.value, 10) || 0)
                                  }
                                  className="w-16 bg-white border border-emerald-400 rounded px-2 py-1 text-center font-mono font-bold text-emerald-900"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStockAdjustDraft(prod.id, 'books', draft.books + 1)}
                                  className="w-6 h-6 rounded bg-white border border-slate-300 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                                >
                                  +
                                </button>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center bg-teal-50/30">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStockAdjustDraft(prod.id, 'looseTickets', draft.looseTickets - 1)}
                                  className="w-6 h-6 rounded bg-white border border-slate-300 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min={0}
                                  max={99999}
                                  value={draft.looseTickets}
                                  onChange={(e) =>
                                    handleUpdateStockAdjustDraft(prod.id, 'looseTickets', parseInt(e.target.value, 10) || 0)
                                  }
                                  className="w-16 bg-white border border-teal-400 rounded px-2 py-1 text-center font-mono font-bold text-teal-900"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStockAdjustDraft(prod.id, 'looseTickets', draft.looseTickets + 1)}
                                  className="w-6 h-6 rounded bg-white border border-slate-300 hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                                >
                                  +
                                </button>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <div className="flex flex-col items-center gap-1">
                                {isChanged ? (
                                  <span className="px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 rounded font-mono font-bold text-[10px]">
                                    {diffB !== 0 ? `本 ${diffB > 0 ? `+${diffB}` : diffB}` : ''}
                                    {diffB !== 0 && diffL !== 0 ? ' / ' : ''}
                                    {diffL !== 0 ? `散 ${diffL > 0 ? `+${diffL}` : diffL}` : ''}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400">無異動</span>
                                )}
                                <div className="flex items-center gap-1">
                                  {(draft.books > 0 || draft.looseTickets > 0) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleUpdateStockAdjustDraft(prod.id, 'books', 0);
                                        handleUpdateStockAdjustDraft(prod.id, 'looseTickets', 0);
                                      }}
                                      className="px-1.5 py-0.5 text-[10px] text-rose-600 hover:bg-rose-50 border border-rose-200 rounded font-bold cursor-pointer"
                                      title="將此彩券本數與散張一鍵設為 0"
                                    >
                                      歸零
                                    </button>
                                  )}
                                  {isChanged && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        handleUpdateStockAdjustDraft(prod.id, 'books', orig.books);
                                        handleUpdateStockAdjustDraft(prod.id, 'looseTickets', orig.looseTickets);
                                      }}
                                      className="px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100 border border-slate-200 rounded cursor-pointer"
                                    >
                                      還原
                                    </button>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Reason & Footer Action Bar */}
              <div className="p-4 border-t border-slate-200 bg-slate-50 space-y-3 text-xs">
                {stockAdjustError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl font-bold flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{stockAdjustError}</span>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex-1 flex items-center gap-2">
                    <label className="font-bold text-slate-700 shrink-0">調整原因說明：</label>
                    <input
                      type="text"
                      value={stockAdjustReason}
                      onChange={(e) => setStockAdjustReason(e.target.value)}
                      placeholder="例如：現場實際盤點在席本數與散張校正同步雲端..."
                      className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isSubmittingStockAdjust}
                      onClick={() => setIsStockAdjustModalOpen(false)}
                      className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-xl font-bold cursor-pointer disabled:opacity-50"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={isSubmittingStockAdjust || changedCount === 0}
                      onClick={handleConfirmStoreStockAdjust}
                      className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-bold shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {isSubmittingStockAdjust
                          ? '同步寫入雲端資料庫中...'
                          : `確認調整並同步資料庫 (${changedCount} 項)`}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

    </div>
  );
};
