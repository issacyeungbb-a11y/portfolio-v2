/**
 * 每日價格、快照及救援的八種情況：真實接口、資料庫模擬器、模擬外部報價及指定日期。
 * 環境：ISOLATED_FIREBASE_TOOLS、ISOLATED_BUILDS、ISOLATED_DIR（見 docs/report-v2/isolated-verification.md）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, startStack } from './stack.mjs';
import { connect, eachDay, holdings, PRIVATE, seedAssets, seedSnapshot } from './fixtures.mjs';

const { ISOLATED_BUILDS, ISOLATED_FIREBASE_TOOLS, ISOLATED_DIR } = process.env;
const results = [];
const HOUR = 3_600_000;
const DAILY = '/api/cron-daily-update';
const RESCUE = '/api/cron-daily-rescue';
const smalls = holdings.filter((row) => /^s\d$/.test(row.id));

async function environment(name, ports, target, scenarios) {
  const stack = await startStack({ name, firebaseTools: ISOLATED_FIREBASE_TOOLS, ports, clock: Math.round((Date.parse(target) - Date.now()) / 1000) });
  const store = connect(stack, name);
  const { app, api, doc, docs } = store;
  // 刻意提供假的模型憑證，證明後備報價關閉時即使有憑證亦不會查價。
  await stack.serve({ root: repo, build: join(ISOLATED_BUILDS, 'new'), env: { REPORT_V2_ENABLED: 'true', REPORT_V2_DATA_CAPTURE: 'true', GEMINI_API_KEY: 'isolated-not-a-key', GOOGLE_API_KEY: 'isolated-not-a-key' } });
  const today = new Date(stack.now() + 8 * HOUR).toISOString().slice(0, 10);
  const tools = {
    ...store, stack, today,
    reset: async (rows) => { await store.clear(); stack.setState({}); stack.clearOutgoing(); await seedAssets(app, stack.now() - 24 * HOUR, rows); },
    run: async (path) => { const { status, body } = await api(path, { cron: true }); return { status, ...body, snapshot: await doc(`portfolioSnapshots/daily-${today}`) }; },
    price: async (id) => (await doc(`assets/${id}`)).currentPrice,
    pending: async () => (await docs('priceUpdateReviews')).filter((entry) => entry.status === 'pending').map((entry) => entry.id).sort(),
    noModel: () => assert.equal(stack.outgoing().filter((entry) => /generativelanguage|anthropic/.test(entry.host)).length, 0, '不可查詢模型'),
    untouched: async (ids, prices = {}) => { for (const id of ids) { const { currentPrice } = await doc(`assets/${id}`); assert.equal(currentPrice, prices[id] ?? holdings.find((row) => row.id === id).price, `${id} 價格不可改變`); assert.equal((await app.collection('assets').doc(id).collection('priceHistory').get()).size, 0); } },
  };
  try {
    for (const [title, scenario] of scenarios) {
      const started = Date.now();
      try { results.push({ title, date: today, status: '通過', detail: await scenario(tools), ms: Date.now() - started }); } catch (error) { results.push({ title, date: today, status: '失敗', error: String(error.stack).slice(0, 900), ms: Date.now() - started }); }
      const last = results.at(-1); console.log(`${last.status}：${last.title}${last.error ? `\n${last.error}` : ''}`);
    }
    const sent = JSON.stringify(stack.outgoing());
    assert.ok(!PRIVATE.some((mark) => sent.includes(mark) || sent.includes(encodeURIComponent(mark))), '外送內容含私隱標記');
  } finally { await store.close(); await stack.close(); }
}
const describe = (outcome) => ({ message: outcome.message, snapshot: outcome.snapshot ? { quality: outcome.snapshot.snapshotQuality, coverage: outcome.snapshot.coveragePct, fallback: outcome.snapshot.fallbackAssetCount, missing: outcome.snapshot.missingAssetCount } : '沒有建立' });
const failures = () => results.filter((entry) => entry.status !== '通過').length;
const quotes = (ids, mode) => ({ quotes: Object.fromEntries(ids.map((id) => [holdings.find((row) => row.id === id).symbol, { mode }])) });

const weekday = [
  ['1 正常市場報價', async (t) => {
    await t.reset(); t.stack.setState({ quotes: { '*': { price: 101 }, BTC: { price: 91_000 } } });
    const outcome = await t.run(DAILY);
    assert.equal(outcome.appliedCount, 11); assert.equal(outcome.snapshot.snapshotQuality, 'strict'); assert.equal(await t.price('big'), 101); assert.equal(await t.price('btc'), 91_000);
    assert.equal(outcome.snapshot.fxSource, 'cron_pipeline'); assert.deepEqual(await t.pending(), []);
    const again = await t.run(DAILY); assert.equal(again.skipped, true);
    assert.equal((await t.app.collection('assets').doc('big').collection('priceHistory').get()).size, 1);
    return describe(outcome);
  }],
  ...[['沒有價格', 'missing'], ['沒有報價時間', 'noTime'], ['沒有幣別', 'noCurrency'], ['報價時間過舊', 'stale'], ['報價時間在未來', 'future']].map(([label, mode]) => [`2 小型持倉${label}`, async (t) => {
    await t.reset(); t.stack.setState(quotes(['s0'], mode));
    const outcome = await t.run(DAILY);
    assert.deepEqual(await t.pending(), ['s0']); await t.untouched(['s0']);
    assert.equal(outcome.snapshot.snapshotQuality, 'fallback', '必須標明有資產沿用舊價'); assert.equal(outcome.snapshot.fallbackAssetCount, 1);
    return { ...describe(outcome), reason: (await t.doc('priceUpdateReviews/s0')).invalidReason };
  }]),
  ['2 加密貨幣沒有報價時間', async (t) => {
    await t.reset(); t.stack.setState(quotes(['btc'], 'noTime'));
    const outcome = await t.run(DAILY); assert.deepEqual(await t.pending(), ['btc']); await t.untouched(['btc']);
    return { ...describe(outcome), reason: (await t.doc('priceUpdateReviews/btc')).invalidReason };
  }],
  ['3 單項大型持倉報價失敗，其後 6 救援成功', async (t) => {
    await t.reset(); t.stack.setState(quotes(['big'], 'missing'));
    const outcome = await t.run(DAILY);
    assert.equal(outcome.ok, false); assert.equal(outcome.snapshot, null, '不可建立不可靠的快照'); await t.untouched(['big']);
    const failedAgain = await t.run(RESCUE); assert.equal(failedAgain.snapshot, null); await t.untouched(['big']);
    t.stack.setState({}); const rescued = await t.run(RESCUE);
    assert.equal(rescued.ok, true); assert.equal(rescued.snapshot.snapshotQuality, 'strict'); assert.deepEqual(await t.pending(), []);
    // 救援只重試當日未更新者，其他資產沒有重複寫入。
    assert.equal((await t.app.collection('assets').doc('s0').collection('priceHistory').get()).size, 1);
    const repeated = await t.run(RESCUE); assert.equal(repeated.skipped, true);
    return { 首次: describe(outcome), 來源仍失敗的救援: describe(failedAgain), 來源恢復後的救援: describe(rescued), 再次救援: repeated.message };
  }],
  ['4 多項小型持倉同時失敗（合計超過兩成）', async (t) => {
    await t.reset(); const ids = smalls.slice(0, 5).map((row) => row.id); t.stack.setState(quotes(ids, 'missing'));
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot, null); await t.untouched(ids); assert.deepEqual(await t.pending(), ids);
    return describe(outcome);
  }],
  ['4 市場來源完全中斷', async (t) => {
    await t.reset(); t.stack.setState({ yahoo: 'down', coingecko: 'down', fx: 'down' });
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot, null); await t.untouched(holdings.map((row) => row.id));
    assert.equal((await t.app.get()).data().fxRates.USD, 7.8, '不可以固定匯率覆蓋已保存匯率');
    t.stack.setState({}); const rescued = await t.run(RESCUE); assert.equal(rescued.snapshot?.snapshotQuality, 'strict');
    return { 首次: describe(outcome), 救援: describe(rescued) };
  }],
  ['4 只有匯率查詢失敗', async (t) => {
    await t.reset(); t.stack.setState({ fx: 'down' });
    const outcome = await t.run(DAILY);
    assert.equal(outcome.fxUsingFallback, true); assert.equal((await t.app.get()).data().fxRates.USD, 7.8); assert.equal(outcome.snapshot.fxRatesUsed.USD, 7.8); assert.equal(outcome.snapshot.fxSource, 'persisted');
    return { ...describe(outcome), fxSource: outcome.snapshot.fxSource };
  }],
  ...[['小型', 's0'], ['大型', 'big']].map(([label, id]) => [`2 從未有價格的${label}新持倉查價失敗`, async (t) => {
    await t.reset(holdings.map((row) => (row.id === id ? { ...row, price: 0 } : row)));
    await t.app.collection('assets').doc(id).update({ lastPriceUpdatedAt: null, priceAsOf: null }); t.stack.setState(quotes([id], 'missing'));
    const outcome = await t.run(DAILY); assert.deepEqual(await t.pending(), [id]); await t.untouched([id], { [id]: 0 });
    if (id === 'big') assert.equal(outcome.snapshot, null, '比重大的缺價持倉不可當作零值寫入快照');
    else assert.deepEqual([outcome.snapshot.snapshotQuality, outcome.snapshot.missingAssetCount], ['fallback', 1]);
    return describe(outcome);
  }]),
  ['5 後備報價完全關閉：有模型憑證亦不查詢，亦不寫入估算價', async (t) => {
    await t.reset(); t.stack.setState(quotes(['big', 's0', 's1'], 'missing'));
    await t.run(DAILY); t.noModel(); await t.untouched(['big', 's0', 's1']);
    const manual = await t.api('/api/update-prices', { method: 'POST', body: { assets: [{ assetId: 'big', assetName: holdings[0].name, ticker: 'MSFT', assetType: 'stock', currentPrice: 100, currency: 'USD' }] } });
    assert.equal(manual.status, 200); assert.equal(manual.body.results[0].price, null); t.noModel();
    return { 手動更新: manual.body.results[0].invalidReason };
  }],
  ['6 未授權者不可觸發排程或救援', async (t) => {
    await t.reset();
    for (const path of [DAILY, RESCUE]) for (const headers of [{}, { authorization: 'Bearer wrong' }]) assert.equal((await t.api(path, { headers, code: '' })).status, 401);
    assert.equal((await t.docs('portfolioSnapshots')).length, 0); return { 狀態: 401 };
  }],
];
const weekend = [
  ['7 週末：股票採用週五收市價，加密貨幣採用即時價', async (t) => {
    await t.reset(); t.stack.setState({ quotes: { '*': { price: 102, time: '2026-12-18T21:00:00Z' } } });
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot.snapshotQuality, 'strict');
    const row = outcome.snapshot.holdings.find((entry) => entry.symbol === 'MSFT'); assert.equal(row.quoteAsOf, '2026-12-18T21:00:00.000Z', '必須保留實際報價時間');
    return { ...describe(outcome), quoteAsOf: row.quoteAsOf };
  }],
];
const month = eachDay('2026-12-01', '2026-12-31');
const generate = async (t) => {
  const jobId = crypto.randomUUID();
  const started = await t.api('/api/cron-monthly-analysis', { method: 'POST', body: { reportVersion: 2, month: '2026-12', jobId } });
  if (started.status !== 202) return { status: started.status, message: started.body?.message };
  for (let wait = 0; wait < 80; wait += 1) { const { body } = await t.api(`/api/cron-monthly-analysis?jobId=${started.body.job.id}`); if (body?.job?.status !== 'running') { const session = body.job.sessionDocId ? await t.doc(`analysisSessions/${body.job.sessionDocId}`) : null; return { job: body.job, session, facts: session?.reportFactsPayload?.v2 }; } await new Promise((done) => setTimeout(done, 150)); }
  throw new Error('月報工作沒有完成');
};
const summary = ({ job, facts, message }) => (facts ? { 期末估值: facts.period, 品質: facts.quality.issues.filter((entry) => entry.area !== 'flows').map((entry) => entry.message), 淨資產港元: facts.balances?.netAssets ?? facts.balances } : { job, message });
const crossMonth = [
  ['7 跨月及元旦假期：元旦早上快照採用除夕最後有效價，並成為 12 月月報期末', async (t) => {
    await t.reset(); for (const date of month) await seedSnapshot(t.app, date);
    t.stack.setState({ quotes: { '*': { price: 103, time: '2026-12-31T21:00:00Z' } } });
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot.snapshotQuality, 'strict'); assert.equal(outcome.dateKey, '2027-01-01');
    const report = await generate(t); assert.ok(report.facts, report.message ?? report.job?.error);
    return { ...describe(outcome), 月報: summary(report) };
  }],
  ['8 月初大型持倉缺價：沒有快照，月報不得以零值或估算價代替', async (t) => {
    await t.reset(); for (const date of month) await seedSnapshot(t.app, date);
    t.stack.setState(quotes(['big'], 'missing'));
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot, null);
    const report = await generate(t);
    return { ...describe(outcome), 月報: summary(report) };
  }],
  ['8 月初小型持倉缺價：快照標明沿用舊價，月報同步標示', async (t) => {
    await t.reset(); for (const date of month) await seedSnapshot(t.app, date);
    t.stack.setState(quotes(['s0'], 'noTime'));
    const outcome = await t.run(DAILY); assert.equal(outcome.snapshot.snapshotQuality, 'fallback');
    const report = await generate(t); assert.ok(report.facts, report.message ?? report.job?.error);
    return { ...describe(outcome), 月報: summary(report) };
  }],
];
await Promise.all([
  environment('weekday-a', 8600, '2026-12-15T06:00:00+08:00', weekday.slice(0, 8)),
  environment('weekday-b', 8660, '2026-12-15T06:00:00+08:00', weekday.slice(8)),
  environment('weekend', 8620, '2026-12-20T06:00:00+08:00', weekend),
  environment('month', 8640, '2027-01-01T06:00:00+08:00', crossMonth),
]);
mkdirSync(ISOLATED_DIR, { recursive: true });
writeFileSync(join(ISOLATED_DIR, 'price-scenarios.json'), JSON.stringify(results, null, 2));
console.log(`共 ${results.length} 項，失敗 ${failures()} 項`);
process.exitCode = failures() ? 1 : 0;
