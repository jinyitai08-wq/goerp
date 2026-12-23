import { subscribeSyncStatus } from '../services/cloudSync';
import React, { useState, useEffect } from 'react';
import { 
  Cpu, 
  Volume2, 
  VolumeX, 
  Keyboard, 
  RefreshCw, 
  Store as StoreIcon, 
  Menu, 
  Users, 
  Settings, 
  ShieldCheck, 
  ShieldAlert,
  ChevronDown,
  Camera,
  Crown,
  Sparkles,
  ArrowRightLeft,
  Cloud,
  CloudCheck,
  CloudUpload,
  Check,
  BookOpen,
  Download,
  Bluetooth,
  BluetoothConnected
} from 'lucide-react';
import { soundManager } from '../utils/audio';
import { hardwareService, BluetoothScannerState } from '../utils/webSerial';
import { StoreId, UserAccount } from '../types';
import { formatTaipeiDateTime } from '../utils/taipeiTime';

interface HeaderProps {
  activeTab: string;
  onSelectTab: (tab: string) => void;
  isSerialConnected: boolean;
  isAgentConnected: boolean;
  offlineCount?: number;
  onOpenHardwareDrawer: () => void;
  onSyncOfflineQueue?: () => void;
  selectedStoreFilter?: StoreId | 'ALL';
  onSelectStoreFilter?: (store: StoreId | 'ALL') => void;
  currentUser: UserAccount;
  onOpenAccountModal: () => void;
  onToggleMobileMenu: () => void;
  onOpenScanner?: () => void;
  isCloudSyncing?: boolean;
  cloudLastSynced?: string | null;
  onManualSyncCloud?: () => void;
  onOpenManual?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onSelectTab,
  isSerialConnected,
  isAgentConnected,
  offlineCount = 0,
  onOpenHardwareDrawer,
  onSyncOfflineQueue,
  selectedStoreFilter = 'ALL',
  onSelectStoreFilter,
  currentUser,
  onOpenAccountModal,
  onToggleMobileMenu,
  onOpenScanner,
  isCloudSyncing = false,
  cloudLastSynced = null,
  onManualSyncCloud,
  onOpenManual
}) => {
  const [cloudError, setCloudError] = React.useState<string | null>(null);
  React.useEffect(
    () =>
      subscribeSyncStatus(info => {
        if (info.status === 'error') setCloudError(info.errorMessage || '資料尚未寫入雲端');
        else if (info.status === 'synced') setCloudError(null);
      }),
    []
  );
  const [isSoundOn, setIsSoundOn] = useState(true);
  const [isKeyboardScanOn, setIsKeyboardScanOn] = useState(true);
  const [deferredPwaPrompt, setDeferredPwaPrompt] = useState<any>(null);
  const [pwaNotice, setPwaNotice] = useState<string | null>(null);
  const [bleState, setBleState] = useState<BluetoothScannerState>(() => hardwareService.getBluetoothState());
  const [taipeiNow, setTaipeiNow] = useState<string>(() => formatTaipeiDateTime(new Date(), true));

  useEffect(() => {
    const timer = setInterval(() => {
      setTaipeiNow(formatTaipeiDateTime(new Date(), true));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setDeferredPwaPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    const unsubBle = hardwareService.onBluetoothStateChange((st) => setBleState(st));
    return () => {
      window.removeEventListener('beforeinstallprompt', handler);
      unsubBle();
    };
  }, []);

  const handleInstallPwa = async () => {
    if (deferredPwaPrompt) {
      try {
        deferredPwaPrompt.prompt();
        await deferredPwaPrompt.userChoice;
        setDeferredPwaPrompt(null);
      } catch (err) {
        console.warn('PWA prompt failed:', err);
      }
    } else {
      setPwaNotice('請點擊 Chrome 網址列右側「安裝台灣彩券刮刮樂雲端 POS 系統」圖示，以獨立視窗模式運行');
      setTimeout(() => setPwaNotice(null), 4000);
    }
  };

  const toggleSound = () => {
    const nextState = !isSoundOn;
    setIsSoundOn(nextState);
    soundManager.setMuted(!nextState);
    if (nextState) soundManager.playSuccess();
  };

  const isAdmin = currentUser.role === 'admin' || currentUser.role === 'hq_admin';

  const getPageTitle = () => {
    switch (activeTab) {
      case 'dashboard': return '全店刮刮樂進銷存儀表板';
      case 'reports': return '多維度銷售報表與每日營收帳單 (日/月/年)';
      case 'admin_audit_logs': return '總店管理員：系統操作審計與分店登入紀錄 (法定5年保存)';
      case 'backend_settings': return '後端設定系統：彩券名稱、面額與條碼資料庫';
      case 'purchases': return '總店統一採購進貨與條碼槍掃描驗收 (PO)';
      case 'transfers': return '總店調撥配發至分店 (分店 1 / 分店 2)';
      case 'sales': return '門市櫃台彩券銷售與收銀結帳 (POS)';
      case 'products': return '各面額刮刮樂品項與三店庫存分布';
      case 'ai_advisor': return 'Gemini AI 刮刮樂智慧庫存與調撥建議';
      default: return '刮刮樂雲端進銷存管理系統';
    }
  };

  return (
    <header className="h-16 bg-white border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between sticky top-0 z-30 shadow-2xs">
      
      {/* Left: Mobile Hamburger & Page Title */}
      <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
        
        {/* Mobile Menu Hamburger Button */}
        <button
          onClick={onToggleMobileMenu}
          className="lg:hidden p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition shrink-0 active:scale-95"
          aria-label="開啟功能選單"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight truncate">
              {getPageTitle()}
            </h1>

            {/* Role Badge Indicator */}
            {isAdmin ? (
              <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 bg-amber-500/15 text-amber-900 border border-amber-500/30 rounded-md font-bold text-[10px] shrink-0">
                <Crown className="w-3 h-3 text-amber-600" />
                <span>總店管理員 (全權限)</span>
              </span>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md font-bold text-[10px] shrink-0">
                <StoreIcon className="w-3 h-3 text-emerald-600" />
                <span>分店門市模式 ({currentUser.storeName})</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: Quick Action Controls */}
      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">

        {/* Store Filter Selector (Admin view on desktop & tablet) */}
        {isAdmin && onSelectStoreFilter ? (
          <div className="hidden xl:flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 text-xs">
            <StoreIcon className="w-3.5 h-3.5 text-slate-500 ml-1.5" />
            <button
              onClick={() => onSelectStoreFilter('ALL')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedStoreFilter === 'ALL'
                  ? 'bg-white text-blue-700 shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              全部門市
            </button>
            <button
              onClick={() => onSelectStoreFilter('HQ')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedStoreFilter === 'HQ'
                  ? 'bg-blue-600 text-white shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              總店
            </button>
            <button
              onClick={() => onSelectStoreFilter('BRANCH_C')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedStoreFilter === 'BRANCH_C'
                  ? 'bg-purple-600 text-white shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              彰化店
            </button>
            <button
              onClick={() => onSelectStoreFilter('BRANCH_A')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedStoreFilter === 'BRANCH_A'
                  ? 'bg-emerald-600 text-white shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              朝富店
            </button>
            <button
              onClick={() => onSelectStoreFilter('BRANCH_B')}
              className={`px-2 py-0.5 rounded font-medium transition ${
                selectedStoreFilter === 'BRANCH_B'
                  ? 'bg-amber-600 text-white shadow-2xs font-bold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              溪南店
            </button>
          </div>
        ) : (
          <div className="hidden lg:flex items-center gap-1.5 px-3 py-1 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-bold text-emerald-800 shadow-2xs">
            <StoreIcon className="w-3.5 h-3.5 text-emerald-600" />
            <span>{currentUser.storeName}</span>
            <span className="text-[10px] bg-emerald-200/60 text-emerald-900 px-1.5 py-0.2 rounded font-mono">
              門市鎖定
            </span>
          </div>
        )}

        {/* User Account & Role Switcher Button */}
        <button
          onClick={onOpenAccountModal}
          className="flex items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-800 border border-slate-200 rounded-lg text-xs transition group shadow-2xs"
          title="點擊切換角色（Admin管理員 / 分店收銀員）或管理帳號"
        >
          <div className={`w-6 h-6 rounded-md ${currentUser.avatarColor} text-white flex items-center justify-center font-bold text-[11px] shadow-2xs shrink-0`}>
            {currentUser.name[0]}
          </div>
          <div className="text-left hidden sm:block">
            <div className="font-bold text-xs leading-none flex items-center gap-1">
              <span>{currentUser.name}</span>
              <span className={`text-[9px] px-1 py-0.2 rounded font-mono ${
                isAdmin ? 'bg-amber-100 text-amber-800 font-bold' :
                currentUser.storeId === 'BRANCH_C' ? 'bg-purple-100 text-purple-800' :
                currentUser.storeId === 'BRANCH_A' ? 'bg-emerald-100 text-emerald-800' :
                'bg-amber-100 text-amber-800'
              }`}>
                {isAdmin ? '總店Admin' : currentUser.storeName}
              </span>
            </div>
          </div>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 hidden sm:block" />
        </button>

        {/* Live Taiwan Time (Asia/Taipei UTC+8) */}
        <div
          className="hidden md:flex items-center gap-1.5 text-xs font-mono tabular-nums text-slate-600 px-2"
          title="全系統時間已強制對齊台灣標準時間 (Asia/Taipei, UTC+8)"
        >
          <span className="text-slate-400 font-sans text-[11px]">台灣時間</span>
          <span className="font-semibold text-slate-800">{taipeiNow}</span>
        </div>

        {/* Cloud Database Sync Status Indicator & Manual Sync Trigger */}
        <button
          onClick={onManualSyncCloud}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border transition ${
            isCloudSyncing
              ? 'bg-blue-50 text-blue-800 border-blue-200'
              : cloudError
              ? 'bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
          }`}
          title={
            isCloudSyncing
              ? '正在與雲端 Firestore 資料庫同步中...'
              : cloudError
              ? `雲端寫入失敗：${cloudError}`
              : `雲端資料庫已連線 (上次同步: ${cloudLastSynced || '剛剛'})。點擊立即手動同步至雲端。`
          }
        >
          {isCloudSyncing ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
          ) : (
            <Cloud className={`w-3.5 h-3.5 ${cloudError ? 'text-rose-600' : 'text-emerald-600'}`} />
          )}
          <span className="hidden sm:inline">
            {isCloudSyncing ? '同步中' : cloudError ? '未寫入雲端' : '雲端同步'}
          </span>
          <span className={`w-1.5 h-1.5 rounded-full ${isCloudSyncing ? 'bg-blue-500 animate-ping' : cloudError ? 'bg-rose-500' : 'bg-emerald-500'}`} />
        </button>

        {/* Offline Queue Sync Indicator */}
        {offlineCount > 0 && onSyncOfflineQueue && (
          <button
            onClick={onSyncOfflineQueue}
            className="flex items-center gap-1.5 px-2.5 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-md text-xs font-semibold hover:bg-amber-100 transition animate-pulse"
            title="點擊同步離線暫存數據"
          >
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-600" />
            <span className="hidden sm:inline">暫存 ({offlineCount})</span>
          </button>
        )}

        <div className="h-5 w-[1px] bg-slate-200 hidden sm:block" />

        {/* Hardware & Audio Controls */}
        <div className="flex items-center gap-1">
          {/* Sound Toggle */}
          <button
            onClick={toggleSound}
            className={`p-1.5 rounded-lg text-xs border transition ${
              isSoundOn 
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100' 
                : 'bg-slate-100 border-slate-200 text-slate-400 hover:text-slate-600'
            }`}
            title={isSoundOn ? '音效反饋已開啟 (支援嗶聲與語音)' : '音效已靜音'}
          >
            {isSoundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          {/* Bluetooth Quick Pair & Live Connection Indicator Button */}
          <button
            type="button"
            onClick={async () => {
              const res = await hardwareService.enableBluetoothPairing({ preferredMode: 'AUTO' });
              if (!res.cancelled) {
                soundManager.playSuccess();
                setPwaNotice(res.message);
                setTimeout(() => setPwaNotice(null), 4500);
              }
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 border rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
              bleState.status === 'CONNECTION_LOST'
                ? 'bg-rose-50 border-rose-300 text-rose-800 hover:bg-rose-100'
                : bleState.enabled
                ? 'bg-sky-50 border-sky-300 text-sky-800 hover:bg-sky-100'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200'
            }`}
            title="開啟藍牙搜尋配對 DaiDai B208BJ (BLE SCAN) 並監控連線狀態"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                bleState.status === 'CONNECTION_LOST'
                  ? 'bg-rose-500 animate-ping'
                  : bleState.enabled
                  ? 'bg-emerald-500'
                  : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            {bleState.enabled ? (
              <BluetoothConnected className="w-3.5 h-3.5 text-sky-600" />
            ) : (
              <Bluetooth className="w-3.5 h-3.5 text-sky-600" />
            )}
            <span className="hidden md:inline">
              {bleState.status === 'CONNECTION_LOST' ? '藍牙斷線' : bleState.enabled ? '藍牙就緒' : '藍牙配對'}
            </span>
          </button>

          {/* PWA Desktop Install Trigger */}
          <button
            onClick={handleInstallPwa}
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white border border-slate-700 rounded-lg text-xs font-bold transition cursor-pointer shadow-2xs"
            title="安裝台灣彩券刮刮樂雲端 POS 系統至桌面 (Standalone 獨立收銀視窗模式)"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden xl:inline">安裝桌面POS</span>
          </button>

          {/* User Manual Modal Trigger */}
          {onOpenManual && (
            <button
              onClick={onOpenManual}
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200 rounded-lg text-xs font-bold transition cursor-pointer shadow-2xs"
              title="查看系統使用說明書 (支援複製與下載 Markdown 手冊)"
            >
              <BookOpen className="w-3.5 h-3.5 text-blue-600" />
              <span className="hidden lg:inline">說明書</span>
            </button>
          )}
        </div>

      </div>
      {pwaNotice && (
        <div className="fixed top-16 right-4 z-50 bg-slate-900 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-lg border border-emerald-500/40 flex items-center gap-2">
          <Download className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{pwaNotice}</span>
        </div>
      )}
    </header>
  );
};
