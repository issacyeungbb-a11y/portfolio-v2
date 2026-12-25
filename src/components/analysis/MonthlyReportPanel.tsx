import { EmptyState } from '../ui/EmptyState';
import { ReportAllocationSummaryCard } from '../portfolio/ReportAllocationSummaryCard';
import type { AnalysisSession, DisplayCurrency } from '../../types/portfolio';
import { splitReportIntoSections } from '../../lib/portfolio/quarterlyReportPdf';
import { ReportBody } from './ReportBody';
import { describeReportAssetCount, getReportFxRates } from '../../lib/portfolio/reportCurrency';
import { MonthlyReportV2Panel } from './MonthlyReportV2Panel';
import { ReportHoldingsSnapshotTable } from './ReportHoldingsSnapshotTable';

export interface MonthlyReportPanelProps {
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

/** 新版旗標開啟時採用十二區塊畫面；關閉時維持原有畫面。 */
export function MonthlyReportPanel({ reportV2Enabled = false, ...props }: MonthlyReportPanelProps) {
  return reportV2Enabled ? <MonthlyReportV2Panel {...props} /> : <MonthlyReportClassicPanel {...props} />;
}

function MonthlyReportClassicPanel({
  monthlyAnalysisSessions,
  selectedMonthlyAnalysisId,
  displayCurrency,
  canGenerateCurrentMonthAnalysis,
  deletingMonthlyAnalysisId,
  onDeleteMonthlyAnalysisReport,
  onSelectedMonthlyAnalysisIdChange,
  onCopyReport,
  formatGeneratedAt,
  getAnalysisModelLabel,
}: Omit<MonthlyReportPanelProps, 'reportV2Enabled'>) {
  const selectedMonthlyAnalysis =
    monthlyAnalysisSessions.find((session) => session.id === selectedMonthlyAnalysisId) ??
    monthlyAnalysisSessions[0] ??
    null;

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
                  ) : null}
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

            <ReportAllocationSummaryCard
              summary={selectedMonthlyAnalysis.allocationSummary}
              displayCurrency={displayCurrency}
              fxRates={getReportFxRates(selectedMonthlyAnalysis.reportFactsPayload)}
              className="report-allocation-summary-card-compact"
            />

            <ReportBody
              sections={splitReportIntoSections(selectedMonthlyAnalysis.result)}
              keyPrefix={selectedMonthlyAnalysis.id}
            />

            <ReportHoldingsSnapshotTable
              reportFactsPayload={selectedMonthlyAnalysis.reportFactsPayload}
              displayCurrency={displayCurrency}
            />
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
