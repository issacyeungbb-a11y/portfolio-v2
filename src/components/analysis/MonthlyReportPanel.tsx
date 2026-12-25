import { EmptyState } from '../ui/EmptyState';
import { ReportAllocationSummaryCard } from '../portfolio/ReportAllocationSummaryCard';
import type { AnalysisSession, DisplayCurrency } from '../../types/portfolio';
import { splitReportIntoSections } from '../../lib/portfolio/quarterlyReportPdf';
import { ReportBody } from './ReportBody';
import { reportBody } from '../../lib/reportV2/narrative.js';
import { narrativeStatusText } from '../../lib/reportV2/presentPhase4.js';
import { describeReportAssetCount, getReportFxRates } from '../../lib/portfolio/reportCurrency';
import { MonthlyReportV2Allocation, MonthlyReportV2Details, MonthlyReportV2Summary } from './MonthlyReportV2View';
import { ReportHoldingsSnapshotTable } from './ReportHoldingsSnapshotTable';

interface MonthlyReportPanelProps {
  monthlyAnalysisSessions: AnalysisSession[];
  selectedMonthlyAnalysisId: string | null;
  displayCurrency: DisplayCurrency;
  /** 新版月報畫面；關閉時新版報告仍可用原有畫面閱讀。 */
  reportV2Enabled?: boolean;
  canGenerateCurrentMonthAnalysis: boolean;
  deletingMonthlyAnalysisId: string | null;
  onDeleteMonthlyAnalysisReport: (session: AnalysisSession) => void;
  onSelectedMonthlyAnalysisIdChange: (id: string) => void;
  onCopyReport: () => void;
  formatGeneratedAt: (value: string) => string;
  getAnalysisModelLabel: (model: string) => string;
}

export function MonthlyReportPanel({
  monthlyAnalysisSessions,
  selectedMonthlyAnalysisId,
  displayCurrency,
  reportV2Enabled = false,
  canGenerateCurrentMonthAnalysis,
  deletingMonthlyAnalysisId,
  onDeleteMonthlyAnalysisReport,
  onSelectedMonthlyAnalysisIdChange,
  onCopyReport,
  formatGeneratedAt,
  getAnalysisModelLabel,
}: MonthlyReportPanelProps) {
  const selectedMonthlyAnalysis =
    monthlyAnalysisSessions.find((session) => session.id === selectedMonthlyAnalysisId) ??
    monthlyAnalysisSessions[0] ??
    null;
  const facts = reportV2Enabled ? selectedMonthlyAnalysis?.reportFactsPayload?.v2 : undefined;

  return (
    <div className="analysis-workbench-layout">
      <section className="card quarterly-viewer-card analysis-report-main-card">
        {selectedMonthlyAnalysis ? (
          <>
            <div className="analysis-report-header">
              <div>
                <h2>{selectedMonthlyAnalysis.title}</h2>
                <div className="analysis-report-meta-strip" aria-label="月報摘要">
                  <span>生成：{formatGeneratedAt(selectedMonthlyAnalysis.updatedAt)}</span>
                  <span>模型：{getAnalysisModelLabel(selectedMonthlyAnalysis.model)}</span>
                  <span>資產：{describeReportAssetCount(selectedMonthlyAnalysis)}</span>
                  {selectedMonthlyAnalysis.reportFactsPayload?.v2 ? (
                    <span>第 {selectedMonthlyAnalysis.reportFactsPayload.v2.revision ?? 1} 版</span>
                  ) : reportV2Enabled ? <span>舊版月報</span> : null}
                </div>
              </div>
              <div className="analysis-report-actions">
                <button className="button button-secondary" type="button" onClick={onCopyReport}>
                  複製內容
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => onDeleteMonthlyAnalysisReport(selectedMonthlyAnalysis)}
                  disabled={deletingMonthlyAnalysisId === selectedMonthlyAnalysis.id}
                >
                  {deletingMonthlyAnalysisId === selectedMonthlyAnalysis.id ? '刪除中...' : '刪除'}
                </button>
              </div>
            </div>

            {facts ? (
              <>
                {narrativeStatusText(facts.narrative) ? <p className="status-message" role="status" data-testid="narrative-status">{narrativeStatusText(facts.narrative)}</p> : null}
                <MonthlyReportV2Summary facts={facts} displayCurrency={displayCurrency} />
                <MonthlyReportV2Allocation facts={facts} displayCurrency={displayCurrency} summary={selectedMonthlyAnalysis.allocationSummary} />
              </>
            ) : (
              <ReportAllocationSummaryCard
                summary={selectedMonthlyAnalysis.allocationSummary}
                displayCurrency={displayCurrency}
                fxRates={getReportFxRates(selectedMonthlyAnalysis.reportFactsPayload)}
                className="report-allocation-summary-card-compact"
              />
            )}

            <ReportBody
              sections={splitReportIntoSections(reportBody(facts, selectedMonthlyAnalysis.result, displayCurrency))}
              keyPrefix={selectedMonthlyAnalysis.id}
            />

            {facts ? (
              <MonthlyReportV2Details facts={facts} displayCurrency={displayCurrency} />
            ) : (
              <ReportHoldingsSnapshotTable
                reportFactsPayload={selectedMonthlyAnalysis.reportFactsPayload}
                displayCurrency={displayCurrency}
              />
            )}
          </>
        ) : (
          <EmptyState
            title="尚未生成每月分析"
            reason={
              canGenerateCurrentMonthAnalysis
                ? '按上方「生成月報」建立第一份月報。'
                : '每月 1 號上午 8 時後可生成。'
            }
          />
        )}
      </section>

      <aside className="card quarterly-list-card analysis-history-panel">
        <div className="section-heading">
          <div>
            <h2>歷史月報</h2>
          </div>
          <span className="chip chip-soft">
            {monthlyAnalysisSessions.length > 0 ? `${monthlyAnalysisSessions.length} 份` : '尚未生成'}
          </span>
        </div>

        {monthlyAnalysisSessions.length > 0 ? (
          <div className="quarterly-report-list">
            {monthlyAnalysisSessions.map((session) => {
              const isSelected = session.id === selectedMonthlyAnalysis?.id;
              return (
                <article
                  key={session.id}
                  className={isSelected ? 'quarterly-report-row active' : 'quarterly-report-row'}
                >
                  <button
                    type="button"
                    className="quarterly-report-row-main"
                    onClick={() => onSelectedMonthlyAnalysisIdChange(session.id)}
                  >
                    <div>
                      <strong>{session.title}</strong>
                      <p>
                        {session.reportFactsPayload?.v2 ? `第 ${session.reportFactsPayload.v2.revision ?? 1} 版｜` : ''}
                        {formatGeneratedAt(session.updatedAt)}
                      </p>
                    </div>
                    <span className="table-hint">{getAnalysisModelLabel(session.model)}</span>
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => onDeleteMonthlyAnalysisReport(session)}
                    disabled={deletingMonthlyAnalysisId === session.id}
                  >
                    {deletingMonthlyAnalysisId === session.id ? '刪除中...' : '刪除'}
                  </button>
                </article>
              );
            })}
          </div>
        ) : null}
      </aside>
    </div>
  );
}
