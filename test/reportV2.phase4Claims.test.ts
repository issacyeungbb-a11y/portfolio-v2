/** 第四階段驗收修正：逐句核對數字用途、證據與結論、狀態宣稱，以及保存前重新核實資料及版本。全部使用模擬資料。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { demoNarrative, macro, phase4Demos, phase4Facts } from '../preview/report-v2/phase4Scenarios.ts';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { buildMonthlyQuestionV2, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import { getMonthlyFlowReviewView, updateMonthlyReview, withPhase4 } from '../server/monthlyReportV2.js';
import { CLAIM_GUIDE } from '../src/lib/reportV2/claims.js';
import { compareTime } from '../src/lib/reportV2/evidence.js';
import { renderText, validateNarrative } from '../src/lib/reportV2/narrative.js';
import type { ReportFactsV2 } from '../src/types/reportV2.ts';

type Row = Record<string, any>;
const facts = phase4Facts();
const evidence = (scope: string, title = '') => facts.evidence!.items.find((entry) => entry.scope === scope && entry.title.includes(title))!.id;
const [rate, prices, currency, ai, crypto, company] = [evidence('rates_growth', '收益率'), evidence('rates_growth', '物價'), evidence('fx_flows'), evidence('ai'), evidence('crypto'), evidence('company', '晶片')];
const problems = (text: string, evidenceIds: string[] = [], factIds: string[] = []): string[] => {
  const draft = structuredClone(demoNarrative(facts)) as Row;
  draft.changes.push({ text, evidenceIds, factIds: [...new Set([...factIds, ...[...text.matchAll(/\{\{(?:fact|line):([^{}]+)\}\}/g)].map((match) => match[1])])] });
  const result = validateNarrative(JSON.stringify(draft), facts);
  return 'problems' in result ? result.problems : [];
};
const rejects = (code: string, cases: Array<string | [string, string[]?, string[]?]>) => {
  for (const entry of cases) { const [text, ids, listed] = typeof entry === 'string' ? [entry] : entry; assert.ok(problems(text, ids, listed).includes(code), `${text} → ${problems(text, ids, listed).join() || '通過'}`); }
};
const accepts = (cases: Array<string | [string, string[]?, string[]?]>) => {
  for (const entry of cases) { const [text, ids, listed] = typeof entry === 'string' ? [entry] : entry; assert.deepEqual(problems(text, ids, listed), [], text); }
};

test('數字只可按系統標籤所列用途稱呼；換上任何其他名稱均拒收', () => {
  rejects('fact_purpose_mismatch', [
    '本月淨入金為{{fact:performance.investmentResult}}。', '期初淨資產為{{fact:balances.closingNet}}。', '投資損益為{{fact:balances.closingNet}}。', '可動用現金為{{fact:balances.closingNet}}。', '正式自然月回報為{{fact:performance.estimatedMonth}}。',
    'DEMO-AI佔淨資產為{{fact:topHoldings.3}}。', '人工智能曝險為{{fact:riskRules.rule-demo-ai-limit}}。', '加密資產主題的警戒線為{{fact:riskRules.rule-demo-ai-limit}}。', '投資損益為{{fact:performance.investmentResult}}，包含出入金。',
    '必須跟進：覆核帳戶流水，狀態為{{fact:tracking.suggestion:2026-10:1}}。', ['DEMO-AI佔比偏高。', [], ['topHoldings.2']],
  ]);
  accepts(['{{line:performance.investmentResult}}。', '人工智能曝險為{{fact:riskThemes.theme-ai}}。', '自然月估算回報為{{fact:performance.estimatedMonth}}。', '淨資產增加{{fact:balances.assetChange}}，包含出入金。', '本月錄得盈利{{fact:performance.investmentResult}}。']);
  // 由系統產生的句子，名稱與數值同取自一項事實，並隨所選幣別更新。
  assert.equal(renderText('{{line:performance.investmentResult}}', facts, 'HKD'), '投資損益為 HKD +14,040.00');
  assert.match(renderText('{{line:performance.investmentResult}}', facts, 'USD'), /^投資損益為 USD/);
});

test('證據須與結論的主題、方向及影響對象相符；事件只可引用證據標題', () => {
  rejects('evidence_mismatch', [
    ['通脹回升。', [prices]], ['通脹回落。', [currency]], ['收益率上升。', [rate]], ['匯率影響成長股。', [currency]], ['利率影響加密資產。', [rate]], ['利率影響成長股。', [currency]], ['人工智能需求影響債券。', [ai]],
    [`{{line:macro.${currency}}}，屬成長股估值的背景。`, [currency]], ['聯儲局宣佈加息。', [rate]], ['利率令成長股下跌。', [rate]], ['示範智能晶片業績理想。', [company]], ['「聯儲局加息」已公佈。', [rate]], ['「示範大型雲端公司提高資本開支指引」已公佈，涉及持倉為ETH。', [ai]],
  ]);
  rejects('claim_not_verifiable', ['公司剛公佈業績。', '盈利大幅上升。', '公司管理層辭職。', '中東局勢緊張。', '客戶取消訂單。', '成長股或會受惠。', '組合穩健。', '風險可控。', '「示範監管機構公佈託管新規」已公佈。']);
  accepts([
    ['通脹回落。', [prices]], ['收益率較前值回落。', [rate]], [`{{line:macro.${rate}}}，屬成長股估值的背景。`, [rate]], ['利率仍影響成長股估值。', [rate]], ['加密監管影響加密資產。', [crypto]],
    ['「示範大型雲端公司提高資本開支指引」已公佈，涉及持倉為示範智能晶片。', [ai]],
  ]);
  // 只收緊「因為」的用法：可連接資料限制，不可解釋升跌。
  assert.ok(problems('利率影響成長股，因此組合錄得盈利。', [rate], ['performance.investmentResult']).length);
});

test('採納及處理宣稱須有使用者註明；執行指令不論用語一律拒收', () => {
  rejects('contradicts_status', ['建議已落實。', '上月事項已完成。', ['上月建議已獲採納。', [], ['tracking.suggestion:2026-10:1']], '跟進事項已經處理。', '流水未核實。', '沒有取得宏觀證據。']);
  const handled = phase4Facts({ settings: { records: [], actions: [], version: 1, updates: [{ id: 'u', actionId: 'suggestion:2026-10:1', monthKey: '2026-11', status: 'handled', outcome: '是', evidence: null, recordedAt: '2026-11-28T10:00:00+08:00' }] } });
  const draft = { ...demoNarrative(handled), observations: [], changes: [{ text: '上月建議已處理。', factIds: ['tracking.suggestion:2026-10:1'], evidenceIds: [] }] };
  assert.ok(validateNarrative(JSON.stringify(draft), handled).ok);
  for (const text of [
    '請沽清全部。', '明早清空持倉。', '套現離場。', '轉倉至現金。', '把資金調往債券。', '必須跟進：止蝕。', '可以考慮：分段入貨。', '必須跟進：研究沽出示範新創企業。', '必須跟進：將持倉降至零。', '可以考慮：換馬。', '不可不沽清持倉。', '宜趁高套利。', '如利率上升，應減持長債。',
    '暫時不建議：持有示範智能晶片。', '留意集中風險，請清倉。', 'Sell all positions.', '请立即卖出。', '必須跟進：利率影響成長股。',
  ]) assert.notDeepEqual(problems(text, text.includes('利率影響') ? [rate] : []), [], text);
  accepts(['必須跟進：覆核帳戶流水及匯率紀錄。', '暫時不建議：加倉示範智能晶片。', '如觸發警戒線，須覆核持倉比重。', '不可推斷換倉原因。']);
});

test('送往模型的每一句示範均能通過同一套核對', () => {
  for (const { examples } of CLAIM_GUIDE) accepts(examples);
  const question = buildMonthlyQuestionV2(facts, { summary: '月外樣本', available: true });
  for (const { examples } of CLAIM_GUIDE) for (const text of examples) assert.ok(question.includes(text), text);
  assert.doesNotMatch(question, /月外樣本/, '沒有逐項日期及來源的摘要，不論呼叫者如何傳入亦不送往模型');
});

test('預覽每個個案的示範正文均與該個案的狀態相符；門檻已獲批准變更時，不可再稱沿用', () => {
  assert.deepEqual(phase4Demos().map((entry) => entry.facts.narrative?.status), ['validated', 'validated', 'rejected', 'validated', 'validated']);
  const approved = phase4Demos()[3].facts;
  const draft = { ...demoNarrative(approved), health: [{ text: '人工智能主題的警戒線為{{fact:riskRules.rule-demo-ai-limit}}，沿用已核准的門檻。', factIds: ['riskRules.rule-demo-ai-limit'], evidenceIds: [] }] };
  const result = validateNarrative(JSON.stringify(draft), approved);
  assert.deepEqual('problems' in result && result.problems, ['contradicts_status']);
});

test('時間按實際時刻比較，不受時區寫法影響；只有日期者按最遲可能時刻計算', () => {
  assert.ok(compareTime('2026-11-10T13:00:00+08:00', '2026-11-10T08:00:00Z') < 0);
  assert.equal(compareTime('2026-11-10T16:00:00+08:00', '2026-11-10T08:00:00Z'), 0);
  assert.ok(compareTime('2026-11-10', '2026-11-10T23:00:00Z') > 0);
  assert.ok(compareTime('2026-11-10T08:00:00.000Z', '2026-11-10T08:00:00Z') === 0);
});

const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-21T02:00:00Z');
const seed = () => Object.fromEntries([['2026-11-01', 70], ['2026-12-01', 80]].map(([date, price]) => [`${APP}/portfolioSnapshots/daily-${date}`, {
  date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: 7.8 },
  holdings: [{ assetId: 'DEMO', symbol: 'DEMO', name: '示範股票', assetType: 'stock', currency: 'USD', quantity: 100, currentPrice: price, accountSource: 'Futu', averageCost: 1 }],
}]));
/** 第一次呼叫模型時停住，期間執行指定改動，再放行。 */
async function delayed(change: (run: { db: Parameters<typeof withPhase4>[1]; data: Map<string, any>; start: (id: string) => ReturnType<typeof runMonthlyReportV2> }) => Promise<void>, options: { every?: boolean; fail?: boolean } = {}) {
  const { db, data } = memoryDb(seed());
  const view = () => getMonthlyFlowReviewView('2026-11', { db, now });
  const initial = await view();
  await updateMonthlyReview('2026-11', { action: 'confirm', accountSource: 'Futu', digest: initial.facts.flows.digestByAccount.Futu }, 0, { db, now });
  let calls = 0;
  const dependencies = {
    db, now, readPromptSettings: async () => ({ asset_analysis: '', general_question: '', asset_report: '' }), search: async () => { throw new Error('不應使用舊搜尋'); },
    evidenceSources: [{ role: 'primary', name: '模擬來源', scopes: ['fx_flows'], collect: async () => [macro('fx_flows', '美元兌港元匯率', '2026-11-10T12:00:00+08:00', '7.79')] }],
    analyze: async (request: Row) => {
      calls += 1;
      if (calls === 1 || options.every) await change({ db, data, start });
      if (options.fail) throw new DOMException('逾時', 'TimeoutError');
      const item = (text: string) => ({ text, factIds: [], evidenceIds: [] });
      return { ...request, provider: 'anthropic', model: 'demo', answer: JSON.stringify({ summary: [item('集中程度偏高。')], changes: [item('淨資產變化不代表投資盈虧。')], health: [item('留意集中風險。')], observations: [], actions: [item('暫時不建議：維持觀察。')] }), generatedAt: '2026-12-21T02:01:00.000Z' };
    },
  } as unknown as Parameters<typeof runMonthlyReportV2>[2];
  const start = (id: string) => runMonthlyReportV2('2026-11', id, dependencies);
  const outcome = await start('old').then((value) => ({ value, error: null }), (error: Error & { status?: number }) => ({ value: null, error }));
  const reports = [...data.entries()].filter(([key]) => key.startsWith(`${APP}/analysisSessions/`)).map(([, value]) => value.reportFactsPayload.v2 as ReportFactsV2);
  return { outcome, reports, calls: () => calls, view, data, start };
}
const flow = (amount: number) => ({ accountSource: 'Futu', type: 'deposit', amount, currency: 'HKD', date: '2026-11-25' });

test('生成期間資料、設定、核對或證據任何一項改變，均以最新資料重做，過時內容不會保存', async () => {
  const changes: Record<string, (run: { db: Parameters<typeof withPhase4>[1]; data: Map<string, any> }) => Promise<void>> = {
    流水: async ({ data }) => { data.set(`${APP}/accountCashFlows/late`, flow(3_000)); },
    快照: async ({ data }) => { const key = `${APP}/portfolioSnapshots/daily-2026-12-01`; const row = structuredClone(data.get(key)); row.holdings[0].currentPrice = 81; data.set(key, row); },
    風險設定: async ({ data }) => { data.set(`${APP}/analysisSettings/report-v2-risk`, { version: 1, rules: [{ ruleId: 'x', version: 1, metric: { kind: 'largest_holding' }, denominator: 'net_assets', comparator: '>', threshold: '0.5', release: '回落', reason: '示範', effectiveFrom: '2026-10-01', recordedAt: '2026-09-30T00:00:00Z', confirmed: true }] }); },
    跟進項目: async ({ data }) => { data.set(`${APP}/analysisSettings/report-v2-research`, { version: 1, records: [], updates: [], actions: [{ id: 'a', monthKey: '2026-11', text: '示範', dueDate: null, recordedAt: '2026-11-28T00:00:00Z' }] }); },
    證據: async ({ data }) => { const key = `${APP}/analysisSettings/report-v2-evidence-2026-11`; const row = structuredClone(data.get(key)); row.version += 1; row.raw.push(macro('crypto', '示範監管公告', '2026-11-12T00:00:00Z', null)); data.set(key, row); },
  };
  for (const [name, change] of Object.entries(changes)) {
    const run = await delayed(change);
    assert.deepEqual([run.outcome.error, run.reports.length, run.calls()], [null, 1, 2], name);
    assert.equal((await run.view()).reportOutdated, false, name);
  }
  assert.equal((await delayed(async () => undefined)).calls(), 1, '沒有改變則不重做');
});

test('資料持續改變時停止舊工作並說明原因，不保存任何過時版本', async () => {
  let amount = 0;
  const run = await delayed(async ({ data }) => { amount += 100; data.set(`${APP}/accountCashFlows/late`, flow(amount)); }, { every: true });
  assert.deepEqual([run.outcome.error?.status, run.reports.length, run.calls()], [409, 0, 2]);
  assert.match(run.outcome.error!.message, /過時的工作已停止.*請重新生成/);
});

test('改變後又改回：以現時資料為準；期間已保存的版本保留，並另建反映現況的新版本', async () => {
  const run = await delayed(async ({ data, start }) => {
    data.set(`${APP}/accountCashFlows/late`, flow(3_000));
    await start('new');
    data.delete(`${APP}/accountCashFlows/late`);
  });
  assert.deepEqual(run.reports.map((entry) => entry.flows.calendarNetExternalHKD), ['3000', '0']);
  assert.equal((await run.view()).reportOutdated, false);
});

test('舊工作逾時而資料已變：不會以過時的數據版覆蓋較新月報；相同資料的數據版只保存一份', async () => {
  const late = await delayed(async ({ data, start }) => { data.set(`${APP}/accountCashFlows/late`, flow(3_000)); await start('new'); }, { fail: true });
  assert.deepEqual(late.reports.map((entry) => entry.flows.calendarNetExternalHKD), late.reports.map(() => '3000'));
  const same = await delayed(async ({ start }) => { await start('twin'); }, { fail: true });
  assert.equal(same.reports.length, 1);
});
