import { normalizeCurrencyCode } from "../currency.js";
import { SETTLEMENT_CURRENCY, calculateSettlementCashDelta } from "../portfolio/tradeSettlement.js";
import { multiply, ONE, parseDecimal, toText, ZERO } from "./decimal.js";
import { DAY_MS, hongKongDate, hongKongMidnight, MINUTE_MS, parseInstant, toHongKongIso } from "./period.js";
const positive = (value) => {
  const parsed = parseDecimal(value ?? null);
  return parsed !== null && parsed > ZERO ? toText(parsed) : null;
};
function lastCompleteBar(bars, fromMs, cutoffMs, tradedOnly) {
  const valid = bars.filter((bar) => bar.startAt >= fromMs && bar.startAt < cutoffMs && bar.endAt > bar.startAt && positive(bar.close) !== null && (!tradedOnly || (bar.volume ?? 0) > 0));
  if (valid.some((bar) => bar.endAt > cutoffMs)) return "cutoff_inside_bar";
  return valid.reduce((latest, bar) => latest === null || bar.endAt > latest.endAt ? bar : latest, null);
}
function selectContinuousPrice(series, cutoffMs) {
  const bar = lastCompleteBar(series.bars, Number.NEGATIVE_INFINITY, cutoffMs, false);
  if (bar === "cutoff_inside_bar") return { ok: false, reason: bar };
  return bar === null ? { ok: false, reason: "no_price_before_cutoff" } : {
    ok: true,
    price: positive(bar.close),
    currency: normalizeCurrencyCode(series.currency),
    priceAsOf: toHongKongIso(bar.startAt),
    evidence: { source: series.source, basis: "last_trade", coversUntil: toHongKongIso(bar.endAt) }
  };
}
function selectListedPrice(series, sessions, cutoffMs) {
  if ((series.splitTimes ?? []).some((at) => at >= cutoffMs)) return { ok: false, reason: "split_after_cutoff" };
  const session = sessions.filter((entry) => entry.openAt < cutoffMs).reduce((latest2, entry) => latest2 === null || entry.openAt > latest2.openAt ? entry : latest2, null);
  if (session === null) return { ok: false, reason: "market_session_unknown" };
  const currency = normalizeCurrencyCode(series.currency);
  if (session.closeAt > cutoffMs) {
    const bar = lastCompleteBar(series.bars, session.openAt, cutoffMs, true);
    if (bar === "cutoff_inside_bar") return { ok: false, reason: bar };
    return bar === null ? { ok: false, reason: "no_trade_before_cutoff" } : {
      ok: true,
      price: positive(bar.close),
      currency,
      priceAsOf: toHongKongIso(bar.startAt),
      evidence: { source: series.source, basis: "last_trade", coversUntil: toHongKongIso(bar.endAt), lastSessionDate: session.date }
    };
  }
  const latest = series.latestQuote;
  const close = positive(series.closes.find((entry) => entry.date === session.date)?.close) ?? (latest && latest.at >= session.closeAt && latest.at <= cutoffMs ? positive(latest.price) : null);
  return close === null ? { ok: false, reason: "no_close_for_session" } : {
    ok: true,
    price: close,
    currency,
    priceAsOf: toHongKongIso(session.closeAt),
    evidence: { source: series.source, basis: "last_close", coversUntil: toHongKongIso(session.closeAt), lastSessionDate: session.date }
  };
}
const midnightReasonText = {
  no_price_before_cutoff: "\u622A\u6B62\u524D\u6C92\u6709\u50F9\u683C\u8CC7\u6599",
  cutoff_inside_bar: "\u50F9\u683C\u5340\u9593\u8DE8\u8D8A\u622A\u6B62\u6642\u9593\uFF0C\u672A\u80FD\u5206\u8FA8\u622A\u6B62\u524D\u6700\u5F8C\u6210\u4EA4",
  no_trade_before_cutoff: "\u5E02\u5834\u6B63\u5728\u4EA4\u6613\uFF0C\u4F46\u622A\u6B62\u524D\u6C92\u6709\u6210\u4EA4\u7D00\u9304",
  no_close_for_session: "\u6700\u8FD1\u4E00\u500B\u4EA4\u6613\u65E5\u6C92\u6709\u6536\u5E02\u50F9",
  market_session_unknown: "\u672A\u80FD\u8B49\u5BE6\u5E02\u5834\u6700\u8FD1\u7684\u4EA4\u6613\u65E5",
  split_after_cutoff: "\u622A\u6B62\u5F8C\u6709\u80A1\u4EFD\u62C6\u7D30\u6216\u5408\u4F75\uFF0C\u6B77\u53F2\u50F9\u683C\u8207\u7576\u6642\u6578\u91CF\u4E0D\u7B26",
  price_not_supplied: "\u6C92\u6709\u53D6\u5F97\u50F9\u683C",
  price_currency_differs: "\u50F9\u683C\u5E63\u5225\u8207\u6301\u5009\u4E0D\u540C",
  price_time_unknown: "\u6C92\u6709\u5831\u50F9\u6642\u9593",
  price_after_boundary: "\u50F9\u683C\u5728\u622A\u6B62\u6642\u9593\u4E4B\u5F8C\uFF0C\u4E0D\u53EF\u4F7F\u7528",
  event_time_unknown: "\u53EA\u6709\u65E5\u671F\uFF0C\u4E0D\u80FD\u5224\u65B7\u5728\u96F6\u6642\u4E4B\u524D\u6216\u4E4B\u5F8C\uFF0C\u9808\u88DC\u5145\u6210\u4EA4\u6642\u9593",
  snapshot_inclusion_unknown: "\u672A\u80FD\u8B49\u5BE6\u65E9\u4E0A\u516D\u6642\u5FEB\u7167\u5DF2\u5426\u5305\u542B\u6B64\u9805",
  event_changed_after_snapshot: "\u7D00\u9304\u5728\u5FEB\u7167\u5F8C\u66FE\u6539\u52D5\uFF0C\u4E0D\u80FD\u7528\u4F86\u5012\u63A8",
  account_not_identified: "\u672A\u80FD\u78BA\u5B9A\u5C0D\u61C9\u7684\u73FE\u91D1\u5E33\u6236"
};
function dayRange(date, zone) {
  const start = hongKongMidnight(date);
  if (start === null) return null;
  if (zone === "Asia/Hong_Kong") return [start, start + DAY_MS];
  if (zone === "America/New_York") return [start + 12 * 60 * MINUTE_MS, start + DAY_MS + 13 * 60 * MINUTE_MS];
  if (zone === "UTC") return [start + 8 * 60 * MINUTE_MS, start + DAY_MS + 8 * 60 * MINUTE_MS];
  return null;
}
function occurredBefore(event, cutoffMs) {
  if (event.at !== null) {
    const at = parseInstant(event.at);
    return at === null ? null : at < cutoffMs;
  }
  const ranges = event.dateZones.map((zone) => dayRange(event.date, zone));
  if (!ranges.length || ranges.includes(null)) return null;
  if (ranges.every((range) => range[1] <= cutoffMs)) return true;
  if (ranges.every((range) => range[0] >= cutoffMs)) return false;
  return null;
}
const decide = (before, reflected) => before === null || reflected === null ? "unresolved" : before ? reflected ? "kept" : "added" : reflected ? "reversed" : "ignored";
const isBalanceRow = (row) => row.assetType === "cash" || row.isLiability === true;
const rowKey = (row) => row.assetId || [row.assetType, row.ticker, row.accountSource, row.currency].join("|");
function rebuildState(holdings, events, cutoffMs) {
  const rows = new Map(holdings.map((row) => {
    const [quantity, price] = [parseDecimal(row.quantity), parseDecimal(row.price)];
    return [rowKey(row), { row, quantity, balance: quantity === null || price === null ? null : multiply(quantity, price) }];
  }));
  const broken = /* @__PURE__ */ new Set();
  const trace = [];
  let unidentified = 0;
  const seen = /* @__PURE__ */ new Set();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const before = occurredBefore(event, cutoffMs);
    const action = decide(before, event.reflected);
    let reason = action === "reversed" && event.changedAfterCapture ? "event_changed_after_snapshot" : action !== "unresolved" ? null : before === null ? "event_time_unknown" : "snapshot_inclusion_unknown";
    if (action !== "kept" && action !== "ignored") {
      for (const leg of event.legs) {
        const delta = parseDecimal(leg.delta);
        if (leg.row === null || delta === null) {
          unidentified += 1;
          reason ??= "account_not_identified";
          continue;
        }
        const key = rowKey(leg.row);
        const current = rows.get(key) ?? { row: { ...leg.row, quantity: 0, price: 0 }, quantity: leg.field === "balance" ? ONE : ZERO, balance: ZERO };
        rows.set(key, current);
        if (reason !== null || current[leg.field] === null) broken.add(key);
        else current[leg.field] = current[leg.field] + (action === "added" ? delta : -delta);
      }
    }
    trace.push({ id: event.id, label: event.label, action: reason === null ? action : "unresolved", reason });
  }
  const result = [];
  for (const [key, { row, quantity, balance }] of rows) {
    const { marketValueHKD: _stored, priceAsOf: _time, priceEvidence: _evidence, ...identity } = row;
    const isBalance = isBalanceRow(row);
    if (!isBalance && quantity !== null && quantity < ZERO) broken.add(key);
    if (broken.has(key)) result.push({ ...identity, quantity: null, price: null });
    else if (isBalance) result.push({ ...identity, quantity: 1, price: balance === null ? null : toText(balance) });
    else if (quantity === null || quantity > ZERO) result.push({ ...identity, quantity: quantity === null ? null : toText(quantity), price: null });
  }
  return { holdings: result, trace, unidentified };
}
const CAPTURE_MARGIN_MS = 5 * MINUTE_MS;
function reflectedInCapture(recordedAt, capturedMs) {
  const at = parseInstant(recordedAt);
  if (at === null) return null;
  return at > capturedMs ? false : capturedMs - at < CAPTURE_MARGIN_MS ? null : true;
}
const zonesOf = (trade) => {
  if (trade.assetType === "crypto") return ["Asia/Hong_Kong", "UTC"];
  return ["HKD", "JPY"].includes(normalizeCurrencyCode(trade.currency)) ? ["Asia/Hong_Kong"] : ["Asia/Hong_Kong", "America/New_York"];
};
function cashRow(holdings, accountSource, currency) {
  const matches = holdings.filter((row) => row.assetType === "cash" && row.isLiability !== true && row.assetId !== "crypto_liabilities" && row.accountSource === accountSource && normalizeCurrencyCode(row.currency) === currency);
  return matches.length === 1 ? matches[0] : null;
}
function tradeEvent(trade, snapshot) {
  if ((trade.recordType ?? "trade") !== "trade") return null;
  const capturedMs = parseInstant(snapshot.valuationAt) ?? Number.NaN;
  const sign = trade.transactionType === "buy" ? 1 : -1;
  return {
    id: trade.id,
    kind: "trade",
    label: `${trade.transactionType === "buy" ? "\u8CB7\u5165" : "\u8CE3\u51FA"} ${trade.symbol}`,
    at: trade.execution?.at ?? null,
    date: trade.date,
    dateZones: zonesOf(trade),
    reflected: reflectedInCapture(trade.createdAt, capturedMs),
    changedAfterCapture: (parseInstant(trade.updatedAt) ?? 0) > capturedMs,
    legs: [
      {
        row: { assetId: trade.assetId, ticker: trade.symbol, name: trade.assetName, assetType: trade.assetType, accountSource: trade.accountSource, currency: trade.currency },
        field: "quantity",
        delta: sign * trade.quantity
      },
      {
        row: cashRow(snapshot.holdings, trade.settlementAccountSource ?? trade.accountSource, SETTLEMENT_CURRENCY),
        field: "balance",
        delta: calculateSettlementCashDelta({ ...trade, recordType: "trade" })
      }
    ]
  };
}
function cashFlowEvent(flow, snapshot, cutoffMs) {
  const amount = parseDecimal(flow.amount);
  const at = parseInstant(flow.effectiveAt);
  const date = at === null ? flow.date : hongKongDate(at);
  if (date === null || amount === null || flow.classification === "valuation_adjustment") return null;
  const capturedMs = parseInstant(snapshot.valuationAt) ?? Number.NaN;
  const reflected = snapshot.includedFlowEventIds?.includes(flow.eventId) ? true : at !== null && at > capturedMs || hongKongMidnight(date) > capturedMs ? false : date < hongKongDate(cutoffMs - 1) ? true : null;
  return {
    id: flow.eventId,
    kind: "cash_flow",
    label: `${flow.type === "withdrawal" ? "\u63D0\u6B3E" : "\u5165\u91D1"} ${flow.currency}`,
    at: at === null ? null : toHongKongIso(at),
    date,
    dateZones: ["Asia/Hong_Kong"],
    reflected,
    legs: [{ row: cashRow(snapshot.holdings, flow.accountSource, normalizeCurrencyCode(flow.currency)), field: "balance", delta: toText(flow.type === "withdrawal" ? -amount : amount) }]
  };
}
function borrowingEvent(record, snapshot) {
  const amount = parseDecimal(record.amount);
  const signed = amount === null ? "" : toText(amount);
  return {
    id: record.id,
    kind: "borrowing",
    label: amount !== null && amount < ZERO ? "\u9084\u6B3E" : "\u501F\u5165",
    at: record.at,
    date: record.date,
    dateZones: ["Asia/Hong_Kong"],
    reflected: record.reflected,
    legs: [
      { row: record.liability, field: "balance", delta: amount === null ? "" : toText(-amount) },
      { row: cashRow(snapshot.holdings, record.liability.accountSource, normalizeCurrencyCode(record.liability.currency)), field: "balance", delta: signed }
    ]
  };
}
const quoteKey = (row) => `${row.ticker.trim().toUpperCase()}|${normalizeCurrencyCode(row.currency)}`;
function buildMidnightValuation(params) {
  const cutoffMs = hongKongMidnight(params.cutoffDate);
  const capturedMs = parseInstant(params.morning.valuationAt);
  if (cutoffMs === null || capturedMs === null || capturedMs < cutoffMs || capturedMs - cutoffMs >= DAY_MS) {
    throw new Error("\u96F6\u6642\u4F30\u503C\u53EA\u53EF\u7531\u622A\u6B62\u7576\u65E5\u7684\u5FEB\u7167\u91CD\u5EFA\u3002");
  }
  const state = rebuildState(params.morning.holdings, params.events, cutoffMs);
  const missing = [];
  const unusable = (result, currency) => {
    if (!result) return "price_not_supplied";
    if (result.ok === false) return result.reason;
    if (normalizeCurrencyCode(result.currency) !== currency) return "price_currency_differs";
    const times = [result.priceAsOf, result.evidence.coversUntil].map(parseInstant);
    return times.includes(null) ? "price_time_unknown" : times.some((at) => at > cutoffMs) ? "price_after_boundary" : null;
  };
  const holdings = state.holdings.map((row) => {
    if (isBalanceRow(row) || row.quantity === null) return row;
    const quote = params.quotes[quoteKey(row)];
    const problem = unusable(quote, normalizeCurrencyCode(row.currency));
    if (problem !== null || !quote?.ok) {
      missing.push({ item: row.ticker, reason: problem ?? "price_not_supplied" });
      return row;
    }
    return { ...row, price: quote.price, priceAsOf: quote.priceAsOf, priceEvidence: quote.evidence };
  });
  const fxRates = { HKD: "1" };
  const fxAsOf = {};
  for (const currency of new Set(holdings.map((row) => normalizeCurrencyCode(row.currency)).filter((code) => code !== "HKD"))) {
    const rate = params.fx[currency];
    const problem = unusable(rate, "HKD");
    if (problem !== null || !rate?.ok) missing.push({ item: `${currency} \u532F\u7387`, reason: problem ?? "price_not_supplied" });
    else [fxRates[currency], fxAsOf[currency]] = [rate.price, rate.priceAsOf];
  }
  const settled = (action) => action === "kept" || action === "added";
  return {
    snapshot: {
      id: `midnight-${params.cutoffDate}`,
      date: params.cutoffDate,
      valuationAt: toHongKongIso(cutoffMs),
      fxRates,
      fxAsOf,
      fxSource: "midnight_rebuilt",
      // 快照本身缺價或未能辨認帳戶的項目，令零時估值同樣不完整。
      missingAssetCount: (params.morning.missingAssetCount ?? 0) + state.unidentified,
      fallbackAssetCount: 0,
      includedFlowEventIds: state.trace.filter((entry) => settled(entry.action) && params.events.some((event) => event.id === entry.id && event.kind === "cash_flow")).map((entry) => entry.id),
      holdings
    },
    complete: missing.length === 0 && (params.morning.missingAssetCount ?? 0) === 0 && state.trace.every((entry) => entry.reason === null) && holdings.every((row) => row.quantity !== null && row.price !== null),
    trace: state.trace,
    missing
  };
}
function withMidnightValuations(input, opening, closing) {
  const usable = Boolean(opening?.complete && closing?.complete);
  return { usable, input: usable ? { ...input, opening: opening.snapshot, closing: closing.snapshot } : input };
}
export {
  borrowingEvent,
  buildMidnightValuation,
  cashFlowEvent,
  midnightReasonText,
  occurredBefore,
  quoteKey,
  rebuildState,
  selectContinuousPrice,
  selectListedPrice,
  tradeEvent,
  withMidnightValuations
};
