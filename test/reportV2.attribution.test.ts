/** 第二階段：損益歸因。包括規格書驗收第 13、14 項，以及不變量的隨機核對。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { attributionScenario, caseC, caseD, move, trade } from '../preview/report-v2/phase2Scenarios.ts';
import { cash, confirmAll, flow, MONTH_END, MONTH_START, monthInput, normalScenario, snapshot, stock } from '../preview/report-v2/scenarios.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { absolute, decimal, sum } from '../src/lib/reportV2/decimal.ts';
import type { MonthlyFactsInput } from '../src/types/reportV2.ts';

const futu = (amount: number) => cash(amount, { accountSource: 'Futu' });
const run = (input: MonthlyFactsInput) => {
  const facts = buildMonthlyFactsV2(input);
  return { facts, result: facts.attribution!, line: (key: string) => facts.attribution!.lines.find((entry) => entry.key === key)! };
};
const near = (left: string | null, right: number, tolerance = '0.000001') => {
  assert.notEqual(left, null);
  assert.ok(absolute(decimal(left!) - decimal(right)) <= decimal(tolerance), `${left} 與 ${right} 不符`);
};

/** 每份報告必須成立：總損益＝各行合計＋未分配；未分配＝各成因合計；不可出現來源不明項。 */
function checkInvariants(input: MonthlyFactsInput) {
  const { facts, result } = run(input);
  if (result.totalHKD === null) return result;
  assert.equal(result.totalHKD, facts.performance.investmentResultHKD);
  const lines = sum(result.lines.map((entry) => decimal(entry.amountHKD!)));
  const causes = sum(result.unallocatedCauses.map((entry) => decimal(entry.amountHKD)));
  assert.equal(lines, decimal(result.explainedHKD!));
  assert.equal(causes, decimal(result.unallocatedHKD!));
  assert.equal(lines + causes, decimal(result.totalHKD));
  for (const cause of result.unallocatedCauses.filter((entry) => entry.code === 'unidentified')) near(cause.amountHKD, 0, '0.000000001');
  for (const asset of result.assets.filter((entry) => entry.level === 'full')) {
    const parts = asset.parts!;
    const net = sum([parts.original, parts.added, parts.reduced, parts.closed].map((part) => decimal(part.netHKD))) + decimal(parts.rewardsHKD) + decimal(asset.distributionsHKD!);
    assert.ok(absolute(net - decimal(asset.resultHKD!)) <= decimal('0.000000001'), `${asset.ticker} 分項不等於總數`);
    const formula = decimal(asset.closingValueHKD!) - decimal(asset.openingValueHKD!) - decimal(asset.purchasesHKD!) + decimal(asset.salesHKD!) + decimal(asset.distributionsHKD!) - decimal(asset.feesHKD!) - decimal(asset.netTransferHKD!);
    assert.equal(formula, decimal(asset.resultHKD!));
    assert.ok(absolute(sum(asset.accounts.map((entry) => decimal(entry.resultHKD!))) - formula) <= decimal('0.000000001'), `${asset.ticker} 帳戶合計不符`);
  }
  return result;
}

test('驗收13：增持 5 股後市值增加 350，但損益為 −52；原有 −100，增持 +48', () => {
  const { facts, result, line } = run(caseC());
  const [asset] = result.assets;
  assert.equal(asset.valueChangeHKD, '350');
  assert.equal(asset.resultHKD, '-52');
  assert.equal(asset.parts!.original.netHKD, '-100');
  assert.deepEqual(asset.parts!.added, { priceHKD: '50', fxHKD: '0', feesHKD: '2', netHKD: '48' });
  assert.equal(facts.performance.investmentResultHKD, '-52');
  assert.deepEqual([result.status, result.unallocatedHKD, asset.status], ['reconciled', '0', 'added']);
  assert.deepEqual([line('original').amountHKD, line('added').amountHKD, line('added').netHKD, line('fees').amountHKD], ['-100', '50', '48', '-2']);
  checkInvariants(caseC());
});

test('驗收14：全數賣出後貢獻 +98，外部資金為零，清倉資產仍列入明細', () => {
  const { facts, result, line } = run(caseD());
  assert.equal(facts.holdings.some((holding) => holding.ticker === 'DEMO-A'), false);
  const asset = result.assets.find((entry) => entry.ticker === 'DEMO-A')!;
  assert.deepEqual([asset.resultHKD, asset.status, asset.closingQuantity, asset.parts!.closed.netHKD], ['98', 'closed', '0', '98']);
  assert.equal(facts.flows.windowNetExternalHKD, '0');
  assert.deepEqual([facts.performance.investmentResultHKD, result.status, line('closed').netHKD, line('reduced').netHKD], ['98', 'reconciled', '98', '0']);
  assert.deepEqual(result.topContributors, [asset.key]);
  checkInvariants(caseD());
});

test('匯率、股息、利息及費用逐項分開，合計與總損益完全相同', () => {
  const { result, line } = run(attributionScenario());
  assert.equal(result.status, 'reconciled');
  // 逐項以人手計算核對。
  near(line('original').amountHKD, 100 * (54 - 50) * 7.75 + 150 * 3);
  near(line('added').amountHKD, 20 * (54 - 52) * 7.75);
  near(line('reduced').amountHKD, 50 * 2);
  near(line('closed').amountHKD, 40 * -15);
  near(line('dividend').amountHKD, 60 * 7.76);
  near(line('interest').amountHKD, -12 * 7.76);
  near(line('fees').amountHKD, -(7.79 + 15 + 50));
  const cashFx = 5_000 * -0.05 - 1_041 * (7.75 - 7.79) + 60 * (7.75 - 7.76) - 12 * (7.75 - 7.76);
  near(line('fx').amountHKD, 5_000 * -0.05 + 1_040 * (7.75 - 7.79) + cashFx);
  near(result.assets.find((entry) => entry.ticker === 'DEMO-US')!.distributionsHKD, 60 * 7.76);
  assert.equal(result.assets.find((entry) => entry.ticker === 'DEMO-OLD')!.status, 'closed');
  checkInvariants(attributionScenario());
});

test('匯率不變則沒有匯率影響；價格不變則全部屬匯率影響', () => {
  const usd = (price: number, rate: number, at: string) => snapshot(at, [stock(10, price, { currency: 'USD' })], { fxRates: { HKD: 1, USD: rate } });
  const only = run(confirmAll(monthInput({ opening: usd(100, 7.8, MONTH_START), closing: usd(100, 7.9, MONTH_END), trades: [] })));
  assert.deepEqual([only.line('original').amountHKD, only.line('fx').amountHKD, only.line('original').netHKD], ['0', '100', '100']);
  const price = run(confirmAll(monthInput({ opening: usd(100, 7.8, MONTH_START), closing: usd(110, 7.8, MONTH_END), trades: [] })));
  assert.deepEqual([price.line('original').amountHKD, price.line('fx').amountHKD], ['780', '0']);
});

test('沒有提供買賣紀錄時維持第一階段輸出；提供空白清單才代表已知沒有成交', () => {
  assert.equal(buildMonthlyFactsV2(normalScenario()).attribution, null);
  const { result } = run({ ...normalScenario(), trades: [] });
  assert.equal(result.unresolvedCount, 0);
});

test('紀錄不全：數量對不上只列市值變化，差額獨立列為未分配，不把新買入當作盈利', () => {
  const input = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100), futu(1_000)]),
    closing: snapshot(MONTH_END, [stock(15, 90), futu(598)]), trades: [],
  }));
  const { facts, result } = run(input);
  const [asset] = result.assets;
  assert.deepEqual([asset.level, asset.resultHKD, asset.parts, asset.valueChangeHKD, asset.estimatedPriceEffectHKD], ['value_only', null, null, '350', '-100']);
  assert.deepEqual(asset.reasons, ['quantity_mismatch']);
  assert.deepEqual([facts.performance.investmentResultHKD, result.explainedHKD, result.unallocatedHKD, result.status], ['-52', '0', '-52', 'partial']);
  assert.deepEqual([result.topContributors, result.topDetractors], [[], []]);
  checkInvariants(input);
});

test('流水未核實時，單項結果只屬情境，不可當作正式貢獻', () => {
  const { result } = run({ ...caseC(), confirmations: [] });
  const [asset] = result.assets;
  assert.deepEqual([result.status, result.totalHKD, asset.resultHKD, asset.level, asset.provisionalHKD, asset.parts], ['not_reconciled', null, null, 'provisional', '-52', null]);
  assert.ok(result.lines.every((entry) => entry.amountHKD === null && entry.reasons.includes('flows_not_verified')));
  assert.deepEqual([result.topContributors, result.topDetractors], [[], []]);
});

test('欠缺費用、匯率、價格或日期的成交不可補估', () => {
  const base = caseC();
  for (const [change, reason] of [
    [{ fees: null }, 'trade_fee_missing'], [{ price: null }, 'trade_invalid'], [{ quantity: -5 }, 'trade_invalid'],
    [{ date: null, executedAt: null }, 'trade_date_missing'], [{ currency: 'USD', positionCurrency: 'HKD' }, 'trade_fx_missing'],
    [{ executedAt: '2026-11-31T10:00:00+08:00' }, 'trade_time_invalid'],
  ] as const) {
    const input = { ...base, trades: [{ ...base.trades![0], ...change }] };
    const { result } = run(input);
    assert.deepEqual([result.assets[0].level, result.assets[0].resultHKD], ['value_only', null], reason);
    assert.ok(result.assets[0].reasons.includes(reason), `${reason}：${result.assets[0].reasons}`);
    checkInvariants(input);
  }
});

test('同一宗成交的副本只計一次；內容衝突則停止歸因；識別碼不同者全部計入並提示', () => {
  const base = caseC();
  const [buy] = base.trades!;
  const copied = run({ ...base, trades: [buy, { ...buy, id: 'copy', source: '另一來源' }] });
  assert.deepEqual([copied.result.status, copied.result.assets[0].resultHKD], ['reconciled', '-52']);
  const conflict = run({ ...base, trades: [buy, { ...buy, id: 'copy', price: 81 }] });
  assert.ok(conflict.result.assets[0].reasons.includes('trade_duplicate_conflict'));
  const twice = confirmAll(monthInput({
    opening: base.opening, closing: snapshot(MONTH_END, [stock(20, 90), futu(196)]), trades: [buy, { ...buy, id: 'second', eventId: 'second' }],
  }));
  assert.equal(run(twice).result.status, 'reconciled');
  assert.ok(run(twice).facts.quality.issues.some((issue) => issue.code === 'possible_duplicate_trade'));
});

test('同日而沒有時間的成交：只在數量有唯一解時採用，否則不推測', () => {
  const morning = { opening: snapshot('2026-11-01T06:00:00+08:00', [stock(10, 100), futu(1_000)]), closing: snapshot('2026-12-01T06:00:00+08:00', [stock(15, 90), futu(598)]) };
  const untimed = (id: string, date: string) => trade(id, 'buy', 5, 80, date, { fees: 2, executedAt: null });
  const one = confirmAll(monthInput({ ...morning, trades: [untimed('a', '2026-11-01')] }));
  assert.deepEqual([run(one).result.status, run(one).result.assets[0].notes], ['reconciled', ['timing_resolved_by_quantity']]);
  const already = confirmAll(monthInput({ ...morning, closing: snapshot('2026-12-01T06:00:00+08:00', [stock(10, 90), futu(1_000)]), trades: [untimed('a', '2026-11-01')] }));
  assert.deepEqual([run(already).result.assets[0].resultHKD, run(already).result.status], ['-100', 'reconciled']);
  const two = confirmAll(monthInput({ ...morning, trades: [untimed('a', '2026-11-01'), untimed('b', '2026-12-01')] }));
  assert.ok(run(two).result.assets[0].reasons.includes('trade_timing_unknown'));
  checkInvariants(two);
});

test('美股以當地日期登記時，月底收市前的成交不可誤當已反映於零時估值', () => {
  const at = (when: string, quantity: number, amount: number) => snapshot(when, [stock(quantity, 10, { currency: 'USD' }), cash(amount, { currency: 'USD', accountSource: 'Futu' })]);
  const late = trade('late', 'buy', 5, 10, '2026-11-30', { currency: 'USD', executedAt: null });
  const input = confirmAll(monthInput({ opening: at(MONTH_START, 10, 100), closing: at(MONTH_END, 10, 100), trades: [late], fxRatesByDate: { '2026-11-30': { USD: 7.8 } } }));
  assert.deepEqual([run(input).result.status, run(input).result.tradeCount], ['reconciled', 0]);
});

test('先按帳戶計算，再按識別碼合併；代號相同而合約或槓桿不同者分開', () => {
  const opening = snapshot(MONTH_START, [stock(10, 100, { ticker: '700', accountSource: 'Futu' }), stock(10, 100, { ticker: '0700.HK', name: '另一名稱', accountSource: 'IB' })]);
  const closing = snapshot(MONTH_END, [stock(10, 110, { ticker: '700', accountSource: 'Futu' }), stock(10, 110, { ticker: '0700.HK', name: '另一名稱', accountSource: 'IB' })]);
  const merged = run(confirmAll(monthInput({ opening, closing, trades: [] }))).result;
  assert.equal(merged.assets.length, 1);
  assert.deepEqual(merged.assets[0].accounts.map((entry) => entry.resultHKD), ['100', '100']);
  const contracts = (at: string, price: number) => snapshot(at, [stock(10, price, { instrumentId: '一倍' }), stock(10, price * 2, { instrumentId: '兩倍' })]);
  const split = run(confirmAll(monthInput({ opening: contracts(MONTH_START, 100), closing: contracts(MONTH_END, 110), trades: [] })));
  assert.deepEqual(split.result.assets.map((entry) => entry.resultHKD).sort(), ['100', '200']);
  assert.equal(split.facts.holdings.length, 2);
});

test('內部移倉兩邊抵銷；只有單邊時停止歸因', () => {
  const opening = snapshot(MONTH_START, [stock(10, 100)]);
  const closing = snapshot(MONTH_END, [stock(4, 110), stock(6, 110, { accountSource: 'IB' })]);
  const out = move('out', 'internal_transfer', -6, '2026-11-10', { eventId: 'pair' });
  const into = move('in', 'internal_transfer', 6, '2026-11-10', { eventId: 'pair', accountSource: 'IB' });
  const input = confirmAll(monthInput({ opening, closing, trades: [], positionMoves: [out, into] }));
  const { result } = run(input);
  assert.deepEqual([result.status, result.assets[0].resultHKD, result.assets[0].netTransferHKD], ['reconciled', '100', '0']);
  checkInvariants(input);
  const single = run({ ...input, positionMoves: [out] }).result;
  assert.ok(single.assets[0].reasons.includes('internal_transfer_unpaired'));
});

test('外部實物轉入按公允值剔除；沒有價值時不可當作盈利', () => {
  const base = monthInput({ opening: snapshot(MONTH_START, [stock(10, 100)]), closing: snapshot(MONTH_END, [stock(15, 110)]), trades: [],
    positionMoves: [move('gift', 'external_transfer', 5, '2026-11-10')] });
  const input = confirmAll({ ...base, cashFlows: [flow('gift', 'deposit', 520, '2026-11-10', { accountSource: 'Futu' })] });
  const { result } = run(input);
  assert.deepEqual([result.status, result.assets[0].resultHKD, result.assets[0].netTransferHKD], ['reconciled', '130', '520']);
  checkInvariants(input);
  const unknown = run(confirmAll(base)).result;
  assert.deepEqual([unknown.assets[0].resultHKD, unknown.assets[0].reasons], [null, ['transfer_value_missing']]);
});

test('拆股：有紀錄則照計；沒有紀錄而數量倍增則提示可能拆股，不列估算', () => {
  const base = monthInput({ opening: snapshot(MONTH_START, [stock(10, 100)]), closing: snapshot(MONTH_END, [stock(100, 11)]), trades: [] });
  const action = { id: 's', kind: 'split' as const, exDate: '2026-11-10', ratio: 10, source: '模擬', ticker: 'DEMO-A', assetType: 'stock', currency: 'HKD' };
  const known = confirmAll({ ...base, corporateActions: [action] });
  assert.deepEqual([run(known).result.assets[0].resultHKD, run(known).result.assets[0].status], ['100', 'held']);
  checkInvariants(known);
  const unknown = run(confirmAll(base)).result.assets[0];
  assert.ok(unknown.reasons.includes('possible_split'));
  assert.equal(unknown.estimatedPriceEffectHKD, null);
});

test('以穩定幣結算、質押收益及借還款均可核對', () => {
  const coin = (ticker: string, quantity: number, price: number) => stock(quantity, price, { ticker, name: ticker, assetType: 'crypto', currency: 'USD', accountSource: 'Crypto' });
  const debt = (amount: number) => ({ assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '借貸', assetType: 'cash', accountSource: 'Crypto', currency: 'USD', quantity: 1, price: amount, isLiability: true });
  const usd = (amount: number) => cash(amount, { currency: 'USD', accountSource: 'Crypto' });
  const input = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [coin('AAA', 2, 100), coin('USDX', 500, 1), debt(-100), usd(0)]),
    closing: snapshot(MONTH_END, [coin('AAA', 3.1, 110), coin('USDX', 399, 1), debt(-150), usd(50)]),
    trades: [trade('swap', 'buy', 1, 100, '2026-11-10', { ticker: 'AAA', assetType: 'crypto', currency: 'USD', accountSource: 'Crypto', fees: 1, settlement: { accountSource: 'Crypto', currency: 'USD', amount: -101, ticker: 'USDX' } })],
    positionMoves: [move('stake', 'reward', 0.1, '2026-11-15', { ticker: 'AAA', assetType: 'crypto', currency: 'USD', accountSource: 'Crypto' })],
    cashFlows: [flow('loan', 'adjustment', 50, '2026-11-20', { accountSource: 'Crypto', currency: 'USD', classification: 'borrowing' })],
    fxRatesByDate: { '2026-11-10': { USD: 7.8 }, '2026-11-15': { USD: 7.8 }, '2026-11-20': { USD: 7.8 } },
  }));
  const { result, line } = run(input);
  assert.equal(result.status, 'reconciled', JSON.stringify(result.unallocatedCauses));
  near(line('rewards').amountHKD, 0.1 * 110 * 7.8);
  near(line('fees').amountHKD, -7.8);
  checkInvariants(input);
});

test('結算戶口採用另一匯率時，差額列為未分配並說明成因', () => {
  const usd = (amount: number) => cash(amount, { currency: 'USD', accountSource: 'Futu' });
  const input = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100), usd(1_000)], { fxRates: { USD: 7.85 } }),
    closing: snapshot(MONTH_END, [stock(20, 100), usd(871.79)], { fxRates: { USD: 7.85 } }),
    trades: [trade('buy', 'buy', 10, 100, '2026-11-10', { settlement: { accountSource: 'Futu', currency: 'USD', amount: -128.21 } })],
    fxRatesByDate: { '2026-11-10': { USD: 7.85 } },
  }));
  const { result } = run(input);
  assert.deepEqual(result.unallocatedCauses.map((entry) => entry.code), ['settlement_rate_difference']);
  near(result.unallocatedHKD, 1_000 - 128.21 * 7.85);
  assert.equal(result.assets[0].resultHKD, '0');
  checkInvariants(input);
});

test('負債變動沒有紀錄時列為未分配，不推測為利息', () => {
  const debt = (amount: number) => ({ assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '借貸', assetType: 'cash', accountSource: 'Crypto', currency: 'HKD', quantity: 1, price: amount, isLiability: true });
  const input = confirmAll(monthInput({ opening: snapshot(MONTH_START, [stock(10, 100), debt(-100)]), closing: snapshot(MONTH_END, [stock(10, 100), debt(-130)]), trades: [] }));
  const { result, line } = run(input);
  assert.deepEqual([line('interest').amountHKD, result.unallocatedHKD, result.unallocatedCauses[0].code], ['0', '-30', 'balance_unreconciled']);
});

test('收益沒有註明屬股息或利息時獨立列出，不自行分類', () => {
  const input = confirmAll(monthInput({ opening: snapshot(MONTH_START, [futu(1_000)]), closing: snapshot(MONTH_END, [futu(1_030)]), trades: [],
    cashFlows: [flow('income', 'adjustment', 30, '2026-11-10', { accountSource: 'Futu', classification: 'income' })] }));
  const { line, result } = run(input);
  assert.deepEqual([line('income_unclassified').amountHKD, line('dividend').amountHKD, line('interest').amountHKD, result.status], ['30', '0', '0', 'reconciled']);
});

test('不變量：四百組隨機成交、匯率、費用及遺漏紀錄，合計必與總損益相同', () => {
  let seed = 20261225;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const between = (low: number, high: number, places = 2) => Number((low + random() * (high - low)).toFixed(places));
  const statuses: Record<string, number> = {};
  for (let round = 0; round < 400; round += 1) {
    const currencies = ['HKD', 'USD', 'JPY'];
    const ratesOn = () => ({ HKD: 1, USD: between(7.7, 7.9, 4), JPY: between(0.045, 0.055, 5) });
    const quantities = new Map<string, number>();
    const balances = new Map<string, number>(currencies.map((currency) => [currency, between(-2_000, 9_000)]));
    const fxRatesByDate: Record<string, Record<string, number>> = {};
    const names = ['AA', 'BB', 'CC', 'DD'].map((ticker, index) => ({ ticker, currency: currencies[index % 3], account: index % 2 ? 'Futu' : 'IB' }));
    names.forEach((entry) => quantities.set(entry.ticker, random() < 0.3 ? 0 : between(1, 50, 3)));
    const rows = (prices: number[]) => [
      ...names.flatMap((entry, index) => (quantities.get(entry.ticker)! > 0 ? [stock(quantities.get(entry.ticker)!, prices[index], { ticker: entry.ticker, name: entry.ticker, currency: entry.currency, accountSource: entry.account })] : [])),
      ...currencies.map((currency) => cash(balances.get(currency)!, { currency, ticker: `CASH-${currency}`, accountSource: 'Futu' })),
    ];
    const opening = snapshot(MONTH_START, rows(names.map(() => between(5, 300))), { fxRates: ratesOn() });
    const trades = Array.from({ length: Math.floor(random() * 8) }, (_, index) => {
      const entry = names[Math.floor(random() * 4)];
      const held = quantities.get(entry.ticker)!;
      const side = held > 0 && random() < 0.5 ? 'sell' as const : 'buy' as const;
      const quantity = side === 'sell' && random() < 0.4 ? held : side === 'sell' ? Number((held * random()).toFixed(3)) || held : between(1, 20, 3);
      const date = `2026-11-${String(2 + index * 3).padStart(2, '0')}`;
      const [price, fees] = [between(5, 300), between(0, 9)];
      fxRatesByDate[date] = ratesOn();
      quantities.set(entry.ticker, Number((held + (side === 'buy' ? quantity : -quantity)).toFixed(3)));
      balances.set(entry.currency, balances.get(entry.currency)! + (side === 'buy' ? -(quantity * price + fees) : quantity * price - fees));
      return trade(`t${index}`, side, quantity, price, date, { ticker: entry.ticker, name: entry.ticker, currency: entry.currency, accountSource: entry.account, fees, settlement: { accountSource: 'Futu', currency: entry.currency, amount: side === 'buy' ? -(quantity * price + fees) : quantity * price - fees } });
    });
    const closing = snapshot(MONTH_END, rows(names.map(() => between(5, 300))), { fxRates: ratesOn() });
    // 部分個案刻意遺漏一筆成交，核實不會被當作已完整解釋。
    const omitted = trades.length > 0 && random() < 0.3;
    const input = confirmAll(monthInput({ opening, closing, trades: omitted ? trades.slice(1) : trades, fxRatesByDate }));
    const result = checkInvariants(input);
    statuses[result.status] = (statuses[result.status] ?? 0) + 1;
    assert.equal(result.status, omitted ? 'partial' : 'reconciled', `第 ${round} 組`);
    if (!omitted) assert.equal(result.unresolvedCount, 0);
  }
  assert.ok(statuses.partial > 50 && statuses.reconciled > 200, JSON.stringify(statuses));
});
