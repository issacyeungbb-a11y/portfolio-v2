import type { MonthlyFactsInput, ReportV2Period, ReportV2Return } from '../../types/reportV2';
import type {
  BenchmarkKey, BenchmarkLevel, BenchmarkSeriesInput, PolicyComponentKey, PolicyPortfolio, ReportV2BenchmarkEntry, ReportV2Benchmarks,
  ReportV2HoldBenchmark, ReportV2PolicyBenchmark,
} from '../../types/reportV2Phase2';
import { normalizeCurrencyCode } from '../currency.js';
import type { AttributionResult } from './attribution.js';
import { absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { resolveFlowRate, type FlowMovement, type ResolvedFlow } from './flows.js';
import { instrumentKey } from './identity.js';
import { DAY_MS, hongKongDate, hongKongMidnight, MINUTE_MS, parseInstant, toHongKongIso } from './period.js';
import { carryOneShare, corporateActionBook, isTrading, lastClosedSession, lastOpenedSession, priceBook } from './prices.js';
import { modifiedDietz, remainingWeight } from './returns.js';
import { isBorrowing, marketOf, quoteTiming, type ValuationResult } from './valuation.js';

export const BENCHMARK_KEYS: BenchmarkKey[] = ['sp500', 'nasdaq100', 'bitcoin'];
export const POLICY_COMPONENT_KEYS: PolicyComponentKey[] = [...BENCHMARK_KEYS, 'cash_hkd', 'cash_usd'];
/** 現貨報價須在估值前一小時內；資金進出當日則容許一日。 */
const SPOT_MAX_AGE_MS = 60 * MINUTE_MS;
const FLOW_SPOT_MAX_AGE_MS = DAY_MS;
/** 已知只反映價格的指數；即使來源誤標為總回報，亦不可採用。 */
const PRICE_INDEX_SYMBOLS = new Set(['^GSPC', 'GSPC', 'SPX', '^SPX', 'SP500', '^NDX', 'NDX', 'NASDAQ100', '^IXIC', 'NASDAQCOM', '^DJI']);

interface Failure { ok: false; reason: string }
type Level = { ok: true; value: Decimal; point: BenchmarkLevel } | Failure;
type LevelAt = (atMs: number, role: 'opening' | 'closing' | 'flow' | 'anchor') => Level;

interface Context {
  input: MonthlyFactsInput;
  period: ReportV2Period;
  opening: ValuationResult | null;
  closing: ValuationResult | null;
  openingMs: number | null;
  closingMs: number | null;
  /** 已補回在途轉帳的兩端淨值。 */
  begin: Decimal | null;
  end: Decimal | null;
  window: ResolvedFlow[];
  movements: FlowMovement[];
  portfolio: ReportV2Return;
  /** 投資損益已核實才可比較。 */
  verified: boolean;
  resultReasons: string[];
  attributed: AttributionResult;
}

/** 系列本身是否可作總回報基準；不合格者不會計算任何數字。 */
export function benchmarkSeriesProblem(series: BenchmarkSeriesInput): string | null {
  if (series.kind === 'price_index' || PRICE_INDEX_SYMBOLS.has(series.symbol.trim().toUpperCase())) return 'price_index_not_allowed';
  if (series.key === 'bitcoin' ? series.kind !== 'spot' : !['total_return_index', 'adjusted_fund_proxy'].includes(series.kind)) return 'benchmark_kind_invalid';
  if (series.kind === 'adjusted_fund_proxy' && !(['dividend', 'split'] as const).every((item) => series.adjustedFor?.includes(item))) return 'proxy_not_adjusted';
  return null;
}

/** 某一時刻的匯率：兩端沿用組合快照，期間沿用當日已保存匯率，與組合口徑一致。 */
function fxAt(context: Context, currency: string, atMs: number, role: 'opening' | 'closing' | 'flow' | 'anchor'): Decimal | null {
  const code = normalizeCurrencyCode(currency);
  if (code === 'HKD') return ONE;
  if (role === 'opening') return context.opening?.rates[code] ?? null;
  if (role === 'closing') return context.closing?.rates[code] ?? null;
  return resolveFlowRate({ currency: code, fxRateToHKD: null }, hongKongDate(role === 'flow' ? atMs - 1 : atMs), context.input.fxRatesByDate).rate;
}

function seriesLevels(context: Context, series: BenchmarkSeriesInput): LevelAt {
  const values = new Map<string, { date: string; at: number | null; value: Decimal | null }>();
  for (const point of series.points) {
    const value = parseDecimal(point.value);
    const valid = value !== null && value > ZERO ? value : null;
    const key = series.kind === 'spot' ? String(parseInstant(point.at)) : point.date;
    const known = values.get(key);
    values.set(key, { date: point.date, at: parseInstant(point.at), value: known && known.value !== valid ? null : valid });
  }
  const spot = [...values.values()].filter((point) => point.at !== null).sort((left, right) => left.at! - right.at!);
  return (atMs, role) => {
    const session = series.kind === 'spot' ? null : lastClosedSession('USD', atMs);
    const point = series.kind === 'spot' ? spot.filter((entry) => entry.at! <= atMs).at(-1) : values.get(session!);
    if (!point || point.value === null) return { ok: false, reason: 'benchmark_price_missing' };
    if (series.kind === 'spot' && atMs - point.at! > (role === 'flow' ? FLOW_SPOT_MAX_AGE_MS : SPOT_MAX_AGE_MS)) return { ok: false, reason: 'benchmark_time_mismatch' };
    const rate = fxAt(context, series.currency, atMs, role);
    if (rate === null) return { ok: false, reason: 'benchmark_fx_missing' };
    return { ok: true, value: multiply(point.value, rate), point: { date: point.date, asOf: point.at === null ? point.date : toHongKongIso(point.at), value: toText(point.value), fxRate: toText(rate) } };
  };
}

/**
 * 組合與日線基準在某一端的價格是否屬同一時點；可以相減才回傳空白。
 * 組合有即市價或基準收市後才產生的價格，而基準其間已再開市，兩者便不是同一期間。
 */
function timingProblems(valuation: ValuationResult, atMs: number, daily: boolean): string[] {
  const problems = new Set<string>();
  let latest: number | null = null;
  for (const { row, currency, local } of valuation.rows) {
    if (row.assetType === 'cash' || isBorrowing(row) || local === ZERO) continue;
    const { problem, effectiveMs, nearClose } = quoteTiming(row, marketOf(row, currency), atMs);
    if (problem === 'price_time_unknown' || problem === 'market_hours_unknown') problems.add('portfolio_price_time_unknown');
    // 收市前後的報價雖未能證明是正式收市價，時間上仍屬同一收市時點。
    else if (problem !== null && !nearClose) problems.add('portfolio_price_time_mismatch');
    if (effectiveMs !== null) latest = Math.max(latest ?? effectiveMs, effectiveMs);
  }
  const closed = lastClosedSession('USD', atMs);
  if (daily && latest !== null && closed !== null && (lastOpenedSession('USD', latest) ?? '') > closed) problems.add('benchmark_close_earlier');
  return [...problems];
}

/** 兩端合計的時間錯配原因；有任何一項即不可計算差距。 */
const comparisonProblems = (context: Context, daily: boolean): string[] => [...new Set([
  ...timingProblems(context.opening!, context.openingMs!, daily), ...timingProblems(context.closing!, context.closingMs!, daily),
])];

/** 差距只在組合回報已核實、而兩邊價格屬同一時點時計算；否則兩邊只分別列示。 */
function differenceOf(result: { value: Decimal; portfolio: Decimal | null }, problems: string[]) {
  const reasons = result.portfolio === null ? ['portfolio_return_unavailable'] : problems;
  return {
    portfolioReturn: result.portfolio === null ? null : toText(result.portfolio),
    difference: result.portfolio === null || problems.length ? null : toText(result.portfolio - result.value), reasons,
  };
}

type Comparison = { ok: true; value: Decimal; portfolio: Decimal | null; method: 'point_to_point' | 'same_flows_modified_dietz'; start: BenchmarkLevel; end: BenchmarkLevel } | Failure;

/**
 * 同期間、同貨幣、同算法比較。組合為時間加權時，基準直接取兩端水平；
 * 組合只能以修正迪茨估算時，把同日同額的資金投入基準，再用相同公式計算。
 */
function compare(context: Context, levelAt: LevelAt): Comparison {
  const { openingMs, closingMs, portfolio, window, begin } = context;
  if (openingMs === null || closingMs === null || openingMs >= closingMs) return { ok: false, reason: 'valuation_time_unknown' };
  const start = levelAt(openingMs, 'opening');
  const end = levelAt(closingMs, 'closing');
  if (start.ok === false) return start;
  if (end.ok === false) return end;
  const base = { portfolio: portfolio.value === null ? null : decimal(portfolio.value), start: start.point, end: end.point };
  if (portfolio.method !== 'modified_dietz' || window.length === 0) return { ok: true, value: divide(end.value, start.value) - ONE, method: 'point_to_point', ...base };
  let closing = divide(multiply(begin!, end.value), start.value);
  for (const flow of window) {
    const level = levelAt(flow.at ?? flow.dayEnd, 'flow');
    if (level.ok === false) return level;
    closing += divide(multiply(flow.amountHKD, end.value), level.value);
  }
  const result = modifiedDietz(begin!, closing, window.map((flow) => ({ amount: flow.amountHKD, weight: remainingWeight(openingMs, closingMs, flow.at ?? flow.dayEnd) })));
  return result.ok === false ? result : { ok: true, value: result.value, method: 'same_flows_modified_dietz', ...base };
}

function marketBenchmark(context: Context, key: BenchmarkKey): ReportV2BenchmarkEntry {
  const candidates = (context.input.benchmarkSeries ?? []).filter((series) => series.key === key);
  const rank = (series: BenchmarkSeriesInput) => ['total_return_index', 'spot', 'adjusted_fund_proxy', 'price_index'].indexOf(series.kind);
  const failures: Array<{ series: BenchmarkSeriesInput; reason: string }> = [];
  const describe = (series: BenchmarkSeriesInput | null) => ({
    kind: series?.kind ?? null, symbol: series?.symbol ?? null, source: series?.source ?? null, currency: series?.currency ?? null, retrievedAt: series?.retrievedAt ?? null,
  });
  for (const series of [...candidates].sort((left, right) => rank(left) - rank(right))) {
    const problem = benchmarkSeriesProblem(series);
    const result = problem ? { ok: false as const, reason: problem } : compare(context, seriesLevels(context, series));
    if (result.ok === false) { failures.push({ series, reason: result.reason }); continue; }
    return {
      key, status: 'available', ...describe(series), start: result.start, end: result.end,
      returnHKD: toText(result.value),
      returnLocal: toText(divide(decimal(result.end.value), decimal(result.start.value)) - ONE),
      ...differenceOf(result, comparisonProblems(context, series.kind !== 'spot')),
      method: result.method,
      notes: [
        ...(series.kind === 'adjusted_fund_proxy' ? ['fund_proxy'] : []),
        ...(failures.length ? ['fallback_source'] : []),
        ...(result.method === 'same_flows_modified_dietz' ? ['same_flows_applied'] : []),
      ],
    };
  }
  return {
    key, status: 'unavailable', ...describe(failures[0]?.series ?? null), start: null, end: null, returnHKD: null, returnLocal: null, portfolioReturn: null, difference: null, method: null,
    reasons: failures.length ? [...new Set(failures.map((entry) => entry.reason))] : ['benchmark_not_provided'], notes: [],
  };
}

/** 權重必須由使用者確認而且合計為一；不正規化、不補估。 */
export function policyProblem(policy: Pick<PolicyPortfolio, 'components' | 'rebalance' | 'effectiveFrom' | 'confirmedAt'>): string | null {
  const weights = policy.components.map((entry) => parseDecimal(entry.weight));
  if (!policy.components.length || weights.some((weight) => weight === null || weight <= ZERO) || sum(weights as Decimal[]) !== ONE) return 'policy_weights_invalid';
  if (policy.components.some((entry) => !POLICY_COMPONENT_KEYS.includes(entry.key)) || new Set(policy.components.map((entry) => entry.key)).size !== weights.length) return 'policy_components_invalid';
  if (!['none', 'monthly', 'quarterly', 'yearly'].includes(policy.rebalance)) return 'policy_rebalance_invalid';
  return hongKongMidnight(policy.effectiveFrom) === null || parseInstant(policy.confirmedAt) === null ? 'policy_date_invalid' : null;
}

const confirmedBefore = (policy: PolicyPortfolio, atMs: number) => { const at = parseInstant(policy.confirmedAt); return at !== null && at <= atMs; };
/** 只採用期初之前已確認的版本；事後補設的權重不可追溯。 */
const policyInEffect = (policies: PolicyPortfolio[], period: ReportV2Period, openingMs: number): PolicyPortfolio | undefined =>
  policies.filter((policy) => policy.effectiveFrom <= period.startDate && confirmedBefore(policy, openingMs))
    .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.version - left.version)[0];

/** 上次再平衡的日期：每月、每季、每年第一日，或政策生效日（以較後者為準）。 */
function policyAnchorDate(policy: PolicyPortfolio, period: ReportV2Period): string {
  const month = Number(period.monthKey.slice(5, 7));
  const year = period.monthKey.slice(0, 4);
  const cycle = policy.rebalance === 'monthly' ? period.startDate
    : policy.rebalance === 'quarterly' ? `${year}-${String(month - ((month - 1) % 3)).padStart(2, '0')}-01`
    : policy.rebalance === 'yearly' ? `${year}-01-01` : policy.effectiveFrom;
  return cycle > policy.effectiveFrom ? cycle : policy.effectiveFrom;
}
const anchorInstant = (date: string, period: ReportV2Period, openingMs: number) => hongKongMidnight(date)! + (openingMs - hongKongMidnight(period.startDate)!);

/** 供伺服器預先準備數據：政策組合須由哪一時刻的水平開始計算。 */
export function policyAnchorMs(policies: PolicyPortfolio[], period: ReportV2Period, openingMs: number): number | null {
  const policy = policyInEffect(policies, period, openingMs);
  return !policy || policyProblem(policy) ? null : anchorInstant(policyAnchorDate(policy, period), period, openingMs);
}

function policyBenchmark(context: Context): ReportV2PolicyBenchmark {
  const { input, period, openingMs } = context;
  const empty = (status: 'unavailable' | 'not_configured', reasons: string[], policy?: PolicyPortfolio): ReportV2PolicyBenchmark => ({
    status, version: policy?.version ?? null, rebalance: policy?.rebalance ?? null, anchorDate: null,
    components: policy?.components.map((entry) => ({ key: entry.key, weight: String(entry.weight), returnHKD: null })) ?? [],
    returnHKD: null, portfolioReturn: null, difference: null, method: null, reasons, notes: [],
  });
  const policies = input.policies ?? [];
  if (!policies.length) return empty('not_configured', ['policy_not_configured']);
  if (openingMs === null) return empty('unavailable', ['valuation_time_unknown']);
  const policy = policyInEffect(policies, period, openingMs);
  if (!policy) return empty('unavailable', ['policy_not_in_effect']);
  const problem = policyProblem(policy);
  if (problem) return empty('unavailable', [problem], policy);
  if (policies.some((entry) => entry.effectiveFrom > period.startDate && entry.effectiveFrom <= period.lastDate && confirmedBefore(entry, hongKongMidnight(entry.effectiveFrom)! + DAY_MS))) {
    return empty('unavailable', ['policy_changed_in_period'], policy);
  }
  const anchorDate = policyAnchorDate(policy, period);
  const anchorMs = anchorInstant(anchorDate, period, openingMs);
  const drifted = anchorDate !== period.startDate;

  const levels = new Map<PolicyComponentKey, LevelAt>();
  const daily = policy.components.some((entry) => entry.key === 'sp500' || entry.key === 'nasdaq100');
  for (const { key } of policy.components) {
    if (key === 'cash_hkd' || key === 'cash_usd') {
      levels.set(key, (atMs, role) => {
        const rate = key === 'cash_hkd' ? ONE : fxAt(context, 'USD', atMs, role);
        return rate === null ? { ok: false, reason: 'benchmark_fx_missing' } : { ok: true, value: rate, point: { date: hongKongDate(atMs), asOf: toHongKongIso(atMs), value: '1', fxRate: toText(rate) } };
      });
      continue;
    }
    const series = (input.benchmarkSeries ?? []).filter((entry) => entry.key === key && benchmarkSeriesProblem(entry) === null)
      .map((entry) => seriesLevels(context, entry))
      // 同一成分在整段期間須用同一來源。
      .find((levelAt) => levelAt(openingMs, 'opening').ok && (context.closingMs === null || levelAt(context.closingMs, 'closing').ok) && (!drifted || levelAt(anchorMs, 'anchor').ok));
    if (!series) return empty('unavailable', ['policy_component_missing'], policy);
    levels.set(key, series);
  }
  // 由上次再平衡起按各成分表現漂移；期初的持有量固定，組合水平為各成分之和。
  const units = new Map<PolicyComponentKey, Decimal>();
  for (const { key, weight } of policy.components) {
    const base = drifted ? levels.get(key)!(anchorMs, 'anchor') : levels.get(key)!(openingMs, 'opening');
    if (base.ok === false) return empty('unavailable', [base.reason], policy);
    units.set(key, divide(decimal(weight), base.value));
  }
  const composite: LevelAt = (atMs, role) => {
    let value = ZERO;
    for (const [key, unit] of units) {
      const level = levels.get(key)!(atMs, role);
      if (level.ok === false) return level;
      value += multiply(unit, level.value);
    }
    return { ok: true, value, point: { date: hongKongDate(atMs), asOf: toHongKongIso(atMs), value: toText(value), fxRate: '1' } };
  };
  const result = compare(context, composite);
  if (result.ok === false) return empty('unavailable', [result.reason], policy);
  return {
    status: 'available', version: policy.version, rebalance: policy.rebalance, anchorDate,
    components: policy.components.map(({ key, weight }) => {
      const single = compare({ ...context, window: [] }, levels.get(key)!);
      return { key, weight: toText(decimal(weight)), returnHKD: single.ok ? toText(single.value) : null, ...(single.ok && !key.startsWith('cash_') ? { startDate: single.start.date, endDate: single.end.date } : {}) };
    }),
    returnHKD: toText(result.value), ...differenceOf(result, comparisonProblems(context, daily)), method: result.method,
    notes: [
      ...(policy.components.some((entry) => entry.key.startsWith('cash_')) ? ['policy_cash_without_interest'] : []),
      ...(result.method === 'same_flows_modified_dietz' ? ['same_flows_applied'] : []),
    ],
  };
}

/**
 * 維持原倉：假設期內沒有任何買賣，其餘一切不變。
 * 期末金額＝實際期末淨值 − 各宗成交帶來的差別（持倉變動按期末價，結算現金按期末匯率，另計除息差別）。
 */
function holdBenchmark(context: Context): ReportV2HoldBenchmark {
  const { input, opening, closing, openingMs, closingMs, begin, end, window, movements, attributed } = context;
  const empty = (reasons: string[]): ReportV2HoldBenchmark => ({
    status: 'unavailable', actualReturn: null, holdReturn: null, difference: null, actualEndHKD: null, holdEndHKD: null, differenceHKD: null, contributions: [], reasons: [...new Set(reasons)], notes: [],
  });
  if (!context.verified || begin === null || end === null || openingMs === null || closingMs === null || !opening || !closing) return empty(context.resultReasons.length ? context.resultReasons : ['portfolio_return_unavailable']);
  if (attributed.instruments.some((entry) => !entry.resolved)) return empty(['trades_incomplete']);
  const { windowTrades } = attributed;

  const priceOf = priceBook(input.priceHistory);
  const actions = corporateActionBook(input.corporateActions, input.corporateActionCoverage);
  const instruments = new Map(attributed.instruments.map((entry) => [entry.key, entry]));
  const contributions = new Map<string, { ticker: string; name: string; amount: Decimal }>();
  const traded = new Map<string, Decimal>();
  let anyDividend = false;
  const earlierPrices = new Map<string, { ticker: string; name: string; date: string }>();
  const reasons = new Set<string>();
  /** 一宗持倉增減至期末的港元價值，包括其後的拆股及除息。 */
  const valueAtEnd = (instrument: { ticker: string; assetType: string; currency: string; instrumentId?: string | null }, date: string, quantity: Decimal): Decimal | null => {
    const key = instrumentKey(instrument);
    const known = instruments.get(key);
    const listed = instrument.assetType !== 'crypto';
    const through = listed ? lastClosedSession(instrument.currency, closingMs) : hongKongDate(closingMs - 1);
    if (through === null) { reasons.add('hold_price_missing'); return null; }
    // 成交當日之後的除權除息才影響這宗成交；來源須涵蓋成交日至期末。
    if (date < through && !actions.covered(instrument, date, through)) { reasons.add('corporate_actions_unknown'); return null; }
    const events = date < through ? actions.between(instrument, date, through) : [];
    if (events === null) { reasons.add('corporate_actions_unknown'); return null; }
    const rate = closing.rates[normalizeCurrencyCode(instrument.currency)] ?? null;
    const history = known && known.closingQuantity !== ZERO ? null : priceOf(instrument, through);
    const price = known && known.closingQuantity !== ZERO ? divide(known.closingLocal, known.closingQuantity) : history?.ok ? history.price : null;
    if (price === null || rate === null) { reasons.add(price === null ? 'hold_price_missing' : 'hold_fx_missing'); return null; }
    if (history?.ok) {
      // 已清倉資產只有歷史價格：估值時如仍在交易，或價格早於應有的收市日而沒有同市場的休市證明，便與組合不同時。
      const proven = closing.rows.some(({ row, currency }) => currency === normalizeCurrencyCode(instrument.currency) && row.priceEvidence?.basis === 'last_close' && row.priceEvidence.lastSessionDate === history.date);
      const sameTime = listed ? !isTrading(instrument.currency, closingMs) && (history.date === through || proven)
        : history.asOfMs !== null && history.asOfMs <= closingMs && closingMs - history.asOfMs <= SPOT_MAX_AGE_MS;
      if (!sameTime) earlierPrices.set(key, { ticker: instrument.ticker, name: known?.name ?? instrument.ticker, date: history.date });
    }
    const { shares, dividends } = carryOneShare(events);
    if (dividends !== ZERO) anyDividend = true;
    traded.set(key, (traded.get(key) ?? ZERO) + multiply(quantity, shares));
    return multiply(multiply(quantity, multiply(shares, price) + dividends), rate);
  };
  for (const trade of windowTrades) {
    const cash = trade.cash!;
    const position = valueAtEnd({ ...trade.input, currency: trade.positionCurrency }, trade.date!, BigInt(trade.sign) * trade.quantity);
    const cashRate = closing.rates[cash.currency] ?? null;
    const paid = cash.ticker ? valueAtEnd({ ticker: cash.ticker, assetType: trade.input.assetType, currency: cash.currency }, trade.date!, cash.local)
      : cashRate === null ? (reasons.add('hold_fx_missing'), null) : multiply(cash.local, cashRate);
    if (position === null || paid === null) continue;
    const current = contributions.get(trade.key) ?? { ticker: trade.input.ticker, name: instruments.get(trade.key)?.name ?? trade.input.ticker, amount: ZERO };
    contributions.set(trade.key, { ...current, amount: current.amount + position + paid });
  }
  if (reasons.size) return empty([...reasons]);
  // 沒有這些買賣，期末應有的數量不可為負（例如期內買入後再轉出）。
  if ([...traded].some(([key, change]) => (instruments.get(key)?.closingQuantity ?? ZERO) - change < -decimal('0.000000001'))) return empty(['hold_position_insufficient']);
  if (windowTrades.length) {
    let cash = sum(opening.rows.filter((entry) => entry.row.assetType === 'cash' && !isBorrowing(entry.row)).map((entry) => entry.hkd ?? ZERO));
    const timeline = movements.filter((entry) => entry.inWindow && !attributed.inKindEvents.has(entry.record.eventId) && !['internal_transfer', 'valuation_adjustment'].includes(entry.classification))
      .map((entry) => ({ at: parseInstant(entry.record.effectiveAt) ?? hongKongMidnight(entry.date)! + DAY_MS, amount: entry.amountHKD }))
      .sort((left, right) => left.at - right.at || (left.amount > right.amount ? -1 : 1));
    for (const { amount } of timeline) {
      cash += amount;
      // 不假設新增借款：原有現金不足以支付提款或費用，便沒有可比較的「維持原倉」。
      if (amount < ZERO && cash < ZERO) return empty(['hold_cash_insufficient']);
    }
  }
  const differenceHKD = sum([...contributions.values()].map((entry) => entry.amount));
  const holdEnd = end - differenceHKD;
  const weights = window.map((flow) => ({ amount: flow.amountHKD, weight: remainingWeight(openingMs, closingMs, flow.at ?? flow.dayEnd) }));
  const [actual, hold] = [modifiedDietz(begin, end, weights), modifiedDietz(begin, holdEnd, weights)];
  const compared = actual.ok && hold.ok;
  const notes = [...(windowTrades.length ? [] : ['no_trades_in_period']), ...(anyDividend ? ['hold_dividend_by_ex_date'] : []),
    ...(attributed.attribution.status === 'partial' ? ['unallocated_in_both'] : [])];
  if (earlierPrices.size) {
    return {
      status: 'available', actualReturn: compared ? toText(actual.value) : null, holdReturn: compared ? toText(hold.value) : null, difference: null,
      actualEndHKD: toText(end), holdEndHKD: toText(holdEnd), differenceHKD: null, contributions: [], earlierPrices: [...earlierPrices.values()],
      reasons: ['hold_price_earlier'], notes,
    };
  }
  return {
    status: 'available',
    actualReturn: compared ? toText(actual.value) : null, holdReturn: compared ? toText(hold.value) : null, difference: compared ? toText(actual.value - hold.value) : null,
    actualEndHKD: toText(end), holdEndHKD: toText(holdEnd), differenceHKD: toText(differenceHKD),
    contributions: [...contributions.entries()].map(([key, entry]) => ({ key, ticker: entry.ticker, name: entry.name, differenceHKD: toText(entry.amount) }))
      .sort((left, right) => (absolute(decimal(right.differenceHKD)) > absolute(decimal(left.differenceHKD)) ? 1 : -1)),
    reasons: compared ? [] : ['denominator_not_positive'],
    notes,
  };
}

export function buildBenchmarks(context: Context): ReportV2Benchmarks {
  const market = BENCHMARK_KEYS.map((key) => marketBenchmark(context, key));
  const policy = policyBenchmark(context);
  const hold = holdBenchmark(context);
  const states = [...market.map((entry) => entry.status), policy.status, hold.status];
  return { market, policy, hold, coverage: { available: states.filter((state) => state === 'available').length, total: states.length } };
}
