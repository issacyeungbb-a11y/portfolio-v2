/** 第三階段伺服器接入：風險設定版本、週期分類及模型提示。全部使用模擬資料及記憶體資料庫。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { changeReportSettings, getReportSettingsView, loadMonthlyFactsInput } from '../server/monthlyReportV2.js';
import { buildDataOnlyReport, buildMonthlyQuestionV2 } from '../server/monthlyReportV2Generate.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { overlapScenario, riskScenario } from '../preview/report-v2/phase3Scenarios.ts';

type Row = Record<string, any>;
const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-02T02:00:00Z');
const holding = (symbol: string, currentPrice: number, extra: Row = {}) => ({ assetId: symbol, symbol, name: `示範${symbol}`, assetType: 'stock', accountSource: 'Futu', currency: 'USD', quantity: 10, currentPrice, averageCost: 1, ...extra });
const daily = (date: string) => ({ date, capturedAt: `${date}T06:00:05+08:00`, fxRatesUsed: { HKD: 1, USD: 7.8, JPY: 0.052 }, holdings: [
  holding('NVDA', 100), holding('AMD', 50), holding('WLD', 2, { assetType: 'crypto', accountSource: 'Crypto' }), holding('CASH', 1_000, { assetType: 'cash', quantity: 1, currency: 'HKD', name: '示範現金' }),
  holding('CRYPTO-DEBT', -500, { assetId: 'crypto_liabilities', assetType: 'cash', quantity: 1, accountSource: 'Crypto', isLiability: true }),
] });
const seed = (): Record<string, Row> => ({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01'), [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01'),
  [`${APP}/aiCycle/settings`]: { overrides: { AMD: 'none', 'crypto:WLD': 'crypto' }, updatedAt: '2026-11-01T00:00:00Z' },
});

test('主題沿用週期系統的預設及手動調整，只讀不寫；沒有任何風險設定亦可計算', async () => {
  const { db, data } = memoryDb(seed());
  const { input } = await loadMonthlyFactsInput('2026-11', { db, now });
  const layer = (ticker: string) => input.risk!.aiLayers.find((entry) => entry.ticker === ticker);
  assert.deepEqual([layer('NVDA')?.layer, layer('AMD')?.layer, layer('WLD')?.layer, layer('TSLA')], ['semiconductor', 'none', 'crypto', undefined]);
  const facts = buildMonthlyFactsV2(input);
  assert.deepEqual(facts.risk!.themes.map((entry) => [entry.theme, entry.valueHKD]).slice(0, 3), [['ai', '7956'], ['semiconductor', '7800'], ['crypto', '156']]);
  assert.deepEqual([facts.risk!.collateral.status, facts.risk!.defence.policy.status, facts.risk!.rules], ['unavailable', 'not_configured', []]);
  assert.equal(facts.stress!.scenarios.find((entry) => entry.id === 'demo-sync')!.lossHKD, '2340');
  assert.deepEqual(data.get(`${APP}/aiCycle/settings`), seed()[`${APP}/aiCycle/settings`]);
});

test('風險設定：版本不符即拒絕，每次另存歷史；無關本月的改動不影響輸入摘要，亦不改動其他文件', async () => {
  const { db, data } = memoryDb(seed());
  const untouched = JSON.stringify([...data.entries()]);
  const change = (value: Row, version: number) => changeReportSettings('2026-11', value as Parameters<typeof changeReportSettings>[1], version, { db, now });
  const digest = async () => buildMonthlyFactsV2((await loadMonthlyFactsInput('2026-11', { db, now })).input).inputs.inputDigest;
  const before = await digest();
  assert.deepEqual((await getReportSettingsView('2026-11', { db, now })).risk.version, 0);
  const rule = { metric: { kind: 'borrowing' }, denominator: 'net_assets', comparator: '>', threshold: '0.1', effectiveFrom: '2026-12-02', reason: '私人理由', release: '私人條件', confirmed: true };
  await change({ action: 'risk-rule-add', rule }, 0);
  await assert.rejects(change({ action: 'risk-rule-add', rule }, 0), /已被更新/);
  await assert.rejects(change({ action: 'risk-rule-add', rule: { ...rule, effectiveFrom: '2026-11-01' } }, 1), /不可追溯/);
  assert.equal(await digest(), before, '下月才生效的警戒線不影響本月');
  const view = await change({ action: 'risk-profile-set', profile: { ticker: 'AMD', assetType: 'stock', currency: 'USD', themes: { semiconductor: true } } }, 1);
  assert.deepEqual([view.risk.version, view.instruments.find((entry) => entry.ticker === 'AMD')!.themes], [2, ['semiconductor']]);
  assert.equal(JSON.stringify(view.instruments).includes('quantity'), false);
  assert.notEqual(await digest(), before);
  assert.equal([...data.keys()].filter((key) => key.includes('report-v2-risk/history')).length, 2);
  assert.equal(JSON.stringify([...data.entries()].filter(([key]) => !key.includes('report-v2-risk'))), untouched);
});

test('模型提示：不含私人理由及借貸名稱；按證據限制警戒線、抵押及防守的寫法', () => {
  const none = { summary: '', available: false };
  const full = buildMonthlyQuestionV2(buildMonthlyFactsV2(riskScenario()), none);
  assert.doesNotMatch(full, /示範理由|示範循環借貸|示範市場|模擬基金公司/);
  assert.match(full, /標示「已觸發」者才可稱為觸發/);
  assert.match(full, /不可稱為預測/);
  assert.doesNotMatch(full, /規則尚未由使用者設定。任何界線/);
  const limited = buildMonthlyQuestionV2(buildMonthlyFactsV2(overlapScenario()), none);
  assert.match(limited, /不可自行訂立門檻/);
  assert.match(limited, /不可自行計算防守淨額/);
  const { risk: _risk, ...older } = overlapScenario();
  assert.match(buildMonthlyQuestionV2(buildMonthlyFactsV2(older), none), /規則尚未由使用者設定。任何界線/);
  const plain = buildDataOnlyReport(buildMonthlyFactsV2(riskScenario()));
  assert.match(plain, /【組合健康檢查】[\s\S]*同步下跌[\s\S]*未涵蓋[\s\S]*【三個重點觀察】/);
});
