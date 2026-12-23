import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createExpressApp, compactInventoryContextForAi } from '../../server';
import { createSharedCloudStore } from '../server/sharedCloudStore';
import { api, STORAGE_KEYS } from '../services/api';
import { setForceBackendApiForTest, resetAtomicSyncStateForTest } from '../services/cloudSync';
import { hardwareService } from '../utils/webSerial';
import {
  INBOUND_AUTO_BATCH_THRESHOLD,
  loadPersistedStagedInbound,
  savePersistedStagedInbound,
  clearPersistedStagedInbound,
  generateIdempotencyUuid,
  getPerfMetricsSnapshot,
  clearPerfMetricsSnapshot,
  withPerfTimer
} from '../utils/perfDiagnostics';
import { INITIAL_SCRATCH_PRODUCTS } from '../utils/scratchData';
import type { ScratchProduct } from '../types';

function createMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    }
  };
}

describe('Cloud Run 全面效能重構驗收：串流輸出、Local-First 0-API 掃碼、批次入庫與單一原子交易結帳', () => {
  let tmpDir: string;
  let server: http.Server | null = null;
  let baseUrl = '';
  const origFetch = globalThis.fetch;
  const savedKService = process.env.K_SERVICE;

  beforeEach(() => {
    delete process.env.K_SERVICE;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-cloudrun-perf-'));
    const memLs = createMemoryLocalStorage();
    vi.stubGlobal('localStorage', memLs);
    clearPerfMetricsSnapshot();
    resetAtomicSyncStateForTest();
    setForceBackendApiForTest(null);
  });

  afterEach(async () => {
    if (savedKService !== undefined) {
      process.env.K_SERVICE = savedKService;
    } else {
      delete process.env.K_SERVICE;
    }
    setForceBackendApiForTest(null);
    globalThis.fetch = origFetch;
    vi.unstubAllGlobals();
    if (server) {
      await new Promise<void>(resolve => server!.close(() => resolve()));
      server = null;
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  it('1. AI 串流重構與模型/Prompt 精簡：全面改用 generateContentStream + gemini-2.5-flash + X-Accel-Buffering: no + 前端 ReadableStream 逐段渲染', async () => {
    // (A) 靜態檢查：確認專案中所有阻塞式 generateContent( 均已改為 generateContentStream(，且串流顯示區塊已用 React.memo 隔離
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const advisorSrc = fs.readFileSync(path.resolve('src/components/AiAdvisorView.tsx'), 'utf8');

    expect(serverSrc).not.toMatch(/\.generateContent\s*\(/);
    expect(serverSrc).toContain('generateContentStream');
    expect(serverSrc).toContain("'gemini-2.5-flash'");
    expect(serverSrc).toContain("'X-Accel-Buffering', 'no'");
    expect(serverSrc).toContain("'Cache-Control', 'no-cache");
    expect(advisorSrc).toContain('React.memo');
    expect(advisorSrc).toContain('思考中 / 生成中');

    // (B) Prompt 精簡與截斷測試：超長票號陣列與歷史資料必須被剔除並限制於 3000 字元內
    const bloatedContext = {
      products: Array.from({ length: 80 }, (_, idx) => ({
        ...INITIAL_SCRATCH_PRODUCTS[0],
        id: `p-${idx}`,
        gameNo: String(5100 + idx),
        activeBookInventory: {
          HQ: Array.from({ length: 50 }, (__, bIdx) => ({
            bookSerial: `05100${bIdx}`,
            ticketBarcodes: Array.from({ length: 100 }, (___, tIdx) => `05100${bIdx}-${String(tIdx + 1).padStart(3, '0')}`)
          }))
        }
      })),
      soldTickets: Array.from({ length: 500 }, (_, idx) => ({ ticketCode: `051001-${idx}` }))
    };
    const compacted = compactInventoryContextForAi(bloatedContext, 3000);
    expect(compacted.length).toBeLessThanOrEqual(3000);
    expect(compacted).not.toContain('ticketBarcodes');
    expect(compacted).not.toContain('soldTickets');

    // (C) 真實 HTTP 串流端到端測試：後端 res.write 逐段輸出 -> 前端 ReadableStream + TextDecoder({ stream: true }) 逐段接收
    let capturedModel = '';
    let capturedPrompt = '';
    const streamChunks = ['【第一段：缺貨預警】\n', '朝富店 $2000 面額低於安全水位。\n', '【第二段：調撥建議】建議由總店調撥 5 本。'];

    const store = createSharedCloudStore({
      disableFirestore: true,
      dbFilePath: path.join(tmpDir, 'ai_stream_db.json')
    });
    const app = createExpressApp(store, {
      requireAuth: false,
      geminiClient: {
        models: {
          async generateContentStream(params: { model: string; contents: string }) {
            capturedModel = params.model;
            capturedPrompt = params.contents;
            return (async function* () {
              for (const piece of streamChunks) {
                await new Promise(r => setTimeout(r, 10));
                yield { text: piece };
              }
            })();
          }
        }
      }
    });

    server = app.listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // 直接檢查 HTTP 標頭包含 X-Accel-Buffering: no 與 Cache-Control: no-cache
    const rawHeaderRes = await origFetch(`${baseUrl}/api/ai/advise/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '請分析補貨建議', inventoryContext: bloatedContext })
    });
    expect(rawHeaderRes.status).toBe(200);
    expect(rawHeaderRes.headers.get('x-accel-buffering')).toBe('no');
    expect(rawHeaderRes.headers.get('cache-control')).toContain('no-cache');
    await rawHeaderRes.text();

    // 將相對路徑 /api/* 導向測試伺服器，驗證前端 api.streamAiAdvice 逐段回呼與首字事件
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const fullUrl = urlStr.startsWith('/') ? `${baseUrl}${urlStr}` : urlStr;
      return origFetch(fullUrl, init);
    }) as typeof fetch;

    const progressiveSnapshots: string[] = [];
    let firstTokenFiredAtCount = -1;

    const streamResult = await api.streamAiAdvice({
      query: '請分析各店補貨優先順序',
      products: INITIAL_SCRATCH_PRODUCTS,
      sales: [],
      history: ['過往問題1', '過往問題2', '過往問題3', '過往問題4', '過往問題5'],
      onFirstToken: () => {
        firstTokenFiredAtCount = progressiveSnapshots.length;
      },
      onChunk: (_delta, fullText) => {
        progressiveSnapshots.push(fullText);
      }
    });

    expect(streamResult.ok).toBe(true);
    expect(capturedModel).toBe('gemini-2.5-flash');
    expect(capturedPrompt).not.toContain('過往問題1'); // 僅保留最近 3 筆簡短歷史
    expect(firstTokenFiredAtCount).toBe(0); // 第一個 chunk 推進前即觸發首字解除「思考中 / 生成中」
    expect(progressiveSnapshots.length).toBeGreaterThanOrEqual(2);
    expect(streamResult.analysis).toBe(streamChunks.join(''));
  });

  it('2. Local-First 讀寫分離與嚴格 AI 隔離：登入載入商品主檔 Map 後，連續掃描 30 次條碼均為 0 網路請求、0 AI 呼叫', () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const seedProducts: ScratchProduct[] = INITIAL_SCRATCH_PRODUCTS.map(p => ({ ...p }));
    api.hydrateLocalProductCatalog(seedProducts);

    const catalogMap = api.getLocalProductCatalogMap();
    expect(catalogMap.byGameNo.size).toBeGreaterThan(0);

    // 確認預設關閉每次掃碼打後端 /api/scan/datamatrix 遙測
    expect(hardwareService.enableCloudScanTelemetry).toBe(false);

    const targetProd = seedProducts.find(p => p.status === 'active') || seedProducts[0];
    const prefix = (targetProd.barcodePrefix || `${targetProd.gameNo}01`).padEnd(6, '0').slice(0, 6);

    for (let i = 1; i <= 30; i++) {
      const ticketNo = String((i % (targetProd.ticketsPerBook || 50)) + 1).padStart(3, '0');
      const code = `${prefix}-${ticketNo}`;
      hardwareService.emitScan(code, 'keyboard_wedge');
      const lookup = api.lookupProductFromLocalCatalog(code, 'single_ticket', 'BRANCH_A');
      expect(typeof lookup.matched).toBe('boolean');
      // 若條碼含明確 4 碼期別或前綴匹配，100% 本地記憶體命中
      const codeWithGameNo = `${targetProd.gameNo}99-${ticketNo}`;
      const explicitHit = api.lookupProductFromLocalCatalog(codeWithGameNo, 'single_ticket', 'BRANCH_A');
      expect(explicitHit.matched).toBe(true);
      expect(explicitHit.product?.gameNo).toBe(targetProd.gameNo);
    }

    // 連續 30 次掃碼與本地查表：0 次 HTTP API 請求、0 次 Gemini AI 呼叫
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it('3. 掃碼入庫「本地暫存 (localStorage 防遺失) + 批次寫入 (每 10 筆自動打包 / 確認入庫單一請求)」：30 本入庫由 30 次請求降至 3 次批次原子交易', async () => {
    const store = createSharedCloudStore({
      disableFirestore: true,
      dbFilePath: path.join(tmpDir, 'inbound_batch_db.json')
    });
    const seedProduct: ScratchProduct = {
      ...INITIAL_SCRATCH_PRODUCTS[0],
      id: 'prod-5188-batch',
      gameNo: '5188',
      name: '金馬迎春測試款',
      denomination: 200,
      ticketsPerBook: 100,
      bookPrice: 20000,
      costPerBook: 18000,
      barcode: '518801-001',
      barcodePrefix: '518801',
      status: 'active',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 0, looseTickets: 0 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    };

    await store.saveSingleDoc('scratch_products_v1', [seedProduct]);
    await store.saveSingleDoc('scratch_purchase_orders_v1', []);
    await store.saveSingleDoc('scratch_inventory_tx_v1', []);
    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([seedProduct]));
    localStorage.setItem(STORAGE_KEYS.PURCHASE_ORDERS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));
    api.hydrateLocalProductCatalog([seedProduct]);

    const app = createExpressApp(store, { requireAuth: false });
    server = app.listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    let inboundBatchApiCalls = 0;
    let legacyAtomicInboundCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/api/inbound/batch')) inboundBatchApiCalls += 1;
      if (urlStr.includes('/api/sync/atomic-transaction')) legacyAtomicInboundCalls += 1;
      const fullUrl = urlStr.startsWith('/') ? `${baseUrl}${urlStr}` : urlStr;
      return origFetch(fullUrl, init);
    }) as typeof fetch;

    setForceBackendApiForTest(true);

    // 模擬店員連續掃描 30 本彩券：先寫入本機 localStorage 暫存（驗證重整不遺失），每滿 10 本自動打包發送 1 次批次寫入
    let stagedBuffer: Array<{ mode: 'bulk'; barcode: string; productId: string; qty: number }> = [];

    for (let i = 1; i <= 30; i++) {
      const bookCode = `5188${String(i).padStart(2, '0')}-001`;
      stagedBuffer.push({
        mode: 'bulk',
        barcode: bookCode,
        productId: seedProduct.id,
        qty: 1
      });
      savePersistedStagedInbound('BRANCH_A', stagedBuffer, 'inline');

      // 在第 7 本時模擬瀏覽器意外重整，確認可從 localStorage 100% 復原已掃暫存紀錄
      if (i === 7) {
        const recovered = loadPersistedStagedInbound<typeof stagedBuffer[0]>('BRANCH_A', 'inline');
        expect(recovered).toHaveLength(7);
        expect(recovered[6].barcode).toBe('518807-001');
      }

      if (stagedBuffer.length >= INBOUND_AUTO_BATCH_THRESHOLD) {
        const batchRes = await api.inboundStagedBatchAtomic({
          batchId: generateIdempotencyUuid(),
          targetStore: 'BRANCH_A',
          operatorName: '朝富店長',
          strictGameMatch: true,
          items: stagedBuffer
        });
        expect(batchRes.ok).toBe(true);
        expect(batchRes.inboundBooks).toBe(10);
        stagedBuffer = [];
        clearPersistedStagedInbound('BRANCH_A', 'inline');
      }
    }

    // 30 本入庫僅觸發 3 次 /api/inbound/batch 批次請求（而非 30 次逐筆請求）
    expect(inboundBatchApiCalls).toBe(3);
    expect(legacyAtomicInboundCalls).toBe(0);
    expect(loadPersistedStagedInbound('BRANCH_A', 'inline')).toHaveLength(0);

    const serverProds = await store.getSingleDoc('scratch_products_v1');
    const updatedProd = ((serverProds.payload as ScratchProduct[]) || []).find(p => p.id === seedProduct.id);
    expect(updatedProd?.stockBranchA.books).toBe(30);
    expect(updatedProd?.activeBookInventory?.BRANCH_A?.length).toBe(30);
  });

  it('4. POS 結帳「單一原子交易 + UUID transactionId 冪等防連點」與 console.time 效能診斷紀錄', async () => {
    const store = createSharedCloudStore({
      disableFirestore: true,
      dbFilePath: path.join(tmpDir, 'pos_atomic_checkout_db.json')
    });
    const seedProduct: ScratchProduct = {
      ...INITIAL_SCRATCH_PRODUCTS[0],
      id: 'prod-5199-pos',
      gameNo: '5199',
      name: '千萬大紅包測試款',
      denomination: 500,
      ticketsPerBook: 50,
      bookPrice: 25000,
      costPerBook: 22500,
      barcode: '519901-001',
      barcodePrefix: '519901',
      status: 'active',
      redemptionEndDate: '2027-12-31',
      stockHQ: { books: 0, looseTickets: 0 },
      stockBranchA: { books: 2, looseTickets: 10 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 },
      activeBookInventory: {
        BRANCH_A: [
          {
            bookSerial: '519901',
            startTicket: '519901-001',
            endTicket: '519901-050',
            ticketBarcodes: ['519901-001', '519901-002'],
            ticketCount: 50,
            scannedAt: '2026-12-23 10:00:00',
            scannedBy: '朝富店長'
          }
        ]
      }
    };

    await store.saveSingleDoc('scratch_products_v1', [seedProduct]);
    await store.saveSingleDoc('scratch_sales_v1', []);
    await store.saveSingleDoc('scratch_sold_tickets_v1', []);
    await store.saveSingleDoc('scratch_inventory_tx_v1', []);

    localStorage.setItem(STORAGE_KEYS.PRODUCTS, JSON.stringify([seedProduct]));
    localStorage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.SOLD_TICKETS, JSON.stringify([]));
    localStorage.setItem(STORAGE_KEYS.INVENTORY_TX, JSON.stringify([]));

    const app = createExpressApp(store, { requireAuth: false });
    server = app.listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    let posCheckoutNetworkCalls = 0;
    let legacyAtomicSyncCalls = 0;
    let capturedCheckoutBody = '';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/api/pos/checkout')) {
        posCheckoutNetworkCalls += 1;
        if (typeof init?.body === 'string') {
          capturedCheckoutBody = init.body;
        }
      }
      if (urlStr.includes('/api/sync/atomic-transaction')) legacyAtomicSyncCalls += 1;
      const fullUrl = urlStr.startsWith('/') ? `${baseUrl}${urlStr}` : urlStr;
      return origFetch(fullUrl, init);
    }) as typeof fetch;

    setForceBackendApiForTest(true);

    // (A) 透過 api.createSale 結帳：應僅發送 1 次 POST /api/pos/checkout，不再重複打第二次 /api/sync/atomic-transaction
    const txUuid = generateIdempotencyUuid();
    expect(txUuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

    const checkoutRes = await api.createSale({
      storeId: 'BRANCH_A',
      clientTxId: txUuid,
      cashier: '朝富店收銀員',
      paymentMethod: 'cash',
      totalAmount: 1000,
      cashReceived: 1000,
      changeAmount: 0,
      items: [
        {
          productId: seedProduct.id,
          gameNo: seedProduct.gameNo,
          name: seedProduct.name,
          denomination: 500,
          barcode: '519901-001',
          bookSerial: '519901',
          ticketSerial: '519901-001',
          ticketSerials: ['519901-001', '519901-002'],
          saleType: 'single_ticket',
          qty: 2,
          unitPrice: 500,
          totalAmount: 1000
        }
      ]
    });

    expect(checkoutRes.ok).toBe(true);
    expect(posCheckoutNetworkCalls).toBe(1);
    expect(legacyAtomicSyncCalls).toBe(0);
    expect(capturedCheckoutBody.length).toBeGreaterThan(10);

    // (B) 模擬店員誤連點兩下結帳或網路重送（相同 transactionId 與相同請求內容重送 POST /api/pos/checkout）：後端冪等回傳 200 idempotentReplay: true，絕不重複扣庫存或重複建單
    const replayRaw = await origFetch(`${baseUrl}/api/pos/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: capturedCheckoutBody
    });
    const replayJson = await replayRaw.json();
    expect(replayRaw.status).toBe(200);
    expect(replayJson.ok).toBe(true);
    expect(replayJson.idempotentReplay).toBe(true);

    // 若相同 transactionId 被竄改不同扣庫內容重送，後端亦以 409 IDEMPOTENCY_CONFLICT 嚴格攔截
    const conflictRaw = await origFetch(`${baseUrl}/api/pos/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactionId: txUuid,
        storeId: 'BRANCH_A',
        stockDeltas: [{ productId: seedProduct.id, stockKey: 'stockBranchA', dBooks: 0, dLoose: -5, dOpened: 0, ticketsPerBook: 50 }],
        sale: checkoutRes.sale
      })
    });
    expect(conflictRaw.status).toBe(409);

    // 驗證資料庫內「扣庫存 + 寫入銷售紀錄 + 鎖定已售彩券」三件事原子一致且僅執行 1 次
    const [afterProds, afterSales, afterSold] = await Promise.all([
      store.getSingleDoc('scratch_products_v1'),
      store.getSingleDoc('scratch_sales_v1'),
      store.getSingleDoc('scratch_sold_tickets_v1')
    ]);
    const prodAfter = ((afterProds.payload as ScratchProduct[]) || []).find(p => p.id === seedProduct.id);
    expect(prodAfter?.stockBranchA.looseTickets).toBe(8); // 10 - 2 = 8（未因重複點擊變成 6）
    expect(((afterSales.payload as any[]) || []).length).toBe(1);
    expect(((afterSold.payload as any[]) || []).length).toBe(2);

    // (C) 驗證 console.time / console.timeEnd 效能診斷指標均已記錄
    await withPerfTimer('Diagnostics:VerifySpan', async () => 'ok');
    const metrics = getPerfMetricsSnapshot();
    expect(metrics.some(m => m.operation.startsWith('POS:Checkout'))).toBe(true);
    expect(metrics.some(m => m.operation === 'Diagnostics:VerifySpan' && m.ok)).toBe(true);
  });
});
