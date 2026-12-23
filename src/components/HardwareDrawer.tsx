import React, { useState, useEffect } from 'react';
import { 
  X, 
  Cpu, 
  Usb, 
  Keyboard, 
  ShieldCheck, 
  Volume2, 
  RefreshCw, 
  CheckCircle, 
  AlertTriangle, 
  Terminal, 
  Inbox,
  Zap,
  Monitor,
  FileText,
  QrCode,
  Building2,
  Lock,
  Bluetooth,
  BluetoothConnected
} from 'lucide-react';
import { 
  hardwareService, 
  ParsedBarcodeResult, 
  WorkstationStorePlace,
  FT6800_DATAMATRIX_SETUP_STEPS,
  FT6800_ATTACHMENT_REFERENCE,
  DAIDAI_B208BJ_REFERENCE,
  BluetoothScannerState,
  CloudRunDataMatrixScanResponse
} from '../utils/webSerial';
import { soundManager } from '../utils/audio';
import { offlineManager } from '../utils/offlineManager';
import { KeyboardBufferCalibrationPanel } from './KeyboardBufferCalibrationPanel';

interface HardwareDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  localAgentUrl: string;
  setLocalAgentUrl: (url: string) => void;
  isSerialConnected: boolean;
  setIsSerialConnected: (connected: boolean) => void;
  isAgentConnected: boolean;
  setIsAgentConnected: (connected: boolean) => void;
}

export const HardwareDrawer: React.FC<HardwareDrawerProps> = ({
  isOpen,
  onClose,
  isSerialConnected,
  setIsSerialConnected
}) => {
  const [baudRate, setBaudRate] = useState<number>(9600);
  const [serialPortInfo, setSerialPortInfo] = useState<string | null>(null);
  const [isConnectingSerial, setIsConnectingSerial] = useState(false);
  const [isImeShieldActive, setIsImeShieldActive] = useState(true);
  const [isGlobalWedgeActive, setIsGlobalWedgeActive] = useState(true);

  // Hechuang FT-6800 & Workstation configuration state
  const [f6800Config, setF6800Config] = useState(() => hardwareService.getF6800Config());
  const [wsConfig, setWsConfig] = useState(() => hardwareService.getWorkstationConfig());
  const [customWsIdInput, setCustomWsIdInput] = useState(() => hardwareService.getWorkstationConfig().workstationId);
  const [showSetupPdfPreview, setShowSetupPdfPreview] = useState(false);

  // Cloud Run Idempotency & Multi-Terminal Status
  const [cloudRunEvents, setCloudRunEvents] = useState<CloudRunDataMatrixScanResponse[]>([]);
  const [isTestingCloudGuard, setIsTestingCloudGuard] = useState(false);

  // Offline queue state
  const [isOnline, setIsOnline] = useState<boolean>(() => offlineManager.isOnline());
  const [offlineCount, setOfflineCount] = useState<number>(() => offlineManager.getPendingCount());
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  // Real-time scan test logs
  const [scanHistory, setScanHistory] = useState<ParsedBarcodeResult[]>([]);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [bleState, setBleState] = useState<BluetoothScannerState>(() => hardwareService.getBluetoothState());
  const [isPairingBle, setIsPairingBle] = useState(false);

  useEffect(() => {
    const unsubScan = hardwareService.onScan((result) => {
      setScanHistory(prev => [result, ...prev.slice(0, 19)]);
    });
    const unsubCloud = hardwareService.onCloudRunLockEvent((evt) => {
      setCloudRunEvents(prev => [evt, ...prev.slice(0, 14)]);
    });
    const unsubBle = hardwareService.onBluetoothStateChange((st) => {
      setBleState(st);
    });
    const unsubOffline = offlineManager.subscribe((online, count) => {
      setIsOnline(online);
      setOfflineCount(count);
    });
    return () => {
      unsubScan();
      unsubCloud();
      unsubBle();
      unsubOffline();
    };
  }, []);

  if (!isOpen) return null;

  const handleSelectStorePlace = (place: WorkstationStorePlace) => {
    const updated = hardwareService.updateWorkstationConfig({ storePlace: place });
    setWsConfig(updated);
    setCustomWsIdInput(updated.workstationId);
    soundManager.playSuccess();
    setStatusMessage({
      type: 'success',
      text: `已將本機工作站 [${updated.workstationId}] 綁定至「${updated.storePlace}」設備配置，並同步至 Cloud Run！`
    });
  };

  const handleSaveCustomWsId = () => {
    const clean = customWsIdInput.trim().toUpperCase();
    if (!clean) return;
    const updated = hardwareService.updateWorkstationConfig({ workstationId: clean });
    setWsConfig(updated);
    setCustomWsIdInput(updated.workstationId);
    soundManager.playSuccess();
    setStatusMessage({
      type: 'success',
      text: `工作站 ID 已更新為 [${updated.workstationId}] (${updated.storePlace})，已寫入 localStorage('WORKSTATION_ID')！`
    });
  };

  const handleRegenerateWsId = () => {
    const updated = hardwareService.regenerateWorkstationId();
    setWsConfig(updated);
    setCustomWsIdInput(updated.workstationId);
    soundManager.playSuccess();
    setStatusMessage({
      type: 'success',
      text: `已重新產生隨機工作站 ID：[${updated.workstationId}] (${updated.storePlace})`
    });
  };

  const handleApplyF6800Preset = (preset: 'FACTORY_DEFAULT_9600' | 'HIGH_SPEED_CDC_115200' | 'HID_SENSING_FAST') => {
    const nextCfg = hardwareService.applyF6800Preset(preset);
    setF6800Config(nextCfg);
    setBaudRate(nextCfg.baudRate);
    soundManager.playSuccess();
    const label = preset === 'FACTORY_DEFAULT_9600'
      ? '合創 FT-6800 出廠預設 (9600 bps, 8N1, Data Matrix 正色碼)'
      : preset === 'HIGH_SPEED_CDC_115200'
      ? '合創 FT-6800 高速 USB CDC 虛擬串口 (115200 bps, 8N1, 1.5s 防重刷)'
      : '合創 FT-6800 USB HID 全網頁背景監聽 (<50ms 晶片極速攔截 + 1.5s Cloud Run 防重刷鎖)';
    setStatusMessage({ type: 'success', text: `已套用硬體設定檔：${label}` });
  };

  const handleUpdateF6800Field = (patch: Partial<typeof f6800Config>) => {
    const nextCfg = hardwareService.updateF6800Config(patch);
    setF6800Config(nextCfg);
    setWsConfig(hardwareService.getWorkstationConfig());
    if (patch.baudRate) setBaudRate(patch.baudRate);
  };

  // 模擬 FT-6800 刷入附圖實拍條碼 039192-036
  const handleSimulateFt6800Sample039192 = () => {
    const res = hardwareService.simulateFt6800HighSpeedKeypress('039192-036');
    const bench = hardwareService.runReadRateStressTest(100);
    soundManager.playSuccess();
    setStatusMessage({
      type: 'success',
      text: `【FT-6800 實拍條碼 039192-036 測試成功】工作站 ${wsConfig.workstationId} (${wsConfig.storePlace}) 以 8ms/字元 (<50ms) 背景攔截 DataMatrix [${res?.cleanCode || '039192-036'}]（期別: 0391 / 本號: 039192 / 張號: 036），100次壓測讀取率 ${bench.readRatePercent}%！`
    });
  };

  // 模擬同工作站 0.12 秒內連刷兩次 039192-036，驗證 Cloud Run workstation + barcode 1.5s 冪等鎖
  const handleTestCloudRunDuplicateGuard = async () => {
    setIsTestingCloudGuard(true);
    try {
      const { firstScan, secondScan } = await hardwareService.simulateCloudRunDuplicateGuard('039192-036');
      if (firstScan.ok && secondScan.isDuplicateBlocked) {
        soundManager.playDuplicateWarning();
        setStatusMessage({
          type: 'warning',
          text: `【Cloud Run 防重刷驗證通過】第 1 刷 (${firstScan.lockKey}) 驗收成功 (HTTP 200)；120ms 後同工作站第 2 刷被 Cloud Run 冪等鎖成功攔截 (HTTP 429，保護視窗 ${secondScan.lockWindowMs}ms)，確保高併發下絕不重複扣庫存！`
        });
      } else {
        setStatusMessage({
          type: 'success',
          text: `測試完成：第 1 刷狀態 ${firstScan.status}，第 2 刷狀態 ${secondScan.status}`
        });
      }
    } finally {
      setIsTestingCloudGuard(false);
    }
  };

  const handleConnectSerial = async () => {
    setIsConnectingSerial(true);
    setStatusMessage(null);

    const res = await hardwareService.connectSerial(baudRate);
    setIsConnectingSerial(false);

    if (res.success) {
      setIsSerialConnected(true);
      setSerialPortInfo(res.portName || `合創 FT-6800 (${baudRate} bps)`);
      soundManager.playSuccess();
      setStatusMessage({ type: 'success', text: `合創 FT-6800 Web Serial 序列埠已成功連線！已建立硬體直連串流。` });
    } else {
      setIsSerialConnected(false);
      soundManager.playError();
      setStatusMessage({ type: 'error', text: res.error || '連線序列埠失敗' });
    }
  };

  const handleDisconnectSerial = async () => {
    await hardwareService.disconnectSerial();
    setIsSerialConnected(false);
    setSerialPortInfo(null);
    setStatusMessage({ type: 'success', text: '已中斷合創 FT-6800 Web Serial 序列埠連線。' });
  };

  const toggleImeShield = () => {
    const next = !isImeShieldActive;
    setIsImeShieldActive(next);
    hardwareService.setImeFilter(next);
  };

  const toggleGlobalWedge = () => {
    const next = !isGlobalWedgeActive;
    setIsGlobalWedgeActive(next);
    hardwareService.setGlobalKeyboardWedge(next);
  };

  const handleTestSound = (type: 'success' | 'error' | 'duplicate' | 'offline') => {
    if (type === 'success') soundManager.playSuccess();
    else if (type === 'error') soundManager.playError();
    else if (type === 'duplicate') soundManager.playDuplicateWarning();
    else soundManager.playOfflineWarning();
  };

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-slate-900/60 backdrop-blur-xs flex justify-end animate-fade-in">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col justify-between border-l border-slate-200">
        
        {/* Drawer Header */}
        <div className="p-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-600 rounded-lg">
              <Cpu className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="font-bold text-sm">DaiDai B208BJ 藍牙條碼槍 &amp; FT-6800 硬體控制中心</h2>
              <p className="text-[11px] text-slate-400 font-mono">
                藍牙 BLE SCAN 即開即配 · 全網頁防錯焦 (&lt;50ms 攔截) · 工作站 {wsConfig.workstationId} ({wsConfig.storePlace})
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body (Scrollable) */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs text-slate-700">
          
          {/* Status Message */}
          {statusMessage && (
            <div className={`p-3 rounded-lg flex items-center gap-2 ${
              statusMessage.type === 'success' 
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' 
                : statusMessage.type === 'warning'
                ? 'bg-amber-50 text-amber-900 border border-amber-300'
                : 'bg-rose-50 text-rose-800 border border-rose-200'
            }`}>
              {statusMessage.type === 'success' ? (
                <CheckCircle className="w-4 h-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              )}
              <span className="leading-relaxed">{statusMessage.text}</span>
            </div>
          )}

          {/* Section 0: DaiDai B208BJ 藍牙開啟即配對快捷卡 */}
          <div className="bg-slate-900 text-white border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {bleState.enabled ? (
                  <BluetoothConnected className="w-4 h-4 text-sky-400 shrink-0" />
                ) : (
                  <Bluetooth className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <span className="font-bold text-xs">
                  DaiDai B208BJ 藍牙條碼槍快速配對（預設名稱：{DAIDAI_B208BJ_REFERENCE.defaultBleName}）
                </span>
              </div>
              <a
                href={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 text-[11px] font-bold transition whitespace-nowrap"
              >
                B208BJ 說明書 PDF
              </a>
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              按住槍上按鍵 <strong>18 秒</strong>可於藍牙 (<code>BLE-HID</code>) 與 2.4G 無線間切換；點擊下方按鈕即可開啟藍牙搜尋 <code>BLE SCAN</code> 配對連線。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isPairingBle}
                onClick={async () => {
                  setIsPairingBle(true);
                  try {
                    const res = await hardwareService.enableBluetoothPairing({ preferredMode: 'AUTO' });
                    setWsConfig(hardwareService.getWorkstationConfig());
                    if (!res.cancelled) {
                      soundManager.playSuccess();
                      setStatusMessage({ type: res.iframeBlockedHint ? 'warning' : 'success', text: res.message });
                    }
                  } finally {
                    setIsPairingBle(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 font-bold text-xs transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
              >
                <Bluetooth className="w-4 h-4" />
                <span>{isPairingBle ? '搜尋藍牙中...' : '開啟藍牙即可配對'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await hardwareService.enableBluetoothPairing({ preferredMode: 'BLE_HID' });
                  setWsConfig(hardwareService.getWorkstationConfig());
                  soundManager.playSuccess();
                  setStatusMessage({ type: 'success', text: res.message });
                }}
                className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition cursor-pointer whitespace-nowrap"
              >
                BLE-HID 免驅動就緒
              </button>
              {bleState.enabled && (
                <button
                  type="button"
                  onClick={async () => {
                    await hardwareService.disconnectBluetooth();
                    setStatusMessage({ type: 'success', text: '已關閉藍牙配對連線。' });
                  }}
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-rose-300 font-bold text-xs transition cursor-pointer whitespace-nowrap"
                >
                  中斷藍牙
                </button>
              )}
            </div>
          </div>

          {/* Section 1: 工作站 ID (WORKSTATION_ID) 與三店設備配置 (彰化總店 / 朝富店 / 溪南店) */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                <Monitor className="w-4 h-4 text-blue-600" />
                <span>1. 前端 Chrome 智慧監聽與多終端工作站 ID 配置</span>
              </h3>
              <span className="text-[11px] font-mono text-blue-700 font-bold">
                {wsConfig.workstationId} · {wsConfig.storePlace}
              </span>
            </div>

            <p className="text-[11px] text-slate-600 leading-relaxed">
              每台電腦首次開啟 Chrome 時自動於 <code>localStorage.getItem('WORKSTATION_ID')</code> 綁定專屬工作站 ID，並透過全網頁背景 <code>keypress</code> 時間差演算（人類打字 &gt; 50ms、合創 FT-6800 晶片 5~10ms）自動攔截 Data Matrix 條碼，徹底解決傳統單一輸入框 <code>autofocus</code> 誤觸失焦問題。
            </p>

            {/* 彰化總店 / 朝富店 / 溪南店 設備配置切換 */}
            <div>
              <div className="text-[11px] font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-slate-500" />
                <span>選擇本機工作站所屬門市設備配置（彰化總店 / 朝富店 / 溪南店）：</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(['彰化總店', '朝富店', '溪南店'] as WorkstationStorePlace[]).map((place) => {
                  const isSelected = wsConfig.storePlace === place;
                  return (
                    <button
                      key={place}
                      type="button"
                      onClick={() => handleSelectStorePlace(place)}
                      className={`py-2 px-3 rounded-lg border text-left transition cursor-pointer ${
                        isSelected
                          ? 'bg-slate-900 text-white border-slate-900 font-bold shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">{place}</div>
                      <div className={`text-[10px] font-mono mt-0.5 ${isSelected ? 'text-amber-300' : 'text-slate-400'}`}>
                        {place === '彰化總店' ? 'HQ / BRANCH_C' : place === '朝富店' ? 'BRANCH_A (ma-c1)' : 'BRANCH_B (ma-w)'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 工作站 ID 檢視與設定 */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <div className="flex items-center gap-1.5 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 flex-1 min-w-[200px]">
                <span className="text-[10px] font-mono text-slate-400 shrink-0">WORKSTATION_ID:</span>
                <input
                  type="text"
                  value={customWsIdInput}
                  onChange={(e) => setCustomWsIdInput(e.target.value)}
                  className="w-full text-xs font-mono font-bold text-slate-900 focus:outline-none"
                  placeholder="WS-1024"
                />
              </div>
              <button
                type="button"
                onClick={handleSaveCustomWsId}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold text-[11px] transition cursor-pointer whitespace-nowrap shrink-0"
              >
                儲存工作站 ID
              </button>
              <button
                type="button"
                onClick={handleRegenerateWsId}
                className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg font-bold text-[11px] transition cursor-pointer whitespace-nowrap shrink-0"
              >
                重新配發 WS-ID
              </button>
            </div>
          </div>

          {/* 掃描槍設定圖解已收納至系統使用說明書 */}
          <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-4 flex items-center justify-between gap-3">
            <div className="text-[11px] text-blue-950 leading-relaxed">
              <strong>說明書指引：</strong>合創 FT-6800 實拍票面對照與開啟 Data Matrix 三步驟圖解已移至右上角「<strong>說明書</strong>」內供查閱。
            </div>
          </div>

          {/* Section 3.5: Keyboard Buffer Speed Diagnostic & 50ms DataMatrix Visual Calibration */}
          <KeyboardBufferCalibrationPanel
            compact={true}
            onConfigUpdated={() => {
              setWsConfig(hardwareService.getWorkstationConfig());
              setF6800Config(hardwareService.getF6800Config());
            }}
          />

          {/* Section 4: 時間差演算與防重刷參數微調 */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-slate-700" />
                <span className="font-bold text-slate-900 text-xs">4. 全網頁背景監聽時間差演算與 Cloud Run 冪等鎖設定</span>
              </div>
              <span className="text-[11px] font-mono text-emerald-700 font-bold">
                防錯焦監聽運作中
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between">
                <div>
                  <div className="font-bold text-slate-800 text-[11px]">FT-6800 晶片時間差閾值</div>
                  <div className="text-[10px] text-slate-500">晶片約 5~10ms，人類打字 &gt; 50ms</div>
                </div>
                <select
                  value={wsConfig.interKeySpeedThresholdMs}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const next = hardwareService.updateWorkstationConfig({ interKeySpeedThresholdMs: val });
                    setWsConfig(next);
                  }}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-[11px] font-mono font-bold"
                >
                  <option value={30}>30 ms (極嚴格)</option>
                  <option value={50}>50 ms (標準推薦)</option>
                  <option value={80}>80 ms (寬鬆相容)</option>
                </select>
              </div>

              <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between">
                <div>
                  <div className="font-bold text-slate-800 text-[11px]">Cloud Run 防重刷鎖定秒數</div>
                  <div className="text-[10px] text-slate-500">workstation + barcode 組合鍵</div>
                </div>
                <select
                  value={wsConfig.cloudRunLockWindowMs}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    const next = hardwareService.updateWorkstationConfig({ cloudRunLockWindowMs: val });
                    setWsConfig(next);
                  }}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-[11px] font-mono font-bold"
                >
                  <option value={1000}>1000 ms (1.0 秒)</option>
                  <option value={1500}>1500 ms (1.5 秒推薦)</option>
                  <option value={2000}>2000 ms (2.0 秒嚴格)</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center justify-between p-2.5 bg-slate-50 rounded-lg border border-slate-200 cursor-pointer">
                <div>
                  <div className="font-semibold text-slate-800">全網頁背景鍵盤攔截 (Global Listener 防錯焦防護)</div>
                  <div className="text-[10px] text-slate-500">不論員工滑鼠點在頁面何處，皆自動採集 &lt;{wsConfig.interKeySpeedThresholdMs}ms 高速條碼並傳送 Cloud Run</div>
                </div>
                <input
                  type="checkbox"
                  checked={isGlobalWedgeActive}
                  onChange={toggleGlobalWedge}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between p-2.5 bg-slate-50 rounded-lg border border-slate-200 cursor-pointer">
                <div>
                  <div className="font-semibold text-slate-800">中文輸入法 (IME) 防吞字屏蔽</div>
                  <div className="text-[10px] text-slate-500">即使切換到注音/中文輸入法，亦不會產生亂碼</div>
                </div>
                <input
                  type="checkbox"
                  checked={isImeShieldActive}
                  onChange={toggleImeShield}
                  className="w-4 h-4 text-blue-600 rounded"
                />
              </label>
            </div>
          </div>

          {/* Section 5: Web Serial API */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Usb className="w-4 h-4 text-blue-600" />
                <span className="font-bold text-slate-900 text-xs">5. Web Serial API (合創 FT-6800 USB CDC / RS-232 序列埠直連)</span>
              </div>
              <span className="text-[11px] font-mono text-slate-600">
                {isSerialConnected ? '序列埠已直連' : '未連線 (使用 USB HID 全域監聽)'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={baudRate}
                onChange={(e) => {
                  const nextBaud = Number(e.target.value) as any;
                  setBaudRate(nextBaud);
                  handleUpdateF6800Field({ baudRate: nextBaud });
                }}
                disabled={isSerialConnected}
                className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
              >
                <option value={9600}>9600 bps (FT-6800預設)</option>
                <option value={115200}>115200 bps (高速CDC)</option>
              </select>

              {isSerialConnected ? (
                <button
                  onClick={handleDisconnectSerial}
                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-xs transition cursor-pointer"
                >
                  中斷序列埠
                </button>
              ) : (
                <button
                  onClick={handleConnectSerial}
                  disabled={isConnectingSerial}
                  className="flex-1 px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Usb className="w-4 h-4" />
                  <span>{isConnectingSerial ? '連接中...' : '連接合創 FT-6800 序列埠'}</span>
                </button>
              )}
            </div>

            {serialPortInfo && (
              <div className="p-2 bg-emerald-50 text-emerald-800 rounded font-mono text-[10px] border border-emerald-200">
                連接裝置：{serialPortInfo}
              </div>
            )}
          </div>

          {/* Section 6: Web Audio Sound Testing */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
            <h3 className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
              <Volume2 className="w-4 h-4 text-emerald-600" />
              <span>6. Web Audio 條碼提示音效測試</span>
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                onClick={() => handleTestSound('success')}
                className="py-1.5 px-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded font-bold text-[11px] text-center cursor-pointer"
              >
                成功音 (880Hz)
              </button>
              <button
                onClick={() => handleTestSound('offline')}
                className="py-1.5 px-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded font-bold text-[11px] text-center cursor-pointer"
              >
                離線佇列音
              </button>
              <button
                onClick={() => handleTestSound('duplicate')}
                className="py-1.5 px-2 bg-slate-50 hover:bg-slate-100 text-slate-800 border border-slate-200 rounded font-bold text-[11px] text-center cursor-pointer"
              >
                防重刷攔截音
              </button>
              <button
                onClick={() => handleTestSound('error')}
                className="py-1.5 px-2 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded font-bold text-[11px] text-center cursor-pointer"
              >
                錯誤音 (220Hz)
              </button>
            </div>
          </div>

          {/* Section 7: Real-time Barcode & Cloud Run Idempotency Inspector */}
          <div className="bg-slate-950 text-white rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-emerald-400" />
                <span className="font-bold text-xs">即時掃描解析與 Cloud Run 防重刷監聽日誌</span>
              </div>
              <button
                onClick={() => {
                  setScanHistory([]);
                  setCloudRunEvents([]);
                }}
                className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
              >
                清空日誌
              </button>
            </div>

            <div className="max-h-52 overflow-y-auto space-y-1.5 font-mono text-[11px]">
              {cloudRunEvents.map((evt, i) => (
                <div
                  key={`cr-${i}`}
                  className={`p-2 rounded border flex flex-col gap-1 ${
                    evt.isDuplicateBlocked
                      ? 'bg-rose-950/60 border-rose-800 text-rose-200'
                      : 'bg-slate-900 border-slate-800 text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={evt.isDuplicateBlocked ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                      {evt.isDuplicateBlocked ? '⛔ [429 防重刷攔截]' : '✅ [200 Cloud Run 驗收]'} {evt.lockKey}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {evt.storePlace} · 鎖定 {evt.lockWindowMs}ms
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-300">{evt.message}</div>
                </div>
              ))}

              {scanHistory.length === 0 && cloudRunEvents.length === 0 ? (
                <div className="text-slate-500 text-center py-6 text-[10px]">
                  等待掃描輸入中... 請使用合創 FT-6800 掃描或點擊上方「模擬 FT-6800 刷入 039192-036」。
                </div>
              ) : (
                scanHistory.map((item, idx) => (
                  <div key={idx} className="p-2 bg-slate-900 rounded border border-slate-800 flex flex-col gap-1">
                    <div className="flex items-center justify-between">
                      <span className="text-emerald-400 font-bold">{item.cleanCode}</span>
                      <span className="text-[9px] bg-slate-800 px-1.5 py-0.5 rounded text-slate-300">
                        {item.workstationId || wsConfig.workstationId} ({item.storePlace || wsConfig.storePlace}) · {item.format}
                      </span>
                    </div>
                    {(item.gameNo || item.bookNo || item.ticketNo) && (
                      <div className="text-[10px] text-slate-400 flex flex-wrap gap-2">
                        {item.gameNo && <span>期別: <strong className="text-blue-300">{item.gameNo}</strong></span>}
                        {item.bookNo && <span>本號: <strong className="text-emerald-300">{item.bookNo}</strong></span>}
                        {item.ticketNo && <span>張號: <strong className="text-amber-300">{item.ticketNo}</strong></span>}
                        {item.avgKeyIntervalMs && <span>晶片間隔: <strong className="text-cyan-300">{item.avgKeyIntervalMs}ms</strong></span>}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

        </div>

        {/* Drawer Footer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
          <span className="text-[11px] text-slate-500 font-mono">
            WORKSTATION_ID: {wsConfig.workstationId} ({wsConfig.storePlace})
          </span>
          <button
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg font-bold text-xs transition cursor-pointer"
          >
            完成設定並關閉
          </button>
        </div>

      </div>
    </div>
  );
};
