/**
 * 上線前乙五（模型邊界，全部以替身執行，不產生費用）及乙六（大型組合容量及效能）。
 * 用法：node modelCapacity.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, startStack } from './stack.mjs';
import { connect, eachDay, holdings, PRIVATE, seedAssets, seedSnapshot, Timestamp } from './fixtures.mjs';

const { ISOLATED_BUILDS, ISOLATED_FIREBASE_TOOLS, ISOLATED_DIR } = process.env;
const wanted = process.argv.slice(2);
const V2 = { REPORT_V2_ENABLED: 'true', REPORT_V2_DATA_CAPTURE: 'true', REPORT_V2_MODEL_NARRATIVE: 'true', ANTHROPIC_API_KEY: 'isolated-not-a-key' };
const MONTH = '2026-11';
const results = [];
mkdirSync(join(ISOLATED_DIR, 'evidence'), { recursive: true });

async function environment(name, ports, run) {
  if (wanted.length && !wanted.includes(name)) return;
  const stack = await startStack({ name, firebaseTools: ISOLATED_FIREBASE_TOOLS, ports });
  const store = connect(stack, name);
  const check = async (title, body) => {
    const started = Date.now(); let entry;
    try { entry = { group: name, title, status: '通過', detail: (await body()) ?? null }; } catch (error) { entry = { group: name, title, status: '失敗', error: String(error.stack).slice(0, 900) }; }
    entry.ms = Date.now() - started; results.push(entry); console.log(`[${name}] ${entry.status} ${title} ${entry.ms}ms${entry.error ? `\n${entry.error}` : ''}`);
  };
  const generate = async (month = MONTH) => {
    const started = await store.api('/api/cron-monthly-analysis', { method: 'POST', body: { reportVersion: 2, month, jobId: randomUUID() } });
    assert.equal(started.status, 202, started.text.slice(0, 300));
    for (let turn = 0; turn < 600; turn += 1) { const { body } = await store.api(`/api/cron-monthly-analysis?jobId=${started.body.job.id}`); if (body.job.status !== 'running') return body.job; await new Promise((done) => setTimeout(done, 50)); }
    throw new Error('工作沒有完成');
  };
  try { await stack.serve({ root: repo, build: join(ISOLATED_BUILDS, 'new'), env: V2 }); await run({ stack, ...store, check, generate }); } finally { await store.close(); await stack.close(); }
}

/** 文件大小按資料庫官方公式估算：字串以 UTF-8 位元組加一、數字及時間八位元組、布林及空值一位元組、欄名以字串計。 */
const size = (value) => {
  if (value === null || value === undefined || typeof value === 'boolean') return 1;
  if (typeof value === 'number' || value?.toDate) return 8;
  if (typeof value === 'string') return Buffer.byteLength(value) + 1;
  if (Array.isArray(value)) return value.reduce((sum, entry) => sum + size(entry), 0);
  return Object.entries(value).reduce((sum, [key, entry]) => sum + Buffer.byteLength(key) + 1 + size(entry), 0);
};

const FAILURES = [
  ['good', null, '完整正文'], ['refusal', /拒絕|拒答/, '模型拒答'], ['quota', /用量|額度|超出/, '請求過多'], ['credit', /餘額|額度|用量/, '額度用盡'], ['busy', /繁忙/, '服務繁忙'], ['timeout', /逾時|時限/, '逾時'],
  ['offline', /連線|連接/, '連線失敗'], ['auth', /憑證/, '憑證無效'], ['empty', /空白|沒有/, '空白回覆'], ['cut', /模型回應未完成/, '內容過長被截斷'],
  ['forgedAmount', /核對/, '虛構金額'], ['forgedFact', /核對/, '虛構事實編號'], ['forgedEvidence', /核對/, '虛構證據編號'], ['instruction', /核對/, '交易指令'], ['schema', /核對/, '缺少欄位'], ['notJson', /核對/, '不是結構化內容'], ['truncatedJson', /核對/, '結構不完整'],
];

await Promise.all([
  environment('model', 8800, async ({ stack, app, clear, docs, doc, check, generate, api }) => {
    await clear(); stack.clearOutgoing(); stack.setState({ quotes: {} });
    await seedAssets(app, Date.now()); await Promise.all(eachDay('2026-10-01', '2026-12-01').map((date) => seedSnapshot(app, date)));
    let turn = 0; let numbers = null;
    const change = () => app.collection('assets').doc('s0').update({ note: `第${turn += 1}次` });
    const attempt = async (model) => { stack.setState({ quotes: {}, model, modelReset: randomUUID() }); await app.collection('accountCashFlows').doc('step').set({ accountSource: 'Other', type: 'deposit', amount: 1, currency: 'HKD', date: '2026-11-10', note: `${turn}` }); await change(); const from = stack.outgoing().length; const job = await generate(); return { job, saved: await doc(`analysisSessions/${job.sessionDocId}`), calls: stack.outgoing().slice(from).filter((entry) => entry.host === 'api.anthropic.com') }; };
    const clean = async () => { const every = await docs('analysisSessions'); await Promise.all(every.map((entry) => app.collection('analysisSessions').doc(entry.id).delete())); };
    for (const [mode, reason, label] of FAILURES) await check(`持續${label}：${reason ? '保存數據版並標明原因' : '保存完整月報'}`, async () => {
      await clean(); const { job, saved, calls } = await attempt(mode); assert.equal(job.status, 'succeeded', JSON.stringify(job).slice(0, 300));
      assert.equal(saved.isTimeoutFallback ?? false, reason !== null, saved.result?.slice(0, 200)); if (reason) assert.match(`${job.message}\n${saved.result.slice(0, 500)}`, reason);
      for (const forged of ['88,888', '示範公司宣佈', '立即買入', '以下是本月分析']) assert.ok(!JSON.stringify(saved).includes(forged), `不可保存${forged}`);
      const facts = JSON.stringify([saved.reportFactsPayload.v2.balances, saved.reportFactsPayload.v2.holdings, saved.reportFactsPayload.v2.allocation]); numbers ??= facts; assert.equal(facts, numbers, '各種情況的計算結果必須相同');
      assert.ok(calls.length >= 1 && calls.length <= (mode === 'cut' ? 3 : 2), `呼叫 ${calls.length} 次`); return { 訊息: job.message, 呼叫: calls.length };
    });
    for (const [first, label] of [['forgedAmount', '虛構金額'], ['instruction', '交易指令'], ['notJson', '結構錯誤'], ['forgedEvidence', '虛構證據']]) await check(`首次${label}、第二次合格：拒收首份並採用第二份`, async () => {
      await clean(); const { job, saved, calls } = await attempt([first, 'good']); assert.equal(job.status, 'succeeded'); assert.equal(saved.isTimeoutFallback ?? false, false); assert.equal(calls.length, 2); assert.ok(!/88,888|立即買入|示範公司宣佈/.test(JSON.stringify(saved))); return job.message;
    });
    await check('數據版可在模型恢復後重新生成；編號永久遞增', async () => {
      await clean(); const failed = await attempt('busy'); const fixed = await attempt('good'); const [one, two] = [failed, fixed].map(({ job }) => Number(job.sessionDocId.slice(-4))); assert.equal(two, one + 1); assert.equal(failed.saved.isTimeoutFallback, true); assert.equal(fixed.saved.isTimeoutFallback ?? false, false); return [one, two];
    });
    await check('計算資料損壞及權限錯誤：列明資料問題，不可偽裝成模型失敗，亦不可補數', async () => {
      await clean(); stack.setState({ quotes: {}, model: 'good' }); const from = stack.outgoing().length;
      const ref = app.collection('portfolioSnapshots').doc('daily-2026-12-01'); const good = (await ref.get()).data(); await ref.update({ fxRatesUsed: { HKD: 1, JPY: 0.05, USD: 'x' }, holdings: good.holdings.map(({ marketValueHKD, ...row }) => row) });
      const job = await generate(); const kept = await docs('analysisSessions'); await ref.set(good);
      const denied = await api('/api/cron-monthly-analysis', { method: 'POST', code: 'wrong', body: { reportVersion: 2, month: MONTH, jobId: randomUUID() } }); assert.equal(denied.status, 401);
      const closing = kept[0]?.reportFactsPayload.v2.balances.closing.netAssetsHKD ?? null; const issues = kept[0]?.reportFactsPayload.v2.quality.issues.filter((entry) => /匯率/.test(entry.message)).map((entry) => entry.message) ?? [];
      assert.equal(closing, null, `匯率損壞時不可列出期末淨資產：${closing}`); assert.ok(job.status === 'failed' || issues.length > 0); assert.ok(!/模型|拒絕|繁忙|逾時/.test(job.message ?? job.error ?? ''), job.message);
      return { 期末淨資產: closing, 限制: issues.slice(0, 2), 狀態: job.status, 訊息: job.message ?? job.error, 模型呼叫: stack.outgoing().slice(from).filter((entry) => entry.host === 'api.anthropic.com').length };
    });
    await check('送往模型的內容：沒有私隱標記、成本或帳戶名稱', async () => {
      const text = stack.outgoing().filter((entry) => entry.host === 'api.anthropic.com').map((entry) => entry.body).join('\n'); assert.ok(text.length > 1_000);
      assert.deepEqual([...PRIVATE, '71.23', 'Futu', '"IB"'].filter((mark) => text.includes(mark)), []); assert.ok(!/averageCost["\\]*\s*[:=]/.test(text), '指示文字可提及成本規則，但不可送出成本數值'); return `${text.length} 字`;
    });
  }),
  environment('capacity', 8820, async ({ stack, app, clear, docs, doc, check, generate, api }) => {
    const rows = [...Array.from({ length: 78 }, (_, index) => ({ id: `h${index}`, symbol: `${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26))}Z`, name: `示範持倉名稱較長的上市公司股份有限公司${index}`, assetType: index % 5 === 0 ? 'etf' : 'stock', accountSource: ['IB', 'Futu', 'Other'][index % 3], currency: index % 7 === 0 ? 'HKD' : index % 11 === 0 ? 'JPY' : 'USD', quantity: 13.37 + index, averageCost: 80.123, price: 100 + index })), ...holdings.slice(-2)];
    const load = async (trades, flows) => {
      await clear(); stack.setState({ quotes: {}, model: 'good' }); await seedAssets(app, Date.now(), rows); await Promise.all(eachDay('2026-10-01', '2026-12-01').map((date, day) => seedSnapshot(app, date, { rows, price: (row) => (row.assetType === 'cash' ? row.price : row.price * (1 + day / 500)) })));
      for (let from = 0; from < trades; from += 400) { const batch = app.firestore.batch(); for (let index = from; index < Math.min(trades, from + 400); index += 1) { const row = rows[index % 78]; batch.set(app.collection('assetTransactions').doc(`t${index}`), { assetId: row.id, assetName: row.name, symbol: row.symbol, assetType: row.assetType, accountSource: row.accountSource, transactionType: index % 2 ? 'buy' : 'sell', quantity: 1 + (index % 7), price: row.price, fees: 1.25, currency: row.currency, date: `2026-11-${String(1 + (index % 28)).padStart(2, '0')}`, note: '私隱標記乙 '.repeat(20), realizedPnlHKD: index % 2 ? 0 : 88.5, recordType: 'trade', createdAt: Timestamp.now(), updatedAt: Timestamp.now() }); } await batch.commit(); }
      await Promise.all(Array.from({ length: flows }, (_, index) => app.collection('accountCashFlows').doc(`f${index}`).set({ accountSource: ['IB', 'Futu', 'Other'][index % 3], type: index % 3 ? 'deposit' : 'withdrawal', amount: 1_000 + index, currency: index % 2 ? 'USD' : 'HKD', date: `2026-11-${String(1 + (index % 28)).padStart(2, '0')}`, note: '備註', createdAt: Timestamp.now() })));
    };
    for (const [trades, flows, limit] of [[200, 60, 700], [1_000, 200, 1_000]]) await check(`80 項持倉、${trades} 宗成交、${flows} 宗流水：可保存、大小及時間在限額內`, async () => {
      await load(trades, flows); const from = Date.now(); const job = await generate(); const taken = Date.now() - from; assert.equal(job.status, 'succeeded', JSON.stringify(job).slice(0, 400));
      const saved = await doc(`analysisSessions/${job.sessionDocId}`); const kilobytes = Math.round(size(saved) / 1024); const v2 = saved.reportFactsPayload.v2;
      const parts = Object.entries(v2).map(([key, value]) => [key, Math.round(size(value) / 1024)]).sort((left, right) => right[1] - left[1]).slice(0, 8);
      const review = await api(`/api/cron-monthly-analysis?review=${MONTH}`); assert.equal(review.status, 200);
      const detail = { 文件千位元組: kilobytes, 正文: Math.round(size(saved.result) / 1024), 生成毫秒: taken, 核對接口位元組: review.text.length, 最大部分: parts, 模型輸入字數: Math.max(...stack.outgoing().filter((entry) => entry.host === 'api.anthropic.com').map((entry) => entry.body.length)), 數據版: saved.isTimeoutFallback ?? false, 訊息: job.message };
      console.log(JSON.stringify(detail)); assert.ok(kilobytes < limit, `${kilobytes} KB 超過 ${limit} KB`); assert.ok(taken < 30_000); return detail;
    });
  }),
]);
writeFileSync(join(ISOLATED_DIR, 'model-capacity.json'), JSON.stringify(results, null, 2));
const failed = results.filter((entry) => entry.status !== '通過').length;
console.log(`共 ${results.length} 項，失敗 ${failed} 項`);
process.exit(failed ? 1 : 0);
