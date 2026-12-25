/**
 * 第一階段驗收不通過後的補充測試：外部搜尋私隱、確認失效、歷史保留及自行審查所得的計算缺口。
 * 全部資料均為模擬；外部網絡以替身攔截，直接檢查實際送出的內容。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import {
  caseAUnverified, cash, confirmAll, flow, listed, monthInput, MONTH_END, MONTH_START, normalScenario, snapshot, stock,
} from '../preview/report-v2/scenarios.ts';
import { CLAUDE_ANALYZE_MODEL } from '../server/analysisModels.js';
import { runPortfolioAnalysisRequest } from '../server/analyzePortfolio.js';
import { loadMonthlyFactsInput, toSnapshotInput, getMonthlyFlowReviewView, updateMonthlyReview } from '../server/monthlyReportV2.ts';
import { buildSearchTargets, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.ts';
import { generateGroundedSearchSummary } from '../server/scheduledAnalysis.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { parseInstant } from '../src/lib/reportV2/period.ts';
import { buildReportSections } from '../src/lib/reportV2/present.ts';
import type { MonthlyFactsInput, ReportFactsV2, SnapshotHoldingInput } from '../src/types/reportV2.ts';
import { withoutQueryTime } from '../scripts/reportV2TestClock.ts';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';

const build = (input: MonthlyFactsInput) => buildMonthlyFactsV2(input);
const codes = (facts: ReportFactsV2) => facts.quality.issues.map((issue) => issue.code);
const simple = (opening: number, closing: number, cashFlows: MonthlyFactsInput['cashFlows'], extra: Partial<MonthlyFactsInput> = {}) =>
  monthInput({ opening: snapshot(MONTH_START, [cash(opening)]), closing: snapshot(MONTH_END, [cash(closing)]), cashFlows, ...extra });

/** 攔截送往搜尋模型的要求，回傳實際送出的全部文字。 */
async function captureSearch(run: () => Promise<unknown>): Promise<string> {
  const [fetchBefore, keyBefore] = [globalThis.fetch, process.env.GEMINI_API_KEY];
  const sent: string[] = [];
  const startedAt = Date.now();
  process.env.GEMINI_API_KEY = 'test-only';
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    sent.push(`${String(url)}\n${(JSON.parse(String(init?.body)) as { contents: Array<{ parts: Array<{ text: string }> }> }).contents.flatMap((entry) => entry.parts.map((part) => part.text)).join('\n')}`);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"示範背景","sources":[]}' }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try { await run(); } finally {
    globalThis.fetch = fetchBefore;
    if (keyBefore === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = keyBefore;
  }
  assert.equal(sent.length, 1, '應只送出一次搜尋要求');
  return withoutQueryTime(sent[0], startedAt);
}
const asset = (symbol: string, value: number, options: Record<string, unknown> = {}) => ({
  id: symbol, symbol, name: `${symbol} Holdings`, assetType: 'stock', accountSource: 'Futu', currency: 'HKD', quantity: 1, averageCost: 1, currentPrice: value,
  // 第二次驗收後，代號須有公開報價來源作證才可送出；沒有證據的對照見 reportV2.secondReview.test.ts。
  ...listed(symbol), ...options,
});
type Assets = Parameters<typeof generateGroundedSearchSummary>[0]['assets'];
const symbolsIn = (text: string, symbols: string[]) => symbols.filter((symbol) => new RegExp(`(^|[^A-Z0-9])${symbol}([^A-Z0-9]|$)`).test(text));

test('私隱一：舊版月報及季報的搜尋不得送出完整股票清單，亦不得按市值排序', async () => {
  const symbols = ['ZETA', 'YARD', 'XRAY', 'WAVE', 'VOLT', 'UNIT', 'TIDE', 'SAGE', 'RUBY', 'QUAY'];
  const assets = symbols.map((symbol, index) => asset(symbol, 1000 - index)) as unknown as Assets;
  for (const mode of ['monthly', 'quarterly'] as const) {
    const sent = symbolsIn(await captureSearch(() => generateGroundedSearchSummary({ assets, mode })), symbols);
    assert.equal(sent.length, 5, `${mode}：十隻股票最多送出一半，實際送出 ${sent.length} 隻`);
  }
  const text = await captureSearch(() => generateGroundedSearchSummary({ assets, mode: 'monthly' }));
  const order = symbolsIn(text, symbols).sort((left, right) => text.indexOf(left) - text.indexOf(right));
  assert.deepEqual(order, [...order].sort(), '次序不得透露比重');
});

test('私隱二：股票很少時，新舊月報及季報均不得送出全部股票；只有一隻時不送', async () => {
  // 第二次驗收收緊：三隻由最多兩隻改為一隻，四隻由最多三隻改為兩隻（原為四分之三，現統一為一半向下取整）。
  for (const [count, expected] of [[1, 0], [2, 1], [3, 1], [4, 2]] as const) {
    const symbols = ['ALFA', 'BETA', 'GAMA', 'DELT'].slice(0, count);
    const others = [asset('PRIVCOIN', 5, { assetType: 'crypto' }), ...['M1', 'M2', 'M3', 'M4', 'M5'].map((id) => asset(`CASH${id}`, 9, { assetType: 'cash' }))];
    const assets = [...symbols.map((symbol, index) => asset(symbol, 100 - index)), ...others] as unknown as Assets;
    for (const mode of ['monthly', 'quarterly'] as const) {
      const text = await captureSearch(() => generateGroundedSearchSummary({ assets, mode }));
      assert.equal(symbolsIn(text, symbols).length, expected, `舊版 ${mode}：${count} 隻股票`);
      assert.doesNotMatch(text, /PRIVCOIN|CASHM/);
    }
    const holdings: SnapshotHoldingInput[] = [
      ...symbols.map((ticker, index) => stock(1, 100 - index, { ticker, assetId: ticker, name: `${ticker} Holdings` })),
      ...['K1', 'K2', 'K3', 'K4', 'K5'].map((id) => cash(9, { ticker: id, assetId: id })),
    ];
    const facts = build(monthInput({ opening: null, closing: snapshot(MONTH_END, holdings) }));
    const text = await captureSearch(() => generateGroundedSearchSummary({ assets: buildSearchTargets(facts, symbols.map((symbol) => asset(symbol, 0))), mode: 'monthly' }));
    assert.equal(symbolsIn(text, symbols).length, expected, `新版：${count} 隻股票`);
  }
});

test('私隱三：自訂名稱內的帳戶、數量、成本或備註不會隨代號送出；資產類別不反映實際組合', async () => {
  const assets = [
    asset('ALFA', 100, { name: '阿爾法（富途帳戶 300股 成本88元）' }), asset('BETA', 90, { name: 'Beta Growth Fund' }),
    asset('GAMA', 80, { name: '留俾阿媽嘅備註' }), asset('私人公司', 70, { priceSourceName: 'manual', priceSourceUrl: '' }), asset('CASHX', 60, { assetType: 'cash' }), asset('BONDX', 50, { assetType: 'bond' }),
  ] as unknown as Assets;
  const text = await captureSearch(() => generateGroundedSearchSummary({ assets, mode: 'quarterly' }));
  assert.doesNotMatch(text, /富途|300股|88元|阿媽|私人公司|CASHX|BONDX/);
  // 第二次驗收收緊：名稱一律不送，包括看似公開的英文名稱；三隻已核實證券只送一隻代號。
  assert.doesNotMatch(text, /阿爾法|Beta Growth Fund/);
  assert.deepEqual(symbolsIn(text, ['ALFA', 'BETA', 'GAMA']), ['ALFA']);
  const lines = (value: string) => value.split('\n').filter((line) => !line.startsWith('主要股票'));
  assert.deepEqual(lines(text), lines(await captureSearch(() => generateGroundedSearchSummary({ assets: [], mode: 'quarterly' }))), '除代號一行外，內容不得隨組合改變');
});

test('私隱四：季報追問的搜尋不得帶出季報內文、金額、數量、帳戶、交易或完整清單', async () => {
  const names = ['ALFA', 'BETA', 'GAMA', 'DELT'];
  const holdings = [...names.map((ticker, index) => ({ ticker, assetType: 'stock', value: 987_654 - index })), { ticker: 'PRIVCOIN', assetType: 'crypto', value: 555_555 }]
    .map(({ ticker, assetType, value }) => ({
      id: ticker, name: `${ticker} Holdings`, ticker, assetType, accountSource: 'Futu', currency: 'USD', quantity: 321, averageCost: 12, currentPrice: 34,
      marketValue: value, marketValueHKD: value, costValue: 1, costValueHKD: 1,
    }));
  const ask = (analysisQuestion: string) => captureSearch(() => runPortfolioAnalysisRequest({
    cacheKey: 'demo', category: 'general_question', analysisModel: CLAUDE_ANALYZE_MODEL, snapshotHash: 'demo', assetCount: holdings.length,
    totalValueHKD: 3_333_333, totalCostHKD: 5, holdings, allocationsByType: [], allocationsByCurrency: [], analysisBackground: '私人背景：準備買樓',
    analysisQuestion, conversationContext: '季度報告：2026年Q3\n生成時間：2026-10-01\n\n總資產 HKD 3,333,333，IB 帳戶持有 DELT 321 股，成本 US$12。',
  } as unknown as Parameters<typeof runPortfolioAnalysisRequest>[0], {
    testHooks: {
      analyzeWithClaude: async () => '{"answer":"示範"}', analyzeWithGemini: async () => '{"answer":"示範"}',
      readListings: async () => names.map((symbol) => asset(symbol, 0)),
    },
  }));
  const secrets = /3,333,333|3333333|321|US\$12|987654|買樓|Futu|富途|IB 帳戶|八萬|12\.5|PRIVCOIN/;
  const text = await ask('我喺富途用八萬蚊買咗321股ALFA，成本12.5美元，最新業績點睇？聯儲局2026年減息會點影響？');
  assert.doesNotMatch(text, secrets);
  assert.match(text, /ALFA/, '問題直接提及的公開代號仍可搜尋');
  // 第二次驗收後不再照搬使用者原句，改為驗證相同的公開意圖仍被保留。
  assert.doesNotMatch(text, /點睇|點影響|我喺/);
  assert.match(text, /最新季度或年度業績/);
  assert.match(text, /利率及中央銀行政策/);
  assert.match(text, /2026年Q3/, '公開的季度名稱可保留');
  assert.deepEqual(symbolsIn(text, names), ['ALFA'], '問題已指明代號時，不附加其他持倉');
  const general = await ask('最新市場消息對我組合有咩影響？');
  assert.doesNotMatch(general, secrets);
  assert.deepEqual(symbolsIn(general, names), ['ALFA', 'BETA'], '四隻已核實股票附上按代號排列的首兩隻');
});

test('確認一：外幣流水確認後，當日快照匯率改變即令確認失效', () => {
  const input = simple(1_000, 1_780, [flow('usd', 'deposit', 100, '2026-11-15', { currency: 'USD' })], { fxRatesByDate: { '2026-11-15': { USD: 7.8 } } });
  const confirmed = confirmAll(input);
  assert.equal(build(confirmed).flows.status, 'verified');
  assert.equal(build(confirmed).performance.investmentResultHKD, '0');
  const changed = build({ ...confirmed, fxRatesByDate: { '2026-11-15': { USD: 7.7 } } });
  assert.equal(changed.flows.status, 'stale');
  assert.equal(changed.performance.investmentResultHKD, null);
  assert.ok(codes(changed).includes('confirmation_stale'));
  // 確認時欠缺匯率，其後補上，同樣屬實質改變。
  const missing = confirmAll({ ...input, fxRatesByDate: {} });
  assert.notEqual(build({ ...missing, fxRatesByDate: input.fxRatesByDate }).flows.status, 'verified');
  // 紀錄自身的入帳匯率改變亦然。
  const own = confirmAll({ ...input, cashFlows: [{ ...input.cashFlows[0], fxRateToHKD: '7.75' }] });
  assert.equal(build(own).flows.status, 'verified');
  assert.equal(build({ ...own, cashFlows: [{ ...own.cashFlows[0], fxRateToHKD: '7.76' }] }).flows.status, 'stale');
});

test('確認二：金額、日期、時間、性質、帳戶、增刪紀錄均令確認失效；其他帳戶不受影響', () => {
  const record = flow('a', 'deposit', 100, '2026-11-15', { effectiveAt: '2026-11-15T10:00:00+08:00' });
  const input = confirmAll(simple(1_000, 1_100, [record, flow('b', 'deposit', 1, '2026-11-20', { accountSource: 'IB' })]));
  const changes: Array<Partial<typeof record> | null> = [
    { amount: 101 }, { effectiveAt: '2026-11-16T10:00:00+08:00' }, { effectiveAt: null, date: '2026-11-14' }, { type: 'withdrawal' }, { classification: 'income' },
    { currency: 'USD', fxRateToHKD: 7.8 }, { accountSource: 'Futu' }, null,
  ];
  for (const change of changes) {
    const facts = build({ ...input, cashFlows: [...(change ? [{ ...record, ...change }] : []), input.cashFlows[1]] });
    assert.notEqual(facts.flows.status, 'verified', JSON.stringify(change));
    assert.equal(facts.performance.investmentResultHKD, null);
    assert.ok(facts.flows.confirmedAccounts.includes('IB'));
  }
  assert.equal(build({ ...input, cashFlows: [...input.cashFlows, flow('late', 'deposit', 5, '2026-11-30')] }).flows.status, 'stale');
});

test('確認三：只是寫法不同而數值及時刻相同，不屬實質改變', () => {
  const record = flow('a', 'deposit', 100, '2026-11-15', { currency: 'USD', fxRateToHKD: 7.8, effectiveAt: '2026-11-15T10:00:00+08:00' });
  const input = confirmAll(simple(1_000, 1_780, [record]));
  for (const change of [{ fxRateToHKD: '7.80' }, { effectiveAt: '2026-11-15T02:00:00Z' }, { amount: '100.00' }, { currency: 'usd' }, { recordedAt: '2026-12-01T00:00:00Z' }]) {
    assert.equal(build({ ...input, cashFlows: [{ ...record, ...change }] }).flows.status, 'verified', JSON.stringify(change));
  }
});

const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-02T02:00:00Z');
const daily = (date: string, balance: number, usd = 7.8) => ({
  date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: usd, JPY: 0.052 }, netExternalFlowHKD: 0,
  holdings: [{ assetId: 'c', symbol: 'CASH', name: '示範現金', assetType: 'cash', accountSource: 'Other', currency: 'HKD', quantity: 1, currentPrice: balance, marketValueHKD: balance }],
});
const seeded = () => memoryDb({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', 1_000),
  [`${APP}/portfolioSnapshots/daily-2026-11-15`]: daily('2026-11-15', 1_000),
  [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', 1_800),
  [`${APP}/accountCashFlows/usd`]: { accountSource: 'Other', type: 'deposit', amount: 100, currency: 'USD', date: '2026-11-15' },
});
const review = `${APP}/analysisSettings/report-v2-review-2026-11`;
async function confirmOther(db: Firestore) {
  const view = await getMonthlyFlowReviewView('2026-11', { db, now });
  return updateMonthlyReview('2026-11', { action: 'confirm', accountSource: 'Other', digest: view.facts.flows.digestByAccount.Other }, view.review.version, { db, now });
}

test('歷史一：確認時保存當刻匯率、港元金額及摘要；失效後重新確認，舊確認仍可查閱', async () => {
  const { db, data } = seeded();
  const first = await confirmOther(db);
  assert.equal(first.facts.flows.status, 'verified');
  data.set(`${APP}/portfolioSnapshots/daily-2026-11-15`, daily('2026-11-15', 1_000, 7.7));
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db, now })).facts.flows.status, 'stale');
  const second = await confirmOther(db);
  assert.equal(second.facts.flows.status, 'verified');
  const [one, two] = ['v00001', 'v00002'].map((id) => data.get(`${review}/history/${id}`) as any);
  assert.deepEqual([one.confirmation.evidence.netExternalHKD, one.confirmation.evidence.records[0].fxRate, two.confirmation.evidence.netExternalHKD], ['780', '7.8', '770']);
  assert.equal(two.invalidated[0].digest, one.confirmation.digest);
  assert.deepEqual([two.invalidated[0].evidence.netExternalHKD, two.invalidated[0].current.netExternalHKD], ['780', '770']);
  assert.deepEqual(second.history?.map((entry) => [entry.version, entry.action]), [[2, 'confirm'], [1, 'confirm']]);
});

test('歷史二：改動註明令確認即時失效；即使其後改回原樣，仍須重新確認', async () => {
  const { db, data } = seeded();
  await confirmOther(db);
  const annotate = (annotation: Record<string, unknown>, version: number) => updateMonthlyReview('2026-11', { action: 'annotate', recordId: 'usd', annotation }, version, { db, now });
  const changed = await annotate({ fxRateToHKD: '7.75' }, 1);
  assert.equal(changed.facts.flows.status, 'stale');
  const reverted = await annotate({}, 2);
  assert.equal(reverted.facts.flows.status, 'stale');
  assert.equal(reverted.facts.performance.investmentResultHKD, null);
  assert.equal((data.get(`${review}/history/v00002`) as any).invalidated.length, 1);
  assert.equal((data.get(`${review}/history/v00003`) as any).invalidated.length, 0, '同一確認只記錄一次失效');
  assert.equal((await confirmOther(db)).facts.flows.status, 'verified');
});

test('歷史三：資料由甲變乙再變回甲，每次均另建新版本，最新版本反映現時資料，舊版本逐字保留', async () => {
  const { db, data } = seeded();
  await confirmOther(db);
  const dependencies = {
    db, now, readPromptSettings: async () => ({ asset_analysis: '', general_question: '', asset_report: '' }), search: async () => ({ summary: '示範' }),
    analyze: async (input: object) => ({ ...input, provider: 'anthropic', model: 'demo', answer: '【本月一句總結】示範', generatedAt: '2026-12-02T02:01:00.000Z' }),
  } as unknown as Parameters<typeof runMonthlyReportV2>[2];
  const run = async (job: string) => (await runMonthlyReportV2('2026-11', job, dependencies)).sessionDocId;
  const saved = (revision: number) => data.get(`${APP}/analysisSessions/monthly-2026-11-r000${revision}`) as any;
  assert.equal(await run('1'), 'monthly-2026-11-r0001');
  const original = JSON.stringify(saved(1));
  assert.equal(saved(1).reportFactsPayload.v2.performance.investmentResultHKD, '20');
  data.set(`${APP}/portfolioSnapshots/daily-2026-11-15`, daily('2026-11-15', 1_000, 7.7));
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db, now })).reportOutdated, true);
  assert.equal(await run('2'), 'monthly-2026-11-r0002');
  assert.equal(saved(2).reportFactsPayload.v2.flows.status, 'stale');
  data.set(`${APP}/portfolioSnapshots/daily-2026-11-15`, daily('2026-11-15', 1_000, 7.8));
  assert.equal(await run('3'), 'monthly-2026-11-r0003');
  // 確認既已失效並在第二版反映，改回原匯率亦不會自動恢復。
  assert.equal(saved(3).reportFactsPayload.v2.flows.status, 'stale');
  assert.equal(await run('4'), 'monthly-2026-11-r0003', '資料沒有再變則沿用最新版本');
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db, now })).reportOutdated, false);
  assert.equal(JSON.stringify(saved(1)), original);
});

test('計算一：標明為負債的紀錄即使以正數保存，亦列為負債而非資產', () => {
  const debt = (price: number) => cash(price, { assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', accountSource: 'Crypto', isLiability: true });
  for (const price of [-4_800, 4_800]) {
    const closing = build(monthInput({ closing: snapshot(MONTH_END, [cash(110_000), cash(-200, { ticker: 'OD' }), debt(price)]) })).balances.closing!;
    assert.deepEqual([closing.positiveAssetsHKD, closing.borrowingHKD, closing.liabilitiesHKD, closing.netAssetsHKD], ['110000', '4800', '5000', '105000']);
  }
});

test('計算二：非現金資產的保存價格為零，無法分辨缺價與歸零，不得當作完整估值', () => {
  const facts = build(confirmAll(monthInput({ opening: snapshot(MONTH_START, [cash(1_000), stock(10, 100)]), closing: snapshot(MONTH_END, [cash(1_000), stock(10, 0)]) })));
  assert.equal(facts.balances.closing!.netAssetsHKD, null);
  assert.equal(facts.performance.investmentResultHKD, null);
  assert.ok(codes(facts).includes('price_zero'));
  assert.equal(build(monthInput({ closing: snapshot(MONTH_END, [cash(0), stock(0, 0)]) })).balances.closing!.netAssetsHKD, '0');
});

test('計算三：不存在的日期不會滾入下月；無效的生效時間會提示，不會靜默略過', () => {
  for (const invalid of ['2026-11-31T10:00:00+08:00', '2026-02-30T10:00:00+08:00', '2026-11-15T24:30:00+08:00', '2026-11-15T10:00:00+25:00']) assert.equal(parseInstant(invalid), null, invalid);
  for (const valid of ['2026-11-15T10:00+08:00', '2026-11-15T10:00:00.123Z', '2026-11-15T10:00:00+0800']) assert.notEqual(parseInstant(valid), null, valid);
  const facts = build(confirmAll(simple(1_000, 1_100, [flow('a', 'deposit', 100, '2026-11-30', { effectiveAt: '2026-11-31T10:00:00+08:00' })])));
  assert.equal(facts.flows.calendarNetExternalHKD, '100');
  assert.ok(codes(facts).includes('effective_time_invalid'));
});

test('計算四：轉帳跨越期末估值時，途中資金不會變成虛假虧損或盈利', () => {
  const accounts = (first: number, second: number) => [cash(first, { accountSource: 'Futu' }), cash(second, { accountSource: 'IB' })];
  const out = flow('out', 'withdrawal', 3_005, '2026-11-30', { accountSource: 'Futu', transferGroupId: 't', effectiveAt: '2026-11-30T10:00:00+08:00' });
  const arrive = flow('in', 'deposit', 3_000, '2026-12-01', { accountSource: 'IB', transferGroupId: 't', effectiveAt: '2026-12-01T10:00:00+08:00' });
  const november = build(confirmAll(monthInput({ opening: snapshot(MONTH_START, accounts(5_000, 1_000)), closing: snapshot(MONTH_END, accounts(1_995, 1_000)), cashFlows: [out, arrive] })));
  assert.equal(november.flows.status, 'verified');
  assert.equal(november.flows.calendarNetExternalHKD, '0');
  assert.equal(november.performance.assetChangeHKD, '-3005');
  assert.equal(november.performance.investmentResultHKD, '-5', '只有手續費 5 元屬損失');
  assert.ok(codes(november).includes('transfer_in_transit'));
  const text = buildReportSections(november, 'HKD').flatMap((section) => section.lines).find((line) => line.key === 'investmentResult')!;
  assert.match(text.note!, /轉帳途中資金/);
  // 下一個月：期初欠缺途中資金，抵達時亦不算盈利。
  const december = build(confirmAll({
    monthKey: '2026-12', generatedAt: '2027-01-01T08:00:00+08:00', cashFlows: [out, arrive],
    opening: snapshot(MONTH_END, accounts(1_995, 1_000)), closing: snapshot('2027-01-01T00:00:00+08:00', accounts(1_995, 4_000)),
  }));
  assert.equal(december.performance.investmentResultHKD, '0');
  // 兩邊時間均不明而又與快照同日，不能推定。
  const unknown = build(confirmAll(monthInput({ opening: snapshot(MONTH_START, accounts(5_000, 1_000)), closing: snapshot('2026-12-01T06:00:00+08:00', accounts(1_995, 1_000)),
    cashFlows: [{ ...out, date: '2026-12-01', effectiveAt: null }, { ...arrive, effectiveAt: null }] })));
  assert.equal(unknown.performance.investmentResultHKD, null);
});

test('計算五：正式自然月回報在報價過舊、美股開市時段用舊價或沿用舊價時一律留空', () => {
  const run = (priceAsOf: string | null, options: Parameters<typeof snapshot>[2] = {}, currency = 'HKD', proven = false) => build(confirmAll(monthInput({
    opening: snapshot(MONTH_START, [stock(10, 100, { currency })]), closing: snapshot(MONTH_END, [stock(10, 101, { currency, priceAsOf, ...(proven ? { priceEvidence: { source: '示範', basis: 'last_close' as const, lastSessionDate: '2026-11-30' } } : {}) })], options) }))).performance;
  assert.equal(run('2026-11-30T16:00:00+08:00', {}, 'HKD', true).formalMonth.value, '0.01', '正向對照：有正式收市證明');
  for (const [performance, reason] of [
    [run('2026-11-30T16:00:00+08:00'), 'close_not_proven'],
    [run('2026-11-20T16:00:00+08:00'), 'price_time_off_boundary'],
    [run('2026-11-28T05:00:00+08:00', {}, 'USD'), 'price_time_off_boundary'],
    [run('2026-11-30T16:00:00+08:00', { fallbackAssetCount: 1 }), 'price_fallback'],
    [run(null), 'price_time_unknown'],
  ] as const) {
    assert.equal(performance.formalMonth.value, null, reason);
    assert.ok(performance.formalMonth.reasons.includes(reason), `${reason}／${performance.formalMonth.reasons}`);
    assert.equal(performance.snapshotPeriod.value, '0.01', '快照期間回報仍可提供');
  }
  // 入金前一刻的估值若用舊價，同樣不足以計算正式回報。
  const interim = build(confirmAll(simple(100, 198, [flow('d', 'deposit', 110, '2026-11-16', { effectiveAt: '2026-11-16T10:00:00+08:00' })], {
    valuations: [snapshot('2026-11-16T09:59:00+08:00', [stock(1, 110, { priceAsOf: '2026-11-02T16:00:00+08:00' })])],
  }))).performance;
  assert.equal(interim.formalMonth.value, null);
  assert.equal(interim.snapshotPeriod.value, '-0.01');
});

test('計算六：舊快照只有抓取時間，不得當作市場報價時間', () => {
  const [holding] = toSnapshotInput({ id: 'daily-2026-12-01', date: '2026-12-01', holdings: [{ symbol: 'X', assetType: 'stock', currency: 'USD', quantity: 1, currentPrice: 1, priceAsOf: '2026-12-01T00:00:00+08:00' }] }).holdings;
  assert.equal(holding.priceAsOf, null);
});

test('計算七：同一代號在兩個帳戶分別登記為股票及基金，仍合併為一項並提示', () => {
  const facts = build(monthInput({ closing: snapshot(MONTH_END, [
    stock(4, 50, { ticker: 'DEMO-F', currency: 'USD', accountSource: 'Futu', assetType: 'etf' }), stock(6, 50, { ticker: 'demo-f', currency: 'USD', accountSource: 'IB', assetType: 'stock' }),
    stock(1, 50, { ticker: 'DEMO-F', currency: 'USD', accountSource: 'Crypto', assetType: 'crypto' }),
  ]) }));
  assert.deepEqual(facts.holdings.map((holding) => [holding.quantity, holding.rawRowCount]), [['10', 2], ['1', 1]]);
  assert.ok(codes(facts).includes('asset_type_conflict'));
});

test('計算八：遲登記但在本月生效的資金會讀入本月，不會靜默遺漏', async () => {
  const { db, data } = seeded();
  data.set(`${APP}/accountCashFlows/late`, { accountSource: 'Other', type: 'deposit', amount: 50, currency: 'HKD', date: '2026-12-20', effectiveAt: '2026-11-20T10:00:00+08:00' });
  const { input } = await loadMonthlyFactsInput('2026-11', { db, now });
  assert.deepEqual(input.cashFlows.map((record) => record.id), ['late', 'usd']);
  const facts = build(input);
  assert.equal(facts.flows.calendarNetExternalHKD, '830');
  assert.ok(codes(facts).includes('effective_date_differs'));
});

test('計算九：同一事件的副本屬不同帳戶或入帳匯率不同，須先核對', () => {
  const base = flow('a', 'deposit', 100, '2026-11-15', { currency: 'USD', fxRateToHKD: 7.8 });
  for (const change of [{ accountSource: 'IB' }, { fxRateToHKD: 7.7 }]) {
    const facts = build(confirmAll(simple(1_000, 1_780, [base, { ...base, id: 'copy', source: '加密管理中心', ...change }])));
    assert.ok(codes(facts).includes('duplicate_conflict'), JSON.stringify(change));
    assert.equal(facts.performance.investmentResultHKD, null);
  }
});

test('計算十：新式快照已記錄流水而金額不同，即使已確認亦須在資料限制內列明', () => {
  const input = confirmAll(simple(1_000, 1_100, [flow('a', 'deposit', 100, '2026-11-15')], { snapshotFlows: [{ date: '2026-11-15', snapshotId: 'x', netExternalFlowHKD: 60, status: 'ledger_recorded' }] }));
  const facts = build(input);
  assert.equal(facts.flows.status, 'verified');
  const issue = facts.quality.issues.find((entry) => entry.code === 'snapshot_flow_difference')!;
  assert.deepEqual([issue.severity, issue.amountHKD], ['review', '40']);
});

test('計算十一：在上月核對時把生效時間改到本月的流水，本月不會遺漏，亦不會兩月重複', async () => {
  const { db, data } = seeded();
  data.set(`${APP}/accountCashFlows/moved`, { accountSource: 'Other', type: 'deposit', amount: 40, currency: 'HKD', date: '2026-10-30' });
  data.set(`${APP}/portfolioSnapshots/daily-2026-10-01`, daily('2026-10-01', 900));
  const loaded = async (month: string) => build((await loadMonthlyFactsInput(month, { db, now })).input);
  assert.equal((await loaded('2026-10')).flows.calendarNetExternalHKD, '40');
  await updateMonthlyReview('2026-10', { action: 'annotate', recordId: 'moved', annotation: { effectiveAt: '2026-11-02T10:00:00+08:00' } }, 0, { db, now });
  assert.equal((await loaded('2026-10')).flows.calendarNetExternalHKD, '0');
  assert.equal((await loaded('2026-11')).flows.calendarNetExternalHKD, '820');
});

test('計算十二：輸入摘要反映確認是否有效，但不受生成時間影響；已記錄失效的確認不會自動恢復', () => {
  const input = confirmAll(simple(1_000, 1_100, [flow('a', 'deposit', 100, '2026-11-15')]));
  const digest = build(input).inputs.inputDigest;
  assert.equal(build({ ...input, generatedAt: '2027-05-01T00:00:00+08:00' }).inputs.inputDigest, digest);
  assert.notEqual(build({ ...input, confirmations: [] }).inputs.inputDigest, digest);
  const outdated = input.confirmations!.map((entry) => ({ ...entry, invalidatedAt: '2026-12-02T00:00:00Z' }));
  const stale = build({ ...input, confirmations: outdated });
  assert.equal(stale.flows.status, 'stale');
  assert.notEqual(stale.inputs.inputDigest, digest);
});

test('原有個案的結果沒有因修正而改變', () => {
  const normal = build(normalScenario());
  assert.deepEqual([Number(normal.balances.closing!.netAssetsHKD).toFixed(2), Number(normal.performance.investmentResultHKD).toFixed(2), normal.flows.status], ['294299.97', '4592.28', 'verified']);
  assert.equal(build(confirmAll(caseAUnverified())).performance.investmentResultHKD, '-5000');
});
