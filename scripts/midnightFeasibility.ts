/**
 * 零時歷史價格的唯讀可行性測試。
 * 只查詢下列自行選取的代表性公開代號，不讀取資料庫、環境憑證或任何持倉，亦不寫入任何服務。
 * 執行：NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/midnightFeasibility.ts [輸出檔案]
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { localClock } from '../src/lib/portfolio/tradeExecution.js';
import { selectContinuousPrice, selectListedPrice, type MarketSession, type MidnightPrice, type PriceSeries } from '../src/lib/reportV2/midnight.js';
import { hongKongMidnight, parseInstant, toHongKongIso } from '../src/lib/reportV2/period.js';

const HOST = 'https://query2.finance.yahoo.com/v8/finance/chart/';
const DAY = 86_400_000;
const LISTED = [
  { code: 'AAPL', type: '美股', index: '^GSPC' }, { code: 'KO', type: '美股', index: '^GSPC' }, { code: 'VOO', type: '美國基金', index: '^GSPC' }, { code: 'BRK-B', type: '美股', index: '^GSPC' },
  { code: '0700.HK', type: '港股', index: '^HSI' }, { code: '0005.HK', type: '港股', index: '^HSI' }, { code: '2800.HK', type: '香港基金', index: '^HSI' },
  { code: '7203.T', type: '日股', index: '^N225' }, { code: '1306.T', type: '日本基金', index: '^N225' },
];
const CONTINUOUS = [{ code: 'USDHKD=X', type: '匯率' }, { code: 'USDJPY=X', type: '匯率' }, { code: 'BTC-USD', type: '加密貨幣' }, { code: 'ETH-USD', type: '加密貨幣' }];
const CUTOFFS = [
  { date: '2026-12-01', note: '平日，美股正在交易' },
  { date: '2026-12-25', note: '聖誕前夕，香港及美國半日市' },
  { date: '2026-11-01', note: '週末，全部上市市場及外匯休市' },
  { date: '2026-11-27', note: '美國感恩節假期' },
  { date: '2026-09-01', note: '夏令時間，超過六十日' },
];

interface Chart { currency: string; zone: string; rows: Array<{ at: number; close: number | null; volume: number | null }>; sessions: MarketSession[]; splits: number[]; latest: { price: number; at: number } | null }
const cache = new Map<string, Promise<Chart | { error: string }>>();
let requests = 0;
/** 同時最多四個查詢，避免對來源造成負擔。 */
let active = 0;
const waiting: Array<() => void> = [];
async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (active >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  active += 1;
  try { return await run(); } finally { active -= 1; waiting.shift()?.(); }
}

/** 來源以單精度數字傳回價格，七位有效數字以外屬誤差。 */
const clean = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toPrecision(7)) : null);

function chart(code: string, interval: string, fromMs: number, toMs: number) {
  const key = [code, interval, fromMs, toMs].join('|');
  if (!cache.has(key)) cache.set(key, limited(async () => {
    requests += 1;
    const query = new URLSearchParams({ interval, period1: String(fromMs / 1000), period2: String(toMs / 1000), includePrePost: 'false', events: 'split' });
    const response = await fetch(`${HOST}${encodeURIComponent(code)}?${query}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const body = await response.json().catch(() => null) as any;
    const result = body?.chart?.result?.[0];
    if (!response.ok || !result) return { error: `${response.status} ${String(body?.chart?.error?.description ?? '沒有資料').slice(0, 160)}` };
    const zone = result.meta.exchangeTimezoneName as string;
    const quote = result.indicators.quote[0] ?? {};
    return {
      currency: result.meta.currency, zone,
      rows: (result.timestamp ?? []).map((at: number, index: number) => ({ at: at * 1000, close: clean(quote.close?.[index]), volume: quote.volume?.[index] ?? null })),
      sessions: (Array.isArray(result.meta.tradingPeriods) ? result.meta.tradingPeriods.flat() : []).map((period: { start: number; end: number }) => (
        { date: localClock(period.start * 1000, zone).slice(0, 10), openAt: period.start * 1000, closeAt: period.end * 1000 })),
      latest: clean(result.meta.regularMarketPrice) === null ? null : { price: clean(result.meta.regularMarketPrice)!, at: result.meta.regularMarketTime * 1000 },
      splits: Object.values(result.events?.splits ?? {}).map((entry) => (entry as { date: number }).date * 1000),
    };
  }));
  return cache.get(key)!;
}

const minutes: Record<string, number> = { '1m': 1, '5m': 5, '60m': 60 };
interface Outcome { cutoff: string; note: string; code: string; type: string; interval: string; result: MidnightPrice; failures: string[]; laterPrice: number | null; crossCheck: number | null }

async function series(code: string, interval: string, cutoff: number): Promise<PriceSeries | { error: string }> {
  const bars = await chart(code, interval, cutoff - (interval === '1m' ? DAY : 3 * DAY), cutoff + DAY / 4);
  if ('error' in bars) return bars;
  const daily = await chart(code, '1d', cutoff - 12 * DAY, cutoff + 2 * DAY);
  if ('error' in daily) return daily;
  return {
    // 來源的最近報價沒有列明是哪一日的正式收市價，因此不填 officialCloseDate，只會另列參考。
    source: `Yahoo Finance ${interval}`, currency: bars.currency, splitTimes: daily.splits, latestQuote: daily.latest,
    bars: bars.rows.map(({ at, close, volume }) => ({ startAt: at, endAt: at + minutes[interval] * 60_000, close, volume })),
    closes: daily.rows.map(({ at, close }) => ({ date: localClock(at, daily.zone).slice(0, 10), close })),
  };
}

const outcomes: Outcome[] = (await Promise.all(CUTOFFS.flatMap(({ date, note }) => {
  const cutoff = hongKongMidnight(date)!;
  return [...LISTED, ...CONTINUOUS].map(async (item): Promise<Outcome> => {
    const failures: string[] = [];
    let chosen: { interval: string; result: MidnightPrice; data: PriceSeries } | null = null;
    let rejected: MidnightPrice | null = null;
    for (const interval of ['1m', '5m', '60m']) {
      const data = await series(item.code, interval, cutoff);
      if ('error' in data) { failures.push(`${interval}：${data.error}`); continue; }
      let result: MidnightPrice;
      if ('index' in item) {
        // 交易日由大市指數證實，不由個別證券自行推斷；週末前後須向前多取數日。
        const index = await chart(item.index as string, interval === '1m' ? '5m' : interval, cutoff - 6 * DAY, cutoff + DAY / 4);
        if ('error' in index) { failures.push(`${interval}：大市指數 ${index.error}`); continue; }
        result = selectListedPrice(data, index.sessions, cutoff);
      } else result = selectContinuousPrice(data, cutoff);
      if (result.ok === false) {
        rejected = result;
        failures.push(`${interval}：${result.reason}${result.estimate ? `（參考報價 ${result.estimate.price}，${result.estimate.quotedAt}，沒有採用）` : ''}`);
        continue;
      }
      chosen = { interval, result, data };
      break;
    }
    const result: MidnightPrice = chosen?.result ?? rejected ?? { ok: false, reason: 'no_price_before_cutoff' };
    let crossCheck: number | null = null;
    if (result.ok) {
      // 自動核對：採用的價格及其涵蓋區間均不得遲於截止時間。
      assert.ok(parseInstant(result.priceAsOf)! <= cutoff && parseInstant(result.evidence.coversUntil)! <= cutoff, `${item.code} 使用了截止後價格`);
      // 以另一種時間間隔重取一次，核對兩者是否相符。
      if (chosen!.interval === '1m') {
        const other = await series(item.code, '5m', cutoff);
        if (!('error' in other)) {
          const bars = other.bars.filter((bar) => bar.endAt <= cutoff && bar.close !== null);
          crossCheck = result.evidence.basis === 'last_trade' ? Number(bars.at(-1)?.close ?? NaN) || null : null;
        }
      }
    }
    // 來源會在歷史查詢結果末端附上現時最新價，因此必須限定在截止後六小時內。
    const later = chosen?.data.bars.filter((bar) => bar.startAt >= cutoff && bar.startAt < cutoff + DAY / 4 && bar.close !== null).at(-1)?.close;
    return { cutoff: date, note, code: item.code, type: item.type, interval: chosen?.interval ?? '沒有', result, failures, laterPrice: later === undefined ? null : Number(later), crossCheck };
  });
}))).sort((left, right) => CUTOFFS.findIndex((entry) => entry.date === left.cutoff) - CUTOFFS.findIndex((entry) => entry.date === right.cutoff));

for (const row of outcomes) {
  console.log([row.cutoff, row.code, row.interval,
    row.result.ok ? `${row.result.price} ${row.result.currency}` : `留空（${row.result.reason}）`,
    row.result.ok ? `${row.result.evidence.basis} ${row.result.priceAsOf} 至 ${row.result.evidence.coversUntil}` : '',
    row.laterPrice === null ? '' : `六時前最後一條價格線 ${row.laterPrice}`, row.crossCheck === null ? '' : `五分鐘線 ${row.crossCheck}`, row.failures.map((text) => text.replace(/data not available[\s\S]*within the last (\d+) days\.?/, '只提供最近 $1 日')).join('；')].filter(Boolean).join(' | '));
}
console.log(`完成：${outcomes.length} 項，成功 ${outcomes.filter((row) => row.result.ok).length} 項，查詢 ${requests} 次，時間 ${toHongKongIso(Date.now())}`);
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify({ testedAt: toHongKongIso(Date.now()), requests, outcomes }, null, 1)}\n`);
