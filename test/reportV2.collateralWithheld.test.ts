/** 整體抵押狀態未能評估時，計算結果、畫面、模型提示及純數據月報均不得提供健康因子。全部使用模擬資料。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDataOnlyReport, buildMonthlyQuestionV2 } from '../server/monthlyReportV2Generate.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { buildReportSections, buildTrackingSections } from '../src/lib/reportV2/present.js';
import { readSavedReport } from '../src/lib/reportV2/savedReport.js';
import type { ReportFactsV2 } from '../src/types/reportV2';
import type { AavePosition } from '../src/types/reportV2Phase3';
import { riskScenario } from '../preview/report-v2/phase3Scenarios.ts';

function facts(change: (position: AavePosition, all: AavePosition[]) => void): ReportFactsV2 {
  const input = structuredClone(riskScenario());
  change(input.risk!.aave[0], input.risk!.aave);
  return buildMonthlyFactsV2(input);
}

/** 所有對外文字；「2.766」一類數值不得在任何一處出現。 */
function outputs(value: ReportFactsV2): string {
  const lines = (['HKD', 'USD', 'JPY'] as const).flatMap((currency) => [...buildReportSections(value, currency), ...buildTrackingSections(value, currency)])
    .filter((section) => ['collateral', 'riskAave', 'riskRules'].includes(section.key)).flatMap((section) => section.lines.map((line) => `${line.label}：${line.value}（${line.note ?? ''}）`));
  return [...lines, buildMonthlyQuestionV2(value, { summary: '', available: false }), buildDataOnlyReport(value)].join('\n');
}

function assertWithheld(value: ReportFactsV2, factors: string[], reason: string, uncovered: string | null) {
  const { collateral, rules } = value.risk!;
  assert.deepEqual([collateral.status, collateral.uncoveredHKD], ['unavailable', uncovered]);
  assert.ok(collateral.reasons.includes(reason));
  for (const entry of collateral.positions.filter((position) => position.status !== 'no_debt')) {
    assert.deepEqual([entry.status, entry.healthFactor, entry.collateralValue, entry.debtValue], ['unavailable', null, null, null]);
    assert.ok(entry.reasons.length, '每個未能評估的帳戶須列明原因');
  }
  assert.deepEqual(rules.filter((rule) => rule.metric.kind === 'health_factor').map((rule) => [rule.status, rule.observed]), [['unavailable', null]]);
  const text = outputs(value);
  for (const factor of factors) assert.equal(text.includes(factor), false, `不得出現 ${factor}`);
  assert.doesNotMatch(text, /健康因子 \d+：\d/);
  assert.doesNotMatch(text, /低於 1 即可被清算/);
}

test('正向對照：資料齊備而互相吻合時照常提供健康因子', () => {
  const value = facts(() => undefined);
  assert.deepEqual([value.risk!.collateral.status, value.risk!.collateral.positions[0].status], ['assessed', 'assessed']);
  assert.match(outputs(value), /健康因子 1：2\.766/);
});

test('抵押數量多於持倉：保留矛盾原因，不提供健康因子', () => {
  const value = facts((position) => { position.collaterals[0].quantity = '1000'; });
  assertWithheld(value, ['276.66'], 'aave_collateral_conflict', '0');
  assert.match(outputs(value), /所填抵押數量多於快照所記持倉/);
});

test('只涵蓋部分借貸：保留未涵蓋金額，不提供健康因子', () => {
  const value = facts((position) => { position.debts![0].quantity = '3000'; });
  assertWithheld(value, ['8.300'], 'borrowing_partly_uncovered', '46800');
  assert.match(outputs(value), /涉及借貸 HKD 46,800\.00/);
});

test('借款多於快照，以及快照沒有借貸：同樣不提供健康因子', () => {
  assertWithheld(facts((position) => { position.debts![0].quantity = '20000'; }), ['1.245'], 'borrowing_conflict', '0');
  const input = structuredClone(riskScenario());
  input.closing!.holdings = input.closing!.holdings.filter((row) => !row.isLiability);
  assertWithheld(buildMonthlyFactsV2(input), ['2.766'], 'borrowing_conflict', null);
});

test('多個帳戶只要一個未能評估，其餘帳戶亦不提供健康因子；沒有借款的帳戶照舊列明', () => {
  const value = facts((position, all) => {
    all.push({ ...structuredClone(position), id: 'second', market: '示範市場二', collaterals: [{ ticker: 'BTC', quantity: '0.1', price: '60000', liquidationThreshold: null }], debts: [{ ticker: 'USDC', quantity: '1000', price: '1' }] });
    all.push({ ...structuredClone(position), id: 'third', market: '示範市場三', collaterals: [], debts: [] });
  });
  assertWithheld(value, ['2.766'], 'aave_threshold_missing', '0');
  assert.deepEqual(value.risk!.collateral.positions.map((entry) => entry.status), ['unavailable', 'unavailable', 'no_debt']);
});

test('舊版計算已保存的個別數值，在整體未能評估時亦不會顯示', () => {
  const value = facts(() => undefined);
  value.risk!.collateral = { ...value.risk!.collateral, status: 'unavailable', reasons: ['aave_collateral_conflict'] };
  value.risk!.rules = [];
  assert.doesNotMatch(outputs(value), /2\.766|低於 1 即可被清算/);
});

test('讀取已保存的舊版月報：事實資料、正文及提示一併除去健康因子，其他數字及資料庫原件不變', () => {
  const saved = facts((position) => { position.debts![0].quantity = '3000'; });
  // 重現舊版所保存的內容：整體未能評估，但個別帳戶仍有數值。
  const old = structuredClone(saved);
  Object.assign(old.risk!.collateral.positions[0], { status: 'assessed', healthFactor: '8.3', collateralValue: '30000', debtValue: '3000', reasons: [] });
  const original = structuredClone(old);
  const body = '- 健康因子 1：8.300（截至 2026-11-30 23:30｜低於 1 即可被清算；價格及門檻其後可變，並非安全保證）\n- 健康因子約 8.3，另有 18.3 及 8.31。\n- 基金上升 8.3%。';
  const read = readSavedReport(old, { result: body, question: body });
  assert.deepEqual([read.facts!.risk!.collateral.positions[0].healthFactor, read.facts!.risk!.collateral.positions[0].status, read.facts!.risk!.collateral.uncoveredHKD], [null, 'unavailable', '46800']);
  assert.equal(read.texts.result, '- 健康因子 1：未能評估（截至 2026-11-30 23:30｜抵押資料不足）\n- 健康因子約 未能評估，另有 18.3 及 8.31。\n- 基金上升 8.3%。');
  assert.equal(read.texts.question, read.texts.result);
  assert.deepEqual(old, original);
  const complete = facts(() => undefined);
  assert.deepEqual(readSavedReport(complete, { result: body }), { facts: complete, texts: { result: body } });
  assert.deepEqual(readSavedReport(undefined, { result: body }).texts, { result: body });
});
