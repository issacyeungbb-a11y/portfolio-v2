/** 把模擬個案組成畫面所需的報告物件。只用虛構資料。 */
import { buildReportAllocationSummaryFromHoldings } from '../../src/lib/portfolio/reportAllocationSummary.js';
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import type { AnalysisSession, ReportFactsPayload } from '../../src/types/portfolio';
import type { MonthlyFactsInput, ReportFactsV2, SnapshotInput } from '../../src/types/reportV2';

export const DEMO_BODY = [
  '【本月一句總結】', '（示範正文，並非模型輸出。）金額及核對狀態以上方系統計算結果為準。', '',
  '【本月資產變化摘要】', '- 淨資產變化包含出入金，不可直接視為投資盈虧。', '- 投資損益只在流水核實後列出。', '',
  '【組合健康檢查】', '- 負債與正值資產分開列出，佔比不會互相抵銷。', '',
  '【三個重點觀察】', '1. 估值時間與月份界線如有偏差，會列明偏差時間。', '2. 外幣金額只用期末快照保存的匯率換算。', '3. 缺少資料時標示原因，不以零代替。', '',
  '【下月行動建議】', '- 必須跟進：逐一確認各帳戶的流水是否齊全。',
].join('\n');

/** 示範日期須與報告月份或季度相符，不可沿用十一月個案的快照日期。 */
function legacyPayload(source: SnapshotInput, reportType: 'monthly' | 'quarterly', withRates: boolean, [start, end]: [string, string]): ReportFactsPayload {
  const snapshot = { ...source, date: end };
  const rates = snapshot.fxRates ?? {};
  const holdings = snapshot.holdings.map((holding) => {
    const local = Number(holding.quantity ?? 0) * Number(holding.price ?? 0);
    return {
      ticker: holding.ticker, name: holding.name, assetType: holding.assetType as 'stock', currency: holding.currency,
      quantity: Number(holding.quantity ?? 0), currentPrice: Number(holding.price ?? 0),
      marketValueHKD: local * Number(rates[holding.currency] ?? 1), marketValueLocal: local,
      accountSources: [{ accountSource: holding.accountSource, label: holding.accountSource, quantity: Number(holding.quantity ?? 0), marketValueHKD: local * Number(rates[holding.currency] ?? 1), marketValueLocal: local }],
    };
  });
  const allocation = buildReportAllocationSummaryFromHoldings({ holdings, asOfDate: snapshot.date, basis: reportType });
  return {
    generatedAt: `${end}T00:10:00.000Z`, reportType, periodStartDate: start, periodEndDate: snapshot.date,
    baselineSnapshotDate: start, currentSnapshotDate: snapshot.date,
    totalValueHKD: holdings.reduce((total, holding) => total + holding.marketValueHKD, 0), totalCostHKD: 0,
    ...(withRates ? { fxRatesUsed: rates as ReportFactsPayload['fxRatesUsed'] } : {}),
    dataQualitySummary: { status: 'ok', staleAssetCount: 0, warningMessages: [] },
    topHoldingsByHKD: holdings.slice(0, 10), currentHoldings: holdings, allocationByType: allocation.slices, allocationByCurrency: [],
    model: '示範', provider: 'anthropic', snapshotHash: 'demo', promptVersion: 'demo',
  };
}

export function v2Session(id: string, input: MonthlyFactsInput, revision: number, body = DEMO_BODY, prepared?: ReportFactsV2): AnalysisSession {
  const facts = { ...(prepared ?? buildMonthlyFactsV2(input)), revision };
  const closing = input.closing;
  return {
    id, category: 'asset_analysis', title: `${facts.period.label}每月資產分析`, question: '', result: body, model: '示範', updatedAt: input.generatedAt,
    ...(closing ? {
      allocationSummary: buildReportAllocationSummaryFromHoldings({
        holdings: closing.holdings.map((holding) => ({
          assetType: holding.assetType, currency: holding.currency, quantity: Number(holding.quantity ?? 0), currentPrice: Number(holding.price ?? 0),
        })), asOfDate: closing.date, basis: 'monthly', snapshotFxRates: closing.fxRates,
      }),
      reportFactsPayload: { ...legacyPayload(closing, 'monthly', true, ['2026-11-01', closing.date]), v2: facts },
    } : {}),
  };
}

export function legacySession(id: string, input: MonthlyFactsInput, withRates = false): AnalysisSession {
  const payload = legacyPayload(input.closing!, 'monthly', withRates, ['2026-10-01', '2026-11-01']);
  return {
    id, category: 'asset_analysis', title: '2026年10月每月資產分析', question: '', model: '示範', updatedAt: '2026-11-01T00:10:00.000Z',
    result: '【本月一句總結】\n（示範）這是一份沒有新版事實資料的舊月報。\n\n【本月資產變化摘要】\n- 舊版正文維持原狀，不會以現時持倉或匯率補寫。',
    allocationSummary: buildReportAllocationSummaryFromHoldings({ holdings: payload.currentHoldings!, asOfDate: payload.currentSnapshotDate, basis: 'monthly' }),
    reportFactsPayload: payload,
  };
}

export function quarterlyReport(id: string, quarter: string, input: MonthlyFactsInput, withRates: boolean, dates: [string, string]) {
  const payload = legacyPayload(input.closing!, 'quarterly', withRates, dates);
  return {
    id, quarter, generatedAt: `${dates[1]}T00:10:00.000Z`, report: '【季度總結】\n（示範）季報正文維持原狀。', searchSummary: '', model: '示範', provider: 'anthropic',
    allocationSummary: buildReportAllocationSummaryFromHoldings({ holdings: payload.currentHoldings!, asOfDate: payload.currentSnapshotDate, basis: 'quarterly' }),
    reportFactsPayload: payload,
  };
}
