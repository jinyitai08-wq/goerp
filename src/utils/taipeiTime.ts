/**
 * 台灣時間 (Asia/Taipei, UTC+8，無日光節約) 標準時間工具。
 */

const TAIPEI_OFFSET_MS = 8 * 3600 * 1000;

/**
 * 台灣時間偏移後之類 ISO 字串（結尾仍帶 Z，專供既有 .slice(0, 10) / .slice(0, 16) / .slice(0, 19) 使用；
 * 請勿再當成 UTC 交給 new Date() 解析）。
 */
export function taipeiIso(date: Date = new Date()): string {
  return new Date(date.getTime() + TAIPEI_OFFSET_MS).toISOString();
}

/**
 * 標準 RFC3339 / ISO-8601 台灣時區時間戳（例如 "2026-12-02T15:30:05.123+08:00"）：
 * 1. Date.parse(...) / new Date(...) 解析結果與真實 epoch 毫秒完全一致。
 * 2. 直接 .slice(0, 10) 或 .slice(0, 19).replace('T', ' ') 即為台灣本地日期與時間，絕不會少 8 小時。
 */
export function taipeiOffsetIso(date: Date = new Date()): string {
  return `${taipeiIso(date).slice(0, 23)}+08:00`;
}

/** 今日台灣日期：YYYY-MM-DD */
export function taipeiTodayYmd(date: Date = new Date()): string {
  return taipeiIso(date).slice(0, 10);
}

/** 將任意時間輸入解析為真實 epoch 毫秒（無時區之本地字串預設視為台灣時間 UTC+8） */
export function parseTaipeiTimestampMs(value?: string | number | Date | null): number {
  if (value === null || value === undefined || value === '') return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const raw = String(value).trim();
  if (!raw) return NaN;
  if (/^\d{10,15}$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return Date.parse(`${raw}T00:00:00+08:00`);
  }
  const normalized = raw.replace(' ', 'T');
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(normalized)) {
    return Date.parse(normalized);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(normalized)) {
    return Date.parse(`${normalized}+08:00`);
  }
  return Date.parse(raw);
}

/** 取得單據的台灣日期：含時區的 ISO 時間會換算，既有的本地時間字串直接取日期 */
export function toTaipeiDate(value?: string): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) return taipeiIso(new Date(ms)).slice(0, 10);
  }
  return trimmed.slice(0, 10);
}

/** 畫面顯示用：YYYY-MM-DD HH:mm（台灣時間） */
export function toTaipeiDateTime(value?: string): string {
  if (!value) return '';
  const trimmed = String(value).trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const ms = /T.*(Z|[+-]\d{2}:?\d{2})$/.test(trimmed) ? Date.parse(trimmed) : NaN;
  return (Number.isNaN(ms) ? trimmed : taipeiIso(new Date(ms))).replace('T', ' ').slice(0, 16);
}

/**
 * 完整台灣時間格式化：YYYY-MM-DD HH:mm:ss（或 withSeconds=false 時 YYYY-MM-DD HH:mm）
 * 自動相容 UTC (...Z)、+08:00、毫秒數、Date 物件及既有台灣本地字串。
 */
export function formatTaipeiDateTime(
  value?: string | number | Date | null,
  withSeconds: boolean = true
): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (!/T.*(Z|[+-]\d{2}:?\d{2})$/.test(trimmed) && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(trimmed)) {
      const normalizedLocal = trimmed.replace('T', ' ');
      if (withSeconds) {
        return normalizedLocal.length >= 19
          ? normalizedLocal.slice(0, 19)
          : normalizedLocal.length === 16
          ? `${normalizedLocal}:00`
          : normalizedLocal;
      }
      return normalizedLocal.slice(0, 16);
    }
  }
  const ms = parseTaipeiTimestampMs(value);
  if (Number.isNaN(ms)) return String(value);
  return taipeiIso(new Date(ms)).replace('T', ' ').slice(0, withSeconds ? 19 : 16);
}

/** 台灣 24 小時制純時間：HH:mm:ss（避免午夜出現 24:xx:xx） */
export function formatTaipeiTimeOnly(value: Date | number | string = new Date()): string {
  const ms = parseTaipeiTimestampMs(value);
  if (Number.isNaN(ms)) return taipeiIso(new Date()).slice(11, 19);
  return taipeiIso(new Date(ms)).slice(11, 19);
}
