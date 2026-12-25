/** 第二階段：三種比較基準、成交追蹤及換倉。包括規格書驗收第 22 項。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { attributionScenario, caseC, caseD, decisionScenario, demoBenchmarks, demoPolicy, trade } from '../preview/report-v2/phase2Scenarios.ts';
import { cash, confirmAll, flow, MONTH_END, MONTH_START, monthInput, snapshot, stock } from '../preview/report-v2/scenarios.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { absolute, decimal } from '../src/lib/reportV2/decimal.ts';
import { buildAssetSections, buildCopyTextV2, buildReportSections, buildTrackingSections } from '../src/lib/reportV2/present.ts';
import { isUsMarketHoliday, lastClosedSession, sessionOnOrBefore } from '../src/lib/reportV2/prices.ts';
import type { MonthlyFactsInput } from '../src/types/reportV2.ts';
import type { BenchmarkSeriesInput } from '../src/types/reportV2Phase2.ts';

const near = (left: string | null, right: number, message = '') => {
  assert.notEqual(left, null, message);
  assert.ok(absolute(decimal(left!) - decimal(right.toFixed(14))) <= decimal('0.000000001'), `${message} ${left} 與 ${right} 不符`);
};
const facts = (input: MonthlyFactsInput) => buildMonthlyFactsV2(input);
const quiet = (options: Partial<MonthlyFactsInput> = {}, rates = [7.8, 7.8]): MonthlyFactsInput => confirmAll(monthInput({
  opening: snapshot(MONTH_START, [stock(10, 100)], { fxRates: { USD: rates[0] } }), closing: snapshot(MONTH_END, [stock(10, 105)], { fxRates: { USD: rates[1] } }), trades: [], ...options,
}));
const sp500 = (options: Partial<BenchmarkSeriesInput> = {}): BenchmarkSeriesInput => ({ ...demoBenchmarks()[0], ...options });

test('美國市場日曆：週末及假期取前一個交易日，開市中不當作已收市', () => {
  for (const day of ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25', '2027-06-18', '2027-07-05', '2027-12-24']) assert.ok(isUsMarketHoliday(day), day);
  for (const day of ['2026-11-11', '2026-11-27', '2026-12-24', '2021-12-31', '2027-12-31', '2021-06-18']) assert.ok(!isUsMarketHoliday(day), day);
  assert.equal(sessionOnOrBefore('USD', '2026-11-26'), '2026-11-25');
  assert.equal(lastClosedSession('USD', Date.parse(MONTH_START)), '2026-10-30');
  assert.equal(lastClosedSession('USD', Date.parse(MONTH_END)), '2026-11-27');
  assert.equal(lastClosedSession('USD', Date.parse('2026-12-01T06:00:00+08:00')), '2026-11-30');
});

test('市場基準：同期間、同以港元計，差距為組合減基準', () => {
  const { market, coverage } = facts(quiet({ benchmarkSeries: demoBenchmarks() }, [7.8, 7.9])).benchmarks!;
  const [index, proxy, coin] = market;
  near(index.returnHKD, (10_300 * 7.9) / (10_000 * 7.8) - 1);
  near(index.returnLocal, 0.03);
  near(index.portfolioReturn, 0.05);
  near(index.difference, 0.05 - ((10_300 * 7.9) / (10_000 * 7.8) - 1));
  assert.deepEqual([index.method, index.start!.date, index.end!.date], ['point_to_point', '2026-10-30', '2026-11-27']);
  assert.ok(proxy.notes.includes('fund_proxy'));
  assert.deepEqual([coin.status, coin.kind], ['available', 'spot']);
  assert.deepEqual(coverage, { available: 4, total: 5 });
});

test('驗收22：基準缺價或只有價格指數時，不展示回報或差距', () => {
  const [index] = demoBenchmarks();
  const without = (date: string) => index.points.filter((point) => point.date !== date);
  const cases: Array<[string, BenchmarkSeriesInput[], string]> = [
    ['沒有資料', [], 'benchmark_not_provided'],
    ['價格指數', [sp500({ kind: 'price_index' })], 'price_index_not_allowed'],
    ['誤標為總回報的價格指數', [sp500({ symbol: '^GSPC' })], 'price_index_not_allowed'],
    ['未證明已計入派息的基金', [sp500({ kind: 'adjusted_fund_proxy', adjustedFor: ['split'] })], 'proxy_not_adjusted'],
    ['缺期初', [sp500({ points: without('2026-10-30') })], 'benchmark_price_missing'],
    ['缺期末', [sp500({ points: without('2026-11-27') })], 'benchmark_price_missing'],
    ['期末為空值', [sp500({ points: [...without('2026-11-27'), { date: '2026-11-27', value: null }] })], 'benchmark_price_missing'],
    ['期末為零', [sp500({ points: [...without('2026-11-27'), { date: '2026-11-27', value: 0 }] })], 'benchmark_price_missing'],
    ['同日兩個不同數值', [sp500({ points: [...index.points, { date: '2026-11-27', value: 11_000 }] })], 'benchmark_price_missing'],
    ['缺匯率', [sp500({ currency: 'EUR' })], 'benchmark_fx_missing'],
  ];
  for (const [label, benchmarkSeries, reason] of cases) {
    const result = facts(quiet({ benchmarkSeries }));
    const [entry] = result.benchmarks!.market;
    assert.deepEqual([entry.status, entry.returnHKD, entry.difference, entry.portfolioReturn], ['unavailable', null, null, null], label);
    assert.ok(entry.reasons.includes(reason), `${label}：${entry.reasons}`);
    const line = buildReportSections(result, 'HKD').find((section) => section.key === 'benchmarks')!.lines[0];
    assert.equal(line.value, '不提供');
    assert.doesNotMatch(line.note!, /百分點/);
  }
});

test('時間錯配：組合用即市價而基準只有較早收市價，只分別列示回報及日期，不計算超額回報', () => {
  const us = { currency: 'USD', ticker: 'DEMO-US', name: '示範美股' };
  const run = (at: string, closing: Parameters<typeof stock>[2], points: Array<[string, number]> = []) => {
    const [index, proxy, coin] = demoBenchmarks();
    const add = <T extends BenchmarkSeriesInput>(series: T) => ({ ...series, points: [...series.points, ...points.map(([date, value]) => ({ date, value }))] });
    return facts(confirmAll(monthInput({
      opening: snapshot(MONTH_START, [stock(10, 100, us)]), closing: snapshot(at, [stock(10, 105, { ...us, ...closing })]), trades: [],
      benchmarkSeries: [add(index), add(proxy), { ...coin, points: [...coin.points, { date: '2026-11-30', value: 66_500, at: '2026-11-30T21:50:00Z' }] }], policies: [demoPolicy()],
    })));
  };
  const separate = (result: ReturnType<typeof facts>, reason: string) => {
    const { market: [index, proxy], policy } = result.benchmarks!;
    for (const entry of [index, proxy, policy]) {
      assert.deepEqual([entry.status, entry.difference, entry.reasons], ['available', null, [reason]]);
      assert.notEqual(entry.returnHKD, null);
      near(entry.portfolioReturn, 0.05);
    }
    const lines = buildReportSections(result, 'HKD').find((section) => section.key === 'benchmarks')!.lines;
    for (const key of ['benchmark-sp500', 'benchmark-nasdaq100', 'benchmark-policy']) {
      const { value, note } = lines.find((line) => line.key === key)!;
      assert.match(value, /%$/);
      assert.match(note!, /組合 \+5\.00%（估值 2026-11-01 00:00 至 2026-12-01 0/);
      assert.match(note!, /2026-10-30 至 2026-11-/);
      assert.match(note!, /不計算差距/);
      assert.doesNotMatch(note!, /百分點/);
    }
    assert.doesNotMatch(buildCopyTextV2(result, 'HKD', '', '', []).match(/標普500（總回報）.*/)![0], /百分點/);
  };
  // 香港零時美股正在交易：組合為即市價，指數只有十一月二十七日收市。
  const live = run(MONTH_END, {});
  separate(live, 'benchmark_close_earlier');
  assert.notEqual(live.benchmarks!.market[2].difference, null, '比特幣現貨與組合同時，仍可比較');
  // 正向對照：早上六時美股已收市，兩邊同為十一月三十日收市。
  const morning = '2026-12-01T06:00:00+08:00';
  const close = { priceAsOf: '2026-12-01T05:00:00+08:00' };
  const same = run(morning, close, [['2026-11-30', 10_400]]);
  assert.deepEqual([same.benchmarks!.market[0].end!.date, same.benchmarks!.market[0].reasons], ['2026-11-30', []]);
  near(same.benchmarks!.market[0].difference, 0.05 - 0.04);
  assert.notEqual(same.benchmarks!.policy.difference, null);
  // 盤後價、過舊價格或時間不詳，均不能當作與基準同時。
  separate(run(morning, { priceAsOf: '2026-12-01T05:45:00+08:00' }, [['2026-11-30', 10_400]]), 'portfolio_price_time_mismatch');
  separate(run(morning, { priceAsOf: '2026-11-28T05:00:00+08:00' }, [['2026-11-30', 10_400]]), 'portfolio_price_time_mismatch');
  separate(run(morning, { priceAsOf: null }, [['2026-11-30', 10_400]]), 'portfolio_price_time_unknown');
});

test('時間錯配：組合只有港股時，收市後美股未再開市，與基準的最近收市可以比較；加入即市加密資產即不可', () => {
  const run = (extra: ReturnType<typeof stock>[]) => facts(quiet({ benchmarkSeries: demoBenchmarks(),
    opening: snapshot(MONTH_START, [stock(10, 100), ...extra]), closing: snapshot(MONTH_END, [stock(10, 105), ...extra]) })).benchmarks!.market[0];
  assert.notEqual(run([]).difference, null);
  const mixed = run([stock(1, 100, { assetId: 'coin', ticker: 'DEMO-COIN', name: '示範加密貨幣', assetType: 'crypto', accountSource: 'Crypto' })]);
  assert.deepEqual([mixed.difference, mixed.reasons], [null, ['benchmark_close_earlier']]);
  assert.notEqual(mixed.returnHKD, null);
});

test('時間錯配：維持原倉遇上清倉美股只有較早收市價，列出兩邊回報及日期，不計算差距及金額差', () => {
  const us = { ticker: 'DEMO-US', name: '示範美股', assetType: 'stock', currency: 'USD' };
  const run = (at: string, date: string) => facts(confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100, us)]), closing: snapshot(at, [cash(1_100, { currency: 'USD', accountSource: 'Futu' })]),
    trades: [trade('s', 'sell', 10, 110, '2026-11-12', us)], fxRatesByDate: { '2026-11-12': { USD: 7.8 } },
    corporateActionCoverage: [{ ...us, from: '2026-11-01', through: '2026-11-30', source: '模擬' }], priceHistory: [{ ...us, date, price: 105, source: '模擬' }],
  })));
  const early = run(MONTH_END, '2026-11-27');
  const { hold } = early.benchmarks!;
  assert.deepEqual([hold.status, hold.difference, hold.differenceHKD, hold.contributions, hold.reasons], ['available', null, null, [], ['hold_price_earlier']]);
  assert.deepEqual(hold.earlierPrices, [{ ticker: 'DEMO-US', name: '示範美股', date: '2026-11-27' }]);
  near(hold.holdReturn, 0.05);
  near(hold.actualReturn, 0.1);
  const sections = buildReportSections(early, 'HKD');
  const text = JSON.stringify([sections.find((section) => section.key === 'benchmarks'), sections.find((section) => section.key === 'operations')]);
  assert.match(text, /採用 2026-11-27 價格/);
  assert.doesNotMatch(text, /[\d.]+ 個百分點/);
  const aligned = run('2026-12-01T06:00:00+08:00', '2026-11-30').benchmarks!.hold;
  assert.deepEqual([aligned.differenceHKD, aligned.reasons], ['390', []]);
});

test('總回報指數缺價時可改用基金代理並標明；比特幣報價過時則停用', () => {
  const series = [sp500({ points: [] }), sp500({ kind: 'adjusted_fund_proxy', symbol: 'DEMO-FUND', adjustedFor: ['dividend', 'split'] })];
  const [entry] = facts(quiet({ benchmarkSeries: series })).benchmarks!.market;
  assert.deepEqual([entry.symbol, entry.notes], ['DEMO-FUND', ['fund_proxy', 'fallback_source']]);
  const stale = demoBenchmarks()[2];
  stale.points[2].at = '2026-11-30T10:00:00Z';
  assert.deepEqual(facts(quiet({ benchmarkSeries: [stale] })).benchmarks!.market[2].reasons, ['benchmark_time_mismatch']);
  // 截止後的報價不可採用。
  stale.points[2].at = '2026-11-30T16:00:01Z';
  assert.equal(facts(quiet({ benchmarkSeries: [stale] })).benchmarks!.market[2].status, 'unavailable');
});

test('組合回報未核實時，基準本身可列示，但不可計算差距', () => {
  const input = { ...quiet({ benchmarkSeries: demoBenchmarks(), policies: [demoPolicy()] }), confirmations: [] };
  const { market, policy, hold } = facts(input).benchmarks!;
  assert.ok(market.every((entry) => entry.returnHKD !== null && entry.difference === null && entry.portfolioReturn === null));
  assert.equal(policy.difference, null);
  assert.deepEqual([hold.status, hold.reasons], ['unavailable', ['flows_not_verified']]);
});

test('組合只能以修正迪茨估算時，基準套用相同日期及金額的資金', () => {
  const input = decisionScenario();
  const result = facts(input);
  const [index] = result.benchmarks!.market;
  assert.equal(result.performance.snapshotPeriod.method, 'modified_dietz');
  assert.equal(index.method, 'same_flows_modified_dietz');
  const begin = Number(result.balances.opening!.netAssetsHKD);
  const [l0, lf, l1] = [10_000 * 7.8, 10_100 * 7.79, 10_300 * 7.75];
  const end = (begin * l1) / l0 + (10_000 * l1) / lf;
  near(index.returnHKD, (end - begin - 10_000) / (begin + 10_000 * (18 / 30)));
  // 缺少資金進出當日的數值時停用，不可改用其他日期。
  const missing = { ...input, benchmarkSeries: demoBenchmarks().map((series) => ({ ...series, points: series.points.filter((point) => point.date !== '2026-11-11') })) };
  assert.deepEqual(facts(missing).benchmarks!.market[0].reasons, ['benchmark_price_missing']);
});

test('政策組合：未設定不假設；權重不足一百、事後補設或期內更改均停用', () => {
  const run = (policies: ReturnType<typeof demoPolicy>[] | undefined, extra: Partial<MonthlyFactsInput> = {}) => {
    const result = facts(quiet({ benchmarkSeries: demoBenchmarks(), policies, ...extra }));
    return { ...result.benchmarks!.policy, policyVersion: result.policyVersion };
  };
  for (const policies of [undefined, []]) assert.deepEqual([run(policies).status, run(policies).returnHKD, run(policies).policyVersion], ['not_configured', null, null]);
  const weights = (values: Array<[string, string]>) => demoPolicy({ components: values.map(([key, weight]) => ({ key: key as 'sp500', weight })) });
  for (const [policies, reason] of [
    [[weights([['sp500', '0.6'], ['cash_hkd', '0.3']])], 'policy_weights_invalid'],
    [[weights([['sp500', '1.2'], ['cash_hkd', '-0.2']])], 'policy_weights_invalid'],
    [[weights([['sp500', '0.5'], ['sp500', '0.5']])], 'policy_components_invalid'],
    [[demoPolicy({ confirmedAt: '2026-11-20T10:00:00+08:00' })], 'policy_not_in_effect'],
    [[demoPolicy({ effectiveFrom: '2026-11-10' })], 'policy_not_in_effect'],
    [[demoPolicy(), demoPolicy({ version: 2, effectiveFrom: '2026-11-15' })], 'policy_changed_in_period'],
  ] as const) {
    const result = run([...policies]);
    assert.deepEqual([result.status, result.returnHKD, result.difference, result.reasons], ['unavailable', null, null, [reason]]);
  }
  const monthly = run([demoPolicy()]);
  near(monthly.returnHKD, 0.6 * 0.03 + 0.3 * -0.02);
  assert.deepEqual([monthly.policyVersion, monthly.anchorDate], ['v1', '2026-11-01']);
  assert.deepEqual(run([demoPolicy()], { benchmarkSeries: [demoBenchmarks()[0]] }).reasons, ['policy_component_missing']);
});

test('政策組合：每季再平衡時，期初比重按上次再平衡後的走勢漂移', () => {
  const input = quiet({ benchmarkSeries: demoBenchmarks(), policies: [demoPolicy({ rebalance: 'quarterly' })], fxRatesByDate: { '2026-10-01': { USD: 7.8 } } });
  const { policy } = facts(input).benchmarks!;
  assert.equal(policy.anchorDate, '2026-10-01');
  const start = [0.6 * (10_000 / 9_800), 0.3 * (500 / 480), 0.1];
  const end = [0.6 * (10_300 / 9_800), 0.3 * (490 / 480), 0.1];
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  near(policy.returnHKD, total(end) / total(start) - 1);
  const missing = facts({ ...input, fxRatesByDate: {} }).benchmarks!.policy;
  assert.equal(missing.status, 'unavailable');
});

test('維持原倉：凍結期初數量，列出金額差及回報差', () => {
  const covered = [{ ticker: 'DEMO-A', assetType: 'stock', currency: 'HKD', from: '2026-11-01', through: '2026-11-30', source: '模擬' }];
  // 個案丙：原倉期末 10×90＋1,000 現金＝1,900；實際 1,948。
  const added = facts({ ...caseC(), corporateActionCoverage: covered }).benchmarks!.hold;
  assert.deepEqual([added.status, added.holdEndHKD, added.actualEndHKD, added.differenceHKD], ['available', '1900', '1948', '48']);
  near(added.holdReturn, -0.05);
  near(added.difference, 48 / 2_000);
  // 個案丁：期末沒有持倉，須另有收市價；1,098 對 10×105。
  const sold = { ...caseD(), corporateActionCoverage: covered };
  assert.deepEqual(facts(sold).benchmarks!.hold.reasons, ['hold_price_missing']);
  const priced = facts({ ...sold, priceHistory: [{ ticker: 'DEMO-A', assetType: 'stock', currency: 'HKD', date: '2026-11-30', price: 105, source: '模擬' }] }).benchmarks!.hold;
  assert.deepEqual([priced.holdEndHKD, priced.differenceHKD], ['1050', '48']);
  assert.deepEqual(facts(caseC()).benchmarks!.hold.reasons, ['corporate_actions_unknown']);
});

test('維持原倉：沒有買賣即與實際相同；現金不足以提款、成交不全則停用', () => {
  const none = facts(quiet()).benchmarks!.hold;
  assert.deepEqual([none.differenceHKD, none.difference, none.notes], ['0', '0', ['no_trades_in_period']]);
  const covered = [{ ticker: 'DEMO-A', assetType: 'stock', currency: 'HKD', from: '2026-11-01', through: '2026-11-30', source: '模擬' }];
  // 靠賣出 5 股才能提款 400；原倉只有 100 現金。
  const forced = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100), cash(100, { accountSource: 'Futu' })]), closing: snapshot(MONTH_END, [stock(5, 100), cash(200, { accountSource: 'Futu' })]),
    trades: [trade('s', 'sell', 5, 100, '2026-11-10')], cashFlows: [flow('w', 'withdrawal', 400, '2026-11-12', { accountSource: 'Futu' })], corporateActionCoverage: covered,
  }));
  assert.deepEqual(facts(forced).benchmarks!.hold.reasons, ['hold_cash_insufficient']);
  const incomplete = facts({ ...caseC(), trades: [], corporateActionCoverage: covered }).benchmarks!.hold;
  assert.deepEqual([incomplete.status, incomplete.reasons], ['unavailable', ['trades_incomplete']]);
});

test('維持原倉：成交後的拆股及派息均計入差額', () => {
  const instrument = { ticker: 'DEMO-A', assetType: 'stock', currency: 'HKD' };
  const input = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100)]), closing: snapshot(MONTH_END, [stock(10, 55), cash(505, { accountSource: 'Futu' })]),
    trades: [trade('s', 'sell', 5, 100, '2026-11-10')],
    cashFlows: [flow('div', 'adjustment', 5, '2026-11-20', { accountSource: 'Futu', classification: 'income', incomeKind: 'dividend', incomeTicker: 'DEMO-A' })],
    corporateActions: [{ id: 'split', kind: 'split', exDate: '2026-11-12', ratio: 2, source: '模擬', ...instrument }, { id: 'div', kind: 'cash_dividend', exDate: '2026-11-16', amountPerShare: 0.5, source: '模擬', ...instrument }],
    corporateActionCoverage: [{ ...instrument, from: '2026-11-01', through: '2026-11-30', source: '模擬' }],
  }));
  const result = facts(input);
  assert.equal(result.attribution!.status, 'reconciled');
  // 沒有賣出 5 股，期末應多 10 股 × 55 及股息 5，少 500 現金。
  assert.equal(result.benchmarks!.hold.differenceHKD, '-55');
});

test('驗收22：未滿追蹤期顯示追蹤中，不展示任何結果；到期後才計算', () => {
  const { decisions } = facts(decisionScenario());
  const review = (id: string) => decisions!.trades.find((entry) => entry.tradeId === id)!;
  for (const id of ['demo-us-buy', 'demo-hk-sell', 'demo-old-sell']) {
    assert.ok(review(id).results.every((entry) => entry.status === 'tracking' && entry.effectHKD === null && entry.assetReturnHKD === null && entry.price === null), id);
  }
  const past = review('demo-past-buy');
  assert.deepEqual(past.results.map((entry) => entry.status), ['available', 'available', 'tracking', 'tracking']);
  assert.deepEqual(past.results.slice(0, 2).map((entry) => entry.effectHKD), ['-150', '240']);
  // 賣出後 30 日：所得 3,980，繼續持有則為 4,100 加股息 100。
  assert.deepEqual(review('demo-past-sell').results.slice(0, 2).map((entry) => entry.effectHKD), ['-220', '80']);
  near(review('demo-past-sell').results[0].assetReturnHKD, 42 / 40 - 1);
  const text = JSON.stringify(buildTrackingSections(facts(decisionScenario()), 'HKD'));
  assert.match(text, /追蹤中（2026-12-12 到期）/);
  assert.deepEqual(decisions!.summary.map((row) => [row.favourable, row.unfavourable, row.tracking, row.unavailable]), [[0, 3, 3, 0], [2, 0, 4, 0], [0, 0, 6, 0], [0, 0, 6, 0]]);
});

test('追蹤界線：到期當日收市前仍為追蹤中；到期後缺價、缺匯率或未查核派息則為資料不足', () => {
  const buy = trade('b', 'buy', 5, 20, '2026-10-31', { ticker: 'DEMO-X' });
  const instrument = { ticker: 'DEMO-X', assetType: 'stock', currency: 'HKD' };
  const complete = {
    trades: [buy], priceHistory: [{ ...instrument, date: '2026-11-30', price: 22, source: '模擬' }],
    corporateActionCoverage: [{ ...instrument, from: '2026-10-01', through: '2026-11-30', source: '模擬' }],
  };
  const first = (options: Partial<MonthlyFactsInput>) => facts(quiet(options)).decisions!.trades[0].results[0];
  assert.deepEqual([first(complete).status, first(complete).effectHKD], ['available', '10']);
  assert.equal(first({ ...complete, trades: [{ ...buy, date: '2026-11-01', executedAt: '2026-11-01T14:00:00+08:00' }] }).status, 'tracking');
  assert.deepEqual([first({ ...complete, priceHistory: [] }).status, first({ ...complete, priceHistory: [] }).reasons], ['unavailable', ['price_missing']]);
  assert.deepEqual(first({ ...complete, corporateActionCoverage: [] }).reasons, ['corporate_actions_unknown']);
  // 美股到期當日在香港零時尚未收市，仍屬追蹤中。
  const usd = { ticker: 'DEMO-X', assetType: 'stock', currency: 'USD' };
  const american = { trades: [{ ...buy, currency: 'USD' }], priceHistory: [{ ...usd, date: '2026-11-30', price: 22, source: '模擬' }], corporateActionCoverage: [{ ...usd, from: '2026-10-01', through: '2026-11-30', source: '模擬' }], fxRatesByDate: { '2026-10-31': { USD: 7.8 }, '2026-11-30': { USD: 7.8 } } };
  assert.equal(first(american).status, 'tracking');
});

test('換倉只按使用者預先連結的紀錄比較相同起始金額；沒有連結則不推測', () => {
  const input = decisionScenario();
  const { switches } = facts(input).decisions!;
  assert.equal(switches.length, 1);
  assert.deepEqual([switches[0].startHKD, switches[0].switchDate, switches[0].results.map((entry) => entry.status)], ['4000', '2026-08-20', ['available', 'available', 'tracking', 'tracking']]);
  const [first] = switches[0].results;
  assert.equal(first.oldEndHKD, '4200');
  near(first.newEndHKD, ((3_980 * 3_900) / 3_920) * (29 / 30));
  assert.equal(first.linkedLate, false);
  assert.deepEqual(facts({ ...input, switchLinks: [] }).decisions!.switches, []);
  assert.ok(facts({ ...input, switchLinks: [] }).decisions!.trades.every((entry) => entry.switchId === null));
  const link = input.switchLinks![0];
  const reasonOf = (links: typeof input.switchLinks) => facts({ ...input, switchLinks: links }).decisions!.switches.map((entry) => entry.reasons);
  assert.deepEqual(reasonOf([{ ...link, buyTradeIds: ['demo-past-sell'], sellTradeIds: ['demo-past-buy'] }]), [['switch_trades_invalid']]);
  assert.deepEqual(reasonOf([link, { ...link, id: 'again' }]), [['switch_trades_reused'], ['switch_trades_reused']]);
  assert.equal(facts({ ...input, switchLinks: [{ ...link, linkedAt: '2026-11-25T00:00:00+08:00' }] }).decisions!.switches[0].results[0].linkedLate, true);
});

test('理由只引用使用者紀錄；事後補記、沒有紀錄及不利結果均如實列出', () => {
  const { trades } = facts(decisionScenario()).decisions!;
  const review = (id: string) => trades.find((entry) => entry.tradeId === id)!;
  assert.deepEqual([review('demo-past-buy').rationale!.beforeTrade, review('demo-past-loss').rationale!.beforeTrade, review('demo-us-buy').rationale], [true, false, null]);
  assert.ok(review('demo-past-loss').improvements.some((line) => line.includes('事後') || line.includes('成交後才補記')));
  assert.ok(review('demo-past-loss').counterEvidence.length > 0);
  assert.ok(review('demo-us-buy').improvements.some((line) => line.includes('沒有交易前理由紀錄')));
});

test('畫面、複製及模型輸入使用同一套文字；清倉資產保留在完整清單', () => {
  const result = facts(decisionScenario());
  const copy = buildCopyTextV2(result, '', 'HKD');
  for (const section of [...buildReportSections(result, 'HKD'), ...buildAssetSections(result, 'HKD'), ...buildTrackingSections(result, 'HKD')]) {
    for (const line of section.lines) assert.ok(copy.includes(`${line.label}：${line.value}`), line.label);
  }
  assert.match(copy, /示範清倉股（DEMO-OLD）：HKD -610\.00（已清倉/);
  assert.doesNotMatch(copy, /undefined|null|NaN|[a-z]+_[a-z_]+/);
});

test('相同輸入得出相同摘要；期外資料不改變本期歸因', () => {
  const base = attributionScenario();
  const later = { ...base, trades: [...base.trades!, trade('next', 'buy', 99, 1, '2026-12-05')] };
  assert.deepEqual(facts(later).attribution, facts(base).attribution);
  assert.deepEqual(facts(decisionScenario()), facts(decisionScenario()));
  assert.notEqual(facts(later).inputs.inputDigest, facts(base).inputs.inputDigest);
});
