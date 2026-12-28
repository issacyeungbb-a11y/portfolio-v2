import { parseDecisionPlan } from "./decisionPlan.js";
import { decimal, divide, multiply, ONE, sum, toText, ZERO } from "./decimal.js";
import { resolveFlowRate } from "./flows.js";
import { isListedClass } from "./identity.js";
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, toHongKongIso } from "./period.js";
import { carryOneShare, corporateActionBook, lastClosedSession, priceBook, sessionOnOrBefore } from "./prices.js";
const TRACKING_DAYS = [30, 90, 180, 365];
const TRACKING_LOOKBACK_DAYS = 365 + 31;
const MAX_TRADES = 100;
function buildDecisions(input, trades, asOfMs) {
  const priceOf = priceBook(input.priceHistory);
  const actions = corporateActionBook(input.corporateActions, input.corporateActionCoverage);
  const rateOn = (currency, date) => resolveFlowRate({ currency, fxRateToHKD: null }, date, input.fxRatesByDate).rate;
  const asOfDate = asOfMs === null ? null : hongKongDate(asOfMs - 1);
  const dated = trades.filter((trade) => trade.date !== null && asOfDate !== null && trade.date <= asOfDate && (trade.at === null || trade.at < asOfMs) && trade.date >= shiftDate(asOfDate, -TRACKING_LOOKBACK_DAYS));
  const valid = dated.filter((trade) => !trade.problem);
  const due = (trade, targetDate) => {
    if (asOfMs === null) return false;
    if (hongKongMidnight(targetDate) + DAY_MS > asOfMs) return false;
    if (!isListedClass(trade.input.assetType)) return true;
    const closed = lastClosedSession(trade.positionCurrency, asOfMs);
    return closed !== null && sessionOnOrBefore(trade.positionCurrency, targetDate) <= closed;
  };
  const outcomeOf = (trade, targetDate) => {
    if (!due(trade, targetDate)) return { status: "tracking" };
    const instrument = { ...trade.input, currency: trade.positionCurrency };
    const quote = priceOf(instrument, targetDate);
    if (quote.ok === false) return { status: "unavailable", reason: quote.reason };
    if (quote.date < trade.date) return { status: "unavailable", reason: "price_missing" };
    const events = actions.covered(instrument, trade.date, quote.date) ? actions.between(instrument, trade.date, quote.date) : null;
    if (events === null) return { status: "unavailable", reason: "corporate_actions_unknown" };
    const rate = rateOn(trade.positionCurrency, targetDate);
    if (rate === null) return { status: "unavailable", reason: "fx_missing" };
    const { shares, dividends } = carryOneShare(events);
    return { status: "available", end: multiply(shares, quote.price) + dividends, price: quote.price, priceDate: quote.date, rate };
  };
  const track = (trade, days) => {
    const targetDate = shiftDate(trade.date, days);
    const outcome = outcomeOf(trade, targetDate);
    const empty = { days, targetDate, priceDate: null, price: null, assetReturnLocal: null, assetReturnHKD: null, effectHKD: null };
    if (outcome.status === "tracking") return { ...empty, status: "tracking", reasons: [] };
    if (outcome.status === "unavailable") return { ...empty, status: "unavailable", reasons: [outcome.reason] };
    const endHKD = multiply(multiply(trade.quantity, outcome.end), outcome.rate);
    let effect;
    if (trade.sign === 1) effect = endHKD - trade.grossHKD - trade.feesHKD;
    else {
      const cashRate = rateOn(trade.currency, targetDate);
      if (cashRate === null) return { ...empty, status: "unavailable", reasons: ["fx_missing"] };
      effect = multiply(trade.gross - trade.fees, cashRate) - endHKD;
    }
    const positive = trade.grossHKD > ZERO;
    const costHKD = trade.grossHKD;
    return {
      days,
      targetDate,
      status: "available",
      priceDate: outcome.priceDate,
      price: toText(outcome.price),
      assetReturnLocal: positive ? toText(divide(multiply(endHKD, trade.positionRate), multiply(costHKD, outcome.rate)) - ONE) : null,
      assetReturnHKD: positive ? toText(divide(endHKD, costHKD) - ONE) : null,
      effectHKD: toText(effect),
      reasons: []
    };
  };
  const byId = /* @__PURE__ */ new Map();
  for (const trade of trades) byId.set(trade.id, [...byId.get(trade.id) ?? [], trade]);
  const links = input.switchLinks ?? [];
  const uses = /* @__PURE__ */ new Map();
  for (const id of links.flatMap((link) => [.../* @__PURE__ */ new Set([...link.sellTradeIds, ...link.buyTradeIds])])) uses.set(id, (uses.get(id) ?? 0) + 1);
  const rationales = new Map((input.rationales ?? []).map((entry) => [entry.tradeId, entry]));
  const reviews = [...valid].reverse().map((trade) => {
    const results = TRACKING_DAYS.map((days) => track(trade, days));
    const unique = byId.get(trade.id)?.length === 1;
    const linked = unique ? rationales.get(trade.id) : void 0;
    const matches = !linked?.assessment || linked.planTicker === trade.input.ticker.toUpperCase() && linked.planSide === trade.input.side && linked.assessment.currency === trade.currency;
    const record = matches ? linked : void 0;
    const recorded = parseInstant(record?.recordedAt);
    const tradeStart = hongKongMidnight(trade.date);
    const beforeTrade = recorded === null ? null : trade.at !== null ? recorded < trade.at : recorded < tradeStart ? true : recorded >= tradeStart + DAY_MS ? false : null;
    const day = trade.rateDate;
    let plan = null;
    if (beforeTrade && record?.assessment) {
      try {
        const checked = parseDecisionPlan(record.assessment);
        if (checked?.currency === trade.currency) plan = checked;
      } catch {
      }
    }
    const adverse = results.filter((entry) => entry.effectHKD !== null && decimal(entry.effectHKD) < ZERO);
    const missing = results.filter((entry) => entry.status === "unavailable");
    return {
      ...day.startsWith(input.monthKey + "-") && unique ? { basis: {
        day,
        at: trade.at ?? tradeStart,
        fees: toText(trade.fees),
        grossHKD: toText(trade.grossHKD),
        assetType: trade.input.assetType,
        plan
      } } : {},
      tradeId: trade.id,
      key: trade.key,
      ticker: trade.input.ticker,
      name: trade.input.name || trade.input.ticker,
      side: trade.sign === 1 ? "buy" : "sell",
      date: trade.date,
      quantity: toText(trade.quantity),
      price: toText(trade.price),
      currency: trade.currency,
      switchId: links.find((link) => [...link.sellTradeIds, ...link.buyTradeIds].includes(trade.id))?.id ?? null,
      results,
      rationale: record ? { reason: record.reason, invalidation: record.invalidation || null, recordedAt: record.recordedAt, beforeTrade } : null,
      counterEvidence: adverse.map((entry) => trade.sign === 1 ? `\u7B2C ${entry.days} \u65E5\u8A08\u5165\u8CBB\u7528\u5F8C\u4F4E\u65BC\u8CB7\u5165\u6210\u672C\u3002` : `\u7B2C ${entry.days} \u65E5\u7E7C\u7E8C\u6301\u6709\u7684\u50F9\u503C\u9AD8\u65BC\u8CE3\u51FA\u6240\u5F97\u3002`),
      improvements: [
        ...!record ? ["\u6C92\u6709\u4EA4\u6613\u524D\u7406\u7531\u7D00\u9304\uFF1B\u65E5\u5F8C\u5B9C\u5728\u6210\u4EA4\u524D\u767B\u8A18\u7406\u7531\u53CA\u5931\u6548\u689D\u4EF6\u3002"] : [],
        ...record && beforeTrade === false ? ["\u7406\u7531\u5728\u6210\u4EA4\u5F8C\u624D\u88DC\u8A18\uFF0C\u4E0D\u80FD\u8996\u70BA\u4EA4\u6613\u524D\u5224\u65B7\u3002"] : [],
        ...record && beforeTrade === null ? ["\u672A\u80FD\u78BA\u5B9A\u7406\u7531\u662F\u5426\u5728\u6210\u4EA4\u524D\u767B\u8A18\uFF1B\u5B9C\u586B\u5BEB\u6210\u4EA4\u6642\u9593\u3002"] : [],
        ...record && !record.invalidation ? ["\u6C92\u6709\u5217\u660E\u751A\u9EBC\u60C5\u6CC1\u4EE3\u8868\u5224\u65B7\u6709\u8AA4\uFF0C\u4E8B\u5F8C\u96E3\u4EE5\u6AA2\u8A0E\u3002"] : [],
        ...missing.length ? [`\u7B2C ${missing.map((entry) => entry.days).join("\u3001")} \u65E5\u7F3A\u5C11\u50F9\u683C\u3001\u532F\u7387\u6216\u516C\u53F8\u884C\u52D5\u8CC7\u6599\uFF0C\u672A\u80FD\u8A55\u4F30\u3002`] : []
      ]
    };
  });
  const reviewSwitch = (link) => {
    const pick = (ids, sign) => ids.map((id) => {
      const found = byId.get(id) ?? [];
      return found.length === 1 && !found[0].problem && found[0].sign === sign ? found[0] : null;
    });
    const [sold, bought] = [pick(link.sellTradeIds, -1), pick(link.buyTradeIds, 1)];
    const names = (list) => [...new Set(list.flatMap((trade) => trade ? [trade.input.name || trade.input.ticker] : []))];
    const base = { id: link.id, sellTradeIds: link.sellTradeIds, buyTradeIds: link.buyTradeIds, sold: names(sold), bought: names(bought), linkedAt: link.linkedAt };
    const fail = (reason) => ({ ...base, switchDate: null, startHKD: null, results: [], reasons: [reason] });
    if (!sold.length || !bought.length || sold.includes(null) || bought.includes(null)) return fail("switch_trades_invalid");
    if ([...link.sellTradeIds, ...link.buyTradeIds].some((id) => uses.get(id) > 1) || (/* @__PURE__ */ new Set([...link.sellTradeIds, ...link.buyTradeIds])).size !== sold.length + bought.length) return fail("switch_trades_reused");
    const sells = sold;
    const buys = bought;
    const lastSell = sells.map((trade) => trade.date).sort().at(-1);
    if (buys.some((trade) => trade.date < lastSell)) return fail("switch_order_invalid");
    const switchDate = buys.map((trade) => trade.date).sort().at(-1);
    const start = sum(sells.map((trade) => trade.grossHKD));
    const invested = sum(buys.map((trade) => trade.grossHKD));
    if (start <= ZERO || invested <= ZERO) return fail("switch_trades_invalid");
    const afterSelling = start - sum(sells.map((trade) => trade.feesHKD));
    const available = divide(multiply(afterSelling, invested), invested + sum(buys.map((trade) => trade.feesHKD)));
    const linked = parseInstant(link.linkedAt);
    const results = TRACKING_DAYS.map((days) => {
      const targetDate = shiftDate(switchDate, days);
      const linkedLate = linked === null || linked >= hongKongMidnight(targetDate) + DAY_MS;
      const empty = { days, targetDate, oldEndHKD: null, newEndHKD: null, differenceHKD: null, difference: null, linkedLate };
      const outcomes = [...sells, ...buys].map((trade) => ({ trade, outcome: outcomeOf(trade, targetDate) }));
      if (outcomes.some(({ outcome }) => outcome.status === "tracking")) return { ...empty, status: "tracking", reasons: [] };
      const reasons = [...new Set(outcomes.flatMap(({ outcome }) => outcome.status === "unavailable" ? [outcome.reason] : []))];
      if (reasons.length) return { ...empty, status: "unavailable", reasons };
      const endOf = ({ trade, outcome }) => outcome.status === "available" ? multiply(multiply(trade.quantity, outcome.end), outcome.rate) : ZERO;
      const oldEnd = sum(outcomes.filter(({ trade }) => trade.sign === -1).map(endOf));
      const newEnd = divide(multiply(available, sum(outcomes.filter(({ trade }) => trade.sign === 1).map(endOf))), invested);
      return { days, targetDate, status: "available", oldEndHKD: toText(oldEnd), newEndHKD: toText(newEnd), differenceHKD: toText(newEnd - oldEnd), difference: toText(divide(newEnd - oldEnd, start)), linkedLate, reasons: [] };
    });
    return { ...base, switchDate, startHKD: toText(start), results, reasons: [] };
  };
  const inScope = new Set(valid.map((trade) => trade.id));
  const switches = links.filter((link) => {
    const ids = [...link.sellTradeIds, ...link.buyTradeIds];
    return ids.some((id) => inScope.has(id)) || ids.every((id) => !byId.has(id));
  }).map(reviewSwitch);
  return {
    asOf: asOfMs === null ? null : toHongKongIso(asOfMs),
    ...asOfMs === null ? {} : { quality: {
      version: 1,
      rows: [],
      invalid: dated.filter((trade) => trade.rateDate?.startsWith(input.monthKey + "-") && (trade.problem || byId.get(trade.id)?.length !== 1)).length,
      omitted: reviews.slice(MAX_TRADES).filter((review) => review.basis).length,
      uncertain: trades.filter((trade) => !trade.rateDate).length
    } },
    trades: reviews.slice(0, MAX_TRADES),
    switches,
    summary: TRACKING_DAYS.map((days, index) => {
      const row = { days, favourable: 0, unfavourable: 0, flat: 0, tracking: 0, unavailable: 0 };
      for (const review of reviews) {
        const { status, effectHKD } = review.results[index];
        if (status !== "available") row[status] += 1;
        else {
          const effect = decimal(effectHKD);
          row[effect > ZERO ? "favourable" : effect < ZERO ? "unfavourable" : "flat"] += 1;
        }
      }
      return row;
    }),
    omittedCount: Math.max(0, reviews.length - MAX_TRADES),
    invalidTradeIds: [...new Set(trades.filter((trade) => trade.problem && (trade.date === null || dated.includes(trade))).map((trade) => trade.id))]
  };
}
export {
  TRACKING_DAYS,
  TRACKING_LOOKBACK_DAYS,
  buildDecisions
};
