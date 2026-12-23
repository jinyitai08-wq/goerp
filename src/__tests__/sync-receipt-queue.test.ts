import { it, vi, expect, beforeEach, afterEach } from 'vitest';

const cache = new Map<string, string>();
beforeEach(() => {
  cache.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => cache.set(key, value),
    removeItem: (key: string) => cache.delete(key),
    clear: () => cache.clear()
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});
async function loadSync() {
  vi.resetModules();
  const c = await import('../services/cloudSync');
  c.setForceBackendApiForTest(true);
  return c;
}
function payload(i: number) {
  const saleId = 's' + i;
  return { saleId, skipFirestore: true,
    upserts: { scratch_sales_v1: [{ id: saleId, storeId: 'HQ', totalAmount: 100 }] } };
}

for (const status of [503, 409]) {
  it('retains all 201 records on reload after HTTP ' + status, async () => {
    const c = await loadSync();
    vi.stubGlobal('fetch', async () => new Response('{"ok":false}', { status }));
    for (let i = 1; i <= 201; i++) await c.executeAtomicCloudMutation(payload(i));
    const ids = (m: typeof c) => (status === 503 ? m.getPendingAtomicSyncOps() :
      m.getConflictedAtomicSyncOps()).map(row => row.saleId);
    expect(ids(c)).toHaveLength(201);
    expect(ids(await loadSync())).toEqual(ids(c));
  });
}

for (const [body, valid] of [
  ['{"ok":false}', false], ['<html>offline</html>', false],
  ['{"ok":true}', false], ['{"ok":true,"version":1}', false],
  ['{"ok":true,"committed":true,"version":1,"opId":"s1","saleId":"s1","storeId":"HQ"}', true]
] as const) {
  it('checks the atomic response ' + body, async () => {
    const c = await loadSync();
    vi.stubGlobal('fetch', async () => new Response(body, { status: 200 }));
    const result = await c.executeAtomicCloudMutation(payload(1));
    expect(result.ok).toBe(valid);
    expect(c.getSyncStatus().status === 'synced').toBe(valid);
    expect(c.getPendingAtomicSyncOps().length).toBe(valid ? 0 : 1);
  });
}

it('keeps a pending operation until a valid replay receipt arrives', async () => {
  const c = await loadSync();
  const replies = [new Response('{}', {status: 503}), new Response('{"ok":false}'),
    new Response('{"ok":true,"committed":true,"version":4,"idempotentReplay":true,"opId":"s1","saleId":"s1","storeId":"HQ"}')];
  vi.stubGlobal('fetch', async () => replies.shift());
  await c.executeAtomicCloudMutation(payload(1));
  const first = await c.reconcilePendingAtomicOps();
  expect(first.confirmedIds).toEqual([]);
  expect(c.getPendingAtomicSyncOps()).toHaveLength(1);
  expect((await c.reconcilePendingAtomicOps()).confirmedIds).toEqual(['s1']);
  expect(c.getPendingAtomicSyncOps()).toHaveLength(0);
});

it('does not claim local persistence after a storage quota error', async () => {
  const c = await loadSync();
  vi.spyOn(globalThis.localStorage, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError');
  });
  vi.stubGlobal('fetch', async () => new Response('{}', {status: 503}));
  const result = await c.executeAtomicCloudMutation(payload(1));
  expect(c.getPendingAtomicSyncOps()).toHaveLength(1);
  expect(result.errorCode).toBe('QUEUE_STORAGE_FAILED');
  expect(c.getSyncStatus().status).toBe('error');
});
