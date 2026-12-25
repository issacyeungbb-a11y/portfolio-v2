/**
 * 公開市場數據來源的唯讀檢查。只查詢下列自行選取的代表性公開代號，不讀取任何持倉或資料庫。
 * 執行：NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/reportV2MarketDataCheck.ts
 */
import { benchmarkSeriesProblem } from '../src/lib/reportV2/benchmarks.js';
import { DAY_MS } from '../src/lib/reportV2/period.js';
import { publicMarketDataSource } from '../server/reportV2MarketData.js';

const now = Date.now();
const from = now - 60 * DAY_MS;
for (const key of ['sp500', 'nasdaq100', 'bitcoin'] as const) {
  try {
    for (const series of await publicMarketDataSource.benchmark(key, from, now)) {
      const last = series.points.at(-1)!;
      console.log(`${key}｜${series.kind}｜${series.source} ${series.symbol}｜${series.points.length} 點｜${series.points[0].date} 至 ${last.at ?? last.date}｜最後 ${last.value}｜${benchmarkSeriesProblem(series) ?? '可用'}`);
    }
  } catch (error) { console.log(`${key}｜失敗：${String(error)}`); }
}
// 涵蓋近期及較早拆股、派息、港股、日股及基金。
for (const [code, date] of [['AAPL', '2020-08-01'], ['NVDA', '2024-05-20'], ['0700.HK', '2026-04-01'], ['2800.HK', '2026-04-01'], ['7203.T', '2021-09-01'], ['VOO', '2026-04-01']]) {
  try {
    const history = await publicMarketDataSource.security(code, date, now);
    if (!history) { console.log(`${code}｜來源資料不足，不採用`); continue; }
    const first = history.closes[0];
    console.log(`${code}｜${history.currency}｜${first.date} 收市 ${first.close}｜${history.closes.length} 日｜至 ${history.through}｜派息 ${history.dividends.length} 次（首次 ${history.dividends[0]?.date ?? '無'} ${history.dividends[0]?.amount ?? ''}）｜拆股 ${history.splits.map((entry) => `${entry.date} ${entry.ratio}`).join('、') || '無'}`);
  } catch (error) { console.log(`${code}｜失敗：${String(error)}`); }
}
console.log(`查詢時間：${new Date(now).toISOString()}`);
