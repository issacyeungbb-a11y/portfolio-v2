import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisSession, DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2 } from '../../types/reportV2';
import { splitReportIntoSections } from '../../lib/portfolio/quarterlyReportPdf';
import { APPENDIX, buildReportLayout, type ReportBlock } from '../../lib/reportV2/layout.js';
import { reportBody } from '../../lib/reportV2/narrative.js';
import { narrativeStatusText } from '../../lib/reportV2/presentPhase4.js';
import type { ReportV2Section } from '../../lib/reportV2/present.js';
import { FollowUpList, MonthlyReportV2Home } from './MonthlyReportV2Home';
import { AppendixTables, LineSections, matchesQuery, MonthlyReportV2Allocation } from './MonthlyReportV2View';
import { ReportBody } from './ReportBody';
import { ReportChartView, ReportTrendTable } from './ReportCharts';
import { StressTrial } from './StressTrial';

interface LayoutProps { session: AnalysisSession; facts: ReportFactsV2; displayCurrency: DisplayCurrency }

const blockId = (number: string) => `report-block-${number}`;

function Appendix({ facts, displayCurrency, limitations, sections }: Pick<LayoutProps, 'facts' | 'displayCurrency'> & { limitations: string[]; sections: ReportV2Section[] }) {
  const [query, setQuery] = useState('');
  const shown = limitations.filter((line) => matchesQuery(query, line, '資料限制'));
  const filtered = sections.map((section) => ({ ...section, lines: section.lines.filter((line) => matchesQuery(query, section.title, line.label, line.value, line.note ?? '')) })).filter((section) => section.lines.length);
  return (
    <>
      <label className="form-field report-v2-search">
        <span>搜尋附錄</span>
        <input type="search" value={query} placeholder="資產名稱、代號、帳戶、日期或限制" onChange={(event) => setQuery(event.target.value)} />
      </label>
      {shown.length ? (
        <section className="analysis-report-section-block" data-section="limitations">
          <h3>資料限制</h3>
          <ul className="report-v2-limitations">{shown.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </section>
      ) : null}
      <AppendixTables facts={facts} displayCurrency={displayCurrency} query={query} />
      <LineSections sections={filtered} />
    </>
  );
}

/** 新版月報：首頁及十二個閱讀區塊。切換幣別不會重設已展開的區塊。 */
export function MonthlyReportV2Layout({ session, facts, displayCurrency }: LayoutProps) {
  const layout = useMemo(() => buildReportLayout(facts, reportBody(facts, session.result, displayCurrency), displayCurrency), [facts, session.result, displayCurrency]);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(layout.blocks.filter((block) => block.open).map((block) => block.number)));
  const [target, setTarget] = useState<{ block: string } | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const numbers = layout.blocks.map((block) => block.number);
  const allOpen = numbers.every((number) => open.has(number));
  const toggle = (number: string, next: boolean) => setOpen((current) => { if (current.has(number) === next) return current; const updated = new Set(current); if (next) updated.add(number); else updated.delete(number); return updated; });
  const jump = (block: string) => { toggle(block, true); setTarget({ block }); };

  useEffect(() => {
    if (!target) return;
    const heading = container.current?.querySelector<HTMLElement>(`#${blockId(target.block)} h3`);
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }, [target]);

  const status = narrativeStatusText(facts.narrative);
  const content = (block: ReportBlock) => (
    <>
      {block.number === '02' ? <MonthlyReportV2Allocation facts={facts} displayCurrency={displayCurrency} summary={session.allocationSummary} /> : null}
      {block.body ? <ReportBody sections={splitReportIntoSections(block.body)} keyPrefix={`${session.id}-${block.number}`} /> : null}
      {block.bodyNotes.map((note) => <p key={note} className="table-hint" data-body-note>{note}</p>)}
      {block.number === APPENDIX ? <Appendix facts={facts} displayCurrency={displayCurrency} limitations={layout.limitations} sections={block.sections} /> : <LineSections sections={block.sections} />}
      {block.number === '07' ? <StressTrial facts={facts} displayCurrency={displayCurrency} /> : null}
    </>
  );

  return (
    <div className="report-v2-blocks" ref={container}>
      {layout.blocks.map((block) => {
        const expanded = open.has(block.number);
        const empty = !block.body && !block.bodyNotes.length && !block.sections.length && block.number !== APPENDIX;
        return (
          <section key={block.number} id={blockId(block.number)} className="report-v2-block" data-block={block.number} aria-labelledby={`${blockId(block.number)}-title`}>
            <header>
              <h3 id={`${blockId(block.number)}-title`} tabIndex={-1}><span aria-hidden="true">{block.number}</span> {block.title}</h3>
              {block.meta && block.number !== '01' ? <p className="table-hint">{block.meta}</p> : null}
            </header>
            {block.number === '01' ? (
              <>
                <MonthlyReportV2Home home={layout.home} onJump={jump} />
                {status ? <p className="status-message" role="status" data-testid="narrative-status">{status}</p> : null}
              </>
            ) : null}
            {block.keyLine ? <p className="report-v2-key" data-testid="key-line">{block.keyLine}</p> : null}
            {block.counter ? <p className="report-v2-counter"><strong>反證：</strong>{block.counter}</p> : null}
            {block.chart ? <ReportChartView chart={block.chart} /> : null}
            {block.trends.length ? <ReportTrendTable trends={block.trends} /> : null}
            {block.number === '11' ? <FollowUpList items={layout.home.followUps} onJump={jump} /> : null}
            {empty ? null : (
              <details open={expanded} onToggle={(event) => toggle(block.number, event.currentTarget.open)}>
                <summary>{expanded ? '收合' : '展開'}{detailLabels[block.number] ?? '計算與來源'}</summary>
                <div className="report-v2-detail">{content(block)}</div>
              </details>
            )}
            {block.number === '01' ? (
              <p className="report-v2-toolbar">
                <button type="button" className="button button-secondary" onClick={() => setOpen(new Set(allOpen ? layout.blocks.filter((entry) => entry.open).map((entry) => entry.number) : numbers))}>{allOpen ? '收合明細' : '展開全部'}</button>
              </p>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
const detailLabels: Record<string, string> = { '01': '正文', '07': '情境', '08': '成交', '09': '情境及證據', '10': '跟進紀錄', '11': '正文建議', '12': '附錄' };
