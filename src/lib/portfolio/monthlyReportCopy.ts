import type { AnalysisSession, DisplayCurrency } from '../../types/portfolio';
import { reportBody } from '../reportV2/narrative.js';
import { buildCopyTextV2, buildLegacyCopyText } from '../reportV2/present.js';

/** 複製月報：新舊版本均附日期、口徑及限制；新版金額與畫面使用同一套文字。 */
export function buildMonthlyCopyText(session: AnalysisSession, currency: DisplayCurrency): string {
  const payload = session.reportFactsPayload;
  if (payload?.v2) return buildCopyTextV2(payload.v2, reportBody(payload.v2, session.result, currency), currency);
  return buildLegacyCopyText({
    title: session.title,
    generatedAt: payload?.generatedAt ?? session.updatedAt,
    startDate: payload?.baselineSnapshotDate,
    endDate: payload?.currentSnapshotDate,
    warnings: payload?.dataQualitySummary?.warningMessages,
    body: session.result,
  });
}
