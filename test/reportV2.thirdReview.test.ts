/**
 * 第三次獨立驗收後的補充測試：負債保存方式、還原方向及收市價證據。全部資料均為模擬。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closingEvents, debtIdentity, demoBorrowing, demoMorning, demoQuotes, demoSessions, demoTrades, midnightDemo } from '../preview/report-v2/midnightScenario.ts';
import { confirmAll, flow, MONTH_END, MONTH_START, monthInput, snapshot, stock } from '../preview/report-v2/scenarios.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import {
  borrowingEvent, buildMidnightValuation, cashFlowEvent, rebuildState, selectListedPrice, type BorrowingRecord, type PriceSeries,
} from '../src/lib/reportV2/midnight.js';
import { valueSnapshot } from '../src/lib/reportV2/valuation.js';
import type { PriceEvidence, SnapshotInput } from '../src/types/reportV2.ts';

const CUTOFF = Date.parse('2026-12-01T00:00:00+08:00');
const cloned = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

/** 六時快照的負債以指定方式保存，再加入一宗借還款，回傳零時結果。 */
function rebuiltDebt(stored: number, record: Partial<BorrowingRecord>, edit: (morning: SnapshotInput) => void = () => undefined) {
  const morning = demoMorning.closing();
  morning.holdings.find((row) => row.assetId === 'm-debt')!.price = stored;
  edit(morning);
  const original = cloned(morning);
  const events = [borrowingEvent({ ...demoBorrowing, ...record }, morning)];
  const valuation = buildMidnightValuation({ morning, cutoffDate: '2026-12-01', events, ...demoQuotes('closing') });
  assert.deepEqual(morning, original, '不可改寫原有快照');
  const price = (assetId: string) => valuation.snapshot.holdings.find((row) => row.assetId === assetId)?.price ?? null;
  const balance = buildMonthlyFactsV2({ ...midnightDemo().before, closing: valuation.snapshot }).balances.closing!;
  return { valuation, debt: price('m-debt'), cash: price('m-usd'), net: balance.netAssetsHKD, borrowing: balance.borrowingHKD };
}

/* ---------- 一、負債 ---------- */

test('負債：借入及還款、已反映及未反映，以正數或負數保存均得出相同的零時欠款及現金', () => {
  const late = '2026-12-01T03:00:00+08:00';
  const early = '2026-11-30T20:00:00+08:00';
  const cases: Array<[string, Partial<BorrowingRecord>, string, string]> = [
    ['零時後借入 500，快照已反映：欠款 1,500 還原為 1,000', { direction: 'borrow', at: late, reflected: true }, '-1000', '1597'],
    ['零時後還款 500，快照已反映：欠款 1,500 還原為 2,000', { direction: 'repay', at: late, reflected: true }, '-2000', '2597'],
    ['零時前借入 500，快照未反映：欠款補至 2,000', { direction: 'borrow', at: early, date: '2026-11-30', reflected: false }, '-2000', '2597'],
    ['零時前還款 500，快照未反映：欠款補至 1,000', { direction: 'repay', at: early, date: '2026-11-30', reflected: false }, '-1000', '1597'],
    ['零時前借入，快照已反映：不變', { direction: 'borrow', at: early, date: '2026-11-30', reflected: true }, '-1500', '2097'],
    ['零時後借入，快照未反映：不變', { direction: 'borrow', at: late, reflected: false }, '-1500', '2097'],
  ];
  for (const [name, record, debt, cash] of cases) {
    const [negative, positive] = [rebuiltDebt(-1_500, record), rebuiltDebt(1_500, record)];
    assert.deepEqual([negative.valuation.complete, negative.debt, negative.cash], [true, debt, cash], name);
    assert.deepEqual(positive, negative, `${name}（以正數保存）`);
    assert.equal(positive.borrowing, String(Number(debt) * -7.8), name);
  }
});

test('負債：剛好清還可以為零；過度沖回即標示不完整，兩種保存方式相同', () => {
  for (const sign of [1, -1]) {
    const cleared = rebuiltDebt(sign * 500, { amount: 500 });
    assert.deepEqual([cleared.valuation.complete, cleared.debt, cleared.borrowing], [true, '0', '0']);
    const over = rebuiltDebt(sign * 500, { amount: 500.01 });
    assert.deepEqual([over.valuation.complete, over.debt, over.net], [false, null, null]);
    assert.deepEqual(over.valuation.missing, [{ item: '示範融資', reason: 'liability_over_reversed' }]);
  }
});

test('負債：方向或金額不明、沒有標明為負債，均不猜測；毋須倒推者不受影響', () => {
  for (const record of [{ direction: null }, { amount: null }, { amount: 0 }, { amount: -500 }, { amount: '五百' }]) {
    const { valuation, debt, cash, net } = rebuiltDebt(-1_500, record);
    assert.deepEqual([valuation.complete, debt, cash, net, valuation.trace[0].reason], [false, null, null, null, 'direction_unknown'], JSON.stringify(record));
  }
  assert.equal(rebuiltDebt(-1_500, { direction: null, reflected: false }).valuation.complete, true, '零時後發生而快照未反映，與結果無關');
  // 事件稱為負債，但快照只當作一般項目：正負號的意思不明。
  const unmarked = rebuiltDebt(1_500, {}, (morning) => { delete morning.holdings.find((row) => row.assetId === 'm-debt')!.isLiability; });
  assert.deepEqual([unmarked.valuation.complete, unmarked.net, unmarked.valuation.trace[0].reason], [false, null, 'account_not_identified']);
  const { isLiability: _marked, ...plain } = debtIdentity;
  assert.equal(rebuiltDebt(-1_500, { liability: plain }).valuation.complete, false);
});

test('負債：辨認規則與快照估值一致；一般現金的正負號原樣保留', () => {
  const base = { name: '示範', accountSource: 'Crypto', currency: 'USD', quantity: 1, price: 300 };
  const rows = [
    { ...base, assetId: 'flagged', ticker: 'X', assetType: 'cash', isLiability: true }, { ...base, assetId: 'crypto_liabilities', ticker: 'Y', assetType: 'cash' },
    { ...base, assetId: 'by-ticker', ticker: 'CRYPTO-DEBT', assetType: 'crypto' }, { ...base, assetId: 'cash', ticker: 'CASH', assetType: 'cash' },
    { ...base, assetId: 'overdraft', ticker: 'CASH', assetType: 'cash', price: -20 },
  ];
  const prices = Object.fromEntries(rebuildState(rows, [], CUTOFF).holdings.map((row) => [row.assetId, row.price]));
  assert.deepEqual(prices, { flagged: '-300', crypto_liabilities: '-300', 'by-ticker': '-300', cash: '300', overdraft: '-20' });
  const { balance } = valueSnapshot(snapshot(MONTH_END, rows, { fxRates: { HKD: 1, USD: 1 } }), CUTOFF, '期末');
  assert.deepEqual([balance.borrowingHKD, balance.negativeCashHKD, balance.positiveAssetsHKD], ['900', '20', '300']);
});

test('資金流水：類型不明、金額無效、未分類的調整或未能對應負債的借還款，須倒推時一律標示不完整', () => {
  const morning = demoMorning.closing();
  const run = (type: string, amount: number | null, options = {}) => {
    const event = cashFlowEvent({ ...flow('f', type, 0, '2026-12-01', { effectiveAt: '2026-12-01T01:00:00+08:00', ...options }), amount }, { ...morning, includedFlowEventIds: ['f'] }, CUTOFF)!;
    const state = rebuildState(morning.holdings, [event], CUTOFF);
    return [state.trace[0].reason, state.holdings.find((row) => row.assetId === 'm-hkd')!.price];
  };
  assert.deepEqual(run('deposit', 100), [null, '39900']);
  assert.deepEqual(run('withdrawal', 100), [null, '40100']);
  assert.deepEqual(run('adjustment', -100, { classification: 'fee' }), [null, '40100']);
  for (const [type, amount, options] of [['transfer', 100, {}], ['deposit', null, {}], ['deposit', -100, {}], ['withdrawal', 0, {}], ['adjustment', 100, {}]] as const) {
    assert.deepEqual(run(type, amount, options), ['direction_unknown', null], `${type} ${amount}`);
  }
  assert.equal(run('deposit', 100, { classification: 'borrowing' })[0], 'account_not_identified', '只有現金一方，不可只還原一半');
  // 沒有日期的紀錄不可悄悄略過。
  const undated = cashFlowEvent({ ...flow('g', 'deposit', 100, '2026-12-01'), date: null }, morning, CUTOFF)!;
  assert.equal(rebuildState(morning.holdings, [undated], CUTOFF).trace[0].reason, 'event_time_unknown');
});

/* ---------- 二、收市價證據 ---------- */

const SUNDAY = Date.parse('2026-11-01T00:00:00+08:00');
const listed = (extra: Partial<PriceSeries>) => selectListedPrice({ source: '模擬', currency: 'USD', bars: [], closes: [], ...extra }, demoSessions.USD, SUNDAY);

test('收市價：按日期列出的日線紀錄優先；沒有證明的報價只另列原價及原時間，不進入估值', () => {
  const latestQuote = { price: 111, at: Date.parse('2026-10-30T18:00:00-04:00') };
  const recorded = listed({ closes: [{ date: '2026-10-30', close: 48 }], latestQuote });
  assert.deepEqual(recorded.ok && [recorded.price, recorded.priceAsOf], ['48', '2026-10-31T04:00:00+08:00']);
  const unproven = listed({ latestQuote });
  assert.deepEqual(unproven, { ok: false, reason: 'close_not_proven', estimate: { price: '111', currency: 'USD', quotedAt: '2026-10-31T06:00:00+08:00', source: '模擬' } });
  // 截止後才發佈，或收市前的報價，即使自稱是收市價亦不可用。
  for (const at of ['2026-10-30T15:59:59-04:00', '2026-11-01T00:00:01+08:00']) {
    assert.deepEqual(listed({ latestQuote: { price: 111, at: Date.parse(at), officialCloseDate: '2026-10-30' } }), { ok: false, reason: 'no_close_for_session' });
  }
  const morning = demoMorning.opening();
  const good = demoQuotes('opening');
  const valuation = buildMidnightValuation({ morning, cutoffDate: '2026-11-01', events: [], ...good, quotes: { ...good.quotes, 'DEMO-US|USD': unproven } });
  assert.equal(valuation.complete, false);
  assert.deepEqual(valuation.missing, [{ item: 'DEMO-US', reason: 'close_not_proven', estimate: (unproven as { estimate: unknown }).estimate }]);
  assert.equal(valuation.snapshot.holdings.find((row) => row.assetId === 'm-us')!.price, null);
});

test('收市價：月報核對報價時間時，盤後或翌日的無證明報價不可代表收市價；有收市證據者照常採用', () => {
  const evidence = (basis: PriceEvidence['basis']): PriceEvidence => ({ source: '示範', basis, lastSessionDate: '2026-11-30' });
  const formal = (priceAsOf: string, priceEvidence?: PriceEvidence) => buildMonthlyFactsV2(confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(1, 100)]), closing: snapshot(MONTH_END, [stock(1, 110, { priceAsOf, priceEvidence })]),
  }))).performance.formalMonth;
  for (const time of ['16:00:00', '16:08:00', '16:30:00']) assert.equal(formal(`2026-11-30T${time}+08:00`).value, '0.1', time);
  for (const time of ['16:31:00', '18:00:00', '23:59:59']) {
    assert.deepEqual([formal(`2026-11-30T${time}+08:00`).value, formal(`2026-11-30T${time}+08:00`).reasons], [null, ['close_not_proven']], time);
    assert.equal(formal(`2026-11-30T${time}+08:00`, evidence('last_trade')).value, null, '成交紀錄不等於收市價');
    assert.equal(formal(`2026-11-30T${time}+08:00`, evidence('last_close')).value, '0.1', '來源列明是該日收市價');
  }
});

test('端到端：負債改以正數保存，整份零時月報與負數保存完全相同', () => {
  const run = (sign: number) => {
    const morning = demoMorning.closing();
    morning.holdings.find((row) => row.assetId === 'm-debt')!.price = sign * 1_500;
    const closing = buildMidnightValuation({ morning, cutoffDate: '2026-12-01', events: closingEvents(morning, demoTrades()), ...demoQuotes('closing') });
    return buildMonthlyFactsV2(confirmAll({ ...midnightDemo().after, closing: closing.snapshot }));
  };
  assert.deepEqual(run(1), run(-1));
});
