/** 第四階段伺服器接入：證據收集、重試及備援、正文核對、版本及設定。全部使用模擬來源及記憶體資料庫，不連線。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { macro } from '../preview/report-v2/phase4Scenarios.ts';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { runPortfolioAnalysisRequest } from '../server/analyzePortfolio.js';
import { changeReportSettings, getMonthlyFlowReviewView, getReportSettingsView, updateMonthlyReview, withPhase4 } from '../server/monthlyReportV2.js';
import { REPORT_V2_FIXED_INSTRUCTIONS, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import { EvidenceSourceError, FRED_SERIES, isMacroEvidenceEnabled, parseVintages, publicEvidenceSources, readPublication, searchPrompt, readVintageEvidence, searchSource, toSeriesEvidence, VINTAGE_SERIES } from '../server/reportV2Evidence.js';
import type { EvidenceSource } from '../server/reportV2Evidence.ts';
import { AI_CYCLE_BASELINE_SIGNAL } from '../server/aiCycleBaseline.js';
import { classifyEvidence } from '../src/lib/reportV2/evidence.js';
import type { ReportFactsV2 } from '../src/types/reportV2.ts';

type Row = Record<string, any>;
const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-21T02:00:00Z');
const holding = (symbol: string, quantity: number, currentPrice: number, extra: Row = {}) => ({ assetId: symbol, symbol, name: `示範${symbol}`, assetType: 'stock', accountSource: 'Futu', currency: 'USD', quantity, currentPrice, averageCost: 1, ...extra });
const daily = (date: string, price: number) => ({ date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: 7.8, JPY: 0.052 }, holdings: [
  holding('NVDA', 100, price), holding('CASH', 1, 100_000, { assetType: 'cash', currency: 'HKD', name: '示範現金' }),
] });
const rule = { ruleId: 'ai-limit', version: 1, metric: { kind: 'theme', themes: ['ai'] }, denominator: 'net_assets', comparator: '>', threshold: '0.4', release: '回落', reason: '私人門檻理由', effectiveFrom: '2026-10-01', recordedAt: '2026-09-30T00:00:00Z', confirmed: true };
const seed = (): Record<string, Row> => ({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', 70), [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', 80),
  [`${APP}/analysisSettings/report-v2-risk`]: { version: 1, rules: [rule] },
});
const source = (role: 'primary' | 'backup', collect: EvidenceSource['collect'], options: Partial<EvidenceSource> = {}): EvidenceSource => ({ name: `模擬${role}`, role, scopes: ['rates_growth', 'fx_flows', 'ai', 'crypto'], collect, ...options });
const usable = () => [macro('rates_growth', '示範十年期國債收益率', '2026-11-20T05:15:00+08:00', '4.10'), macro('fx_flows', '示範匯率', '2026-11-20', '7.79'), macro('ai', '示範公司公佈', '2026-11-05', null), macro('crypto', '示範監管公佈', '2026-11-05', null),
  macro('rates_growth', '十二月才公佈的通脹', '2026-12-10T21:30:00+08:00', '3.4')];

/** 模型替身：從輸入資料建立正文，方便逐次注入錯誤。 */
function setup(options: { sources?: EvidenceSource[]; answers?: Array<(facts: ReportFactsV2) => string | Promise<string>>; rows?: Record<string, Row> } = {}) {
  const memory = memoryDb(options.rows ?? seed());
  const calls: Row[] = [];
  const answers = options.answers ?? [(facts) => JSON.stringify(simple(facts))];
  const dependencies = {
    db: memory.db, now, readPromptSettings: async () => ({ asset_analysis: '示範讀者背景', general_question: '', asset_report: '' }),
    search: async () => { throw new Error('啟用逐項證據後不應使用舊搜尋'); }, evidenceSources: options.sources ?? [source('primary', async () => usable())],
    analyze: async (request: Row, settings: Row) => {
      calls.push({ ...request, settings });
      const facts = await current(memory.db);
      return { ...request, provider: 'anthropic', model: 'demo', answer: await answers[Math.min(calls.length, answers.length) - 1](facts), generatedAt: '2026-12-21T02:01:00.000Z' };
    },
  } as unknown as NonNullable<Parameters<typeof runMonthlyReportV2>[2]>;
  const session = (revision: number) => memory.data.get(`${APP}/analysisSessions/monthly-2026-11-r000${revision}`) as Row;
  return { ...memory, calls, dependencies, session, v2: (revision: number) => session(revision).reportFactsPayload.v2 as ReportFactsV2 };
}
const current = async (db: Parameters<typeof withPhase4>[1]) => withPhase4((await getMonthlyFlowReviewView('2026-11', { db, now })).facts, db);
const simple = (facts: ReportFactsV2) => {
  const line = (text: string, factIds: string[] = []) => ({ text, factIds, evidenceIds: [] as string[] });
  return { summary: [line(facts.flows.status === 'verified' ? '流水已核實。' : '流水未核實，暫不判斷盈虧。')], changes: [line('淨資產變化為 {{fact:balances.assetChange}}，包含出入金。', ['balances.assetChange'])], health: [line('留意集中程度。')],
    observations: facts.evidence!.items.length ? [{ ...line('利率仍影響成長股估值，盈利改善會推翻判斷。'), evidenceIds: [(facts.evidence!.items.find((entry) => entry.scope === 'rates_growth') ?? facts.evidence!.items[0]).id] }] : [], actions: [line('必須跟進：確認各帳戶流水。')] };
};
const confirm = async (db: Parameters<typeof withPhase4>[1]) => {
  let view = await getMonthlyFlowReviewView('2026-11', { db, now });
  for (const accountSource of view.facts.flows.requiredAccounts) view = await updateMonthlyReview('2026-11', { action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] }, view.review.version, { db, now });
};

test('新旗標預設關閉：沒有啟用時只讀已保存證據，不連線；沒有搜尋憑證便沒有備援搜尋', async () => {
  delete process.env.REPORT_V2_MACRO_EVIDENCE;
  assert.equal(isMacroEvidenceEnabled(), false);
  for (const value of ['1', 'TRUE', 'yes', '']) { process.env.REPORT_V2_MACRO_EVIDENCE = value; assert.equal(isMacroEvidenceEnabled(), false); }
  delete process.env.REPORT_V2_MACRO_EVIDENCE;
  const original = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error('不應連線'); }) as typeof fetch;
  try {
    const run = setup();
    let background = 0;
    const { evidenceSources: _sources, ...rest } = run.dependencies;
    await runMonthlyReportV2('2026-11', 'job', { ...rest, search: (async () => { background += 1; return { summary: '' }; }) as never });
    assert.equal(background, 0, '已超過一星期，不搜尋');
    assert.equal(run.v2(1).evidence!.status, 'unavailable');
    assert.equal([...run.data.keys()].some((key) => key.includes('report-v2-evidence')), false);
  } finally { globalThis.fetch = original; }
  const keys = [process.env.GEMINI_API_KEY, process.env.GOOGLE_API_KEY];
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY;
  assert.equal(publicEvidenceSources(memoryDb({}).db).some((entry) => entry.role === 'backup'), false);
  if (keys[0]) process.env.GEMINI_API_KEY = keys[0];
  if (keys[1]) process.env.GOOGLE_API_KEY = keys[1];
});

test('驗收19：十二月二十一日重做十一月報告，十二月公佈的資料不會送往模型，只保存在事後補充', async () => {
  const requests: Row[] = [];
  const run = setup({ sources: [source('primary', async (request) => { requests.push(request); return usable(); })] });
  await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  assert.deepEqual([requests[0].startAt, requests[0].cutoffAt].map((value) => new Date(value).toISOString()), ['2026-10-31T16:00:00.000Z', '2026-11-30T16:00:00.000Z']);
  assert.deepEqual(Object.keys(requests[0]).sort(), ['cutoffAt', 'monthKey', 'now', 'scopes', 'startAt', 'timeoutMs'], '來源不會收到任何持倉或金額');
  assert.match(run.calls[0].analysisQuestion, /示範十年期國債收益率/);
  assert.doesNotMatch(run.calls[0].analysisQuestion, /十二月才公佈/);
  assert.deepEqual(run.v2(1).evidence!.supplements.map((entry) => entry.title), ['十二月才公佈的通脹']);
  assert.equal(run.v2(1).narrative!.status, 'validated');
});

test('驗收20：主來源超額即切換，備援暫時失敗限試兩次；估值不變，報告照常保存，重做不會產生重複版本', async () => {
  let [primary, backup] = [0, 0];
  const sources = [source('primary', async () => { primary += 1; throw new EvidenceSourceError('quota', 'HTTP 429'); }), source('backup', async () => { backup += 1; throw new Error('fetch failed'); })];
  const run = setup({ sources });
  const first = await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  assert.deepEqual([primary, backup, first.created, first.isTimeoutFallback], [1, 2, true, false]);
  const { evidence, balances } = run.v2(1);
  assert.deepEqual(evidence!.attempts.map((entry) => [entry.role, entry.attempt, entry.outcome]), [['primary', 1, 'quota'], ['backup', 1, 'temporary'], ['backup', 2, 'temporary']]);
  assert.equal(balances.closing!.netAssetsHKD, String(100 * 80 * 7.8 + 100_000));
  assert.match(run.calls[0].analysisQuestion, /本月沒有可用的宏觀證據。不可作宏觀或市場歸因/);
  const again = await runMonthlyReportV2('2026-11', 'job-2', run.dependencies);
  assert.deepEqual([again.sessionDocId, again.created], ['monthly-2026-11-r0001', false]);
  // 其後來源恢復，只補回缺失的範圍，並建立新版本。
  const restored = await runMonthlyReportV2('2026-11', 'job-3', { ...run.dependencies, evidenceSources: [source('primary', async () => usable())] });
  assert.equal(restored.sessionDocId, 'monthly-2026-11-r0002');
  assert.equal(run.v2(1).evidence!.status, 'unavailable', '舊版本保持不變');
});

test('證據快取：已有的範圍不再查詢；月份、截止時間或查詢版本不符即不採用；來源卡住不會阻塞報表', async () => {
  let count = 0;
  const run = setup({ sources: [source('primary', async () => { count += 1; return usable(); })] });
  await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  await runMonthlyReportV2('2026-11', 'job-2', run.dependencies);
  assert.equal(count, 1);
  const key = `${APP}/analysisSettings/report-v2-evidence-2026-11`;
  const saved = run.data.get(key) as Row;
  for (const change of [{ queryVersion: '舊版' }, { monthKey: '2026-10' }, { cutoffAt: '2026-12-31T16:00:00Z' }]) {
    run.data.set(key, { ...saved, ...change });
    assert.equal((await current(run.db)).evidence!.status, 'unavailable');
  }
  run.data.set(key, saved);
  assert.equal((await current(run.db)).evidence!.status, 'available');
  const { collectEvidence } = await import('../server/reportV2Evidence.js');
  const stuck = await collectEvidence({ monthKey: '2026-11', startAt: '2026-11-01T00:00:00+08:00', cutoffAt: '2026-12-01T00:00:00+08:00', saved: { raw: [], attempts: [] }, now, budgetMs: 60, wait: async () => undefined, sources: [source('primary', () => new Promise(() => undefined)), source('backup', async () => usable())] });
  assert.deepEqual(stuck.attempts.map((entry) => entry.outcome), ['temporary', 'budget', 'budget']);
});

test('驗收21：模型把四成門檻改為三成，兩次均拒收；設定及版本不變，保存只有數據的版本', async () => {
  const rewritten = (facts: ReportFactsV2) => JSON.stringify({ ...simple(facts), actions: [{ text: '人工智能主題的警戒線改為三成。', factIds: ['riskRules.rule-ai-limit'], evidenceIds: [] }] });
  const run = setup({ answers: [rewritten] });
  const before = JSON.stringify(run.data.get(`${APP}/analysisSettings/report-v2-risk`));
  const result = await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  assert.equal(run.calls.length, 2);
  assert.match(run.calls[1].analysisQuestion, /上次輸出未獲採用，原因：/);
  assert.match(result.message, /未能通過核對/);
  const { narrative, actions } = run.v2(1);
  assert.deepEqual([narrative!.status, narrative!.problems.includes('threshold_rewritten'), narrative!.content], ['rejected', true, null]);
  assert.deepEqual([actions!.items.find((entry) => entry.id === 'rule:ai-limit')!.threshold!.value, actions!.items.find((entry) => entry.id === 'rule:ai-limit')!.threshold!.version], ['0.4', 1]);
  assert.equal(JSON.stringify(run.data.get(`${APP}/analysisSettings/report-v2-risk`)), before);
  assert.doesNotMatch(run.session(1).result, /三成|30%/);
  assert.match(run.session(1).result, /暫未生成/);
});

test('同版改值：本月首次訂立的門檻亦按已保存版本核對；沿用原值並暫停判斷，設定、舊版本及原因均保留', async () => {
  const run = setup();
  await runMonthlyReportV2('2026-11', 'first', run.dependencies);
  assert.equal(run.v2(1).risk!.rules[0].status, 'not_triggered');
  const before = JSON.stringify(run.session(1));
  const key = `${APP}/analysisSettings/report-v2-risk`;
  run.data.set(key, { version: 1, rules: [{ ...rule, threshold: '0.3' }] });
  const settings = JSON.stringify(run.data.get(key));
  await runMonthlyReportV2('2026-11', 'second', run.dependencies);
  const saved = run.v2(2).risk!.rules[0];
  assert.deepEqual([saved.status, saved.threshold, saved.conflict!.threshold, run.v2(2).actions!.items.find((entry) => entry.kind === 'rule')!.threshold!.value], ['unavailable', '0.4', '0.3', '0.4']);
  assert.match(run.calls.at(-1)!.analysisQuestion, /人工智能曝險：未能判斷/);
  assert.doesNotMatch(run.calls.at(-1)!.analysisQuestion, /人工智能曝險[^\n]*(?:觸發|30\.00%)/);
  assert.match(run.session(2).result, /./);
  assert.deepEqual([JSON.stringify(run.session(1)), JSON.stringify(run.data.get(key))], [before, settings]);
  // 相同衝突重做不會產生新版本；設定畫面同樣列出原因。
  assert.equal((await runMonthlyReportV2('2026-11', 'third', run.dependencies)).created, false);
  assert.match((await getReportSettingsView('2026-11', { db: run.db, now })).tracked.find((entry) => entry.kind === 'rule')!.conflict!, /門檻衝突/);
});

test('驗收23：虛構證據、錯誤金額及逾時均使用數據版；已確認的舊版本逐字不變', async () => {
  const forged = (facts: ReportFactsV2) => JSON.stringify({ ...simple(facts), observations: [{ text: '示範公司宣佈新產品。', factIds: [], evidenceIds: ['E-ffffffffff'] }] });
  const amount = (facts: ReportFactsV2) => JSON.stringify({ ...simple(facts), summary: [{ text: '本月獲利 HKD 88,888。', factIds: [], evidenceIds: [] }] });
  const run = setup();
  await runMonthlyReportV2('2026-11', 'job', run.dependencies);
  const confirmed = JSON.stringify(run.session(1));
  const attempt = async (answers: Array<(facts: ReportFactsV2) => string | Promise<string>>, extra: number) => {
    run.data.set(`${APP}/accountCashFlows/late-${extra}`, { accountSource: 'Other', type: 'deposit', amount: extra, currency: 'HKD', date: '2026-11-25' });
    let calls = 0;
    const analyze = async (request: Row) => { calls += 1; return { ...request, provider: 'anthropic', model: 'demo', answer: await answers[Math.min(calls, answers.length) - 1](await current(run.db)), generatedAt: '2026-12-21T02:01:00.000Z' }; };
    return { ...await runMonthlyReportV2('2026-11', `job-${extra}`, { ...run.dependencies, analyze: analyze as never }), calls };
  };
  const bad = await attempt([forged], 1);
  assert.deepEqual([bad.calls, bad.isTimeoutFallback, run.v2(2).narrative!.problems], [2, true, ['unknown_evidence']]);
  assert.doesNotMatch(run.session(2).result, /宣佈新產品|E-ffffffffff/);
  // 第一次錯誤、第二次正確：採用修正後的正文。
  const repaired = await attempt([amount, (facts) => JSON.stringify(simple(facts))], 2);
  assert.deepEqual([repaired.calls, repaired.isTimeoutFallback, run.v2(3).narrative!.status, run.v2(3).narrative!.attempts], [2, false, 'validated', 2]);
  assert.doesNotMatch(run.session(3).result, /88,888/);
  const late = await attempt([() => { throw new DOMException('逾時', 'TimeoutError'); }], 3);
  assert.deepEqual([late.calls, run.v2(4).narrative!.status], [1, 'timeout']);
  assert.ok(run.v2(4).balances.closing!.netAssetsHKD);
  assert.equal(JSON.stringify(run.session(1)), confirmed);
  // 數據版可重新生成：另建新版本，不覆蓋原有數據版。
  const timedOut = JSON.stringify(run.session(4));
  assert.equal((await runMonthlyReportV2('2026-11', 'job-9', run.dependencies)).sessionDocId, 'monthly-2026-11-r0005');
  assert.equal(JSON.stringify(run.session(4)), timedOut);
  assert.ok(run.v2(5).changes!.reasons.includes('補回上一版未生成的正文'));
});

test('驗收24：相同排程只存一份；遲到入金建立新版本，保留原始快照並可查看差異', async () => {
  const run = setup();
  await confirm(run.db);
  const snapshots = JSON.stringify([...run.data.entries()].filter(([key]) => key.includes('portfolioSnapshots')));
  for (const id of ['a', 'b']) assert.equal((await runMonthlyReportV2('2026-11', id, run.dependencies)).sessionDocId, 'monthly-2026-11-r0001');
  assert.equal(run.calls.length, 1);
  assert.equal(run.v2(1).performance.investmentResultHKD, '7800');
  const first = JSON.stringify(run.session(1));
  run.data.set(`${APP}/accountCashFlows/late`, { accountSource: 'Futu', type: 'deposit', amount: 3_000, currency: 'HKD', date: '2026-11-25' });
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db: run.db, now })).reportOutdated, true);
  await confirm(run.db);
  assert.equal((await runMonthlyReportV2('2026-11', 'c', run.dependencies)).sessionDocId, 'monthly-2026-11-r0002');
  const { changes, performance } = run.v2(2);
  assert.equal(performance.investmentResultHKD, '4800');
  assert.deepEqual([changes!.previousId, changes!.previousRevision], ['monthly-2026-11-r0001', 1]);
  const line = changes!.lines.find((entry) => entry.id === 'performance.investmentResult')!;
  assert.deepEqual([line.before, line.after], ['HKD +7,800.00', 'HKD +4,800.00']);
  assert.equal(run.session(2).reportV2.previousRevisionId, 'monthly-2026-11-r0001');
  assert.equal(JSON.stringify(run.session(1)), first);
  assert.equal(JSON.stringify([...run.data.entries()].filter(([key]) => key.includes('portfolioSnapshots'))), snapshots);
  assert.equal((await getMonthlyFlowReviewView('2026-11', { db: run.db, now })).reportOutdated, false);
});

test('上月追蹤由已保存的月報承接：保留原文及持續月份；使用者註明後才列為已處理', async () => {
  const rows = { ...seed(), [`${APP}/portfolioSnapshots/daily-2026-10-01`]: daily('2026-10-01', 60) };
  const run = setup({ rows });
  await runMonthlyReportV2('2026-10', 'oct', { ...run.dependencies, analyze: (async (request: Row) => {
    const facts = await withPhase4((await getMonthlyFlowReviewView('2026-10', { db: run.db, now })).facts, run.db);
    return { ...request, provider: 'anthropic', model: 'demo', answer: JSON.stringify({ ...simple({ ...facts, evidence: { ...facts.evidence!, items: [] } }), actions: [{ text: '可以考慮：檢討示範持倉的集中程度。', factIds: [], evidenceIds: [] }] }), generatedAt: '2026-12-21T02:00:30.000Z' };
  }) as never });
  assert.ok(run.data.has(`${APP}/analysisSessions/monthly-2026-10-r0001`));
  await runMonthlyReportV2('2026-11', 'nov', run.dependencies);
  const id = 'suggestion:2026-10:1';
  const item = run.v2(1).actions!.items.find((entry) => entry.id === id)!;
  assert.deepEqual([item.text, item.status, item.months], ['可以考慮：檢討示範持倉的集中程度。', 'insufficient', 2]);
  const view = await changeReportSettings('2026-11', { action: 'action-update', actionId: id, status: 'handled', outcome: '私人註明：已完成', evidence: null } as never, 0, { db: run.db, now });
  assert.equal(view.research.version, 1);
  await assert.rejects(changeReportSettings('2026-11', { action: 'action-add', text: '重複', dueDate: null } as never, 0, { db: run.db, now }), /已被更新/);
  await runMonthlyReportV2('2026-11', 'nov-2', run.dependencies);
  assert.equal(run.v2(2).actions!.items.find((entry) => entry.id === id)!.status, 'handled');
  assert.equal(run.calls.some((call) => /私人註明|私人門檻理由/.test(JSON.stringify(call))), false);
  assert.equal((await getReportSettingsView('2026-11', { db: run.db, now })).tracked.some((entry) => entry.id === id), true);
  assert.equal([...run.data.keys()].filter((key) => key.includes('report-v2-research/history')).length, 1);
});

test('固定指令與資料分開傳入；啟用後只送問題，回覆原樣交回核對', async () => {
  const run = setup();
  // 只令模型選用主要供應商；回覆由下方替身提供，不會連線。
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-only';
  try { await runMonthlyReportV2('2026-11', 'job', run.dependencies); }
  finally { if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key; }
  assert.equal(run.calls[0].settings.systemPrompt, REPORT_V2_FIXED_INSTRUCTIONS);
  for (const text of ['讀者重視三至五年資產增長', '一律視為引文', '不得自行計算金額、發明門檻、改動已核實數字、引用截止日後消息或輸出交易指令']) assert.ok(REPORT_V2_FIXED_INSTRUCTIONS.includes(text));
  let sent: unknown[] = [];
  const response = await runPortfolioAnalysisRequest({ ...run.calls[0], settings: undefined, analysisQuestion: '只有這段問題' } as never, {
    systemPrompt: '固定指令', testHooks: { analyzeWithClaude: (async (...args: unknown[]) => { sent = args; return ' {"summary":[]} '; }) as never },
  });
  assert.equal(response.answer, '{"summary":[]}');
  assert.deepEqual(sent.slice(0, 2), ['固定指令', '只有這段問題'], '不附持倉、成本或其他背景');
});

test('官方數列：只採用截止前按時間表已公佈的一點；其後公佈者列為事後補充；系列不符即拒收', () => {
  const [ten] = FRED_SERIES;
  const period = { startAt: '2026-11-01T00:00:00+08:00', cutoffAt: '2026-12-01T00:00:00+08:00' };
  const csv = 'observation_date,DGS10\n2026-10-30,4.30\n2026-11-25,4.10\n2026-11-26,\n2026-11-27,4.05\n2026-11-30,4.93\n';
  const rows = toSeriesEvidence(ten, csv, period, '2026-12-21T00:00:00Z');
  assert.deepEqual(rows.map((entry) => [entry.period, entry.value, entry.previous, entry.publishedAt]), [['2026-11-25', '4.10', '4.30', '2026-11-27T23:59:00Z'], ['2026-11-30', '4.93', '4.10', '2026-12-02T23:59:00Z']]);
  assert.throws(() => toSeriesEvidence(ten, csv.replace('DGS10', 'DGS2'), period, '2026-12-21T00:00:00Z'), /沒有回傳/);
  assert.throws(() => toSeriesEvidence(ten, '<html>維護中</html>', period, '2026-12-21T00:00:00Z'), /沒有回傳/);
});

test('會修訂的統計：採用截止前的歷史版本及首次公佈日期；其後新數值及修訂只列為事後補充；版本不符即拒收', async () => {
  const [cpi] = VINTAGE_SERIES;
  const period = { startAt: '2026-11-01T00:00:00+08:00', cutoffAt: '2026-12-01T00:00:00+08:00' };
  type Version = Array<{ period: string; value: string }>;
  const history = (versions: Array<[from: string, points: Version]>) => async (_id: string, dates: string[]) => new Map(dates.map((date) => [date, versions.filter(([from]) => from <= date).at(-1)?.[1] ?? []] as const)) as never;
  const point = (month: string, value: string) => ({ period: `${month}-01`, value });
  const run = async (versions: Array<[string, Version]>, at = '2026-12-21T02:00:00Z') => (await readVintageEvidence(cpi, period, at, history(versions))).map((entry) => [entry.period, entry.publishedAt, entry.value, entry.previous]);
  const september = [point('2026-08', '100'), point('2026-09', '101')];
  const october = [...september, point('2026-10', '102')];
  assert.deepEqual(await run([['2026-10-15', september], ['2026-11-12', october], ['2026-12-10', [...october, point('2026-11', '103')]]]), [['2026-10-01', '2026-11-12', '102', '101'], ['2026-11-01', '2026-12-10', '103', '102']]);
  // 十二月才修訂十月數值：報告仍用當時的 102，修訂另列。
  assert.deepEqual(await run([['2026-10-15', september], ['2026-11-12', october], ['2026-12-05', [...september, point('2026-10', '99')]]]), [['2026-10-01', '2026-11-12', '102', '101'], ['2026-10-01', '2026-12-05', '99', '101']]);
  // 同月之內再修訂：採用截止前最後的數值及其公佈日期。
  assert.deepEqual((await run([['2026-10-15', september], ['2026-11-05', october], ['2026-11-25', [...september, point('2026-10', '102.5')]]]))[0], ['2026-10-01', '2026-11-25', '102.5', '101']);
  assert.deepEqual(await run([['2026-10-15', september]]), [], '本月沒有新公佈，不倒填上月數值');
  // 截止當日的版本不能證明早於香港零時，只可列為未能確定。
  const edge = await readVintageEvidence(cpi, period, '2026-12-21T02:00:00Z', history([['2026-10-15', september], ['2026-11-30', october]]));
  assert.deepEqual(edge.map((entry) => classifyEvidence(entry, Date.parse(period.startAt), Date.parse(period.cutoffAt))), ['publication_uncertain']);
  assert.throws(() => parseVintages('CPIAUCSL', ['2026-11-29'], 'observation_date,CPIAUCSL_20261221\n2026-10-01,102'), /歷史版本/);
  assert.deepEqual(parseVintages('CPIAUCSL', ['2026-11-29'], 'observation_date,CPIAUCSL_20261129\n2026-10-01,102\n2026-11-01,\n').get('2026-11-29'), [{ period: '2026-10-01', value: '102' }]);
});

test('主來源各自查詢一次；一個來源失敗不影響另一來源，下次只重試未成功者', async () => {
  const { collectEvidence } = await import('../server/reportV2Evidence.js');
  const calls: string[] = [];
  let failing = true;
  const sources = [source('primary', async () => { calls.push('甲'); return usable(); }, { name: '甲' }), source('primary', async () => { calls.push('乙'); if (failing) throw new EvidenceSourceError('quota', '429'); return [macro('rates_growth', '示範失業率', '2026-11-06', '4.1')]; }, { name: '乙' }), source('backup', async () => { calls.push('備援'); return []; })];
  const input = { monthKey: '2026-11', startAt: '2026-11-01T00:00:00+08:00', cutoffAt: '2026-12-01T00:00:00+08:00', sources, now, wait: async () => undefined };
  const first = await collectEvidence({ ...input, saved: { raw: [], attempts: [] } });
  assert.deepEqual(calls.splice(0), ['甲', '乙']);
  failing = false;
  const second = await collectEvidence({ ...input, saved: first });
  assert.deepEqual([calls.splice(0), second.raw.length - first.raw.length], [['乙'], 1]);
  assert.equal((await collectEvidence({ ...input, saved: second })).changed, false);
});

test('備援搜尋：只送固定公開主題；標題及日期取自官方網頁，搜尋所報數字不採用；非官方網址及離站轉址放棄', async () => {
  const request = { monthKey: '2026-11', startAt: '2026-11-01T00:00:00+08:00', cutoffAt: '2026-12-01T00:00:00+08:00', scopes: ['rates_growth' as const], now, timeoutMs: 1_000 };
  const prompt = searchPrompt(request);
  assert.doesNotMatch(prompt, /NVDA|持倉|帳戶|金額/);
  const html = (title: string, date: string) => `<html><head><meta property="og:title" content="${title}"><meta property="article:published_time" content="${date}"></head></html>`;
  const visited: string[] = [];
  let sent = '';
  const entries = await searchSource(async (text) => { sent = text; return `結果：[{"scope":"rates_growth","url":"https://www.federalreserve.gov/a.htm","value":"9.99"},{"scope":"rates_growth","url":"https://federalreserve.gov.example.com/b"},{"scope":"rates_growth","url":"http://www.bls.gov/c"},{"scope":"crypto","url":"https://www.sec.gov/d"},{"scope":"rates_growth","url":"https://www.bls.gov/e"}]`; },
    async (url) => { visited.push(url); return url.endsWith('/e') ? { url: 'https://news.example.com/e', html: html('轉址', '2026-11-05') } : { url, html: html('Statement &amp; minutes', '2026-11-05T14:00:00-05:00') }; }).collect(request);
  assert.equal(sent, prompt);
  assert.deepEqual(visited, ['https://www.federalreserve.gov/a.htm', 'https://www.bls.gov/e']);
  assert.deepEqual(entries.map((entry) => [entry.title, entry.publishedAt, entry.value, entry.sourceName]), [['Statement & minutes', '2026-11-05T14:00:00-05:00', null, '美國聯邦儲備局']]);
  assert.equal(readPublication('<title>沒有日期</title>'), null);
  assert.equal(readPublication(html('錯誤日期', '2026-13-45')), null);
});

test('週期監察：訊號於十一月產生才可用；只有十二月的最新訊號時，十一月如實列為缺失，不倒填', async () => {
  const report = async (at: string) => {
    const signal = { ...structuredClone(AI_CYCLE_BASELINE_SIGNAL), generated_at: at, as_of_date: at.slice(0, 10) };
    const run = setup({ rows: { ...seed(), [`${APP}/aiCycle/latest`]: { signalJson: JSON.stringify(signal) } } });
    const ai = publicEvidenceSources(run.db).filter((entry) => entry.scopes.join() === 'ai');
    await runMonthlyReportV2('2026-11', 'job', { ...run.dependencies, evidenceSources: ai });
    const { evidence } = run.v2(1);
    return [evidence!.scopes.find((entry) => entry.scope === 'ai')!.status, evidence!.items.length > 0, evidence!.supplements.length > 0];
  };
  assert.deepEqual(await report('2026-11-20T00:00:00Z'), ['available', true, false]);
  assert.deepEqual(await report('2026-12-20T00:00:00Z'), ['missing', false, true]);
});

test('並行工作：重做期間另一工作已就相同資料存有數據版，本次正文亦被拒收時沿用該版，不另存重複版本', async () => {
  const refused = () => '不是所需的結構 1';
  let nested: Awaited<ReturnType<typeof runMonthlyReportV2>> | undefined;
  const run = setup({ answers: [async () => {
    run.data.set(`${APP}/accountCashFlows/demo-race`, { accountSource: 'Futu', type: 'deposit', amount: 500, currency: 'HKD', date: '2026-11-20' });
    nested = await runMonthlyReportV2('2026-11', 'job-fast', run.dependencies);
    return refused();
  }, refused] });
  const slow = await runMonthlyReportV2('2026-11', 'job-slow', run.dependencies);
  assert.deepEqual([nested!.sessionDocId, nested!.created], ['monthly-2026-11-r0001', true]);
  assert.deepEqual([slow.sessionDocId, slow.created, slow.isTimeoutFallback], ['monthly-2026-11-r0001', false, true]);
  assert.equal(run.session(2), undefined);
  // 其後由使用者再次要求生成，仍會重試並另存新版本。
  const later = await runMonthlyReportV2('2026-11', 'job-later', run.dependencies);
  assert.deepEqual([later.sessionDocId, later.created], ['monthly-2026-11-r0002', true]);
});
