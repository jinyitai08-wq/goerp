/**
 * Cloud Run 前端效能診斷計時器、冪等 UUID 產生器與掃碼入庫本地暫存持久化工具
 * - 透過 console.time / console.timeEnd 精準輸出前端記憶體運算與後端 API 往返耗時，方便於 F12 Console 釐清瓶頸
 * - 提供掃碼入庫 localStorage 持久化（防瀏覽器意外關閉遺失刷入紀錄）與每滿 10 筆自動打包批次門檻常數
 */

export interface PerfMetricEntry {
  operation: string;
  label: string;
  durationMs: number;
  timestamp: number;
  ok: boolean;
}

export const INBOUND_AUTO_BATCH_THRESHOLD = 10;
export const INBOUND_STAGED_STORAGE_PREFIX = 'scratch_wms_inbound_staged_v1_';

const MAX_RECENT_PERF_ENTRIES = 100;
const recentPerfMetrics: PerfMetricEntry[] = [];
let perfSeqCounter = 0;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function shouldEmitConsoleTimer(): boolean {
  // 在 Vitest 單元測試預設不洗版 console.time，除非測試顯式開啟 globalThis.__ENABLE_PERF_CONSOLE_TIME__
  const g = globalThis as Record<string, any>;
  if (g.__ENABLE_PERF_CONSOLE_TIME__ === true) return true;
  if (typeof process !== 'undefined' && process.env && process.env.VITEST) return false;
  return typeof console !== 'undefined' && typeof console.time === 'function' && typeof console.timeEnd === 'function';
}

/**
 * 包裝同步或非同步操作，自動於 F12 Console 輸出 `[Perf] <operation> #<seq>` 的 console.time / console.timeEnd
 */
export async function withPerfTimer<T>(operation: string, fn: () => Promise<T> | T): Promise<T> {
  const seq = ++perfSeqCounter;
  const label = `[Perf] ${operation} #${seq}`;
  const emitConsole = shouldEmitConsoleTimer();
  const startedAt = nowMs();

  if (emitConsole) {
    try {
      console.time(label);
    } catch {}
  }

  let ok = true;
  try {
    return await fn();
  } catch (err) {
    ok = false;
    throw err;
  } finally {
    const durationMs = Math.round((nowMs() - startedAt) * 100) / 100;
    if (emitConsole) {
      try {
        console.timeEnd(label);
      } catch {}
    }
    recentPerfMetrics.push({
      operation,
      label,
      durationMs,
      timestamp: Date.now(),
      ok
    });
    if (recentPerfMetrics.length > MAX_RECENT_PERF_ENTRIES) {
      recentPerfMetrics.splice(0, recentPerfMetrics.length - MAX_RECENT_PERF_ENTRIES);
    }
  }
}

export function startPerfSpan(operation: string): { label: string; end: (ok?: boolean) => number } {
  const seq = ++perfSeqCounter;
  const label = `[Perf] ${operation} #${seq}`;
  const emitConsole = shouldEmitConsoleTimer();
  const startedAt = nowMs();
  let ended = false;

  if (emitConsole) {
    try {
      console.time(label);
    } catch {}
  }

  return {
    label,
    end: (ok: boolean = true) => {
      if (ended) return 0;
      ended = true;
      const durationMs = Math.round((nowMs() - startedAt) * 100) / 100;
      if (emitConsole) {
        try {
          console.timeEnd(label);
        } catch {}
      }
      recentPerfMetrics.push({
        operation,
        label,
        durationMs,
        timestamp: Date.now(),
        ok
      });
      if (recentPerfMetrics.length > MAX_RECENT_PERF_ENTRIES) {
        recentPerfMetrics.splice(0, recentPerfMetrics.length - MAX_RECENT_PERF_ENTRIES);
      }
      return durationMs;
    }
  };
}

export function getPerfMetricsSnapshot(): PerfMetricEntry[] {
  return [...recentPerfMetrics];
}

export function clearPerfMetricsSnapshot(): void {
  recentPerfMetrics.length = 0;
}

/**
 * 產生符合冪等防呆要求的唯一交易識別碼 (UUID v4)
 */
export function generateIdempotencyUuid(): string {
  if (typeof globalThis !== 'undefined' && typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getStagedInboundStorageKey(storeId: string, scope: string = 'inline'): string {
  const cleanStore = String(storeId || 'HQ').trim() || 'HQ';
  return `${INBOUND_STAGED_STORAGE_PREFIX}${scope}_${cleanStore}`;
}

export function loadPersistedStagedInbound<T>(storeId: string, scope: string = 'inline'): T[] {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return [];
    const raw = globalThis.localStorage.getItem(getStagedInboundStorageKey(storeId, scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function savePersistedStagedInbound<T>(storeId: string, items: T[], scope: string = 'inline'): boolean {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return false;
    const key = getStagedInboundStorageKey(storeId, scope);
    if (!Array.isArray(items) || items.length === 0) {
      globalThis.localStorage.removeItem(key);
      return true;
    }
    globalThis.localStorage.setItem(key, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

export function clearPersistedStagedInbound(storeId: string, scope: string = 'inline'): void {
  try {
    if (typeof globalThis === 'undefined' || !globalThis.localStorage) return;
    globalThis.localStorage.removeItem(getStagedInboundStorageKey(storeId, scope));
  } catch {}
}
