import type { ReportV2Period } from '../../types/reportV2';

export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
/** 香港自 1980 年起沒有夏令時間，全年為 UTC+8。 */
const HONG_KONG_OFFSET_MS = 8 * 60 * MINUTE_MS;

export function hongKongDate(instantMs: number): string {
  return new Date(instantMs + HONG_KONG_OFFSET_MS).toISOString().slice(0, 10);
}

/** 香港日曆日零時對應的時間點（毫秒）；日期不存在時回傳 null。 */
export function hongKongMidnight(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== date) return null;
  return utc - HONG_KONG_OFFSET_MS;
}

const INSTANT = /^(\d{4}-\d{2}-\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?)(?:Z|([+-](?:0\d|1[0-4])):?([0-5]\d))$/;

/**
 * 只接受附有時區的時間戳；只有日期或沒有時區者回傳 null。
 * 日期必須真實存在：十一月三十一日不可滾入十二月一日，否則資金會歸錯月份。
 */
export function parseInstant(value: unknown): number | null {
  const parts = typeof value === 'string' ? INSTANT.exec(value) : null;
  if (!parts || hongKongMidnight(parts[1]) === null) return null;
  const time = Date.parse(`${parts[1]}${parts[2]}${parts[3] ? `${parts[3]}:${parts[4]}` : 'Z'}`);
  return Number.isFinite(time) ? time : null;
}

export function toHongKongIso(instantMs: number): string {
  return `${new Date(instantMs + HONG_KONG_OFFSET_MS).toISOString().slice(0, 19)}+08:00`;
}

export function shiftDate(date: string, days: number): string {
  const start = hongKongMidnight(date);
  if (start === null) throw new Error('日期格式無效。');
  return hongKongDate(start + days * DAY_MS);
}

export function isMonthKey(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 2000;
}

export function shiftMonth(monthKey: string, months: number): string {
  const total = Number(monthKey.slice(0, 4)) * 12 + Number(monthKey.slice(5, 7)) - 1 + months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

export function previousCompleteMonth(nowMs: number): string {
  return shiftMonth(hongKongDate(nowMs).slice(0, 7), -1);
}

export function buildMonthPeriod(monthKey: string): ReportV2Period {
  if (!isMonthKey(monthKey)) throw new Error('報告月份格式無效，請使用「年-月」。');
  const startDate = `${monthKey}-01`;
  const nextStartDate = `${shiftMonth(monthKey, 1)}-01`;
  const start = hongKongMidnight(startDate)!;
  const end = hongKongMidnight(nextStartDate)!;
  return {
    monthKey,
    label: `${Number(monthKey.slice(0, 4))}年${Number(monthKey.slice(5, 7))}月`,
    timezone: 'Asia/Hong_Kong',
    startAt: toHongKongIso(start),
    endAt: toHongKongIso(end),
    startDate,
    lastDate: hongKongDate(end - 1),
    nextStartDate,
    days: Math.round((end - start) / DAY_MS),
  };
}

/** 未指定月份時選上一個完整月份；只接受已完結的月份。 */
export function resolveReportMonth(requested: unknown, nowMs: number): string {
  const latest = previousCompleteMonth(nowMs);
  if (requested === undefined || requested === null || requested === '') return latest;
  if (!isMonthKey(requested)) throw new Error('報告月份格式無效，請使用「年-月」。');
  if (requested > latest) throw new Error('只可選擇已完結的月份。');
  return requested;
}
