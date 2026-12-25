/** 第五階段：首頁、十二區塊、複製文字，以及沒有警戒線時不判定偏高或安全。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_BODY, legacySession, v2Session } from '../preview/report-v2/sessions.ts';
import * as scenarios from '../preview/report-v2/scenarios.ts';
import { approvedRule, conflictDemo, demoNarrative, originalRule, phase4Demos, phase4Facts, trackedInput } from '../preview/report-v2/phase4Scenarios.ts';
import { buildDataOnlyReport } from '../src/lib/reportV2/dataOnly.js';
import { buildHome } from '../src/lib/reportV2/home.js';
import { buildReportLayout, splitBody } from '../src/lib/reportV2/layout.js';
import { reportBody, validateNarrative } from '../src/lib/reportV2/narrative.js';
import { buildAssetSections, buildCopyTextV2, buildReportSections, buildTrackingSections } from '../src/lib/reportV2/present.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { previewChanges } from '../src/lib/reportV2/revisionDiff.js';
import { canStartGeneration, regenerationGate, type RegenerationInput } from '../src/lib/reportV2/regeneration.js';
import { trackedForSettings } from '../src/lib/reportV2/presentPhase4.js';
import { buildMonthlyCopyText } from '../src/lib/portfolio/monthlyReportCopy.ts';
import { buildMonthlyQuestionV2 } from '../server/monthlyReportV2Generate.js';
import type { MonthlyFactsInput, ReportFactsV2 } from '../src/types/reportV2';
import type { DisplayCurrency } from '../src/types/portfolio';
import type { RiskRule } from '../src/types/reportV2Phase3';

const CURRENCIES: DisplayCurrency[] = ['HKD', 'USD', 'JPY'];
const demos = [...phase4Demos(), conflictDemo()];
const { cash, confirmAll, MONTH_END, MONTH_START, monthInput, snapshot } = scenarios;
/** 規格書樣本：入金一萬，投資虧損五千。 */
const sample = (confirmed = true): ReportFactsV2 => {
  const input = monthInput({
    opening: snapshot(MONTH_START, [cash(100_000)]), closing: snapshot(MONTH_END, [cash(105_000)]),
    cashFlows: [{ id: 'demo-in', source: '資金流水帳', eventId: 'demo-in', accountSource: 'Futu', type: 'deposit', amount: 10_000, currency: 'HKD', date: '2026-11-01' }],
  });
  return buildMonthlyFactsV2(confirmed ? confirmAll(input) : input);
};
const claim = (facts: ReportFactsV2, text: string, factIds: string[] = []) => {
  const draft = demoNarrative(facts);
  draft.health.push({ text, factIds, evidenceIds: [] });
  const result = validateNarrative(JSON.stringify(draft), facts);
  return 'problems' in result ? result.problems : [];
};

test('首頁：規格書樣本的四格數字及一句總結，直接說明結餘上升但投資虧損', () => {
  const home = buildHome(sample(), 'HKD');
  assert.deepEqual(home.tiles.map((tile) => [tile.key, tile.value]), [['net', 'HKD 105,000.00'], ['change', '+5.00%'], ['flow', 'HKD +10,000.00'], ['result', 'HKD -5,000.00']]);
  assert.match(home.tiles[1].detail, /HKD \+5,000\.00，包含出入金/);
  assert.match(home.summary, /^淨入金令結餘上升，投資虧損 HKD 5,000\.00。/);
  assert.match(home.summary, /外部市場資料有缺口，未能判斷市場原因。$/);
  assert.ok(home.followUps.some((entry) => entry.text === '重試本月宏觀資料' && entry.tag.text === '資料待補' && entry.block === '04'));
  assert.deepEqual([home.tiles[1].direction, home.tiles[3].direction], ['up', 'down']);
});

test('首頁：流水未核實時不提供損益、不作盈虧判斷，並列為首要跟進', () => {
  const home = buildHome(sample(false), 'HKD');
  assert.equal(home.tiles[3].value, '不提供');
  assert.match(home.tiles[2].detail, /尚未核實/);
  assert.match(home.summary, /暫不判斷盈虧/);
  assert.doesNotMatch(home.summary, /獲利|虧損|回報為/);
  assert.equal(home.followUps[0].key, 'flows');
});

test('首頁風險：未設定警戒線時只列實際佔比，任何輸出均沒有偏高、偏低或安全的判定', () => {
  const facts = phase4Facts({ rules: [] });
  for (const currency of CURRENCIES) {
    const home = buildHome(facts, currency);
    const [holding, theme, , rules] = home.risks;
    assert.match(holding.value, /佔淨資產 36\.03%$/);
    assert.match(theme.value, /^人工智能 佔淨資產 36\.03%$/);
    assert.deepEqual([holding.tag.text, theme.tag.text, rules.value], ['未設定警戒線', '未設定警戒線', '未設定']);
    const text = `${JSON.stringify(home)}${buildCopyTextV2(facts, '', currency)}`.replaceAll('不判定偏高或安全', '');
    assert.doesNotMatch(text, /偏高|偏低|過高|過度集中|安全|穩健|正常/);
  }
  // 示例警戒線未經確認，不可當作已設定。
  const example = phase4Facts({ rules: [{ ...originalRule, confirmed: false }], previous: null });
  assert.equal(buildHome(example, 'HKD').risks.at(-1)!.value, '未設定');
});

test('首頁風險：已確認的警戒線如實列出已觸發、未觸發及門檻衝突，並排在跟進次序首位', () => {
  const quiet = buildHome(phase4Facts({ rules: [originalRule] }), 'HKD');
  assert.equal(quiet.risks[1].tag.text, '未觸發警戒線');
  assert.equal(quiet.risks[0].tag.text, '未設定警戒線', '主題警戒線不可借作單一資產的界線');
  const raised = buildHome(phase4Facts({ rules: [originalRule, approvedRule] }), 'HKD');
  assert.deepEqual([raised.risks[1].tag.text, raised.followUps[0].tag.text, raised.followUps[0].text], ['已觸發警戒線', '已觸發', '檢討人工智能曝險']);
  const conflict = buildHome(conflictDemo().facts, 'HKD');
  assert.equal(conflict.risks[1].tag.text, '未能判斷');
  assert.match(conflict.followUps[0].text, /門檻衝突$/);
  assert.doesNotMatch(JSON.stringify(conflict), /30\.00%/);
});

test('正文：同一指標的上限已觸發並引用該警戒線，才可判定偏高', () => {
  const holdingRule = (threshold: string): RiskRule => ({ ...originalRule, ruleId: 'demo-single', metric: { kind: 'largest_holding' }, threshold } as RiskRule);
  const none = phase4Facts({ rules: [originalRule] });
  const theme = phase4Facts({ rules: [originalRule, approvedRule] });
  const single = phase4Facts({ rules: [originalRule, holdingRule('0.2')] });
  const [ai, one] = ['riskRules.rule-demo-ai-limit', 'riskRules.rule-demo-single'];
  const level = 'level_without_threshold';
  const rejected: Array<[ReportFactsV2, string, string[]]> = [
    [none, '集中程度偏高。', []], [none, '集中程度仍較高。', [ai]], [none, '人工智能主題曝險偏高。', ['riskThemes.theme-ai', ai]],
    [theme, '集中程度偏高。', []], [theme, '人工智能主題曝險偏高。', ['riskThemes.theme-ai']], [theme, '半導體曝險偏高。', ['riskThemes.theme-semiconductor', ai]],
    [theme, 'DEMO-AI佔比偏高。', ['topHoldings.1', ai]], [single, 'DEMO-AI佔比偏高。', ['topHoldings.1', 'topHoldings.2', 'topHoldings.3']], [single, '人工智能曝險偏高。', ['riskThemes.theme-ai', one]],
    [theme, '現金佔比偏高。', ['allocation.cash', ai, 'allocation.正現金']],
  ];
  for (const [facts, text, ids] of rejected) {
    const known = ids.filter((id) => !id.startsWith('allocation'));
    const problems = claim(facts, text, known);
    assert.ok(problems.includes(level) || problems.includes('fact_purpose_mismatch'), `${text} → ${problems.join() || '通過'}`);
  }
  assert.ok(claim(none, '集中程度偏高。').includes(level));
  assert.deepEqual(claim(theme, '集中程度偏高。', [ai]), []);
  assert.deepEqual(claim(theme, '人工智能主題曝險偏高。', ['riskThemes.theme-ai', ai]), []);
  const holding = [1, 2, 3, 4, 5].map((index) => `topHoldings.${index}`);
  const own = holding.filter((id) => claim(single, `DEMO-AI佔淨資產為{{fact:${id}}}。`, [id]).length === 0);
  assert.equal(own.length, 1);
  assert.deepEqual(claim(single, 'DEMO-AI佔比偏高。', [own[0], one]), []);
  // 門檻衝突時不可沿用任何一方作判定。
  assert.ok(claim(conflictDemo().facts, '集中程度偏高。', [ai]).includes(level));
  for (const text of ['組合安全。', '佔比正常。', '集中程度偏低。', '過度集中。']) assert.ok(claim(none, text).length, text);
  for (const facts of [none, phase4Facts({ rules: [] }), sample()]) assert.match(buildMonthlyQuestionV2(facts, { summary: '', available: false }), /沒有設定警戒線的項目只可列出實際佔比/);
});

test('十二區塊：次序及標題固定，首三區展開，每個區塊的關鍵一句均有內容，全部明細剛好出現一次', () => {
  const inputs = Object.values(scenarios).flatMap((value) => { if (typeof value !== 'function' || value.length) return []; try { const input = (value as () => unknown)(); return input && typeof input === 'object' && 'monthKey' in input ? [buildMonthlyFactsV2(input as Parameters<typeof buildMonthlyFactsV2>[0])] : []; } catch { return []; } });
  assert.ok(inputs.length >= 5);
  for (const facts of [...inputs, ...demos.map((demo) => demo.facts), sample()]) for (const currency of CURRENCIES) {
    const { blocks } = buildReportLayout(facts, DEMO_BODY, currency);
    assert.deepEqual(blocks.map((block) => `${block.number}${block.title}`), ['01決策摘要', '02資產及回報', '03基準比較', '04宏觀與資金', '05回報來源', '06真實風險', '07壓力測試', '08操作檢討', '09投資機會', '10上月追蹤', '11下月行動', '12持倉及品質附錄']);
    assert.deepEqual(blocks.filter((block) => block.open).map((block) => block.number), ['01', '02', '03']);
    for (const block of blocks.slice(2)) assert.ok(block.keyLine, block.title);
    for (const block of blocks.slice(0, 3)) assert.match(block.meta, new RegExp(`${facts.period.label}.*${currency}`));
    const expected = [...buildReportSections(facts, currency), ...buildAssetSections(facts, currency), ...buildTrackingSections(facts, currency)];
    const shown = blocks.flatMap((block) => block.sections);
    assert.deepEqual(shown.map((section) => section.key).sort(), expected.map((section) => section.key).sort());
    const copied = buildCopyTextV2(facts, DEMO_BODY, currency);
    for (const line of expected.flatMap((section) => section.lines)) assert.ok(copied.includes(`${line.label}：${line.value}`), line.label);
    for (const line of DEMO_BODY.split('\n')) assert.ok(copied.includes(line));
    assert.doesNotMatch(copied.replace(/https:\S+/g, ''), /undefined|null|NaN|\b[a-z]+_[a-z_]+\b/);
  }
});

test('上月追蹤：已觸發及未解決者置頂，未觸發的警戒線及已處理者在後', () => {
  const facts = demos.find((demo) => demo.id === 'case-21-approved')!.facts;
  const tracking = buildReportLayout(facts, '', 'HKD').blocks[9].sections[0].lines;
  const states = tracking.slice(1).map((line) => line.value);
  const order = ['已觸發', '資料不足', '待觸發', '已處理', '已失效'];
  assert.deepEqual(states, [...states].sort((left, right) => order.indexOf(left) - order.indexOf(right)));
  assert.equal(states[0], '已觸發');
});

test('正文拆分：不遺失文字，與系統表格逐字相同的行不重複，改寫過的句子保留', () => {
  const { parts, notices } = splitBody('前言\n【本月一句總結】同一行\n【組合健康檢查】\n- 甲\n【自訂標題】\n乙\n（系統提示：丙）');
  assert.deepEqual([parts.summary, parts.health, notices], ['前言\n【本月一句總結】同一行', '【組合健康檢查】\n- 甲\n【自訂標題】\n乙', ['（系統提示：丙）']]);
  const facts = phase4Facts();
  const body = buildDataOnlyReport(facts);
  for (const currency of CURRENCIES) {
    const { blocks } = buildReportLayout(facts, body, currency);
    assert.equal(blocks[1].body, '');
    assert.match(blocks[1].bodyNotes.join(), /正文不再重複/);
    const copied = buildCopyTextV2(facts, body, currency);
    assert.equal(copied.split('\n').filter((line) => line.replace(/^- /, '').startsWith('期末淨資產：')).length, 2, '首頁及第 02 區各一次');
  }
  const edited = buildReportLayout(facts, body.replace('期末淨資產：', '期末淨資產約為：'), 'HKD').blocks[1].body;
  assert.match(edited, /期末淨資產約為：/);
});

test('幣別：未能重新填值的正文明示固定為港元；已核對的正文隨幣別更新，不加提示', () => {
  const fixed = '【本月資產變化摘要】\n- 淨資產約 HKD 105,000。';
  const [hkd, usd] = (['HKD', 'USD'] as const).map((currency) => buildCopyTextV2(sample(), fixed, currency));
  assert.doesNotMatch(hkd, /沒有換算/);
  assert.match(usd, /- 淨資產約 HKD 105,000。\n正文金額為生成當時的港元數值，沒有換算/);
  const { facts } = demos[0];
  const text = buildCopyTextV2(facts, reportBody(facts, '', 'USD'), 'USD');
  assert.doesNotMatch(text, /沒有換算/);
  assert.match(text, /本月投資損益為 USD \+/);
  assert.match(text, /投資損益：USD \+/);
});

test('複製與畫面一致：首頁數字在三種幣別下與第 02 區相同，並附日期、幣別及限制', () => {
  for (const { facts, id, revision } of demos) for (const currency of CURRENCIES) {
    const copied = buildMonthlyCopyText(v2Session(id, trackedStub(), revision, DEMO_BODY, facts), currency);
    const home = buildHome(facts, currency);
    const balances = buildReportSections(facts, currency).find((section) => section.key === 'balances')!.lines;
    assert.equal(home.tiles[0].value, balances.find((line) => line.key === 'closingNet')!.value);
    for (const tile of home.tiles) assert.ok(copied.includes(`${tile.label}：${tile.value}`));
    for (const pattern of [/2026年11月/, new RegExp(`顯示幣別：${currency}`), /估值截止 2026-12-01/, /【資料限制】/]) assert.match(copied, pattern);
  }
});
const trackedStub = () => demos[0].input;

test('舊版月報：複製附日期、口徑及限制，任何幣別均不改寫正文，不補上新版欄位', () => {
  for (const withRates of [false, true]) {
    const session = legacySession('legacy', demos[0].input, withRates);
    const texts = CURRENCIES.map((currency) => buildMonthlyCopyText(session, currency));
    assert.equal(new Set(texts).size, 1);
    assert.ok(texts[0].includes(session.result));
    assert.match(texts[0], /比較期間：.*快照/);
    assert.match(texts[0], /未作換算/);
    assert.doesNotMatch(texts[0], /決策摘要|投資損益：|警戒線/);
  }
});

test('重新生成前的預覽：只比較可即時重算的數字；證據、研究及跟進項目不可當作已刪除；輸入不變', () => {
  const [first, , , , late] = demos;
  const saved = { ...first.facts, revision: 1 };
  const before = JSON.stringify(saved);
  const same = previewChanges('case-19', saved, buildMonthlyFactsV2(first.input));
  assert.deepEqual([same.previousRevision, same.lines, same.omitted], [1, [], 0]);
  const changed = previewChanges('case-19', saved, buildMonthlyFactsV2(late.input));
  assert.ok(changed.lines.length > 0);
  assert.ok(changed.lines.every((line) => !/^(?:evidence|research|actions)/.test(line.id)));
  assert.ok(changed.reasons.length > 0);
  assert.equal(JSON.stringify(saved), before);
});

test('設定畫面：只有衝突的警戒線才附提示，內容沿用月報已核准的門檻', () => {
  const conflicted = trackedForSettings(conflictDemo().facts).filter((entry) => entry.conflict);
  assert.equal(conflicted.length, 1);
  assert.match(conflicted[0].text, /高於 40\.00%/);
  assert.match(conflicted[0].conflict!, /門檻衝突/);
  assert.deepEqual(trackedForSettings(demos[0].facts).filter((entry) => entry.conflict), []);
  assert.deepEqual(trackedForSettings(null), []);
});

test('重新生成把關：未能確定舊版、讀取中、失敗、月份不符或資料不完整，一律不可生成；確認亦不能越過', () => {
  const [demo] = phase4Demos();
  const saved = { id: 'monthly-2026-11-r0001', facts: { ...demo.facts, revision: 1 } };
  const view = { monthKey: '2026-11', facts: buildMonthlyFactsV2(demo.input) };
  const base: RegenerationInput = { sessions: { status: 'ready', error: null }, saved, month: '2026-11', open: true, review: { view, busy: false, error: null } };
  const blocked: Array<[string, Partial<RegenerationInput>]> = [
    ['unknown', { sessions: { status: 'loading', error: null }, saved: null }],
    ['unknown', { sessions: { status: 'error', error: '讀取失敗' }, saved: null }],
    ['closed', { open: false }],
    ['loading', { review: { view: null, busy: true, error: null } }],
    ['loading', { review: { view, busy: true, error: null } }],
    ['loading', { review: { view: { ...view, monthKey: '2026-10' }, busy: false, error: null } }],
    ['failed', { review: { view: null, busy: false, error: '讀取失敗' } }],
    ['failed', { review: { view, busy: false, error: '讀取失敗' } }],
    ['failed', { review: { view: { monthKey: '2026-11', facts: {} as never }, busy: false, error: null } }],
  ];
  for (const [status, change] of blocked) {
    const gate = regenerationGate({ ...base, ...change });
    assert.equal(gate.status, status);
    assert.deepEqual([canStartGeneration(gate, false), canStartGeneration(gate, true)], [false, false], status);
  }
  const ready = regenerationGate(base);
  assert.deepEqual([ready.status, canStartGeneration(ready, false), canStartGeneration(ready, true)], ['ready', false, true]);
  const first = regenerationGate({ ...base, saved: null });
  assert.deepEqual([first.status, canStartGeneration(first, false)], ['first', true]);
});

test('最大單一資產：缺價、缺匯率、欠快照或基金未展開均不可稱為沒有持倉；部分缺價須註明排名範圍', () => {
  const { stock } = scenarios;
  const facts = (rows: Parameters<typeof snapshot>[1] | null, risk: MonthlyFactsInput['risk'] = trackedInput([originalRule]).risk) =>
    buildMonthlyFactsV2(monthInput({ risk, opening: snapshot(MONTH_START, [cash(1_000)]), closing: rows && snapshot(MONTH_END, rows) }));
  const row = (value: ReportFactsV2, key = 'holding') => buildHome(value, 'HKD').risks.find((entry) => entry.key === key)!;
  const other = { assetId: 'demo-other', ticker: 'DEMO-O', name: '示範其他股票' };
  for (const [name, value] of [
    ['缺價', facts([cash(1_000), stock(15, null)])], ['零價', facts([cash(1_000), stock(15, 0)])], ['沒有期末快照', facts(null)],
    ['沒有風險設定', facts([cash(1_000), stock(15, null)], undefined)],
    ['基金未展開', facts([cash(1_000), stock(15, 100, { assetType: 'etf' })])],
  ] as const) {
    const { value: text, tag } = row(value);
    assert.doesNotMatch(text, /沒有.*持倉/, name);
    assert.equal(tag.text, '未能判斷', name);
    assert.doesNotMatch(buildCopyTextV2(value, '', 'HKD'), /沒有證券或加密資產持倉/, name);
  }
  const partial = facts([cash(1_000), stock(15, null), stock(10, 20, other), stock(5, 10, { ...other, assetId: 'demo-small', ticker: 'DEMO-S', name: '示範較小股票' })]);
  assert.match(row(partial).value, /^示範其他股票（只限已估值項目）$/);
  assert.match(row(partial).note, /排名只包括 2 項已估值持倉；1 項證券或加密資產缺少價格或匯率.*未計入排名.*不計算佔比/);
  // 已設定的警戒線因估值不足未能評估，不可寫成未設定。
  assert.deepEqual([row(partial, 'rules').value, row(partial, 'rules').tag.text], ['未能評估', '未能判斷']);
  // 全部已估值時，不加排名範圍；只有現金才可說沒有持倉。
  const full = facts([cash(1_000), stock(10, 20, other)]);
  assert.match(row(full).value, /^示範其他股票 佔淨資產/);
  assert.doesNotMatch(row(full).note, /排名/);
  assert.equal(row(facts([cash(1_000)])).value, '沒有證券或加密資產持倉');
});

test('版本差異：設定的任何改變均列出新舊內容及版本，即使狀態及數字不變；沒有改變時不列出', () => {
  const saved: ReportFactsV2 = { ...phase4Facts(), revision: 1 };
  const compare = (rules: RiskRule[], extra: Partial<NonNullable<MonthlyFactsInput['risk']>> = {}) => {
    const input = trackedInput(rules);
    return previewChanges('x', saved, buildMonthlyFactsV2({ ...input, risk: { ...input.risk!, ...extra } })).lines.filter((entry) => entry.id.startsWith('settings.'));
  };
  const second = (change: Partial<RiskRule>): RiskRule[] => [originalRule, { ...approvedRule, threshold: originalRule.threshold, ...change } as RiskRule];
  assert.deepEqual(compare([originalRule]), []);
  for (const [change, pattern] of [
    [{ threshold: '0.45' }, /高於 45\.00%（分母：淨資產）/], [{ comparator: '>=' }, /不低於 40\.00%/], [{ denominator: 'positive_assets' }, /分母：正值資產/],
    [{ metric: { kind: 'theme', themes: ['crypto'] } }, /加密資產曝險高於/], [{}, /2026-11-15 起生效/],
  ] as Array<[Partial<RiskRule>, RegExp]>) {
    const [line, ...rest] = compare(second(change));
    assert.equal(rest.length, 0);
    assert.match(line.before, /^第 1 版：人工智能曝險高於 40\.00%（分母：淨資產）/);
    assert.match(line.after, /^第 2 版：/);
    assert.match(line.after, pattern);
  }
  // 新增、停用及防守政策。
  assert.deepEqual(compare([originalRule, { ...originalRule, ruleId: 'demo-new', threshold: '0.9' }]).map((entry) => [entry.before, /^第 1 版：.*90\.00%/.test(entry.after)]), [['沒有此項', true]]);
  assert.deepEqual(compare(second({ retired: true })).map((entry) => entry.after), ['本版沒有此項']);
  const policy = { version: 1, effectiveFrom: '2026-10-01', recordedAt: '2026-10-01T09:00:00+08:00', reason: '示範', confirmed: true, include: ['cash'], deduct: ['borrowing'] };
  assert.deepEqual(compare([originalRule], { defence: [policy] as never }).map((entry) => entry.id), ['settings.defence']);
  // 設定排在最前，差異過多時亦不會被省略；估值不足時不可說成設定已移除。
  const all = previewChanges('x', saved, buildMonthlyFactsV2(trackedInput(second({ threshold: '0.45' }))));
  assert.equal(all.lines[0].id, 'settings.rule-demo-ai-limit');
  const input = trackedInput();
  const unpriced = buildMonthlyFactsV2({ ...input, closing: { ...input.closing!, holdings: input.closing!.holdings.map((entry) => (entry.assetType === 'cash' ? entry : { ...entry, price: null })) } });
  assert.equal(previewChanges('x', saved, unpriced).lines.find((entry) => entry.id === 'settings.rule-demo-ai-limit')!.after, '本版資料不足，未能列出');
});
