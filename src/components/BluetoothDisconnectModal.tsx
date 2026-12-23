import React, { useState, useEffect, useRef } from 'react';
import {
  BluetoothOff,
  Bluetooth,
  Keyboard,
  AlertTriangle,
  FileText,
  X,
  RefreshCw,
  ExternalLink
} from 'lucide-react';
import {
  hardwareService,
  BluetoothScannerState,
  DAIDAI_B208BJ_REFERENCE
} from '../utils/webSerial';
import { soundManager } from '../utils/audio';

interface BluetoothDisconnectModalProps {
  onNavigateToManualBarcodes?: () => void;
  onReconnected?: () => void;
}

export const BluetoothDisconnectModal: React.FC<BluetoothDisconnectModalProps> = ({
  onNavigateToManualBarcodes,
  onReconnected
}) => {
  const [bleState, setBleState] = useState<BluetoothScannerState>(() =>
    hardwareService.getBluetoothState()
  );
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [filterBleScanOnly, setFilterBleScanOnly] = useState(false);
  const lastAlertedTimestampRef = useRef<number | null>(null);

  useEffect(() => {
    const unsub = hardwareService.onBluetoothStateChange((nextState) => {
      setBleState(nextState);
      if (
        nextState.status === 'CONNECTION_LOST' &&
        nextState.reconnectAttemptRequired &&
        nextState.lastDisconnectedAt &&
        lastAlertedTimestampRef.current !== nextState.lastDisconnectedAt
      ) {
        lastAlertedTimestampRef.current = nextState.lastDisconnectedAt;
        soundManager.playError();
      }
    });
    return () => unsub();
  }, []);

  const isOpen =
    bleState.status === 'CONNECTION_LOST' && Boolean(bleState.reconnectAttemptRequired);

  if (!isOpen) return null;

  const deviceLabel =
    bleState.lastConnectedDeviceName ||
    bleState.deviceName ||
    `${DAIDAI_B208BJ_REFERENCE.defaultBleName} (${DAIDAI_B208BJ_REFERENCE.model})`;

  const disconnectedTimeStr = bleState.lastDisconnectedAt
    ? new Date(bleState.lastDisconnectedAt).toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })
    : new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });

  const reasonBadgeText =
    bleState.disconnectReason === 'ADAPTER_OFF'
      ? '系統藍牙已關閉'
      : bleState.disconnectReason === 'SLEEP_TIMEOUT'
      ? '掃描槍休眠或低電量關機'
      : bleState.disconnectReason === 'MANUAL_DISCONNECT'
      ? '藍牙連線已切斷'
      : 'GATT 無線訊號中斷 / 超出距離';

  const standaloneHref = typeof window !== 'undefined' ? window.location.href : '/';

  const handleRescanAndPair = async () => {
    setIsReconnecting(true);
    try {
      const res = await hardwareService.enableBluetoothPairing({
        preferredMode: 'AUTO',
        filterBleScanOnly
      });
      if (res.success && !res.cancelled) {
        soundManager.playSuccess();
        if (onReconnected) onReconnected();
      }
    } finally {
      setIsReconnecting(false);
    }
  };

  const handleQuickBleHidReconnect = async () => {
    setIsReconnecting(true);
    try {
      const res = await hardwareService.enableBluetoothPairing({
        preferredMode: 'BLE_HID'
      });
      if (res.success) {
        soundManager.playSuccess();
        if (onReconnected) onReconnected();
      }
    } finally {
      setIsReconnecting(false);
    }
  };

  const handleDismiss = () => {
    soundManager.playClick();
    hardwareService.acknowledgeBluetoothDisconnect();
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ble-disconnect-modal-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border-2 border-rose-500 shadow-2xl overflow-hidden">
        {/* Urgent Red Alert Header */}
        <div className="bg-rose-600 text-white px-6 py-4 flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="relative flex items-center justify-center w-11 h-11 rounded-xl bg-white/15 border border-white/25 shrink-0">
              <BluetoothOff className="w-6 h-6 text-white" />
              <span
                className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-300 ring-4 ring-rose-600 animate-ping"
                aria-hidden="true"
              />
              <span
                className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-amber-300"
                aria-hidden="true"
              />
            </div>
            <div>
              <div className="flex items-center gap-2 text-xs font-mono text-rose-100 tabular-nums">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>即時連線監控警報 · {disconnectedTimeStr}</span>
              </div>
              <h3 id="ble-disconnect-modal-title" className="text-lg font-extrabold tracking-tight mt-0.5">
                藍牙條碼掃描槍連線已中斷！
              </h3>
            </div>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-700 transition cursor-pointer shrink-0"
            aria-label="關閉藍牙斷線提示視窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {/* Telemetry Summary */}
          <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
              <span className="font-bold text-rose-900">中斷裝置：{deviceLabel}</span>
              <span className="text-rose-700 font-semibold">{reasonBadgeText}</span>
            </div>
            <p className="text-xs text-rose-800 leading-relaxed">
              {bleState.statusText || '偵測到藍牙掃描槍無線連線中斷，為避免收銀或盤點漏刷條碼，請立即喚醒掃描槍並重新掃描配對。'}
            </p>
          </div>

          {/* 3-Step Recovery Checklist */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-xs text-slate-700">
            <div className="font-bold text-slate-900">快速重新配對步驟（DaiDai B208BJ）：</div>
            <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
              <li>
                <strong>喚醒掃描槍</strong>：輕按一下板機喚醒休眠（若誤切換至 2.4G 模式，請<strong>按住按鍵 18 秒</strong>切回藍牙模式）。
              </li>
              <li>
                <strong>重新搜尋配對</strong>：點擊下方<strong>「立即重新掃描配對 (BLE SCAN)」</strong>在藍牙清單選取 <code>BLE SCAN</code>。
              </li>
              <li>
                <strong>螢幕重刷設定碼（選用）</strong>：若裝置無法自動回連，可開啟說明書條碼對準螢幕掃描「<code>*藍芽 BLE-HID 配對</code>」與「<code>強制配對</code>」。
              </li>
            </ol>

            <label className="inline-flex items-center gap-2 pt-1.5 text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={filterBleScanOnly}
                onChange={(e) => setFilterBleScanOnly(e.target.checked)}
                className="w-4 h-4 rounded text-rose-600"
              />
              <span>僅過濾顯示 <code>BLE SCAN / B208</code> 裝置</span>
            </label>
          </div>

          {/* Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={isReconnecting}
              onClick={handleRescanAndPair}
              className="w-full px-4 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {isReconnecting ? (
                <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Bluetooth className="w-4 h-4 shrink-0" />
              )}
              <span>{isReconnecting ? '正在開啟藍牙配對...' : '立即重新掃描配對 (BLE SCAN)'}</span>
            </button>

            <button
              type="button"
              disabled={isReconnecting}
              onClick={handleQuickBleHidReconnect}
              className="w-full px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-xs transition cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Keyboard className="w-4 h-4 shrink-0" />
              <span>啟用 BLE-HID 免驅動重連</span>
            </button>
          </div>

          {/* Footer Secondary Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              {onNavigateToManualBarcodes ? (
                <button
                  type="button"
                  onClick={() => {
                    hardwareService.acknowledgeBluetoothDisconnect();
                    onNavigateToManualBarcodes();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition cursor-pointer whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span>檢視螢幕配對條碼說明書</span>
                </button>
              ) : (
                <a
                  href={DAIDAI_B208BJ_REFERENCE.manualPdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span>開啟配對設定條碼 PDF</span>
                </a>
              )}

              <a
                href={standaloneHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 text-xs font-medium transition whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                <span>獨立視窗配對</span>
              </a>
            </div>

            <button
              type="button"
              onClick={handleDismiss}
              className="px-3.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 font-semibold text-xs transition cursor-pointer whitespace-nowrap"
            >
              稍後處理
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
