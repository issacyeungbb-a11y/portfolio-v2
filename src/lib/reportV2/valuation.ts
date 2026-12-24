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
/** 全天候資產的報價時間須與界線相差一小時內。 */
const CONTINUOUS_PRICE_TOLERANCE_MS = 60 * MINUTE_MS;
/** 長假期內仍視為最後有效收市價的上限。 */
const LAST_CLOSE_MAX_AGE_MS = 12 * DAY_MS;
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

function marketOf(row: SnapshotHoldingInput, currency: string) {
  if (row.assetType === 'crypto') return '全天候資產';
  return marketLabels[currency] ?? `${currency} 市場`;
}

function isBorrowing(row: SnapshotHoldingInput) {
  return row.isLiability === true || row.assetId === 'crypto_liabilities' || row.ticker === 'CRYPTO-DEBT';
}

interface ValuedRow {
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
    const stored = parseDecimal(row.marketValueHKD);
    const name = row.name || row.ticker || '未命名資產';
    const invalidPrice = price === null || (price < ZERO && row.assetType !== 'cash' && !isBorrowing(row));
    if (quantity === null || invalidPrice) {
      issue('price_missing', 'valuation', 'blocking', `${name} 缺少有效數量或價格，未能估值。`, { accountSource: row.accountSource });
      rows.push({ row, currency, quantity: quantity ?? ZERO, price: null, local: ZERO, hkd: null });
      continue;
    }
    if (price === ZERO && quantity !== ZERO) {
      issue('price_zero', 'valuation', 'review', `${name} 的保存價格為零，請確認並非缺價。`, { accountSource: row.accountSource });
    }
    const local = multiply(quantity, price!);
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

  // 正值與負值分開合併，避免負現金抵銷正值資產而令分佈圖分母失真。
  const groups = new Map<string, ValuedRow[]>();
  for (const entry of rows.filter((item) => item.hkd === null || item.hkd >= ZERO)) {
    const key = [entry.row.assetType, (entry.row.ticker || entry.row.name).trim().toUpperCase(), entry.currency].join('|');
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
      assetType: entries[0].row.assetType,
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
  for (const entry of positives) typeTotals.set(entry.row.assetType, (typeTotals.get(entry.row.assetType) ?? ZERO) + entry.hkd);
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
  }
  for (const [market, group] of markets) {
    if (group.unknown > 0) alignmentReasons.push('price_time_unknown');
    const invalid = group.times.some((time) => market === '全天候資產'
      ? Math.abs(time - boundaryMs) > CONTINUOUS_PRICE_TOLERANCE_MS
      : time > boundaryMs + ALIGNMENT_TOLERANCE_MS || time < boundaryMs - LAST_CLOSE_MAX_AGE_MS);
    if (invalid) alignmentReasons.push('price_time_off_boundary');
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
  };
}
