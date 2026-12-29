import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { parseTaiwanLotteryBarcode } from '../utils/scratchBarcodeRules';

/**
 * 依 2026-12-29 門市現場影片重建：
 * 影片一：00244934071 以每字約 270ms 慢速輸入
 * 影片二：039897-032 的「0」放開訊號延遲，Windows 自動重複送出，變成 0039897000000000032
 */
type Listener = (e: any) => void;

describe('掃描器慢速傳輸與按鍵自動重複', () => {
  let listeners: Record<string, Listener[]>;
  let service: any;
  let isUnwantedKeyAutoRepeat: any;
  let emitted: string[];
  let ts: number;
  let field: { tagName: string; type: string; value: string; dataset: Record<string, string> };

  /** 模擬瀏覽器：keydown 未被取消才會有 keypress 與寫入輸入框；回傳輸入框的 onKeyDown 是否收到 */
  const press = (key: string, gapMs: number, repeat = false) => {
    vi.advanceTimersByTime(gapMs);
    ts += gapMs;
    const code = key === 'Enter' ? 'Enter' : `Digit${key}`;
    const make = () => {
      const e: any = {
        key, code, repeat, timeStamp: ts, target: field, defaultPrevented: false, stopped: false,
        preventDefault() { e.defaultPrevented = true; },
        stopImmediatePropagation() { e.stopped = true; }
      };
      return e;
    };
    const fire = (type: string) => {
      const e = make();
      for (const l of listeners[type] || []) {
        l(e);
        if (e.stopped) break;
      }
      return e;
    };
    const down = fire('keydown');
    if (!down.defaultPrevented) fire('keypress');
    if (!down.defaultPrevented && key !== 'Enter') field.value += key;
    return { reachedField: !down.stopped, prevented: down.defaultPrevented };
  };
  const type = (code: string, gaps: number | number[]) =>
    [...code].forEach((ch, i) => press(ch, i === 0 ? 5000 : Array.isArray(gaps) ? gaps[i - 1] : gaps));

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    listeners = {};
    ts = 10_000;
    emitted = [];
    field = { tagName: 'INPUT', type: 'text', value: '', dataset: {} };
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
      addEventListener: (t: string, l: Listener) => (listeners[t] ||= []).push(l),
      removeEventListener: () => {}
    });
    const mod = await import('../utils/webSerial');
    service = mod.hardwareService;
    isUnwantedKeyAutoRepeat = mod.isUnwantedKeyAutoRepeat;
    service.onScan((r: any) => emitted.push(parseTaiwanLotteryBarcode(r.cleanCode).standardTicketCode));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('影片二：0 被自動重複 11 次時，輸入框仍為正確券號，且不會誤報其他本號', () => {
    type('00398970', 250);
    press('0', 500, true);
    for (let i = 0; i < 10; i++) press('0', 33, true);
    press('3', 33);
    press('2', 550);
    const enter = press('Enter', 400);
    expect(field.value).toBe('0039897032');
    expect(parseTaiwanLotteryBarcode(field.value).standardTicketCode).toBe('039897-032');
    expect(emitted.filter(c => c !== '039897-032')).toEqual([]);
    expect(enter.reachedField || emitted.includes('039897-032')).toBe(true);
  });

  it('影片一：慢速輸入由輸入框的 Enter 送出完整券號', () => {
    type('00244934071', 270);
    expect(press('Enter', 270)).toEqual({ reachedField: true, prevented: false });
    expect(field.value).toBe('00244934071');
    expect(emitted).toEqual([]);
  });

  it.each([
    ['第 5 碼後停頓 90ms', [8, 8, 8, 8, 90, 8, 8, 8, 8, 8]],
    ['第 5 碼後停頓 250ms', [8, 8, 8, 8, 250, 8, 8, 8, 8, 8]],
    ['第 6 碼後停頓 250ms', [8, 8, 8, 8, 8, 250, 8, 8, 8, 8]],
    ['第 8 碼後停頓 120ms', [8, 8, 8, 8, 8, 8, 8, 120, 8, 8]],
    ['前段慢、末段快', [270, 270, 270, 270, 270, 270, 270, 8, 8, 8]]
  ])('%s：有無 Enter 都不可把尾碼誤判成另一本', (_n, gaps) => {
    type('00244934071', gaps);
    press('Enter', 8);
    expect(emitted).toEqual(['244934-071']);

    emitted.length = 0;
    field.value = '';
    service.resetDebounceState();
    type('00244934071', gaps);
    vi.advanceTimersByTime(3000);
    expect(emitted.filter(c => c !== '244934-071')).toEqual([]);
  });

  it('正常高速掃描、連續兩張與 9 / 10 碼不受影響', () => {
    type('0244934071', 8); press('Enter', 8);
    type('039897032', 8); press('Enter', 8);
    type('0038460037', 8); vi.advanceTimersByTime(3000);
    expect(emitted).toEqual(['244934-071', '039897-032', '038460-037']);
  });

  it('Enter 被自動重複時不可再傳給收銀畫面（避免刷完自動結帳）', () => {
    type('0244934071', 8);
    press('Enter', 8);
    expect(press('Enter', 500, true)).toEqual({ reachedField: false, prevented: true });
  });

  it('金額欄位、多行文字與刪除鍵仍可按住重複', () => {
    const held = { repeat: true, key: '0', code: 'Digit0' };
    expect(isUnwantedKeyAutoRepeat(held, { tagName: 'INPUT', type: 'number' })).toBe(false);
    expect(isUnwantedKeyAutoRepeat(held, { tagName: 'TEXTAREA' })).toBe(false);
    expect(isUnwantedKeyAutoRepeat({ repeat: true, key: 'Backspace', code: 'Backspace' }, { tagName: 'INPUT', type: 'text' })).toBe(false);
    expect(isUnwantedKeyAutoRepeat({ repeat: false, key: '0', code: 'Digit0' }, { tagName: 'INPUT', type: 'text' })).toBe(false);
  });

  it('無法判讀的長串亂碼與全零本號一律視為破損，不猜測成某一本', () => {
    expect(parseTaiwanLotteryBarcode('0039897000000000032').isComplete).toBe(false);
    expect(parseTaiwanLotteryBarcode('000000003').isComplete).toBe(false);
  });
});
