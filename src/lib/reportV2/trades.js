import { normalizeCurrencyCode } from "../currency.js";
import { multiply, parseDecimal, ZERO } from "./decimal.js";
import { resolveFlowRate } from "./flows.js";
import { instrumentKey, isListedClass } from "./identity.js";
import { DAY_MS, hongKongDate, hongKongMidnight, MINUTE_MS, parseInstant } from "./period.js";
const tradeEventKey = (trade) => trade.eventId || `${trade.source}:${trade.id}`;
const signature = (trade) => JSON.stringify([
  instrumentKey({ ...trade, currency: trade.positionCurrency || trade.currency }),
  trade.accountSource,
  trade.side,
  trade.date,
  parseInstant(trade.executedAt),
  ...[trade.quantity, trade.price, trade.fees].map((value) => parseDecimal(value)?.toString() ?? null),
  normalizeCurrencyCode(trade.currency || "")
]);
function resolve(trade, rates) {
  const currency = normalizeCurrencyCode(trade.currency || "");
  const positionCurrency = normalizeCurrencyCode(trade.positionCurrency || trade.currency || "");
  const at = parseInstant(trade.executedAt);
  const date = trade.date && hongKongMidnight(trade.date) !== null ? trade.date : at === null ? null : hongKongDate(at);
  const rateDate = at === null ? date : hongKongDate(at);
  const sign = trade.side === "sell" ? -1 : 1;
  const base = {
    id: trade.id,
    input: trade,
    key: instrumentKey({ ...trade, currency: positionCurrency }),
    account: trade.accountSource,
    sign,
    date,
    at,
    rateDate,
    currency,
    positionCurrency,
    quantity: ZERO,
    price: ZERO,
    gross: ZERO,
    fees: ZERO,
    rate: ZERO,
    positionRate: ZERO,
    grossHKD: ZERO,
    feesHKD: ZERO,
    cash: null
  };
  const fail = (problem) => ({ ...base, problem });
  const [quantity, price, fees] = [trade.quantity, trade.price, trade.fees].map((value) => parseDecimal(value));
  if (date === null || rateDate === null) return fail("trade_date_missing");
  if (trade.executedAt && at === null) return fail("trade_time_invalid");
  if (trade.side !== "buy" && trade.side !== "sell") return fail("trade_invalid");
  if (quantity === null || quantity <= ZERO || price === null || price < ZERO) return fail("trade_invalid");
  if (fees === null) return fail("trade_fee_missing");
  const { rate } = resolveFlowRate({ currency, fxRateToHKD: trade.fxRateToHKD ?? null }, rateDate, rates);
  if (rate === null) return fail("trade_fx_missing");
  const positionRate = positionCurrency === currency ? rate : resolveFlowRate({ currency: positionCurrency, fxRateToHKD: null }, rateDate, rates).rate;
  if (positionRate === null) return fail("trade_fx_missing");
  const gross = multiply(quantity, price);
  const settlement = trade.settlement ?? null;
  const settleCurrency = settlement ? normalizeCurrencyCode(settlement.currency || "") : currency;
  const settleRate = settleCurrency === currency ? rate : resolveFlowRate({ currency: settleCurrency, fxRateToHKD: null }, rateDate, rates).rate;
  const local = settlement ? parseDecimal(settlement.amount) : sign === 1 ? -(gross + fees) : gross - fees;
  if (settlement && (settleRate === null || local === null)) return fail(settleRate === null ? "trade_fx_missing" : "settlement_amount_missing");
  return {
    ...base,
    quantity,
    price,
    gross,
    fees,
    rate,
    positionRate,
    grossHKD: multiply(gross, rate),
    feesHKD: multiply(fees, rate),
    cash: { account: settlement?.accountSource || trade.accountSource, currency: settleCurrency, ticker: settlement?.ticker || null, local, amountHKD: multiply(local, settleRate) },
    problem: null
  };
}
function resolveTrades(trades, rates) {
  const issues = [];
  const events = /* @__PURE__ */ new Map();
  for (const trade of trades) events.set(tradeEventKey(trade), [...events.get(tradeEventKey(trade)) ?? [], trade]);
  const resolved = [];
  let duplicateCount = 0;
  for (const copies of events.values()) {
    duplicateCount += copies.length - 1;
    const conflict = copies.some((copy) => signature(copy) !== signature(copies[0]));
    if (conflict) {
      issues.push({
        code: "trade_duplicate_conflict",
        area: "attribution",
        severity: "review",
        accountSource: copies[0].accountSource,
        recordIds: copies.map((copy) => copy.id),
        message: `${copies[0].name || copies[0].ticker} \u540C\u4E00\u5B97\u6210\u4EA4\u7684\u5169\u4EFD\u526F\u672C\u5167\u5BB9\u4E0D\u540C\uFF0C\u9808\u5148\u78BA\u8A8D\u54EA\u4E00\u4EFD\u6B63\u78BA\uFF1B\u8A72\u8CC7\u7522\u66AB\u4E0D\u6B78\u56E0\u3002`
      });
      for (const copy of copies) resolved.push({ ...resolve(copy, rates), problem: "trade_duplicate_conflict" });
    } else resolved.push(resolve(copies[0], rates));
  }
  const similar = /* @__PURE__ */ new Map();
  for (const trade of resolved.filter((entry) => !entry.problem)) similar.set(signature(trade.input), [...similar.get(signature(trade.input)) ?? [], trade]);
  for (const group of similar.values()) {
    if (group.length > 1) {
      issues.push({
        code: "possible_duplicate_trade",
        area: "attribution",
        severity: "review",
        accountSource: group[0].account,
        date: group[0].date ?? void 0,
        recordIds: group.map((entry) => entry.id),
        message: `${group[0].input.name || group[0].input.ticker} \u6709 ${group.length} \u7B46\u6210\u4EA4\u7684\u65E5\u671F\u3001\u6578\u91CF\u53CA\u50F9\u683C\u76F8\u540C\uFF0C\u4F46\u8B58\u5225\u78BC\u4E0D\u540C\uFF1B\u5168\u90E8\u5DF2\u8A08\u5165\uFF0C\u8ACB\u78BA\u8A8D\u4E26\u975E\u91CD\u8907\u767B\u8A18\u3002`
      });
    }
  }
  resolved.sort((left, right) => (left.date ?? "").localeCompare(right.date ?? "") || (left.at ?? 0) - (right.at ?? 0) || left.id.localeCompare(right.id));
  return { trades: resolved, issues, duplicateCount };
}
const LATE_CLOSE_MS = 5 * 60 * MINUTE_MS;
function reflectedAt(event, valuationMs, assetType, currency) {
  if (event.at !== null) return event.at < valuationMs;
  const start = hongKongMidnight(event.date);
  if (start === null) return null;
  const end = start + DAY_MS + (isListedClass(assetType) && normalizeCurrencyCode(currency) === "USD" ? LATE_CLOSE_MS : 0);
  return end <= valuationMs ? true : start >= valuationMs ? false : null;
}
export {
  reflectedAt,
  resolveTrades,
  tradeEventKey
};
