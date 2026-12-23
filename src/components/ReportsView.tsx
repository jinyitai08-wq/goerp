import { isFormalInbound } from '../utils/scratchData';
import { toTaipeiDateTime, taipeiIso, toTaipeiDate, formatTaipeiDateTime } from '../utils/taipeiTime';
import React, { useState, useMemo, useEffect } from 'react';
import { 
  BarChart3, 
  Calendar, 
  Download, 
  Printer, 
  FileText, 
  TrendingUp, 
  DollarSign, 
  Ticket, 
  Store as StoreIcon, 
  Filter, 
  ChevronRight, 
  Search, 
  Receipt,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
  Sparkles,
  CheckCircle2,
  FileSpreadsheet,
  FileType,
  SlidersHorizontal,
  Share2,
  Scale,
  RefreshCw,
  Plus,
  AlertTriangle,
  CheckCircle,
  Clock,
  ArrowRightLeft,
  PackagePlus,
  PackageMinus,
  Boxes,
  Eye,
  X,
  Info,
  Lock,
  Barcode,
  Ban
} from 'lucide-react';
import { 
  ScratchSale, 
  ScratchProduct, 
  Store, 
  StoreId, 
  UserAccount,
  InventoryTransaction,
  StockAdjustment,
  StockAdjustmentItem,
  TicketDenomination,
  StocktakeRangeCheckResult
} from '../types';
import { STORES } from '../utils/scratchData';
import { api, buildFullHistoryCsv, KNOWN_DUPLICATE_INBOUND_TX_IDS, KNOWN_DUPLICATE_INBOUND_DOC_NOS } from '../services/api';
import { ReportExportModal } from './ReportExportModal';
import { soundManager } from '../utils/audio';
import { canUserViewCostAndProfit, isClerkRoleAccount } from '../services/permissions';
import { normalizeImeBarcodeInput } from '../utils/webSerial';
import { StocktakeAuditToolPanel } from './StocktakeAuditToolPanel';

export type ReportsSubTab = 'summary' | 'ledger' | 'transactions' | 'adjustments' | 'receipts';

interface ReportsViewProps {
  sales: ScratchSale[];
  products: ScratchProduct[];
  stores: Store[];
  currentUser?: UserAccount;
  initialSubTab?: ReportsSubTab;
  onOpenInvoiceModal?: (sale: ScratchSale) => void;
  onRefreshData?: () => Promise<void> | void;
}

export type PeriodDimension = 'day' | 'week' | 'month' | 'year';

/** 日期字串 (YYYY-MM-DD) 加減天數 */
const shiftDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** 該日期所屬週的星期一 */
const mondayOf = (day: string): string => shiftDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

export interface AggregatedProductMovementStats {
  purchaseBooksIn: number;
  salesBooksOut: number;
  salesLooseOut: number;
  netTransferBooks: number;
  adjBooksDiff: number;
  adjTicketsDiff: number;
}

/**
 * 單次掃描彙總進銷存異動明細 (O(N + P))：
 * 1. 先按期間、店別及重複入庫排除規則篩選一次
 * 2. 依 productId 與 gameNo 對照並累加，保留「任一鍵匹配即計入」語意，且同一商品兩鍵同時命中時絕不重複計算兩次
 */
export function aggregateProductStockMovementsSinglePass(params: {
  products: ScratchProduct[];
  inventoryTransactions: InventoryTransaction[];
  selectedStore: StoreId | 'ALL';
  isDateInSelectedPeriod: (timestamp: string) => boolean;
  duplicateTxIds?: ReadonlySet<string>;
  duplicateDocNos?: ReadonlySet<string>;
  formalInboundCheck?: (storeId: StoreId, timestamp: string) => boolean;
}): AggregatedProductMovementStats[] {
  const {
    products,
    inventoryTransactions,
    selectedStore,
    isDateInSelectedPeriod,
    duplicateTxIds = KNOWN_DUPLICATE_INBOUND_TX_IDS,
    duplicateDocNos = KNOWN_DUPLICATE_INBOUND_DOC_NOS,
    formalInboundCheck = isFormalInbound
  } = params;

  const byProductId = new Map<string, number[]>();
  const byGameNo = new Map<string, number[]>();
  const rawBuckets = products.map(() => ({
    purchaseBooksIn: 0,
    saleBooksRaw: 0,
    saleTicketsRaw: 0,
    transferInBooks: 0,
    transferOutRaw: 0,
    adjBooksDiff: 0,
    adjTicketsDiff: 0
  }));

  for (let idx = 0; idx < products.length; idx++) {
    const prod = products[idx];
    if (!prod) continue;
    if (prod.id) {
      const list = byProductId.get(prod.id);
      if (list) list.push(idx);
      else byProductId.set(prod.id, [idx]);
    }
    if (prod.gameNo) {
      const list = byGameNo.get(prod.gameNo);
      if (list) list.push(idx);
      else byGameNo.set(prod.gameNo, [idx]);
    }
  }

  const applyTxToBucket = (bucketIdx: number, tx: InventoryTransaction, formalPurchaseOk: boolean) => {
    const b = rawBuckets[bucketIdx];
    const dBooks = Number(tx.qtyChangeBooks || 0);
    const dTickets = Number(tx.qtyChangeTickets || 0);
    switch (tx.type) {
      case 'PURCHASE_IN':
        if (formalPurchaseOk) b.purchaseBooksIn += dBooks;
        break;
      case 'SALE_OUT':
        b.saleBooksRaw += dBooks;
        b.saleTicketsRaw += dTickets;
        break;
      case 'TRANSFER_IN':
        b.transferInBooks += dBooks;
        break;
      case 'TRANSFER_OUT':
        b.transferOutRaw += dBooks;
        break;
      case 'STOCKTAKE_ADJ':
        b.adjBooksDiff += dBooks;
        b.adjTicketsDiff += dTickets;
        break;
      default:
        break;
    }
  };

  for (let i = 0; i < inventoryTransactions.length; i++) {
    const tx = inventoryTransactions[i];
    if (!tx) continue;
    if (duplicateTxIds.has(String(tx.id || ''))) continue;
    if (tx.docNo && duplicateDocNos.has(String(tx.docNo))) continue;
    if (selectedStore !== 'ALL' && tx.storeId !== selectedStore) continue;
    if (!isDateInSelectedPeriod(tx.timestamp)) continue;

    const idMatches = tx.productId ? byProductId.get(tx.productId) : undefined;
    const gameMatches = tx.gameNo ? byGameNo.get(tx.gameNo) : undefined;
    if (!idMatches && !gameMatches) continue;

    const formalPurchaseOk =
      tx.type === 'PURCHASE_IN' ? formalInboundCheck(tx.storeId, tx.timestamp) : false;

    if (idMatches && !gameMatches) {
      for (let k = 0; k < idMatches.length; k++) {
        applyTxToBucket(idMatches[k], tx, formalPurchaseOk);
      }
    } else if (!idMatches && gameMatches) {
      for (let k = 0; k < gameMatches.length; k++) {
        applyTxToBucket(gameMatches[k], tx, formalPurchaseOk);
      }
    } else if (idMatches && gameMatches) {
      if (idMatches.length === 1 && gameMatches.length === 1) {
        applyTxToBucket(idMatches[0], tx, formalPurchaseOk);
        if (gameMatches[0] !== idMatches[0]) {
          applyTxToBucket(gameMatches[0], tx, formalPurchaseOk);
        }
      } else {
        const seen = new Set<number>();
        for (let k = 0; k < idMatches.length; k++) {
          const idx = idMatches[k];
          if (!seen.has(idx)) {
            seen.add(idx);
            applyTxToBucket(idx, tx, formalPurchaseOk);
          }
        }
        for (let k = 0; k < gameMatches.length; k++) {
          const idx = gameMatches[k];
          if (!seen.has(idx)) {
            seen.add(idx);
            applyTxToBucket(idx, tx, formalPurchaseOk);
          }
        }
      }
    }
  }

  return rawBuckets.map(b => ({
    purchaseBooksIn: b.purchaseBooksIn,
    salesBooksOut: Math.abs(b.saleBooksRaw),
    salesLooseOut: Math.abs(b.saleTicketsRaw),
    netTransferBooks: b.transferInBooks - Math.abs(b.transferOutRaw),
    adjBooksDiff: b.adjBooksDiff,
    adjTicketsDiff: b.adjTicketsDiff
  }));
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  sales,
  products,
  stores,
  currentUser,
  initialSubTab = 'summary',
  onOpenInvoiceModal,
  onRefreshData
}) => {
  // Check Admin vs Branch Manager vs Clerk permissions
  const isHqAdmin = currentUser?.role === 'admin' || currentUser?.role === 'hq_admin';
  const canSeeProfit = canUserViewCostAndProfit(currentUser);
  const isClerkOnly = isClerkRoleAccount(currentUser);
  const isBranchOrNonAdmin = !isHqAdmin;
  const userAssignedStore: StoreId = currentUser?.storeId || 'BRANCH_A';

  // Dimension & Filter States
  const [dimension, setDimension] = useState<PeriodDimension>('day');
  const [selectedStore, setSelectedStore] = useState<StoreId | 'ALL'>(isHqAdmin ? 'ALL' : userAssignedStore);
  const [selectedDate, setSelectedDate] = useState<string>(() => taipeiIso().slice(0, 10));
  const [selectedWeek, setSelectedWeek] = useState<string>(() => mondayOf(taipeiIso().slice(0, 10))); // 以該週星期一的日期代表一週
  const [selectedMonth, setSelectedMonth] = useState<string>(() => taipeiIso().slice(0, 7));
  const [selectedYear, setSelectedYear] = useState<string>(() => taipeiIso().slice(0, 4));
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedDenom, setSelectedDenom] = useState<number | 'ALL'>('ALL');

  // Enforce store locking if branch or non-admin user
  useEffect(() => {
    if (isBranchOrNonAdmin) {
      setSelectedStore(userAssignedStore);
    }
  }, [isBranchOrNonAdmin, userAssignedStore]);
  
  // Tab selector:
  // summary: 📊 銷售統計與商品規格
  // ledger: 📦 進銷存庫存結存總表 (核心計算公式)
  // transactions: 📜 單據異動日誌 (進出貨/調撥/盤差流水帳)
  // adjustments: ⚖️ 盤點與盤差調整單
  // receipts: 🧾 門市發票與收據對帳
  const [activeTab, setActiveTab] = useState<ReportsSubTab>(initialSubTab);

  useEffect(() => {
    if (initialSubTab) {
      setActiveTab(initialSubTab);
    }
  }, [initialSubTab]);
  
  // Transactions & Adjustments from backend
  const [inventoryTransactions, setInventoryTransactions] = useState<InventoryTransaction[]>([]);
  const [stockAdjustments, setStockAdjustments] = useState<StockAdjustment[]>([]);
  const [txTypeFilter, setTxTypeFilter] = useState<string>('ALL');
  const [txDisplayLimit, setTxDisplayLimit] = useState<number>(50);

  // Modal states
  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [isNewAdjModalOpen, setIsNewAdjModalOpen] = useState<boolean>(false);
  // ERP 核心公式橫幅（依使用者需求預設收合隱藏，讓畫面更友善簡潔）
  const [showFormulaBanner, setShowFormulaBanner] = useState<boolean>(false);

  // New Adjustment & Ticket Range Auto-Check Form State
  const [adjStore, setAdjStore] = useState<StoreId>(currentUser?.storeId || 'BRANCH_A');
  const [adjProductId, setAdjProductId] = useState<string>(products[0]?.id || '');
  const [adjReason, setAdjReason] = useState<StockAdjustment['reason']>('STOCKTAKE_VARIANCE');
  const [adjReasonNote, setAdjReasonNote] = useState<string>('例行盤點庫存比對差異');
  const [adjActualBooks, setAdjActualBooks] = useState<number>(10);
  const [adjActualTickets, setAdjActualTickets] = useState<number>(0);
  const [adjSubmitting, setAdjSubmitting] = useState<boolean>(false);
  const [rangeScanStart, setRangeScanStart] = useState<string>('');
  const [rangeScanEnd, setRangeScanEnd] = useState<string>('');
  const [rangeCheckResult, setRangeCheckResult] = useState<StocktakeRangeCheckResult | null>(null);
  const [isCheckingRange, setIsCheckingRange] = useState<boolean>(false);
  const [adjAdminPassword, setAdjAdminPassword] = useState<string>('');
  const [adjFormError, setAdjFormError] = useState<string | null>(null);

  // Load backend ledger transactions & adjustments
  const loadLedgerData = async () => {
    const txs = await api.getInventoryTransactions();
    const adjs = await api.getStockAdjustments();
    setInventoryTransactions(txs);
    setStockAdjustments(adjs);
  };

  useEffect(() => {
    loadLedgerData();
  }, []);

  // Helper to check if a date string falls inside the chosen period
  const isDateInSelectedPeriod = (dateStr: string) => {
    if (!dateStr) return false;
    const cleanDate = toTaipeiDate(dateStr);
    if (dimension === 'day') {
      return cleanDate === selectedDate;
    } else if (dimension === 'week') {
      return cleanDate >= selectedWeek && cleanDate <= shiftDays(selectedWeek, 6);
    } else if (dimension === 'month') {
      return cleanDate.startsWith(selectedMonth);
    } else if (dimension === 'year') {
      return cleanDate.startsWith(selectedYear);
    }
    return true;
  };

  // Filter sales based on period dimension and store
  const filteredSales = useMemo(() => {
    return sales.filter(sale => {
      // Store filter
      if (selectedStore !== 'ALL' && sale.storeId !== selectedStore) return false;
      // Period filter
      return isDateInSelectedPeriod(sale.saleDate);
    });
  }, [sales, dimension, selectedStore, selectedDate, selectedWeek, selectedMonth, selectedYear]);

  // Aggregate itemized sales
  const itemizedRecords = useMemo(() => {
    const records: Array<{
      saleId: string;
      saleNo: string;
      saleDate: string;
      storeId: StoreId;
      cashier: string;
      paymentMethod: string;
      invoiceNumber?: string;
      productId: string;
      gameNo: string;
      productName: string;
      denomination: TicketDenomination;
      saleType: 'whole_book' | 'single_ticket' | 'general_item';
      qty: number;
      unitPrice: number;
      totalAmount: number;
      commissionProfit: number;
      costAmount: number;
      bookSerial?: string;
    }> = [];

    filteredSales.forEach(sale => {
      if (sale.status === 'voided') return;
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        if (selectedDenom !== 'ALL' && item.denomination !== selectedDenom) return;
        if (searchTerm) {
          const match = 
            (item?.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
            (item?.gameNo || '').includes(searchTerm) ||
            (item?.barcode || '').includes(searchTerm) ||
            (sale.saleNo || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
            (sale.invoiceNumber && sale.invoiceNumber.toLowerCase().includes(searchTerm.toLowerCase()));
          if (!match) return;
        }

        const matchedProd = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
        const rate = typeof matchedProd?.commissionRate === 'number' ? matchedProd.commissionRate : 0.10;
        const comm = (item.saleType === 'general_item' || item.category === 'general_merchandise')
          ? 0
          : Math.round(item.totalAmount * rate);
        const cost = item.totalAmount - comm;
        records.push({
          saleId: sale.id,
          saleNo: sale.saleNo,
          saleDate: sale.saleDate,
          storeId: sale.storeId,
          cashier: sale.cashier,
          paymentMethod: sale.paymentMethod,
          invoiceNumber: sale.invoiceNumber,
          productId: item.productId,
          gameNo: item.gameNo,
          productName: item.name,
          denomination: item.denomination,
          saleType: item.saleType,
          qty: item.qty,
          unitPrice: item.unitPrice,
          totalAmount: item.totalAmount,
          commissionProfit: comm,
          costAmount: cost,
          bookSerial: item.bookSerial
        });
      });
    });

    return records;
  }, [filteredSales, selectedDenom, searchTerm, products]);

  // Active (non-voided) sales in the selected period and store
  const filteredActiveSales = useMemo(
    () => filteredSales.filter(sale => sale && sale.status !== 'voided'),
    [filteredSales]
  );
  const useSaleHeaderTotals = selectedDenom === 'ALL' && !searchTerm.trim();

  // 各門市彙總：營收、佔比、毛利與即時庫存（僅總店檢視全體門市時）
  const storeSummary = useMemo(() => {
    if (!isHqAdmin || selectedStore !== 'ALL') return [];
    const total = useSaleHeaderTotals
      ? filteredActiveSales.reduce((sum, s) => sum + Number(s.totalAmount || 0), 0)
      : itemizedRecords.reduce((sum, r) => sum + Number(r.totalAmount || 0), 0);
    return (['HQ', 'BRANCH_C', 'BRANCH_A', 'BRANCH_B'] as StoreId[]).map(id => {
      let revenue = 0;
      let profit = 0;
      if (useSaleHeaderTotals) {
        const stSales = filteredActiveSales.filter(s => s.storeId === id);
        revenue = stSales.reduce((sum, s) => sum + Number(s.totalAmount || 0), 0);
        profit = stSales.reduce((sum, s) => sum + Number(s.totalCommissionProfit ?? s.commissionEarned ?? 0), 0);
      } else {
        const rows = itemizedRecords.filter(r => r.storeId === id);
        revenue = rows.reduce((sum, r) => sum + Number(r.totalAmount || 0), 0);
        profit = rows.reduce((sum, r) => sum + Number(r.commissionProfit || 0), 0);
      }
      const stocks = products.map(p => (id === 'HQ' ? p.stockHQ : id === 'BRANCH_C' ? p.stockBranchC : id === 'BRANCH_A' ? p.stockBranchA : p.stockBranchB));
      return {
        id,
        name: id === 'HQ' ? '總店' : id === 'BRANCH_C' ? '彰化店' : id === 'BRANCH_A' ? '朝富店' : '溪南店',
        revenue,
        profit,
        cost: revenue - profit,
        share: total > 0 ? ((revenue / total) * 100).toFixed(1) : '0.0',
        books: stocks.reduce((sum, s) => sum + Number(s?.books || 0), 0),
        loose: stocks.reduce((sum, s) => sum + Number(s?.looseTickets || 0), 0)
      };
    });
  }, [isHqAdmin, selectedStore, useSaleHeaderTotals, filteredActiveSales, itemizedRecords, products]);

  // 1. Grouped by Product Breakdown (刮刮樂名稱與規格、期別條碼、數量、金額、佣金)
  const productSalesStats = useMemo(() => {
    const map = new Map<string, {
      productId: string;
      gameNo: string;
      barcode: string;
      name: string;
      denomination: TicketDenomination;
      topPrize: string;
      ticketsPerBook: number;
      bookPrice: number;
      wholeBooks: number;
      singleTickets: number;
      totalEquivalentTickets: number;
      totalRevenue: number;
      totalCost: number;
      totalCommission: number;
      txCount: number;
    }>();

    // Initialize map from products master
    products.forEach(p => {
      if (selectedDenom !== 'ALL' && p.denomination !== selectedDenom) return;
      if (searchTerm) {
        const match = 
          (p?.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
          (p?.gameNo || '').includes(searchTerm) ||
          (p?.barcode || '').includes(searchTerm);
        if (!match) return;
      }

      map.set(p.gameNo, {
        productId: p.id,
        gameNo: p.gameNo,
        barcode: p.barcode,
        name: p.name,
        denomination: p.denomination,
        topPrize: p.topPrize,
        ticketsPerBook: p.ticketsPerBook,
        bookPrice: p.bookPrice,
        wholeBooks: 0,
        singleTickets: 0,
        totalEquivalentTickets: 0,
        totalRevenue: 0,
        totalCost: 0,
        totalCommission: 0,
        txCount: 0
      });
    });

    // Populate with itemized sales
    itemizedRecords.forEach(rec => {
      let entry = map.get(rec.gameNo);
      if (!entry) {
        const p = products.find(prod => prod.gameNo === rec.gameNo);
        entry = {
          productId: rec.productId,
          gameNo: rec.gameNo,
          barcode: p?.barcode || `471${rec.gameNo}00000`,
          name: rec.productName,
          denomination: rec.denomination,
          topPrize: p?.topPrize || '獎金依期別公告',
          ticketsPerBook: p?.ticketsPerBook || (rec.denomination === 2000 ? 18 : rec.denomination === 1000 ? 25 : rec.denomination === 500 ? 50 : 100),
          bookPrice: (p?.ticketsPerBook || 100) * rec.denomination,
          wholeBooks: 0,
          singleTickets: 0,
          totalEquivalentTickets: 0,
          totalRevenue: 0,
          totalCost: 0,
          totalCommission: 0,
          txCount: 0
        };
        map.set(rec.gameNo, entry);
      }

      if (rec.saleType === 'whole_book') {
        entry.wholeBooks += rec.qty;
        entry.totalEquivalentTickets += rec.qty * entry.ticketsPerBook;
      } else {
        entry.singleTickets += rec.qty;
        entry.totalEquivalentTickets += rec.qty;
      }
      entry.totalRevenue += rec.totalAmount;
      entry.totalCost += rec.costAmount;
      entry.totalCommission += rec.commissionProfit;
      entry.txCount += 1;
    });

    return Array.from(map.values()).sort((a, b) => b.totalRevenue - a.totalRevenue);
  }, [products, itemizedRecords, selectedDenom, searchTerm]);

  // Total summary metrics
  const totalRevenue = useMemo(
    () =>
      useSaleHeaderTotals
        ? filteredActiveSales.reduce((acc, s) => acc + Number(s.totalAmount || 0), 0)
        : itemizedRecords.reduce((acc, r) => acc + Number(r.totalAmount || 0), 0),
    [useSaleHeaderTotals, filteredActiveSales, itemizedRecords]
  );
  const totalCommission = useMemo(
    () =>
      useSaleHeaderTotals
        ? filteredActiveSales.reduce((acc, s) => acc + Number(s.totalCommissionProfit ?? s.commissionEarned ?? 0), 0)
        : itemizedRecords.reduce((acc, r) => acc + Number(r.commissionProfit || 0), 0),
    [useSaleHeaderTotals, filteredActiveSales, itemizedRecords]
  );
  const totalCost = useMemo(() => totalRevenue - totalCommission, [totalRevenue, totalCommission]);
  const totalBooksSold = useMemo(() => productSalesStats.reduce((acc, p) => acc + p.wholeBooks, 0), [productSalesStats]);
  const totalTicketsSold = useMemo(() => productSalesStats.reduce((acc, p) => acc + p.totalEquivalentTickets, 0), [productSalesStats]);

  // 2. 進銷存結存總表 (Stock Movement Ledger Calculation)
  // 期末庫存 = 期初庫存 + 本期進貨量 - 本期銷售量 ± 本期調撥 ± 盤差調整
  const stockLedgerRows = useMemo(() => {
    const aggregatedMovements = aggregateProductStockMovementsSinglePass({
      products,
      inventoryTransactions,
      selectedStore,
      isDateInSelectedPeriod
    });

    return products.map((prod, idx) => {
      // Current closing stock in selected store (or sum if ALL)
      let closingBooks = 0;
      let closingLoose = 0;
      let safetyStock = prod.safetyStockBooks;

      if (selectedStore === 'ALL') {
        closingBooks = Number(prod.stockHQ?.books || 0) + Number(prod.stockBranchC?.books || 0) + Number(prod.stockBranchA?.books || 0) + Number(prod.stockBranchB?.books || 0);
        closingLoose = Number(prod.stockHQ?.looseTickets || 0) + Number(prod.stockBranchC?.looseTickets || 0) + Number(prod.stockBranchA?.looseTickets || 0) + Number(prod.stockBranchB?.looseTickets || 0);
      } else if (selectedStore === 'HQ') {
        closingBooks = Number(prod.stockHQ?.books || 0);
        closingLoose = Number(prod.stockHQ?.looseTickets || 0);
      } else if (selectedStore === 'BRANCH_C') {
        closingBooks = Number(prod.stockBranchC?.books || 0);
        closingLoose = Number(prod.stockBranchC?.looseTickets || 0);
      } else if (selectedStore === 'BRANCH_A') {
        closingBooks = Number(prod.stockBranchA?.books || 0);
        closingLoose = Number(prod.stockBranchA?.looseTickets || 0);
      } else {
        closingBooks = Number(prod.stockBranchB?.books || 0);
        closingLoose = Number(prod.stockBranchB?.looseTickets || 0);
      }

      const {
        purchaseBooksIn,
        salesBooksOut,
        salesLooseOut,
        netTransferBooks,
        adjBooksDiff,
        adjTicketsDiff
      } = aggregatedMovements[idx];

      // Back-calculate Opening Stock:
      // Opening = Closing - PurchaseIn + SalesOut - NetTransfer - AdjDiff
      let openingBooks = closingBooks - purchaseBooksIn + salesBooksOut - netTransferBooks - adjBooksDiff;
      if (openingBooks < 0) openingBooks = Math.max(0, closingBooks);

      // Status
      let status: 'healthy' | 'warning' | 'critical' = 'healthy';
      if (closingBooks <= 0) {
        status = 'critical';
      } else if (closingBooks <= safetyStock) {
        status = 'warning';
      }

      return {
        product: prod,
        gameNo: prod.gameNo,
        barcode: prod.barcode,
        name: prod.name,
        denomination: prod.denomination,
        topPrize: prod.topPrize,
        ticketsPerBook: prod.ticketsPerBook,
        bookPrice: prod.bookPrice,
        openingBooks,
        purchaseBooksIn,
        netTransferBooks,
        salesBooksOut,
        salesLooseOut,
        adjBooksDiff,
        adjTicketsDiff,
        closingBooks,
        closingLoose,
        safetyStock,
        status
      };
    });
  }, [products, inventoryTransactions, selectedStore, dimension, selectedDate, selectedWeek, selectedMonth, selectedYear]);

  // Filtered transactions for Tab 3
  const filteredTransactions = useMemo(() => {
    return inventoryTransactions.filter(tx => {
      if (selectedStore !== 'ALL' && tx.storeId !== selectedStore) return false;
      if (txTypeFilter !== 'ALL' && tx.type !== txTypeFilter) return false;
      if (!isDateInSelectedPeriod(tx.timestamp)) return false;
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const match = 
          (tx.docNo || '').toLowerCase().includes(q) ||
          (tx.productName || '').toLowerCase().includes(q) ||
          (tx.gameNo || '').includes(q) ||
          (tx.barcode || '').includes(q) ||
          (tx.operator || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [inventoryTransactions, selectedStore, txTypeFilter, searchTerm, dimension, selectedDate, selectedWeek, selectedMonth, selectedYear]);

  const paginatedTransactions = useMemo(() => {
    return filteredTransactions.slice(0, txDisplayLimit);
  }, [filteredTransactions, txDisplayLimit]);

  // Store name resolver
  const getStoreName = (sId: StoreId) => {
    if (sId === 'HQ') return '總店';
    if (sId === 'BRANCH_C') return '彰化店';
    if (sId === 'BRANCH_A') return '朝富店';
    if (sId === 'BRANCH_B') return '溪南店';
    return sId;
  };

  // Export Daily/Weekly/Monthly/Yearly CSV
  const handleExportCSV = () => {
    const periodLabel = dimension === 'day' ? selectedDate : dimension === 'week' ? selectedWeek : dimension === 'month' ? selectedMonth : selectedYear;
    const storeLabel = selectedStore === 'ALL' ? '全體門市' : getStoreName(selectedStore);

    let csvContent = '\uFEFF';
    csvContent += `台灣彩券刮刮樂 ERP 進銷存與銷售報表\n`;
    csvContent += `統計週期: ${dimension === 'day' ? '日統計' : dimension === 'week' ? '週統計' : dimension === 'month' ? '月統計' : '年統計'} (${periodLabel})\n`;
    csvContent += `統計門市: ${storeLabel}\n`;
    csvContent += canSeeProfit
      ? `總銷售額: NT$ ${totalRevenue.toLocaleString()}, 批售總成本: NT$ ${totalCost.toLocaleString()}, 經銷佣金毛利: NT$ ${totalCommission.toLocaleString()}, 銷售本數: ${totalBooksSold} 本\n\n`
      : `總銷售額: NT$ ${totalRevenue.toLocaleString()}, 批售總成本: (權限隱藏), 經銷佣金毛利: (權限隱藏), 銷售本數: ${totalBooksSold} 本\n\n`;

    // 1. Product Sales Summary Section
    csvContent += '【一、商品銷售統計與規格分析】\n';
    csvContent += '期別,條碼(EAN-13),刮刮樂名稱,面額(元),規格(每本張數),頭獎規格,銷售整本數,散張零售數,換算總張數,銷售金額(元),批售成本(元),佣金獲利(元)\n';
    productSalesStats.forEach(p => {
      const line = [
        `="${p.gameNo}"`,
        `="${p.barcode}"`,
        `"${p.name}"`,
        p.denomination,
        p.ticketsPerBook,
        `"${p.topPrize}"`,
        p.wholeBooks,
        p.singleTickets,
        p.totalEquivalentTickets,
        p.totalRevenue,
        canSeeProfit ? p.totalCost : '***',
        canSeeProfit ? p.totalCommission : '***'
      ].join(',');
      csvContent += line + '\n';
    });

    if (storeSummary.length > 0) {
      csvContent += '\n【各門市營運彙總】\n門市,營收(元),營收佔比,批售成本(元),毛利(元),即時庫存(本),即時散張(張)\n';
      storeSummary.forEach(s => {
        csvContent += `${s.name},${s.revenue},${s.share}%,${canSeeProfit ? s.cost : '***'},${canSeeProfit ? s.profit : '***'},${s.books},${s.loose}\n`;
      });
    }

    csvContent += '\n【二、進銷存庫存結存公式總表 (期末 = 期初 + 進貨 - 銷售 ± 調撥 ± 盤差)】\n';
    csvContent += '期別,條碼,刮刮樂名稱,面額,期初庫存(本),本期進貨(+PO),本期調撥(±TR),本期銷售(-SAL),盤差調整(±ADJ),期末結存(本),結存散張,安全水位(本),庫存狀態\n';
    stockLedgerRows.forEach(r => {
      const line = [
        `="${r.gameNo}"`,
        `="${r.barcode}"`,
        `"${r.name}"`,
        r.denomination,
        r.openingBooks,
        r.purchaseBooksIn,
        r.netTransferBooks,
        r.salesBooksOut,
        r.adjBooksDiff,
        r.closingBooks,
        r.closingLoose,
        r.safetyStock,
        r.status === 'healthy' ? '正常充足' : r.status === 'warning' ? '低於安全水位' : '缺貨斷貨'
      ].join(',');
      csvContent += line + '\n';
    });

    // 使用 Blob：data: 網址遇到品名含 # 會被截斷
    const encodedUri = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Lottery_ERP_Report_${dimension}_${periodLabel}_${selectedStore}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    soundManager.playSuccess();
    setExportNotice(`已成功匯出【${dimension === 'day' ? '日' : dimension === 'week' ? '週' : dimension === 'month' ? '月' : '年'}報表】完整 CSV 檔案！`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  const handleExportFullHistory = async () => {
    try {
      const url = URL.createObjectURL(new Blob([await buildFullHistoryCsv()], { type: 'text/csv;charset=utf-8;' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `全店歷史明細_${taipeiIso().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      soundManager.playSuccess();
      setExportNotice('已匯出全店歷史明細 CSV（本機目前已同步的資料）。');
    } catch (err: any) {
      soundManager.playError();
      setExportNotice(err?.message || '匯出失敗，請重試');
    }
    setTimeout(() => setExportNotice(null), 4500);
  };

  // 盤點「區間張號自動檢查」處理器：掃描起訖張號比對系統庫存，不符時列出缺失區間並強制要求管理員簽核密碼
  const handleRunRangeAutoCheck = async (openModalOnMismatch: boolean = false) => {
    const startClean = normalizeImeBarcodeInput(rangeScanStart).trim();
    const endClean = normalizeImeBarcodeInput(rangeScanEnd).trim();
    if (!startClean) {
      soundManager.playError();
      setAdjFormError('請先掃描或輸入盤點「起始張號條碼」（例如 123456-016）！');
      return;
    }

    setIsCheckingRange(true);
    setAdjFormError(null);
    try {
      const checkRes = await api.verifyStocktakeTicketRange({
        storeId: adjStore,
        productId: adjProductId || undefined,
        startBarcode: startClean,
        endBarcode: endClean || undefined,
        boundaryType: endClean ? 'RANGE' : 'FIRST_REMAINING'
      });
      setRangeCheckResult(checkRes);

      if (!checkRes.ok) {
        soundManager.playError();
        setAdjFormError(checkRes.message);
        return;
      }

      if (checkRes.productId) {
        setAdjProductId(checkRes.productId);
        const matchedProd = products.find(p => p.id === checkRes.productId);
        if (matchedProd) {
          const curStock =
            adjStore === 'HQ'
              ? matchedProd.stockHQ
              : adjStore === 'BRANCH_C'
                ? matchedProd.stockBranchC || { books: 0, looseTickets: 0 }
                : adjStore === 'BRANCH_A'
                  ? matchedProd.stockBranchA
                  : matchedProd.stockBranchB;
          setAdjActualBooks(curStock.books);
        }
      }
      setAdjActualTickets(checkRes.scannedRemainingCount);

      if (!checkRes.isMatched) {
        soundManager.playSoldTicketAlarm();
        setAdjReason('STOCKTAKE_VARIANCE');
        setAdjReasonNote(
          `區間盤點異常 [${checkRes.scannedStartCode} ~ ${checkRes.scannedEndCode}] 缺失區間：${checkRes.missingRanges.join('、')}`
        );
        if (openModalOnMismatch) {
          setIsNewAdjModalOpen(true);
        }
      } else {
        soundManager.playSuccess();
      }
    } finally {
      setIsCheckingRange(false);
    }
  };

  // Submit New Stocktake Variance Adjustment (with Mandatory Admin Password Sign-off on Mismatch)
  const handleCreateAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    const prod = products.find(p => p.id === adjProductId);
    if (!prod) return;

    const targetStock = adjStore === 'HQ' ? prod.stockHQ : adjStore === 'BRANCH_C' ? (prod.stockBranchC || { books: 0, looseTickets: 0 }) : adjStore === 'BRANCH_A' ? prod.stockBranchA : prod.stockBranchB;
    const diffBooks = adjActualBooks - targetStock.books;
    const diffTickets = adjActualTickets - targetStock.looseTickets;
    const diffAmount = diffBooks * prod.bookPrice + diffTickets * prod.denomination;
    const hasMismatch = Boolean((rangeCheckResult && !rangeCheckResult.isMatched) || diffBooks !== 0 || diffTickets !== 0);

    if (hasMismatch && !adjAdminPassword.trim()) {
      soundManager.playSoldTicketAlarm();
      setAdjFormError('盤點結果與系統庫存不符！系統已強制阻擋，請管理員輸入簽核密碼後方可建立調整單。');
      return;
    }

    setAdjSubmitting(true);
    setAdjFormError(null);

    const item: StockAdjustmentItem = {
      productId: prod.id,
      gameNo: prod.gameNo,
      productName: prod.name,
      denomination: prod.denomination,
      barcode: prod.barcode,
      systemBooks: targetStock.books,
      actualBooks: adjActualBooks,
      diffBooks,
      systemTickets: targetStock.looseTickets,
      actualTickets: adjActualTickets,
      diffTickets,
      diffAmount,
      notes: adjReasonNote
    };

    try {
      const newAdj = await api.createStockAdjustment({
        storeId: adjStore,
        reason: adjReason,
        reasonText: adjReason === 'STOCKTAKE_VARIANCE' ? '例行盤點實盤與系統比對調整' : adjReason === 'DAMAGED_SCRATCH' ? '彩券刮損破損報損調整' : '樣張陳列與其他調整',
        operator: currentUser?.name || '管理員',
        operatorRole: currentUser?.role,
        items: [item],
        notes: adjReasonNote,
        rangeCheck: rangeScanStart.trim()
          ? {
              startBarcode: rangeScanStart.trim(),
              endBarcode: rangeScanEnd.trim() || undefined,
              boundaryType: rangeScanEnd.trim() ? 'RANGE' : 'FIRST_REMAINING'
            }
          : undefined,
        missingRanges: rangeCheckResult?.missingRanges,
        adminSignoffPassword: adjAdminPassword.trim() || undefined,
        enforceAdminSignoffOnVariance: true
      });

      await loadLedgerData();
      if (onRefreshData) onRefreshData();

      setAdjSubmitting(false);
      setIsNewAdjModalOpen(false);
      setAdjAdminPassword('');
      setAdjFormError(null);
      soundManager.playComplete();
      setExportNotice(`已通過管理員簽核並建立盤差調整單 【${newAdj.adjNo}】，帳面庫存已自動校正平帳！`);
      setTimeout(() => setExportNotice(null), 4500);
    } catch (err: any) {
      setAdjSubmitting(false);
      soundManager.playSoldTicketAlarm();
      const msg = err?.message || '無法建立盤差調整單';
      setAdjFormError(msg);
      setExportNotice(`強制阻擋：${msg}`);
      setTimeout(() => setExportNotice(null), 4500);
    }
  };

  // Quick preset period selectors
  const setQuickPeriod = (type: 'today' | 'yesterday' | 'this_week' | 'this_month' | 'this_year') => {
    const today = taipeiIso().slice(0, 10);
    if (type === 'today') {
      setDimension('day');
      setSelectedDate(today);
    } else if (type === 'yesterday') {
      setDimension('day');
      setSelectedDate(shiftDays(today, -1));
    } else if (type === 'this_week') {
      setDimension('week');
      setSelectedWeek(mondayOf(today));
    } else if (type === 'this_month') {
      setDimension('month');
      setSelectedMonth(today.slice(0, 7));
    } else if (type === 'this_year') {
      setDimension('year');
      setSelectedYear(today.slice(0, 4));
    }
  };

  return (
    <div className="space-y-6 pb-12">
      
      {/* Top Header */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 bg-blue-50 text-blue-600 rounded-xl border border-blue-100 flex items-center justify-center shrink-0">
            <BarChart3 className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-900 tracking-tight">
              進銷存統計報表中心
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              各門市銷售統計、進出貨結存明細與盤差調帳分析
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {/* 公式說明收合按鍵（依使用者需求預設收合隱藏，保持畫面簡潔） */}
          <button
            type="button"
            onClick={() => setShowFormulaBanner(prev => !prev)}
            className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 border ${
              showFormulaBanner
                ? 'bg-blue-900 text-white border-blue-700 shadow-xs'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
            }`}
            title="檢視/隱藏 ERP 庫存運算公式"
          >
            <Info className="w-4 h-4 text-amber-500" />
            <span>{showFormulaBanner ? '隱藏公式' : '公式說明 (收合)'}</span>
          </button>

          {!isClerkOnly && (
            <button
              onClick={() => setIsNewAdjModalOpen(true)}
              className="px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-black rounded-xl text-xs flex items-center gap-2 transition shadow-xs whitespace-nowrap"
            >
              <Scale className="w-4 h-4" />
              <span>+ 新增盤差調整單</span>
            </button>
          )}

          <button
            onClick={handleExportCSV}
            className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl text-xs flex items-center gap-2 transition shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
            <span>匯出報表 CSV</span>
          </button>

          {isHqAdmin && (
            <button
              onClick={handleExportFullHistory}
              className="px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold rounded-xl text-xs flex items-center gap-2 transition shadow-xs"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>匯出全店歷史明細</span>
            </button>
          )}

          <button
            onClick={() => setIsExportModalOpen(true)}
            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs flex items-center gap-2 transition shadow-xs shadow-blue-500/20"
          >
            <Printer className="w-4 h-4" />
            <span>匯出 / 列印對帳單</span>
          </button>
        </div>
      </div>

      {/* Export Notice Banner */}
      {exportNotice && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-bold flex items-center justify-between animate-fadeIn">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>{exportNotice}</span>
          </div>
          <button onClick={() => setExportNotice(null)} className="text-emerald-600 hover:text-emerald-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Dimension & Filter Control Center */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        
        {/* Row 1: Time Dimension Toggles */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs font-bold text-slate-500 mr-2 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-blue-600" />
              統計維度:
            </span>
            <button
              onClick={() => setDimension('day')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                dimension === 'day'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <span>每日統計 (Daily)</span>
            </button>
            <button
              onClick={() => setDimension('week')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                dimension === 'week'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <span>每週統計 (Weekly)</span>
            </button>
            <button
              onClick={() => setDimension('month')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                dimension === 'month'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <span>每月統計 (Monthly)</span>
            </button>
            <button
              onClick={() => setDimension('year')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
                dimension === 'year'
                  ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <span>每年統計 (Yearly)</span>
            </button>
          </div>

          {/* Quick presets */}
          <div className="flex items-center gap-1 text-[11px] font-bold text-slate-400">
            <span>快速切換:</span>
            <button onClick={() => setQuickPeriod('today')} className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700">今天</button>
            <button onClick={() => setQuickPeriod('yesterday')} className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700">昨天</button>
            <button onClick={() => setQuickPeriod('this_week')} className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700">本週</button>
            <button onClick={() => setQuickPeriod('this_month')} className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700">本月</button>
            <button onClick={() => setQuickPeriod('this_year')} className="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded text-slate-700">本年</button>
          </div>
        </div>

        {/* Row 2: Detailed Period Picker & Store Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          
          {/* Dimension specific picker */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              {dimension === 'day' ? '選擇日期' : dimension === 'week' ? '選擇週次' : dimension === 'month' ? '選擇月份' : '選擇年份'}
            </label>
            {dimension === 'day' && (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            )}
            {dimension === 'week' && (
              <select
                value={selectedWeek}
                onChange={(e) => setSelectedWeek(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {Array.from({ length: 26 }, (_, i) => shiftDays(mondayOf(taipeiIso().slice(0, 10)), -7 * i)).map((mon, i) => (
                  <option key={mon} value={mon}>
                    {`${mon} ~ ${shiftDays(mon, 6).slice(5)}${i === 0 ? ' (本週)' : i === 1 ? ' (上週)' : ''}`}
                  </option>
                ))}
              </select>
            )}
            {dimension === 'month' && (
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            )}
            {dimension === 'year' && (
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {Array.from({ length: 5 }, (_, i) => String(Number(taipeiIso().slice(0, 4)) - i)).map(y => (
                  <option key={y} value={y}>{`${y} 年度 (民國 ${Number(y) - 1911} 年)`}</option>
                ))}
              </select>
            )}
          </div>

          {/* Store selector */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              統計所屬門市 {isBranchOrNonAdmin && <span className="text-amber-600 font-normal">(已鎖定單店權限)</span>}
            </label>
            {isHqAdmin ? (
              <select
                value={selectedStore}
                onChange={(e) => setSelectedStore(e.target.value as any)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="ALL">🏢 全體門市與總庫（合併結算）</option>
                <option value="HQ">總店</option>
                <option value="BRANCH_C">彰化店 (ma-ch)</option>
                <option value="BRANCH_A">朝富店 (ma-c1)</option>
                <option value="BRANCH_B">溪南店 (ma-w)</option>
              </select>
            ) : (
              <div className="w-full px-3 py-2 bg-amber-50/60 border border-amber-200 rounded-xl text-xs font-bold text-amber-900 flex items-center justify-between">
                <span>{getStoreName(userAssignedStore)}</span>
                <span className="text-[10px] bg-amber-200 text-amber-900 px-2 py-0.5 rounded font-mono font-bold">
                  🔒 單店唯讀管制
                </span>
              </div>
            )}
          </div>

          {/* Denomination filter */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">面額規格篩選</label>
            <select
              value={selectedDenom}
              onChange={(e) => setSelectedDenom(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">全部面額 ($100 ~ $2,000)</option>
              <option value="2000">$2,000 元 (每本19張 / $38,000)</option>
              <option value="1000">$1,000 元 (每本25張 / $25,000)</option>
              <option value="500">$500 元 (每本50張 / $25,000)</option>
              <option value="300">$300 元 (每本100張 / $30,000)</option>
              <option value="200">$200 元 (每本100張 / $20,000)</option>
              <option value="100">$100 元 (每本100張 / $10,000)</option>
            </select>
          </div>

          {/* Search bar */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">關鍵字 / 條碼搜尋</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="搜尋期別 / 條碼 / 彩券名稱 / 單號..."
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

        </div>

      </div>

      {/* KPI Overview Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        
        <div className="bg-gradient-to-br from-blue-900 to-slate-900 p-5 rounded-2xl text-white shadow-sm relative overflow-hidden">
          <div className="absolute right-3 top-3 opacity-10">
            <DollarSign className="w-20 h-20 text-white" />
          </div>
          <div className="text-[11px] font-bold text-blue-300 uppercase tracking-wider">本期銷售總營業額</div>
          <div className="text-2xl font-black font-mono mt-1 text-white tracking-tight">
            NT$ {totalRevenue.toLocaleString()}
          </div>
          <div className="mt-2 text-[11px] text-blue-200/80 flex items-center justify-between">
            <span>銷售整本: {totalBooksSold} 本</span>
            <span>散張零售: {itemizedRecords.filter(r => r.saleType === 'single_ticket').reduce((s, r) => s + r.qty, 0)} 張</span>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm relative overflow-hidden">
          <div className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider flex items-center justify-between">
            <span>經銷商批購佣金毛利</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          {canSeeProfit ? (
            <>
              <div className="text-2xl font-black font-mono tabular-nums mt-1 text-emerald-600 tracking-tight">
                NT$ {totalCommission.toLocaleString()}
              </div>
              <div className="mt-2 text-[11px] text-slate-500">
                批售採購成本: <span className="font-mono font-bold text-slate-700 tabular-nums">NT$ {totalCost.toLocaleString()}</span> (依各款折數精算)
              </div>
            </>
          ) : (
            <>
              <div className="text-lg font-black font-mono mt-1.5 text-slate-400">
                權限管制已隱藏
              </div>
              <div className="mt-2 text-[11px] text-slate-400">
                一般店員帳號不可檢視進貨成本與毛利
              </div>
            </>
          )}
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center justify-between">
            <span>總銷售張數換算</span>
            <Ticket className="w-4 h-4 text-blue-600" />
          </div>
          <div className="text-2xl font-black font-mono mt-1 text-slate-900 tracking-tight">
            {totalTicketsSold.toLocaleString()} <span className="text-xs font-sans font-normal text-slate-500">張</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-500">
            有效交易比數: <span className="font-mono font-bold text-slate-700">{filteredSales.length}</span> 筆單據
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
          <div className="text-[11px] font-bold text-amber-700 uppercase tracking-wider flex items-center justify-between">
            <span>庫存安全水位健康度</span>
            <Boxes className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-black font-mono mt-1 text-slate-900 tracking-tight flex items-center gap-2">
            <span>{stockLedgerRows.filter(r => r.status === 'healthy').length} / {stockLedgerRows.length}</span>
            <span className="text-xs font-sans font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">正常</span>
          </div>
          <div className="mt-2 text-[11px] text-slate-500 flex items-center gap-2">
            <span className="text-amber-600 font-bold">⚠️ 警戒: {stockLedgerRows.filter(r => r.status === 'warning').length} 款</span>
            <span className="text-rose-600 font-bold">🚨 缺貨: {stockLedgerRows.filter(r => r.status === 'critical').length} 款</span>
          </div>
        </div>

      </div>

      {/* CORE INVENTORY FORMULA HIGHLIGHT BANNER (依使用者需求預設收合隱藏，保持畫面簡潔友善) */}
      {showFormulaBanner && (
        <div className="bg-gradient-to-r from-blue-900 via-indigo-900 to-slate-900 p-4.5 rounded-2xl text-white shadow-md border border-blue-800 animate-fadeIn">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-black text-[10px] uppercase tracking-wider">
                  ERP 核心運作公式
                </span>
                <span className="text-xs font-bold text-blue-200">庫存結存嚴格底層邏輯</span>
              </div>
              <div className="font-mono text-sm sm:text-base font-black text-amber-300 tracking-wide">
                期末庫存 ＝ 期初庫存 ＋ 本期進貨量 (PO) － 本期銷售量 (SAL) ± 本期調撥 (TR) ± 盤差調整 (ADJ)
              </div>
            </div>

            <div className="flex items-center gap-4 text-xs font-mono bg-white/10 px-4 py-2 rounded-xl backdrop-blur-sm border border-white/10 self-stretch md:self-auto justify-between md:justify-start">
              <div className="text-center">
                <div className="text-[10px] text-blue-200 font-sans">進 (採購)</div>
                <div className="font-bold text-emerald-300">+PO 入庫</div>
              </div>
              <div className="text-slate-400">→</div>
              <div className="text-center">
                <div className="text-[10px] text-blue-200 font-sans">銷 (出貨)</div>
                <div className="font-bold text-rose-300">-SAL 銷售</div>
              </div>
              <div className="text-slate-400">→</div>
              <div className="text-center">
                <div className="text-[10px] text-blue-200 font-sans">存 (結存)</div>
                <div className="font-bold text-amber-300">即時貨量追蹤</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Role Permission Alert Notice for Branch / Non-Admin */}
      {isBranchOrNonAdmin && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex items-center justify-between gap-3 text-xs text-amber-900 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="text-base">🔒</span>
            <div>
              <span className="font-black text-amber-950">單店安全權限管制生效中：</span>
              <span>目前帳號為分店/非管理員權限，系統已自動鎖定僅顯示【{getStoreName(userAssignedStore)}】之刮刮樂名稱、規格張數與銷售金額。</span>
            </div>
          </div>
          <span className="px-2.5 py-1 bg-amber-200/70 text-amber-950 rounded-lg font-mono font-bold text-[11px] whitespace-nowrap">
            HQ Admin 專屬: 總庫進貨單/調撥/成本
          </span>
        </div>
      )}

      {/* Main Tabs Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 overflow-x-auto">
        <button
          onClick={() => setActiveTab('summary')}
          className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
            activeTab === 'summary'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <BarChart3 className="w-4 h-4 text-blue-400" />
          <span>{isHqAdmin ? '📊 銷售統計與商品規格分析' : `📊 ${getStoreName(userAssignedStore)} 銷售規格與金額統計`}</span>
        </button>

        {isHqAdmin && (
          <>
            <button
              onClick={() => setActiveTab('ledger')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
                activeTab === 'ledger'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <Boxes className="w-4 h-4 text-amber-400" />
              <span>📦 進銷存庫存結存總表 (期末=期初+進-銷±調±盤)</span>
            </button>

            <button
              onClick={() => setActiveTab('transactions')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
                activeTab === 'transactions'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <Clock className="w-4 h-4 text-emerald-400" />
              <span>📜 單據異動審計流水帳 ({inventoryTransactions.length})</span>
            </button>

            {!isClerkOnly && (
              <button
                onClick={() => setActiveTab('adjustments')}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
                  activeTab === 'adjustments'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
                }`}
              >
                <Scale className="w-4 h-4 text-purple-400" />
                <span>⚖️ 盤點與盤差調整單 ({stockAdjustments.length})</span>
              </button>
            )}
          </>
        )}

        <button
          onClick={() => setActiveTab('receipts')}
          className={`px-4 py-2.5 rounded-xl text-xs font-bold transition flex items-center gap-2 whitespace-nowrap ${
            activeTab === 'receipts'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Receipt className="w-4 h-4 text-rose-400" />
          <span>🧾 門市發票與收據對帳 ({filteredSales.length})</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: 📊 銷售統計與商品規格分析 (SALES & PRODUCT SPECS ANALYTICS) */}
      {/* ========================================================================= */}
      {activeTab === 'summary' && (
        <div className="space-y-4">
          {storeSummary.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
              <h2 className="p-4 pb-2 text-sm font-black text-slate-900">各門市營運彙總</h2>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-black text-slate-600">
                    <th className="p-3">門市</th>
                    <th className="p-3 text-right">本期營收</th>
                    <th className="p-3 text-right">營收佔比</th>
                    <th className="p-3 text-right">毛利</th>
                    <th className="p-3 text-right">即時庫存</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {storeSummary.map(s => (
                    <tr key={s.id}>
                      <td className="p-3 font-sans font-bold">{s.name}</td>
                      <td className="p-3 text-right font-bold">NT$ {s.revenue.toLocaleString()}</td>
                      <td className="p-3 text-right">{s.share}%</td>
                      <td className="p-3 text-right">{canSeeProfit ? `NT$ ${s.profit.toLocaleString()}` : '***'}</td>
                      <td className="p-3 text-right">{s.books} 本 / {s.loose} 張</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>刮刮樂各期別規格、銷量與營業額匯總清單</span>
                  <span className="px-2 py-0.5 bg-blue-100 text-blue-800 text-[10px] font-bold rounded-full">
                    {productSalesStats.length} 款彩券品項
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  依據【{dimension === 'day' ? '日' : dimension === 'week' ? '週' : dimension === 'month' ? '月' : '年'}統計】匯總銷售刮刮樂名稱、條碼、規格規格、銷售本數/張數與經銷利潤
                </p>
              </div>
              <div className="text-xs font-mono font-bold text-slate-600 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                本期總營收: <span className="text-blue-600">NT$ {totalRevenue.toLocaleString()}</span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-black text-slate-600">
                    <th className="p-3">期別代碼</th>
                    <th className="p-3">國際條碼 (EAN-13)</th>
                    <th className="p-3">刮刮樂名稱與規格</th>
                    <th className="p-3 text-right">面額</th>
                    <th className="p-3 text-center">每本規格</th>
                    <th className="p-3 text-right">整本銷售</th>
                    <th className="p-3 text-right">散張零售</th>
                    <th className="p-3 text-right">換算總張數</th>
                    <th className="p-3 text-right">銷售總額 (營業額)</th>
                    {canSeeProfit && <th className="p-3 text-right">批售成本 (依折數)</th>}
                    {canSeeProfit && <th className="p-3 text-right">佣金獲利 (依折數)</th>}
                    <th className="p-3 text-right">營收佔比</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {productSalesStats.map((item) => {
                    const revShare = totalRevenue > 0 ? ((item.totalRevenue / totalRevenue) * 100).toFixed(1) : '0.0';
                    return (
                      <tr key={item.gameNo} className="hover:bg-blue-50/40 transition">
                        <td className="p-3 font-mono font-bold text-blue-600">
                          <span className="px-2 py-0.5 bg-blue-50 border border-blue-200 rounded">
                            {item.gameNo}
                          </span>
                        </td>
                        <td className="p-3 font-mono text-slate-600">
                          {item.barcode}
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{item.name}</div>
                          <div className="text-[10px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                            <span className="text-amber-600 font-bold">★ {item.topPrize}</span>
                          </div>
                        </td>
                        <td className="p-3 text-right font-mono font-black text-slate-900 tabular-nums">
                          ${item.denomination.toLocaleString()}
                        </td>
                        <td className="p-3 text-center">
                          <span className="px-2 py-0.5 bg-slate-100 text-slate-700 font-mono rounded text-[11px]">
                            {item.ticketsPerBook} 張/本
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-indigo-600 tabular-nums">
                          {item.wholeBooks > 0 ? `${item.wholeBooks} 本` : '-'}
                        </td>
                        <td className="p-3 text-right font-mono text-slate-700 tabular-nums">
                          {item.singleTickets > 0 ? `${item.singleTickets} 張` : '-'}
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {item.totalEquivalentTickets.toLocaleString()} 張
                        </td>
                        <td className="p-3 text-right font-mono font-black text-slate-900 tabular-nums">
                          NT$ {item.totalRevenue.toLocaleString()}
                        </td>
                        {canSeeProfit && (
                          <td className="p-3 text-right font-mono text-slate-600 tabular-nums">
                            NT$ {item.totalCost.toLocaleString()}
                          </td>
                        )}
                        {canSeeProfit && (
                          <td className="p-3 text-right font-mono font-black text-emerald-600 tabular-nums">
                            NT$ {item.totalCommission.toLocaleString()}
                          </td>
                        )}
                        <td className="p-3 text-right font-mono text-slate-600 tabular-nums">
                          <div className="flex items-center justify-end gap-1.5">
                            <span>{revShare}%</span>
                            <div className="w-12 bg-slate-100 h-1.5 rounded-full overflow-hidden">
                              <div 
                                className="bg-blue-600 h-full rounded-full" 
                                style={{ width: `${Math.min(100, Number(revShare))}%` }}
                              />
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 font-black text-slate-900 border-t-2 border-slate-300">
                    <td colSpan={5} className="p-3 text-center text-slate-700">
                      本期合計總結 (Total)
                    </td>
                    <td className="p-3 text-right font-mono text-indigo-700 tabular-nums">
                      {totalBooksSold} 本
                    </td>
                    <td className="p-3 text-right font-mono text-slate-700 tabular-nums">
                      {itemizedRecords.filter(r => r.saleType === 'single_ticket').reduce((s, r) => s + r.qty, 0)} 張
                    </td>
                    <td className="p-3 text-right font-mono tabular-nums">
                      {totalTicketsSold.toLocaleString()} 張
                    </td>
                    <td className="p-3 text-right font-mono text-blue-700 text-sm tabular-nums">
                      NT$ {totalRevenue.toLocaleString()}
                    </td>
                    {canSeeProfit && (
                      <td className="p-3 text-right font-mono text-slate-700 tabular-nums">
                        NT$ {totalCost.toLocaleString()}
                      </td>
                    )}
                    {canSeeProfit && (
                      <td className="p-3 text-right font-mono text-emerald-700 text-sm tabular-nums">
                        NT$ {totalCommission.toLocaleString()}
                      </td>
                    )}
                    <td className="p-3 text-right font-mono tabular-nums">
                      100.0%
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: 📦 進銷存庫存結存總表 (STOCK MOVEMENT LEDGER) */}
      {/* ========================================================================= */}
      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>進銷存庫存結存總表 (期初/進貨/銷售/調撥/盤差/期末)</span>
                  <span className="px-2 py-0.5 bg-amber-100 text-amber-900 text-[10px] font-bold rounded-full">
                    公式即時試算
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  公式：期末結存 ＝ 期初庫存 ＋ 本期進貨(PO) － 本期銷售(SAL) ± 本期調撥(TR) ± 盤差調整(ADJ)
                </p>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-slate-500">門市:</span>
                <span className="font-bold text-blue-600 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
                  {selectedStore === 'ALL' ? '全體門市總庫' : getStoreName(selectedStore)}
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-black text-slate-600">
                    <th className="p-3">期別 / 條碼</th>
                    <th className="p-3">刮刮樂名稱與規格</th>
                    <th className="p-3 text-right">面額</th>
                    <th className="p-3 text-right bg-slate-100/70">① 期初庫存</th>
                    <th className="p-3 text-right text-emerald-700 bg-emerald-50/50">② 本期進貨(+PO)</th>
                    <th className="p-3 text-right text-indigo-700 bg-indigo-50/50">③ 調撥淨額(±TR)</th>
                    <th className="p-3 text-right text-rose-700 bg-rose-50/50">④ 本期銷售(-SAL)</th>
                    <th className="p-3 text-right text-amber-700 bg-amber-50/50">⑤ 盤差調整(±ADJ)</th>
                    <th className="p-3 text-right font-black text-slate-900 bg-blue-50/70">⑥ 期末結存</th>
                    <th className="p-3 text-center">安全水位</th>
                    <th className="p-3 text-center">庫存狀態</th>
                    <th className="p-3 text-center">快捷動作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stockLedgerRows.map(row => (
                    <tr key={row.gameNo} className="hover:bg-blue-50/30 transition">
                      <td className="p-3 font-mono">
                        <div className="font-black text-blue-600">{row.gameNo}</div>
                        <div className="text-[10px] text-slate-500">{row.barcode}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{row.name}</div>
                        <div className="text-[10px] text-slate-500">每本 {row.ticketsPerBook} 張 | 頭獎: {row.topPrize}</div>
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-slate-800">
                        ${row.denomination}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-slate-700 bg-slate-50/50">
                        {row.openingBooks} 本
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-emerald-600 bg-emerald-50/30">
                        {row.purchaseBooksIn > 0 ? `+${row.purchaseBooksIn} 本` : '-'}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-indigo-600 bg-indigo-50/30">
                        {row.netTransferBooks > 0 ? `+${row.netTransferBooks} 本` : row.netTransferBooks < 0 ? `${row.netTransferBooks} 本` : '-'}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-rose-600 bg-rose-50/30">
                        {row.salesBooksOut > 0 ? `-${row.salesBooksOut} 本` : '-'}
                        {row.salesLooseOut > 0 && <div className="text-[10px] font-normal text-rose-500">(-{row.salesLooseOut}張)</div>}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-amber-600 bg-amber-50/30">
                        {row.adjBooksDiff !== 0 ? `${row.adjBooksDiff > 0 ? '+' : ''}${row.adjBooksDiff} 本` : '-'}
                        {row.adjTicketsDiff !== 0 && <div className="text-[10px] font-normal text-amber-600">({row.adjTicketsDiff > 0 ? '+' : ''}${row.adjTicketsDiff}張)</div>}
                      </td>
                      <td className="p-3 text-right font-mono font-black text-slate-900 bg-blue-50/50 text-sm">
                        <span>{row.closingBooks} 本</span>
                        {row.closingLoose > 0 && <span className="text-[11px] font-normal text-blue-600 ml-1">+{row.closingLoose}張</span>}
                      </td>
                      <td className="p-3 text-center font-mono text-slate-600">
                        {row.safetyStock} 本
                      </td>
                      <td className="p-3 text-center">
                        {row.status === 'healthy' ? (
                          <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 font-bold rounded text-[10px] inline-flex items-center gap-1">
                            <CheckCircle className="w-3 h-3 text-emerald-600" />
                            正常充足
                          </span>
                        ) : row.status === 'warning' ? (
                          <span className="px-2 py-0.5 bg-amber-100 text-amber-800 font-bold rounded text-[10px] inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 text-amber-600" />
                            低於安全水位
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 bg-rose-100 text-rose-800 font-bold rounded text-[10px] inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 text-rose-600" />
                            缺貨斷貨
                          </span>
                        )}
                      </td>
                      <td className="p-3 text-center">
                        <button
                          onClick={() => {
                            setAdjProductId(row.product.id);
                            setAdjActualBooks(row.closingBooks);
                            setAdjActualTickets(row.closingLoose);
                            setIsNewAdjModalOpen(true);
                          }}
                          className="px-2 py-1 bg-slate-100 hover:bg-amber-500 hover:text-slate-950 rounded text-[11px] font-bold transition text-slate-700"
                        >
                          盤差調整
                        </button>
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
      {/* TAB 3: 📜 單據異動審計日誌 (IMMUTABLE INVENTORY TRANSACTION LOGS) */}
      {/* ========================================================================= */}
      {activeTab === 'transactions' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between flex-wrap gap-3">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>進銷存單據異動即時日誌 (Immutable Ledger)</span>
                  <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded-full">
                    共 {filteredTransactions.length} 筆單據
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  每次進貨、出貨、調撥、盤差調整均自動生成不可篡改的獨立單據，保證帳務與貨物流向 100% 可追溯。
                </p>
              </div>

              {/* Transaction type filter */}
              <div className="flex flex-wrap items-center gap-1 text-xs">
                <span className="font-bold text-slate-500 mr-1">單據類型:</span>
                <button
                  onClick={() => { setTxTypeFilter('ALL'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'ALL' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
                >
                  全部
                </button>
                <button
                  onClick={() => { setTxTypeFilter('PURCHASE_IN'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'PURCHASE_IN' ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700'}`}
                >
                  進貨 (PO)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('SALE_OUT'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'SALE_OUT' ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700'}`}
                >
                  銷售 (SAL)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('BOOK_OPEN'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'BOOK_OPEN' ? 'bg-amber-600 text-white' : 'bg-amber-50 text-amber-800'}`}
                >
                  拆本開賣 (OPEN)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('SALE_VOID'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'SALE_VOID' ? 'bg-red-700 text-white' : 'bg-red-50 text-red-700'}`}
                >
                  作廢回沖 (VOID)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('TRANSFER_OUT'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'TRANSFER_OUT' ? 'bg-indigo-600 text-white' : 'bg-indigo-50 text-indigo-700'}`}
                >
                  調撥出 (TR)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('TRANSFER_IN'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'TRANSFER_IN' ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700'}`}
                >
                  調撥入 (TR)
                </button>
                <button
                  onClick={() => { setTxTypeFilter('STOCKTAKE_ADJ'); setTxDisplayLimit(50); }}
                  className={`px-2.5 py-1 rounded text-xs font-bold ${txTypeFilter === 'STOCKTAKE_ADJ' ? 'bg-purple-600 text-white' : 'bg-purple-50 text-purple-700'}`}
                >
                  盤差 (ADJ)
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-black text-slate-600">
                    <th className="p-3">異動時間</th>
                    <th className="p-3">單據類型</th>
                    <th className="p-3">單據編號</th>
                    <th className="p-3">所屬門市</th>
                    <th className="p-3">彩券期別 / 名稱</th>
                    <th className="p-3 text-right">數量變動</th>
                    <th className="p-3 text-right">異動後結存</th>
                    <th className="p-3 text-right">交易金額</th>
                    <th className="p-3">經辦人員</th>
                    <th className="p-3">備註說明</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="p-8 text-center text-slate-400">
                        沒有符合條件的進銷存單據異動記錄
                      </td>
                    </tr>
                  ) : (
                    paginatedTransactions.map(tx => {
                      return (
                        <tr key={tx.id} className="hover:bg-slate-50 transition">
                          <td className="p-3 font-mono text-slate-500 whitespace-nowrap">
                            {toTaipeiDateTime(tx.timestamp)}
                          </td>
                          <td className="p-3">
                            {tx.type === 'PURCHASE_IN' && (
                              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                採購入庫 (進)
                              </span>
                            )}
                            {tx.type === 'SALE_OUT' && (
                              <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                                門市銷售 (銷)
                              </span>
                            )}
                            {tx.type === 'BOOK_OPEN' && (
                              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">
                                拆本開賣 (整轉散)
                              </span>
                            )}
                            {tx.type === 'SALE_VOID' && (
                              <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 font-bold text-[10px]">
                                紅字作廢回沖
                              </span>
                            )}
                            {tx.type === 'TRANSFER_OUT' && (
                              <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px]">
                                總店調撥出庫
                              </span>
                            )}
                            {tx.type === 'TRANSFER_IN' && (
                              <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold text-[10px]">
                                分店調撥簽收
                              </span>
                            )}
                            {tx.type === 'STOCKTAKE_ADJ' && (
                              <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-bold text-[10px]">
                                盤差調整 (平帳)
                              </span>
                            )}
                          </td>
                          <td className="p-3 font-mono font-bold text-slate-900">
                            {tx.docNo}
                          </td>
                          <td className="p-3 text-slate-700">
                            {tx.storeName}
                          </td>
                          <td className="p-3">
                            <span className="font-mono text-blue-600 font-bold mr-1">[{tx.gameNo}]</span>
                            <span className="font-bold text-slate-800">{tx.productName}</span>
                          </td>
                          <td className="p-3 text-right font-mono font-black">
                            {tx.qtyChangeBooks !== 0 && (
                              <span className={tx.qtyChangeBooks > 0 ? 'text-emerald-600' : 'text-rose-600'}>
                                {tx.qtyChangeBooks > 0 ? `+${tx.qtyChangeBooks}` : tx.qtyChangeBooks} 本
                              </span>
                            )}
                            {tx.qtyChangeTickets !== 0 && (
                              <span className={`text-[11px] ml-1 ${tx.qtyChangeTickets > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                {tx.qtyChangeTickets > 0 ? `+${tx.qtyChangeTickets}` : tx.qtyChangeTickets} 張
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-slate-900 bg-slate-50/50">
                            {tx.balanceBooksAfter} 本 {tx.balanceTicketsAfter > 0 ? `+${tx.balanceTicketsAfter}張` : ''}
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-slate-900">
                            NT$ {tx.totalAmount.toLocaleString()}
                          </td>
                          <td className="p-3 text-slate-700">
                            {tx.operator}
                          </td>
                          <td className="p-3 text-slate-500 text-[11px]">
                            {tx.notes || '-'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {filteredTransactions.length > txDisplayLimit && (
              <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-center">
                <button
                  onClick={() => setTxDisplayLimit(prev => prev + 50)}
                  className="px-4 py-2 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold shadow-2xs transition cursor-pointer"
                >
                  載入更多流水帳（剩餘 {filteredTransactions.length - txDisplayLimit} 筆）
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: ⚖️ 盤點與盤差調整單據 (STOCKTAKE VARIANCE ADJUSTMENTS) */}
      {/* ========================================================================= */}
      {activeTab === 'adjustments' && (
        <div className="space-y-4">
          {/* 雲端 scratch_stocktake_v1 與即時庫存差異稽核與一鍵修正工具 */}
          <StocktakeAuditToolPanel
            currentUser={currentUser}
            defaultStoreFilter={selectedStore}
            onReconciled={async () => {
              await loadLedgerData();
              if (onRefreshData) await onRefreshData();
            }}
          />

          {/* 盤點「區間張號自動檢查」工作台 */}
          <div className="bg-slate-900 text-white rounded-2xl border border-slate-800 p-5 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-black text-amber-300 flex items-center gap-2">
                  <Barcode className="w-4 h-4 text-emerald-400" />
                  <span>盤點「區間張號自動檢查」工作台</span>
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  掃描檯面已拆封彩券之「起始張號 ～ 結束張號」，自動比對系統庫存與銷售清冊；當盤點結果與系統庫存不符時，強制阻擋並列出缺失的彩券區間，要求管理員輸入簽核密碼。
                </p>
              </div>
              <select
                value={adjStore}
                onChange={(e) => {
                  setAdjStore(e.target.value as StoreId);
                  setRangeCheckResult(null);
                }}
                className="px-3 py-1.5 bg-slate-800 border border-slate-700 rounded-xl text-xs font-bold text-white shrink-0"
              >
                <option value="HQ">盤點門市：總店</option>
                <option value="BRANCH_C">盤點門市：彰化店 (ma-ch)</option>
                <option value="BRANCH_A">盤點門市：朝富店 (ma-c1)</option>
                <option value="BRANCH_B">盤點門市：溪南店 (ma-w)</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <input
                type="text"
                inputMode="text"
                value={rangeScanStart}
                onChange={(e) => setRangeScanStart(normalizeImeBarcodeInput(e.target.value))}
                placeholder="掃描起始張號條碼 (如 123456-016)"
                className="sm:col-span-4 px-3 py-2 bg-slate-800 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
              />
              <input
                type="text"
                inputMode="text"
                value={rangeScanEnd}
                onChange={(e) => setRangeScanEnd(normalizeImeBarcodeInput(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && rangeScanStart.trim()) {
                    e.preventDefault();
                    handleRunRangeAutoCheck(false);
                  }
                }}
                placeholder="掃描結束張號條碼 (如 123456-100，可留空至本尾)"
                className="sm:col-span-5 px-3 py-2 bg-slate-800 border border-slate-700 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
              />
              <button
                type="button"
                disabled={isCheckingRange}
                onClick={() => handleRunRangeAutoCheck(false)}
                className="sm:col-span-3 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs transition cursor-pointer whitespace-nowrap"
              >
                {isCheckingRange ? '檢查中...' : '執行區間張號自動檢查'}
              </button>
            </div>

            {rangeCheckResult && rangeCheckResult.ok && (
              <div
                role="alert"
                className={`p-4 rounded-xl border text-xs space-y-2.5 ${
                  rangeCheckResult.isMatched
                    ? 'bg-emerald-950/80 border-emerald-500 text-emerald-100'
                    : 'bg-red-950 border-red-500 text-red-100'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="font-black text-sm flex items-center gap-2">
                    {rangeCheckResult.isMatched ? (
                      <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Ban className="w-4 h-4 text-amber-300 shrink-0" />
                    )}
                    <span>
                      {rangeCheckResult.isMatched
                        ? `區間張號檢查通過：[${rangeCheckResult.bookSerial}] ${rangeCheckResult.productName}`
                        : `強制阻擋：盤點結果與系統庫存不符（[${rangeCheckResult.bookSerial}] ${rangeCheckResult.productName}）`}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums">
                    掃描區間：{rangeCheckResult.scannedStartCode} ~ {rangeCheckResult.scannedEndCode}（實盤 {rangeCheckResult.scannedRemainingCount} 張 / 系統應有 {rangeCheckResult.systemExpectedRemainingCount} 張）
                  </span>
                </div>

                {!rangeCheckResult.isMatched && (
                  <>
                    <div className="p-2.5 rounded-lg bg-red-900/80 border border-red-400/60 font-mono text-xs">
                      <div className="font-bold text-amber-200">
                        缺失的彩券區間：{rangeCheckResult.missingRanges.length > 0 ? rangeCheckResult.missingRanges.join('、') : '實盤張數與帳面庫存不一致'}
                      </div>
                      <div className="text-[11px] text-red-100 mt-0.5 tabular-nums">
                        推算應售 {rangeCheckResult.expectedSoldCount} 張 vs 系統已入帳 {rangeCheckResult.systemRecordedSoldCount} 張 · 差額 {Math.abs(rangeCheckResult.discrepancyTickets)} 張（NT$ {Math.abs(rangeCheckResult.discrepancyAmount).toLocaleString()}）
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-amber-200 font-bold">
                        系統已強制鎖定直接過帳，請點擊右側按鈕由管理員輸入簽核密碼辦理盤差簽核：
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setAdjFormError(null);
                          setIsNewAdjModalOpen(true);
                        }}
                        className="px-3.5 py-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black rounded-lg text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>管理員密碼簽核並建立盤差單</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>盤點與盤差調整單 (Stocktake Variance Adjustments)</span>
                  <span className="text-xs font-mono text-slate-500 font-normal">
                    · 共 {stockAdjustments.length} 筆調整單
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  實際清點庫存若與系統不符，須列出缺失彩券區間並經管理員輸入簽核密碼後方可建立調整單。
                </p>
              </div>

              <button
                onClick={() => {
                  setAdjFormError(null);
                  setIsNewAdjModalOpen(true);
                }}
                className="px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 font-black rounded-xl text-xs flex items-center gap-2 shadow-sm transition cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>發起盤差調整單</span>
              </button>
            </div>

            <div className="divide-y divide-slate-100">
              {stockAdjustments.map(adj => (
                <div key={adj.id} className="p-5 hover:bg-slate-50/80 transition">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-black text-xs text-slate-900">
                        {adj.adjNo}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-xs font-bold text-slate-800">{adj.storeName}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-xs text-slate-500">{adj.reasonText}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500">
                      <span>經辦: <strong className="text-slate-800">{adj.operator}</strong></span>
                      {adj.authorizedManager && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span>簽核管理員: <strong className="text-emerald-700">{adj.authorizedManager}</strong></span>
                        </>
                      )}
                      <span className="text-slate-300">·</span>
                      <span>時間: <span className="font-mono tabular-nums">{formatTaipeiDateTime(adj.createdAt, false)}</span></span>
                    </div>
                  </div>

                  {adj.missingRanges && adj.missingRanges.length > 0 && (
                    <div className="mt-2.5 px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] font-mono text-rose-700">
                      缺失彩券區間紀錄：{adj.missingRanges.join('、')}
                      {adj.scannedRangeSummary ? ` （掃描實盤：${adj.scannedRangeSummary}）` : ''}
                    </div>
                  )}

                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="text-[10px] font-bold text-slate-400">
                          <th className="py-1">期別 / 名稱</th>
                          <th className="py-1 text-right">系統帳面</th>
                          <th className="py-1 text-right">實盤數量</th>
                          <th className="py-1 text-right">盤差數量 (差異)</th>
                          <th className="py-1 text-right">盤差金額</th>
                          <th className="py-1">說明備註</th>
                        </tr>
                      </thead>
                      <tbody>
                        {adj.items.map((item, i) => (
                          <tr key={i} className="font-mono tabular-nums">
                            <td className="py-1.5 font-sans">
                              <span className="font-mono font-bold text-blue-600 mr-1">[{item.gameNo}]</span>
                              <span className="font-bold text-slate-900">{item.productName}</span>
                            </td>
                            <td className="py-1.5 text-right text-slate-500">
                              {item.systemBooks} 本 {item.systemTickets > 0 ? `+${item.systemTickets}張` : ''}
                            </td>
                            <td className="py-1.5 text-right font-bold text-slate-800">
                              {item.actualBooks} 本 {item.actualTickets > 0 ? `+${item.actualTickets}張` : ''}
                            </td>
                            <td className="py-1.5 text-right font-black">
                              <span className={item.diffBooks > 0 || item.diffTickets > 0 ? 'text-emerald-600' : item.diffBooks < 0 || item.diffTickets < 0 ? 'text-rose-600' : 'text-slate-600'}>
                                {item.diffBooks !== 0 ? `${item.diffBooks > 0 ? '+' : ''}${item.diffBooks}本 ` : ''}
                                {item.diffTickets !== 0 ? `${item.diffTickets > 0 ? '+' : ''}${item.diffTickets}張` : ''}
                                {item.diffBooks === 0 && item.diffTickets === 0 ? '0' : ''}
                              </span>
                            </td>
                            <td className="py-1.5 text-right font-black">
                              <span className={item.diffAmount >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                                {item.diffAmount >= 0 ? `+NT$ ${item.diffAmount.toLocaleString()}` : `-NT$ ${Math.abs(item.diffAmount).toLocaleString()}`}
                              </span>
                            </td>
                            <td className="py-1.5 text-slate-500 font-sans text-[11px]">
                              {item.notes || '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 5: 🧾 門市發票與收據對帳 (ITEMIZED RECEIPTS) */}
      {/* ========================================================================= */}
      {activeTab === 'receipts' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="text-sm font-black text-slate-900 flex items-center gap-2">
                  <span>門市收銀銷貨發票與單據對帳明細</span>
                  <span className="px-2 py-0.5 bg-rose-100 text-rose-800 text-[10px] font-bold rounded-full">
                    {filteredSales.length} 筆銷貨
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  所有分店與總店經手人員之銷售收據、電子發票流水號與支付核銷對帳單
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-black text-slate-600">
                    <th className="p-3">銷貨單號</th>
                    <th className="p-3">銷售時間</th>
                    <th className="p-3">門市</th>
                    <th className="p-3">發票號碼</th>
                    <th className="p-3">銷售明細品項</th>
                    <th className="p-3">支付方式</th>
                    <th className="p-3">收銀經辦</th>
                    <th className="p-3 text-right">銷售總額</th>
                    <th className="p-3 text-right">佣金獲利</th>
                    <th className="p-3 text-center">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSales.map(sale => (
                    <tr key={sale.id} className="hover:bg-slate-50 transition">
                      <td className="p-3 font-mono font-bold text-blue-600">
                        {sale.saleNo}
                      </td>
                      <td className="p-3 font-mono tabular-nums text-slate-500">
                        {formatTaipeiDateTime(sale.saleDate, false)}
                      </td>
                      <td className="p-3 font-bold text-slate-800">
                        {getStoreName(sale.storeId)}
                      </td>
                      <td className="p-3 font-mono text-slate-700">
                        {sale.invoiceNumber || '-'}
                      </td>
                      <td className="p-3">
                        {(Array.isArray(sale.items) ? sale.items : []).map((item, idx) => (
                          <div key={idx} className="text-[11px]">
                            <span className="font-bold text-slate-800">{item?.name || '商品'}</span>
                            <span className="text-slate-500 ml-1">
                              ({item?.saleType === 'whole_book' ? '整本' : '散張'} × {item?.qty ?? 0})
                            </span>
                          </div>
                        ))}
                      </td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-300">
                          {sale.paymentMethod === 'linepay' ? 'LINE Pay' : sale.paymentMethod === 'taiwanpay' ? '台灣 Pay' : sale.paymentMethod === 'credit_card' ? '信用卡' : '現金'}
                        </span>
                      </td>
                      <td className="p-3 text-slate-700">
                        {sale.cashier}
                      </td>
                      <td className="p-3 text-right font-mono font-black text-slate-900">
                        NT$ {Number(sale.totalAmount || 0).toLocaleString()}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-emerald-600">
                        NT$ {sale.totalCommissionProfit.toLocaleString()}
                      </td>
                      <td className="p-3 text-center">
                        {onOpenInvoiceModal && (
                          <button
                            onClick={() => onOpenInvoiceModal(sale)}
                            className="px-2.5 py-1 bg-slate-100 hover:bg-blue-600 hover:text-white rounded text-[11px] font-bold transition text-slate-700"
                          >
                            發票/收據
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
      )}

      {/* MODAL: 新增盤差調整單 (Create Stocktake Variance Adjustment) */}
      {isNewAdjModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 animate-scaleUp">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-900 flex items-center justify-center">
                  <Scale className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-slate-900 text-base">新增盤差調整單</h3>
                  <p className="text-xs text-slate-500">實盤清點若與系統不符，建立調整單以校正帳面庫存</p>
                </div>
              </div>
              <button 
                onClick={() => setIsNewAdjModalOpen(false)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateAdjustment} className="mt-4 space-y-3.5 text-xs max-h-[75vh] overflow-y-auto pr-1">
              {adjFormError && (
                <div role="alert" className="p-3 rounded-xl bg-red-600 text-white font-bold text-xs flex items-start gap-2">
                  <Ban className="w-4 h-4 text-amber-200 shrink-0 mt-0.5" />
                  <span>{adjFormError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">盤點調整門市</label>
                  <select
                    value={adjStore}
                    onChange={(e) => {
                      setAdjStore(e.target.value as StoreId);
                      setRangeCheckResult(null);
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                  >
                    <option value="HQ">總店</option>
                    <option value="BRANCH_C">彰化店 (ma-ch)</option>
                    <option value="BRANCH_A">朝富店 (ma-c1)</option>
                    <option value="BRANCH_B">溪南店 (ma-w)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">選擇調整彩券品項</label>
                  <select
                    value={adjProductId}
                    onChange={(e) => {
                      setAdjProductId(e.target.value);
                      const prod = products.find(p => p.id === e.target.value);
                      if (prod) {
                        const cur = adjStore === 'HQ' ? prod.stockHQ : adjStore === 'BRANCH_C' ? (prod.stockBranchC || { books: 0, looseTickets: 0 }) : adjStore === 'BRANCH_A' ? prod.stockBranchA : prod.stockBranchB;
                        setAdjActualBooks(cur.books);
                        setAdjActualTickets(cur.looseTickets);
                      }
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                  >
                    {products.map(p => (
                      <option key={p.id} value={p.id}>
                        [{p.gameNo}] 【{p.denomination}元】{p.name} (每本{p.ticketsPerBook}張)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 區間張號自動檢查輸入列 */}
              <div className="p-3 rounded-2xl bg-slate-900 text-white space-y-2">
                <div className="font-bold text-[11px] text-amber-300 flex items-center gap-1.5">
                  <Barcode className="w-3.5 h-3.5 text-emerald-400" />
                  <span>掃描區間張號自動檢查（自動計算實盤剩餘張數與缺失區間）</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    inputMode="text"
                    value={rangeScanStart}
                    onChange={(e) => setRangeScanStart(normalizeImeBarcodeInput(e.target.value))}
                    placeholder="起始條碼 (如 123456-016)"
                    className="sm:col-span-4 px-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded-lg text-xs font-mono text-white"
                  />
                  <input
                    type="text"
                    inputMode="text"
                    value={rangeScanEnd}
                    onChange={(e) => setRangeScanEnd(normalizeImeBarcodeInput(e.target.value))}
                    placeholder="結束條碼 (可留空至本尾)"
                    className="sm:col-span-4 px-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded-lg text-xs font-mono text-white"
                  />
                  <button
                    type="button"
                    disabled={isCheckingRange}
                    onClick={() => handleRunRangeAutoCheck(false)}
                    className="sm:col-span-4 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-lg text-xs cursor-pointer whitespace-nowrap"
                  >
                    {isCheckingRange ? '檢查中...' : '區間自動檢查'}
                  </button>
                </div>
              </div>

              {/* Current System vs Actual Physical count + Missing Ranges & Admin Password Block */}
              {(() => {
                const curProd = products.find(p => p.id === adjProductId);
                const curStock = curProd ? (adjStore === 'HQ' ? curProd.stockHQ : adjStore === 'BRANCH_C' ? (curProd.stockBranchC || { books: 0, looseTickets: 0 }) : adjStore === 'BRANCH_A' ? curProd.stockBranchA : curProd.stockBranchB) : { books: 0, looseTickets: 0 };
                const diffB = adjActualBooks - curStock.books;
                const diffT = adjActualTickets - curStock.looseTickets;
                const diffMoney = curProd ? (diffB * curProd.bookPrice + diffT * curProd.denomination) : 0;
                const hasMismatch = Boolean((rangeCheckResult && !rangeCheckResult.isMatched) || diffB !== 0 || diffT !== 0);

                // 自動推導缺失區間顯示
                const previewMissingRanges: string[] =
                  rangeCheckResult && !rangeCheckResult.isMatched && rangeCheckResult.missingRanges.length > 0
                    ? rangeCheckResult.missingRanges
                    : (() => {
                        if (!curProd || (diffB >= 0 && diffT >= 0)) return [];
                        const prefix = curProd.barcodePrefix || `${curProd.gameNo}01`;
                        const tpb = curProd.ticketsPerBook || 100;
                        const list: string[] = [];
                        if (diffT < 0) {
                          const startN = Math.max(1, adjActualTickets + 1);
                          const endN = Math.min(tpb, startN + Math.abs(diffT) - 1);
                          list.push(
                            startN === endN
                              ? `${prefix}-${String(startN).padStart(3, '0')}`
                              : `${prefix}-${String(startN).padStart(3, '0')} ~ ${prefix}-${String(endN).padStart(3, '0')}`
                          );
                        }
                        if (diffB < 0) {
                          list.push(`${prefix}-001 ~ ${prefix}-${String(tpb).padStart(3, '0')} (短少 ${Math.abs(diffB)} 本)`);
                        }
                        return list;
                      })();

                return (
                  <>
                    <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                      <div className="flex items-center justify-between text-[11px] pb-2 border-b border-slate-200">
                        <span className="text-slate-500 font-bold">目前系統帳面庫存:</span>
                        <span className="font-mono font-bold text-slate-800 tabular-nums">{curStock.books} 本 ＋ {curStock.looseTickets} 散張</span>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">現場實盤整本數</label>
                          <input
                            type="number"
                            min="0"
                            value={adjActualBooks}
                            onChange={(e) => setAdjActualBooks(Number(e.target.value))}
                            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono font-black text-slate-900 text-sm tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">現場實盤散張數</label>
                          <input
                            type="number"
                            min="0"
                            value={adjActualTickets}
                            onChange={(e) => setAdjActualTickets(Number(e.target.value))}
                            className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl font-mono font-black text-slate-900 text-sm tabular-nums"
                          />
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-200 flex items-center justify-between font-mono text-xs tabular-nums">
                        <span className="text-slate-500 font-bold">試算盤差:</span>
                        <div className="text-right">
                          <span className={`font-black ${diffB >= 0 && diffT >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {diffB >= 0 ? `+${diffB}` : diffB} 本 / {diffT >= 0 ? `+${diffT}` : diffT} 張
                          </span>
                          <div className="text-[11px] font-bold text-slate-700">
                            盤差金額: NT$ {diffMoney >= 0 ? `+${diffMoney.toLocaleString()}` : `-${Math.abs(diffMoney).toLocaleString()}`}
                          </div>
                        </div>
                      </div>
                    </div>

                    {hasMismatch && (
                      <div className="p-3.5 rounded-2xl bg-red-950 border border-red-500 text-white space-y-2.5">
                        <div className="flex items-start gap-2">
                          <Lock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-black text-xs text-red-200">
                              強制阻擋：盤點結果與系統庫存不符，需管理員輸入簽核密碼
                            </div>
                            <div className="text-[11px] font-mono text-amber-200 mt-0.5">
                              缺失的彩券區間：{previewMissingRanges.length > 0 ? previewMissingRanges.join('、') : `帳實差異 (${diffB >= 0 ? `+${diffB}` : diffB}本 / ${diffT >= 0 ? `+${diffT}` : diffT}張)`}
                            </div>
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-red-100 mb-1">
                            管理員簽核密碼（必填，驗證通過始可放行寫入）：
                          </label>
                          <input
                            type="password"
                            value={adjAdminPassword}
                            onChange={(e) => setAdjAdminPassword(e.target.value)}
                            placeholder="請輸入總店管理員或該店店長密碼..."
                            className="w-full px-3 py-2 bg-slate-950 border border-red-400 rounded-xl font-mono text-xs text-white focus:outline-none focus:border-amber-300"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">盤差調整原因</label>
                      <select
                        value={adjReason}
                        onChange={(e) => setAdjReason(e.target.value as any)}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800 mb-2"
                      >
                        <option value="STOCKTAKE_VARIANCE">例行實體盤點差異調整 (平帳)</option>
                        <option value="DAMAGED_SCRATCH">刮損破損報損調整</option>
                        <option value="DISPLAY_SAMPLE">門市刮刮樂陳列樣張拆封</option>
                        <option value="SYSTEM_RECONCILE">系統對帳校正</option>
                        <option value="OTHER">其他原因</option>
                      </select>
                      <input
                        type="text"
                        value={adjReasonNote}
                        onChange={(e) => setAdjReasonNote(e.target.value)}
                        placeholder="輸入詳細備註說明..."
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-800"
                      />
                    </div>

                    <div className="pt-2 flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        onClick={() => setIsNewAdjModalOpen(false)}
                        className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={adjSubmitting || (hasMismatch && !adjAdminPassword.trim())}
                        className="px-5 py-2.5 bg-amber-500 hover:bg-amber-600 disabled:bg-slate-300 disabled:text-slate-500 text-slate-950 font-black rounded-xl shadow-sm flex items-center gap-2 cursor-pointer whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {adjSubmitting
                            ? '儲存中...'
                            : hasMismatch && !adjAdminPassword.trim()
                              ? '請輸入管理員密碼解鎖'
                              : '確認調整並寫入流水帳'}
                        </span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </form>
          </div>
        </div>
      )}

      {/* Comprehensive Report Export Center Modal */}
      <ReportExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        sales={sales}
        products={products}
        stores={stores}
        currentUser={currentUser}
        defaultDimension={dimension === 'week' ? 'day' : dimension}
        defaultDate={selectedDate}
        defaultMonth={selectedMonth}
        defaultYear={selectedYear}
        defaultStore={selectedStore}
      />

    </div>
  );
};
