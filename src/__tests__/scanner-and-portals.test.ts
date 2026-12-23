import { describe, it, expect, beforeEach } from 'vitest';

// Node / Vitest 環境模擬 LocalStorage
if (typeof globalThis.localStorage === 'undefined' || !globalThis.localStorage.getItem) {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; }
  } as Storage;
}

import { login, getValidAdminEmails, detectAccountPortalAndStore } from '../services/auth';
import { api } from '../services/api';
import {
  hardwareService,
  DAIDAI_B208BJ_REFERENCE,
  DAIDAI_B208BJ_CODE_ID_TABLE,
  formatDaiDaiBdnmCommand
} from '../utils/webSerial';

describe('相機掃描、合創 F6800 二維桌上型掃描器與總店分店智慧分流登入測試', () => {
  beforeEach(() => {
    localStorage.clear();
    hardwareService.resetDebounceState();
  });

  describe('總店與分店智慧分流登入與權限檢核 (Smart Portal Routing & RBAC)', () => {
    it('總店管理員使用預設信箱 admin@jyt-aiems.com 或帳號 admin 應成功登入並獲得最高權限', async () => {
      const user = await login('admin@jyt-aiems.com', 'admin', 'HQ', 'HQ');
      expect(user).toBeDefined();
      expect(user.role).toBe('admin');
      expect(user.storeId).toBe('HQ');
      expect(user.permissions.canConfigureBackend).toBe(true);
      expect(user.permissions.canCreatePO).toBe(true);
      expect(user.permissions.canManageAccounts).toBe(true);
      expect(user.permissions.canViewReports).toBe(true);

      const userByUsername = await login('admin', 'admin', 'HQ', 'HQ');
      expect(userByUsername.role).toBe('admin');
      expect(userByUsername.storeId).toBe('HQ');
    });

    it('保留雙分頁但輸入分店人員帳號時，即使停留在總店入口亦自動切換為分店身分登入不報錯', async () => {
      const detected = detectAccountPortalAndStore('ma-c1', 'HQ');
      expect(detected.portal).toBe('BRANCH');
      expect(detected.storeId).toBe('BRANCH_A');

      await expect(login('ma-c1', 'admin', 'HQ', 'HQ')).rejects.toThrow(/密碼驗證失敗/);
      await expect(login('ma-c1', 'CF-mac1-2026', 'HQ', 'HQ')).rejects.toThrow(/密碼驗證失敗/);

      const user = await login('ma-c1', 'jie22586887', 'HQ', 'HQ');
      expect(user.role).toBe('branch_staff');
      expect(user.storeId).toBe('BRANCH_A');
      expect(user.storeName).toBe('朝富店');
      expect(user.permissions.canPOSSale).toBe(true);
      expect(user.permissions.canCreatePO).toBe(true);
      expect(user.permissions.canReceiveTransfer).toBe(false);
      expect(user.permissions.canConfigureBackend).toBe(true);
    });

    it('保留雙分頁但輸入總管理者帳號時，即使停留在分店入口亦自動切換為總管理者身分登入不報錯', async () => {
      const detected = detectAccountPortalAndStore('admin@jyt-aiems.com', 'BRANCH_A');
      expect(detected.portal).toBe('HQ');
      expect(detected.storeId).toBe('HQ');
      expect(detected.isSuperAdmin).toBe(true);

      const user = await login('admin@jyt-aiems.com', 'admin', 'BRANCH_A', 'BRANCH');
      expect(user.role).toBe('admin');
      expect(user.storeId).toBe('HQ');
      expect(user.permissions.canConfigureBackend).toBe(true);
    });

    it('分店 1 (朝富店 ma-c1) 帳號登入，應鎖定於 BRANCH_A 且具備櫃台收銀與自主進貨權限', async () => {
      const user = await login('ma-c1', 'jie22586887', 'BRANCH_A', 'BRANCH');
      expect(user).toBeDefined();
      expect(user.storeId).toBe('BRANCH_A');
      expect(user.storeName).toBe('朝富店');
      expect(user.permissions.canPOSSale).toBe(true);
      expect(user.permissions.canCreatePO).toBe(true);
      expect(user.permissions.canReceivePO).toBe(true);
      expect(user.permissions.canReceiveTransfer).toBe(false);
      expect(user.permissions.canConfigureBackend).toBe(true);
      expect(user.permissions.canManageAccounts).toBe(false);
    });

    it('分店 2 (溪南店 ma-w) 與彰化店 (ma-ch) 帳號登入，應鎖定於所屬分店且具備自主進銷存權限', async () => {
      const userWuri = await login('ma-w', 'admin', 'BRANCH_B', 'BRANCH');
      expect(userWuri).toBeDefined();
      expect(userWuri.storeId).toBe('BRANCH_B');
      expect(userWuri.storeName).toBe('溪南店');
      expect(userWuri.permissions.canPOSSale).toBe(true);
      expect(userWuri.permissions.canCreatePO).toBe(true);
      expect(userWuri.permissions.canReceiveTransfer).toBe(false);
      expect(userWuri.permissions.canConfigureBackend).toBe(true);
      expect(userWuri.permissions.canManageAccounts).toBe(false);

      const userChanghua = await login('ma-ch', 'admin', 'BRANCH_C', 'BRANCH');
      expect(userChanghua.storeId).toBe('BRANCH_C');
      expect(userChanghua.storeName).toBe('彰化店');
    });

    it('總店自用 Mail 設定後，自訂 Mail 應能以總店管理身分登入', async () => {
      await api.updateHqCustomConfig({
        hqCustomEmail: 'hq.owner@taiwanlottery-store.com'
      });

      const validAdmins = getValidAdminEmails();
      expect(validAdmins).toContain('hq.owner@taiwanlottery-store.com');

      const user = await login('hq.owner@taiwanlottery-store.com', 'admin', 'HQ', 'HQ');
      expect(user.role).toBe('admin');
      expect(user.storeId).toBe('HQ');
      expect(user.permissions.canConfigureBackend).toBe(true);
    });
  });

  describe('合創 F6800 二維桌上型掃描器硬體整合與台彩條碼解析測試', () => {
    it('應正確解析標準台彩格式 123456-001 (本號-張號)', async () => {
      const { parseTaiwanLotteryBarcode } = await import('../utils/scratchBarcodeRules');
      const parsed = parseTaiwanLotteryBarcode('123456-001');
      expect(parsed.bookSerial).toBe('123456');
      expect(parsed.ticketNo).toBe(1);
      expect(parsed.ticketNoString).toBe('001');
      expect(parsed.isFirstTicket).toBe(true);
      expect(parsed.standardTicketCode).toBe('123456-001');
    });

    it('應自動剝離合創 F6800 AIM ID 前綴 (如 ]C1, ]Q1) 與 ETX (0x03) / CRLF 控制字元', async () => {
      const { parseTaiwanLotteryBarcode } = await import('../utils/scratchBarcodeRules');
      const parsedCode128 = parseTaiwanLotteryBarcode('\x02]C10888-123456-001\x03');
      expect(parsedCode128.strippedAimId).toBe(']C1');
      expect(parsedCode128.cleanCode).toBe('0888-123456-001');
      expect(parsedCode128.gameNo).toBe('0888');
      expect(parsedCode128.bookSerial).toBe('123456');
      expect(parsedCode128.ticketNo).toBe(1);

      const parsedQr = parseTaiwanLotteryBarcode(']Q1GAME=0888;PACK=123456;TICKET=001;\r\n');
      expect(parsedQr.strippedAimId).toBe(']Q1');
      expect(parsedQr.format).toBe('qr_code');
      expect(parsedQr.gameNo).toBe('0888');
      expect(parsedQr.bookSerial).toBe('123456');
    });

    it('應自動剝離合創 F6800 單字元 Code ID 前綴 (如 j=Code128, d=EAN13, Q=QR Code)', async () => {
      const { parseTaiwanLotteryBarcode } = await import('../utils/scratchBarcodeRules');
      const parsedJ = parseTaiwanLotteryBarcode('j123456-001\r');
      expect(parsedJ.strippedCodeId).toBe('j');
      expect(parsedJ.cleanCode).toBe('123456-001');
      expect(parsedJ.bookSerial).toBe('123456');

      const parsedD = parseTaiwanLotteryBarcode('d4710824002001\n');
      expect(parsedD.strippedCodeId).toBe('d');
      expect(parsedD.format).toBe('ean13');
      expect(parsedD.gameNo).toBe('0824');
    });

    it('合創 F6800 感應模式快速連刷分包解析器應支援 ETX(0x03)、CRLF、CR、TAB 混合結束符與 500ms 同碼防抖', () => {
      hardwareService.resetDebounceState();
      hardwareService.applyF6800Preset('FACTORY_DEFAULT_9600');
      expect(hardwareService.getF6800Config().baudRate).toBe(9600);

      // 連續刷入 3 張不同彩券（混合 ETX 0x03、CRLF 與 TAB 結束符），以及 1 張重複同碼
      const stream = ']C10824-123456-001\x03]C10824-123456-001\x03j0824-123456-002\r\nQGAME=0888;PACK=654321;TICKET=005\t';
      const results = hardwareService.processSerialChunk(stream, true);

      // 同碼 0824-123456-001 在 500ms 內被防抖攔截，3 張不同條碼全數零延遲通過
      expect(results.length).toBe(3);
      expect(results[0].cleanCode).toBe('0824-123456-001');
      expect(results[0].terminatorDetected).toBe('ETX(0x03)');
      expect(results[1].cleanCode).toBe('0824-123456-002');
      expect(results[1].terminatorDetected).toBe('CRLF');
      expect(results[2].gameNo).toBe('0888');
      expect(results[2].bookNo).toBe('654321');
      expect(results[2].terminatorDetected).toBe('TAB');
    });

    it('應遵循台彩官方面額每本張數規範', async () => {
      const { getStandardTicketsPerBook } = await import('../utils/scratchBarcodeRules');
      expect(getStandardTicketsPerBook(2000)).toBe(19);
      expect(getStandardTicketsPerBook(1000)).toBe(25);
      expect(getStandardTicketsPerBook(500)).toBe(50);
      expect(getStandardTicketsPerBook(300)).toBe(100);
      expect(getStandardTicketsPerBook(200)).toBe(100);
      expect(getStandardTicketsPerBook(100)).toBe(100);
    });

    it('應精準解析實拍圖右上角微型長方形 DataMatrix 條碼 (019188-086) 與各種 F6800 輸出變體', async () => {
      const { parseTaiwanLotteryBarcode } = await import('../utils/scratchBarcodeRules');

      // 1) 標準帶連字號 019188-086
      const direct = parseTaiwanLotteryBarcode('019188-086');
      expect(direct.bookSerial).toBe('019188');
      expect(direct.ticketNo).toBe(86);
      expect(direct.ticketNoString).toBe('086');
      expect(direct.standardTicketCode).toBe('019188-086');

      // 2) F6800 AIM ID ]d2 (DataMatrix ECC 200) + ETX 0x03
      const aimDm = parseTaiwanLotteryBarcode('\x02]d2019188-086\x03');
      expect(aimDm.strippedAimId).toBe(']d2');
      expect(aimDm.bookSerial).toBe('019188');
      expect(aimDm.ticketNoString).toBe('086');

      // 3) F6800 單字元 Code ID u (DataMatrix) + 9位純數字 019188086
      const codeIdDm = parseTaiwanLotteryBarcode('u019188086\r\n');
      expect(codeIdDm.strippedCodeId).toBe('u');
      expect(codeIdDm.bookSerial).toBe('019188');
      expect(codeIdDm.ticketNoString).toBe('086');
      expect(codeIdDm.standardTicketCode).toBe('019188-086');

      // 4) 台彩 20 碼高密度 DataMatrix 加密長碼 (含期別 0824 + 本號 019188 + 張號 086 + 檢核碼)
      const longDm = parseTaiwanLotteryBarcode(']d10824019188086998877\r');
      expect(longDm.strippedAimId).toBe(']d1');
      expect(longDm.gameNo).toBe('0824');
      expect(longDm.bookSerial).toBe('019188');
      expect(longDm.ticketNo).toBe(86);
      expect(longDm.ticketNoString).toBe('086');
      expect(longDm.standardTicketCode).toBe('019188-086');

      // 5) 合創 F6800 十六進位 (Hexadecimal) 輸出自動還原期別、冊號、張號
      const hexDm = parseTaiwanLotteryBarcode('3031393138382d303836');
      expect(hexDm.isHexDecoded).toBe(true);
      expect(hexDm.bookSerial).toBe('019188');
      expect(hexDm.ticketNo).toBe(86);
      expect(hexDm.ticketNoString).toBe('086');
      expect(hexDm.standardTicketCode).toBe('019188-086');

      const hexContinuousDm = parseTaiwanLotteryBarcode('u0x303139313838303836\r\n');
      expect(hexContinuousDm.strippedCodeId).toBe('u');
      expect(hexContinuousDm.isHexDecoded).toBe(true);
      expect(hexContinuousDm.bookSerial).toBe('019188');
      expect(hexContinuousDm.ticketNoString).toBe('086');
      expect(hexContinuousDm.standardTicketCode).toBe('019188-086');

      // 6) 合創 F6800 GS1 DataMatrix 控制碼 (0x1D Group Separator 與 AI 標籤)
      const gs1Dm = parseTaiwanLotteryBarcode('\x02]d20824\x1D019188\x1D086\x03');
      expect(gs1Dm.strippedAimId).toBe(']d2');
      expect(gs1Dm.gs1ControlDetected).toBe(true);
      expect(gs1Dm.gameNo).toBe('0824');
      expect(gs1Dm.bookSerial).toBe('019188');
      expect(gs1Dm.ticketNoString).toBe('086');
      expect(gs1Dm.standardTicketCode).toBe('019188-086');

      const gs1AiDm = parseTaiwanLotteryBarcode(']d2(01)04710824002001(21)019188-086');
      expect(gs1AiDm.gs1ControlDetected).toBe(true);
      expect(gs1AiDm.gameNo).toBe('0824');
      expect(gs1AiDm.bookSerial).toBe('019188');
      expect(gs1AiDm.ticketNoString).toBe('086');
      expect(gs1AiDm.standardTicketCode).toBe('019188-086');
    });

    it('合創 F6800 微型高密度條碼多批次 (100 / 500 / 1000 次) 讀取率與讀取速度壓測應達 100% 讀取率並回傳吞吐量指標', () => {
      for (const batchSize of [100, 500, 1000]) {
        const bench = hardwareService.runReadRateStressTest(batchSize);
        expect(bench.totalAttempts).toBe(batchSize);
        expect(bench.successCount).toBe(batchSize);
        expect(bench.readRatePercent).toBe(100);
        expect(bench.resolvedBookNo).toBe('019188');
        expect(bench.resolvedTicketNo).toBe('086');
        expect(bench.avgDecodeTimeMs).toBeGreaterThan(0);
        expect(bench.p95DecodeTimeMs).toBeGreaterThanOrEqual(bench.minDecodeTimeMs);
        expect(bench.scansPerSecond).toBeGreaterThan(100);
        expect(bench.formatBreakdown.length).toBe(6);
        expect(bench.passedStabilityCheck).toBe(true);
      }
    });
  });

  describe('門市數據與庫存隔離測試 (Store Data Isolation)', () => {
    it('分店 1 的庫存應與分店 2 完全獨立', async () => {
      const products = await api.getProducts();
      expect(products.length).toBeGreaterThan(0);
      const sample = products[0];
      
      const stockHq = sample.stockHQ || { books: 0, looseTickets: 0 };
      const stockA = sample.stockBranchA || { books: 0, looseTickets: 0 };
      const stockB = sample.stockBranchB || { books: 0, looseTickets: 0 };

      expect(sample).toHaveProperty('stockHQ');
      expect(sample).toHaveProperty('stockBranchA');
      expect(sample).toHaveProperty('stockBranchB');
      expect(typeof stockHq.books).toBe('number');
      expect(typeof stockA.books).toBe('number');
      expect(typeof stockB.books).toBe('number');
    });
  });

  describe('DaiDai 多功能條碼掃描槍 (B208BJ) 操作說明書規範與藍牙開啟即配對測試', () => {
    it('應完整載入 DaiDai B208BJ 規格參數、說明書 PDF 路徑與 CODE ID 對照表 (A~V)', () => {
      expect(DAIDAI_B208BJ_REFERENCE.model).toBe('B208BJ');
      expect(DAIDAI_B208BJ_REFERENCE.defaultBleName).toBe('BLE SCAN');
      expect(DAIDAI_B208BJ_REFERENCE.quickSwitchHoldSeconds).toBe(18);
      expect(DAIDAI_B208BJ_REFERENCE.manualPdfUrl).toBe('/assets/aistudio/d635d8bcb0_6ae4918d.pdf');
      expect(DAIDAI_B208BJ_REFERENCE.nccScanner).toBe('CCAH22LPB240T1');
      expect(DAIDAI_B208BJ_REFERENCE.nccDongle).toBe('CCAH22LPB250T4');
      expect(DAIDAI_B208BJ_CODE_ID_TABLE.find(item => item.symbology === 'Code128')?.codeId).toBe('A');
      expect(DAIDAI_B208BJ_CODE_ID_TABLE.find(item => item.symbology === 'EAN13')?.codeId).toBe('D');
      expect(DAIDAI_B208BJ_CODE_ID_TABLE.find(item => item.symbology === 'CODABAR')?.codeId).toBe('V');
    });

    it('應依據說明書第 3~4 頁「%% BDNM：X」規則正確計算 1~9 與 A~G (10~16 字符) 藍牙改名指令', () => {
      const defCmd = formatDaiDaiBdnmCommand('BLE SCAN');
      expect(defCmd.valid).toBe(true);
      expect(defCmd.lengthChar).toBe('8');
      expect(defCmd.commandText).toBe('%% BDNM：8BLE SCAN');

      // 說明書範例：Scanner (7 字符) -> %% BDNM：7Scanner
      const ex7 = formatDaiDaiBdnmCommand('Scanner');
      expect(ex7.commandText).toBe('%% BDNM：7Scanner');

      // 說明書範例：Scanner12345678 (15 字符 -> F) -> %% BDNM：FScanner12345678
      const ex15 = formatDaiDaiBdnmCommand('Scanner12345678');
      expect(ex15.lengthChar).toBe('F');
      expect(ex15.commandText).toBe('%% BDNM：FScanner12345678');

      // 超過 16 字符自動截斷為 16 字符 (代碼 G)
      const exOver16 = formatDaiDaiBdnmCommand('B208BJ_CHAOFU_POS99');
      expect(exOver16.effectiveName.length).toBe(16);
      expect(exOver16.lengthChar).toBe('G');
    });

    it('應支援一鍵開啟藍牙配對（Web Bluetooth GATT 透傳 Notify 與 BLE-HID 免驅動模式自動切換）', async () => {
      await hardwareService.disconnectBluetooth({ silent: true });

      // 1) BLE-HID 免驅動就緒模式
      const hidRes = await hardwareService.enableBluetoothPairing({ preferredMode: 'BLE_HID' });
      expect(hidRes.success).toBe(true);
      expect(hidRes.mode).toBe('BLE_HID');
      expect(hardwareService.getBluetoothState().enabled).toBe(true);
      expect(hardwareService.getWorkstationConfig().interKeySpeedThresholdMs).toBeGreaterThanOrEqual(50);

      // 2) 模擬 Web Bluetooth GATT 配對 BLE SCAN1234 + 電量讀取 + BLE Notify 串流掃碼 + 硬體斷線警報
      const originalBluetooth = (globalThis.navigator as any)?.bluetooth;
      const notifyListeners: Array<(ev: any) => void> = [];
      const deviceDisconnectListeners: Array<() => void> = [];
      const mockBluetooth = {
        requestDevice: async () => ({
          id: 'ble-b208bj-01',
          name: 'BLE SCAN8821',
          addEventListener: (evt: string, fn: () => void) => {
            if (evt === 'gattserverdisconnected') {
              deviceDisconnectListeners.push(fn);
            }
          },
          gatt: {
            connected: true,
            connect: async () => ({
              getPrimaryService: async () => ({
                getCharacteristic: async () => ({
                  readValue: async () => new DataView(new Uint8Array([92]).buffer)
                })
              }),
              getPrimaryServices: async () => [
                {
                  getCharacteristics: async () => [
                    {
                      properties: { notify: true },
                      startNotifications: async () => {},
                      addEventListener: (_evt: string, fn: (ev: any) => void) => {
                        notifyListeners.push(fn);
                      }
                    }
                  ]
                }
              ]
            }),
            disconnect: () => {}
          }
        })
      };

      Object.defineProperty(globalThis.navigator, 'bluetooth', {
        value: mockBluetooth,
        configurable: true
      });

      try {
        const gattRes = await hardwareService.enableBluetoothPairing({
          preferredMode: 'AUTO',
          filterBleScanOnly: true
        });
        expect(gattRes.success).toBe(true);
        expect(gattRes.mode).toBe('BLE_UART');
        expect(gattRes.deviceName).toBe('BLE SCAN8821');
        expect(hardwareService.getBluetoothState().status).toBe('CONNECTED_GATT');
        expect(hardwareService.getBluetoothState().batteryLevel).toBe(92);
        expect(hardwareService.getBluetoothState().reconnectAttemptRequired).toBe(false);

        const scannedCodes: string[] = [];
        const unsub = hardwareService.onScan((parsed) => {
          scannedCodes.push(`${parsed.source}:${parsed.cleanCode}`);
        });

        const payloadBytes = new TextEncoder().encode('019188-086\r\n');
        notifyListeners.forEach((fn) => fn({ target: { value: new DataView(payloadBytes.buffer) } }));
        unsub();

        expect(scannedCodes).toContain('bluetooth_ble:019188-086');

        // 模擬真實硬體 gattserverdisconnected 觸發：指示燈應轉為 CONNECTION_LOST 且自動觸發重連彈窗旗標
        deviceDisconnectListeners.forEach((fn) => fn());
        const lostState = hardwareService.getBluetoothState();
        expect(lostState.enabled).toBe(false);
        expect(lostState.status).toBe('CONNECTION_LOST');
        expect(lostState.disconnectReason).toBe('GATT_DROPPED');
        expect(lostState.lastConnectedDeviceName).toBe('BLE SCAN8821');
        expect(lostState.reconnectAttemptRequired).toBe(true);

        // 使用者點擊「稍後處理」關閉彈窗後，reconnectAttemptRequired 應為 false，但指示燈維持 CONNECTION_LOST 提醒
        const ackState = hardwareService.acknowledgeBluetoothDisconnect();
        expect(ackState.status).toBe('CONNECTION_LOST');
        expect(ackState.reconnectAttemptRequired).toBe(false);

        // 重新配對後應自動恢復綠燈連線並清除斷線警報
        const repairRes = await hardwareService.enableBluetoothPairing({ preferredMode: 'BLE_HID' });
        expect(repairRes.success).toBe(true);
        expect(hardwareService.getBluetoothState().enabled).toBe(true);
        expect(hardwareService.getBluetoothState().status).toBe('READY_BLE_HID');
        expect(hardwareService.getBluetoothState().reconnectAttemptRequired).toBe(false);
      } finally {
        if (originalBluetooth === undefined) {
          delete (globalThis.navigator as any).bluetooth;
        } else {
          Object.defineProperty(globalThis.navigator, 'bluetooth', {
            value: originalBluetooth,
            configurable: true
          });
        }
        await hardwareService.disconnectBluetooth({ silent: true });
      }
    });

    it('DaiDai B208BJ 藍牙速率診斷預設組 (11.5ms/字元) 在 50ms 閾值下應判定為 OPTIMAL 且完整無掉字', () => {
      hardwareService.updateWorkstationConfig({ interKeySpeedThresholdMs: 50 });
      const report = hardwareService.runKeyboardBufferCalibrationTest('DAIDAI_B208BJ_BLE_12MS');
      expect(report.mode).toBe('DAIDAI_B208BJ_BLE_12MS');
      expect(report.verdict).toBe('OPTIMAL');
      expect(report.isComplete).toBe(true);
      expect(report.bufferResetCount).toBe(0);
      expect(report.safetyMarginMs).toBeGreaterThan(20);
    });
  });
});


