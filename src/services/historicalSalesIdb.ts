import { ScratchSale, SoldTicketRecord, StoreId } from '../types';
import { toTaipeiDate } from '../utils/taipeiTime';

export const HISTORICAL_SALES_IDB_NAME = 'scratch_wms_historical_sales_db_v1';
export const HISTORICAL_SALES_IDB_VERSION = 2;
export const STORE_HISTORICAL_SALES = 'historical_sales';
export const STORE_TICKET_SERIAL_LOOKUP = 'ticket_serial_lookup';
export const STORE_MIGRATION_MANIFESTS = 'migration_manifests';
export const STORE_SOLD_TICKETS_LEDGER = 'sold_tickets_ledger';
export const STORE_CHECKOUT_TX_JOURNAL = 'checkout_tx_journal';
export const STORE_REVERSIBLE_BACKUPS = 'reversible_backups';
export const REVERSIBLE_LEGACY_SALES_BACKUP_KEY = 'scratch_wms_sales_legacy_reversible_backup_v1';
export const INCREMENTAL_LEDGER_META_STORAGE_KEY = 'scratch_wms_incremental_ledger_meta_v1';

export interface IndexedHistoricalSaleRecord extends ScratchSale {
  businessDate: string;
  indexedTicketSerials: string[];
}

export interface TicketSerialSaleLookupEntry {
  ticketSerial: string;
  saleId: string;
  storeId: StoreId;
  businessDate: string;
  saleNo: string;
  status: ScratchSale['status'];
}

export interface IndexedSoldTicketLedgerRecord extends SoldTicketRecord {
  ledgerKey: string;
}

export interface CheckoutTxJournalRecord {
  opId: string;
  saleId: string;
  saleNo: string;
  clientTxId?: string;
  storeId: StoreId;
  businessDate: string;
  ticketSerials: string[];
  status:
    | 'local_saved_pending'
    | 'cloud_confirmed'
    | 'cloud_confirmed_local_failed'
    | 'conflict'
    | 'voided';
  cloudCommitted: boolean;
  updatedAt: string;
  errorMessage?: string;
}

export interface ReversibleIdbLedgerBackup {
  backupId: string;
  createdAt: string;
  salesRaw: string;
  soldTicketsRaw: string;
  salesCount: number;
  soldTicketsCount: number;
  totalAmount: number;
}

export interface HistoricalSalesMigrationManifest {
  migrationId: string;
  version: number;
  migratedAt: string;
  batchSize: number;
  batchCount: number;
  beforeCount: number;
  afterCount: number;
  beforeTotalAmount: number;
  afterTotalAmount: number;
  beforeCompletedAmount: number;
  afterCompletedAmount: number;
  beforeTicketSerialCount?: number;
  afterTicketSerialCount?: number;
  beforeSoldTicketsCount?: number;
  afterSoldTicketsCount?: number;
  parityVerified: boolean;
  reversibleBackupKey: string;
  reversibleBackupPresent: boolean;
}

function getIdbFactory(): IDBFactory | undefined {
  if (typeof globalThis !== 'undefined' && (globalThis as any).indexedDB) {
    return (globalThis as any).indexedDB as IDBFactory;
  }
  return undefined;
}

export function isHistoricalSalesIdbAvailable(): boolean {
  return Boolean(getIdbFactory());
}

export function buildSoldTicketLedgerKey(rec: Pick<SoldTicketRecord, 'saleId' | 'saleNo' | 'serial'>): string {
  return `${rec.saleId || rec.saleNo || 'unknown'}::${rec.serial}`;
}

export function extractSaleTicketSerials(sale: ScratchSale): string[] {
  const out = new Set<string>();
  if (Array.isArray(sale.ticketSerials)) {
    for (const s of sale.ticketSerials) {
      const clean = String(s || '').trim();
      if (clean) out.add(clean);
    }
  }
  for (const item of sale.items || []) {
    if (!item) continue;
    if (item.ticketSerial) {
      const clean = String(item.ticketSerial).trim();
      if (clean) out.add(clean);
    }
    if (Array.isArray(item.ticketSerials)) {
      for (const ts of item.ticketSerials) {
        const clean = String(ts || '').trim();
        if (clean) out.add(clean);
      }
    }
  }
  return Array.from(out);
}

function computeSalesSummary(sales: ScratchSale[]): {
  count: number;
  totalAmount: number;
  completedAmount: number;
} {
  let count = 0;
  let totalAmount = 0;
  let completedAmount = 0;
  for (const s of sales) {
    if (!s || !s.id) continue;
    count += 1;
    const amt = Number.isFinite(Number(s.totalAmount)) ? Math.round(Number(s.totalAmount)) : 0;
    totalAmount += amt;
    if (s.status !== 'voided') {
      completedAmount += amt;
    }
  }
  return { count, totalAmount, completedAmount };
}

function resolveBusinessDateForSale(sale: ScratchSale): string {
  return toTaipeiDate(sale.saleDate || '') || String(sale.saleDate || '').slice(0, 10) || '1970-01-01';
}

function openHistoricalSalesDb(): Promise<IDBDatabase> {
  const idb = getIdbFactory();
  if (!idb) {
    return Promise.reject(new Error('HISTORICAL_SALES_IDB_UNAVAILABLE'));
  }
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open(HISTORICAL_SALES_IDB_NAME, HISTORICAL_SALES_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_HISTORICAL_SALES)) {
        const saleStore = db.createObjectStore(STORE_HISTORICAL_SALES, { keyPath: 'id' });
        saleStore.createIndex('by_storeId', 'storeId', { unique: false });
        saleStore.createIndex('by_businessDate', 'businessDate', { unique: false });
        saleStore.createIndex('by_store_date', ['storeId', 'businessDate'], { unique: false });
        saleStore.createIndex('by_saleNo', 'saleNo', { unique: false });
        saleStore.createIndex('by_clientTxId', 'clientTxId', { unique: false });
      } else if (req.transaction) {
        const saleStore = req.transaction.objectStore(STORE_HISTORICAL_SALES);
        if (!saleStore.indexNames.contains('by_storeId')) {
          saleStore.createIndex('by_storeId', 'storeId', { unique: false });
        }
        if (!saleStore.indexNames.contains('by_businessDate')) {
          saleStore.createIndex('by_businessDate', 'businessDate', { unique: false });
        }
        if (!saleStore.indexNames.contains('by_store_date')) {
          saleStore.createIndex('by_store_date', ['storeId', 'businessDate'], { unique: false });
        }
        if (!saleStore.indexNames.contains('by_saleNo')) {
          saleStore.createIndex('by_saleNo', 'saleNo', { unique: false });
        }
        if (!saleStore.indexNames.contains('by_clientTxId')) {
          saleStore.createIndex('by_clientTxId', 'clientTxId', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains(STORE_TICKET_SERIAL_LOOKUP)) {
        const lookupStore = db.createObjectStore(STORE_TICKET_SERIAL_LOOKUP, {
          keyPath: ['ticketSerial', 'saleId']
        });
        lookupStore.createIndex('by_ticketSerial', 'ticketSerial', { unique: false });
        lookupStore.createIndex('by_saleId', 'saleId', { unique: false });
      } else if (req.transaction) {
        const lookupStore = req.transaction.objectStore(STORE_TICKET_SERIAL_LOOKUP);
        if (!lookupStore.indexNames.contains('by_ticketSerial')) {
          lookupStore.createIndex('by_ticketSerial', 'ticketSerial', { unique: false });
        }
        if (!lookupStore.indexNames.contains('by_saleId')) {
          lookupStore.createIndex('by_saleId', 'saleId', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains(STORE_MIGRATION_MANIFESTS)) {
        db.createObjectStore(STORE_MIGRATION_MANIFESTS, { keyPath: 'migrationId' });
      }

      if (!db.objectStoreNames.contains(STORE_SOLD_TICKETS_LEDGER)) {
        const soldStore = db.createObjectStore(STORE_SOLD_TICKETS_LEDGER, { keyPath: 'ledgerKey' });
        soldStore.createIndex('by_serial', 'serial', { unique: false });
        soldStore.createIndex('by_rawBarcode', 'rawBarcode', { unique: false });
        soldStore.createIndex('by_saleId', 'saleId', { unique: false });
        soldStore.createIndex('by_storeId', 'storeId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_CHECKOUT_TX_JOURNAL)) {
        const txStore = db.createObjectStore(STORE_CHECKOUT_TX_JOURNAL, { keyPath: 'opId' });
        txStore.createIndex('by_saleId', 'saleId', { unique: false });
        txStore.createIndex('by_status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_REVERSIBLE_BACKUPS)) {
        db.createObjectStore(STORE_REVERSIBLE_BACKUPS, { keyPath: 'backupId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('HISTORICAL_SALES_IDB_OPEN_FAILED'));
  });
}

function runIdbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB_REQUEST_FAILED'));
  });
}

function waitTxComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IDB_TX_ERROR'));
    tx.onabort = () => reject(tx.error || new Error('IDB_TX_ABORTED'));
  });
}

/**
 * 單筆結帳原子增量寫入 IndexedDB：
 * 同一本機交易內僅持久化「本次成交單據、已售票號、票號查核索引、交易狀態 (opId)」，
 * 絕不重寫整份歷史銷售或已售票號陣列。
 */
export async function persistCheckoutDeltaToIdbAtomic(params: {
  sale: ScratchSale;
  soldRecords: SoldTicketRecord[];
  txJournal: CheckoutTxJournalRecord;
}): Promise<void> {
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction(
      [
        STORE_HISTORICAL_SALES,
        STORE_TICKET_SERIAL_LOOKUP,
        STORE_SOLD_TICKETS_LEDGER,
        STORE_CHECKOUT_TX_JOURNAL
      ],
      'readwrite'
    );
    const saleStore = tx.objectStore(STORE_HISTORICAL_SALES);
    const lookupStore = tx.objectStore(STORE_TICKET_SERIAL_LOOKUP);
    const soldStore = tx.objectStore(STORE_SOLD_TICKETS_LEDGER);
    const journalStore = tx.objectStore(STORE_CHECKOUT_TX_JOURNAL);

    const businessDate = resolveBusinessDateForSale(params.sale);
    const serials = extractSaleTicketSerials(params.sale);
    const indexedSale: IndexedHistoricalSaleRecord = {
      ...params.sale,
      businessDate,
      indexedTicketSerials: serials
    };
    saleStore.put(indexedSale);

    for (const ts of serials) {
      const lookupEntry: TicketSerialSaleLookupEntry = {
        ticketSerial: ts,
        saleId: params.sale.id,
        storeId: params.sale.storeId,
        businessDate,
        saleNo: params.sale.saleNo,
        status: params.sale.status
      };
      lookupStore.put(lookupEntry);
    }

    for (const rec of params.soldRecords) {
      if (!rec || !rec.serial) continue;
      const ledgerRow: IndexedSoldTicketLedgerRecord = {
        ...rec,
        ledgerKey: buildSoldTicketLedgerKey(rec)
      };
      soldStore.put(ledgerRow);
    }

    journalStore.put({
      ...params.txJournal,
      businessDate
    });

    await waitTxComplete(tx);
  } finally {
    db.close();
  }
}

/**
 * 作廢／改帳／遠端單筆差異原子更新 IndexedDB（只更新受影響的單據、票號與交易日誌）
 */
export async function persistSaleUpdateDeltaToIdbAtomic(params: {
  sales: ScratchSale[];
  soldRecords?: SoldTicketRecord[];
  txJournal?: CheckoutTxJournalRecord;
}): Promise<void> {
  if (
    (!params.sales || params.sales.length === 0) &&
    (!params.soldRecords || params.soldRecords.length === 0) &&
    !params.txJournal
  ) {
    return;
  }
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction(
      [
        STORE_HISTORICAL_SALES,
        STORE_TICKET_SERIAL_LOOKUP,
        STORE_SOLD_TICKETS_LEDGER,
        STORE_CHECKOUT_TX_JOURNAL
      ],
      'readwrite'
    );
    const saleStore = tx.objectStore(STORE_HISTORICAL_SALES);
    const lookupStore = tx.objectStore(STORE_TICKET_SERIAL_LOOKUP);
    const soldStore = tx.objectStore(STORE_SOLD_TICKETS_LEDGER);
    const journalStore = tx.objectStore(STORE_CHECKOUT_TX_JOURNAL);

    for (const sale of params.sales || []) {
      if (!sale || !sale.id) continue;
      const businessDate = resolveBusinessDateForSale(sale);
      const serials = extractSaleTicketSerials(sale);
      const indexedSale: IndexedHistoricalSaleRecord = {
        ...sale,
        businessDate,
        indexedTicketSerials: serials
      };
      saleStore.put(indexedSale);
      for (const ts of serials) {
        lookupStore.put({
          ticketSerial: ts,
          saleId: sale.id,
          storeId: sale.storeId,
          businessDate,
          saleNo: sale.saleNo,
          status: sale.status
        } satisfies TicketSerialSaleLookupEntry);
      }
    }

    for (const rec of params.soldRecords || []) {
      if (!rec || !rec.serial) continue;
      soldStore.put({
        ...rec,
        ledgerKey: buildSoldTicketLedgerKey(rec)
      } satisfies IndexedSoldTicketLedgerRecord);
    }

    if (params.txJournal) {
      journalStore.put(params.txJournal);
    }

    await waitTxComplete(tx);
  } finally {
    db.close();
  }
}

export async function upsertCheckoutTxJournalIdb(journal: CheckoutTxJournalRecord): Promise<void> {
  if (!isHistoricalSalesIdbAvailable()) return;
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction([STORE_CHECKOUT_TX_JOURNAL], 'readwrite');
    tx.objectStore(STORE_CHECKOUT_TX_JOURNAL).put(journal);
    await waitTxComplete(tx);
  } finally {
    db.close();
  }
}

export async function getAllCheckoutTxJournalsFromIdb(): Promise<CheckoutTxJournalRecord[]> {
  if (!isHistoricalSalesIdbAvailable()) return [];
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction([STORE_CHECKOUT_TX_JOURNAL], 'readonly');
    const req = tx.objectStore(STORE_CHECKOUT_TX_JOURNAL).getAll();
    const txDone = waitTxComplete(tx);
    const rows = await runIdbRequest<CheckoutTxJournalRecord[]>(req);
    await txDone;
    return Array.isArray(rows) ? rows : [];
  } finally {
    db.close();
  }
}

export async function loadAllSalesAndSoldTicketsFromIdb(): Promise<{
  ok: boolean;
  sales: IndexedHistoricalSaleRecord[];
  soldTickets: SoldTicketRecord[];
}> {
  if (!isHistoricalSalesIdbAvailable()) {
    return { ok: false, sales: [], soldTickets: [] };
  }
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction([STORE_HISTORICAL_SALES, STORE_SOLD_TICKETS_LEDGER], 'readonly');
    const salesReq = tx.objectStore(STORE_HISTORICAL_SALES).getAll();
    const soldReq = tx.objectStore(STORE_SOLD_TICKETS_LEDGER).getAll();
    const txDone = waitTxComplete(tx);
    const [salesRows, soldRows] = await Promise.all([
      runIdbRequest<IndexedHistoricalSaleRecord[]>(salesReq),
      runIdbRequest<IndexedSoldTicketLedgerRecord[]>(soldReq)
    ]);
    await txDone;
    const sales = (Array.isArray(salesRows) ? salesRows : []).filter(s => Boolean(s && s.id));
    sales.sort((a, b) => String(b.saleDate || '').localeCompare(String(a.saleDate || '')));
    const soldTickets: SoldTicketRecord[] = (Array.isArray(soldRows) ? soldRows : [])
      .filter(r => Boolean(r && r.serial))
      .map(({ ledgerKey: _lk, ...rest }) => rest);
    return { ok: true, sales, soldTickets };
  } finally {
    db.close();
  }
}

/**
 * 分批將銷售單與已售票號完整移轉至 IndexedDB 增量帳本，
 * 逐項強制核對「總筆數、總金額、有效成交金額、票號索引數、已售票號數」全數零差額，
 * 並於 IndexedDB `reversible_backups` 保留完整可逆備份（不佔用 5MB localStorage 額度）。
 */
export async function migrateSalesAndSoldTicketsToIdbVerified(params: {
  sales: ScratchSale[];
  soldTickets: SoldTicketRecord[];
  batchSize?: number;
  rawSalesBefore?: string | null;
  rawSoldBefore?: string | null;
}): Promise<{
  ok: boolean;
  manifest?: HistoricalSalesMigrationManifest;
  errorCode?: string;
  message: string;
}> {
  if (!isHistoricalSalesIdbAvailable()) {
    return {
      ok: false,
      errorCode: 'INDEXED_DB_UNAVAILABLE',
      message: '目前執行環境不支援 IndexedDB，維持既有本機資料不作變更。'
    };
  }

  const cleanSales = (Array.isArray(params.sales) ? params.sales : []).filter(
    s => Boolean(s && typeof s === 'object' && s.id)
  );
  const cleanSold = (Array.isArray(params.soldTickets) ? params.soldTickets : []).filter(
    r => Boolean(r && typeof r === 'object' && r.serial)
  );
  const batchSize = Math.max(50, Math.min(2500, params.batchSize ?? 1000));
  const beforeSummary = computeSalesSummary(cleanSales);

  const expectedLookupPairs = new Set<string>();
  for (const s of cleanSales) {
    for (const ts of extractSaleTicketSerials(s)) {
      expectedLookupPairs.add(`${ts}::${s.id}`);
    }
  }
  const expectedSoldKeys = new Set<string>();
  for (const st of cleanSold) {
    expectedSoldKeys.add(buildSoldTicketLedgerKey(st));
  }

  const db = await openHistoricalSalesDb();
  try {
    // 1. 若尚未存在可逆備份，先保存移轉前完整原始字串至 IndexedDB reversible_backups
    const backupCheckTx = db.transaction([STORE_REVERSIBLE_BACKUPS], 'readonly');
    const backupCheckReq = backupCheckTx.objectStore(STORE_REVERSIBLE_BACKUPS).get('incremental_ledger_v1');
    const backupCheckDone = waitTxComplete(backupCheckTx);
    const existingBackup = await runIdbRequest<ReversibleIdbLedgerBackup | undefined>(backupCheckReq);
    await backupCheckDone;

    if (!existingBackup) {
      const backupWriteTx = db.transaction([STORE_REVERSIBLE_BACKUPS], 'readwrite');
      const backupPayload: ReversibleIdbLedgerBackup = {
        backupId: 'incremental_ledger_v1',
        createdAt: new Date().toISOString(),
        salesRaw: typeof params.rawSalesBefore === 'string' ? params.rawSalesBefore : JSON.stringify(cleanSales),
        soldTicketsRaw: typeof params.rawSoldBefore === 'string' ? params.rawSoldBefore : JSON.stringify(cleanSold),
        salesCount: beforeSummary.count,
        soldTicketsCount: cleanSold.length,
        totalAmount: beforeSummary.totalAmount
      };
      backupWriteTx.objectStore(STORE_REVERSIBLE_BACKUPS).put(backupPayload);
      await waitTxComplete(backupWriteTx);
    }

    // 2. 分批寫入銷售單與票號查核索引
    let batchCount = 0;
    for (let offset = 0; offset < cleanSales.length; offset += batchSize) {
      const slice = cleanSales.slice(offset, offset + batchSize);
      const tx = db.transaction([STORE_HISTORICAL_SALES, STORE_TICKET_SERIAL_LOOKUP], 'readwrite');
      const saleStore = tx.objectStore(STORE_HISTORICAL_SALES);
      const lookupStore = tx.objectStore(STORE_TICKET_SERIAL_LOOKUP);
      for (const sale of slice) {
        const businessDate = resolveBusinessDateForSale(sale);
        const serials = extractSaleTicketSerials(sale);
        saleStore.put({
          ...sale,
          businessDate,
          indexedTicketSerials: serials
        } satisfies IndexedHistoricalSaleRecord);
        for (const ts of serials) {
          lookupStore.put({
            ticketSerial: ts,
            saleId: sale.id,
            storeId: sale.storeId,
            businessDate,
            saleNo: sale.saleNo,
            status: sale.status
          } satisfies TicketSerialSaleLookupEntry);
        }
      }
      await waitTxComplete(tx);
      batchCount += 1;
    }

    // 3. 分批寫入已售票號清冊
    for (let offset = 0; offset < cleanSold.length; offset += batchSize) {
      const slice = cleanSold.slice(offset, offset + batchSize);
      const tx = db.transaction([STORE_SOLD_TICKETS_LEDGER], 'readwrite');
      const soldStore = tx.objectStore(STORE_SOLD_TICKETS_LEDGER);
      for (const rec of slice) {
        soldStore.put({
          ...rec,
          ledgerKey: buildSoldTicketLedgerKey(rec)
        } satisfies IndexedSoldTicketLedgerRecord);
      }
      await waitTxComplete(tx);
      batchCount += 1;
    }

    // 4. 全量回讀驗證筆數、總金額、有效成交金額與票號數
    const verifyTx = db.transaction(
      [
        STORE_HISTORICAL_SALES,
        STORE_TICKET_SERIAL_LOOKUP,
        STORE_SOLD_TICKETS_LEDGER,
        STORE_MIGRATION_MANIFESTS
      ],
      'readonly'
    );
    const salesAllReq = verifyTx.objectStore(STORE_HISTORICAL_SALES).getAll();
    const lookupsAllReq = verifyTx.objectStore(STORE_TICKET_SERIAL_LOOKUP).getAll();
    const soldAllReq = verifyTx.objectStore(STORE_SOLD_TICKETS_LEDGER).getAll();
    const manifestsAllReq = verifyTx.objectStore(STORE_MIGRATION_MANIFESTS).getAll();
    const verifyDone = waitTxComplete(verifyTx);
    const [allIdbSales, allLookups, allIdbSold, existingManifests] = await Promise.all([
      runIdbRequest<IndexedHistoricalSaleRecord[]>(salesAllReq),
      runIdbRequest<TicketSerialSaleLookupEntry[]>(lookupsAllReq),
      runIdbRequest<IndexedSoldTicketLedgerRecord[]>(soldAllReq),
      runIdbRequest<HistoricalSalesMigrationManifest[]>(manifestsAllReq)
    ]);
    await verifyDone;

    const migratedIdSet = new Set(cleanSales.map(s => s.id));
    const matchedSales = (Array.isArray(allIdbSales) ? allIdbSales : []).filter(s => migratedIdSet.has(s.id));
    const afterSummary = computeSalesSummary(matchedSales);

    const actualLookupPairs = new Set<string>();
    for (const l of Array.isArray(allLookups) ? allLookups : []) {
      if (l && migratedIdSet.has(l.saleId)) {
        actualLookupPairs.add(`${l.ticketSerial}::${l.saleId}`);
      }
    }
    const actualSoldKeys = new Set<string>();
    for (const r of Array.isArray(allIdbSold) ? allIdbSold : []) {
      if (r && r.ledgerKey && expectedSoldKeys.has(r.ledgerKey)) {
        actualSoldKeys.add(r.ledgerKey);
      }
    }

    const parityVerified =
      afterSummary.count === beforeSummary.count &&
      afterSummary.totalAmount === beforeSummary.totalAmount &&
      afterSummary.completedAmount === beforeSummary.completedAmount &&
      actualLookupPairs.size === expectedLookupPairs.size &&
      actualSoldKeys.size === expectedSoldKeys.size;

    if (!parityVerified) {
      return {
        ok: false,
        errorCode: 'MIGRATION_PARITY_MISMATCH',
        message: `IndexedDB 增量帳本移轉核對不一致（銷售筆數 ${beforeSummary.count}->${afterSummary.count}，金額 $${beforeSummary.totalAmount}->$${afterSummary.totalAmount}，票號索引 ${expectedLookupPairs.size}->${actualLookupPairs.size}，已售清冊 ${expectedSoldKeys.size}->${actualSoldKeys.size}），已中止縮減舊快取並完整保留原始資料。`
      };
    }

    const version = (Array.isArray(existingManifests) ? existingManifests.length : 0) + 1;
    const manifest: HistoricalSalesMigrationManifest = {
      migrationId: `inc-ledger-mig-v${version}-${Date.now()}`,
      version,
      migratedAt: new Date().toISOString(),
      batchSize,
      batchCount,
      beforeCount: beforeSummary.count,
      afterCount: afterSummary.count,
      beforeTotalAmount: beforeSummary.totalAmount,
      afterTotalAmount: afterSummary.totalAmount,
      beforeCompletedAmount: beforeSummary.completedAmount,
      afterCompletedAmount: afterSummary.completedAmount,
      beforeTicketSerialCount: expectedLookupPairs.size,
      afterTicketSerialCount: actualLookupPairs.size,
      beforeSoldTicketsCount: expectedSoldKeys.size,
      afterSoldTicketsCount: actualSoldKeys.size,
      parityVerified: true,
      reversibleBackupKey: 'idb:reversible_backups/incremental_ledger_v1',
      reversibleBackupPresent: true
    };

    const manifestTx = db.transaction([STORE_MIGRATION_MANIFESTS], 'readwrite');
    manifestTx.objectStore(STORE_MIGRATION_MANIFESTS).put(manifest);
    await waitTxComplete(manifestTx);

    return {
      ok: true,
      manifest,
      message: `已完成 ${afterSummary.count} 筆銷售與 ${actualSoldKeys.size} 筆票號分批移轉核對（總金額 NT$ ${afterSummary.totalAmount.toLocaleString()} 零差額）。`
    };
  } finally {
    db.close();
  }
}

/**
 * 將歷史銷售明細分批移轉/鏡像至 IndexedDB（支援以店別、營業日、票號查詢），
 * 移轉前後強制核對筆數與總金額，並完整保留可回復舊資料備份。
 */
export async function migrateHistoricalSalesToIndexedDbInBatches(options?: {
  salesStorageKey?: string;
  batchSize?: number;
  hotRetentionDays?: number;
  archiveColdFromLocalStorage?: boolean;
}): Promise<{
  ok: boolean;
  manifest?: HistoricalSalesMigrationManifest;
  errorCode?: string;
  message: string;
}> {
  const salesKey = options?.salesStorageKey || 'scratch_wms_sales';
  const batchSize = Math.max(10, Math.min(2000, options?.batchSize ?? 250));
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;

  if (!storage) {
    return {
      ok: false,
      errorCode: 'LOCAL_STORAGE_UNAVAILABLE',
      message: '本機儲存不可用，無法執行歷史銷售明細移轉。'
    };
  }
  if (!isHistoricalSalesIdbAvailable()) {
    return {
      ok: false,
      errorCode: 'INDEXED_DB_UNAVAILABLE',
      message: '目前執行環境不支援 IndexedDB，已保留既有本機銷售資料不作變更。'
    };
  }

  const rawBefore = storage.getItem(salesKey) || '[]';
  let parsedSales: ScratchSale[];
  try {
    const parsed = JSON.parse(rawBefore);
    parsedSales = Array.isArray(parsed) ? parsed.filter(s => s && typeof s === 'object' && s.id) : [];
  } catch {
    return {
      ok: false,
      errorCode: 'CORRUPTED_SOURCE_SALES_JSON',
      message: '原始銷售明細 JSON 解析失敗，已中止移轉並保留原資料。'
    };
  }

  const beforeSummary = computeSalesSummary(parsedSales);
  const expectedLookupPairs = new Set<string>();
  for (const s of parsedSales) {
    for (const ts of extractSaleTicketSerials(s)) {
      expectedLookupPairs.add(`${ts}::${s.id}`);
    }
  }

  // 先寫入可回復舊資料快照（若尚未存在舊備份則完整保存移轉前原始字串）
  if (storage.getItem(REVERSIBLE_LEGACY_SALES_BACKUP_KEY) === null) {
    try {
      storage.setItem(REVERSIBLE_LEGACY_SALES_BACKUP_KEY, rawBefore);
    } catch {
      // 若 localStorage 額度不足，稍後仍會保存於 IndexedDB reversible_backups
    }
  }

  const db = await openHistoricalSalesDb();
  try {
    const backupTx = db.transaction([STORE_REVERSIBLE_BACKUPS], 'readwrite');
    backupTx.objectStore(STORE_REVERSIBLE_BACKUPS).put({
      backupId: 'legacy_sales_migration_v1',
      createdAt: new Date().toISOString(),
      salesRaw: rawBefore,
      soldTicketsRaw: storage.getItem('scratch_wms_sold_tickets') || '[]',
      salesCount: beforeSummary.count,
      soldTicketsCount: 0,
      totalAmount: beforeSummary.totalAmount
    } satisfies ReversibleIdbLedgerBackup);
    await waitTxComplete(backupTx);

    let batchCount = 0;
    for (let offset = 0; offset < parsedSales.length; offset += batchSize) {
      const slice = parsedSales.slice(offset, offset + batchSize);
      const tx = db.transaction([STORE_HISTORICAL_SALES, STORE_TICKET_SERIAL_LOOKUP], 'readwrite');
      const saleStore = tx.objectStore(STORE_HISTORICAL_SALES);
      const lookupStore = tx.objectStore(STORE_TICKET_SERIAL_LOOKUP);

      for (const sale of slice) {
        const businessDate = resolveBusinessDateForSale(sale);
        const serials = extractSaleTicketSerials(sale);
        const record: IndexedHistoricalSaleRecord = {
          ...sale,
          businessDate,
          indexedTicketSerials: serials
        };
        saleStore.put(record);
        for (const ts of serials) {
          const entry: TicketSerialSaleLookupEntry = {
            ticketSerial: ts,
            saleId: sale.id,
            storeId: sale.storeId,
            businessDate,
            saleNo: sale.saleNo,
            status: sale.status
          };
          lookupStore.put(entry);
        }
      }
      await waitTxComplete(tx);
      batchCount += 1;
    }

    // 移轉後讀取 IndexedDB 全量核對筆數、金額與票號索引
    const verifyTx = db.transaction(
      [STORE_HISTORICAL_SALES, STORE_TICKET_SERIAL_LOOKUP, STORE_MIGRATION_MANIFESTS],
      'readonly'
    );
    const salesAllReq = verifyTx.objectStore(STORE_HISTORICAL_SALES).getAll();
    const lookupsAllReq = verifyTx.objectStore(STORE_TICKET_SERIAL_LOOKUP).getAll();
    const manifestsAllReq = verifyTx.objectStore(STORE_MIGRATION_MANIFESTS).getAll();
    const verifyDone = waitTxComplete(verifyTx);
    const [allIdbSales, allLookups, existingManifests] = await Promise.all([
      runIdbRequest<IndexedHistoricalSaleRecord[]>(salesAllReq),
      runIdbRequest<TicketSerialSaleLookupEntry[]>(lookupsAllReq),
      runIdbRequest<HistoricalSalesMigrationManifest[]>(manifestsAllReq)
    ]);
    await verifyDone;

    const migratedIdSet = new Set(parsedSales.map(s => s.id));
    const matchedMigrated = (Array.isArray(allIdbSales) ? allIdbSales : []).filter(s => migratedIdSet.has(s.id));
    const afterSummary = computeSalesSummary(matchedMigrated);
    const actualLookupPairs = new Set<string>();
    for (const l of Array.isArray(allLookups) ? allLookups : []) {
      if (l && migratedIdSet.has(l.saleId)) {
        actualLookupPairs.add(`${l.ticketSerial}::${l.saleId}`);
      }
    }

    const parityVerified =
      afterSummary.count === beforeSummary.count &&
      afterSummary.totalAmount === beforeSummary.totalAmount &&
      afterSummary.completedAmount === beforeSummary.completedAmount &&
      actualLookupPairs.size === expectedLookupPairs.size;

    if (!parityVerified) {
      return {
        ok: false,
        errorCode: 'MIGRATION_PARITY_MISMATCH',
        message: `歷史銷售移轉前後筆數、金額或票號不一致（前：${beforeSummary.count} 筆 / $${beforeSummary.totalAmount}；後：${afterSummary.count} 筆 / $${afterSummary.totalAmount}），已中止切換並保留原始本機資料。`
      };
    }

    if (options?.archiveColdFromLocalStorage && typeof options.hotRetentionDays === 'number' && options.hotRetentionDays > 0) {
      const cutoffMs = Date.now() - options.hotRetentionDays * 86_400_000;
      const hotSales = parsedSales.filter(s => {
        const ms = Date.parse(s.saleDate || '');
        return !Number.isFinite(ms) || ms >= cutoffMs;
      });
      storage.setItem(salesKey, JSON.stringify(hotSales));
    }

    const version = (Array.isArray(existingManifests) ? existingManifests.length : 0) + 1;
    const manifest: HistoricalSalesMigrationManifest = {
      migrationId: `hist-sales-mig-v${version}-${Date.now()}`,
      version,
      migratedAt: new Date().toISOString(),
      batchSize,
      batchCount,
      beforeCount: beforeSummary.count,
      afterCount: afterSummary.count,
      beforeTotalAmount: beforeSummary.totalAmount,
      afterTotalAmount: afterSummary.totalAmount,
      beforeCompletedAmount: beforeSummary.completedAmount,
      afterCompletedAmount: afterSummary.completedAmount,
      beforeTicketSerialCount: expectedLookupPairs.size,
      afterTicketSerialCount: actualLookupPairs.size,
      parityVerified: true,
      reversibleBackupKey: REVERSIBLE_LEGACY_SALES_BACKUP_KEY,
      reversibleBackupPresent: true
    };

    const manifestTx = db.transaction([STORE_MIGRATION_MANIFESTS], 'readwrite');
    manifestTx.objectStore(STORE_MIGRATION_MANIFESTS).put(manifest);
    await waitTxComplete(manifestTx);

    return {
      ok: true,
      manifest,
      message: `已完成 ${afterSummary.count} 筆歷史銷售明細分批移轉至 IndexedDB（共 ${batchCount} 批，總金額 NT$ ${afterSummary.totalAmount.toLocaleString()} 核對零差額，舊資料可隨時回復）。`
    };
  } finally {
    db.close();
  }
}

/**
 * 從 IndexedDB 依「店別、營業日、saleId、票號」查詢歷史銷售明細
 */
export async function queryHistoricalSalesFromIdb(query: {
  storeId?: StoreId;
  businessDate?: string;
  saleId?: string;
  ticketSerial?: string;
  includeVoided?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{
  ok: boolean;
  items: IndexedHistoricalSaleRecord[];
  totalCount: number;
  totalAmount: number;
}> {
  if (!isHistoricalSalesIdbAvailable()) {
    return { ok: false, items: [], totalCount: 0, totalAmount: 0 };
  }
  const db = await openHistoricalSalesDb();
  try {
    const tx = db.transaction([STORE_HISTORICAL_SALES, STORE_TICKET_SERIAL_LOOKUP], 'readonly');
    const saleStore = tx.objectStore(STORE_HISTORICAL_SALES);
    const lookupStore = tx.objectStore(STORE_TICKET_SERIAL_LOOKUP);

    let candidates: IndexedHistoricalSaleRecord[] = [];
    const cleanSaleId = String(query.saleId || '').trim();
    const cleanSerial = String(query.ticketSerial || '').trim();

    if (cleanSaleId) {
      const req = saleStore.get(cleanSaleId);
      const txDone = waitTxComplete(tx);
      const direct = await runIdbRequest<IndexedHistoricalSaleRecord | undefined>(req);
      await txDone;
      candidates = direct ? [direct] : [];
    } else if (cleanSerial) {
      let lookupHits: TicketSerialSaleLookupEntry[] = [];
      if (lookupStore.indexNames.contains('by_ticketSerial')) {
        const idx = lookupStore.index('by_ticketSerial');
        if (typeof (idx as any).getAll === 'function') {
          const req = (idx as any).getAll(cleanSerial);
          const txDone = waitTxComplete(tx);
          lookupHits = await runIdbRequest<TicketSerialSaleLookupEntry[]>(req);
          await txDone;
        }
      }
      if (!Array.isArray(lookupHits) || lookupHits.length === 0) {
        const txAllL = db.transaction([STORE_TICKET_SERIAL_LOOKUP], 'readonly');
        const req = txAllL.objectStore(STORE_TICKET_SERIAL_LOOKUP).getAll();
        const txAllLDone = waitTxComplete(txAllL);
        const allLookups = await runIdbRequest<TicketSerialSaleLookupEntry[]>(req);
        await txAllLDone;
        lookupHits = (Array.isArray(allLookups) ? allLookups : []).filter(e => e.ticketSerial === cleanSerial);
      }
      const uniqueIds = Array.from(new Set(lookupHits.map(h => h.saleId)));
      if (uniqueIds.length > 0) {
        const txFetch = db.transaction([STORE_HISTORICAL_SALES], 'readonly');
        const sStore = txFetch.objectStore(STORE_HISTORICAL_SALES);
        const reqs = uniqueIds.map(id => sStore.get(id));
        const txFetchDone = waitTxComplete(txFetch);
        const fetched = await Promise.all(
          reqs.map(r => runIdbRequest<IndexedHistoricalSaleRecord | undefined>(r))
        );
        await txFetchDone;
        candidates = fetched.filter((x): x is IndexedHistoricalSaleRecord => Boolean(x));
      }
    } else if (query.storeId && query.businessDate && saleStore.indexNames.contains('by_store_date')) {
      const idx = saleStore.index('by_store_date');
      if (typeof (idx as any).getAll === 'function') {
        const req = (idx as any).getAll([query.storeId, query.businessDate]);
        const txDone = waitTxComplete(tx);
        candidates = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
      } else {
        const req = saleStore.getAll();
        const txDone = waitTxComplete(tx);
        const all = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
        candidates = (Array.isArray(all) ? all : []).filter(
          s => s.storeId === query.storeId && s.businessDate === query.businessDate
        );
      }
    } else if (query.storeId && saleStore.indexNames.contains('by_storeId')) {
      const idx = saleStore.index('by_storeId');
      if (typeof (idx as any).getAll === 'function') {
        const req = (idx as any).getAll(query.storeId);
        const txDone = waitTxComplete(tx);
        candidates = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
      } else {
        const req = saleStore.getAll();
        const txDone = waitTxComplete(tx);
        const all = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
        candidates = (Array.isArray(all) ? all : []).filter(s => s.storeId === query.storeId);
      }
    } else if (query.businessDate && saleStore.indexNames.contains('by_businessDate')) {
      const idx = saleStore.index('by_businessDate');
      if (typeof (idx as any).getAll === 'function') {
        const req = (idx as any).getAll(query.businessDate);
        const txDone = waitTxComplete(tx);
        candidates = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
      } else {
        const req = saleStore.getAll();
        const txDone = waitTxComplete(tx);
        const all = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
        await txDone;
        candidates = (Array.isArray(all) ? all : []).filter(s => s.businessDate === query.businessDate);
      }
    } else {
      const req = saleStore.getAll();
      const txDone = waitTxComplete(tx);
      candidates = await runIdbRequest<IndexedHistoricalSaleRecord[]>(req);
      await txDone;
    }

    let filtered = Array.isArray(candidates) ? candidates : [];
    if (query.storeId) {
      filtered = filtered.filter(s => s.storeId === query.storeId);
    }
    if (query.businessDate) {
      filtered = filtered.filter(s => s.businessDate === query.businessDate);
    }
    if (query.includeVoided === false) {
      filtered = filtered.filter(s => s.status !== 'voided');
    }

    filtered.sort((a, b) => String(b.saleDate || '').localeCompare(String(a.saleDate || '')));
    const totalAmount = filtered.reduce(
      (sum, s) => sum + (Number.isFinite(Number(s.totalAmount)) ? Math.round(Number(s.totalAmount)) : 0),
      0
    );
    const offset = Math.max(0, query.offset ?? 0);
    const limit = query.limit && query.limit > 0 ? query.limit : filtered.length;
    return {
      ok: true,
      items: filtered.slice(offset, offset + limit),
      totalCount: filtered.length,
      totalAmount
    };
  } finally {
    db.close();
  }
}

/**
 * 回復可逆舊版銷售資料備份，並核對回復後筆數與金額零流失
 */
export async function rollbackHistoricalSalesMigration(options?: {
  salesStorageKey?: string;
  soldTicketsStorageKey?: string;
  removeBackupAfterRestore?: boolean;
}): Promise<{
  ok: boolean;
  restoredCount: number;
  restoredTotalAmount: number;
  errorCode?: string;
  message: string;
}> {
  const salesKey = options?.salesStorageKey || 'scratch_wms_sales';
  const soldKey = options?.soldTicketsStorageKey || 'scratch_wms_sold_tickets';
  const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
  if (!storage) {
    return {
      ok: false,
      restoredCount: 0,
      restoredTotalAmount: 0,
      errorCode: 'LOCAL_STORAGE_UNAVAILABLE',
      message: '本機儲存不可用，無法執行回復。'
    };
  }

  let backupRaw = storage.getItem(REVERSIBLE_LEGACY_SALES_BACKUP_KEY);
  let backupSoldRaw: string | null = null;

  if (backupRaw === null && isHistoricalSalesIdbAvailable()) {
    const db = await openHistoricalSalesDb();
    try {
      const tx = db.transaction([STORE_REVERSIBLE_BACKUPS], 'readonly');
      const req1 = tx.objectStore(STORE_REVERSIBLE_BACKUPS).get('incremental_ledger_v1');
      const req2 = tx.objectStore(STORE_REVERSIBLE_BACKUPS).get('legacy_sales_migration_v1');
      const txDone = waitTxComplete(tx);
      const [b1, b2] = await Promise.all([
        runIdbRequest<ReversibleIdbLedgerBackup | undefined>(req1),
        runIdbRequest<ReversibleIdbLedgerBackup | undefined>(req2)
      ]);
      await txDone;
      const idbBackup = b1 || b2;
      if (idbBackup) {
        backupRaw = idbBackup.salesRaw;
        backupSoldRaw = idbBackup.soldTicketsRaw || null;
      }
    } finally {
      db.close();
    }
  }

  if (backupRaw === null) {
    return {
      ok: false,
      restoredCount: 0,
      restoredTotalAmount: 0,
      errorCode: 'NO_REVERSIBLE_BACKUP_FOUND',
      message: '查無可回復之舊版銷售明細備份。'
    };
  }
  let parsed: ScratchSale[];
  try {
    const arr = JSON.parse(backupRaw);
    parsed = Array.isArray(arr) ? arr : [];
  } catch {
    return {
      ok: false,
      restoredCount: 0,
      restoredTotalAmount: 0,
      errorCode: 'CORRUPTED_REVERSIBLE_BACKUP',
      message: '舊版銷售明細備份格式損毀，已中止回復。'
    };
  }
  storage.setItem(salesKey, backupRaw);
  if (typeof backupSoldRaw === 'string') {
    storage.setItem(soldKey, backupSoldRaw);
  }
  storage.removeItem(INCREMENTAL_LEDGER_META_STORAGE_KEY);
  if (options?.removeBackupAfterRestore) {
    storage.removeItem(REVERSIBLE_LEGACY_SALES_BACKUP_KEY);
    if (isHistoricalSalesIdbAvailable()) {
      const db = await openHistoricalSalesDb();
      try {
        const tx = db.transaction([STORE_REVERSIBLE_BACKUPS], 'readwrite');
        tx.objectStore(STORE_REVERSIBLE_BACKUPS).delete('incremental_ledger_v1');
        tx.objectStore(STORE_REVERSIBLE_BACKUPS).delete('legacy_sales_migration_v1');
        await waitTxComplete(tx);
      } finally {
        db.close();
      }
    }
  }
  const summary = computeSalesSummary(parsed);
  return {
    ok: true,
    restoredCount: summary.count,
    restoredTotalAmount: summary.totalAmount,
    message: `已成功自可回復備份還原 ${summary.count} 筆歷史銷售明細（總金額 NT$ ${summary.totalAmount.toLocaleString()}）。`
  };
}
