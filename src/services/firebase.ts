import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import * as firestorePkg from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import { firebaseConfig } from './firebaseConfig';

// Silence verbose internal @firebase/firestore gRPC quota/backoff console errors;
// CloudSync handles quota fallback and self-healing via the Express /api/sync backend and localStorage.
try {
  if (typeof firestorePkg.setLogLevel === 'function') {
    firestorePkg.setLogLevel('silent');
  }
} catch {}

// Initialize primary Firebase App
const app: FirebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

let indexedDbPersistenceActive = false;
let recoveryGeneration = 0;

/**
 * 清理早期版本 persistentLocalCache 遺留於瀏覽器之損毀或超限 (>1MB) IndexedDB 佇列，
 * 防止舊佇列鎖死通道或多分頁鎖定，確保本機變更透過 memoryLocalCache + 交易式合併即時寫入雲端。
 */
function purgeLegacyFirestoreIndexedDb(): void {
  try {
    const isVitest = typeof process !== 'undefined' && Boolean((process as any).env?.VITEST);
    if (isVitest) return;
    const idb: any = typeof globalThis !== 'undefined' ? (globalThis as any).indexedDB : null;
    if (!idb || typeof idb.databases !== 'function' || typeof idb.deleteDatabase !== 'function') return;
    Promise.resolve(idb.databases())
      .then((dbs: Array<{ name?: string }>) => {
        if (!Array.isArray(dbs)) return;
        for (const entry of dbs) {
          const name = String(entry?.name || '');
          if (name.startsWith('firestore/')) {
            try {
              idb.deleteDatabase(name);
            } catch {}
          }
        }
      })
      .catch(() => {});
  } catch {}
}

/**
 * 建立穩定之 Firestore 實例：
 * 在瀏覽器端採用 `experimentalForceLongPolling: true` 搭配 `memoryLocalCache()`，
 * 徹底避免 Cloud Run / 反向代理 / iframe 環境下 WebChannel 半開切換長輪詢時觸發
 * `@firebase/firestore (12.18.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815)`。
 */
function createFirestoreInstanceForApp(targetApp: FirebaseApp): Firestore {
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';
  purgeLegacyFirestoreIndexedDb();

  const memCacheFactory = (firestorePkg as any).memoryLocalCache;
  const transportOpts = isBrowser
    ? { experimentalForceLongPolling: true }
    : { experimentalAutoDetectLongPolling: true };

  if (typeof memCacheFactory === 'function') {
    try {
      return firestorePkg.initializeFirestore(
        targetApp,
        {
          ...transportOpts,
          localCache: memCacheFactory()
        },
        databaseId
      );
    } catch {
      // Fallback if Firestore instance was already initialized on targetApp
    }
  }

  try {
    return firestorePkg.initializeFirestore(targetApp, transportOpts, databaseId);
  } catch {
    return firestorePkg.getFirestore(targetApp, databaseId);
  }
}

let activeDb: Firestore = createFirestoreInstanceForApp(app);

/**
 * 動態代理目前健康的 Firestore 實例（若發生 SDK 內部斷言錯誤 b815 自動熱切換至全新實例）
 */
export function getActiveFirestoreDb(): Firestore {
  return activeDb;
}

/**
 * 當 `@firebase/firestore` 因極端網路瞬斷觸發 `INTERNAL ASSERTION FAILED (ID: b815 / ca9)` 導致內部 AsyncQueue 鎖死時，
 * 自動建立全新隔離的 FirebaseApp 與 Firestore 實例，無須使用者重整網頁或清除瀏覽器資料即可立即恢復雲端讀寫。
 */
export function recreateFirestoreAfterInternalAssertion(): Firestore {
  recoveryGeneration += 1;
  const recoveryAppName = `scratch-fs-recovery-${Date.now()}-${recoveryGeneration}`;
  try {
    const freshApp = initializeApp(firebaseConfig, recoveryAppName);
    activeDb = createFirestoreInstanceForApp(freshApp);
  } catch {
    // Keep existing activeDb if mocked in unit test environment
  }
  return activeDb;
}

export const db: Firestore = activeDb;

export function isIndexedDbPersistenceEnabled(): boolean {
  return indexedDbPersistenceActive;
}

export default app;

export { app };
