import type { ReportV2Issue } from '../../types/reportV2';
import type { TradeInput } from '../../types/reportV2Phase2';
import { normalizeCurrencyCode } from '../currency.js';
import { multiply, parseDecimal, ZERO, type Decimal } from './decimal.js';
import { resolveFlowRate } from './flows.js';
import { instrumentKey, isListedClass } from './identity.js';
import { DAY_MS, hongKongDate, hongKongMidnight, MINUTE_MS, parseInstant } from './period.js';

export type RatesByDate = Record<string, Record<string, number | string>> | undefined;

/** 已核對基本資料的成交；problem 有值即代表資料不足，不可用作歸因。 */
export interface ResolvedTrade {
  id: string;
  input: TradeInput;
  key: string;
  account: string;
  /** 買入為 1，賣出為 −1。 */
  sign: 1 | -1;
  date: string | null;
  at: number | null;
  /** 換算匯率所用的香港日期。 */
  rateDate: string | null;
  currency: string;
  positionCurrency: string;
  quantity: Decimal;
  price: Decimal;
  gross: Decimal;
  fees: Decimal;
  rate: Decimal;
  positionRate: Decimal;
  grossHKD: Decimal;
  feesHKD: Decimal;
  /** 結算戶口的實際變動；以另一項持倉結算時 ticker 有值。 */
  cash: { account: string; currency: string; ticker: string | null; local: Decimal; amountHKD: Decimal } | null;
  problem: string | null;
}

export const tradeEventKey = (trade: Pick<TradeInput, 'id' | 'source' | 'eventId'>) => trade.eventId || `${trade.source}:${trade.id}`;

const signature = (trade: TradeInput) => JSON.stringify([
  instrumentKey({ ...trade, currency: trade.positionCurrency || trade.currency }), trade.accountSource, trade.side, trade.date, parseInstant(trade.executedAt),
  ...[trade.quantity, trade.price, trade.fees].map((value) => parseDecimal(value)?.toString() ?? null), normalizeCurrencyCode(trade.currency || ''),
]);

function resolve(trade: TradeInput, rates: RatesByDate): ResolvedTrade {
  const currency = normalizeCurrencyCode(trade.currency || '');
  const positionCurrency = normalizeCurrencyCode(trade.positionCurrency || trade.currency || '');
  const at = parseInstant(trade.executedAt);
  const date = trade.date && hongKongMidnight(trade.date) !== null ? trade.date : at === null ? null : hongKongDate(at);
  const rateDate = at === null ? date : hongKongDate(at);
  const sign = trade.side === 'sell' ? -1 : 1;
  const base = {
    id: trade.id, input: trade, key: instrumentKey({ ...trade, currency: positionCurrency }), account: trade.accountSource, sign, date, at, rateDate,
    currency, positionCurrency, quantity: ZERO, price: ZERO, gross: ZERO, fees: ZERO, rate: ZERO, positionRate: ZERO, grossHKD: ZERO, feesHKD: ZERO, cash: null,
  } as const;
  const fail = (problem: string): ResolvedTrade => ({ ...base, problem });

  const [quantity, price, fees] = [trade.quantity, trade.price, trade.fees].map((value) => parseDecimal(value));
  if (date === null || rateDate === null) return fail('trade_date_missing');
  if (trade.executedAt && at === null) return fail('trade_time_invalid');
  if (trade.side !== 'buy' && trade.side !== 'sell') return fail('trade_invalid');
  if (quantity === null || quantity <= ZERO || price === null || price < ZERO) return fail('trade_invalid');
  // 沒有記錄費用與費用為零是兩回事。
  if (fees === null) return fail('trade_fee_missing');
  const { rate } = resolveFlowRate({ currency, fxRateToHKD: trade.fxRateToHKD ?? null }, rateDate, rates);
  if (rate === null) return fail('trade_fx_missing');
  const positionRate = positionCurrency === currency ? rate : resolveFlowRate({ currency: positionCurrency, fxRateToHKD: null }, rateDate, rates).rate;
  if (positionRate === null) return fail('trade_fx_missing');

  const gross = multiply(quantity, price);
  const settlement = trade.settlement ?? null;
  const settleCurrency = settlement ? normalizeCurrencyCode(settlement.currency || '') : currency;
  const settleRate = settleCurrency === currency ? rate : resolveFlowRate({ currency: settleCurrency, fxRateToHKD: null }, rateDate, rates).rate;
  const local = settlement ? parseDecimal(settlement.amount) : sign === 1 ? -(gross + fees) : gross - fees;
  if (settlement && (settleRate === null || local === null)) return fail(settleRate === null ? 'trade_fx_missing' : 'settlement_amount_missing');
  return {
    ...base, quantity, price, gross, fees, rate, positionRate,
    grossHKD: multiply(gross, rate), feesHKD: multiply(fees, rate),
    cash: { account: settlement?.accountSource || trade.accountSource, currency: settleCurrency, ticker: settlement?.ticker || null, local: local!, amountHKD: multiply(local!, settleRate!) },
    problem: null,
  };
}

/** 去除同一事件的副本，並逐筆核對數量、價格、費用及匯率；不補估任何欠缺的資料。 */
export function resolveTrades(trades: TradeInput[], rates: RatesByDate): { trades: ResolvedTrade[]; issues: ReportV2Issue[]; duplicateCount: number } {
  const issues: ReportV2Issue[] = [];
  const events = new Map<string, TradeInput[]>();
  for (const trade of trades) events.set(tradeEventKey(trade), [...(events.get(tradeEventKey(trade)) ?? []), trade]);
  const resolved: ResolvedTrade[] = [];
  let duplicateCount = 0;
  for (const copies of events.values()) {
    duplicateCount += copies.length - 1;
    const conflict = copies.some((copy) => signature(copy) !== signature(copies[0]));
    if (conflict) {
      issues.push({ code: 'trade_duplicate_conflict', area: 'attribution', severity: 'review', accountSource: copies[0].accountSource, recordIds: copies.map((copy) => copy.id),
        message: `${copies[0].name || copies[0].ticker} 同一宗成交的兩份副本內容不同，須先確認哪一份正確；該資產暫不歸因。` });
      // 兩份副本可能指向不同資產，全部標示為有衝突。
      for (const copy of copies) resolved.push({ ...resolve(copy, rates), problem: 'trade_duplicate_conflict' });
    } else resolved.push(resolve(copies[0], rates));
  }
  const similar = new Map<string, ResolvedTrade[]>();
  for (const trade of resolved.filter((entry) => !entry.problem)) similar.set(signature(trade.input), [...(similar.get(signature(trade.input)) ?? []), trade]);
  for (const group of similar.values()) {
    if (group.length > 1) {
      issues.push({ code: 'possible_duplicate_trade', area: 'attribution', severity: 'review', accountSource: group[0].account, date: group[0].date ?? undefined, recordIds: group.map((entry) => entry.id),
        message: `${group[0].input.name || group[0].input.ticker} 有 ${group.length} 筆成交的日期、數量及價格相同，但識別碼不同；全部已計入，請確認並非重複登記。` });
    }
  }
  resolved.sort((left, right) => (left.date ?? '').localeCompare(right.date ?? '') || (left.at ?? 0) - (right.at ?? 0) || left.id.localeCompare(right.id));
  return { trades: resolved, issues, duplicateCount };
}

/** 美股以當地日期登記時，當日收市已是香港翌日清晨。 */
const LATE_CLOSE_MS = 5 * 60 * MINUTE_MS;

/** 估值是否已反映某宗事件；只有日期而與估值同日者無法判斷，回傳 null。 */
export function reflectedAt(event: { at: number | null; date: string }, valuationMs: number, assetType: string, currency: string): boolean | null {
  if (event.at !== null) return event.at < valuationMs;
  const start = hongKongMidnight(event.date);
  if (start === null) return null;
  const end = start + DAY_MS + (isListedClass(assetType) && normalizeCurrencyCode(currency) === 'USD' ? LATE_CLOSE_MS : 0);
  return end <= valuationMs ? true : start >= valuationMs ? false : null;
}
