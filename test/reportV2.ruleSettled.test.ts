/** 門檻衝突的共用有效狀態：同類變體、其後月份、較早保存的月報及設定內的重複版本。全部使用模擬資料。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { approvedRule, conflictDemo, demoNarrative, originalRule, phase4Facts, previousReport } from '../preview/report-v2/phase4Scenarios.ts';
import { buildMonthlyQuestionV2 } from '../server/monthlyReportV2Generate.js';
import { buildDataOnlyReport } from '../src/lib/reportV2/dataOnly.js';
import { validateNarrative } from '../src/lib/reportV2/narrative.js';
import { buildCopyTextV2, buildReportSections } from '../src/lib/reportV2/present.js';
import { buildChanges } from '../src/lib/reportV2/revisionDiff.js';
import { readSavedReport } from '../src/lib/reportV2/savedReport.js';
import type { ReportFactsV2 } from '../src/types/reportV2';
import type { RiskRule } from '../src/types/reportV2Phase3';

const same = (change: Partial<RiskRule>): RiskRule => ({ ...originalRule, ...change });
const ruleIn = (facts: ReportFactsV2) => facts.risk!.rules.find((entry) => entry.ruleId === originalRule.ruleId)!;
const itemIn = (facts: ReportFactsV2) => facts.actions!.items.find((entry) => entry.id === `rule:${originalRule.ruleId}`)!;
const after = (monthKey: string, facts: ReportFactsV2) => ({ monthKey, id: 'saved', facts });
const outputs = (facts: ReportFactsV2) => [buildCopyTextV2(facts, '', 'HKD'), buildCopyTextV2(facts, '', 'USD'), buildDataOnlyReport(facts), buildMonthlyQuestionV2(facts, { summary: '', available: false })];
/** 全部輸出一致：沿用四成、未能判斷、列出原因，並且沒有任何一處採用改寫後的內容。 */
const held = (facts: ReportFactsV2, message: string) => {
  const [rule, item] = [ruleIn(facts), itemIn(facts)];
  assert.deepEqual([rule.status, rule.threshold, rule.comparator, rule.version, rule.reasons, item.status, item.threshold!.value, item.thresholdChange], ['unavailable', '0.4', '>', 1, ['threshold_conflict'], 'insufficient', '0.4', null], message);
  const line = buildReportSections(facts, 'HKD').find((entry) => entry.key === 'riskRules')!.lines[0];
  assert.equal(line.value, '未能判斷', message);
  assert.match(line.note!, /高於 40\.00%[\s\S]*第 1 版[\s\S]*門檻衝突/, message);
  for (const text of outputs(facts)) {
    assert.match(text, /人工智能曝險：未能判斷/, message); assert.match(text, /門檻衝突/, message);
    assert.doesNotMatch(text, /人工智能曝險[^\n]*(?:已觸發|未觸發|30\.00%|20\.00%|低於|正值資產)/, message);
  }
};

test('同一版本改寫門檻、方向、分母、監察項目或確認狀態，均沿用原值並暫停判斷；改寫的內容另行保留', () => {
  for (const change of [{ threshold: '0.3' }, { threshold: '0.2' }, { threshold: '0.6' }, { comparator: '<' }, { denominator: 'positive_assets' }, { metric: { kind: 'theme', themes: ['crypto'] } }, { metric: { kind: 'largest_holding' } }, { threshold: '0.3', confirmed: false }, { confirmed: false }] as Array<Partial<RiskRule>>) {
    const facts = phase4Facts({ rules: [same(change)] });
    held(facts, JSON.stringify(change));
    const { version, threshold, comparator, denominator, metric, confirmed } = same(change);
    assert.deepEqual(ruleIn(facts).conflict, { version, threshold: String(threshold), comparator, denominator, metric, confirmed });
    // 監察項目或分母不同時，觀察值不可與原有門檻並列。
    assert.equal(ruleIn(facts).observed === null, 'metric' in change || 'denominator' in change);
  }
  // 數值寫法不同並非改寫。
  assert.deepEqual([ruleIn(phase4Facts({ rules: [same({ threshold: '0.40' })] })).status, ruleIn(phase4Facts({ rules: [same({ threshold: '0.40' })] })).conflict], ['not_triggered', undefined]);
});

test('正文不可稱衝突的警戒線已觸發或未觸發；可寫明未能判斷及沿用已核准門檻', () => {
  const facts = phase4Facts({ rules: [same({ threshold: '0.3' })] });
  const check = (text: string) => { const result = validateNarrative(JSON.stringify({ ...demoNarrative(facts), health: [{ text, factIds: ['riskRules.rule-demo-ai-limit'], evidenceIds: [] }] }), facts); return 'problems' in result ? result.problems : []; };
  assert.deepEqual(check('人工智能主題的警戒線為{{fact:riskRules.rule-demo-ai-limit}}，沿用已核准的門檻。'), []);
  for (const status of ['已觸發', '未觸發']) assert.deepEqual(check(`人工智能主題的警戒線${status}。`), ['contradicts_status']);
});

test('其後月份：衝突未解決便繼續沿用原值；恢復原值或另立已批准版本後恢復判斷，舊值仍以已核准者為準', () => {
  const conflicted = phase4Facts({ rules: [same({ threshold: '0.3' })] });
  const next = (rules: RiskRule[], facts = conflicted) => phase4Facts({ rules, previous: after('2026-10', facts) });
  held(next([same({ threshold: '0.3' })]), '再次出現');
  assert.deepEqual([ruleIn(next([originalRule])).status, ruleIn(next([originalRule])).conflict], ['not_triggered', undefined]);
  const approved = next([same({ threshold: '0.35' }), approvedRule]);
  assert.deepEqual([ruleIn(approved).status, ruleIn(approved).previous, itemIn(approved).thresholdChange!.from.value], ['triggered', { version: 1, threshold: '0.4', comparator: '>' }, '0.4']);
  // 批准後再下一個月，已不再承接第一版，舊值亦不可變為改寫後的數值。
  assert.equal(ruleIn(next([same({ threshold: '0.35' }), approvedRule], approved)).previous!.threshold, '0.4');
  for (const text of outputs(approved)) assert.doesNotMatch(text, /35\.00%/);
  // 上月已採用第二版，本月只剩第一版：同樣不可自行退回。
  const reverted = next([same({ threshold: '0.35' })], approved);
  assert.deepEqual([ruleIn(reverted).version, ruleIn(reverted).threshold, ruleIn(reverted).status, itemIn(reverted).status], [2, '0.3', 'unavailable', 'insufficient']);
});

test('設定內同一版本有兩筆不同紀錄：不論有沒有上月月報，均以先確認者為準並暫停判斷', () => {
  for (const previous of [previousReport(), null]) {
    const facts = phase4Facts({ rules: [originalRule, same({ threshold: '0.3' })], ...(previous ? {} : { previous, settings: { version: 0, records: [], updates: [], actions: [] } }) });
    held(facts, String(previous !== null));
    assert.equal(ruleIn(facts).conflict!.threshold, '0.3');
  }
});

test('較早保存而前後矛盾的月報：讀取時按已核准門檻顯示，連同已保存的文字；資料庫紀錄不變，版本差異亦不重現', () => {
  const facts = phase4Facts({ rules: [same({ threshold: '0.3' })] });
  const old = structuredClone(facts);
  const { conflict: _conflict, ...raw } = ruleIn(old);
  old.risk!.rules = [{ ...raw, threshold: '0.3', status: 'triggered', reasons: [] }];
  delete itemIn(old).threshold!.metric; delete itemIn(old).threshold!.denominator;
  const untouched = JSON.stringify(old);
  const body = buildDataOnlyReport(old);
  assert.match(body, /人工智能曝險：已觸發（條件：高於 30\.00%/);
  const read = readSavedReport(old, { result: `${body}\n其他事項：已觸發` });
  held(read.facts!, '讀取');
  assert.match(read.texts.result, /人工智能曝險：未能判斷（條件：高於 40\.00%/);
  assert.match(read.texts.result, /其他事項：已觸發/);
  assert.equal(JSON.stringify(old), untouched);
  assert.equal(buildChanges('old', old, facts).lines.some((line) => line.id.startsWith('riskRules')), false);
  // 沒有矛盾的月報，讀取後逐字相同。
  for (const plain of [phase4Facts(), phase4Facts({ rules: [originalRule, approvedRule] })]) assert.deepEqual(readSavedReport(plain, {}).facts, plain);
  held(conflictDemo().facts, '預覽個案');
});
