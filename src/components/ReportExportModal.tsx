import React, { useState, useRef } from 'react';
import { toTaipeiDate, formatTaipeiDateTime } from '../utils/taipeiTime';
import { 
  X, 
  Download, 
  FileText, 
  Printer, 
  Check, 
  Calendar, 
  Store as StoreIcon, 
  Layers, 
  DollarSign, 
  TrendingUp, 
  Receipt, 
  Copy, 
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  FileSpreadsheet,
  FileType
} from 'lucide-react';
import { ScratchSale, ScratchProduct, Store, StoreId, UserAccount } from '../types';
import { audioFeedback } from '../utils/audio';
import { canUserViewCostAndProfit } from '../services/permissions';

interface ReportExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  sales: ScratchSale[];
  products: ScratchProduct[];
  stores: Store[];
  currentUser?: UserAccount;
  defaultDimension?: 'day' | 'month' | 'year';
  defaultDate?: string;
  defaultMonth?: string;
  defaultYear?: string;
  defaultStore?: StoreId | 'ALL';
}

export const ReportExportModal: React.FC<ReportExportModalProps> = ({
  isOpen,
  onClose,
  sales,
  products,
  stores,
  currentUser,
  defaultDimension = 'day',
  defaultDate = '2026-08-24',
  defaultMonth = '2026-08',
  defaultYear = '2026',
  defaultStore = 'ALL'
}) => {
  const canSeeProfit = canUserViewCostAndProfit(currentUser);
  const [exportFormat, setExportFormat] = useState<'pdf' | 'csv'>('pdf');
  const [dimension, setDimension] = useState<'day' | 'month' | 'year'>(defaultDimension);
  const [selectedDate, setSelectedDate] = useState<string>(defaultDate);
  const [selectedMonth, setSelectedMonth] = useState<string>(defaultMonth);
  const [selectedYear, setSelectedYear] = useState<string>(defaultYear);
  const [selectedStore, setSelectedStore] = useState<StoreId | 'ALL'>(defaultStore);
  
  // Customization options
  const [includeSummary, setIncludeSummary] = useState(true);
  const [includeItemized, setIncludeItemized] = useState(true);
  const [includePaymentBreakdown, setIncludePaymentBreakdown] = useState(true);
  const [includeSignatures, setIncludeSignatures] = useState(true);
  
  const [isGenerating, setIsGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exportSuccessMsg, setExportSuccessMsg] = useState<string | null>(null);

  const previewRef = useRef<HTMLDivElement>(null);

  if (!isOpen) return null;

  // Filter Sales based on selections
  const periodLabel = dimension === 'day' ? selectedDate : dimension === 'month' ? selectedMonth : `${selectedYear} 年度`;

  const filteredSales = sales.filter(sale => {
    if (sale.status === 'voided') return false;
    if (selectedStore !== 'ALL' && sale.storeId !== selectedStore) return false;
    const saleDateStr = toTaipeiDate(sale.saleDate || '');
    if (dimension === 'day') {
      return saleDateStr.startsWith(selectedDate);
    } else if (dimension === 'month') {
      return saleDateStr.startsWith(selectedMonth);
    } else {
      return saleDateStr.startsWith(selectedYear);
    }
  });

  // Store name helper
  const getStoreName = (sId: StoreId | 'ALL') => {
    if (sId === 'ALL') return '全體門市 (總店 + 分店)';
    if (sId === 'HQ') return '總店（台北總管理處庫房）';
    if (sId === 'BRANCH_C') return '彰化店門市';
    if (sId === 'BRANCH_A') return '朝富店門市';
    if (sId === 'BRANCH_B') return '溪南店門市';
    return sId;
  };

  // Metrics (依各款刮刮樂實際批購折數計算，零誤差)
  const totalRevenue = filteredSales.reduce((acc, s) => acc + s.totalAmount, 0);
  const totalTxCount = filteredSales.length;

  // Aggregate Product Breakdown
  const productSummaryMap = new Map<string, {
    gameNo: string;
    name: string;
    denomination: number;
    wholeBooks: number;
    singleTickets: number;
    totalAmount: number;
    commission: number;
  }>();

  // Aggregate Itemized Records
  const itemizedRecords: Array<{
    saleNo: string;
    saleDate: string;
    storeName: string;
    gameNo: string;
    productName: string;
    denomination: number;
    saleType: string;
    qty: number;
    unitPrice: number;
    totalAmount: number;
    commission: number;
    invoiceNumber: string;
    paymentMethod: string;
    cashier: string;
  }> = [];

  // Payment Breakdown
  const paymentStats = {
    cash: { count: 0, amount: 0 },
    linepay: { count: 0, amount: 0 },
    taiwanpay: { count: 0, amount: 0 },
    credit_card: { count: 0, amount: 0 }
  };

  filteredSales.forEach(sale => {
    const payMethod = (sale.paymentMethod || 'cash') as keyof typeof paymentStats;
    if (paymentStats[payMethod]) {
      paymentStats[payMethod].count += 1;
      paymentStats[payMethod].amount += sale.totalAmount;
    }

    (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
      // Product summary
      const key = item.gameNo;
      if (!productSummaryMap.has(key)) {
        productSummaryMap.set(key, {
          gameNo: item.gameNo,
          name: item.name,
          denomination: item.denomination,
          wholeBooks: 0,
          singleTickets: 0,
          totalAmount: 0,
          commission: 0
        });
      }
      const entry = productSummaryMap.get(key)!;
      if (item.saleType === 'whole_book') {
        entry.wholeBooks += item.qty;
      } else {
        entry.singleTickets += item.qty;
      }
      entry.totalAmount += item.totalAmount;
      const matchedProd = products.find(p => p.id === item.productId || p.gameNo === item.gameNo);
      const rate = typeof matchedProd?.commissionRate === 'number' ? matchedProd.commissionRate : 0.10;
      const comm = (item.saleType === 'general_item' || item.category === 'general_merchandise')
        ? 0
        : Math.round(item.totalAmount * rate);
      entry.commission += comm;

      // Itemized
      itemizedRecords.push({
        saleNo: sale.saleNo,
        saleDate: formatTaipeiDateTime(sale.saleDate, false),
        storeName: getStoreName(sale.storeId),
        gameNo: item.gameNo,
        productName: item.name,
        denomination: item.denomination,
        saleType: item.saleType === 'whole_book' ? '整本批售' : '散張零售',
        qty: item.qty,
        unitPrice: item.unitPrice,
        totalAmount: item.totalAmount,
        commission: comm,
        invoiceNumber: sale.invoiceNumber || '-',
        paymentMethod: sale.paymentMethod === 'linepay' ? 'LINE Pay' : sale.paymentMethod === 'taiwanpay' ? '台灣 Pay' : sale.paymentMethod === 'credit_card' ? '信用卡' : '現金',
        cashier: sale.cashier || '分店人員'
      });
    });
  });

  const totalCommission = itemizedRecords.reduce((acc, r) => acc + r.commission, 0);
  const wholesaleCost = totalRevenue - totalCommission;
  const productBreakdownList = Array.from(productSummaryMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);
  const totalItemsCount = productBreakdownList.reduce((acc, p) => acc + p.wholeBooks + p.singleTickets, 0);

  // 1. Export CSV Handler
  const handleExportCSV = () => {
    try {
      const storeNameClean = getStoreName(selectedStore);
      const fileName = `台灣彩券_${dimension === 'day' ? '日報表' : dimension === 'month' ? '月報表' : '年報表'}_${periodLabel}_${storeNameClean}.csv`;
      
      let csv = '\uFEFF'; // UTF-8 BOM for Excel Chinese support
      
      // Header Section
      csv += `台灣彩券刮刮樂進銷存系統 - ${dimension === 'day' ? '日報表 (Daily Report)' : dimension === 'month' ? '月報表 (Monthly Report)' : '年報表 (Yearly Report)'}\n`;
      csv += `統計區間,${periodLabel}\n`;
      csv += `統計門市,${getStoreName(selectedStore)}\n`;
      csv += `匯出時間,${formatTaipeiDateTime(new Date(), true)} (台灣時間 UTC+8)\n`;
      csv += `匯出人員,總店/分店管理員\n\n`;

      // KPI Summary Section
      csv += `【財務與營收指標彙總】\n`;
      csv += `指標名稱,金額 (NTD) / 數量,說明\n`;
      csv += `當期銷售總額 (Gross Sales),${totalRevenue},全部彩券銷售總額\n`;
      csv += `經銷商佣金利潤,${canSeeProfit ? totalCommission : '權限隱藏'},店家依批購折數毛利收益\n`;
      csv += `彩券批售成本,${canSeeProfit ? wholesaleCost : '權限隱藏'},應付台灣彩券發行機構之批售成本\n`;
      csv += `收銀結帳交易總筆數,${totalTxCount},有效結帳單數\n`;
      csv += `銷售彩券總件數,${totalItemsCount},包含整本與散張總件數\n`;
      csv += `平均交易客單價,${totalTxCount > 0 ? Math.round(totalRevenue / totalTxCount) : 0},每筆結帳平均金額\n\n`;

      // Payment Breakdown Section
      if (includePaymentBreakdown) {
        csv += `【支付管道收款統計】\n`;
        csv += `支付方式,交易筆數,收款金額 (NTD),金額占比 (%)\n`;
        const payList = [
          { name: '現金 (Cash)', data: paymentStats.cash },
          { name: 'LINE Pay', data: paymentStats.linepay },
          { name: '台灣 Pay', data: paymentStats.taiwanpay },
          { name: '信用卡 (Credit Card)', data: paymentStats.credit_card }
        ];
        payList.forEach(p => {
          const ratio = totalRevenue > 0 ? ((p.data.amount / totalRevenue) * 100).toFixed(1) : '0.0';
          csv += `"${p.name}",${p.data.count},${p.data.amount},${ratio}%\n`;
        });
        csv += '\n';
      }

      // Product Summary Section
      if (includeSummary) {
        csv += `【彩券品項銷售彙總分析】\n`;
        csv += `期別,彩券品名,單張面額,整本批售數(本),散張零售數(張),銷售總金額(NTD),佣金利潤,營收貢獻占比(%)\n`;
        productBreakdownList.forEach(p => {
          const ratio = totalRevenue > 0 ? ((p.totalAmount / totalRevenue) * 100).toFixed(1) : '0.0';
          csv += `="${p.gameNo}","${p.name}",${p.denomination},${p.wholeBooks},${p.singleTickets},${p.totalAmount},${canSeeProfit ? p.commission : '***'},${ratio}%\n`;
        });
        csv += `總計,-,-,${productBreakdownList.reduce((acc, p) => acc + p.wholeBooks, 0)},${productBreakdownList.reduce((acc, p) => acc + p.singleTickets, 0)},${totalRevenue},${canSeeProfit ? totalCommission : '***'},100.0%\n\n`;
      }

      // Itemized Transactions Section
      if (includeItemized) {
        csv += `【銷售交易明細流水清單】\n`;
        csv += `銷售單號,銷售時間,門市,期別,彩券品名,面額,銷售型態,數量,單價,總金額,佣金,發票號碼,支付方式,經辦人員\n`;
        itemizedRecords.forEach(r => {
          csv += `"${r.saleNo}","${r.saleDate}","${r.storeName}",="${r.gameNo}","${r.productName}",${r.denomination},"${r.saleType}",${r.qty},${r.unitPrice},${r.totalAmount},${canSeeProfit ? r.commission : '***'},"${r.invoiceNumber}","${r.paymentMethod}","${r.cashier}"\n`;
        });
        csv += '\n';
      }

      // Sign-off verification
      if (includeSignatures) {
        csv += `【官方審核與簽核紀錄】\n`;
        csv += `經辦人員簽章,　\n`;
        csv += `總店財務審核,　\n`;
        csv += `總店管理備查,　\n`;
      }

      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      audioFeedback.playSuccess();
      setExportSuccessMsg(`已成功匯出 CSV 試算表：${fileName}`);
      setTimeout(() => setExportSuccessMsg(null), 4000);
    } catch (err) {
      console.error('CSV Export error', err);
      setExportSuccessMsg('匯出 CSV 失敗，請重試');
      setTimeout(() => setExportSuccessMsg(null), 4000);
    }
  };

  // 2. Export PDF Handler
  const handleExportPDF = async () => {
    if (!previewRef.current) return;
    setIsGenerating(true);
    try {
      const element = previewRef.current;
      const storeNameClean = selectedStore === 'ALL' ? '全體門市' : selectedStore === 'HQ' ? '總店' : selectedStore === 'BRANCH_A' ? '分店A' : '分店B';
      const fileName = `台灣彩券_${dimension === 'day' ? '日報表' : dimension === 'month' ? '月報表' : '年報表'}_${periodLabel}_${storeNameClean}.pdf`;

      // 按下匯出時才動態載入 PDF 與畫面擷取套件，避免首屏或開啟報表頁時預先下載大體積套件
      const [{ default: jsPDF }, { default: html2canvas }] = await Promise.all([
        import('jspdf'),
        import('html2canvas')
      ]);

      // Use html2canvas to capture the high-res element
      const canvas = await html2canvas(element, {
        scale: 2, // high DPI
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff'
      });

      const imgData = canvas.toDataURL('image/png');
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      });

      const imgWidth = 210; // A4 width in mm
      const pageHeight = 297; // A4 height in mm
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      let heightLeft = imgHeight;
      let position = 0;

      pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
      heightLeft -= pageHeight;

      // Handle multi-page if content overflows A4
      while (heightLeft >= 0) {
        position = heightLeft - imgHeight;
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight, undefined, 'FAST');
        heightLeft -= pageHeight;
      }

      pdf.save(fileName);
      audioFeedback.playSuccess();
      setExportSuccessMsg(`已成功下載 PDF 報表文件：${fileName}`);
      setTimeout(() => setExportSuccessMsg(null), 4000);
    } catch (err) {
      console.error('PDF Export Error', err);
      setExportSuccessMsg('產生 PDF 發生錯誤，請改用列印為 PDF 功能');
      setTimeout(() => setExportSuccessMsg(null), 4000);
    } finally {
      setIsGenerating(false);
    }
  };

  // 3. Print Native Handler
  const handlePrint = () => {
    window.print();
  };

  // 4. Copy Summary Text
  const handleCopySummary = () => {
    const text = `【台灣彩券刮刮樂 - ${dimension === 'day' ? '日營收報表' : dimension === 'month' ? '月營收報表' : '年營收報表'}】
區間：${periodLabel}
門市：${getStoreName(selectedStore)}
總銷售額：NT$ ${totalRevenue.toLocaleString()}
${canSeeProfit ? `經銷商批購佣金利潤：NT$ ${totalCommission.toLocaleString()}\n彩券進貨成本：NT$ ${wholesaleCost.toLocaleString()}` : '成本與毛利：(權限管制隱藏)'}
交易筆數：${totalTxCount} 筆
售出件數：${totalItemsCount} 本/張
平均客單價：NT$ ${totalTxCount > 0 ? Math.round(totalRevenue / totalTxCount).toLocaleString() : 0}
產生時間：${new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`;

    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-200">
      <div className="bg-white w-full max-w-5xl rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[92vh] flex flex-col">
        
        {/* Header */}
        <div className="p-4 sm:p-5 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center font-bold text-white shadow-md">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-base sm:text-lg">報表匯出與存檔中心 (Export Center)</h3>
                <span className="bg-blue-500/30 text-blue-200 text-[10px] px-2 py-0.5 rounded-full font-mono font-semibold border border-blue-400/40">
                  CSV / PDF 多格式支援
                </span>
              </div>
              <p className="text-xs text-slate-300">
                可將日/月/年報表匯出為 Excel CSV 或正式 PDF 文件，供外部財務存檔、經銷商核帳與紙本列印。
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-white/10 rounded-xl text-slate-400 hover:text-white transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Success Toast */}
        {exportSuccessMsg && (
          <div className="bg-emerald-600 text-white text-xs px-4 py-2 flex items-center justify-between font-bold animate-in slide-in-from-top-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              <span>{exportSuccessMsg}</span>
            </div>
            <button onClick={() => setExportSuccessMsg(null)} className="text-white/80 hover:text-white">✕</button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          
          {/* Left Column: Configuration Controls (5 cols) */}
          <div className="lg:col-span-4 space-y-4">
            
            {/* 1. Format Choice */}
            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
              <label className="text-xs font-bold text-slate-700 block uppercase tracking-wider">
                1. 選擇匯出格式 (Format)
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExportFormat('pdf')}
                  className={`p-3 rounded-lg border text-left transition flex flex-col gap-1 ${
                    exportFormat === 'pdf'
                      ? 'border-blue-600 bg-blue-50/80 text-blue-900 ring-2 ring-blue-500/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <FileType className={`w-4 h-4 ${exportFormat === 'pdf' ? 'text-blue-600' : 'text-slate-400'}`} />
                    {exportFormat === 'pdf' && <Check className="w-3.5 h-3.5 text-blue-600" />}
                  </div>
                  <div className="font-bold text-xs">PDF 報表文件</div>
                  <div className="text-[10px] text-slate-500">含公版標頭、簽章與彩色列印排版</div>
                </button>

                <button
                  type="button"
                  onClick={() => setExportFormat('csv')}
                  className={`p-3 rounded-lg border text-left transition flex flex-col gap-1 ${
                    exportFormat === 'csv'
                      ? 'border-emerald-600 bg-emerald-50/80 text-emerald-900 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <FileSpreadsheet className={`w-4 h-4 ${exportFormat === 'csv' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    {exportFormat === 'csv' && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                  </div>
                  <div className="font-bold text-xs">Excel / CSV 試算表</div>
                  <div className="text-[10px] text-slate-500">UTF-8 BOM 中文無亂碼，方便二度運算</div>
                </button>
              </div>
            </div>

            {/* 2. Period & Time Controls */}
            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-3">
              <label className="text-xs font-bold text-slate-700 block uppercase tracking-wider">
                2. 統計維度與時間 (Period)
              </label>
              
              {/* Dimension Switcher */}
              <div className="flex items-center bg-white p-1 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setDimension('day')}
                  className={`flex-1 py-1.5 rounded-md text-xs font-bold transition text-center ${
                    dimension === 'day' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  日報表
                </button>
                <button
                  type="button"
                  onClick={() => setDimension('month')}
                  className={`flex-1 py-1.5 rounded-md text-xs font-bold transition text-center ${
                    dimension === 'month' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  月報表
                </button>
                <button
                  type="button"
                  onClick={() => setDimension('year')}
                  className={`flex-1 py-1.5 rounded-md text-xs font-bold transition text-center ${
                    dimension === 'year' ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  年報表
                </button>
              </div>

              {/* Time Picker */}
              <div>
                <label className="text-[11px] font-medium text-slate-500 mb-1 block">區間日期：</label>
                {dimension === 'day' && (
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono font-semibold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  />
                )}
                {dimension === 'month' && (
                  <input
                    type="month"
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono font-semibold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  />
                )}
                {dimension === 'year' && (
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono font-semibold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="2026">2026 年度</option>
                    <option value="2025">2025 年度</option>
                    <option value="2024">2024 年度</option>
                  </select>
                )}
              </div>

              {/* Store Filter */}
              <div>
                <label className="text-[11px] font-medium text-slate-500 mb-1 block">門市範圍：</label>
                <select
                  value={selectedStore}
                  onChange={(e) => setSelectedStore(e.target.value as any)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">全部門市 (總店 + 分店 A/B)</option>
                  <option value="HQ">總店（台北總管理處庫房）</option>
                  <option value="BRANCH_A">分店 A 門市</option>
                  <option value="BRANCH_B">分店 B 門市</option>
                </select>
              </div>
            </div>

            {/* 3. Include Custom Sections */}
            <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2.5">
              <label className="text-xs font-bold text-slate-700 block uppercase tracking-wider">
                3. 報表包含模組 (Content Modules)
              </label>
              
              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeSummary}
                  onChange={(e) => setIncludeSummary(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                />
                <span className="font-semibold">彩券品項彙總分析表 ({productBreakdownList.length} 種品項)</span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeItemized}
                  onChange={(e) => setIncludeItemized(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                />
                <span className="font-semibold">收銀交易流水明細表 ({itemizedRecords.length} 筆流水)</span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includePaymentBreakdown}
                  onChange={(e) => setIncludePaymentBreakdown(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                />
                <span className="font-semibold">多元支付管道統計 (現金 / 行動支付)</span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeSignatures}
                  onChange={(e) => setIncludeSignatures(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                />
                <span className="font-semibold">官方三級審核與主管簽核章欄位</span>
              </label>
            </div>

            {/* Action Buttons Box */}
            <div className="space-y-2 pt-1">
              {exportFormat === 'pdf' ? (
                <button
                  type="button"
                  onClick={handleExportPDF}
                  disabled={isGenerating || filteredSales.length === 0}
                  className="w-full py-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 shadow-md"
                >
                  {isGenerating ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>正在渲染產出高解析度 PDF...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4" />
                      <span>下載正式 PDF 報表文件 (.pdf)</span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleExportCSV}
                  disabled={filteredSales.length === 0}
                  className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 shadow-md"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>下載 Excel / CSV 數據試算表 (.csv)</span>
                </button>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handlePrint}
                  className="py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 border border-slate-200"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-600" />
                  <span>列印 / 預覽 (Print)</span>
                </button>

                <button
                  type="button"
                  onClick={handleCopySummary}
                  className="py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 border border-slate-200"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-emerald-700">已複製摘要</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-slate-600" />
                      <span>複製營收摘要</span>
                    </>
                  )}
                </button>
              </div>

              {filteredSales.length === 0 && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-800 text-[11px] text-center font-medium">
                  ⚠️ 所選時間區間內查無任何銷售交易紀錄
                </div>
              )}
            </div>

          </div>

          {/* Right Column: Live Printable Document Preview (8 cols) */}
          <div className="lg:col-span-8 bg-slate-100/70 p-3 sm:p-4 rounded-xl border border-slate-200 overflow-hidden flex flex-col">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  即時文件排版預覽 (Live Document Preview)
                </span>
                <span className="text-[10px] bg-slate-200 text-slate-700 px-2 py-0.5 rounded font-mono font-medium">
                  A4 格式標準
                </span>
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {filteredSales.length} 筆單據・{productBreakdownList.length} 種彩券品項
              </div>
            </div>

            {/* Printable Container */}
            <div className="flex-1 overflow-y-auto max-h-[600px] bg-white rounded-lg shadow-sm border border-slate-200 p-6 sm:p-8 font-sans space-y-6" ref={previewRef}>
              
              {/* Document Header */}
              <div className="border-b-2 border-slate-900 pb-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs bg-slate-900 text-white px-2.5 py-0.5 rounded font-mono font-bold tracking-wider">
                        TAIWAN LOTTERY OFFICIAL
                      </span>
                      <span className="text-xs bg-blue-100 text-blue-800 px-2 py-0.5 rounded font-bold font-mono">
                        {dimension.toUpperCase()} REPORT
                      </span>
                    </div>
                    <h2 className="text-xl font-black text-slate-900 mt-1">
                      台灣彩券刮刮樂進銷存 - {dimension === 'day' ? '每日營收結算報表' : dimension === 'month' ? '每月營收結算報表' : '年度綜合營收報表'}
                    </h2>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">
                      統計期別：{periodLabel} ｜ 報表編號：RPT-{Date.now().toString().slice(-8)}
                    </p>
                  </div>

                  <div className="text-left sm:text-right">
                    <div className="text-[11px] text-slate-500 font-medium">統計結算門市</div>
                    <div className="text-sm font-bold text-slate-900">
                      {getStoreName(selectedStore)}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                      產表時間：{new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}
                    </div>
                  </div>
                </div>
              </div>

              {/* Financial KPI Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div>
                  <div className="text-slate-500 text-[11px] font-medium">當期總銷售額 (Revenue)</div>
                  <div className="text-base sm:text-lg font-black text-blue-700 font-mono mt-0.5">
                    NT$ {totalRevenue.toLocaleString()}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 text-[11px] font-medium">經銷商批購佣金收益</div>
                  <div className="text-base sm:text-lg font-black text-emerald-700 font-mono mt-0.5 tabular-nums">
                    {canSeeProfit ? `NT$ ${totalCommission.toLocaleString()}` : '權限隱藏'}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 text-[11px] font-medium">批售進貨成本</div>
                  <div className="text-base sm:text-lg font-black text-slate-800 font-mono mt-0.5 tabular-nums">
                    {canSeeProfit ? `NT$ ${wholesaleCost.toLocaleString()}` : '權限隱藏'}
                  </div>
                </div>

                <div>
                  <div className="text-slate-500 text-[11px] font-medium">結帳筆數 / 售出品項</div>
                  <div className="text-base sm:text-lg font-black text-purple-700 font-mono mt-0.5">
                    {totalTxCount} 筆 / {totalItemsCount} 件
                  </div>
                </div>
              </div>

              {/* Payment Method Breakdown Box */}
              {includePaymentBreakdown && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                    <Receipt className="w-3.5 h-3.5 text-slate-500" />
                    <span>多元支付方式統計彙總</span>
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                      <div className="text-slate-500 text-[11px]">現金 Cash</div>
                      <div className="font-mono font-bold text-slate-900 mt-0.5">NT$ {paymentStats.cash.amount.toLocaleString()}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{paymentStats.cash.count} 筆</div>
                    </div>
                    <div className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/50">
                      <div className="text-emerald-800 text-[11px]">LINE Pay</div>
                      <div className="font-mono font-bold text-emerald-900 mt-0.5">NT$ {paymentStats.linepay.amount.toLocaleString()}</div>
                      <div className="text-[10px] text-emerald-700 font-mono">{paymentStats.linepay.count} 筆</div>
                    </div>
                    <div className="p-2.5 rounded-lg border border-indigo-200 bg-indigo-50/50">
                      <div className="text-indigo-800 text-[11px]">台灣 Pay</div>
                      <div className="font-mono font-bold text-indigo-900 mt-0.5">NT$ {paymentStats.taiwanpay.amount.toLocaleString()}</div>
                      <div className="text-[10px] text-indigo-700 font-mono">{paymentStats.taiwanpay.count} 筆</div>
                    </div>
                    <div className="p-2.5 rounded-lg border border-purple-200 bg-purple-50/50">
                      <div className="text-purple-800 text-[11px]">信用卡</div>
                      <div className="font-mono font-bold text-purple-900 mt-0.5">NT$ {paymentStats.credit_card.amount.toLocaleString()}</div>
                      <div className="text-[10px] text-purple-700 font-mono">{paymentStats.credit_card.count} 筆</div>
                    </div>
                  </div>
                </div>
              )}

              {/* Product Breakdown Table */}
              {includeSummary && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center justify-between">
                    <span>彩券品項銷售統計表</span>
                    <span className="text-[11px] text-slate-400 font-mono font-normal">依銷售金額由高至低排序</span>
                  </h4>
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 font-bold">
                          <th className="p-2">期別</th>
                          <th className="p-2">彩券名稱</th>
                          <th className="p-2 text-center">面額</th>
                          <th className="p-2 text-center">整本/散張</th>
                          <th className="p-2 text-right">銷售額</th>
                          {canSeeProfit && <th className="p-2 text-right">佣金</th>}
                          <th className="p-2 text-center">占比</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {productBreakdownList.length === 0 ? (
                          <tr>
                            <td colSpan={canSeeProfit ? 7 : 6} className="p-4 text-center text-slate-400">尚無銷售紀錄</td>
                          </tr>
                        ) : (
                          productBreakdownList.map(p => {
                            const ratio = totalRevenue > 0 ? ((p.totalAmount / totalRevenue) * 100).toFixed(1) : '0.0';
                            return (
                              <tr key={p.gameNo} className="hover:bg-slate-50">
                                <td className="p-2 font-mono font-bold text-slate-900">{p.gameNo}</td>
                                <td className="p-2 font-bold text-slate-900">{p.name}</td>
                                <td className="p-2 text-center font-mono tabular-nums">${p.denomination}</td>
                                <td className="p-2 text-center font-mono text-slate-700 tabular-nums">
                                  {p.wholeBooks > 0 ? `${p.wholeBooks}本 ` : ''}
                                  {p.singleTickets > 0 ? `${p.singleTickets}張` : ''}
                                  {p.wholeBooks === 0 && p.singleTickets === 0 ? '-' : ''}
                                </td>
                                <td className="p-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                                  NT$ {p.totalAmount.toLocaleString()}
                                </td>
                                {canSeeProfit && (
                                  <td className="p-2 text-right font-mono font-bold text-emerald-700 tabular-nums">
                                    NT$ {p.commission.toLocaleString()}
                                  </td>
                                )}
                                <td className="p-2 text-center font-mono font-bold text-slate-700 tabular-nums">
                                  {ratio}%
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-100 border-t border-slate-300 font-bold text-slate-900">
                          <td colSpan={4} className="p-2 text-right">品項總計：</td>
                          <td className="p-2 text-right font-mono text-blue-700 tabular-nums">NT$ {totalRevenue.toLocaleString()}</td>
                          {canSeeProfit && (
                            <td className="p-2 text-right font-mono text-emerald-700 tabular-nums">NT$ {totalCommission.toLocaleString()}</td>
                          )}
                          <td className="p-2 text-center font-mono tabular-nums">100%</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}

              {/* Itemized Transactions Table */}
              {includeItemized && itemizedRecords.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center justify-between">
                    <span>收銀交易流水明細 ({itemizedRecords.length} 筆)</span>
                    <span className="text-[11px] text-slate-400 font-mono font-normal">前 15 筆摘要列出</span>
                  </h4>
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left border-collapse text-[10px]">
                      <thead>
                        <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 font-bold">
                          <th className="p-2">單號 / 時間</th>
                          <th className="p-2">門市</th>
                          <th className="p-2">彩券品項</th>
                          <th className="p-2 text-center">型態</th>
                          <th className="p-2 text-right">金額</th>
                          <th className="p-2">發票 / 支付</th>
                          <th className="p-2">經辦</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {itemizedRecords.slice(0, 15).map((r, idx) => (
                          <tr key={idx}>
                            <td className="p-2">
                              <span className="font-mono font-bold text-slate-900">{r.saleNo}</span>
                              <div className="text-[9px] text-slate-400 font-mono">{r.saleDate}</div>
                            </td>
                            <td className="p-2 font-semibold text-slate-700">{r.storeName}</td>
                            <td className="p-2">
                              <div className="font-bold text-slate-900">{r.productName}</div>
                              <div className="text-[9px] text-slate-400 font-mono">{r.gameNo} (${r.denomination}) × {r.qty}</div>
                            </td>
                            <td className="p-2 text-center font-medium text-slate-700">{r.saleType}</td>
                            <td className="p-2 text-right font-mono font-bold text-slate-900">NT$ {r.totalAmount.toLocaleString()}</td>
                            <td className="p-2">
                              <span className="font-mono text-slate-700">{r.invoiceNumber}</span>
                              <div className="text-[9px] text-slate-400">{r.paymentMethod}</div>
                            </td>
                            <td className="p-2 text-slate-700">{r.cashier}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Official 3-tier Signatures */}
              {includeSignatures && (
                <div className="pt-4 border-t border-slate-300 grid grid-cols-3 gap-4 text-center text-[11px] text-slate-500 font-mono">
                  <div className="border-t border-slate-300 pt-2">
                    <div>經辦人員簽章</div>
                    <div className="mt-4 font-sans font-bold text-slate-900 text-xs">
                      　
                    </div>
                  </div>
                  <div className="border-t border-slate-300 pt-2">
                    <div>總店財務審核</div>
                    <div className="mt-4 font-sans font-bold text-slate-900 text-xs">
                      　
                    </div>
                  </div>
                  <div className="border-t border-slate-300 pt-2">
                    <div>總店管理備查</div>
                    <div className="mt-4 font-sans font-bold text-slate-900 text-xs">
                      　
                    </div>
                  </div>
                </div>
              )}

              {/* Watermark / Footer */}
              <div className="pt-2 text-center text-[10px] text-slate-400 font-mono border-t border-slate-100 flex items-center justify-between">
                <span>台灣彩券刮刮樂進銷存管理系統・系統自動產製</span>
                <span>頁次：1 / 1 ｜ 驗證碼：VAL-{Date.now().toString(36).toUpperCase()}</span>
              </div>

            </div>
          </div>

        </div>

      </div>
    </div>
  );
};
