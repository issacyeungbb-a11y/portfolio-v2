import type { AnalysisSession, DisplayCurrency, ReportFactsPayload } from '../../types/portfolio';
import { parseDecimal, toNumber } from '../reportV2/decimal.js';
import { convertStrict, normalizeFxRates } from '../reportV2/valuation.js';

export type ReportFxRates = Record<string, number | string> | null | undefined;

/** 報告生成時保存的匯率；舊報告可能沒有。 */
export function getReportFxRates(payload?: ReportFactsPayload): ReportFxRates {
  return (payload?.fxRatesUsed ?? payload?.dataQualitySummary?.fxRatesUsed ?? null) as ReportFxRates;
}

/**
 * 把報告內的港元金額換算為顯示幣別。
 * 只用報告自身保存的匯率；缺少匯率時回傳空值，由畫面標示「無法換算」，不會只更換貨幣符號。
 */
export function convertReportValue(valueHKD: number | null | undefined, currency: DisplayCurrency, fxRates: ReportFxRates): number | null {
  if (typeof valueHKD !== 'number' || !Number.isFinite(valueHKD)) return null;
  if (currency === 'HKD') return valueHKD;
  const parsed = parseDecimal(valueHKD);
  if (parsed === null) return null;
  const converted = convertStrict(parsed, 'HKD', currency, normalizeFxRates(fxRates));
  return converted.ok ? toNumber(converted.value) : null;
}

/** 所選報告當時的資產筆數；不可用現時持倉代替。 */
export function describeReportAssetCount(session: Pick<AnalysisSession, 'reportFactsPayload'>): string {
  const payload = session.reportFactsPayload;
  if (payload?.v2) {
    const { rawRows, mergedHoldings, liabilities } = payload.v2.counts;
    return `${mergedHoldings} 項${liabilities ? `，負債 ${liabilities} 項` : ''}（原始 ${rawRows} 筆）`;
  }
  return payload?.currentHoldings?.length ? `${payload.currentHoldings.length} 項` : '歷史未保存';
}
