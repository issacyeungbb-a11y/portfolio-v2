import type { CorporateActionCoverage, CorporateActionInput, PriceHistoryPoint } from '../../types/reportV2Phase2';
import { normalizeCurrencyCode } from '../currency.js';
import { multiply, ONE, parseDecimal, ZERO, type Decimal } from './decimal.js';
import { instrumentKey, isListedClass } from './identity.js';
import { hongKongMidnight, parseInstant, shiftDate } from './period.js';
import { latestSession } from './valuation.js';

const markets: Record<string, string> = { HKD: '香港市場', USD: '美國市場', JPY: '日本市場' };
/** 香港及日本沒有內置假期表；最多向前七日，並一律列明實際採用的日期。 */
const HOLIDAY_LOOKBACK_DAYS = 7;

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const isWeekend = (date: string) => [0, 6].includes(weekdayOf(date));
const monthDay = (year: number, month: number, day: number) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
/** 某月第幾個星期幾；負一代表最後一個。 */
function nthWeekday(year: number, month: number, weekday: number, nth: number): string {
  if (nth > 0) return monthDay(year, month, 1 + ((weekday - weekdayOf(monthDay(year, month, 1)) + 7) % 7) + (nth - 1) * 7);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return monthDay(year, month, last - ((weekdayOf(monthDay(year, month, last)) - weekday + 7) % 7));
}
function goodFriday(year: number): string {
  // 公曆復活節的通用算法，再減兩日。
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return shiftDate(monthDay(year, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1), -2);
}
/** 紐約交易所的固定假期；臨時休市不在其內，屆時會顯示為缺價而不會誤用其他日期。 */
export function isUsMarketHoliday(date: string): boolean {
  const year = Number(date.slice(0, 4));
  const observed = (day: string) => (weekdayOf(day) === 6 ? shiftDate(day, -1) : weekdayOf(day) === 0 ? shiftDate(day, 1) : day);
  const newYear = monthDay(year, 1, 1);
  return [
    // 元旦適逢星期六時，交易所不會在上年最後一個星期五補假。
    weekdayOf(newYear) === 6 ? '' : observed(newYear), nthWeekday(year, 1, 1, 3), nthWeekday(year, 2, 1, 3), goodFriday(year), nthWeekday(year, 5, 1, -1),
    year >= 2022 ? observed(monthDay(year, 6, 19)) : '', observed(monthDay(year, 7, 4)), nthWeekday(year, 9, 1, 1), nthWeekday(year, 11, 4, 4), observed(monthDay(year, 12, 25)),
  ].includes(date);
}

/** 指定日期當日或之前最近一個應有收市價的日子。 */
export function sessionOnOrBefore(currency: string, date: string): string {
  let day = date;
  while (isWeekend(day) || (normalizeCurrencyCode(currency) === 'USD' && isUsMarketHoliday(day))) day = shiftDate(day, -1);
  return day;
}

/** 某一時刻該市場是否正在交易；美股已計及固定假期。 */
export function isTrading(currency: string, atMs: number): boolean {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? '', atMs);
  return Boolean(session?.open) && sessionOnOrBefore(currency, session!.date) === session!.date;
}

/** 某一時刻之前最近一個已經開市（不論收市與否）的交易日。 */
export function lastOpenedSession(currency: string, atMs: number): string | null {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? '', atMs);
  return session && sessionOnOrBefore(currency, session.date);
}

/** 某一時刻之前最近一個已經收市的交易日；不支援的市場回傳 null。 */
export function lastClosedSession(currency: string, atMs: number): string | null {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? '', atMs);
  return session && sessionOnOrBefore(currency, session.open ? shiftDate(session.date, -1) : session.date);
}

interface Instrument { ticker: string; assetType: string; currency: string; instrumentId?: string | null }
export type PriceLookup = { ok: true; date: string; price: Decimal; asOfMs: number | null } | { ok: false; reason: string };

/** 按標準識別碼及日期查閱收市價；同一日有兩個不同價格時視為衝突，不任選其一。 */
export function priceBook(points: PriceHistoryPoint[] = []) {
  const book = new Map<string, Map<string, Decimal | null>>();
  const times = new Map<string, number | null>();
  for (const point of points) {
    const key = instrumentKey(point);
    const price = parseDecimal(point.price);
    const valid = price !== null && price > ZERO && hongKongMidnight(point.date) !== null ? price : null;
    const dates = book.get(key) ?? new Map<string, Decimal | null>();
    dates.set(point.date, dates.has(point.date) && dates.get(point.date) !== valid ? null : valid);
    book.set(key, dates);
    times.set(`${key}|${point.date}`, parseInstant(point.asOf));
  }
  return (instrument: Instrument, date: string): PriceLookup => {
    const dates = book.get(instrumentKey(instrument));
    const listed = isListedClass(instrument.assetType);
    const expected = listed ? sessionOnOrBefore(instrument.currency, date) : date;
    // 美股有假期表，全天候資產每日均有報價，因此必須是指定日期的價格。
    const lookback = listed && normalizeCurrencyCode(instrument.currency) !== 'USD' ? HOLIDAY_LOOKBACK_DAYS : 0;
    for (let days = 0; dates && days <= lookback; days += 1) {
      const day = shiftDate(expected, -days);
      if (!dates.has(day)) continue;
      const price = dates.get(day)!;
      return price === null ? { ok: false, reason: 'price_missing' } : { ok: true, date: day, price, asOfMs: times.get(`${instrumentKey(instrument)}|${day}`) ?? null };
    }
    return { ok: false, reason: 'price_missing' };
  };
}

/** 拆股及派息；只有來源已涵蓋整段期間，才可視為已知。日期範圍為 (after, through]。 */
export function corporateActionBook(actions: CorporateActionInput[] = [], coverage: CorporateActionCoverage[] = []) {
  return {
    covered(instrument: Instrument, after: string, through: string): boolean {
      if (!isListedClass(instrument.assetType)) return true;
      const key = instrumentKey(instrument);
      return coverage.some((entry) => instrumentKey(entry) === key && entry.from <= after && entry.through >= through);
    },
    /** 任何一項資料無效即回傳 null。 */
    between(instrument: Instrument, after: string, through: string): Array<{ date: string; split: Decimal | null; dividend: Decimal | null }> | null {
      const key = instrumentKey(instrument);
      const seen = new Set<string>();
      const events: Array<{ date: string; split: Decimal | null; dividend: Decimal | null }> = [];
      for (const action of actions.filter((entry) => instrumentKey(entry) === key && entry.exDate > after && entry.exDate <= through)) {
        const value = parseDecimal(action.kind === 'split' ? action.ratio : action.amountPerShare);
        if (value === null || value <= ZERO) return null;
        const signature = `${action.kind}|${action.exDate}|${value}`;
        if (seen.has(signature)) continue;
        seen.add(signature);
        events.push({ date: action.exDate, split: action.kind === 'split' ? value : null, dividend: action.kind === 'cash_dividend' ? value : null });
      }
      // 同日拆股先於派息：派息以拆股後的股數計。
      return events.sort((left, right) => left.date.localeCompare(right.date) || (left.split ? 0 : 1) - (right.split ? 0 : 1));
    },
  };
}

/** 由某日收市後持有一股，至期末變為多少股及合共收取多少派息（原幣）。 */
export function carryOneShare(events: Array<{ split: Decimal | null; dividend: Decimal | null }>): { shares: Decimal; dividends: Decimal } {
  let shares = ONE;
  let dividends = ZERO;
  for (const event of events) {
    if (event.split) shares = multiply(shares, event.split);
    if (event.dividend) dividends += multiply(event.dividend, shares);
  }
  return { shares, dividends };
}
