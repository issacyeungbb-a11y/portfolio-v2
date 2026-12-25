import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { buildReportSections, buildTrackingSections } from '../src/lib/reportV2/present.js';
import { EMPTY_RISK_SETTINGS } from '../src/lib/reportV2/risk.js';
import { changeRiskSettings, parseAaveText, parseConstituentText, RISK_ACTIONS, type RiskSettingsChange } from '../src/lib/reportV2/riskSettings.js';
import { SETTINGS_ACTIONS } from '../src/lib/reportV2/settings.js';
import type { RiskSettings } from '../src/types/reportV2Phase3';
import { debtOnlyScenario, riskScenario } from '../preview/report-v2/phase3Scenarios.ts';

const NOW = Date.parse('2026-12-25T10:00:00+08:00');
const apply = (change: RiskSettingsChange, current: RiskSettings = EMPTY_RISK_SETTINGS) => changeRiskSettings(current, change, NOW);
const refuse = (change: RiskSettingsChange, pattern: RegExp, current?: RiskSettings) => assert.throws(() => apply(change, current), pattern);

test('警戒線設定：不可追溯，須有理由及解除條件；更改另立版本，保留舊值及原有項目', () => {
  const rule = { metric: { kind: 'theme', themes: ['semiconductor', 'ai'] }, denominator: 'net_assets', comparator: '>', threshold: '0.4', effectiveFrom: '2026-12-25', reason: '理由', release: '條件', confirmed: true };
  const first = apply({ action: 'risk-rule-add', rule });
  assert.deepEqual([first.version, first.rules[0].version, first.rules[0].recordedAt, first.rules[0].metric], [1, 1, new Date(NOW).toISOString(), { kind: 'theme', themes: ['ai', 'semiconductor'] }]);
  refuse({ action: 'risk-rule-add', rule: { ...rule, effectiveFrom: '2026-12-24' } }, /不可早於今日/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, reason: ' ' } }, /理由/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, release: '' } }, /解除條件/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, confirmed: undefined } }, /是否已確認/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, threshold: '40' } }, /門檻無效/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, denominator: undefined } }, /分母/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, metric: { kind: 'theme', themes: [] } } }, /主題/);
  refuse({ action: 'risk-rule-add', rule: { ...rule, ruleId: 'missing' } }, /找不到/);
  const { ruleId } = first.rules[0];
  const second = apply({ action: 'risk-rule-add', rule: { ruleId, metric: { kind: 'borrowing' }, denominator: 'positive_assets', comparator: '>', threshold: '0.5', effectiveFrom: '2027-01-01', reason: '新理由', release: '條件', confirmed: true } }, first);
  assert.deepEqual(second.rules.map((entry) => [entry.version, entry.threshold, entry.metric.kind, entry.denominator]), [[1, '0.4', 'theme', 'net_assets'], [2, '0.5', 'theme', 'net_assets']]);
  assert.deepEqual(first.rules.length, 1, '原有設定不變');
  const third = apply({ action: 'risk-rule-add', rule: { ruleId, retired: true, effectiveFrom: '2027-02-01', reason: '停用' } }, second);
  assert.deepEqual([third.rules[2].version, third.rules[2].retired, third.rules[2].threshold], [3, true, '0.5']);
  const health = apply({ action: 'risk-rule-add', rule: { ...rule, metric: { kind: 'health_factor' }, threshold: '1.5', comparator: '<' } });
  assert.equal(health.rules[0].denominator, null);
});

test('防守政策、借貸及國庫券：須明確填寫，不由空白推斷', () => {
  const policy = { include: ['treasury_bill', 'cash'], deduct: ['borrowing'], effectiveFrom: '2026-12-25', reason: '理由', confirmed: false };
  assert.deepEqual(apply({ action: 'risk-defence-add', policy }).defence[0].include, ['cash', 'treasury_bill']);
  refuse({ action: 'risk-defence-add', policy: { ...policy, include: [] } }, /可用資產/);
  refuse({ action: 'risk-defence-add', policy: { ...policy, include: ['stock'] } }, /包含資產/);
  const loan = { name: '借貸', currency: 'usd', principal: '100', dueDate: null, asOf: '2026-12-01' };
  const saved = apply({ action: 'risk-loan-add', loan });
  assert.deepEqual([saved.loans[0].currency, saved.loans[0].dueDate], ['USD', null]);
  refuse({ action: 'risk-loan-add', loan: { ...loan, dueDate: '' } }, /到期日/);
  refuse({ action: 'risk-loan-add', loan: { ...loan, dueDate: undefined } }, /到期日/);
  refuse({ action: 'risk-loan-add', loan: { ...loan, asOf: '2026-12-26' } }, /不可遲於今日/);
  assert.deepEqual(apply({ action: 'risk-loan-add', loan: { ...loan, id: saved.loans[0].id, principal: '0' } }, saved).loans.map((entry) => entry.principal), ['100', '0']);
  const bond = { ticker: 'BILL', assetType: 'bond', currency: 'USD' };
  refuse({ action: 'risk-profile-set', profile: { ...bond, defence: { kind: 'treasury_bill', maturity: '2027-01-01' } } }, /是否已抵押/);
  refuse({ action: 'risk-profile-set', profile: { ...bond, defence: { kind: 'restricted' } } }, /只適用於現金/);
  const set = apply({ action: 'risk-profile-set', profile: { ...bond, themes: { rates: false } } });
  assert.equal(set.profiles.length, 1);
  assert.equal(apply({ action: 'risk-profile-set', profile: bond }, set).profiles.length, 0, '清空即還原預設');
});

test('基金成分、情境及抵押資料：格式、日期、權重及單位', () => {
  const fund = { ticker: 'F', assetType: 'etf', currency: 'USD', asOf: '2026-11-30', publishedAt: '2026-12-10', source: '來源', constituents: parseConstituentText('AAA, 60%\nBBB，25.5，乙公司，基金，HKD\n', 'USD') };
  const saved = apply({ action: 'risk-fund-add', fund }).funds[0];
  assert.deepEqual(saved.constituents, [{ ticker: 'AAA', assetType: 'stock', currency: 'USD', weight: '0.6' }, { ticker: 'BBB', assetType: 'etf', currency: 'HKD', name: '乙公司', weight: '0.255' }]);
  refuse({ action: 'risk-fund-add', fund: { ...fund, constituents: parseConstituentText('AAA, 60\nBBB, 41', 'USD') } }, /超過百分之一百/);
  refuse({ action: 'risk-fund-add', fund: { ...fund, constituents: parseConstituentText('AAA', 'USD') } }, /權重/);
  refuse({ action: 'risk-fund-add', fund: { ...fund, constituents: parseConstituentText('F, 10', 'USD') } }, /自身/);
  refuse({ action: 'risk-fund-add', fund: { ...fund, publishedAt: '2026-11-01' } }, /不可早於成分日期/);
  refuse({ action: 'risk-fund-add', fund: { ...fund, publishedAt: '2026-12-26' } }, /不可遲於今日/);
  refuse({ action: 'risk-fund-add', fund: { ...fund, source: '' } }, /來源/);
  const position = { market: '甲', mode: null, asOf: null, source: '來源', collaterals: parseAaveText('ETH, 10, 3000, 83%\nWBTC, , 60000'), debts: null };
  assert.deepEqual(apply({ action: 'risk-aave-add', position }).aave[0].collaterals, [{ ticker: 'ETH', quantity: '10', price: '3000', liquidationThreshold: '0.83' }, { ticker: 'WBTC', quantity: null, price: '60000', liquidationThreshold: null }]);
  refuse({ action: 'risk-aave-add', position: { ...position, collaterals: parseAaveText('ETH, 10, 3000, 830') } }, /不可超過 100%/);
  refuse({ action: 'risk-aave-add', position: { ...position, asOf: '2026-12-25T10:00:00' } }, /時區/);
  const shock = { target: { kind: 'asset', ticker: 'BTC', assetType: 'crypto', currency: 'USD' }, change: '-0.3' };
  assert.equal(apply({ action: 'risk-scenario-set', scenario: { name: '甲', shocks: [shock] } }).scenarios[0].origin, 'user');
  refuse({ action: 'risk-scenario-set', scenario: { name: '甲', shocks: [{ ...shock, change: '0.3' }] } }, /跌幅/);
  refuse({ action: 'risk-scenario-set', scenario: { name: '甲', shocks: [shock, shock] } }, /重複/);
  refuse({ action: 'risk-scenario-remove', scenarioId: 'x' }, /找不到/);
  assert.ok(RISK_ACTIONS.every((action) => SETTINGS_ACTIONS.includes(action)));
});

test('顯示文字：摘要沒有使用者自行填寫的理由及名稱；只有借款時不出現清算價數字或安全字眼', () => {
  const facts = buildMonthlyFactsV2(riskScenario());
  const text = JSON.stringify(buildReportSections(facts, 'HKD'));
  assert.doesNotMatch(text, /示範理由|示範循環借貸|示範：|示範市場/);
  assert.match(JSON.stringify(buildTrackingSections(facts, 'HKD')), /示範循環借貸/);
  assert.doesNotMatch(text, /undefined|NaN|\bnull\b/);
  const lines = buildReportSections(buildMonthlyFactsV2(debtOnlyScenario()), 'HKD').find((section) => section.key === 'collateral')!.lines;
  assert.equal(lines[0].value, '未能評估');
  assert.doesNotMatch(JSON.stringify(lines), /安全|清算價[^"｜，。]*\d/);
});
