import { taipeiIso } from '../utils/taipeiTime';
import React, { useState, useEffect, useRef } from 'react';
import {
  Ticket,
  Maximize2,
  Minimize2,
  ExternalLink,
  Barcode,
  CheckCircle,
  Sparkles,
  Coins,
  Banknote,
  CreditCard,
  Layers,
  ShoppingBag,
  Store,
  Clock,
  Volume2,
  VolumeX,
  Tv,
  ArrowRight,
  Gift,
  HelpCircle,
  Check,
  RotateCcw
} from 'lucide-react';
import { ScratchProduct, ScratchSaleItem, UserAccount } from '../types';
import { 
  CustomerDisplayState, 
  customerDisplaySync, 
  calculateCustomerCartStats 
} from '../services/customerDisplaySync';
import { soundManager } from '../utils/audio';
import { parseTaiwanLotteryBarcode, normalizeImeBarcodeCharacters } from '../utils/scratchBarcodeRules';
import { api } from '../services/api';

interface CustomerDisplayViewProps {
  products: ScratchProduct[];
  isStandalone?: boolean;
  currentUser?: UserAccount;
  lastScannedBarcode?: string | null;
  onPopOut?: () => void;
  onCloseStandalone?: () => void;
}

export const CustomerDisplayView: React.FC<CustomerDisplayViewProps> = ({
  products,
  isStandalone = false,
  currentUser,
  lastScannedBarcode,
  onPopOut,
  onCloseStandalone
}) => {
  const [displayState, setDisplayState] = useState<CustomerDisplayState>(() =>
    customerDisplaySync.getInitialState()
  );
  const [currentTime, setCurrentTime] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [scanMessage, setScanMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // USB Barcode Scanner buffer & dedupe guard
  const barcodeBufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);
  const lastHandledScanRef = useRef<{ code: string; ts: number }>({ code: '', ts: 0 });

  // Clock timer
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(
        now.toLocaleDateString('zh-TW', {
          timeZone: 'Asia/Taipei',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          weekday: 'narrow'
        }) +
          ' ' +
          now.toLocaleTimeString('zh-TW', {
            timeZone: 'Asia/Taipei',
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          })
      );
    };

    updateTime();
    const timer = setInterval(updateTime, 1000);
    return () => clearInterval(timer);
  }, []);

  // Subscribe to Cross-Window Customer Display Sync
  useEffect(() => {
    const unsubscribe = customerDisplaySync.subscribe((newState) => {
      setDisplayState(newState);
      if (soundEnabled && newState.cartItems.length > 0) {
        soundManager.playBeep();
      }
    });

    return () => {
      unsubscribe();
    };
  }, [soundEnabled]);

  // Global Hardware USB Barcode Scanner Keypress Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is typing in standard inputs
      const targetTag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (targetTag === 'input' || targetTag === 'textarea' || targetTag === 'select') {
        return;
      }

      const now = Date.now();
      const diff = now - lastKeyTimeRef.current;
      lastKeyTimeRef.current = now;

      if (e.key === 'Enter') {
        if (barcodeBufferRef.current.length >= 3) {
          handleBarcodeScanned(barcodeBufferRef.current);
        }
        barcodeBufferRef.current = '';
      } else if (e.key.length === 1) {
        // If keys arrive rapidly (< 60ms), it's likely a hardware barcode scanner
        if (diff > 120 && barcodeBufferRef.current.length > 0) {
          barcodeBufferRef.current = '';
        }
        barcodeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [products, displayState]);

  // Sync scans captured by global hardwareService in embedded tab mode
  useEffect(() => {
    if (lastScannedBarcode && lastScannedBarcode.trim()) {
      handleBarcodeScanned(lastScannedBarcode);
    }
  }, [lastScannedBarcode]);

  // Handle Barcode Scanned directly on Customer Display
  const handleBarcodeScanned = (code: string) => {
    const clean = normalizeImeBarcodeCharacters(code || '').trim();
    if (!clean) return;

    const nowMs = Date.now();
    if (lastHandledScanRef.current.code === clean && nowMs - lastHandledScanRef.current.ts < 350) {
      return;
    }
    lastHandledScanRef.current = { code: clean, ts: nowMs };

    // 1. Broadcast to main POS Cashier window
    customerDisplaySync.sendBarcodeScanned(clean);

    // 2. Check realtime sold / duplicate status first
    const storeId = currentUser?.storeId || 'BRANCH_A';
    const soldCheck = api.checkBarcodeSoldStatusRealtime(clean, {
      storeId,
      currentCartItems: displayState.cartItems,
      saleType: 'single_ticket'
    });
    if (soldCheck.isBlocked) {
      setScanMessage({
        type: 'err',
        text: soldCheck.message
      });
      if (soundEnabled) soundManager.playSoldTicketAlarm();
      setBarcodeInput('');
      setTimeout(() => setScanMessage(null), 5000);
      return;
    }

    // 3. Resolve barcode via full inventory & activeBookInventory engine (supports 10-digit 0038460037 -> 038460-037)
    const parsed = parseTaiwanLotteryBarcode(clean, products);
    const resolved = api.resolveInboundLotteryByBarcode(clean, 'single_ticket', currentUser?.storeId);

    if (resolved.matched && resolved.product) {
      const matched = resolved.product;
      const todayIso = taipeiIso().slice(0, 10);
      if (matched.status === 'discontinued' || (matched.redemptionEndDate && matched.redemptionEndDate < todayIso)) {
        setScanMessage({
          type: 'err',
          text: `【期數防呆阻擋】[${matched.name} (期別: ${matched.gameNo})] 已下市或逾越截止日 (${matched.redemptionEndDate})，禁止結帳！`
        });
        if (soundEnabled) soundManager.playError();
        setBarcodeInput('');
        setTimeout(() => setScanMessage(null), 5000);
        return;
      }

      if (soundEnabled) soundManager.playBeep();
      const isSingleTicket =
        (parsed.ticketNo !== undefined && parsed.ticketNo > 1) || resolved.saleType === 'single_ticket';
      const saleType = isSingleTicket ? 'single_ticket' : 'whole_book';
      const unitPrice = saleType === 'whole_book' ? matched.bookPrice : matched.denomination;

      setScanMessage({
        type: 'ok',
        text: `已掃描 [第 ${matched.gameNo} 期 ${matched.name}] (${saleType === 'whole_book' ? `整本 ${matched.ticketsPerBook} 張` : `散張 ${resolved.ticketSerial || parsed.standardTicketCode}`} $${unitPrice.toLocaleString()} 元)`
      });

      const existingIdx = displayState.cartItems.findIndex(
        (i) => i.productId === matched.id && i.saleType === saleType
      );

      let updatedCart: ScratchSaleItem[];
      if (existingIdx !== -1) {
        updatedCart = [...displayState.cartItems];
        updatedCart[existingIdx] = {
          ...updatedCart[existingIdx],
          qty: updatedCart[existingIdx].qty + 1,
          totalAmount: (updatedCart[existingIdx].qty + 1) * updatedCart[existingIdx].unitPrice
        };
      } else {
        updatedCart = [
          ...displayState.cartItems,
          {
            productId: matched.id,
            gameNo: matched.gameNo,
            name: matched.name,
            denomination: matched.denomination,
            barcode: parsed.standardTicketCode || matched.barcode,
            saleType,
            qty: 1,
            unitPrice,
            totalAmount: unitPrice,
            bookSerial: resolved.bookSerial || parsed.bookSerial,
            ticketSerial: saleType === 'single_ticket' ? (resolved.ticketSerial || parsed.standardTicketCode) : undefined
          }
        ];
      }

      const nextState = calculateCustomerCartStats(
        updatedCart,
        displayState.paymentMethod,
        displayState.cashReceived,
        displayState.storeName,
        displayState.cashierName
      );
      setDisplayState(nextState);
      customerDisplaySync.publishState(nextState);
    } else if (resolved.errorReason === 'BOOK_NOT_INBOUND_OR_UNBOUND_GAME') {
      setScanMessage({
        type: 'err',
        text: `已讀取台彩券號 [${resolved.standardTicketCode || clean}]，此本號 (${resolved.bookSerial}) 尚未綁定期別入庫，請洽店員於收銀台綁定期別！`
      });
      if (soundEnabled) soundManager.playError();
    } else if (resolved.errorReason === 'NON_LOTTERY_BARCODE') {
      setScanMessage({
        type: 'err',
        text: `條碼 [${clean}] 為一般零售商品條碼，非台彩刮刮樂券號！`
      });
      if (soundEnabled) soundManager.playError();
    } else {
      setScanMessage({
        type: 'err',
        text: `無法識別條碼 [${clean}]，請確認台彩標準券號（如 038460-037 / 0038460037）或洽店員`
      });
      if (soundEnabled) soundManager.playError();
    }

    setBarcodeInput('');
    setTimeout(() => setScanMessage(null), 5000);
  };

  // Fullscreen toggle
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
        setIsFullscreen(false);
      }
    }
  };

  // Open Pop-out Window
  const handleOpenPopout = () => {
    if (onPopOut) {
      onPopOut();
      return;
    }
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.set('view', 'customer-display');
    const link = document.createElement('a');
    link.href = currentUrl.toString();
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.click();
  };

  // Quick Simulation Test Barcodes (依據台彩官方樣張標準格式 123456-001 與面額規則)
  const sampleBarcodes = [
    { label: '$100 錢進888 (附檔樣張 100張)', code: '123456-001', denom: 100 },
    { label: '$100 錢進888 (散張券號)', code: '123456-025', denom: 100 },
    { label: '$2000 超級紅包 (整本19張)', code: '082401-001', denom: 2000 },
    { label: '$1000 大富翁 (整本25張)', code: '082501-001', denom: 1000 },
    { label: '$500 五路財神 (整本50張)', code: '082601-001', denom: 500 },
    { label: '$200 年終獎金 (整本100張)', code: '082901-001', denom: 200 }
  ];

  const hasItems = displayState.cartItems.length > 0;
  const isCompleted = displayState.status === 'completed';

  return (
    <div className={`flex flex-col bg-slate-950 text-slate-100 select-none ${
      isStandalone ? 'min-h-screen' : 'h-[calc(100vh-100px)] rounded-2xl overflow-hidden border border-slate-800 shadow-2xl'
    }`}>
      
      {/* Top Header Bar / Status Bar */}
      <header className="bg-slate-900/95 border-b border-slate-800 px-4 py-3 flex items-center justify-between gap-3 shadow-md shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-amber-500 rounded-xl flex items-center justify-center font-black text-slate-950 shadow-md shadow-amber-500/30">
            <Ticket className="w-5 h-5 text-slate-950" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-extrabold text-sm sm:text-base text-white tracking-wide">
                台灣彩券 門市客戶專屬結帳螢幕
              </h1>
              <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 rounded-full text-[11px] font-bold flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                外接顯示器副屏連線中
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-mono flex items-center gap-3 mt-0.5">
              <span>門市：<strong className="text-slate-200 font-sans">{displayState.storeName || currentUser?.storeName || '總店'}</strong></span>
              <span>收銀專員：<strong className="text-slate-200 font-sans">{displayState.cashierName || currentUser?.name || '收銀台'}</strong></span>
            </p>
          </div>
        </div>

        {/* Right Tools & Live Clock */}
        <div className="flex items-center gap-2.5">
          <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 bg-slate-800/80 border border-slate-700/60 rounded-xl text-xs font-mono text-amber-300">
            <Clock className="w-3.5 h-3.5 text-amber-400" />
            <span>{currentTime}</span>
          </div>

          <button
            onClick={() => setSoundEnabled(!soundEnabled)}
            className={`p-2 rounded-xl border transition cursor-pointer ${
              soundEnabled
                ? 'bg-slate-800 border-slate-700 text-slate-200 hover:text-white'
                : 'bg-rose-950/60 border-rose-800 text-rose-300'
            }`}
            title={soundEnabled ? '提示音已開啟' : '提示音已靜音'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          {!isStandalone && (
            <button
              onClick={handleOpenPopout}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 shadow-sm active:scale-95 cursor-pointer"
              title="將客顯獨立彈出至外接第二螢幕 / 客戶顯示器"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>外接副屏獨立開窗</span>
            </button>
          )}

          <button
            onClick={toggleFullscreen}
            className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl border border-slate-700 transition cursor-pointer"
            title={isFullscreen ? '退出全螢幕' : '全螢幕外接顯示 (F11)'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Marquee / Festive Winning Announcement Banner */}
      <div className="bg-gradient-to-r from-amber-600 via-amber-500 to-amber-600 text-slate-950 px-4 py-1.5 text-xs font-bold flex items-center justify-between shadow-inner shrink-0">
        <div className="flex items-center gap-2 truncate">
          <Sparkles className="w-4 h-4 text-slate-950 shrink-0" />
          <span className="font-extrabold uppercase tracking-wide">台彩快報：</span>
          <span className="truncate">
            賀！本店持續開出百萬大獎！「2,000萬超級紅包」熱銷中，祝您喜中頭獎、財運亨通！
          </span>
        </div>
        <div className="hidden sm:flex items-center gap-2 shrink-0 text-[11px] font-mono font-bold bg-amber-700/30 px-2 py-0.5 rounded-md">
          <span>刷條碼機即時連線</span>
        </div>
      </div>

      {/* Main Content Layout */}
      <div className="flex-1 p-3 sm:p-5 overflow-y-auto space-y-4">
        
        {/* HERO SECTION: Huge Total Purchase Amount & Summary Stats */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          
          {/* Giant Total Purchase Amount Banner (8 Cols) */}
          <div className="lg:col-span-8 bg-gradient-to-br from-slate-900 via-slate-850 to-slate-900 border-2 border-amber-500/40 rounded-3xl p-5 sm:p-6 shadow-2xl relative overflow-hidden flex flex-col justify-between">
            <div className="absolute -top-10 -right-10 w-48 h-48 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
            
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full font-bold text-xs">
                  客戶購買結帳總金額
                </span>
                <span className="text-slate-400 text-xs font-mono">
                  {hasItems ? `共 ${displayState.cartItems.length} 項彩券明細` : '等待商品刷入...'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-bold">
                <Coins className="w-4 h-4" />
                <span>實時同步計算中</span>
              </div>
            </div>

            {/* Giant Currency Typography */}
            <div className="my-4 sm:my-6 flex items-baseline gap-3">
              <span className="text-2xl sm:text-4xl font-extrabold text-amber-400 font-mono tracking-tight">
                NT$
              </span>
              <span className="text-5xl sm:text-7xl font-black text-white font-mono tracking-wider drop-shadow-md">
                {displayState.totalAmount.toLocaleString()}
              </span>
              <span className="text-sm sm:text-base text-slate-400 font-medium ml-1">
                元整
              </span>
            </div>

            {/* Bottom Overview Breakdown Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-3 border-t border-slate-800">
              <div className="bg-slate-800/80 p-2.5 rounded-2xl border border-slate-700/60">
                <div className="text-[11px] text-slate-400 font-medium">總彩券張數</div>
                <div className="text-xl font-black text-emerald-400 font-mono mt-0.5">
                  {displayState.totalTicketsCount} <span className="text-xs text-slate-400 font-normal">張</span>
                </div>
              </div>

              <div className="bg-slate-800/80 p-2.5 rounded-2xl border border-slate-700/60">
                <div className="text-[11px] text-slate-400 font-medium">購買整本數</div>
                <div className="text-xl font-black text-blue-400 font-mono mt-0.5">
                  {displayState.totalBooksCount} <span className="text-xs text-slate-400 font-normal">本</span>
                </div>
              </div>

              <div className="bg-slate-800/80 p-2.5 rounded-2xl border border-slate-700/60">
                <div className="text-[11px] text-slate-400 font-medium">散張零售數</div>
                <div className="text-xl font-black text-purple-400 font-mono mt-0.5">
                  {displayState.totalLooseCount} <span className="text-xs text-slate-400 font-normal">張</span>
                </div>
              </div>

              <div className="bg-slate-800/80 p-2.5 rounded-2xl border border-slate-700/60">
                <div className="text-[11px] text-slate-400 font-medium">面額種類</div>
                <div className="text-xl font-black text-amber-300 font-mono mt-0.5">
                  {displayState.denominationBreakdown.length} <span className="text-xs text-slate-400 font-normal">種</span>
                </div>
              </div>
            </div>
          </div>

          {/* Payment & Change Box (4 Cols) */}
          <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl flex flex-col justify-between space-y-4">
            <div>
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <Banknote className="w-4 h-4 text-emerald-400" />
                  付款與找零狀態
                </span>
                <span className="text-[11px] px-2.5 py-0.5 bg-emerald-950/80 border border-emerald-700/50 rounded-md font-mono text-emerald-300 font-bold">
                  現金支付 (Cash Only)
                </span>
              </div>

              <div className="space-y-3 mt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">應付總額：</span>
                  <span className="font-mono font-bold text-slate-200 text-sm">
                    ${displayState.totalAmount.toLocaleString()}
                  </span>
                </div>

                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">客戶實付金額：</span>
                  <span className="font-mono font-bold text-blue-400 text-base">
                    {typeof displayState.cashReceived === 'number' && displayState.cashReceived > 0
                      ? `$${displayState.cashReceived.toLocaleString()}`
                      : '尚未收取'}
                  </span>
                </div>

                <div className="p-3 bg-emerald-950/40 border border-emerald-500/40 rounded-2xl flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-300">應找零錢：</span>
                  <span className="font-mono text-2xl font-black text-emerald-400">
                    ${displayState.changeDue.toLocaleString()}
                  </span>
                </div>
              </div>
            </div>

            {/* Sale Status Pill / Animation */}
            {isCompleted ? (
              <div className="p-3 bg-emerald-600/30 border border-emerald-500/50 rounded-2xl text-center space-y-1 animate-pulse">
                <div className="flex items-center justify-center gap-1.5 text-emerald-300 font-bold text-xs">
                  <CheckCircle className="w-4 h-4 text-emerald-400" />
                  <span>交易結帳成功！感謝您的購買！</span>
                </div>
                <div className="text-[11px] text-emerald-200">
                  祝您幸運中大獎，喜迎億萬富翁！🎉
                </div>
              </div>
            ) : hasItems ? (
              <div className="p-2.5 bg-slate-800/80 rounded-2xl text-center text-xs text-slate-300">
                店員刷碼中，核對完成請將款項交由收銀員
              </div>
            ) : (
              <div className="p-2.5 bg-slate-800/80 rounded-2xl text-center text-xs text-slate-400">
                歡迎光臨！請將彩券置於櫃台刷碼結帳
              </div>
            )}
          </div>

        </div>

        {/* SECTION: 各式彩券張數分類統計網格 (Denomination Breakdown Grid) */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs sm:text-sm font-bold text-slate-200 flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-400" />
              <span>各式彩券張數即時統計明細（依面額與標準張數自動展開）：</span>
            </h2>
            <span className="text-[11px] text-slate-400 font-mono">
              整本每本張數：2000元(19張) / 1000元(25張) / 500元(50張) / 100~300元(100張)
            </span>
          </div>

          {displayState.denominationBreakdown.length === 0 ? (
            <div className="p-6 bg-slate-850/50 rounded-2xl border border-dashed border-slate-700/80 text-center text-slate-400 text-xs">
              目前購物車暫無彩券，刷入彩券條碼後將在此即時分類統計各式面額張數
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {displayState.denominationBreakdown.map((item) => {
                const isHighDenom = item.denomination >= 1000;
                return (
                  <div
                    key={item.denomination}
                    className={`p-3.5 rounded-2xl border transition-all ${
                      isHighDenom
                        ? 'bg-gradient-to-br from-amber-950/40 to-slate-900 border-amber-500/40 shadow-sm'
                        : 'bg-slate-850 border-slate-700/80'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`px-2 py-0.5 rounded-lg font-mono font-black text-xs ${
                        item.denomination === 2000 ? 'bg-amber-500 text-slate-950' :
                        item.denomination === 1000 ? 'bg-blue-500 text-white' :
                        item.denomination === 500 ? 'bg-purple-500 text-white' :
                        'bg-emerald-600 text-white'
                      }`}>
                        ${item.denomination} 元面額
                      </span>

                      <span className="text-xs font-mono font-bold text-amber-300">
                        ${item.totalAmount.toLocaleString()}
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-1 font-mono text-xs">
                      <div className="flex items-center justify-between text-slate-300">
                        <span className="text-slate-400 text-[11px]">總計張數：</span>
                        <strong className="text-emerald-400 font-bold text-sm">
                          {item.totalTickets} 張
                        </strong>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-700/40">
                        <span>整本：<strong className="text-slate-200">{item.booksCount} 本</strong> ({item.ticketsInBooks} 張)</span>
                        <span>散張：<strong className="text-slate-200">{item.looseCount} 張</strong></span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* SECTION: Itemized Cart / Scratch Ticket Scanned List */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs sm:text-sm font-bold text-slate-200 flex items-center gap-2">
              <ShoppingBag className="w-4 h-4 text-emerald-400" />
              <span>客戶購買彩券明細清單：</span>
            </h2>
            <span className="text-xs text-slate-400 font-mono">
              共 {displayState.cartItems.length} 項品項
            </span>
          </div>

          {displayState.cartItems.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-3 bg-slate-850/40 rounded-2xl border border-slate-800">
              <div className="w-12 h-12 rounded-2xl bg-slate-800 flex items-center justify-center mx-auto text-slate-500">
                <Ticket className="w-6 h-6" />
              </div>
              <p className="text-xs text-slate-400">
                結帳清單目前為空。店員於收銀機刷碼或於下方輸入條碼，畫面將立即同步顯示。
              </p>
            </div>
          ) : (
            <div className="border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-800/80 text-slate-400 font-semibold border-b border-slate-700">
                    <tr>
                      <th className="py-2.5 px-3">項次</th>
                      <th className="py-2.5 px-3">期別 / 彩券名稱</th>
                      <th className="py-2.5 px-3 text-center">單張面額</th>
                      <th className="py-2.5 px-3 text-center">購買類型</th>
                      <th className="py-2.5 px-3 text-center">數量</th>
                      <th className="py-2.5 px-3 text-right">單價</th>
                      <th className="py-2.5 px-3 text-right">小計金額</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 font-mono">
                    {displayState.cartItems.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-800/40 transition">
                        <td className="py-2.5 px-3 text-slate-500 font-bold">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-sans">
                          <div className="font-bold text-white flex items-center gap-1.5">
                            <span className="px-1.5 py-0.2 bg-slate-800 rounded text-[10px] text-amber-400 font-mono">
                              #{item.gameNo}
                            </span>
                            <span>{item.name}</span>
                          </div>
                          {item.bookSerial && (
                            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                              本號：{item.bookSerial}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-amber-300">
                          ${item.denomination}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold font-sans ${
                            item.saleType === 'whole_book'
                              ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              : 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                          }`}>
                            {item.saleType === 'whole_book' ? '整本批售' : '散張零售'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-slate-100 text-sm">
                          {item.qty} {item.saleType === 'whole_book' ? '本' : '張'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-400">
                          ${item.unitPrice.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-white text-sm">
                          ${item.totalAmount.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* SECTION: Barcode Scanner Direct Input & Quick Simulation Panel */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-5 shadow-xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-amber-500 text-slate-950 rounded-lg">
                <Barcode className="w-4 h-4" />
              </div>
              <div>
                <span className="text-xs font-bold text-slate-200">刷條碼機直接讀取工作台 (支援 USB 條碼槍 / 客顯自掃)</span>
                <p className="text-[11px] text-slate-400">
                  可直接拿起 USB 條碼槍掃描彩券，亦可於下方手動輸入或點擊快捷按鈕模擬測試
                </p>
              </div>
            </div>

            {/* Scan Feedback */}
            {scanMessage && (
              <div className={`px-3 py-1 rounded-xl text-xs font-bold flex items-center gap-1.5 ${
                scanMessage.type === 'ok'
                  ? 'bg-emerald-950 border border-emerald-600 text-emerald-200'
                  : 'bg-rose-950 border border-rose-600 text-rose-200'
              }`}>
                {scanMessage.type === 'ok' ? <CheckCircle className="w-3.5 h-3.5" /> : <HelpCircle className="w-3.5 h-3.5" />}
                <span>{scanMessage.text}</span>
              </div>
            )}
          </div>

          {/* Barcode Input Bar */}
          <div className="flex gap-2">
            <input
              type="text"
              value={barcodeInput}
              onChange={(e) => setBarcodeInput(normalizeImeBarcodeCharacters(e.target.value))}
              onKeyDown={(e) => e.key === 'Enter' && handleBarcodeScanned(barcodeInput)}
              placeholder="請刷入台彩標準券號或 10 碼 DataMatrix (如 0038460037 / 038460-037)..."
              className="flex-1 bg-slate-800 text-white px-3.5 py-2.5 rounded-2xl text-xs font-mono border border-slate-700 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
            />
            <button
              onClick={() => handleBarcodeScanned(barcodeInput)}
              className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-2xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shrink-0 font-mono shadow-md"
            >
              <Check className="w-4 h-4" />
              <span>刷碼讀取</span>
            </button>
          </div>

          {/* Quick Simulation Chips */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-[11px] text-slate-400 font-medium">快捷模擬條碼：</span>
            {sampleBarcodes.map((item, idx) => (
              <button
                key={idx}
                onClick={() => handleBarcodeScanned(item.code)}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-[11px] font-mono transition flex items-center gap-1 cursor-pointer"
                title={`點擊模擬刷入 ${item.label}`}
              >
                <span className="text-amber-400 font-bold">${item.denom}</span>
                <span className="text-slate-400 text-[10px]">{item.label.split(' ')[1]}</span>
              </button>
            ))}

            {hasItems && (
              <button
                onClick={() => {
                  const empty = calculateCustomerCartStats([]);
                  setDisplayState(empty);
                  customerDisplaySync.publishState(empty);
                }}
                className="ml-auto px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 border border-slate-700 rounded-xl text-[11px] transition flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>重置客顯畫面</span>
              </button>
            )}
          </div>
        </div>

      </div>

      {/* Bottom Footer Greeting */}
      <footer className="bg-slate-900/90 border-t border-slate-800 px-4 py-2 flex flex-col sm:flex-row items-center justify-between text-[11px] text-slate-400 shrink-0 gap-1">
        <div className="flex items-center gap-2">
          <span>台灣彩券股份有限公司</span>
          <span className="text-slate-600">|</span>
          <span>顧客專用雙螢幕結帳系統</span>
        </div>
        <div className="font-mono text-amber-400 font-bold">
          祝您中大獎・財富自由！🎉
        </div>
      </footer>

    </div>
  );
};
