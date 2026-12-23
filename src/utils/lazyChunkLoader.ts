import React from 'react';
import { UserAccount } from '../types';
import { isSuperAdminAccount } from '../services/permissions';

const loadedChunkIds = new Set<string>();
const inFlightPreloads = new Map<string, Promise<unknown>>();
let posPreloadCompletedForUserId: string | null = null;

export class ChunkLoadFailureError extends Error {
  public readonly chunkId: string;
  public readonly isVersionSkewLikely: boolean;
  public readonly causeError: unknown;

  constructor(chunkId: string, causeError: unknown) {
    const rawMsg = causeError instanceof Error ? causeError.message : String(causeError || 'CHUNK_LOAD_FAILED');
    const isSkew =
      rawMsg.includes('Failed to fetch dynamically imported module') ||
      rawMsg.includes('Importing a module script failed') ||
      rawMsg.includes('error loading dynamically imported module') ||
      rawMsg.includes('ChunkLoadError');
    super(
      isSkew
        ? `畫面模組 (${chunkId}) 版本已更新或網路暫時中斷，請點擊重試或重新整理取得最新版本。`
        : `畫面模組 (${chunkId}) 載入失敗：${rawMsg}`
    );
    this.name = 'ChunkLoadFailureError';
    this.chunkId = chunkId;
    this.isVersionSkewLikely = isSkew;
    this.causeError = causeError;
  }
}

export interface RetryableLazyHandle<T extends React.ComponentType<any>> {
  chunkId: string;
  Component: React.LazyExoticComponent<T>;
  preload: () => Promise<{ default: T }>;
  isCached: () => boolean;
}

export function createRetryableLazyComponent<T extends React.ComponentType<any>>(
  chunkId: string,
  importer: () => Promise<{ default: T }>,
  options?: { retryDelayMs?: number }
): RetryableLazyHandle<T> {
  const retryDelayMs = options?.retryDelayMs ?? 180;
  let resolvedModule: { default: T } | null = null;

  const loadWithRetry = async (): Promise<{ default: T }> => {
    if (resolvedModule) {
      loadedChunkIds.add(chunkId);
      return resolvedModule;
    }
    const existing = inFlightPreloads.get(chunkId) as Promise<{ default: T }> | undefined;
    if (existing) {
      return existing;
    }

    const task = (async () => {
      try {
        const mod = await importer();
        resolvedModule = mod;
        loadedChunkIds.add(chunkId);
        return mod;
      } catch (firstErr) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        try {
          const mod = await importer();
          resolvedModule = mod;
          loadedChunkIds.add(chunkId);
          return mod;
        } catch (secondErr) {
          throw new ChunkLoadFailureError(chunkId, secondErr || firstErr);
        }
      } finally {
        inFlightPreloads.delete(chunkId);
      }
    })();

    inFlightPreloads.set(chunkId, task);
    return task;
  };

  return {
    chunkId,
    Component: React.lazy(loadWithRetry),
    preload: loadWithRetry,
    isCached: () => loadedChunkIds.has(chunkId)
  };
}

export function shouldPreloadPosForUser(user: UserAccount | null | undefined): boolean {
  if (!user || user.mustChangePassword) return false;
  if (isSuperAdminAccount(user)) return true;
  return Boolean(user.permissions?.canPOSSale);
}

export async function preloadPosChunksForUser(
  user: UserAccount | null | undefined,
  posPreloaders: Array<() => Promise<unknown>>
): Promise<{ preloaded: boolean; reason: string; cachedChunks: string[] }> {
  if (!shouldPreloadPosForUser(user)) {
    return {
      preloaded: false,
      reason: 'USER_NO_POS_PERMISSION',
      cachedChunks: Array.from(loadedChunkIds)
    };
  }
  await Promise.all(posPreloaders.map(fn => fn()));
  posPreloadCompletedForUserId = user?.id || user?.username || 'pos_user';
  return {
    preloaded: true,
    reason: 'POS_PRELOADED_FOR_OFFLINE_READY',
    cachedChunks: Array.from(loadedChunkIds)
  };
}

export function getChunkPreloadDiagnostics(): {
  loadedChunks: string[];
  isPosOfflineReady: boolean;
  posPreloadedForUser: string | null;
} {
  return {
    loadedChunks: Array.from(loadedChunkIds),
    isPosOfflineReady: loadedChunkIds.has('sales_orders_pos'),
    posPreloadedForUser: posPreloadCompletedForUserId
  };
}

export function resetChunkPreloadStateForTest(): void {
  loadedChunkIds.clear();
  inFlightPreloads.clear();
  posPreloadCompletedForUserId = null;
}
