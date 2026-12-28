import type { MonthlyFactsInput } from '../../types/reportV2';
import { parseDecisionPlan } from './decisionPlan.js';
import type { ReportV2Decisions, SwitchLink, SwitchResult, SwitchReview, TrackingDays, TrackingResult, TradeReview } from '../../types/reportV2Phase2';
import { decimal, divide, multiply, ONE, sum, toText, ZERO, type Decimal } from './decimal.js';
import { resolveFlowRate } from './flows.js';
import { isListedClass } from './identity.js';
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, toHongKongIso } from './period.js';
import { carryOneShare, corporateActionBook, lastClosedSession, priceBook, sessionOnOrBefore } from './prices.js';
import type { ResolvedTrade } from './trades.js';

export const TRACKING_DAYS: TrackingDays[] = [30, 90, 180, 365];
/** 只追蹤仍可能在本期到期的成交：最長期限再加一個月。 */
export const TRACKING_LOOKBACK_DAYS = 365 + 31;
const MAX_TRADES = 100;

type Outcome =
  | { status: 'tracking' }
  | { status: 'unavailable'; reason: string }
  /** end：一股在到期日的總價值（連同其間派息及拆股），以原幣計。 */
  | { status: 'available'; end: Decimal; price: Decimal; priceDate: string; rate: Decimal };

export function buildDecisions(input: MonthlyFactsInput, trades: ResolvedTrade[], asOfMs: number | null): ReportV2Decisions {
  const priceOf = priceBook(input.priceHistory);
  const actions = corporateActionBook(input.corporateActions, input.corporateActionCoverage);
  const rateOn = (currency: string, date: string) => resolveFlowRate({ currency, fxRateToHKD: null }, date, input.fxRatesByDate).rate;
  const asOfDate = asOfMs === null ? null : hongKongDate(asOfMs - 1);
  /** 尚未成交、期外過舊或只在評估截止後出現的紀錄不列入。 */
  const dated = trades.filter((trade) => trade.date !== null && asOfDate !== null && trade.date <= asOfDate && (trade.at === null || trade.at < asOfMs!) && trade.date >= shiftDate(asOfDate, -TRACKING_LOOKBACK_DAYS));
  const valid = dated.filter((trade) => !trade.problem);

  /** 到期當日最近一個交易日已收市，並且不遲於評估截止時間，才算到期。 */
  const due = (trade: ResolvedTrade, targetDate: string): boolean => {
    if (asOfMs === null) return false;
    if (hongKongMidnight(targetDate)! + DAY_MS > asOfMs) return false;
    if (!isListedClass(trade.input.assetType)) return true;
    const closed = lastClosedSession(trade.positionCurrency, asOfMs);
    return closed !== null && sessionOnOrBefore(trade.positionCurrency, targetDate) <= closed;
  };
  const outcomeOf = (trade: ResolvedTrade, targetDate: string): Outcome => {
    if (!due(trade, targetDate)) return { status: 'tracking' };
    const instrument = { ...trade.input, currency: trade.positionCurrency };
    const quote = priceOf(instrument, targetDate);
    if (quote.ok === false) return { status: 'unavailable', reason: quote.reason };
    if (quote.date < trade.date!) return { status: 'unavailable', reason: 'price_missing' };
    // 期內的拆股及派息必須已查核，否則回報會失真。
    const events = actions.covered(instrument, trade.date!, quote.date) ? actions.between(instrument, trade.date!, quote.date) : null;
    if (events === null) return { status: 'unavailable', reason: 'corporate_actions_unknown' };
    const rate = rateOn(trade.positionCurrency, targetDate);
    if (rate === null) return { status: 'unavailable', reason: 'fx_missing' };
    const { shares, dividends } = carryOneShare(events);
    return { status: 'available', end: multiply(shares, quote.price) + dividends, price: quote.price, priceDate: quote.date, rate };
  };

  const track = (trade: ResolvedTrade, days: TrackingDays): TrackingResult => {
    const targetDate = shiftDate(trade.date!, days);
    const outcome = outcomeOf(trade, targetDate);
    const empty = { days, targetDate, priceDate: null, price: null, assetReturnLocal: null, assetReturnHKD: null, effectHKD: null };
    if (outcome.status === 'tracking') return { ...empty, status: 'tracking', reasons: [] };
    if (outcome.status === 'unavailable') return { ...empty, status: 'unavailable', reasons: [outcome.reason] };
    const endHKD = multiply(multiply(trade.quantity, outcome.end), outcome.rate);
    let effect: Decimal;
    if (trade.sign === 1) effect = endHKD - trade.grossHKD - trade.feesHKD;
    else {
      // 賣出所得保留為成交貨幣的現金，不假設利息，與繼續持有比較。
      const cashRate = rateOn(trade.currency, targetDate);
      if (cashRate === null) return { ...empty, status: 'unavailable', reasons: ['fx_missing'] };
      effect = multiply(trade.gross - trade.fees, cashRate) - endHKD;
    }
    const positive = trade.grossHKD > ZERO;
    const costHKD = trade.grossHKD;
    return {
      days, targetDate, status: 'available', priceDate: outcome.priceDate, price: toText(outcome.price),
      assetReturnLocal: positive ? toText(divide(multiply(endHKD, trade.positionRate), multiply(costHKD, outcome.rate)) - ONE) : null,
      assetReturnHKD: positive ? toText(divide(endHKD, costHKD) - ONE) : null,
      effectHKD: toText(effect), reasons: [],
    };
  };

  const byId = new Map<string, ResolvedTrade[]>();
  for (const trade of trades) byId.set(trade.id, [...(byId.get(trade.id) ?? []), trade]);
  const links = input.switchLinks ?? [];
  const uses = new Map<string, number>();
  for (const id of links.flatMap((link) => [...new Set([...link.sellTradeIds, ...link.buyTradeIds])])) uses.set(id, (uses.get(id) ?? 0) + 1);
  const rationales = new Map((input.rationales ?? []).map((entry) => [entry.tradeId, entry]));

  const reviews = [...valid].reverse().map((trade): TradeReview => {
    const results = TRACKING_DAYS.map((days) => track(trade, days));
    const unique = byId.get(trade.id)?.length === 1;
    const linked = unique ? rationales.get(trade.id) : undefined;
    const matches = !linked?.assessment || (linked.planTicker === trade.input.ticker.toUpperCase() &&
      linked.planSide === trade.input.side && linked.assessment.currency === trade.currency);
    const record = matches ? linked : undefined;
    const recorded = parseInstant(record?.recordedAt);
    const tradeStart = hongKongMidnight(trade.date!)!;
    const beforeTrade = recorded === null ? null
      : trade.at !== null ? recorded < trade.at
      : recorded < tradeStart ? true : recorded >= tradeStart + DAY_MS ? false : null;
    const day = trade.rateDate!;
    let plan = null;
    if (beforeTrade && record?.assessment) {
      // 舊有或損壞的設定不得令整份月報失效，亦不可跨幣別套用價位。
      try {
        const checked = parseDecisionPlan(record.assessment);
        if (checked?.currency === trade.currency) plan = checked;
      } catch { /* 不採用無效假設 */ }
    }
    const adverse = results.filter((entry) => entry.effectHKD !== null && decimal(entry.effectHKD) < ZERO);
    const missing = results.filter((entry) => entry.status === 'unavailable');
    return {
      ...(day.startsWith(input.monthKey + '-') && unique ? { basis: {
        day, at: trade.at ?? tradeStart, fees: toText(trade.fees), grossHKD: toText(trade.grossHKD),
        assetType: trade.input.assetType, plan,
      } } : {}),
      tradeId: trade.id, key: trade.key, ticker: trade.input.ticker, name: trade.input.name || trade.input.ticker, side: trade.sign === 1 ? 'buy' : 'sell',
      date: trade.date!, quantity: toText(trade.quantity), price: toText(trade.price), currency: trade.currency,
      switchId: links.find((link) => [...link.sellTradeIds, ...link.buyTradeIds].includes(trade.id))?.id ?? null, results,
      rationale: record ? { reason: record.reason, invalidation: record.invalidation || null, recordedAt: record.recordedAt, beforeTrade } : null,
      counterEvidence: adverse.map((entry) => (trade.sign === 1 ? `第 ${entry.days} 日計入費用後低於買入成本。` : `第 ${entry.days} 日繼續持有的價值高於賣出所得。`)),
      improvements: [
        ...(!record ? ['沒有交易前理由紀錄；日後宜在成交前登記理由及失效條件。'] : []),
        ...(record && beforeTrade === false ? ['理由在成交後才補記，不能視為交易前判斷。'] : []),
        ...(record && beforeTrade === null ? ['未能確定理由是否在成交前登記；宜填寫成交時間。'] : []),
        ...(record && !record.invalidation ? ['沒有列明甚麼情況代表判斷有誤，事後難以檢討。'] : []),
        ...(missing.length ? [`第 ${missing.map((entry) => entry.days).join('、')} 日缺少價格、匯率或公司行動資料，未能評估。`] : []),
      ],
    };
  });

  const reviewSwitch = (link: SwitchLink): SwitchReview => {
    const pick = (ids: string[], sign: 1 | -1) => ids.map((id) => { const found = byId.get(id) ?? []; return found.length === 1 && !found[0].problem && found[0].sign === sign ? found[0] : null; });
    const [sold, bought] = [pick(link.sellTradeIds, -1), pick(link.buyTradeIds, 1)];
    const names = (list: Array<ResolvedTrade | null>) => [...new Set(list.flatMap((trade) => (trade ? [trade.input.name || trade.input.ticker] : [])))];
    const base = { id: link.id, sellTradeIds: link.sellTradeIds, buyTradeIds: link.buyTradeIds, sold: names(sold), bought: names(bought), linkedAt: link.linkedAt };
    const fail = (reason: string): SwitchReview => ({ ...base, switchDate: null, startHKD: null, results: [], reasons: [reason] });
    if (!sold.length || !bought.length || sold.includes(null) || bought.includes(null)) return fail('switch_trades_invalid');
    if ([...link.sellTradeIds, ...link.buyTradeIds].some((id) => uses.get(id)! > 1) || new Set([...link.sellTradeIds, ...link.buyTradeIds]).size !== sold.length + bought.length) return fail('switch_trades_reused');
    const sells = sold as ResolvedTrade[];
    const buys = bought as ResolvedTrade[];
    const lastSell = sells.map((trade) => trade.date!).sort().at(-1)!;
    // 先買後賣時，新舊資產有一段時間同時持有，起始金額不再相同。
    if (buys.some((trade) => trade.date! < lastSell)) return fail('switch_order_invalid');
    const switchDate = buys.map((trade) => trade.date!).sort().at(-1)!;
    const start = sum(sells.map((trade) => trade.grossHKD));
    const invested = sum(buys.map((trade) => trade.grossHKD));
    if (start <= ZERO || invested <= ZERO) return fail('switch_trades_invalid');
    // 相同起始金額：以賣出總額扣除賣出費用，再按實際買入的比例及費用率投入新資產。
    const afterSelling = start - sum(sells.map((trade) => trade.feesHKD));
    const available = divide(multiply(afterSelling, invested), invested + sum(buys.map((trade) => trade.feesHKD)));
    const linked = parseInstant(link.linkedAt);
    const results = TRACKING_DAYS.map((days): SwitchResult => {
      const targetDate = shiftDate(switchDate, days);
      const linkedLate = linked === null || linked >= hongKongMidnight(targetDate)! + DAY_MS;
      const empty = { days, targetDate, oldEndHKD: null, newEndHKD: null, differenceHKD: null, difference: null, linkedLate };
      const outcomes = [...sells, ...buys].map((trade) => ({ trade, outcome: outcomeOf(trade, targetDate) }));
      if (outcomes.some(({ outcome }) => outcome.status === 'tracking')) return { ...empty, status: 'tracking', reasons: [] };
      const reasons = [...new Set(outcomes.flatMap(({ outcome }) => (outcome.status === 'unavailable' ? [outcome.reason] : [])))];
      if (reasons.length) return { ...empty, status: 'unavailable', reasons };
      const endOf = ({ trade, outcome }: typeof outcomes[number]) => (outcome.status === 'available' ? multiply(multiply(trade.quantity, outcome.end), outcome.rate) : ZERO);
      const oldEnd = sum(outcomes.filter(({ trade }) => trade.sign === -1).map(endOf));
      const newEnd = divide(multiply(available, sum(outcomes.filter(({ trade }) => trade.sign === 1).map(endOf))), invested);
      return { days, targetDate, status: 'available', oldEndHKD: toText(oldEnd), newEndHKD: toText(newEnd), differenceHKD: toText(newEnd - oldEnd), difference: toText(divide(newEnd - oldEnd, start)), linkedLate, reasons: [] };
    });
    return { ...base, switchDate, startHKD: toText(start), results, reasons: [] };
  };
  const inScope = new Set(valid.map((trade) => trade.id));
  const switches = links.filter((link) => {
    const ids = [...link.sellTradeIds, ...link.buyTradeIds];
    // 全部成交均已超出追蹤期或屬日後者不列；資料不符者照列，以便更正。
    return ids.some((id) => inScope.has(id)) || ids.every((id) => !byId.has(id));
  }).map(reviewSwitch);

  return {
    asOf: asOfMs === null ? null : toHongKongIso(asOfMs),
    ...(asOfMs === null ? {} : { quality: {
      version: 1 as const, rows: [],
      invalid: dated.filter((trade) => trade.rateDate?.startsWith(input.monthKey + '-') && (trade.problem || byId.get(trade.id)?.length !== 1)).length,
      omitted: reviews.slice(MAX_TRADES).filter((review) => review.basis).length,
      uncertain: trades.filter((trade) => !trade.rateDate).length,
    } }),
    trades: reviews.slice(0, MAX_TRADES), switches,
    summary: TRACKING_DAYS.map((days, index) => {
      const row = { days, favourable: 0, unfavourable: 0, flat: 0, tracking: 0, unavailable: 0 };
      for (const review of reviews) {
        const { status, effectHKD } = review.results[index];
        if (status !== 'available') row[status] += 1;
        else { const effect = decimal(effectHKD!); row[effect > ZERO ? 'favourable' : effect < ZERO ? 'unfavourable' : 'flat'] += 1; }
      }
      return row;
    }),
    omittedCount: Math.max(0, reviews.length - MAX_TRADES),
    invalidTradeIds: [...new Set(trades.filter((trade) => trade.problem && (trade.date === null || dated.includes(trade))).map((trade) => trade.id))],
  };
}
