import type {
  ReportV2Allocation, ReportV2Balance, ReportV2Holding, ReportV2Issue, ReportV2Liability,
  SnapshotHoldingInput, SnapshotInput,
} from '../../types/reportV2';
import { normalizeCurrencyCode } from '../currency.js';
import {
  absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal,
} from './decimal.js';
import { DAY_MS, hongKongDate, MINUTE_MS, parseInstant, toHongKongIso } from './period.js';

/** 估值時間與月份界線相差不超過五分鐘才視為對齊。 */
export const ALIGNMENT_TOLERANCE_MS = 5 * MINUTE_MS;
/** 全天候資產、外匯，以及估值時正在交易的市場，最後報價不得早於界線一小時以上；界線之後的一律不用。 */
const CONTINUOUS_PRICE_MAX_AGE_MS = 60 * MINUTE_MS;
/** 收市競價及最後報價發佈所需時間；只用於分辨收市前後的報價與盤後價，本身不能證明是正式收市價。 */
const CLOSING_AUCTION_MINUTES = 30;
/** 即使來源證實市場休市，收市價亦不得早於界線十日以上。 */
const LAST_CLOSE_MAX_AGE_MS = 10 * DAY_MS;
const MONEY_TOLERANCE = decimal('0.01');

export type FxTable = Record<string, Decimal>;

/** 只保留有效正數匯率；港元固定為 1，不接受覆寫。 */
export function normalizeFxRates(rates: Record<string, unknown> | null | undefined): FxTable {
  const table: FxTable = { HKD: ONE };
  for (const [currency, value] of Object.entries(rates ?? {})) {
    const code = normalizeCurrencyCode(currency);
    const rate = parseDecimal(value);
    if (code !== 'HKD' && rate !== null && rate > ZERO) table[code] = rate;
  }
  return table;
}

export type Conversion = { ok: true; value: Decimal } | { ok: false; reason: 'fx_missing' };

/** 嚴格換算：缺少任何一邊匯率即失敗，不會套用固定或即時匯率。 */
export function convertStrict(amount: Decimal, from: string, to: string, rates: FxTable): Conversion {
  const source = normalizeCurrencyCode(from);
  const target = normalizeCurrencyCode(to);
  if (source === target) return { ok: true, value: amount };
  const sourceRate = rates[source];
  const targetRate = rates[target];
  if (sourceRate === undefined || targetRate === undefined) return { ok: false, reason: 'fx_missing' };
  return { ok: true, value: divide(multiply(amount, sourceRate), targetRate) };
}

const marketLabels: Record<string, string> = { HKD: '香港市場', USD: '美國市場', JPY: '日本市場' };

export function marketOf(row: SnapshotHoldingInput, currency: string) {
  if (row.assetType === 'crypto') return '全天候資產';
  return marketLabels[currency] ?? `${currency} 市場`;
}

/** 各市場交易時段（當地時間，以分鐘計）。估值時如正在交易，收市價便不能代表當刻價值。 */
const SESSIONS: Record<string, { zone: string; open: number; close: number }> = {
  香港市場: { zone: 'Asia/Hong_Kong', open: 9 * 60 + 30, close: 16 * 60 },
  美國市場: { zone: 'America/New_York', open: 9 * 60 + 30, close: 16 * 60 },
  日本市場: { zone: 'Asia/Tokyo', open: 9 * 60, close: 15 * 60 + 30 },
};

interface LocalTime { date: string; weekend: boolean; weekday: string; minutes: number }

function localTime(zone: string, instantMs: number): LocalTime {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instantMs).map((part) => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday, weekend: ['Sat', 'Sun'].includes(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** 估值時所屬或最近一個交易時段的當地日期。只按星期及時段推算，沒有交易所假期表。 */
export function latestSession(market: string, instantMs: number): { date: string; open: boolean } | null {
  const session = SESSIONS[market];
  if (!session) return null;
  const now = localTime(session.zone, instantMs);
  if (!now.weekend && now.minutes >= session.open) return { date: now.date, open: now.minutes < session.close };
  for (let days = 1; days <= 4; days += 1) {
    const earlier = localTime(session.zone, instantMs - days * DAY_MS);
    if (!earlier.weekend) return { date: earlier.date, open: false };
  }
  return null;
}

/** 外匯由紐約時間星期日下午五時交易至星期五下午五時；休市時以上一次收市時刻為準。 */
function latestFxTime(instantMs: number): number {
  const closed = (at: number) => {
    const { weekday, minutes } = localTime('America/New_York', at);
    return weekday === 'Sat' || (weekday === 'Fri' && minutes >= 17 * 60) || (weekday === 'Sun' && minutes < 17 * 60);
  };
  let at = instantMs;
  while (closed(at)) at -= 15 * MINUTE_MS;
  return at;
}

/**
 * 報價能否代表界線當刻的價值；可以則回傳 null。
 * 必須先排除界線之後的資料，然後才檢查是否過舊。區間價格以區間結束時間計算，未完成的區間因此不會被採用。
 */
function priceTimeProblem(row: SnapshotHoldingInput, market: string, boundaryMs: number): string | null {
  return quoteTiming(row, market, boundaryMs).problem;
}

export interface QuoteTiming {
  problem: string | null;
  /** 價格實際代表的時刻：成交為成交時間，收市價為該交易日收市時刻。 */
  effectiveMs: number | null;
  /** 沒有收市證明，但報價在收市前一小時至收市後半小時之內。 */
  nearClose: boolean;
}

/** 某交易日的收市時刻；沒有交易時段資料的市場回傳 null。 */
function closeInstant(market: string, date: string): number | null {
  const session = SESSIONS[market];
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!session || !Number.isFinite(base)) return null;
  const guess = base + session.close * MINUTE_MS;
  const shown = localTime(session.zone, guess);
  return guess - (Date.parse(`${shown.date}T00:00:00Z`) + shown.minutes * MINUTE_MS - guess);
}

export function quoteTiming(row: SnapshotHoldingInput, market: string, boundaryMs: number): QuoteTiming {
  const time = parseInstant(row.priceAsOf);
  const fail = (problem: string, nearClose = false): QuoteTiming => ({ problem, effectiveMs: time, nearClose });
  const pass = (effectiveMs = time): QuoteTiming => ({ problem: null, effectiveMs, nearClose: false });
  if (time === null) return fail('price_time_unknown');
  const evidence = row.priceEvidence ?? null;
  const until = evidence?.coversUntil ? parseInstant(evidence.coversUntil) : time;
  if (until === null) return fail('price_time_unknown');
  if (Math.max(time, until) > boundaryMs) return fail('price_after_boundary');
  const age = boundaryMs - time;
  if (market === '全天候資產') return age > CONTINUOUS_PRICE_MAX_AGE_MS ? fail('price_time_off_boundary') : pass();
  const session = SESSIONS[market];
  const expected = latestSession(market, boundaryMs);
  if (!session || !expected) return fail('market_hours_unknown');
  const proven = evidence?.lastSessionDate ?? null;
  // 沒有來源證實休市時，一律當作最近一個平日有開市。
  const sessionDate = proven !== null && proven <= expected.date ? proven : expected.date;
  const quoted = localTime(session.zone, time);
  if (quoted.date < sessionDate || age > LAST_CLOSE_MAX_AGE_MS) return fail('price_time_off_boundary');
  const open = expected.open && sessionDate === expected.date;
  // 成交疏落、半日市或收市後才發佈的價格，須有來源證明：開市時證明是截止前最後一宗成交，休市時證明是該日收市價。
  if (evidence && proven === sessionDate && evidence.basis === (open ? 'last_trade' : 'last_close')) return pass(open ? time : Math.min(time, closeInstant(market, sessionDate)!));
  if (open) return age <= CONTINUOUS_PRICE_MAX_AGE_MS ? pass() : fail('price_time_off_boundary');
  // 休市時一律要求來源列明是該日正式收市價；單憑報價時間接近或遲於收市，均不足以證明。
  if (quoted.date > sessionDate || quoted.minutes > session.close + CLOSING_AUCTION_MINUTES) return fail('close_not_proven');
  return quoted.minutes + 60 >= session.close ? fail('close_not_proven', true) : fail('price_time_off_boundary');
}

function fxTimeProblem(asOf: string | null | undefined, boundaryMs: number): string | null {
  const time = parseInstant(asOf);
  if (time === null) return 'fx_time_unknown';
  if (time > boundaryMs) return 'fx_after_boundary';
  return latestFxTime(boundaryMs) - time > CONTINUOUS_PRICE_MAX_AGE_MS ? 'fx_time_off_boundary' : null;
}

/** 股票與基金同屬上市證券；同一代號在不同帳戶登記為不同類型時，仍是同一項資產。 */
const isListed = (assetType: string) => assetType === 'stock' || assetType === 'etf';
/** 有註明合約或槓桿識別者，不可與同代號的其他項目合併。 */
const codeOf = (row: SnapshotHoldingInput) => `${(row.ticker || row.name).trim().toUpperCase()}${row.instrumentId ? `#${row.instrumentId}` : ''}`;

/** 借貸的唯一辨認規則；零時估值還原負債時亦須沿用，不可另立定義。 */
export function isBorrowing(row: Pick<SnapshotHoldingInput, 'assetId' | 'ticker' | 'isLiability'>) {
  return row.isLiability === true || row.assetId === 'crypto_liabilities' || row.ticker === 'CRYPTO-DEBT';
}

export interface ValuedRow {
  row: SnapshotHoldingInput;
  currency: string;
  quantity: Decimal;
  price: Decimal | null;
  local: Decimal;
  hkd: Decimal | null;
}

export interface ValuationResult {
  balance: ReportV2Balance;
  holdings: ReportV2Holding[];
  liabilities: ReportV2Liability[];
  allocation: ReportV2Allocation[];
  issues: ReportV2Issue[];
  /** 尚未捨入的淨資產；未能完整估值時為 null。 */
  net: Decimal | null;
  valuationMs: number | null;
  rates: FxTable;
  /** 逐筆估值，供損益歸因按帳戶計算。 */
  rows: ValuedRow[];
}

export function valueSnapshot(snapshot: SnapshotInput, boundaryMs: number, label: '期初' | '期末' | '期內'): ValuationResult {
  const issues: ReportV2Issue[] = [];
  const issue = (code: string, area: ReportV2Issue['area'], severity: ReportV2Issue['severity'], message: string, extra: Partial<ReportV2Issue> = {}) =>
    issues.push({ code, area, severity, message: `${label}：${message}`, date: snapshot.date, source: snapshot.id, ...extra });
  const rates = normalizeFxRates(snapshot.fxRates);
  const hasSavedRates = Boolean(snapshot.fxRates && Object.keys(snapshot.fxRates).length);
  const rows: ValuedRow[] = [];

  for (const row of snapshot.holdings) {
    const currency = normalizeCurrencyCode(row.currency || '');
    const quantity = parseDecimal(row.quantity);
    const price = parseDecimal(row.price);
    let stored = parseDecimal(row.marketValueHKD);
    const name = row.name || row.ticker || '未命名資產';
    const invalidPrice = price === null || (price < ZERO && row.assetType !== 'cash' && !isBorrowing(row));
    if (quantity === null || invalidPrice) {
      issue('price_missing', 'valuation', 'blocking', `${name} 缺少有效數量或價格，未能估值。`, { accountSource: row.accountSource });
      rows.push({ row, currency, quantity: quantity ?? ZERO, price: null, local: ZERO, hkd: null });
      continue;
    }
    if (price === ZERO && quantity !== ZERO && row.assetType !== 'cash' && !isBorrowing(row)) {
      // 每日快照遇上缺價會寫入零，與真正歸零無法分辨。
      issue('price_zero', 'valuation', 'blocking', `${name} 的保存價格為零，未能分辨是缺價還是真正歸零，未能估值。`, { accountSource: row.accountSource });
      rows.push({ row, currency, quantity, price: null, local: ZERO, hkd: null });
      continue;
    }
    let local = multiply(quantity, price!);
    if (isBorrowing(row) && local > ZERO) {
      local = -local;
      if (stored !== null && stored > ZERO) stored = -stored;
      issue('liability_sign', 'valuation', 'review', `${name} 標明為負債，但以正數保存；現列為負債，不計入資產。`, { accountSource: row.accountSource });
    }
    const converted = convertStrict(local, currency, 'HKD', rates);
    let hkd: Decimal | null = null;
    if (converted.ok) {
      hkd = converted.value;
      if (stored !== null && absolute(stored - hkd) > MONEY_TOLERANCE) {
        issue('stored_value_mismatch', 'valuation', 'review',
          `${name} 按保存匯率重算的港元值與快照所存不同，本報告採用重算值。`,
          { accountSource: row.accountSource, amountHKD: toText(hkd - stored) });
      }
    } else if (stored !== null && !(currency !== 'HKD' && local !== ZERO && absolute(stored - local) <= MONEY_TOLERANCE)) {
      // 舊快照沒有保存匯率，但當時已換算的港元值仍然有效。
      hkd = stored;
      issue('fx_not_saved', 'fx', 'info', `${name} 的 ${currency} 匯率歷史未保存，採用快照當時已存的港元值。`, { accountSource: row.accountSource });
    } else {
      issue('fx_missing', 'fx', 'blocking', `${name} 缺少 ${currency || '不明幣種'} 匯率，無法換算為港元。`, { accountSource: row.accountSource });
    }
    rows.push({ row, currency, quantity, price, local, hkd });
  }

  if (!hasSavedRates) issue('fx_rates_not_saved', 'fx', 'info', '快照沒有保存匯率，美元及日圓檢視可能無法換算。');
  const missingCount = snapshot.missingAssetCount ?? 0;
  if (missingCount > 0) issue('assets_missing', 'valuation', 'blocking', `快照記錄有 ${missingCount} 項資產缺少價格。`);
  if ((snapshot.fallbackAssetCount ?? 0) > 0) {
    issue('assets_fallback', 'valuation', 'review', `快照有 ${snapshot.fallbackAssetCount} 項資產沿用較舊價格。`);
  }
  if (rows.length === 0) issue('snapshot_empty', 'valuation', 'blocking', '快照沒有任何持倉，不能視為資產為零。');

  const valued = rows.filter((entry) => entry.hkd !== null) as Array<ValuedRow & { hkd: Decimal }>;
  const complete = rows.length > 0 && valued.length === rows.length && missingCount === 0;
  const positives = valued.filter((entry) => entry.hkd >= ZERO);
  const negatives = valued.filter((entry) => entry.hkd < ZERO);
  const assets = sum(positives.map((entry) => entry.hkd));
  const kindOf = (entry: ValuedRow): ReportV2Liability['kind'] =>
    isBorrowing(entry.row) ? 'borrowing' : entry.row.assetType === 'cash' ? 'negative_cash' : 'other_negative';
  const liabilityOf = (kind: ReportV2Liability['kind']) =>
    sum(negatives.filter((entry) => kindOf(entry) === kind).map((entry) => -entry.hkd));
  const borrowing = liabilityOf('borrowing');
  const negativeCash = liabilityOf('negative_cash');
  const otherNegative = liabilityOf('other_negative');
  const liabilityTotal = borrowing + negativeCash + otherNegative;
  const net = complete ? assets - liabilityTotal : null;

  const storedTotal = parseDecimal(snapshot.storedTotalHKD);
  if (net !== null && storedTotal !== null &&
      absolute(storedTotal - net) > MONEY_TOLERANCE * BigInt(Math.max(1, rows.length))) {
    issue('stored_total_mismatch', 'valuation', 'review', '逐項加總與快照所存總值不同，本報告採用逐項加總。', { amountHKD: toText(net - storedTotal) });
  }

  // 同一上市證券如有不同類型，以價值最大一筆的類型為準。
  const listedTypes = new Map<string, ValuedRow>();
  const conflicts = new Map<string, Set<string>>();
  const listedKey = (entry: ValuedRow) => `${codeOf(entry.row)}|${entry.currency}`;
  for (const entry of rows.filter((item) => isListed(item.row.assetType))) {
    const key = listedKey(entry);
    const current = listedTypes.get(key);
    if (!current || (entry.hkd ?? ZERO) > (current.hkd ?? ZERO)) listedTypes.set(key, entry);
    conflicts.set(key, (conflicts.get(key) ?? new Set()).add(entry.row.assetType));
  }
  for (const [key, types] of conflicts) {
    if (types.size > 1) issue('asset_type_conflict', 'valuation', 'review', `${listedTypes.get(key)!.row.name} 在不同帳戶分別登記為股票及基金，現合併為一項，請統一類型。`);
  }
  const typeOf = (entry: ValuedRow) => (isListed(entry.row.assetType) ? listedTypes.get(listedKey(entry))!.row.assetType : entry.row.assetType);

  // 正值與負值分開合併，避免負現金抵銷正值資產而令分佈圖分母失真。
  const groups = new Map<string, ValuedRow[]>();
  for (const entry of rows.filter((item) => item.hkd === null || item.hkd >= ZERO)) {
    const key = [typeOf(entry), codeOf(entry.row), entry.currency].join('|');
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const holdings = [...groups.entries()].map(([key, entries]): ReportV2Holding & { sort: Decimal } => {
    const quantity = sum(entries.map((entry) => entry.quantity));
    const local = sum(entries.map((entry) => entry.local));
    const hkd = entries.every((entry) => entry.hkd !== null) ? sum(entries.map((entry) => entry.hkd!)) : null;
    const accounts = new Map<string, { quantity: Decimal; local: Decimal; hkd: Decimal | null }>();
    for (const entry of entries) {
      const current = accounts.get(entry.row.accountSource) ?? { quantity: ZERO, local: ZERO, hkd: ZERO };
      accounts.set(entry.row.accountSource, {
        quantity: current.quantity + entry.quantity,
        local: current.local + entry.local,
        hkd: current.hkd === null || entry.hkd === null ? null : current.hkd + entry.hkd,
      });
    }
    const samePrice = entries.every((entry) => entry.price === entries[0].price);
    const price = samePrice ? entries[0].price : quantity === ZERO ? null : divide(local, quantity);
    const times = entries.map((entry) => entry.row.priceAsOf).filter((value): value is string => Boolean(value)).sort();
    return {
      key,
      ticker: entries[0].row.ticker,
      name: entries[0].row.name,
      assetType: typeOf(entries[0]),
      currency: entries[0].currency,
      quantity: toText(quantity),
      price: price === null ? null : toText(price),
      valueLocal: toText(local),
      valueHKD: hkd === null ? null : toText(hkd),
      shareOfAssets: hkd !== null && complete && assets > ZERO ? toText(divide(hkd, assets)) : null,
      shareOfNet: hkd !== null && net !== null && net > ZERO ? toText(divide(hkd, net)) : null,
      rawRowCount: entries.length,
      priceAsOf: times[0] ?? null,
      accounts: [...accounts.entries()].map(([accountSource, value]) => ({
        accountSource,
        quantity: toText(value.quantity),
        valueLocal: toText(value.local),
        valueHKD: value.hkd === null ? null : toText(value.hkd),
      })),
      sort: hkd ?? ZERO,
    };
  }).sort((left, right) => (left.sort === right.sort ? left.key.localeCompare(right.key) : left.sort > right.sort ? -1 : 1))
    .map(({ sort: _sort, ...holding }) => holding);

  const typeTotals = new Map<string, Decimal>();
  for (const entry of positives) typeTotals.set(typeOf(entry), (typeTotals.get(typeOf(entry)) ?? ZERO) + entry.hkd);
  const allocation = complete && assets > ZERO
    ? [...typeTotals.entries()].filter(([, value]) => value > ZERO)
        .sort(([, left], [, right]) => (left > right ? -1 : left < right ? 1 : 0))
        .map(([assetType, value]) => ({ assetType, valueHKD: toText(value), share: toText(divide(value, assets)) }))
    : [];

  // 報價時間：逐市場列出，並判斷是否符合月份界線。
  const alignmentReasons: string[] = [];
  const valuationMs = parseInstant(snapshot.valuationAt);
  if (valuationMs === null) alignmentReasons.push('valuation_time_unknown');
  else if (Math.abs(valuationMs - boundaryMs) > ALIGNMENT_TOLERANCE_MS) alignmentReasons.push('valuation_off_boundary');
  const markets = new Map<string, { times: number[]; unknown: number; count: number }>();
  for (const { row, currency } of rows) {
    if (row.assetType === 'cash' || isBorrowing(row)) continue;
    const market = marketOf(row, currency);
    const group = markets.get(market) ?? { times: [], unknown: 0, count: 0 };
    group.count += 1;
    const time = parseInstant(row.priceAsOf);
    if (time === null) group.unknown += 1; else group.times.push(time);
    markets.set(market, group);
    const problem = priceTimeProblem(row, market, boundaryMs);
    if (problem) alignmentReasons.push(problem);
    if (time !== null && valuationMs !== null && time > valuationMs) {
      issue('price_after_valuation', 'valuation', 'review', `${row.name || row.ticker} 的報價時間遲於快照的估值時間，請核對資料來源。`, { accountSource: row.accountSource });
    }
  }
  // 匯率同樣只可用界線或之前的報價；港元項目不受影響。
  const fxAsOf = Object.fromEntries(Object.entries(snapshot.fxAsOf ?? {}).map(([currency, at]) => [normalizeCurrencyCode(currency), at]));
  for (const currency of new Set(rows.filter((entry) => entry.currency !== 'HKD' && entry.local !== ZERO).map((entry) => entry.currency))) {
    const problem = fxTimeProblem(fxAsOf[currency], boundaryMs);
    if (problem) alignmentReasons.push(problem);
  }
  // 匯率查詢失敗而用了內置固定匯率：不是市場匯率，港元金額只屬估算。
  if (snapshot.fxSource === 'default' && rows.some((entry) => entry.currency !== 'HKD' && entry.local !== ZERO)) {
    alignmentReasons.push('fx_not_market');
    issue('fx_not_market', 'fx', 'review', '拍攝時未能取得市場匯率，外幣資產以內置固定匯率換算，港元金額只屬估算。');
  }
  if (valuationMs !== null && hongKongDate(valuationMs) !== snapshot.date) {
    alignmentReasons.push('snapshot_date_conflict');
    issue('snapshot_date_conflict', 'period', 'blocking', `快照日期（${snapshot.date}）與實際估值時間（${toHongKongIso(valuationMs)}）不符。`);
  }

  return {
    balance: {
      snapshotId: snapshot.id,
      snapshotDate: snapshot.date,
      valuationAt: valuationMs === null ? null : toHongKongIso(valuationMs),
      boundaryAt: toHongKongIso(boundaryMs),
      offsetMinutes: valuationMs === null ? null : Math.round((valuationMs - boundaryMs) / MINUTE_MS),
      aligned: alignmentReasons.length === 0,
      alignmentReasons: [...new Set(alignmentReasons)],
      complete,
      positiveAssetsHKD: complete ? toText(assets) : null,
      borrowingHKD: complete ? toText(borrowing) : null,
      negativeCashHKD: complete ? toText(negativeCash) : null,
      otherNegativeHKD: complete ? toText(otherNegative) : null,
      liabilitiesHKD: complete ? toText(liabilityTotal) : null,
      netAssetsHKD: net === null ? null : toText(net),
      fxRates: Object.fromEntries(Object.entries(rates).map(([currency, rate]) => [currency, toText(rate)])),
      fxSource: hasSavedRates ? snapshot.fxSource ?? 'unknown' : 'not_saved',
      rawRowCount: rows.length,
      mergedRowCount: holdings.length,
      pricing: [...markets.entries()].map(([market, group]) => ({
        market,
        count: group.count,
        earliest: group.times.length ? toHongKongIso(Math.min(...group.times)) : null,
        latest: group.times.length ? toHongKongIso(Math.max(...group.times)) : null,
        unknownCount: group.unknown,
      })),
    },
    holdings,
    liabilities: negatives.map((entry) => ({
      kind: kindOf(entry),
      name: entry.row.name || entry.row.ticker,
      accountSource: entry.row.accountSource,
      currency: entry.currency,
      valueLocal: toText(entry.local),
      valueHKD: toText(entry.hkd),
    })),
    allocation,
    issues,
    net,
    valuationMs,
    rates,
    rows,
  };
}
