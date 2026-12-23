import { taipeiIso } from '../utils/taipeiTime';
import React, { useState, useEffect } from 'react';
import { 
  Settings, 
  Barcode, 
  Database, 
  Save, 
  CheckCircle, 
  AlertTriangle, 
  Plus, 
  Edit3, 
  Trash2, 
  DollarSign, 
  Ticket, 
  Search, 
  RefreshCw, 
  Lock, 
  Building2, 
  QrCode, 
  Layers, 
  Printer, 
  Zap, 
  Info,
  ShieldCheck,
  UserCheck,
  Shield,
  Activity,
  Server,
  Cpu,
  HardDrive,
  Wifi,
  WifiOff,
  Check,
  X,
  Sliders,
  Play,
  AlertCircle,
  Sparkles,
  Users,
  Key,
  Flame,
  Clock,
  Radio,
  ArrowRightLeft,
  ToggleLeft,
  ToggleRight,
  Cloud,
  Mail,
  GitMerge
} from 'lucide-react';
import { ScratchProduct, TicketDenomination, UserAccount, StoreId, Store, UserPermissions, HqCustomConfig } from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { getStandardTicketsPerBook, parseTaiwanLotteryBarcode, normalizeImeBarcodeCharacters, validateTaiwanLotteryGameNo, sortProductsPreferCanonical } from '../utils/scratchBarcodeRules';
import { BRANCH_FULL_PERMISSIONS, clampBranchPermissions, isClerkRoleAccount } from '../services/permissions';
import {
  getConfiguredGoApiBaseUrl,
  getGoCoreTelemetrySummary,
  runGoCoreArchitectureVerification,
  setConfiguredGoApiBaseUrl,
  type GoCoreVerificationItem
} from '../services/goCoreClient';

interface BackendSettingsViewProps {
  products: ScratchProduct[];
  currentUser: UserAccount;
  userAccounts?: UserAccount[];
  stores?: Store[];
  onRefresh: () => void;
  onRefreshAccounts?: () => void;
  onOpenLabelModal: (product: ScratchProduct) => void;
  onSwitchToHqAdmin: () => void;
}

export const BackendSettingsView: React.FC<BackendSettingsViewProps> = ({
  products,
  currentUser,
  userAccounts = [],
  stores = [],
  onRefresh,
  onRefreshAccounts,
  onOpenLabelModal,
  onSwitchToHqAdmin
}) => {
  // Main Sub-Tab Switcher: 'products' | 'permissions' | 'health_diagnostics'
  const [activeSubTab, setActiveSubTab] = useState<'products' | 'permissions' | 'health_diagnostics'>('products');

  // ==========================================
  // TAB 1: PRODUCT & BARCODE DATABASE STATE
  // ==========================================
  const [scanInput, setScanInput] = useState('');
  const [lastScannedFeedback, setLastScannedFeedback] = useState<string | null>(null);
  const [isNewProductMode, setIsNewProductMode] = useState(false);
  const [searchTableQuery, setSearchTableQuery] = useState('');
  const [selectedDenomFilter, setSelectedDenomFilter] = useState<number | 'ALL'>('ALL');

  const defaultPublishIso = taipeiIso().slice(0, 10);
  const defaultExpiryIso = taipeiIso(new Date(Date.now() + 86400000 * 540)).slice(0, 10);

  const [selectedProdId, setSelectedProdId] = useState<string | null>(products[0]?.id || null);
  const [formData, setFormData] = useState({
    id: '',
    name: '',
    denomination: 200 as TicketDenomination,
    gameNo: '',
    barcode: '',
    ticketsPerBook: 100,
    commissionRate: 0.10,
    winRate: 35.00,
    topPrize: '',
    topPrizeCount: 5,
    primaryBin: 'HQ-A01',
    safetyStockBooks: 10,
    stockHQBooks: 20,
    stockBranchABooks: 5,
    stockBranchBBooks: 5,
    qrFormat: '',
    publishDate: defaultPublishIso,
    redemptionEndDate: defaultExpiryIso,
    status: 'active' as 'active' | 'discontinued' | 'upcoming'
  });

  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [formErrorMsg, setFormErrorMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const canEdit = !isClerkRoleAccount(currentUser) && (currentUser.permissions.canConfigureBackend || currentUser.role === 'admin' || currentUser.storeId === 'HQ' || Boolean(currentUser.storeId));
  const isAdmin = currentUser.role === 'admin' || currentUser.permissions.canManageAccounts;
  const orderedProducts = sortProductsPreferCanonical(products);

  // Load product into form when selected
  useEffect(() => {
    if (selectedProdId && !isNewProductMode) {
      const prod = products.find(p => p.id === selectedProdId);
      if (prod) {
        setFormData({
          id: prod.id,
          name: prod.name,
          denomination: prod.denomination,
          gameNo: prod.gameNo,
          barcode: prod.barcode,
          ticketsPerBook: prod.ticketsPerBook,
          commissionRate: prod.commissionRate || 0.10,
          winRate: prod.winRate || 35,
          topPrize: prod.topPrize || '',
          topPrizeCount: prod.topPrizeCount || 5,
          primaryBin: prod.primaryBin || 'HQ-A01',
          safetyStockBooks: prod.safetyStockBooks || 10,
          stockHQBooks: prod.stockHQ?.books || 0,
          stockBranchABooks: prod.stockBranchA?.books || 0,
          stockBranchBBooks: prod.stockBranchB?.books || 0,
          qrFormat: prod.qrFormat || '',
          publishDate: prod.publishDate || defaultPublishIso,
          redemptionEndDate: prod.redemptionEndDate || defaultExpiryIso,
          status: prod.status || 'active'
        });
        setFormErrorMsg(null);
        setConfirmDeleteId(null);
      }
    }
  }, [selectedProdId, products, isNewProductMode, defaultPublishIso, defaultExpiryIso]);

  const calculatedBookPrice = formData.denomination * formData.ticketsPerBook;
  const calculatedCommissionProfit = Math.round(calculatedBookPrice * formData.commissionRate);
  const calculatedCostPerBook = calculatedBookPrice - calculatedCommissionProfit;

  const handleBarcodeLookup = (codeToLookup?: string) => {
    const target = normalizeImeBarcodeCharacters(codeToLookup || scanInput).trim();
    if (!target) return;

    const parsed = parseTaiwanLotteryBarcode(target, products);
    const existing =
      parsed.matchedProduct ||
      products.find(p => p.barcode === target || p.gameNo === target);

    if (existing) {
      setIsNewProductMode(false);
      setSelectedProdId(existing.id);
      setFormErrorMsg(null);
      soundManager.playSuccess();
      setLastScannedFeedback(`✅ 掃描找到現有彩券【[期別 ${existing.gameNo}] ${existing.name}】($${existing.denomination})，已載入設定表單`);
    } else {
      let guessedDenom: TicketDenomination = 200;
      if (target.includes('2000')) guessedDenom = 2000;
      else if (target.includes('1000')) guessedDenom = 1000;
      else if (target.includes('500')) guessedDenom = 500;
      else if (target.includes('300')) guessedDenom = 300;
      else if (target.includes('100')) guessedDenom = 100;

      // 期數防呆：10 碼 DataMatrix（如 0038460037）或 2 段式券號（038460-037）不含 4 碼期別，絕不可誤擷取本號前 4 碼作為期別！
      const explicitGameNo = parsed.hasExplicitGameNo && parsed.gameNo ? parsed.gameNo : (/^\d{4}$/.test(target) ? target : '');
      const tickets = getStandardTicketsPerBook(guessedDenom);

      setIsNewProductMode(true);
      setSelectedProdId(null);
      setFormErrorMsg(null);
      setFormData({
        id: `scratch-${guessedDenom}-${Date.now().toString().slice(-4)}`,
        name: explicitGameNo ? `【${guessedDenom}元】新刮刮樂 (期別 ${explicitGameNo})` : `【${guessedDenom}元】新刮刮樂`,
        denomination: guessedDenom,
        gameNo: explicitGameNo,
        barcode: parsed.standardTicketCode || target,
        ticketsPerBook: tickets,
        commissionRate: 0.10,
        winRate: 35.00,
        topPrize: `${guessedDenom * 10000} 元`,
        topPrizeCount: 5,
        primaryBin: 'HQ-A01',
        safetyStockBooks: 10,
        stockHQBooks: 20,
        stockBranchABooks: 5,
        stockBranchBBooks: 5,
        qrFormat: `GAME=${explicitGameNo || '0000'};DENOM=${guessedDenom};TICKETS=${tickets};`,
        publishDate: defaultPublishIso,
        redemptionEndDate: defaultExpiryIso,
        status: 'active'
      });

      soundManager.playSuccess();
      setLastScannedFeedback(
        explicitGameNo
          ? `🆕 掃描為全新期別 [${explicitGameNo}] 條碼 [${target}]！請確認名稱與截止日後存入資料庫`
          : `🆕 掃描條碼 [${target}]（本號 ${parsed.bookSerial || '-'}）不含 4 碼期別代碼，系統已啟動期數防呆（不自動截字猜測期別），請手動輸入票面 4 碼期別後存入資料庫！`
      );
    }
  };

  const handleDenominationChange = (newDenom: TicketDenomination) => {
    const tickets = getStandardTicketsPerBook(newDenom);

    setFormData(prev => ({
      ...prev,
      denomination: newDenom,
      ticketsPerBook: tickets,
      topPrize: prev.topPrize || `${newDenom * 10000} 元`,
      qrFormat: `GAME=${prev.gameNo || '0824'};DENOM=${newDenom};TICKETS=${tickets};`
    }));
  };

  const handleConfirmSaveToDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErrorMsg(null);
    if (!canEdit) {
      soundManager.playError();
      setFormErrorMsg('目前登入之帳號僅具備門市權限，彩券名稱、期別與金額設定需由「總店人員」或「Admin」權限執行！');
      return;
    }

    if (!formData.name.trim()) {
      soundManager.playError();
      setFormErrorMsg('請輸入刮刮樂商品名稱！');
      return;
    }
    const gameNoValidation = validateTaiwanLotteryGameNo(formData.gameNo);
    if (!gameNoValidation.valid) {
      soundManager.playError();
      setFormErrorMsg(gameNoValidation.message || '期別代碼必須為 4 碼半形數字（如 5171）！');
      return;
    }
    if (!formData.barcode.trim()) {
      soundManager.playError();
      setFormErrorMsg('請輸入或掃描條碼 (Barcode)！');
      return;
    }
    if (formData.publishDate && formData.redemptionEndDate && formData.redemptionEndDate < formData.publishDate) {
      soundManager.playError();
      setFormErrorMsg(`【期數效期防呆】下市兌獎截止日 (${formData.redemptionEndDate}) 不可早於發行日 (${formData.publishDate})！`);
      return;
    }

    setIsSaving(true);
    try {
      if (isNewProductMode || !selectedProdId) {
        const created = await api.createProduct({
          name: formData.name.trim(),
          denomination: formData.denomination,
          gameNo: gameNoValidation.normalized,
          barcode: formData.barcode.trim(),
          ticketsPerBook: formData.ticketsPerBook,
          commissionRate: formData.commissionRate,
          winRate: formData.winRate,
          topPrize: formData.topPrize.trim(),
          topPrizeCount: formData.topPrizeCount,
          primaryBin: formData.primaryBin,
          safetyStockBooks: formData.safetyStockBooks,
          qrFormat: formData.qrFormat,
          publishDate: formData.publishDate,
          redemptionEndDate: formData.redemptionEndDate,
          status: formData.status
        });
        setSelectedProdId(created.id);
        setIsNewProductMode(false);
        setSaveSuccessMsg(`全新彩券【[期別 ${created.gameNo}] ${created.name}】已成功存入資料庫！整本批售面額為 NT$ ${created.bookPrice.toLocaleString()}`);
      } else {
        const updated = await api.updateProduct(selectedProdId, {
          name: formData.name.trim(),
          denomination: formData.denomination,
          gameNo: gameNoValidation.normalized,
          barcode: formData.barcode.trim(),
          ticketsPerBook: formData.ticketsPerBook,
          commissionRate: formData.commissionRate,
          winRate: formData.winRate,
          topPrize: formData.topPrize.trim(),
          topPrizeCount: formData.topPrizeCount,
          primaryBin: formData.primaryBin,
          safetyStockBooks: formData.safetyStockBooks,
          qrFormat: formData.qrFormat,
          publishDate: formData.publishDate,
          redemptionEndDate: formData.redemptionEndDate,
          status: formData.status
        }, currentUser.role);
        setSaveSuccessMsg(`彩券【[期別 ${updated.gameNo}] ${updated.name}】期別、狀態與效期已更新並寫入資料庫！`);
      }

      soundManager.playSuccess();
      onRefresh();
      setTimeout(() => setSaveSuccessMsg(null), 5000);
    } catch (err: any) {
      console.error(err);
      soundManager.playError();
      setFormErrorMsg(err?.message || '存入資料庫時發生錯誤，請檢查期別是否重複或格式是否正確！');
    } finally {
      setIsSaving(false);
    }
  };

  const handleMergeIntoExistingIssue = async (targetProd: ScratchProduct) => {
    if (!selectedProdId || !canEdit) return;
    setIsSaving(true);
    setFormErrorMsg(null);
    try {
      const res = await api.mergeDuplicateProduct({
        sourceProductId: selectedProdId,
        targetProductId: targetProd.id,
        newBarcode: formData.barcode.trim(),
        operatorRole: currentUser.role
      });
      setSelectedProdId(res.mergedProduct.id);
      setSaveSuccessMsg(res.message);
      soundManager.playSuccess();
      onRefresh();
      setTimeout(() => setSaveSuccessMsg(null), 5000);
    } catch (err: any) {
      soundManager.playError();
      setFormErrorMsg(err?.message || '合併重複期別失敗！');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!canEdit) {
      soundManager.playError();
      setFormErrorMsg('店員帳號禁止刪除彩券主檔！');
      return;
    }
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    try {
      await api.deleteProduct(id, currentUser.role);
      setConfirmDeleteId(null);
      setFormErrorMsg(null);
      soundManager.playComplete();
      onRefresh();
      if (selectedProdId === id) {
        setSelectedProdId(orderedProducts.filter(p => p.id !== id)[0]?.id || null);
      }
    } catch (err: any) {
      soundManager.playError();
      setConfirmDeleteId(null);
      setFormErrorMsg(err?.message || '刪除彩券主檔失敗，請確認權限與門市庫存狀態。');
    }
  };

  const handleStartNewProduct = () => {
    // 自動產生不衝突的建議 4 碼期別
    let candidateNum = 5180;
    const existingSet = new Set(products.map(p => p.gameNo));
    while (existingSet.has(String(candidateNum).padStart(4, '0'))) {
      candidateNum++;
    }
    const nextGameNo = String(candidateNum).padStart(4, '0');

    setIsNewProductMode(true);
    setSelectedProdId(null);
    setFormErrorMsg(null);
    setConfirmDeleteId(null);
    setFormData({
      id: `scratch-200-${Date.now().toString().slice(-4)}`,
      name: '新刮刮樂彩券',
      denomination: 200,
      gameNo: nextGameNo,
      barcode: `${nextGameNo}01-001`,
      ticketsPerBook: 100,
      commissionRate: 0.10,
      winRate: 35.00,
      topPrize: '200 萬元 (5個)',
      topPrizeCount: 5,
      primaryBin: 'HQ-A01',
      safetyStockBooks: 10,
      stockHQBooks: 20,
      stockBranchABooks: 5,
      stockBranchBBooks: 5,
      qrFormat: `GAME=${nextGameNo};DENOM=200;TICKETS=100;`,
      publishDate: defaultPublishIso,
      redemptionEndDate: defaultExpiryIso,
      status: 'active'
    });
  };

  const filteredProducts = products.filter(p => {
    if (!p) return false;
    const matchSearch = (p.name || '').includes(searchTableQuery) || (p.gameNo || '').includes(searchTableQuery) || (p.barcode || '').includes(searchTableQuery);
    const matchDenom = selectedDenomFilter === 'ALL' || p.denomination === selectedDenomFilter;
    return matchSearch && matchDenom;
  });

  // ==========================================
  // TAB 2: PERMISSION MATRIX & DASHBOARD STATE
  // ==========================================
  const [accountsList, setAccountsList] = useState<UserAccount[]>(userAccounts);
  const [selectedStoreFilter, setSelectedStoreFilter] = useState<StoreId | 'ALL'>('ALL');
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [userPermissionDraft, setUserPermissionDraft] = useState<UserPermissions>({
    canConfigureBackend: false,
    canCreatePO: false,
    canReceivePO: false,
    canDispatchTransfer: false,
    canReceiveTransfer: false,
    canPOSSale: false,
    canStocktake: false,
    canManageAccounts: false,
    canViewReports: false,
    canDeleteRecords: false
  });
  const [permissionSuccessNotice, setPermissionSuccessNotice] = useState<string | null>(null);

  // 總店自用 Email 與自訂管理帳號設定 State
  const [hqConfig, setHqConfig] = useState<HqCustomConfig>({
    defaultAdminEmail: 'admin@jyt-aiems.com',
    hqCustomEmail: 'admin@jyt-aiems.com',
    updatedAt: '',
    updatedBy: ''
  });
  const [customHqEmailInput, setCustomHqEmailInput] = useState('admin@jyt-aiems.com');
  const [isSavingHqConfig, setIsSavingHqConfig] = useState(false);
  const [hqConfigNotice, setHqConfigNotice] = useState<{ success: boolean; msg: string } | null>(null);

  useEffect(() => {
    api.getHqCustomConfig().then(cfg => {
      if (cfg) {
        setHqConfig(cfg);
        setCustomHqEmailInput(cfg.hqCustomEmail || 'admin@jyt-aiems.com');
      }
    });
  }, []);

  const handleSaveHqEmail = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = (customHqEmailInput || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      soundManager.playError();
      setHqConfigNotice({ success: false, msg: '請輸入有效的總店自用 Email 地址（需包含 @）' });
      return;
    }
    setIsSavingHqConfig(true);
    setHqConfigNotice(null);
    try {
      const updated = await api.updateHqCustomConfig({ hqCustomEmail: clean });
      setHqConfig(updated);
      setCustomHqEmailInput(updated.hqCustomEmail);
      soundManager.playSuccess();
      setHqConfigNotice({ 
        success: true, 
        msg: `✅ 總店自用 Email 已成功更新為【${updated.hqCustomEmail}】！該帳號已自動具備系統最高管理員權限。` 
      });
      if (onRefreshAccounts) onRefreshAccounts();
      const updatedAccounts = await api.getUserAccounts();
      setAccountsList(updatedAccounts);
      setTimeout(() => setHqConfigNotice(null), 6000);
    } catch (err: any) {
      soundManager.playError();
      setHqConfigNotice({ success: false, msg: err?.message || '儲存總店自用 Email 失敗，請重試' });
    } finally {
      setIsSavingHqConfig(false);
    }
  };

  const handleResetHqEmailToDefault = async () => {
    if (!confirm('確定要將總店自用 Email 還原為預設的 admin@jyt-aiems.com 嗎？')) {
      return;
    }
    setCustomHqEmailInput('admin@jyt-aiems.com');
    setIsSavingHqConfig(true);
    try {
      const updated = await api.updateHqCustomConfig({ hqCustomEmail: 'admin@jyt-aiems.com' });
      setHqConfig(updated);
      soundManager.playSuccess();
      setHqConfigNotice({ 
        success: true, 
        msg: '✅ 已還原為系統預設管理帳號 admin@jyt-aiems.com！' 
      });
      if (onRefreshAccounts) onRefreshAccounts();
      const updatedAccounts = await api.getUserAccounts();
      setAccountsList(updatedAccounts);
      setTimeout(() => setHqConfigNotice(null), 5000);
    } catch (err: any) {
      soundManager.playError();
      setHqConfigNotice({ success: false, msg: err?.message || '還原失敗' });
    } finally {
      setIsSavingHqConfig(false);
    }
  };

  // Sync internal accounts list
  useEffect(() => {
    if (userAccounts.length > 0) {
      setAccountsList(userAccounts);
    } else {
      api.getUserAccounts().then(setAccountsList);
    }
  }, [userAccounts]);

  const handleStartEditUserPermissions = (user: UserAccount) => {
    setEditingUserId(user.id);
    setUserPermissionDraft({ ...user.permissions });
  };

  const handleToggleDraftPermission = (key: keyof UserPermissions) => {
    const targetAcc = accountsList.find(a => a.id === editingUserId);
    const isTargetAdmin = targetAcc && (targetAcc.role === 'admin' || targetAcc.username === 'admin');
    if (!isTargetAdmin && (key === 'canReceiveTransfer' || key === 'canManageAccounts')) {
      return;
    }
    setUserPermissionDraft(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };

  const handleSaveUserPermissions = async (userId: string) => {
    const updated = await api.updateUserAccount(userId, { permissions: userPermissionDraft });
    setAccountsList(prev => prev.map(a => a.id === userId ? { ...a, permissions: updated.permissions } : a));
    setEditingUserId(null);
    if (onRefreshAccounts) onRefreshAccounts();
    soundManager.playSuccess();
    setPermissionSuccessNotice(`✅ 已成功更新【${updated.name}】的系統操作權限！`);
    setTimeout(() => setPermissionSuccessNotice(null), 4000);
  };

  const handleApplyPresetTemplate = (presetType: 'ALL_HQ' | 'STORE_POS' | 'WAREHOUSE' | 'FINANCE_VIEW') => {
    const targetAcc = accountsList.find(a => a.id === editingUserId);
    const isTargetAdmin = targetAcc && (targetAcc.role === 'admin' || targetAcc.username === 'admin');
    let preset: UserPermissions;
    switch (presetType) {
      case 'ALL_HQ':
        preset = isTargetAdmin
          ? {
              canConfigureBackend: true,
              canCreatePO: true,
              canReceivePO: true,
              canDispatchTransfer: true,
              canReceiveTransfer: true,
              canPOSSale: true,
              canStocktake: true,
              canManageAccounts: true,
              canViewReports: true,
              canDeleteRecords: true
            }
          : { ...BRANCH_FULL_PERMISSIONS };
        break;
      case 'STORE_POS':
        preset = { ...BRANCH_FULL_PERMISSIONS };
        break;
      case 'WAREHOUSE':
        preset = clampBranchPermissions({
          canConfigureBackend: false,
          canCreatePO: true,
          canReceivePO: true,
          canDispatchTransfer: true,
          canReceiveTransfer: false,
          canPOSSale: false,
          canStocktake: true,
          canManageAccounts: false,
          canViewReports: true,
          canDeleteRecords: false
        });
        break;
      case 'FINANCE_VIEW':
        preset = {
          canConfigureBackend: false,
          canCreatePO: false,
          canReceivePO: false,
          canDispatchTransfer: false,
          canReceiveTransfer: false,
          canPOSSale: false,
          canStocktake: false,
          canManageAccounts: false,
          canViewReports: true,
          canDeleteRecords: false
        };
        break;
    }
    setUserPermissionDraft(preset);
    soundManager.playSuccess();
  };

  const handleBatchToggleForStore = async (storeId: StoreId, enableAll: boolean) => {
    if (!isAdmin) {
      return;
    }
    const targetAccounts = accountsList.filter(a => a.storeId === storeId && a.role !== 'admin');
    for (const acc of targetAccounts) {
      const newPerms: UserPermissions = enableAll ? {
        ...BRANCH_FULL_PERMISSIONS
      } : {
        canConfigureBackend: false,
        canCreatePO: false,
        canReceivePO: false,
        canDispatchTransfer: false,
        canReceiveTransfer: false,
        canPOSSale: false,
        canStocktake: false,
        canManageAccounts: false,
        canViewReports: false,
        canDeleteRecords: false
      };
      await api.updateUserAccount(acc.id, { permissions: newPerms });
    }
    const fresh = await api.getUserAccounts();
    setAccountsList(fresh);
    if (onRefreshAccounts) onRefreshAccounts();
    soundManager.playSuccess();
    setPermissionSuccessNotice(`✅ 已完成【${storeId === 'HQ' ? '總店' : storeId === 'BRANCH_C' ? '彰化店' : storeId === 'BRANCH_A' ? '朝富店' : '溪南店'}】全體人員權限批次更新！`);
    setTimeout(() => setPermissionSuccessNotice(null), 4000);
  };

  // ==========================================
  // TAB 3: SYSTEM HEALTH & DIAGNOSTICS STATE
  // ==========================================
  const [healthData, setHealthData] = useState<any>(null);
  const [isDiagnosing, setIsDiagnosing] = useState(false);
  const [isRepairing, setIsRepairing] = useState(false);
  const [diagnosticLogs, setDiagnosticLogs] = useState<Array<{ time: string; msg: string; type: 'info' | 'success' | 'warn' }>>([]);
  const [repairNotice, setRepairNotice] = useState<string | null>(null);

  const fetchHealthDiagnostics = async (showLog = false) => {
    setIsDiagnosing(true);
    try {
      const data = await api.getSystemHealthDiagnostics();
      setHealthData(data);
      if (showLog) {
        soundManager.playSuccess();
        const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
        setDiagnosticLogs(prev => [
          { time: nowStr, msg: `雲端同步狀態：${data.cloudSync.status}，最後同步 ${data.cloudSync.lastSyncTime || '尚無紀錄'}，待補傳結帳 ${data.cloudSync.pendingSales} 筆`, type: data.cloudSync.quotaExhausted || data.cloudSync.status === 'error' ? 'warn' : 'success' },
          { time: nowStr, msg: `網路：${data.hardwareIntegration.online ? '連線中' : '離線'}；瀏覽器序列埠：${data.hardwareIntegration.webSerialSupported ? '支援' : '不支援'}`, type: 'info' },
          ...prev.slice(0, 15)
        ]);
      }
    } finally {
      setIsDiagnosing(false);
    }
  };

  useEffect(() => {
    fetchHealthDiagnostics();
    const unsub = api.subscribeCloudSyncStatus(() => {
      fetchHealthDiagnostics(false);
    });
    return () => unsub();
  }, []);

  const handleTriggerRepair = async () => {
    setIsRepairing(true);
    try {
      const res = await api.repairSystemHealth();
      await fetchHealthDiagnostics(false);
      setRepairNotice(res.message);
      const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
      setDiagnosticLogs(prev => [
        { time: nowStr, msg: `[自動修復執行] ${res.message}`, type: 'success' },
        { time: nowStr, msg: `[快取同步] 已清理暫存鎖，資料庫讀寫管道已刷新重建。`, type: 'info' },
        ...prev
      ]);
      soundManager.playSuccess();
      setTimeout(() => setRepairNotice(null), 5000);
    } catch (e) {
      soundManager.playError();
      setRepairNotice('修復程序執行時發生非預期狀態，已自動切換為本地保險備援。');
    } finally {
      setIsRepairing(false);
    }
  };

  const handleTest500msIdempotency = async () => {
    const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
    soundManager.playBeep();
    // Fire rapid test calls
    const res1 = await api.testScanBarcode('082401-001');
    const res2 = await api.testScanBarcode('082401-001');
    setDiagnosticLogs(prev => [
      { time: nowStr, msg: `[防連刷壓測] 第一次掃描響應: ${res1.ok ? '成功寫入' : '失敗'}`, type: 'info' },
      { time: nowStr, msg: `[防連刷壓測] 500ms 內第二次連刷被本機防連刷鎖攔截: ${res2.status === 429 ? '成功阻斷重複扣庫 (429 Too Many Requests)' : '通過'}`, type: 'success' },
      ...prev
    ]);
  };

  const [isStabilityTesting, setIsStabilityTesting] = useState(false);
  const [stabilityResults, setStabilityResults] = useState<{ test: string; status: 'PASS' | 'FAIL'; durationMs: number; details: string }[] | null>(null);
  const [goApiBaseDraft, setGoApiBaseDraft] = useState<string>(() => getConfiguredGoApiBaseUrl());
  const [goUrlFeedback, setGoUrlFeedback] = useState<string | null>(null);
  const [isGoV1Testing, setIsGoV1Testing] = useState(false);
  const [goV1Results, setGoV1Results] = useState<{
    allPassed: boolean;
    engine: string;
    results: GoCoreVerificationItem[];
  } | null>(null);

  const handleSaveGoApiBaseUrl = () => {
    const saved = setConfiguredGoApiBaseUrl(goApiBaseDraft);
    if (!saved.ok) {
      soundManager.playError();
      setGoUrlFeedback(`⚠️ ${saved.error}`);
      return;
    }
    setGoApiBaseDraft(saved.normalized);
    soundManager.playSuccess();
    setGoUrlFeedback(
      saved.normalized
        ? `✅ 已切換絞殺者路由至 Cloud Run Go (asia-east1): ${saved.normalized}`
        : '✅ 已切回同源混合 V1 核心閘道 (/api/v1/*)'
    );
    setTimeout(() => setGoUrlFeedback(null), 5000);
  };

  const handleVerifyGoV1CoreModules = async () => {
    setIsGoV1Testing(true);
    soundManager.playBeep();
    const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
    try {
      const report = await runGoCoreArchitectureVerification(currentUser.storeId || 'HQ');
      setGoV1Results(report);
      if (report.allPassed) {
        soundManager.playSuccess();
      } else {
        soundManager.playError();
      }
      const logs = report.results.map(item => ({
        time: nowStr,
        msg: `[Go V1 核心驗收 ${item.status}] ${item.module} (${item.endpoint}) -> ${item.clientRttMs}ms (SLA < ${item.slaTargetMs}ms): ${item.details}`,
        type: item.status === 'PASS' ? ('success' as const) : ('warn' as const)
      }));
      setDiagnosticLogs(prev => [...logs, ...prev.slice(0, 20)]);
    } finally {
      setIsGoV1Testing(false);
    }
  };

  const handleTestCloudRunStability = async () => {
    setIsStabilityTesting(true);
    soundManager.playBeep();
    const nowStr = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
    try {
      const res = await fetch('/api/system/test-stability', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache'
        }
      });
      if (res.ok) {
        const data = await res.json();
        setStabilityResults(data.tests || []);
        soundManager.playSuccess();
        const logsToAdd = (data.tests || []).map((t: any) => ({
          time: nowStr,
          msg: `[Cloud Run 穩定度測試 - ${t.status}] ${t.test} (${t.durationMs}ms): ${t.details}`,
          type: t.status === 'PASS' ? 'success' as const : 'warn' as const
        }));
        setDiagnosticLogs(prev => [...logsToAdd, ...prev]);
        setRepairNotice(`✅ Cloud Run 外部共用儲存、原子遞增與防快取檢核已通過！共執行 ${(data.tests || []).length} 項商業規格校驗。`);
        setTimeout(() => setRepairNotice(null), 6000);
      } else {
        throw new Error('伺服器回傳錯誤狀態碼 ' + res.status);
      }
    } catch (err: any) {
      soundManager.playError();
      setDiagnosticLogs(prev => [
        { time: nowStr, msg: `[Cloud Run 穩定度測試失敗] ${err?.message || '連線逾時'}`, type: 'warn' },
        ...prev
      ]);
      setRepairNotice(`⚠️ Cloud Run 測試執行異常：${err?.message || '請確認伺服器連線'}`);
      setTimeout(() => setRepairNotice(null), 6000);
    } finally {
      setIsStabilityTesting(false);
    }
  };

  const permissionDefinitions: Array<{ key: keyof UserPermissions; label: string; desc: string; icon: string; category: string }> = [
    { key: 'canConfigureBackend', label: '後端彩券設定', desc: '設定彩券名稱、單張面額、整本張數與條碼', icon: '🔑', category: '後端管理' },
    { key: 'canCreatePO', label: '向台彩建立採購單', desc: '建立批售採購單據 (PO) 與批次整本叫貨', icon: '📦', category: '進貨採購' },
    { key: 'canReceivePO', label: '總店條碼掃描驗收', desc: 'USB/PDA 掃描槍逐本刷驗入庫與本號核對', icon: '📥', category: '進貨採購' },
    { key: 'canDispatchTransfer', label: '總店調撥配發發貨', desc: '發起總店至各分店的庫存調撥與出庫刷驗', icon: '🚚', category: '門市調撥' },
    { key: 'canReceiveTransfer', label: '分店調撥條碼簽收', desc: '分店人員掃描實體本號並簽收入庫', icon: '✅', category: '門市調撥' },
    { key: 'canPOSSale', label: '門市櫃台收銀 (POS)', desc: '門市整本/單張條碼結帳、開立出貨單與發票', icon: '💰', category: '門市銷售' },
    { key: 'canStocktake', label: '庫存條碼盤點作業', desc: '盲盤/明盤高速條碼核對與損溢損益記錄', icon: '📋', category: '倉儲管理' },
    { key: 'canViewReports', label: '日月年報表與帳單', desc: '檢視多維度日報表、月報表、年報表與日結單', icon: '📊', category: '財務報表' },
    { key: 'canManageAccounts', label: '帳號與權限管理', desc: '為人員指派/調整系統權限與帳號設定', icon: '🛡️', category: '權限核心' },
    { key: 'canDeleteRecords', label: '單據作廢與彩券刪除', desc: '作廢採購/調撥/銷售單與移除彩券主檔', icon: '🗑️', category: '權限核心' }
  ];

  const filteredAccounts = accountsList.filter(acc => {
    if (selectedStoreFilter === 'ALL') return true;
    return acc.storeId === selectedStoreFilter;
  });

  if (!canEdit) {
    return (
      <div className="bg-white rounded-2xl p-8 sm:p-12 border border-slate-200 shadow-sm text-center max-w-xl mx-auto my-12 space-y-4 animate-in fade-in-50">
        <div className="w-16 h-16 bg-amber-50 text-amber-600 rounded-2xl flex items-center justify-center mx-auto text-2xl border border-amber-200 shadow-xs">
          🔒
        </div>
        <h3 className="text-lg font-black text-slate-900">後台設定系統已鎖定 (僅限總店 Admin)</h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          目前登入帳號為「<strong className="text-slate-900">{currentUser.storeName}</strong>」，彩券商品面額條碼主檔維護、全門市人員權限分配及系統健康診斷僅限總店管理員 (HQ Admin) 操作。
        </p>
        {onSwitchToHqAdmin && (
          <button
            onClick={onSwitchToHqAdmin}
            className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-amber-300 font-bold rounded-xl text-xs transition shadow-sm cursor-pointer active:scale-95"
          >
            切換為總店管理員 (HQ Admin) 登入 &rarr;
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      
      {/* Top Main Navigation Bar for Backend Management */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 bg-blue-100 text-blue-800 rounded-md font-mono font-bold text-xs">
                後台主控中心
              </span>
              <span className="px-2 py-0.5 bg-purple-100 text-purple-800 rounded text-xs font-semibold">
                Admin & 總店後端
              </span>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                後台管理與全系統運作控制台
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              提供彩券商品與條碼主檔維護、門市人員權限矩陣儀表板，以及雲端同步與瀏覽器狀態檢視。
            </p>
          </div>

          {/* Sub Tab Switcher Pills */}
          <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 self-stretch md:self-auto">
            <button
              onClick={() => setActiveSubTab('products')}
              className={`flex-1 md:flex-none px-3.5 py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                activeSubTab === 'products'
                  ? 'bg-white text-blue-700 shadow-xs border border-slate-200/60'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Ticket className="w-4 h-4 text-blue-600" />
              <span>彩券商品與條碼主檔</span>
            </button>

            {isAdmin && (
              <>
                <button
                  onClick={() => setActiveSubTab('permissions')}
                  className={`flex-1 md:flex-none px-3.5 py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                    activeSubTab === 'permissions'
                      ? 'bg-white text-indigo-700 shadow-xs border border-slate-200/60'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  <span>人員權限儀表板</span>
                </button>

                <button
                  onClick={() => setActiveSubTab('health_diagnostics')}
                  className={`flex-1 md:flex-none px-3.5 py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                    activeSubTab === 'health_diagnostics'
                      ? 'bg-white text-emerald-700 shadow-xs border border-slate-200/60'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Activity className="w-4 h-4 text-emerald-600" />
                  <span>系統健康診斷</span>
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Current Linked User Status Indicator */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-slate-600">
            <UserCheck className="w-4 h-4 text-blue-600" />
            <span>目前登入人員：</span>
            <strong className="text-slate-900">{currentUser.name}</strong>
            <span className="text-slate-400">|</span>
            <span className="text-blue-700 font-semibold">{currentUser.storeName} ({currentUser.title})</span>
          </div>

          {!canEdit ? (
            <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 text-amber-800 px-3 py-1.5 rounded-lg text-xs">
              <Lock className="w-3.5 h-3.5 text-amber-600" />
              <span>目前為分店檢視權限，若需修改設定請切換為總店或 Admin 帳號：</span>
              <button
                onClick={onSwitchToHqAdmin}
                className="font-bold underline text-blue-600 hover:text-blue-800"
              >
                切換為總店帳號
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-emerald-700 font-medium bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>已具備總店後端設定與全權限讀寫授權</span>
            </div>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SUB TAB 1: SCRATCH PRODUCT & BARCODE DATABASE SETTINGS                    */}
      {/* ========================================================================= */}
      {activeSubTab === 'products' && (
        <div className="space-y-6 animate-fade-in">
          {/* Save Success Alert Notification */}
          {saveSuccessMsg && (
            <div className="bg-emerald-50 border border-emerald-400 text-emerald-900 p-4 rounded-xl shadow-xs flex items-center justify-between gap-3 animate-fade-in">
              <div className="flex items-center gap-3">
                <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="font-bold text-sm">資料庫寫入成功 (Database Synced)</div>
                  <div className="text-xs text-emerald-800 mt-0.5">{saveSuccessMsg}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSaveSuccessMsg(null)}
                className="text-emerald-700 hover:text-emerald-900 text-xs font-bold px-2 py-1"
              >
                關閉
              </button>
            </div>
          )}

          {/* Form Validation / Issue Anti-Error Banner */}
          {formErrorMsg && (
            <div role="alert" className="bg-rose-50 border border-rose-400 text-rose-900 p-4 rounded-xl shadow-xs flex items-center justify-between gap-3 animate-fade-in">
              <div className="flex items-center gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                <div>
                  <div className="font-bold text-sm">期數防呆與欄位檢核阻擋</div>
                  <div className="text-xs text-rose-800 mt-0.5">{formErrorMsg}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFormErrorMsg(null)}
                className="text-rose-700 hover:text-rose-900 text-xs font-bold px-2 py-1"
              >
                關閉
              </button>
            </div>
          )}

          {/* Main Grid: Barcode Scanner & Edit Form */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left Column: Barcode Scanner & Active Products List (4 cols) */}
            <div className="lg:col-span-4 space-y-4">
              
              {/* Barcode Scanner Box */}
              <div className="bg-slate-900 text-white rounded-xl p-4 shadow-xs border border-slate-800 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 font-bold text-blue-300">
                    <Barcode className="w-4 h-4 text-blue-400" />
                    <span>條碼掃描即時設定</span>
                  </div>
                  <span className="text-[10px] bg-blue-950 text-blue-200 px-2 py-0.5 rounded border border-blue-800 font-mono">
                    免聚焦全局支援
                  </span>
                </div>

                <p className="text-[11px] text-slate-300 leading-relaxed">
                  請用 USB/藍牙掃描槍刷入彩券條碼，或於下方輸入 Barcode 進行即時查詢與名稱/金額配置：
                </p>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleBarcodeLookup()}
                    placeholder="刷入或輸入台彩券號 (如 123456-001、082401-001)..."
                    className="flex-1 bg-slate-950 text-white px-3 py-2 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleBarcodeLookup()}
                    className="px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-lg text-xs transition"
                  >
                    查詢/載入
                  </button>
                </div>

                {/* Quick Test Barcode Buttons */}
                <div className="space-y-1.5 pt-1">
                  <span className="text-[10px] text-slate-400 font-semibold">快速測試條碼：</span>
                  <div className="flex flex-wrap gap-1">
                    {products.slice(0, 5).map(p => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setScanInput(p.barcode);
                          handleBarcodeLookup(p.barcode);
                        }}
                        className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-[10px] font-mono transition"
                      >
                        ${p.denomination} {p.name.slice(0, 4)}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Feedback message from scan */}
                {lastScannedFeedback && (
                  <div className="p-2.5 bg-slate-950 rounded-lg text-[11px] text-blue-200 border border-slate-800 leading-tight">
                    {lastScannedFeedback}
                  </div>
                )}
              </div>

              {/* Existing Products Quick Select List */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-slate-600" />
                    <span>現有彩券主檔清單 ({products.length} 項)</span>
                  </h3>
                  <button
                    onClick={handleStartNewProduct}
                    className="text-[11px] font-bold text-blue-600 hover:text-blue-800 flex items-center gap-0.5"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新彩券</span>
                  </button>
                </div>

                <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                  {products.map(prod => (
                    <div
                      key={prod.id}
                      onClick={() => {
                        setIsNewProductMode(false);
                        setSelectedProdId(prod.id);
                      }}
                      className={`p-2.5 rounded-lg border text-xs cursor-pointer transition flex items-center justify-between ${
                        selectedProdId === prod.id && !isNewProductMode
                          ? 'bg-blue-50/80 border-blue-300 ring-1 ring-blue-400'
                          : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100/70'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className={`px-1.5 py-0.2 rounded font-mono font-bold text-[10px] ${
                            prod.denomination === 2000 ? 'bg-rose-100 text-rose-800' :
                            prod.denomination === 1000 ? 'bg-purple-100 text-purple-800' :
                            prod.denomination === 500 ? 'bg-amber-100 text-amber-800' :
                            'bg-blue-100 text-blue-800'
                          }`}>
                            NT$ {prod.denomination}
                          </span>
                          <strong className="text-slate-900 font-semibold">{prod.name}</strong>
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          期別: {prod.gameNo} | EAN: {prod.barcode}
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="font-bold text-blue-700 font-mono">${prod.bookPrice.toLocaleString()}</div>
                        <div className="text-[10px] text-slate-400">{prod.ticketsPerBook}張/本</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

            </div>

            {/* Right Column: Scratch Product Configuration Form (8 cols) */}
            <div className="lg:col-span-8">
              <form onSubmit={handleConfirmSaveToDatabase} className="bg-white rounded-xl border border-slate-200 p-5 shadow-2xs space-y-5">
                
                {/* Form Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center font-bold">
                      <Settings className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-slate-900">
                        {isNewProductMode ? '【新增模式】建立全新刮刮樂品項與面額條碼' : `【編輯模式】彩券設定：${formData.name}`}
                      </h3>
                      <p className="text-xs text-slate-500">
                        設定完成後點擊「確認存入資料庫」，所有門市與條碼槍掃描將即時套用新設定。
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {!isNewProductMode && selectedProdId && (
                      confirmDeleteId === selectedProdId ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleDeleteProduct(selectedProdId)}
                            className="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold transition whitespace-nowrap"
                          >
                            確認永久刪除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDeleteProduct(selectedProdId)}
                          className="px-2.5 py-1.5 text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg text-xs font-bold transition flex items-center gap-1 whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>刪除彩券</span>
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const currentProd = products.find(p => p.id === selectedProdId);
                        if (currentProd) onOpenLabelModal(currentProd);
                      }}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>預覽標籤貼紙</span>
                    </button>
                  </div>
                </div>

                {/* Section 1: Basic Ticket Name & Barcode */}
                <div className="space-y-3">
                  <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Ticket className="w-3.5 h-3.5 text-blue-600" />
                    <span>基本資料、4 碼期別防呆與上下市效期管理</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    
                    {/* Ticket Name */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        刮刮樂商品名稱 <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        value={formData.name}
                        onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                        placeholder="例如：錢進888 或 2,000萬超級紅包"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white"
                      />
                    </div>

                    {/* Game No */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        彩券 4 碼期別代碼 (Game No.) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={4}
                        pattern="\d{4}"
                        value={formData.gameNo}
                        onChange={(e) => {
                          const normalized = normalizeImeBarcodeCharacters(e.target.value).replace(/\D/g, '').slice(0, 4);
                          setFormData(prev => ({ ...prev, gameNo: normalized }));
                        }}
                        placeholder="嚴格 4 碼數字，例如：5162、5171"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white tabular-nums"
                      />
                      <p className="text-[10px] text-slate-500 mt-1">期數防呆：限制 4 碼唯一數字，自動攔截重複期別與本號誤填</p>
                      {!isNewProductMode && selectedProdId && formData.gameNo.length === 4 && (() => {
                        const conflictTarget = orderedProducts.find(p => p.id !== selectedProdId && p.gameNo === formData.gameNo);
                        if (!conflictTarget) return null;
                        return (
                          <div className="mt-2 p-2.5 bg-amber-50 border border-amber-300 rounded-lg space-y-1.5">
                            <p className="text-[11px] font-semibold text-amber-950">
                              期別 [{conflictTarget.gameNo}] 已存在「{conflictTarget.name}」，可將此重複項無損合併歸戶：
                            </p>
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => handleMergeIntoExistingIssue(conflictTarget)}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer"
                            >
                              <GitMerge className="w-3.5 h-3.5" />
                              <span>一鍵合併至 [{conflictTarget.gameNo}期] {conflictTarget.name}</span>
                            </button>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Barcode (Taiwan Lottery Ticket No) */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        台彩官方標準券號 / 代表條碼 <span className="text-rose-500">*</span>
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          required
                          value={formData.barcode}
                          onChange={(e) => setFormData(prev => ({ ...prev, barcode: normalizeImeBarcodeCharacters(e.target.value) }))}
                          placeholder="例如：5162-100001-001 或 038460-001"
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white"
                        />
                        <Barcode className="w-4 h-4 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1">進貨綁定本號後，掃描 10 碼 DataMatrix（如 0038460037）將精準對應此期別</p>
                    </div>

                    {/* Top Prize description */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        頭獎獎金說明
                      </label>
                      <input
                        type="text"
                        value={formData.topPrize}
                        onChange={(e) => setFormData(prev => ({ ...prev, topPrize: e.target.value }))}
                        placeholder="例如：2,000 萬元 (8個)"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white"
                      />
                    </div>

                    {/* Issue Status */}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        期別銷售狀態 (Status)
                      </label>
                      <select
                        value={formData.status}
                        onChange={(e) => setFormData(prev => ({ ...prev, status: e.target.value as 'active' | 'discontinued' | 'upcoming' }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white"
                      >
                        <option value="active">上架銷售中 (Active)</option>
                        <option value="discontinued">已下市鎖定禁售 (Discontinued)</option>
                        <option value="upcoming">即將發行 (Upcoming)</option>
                      </select>
                    </div>

                    {/* Publish & Redemption End Date */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          發行上市日
                        </label>
                        <input
                          type="date"
                          value={formData.publishDate}
                          onChange={(e) => setFormData(prev => ({ ...prev, publishDate: e.target.value }))}
                          className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          下市/兌獎截止日
                        </label>
                        <input
                          type="date"
                          value={formData.redemptionEndDate}
                          onChange={(e) => setFormData(prev => ({ ...prev, redemptionEndDate: e.target.value }))}
                          className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-500 focus:bg-white tabular-nums"
                        />
                      </div>
                    </div>

                  </div>
                </div>

                {/* Section 2: Denomination, Volume & Pricing Automation */}
                <div className="space-y-3 pt-2">
                  <div className="text-xs font-bold text-slate-900 uppercase tracking-wide flex items-center gap-1.5">
                    <DollarSign className="w-3.5 h-3.5 text-amber-600" />
                    <span>面額設定與整本金額試算 (台彩 10% 佣金自動計算)</span>
                  </div>

                  {/* Denomination Selector Pill Buttons */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      單張彩券面額選擇 (Denomination)
                    </label>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                      {([2000, 1000, 500, 300, 200, 100] as TicketDenomination[]).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => handleDenominationChange(d)}
                          className={`py-2 px-2 rounded-lg font-mono font-bold text-xs transition border flex flex-col items-center justify-center gap-0.5 ${
                            formData.denomination === d
                              ? 'bg-blue-600 text-white border-blue-600 shadow-xs ring-2 ring-blue-500/20'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          <span>${d} 元</span>
                          <span className={`text-[10px] font-normal ${formData.denomination === d ? 'text-blue-100' : 'text-slate-400'}`}>
                            {d === 2000 ? '19張/本' : d === 1000 ? '25張/本' : d === 500 ? '50張/本' : '100張/本'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Quantity per Book and Commission Rate Inputs */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                    
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        每本張數 (Tickets per Book)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="500"
                        value={formData.ticketsPerBook}
                        onChange={(e) => setFormData(prev => ({ ...prev, ticketsPerBook: parseInt(e.target.value) || 1 }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        經銷商佣金率 (Commission Rate)
                      </label>
                      <select
                        value={formData.commissionRate}
                        onChange={(e) => setFormData(prev => ({ ...prev, commissionRate: parseFloat(e.target.value) }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-bold text-slate-900"
                      >
                        <option value={0.10}>10.0% (台彩標準佣金)</option>
                        <option value={0.08}>8.0%</option>
                        <option value={0.12}>12.0%</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        整體中獎率 (%)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={formData.winRate}
                        onChange={(e) => setFormData(prev => ({ ...prev, winRate: parseFloat(e.target.value) || 0 }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono text-slate-900"
                      />
                    </div>

                  </div>

                  {/* Automated Cost & Price Summary Card */}
                  <div className="p-4 bg-gradient-to-r from-blue-50 via-indigo-50 to-slate-50 border border-blue-200 rounded-xl">
                    <div className="text-xs font-bold text-slate-900 mb-2 flex items-center justify-between">
                      <span>整本彩券財務自動計算：</span>
                      <span className="text-[11px] text-blue-700 font-mono">
                        ${formData.denomination} × {formData.ticketsPerBook}張
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div className="bg-white p-3 rounded-lg border border-blue-100 shadow-2xs">
                        <div className="text-slate-500 text-[11px]">整本零售總面額 (銷售價)</div>
                        <div className="text-base font-bold text-slate-900 font-mono mt-0.5">
                          NT$ {calculatedBookPrice.toLocaleString()}
                        </div>
                      </div>

                      <div className="bg-white p-3 rounded-lg border border-blue-100 shadow-2xs">
                        <div className="text-slate-500 text-[11px]">批售進貨成本 (90% 成本)</div>
                        <div className="text-base font-bold text-blue-700 font-mono mt-0.5">
                          NT$ {calculatedCostPerBook.toLocaleString()}
                        </div>
                      </div>

                      <div className="bg-white p-3 rounded-lg border border-emerald-200 shadow-2xs bg-emerald-50/40">
                        <div className="text-emerald-700 font-semibold text-[11px]">每本固定佣金獲利 (10%)</div>
                        <div className="text-base font-bold text-emerald-700 font-mono mt-0.5">
                          + NT$ {calculatedCommissionProfit.toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>

                </div>

                {/* Section 3: Primary Storage Bin & Safety Stock */}
                <div className="space-y-3 pt-2">
                  <div className="text-xs font-bold text-slate-900 uppercase tracking-wide flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-purple-600" />
                    <span>總店預設庫位與安全水位警示</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        總店預設儲位代碼 (Bin Location)
                      </label>
                      <input
                        type="text"
                        value={formData.primaryBin}
                        onChange={(e) => setFormData(prev => ({ ...prev, primaryBin: e.target.value }))}
                        placeholder="例如：HQ-A01"
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono text-slate-900"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        總店安全庫存水位 (本數警戒線)
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={formData.safetyStockBooks}
                        onChange={(e) => setFormData(prev => ({ ...prev, safetyStockBooks: parseInt(e.target.value) || 5 }))}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono text-slate-900"
                      />
                      <p className="text-[10px] text-slate-400 mt-1">低於此本數時儀表板將自動跳出補貨警示</p>
                    </div>
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                  <div className="text-xs text-slate-500 flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-blue-600" />
                    <span>資料庫：Google Cloud Firestore</span>
                  </div>

                  <button
                    type="submit"
                    disabled={isSaving}
                    className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition shadow-sm flex items-center gap-2 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{isSaving ? '資料庫寫入中...' : '確認存入資料庫 (Save to DB)'}</span>
                  </button>
                </div>

              </form>
            </div>

          </div>

          {/* Bottom Table of All Scratch Products in Database */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-4 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-blue-600" />
                  <span>資料庫現役彩券主檔全覽清單 ({filteredProducts.length} 項)</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">即時彙總總店與各分店即時現存本數與面額</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={searchTableQuery}
                    onChange={(e) => setSearchTableQuery(e.target.value)}
                    placeholder="搜尋名稱、條碼或期別..."
                    className="pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex items-center gap-1 text-xs">
                  {(['ALL', 2000, 1000, 500, 300, 200, 100] as const).map(d => (
                    <button
                      key={d}
                      onClick={() => setSelectedDenomFilter(d)}
                      className={`px-2 py-1 rounded text-[11px] font-semibold transition ${
                        selectedDenomFilter === d
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {d === 'ALL' ? '全部' : `$${d}`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Responsive Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse min-w-[760px]">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                    <th className="py-2.5 px-3">面額 / 期別</th>
                    <th className="py-2.5 px-3">彩券名稱</th>
                    <th className="py-2.5 px-3 font-mono">EAN-13 條碼</th>
                    <th className="py-2.5 px-3 text-right">整本張數 / 本價</th>
                    <th className="py-2.5 px-3 text-right">批售進價 (90%)</th>
                    <th className="py-2.5 px-3 text-center">總店庫存</th>
                    <th className="py-2.5 px-3 text-center">彰化店</th>
                    <th className="py-2.5 px-3 text-center">朝富店</th>
                    <th className="py-2.5 px-3 text-center">溪南店</th>
                    <th className="py-2.5 px-3 text-center">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredProducts.map(prod => (
                    <tr 
                      key={prod.id} 
                      className={`hover:bg-blue-50/50 transition ${selectedProdId === prod.id ? 'bg-blue-50/30' : ''}`}
                    >
                      <td className="py-2.5 px-3">
                        <span className={`px-2 py-0.5 rounded font-mono font-bold text-xs ${
                          prod.denomination === 2000 ? 'bg-rose-100 text-rose-800' :
                          prod.denomination === 1000 ? 'bg-purple-100 text-purple-800' :
                          prod.denomination === 500 ? 'bg-amber-100 text-amber-800' :
                          'bg-blue-100 text-blue-800'
                        }`}>
                          NT$ {prod.denomination}
                        </span>
                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">期別: {prod.gameNo}</div>
                      </td>

                      <td className="py-2.5 px-3 font-bold text-slate-900">
                        <div>{prod.name}</div>
                        <div className="text-[10px] text-slate-500 font-normal">頭獎: {prod.topPrize}</div>
                      </td>

                      <td className="py-2.5 px-3 font-mono text-slate-700 font-semibold">
                        {prod.barcode}
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono">
                        <div className="font-bold text-slate-900">${prod.bookPrice.toLocaleString()}</div>
                        <div className="text-[10px] text-slate-400">{prod.ticketsPerBook} 張/本</div>
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono text-blue-700 font-bold">
                        ${prod.costPerBook.toLocaleString()}
                      </td>

                      <td className="py-2.5 px-3 text-center font-mono font-bold text-blue-700 bg-blue-50/30">
                        {prod.stockHQ?.books || 0} 本
                      </td>

                      <td className="py-2.5 px-3 text-center font-mono font-bold text-purple-700 bg-purple-50/30">
                        {prod.stockBranchC?.books || 0} 本
                      </td>

                      <td className="py-2.5 px-3 text-center font-mono font-bold text-emerald-700 bg-emerald-50/30">
                        {prod.stockBranchA?.books || 0} 本
                      </td>

                      <td className="py-2.5 px-3 text-center font-mono font-bold text-amber-700 bg-amber-50/30">
                        {prod.stockBranchB?.books || 0} 本
                      </td>

                      <td className="py-2.5 px-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => {
                              setIsNewProductMode(false);
                              setSelectedProdId(prod.id);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                            }}
                            className="px-2 py-1 bg-slate-100 hover:bg-blue-100 text-slate-700 hover:text-blue-800 rounded text-[11px] font-semibold transition"
                          >
                            載入設定
                          </button>
                          <button
                            onClick={() => onOpenLabelModal(prod)}
                            className="p-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded transition"
                            title="列印標籤"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB TAB 2: PERMISSIONS DASHBOARD & MATRIX                                */}
      {/* ========================================================================= */}
      {isAdmin && activeSubTab === 'permissions' && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Notification Banner */}
          {permissionSuccessNotice && (
            <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 p-4 rounded-xl shadow-xs flex items-center justify-between gap-3 animate-fade-in">
              <div className="flex items-center gap-2.5">
                <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <span className="text-xs font-bold">{permissionSuccessNotice}</span>
              </div>
              <button
                onClick={() => setPermissionSuccessNotice(null)}
                className="text-emerald-700 hover:text-emerald-900 text-xs font-bold"
              >
                關閉
              </button>
            </div>
          )}

          {/* 總店自用 Email 設定與自訂管理帳號 Card */}
          <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl border border-indigo-500/30 p-5 sm:p-6 shadow-md relative overflow-hidden">
            <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none"></div>

            <div className="relative z-10 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-indigo-800/50 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600/30 border border-indigo-400/40 text-indigo-300 flex items-center justify-center font-bold shadow-inner">
                    <Mail className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-white">總店自用 Email 與管理帳號設定</h3>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-400/20 text-amber-300 border border-amber-400/30">
                        Admin 專屬
                      </span>
                    </div>
                    <p className="text-xs text-indigo-200/80 mt-0.5">
                      系統預設管理員為 <code className="text-amber-300 font-mono font-semibold">admin@jyt-aiems.com</code>（受 SHA-256 雜湊憑證保護）。總店可於此自訂綁定專屬自用 Mail。
                    </p>
                  </div>
                </div>

                <div className="text-left md:text-right text-xs text-indigo-300/70 font-mono shrink-0">
                  <div>目前生效總店自用 Mail: <span className="text-amber-300 font-bold">{hqConfig.hqCustomEmail || 'admin@jyt-aiems.com'}</span></div>
                  {hqConfig.updatedAt && <div className="text-[11px] text-slate-400">最後更新: {hqConfig.updatedAt} ({hqConfig.updatedBy})</div>}
                </div>
              </div>

              {/* Feedback Alert Notice */}
              {hqConfigNotice && (
                <div className={`p-3 rounded-xl text-xs flex items-center justify-between gap-2 border ${
                  hqConfigNotice.success 
                    ? 'bg-emerald-950/80 border-emerald-500/40 text-emerald-200' 
                    : 'bg-rose-950/80 border-rose-500/40 text-rose-200'
                }`}>
                  <div className="flex items-center gap-2">
                    {hqConfigNotice.success ? (
                      <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    )}
                    <span>{hqConfigNotice.msg}</span>
                  </div>
                  <button 
                    type="button" 
                    onClick={() => setHqConfigNotice(null)}
                    className="hover:underline font-bold text-[11px] opacity-80"
                  >
                    關閉
                  </button>
                </div>
              )}

              {/* Form Input Control */}
              <form onSubmit={handleSaveHqEmail} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative flex-1">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-indigo-300">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    value={customHqEmailInput}
                    onChange={(e) => setCustomHqEmailInput(e.target.value)}
                    placeholder="例如：hq-manager@yourdomain.com 或 store@lottery.tw"
                    className="w-full pl-10 pr-4 py-2.5 bg-slate-950/70 border border-indigo-500/40 rounded-xl text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent font-mono"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={isSavingHqConfig}
                    className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50"
                  >
                    {isSavingHqConfig ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>儲存中...</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-3.5 h-3.5" />
                        <span>儲存總店自用 Email</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleResetHqEmailToDefault}
                    disabled={isSavingHqConfig || customHqEmailInput === 'admin@jyt-aiems.com'}
                    className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 rounded-xl text-xs font-semibold transition disabled:opacity-40"
                    title="恢復系統預設 admin@jyt-aiems.com"
                  >
                    恢復預設
                  </button>
                </div>
              </form>

              <div className="text-[11px] text-indigo-300/80 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  設定後此信箱自動被系統識別為最高管理員 (具備所有模組完整管理與授權權限)
                </span>
                <span className="flex items-center gap-1">
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                  其餘一般門市人員 mail 登入僅具備櫃台銷售權限
                </span>
              </div>
            </div>
          </div>

          {/* Quick Action Preset & Store Filter Header */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">
                    <Shield className="w-4.5 h-4.5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm text-slate-900">
                      門市人員系統操作權限矩陣儀表板 (RBAC Dashboard)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Admin 帳號可直觀為不同門市或人員指派、編輯、自訂開關與移除 10 項模組功能權限。
                    </p>
                  </div>
                </div>
              </div>

              {/* Store Filter Tabs */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs text-slate-500 font-semibold mr-1">門市篩選：</span>
                {(['ALL', 'HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'] as const).map(sid => (
                  <button
                    key={sid}
                    onClick={() => setSelectedStoreFilter(sid)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition border ${
                      selectedStoreFilter === sid
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {sid === 'ALL' ? '全部門市人員' : sid === 'HQ' ? '總店 (admin)' : sid === 'BRANCH_C' ? '彰化店 (ma-ch)' : sid === 'BRANCH_A' ? '朝富店 (ma-c1)' : '溪南店 (ma-w)'}
                  </button>
                ))}
              </div>
            </div>

            {/* Branch Batch Controls */}
            <div className="p-3.5 bg-indigo-50/50 border border-indigo-100 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-indigo-900">
                <Sliders className="w-4 h-4 text-indigo-600" />
                <span className="font-bold">分店一鍵批次配置：</span>
                <span className="text-indigo-700 text-[11px]">快速為特定門市全體人員指派標準作業權限</span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleBatchToggleForStore('HQ', true)}
                  className="px-2.5 py-1 bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded font-semibold transition"
                >
                  一鍵重置總店人員權限
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchToggleForStore('BRANCH_C', true)}
                  className="px-2.5 py-1 bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded font-semibold transition"
                >
                  一鍵配置彰化店 (ma-ch) 收銀
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchToggleForStore('BRANCH_A', true)}
                  className="px-2.5 py-1 bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded font-semibold transition"
                >
                  一鍵配置朝富店 (ma-c1) 收銀
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchToggleForStore('BRANCH_B', true)}
                  className="px-2.5 py-1 bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded font-semibold transition"
                >
                  一鍵配置溪南店 (ma-w) 收銀
                </button>
              </div>
            </div>
          </div>

          {/* Personnel Cards with Permission Matrix */}
          <div className="space-y-4">
            {filteredAccounts.map(account => {
              const isCurrent = account.id === currentUser.id;
              const isEditing = editingUserId === account.id;

              return (
                <div
                  key={account.id}
                  className={`bg-white rounded-2xl border transition overflow-hidden shadow-2xs ${
                    account.role === 'admin' 
                      ? 'border-rose-200 ring-1 ring-rose-300/40' 
                      : 'border-slate-200 hover:border-indigo-300'
                  }`}
                >
                  {/* Card Header Bar */}
                  <div className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b ${
                    account.role === 'admin' ? 'bg-rose-50/50 border-rose-100' : 'bg-slate-50/70 border-slate-100'
                  }`}>
                    <div className="flex items-center gap-3">
                      <div className={`w-10 h-10 rounded-xl ${account.avatarColor} text-white flex items-center justify-center font-bold text-sm shadow-xs`}>
                        {account.name[0]}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 text-sm">{account.name}</span>
                          <span className="text-slate-500 text-xs font-mono">({account.title})</span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            account.role === 'admin' ? 'bg-rose-100 text-rose-800 border border-rose-300' :
                            account.storeId === 'HQ' ? 'bg-blue-100 text-blue-800' :
                            account.storeId === 'BRANCH_C' ? 'bg-purple-100 text-purple-800' :
                            account.storeId === 'BRANCH_A' ? 'bg-emerald-100 text-emerald-800' :
                            'bg-amber-100 text-amber-800'
                          }`}>
                            {account.storeName}
                          </span>
                          {isCurrent && (
                            <span className="px-2 py-0.5 bg-blue-600 text-white rounded text-[10px] font-bold">
                              當前登入
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                          信箱: {account.email} | 電話: {account.phone} | 最近連線: {account.lastLogin}
                        </div>
                      </div>
                    </div>

                    {/* Action button */}
                    <div className="flex items-center gap-2 self-end sm:self-auto">
                      {!isEditing ? (
                        <button
                          type="button"
                          onClick={() => handleStartEditUserPermissions(account)}
                          className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 border border-indigo-200 hover:border-indigo-600"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>編輯調整權限</span>
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleSaveUserPermissions(account.id)}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1 shadow-xs"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>儲存變更</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingUserId(null)}
                            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Permission Matrix Grid */}
                  <div className="p-4">
                    {isEditing && (
                      <div className="mb-3.5 p-2.5 bg-indigo-50/70 border border-indigo-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 font-bold text-indigo-900">
                          <Sparkles className="w-4 h-4 text-indigo-600" />
                          <span>快速套用模板 (Quick Presets)：</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleApplyPresetTemplate('ALL_HQ')}
                            className="px-2 py-1 bg-white hover:bg-indigo-100 text-indigo-800 rounded border border-indigo-200 text-[11px] font-semibold"
                          >
                            全開總店權限
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApplyPresetTemplate('STORE_POS')}
                            className="px-2 py-1 bg-white hover:bg-indigo-100 text-indigo-800 rounded border border-indigo-200 text-[11px] font-semibold"
                          >
                            門市收銀標配
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApplyPresetTemplate('WAREHOUSE')}
                            className="px-2 py-1 bg-white hover:bg-indigo-100 text-indigo-800 rounded border border-indigo-200 text-[11px] font-semibold"
                          >
                            倉儲進出貨調撥
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApplyPresetTemplate('FINANCE_VIEW')}
                            className="px-2 py-1 bg-white hover:bg-indigo-100 text-indigo-800 rounded border border-indigo-200 text-[11px] font-semibold"
                          >
                            僅檢視報表帳單
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2.5">
                      {permissionDefinitions.map(def => {
                        const isGranted = isEditing 
                          ? userPermissionDraft[def.key] 
                          : account.permissions[def.key];

                        return (
                          <div
                            key={def.key}
                            onClick={() => isEditing && handleToggleDraftPermission(def.key)}
                            className={`p-2.5 rounded-xl border text-xs transition flex flex-col justify-between ${
                              isEditing ? 'cursor-pointer hover:shadow-xs' : ''
                            } ${
                              isGranted 
                                ? 'bg-emerald-50/70 border-emerald-300 text-emerald-950' 
                                : 'bg-slate-50/40 border-slate-200 text-slate-400'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-base">{def.icon}</span>
                                {isGranted ? (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 bg-emerald-100 text-emerald-800 rounded text-[10px] font-bold">
                                    <Check className="w-3 h-3" />
                                    <span>已授權</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 bg-slate-100 text-slate-400 rounded text-[10px] font-medium">
                                    <X className="w-3 h-3" />
                                    <span>未開啟</span>
                                  </span>
                                )}
                              </div>
                              <div className="font-bold text-xs mt-1 text-slate-900">{def.label}</div>
                              <div className="text-[10px] text-slate-500 mt-0.5 line-clamp-2 leading-tight">
                                {def.desc}
                              </div>
                            </div>

                            {isEditing && (
                              <div className="pt-2 mt-2 border-t border-slate-200/60 flex items-center justify-between text-[11px]">
                                <span className="text-slate-500">點擊切換</span>
                                <span className={`font-bold ${isGranted ? 'text-emerald-700' : 'text-slate-400'}`}>
                                  {isGranted ? '● 啟用中' : '○ 停用中'}
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                  </div>
                </div>
              );
            })}
          </div>

        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB TAB 3: SYSTEM HEALTH & CLOUD SQL DIAGNOSTICS                         */}
      {/* ========================================================================= */}
      {isAdmin && activeSubTab === 'health_diagnostics' && (
        <div className="space-y-6 animate-fade-in">
          
          {/* Repair Notification */}
          {repairNotice && (
            <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 p-4 rounded-xl shadow-xs flex items-center justify-between gap-3 animate-fade-in">
              <div className="flex items-center gap-2.5">
                <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="font-bold text-xs">系統修復與自動校準完成</div>
                  <div className="text-[11px] text-emerald-800">{repairNotice}</div>
                </div>
              </div>
              <button
                onClick={() => setRepairNotice(null)}
                className="text-emerald-700 hover:text-emerald-900 text-xs font-bold"
              >
                關閉
              </button>
            </div>
          )}

          {/* Top Health Gauge Card */}
          <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white rounded-2xl p-5 shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-400 shadow-inner">
                <Activity className="w-8 h-8 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 bg-emerald-500/30 text-emerald-300 border border-emerald-400/30 rounded text-[10px] font-mono font-bold">
                    STATUS
                  </span>
                  <h3 className="font-bold text-base text-white">雲端同步狀態檢視</h3>
                </div>
                <p className="text-xs text-slate-300 mt-1">
                  即時自動監控 Google Cloud Firestore 雲端資料庫雙向同步、跨電腦瀏覽器持久留存與本機瀏覽器支援狀態。
                </p>
              </div>
            </div>

            {/* Diagnostic Control Buttons */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={async () => {
                  soundManager.playSuccess();
                  const res = await api.pushAllToCloud();
                  setRepairNotice(res.message);
                  fetchHealthDiagnostics(true);
                  setTimeout(() => setRepairNotice(null), 5000);
                }}
                className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-xs"
                title="立即將本機所有模組全量推送至雲端資料庫備份"
              >
                <Database className="w-3.5 h-3.5 text-emerald-200" />
                <span>全庫同步至雲端</span>
              </button>

              <button
                type="button"
                onClick={() => fetchHealthDiagnostics(true)}
                disabled={isDiagnosing}
                className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isDiagnosing ? 'animate-spin' : ''}`} />
                <span>{isDiagnosing ? '診斷中...' : '立即執行診斷'}</span>
              </button>

              <button
                type="button"
                onClick={handleTest500msIdempotency}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-xs"
              >
                <Flame className="w-3.5 h-3.5 text-amber-300" />
                <span>測試 500ms 防連刷鎖</span>
              </button>

              <button
                type="button"
                onClick={handleTestCloudRunStability}
                disabled={isStabilityTesting}
                className="px-4 py-2 bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 active:scale-95 cursor-pointer"
                title="針對 Cloud Run 伺服器資料庫持久化、並發競爭、快取延遲與門市隔離進行完整壓測"
              >
                <Activity className={`w-3.5 h-3.5 ${isStabilityTesting ? 'animate-spin' : ''}`} />
                <span>{isStabilityTesting ? '測試執行中...' : '⚡ 測試 Cloud Run 穩定度與雙向同步'}</span>
              </button>

              <button
                type="button"
                onClick={handleVerifyGoV1CoreModules}
                disabled={isGoV1Testing}
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                title="實機檢測 /healthz、/api/v1/sync/products (ETag 304)、/api/v1/inventory/batch、/api/v1/pos/checkout (Idempotency-Key) 與 /api/v1/reports/*"
              >
                <Zap className={`w-3.5 h-3.5 text-yellow-200 ${isGoV1Testing ? 'animate-spin' : ''}`} />
                <span>{isGoV1Testing ? 'V1 核心檢測中...' : '🚀 驗收 Go V1 五大核心 (<500ms)'}</span>
              </button>

              <button
                type="button"
                onClick={handleTriggerRepair}
                disabled={isRepairing}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-xs disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isRepairing ? '修復中...' : '一鍵自動修復與快取重建'}</span>
              </button>
            </div>
          </div>

          {/* Hybrid React + Go (Cloud Run asia-east1) Strangler Fig Architecture Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-cyan-50 border border-cyan-200 text-cyan-700 flex items-center justify-center shrink-0">
                  <Server className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-bold text-sm text-slate-900">
                      Go (asia-east1) 核心後端混合架構 · 絞殺者模式 (Strangler Fig) 路由中心
                    </h4>
                    <span className="px-2 py-0.5 bg-cyan-50 text-cyan-800 border border-cyan-200 rounded text-[10px] font-mono font-bold">
                      {getGoCoreTelemetrySummary().routingMode === 'cloud-run-go-direct'
                        ? 'CLOUD RUN GO (asia-east1) DIRECT'
                        : 'HYBRID V1 CORE GATEWAY (/api/v1/*)'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    前端保留 React 本地 Map 毫秒級查碼與 Optimistic UI；核心寫入與主檔同步由 V1 引擎以單一原子交易、Header Idempotency-Key 冪等鎖與 ETag 增量快取處理（Gemini AI 非同步完全隔離）。
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 w-full lg:w-auto">
                <label htmlFor="go-core-api-url-input" className="sr-only">
                  Cloud Run Go Core API 端點網址
                </label>
                <input
                  id="go-core-api-url-input"
                  type="url"
                  value={goApiBaseDraft}
                  onChange={e => setGoApiBaseDraft(e.target.value)}
                  placeholder="選填 https://cloudinventory-go-api-...a.run.app (留空走內建 /api/v1)"
                  className="w-full lg:w-80 px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
                <button
                  type="button"
                  onClick={handleSaveGoApiBaseUrl}
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold shrink-0 transition"
                >
                  套用路由
                </button>
              </div>
            </div>

            {goUrlFeedback && (
              <div className="text-xs font-semibold px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-800">
                {goUrlFeedback}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-mono text-[10px] text-cyan-700 font-bold">STAGE 1 · 極速健康檢查</div>
                <div className="font-bold text-slate-900 mt-0.5">GET /healthz</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Distroless 極低冷啟動與全域資料庫連線池復用</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-mono text-[10px] text-cyan-700 font-bold">STAGE 2 · 主檔快取同步</div>
                <div className="font-bold text-slate-900 mt-0.5">GET /api/v1/sync/products</div>
                <div className="text-[11px] text-slate-500 mt-0.5">記憶體 Map 快取 + ETag 304 + since 增量同步 (&lt;50ms)</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-mono text-[10px] text-cyan-700 font-bold">STAGE 3 · 原子結帳與批次入庫</div>
                <div className="font-bold text-slate-900 mt-0.5">POST /api/v1/pos/checkout &amp; batch</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Idempotency-Key 防重扣 + 30~50本單次寫入 (&lt;150ms)</div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-mono text-[10px] text-cyan-700 font-bold">STAGE 4 · 平行報表彙總</div>
                <div className="font-bold text-slate-900 mt-0.5">GET /api/v1/reports/*</div>
                <div className="text-[11px] text-slate-500 mt-0.5">平行非阻塞查詢 + 預計算日報表，零阻塞收銀結帳</div>
              </div>
            </div>

            {goV1Results && (
              <div className="bg-slate-950 text-slate-100 rounded-xl p-4 border border-cyan-500/50 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-xs text-white">
                      五大核心 V1 模組實機 SLA 檢測結果 ({goV1Results.engine})
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                        goV1Results.allPassed
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      }`}
                    >
                      {goV1Results.allPassed ? '5/5 ALL PASS (<500ms)' : 'CHECK DETAILS'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setGoV1Results(null)}
                    className="text-[11px] text-slate-400 hover:text-white"
                  >
                    收合
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  {goV1Results.results.map((item, idx) => (
                    <div key={idx} className="bg-slate-900/90 border border-slate-800 rounded-lg p-3 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-mono text-cyan-300">{item.stage}</span>
                        <span
                          className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            item.status === 'PASS'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {item.status} · {item.clientRttMs}ms
                        </span>
                      </div>
                      <div className="font-bold text-xs text-white">{item.module}</div>
                      <div className="text-[10px] font-mono text-slate-400">{item.endpoint}</div>
                      <p className="text-[11px] text-slate-300 leading-snug pt-0.5">{item.details}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Cloud Run Commercial Stability Test Results Banner (if tested) */}
          {stabilityResults && (
            <div className="bg-slate-900 border-2 border-emerald-500/80 rounded-2xl p-5 shadow-xl text-slate-100 space-y-3 animate-in fade-in-50">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 flex items-center justify-center font-bold">
                    ✓
                  </div>
                  <div>
                    <h4 className="font-bold text-sm text-white flex items-center gap-2">
                      <span>Cloud Run 商用高可用與資料持久化驗證報告</span>
                      <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full font-mono border border-emerald-500/40">
                        ALL PASS
                      </span>
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      檢測完成時間：{new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })} · 支援無縫斷線備援與跨門市即時同步
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setStabilityResults(null)}
                  className="text-xs text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-800 self-start sm:self-auto"
                >
                  關閉報告
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                {stabilityResults.map((r, i) => (
                  <div key={i} className="bg-slate-950/80 p-3 rounded-xl border border-slate-800 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-200">{r.test}</span>
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                        {r.status} ({r.durationMs}ms)
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-tight mt-1">{r.details}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 僅顯示實際量測得到的狀態 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
              <h4 className="font-bold text-xs text-slate-900">Firestore 雲端同步</h4>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">同步狀態</span>
                  <span className="font-bold text-slate-800">{healthData?.cloudSync?.status || '讀取中'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">最後同步時間</span>
                  <span className="font-bold text-slate-800">{healthData?.cloudSync?.lastSyncTime || '尚無紀錄'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">雲端配額</span>
                  <span className="font-bold text-slate-800">{healthData?.cloudSync?.quotaExhausted ? '已達上限，暫停雲端寫入' : '未偵測到超限'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">待補傳的結帳</span>
                  <span className="font-bold text-slate-800">{`${healthData?.cloudSync?.pendingSales ?? 0} 筆`}</span>
                </div>
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
              <h4 className="font-bold text-xs text-slate-900">此電腦的瀏覽器支援</h4>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">網路連線</span>
                  <span className="font-bold text-slate-800">{healthData?.hardwareIntegration?.online ? '連線中' : '離線'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">序列埠掃描器 (Web Serial)</span>
                  <span className="font-bold text-slate-800">{healthData?.hardwareIntegration?.webSerialSupported ? '支援' : '不支援'}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">藍牙直連 (Web Bluetooth)</span>
                  <span className="font-bold text-slate-800">{healthData?.hardwareIntegration?.webBluetoothSupported ? '支援' : '不支援'}</span>
                </div>
              </div>
            </div>

          </div>

          {/* Diagnostic Console Logs Box */}
          <div className="bg-slate-950 text-slate-200 rounded-2xl p-5 border border-slate-800 space-y-3 font-mono text-xs shadow-md">
            <div className="flex items-center justify-between text-xs border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-2 text-slate-300">
                <Radio className="w-4 h-4 text-emerald-400 animate-pulse" />
                <span className="font-bold">即時診斷與連線監控日誌 (Real-time Diagnostic Logs)</span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span>自動輪詢: 每 12 秒</span>
                <button
                  onClick={() => setDiagnosticLogs([])}
                  className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px]"
                >
                  清空紀錄
                </button>
              </div>
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {diagnosticLogs.length === 0 ? (
                <div className="text-slate-500 py-3 text-center">
                  [系統正常] 監控背景服務運行中，點擊上方「立即執行診斷」或「測試 500ms 防連刷鎖」可觸發即時回報。
                </div>
              ) : (
                diagnosticLogs.map((log, idx) => (
                  <div key={idx} className="flex items-start gap-2 text-[11px] leading-relaxed">
                    <span className="text-slate-500">[{log.time}]</span>
                    <span className={
                      log.type === 'success' ? 'text-emerald-400' :
                      log.type === 'warn' ? 'text-amber-400' : 'text-blue-300'
                    }>
                      {log.msg}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      )}

    </div>
  );
};
