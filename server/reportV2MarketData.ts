import type { Firestore } from 'firebase-admin/firestore';
import { numeric, reportPortfolioRef } from './reportV2Shared.js';
import { toQuoteSymbol, verifiedPublicCode, type ListedAsset } from './publicListing.js';
import { BENCHMARK_KEYS, benchmarkSeriesProblem } from '../src/lib/reportV2/benchmarks.js';
import { TRACKING_DAYS } from '../src/lib/reportV2/decisions.js';
import { instrumentKey, isListedClass } from '../src/lib/reportV2/identity.js';
import { DAY_MS, hongKongDate, parseInstant, shiftDate } from '../src/lib/reportV2/period.js';
import { corporateActionBook, lastClosedSession, priceBook, sessionOnOrBefore } from '../src/lib/reportV2/prices.js';
import type { BenchmarkSeriesInput, CorporateActionCoverage, CorporateActionInput, PriceHistoryPoint, TradeInput } from '../src/types/reportV2Phase2';

/** 基準及到期價格的公開數據，預設關閉；只讀取免費來源。 */
export const isMarketDataEnabled = () => process.env.REPORT_V2_MARKET_DATA === 'true';

export interface MarketNeeds { openingMs: number; closingMs: number; anchorMs: number | null; flowInstants: number[]; trades: TradeInput[] }
export interface MarketData {
  benchmarkSeries?: BenchmarkSeriesInput[];
  priceHistory?: PriceHistoryPoint[];
  corporateActions?: CorporateActionInput[];
  corporateActionCoverage?: CorporateActionCoverage[];
}
export interface SecurityHistory { currency: string; closes: Array<{ date: string; close: number }>; dividends: Array<{ date: string; amount: number }>; splits: Array<{ date: string; ratio: number }>; from: string; through: string }

/** 可替換的數據來源。任何一項失敗只影響該項，不可用其他數據代替。 */
export interface MarketDataSource {
  name: string;
  /** 按優先次序列出同一基準的可用系列。 */
  benchmark(key: BenchmarkSeriesInput['key'], fromMs: number, toMs: number): Promise<BenchmarkSeriesInput[]>;
  /** 收市價為當日實際股數計；派息為當時每股金額。 */
  security(publicCode: string, fromDate: string, nowMs: number): Promise<SecurityHistory | null>;
}

const marketRef = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSettings').doc(`report-v2-market-${monthKey}`);

/** 讀取本月已保存的市場數據；同一份報告日後重算須用同一批數據。 */
export async function readMarketData(monthKey: string, db: Firestore): Promise<MarketData> {
  const data = (await marketRef(db, monthKey).get()).data();
  return (data?.data ?? {}) as MarketData;
}

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_SECURITIES = 40;
const CONCURRENCY = 5;
/** 超過此時限便不再開始新一批查詢；未取得者如實列為缺價，下次生成時再補。 */
const TOTAL_BUDGET_MS = 20_000;

async function get(url: string): Promise<string> {
  const response = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json,text/csv' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

interface YahooChart {
  meta: { symbol?: string; currency?: string; exchangeTimezoneName?: string };
  timestamp?: number[];
  events?: { dividends?: Record<string, { amount: number; date: number }>; splits?: Record<string, { numerator: number; denominator: number; date: number }> };
  indicators: { quote: Array<{ close?: Array<number | null>; open?: Array<number | null> }>; adjclose?: Array<{ adjclose?: Array<number | null> }> };
}
async function yahooChart(symbol: string, fromMs: number, toMs: number, interval: '1d' | '1h'): Promise<YahooChart> {
  const query = `period1=${Math.floor(fromMs / 1000)}&period2=${Math.floor(toMs / 1000)}&interval=${interval}&events=div,splits`;
  const payload = JSON.parse(await get(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`)) as { chart?: { result?: YahooChart[] } };
  const result = payload.chart?.result?.[0];
  if (!result || result.meta?.symbol !== symbol) throw new Error('來源沒有回傳所要求的代號');
  return result;
}
const localDate = (seconds: number, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(seconds * 1000);
const tidy = (value: number) => Number(value.toFixed(6));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** 收市價及派息按其後的拆股還原為當日實際數值。 */
export function toSecurityHistory(chart: YahooChart, fromDate: string, nowMs: number): SecurityHistory | null {
  const zone = chart.meta.exchangeTimezoneName;
  const currency = chart.meta.currency;
  // 來源沒有列明幣別或時區時不採用，亦不以持倉幣別代入。
  if (!zone || !currency) return null;
  const through = lastClosedSession(currency, nowMs);
  if (through === null) return null;
  const splits = Object.values(chart.events?.splits ?? {}).map((entry) => ({ date: localDate(entry.date, zone), ratio: entry.numerator / entry.denominator }));
  if (splits.some((entry) => !finite(entry.ratio))) return null;
  const factor = (date: string) => splits.filter((entry) => entry.date > date).reduce((value, entry) => value * entry.ratio, 1);
  const closes = (chart.timestamp ?? []).flatMap((seconds, index) => {
    const date = localDate(seconds, zone);
    const close = chart.indicators.quote[0]?.close?.[index];
    return finite(close) && date <= through ? [{ date, close: tidy(close * factor(date)) }] : [];
  });
  if (!closes.length) return null;
  const dividends = Object.values(chart.events?.dividends ?? {}).map((entry) => { const date = localDate(entry.date, zone); return { date, amount: entry.amount * factor(date) }; });
  if (dividends.some((entry) => !finite(entry.amount))) return null;
  return { currency, closes, dividends: dividends.map((entry) => ({ ...entry, amount: tidy(entry.amount) })), splits, from: fromDate, through };
}

const YAHOO = 'Yahoo Finance';
export const publicMarketDataSource: MarketDataSource = {
  name: '公開免費來源',
  async benchmark(key, fromMs, toMs) {
    const retrievedAt = new Date(toMs).toISOString();
    if (key === 'bitcoin') {
      const chart = await yahooChart('BTC-USD', fromMs, toMs, '1h');
      if (chart.meta.currency !== 'USD') return [];
      // 每小時開始時的成交價，時刻明確，不會用到估值之後的價格。
      const points = (chart.timestamp ?? []).flatMap((seconds, index) => {
        const open = chart.indicators.quote[0]?.open?.[index];
        return finite(open) ? [{ date: localDate(seconds, 'UTC'), at: new Date(seconds * 1000).toISOString(), value: tidy(open) }] : [];
      });
      return [{ key, kind: 'spot', symbol: 'BTC-USD', source: YAHOO, currency: 'USD', retrievedAt, points }];
    }
    const daily = async (symbol: string, adjusted: boolean) => {
      const chart = await yahooChart(symbol, fromMs, toMs, '1d');
      if (chart.meta.currency !== 'USD') return [];
      const values = adjusted ? chart.indicators.adjclose?.[0]?.adjclose : chart.indicators.quote[0]?.close;
      return (chart.timestamp ?? []).flatMap((seconds, index) => (finite(values?.[index]) ? [{ date: localDate(seconds, 'America/New_York'), value: tidy(values![index]!) }] : []));
    };
    const fred = async () => (await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=NASDAQXNDX&cosd=${hongKongDate(fromMs)}&coed=${hongKongDate(toMs)}`))
      .trim().split(/\r?\n/).slice(1).flatMap((line) => {
        const [date, value] = line.split(',');
        return /^\d{4}-\d{2}-\d{2}$/.test(date) && finite(Number(value)) ? [{ date, value: Number(value) }] : [];
      });
    const closed = lastClosedSession('USD', toMs)!;
    const [index, proxy] = await Promise.allSettled(key === 'sp500' ? [daily('^SP500TR', false), daily('VOO', true)] : [fred(), daily('QQQ', true)]);
    const pointsOf = (result: typeof index) => (result.status === 'fulfilled' ? result.value.filter((point) => point.date <= closed) : []);
    return [
      { key, kind: 'total_return_index' as const, symbol: key === 'sp500' ? '^SP500TR' : 'NASDAQXNDX', source: key === 'sp500' ? YAHOO : 'FRED', currency: 'USD', retrievedAt, points: pointsOf(index) },
      { key, kind: 'adjusted_fund_proxy' as const, symbol: key === 'sp500' ? 'VOO' : 'QQQ', source: YAHOO, currency: 'USD', adjustedFor: ['dividend' as const, 'split' as const], retrievedAt, points: pointsOf(proxy) },
    ].filter((series) => series.points.length > 0);
  },
  async security(publicCode, fromDate, nowMs) {
    return toSecurityHistory(await yahooChart(publicCode, Date.parse(`${fromDate}T00:00:00Z`), nowMs, '1d'), fromDate, nowMs);
  },
};

/** 只保留計算所需的時點，令每份報告的數據版本精簡而可重現。 */
function keepNeeded(series: BenchmarkSeriesInput, instants: number[]): { series: BenchmarkSeriesInput; complete: boolean } {
  const chosen = instants.map((at) => (series.kind === 'spot'
    ? series.points.filter((point) => { const time = parseInstant(point.at); return time !== null && time <= at && at - time <= DAY_MS; }).at(-1)
    : series.points.find((point) => point.date === lastClosedSession('USD', at))));
  const points = [...new Set(chosen.filter((point) => point !== undefined))].sort((left, right) => (left.at ?? left.date).localeCompare(right.at ?? right.date));
  return { series: { ...series, points }, complete: chosen.every((point) => point !== undefined) };
}

interface SecurityNeed { instrument: Pick<TradeInput, 'ticker' | 'assetType' | 'currency'>; from: string; dates: string[] }
function securityNeeds({ trades, closingMs }: MarketNeeds): Map<string, SecurityNeed> {
  const needs = new Map<string, SecurityNeed>();
  for (const trade of trades) {
    if (!isListedClass(trade.assetType) || !trade.date) continue;
    const closed = lastClosedSession(trade.currency, closingMs);
    if (closed === null || trade.date > closed) continue;
    const { ticker, assetType, currency } = trade;
    const need = needs.get(instrumentKey(trade)) ?? { instrument: { ticker, assetType, currency }, from: trade.date, dates: [closed] };
    if (trade.date < need.from) need.from = trade.date;
    need.dates.push(...TRACKING_DAYS.map((days) => sessionOnOrBefore(currency, shiftDate(trade.date!, days))).filter((date) => date <= closed));
    needs.set(instrumentKey(trade), need);
  }
  for (const need of needs.values()) need.dates = [...new Set(need.dates)].sort();
  return needs;
}

/**
 * 補足本月所需的公開市場數據並另存版本。已齊備的數據不會重新下載或覆蓋，令相同報告可以重現；
 * 回傳 true 代表已保存的數據可能有改變，必須重新讀取。
 * 只會送出基準代號及伺服器已核實的公開證券代號，不包括數量、金額、帳戶或日期以外的資料。
 */
export async function refreshMarketData(
  monthKey: string, needs: MarketNeeds, listings: () => Promise<ListedAsset[]>, dependencies: { db: Firestore; now: () => number; source?: MarketDataSource },
): Promise<boolean> {
  const { db, now } = dependencies;
  const source = dependencies.source ?? publicMarketDataSource;
  const startedAt = Date.now();
  const ref = marketRef(db, monthKey);
  const document = (await ref.get()).data();
  const saved = (document?.data ?? {}) as MarketData;
  const instants = [...new Set([needs.openingMs, needs.closingMs, ...(needs.anchorMs === null ? [] : [needs.anchorMs]), ...needs.flowInstants])].sort((left, right) => left - right);
  let changed = false;
  const attempt = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
    try { return await run(); }
    catch (error) { console.warn('[reportV2MarketData] 未能取得數據', { item: label, error: error instanceof Error ? error.name : 'unknown_error' }); return null; }
  };

  const benchmarkSeries = (await Promise.all(BENCHMARK_KEYS.map(async (key) => {
    const existing = (saved.benchmarkSeries ?? []).filter((series) => series.key === key);
    if (existing.some((series) => keepNeeded(series, instants).complete)) return existing;
    // 向前多取十日，以跨越連續假期。
    const found = await attempt(key, () => source.benchmark(key, instants[0] - 10 * DAY_MS, now()));
    const usable = (found ?? []).filter((series) => series.key === key && benchmarkSeriesProblem(series) === null).map((series) => keepNeeded(series, instants)).filter((entry) => entry.complete);
    // 首個齊備的來源已足夠；不齊備者不保存，免得日後混合兩次下載的數值。
    if (!usable.length) return existing;
    changed = true;
    return [usable[0].series];
  }))).flat();

  const data: Required<Omit<MarketData, 'benchmarkSeries'>> = {
    priceHistory: [...(saved.priceHistory ?? [])], corporateActions: [...(saved.corporateActions ?? [])], corporateActionCoverage: [...(saved.corporateActionCoverage ?? [])],
  };
  const missing = [...securityNeeds(needs).entries()].filter(([, need]) => {
    const priceOf = priceBook(data.priceHistory);
    const covered = corporateActionBook([], data.corporateActionCoverage).covered(need.instrument, need.from, need.dates.at(-1)!);
    return !covered || need.dates.some((date) => !priceOf(need.instrument, date).ok);
  }).slice(0, MAX_SECURITIES);
  if (missing.length) {
    const evidence = await listings();
    for (let index = 0; index < missing.length && Date.now() - startedAt < TOTAL_BUDGET_MS; index += CONCURRENCY) {
      await Promise.all(missing.slice(index, index + CONCURRENCY).map(async ([key, need]) => {
        const listed = evidence.find((asset) => instrumentKey({ ticker: asset.symbol ?? '', assetType: asset.assetType, currency: asset.currency ?? '' }) === key && verifiedPublicCode(asset) !== null);
        const code = listed && verifiedPublicCode(listed);
        if (!code || code !== toQuoteSymbol(need.instrument)) return;
        const from = shiftDate(need.from, -10);
        const history = await attempt('security', () => source.security(code, from, now()));
        if (!history || history.currency !== need.instrument.currency || history.from > need.from || history.through < need.dates.at(-1)!) return;
        const name = `${source.name}：${code}`;
        const points = history.closes.map((entry) => ({ ...need.instrument, date: entry.date, price: entry.close, source: name }));
        const priceOf = priceBook(points);
        const used = new Set(need.dates.flatMap((date) => { const quote = priceOf(need.instrument, date); return quote.ok ? [quote.date] : []; }));
        const other = <T extends { ticker: string; assetType: string; currency: string }>(entries: T[]) => entries.filter((entry) => instrumentKey(entry) !== key);
        data.priceHistory = [...other(data.priceHistory), ...points.filter((point) => used.has(point.date))];
        data.corporateActions = [...other(data.corporateActions),
          ...history.dividends.map((entry) => ({ ...need.instrument, id: `${code}|dividend|${entry.date}`, kind: 'cash_dividend' as const, exDate: entry.date, amountPerShare: entry.amount, source: name })),
          ...history.splits.map((entry) => ({ ...need.instrument, id: `${code}|split|${entry.date}`, kind: 'split' as const, exDate: entry.date, ratio: entry.ratio, source: name }))];
        data.corporateActionCoverage = [...other(data.corporateActionCoverage), { ...need.instrument, from, through: history.through, source: name }];
        changed = true;
      }));
    }
  }
  if (!changed) return false;
  const byKey = <T extends object>(entries: T[]) => entries.map((entry) => [JSON.stringify(entry), entry] as const).sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry);
  const version = (numeric(document?.version) ?? 0) + 1;
  const next = {
    version, updatedAt: new Date(now()).toISOString(),
    data: { benchmarkSeries, priceHistory: byKey(data.priceHistory), corporateActions: byKey(data.corporateActions), corporateActionCoverage: byKey(data.corporateActionCoverage) },
  };
  await db.runTransaction(async (transaction) => {
    // 另一個工作已搶先保存：放棄本次下載，改用已保存的版本。
    if ((numeric((await transaction.get(ref)).data()?.version) ?? 0) !== version - 1) return;
    transaction.set(ref, next);
    transaction.create(ref.collection('history').doc(`v${String(version).padStart(5, '0')}`), next);
  });
  return true;
}
