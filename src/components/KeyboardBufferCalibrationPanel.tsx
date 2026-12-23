import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  CheckCircle,
  AlertTriangle,
  Zap,
  Keyboard,
  Sliders,
  Play,
  RotateCcw,
  ShieldCheck,
  Gauge,
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  FileText,
  ExternalLink,
  Copy,
  Check,
  BookOpen,
  BatteryCharging
} from 'lucide-react';
import {
  hardwareService,
  KeyboardBufferCalibrationReport,
  CalibrationTestMode,
  KeystrokeTimingPoint,
  BluetoothScannerState,
  DAIDAI_B208BJ_REFERENCE,
  DAIDAI_B208BJ_CODE_ID_TABLE,
  formatDaiDaiBdnmCommand
} from '../utils/webSerial';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';
import { soundManager } from '../utils/audio';
import { BluetoothDisconnectModal } from './BluetoothDisconnectModal';

export type ManualTabKey = 'ble_pair' | 'work_sleep' | 'decode_prefix' | 'specs_warranty' | 'pdf_viewer';

interface KeyboardBufferCalibrationPanelProps {
  compact?: boolean;
  onConfigUpdated?: () => void;
  renderDisconnectModal?: boolean;
  externalManualTabRequest?: { tab: ManualTabKey; seq: number } | null;
}

export const KeyboardBufferCalibrationPanel: React.FC<KeyboardBufferCalibrationPanelProps> = ({
  compact = false,
  onConfigUpdated,
  renderDisconnectModal = true,
  externalManualTabRequest = null
}) => {
  const [report, setReport] = useState<KeyboardBufferCalibrationReport>(() =>
    hardwareService.getKeyboardBufferTelemetry()
  );
  const [thresholdMs, setThresholdMs] = useState<number>(
    () => hardwareService.getWorkstationConfig().interKeySpeedThresholdMs || 50
  );
  const [bleState, setBleState] = useState<BluetoothScannerState>(() =>
    hardwareService.getBluetoothState()
  );
  const [isPairingBle, setIsPairingBle] = useState(false);
  const [filterBleScanOnly, setFilterBleScanOnly] = useState(false);
  const [bleFeedback, setBleFeedback] = useState<{ type: 'success' | 'info' | 'warning'; text: string } | null>(null);

  // DaiDai B208BJ 操作說明書頁籤與藍牙名稱指令試算
  const [activeManualTab, setActiveManualTab] = useState<ManualTabKey>('ble_pair');
  const [customBdnmInput, setCustomBdnmInput] = useState('BLE SCAN');
  const [copiedBdnm, setCopiedBdnm] = useState(false);

  const [liveInputText, setLiveInputText] = useState('');
  const [isLiveCalibrating, setIsLiveCalibrating] = useState(false);
  const liveTimingsRef = useRef<KeystrokeTimingPoint[]>([]);
  const lastLiveKeyTsRef = useRef<number>(0);
  const liveResetsRef = useRef<number>(0);

  const manualSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsubTelemetry = hardwareService.onKeyboardBufferTelemetry((nextReport) => {
      setReport(nextReport);
      setThresholdMs(nextReport.configuredThresholdMs || 50);
    });
    const unsubBle = hardwareService.onBluetoothStateChange((nextBle) => {
      setBleState(nextBle);
    });
    return () => {
      unsubTelemetry();
      unsubBle();
    };
  }, []);

  useEffect(() => {
    if (externalManualTabRequest) {
      setActiveManualTab(externalManualTabRequest.tab);
      manualSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }
  }, [externalManualTabRequest]);

  const handleOpenBluetoothAndPair = async () => {
    setIsPairingBle(true);
    setBleFeedback(null);
    try {
      const res = await hardwareService.enableBluetoothPairing({
        preferredMode: 'AUTO',
        filterBleScanOnly
      });
      setThresholdMs(hardwareService.getWorkstationConfig().interKeySpeedThresholdMs || 50);
      if (onConfigUpdated) onConfigUpdated();

      if (res.cancelled) {
        setBleFeedback({ type: 'info', text: res.message });
      } else if (res.iframeBlockedHint) {
        soundManager.playSuccess();
        setBleFeedback({ type: 'warning', text: res.message });
      } else {
        soundManager.playSuccess();
        setBleFeedback({ type: 'success', text: res.message });
      }
    } finally {
      setIsPairingBle(false);
    }
  };

  const handleEnableBleHidReady = async () => {
    const res = await hardwareService.enableBluetoothPairing({
      preferredMode: 'BLE_HID'
    });
    setThresholdMs(hardwareService.getWorkstationConfig().interKeySpeedThresholdMs || 50);
    const sim = hardwareService.runKeyboardBufferCalibrationTest('DAIDAI_B208BJ_BLE_12MS');
    setReport(sim);
    soundManager.playSuccess();
    setBleFeedback({ type: 'success', text: res.message });
    if (onConfigUpdated) onConfigUpdated();
  };

  const handleDisconnectBluetooth = async () => {
    await hardwareService.disconnectBluetooth({ reason: 'MANUAL_DISCONNECT' });
    setBleFeedback({ type: 'warning', text: '藍牙連線已中斷，已觸發重新掃描配對提示；有線 USB HID 全域監聽仍持續運作。' });
  };

  const handleSimulateBleDisconnect = () => {
    hardwareService.simulateBluetoothDisconnect('GATT_DROPPED');
    setBleFeedback({
      type: 'warning',
      text: '已觸發「藍牙訊號中斷」告警測試：指示燈已轉為紅燈閃爍並自動彈出重新掃描配對視窗。'
    });
  };

  const handleCopyBdnm = () => {
    const formatted = formatDaiDaiBdnmCommand(customBdnmInput);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(formatted.commandText).catch(() => {});
    }
    setCopiedBdnm(true);
    soundManager.playClick();
    setTimeout(() => setCopiedBdnm(false), 1800);
  };

  const handleRunPresetCalibration = (mode: CalibrationTestMode) => {
    const next = hardwareService.runKeyboardBufferCalibrationTest(mode);
    setReport(next);
    if (next.verdict === 'THRESHOLD_EXCEEDED') {
      soundManager.playError();
    } else {
      soundManager.playSuccess();
    }
  };

  const handleThresholdChange = (newThreshold: number) => {
    const updated = hardwareService.updateWorkstationConfig({
      interKeySpeedThresholdMs: newThreshold
    });
    setThresholdMs(updated.interKeySpeedThresholdMs);
    const refreshed = hardwareService.runKeyboardBufferCalibrationTest(report.mode);
    setReport(refreshed);
    soundManager.playClick();
    if (onConfigUpdated) onConfigUpdated();
  };

  const handleLiveBoxKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const eventTs = typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : performance.now();

    if (e.key === 'Enter') {
      e.preventDefault();
      const raw = liveInputText.trim() || '0019188086';
      const pts = liveTimingsRef.current;
      const deltas = pts.map(p => p.deltaMs);
      const parsed = parseTaiwanLotteryBarcode(raw);
      const nonZero = deltas.slice(1);
      const minMs = nonZero.length > 0 ? Math.min(...nonZero) : 0;
      const maxMs = nonZero.length > 0 ? Math.max(...nonZero) : 0;
      const avgMs = nonZero.length > 0
        ? Math.round((nonZero.reduce((a, b) => a + b, 0) / nonZero.length) * 10) / 10
        : 0;
      const sorted = [...nonZero].sort((a, b) => a - b);
      const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? maxMs;
      const totalMs = Math.round(nonZero.reduce((a, b) => a + b, 0) * 10) / 10;
      const cps = totalMs > 0 ? Math.round((raw.length / (totalMs / 1000))) : 120;
      const hasBreach = pts.some((t, idx) => idx > 0 && !t.passedThreshold);
      const safetyMargin = Math.round((thresholdMs - maxMs) * 10) / 10;

      const customReport: KeyboardBufferCalibrationReport = {
        mode: 'LIVE_HARDWARE',
        rawInput: raw,
        capturedBuffer: hasBreach ? raw.slice(-3) : raw,
        parsedCode: parsed.standardTicketCode || raw,
        bookSerial: parsed.bookSerial,
        ticketNo: parsed.ticketNoString,
        isComplete: (parsed.isComplete || raw.length >= 6) && !hasBreach,
        keystrokeTimings: pts.length > 0 ? pts : report.keystrokeTimings,
        minIntervalMs: minMs,
        avgIntervalMs: avgMs,
        p95IntervalMs: p95Ms,
        maxIntervalMs: maxMs,
        totalDurationMs: totalMs,
        charsPerSecond: cps,
        configuredThresholdMs: thresholdMs,
        recommendedThresholdMs: hasBreach && maxMs <= 85 ? Math.min(100, Math.ceil((maxMs + 15) / 5) * 5) : 50,
        is50msOptimal: !hasBreach && maxMs <= 45,
        bufferResetCount: liveResetsRef.current,
        safetyMarginMs: safetyMargin,
        verdict: hasBreach
          ? (minMs > thresholdMs ? 'HUMAN_REJECTED' : 'THRESHOLD_EXCEEDED')
          : maxMs > 25
          ? 'PASS_WITH_JITTER'
          : 'OPTIMAL',
        verdictTitle: hasBreach
          ? (minMs > thresholdMs
              ? '人為手動打字已自動排除 (> 閾值)'
              : `實測字元間隔峰值 (${maxMs}ms) 超過 ${thresholdMs}ms 閾值`)
          : `實機條碼槍緩衝區校準通過 (平均 ${avgMs}ms / 峰值 ${maxMs}ms <= ${thresholdMs}ms)`,
        verdictDetail: hasBreach
          ? `實測輸入「${raw}」期間最高間隔達 ${maxMs}ms，高於 ${thresholdMs}ms 閾值，緩衝區自動重置 ${liveResetsRef.current} 次。`
          : `實測輸入「${raw}」所有字元間隔均低於 ${thresholdMs}ms（安全裕度 ${safetyMargin}ms），解析結果：${parsed.standardTicketCode || raw}。`,
        timestamp: Date.now()
      };

      setReport(customReport);
      setLiveInputText('');
      liveTimingsRef.current = [];
      lastLiveKeyTsRef.current = 0;
      liveResetsRef.current = 0;
      setIsLiveCalibrating(false);
      soundManager.playSuccess();
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const idx = liveTimingsRef.current.length;
      const delta = idx === 0 || lastLiveKeyTsRef.current === 0
        ? 0
        : Math.max(0.5, Math.round((eventTs - lastLiveKeyTsRef.current) * 10) / 10);
      lastLiveKeyTsRef.current = eventTs;
      const passed = idx === 0 || delta <= thresholdMs;
      if (!passed) {
        liveResetsRef.current += 1;
      }
      liveTimingsRef.current.push({
        index: idx + 1,
        char: e.key,
        deltaMs: delta,
        timestamp: Date.now(),
        passedThreshold: passed,
        thresholdMs
      });
    }
  };

  const bdnmPreview = formatDaiDaiBdnmCommand(customBdnmInput);
  const chartMaxScaleMs = Math.max(80, thresholdMs + 25, report.maxIntervalMs + 10);
  const thresholdLinePercent = Math.min(92, Math.max(15, Math.round((thresholdMs / chartMaxScaleMs) * 100)));
  const standaloneHref = typeof window !== 'undefined' ? window.location.href : '/';

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 space-y-6">
      {/* Header: FT-6800 & DaiDai B208BJ 鍵盤緩衝區速率診斷 & 50ms 視覺化校準中心 */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="p-2 rounded-lg bg-indigo-600 text-white shrink-0">
              <Gauge className="w-4 h-4" />
            </span>
            <h4 className="text-sm sm:text-base font-bold text-slate-900">
              DaiDai B208BJ 藍牙條碼槍配對 &amp; FT-6800 鍵盤緩衝區 50ms 視覺化校準中心
            </h4>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
            <span className={report.is50msOptimal ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
              {report.is50msOptimal ? '50ms 閾值最佳化 (OPTIMAL)' : `建議微調至 ${report.recommendedThresholdMs}ms`}
            </span>
            <span aria-hidden="true">·</span>
            <span>DaiDai B208BJ (400次/秒 · BLE SCAN)</span>
            <span aria-hidden="true">·</span>
            <span>合創 FT-6800 (5~10ms DataMatrix)</span>
          </div>
          <p className="text-xs text-slate-500 leading-relaxed max-w-3xl">
            即時讀取 <code>e.timeStamp</code> 鍵盤緩衝區字元間隔速率（ms/字元），同時支援 <strong>DaiDai B208BJ 多功能條碼掃描槍（有線 / 2.4G 無線 / 藍牙 BLE）</strong> 與 <strong>合創 FT-6800</strong> 高速掃碼攔截，自動排除人類手動打字（&gt;{thresholdMs}ms）且不掉字。
          </p>
        </div>

        {/* Threshold Selector */}
        <div className="flex items-center gap-2 shrink-0 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
          <Sliders className="w-4 h-4 text-indigo-600 shrink-0" />
          <div className="text-xs">
            <div className="font-bold text-slate-800 whitespace-nowrap">當前時間差閾值</div>
            <div className="text-[10px] text-slate-500 font-mono whitespace-nowrap">有線 50ms / 藍牙 50~65ms</div>
          </div>
          <div className="flex items-center gap-1 ml-2">
            {[30, 50, 65, 80].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => handleThresholdChange(val)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                  thresholdMs === val
                    ? 'bg-indigo-600 text-white'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                {val}ms
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 藍牙即時連線監控指示燈 + 開啟即配對專區 (Web Bluetooth GATT + BLE-HID 雙模直連) */}
      <div
        className={`rounded-xl border p-4 sm:p-5 space-y-4 transition-colors ${
          bleState.status === 'CONNECTION_LOST'
            ? 'border-rose-500 bg-slate-900 text-slate-100'
            : bleState.enabled
            ? 'border-emerald-500/60 bg-slate-900 text-slate-100'
            : 'border-blue-200 bg-slate-900 text-slate-100'
        }`}
      >
        {/* 藍牙即時連線監控指示燈狀態列 (Real-Time Bluetooth Link Indicator Lamp) */}
        <div
          data-testid="ble-live-monitor-bar"
          className={`rounded-xl border px-4 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3 ${
            bleState.status === 'CONNECTION_LOST'
              ? 'bg-rose-950/75 border-rose-500/60'
              : bleState.status === 'SCANNING'
              ? 'bg-amber-950/60 border-amber-500/50'
              : bleState.enabled
              ? 'bg-emerald-950/60 border-emerald-500/50'
              : 'bg-slate-950/80 border-slate-700'
          }`}
        >
          <div className="flex flex-wrap items-center gap-3">
            {/* 實體化即時連線監控指示燈號 */}
            <div
              data-testid="ble-live-indicator-lamp"
              className="relative flex items-center justify-center w-8 h-8 rounded-full bg-slate-950 border border-slate-700 shrink-0"
              aria-hidden="true"
            >
              {bleState.status === 'CONNECTION_LOST' ? (
                <>
                  <span className="absolute w-4 h-4 rounded-full bg-rose-500 animate-ping opacity-75" />
                  <span className="relative w-3.5 h-3.5 rounded-full bg-rose-500 ring-4 ring-rose-500/30" />
                </>
              ) : bleState.status === 'SCANNING' ? (
                <>
                  <span className="absolute w-4 h-4 rounded-full bg-amber-400 animate-ping opacity-75" />
                  <span className="relative w-3.5 h-3.5 rounded-full bg-amber-400 ring-4 ring-amber-400/30" />
                </>
              ) : bleState.enabled ? (
                <>
                  <span className="absolute w-4 h-4 rounded-full bg-emerald-400 animate-pulse opacity-60" />
                  <span className="relative w-3.5 h-3.5 rounded-full bg-emerald-400 ring-4 ring-emerald-400/30" />
                </>
              ) : (
                <span className="relative w-3.5 h-3.5 rounded-full bg-slate-500 ring-4 ring-slate-500/20" />
              )}
            </div>

            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-bold">
                <span className="text-slate-300">藍牙即時連線監控指示燈：</span>
                {bleState.status === 'CONNECTION_LOST' ? (
                  <span className="text-rose-300 font-extrabold">
                    紅燈閃爍 · 連線已中斷（請重新掃描配對）
                  </span>
                ) : bleState.status === 'SCANNING' ? (
                  <span className="text-amber-300 font-extrabold">
                    黃燈閃爍 · 正在掃描搜尋 BLE SCAN...
                  </span>
                ) : bleState.status === 'CONNECTED_GATT' ? (
                  <span className="text-emerald-300 font-extrabold">
                    綠燈常亮 · GATT 透傳即時連線正常 ({bleState.deviceName})
                  </span>
                ) : bleState.status === 'READY_BLE_HID' ? (
                  <span className="text-emerald-300 font-extrabold">
                    綠燈常亮 · BLE-HID 藍牙鍵盤連線就緒 ({bleState.deviceName || 'BLE SCAN'})
                  </span>
                ) : (
                  <span className="text-slate-400 font-semibold">
                    灰燈待命 · 尚未配對藍牙掃描槍
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
                <span>
                  巡檢狀態：
                  {bleState.enabled
                    ? `每 2.5 秒自動心跳監控中${
                        bleState.lastHeartbeatTs
                          ? `（更新於 ${new Date(bleState.lastHeartbeatTs).toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })}）`
                          : ''
                      }`
                    : bleState.status === 'CONNECTION_LOST' && bleState.lastDisconnectedAt
                    ? `斷線時間 ${new Date(bleState.lastDisconnectedAt).toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })} · 已啟動斷線保護警報`
                    : '待命監聽中（配對後自動啟動斷線警報）'}
                </span>
                {bleState.batteryLevel !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 text-emerald-300 font-bold">
                      <BatteryCharging className="w-3.5 h-3.5" />
                      電量 {bleState.batteryLevel}%
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {bleState.status === 'CONNECTION_LOST' && (
              <button
                type="button"
                onClick={handleOpenBluetoothAndPair}
                className="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-bold text-xs transition cursor-pointer whitespace-nowrap shrink-0"
              >
                立即重新掃描配對
              </button>
            )}
            <button
              type="button"
              onClick={handleSimulateBleDisconnect}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 font-bold text-xs transition cursor-pointer whitespace-nowrap shrink-0"
              title="模擬藍牙訊號中斷，測試紅燈警示與自動重新配對彈窗"
            >
              模擬斷線測試
            </button>
          </div>
        </div>

        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {bleState.enabled ? (
                <BluetoothConnected className="w-5 h-5 text-sky-400 shrink-0" />
              ) : bleState.status === 'CONNECTION_LOST' ? (
                <BluetoothOff className="w-5 h-5 text-rose-400 shrink-0" />
              ) : (
                <Bluetooth className="w-5 h-5 text-slate-400 shrink-0" />
              )}
              <span className="text-sm font-bold text-white">
                DaiDai B208BJ 藍牙一鍵開啟配對中心（預設藍牙名稱：{DAIDAI_B208BJ_REFERENCE.defaultBleName}）
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              先將掃描槍<strong>按住按鍵 18 秒</strong>切換至藍牙模式（或掃描說明書 P.2「*藍芽 BLE-HID 配對 / 藍芽 BLE 透傳模式」），再點擊右側按鈕即可開啟藍牙搜尋 <code>BLE SCAN</code> 完成配對。當藍牙連線意外中斷時，系統會自動觸發醒目彈窗提醒重新掃描配對。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isPairingBle}
              onClick={handleOpenBluetoothAndPair}
              className="px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 font-bold text-xs transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Bluetooth className="w-4 h-4" />
              <span>{isPairingBle ? '搜尋 BLE SCAN 中...' : '開啟藍牙即可配對'}</span>
            </button>

            <button
              type="button"
              onClick={handleEnableBleHidReady}
              className="px-3.5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Keyboard className="w-4 h-4" />
              <span>BLE-HID 免驅動就緒</span>
            </button>

            {bleState.enabled && (
              <button
                type="button"
                onClick={handleDisconnectBluetooth}
                className="px-3 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-rose-300 border border-slate-700 font-bold text-xs transition cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <BluetoothOff className="w-3.5 h-3.5" />
                <span>中斷藍牙</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800 text-xs text-slate-300">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={filterBleScanOnly}
              onChange={(e) => setFilterBleScanOnly(e.target.checked)}
              className="w-4 h-4 rounded text-sky-500"
            />
            <span>僅過濾顯示 <code>BLE SCAN / B208 / DaiDai</code> 藍牙條碼槍（若曾用 <code>%% BDNM</code> 改名請取消勾選以顯示全部藍牙裝置）</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {bleState.iframeBlockedHint && (
              <a
                href={standaloneHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition whitespace-nowrap shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>獨立視窗開啟以喚起 Chrome 藍牙清單</span>
              </a>
            )}
            <a
              href={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 font-bold text-xs transition whitespace-nowrap shrink-0"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>開啟 B208BJ 原版說明書 PDF</span>
            </a>
          </div>
        </div>

        {(bleFeedback || bleState.enabled || bleState.status === 'CONNECTION_LOST') && (
          <div
            className={`p-3 rounded-lg border text-xs leading-relaxed ${
              bleState.status === 'CONNECTION_LOST'
                ? 'bg-rose-950/70 border-rose-500/50 text-rose-200'
                : bleFeedback?.type === 'warning'
                ? 'bg-amber-950/60 border-amber-500/40 text-amber-200'
                : 'bg-slate-950/80 border-sky-500/30 text-sky-200'
            }`}
          >
            {bleFeedback ? bleFeedback.text : bleState.statusText}
          </div>
        )}
      </div>

      {/* Live Buffer Speed Metrics Row (Original Screenshot 6 KPI Cards) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">平均字元間隔 (Avg)</div>
          <div className="text-lg font-black font-mono text-slate-900 tabular-nums mt-0.5">
            {report.avgIntervalMs} <span className="text-xs font-normal text-slate-500">ms</span>
          </div>
          <div className="text-[10px] text-emerald-600 font-mono mt-0.5 tabular-nums">
            有線 5~10ms / 藍牙 10~15ms
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">最大延遲峰值 (Max)</div>
          <div
            className={`text-lg font-black font-mono tabular-nums mt-0.5 ${
              report.maxIntervalMs <= thresholdMs ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            {report.maxIntervalMs} <span className="text-xs font-normal text-slate-500">ms</span>
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-0.5 tabular-nums">
            P95: {report.p95IntervalMs}ms / Min: {report.minIntervalMs}ms
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">{thresholdMs}ms 安全裕度 (Margin)</div>
          <div
            className={`text-lg font-black font-mono tabular-nums mt-0.5 ${
              report.safetyMarginMs >= 15
                ? 'text-emerald-700'
                : report.safetyMarginMs >= 0
                ? 'text-amber-600'
                : 'text-rose-600'
            }`}
          >
            {report.safetyMarginMs > 0 ? `+${report.safetyMarginMs}` : report.safetyMarginMs}{' '}
            <span className="text-xs font-normal text-slate-500">ms</span>
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-0.5 tabular-nums">
            閾值 {thresholdMs}ms - 峰值 {report.maxIntervalMs}ms
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">鍵盤緩衝吞吐速率</div>
          <div className="text-lg font-black font-mono text-indigo-700 tabular-nums mt-0.5">
            {report.charsPerSecond} <span className="text-xs font-normal text-slate-500">字元/秒</span>
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-0.5 tabular-nums">
            總耗時: {report.totalDurationMs}ms ({report.keystrokeTimings.length} 碼)
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">條碼完整性檢核</div>
          <div className="mt-1">
            {report.isComplete ? (
              <span className="font-mono font-bold text-xs text-emerald-700">
                COMPLETE (無掉字)
              </span>
            ) : (
              <span className="font-mono font-bold text-xs text-rose-700">
                INCOMPLETE (攔截)
              </span>
            )}
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-1 truncate">
            解析: {report.parsedCode || '已排除'}
          </div>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500 font-medium">緩衝區防呆重置次數</div>
          <div className="text-lg font-black font-mono text-slate-900 tabular-nums mt-0.5">
            {report.bufferResetCount} <span className="text-xs font-normal text-slate-500">次</span>
          </div>
          <div className="text-[10px] text-slate-500 font-mono mt-0.5 tabular-nums">
            &gt;{thresholdMs}ms 自動清空計數
          </div>
        </div>
      </div>

      {/* DaiDai 多功能條碼掃描槍 (B208BJ) 完整操作說明與規格手冊 (寫入面板專區) */}
      <div ref={manualSectionRef} className="border border-slate-200 rounded-xl overflow-hidden bg-white">
        <div className="bg-slate-50 border-b border-slate-200 px-4 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-indigo-600 shrink-0" />
            <div>
              <h5 className="text-xs sm:text-sm font-bold text-slate-900">
                {DAIDAI_B208BJ_REFERENCE.productNameZh} 產品使用及規格操作說明書
              </h5>
              <p className="text-[11px] text-slate-500">
                出廠時已完成設定可直接使用；若無特殊功能需求，請勿隨意掃描說明書測試條碼，避免設定出錯造成無法使用。
              </p>
            </div>
          </div>

          {/* 5-Tab Segmented Navigation */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {[
              { id: 'ble_pair' as ManualTabKey, label: '01. 藍牙配對與無線切換' },
              { id: 'work_sleep' as ManualTabKey, label: '02. 工作模式與休眠' },
              { id: 'decode_prefix' as ManualTabKey, label: '03. 解碼/前後綴/隱藏碼' },
              { id: 'specs_warranty' as ManualTabKey, label: '04. 規格與保固須知' },
              { id: 'pdf_viewer' as ManualTabKey, label: '05. 螢幕設定條碼 PDF' }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveManualTab(tab.id)}
                className={`px-2.5 py-1.5 rounded-md text-[11px] font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                  activeManualTab === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 sm:p-5 text-xs text-slate-700 space-y-4">
          {activeManualTab === 'ble_pair' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 space-y-3">
                <div className="text-sm font-bold text-slate-900">
                  01. 無線部分內容設置：藍牙模式 / 2.4G 無線 USB 模式切換（說明書 P.2 ~ P.4）
                </div>
                <ol className="space-y-2 list-decimal list-inside leading-relaxed text-slate-700">
                  <li>
                    <strong>長按 18 秒雙模快速切換：</strong>按住掃描槍上按鍵 <strong>18 秒</strong>，即可在 <code>BLE-HID（藍牙）</code> 與 <code>接收器（2.4G USB 無線）</code> 之間來回切換（長按 18 秒亦可執行關機）。
                  </li>
                  <li>
                    <strong>出廠預設藍牙名稱：</strong>預設為 <code>BLE SCAN</code>（8 個字符，共可顯示 16 個字符，名稱後方會附帶 <strong>4 位隨機生成的數字 ID 號</strong>，不可自訂尾碼）。
                  </li>
                  <li>
                    <strong>兩種藍牙連線模式（依現場需求擇一）：</strong>
                    <div className="mt-1.5 pl-4 space-y-1 text-slate-600">
                      <div>
                        · <strong>*藍芽 BLE-HID 配對（預設推薦）：</strong>模擬藍牙鍵盤輸入，Windows / Mac / Android / iOS 搜尋 <code>BLE SCAN</code> 配對後免裝驅動直接掃入本系統。
                      </div>
                      <div>
                        · <strong>藍芽 BLE 透傳模式：</strong>掃描說明書 P.2「藍芽 BLE 透傳模式」後，點擊本面板上方「開啟藍牙即可配對」直接建立瀏覽器 GATT 通道。
                      </div>
                    </div>
                  </li>
                  <li>
                    <strong>其他無線功能設置碼（說明書 P.2，可切換至第 05 頁籤直接對螢幕掃碼）：</strong>
                    <code>接收器配對</code>、<code>*藍芽 BLE-HID 配對</code>、<code>藍芽 BLE 透傳模式</code>、<code>電池電量顯示</code>、<code>關機</code>、<code>無線恢復出廠設置</code>、<code>USB 虛擬串口</code>、<code>*USB HID 鍵盤</code>、<code>禁止震動</code>、<code>啟用震動</code>。
                  </li>
                </ol>
              </div>

              {/* 藍牙名稱更改說明與 %% BDNM 指令產生器 */}
              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="font-bold text-slate-900 text-xs">
                  八、藍牙名稱更改操作說明與 <code>%% BDNM</code> 計算器（P.3 ~ P.4）
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  修改藍牙名稱須在前方加上 8 個固定字符 <code>%% BDNM：X</code>（第 8 碼 <code>X</code> 代表後續有效字數：超過 9 時以 <code>A~G</code> 替代，<code>A=10</code> ... <code>G=16</code>，上限 16 字符）。設定成功後會<strong>自動關機</strong>；若手機曾配對過，須先取消原設備配對再重新搜尋連接。
                </p>

                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold text-slate-700">
                    輸入欲設定之藍牙設備名稱（最多 16 字符，支援英數與符號）：
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={16}
                      value={customBdnmInput}
                      onChange={(e) => setCustomBdnmInput(e.target.value)}
                      placeholder="例如 BLE SCAN 或 CHAOFU-POS1"
                      className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={handleCopyBdnm}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] transition cursor-pointer flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      {copiedBdnm ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedBdnm ? '已複製' : '複製設定碼'}</span>
                    </button>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-900 text-emerald-300 font-mono text-xs tabular-nums">
                    設定條碼字串：{bdnmPreview.commandText}
                  </div>
                  <div className="text-[10px] text-slate-500 leading-relaxed">
                    {bdnmPreview.note}（手冊範例：<code>%% BDNM：8BLE SCAN</code> → 顯示 <code>BLE SCAN</code>；<code>%% BDNM：9Q123456 - 7</code> → 顯示 <code>Q123456 - 7</code>）
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeManualTab === 'work_sleep' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-3">
                <div className="text-sm font-bold text-slate-900">02. 工作模式與休眠時間設定（說明書 P.2）</div>
                <div className="space-y-2 leading-relaxed">
                  <div>
                    <span className="font-bold text-slate-900">二、工作模式設定（最高儲存 50 萬條碼）：</span>
                    <ul className="mt-1 space-y-1 text-slate-600 list-disc list-inside">
                      <li><strong>*實時模式（預設）：</strong>掃描後立即透過藍牙 / 2.4G / USB 傳送至收銀系統。</li>
                      <li><strong>盤點模式：</strong>條碼暫存於掃描槍內建記憶體，待回櫃台後依序掃描 <code>盤點數據總數</code>、<code>盤點數據上傳</code>、<code>清除盤點數據</code>。</li>
                      <li><strong>不丟失模式：</strong>訊號超出範圍時自動暫存，恢復連線後續傳。</li>
                    </ul>
                  </div>

                  <div className="pt-2 border-t border-slate-100">
                    <span className="font-bold text-slate-900">三、休眠時間設定（兩步掃碼法）：</span>
                    <p className="text-slate-600 mt-0.5">
                      操作說明：<strong>請先掃左側「休眠時間設定」碼，再掃所需時間「XX 秒/分」條碼</strong>。
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[11px] text-slate-700 tabular-nums">
                      {DAIDAI_B208BJ_REFERENCE.sleepOptions.map((opt) => (
                        <span key={opt} className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200">
                          {opt}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="text-sm font-bold text-slate-900">USB 上傳速度、iOS 虛擬鍵盤與多國語言編碼（說明書 P.2 ~ P.3）</div>
                <div className="space-y-2 leading-relaxed text-slate-600">
                  <div>
                    <strong className="text-slate-900">四、USB 對上速度設置：</strong>提供 <code>0.1 秒</code>、<code>0.5 秒</code>、<code>1 秒</code> 三段間隔（收銀連刷建議維持出廠最快速度，搭配上方 50ms 鍵盤緩衝區校準）。
                  </div>
                  <div>
                    <strong className="text-slate-900">五、iOS 虛擬鍵盤設置：</strong>連接 iPhone / iPad 藍牙 HID 時，可掃描「顯示/隱藏 iOS 虛擬鍵盤」或開啟「<strong>雙擊按鍵 顯示/隱藏 iOS 虛擬鍵盤</strong>」。
                  </div>
                  <div>
                    <strong className="text-slate-900">七、多國語言鍵盤輸入：</strong>預設 <code>*英語</code>（相容本系統物理鍵碼 <code>e.code</code> 注音防呆還原），另支援德、法、義、葡、西、芬蘭、捷克、日本、土耳其等配置。
                  </div>
                  <div>
                    <strong className="text-slate-900">八、上傳數據編碼格式：</strong>支援 <code>*WORD/TXT 輸入 (ASCII 編碼)</code> 與 <code>通信軟體輸入 (UNICODE 編碼)</code>，含中文、日語、韓語、俄語、泰語等語系選擇。
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeManualTab === 'decode_prefix' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="space-y-2.5 leading-relaxed">
                  <div className="text-sm font-bold text-slate-900">03. 解碼輸出、回車換行、前後綴與隱藏字符（說明書 P.4 ~ P.7）</div>
                  <p className="text-slate-600">
                    <strong className="text-slate-900">恢復出廠設置：</strong>讀取「恢復出廠設置」會將自訂參數全部還原預設，恢復後掃描模式預設為「<strong>手動掃描模式</strong>」（另可掃碼切換 <code>連續掃描模式</code>、<code>閃爍模式</code>、<code>串口模式</code>、查詢 <code>版本號</code>）。
                  </p>
                  <p className="text-slate-600">
                    <strong className="text-slate-900">蜂鳴器與回車換行：</strong>支援 <code>開啟聲音 / 關閉聲音</code>；結尾符支援 <code>回車</code>、<code>回車換行</code>、<code>取消回車 (CCD 無效)</code>（本系統 POS 建議保持預設「回車」以觸發極速收單）。
                  </p>
                  <p className="text-slate-600">
                    <strong className="text-slate-900">1. 增加前後綴（最多 32 字符）：</strong>第一步先掃「增加前綴」或「增加後綴」（會自動清除先前設定）→ 第二步依序掃描 P.6~P.7「前後綴字符條碼」→ 完成後掃「退出增加前後綴」（亦可掃「清除所有前綴/後綴字符」）。
                  </p>
                  <p className="text-slate-600">
                    <strong className="text-slate-900">2. 隱藏前/後/中間字符步驟：</strong>
                    <br />· 隱藏前字符：先掃「隱藏前字符」→ 再掃數字碼 <code>0</code>、<code>2</code>（例：<code>123456789</code> 變為 <code>3456789</code>）。
                    <br />· 隱藏後字符：先掃「隱藏後字符」→ 再掃數字碼 <code>0</code>、<code>3</code>（例：<code>123456789</code> 變為 <code>123456</code>）。
                    <br />· 隱藏中間字符：先掃「隱藏中間字符」→ 再掃「隱藏第 N 個字符開始」→ 再掃數字碼 <code>0</code>、<code>3</code>（例：隱藏 456 變為 <code>123789</code>）。
                  </p>
                </div>

                <div className="space-y-2.5">
                  <div className="text-xs font-bold text-slate-900">
                    十、條碼 ID 對應表（表 1-1，說明書 P.8 ~ P.9）
                  </div>
                  <p className="text-[11px] text-slate-500">
                    支援特殊與普通一維碼（巴西銀行碼 ITF25/Code128、GS1、反相條碼、CODE39 FullASCII/MOD43、CODE32、UPC-A、UPC-E、EAN13 轉 ISBN/ISSN、CODE93、MSI、PLESSEY、郵政/航空 25 碼）：
                  </p>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 font-mono text-[11px] tabular-nums">
                    {DAIDAI_B208BJ_CODE_ID_TABLE.map((entry) => (
                      <div
                        key={`${entry.codeId}-${entry.symbology}`}
                        className="px-2 py-1.5 rounded bg-slate-50 border border-slate-200 flex items-center justify-between"
                      >
                        <span className="text-slate-700 truncate">{entry.symbology}</span>
                        <strong className="text-indigo-700 ml-1">{entry.codeId}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeManualTab === 'specs_warranty' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7">
                <div className="text-sm font-bold text-slate-900 mb-2">04. DaiDai B208BJ 產品規格表（說明書 P.1 &amp; P.11）</div>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                  {[
                    ['中文名稱 / 廠牌型號', `${DAIDAI_B208BJ_REFERENCE.productNameZh} · 廠牌 ${DAIDAI_B208BJ_REFERENCE.brand}`],
                    ['解碼類型 / 掃描介質', `${DAIDAI_B208BJ_REFERENCE.decodeType}（可直接掃描手機與電腦螢幕條碼）`],
                    ['傳輸方式 / 距離', `${DAIDAI_B208BJ_REFERENCE.transmissionModes} · 最遠 ${DAIDAI_B208BJ_REFERENCE.wirelessRange}`],
                    ['掃描速度 / 精度 / 容量', `${DAIDAI_B208BJ_REFERENCE.scanSpeed} · 精度 ${DAIDAI_B208BJ_REFERENCE.precision} · 儲存 ${DAIDAI_B208BJ_REFERENCE.storageCapacity}`],
                    ['相容作業系統', DAIDAI_B208BJ_REFERENCE.compatibleOs],
                    ['額定電源 / 連接埠', `${DAIDAI_B208BJ_REFERENCE.powerSupply} · USB-B*1`],
                    ['工作頻率與發射功率', DAIDAI_B208BJ_REFERENCE.frequencyAndRf],
                    ['NCC 國家認證字號', `掃描槍：${DAIDAI_B208BJ_REFERENCE.nccScanner} ｜ 接收器 (DONGLE)：${DAIDAI_B208BJ_REFERENCE.nccDongle}`]
                  ].map(([k, v]) => (
                    <div key={k} className="grid grid-cols-1 sm:grid-cols-12 px-3 py-2 gap-1">
                      <span className="sm:col-span-4 font-semibold text-slate-600">{k}</span>
                      <span className="sm:col-span-8 font-mono text-slate-900 tabular-nums">{v}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 leading-relaxed">
                <div className="text-sm font-bold text-slate-900">十一、保固登錄與維修說明（說明書 P.10 ~ P.11）</div>
                <ul className="space-y-1.5 text-slate-700 list-disc list-inside text-[11px]">
                  <li>
                    <strong>30 天內上網登錄保固：</strong>自購買收到商品確認正常無誤後，須於<strong>商品發票日期 30 天內</strong>用手機掃描說明書 P.10 二維碼登錄（填寫購買平台、消費金額、姓名/手機/地址、發票號碼、機器型號如 <code>B208</code>、機身序號）。超出 30 天或發票/型號不符者將喪失保固資格。
                  </li>
                  <li>
                    <strong>保修期限：</strong>掃描槍塑膠件享有 <strong>1 年保修及終身維護</strong>；內部電池、充電器與數據線享有 <strong>3 個月保修</strong>。
                  </li>
                  <li>
                    <strong>非免費保修範圍：</strong>超過保修期、私自拆解或鏡面破損、嚴重受損、錯誤安裝/操作損壞、機身編號塗改不符、水災/火災/雷擊等天災，或未依手冊溫濕度環境存放。
                  </li>
                  <li>
                    <strong>技術支援：</strong>如有設定或操作問題，可開啟第 05 頁籤掃描 P.11「LINE 官方帳號二維碼」聯繫原廠線上客服。
                  </li>
                </ul>
              </div>
            </div>
          )}

          {activeManualTab === 'pdf_viewer' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-slate-900">
                    05. DaiDai B208BJ 原版說明書與設定條碼單（共 11 頁，支援 B208BJ 屏幕碼直接對螢幕掃描設定）
                  </div>
                  <p className="text-[11px] text-slate-500">
                    需要切換「*藍芽 BLE-HID 配對」、「藍芽 BLE 透傳模式」、「休眠時間」或「恢復出廠設置」時，可直接用掃描槍對準下方電子說明書對應條碼掃描。
                  </p>
                </div>
                <a
                  href={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs transition whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>於新視窗放大檢視 / 列印 PDF</span>
                </a>
              </div>
              <div className="border border-slate-300 rounded-xl overflow-hidden bg-slate-100">
                <iframe
                  src={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
                  title="DaiDai 多功能條碼掃描槍 (B208BJ) 產品使用及規格說明書"
                  className="w-full h-[520px]"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Calibration Preset Scenarios & Live Physical Scanner Input */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left 7 cols: Calibration Test Buttons */}
        <div className="lg:col-span-7 bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Play className="w-3.5 h-3.5 text-indigo-600" />
              <span>一鍵執行環境視覺化校準測試 (Visual Calibration Suite)</span>
            </span>
            <span className="text-[11px] font-mono text-slate-500">
              測試模式: {report.mode}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleRunPresetCalibration('DAIDAI_B208BJ_BLE_12MS')}
              className={`p-2.5 rounded-lg border text-left transition cursor-pointer flex items-center justify-between ${
                report.mode === 'DAIDAI_B208BJ_BLE_12MS'
                  ? 'bg-sky-600 text-white border-sky-600 font-bold'
                  : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div>
                <div className="text-xs font-bold">1. DaiDai B208BJ 藍牙速率 (11.5ms)</div>
                <div className={`text-[10px] font-mono ${report.mode === 'DAIDAI_B208BJ_BLE_12MS' ? 'text-sky-100' : 'text-slate-500'}`}>
                  樣張 {DAIDAI_B208BJ_REFERENCE.sample1dBarcode} · 400次/秒 BLE SCAN
                </div>
              </div>
              <Bluetooth className="w-4 h-4 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => handleRunPresetCalibration('FT6800_OPTIMAL_8MS')}
              className={`p-2.5 rounded-lg border text-left transition cursor-pointer flex items-center justify-between ${
                report.mode === 'FT6800_OPTIMAL_8MS'
                  ? 'bg-emerald-600 text-white border-emerald-600 font-bold'
                  : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div>
                <div className="text-xs font-bold">2. FT-6800 有線晶片速率 (8ms)</div>
                <div className={`text-[10px] font-mono ${report.mode === 'FT6800_OPTIMAL_8MS' ? 'text-emerald-100' : 'text-slate-500'}`}>
                  樣張 039192-036 · 驗證 50ms 最佳裕度
                </div>
              </div>
              <Zap className="w-4 h-4 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => handleRunPresetCalibration('FT6800_10DIGIT_0019188086')}
              className={`p-2.5 rounded-lg border text-left transition cursor-pointer flex items-center justify-between ${
                report.mode === 'FT6800_10DIGIT_0019188086'
                  ? 'bg-emerald-600 text-white border-emerald-600 font-bold'
                  : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div>
                <div className="text-xs font-bold">3. 實拍 10 碼前導 0 校準 (8ms)</div>
                <div className={`text-[10px] font-mono ${report.mode === 'FT6800_10DIGIT_0019188086' ? 'text-emerald-100' : 'text-slate-500'}`}>
                  0019188086 → 019188-086 (10碼完整)
                </div>
              </div>
              <ShieldCheck className="w-4 h-4 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => handleRunPresetCalibration('USB_JITTER_32MS')}
              className={`p-2.5 rounded-lg border text-left transition cursor-pointer flex items-center justify-between ${
                report.mode === 'USB_JITTER_32MS'
                  ? 'bg-cyan-600 text-white border-cyan-600 font-bold'
                  : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div>
                <div className="text-xs font-bold">4. 藍牙 / 2.4G 微抖動測試 (32ms)</div>
                <div className={`text-[10px] font-mono ${report.mode === 'USB_JITTER_32MS' ? 'text-cyan-100' : 'text-slate-500'}`}>
                  模擬無線訊號抖動 8~32ms &lt; 50ms 通過
                </div>
              </div>
              <Activity className="w-4 h-4 shrink-0" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleRunPresetCalibration('HUMAN_TYPING_120MS')}
                className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                  report.mode === 'HUMAN_TYPING_120MS'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5" />
                <span>5. 人類打字排除 (120ms)</span>
              </button>

              <button
                type="button"
                onClick={() => handleRunPresetCalibration('THRESHOLD_BREACH_65MS')}
                className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
                  report.mode === 'THRESHOLD_BREACH_65MS'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>6. 65ms 延遲斷字攔截</span>
              </button>
            </div>

            {report.recommendedThresholdMs !== thresholdMs && (
              <button
                type="button"
                onClick={() => handleThresholdChange(report.recommendedThresholdMs)}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs transition cursor-pointer flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>套用建議閾值 ({report.recommendedThresholdMs}ms)</span>
              </button>
            )}
          </div>
        </div>

        {/* Right 5 cols: Live Scanner / Bluetooth / Keyboard Input Box */}
        <div className="lg:col-span-5 bg-slate-900 text-white rounded-xl p-4 flex flex-col justify-between space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
                <Keyboard className="w-4 h-4" />
                <span>實機藍牙 (BLE SCAN) / 有線條碼槍即時測速區</span>
              </span>
              <span className="text-[10px] font-mono text-slate-400">
                e.timeStamp 奈秒級計時
              </span>
            </div>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              配對好 <strong>DaiDai B208BJ (BLE SCAN)</strong> 或連接 <strong>FT-6800</strong> 後，點擊下方輸入框直接扣板機刷碼（或手動敲鍵盤按 Enter），即時檢視每個字元的時間差波形。
            </p>
          </div>

          <div className="space-y-2">
            <input
              type="text"
              data-allow-global-scan="true"
              value={liveInputText}
              onFocus={() => {
                setIsLiveCalibrating(true);
                liveTimingsRef.current = [];
                lastLiveKeyTsRef.current = 0;
                liveResetsRef.current = 0;
              }}
              onBlur={() => setIsLiveCalibrating(false)}
              onChange={(e) => setLiveInputText(e.target.value)}
              onKeyDown={handleLiveBoxKeyDown}
              placeholder={isLiveCalibrating ? '請直接扣板機刷入條碼或敲擊鍵盤後按 Enter...' : '點擊此處開始實機藍牙 / 有線刷碼測速...'}
              className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-emerald-500/50 focus:border-emerald-400 text-emerald-300 font-mono text-xs placeholder:text-slate-500 focus:outline-none"
            />
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 tabular-nums">
              <span>原始輸入: {report.rawInput}</span>
              <span>擷取緩衝: {report.capturedBuffer || '(空 - 手動打字已排除)'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Visual Per-Character Keystroke Interval Bar Chart vs Threshold Line */}
      <div className="bg-slate-950 text-slate-100 rounded-xl p-4 sm:p-5 space-y-4 border border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <div className="text-xs font-bold text-white flex items-center gap-2">
              <span>逐字元鍵盤緩衝區時間差頻譜圖 (Per-Character Keystroke Interval Spectrum)</span>
              <span className="text-[11px] font-mono text-indigo-300 tabular-nums">
                · 閾值基準線 {thresholdMs}ms
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              綠色柱 (&le;15ms) 為 B208BJ / FT-6800 極速區；青色柱 (15~{thresholdMs}ms) 為無線藍牙容許緩衝區；紅色柱 (&gt;{thresholdMs}ms) 為超時斷字或人類打字排除。
            </p>
          </div>
          <div className="flex items-center gap-3 text-[10px] font-mono shrink-0">
            <span className="flex items-center gap-1 text-emerald-400">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" /> &le;15ms 晶片極速
            </span>
            <span className="flex items-center gap-1 text-cyan-400">
              <span className="w-2.5 h-2.5 rounded-xs bg-cyan-500 inline-block" /> 15~{thresholdMs}ms 藍牙容許抖動
            </span>
            <span className="flex items-center gap-1 text-rose-400">
              <span className="w-2.5 h-2.5 rounded-xs bg-rose-500 inline-block" /> &gt;{thresholdMs}ms 超時重置
            </span>
          </div>
        </div>

        {/* Bar Chart Area */}
        <div className="relative h-44 pt-6 pb-8 px-2 bg-slate-900/90 rounded-lg border border-slate-800/80 flex items-end justify-around gap-1.5 overflow-x-auto">
          <div
            style={{ bottom: `${thresholdLinePercent}%` }}
            className="absolute left-0 right-0 border-t-2 border-dashed border-amber-400/90 z-10 flex items-center justify-end pr-2 pointer-events-none"
          >
            <span className="bg-amber-400 text-slate-950 text-[10px] font-mono font-black px-1.5 py-0.5 rounded -mt-5">
              {thresholdMs}ms 掃描攔截閾值線
            </span>
          </div>

          {report.keystrokeTimings.map((pt) => {
            const heightPct = pt.index === 1
              ? 8
              : Math.min(96, Math.max(8, Math.round((pt.deltaMs / chartMaxScaleMs) * 100)));
            const barColor =
              pt.index === 1
                ? 'bg-slate-600'
                : !pt.passedThreshold
                ? 'bg-rose-500'
                : pt.deltaMs <= 15
                ? 'bg-emerald-500'
                : 'bg-cyan-400';

            return (
              <div
                key={pt.index}
                className="flex-1 min-w-[26px] max-w-[54px] h-full flex flex-col justify-end items-center group relative"
              >
                <div className="text-[10px] font-mono text-slate-300 mb-1 tabular-nums">
                  {pt.index === 1 ? '起始' : `${pt.deltaMs}ms`}
                </div>
                <div className="w-full h-28 flex items-end justify-center">
                  <div
                    style={{ height: `${heightPct}%` }}
                    className={`w-full max-w-[26px] rounded-t transition-opacity duration-150 ${barColor}`}
                  />
                </div>
                <div className="mt-1.5 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-xs font-mono font-bold text-white">
                  {pt.char}
                </div>
                <div className="text-[9px] font-mono text-slate-500 mt-0.5 tabular-nums">#{pt.index}</div>
              </div>
            );
          })}
        </div>

        {/* Verdict Banner */}
        <div
          className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            report.verdict === 'OPTIMAL'
              ? 'bg-emerald-950/70 border-emerald-500/40 text-emerald-100'
              : report.verdict === 'PASS_WITH_JITTER'
              ? 'bg-cyan-950/70 border-cyan-500/40 text-cyan-100'
              : report.verdict === 'HUMAN_REJECTED'
              ? 'bg-indigo-950/70 border-indigo-500/40 text-indigo-100'
              : 'bg-rose-950/70 border-rose-500/40 text-rose-100'
          }`}
        >
          <div className="space-y-1">
            <div className="text-xs sm:text-sm font-bold flex items-center gap-2">
              {report.verdict === 'THRESHOLD_EXCEEDED' ? (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              ) : (
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <span>{report.verdictTitle}</span>
            </div>
            <p className="text-[11px] opacity-90 leading-relaxed">{report.verdictDetail}</p>
          </div>

          {!compact && (
            <div className="shrink-0 text-right font-mono text-[11px] bg-slate-900/90 px-3 py-2 rounded-lg border border-slate-700 tabular-nums">
              <div className="text-slate-400">標準條碼解析結果</div>
              <div className="text-emerald-400 font-bold text-xs">
                {report.parsedCode || 'N/A (手動輸入已排除)'}
              </div>
              {report.bookSerial && (
                <div className="text-[10px] text-slate-300">
                  本號 {report.bookSerial} · 張號 #{report.ticketNo}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {renderDisconnectModal && (
        <BluetoothDisconnectModal
          onNavigateToManualBarcodes={() => {
            setActiveManualTab('pdf_viewer');
            manualSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
          }}
          onReconnected={() => {
            setThresholdMs(hardwareService.getWorkstationConfig().interKeySpeedThresholdMs || 50);
            if (onConfigUpdated) onConfigUpdated();
          }}
        />
      )}
    </div>
  );
};
