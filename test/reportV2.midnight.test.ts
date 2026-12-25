/**
 * 成交時間欄位及零時估值重建的測試。全部資料均為模擬，不連接資料庫或外部網站。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  demoMorning, demoQuotes, demoSessions, demoTrade, demoTrades, demoTradesWithoutTime, midnightDemo,
} from '../preview/report-v2/midnightScenario.ts';
import { buildPublicTransactions } from '../server/portfolioTransactionsPublic.js';
import { portfolioWriteInput } from '../server/portfolioMcpWrites.js';
import {
  buildTradeExecution, describeExecution, executionDraft, parseTradeExecution,
} from '../src/lib/portfolio/tradeExecution.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import {
  buildMidnightValuation, cashFlowEvent, occurredBefore, rebuildState, selectContinuousPrice, selectListedPrice, tradeEvent, type PriceBar,
} from '../src/lib/reportV2/midnight.js';
import { flow, stock } from '../preview/report-v2/scenarios.ts';

const ms = (at: string) => Date.parse(at);
const CUTOFF = ms('2026-12-01T00:00:00+08:00');
const MINUTE = 60_000;

/* ---------- 成交時間、時區及來源 ---------- */

test('成交資料：全部留空即為不詳，不會以日期、登記時間或預設時區補上', () => {
  assert.equal(buildTradeExecution({ date: '2026-11-30' }), null);
  assert.equal(buildTradeExecution({ localTime: ' ', timeZone: 'America/New_York', source: '', date: '2026-11-30' }), null, '只選了時區不算有時間');
  assert.throws(() => buildTradeExecution({ source: '成交單', date: '2026-11-30' }), /一併填寫成交時間/);
  assert.throws(() => buildTradeExecution({ localTime: '2026-11-30T11:00', date: '2026-11-30' }), /須選擇時區/);
  assert.deepEqual(executionDraft(undefined), { localTime: '', timeZone: '', source: '' });
});

test('成交資料：按當地時間及時區保存，香港零時前後一秒可以分辨', () => {
  const at = (localTime: string, date = '2026-11-30') => buildTradeExecution({ localTime, timeZone: 'America/New_York', source: '成交單', date })!;
  assert.deepEqual(at('2026-11-30T10:59:59'), { at: '2026-11-30T10:59:59-05:00', timeZone: 'America/New_York', source: '成交單' });
  assert.equal(ms(at('2026-11-30T10:59:59').at), CUTOFF - 1_000);
  assert.equal(ms(at('2026-11-30T11:00:00').at), CUTOFF);
  assert.equal(at('2026-07-01T11:00', '2026-07-01').at, '2026-07-01T11:00:00-04:00', '夏令時間');
  assert.equal(at('2026-11-30T11:30', '2026-12-01').at, '2026-11-30T11:30:00-05:00', '交易日期可按香港日期填寫');
  assert.throws(() => at('2026-11-30T11:30', '2026-12-02'), /與交易日期不符/);
  assert.throws(() => at('2026-02-31T11:30', '2026-02-28'), /格式無效/);
  // 夏令時間結束當晚一時半出現兩次，開始當晚二時半並不存在，兩者均不可猜測。
  assert.throws(() => at('2026-11-01T01:30', '2026-11-01'), /未能確定/);
  assert.throws(() => at('2026-03-08T02:30', '2026-03-08'), /未能確定/);
  assert.deepEqual(executionDraft(at('2026-11-30T10:59:59')), { localTime: '2026-11-30T10:59:59', timeZone: 'America/New_York', source: '成交單' });
  assert.equal(describeExecution(at('2026-11-30T10:59')), '成交於 2026-11-30 10:59:00（紐約時間）｜來源：成交單');
});

test('成交資料：舊紀錄讀取結果與以往完全相同；格式不符者視為不詳', () => {
  const data = { recordType: 'trade', transactionType: 'buy', assetId: 'a', symbol: 'DEMO-US', date: '2026-11-30', quantity: 1, price: 50, currency: 'USD', createdAt: '2026-12-01T09:00:00Z' };
  const read = (extra: Record<string, unknown>) => buildPublicTransactions([{ id: 't', data: { ...data, ...extra } }], [], { days: 30, startDate: '2026-11-01', endDate: '2026-12-31', symbol: '' })[0];
  const legacy = read({});
  assert.equal('execution' in legacy, false);
  assert.deepEqual(read({ execution: { at: '2026-11-30', timeZone: 'America/New_York' } }), legacy, '沒有時區偏移');
  assert.deepEqual(read({ execution: { at: '2026-11-30T10:59:00-05:00', timeZone: 'Mars' } }), legacy);
  const execution = { at: '2026-11-30T10:59:00-05:00', timeZone: 'America/New_York', source: '成交單' };
  assert.deepEqual(read({ execution }), { ...legacy, execution });
  assert.equal(parseTradeExecution(null), undefined);
});

test('成交資料：外部寫入介面屬選填；沒有時區偏移、未支援時區或多餘欄位一律拒絕', () => {
  const trade = { action: 'create_trade', symbol: 'AAPL', accountSource: 'IB', transactionType: 'buy', date: '2026-11-30', currency: 'USD', quantity: 1, price: 50, fees: 0 };
  const accepts = (execution?: unknown) => portfolioWriteInput.safeParse(execution === undefined ? trade : { ...trade, execution }).success;
  assert.equal(accepts(), true);
  assert.equal(accepts({ at: '2026-11-30T10:59:00-05:00', timeZone: 'America/New_York', source: '成交單' }), true);
  assert.equal(accepts({ at: '2026-11-30T10:59:00', timeZone: 'America/New_York' }), false);
  assert.equal(accepts({ at: '2026-11-30T10:59:00-05:00', timeZone: 'Europe/Paris' }), false);
  assert.equal(accepts({ at: '2026-11-30T10:59:00-05:00' }), false);
  assert.equal(accepts({ at: '2026-11-30T10:59:00-05:00', timeZone: 'America/New_York', guessed: true }), false);
});

/* ---------- 截止前的有效價格 ---------- */

const bar = (startMinute: number, close: number | null, volume = 10, length = 1): PriceBar => ({ startAt: CUTOFF + startMinute * MINUTE, endAt: CUTOFF + (startMinute + length) * MINUTE, close, volume });
const usSeries = (bars: PriceBar[], extra = {}) => ({ source: '模擬', currency: 'USD', bars, closes: [{ date: '2026-11-30', close: 99 }], ...extra });
const pick = (bars: PriceBar[], extra = {}) => selectListedPrice(usSeries(bars, extra), demoSessions.USD, CUTOFF);

test('零時價格：開市時採用截止前最後有效成交；截止後及跨越截止的價格線一律不用', () => {
  const chosen = pick([bar(-2, 48), bar(-1, 50), bar(0, 51), bar(1, 52)]);
  assert.deepEqual(chosen, {
    ok: true, price: '50', currency: 'USD', priceAsOf: '2026-11-30T23:59:00+08:00',
    evidence: { source: '模擬', basis: 'last_trade', coversUntil: '2026-12-01T00:00:00+08:00', lastSessionDate: '2026-11-30' },
  });
  assert.deepEqual(pick([bar(-10, 47, 10, 5), bar(-3, 60, 10, 5)]), { ok: false, reason: 'cutoff_inside_bar' }, '跨越零時的線可能藏有最後成交，不可用，亦不可退用更早的 47');
  assert.equal((pick([bar(-10, 47, 10, 5), bar(-3, 60, 0, 5)]) as { price: string }).price, '47', '跨越零時但沒有成交的線不影響結果');
  assert.equal((pick([bar(-3, 49), bar(-2, null), bar(-1, 50, 0)]) as { price: string }).price, '49', '沒有成交或缺價的線不算有效成交');
  assert.deepEqual(pick([bar(0, 51)]), { ok: false, reason: 'no_trade_before_cutoff' }, '開市時沒有成交，不可改用當日稍後的收市價 99');
  assert.deepEqual(pick([bar(-1, 50)], { splitTimes: [CUTOFF + 9 * 3_600_000] }), { ok: false, reason: 'split_after_cutoff' });
});

test('零時價格：休市採用最近收市；停牌或缺資料不會當作休市；交易日無法證實即留空', () => {
  const sunday = ms('2026-11-01T00:00:00+08:00');
  const series = (closes: Array<{ date: string; close: number | null }>) => ({ source: '模擬', currency: 'USD', bars: [], closes });
  const closed = selectListedPrice(series([{ date: '2026-10-29', close: 47 }, { date: '2026-10-30', close: 48 }]), demoSessions.USD, sunday);
  assert.ok(closed.ok);
  assert.deepEqual([closed.price, closed.priceAsOf, closed.evidence.basis, closed.evidence.lastSessionDate], ['48', '2026-10-31T04:00:00+08:00', 'last_close', '2026-10-30']);
  assert.deepEqual(selectListedPrice(series([{ date: '2026-10-29', close: 47 }]), demoSessions.USD, sunday), { ok: false, reason: 'no_close_for_session' });
  assert.deepEqual(selectListedPrice(series([{ date: '2026-10-30', close: 48 }]), [], sunday), { ok: false, reason: 'market_session_unknown' });
  // 感恩節：市場基準證實二十六日沒有開市，採用二十五日收市價。
  const holiday = selectListedPrice(series([{ date: '2026-11-25', close: 70 }]), [
    { date: '2026-11-25', openAt: ms('2026-11-25T09:30:00-05:00'), closeAt: ms('2026-11-25T16:00:00-05:00') },
    { date: '2026-11-27', openAt: ms('2026-11-27T09:30:00-05:00'), closeAt: ms('2026-11-27T13:00:00-05:00') },
  ], ms('2026-11-27T00:00:00+08:00'));
  assert.deepEqual(holiday.ok && [holiday.price, holiday.evidence.basis], ['70', 'last_close']);
  // 日線漏列收市價時，只接受來源列明是該日收市價、並在截止前發佈的報價；原價及原發佈時間照樣保存。
  const missingClose = (price: number, at: string, officialCloseDate: string | null = '2026-10-30') =>
    selectListedPrice({ ...series([{ date: '2026-10-30', close: null }]), latestQuote: { price, at: ms(at), officialCloseDate } }, demoSessions.USD, sunday);
  assert.deepEqual(missingClose(48.5, '2026-10-30T16:00:01-04:00'), {
    ok: true, price: '48.5', currency: 'USD', priceAsOf: '2026-10-31T04:00:01+08:00',
    evidence: { source: '模擬', basis: 'last_close', coversUntil: '2026-10-31T04:00:00+08:00', lastSessionDate: '2026-10-30', publishedAt: '2026-10-31T04:00:01+08:00' },
  });
  // 同一報價如沒有證明，或列明屬另一交易日，即使只遲一秒亦只可另列參考。
  for (const proof of [null, '2026-10-29']) assert.deepEqual(missingClose(48.5, '2026-10-30T16:00:01-04:00', proof), {
    ok: false, reason: 'close_not_proven', estimate: { price: '48.5', currency: 'USD', quotedAt: '2026-10-31T04:00:01+08:00', source: '模擬' },
  });
  for (const at of ['2026-10-30T15:59:59-04:00', '2026-11-01T00:00:01+08:00']) assert.deepEqual(missingClose(48.5, at), { ok: false, reason: 'no_close_for_session' }, at);
  assert.deepEqual(selectContinuousPrice({ source: '模擬', currency: 'USD', closes: [], bars: [bar(0, 5)] }, CUTOFF), { ok: false, reason: 'no_price_before_cutoff' });
});

/* ---------- 零時當刻的數量、現金及負債 ---------- */

test('事件歸屬：零時正屬新月份；只有日期的美股成交在截止前一日無法判斷，港股及日股可以', () => {
  const at = (value: string) => occurredBefore({ at: value, date: '2026-11-30', dateZones: [] }, CUTOFF);
  assert.deepEqual([at('2026-11-30T23:59:59+08:00'), at('2026-12-01T00:00:00+08:00')], [true, false]);
  const byDate = (currency: string, date: string, assetType = 'stock') =>
    occurredBefore(tradeEvent(demoTrade('x', { currency, date, assetType: assetType as 'stock' }), demoMorning.closing())!, CUTOFF);
  assert.deepEqual(['2026-11-29', '2026-11-30', '2026-12-01'].map((date) => byDate('USD', date)), [true, null, false]);
  assert.deepEqual(['2026-11-30', '2026-12-01'].map((date) => byDate('HKD', date)), [true, false]);
  assert.deepEqual(['2026-11-30', '2026-12-01'].map((date) => byDate('JPY', date)), [true, false]);
  assert.equal(byDate('USD', '2026-11-30', 'crypto'), null);
});

test('還原狀態：六種情況按規則處理，次序及重複事件不影響結果', () => {
  const { closing } = midnightDemo();
  assert.deepEqual(Object.fromEntries(closing.trace.map((entry) => [entry.id, entry.action])), {
    'm-t-kept': 'kept', 'm-t-late-buy': 'reversed', 'm-t-late-sell': 'reversed', 'm-t-backfill': 'added', 'm-t-next': 'ignored',
    'm-deposit-late': 'reversed', 'm-borrow-late': 'reversed',
  });
  const state = Object.fromEntries(closing.snapshot.holdings.map((row) => [row.assetId, [row.quantity, row.price]]));
  assert.deepEqual(state, {
    'm-us': ['120', '50'], 'm-etf': ['50', '32'], 'm-hk': ['1000', '21'], 'm-jp': ['200', '1600'], 'm-coin': ['5', '420'],
    'm-usd': [1, '1008'], 'm-hkd': [1, '30000'], 'm-debt': [1, '-1000'],
  });
  assert.deepEqual(closing.snapshot.includedFlowEventIds, [], '零時後的入金不屬於這次估值');
  const reordered = midnightDemo({ trades: [...demoTrades().reverse(), demoTrades()[1]] });
  assert.deepEqual(new Map(reordered.closing.snapshot.holdings.map((row) => [row.assetId, row])), new Map(closing.snapshot.holdings.map((row) => [row.assetId, row])));
});

test('端到端：同一批模擬資料，六時快照留空正式回報；零時估值完整後得出 +4.1469%，與獨立計算一致', () => {
  const { before, after, usable } = midnightDemo();
  assert.equal(usable, true);
  const morning = buildMonthlyFactsV2(before);
  assert.equal(morning.performance.formalMonth.value, null);
  assert.ok(morning.performance.formalMonth.reasons.includes('valuation_off_boundary'));
  const facts = buildMonthlyFactsV2(after);
  // 獨立計算：美元項目按 7.78 及 7.80，日圓按 0.051 及 0.052。
  const opening = (100 * 48 + 50 * 30 + 5 * 400 + 2_000 - 1_000) * 7.78 + 1_000 * 20 + 200 * 1_500 * 0.051 + 30_000;
  const closing = (120 * 50 + 50 * 32 + 5 * 420 + 1_008 - 1_000) * 7.8 + 1_000 * 21 + 200 * 1_600 * 0.052 + 30_000;
  assert.ok(Math.abs(Number(facts.balances.opening!.netAssetsHKD) - opening) < 0.01);
  assert.ok(Math.abs(Number(facts.balances.closing!.netAssetsHKD) - closing) < 0.01);
  assert.deepEqual([facts.balances.opening!.netAssetsHKD, facts.balances.closing!.netAssetsHKD], ['137654', '143362.4']);
  assert.deepEqual([facts.balances.opening!.alignmentReasons, facts.balances.closing!.alignmentReasons], [[], []]);
  assert.deepEqual(facts.performance.formalMonth.reasons, []);
  assert.ok(Math.abs(Number(facts.performance.formalMonth.value) - (closing / opening - 1)) < 1e-9);
  assert.equal(facts.performance.formalMonth.method, 'time_weighted');
  assert.equal(facts.performance.investmentResultHKD, '5708.4');
  assert.equal(facts.balances.closing!.borrowingHKD, '7800');
});

test('不猜測：凌晨買入沒有成交時間，該證券及現金標示不完整，正式回報繼續留空', () => {
  const { closing, usable, after, before } = midnightDemo({ trades: demoTradesWithoutTime() });
  assert.equal(usable, false);
  assert.deepEqual(closing.trace.find((entry) => entry.id === 'm-t-late-buy'), { id: 'm-t-late-buy', label: '買入 DEMO-US', action: 'unresolved', reason: 'event_time_unknown' });
  assert.deepEqual(closing.snapshot.holdings.filter((row) => row.quantity === null).map((row) => row.assetId), ['m-us', 'm-usd']);
  assert.deepEqual(after, before, '不完整時沿用六時快照');
  assert.equal(buildMonthlyFactsV2(after).performance.formalMonth.value, null);
  // 即使有人直接採用這份不完整的估值，月報亦不會得出淨資產。
  assert.equal(buildMonthlyFactsV2({ ...before, closing: closing.snapshot }).balances.closing!.netAssetsHKD, null);
});

test('不猜測：快照已否反映不明、快照後曾改動、帳戶未能辨認及還原後為負數，一律標示不完整', () => {
  const morning = demoMorning.closing();
  const run = (options: Parameters<typeof demoTrade>[1], snapshotInput = morning) =>
    rebuildState(snapshotInput.holdings, [tradeEvent(demoTrade('t', options), snapshotInput)!], CUTOFF);
  const late = demoTrades()[1];
  assert.equal(run({ ...late, createdAt: undefined }).trace[0].reason, 'snapshot_inclusion_unknown');
  assert.equal(run({ ...late, createdAt: '2026-12-01T06:00:00+08:00' }).trace[0].reason, 'snapshot_inclusion_unknown', '與快照相隔數秒');
  assert.equal(run({ ...late, updatedAt: '2026-12-03T09:00:00+08:00' }).trace[0].reason, 'event_changed_after_snapshot');
  assert.equal(run({ ...demoTrades()[0], updatedAt: '2026-12-03T09:00:00+08:00' }).trace[0].action, 'kept', '毋須倒推者不受其後重算影響');
  const twoAccounts = { ...morning, holdings: [...morning.holdings, { ...morning.holdings.find((row) => row.assetId === 'm-usd')!, assetId: 'm-usd-2' }] };
  assert.deepEqual([run(late, twoAccounts).trace[0].reason, run(late, twoAccounts).unidentified], ['account_not_identified', 1]);
  assert.equal(run({ ...late, quantity: 1_000 }).holdings.find((row) => row.assetId === 'm-us')!.quantity, null);
  // 月底當日的入金沒有證據證明現金餘額已更新；較早日期沿用現有規則。
  const cutoffFlow = (date: string, options = {}) => cashFlowEvent(flow('d', 'deposit', 1, date, options), morning, CUTOFF)!.reflected;
  assert.deepEqual([cutoffFlow('2026-11-29'), cutoffFlow('2026-11-30'), cutoffFlow('2026-12-01'), cutoffFlow('2026-12-02')], [true, null, null, false]);
});

test('零時估值：價格、匯率缺失或遲於截止即不完整；快照不屬截止當日則拒絕重建', () => {
  const morning = demoMorning.closing();
  const build = (quotes: ReturnType<typeof demoQuotes>) => buildMidnightValuation({ morning, cutoffDate: '2026-12-01', events: [], ...quotes });
  const good = demoQuotes('closing');
  assert.equal(build(good).complete, true);
  const { 'DEMO-HK|HKD': removed, ...others } = good.quotes;
  assert.deepEqual(build({ ...good, quotes: others }).missing, [{ item: 'DEMO-HK', reason: 'price_not_supplied' }]);
  assert.ok(removed.ok);
  const lateQuote = { ...removed, priceAsOf: '2026-12-01T00:00:01+08:00' };
  assert.deepEqual(build({ ...good, quotes: { ...others, 'DEMO-HK|HKD': lateQuote } }).missing, [{ item: 'DEMO-HK', reason: 'price_after_boundary' }]);
  assert.deepEqual(build({ ...good, quotes: { ...others, 'DEMO-HK|HKD': { ...removed, currency: 'USD' } } }).missing, [{ item: 'DEMO-HK', reason: 'price_currency_differs' }]);
  assert.deepEqual(build({ ...good, fx: { USD: good.fx.USD } }).missing, [{ item: 'JPY 匯率', reason: 'price_not_supplied' }]);
  assert.throws(() => buildMidnightValuation({ morning, cutoffDate: '2026-11-30', events: [], ...good }), /只可由截止當日/);
  // 原本沒有列為完整的快照，即使補齊價格亦不會變成完整。
  assert.equal(buildMidnightValuation({ morning: { ...morning, missingAssetCount: 1 }, cutoffDate: '2026-12-01', events: [], ...good }).complete, false);
  // 未受影響的持倉數量原樣保留。
  assert.equal(rebuildState([stock(3, 7)], [], CUTOFF).holdings[0].quantity, '3');
});
