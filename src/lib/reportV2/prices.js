import { normalizeCurrencyCode } from "../currency.js";
import { multiply, ONE, parseDecimal, ZERO } from "./decimal.js";
import { instrumentKey, isListedClass } from "./identity.js";
import { hongKongMidnight, parseInstant, shiftDate } from "./period.js";
import { latestSession } from "./valuation.js";
const markets = { HKD: "\u9999\u6E2F\u5E02\u5834", USD: "\u7F8E\u570B\u5E02\u5834", JPY: "\u65E5\u672C\u5E02\u5834" };
const HOLIDAY_LOOKBACK_DAYS = 7;
const weekdayOf = (date) => (/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay();
const isWeekend = (date) => [0, 6].includes(weekdayOf(date));
const monthDay = (year, month, day) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
function nthWeekday(year, month, weekday, nth) {
  if (nth > 0) return monthDay(year, month, 1 + (weekday - weekdayOf(monthDay(year, month, 1)) + 7) % 7 + (nth - 1) * 7);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return monthDay(year, month, last - (weekdayOf(monthDay(year, month, last)) - weekday + 7) % 7);
}
function goodFriday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return shiftDate(monthDay(year, Math.floor((h + l - 7 * m + 114) / 31), (h + l - 7 * m + 114) % 31 + 1), -2);
}
function isUsMarketHoliday(date) {
  const year = Number(date.slice(0, 4));
  const observed = (day) => weekdayOf(day) === 6 ? shiftDate(day, -1) : weekdayOf(day) === 0 ? shiftDate(day, 1) : day;
  const newYear = monthDay(year, 1, 1);
  return [
    // 元旦適逢星期六時，交易所不會在上年最後一個星期五補假。
    weekdayOf(newYear) === 6 ? "" : observed(newYear),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    goodFriday(year),
    nthWeekday(year, 5, 1, -1),
    year >= 2022 ? observed(monthDay(year, 6, 19)) : "",
    observed(monthDay(year, 7, 4)),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 11, 4, 4),
    observed(monthDay(year, 12, 25))
  ].includes(date);
}
function sessionOnOrBefore(currency, date) {
  let day = date;
  while (isWeekend(day) || normalizeCurrencyCode(currency) === "USD" && isUsMarketHoliday(day)) day = shiftDate(day, -1);
  return day;
}
function isTrading(currency, atMs) {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? "", atMs);
  return Boolean(session?.open) && sessionOnOrBefore(currency, session.date) === session.date;
}
function lastOpenedSession(currency, atMs) {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? "", atMs);
  return session && sessionOnOrBefore(currency, session.date);
}
function lastClosedSession(currency, atMs) {
  const session = latestSession(markets[normalizeCurrencyCode(currency)] ?? "", atMs);
  return session && sessionOnOrBefore(currency, session.open ? shiftDate(session.date, -1) : session.date);
}
function priceBook(points = []) {
  const book = /* @__PURE__ */ new Map();
  const times = /* @__PURE__ */ new Map();
  for (const point of points) {
    const key = instrumentKey(point);
    const price = parseDecimal(point.price);
    const valid = price !== null && price > ZERO && hongKongMidnight(point.date) !== null ? price : null;
    const dates = book.get(key) ?? /* @__PURE__ */ new Map();
    dates.set(point.date, dates.has(point.date) && dates.get(point.date) !== valid ? null : valid);
    book.set(key, dates);
    times.set(`${key}|${point.date}`, parseInstant(point.asOf));
  }
  return (instrument, date) => {
    const dates = book.get(instrumentKey(instrument));
    const listed = isListedClass(instrument.assetType);
    const expected = listed ? sessionOnOrBefore(instrument.currency, date) : date;
    const lookback = listed && normalizeCurrencyCode(instrument.currency) !== "USD" ? HOLIDAY_LOOKBACK_DAYS : 0;
    for (let days = 0; dates && days <= lookback; days += 1) {
      const day = shiftDate(expected, -days);
      if (!dates.has(day)) continue;
      const price = dates.get(day);
      return price === null ? { ok: false, reason: "price_missing" } : { ok: true, date: day, price, asOfMs: times.get(`${instrumentKey(instrument)}|${day}`) ?? null };
    }
    return { ok: false, reason: "price_missing" };
  };
}
function corporateActionBook(actions = [], coverage = []) {
  return {
    covered(instrument, after, through) {
      if (!isListedClass(instrument.assetType)) return true;
      const key = instrumentKey(instrument);
      return coverage.some((entry) => instrumentKey(entry) === key && entry.from <= after && entry.through >= through);
    },
    /** 任何一項資料無效即回傳 null。 */
    between(instrument, after, through) {
      const key = instrumentKey(instrument);
      const seen = /* @__PURE__ */ new Set();
      const events = [];
      for (const action of actions.filter((entry) => instrumentKey(entry) === key && entry.exDate > after && entry.exDate <= through)) {
        const value = parseDecimal(action.kind === "split" ? action.ratio : action.amountPerShare);
        if (value === null || value <= ZERO) return null;
        const signature = `${action.kind}|${action.exDate}|${value}`;
        if (seen.has(signature)) continue;
        seen.add(signature);
        events.push({ date: action.exDate, split: action.kind === "split" ? value : null, dividend: action.kind === "cash_dividend" ? value : null });
      }
      return events.sort((left, right) => left.date.localeCompare(right.date) || (left.split ? 0 : 1) - (right.split ? 0 : 1));
    }
  };
}
function carryOneShare(events) {
  let shares = ONE;
  let dividends = ZERO;
  for (const event of events) {
    if (event.split) shares = multiply(shares, event.split);
    if (event.dividend) dividends += multiply(event.dividend, shares);
  }
  return { shares, dividends };
}
export {
  carryOneShare,
  corporateActionBook,
  isTrading,
  isUsMarketHoliday,
  lastClosedSession,
  lastOpenedSession,
  priceBook,
  sessionOnOrBefore
};
