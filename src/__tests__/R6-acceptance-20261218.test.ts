import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  createSharedCloudStore,
  isStoreDomainError,
  type FirestoreAdapter
} from '../server/sharedCloudStore';

/**
 * R6 第三方獨立複驗補充與邊界驗收測試套件
 * ============================================================================
 * 涵蓋：
 * 1. P0-01 備份完整性清單（區分 ok / empty_array / not_loaded / corrupted）、
 *    建立時嚴格拒絕與預設隔離保護、完整還原核心必備模組與組織/店別/筆數核對、
 *    合法空銷售、舊版無清單快照防誤刪、局部還原不影響其他模組。
 * 2. P0-02 雙階段影子暫存 + 持久化保護副本 + 逐項回讀核對：
 *    單次失敗、持續容量不足失敗、正式切換中途持續失敗時「回復未完成」鎖定結帳與交班、
 *    釋放空間並重新啟動瀏覽器後自動收斂至同一版本再開放結帳。
 * 3. P0-03 跨分店 / 跨組織同號副本修復任務複合主鍵 (orgId + storeId + collectionKey + docId)：
 *    真實 IndexedDB v3 持久化、關閉重啟載入、單店局部修復保留他店、同店同號去重、
 *    舊版 v2 無店別且主帳多店同號之模糊資料保留待主管核對（禁止直接合併）、後端副本路徑隔離。
 * 4. 雙瀏覽器工作階段 + 磁碟持久化 IndexedDB + 隔離後端 SharedCloudStore 整合對帳演練：
 *    斷線重啟、跨店同號、最後一張彩券搶售及日結交班對帳（輸出實際交易筆數、庫存差額、日結差額與失敗日誌）。
 */

function isPlainObj(val: unknown): val is Record<string, any> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function materializeFsValue(val: any): any {
  if (isPlainObj(val) && val.__op === 'fs_inc') {
    return Number(val.delta) || 0;
  }
  if (Array.isArray(val)) {
    return val.map(v => materializeFsValue(v));
  }
  if (isPlainObj(val)) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = materializeFsValue(v);
    }
    return out;
  }
  return val;
}

function mergeFsWithInc(existing: any, incoming: any): any {
  if (isPlainObj(incoming) && incoming.__op === 'fs_inc') {
    const base = typeof existing === 'number' && Number.isFinite(existing) ? existing : 0;
    return base + (Number(incoming.delta) || 0);
  }
  if (Array.isArray(incoming)) {
    return incoming.map(v => materializeFsValue(v));
  }
  if (isPlainObj(incoming)) {
    const baseObj = isPlainObj(existing) ? { ...existing } : {};
    for (const [k, v] of Object.entries(incoming)) {
      baseObj[k] = mergeFsWithInc(baseObj[k], v);
    }
    return baseObj;
  }
  return incoming;
}

function createIsolatedInMemoryFirestoreAdapter(options?: {
  maxTransactionAttempts?: number;
  failClientReplicaDocPredicate?: (docPath: string) => boolean;
}) {
  const rawDocs = new Map<string, { data: any; version: number }>();
  const stats = { txAttempts: 0, txCommits: 0, txRetries: 0 };
  const maxAttempts = options?.maxTransactionAttempts ?? 120;

  const readSnap = (docPath: string) => {
    const rec = rawDocs.get(docPath);
    return {
      id: docPath.split('/').pop() || '',
      exists: () => Boolean(rec),
      data: () => (rec && isPlainObj(rec.data) ? structuredClone(rec.data) : rec?.data),
      metadata: { fromCache: false, hasPendingWrites: false }
    };
  };

  const writeSnap = (docPath: string, payload: any, merge: boolean) => {
    if (options?.failClientReplicaDocPredicate?.(docPath)) {
      throw new Error(`SIMULATED_REPLICA_WRITE_FAILURE:${docPath}`);
    }
    const rec = rawDocs.get(docPath);
    const nextData = merge && rec ? mergeFsWithInc(rec.data, payload) : materializeFsValue(payload);
    rawDocs.set(docPath, { data: nextData, version: (rec?.version || 0) + 1 });
  };

  const adapter: FirestoreAdapter = {
    db: { __isolatedR6Db: true } as any,
    doc: ((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })) as any,
    increment: ((n: number) => ({ __op: 'fs_inc', delta: Number(n) || 0 })) as any,
    getDoc: (async (ref: any) => readSnap(ref.path)) as any,
    getDocFromServer: (async (ref: any) => readSnap(ref.path)) as any,
    setDoc: (async (ref: any, data: any, opt?: any) => {
      writeSnap(ref.path, data, Boolean(opt?.merge));
    }) as any,
    writeBatch: (() => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opt?: any) => {
          ops.push(() => writeSnap(ref.path, data, Boolean(opt?.merge)));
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
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        stats.txAttempts++;
        const readVersions = new Map<string, number>();
        const staged: Array<() => void> = [];
        const tx = {
          get: async (ref: any) => {
            await Promise.resolve();
            readVersions.set(ref.path, rawDocs.get(ref.path)?.version || 0);
            return readSnap(ref.path);
          },
          set: (ref: any, data: any, opt?: any) => {
            staged.push(() => writeSnap(ref.path, data, Boolean(opt?.merge)));
            return tx;
          },
          delete: (ref: any) => {
            staged.push(() => rawDocs.delete(ref.path));
            return tx;
          }
        };
        const result = await updateFn(tx);
        let conflicted = false;
        for (const [p, v] of readVersions.entries()) {
          if ((rawDocs.get(p)?.version || 0) !== v) {
            conflicted = true;
            break;
          }
        }
        if (conflicted) {
          stats.txRetries++;
          const yieldTicks = (attempt % 5) + 1;
          for (let y = 0; y < yieldTicks; y++) {
            await Promise.resolve();
          }
          continue;
        }
        staged.forEach(fn => fn());
        stats.txCommits++;
        return result;
      }
      throw new Error(`Exceeded max optimistic transaction retries (${maxAttempts})`);
    }) as any
  };

  return { adapter, rawDocs, stats };
}

/**
 * 符合 W3C IndexedDB 規範之磁碟持久化引擎（零外部套件相依，相容 --frozen-lockfile）：
 * - 支援 onupgradeneeded (v1 -> v2 -> v3)、複合陣列 keyPath (['orgId','storeId','collectionKey','docId'] 等)、
 *   唯一索引約束 (unique index)、多表原子 readwrite transaction 與 abort 回滾、structuredClone 結構化複製隔離。
 * - 每次寫入交易提交時同步落盤至隔離暫存目錄 JSON 檔，支援「關閉所有連線 -> 重新從磁碟載入新瀏覽器工作階段」真實持久化驗證。
 */
interface PersistedIdbStoreSchema {
  name: string;
  keyPath: string | string[];
  indexes: Record<string, { name: string; keyPath: string | string[]; unique: boolean }>;
  records: Array<[string, any]>;
}

interface PersistedIdbDatabaseDiskImage {
  name: string;
  version: number;
  stores: Record<string, PersistedIdbStoreSchema>;
}

interface LiveIdbStore {
  name: string;
  keyPath: string | string[];
  indexes: Map<string, { name: string; keyPath: string | string[]; unique: boolean }>;
  records: Map<string, any>;
}

interface LiveIdbDatabaseState {
  name: string;
  version: number;
  stores: Map<string, LiveIdbStore>;
}

function serializeIdbKey(rawKey: any): string {
  if (Array.isArray(rawKey)) {
    return JSON.stringify(rawKey.map(part => (part === undefined ? null : part)));
  }
  return JSON.stringify(rawKey);
}

function extractKeyByPath(value: any, keyPath: string | string[]): any {
  if (Array.isArray(keyPath)) {
    return keyPath.map(prop => {
      const v = value?.[prop];
      if (v === undefined || v === null) {
        throw new Error(`IDB DataError: Missing composite keyPath property "${prop}"`);
      }
      return v;
    });
  }
  const v = value?.[keyPath];
  if (v === undefined || v === null) {
    throw new Error(`IDB DataError: Missing keyPath property "${keyPath}"`);
  }
  return v;
}

function createDiskBackedIndexedDbOrigin(diskDir: string, originLabel: string) {
  fs.mkdirSync(diskDir, { recursive: true });
  const diskFile = path.join(diskDir, `${originLabel}-indexeddb.json`);
  const databases = new Map<string, LiveIdbDatabaseState>();
  const openConnections = new Set<{ close: () => void }>();

  const loadFromDisk = () => {
    databases.clear();
    if (!fs.existsSync(diskFile)) return;
    const parsed = JSON.parse(fs.readFileSync(diskFile, 'utf8')) as Record<
      string,
      PersistedIdbDatabaseDiskImage
    >;
    for (const [dbName, img] of Object.entries(parsed)) {
      const stores = new Map<string, LiveIdbStore>();
      for (const [sName, sImg] of Object.entries(img.stores)) {
        stores.set(sName, {
          name: sImg.name,
          keyPath: sImg.keyPath,
          indexes: new Map(Object.entries(sImg.indexes || {})),
          records: new Map((sImg.records || []).map(([k, v]) => [k, structuredClone(v)]))
        });
      }
      databases.set(dbName, {
        name: img.name,
        version: img.version,
        stores
      });
    }
  };

  const flushToDisk = () => {
    const out: Record<string, PersistedIdbDatabaseDiskImage> = {};
    for (const [dbName, dbState] of databases.entries()) {
      const storesObj: Record<string, PersistedIdbStoreSchema> = {};
      for (const [sName, st] of dbState.stores.entries()) {
        const idxObj: Record<string, { name: string; keyPath: string | string[]; unique: boolean }> = {};
        for (const [iName, idx] of st.indexes.entries()) {
          idxObj[iName] = { ...idx };
        }
        storesObj[sName] = {
          name: st.name,
          keyPath: st.keyPath,
          indexes: idxObj,
          records: Array.from(st.records.entries()).map(([k, v]) => [k, structuredClone(v)])
        };
      }
      out[dbName] = {
        name: dbState.name,
        version: dbState.version,
        stores: storesObj
      };
    }
    fs.writeFileSync(diskFile, JSON.stringify(out), 'utf8');
  };

  loadFromDisk();

  const validateUniqueIndexes = (store: LiveIdbStore, candidateKeyStr: string, candidateVal: any) => {
    for (const idx of store.indexes.values()) {
      if (!idx.unique) continue;
      let candidateIdxVal: any;
      try {
        candidateIdxVal = extractKeyByPath(candidateVal, idx.keyPath);
      } catch {
        continue;
      }
      const serializedTarget = serializeIdbKey(candidateIdxVal);
      for (const [existingKeyStr, existingVal] of store.records.entries()) {
        if (existingKeyStr === candidateKeyStr) continue;
        try {
          const existingIdxVal = extractKeyByPath(existingVal, idx.keyPath);
          if (serializeIdbKey(existingIdxVal) === serializedTarget) {
            throw new Error(
              `ConstraintError: Unique index "${idx.name}" violation on store "${store.name}"`
            );
          }
        } catch (err: any) {
          if (String(err?.message || '').startsWith('ConstraintError:')) throw err;
        }
      }
    }
  };

  const buildTransaction = (
    dbState: LiveIdbDatabaseState,
    scopeNames: string[],
    mode: 'readonly' | 'readwrite' | 'versionchange'
  ) => {
    for (const sName of scopeNames) {
      if (!dbState.stores.has(sName)) {
        throw new Error(`NotFoundError: ObjectStore "${sName}" not found in "${dbState.name}"`);
      }
    }

    const rollbackSnapshot = new Map<string, Map<string, any>>();
    if (mode !== 'readonly') {
      for (const sName of scopeNames) {
        const st = dbState.stores.get(sName)!;
        const clonedMap = new Map<string, any>();
        for (const [k, v] of st.records.entries()) {
          clonedMap.set(k, structuredClone(v));
        }
        rollbackSnapshot.set(sName, clonedMap);
      }
    }

    let pendingReqCount = 0;
    let settled = false;
    let aborted = false;

    const txObj: any = {
      mode,
      error: null as Error | null,
      oncomplete: null as null | (() => void),
      onerror: null as null | (() => void),
      onabort: null as null | (() => void),
      abort() {
        if (settled) return;
        aborted = true;
        settled = true;
        for (const [sName, snap] of rollbackSnapshot.entries()) {
          const st = dbState.stores.get(sName);
          if (st) st.records = snap;
        }
        txObj.error = txObj.error || new Error('AbortError: Transaction aborted');
        queueMicrotask(() => {
          txObj.onabort?.();
        });
      },
      objectStore(storeName: string) {
        if (mode !== 'versionchange' && !scopeNames.includes(storeName)) {
          throw new Error(`NotFoundError: Store "${storeName}" is outside transaction scope`);
        }
        const st = dbState.stores.get(storeName);
        if (!st) {
          throw new Error(`NotFoundError: Store "${storeName}" does not exist`);
        }

        const scheduleRequest = <T>(execFn: () => T) => {
          if (settled || aborted) {
            throw new Error('TransactionInactiveError: Transaction already finished');
          }
          pendingReqCount++;
          const req: any = {
            result: undefined as T | undefined,
            error: null as Error | null,
            onsuccess: null as null | (() => void),
            onerror: null as null | (() => void)
          };
          queueMicrotask(() => {
            if (aborted) return;
            try {
              req.result = execFn();
              req.onsuccess?.();
            } catch (err: any) {
              req.error = err instanceof Error ? err : new Error(String(err));
              txObj.error = req.error;
              req.onerror?.();
              txObj.onerror?.();
              txObj.abort();
              return;
            } finally {
              pendingReqCount--;
              if (pendingReqCount === 0 && !settled && !aborted) {
                queueMicrotask(() => {
                  if (pendingReqCount === 0 && !settled && !aborted) {
                    settled = true;
                    if (mode !== 'readonly') {
                      flushToDisk();
                    }
                    txObj.oncomplete?.();
                  }
                });
              }
            }
          });
          return req;
        };

        return {
          name: st.name,
          keyPath: st.keyPath,
          createIndex(indexName: string, keyPath: string | string[], options?: { unique?: boolean }) {
            const meta = {
              name: indexName,
              keyPath,
              unique: Boolean(options?.unique)
            };
            st.indexes.set(indexName, meta);
            return meta;
          },
          put(value: any) {
            if (mode === 'readonly') {
              throw new Error('ReadOnlyError: Cannot put in readonly transaction');
            }
            return scheduleRequest(() => {
              const cloned = structuredClone(value);
              const extractedKey = extractKeyByPath(cloned, st.keyPath);
              const serializedKey = serializeIdbKey(extractedKey);
              validateUniqueIndexes(st, serializedKey, cloned);
              st.records.set(serializedKey, cloned);
              return extractedKey;
            });
          },
          get(key: any) {
            return scheduleRequest(() => {
              const serializedKey = serializeIdbKey(key);
              const hit = st.records.get(serializedKey);
              return hit !== undefined ? structuredClone(hit) : undefined;
            });
          },
          getAll() {
            return scheduleRequest(() =>
              Array.from(st.records.values()).map(v => structuredClone(v))
            );
          },
          delete(key: any) {
            if (mode === 'readonly') {
              throw new Error('ReadOnlyError: Cannot delete in readonly transaction');
            }
            return scheduleRequest(() => {
              const serializedKey = serializeIdbKey(key);
              st.records.delete(serializedKey);
              return undefined;
            });
          }
        };
      }
    };

    // 若交易建立後未發起任何 request，亦於下一微任務自動完成
    queueMicrotask(() => {
      if (pendingReqCount === 0 && !settled && !aborted) {
        settled = true;
        if (mode !== 'readonly') {
          flushToDisk();
        }
        txObj.oncomplete?.();
      }
    });

    return txObj;
  };

  const factory: IDBFactory = {
    open(dbName: string, requestedVersion?: number) {
      const req: any = {
        result: null,
        error: null,
        transaction: null,
        onupgradeneeded: null as null | ((ev: any) => void),
        onsuccess: null as null | (() => void),
        onerror: null as null | (() => void),
        onblocked: null as null | (() => void)
      };

      setTimeout(() => {
        try {
          let dbState = databases.get(dbName);
          const oldVersion = dbState ? dbState.version : 0;
          const targetVersion = requestedVersion ?? (oldVersion > 0 ? oldVersion : 1);

          if (oldVersion > targetVersion) {
            req.error = new Error(
              `VersionError: Requested version ${targetVersion} < existing ${oldVersion}`
            );
            req.onerror?.();
            return;
          }

          if (!dbState) {
            dbState = {
              name: dbName,
              version: targetVersion,
              stores: new Map()
            };
            databases.set(dbName, dbState);
          }

          let closed = false;
          const dbHandle: any = {
            name: dbName,
            get version() {
              return dbState!.version;
            },
            onversionchange: null as null | (() => void),
            objectStoreNames: {
              contains(storeName: string) {
                return dbState!.stores.has(storeName);
              },
              get length() {
                return dbState!.stores.size;
              }
            },
            createObjectStore(storeName: string, options?: { keyPath?: string | string[] }) {
              if (dbState!.stores.has(storeName)) {
                throw new Error(`ConstraintError: Store "${storeName}" already exists`);
              }
              const newStore: LiveIdbStore = {
                name: storeName,
                keyPath: options?.keyPath || 'id',
                indexes: new Map(),
                records: new Map()
              };
              dbState!.stores.set(storeName, newStore);
              return {
                name: storeName,
                keyPath: newStore.keyPath,
                createIndex(
                  indexName: string,
                  keyPath: string | string[],
                  idxOpts?: { unique?: boolean }
                ) {
                  const meta = { name: indexName, keyPath, unique: Boolean(idxOpts?.unique) };
                  newStore.indexes.set(indexName, meta);
                  return meta;
                }
              };
            },
            transaction(storeNames: string | string[], mode: 'readonly' | 'readwrite' = 'readonly') {
              if (closed) {
                throw new Error('InvalidStateError: Database connection is closed');
              }
              const list = Array.isArray(storeNames) ? storeNames : [storeNames];
              return buildTransaction(dbState!, list, mode);
            },
            close() {
              closed = true;
              openConnections.delete(dbHandle);
            }
          };

          openConnections.add(dbHandle);
          req.result = dbHandle;

          if (targetVersion > oldVersion) {
            dbState.version = targetVersion;
            const upgradeTx = buildTransaction(
              dbState,
              Array.from(dbState.stores.keys()),
              'versionchange'
            );
            req.transaction = upgradeTx;
            req.onupgradeneeded?.({ oldVersion, newVersion: targetVersion, target: req });
            flushToDisk();
            req.transaction = null;
          }

          queueMicrotask(() => {
            req.onsuccess?.();
          });
        } catch (err: any) {
          req.error = err instanceof Error ? err : new Error(String(err));
          req.onerror?.();
        }
      }, 0);

      return req as any;
    },
    deleteDatabase(dbName: string) {
      const req: any = { onsuccess: null, onerror: null, result: undefined };
      queueMicrotask(() => {
        databases.delete(dbName);
        flushToDisk();
        req.onsuccess?.();
      });
      return req as any;
    },
    cmp(a: any, b: any) {
      const sa = serializeIdbKey(a);
      const sb = serializeIdbKey(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    },
    databases: async () =>
      Array.from(databases.values()).map(d => ({ name: d.name, version: d.version }))
  } as IDBFactory;

  return {
    factory,
    diskFile,
    closeAndReloadFromDisk: () => {
      for (const conn of Array.from(openConnections)) {
        conn.close();
      }
      openConnections.clear();
      loadFromDisk();
    },
    inspectRawDiskImage: (): Record<string, PersistedIdbDatabaseDiskImage> => {
      if (!fs.existsSync(diskFile)) return {};
      return JSON.parse(fs.readFileSync(diskFile, 'utf8'));
    }
  };
}

function createDiskBackedLocalStorage(diskDir: string, sessionLabel: string) {
  fs.mkdirSync(diskDir, { recursive: true });
  const storageFile = path.join(diskDir, `${sessionLabel}-localstorage.json`);
  const map = new Map<string, string>();

  const load = () => {
    map.clear();
    if (!fs.existsSync(storageFile)) return;
    const raw = JSON.parse(fs.readFileSync(storageFile, 'utf8')) as Record<string, string>;
    for (const [k, v] of Object.entries(raw)) {
      map.set(k, String(v));
    }
  };

  const flush = () => {
    const obj: Record<string, string> = {};
    for (const [k, v] of map.entries()) obj[k] = v;
    fs.writeFileSync(storageFile, JSON.stringify(obj), 'utf8');
  };

  load();

  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
      flush();
    },
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
      flush();
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
      flush();
    }
  };

  return { storage, map, reloadFromDisk: load };
}

const tempDirsToCleanup: string[] = [];
const r6EvidenceMetrics: Record<string, any> = {};

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `r6-20261218-${prefix}-`));
  tempDirsToCleanup.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirsToCleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  console.log('[R6_ACCEPTANCE_20261218_EVIDENCE]', JSON.stringify(r6EvidenceMetrics));
});

describe('R6 第三方複驗修正與邊界驗收套件 (P0-01 / P0-02 / P0-03 / 雙瀏覽器工作階段 IndexedDB 對帳)', () => {
  let tmpDir: string;
  let lsSession: ReturnType<typeof createDiskBackedLocalStorage>;
  let idbOrigin: ReturnType<typeof createDiskBackedIndexedDbOrigin>;

  beforeEach(() => {
    tmpDir = createTempDir('unit');
    lsSession = createDiskBackedLocalStorage(tmpDir, 'primary');
    idbOrigin = createDiskBackedIndexedDbOrigin(tmpDir, 'primary');
    vi.stubGlobal('localStorage', lsSession.storage);
    vi.stubGlobal('indexedDB', idbOrigin.factory);
  });

  afterEach(() => {
    idbOrigin?.closeAndReloadFromDisk();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // ===========================================================================
  // P0-01 邊界測試矩陣
  // ===========================================================================
  it('P0-01-A1：建立備份開啟 strictRejectOnCorrupted 時，遇損壞模組明確拋出 DR_SNAPSHOT_SOURCE_CORRUPTED，且現有資料與前一份有效快照保持不變', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-good-1',
          gameNo: '601',
          name: '金蛇報喜',
          denomination: 200,
          ticketsPerBook: 100,
          bookPrice: 20000,
          costPerBook: 18000,
          stockHQ: { books: 5, looseTickets: 0 },
          currentStock: 500
        }
      ])
    );
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-BASE-1', totalAmount: 3200, storeId: 'BRANCH_A', items: [] }])
    );

    const validSnap = await api.createAutomatedDrSnapshot('前一份有效快照');
    expect(validSnap.integrityStatus).toBe('VALID');

    // 注入損壞的銷售 JSON
    lsSession.storage.setItem(STORAGE_KEYS.SALES, '{corrupted-sales-json');

    await expect(
      api.createAutomatedDrSnapshot('嚴格模式損壞測試', { strictRejectOnCorrupted: true })
    ).rejects.toMatchObject({
      code: 'DR_SNAPSHOT_SOURCE_CORRUPTED',
      corruptedModules: [STORAGE_KEYS.SALES]
    });

    const backupsAfter = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.DR_BACKUPS)!);
    expect(backupsAfter).toHaveLength(1);
    expect(backupsAfter[0].snapshotId).toBe(validSnap.snapshotId);
    expect(lsSession.storage.getItem(STORAGE_KEYS.SALES)).toBe('{corrupted-sales-json');
  });

  it('P0-01-A2：預設模式損壞快照予以隔離且不擠掉前一份有效快照；指定還原損壞快照零寫入拒絕，未指定 ID 自動選用前一份有效快照', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-v1',
          gameNo: '602',
          name: '大發利市',
          denomination: 500,
          ticketsPerBook: 50,
          bookPrice: 25000,
          costPerBook: 22500,
          stockHQ: { books: 2, looseTickets: 0 },
          currentStock: 100
        }
      ])
    );
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-V1', totalAmount: 5000, storeId: 'BRANCH_A', items: [] }])
    );
    const validSnap = await api.createAutomatedDrSnapshot('有效基準快照');

    // 損壞 SALES 後建立快照
    lsSession.storage.setItem(STORAGE_KEYS.SALES, '<<<BROKEN_JSON>>>');
    const badSnap = await api.createAutomatedDrSnapshot('損壞來源快照');
    expect(badSnap.integrityStatus).toBe('CORRUPTED_SOURCE');
    expect(badSnap.corruptedModules).toContain(STORAGE_KEYS.SALES);
    expect(badSnap.moduleManifest?.[STORAGE_KEYS.SALES]?.status).toBe('corrupted');

    // 放入現況 9,500 元有效銷售
    const liveSalesRaw = JSON.stringify([
      { id: 'S-LIVE-9500', totalAmount: 9500, storeId: 'BRANCH_A', items: [] }
    ]);
    lsSession.storage.setItem(STORAGE_KEYS.SALES, liveSalesRaw);

    const setItemSpy = vi.spyOn(lsSession.storage, 'setItem');
    const removeItemSpy = vi.spyOn(lsSession.storage, 'removeItem');

    const badRes = await api.restoreFromDrSnapshot(badSnap.snapshotId);
    expect(badRes.ok).toBe(false);
    expect(badRes.errorCode).toBe('INCOMPLETE_CORRUPTED_SNAPSHOT');
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(removeItemSpy).not.toHaveBeenCalled();
    expect(lsSession.storage.getItem(STORAGE_KEYS.SALES)).toBe(liveSalesRaw);

    // 不指定 snapshotId 時，應自動跳過隔離之損壞快照並還原前一份有效快照 validSnap
    const autoValidRes = await api.restoreFromDrSnapshot();
    expect(autoValidRes.ok).toBe(true);
    expect(autoValidRes.restoredSnapshotId).toBe(validSnap.snapshotId);
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!)[0].totalAmount).toBe(5000);
  });

  it('P0-01-A3：合法空銷售陣列 ([]) 於清單標記為 empty_array（區別於 not_loaded 與 corrupted），可正常備份並完整還原為空陣列', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-empty-sales',
          gameNo: '603',
          name: '開門見喜',
          denomination: 100,
          ticketsPerBook: 100,
          bookPrice: 10000,
          costPerBook: 9000,
          stockHQ: { books: 3, looseTickets: 0 },
          currentStock: 300
        }
      ])
    );
    lsSession.storage.setItem(STORAGE_KEYS.SALES, JSON.stringify([]));
    lsSession.storage.removeItem(STORAGE_KEYS.TRANSFERS);

    const snap = await api.createAutomatedDrSnapshot('開帳合法零銷售快照');
    expect(snap.integrityStatus).toBe('VALID');
    expect(snap.moduleManifest?.[STORAGE_KEYS.SALES]).toEqual({
      status: 'empty_array',
      recordCount: 0
    });
    expect(snap.moduleManifest?.[STORAGE_KEYS.TRANSFERS]).toEqual({
      status: 'not_loaded',
      recordCount: 0
    });

    // 後續新增一筆銷售，再還原回開帳合法零銷售快照
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-AFTER', totalAmount: 800, items: [] }])
    );
    const res = await api.restoreFromDrSnapshot(snap.snapshotId);
    expect(res.ok).toBe(true);
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!)).toEqual([]);
  });

  it('P0-01-A4 & A5：舊版無清單且缺銷售模組之快照禁止覆蓋現有銷售；局部還原僅更新指定模組且絕不刪除未列入模組', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-old',
          gameNo: '605',
          name: '快照舊商品名稱',
          denomination: 200,
          ticketsPerBook: 100,
          bookPrice: 20000,
          costPerBook: 18000,
          stockHQ: { books: 4, looseTickets: 0 },
          currentStock: 400
        }
      ])
    );
    // 建立僅有 PRODUCTS 的快照後，模擬舊版無 moduleManifest 快照結構
    const baseSnap = await api.createAutomatedDrSnapshot('模擬舊版僅含商品快照');
    const backups = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.DR_BACKUPS)!);
    delete backups[0].moduleManifest;
    delete backups[0].recordCounts;
    lsSession.storage.setItem(STORAGE_KEYS.DR_BACKUPS, JSON.stringify(backups));

    // 現況寫入商品新名稱、有效銷售 9,500 元及調撥紀錄
    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-old',
          gameNo: '605',
          name: '現況營運新商品名稱',
          denomination: 200,
          ticketsPerBook: 100,
          bookPrice: 20000,
          costPerBook: 18000,
          stockHQ: { books: 1, looseTickets: 0 },
          currentStock: 100
        }
      ])
    );
    const liveSales = [{ id: 'S-KEEP-1', totalAmount: 9500, storeId: 'BRANCH_A', items: [] }];
    const liveTransfers = [{ id: 'TRF-KEEP-1', fromStore: 'HQ', toStore: 'BRANCH_A', status: 'COMPLETED' }];
    lsSession.storage.setItem(STORAGE_KEYS.SALES, JSON.stringify(liveSales));
    lsSession.storage.setItem(STORAGE_KEYS.TRANSFERS, JSON.stringify(liveTransfers));

    // 1. 完整還原應拒絕（因舊版快照缺 SALES，而現況有非空銷售紀錄）
    const fullRes = await api.restoreFromDrSnapshot(baseSnap.snapshotId);
    expect(fullRes.ok).toBe(false);
    expect(fullRes.errorCode).toBe('MISSING_REQUIRED_CORE_MODULE');
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.PRODUCTS)!)[0].name).toBe(
      '現況營運新商品名稱'
    );
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!)).toEqual(liveSales);

    // 2. 改以局部還原明確指定只還原 PRODUCTS：僅 PRODUCTS 更新，SALES 與 TRANSFERS 完整保留不被刪除！
    const partialRes = await api.restoreFromDrSnapshot(baseSnap.snapshotId, {
      mode: 'partial',
      targetModules: [STORAGE_KEYS.PRODUCTS]
    });
    expect(partialRes.ok).toBe(true);
    expect(partialRes.restoredModulesCount).toBe(1);
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.PRODUCTS)!)[0].name).toBe(
      '快照舊商品名稱'
    );
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!)).toEqual(liveSales);
    expect(JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.TRANSFERS)!)).toEqual(liveTransfers);
  });

  it('P0-01-A6：還原前嚴格核對組織 (orgId)、店別範圍 (storeScope) 與紀錄筆數 (recordCounts)，不符時零寫入拒絕', async () => {
    const { api, STORAGE_KEYS } = await import('../services/api');

    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-org',
          gameNo: '606',
          name: '組織隔離彩券',
          denomination: 200,
          ticketsPerBook: 100,
          stockHQ: { books: 1, looseTickets: 0 },
          currentStock: 100
        }
      ])
    );
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-ORG-1', totalAmount: 200, items: [] }])
    );

    const snap = await api.createAutomatedDrSnapshot('北區組織分店A快照', {
      orgId: 'ORG_NORTH',
      storeScope: 'BRANCH_A'
    });

    const orgMismatch = await api.restoreFromDrSnapshot(snap.snapshotId, {
      expectedOrgId: 'ORG_SOUTH'
    });
    expect(orgMismatch.ok).toBe(false);
    expect(orgMismatch.errorCode).toBe('SNAPSHOT_ORG_MISMATCH');

    const storeMismatch = await api.restoreFromDrSnapshot(snap.snapshotId, {
      expectedOrgId: 'ORG_NORTH',
      expectedStoreScope: 'BRANCH_B'
    });
    expect(storeMismatch.ok).toBe(false);
    expect(storeMismatch.errorCode).toBe('SNAPSHOT_STORE_SCOPE_MISMATCH');

    // 竄改 recordCounts（但不改 payload 以通過 checksum 並測試 Gate C 筆數比對）
    const backups = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.DR_BACKUPS)!);
    backups[0].recordCounts[STORAGE_KEYS.SALES] = 99;
    lsSession.storage.setItem(STORAGE_KEYS.DR_BACKUPS, JSON.stringify(backups));

    const countMismatch = await api.restoreFromDrSnapshot(snap.snapshotId, {
      expectedOrgId: 'ORG_NORTH',
      expectedStoreScope: 'BRANCH_A'
    });
    expect(countMismatch.ok).toBe(false);
    expect(countMismatch.errorCode).toBe('SNAPSHOT_RECORD_COUNT_MISMATCH');
  });

  // ===========================================================================
  // P0-02 邊界測試矩陣：單次失敗、切換中途持續失敗、鎖定結帳與重啟收斂
  // ===========================================================================
  it('P0-02-B1 & B2：正式切換中途遭遇持續磁碟滿載（連回滾亦寫入失敗）時，明確回報「回復未完成」(RESTORE_ROLLBACK_INCOMPLETE)、暫停結帳與交班，釋放空間並重啟後自動復原至同一版本再開放結帳', async () => {
    const mod1 = await import('../services/api');
    const { STORAGE_KEYS } = mod1;

    // 時間點 T1 快照：黃金滿屋 10 本 + 銷售 1,000 元
    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-dr-1',
          gameNo: '608',
          name: '黃金滿屋_T1快照版',
          denomination: 500,
          ticketsPerBook: 50,
          bookPrice: 25000,
          costPerBook: 22500,
          stockHQ: { books: 10, looseTickets: 0 },
          stockBranchA: { books: 0, looseTickets: 10 },
          currentStock: 510
        }
      ])
    );
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-T1', totalAmount: 1000, storeId: 'BRANCH_A', items: [] }])
    );
    const snapT1 = await mod1.api.createAutomatedDrSnapshot('T1 完整快照');

    // 時間點 T2 營運現況：新春大吉 4 本 + 散張 8 張 + 銷售 9,500 元
    lsSession.storage.setItem(
      STORAGE_KEYS.PRODUCTS,
      JSON.stringify([
        {
          id: 'p-dr-1',
          gameNo: '608',
          name: '新春大吉_T2現況版',
          denomination: 500,
          ticketsPerBook: 50,
          bookPrice: 25000,
          costPerBook: 22500,
          stockHQ: { books: 4, looseTickets: 0 },
          stockBranchA: { books: 0, looseTickets: 8 },
          currentStock: 208
        }
      ])
    );
    lsSession.storage.setItem(
      STORAGE_KEYS.SALES,
      JSON.stringify([{ id: 'S-T2-9500', totalAmount: 9500, storeId: 'BRANCH_A', items: [] }])
    );

    // 攔截 localStorage.setItem：放行 Phase 2A 的影子鍵、保護鍵與日誌鍵，
    // 但在 Phase 2B 正式鍵寫入第 1 個模組 (PRODUCTS) 成功後，從第 2 個正式鍵 (SALES) 起持續拋出 QuotaExceededError（包含回滾寫入亦失敗！）
    const rawSetItem = lsSession.storage.setItem.bind(lsSession.storage);
    let liveKeyWriteCount = 0;
    let diskFullActive = true;

    vi.spyOn(lsSession.storage, 'setItem').mockImplementation((key: string, val: string) => {
      const isInternalStagingKey =
        key.startsWith('scratch_dr_shadow_v2::') ||
        key.startsWith('scratch_dr_protect_v2::') ||
        key === 'scratch_dr_journal_v2';
      if (!isInternalStagingKey && diskFullActive) {
        liveKeyWriteCount++;
        if (liveKeyWriteCount >= 2) {
          const quotaErr = new Error('DOMException: QuotaExceededError (Persistent Disk Full)');
          quotaErr.name = 'QuotaExceededError';
          throw quotaErr;
        }
      }
      rawSetItem(key, val);
    });

    const restoreRes = await mod1.api.restoreFromDrSnapshot(snapT1.snapshotId);

    // 1. 嚴禁誤報 RESTORE_WRITE_FAILED_ROLLED_BACK！必須誠實回報 RESTORE_ROLLBACK_INCOMPLETE 與未復原清單
    expect(restoreRes.ok).toBe(false);
    expect(restoreRes.errorCode).toBe('RESTORE_ROLLBACK_INCOMPLETE');
    expect(restoreRes.rollbackVerified).toBe(false);
    expect(restoreRes.recoveryIncomplete).toBe(true);
    expect(restoreRes.unrecoveredModules).toContain(STORAGE_KEYS.PRODUCTS);
    expect(restoreRes.message).toContain('回復未完成');

    const statusDuringFailure = await mod1.api.getDrRecoveryStatus();
    expect(statusDuringFailure.blocked).toBe(true);
    expect(statusDuringFailure.status).toBe('RECOVERY_INCOMPLETE');
    expect(statusDuringFailure.unrecoveredModules).toContain(STORAGE_KEYS.PRODUCTS);

    // 2. 回復完成前，依賴該資料的 POS 結帳與交班日結必須立即暫停！
    const pausedSaleRes = await mod1.api.createSale({
      storeId: 'BRANCH_A',
      cashier: '測試收銀員',
      paymentMethod: 'CASH',
      totalAmount: 500,
      items: [
        {
          productId: 'p-dr-1',
          gameNo: '608',
          productName: '新春大吉_T2現況版',
          denomination: 500,
          saleType: 'loose_ticket',
          qty: 1,
          unitPrice: 500,
          subtotal: 500
        }
      ]
    } as any);
    expect(pausedSaleRes.ok).toBe(false);
    expect(pausedSaleRes.errorCode).toBe('DR_RECOVERY_INCOMPLETE_TX_PAUSED');

    const pausedHandoverRes = await mod1.api.createShiftHandoverReport({
      storeId: 'BRANCH_A',
      openingCash: 5000,
      actualCountedCash: 14500,
      cashierName: '測試收銀員'
    });
    expect(pausedHandoverRes.ok).toBe(false);
    expect(pausedHandoverRes.errorCode).toBe('DR_RECOVERY_INCOMPLETE_TX_PAUSED');

    // 3. 模擬瀏覽器關閉、磁碟空間釋放、重新啟動新工作階段（IndexedDB 與 localStorage 從磁碟重載）
    diskFullActive = false;
    vi.restoreAllMocks();
    idbOrigin.closeAndReloadFromDisk();
    lsSession.reloadFromDisk();
    vi.resetModules();
    vi.stubGlobal('localStorage', lsSession.storage);
    vi.stubGlobal('indexedDB', idbOrigin.factory);

    const mod2 = await import('../services/api');
    // 重啟後先查詢狀態仍為待復原
    const statusOnBoot = await mod2.api.getDrRecoveryStatus();
    expect(statusOnBoot.blocked).toBe(true);

    // 執行啟動復原（或於首次結帳前自動觸發）
    const recovered = await mod2.api.recoverPendingDrRestoreOnStartup();
    expect(recovered.ok).toBe(true);
    expect(recovered.blocked).toBe(false);
    expect(recovered.status).toBe('HEALTHY');
    expect(recovered.unrecoveredModules).toEqual([]);

    // 4. 驗證商品、銷售、庫存與金額 100% 收斂回同一版本 (T2 現況版)！
    const finalProducts = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.PRODUCTS)!);
    const finalSales = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!);
    expect(finalProducts[0].name).toBe('新春大吉_T2現況版');
    expect(finalProducts[0].stockHQ.books).toBe(4);
    expect(finalProducts[0].stockBranchA.looseTickets).toBe(8);
    expect(finalProducts[0].currentStock).toBe(208);
    expect(finalSales).toHaveLength(1);
    expect(finalSales[0].id).toBe('S-T2-9500');
    expect(finalSales[0].totalAmount).toBe(9500);

    // 5. 復原完成後重新開放 POS 結帳，扣減 1 張散張成功
    const resumedSale = await mod2.api.createSale({
      storeId: 'BRANCH_A',
      cashier: '測試收銀員',
      paymentMethod: 'CASH',
      totalAmount: 500,
      items: [
        {
          productId: 'p-dr-1',
          gameNo: '608',
          productName: '新春大吉_T2現況版',
          denomination: 500,
          saleType: 'loose_ticket',
          qty: 1,
          unitPrice: 500,
          subtotal: 500
        }
      ]
    } as any);
    expect(resumedSale.ok).toBe(true);
    const afterSaleProducts = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.PRODUCTS)!);
    expect(afterSaleProducts[0].stockBranchA.looseTickets).toBe(7);
  });

  it('P0-02-B3：還原途中瀏覽器突然關閉（殘留 APPLYING 保護日誌與半套資料），重新啟動後於結帳前自動完成復原並保持版本一致', async () => {
    const mod1 = await import('../services/api');
    const idbMod1 = await import('../services/offlineTxQueueDb');
    const { STORAGE_KEYS } = mod1;

    const t2ProductsRaw = JSON.stringify([
      {
        id: 'p-crash-1',
        gameNo: '609',
        name: '現況正式商品_T2',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        costPerBook: 18000,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 5 },
        currentStock: 105
      }
    ]);
    const t2SalesRaw = JSON.stringify([
      { id: 'S-CRASH-T2', totalAmount: 4200, storeId: 'BRANCH_A', items: [] }
    ]);
    const t1ProductsRaw = JSON.stringify([
      {
        id: 'p-crash-1',
        gameNo: '609',
        name: '半途覆寫舊商品_T1',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        costPerBook: 18000,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 5, looseTickets: 0 },
        currentStock: 500
      }
    ]);
    const t1SalesRaw = JSON.stringify([
      { id: 'S-CRASH-T1', totalAmount: 600, storeId: 'BRANCH_A', items: [] }
    ]);

    // 模擬還原寫到一半瀏覽器突然關閉：PRODUCTS 已被改為 T1，SALES 仍停在 T2，但 IndexedDB 與保護副本已持久化
    lsSession.storage.setItem(STORAGE_KEYS.PRODUCTS, t1ProductsRaw);
    lsSession.storage.setItem(STORAGE_KEYS.SALES, t2SalesRaw);
    lsSession.storage.setItem(`scratch_dr_protect_v2::${STORAGE_KEYS.PRODUCTS}`, t2ProductsRaw);
    lsSession.storage.setItem(`scratch_dr_protect_v2::${STORAGE_KEYS.SALES}`, t2SalesRaw);
    lsSession.storage.setItem(
      'scratch_dr_journal_v2',
      JSON.stringify({
        snapshotId: 'DR-SNAP-CRASH-TEST',
        mode: 'full',
        phase: 'APPLYING',
        keysToApply: [STORAGE_KEYS.PRODUCTS, STORAGE_KEYS.SALES],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      })
    );
    await idbMod1.idbSaveDrRestoreJournal({
      snapshotId: 'DR-SNAP-CRASH-TEST',
      mode: 'full',
      phase: 'APPLYING',
      keysToApply: [STORAGE_KEYS.PRODUCTS, STORAGE_KEYS.SALES],
      preRestoreEntries: [
        [STORAGE_KEYS.PRODUCTS, t2ProductsRaw],
        [STORAGE_KEYS.SALES, t2SalesRaw]
      ],
      targetEntries: [
        [STORAGE_KEYS.PRODUCTS, t1ProductsRaw],
        [STORAGE_KEYS.SALES, t1SalesRaw]
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    // 模擬關閉並重開瀏覽器
    idbOrigin.closeAndReloadFromDisk();
    lsSession.reloadFromDisk();
    vi.resetModules();
    vi.stubGlobal('localStorage', lsSession.storage);
    vi.stubGlobal('indexedDB', idbOrigin.factory);

    const mod2 = await import('../services/api');
    // 直接執行結帳：createSale 內部必須先自動完成未竟的啟動復原（把 PRODUCTS 復原回 T2），再扣減 T2 的庫存！
    const saleAfterCrash = await mod2.api.createSale({
      storeId: 'BRANCH_A',
      cashier: '早班店員',
      paymentMethod: 'CASH',
      totalAmount: 200,
      items: [
        {
          productId: 'p-crash-1',
          gameNo: '609',
          productName: '現況正式商品_T2',
          denomination: 200,
          saleType: 'loose_ticket',
          qty: 1,
          unitPrice: 200,
          subtotal: 200
        }
      ]
    } as any);

    expect(saleAfterCrash.ok).toBe(true);
    const prodsAfter = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.PRODUCTS)!);
    const salesAfter = JSON.parse(lsSession.storage.getItem(STORAGE_KEYS.SALES)!);
    expect(prodsAfter[0].name).toBe('現況正式商品_T2');
    // 原本 T2 有 1 本 + 5 散張，賣出 1 張後必為 1 本 + 4 散張（而非從 T1 的 5 本去扣！）
    expect(prodsAfter[0].stockBranchA).toEqual({ books: 1, looseTickets: 4 });
    expect(salesAfter.some((s: any) => s.id === 'S-CRASH-T2' && s.totalAmount === 4200)).toBe(true);
    expect(lsSession.storage.getItem('scratch_dr_journal_v2')).toBeNull();
  });

  // ===========================================================================
  // P0-03 邊界測試矩陣：IndexedDB v3 複合主鍵、重啟載入、局部修復、去重、跨組織與模糊舊資料保護
  // ===========================================================================
  it('P0-03-C1：跨店同號副本任務持久化至真實 IndexedDB v3，關閉瀏覽器重啟後仍為兩筆；僅修復 A 店時 B 店完整保留，再修復 B 店互不覆蓋', async () => {
    const sync1 = await import('../services/cloudSync');
    sync1.setForceBackendApiForTest(true);

    await sync1.recordFailedReplicaIdsDurable(['sales/S-101'], {
      orgId: 'ORG_TW',
      storeId: 'BRANCH_A',
      upserts: {
        sales: [{ id: 'S-101', storeId: 'BRANCH_A', orgId: 'ORG_TW', totalAmount: 600, version: 1 }]
      }
    });
    await sync1.recordFailedReplicaIdsDurable(['sales/S-101'], {
      orgId: 'ORG_TW',
      storeId: 'BRANCH_B',
      upserts: {
        sales: [{ id: 'S-101', storeId: 'BRANCH_B', orgId: 'ORG_TW', totalAmount: 1200, version: 1 }]
      }
    });

    // 確認磁碟 IndexedDB 檔案已真實落盤 2 筆複合鍵紀錄
    const diskImgBeforeRestart = idbOrigin.inspectRawDiskImage();
    const replicaStoreDisk =
      diskImgBeforeRestart['scratch_wms_offline_tx_db_v1']?.stores['replica_failures_v2'];
    expect(replicaStoreDisk?.records).toHaveLength(2);

    // 模擬關閉瀏覽器並重新啟動新工作階段（清空記憶體模組，僅由磁碟 IndexedDB 還原）
    idbOrigin.closeAndReloadFromDisk();
    lsSession.reloadFromDisk();
    vi.resetModules();
    vi.stubGlobal('localStorage', lsSession.storage);
    vi.stubGlobal('indexedDB', idbOrigin.factory);

    const sync2 = await import('../services/cloudSync');
    sync2.setForceBackendApiForTest(true);
    const hydrated = await sync2.hydrateOfflineQueuesFromIndexedDb();
    expect(hydrated.replicaFailureCount).toBe(2);

    const tasksAfterRestart = sync2.getFailedReplicaSyncTasks();
    expect(tasksAfterRestart).toHaveLength(2);
    expect(tasksAfterRestart.map(t => t.storeId).sort()).toEqual(['BRANCH_A', 'BRANCH_B']);

    // 掛載隔離副本儲存區以驗證「只修復 A 店時 B 店必須保留」及回讀核對
    const replicaStore = new Map<string, any>();

    const repairOnlyA = await sync2.retryFailedReplicaSyncTasks({
      orgId: 'ORG_TW',
      storeId: 'BRANCH_A',
      commitSingle: async task => {
        const targetId = task.scopedDocId || task.docId;
        replicaStore.set(`${task.collectionKey}/${targetId}`, structuredClone(task.data));
      },
      readBackSingle: async task => {
        const targetId = task.scopedDocId || task.docId;
        return replicaStore.get(`${task.collectionKey}/${targetId}`) ?? null;
      }
    });
    expect(repairOnlyA.recovered).toBe(1);
    expect(repairOnlyA.remainingIds).toEqual(['scratch_sales_v1/S-101']);

    // B 店任務在記憶體與磁碟 IndexedDB 中均必須完整保留！
    const remainingInMem = sync2.getFailedReplicaSyncTasks();
    expect(remainingInMem).toHaveLength(1);
    expect(remainingInMem[0].storeId).toBe('BRANCH_B');
    expect(remainingInMem[0].data?.totalAmount).toBe(1200);

    const diskAfterA = idbOrigin.inspectRawDiskImage();
    const diskRemainingAfterA =
      diskAfterA['scratch_wms_offline_tx_db_v1']?.stores['replica_failures_v2']?.records || [];
    expect(diskRemainingAfterA).toHaveLength(1);
    expect(diskRemainingAfterA[0][1].storeId).toBe('BRANCH_B');

    // 再修復 B 店：驗證後端副本路徑各自獨立，A 店 600 元與 B 店 1,200 元同時並存不覆蓋
    const repairB = await sync2.retryFailedReplicaSyncTasks({
      orgId: 'ORG_TW',
      storeId: 'BRANCH_B',
      commitSingle: async task => {
        const targetId = task.scopedDocId || task.docId;
        replicaStore.set(`${task.collectionKey}/${targetId}`, structuredClone(task.data));
      },
      readBackSingle: async task => {
        const targetId = task.scopedDocId || task.docId;
        return replicaStore.get(`${task.collectionKey}/${targetId}`) ?? null;
      }
    });
    expect(repairB.recovered).toBe(1);
    expect(repairB.remainingIds).toEqual([]);

    const docA = replicaStore.get('scratch_sales_v1/ORG_TW__BRANCH_A__S-101');
    const docB = replicaStore.get('scratch_sales_v1/ORG_TW__BRANCH_B__S-101');
    expect(docA?.storeId).toBe('BRANCH_A');
    expect(docA?.totalAmount).toBe(600);
    expect(docB?.storeId).toBe('BRANCH_B');
    expect(docB?.totalAmount).toBe(1200);
  });

  it('P0-03-C2：同店同號重送自動去重並累計 attempts；跨組織同店同號嚴格隔離為兩筆獨立任務', async () => {
    const sync = await import('../services/cloudSync');
    sync.setForceBackendApiForTest(true);

    for (let i = 0; i < 3; i++) {
      await sync.recordFailedReplicaIdsDurable(['sales/S-202'], {
        orgId: 'ORG_ALPHA',
        storeId: 'BRANCH_A',
        upserts: {
          sales: [{ id: 'S-202', orgId: 'ORG_ALPHA', storeId: 'BRANCH_A', totalAmount: 300 }]
        }
      });
    }

    const alphaTasks = sync.getFailedReplicaSyncTasks({ orgId: 'ORG_ALPHA', storeId: 'BRANCH_A' });
    expect(alphaTasks).toHaveLength(1);
    expect(alphaTasks[0].attempts).toBe(3);

    // 另一組織 ORG_BETA 同為 BRANCH_A 且同單號 S-202，不得覆蓋 ORG_ALPHA
    await sync.recordFailedReplicaIdsDurable(['sales/S-202'], {
      orgId: 'ORG_BETA',
      storeId: 'BRANCH_A',
      upserts: {
        sales: [{ id: 'S-202', orgId: 'ORG_BETA', storeId: 'BRANCH_A', totalAmount: 900 }]
      }
    });

    const allTasks = sync.getFailedReplicaSyncTasks();
    expect(allTasks).toHaveLength(2);
    expect(allTasks.map(t => `${t.orgId}:${t.storeId}:${t.data?.totalAmount}`).sort()).toEqual([
      'ORG_ALPHA:BRANCH_A:300',
      'ORG_BETA:BRANCH_A:900'
    ]);
  });

  it('P0-03-C3：舊版無店別副本紀錄且主帳存在多店同號時，升級移轉標記 requiresManualReview 保留交主管核對，禁止直接合併或盲寫', async () => {
    const idbMod = await import('../services/offlineTxQueueDb');

    // 先於舊版 v2 表 `replica_failures` 寫入一筆缺少 storeId 的歷史待修復紀錄
    await idbMod.idbPutRecord(idbMod.LEGACY_V2_STORE_REPLICA_FAILURES, {
      id: 'scratch_sales_v1/S-999',
      collectionKey: 'scratch_sales_v1',
      docId: 'S-999',
      attempts: 2,
      createdAt: Date.now() - 60000,
      updatedAt: Date.now() - 30000
    });

    // 本機主帳同時存在 BRANCH_A 與 BRANCH_B 的 S-999（無法唯一判定舊紀錄歸屬）
    lsSession.storage.setItem(
      'scratch_wms_sales',
      JSON.stringify([
        { id: 'S-999', storeId: 'BRANCH_A', totalAmount: 500 },
        { id: 'S-999', storeId: 'BRANCH_B', totalAmount: 1500 }
      ])
    );

    idbOrigin.closeAndReloadFromDisk();
    vi.resetModules();
    vi.stubGlobal('localStorage', lsSession.storage);
    vi.stubGlobal('indexedDB', idbOrigin.factory);

    const sync = await import('../services/cloudSync');
    sync.setForceBackendApiForTest(true);
    const hydrated = await sync.hydrateOfflineQueuesFromIndexedDb();
    expect(hydrated.ambiguousReplicaCount).toBe(1);
    expect(hydrated.replicaFailureCount).toBe(1);

    const tasks = sync.getFailedReplicaSyncTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].requiresManualReview).toBe(true);
    expect(tasks[0].lastError).toBe('AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW');

    // 執行自動重試時，必須拒絕盲目合併寫入並保留該筆待主管核對任務
    const replicaStore = new Map<string, any>();
    const retryRes = await sync.retryFailedReplicaSyncTasks({
      commitSingle: async task => {
        replicaStore.set(`${task.collectionKey}/${task.scopedDocId || task.docId}`, structuredClone(task.data));
      },
      readBackSingle: async task =>
        replicaStore.get(`${task.collectionKey}/${task.scopedDocId || task.docId}`) ?? null
    });
    expect(retryRes.recovered).toBe(0);
    expect(retryRes.remainingIds).toEqual(['scratch_sales_v1/S-999']);
    expect(replicaStore.size).toBe(0);
  });

  it('P0-03-C4：後端 SharedCloudStore 正規化副本路徑依分店隔離 (BRANCH_A__S-101 vs BRANCH_B__S-101)，跨店同號互不覆蓋', async () => {
    const serverDir = createTempDir('server-replica');
    const { adapter, rawDocs } = createIsolatedInMemoryFirestoreAdapter();
    const store = createSharedCloudStore({
      dbFilePath: path.join(serverDir, 'db.json'),
      firestoreAdapter: adapter
    });

    await store.saveSingleDoc('products', [
      {
        id: 'p-rep-1',
        gameNo: '610',
        name: '百萬大富翁',
        denomination: 500,
        ticketsPerBook: 50,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 1, looseTickets: 10 },
        stockBranchB: { books: 1, looseTickets: 10 },
        currentStock: 120
      }
    ]);

    await store.executeAtomicMutation({
      opId: 'OP-REP-A-101',
      saleId: 'S-101',
      storeId: 'BRANCH_A',
      clientId: 'pos-a1',
      timestamp: Date.now(),
      upserts: {
        sales: [
          {
            id: 'S-101',
            saleNo: 'S-101',
            storeId: 'BRANCH_A',
            totalAmount: 500,
            items: [{ productId: 'p-rep-1', qty: 1, unitPrice: 500, subtotal: 500 }]
          }
        ]
      },
      stockDeltas: [
        { productId: 'p-rep-1', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 50 }
      ]
    });

    await store.executeAtomicMutation({
      opId: 'OP-REP-B-101',
      saleId: 'S-101',
      storeId: 'BRANCH_B',
      clientId: 'pos-b1',
      timestamp: Date.now(),
      upserts: {
        sales: [
          {
            id: 'S-101',
            saleNo: 'S-101',
            storeId: 'BRANCH_B',
            totalAmount: 1500,
            items: [{ productId: 'p-rep-1', qty: 3, unitPrice: 500, subtotal: 1500 }]
          }
        ]
      },
      stockDeltas: [
        { productId: 'p-rep-1', stockKey: 'stockBranchB', dBooks: 0, dLoose: -3, ticketsPerBook: 50 }
      ]
    });

    const salesLedger = (await store.getSingleDoc('sales')).payload;
    expect(salesLedger).toHaveLength(2);

    const repA = rawDocs.get('scratch_sales_v1/BRANCH_A__S-101')?.data;
    const repB = rawDocs.get('scratch_sales_v1/BRANCH_B__S-101')?.data;
    expect(repA?.storeId).toBe('BRANCH_A');
    expect(repA?.totalAmount).toBe(500);
    expect(repB?.storeId).toBe('BRANCH_B');
    expect(repB?.totalAmount).toBe(1500);
  });

  // ===========================================================================
  // R5 第三節要求：兩個獨立瀏覽器工作階段 + 實際磁碟持久化 IndexedDB + 隔離後端對帳演練
  // ===========================================================================
  it('R6 雙瀏覽器工作階段 + 磁碟持久化 IndexedDB + 隔離後端全流程對帳：斷線重啟、跨店同號、最後一張搶售及日結對帳零差額', async () => {
    const drillDir = createTempDir('two-browser-sessions');
    const { adapter, rawDocs } = createIsolatedInMemoryFirestoreAdapter();
    const sharedBackend = createSharedCloudStore({
      dbFilePath: path.join(drillDir, 'shared-cloud-db.json'),
      firestoreAdapter: adapter
    });

    // 建立兩個完全獨立的瀏覽器工作階段儲存區（各自擁有獨立 IndexedDB 磁碟檔與 localStorage 磁碟檔）
    const sessionAIdb = createDiskBackedIndexedDbOrigin(drillDir, 'BROWSER_SESSION_A');
    const sessionALs = createDiskBackedLocalStorage(drillDir, 'BROWSER_SESSION_A');
    const sessionBIdb = createDiskBackedIndexedDbOrigin(drillDir, 'BROWSER_SESSION_B');
    const sessionBLs = createDiskBackedLocalStorage(drillDir, 'BROWSER_SESSION_B');

    const failureLogs: Array<{ stage: string; session: string; code: string; detail: string }> = [];

    // 初始主檔庫存：
    // - p-std (面額 200)：BRANCH_A 散張 20 張、BRANCH_B 散張 20 張
    // - p-last (面額 500)：BRANCH_A 僅剩最後 1 張 (611-099001-050)
    await sharedBackend.saveSingleDoc('products', [
      {
        id: 'p-std',
        gameNo: '610',
        name: '金馬迎春200',
        denomination: 200,
        ticketsPerBook: 100,
        bookPrice: 20000,
        costPerBook: 18000,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 20 },
        stockBranchB: { books: 0, looseTickets: 20 },
        currentStock: 40
      },
      {
        id: 'p-last',
        gameNo: '611',
        name: '終極大獎500',
        denomination: 500,
        ticketsPerBook: 50,
        bookPrice: 25000,
        costPerBook: 22500,
        stockHQ: { books: 0, looseTickets: 0 },
        stockBranchA: { books: 0, looseTickets: 1 },
        stockBranchB: { books: 0, looseTickets: 0 },
        currentStock: 1
      }
    ]);

    let networkOnline = false;

    const mountBrowserSession = async (
      idb: ReturnType<typeof createDiskBackedIndexedDbOrigin>,
      ls: ReturnType<typeof createDiskBackedLocalStorage>
    ) => {
      vi.resetModules();
      vi.stubGlobal('localStorage', ls.storage);
      vi.stubGlobal('indexedDB', idb.factory);
      vi.stubGlobal('fetch', async (url: any, init?: any) => {
        const urlStr = String(url);
        if (!networkOnline) {
          throw new TypeError('Failed to fetch: ERR_INTERNET_DISCONNECTED');
        }
        if (
          (urlStr.includes('/api/sync/atomic-transaction') ||
            urlStr.includes('/api/sync/atomic-mutation')) &&
          init?.method === 'POST'
        ) {
          const body = JSON.parse(String(init?.body || '{}'));
          try {
            const res = await sharedBackend.executeAtomicMutation({
              upserts: body.upserts,
              stockDeltas: body.stockDeltas,
              opId: body.opId,
              saleId: body.saleId,
              storeId: body.storeId,
              clientId: body.clientId,
              timestamp: body.timestamp
            });
            return new Response(JSON.stringify({ ok: true, timestamp: Date.now(), ...res }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          } catch (err: any) {
            const status = isStoreDomainError(err) ? err.statusCode : 500;
            const code = isStoreDomainError(err) ? err.code : 'INTERNAL_ERROR';
            return new Response(
              JSON.stringify({ ok: false, errorCode: code, error: err?.message || code }),
              { status, headers: { 'Content-Type': 'application/json' } }
            );
          }
        }
        const getMatch = urlStr.match(/\/api\/sync\/([^/?]+)/);
        if (getMatch && (!init?.method || init.method === 'GET')) {
          const docKey = decodeURIComponent(getMatch[1]);
          const doc = await sharedBackend.getSingleDoc(docKey);
          return new Response(JSON.stringify({ ok: true, ...doc }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

      const syncMod = await import('../services/cloudSync');
      syncMod.setForceBackendApiForTest(true);
      const apiMod = await import('../services/api');
      return { syncMod, apiMod };
    };

    const commitReplicaToSharedAdapter = async (task: any) => {
      const targetId = task.scopedDocId || task.docId;
      await adapter.setDoc(
        adapter.doc(adapter.db as any, task.collectionKey, targetId),
        structuredClone(task.data),
        { merge: true }
      );
    };
    const readReplicaFromSharedAdapter = async (task: any) => {
      const targetId = task.scopedDocId || task.docId;
      const snap = await adapter.getDoc(adapter.doc(adapter.db as any, task.collectionKey, targetId));
      return snap.exists() ? (snap.data() as Record<string, any>) : null;
    };

    // -------------------------------------------------------------------------
    // 階段 1：網路斷線期間，瀏覽器工作階段 A (BRANCH_A) 與工作階段 B (BRANCH_B)
    //         各自產生離線交易（包含跨店同號 S-CROSS-101）與待修復副本任務，並落盤至各自 IndexedDB
    // -------------------------------------------------------------------------
    networkOnline = false;
    {
      const { syncMod } = await mountBrowserSession(sessionAIdb, sessionALs);
      for (let i = 1; i <= 3; i++) {
        const saleId = i === 1 ? 'S-CROSS-101' : `S-OFF-A-${i}`;
        const r = await syncMod.executeAtomicCloudMutation({
          opId: `OP-SESS-A-${i}`,
          saleId,
          storeId: 'BRANCH_A',
          orgId: 'ORG_MAIN',
          upserts: {
            sales: [
              {
                id: saleId,
                saleNo: saleId,
                storeId: 'BRANCH_A',
                orgId: 'ORG_MAIN',
                paymentMethod: 'cash',
                totalAmount: 400,
                saleDate: '2026-12-18 10:15:00',
                items: [
                  {
                    productId: 'p-std',
                    gameNo: '610',
                    productName: '金馬迎春200',
                    denomination: 200,
                    saleType: 'loose_ticket',
                    qty: 2,
                    unitPrice: 200,
                    subtotal: 400
                  }
                ]
              }
            ]
          },
          stockDeltas: [
            { productId: 'p-std', stockKey: 'stockBranchA', dBooks: 0, dLoose: -2, ticketsPerBook: 100 }
          ]
        });
        expect(r.ok).toBe(false);
        expect(r.outcome).toBe('queued_offline');
        failureLogs.push({
          stage: 'OFFLINE_QUEUE_ENQUEUE',
          session: 'BROWSER_SESSION_A',
          code: 'NETWORK_OFFLINE_QUEUED',
          detail: `opId=OP-SESS-A-${i}, saleId=${saleId}`
        });
      }
      await syncMod.recordFailedReplicaIdsDurable(['sales/S-CROSS-101'], {
        orgId: 'ORG_MAIN',
        storeId: 'BRANCH_A',
        upserts: {
          sales: [{ id: 'S-CROSS-101', storeId: 'BRANCH_A', orgId: 'ORG_MAIN', totalAmount: 400 }]
        }
      });
      expect(
        sessionAIdb.inspectRawDiskImage()['scratch_wms_offline_tx_db_v1']?.stores['pending_ops_v2']
          ?.records
      ).toHaveLength(3);
      sessionAIdb.closeAndReloadFromDisk();
    }

    {
      const { syncMod } = await mountBrowserSession(sessionBIdb, sessionBLs);
      for (let i = 1; i <= 2; i++) {
        const saleId = i === 1 ? 'S-CROSS-101' : `S-OFF-B-${i}`;
        const r = await syncMod.executeAtomicCloudMutation({
          opId: `OP-SESS-B-${i}`,
          saleId,
          storeId: 'BRANCH_B',
          orgId: 'ORG_MAIN',
          upserts: {
            sales: [
              {
                id: saleId,
                saleNo: saleId,
                storeId: 'BRANCH_B',
                orgId: 'ORG_MAIN',
                paymentMethod: 'cash',
                totalAmount: 600,
                saleDate: '2026-12-18 10:20:00',
                items: [
                  {
                    productId: 'p-std',
                    gameNo: '610',
                    productName: '金馬迎春200',
                    denomination: 200,
                    saleType: 'loose_ticket',
                    qty: 3,
                    unitPrice: 200,
                    subtotal: 600
                  }
                ]
              }
            ]
          },
          stockDeltas: [
            { productId: 'p-std', stockKey: 'stockBranchB', dBooks: 0, dLoose: -3, ticketsPerBook: 100 }
          ]
        });
        expect(r.ok).toBe(false);
        expect(r.outcome).toBe('queued_offline');
        failureLogs.push({
          stage: 'OFFLINE_QUEUE_ENQUEUE',
          session: 'BROWSER_SESSION_B',
          code: 'NETWORK_OFFLINE_QUEUED',
          detail: `opId=OP-SESS-B-${i}, saleId=${saleId}`
        });
      }
      await syncMod.recordFailedReplicaIdsDurable(['sales/S-CROSS-101'], {
        orgId: 'ORG_MAIN',
        storeId: 'BRANCH_B',
        upserts: {
          sales: [{ id: 'S-CROSS-101', storeId: 'BRANCH_B', orgId: 'ORG_MAIN', totalAmount: 600 }]
        }
      });
      expect(
        sessionBIdb.inspectRawDiskImage()['scratch_wms_offline_tx_db_v1']?.stores['pending_ops_v2']
          ?.records
      ).toHaveLength(2);
      sessionBIdb.closeAndReloadFromDisk();
    }

    // -------------------------------------------------------------------------
    // 階段 2：兩個瀏覽器工作階段關閉後重新啟動，恢復網路連線，自真實磁碟 IndexedDB 還原並完成續傳與副本修復
    // -------------------------------------------------------------------------
    networkOnline = true;
    {
      const { syncMod } = await mountBrowserSession(sessionAIdb, sessionALs);
      const hydA = await syncMod.hydrateOfflineQueuesFromIndexedDb();
      expect(hydA.pendingCount).toBe(3);
      expect(hydA.replicaFailureCount).toBe(1);

      const flushA = await syncMod.reconcilePendingAtomicOps({ skipCrossTabLease: true });
      expect(flushA.confirmedIds).toHaveLength(3);
      expect(flushA.remainingPendingIds).toHaveLength(0);

      const repA = await syncMod.retryFailedReplicaSyncTasks({
        orgId: 'ORG_MAIN',
        storeId: 'BRANCH_A',
        commitSingle: commitReplicaToSharedAdapter,
        readBackSingle: readReplicaFromSharedAdapter
      });
      expect(repA.recovered).toBe(1);
      expect(repA.remainingIds).toEqual([]);
      sessionAIdb.closeAndReloadFromDisk();
    }

    {
      const { syncMod } = await mountBrowserSession(sessionBIdb, sessionBLs);
      const hydB = await syncMod.hydrateOfflineQueuesFromIndexedDb();
      expect(hydB.pendingCount).toBe(2);
      expect(hydB.replicaFailureCount).toBe(1);

      const flushB = await syncMod.reconcilePendingAtomicOps({ skipCrossTabLease: true });
      expect(flushB.confirmedIds).toHaveLength(2);
      expect(flushB.remainingPendingIds).toHaveLength(0);

      const repB = await syncMod.retryFailedReplicaSyncTasks({
        orgId: 'ORG_MAIN',
        storeId: 'BRANCH_B',
        commitSingle: commitReplicaToSharedAdapter,
        readBackSingle: readReplicaFromSharedAdapter
      });
      expect(repB.recovered).toBe(1);
      expect(repB.remainingIds).toEqual([]);
      sessionBIdb.closeAndReloadFromDisk();
    }

    // 驗證跨店同號 S-CROSS-101 於主帳與正規化副本兩邊均各自獨立保留
    expect(rawDocs.get('scratch_sales_v1/ORG_MAIN__BRANCH_A__S-CROSS-101')?.data?.totalAmount).toBe(
      400
    );
    expect(rawDocs.get('scratch_sales_v1/ORG_MAIN__BRANCH_B__S-CROSS-101')?.data?.totalAmount).toBe(
      600
    );

    // -------------------------------------------------------------------------
    // 階段 3：同分店兩台終端同時搶售最後一張刮刮樂 (611-099001-050)
    // -------------------------------------------------------------------------
    const lastSerial = '611-099001-050';
    const raceAttempt = async (terminalId: string) => {
      try {
        const res = await sharedBackend.executeAtomicMutation({
          opId: `OP-RACE-${terminalId}`,
          saleId: `S-LAST-${terminalId}`,
          storeId: 'BRANCH_A',
          clientId: terminalId,
          timestamp: Date.now(),
          upserts: {
            sales: [
              {
                id: `S-LAST-${terminalId}`,
                saleNo: `S-LAST-${terminalId}`,
                storeId: 'BRANCH_A',
                orgId: 'ORG_MAIN',
                paymentMethod: 'cash',
                totalAmount: 500,
                saleDate: '2026-12-18 11:00:00',
                items: [
                  {
                    productId: 'p-last',
                    gameNo: '611',
                    productName: '終極大獎500',
                    denomination: 500,
                    saleType: 'loose_ticket',
                    qty: 1,
                    unitPrice: 500,
                    subtotal: 500,
                    ticketBarcodes: [lastSerial]
                  }
                ]
              }
            ],
            sold_tickets: [
              {
                id: lastSerial,
                serial: lastSerial,
                rawBarcode: lastSerial,
                productId: 'p-last',
                storeId: 'BRANCH_A',
                saleId: `S-LAST-${terminalId}`,
                status: 'SOLD'
              }
            ]
          },
          stockDeltas: [
            { productId: 'p-last', stockKey: 'stockBranchA', dBooks: 0, dLoose: -1, ticketsPerBook: 50 }
          ]
        });
        return { ok: true as const, terminalId, res };
      } catch (err: any) {
        const code = isStoreDomainError(err) ? err.code : String(err?.message || err);
        const statusCode = isStoreDomainError(err) ? err.statusCode : 500;
        failureLogs.push({
          stage: 'LAST_TICKET_CONCURRENT_RACE',
          session: terminalId,
          code,
          detail: `status=${statusCode}, ticket=${lastSerial}`
        });
        return { ok: false as const, terminalId, code, statusCode };
      }
    };

    const [race1, race2] = await Promise.all([
      raceAttempt('SESSION_A_TERMINAL_1'),
      raceAttempt('SESSION_B_TERMINAL_2')
    ]);
    const raceWinners = [race1, race2].filter(r => r.ok);
    const raceLosers = [race1, race2].filter(r => !r.ok);
    expect(raceWinners).toHaveLength(1);
    expect(raceLosers).toHaveLength(1);
    expect(raceLosers[0].statusCode).toBe(409);
    expect(['INSUFFICIENT_STOCK', 'DUPLICATE_TICKET_SOLD']).toContain(raceLosers[0].code);

    // -------------------------------------------------------------------------
    // 階段 4：雙店日結交班與主帳／庫存／金額逐筆對帳
    // -------------------------------------------------------------------------
    const finalProducts = (await sharedBackend.getSingleDoc('products')).payload as any[];
    const finalSales = (await sharedBackend.getSingleDoc('sales')).payload as any[];

    // 預期交易筆數：
    // - BRANCH_A：離線續傳 3 筆 (各 400 元 = 1,200 元，售出 p-std 6 張) + 最後一張搶售勝出 1 筆 (500 元，售出 p-last 1 張) = 4 筆、1,700 元
    // - BRANCH_B：離線續傳 2 筆 (各 600 元 = 1,200 元，售出 p-std 6 張) = 2 筆、1,200 元
    // 合計 6 筆確認交易，總營收 2,900 元
    const branchASales = finalSales.filter(s => s.storeId === 'BRANCH_A');
    const branchBSales = finalSales.filter(s => s.storeId === 'BRANCH_B');
    expect(finalSales).toHaveLength(6);
    expect(branchASales).toHaveLength(4);
    expect(branchBSales).toHaveLength(2);

    const pStd = finalProducts.find(p => p.id === 'p-std')!;
    const pLast = finalProducts.find(p => p.id === 'p-last')!;

    const expectedBranchATickets = (20 - 6) + (1 - 1); // 14 + 0 = 14
    const actualBranchATickets =
      pStd.stockBranchA.looseTickets + pLast.stockBranchA.looseTickets;
    const expectedBranchBTickets = 20 - 6; // 14
    const actualBranchBTickets =
      pStd.stockBranchB.looseTickets + pLast.stockBranchB.looseTickets;

    const inventoryDiffBranchA = actualBranchATickets - expectedBranchATickets;
    const inventoryDiffBranchB = actualBranchBTickets - expectedBranchBTickets;
    expect(inventoryDiffBranchA).toBe(0);
    expect(inventoryDiffBranchB).toBe(0);
    expect(pLast.stockBranchA.looseTickets).toBe(0);

    // 載入工作階段 A 與 B 執行當日交班日結預覽與正式交班對帳
    const { apiMod: apiA } = await mountBrowserSession(sessionAIdb, sessionALs);
    sessionALs.storage.setItem('scratch_wms_products', JSON.stringify(finalProducts));
    sessionALs.storage.setItem('scratch_wms_sales', JSON.stringify(finalSales));
    const handoverPreviewA = await apiA.api.calculateDailyShiftPreview(
      'BRANCH_A',
      '2026-12-18',
      5000,
      0
    );
    expect(handoverPreviewA.cashSalesTotal).toBe(1700);
    expect(handoverPreviewA.expectedDrawerCash).toBe(6700);
    const handoverReportA = await apiA.api.createShiftHandoverReport({
      storeId: 'BRANCH_A',
      shiftDate: '2026-12-18',
      cashierName: 'A店早班收銀',
      openingCash: 5000,
      actualCountedCash: 6700
    });
    expect(handoverReportA.ok).toBe(true);
    expect(handoverReportA.variance).toBe(0);

    const { apiMod: apiB } = await mountBrowserSession(sessionBIdb, sessionBLs);
    sessionBLs.storage.setItem('scratch_wms_products', JSON.stringify(finalProducts));
    sessionBLs.storage.setItem('scratch_wms_sales', JSON.stringify(finalSales));
    const handoverPreviewB = await apiB.api.calculateDailyShiftPreview(
      'BRANCH_B',
      '2026-12-18',
      5000,
      0
    );
    expect(handoverPreviewB.cashSalesTotal).toBe(1200);
    expect(handoverPreviewB.expectedDrawerCash).toBe(6200);
    const handoverReportB = await apiB.api.createShiftHandoverReport({
      storeId: 'BRANCH_B',
      shiftDate: '2026-12-18',
      cashierName: 'B店早班收銀',
      openingCash: 5000,
      actualCountedCash: 6200
    });
    expect(handoverReportB.ok).toBe(true);
    expect(handoverReportB.variance).toBe(0);

    const drillSummary = {
      totalConfirmedTxCount: finalSales.length,
      branchATxCount: branchASales.length,
      branchBTxCount: branchBSales.length,
      branchARevenue: handoverPreviewA.cashSalesTotal,
      branchBRevenue: handoverPreviewB.cashSalesTotal,
      expectedEndingTicketsTotal: expectedBranchATickets + expectedBranchBTickets,
      actualEndingTicketsTotal: actualBranchATickets + actualBranchBTickets,
      inventoryDiffBranchA,
      inventoryDiffBranchB,
      inventoryDiffTotal: inventoryDiffBranchA + inventoryDiffBranchB,
      dailySettlementDiffBranchA: handoverReportA.variance,
      dailySettlementDiffBranchB: handoverReportB.variance,
      dailySettlementDiffTotal: (handoverReportA.variance || 0) + (handoverReportB.variance || 0),
      crossStoreSameIdPreserved: {
        branchAS101: rawDocs.get('scratch_sales_v1/ORG_MAIN__BRANCH_A__S-CROSS-101')?.data?.totalAmount,
        branchBS101: rawDocs.get('scratch_sales_v1/ORG_MAIN__BRANCH_B__S-CROSS-101')?.data?.totalAmount
      },
      lastTicketRaceWinner: raceWinners[0].terminalId,
      lastTicketRaceRejected: {
        terminal: raceLosers[0].terminalId,
        status: raceLosers[0].statusCode,
        code: raceLosers[0].code
      },
      failureLogs
    };

    r6EvidenceMetrics.twoSessionIndexedDbReconciliation = drillSummary;
    console.log('[R6_TWO_SESSION_RECONCILIATION_EVIDENCE]', JSON.stringify(drillSummary));

    sessionAIdb.closeAndReloadFromDisk();
    sessionBIdb.closeAndReloadFromDisk();
  });
});
