import { numeric, reportPortfolioRef } from "./reportV2Shared.js";
import { toQuoteSymbol, verifiedPublicCode } from "./publicListing.js";
import { BENCHMARK_KEYS, benchmarkSeriesProblem } from "../src/lib/reportV2/benchmarks.js";
import { TRACKING_DAYS } from "../src/lib/reportV2/decisions.js";
import { instrumentKey, isListedClass } from "../src/lib/reportV2/identity.js";
import { DAY_MS, hongKongDate, parseInstant, shiftDate } from "../src/lib/reportV2/period.js";
import { corporateActionBook, lastClosedSession, priceBook, sessionOnOrBefore } from "../src/lib/reportV2/prices.js";
const isMarketDataEnabled = () => process.env.REPORT_V2_MARKET_DATA === "true";
const marketRef = (db, monthKey) => reportPortfolioRef(db).collection("analysisSettings").doc(`report-v2-market-${monthKey}`);
async function readMarketData(monthKey, db) {
  const data = (await marketRef(db, monthKey).get()).data();
  return data?.data ?? {};
}
const REQUEST_TIMEOUT_MS = 8e3;
const MAX_SECURITIES = 40;
const CONCURRENCY = 5;
const TOTAL_BUDGET_MS = 2e4;
async function get(url) {
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json,text/csv" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}
async function yahooChart(symbol, fromMs, toMs, interval) {
  const query = `period1=${Math.floor(fromMs / 1e3)}&period2=${Math.floor(toMs / 1e3)}&interval=${interval}&events=div,splits`;
  const payload = JSON.parse(await get(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`));
  const result = payload.chart?.result?.[0];
  if (!result || result.meta?.symbol !== symbol) throw new Error("\u4F86\u6E90\u6C92\u6709\u56DE\u50B3\u6240\u8981\u6C42\u7684\u4EE3\u865F");
  return result;
}
const localDate = (seconds, timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(seconds * 1e3);
const tidy = (value) => Number(value.toFixed(6));
const finite = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
function toSecurityHistory(chart, fromDate, nowMs) {
  const zone = chart.meta.exchangeTimezoneName;
  const currency = chart.meta.currency;
  if (!zone || !currency) return null;
  const through = lastClosedSession(currency, nowMs);
  if (through === null) return null;
  const splits = Object.values(chart.events?.splits ?? {}).map((entry) => ({ date: localDate(entry.date, zone), ratio: entry.numerator / entry.denominator }));
  if (splits.some((entry) => !finite(entry.ratio))) return null;
  const factor = (date) => splits.filter((entry) => entry.date > date).reduce((value, entry) => value * entry.ratio, 1);
  const closes = (chart.timestamp ?? []).flatMap((seconds, index) => {
    const date = localDate(seconds, zone);
    const close = chart.indicators.quote[0]?.close?.[index];
    return finite(close) && date <= through ? [{ date, close: tidy(close * factor(date)) }] : [];
  });
  if (!closes.length) return null;
  const dividends = Object.values(chart.events?.dividends ?? {}).map((entry) => {
    const date = localDate(entry.date, zone);
    return { date, amount: entry.amount * factor(date) };
  });
  if (dividends.some((entry) => !finite(entry.amount))) return null;
  return { currency, closes, dividends: dividends.map((entry) => ({ ...entry, amount: tidy(entry.amount) })), splits, from: fromDate, through };
}
const YAHOO = "Yahoo Finance";
const publicMarketDataSource = {
  name: "\u516C\u958B\u514D\u8CBB\u4F86\u6E90",
  async benchmark(key, fromMs, toMs) {
    const retrievedAt = new Date(toMs).toISOString();
    if (key === "bitcoin") {
      const chart = await yahooChart("BTC-USD", fromMs, toMs, "1h");
      if (chart.meta.currency !== "USD") return [];
      const points = (chart.timestamp ?? []).flatMap((seconds, index2) => {
        const open = chart.indicators.quote[0]?.open?.[index2];
        return finite(open) ? [{ date: localDate(seconds, "UTC"), at: new Date(seconds * 1e3).toISOString(), value: tidy(open) }] : [];
      });
      return [{ key, kind: "spot", symbol: "BTC-USD", source: YAHOO, currency: "USD", retrievedAt, points }];
    }
    const daily = async (symbol, adjusted) => {
      const chart = await yahooChart(symbol, fromMs, toMs, "1d");
      if (chart.meta.currency !== "USD") return [];
      const values = adjusted ? chart.indicators.adjclose?.[0]?.adjclose : chart.indicators.quote[0]?.close;
      return (chart.timestamp ?? []).flatMap((seconds, index2) => finite(values?.[index2]) ? [{ date: localDate(seconds, "America/New_York"), value: tidy(values[index2]) }] : []);
    };
    const fred = async () => (await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=NASDAQXNDX&cosd=${hongKongDate(fromMs)}&coed=${hongKongDate(toMs)}`)).trim().split(/\r?\n/).slice(1).flatMap((line) => {
      const [date, value] = line.split(",");
      return /^\d{4}-\d{2}-\d{2}$/.test(date) && finite(Number(value)) ? [{ date, value: Number(value) }] : [];
    });
    const closed = lastClosedSession("USD", toMs);
    const [index, proxy] = await Promise.allSettled(key === "sp500" ? [daily("^SP500TR", false), daily("VOO", true)] : [fred(), daily("QQQ", true)]);
    const pointsOf = (result) => result.status === "fulfilled" ? result.value.filter((point) => point.date <= closed) : [];
    return [
      { key, kind: "total_return_index", symbol: key === "sp500" ? "^SP500TR" : "NASDAQXNDX", source: key === "sp500" ? YAHOO : "FRED", currency: "USD", retrievedAt, points: pointsOf(index) },
      { key, kind: "adjusted_fund_proxy", symbol: key === "sp500" ? "VOO" : "QQQ", source: YAHOO, currency: "USD", adjustedFor: ["dividend", "split"], retrievedAt, points: pointsOf(proxy) }
    ].filter((series) => series.points.length > 0);
  },
  async security(publicCode, fromDate, nowMs) {
    return toSecurityHistory(await yahooChart(publicCode, Date.parse(`${fromDate}T00:00:00Z`), nowMs, "1d"), fromDate, nowMs);
  }
};
function keepNeeded(series, instants) {
  const chosen = instants.map((at) => series.kind === "spot" ? series.points.filter((point) => {
    const time = parseInstant(point.at);
    return time !== null && time <= at && at - time <= DAY_MS;
  }).at(-1) : series.points.find((point) => point.date === lastClosedSession("USD", at)));
  const points = [...new Set(chosen.filter((point) => point !== void 0))].sort((left, right) => (left.at ?? left.date).localeCompare(right.at ?? right.date));
  return { series: { ...series, points }, complete: chosen.every((point) => point !== void 0) };
}
function securityNeeds({ trades, closingMs }) {
  const needs = /* @__PURE__ */ new Map();
  for (const trade of trades) {
    if (!isListedClass(trade.assetType) || !trade.date) continue;
    const closed = lastClosedSession(trade.currency, closingMs);
    if (closed === null || trade.date > closed) continue;
    const { ticker, assetType, currency } = trade;
    const need = needs.get(instrumentKey(trade)) ?? { instrument: { ticker, assetType, currency }, from: trade.date, dates: [closed] };
    if (trade.date < need.from) need.from = trade.date;
    need.dates.push(...TRACKING_DAYS.map((days) => sessionOnOrBefore(currency, shiftDate(trade.date, days))).filter((date) => date <= closed));
    needs.set(instrumentKey(trade), need);
  }
  for (const need of needs.values()) need.dates = [...new Set(need.dates)].sort();
  return needs;
}
async function refreshMarketData(monthKey, needs, listings, dependencies) {
  const { db, now } = dependencies;
  const source = dependencies.source ?? publicMarketDataSource;
  const startedAt = Date.now();
  const ref = marketRef(db, monthKey);
  const document = (await ref.get()).data();
  const saved = document?.data ?? {};
  const instants = [.../* @__PURE__ */ new Set([needs.openingMs, needs.closingMs, ...needs.anchorMs === null ? [] : [needs.anchorMs], ...needs.flowInstants])].sort((left, right) => left - right);
  let changed = false;
  const attempt = async (label, run) => {
    try {
      return await run();
    } catch (error) {
      console.warn("[reportV2MarketData] \u672A\u80FD\u53D6\u5F97\u6578\u64DA", { item: label, error: error instanceof Error ? error.name : "unknown_error" });
      return null;
    }
  };
  const benchmarkSeries = (await Promise.all(BENCHMARK_KEYS.map(async (key) => {
    const existing = (saved.benchmarkSeries ?? []).filter((series) => series.key === key);
    if (existing.some((series) => keepNeeded(series, instants).complete)) return existing;
    const found = await attempt(key, () => source.benchmark(key, instants[0] - 10 * DAY_MS, now()));
    const usable = (found ?? []).filter((series) => series.key === key && benchmarkSeriesProblem(series) === null).map((series) => keepNeeded(series, instants)).filter((entry) => entry.complete);
    if (!usable.length) return existing;
    changed = true;
    return [usable[0].series];
  }))).flat();
  const data = {
    priceHistory: [...saved.priceHistory ?? []],
    corporateActions: [...saved.corporateActions ?? []],
    corporateActionCoverage: [...saved.corporateActionCoverage ?? []]
  };
  const missing = [...securityNeeds(needs).entries()].filter(([, need]) => {
    const priceOf = priceBook(data.priceHistory);
    const covered = corporateActionBook([], data.corporateActionCoverage).covered(need.instrument, need.from, need.dates.at(-1));
    return !covered || need.dates.some((date) => !priceOf(need.instrument, date).ok);
  }).slice(0, MAX_SECURITIES);
  if (missing.length) {
    const evidence = await listings();
    for (let index = 0; index < missing.length && Date.now() - startedAt < TOTAL_BUDGET_MS; index += CONCURRENCY) {
      await Promise.all(missing.slice(index, index + CONCURRENCY).map(async ([key, need]) => {
        const listed = evidence.find((asset) => instrumentKey({ ticker: asset.symbol ?? "", assetType: asset.assetType, currency: asset.currency ?? "" }) === key && verifiedPublicCode(asset) !== null);
        const code = listed && verifiedPublicCode(listed);
        if (!code || code !== toQuoteSymbol(need.instrument)) return;
        const from = shiftDate(need.from, -10);
        const history = await attempt("security", () => source.security(code, from, now()));
        if (!history || history.currency !== need.instrument.currency || history.from > need.from || history.through < need.dates.at(-1)) return;
        const name = `${source.name}\uFF1A${code}`;
        const points = history.closes.map((entry) => ({ ...need.instrument, date: entry.date, price: entry.close, source: name }));
        const priceOf = priceBook(points);
        const used = new Set(need.dates.flatMap((date) => {
          const quote = priceOf(need.instrument, date);
          return quote.ok ? [quote.date] : [];
        }));
        const other = (entries) => entries.filter((entry) => instrumentKey(entry) !== key);
        data.priceHistory = [...other(data.priceHistory), ...points.filter((point) => used.has(point.date))];
        data.corporateActions = [
          ...other(data.corporateActions),
          ...history.dividends.map((entry) => ({ ...need.instrument, id: `${code}|dividend|${entry.date}`, kind: "cash_dividend", exDate: entry.date, amountPerShare: entry.amount, source: name })),
          ...history.splits.map((entry) => ({ ...need.instrument, id: `${code}|split|${entry.date}`, kind: "split", exDate: entry.date, ratio: entry.ratio, source: name }))
        ];
        data.corporateActionCoverage = [...other(data.corporateActionCoverage), { ...need.instrument, from, through: history.through, source: name }];
        changed = true;
      }));
    }
  }
  if (!changed) return false;
  const byKey = (entries) => entries.map((entry) => [JSON.stringify(entry), entry]).sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry);
  const version = (numeric(document?.version) ?? 0) + 1;
  const next = {
    version,
    updatedAt: new Date(now()).toISOString(),
    data: { benchmarkSeries, priceHistory: byKey(data.priceHistory), corporateActions: byKey(data.corporateActions), corporateActionCoverage: byKey(data.corporateActionCoverage) }
  };
  await db.runTransaction(async (transaction) => {
    if ((numeric((await transaction.get(ref)).data()?.version) ?? 0) !== version - 1) return;
    transaction.set(ref, next);
    transaction.create(ref.collection("history").doc(`v${String(version).padStart(5, "0")}`), next);
  });
  return true;
}
export {
  isMarketDataEnabled,
  publicMarketDataSource,
  readMarketData,
  refreshMarketData,
  toSecurityHistory
};
