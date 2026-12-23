import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedCloudStore } from '../server/sharedCloudStore';

interface StressMetric {
  scenario: string;
  totalOps: number;
  succeeded: number;
  failed: number;
  duplicateSales: number;
  dataLoss: number;
  inventoryVariance: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
  totalElapsedMs: number;
}

function calcPercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function makeIsolatedDb(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `scratch-r4-stress-${name}-`));
  return path.join(dir, 'isolated-stress-db.json');
}

function createStressProduct(initialBooks = 500, initialLoose = 2000) {
  return {
    id: 'prod-stress-200',
    gameNo: '488',
    name: '壓力測試專用 200',
    denomination: 200,
    ticketsPerBook: 100,
    bookPrice: 20000,
    bookCost: 18000,
    barcode: '4880000001001',
    barcodePrefix: '488',
    status: 'active',
    category: 'scratch_ticket',
    stockHQ: { books: initialBooks, looseTickets: initialLoose, openedBooks: 0, inTransitBooks: 0 },
    stockBranchA: { books: initialBooks, looseTickets: initialLoose, openedBooks: 0, inTransitBooks: 0 },
    stockBranchB: { books: initialBooks, looseTickets: initialLoose, openedBooks: 0, inTransitBooks: 0 },
    stockBranchC: { books: initialBooks, looseTickets: initialLoose, openedBooks: 0, inTransitBooks: 0 }
  };
}

describe('R4 隔離環境壓力、併發與穩定性驗收測試（絕不接觸正式資料庫）', () => {
  const collectedMetrics: StressMetric[] = [];
  let origKService: string | undefined;

  beforeEach(() => {
    origKService = process.env.K_SERVICE;
    delete process.env.K_SERVICE;
  });

  afterEach(() => {
    if (origKService !== undefined) process.env.K_SERVICE = origKService;
    else delete process.env.K_SERVICE;
  });

  it('併發壓力測試：5 / 10 / 20 / 50 台 POS 同時結帳（零重複、零遺失、零庫存誤差）', async () => {
    for (const concurrency of [5, 10, 20, 50]) {
      const dbFile = makeIsolatedDb(`pos-${concurrency}`);
      const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
      await store.saveSingleDoc('scratch_products_v1', [createStressProduct(100, 1000)], { allowDestructiveReplace: true });

      const latencies: number[] = [];
      let failed = 0;
      const tStart = performance.now();
      await Promise.all(
        Array.from({ length: concurrency }, async (_, i) => {
          const opT0 = performance.now();
          try {
            await store.executeAtomicMutation({
              opId: `stress-conc-${concurrency}-${i}`,
              saleId: `SALE-C${concurrency}-${i}`,
              storeId: 'BRANCH_C',
              upserts: {
                scratch_sales_v1: [
                  {
                    id: `SALE-C${concurrency}-${i}`,
                    storeId: 'BRANCH_C',
                    totalAmount: 200,
                    items: [{ productId: 'prod-stress-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
                  }
                ]
              },
              stockDeltas: [{ productId: 'prod-stress-200', stockKey: 'stockBranchC', dBooks: 0, dLoose: -1 }]
            });
          } catch {
            failed++;
          } finally {
            latencies.push(performance.now() - opT0);
          }
        })
      );
      const totalElapsedMs = performance.now() - tStart;
      latencies.sort((a, b) => a - b);

      const sales = ((await store.getSingleDoc('scratch_sales_v1')).payload as any[]) || [];
      const prods = ((await store.getSingleDoc('scratch_products_v1')).payload as any[]) || [];
      const uniqueIds = new Set(sales.map(s => s.id));
      const endingLoose = prods[0].stockBranchC.looseTickets;
      const expectedLoose = 1000 - concurrency;

      const metric: StressMetric = {
        scenario: `${concurrency} 台 POS 同時結帳`,
        totalOps: concurrency,
        succeeded: concurrency - failed,
        failed,
        duplicateSales: sales.length - uniqueIds.size,
        dataLoss: concurrency - uniqueIds.size,
        inventoryVariance: Math.abs(endingLoose - expectedLoose),
        avgMs: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)),
        p95Ms: calcPercentile(latencies, 95),
        p99Ms: calcPercentile(latencies, 99),
        totalElapsedMs: Number(totalElapsedMs.toFixed(2))
      };
      collectedMetrics.push(metric);

      expect(metric.failed).toBe(0);
      expect(metric.duplicateSales).toBe(0);
      expect(metric.dataLoss).toBe(0);
      expect(metric.inventoryVariance).toBe(0);
    }
  }, 30_000);

  it('大量連續寫入與重啟回復：1,000 筆連續銷售 + 服務重啟後 1,000 筆離線補送重放（100% 冪等零誤差）', async () => {
    const dbFile = makeIsolatedDb('seq-1000-sales');
    const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
    await store.saveSingleDoc('scratch_products_v1', [createStressProduct(100, 2000)], { allowDestructiveReplace: true });

    const latencies: number[] = [];
    let failed = 0;
    const tStart = performance.now();
    for (let i = 1; i <= 1000; i++) {
      const opT0 = performance.now();
      try {
        await store.executeAtomicMutation({
          opId: `seq-sale-${i}`,
          saleId: `SALE-SEQ-${i}`,
          storeId: 'BRANCH_A',
          upserts: {
            scratch_sales_v1: [
              {
                id: `SALE-SEQ-${i}`,
                storeId: 'BRANCH_A',
                totalAmount: 200,
                items: [{ productId: 'prod-stress-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
              }
            ]
          },
          stockDeltas: [{ productId: 'prod-stress-200', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }]
        });
      } catch {
        failed++;
      } finally {
        latencies.push(performance.now() - opT0);
      }
    }
    const totalElapsedMs = performance.now() - tStart;
    latencies.sort((a, b) => a - b);

    const sales = ((await store.getSingleDoc('scratch_sales_v1')).payload as any[]) || [];
    const prods = ((await store.getSingleDoc('scratch_products_v1')).payload as any[]) || [];
    const endingLoose = prods[0].stockBranchA.looseTickets;
    const metric: StressMetric = {
      scenario: '連續 1,000 筆 POS 銷售',
      totalOps: 1000,
      succeeded: 1000 - failed,
      failed,
      duplicateSales: sales.length - new Set(sales.map(s => s.id)).size,
      dataLoss: 1000 - sales.length,
      inventoryVariance: Math.abs(endingLoose - 1000),
      avgMs: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)),
      p95Ms: calcPercentile(latencies, 95),
      p99Ms: calcPercentile(latencies, 99),
      totalElapsedMs: Number(totalElapsedMs.toFixed(2))
    };
    collectedMetrics.push(metric);

    expect(metric.failed).toBe(0);
    expect(metric.duplicateSales).toBe(0);
    expect(metric.dataLoss).toBe(0);
    expect(metric.inventoryVariance).toBe(0);

    const restartedStore = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
    const replayLatencies: number[] = [];
    let replayDedupCount = 0;
    const tReplayStart = performance.now();
    for (let i = 1; i <= 1000; i++) {
      const opT0 = performance.now();
      const r = await restartedStore.executeAtomicMutation({
        opId: `seq-sale-${i}`,
        saleId: `SALE-SEQ-${i}`,
        storeId: 'BRANCH_A',
        upserts: {
          scratch_sales_v1: [
            {
              id: `SALE-SEQ-${i}`,
              storeId: 'BRANCH_A',
              totalAmount: 200,
              items: [{ productId: 'prod-stress-200', saleType: 'single_ticket', qty: 1, unitPrice: 200, totalAmount: 200 }]
            }
          ]
        },
        stockDeltas: [{ productId: 'prod-stress-200', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1 }]
      });
      if (r.idempotentReplay) replayDedupCount++;
      replayLatencies.push(performance.now() - opT0);
    }
    const replayElapsedMs = performance.now() - tReplayStart;
    replayLatencies.sort((a, b) => a - b);
    const afterReplayProds = ((await restartedStore.getSingleDoc('scratch_products_v1')).payload as any[]) || [];
    const afterReplaySales = ((await restartedStore.getSingleDoc('scratch_sales_v1')).payload as any[]) || [];
    const replayMetric: StressMetric = {
      scenario: '服務重啟後 1,000 筆離線補送重放',
      totalOps: 1000,
      succeeded: replayDedupCount,
      failed: 1000 - replayDedupCount,
      duplicateSales: afterReplaySales.length - 1000,
      dataLoss: 1000 - afterReplaySales.length,
      inventoryVariance: Math.abs(afterReplayProds[0].stockBranchA.looseTickets - 1000),
      avgMs: Number((replayLatencies.reduce((a, b) => a + b, 0) / replayLatencies.length).toFixed(2)),
      p95Ms: calcPercentile(replayLatencies, 95),
      p99Ms: calcPercentile(replayLatencies, 99),
      totalElapsedMs: Number(replayElapsedMs.toFixed(2))
    };
    collectedMetrics.push(replayMetric);
    expect(replayDedupCount).toBe(1000);
    expect(replayMetric.duplicateSales).toBe(0);
    expect(replayMetric.inventoryVariance).toBe(0);
  }, 180_000);

  it('多店同時連續 1,000 筆庫存異動（總店與三家分店零誤差）', async () => {
    const dbFile = makeIsolatedDb('inv-1000');
    const store = createSharedCloudStore({ dbFilePath: dbFile, firestoreAdapter: null });
    await store.saveSingleDoc('scratch_products_v1', [createStressProduct(100, 1000)], { allowDestructiveReplace: true });

    const latencies: number[] = [];
    let failed = 0;
    const tStart = performance.now();
    const storeMap = [
      { storeId: 'BRANCH_A', stockKey: 'stockBranchA' },
      { storeId: 'BRANCH_B', stockKey: 'stockBranchB' },
      { storeId: 'BRANCH_C', stockKey: 'stockBranchC' },
      { storeId: 'HQ', stockKey: 'stockHQ' }
    ] as const;
    for (let i = 0; i < 1000; i++) {
      const target = storeMap[i % 4];
      const delta = i % 2 === 0 ? 1 : -1;
      const opT0 = performance.now();
      try {
        await store.executeAtomicMutation({
          opId: `inv-mut-${i}`,
          storeId: target.storeId,
          stockDeltas: [{ productId: 'prod-stress-200', stockKey: target.stockKey, dBooks: 0, dLoose: delta }]
        });
      } catch {
        failed++;
      } finally {
        latencies.push(performance.now() - opT0);
      }
    }
    const totalElapsedMs = performance.now() - tStart;
    latencies.sort((a, b) => a - b);

    const prods = ((await store.getSingleDoc('scratch_products_v1')).payload as any[]) || [];
    const variance =
      Math.abs(prods[0].stockBranchA.looseTickets - 1250) +
      Math.abs(prods[0].stockBranchB.looseTickets - 750) +
      Math.abs(prods[0].stockBranchC.looseTickets - 1250) +
      Math.abs(prods[0].stockHQ.looseTickets - 750);

    const metric: StressMetric = {
      scenario: '多店同時 1,000 筆庫存異動',
      totalOps: 1000,
      succeeded: 1000 - failed,
      failed,
      duplicateSales: 0,
      dataLoss: 0,
      inventoryVariance: variance,
      avgMs: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)),
      p95Ms: calcPercentile(latencies, 95),
      p99Ms: calcPercentile(latencies, 99),
      totalElapsedMs: Number(totalElapsedMs.toFixed(2))
    };
    collectedMetrics.push(metric);

    expect(metric.failed).toBe(0);
    expect(metric.inventoryVariance).toBe(0);
    console.log('[R4_STRESS_METRICS]', JSON.stringify(collectedMetrics));
  }, 120_000);
});
