import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it, expect } from 'vitest';
import {
  isFirestoreInternalAssertionError,
  recoverFromFirestoreInternalAssertion
} from '../services/cloudSync';
import {
  findDuplicatedSyntheticInbound,
  KNOWN_DUPLICATE_INBOUND_TX_IDS
} from '../services/api';
import { createSharedCloudStore } from '../server/sharedCloudStore';
import { PurchaseOrder, InventoryTransaction } from '../types';

/**
 * Deterministic Zero-Trust Evaluator mirroring `/firestore.rules` predicates
 * to regression-test all "Dirty Dozen" adversarial payloads and valid POS flows.
 */
interface RuleEvalContext {
  method: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth?: {
    uid: string;
    email?: string;
    email_verified?: boolean;
    sign_in_provider?: string;
    userRoleInDb?: string;
    isAdminDocPresent?: boolean;
  } | null;
  incoming?: Record<string, any> | null;
  existing?: Record<string, any> | null;
}

const KNOWN_MIRROR_KEYS = new Set([
  'products', 'scratch_products_v1',
  'purchase_orders', 'scratch_purchase_orders_v1', 'scratch_pos_v1',
  'transfers', 'scratch_transfers_v1',
  'sales', 'scratch_sales_v1',
  'shift_handovers', 'scratch_shift_handovers_v1',
  'stocktake', 'scratch_stocktake_v1',
  'offline_queue', 'scratch_offline_queue_v1',
  'accounts', 'scratch_accounts_v1', 'scratch_users_v1',
  'inventory_tx', 'scratch_inventory_tx_v1',
  'stock_adjustments', 'scratch_stock_adjustments_v1', 'scratch_stock_adj_v1',
  'audit_logs', 'scratch_audit_logs_v1',
  'login_logs', 'scratch_login_logs_v1',
  'hq_config', 'scratch_hq_config_v1',
  'sold_tickets', 'scratch_sold_tickets_v1',
  'redeemed_tickets', 'scratch_redeemed_tickets_v1',
  'bank_statements', 'scratch_bank_statements_v1',
  'dr_backups', 'scratch_dr_backups_v1',
  'deleted_product_ids', 'scratch_deleted_product_ids_v1',
  'ft6800_scan_logs', 'scratch_ft6800_scan_logs_v1',
  'workstation_devices', 'scratch_workstation_devices_v1',
  'scratch_sync_meta_v1',
  'scratch_atomic_counters_v1',
  'scratch_dm_locks_v1'
]);

const ALLOWED_STORE_PAYLOAD_KEYS = new Set([
  'payload', 'updatedAt', 'timestamp', 'clientId',
  'removed', 'archives', 'clearedAt', 'ops', 'rev', 'version', 'updatedBy'
]);

const VALID_STORES = new Set(['HQ', 'BRANCH_A', 'BRANCH_B', 'BRANCH_C']);
const VALID_ROLES = new Set([
  'admin', 'hq_admin', 'hq_warehouse', 'hq_finance',
  'branch_manager', 'branch_staff', 'cashier'
]);

function evaluateFirestoreRule(ctx: RuleEvalContext): 'ALLOW' | 'PERMISSION_DENIED' {
  const segs = ctx.path.replace(/^\/+/, '').split('/');
  if (segs.length !== 2) return 'PERMISSION_DENIED';
  const [col, docId] = segs;

  const isValidId = (id: string) =>
    typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);

  const isSignedIn = Boolean(ctx.auth && ctx.auth.sign_in_provider !== 'anonymous');
  const isVerifiedSignedIn = isSignedIn && ctx.auth?.email_verified === true;
  const isOwner = (uid: string) => isSignedIn && ctx.auth?.uid === uid;
  const isHQ =
    (isVerifiedSignedIn && ctx.auth?.email === 'jinyitai08@gmail.com') ||
    (isVerifiedSignedIn && Boolean(ctx.auth?.isAdminDocPresent)) ||
    (isVerifiedSignedIn &&
      Boolean(
        ctx.auth?.userRoleInDb &&
          ['admin', 'hq_admin', 'hq_warehouse', 'hq_finance'].includes(ctx.auth.userRoleInDb)
      ));

  const isArchiveKey = (k: string) =>
    typeof k === 'string' &&
    k.length <= 128 &&
    /^scratch_[a-z0-9_]+_v1__arc_[0-9]{10,16}_[0-9]{1,4}_[a-zA-Z0-9]{2,16}$/.test(k);

  const isAllowedStoreKey = (k: string) => KNOWN_MIRROR_KEYS.has(k) || isArchiveKey(k);

  const isValidStorePayload = (d: any): boolean => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
    const keys = Object.keys(d);
    if (!['payload', 'updatedAt', 'clientId'].every(rk => keys.includes(rk))) return false;
    if (!keys.every(k => ALLOWED_STORE_PAYLOAD_KEYS.has(k))) return false;
    const p = d.payload;
    const validPayload =
      (Array.isArray(p) && p.length <= 1500) ||
      (p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length <= 500);
    if (!validPayload) return false;
    if (typeof d.updatedAt !== 'string' || d.updatedAt.length < 10 || d.updatedAt.length > 64) return false;
    if (typeof d.clientId !== 'string' || d.clientId.length < 3 || d.clientId.length > 128) return false;
    if ('archives' in d) {
      if (!Array.isArray(d.archives) || d.archives.length > 250) return false;
      if (d.archives.length > 0 && (typeof d.archives[0] !== 'string' || d.archives[0].length > 128)) return false;
    }
    if ('removed' in d) {
      if (!Array.isArray(d.removed) || d.removed.length > 3500) return false;
      if (d.removed.length > 0 && (typeof d.removed[0] !== 'string' || d.removed[0].length > 160)) return false;
    }
    return true;
  };

  const isValidEnvelope = (d: any, id: string): boolean => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
    const kLen = Object.keys(d).length;
    if (kLen < 1 || kLen > 45) return false;
    if ('id' in d && (typeof d.id !== 'string' || d.id.length > 128 || d.id !== id)) return false;
    return true;
  };

  if (col === 'scratch_lottery_store') {
    if (ctx.method === 'get') return isAllowedStoreKey(docId) ? 'ALLOW' : 'PERMISSION_DENIED';
    if (ctx.method === 'list') return isHQ && ctx.existing ? 'ALLOW' : 'PERMISSION_DENIED';
    if (ctx.method === 'create') {
      return isAllowedStoreKey(docId) && isValidStorePayload(ctx.incoming) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (ctx.method === 'update') {
      return KNOWN_MIRROR_KEYS.has(docId) && isValidStorePayload(ctx.incoming) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (ctx.method === 'delete') {
      return isAllowedStoreKey(docId) && isHQ ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  if (col === 'scratch_accounts_v1' || col === 'scratch_users_v1') {
    if (!isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'get') return 'ALLOW';
    if (ctx.method === 'delete') return col === 'scratch_users_v1' && isHQ ? 'ALLOW' : 'PERMISSION_DENIED';
    const d = ctx.incoming;
    if (!isValidEnvelope(d, docId)) return 'PERMISSION_DENIED';
    if ('password' in d!) return 'PERMISSION_DENIED';
    if ('role' in d! && !VALID_ROLES.has(d!.role)) return 'PERMISSION_DENIED';
    if ('storeId' in d! && !VALID_STORES.has(d!.storeId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'create') {
      const ok =
        isHQ ||
        docId === 'usr-admin-00' ||
        !('role' in d!) ||
        ['branch_manager', 'branch_staff', 'cashier'].includes(d!.role);
      return ok ? 'ALLOW' : 'PERMISSION_DENIED';
    }
    if (ctx.method === 'update') {
      const ex = ctx.existing || {};
      const sameRole = !('role' in d!) || ('role' in ex && d!.role === ex.role);
      const sameStore = !('storeId' in d!) || ('storeId' in ex && d!.storeId === ex.storeId);
      return isHQ || (sameRole && sameStore) ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  if (col === 'scratch_sales_v1') {
    if (!isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'get') return 'ALLOW';
    if (ctx.method === 'delete') return isHQ ? 'ALLOW' : 'PERMISSION_DENIED';
    const d = ctx.incoming;
    if (
      !isValidEnvelope(d, docId) ||
      typeof d?.saleNo !== 'string' ||
      !VALID_STORES.has(d?.storeId) ||
      typeof d?.totalAmount !== 'number' ||
      d.totalAmount < 0 ||
      d.totalAmount > 50000000
    ) {
      return 'PERMISSION_DENIED';
    }
    if (ctx.method === 'create') return 'ALLOW';
    if (ctx.method === 'update') {
      const ex = ctx.existing || {};
      if ('storeId' in ex && d.storeId !== ex.storeId && !isHQ) return 'PERMISSION_DENIED';
      if (
        ex.status === 'voided' &&
        !isHQ &&
        !(d.status === 'voided' && d.totalAmount === ex.totalAmount)
      ) {
        return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }
  }

  if (col === 'scratch_audit_logs_v1' || col === 'scratch_inventory_tx_v1') {
    if (!isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'list' || ctx.method === 'delete') return 'PERMISSION_DENIED';
    if (ctx.method === 'get') return 'ALLOW';
  }

  if (col === 'users') {
    if (!isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'get') return isOwner(docId) || isHQ ? 'ALLOW' : 'PERMISSION_DENIED';
    if (ctx.method === 'list') return 'PERMISSION_DENIED';
  }

  if (col === 'products') {
    if (!isValidId(docId)) return 'PERMISSION_DENIED';
    if (ctx.method === 'get') return isVerifiedSignedIn ? 'ALLOW' : 'PERMISSION_DENIED';
    if (ctx.method === 'create' || ctx.method === 'update' || ctx.method === 'delete') {
      return isHQ ? 'ALLOW' : 'PERMISSION_DENIED';
    }
  }

  if (col === 'test') {
    if (ctx.method === 'get' && isValidId(docId) && docId === 'connection') return 'ALLOW';
    return 'PERMISSION_DENIED';
  }

  return 'PERMISSION_DENIED';
}

describe('Firestore Zero-Trust Security Rules, b815 Self-Healing & Chaofu IMG_5659 Verification', () => {
  it('firestore.rules 與 firebase-blueprint.json 應完整涵蓋所有集合並強制零信任條款', () => {
    const rulesText = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    );

    expect(Object.keys(blueprint).sort()).toEqual(['entities', 'firestore']);
    const blueprintPaths = Object.keys(blueprint.firestore);
    expect(blueprintPaths.length).toBeGreaterThanOrEqual(28);

    // Global default-deny safety net must exist
    expect(rulesText).toContain('match /{document=**}');
    expect(rulesText).toContain('allow read, write: if false;');

    // No open `if true` anywhere in firestore.rules
    expect(rulesText).not.toMatch(/allow\s+[a-z,\s]+:\s*if\s+true\s*;/);

    // Every collection path in blueprint must have a matching `match` block in firestore.rules
    for (const bpPath of blueprintPaths) {
      const colName = bpPath.replace(/^\/+/, '').split('/')[0];
      expect(rulesText).toContain(`match /${colName}/`);
    }

    // Archive chunks are write-once immutable on update
    expect(rulesText).toContain('allow update: if isValidStorePayload(incoming()) &&');
    expect(rulesText).toContain('isKnownMirrorDocKey(docKey);');
  });

  it('Dirty Dozen 12 種惡意攻擊負載應全數回傳 PERMISSION_DENIED，合法同步與探測應為 ALLOW', () => {
    // Valid operations
    expect(evaluateFirestoreRule({ method: 'get', path: '/test/connection' })).toBe('ALLOW');
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_lottery_store/scratch_inventory_tx_v1',
        incoming: {
          payload: [{ id: 'tx-1' }],
          updatedAt: '2026-12-02T18:00:00.000Z',
          clientId: 'pos-chaofu-1',
          archives: ['scratch_inventory_tx_v1__arc_1796234678096_0_abcd']
        }
      })
    ).toBe('ALLOW');
    expect(
      evaluateFirestoreRule({
        method: 'create',
        path: '/scratch_lottery_store/scratch_inventory_tx_v1__arc_1796234678096_0_abcd',
        incoming: {
          payload: [{ id: 'tx-old-1' }],
          updatedAt: '2026-12-02T18:00:00.000Z',
          clientId: 'pos-chaofu-1'
        }
      })
    ).toBe('ALLOW');

    // Dirty Dozen #1: Arbitrary docKey injection
    expect(
      evaluateFirestoreRule({
        method: 'create',
        path: '/scratch_lottery_store/evil_unlisted_bucket',
        incoming: { payload: [], updatedAt: '2026-12-02T18:00:00.000Z', clientId: 'atk-1' }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #2: Shadow / ghost field injection
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_lottery_store/products',
        incoming: {
          payload: [],
          updatedAt: '2026-12-02T18:00:00.000Z',
          clientId: 'atk-2',
          ghostAdmin: true
        }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #3: Overwriting an existing immutable archive chunk
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_lottery_store/scratch_inventory_tx_v1__arc_1796234678096_0_abcd',
        incoming: { payload: [], updatedAt: '2026-12-02T18:00:00.000Z', clientId: 'atk-3' }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #4: Denial-of-Wallet oversized >1500 array payload
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_lottery_store/scratch_sales_v1',
        incoming: {
          payload: new Array(1501).fill({ id: 'x' }),
          updatedAt: '2026-12-02T18:00:00.000Z',
          clientId: 'atk-4'
        }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #5: Plaintext password leakage on staff account
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_accounts_v1/usr-bra-01',
        existing: { id: 'usr-bra-01', role: 'branch_staff', storeId: 'BRANCH_A' },
        incoming: {
          id: 'usr-bra-01',
          username: 'ma-c1',
          password: 'plaintext-secret',
          role: 'branch_staff',
          storeId: 'BRANCH_A'
        }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #6: Unauthenticated privilege escalation to admin
    expect(
      evaluateFirestoreRule({
        method: 'create',
        path: '/scratch_accounts_v1/evil-admin',
        incoming: { id: 'evil-admin', username: 'hacker', role: 'admin', storeId: 'HQ' }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #7: Deleting statutory 5-year audit log
    expect(
      evaluateFirestoreRule({
        method: 'delete',
        path: '/scratch_audit_logs_v1/audit-1',
        auth: { uid: 'hq-1', email: 'jinyitai08@gmail.com', email_verified: true }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #8: Deleting append-only inventory transaction
    expect(
      evaluateFirestoreRule({
        method: 'delete',
        path: '/scratch_inventory_tx_v1/tx-1',
        auth: { uid: 'hq-1', email: 'jinyitai08@gmail.com', email_verified: true }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #9: Cross-user PII read on /users/{uid}
    expect(
      evaluateFirestoreRule({
        method: 'get',
        path: '/users/uid-victim',
        auth: { uid: 'uid-other', email: 'staff@example.com', email_verified: true }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #10: Email spoofing with email_verified == false
    expect(
      evaluateFirestoreRule({
        method: 'delete',
        path: '/products/prod-1',
        auth: { uid: 'spoof-1', email: 'jinyitai08@gmail.com', email_verified: false }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #11: Terminal state shortcutting (un-voiding a voided sale)
    expect(
      evaluateFirestoreRule({
        method: 'update',
        path: '/scratch_sales_v1/sale-void-1',
        existing: { id: 'sale-void-1', saleNo: 'SAL-1', storeId: 'BRANCH_A', status: 'voided', totalAmount: 500 },
        incoming: { id: 'sale-void-1', saleNo: 'SAL-1', storeId: 'BRANCH_A', status: 'completed', totalAmount: 500 }
      })
    ).toBe('PERMISSION_DENIED');

    // Dirty Dozen #12: Path ID poisoning (>128 chars) & wildcard /test/other probe
    expect(
      evaluateFirestoreRule({
        method: 'get',
        path: `/scratch_accounts_v1/${'a'.repeat(140)}`
      })
    ).toBe('PERMISSION_DENIED');
    expect(evaluateFirestoreRule({ method: 'get', path: '/test/secret_probe' })).toBe('PERMISSION_DENIED');
  });

  it('IMG_5661 除錯：應精準識別 Firestore b815 斷言錯誤，且 SharedCloudStore 對 >400 筆異動分片展開零遺失', async () => {
    const b815Error = new Error(
      'FIRESTORE (12.18.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) CONTEXT: {"ve":-1}'
    );
    expect(isFirestoreInternalAssertionError(b815Error)).toBe(true);
    expect(isFirestoreInternalAssertionError(new Error('Quota exceeded.'))).toBe(false);
    expect(() => recoverFromFirestoreInternalAssertion(b815Error)).not.toThrow();

    // Verify lossless >400-row archive chunk splitting & expansion in SharedCloudStore
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-arc-test-'));
    const dbPath = path.join(tmpDir, 'scratch_db.json');

    // In-memory mock Firestore adapter to verify archive chunk creation & read-back
    const memDocs = new Map<string, Record<string, any>>();
    const mockAdapter = {
      db: {},
      doc: (_db: any, col: string, id: string) => ({ key: `${col}/${id}`, col, id }),
      getDoc: async (ref: any) => ({
        exists: () => memDocs.has(ref.key),
        data: () => memDocs.get(ref.key)
      }),
      getDocFromServer: async (ref: any) => ({
        exists: () => memDocs.has(ref.key),
        data: () => memDocs.get(ref.key)
      }),
      setDoc: async (ref: any, val: any, opts?: { merge?: boolean }) => {
        const prev = opts?.merge ? memDocs.get(ref.key) || {} : {};
        memDocs.set(ref.key, { ...prev, ...val });
      },
      writeBatch: () => {
        const ops: Array<() => void> = [];
        return {
          set: (ref: any, val: any, opts?: { merge?: boolean }) => {
            ops.push(() => {
              const prev = opts?.merge ? memDocs.get(ref.key) || {} : {};
              memDocs.set(ref.key, { ...prev, ...val });
            });
          },
          commit: async () => ops.forEach(fn => fn())
        };
      },
      runTransaction: async (_db: any, updateFn: any) => {
        const staged = new Map<string, Record<string, any>>();
        const tx = {
          get: async (ref: any) => ({
            exists: () => memDocs.has(ref.key),
            data: () => memDocs.get(ref.key)
          }),
          set: (ref: any, val: any, opts?: { merge?: boolean }) => {
            const base = staged.get(ref.key) ?? (opts?.merge ? memDocs.get(ref.key) || {} : {});
            staged.set(ref.key, { ...base, ...val });
          }
        };
        const out = await updateFn(tx);
        for (const [k, v] of staged.entries()) memDocs.set(k, v);
        return out;
      },
      increment: (n: number) => n
    };

    const store = createSharedCloudStore({
      instanceId: 'arc-test-node',
      dbFilePath: dbPath,
      firestoreAdapter: mockAdapter as any
    });

    const totalRows = 620;
    const rows = Array.from({ length: totalRows }, (_, i) => ({
      id: `tx-test-${String(i + 1).padStart(4, '0')}`,
      timestamp: new Date(1796200000000 + i * 1000).toISOString(),
      type: 'PURCHASE_IN',
      storeId: 'BRANCH_A',
      qtyChangeBooks: 0,
      qtyChangeTickets: 1
    }));

    await store.saveSingleDoc('scratch_inventory_tx_v1', rows, {
      clientId: 'arc-test-client',
      allowDestructiveReplace: true
    });

    const mainRaw = memDocs.get('scratch_lottery_store/scratch_inventory_tx_v1');
    expect(Array.isArray(mainRaw?.archives)).toBe(true);
    expect(mainRaw!.archives.length).toBeGreaterThanOrEqual(2);

    const expanded = await store.getSingleDoc('scratch_inventory_tx_v1');
    expect(Array.isArray(expanded.payload)).toBe(true);
    expect(expanded.payload.length).toBe(totalRows);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('IMG_5659 朝富店自主進貨對帳：應清除 tx-po-* 與極短時間雙重觸發重複項，精準對齊 24 本 + 散裝 635 張 (NT$ 485,800)', () => {
    expect(KNOWN_DUPLICATE_INBOUND_TX_IDS.has('tx-1796209750041-iyti')).toBe(true);
    expect(KNOWN_DUPLICATE_INBOUND_TX_IDS.has('tx-1796209750911-soce')).toBe(true);

    const po: PurchaseOrder = {
      id: 'po-c1-1',
      poNumber: 'PO-C1-20261202-01',
      supplierName: '台灣彩券',
      orderDate: '2026-12-02',
      expectedDate: '2026-12-02',
      receivedAt: '2026-12-02T03:00:00.000Z',
      status: 'completed',
      totalBooks: 1,
      totalCostAmount: 18000,
      totalFaceValue: 20000,
      targetStore: 'BRANCH_A',
      items: [
        {
          productId: 'scratch-200-6875',
          gameNo: '5172',
          name: '(200元)猜拳高手',
          denomination: 200,
          barcode: '021891',
          orderBooks: 1,
          receivedBooks: 1,
          bookPrice: 20000,
          unitCost: 18000,
          ticketsPerBook: 100,
          totalValue: 20000,
          scannedBookSerials: ['021891']
        }
      ]
    };

    const txs: InventoryTransaction[] = [
      // Real batch book inbound tx
      {
        id: 'tx-real-book-1',
        timestamp: '2026-12-02T03:00:00.000Z',
        type: 'PURCHASE_IN',
        docNo: 'PO-C1-20261202-01',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '021891',
        bookSerial: '021891',
        qtyChangeBooks: 1,
        qtyChangeTickets: 0,
        balanceBooksAfter: 1,
        balanceTicketsAfter: 0,
        unitCost: 18000,
        unitPrice: 20000,
        totalAmount: 18000,
        operator: '朝富店銷售'
      },
      // Duplicate synthetic tx-po-* row
      {
        id: 'tx-po-po-c1-1-0',
        timestamp: '2026-12-02T03:00:01.000Z',
        type: 'PURCHASE_IN',
        docNo: 'PO-C1-20261202-01',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '021891',
        bookSerial: '021891',
        qtyChangeBooks: 1,
        qtyChangeTickets: 0,
        balanceBooksAfter: 2,
        balanceTicketsAfter: 0,
        unitCost: 18000,
        unitPrice: 20000,
        totalAmount: 18000,
        operator: '系統同步'
      },
      // Real loose ticket scan + 870ms hardware double-trigger bounce
      {
        id: 'tx-1796209750041-keep',
        timestamp: '2026-12-02T03:09:10.041Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-01',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '005517-093',
        bookSerial: '005517',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 1,
        balanceTicketsAfter: 1,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '朝富店銷售'
      },
      {
        id: 'tx-1796209750911-bounce',
        timestamp: '2026-12-02T03:09:10.911Z',
        type: 'PURCHASE_IN',
        docNo: 'LOOSE-C1-02',
        storeId: 'BRANCH_A',
        storeName: '朝富店',
        productId: 'scratch-200-6875',
        gameNo: '5172',
        productName: '(200元)猜拳高手',
        topPrize: '200萬元',
        denomination: 200,
        barcode: '005517-093',
        bookSerial: '005517',
        qtyChangeBooks: 0,
        qtyChangeTickets: 1,
        balanceBooksAfter: 1,
        balanceTicketsAfter: 2,
        unitCost: 180,
        unitPrice: 200,
        totalAmount: 180,
        operator: '朝富店銷售'
      }
    ];

    const dup = findDuplicatedSyntheticInbound([po], txs);
    expect(dup.txIds.has('tx-po-po-c1-1-0')).toBe(true);
    expect(dup.txIds.has('tx-1796209750911-bounce')).toBe(true);
    expect(dup.txIds.has('tx-real-book-1')).toBe(false);
    expect(dup.txIds.has('tx-1796209750041-keep')).toBe(false);

    // Also verify persisted ./data/scratch_db.json matches IMG_5659 exact Chaofu ground truth
    const snapshotPath = path.join(process.cwd(), 'data', 'scratch_db.json');
    if (fs.existsSync(snapshotPath)) {
      const snap = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'));
      const posList: PurchaseOrder[] = snap.documents?.scratch_purchase_orders_v1 || [];
      const txList: InventoryTransaction[] = snap.documents?.scratch_inventory_tx_v1 || [];
      const prods = snap.documents?.scratch_products_v1 || [];
      const prodMap = new Map<string, any>(prods.map((p: any) => [p.id, p]));

      const chaofuPos = posList.filter(p => p.targetStore === 'BRANCH_A' && p.status === 'completed');
      const poBooks = chaofuPos.reduce((s, p) => s + Number(p.totalBooks || 0), 0);
      const poFace = chaofuPos.reduce((s, p) => s + Number(p.totalFaceValue || 0), 0);

      const chaofuLoose = txList.filter(
        t => t.storeId === 'BRANCH_A' && t.type === 'PURCHASE_IN' && Number(t.qtyChangeBooks || 0) === 0 && Number(t.qtyChangeTickets || 0) > 0
      );
      const looseTickets = chaofuLoose.reduce((s, t) => s + Number(t.qtyChangeTickets || 0), 0);
      const looseFace = chaofuLoose.reduce((s, t) => {
        const denom = Number(t.denomination || prodMap.get(t.productId)?.denomination || t.unitPrice || 0);
        return s + Number(t.qtyChangeTickets || 0) * denom;
      }, 0);

      expect(poBooks).toBe(24);
      expect(looseTickets).toBe(635);
      expect(poFace + looseFace).toBe(485800);
    }
  });
});
