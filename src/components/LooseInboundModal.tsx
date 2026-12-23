import { toTaipeiDateTime, taipeiIso } from '../utils/taipeiTime';
import React, { useState, useEffect, useRef } from 'react';
import { 
  Ticket, 
  X, 
  Barcode, 
  Plus, 
  Minus,
  Trash2, 
  CheckCircle, 
  AlertCircle, 
  Sparkles,
  ShieldCheck,
  RotateCcw,
  Edit3,
  Check,
  History,
  RefreshCw
} from 'lucide-react';
import { ScratchProduct, PurchaseOrder, UserAccount, StoreId, InventoryTransaction, TicketDenomination } from '../types';
import { api, getStoreDisplayName } from '../services/api';
import {
  parseTaiwanLotteryBarcode,
  normalizeImeBarcodeCharacters,
  sortProductsPreferCanonical,
  isLegacyPlaceholderProduct
} from '../utils/scratchBarcodeRules';
import { soundManager } from '../utils/audio';

export interface ScannedLooseItem {
  id: string;
  productId: string;
  barcode: string;
  ticketNo: string;
  productName: string;
  gameNo: string;
  denomination: number;
  qty: number;
  scannedAt: string;
}

interface LooseInboundModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ScratchProduct[];
  purchaseOrders: PurchaseOrder[];
  currentUser?: UserAccount;
  defaultStoreId?: StoreId;
  onSuccess: () => void;
}

const DENOMINATION_OPTIONS: TicketDenomination[] = [2000, 1000, 500, 300, 200, 100];

const getStoreStockForProduct = (prod: ScratchProduct, storeId: StoreId) => {
  if (storeId === 'HQ') return prod.stockHQ || { books: 0, openedBooks: 0, looseTickets: 0 };
  if (storeId === 'BRANCH_C') return prod.stockBranchC || { books: 0, openedBooks: 0, looseTickets: 0 };
  if (storeId === 'BRANCH_A') return prod.stockBranchA || { books: 0, openedBooks: 0, looseTickets: 0 };
  return prod.stockBranchB || { books: 0, openedBooks: 0, looseTickets: 0 };
};

export const LooseInboundModal: React.FC<LooseInboundModalProps> = ({
  isOpen,
  onClose,
  products,
  currentUser,
  defaultStoreId,
  onSuccess
}) => {
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const [targetStoreId, setTargetStoreId] = useState<StoreId>(
    isAdmin ? (defaultStoreId || 'HQ') : (currentUser?.storeId || 'BRANCH_C')
  );
  const [activeTab, setActiveTab] = useState<'scan' | 'history'>('scan');
  const [selectedDenomFilter, setSelectedDenomFilter] = useState<number | 'AUTO'>('AUTO');
  const [selectedProductId, setSelectedProductId] = useState<string>('AUTO');
  const [defaultAddQty, setDefaultAddQty] = useState<number>(1);
  const [currentInput, setCurrentInput] = useState('');
  const [scannedList, setScannedList] = useState<ScannedLooseItem[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmCloseWarning, setConfirmCloseWarning] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Inline edit state for pending scanned items (確認入庫前可修改產品面額、數量、序號)
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editItemDenom, setEditItemDenom] = useState<number>(300);
  const [editItemProductId, setEditItemProductId] = useState<string>('');
  const [editItemBarcode, setEditItemBarcode] = useState<string>('');
  const [editItemTicketNo, setEditItemTicketNo] = useState<string>('');
  const [editItemQty, setEditItemQty] = useState<number>(1);

  // History state for post-inbound loose stock-in modification / reversal
  const [looseHistory, setLooseHistory] = useState<InventoryTransaction[]>([]);
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [editTxDenom, setEditTxDenom] = useState<number>(300);
  const [editTxProductId, setEditTxProductId] = useState<string>('');
  const [editTxBarcode, setEditTxBarcode] = useState<string>('');
  const [editTxQty, setEditTxQty] = useState<number>(1);
  const [editTxStoreId, setEditTxStoreId] = useState<StoreId>('HQ');
  const [mutatingTxId, setMutatingTxId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const scannedListRef = useRef<ScannedLooseItem[]>([]);
  const lastHwScanRef = useRef<{ code: string; canonical: string; at: number }>({ code: '', canonical: '', at: 0 });
  const SCAN_ENTER_GUARD_MS = 400;
  const isScannerEnter = (e: { defaultPrevented: boolean }) =>
    e.defaultPrevented || Date.now() - lastHwScanRef.current.at < SCAN_ENTER_GUARD_MS;

  const effectiveStoreId: StoreId = isAdmin ? targetStoreId : (currentUser?.storeId || 'BRANCH_C');
  const effectiveStoreName = getStoreDisplayName(effectiveStoreId);

  const loadLooseHistory = async () => {
    const list = await api.getLooseInboundTransactions(isAdmin ? 'ALL' : effectiveStoreId);
    setLooseHistory(list);
  };

  useEffect(() => {
    scannedListRef.current = scannedList;
  }, [scannedList]);

  useEffect(() => {
    if (isOpen) {
      setCurrentInput('');
      setScannedList([]);
      scannedListRef.current = [];
      lastHwScanRef.current = { code: '', canonical: '', at: 0 };
      setFeedback(null);
      setActiveTab('scan');
      setSelectedDenomFilter('AUTO');
      setSelectedProductId('AUTO');
      setDefaultAddQty(1);
      setEditingItemId(null);
      setEditingTxId(null);
      setTargetStoreId(isAdmin ? (defaultStoreId || 'HQ') : (currentUser?.storeId || 'BRANCH_C'));
      loadLooseHistory();
      setTimeout(() => {
        inputRef.current?.focus();
      }, 150);
    }
  }, [isOpen, isAdmin, defaultStoreId, currentUser?.storeId]);

  const latestLooseScanHandlerRef = useRef<(code: string) => void>(() => {});
  useEffect(() => {
    if (!isOpen || activeTab !== 'scan') return;
    const onHwScan = (evt: Event) => {
      const code = (evt as CustomEvent<{ barcode?: string }>).detail?.barcode;
      if (code) {
        const clean = normalizeImeBarcodeCharacters(code).trim();
        const parsedHw = parseTaiwanLotteryBarcode(clean);
        lastHwScanRef.current = {
          code: clean,
          canonical: parsedHw.isComplete && parsedHw.standardTicketCode ? parsedHw.standardTicketCode : clean,
          at: Date.now()
        };
        latestLooseScanHandlerRef.current(clean);
      }
    };
    window.addEventListener('scratch-purchases-hardware-scan', onHwScan);
    return () => window.removeEventListener('scratch-purchases-hardware-scan', onHwScan);
  }, [isOpen, activeTab]);

  if (!isOpen) return null;

  const orderedProducts = sortProductsPreferCanonical(products);

  const filteredProductsForSelect = selectedDenomFilter === 'AUTO'
    ? orderedProducts
    : orderedProducts.filter(p => Number(p.denomination) === selectedDenomFilter);

  const canonicalDenomCandidates = selectedDenomFilter === 'AUTO'
    ? []
    : filteredProductsForSelect.filter(p => p.status !== 'discontinued' && !isLegacyPlaceholderProduct(p));

  const handleSelectDenomPill = (denom: number | 'AUTO') => {
    setSelectedDenomFilter(denom);
    if (denom === 'AUTO') {
      setSelectedProductId('AUTO');
    } else {
      const candidates = orderedProducts.filter(
        p => Number(p.denomination) === denom && p.status !== 'discontinued' && !isLegacyPlaceholderProduct(p)
      );
      if (candidates.length === 1) {
        setSelectedProductId(candidates[0].id);
      } else {
        // 同面額有多款彩券（如 $200 有 5171 獎金射手、5172 猜拳高手、5169 好運強強滾）時，不強制跳到第一列，保留已選同面額品項或切換為條碼識別／點擊下方期別標籤
        const currentChosen = orderedProducts.find(p => p.id === selectedProductId);
        if (currentChosen && Number(currentChosen.denomination) === denom && !isLegacyPlaceholderProduct(currentChosen)) {
          setSelectedProductId(currentChosen.id);
        } else {
          setSelectedProductId('AUTO');
        }
      }
    }
  };

  // Add a single ticket (or specified qty) to the pre-confirmation staging list
  const handleAddTicket = (
    codeToAdd?: string,
    overrideProd?: ScratchProduct,
    overrideQty?: number,
    options?: { fromHardwareScan?: boolean }
  ) => {
    const sourceCode = codeToAdd !== undefined ? codeToAdd : currentInput;
    const rawInput = normalizeImeBarcodeCharacters(sourceCode).trim();
    const explicitProd = overrideProd || (selectedProductId !== 'AUTO' ? orderedProducts.find(p => p.id === selectedProductId) : undefined);

    // 嚴格禁止在空白輸入時自動偽造「barcodePrefix-003」假序號（避免 2D DataMatrix 掃描槍送出 Enter 時多產生一筆假紀錄）
    if (!rawInput) {
      if (!options?.fromHardwareScan) {
        setFeedback({
          type: 'info',
          text: '請先對準彩券條碼掃描，或輸入單張彩券序號後再加入待確認清單！'
        });
      }
      inputRef.current?.focus();
      return;
    }

    const raw = rawInput;
    const parsed = parseTaiwanLotteryBarcode(raw, orderedProducts);
    if (!parsed.isComplete) {
      soundManager.playError();
      if (options?.fromHardwareScan) {
        setCurrentInput('');
      }
      setFeedback({
        type: 'error',
        text: `【條碼防呆阻擋】條碼 [${raw}] 不完整或張號異常，禁止加入散裝清單！`
      });
      return;
    }

    let targetProd = explicitProd || parsed.matchedProduct;

    if (!targetProd) {
      targetProd = orderedProducts.find(p =>
        (!isLegacyPlaceholderProduct(p) &&
          (p.barcode === raw ||
            p.barcode === parsed.standardTicketCode ||
            p.barcode === parsed.continuousCode)) ||
        (parsed.hasExplicitGameNo && parsed.gameNo && p.gameNo === parsed.gameNo) ||
        (!isLegacyPlaceholderProduct(p) && p.barcodePrefix && raw.startsWith(p.barcodePrefix))
      );
    }

    if (!targetProd) {
      soundManager.playError();
      // 保留待識別條碼於輸入框，方便人員選擇期別後直接補加入（不會與下一筆混雜）
      setCurrentInput(raw);
      setFeedback({
        type: 'error',
        text: selectedDenomFilter !== 'AUTO'
          ? `【請點選對應期別】$${selectedDenomFilter}元共有多款刮刮樂，且條碼 [${raw}] 尚未綁定冊號，請先點選上方期別按鈕（例如 [5171] (200元)獎金射手）後再刷入！`
          : `【期數防呆阻擋】條碼 [${raw}]（本號 ${parsed.bookSerial || '-'}）不含 4 碼期別且尚未綁定彩券主檔！請先於上方下拉選單指定正確 4 碼期別品項，禁止自動猜測期別！`
      });
      return;
    }

    const todayIso = taipeiIso().slice(0, 10);
    if (targetProd.status === 'discontinued' || (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayIso)) {
      soundManager.playError();
      if (options?.fromHardwareScan) setCurrentInput('');
      setFeedback({
        type: 'error',
        text: `【期數防呆阻擋】[期別 ${targetProd.gameNo} · ${targetProd.name}] 已下市或逾截止日 (${targetProd.redemptionEndDate || '-'})，禁止散裝進貨！`
      });
      return;
    }

    if (parsed.hasExplicitGameNo && parsed.gameNo && parsed.gameNo !== targetProd.gameNo) {
      soundManager.playError();
      if (options?.fromHardwareScan) setCurrentInput('');
      setFeedback({
        type: 'error',
        text: `【期數防呆阻擋】條碼內含期別 [${parsed.gameNo}] 與選定彩券 [${targetProd.gameNo} ${targetProd.name}] 不一致，已強制攔截！`
      });
      return;
    }

    // Check duplicate in current batch using both raw barcode and canonical standardTicketCode (e.g. 0069279046 === 069279-046)
    const canonicalIncoming = parsed.standardTicketCode || raw;
    const isDuplicateInBatch = scannedListRef.current.some(item => {
      if (item.barcode === raw) return true;
      const itemParsed = parseTaiwanLotteryBarcode(item.barcode);
      return Boolean(itemParsed.isComplete && itemParsed.standardTicketCode === canonicalIncoming);
    });
    if (isDuplicateInBatch) {
      soundManager.playError();
      setCurrentInput('');
      setFeedback({
        type: 'error',
        text: `【重複刷入防呆】序號 [${raw}] 已在待確認清單中！可點擊下方「編輯」修改面額、張數或序號。`
      });
      inputRef.current?.focus();
      return;
    }

    const ticketNo = parsed.ticketNoString || (raw.includes('-') ? raw.split('-').pop() || '001' : '001');
    const qtyToAdd = Math.max(1, overrideQty !== undefined ? overrideQty : defaultAddQty);
    const newItem: ScannedLooseItem = {
      id: 'loose-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      productId: targetProd.id,
      barcode: raw,
      ticketNo,
      productName: targetProd.name,
      gameNo: targetProd.gameNo,
      denomination: targetProd.denomination,
      qty: qtyToAdd,
      scannedAt: new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
    };

    const nextList = [newItem, ...scannedListRef.current];
    scannedListRef.current = nextList;
    setScannedList(nextList);
    setConfirmCloseWarning(false);
    setCurrentInput('');
    soundManager.playSuccess();
    setFeedback({
      type: 'info',
      text: `已加入待確認清單：[${targetProd.name} ($${targetProd.denomination}元)] 序號 #${ticketNo} (${raw}) x ${qtyToAdd} 張 — ⚠️ 請記得點擊右下角「⚡ 確認散裝進貨入庫」完成正式入庫！`
    });

    inputRef.current?.focus();
  };
  latestLooseScanHandlerRef.current = (code: string) =>
    handleAddTicket(code, undefined, undefined, { fromHardwareScan: true });

  // Start inline editing a pending loose item before stock-in confirmation
  const handleStartEditPending = (item: ScannedLooseItem) => {
    setEditingItemId(item.id);
    setEditItemDenom(item.denomination);
    setEditItemProductId(item.productId);
    setEditItemBarcode(item.barcode);
    setEditItemTicketNo(item.ticketNo);
    setEditItemQty(item.qty || 1);
  };

  // Change denomination during edit: automatically switch to matching canonical product and update barcode prefix
  const handleChangeEditPendingDenom = (newDenom: number) => {
    setEditItemDenom(newDenom);
    const matchedProd = orderedProducts.find(p => Number(p.denomination) === Number(newDenom));
    if (matchedProd) {
      setEditItemProductId(matchedProd.id);
      const tNo = editItemTicketNo.trim().replace(/^#/, '').padStart(3, '0') || '001';
      const newPrefix = matchedProd.barcodePrefix || `${matchedProd.gameNo}01`;
      setEditItemBarcode(`${newPrefix}-${tNo}`);
    }
  };

  // Change product during edit
  const handleChangeEditPendingProduct = (newProdId: string) => {
    setEditItemProductId(newProdId);
    const matchedProd = products.find(p => p.id === newProdId);
    if (matchedProd) {
      setEditItemDenom(matchedProd.denomination);
      const tNo = editItemTicketNo.trim().replace(/^#/, '').padStart(3, '0') || '001';
      const newPrefix = matchedProd.barcodePrefix || `${matchedProd.gameNo}01`;
      setEditItemBarcode(`${newPrefix}-${tNo}`);
    }
  };

  // Change ticket serial number during edit -> auto-sync barcode suffix
  const handleChangeEditPendingTicketNo = (newTNo: string) => {
    setEditItemTicketNo(newTNo);
    const cleanNo = newTNo.trim().replace(/^#/, '');
    if (cleanNo) {
      const padded = cleanNo.padStart(3, '0');
      const prefix = editItemBarcode.includes('-')
        ? editItemBarcode.split('-')[0]
        : (products.find(p => p.id === editItemProductId)?.barcodePrefix || '082801');
      setEditItemBarcode(`${prefix}-${padded}`);
    }
  };

  // Change full barcode serial during edit -> auto-sync ticketNo
  const handleChangeEditPendingBarcode = (newCode: string) => {
    setEditItemBarcode(newCode);
    if (newCode.includes('-')) {
      const suffix = newCode.split('-').pop() || '';
      if (suffix) setEditItemTicketNo(suffix);
    }
  };

  // Save inline edit on a pending loose item and synchronously update product stock status
  const handleSaveEditPending = (id: string) => {
    const newProd = orderedProducts.find(p => p.id === editItemProductId) ||
      orderedProducts.find(p => Number(p.denomination) === Number(editItemDenom));
    if (!newProd) return;

    const cleanCode = editItemBarcode.trim() || `${newProd.barcodePrefix || newProd.gameNo + '01'}-${(editItemTicketNo || '001').padStart(3, '0')}`;
    if (scannedList.some(item => item.id !== id && item.barcode === cleanCode)) {
      soundManager.playError();
      setFeedback({
        type: 'error',
        text: `【序號重複】條碼序號 [${cleanCode}] 已存在於待確認清單中！`
      });
      return;
    }

    const parsed = parseTaiwanLotteryBarcode(cleanCode, products);
    const updatedTicketNo = editItemTicketNo.trim().replace(/^#/, '') || parsed.ticketNoString || '001';
    const safeQty = Math.max(1, Math.floor(Number(editItemQty) || 1));

    setScannedList(prev =>
      prev.map(item =>
        item.id === id
          ? {
              ...item,
              productId: newProd.id,
              productName: newProd.name,
              gameNo: newProd.gameNo,
              denomination: newProd.denomination,
              barcode: cleanCode,
              ticketNo: updatedTicketNo,
              qty: safeQty
            }
          : item
      )
    );
    setEditingItemId(null);
    soundManager.playSuccess();
    setFeedback({
      type: 'success',
      text: `【已更新散裝進貨紀錄】已修改為 [${newProd.name} ($${newProd.denomination}元)] 序號 #${updatedTicketNo} (${cleanCode}) 共 ${safeQty} 張，對應產品在庫狀態已同步更新！`
    });
  };

  // Quick +/- quantity adjustment on a pending loose item
  const handleQuickAdjustPendingQty = (id: string, delta: number) => {
    setScannedList(prev =>
      prev.map(item => {
        if (item.id !== id) return item;
        const nextQty = Math.max(1, (item.qty || 1) + delta);
        return { ...item, qty: nextQty };
      })
    );
  };

  // Delete a pending loose item before confirming stock-in
  const handleRemoveItem = (id: string) => {
    const target = scannedListRef.current.find(it => it.id === id);
    const nextList = scannedListRef.current.filter(item => item.id !== id);
    scannedListRef.current = nextList;
    setScannedList(nextList);
    if (editingItemId === id) setEditingItemId(null);
    if (target) {
      setFeedback({
        type: 'info',
        text: `【已刪除待入庫散裝紀錄】已移除 [${target.productName} ($${target.denomination}元)] 序號 ${target.barcode} (${target.qty} 張)，對應產品在庫狀態已同步扣回！`
      });
    }
  };

  const handleClearAll = () => {
    scannedListRef.current = [];
    setScannedList([]);
    setEditingItemId(null);
    setFeedback({
      type: 'info',
      text: '已清空所有待確認入庫之散裝進貨紀錄，各產品在庫狀態已恢復為目前實際在庫。'
    });
  };

  // Effective staged list including live unsaved edit state for real-time product stock status synchronization
  const effectiveStagedLooseList = scannedList.map(item => {
    if (editingItemId === item.id) {
      const previewProd = products.find(p => p.id === editItemProductId) ||
        products.find(p => Number(p.denomination) === Number(editItemDenom)) ||
        products.find(p => p.id === item.productId);
      return {
        ...item,
        productId: previewProd?.id || item.productId,
        productName: previewProd?.name || item.productName,
        denomination: previewProd?.denomination || item.denomination,
        qty: Math.max(1, Number(editItemQty) || 1)
      };
    }
    return item;
  });

  // Synchronized Product Stock Status Data
  const synchronizedProductStocks = products.map(prod => {
    const st = getStoreStockForProduct(prod, effectiveStoreId);
    const currentBooks = st.books || 0;
    const currentLoose = st.looseTickets || 0;
    const stagedLooseDelta = effectiveStagedLooseList
      .filter(it => it.productId === prod.id)
      .reduce((acc, it) => acc + (it.qty || 1), 0);
    const projectedLoose = currentLoose + stagedLooseDelta;
    const safety = prod.safetyStockBooks || 5;

    const statusBadge = stagedLooseDelta > 0
      ? '散張補貨中'
      : currentBooks >= safety || currentLoose >= 10
        ? '在庫充足'
        : '散張偏低';

    return {
      prod,
      currentBooks,
      currentLoose,
      stagedLooseDelta,
      projectedLoose,
      statusBadge
    };
  });

  const totalLooseTickets = effectiveStagedLooseList.reduce((acc, i) => acc + (i.qty || 1), 0);
  const totalLooseFaceValue = effectiveStagedLooseList.reduce((acc, i) => acc + i.denomination * (i.qty || 1), 0);

  // Submit all loose tickets to store stock
  const handleConfirmInbound = async (closeAfterSuccess: boolean = false) => {
    if (scannedList.length === 0) {
      soundManager.playError();
      setFeedback({
        type: 'error',
        text: '尚未刷入任何散裝彩券！請先刷入至少一張彩券條碼。'
      });
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);

    try {
      const ticketsParam = scannedList.map(item => ({
        ticketBarcode: item.barcode,
        productId: item.productId,
        ticketNo: item.ticketNo,
        qty: item.qty || 1
      }));

      const res = await api.inboundLooseTickets({
        tickets: ticketsParam,
        storeId: effectiveStoreId,
        operatorName: currentUser?.name
      });

      if (res.ok) {
        soundManager.playComplete();
        setFeedback({
          type: 'success',
          text: res.message
        });
        scannedListRef.current = [];
        setScannedList([]);
        setConfirmCloseWarning(false);
        await loadLooseHistory();
        onSuccess();
        if (closeAfterSuccess) {
          onClose();
        }
      } else {
        soundManager.playError();
        setFeedback({
          type: 'error',
          text: res.message
        });
      }
    } catch (e: any) {
      setFeedback({
        type: 'error',
        text: '散裝入庫時發生例外錯誤: ' + (e.message || String(e))
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRequestClose = () => {
    if (scannedList.length > 0 && !confirmCloseWarning) {
      soundManager.playError();
      setConfirmCloseWarning(true);
      return;
    }
    setConfirmCloseWarning(false);
    onClose();
  };

  // Quick simulation presets by denomination (including $300!)
  const handleQuickAddPresetByDenom = (denom: TicketDenomination, baseTicketNo: number) => {
    const prod =
      (selectedProductId !== 'AUTO' ? orderedProducts.find(p => p.id === selectedProductId && Number(p.denomination) === denom) : undefined) ||
      orderedProducts.find(p => Number(p.denomination) === denom) ||
      orderedProducts[0];
    if (!prod) return;
    const prefix = prod.barcodePrefix || `${prod.gameNo}01`;
    let candidateNo = baseTicketNo;
    let candidateCode = `${prefix}-${candidateNo.toString().padStart(3, '0')}`;
    while (scannedList.some(item => item.barcode === candidateCode) && candidateNo < 100) {
      candidateNo += 1;
      candidateCode = `${prefix}-${candidateNo.toString().padStart(3, '0')}`;
    }
    handleAddTicket(candidateCode, prod, defaultAddQty);
  };

  // Start editing an already-committed loose inbound transaction
  const handleStartEditHistoryTx = (tx: InventoryTransaction) => {
    setEditingTxId(tx.id);
    setEditTxDenom(tx.denomination);
    setEditTxProductId(tx.productId);
    setEditTxBarcode(tx.barcode);
    setEditTxQty(Math.max(1, tx.qtyChangeTickets));
    setEditTxStoreId(tx.storeId);
  };

  const handleChangeEditHistoryDenom = (newDenom: number) => {
    setEditTxDenom(newDenom);
    const matchedProd = orderedProducts.find(p => Number(p.denomination) === Number(newDenom));
    if (matchedProd) {
      setEditTxProductId(matchedProd.id);
      const currentSuffix = editTxBarcode.includes('-') ? editTxBarcode.split('-').pop() || '001' : '001';
      setEditTxBarcode(`${matchedProd.barcodePrefix || matchedProd.gameNo + '01'}-${currentSuffix}`);
    }
  };

  const handleSaveEditHistoryTx = async (txId: string) => {
    if (mutatingTxId) return;
    setMutatingTxId(txId);
    try {
      const res = await api.updateLooseInboundTransaction({
        txId,
        newProductId: editTxProductId,
        newDenomination: editTxDenom,
        newBarcode: editTxBarcode,
        newQtyTickets: editTxQty,
        newStoreId: isAdmin ? editTxStoreId : effectiveStoreId
      });
      if (res.ok) {
        setEditingTxId(null);
        setFeedback({ type: 'success', text: res.message });
        await loadLooseHistory();
        onSuccess();
      } else {
        setFeedback({ type: 'error', text: res.message });
      }
    } finally {
      setMutatingTxId(null);
    }
  };

  const handleRevertHistoryTx = async (txId: string) => {
    if (mutatingTxId) return;
    setMutatingTxId(txId);
    try {
      const res = await api.revertLooseInboundTransaction({
        txId,
        reason: '散裝進貨紀錄刪除沖正'
      });
      if (res.ok) {
        setLooseHistory(prev => prev.filter(item => item.id !== txId));
        setFeedback({ type: 'success', text: res.message });
        onSuccess();
      } else {
        setFeedback({ type: 'error', text: res.message });
      }
    } finally {
      setMutatingTxId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
        
        {/* Modal Header */}
        <div className="bg-gradient-to-r from-purple-700 via-fuchsia-700 to-purple-800 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-white/10 rounded-xl">
              <Ticket className="w-5 h-5 text-purple-200" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-base">{effectiveStoreName} 散裝進貨工作台 (散裝一張一張彩券進貨)</h3>
                <span className="px-2 py-0.5 bg-purple-500/40 text-purple-100 rounded text-[10px] font-bold">
                  確認入庫前可編輯面額/數量/序號 & 同步產品在庫狀態
                </span>
              </div>
              <p className="text-xs text-purple-100/80 mt-0.5">
                針對零散、拆封彩券（含 $2,000 / $1,000 / $500 / $300 / $200 / $100 全系列），入庫前可自由編輯產品面額、數量或序號並刪除誤刷紀錄，即時同步【{effectiveStoreName}】散張在庫狀態
              </p>
            </div>
          </div>
          <button
            onClick={handleRequestClose}
            className="p-1.5 hover:bg-white/10 rounded-lg text-white/80 hover:text-white transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {confirmCloseWarning && scannedList.length > 0 && (
          <div className="bg-amber-500 text-slate-950 px-5 py-3 border-b border-amber-600 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span>
              ⚠️ 尚有 {scannedList.length} 筆（共 {totalLooseTickets} 張）散裝彩券在待確認清單中尚未正式寫入【{effectiveStoreName}】庫存！
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleConfirmInbound(true)}
                className="px-3 py-1.5 bg-slate-950 hover:bg-slate-800 text-white rounded-lg font-black cursor-pointer"
              >
                ⚡ 立即確認入庫並關閉
              </button>
              <button
                type="button"
                onClick={() => {
                  setScannedList([]);
                  setConfirmCloseWarning(false);
                  onClose();
                }}
                className="px-3 py-1.5 bg-white/80 hover:bg-white text-slate-900 rounded-lg font-bold cursor-pointer"
              >
                放棄未入庫清單並關閉
              </button>
            </div>
          </div>
        )}

        {/* Mode Switcher Tabs: Scan vs Post-Inbound History Modification */}
        <div className="bg-slate-100 px-5 pt-2.5 border-b border-slate-200 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border-t border-x ${
              activeTab === 'scan'
                ? 'bg-white text-purple-700 border-slate-200 shadow-2xs'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <Ticket className="w-3.5 h-3.5" />
            <span>🎟️ 散裝進貨待確認清單 ({scannedList.length} 筆 / {totalLooseTickets} 張待入庫)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('history');
              loadLooseHistory();
            }}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border-t border-x ${
              activeTab === 'history'
                ? 'bg-white text-purple-700 border-slate-200 shadow-2xs'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>🛠️ 已入庫散裝進貨紀錄編輯 / 刪除 ({looseHistory.length} 筆)</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
          
          {/* Store & Operator Notice */}
          <div className="p-3 rounded-xl border bg-emerald-50 border-emerald-200 text-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                進貨入庫門市：<strong>{effectiveStoreName}</strong>（操作人員：{currentUser?.name || currentUser?.username}，進貨資料與在庫狀態即時同步總店）
              </span>
            </div>
            {isAdmin ? (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-bold text-emerald-800">選擇入庫門市:</span>
                <select
                  value={targetStoreId}
                  onChange={(e) => setTargetStoreId(e.target.value as StoreId)}
                  className="bg-white border border-emerald-300 rounded-lg px-2 py-1 text-xs font-bold text-slate-800"
                >
                  <option value="HQ">總店 (HQ)</option>
                  <option value="BRANCH_C">彰化店 (ma-ch)</option>
                  <option value="BRANCH_A">朝富店 (ma-c1)</option>
                  <option value="BRANCH_B">溪南店 (ma-w)</option>
                </select>
              </div>
            ) : (
              <span className="text-[10px] text-emerald-700 font-mono font-bold">{effectiveStoreName} 散張在庫</span>
            )}
          </div>

          {activeTab === 'scan' ? (
            <>
              {/* Barcode Input & Denomination/Product Selector for continuous scanning */}
              <div className="bg-slate-900 text-white rounded-xl p-4 space-y-3 shadow-inner">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-xs flex items-center gap-1.5 text-purple-300">
                    <Barcode className="w-4 h-4" />
                    <span>單張彩券條碼掃描槍連續刷入 (刷入後可於下方待確認清單編輯或刪除)：</span>
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">按 Enter 即刻刷入</span>
                </div>

                {/* Denomination Filter & Product Selector (Explicitly includes $300!) */}
                <div className="bg-slate-800/90 p-2.5 rounded-xl border border-slate-700/80 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-300 font-bold">選擇產品面額：</span>
                    <button
                      type="button"
                      onClick={() => handleSelectDenomPill('AUTO')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        selectedDenomFilter === 'AUTO'
                          ? 'bg-purple-600 text-white shadow-2xs'
                          : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                      }`}
                    >
                      自動識別條碼
                    </button>
                    {DENOMINATION_OPTIONS.map(denom => (
                      <button
                        key={denom}
                        type="button"
                        onClick={() => handleSelectDenomPill(denom)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition cursor-pointer ${
                          selectedDenomFilter === denom
                            ? 'bg-purple-600 text-white ring-2 ring-purple-400/50 shadow-2xs'
                            : denom === 300
                              ? 'bg-cyan-950/90 text-cyan-300 border border-cyan-700/70 hover:bg-cyan-900'
                              : 'bg-slate-700 text-slate-200 hover:bg-slate-600'
                        }`}
                      >
                        ${denom.toLocaleString()}元
                      </button>
                    ))}
                  </div>

                  {selectedDenomFilter !== 'AUTO' && canonicalDenomCandidates.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-700/70">
                      <span className="text-[11px] text-amber-300 font-bold shrink-0">
                        點選 ${selectedDenomFilter}元 期別：
                      </span>
                      {canonicalDenomCandidates.map(cand => {
                        const isPicked = selectedProductId === cand.id;
                        return (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => setSelectedProductId(cand.id)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
                              isPicked
                                ? 'bg-emerald-600 text-white border-emerald-400 shadow-2xs'
                                : 'bg-slate-900/90 text-slate-200 border-slate-700 hover:border-purple-400 hover:text-white'
                            }`}
                          >
                            [{cand.gameNo}期] {cand.name}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-2 flex items-center gap-2">
                      <span className="text-[11px] text-slate-300 font-bold shrink-0">指定彩券品項：</span>
                      <select
                        value={selectedProductId}
                        onChange={(e) => setSelectedProductId(e.target.value)}
                        className="flex-1 bg-slate-900 border border-slate-700 text-white rounded-lg px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:border-purple-400"
                      >
                        <option value="AUTO">🔍 依刷入條碼自動識別彩券品項 (推薦)</option>
                        {filteredProductsForSelect.map(p => (
                          <option key={p.id} value={p.id}>
                            【${p.denomination}元】[{p.gameNo}期] {p.name} (每本{p.ticketsPerBook}張)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-300 font-bold shrink-0">預設張數：</span>
                      {[1, 2, 5, 10].map(q => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => setDefaultAddQty(q)}
                          className={`px-2 py-1 rounded font-mono font-bold text-[11px] transition cursor-pointer ${
                            defaultAddQty === q
                              ? 'bg-purple-600 text-white'
                              : 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                          }`}
                        >
                          {q}張
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    ref={inputRef}
                    type="text"
                    value={currentInput}
                    onChange={(e) => setCurrentInput(normalizeImeBarcodeCharacters(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (isScannerEnter(e)) {
                          // 掃描槍尾端自動送出的 Enter：2D DataMatrix 已由全域掃描監聽加入清單，此處僅清空輸入框不重複觸發
                          e.preventDefault();
                          setCurrentInput('');
                          return;
                        }
                        e.preventDefault();
                        if (currentInput.trim()) {
                          handleAddTicket();
                        }
                      }
                    }}
                    placeholder="對準彩券背面單張條碼/序號刷入 (例如: 082401-007、082801-018 [$300元] 或 088801-015)..."
                    className="flex-1 bg-slate-800 text-white px-3 py-2 rounded-xl text-xs font-mono border border-slate-700 focus:outline-none focus:border-purple-400 placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddTicket()}
                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>刷入待確認清單</span>
                  </button>
                </div>

                {/* Quick Simulate Single Ticket Buttons (Including +$300!) */}
                <div className="pt-1 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-slate-400">快速模擬散張：</span>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(2000, 3)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-rose-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$2,000 #003
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(1000, 8)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-purple-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$1,000 #008
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(500, 12)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$500 #012
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(300, 18)}
                    className="px-2 py-0.5 bg-cyan-950/90 hover:bg-cyan-900 text-cyan-300 border border-cyan-700/80 rounded text-[10px] font-mono font-bold cursor-pointer"
                  >
                    +$300 #018
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(200, 25)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$200 #025
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetByDenom(100, 38)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-blue-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$100 #038
                  </button>
                </div>
              </div>

              {/* Feedback message */}
              {feedback && (
                <div className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : feedback.type === 'error'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-blue-50 border-blue-200 text-blue-900'
                }`}>
                  {feedback.type === 'success' ? (
                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : feedback.type === 'error' ? (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              {/* Summary Stat Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono">
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-500 font-sans block">本次待入庫散張數量</span>
                  <strong className="text-base text-purple-700">{totalLooseTickets} 張 ({scannedList.length} 筆)</strong>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <span className="text-[10px] text-slate-500 font-sans block">散張面額總值</span>
                  <strong className="text-base text-slate-900">NT$ {totalLooseFaceValue.toLocaleString()}</strong>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 col-span-2 sm:col-span-1 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] text-slate-500 font-sans block">入庫前編輯與刪除</span>
                    <span className="text-xs text-slate-600 font-sans">可改面額/數量/序號並同步在庫</span>
                  </div>
                  {scannedList.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearAll}
                      className="px-2 py-1 text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg text-[11px] font-sans font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>全部清空</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Scanned List Table with Pre-Inbound Edit (Denomination, Quantity, Serial) & Delete + Live Stock Status Sync */}
              <div className="space-y-2 bg-purple-50/40 p-3.5 rounded-xl border border-purple-200">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-bold text-purple-950">
                    📋 待確認入庫散裝進貨紀錄清單 (共 {scannedList.length} 筆 / {totalLooseTickets} 張)：
                  </span>
                  <span className="text-[10px] text-purple-700 font-medium">
                    💡 確認入庫前，可點選「編輯」修改錯誤的<strong>產品面額</strong>、<strong>數量(張數)</strong>或<strong>序號(票號/條碼)</strong>，或點選「刪除」移除紀錄！
                  </span>
                </div>

                <div className="border border-purple-200 bg-white rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                  {scannedList.length > 0 ? (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                        <tr>
                          <th className="py-2 px-2.5 font-semibold">#</th>
                          <th className="py-2 px-2.5 font-semibold">產品面額 / 彩券名稱</th>
                          <th className="py-2 px-2.5 font-semibold">序號 (單張票號 / 條碼)</th>
                          <th className="py-2 px-2.5 font-semibold text-center">進貨數量 (張數)</th>
                          <th className="py-2 px-2.5 font-semibold">對應產品在庫狀態 (同步更新)</th>
                          <th className="py-2 px-2.5 font-semibold text-center">進貨紀錄操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {scannedList.map((item, idx) => {
                          const isEditing = editingItemId === item.id;
                          const activeProdId = isEditing ? editItemProductId : item.productId;
                          const stockSyncInfo = synchronizedProductStocks.find(s => s.prod.id === activeProdId);

                          return (
                            <tr key={item.id} className={isEditing ? 'bg-purple-50/80' : 'hover:bg-slate-50'}>
                              <td className="py-2 px-2.5 text-slate-400 text-[10px]">{scannedList.length - idx}</td>

                              {/* Column 1: Denomination & Product */}
                              <td className="py-2 px-2.5 font-sans">
                                {isEditing ? (
                                  <div className="space-y-1.5">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-bold text-slate-600 shrink-0">面額:</span>
                                      <select
                                        aria-label="編輯散裝產品面額"
                                        value={editItemDenom}
                                        onChange={(e) => handleChangeEditPendingDenom(Number(e.target.value))}
                                        className="bg-white border border-purple-400 rounded px-1.5 py-0.5 text-[11px] font-mono font-bold text-purple-900"
                                      >
                                        {DENOMINATION_OPTIONS.map(d => (
                                          <option key={d} value={d}>${d.toLocaleString()}元</option>
                                        ))}
                                      </select>
                                    </div>
                                    <select
                                      aria-label="編輯散裝彩券品項"
                                      value={editItemProductId}
                                      onChange={(e) => handleChangeEditPendingProduct(e.target.value)}
                                      className="w-full bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-bold text-slate-900"
                                    >
                                      {products.map(p => (
                                        <option key={p.id} value={p.id}>
                                          [${p.denomination}元] {p.name} ({p.gameNo})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : (
                                  <div>
                                    <span className={`px-1.5 py-0.5 rounded font-mono font-bold text-[10px] mr-1 ${
                                      item.denomination === 300
                                        ? 'bg-cyan-100 text-cyan-900 border border-cyan-300'
                                        : 'bg-purple-100 text-purple-800'
                                    }`}>
                                      ${item.denomination}元
                                    </span>
                                    <strong className="text-slate-900">{item.productName}</strong>
                                    <span className="text-slate-400 text-[10px] ml-1">({item.gameNo})</span>
                                  </div>
                                )}
                              </td>

                              {/* Column 2: Serial / Ticket No & Barcode */}
                              <td className="py-2 px-2.5 text-[11px]">
                                {isEditing ? (
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-sans text-slate-600">票號:</span>
                                      <input
                                        type="text"
                                        aria-label="編輯單張票號"
                                        value={editItemTicketNo}
                                        onChange={(e) => handleChangeEditPendingTicketNo(e.target.value)}
                                        className="w-16 bg-white border border-purple-400 rounded px-1.5 py-0.5 text-[11px] font-mono font-bold text-purple-800"
                                        placeholder="018"
                                      />
                                    </div>
                                    <input
                                      type="text"
                                      aria-label="編輯完整條碼序號"
                                      value={editItemBarcode}
                                      onChange={(e) => handleChangeEditPendingBarcode(e.target.value)}
                                      className="w-28 bg-white border border-purple-300 rounded px-1.5 py-0.5 text-[11px] font-mono text-slate-800"
                                      placeholder="082801-018"
                                    />
                                  </div>
                                ) : (
                                  <div>
                                    <div className="font-bold text-purple-700">票號 #{item.ticketNo}</div>
                                    <div className="text-[10px] text-slate-500">{item.barcode}</div>
                                  </div>
                                )}
                              </td>

                              {/* Column 3: Quantity (Tickets) */}
                              <td className="py-2 px-2.5 text-center font-bold text-slate-800">
                                {isEditing ? (
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => setEditItemQty(Math.max(1, editItemQty - 1))}
                                      className="p-1 bg-slate-200 hover:bg-slate-300 rounded text-slate-700 cursor-pointer"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <input
                                      type="number"
                                      aria-label="編輯散裝張數"
                                      min={1}
                                      max={100}
                                      value={editItemQty}
                                      onChange={(e) => setEditItemQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                      className="w-14 bg-white border border-purple-400 rounded px-1 py-1 text-center text-[11px] font-mono font-bold text-purple-800"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setEditItemQty(editItemQty + 1)}
                                      className="p-1 bg-slate-200 hover:bg-slate-300 rounded text-slate-700 cursor-pointer"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleQuickAdjustPendingQty(item.id, -1)}
                                      className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                                      title="減少 1 張"
                                    >
                                      -
                                    </button>
                                    <span className="px-1 text-purple-700 font-bold">{item.qty || 1} 張</span>
                                    <button
                                      type="button"
                                      onClick={() => handleQuickAdjustPendingQty(item.id, +1)}
                                      className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                                      title="增加 1 張"
                                    >
                                      +
                                    </button>
                                  </div>
                                )}
                              </td>

                              {/* Column 4: Synchronized Product Stock Status */}
                              <td className="py-2 px-2.5 font-sans">
                                {stockSyncInfo ? (
                                  <div className="space-y-0.5 font-mono text-[11px]">
                                    <div className="flex items-center gap-1">
                                      <span className="text-slate-500 font-sans text-[10px]">散張:</span>
                                      <span className="text-slate-700 font-bold">{stockSyncInfo.currentLoose}張</span>
                                      <span className="text-purple-700 font-bold">→ 入庫後 {stockSyncInfo.projectedLoose}張</span>
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <span className="px-1.5 py-0.2 bg-purple-100 text-purple-800 rounded text-[10px] font-sans font-bold">
                                        {stockSyncInfo.statusBadge}
                                      </span>
                                      <span className="text-[10px] text-emerald-700 font-bold">
                                        (+{stockSyncInfo.stagedLooseDelta}張 / 整本{stockSyncInfo.currentBooks}本)
                                      </span>
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-slate-400 text-[10px]">同步計算中</span>
                                )}
                              </td>

                              {/* Column 5: Actions (Edit / Delete) */}
                              <td className="py-2 px-2.5 text-center">
                                {isEditing ? (
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleSaveEditPending(item.id)}
                                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-sans font-bold flex items-center gap-0.5 cursor-pointer shadow-2xs"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>儲存</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingItemId(null)}
                                      className="px-2 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-[10px] font-sans font-bold cursor-pointer"
                                    >
                                      取消
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditPending(item)}
                                      className="px-2 py-1 text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg text-[10px] font-sans font-bold flex items-center gap-0.5 transition cursor-pointer"
                                      title="編輯此筆散裝彩券的產品面額、數量或序號"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>編輯</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveItem(item.id)}
                                      className="px-2 py-1 text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg text-[10px] font-sans font-bold flex items-center gap-0.5 transition cursor-pointer"
                                      title="刪除此筆待確認散裝進貨紀錄"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                      <span>刪除</span>
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ) : (
                    <div className="p-8 text-center text-slate-400 text-xs">
                      目前尚未刷入任何散裝彩券，請使用條碼槍刷入或點擊上方快速模擬按鈕（含 +$300 #018）。
                    </div>
                  )}
                </div>

                {/* Live Synchronized Loose Stock Status Board */}
                <div className="pt-2 border-t border-purple-200/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-bold text-purple-950">
                    <span className="flex items-center gap-1">
                      <RefreshCw className="w-3.5 h-3.5 text-purple-600" />
                      <span>📊 【{effectiveStoreName}】各面額產品散張在庫狀態即時同步看板（隨編輯/刪除動態更新）：</span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-1.5">
                    {synchronizedProductStocks.map(stItem => (
                      <div
                        key={stItem.prod.id}
                        className={`p-2 rounded-lg border text-[10px] transition ${
                          stItem.stagedLooseDelta > 0
                            ? 'bg-purple-50 border-purple-400 ring-1 ring-purple-400/40 shadow-2xs'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono font-bold">
                          <span className={stItem.prod.denomination === 300 ? 'text-cyan-700' : 'text-slate-900'}>
                            ${stItem.prod.denomination}
                          </span>
                          <span className={`px-1 py-0.2 rounded text-[9px] font-sans ${
                            stItem.stagedLooseDelta > 0
                              ? 'bg-purple-100 text-purple-800 font-bold'
                              : 'bg-slate-100 text-slate-600'
                          }`}>
                            {stItem.statusBadge}
                          </span>
                        </div>
                        <div className="truncate font-bold text-slate-700 mt-0.5">{stItem.prod.name}</div>
                        <div className="font-mono mt-1 flex items-center justify-between">
                          <span className="text-slate-500">散張:{stItem.currentLoose}張</span>
                          {stItem.stagedLooseDelta > 0 ? (
                            <strong className="text-purple-700">→ {stItem.projectedLoose}張 (+{stItem.stagedLooseDelta})</strong>
                          ) : (
                            <span className="text-slate-400">整本:{stItem.currentBooks}本</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          ) : (
            /* Tab 2: Post-Inbound Loose Stock-In History & Edit / Delete */
            <div className="space-y-3">
              <div className="p-3 bg-purple-50 border border-purple-200 rounded-xl text-purple-900 flex items-center justify-between">
                <div>
                  <div className="font-bold text-xs">🛠️ 已入庫「散裝進貨」紀錄編輯與刪除中心</div>
                  <div className="text-[11px] text-purple-700 mt-0.5">
                    若散裝進貨時選錯產品面額（例如誤選 $200 應為 $300）、輸錯數量或刷錯序號，可於下方直接點選「編輯」或「刪除」，系統將自動同步更新對應產品散張在庫狀態！
                  </div>
                </div>
              </div>

              {feedback && (
                <div className={`p-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}>
                  {feedback.type === 'success' ? (
                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              <div className="border border-slate-200 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
                {looseHistory.length > 0 ? (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2 px-2.5 font-semibold">單號 / 時間</th>
                        <th className="py-2 px-2.5 font-semibold">門市</th>
                        <th className="py-2 px-2.5 font-semibold">產品面額 / 彩券品項</th>
                        <th className="py-2 px-2.5 font-semibold">序號 / 條碼</th>
                        <th className="py-2 px-2.5 font-semibold text-center">進貨數量</th>
                        <th className="py-2 px-2.5 font-semibold text-center">操作 (編輯 / 刪除)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {looseHistory.map(tx => {
                        const isEditingTx = editingTxId === tx.id;
                        return (
                          <tr key={tx.id} className={isEditingTx ? 'bg-purple-50/80' : 'hover:bg-slate-50'}>
                            <td className="py-2 px-2.5 font-mono text-[10px]">
                              <div className="font-bold text-slate-800">{tx.docNo}</div>
                              <div className="text-slate-400">{toTaipeiDateTime(tx.timestamp)}</div>
                            </td>
                            <td className="py-2 px-2.5">
                              {isEditingTx && isAdmin ? (
                                <select
                                  value={editTxStoreId}
                                  onChange={(e) => setEditTxStoreId(e.target.value as StoreId)}
                                  className="bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-bold"
                                >
                                  <option value="HQ">總店</option>
                                  <option value="BRANCH_C">彰化店</option>
                                  <option value="BRANCH_A">朝富店</option>
                                  <option value="BRANCH_B">溪南店</option>
                                </select>
                              ) : (
                                <span className="px-1.5 py-0.5 bg-slate-100 rounded font-bold text-[10px] text-slate-700">
                                  {tx.storeName}
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-2.5">
                              {isEditingTx ? (
                                <div className="space-y-1">
                                  <select
                                    value={editTxDenom}
                                    onChange={(e) => handleChangeEditHistoryDenom(Number(e.target.value))}
                                    className="bg-white border border-purple-400 rounded px-1.5 py-0.5 text-[11px] font-mono font-bold text-purple-900"
                                  >
                                    {DENOMINATION_OPTIONS.map(d => (
                                      <option key={d} value={d}>面額 ${d}元</option>
                                    ))}
                                  </select>
                                  <select
                                    value={editTxProductId}
                                    onChange={(e) => {
                                      setEditTxProductId(e.target.value);
                                      const found = products.find(p => p.id === e.target.value);
                                      if (found) setEditTxDenom(found.denomination);
                                    }}
                                    className="w-full bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-bold"
                                  >
                                    {products.map(p => (
                                      <option key={p.id} value={p.id}>
                                        [${p.denomination}元] {p.name} ({p.gameNo})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <div>
                                  <span className="px-1.5 py-0.5 bg-purple-100 text-purple-800 rounded font-mono font-bold text-[10px] mr-1">
                                    ${tx.denomination}元
                                  </span>
                                  <strong className="text-slate-900">{tx.productName}</strong>
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-2.5 font-mono text-[11px]">
                              {isEditingTx ? (
                                <input
                                  type="text"
                                  value={editTxBarcode}
                                  onChange={(e) => setEditTxBarcode(e.target.value)}
                                  className="w-28 bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-mono"
                                />
                              ) : (
                                tx.barcode
                              )}
                            </td>
                            <td className="py-2 px-2.5 text-center font-mono font-bold text-purple-700">
                              {isEditingTx ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={500}
                                  value={editTxQty}
                                  onChange={(e) => setEditTxQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                  className="w-16 bg-white border border-purple-300 rounded px-1.5 py-1 text-center text-[11px] font-mono"
                                />
                              ) : (
                                `+${tx.qtyChangeTickets} 張`
                              )}
                            </td>
                            <td className="py-2 px-2.5 text-center">
                              {isEditingTx ? (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={mutatingTxId !== null}
                                    onClick={() => handleSaveEditHistoryTx(tx.id)}
                                    className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>{mutatingTxId === tx.id ? '儲存中...' : '儲存'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={mutatingTxId !== null}
                                    onClick={() => setEditingTxId(null)}
                                    className="px-1.5 py-1 bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 rounded text-[10px] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={mutatingTxId !== null}
                                    onClick={() => handleStartEditHistoryTx(tx)}
                                    className="px-2 py-1 text-blue-600 hover:bg-blue-50 disabled:opacity-50 border border-blue-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>編輯</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={mutatingTxId !== null}
                                    onClick={() => handleRevertHistoryTx(tx.id)}
                                    className="px-2 py-1 text-rose-600 hover:bg-rose-50 disabled:opacity-50 border border-rose-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>{mutatingTxId === tx.id ? '沖正中...' : '刪除'}</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="p-8 text-center text-slate-400 text-xs">
                    目前尚無已入庫之散裝彩券進貨紀錄。
                  </div>
                )}
              </div>
            </div>
          )}

        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            點擊「確認散裝進貨入庫」後將即時同步更新【{effectiveStoreName}】對應產品散張在庫狀態並寫入進銷存流水帳
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRequestClose}
              className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-xl text-xs font-bold transition cursor-pointer"
            >
              關閉
            </button>
            {activeTab === 'scan' && (
              <button
                type="button"
                disabled={isSubmitting || scannedList.length === 0}
                onClick={() => handleConfirmInbound(false)}
                className="px-5 py-2 bg-gradient-to-r from-purple-600 to-fuchsia-600 hover:from-purple-500 hover:to-fuchsia-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95"
              >
                <Ticket className="w-4 h-4" />
                <span>{isSubmitting ? '入庫處理中...' : `⚡ 確認散裝進貨入庫並同步在庫狀態 (共 ${totalLooseTickets} 張)`}</span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
