/** 上線前修正：版本編號、模型失敗、送往模型的資料及收費開關。全部使用模擬資料，不連線。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { runAiCycle } from '../server/aiCycle.js';
import { analyzeWithClaude, getAnalyzePortfolioErrorResponse, runPortfolioAnalysisRequest } from '../server/analyzePortfolio.js';
import { buildModelFacts } from '../server/modelFacts.js';
import { createModelIdentity } from '../server/modelIdentity.js';
import { ModelServiceError, modelFailureOf } from '../server/modelService.js';
import { getMonthlyFlowReviewView, withPhase4 } from '../server/monthlyReportV2.js';
import { runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import { publicEvidenceSources } from '../server/reportV2Evidence.js';
import { buildAnalysisRequestFromAssets as buildManualRequest, buildScheduledAnalysisTimeoutFallback } from '../server/scheduledAnalysis.js';
import { bodyFollowsCurrency, reportBody, validateNarrative } from '../src/lib/reportV2/narrative.js';
import type { ReportFactsV2 } from '../src/types/reportV2.ts';

type Row = Record<string, any>;
const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-21T02:00:00Z');
const MARK = '私密標記';
const yahoo = (symbol: string) => ({ priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}` });
const coin = (id: string) => ({ priceSourceName: 'CoinGecko', priceSourceUrl: `https://www.coingecko.com/en/coins/${id}` });
const row = (symbol: string, quantity: number, currentPrice: number, extra: Row = {}) => ({ assetId: symbol, symbol, name: `${MARK}名稱${symbol}`, assetType: 'stock', accountSource: 'Futu', currency: 'USD', quantity, currentPrice, averageCost: 1, ...extra });
const holdings = (price: number) => [
  row('NVDA', 100, price), row('700', 200, 400, { currency: 'HKD' }), row('SECRETFUND', 50, 20, { assetType: 'etf' }), row('BTC', 0.1, 90_000, { assetType: 'crypto', accountSource: 'Crypto' }),
  row('BTC', 0.01, 90_000, { assetId: 'fake', assetType: 'stock' }), row('CASH', 1, 100_000, { assetType: 'cash', currency: 'HKD', accountSource: 'IB' }),
];
const daily = (date: string, price: number) => ({ date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: 7.8, JPY: 0.052 }, holdings: holdings(price) });
const seed = (): Record<string, Row> => ({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', 70), [`${APP}/portfolioSnapshots/daily-2026-12-01`]: { ...daily('2026-12-01', 80), holdings: [...holdings(80), row('NOPRICE', 3, 0, { name: `${MARK}缺價` })] },
  [`${APP}/assets/a`]: { symbol: 'NVDA', name: `${MARK}名稱NVDA`, assetType: 'stock', currency: 'USD', ...yahoo('NVDA') },
  [`${APP}/assets/b`]: { symbol: '700', name: `${MARK}名稱700`, assetType: 'stock', currency: 'HKD', ...yahoo('0700.HK') },
  [`${APP}/assets/c`]: { symbol: 'BTC', name: `${MARK}名稱BTC`, assetType: 'crypto', currency: 'USD', ...coin('bitcoin') },
  [`${APP}/assets/d`]: { symbol: 'SECRETFUND', name: `${MARK}名稱SECRETFUND`, assetType: 'etf', currency: 'USD', priceSourceName: '人手輸入', priceSourceUrl: '' },
  [`${APP}/analysisSettings/report-v2-risk`]: { version: 1, rules: [], scenarios: [{ id: 'mine', name: `${MARK}情境`, origin: 'user', shocks: [{ target: { kind: 'asset', ticker: 'SECRETFUND', assetType: 'etf', currency: 'USD', name: `${MARK}名稱SECRETFUND` }, change: '-0.5' }] }] },
});
const simple = (facts: ReportFactsV2) => {
  const line = (text: string, factIds: string[] = []) => ({ text, factIds, evidenceIds: [] as string[] });
  return { summary: [line('流水未核實，暫不判斷盈虧。')], changes: [line('淨資產變化為 {{fact:balances.assetChange}}，包含出入金。', ['balances.assetChange'])], health: [line('留意集中程度。')], observations: [], actions: [line('必須跟進：確認各帳戶流水。')] };
};
function setup(answer: (request: Row, call: number) => string | Promise<string>, rows = seed()) {
  const memory = memoryDb(rows);
  const calls: Row[] = [];
  const dependencies = {
    db: memory.db, now, readPromptSettings: async () => ({ asset_analysis: `請留意 ${MARK}名稱SECRETFUND 及 SECRETFUND，存放於富途`, general_question: '', asset_report: '' }), evidenceSources: [],
    analyze: async (request: Row, settings: Row) => { calls.push({ ...request, settings }); return { ...request, provider: 'anthropic', model: 'demo', answer: await answer(request, calls.length), generatedAt: '2026-12-21T02:01:00.000Z' }; },
  } as unknown as NonNullable<Parameters<typeof runMonthlyReportV2>[2]>;
  const session = (revision: number) => memory.data.get(`${APP}/analysisSessions/monthly-2026-11-r${String(revision).padStart(4, '0')}`) as Row;
  return { ...memory, calls, dependencies, session, v2: (revision: number) => session(revision).reportFactsPayload.v2 as ReportFactsV2 };
}
const deposit = (run: { data: Map<string, Row> }, id: number) => run.data.set(`${APP}/accountCashFlows/late-${id}`, { accountSource: 'Other', type: 'deposit', amount: id, currency: 'HKD', date: '2026-11-25' });
const good = () => JSON.stringify(simple({} as ReportFactsV2));

test('版本編號永久遞增：刪除最新一版、刪除全部版本及並行生成後均不重用', async () => {
  const run = setup(good);
  const generate = async (job: string) => (await runMonthlyReportV2('2026-11', job, run.dependencies)).sessionDocId;
  assert.equal(await generate('1'), 'monthly-2026-11-r0001');
  deposit(run, 1);
  assert.equal(await generate('2'), 'monthly-2026-11-r0002');
  run.data.delete(`${APP}/analysisSessions/monthly-2026-11-r0002`);
  assert.equal(await generate('3'), 'monthly-2026-11-r0003');
  assert.equal(run.v2(3).changes!.previousId, 'monthly-2026-11-r0001', '差異與仍存在的上一版比較');
  for (const key of [...run.data.keys()]) if (key.includes('/analysisSessions/')) run.data.delete(key);
  assert.equal(await generate('4'), 'monthly-2026-11-r0004');
  assert.equal(run.v2(4).changes, null);
  // 計數器遺失或損壞時，仍以現存最大編號為下限。
  for (const broken of [undefined, { lastRevision: '壞' }, { lastRevision: -3 }, { lastRevision: 1 }]) {
    const key = `${APP}/analysisSettings/report-v2-revisions-2026-11`;
    if (broken) run.data.set(key, broken); else run.data.delete(key);
    const before = Math.max(...[...run.data.keys()].flatMap((entry) => /-r(\d{4})$/.exec(entry)?.[1] ?? []).map(Number));
    deposit(run, 10 + before);
    assert.equal(await generate(`broken-${before}`), `monthly-2026-11-r${String(before + 1).padStart(4, '0')}`);
  }
  // 其他月份各自編號。
  assert.equal([...run.data.keys()].filter((key) => key.includes('report-v2-revisions-')).length, 1);
});

test('模型拒答、超額、繁忙、憑證無效及逾時均存數據版並註明原因；其後可重新生成', async () => {
  const cases: Array<[ConstructorParameters<typeof ModelServiceError>[0], string]> = [
    ['model_refused', '拒絕回答'], ['model_quota', '額度不足'], ['model_busy', '繁忙'], ['model_auth', '憑證無效'], ['model_timeout', '逾時'],
    ['model_empty', '沒有回傳內容'], ['model_incomplete', '未完成'], ['model_unreachable', '未能連接'], ['model_request_rejected', '不接受'], ['model_not_configured', '未設定'],
  ];
  const run = setup((_request, call) => { if (call <= cases.length) throw new ModelServiceError(cases[call - 1][0]); return good(); });
  for (const [index, [reason, words]] of cases.entries()) {
    const result = await runMonthlyReportV2('2026-11', reason, run.dependencies);
    assert.deepEqual([result.created, result.isTimeoutFallback], [true, true], reason);
    assert.match(result.message, new RegExp(words));
    const { narrative, balances } = run.v2(index + 1);
    assert.deepEqual([narrative!.status, narrative!.problems, narrative!.attempts], [reason === 'model_timeout' ? 'timeout' : 'failed', [reason], 1]);
    assert.ok(balances.closing);
    assert.match(run.session(index + 1).result, new RegExp(words));
    assert.doesNotMatch(run.session(index + 1).result, /model_/);
  }
  const recovered = await runMonthlyReportV2('2026-11', 'again', run.dependencies);
  assert.deepEqual([recovered.isTimeoutFallback, run.v2(cases.length + 1).narrative!.status], [false, 'validated']);
});

test('計算、資料庫及權限錯誤照常拋出，不會被當作模型失敗，亦不建立版本', async () => {
  for (const message of ['Firestore DEADLINE_EXCEEDED: request timeout', 'PERMISSION_DENIED', '未能換算匯率', 'transaction aborted']) {
    const run = setup(() => { throw Object.assign(new Error(message), { code: 4 }); });
    await assert.rejects(runMonthlyReportV2('2026-11', 'job', run.dependencies), (error: Error) => error.message === message);
    assert.equal(run.session(1), undefined);
    assert.equal(modelFailureOf(new Error(message)), null);
  }
  const broken = setup(good);
  const failing = { ...broken.dependencies, db: new Proxy(broken.db as object, { get: (target, key) => (key === 'runTransaction' ? async () => { throw new Error('database timeout'); } : Reflect.get(target, key)) }) };
  await assert.rejects(runMonthlyReportV2('2026-11', 'job', failing as never), /database timeout/);
  assert.equal(broken.session(1), undefined);
});

test('沒有模型服務或沒有啟用模型正文：不連線，仍生成完整數據版；資料不變便沿用，不堆疊版本', async () => {
  const original = globalThis.fetch;
  const saved = { key: process.env.ANTHROPIC_API_KEY, gemini: process.env.GEMINI_API_KEY, flag: process.env.REPORT_V2_MODEL_NARRATIVE };
  let connections = 0;
  globalThis.fetch = (async () => { connections += 1; throw new Error('不應連線'); }) as typeof fetch;
  try {
    for (const [flag, key, reason] of [[undefined, 'demo', 'model_disabled'], ['1', 'demo', 'model_disabled'], ['true', undefined, 'model_not_configured']] as const) {
      if (flag === undefined) delete process.env.REPORT_V2_MODEL_NARRATIVE; else process.env.REPORT_V2_MODEL_NARRATIVE = flag;
      if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key;
      process.env.GEMINI_API_KEY = 'demo-other-supplier';
      const run = setup(good);
      const { analyze: _unused, ...dependencies } = run.dependencies;
      const first = await runMonthlyReportV2('2026-11', 'job', dependencies);
      assert.deepEqual([first.created, first.isTimeoutFallback, run.v2(1).narrative!.problems, run.v2(1).narrative!.attempts], [true, true, [reason], 0]);
      const { balances, attribution, risk, stress, flows } = run.v2(1);
      assert.ok(balances.closing && attribution && risk && stress && flows);
      const second = await runMonthlyReportV2('2026-11', 'job-2', dependencies);
      assert.deepEqual([second.created, second.sessionDocId, second.isTimeoutFallback], [false, 'monthly-2026-11-r0001', true]);
    }
    assert.equal(connections, 0);
  } finally {
    globalThis.fetch = original;
    for (const [name, value] of [['ANTHROPIC_API_KEY', saved.key], ['GEMINI_API_KEY', saved.gemini], ['REPORT_V2_MODEL_NARRATIVE', saved.flag]] as const) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

test('供應商錯誤按狀態分類，交回瀏覽器的狀態不會與存取碼錯誤混淆，訊息只用中文', async () => {
  process.env.ANTHROPIC_API_KEY ??= 'demo';
  const cases: Array<[number, unknown, string]> = [
    [429, { error: { type: 'rate_limit_error', message: 'slow down' } }, 'model_quota'], [400, { error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }, 'model_quota'], [402, {}, 'model_quota'],
    [529, { error: { type: 'overloaded_error', message: 'Overloaded' } }, 'model_busy'], [500, {}, 'model_busy'], [503, {}, 'model_busy'], [401, {}, 'model_auth'], [403, {}, 'model_auth'], [400, { error: { message: 'bad' } }, 'model_request_rejected'], [504, {}, 'model_timeout'],
  ];
  const call = (send: () => Promise<Response>) => analyzeWithClaude('s', 'q', 'claude-opus-5-6', 100, 1_000, send as typeof fetch).then(() => null, (error) => error);
  for (const [status, body, reason] of cases) {
    const error = await call(async () => new Response(JSON.stringify(body), { status }));
    assert.equal(modelFailureOf(error), reason, String(status));
    const formatted = getAnalyzePortfolioErrorResponse(error);
    assert.ok(formatted.status >= 500 && !/[A-Za-z]{3,}/.test(formatted.body.message), `${status} ${formatted.body.message}`);
  }
  assert.equal(modelFailureOf(await call(async () => new Response('<html>bad gateway</html>', { status: 502 }))), 'model_busy');
  assert.equal(modelFailureOf(await call(async () => new Response('<html>ok</html>', { status: 200 }))), 'model_unreachable');
  assert.equal(modelFailureOf(await call(async () => { throw new TypeError('fetch failed'); })), 'model_unreachable');
  assert.equal(modelFailureOf(await call(async () => new Response(JSON.stringify({ content: [], stop_reason: 'refusal' })))), 'model_refused');
  assert.equal(modelFailureOf(await call(async () => new Response(JSON.stringify({ content: [], stop_reason: 'end_turn' })))), 'model_empty');
});

test('月報 2.0：首次及重試的模型輸入只有已核實代號及中性標示，正文還原名稱後才保存', async () => {
  let label = '';
  const rows = seed();
  rows[`${APP}/portfolioSnapshots/daily-2026-12-01`] = { ...daily('2026-12-01', 80), date: '2026-12-01' };
  const run = setup((request, call) => {
    const text = request.analysisQuestion as string;
    label = /匿名證券[A-Z]/.exec(text)![0];
    if (call === 1) return JSON.stringify({ ...simple({} as ReportFactsV2), health: [{ text: `${label}必定升值。`, factIds: [], evidenceIds: [] }] });
    const id = new RegExp(`\\[(topHoldings\\.\\d+)\\] ${label}佔淨資產`).exec(text)![1];
    return JSON.stringify({ ...simple({} as ReportFactsV2), health: [{ text: `{{line:${id}}}。`, factIds: [id], evidenceIds: [] }, { text: `${label}佔淨資產為{{fact:${id}}}。`, factIds: [id], evidenceIds: [] }] });
  }, rows);
  const result = await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  assert.equal(result.isTimeoutFallback, false, JSON.stringify(run.v2(1).narrative));
  assert.equal(run.calls.length, 2);
  for (const call of run.calls) {
    const sent = `${call.settings.systemPrompt}\n${call.analysisQuestion}`;
    assert.doesNotMatch(sent, new RegExp(`${MARK}|SECRETFUND|NOPRICE|富途|Futu|(?<![A-Z])IB(?![A-Z])`));
    assert.match(sent, /NVDA/); assert.match(sent, /0700\.HK/); assert.match(sent, /自訂情境A/); assert.match(sent, /匿名證券/);
    assert.equal(call.settings.alreadyDeidentified, true);
  }
  assert.match(run.calls[1].analysisQuestion, new RegExp(`${label}必定升值`));
  const { narrative, holdings: saved } = run.v2(1);
  assert.match(run.session(1).result, new RegExp(MARK));
  assert.doesNotMatch(run.session(1).result, /匿名證券[A-Z]/);
  assert.ok(saved.every((entry) => entry.name.includes(MARK)), '已保存的事實保持原有名稱');
  assert.equal(narrative!.status, 'validated');
  assert.equal(bodyFollowsCurrency(run.v2(1)), true, '還原後每個編號仍對應原有事實');
  for (const currency of ['HKD', 'USD', 'JPY'] as const) assert.doesNotMatch(reportBody(run.v2(1), '', currency), /資料已移除|匿名證券|\{\{/);
});

test('模型事實資料：項目數及數字與原本完全相同，任何自訂文字均不在內', async () => {
  const run = setup(good);
  const facts = await withPhase4((await getMonthlyFlowReviewView('2026-11', { db: run.db, now })).facts, run.db);
  const before = JSON.stringify(facts);
  const { readNamedListings } = await import('../server/publicListing.js');
  const model = buildModelFacts(facts, await readNamedListings(run.db));
  assert.equal(JSON.stringify(facts), before, '不改動原有事實');
  assert.doesNotMatch(JSON.stringify(model.facts), new RegExp(`${MARK}|SECRETFUND`));
  assert.deepEqual(model.facts.holdings.map((entry) => [entry.valueHKD, entry.shareOfNet, entry.quantity, entry.price]), facts.holdings.map((entry) => [entry.valueHKD, entry.shareOfNet, entry.quantity, entry.price]));
  assert.deepEqual([model.facts.balances, model.facts.performance], [facts.balances, facts.performance]);
});

test('中性標示不會被當作核對狀態用語：流水已核實的月份仍可如常引用', async () => {
  const rows = seed();
  rows[`${APP}/portfolioSnapshots/daily-2026-12-01`] = daily('2026-12-01', 80);
  const run = setup(good, rows);
  const facts = await withPhase4((await getMonthlyFlowReviewView('2026-11', { db: run.db, now })).facts, run.db);
  const { readNamedListings } = await import('../server/publicListing.js');
  const model = buildModelFacts({ ...facts, flows: { ...facts.flows, status: 'verified' } }, await readNamedListings(run.db));
  const index = model.facts.holdings.findIndex((entry) => entry.name.startsWith('匿名證券'));
  const id = `topHoldings.${index + 1}`;
  const base = { ...simple(facts), summary: [{ text: '流水已核實。', factIds: [], evidenceIds: [] }] };
  const check = validateNarrative(JSON.stringify({ ...base, health: [{ text: `${model.facts.holdings[index].name}佔淨資產為{{fact:${id}}}。`, factIds: [id], evidenceIds: [] }] }), model.facts);
  assert.deepEqual(check.ok ? [] : check.problems, []);
});

test('識別規則：代號須由相應報價來源核實；數字代號不會改動金額；標籤可重複處理及還原', () => {
  const listings = [{ symbol: 'NVDA', assetType: 'stock', currency: 'USD', ...yahoo('NVDA') }, { symbol: 'BTC', assetType: 'crypto', ...coin('bitcoin') }, { symbol: 'PEPE', assetType: 'crypto', ...coin('pepe') }, { symbol: 'ETH', assetType: 'crypto', ...coin('bitcoin') }];
  const identity = createModelIdentity([
    { ticker: 'NVDA', name: '兒子教育基金', assetType: 'stock', currency: 'USD' }, { ticker: 'BTC', name: 'x', assetType: 'crypto' }, { ticker: 'BTC', name: '假幣', assetType: 'stock' },
    { ticker: 'PEPE', name: 'p1', assetType: 'crypto' }, { ticker: 'ETH', name: 'e1', assetType: 'crypto' }, { ticker: '3350', name: '某公司', assetType: 'stock', currency: 'JPY' }, { ticker: 'A', name: 'A', assetType: 'stock', currency: 'USD' },
    { ticker: 'CASH', name: '家用戶口', assetType: 'cash', currency: 'HKD' }, { ticker: 'CASH', name: '儲備戶口', assetType: 'cash', currency: 'HKD' },
  ], listings);
  assert.equal(identity.identify({ ticker: 'NVDA', name: '兒子教育基金', assetType: 'stock', currency: 'USD' }), 'NVDA');
  assert.equal(identity.identify({ ticker: 'BTC', assetType: 'crypto' }), 'BTC');
  assert.match(identity.identify({ ticker: 'BTC', name: '假幣', assetType: 'stock' }), /^匿名證券/);
  for (const ticker of ['PEPE', 'ETH']) assert.match(identity.identify({ ticker, assetType: 'crypto' }), /^匿名加密貨幣/, '不在對照表或報價頁不符均不當作公開');
  const cash = [identity.identify({ ticker: 'CASH', name: '家用戶口', assetType: 'cash', currency: 'HKD' }), identity.identify({ ticker: 'CASH', name: '儲備戶口', assetType: 'cash', currency: 'HKD' })];
  assert.deepEqual(cash, ['HKD現金A', 'HKD現金B']);
  const text = '兒子教育基金（NVDA）、某公司 3350：現值 3350.00 HKD，3350 股，2026-3350，存於富途的家用戶口；A 及 NVDA';
  const safe = identity.scrub(text);
  assert.doesNotMatch(safe, /教育|某公司|富途|家用/);
  assert.match(safe, /現值 3350\.00 HKD，3350 股，2026-3350/);
  assert.equal(identity.scrub(safe), safe);
  assert.match(identity.restore(safe), /家用戶口/);
});

test('舊版月報、季報、追問及資產分析共用同一入口：主模型、後備模型及重寫均不送自訂名稱', async () => {
  const request = { ...buildManualRequest({
    assets: [{ id: 'internal-id-1', name: `${MARK}甲`, symbol: 'NVDA', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 1, averageCost: 1, currentPrice: 2 }, { id: 'internal-id-2', name: `${MARK}乙`, symbol: 'HOUSEPLAN', assetType: 'bond', accountSource: 'Futu', currency: 'HKD', quantity: 1, averageCost: 1, currentPrice: 2 }] as never,
    category: 'general_question', analysisQuestion: `我持有的 ${MARK}乙 佔比多少？放在富途`, analysisBackground: `${MARK}乙是買樓儲備`, analysisModel: 'claude-opus-5-6', conversationContext: `上次談及 HOUSEPLAN 及 ${MARK}已清倉`,
  }),
    recentTransactions: [{ assetId: 'internal-id-2', assetName: `${MARK}乙`, ticker: 'HOUSEPLAN', transactions: [{ date: '2026-11-01', type: 'buy' as const, quantity: 1, price: 1 }] }],
    priceHistory: [{ assetId: 'gone', assetName: `${MARK}已清倉`, ticker: 'GONE', currency: 'USD', currentPrice: 1, change30dPct: 1, points: [{ date: '2026-11-01', price: 1 }] }],
    recentSnapshots: [{ date: '2026-11-01', totalValueHKD: 1, netExternalFlowHKD: 0, assetCount: 1, holdings: [{ assetId: 'x', ticker: 'HOUSEPLAN', assetName: `${MARK}乙`, currentPrice: 1, marketValueHKD: 1, quantity: 1 }] }] };
  const listings = async () => [{ symbol: 'NVDA', assetType: 'stock', currency: 'USD', ...yahoo('NVDA') }];
  for (const model of ['claude-opus-5-6', 'gemini-3.1-pro-preview'] as const) for (const category of ['general_question', 'asset_analysis', 'asset_report'] as const) {
    const sent: string[] = [];
    let checks = 0;
    const reply = (label: string) => (category === 'general_question' ? JSON.stringify({ answer: `${label}佔比不高。`, usedPortfolioFacts: [label], uncertainty: [], suggestedActions: [] }) : `${label}佔比不高。`);
    const respond = (text: string) => { sent.push(text); return reply(/匿名債券A/.exec(text)![0]); };
    const response = await runPortfolioAnalysisRequest({ ...request, category, analysisModel: model }, {
      relatedInstruments: [{ ticker: 'GONE2', name: `${MARK}期內清倉` }],
      testHooks: { readListings: listings, analyzeWithClaude: (async (system: string, user: string) => respond(`${system}\n${user}`)) as never, analyzeWithGemini: (async (prompt: string) => respond(prompt)) as never,
        generateExternalSearchSummary: async () => ({ summary: '', sources: [], externalEvidence: [], status: 'failed', retrievedAt: '2026-12-01T00:00:00Z' }),
        qualityCheckGeneralAnswer: ({ answer }: { answer: string }) => { checks += 1; return checks === 1 ? { ok: false, failures: [`未交代 ${MARK}乙：${answer}`] } : { ok: true, failures: [] }; } },
    });
    assert.equal(sent.length, category === 'general_question' ? 2 : 1);
    for (const text of sent) { assert.doesNotMatch(text, new RegExp(`${MARK}|HOUSEPLAN|GONE|富途|Futu|internal-id`), `${model} ${category}`); assert.match(text, /NVDA/); }
    assert.match(response.answer, new RegExp(`${MARK}乙佔比不高`));
    assert.equal(response.analysisQuestion, request.analysisQuestion, '保存給使用者的問題維持原文');
  }
});

test('週期分析只送公開代號，回覆還原名稱', async () => {
  const documents = new Map<string, Row>();
  let sent = '';
  const response = await runAiCycle({ action: 'analyze', question: `${MARK}丙應否減持？` }, {
    store: { read: async (id: string) => documents.get(id), write: async (id: string, data: Row) => { documents.set(id, { ...documents.get(id), ...data }); } },
    readHoldings: async () => [{ id: '1', symbol: 'NVDA', name: `${MARK}丙`, assetType: 'stock', accountSource: 'IB', currency: 'USD', marketValue: 100 }, { id: '2', symbol: 'AMD', name: `${MARK}丁`, assetType: 'stock', accountSource: 'IB', currency: 'USD', marketValue: 900 }],
    readListings: async () => [{ symbol: 'NVDA', assetType: 'stock', currency: 'USD', ...yahoo('NVDA') }],
    readFxRates: async () => ({ HKD: 1, USD: 7.8 }), fetchImpl: (async () => { throw new Error('不連線'); }) as never, now: () => new Date('2026-12-21T02:00:00Z'), env: {},
    analyze: async (system: string, user: string) => { sent = `${system}\n${user}`; return { text: '匿名證券A 佔比偏高。', model: 'demo' }; },
  } as never);
  assert.doesNotMatch(sent, new RegExp(`${MARK}|(?<![A-Za-z])AMD(?![A-Za-z])`));
  assert.match(sent, /"代號": ?"NVDA"/); assert.match(sent, /NVDA應否減持/);
  assert.match(response.analysis!.text, new RegExp(`${MARK}丁`));
});

test('免費官方數據與收費搜尋分開控制：有憑證亦不會自動啟用收費搜尋', () => {
  const saved = [process.env.GEMINI_API_KEY, process.env.REPORT_V2_PAID_SEARCH, process.env.REPORT_V2_MACRO_EVIDENCE];
  const backups = () => publicEvidenceSources(memoryDb({}).db).filter((entry) => entry.role === 'backup').length;
  try {
    process.env.GEMINI_API_KEY = 'demo'; process.env.REPORT_V2_MACRO_EVIDENCE = 'true';
    for (const value of [undefined, '', '1', 'TRUE', 'yes', 'false']) { if (value === undefined) delete process.env.REPORT_V2_PAID_SEARCH; else process.env.REPORT_V2_PAID_SEARCH = value; assert.equal(backups(), 0, String(value)); }
    process.env.REPORT_V2_PAID_SEARCH = 'true'; assert.equal(backups(), 1);
    delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY; assert.equal(backups(), 0);
  } finally { for (const [index, name] of ['GEMINI_API_KEY', 'REPORT_V2_PAID_SEARCH', 'REPORT_V2_MACRO_EVIDENCE'].entries()) if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; }
});

test('舊版簡化報告列出實際原因', () => {
  const request = buildManualRequest({ assets: [{ id: 'a', name: '示範', symbol: 'NVDA', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 1, averageCost: 1, currentPrice: 2 }] as never, category: 'asset_analysis', analysisQuestion: 'q', analysisBackground: '', analysisModel: 'claude-opus-5-6' });
  const response = buildScheduledAnalysisTimeoutFallback(request, { title: '示範', model: 'claude-opus-5-6', category: 'asset_analysis', error: new ModelServiceError('model_quota') });
  assert.match(response.answer, /額度不足/); assert.doesNotMatch(response.answer, /超時/); assert.equal(response.isTimeoutFallback, true);
});
