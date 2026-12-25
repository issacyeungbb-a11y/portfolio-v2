/**
 * 香港零時估值重建（隔離模擬）。純函數：不讀寫資料庫、不連接網絡，亦未接入任何排程或正式報告。
 *
 * 由早上六時快照出發，按每宗事件的成交或生效時間，還原零時當刻的持倉數量、現金及負債，
 * 再配上截止前的價格及匯率。任何一項不能確定即標示不完整，不作猜測。
 */
import type { MonthlyFactsInput, PriceEvidence, SnapshotHoldingInput, SnapshotInput } from '../../types/reportV2';
import type { AssetTransactionEntry } from '../../types/portfolio';
import { normalizeCurrencyCode } from '../currency.js';
import { SETTLEMENT_CURRENCY, calculateSettlementCashDelta } from '../portfolio/tradeSettlement.js';
import { multiply, ONE, parseDecimal, toText, ZERO, type Decimal } from './decimal.js';
import { DAY_MS, hongKongDate, hongKongMidnight, MINUTE_MS, parseInstant, toHongKongIso } from './period.js';

type Numeric = number | string;

/* ---------- 一、截止前的有效價格 ---------- */

export interface PriceBar { startAt: number; endAt: number; close: Numeric | null; volume?: number | null }
export interface MarketSession { date: string; openAt: number; closeAt: number }
export interface PriceSeries {
  source: string;
  currency: string;
  bars: PriceBar[];
  /** 每個當地交易日的正式收市價。 */
  closes: Array<{ date: string; close: Numeric | null }>;
  /** 來源的最近報價。只在日線漏列收市價時，用收市後、截止前的報價補上。 */
  latestQuote?: { price: Numeric; at: number } | null;
  /** 股份拆細或合併的生效時間；截止後才生效者會令歷史價格與當時數量不符。 */
  splitTimes?: number[];
}
export type MidnightPrice =
  | { ok: true; price: string; currency: string; priceAsOf: string; evidence: PriceEvidence }
  | { ok: false; reason: string };

const positive = (value: Numeric | null | undefined) => {
  const parsed = parseDecimal(value ?? null);
  return parsed !== null && parsed > ZERO ? toText(parsed) : null;
};

/**
 * 截止前最後一條已完結的有效價格線。
 * 如有價格線跨越截止時間，截止前最後成交可能藏在其中而無法分辨，因此不可退用更早的一條充當最後成交。
 */
function lastCompleteBar(bars: PriceBar[], fromMs: number, cutoffMs: number, tradedOnly: boolean): PriceBar | 'cutoff_inside_bar' | null {
  const valid = bars.filter((bar) => bar.startAt >= fromMs && bar.startAt < cutoffMs && bar.endAt > bar.startAt &&
    positive(bar.close) !== null && (!tradedOnly || (bar.volume ?? 0) > 0));
  if (valid.some((bar) => bar.endAt > cutoffMs)) return 'cutoff_inside_bar';
  return valid.reduce<PriceBar | null>((latest, bar) => (latest === null || bar.endAt > latest.endAt ? bar : latest), null);
}

/** 加密貨幣及外匯：持續報價，沒有收市價。是否過舊由估值核對時判斷。 */
export function selectContinuousPrice(series: PriceSeries, cutoffMs: number): MidnightPrice {
  const bar = lastCompleteBar(series.bars, Number.NEGATIVE_INFINITY, cutoffMs, false);
  if (bar === 'cutoff_inside_bar') return { ok: false, reason: bar };
  return bar === null ? { ok: false, reason: 'no_price_before_cutoff' } : {
    ok: true, price: positive(bar.close)!, currency: normalizeCurrencyCode(series.currency), priceAsOf: toHongKongIso(bar.startAt),
    evidence: { source: series.source, basis: 'last_trade', coversUntil: toHongKongIso(bar.endAt) },
  };
}

/**
 * 上市證券：截止時正在交易，採用截止前最後有效成交；休市則採用最近一個已完結交易日的收市價。
 * 交易日必須由市場基準（例如大市指數）證實，個別證券停牌或缺資料不會被誤認為市場休市。
 */
export function selectListedPrice(series: PriceSeries, sessions: MarketSession[], cutoffMs: number): MidnightPrice {
  if ((series.splitTimes ?? []).some((at) => at >= cutoffMs)) return { ok: false, reason: 'split_after_cutoff' };
  const session = sessions.filter((entry) => entry.openAt < cutoffMs)
    .reduce<MarketSession | null>((latest, entry) => (latest === null || entry.openAt > latest.openAt ? entry : latest), null);
  if (session === null) return { ok: false, reason: 'market_session_unknown' };
  const currency = normalizeCurrencyCode(series.currency);
  if (session.closeAt > cutoffMs) {
    const bar = lastCompleteBar(series.bars, session.openAt, cutoffMs, true);
    if (bar === 'cutoff_inside_bar') return { ok: false, reason: bar };
    return bar === null ? { ok: false, reason: 'no_trade_before_cutoff' } : {
      ok: true, price: positive(bar.close)!, currency, priceAsOf: toHongKongIso(bar.startAt),
      evidence: { source: series.source, basis: 'last_trade', coversUntil: toHongKongIso(bar.endAt), lastSessionDate: session.date },
    };
  }
  const latest = series.latestQuote;
  const close = positive(series.closes.find((entry) => entry.date === session.date)?.close) ??
    (latest && latest.at >= session.closeAt && latest.at <= cutoffMs ? positive(latest.price) : null);
  return close === null ? { ok: false, reason: 'no_close_for_session' } : {
    ok: true, price: close, currency, priceAsOf: toHongKongIso(session.closeAt),
    evidence: { source: series.source, basis: 'last_close', coversUntil: toHongKongIso(session.closeAt), lastSessionDate: session.date },
  };
}

/* ---------- 二、零時當刻的持倉、現金及負債 ---------- */

export type HoldingIdentity = Pick<SnapshotHoldingInput, 'assetId' | 'ticker' | 'name' | 'assetType' | 'accountSource' | 'currency' | 'isLiability'>;
/** 事件對一項持倉數量，或一個現金、負債帳戶餘額的影響。row 為 null 代表未能確定是哪一項。 */
export interface StateLeg { row: HoldingIdentity | null; field: 'quantity' | 'balance'; delta: Numeric }
export interface StateEvent {
  id: string;
  kind: 'trade' | 'cash_flow' | 'borrowing';
  label: string;
  /** 附時區的成交或生效時刻；沒有即為不詳。 */
  at: string | null;
  date: string;
  /** 只有日期時，該日期可能採用的時區。 */
  dateZones: string[];
  /** 六時快照是否已反映這宗事件；null 為未能證實。 */
  reflected: boolean | null;
  /** 快照之後曾改動，現時內容不一定等於快照當時所反映的內容，因此不可用來倒推。 */
  changedAfterCapture?: boolean;
  legs: StateLeg[];
}
export type StateAction = 'kept' | 'added' | 'reversed' | 'ignored' | 'unresolved';
export interface StateTrace { id: string; label: string; action: StateAction; reason: string | null }

export const midnightReasonText: Record<string, string> = {
  no_price_before_cutoff: '截止前沒有價格資料',
  cutoff_inside_bar: '價格區間跨越截止時間，未能分辨截止前最後成交',
  no_trade_before_cutoff: '市場正在交易，但截止前沒有成交紀錄',
  no_close_for_session: '最近一個交易日沒有收市價',
  market_session_unknown: '未能證實市場最近的交易日',
  split_after_cutoff: '截止後有股份拆細或合併，歷史價格與當時數量不符',
  price_not_supplied: '沒有取得價格',
  price_currency_differs: '價格幣別與持倉不同',
  price_time_unknown: '沒有報價時間',
  price_after_boundary: '價格在截止時間之後，不可使用',
  event_time_unknown: '只有日期，不能判斷在零時之前或之後，須補充成交時間',
  snapshot_inclusion_unknown: '未能證實早上六時快照已否包含此項',
  event_changed_after_snapshot: '紀錄在快照後曾改動，不能用來倒推',
  account_not_identified: '未能確定對應的現金帳戶',
};

/** 日期在某時區內由何時開始；用於只有日期的紀錄，只排除不可能的情況，不推定時間。 */
function dayRange(date: string, zone: string): [number, number] | null {
  const start = hongKongMidnight(date);
  if (start === null) return null;
  if (zone === 'Asia/Hong_Kong') return [start, start + DAY_MS];
  // 紐約全年為世界時減四或五小時，取兩者的最闊範圍。
  if (zone === 'America/New_York') return [start + 12 * 60 * MINUTE_MS, start + DAY_MS + 13 * 60 * MINUTE_MS];
  if (zone === 'UTC') return [start + 8 * 60 * MINUTE_MS, start + DAY_MS + 8 * 60 * MINUTE_MS];
  return null;
}

/** 事件是否在截止前發生。零時正屬新月份，因此必須早於截止時間；不能確定則為 null。 */
export function occurredBefore(event: Pick<StateEvent, 'at' | 'date' | 'dateZones'>, cutoffMs: number): boolean | null {
  if (event.at !== null) {
    const at = parseInstant(event.at);
    return at === null ? null : at < cutoffMs;
  }
  const ranges = event.dateZones.map((zone) => dayRange(event.date, zone));
  if (!ranges.length || ranges.includes(null)) return null;
  if (ranges.every((range) => range![1] <= cutoffMs)) return true;
  if (ranges.every((range) => range![0] >= cutoffMs)) return false;
  return null;
}

const decide = (before: boolean | null, reflected: boolean | null): StateAction =>
  before === null || reflected === null ? 'unresolved' : before ? (reflected ? 'kept' : 'added') : reflected ? 'reversed' : 'ignored';

const isBalanceRow = (row: Pick<SnapshotHoldingInput, 'assetType' | 'isLiability'>) => row.assetType === 'cash' || row.isLiability === true;
const rowKey = (row: HoldingIdentity) => row.assetId || [row.assetType, row.ticker, row.accountSource, row.currency].join('|');

export function rebuildState(holdings: SnapshotHoldingInput[], events: StateEvent[], cutoffMs: number) {
  const rows = new Map(holdings.map((row) => {
    const [quantity, price] = [parseDecimal(row.quantity), parseDecimal(row.price)];
    return [rowKey(row), { row, quantity, balance: quantity === null || price === null ? null : multiply(quantity, price) }];
  }));
  const broken = new Set<string>();
  const trace: StateTrace[] = [];
  let unidentified = 0;
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const before = occurredBefore(event, cutoffMs);
    const action = decide(before, event.reflected);
    let reason = action === 'reversed' && event.changedAfterCapture ? 'event_changed_after_snapshot'
      : action !== 'unresolved' ? null : before === null ? 'event_time_unknown' : 'snapshot_inclusion_unknown';
    if (action !== 'kept' && action !== 'ignored') {
      for (const leg of event.legs) {
        const delta = parseDecimal(leg.delta);
        if (leg.row === null || delta === null) {
          unidentified += 1;
          reason ??= 'account_not_identified';
          continue;
        }
        const key = rowKey(leg.row);
        const current = rows.get(key) ?? { row: { ...leg.row, quantity: 0, price: 0 }, quantity: leg.field === 'balance' ? ONE : ZERO, balance: ZERO };
        rows.set(key, current);
        if (reason !== null || current[leg.field] === null) broken.add(key);
        else current[leg.field] = (current[leg.field] as Decimal) + (action === 'added' ? delta : -delta);
      }
    }
    trace.push({ id: event.id, label: event.label, action: reason === null ? action : 'unresolved', reason });
  }
  const result: SnapshotHoldingInput[] = [];
  for (const [key, { row, quantity, balance }] of rows) {
    const { marketValueHKD: _stored, priceAsOf: _time, priceEvidence: _evidence, ...identity } = row;
    const isBalance = isBalanceRow(row);
    // 還原後出現負數持倉，即買賣紀錄與快照互相矛盾。
    if (!isBalance && quantity !== null && quantity < ZERO) broken.add(key);
    if (broken.has(key)) result.push({ ...identity, quantity: null, price: null });
    else if (isBalance) result.push({ ...identity, quantity: 1, price: balance === null ? null : toText(balance) });
    else if (quantity === null || quantity > ZERO) result.push({ ...identity, quantity: quantity === null ? null : toText(quantity), price: null });
  }
  return { holdings: result, trace, unidentified };
}

/* ---------- 三、由現有紀錄建立事件 ---------- */

/** 快照讀取持倉與寫入時間之間有間隔；登記時間太接近快照者，不能證實已否反映。 */
const CAPTURE_MARGIN_MS = 5 * MINUTE_MS;

function reflectedInCapture(recordedAt: string | null | undefined, capturedMs: number): boolean | null {
  const at = parseInstant(recordedAt);
  if (at === null) return null;
  return at > capturedMs ? false : capturedMs - at < CAPTURE_MARGIN_MS ? null : true;
}

const zonesOf = (trade: Pick<AssetTransactionEntry, 'assetType' | 'currency'>) => {
  if (trade.assetType === 'crypto') return ['Asia/Hong_Kong', 'UTC'];
  // 港股及日股的正常交易時段完全落在同一個香港日期；美股橫跨香港零時，日期可能按香港或紐約填寫。
  return ['HKD', 'JPY'].includes(normalizeCurrencyCode(trade.currency)) ? ['Asia/Hong_Kong'] : ['Asia/Hong_Kong', 'America/New_York'];
};

function cashRow(holdings: SnapshotHoldingInput[], accountSource: string, currency: string): HoldingIdentity | null {
  const matches = holdings.filter((row) => row.assetType === 'cash' && row.isLiability !== true && row.assetId !== 'crypto_liabilities' &&
    row.accountSource === accountSource && normalizeCurrencyCode(row.currency) === currency);
  return matches.length === 1 ? matches[0] : null;
}

/** 買賣登記時，持倉及結算現金在同一次寫入內更新，因此登記時間足以證明快照已否反映。 */
export function tradeEvent(trade: AssetTransactionEntry, snapshot: SnapshotInput): StateEvent | null {
  if ((trade.recordType ?? 'trade') !== 'trade') return null;
  const capturedMs = parseInstant(snapshot.valuationAt) ?? Number.NaN;
  const sign = trade.transactionType === 'buy' ? 1 : -1;
  return {
    id: trade.id, kind: 'trade', label: `${trade.transactionType === 'buy' ? '買入' : '賣出'} ${trade.symbol}`,
    at: trade.execution?.at ?? null, date: trade.date, dateZones: zonesOf(trade),
    reflected: reflectedInCapture(trade.createdAt, capturedMs),
    changedAfterCapture: (parseInstant(trade.updatedAt) ?? 0) > capturedMs,
    legs: [
      { row: { assetId: trade.assetId, ticker: trade.symbol, name: trade.assetName, assetType: trade.assetType, accountSource: trade.accountSource, currency: trade.currency },
        field: 'quantity', delta: sign * trade.quantity },
      { row: cashRow(snapshot.holdings, trade.settlementAccountSource ?? trade.accountSource, SETTLEMENT_CURRENCY), field: 'balance',
        delta: calculateSettlementCashDelta({ ...trade, recordType: 'trade' }) },
    ],
  };
}

/**
 * 資金流水與現金餘額分開登記，流水的登記時間不能證明餘額已否更新。
 * 截止日前一日或更早的流水沿用現有規則視為已反映；其餘須由快照的已包含事件清單證實。
 */
export function cashFlowEvent(flow: MonthlyFactsInput['cashFlows'][number], snapshot: SnapshotInput, cutoffMs: number): StateEvent | null {
  const amount = parseDecimal(flow.amount);
  const at = parseInstant(flow.effectiveAt);
  const date = at === null ? flow.date : hongKongDate(at);
  if (date === null || amount === null || flow.classification === 'valuation_adjustment') return null;
  const capturedMs = parseInstant(snapshot.valuationAt) ?? Number.NaN;
  const reflected = snapshot.includedFlowEventIds?.includes(flow.eventId) ? true
    : at !== null && at > capturedMs || hongKongMidnight(date)! > capturedMs ? false
    : date < hongKongDate(cutoffMs - 1) ? true : null;
  return {
    id: flow.eventId, kind: 'cash_flow', label: `${flow.type === 'withdrawal' ? '提款' : '入金'} ${flow.currency}`,
    at: at === null ? null : toHongKongIso(at), date, dateZones: ['Asia/Hong_Kong'], reflected,
    legs: [{ row: cashRow(snapshot.holdings, flow.accountSource, normalizeCurrencyCode(flow.currency)), field: 'balance', delta: toText(flow.type === 'withdrawal' ? -amount : amount) }],
  };
}

export interface BorrowingRecord { id: string; at: string | null; date: string; liability: HoldingIdentity; amount: Numeric; reflected: boolean | null }

/** 借入為正數，還款為負數；負債及同帳戶同幣別的現金同時變動。 */
export function borrowingEvent(record: BorrowingRecord, snapshot: SnapshotInput): StateEvent {
  const amount = parseDecimal(record.amount);
  const signed = amount === null ? '' : toText(amount);
  return {
    id: record.id, kind: 'borrowing', label: amount !== null && amount < ZERO ? '還款' : '借入', at: record.at, date: record.date,
    dateZones: ['Asia/Hong_Kong'], reflected: record.reflected,
    legs: [
      { row: record.liability, field: 'balance', delta: amount === null ? '' : toText(-amount) },
      { row: cashRow(snapshot.holdings, record.liability.accountSource, normalizeCurrencyCode(record.liability.currency)), field: 'balance', delta: signed },
    ],
  };
}

/* ---------- 四、組成零時估值 ---------- */

export const quoteKey = (row: Pick<SnapshotHoldingInput, 'ticker' | 'currency'>) => `${row.ticker.trim().toUpperCase()}|${normalizeCurrencyCode(row.currency)}`;

export interface MidnightValuation {
  snapshot: SnapshotInput;
  complete: boolean;
  trace: StateTrace[];
  /** 未能取得價格或匯率的項目及原因。 */
  missing: Array<{ item: string; reason: string }>;
}

export function buildMidnightValuation(params: {
  morning: SnapshotInput; cutoffDate: string; events: StateEvent[];
  quotes: Record<string, MidnightPrice>; fx: Record<string, MidnightPrice>;
}): MidnightValuation {
  const cutoffMs = hongKongMidnight(params.cutoffDate);
  const capturedMs = parseInstant(params.morning.valuationAt);
  if (cutoffMs === null || capturedMs === null || capturedMs < cutoffMs || capturedMs - cutoffMs >= DAY_MS) {
    throw new Error('零時估值只可由截止當日的快照重建。');
  }
  const state = rebuildState(params.morning.holdings, params.events, cutoffMs);
  const missing: MidnightValuation['missing'] = [];
  const unusable = (result: MidnightPrice | undefined, currency: string) => {
    if (!result) return 'price_not_supplied';
    if (result.ok === false) return result.reason;
    if (normalizeCurrencyCode(result.currency) !== currency) return 'price_currency_differs';
    const times = [result.priceAsOf, result.evidence.coversUntil].map(parseInstant);
    return times.includes(null) ? 'price_time_unknown' : times.some((at) => at! > cutoffMs) ? 'price_after_boundary' : null;
  };

  const holdings = state.holdings.map((row): SnapshotHoldingInput => {
    if (isBalanceRow(row) || row.quantity === null) return row;
    const quote = params.quotes[quoteKey(row)];
    const problem = unusable(quote, normalizeCurrencyCode(row.currency));
    if (problem !== null || !quote?.ok) {
      missing.push({ item: row.ticker, reason: problem ?? 'price_not_supplied' });
      return row;
    }
    return { ...row, price: quote.price, priceAsOf: quote.priceAsOf, priceEvidence: quote.evidence };
  });
  const fxRates: Record<string, string> = { HKD: '1' };
  const fxAsOf: Record<string, string> = {};
  for (const currency of new Set(holdings.map((row) => normalizeCurrencyCode(row.currency)).filter((code) => code !== 'HKD'))) {
    const rate = params.fx[currency];
    const problem = unusable(rate, 'HKD');
    if (problem !== null || !rate?.ok) missing.push({ item: `${currency} 匯率`, reason: problem ?? 'price_not_supplied' });
    else [fxRates[currency], fxAsOf[currency]] = [rate.price, rate.priceAsOf];
  }
  const settled = (action: StateAction) => action === 'kept' || action === 'added';
  return {
    snapshot: {
      id: `midnight-${params.cutoffDate}`, date: params.cutoffDate, valuationAt: toHongKongIso(cutoffMs),
      fxRates, fxAsOf, fxSource: 'midnight_rebuilt',
      // 快照本身缺價或未能辨認帳戶的項目，令零時估值同樣不完整。
      missingAssetCount: (params.morning.missingAssetCount ?? 0) + state.unidentified, fallbackAssetCount: 0,
      includedFlowEventIds: state.trace.filter((entry) => settled(entry.action) && params.events.some((event) => event.id === entry.id && event.kind === 'cash_flow')).map((entry) => entry.id),
      holdings,
    },
    complete: missing.length === 0 && (params.morning.missingAssetCount ?? 0) === 0 && state.trace.every((entry) => entry.reason === null) &&
      holdings.every((row) => row.quantity !== null && row.price !== null),
    trace: state.trace, missing,
  };
}

/** 兩端均完整才採用零時估值；否則沿用早上六時快照，正式自然月回報按現有規則留空。 */
export function withMidnightValuations(input: MonthlyFactsInput, opening: MidnightValuation | null, closing: MidnightValuation | null) {
  const usable = Boolean(opening?.complete && closing?.complete);
  return { usable, input: usable ? { ...input, opening: opening!.snapshot, closing: closing!.snapshot } : input };
}
