import { taipeiIso, formatTaipeiDateTime } from '../utils/taipeiTime';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { 
  Package, 
  X, 
  Barcode, 
  CheckCircle, 
  AlertCircle, 
  Sparkles, 
  ShieldCheck,
  Info,
  Plus,
  Minus,
  Edit3,
  Trash2,
  Check,
  History,
  RotateCcw,
  RefreshCw
} from 'lucide-react';
import { ScratchProduct, PurchaseOrder, UserAccount, StoreId, TicketDenomination } from '../types';
import { api, getStoreDisplayName } from '../services/api';
import {
  parseTaiwanLotteryBarcode,
  getStandardTicketsPerBook,
  expandBookBarcodeRange,
  normalizeImeBarcodeCharacters,
  sortProductsPreferCanonical,
  isLegacyPlaceholderProduct
} from '../utils/scratchBarcodeRules';
import { soundManager } from '../utils/audio';
import {
  INBOUND_AUTO_BATCH_THRESHOLD,
  loadPersistedStagedInbound,
  savePersistedStagedInbound,
  clearPersistedStagedInbound,
  generateIdempotencyUuid
} from '../utils/perfDiagnostics';

export interface PendingBookBatchItem {
  id: string;
  productId: string;
  productName: string;
  gameNo: string;
  denomination: number;
  ticketsPerBook: number;
  barcodeOrTicket: string;
  bookSerial: string;
  startTicket: string;
  endTicket: string;
  bookCount: number;
}

interface BatchInboundModalProps {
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

export const BatchInboundModal: React.FC<BatchInboundModalProps> = ({
  isOpen,
  onClose,
  products,
  purchaseOrders,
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
  const [scannedBarcode, setScannedBarcode] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('AUTO');
  const [bookCount, setBookCount] = useState<number>(1);
  const [targetPoId, setTargetPoId] = useState<string>(''); // empty means auto-create PO
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmCloseWarning, setConfirmCloseWarning] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string; details?: any } | null>(null);

  // Pre-inbound staging list & inline editing (確認入庫前可編輯產品面額、數量、序號與刪除)
  const [pendingList, setPendingList] = useState<PendingBookBatchItem[]>([]);
  const [editingPendingId, setEditingPendingId] = useState<string | null>(null);
  const [editPendingDenom, setEditPendingDenom] = useState<number>(2000);
  const [editPendingProductId, setEditPendingProductId] = useState<string>('');
  const [editPendingBarcode, setEditPendingBarcode] = useState<string>('');
  const [editPendingBookCount, setEditPendingBookCount] = useState<number>(1);

  // Post-inbound history editing state (已入庫紀錄編輯與刪除)
  const [editingBookKey, setEditingBookKey] = useState<string | null>(null);
  const [editHistoryDenom, setEditHistoryDenom] = useState<number>(2000);
  const [editHistoryProductId, setEditHistoryProductId] = useState<string>('');
  const [editHistorySerial, setEditHistorySerial] = useState<string>('');
  const [editHistoryBookCount, setEditHistoryBookCount] = useState<number>(1);
  const [editHistoryStoreId, setEditHistoryStoreId] = useState<StoreId>('HQ');
  const [mutatingBookKey, setMutatingBookKey] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const pendingListRef = useRef<PendingBookBatchItem[]>([]);
  pendingListRef.current = pendingList;
  const isAutoFlushingRef = useRef<boolean>(false);

  const effectiveStoreId: StoreId = isAdmin ? targetStoreId : (currentUser?.storeId || 'BRANCH_C');

  const orderedProducts = useMemo(() => sortProductsPreferCanonical(products), [products]);
  const filteredProductsForSelect = useMemo(
    () =>
      selectedDenomFilter === 'AUTO'
        ? orderedProducts
        : orderedProducts.filter(p => Number(p.denomination) === selectedDenomFilter),
    [orderedProducts, selectedDenomFilter]
  );
  const canonicalDenomCandidates = useMemo(
    () =>
      selectedDenomFilter === 'AUTO'
        ? []
        : filteredProductsForSelect.filter(p => p.status !== 'discontinued' && !isLegacyPlaceholderProduct(p)),
    [filteredProductsForSelect, selectedDenomFilter]
  );

  const updatePendingWithPersist = useCallback(
    (storeId: StoreId, updater: (prev: PendingBookBatchItem[]) => PendingBookBatchItem[]) => {
      const next = updater(pendingListRef.current);
      pendingListRef.current = next;
      setPendingList(next);
      if (next.length === 0) {
        clearPersistedStagedInbound(storeId, 'batch_modal');
      } else {
        savePersistedStagedInbound(storeId, next, 'batch_modal');
      }
      return next;
    },
    []
  );

  useEffect(() => {
    if (isOpen) {
      const initStore: StoreId = isAdmin ? (defaultStoreId || 'HQ') : (currentUser?.storeId || 'BRANCH_C');
      const restored = loadPersistedStagedInbound<PendingBookBatchItem>(initStore, 'batch_modal');
      setScannedBarcode('');
      setFeedback(
        restored.length > 0
          ? {
              type: 'success',
              message: `已自動從本機暫存復原 ${restored.length} 筆尚未送出的待入庫清單，可繼續掃描或點擊「確認入庫」批次送出！`
            }
          : null
      );
      setBookCount(1);
      setActiveTab('scan');
      setSelectedDenomFilter('AUTO');
      setSelectedProductId('AUTO');
      setPendingList(restored);
      pendingListRef.current = restored;
      setEditingPendingId(null);
      setEditingBookKey(null);
      setTargetStoreId(initStore);
      setTimeout(() => {
        inputRef.current?.focus();
      }, 150);
    }
  }, [isOpen, isAdmin, defaultStoreId, currentUser?.storeId]);

  // 切換目標門市時同步載入該門市對應的本機暫存清單
  useEffect(() => {
    if (!isOpen) return;
    const restored = loadPersistedStagedInbound<PendingBookBatchItem>(effectiveStoreId, 'batch_modal');
    setPendingList(restored);
    pendingListRef.current = restored;
  }, [isOpen, effectiveStoreId]);

  const latestScanHandlerRef = useRef<(code: string) => void>(() => {});
  const lastHwScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const SCAN_ENTER_GUARD_MS = 400;
  const isScannerEnter = (e: { defaultPrevented: boolean }) =>
    e.defaultPrevented || Date.now() - lastHwScanRef.current.at < SCAN_ENTER_GUARD_MS;

  useEffect(() => {
    if (!isOpen || activeTab !== 'scan') return;
    const onHwScan = (evt: Event) => {
      const code = (evt as CustomEvent<{ barcode?: string }>).detail?.barcode;
      if (code) {
        const clean = normalizeImeBarcodeCharacters(code).trim();
        lastHwScanRef.current = { code: clean, at: Date.now() };
        latestScanHandlerRef.current(clean);
      }
    };
    window.addEventListener('scratch-purchases-hardware-scan', onHwScan);
    return () => window.removeEventListener('scratch-purchases-hardware-scan', onHwScan);
  }, [isOpen, activeTab]);

  // Flatten all scanned books from purchase orders for post-inbound modification / reversal (memoized before early return)
  const scannedBooksHistory = useMemo(
    () =>
      !isOpen
        ? []
        : purchaseOrders
            .filter(po => isAdmin || (po.targetStore || 'HQ') === effectiveStoreId)
            .flatMap(po =>
              po.items.flatMap(item => {
                const books =
                  item.scannedBooks && item.scannedBooks.length > 0
                    ? item.scannedBooks.map(b => ({
                        poId: po.id,
                        poNumber: po.poNumber,
                        storeId: (po.targetStore || 'HQ') as StoreId,
                        storeName: getStoreDisplayName((po.targetStore || 'HQ') as StoreId),
                        productId: item.productId,
                        productName: item.name,
                        gameNo: item.gameNo,
                        denomination: item.denomination,
                        bookSerial: b.bookSerial,
                        startTicket: b.startTicket,
                        endTicket: b.endTicket,
                        ticketCount: b.ticketCount,
                        scannedAt: formatTaipeiDateTime(b.scannedAt, false)
                      }))
                    : item.scannedBookSerials.map(serial => ({
                        poId: po.id,
                        poNumber: po.poNumber,
                        storeId: (po.targetStore || 'HQ') as StoreId,
                        storeName: getStoreDisplayName((po.targetStore || 'HQ') as StoreId),
                        productId: item.productId,
                        productName: item.name,
                        gameNo: item.gameNo,
                        denomination: item.denomination,
                        bookSerial: serial,
                        startTicket: `${serial}-001`,
                        endTicket: `${serial}-${(item.ticketsPerBook || 100).toString().padStart(3, '0')}`,
                        ticketCount: item.ticketsPerBook || 100,
                        scannedAt: formatTaipeiDateTime(po.receivedAt || po.orderDate, false)
                      }));
                return books;
              })
            ),
    [isOpen, purchaseOrders, isAdmin, effectiveStoreId]
  );

  const effectiveStagingForStockPreview = useMemo(
    () =>
      pendingList.map(item => {
        if (editingPendingId === item.id) {
          const previewProd =
            products.find(p => p.id === editPendingProductId) ||
            products.find(p => Number(p.denomination) === Number(editPendingDenom)) ||
            products.find(p => p.id === item.productId);
          return {
            ...item,
            productId: previewProd?.id || item.productId,
            productName: previewProd?.name || item.productName,
            denomination: previewProd?.denomination || item.denomination,
            ticketsPerBook: previewProd?.ticketsPerBook || item.ticketsPerBook,
            bookCount: Math.max(1, Number(editPendingBookCount) || 1)
          };
        }
        return item;
      }),
    [pendingList, editingPendingId, products, editPendingProductId, editPendingDenom, editPendingBookCount]
  );

  const synchronizedProductStocks = useMemo(
    () =>
      products.map(prod => {
        const st = getStoreStockForProduct(prod, effectiveStoreId);
        const currentBooks = st.books || 0;
        const currentLoose = st.looseTickets || 0;
        const safety = prod.safetyStockBooks || 5;
        const stagedBooksDelta = effectiveStagingForStockPreview
          .filter(it => it.productId === prod.id)
          .reduce((acc, it) => acc + it.bookCount, 0);
        const projectedBooks = currentBooks + stagedBooksDelta;
        const stagedTicketsDelta = stagedBooksDelta * (prod.ticketsPerBook || 100);

        const statusBadge =
          projectedBooks >= safety
            ? currentBooks < safety && stagedBooksDelta > 0
              ? '補貨後達標'
              : '庫存充足'
            : projectedBooks === 0
            ? '無庫存'
            : '低於安全水位';

        return {
          prod,
          currentBooks,
          currentLoose,
          stagedBooksDelta,
          stagedTicketsDelta,
          projectedBooks,
          safety,
          statusBadge
        };
      }),
    [products, effectiveStoreId, effectiveStagingForStockPreview]
  );

  if (!isOpen) return null;

  const effectiveStoreName = getStoreDisplayName(effectiveStoreId);

  // Real-time parsed detection (only auto-switch when in AUTO mode or barcode carries explicit 4-digit gameNo)
  const parsed = scannedBarcode ? parseTaiwanLotteryBarcode(scannedBarcode, orderedProducts) : null;
  const resolvedScan = scannedBarcode ? api.resolveInboundLotteryByBarcode(scannedBarcode, 'whole_book', effectiveStoreId) : null;
  const userChosenProduct = selectedProductId !== 'AUTO' ? orderedProducts.find(p => p.id === selectedProductId) : undefined;
  const detectedProduct =
    userChosenProduct ||
    (resolvedScan?.matched ? resolvedScan.product : undefined) ||
    parsed?.matchedProduct;

  const effectiveProduct = detectedProduct || orderedProducts[0];
  const denomination = effectiveProduct?.denomination || 2000;
  const ticketsPerBook = effectiveProduct?.ticketsPerBook || getStandardTicketsPerBook(denomination);
  const totalInboundTickets = bookCount * ticketsPerBook;
  const totalFaceValue = (effectiveProduct?.bookPrice || (denomination * ticketsPerBook)) * bookCount;
  const totalCost = (effectiveProduct?.costPerBook || Math.round(totalFaceValue * 0.9)) * bookCount;

  const ruleExplanation = ticketsPerBook === 19 || denomination === 2000
    ? '【2,000元面額19張規則】掃描第一張 (001 或 024)，系統自動判定該本為 19 張 (號段 001~019 或 024~049)'
    : denomination === 500
      ? '【500元面額50張規則】掃描第一張 (001)，系統自動判定該本為 50 張 (號段 001~050)'
      : denomination === 1000
        ? '【1,000元面額25張規則】掃描第一張 (001)，系統自動判定該本為 25 張 (號段 001~025)'
        : `【${denomination}元面額100張規則】掃描第一張 (001)，系統自動判定該本為 100 張 (號段 001~100)`;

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
        const currentChosen = orderedProducts.find(p => p.id === selectedProductId);
        if (currentChosen && Number(currentChosen.denomination) === denom && !isLegacyPlaceholderProduct(currentChosen)) {
          setSelectedProductId(currentChosen.id);
        } else {
          setSelectedProductId('AUTO');
        }
      }
    }
  };

  // Helper to build a PendingBookBatchItem with resolved bookSerial & ticket range
  const buildPendingBookItem = (
    prod: ScratchProduct,
    rawBarcodeOrSerial: string,
    qtyBooks: number,
    existingId?: string
  ): PendingBookBatchItem => {
    const tpb = prod.ticketsPerBook || getStandardTicketsPerBook(prod.denomination);
    const cleanCode = rawBarcodeOrSerial.trim() || prod.barcode || `${prod.barcodePrefix || prod.gameNo + '01'}-001`;
    const expanded = expandBookBarcodeRange(cleanCode, prod.denomination, tpb);
    const safeCount = Math.max(1, Math.floor(Number(qtyBooks) || 1));

    return {
      id: existingId || ('pending-book-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6)),
      productId: prod.id,
      productName: prod.name,
      gameNo: prod.gameNo,
      denomination: prod.denomination,
      ticketsPerBook: tpb,
      barcodeOrTicket: cleanCode,
      bookSerial: expanded.bookSerial || cleanCode.split('-')[0],
      startTicket: expanded.startTicket,
      endTicket: expanded.endTicket,
      bookCount: safeCount
    };
  };

  // Add current form item to pending staging list for review/modification before confirm
  const handleAddToPendingList = (
    customCode?: string,
    customProdId?: string,
    customBookCount?: number,
    options?: { fromHardwareScan?: boolean }
  ) => {
    const rawCode = normalizeImeBarcodeCharacters(customCode !== undefined ? customCode : scannedBarcode).trim();
    if (!rawCode) {
      if (!options?.fromHardwareScan) {
        setFeedback({
          type: 'error',
          message: '請先掃描或輸入整本第一張條碼／本號，或點選下方「快速模擬刷入待確認清單」按鈕！'
        });
      }
      inputRef.current?.focus();
      return;
    }
    const pCheck = parseTaiwanLotteryBarcode(rawCode, orderedProducts);

    if (pCheck && !pCheck.isComplete) {
      soundManager.playError();
      if (options?.fromHardwareScan) setScannedBarcode('');
      setFeedback({
        type: 'error',
        message: `【條碼防呆阻擋】條碼 [${rawCode}] 不完整或張號超出規格，請重新掃描！`
      });
      return;
    }

    let targetProd = customProdId
      ? orderedProducts.find(p => p.id === customProdId)
      : selectedProductId !== 'AUTO'
      ? orderedProducts.find(p => p.id === selectedProductId)
      : undefined;

    if (!targetProd && rawCode) {
      const resolved = api.resolveInboundLotteryByBarcode(rawCode, 'whole_book', effectiveStoreId);
      targetProd = (resolved.matched ? resolved.product : undefined) || pCheck?.matchedProduct;
    }

    if (!targetProd) {
      soundManager.playError();
      if (rawCode) setScannedBarcode(rawCode);
      setFeedback({
        type: 'error',
        message: rawCode
          ? (selectedDenomFilter !== 'AUTO'
              ? `【請點選對應期別】$${selectedDenomFilter}元共有多款刮刮樂，且條碼 [${rawCode}] 不含 4 碼期別，請先點選上方期別按鈕或下拉選單指定正確彩券，防止進錯貨！`
              : `【期數防呆阻擋】條碼 [${rawCode}]（本號 ${pCheck?.bookSerial || '-'}）不含 4 碼期別且尚未綁定彩券主檔！請先點選上方面額與期別指定品項後再按加入，禁止自動猜測期別！`)
          : '請先於上方選擇欲進貨的彩券期別品項，或掃描含期別之條碼！'
      });
      return;
    }

    const todayIso = taipeiIso().slice(0, 10);
    if (targetProd.status === 'discontinued' || (targetProd.redemptionEndDate && targetProd.redemptionEndDate < todayIso)) {
      soundManager.playError();
      setFeedback({
        type: 'error',
        message: `【期數防呆阻擋】[期別 ${targetProd.gameNo} · ${targetProd.name}] 已下市或逾截止日 (${targetProd.redemptionEndDate || '-'})，禁止整本進貨！`
      });
      return;
    }

    if (rawCode && pCheck?.hasExplicitGameNo && pCheck.gameNo && pCheck.gameNo !== targetProd.gameNo) {
      soundManager.playError();
      setFeedback({
        type: 'error',
        message: `【期數防呆阻擋】條碼內含期別 [${pCheck.gameNo}] 與目前選定彩券 [${targetProd.gameNo} ${targetProd.name}] 不一致，已攔截！`
      });
      return;
    }

    const countToAdd = customBookCount !== undefined ? customBookCount : bookCount;
    const prefix = targetProd.barcodePrefix || `${targetProd.gameNo}01`;
    const fallbackSerialNum = (parseInt(prefix.replace(/\D/g, ''), 10) || 82401) + pendingListRef.current.length;
    const codeToUse = rawCode || `${fallbackSerialNum.toString().padStart(6, '0')}-001`;

    const newItem = buildPendingBookItem(targetProd, codeToUse, countToAdd);
    const duplicateInPending = pendingListRef.current.some(it => it.bookSerial === newItem.bookSerial && it.gameNo === newItem.gameNo);
    if (duplicateInPending) {
      soundManager.playError();
      if (options?.fromHardwareScan) setScannedBarcode('');
      setFeedback({
        type: 'error',
        message: `⚠️ 本號 [${newItem.bookSerial}] 已在下方待確認清單中，無須重複刷入！`
      });
      return;
    }

    const nextPending = updatePendingWithPersist(effectiveStoreId, prev => [newItem, ...prev]);
    setConfirmCloseWarning(false);
    setScannedBarcode('');
    setBookCount(1);
    soundManager.playSuccess();
    setFeedback({
      type: 'success',
      message: `已暫存本機清單 (${nextPending.length}/${INBOUND_AUTO_BATCH_THRESHOLD})：[${newItem.productName} ($${newItem.denomination})] 序號 ${newItem.barcodeOrTicket} x ${newItem.bookCount} 本（已寫入 localStorage 防遺失；連續掃滿 ${INBOUND_AUTO_BATCH_THRESHOLD} 筆或點擊右下角「⚡ 確認一本進貨入庫」單一請求批次送出）`
    });
    inputRef.current?.focus();

    // 硬體條碼槍連續掃滿 10 本時自動打包為 1 次批次交易寫入，30 本僅需 3 次請求
    if (
      options?.fromHardwareScan &&
      nextPending.length >= INBOUND_AUTO_BATCH_THRESHOLD &&
      !editingPendingId &&
      !isSubmitting &&
      !isAutoFlushingRef.current
    ) {
      void flushBatchInboundItems(nextPending, false, true);
    }
  };
  latestScanHandlerRef.current = (code: string) =>
    handleAddToPendingList(code, undefined, undefined, { fromHardwareScan: true });

  // Start editing a staged record before stock-in confirmation
  const handleStartEditPending = (item: PendingBookBatchItem) => {
    setEditingPendingId(item.id);
    setEditPendingDenom(item.denomination);
    setEditPendingProductId(item.productId);
    setEditPendingBarcode(item.barcodeOrTicket);
    setEditPendingBookCount(item.bookCount);
  };

  // Handle changing denomination during edit: automatically pick matching canonical product and update serial prefix if default
  const handleChangeEditPendingDenom = (newDenom: number) => {
    setEditPendingDenom(newDenom);
    const matchedProd = orderedProducts.find(p => Number(p.denomination) === Number(newDenom));
    if (matchedProd) {
      setEditPendingProductId(matchedProd.id);
      const currentSuffix = editPendingBarcode.includes('-')
        ? editPendingBarcode.split('-')[1]
        : '001';
      const newPrefix = matchedProd.barcodePrefix || `${matchedProd.gameNo}01`;
      setEditPendingBarcode(`${newPrefix}-${currentSuffix || '001'}`);
    }
  };

  // Handle changing product during edit
  const handleChangeEditPendingProduct = (newProdId: string) => {
    setEditPendingProductId(newProdId);
    const matchedProd = orderedProducts.find(p => p.id === newProdId);
    if (matchedProd) {
      setEditPendingDenom(matchedProd.denomination);
      const currentSuffix = editPendingBarcode.includes('-')
        ? editPendingBarcode.split('-')[1]
        : '001';
      const newPrefix = matchedProd.barcodePrefix || `${matchedProd.gameNo}01`;
      setEditPendingBarcode(`${newPrefix}-${currentSuffix || '001'}`);
    }
  };

  // Save edited staged record and synchronously update product stock status preview
  const handleSaveEditPending = (id: string) => {
    const newProd = orderedProducts.find(p => p.id === editPendingProductId) ||
      orderedProducts.find(p => Number(p.denomination) === Number(editPendingDenom));
    if (!newProd) return;

    const updatedItem = buildPendingBookItem(newProd, editPendingBarcode, editPendingBookCount, id);

    updatePendingWithPersist(effectiveStoreId, prev =>
      prev.map(it => (it.id === id ? updatedItem : it))
    );
    setEditingPendingId(null);
    soundManager.playSuccess();
    setFeedback({
      type: 'success',
      message: `【已更新待入庫進貨紀錄】已將紀錄修改為 [${updatedItem.productName} ($${updatedItem.denomination}元)] 序號 [${updatedItem.barcodeOrTicket}] 共 ${updatedItem.bookCount} 本 (${updatedItem.bookCount * updatedItem.ticketsPerBook} 張)，對應產品在庫狀態預覽已同步更新！`
    });
  };

  // Quick inline quantity +/- adjustment on a staged record
  const handleQuickAdjustPendingCount = (id: string, delta: number) => {
    updatePendingWithPersist(effectiveStoreId, prev =>
      prev.map(it => {
        if (it.id !== id) return it;
        const nextCount = Math.max(1, it.bookCount + delta);
        return { ...it, bookCount: nextCount };
      })
    );
  };

  // Delete a staged record before stock-in confirmation
  const handleRemovePending = (id: string) => {
    const target = pendingListRef.current.find(it => it.id === id);
    updatePendingWithPersist(effectiveStoreId, prev => prev.filter(it => it.id !== id));
    if (editingPendingId === id) setEditingPendingId(null);
    if (target) {
      setFeedback({
        type: 'success',
        message: `【已刪除待入庫紀錄】已移除 [${target.productName} ($${target.denomination})] 序號 ${target.barcodeOrTicket} (${target.bookCount} 本)，對應產品在庫狀態已同步扣回！`
      });
    }
  };

  const handleClearAllPending = () => {
    updatePendingWithPersist(effectiveStoreId, () => []);
    setEditingPendingId(null);
    setFeedback({
      type: 'success',
      message: '已清空所有待確認入庫之一本進貨紀錄，各產品在庫狀態已恢復為目前實際在庫。'
    });
  };

  const flushBatchInboundItems = async (
    itemsToSubmit: PendingBookBatchItem[],
    closeAfterSuccess: boolean = false,
    isAutoBatch: boolean = false
  ) => {
    if (itemsToSubmit.length === 0) return;
    isAutoFlushingRef.current = true;
    setIsSubmitting(true);
    if (!isAutoBatch) setFeedback(null);

    const committedIds = new Set(itemsToSubmit.map(it => it.id));
    const orderedItems = [...itemsToSubmit].reverse();

    try {
      const res = await api.inboundStagedBatchAtomic({
        batchId: generateIdempotencyUuid(),
        poId: targetPoId || undefined,
        storeId: effectiveStoreId,
        targetStore: effectiveStoreId,
        operatorName: currentUser?.name,
        strictGameMatch: true,
        items: orderedItems.map(batchItem => ({
          mode: 'bulk' as const,
          barcode: batchItem.barcodeOrTicket,
          productId: batchItem.productId,
          qty: batchItem.bookCount
        }))
      });

      if (!res.ok) {
        soundManager.playError();
        setFeedback({
          type: 'error',
          message: res.message
        });
        return;
      }

      updatePendingWithPersist(effectiveStoreId, prev => prev.filter(it => !committedIds.has(it.id)));
      setConfirmCloseWarning(false);
      setFeedback({
        type: 'success',
        message: isAutoBatch
          ? `⚡【滿 ${INBOUND_AUTO_BATCH_THRESHOLD} 筆自動批次寫入成功】已單一請求入庫 ${res.inboundBooks} 本（${res.inboundTickets} 張），可繼續連續掃描！`
          : itemsToSubmit.length > 1
          ? `【${effectiveStoreName}一本/整批進貨成功】共完成 ${itemsToSubmit.length} 筆紀錄、總計 ${res.inboundBooks} 本（${res.inboundTickets} 張）單一批次交易入庫，對應產品在庫狀態已同步更新！`
          : res.message,
        details: {
          books: res.inboundBooks,
          tickets: res.inboundTickets,
          ranges: res.ticketRanges
        }
      });
      soundManager.playComplete();
      onSuccess();
      if (closeAfterSuccess) {
        onClose();
      }
    } catch (e: any) {
      setFeedback({
        type: 'error',
        message: '整批進貨時發生例外錯誤: ' + (e.message || String(e))
      });
    } finally {
      isAutoFlushingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleExecuteBatchInbound = async (closeAfterSuccess: boolean = false) => {
    if (pendingListRef.current.length === 0 && !detectedProduct) {
      soundManager.playError();
      setFeedback({
        type: 'error',
        message: '請先指定彩券期別品項，或先將條碼加入待入庫清單後再確認入庫！'
      });
      return;
    }
    const itemsToSubmit: PendingBookBatchItem[] =
      pendingListRef.current.length > 0
        ? [...pendingListRef.current]
        : detectedProduct
        ? [
            buildPendingBookItem(
              detectedProduct,
              scannedBarcode.trim() || detectedProduct.barcode || `${detectedProduct.gameNo}01-001`,
              bookCount,
              'direct'
            )
          ]
        : [];
    await flushBatchInboundItems(itemsToSubmit, closeAfterSuccess, false);
  };

  const handleRequestClose = () => {
    if (pendingList.length > 0 && !confirmCloseWarning) {
      soundManager.playError();
      setConfirmCloseWarning(true);
      return;
    }
    setConfirmCloseWarning(false);
    onClose();
  };

  // Clicking a quick simulation button immediately stages the book record into pendingList
  const handleSimulateQuickScan = (code: string, pId?: string, defaultBooks = 1) => {
    if (pId) setSelectedProductId(pId);
    handleAddToPendingList(code, pId, defaultBooks);
  };

  const handleStartEditHistoryBook = (entry: typeof scannedBooksHistory[0]) => {
    setEditingBookKey(`${entry.poId}::${entry.productId}::${entry.bookSerial}`);
    setEditHistoryDenom(entry.denomination);
    setEditHistoryProductId(entry.productId);
    setEditHistorySerial(entry.bookSerial);
    setEditHistoryBookCount(1);
    setEditHistoryStoreId(entry.storeId);
  };

  const handleChangeEditHistoryDenom = (newDenom: number) => {
    setEditHistoryDenom(newDenom);
    const matchedProd = products.find(p => Number(p.denomination) === Number(newDenom));
    if (matchedProd) {
      setEditHistoryProductId(matchedProd.id);
    }
  };

  const handleSaveEditHistoryBook = async (entry: typeof scannedBooksHistory[0]) => {
    const res = await api.updateScannedBookInPO({
      poId: entry.poId,
      oldProductId: entry.productId,
      oldBookSerial: entry.bookSerial,
      newProductId: editHistoryProductId,
      newDenomination: editHistoryDenom,
      newBookSerial: editHistorySerial,
      newBookCount: editHistoryBookCount,
      newTargetStore: isAdmin ? editHistoryStoreId : entry.storeId
    });
    if (res.ok) {
      setEditingBookKey(null);
      setFeedback({ type: 'success', message: res.message });
      onSuccess();
    } else {
      setFeedback({ type: 'error', message: res.message });
    }
  };

  const handleRevertHistoryBook = async (entry: typeof scannedBooksHistory[0]) => {
    const key = `${entry.poId}:${entry.bookSerial}`;
    if (mutatingBookKey) return;
    setMutatingBookKey(key);
    try {
      const res = await api.removeScannedBookFromPO({
        poId: entry.poId,
        productId: entry.productId,
        bookSerial: entry.bookSerial,
        reason: '一本進貨工作台刪除沖正'
      });
      if (res.ok) {
        setFeedback({ type: 'success', message: res.message });
        onSuccess();
      } else {
        setFeedback({ type: 'error', message: res.message });
      }
    } finally {
      setMutatingBookKey(null);
    }
  };

  const totalPendingBooks = effectiveStagingForStockPreview.reduce((acc, i) => acc + i.bookCount, 0);
  const totalPendingTickets = effectiveStagingForStockPreview.reduce((acc, i) => acc + i.bookCount * i.ticketsPerBook, 0);
  const totalPendingCost = effectiveStagingForStockPreview.reduce((acc, i) => {
    const p = products.find(prod => prod.id === i.productId);
    const unitCost = p?.costPerBook || Math.round(i.denomination * i.ticketsPerBook * 0.9);
    return acc + unitCost * i.bookCount;
  }, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
        
        {/* Modal Header */}
        <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-blue-800 text-white p-5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-white/10 rounded-xl">
              <Package className="w-5 h-5 text-blue-200" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-base">{effectiveStoreName} 一本進貨工作台 (整本/批次進貨)</h3>
                <span className="px-2 py-0.5 bg-blue-500/40 text-blue-100 rounded text-[10px] font-bold">
                  確認入庫前可編輯面額/數量/序號 & 同步產品在庫狀態
                </span>
              </div>
              <p className="text-xs text-blue-100/80 mt-0.5">
                掃描第一張條碼自動推算整本張數，入庫前可於清單自由編輯產品面額、數量或序號並刪除誤刷紀錄，即時同步【{effectiveStoreName}】產品在庫狀態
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

        {confirmCloseWarning && pendingList.length > 0 && (
          <div className="bg-amber-500 text-slate-950 px-5 py-3 border-b border-amber-600 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span>
              ⚠️ 尚有 {pendingList.length} 筆（共 {totalPendingBooks} 本 / {totalPendingTickets} 張）彩券在待確認清單中尚未正式寫入【{effectiveStoreName}】庫存！
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleExecuteBatchInbound(true)}
                className="px-3 py-1.5 bg-slate-950 hover:bg-slate-800 text-white rounded-lg font-black cursor-pointer"
              >
                ⚡ 立即確認入庫並關閉
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingList([]);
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

        {/* Mode Switcher Tabs: Scan vs Post-Inbound Whole-Book History Modification */}
        <div className="bg-slate-100 px-5 pt-2.5 border-b border-slate-200 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('scan')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border-t border-x ${
              activeTab === 'scan'
                ? 'bg-white text-blue-700 border-slate-200 shadow-2xs'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <Package className="w-3.5 h-3.5" />
            <span>📦 一本進貨待確認清單 ({pendingList.length} 筆 / {totalPendingBooks} 本待入庫)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer border-t border-x ${
              activeTab === 'history'
                ? 'bg-white text-blue-700 border-slate-200 shadow-2xs'
                : 'bg-transparent text-slate-600 border-transparent hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>🛠️ 已入庫一本進貨紀錄編輯 / 刪除 ({scannedBooksHistory.length} 本)</span>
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
              <span className="text-[10px] text-emerald-700 font-mono font-bold">{effectiveStoreName} 專屬入庫</span>
            )}
          </div>

          {activeTab === 'scan' ? (
            <>
              {/* Step 1: Denomination Filter, Product Selection & Scan Input */}
              <div className="bg-slate-900 text-white rounded-xl p-4 space-y-3 shadow-inner">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-xs flex items-center gap-1.5 text-blue-300">
                    <Barcode className="w-4 h-4" />
                    <span>掃描或輸入整本彩券第一張條碼 / 序號 (如 001 或 024)：</span>
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">按 Enter 即刻加入下方待確認入庫清單</span>
                </div>

                {/* Denomination Filter Bar (Includes $300!) */}
                <div className="bg-slate-800/90 p-2.5 rounded-xl border border-slate-700/80 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-300 font-bold">預設產品面額：</span>
                    <button
                      type="button"
                      onClick={() => handleSelectDenomPill('AUTO')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                        selectedDenomFilter === 'AUTO'
                          ? 'bg-blue-600 text-white shadow-2xs'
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
                            ? 'bg-blue-600 text-white ring-2 ring-blue-400/50 shadow-2xs'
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
                        const isPicked = (effectiveProduct?.id || selectedProductId) === cand.id;
                        return (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => setSelectedProductId(cand.id)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer border ${
                              isPicked
                                ? 'bg-emerald-600 text-white border-emerald-400 shadow-2xs'
                                : 'bg-slate-900/90 text-slate-200 border-slate-700 hover:border-blue-400 hover:text-white'
                            }`}
                          >
                            [{cand.gameNo}期] {cand.name}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-300 font-bold shrink-0">產品品項：</span>
                      <select
                        value={selectedProductId}
                        onChange={(e) => setSelectedProductId(e.target.value)}
                        className="flex-1 bg-slate-900 border border-slate-700 text-white px-2.5 py-1.5 rounded-lg text-xs font-medium focus:outline-none focus:border-blue-400"
                      >
                        <option value="AUTO">🔍 依刷入條碼自動識別期別 (10碼無期別條碼請指定品項防進錯貨)</option>
                        {filteredProductsForSelect.map(p => (
                          <option key={p.id} value={p.id}>
                            【${p.denomination}元】[{p.gameNo}期] {p.name} (每本{p.ticketsPerBook}張)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-300 font-bold shrink-0">進貨數量(本)：</span>
                      {[1, 2, 3, 5].map(cnt => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setBookCount(cnt)}
                          className={`px-2 py-1 rounded font-mono font-bold text-[11px] transition cursor-pointer ${
                            bookCount === cnt
                              ? 'bg-blue-600 text-white'
                              : 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                          }`}
                        >
                          {cnt}本
                        </button>
                      ))}
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={bookCount}
                        onChange={(e) => setBookCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                        className="w-14 bg-slate-900 border border-slate-700 text-white px-2 py-1 rounded text-center font-mono font-bold text-xs"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    ref={inputRef}
                    type="text"
                    value={scannedBarcode}
                    onChange={(e) => setScannedBarcode(normalizeImeBarcodeCharacters(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (isScannerEnter(e)) {
                          e.preventDefault();
                          setScannedBarcode('');
                          return;
                        }
                        e.preventDefault();
                        if (scannedBarcode.trim()) {
                          handleAddToPendingList();
                        }
                      }
                    }}
                    placeholder="掃描或輸入第一張條碼/序號 (例如: 082401-001、082801-001 [$300元] 或 088801-001)..."
                    className="flex-1 bg-slate-800 border border-slate-700 text-white px-3 py-2 rounded-xl text-xs font-mono focus:outline-none focus:border-blue-400 placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddToPendingList()}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>加入待入庫清單</span>
                  </button>
                </div>

                {/* Quick Simulation Pills (Immediately adds to Pre-Inbound Staging List for easy testing & editing!) */}
                <div className="pt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-slate-400">快速模擬刷入待確認清單：</span>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('082401-001', products.find(p => p.denomination === 2000)?.id, 1)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-rose-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$2,000 掃001 (19張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('082401-024', products.find(p => p.denomination === 2000)?.id, 1)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-rose-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$2,000 掃024 (19張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('082501-001', products.find(p => p.denomination === 1000)?.id, 2)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-purple-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$1,000 掃001 (2本/50張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('082601-001', products.find(p => p.denomination === 500)?.id, 2)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$500 掃001 (2本/100張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('082801-001', products.find(p => p.denomination === 300)?.id, 2)}
                    className="px-2 py-0.5 bg-cyan-950/90 hover:bg-cyan-900 text-cyan-300 border border-cyan-700/80 rounded text-[10px] font-mono font-bold cursor-pointer"
                  >
                    +$300 掃001 (2本/200張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('088801-001', products.find(p => p.denomination === 200)?.id, 3)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$200 掃001 (3本/300張)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimulateQuickScan('088901-001', products.find(p => p.denomination === 100)?.id, 3)}
                    className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-blue-300 border border-slate-700 rounded text-[10px] font-mono cursor-pointer"
                  >
                    +$100 掃001 (3本/300張)
                  </button>
                </div>
              </div>

              {/* Pre-Inbound Records Table with Edit (Denomination, Quantity, Serial) & Delete + Live Stock Status Sync */}
              <div className="space-y-2 bg-indigo-50/40 p-3.5 rounded-xl border border-indigo-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-indigo-950 flex items-center gap-1.5">
                      <span>📋 待確認入庫進貨紀錄清單 (共 {pendingList.length} 筆 / {totalPendingBooks} 本 / {totalPendingTickets} 張)</span>
                    </div>
                    <p className="text-[11px] text-indigo-700 mt-0.5">
                      💡 確認入庫前，可點選「編輯」修改錯誤的<strong>產品面額</strong>、<strong>數量(本數)</strong>或<strong>序號(本號/條碼)</strong>，或點選「刪除」移除紀錄，下方產品在庫狀態將即時同步更新！
                    </p>
                  </div>
                  {pendingList.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearAllPending}
                      className="px-2.5 py-1 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>全部清空</span>
                    </button>
                  )}
                </div>

                <div className="border border-indigo-200 bg-white rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                  {pendingList.length > 0 ? (
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                        <tr>
                          <th className="py-2 px-2.5 font-semibold">產品面額 / 彩券品項</th>
                          <th className="py-2 px-2.5 font-semibold">序號 (起始條碼 / 本號區間)</th>
                          <th className="py-2 px-2.5 font-semibold text-center">進貨數量 (本數/總張數)</th>
                          <th className="py-2 px-2.5 font-semibold">對應產品在庫狀態 (同步更新)</th>
                          <th className="py-2 px-2.5 font-semibold text-center">進貨紀錄操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pendingList.map(item => {
                          const isEditing = editingPendingId === item.id;
                          const activeProdId = isEditing ? editPendingProductId : item.productId;
                          const stockSyncInfo = synchronizedProductStocks.find(s => s.prod.id === activeProdId);

                          return (
                            <tr key={item.id} className={isEditing ? 'bg-blue-50/90' : 'hover:bg-slate-50'}>
                              {/* Column 1: Denomination & Product */}
                              <td className="py-2 px-2.5">
                                {isEditing ? (
                                  <div className="space-y-1.5">
                                    <div className="flex items-center gap-1">
                                      <span className="text-[10px] font-bold text-slate-600 shrink-0">面額:</span>
                                      <select
                                        aria-label="編輯產品面額"
                                        value={editPendingDenom}
                                        onChange={(e) => handleChangeEditPendingDenom(Number(e.target.value))}
                                        className="bg-white border border-blue-400 rounded px-1.5 py-1 text-[11px] font-mono font-bold text-blue-900"
                                      >
                                        {DENOMINATION_OPTIONS.map(d => (
                                          <option key={d} value={d}>${d.toLocaleString()}元</option>
                                        ))}
                                      </select>
                                    </div>
                                    <select
                                      aria-label="編輯彩券品項"
                                      value={editPendingProductId}
                                      onChange={(e) => handleChangeEditPendingProduct(e.target.value)}
                                      className="w-full bg-white border border-blue-300 rounded px-1.5 py-1 text-[11px] font-bold text-slate-900"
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
                                        : 'bg-blue-100 text-blue-800'
                                    }`}>
                                      ${item.denomination}元
                                    </span>
                                    <strong className="text-slate-900">{item.productName}</strong>
                                    <div className="text-[10px] text-slate-400 font-mono">
                                      期別 {item.gameNo} · 每本 {item.ticketsPerBook} 張
                                    </div>
                                  </div>
                                )}
                              </td>

                              {/* Column 2: Serial / Barcode */}
                              <td className="py-2 px-2.5 font-mono text-[11px]">
                                {isEditing ? (
                                  <div className="space-y-1">
                                    <input
                                      type="text"
                                      aria-label="編輯序號或條碼"
                                      value={editPendingBarcode}
                                      onChange={(e) => setEditPendingBarcode(e.target.value)}
                                      placeholder="輸入序號如 082801-001"
                                      className="w-32 bg-white border border-blue-400 rounded px-2 py-1 text-[11px] font-mono font-bold text-slate-900"
                                    />
                                    <div className="text-[10px] text-blue-700 font-sans">
                                      可修改本號或起始條碼
                                    </div>
                                  </div>
                                ) : (
                                  <div>
                                    <div className="font-bold text-slate-900">{item.barcodeOrTicket}</div>
                                    <div className="text-[10px] text-slate-500">
                                      本號 {item.bookSerial} ({item.startTicket.split('-')[1] || '001'}~{item.endTicket.split('-')[1] || item.ticketsPerBook})
                                    </div>
                                  </div>
                                )}
                              </td>

                              {/* Column 3: Quantity (Books & Total Tickets) */}
                              <td className="py-2 px-2.5 text-center font-mono">
                                {isEditing ? (
                                  <div className="flex flex-col items-center gap-1">
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setEditPendingBookCount(Math.max(1, editPendingBookCount - 1))}
                                        className="p-1 bg-slate-200 hover:bg-slate-300 rounded text-slate-700 cursor-pointer"
                                      >
                                        <Minus className="w-3 h-3" />
                                      </button>
                                      <input
                                        type="number"
                                        aria-label="編輯進貨本數"
                                        min={1}
                                        max={100}
                                        value={editPendingBookCount}
                                        onChange={(e) => setEditPendingBookCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                        className="w-14 bg-white border border-blue-400 rounded px-1 py-1 text-center text-[11px] font-mono font-bold text-blue-800"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => setEditPendingBookCount(editPendingBookCount + 1)}
                                        className="p-1 bg-slate-200 hover:bg-slate-300 rounded text-slate-700 cursor-pointer"
                                      >
                                        <Plus className="w-3 h-3" />
                                      </button>
                                    </div>
                                    <span className="text-[10px] text-slate-500 font-sans">本</span>
                                  </div>
                                ) : (
                                  <div className="flex flex-col items-center">
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => handleQuickAdjustPendingCount(item.id, -1)}
                                        className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                                        title="減少 1 本"
                                      >
                                        -
                                      </button>
                                      <span className="font-bold text-blue-700 px-1">
                                        {item.bookCount} 本
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleQuickAdjustPendingCount(item.id, +1)}
                                        className="w-5 h-5 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-bold cursor-pointer"
                                        title="增加 1 本"
                                      >
                                        +
                                      </button>
                                    </div>
                                    <span className="text-[10px] text-slate-500">
                                      ({item.bookCount * item.ticketsPerBook} 張)
                                    </span>
                                  </div>
                                )}
                              </td>

                              {/* Column 4: Synchronized Product Stock Status */}
                              <td className="py-2 px-2.5">
                                {stockSyncInfo ? (
                                  <div className="space-y-0.5 font-mono text-[11px]">
                                    <div className="flex items-center gap-1">
                                      <span className="text-slate-500 font-sans text-[10px]">目前:</span>
                                      <span className="text-slate-700 font-bold">{stockSyncInfo.currentBooks}本</span>
                                      <span className="text-blue-600 font-bold">→ 入庫後 {stockSyncInfo.projectedBooks}本</span>
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <span className={`px-1.5 py-0.2 rounded text-[10px] font-sans font-bold ${
                                        stockSyncInfo.statusBadge === '庫存充足'
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : stockSyncInfo.statusBadge === '補貨後達標'
                                            ? 'bg-blue-100 text-blue-800'
                                            : 'bg-amber-100 text-amber-800'
                                      }`}>
                                        {stockSyncInfo.statusBadge}
                                      </span>
                                      <span className="text-[10px] text-emerald-700 font-bold">
                                        (+{stockSyncInfo.stagedBooksDelta}本)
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
                                      onClick={() => setEditingPendingId(null)}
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
                                      className="px-2 py-1 text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg text-[10px] font-sans font-bold flex items-center gap-0.5 cursor-pointer"
                                      title="編輯此筆紀錄的產品面額、數量或序號"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>編輯</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemovePending(item.id)}
                                      className="px-2 py-1 text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg text-[10px] font-sans font-bold flex items-center gap-0.5 cursor-pointer"
                                      title="刪除此筆待確認進貨紀錄"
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
                    <div className="p-6 text-center text-slate-400 text-xs space-y-2">
                      <div>目前待確認入庫清單尚無紀錄。請於上方輸入條碼或點選「快速模擬刷入待確認清單」按鈕（含 +$300 掃001）。</div>
                    </div>
                  )}
                </div>

                {/* Live Synchronized Product Stock Status Board */}
                <div className="pt-2 border-t border-indigo-200/70 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-bold text-indigo-950">
                    <span className="flex items-center gap-1">
                      <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
                      <span>📊 【{effectiveStoreName}】各面額產品在庫狀態即時同步看板（隨編輯/刪除動態更新）：</span>
                    </span>
                    <span className="text-[10px] text-indigo-600 font-normal">
                      安全水位基準：依各彩券設定本數
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-1.5">
                    {synchronizedProductStocks.map(stItem => (
                      <div
                        key={stItem.prod.id}
                        className={`p-2 rounded-lg border text-[10px] transition ${
                          stItem.stagedBooksDelta > 0
                            ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-400/40 shadow-2xs'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono font-bold">
                          <span className={stItem.prod.denomination === 300 ? 'text-cyan-700' : 'text-slate-900'}>
                            ${stItem.prod.denomination}
                          </span>
                          <span className={`px-1 py-0.2 rounded text-[9px] font-sans ${
                            stItem.statusBadge === '庫存充足'
                              ? 'bg-emerald-100 text-emerald-800'
                              : stItem.statusBadge === '補貨後達標'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                          }`}>
                            {stItem.statusBadge}
                          </span>
                        </div>
                        <div className="truncate font-bold text-slate-700 mt-0.5">{stItem.prod.name}</div>
                        <div className="font-mono mt-1 flex items-center justify-between">
                          <span className="text-slate-500">在庫:{stItem.currentBooks}本</span>
                          {stItem.stagedBooksDelta > 0 ? (
                            <strong className="text-blue-700">→ {stItem.projectedBooks}本 (+{stItem.stagedBooksDelta})</strong>
                          ) : (
                            <span className="text-slate-400">散:{stItem.currentLoose}張</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Target PO Association (Optional) */}
              <div className="space-y-1 pt-1">
                <label className="font-bold text-slate-700 flex items-center justify-between">
                  <span>進貨單關聯設定 (選填)：</span>
                  <span className="text-[10px] text-slate-400 font-normal">若不選擇，系統會自動建立【{effectiveStoreName}】採購單</span>
                </label>
                <select
                  value={targetPoId}
                  onChange={(e) => setTargetPoId(e.target.value)}
                  className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs focus:outline-none focus:border-blue-600 font-medium text-slate-700"
                >
                  <option value="">⚡ 自動為本次整批進貨建立一張【{effectiveStoreName}】已驗收採購單 (推薦)</option>
                  {purchaseOrders.filter(po => po.status !== 'completed' && (po.targetStore || 'HQ') === effectiveStoreId).map(po => (
                    <option key={po.id} value={po.id}>
                      【現有待收單】{po.poNumber} (下單: {po.orderDate} / 待收 {po.totalBooks} 本)
                    </option>
                  ))}
                </select>
              </div>

              {/* Inferred Calculation Summary Card */}
              <div className="bg-gradient-to-br from-slate-50 to-blue-50/50 border border-blue-200 rounded-xl p-4 space-y-2.5">
                <div className="flex items-center gap-2 text-blue-900 font-bold">
                  <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>自動推算進貨張數與入庫明細：</span>
                </div>

                <div className="text-[11px] text-slate-600 bg-white/80 p-2.5 rounded-lg border border-blue-100 flex items-center gap-1.5">
                  <Info className="w-4 h-4 text-blue-500 shrink-0" />
                  <span>{ruleExplanation}</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono">
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-2xs">
                    <div className="text-[10px] text-slate-500 font-sans">待入庫總本數</div>
                    <div className="text-base font-bold text-blue-700">{pendingList.length > 0 ? totalPendingBooks : bookCount} 本</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-2xs">
                    <div className="text-[10px] text-slate-500 font-sans">換算總進貨張數</div>
                    <div className="text-base font-bold text-emerald-700">{pendingList.length > 0 ? totalPendingTickets : totalInboundTickets} 張</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-2xs">
                    <div className="text-[10px] text-slate-500 font-sans">{effectiveStoreName}在庫本數增加</div>
                    <div className="text-base font-bold text-slate-900">+{pendingList.length > 0 ? totalPendingBooks : bookCount} 本</div>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200 shadow-2xs">
                    <div className="text-[10px] text-slate-500 font-sans">批售總成本 (90%)</div>
                    <div className="text-sm font-bold text-slate-800">
                      NT$ {(pendingList.length > 0 ? totalPendingCost : totalCost).toLocaleString()}
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            /* Tab 2: Post-Inbound Whole-Book History Modification & Deletion */
            <div className="space-y-3">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-blue-900">
                <div className="font-bold text-xs">🛠️ 已入庫「一本進貨」驗收紀錄編輯與刪除中心</div>
                <div className="text-[11px] text-blue-700 mt-0.5">
                  若一本進貨時選錯產品面額（例如誤選 $200 應改為 $300 無敵拉霸機）、輸錯數量或刷錯序號，可於下方直接點擊「編輯」或「刪除」，系統將自動同步更新對應產品在庫狀態！
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
                {scannedBooksHistory.length > 0 ? (
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2 px-2.5 font-semibold">採購單號 / 門市</th>
                        <th className="py-2 px-2.5 font-semibold">產品面額 / 彩券品項</th>
                        <th className="py-2 px-2.5 font-semibold">入庫序號 / 號段</th>
                        <th className="py-2 px-2.5 font-semibold text-center">數量(本)</th>
                        <th className="py-2 px-2.5 font-semibold text-center">操作 (編輯 / 刪除)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {scannedBooksHistory.map(entry => {
                        const rowKey = `${entry.poId}::${entry.productId}::${entry.bookSerial}`;
                        const isEditingRow = editingBookKey === rowKey;
                        return (
                          <tr key={rowKey} className={isEditingRow ? 'bg-blue-50/80' : 'hover:bg-slate-50'}>
                            <td className="py-2 px-2.5 font-mono text-[10px]">
                              <div className="font-bold text-slate-800">{entry.poNumber}</div>
                              {isEditingRow && isAdmin ? (
                                <select
                                  value={editHistoryStoreId}
                                  onChange={(e) => setEditHistoryStoreId(e.target.value as StoreId)}
                                  className="mt-1 bg-white border border-blue-300 rounded px-1.5 py-0.5 text-[10px] font-sans font-bold"
                                >
                                  <option value="HQ">總店</option>
                                  <option value="BRANCH_C">彰化店</option>
                                  <option value="BRANCH_A">朝富店</option>
                                  <option value="BRANCH_B">溪南店</option>
                                </select>
                              ) : (
                                <span className="px-1.5 py-0.5 bg-slate-100 rounded font-sans font-bold text-slate-600">
                                  {entry.storeName}
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-2.5">
                              {isEditingRow ? (
                                <div className="space-y-1">
                                  <select
                                    value={editHistoryDenom}
                                    onChange={(e) => handleChangeEditHistoryDenom(Number(e.target.value))}
                                    className="bg-white border border-blue-400 rounded px-1.5 py-0.5 text-[11px] font-mono font-bold text-blue-900"
                                  >
                                    {DENOMINATION_OPTIONS.map(d => (
                                      <option key={d} value={d}>面額 ${d}元</option>
                                    ))}
                                  </select>
                                  <select
                                    value={editHistoryProductId}
                                    onChange={(e) => {
                                      setEditHistoryProductId(e.target.value);
                                      const found = products.find(p => p.id === e.target.value);
                                      if (found) setEditHistoryDenom(found.denomination);
                                    }}
                                    className="w-full bg-white border border-blue-300 rounded px-1.5 py-1 text-[11px] font-bold"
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
                                  <span className="px-1.5 py-0.5 bg-blue-100 text-blue-800 rounded font-mono font-bold text-[10px] mr-1">
                                    ${entry.denomination}元
                                  </span>
                                  <strong className="text-slate-900">{entry.productName}</strong>
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-2.5 font-mono text-[11px]">
                              {isEditingRow ? (
                                <input
                                  type="text"
                                  value={editHistorySerial}
                                  onChange={(e) => setEditHistorySerial(e.target.value)}
                                  className="w-32 bg-white border border-blue-300 rounded px-1.5 py-1 text-[11px] font-mono"
                                  placeholder="輸入新序號/本號"
                                />
                              ) : (
                                <div>
                                  <div className="font-bold text-slate-900">序號: {entry.bookSerial}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {entry.startTicket} ~ {entry.endTicket} ({entry.ticketCount}張)
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-2.5 text-center font-mono font-bold text-blue-700">
                              {isEditingRow ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={50}
                                  value={editHistoryBookCount}
                                  onChange={(e) => setEditHistoryBookCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                  className="w-14 bg-white border border-blue-300 rounded px-1 py-1 text-center text-[11px] font-mono"
                                />
                              ) : (
                                '1 本'
                              )}
                            </td>
                            <td className="py-2 px-2.5 text-center">
                              {isEditingRow ? (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleSaveEditHistoryBook(entry)}
                                    className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>儲存</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingBookKey(null)}
                                    className="px-1.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[10px] cursor-pointer"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditHistoryBook(entry)}
                                    className="px-2 py-1 text-blue-600 hover:bg-blue-50 border border-blue-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>編輯</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={mutatingBookKey !== null}
                                    onClick={() => handleRevertHistoryBook(entry)}
                                    className="px-2 py-1 text-rose-600 hover:bg-rose-50 disabled:opacity-50 border border-rose-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>{mutatingBookKey === `${entry.poId}:${entry.bookSerial}` ? '沖正中...' : '刪除'}</span>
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
                    目前尚無已驗收入庫之一本進貨明細。
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Feedback Display */}
          {feedback && (
            <div className={`p-3 rounded-xl border text-xs flex flex-col gap-1.5 ${
              feedback.type === 'success' 
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900' 
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}>
              <div className="flex items-center gap-2 font-bold">
                {feedback.type === 'success' ? <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" /> : <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />}
                <span>{feedback.message}</span>
              </div>
              {feedback.details?.ranges && (
                <div className="text-[10px] font-mono bg-white/70 p-2 rounded border border-emerald-200 mt-1">
                  <strong>已產生號段：</strong> {feedback.details.ranges.join('； ')}
                </div>
              )}
            </div>
          )}

        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            點擊「確認入庫」後將即時同步更新【{effectiveStoreName}】對應產品在庫狀態並寫入進銷存流水帳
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
                disabled={isSubmitting}
                onClick={() => handleExecuteBatchInbound(false)}
                className="px-5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95"
              >
                <Package className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? '入庫處理中...'
                    : pendingList.length > 0
                      ? `⚡ 確認一本進貨入庫並同步在庫狀態 (共 ${totalPendingBooks} 本 / ${totalPendingTickets} 張)`
                      : `⚡ 確認一本進貨入庫 (進貨 ${bookCount} 本 / ${totalInboundTickets} 張)`}
                </span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
