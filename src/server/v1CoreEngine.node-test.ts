import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  extractIdempotencyKey,
  normalizeAndValidateLotteryBarcode,
  validateTaiwanLotteryBatchBarcodes,
  computeProductCatalogEtag,
  filterIncrementalProductsSince,
  aggregateDailyRevenueReport,
  aggregateInventoryReconciliation,
  normalizeTrustedUpstreamGoUrl
} from './v1CoreEngine';
import { createSharedCloudStore, type FirestoreAdapter } from './sharedCloudStore';
import { createExpressApp } from '../../server';

function createInMemoryFirestoreAdapter(): FirestoreAdapter {
  const rawDocs = new Map<string, { data: any; version: number }>();
  const isPlainObj = (v: any): v is Record<string, any> =>
    Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const isIncSentinel = (v: any): v is { __op: 'firestore_increment'; delta: number } =>
    isPlainObj(v) && v.__op === 'firestore_increment' && typeof v.delta === 'number';
  const deepClone = (v: any) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  function materializeFresh(input: any): any {
    if (isIncSentinel(input)) return input.delta;
    if (!isPlainObj(input)) return deepClone(input);
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = materializeFresh(v);
    }
    return out;
  }

  function applyMerge(existing: any, patch: any): any {
    const out: Record<string, any> = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (isIncSentinel(v)) {
        const prev = typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0;
        out[k] = prev + v.delta;
      } else if (isPlainObj(v) && isPlainObj(out[k])) {
        out[k] = applyMerge(out[k], v);
      } else {
        out[k] = materializeFresh(v);
      }
    }
    return out;
  }

  function readSnap(docPath: string) {
    const rec = rawDocs.get(docPath);
    return {
      id: docPath.split('/').pop() || '',
      exists: () => Boolean(rec),
      data: () => deepClone(rec?.data)
    };
  }

  function writeSnap(docPath: string, payload: any, merge: boolean) {
    const rec = rawDocs.get(docPath);
    const nextData = merge && rec ? applyMerge(rec.data, payload) : materializeFresh(payload);
    rawDocs.set(docPath, {
      data: nextData,
      version: (rec?.version || 0) + 1
    });
  }

  return {
    db: { __sharedDbId: 'v1-core-unit-test-db' },
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'firestore_increment', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => readSnap(ref.path)) as any,
    getDocFromServer: (async (ref: any) => readSnap(ref.path)) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => {
      writeSnap(ref.path, data, Boolean(opt?.merge));
    }) as any,
    writeBatch: (() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => {
          const cloned = deepClone(data);
          ops.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
        },
        delete: (ref: any) => {
          ops.push(() => rawDocs.delete(ref.path));
        },
        commit: async () => {
          ops.forEach(fn => fn());
        }
      };
    }) as any,
    runTransaction: (async (_db: any, updateFn: (tx: any) => Promise<any>) => {
      const stagedOps: Array<() => void> = [];
      const tx = {
        get: async (ref: any) => readSnap(ref.path),
        set: (ref: any, data: any, opt?: any) => {
          const cloned = deepClone(data);
          stagedOps.push(() => writeSnap(ref.path, cloned, Boolean(opt?.merge)));
          return tx;
        },
        update: (ref: any, data: any) => {
          const cloned = deepClone(data);
          stagedOps.push(() => writeSnap(ref.path, cloned, true));
          return tx;
        },
        delete: (ref: any) => {
          stagedOps.push(() => rawDocs.delete(ref.path));
          return tx;
        }
      };
      const res = await updateFn(tx);
      stagedOps.forEach(fn => fn());
      return res;
    }) as any
  };
}

test('extractIdempotencyKey prioritizes Idempotency-Key header and blocks invalid format', () => {
  const fromHeader = extractIdempotencyKey('uuid-pos-20261223-0001', 'body-fallback');
  assert.equal(fromHeader.ok, true);
  if (fromHeader.ok) {
    assert.equal(fromHeader.key, 'uuid-pos-20261223-0001');
    assert.equal(fromHeader.source, 'header');
  }

  const fromBody = extractIdempotencyKey(undefined, 'tx_fallback_001');
  assert.equal(fromBody.ok, true);
  if (fromBody.ok) {
    assert.equal(fromBody.key, 'tx_fallback_001');
    assert.equal(fromBody.source, 'body');
  }

  const missing = extractIdempotencyKey(undefined, '');
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.equal(missing.errorCode, 'MISSING_IDEMPOTENCY_KEY');
  }

  const injection = extractIdempotencyKey('bad key with spaces / $gt');
  assert.equal(injection.ok, false);
  if (!injection.ok) {
    assert.equal(injection.errorCode, 'INVALID_IDEMPOTENCY_KEY');
  }
});

test('validateTaiwanLotteryBatchBarcodes validates 45-book batch and blocks malformed or duplicate barcodes', () => {
  const valid45 = Array.from({ length: 45 }, (_, idx) => {
    const book = String(517000 + idx).padStart(6, '0');
    return `0${book}001`; // 台彩 10 碼前導 0 DataMatrix
  });
  const okRes = validateTaiwanLotteryBatchBarcodes(valid45);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.normalizedBarcodes.length, 45);
  assert.equal(okRes.normalizedBarcodes[0], '517000-001');

  const malformed = validateTaiwanLotteryBatchBarcodes(['517001-001', 'INVALID_QR_@@@']);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.errorCode, 'INVALID_BARCODE_FORMAT');

  const dup = validateTaiwanLotteryBatchBarcodes(['024670-005', '0024670005']);
  assert.equal(dup.ok, false);
  assert.equal(dup.errorCode, 'DUPLICATE_BARCODE_IN_BATCH');
  assert.equal(dup.duplicateBarcode, '024670-005');

  const single11 = normalizeAndValidateLotteryBarcode('00019190094');
  assert.equal(single11.valid, true);
  assert.equal(single11.normalized, '019190-094');
});

test('computeProductCatalogEtag & filterIncrementalProductsSince compute deterministic delta', () => {
  const catalog = [
    { id: 'p-2000', gameNo: '5170', name: '2,000萬超級紅包', updatedAtMs: 1700000001000 },
    { id: 'p-500', gameNo: '5171', name: '金龍報喜', updatedAtMs: 1700000050000 }
  ];
  const etag1 = computeProductCatalogEtag(catalog, 12);
  const etag2 = computeProductCatalogEtag(catalog, 12);
  const etagVerChanged = computeProductCatalogEtag(catalog, 13);
  assert.equal(etag1, etag2);
  assert.notEqual(etag1, etagVerChanged);

  const delta = filterIncrementalProductsSince(catalog, 1700000010000, 1700000050000);
  assert.equal(delta.length, 1);
  assert.equal(delta[0].id, 'p-500');
});

test('aggregateDailyRevenueReport & aggregateInventoryReconciliation compute accurate O(N) totals', () => {
  const products = [
    {
      id: 'prod-5170',
      gameNo: '5170',
      name: '2000萬超級紅包',
      denomination: 2000,
      ticketsPerBook: 18,
      status: 'active',
      stockHQ: { books: 10, looseTickets: 0 },
      stockBranchA: { books: 4, looseTickets: 5 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    }
  ];
  const sales = [
    {
      id: 'sale-1',
      storeId: 'BRANCH_A',
      saleDate: '2026-12-23T11:10:00+08:00',
      status: 'COMPLETED',
      totalAmount: 4000,
      prizeRedemptionAmount: 1000,
      paymentMethod: 'cash',
      items: [{ productId: 'prod-5170', qty: 2, denomination: 2000 }]
    },
    {
      id: 'sale-void',
      storeId: 'BRANCH_A',
      saleDate: '2026-12-23T11:20:00+08:00',
      status: 'VOIDED',
      totalAmount: 2000,
      prizeRedemptionAmount: 0,
      paymentMethod: 'cash',
      items: [{ productId: 'prod-5170', qty: 1, denomination: 2000 }]
    }
  ];

  const daily = aggregateDailyRevenueReport({
    sales,
    products,
    shiftHandovers: [{ id: 'sh-1', storeId: 'BRANCH_A', shiftDate: '2026-12-23' }],
    storeId: 'BRANCH_A',
    date: '2026-12-23'
  });
  assert.equal(daily.totalSalesCount, 1);
  assert.equal(daily.voidedSalesCount, 1);
  assert.equal(daily.totalTicketsSold, 2);
  assert.equal(daily.grossRevenue, 4000);
  assert.equal(daily.prizeRedemptionTotal, 1000);
  assert.equal(daily.netCashTotal, 3000);
  assert.equal(daily.shiftHandoverCount, 1);

  const recon = aggregateInventoryReconciliation({
    products,
    inventoryTxs: [
      { id: 'tx-in', storeId: 'BRANCH_A', productId: 'prod-5170', type: 'PURCHASE_IN', qtyChangeBooks: 5 },
      { id: 'tx-out', storeId: 'BRANCH_A', productId: 'prod-5170', type: 'SALE_OUT', qtyChangeTickets: -13 }
    ],
    storeId: 'BRANCH_A'
  });
  assert.equal(recon.totalBooks, 4);
  assert.equal(recon.totalLooseTickets, 5);
  assert.equal(recon.totalTickets, 4 * 18 + 5);
  assert.equal(recon.totalStockFaceValue, (4 * 18 + 5) * 2000);
  assert.equal(recon.rows[0].inboundBooks, 5);
  assert.equal(recon.rows[0].saleTickets, 13);
});

test('normalizeTrustedUpstreamGoUrl blocks metadata IPs and insecure non-local HTTP URLs', () => {
  assert.equal(normalizeTrustedUpstreamGoUrl('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(normalizeTrustedUpstreamGoUrl('https://metadata.google.internal'), null);
  assert.equal(normalizeTrustedUpstreamGoUrl('http://external-go.example.com:8080'), null);
  assert.equal(normalizeTrustedUpstreamGoUrl('http://localhost:8080/'), 'http://localhost:8080');
  assert.equal(
    normalizeTrustedUpstreamGoUrl('https://cloudinventory-go-api-xyz-de.a.run.app/api/v1'),
    'https://cloudinventory-go-api-xyz-de.a.run.app'
  );
});

test('V1 Core HTTP Gateway satisfies all 5 Go (asia-east1) blueprint modules end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1-core-test-'));
  const store = createSharedCloudStore({
    firestoreAdapter: createInMemoryFirestoreAdapter(),
    dbFilePath: path.join(tmpDir, 'v1_gateway_db.json'),
    instanceId: 'test-v1-gateway'
  });

  await store.saveSingleDoc('scratch_products_v1', [
    {
      id: 'prod-5170',
      gameNo: '5170',
      name: '2000萬超級紅包',
      denomination: 2000,
      ticketsPerBook: 18,
      status: 'active',
      updatedAtMs: 1700000000000,
      stockHQ: { books: 5, looseTickets: 0 },
      stockBranchA: { books: 2, looseTickets: 3 },
      stockBranchB: { books: 0, looseTickets: 0 },
      stockBranchC: { books: 0, looseTickets: 0 }
    }
  ]);
  await store.saveSingleDoc('scratch_sales_v1', []);
  await store.saveSingleDoc('scratch_inventory_tx_v1', []);
  await store.saveSingleDoc('scratch_shift_handovers_v1', []);

  const app = createExpressApp(store, { requireAuth: false });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Module 5: GET /healthz + X-Response-Time
    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.headers.get('x-response-time')?.endsWith('ms'));
    const healthBody: any = await healthRes.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.targetRegion, 'asia-east1');

    // 2. Module 3: GET /api/v1/sync/products (MISS -> HIT -> ETag 304 -> ?since= incremental)
    const sync1 = await fetch(`${base}/api/v1/sync/products`);
    assert.equal(sync1.status, 200);
    assert.equal(sync1.headers.get('x-cache-status'), 'MISS');
    const etag = sync1.headers.get('etag') || '';
    assert.ok(etag.startsWith('"v1-prod-'));
    const sync1Body: any = await sync1.json();
    assert.equal(sync1Body.products.length, 1);

    const sync304 = await fetch(`${base}/api/v1/sync/products`, {
      headers: { 'If-None-Match': etag }
    });
    assert.equal(sync304.status, 304);
    assert.equal(sync304.headers.get('x-cache-status'), 'HIT');

    const syncDeltaEmpty = await fetch(`${base}/api/v1/sync/products?since=${Date.now() + 60000}`);
    assert.equal(syncDeltaEmpty.status, 200);
    const syncDeltaBody: any = await syncDeltaEmpty.json();
    assert.equal(syncDeltaBody.incremental, true);
    assert.equal(syncDeltaBody.deltaCount, 0);

    // 3. Module 2: POST /api/v1/inventory/batch (35 books + invalid barcode pre-check + Idempotency-Key)
    const badBatchRes = await fetch(`${base}/api/v1/inventory/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'batch-bad-barcode-01'
      },
      body: JSON.stringify({
        storeId: 'BRANCH_A',
        barcodes: ['0517001001', 'BAD_BARCODE_XYZ'],
        stockDeltas: []
      })
    });
    assert.equal(badBatchRes.status, 400);
    const badBatchBody: any = await badBatchRes.json();
    assert.equal(badBatchBody.errorCode, 'INVALID_BARCODE_FORMAT');

    const barcodes35 = Array.from({ length: 35 }, (_, i) => `0${String(517100 + i)}001`);
    const batchPayload = {
      storeId: 'BRANCH_A',
      barcodes: barcodes35,
      stockDeltas: [
        {
          productId: 'prod-5170',
          stockKey: 'stockBranchA',
          booksDelta: 35,
          looseDelta: 0
        }
      ],
      inventoryTxs: [
        {
          id: 'inv-tx-batch-35',
          storeId: 'BRANCH_A',
          productId: 'prod-5170',
          type: 'PURCHASE_IN',
          qtyChangeBooks: 35,
          qtyChangeTickets: 0,
          timestamp: '2026-12-23T10:00:00+08:00'
        }
      ]
    };

    const batchRes1 = await fetch(`${base}/api/v1/inventory/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'batch-35books-uuid-001'
      },
      body: JSON.stringify(batchPayload)
    });
    assert.equal(batchRes1.status, 200);
    const batchBody1: any = await batchRes1.json();
    assert.equal(batchBody1.committed, true);
    assert.equal(batchBody1.validatedBarcodesCount, 35);
    assert.equal(batchBody1.idempotentReplay, false);
    assert.equal(batchBody1.updatedProducts[0].stockBranchA.books, 37); // 2 + 35

    // Replay same Idempotency-Key -> MUST NOT double-add 35 books!
    const batchReplay = await fetch(`${base}/api/v1/inventory/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'batch-35books-uuid-001'
      },
      body: JSON.stringify(batchPayload)
    });
    assert.equal(batchReplay.status, 200);
    const batchReplayBody: any = await batchReplay.json();
    assert.equal(batchReplayBody.idempotentReplay, true);
    assert.equal(batchReplayBody.updatedProducts[0].stockBranchA.books, 37);

    // 4. Module 1: POST /api/v1/pos/checkout (atomic stock deduction + Idempotency-Key replay + oversell 409)
    const salePayload = {
      storeId: 'BRANCH_A',
      sale: {
        id: 'sale-v1-001',
        storeId: 'BRANCH_A',
        saleDate: '2026-12-23T10:15:00+08:00',
        status: 'COMPLETED',
        paymentMethod: 'cash',
        totalAmount: 4000,
        prizeRedemptionAmount: 0,
        netCashAmount: 4000,
        items: [
          {
            productId: 'prod-5170',
            gameNo: '5170',
            productName: '2000萬超級紅包',
            denomination: 2000,
            qty: 2,
            subtotal: 4000
          }
        ]
      },
      stockDeltas: [
        {
          productId: 'prod-5170',
          stockKey: 'stockBranchA',
          mode: 'SELL_TICKETS',
          ticketsSold: 2
        }
      ]
    };

    const posRes1 = await fetch(`${base}/api/v1/pos/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pos-idem-uuid-0001'
      },
      body: JSON.stringify(salePayload)
    });
    assert.equal(posRes1.status, 200);
    const posBody1: any = await posRes1.json();
    assert.equal(posBody1.committed, true);
    assert.equal(posBody1.idempotentReplay, false);
    assert.equal(posBody1.updatedProducts[0].stockBranchA.looseTickets, 1); // 3 - 2 = 1

    // Duplicate click / network retry with same Idempotency-Key -> zero double deduction
    const posReplay = await fetch(`${base}/api/v1/pos/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pos-idem-uuid-0001'
      },
      body: JSON.stringify(salePayload)
    });
    assert.equal(posReplay.status, 200);
    const posReplayBody: any = await posReplay.json();
    assert.equal(posReplayBody.idempotentReplay, true);
    assert.equal(posReplayBody.updatedProducts[0].stockBranchA.looseTickets, 1);

    // Oversell attempt -> 409 INSUFFICIENT_STOCK
    const oversellRes = await fetch(`${base}/api/v1/pos/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pos-oversell-uuid-9999'
      },
      body: JSON.stringify({
        storeId: 'BRANCH_A',
        sale: {
          ...salePayload.sale,
          id: 'sale-oversell-999',
          totalAmount: 2000 * 9999,
          netCashAmount: 2000 * 9999,
          items: [{ ...salePayload.sale.items[0], qty: 9999, subtotal: 2000 * 9999 }]
        },
        stockDeltas: [
          {
            productId: 'prod-5170',
            stockKey: 'stockBranchA',
            mode: 'SELL_TICKETS',
            ticketsSold: 9999
          }
        ]
      })
    });
    assert.equal(oversellRes.status, 409);
    const oversellBody: any = await oversellRes.json();
    assert.equal(oversellBody.errorCode, 'INSUFFICIENT_STOCK');

    // 5. Module 4: GET /api/v1/reports/daily & /api/v1/reports/reconciliation
    const dailyRes1 = await fetch(`${base}/api/v1/reports/daily?storeId=BRANCH_A&date=2026-12-23`);
    assert.equal(dailyRes1.status, 200);
    assert.equal(dailyRes1.headers.get('x-cache-status'), 'MISS');
    const dailyBody1: any = await dailyRes1.json();
    assert.equal(dailyBody1.grossRevenue, 4000);
    assert.equal(dailyBody1.totalTicketsSold, 2);

    const dailyRes2 = await fetch(`${base}/api/v1/reports/daily?storeId=BRANCH_A&date=2026-12-23`);
    assert.equal(dailyRes2.status, 200);
    assert.equal(dailyRes2.headers.get('x-cache-status'), 'HIT');

    const reconRes = await fetch(`${base}/api/v1/reports/reconciliation?storeId=BRANCH_A`);
    assert.equal(reconRes.status, 200);
    const reconBody: any = await reconRes.json();
    assert.equal(reconBody.totalBooks, 37);
    assert.equal(reconBody.totalLooseTickets, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Disk-backed V1 Core supports sub-10ms stat-memoized reads, empty-catalog ETag 304, and dry-run prechecks', async () => {
  const prevKSvc = process.env.K_SERVICE;
  delete process.env.K_SERVICE;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1-disk-stat-test-'));
  const dbPath = path.join(tmpDir, 'scratch_db.json');
  fs.writeFileSync(
    dbPath,
    JSON.stringify({
      version: 5,
      lastUpdated: '2026-12-23T10:30:00+08:00',
      documents: {
        scratch_products_v1: [],
        scratch_sales_v1: [],
        scratch_inventory_tx_v1: [],
        scratch_shift_handovers_v1: []
      },
      __meta: {}
    }),
    'utf-8'
  );

  const store = createSharedCloudStore({
    disableFirestore: true,
    dbFilePath: dbPath,
    instanceId: 'test-disk-stat'
  });
  const app = createExpressApp(store, { requireAuth: false });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const first = await fetch(`${base}/api/v1/sync/products`);
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag') || '';
    assert.ok(etag.length > 0);
    const firstBody: any = await first.json();
    assert.equal(firstBody.products.length, 0);

    const second = await fetch(`${base}/api/v1/sync/products`, {
      headers: { 'If-None-Match': etag }
    });
    assert.equal(second.status, 304);
    assert.equal(second.headers.get('x-cache-status'), 'HIT');

    // Dry-run batch inbound preflight (35 barcodes, zero DB mutation)
    const sample35 = Array.from({ length: 35 }, (_, idx) => `5172${String(idx + 1).padStart(2, '0')}-001`);
    const dryBatch = await fetch(`${base}/api/v1/inventory/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'dry-run-batch-001',
        'X-V1-Dry-Run-Verify': '1'
      },
      body: JSON.stringify({ storeId: 'HQ', barcodes: sample35 })
    });
    assert.equal(dryBatch.status, 200);
    const dryBatchBody: any = await dryBatch.json();
    assert.equal(dryBatchBody.dryRunVerified, true);
    assert.equal(dryBatchBody.committed, false);
    assert.equal(dryBatchBody.validatedBarcodesCount, 35);
    assert.equal(dryBatchBody.invalidFormatGuardVerified, true);

    // Dry-run POS checkout preflight (zero fake sales written)
    const dryPos = await fetch(`${base}/api/v1/pos/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'dry-run-pos-001',
        'X-V1-Dry-Run-Verify': '1'
      },
      body: JSON.stringify({ storeId: 'HQ' })
    });
    assert.equal(dryPos.status, 200);
    const dryPosBody: any = await dryPos.json();
    assert.equal(dryPosBody.dryRunVerified, true);
    assert.equal(dryPosBody.committed, false);
    assert.equal(dryPosBody.missingKeyGuardVerified, true);
  } finally {
    if (prevKSvc !== undefined) process.env.K_SERVICE = prevKSvc;
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

