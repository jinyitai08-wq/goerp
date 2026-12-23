import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { taipeiIso, toTaipeiDate } from '../utils/taipeiTime';

const src = (f: string) => fs.readFileSync(path.join(process.cwd(), 'src', f), 'utf-8');

describe('台灣時間與登入頁安全', () => {
  it('台灣早上 8 點前的交易歸在當天，不會記到前一天', () => {
    expect(taipeiIso(new Date('2026-12-01T23:30:00Z')).slice(0, 16)).toBe('2026-12-02T07:30');
    expect(toTaipeiDate('2026-12-01T23:30:00.000Z')).toBe('2026-12-02');
    expect(toTaipeiDate('2026-12-02 07:30')).toBe('2026-12-02');
  });
  it('登入頁不含任何預設密碼，也不能重設帳密', () => {
    const login = src('components/LoginView.tsx');
    expect(login).not.toMatch(/(HQ|CH|CF|WR)-\w+-2026|INITIAL_ACCOUNT_PASSWORDS|resetAllCoreAccounts|resetAllLoginLockouts/);
  });
  it('報表不含寫死的日期', () => {
    expect(src('components/ReportsView.tsx')).not.toMatch(/2026-0?8|2026-W/);
  });
});
