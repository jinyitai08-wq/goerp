import { describe, it, expect, vi, afterEach } from 'vitest';

const setDocMock = vi.fn();
const getDocFromServerMock = vi.fn();
const getDocMock = vi.fn();

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<any>('firebase/firestore');
  return {
    ...actual,
    doc: vi.fn((_db: any, col: string, id: string) => ({ path: `${col}/${id}`, id })),
    setDoc: (...args: any[]) => setDocMock(...args),
    getDocFromServer: (...args: any[]) => getDocFromServerMock(...args),
    getDoc: (...args: any[]) => getDocMock(...args),
    increment: (n: number) => ({ __inc: n })
  };
});

vi.mock('../services/firebase', () => ({
  default: {},
  app: {},
  db: { __mockDb: true },
  getActiveFirestoreDb: () => ({ __mockDb: true })
}));

import { incrementCloudCounterAtomically } from '../services/cloudSync';

describe('incrementCloudCounterAtomically 防重複遞增跳號保護', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setDocMock.mockReset();
    getDocFromServerMock.mockReset();
    getDocMock.mockReset();
  });

  it('當 Firestore setDoc(increment) 已成功但 getDocFromServer 回讀失敗時，不可再呼叫 /api/sync/counter/increment 造成重複 +2 跳號', async () => {
    setDocMock.mockResolvedValueOnce(undefined);
    getDocFromServerMock.mockRejectedValueOnce(new Error('network timeout on readback'));
    getDocMock.mockResolvedValueOnce({
      data: () => ({ payload: { sale_seq_C1: 347 } })
    });

    const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, value: 348 }), { status: 200 }));
    const origFetch = globalThis.fetch;
    const origWindow = (globalThis as any).window;
    globalThis.fetch = fetchSpy as any;
    (globalThis as any).window = { location: { origin: 'https://pos.example.com', hostname: 'pos.example.com' } };
    vi.stubEnv('VITEST', '');
    vi.stubEnv('NODE_ENV', 'production');

    try {
      const val = await incrementCloudCounterAtomically('sale_seq_C1', 1);
      expect(setDocMock).toHaveBeenCalledTimes(1);
      expect(getDocFromServerMock).toHaveBeenCalledTimes(1);
      expect(getDocMock).toHaveBeenCalledTimes(1);
      // 絕不應該 fallback 到後端再次遞增
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(val).toBe(347);
    } finally {
      vi.unstubAllEnvs();
      globalThis.fetch = origFetch;
      (globalThis as any).window = origWindow;
    }
  });
});
