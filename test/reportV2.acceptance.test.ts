/** 規格書驗收清單第 01 至 12 及 15 項。所有資料均為模擬。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  caseA, caseAMorning, caseAUnverified, caseAWithTransfers, caseB, cash, confirmAll, flow, monthInput, MONTH_END, MONTH_START, snapshot, stock,
} from '../preview/report-v2/scenarios.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { buildCopyTextV2, buildReportSections, presentHKD, presentHolding } from '../src/lib/reportV2/present.ts';
import type { MonthlyFactsInput, ReportFactsV2 } from '../src/types/reportV2.ts';

const build = (input: MonthlyFactsInput) => buildMonthlyFactsV2(input);
const codes = (facts: ReportFactsV2) => facts.quality.issues.map((issue) => issue.code);
const near = (actual: string | null, expected: number, tolerance: number) => {
  assert.notEqual(actual, null);
  assert.ok(Math.abs(Number(actual) - expected) <= tolerance, `${actual} 應接近 ${expected}`);
};
const simple = (opening: number, closing: number, cashFlows: MonthlyFactsInput['cashFlows'], extra: Partial<MonthlyFactsInput> = {}) =>
  confirmAll(monthInput({ opening: snapshot(MONTH_START, [cash(opening)]), closing: snapshot(MONTH_END, [cash(closing)]), cashFlows, ...extra }));

test('驗收01：正值資產、負現金及貸款分開列示，分佈圖以正值資產為分母', () => {
  const facts = build(caseA());
  const closing = facts.balances.closing!;
  assert.equal(closing.positiveAssetsHKD, '110000');
  assert.equal(closing.negativeCashHKD, '200');
  assert.equal(closing.borrowingHKD, '4800');
  assert.equal(closing.liabilitiesHKD, '5000');
  assert.equal(closing.netAssetsHKD, '105000');
  near(facts.allocation.reduce((total, slice) => total + Number(slice.share), 0).toString(), 1, 1e-12);
  assert.equal(facts.allocation.reduce((total, slice) => total + Number(slice.valueHKD), 0), 110_000);
  assert.deepEqual(facts.liabilities.map((entry) => entry.kind).sort(), ['borrowing', 'negative_cash']);
});

test('驗收02：個案甲的變化、損益及修正迪茨估算', () => {
  const facts = build(caseA());
  const { performance, flows } = facts;
  assert.equal(performance.assetChangeHKD, '5000');
  assert.equal(performance.assetChangeRatio, '0.05');
  assert.equal(flows.status, 'verified');
  assert.equal(flows.calendarNetExternalHKD, '10000');
  assert.equal(performance.investmentResultHKD, '-5000');
  assert.equal(performance.estimatedMonth.denominatorHKD, '105000');
  near(performance.estimatedMonth.value, -0.04761905, 1e-8);
  // 入金前沒有估值，不可冒充正式回報。
  assert.equal(performance.formalMonth.value, null);
  assert.deepEqual(performance.formalMonth.reasons, ['valuation_missing_at_flow']);

  const transfers = build(caseAWithTransfers());
  assert.equal(transfers.flows.internalTransferCount, 2);
  assert.equal(transfers.flows.calendarNetExternalHKD, '10000');
  assert.equal(transfers.performance.investmentResultHKD, '-5000');
});

test('驗收02補充：早上六時的快照列出偏差，正式自然月回報留空但快照期間回報可用', () => {
  const facts = build(caseAMorning());
  assert.equal(facts.balances.opening!.offsetMinutes, 360);
  assert.equal(facts.balances.closing!.valuationAt, '2026-12-01T06:00:07+08:00');
  assert.equal(facts.quality.alignment, 'deviated');
  assert.equal(facts.performance.investmentResultHKD, '-5000');
  assert.equal(facts.performance.formalMonth.value, null);
  assert.ok(facts.performance.formalMonth.reasons.includes('valuation_off_boundary'));
  assert.notEqual(facts.performance.snapshotPeriod.value, null);
  near(facts.performance.estimatedMonth.value, -0.04761905, 1e-8);
  assert.ok(facts.performance.estimatedMonth.notes.includes('valuation_off_boundary'));
});

test('驗收03：快照齊全但流水未核實，列出差額 10,000 並留空損益及回報', () => {
  const facts = build(caseAUnverified());
  assert.equal(facts.quality.valuation, 'ok');
  assert.equal(facts.flows.status, 'unverified');
  assert.equal(facts.flows.differenceHKD, '10000');
  assert.deepEqual(facts.flows.days.map((day) => [day.date, day.ledgerHKD, day.snapshotHKD, day.snapshotStatus]), [['2026-11-15', '10000', '0', 'default_zero']]);
  const { performance } = facts;
  assert.equal(performance.investmentResultHKD, null);
  for (const entry of [performance.snapshotPeriod, performance.estimatedMonth, performance.formalMonth, performance.moneyWeighted]) {
    assert.equal(entry.value, null);
    assert.ok(entry.reasons.includes('flows_not_verified'));
  }
  assert.equal(performance.assetChangeHKD, '5000');
  assert.equal(performance.scenario?.investmentResultHKD, '-5000');
  // 沒有任何流水紀錄，同樣不能視為已證實沒有入金。
  const empty = build({ ...caseAUnverified(), cashFlows: [] });
  assert.equal(empty.flows.status, 'unverified');
  assert.equal(empty.performance.investmentResultHKD, null);
});

test('驗收04：同一識別碼只計一次；不同識別碼同額保留並提示複核', () => {
  const base = caseAUnverified();
  const replayed = build(confirmAll({ ...base, cashFlows: [base.cashFlows[0], { ...base.cashFlows[0] }, { ...base.cashFlows[0], id: 'mirror', source: '加密管理中心' }] }));
  assert.equal(replayed.flows.calendarNetExternalHKD, '10000');
  assert.equal(replayed.flows.duplicateRecordCount, 2);
  assert.equal(replayed.flows.entries.length, 1);

  const distinct = build(confirmAll({ ...base, cashFlows: [flow('x-1', 'deposit', 5_000, '2026-11-15'), flow('x-2', 'deposit', 5_000, '2026-11-15')] }));
  assert.equal(distinct.flows.calendarNetExternalHKD, '10000');
  assert.equal(distinct.flows.entries.length, 2);
  assert.deepEqual(distinct.quality.issues.find((issue) => issue.code === 'possible_duplicate')?.recordIds, ['x-1', 'x-2']);

  const conflict = build(confirmAll({ ...base, cashFlows: [base.cashFlows[0], { ...base.cashFlows[0], id: 'mirror', source: '加密管理中心', amount: 9_000 }] }));
  assert.equal(conflict.flows.status, 'needs_review');
  assert.equal(conflict.performance.investmentResultHKD, null);
  assert.ok(codes(conflict).includes('duplicate_conflict'));
});

test('驗收05：期初 1,000、提款 200、期末 850，外部資金 −200、損益 +50', () => {
  const facts = build(simple(1_000, 850, [flow('w', 'withdrawal', 200, '2026-11-10')]));
  assert.equal(facts.flows.calendarNetExternalHKD, '-200');
  assert.equal(facts.performance.assetChangeHKD, '-150');
  assert.equal(facts.performance.investmentResultHKD, '50');
});

test('驗收06：內部轉帳 500 另付手續費 2，外部資金為零、淨值減少 2', () => {
  const accounts = (first: number, second: number) => [cash(first, { accountSource: 'Futu' }), cash(second, { accountSource: 'IB' })];
  const input = (cashFlows: MonthlyFactsInput['cashFlows']) => confirmAll(monthInput({
    opening: snapshot(MONTH_START, accounts(1_000, 100)), closing: snapshot(MONTH_END, accounts(498, 600)), cashFlows,
  }));
  const incoming = flow('in', 'deposit', 500, '2026-11-12', { accountSource: 'IB', transferGroupId: 't' });
  const separateFee = build(input([
    flow('out', 'withdrawal', 500, '2026-11-12', { accountSource: 'Futu', transferGroupId: 't' }), incoming,
    flow('fee', 'withdrawal', 2, '2026-11-12', { accountSource: 'Futu', transferGroupId: 't', classification: 'fee' }),
  ]));
  const impliedFee = build(input([flow('out', 'withdrawal', 502, '2026-11-12', { accountSource: 'Futu', transferGroupId: 't' }), incoming]));
  for (const facts of [separateFee, impliedFee]) {
    assert.equal(facts.flows.status, 'verified');
    assert.equal(facts.flows.calendarNetExternalHKD, '0');
    assert.equal(facts.flows.internalTransferFeesHKD, '2');
    assert.equal(facts.performance.assetChangeHKD, '-2');
    assert.equal(facts.performance.investmentResultHKD, '-2');
  }
  const unpaired = build(input([incoming]));
  assert.equal(unpaired.flows.status, 'needs_review');
  assert.equal(unpaired.performance.investmentResultHKD, null);
});

test('驗收07：月份含首不含尾，已計入期初估值的資金不會重複扣除', () => {
  const first = flow('first-second', 'deposit', 100, '2026-11-01', { effectiveAt: '2026-11-01T00:00:00+08:00' });
  const next = flow('next-month', 'withdrawal', 40, '2026-12-01', { effectiveAt: '2026-12-01T00:00:00+08:00' });
  const facts = build(simple(1_000, 1_100, [first, next]));
  assert.equal(facts.flows.calendarNetExternalHKD, '100');
  assert.deepEqual(facts.flows.entries.map((entry) => [entry.id, entry.inCalendarMonth, entry.inValuationWindow]), [['first-second', true, true], ['next-month', false, false]]);
  assert.equal(facts.performance.investmentResultHKD, '0');

  // 以世界協調時間登記的同一時刻，仍按香港日期歸屬。
  const utc = build(simple(1_000, 1_100, [{ ...first, date: '2026-10-31', effectiveAt: '2026-10-31T16:00:00Z' }]));
  assert.equal(utc.flows.calendarNetExternalHKD, '100');

  const included = build(confirmAll(monthInput({
    opening: snapshot(MONTH_START, [cash(1_100)], { includedFlowEventIds: ['first-second'] }), closing: snapshot(MONTH_END, [cash(1_100)]), cashFlows: [first],
  })));
  assert.equal(included.flows.windowNetExternalHKD, '0');
  assert.equal(included.performance.investmentResultHKD, '0');
  assert.equal(included.performance.estimatedMonth.value, '0');
  assert.ok(codes(included).includes('included_in_opening'));

  // 早上六時的期初快照已包含零時入金，亦不可再扣一次。
  const morning = build(confirmAll(monthInput({
    opening: snapshot('2026-11-01T06:00:00+08:00', [cash(1_100)]), closing: snapshot(MONTH_END, [cash(1_100)]), cashFlows: [first],
  })));
  assert.equal(morning.performance.investmentResultHKD, '0');
  // 同日但時間不明，必須先確認。
  const unknown = build(confirmAll(monthInput({
    opening: snapshot('2026-11-01T06:00:00+08:00', [cash(1_100)]), closing: snapshot(MONTH_END, [cash(1_100)]), cashFlows: [{ ...first, effectiveAt: null }],
  })));
  assert.ok(codes(unknown).includes('boundary_time_unknown'));
  assert.equal(unknown.performance.investmentResultHKD, null);
});

test('驗收08：三種幣別各自準確，來回切換不會漂移', () => {
  const facts = build(caseB());
  const rates = facts.balances.closing!.fxRates;
  const holding = facts.holdings[0];
  const expected = { USD: 'USD 500.00', HKD: 'HKD 3,900.00', JPY: 'JPY 75,000' } as const;
  for (let round = 0; round < 50; round += 1) {
    for (const currency of ['HKD', 'USD', 'JPY'] as const) {
      assert.equal(presentHolding(holding, currency, rates), expected[currency]);
      assert.equal(presentHKD(facts.balances.closing!.netAssetsHKD, currency, rates), expected[currency]);
    }
  }
  assert.match(buildCopyTextV2(facts, '', 'JPY'), /期末淨資產：JPY 75,000/);
});

test('驗收09：歷史匯率缺失只影響該幣別，即時匯率及清倉不改變歷史', () => {
  const facts = build(caseB({ HKD: 1, USD: 7.8 }));
  const rates = facts.balances.closing!.fxRates;
  assert.equal(presentHolding(facts.holdings[0], 'JPY', rates), '無法換算');
  assert.equal(presentHKD(facts.balances.closing!.netAssetsHKD, 'JPY', rates), '無法換算');
  assert.equal(presentHolding(facts.holdings[0], 'HKD', rates), 'HKD 3,900.00');
  assert.equal(presentHolding(facts.holdings[0], 'USD', rates), 'USD 500.00');
  const balances = buildReportSections(facts, 'JPY').find((section) => section.key === 'balances')!;
  assert.ok(balances.lines.filter((line) => line.key !== 'openingNet').every((line) => line.value === '無法換算'));

  // 事實資料一經建立便不再依賴即時匯率；重新載入後逐字相同。
  const reloaded = JSON.parse(JSON.stringify(facts)) as ReportFactsV2;
  assert.equal(buildCopyTextV2(reloaded, '', 'USD'), buildCopyTextV2(facts, '', 'USD'));
  for (const invalid of [0, -7.8, Number.NaN]) {
    assert.equal(presentHKD('100', 'USD', { USD: String(invalid) }), '無法換算');
  }
});

test('驗收10：入金前有估值時，時間加權 −1%，投資損益 −12', () => {
  const facts = build(simple(100, 198, [flow('d', 'deposit', 110, '2026-11-16', { effectiveAt: '2026-11-16T10:00:00+08:00' })], {
    valuations: [snapshot('2026-11-16T09:59:00+08:00', [cash(110)])],
  }));
  assert.equal(facts.performance.investmentResultHKD, '-12');
  assert.equal(facts.performance.snapshotPeriod.method, 'time_weighted');
  assert.equal(facts.performance.snapshotPeriod.value, '-0.01');
  assert.equal(facts.quality.alignment, 'aligned');
  assert.equal(facts.performance.formalMonth.value, '-0.01');
});

test('驗收11：三十日由 100 升至 101，資金加權只列期間 +1%，不作年化', () => {
  const facts = build(simple(100, 101, []));
  near(facts.performance.moneyWeighted.value, 0.01, 1e-10);
  assert.ok(facts.performance.moneyWeighted.notes.includes('not_annualized'));
  const line = buildReportSections(facts, 'HKD').flatMap((section) => section.lines).find((entry) => entry.key === 'moneyWeighted')!;
  assert.equal(line.value, '+1.00%');
  assert.match(line.note!, /不作年化/);
});

test('驗收12：分母非正或沒有唯一解時留空並列明原因', () => {
  const zero = build(simple(0, 100, []));
  assert.equal(zero.performance.assetChangeRatio, null);
  assert.equal(zero.performance.estimatedMonth.value, null);
  assert.ok(zero.performance.estimatedMonth.reasons.includes('denominator_not_positive'));
  assert.equal(zero.performance.moneyWeighted.value, null);
  assert.ok(zero.performance.moneyWeighted.reasons.length > 0);

  const negative = build(simple(-100, 100, [flow('d', 'deposit', 150, '2026-11-15')]));
  assert.equal(negative.performance.assetChangeRatio, null);
  assert.equal(negative.performance.estimatedMonth.value, null);
  assert.equal(negative.balances.opening!.netAssetsHKD, '-100');

  // 期間增長倍數可為 1、1.331 或 1.728，三者均符合現金流，不可任選其一。
  const multiple = build(simple(100, 132, [flow('w', 'withdrawal', 330, '2026-11-10'), flow('d', 'deposit', 362, '2026-11-20')]));
  assert.equal(multiple.performance.moneyWeighted.value, null);
  assert.deepEqual(multiple.performance.moneyWeighted.reasons, ['irr_no_unique_solution']);
  // 其他指標仍可計算，不受影響。
  assert.equal(multiple.performance.investmentResultHKD, '0');
});

test('驗收15：歷史上分存兩個帳戶的同一資產合併為一行，並保留原始筆數及來源', () => {
  const facts = build(caseB());
  assert.equal(facts.holdings.length, 1);
  assert.equal(facts.holdings[0].quantity, '10');
  assert.equal(facts.holdings[0].rawRowCount, 2);
  assert.equal(facts.counts.rawRows, 2);
  assert.equal(facts.counts.mergedHoldings, 1);
  assert.deepEqual(facts.holdings[0].accounts.map((account) => [account.accountSource, account.quantity, account.valueLocal]), [['Futu', '4', '200'], ['IB', '6', '300']]);
});
