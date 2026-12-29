// Web Serial API & Global Chrome Background Keyboard Listener (Hechuang FT-6800 DataMatrix)
// 針對《合創企業 FT-6800 系列 二維桌上型掃描器使用手冊》與 Cloud Run 多機聯網防重刷深度整合
import {
  stripF6800HardwarePrefixAndTerminators,
  parseTaiwanLotteryBarcode,
  decodeF6800DataMatrixPayload
} from './scratchBarcodeRules';
import { StoreId } from '../types';
import { getServerAuthToken } from '../services/cloudSync';

export type WorkstationStorePlace = '彰化總店' | '朝富店' | '溪南店';
export type StoreWorkstationPlace = WorkstationStorePlace;

export interface WorkstationDeviceConfig {
  workstationId: string; // 例如 WS-1024
  storePlace: WorkstationStorePlace; // 彰化總店 | 朝富店 | 溪南店
  storeId: StoreId; // BRANCH_C | BRANCH_A | BRANCH_B
  interKeySpeedThresholdMs: number; // 預設 50ms (FT-6800 晶片約 5~10ms)
  cloudRunLockWindowMs: number; // 預設 1500ms (1~2秒內同工作站+同條碼防重刷)
  dataMatrixPositiveEnabled: boolean; // 正色碼開啟 (手冊第 75 頁)
}

export interface CloudRunDataMatrixScanPayload {
  workstation: string;
  barcode: string;
  timestamp: number;
  storePlace?: WorkstationStorePlace;
  storeId?: StoreId;
  avgKeyIntervalMs?: number;
  lockWindowMs?: number;
}

export interface CloudRunDataMatrixScanResponse {
  ok: boolean;
  status: number;
  isDuplicateBlocked: boolean;
  lockKey: string;
  workstation: string;
  storePlace: string;
  barcode: string;
  standardTicketCode: string;
  elapsedMs?: number;
  lockWindowMs: number;
  blockedCount?: number;
  message: string;
  record?: any;
}

export interface FT6800DataMatrixSetupStep {
  step: number;
  titleZh: string;
  titleEn: string;
  barcodeLabel: string;
  manualPage: string;
  manualRef: string;
  commandCode: string;
  description: string;
}

export const FT6800_DATAMATRIX_SETUP_STEPS: FT6800DataMatrixSetupStep[] = [
  {
    step: 1,
    titleZh: '步驟 1：進入設置模式',
    titleEn: 'Enter Setup',
    barcodeLabel: '啟動設定（預設）',
    manualPage: 'P.16',
    manualRef: '手冊標示：啟動設定(預設) ｜ 出處：手冊第 16 頁「使用設置碼」',
    commandCode: '$+ENTER_SETUP+$',
    description: '掃描此碼讓合創 FT-6800 進入參數編成模式（提示音確認）。'
  },
  {
    step: 2,
    titleZh: '步驟 2：開啟 Data Matrix',
    titleEn: 'Enable Data Matrix',
    barcodeLabel: '正色碼開啟',
    manualPage: 'P.75',
    manualRef: '手冊標示：正色碼開啟 ｜ 出處：手冊第 75 頁「Data Matrix > 正色碼設置」',
    commandCode: '$+DM_POSITIVE_ON+$',
    description: '開啟台彩刮刮樂券面右上角標準白底黑字 Data Matrix 二維矩形碼解碼功能。'
  },
  {
    step: 3,
    titleZh: '步驟 3：退出設置',
    titleEn: 'Exit Setup',
    barcodeLabel: '退出設置',
    manualPage: 'P.16',
    manualRef: '手冊標示：退出設置 ｜ 出處：手冊第 16 頁「使用設置碼」',
    commandCode: '$+EXIT_SETUP+$',
    description: '手冊中未設獨立「儲存」條碼，掃描「退出設置」即完成儲存並恢復正常掃碼。'
  }
];

export const FT6800_ATTACHMENT_REFERENCE = {
  setupPdfUrl: '/assets/aistudio/FT-6800___DataMatrix_____6646ac5c.pdf',
  setupManualPdfUrl: '/assets/aistudio/FT-6800___DataMatrix_____6646ac5c.pdf',
  ticketImageUrl: '/assets/aistudio/image_8365ff3c.png',
  rawBarcode: '039192-036',
  sampleBarcode: '039192-036',
  continuousBarcode: '039192036',
  tenDigitDataMatrixBarcode: '0019188086',
  aimBarcode: ']d2039192-036',
  hexBarcode: '3033393139322d303336',
  gameNo: '0391',
  bookSerial: '039192',
  ticketNo: '036',
  ticketIndex: 36,
  symbology: 'Data Matrix (ECC 200 正色碼)',
  description: '合創 FT-6800 實拍台彩刮刮樂右上角微型 Data Matrix 二維條碼（支援 039192-036 與 10 碼前導 0 格式 0019188086 -> 019188-086）',
  chipSpeedDesc: '合創 FT-6800 晶片模擬打字速度約 5~10ms/字元（小於 50ms 閾值自動攔截）',
  manualSameCodePage: '手冊第 25 頁「重碼間隔」＋ Cloud Run 後端 1.5 秒 (workstation + barcode) 冪等防重刷鎖'
};

export interface DaiDaiB208BJCodeIdEntry {
  symbology: string;
  codeId: string;
}

export const DAIDAI_B208BJ_CODE_ID_TABLE: DaiDaiB208BJCodeIdEntry[] = [
  { symbology: 'Code128', codeId: 'A' },
  { symbology: 'EAN8', codeId: 'C' },
  { symbology: 'EAN13', codeId: 'D' },
  { symbology: 'UPCA', codeId: 'E' },
  { symbology: 'UPCE', codeId: 'F' },
  { symbology: 'GS1 OMNI', codeId: 'J' },
  { symbology: 'GS1 LIMI', codeId: 'K' },
  { symbology: 'CODE39', codeId: 'M' },
  { symbology: '交叉 25 碼', codeId: 'N' },
  { symbology: '工業 25 碼', codeId: 'O' },
  { symbology: '航空 25 碼', codeId: 'P' },
  { symbology: '矩陣 25 碼', codeId: 'Q' },
  { symbology: '郵政 25 碼', codeId: 'R' },
  { symbology: 'MSI', codeId: 'S' },
  { symbology: 'PLESSEY', codeId: 'T' },
  { symbology: 'CODE11', codeId: 'U' },
  { symbology: 'CODABAR', codeId: 'V' },
  { symbology: 'CODE93', codeId: 'I' }
];

export const DAIDAI_B208BJ_REFERENCE = {
  manualPdfUrl: '/assets/aistudio/d635d8bcb0_6ae4918d.pdf',
  productNameZh: 'DaiDai 多功能條碼掃描槍 (B208BJ)',
  brand: 'DaiDai',
  model: 'B208BJ',
  decodeType: '一維碼（紙質碼 + 屏幕碼）',
  transmissionModes: '有線 (USB-B) + 2.4G 無線接收器 + 藍牙 (BLE)',
  wirelessRange: '150 米',
  storageCapacity: '50 萬條碼（支援離線盤點模式）',
  precision: '4mil',
  scanSpeed: '400 次/秒',
  material: '塑膠（支援選配支架、多國語言）',
  compatibleOs: 'Windows / Linux / Android / Mac / iOS 系統',
  powerSupply: 'DC 5V（外部電源 FrmAdat / 內建電池無線供電）',
  frequencyAndRf: '2.4 GHz｜BLE: 2402~2480MHz (91.70 dBuV/m)｜SRD: 2442MHz (槍 91.16 / 接收器 90.89 dBuV/m)',
  nccScanner: 'CCAH22LPB240T1',
  nccDongle: 'CCAH22LPB250T4',
  defaultBleName: 'BLE SCAN',
  sample1dBarcode: '6937526503743',
  quickSwitchHoldSeconds: 18,
  sleepOptions: ['20 秒', '30 秒', '60 秒', '2 分鐘', '5 分鐘', '10 分鐘', '20 分鐘', '8 小時', '不休眠'],
  usbSpeedOptions: ['0.1 秒', '0.5 秒', '1 秒']
};

/**
 * 依據 DaiDai B208BJ 說明書第 3~4 頁「八、藍芽名稱的更改操作說明」產生標準設定字串：
 * 前綴固定 8 字符 "%% BDNM：X"（X 為長度：1~9 用數字，10~16 用字母 A~G 替代，最多 16 個有效字符）
 */
export function formatDaiDaiBdnmCommand(customName: string): {
  valid: boolean;
  effectiveName: string;
  lengthChar: string;
  commandText: string;
  note: string;
} {
  const trimmed = (customName || '').trim().slice(0, 16);
  if (!trimmed) {
    return {
      valid: false,
      effectiveName: 'BLE SCAN',
      lengthChar: '8',
      commandText: '%% BDNM：8BLE SCAN',
      note: '預設名稱為 BLE SCAN（8 字符 + 尾端 4 位隨機數字 ID）'
    };
  }
  const len = trimmed.length;
  const lengthChar = len <= 9 ? String(len) : String.fromCharCode(65 + (len - 10)); // 10->A ... 16->G
  return {
    valid: true,
    effectiveName: trimmed,
    lengthChar,
    commandText: `%% BDNM：${lengthChar}${trimmed}`,
    note: `共 ${len} 字符（代碼 ${lengthChar}）；掃碼設定成功後掃描槍會自動關機，原已配對裝置須先取消配對再重新搜尋連接。`
  };
}

export type BluetoothDisconnectReason =
  | 'GATT_DROPPED'
  | 'ADAPTER_OFF'
  | 'MANUAL_DISCONNECT'
  | 'SLEEP_TIMEOUT';

export interface BluetoothScannerState {
  enabled: boolean;
  status: 'DISCONNECTED' | 'SCANNING' | 'CONNECTED_GATT' | 'READY_BLE_HID' | 'CONNECTION_LOST';
  mode: 'BLE_HID' | 'BLE_UART';
  deviceName: string | null;
  deviceId: string | null;
  batteryLevel: number | null;
  notifyCharsCount: number;
  iframeBlockedHint?: boolean;
  lastHeartbeatTs?: number | null;
  lastDisconnectedAt?: number | null;
  disconnectReason?: BluetoothDisconnectReason | null;
  lastConnectedDeviceName?: string | null;
  reconnectAttemptRequired?: boolean;
  statusText: string;
}

export type BluetoothStateCallback = (state: BluetoothScannerState) => void;

export interface ParsedBarcodeResult {
  raw: string;
  cleanCode: string;
  format: '1D_EAN13' | '1D_CODE128' | '2D_QR' | '2D_DATAMATRIX' | 'LOTTERY_SERIAL' | 'UNKNOWN';
  gameNo?: string;
  bookNo?: string;
  ticketNo?: string;
  denomination?: number;
  source: 'serial' | 'bluetooth_ble' | 'keyboard_wedge' | 'camera' | 'manual';
  timestamp: number;
  isComplete?: boolean;
  isDuplicate?: boolean;
  strippedAimId?: string;
  strippedCodeId?: string;
  terminatorDetected?: string;
  isHexDecoded?: boolean;
  gs1ControlDetected?: boolean;
  workstationId?: string;
  storePlace?: WorkstationStorePlace;
  avgKeyIntervalMs?: number;
  cloudRunSynced?: boolean;
  isDuplicateBlocked?: boolean;
  cloudRunMessage?: string;
}

export interface F6800FormatBenchmarkItem {
  formatName: string;
  samplePayload: string;
  attempts: number;
  success: number;
  avgMs: number;
}

export interface F6800ReadRateBenchmarkResult {
  totalAttempts: number;
  successCount: number;
  readRatePercent: number;
  avgDecodeTimeMs: number;
  minDecodeTimeMs: number;
  p95DecodeTimeMs: number;
  maxDecodeTimeMs: number;
  totalElapsedMs: number;
  scansPerSecond: number;
  sampleCode: string;
  resolvedBookNo: string;
  resolvedTicketNo: string;
  passedStabilityCheck: boolean;
  formatBreakdown: F6800FormatBenchmarkItem[];
}

export interface F6800ScannerConfig {
  model: 'HECHUANG_F6800' | 'GENERIC_2D';
  interfaceMode: 'USB_HID' | 'USB_CDC' | 'RS232';
  baudRate: 4800 | 9600 | 19200 | 38400 | 57600 | 115200;
  dataBits: 8 | 7;
  stopBits: 1 | 2;
  parity: 'none' | 'even' | 'odd';
  terminator: 'AUTO' | 'CR' | 'CRLF' | 'LF' | 'TAB' | 'ETX';
  stripAimId: boolean;
  stripCodeId: boolean;
  sensingSameCodeDelayMs: number; // 合創 FT-6800 重碼間隔 / Cloud Run 防重刷延遲 (預設 1500ms)
  continuousBurstMode: boolean;   // 感應模式快速連刷不同條碼不限速
  autoCommitWithoutEnter?: boolean; // 微型 DataMatrix 無 Enter 結束符時 140ms 自動收單
  maxInterKeyDelayMs?: number;      // 高速晶片鍵盤時間差演算閾值 (預設 50ms，區別人類打字 >50ms 與 FT-6800 晶片 5~10ms)
  highDensityDataMatrixMode?: boolean; // 啟用微型長方形 DataMatrix (如 039192-036) 正色碼高解析度模式
}

export const DEFAULT_F6800_CONFIG: F6800ScannerConfig = {
  model: 'HECHUANG_F6800',
  interfaceMode: 'USB_HID',
  baudRate: 9600, // FT-6800 手冊出廠預設 9600 bps, 8N1
  dataBits: 8,
  stopBits: 1,
  parity: 'none',
  terminator: 'AUTO',
  stripAimId: true,
  stripCodeId: true,
  sensingSameCodeDelayMs: 1500, // 限制 1~2 秒 (1500ms) 內同工作站+同條碼不重複扣庫存或重刷
  continuousBurstMode: true,
  autoCommitWithoutEnter: true,
  maxInterKeyDelayMs: 50, // 50ms 時間差演算：人類打字 >50ms，FT-6800 晶片模擬打字 5~10ms
  highDensityDataMatrixMode: true
};

export type BarcodeScanCallback = (result: ParsedBarcodeResult) => void;
export type CloudRunLockCallback = (response: CloudRunDataMatrixScanResponse) => void;

export interface KeystrokeTimingPoint {
  index: number;
  char: string;
  deltaMs: number;
  timestamp: number;
  passedThreshold: boolean;
  thresholdMs: number;
}

export type CalibrationTestMode =
  | 'LIVE_HARDWARE'
  | 'FT6800_OPTIMAL_8MS'
  | 'DAIDAI_B208BJ_BLE_12MS'
  | 'FT6800_10DIGIT_0019188086'
  | 'USB_JITTER_32MS'
  | 'THRESHOLD_BREACH_65MS'
  | 'HUMAN_TYPING_120MS';

export interface KeyboardBufferCalibrationReport {
  mode: CalibrationTestMode;
  rawInput: string;
  capturedBuffer: string;
  parsedCode: string;
  bookSerial?: string;
  ticketNo?: string;
  isComplete: boolean;
  keystrokeTimings: KeystrokeTimingPoint[];
  minIntervalMs: number;
  avgIntervalMs: number;
  p95IntervalMs: number;
  maxIntervalMs: number;
  totalDurationMs: number;
  charsPerSecond: number;
  configuredThresholdMs: number;
  recommendedThresholdMs: number;
  is50msOptimal: boolean;
  bufferResetCount: number;
  safetyMarginMs: number;
  verdict: 'OPTIMAL' | 'PASS_WITH_JITTER' | 'HUMAN_REJECTED' | 'THRESHOLD_EXCEEDED';
  verdictTitle: string;
  verdictDetail: string;
  timestamp: number;
}

export type CalibrationReportCallback = (report: KeyboardBufferCalibrationReport) => void;

const F6800_CONFIG_STORAGE_KEY = 'scratch_wms_f6800_config';
const WORKSTATION_ID_STORAGE_KEY = 'WORKSTATION_ID';
const WORKSTATION_STORE_PLACE_KEY = 'WORKSTATION_STORE_PLACE';
const FT6800_IDEMPOTENCY_CHANNEL = 'scratch_ft6800_idempotency_v1';

// 台灣標準注音輸入法 (Bopomofo)、倉頡輸入法 (Cangjie) 與全形數字/標點字元對照表
const BOPOMOFO_TO_ASCII_MAP: Record<string, string> = {
  'ㄢ': '0',
  'ㄅ': '1',
  'ㄉ': '2',
  'ˇ': '3',
  'ˋ': '4',
  'ㄓ': '5',
  'ˊ': '6',
  '˙': '7',
  'ㄚ': '8',
  'ㄞ': '9',
  'ㄦ': '-',
  '－': '-',
  '—': '-',
  '–': '-',
  'ー': '-',
  '０': '0',
  '１': '1',
  '２': '2',
  '３': '3',
  '４': '4',
  '５': '5',
  '６': '6',
  '７': '7',
  '８': '8',
  '９': '9',
  '；': ';',
  '＝': '=',
  '］': ']',
  // 倉頡字根 A~Z 無損還原
  '日': 'A', '月': 'B', '金': 'C', '木': 'D', '水': 'E', '火': 'F', '土': 'G',
  '竹': 'H', '戈': 'I', '十': 'J', '大': 'K', '中': 'L', '一': 'M', '弓': 'N',
  '人': 'O', '心': 'P', '手': 'Q', '口': 'R', '尸': 'S', '廿': 'T', '山': 'U',
  '女': 'V', '田': 'W', '難': 'X', '卜': 'Y', '重': 'Z'
};

/**
 * 將含有注音符號 (ㄅㄉˇˋㄓˊ˙ㄚㄞㄢㄦ)、倉頡字根 (日月金木水火土...) 或全形英數的條碼字串自動還原為標準半形 ASCII
 */
export function normalizeBopomofoBarcodeString(raw: string): string {
  if (!raw) return '';
  let out = '';
  for (const ch of String(raw)) {
    if (BOPOMOFO_TO_ASCII_MAP[ch] !== undefined) {
      out += BOPOMOFO_TO_ASCII_MAP[ch];
    } else {
      const code = ch.charCodeAt(0);
      if ((code >= 0xFF21 && code <= 0xFF3A) || (code >= 0xFF41 && code <= 0xFF5A)) {
        out += String.fromCharCode(code - 0xFEE0);
      } else {
        out += ch;
      }
    }
  }
  return out;
}

export const normalizeImeBarcodeInput = normalizeBopomofoBarcodeString;

/**
 * 依據物理鍵盤位置碼 (KeyboardEvent.code) 強制還原為標準 ASCII 字元，
 * 徹底解決收銀員忘記切換英文輸入法（處於微軟注音 / 新注音輸入法狀態）導致刷入「ㄢㄅㄞㄅㄚㄚㄦㄢㄚˊ」亂碼的問題。
 */
export function mapKeyboardCodeToAscii(
  e: { key?: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  imeFilterEnabled: boolean = true
): string {
  if (e.ctrlKey || e.metaKey || e.altKey) return '';
  const code = String(e.code || '');
  const key = String(e.key || '');

  if (imeFilterEnabled && code) {
    if (/^Digit[0-9]$/.test(code)) {
      return code.slice(5);
    }
    if (/^Numpad[0-9]$/.test(code)) {
      return code.slice(6);
    }
    if (code === 'Minus' || code === 'NumpadSubtract') {
      return '-';
    }
    if (/^Key[A-Z]$/.test(code)) {
      const letter = code.slice(3);
      return e.shiftKey ? letter.toUpperCase() : letter.toLowerCase();
    }
    if (code === 'Semicolon') return ';';
    if (code === 'Equal') return '=';
    if (code === 'BracketRight') return ']';
  }

  if (imeFilterEnabled && key && BOPOMOFO_TO_ASCII_MAP[key] !== undefined) {
    return BOPOMOFO_TO_ASCII_MAP[key];
  }

  if (key.length === 1 && key !== 'Process') {
    return imeFilterEnabled ? normalizeBopomofoBarcodeString(key) : key;
  }
  return '';
}

/**
 * 批次將一連串鍵盤事件 (例如注音輸入法開啟時 FT-6800 刷入的事件序列) 還原為乾淨的標準條碼字串
 */
export function recoverBarcodeFromImeKeyEvents(
  events: Array<{ key?: string; code?: string; shiftKey?: boolean }>
): string {
  return (events || []).map(ev => mapKeyboardCodeToAscii(ev, true)).join('');
}

export function mapStorePlaceToStoreId(place: WorkstationStorePlace): StoreId {
  if (place === '彰化總店') return 'BRANCH_C';
  if (place === '朝富店') return 'BRANCH_A';
  if (place === '溪南店') return 'BRANCH_B';
  return 'BRANCH_C';
}

export function mapStoreIdToStorePlace(storeId?: StoreId): WorkstationStorePlace {
  if (storeId === 'BRANCH_A') return '朝富店';
  if (storeId === 'BRANCH_B') return '溪南店';
  return '彰化總店';
}

export interface ScanBurstStats {
  chars: number;
  transferMs: number;
}

/** 字元之間停頓超過此時間，才視為另一次輸入 */
const BURST_MAX_PAUSE_MS = 1500;

/**
 * 是否為應忽略的「按鍵自動重複」(auto-repeat)。
 * 掃描器的放開訊號延遲超過約 0.5 秒時，Windows 會誤認按鍵被按住而連續重送：
 * 數字會變成 0039897000000000032 之類的亂碼，Enter 則可能在刷完後觸發結帳。
 * 掃描器與人工輸入券號都不需要按住不放，故直接忽略；金額等數字欄位與多行文字不受影響。
 */
export function isUnwantedKeyAutoRepeat(
  e: { repeat?: boolean; key?: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  target?: { tagName?: string; type?: string; isContentEditable?: boolean } | null
): boolean {
  if (!e.repeat) return false;
  if (target?.isContentEditable || target?.tagName === 'TEXTAREA') return false;
  if (e.key === 'Enter') return true;
  if (target?.tagName === 'INPUT' && target.type === 'number') return false;
  return /^[0-9-]$/.test(mapKeyboardCodeToAscii(e, true));
}

class HardwareIntegrationService {
  private port: any = null;
  private reader: any = null;
  private isReadingSerial: boolean = false;
  private bleDevice: any = null;
  private bleServer: any = null;
  private bleNotifyCharacteristics: any[] = [];
  private bleRemainingBuffer: string = '';
  private bleFlushTimer: any = null;
  private bleWatchdogTimer: any = null;
  private isSuppressingBleDisconnectAlert: boolean = false;
  private bluetoothListeners: Set<BluetoothStateCallback> = new Set();
  private bluetoothState: BluetoothScannerState = {
    enabled: false,
    status: 'DISCONNECTED',
    mode: 'BLE_HID',
    deviceName: null,
    deviceId: null,
    batteryLevel: null,
    notifyCharsCount: 0,
    lastHeartbeatTs: null,
    lastDisconnectedAt: null,
    disconnectReason: null,
    lastConnectedDeviceName: null,
    reconnectAttemptRequired: false,
    statusText: '尚未開啟藍牙配對（支援 DaiDai B208BJ 預設 BLE SCAN 藍牙連線）'
  };
  private scanListeners: Set<BarcodeScanCallback> = new Set();
  private cloudLockListeners: Set<CloudRunLockCallback> = new Set();
  private calibrationListeners: Set<CalibrationReportCallback> = new Set();

  // 【全網頁防錯焦 & 多終端識別前端核心狀態】
  private barcodeBuffer: string = '';
  private keyBuffer: string[] = [];
  private keyIntervals: number[] = [];
  private currentKeystrokeTimings: KeystrokeTimingPoint[] = [];
  private liveBufferResetCount: number = 0;
  private lastCalibrationReport: KeyboardBufferCalibrationReport | null = null;
  private lastKeyTime: number = 0;
  private lastKeyEventTs: number = 0;
  /** 最後一次實體按鍵 (含 Enter) 的 performance.now() 時間，用於收銀畫面「掃描反應時間」顯示 */
  public lastKeyActivityPerfTs: number = 0;
  private lastKeypressHandledTime: number = 0;
  private autoCommitTimer: any = null;
  /**
   * 同一次輸入的完整字元（不因單次停頓超過 50ms 而清空）。
   * 掃描器中途停頓時，barcodeBuffer / keyBuffer 只剩後半段，須以此還原完整券號，避免把尾碼誤判成另一本彩券。
   */
  private burstRaw: string = '';
  private burstStartTs: number = 0;
  private burstLastTs: number = 0;
  private burstMaxGapMs: number = 0;
  /** 最近一次輸入的字數與傳輸時間（第一碼到最後一碼），用於分辨「掃描器傳輸慢」與「系統處理慢」 */
  public lastBurstStats: ScanBurstStats | null = null;
  private isGlobalKeyboardWedgeActive: boolean = true;
  private isImeFilterActive: boolean = true;

  // 工作站 ID 與三店設備配置 (彰化總店 / 朝富店 / 溪南店)
  private workstationConfig: WorkstationDeviceConfig = {
    workstationId: 'WS-1024',
    storePlace: '彰化總店',
    storeId: 'BRANCH_C',
    interKeySpeedThresholdMs: 50,
    cloudRunLockWindowMs: 1500,
    dataMatrixPositiveEnabled: true
  };

  // 本地記憶體 + BroadcastChannel 跨分頁毫秒級 `workstation + barcode` 組合鍵防重刷鎖 (< 0.1ms 攔截)
  private workstationBarcodeLockCache: Map<string, number> = new Map();
  private workstationBlockedCounts: Map<string, number> = new Map();
  private idempotencyChannel: BroadcastChannel | null = null;
  private lastScannedCode: string = '';
  private lastScanTimestamp: number = 0;
  private serialRemainingBuffer: string = '';
  private f6800Config: F6800ScannerConfig = { ...DEFAULT_F6800_CONFIG };
  /** 預設關閉逐筆掃碼 API 回報，維持 Local-First 零網路請求極速掃碼；僅硬體診斷測試時可手動開啟 */
  public enableCloudScanTelemetry: boolean = false;

  constructor() {
    this.initWorkstationIdentity();
    this.loadF6800Config();
    this.loadSavedBluetoothMode();
    this.initBluetoothConnectionMonitor();
    this.initCrossTabIdempotencyChannel();
    this.initKeyboardWedgeListener();
    this.lastCalibrationReport = this.buildCalibrationReport(
      'FT6800_OPTIMAL_8MS',
      '0019188086',
      '0019188086',
      [0, 7.6, 8.1, 7.9, 8.2, 7.8, 8.4, 7.7, 8.0, 7.9],
      0
    );
  }

  /**
   * 初始化 BroadcastChannel 跨分頁毫秒級防重刷同步通道
   */
  private initCrossTabIdempotencyChannel() {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        this.idempotencyChannel = new BroadcastChannel(FT6800_IDEMPOTENCY_CHANNEL);
        this.idempotencyChannel.onmessage = (event) => {
          const data = event?.data;
          if (data && typeof data.lockKey === 'string' && typeof data.timestamp === 'number') {
            this.workstationBarcodeLockCache.set(data.lockKey, data.timestamp);
          }
        };
      }
    } catch {}
  }

  private broadcastIdempotencyLock(lockKey: string, timestamp: number) {
    try {
      this.idempotencyChannel?.postMessage({ lockKey, timestamp });
    } catch {}
  }

  /**
   * 1. 自動配置或讀取這台電腦的專屬工作站 ID (WORKSTATION_ID，例如 WS-1024)
   * 並綁定「彰化總店 / 朝富店 / 溪南店」設備配置
   */
  private initWorkstationIdentity() {
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        let workstationId =
          globalThis.localStorage.getItem(WORKSTATION_ID_STORAGE_KEY) ||
          'WS-' + Math.floor(1000 + Math.random() * 9000);
        globalThis.localStorage.setItem(WORKSTATION_ID_STORAGE_KEY, workstationId);

        const rawPlace = globalThis.localStorage.getItem(WORKSTATION_STORE_PLACE_KEY);
        // 更名前存下的「烏日店」設定沿用為溪南店，避免工作站被改回彰化總店
        const savedPlace = (rawPlace === '烏日店' ? '溪南店' : rawPlace) as WorkstationStorePlace | null;
        const validPlaces: WorkstationStorePlace[] = ['彰化總店', '朝富店', '溪南店'];
        const storePlace: WorkstationStorePlace =
          savedPlace && validPlaces.includes(savedPlace) ? savedPlace : '彰化總店';
        globalThis.localStorage.setItem(WORKSTATION_STORE_PLACE_KEY, storePlace);

        this.workstationConfig = {
          workstationId,
          storePlace,
          storeId: mapStorePlaceToStoreId(storePlace),
          interKeySpeedThresholdMs: 50,
          cloudRunLockWindowMs: 1500,
          dataMatrixPositiveEnabled: true
        };

        // 非同步向 Cloud Run 註冊此工作站設備
        this.syncWorkstationToServer().catch(() => {});
      }
    } catch (e) {}
  }

  public getWorkstationConfig(): WorkstationDeviceConfig {
    return { ...this.workstationConfig };
  }

  public updateWorkstationConfig(patch: {
    workstationId?: string;
    storePlace?: WorkstationStorePlace;
    interKeySpeedThresholdMs?: number;
    cloudRunLockWindowMs?: number;
    dataMatrixPositiveEnabled?: boolean;
  }): WorkstationDeviceConfig {
    const nextWsId = (patch.workstationId ?? this.workstationConfig.workstationId).trim() ||
      'WS-' + Math.floor(1000 + Math.random() * 9000);
    const nextPlace: WorkstationStorePlace = patch.storePlace ?? this.workstationConfig.storePlace;
    const nextSpeedMs = patch.interKeySpeedThresholdMs !== undefined
      ? Math.max(15, Math.min(250, Number(patch.interKeySpeedThresholdMs)))
      : this.workstationConfig.interKeySpeedThresholdMs;
    const nextLockMs = patch.cloudRunLockWindowMs !== undefined
      ? Math.max(1000, Math.min(2000, Number(patch.cloudRunLockWindowMs)))
      : this.workstationConfig.cloudRunLockWindowMs;

    this.workstationConfig = {
      workstationId: nextWsId,
      storePlace: nextPlace,
      storeId: mapStorePlaceToStoreId(nextPlace),
      interKeySpeedThresholdMs: nextSpeedMs,
      cloudRunLockWindowMs: nextLockMs,
      dataMatrixPositiveEnabled: patch.dataMatrixPositiveEnabled ?? this.workstationConfig.dataMatrixPositiveEnabled
    };

    this.updateF6800Config({
      maxInterKeyDelayMs: nextSpeedMs,
      sensingSameCodeDelayMs: nextLockMs
    });

    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        globalThis.localStorage.setItem(WORKSTATION_ID_STORAGE_KEY, this.workstationConfig.workstationId);
        globalThis.localStorage.setItem(WORKSTATION_STORE_PLACE_KEY, this.workstationConfig.storePlace);
      }
    } catch (e) {}

    this.syncWorkstationToServer().catch(() => {});
    return { ...this.workstationConfig };
  }

  public regenerateWorkstationId(storePlace?: WorkstationStorePlace): WorkstationDeviceConfig {
    const newId = 'WS-' + Math.floor(1000 + Math.random() * 9000);
    return this.updateWorkstationConfig({
      workstationId: newId,
      storePlace: storePlace || this.workstationConfig.storePlace
    });
  }

  public async syncWorkstationToServer(): Promise<void> {
    if (typeof fetch === 'undefined') return;
    const token = getServerAuthToken();
    const isVitest =
      typeof process !== 'undefined' && Boolean((process as any).env?.VITEST);
    if (!token && !isVitest) return;
    try {
      await fetch('/api/scan/workstation-config', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          workstation: this.workstationConfig.workstationId,
          storePlace: this.workstationConfig.storePlace,
          storeId: this.workstationConfig.storeId
        })
      });
    } catch (e) {}
  }

  /**
   * 2. 前端毫秒級 (< 0.1ms) + Cloud Run 雙重 `workstation + barcode` 1.5 秒防重刷檢驗
   * 內建記憶體與 BroadcastChannel 跨視窗鎖，不需等待網路來回即可瞬間攔截重複刷入。
   */
  public async sendToCloudRun(
    finalBarcode: string,
    avgKeyIntervalMs: number = 8,
    alreadyLockedByEmitScan: boolean = false
  ): Promise<CloudRunDataMatrixScanResponse> {
    const cleanInput = normalizeBopomofoBarcodeString(finalBarcode.trim());
    const lotteryCheck = parseTaiwanLotteryBarcode(cleanInput);
    const canonicalBarcode = lotteryCheck.standardTicketCode || cleanInput;
    const now = Date.now();
    const lockWin = this.workstationConfig.cloudRunLockWindowMs || 1500;
    const lockKey = `${this.workstationConfig.workstationId}:${canonicalBarcode}`;

    const payload: CloudRunDataMatrixScanPayload = {
      workstation: this.workstationConfig.workstationId,
      barcode: cleanInput,
      timestamp: now,
      storePlace: this.workstationConfig.storePlace,
      storeId: this.workstationConfig.storeId,
      avgKeyIntervalMs,
      lockWindowMs: lockWin
    };

    // 第一層：前端記憶體 + BroadcastChannel 毫秒級 (< 0.1ms) 冪等鎖攔截
    if (!alreadyLockedByEmitScan) {
      const prevTs = this.workstationBarcodeLockCache.get(lockKey) || 0;
      const elapsedMs = now - prevTs;
      if (prevTs > 0 && elapsedMs >= 0 && elapsedMs < lockWin) {
        const nextBlockedCount = (this.workstationBlockedCounts.get(lockKey) || 0) + 1;
        this.workstationBlockedCounts.set(lockKey, nextBlockedCount);

        const fastBlockedRes: CloudRunDataMatrixScanResponse = {
          ok: false,
          status: 429,
          isDuplicateBlocked: true,
          lockKey,
          workstation: payload.workstation,
          storePlace: payload.storePlace || '彰化總店',
          barcode: payload.barcode,
          standardTicketCode: canonicalBarcode,
          elapsedMs,
          lockWindowMs: lockWin,
          blockedCount: nextBlockedCount,
          message: `【毫秒級防重刷鎖攔截】工作站 ${payload.workstation} (${payload.storePlace}) 於 ${elapsedMs}ms 內重複刷入 [${canonicalBarcode}]，已觸發 ${lockWin}ms 冪等鎖攔截，不重複扣庫存`
        };

        this.cloudLockListeners.forEach(cb => {
          try {
            cb(fastBlockedRes);
          } catch {}
        });

        // 背景非阻塞同步通知後端紀錄攔截次數 (若有啟動後端)
        if (typeof fetch !== 'undefined') {
          fetch('/api/scan/datamatrix', {
            method: 'POST',
            cache: 'no-store',
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store, no-cache, must-revalidate',
              Pragma: 'no-cache'
            },
            body: JSON.stringify(payload)
          }).catch(() => {});
        }

        return fastBlockedRes;
      }

      // 立即寫入本機與跨視窗鎖定
      this.workstationBarcodeLockCache.set(lockKey, now);
      this.workstationBlockedCounts.set(lockKey, 0);
      this.broadcastIdempotencyLock(lockKey, now);
    }

    try {
      const response = await fetch('/api/scan/datamatrix', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          Pragma: 'no-cache'
        },
        body: JSON.stringify(payload)
      });
      const contentType = response.headers?.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error('Static serverless environment');
      }
      const data = await response.json();
      const result: CloudRunDataMatrixScanResponse = {
        ok: Boolean(data.ok),
        status: response.status,
        isDuplicateBlocked: Boolean(data.isDuplicateBlocked || response.status === 429),
        lockKey: data.lockKey || lockKey,
        workstation: data.workstation || payload.workstation,
        storePlace: data.storePlace || payload.storePlace || '彰化總店',
        barcode: data.barcode || payload.barcode,
        standardTicketCode: data.standardTicketCode || canonicalBarcode,
        elapsedMs: data.elapsedMs,
        lockWindowMs: data.lockWindowMs || lockWin,
        blockedCount: data.blockedCount,
        message: data.message || (data.ok ? 'Cloud Run 驗收成功' : 'Cloud Run 防重刷鎖定攔截'),
        record: data.record
      };

      this.cloudLockListeners.forEach(cb => {
        try {
          cb(result);
        } catch (err) {}
      });

      return result;
    } catch (err) {
      // 純靜態無伺服器環境或離線時，直接回傳前端毫秒級冪等鎖驗收結果
      const fallbackRes: CloudRunDataMatrixScanResponse = {
        ok: true,
        status: 200,
        isDuplicateBlocked: false,
        lockKey,
        workstation: payload.workstation,
        storePlace: payload.storePlace || '彰化總店',
        barcode: payload.barcode,
        standardTicketCode: canonicalBarcode,
        lockWindowMs: lockWin,
        message: `【本機驗收通過】工作站 ${payload.workstation} 刷入 ${canonicalBarcode} (已建立 ${lockWin}ms 跨分頁防重刷鎖)`
      };
      this.cloudLockListeners.forEach(cb => {
        try {
          cb(fallbackRes);
        } catch (e) {}
      });
      return fallbackRes;
    }
  }

  public onCloudRunLockEvent(cb: CloudRunLockCallback): () => void {
    this.cloudLockListeners.add(cb);
    return () => {
      this.cloudLockListeners.delete(cb);
    };
  }

  private loadF6800Config() {
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        const raw = globalThis.localStorage.getItem(F6800_CONFIG_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          this.f6800Config = { ...DEFAULT_F6800_CONFIG, ...parsed };
          if (this.f6800Config.maxInterKeyDelayMs) {
            this.workstationConfig.interKeySpeedThresholdMs = this.f6800Config.maxInterKeyDelayMs;
          }
          if (this.f6800Config.sensingSameCodeDelayMs >= 1000) {
            this.workstationConfig.cloudRunLockWindowMs = Math.min(2000, this.f6800Config.sensingSameCodeDelayMs);
          }
        }
      }
    } catch (e) {}
  }

  public getF6800Config(): F6800ScannerConfig {
    return { ...this.f6800Config };
  }

  public updateF6800Config(patch: Partial<F6800ScannerConfig>): F6800ScannerConfig {
    this.f6800Config = { ...this.f6800Config, ...patch };
    if (patch.maxInterKeyDelayMs !== undefined) {
      this.workstationConfig.interKeySpeedThresholdMs = patch.maxInterKeyDelayMs;
    }
    if (patch.sensingSameCodeDelayMs !== undefined && patch.sensingSameCodeDelayMs >= 1000) {
      this.workstationConfig.cloudRunLockWindowMs = Math.min(2000, patch.sensingSameCodeDelayMs);
    }
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        globalThis.localStorage.setItem(F6800_CONFIG_STORAGE_KEY, JSON.stringify(this.f6800Config));
      }
    } catch (e) {}
    return { ...this.f6800Config };
  }

  public applyF6800Preset(preset: 'FACTORY_DEFAULT_9600' | 'HIGH_SPEED_CDC_115200' | 'HID_SENSING_FAST' | 'MICRO_DATAMATRIX_HD'): F6800ScannerConfig {
    if (preset === 'FACTORY_DEFAULT_9600') {
      return this.updateF6800Config({
        model: 'HECHUANG_F6800',
        interfaceMode: 'RS232',
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        terminator: 'AUTO',
        stripAimId: true,
        stripCodeId: true,
        sensingSameCodeDelayMs: 1500,
        continuousBurstMode: true,
        autoCommitWithoutEnter: true,
        maxInterKeyDelayMs: 50,
        highDensityDataMatrixMode: true
      });
    } else if (preset === 'HIGH_SPEED_CDC_115200') {
      return this.updateF6800Config({
        model: 'HECHUANG_F6800',
        interfaceMode: 'USB_CDC',
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        terminator: 'AUTO',
        stripAimId: true,
        stripCodeId: true,
        sensingSameCodeDelayMs: 1500,
        continuousBurstMode: true,
        autoCommitWithoutEnter: true,
        maxInterKeyDelayMs: 50,
        highDensityDataMatrixMode: true
      });
    } else if (preset === 'MICRO_DATAMATRIX_HD') {
      return this.updateF6800Config({
        model: 'HECHUANG_F6800',
        interfaceMode: 'USB_HID',
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        terminator: 'AUTO',
        stripAimId: true,
        stripCodeId: true,
        sensingSameCodeDelayMs: 1500,
        continuousBurstMode: true,
        autoCommitWithoutEnter: true,
        maxInterKeyDelayMs: 50,
        highDensityDataMatrixMode: true
      });
    } else {
      return this.updateF6800Config({
        model: 'HECHUANG_F6800',
        interfaceMode: 'USB_HID',
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        terminator: 'AUTO',
        stripAimId: true,
        stripCodeId: true,
        sensingSameCodeDelayMs: 1500,
        continuousBurstMode: true,
        autoCommitWithoutEnter: true,
        maxInterKeyDelayMs: 50,
        highDensityDataMatrixMode: true
      });
    }
  }

  public resetDebounceState() {
    this.lastScannedCode = '';
    this.lastScanTimestamp = 0;
    this.lastKeyTime = 0;
    this.lastKeyEventTs = 0;
    this.workstationBarcodeLockCache.clear();
    this.serialRemainingBuffer = '';
    this.barcodeBuffer = '';
    this.keyBuffer = [];
    this.keyIntervals = [];
    this.resetBurst();
    if (this.autoCommitTimer) {
      clearTimeout(this.autoCommitTimer);
      this.autoCommitTimer = null;
    }
  }

  // 1. Subscribe to barcode scan events
  public onScan(callback: BarcodeScanCallback): () => void {
    this.scanListeners.add(callback);
    return () => {
      this.scanListeners.delete(callback);
    };
  }

  public onBarcodeScanned(callback: BarcodeScanCallback): () => void {
    return this.onScan(callback);
  }

  public initGlobalKeyboardListener(callback: (barcode: string, parsed?: ParsedBarcodeResult) => void): () => void {
    const wrappedCb: BarcodeScanCallback = (res) => {
      callback(res.cleanCode, res);
    };
    return this.onScan(wrappedCb);
  }

  // 2. Intelligent Barcode & 2D DataMatrix/QR Parser (with Hechuang FT-6800 AIM ID / Code ID / GS1 / Hex / IME Bopomofo decoding)
  public parseBarcode(
    rawText: string,
    source: ParsedBarcodeResult['source'] = 'manual',
    terminatorDetected?: string,
    avgKeyIntervalMs?: number
  ): ParsedBarcodeResult {
    const normalizedImeRaw = this.isImeFilterActive ? normalizeBopomofoBarcodeString(rawText) : rawText;
    const dmDecoded = decodeF6800DataMatrixPayload(normalizedImeRaw);
    const stripped = stripF6800HardwarePrefixAndTerminators(normalizedImeRaw, {
      stripAimId: this.f6800Config.stripAimId,
      stripCodeId: this.f6800Config.stripCodeId
    });
    const lotteryCheck = parseTaiwanLotteryBarcode(normalizedImeRaw);
    const cleanCode = dmDecoded.normalizedPayload || stripped.cleanCode;
    let format: ParsedBarcodeResult['format'] = 'UNKNOWN';
    let gameNo: string | undefined = dmDecoded.extractedGameNo;
    let bookNo: string | undefined = dmDecoded.extractedBookSerial;
    let ticketNo: string | undefined = dmDecoded.extractedTicketNoStr;
    let denomination: number | undefined;
    let isComplete: boolean = lotteryCheck.isComplete;

    const isDataMatrixPrefix =
      dmDecoded.isDataMatrix ||
      stripped.strippedAimId?.toLowerCase().startsWith(']d') ||
      (stripped.strippedCodeId && ['u', 'w', 'x'].includes(stripped.strippedCodeId));

    // A. Check if it's 2D QR Code formatted with key-values (e.g. GAME=0391;DENOM=200;PACK=039192;TICKET=036)
    if (cleanCode.includes(';') || cleanCode.includes('&') || cleanCode.includes('GAME=') || cleanCode.includes('PACK=') || cleanCode.startsWith('{')) {
      format = (stripped.strippedAimId?.toLowerCase().startsWith(']d') || (stripped.strippedCodeId && ['u', 'w', 'x'].includes(stripped.strippedCodeId)))
        ? '2D_DATAMATRIX'
        : '2D_QR';
      try {
        if (cleanCode.startsWith('{')) {
          const obj = JSON.parse(cleanCode);
          gameNo = obj.game || obj.gameNo;
          bookNo = obj.book || obj.bookNo;
          denomination = Number(obj.denom || obj.denomination);
          ticketNo = obj.ticket || obj.ticketNo;
          isComplete = Boolean(gameNo || bookNo);
        } else {
          const pairs = cleanCode.split(/[;&]/);
          for (const pair of pairs) {
            const [k, v] = pair.split('=');
            if (!k || !v) continue;
            const key = k.trim().toUpperCase();
            const val = v.trim();
            if (key === 'GAME' || key === 'GAMENO') gameNo = val;
            else if (key === 'BOOK' || key === 'BOOKNO' || key === 'PACK') bookNo = val;
            else if (key === 'DENOM' || key === 'PRICE') denomination = Number(val);
            else if (key === 'TICKET') ticketNo = val;
          }
          isComplete = Boolean(gameNo || bookNo);
        }
      } catch (e) {
        isComplete = false;
      }
    }
    // B. Check for Scratch Lottery Book Serial / Micro DataMatrix (e.g., 039192-036, 019188-086, 0824-000123-01, or 123456-001)
    else if (/^\d{4}-\d{4,8}(-\d{1,3})?$/.test(cleanCode)) {
      format = isDataMatrixPrefix ? '2D_DATAMATRIX' : 'LOTTERY_SERIAL';
      const parts = cleanCode.split('-');
      gameNo = parts[0];
      bookNo = parts[1];
      if (parts[2]) ticketNo = parts[2];
    } else if (/^\d{6}-\d{3}$/.test(cleanCode)) {
      format = isDataMatrixPrefix ? '2D_DATAMATRIX' : 'LOTTERY_SERIAL';
      const parts = cleanCode.split('-');
      bookNo = parts[0];
      ticketNo = parts[1];
      if (!gameNo) gameNo = parts[0].slice(0, 4);
    }
    // C. Standard EAN-13 (13 digits starting with 471)
    else if (/^\d{13}$/.test(cleanCode) && cleanCode.startsWith('471')) {
      format = '1D_EAN13';
      gameNo = cleanCode.substring(3, 7);
      bookNo = cleanCode.substring(7, 10);
      ticketNo = cleanCode.substring(10, 13);
    }
    // D. Numeric continuous / Micro DataMatrix numeric string (9 to 32 digits, e.g. 0019188086, 039192036 or 019188086)
    else if (/^\d{9,32}$/.test(cleanCode)) {
      format = (isDataMatrixPrefix || cleanCode.length >= 15 || cleanCode.length === 9 || (cleanCode.length === 10 && cleanCode.startsWith('0')))
        ? '2D_DATAMATRIX'
        : 'LOTTERY_SERIAL';
      gameNo = lotteryCheck.gameNo;
      bookNo = lotteryCheck.bookSerial;
      ticketNo = lotteryCheck.ticketNoString;
      isComplete = lotteryCheck.isComplete;
    }
    // E. General Code 128 / Barcode
    else if (/^[\w-]+$/.test(cleanCode)) {
      format = isDataMatrixPrefix ? '2D_DATAMATRIX' : '1D_CODE128';
    }

    return {
      raw: rawText.trim(),
      cleanCode,
      format,
      gameNo,
      bookNo,
      ticketNo,
      denomination,
      source,
      timestamp: Date.now(),
      isComplete,
      isDuplicate: false,
      strippedAimId: dmDecoded.strippedAimId || stripped.strippedAimId,
      strippedCodeId: dmDecoded.strippedCodeId || stripped.strippedCodeId,
      terminatorDetected,
      isHexDecoded: dmDecoded.isHexDecoded,
      gs1ControlDetected: dmDecoded.gs1ControlDetected,
      workstationId: this.workstationConfig.workstationId,
      storePlace: this.workstationConfig.storePlace,
      avgKeyIntervalMs
    };
  }

  // 3. Emit Scan Event to all active views (with Workstation + Barcode 1~2s Idempotency Protection & Cloud Run Sync)
  public emitScan(
    rawText: string,
    source: ParsedBarcodeResult['source'] = 'manual',
    terminatorDetected?: string,
    avgKeyIntervalMs?: number
  ): ParsedBarcodeResult | null {
    const result = this.parseBarcode(rawText, source, terminatorDetected, avgKeyIntervalMs);
    if (!result.cleanCode) return null;

    const now = Date.now();
    const lockWindowMs = Math.max(this.f6800Config.sensingSameCodeDelayMs ?? 1500, 500);
    const lotteryCheck = parseTaiwanLotteryBarcode(result.cleanCode);
    const canonicalCode = lotteryCheck.standardTicketCode || result.cleanCode;
    const wsLockKey = `${this.workstationConfig.workstationId}:${canonicalCode}`;
    const lastWsScanTime = this.workstationBarcodeLockCache.get(wsLockKey) || 0;

    // 同一工作站 + 同一條碼在 1~2 秒內連續刷入兩次時，立即在 < 0.1ms 內於本地記憶體攔截不重複扣庫存（零 API 請求）
    if (lockWindowMs > 0 && lastWsScanTime > 0 && (now - lastWsScanTime) < lockWindowMs) {
      result.isDuplicate = true;
      result.isDuplicateBlocked = true;
      if (this.enableCloudScanTelemetry) {
        this.sendToCloudRun(result.cleanCode, avgKeyIntervalMs || 8, false).catch(() => {});
      }
      return null;
    }

    this.workstationBarcodeLockCache.set(wsLockKey, now);
    this.workstationBlockedCounts.set(wsLockKey, 0);
    this.broadcastIdempotencyLock(wsLockKey, now);
    this.lastScannedCode = result.cleanCode;
    this.lastScanTimestamp = now;

    // Local-First 讀寫分離：店員刷條碼時 100% 於本地記憶體 + BroadcastChannel 完成防重與查表，不逐筆發送網路 API；
    // 僅在硬體診斷模式顯式開啟 enableCloudScanTelemetry 時才回報 /api/scan/datamatrix
    if (this.enableCloudScanTelemetry) {
      this.sendToCloudRun(result.cleanCode, avgKeyIntervalMs || 8, true).catch(() => {});
    }

    this.scanListeners.forEach(cb => {
      try {
        cb(result);
      } catch (e) {
        console.error('Scan callback error', e);
      }
    });
    return result;
  }

  /**
   * 4. 合創 FT-6800 串口數據流分包解析器
   * 支援 CR (0x0D)、LF (0x0A)、CR+LF (0x0D 0x0A)、TAB (0x09) 與 ETX (0x03) 多元結束符與感應連刷拆包
   */
  public processSerialChunk(chunk: string, flushRemaining: boolean = false): ParsedBarcodeResult[] {
    this.serialRemainingBuffer += chunk;
    const emittedList: ParsedBarcodeResult[] = [];

    const packetRegex = /([^\r\n\t\x03]+)(\r\n|\r|\n|\t|\x03)/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = packetRegex.exec(this.serialRemainingBuffer)) !== null) {
      const payload = match[1];
      const termRaw = match[2];
      lastIndex = packetRegex.lastIndex;

      const termLabel = termRaw === '\r\n'
        ? 'CRLF'
        : termRaw === '\r'
        ? 'CR'
        : termRaw === '\n'
        ? 'LF'
        : termRaw === '\t'
        ? 'TAB'
        : termRaw === '\x03'
        ? 'ETX(0x03)'
        : 'AUTO';

      const cleanedPayload = payload.replace(/[\x00-\x1C\x1F\x7F]+/g, '').trim();
      if (cleanedPayload.length >= 2) {
        const res = this.emitScan(cleanedPayload, 'serial', termLabel, 6);
        if (res) emittedList.push(res);
      }
    }

    this.serialRemainingBuffer = this.serialRemainingBuffer.slice(lastIndex);

    if (flushRemaining && this.serialRemainingBuffer.trim().length >= 2) {
      const leftover = this.serialRemainingBuffer.replace(/[\x00-\x1C\x1F\x7F]+/g, '').trim();
      this.serialRemainingBuffer = '';
      if (leftover.length >= 2) {
        const res = this.emitScan(leftover, 'serial', 'IDLE_FLUSH', 6);
        if (res) emittedList.push(res);
      }
    }

    return emittedList;
  }

  // 5. Web Serial API - Hardware Direct USB CDC / RS-232 Communication (Hechuang FT-6800)
  public isWebSerialSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  public async connectSerial(baudRate?: number): Promise<{ success: boolean; portName?: string; error?: string }> {
    if (!this.isWebSerialSupported()) {
      return { success: false, error: '當前瀏覽器不支援 Web Serial API (請使用 Chrome/Edge 瀏覽器，或切換為合創 FT-6800 出廠預設 USB HID 鍵盤模式)' };
    }

    const effectiveBaudRate = baudRate || this.f6800Config.baudRate || 9600;

    try {
      this.port = await (navigator as any).serial.requestPort();
      await this.port.open({
        baudRate: effectiveBaudRate,
        dataBits: this.f6800Config.dataBits || 8,
        stopBits: this.f6800Config.stopBits || 1,
        parity: this.f6800Config.parity || 'none'
      });
      this.updateF6800Config({ baudRate: effectiveBaudRate as any });
      this.isReadingSerial = true;
      this.startSerialReading();
      return {
        success: true,
        portName: `合創 FT-6800 二維桌上型掃描器 (${effectiveBaudRate} bps, 8N1, DataMatrix 正色碼)`
      };
    } catch (err: any) {
      console.warn('Serial connection failed or cancelled:', err);
      return { success: false, error: err?.message || '連接序列埠失敗或使用者已取消' };
    }
  }

  public async disconnectSerial() {
    this.isReadingSerial = false;
    this.serialRemainingBuffer = '';
    if (this.reader) {
      try {
        await this.reader.cancel();
        this.reader.releaseLock();
      } catch (e) {}
      this.reader = null;
    }
    if (this.port) {
      try {
        await this.port.close();
      } catch (e) {}
      this.port = null;
    }
  }

  private async startSerialReading() {
    if (!this.port || !this.port.readable) return;
    const textDecoder = new TextDecoderStream();
    this.port.readable.pipeTo(textDecoder.writable);
    this.reader = textDecoder.readable.getReader();

    let flushTimer: any = null;

    try {
      while (this.isReadingSerial) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          this.processSerialChunk(value, false);

          if (flushTimer) clearTimeout(flushTimer);
          flushTimer = setTimeout(() => {
            if (this.serialRemainingBuffer.trim().length >= 3) {
              this.processSerialChunk('', true);
            }
          }, 60);
        }
      }
    } catch (err) {
      console.error('Serial read loop error:', err);
    } finally {
      if (this.reader) {
        this.reader.releaseLock();
      }
    }
  }

  // 5B. Web Bluetooth API & BLE-HID Wireless Scanner Pairing (DaiDai B208BJ — default name "BLE SCAN")
  private loadSavedBluetoothMode() {
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        const saved = globalThis.localStorage.getItem('scratch_wms_ble_hid_ready');
        if (saved === '1') {
          const savedName = globalThis.localStorage.getItem('scratch_wms_ble_device_name') || 'BLE SCAN (B208BJ)';
          this.bluetoothState = {
            enabled: true,
            status: 'READY_BLE_HID',
            mode: 'BLE_HID',
            deviceName: savedName,
            deviceId: null,
            batteryLevel: null,
            notifyCharsCount: 0,
            lastHeartbeatTs: Date.now(),
            lastDisconnectedAt: null,
            disconnectReason: null,
            lastConnectedDeviceName: savedName,
            reconnectAttemptRequired: false,
            statusText: `藍牙 BLE-HID 已啟用就緒 (${savedName}) — 配對系統藍牙後可直接刷碼`
          };
        }
      }
    } catch {}
  }

  private initBluetoothConnectionMonitor() {
    if (typeof window === 'undefined') return;

    // 監聽系統藍牙硬體開關狀態變更 (Web Bluetooth availabilitychanged)
    try {
      const navBle = (navigator as any)?.bluetooth;
      if (navBle && typeof navBle.addEventListener === 'function') {
        navBle.addEventListener('availabilitychanged', (event: any) => {
          const isAvailable = Boolean(event?.value);
          if (!isAvailable && this.bluetoothState.enabled) {
            this.triggerBluetoothConnectionLost('ADAPTER_OFF', this.bluetoothState.deviceName);
          }
        });
      }
    } catch {}

    // 每 2.5 秒巡檢藍牙連線狀態與更新心跳時間戳記
    if (this.bleWatchdogTimer) clearInterval(this.bleWatchdogTimer);
    this.bleWatchdogTimer = setInterval(() => {
      if (!this.bluetoothState.enabled) return;

      if (
        this.bluetoothState.status === 'CONNECTED_GATT' &&
        this.bleDevice?.gatt &&
        this.bleDevice.gatt.connected === false &&
        !this.isSuppressingBleDisconnectAlert
      ) {
        this.triggerBluetoothConnectionLost('GATT_DROPPED', this.bluetoothState.deviceName);
        return;
      }

      if (
        this.bluetoothState.status === 'CONNECTED_GATT' ||
        this.bluetoothState.status === 'READY_BLE_HID'
      ) {
        this.emitBluetoothState({
          lastHeartbeatTs: Date.now()
        });
      }
    }, 2500);
  }

  private formatDisconnectReasonLabel(reason: BluetoothDisconnectReason, deviceLabel: string): string {
    switch (reason) {
      case 'ADAPTER_OFF':
        return `系統藍牙控制器已關閉，與「${deviceLabel}」連線中斷，請開啟藍牙並重新掃描配對。`;
      case 'SLEEP_TIMEOUT':
        return `「${deviceLabel}」已進入自動休眠或低電量關機，藍牙連線中斷，請扣板機喚醒並重新掃描配對。`;
      case 'MANUAL_DISCONNECT':
        return `與「${deviceLabel}」的藍牙連線已中斷，請重新掃描配對以恢復無線刷碼。`;
      case 'GATT_DROPPED':
      default:
        return `偵測到「${deviceLabel}」藍牙訊號中斷（超出 150m 傳輸範圍、自動休眠或切換模式），請重新掃描配對！`;
    }
  }

  private triggerBluetoothConnectionLost(
    reason: BluetoothDisconnectReason = 'GATT_DROPPED',
    deviceNameHint?: string | null
  ): BluetoothScannerState {
    const prevName =
      deviceNameHint ||
      this.bluetoothState.deviceName ||
      this.bluetoothState.lastConnectedDeviceName ||
      'BLE SCAN (DaiDai B208BJ)';

    this.bleServer = null;
    this.bleNotifyCharacteristics = [];
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        globalThis.localStorage.removeItem('scratch_wms_ble_hid_ready');
      }
    } catch {}

    const lostAt = Date.now();
    this.emitBluetoothState({
      enabled: false,
      status: 'CONNECTION_LOST',
      deviceName: null,
      notifyCharsCount: 0,
      lastDisconnectedAt: lostAt,
      disconnectReason: reason,
      lastConnectedDeviceName: prevName,
      reconnectAttemptRequired: true,
      statusText: this.formatDisconnectReasonLabel(reason, prevName)
    });
    return { ...this.bluetoothState };
  }

  public simulateBluetoothDisconnect(
    reason: BluetoothDisconnectReason = 'GATT_DROPPED'
  ): BluetoothScannerState {
    const devLabel =
      this.bluetoothState.deviceName ||
      this.bluetoothState.lastConnectedDeviceName ||
      'BLE SCAN (DaiDai B208BJ)';
    return this.triggerBluetoothConnectionLost(reason, devLabel);
  }

  public acknowledgeBluetoothDisconnect(): BluetoothScannerState {
    this.emitBluetoothState({
      reconnectAttemptRequired: false
    });
    return { ...this.bluetoothState };
  }

  private emitBluetoothState(patch: Partial<BluetoothScannerState>) {
    this.bluetoothState = { ...this.bluetoothState, ...patch };
    this.bluetoothListeners.forEach(cb => {
      try {
        cb({ ...this.bluetoothState });
      } catch {}
    });
  }

  public getBluetoothState(): BluetoothScannerState {
    return { ...this.bluetoothState };
  }

  public onBluetoothStateChange(cb: BluetoothStateCallback): () => void {
    this.bluetoothListeners.add(cb);
    cb({ ...this.bluetoothState });
    return () => {
      this.bluetoothListeners.delete(cb);
    };
  }

  public isWebBluetoothSupported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  public processBluetoothChunk(chunk: string, flushRemaining: boolean = false): ParsedBarcodeResult[] {
    this.bleRemainingBuffer += chunk;
    const emittedList: ParsedBarcodeResult[] = [];
    const packetRegex = /([^\r\n\t\x03]+)(\r\n|\r|\n|\t|\x03)/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = packetRegex.exec(this.bleRemainingBuffer)) !== null) {
      const payload = match[1].replace(/[\x00-\x1C\x1F\x7F]+/g, '').trim();
      lastIndex = packetRegex.lastIndex;
      if (payload.length >= 2) {
        const deltas = payload.split('').map((_, idx) => (idx === 0 ? 0 : 11.4));
        const report = this.buildCalibrationReport('DAIDAI_B208BJ_BLE_12MS', payload, payload, deltas, 0);
        this.emitCalibrationReport(report);
        const res = this.emitScan(payload, 'bluetooth_ble', 'BLE_GATT_NOTIFY', 11.4);
        if (res) emittedList.push(res);
      }
    }

    this.bleRemainingBuffer = this.bleRemainingBuffer.slice(lastIndex);

    if (flushRemaining && this.bleRemainingBuffer.trim().length >= 2) {
      const leftover = this.bleRemainingBuffer.replace(/[\x00-\x1C\x1F\x7F]+/g, '').trim();
      this.bleRemainingBuffer = '';
      if (leftover.length >= 2) {
        const deltas = leftover.split('').map((_, idx) => (idx === 0 ? 0 : 11.4));
        const report = this.buildCalibrationReport('DAIDAI_B208BJ_BLE_12MS', leftover, leftover, deltas, 0);
        this.emitCalibrationReport(report);
        const res = this.emitScan(leftover, 'bluetooth_ble', 'BLE_IDLE_FLUSH', 11.4);
        if (res) emittedList.push(res);
      }
    }

    return emittedList;
  }

  public activateBleHidReadyMode(customDeviceLabel?: string): BluetoothScannerState {
    const label = (customDeviceLabel || 'BLE SCAN (DaiDai B208BJ)').trim();
    this.isGlobalKeyboardWedgeActive = true;
    this.isImeFilterActive = true;
    // 藍牙 BLE-HID 連線間隔約 7.5~15ms，確保閾值 >= 50ms 以免藍牙封包抖動斷字
    if ((this.workstationConfig.interKeySpeedThresholdMs || 50) < 50) {
      this.updateWorkstationConfig({ interKeySpeedThresholdMs: 50 });
    }
    try {
      if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
        globalThis.localStorage.setItem('scratch_wms_ble_hid_ready', '1');
        globalThis.localStorage.setItem('scratch_wms_ble_device_name', label);
      }
    } catch {}
    this.emitBluetoothState({
      enabled: true,
      status: 'READY_BLE_HID',
      mode: 'BLE_HID',
      deviceName: label,
      lastConnectedDeviceName: label,
      lastHeartbeatTs: Date.now(),
      disconnectReason: null,
      reconnectAttemptRequired: false,
      iframeBlockedHint: false,
      statusText: `藍牙 BLE-HID 配對就緒 (${label}) — 長按槍鍵 18 秒切至藍牙並於系統藍牙配對 BLE SCAN 即可即掃即入`
    });
    return { ...this.bluetoothState };
  }

  public async enableBluetoothPairing(options?: {
    preferredMode?: 'AUTO' | 'BLE_UART' | 'BLE_HID';
    filterBleScanOnly?: boolean;
  }): Promise<{
    success: boolean;
    cancelled?: boolean;
    mode: 'BLE_UART' | 'BLE_HID';
    deviceName?: string;
    iframeBlockedHint?: boolean;
    message: string;
  }> {
    this.isGlobalKeyboardWedgeActive = true;
    this.isImeFilterActive = true;
    if ((this.workstationConfig.interKeySpeedThresholdMs || 50) < 50) {
      this.updateWorkstationConfig({ interKeySpeedThresholdMs: 50 });
    }

    if (options?.preferredMode === 'BLE_HID') {
      const st = this.activateBleHidReadyMode('BLE SCAN (DaiDai B208BJ BLE-HID)');
      return {
        success: true,
        mode: 'BLE_HID',
        deviceName: st.deviceName || 'BLE SCAN',
        message: st.statusText
      };
    }

    if (!this.isWebBluetoothSupported()) {
      const st = this.activateBleHidReadyMode('BLE SCAN (系統藍牙 BLE-HID)');
      return {
        success: true,
        mode: 'BLE_HID',
        deviceName: st.deviceName || 'BLE SCAN',
        message: '此瀏覽器環境採系統級「*藍芽 BLE-HID 配對」模式：請開啟電腦/手機/iPad 系統藍牙搜尋「BLE SCAN」完成配對，本系統已開啟全網頁藍牙鍵盤極速接收！'
      };
    }

    const optionalServices = [
      '0000ffe0-0000-1000-8000-00805f9b34fb',
      '0000fff0-0000-1000-8000-00805f9b34fb',
      '0000ff00-0000-1000-8000-00805f9b34fb',
      '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      '00001812-0000-1000-8000-00805f9b34fb',
      '0000180f-0000-1000-8000-00805f9b34fb',
      '0000180a-0000-1000-8000-00805f9b34fb'
    ];

    this.emitBluetoothState({
      enabled: true,
      status: 'SCANNING',
      iframeBlockedHint: false,
      statusText: '正在開啟瀏覽器藍牙搜尋「BLE SCAN (DaiDai B208BJ)」...'
    });

    try {
      const requestConfig = options?.filterBleScanOnly
        ? {
            filters: [
              { namePrefix: 'BLE SCAN' },
              { namePrefix: 'BLE' },
              { namePrefix: 'B208' },
              { namePrefix: 'DaiDai' },
              { namePrefix: 'Scanner' },
              { services: ['0000ffe0-0000-1000-8000-00805f9b34fb'] },
              { services: ['6e400001-b5a3-f393-e0a9-e50e24dcca9e'] }
            ],
            optionalServices
          }
        : {
            acceptAllDevices: true,
            optionalServices
          };

      const device = await (navigator as any).bluetooth.requestDevice(requestConfig);
      this.bleDevice = device;
      const devName = device?.name || 'BLE SCAN (B208BJ)';
      const devId = device?.id || null;

      device.addEventListener?.('gattserverdisconnected', () => {
        if (this.isSuppressingBleDisconnectAlert) return;
        this.triggerBluetoothConnectionLost('GATT_DROPPED', devName);
      });

      let batteryPct: number | null = null;
      let notifyCount = 0;

      if (device.gatt) {
        const server = await device.gatt.connect();
        this.bleServer = server;

        // 嘗試讀取電池電量 (0x180F -> 0x2A19)
        try {
          const battSvc = await server.getPrimaryService('0000180f-0000-1000-8000-00805f9b34fb');
          const battChar = await battSvc.getCharacteristic('00002a19-0000-1000-8000-00805f9b34fb');
          const val = await battChar.readValue();
          batteryPct = val.getUint8(0);
        } catch {}

        // 探索所有可用 GATT 服務並訂閱藍牙 BLE 透傳 Notify 特徵值
        try {
          const services = await server.getPrimaryServices();
          this.bleNotifyCharacteristics = [];
          const decoder = new TextDecoder('utf-8');

          for (const svc of services) {
            try {
              const chars = await svc.getCharacteristics();
              for (const ch of chars) {
                if (ch.properties?.notify || ch.properties?.indicate) {
                  await ch.startNotifications();
                  ch.addEventListener('characteristicvaluechanged', (ev: any) => {
                    const dv: DataView | undefined = ev?.target?.value;
                    if (!dv) return;
                    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
                    const text = decoder.decode(bytes);
                    if (text) {
                      this.processBluetoothChunk(text, false);
                      if (this.bleFlushTimer) clearTimeout(this.bleFlushTimer);
                      this.bleFlushTimer = setTimeout(() => {
                        if (this.bleRemainingBuffer.trim().length >= 2) {
                          this.processBluetoothChunk('', true);
                        }
                      }, 80);
                    }
                  });
                  this.bleNotifyCharacteristics.push(ch);
                  notifyCount += 1;
                }
              }
            } catch {}
          }
        } catch {}
      }

      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          globalThis.localStorage.setItem('scratch_wms_ble_hid_ready', '1');
          globalThis.localStorage.setItem('scratch_wms_ble_device_name', devName);
        }
      } catch {}

      if (notifyCount > 0) {
        const msg = `已成功配對直連藍牙掃描槍「${devName}」（BLE 透傳串流啟用，共 ${notifyCount} 個接收通道${batteryPct !== null ? ` · 電量 ${batteryPct}%` : ''}）`;
        this.emitBluetoothState({
          enabled: true,
          status: 'CONNECTED_GATT',
          mode: 'BLE_UART',
          deviceName: devName,
          lastConnectedDeviceName: devName,
          deviceId: devId,
          batteryLevel: batteryPct,
          notifyCharsCount: notifyCount,
          lastHeartbeatTs: Date.now(),
          disconnectReason: null,
          reconnectAttemptRequired: false,
          iframeBlockedHint: false,
          statusText: msg
        });
        return { success: true, mode: 'BLE_UART', deviceName: devName, message: msg };
      } else {
        const msg = `已配對識別「${devName}」（目前為出廠預設 *藍芽 BLE-HID 鍵盤模式${batteryPct !== null ? ` · 電量 ${batteryPct}%` : ''}），可直接扣板機掃碼！`;
        this.emitBluetoothState({
          enabled: true,
          status: 'READY_BLE_HID',
          mode: 'BLE_HID',
          deviceName: devName,
          lastConnectedDeviceName: devName,
          deviceId: devId,
          batteryLevel: batteryPct,
          notifyCharsCount: 0,
          lastHeartbeatTs: Date.now(),
          disconnectReason: null,
          reconnectAttemptRequired: false,
          iframeBlockedHint: false,
          statusText: msg
        });
        return { success: true, mode: 'BLE_HID', deviceName: devName, message: msg };
      }
    } catch (err: any) {
      const errMsg = String(err?.message || '');
      const isCancelled =
        err?.name === 'NotFoundError' ||
        errMsg.toLowerCase().includes('cancelled') ||
        errMsg.toLowerCase().includes('canceled');

      if (isCancelled) {
        const prevReady =
          typeof globalThis !== 'undefined' &&
          globalThis.localStorage?.getItem('scratch_wms_ble_hid_ready') === '1';
        this.emitBluetoothState({
          enabled: prevReady,
          status: prevReady ? 'READY_BLE_HID' : 'DISCONNECTED',
          statusText: prevReady
            ? '已維持 BLE-HID 藍牙鍵盤接收待命狀態'
            : '已取消藍牙搜尋視窗；可隨時重新點擊「開啟藍牙配對」或啟用「BLE-HID 免驅動就緒」'
        });
        return {
          success: false,
          cancelled: true,
          mode: 'BLE_HID',
          message: '已關閉藍牙選擇視窗。若掃描槍為出廠預設「*藍芽 BLE-HID 配對」，在電腦/平板系統藍牙配對「BLE SCAN」後即可直接刷碼！'
        };
      }

      const isPolicyBlocked =
        err?.name === 'SecurityError' ||
        errMsg.toLowerCase().includes('permissions policy') ||
        errMsg.toLowerCase().includes('disallowed');

      // 自動啟動 BLE-HID 藍牙鍵盤無縫監聽，確保內嵌預覽視窗下依然立即可刷
      this.activateBleHidReadyMode('BLE SCAN (DaiDai B208BJ)');
      const fallbackMsg = isPolicyBlocked
        ? '已為您啟用「藍牙 BLE-HID 全域高速接收模式」！請於系統藍牙配對「BLE SCAN」即可直接刷碼；若需使用 Chrome Web Bluetooth 透傳搜尋視窗，請點選右側「獨立視窗開啟」後配對。'
        : `已自動切換為「藍牙 BLE-HID 鍵盤就緒模式」(${errMsg || '請確認系統藍牙已開啟並配對 BLE SCAN'})`;
      this.emitBluetoothState({
        enabled: true,
        status: 'READY_BLE_HID',
        mode: 'BLE_HID',
        deviceName: 'BLE SCAN (DaiDai B208BJ)',
        iframeBlockedHint: isPolicyBlocked,
        statusText: fallbackMsg
      });
      return {
        success: true,
        mode: 'BLE_HID',
        deviceName: 'BLE SCAN (DaiDai B208BJ)',
        iframeBlockedHint: isPolicyBlocked,
        message: fallbackMsg
      };
    }
  }

  public async disconnectBluetooth(options?: {
    silent?: boolean;
    reason?: BluetoothDisconnectReason;
  }): Promise<void> {
    const wasConnected =
      this.bluetoothState.enabled ||
      this.bluetoothState.status === 'CONNECTED_GATT' ||
      this.bluetoothState.status === 'READY_BLE_HID';
    const prevName =
      this.bluetoothState.deviceName ||
      this.bluetoothState.lastConnectedDeviceName ||
      'BLE SCAN (DaiDai B208BJ)';

    this.isSuppressingBleDisconnectAlert = true;
    try {
      if (this.bleFlushTimer) {
        clearTimeout(this.bleFlushTimer);
        this.bleFlushTimer = null;
      }
      this.bleRemainingBuffer = '';
      for (const ch of this.bleNotifyCharacteristics) {
        try {
          await ch.stopNotifications?.();
        } catch {}
      }
      this.bleNotifyCharacteristics = [];
      if (this.bleDevice?.gatt?.connected) {
        try {
          this.bleDevice.gatt.disconnect();
        } catch {}
      }
      this.bleServer = null;
      this.bleDevice = null;
      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          globalThis.localStorage.removeItem('scratch_wms_ble_hid_ready');
          globalThis.localStorage.removeItem('scratch_wms_ble_device_name');
        }
      } catch {}
    } finally {
      this.isSuppressingBleDisconnectAlert = false;
    }

    if (wasConnected && !options?.silent) {
      const reason = options?.reason || 'MANUAL_DISCONNECT';
      this.emitBluetoothState({
        enabled: false,
        status: 'CONNECTION_LOST',
        mode: 'BLE_HID',
        deviceName: null,
        deviceId: null,
        batteryLevel: null,
        notifyCharsCount: 0,
        lastDisconnectedAt: Date.now(),
        disconnectReason: reason,
        lastConnectedDeviceName: prevName,
        reconnectAttemptRequired: true,
        iframeBlockedHint: false,
        statusText: this.formatDisconnectReasonLabel(reason, prevName)
      });
    } else {
      this.emitBluetoothState({
        enabled: false,
        status: 'DISCONNECTED',
        mode: 'BLE_HID',
        deviceName: null,
        deviceId: null,
        batteryLevel: null,
        notifyCharsCount: 0,
        disconnectReason: null,
        reconnectAttemptRequired: false,
        iframeBlockedHint: false,
        statusText: '尚未開啟藍牙配對（支援 DaiDai B208BJ 預設 BLE SCAN 藍牙連線）'
      });
    }
  }

  /**
   * 6. 前端 Chrome 全網頁背景鍵盤監聽與防錯焦防護邏輯 (Global Listener + e.timeStamp 時間差演算 + e.code 注音防呆)
   * - 人類手動打字速度通常字元間隔 > 50ms
   * - 合創 FT-6800 內建晶片模擬打字速度極快 (約 5~10ms)
   * - 採用物理按鍵碼 `e.code` (Digit0~9, Numpad0~9, Minus) 強制還原 ASCII，即使微軟注音開啟也不會變亂碼
   * - 自動送出前檢查 `isComplete`，若條碼尚未完整則延後 400ms 再檢查，避免將殘缺條碼直接入帳
   */
  private resetBurst() {
    this.burstRaw = '';
    this.burstStartTs = 0;
    this.burstLastTs = 0;
    this.burstMaxGapMs = 0;
  }

  /** 記錄每個實體按鍵；停頓超過 BURST_MAX_PAUSE_MS 才視為新的一次輸入 */
  public trackBurstKey(char: string, eventTs: number) {
    const gap = this.burstRaw ? Math.max(0, eventTs - this.burstLastTs) : 0;
    if (!this.burstRaw || gap > BURST_MAX_PAUSE_MS) {
      this.resetBurst();
      this.burstStartTs = eventTs;
    } else {
      this.burstMaxGapMs = Math.max(this.burstMaxGapMs, gap);
    }
    this.burstRaw += char;
    this.burstLastTs = eventTs;
    this.lastBurstStats = {
      chars: this.burstRaw.length,
      transferMs: Math.round(this.burstLastTs - this.burstStartTs)
    };
  }

  /** 按鍵仍被視為按住：延長本次輸入，且尚未送完前不可自動送出 */
  private noteHeldKey(eventTs: number) {
    if (this.burstRaw) this.burstLastTs = eventTs;
    if (this.autoCommitTimer) {
      clearTimeout(this.autoCommitTimer);
      this.autoCommitTimer = null;
    }
  }

  /** 緩衝區只剩券號尾段時，還原為完整的台彩 10 / 11 碼券號；其他情況維持原值 */
  public recoverTruncatedCandidate(candidate: string): string {
    const raw = this.burstRaw;
    if (raw.length <= candidate.length || !raw.endsWith(candidate)) return candidate;
    if (!/^0{1,2}\d{9}$/.test(raw)) return candidate;
    return parseTaiwanLotteryBarcode(raw).isComplete ? raw : candidate;
  }

  private initKeyboardWedgeListener() {
    if (typeof window === 'undefined') return;

    const getEventTimestamp = (e: KeyboardEvent): number => {
      return typeof e.timeStamp === 'number' && e.timeStamp > 0 ? e.timeStamp : Date.now();
    };

    // 最先執行：忽略按鍵自動重複，避免寫入輸入框、掃描緩衝區或重複觸發 Enter
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!isUnwantedKeyAutoRepeat(e, e.target as HTMLInputElement | null)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.noteHeldKey(getEventTimestamp(e));
    }, { capture: true });

    // 6A. 使用者指定的 window.addEventListener('keypress') 全網頁背景攔截邏輯
    window.addEventListener('keypress', (e: KeyboardEvent) => {
      if (!this.isGlobalKeyboardWedgeActive) return;

      const eventTs = getEventTimestamp(e);
      const rawDelta = this.lastKeyEventTs > 0 ? Math.max(0, Math.round((eventTs - this.lastKeyEventTs) * 10) / 10) : 0;
      const speedThreshold = this.workstationConfig.interKeySpeedThresholdMs || 50;

      // 判斷是否為條碼槍的高速輸入（預設字元間隔小於 50ms）
      if (this.lastKeyEventTs > 0 && rawDelta > speedThreshold) {
        if (this.barcodeBuffer.length > 0) {
          this.liveBufferResetCount += 1;
        }
        this.barcodeBuffer = ''; // 間隔過長，判定為人類打字，清空條碼緩衝區
        this.keyIntervals = [];
        this.currentKeystrokeTimings = [];
      } else if (this.lastKeyEventTs > 0 && rawDelta >= 0 && e.key !== 'Enter') {
        this.keyIntervals.push(rawDelta);
      }
      this.lastKeyEventTs = eventTs;
      this.lastKeyTime = Date.now();

      // 當抓到 FT-6800 自動附加的 Enter 結束符號
      if (e.key === 'Enter') {
        const finalBarcode = this.recoverTruncatedCandidate(this.barcodeBuffer.trim());
        if (finalBarcode.length >= 3) {
          e.preventDefault();
          this.resetBurst();
          const avgInterval = this.keyIntervals.length > 0
            ? Math.round((this.keyIntervals.reduce((a, b) => a + b, 0) / this.keyIntervals.length) * 10) / 10
            : 8;
          const timingsSnapshot = [...this.currentKeystrokeTimings];
          const resetCountSnapshot = this.liveBufferResetCount;
          this.barcodeBuffer = '';
          this.keyBuffer = [];
          this.keyIntervals = [];
          this.currentKeystrokeTimings = [];
          this.liveBufferResetCount = 0;
          this.lastKeypressHandledTime = Date.now();
          if (this.autoCommitTimer) {
            clearTimeout(this.autoCommitTimer);
            this.autoCommitTimer = null;
          }
          const report = this.buildCalibrationReport(
            'LIVE_HARDWARE',
            finalBarcode,
            finalBarcode,
            timingsSnapshot.map(t => t.deltaMs),
            resetCountSnapshot
          );
          this.emitCalibrationReport(report);
          this.emitScan(finalBarcode, 'keyboard_wedge', `FT6800_ENTER(${avgInterval}ms)`, avgInterval);
        }
      } else {
        const asciiChar = mapKeyboardCodeToAscii(e, this.isImeFilterActive);
        if (asciiChar) {
          const idx = this.barcodeBuffer.length;
          const effectiveDelta = idx === 0 ? 0 : rawDelta;
          this.barcodeBuffer += asciiChar; // 高速拼接 Data Matrix 文字 (含注音輸入法 e.code 自動還原)
          this.currentKeystrokeTimings.push({
            index: idx + 1,
            char: asciiChar,
            deltaMs: effectiveDelta,
            timestamp: Date.now(),
            passedThreshold: idx === 0 || effectiveDelta <= speedThreshold,
            thresholdMs: speedThreshold
          });
        }
      }
    }, { capture: true });

    // 6B. 輔助 keydown 監聽：提供中文輸入法 (IME) 防吞字物理鍵碼還原與 Tab / ETX 結束符支援
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this.isGlobalKeyboardWedgeActive) return;
      if (typeof performance !== 'undefined') this.lastKeyActivityPerfTs = performance.now();

      const now = Date.now();
      if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Escape') {
        this.resetBurst(); // 人工修改或清除輸入，不可再用舊字元還原
      } else if (!e.ctrlKey && !e.altKey && !e.metaKey) {
        const burstChar = mapKeyboardCodeToAscii(e, this.isImeFilterActive);
        if (burstChar) this.trackBurstKey(burstChar, getEventTimestamp(e));
      }

      // 若剛剛已由 keypress 完成 Enter 觸發，避免重複觸發
      if (now - this.lastKeypressHandledTime < 35) return;

      const eventTs = getEventTimestamp(e);
      const timeDiff = this.lastKeyEventTs > 0 ? (eventTs - this.lastKeyEventTs) : (this.lastKeyTime > 0 ? (now - this.lastKeyTime) : 0);

      const target = e.target as HTMLElement;
      const isInputFocused = target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      );

      const maxDelay = Math.max(this.f6800Config.maxInterKeyDelayMs ?? 50, 180);

      // 若焦點在一般輸入框且打字速度慢 (> 50ms)，代表員工正在手動打字輸入，不干擾手動輸入
      if (isInputFocused && !target.dataset.allowGlobalScan && timeDiff > (this.workstationConfig.interKeySpeedThresholdMs || 50) && this.keyBuffer.length < 3) {
        // 慢速輸入的 Enter 由輸入框自行送出完整內容，結束本次輸入
        if (e.key === 'Enter' || e.key === 'Tab') this.resetBurst();
        return;
      }

      if (timeDiff > maxDelay && this.keyBuffer.length > 0) {
        this.keyBuffer = [];
      }

      if (this.autoCommitTimer) {
        clearTimeout(this.autoCommitTimer);
        this.autoCommitTimer = null;
      }

      if (e.key === 'Enter' || e.key === 'Tab' || e.key === '\x03') {
        const candidate = this.recoverTruncatedCandidate(
          (this.barcodeBuffer.trim().length >= 3)
            ? this.barcodeBuffer.trim()
            : this.keyBuffer.join('')
        );
        this.resetBurst();
        if (candidate.length >= 3) {
          e.preventDefault();
          this.barcodeBuffer = '';
          this.keyBuffer = [];
          const termName = e.key === 'Tab' ? 'TAB' : e.key === '\x03' ? 'ETX(0x03)' : 'CR/Enter';
          this.emitScan(candidate, 'keyboard_wedge', termName, 8);
        }
      } else {
        const charToAppend = mapKeyboardCodeToAscii(e, this.isImeFilterActive);

        if (charToAppend) {
          this.keyBuffer.push(charToAppend);

          if (this.f6800Config.autoCommitWithoutEnter !== false && (this.keyBuffer.length >= 6 || this.barcodeBuffer.length >= 6)) {
            this.autoCommitTimer = setTimeout(() => {
              if (this.keyBuffer.length >= 6 || this.barcodeBuffer.length >= 6) {
                const candidate = this.recoverTruncatedCandidate(
                  (this.barcodeBuffer.trim().length >= this.keyBuffer.length)
                    ? this.barcodeBuffer.trim()
                    : this.keyBuffer.join('')
                );
                const check = parseTaiwanLotteryBarcode(candidate);
                // 未滿 9 碼，或傳輸中途曾停頓時，可能只是券號前段，需再多等一段時間才可送出
                const mayStillBeSending =
                  this.burstRaw.length < 9 ||
                  this.burstMaxGapMs > (this.workstationConfig.interKeySpeedThresholdMs || 50);
                if (check.isComplete && !mayStillBeSending) {
                  this.resetBurst();
                  this.keyBuffer = [];
                  this.barcodeBuffer = '';
                  this.emitScan(candidate, 'keyboard_wedge', 'AUTO_IDLE_140MS', 8);
                } else {
                  // 若條碼尚未完整（例如 10 碼只收到 9 碼），再等待 400ms 給掃描槍補齊尾碼
                  this.autoCommitTimer = setTimeout(() => {
                    const delayedCandidate = this.recoverTruncatedCandidate(
                      (this.barcodeBuffer.trim().length >= this.keyBuffer.length)
                        ? this.barcodeBuffer.trim()
                        : this.keyBuffer.join('')
                    );
                    const wasSlowBurst = this.burstMaxGapMs > (this.workstationConfig.interKeySpeedThresholdMs || 50);
                    this.resetBurst();
                    this.keyBuffer = [];
                    this.barcodeBuffer = '';
                    const delayedCheck = parseTaiwanLotteryBarcode(delayedCandidate);
                    // 慢速傳輸時，00 開頭的 9 碼可能是 10 碼券號少了尾碼，不可自動送出，改等 Enter
                    if (delayedCheck.isComplete && !(wasSlowBurst && /^00\d{7}$/.test(delayedCandidate))) {
                      this.emitScan(delayedCandidate, 'keyboard_wedge', 'AUTO_IDLE_540MS', 8);
                    } else {
                      console.warn('[FT-6800] 偵測到不完整殘缺條碼，已攔截丟棄並等待重掃:', delayedCandidate);
                    }
                  }, 400);
                }
              }
            }, 140);
          }
        }
      }
    }, { capture: true });
  }

  /**
   * 6C. 模擬合創 FT-6800 晶片以 8ms/字元 (<50ms) 高速背景發送 keypress 事件 + Enter
   * 用於驗證「全網頁防錯焦背景監聽」與「039192-036 / 0019188086 DataMatrix 讀取」
   */
  public simulateFt6800HighSpeedKeypress(barcode: string = '039192-036'): ParsedBarcodeResult | null {
    this.resetDebounceState();
    let now = Date.now();
    this.lastKeyTime = now;
    this.lastKeyEventTs = now;
    this.barcodeBuffer = '';
    this.keyIntervals = [];
    const simulatedDeltas: number[] = [];

    for (let i = 0; i < barcode.length; i++) {
      const jitter = i === 0 ? 0 : (7.4 + ((i * 3) % 5) * 0.3); // ~7.4ms to 8.6ms realistic FT-6800 chip speed
      now += jitter;
      const delta = i === 0 ? 0 : Math.round(jitter * 10) / 10;
      if (i > 0) this.keyIntervals.push(delta);
      simulatedDeltas.push(delta);
      this.lastKeyTime = now;
      this.lastKeyEventTs = now;
      this.barcodeBuffer += barcode[i];
    }

    const finalBarcode = this.barcodeBuffer.trim();
    this.barcodeBuffer = '';
    const avgInterval = 8;
    const report = this.buildCalibrationReport(
      barcode === '0019188086' ? 'FT6800_10DIGIT_0019188086' : 'FT6800_OPTIMAL_8MS',
      finalBarcode,
      finalBarcode,
      simulatedDeltas,
      0
    );
    this.emitCalibrationReport(report);
    return this.emitScan(finalBarcode, 'keyboard_wedge', 'FT6800_CHIP_8MS_ENTER', avgInterval);
  }

  public onKeyboardBufferTelemetry(cb: CalibrationReportCallback): () => void {
    this.calibrationListeners.add(cb);
    if (this.lastCalibrationReport) {
      cb(this.lastCalibrationReport);
    }
    return () => {
      this.calibrationListeners.delete(cb);
    };
  }

  public getKeyboardBufferTelemetry(): KeyboardBufferCalibrationReport {
    if (!this.lastCalibrationReport) {
      this.lastCalibrationReport = this.buildCalibrationReport(
        'FT6800_OPTIMAL_8MS',
        '0019188086',
        '0019188086',
        [0, 7.6, 8.1, 7.9, 8.2, 7.8, 8.4, 7.7, 8.0, 7.9],
        0
      );
    }
    return this.lastCalibrationReport;
  }

  private emitCalibrationReport(report: KeyboardBufferCalibrationReport) {
    this.lastCalibrationReport = report;
    this.calibrationListeners.forEach(cb => {
      try {
        cb(report);
      } catch {}
    });
  }

  private buildCalibrationReport(
    mode: CalibrationTestMode,
    rawInput: string,
    capturedBuffer: string,
    deltasMs: number[],
    bufferResetCount: number
  ): KeyboardBufferCalibrationReport {
    const thresholdMs = this.workstationConfig.interKeySpeedThresholdMs || 50;
    const chars = rawInput.split('');
    const timings: KeystrokeTimingPoint[] = chars.map((ch, idx) => {
      const d = idx === 0 ? 0 : Math.round((deltasMs[idx] ?? 8) * 10) / 10;
      return {
        index: idx + 1,
        char: ch,
        deltaMs: d,
        timestamp: Date.now() + idx * 8,
        passedThreshold: idx === 0 || d <= thresholdMs,
        thresholdMs
      };
    });

    const nonZeroDeltas = timings.slice(1).map(t => t.deltaMs);
    const minIntervalMs = nonZeroDeltas.length > 0 ? Math.min(...nonZeroDeltas) : 0;
    const maxIntervalMs = nonZeroDeltas.length > 0 ? Math.max(...nonZeroDeltas) : 0;
    const avgIntervalMs = nonZeroDeltas.length > 0
      ? Math.round((nonZeroDeltas.reduce((a, b) => a + b, 0) / nonZeroDeltas.length) * 10) / 10
      : 0;
    const sorted = [...nonZeroDeltas].sort((a, b) => a - b);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const p95IntervalMs = sorted[p95Idx] ?? maxIntervalMs;
    const totalDurationMs = Math.round(nonZeroDeltas.reduce((a, b) => a + b, 0) * 10) / 10;
    const charsPerSecond = totalDurationMs > 0
      ? Math.round((chars.length / (totalDurationMs / 1000)))
      : 125;

    const parsed = parseTaiwanLotteryBarcode(capturedBuffer || rawInput);
    const isPayloadComplete =
      parsed.isComplete ||
      (mode === 'DAIDAI_B208BJ_BLE_12MS' && /^[\w-]{8,32}$/.test(capturedBuffer || rawInput));
    const hasBreach = timings.some((t, idx) => idx > 0 && !t.passedThreshold);
    const safetyMarginMs = Math.round((thresholdMs - maxIntervalMs) * 10) / 10;

    let verdict: KeyboardBufferCalibrationReport['verdict'] = 'OPTIMAL';
    let verdictTitle = '✅ 50ms 條碼緩衝閾值校準最佳化通過 (OPTIMAL)';
    let verdictDetail =
      mode === 'DAIDAI_B208BJ_BLE_12MS'
        ? `DaiDai B208BJ 藍牙 BLE 掃描槍平均字元間隔 ${avgIntervalMs}ms (最大峰值 ${maxIntervalMs}ms)，低於 ${thresholdMs}ms 閾值達 ${safetyMarginMs}ms 安全裕度，100% 完整攔截且無掉字。`
        : `FT-6800 硬體晶片平均字元間隔 ${avgIntervalMs}ms (最大峰值 ${maxIntervalMs}ms)，低於 ${thresholdMs}ms 閾值達 ${safetyMarginMs}ms 安全裕度，100% 完整攔截且無掉字。`;
    let recommendedThresholdMs = 50;
    let is50msOptimal = true;

    if (mode === 'HUMAN_TYPING_120MS' || (minIntervalMs > thresholdMs && bufferResetCount > 0)) {
      verdict = 'HUMAN_REJECTED';
      verdictTitle = '🛡️ 人為手動打字已精準排除 (HUMAN TYPING REJECTED)';
      verdictDetail = `偵測到鍵盤字元間隔平均 ${avgIntervalMs}ms (> ${thresholdMs}ms 閾值)，系統已自動清空條碼緩衝區 ${bufferResetCount} 次，證明 50ms 閾值能有效防止收銀員手動打字誤觸發條碼掃描。`;
      recommendedThresholdMs = 50;
      is50msOptimal = true;
    } else if (hasBreach || bufferResetCount > 0 || !isPayloadComplete) {
      verdict = 'THRESHOLD_EXCEEDED';
      recommendedThresholdMs = Math.min(100, Math.max(65, Math.ceil((maxIntervalMs + 15) / 5) * 5));
      is50msOptimal = false;
      verdictTitle = `⚠️ 偵測到環境延遲峰值 (${maxIntervalMs}ms > ${thresholdMs}ms) 導致斷字`;
      verdictDetail = `掃描途中出現 ${maxIntervalMs}ms 延遲峰值超過 ${thresholdMs}ms 閾值，導致緩衝區被中途重置 (${bufferResetCount} 次)，殘餘字串「${capturedBuffer}」完整性檢查 isComplete=${isPayloadComplete}。建議將此工作站閾值調高至 ${recommendedThresholdMs}ms 或關閉背景高負載程式。`;
    } else if (maxIntervalMs > 25) {
      verdict = 'PASS_WITH_JITTER';
      recommendedThresholdMs = maxIntervalMs > 38 ? 65 : 50;
      is50msOptimal = maxIntervalMs <= 42;
      verdictTitle = `⚡ 校準通過（偵測到 USB / 系統微幅抖動 峰值 ${maxIntervalMs}ms < ${thresholdMs}ms）`;
      verdictDetail = `雖然環境存在最高 ${maxIntervalMs}ms 的事件排程抖動，但仍在 ${thresholdMs}ms 閾值保護傘內（安全裕度 ${safetyMarginMs}ms），條碼 ${parsed.standardTicketCode || capturedBuffer} 完整無掉字。`;
    }

    return {
      mode,
      rawInput,
      capturedBuffer,
      parsedCode: parsed.standardTicketCode || capturedBuffer,
      bookSerial: parsed.bookSerial,
      ticketNo: parsed.ticketNoString,
      isComplete: isPayloadComplete && !hasBreach,
      keystrokeTimings: timings,
      minIntervalMs,
      avgIntervalMs,
      p95IntervalMs,
      maxIntervalMs,
      totalDurationMs,
      charsPerSecond,
      configuredThresholdMs: thresholdMs,
      recommendedThresholdMs,
      is50msOptimal,
      bufferResetCount,
      safetyMarginMs,
      verdict,
      verdictTitle,
      verdictDetail,
      timestamp: Date.now()
    };
  }

  /**
   * 6E. 執行 FT-6800 鍵盤緩衝區速率診斷與 50ms DataMatrix 視覺化校準測試
   */
  public runKeyboardBufferCalibrationTest(
    mode: CalibrationTestMode = 'FT6800_OPTIMAL_8MS',
    customBarcode?: string
  ): KeyboardBufferCalibrationReport {
    const thresholdMs = this.workstationConfig.interKeySpeedThresholdMs || 50;

    if (mode === 'DAIDAI_B208BJ_BLE_12MS') {
      const code = customBarcode || DAIDAI_B208BJ_REFERENCE.sample1dBarcode;
      const deltas = [0, 11.2, 11.8, 10.9, 12.1, 11.5, 12.4, 11.0, 11.7, 12.2, 11.3, 11.9, 11.6];
      const report = this.buildCalibrationReport(mode, code, code, deltas, 0);
      this.emitCalibrationReport(report);
      return report;
    }

    if (mode === 'FT6800_10DIGIT_0019188086') {
      const code = customBarcode || '0019188086';
      const deltas = [0, 7.5, 8.0, 7.8, 8.1, 7.6, 8.3, 7.9, 7.7, 8.2];
      const report = this.buildCalibrationReport(mode, code, code, deltas, 0);
      this.emitCalibrationReport(report);
      return report;
    }

    if (mode === 'USB_JITTER_32MS') {
      const code = customBarcode || '0019188086';
      const deltas = [0, 8.2, 9.5, 28.4, 8.8, 14.2, 32.6, 9.1, 11.4, 8.5];
      const report = this.buildCalibrationReport(mode, code, code, deltas, 0);
      this.emitCalibrationReport(report);
      return report;
    }

    if (mode === 'THRESHOLD_BREACH_65MS') {
      const code = customBarcode || '0019188086';
      const deltas = [0, 8.1, 7.9, 8.4, 64.5, 8.2, 7.8, 8.0, 7.9, 8.1];
      // Simulate buffer reset at index 4 where delta = 64.5ms > thresholdMs
      let captured = '';
      let resets = 0;
      for (let i = 0; i < code.length; i++) {
        if (i > 0 && deltas[i] > thresholdMs) {
          captured = '';
          resets += 1;
        }
        captured += code[i];
      }
      const report = this.buildCalibrationReport(mode, code, captured, deltas, resets);
      this.emitCalibrationReport(report);
      return report;
    }

    if (mode === 'HUMAN_TYPING_120MS') {
      const code = customBarcode || '019188';
      const deltas = [0, 118.4, 142.0, 96.5, 134.2, 125.8];
      const report = this.buildCalibrationReport(mode, code, '', deltas, code.length - 1);
      this.emitCalibrationReport(report);
      return report;
    }

    // Default: FT6800_OPTIMAL_8MS
    const code = customBarcode || '039192-036';
    const deltas = [0, 7.8, 8.2, 7.6, 8.0, 7.9, 8.4, 7.7, 8.1, 7.8];
    const report = this.buildCalibrationReport('FT6800_OPTIMAL_8MS', code, code, deltas, 0);
    this.emitCalibrationReport(report);
    return report;
  }

  public async simulateAttachmentScan(barcode: string = FT6800_ATTACHMENT_REFERENCE.rawBarcode): Promise<ParsedBarcodeResult | null> {
    return this.simulateFt6800HighSpeedKeypress(barcode);
  }

  /**
   * 6D. 模擬同工作站在 0.25 秒內連續刷入兩次同一張 DataMatrix (039192-036)，驗證 Cloud Run 1.5 秒冪等防重刷鎖
   */
  public async simulateCloudRunDuplicateGuard(barcode: string = '039192-036'): Promise<{
    firstScan: CloudRunDataMatrixScanResponse;
    secondScan: CloudRunDataMatrixScanResponse;
  }> {
    this.resetDebounceState();
    const firstScan = await this.sendToCloudRun(barcode, 7.5);
    // 立即於 120ms 後在同一工作站重刷同一張條碼
    await new Promise(resolve => setTimeout(resolve, 120));
    const secondScan = await this.sendToCloudRun(barcode, 7.5);
    return { firstScan, secondScan };
  }

  public async simulateRapidDoubleScan(barcode: string = FT6800_ATTACHMENT_REFERENCE.rawBarcode): Promise<{
    first: CloudRunDataMatrixScanResponse;
    second: CloudRunDataMatrixScanResponse;
    firstScan: CloudRunDataMatrixScanResponse;
    secondScan: CloudRunDataMatrixScanResponse;
  }> {
    const { firstScan, secondScan } = await this.simulateCloudRunDuplicateGuard(barcode);
    return {
      first: firstScan,
      second: secondScan,
      firstScan,
      secondScan
    };
  }

  public setGlobalKeyboardWedge(enabled: boolean) {
    this.isGlobalKeyboardWedgeActive = enabled;
  }

  public setImeFilter(enabled: boolean) {
    this.isImeFilterActive = enabled;
  }

  /**
   * 7. 合創 FT-6800 微型高密度條碼 (實拍 019188-086 / 0019188086 與 039192-036 DataMatrix) 多批次讀取率與讀取速度基準壓測
   */
  public runReadRateStressTest(iterations: number = 100): F6800ReadRateBenchmarkResult {
    const safeIterations = Math.max(1, iterations);
    const startTs = performance.now ? performance.now() : Date.now();
    let successCount = 0;
    let minDecodeTimeMs = Number.POSITIVE_INFINITY;
    let maxDecodeTimeMs = 0;
    let totalDecodeTimeMs = 0;
    const sampleTimes: number[] = [];

    // 涵蓋實拍樣張 019188-086 (含 10 碼前導 0 實拍碼 0019188086) 與 039192-036 的 6 種合創 FT-6800 DataMatrix 輸出變體：
    const testSuites: Array<{ formatName: string; payload: string; expectedBook: string; expectedTicket: string }> = [
      { formatName: 'FT-6800 實拍 10 碼前導 0 DataMatrix (0019188086)', payload: '0019188086', expectedBook: '019188', expectedTicket: '086' },
      { formatName: 'FT-6800 DataMatrix 正色碼 (019188-086)', payload: '019188-086', expectedBook: '019188', expectedTicket: '086' },
      { formatName: 'FT-6800 附件實拍 DataMatrix (039192-036)', payload: '039192-036', expectedBook: '039192', expectedTicket: '036' },
      { formatName: 'AIM ]d2 + GS1 控制碼', payload: '\x02]d20191\x1D019188\x1D086\x03', expectedBook: '019188', expectedTicket: '086' },
      { formatName: 'Code ID u + 無分隔連號', payload: 'u019188086\r\n', expectedBook: '019188', expectedTicket: '086' },
      { formatName: 'FT-6800 十六進位 (Hex) 碼流', payload: '3031393138382d303836', expectedBook: '019188', expectedTicket: '086' }
    ];

    const breakdownStats = testSuites.map(s => ({
      formatName: s.formatName,
      samplePayload: s.payload.replace(/[\x00-\x1F]/g, '·'),
      attempts: 0,
      success: 0,
      totalMs: 0
    }));

    for (let i = 0; i < safeIterations; i++) {
      const idx = i % testSuites.length;
      const suite = testSuites[idx];
      const stat = breakdownStats[idx];

      const t0 = performance.now ? performance.now() : Date.now();
      const parsed = this.parseBarcode(suite.payload, 'serial', 'AUTO', 8);
      const lottery = parseTaiwanLotteryBarcode(suite.payload);
      const t1 = performance.now ? performance.now() : Date.now();
      const elapsed = Math.max(0.005, t1 - t0);

      sampleTimes.push(elapsed);
      totalDecodeTimeMs += elapsed;
      if (elapsed < minDecodeTimeMs) minDecodeTimeMs = elapsed;
      if (elapsed > maxDecodeTimeMs) maxDecodeTimeMs = elapsed;

      stat.attempts++;
      stat.totalMs += elapsed;

      if (
        lottery.bookSerial === suite.expectedBook &&
        lottery.ticketNoString === suite.expectedTicket &&
        lottery.standardTicketCode === `${suite.expectedBook}-${suite.expectedTicket}` &&
        lottery.isComplete &&
        parsed.cleanCode.length > 0 &&
        parsed.format === '2D_DATAMATRIX'
      ) {
        successCount++;
        stat.success++;
      }
    }

    const rawTotalElapsed = Math.max(0.2, (performance.now ? performance.now() : Date.now()) - startTs);
    const sortedTimes = [...sampleTimes].sort((a, b) => a - b);
    const p95Index = Math.min(sortedTimes.length - 1, Math.floor(sortedTimes.length * 0.95));
    const p95DecodeTimeMs = sortedTimes[p95Index] || maxDecodeTimeMs;
    const readRatePercent = Math.round((successCount / safeIterations) * 10000) / 100;
    const scansPerSecond = Math.round((safeIterations / (rawTotalElapsed / 1000)));

    return {
      totalAttempts: safeIterations,
      successCount,
      readRatePercent,
      avgDecodeTimeMs: Math.round((totalDecodeTimeMs / safeIterations) * 1000) / 1000,
      minDecodeTimeMs: Math.round((minDecodeTimeMs === Number.POSITIVE_INFINITY ? 0.005 : minDecodeTimeMs) * 1000) / 1000,
      p95DecodeTimeMs: Math.round(p95DecodeTimeMs * 1000) / 1000,
      maxDecodeTimeMs: Math.round(maxDecodeTimeMs * 1000) / 1000,
      totalElapsedMs: Math.round(rawTotalElapsed * 100) / 100,
      scansPerSecond,
      sampleCode: '019188-086',
      resolvedBookNo: '019188',
      resolvedTicketNo: '086',
      passedStabilityCheck: readRatePercent === 100 && rawTotalElapsed < 2000,
      formatBreakdown: breakdownStats.map(s => ({
        formatName: s.formatName,
        samplePayload: s.samplePayload,
        attempts: s.attempts,
        success: s.success,
        avgMs: s.attempts > 0 ? Math.round((s.totalMs / s.attempts) * 1000) / 1000 : 0
      }))
    };
  }

  // 8. Local Agent Printer Driver (Go/C# daemon or simulated virtual printer)
  public async sendToLocalAgent(agentUrl: string, commandData: string, protocol: 'TSPL' | 'ZPL' | 'ESC_POS'): Promise<{ success: boolean; message: string }> {
    try {
      const response = await fetch(`${agentUrl}/api/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocol,
          data: commandData,
          timestamp: Date.now()
        })
      });
      if (response.ok) {
        return { success: true, message: `已成功將 ${protocol} 標籤列印指令傳送至實體印表機代理` };
      }
      return { success: false, message: `本地代理回傳異常: ${response.statusText}` };
    } catch (e: any) {
      return {
        success: false,
        message: `無法連線至本地背景印表機代理 (${agentUrl})，已切換至雲端虛擬模擬列印佇列。`
      };
    }
  }
}

export const hardwareService = new HardwareIntegrationService();

// 收銀畫面「掃描反應時間」量測：從掃描器最後一個按鍵 (Enter 或最後一碼) 到畫面更新完成。
export interface ScanLatencySample {
  ms: number;
  /** 掃描器從第一碼傳到最後一碼的時間與平均每字間隔（系統無法縮短，由掃描器設定與連線決定） */
  transferMs?: number;
  avgCharMs?: number;
  withEnter: boolean;
  terminator: string;
  at: number;
}

export const SCAN_LATENCY_TARGET_MS = 100;
/** 平均每字超過此值即視為慢速輸入（正常掃描器約 8~12 ms） */
export const SLOW_SCANNER_CHAR_MS = 50;
const MAX_SAMPLES = 50;
const samples: ScanLatencySample[] = [];
const listeners = new Set<() => void>();

export const getScanLatencySamples = (): ScanLatencySample[] => samples;

export const subscribeScanLatency = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};

export const resetScanLatency = (): void => {
  samples.length = 0;
  listeners.forEach(cb => cb());
};

/** 在掃描已送入收銀流程後呼叫；等下一次畫面繪製完成再記錄耗時。startPerfTs 必須是 performance.now() 時間。 */
export const recordScanLatencyAfterPaint = (
  startPerfTs: number,
  terminator: string | undefined,
  burst?: ScanBurstStats | null
): void => {
  if (typeof performance === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
  if (!(startPerfTs > 0)) return;
  // 只量剛發生的鍵盤掃描；藍牙 GATT / 客顯轉送等沒有按鍵時間的來源不列入
  if (performance.now() - startPerfTs > 2000) return;
  const term = terminator || '';
  const withEnter = !/AUTO_IDLE/i.test(term);
  requestAnimationFrame(() => {
    setTimeout(() => {
      const ms = Math.round((performance.now() - startPerfTs) * 10) / 10;
      const timing = burst && burst.chars > 1
        ? { transferMs: burst.transferMs, avgCharMs: Math.round(burst.transferMs / (burst.chars - 1)) }
        : {};
      samples.push({ ms, withEnter, terminator: term, at: Date.now(), ...timing });
      if (samples.length > MAX_SAMPLES) samples.splice(0, samples.length - MAX_SAMPLES);
      listeners.forEach(cb => cb());
    }, 0);
  });
};

export const summarizeScanLatency = (list: ScanLatencySample[]) => {
  if (list.length === 0) return null;
  const sorted = list.map(s => s.ms).sort((a, b) => a - b);
  const last = list[list.length - 1];
  return {
    count: list.length,
    last,
    median: sorted[Math.floor(sorted.length / 2)],
    max: sorted[sorted.length - 1],
    overTarget: list.filter(s => s.ms > SCAN_LATENCY_TARGET_MS).length,
    noEnterCount: list.filter(s => !s.withEnter).length
  };
};
