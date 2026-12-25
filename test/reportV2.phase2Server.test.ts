/** 第二階段伺服器接入：讀取成交、公開市場數據、政策及換倉設定。全部使用模擬資料及記憶體資料庫。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { changeReportSettings, getMonthlyFlowReviewView, getReportSettingsView, loadMonthlyFactsInput, updateMonthlyReview } from '../server/monthlyReportV2.js';
import { buildMonthlyQuestionV2, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import { toSecurityHistory } from '../server/reportV2MarketData.js';
import type { MarketDataSource } from '../server/reportV2MarketData.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { SETTLEMENT_CURRENCY } from '../src/lib/portfolio/tradeSettlement.js';

type Row = Record<string, any>;
const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-02T02:00:00Z');
const holding = (symbol: string, quantity: number, currentPrice: number, extra: Row = {}) =>
  ({ assetId: symbol, symbol, name: `示範${symbol}`, assetType: 'stock', accountSource: 'Futu', currency: 'HKD', quantity, currentPrice, averageCost: 1, ...extra });
const usd = (amount: number, accountSource = 'Futu') => holding('USD', 1, amount, { assetId: `cash-${accountSource}`, assetType: 'cash', accountSource, currency: SETTLEMENT_CURRENCY });
const daily = (date: string, holdings: Row[] = [], rate = 7.8) => ({ date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: rate, JPY: 0.052 }, holdings });
const trade = (symbol: string, transactionType: string, quantity: number, price: number, date: string, extra: Row = {}) => ({
  assetId: symbol, assetName: `示範${symbol}`, symbol, assetType: 'stock', accountSource: 'Futu', transactionType, quantity, price, fees: 0, currency: 'HKD', date,
  recordType: 'trade', createdAt: `${date}T18:00:00+08:00`, ...extra,
});
const listed = (symbol: string) => ({ symbol, assetType: 'stock', currency: 'HKD', priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${symbol}` });

/** 期初 100 股每股 50 元及一萬美元；月中買入 78 股，另一持股全數賣出。 */
const seed = (): Record<string, Row> => ({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', [holding('9001.HK', 100, 50), holding('9002.HK', 50, 100), usd(10_000)]),
  [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', [holding('9001.HK', 178, 52), usd(10_000 - 500 + 600)]),
  [`${APP}/portfolioSnapshots/daily-2026-11-10`]: daily('2026-11-10'),
  [`${APP}/portfolioSnapshots/daily-2026-11-11`]: daily('2026-11-11'),
  [`${APP}/portfolioSnapshots/daily-2026-10-05`]: daily('2026-10-05'),
  [`${APP}/portfolioSnapshots/daily-2026-11-04`]: daily('2026-11-04'),
  [`${APP}/assetTransactions/t-buy`]: trade('9001.HK', 'buy', 78, 50, '2026-11-10'),
  [`${APP}/assetTransactions/t-sell`]: trade('9002.HK', 'sell', 50, 93.6, '2026-11-11'),
  [`${APP}/assetTransactions/t-old`]: trade('9001.HK', 'buy', 10, 40, '2026-10-05'),
  [`${APP}/assetTransactions/t-seed`]: trade('9001.HK', 'buy', 100, 1, '2026-01-05', { recordType: 'seed' }),
  [`${APP}/assets/9001.HK`]: listed('9001.HK'),
  [`${APP}/assets/9002.HK`]: listed('9002.HK'),
});
const confirmed = async (rows: Record<string, Row>) => {
  const memory = memoryDb(rows);
  let view = await getMonthlyFlowReviewView('2026-11', { db: memory.db, now });
  for (const accountSource of view.facts.flows.requiredAccounts) {
    view = await updateMonthlyReview('2026-11', { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db: memory.db, now });
  }
  return { ...memory, view };
};
/** 模擬市場數據；記錄每次對外查詢的內容。 */
function market(requests: string[]): MarketDataSource {
  return {
    name: '模擬來源',
    benchmark: async (key) => {
      requests.push(key);
      const days = [['2026-10-30', 100], ['2026-11-30', 104], ['2026-11-27', 103]] as const;
      return key === 'bitcoin' ? [{ key, kind: 'price_index', symbol: 'X', source: '模擬', currency: 'USD', points: [] }]
        : [{ key, kind: 'total_return_index', symbol: `DEMO-${key}`, source: '模擬', currency: 'USD', points: days.map(([date, value]) => ({ date, value })) }];
    },
    security: async (code, from) => {
      requests.push(code);
      return { currency: 'HKD', from, through: '2026-12-01', dividends: [], splits: [],
        closes: [['2026-11-04', 44], ['2026-11-30', code === '9001.HK' ? 52 : 90]].map(([date, close]) => ({ date: date as string, close: close as number })) };
    },
  };
}
const dependencies = (db: unknown, extra: Row = {}) => ({
  db, now, readPromptSettings: async () => ({ asset_analysis: '', general_question: '', asset_report: '' }), search: async () => ({ summary: '' }),
  analyze: async (input: Row) => ({ ...input, provider: 'anthropic', model: 'demo', answer: '【本月一句總結】示範', generatedAt: '2026-12-02T02:01:00.000Z' }), ...extra,
}) as unknown as Parameters<typeof runMonthlyReportV2>[2];

test('成交按實際美元入帳核對現金；開戶基線不當作買入，清倉資產保留在明細', async () => {
  const { view } = await confirmed(seed());
  const { attribution, performance } = view.facts;
  assert.equal(performance.investmentResultHKD, String(178 * 52 - 100 * 50 - 50 * 100 + 100 * 7.8));
  assert.equal(attribution!.status, 'reconciled');
  assert.deepEqual(attribution!.assets.map((asset) => [asset.ticker, asset.status, asset.resultHKD]).sort(), [['9001.HK', 'added', '356'], ['9002.HK', 'closed', '-320']]);
  assert.equal(attribution!.unallocatedHKD, '0');
  assert.deepEqual(view.facts.inputs.tradeIds, ['t-buy', 't-old', 't-sell']);
});

test('費用欠缺、日期無匯率或方向不明的成交不作估算；直接新增的持倉不當作盈利', async () => {
  const run = async (change: (rows: Record<string, Row>) => void) => { const rows = seed(); change(rows); return (await confirmed(rows)).view.facts.attribution!; };
  for (const [change, reason] of [
    [(rows: Record<string, Row>) => { delete rows[`${APP}/assetTransactions/t-buy`].fees; }, 'trade_fee_missing'],
    [(rows: Record<string, Row>) => { delete rows[`${APP}/portfolioSnapshots/daily-2026-11-10`]; }, 'trade_fx_missing'],
    [(rows: Record<string, Row>) => { rows[`${APP}/assetTransactions/t-buy`].transactionType = '?'; }, 'trade_invalid'],
  ] as const) {
    const attribution = await run(change);
    const asset = attribution.assets.find((entry) => entry.ticker === '9001.HK')!;
    assert.deepEqual([asset.level, asset.resultHKD], ['value_only', null]);
    assert.ok(asset.reasons.includes(reason), `${reason}：${asset.reasons}`);
    assert.equal(attribution.status, 'partial');
  }
  const created = await run((rows) => {
    rows[`${APP}/portfolioSnapshots/daily-2026-12-01`].holdings.push(holding('9003.HK', 10, 30));
    rows[`${APP}/assetTransactions/t-new`] = trade('9003.HK', 'buy', 10, 20, '2026-11-20', { recordType: 'seed', note: '新增資產' });
  });
  assert.deepEqual(created.assets.find((entry) => entry.ticker === '9003.HK')!.reasons, ['position_added_without_trade']);
  assert.equal(created.unallocatedHKD, '300');
});

test('加密管理中心：穩定幣結算、質押收益及外部轉入只計一次；錢包互轉不影響結果', async () => {
  const coin = (symbol: string, quantity: number, price: number) => holding(symbol, quantity, price, { assetType: 'crypto', accountSource: 'Crypto', currency: 'USD' });
  const leg = (symbol: string, delta: number) => ({ symbol, delta });
  const move = (type: string, date: string, extra: Row) => ({ type, date, symbol: 'DEMO', createdAt: `${date}T10:00:00Z`, ...extra });
  const rows: Record<string, Row> = {
    [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', [coin('DEMO', 10, 100), coin('USDT', 1_000, 1)]),
    [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', [coin('DEMO', 14, 110), coin('USDT', 789, 1)]),
    ...Object.fromEntries(['2026-11-05', '2026-11-08', '2026-11-12'].map((date) => [`${APP}/portfolioSnapshots/daily-${date}`, daily(date)])),
    [`${APP}/cryptoMovements/m-buy`]: move('buy', '2026-11-05', { quantity: 2, unitPrice: 105, fees: 1, quoteCurrency: 'USDT', settlementPositionId: 'p', totalAmount: 211, legs: [leg('DEMO', 2), leg('USDT', -211)] }),
    [`${APP}/cryptoMovements/m-stake`]: move('stake', '2026-11-06', { quantity: 5, legs: [leg('DEMO', -5), leg('DEMO', 5)] }),
    [`${APP}/cryptoMovements/m-reward`]: move('staking_reward', '2026-11-08', { quantity: 1, legs: [leg('DEMO', 1)] }),
    [`${APP}/cryptoMovements/m-in`]: move('transfer_in', '2026-11-12', { quantity: 1, fundingId: 'f1', legs: [leg('DEMO', 1)] }),
    [`${APP}/accountCashFlows/crypto_funding_f1`]: { accountSource: 'Crypto', type: 'deposit', amount: 858, currency: 'HKD', date: '2026-11-12' },
  };
  const { attribution, performance } = (await confirmed(rows)).view.facts;
  // (14 × 110 ＋ 789 − 2,000) × 7.8 − 858
  assert.equal(performance.investmentResultHKD, '1708.2');
  assert.equal(attribution!.status, 'reconciled', JSON.stringify(attribution!.assets.map((asset) => asset.reasons)));
  assert.equal(attribution!.lines.find((line) => line.key === 'rewards')!.amountHKD, '858');
  assert.equal(attribution!.assets.find((asset) => asset.ticker === 'DEMO')!.netTransferHKD, '858');
  // 人手更改數量不是成交，也不是盈虧。
  rows[`${APP}/cryptoMovements/m-hand`] = move('adjustment', '2026-11-20', { quantity: 1, legs: [leg('DEMO', 1)] });
  rows[`${APP}/portfolioSnapshots/daily-2026-12-01`] = daily('2026-12-01', [coin('DEMO', 15, 110), coin('USDT', 789, 1)]);
  const edited = (await confirmed(rows)).view.facts.attribution!;
  assert.deepEqual([edited.status, edited.assets.find((asset) => asset.ticker === 'DEMO')!.reasons], ['partial', ['manual_adjustment']]);
});

test('市場數據：預設不連線；啟用後只送出基準及已核實代號，保存後不再下載，結果可重現', async () => {
  const { db, data } = await confirmed({ ...seed(), [`${APP}/assets/9002.HK`]: { ...listed('9002.HK'), priceSourceName: '人手輸入' } });
  const original = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error('不應連線'); }) as typeof fetch;
  try {
    const plain = await runMonthlyReportV2('2026-11', 'job-0', dependencies(db));
    assert.equal(plain.created, true);
    assert.equal(data.has(`${APP}/analysisSettings/report-v2-market-2026-11`), false);
    const requests: string[] = [];
    const first = await runMonthlyReportV2('2026-11', 'job-1', dependencies(db, { marketData: market(requests) }));
    assert.deepEqual(requests.sort(), ['9001.HK', 'bitcoin', 'nasdaq100', 'sp500']);
    const { v2 } = (data.get(`${APP}/analysisSessions/${first.sessionDocId}`) as Row).reportFactsPayload;
    assert.equal(v2.benchmarks.market[0].status, 'available');
    // 只有價格指數的比特幣系列不可採用，亦不會保存。
    assert.deepEqual([v2.benchmarks.market[2].status, v2.benchmarks.market[2].reasons], ['unavailable', ['benchmark_not_provided']]);
    // 未核實代號的清倉資產沒有價格，維持原倉停用。
    assert.equal(v2.benchmarks.hold.status, 'unavailable');
    const old = v2.decisions.trades.find((entry: Row) => entry.tradeId === 't-old');
    assert.deepEqual(old.results.map((entry: Row) => [entry.status, entry.effectHKD]), [['available', '40'], ['tracking', null], ['tracking', null], ['tracking', null]]);
    // 基準及到期價格已齊備者不再下載，只重試仍欠缺的比特幣；相同資料不另建版本。
    requests.length = 0;
    const again = await runMonthlyReportV2('2026-11', 'job-2', dependencies(db, { marketData: market(requests) }));
    assert.deepEqual([again.created, requests], [false, ['bitcoin']]);
    const failing = { name: '失敗來源', benchmark: async () => { throw new Error('x'); }, security: async () => { throw new Error('x'); } };
    assert.equal((await runMonthlyReportV2('2026-11', 'job-3', dependencies(db, { marketData: failing }))).created, false);
    assert.equal((await getMonthlyFlowReviewView('2026-11', { db, now })).reportOutdated, false);
  } finally { globalThis.fetch = original; }
});

test('來源價格按其後拆股還原為當日實際數值；沒有幣別或時區即不採用', () => {
  const at = (date: string) => Date.parse(`${date}T14:30:00Z`) / 1000;
  const chart = {
    meta: { symbol: 'DEMO', currency: 'USD', exchangeTimezoneName: 'America/New_York' }, timestamp: ['2026-11-02', '2026-11-10', '2026-11-30'].map(at),
    events: { splits: { a: { numerator: 4, denominator: 1, date: at('2026-11-10') } }, dividends: { b: { amount: 0.25, date: at('2026-11-02') } } },
    indicators: { quote: [{ close: [25, 26, 27] }] },
  };
  const history = toSecurityHistory(chart, '2026-10-20', Date.parse('2026-11-30T16:00:00Z'))!;
  assert.deepEqual(history.closes, [{ date: '2026-11-02', close: 100 }, { date: '2026-11-10', close: 26 }]);
  assert.deepEqual([history.dividends, history.through], [[{ date: '2026-11-02', amount: 1 }], '2026-11-27']);
  assert.equal(toSecurityHistory({ ...chart, meta: { ...chart.meta, currency: undefined } }, '2026-10-20', now()), null);
});

test('政策組合：版本只增不改，權重須由使用者填滿百分之一百，不可追溯生效', async () => {
  const { db, data } = memoryDb(seed());
  const policy = { effectiveFrom: '2027-01-01', rebalance: 'quarterly', components: [{ key: 'sp500', weight: '0.7' }, { key: 'cash_usd', weight: '0.3' }] };
  assert.deepEqual((await getReportSettingsView('2026-11', { db, now })).policy, { version: 0, policies: [] });
  const add = (value: object, version = 0) => changeReportSettings('2026-11', { action: 'policy-add', policy: value }, version, { db, now });
  await assert.rejects(add({ ...policy, components: [{ key: 'sp500', weight: '0.7' }] }), /合計/);
  await assert.rejects(add({ ...policy, effectiveFrom: '2026-11-01' }), /不可追溯/);
  assert.equal((await add(policy)).policy.policies.length, 1);
  await assert.rejects(add(policy), /已被更新/);
  const second = await add({ ...policy, rebalance: 'yearly' }, 1);
  assert.deepEqual(second.policy.policies.map((entry) => [entry.version, entry.rebalance]), [[1, 'quarterly'], [2, 'yearly']]);
  assert.deepEqual([...data.keys()].filter((key) => key.includes('report-v2-policy/history')).length, 2);
  assert.equal(buildMonthlyFactsV2((await loadMonthlyFactsInput('2026-11', { db, now })).input).benchmarks!.policy.status, 'unavailable');
});

test('交易理由及換倉：登記時間由伺服器記錄，先登記計劃後連結才算事前；換倉須買賣方向相符', async () => {
  const { db } = memoryDb(seed());
  const change = (value: Row, version: number, at = now()) => changeReportSettings(at < now() ? '2026-10' : '2026-11', value as Parameters<typeof changeReportSettings>[1], version, { db, now: () => at });
  const planned = await change({ action: 'plan-add', ticker: '9001.HK', side: 'buy', reason: '示範理由', recordedAt: '2000-01-01' }, 0, Date.parse('2026-11-09T02:00:00Z'));
  assert.equal(planned.decisions.plans[0].recordedAt, '2026-11-09T02:00:00.000Z');
  await assert.rejects(change({ action: 'rationale-set', tradeId: 't-sell', planId: planned.decisions.plans[0].id }, 1), /代號或買賣方向不符/);
  await change({ action: 'rationale-set', tradeId: 't-buy', planId: planned.decisions.plans[0].id }, 1);
  await change({ action: 'rationale-set', tradeId: 't-sell', reason: '事後示範' }, 2);
  await assert.rejects(change({ action: 'switch-link', sellTradeIds: ['t-buy'], buyTradeIds: ['t-sell'] }, 3), /方向不符/);
  const linked = await change({ action: 'switch-link', sellTradeIds: ['t-sell'], buyTradeIds: ['t-buy'] }, 3);
  await assert.rejects(change({ action: 'switch-link', sellTradeIds: ['t-sell'], buyTradeIds: ['t-old'] }, 4), /另一組換倉/);
  const { decisions } = buildMonthlyFactsV2((await loadMonthlyFactsInput('2026-11', { db, now })).input);
  const before = (id: string) => decisions!.trades.find((entry) => entry.tradeId === id)!.rationale!.beforeTrade;
  assert.deepEqual([before('t-buy'), before('t-sell')], [true, false]);
  // 示範中先買後賣，起始金額不同，只列原因而不比較。
  assert.deepEqual(decisions!.switches[0].reasons, ['switch_order_invalid']);
  assert.deepEqual((await change({ action: 'switch-unlink', linkId: linked.decisions.switchLinks[0].id }, 4)).decisions.switchLinks, []);
});

test('模型提示只列可核實的歸因及基準，不含交易理由，並禁止推測換倉原因', async () => {
  const { db } = await confirmed(seed());
  await changeReportSettings('2026-11', { action: 'rationale-set', tradeId: 't-buy', reason: '私人交易理由內容' }, 0, { db, now });
  const facts = buildMonthlyFactsV2((await loadMonthlyFactsInput('2026-11', { db, now })).input);
  const question = buildMonthlyQuestionV2(facts, { summary: '', available: false });
  assert.doesNotMatch(question, /私人交易理由內容/);
  assert.match(question, /不可推測買賣或換倉的原因/);
  assert.match(question, /各項資產損益明細/);
  assert.match(question, /尚未設定政策組合權重/);
  const unverified = buildMonthlyQuestionV2(buildMonthlyFactsV2((await loadMonthlyFactsInput('2026-11', { db: memoryDb(seed()).db, now })).input), { summary: '', available: false });
  assert.match(unverified, /不可寫出個別資產的貢獻金額/);
  assert.match(unverified, /不可稱組合跑贏或跑輸任何基準/);
});
