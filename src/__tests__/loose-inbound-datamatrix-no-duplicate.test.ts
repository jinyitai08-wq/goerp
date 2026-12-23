import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

if (typeof globalThis.localStorage === 'undefined' || !globalThis.localStorage.getItem) {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    }
  } as Storage;
}

if (typeof globalThis.sessionStorage === 'undefined' || !globalThis.sessionStorage.getItem) {
  const sStore = new Map<string, string>();
  globalThis.sessionStorage = {
    getItem: (key: string) => sStore.get(key) ?? null,
    setItem: (key: string, value: string) => sStore.set(key, String(value)),
    removeItem: (key: string) => sStore.delete(key),
    clear: () => sStore.clear(),
    key: (index: number) => Array.from(sStore.keys())[index] ?? null,
    get length() {
      return sStore.size;
    }
  } as Storage;
}

import { hardwareService, ParsedBarcodeResult } from '../utils/webSerial';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';
import { buildProductBarcodeCache, lookupProductInBarcodeCache, nowHighResMs } from '../utils/barcodeIndex';
import { INITIAL_SCRATCH_PRODUCTS } from '../utils/scratchData';

describe('單張入庫 2D DataMatrix 防重複觸發/防假序號，並維持收銀結帳極速反應', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    hardwareService.resetDebounceState();
  });

  it('1. 連刷兩張實拍 10 碼 2D DataMatrix (0069277034、0069279046) 只應觸發剛好 2 筆，絕不產生第 3 筆或重刷', () => {
    const received: ParsedBarcodeResult[] = [];
    const unsubscribe = hardwareService.onScan((res) => {
      received.push(res);
    });

    try {
      const t0 = nowHighResMs();
      const first = hardwareService.emitScan('0069277034', 'keyboard_wedge', 'CR/Enter', 8);
      const second = hardwareService.emitScan('0069279046', 'keyboard_wedge', 'CR/Enter', 8);
      // 同一張票券 1.5 秒內重複掃到（或標準格式 069279-046 對應同一張）應立即被冪等鎖擋下
      const dupRaw = hardwareService.emitScan('0069279046', 'keyboard_wedge', 'CR/Enter', 8);
      const dupCanonical = hardwareService.emitScan('069279-046', 'keyboard_wedge', 'CR/Enter', 8);
      const elapsedMs = nowHighResMs() - t0;

      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(dupRaw).toBeNull();
      expect(dupCanonical).toBeNull();
      expect(received).toHaveLength(2);
      expect(received[0].cleanCode).toBe('0069277034');
      expect(received[1].cleanCode).toBe('0069279046');

      const p1 = parseTaiwanLotteryBarcode(received[0].cleanCode);
      const p2 = parseTaiwanLotteryBarcode(received[1].cleanCode);
      expect(p1.standardTicketCode).toBe('069277-034');
      expect(p2.standardTicketCode).toBe('069279-046');
      expect(p1.ticketNoString).toBe('034');
      expect(p2.ticketNoString).toBe('046');
      // 必須維持極速（遠低於 300ms 目標）
      expect(elapsedMs).toBeLessThan(200);
    } finally {
      unsubscribe();
    }
  });

  it('2. 檢查 LooseInboundModal / BatchInboundModal / PurchaseOrdersView 均已加上 isScannerEnter 防重觸發，且不再於空白輸入時偽造假序號', () => {
    const looseSrc = fs.readFileSync(path.resolve('src/components/LooseInboundModal.tsx'), 'utf8');
    const batchSrc = fs.readFileSync(path.resolve('src/components/BatchInboundModal.tsx'), 'utf8');
    const poSrc = fs.readFileSync(path.resolve('src/components/PurchaseOrdersView.tsx'), 'utf8');

    // 三處進貨掃描輸入框皆須具備 isScannerEnter 護欄（與 POS 收銀台一致）
    expect(looseSrc).toContain('isScannerEnter(e)');
    expect(batchSrc).toContain('isScannerEnter(e)');
    expect(poSrc).toContain('isScannerEnter(e)');

    // 單張入庫工作台絕不可在空白 rawInput 時自動拼出 `${explicitProd?.barcodePrefix ...}-${(scannedList.length + 1)...}` 假序號
    expect(looseSrc).not.toContain('scannedList.length + 1');
    expect(looseSrc).toContain('scannedListRef.current');
    expect(looseSrc).toContain('canonicalIncoming');
  });

  it('3. 收銀結帳速度無回歸：連續 5 張不同 2D DataMatrix 掃描 + O(1) 主檔查表總耗時 < 25ms', () => {
    const product5167 = {
      ...INITIAL_SCRATCH_PRODUCTS[0],
      id: 'prod-5167-test',
      gameNo: '5167',
      name: '10來添金',
      denomination: 500 as const,
      ticketsPerBook: 50,
      bookPrice: 25000,
      costPerBook: 22500,
      barcode: '069279-001',
      barcodePrefix: '069279',
      activeBookInventory: {
        BRANCH_C: [
          {
            bookSerial: '069279',
            startTicket: '069279-001',
            endTicket: '069279-050',
            ticketBarcodes: ['069279-046', '0069279046', '069279-047', '0069279047', '069279-048', '0069279048', '069279-049', '0069279049', '069279-050', '0069279050'],
            ticketCount: 50,
            scannedAt: '2026-12-09 18:00:00',
            scannedBy: '彰化店銷售 (ma-ch)'
          }
        ]
      }
    };
    const cache = buildProductBarcodeCache([...INITIAL_SCRATCH_PRODUCTS, product5167]);
    const codes = ['0069279046', '0069279047', '0069279048', '0069279049', '0069279050'];
    const scanned: string[] = [];
    const unsubscribe = hardwareService.onScan((res) => {
      const hit = lookupProductInBarcodeCache(cache, res.cleanCode, 'single_ticket', 'BRANCH_C');
      if (hit.matched && hit.product?.gameNo === '5167') {
        scanned.push(res.cleanCode);
      }
    });

    try {
      const start = nowHighResMs();
      for (const code of codes) {
        hardwareService.emitScan(code, 'keyboard_wedge', 'CR/Enter', 8);
      }
      const elapsedMs = nowHighResMs() - start;

      expect(scanned).toEqual(codes);
      expect(elapsedMs).toBeLessThan(25);
    } finally {
      unsubscribe();
    }
  });
});
