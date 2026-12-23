import { toTaipeiDateTime, taipeiIso } from '../utils/taipeiTime';
import React, { useState } from 'react';
import { 
  Plus, 
  Barcode, 
  CheckCircle, 
  AlertCircle, 
  Printer, 
  Package, 
  Sparkles,
  Check,
  Camera,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Info,
  Ticket,
  ArrowRight,
  Store as StoreIcon,
  Edit3,
  Trash2,
  History
} from 'lucide-react';
import { PurchaseOrder, ScratchProduct, StoreId, UserAccount, InventoryTransaction, TicketDenomination } from '../types';
import { api } from '../services/api';
import { soundManager } from '../utils/audio';
import { CameraScannerModal } from './CameraScannerModal';
import { BatchInboundModal } from './BatchInboundModal';
import { LooseInboundModal } from './LooseInboundModal';
import {
  parseTaiwanLotteryBarcode,
  normalizeImeBarcodeCharacters,
  sortProductsPreferCanonical,
  isLegacyPlaceholderProduct
} from '../utils/scratchBarcodeRules';
import { isFormalInbound } from '../utils/scratchData';
import {
  buildProductBarcodeCache,
  lookupProductInBarcodeCache,
  applyOptimisticProductStockDelta,
  rollbackOptimisticProductStock,
  logBarcodeScanTiming,
  nowHighResMs
} from '../utils/barcodeIndex';
import {
  INBOUND_AUTO_BATCH_THRESHOLD,
  loadPersistedStagedInbound,
  savePersistedStagedInbound,
  clearPersistedStagedInbound,
  generateIdempotencyUuid
} from '../utils/perfDiagnostics';

const STORE_LABELS: Record<StoreId, { name: string; short: string; badgeClass: string }> = {
  HQ: { name: '總店總庫 (HQ)', short: '總店 HQ', badgeClass: 'bg-blue-100 text-blue-800 border-blue-200' },
  BRANCH_C: { name: '彰化店 (ma-ch)', short: '彰化店', badgeClass: 'bg-purple-100 text-purple-800 border-purple-200' },
  BRANCH_A: { name: '朝富店 (ma-c1)', short: '朝富店', badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  BRANCH_B: { name: '溪南店 (ma-w)', short: '溪南店', badgeClass: 'bg-amber-100 text-amber-800 border-amber-200' }
};

interface PurchaseOrdersViewProps {
  purchaseOrders: PurchaseOrder[];
  products: ScratchProduct[];
  currentUser?: UserAccount;
  onRefresh: () => void;
  onOptimisticProductsUpdate?: React.Dispatch<React.SetStateAction<ScratchProduct[]>>;
  onOptimisticPurchaseOrdersUpdate?: React.Dispatch<React.SetStateAction<PurchaseOrder[]>>;
  onOpenLabelModal: (product: ScratchProduct) => void;
  onSwitchToHqAdmin?: () => void;
  localAgentUrl: string;
}

export const PurchaseOrdersView: React.FC<PurchaseOrdersViewProps> = ({
  purchaseOrders,
  products,
  currentUser,
  onRefresh,
  onOptimisticProductsUpdate,
  onOptimisticPurchaseOrdersUpdate,
  onOpenLabelModal
}) => {
  const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const userStoreId: StoreId = currentUser?.storeId || 'HQ';
  const barcodeCache = React.useMemo(
    () => buildProductBarcodeCache(products, purchaseOrders),
    [products, purchaseOrders]
  );
  const orderedProducts = barcodeCache.orderedProducts;

  const [selectedStoreFilter, setSelectedStoreFilter] = useState<StoreId | 'ALL'>(
    isAdmin ? 'ALL' : userStoreId
  );

  React.useEffect(() => {
    if (!isAdmin) {
      setSelectedStoreFilter(userStoreId);
      setNewPOTargetStore(userStoreId);
    }
  }, [isAdmin, userStoreId]);

  const formalPurchaseOrders = React.useMemo(
    () =>
      purchaseOrders.filter(po =>
        isFormalInbound(po.targetStore, po.receivedAt || po.orderDate)
      ),
    [purchaseOrders]
  );

  const filteredPOs = React.useMemo(
    () =>
      formalPurchaseOrders.filter(po => {
        const poStore = po.targetStore || 'HQ';
        if (!isAdmin) return poStore === userStoreId;
        if (selectedStoreFilter === 'ALL') return true;
        return poStore === selectedStoreFilter;
      }),
    [formalPurchaseOrders, isAdmin, userStoreId, selectedStoreFilter]
  );

  const [selectedPO, setSelectedPO] = useState<PurchaseOrder | null>(filteredPOs[0] || null);

  React.useEffect(() => {
    if (selectedPO) {
      const updated = filteredPOs.find(p => p.id === selectedPO.id);
      if (updated) {
        setSelectedPO(updated);
      } else {
        setSelectedPO(filteredPOs[0] || null);
      }
    } else if (filteredPOs.length > 0) {
      setSelectedPO(filteredPOs[0]);
    }
  }, [purchaseOrders, selectedStoreFilter, isAdmin, userStoreId]);

  const [manualBarcode, setManualBarcode] = useState('');
  const [scanMessage, setScanMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [isCreatingPO, setIsCreatingPO] = useState(false);
  const [isCameraModalOpen, setIsCameraModalOpen] = useState(false);
  const [expandedSerial, setExpandedSerial] = useState<string | null>(null);

  // Dedicated Inbound Modals
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [isLooseModalOpen, setIsLooseModalOpen] = useState(false);

  // In-card receiving mode: 'bulk' (整批) vs 'loose' (散裝)
  const [activeInboundMode, setActiveInboundMode] = useState<'bulk' | 'loose'>('bulk');
  const [batchBooksCount, setBatchBooksCount] = useState<number>(1);
  const [bulkSelectedProductId, setBulkSelectedProductId] = useState<string>('AUTO');
  const [looseSelectedProductId, setLooseSelectedProductId] = useState<string>('AUTO');
  const [scanCommitMode, setScanCommitMode] = useState<'direct' | 'stage'>('stage');
  const [isMutatingInbound, setIsMutatingInbound] = useState<boolean>(false);

  // New PO Form State
  const [newPOTargetStore, setNewPOTargetStore] = useState<StoreId>(userStoreId);
  const [newPOItems, setNewPOItems] = useState<{ productId: string; orderBooks: number }[]>([
    { productId: orderedProducts[0]?.id || '', orderBooks: 10 }
  ]);
  const [newPONotes, setNewPONotes] = useState('');

  // Edit Existing PO Modal State (一本進貨整單修改機制)
  const [isEditingPO, setIsEditingPO] = useState(false);
  const [editPOTargetStore, setEditPOTargetStore] = useState<StoreId>('HQ');
  const [editPONotes, setEditPONotes] = useState('');
  const [editPOItems, setEditPOItems] = useState<Array<{
    oldProductId?: string;
    productId: string;
    orderBooks: number;
    receivedBooks: number;
  }>>([]);

  // Inline Edit State for Individual Scanned Book in PO (單本驗收編輯機制)
  const [editingBookKey, setEditingBookKey] = useState<string | null>(null);
  const [editBookProductId, setEditBookProductId] = useState<string>('');
  const [editBookSerial, setEditBookSerial] = useState<string>('');
  const [editBookCount, setEditBookCount] = useState<number>(1);

  // Loose Stock-In History & Inline Edit State (散裝進貨紀錄與編輯機制)
  const [allLooseTransactions, setAllLooseTransactions] = useState<InventoryTransaction[]>([]);
  const [looseSearchQuery, setLooseSearchQuery] = useState<string>('');
  const [looseDisplayLimit, setLooseDisplayLimit] = useState<number>(50);
  const looseTransactions = React.useMemo(() => {
    const storeScoped = !isAdmin
      ? allLooseTransactions.filter(tx => tx.storeId === userStoreId)
      : selectedStoreFilter === 'ALL'
      ? allLooseTransactions
      : allLooseTransactions.filter(tx => tx.storeId === selectedStoreFilter);
    const q = looseSearchQuery.trim().toLowerCase();
    if (!q) return storeScoped;
    return storeScoped.filter(tx =>
      (tx.barcode || '').toLowerCase().includes(q) ||
      (tx.productName || '').toLowerCase().includes(q) ||
      (tx.gameNo || '').toLowerCase().includes(q) ||
      (tx.docNo || '').toLowerCase().includes(q) ||
      String(tx.denomination || '').includes(q)
    );
  }, [allLooseTransactions, isAdmin, selectedStoreFilter, userStoreId, looseSearchQuery]);
  const [editingLooseTxId, setEditingLooseTxId] = useState<string | null>(null);
  const [editLooseProductId, setEditLooseProductId] = useState<string>('');
  const [editLooseBarcode, setEditLooseBarcode] = useState<string>('');
  const [editLooseQty, setEditLooseQty] = useState<number>(1);
  const [editLooseStoreId, setEditLooseStoreId] = useState<StoreId>('HQ');

  // Inline Pre-Confirmation Staging Queue for『一本進貨』&『散裝進貨』(確認入庫前可編輯產品面額、數量、序號與刪除，並同步更新產品在庫狀態)
  const [inlineStagedList, setInlineStagedList] = useState<Array<{
    id: string;
    mode: 'bulk' | 'loose';
    productId: string;
    productName: string;
    gameNo: string;
    denomination: number;
    ticketsPerBook: number;
    barcode: string;
    qty: number; // books for 'bulk', tickets for 'loose'
  }>>([]);
  const [editingInlineStagedId, setEditingInlineStagedId] = useState<string | null>(null);
  const [editInlineDenom, setEditInlineDenom] = useState<number>(2000);
  const [editInlineProductId, setEditInlineProductId] = useState<string>('');
  const [editInlineBarcode, setEditInlineBarcode] = useState<string>('');
  const [editInlineQty, setEditInlineQty] = useState<number>(1);

  const activeTargetStore: StoreId = isAdmin
    ? (selectedPO?.targetStore || (selectedStoreFilter === 'ALL' ? 'HQ' : selectedStoreFilter))
    : userStoreId;

  type InlineStagedInboundItem = {
    id: string;
    mode: 'bulk' | 'loose';
    productId: string;
    productName: string;
    gameNo: string;
    denomination: number;
    ticketsPerBook: number;
    barcode: string;
    qty: number;
  };

  const inlineStagedListRef = React.useRef<InlineStagedInboundItem[]>([]);
  inlineStagedListRef.current = inlineStagedList;
  const isFlushingBatchRef = React.useRef<boolean>(false);

  // 載入該門市先前暫存於 localStorage 的待確認入庫清單（防瀏覽器誤關或重新整理遺失）
  React.useEffect(() => {
    const persisted = loadPersistedStagedInbound<InlineStagedInboundItem>(activeTargetStore, 'inline');
    setInlineStagedList(persisted);
    inlineStagedListRef.current = persisted;
  }, [activeTargetStore]);

  const updateInlineStagedWithPersist = React.useCallback(
    (updater: (prev: InlineStagedInboundItem[]) => InlineStagedInboundItem[]) => {
      const next = updater(inlineStagedListRef.current);
      inlineStagedListRef.current = next;
      setInlineStagedList(next);
      if (next.length === 0) {
        clearPersistedStagedInbound(activeTargetStore, 'inline');
      } else {
        savePersistedStagedInbound(activeTargetStore, next, 'inline');
      }
      return next;
    },
    [activeTargetStore]
  );

  const loadLooseTransactions = React.useCallback(async () => {
    const storeParam = isAdmin ? 'ALL' : userStoreId;
    const list = await api.getLooseInboundTransactions(storeParam);
    setAllLooseTransactions(list);
  }, [isAdmin, userStoreId]);

  React.useEffect(() => {
    loadLooseTransactions();
  }, [loadLooseTransactions]);

  // Add a scanned or simulated item into the inline pre-confirmation staging list (O(1) Map 快取查詢 + 0ms 更新)
  const handleAddInlineStaged = (codeToStage?: string, explicitProdId?: string, overrideMode?: 'bulk' | 'loose') => {
    const tReceived = nowHighResMs();
    const modeToUse = overrideMode || activeInboundMode;
    const rawCode = normalizeImeBarcodeCharacters(codeToStage !== undefined ? codeToStage : manualBarcode).trim();
    if (!rawCode) {
      setScanMessage({
        type: 'warning',
        text: '請先掃描或輸入彩券條碼序號後再加入待確認清單！'
      });
      return;
    }
    const parsedCheck = parseTaiwanLotteryBarcode(rawCode, orderedProducts);

    if (parsedCheck && !parsedCheck.isComplete) {
      soundManager.playError();
      setScanMessage({
        type: 'error',
        text: `⚠️ 條碼不完整或掉字 [${rawCode}]（張號 ${parsedCheck.ticketNo} 異常），禁止入帳，請重新掃描！`
      });
      return;
    }

    let matchedProd = explicitProdId
      ? barcodeCache.byProductId.get(explicitProdId)
      : modeToUse === 'loose' && looseSelectedProductId !== 'AUTO'
      ? barcodeCache.byProductId.get(looseSelectedProductId)
      : modeToUse === 'bulk' && bulkSelectedProductId !== 'AUTO'
      ? barcodeCache.byProductId.get(bulkSelectedProductId)
      : undefined;

    if (!matchedProd && rawCode) {
      const cacheHit = lookupProductInBarcodeCache(
        barcodeCache,
        rawCode,
        modeToUse === 'loose' ? 'single_ticket' : 'whole_book',
        activeTargetStore
      );
      if (cacheHit.matched && cacheHit.product) {
        matchedProd = cacheHit.product;
      } else {
        matchedProd =
          barcodeCache.byBarcode.get(rawCode) ||
          (parsedCheck?.hasExplicitGameNo && parsedCheck?.gameNo
            ? barcodeCache.byGameNo.get(parsedCheck.gameNo)
            : undefined) ||
          (parsedCheck?.bookSerial ? barcodeCache.byBarcodePrefix.get(parsedCheck.bookSerial) : undefined) ||
          parsedCheck?.matchedProduct;
      }
    }

    // 期數防呆：若刷入實體條碼（如 10 碼 DataMatrix 0038460037）不含明確 4 碼期別且未指定品項，禁止靜默套用 products[0]（防止誤掛至錯誤期別如 5162）
    if (!matchedProd && rawCode) {
      soundManager.playError();
      setScanMessage({
        type: 'error',
        text: `【期數防呆阻擋】條碼 [${rawCode}]（本號 ${parsedCheck?.bookSerial || '-'}）不含 4 碼期別且尚未綁定彩券主檔！請先選擇正確期別或使用「整批進貨入庫 / 散裝單張進貨」指定期別，系統禁止自動套用預設期別！`
      });
      return;
    }

    if (!matchedProd) {
      matchedProd = orderedProducts.find(p => p.status === 'active' && p.category !== 'general_merchandise' && !isLegacyPlaceholderProduct(p)) || orderedProducts[0];
    }
    if (!matchedProd) return;

    const todayIso = taipeiIso().slice(0, 10);
    if (matchedProd.status === 'discontinued' || (matchedProd.redemptionEndDate && matchedProd.redemptionEndDate < todayIso)) {
      soundManager.playError();
      setScanMessage({
        type: 'error',
        text: `【期數防呆阻擋】[期別 ${matchedProd.gameNo} · ${matchedProd.name}] 已下市或逾截止日 (${matchedProd.redemptionEndDate || '-'})，禁止辦理進貨入庫！`
      });
      return;
    }

    if (rawCode && parsedCheck?.hasExplicitGameNo && parsedCheck.gameNo && parsedCheck.gameNo !== matchedProd.gameNo) {
      soundManager.playError();
      setScanMessage({
        type: 'error',
        text: `【期數防呆阻擋】掃描條碼內含期別 [${parsedCheck.gameNo}] 與選定彩券 [${matchedProd.gameNo} ${matchedProd.name}] 不一致，已攔截入庫！`
      });
      return;
    }

    const defaultSerial = `${matchedProd.barcodePrefix || matchedProd.gameNo + '01'}-${(inlineStagedListRef.current.length + 1).toString().padStart(3, '0')}`;
    const finalBarcode = rawCode || defaultSerial;
    const qtyToUse = modeToUse === 'bulk' ? Math.max(1, batchBooksCount) : 1;

    // 防同清單重複刷入同一條碼
    const existingDup = inlineStagedListRef.current.some(
      it => it.barcode.trim().toUpperCase() === finalBarcode.trim().toUpperCase() && it.mode === modeToUse
    );
    if (existingDup) {
      soundManager.playError();
      setScanMessage({
        type: 'warning',
        text: `⚠️ 條碼 [${finalBarcode}] 已在下方待確認清單中，無須重複刷入！`
      });
      return;
    }

    const newStaged: InlineStagedInboundItem = {
      id: 'inline-staged-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      mode: modeToUse,
      productId: matchedProd.id,
      productName: matchedProd.name,
      gameNo: matchedProd.gameNo,
      denomination: matchedProd.denomination,
      ticketsPerBook: matchedProd.ticketsPerBook || 100,
      barcode: finalBarcode,
      qty: qtyToUse
    };

    const nextStaged = updateInlineStagedWithPersist(prev => [newStaged, ...prev]);
    setManualBarcode('');
    soundManager.playSuccess();
    setScanMessage({
      type: 'success',
      text: `已暫存本機【${modeToUse === 'bulk' ? '一本進貨' : '散裝進貨'}】(${nextStaged.length}/${INBOUND_AUTO_BATCH_THRESHOLD})：[${matchedProd.name} ($${matchedProd.denomination}元)] 序號 ${finalBarcode} x ${qtyToUse} ${modeToUse === 'bulk' ? '本' : '張'}（已自動寫入 localStorage 防遺失；滿 ${INBOUND_AUTO_BATCH_THRESHOLD} 筆或按「確認入庫」單一請求批次送出）`
    });
    const tUiDone = nowHighResMs();
    logBarcodeScanTiming({
      barcode: finalBarcode,
      action: modeToUse === 'loose' ? 'PO_INBOUND_LOOSE' : 'PO_INBOUND_BOOK',
      receivedAtMs: tReceived,
      uiUpdatedAtMs: tUiDone,
      apiConfirmedAtMs: tUiDone,
      ok: true,
      note: 'INLINE_STAGE_LOCALSTORAGE'
    });

    // 滿 10 筆（且非人工編輯狀態）自動打包為單一批次請求背景寫入，避免 30 本發送 30 次 API
    if (nextStaged.length >= INBOUND_AUTO_BATCH_THRESHOLD && !editingInlineStagedId && !isFlushingBatchRef.current) {
      void flushInlineStagedBatch(nextStaged, true);
    }
  };

  const handleStartEditInlineStaged = (item: typeof inlineStagedList[0]) => {
    setEditingInlineStagedId(item.id);
    setEditInlineDenom(item.denomination);
    setEditInlineProductId(item.productId);
    setEditInlineBarcode(item.barcode);
    setEditInlineQty(item.qty);
  };

  const handleChangeEditInlineDenom = (newDenom: number) => {
    setEditInlineDenom(newDenom);
    const found = orderedProducts.find(p => Number(p.denomination) === Number(newDenom));
    if (found) {
      setEditInlineProductId(found.id);
      const suffix = editInlineBarcode.includes('-') ? editInlineBarcode.split('-').pop() || '001' : '001';
      setEditInlineBarcode(`${found.barcodePrefix || found.gameNo + '01'}-${suffix}`);
    }
  };

  const handleSaveEditInlineStaged = (id: string) => {
    const newProd = orderedProducts.find(p => p.id === editInlineProductId) ||
      orderedProducts.find(p => Number(p.denomination) === Number(editInlineDenom));
    if (!newProd) return;
    const cleanCode = editInlineBarcode.trim() || `${newProd.barcodePrefix || newProd.gameNo + '01'}-001`;
    const safeQty = Math.max(1, Math.floor(Number(editInlineQty) || 1));

    updateInlineStagedWithPersist(prev =>
      prev.map(it =>
        it.id === id
          ? {
              ...it,
              productId: newProd.id,
              productName: newProd.name,
              gameNo: newProd.gameNo,
              denomination: newProd.denomination,
              ticketsPerBook: newProd.ticketsPerBook || 100,
              barcode: cleanCode,
              qty: safeQty
            }
          : it
      )
    );
    setEditingInlineStagedId(null);
    soundManager.playSuccess();
    setScanMessage({
      type: 'success',
      text: `【已更新待入庫進貨紀錄】修改為 [${newProd.name} ($${newProd.denomination}元)] 序號 ${cleanCode} x ${safeQty}，對應產品在庫狀態已同步更新！`
    });
  };

  const handleDeleteInlineStaged = (id: string) => {
    updateInlineStagedWithPersist(prev => prev.filter(it => it.id !== id));
    if (editingInlineStagedId === id) setEditingInlineStagedId(null);
    setScanMessage({
      type: 'success',
      text: '【已刪除待入庫紀錄】該筆進貨紀錄已移除，對應產品在庫狀態已同步扣回！'
    });
  };

  const flushInlineStagedBatch = async (
    snapshotItems: InlineStagedInboundItem[],
    isAutoThresholdFlush: boolean = false
  ) => {
    if (snapshotItems.length === 0 || isFlushingBatchRef.current) return;
    isFlushingBatchRef.current = true;
    setIsMutatingInbound(true);

    const poStore: StoreId = selectedPO?.targetStore || activeTargetStore;
    const batchId = generateIdempotencyUuid();
    const committedIds = new Set(snapshotItems.map(i => i.id));
    const orderedChronological = [...snapshotItems].reverse();

    // 0ms 樂觀更新 (Optimistic UI)：先在前端套用庫存增量並清空已打包暫存，失敗時自動回滾
    const deltaSpecs = orderedChronological.map(it => ({
      productId: it.productId,
      storeId: poStore,
      dBooks: it.mode === 'bulk' ? it.qty : 0,
      dLoose: it.mode === 'loose' ? it.qty : 0
    }));
    const { previousByProductId } = applyOptimisticProductStockDelta(products, deltaSpecs);
    onOptimisticProductsUpdate?.(prev => applyOptimisticProductStockDelta(prev, deltaSpecs).updatedProducts);
    updateInlineStagedWithPersist(prev => prev.filter(it => !committedIds.has(it.id)));

    try {
      const res = await api.inboundStagedBatchAtomic({
        batchId,
        poId: selectedPO?.id,
        targetStore: poStore,
        operatorName: currentUser?.name,
        strictGameMatch: true,
        items: orderedChronological.map(it => ({
          mode: it.mode,
          barcode: it.barcode,
          productId: it.productId,
          qty: it.qty
        }))
      });

      if (!res.ok) {
        soundManager.playError();
        onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
        updateInlineStagedWithPersist(prev => {
          const existingIds = new Set(prev.map(x => x.id));
          const restored = snapshotItems.filter(x => !existingIds.has(x.id));
          return [...prev, ...restored];
        });
        setScanMessage({ type: 'error', text: res.message });
        return;
      }

      setEditingInlineStagedId(null);
      const hasLoose = orderedChronological.some(it => it.mode === 'loose');
      const [latestProds, latestPos] = await Promise.all([
        api.getProducts(),
        api.getPurchaseOrders(),
        hasLoose ? loadLooseTransactions() : Promise.resolve()
      ]);
      onOptimisticProductsUpdate?.(latestProds);
      onOptimisticPurchaseOrdersUpdate?.(latestPos);
      if (res.po) setSelectedPO(res.po);
      onRefresh();
      soundManager.playComplete();
      setScanMessage({
        type: 'success',
        text: isAutoThresholdFlush
          ? `⚡【滿 ${INBOUND_AUTO_BATCH_THRESHOLD} 筆自動批次入庫完成】已單一請求寫入 ${res.committedCount} 筆進貨紀錄，【${STORE_LABELS[poStore].name}】庫存已同步更新！可繼續連續刷碼。`
          : `【確認入庫完成】已透過單一批次交易成功入庫 ${res.committedCount} 筆進貨紀錄，並同步更新【${STORE_LABELS[poStore].name}】產品在庫狀態！`
      });
    } catch (err: any) {
      soundManager.playError();
      onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
      updateInlineStagedWithPersist(prev => {
        const existingIds = new Set(prev.map(x => x.id));
        const restored = snapshotItems.filter(x => !existingIds.has(x.id));
        return [...prev, ...restored];
      });
      setScanMessage({ type: 'error', text: err?.message || '批次入庫失敗（已自動回滾並保留暫存清單）' });
    } finally {
      isFlushingBatchRef.current = false;
      setIsMutatingInbound(false);
    }
  };

  const handleConfirmInlineStaged = async () => {
    if (inlineStagedListRef.current.length === 0) return;
    await flushInlineStagedBatch([...inlineStagedListRef.current], false);
  };

  // Handle barcode verification scan into active PO (O(1) Map 快取 + 0ms 樂觀更新 + 失敗自動回滾 + 毫秒級耗時日誌)
  const handleScanReceiving = async (codeToScan?: string, explicitProdId?: string) => {
    const tReceived = nowHighResMs();
    const targetCode = normalizeImeBarcodeCharacters(codeToScan || manualBarcode).trim();
    if (!targetCode) return;

    const parsedCheck = parseTaiwanLotteryBarcode(targetCode, orderedProducts);
    if (!parsedCheck.isComplete) {
      soundManager.playError();
      setScanMessage({
        type: 'error',
        text: `⚠️ 條碼不完整或掉字 [${targetCode}]（張號 ${parsedCheck.ticketNo} 異常），禁止入帳，請重新掃描！`
      });
      return;
    }

    const poStore: StoreId = isAdmin
      ? (selectedPO?.targetStore || activeTargetStore)
      : userStoreId;

    // O(1) 從商品條碼 Map 快取解析品項（0 AI 呼叫、0 全表線性搜尋）
    const chosenProdId =
      explicitProdId ||
      (activeInboundMode === 'loose' && looseSelectedProductId !== 'AUTO'
        ? looseSelectedProductId
        : activeInboundMode === 'bulk' && bulkSelectedProductId !== 'AUTO'
        ? bulkSelectedProductId
        : undefined);
    const cacheHit = lookupProductInBarcodeCache(
      barcodeCache,
      targetCode,
      activeInboundMode === 'loose' ? 'single_ticket' : 'whole_book',
      poStore
    );
    const optimisticProd = chosenProdId
      ? barcodeCache.byProductId.get(chosenProdId)
      : cacheHit.matched
      ? cacheHit.product
      : parsedCheck.matchedProduct;

    const canReceiveSingleIntoSelectedPO = Boolean(
      activeInboundMode === 'bulk' &&
      selectedPO &&
      (selectedPO.targetStore || 'HQ') === poStore &&
      selectedPO.status !== 'completed' &&
      selectedPO.status !== 'cancelled' &&
      batchBooksCount === 1 &&
      !chosenProdId &&
      selectedPO.items.some(
        it => it.receivedBooks < it.orderBooks && (!optimisticProd || it.productId === optimisticProd.id)
      )
    );

    const actionType =
      activeInboundMode === 'loose'
        ? ('PO_INBOUND_LOOSE' as const)
        : !canReceiveSingleIntoSelectedPO
        ? ('PO_INBOUND_BATCH' as const)
        : ('PO_INBOUND_BOOK' as const);

    const stockDeltaSpec = optimisticProd
      ? [
          {
            productId: optimisticProd.id,
            storeId: poStore,
            dBooks: activeInboundMode === 'loose' ? 0 : Math.max(1, batchBooksCount),
            dLoose: activeInboundMode === 'loose' ? 1 : 0
          }
        ]
      : [];
    const { previousByProductId } = applyOptimisticProductStockDelta(products, stockDeltaSpec);

    // 0ms 樂觀更新 (Optimistic UI)：先清空輸入框並即時增加前端庫存顯示，背景再送出 API 寫入
    setManualBarcode('');
    if (stockDeltaSpec.length > 0) {
      onOptimisticProductsUpdate?.(prev => applyOptimisticProductStockDelta(prev, stockDeltaSpec).updatedProducts);
    }
    if (optimisticProd) {
      soundManager.playSuccess();
      setScanMessage({
        type: 'success',
        text:
          activeInboundMode === 'loose'
            ? `⚡ 即時入庫中：[${optimisticProd.name}] 散張 +1 張（條碼 ${targetCode}）`
            : `⚡ 即時入庫中：[${optimisticProd.name}] +${Math.max(1, batchBooksCount)} 本（條碼 ${targetCode}）`
      });
    }

    const tUiUpdated = nowHighResMs();
    logBarcodeScanTiming({
      barcode: targetCode,
      action: actionType,
      receivedAtMs: tReceived,
      uiUpdatedAtMs: tUiUpdated
    });

    let shouldAutoDismissSuccess = false;
    try {
      if (activeInboundMode === 'loose') {
        const res = await api.inboundLooseTickets({
          tickets: [{ ticketBarcode: targetCode, productId: chosenProdId }],
          poId: selectedPO?.id,
          targetStore: poStore,
          operatorName: currentUser?.name
        });
        const tApiDone = nowHighResMs();
        if (res.ok) {
          shouldAutoDismissSuccess = true;
          setScanMessage({ type: 'success', text: res.message });
          const latestProds = await api.getProducts();
          onOptimisticProductsUpdate?.(latestProds);
          void loadLooseTransactions();
          onRefresh();
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: true
          });
        } else {
          soundManager.playError();
          onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
          if (!chosenProdId && !optimisticProd) {
            setManualBarcode(targetCode);
          }
          setScanMessage({ type: 'error', text: res.message });
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: false,
            note: res.message
          });
        }
      } else if (!canReceiveSingleIntoSelectedPO) {
        const res = await api.inboundBatchBooks({
          barcodeOrTicket: targetCode,
          bookCount: Math.max(1, batchBooksCount),
          productId: chosenProdId,
          poId: selectedPO?.id,
          targetStore: poStore,
          operatorName: currentUser?.name,
          strictGameMatch: true
        });
        const tApiDone = nowHighResMs();
        if (res.ok) {
          shouldAutoDismissSuccess = true;
          setScanMessage({ type: 'success', text: res.message });
          const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
          onOptimisticProductsUpdate?.(latestProds);
          onOptimisticPurchaseOrdersUpdate?.(latestPos);
          if (res.po) {
            setSelectedPO(res.po);
          }
          onRefresh();
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: true
          });
        } else {
          soundManager.playError();
          onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
          if (res.errorCode === 'GAME_NO_SELECTION_REQUIRED' || res.errorCode === 'AMBIGUOUS_PO_GAME_NO') {
            setManualBarcode(targetCode);
          }
          setScanMessage({ type: 'error', text: res.message });
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: false,
            note: res.message
          });
        }
      } else {
        const res = await api.receivePurchaseOrderBook(selectedPO!.id, targetCode);
        const tApiDone = nowHighResMs();
        if (res.ok) {
          shouldAutoDismissSuccess = true;
          setScanMessage({ type: 'success', text: res.message });
          const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
          onOptimisticProductsUpdate?.(latestProds);
          onOptimisticPurchaseOrdersUpdate?.(latestPos);
          if (res.po) {
            setSelectedPO(res.po);
          }
          onRefresh();
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: true
          });
        } else {
          soundManager.playError();
          onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
          if (res.errorCode === 'GAME_NO_SELECTION_REQUIRED') {
            setManualBarcode(targetCode);
          }
          setScanMessage({ type: 'error', text: res.message });
          logBarcodeScanTiming({
            barcode: targetCode,
            action: actionType,
            receivedAtMs: tReceived,
            uiUpdatedAtMs: tUiUpdated,
            apiConfirmedAtMs: tApiDone,
            ok: false,
            note: res.message
          });
        }
      }
    } catch (err: any) {
      soundManager.playError();
      onOptimisticProductsUpdate?.(prev => rollbackOptimisticProductStock(prev, previousByProductId));
      setScanMessage({ type: 'error', text: err?.message || '驗收入庫異常（已自動回滾庫存）' });
      logBarcodeScanTiming({
        barcode: targetCode,
        action: actionType,
        receivedAtMs: tReceived,
        uiUpdatedAtMs: tUiUpdated,
        apiConfirmedAtMs: nowHighResMs(),
        ok: false,
        note: err?.message || 'EXCEPTION'
      });
    }

    if (shouldAutoDismissSuccess) {
      setTimeout(() => {
        setScanMessage(prev => (prev?.type === 'success' ? null : prev));
      }, 5000);
    }
  };

  // Global USB / Camera Hardware Barcode Scan Listener on Purchases Tab
  const latestHardwareScanHandlerRef = React.useRef<(code: string) => void>(() => {});
  const lastHwScanRef = React.useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const SCAN_ENTER_GUARD_MS = 400;
  const isScannerEnter = (e: { defaultPrevented: boolean }) =>
    e.defaultPrevented || Date.now() - lastHwScanRef.current.at < SCAN_ENTER_GUARD_MS;

  latestHardwareScanHandlerRef.current = (code: string) => {
    if (isBatchModalOpen || isLooseModalOpen || isCreatingPO || isEditingPO || isCameraModalOpen) {
      return;
    }
    lastHwScanRef.current = { code: code.trim(), at: Date.now() };
    if (scanCommitMode === 'stage') {
      handleAddInlineStaged(code);
    } else {
      void handleScanReceiving(code);
    }
  };

  React.useEffect(() => {
    const onHardwareScan = (evt: Event) => {
      const customEvt = evt as CustomEvent<{ barcode?: string }>;
      const code = customEvt.detail?.barcode;
      if (code) {
        latestHardwareScanHandlerRef.current(code);
      }
    };
    window.addEventListener('scratch-purchases-hardware-scan', onHardwareScan);
    return () => {
      window.removeEventListener('scratch-purchases-hardware-scan', onHardwareScan);
    };
  }, []);

  // Quick generate a sample PO for demonstration (Includes $2000, $1000, $500, $300, $200, $100!)
  const handleCreateSamplePO = async () => {
    const targetStore: StoreId = isAdmin
      ? (selectedStoreFilter === 'ALL' ? 'HQ' : selectedStoreFilter)
      : userStoreId;
    const storeMeta = STORE_LABELS[targetStore];

    const targetDenoms: TicketDenomination[] = [2000, 1000, 500, 300, 200, 100];
    const pickedProducts: ScratchProduct[] = [];
    for (const d of targetDenoms) {
      const found = products.find(p => Number(p.denomination) === d);
      if (found && !pickedProducts.some(x => x.id === found.id)) {
        pickedProducts.push(found);
      }
    }
    const baseList = pickedProducts.length > 0 ? pickedProducts : products.slice(0, 6);

    const sampleItems = baseList.map(prod => ({
      productId: prod.id,
      gameNo: prod.gameNo,
      name: prod.name,
      denomination: prod.denomination,
      barcode: prod.barcode,
      orderBooks: prod.denomination >= 1000 ? 3 : 5,
      receivedBooks: 0,
      bookPrice: prod.bookPrice,
      unitCost: prod.costPerBook,
      ticketsPerBook: prod.ticketsPerBook,
      totalValue: prod.bookPrice * (prod.denomination >= 1000 ? 3 : 5),
      scannedBookSerials: []
    }));

    const totalBooks = sampleItems.reduce((acc, i) => acc + i.orderBooks, 0);
    const totalCostAmount = sampleItems.reduce((acc, i) => acc + (i.unitCost * i.orderBooks), 0);
    const totalFaceValue = sampleItems.reduce((acc, i) => acc + i.totalValue, 0);

    const newPo = await api.createPurchaseOrder({
      supplierName: `台灣彩券股份有限公司 (${storeMeta.short}採購)`,
      targetStore,
      storeName: storeMeta.name,
      totalBooks,
      totalCostAmount,
      totalFaceValue,
      items: sampleItems,
      notes: `${storeMeta.name} 台彩當季熱銷刮刮樂採購進貨單 (含 $2000/$1000/$500/$300/$200/$100 全系列)`
    });

    onRefresh();
    setSelectedPO(newPo);
    soundManager.playSuccess();
    setScanMessage({ type: 'success', text: `已成功為【${storeMeta.name}】建立台彩採購單 [${newPo.poNumber}]（含 $300 元無敵拉霸機等全系列面額）！` });
  };

  const handleCreatePO = async () => {
    const targetStore: StoreId = isAdmin ? newPOTargetStore : userStoreId;
    const storeMeta = STORE_LABELS[targetStore];

    const items = newPOItems.map(item => {
      const prod = products.find(p => p.id === item.productId);
      if (!prod) return null;
      return {
        productId: prod.id,
        gameNo: prod.gameNo,
        name: prod.name,
        denomination: prod.denomination,
        barcode: prod.barcode,
        orderBooks: item.orderBooks,
        receivedBooks: 0,
        bookPrice: prod.bookPrice,
        unitCost: prod.costPerBook,
        ticketsPerBook: prod.ticketsPerBook,
        totalValue: prod.bookPrice * item.orderBooks,
        scannedBookSerials: []
      };
    }).filter(Boolean) as any[];

    const totalBooks = items.reduce((acc, i) => acc + i.orderBooks, 0);
    const totalCostAmount = items.reduce((acc, i) => acc + (i.unitCost * i.orderBooks), 0);
    const totalFaceValue = items.reduce((acc, i) => acc + i.totalValue, 0);

    const created = await api.createPurchaseOrder({
      supplierName: `台灣彩券股份有限公司 (${storeMeta.short}進貨)`,
      targetStore,
      storeName: storeMeta.name,
      totalBooks,
      totalCostAmount,
      totalFaceValue,
      items,
      notes: newPONotes || `${storeMeta.name} 自主採購進貨`
    });

    setIsCreatingPO(false);
    onRefresh();
    setSelectedPO(created);
    soundManager.playSuccess();
  };

  // Open Edit PO Modal for modifying whole-book stock-in order
  const handleOpenEditPO = (po: PurchaseOrder) => {
    setEditPOTargetStore(po.targetStore || 'HQ');
    setEditPONotes(po.notes || '');
    setEditPOItems(
      po.items.map(it => ({
        oldProductId: it.productId,
        productId: it.productId,
        orderBooks: it.orderBooks,
        receivedBooks: it.receivedBooks
      }))
    );
    setIsEditingPO(true);
  };

  const handleSaveEditPO = async () => {
    if (!selectedPO || isMutatingInbound) return;
    setIsMutatingInbound(true);
    try {
      const res = await api.updatePurchaseOrderStockIn({
        poId: selectedPO.id,
        targetStore: isAdmin ? editPOTargetStore : userStoreId,
        notes: editPONotes,
        items: editPOItems
      });
      if (res.ok) {
        soundManager.playSuccess();
        setIsEditingPO(false);
        setScanMessage({ type: 'success', text: res.message });
        const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
        onOptimisticProductsUpdate?.(latestProds);
        onOptimisticPurchaseOrdersUpdate?.(latestPos);
        if (res.po) setSelectedPO(res.po);
        onRefresh();
      } else {
        soundManager.playError();
        setScanMessage({ type: 'error', text: res.message });
      }
    } finally {
      setIsMutatingInbound(false);
    }
  };

  // Start & Save Inline Edit on an Individual Scanned Book in Active PO
  const handleStartEditScannedBook = (productId: string, bookSerial: string) => {
    setEditingBookKey(`${productId}::${bookSerial}`);
    setEditBookProductId(productId);
    setEditBookSerial(bookSerial);
    setEditBookCount(1);
  };

  const handleSaveEditScannedBook = async (oldProductId: string, oldBookSerial: string) => {
    if (!selectedPO || isMutatingInbound) return;
    setIsMutatingInbound(true);
    try {
      const res = await api.updateScannedBookInPO({
        poId: selectedPO.id,
        oldProductId,
        oldBookSerial,
        newProductId: editBookProductId,
        newBookSerial: editBookSerial,
        newBookCount: editBookCount,
        newTargetStore: isAdmin ? (selectedPO.targetStore || 'HQ') : userStoreId
      });
      if (res.ok) {
        soundManager.playSuccess();
        setEditingBookKey(null);
        setScanMessage({ type: 'success', text: res.message });
        const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
        onOptimisticProductsUpdate?.(latestProds);
        onOptimisticPurchaseOrdersUpdate?.(latestPos);
        if (res.po) setSelectedPO(res.po);
        onRefresh();
      } else {
        soundManager.playError();
        setScanMessage({ type: 'error', text: res.message });
      }
    } finally {
      setIsMutatingInbound(false);
    }
  };

  const handleRemoveScannedBook = async (productId: string, bookSerial: string) => {
    if (!selectedPO || isMutatingInbound) return;
    setIsMutatingInbound(true);
    try {
      const res = await api.removeScannedBookFromPO({
        poId: selectedPO.id,
        productId,
        bookSerial,
        reason: '進貨驗收明細手動沖正撤銷'
      });
      if (res.ok) {
        soundManager.playSuccess();
        setScanMessage({ type: 'success', text: res.message });
        const [latestProds, latestPos] = await Promise.all([api.getProducts(), api.getPurchaseOrders()]);
        onOptimisticProductsUpdate?.(latestProds);
        onOptimisticPurchaseOrdersUpdate?.(latestPos);
        if (res.po) {
          setSelectedPO(res.po);
        } else {
          const fallbackStore = isAdmin ? selectedStoreFilter : userStoreId;
          const nextPo = latestPos.find(p => fallbackStore === 'ALL' || (p.targetStore || 'HQ') === fallbackStore) || null;
          setSelectedPO(nextPo);
        }
        onRefresh();
      } else {
        soundManager.playError();
        setScanMessage({ type: 'error', text: res.message });
      }
    } finally {
      setIsMutatingInbound(false);
    }
  };

  // Loose Stock-In History Edit & Revert Handlers
  const handleStartEditLooseTx = (tx: InventoryTransaction) => {
    setEditingLooseTxId(tx.id);
    setEditLooseProductId(tx.productId);
    setEditLooseBarcode(tx.barcode);
    setEditLooseQty(Math.max(1, tx.qtyChangeTickets));
    setEditLooseStoreId(tx.storeId);
  };

  const handleSaveEditLooseTx = async (txId: string) => {
    if (isMutatingInbound) return;
    setIsMutatingInbound(true);
    try {
      const res = await api.updateLooseInboundTransaction({
        txId,
        newProductId: editLooseProductId,
        newBarcode: editLooseBarcode,
        newQtyTickets: editLooseQty,
        newStoreId: isAdmin ? editLooseStoreId : userStoreId
      });
      if (res.ok) {
        soundManager.playSuccess();
        setEditingLooseTxId(null);
        setScanMessage({ type: 'success', text: res.message });
        const latestProds = await api.getProducts();
        onOptimisticProductsUpdate?.(latestProds);
        await loadLooseTransactions();
        onRefresh();
      } else {
        soundManager.playError();
        setScanMessage({ type: 'error', text: res.message });
      }
    } finally {
      setIsMutatingInbound(false);
    }
  };

  const handleRevertLooseTx = async (txId: string) => {
    if (isMutatingInbound) return;
    setIsMutatingInbound(true);
    try {
      const res = await api.revertLooseInboundTransaction({
        txId,
        reason: '散裝進貨紀錄手動沖正'
      });
      if (res.ok) {
        soundManager.playSuccess();
        setAllLooseTransactions(prev => prev.filter(tx => tx.id !== txId));
        setScanMessage({ type: 'success', text: res.message });
        const latestProds = await api.getProducts();
        onOptimisticProductsUpdate?.(latestProds);
        void onRefresh();
      } else {
        soundManager.playError();
        setScanMessage({ type: 'error', text: res.message });
      }
    } finally {
      setIsMutatingInbound(false);
    }
  };

  const storeIds: StoreId[] = ['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'];

  return (
    <div className="space-y-6">
      
      {/* View Header & Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <span className={`px-2 py-0.5 rounded font-bold text-xs border ${
              isAdmin ? 'bg-blue-100 text-blue-800 border-blue-200' : STORE_LABELS[userStoreId].badgeClass
            }`}>
              {isAdmin ? '總店全域監控 & 採購進貨' : `${STORE_LABELS[userStoreId].name} 自主進貨`}
            </span>
            <h2 className="text-base font-bold text-slate-900">
              {isAdmin ? '總店與各分店採購進貨驗收管理 (PO)' : `${STORE_LABELS[userStoreId].name} 採購進貨與條碼驗收入庫`}
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {isAdmin
              ? '各分店皆具備獨立進銷存進貨能力（含 $300 元全系列面額），並提供一本進貨與散裝進貨防錯修改與沖正機制。'
              : `本門市（${STORE_LABELS[userStoreId].name}）可自行建立採購單或使用條碼槍直接整批/散裝刷入本店庫存，並支援進貨錯誤修改與沖正。`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {/* 一本進貨 / 整批進貨功能鍵 */}
          <button
            onClick={() => setIsBatchModalOpen(true)}
            className="px-3.5 py-2 bg-gradient-to-r from-blue-700 via-indigo-700 to-blue-800 hover:from-blue-600 hover:to-indigo-600 text-white rounded-lg text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-95"
            title="開啟一本進貨工作台：確認入庫前可編輯產品面額、數量、序號與刪除，並同步產品在庫狀態"
          >
            <Package className="w-4 h-4 text-blue-200" />
            <span>📦 一本進貨 ({isAdmin ? '整批驗收' : '本店進貨'})</span>
            <span className="hidden md:inline-block px-1.5 py-0.2 bg-white/20 text-white text-[10px] rounded font-normal">
              可編輯/刪除
            </span>
          </button>

          {/* 散裝進貨功能鍵 */}
          <button
            onClick={() => setIsLooseModalOpen(true)}
            className="px-3.5 py-2 bg-gradient-to-r from-purple-700 via-fuchsia-700 to-purple-800 hover:from-purple-600 hover:to-fuchsia-600 text-white rounded-lg text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer active:scale-95"
            title="開啟散裝進貨工作台：支援 $300 元等全系列面額，確認入庫前可編輯面額、數量、序號與刪除"
          >
            <Ticket className="w-4 h-4 text-purple-200" />
            <span>🎟️ 散裝進貨 (單張入庫)</span>
            <span className="hidden md:inline-block px-1.5 py-0.2 bg-white/20 text-white text-[10px] rounded font-normal">
              含$300/可編輯刪除
            </span>
          </button>

          <button
            onClick={() => {
              setNewPOTargetStore(isAdmin ? (selectedStoreFilter === 'ALL' ? 'HQ' : selectedStoreFilter) : userStoreId);
              setIsCreatingPO(true);
            }}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>建立採購進貨單</span>
          </button>
        </div>
      </div>

      {/* HQ Admin Multi-Store Inbound Status & Filter Bar */}
      {isAdmin && (
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StoreIcon className="w-4 h-4 text-blue-600" />
              <h3 className="text-xs font-bold text-slate-900">
                總店即時監控：各分店目前進貨驗收狀況（點擊可篩選該店採購單）
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedStoreFilter('ALL')}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer self-start sm:self-auto ${
                selectedStoreFilter === 'ALL'
                  ? 'bg-slate-900 text-amber-300 shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              顯示全部門市 ({formalPurchaseOrders.length} 筆採購單)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {storeIds.map(sId => {
              const storePOs = formalPurchaseOrders.filter(po => (po.targetStore || 'HQ') === sId);
              const orderedBooks = storePOs.reduce((acc, po) => acc + Number(po.totalBooks || 0), 0);
              const receivedBooks = storePOs.reduce(
                (acc, po) => acc + (Array.isArray(po.items) ? po.items : []).reduce((sum, i) => sum + Number(i?.receivedBooks || 0), 0),
                0
              );
              const poFaceValue = storePOs.reduce(
                (acc, po) => acc + (Array.isArray(po.items) ? po.items : []).reduce((sum, i) => sum + Number(i?.receivedBooks || 0) * Number(i?.bookPrice || 0), 0),
                0
              );
              const storeLooseTxs = allLooseTransactions.filter(tx => (tx.storeId || 'HQ') === sId);
              const looseTickets = storeLooseTxs.reduce((acc, tx) => acc + Math.max(0, Number(tx.qtyChangeTickets || 0)), 0);
              const looseFaceValue = storeLooseTxs.reduce(
                (acc, tx) => acc + Math.max(0, Number(tx.qtyChangeTickets || 0)) * Number(tx.denomination || tx.unitPrice || 0),
                0
              );
              const receivedFaceValue = poFaceValue + looseFaceValue;
              const isSelected = selectedStoreFilter === sId;
              const meta = STORE_LABELS[sId];

              return (
                <div
                  key={sId}
                  onClick={() => setSelectedStoreFilter(isSelected ? 'ALL' : sId)}
                  className={`p-3 rounded-xl border transition cursor-pointer ${
                    isSelected
                      ? 'border-blue-600 bg-blue-50/60 ring-2 ring-blue-500/30 shadow-xs'
                      : 'border-slate-200 bg-slate-50/50 hover:bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${meta.badgeClass}`}>
                      {meta.name}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 font-bold">
                      {storePOs.length} 筆進貨單
                    </span>
                  </div>
                  <div className="mt-2 flex items-baseline justify-between gap-2">
                    <div className="text-xs text-slate-600">
                      已驗收進貨：<strong className="text-sm font-black font-mono text-slate-900">{receivedBooks}</strong>
                      <span className="text-[11px] text-slate-400 font-mono">
                        {orderedBooks !== receivedBooks ? ` / ${orderedBooks} 本` : ' 本'}
                      </span>
                      {looseTickets > 0 && (
                        <span className="text-[11px] text-emerald-700 font-bold font-mono ml-1">
                          + 散裝 {looseTickets.toLocaleString()} 張
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono font-bold text-emerald-700 shrink-0">
                      NT$ {receivedFaceValue.toLocaleString()}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Two-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Left Column: PO List */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-slate-200 bg-slate-50/70 font-bold text-xs text-slate-700 flex items-center justify-between">
            <span>
              {isAdmin
                ? selectedStoreFilter === 'ALL'
                  ? '全門市採購進貨單清單'
                  : `${STORE_LABELS[selectedStoreFilter].name} 進貨單清單`
                : `${STORE_LABELS[userStoreId].name} 進貨單清單`}
            </span>
            <span className="text-[11px] text-slate-500 font-mono">共 {filteredPOs.length} 筆</span>
          </div>

          <div className="divide-y divide-slate-100 overflow-y-auto max-h-[600px]">
            {filteredPOs.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <div className="text-xs text-slate-500">目前尚無此門市的採購進貨單</div>
                <button
                  type="button"
                  onClick={handleCreateSamplePO}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition shadow-2xs cursor-pointer"
                >
                  ⚡ 立即建立一筆進貨單 (含$300元)
                </button>
              </div>
            ) : (
              filteredPOs.map(po => {
                const isSelected = selectedPO?.id === po.id;
                const totalReceived = (Array.isArray(po.items) ? po.items : []).reduce((acc, i) => acc + Number(i?.receivedBooks || 0), 0);
                const progressPct = Number(po.totalBooks || 0) > 0 ? Math.round((totalReceived / Number(po.totalBooks || 0)) * 100) : 0;
                const poStore: StoreId = po.targetStore || 'HQ';
                const storeMeta = STORE_LABELS[poStore] || STORE_LABELS.HQ;

                return (
                  <div
                    key={po.id}
                    onClick={() => setSelectedPO(po)}
                    className={`p-3.5 cursor-pointer transition ${
                      isSelected ? 'bg-blue-50/70 border-l-4 border-blue-600' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-xs text-slate-900">{po.poNumber}</span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${storeMeta.badgeClass}`}>
                          {storeMeta.short}
                        </span>
                      </div>
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        po.status === 'completed' 
                          ? 'bg-emerald-100 text-emerald-800' 
                          : po.status === 'receiving'
                            ? 'bg-blue-100 text-blue-800 animate-pulse'
                            : 'bg-amber-100 text-amber-800'
                      }`}>
                        {po.status === 'completed' ? '已全數驗收' : po.status === 'receiving' ? '驗收中 (掃描中)' : '待驗收'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-600 mt-1.5 flex items-center justify-between">
                      <span>採購本數: <strong className="text-slate-900 font-mono">{po.totalBooks} 本</strong></span>
                      <span>面額: <strong className="text-slate-900 font-mono">${po.totalFaceValue.toLocaleString()}</strong></span>
                    </div>

                    {/* Progress Bar */}
                    <div className="mt-2">
                      <div className="flex justify-between text-[10px] text-slate-500 font-mono mb-0.5">
                        <span>驗收進度</span>
                        <span>{totalReceived} / {po.totalBooks} 本 ({progressPct}%)</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                        <div 
                          className={`h-full transition-all duration-300 ${
                            progressPct === 100 ? 'bg-emerald-500' : 'bg-blue-600'
                          }`}
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="text-[10px] text-slate-400 font-mono mt-2">
                      下單日期: {po.orderDate} | 進貨門市: {storeMeta.name}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Active PO Details, Barcode Receiving Station & Loose Stock-In History */}
        <div className="lg:col-span-2 space-y-4">
          {!selectedPO && scanMessage && (
            <div className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 border ${
              scanMessage.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}>
              {scanMessage.type === 'success' ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
              <span>{scanMessage.text}</span>
            </div>
          )}
          {selectedPO ? (
            <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-5 space-y-5">
              
              {/* PO Summary Header */}
              <div className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900 font-mono">{selectedPO.poNumber}</h3>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                      STORE_LABELS[selectedPO.targetStore || 'HQ'].badgeClass
                    }`}>
                      入庫門市：{STORE_LABELS[selectedPO.targetStore || 'HQ'].name}
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      selectedPO.status === 'completed' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
                    }`}>
                      {selectedPO.status === 'completed' ? '已完成入庫' : '驗收作業中'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    供應商：{selectedPO.supplierName} | 目標庫房：{STORE_LABELS[selectedPO.targetStore || 'HQ'].name}
                  </p>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleOpenEditPO(selectedPO)}
                    className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                    title="修改此張採購進貨單的品項面額、採購本數、實收本數或目標門市"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>修改進貨單 / 修正本數</span>
                  </button>
                  <div className="text-right text-xs">
                    <span className="text-slate-500">採購成本 (90%):</span>
                    <div className="font-mono font-bold text-sm text-slate-900">
                      NT$ {selectedPO.totalCostAmount.toLocaleString()}
                    </div>
                  </div>
                </div>
              </div>

              {/* Store Role Permission Banner */}
              <div className="p-3 rounded-xl border bg-emerald-50 border-emerald-200 text-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <div>
                    <span className="font-bold">
                      {isAdmin ? '總店與各分店進貨驗收權限已啟用：' : `${STORE_LABELS[userStoreId].name} 自主進貨驗收權限已啟用：`}
                    </span>
                    <span className="ml-1 text-[11px] opacity-90">
                      當前操作人員：{currentUser?.name || '門市人員'}（驗收入庫將自動寫入【{STORE_LABELS[selectedPO.targetStore || userStoreId].name}】庫存並支援防錯修改）
                    </span>
                  </div>
                </div>
              </div>

              {/* Denomination Ticket Rules Guide */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                  <Info className="w-4 h-4 text-blue-600" />
                  <span>台彩刮刮樂整本張數與入庫掃描規則：</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="bg-white p-2 rounded-lg border border-slate-200 font-mono">
                    <div className="font-bold text-amber-600">2,000 元面額</div>
                    <div className="text-slate-700">每本 <strong className="text-slate-900">19 張</strong></div>
                    <div className="text-[10px] text-rose-700 font-semibold mt-0.5">
                      掃 001 或 024 計入入庫 19 張
                    </div>
                    <div className="text-[9px] text-slate-400 truncate">
                      例: 001~019 或 024~049
                    </div>
                  </div>
                  <div className="bg-white p-2 rounded-lg border border-slate-200 font-mono">
                    <div className="font-bold text-blue-600">1,000 元面額</div>
                    <div className="text-slate-700">每本 <strong className="text-slate-900">25 張</strong></div>
                    <div className="text-[10px] text-purple-700 font-semibold mt-0.5">
                      掃 001 計入入庫 25 張
                    </div>
                    <div className="text-[9px] text-slate-400 truncate">
                      例: 001~025
                    </div>
                  </div>
                  <div className="bg-white p-2 rounded-lg border border-slate-200 font-mono">
                    <div className="font-bold text-purple-600">500 元面額</div>
                    <div className="text-slate-700">每本 <strong className="text-slate-900">50 張</strong></div>
                    <div className="text-[10px] text-amber-700 font-semibold mt-0.5">
                      掃 001 計入入庫 50 張
                    </div>
                    <div className="text-[9px] text-slate-400 truncate">
                      例: 001~050
                    </div>
                  </div>
                  <div className="bg-white p-2 rounded-lg border border-slate-200 font-mono">
                    <div className="font-bold text-emerald-600">300 / 200 / 100 元</div>
                    <div className="text-slate-700">每本 <strong className="text-slate-900">100 張</strong></div>
                    <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                      掃 001 計入入庫 100 張
                    </div>
                    <div className="text-[9px] text-slate-400 truncate">
                      例: 001~100
                    </div>
                  </div>
                </div>
              </div>

              {/* Barcode Scanner Interactive Area */}
              <div className="bg-slate-900 text-white rounded-xl p-4 space-y-3 shadow-inner">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 bg-blue-500 text-white rounded-md">
                      <Barcode className="w-4 h-4" />
                    </div>
                    <div>
                      <span className="font-bold text-xs">條碼掃描槍驗收工作台 ({STORE_LABELS[selectedPO.targetStore || 'HQ'].name})</span>
                      <p className="text-[10px] text-slate-400">
                        直接使用 USB 條碼槍對準刮刮樂彩券整本或散張條碼扣動板機即可直接入庫該門市
                      </p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-300 text-[10px] font-mono border border-emerald-500/40 rounded">
                    500ms 防連刷防呆 ON
                  </span>
                </div>

                {/* Inbound Mode Switcher Tabs */}
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveInboundMode('bulk')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                      activeInboundMode === 'bulk'
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <Package className="w-4 h-4" />
                    <span>📦 一本進貨 (掃第1張算張數)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveInboundMode('loose')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                      activeInboundMode === 'loose'
                        ? 'bg-purple-600 text-white shadow-xs'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <Ticket className="w-4 h-4" />
                    <span>🎟️ 散裝進貨 (一張一張進貨，含$300元)</span>
                  </button>

                  <div className="ml-auto flex items-center gap-1.5 text-[11px]">
                    <span className="text-slate-400">掃碼 Enter 行為：</span>
                    <button
                      type="button"
                      onClick={() => setScanCommitMode('direct')}
                      className={`px-2 py-0.5 rounded font-bold cursor-pointer transition ${
                        scanCommitMode === 'direct'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:text-white'
                      }`}
                      title="條碼槍掃描或按 Enter 直接入庫並即時同步雲端資料庫"
                    >
                      ⚡ 直接入庫同步雲端
                    </button>
                    <button
                      type="button"
                      onClick={() => setScanCommitMode('stage')}
                      className={`px-2 py-0.5 rounded font-bold cursor-pointer transition ${
                        scanCommitMode === 'stage'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:text-white'
                      }`}
                      title="先加入待確認清單預覽，確認無誤後再按確認入庫"
                    >
                      📋 先入待確認清單
                    </button>
                  </div>
                </div>

                {/* Batch Count & Bulk Product Selector (if bulk mode) or Loose Product Selector (if loose mode) */}
                {activeInboundMode === 'bulk' ? (
                  <div className="space-y-2 bg-slate-800/80 p-2.5 rounded-lg text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-blue-300 font-bold shrink-0">一本進貨彩券品項：</span>
                      <select
                        value={bulkSelectedProductId}
                        onChange={(e) => setBulkSelectedProductId(e.target.value)}
                        className="flex-1 min-w-[210px] bg-slate-900 border border-slate-700 text-white rounded px-2 py-1 text-xs font-medium"
                      >
                        <option value="AUTO">🔍 依條碼自動識別彩券品項 (若為10碼無期別條碼，請直接指定期別防進錯貨)</option>
                        {orderedProducts.map(p => (
                          <option key={p.id} value={p.id}>
                            【${p.denomination}元】[{p.gameNo}期] {p.name} (每本{p.ticketsPerBook}張)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-300 font-bold">一本/整批進貨本數：</span>
                      {[1, 3, 5, 10].map(cnt => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setBatchBooksCount(cnt)}
                          className={`px-2.5 py-1 rounded text-xs font-mono font-bold transition cursor-pointer ${
                            batchBooksCount === cnt
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                          }`}
                        >
                          {cnt} 本
                        </button>
                      ))}
                      <div className="flex items-center gap-1 ml-auto">
                        <span className="text-[10px] text-slate-400">自訂:</span>
                        <input
                          type="number"
                          min="1"
                          max="100"
                          value={batchBooksCount}
                          onChange={(e) => setBatchBooksCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                          className="w-14 bg-slate-900 border border-slate-700 text-white text-center rounded px-1.5 py-0.5 font-mono text-xs"
                        />
                        <span className="text-[10px] text-slate-400">本</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 bg-slate-800/80 p-2 rounded-lg text-xs">
                    <span className="text-purple-300 font-bold">散裝彩券品項 / 面額：</span>
                    <select
                      value={looseSelectedProductId}
                      onChange={(e) => setLooseSelectedProductId(e.target.value)}
                      className="flex-1 bg-slate-900 border border-slate-700 text-white rounded px-2 py-1 text-xs font-medium"
                    >
                      <option value="AUTO">🔍 依條碼自動識別彩券品項 (支援 $2000/$1000/$500/$300/$200/$100)</option>
                      {orderedProducts.map(p => (
                        <option key={p.id} value={p.id}>
                          【${p.denomination}元】[{p.gameNo}期] {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Manual Barcode Input, Stage Button, Direct Confirm & Camera Button */}
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex-1 flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={manualBarcode}
                      onChange={(e) => setManualBarcode(normalizeImeBarcodeCharacters(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          if (isScannerEnter(e)) {
                            e.preventDefault();
                            setManualBarcode('');
                            return;
                          }
                          e.preventDefault();
                          if (!manualBarcode.trim()) return;
                          if (scanCommitMode === 'stage') {
                            handleAddInlineStaged();
                          } else {
                            void handleScanReceiving();
                          }
                        }
                      }}
                      placeholder={
                        activeInboundMode === 'bulk'
                          ? "請掃描或輸入整本第一張條碼/序號 (掃描槍按 Enter 直接入庫，若此單已滿會自動建立新進貨單)..."
                          : "請對準單張彩券條碼/序號刷入 (掃描槍按 Enter 直接入庫並同步雲端)..."
                      }
                      className="flex-1 min-w-[200px] bg-slate-800 text-white px-3 py-2 rounded-lg text-xs font-mono border border-slate-700 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleScanReceiving()}
                      className={`px-3.5 py-2 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shrink-0 ${
                        activeInboundMode === 'bulk'
                          ? 'bg-blue-600 hover:bg-blue-500'
                          : 'bg-purple-600 hover:bg-purple-500'
                      }`}
                    >
                      {activeInboundMode === 'bulk' ? (
                        <>
                          <Package className="w-3.5 h-3.5" />
                          <span>⚡ 直接刷入 ({batchBooksCount} 本)</span>
                        </>
                      ) : (
                        <>
                          <Ticket className="w-3.5 h-3.5" />
                          <span>⚡ 直接刷入 (1 張)</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddInlineStaged()}
                      className="px-3 py-2 bg-indigo-600/90 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shrink-0"
                      title="先加入待確認入庫清單，可於確認入庫前編輯產品面額、數量、序號或刪除"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>加入待確認清單</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsCameraModalOpen(true)}
                      className="px-3 py-2 bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-lg text-xs font-bold transition flex items-center gap-1 cursor-pointer shrink-0"
                      title="開啟相機鏡頭掃描彩券條碼"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>鏡頭掃碼</span>
                    </button>
                  </div>
                </div>

                {/* Quick Simulation Buttons */}
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] text-slate-400 font-medium">
                    {activeInboundMode === 'bulk' ? '快速模擬整本刷入測試：' : '快速模擬散裝單張刷入測試（含 $300 元彩券）：'}
                  </div>
                  {activeInboundMode === 'bulk' ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {selectedPO.items.map(item => {
                        const prefix = item.barcode ? item.barcode.split('-')[0] : `${item.gameNo}01`;
                        const is2000 = item.denomination === 2000 || item.ticketsPerBook === 19;
                        const is500 = item.denomination === 500 || item.ticketsPerBook === 50;
                        const is1000 = item.denomination === 1000 || item.ticketsPerBook === 25;
                        const is300 = item.denomination === 300;

                        if (is2000) {
                          return (
                            <div key={item.productId} className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleScanReceiving(`${prefix}-001`)}
                                className="px-2.5 py-1 bg-rose-950/90 hover:bg-rose-900 text-rose-200 border border-rose-700/80 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                              >
                                <span>${item.denomination} 掃001 (入庫19張)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleScanReceiving(`${prefix}-024`)}
                                className="px-2.5 py-1 bg-rose-950/90 hover:bg-rose-900 text-rose-200 border border-rose-700/80 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                              >
                                <span>${item.denomination} 掃024 (入庫19張)</span>
                              </button>
                            </div>
                          );
                        }

                        if (is1000) {
                          return (
                            <button
                              key={item.productId}
                              type="button"
                              onClick={() => handleScanReceiving(`${prefix}-001`)}
                              className="px-2.5 py-1 bg-purple-950/90 hover:bg-purple-900 text-purple-200 border border-purple-700/80 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                            >
                              <span>${item.denomination} {item.name} 掃001 (入庫25張)</span>
                            </button>
                          );
                        }

                        if (is500) {
                          return (
                            <button
                              key={item.productId}
                              type="button"
                              onClick={() => handleScanReceiving(`${prefix}-001`)}
                              className="px-2.5 py-1 bg-amber-950/90 hover:bg-amber-900 text-amber-200 border border-amber-700/80 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                            >
                              <span>${item.denomination} {item.name} 掃001 (入庫50張)</span>
                            </button>
                          );
                        }

                        if (is300) {
                          return (
                            <button
                              key={item.productId}
                              type="button"
                              onClick={() => handleScanReceiving(`${prefix}-001`)}
                              className="px-2.5 py-1 bg-cyan-950/90 hover:bg-cyan-900 text-cyan-200 border border-cyan-700/80 rounded text-[11px] font-mono font-bold transition flex items-center gap-1 cursor-pointer"
                            >
                              <span>${item.denomination} {item.name} 掃001 (入庫100張)</span>
                            </button>
                          );
                        }

                        return (
                          <button
                            key={item.productId}
                            type="button"
                            onClick={() => handleScanReceiving(`${prefix}-001`)}
                            className="px-2.5 py-1 bg-blue-950/90 hover:bg-blue-900 text-blue-200 border border-blue-700/80 rounded text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                          >
                            <span>${item.denomination} {item.name} 掃001 (入庫100張)</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    /* Loose mode quick simulation buttons including +$300 #018 */
                    <div className="flex flex-wrap items-center gap-1.5">
                      {([
                        { denom: 2000 as TicketDenomination, ticket: '003', cls: 'text-rose-300 border-slate-700' },
                        { denom: 1000 as TicketDenomination, ticket: '008', cls: 'text-purple-300 border-slate-700' },
                        { denom: 500 as TicketDenomination, ticket: '012', cls: 'text-amber-300 border-slate-700' },
                        { denom: 300 as TicketDenomination, ticket: '018', cls: 'text-cyan-300 border-cyan-700/80 bg-cyan-950/80 font-bold' },
                        { denom: 200 as TicketDenomination, ticket: '025', cls: 'text-emerald-300 border-slate-700' },
                        { denom: 100 as TicketDenomination, ticket: '038', cls: 'text-blue-300 border-slate-700' }
                      ]).map(preset => {
                        const prod = products.find(p => Number(p.denomination) === preset.denom);
                        const prefix = prod?.barcodePrefix || `${prod?.gameNo || '0828'}01`;
                        return (
                          <button
                            key={preset.denom}
                            type="button"
                            onClick={() => handleScanReceiving(`${prefix}-${preset.ticket}`, prod?.id)}
                            className={`px-2.5 py-1 bg-slate-800 hover:bg-slate-700 border rounded text-[11px] font-mono transition cursor-pointer ${preset.cls}`}
                          >
                            +${preset.denom.toLocaleString()} #{preset.ticket} ({prod?.name || `${preset.denom}元`})
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Inline Pre-Confirmation Staging Queue (確認入庫前可編輯產品面額、數量、序號與刪除，並同步更新對應產品在庫狀態) */}
                {inlineStagedList.length > 0 && (
                  <div className="bg-slate-800/95 border border-indigo-500/50 rounded-xl p-3 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-indigo-200">
                          📋 待確認入庫進貨紀錄清單 ({inlineStagedList.length} 筆待確認)：
                        </span>
                        <span className="text-[10px] text-slate-300 ml-2">
                          確認入庫前可點選「編輯」修改錯誤的產品面額、數量或序號，或點選「刪除」移除紀錄，即時同步預覽產品在庫狀態
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleConfirmInlineStaged}
                        className="px-3.5 py-1.5 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-white rounded-lg font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs"
                      >
                        <CheckCircle className="w-3.5 h-3.5" />
                        <span>⚡ 確認入庫並同步產品在庫狀態 ({inlineStagedList.length} 筆)</span>
                      </button>
                    </div>

                    <div className="border border-slate-700 rounded-lg overflow-hidden bg-slate-900">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-800 text-slate-300 border-b border-slate-700">
                          <tr>
                            <th className="py-1.5 px-2.5">進貨類型</th>
                            <th className="py-1.5 px-2.5">產品面額 / 品項</th>
                            <th className="py-1.5 px-2.5">序號 / 條碼</th>
                            <th className="py-1.5 px-2.5 text-center">數量</th>
                            <th className="py-1.5 px-2.5">對應產品在庫狀態 (同步預覽)</th>
                            <th className="py-1.5 px-2.5 text-center">編輯 / 刪除</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800 font-mono">
                          {inlineStagedList.map(stItem => {
                            const isEditing = editingInlineStagedId === stItem.id;
                            const targetStore: StoreId = selectedPO?.targetStore || activeTargetStore;
                            const matchedP = products.find(p => p.id === (isEditing ? editInlineProductId : stItem.productId));
                            const curStock = matchedP
                              ? (targetStore === 'HQ'
                                  ? matchedP.stockHQ
                                  : targetStore === 'BRANCH_C'
                                    ? matchedP.stockBranchC
                                    : targetStore === 'BRANCH_A'
                                      ? matchedP.stockBranchA
                                      : matchedP.stockBranchB)
                              : { books: 0, openedBooks: 0, looseTickets: 0 };
                            const activeQty = isEditing ? editInlineQty : stItem.qty;

                            return (
                              <tr key={stItem.id} className={isEditing ? 'bg-indigo-950/80' : ''}>
                                <td className="py-1.5 px-2.5 font-sans">
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    stItem.mode === 'bulk' ? 'bg-blue-500/30 text-blue-200' : 'bg-purple-500/30 text-purple-200'
                                  }`}>
                                    {stItem.mode === 'bulk' ? '一本進貨' : '散裝進貨'}
                                  </span>
                                </td>
                                <td className="py-1.5 px-2.5 font-sans">
                                  {isEditing ? (
                                    <div className="flex flex-col gap-1">
                                      <select
                                        value={editInlineDenom}
                                        onChange={(e) => handleChangeEditInlineDenom(Number(e.target.value))}
                                        className="bg-slate-800 border border-indigo-400 text-white rounded px-1.5 py-0.5 text-[11px] font-bold"
                                      >
                                        {([2000, 1000, 500, 300, 200, 100] as const).map(d => (
                                          <option key={d} value={d}>面額 ${d}元</option>
                                        ))}
                                      </select>
                                      <select
                                        value={editInlineProductId}
                                        onChange={(e) => {
                                          setEditInlineProductId(e.target.value);
                                          const fp = products.find(p => p.id === e.target.value);
                                          if (fp) setEditInlineDenom(fp.denomination);
                                        }}
                                        className="bg-slate-800 border border-slate-600 text-white rounded px-1.5 py-0.5 text-[11px]"
                                      >
                                        {products.map(p => (
                                          <option key={p.id} value={p.id}>
                                            [${p.denomination}元] {p.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  ) : (
                                    <div>
                                      <span className="px-1.5 py-0.5 bg-indigo-500/30 text-indigo-200 rounded font-mono font-bold text-[10px] mr-1">
                                        ${stItem.denomination}元
                                      </span>
                                      <strong className="text-white">{stItem.productName}</strong>
                                    </div>
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 text-[11px]">
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={editInlineBarcode}
                                      onChange={(e) => setEditInlineBarcode(e.target.value)}
                                      className="w-28 bg-slate-800 border border-indigo-400 text-white rounded px-1.5 py-0.5 text-[11px] font-mono"
                                    />
                                  ) : (
                                    <span className="text-slate-200">{stItem.barcode}</span>
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 text-center font-bold text-amber-300">
                                  {isEditing ? (
                                    <input
                                      type="number"
                                      min={1}
                                      max={100}
                                      value={editInlineQty}
                                      onChange={(e) => setEditInlineQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                      className="w-14 bg-slate-800 border border-indigo-400 text-white rounded px-1 py-0.5 text-center text-[11px] font-mono"
                                    />
                                  ) : (
                                    `${stItem.qty} ${stItem.mode === 'bulk' ? '本' : '張'}`
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 text-[10px] font-sans">
                                  {stItem.mode === 'bulk' ? (
                                    <span className="text-emerald-300 font-mono">
                                      目前 {curStock?.books || 0}本 → 入庫後 {(curStock?.books || 0) + activeQty}本
                                    </span>
                                  ) : (
                                    <span className="text-purple-300 font-mono">
                                      目前散張 {curStock?.looseTickets || 0}張 → 入庫後 {(curStock?.looseTickets || 0) + activeQty}張
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 text-center font-sans">
                                  {isEditing ? (
                                    <div className="flex items-center justify-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => handleSaveEditInlineStaged(stItem.id)}
                                        className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold cursor-pointer"
                                      >
                                        儲存
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingInlineStagedId(null)}
                                        className="px-1.5 py-0.5 bg-slate-700 text-slate-200 rounded text-[10px] cursor-pointer"
                                      >
                                        取消
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditInlineStaged(stItem)}
                                        className="px-2 py-0.5 bg-blue-600/30 hover:bg-blue-600/50 text-blue-200 border border-blue-500/40 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                      >
                                        <Edit3 className="w-3 h-3" />
                                        <span>編輯</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteInlineStaged(stItem.id)}
                                        className="px-2 py-0.5 bg-rose-600/30 hover:bg-rose-600/50 text-rose-200 border border-rose-500/40 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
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
                    </div>
                  </div>
                )}

                {/* Scan Feedback Message */}
                {scanMessage && (
                  <div className={`p-2.5 rounded-lg text-xs flex items-center gap-2 ${
                    scanMessage.type === 'success' 
                      ? 'bg-emerald-900/60 text-emerald-200 border border-emerald-700' 
                      : 'bg-rose-900/60 text-rose-200 border border-rose-700'
                  }`}>
                    {scanMessage.type === 'success' ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                    <span>{scanMessage.text}</span>
                  </div>
                )}
              </div>

              {/* Items Table with Scanned Details */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-700">本次採購彩券品項與驗收明細：</h4>
                  <button
                    type="button"
                    onClick={() => handleOpenEditPO(selectedPO)}
                    className="text-[11px] text-blue-600 hover:text-blue-800 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" />
                    <span>修改品項或本數</span>
                  </button>
                </div>
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3 font-semibold">期別 / 名稱</th>
                        <th className="py-2 px-3 font-semibold text-center">單張面額</th>
                        <th className="py-2 px-3 font-semibold text-center">採購本數</th>
                        <th className="py-2 px-3 font-semibold text-center">實收本數</th>
                        <th className="py-2 px-3 font-semibold text-right">每本批價</th>
                        <th className="py-2 px-3 font-semibold text-right">小計面額</th>
                        <th className="py-2 px-3 font-semibold text-center">標籤</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedPO.items.map((item, idx) => {
                        const prod = products.find(p => p.id === item.productId);
                        const isFinished = item.receivedBooks >= item.orderBooks;

                        return (
                          <tr key={idx} className={isFinished ? 'bg-emerald-50/30' : ''}>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-slate-900">{item.name}</div>
                              <div className="font-mono text-[10px] text-slate-500">期別: {item.gameNo} | 條碼: {item.barcode}</div>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className="px-2 py-0.5 bg-slate-100 rounded font-mono font-bold text-slate-800">
                                ${item.denomination}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono font-bold">
                              {item.orderBooks} 本
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono">
                              <span className={`font-bold text-sm ${isFinished ? 'text-emerald-600' : 'text-blue-600'}`}>
                                {item.receivedBooks}
                              </span>
                              <span className="text-slate-400"> / {item.orderBooks}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                              ${item.unitCost.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                              ${item.totalValue.toLocaleString()}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              {prod && (
                                <button
                                  onClick={() => onOpenLabelModal(prod)}
                                  className="p-1 hover:bg-slate-200 rounded text-slate-600 hover:text-blue-600 transition"
                                  title="列印彩券條碼標籤"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Scanned Books & Serial History Log (With Per-Book Edit & Revert!) */}
              {(Array.isArray(selectedPO.items) ? selectedPO.items : []).some(i => (i?.scannedBooks && i.scannedBooks.length > 0) || (Array.isArray(i?.scannedBookSerials) && i.scannedBookSerials.length > 0)) && (
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div className="font-bold text-slate-800 flex items-center gap-1.5">
                      <Check className="w-4 h-4 text-emerald-600" />
                      <span>已驗收入庫之一本進貨明細（可逐本修改面額品項/本號或沖正撤銷）：</span>
                    </div>
                    <span className="text-[11px] text-slate-500 font-mono">
                      累計驗收 {(Array.isArray(selectedPO.items) ? selectedPO.items : []).reduce((acc, i) => acc + (i?.scannedBooks?.length || i?.scannedBookSerials?.length || 0), 0)} 本
                    </span>
                  </div>

                  {/* Scanned Books Detailed Cards */}
                  <div className="space-y-2">
                    {(Array.isArray(selectedPO.items) ? selectedPO.items : []).map((item) => {
                      const booksToRender = item.scannedBooks && item.scannedBooks.length > 0
                        ? item.scannedBooks
                        : (Array.isArray(item.scannedBookSerials) ? item.scannedBookSerials : []).map(s => ({
                            bookSerial: s,
                            startTicket: `${s}-001`,
                            endTicket: `${s}-${(item.ticketsPerBook || 100).toString().padStart(3, '0')}`,
                            ticketCount: item.ticketsPerBook || 100,
                            ticketBarcodes: [],
                            scannedAt: '',
                            scannedBy: currentUser?.name || '門市人員'
                          }));

                      if (booksToRender.length === 0) return null;

                      return (
                        <div key={item.productId} className="space-y-1.5">
                          <div className="font-bold text-slate-700 text-[11px]">
                            {item.name} (${item.denomination} 元 / 每本 {item.ticketsPerBook} 張)：
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {booksToRender.map((b, bIdx) => {
                              const isExpanded = expandedSerial === `${item.productId}-${b.bookSerial}`;
                              const editKey = `${item.productId}::${b.bookSerial}`;
                              const isEditingThisBook = editingBookKey === editKey;

                              return (
                                <div key={bIdx} className={`p-3 bg-white border rounded-lg shadow-2xs space-y-2 ${
                                  isEditingThisBook ? 'border-blue-500 ring-2 ring-blue-500/20' : 'border-slate-200'
                                }`}>
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-mono font-bold text-slate-900 text-xs">
                                      本號: {b.bookSerial}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded font-mono font-bold text-[10px]">
                                        {b.ticketCount} 張整本入庫
                                      </span>
                                      {!isEditingThisBook && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => handleStartEditScannedBook(item.productId, b.bookSerial)}
                                            className="px-1.5 py-0.5 text-blue-600 hover:bg-blue-50 border border-blue-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                            title="編輯此本彩券的產品面額、數量或序號"
                                          >
                                            <Edit3 className="w-3 h-3" />
                                            <span>編輯</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveScannedBook(item.productId, b.bookSerial)}
                                            className="px-1.5 py-0.5 text-rose-600 hover:bg-rose-50 border border-rose-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer"
                                            title="刪除此本誤刷入庫紀錄並同步扣回在庫狀態"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                            <span>刪除</span>
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </div>

                                  {isEditingThisBook ? (
                                    <div className="p-2.5 bg-blue-50/70 border border-blue-200 rounded-lg space-y-2">
                                      <div className="text-[11px] font-bold text-blue-900">✏️ 編輯此本進貨紀錄（產品面額 / 數量 / 序號）：</div>
                                      <div>
                                        <label className="block text-[10px] text-slate-600 mb-0.5">變更產品面額 / 彩券品項 (含 $300 元選項)：</label>
                                        <select
                                          value={editBookProductId}
                                          onChange={(e) => setEditBookProductId(e.target.value)}
                                          className="w-full bg-white border border-blue-300 rounded px-2 py-1 text-xs font-bold text-slate-900"
                                        >
                                          {products.map(p => (
                                            <option key={p.id} value={p.id}>
                                              【${p.denomination}元】[{p.gameNo}] {p.name} (每本{p.ticketsPerBook}張)
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                      <div className="grid grid-cols-2 gap-2">
                                        <div>
                                          <label className="block text-[10px] text-slate-600 mb-0.5">修正彩券序號 / 本號：</label>
                                          <input
                                            type="text"
                                            value={editBookSerial}
                                            onChange={(e) => setEditBookSerial(e.target.value)}
                                            className="w-full bg-white border border-blue-300 rounded px-2 py-1 text-xs font-mono"
                                            placeholder="請輸入正確序號..."
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] text-slate-600 mb-0.5">進貨數量 (本數)：</label>
                                          <input
                                            type="number"
                                            min={1}
                                            max={50}
                                            value={editBookCount}
                                            onChange={(e) => setEditBookCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                            className="w-full bg-white border border-blue-300 rounded px-2 py-1 text-xs font-mono font-bold text-blue-800"
                                          />
                                        </div>
                                      </div>
                                      <div className="flex items-center justify-end gap-1.5 pt-1">
                                        <button
                                          type="button"
                                          disabled={isMutatingInbound}
                                          onClick={() => setEditingBookKey(null)}
                                          className="px-2.5 py-1 bg-white border border-slate-300 text-slate-700 rounded text-[11px] font-bold cursor-pointer disabled:opacity-50"
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isMutatingInbound}
                                          onClick={() => handleSaveEditScannedBook(item.productId, b.bookSerial)}
                                          className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                        >
                                          <Check className="w-3 h-3" />
                                          <span>{isMutatingInbound ? '同步雲端中...' : '儲存並同步在庫狀態'}</span>
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="text-[11px] text-slate-600 font-mono">
                                        <div>起號 (第 1 張): <strong className="text-blue-600">{b.startTicket}</strong></div>
                                        <div>迄號 (末張): <strong className="text-slate-800">{b.endTicket}</strong></div>
                                      </div>

                                      <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[10px] text-slate-500">
                                        <span>驗收員: {b.scannedBy || currentUser?.name || '門市人員'}</span>
                                        {b.ticketBarcodes && b.ticketBarcodes.length > 0 && (
                                          <button
                                            onClick={() => setExpandedSerial(isExpanded ? null : `${item.productId}-${b.bookSerial}`)}
                                            className="text-blue-600 hover:text-blue-800 font-bold flex items-center gap-0.5 cursor-pointer"
                                          >
                                            <span>{isExpanded ? '收合張號清單' : `展開全本 ${b.ticketCount} 張號`}</span>
                                            {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                                          </button>
                                        )}
                                      </div>

                                      {isExpanded && b.ticketBarcodes && (
                                        <div className="mt-2 p-2 bg-slate-50 border border-slate-200 rounded text-[10px] font-mono max-h-36 overflow-y-auto space-y-1">
                                          <div className="text-slate-500 font-sans font-bold">全本展開條碼明細：</div>
                                          <div className="grid grid-cols-2 gap-1">
                                            {b.ticketBarcodes.map((tCode, tIdx) => (
                                              <div key={tIdx} className="flex items-center gap-1 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                                                <span className="text-slate-400">#{tIdx + 1}</span>
                                                <span className="text-slate-700">{tCode}</span>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            </div>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-6 shadow-2xs">
              
              {/* Hub Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 bg-blue-100 text-blue-800 rounded font-bold text-xs">
                      {STORE_LABELS[activeTargetStore].name} 條碼驗收入庫中樞
                    </span>
                    <h3 className="font-bold text-slate-900 text-sm">請選擇進貨方式或建立採購單</h3>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    系統支援「整批進貨（掃第一張算張數）」與「散裝單張進貨（含 $300 元彩券選項）」，並提供進貨前後修改與沖正機制。
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleCreateSamplePO()}
                    className="px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center gap-1.5 cursor-pointer active:scale-95"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>⚡ 一鍵生成採購進貨單</span>
                  </button>
                </div>
              </div>

              {/* Two Primary Inbound Modes Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                
                {/* Mode 1: Batch Inbound */}
                <div className="p-5 rounded-2xl border-2 border-blue-200 bg-gradient-to-b from-blue-50/60 to-white hover:border-blue-400 transition space-y-3.5 flex flex-col justify-between shadow-2xs">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="p-2.5 bg-blue-600 text-white rounded-xl shadow-xs">
                        <Package className="w-5 h-5" />
                      </div>
                      <span className="px-2 py-0.5 bg-blue-100 text-blue-800 font-bold rounded text-[10px]">
                        整本 / 多本批次 (支援修改)
                      </span>
                    </div>

                    <h4 className="font-bold text-slate-900 text-sm">📦 門市一本 / 整批進貨工作台</h4>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      針對整本、整箱彩券進貨，只需掃描第一張條碼（如 001 或 024），系統依台彩官方每本 19/25/50/100 張規則自動計算後續張數，支援待入庫暫存修改與已入庫沖正。
                    </p>

                    <div className="space-y-1 pt-1 text-[11px] text-slate-500 font-mono">
                      <div>✓ 2,000元面額：掃 001/024 自動判定 19 張</div>
                      <div>✓ 1,000元面額：掃 001 自動判定 25 張</div>
                      <div>✓ 500元面額：掃 001 自動判定 50 張</div>
                      <div>✓ 300/200/100元面額：掃 001 自動判定 100 張</div>
                    </div>
                  </div>

                  <button
                    onClick={() => setIsBatchModalOpen(true)}
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center justify-center gap-2 cursor-pointer active:scale-98"
                  >
                    <Package className="w-4 h-4" />
                    <span>開啟整批進貨工作台</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Mode 2: Loose Tickets Inbound */}
                <div className="p-5 rounded-2xl border-2 border-purple-200 bg-gradient-to-b from-purple-50/60 to-white hover:border-purple-400 transition space-y-3.5 flex flex-col justify-between shadow-2xs">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="p-2.5 bg-purple-600 text-white rounded-xl shadow-xs">
                        <Ticket className="w-5 h-5" />
                      </div>
                      <span className="px-2 py-0.5 bg-purple-100 text-purple-800 font-bold rounded text-[10px]">
                        散票逐張入庫 (含$300與修改)
                      </span>
                    </div>

                    <h4 className="font-bold text-slate-900 text-sm">🎟️ 散裝一張一張進貨工作台</h4>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      針對開拆散包、零散彩券（含 $2,000 / $1,000 / $500 / $300 / $200 / $100 全系列），一張一張刷入單張條碼，支援入庫前與入庫後修改面額、張數或條碼。
                    </p>

                    <div className="space-y-1 pt-1 text-[11px] text-slate-500 font-mono">
                      <div>✓ 完整內建 $300 元無敵拉霸機散張進貨選項</div>
                      <div>✓ 支援條碼槍連續刷入与待入庫逐筆修改</div>
                      <div>✓ 支援已入庫散裝紀錄修改品項面額與沖正</div>
                      <div>✓ 完整寫入進銷存門市與總店流水帳</div>
                    </div>
                  </div>

                  <button
                    onClick={() => setIsLooseModalOpen(true)}
                    className="w-full py-2.5 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-xs font-bold transition shadow-xs flex items-center justify-center gap-2 cursor-pointer active:scale-98"
                  >
                    <Ticket className="w-4 h-4" />
                    <span>開啟散裝一張一張進貨工作台</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>

              </div>

              {/* Quick PO Setup Card */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-white rounded-lg border border-slate-200 text-blue-600">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-slate-800">想要依台彩採購進貨單進行整批逐本驗收？</div>
                    <div className="text-slate-500 text-[11px]">可一鍵生成當季熱銷刮刮樂示範採購單（含 $300 元等全系列面額），或點擊上方「建立採購進貨單」自訂訂單明細。</div>
                  </div>
                </div>

                <button
                  onClick={() => handleCreateSamplePO()}
                  className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-xl font-bold transition shadow-2xs cursor-pointer shrink-0"
                >
                  ⚡ 一鍵產生示範採購單
                </button>
              </div>

            </div>
          )}

          {/* Loose Stock-In Records & Modification Panel on Main Page */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xs p-4 space-y-3 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-purple-100 text-purple-700 rounded-lg">
                  <History className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="font-bold text-slate-900">
                    🎟️ 散裝進貨已入庫紀錄與修改中心 ({looseTransactions.length} 筆)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    若散裝進貨時選錯彩券面額（如 $300 元誤選為 $200 元）、刷錯條碼或張數，可在此直接點擊「修改」或「沖正」，系統自動平帳散張庫存
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                <input
                  type="text"
                  value={looseSearchQuery}
                  onChange={(e) => setLooseSearchQuery(e.target.value)}
                  placeholder="搜尋條碼 / 期別 / 彩券名稱 / 單號..."
                  className="px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs text-slate-800 font-mono w-56 focus:outline-none focus:border-purple-500"
                />
                <button
                  type="button"
                  onClick={() => setIsLooseModalOpen(true)}
                  className="px-3 py-1.5 bg-purple-600 hover:bg-purple-500 text-white rounded-lg font-bold text-xs flex items-center gap-1 cursor-pointer"
                >
                  <Ticket className="w-3.5 h-3.5" />
                  <span>+ 新增散裝進貨</span>
                </button>
              </div>
            </div>

            {looseTransactions.length > 0 ? (
              <>
                <div className="border border-slate-200 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2 px-3 font-semibold">單號 / 時間</th>
                        <th className="py-2 px-3 font-semibold">入庫門市</th>
                        <th className="py-2 px-3 font-semibold">彩券品項 (面額)</th>
                        <th className="py-2 px-3 font-semibold">單張條碼</th>
                        <th className="py-2 px-3 font-semibold text-center">入庫張數</th>
                        <th className="py-2 px-3 font-semibold text-center">防錯修改 / 沖正</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {looseTransactions.slice(0, looseDisplayLimit).map(tx => {
                        const isEditingTx = editingLooseTxId === tx.id;
                        return (
                          <tr key={tx.id} className={isEditingTx ? 'bg-purple-50/80' : 'hover:bg-slate-50'}>
                            <td className="py-2 px-3 font-mono text-[10px]">
                              <div className="font-bold text-slate-800">{tx.docNo}</div>
                              <div className="text-slate-400">{toTaipeiDateTime(tx.timestamp)}</div>
                            </td>
                            <td className="py-2 px-3">
                              {isEditingTx && isAdmin ? (
                                <select
                                  value={editLooseStoreId}
                                  onChange={(e) => setEditLooseStoreId(e.target.value as StoreId)}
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
                            <td className="py-2 px-3">
                              {isEditingTx ? (
                                <select
                                  value={editLooseProductId}
                                  onChange={(e) => setEditLooseProductId(e.target.value)}
                                  className="w-full bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-bold"
                                >
                                  {orderedProducts.map(p => (
                                    <option key={p.id} value={p.id}>
                                      【${p.denomination}元】[{p.gameNo}] {p.name}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <div>
                                  <span className="px-1.5 py-0.5 bg-purple-100 text-purple-800 rounded font-mono font-bold text-[10px] mr-1">
                                    ${tx.denomination}
                                  </span>
                                  <strong className="text-slate-900">{tx.productName}</strong>
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px]">
                              {isEditingTx ? (
                                <input
                                  type="text"
                                  value={editLooseBarcode}
                                  onChange={(e) => setEditLooseBarcode(e.target.value)}
                                  className="w-28 bg-white border border-purple-300 rounded px-1.5 py-1 text-[11px] font-mono"
                                />
                              ) : (
                                tx.barcode
                              )}
                            </td>
                            <td className="py-2 px-3 text-center font-mono font-bold text-purple-700">
                              {isEditingTx ? (
                                <input
                                  type="number"
                                  min={1}
                                  max={500}
                                  value={editLooseQty}
                                  onChange={(e) => setEditLooseQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                                  className="w-16 bg-white border border-purple-300 rounded px-1.5 py-1 text-center text-[11px] font-mono"
                                />
                              ) : (
                                `+${tx.qtyChangeTickets} 張`
                              )}
                            </td>
                            <td className="py-2 px-3 text-center">
                              {isEditingTx ? (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isMutatingInbound}
                                    onClick={() => handleSaveEditLooseTx(tx.id)}
                                    className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-50"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>{isMutatingInbound ? '同步中...' : '確認修改'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isMutatingInbound}
                                    onClick={() => setEditingLooseTxId(null)}
                                    className="px-1.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded text-[10px] cursor-pointer disabled:opacity-50"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isMutatingInbound}
                                    onClick={() => handleStartEditLooseTx(tx)}
                                    className="px-2 py-1 text-blue-600 hover:bg-blue-50 border border-blue-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-50"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                    <span>修改</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isMutatingInbound}
                                    onClick={() => handleRevertLooseTx(tx.id)}
                                    className="px-2 py-1 text-rose-600 hover:bg-rose-50 border border-rose-200 rounded text-[10px] font-bold flex items-center gap-0.5 cursor-pointer disabled:opacity-50"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    <span>沖正</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {looseTransactions.length > looseDisplayLimit && (
                  <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500">
                    <span>
                      目前顯示前 {looseDisplayLimit} 筆（共 {looseTransactions.length} 筆）
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setLooseDisplayLimit(prev => prev + 100)}
                        className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold cursor-pointer"
                      >
                        載入更多 (+100 筆)
                      </button>
                      <button
                        type="button"
                        onClick={() => setLooseDisplayLimit(looseTransactions.length)}
                        className="px-2.5 py-1 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded-lg font-bold cursor-pointer"
                      >
                        顯示全部 ({looseTransactions.length} 筆)
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="p-6 text-center text-slate-400 bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
                {looseSearchQuery.trim()
                  ? `找不到符合「${looseSearchQuery}」的散裝進貨紀錄`
                  : '目前尚無散裝單張進貨紀錄，可點擊右上角「散裝單張進貨」刷入 $300 元等各面額零散彩券。'}
              </div>
            )}
          </div>

        </div>

      </div>

      {/* Modal: Create PO */}
      {isCreatingPO && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 w-full max-w-lg shadow-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900">建立台彩批售採購進貨單</h3>
              <button onClick={() => setIsCreatingPO(false)} className="text-slate-400 hover:text-slate-700">
                ✕
              </button>
            </div>

            <div className="p-4 space-y-4 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">進貨入庫目標門市</label>
                {isAdmin ? (
                  <select
                    value={newPOTargetStore}
                    onChange={(e) => setNewPOTargetStore(e.target.value as StoreId)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs font-bold text-slate-900"
                  >
                    <option value="HQ">總店總庫 (HQ)</option>
                    <option value="BRANCH_C">彰化店 (ma-ch)</option>
                    <option value="BRANCH_A">朝富店 (ma-c1)</option>
                    <option value="BRANCH_B">溪南店 (ma-w)</option>
                  </select>
                ) : (
                  <div className="px-3 py-2 bg-slate-100 border border-slate-200 rounded font-bold text-slate-800">
                    {STORE_LABELS[userStoreId].name} (門市專屬自主進貨)
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-slate-700 font-bold">採購刮刮樂品項與面額 (含 $300 元選項)</label>
                  <button
                    type="button"
                    onClick={() => setNewPOItems([...newPOItems, { productId: products[0]?.id || '', orderBooks: 5 }])}
                    className="text-[11px] text-blue-600 hover:underline font-bold"
                  >
                    + 新增品項
                  </button>
                </div>
                {newPOItems.map((item, idx) => (
                  <div key={idx} className="flex gap-2 mb-2">
                    <select
                      value={item.productId}
                      onChange={(e) => {
                        const copy = [...newPOItems];
                        copy[idx].productId = e.target.value;
                        setNewPOItems(copy);
                      }}
                      className="flex-1 bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                    >
                      {products.map(p => (
                        <option key={p.id} value={p.id}>
                          【${p.denomination}元】{p.name} (每本 ${p.bookPrice.toLocaleString()})
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        value={item.orderBooks}
                        onChange={(e) => {
                          const copy = [...newPOItems];
                          copy[idx].orderBooks = Number(e.target.value);
                          setNewPOItems(copy);
                        }}
                        className="w-16 bg-white border border-slate-300 rounded px-2 py-1.5 text-center font-bold text-xs"
                      />
                      <span className="text-slate-500">本</span>
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">備註說明</label>
                <input
                  type="text"
                  value={newPONotes}
                  onChange={(e) => setNewPONotes(e.target.value)}
                  placeholder="例：門市自主補貨、熱門款加訂..."
                  className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="p-3.5 border-t border-slate-200 bg-slate-50 flex justify-end gap-2 text-xs">
              <button
                onClick={() => setIsCreatingPO(false)}
                className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded font-medium"
              >
                取消
              </button>
              <button
                onClick={handleCreatePO}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded font-bold shadow-xs"
              >
                確認送出採購單
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edit Existing PO / Whole-Book Stock-In Correction */}
      {isEditingPO && selectedPO && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-4 border-b border-slate-200 bg-blue-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-blue-200" />
                <h3 className="font-bold text-sm">
                  修改採購進貨單與實收本數 [{selectedPO.poNumber}]
                </h3>
              </div>
              <button onClick={() => setIsEditingPO(false)} className="text-white/80 hover:text-white cursor-pointer">
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-blue-900 text-[11px]">
                💡 在此修改採購單的「入庫門市」、「彩券面額品項（含 $300 元選項）」、「採購本數」或「已驗收實收本數」後，系統會自動依差額平帳對應門市的整本庫存並留存稽核紀錄。
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-bold mb-1">進貨入庫門市</label>
                  {isAdmin ? (
                    <select
                      value={editPOTargetStore}
                      onChange={(e) => setEditPOTargetStore(e.target.value as StoreId)}
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-900"
                    >
                      <option value="HQ">總店總庫 (HQ)</option>
                      <option value="BRANCH_C">彰化店 (ma-ch)</option>
                      <option value="BRANCH_A">朝富店 (ma-c1)</option>
                      <option value="BRANCH_B">溪南店 (ma-w)</option>
                    </select>
                  ) : (
                    <div className="px-3 py-1.5 bg-slate-100 border border-slate-200 rounded-lg font-bold text-slate-800">
                      {STORE_LABELS[userStoreId].name}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">備註說明</label>
                  <input
                    type="text"
                    value={editPONotes}
                    onChange={(e) => setEditPONotes(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-800">採購與驗收彩券品項明細：</label>
                  <button
                    type="button"
                    onClick={() =>
                      setEditPOItems([
                        ...editPOItems,
                        { productId: products[0]?.id || '', orderBooks: 5, receivedBooks: 0 }
                      ])
                    }
                    className="text-[11px] text-blue-600 hover:underline font-bold cursor-pointer"
                  >
                    + 新增品項
                  </button>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2 px-3">彩券品項 (面額)</th>
                        <th className="py-2 px-3 text-center">採購本數</th>
                        <th className="py-2 px-3 text-center">已驗收實收本數</th>
                        <th className="py-2 px-3 text-center">移除</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {editPOItems.map((it, idx) => (
                        <tr key={idx}>
                          <td className="py-2 px-3">
                            <select
                              value={it.productId}
                              onChange={(e) => {
                                const copy = [...editPOItems];
                                copy[idx].productId = e.target.value;
                                setEditPOItems(copy);
                              }}
                              className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-xs font-bold"
                            >
                              {products.map(p => (
                                <option key={p.id} value={p.id}>
                                  【${p.denomination}元】[{p.gameNo}] {p.name} (每本{p.ticketsPerBook}張)
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 px-3 text-center">
                            <input
                              type="number"
                              min={1}
                              max={500}
                              value={it.orderBooks}
                              onChange={(e) => {
                                const copy = [...editPOItems];
                                copy[idx].orderBooks = Math.max(1, parseInt(e.target.value, 10) || 1);
                                setEditPOItems(copy);
                              }}
                              className="w-16 bg-white border border-slate-300 rounded px-2 py-1 text-center font-mono font-bold"
                            />
                          </td>
                          <td className="py-2 px-3 text-center">
                            <input
                              type="number"
                              min={0}
                              max={500}
                              value={it.receivedBooks}
                              onChange={(e) => {
                                const copy = [...editPOItems];
                                const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                copy[idx].receivedBooks = val;
                                if (val > copy[idx].orderBooks) {
                                  copy[idx].orderBooks = val;
                                }
                                setEditPOItems(copy);
                              }}
                              className="w-16 bg-blue-50 border border-blue-300 rounded px-2 py-1 text-center font-mono font-bold text-blue-700"
                            />
                          </td>
                          <td className="py-2 px-3 text-center">
                            {editPOItems.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setEditPOItems(editPOItems.filter((_, i) => i !== idx))}
                                className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setIsEditingPO(false)}
                className="px-4 py-2 bg-white border border-slate-300 text-slate-700 rounded-xl font-bold cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSaveEditPO}
                className="px-5 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-bold shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>儲存修改並自動平帳庫存</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Camera Barcode Scanner Modal for PO Receiving */}
      <CameraScannerModal
        isOpen={isCameraModalOpen}
        onClose={() => setIsCameraModalOpen(false)}
        onScanSuccess={(code) => handleScanReceiving(code)}
        title="採購進貨相機鏡頭驗收"
        subtitle={`將彩券整本條碼置於鏡頭方框內，將自動驗收入庫至【${STORE_LABELS[activeTargetStore].name}】`}
        defaultAction="PURCHASE"
        products={products}
      />

      {/* Batch Inbound Modal */}
      <BatchInboundModal
        isOpen={isBatchModalOpen}
        onClose={() => setIsBatchModalOpen(false)}
        products={products}
        purchaseOrders={purchaseOrders}
        currentUser={currentUser}
        defaultStoreId={activeTargetStore}
        onSuccess={() => {
          onRefresh();
        }}
      />

      {/* Loose Inbound Modal */}
      <LooseInboundModal
        isOpen={isLooseModalOpen}
        onClose={() => setIsLooseModalOpen(false)}
        products={products}
        purchaseOrders={purchaseOrders}
        currentUser={currentUser}
        defaultStoreId={activeTargetStore}
        onSuccess={() => {
          loadLooseTransactions();
          onRefresh();
        }}
      />

    </div>
  );
};
