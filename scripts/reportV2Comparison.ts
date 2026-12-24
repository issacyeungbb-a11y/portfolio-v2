/**
 * 以同一批模擬資料比較修改前後的計算結果。
 * 「修改前」直接呼叫仍保留在程式庫內的原有函數，不是重新抄寫的公式。
 * 執行：node --experimental-strip-types scripts/reportV2Comparison.ts
 */
import { pathToFileURL } from 'node:url';
import { compareSnapshots, type SnapshotComparisonSource } from '../server/snapshotComparison.ts';
import {
  caseA, caseAUnverified, caseB, cash, confirmAll, flow, MONTH_END, MONTH_START, monthInput, normalScenario, snapshot, stock,
} from '../preview/report-v2/scenarios.ts';
import { convertCurrency, convertToHKDValue } from '../src/lib/currency.ts';
import { buildReportAllocationSummaryFromHoldings } from '../src/lib/portfolio/reportAllocationSummary.js';
import { convertReportValue } from '../src/lib/portfolio/reportCurrency.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { formatRatio, presentHKD, presentHolding } from '../src/lib/reportV2/present.ts';
import type { MonthlyFactsInput, SnapshotInput } from '../src/types/reportV2.ts';

export interface ComparisonRow { item: string; before: string; after: string; expected: string }

const money = (value: number | undefined | null, currency = 'HKD', places = 2) => value === undefined || value === null ? '不提供'
  : `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`;
const orBlank = (value: string | null, format: (value: string) => string) => value === null ? '不提供' : format(value);
const percent = (value: number | undefined) => value === undefined ? '不提供' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

/** 還原舊版快照格式：市值以快照匯率換算，未知幣種沿用原有換算函數的結果。 */
function legacySnapshot(input: SnapshotInput, date: string, netExternalFlowHKD: number): SnapshotComparisonSource {
  const holdings = input.holdings.map((holding) => ({
    assetId: holding.assetId ?? holding.ticker, ticker: holding.ticker, name: holding.name, assetType: holding.assetType,
    accountSource: holding.accountSource, currency: holding.currency, quantity: Number(holding.quantity ?? 0), currentPrice: Number(holding.price ?? 0),
    marketValueHKD: convertToHKDValue(Number(holding.quantity ?? 0) * Number(holding.price ?? 0), holding.currency, input.fxRates as Record<string, number>),
  }));
  return { date, netExternalFlowHKD, totalValueHKD: holdings.reduce((total, holding) => total + holding.marketValueHKD, 0), snapshotQuality: 'strict', coveragePct: 100, holdings };
}

/** 三十一個每日快照齊全；flows 為個別日子的快照流水，其餘沿用預設的零。 */
export function legacyMonth(input: MonthlyFactsInput, flows: Record<string, number> = {}) {
  const dates = [...Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`), '2026-12-01'];
  const all = dates.map((date) => legacySnapshot(date === '2026-12-01' ? input.closing! : input.opening!, date, flows[date] ?? 0));
  return compareSnapshots(all[30], all[0], { periodSnapshots: all }).totalValue;
}

export function buildComparisonRows(): ComparisonRow[] {
  const beforeA = legacyMonth(caseAUnverified());
  const beforeRecorded = legacyMonth(caseA(), { '2026-11-15': 10_000 });
  const unverified = buildMonthlyFactsV2(caseAUnverified());
  const verified = buildMonthlyFactsV2(caseA());
  const facts = buildMonthlyFactsV2(caseB());
  const rates = facts.balances.closing!.fxRates;
  const normal = buildMonthlyFactsV2(normalScenario());
  const normalNet = Number(normal.balances.closing!.netAssetsHKD);
  const normalRates = normal.balances.closing!.fxRates;
  const foreign = confirmAll(monthInput({
    opening: snapshot(MONTH_START, [cash(10_000)]),
    closing: snapshot(MONTH_END, [cash(10_000), stock(100, 20, { assetId: 'demo-eur', ticker: 'DEMO-EU', currency: 'EUR', accountSource: 'IB' })]),
    cashFlows: [flow('demo-eur-1', 'deposit', 1, '2026-11-10')],
  }));
  const foreignBefore = legacySnapshot(foreign.closing!, '2026-12-01', 0);
  const foreignAfter = buildMonthlyFactsV2(foreign).balances.closing!;
  const allocationBefore = buildReportAllocationSummaryFromHoldings({
    holdings: caseA().closing!.holdings.map((holding) => ({ assetType: holding.assetType, currency: holding.currency, quantity: Number(holding.quantity), currentPrice: Number(holding.price) })),
    asOfDate: '2026-12-01', basis: 'monthly',
  });

  return [
    { item: '個案甲：快照流水全部為預設零，投資損益', before: money(beforeA.investmentGainHKD), after: orBlank(unverified.performance.investmentResultHKD, (value) => presentHKD(value, 'HKD', {})), expected: '未核實前不提供' },
    { item: '個案甲：同上，投資回報率', before: percent(beforeA.investmentGainPercent), after: orBlank(unverified.performance.estimatedMonth.value, (value) => formatRatio(value)), expected: '未核實前不提供' },
    { item: '個案甲：流水帳與快照差額', before: '沒有核對', after: presentHKD(unverified.flows.differenceHKD, 'HKD', {}), expected: 'HKD 10,000.00' },
    { item: '個案甲：流水核實後，投資損益', before: money(beforeRecorded.investmentGainHKD), after: presentHKD(verified.performance.investmentResultHKD, 'HKD', {}), expected: 'HKD -5,000.00' },
    { item: '個案甲：流水核實後，估算回報率', before: percent(beforeRecorded.investmentGainPercent), after: formatRatio(verified.performance.estimatedMonth.value), expected: '-4.76%（分母 105,000）' },
    { item: '個案甲：分佈圖總額', before: money(allocationBefore.totalValueHKD), after: `${presentHKD(verified.balances.closing!.positiveAssetsHKD, 'HKD', {})}（負債另列 ${presentHKD(verified.balances.closing!.liabilitiesHKD, 'HKD', {})}）`, expected: '正值資產 110,000、負債 5,000' },
    { item: '個案乙：持倉表以美元顯示', before: money(3_900, 'USD'), after: presentHolding(facts.holdings[0], 'USD', rates), expected: 'USD 500.00' },
    { item: '個案乙：持倉表以日圓顯示', before: money(3_900, 'JPY', 0), after: presentHolding(facts.holdings[0], 'JPY', rates), expected: 'JPY 75,000' },
    { item: '季報持倉表（同一筆，報告匯率 7.80／0.052）以日圓顯示', before: money(3_900, 'JPY', 0), after: money(convertReportValue(3_900, 'JPY', { HKD: 1, USD: 7.8, JPY: 0.052 }), 'JPY', 0), expected: 'JPY 75,000' },
    { item: '綜合示範：期末淨資產以美元顯示（快照匯率 7.7854）', before: money(convertCurrency(normalNet, 'HKD', 'USD'), 'USD'), after: presentHKD(normal.balances.closing!.netAssetsHKD, 'USD', normalRates), expected: '使用快照匯率' },
    { item: '綜合示範：期末淨資產以日圓顯示（快照匯率 0.0512）', before: money(convertCurrency(normalNet, 'HKD', 'JPY'), 'JPY', 0), after: presentHKD(normal.balances.closing!.netAssetsHKD, 'JPY', normalRates), expected: '使用快照匯率' },
    { item: '沒有匯率的 2,000 歐元資產，計入期末總額', before: `${money(foreignBefore.totalValueHKD)}（當作 2,000 港元）`, after: foreignAfter.netAssetsHKD === null ? '不提供，列為無法換算' : money(Number(foreignAfter.netAssetsHKD)), expected: '不得以原數代替' },
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('| 項目 | 修改前 | 修改後 | 規格要求 |\n| --- | --- | --- | --- |');
  for (const row of buildComparisonRows()) console.log(`| ${row.item} | ${row.before} | ${row.after} | ${row.expected} |`);
}
