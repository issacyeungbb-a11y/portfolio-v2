/** 修改前後對照、幣別顯示、複製文字及舊版報告的迴歸測試。所有資料均為模擬。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { caseA, caseB, incompleteScenario, normalScenario } from '../preview/report-v2/scenarios.ts';
import { buildComparisonRows, legacyMonth } from '../scripts/reportV2Comparison.ts';
import { buildReportAllocationSummaryFromHoldings, normalizeReportAllocationSummary } from '../src/lib/portfolio/reportAllocationSummary.js';
import { buildMonthlyCopyText } from '../src/lib/portfolio/monthlyReportCopy.ts';
import { convertReportValue, describeReportAssetCount, getReportFxRates } from '../src/lib/portfolio/reportCurrency.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { buildReportSections, presentHKD } from '../src/lib/reportV2/present.ts';
import type { AnalysisSession, ReportFactsPayload } from '../src/types/portfolio.ts';

const RATES = { HKD: 1, USD: 7.8, JPY: 0.052 };
const session = (payload: Partial<ReportFactsPayload>, result = '【本月一句總結】示範'): AnalysisSession => ({
  id: 'demo', category: 'asset_analysis', title: '2026年11月每月資產分析', question: '', result, model: 'demo', updatedAt: '2026-12-01T00:10:00.000Z',
  reportFactsPayload: payload as ReportFactsPayload,
});

test('修改前後對照：舊算法把未記錄的入金當作盈利，新算法留空並列出差額', () => {
  assert.equal(legacyMonth(caseA()).investmentGainHKD, 5_000, '原有季報及月報計算函數維持原狀');
  const rows = Object.fromEntries(buildComparisonRows().map((row) => [row.item, row]));
  const pick = (text: string) => Object.values(rows).find((row) => row.item.includes(text))!;
  assert.deepEqual([pick('全部為預設零').before, pick('全部為預設零').after], ['HKD 5,000.00', '不提供']);
  assert.equal(pick('差額').after, 'HKD 10,000.00');
  assert.deepEqual([pick('估算回報率').before, pick('估算回報率').after], ['-5.00%', '-4.76%']);
  assert.deepEqual([pick('個案乙：持倉表以日圓').before, pick('個案乙：持倉表以日圓').after], ['JPY 3,900', 'JPY 75,000']);
  assert.equal(pick('季報持倉表').after, 'JPY 75,000');
});

test('報告幣別：只用報告自身匯率，缺少、為零或無效均回傳空值，港元維持原值', () => {
  assert.equal(convertReportValue(3_900, 'USD', RATES), 500);
  assert.equal(convertReportValue(3_900, 'JPY', RATES), 75_000);
  assert.equal(convertReportValue(3_900, 'HKD', null), 3_900);
  assert.equal(convertReportValue(-3_900, 'USD', RATES), -500);
  for (const rates of [null, undefined, {}, { USD: 0 }, { USD: -7.8 }, { USD: Number.NaN }]) assert.equal(convertReportValue(3_900, 'USD', rates), null);
  assert.equal(convertReportValue(undefined, 'USD', RATES), null);
  assert.deepEqual(getReportFxRates({ dataQualitySummary: { fxRatesUsed: RATES } } as unknown as ReportFactsPayload), RATES);
  assert.equal(getReportFxRates(undefined), null);
});

test('歷史報告筆數只取自報告本身，沒有保存時標示歷史未保存', () => {
  assert.equal(describeReportAssetCount(session({ currentHoldings: [{}, {}] as ReportFactsPayload['currentHoldings'] })), '2 項');
  assert.equal(describeReportAssetCount(session({})), '歷史未保存');
  assert.equal(describeReportAssetCount({}), '歷史未保存');
  assert.match(describeReportAssetCount(session({ v2: buildMonthlyFactsV2(caseB()) })), /^1 項（原始 2 筆）$/);
});

test('三種幣別的畫面數值與複製文字逐項一致，並附期間、估值時間、口徑及限制', () => {
  for (const [name, input] of [['資料齊全', normalScenario()], ['資料不全', incompleteScenario()], ['個案甲', caseA()]] as const) {
    const facts = buildMonthlyFactsV2(input);
    for (const currency of ['HKD', 'USD', 'JPY'] as const) {
      const copied = buildMonthlyCopyText(session({ v2: facts }), currency);
      for (const line of buildReportSections(facts, currency).flatMap((section) => section.lines)) {
        assert.ok(copied.includes(`${line.label}：${line.value}`), `${name} ${currency} 缺少 ${line.label}`);
      }
      assert.ok(copied.includes(currency));
      assert.match(copied, /2026年11月/);
      assert.match(copied, /實際估值時間/);
      assert.match(copied, /【本月一句總結】示範/);
    }
  }
});

test('先加總後捨入：各項顯示值如有尾差必須列明，且不超過 0.03 元', () => {
  const facts = buildMonthlyFactsV2(normalScenario());
  const rates = facts.balances.closing!.fxRates;
  const amount = (value: string | null) => Number(presentHKD(value, 'HKD', rates).replace(/HKD |,/g, ''));
  const closing = facts.balances.closing!;
  const difference = amount(closing.netAssetsHKD) - (amount(closing.positiveAssetsHKD) - amount(closing.liabilitiesHKD));
  assert.ok(Math.abs(difference) <= 0.03);
  const net = buildReportSections(facts, 'HKD').flatMap((section) => section.lines).find((line) => line.key === 'closingNet')!;
  assert.equal(/尾差/.test(net.note ?? ''), Math.abs(difference) > 1e-9);
});

test('舊版月報仍可複製及閱讀，並補上日期及限制，不加入新版數字', () => {
  const text = buildMonthlyCopyText(session({
    generatedAt: '2026-11-01T00:10:00.000Z', baselineSnapshotDate: '2026-10-01', currentSnapshotDate: '2026-11-01',
    dataQualitySummary: { status: 'partial', staleAssetCount: 0, warningMessages: ['示範限制'] },
  } as Partial<ReportFactsPayload>, '舊版正文'), 'JPY');
  for (const part of ['舊版正文', '2026-10-01', '2026-11-01', '示範限制']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /JPY|投資損益：/);
  assert.match(buildMonthlyCopyText({ ...session({}), reportFactsPayload: undefined }, 'HKD'), /【本月一句總結】示範/);
});

test('資產分佈：舊有模式數值不變；嚴格模式只用快照匯率並剔除無法換算者', () => {
  const holdings = [
    { assetType: 'stock' as const, currency: 'USD', quantity: 10, currentPrice: 100 },
    { assetType: 'cash' as const, currency: 'EUR', quantity: 1, currentPrice: 2_000 },
  ];
  const legacy = buildReportAllocationSummaryFromHoldings({ holdings, asOfDate: '2026-12-01', basis: 'monthly' });
  assert.equal(legacy.totalValueHKD, 9_800);
  assert.equal(legacy.slices.find((slice) => slice.key === 'stock')?.totalValueUSD, 1_000);
  const strict = buildReportAllocationSummaryFromHoldings({ holdings, asOfDate: '2026-12-01', basis: 'monthly', snapshotFxRates: { HKD: 1, USD: 7.7 } });
  assert.equal(strict.totalValueHKD, 7_700);
  assert.deepEqual(strict.slices.map((slice) => slice.key), ['stock']);
  const noRates = buildReportAllocationSummaryFromHoldings({ holdings, asOfDate: '2026-12-01', basis: 'monthly', snapshotFxRates: null });
  assert.equal(noRates.totalValueHKD, 0);
  // 已保存的舊報告如沒有美元總值，讀取後仍為缺值，不會變成零。
  const saved = JSON.parse(JSON.stringify(legacy));
  assert.deepEqual(normalizeReportAllocationSummary(saved)?.slices, legacy.slices);
  delete saved.slices[0].totalValueUSD;
  assert.equal('totalValueUSD' in normalizeReportAllocationSummary(saved)!.slices[0], false);
});
