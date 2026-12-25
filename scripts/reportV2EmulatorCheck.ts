/**
 * 投資月報 2.0 的資料庫整合檢查。只可連接本機模擬器，不會接觸任何正式專案。
 * 執行：FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run check:report-v2-emulator
 */
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('必須設定本機模擬器位址，已停止。');
// 「demo-」開頭的專案只存在於模擬器，即使設定出錯亦不會連到真實專案。
initializeApp({ projectId: 'demo-report-v2' });
const db = getFirestore();
const app = db.collection('portfolio').doc('app');

const { getMonthlyFlowReviewView, updateMonthlyReview } = await import('../server/monthlyReportV2.js');
const { runMonthlyReportV2 } = await import('../server/monthlyReportV2Generate.js');
const { getMonthlyAnalysisJob, MONTHLY_JOB_LEASE_MS, runMonthlyAnalysisJob, startMonthlyAnalysisJob } = await import('../server/monthlyAnalysisJobs.js');
const { captureAdminPortfolioSnapshot } = await import('../server/portfolioSnapshotAdmin.js');

const checks: string[] = [];
async function check(name: string, run: () => Promise<void>) {
  await run();
  checks.push(name);
  console.log(`通過：${name}`);
}
const read = async (path: string) => JSON.stringify((await app.collection(path).get()).docs.map((doc) => [doc.id, doc.data()]));

const now = () => Date.parse('2026-12-02T02:00:00Z');
const holding = (assetId: string, symbol: string, assetType: string, accountSource: string, currency: string, quantity: number, currentPrice: number, averageCost = 10) =>
  ({ assetId, symbol, name: `示範${symbol}`, assetType, accountSource, currency, quantity, currentPrice, averageCost, priceAsOf: '2026-01-01T00:00:00.000Z',
    marketValueHKD: quantity * currentPrice * (currency === 'USD' ? 7.8 : 1) });
async function seedSnapshot(date: string, price: number, cash: number) {
  const holdings = [holding('a', 'DEMO-A', 'stock', 'Futu', 'USD', 100, price), holding('b', 'DEMO-A', 'stock', 'IB', 'USD', 50, price),
    holding('c', 'CASH', 'cash', 'Other', 'HKD', 1, cash), holding('d', 'DEMO-COIN', 'crypto', 'Crypto', 'USD', 2, 100)];
  await app.collection('portfolioSnapshots').doc(`daily-${date}`).set({
    date, capturedAt: Timestamp.fromMillis(Date.parse(`${date}T06:00:05+08:00`)), totalValueHKD: holdings.reduce((sum, row) => sum + row.marketValueHKD, 0),
    netExternalFlowHKD: 0, holdings, coveragePct: 100, fallbackAssetCount: 0, missingAssetCount: 0, snapshotQuality: 'strict',
    fxRatesUsed: { USD: 7.8, JPY: 0.052, HKD: 1 }, fxSource: 'live',
  });
}
const day = (month: string, number: number) => `${month}-${String(number).padStart(2, '0')}`;
for (let number = 1; number <= 30; number += 1) await seedSnapshot(day('2026-11', number), 10 + number / 100, 10_000 + (number > 15 ? 5_000 : 0));
await seedSnapshot('2026-12-01', 10.31, 15_000);
await seedSnapshot('2026-02-01', 9, 8_000);
await seedSnapshot('2026-03-01', 9.5, 8_000);
await app.collection('accountCashFlows').doc('ledger-1').set({ accountSource: 'Other', type: 'deposit', amount: 5_000, currency: 'HKD', date: '2026-11-15', note: '示範入金', createdAt: Timestamp.now() });
await app.collection('accountCashFlows').doc('ledger-old').set({ accountSource: 'Other', type: 'deposit', amount: 999, currency: 'HKD', date: '2026-06-15' });
await app.collection('accountCashFlows').doc('crypto_funding_f1').set({ accountSource: 'Crypto', type: 'deposit', amount: 100, currency: 'USD', date: '2026-11-20', managedCrypto: true });
const movement = (id: string, data: Record<string, unknown>) => app.collection('cryptoMovements').doc(id).set({ createdAt: '2026-11-20T01:00:00.000Z', symbol: 'USDT', quantity: 100, ...data });
await movement('m-mirror', { type: 'transfer_in', fundingId: 'f1', date: '2026-11-20' });
await movement('m-gift', { type: 'transfer_in', date: '2026-11-22', symbol: 'DEMO-COIN', quantity: 0.5 });
await movement('m-buy', { type: 'buy', date: '2026-11-23' });
await app.collection('assets').doc('a').set({ name: '示範', symbol: 'DEMO-A', assetType: 'stock', accountSource: 'Futu', currency: 'USD', quantity: 0, averageCost: 99, currentPrice: 1 });
await app.collection('analysisSessions').doc('monthly-2026-11').set({ category: 'asset_analysis', title: '2026年11月每月資產分析', result: '舊版月報內容', createdAt: '舊' });
const protectedPaths = ['accountCashFlows', 'portfolioSnapshots', 'cryptoMovements', 'assets', 'assetTransactions'];
const original = await Promise.all(protectedPaths.map(read));
const legacyReport = JSON.stringify((await app.collection('analysisSessions').doc('monthly-2026-11').get()).data());

await check('讀取指定月份：合併帳戶、識別加密資金副本，實物轉入列為待核對', async () => {
  const view = await getMonthlyFlowReviewView('2026-11', { db, now });
  assert.equal(view.facts.flows.status, 'needs_review');
  assert.equal(view.facts.flows.duplicateRecordCount, 1);
  assert.equal(view.facts.holdings.find((entry) => entry.ticker === 'DEMO-A')?.rawRowCount, 2);
  assert.deepEqual(view.records.map((record) => record.id).sort(), ['crypto_funding_f1', 'ledger-1', 'm-gift', 'm-mirror']);
  assert.ok(view.facts.quality.issues.some((issue) => issue.recordIds?.includes('m-gift')));
  assert.equal(view.facts.performance.investmentResultHKD, null);
});
await check('補充實物價值及逐帳戶確認後轉為已核實，每次改動均留有紀錄', async () => {
  let view = await updateMonthlyReview('2026-11', { action: 'annotate', recordId: 'm-gift', annotation: { amountHKD: '390' } }, 0, { db, now });
  await assert.rejects(updateMonthlyReview('2026-11', { action: 'annotate', recordId: 'ledger-1', annotation: { amountHKD: '1' } }, view.review.version, { db, now }), /不可在此改寫/);
  await assert.rejects(updateMonthlyReview('2026-11', { action: 'confirm', accountSource: 'Other', digest: 'wrong' }, view.review.version, { db, now }), /剛有改動/);
  await assert.rejects(updateMonthlyReview('2026-11', { action: 'unconfirm', accountSource: 'Other' }, 0, { db, now }), /已被更新/);
  for (const accountSource of view.facts.flows.requiredAccounts) {
    view = await updateMonthlyReview('2026-11', { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db, now });
  }
  assert.equal(view.facts.flows.status, 'verified');
  assert.equal(view.facts.flows.calendarNetExternalHKD, '6170');
  // 股票由 10.01 升至 10.31（150 股），現金增加 5,000；其餘入金並未反映在模擬持倉內。
  assert.equal(Number(view.facts.performance.investmentResultHKD), 150 * 0.3 * 7.8 + 5_000 - 6_170);
  assert.equal(view.facts.performance.snapshotPeriod.method, 'time_weighted_daily');
  const history = await app.collection('analysisSettings').doc('report-v2-review-2026-11').collection('history').get();
  assert.equal(history.size, view.review.version);
});

let modelCalls = 0;
let prompt = '';
let request: Record<string, unknown> = {};
const dependencies = {
  db, now, readPromptSettings: async () => ({ asset_analysis: '示範背景', general_question: '', asset_report: '' }),
  search: async () => ({ provider: 'google' as const, model: 'gemini-2.5-flash' as const, summary: '示範外部背景' }),
  analyze: async (input: Record<string, unknown>) => {
    modelCalls += 1; prompt = input.analysisQuestion as string; request = input;
    return { ...input, provider: 'anthropic', model: 'demo-model', answer: '【本月一句總結】示範正文', generatedAt: '2026-12-02T02:01:00.000Z' };
  },
} as unknown as Parameters<typeof runMonthlyReportV2>[2];
const sessions = async () => (await app.collection('analysisSessions').get()).docs.map((doc) => doc.id).sort();

await check('建立新版本；相同輸入不重複生成；舊版月報原封不動', async () => {
  const first = await runMonthlyReportV2('2026-11', 'job-1', dependencies);
  assert.equal(first.sessionDocId, 'monthly-2026-11-r0001');
  const again = await runMonthlyReportV2('2026-11', 'job-2', dependencies);
  assert.deepEqual([again.sessionDocId, again.created, modelCalls], ['monthly-2026-11-r0001', false, 1]);
  assert.deepEqual(await sessions(), ['monthly-2026-11', 'monthly-2026-11-r0001']);
  const saved = (await app.collection('analysisSessions').doc('monthly-2026-11-r0001').get()).data()!;
  assert.equal(saved.reportFactsPayload.v2.revision, 1);
  assert.equal(saved.reportFactsPayload.investmentGainHKD, undefined);
  assert.equal(saved.reportFactsPayload.currentHoldings.length, 3);
  assert.match(prompt, /投資損益只可引用系統列出的數字/);
  // 成本取自快照（10），並非當前持倉（99）。
  assert.equal((request.holdings as Array<{ ticker: string; averageCost: number }>).find((entry) => entry.ticker === 'DEMO-A')?.averageCost, 10);
  assert.equal((await app.collection('analysisCache').get()).size, 0);
});
await check('遲到入金令確認失效並產生新版本；兩個工作同時執行仍只建立一份', async () => {
  await app.collection('accountCashFlows').doc('ledger-late').set({ accountSource: 'Other', type: 'deposit', amount: 1_000, currency: 'HKD', date: '2026-11-25' });
  const view = await getMonthlyFlowReviewView('2026-11', { db, now });
  assert.equal(view.facts.flows.status, 'stale');
  const results = await Promise.all(['job-3', 'job-4'].map((id) => runMonthlyReportV2('2026-11', id, dependencies)));
  assert.deepEqual(results.map((result) => result.sessionDocId), ['monthly-2026-11-r0002', 'monthly-2026-11-r0002']);
  assert.equal(results.filter((result) => result.created).length, 1);
  const saved = (await app.collection('analysisSessions').doc('monthly-2026-11-r0002').get()).data()!;
  assert.equal(saved.reportFactsPayload.v2.performance.investmentResultHKD, null);
  assert.match(saved.result, /投資損益未能核實/);
  assert.match(prompt, /不可寫出任何損益金額或回報率/);
  await app.collection('accountCashFlows').doc('ledger-late').delete();
});
await check('模型逾時只保存數據版，其後重新生成會另建完整版本', async () => {
  await app.collection('accountCashFlows').doc('ledger-late').set({ accountSource: 'Other', type: 'deposit', amount: 2_000, currency: 'HKD', date: '2026-11-25' });
  const timeout = { ...dependencies, analyze: async () => { throw new DOMException('逾時', 'TimeoutError'); } } as typeof dependencies;
  const fallback = await runMonthlyReportV2('2026-11', 'job-5', timeout);
  assert.deepEqual([fallback.sessionDocId, fallback.isTimeoutFallback], ['monthly-2026-11-r0003', true]);
  assert.match((await app.collection('analysisSessions').doc('monthly-2026-11-r0003').get()).data()!.result, /只列出系統計算結果/);
  assert.equal((await runMonthlyReportV2('2026-11', 'job-6', dependencies)).sessionDocId, 'monthly-2026-11-r0004');
  await app.collection('accountCashFlows').doc('ledger-late').delete();
});
await check('匯率改變令確認失效並寫入歷史；改回原值不自動恢復；每次均另建月報版本，舊版本逐字不變', async () => {
  const month = '2026-10';
  await seedSnapshot('2026-10-01', 9, 1_000);
  await seedSnapshot('2026-10-15', 9, 1_000);
  await app.collection('accountCashFlows').doc('fx-flow').set({ accountSource: 'Other', type: 'deposit', amount: 100, currency: 'USD', date: '2026-10-15' });
  const rateDay = app.collection('portfolioSnapshots').doc('daily-2026-10-15');
  const setRate = (USD: number) => rateDay.update({ fxRatesUsed: { USD, JPY: 0.052, HKD: 1 } });
  const confirmAll = async () => {
    let view = await getMonthlyFlowReviewView(month, { db, now });
    for (const accountSource of view.facts.flows.requiredAccounts.filter((entry) => !view.facts.flows.confirmedAccounts.includes(entry))) {
      view = await updateMonthlyReview(month, { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db, now });
    }
    return view;
  };
  const searchless = { ...dependencies, search: async () => { throw new Error('舊月份不應搜尋'); } } as typeof dependencies;
  const saved = async (revision: number) => JSON.stringify((await app.collection('analysisSessions').doc(`monthly-${month}-r000${revision}`).get()).data());
  assert.equal((await confirmAll()).facts.flows.calendarNetExternalHKD, '780');
  assert.equal((await runMonthlyReportV2(month, 'fx-1', searchless)).sessionDocId, `monthly-${month}-r0001`);
  const first = await saved(1);
  await setRate(7.7);
  const changed = await getMonthlyFlowReviewView(month, { db, now });
  assert.deepEqual([changed.facts.flows.status, changed.facts.performance.investmentResultHKD, changed.reportOutdated], ['stale', null, true]);
  const results = await Promise.all(['fx-2', 'fx-3'].map((id) => runMonthlyReportV2(month, id, searchless)));
  assert.deepEqual([results.map((entry) => entry.sessionDocId), results.filter((entry) => entry.created).length], [[`monthly-${month}-r0002`, `monthly-${month}-r0002`], 1]);
  await setRate(7.8);
  const reverted = await getMonthlyFlowReviewView(month, { db, now });
  assert.equal(reverted.facts.flows.status, 'stale');
  const events = reverted.history!.filter((entry) => entry.action === 'invalidate');
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].invalidated[0].evidence?.netExternalHKD, events[0].invalidated[0].current.netExternalHKD], ['780', '770']);
  assert.equal((await confirmAll()).facts.flows.status, 'verified');
  assert.equal((await runMonthlyReportV2(month, 'fx-4', searchless)).sessionDocId, `monthly-${month}-r0003`);
  assert.equal(await saved(1), first);
  const history = await app.collection('analysisSettings').doc(`report-v2-review-${month}`).collection('history').get();
  assert.equal(history.size, (await getMonthlyFlowReviewView(month, { db, now })).review.version);
  for (const reference of [rateDay, app.collection('portfolioSnapshots').doc('daily-2026-10-01'), app.collection('accountCashFlows').doc('fx-flow')]) await reference.delete();
});
await check('改動當前持倉及即時匯率後，歷史月份的事實資料完全相同', async () => {
  const before = (await getMonthlyFlowReviewView('2026-11', { db, now })).facts;
  await app.collection('assets').doc('a').set({ quantity: 12_345, currentPrice: 9_999, currency: 'JPY' });
  await app.set({ fxRates: { USD: 1, JPY: 1, HKD: 1, updatedAt: new Date().toISOString() } });
  assert.deepEqual((await getMonthlyFlowReviewView('2026-11', { db, now })).facts, before);
  await app.collection('assets').doc('a').set({ name: '示範', symbol: 'DEMO-A', assetType: 'stock', accountSource: 'Futu', currency: 'USD', quantity: 0, averageCost: 99, currentPrice: 1 });
});
await check('可補做一百二十日以前的月份，且不會搜尋其他月份的消息', async () => {
  const searchless = { ...dependencies, search: async () => { throw new Error('舊月份不應搜尋'); } } as typeof dependencies;
  const old = await runMonthlyReportV2('2026-02', 'job-7', searchless);
  assert.equal(old.sessionDocId, 'monthly-2026-02-r0001');
  assert.match(prompt, /不可作宏觀或市場歸因/);
  await assert.rejects(runMonthlyReportV2('2026-12', 'job-8', dependencies), /已完結/);
  await assert.rejects(runMonthlyReportV2('2025-07', 'job-9', dependencies), /期末快照/);
});
await check('背景工作：保存月份及版本，工作中斷後可按工作編號找回已保存月報', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const started = await startMonthlyAnalysisJob(id, { db, now }, { monthKey: '2026-02' });
  assert.equal(started.shouldRun, true);
  await runMonthlyAnalysisJob(started.job, { db, now, runReportV2: (month, job) => runMonthlyReportV2(month, job, dependencies) });
  assert.equal((await getMonthlyAnalysisJob(id, { db, now }))?.sessionDocId, 'monthly-2026-02-r0001');
  const lost = '00000000-0000-4000-8000-000000000002';
  await startMonthlyAnalysisJob(lost, { db, now }, { monthKey: '2026-02' });
  await app.collection('analysisSessions').doc('monthly-2026-02-r0002').set({ generationJobId: lost, result: '已保存' });
  const later = () => now() + MONTHLY_JOB_LEASE_MS;
  assert.equal((await getMonthlyAnalysisJob(lost, { db, now: later }))?.sessionDocId, 'monthly-2026-02-r0002');
});
await check('第二階段：成交歸因、公開市場數據只存一次、政策及換倉設定只增版本；原始資料不變', async () => {
  const month = '2026-08';
  const put = (date: string, holdings: unknown[]) => app.collection('portfolioSnapshots').doc(`daily-${date}`).set({
    date, capturedAt: Timestamp.fromMillis(Date.parse(`${date}T06:00:05+08:00`)), holdings, fxRatesUsed: { USD: 7.8, JPY: 0.052, HKD: 1 }, fxSource: 'live',
  });
  await put('2026-08-01', [holding('p2', 'DEMO-P2', 'stock', 'Futu', 'USD', 10, 100), holding('p2c', 'USD', 'cash', 'Futu', 'USD', 1, 1_000)]);
  await put('2026-08-12', []);
  await put('2026-09-01', [holding('p2', 'DEMO-P2', 'stock', 'Futu', 'USD', 15, 90), holding('p2c', 'USD', 'cash', 'Futu', 'USD', 1, 598)]);
  await app.collection('assetTransactions').doc('p2-buy').set({ assetId: 'p2', assetName: '示範', symbol: 'DEMO-P2', assetType: 'stock', accountSource: 'Futu', transactionType: 'buy', quantity: 5, price: 80, fees: 2, currency: 'USD', date: '2026-08-12', recordType: 'trade', createdAt: Timestamp.fromMillis(Date.parse('2026-08-12T10:00:00Z')) });
  const before = await Promise.all(protectedPaths.map(read));
  let view = await getMonthlyFlowReviewView(month, { db, now });
  for (const accountSource of view.facts.flows.requiredAccounts) view = await updateMonthlyReview(month, { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db, now });
  const { attribution } = view.facts;
  // 個案丙以美元重現：原有 −100、新增 +48，按 7.8 折算。
  assert.deepEqual([attribution!.status, attribution!.assets.find((entry) => entry.ticker === 'DEMO-P2')!.resultHKD, view.facts.performance.investmentResultHKD], ['reconciled', '-405.6', '-405.6']);

  let downloads = 0;
  const source = { name: '模擬來源', security: async () => null, benchmark: async (key: 'sp500' | 'nasdaq100' | 'bitcoin') => {
    downloads += 1;
    return key === 'bitcoin' ? [{ key, kind: 'spot' as const, symbol: 'DEMO', source: '模擬', currency: 'USD', points: ['2026-07-31T22:00:00Z', '2026-08-31T22:00:00Z'].map((at, index) => ({ date: at.slice(0, 10), at, value: 100 + index })) }]
      : [{ key, kind: 'total_return_index' as const, symbol: 'DEMO', source: '模擬', currency: 'USD', points: [{ date: '2026-07-31', value: 100 }, { date: '2026-08-31', value: 102 }] }];
  } };
  const searchless = { ...dependencies, search: async () => { throw new Error('舊月份不應搜尋'); }, marketData: source } as typeof dependencies;
  const results = await Promise.all(['p2-1', 'p2-2'].map((id) => runMonthlyReportV2(month, id, searchless)));
  assert.equal(results.filter((entry) => entry.created).length, 1);
  const market = app.collection('analysisSettings').doc(`report-v2-market-${month}`);
  assert.equal((await market.collection('history').get()).size, 1, '兩個工作同時抓取，只保存一個版本');
  downloads = 0;
  assert.equal((await runMonthlyReportV2(month, 'p2-3', searchless)).created, false);
  assert.equal(downloads, 0);

  const { changeReportSettings } = await import('../server/monthlyReportV2.js');
  const policy = { effectiveFrom: '2027-01-01', rebalance: 'monthly', components: [{ key: 'sp500', weight: '1' }] };
  const added = await Promise.allSettled([1, 2].map(() => changeReportSettings(month, { action: 'policy-add', policy }, 0, { db, now })));
  assert.equal(added.filter((entry) => entry.status === 'fulfilled').length, 1, '同時儲存只有一個成功');
  await changeReportSettings(month, { action: 'rationale-set', tradeId: 'p2-buy', reason: '示範' }, 0, { db, now });
  for (const id of ['report-v2-policy', 'report-v2-decisions']) assert.equal((await app.collection('analysisSettings').doc(id).collection('history').get()).size, 1);
  assert.deepEqual(await Promise.all(protectedPaths.map(read)), before);
  await app.collection('assetTransactions').doc('p2-buy').delete();
  for (const date of ['2026-08-01', '2026-08-12', '2026-09-01']) await app.collection('portfolioSnapshots').doc(`daily-${date}`).delete();
});
await check('第三階段：同時儲存風險設定只有一個成功，歷史只增不改，不改動其他文件', async () => {
  const { changeReportSettings, loadMonthlyFactsInput } = await import('../server/monthlyReportV2.js');
  const before = await Promise.all(protectedPaths.map(read));
  const fund = { ticker: 'DEMO-F', assetType: 'etf', currency: 'USD', asOf: '2026-06-30', publishedAt: '2026-07-10', source: '模擬來源', constituents: Array.from({ length: 500 }, (_, index) => ({ ticker: `D${index}`, assetType: 'stock', currency: 'USD', weight: '0.002' })) };
  const results = await Promise.allSettled([1, 2].map(() => changeReportSettings('2026-11', { action: 'risk-fund-add', fund }, 0, { db, now })));
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  await changeReportSettings('2026-11', { action: 'risk-loan-add', loan: { name: '示範', currency: 'USD', principal: '1', dueDate: null, asOf: '2026-07-01' } }, 1, { db, now });
  const ref = app.collection('analysisSettings').doc('report-v2-risk');
  assert.deepEqual([(await ref.get()).data()!.version, (await ref.collection('history').get()).size, (await ref.get()).data()!.funds[0].constituents.length], [2, 2, 500]);
  assert.equal((await loadMonthlyFactsInput('2026-11', { db, now })).input.risk!.loans.length, 1);
  assert.deepEqual(await Promise.all(protectedPaths.map(read)), before);
});
await check('第四階段：同一排程同時執行只存一份證據及月報；遲到入金另建版本並列出差異；研究設定同時儲存只有一個成功', async () => {
  const month = '2026-07';
  const { changeReportSettings } = await import('../server/monthlyReportV2.js');
  const put = (date: string, price: number) => app.collection('portfolioSnapshots').doc(`daily-${date}`).set({
    date, capturedAt: Timestamp.fromMillis(Date.parse(`${date}T06:00:05+08:00`)), holdings: [holding('p4', 'DEMO-P4', 'stock', 'Futu', 'USD', 10, price)], fxRatesUsed: { USD: 7.8, JPY: 0.052, HKD: 1 }, fxSource: 'live',
  });
  await put('2026-07-01', 100); await put('2026-08-01', 110);
  const before = await Promise.all(protectedPaths.map(read));
  const confirmMonth = async () => {
    let view = await getMonthlyFlowReviewView(month, { db, now });
    for (const accountSource of view.facts.flows.requiredAccounts) view = await updateMonthlyReview(month, { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db, now });
  };
  await confirmMonth();
  const entry = (title: string, publishedAt: string) => ({ scope: 'rates_growth' as const, title, period: null, publishedAt, publicationBasis: 'stated_time' as const, value: '4.10', previous: '4.32', unit: '%', sourceName: '模擬', sourceUrl: 'https://example.com', retrievedAt: new Date(now()).toISOString() });
  const answer = JSON.stringify({ summary: [{ text: '本月投資損益為 {{fact:performance.investmentResult}}。', factIds: ['performance.investmentResult'], evidenceIds: [] }], changes: [{ text: '已核對。', factIds: [], evidenceIds: [] }], health: [{ text: '留意集中程度。', factIds: [], evidenceIds: [] }], observations: [], actions: [{ text: '暫時不建議：維持觀察。', factIds: [], evidenceIds: [] }] });
  const structured = {
    ...dependencies, search: async () => { throw new Error('不應使用舊搜尋'); },
    evidenceSources: [{ name: '模擬來源', role: 'primary' as const, scopes: ['rates_growth' as const], collect: async () => [entry('七月公佈', '2026-07-15T00:00:00Z'), entry('八月公佈', '2026-08-15T00:00:00Z')] }],
    analyze: async (input: Record<string, unknown>) => ({ ...input, provider: 'anthropic', model: 'demo-model', answer, generatedAt: '2026-12-02T02:01:00.000Z' }),
  } as unknown as typeof dependencies;
  const jobs = await Promise.all(['p4-1', 'p4-2', 'p4-3'].map((id) => runMonthlyReportV2(month, id, structured)));
  assert.deepEqual([[...new Set(jobs.map((job) => job.sessionDocId))], jobs.filter((job) => job.created).length], [[`monthly-${month}-r0001`], 1]);
  const evidence = app.collection('analysisSettings').doc(`report-v2-evidence-${month}`);
  assert.equal((await evidence.collection('history').get()).size, 1);
  const saved = async (revision: number) => (await app.collection('analysisSessions').doc(`monthly-${month}-r000${revision}`).get()).data()!;
  const first = await saved(1);
  const v2 = first.reportFactsPayload.v2;
  assert.deepEqual([v2.narrative.status, v2.evidence.items.map((item: { title: string }) => item.title), v2.evidence.supplements.map((item: { title: string }) => item.title), first.result.includes('HKD +780.00')], ['validated', ['七月公佈'], ['八月公佈'], true]);
  await app.collection('accountCashFlows').doc('p4-late').set({ accountSource: 'Futu', type: 'deposit', amount: 500, currency: 'HKD', date: '2026-07-20' });
  await confirmMonth();
  assert.equal((await runMonthlyReportV2(month, 'p4-4', structured)).sessionDocId, `monthly-${month}-r0002`);
  const change = (await saved(2)).reportFactsPayload.v2.changes.lines.find((line: { id: string }) => line.id === 'performance.investmentResult');
  assert.deepEqual([change.before, change.after], ['HKD +780.00', 'HKD +280.00']);
  assert.equal(JSON.stringify(await saved(1)), JSON.stringify(first));
  const added = await Promise.allSettled([1, 2].map(() => changeReportSettings(month, { action: 'action-add', text: '示範跟進', dueDate: null } as never, 0, { db, now })));
  assert.equal(added.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal((await app.collection('analysisSettings').doc('report-v2-research').collection('history').get()).size, 1);
  await app.collection('accountCashFlows').doc('p4-late').delete();
  assert.deepEqual(await Promise.all(protectedPaths.map(read)), before);
  // 正文全部被拒收時，並行工作亦只存一份數據版。
  await confirmMonth();
  const refused = { ...structured, analyze: async (input: Record<string, unknown>) => ({ ...input, provider: 'anthropic', model: 'demo-model', answer: answer.replace('留意集中程度。', '集中程度偏高。'), generatedAt: '2026-12-02T02:01:00.000Z' }) } as unknown as typeof dependencies;
  await app.collection('accountCashFlows').doc('p4-refused').set({ accountSource: 'Futu', type: 'deposit', amount: 700, currency: 'HKD', date: '2026-07-21' });
  await confirmMonth();
  const held = await Promise.all(['p4-5', 'p4-6', 'p4-7'].map((id) => runMonthlyReportV2(month, id, refused)));
  assert.deepEqual([[...new Set(held.map((job) => job.sessionDocId))], held.filter((job) => job.created).length], [[`monthly-${month}-r0003`], 1]);
  assert.deepEqual((await saved(3)).reportFactsPayload.v2.narrative.problems, ['level_without_threshold']);
  await app.collection('accountCashFlows').doc('p4-refused').delete();
  for (const date of ['2026-07-01', '2026-08-01']) await app.collection('portfolioSnapshots').doc(`daily-${date}`).delete();
});
await check('第四階段：舊工作等候模型期間補錄入金，較新工作先保存；舊工作返回後不會把過時內容存為最新版，資料持續改變則停止', async () => {
  const month = '2026-06';
  const put = (date: string, price: number) => app.collection('portfolioSnapshots').doc(`daily-${date}`).set({
    date, capturedAt: Timestamp.fromMillis(Date.parse(`${date}T06:00:05+08:00`)), holdings: [holding('p4', 'DEMO-P4', 'stock', 'Futu', 'USD', 10, price)], fxRatesUsed: { USD: 7.8, JPY: 0.052, HKD: 1 }, fxSource: 'live',
  });
  await put('2026-06-01', 100); await put('2026-07-01', 110);
  const late = app.collection('accountCashFlows').doc('p4-stale');
  const deposit = (amount: number) => late.set({ accountSource: 'Futu', type: 'deposit', amount, currency: 'HKD', date: '2026-06-20' });
  const slow = (change: (calls: number) => Promise<unknown>) => {
    let calls = 0;
    return { ...dependencies, analyze: async (input: Record<string, unknown>) => { calls += 1; await change(calls); return { ...input, provider: 'anthropic', model: 'demo-model', answer: '示範正文', generatedAt: '2026-12-02T02:01:00.000Z' }; } } as unknown as typeof dependencies;
  };
  const ids = async () => (await sessions()).filter((id) => id.startsWith(`monthly-${month}-r`));
  const old = await runMonthlyReportV2(month, 'stale-old', slow(async (calls) => { if (calls === 1) { await deposit(500); await runMonthlyReportV2(month, 'stale-new', dependencies); } }));
  assert.deepEqual([old.sessionDocId, old.created, await ids()], [`monthly-${month}-r0001`, false, [`monthly-${month}-r0001`]]);
  const view = await getMonthlyFlowReviewView(month, { db, now });
  const kept = (await app.collection('analysisSessions').doc(`monthly-${month}-r0001`).get()).data()!.reportFactsPayload.v2;
  assert.ok(kept.flows.entries.some((entry: { id: string }) => entry.id === 'p4-stale'));
  assert.deepEqual([view.reportOutdated, kept.flows.calendarNetExternalHKD], [false, view.facts.flows.calendarNetExternalHKD]);
  await deposit(600);
  await assert.rejects(runMonthlyReportV2(month, 'stale-again', slow((calls) => deposit(600 + calls))), /過時的工作已停止/);
  assert.deepEqual(await ids(), [`monthly-${month}-r0001`]);
  await late.delete();
  for (const date of ['2026-06-01', '2026-07-01']) await app.collection('portfolioSnapshots').doc(`daily-${date}`).delete();
});
await check('全程沒有改動原始流水、快照、加密紀錄、持倉及舊版月報', async () => {
  assert.deepEqual(await Promise.all(protectedPaths.map(read)), original);
  assert.equal(JSON.stringify((await app.collection('analysisSessions').doc('monthly-2026-11').get()).data()), legacyReport);
});
await check('每日快照：開關關閉時欄位與以往相同，開啟時只增加欄位', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(new Date());
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await app.collection('accountCashFlows').doc('capture').set({ accountSource: 'IB', type: 'withdrawal', amount: 10, currency: 'USD', date: yesterday });
  const parameters = { snapshotId: `daily-${today}`, force: true, fxRates: { USD: 7.8, JPY: 0.052, HKD: 1 },
    holdings: [{ id: 'x', name: '示範', symbol: 'DEMO', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 2, averageCost: 1, currentPrice: 5, priceAsOf: '2026-12-01T21:00:00.000Z' }] } as unknown as Parameters<typeof captureAdminPortfolioSnapshot>[0];
  const capture = async () => { await captureAdminPortfolioSnapshot(parameters); return (await app.collection('portfolioSnapshots').doc(`daily-${today}`).get()).data()!; };
  delete process.env.REPORT_V2_DATA_CAPTURE;
  const off = await capture();
  assert.equal('externalFlowCapture' in off || 'quoteAsOf' in off.holdings[0], false);
  process.env.REPORT_V2_DATA_CAPTURE = 'true';
  // 沒有流水當日的快照匯率，不可改用今天的 7.8 換算。
  const { externalFlowCapture: unknownRate } = await capture();
  assert.deepEqual([unknownRate.date, unknownRate.status, unknownRate.netExternalFlowHKD], [yesterday, 'unavailable', null]);
  await app.collection('portfolioSnapshots').doc(`daily-${yesterday}`).set({ date: yesterday, capturedAt: Timestamp.fromMillis(Date.parse(`${yesterday}T06:00:05+08:00`)), fxRatesUsed: { USD: 7.7, JPY: 0.052, HKD: 1 }, holdings: [] });
  const { externalFlowCapture, holdings: [{ quoteAsOf, isLiability, ...row }], ...on } = await capture();
  delete process.env.REPORT_V2_DATA_CAPTURE;
  assert.deepEqual([externalFlowCapture.status, externalFlowCapture.netExternalFlowHKD, externalFlowCapture.rates], ['ledger_recorded', -77, [{ id: 'capture', fxRate: '7.7', fxSource: 'snapshot_of_date' }]]);
  assert.deepEqual([quoteAsOf, isLiability], ['2026-12-01T21:00:00.000Z', false]);
  const strip = ({ capturedAt: _c, updatedAt: _u, holdings: _h, ...rest }: Record<string, unknown>) => rest;
  assert.deepEqual(strip({ ...on, holdings: null }), strip(off));
  assert.deepEqual(row, off.holdings[0]);
});
await check('接口：開關關閉時拒絕所有新版要求；開啟後可讀取及更新核對，並擋下無效月份及過期版本', async () => {
  const { default: handler } = await import('../api/cron-monthly-analysis.ts');
  const { Readable } = await import('node:stream');
  process.env.PORTFOLIO_ACCESS_CODE = 'emulator-only-code';
  const call = async (method: string, query = '', body?: unknown) => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
      method, url: `/api/cron-monthly-analysis${query}`, headers: { 'x-portfolio-access-code': 'emulator-only-code', 'content-type': 'application/json' },
    });
    let payload: any;
    const response = { statusCode: 0, setHeader() {}, end(value: string) { payload = JSON.parse(value); } };
    await handler(request as any, response as any);
    return { status: response.statusCode, body: payload };
  };
  const action = { reportVersion: 2, month: '2026-11', action: 'unconfirm', accountSource: 'Other' };
  delete process.env.REPORT_V2_ENABLED;
  for (const response of [await call('GET', '?review=2026-11'), await call('GET', '?settings=2026-11'), await call('POST', '', { reportVersion: 2, month: '2026-11', action: 'plan-add', ticker: 'A', side: 'buy', reason: '示範', expectedVersion: 0 }), await call('POST', '', { reportVersion: 2, month: '2026-11' }), await call('POST', '', action)]) {
    assert.deepEqual([response.status, response.body.message], [400, '新版月報尚未啟用。']);
  }
  assert.equal((await call('GET')).status, 200);
  process.env.REPORT_V2_ENABLED = 'true';
  const view = await call('GET', '?review=2026-11');
  assert.deepEqual([view.status, view.body.view.monthKey], [200, '2026-11']);
  assert.equal((await call('POST', '', { ...action, expectedVersion: 0 })).status, 409);
  const settings = await call('GET', '?settings=2026-11');
  assert.deepEqual([settings.status, settings.body.settings.monthKey], [200, '2026-11']);
  const plan = { reportVersion: 2, month: '2026-11', action: 'plan-add', ticker: 'DEMO-A', side: 'buy', reason: '示範' };
  assert.equal((await call('POST', '', { ...plan, expectedVersion: 99 })).status, 409);
  const planned = await call('POST', '', { ...plan, expectedVersion: settings.body.settings.decisions.version });
  assert.deepEqual([planned.status, planned.body.settings.decisions.plans.length], [200, 1]);
  const updated = await call('POST', '', { ...action, expectedVersion: view.body.view.review.version });
  assert.deepEqual([updated.status, updated.body.view.review.version], [200, view.body.view.review.version + 1]);
  assert.equal((await call('POST', '', { reportVersion: 2, month: '2999-01' })).status, 400);
  assert.equal((await call('POST', '', { reportVersion: 3, month: '2026-11' })).status, 400);
  delete process.env.REPORT_V2_ENABLED;
  delete process.env.PORTFOLIO_ACCESS_CODE;
});
await check('買賣紀錄的成交資料：沒有填寫時文件欄位與舊版相同；可新增、修改及清除，持倉及現金不受影響', async () => {
  // 直接執行網站的寫入程式，只把資料庫連線換成本機模擬器。
  const { build } = await import('esbuild');
  const { mkdirSync } = await import('node:fs');
  const folder = new URL('../node_modules/.cache/report-v2/', import.meta.url).pathname;
  mkdirSync(folder, { recursive: true });
  const client = `import { initializeApp } from 'firebase/app'; import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
    export const firebaseDb = getFirestore(initializeApp({ projectId: 'demo-report-v2' }, 'browser')); export const firebaseAuth = null; export const hasFirebaseConfig = true; export const missingFirebaseEnvKeys = [];
    connectFirestoreEmulator(firebaseDb, '${host.split(':')[0]}', ${host.split(':')[1]});`;
  await build({
    entryPoints: [new URL('../src/lib/firebase/assetTransactions.ts', import.meta.url).pathname], outfile: `${folder}assetTransactions.mjs`,
    bundle: true, format: 'esm', platform: 'node', external: ['firebase/*'], logLevel: 'error',
    plugins: [{ name: 'emulator-client', setup(builder) {
      builder.onResolve({ filter: /\/client$/ }, () => ({ path: 'client', namespace: 'emulator' }));
      builder.onLoad({ filter: /.*/, namespace: 'emulator' }, () => ({ contents: client, loader: 'js', resolveDir: folder }));
    } }],
  });
  const web = await import(`${folder}assetTransactions.mjs`);
  await app.collection('assets').doc('web-stock').set({ name: '示範美股', symbol: 'DEMO-W', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 10, averageCost: 40, currentPrice: 40, updatedAt: Timestamp.now() });
  await app.collection('assets').doc('web-cash').set({ name: '示範現金', symbol: 'USD', assetType: 'cash', accountSource: 'IB', currency: 'USD', quantity: 1, averageCost: 5_000, currentPrice: 5_000, updatedAt: Timestamp.now() });
  const trade = { assetId: 'web-stock', assetName: '示範美股', symbol: 'DEMO-W', assetType: 'stock', accountSource: 'IB', settlementAccountSource: 'IB', transactionType: 'buy', quantity: 2, price: 50, fees: 1, currency: 'USD', date: '2026-11-30' };
  const trades = async () => (await app.collection('assetTransactions').where('assetId', '==', 'web-stock').where('recordType', '==', 'trade').get()).docs;
  const state = async () => [(await app.collection('assets').doc('web-stock').get()).get('quantity'), (await app.collection('assets').doc('web-cash').get()).get('currentPrice')];
  await web.createAssetTransaction(trade);
  const [first] = await trades();
  assert.deepEqual(Object.keys(first.data()).sort(), ['accountSource', 'assetId', 'assetName', 'assetType', 'averageCostAfter', 'createdAt', 'currency', 'date', 'fees', 'note', 'price',
    'quantity', 'quantityAfter', 'realizedPnlHKD', 'recordType', 'settlementAccountSource', 'symbol', 'transactionType', 'updatedAt']);
  assert.deepEqual(await state(), [12, 4_899]);
  const saved = async () => (await first.ref.get()).get('execution');
  const execution = { at: '2026-11-30T10:59:59-05:00', timeZone: 'America/New_York', source: '示範成交單' };
  await web.updateAssetTransaction(first.id, { ...trade, execution });
  assert.deepEqual(await saved(), execution);
  // 舊版畫面不會送出這一欄，修改其他內容時須原樣保留。
  await web.updateAssetTransaction(first.id, { ...trade, note: '只改備註' });
  assert.deepEqual([await saved(), (await first.ref.get()).get('note')], [execution, '只改備註']);
  await web.updateAssetTransaction(first.id, { ...trade, execution: null });
  assert.equal('execution' in (await first.ref.get()).data()!, false);
  assert.deepEqual(await state(), [12, 4_899], '補充成交資料不會改動持倉及現金');
  await web.createAssetTransaction({ ...trade, quantity: 1, execution });
  assert.deepEqual((await trades()).filter((doc) => doc.get('execution')).map((doc) => doc.get('execution')), [execution]);
});
console.log(`資料庫整合檢查全部通過，共 ${checks.length} 項。`);
process.exit(0);
