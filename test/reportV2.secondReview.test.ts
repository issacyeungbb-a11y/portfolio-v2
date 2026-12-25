/**
 * 第二次獨立驗收後的補充測試（2026 年 12 月 25 日）。
 * 對應附件 05、06、08、16 至 20 列明的補測；全部資料均為模擬，外部網絡以替身攔截。
 */
import { withoutQueryTime } from '../scripts/reportV2TestClock.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { cash, confirmAll, flow, listed, MONTH_END, MONTH_START, monthInput, snapshot, stock } from '../preview/report-v2/scenarios.ts';
import { CLAUDE_ANALYZE_MODEL } from '../server/analysisModels.js';
import { buildGeneralQuestionSearchPrompt, runPortfolioAnalysisRequest } from '../server/analyzePortfolio.js';
import { buildSearchTargets, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.ts';
import { getMonthlyFlowReviewView, updateMonthlyReview } from '../server/monthlyReportV2.ts';
import { readFlowCapture } from '../server/portfolioSnapshotAdmin.ts';
import { readListingEvidence, toQuoteSymbol, verifiedPublicCode } from '../server/publicListing.ts';
import { getSearchSummaryPrompt } from '../server/scheduledAnalysis.ts';
import { GENERAL_TOPIC, publicSearchTopics, searchLimit } from '../server/searchPrivacy.ts';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { buildFlowCapture } from '../src/lib/reportV2/captureFields.ts';
import type { MonthlyFactsInput, PriceEvidence, SnapshotHoldingInput } from '../src/types/reportV2.ts';

const build = (input: MonthlyFactsInput) => buildMonthlyFactsV2(input);
const APP = 'portfolio/app';
const DAY = '2026-11-15';
const usd = (options: Record<string, unknown> = {}) => ({ id: 'f', type: 'deposit', currency: 'USD', amount: 100, ...options });
const outcome = (records: Parameters<typeof buildFlowCapture>[1], rates: Record<string, unknown> | null) => {
  const { status, netExternalFlowHKD } = buildFlowCapture(DAY, records, rates);
  return [status, netExternalFlowHKD];
};

/* ---------- 05 入帳匯率 ---------- */

test('補測05甲：入帳匯率優先；提款為負；無效匯率退回同日匯率；沒有任何有效匯率即待核對', () => {
  const rates = { HKD: 1, USD: 7.8 };
  assert.deepEqual(outcome([usd({ fxRateToHKD: 7.75 })], rates), ['ledger_recorded', 775]);
  assert.deepEqual(outcome([usd({ fxRateToHKD: 7.75 })], null), ['ledger_recorded', 775], '有明載匯率便毋須當日快照');
  assert.deepEqual(outcome([usd({ type: 'withdrawal', fxRateToHKD: 7.75 })], rates), ['ledger_recorded', -775]);
  assert.deepEqual(outcome([usd()], rates), ['ledger_recorded', 780]);
  for (const fxRateToHKD of [0, -7.75, 'abc', Number.NaN]) {
    assert.deepEqual(outcome([usd({ fxRateToHKD })], rates), ['ledger_recorded', 780], `無效匯率 ${fxRateToHKD}`);
    assert.deepEqual(outcome([usd({ fxRateToHKD })], null), ['unavailable', null], `無效匯率 ${fxRateToHKD}，沒有同日匯率`);
  }
  assert.deepEqual(outcome([usd()], { USD: 0 }), ['unavailable', null]);
  assert.deepEqual(outcome([usd({ amount: null })], rates), ['unavailable', null]);
  assert.deepEqual(outcome([usd(), { id: 'j', type: 'deposit', currency: 'JPY', amount: 1 }], rates), ['unavailable', null], '一筆不明，整日不可當作已知');
});

test('補測05乙：匯率數值不變但來源改變，快照摘要不同，月報的原有確認失效', () => {
  const digest = (record: Record<string, unknown>) => buildFlowCapture(DAY, [record as never], { USD: 7.8 }).digest;
  assert.notEqual(digest(usd()), digest(usd({ fxRateToHKD: 7.8 })));
  const month = (record: Record<string, unknown>, rates: Record<string, Record<string, number>> = { [DAY]: { USD: 7.8 } }) => monthInput({
    opening: snapshot(MONTH_START, [cash(10_000)]), closing: snapshot(MONTH_END, [cash(10_800)]),
    cashFlows: [flow('f', 'deposit', 100, DAY, { currency: 'USD', ...record })], fxRatesByDate: rates,
  });
  const confirmed = confirmAll(month({}));
  assert.equal(build(confirmed).performance.investmentResultHKD, '20');
  const changed = build({ ...confirmed, cashFlows: month({ fxRateToHKD: 7.8 }).cashFlows });
  assert.equal(changed.flows.status, 'stale');
  assert.equal(changed.performance.investmentResultHKD, null);
  // 憑證來源或日期改變，同樣須重新確認。
  const own = confirmAll(month({ fxRateToHKD: 7.75, fxRateSource: '銀行入帳通知', fxRateDate: DAY }));
  assert.equal(build(own).flows.status, 'verified');
  for (const change of [{ fxRateSource: '自行估計' }, { fxRateDate: '2026-11-14' }]) {
    assert.equal(build({ ...own, cashFlows: [{ ...own.cashFlows[0], ...change }] }).flows.status, 'stale', JSON.stringify(change));
  }
  const dated = build(confirmAll(month({ fxRateToHKD: 7.75, fxRateDate: '2026-11-13' })));
  assert.ok(dated.quality.issues.some((issue) => issue.code === 'flow_fx_date_differs'));
  const invalid = build(month({ fxRateToHKD: -1 }));
  assert.ok(invalid.quality.issues.some((issue) => issue.code === 'flow_fx_invalid'));
});

test('補測05丙：同一批流水，每日快照與月報核對得出相同入金；明載在另一日生效者不計入當日', () => {
  const rates = { HKD: 1, USD: 7.8, JPY: 0.052 };
  const records = [
    flow('a', 'deposit', 100, DAY, { currency: 'USD', fxRateToHKD: 7.75 }), flow('b', 'withdrawal', 30, DAY, { currency: 'USD' }),
    flow('c', 'deposit', 50_000, DAY, { currency: 'JPY' }), flow('d', 'deposit', 200, DAY),
    flow('e', 'deposit', 999, DAY, { effectiveAt: '2026-11-20T10:00:00+08:00' }), flow('g', 'deposit', 40, '2026-11-18', { effectiveAt: '2026-11-14T20:00:00Z' }),
    flow('h', 'withdrawal', 500, DAY, { classification: 'internal_transfer', transferGroupId: 't' }), flow('i', 'deposit', 500, DAY, { accountSource: 'IB', classification: 'internal_transfer', transferGroupId: 't' }),
  ];
  const captured = buildFlowCapture(DAY, records as never, rates);
  const facts = build(confirmAll(monthInput({ opening: snapshot(MONTH_START, [cash(1)]), closing: snapshot(MONTH_END, [cash(1)]), cashFlows: records, fxRatesByDate: { [DAY]: rates } })));
  const ofDay = facts.flows.entries.filter((entry) => entry.date === DAY && entry.classification === 'external');
  assert.equal(captured.netExternalFlowHKD, 775 - 234 + 2_600 + 200 + 40);
  assert.equal(ofDay.reduce((total, entry) => total + Number(entry.amountHKD), 0), captured.netExternalFlowHKD);
  assert.deepEqual(captured.rates!.find((entry) => entry.id === 'a'), { id: 'a', fxRate: '7.75', fxSource: 'record' });
});

test('補測05丁：每日快照只用流水當日的匯率；沒有當日快照或拍攝日期不符，不會改用翌日匯率', async () => {
  const day = (capturedAt: string, rate: number) => ({ date: DAY, capturedAt, fxRatesUsed: { HKD: 1, USD: rate, JPY: 0.05 }, holdings: [] });
  const seed = {
    [`${APP}/accountCashFlows/f`]: { type: 'deposit', currency: 'USD', amount: 100, date: DAY },
    [`${APP}/accountCashFlows/late`]: { type: 'deposit', currency: 'HKD', amount: 5, date: '2026-11-25', effectiveAt: '2026-11-14T20:00:00Z' },
    [`${APP}/portfolioSnapshots/daily-2026-11-16`]: { ...day('2026-11-16T06:00:05+08:00', 7.9), date: '2026-11-16' },
  };
  const { db, data } = memoryDb(seed);
  const run = async () => { const { date, status, netExternalFlowHKD } = await readFlowCapture('2026-11-16', db); return [date, status, netExternalFlowHKD]; };
  assert.deepEqual(await run(), [DAY, 'unavailable', null], '只有翌日匯率時待核對');
  data.set(`${APP}/portfolioSnapshots/daily-${DAY}`, day('2026-11-16T08:00:05+08:00', 7.9));
  assert.deepEqual(await run(), [DAY, 'unavailable', null], '名為當日、實為翌日拍攝的快照不算證據');
  data.set(`${APP}/portfolioSnapshots/daily-${DAY}`, day(`${DAY}T06:00:05+08:00`, 7.7));
  assert.deepEqual(await run(), [DAY, 'ledger_recorded', 775], '100 美元按當日 7.7 換算，另加在當日生效的 5 港元');
});

test('補測05戊：核對時可補充匯率、來源及日期；確認紀錄鎖定實際採用的匯率、來源、港元金額及日期', async () => {
  const now = () => Date.parse('2026-12-02T02:00:00Z');
  const daily = (date: string, balance: number) => ({ date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1 }, holdings: [{ assetId: 'c', symbol: 'CASH', name: '示範現金', assetType: 'cash', accountSource: 'Other', currency: 'HKD', quantity: 1, currentPrice: balance }] });
  const { db, data } = memoryDb({
    [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', 1_000), [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', 1_800),
    [`${APP}/accountCashFlows/usd`]: { accountSource: 'Other', type: 'deposit', amount: 100, currency: 'USD', date: DAY },
  });
  const annotate = (annotation: Record<string, unknown>, version = 0) => updateMonthlyReview('2026-11', { action: 'annotate', recordId: 'usd', annotation }, version, { db, now });
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db, now })).facts.flows.calendarNetExternalHKD, null, '沒有匯率時待核對');
  await assert.rejects(annotate({ fxRateSource: '銀行通知' }), /一併填寫匯率/);
  await assert.rejects(annotate({ fxRateToHKD: '7.75', fxRateDate: '2026-02-30' }), /匯率日期無效/);
  let view = await annotate({ fxRateToHKD: '7.75', fxRateSource: '銀行入帳通知', fxRateDate: DAY });
  assert.equal(view.facts.flows.calendarNetExternalHKD, '775');
  view = await updateMonthlyReview('2026-11', { action: 'confirm', accountSource: 'Other', digest: view.facts.flows.digestByAccount.Other }, 1, { db, now });
  assert.equal(view.facts.flows.status, 'verified');
  const saved = data.get(`${APP}/analysisSettings/report-v2-review-2026-11/history/v00002`) as any;
  const { date, fxRate, fxSource, fxEvidence, amountHKD } = saved.confirmation.evidence.records[0];
  assert.deepEqual([date, fxRate, fxSource, fxEvidence, amountHKD], [DAY, '7.75', 'record', { source: '銀行入帳通知', date: DAY }, '775']);
  assert.deepEqual(data.get(`${APP}/accountCashFlows/usd`), { accountSource: 'Other', type: 'deposit', amount: 100, currency: 'USD', date: DAY }, '原始流水不變');
});

/* ---------- 06 日期矛盾 ---------- */

test('補測06：期初或期末日期矛盾即停算損益及各項回報，資產數字及原因保留；正常六時估值照計', () => {
  const run = (opening: string, closing: string, dates: [string?, string?] = []) => build(confirmAll(monthInput({
    opening: snapshot(opening, [cash(10_000)], dates[0] ? { date: dates[0] } : {}), closing: snapshot(closing, [cash(10_800)], dates[1] ? { date: dates[1] } : {}),
    cashFlows: [flow('f', 'deposit', 780, DAY)],
  })));
  for (const dates of [['2026-10-31', undefined], [undefined, '2026-11-30']] as Array<[string?, string?]>) {
    const facts = run(MONTH_START, MONTH_END, dates);
    const { snapshotPeriod, estimatedMonth, formalMonth, moneyWeighted, scenario, investmentResultHKD } = facts.performance;
    assert.equal(scenario, null);
    for (const metric of [snapshotPeriod, estimatedMonth, formalMonth, moneyWeighted]) assert.equal(metric.value, null, JSON.stringify(dates));
    assert.equal(investmentResultHKD, null);
    assert.ok(snapshotPeriod.reasons.includes('snapshot_date_conflict'));
    assert.deepEqual([facts.balances.opening?.netAssetsHKD, facts.balances.closing?.netAssetsHKD], ['10000', '10800'], '資產金額仍可查');
    assert.ok(facts.quality.issues.some((issue) => issue.code === 'snapshot_date_conflict' && issue.severity === 'blocking'));
  }
  const morning = run('2026-11-01T06:00:05+08:00', '2026-12-01T06:00:07+08:00').performance;
  assert.equal(morning.investmentResultHKD, '20');
  assert.notEqual(morning.snapshotPeriod.value, null);
  assert.equal(morning.formalMonth.value, null, '六時估值不可冒充自然月回報');
});

/* ---------- 08 截止後報價 ---------- */

const CLOSE = Date.parse(MONTH_END);
const at = (offsetSeconds: number) => new Date(CLOSE + offsetSeconds * 1000).toISOString();
const formal = (holding: Partial<SnapshotHoldingInput>, options: Parameters<typeof snapshot>[2] = {}, end = MONTH_END, start = MONTH_START) => build(confirmAll(monthInput({
  opening: snapshot(start, [stock(1, 100, { assetType: holding.assetType ?? 'stock', currency: holding.currency ?? 'HKD' })], holding.currency === 'USD' ? { fxAsOf: { USD: '2026-10-31T04:59:00+08:00' } } : {}),
  closing: snapshot(end, [stock(1, 110, holding)], options),
}))).performance.formalMonth;

test('補測08甲：加密貨幣報價在截止前一秒及剛好截止可用，截止後一秒不可用；過舊亦不可用', () => {
  for (const [offset, value, reason] of [[-1, '0.1', null], [0, '0.1', null], [1, null, 'price_after_boundary'], [1_800, null, 'price_after_boundary'], [-3_600, '0.1', null], [-3_601, null, 'price_time_off_boundary']] as const) {
    const result = formal({ assetType: 'crypto', priceAsOf: at(offset) });
    assert.equal(result.value, value, `相差 ${offset} 秒`);
    if (reason) assert.deepEqual(result.reasons, [reason]);
  }
});

test('補測08乙：分鐘線以涵蓋終點判斷，截止時尚未完結的一條不可用', () => {
  const bar = (startOffset: number, minutes: number): Partial<SnapshotHoldingInput> => ({
    assetType: 'crypto', priceAsOf: at(startOffset), priceEvidence: { source: '示範', basis: 'last_trade', coversUntil: at(startOffset + minutes * 60) },
  });
  assert.equal(formal(bar(-300, 5)).value, '0.1', '23:55 至 00:00 的五分鐘線在截止時剛好完結');
  assert.deepEqual(formal(bar(-240, 5)).reasons, ['price_after_boundary'], '23:56 開始的五分鐘線涵蓋截止後一分鐘');
  assert.deepEqual(formal(bar(-1_800, 60)).reasons, ['price_after_boundary'], '時間標籤在截止前，但一小時線尚未完結');
});

test('補測08丙：股票在截止時交易中只用截止前成交；休市用最近收市，並須有證據支持', () => {
  const evidence = (basis: PriceEvidence['basis'], lastSessionDate: string): PriceEvidence => ({ source: '示範', basis, lastSessionDate });
  const fx = { fxAsOf: { USD: at(-60) } };
  const us = (priceAsOf: string, priceEvidence?: PriceEvidence) => formal({ currency: 'USD', priceAsOf, priceEvidence }, fx);
  // 十二月一日香港零時即紐約十一月三十日（星期一）上午十一時，美股正在交易。
  assert.equal(us(at(-60)).value, '0.1');
  assert.deepEqual(us(at(1)).reasons, ['price_after_boundary']);
  assert.deepEqual(us('2026-11-27T13:00:00-05:00').reasons, ['price_time_off_boundary'], '開市期間不可用上一交易日收市價');
  assert.deepEqual(us(at(-5_000)).reasons, ['price_time_off_boundary']);
  assert.equal(us(at(-5_000), evidence('last_trade', '2026-11-30')).value, '0.1', '有來源證明是截止前最後一宗成交');
  assert.equal(us('2026-11-27T13:00:00-05:00', evidence('last_close', '2026-11-27')).value, '0.1', '來源證實當日休市，採最近有效收市價');
  // 港股在香港零時已收市。
  assert.deepEqual(formal({ priceAsOf: '2026-11-30T16:08:00+08:00' }).reasons, ['close_not_proven'], '時間接近收市，但沒有正式收市證明');
  assert.equal(formal({ priceAsOf: '2026-11-30T16:08:00+08:00', priceEvidence: evidence('last_close', '2026-11-30') }).value, '0.1', '正向對照：有正式收市證明');
  assert.deepEqual(formal({ priceAsOf: '2026-11-30T10:00:00+08:00' }).reasons, ['price_time_off_boundary'], '上午報價不可冒充收市價');
  assert.equal(formal({ priceAsOf: '2026-11-30T12:00:00+08:00', priceEvidence: evidence('last_close', '2026-11-30') }).value, '0.1', '半日市，有收市證據');
  assert.deepEqual(formal({ priceAsOf: '2026-11-27T16:08:00+08:00' }).reasons, ['price_time_off_boundary']);
  assert.deepEqual(formal({ priceAsOf: '2026-11-19T16:08:00+08:00', priceEvidence: evidence('last_close', '2026-11-19') }).reasons, ['price_time_off_boundary'], '超過十日，即使聲稱休市亦不可用');
  const euro = build(monthInput({ closing: snapshot(MONTH_END, [stock(1, 1, { currency: 'EUR', priceAsOf: at(-60) })], { fxRates: { HKD: 1, EUR: 9 }, fxAsOf: { EUR: at(-60) } }) }));
  assert.deepEqual(euro.balances.closing!.alignmentReasons, ['market_hours_unknown'], '沒有交易時段資料的市場不作猜測');
});

test('補測08丁：外幣匯率同樣不可取自截止之後；沒有報價時間亦不足以支持正式回報；港元項目不受影響', () => {
  const us = (fxAsOf?: Record<string, string | null>) => formal({ currency: 'USD', priceAsOf: at(-60) }, fxAsOf ? { fxAsOf } : {});
  assert.equal(us({ USD: at(0) }).value, '0.1');
  assert.deepEqual(us({ USD: at(1) }).reasons, ['fx_after_boundary']);
  assert.deepEqual(us({ USD: at(-3_601) }).reasons, ['fx_time_off_boundary']);
  assert.deepEqual(us().reasons, ['fx_time_unknown']);
  assert.equal(formal({ priceAsOf: '2026-11-30T16:08:00+08:00', priceEvidence: { source: '示範', basis: 'last_close', lastSessionDate: '2026-11-30' } }).value, '0.1');
  // 十一月一日香港零時為紐約星期六正午，外匯休市，以香港星期六凌晨五時前的收市匯率為準。
  const weekend = (asOf: string) => build(confirmAll(monthInput({
    monthKey: '2026-10', opening: snapshot('2026-10-01T00:00:00+08:00', [cash(1)]),
    closing: snapshot('2026-11-01T00:00:00+08:00', [cash(1, { currency: 'USD' })], { fxAsOf: { USD: asOf } }),
  }))).balances.closing!.alignmentReasons;
  assert.deepEqual(weekend('2026-10-31T04:59:00+08:00'), []);
  assert.deepEqual(weekend('2026-10-31T02:00:00+08:00'), ['fx_time_off_boundary']);
});

/* ---------- 16 至 20 外部搜尋 ---------- */

type Assets = Parameters<typeof getSearchSummaryPrompt>[0]['assets'];
const ALL = ['ALFA', 'BETA', 'GAMA', 'DELT', 'EPSI', 'ZETA'];
const security = (symbol: string, options: Record<string, unknown> = {}) => ({ id: symbol, symbol, ticker: symbol, name: '青松教育儲備', assetType: 'stock', currency: 'USD', accountSource: 'IB', quantity: 321, averageCost: 12, currentPrice: 34, marketValueHKD: 9, ...listed(symbol), ...options });
const seen = (text: string) => ALL.filter((code) => new RegExp(`(^|[^A-Z0-9])${code}([^A-Z0-9]|$)`).test(text));
const intercept = async (run: () => Promise<unknown>) => {
  const [fetchBefore, keyBefore] = [globalThis.fetch, process.env.GEMINI_API_KEY];
  const sent: string[] = [];
  const startedAt = Date.now();
  process.env.GEMINI_API_KEY = 'test-only';
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    sent.push(String(init?.body));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"示範背景","sources":[]}' }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try { await run(); } finally {
    globalThis.fetch = fetchBefore;
    if (keyBefore === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = keyBefore;
  }
  assert.equal(sent.length, 1);
  return withoutQueryTime(JSON.parse(sent[0]).contents.flatMap((entry: any) => entry.parts.map((part: any) => part.text)).join('\n'), startedAt);
};
let askCount = 0;
const requestOf = (holdings: unknown[], analysisQuestion: string, conversationContext = '季度報告：2026年Q3\n總資產 HKD 3,333,333') => ({
  cacheKey: `second-review-${askCount += 1}`, category: 'general_question', analysisModel: CLAUDE_ANALYZE_MODEL, snapshotHash: `second-review-${askCount}`, assetCount: holdings.length,
  totalValueHKD: 3_333_333, totalCostHKD: 5, holdings, allocationsByType: [], allocationsByCurrency: [], analysisBackground: '', analysisQuestion, conversationContext,
}) as unknown as Parameters<typeof runPortfolioAnalysisRequest>[0];
/** 走完整條追問流程，攔截最終送出的內容；報價來源由伺服器端提供，瀏覽器傳來的持倉不帶證據。 */
const ask = (codes: string[], question: string, listings: unknown[] = codes.map((code) => security(code))) => intercept(() => runPortfolioAnalysisRequest(
  requestOf(codes.map((code) => ({ ...security(code), priceSourceName: undefined, priceSourceUrl: undefined })), question),
  { testHooks: { analyzeWithClaude: async () => '{"answer":"示範"}', analyzeWithGemini: async () => '{"answer":"示範"}', readListings: async () => listings as never } },
));

/** 每個入口收到同一批持倉時，實際組成的搜尋文字。 */
async function everyEntry(rows: ReturnType<typeof security>[]) {
  const holdings = rows.map((row, index) => stock(1, 10 + index, { ticker: row.symbol, assetId: `${row.id}-${index}`, assetType: row.assetType, currency: 'USD', accountSource: String(row.accountSource), name: row.name }));
  const facts = build(monthInput({ closing: snapshot(MONTH_END, [...holdings, cash(5, { currency: 'HKD' })]) }));
  return {
    舊版月報: getSearchSummaryPrompt({ assets: rows as unknown as Assets, mode: 'monthly' }),
    舊版季報: getSearchSummaryPrompt({ assets: rows as unknown as Assets, mode: 'quarterly' }),
    新版月報: getSearchSummaryPrompt({ assets: buildSearchTargets(facts, rows), mode: 'monthly' }),
    // 提示詞範例內的讀取時間逐毫秒不同，與持倉無關。
    季報追問: buildGeneralQuestionSearchPrompt(requestOf(rows, '最新業績如何？'), 'earnings_analysis', rows).replace(/"retrievedAt": "[^"]*"/, ''),
  };
}

test('補測16：上限為八與一半向下取整的較小者；只計去重及已核實代號；全部入口一致，並有正向對照', async () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 15, 16, 17, 40].map(searchLimit), [0, 0, 1, 1, 2, 2, 7, 8, 8, 8]);
  for (const [codes, expected] of [[[], []], [['ALFA'], []], [['ALFA', 'BETA'], ['ALFA']], [['ALFA', 'BETA', 'GAMA'], ['ALFA']], [['ALFA', 'BETA', 'GAMA', 'DELT'], ['ALFA', 'BETA']]] as Array<[string[], string[]]>) {
    const others = [security('PRIVCOIN', { assetType: 'crypto' }), security('CASHX', { assetType: 'cash' }), security('BONDX', { assetType: 'bond' }), security('EPSI', { priceSourceName: 'manual' }), security('ZETA', { priceSourceName: undefined })];
    for (const [entry, text] of Object.entries(await everyEntry([...codes.map((code) => security(code)), ...others]))) {
      assert.deepEqual(seen(text), expected, `${entry}：${codes.length} 隻已核實證券`);
      assert.doesNotMatch(text, /PRIVCOIN|CASHX|BONDX/);
      if (expected.length === 0) assert.match(text, /沒有指定，請只整理/, `${entry} 仍須搜尋市場背景`);
    }
  }
});

test('補測17：格式正確不等於已核實；證據須來自直接報價並與現時代號相符；自訂名稱從不送出', async () => {
  const verified = (options: Record<string, unknown>) => verifiedPublicCode(security('ALFA', options) as never);
  assert.equal(verified({}), 'ALFA');
  assert.equal(verified({ priceSourceName: 'Yahoo Finance quoteSummary' }), 'ALFA');
  for (const options of [
    { priceSourceName: undefined }, { priceSourceName: 'manual' }, { priceSourceName: 'AI price fallback (Yahoo Finance)' }, { priceSourceName: 'CoinGecko' },
    { priceSourceUrl: undefined }, { priceSourceUrl: 'https://finance.yahoo.com' }, { priceSourceUrl: 'https://finance.yahoo.com.example.com/quote/ALFA' }, { priceSourceUrl: 'http://finance.yahoo.com/quote/ALFA' },
    { ...listed('BETA') }, { assetType: 'crypto' }, { assetType: 'cash' }, { symbol: '' }, { symbol: '青松教育儲備', ...listed('青松教育儲備') },
  ]) assert.equal(verified(options), null, JSON.stringify(options));
  assert.deepEqual([
    ['02800', 'HKD'], ['02800.HK', 'HKD'], ['700', 'HKD'], ['9988.hk', 'HKD'], ['7203.T', 'JPY'], ['brk-b', 'USD'],
  ].map(([ticker, currency]) => toQuoteSymbol({ ticker, assetType: 'stock', currency })), ['2800.HK', '2800.HK', '0700.HK', '9988.HK', '7203.T', 'BRK-B']);
  for (const text of Object.values(await everyEntry(ALL.map((code) => security(code))))) assert.doesNotMatch(text, /青松|儲備|321|IB(?![A-Z])/);
});

test('補測18：調換市值、輸入次序、帳戶及類型，全部入口的搜尋文字逐字相同', async () => {
  const rows = ALL.map((code) => security(code));
  const base = await everyEntry(rows);
  for (const variant of [[...rows].reverse(), [rows[3], rows[0], rows[5], rows[1], rows[4], rows[2]], rows.map((row, index) => ({ ...row, currentPrice: 1_000 * (index + 1), quantity: 7 - index, marketValueHKD: index }))]) {
    assert.deepEqual(await everyEntry(variant as typeof rows), base);
  }
});

test('補測19：追問只送固定主題、季度及允許代號；公開意圖保留，原句及季報內文一字不送；抽取不到則查市場背景', async () => {
  const question = '我個仔叫小松，佢想儲學費。我喺富途用八萬蚊買咗321股ALFA，2026年第三季業績同派息點睇？通脹會唔會影響港股？';
  const text = await ask(ALL.slice(0, 4), question);
  assert.doesNotMatch(text, /小松|學費|富途|八萬|321|點睇|3,333,333/);
  for (const kept of [/業績、收入、盈利及管理層指引/, /股息及派息政策/, /通脹數據/, /香港股市/, /2026年Q3/, /ALFA/]) assert.match(text, kept);
  assert.deepEqual(seen(text), ['ALFA']);
  assert.deepEqual(publicSearchTopics('小松幾時返學？'), [GENERAL_TOPIC]);
  assert.deepEqual(publicSearchTopics(''), [GENERAL_TOPIC]);
  assert.match(buildGeneralQuestionSearchPrompt(requestOf([], '小松幾時返學？'), 'earnings_analysis'), new RegExp(`查詢主題：${GENERAL_TOPIC}`));
  const unclear = buildGeneralQuestionSearchPrompt(requestOf(ALL.slice(0, 4).map((code) => security(code)), '小松幾時返學？'), 'earnings_analysis');
  assert.match(unclear, new RegExp(GENERAL_TOPIC));
  assert.deepEqual(seen(unclear), [], '不能分類又沒有提及代號時，不附加持倉');
  assert.deepEqual(seen(await ask(ALL.slice(0, 4), '最新市場消息點睇？')), ['ALFA', 'BETA'], '正向對照：能分類的一般問題仍附加上限內的代號');
  // 除主題、季度及代號三行外，其餘文字與問題完全無關。
  const fixed = (value: string) => value.split('\n').filter((line) => !/^(查詢主題|相關報告季度|相關公開證券代號)：|"retrievedAt"/.test(line));
  const prompt = (value: string) => buildGeneralQuestionSearchPrompt(requestOf(ALL.map((code) => security(code)), value), 'earnings_analysis');
  assert.deepEqual(fixed(prompt(question)), fixed(prompt('業績')));
  assert.equal(prompt('小松 2026年第三季 業績').match(/相關報告季度：(.*)/)?.[1], '2026年Q3');
});

test('補測20：問題內代號與附加代號合併計算；重複帳戶、大小寫、空名單及單一證券均受同一上限', async () => {
  const four = ['ALFA', 'BETA', 'GAMA', 'DELT'];
  assert.deepEqual(seen(await ask(four, 'DELT、GAMA、BETA、ALFA 最新業績點睇？')), ['ALFA', 'BETA']);
  assert.deepEqual(seen(await ask(four, 'gama 同 delt 最新業績點睇？')), ['GAMA', 'DELT'], '小寫同樣辨認，只送問題提及的代號');
  assert.deepEqual(seen(await ask(['ALFA', 'ALFA', 'alfa'], 'ALFA 最新業績點睇？')), [], '三個帳戶同一證券只算一隻');
  assert.deepEqual(seen(await ask(['ALFA', 'ALFA', 'BETA'], 'ALFA、BETA 最新業績點睇？')), ['ALFA']);
  assert.deepEqual(seen(await ask(['ALFA'], 'ALFA 最新業績點睇？')), []);
  assert.deepEqual(seen(await ask([], '最新業績及市場消息？')), []);
  assert.deepEqual(seen(await ask(four, 'ALFA 最新業績點睇？', [])), [], '沒有報價來源時只查市場');
  assert.deepEqual(seen(await ask(four, 'ALFA 最新業績點睇？', [security('BETA'), security('GAMA')])), [], '提及的代號未經核實，不會改以其他持倉代替');
});

test('補測：報價來源由伺服器讀取，只取核實所需欄位；讀取失敗時視為沒有證據；新版月報流程實際採用', async () => {
  const { db, data } = memoryDb(Object.fromEntries(ALL.slice(0, 4).map((code) => [`${APP}/assets/${code}`, security(code)])));
  const listings = await readListingEvidence(db);
  assert.deepEqual(Object.keys(listings[0]).sort(), ['assetType', 'currency', 'priceSourceName', 'priceSourceUrl', 'symbol']);
  assert.deepEqual(await readListingEvidence({ collection: () => { throw new Error('示範'); } } as never), []);
  for (const date of ['2026-11-01', '2026-12-01']) {
    data.set(`${APP}/portfolioSnapshots/daily-${date}`, { date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: 7.8 },
      holdings: ALL.slice(0, 4).map((code) => ({ assetId: code, symbol: code, name: '青松教育儲備', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 1, currentPrice: 5 })) });
  }
  let searched: Assets = [];
  await runMonthlyReportV2('2026-11', 'second-review', {
    db, now: () => Date.parse('2026-12-02T02:00:00Z'), readPromptSettings: async () => ({ asset_analysis: '', general_question: '', asset_report: '' }),
    search: async (params: { assets: Assets }) => { searched = params.assets; return { summary: '示範' }; },
    analyze: async (input: object) => ({ ...input, provider: 'anthropic', model: 'demo', answer: '示範', generatedAt: '2026-12-02T02:01:00.000Z' }),
  } as unknown as Parameters<typeof runMonthlyReportV2>[2]);
  assert.deepEqual(seen(getSearchSummaryPrompt({ assets: searched, mode: 'monthly' })), ['ALFA', 'BETA']);
});
