import type { AnalysisSession } from '../../types/portfolio';
import { formatHongKongTime, presentHKD } from '../../lib/reportV2/present.js';
import { getMonthlyAnalysisPeriodKey } from '../../lib/portfolio/overviewSelectors';
import { splitReportIntoSections } from '../../lib/portfolio/quarterlyReportPdf';
import { describeReportAssetCount, getReportFxRates } from '../../lib/portfolio/reportCurrency';
import { ReportAllocationSummaryCard } from '../portfolio/ReportAllocationSummaryCard';
import { EmptyState } from '../ui/EmptyState';
import type { MonthlyReportPanelProps } from './MonthlyReportPanel';
import { MonthlyReportV2Layout } from './MonthlyReportV2Layout';
import { ReportBody } from './ReportBody';
import { ReportHoldingsSnapshotTable } from './ReportHoldingsSnapshotTable';

const monthLabel = (key: string) => (key ? `${key.slice(0, 4)}年${Number(key.slice(5))}月` : '月份不詳');

/** 歷史月份按年月倒序；同一月份的各個版本歸入同一組。 */
function groupByMonth(sessions: AnalysisSession[]): Array<{ key: string; sessions: AnalysisSession[] }> {
  const groups = new Map<string, AnalysisSession[]>();
  for (const session of sessions) { const key = getMonthlyAnalysisPeriodKey(session); groups.set(key, [...(groups.get(key) ?? []), session]); }
  return [...groups].map(([key, entries]) => ({ key, sessions: entries })).sort((left, right) => right.key.localeCompare(left.key));
}

const versionText = (session: AnalysisSession) => { const facts = session.reportFactsPayload?.v2; return facts ? `第 ${facts.revision ?? 1} 版` : '舊版月報'; };

/** 舊版月報：照錄已保存的內容；沒有經確認警戒線作依據的風格標籤不顯示，原始紀錄不變。 */
function LegacyReport({ session, displayCurrency }: { session: AnalysisSession } & Pick<MonthlyReportPanelProps, 'displayCurrency'>) {
  const payload = session.reportFactsPayload;
  const rates = Object.fromEntries(Object.entries(getReportFxRates(payload) ?? {}).map(([code, rate]) => [code, String(rate)]));
  return (
    <div className="report-v2-blocks" data-testid="legacy-report">
      <p className="table-hint report-v2-legacy-note">
        這是舊版月報，沒有保存資金流水核對、回報口徑、風險及宏觀資料，因此不顯示新版首頁及區塊，亦不以現時資料補寫。資金流水未經核對，正文的投資表現不可視為已核實。
        {displayCurrency === 'HKD' ? '' : '正文金額按生成當時的文字照錄，沒有換算。'}
      </p>
      <ReportAllocationSummaryCard
        summary={session.allocationSummary}
        displayCurrency={displayCurrency}
        className="report-allocation-summary-card-compact"
        factsOnly={{ totalLabel: '總值', caption: '按報告保存的資料，只列實際佔比', formatValue: (value) => presentHKD(String(value), displayCurrency, rates) }}
      />
      <ReportBody sections={splitReportIntoSections(session.result)} keyPrefix={session.id} />
      <ReportHoldingsSnapshotTable reportFactsPayload={payload} displayCurrency={displayCurrency} />
    </div>
  );
}

export function MonthlyReportV2Panel({
  monthlyAnalysisSessions, selectedMonthlyAnalysisId, displayCurrency, canGenerateCurrentMonthAnalysis, deletingMonthlyAnalysisId,
  onDeleteMonthlyAnalysisReport, onSelectedMonthlyAnalysisIdChange, onCopyReport, formatGeneratedAt, getAnalysisModelLabel,
}: Omit<MonthlyReportPanelProps, 'reportV2Enabled'>) {
  const selected = monthlyAnalysisSessions.find((session) => session.id === selectedMonthlyAnalysisId) ?? monthlyAnalysisSessions[0] ?? null;
  const facts = selected?.reportFactsPayload?.v2;
  const changes = facts?.changes;
  const valuedAt = facts ? (facts.balances.closing ? formatHongKongTime(facts.balances.closing.valuationAt) : '缺少期末快照') : selected?.reportFactsPayload?.currentSnapshotDate ?? '歷史未保存';
  const groups = groupByMonth(monthlyAnalysisSessions);

  return (
    <div className="analysis-workbench-layout is-report-v2">
      <section className="card quarterly-viewer-card analysis-report-main-card">
        {selected ? (
          <>
            <div className="analysis-report-header">
              <div>
                <h2>{selected.title}</h2>
                <div className="analysis-report-meta-strip" aria-label="月報摘要">
                  <span>{facts?.period.label ?? monthLabel(getMonthlyAnalysisPeriodKey(selected))}</span>
                  <span>估值截止 {valuedAt}</span>
                  <span>{versionText(selected)}{changes ? `｜較第 ${changes.previousRevision} 版有 ${changes.lines.length + changes.omitted} 項差異` : ''}</span>
                </div>
              </div>
              <div className="analysis-report-actions">
                <a className="button button-secondary report-v2-history-link" href="#report-history">歷史月報</a>
                <button className="button button-secondary" type="button" onClick={onCopyReport}>複製內容</button>
                <details className="report-v2-menu" key={selected.id}>
                  <summary className="button button-secondary">更多</summary>
                  <div>
                    <h3>報告詳情</h3>
                    <ul>
                      <li>生成：{formatGeneratedAt(selected.updatedAt)}</li>
                      <li>模型：{getAnalysisModelLabel(selected.model)}</li>
                      <li>資產：{describeReportAssetCount(selected)}</li>
                    </ul>
                    <button className="button button-secondary report-v2-danger" type="button" onClick={() => onDeleteMonthlyAnalysisReport(selected)} disabled={deletingMonthlyAnalysisId === selected.id}>
                      {deletingMonthlyAnalysisId === selected.id ? '刪除中...' : '刪除這份月報'}
                    </button>
                  </div>
                </details>
              </div>
            </div>
            {facts ? <MonthlyReportV2Layout key={selected.id} session={selected} facts={facts} displayCurrency={displayCurrency} /> : <LegacyReport session={selected} displayCurrency={displayCurrency} />}
          </>
        ) : (
          <EmptyState title="尚未生成每月分析" reason={canGenerateCurrentMonthAnalysis ? '按上方「生成月報」建立第一份月報。' : '每月 1 號上午 8 時後可生成。'} />
        )}
      </section>

      <aside className="card quarterly-list-card analysis-history-panel" id="report-history" aria-label="歷史月報">
        <div className="section-heading">
          <div><h2>歷史月報</h2></div>
          <span className="chip chip-soft">{monthlyAnalysisSessions.length > 0 ? `${monthlyAnalysisSessions.length} 份` : '尚未生成'}</span>
        </div>
        {groups.map((group, index) => (
          <details key={group.key} className="report-v2-month" data-month={group.key} open={index === 0 || group.sessions.some((session) => session.id === selected?.id)}>
            <summary>{monthLabel(group.key)}<span>{group.sessions.length} 份</span></summary>
            <ul>
              {group.sessions.map((session) => {
                const isSelected = session.id === selected?.id;
                return (
                  <li key={session.id} className={isSelected ? 'quarterly-report-row active' : 'quarterly-report-row'}>
                    <button type="button" className="quarterly-report-row-main" aria-current={isSelected ? 'true' : undefined} onClick={() => onSelectedMonthlyAnalysisIdChange(session.id)}>
                      <strong>{session.title}</strong>
                      <p>{versionText(session)}｜{formatGeneratedAt(session.updatedAt)}{isSelected ? '｜正在閱讀' : ''}</p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </details>
        ))}
      </aside>
    </div>
  );
}
