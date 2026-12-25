import type { DisplayCurrency, ReportAllocationSummary } from '../../types/portfolio';
import type { ReportFactsV2 } from '../../types/reportV2';
import {
  accountLabel, buildAssetSections, buildLimitations, buildReportSections, buildTrackingSections, formatHongKongTime, formatRatio, NOT_AVAILABLE, presentHKD, presentHolding,
  type ReportV2Section,
} from '../../lib/reportV2/present.js';
import { StressTrial } from './StressTrial';
import { ReportAllocationSummaryCard } from '../portfolio/ReportAllocationSummaryCard';

interface MonthlyReportV2ViewProps {
  facts: ReportFactsV2;
  displayCurrency: DisplayCurrency;
}

const quantity = (value: string) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? new Intl.NumberFormat('en-HK', { maximumFractionDigits: 8 }).format(parsed) : value;
};
const captureLabels: Record<string, string> = {
  default_zero: '快照只有預設零值', ledger_recorded: '快照已記錄流水', unavailable: '快照未能讀取流水', no_snapshot: '當日沒有快照',
};
const liabilityLabels: Record<string, string> = { borrowing: '借貸', negative_cash: '負現金', other_negative: '其他負值' };

const LineSections = ({ sections }: { sections: ReportV2Section[] }) => sections.map((section) => (
  <section key={section.key} className="analysis-report-section-block" data-section={section.key}>
    <h3>{section.title}</h3>
    <dl className="report-v2-lines">
      {section.lines.map((line) => (
        <div key={line.key} data-line={line.key}>
          <dt>{line.label}</dt>
          <dd>
            <strong>{line.value}</strong>
            {line.note ? <span>{line.note}</span> : null}
            {line.href ? <span><a href={line.href} target="_blank" rel="noopener noreferrer">查看來源</a></span> : null}
          </dd>
        </div>
      ))}
    </dl>
  </section>
));

/** 正文之前的事實區：期間、資產負債、流水核對、損益及資料限制。 */
export function MonthlyReportV2Summary({ facts, displayCurrency }: MonthlyReportV2ViewProps) {
  const limitations = buildLimitations(facts);
  return (
    <div className="report-v2-summary">
      <LineSections sections={buildReportSections(facts, displayCurrency)} />
      {limitations.length > 0 ? (
        <section className="analysis-report-section-block" data-section="limitations">
          <h3>資料限制</h3>
          <ul className="report-v2-limitations">
            {limitations.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function MonthlyReportV2Allocation({ facts, displayCurrency, summary }: MonthlyReportV2ViewProps & { summary?: ReportAllocationSummary }) {
  if (!summary) return null;
  const rates = facts.balances.closing?.fxRates ?? {};
  return (
    <ReportAllocationSummaryCard
      summary={summary}
      displayCurrency={displayCurrency}
      className="report-allocation-summary-card-compact"
      factsOnly={{
        totalLabel: facts.balances.closing?.complete ? '正值資產' : '可換算的正值資產',
        caption: '佔比以正值資產計算，不包括負債；金額先加總後四捨五入',
        formatValue: (value) => presentHKD(String(value), displayCurrency, rates),
      }}
    />
  );
}

/** 正文之後的明細：各項資產損益、成交追蹤、持倉、負債、定價時間及逐日核對。 */
export function MonthlyReportV2Details({ facts, displayCurrency }: MonthlyReportV2ViewProps) {
  const closing = facts.balances.closing;
  const rates = closing?.fxRates ?? {};
  return (
    <div className="report-v2-summary">
      <LineSections sections={[...buildAssetSections(facts, displayCurrency), ...buildTrackingSections(facts, displayCurrency)]} />
      <StressTrial facts={facts} displayCurrency={displayCurrency} />
      <section className="analysis-report-section-block" data-section="holdings">
        <h3>期末資產明細</h3>
        <p className="table-hint">
          截至 {closing ? formatHongKongTime(closing.valuationAt) : NOT_AVAILABLE}（香港時間）｜原始 {facts.counts.rawRows} 筆，合併為 {facts.counts.mergedHoldings} 項
        </p>
        <div className="report-holdings-table-shell" tabIndex={0} role="region" aria-label="期末資產明細表">
          <table className="report-holdings-table">
            <thead>
              <tr><th>資產</th><th>來源帳戶</th><th>持有數量</th><th>當時價格</th><th>總值</th><th>佔正值資產</th><th>佔淨資產</th></tr>
            </thead>
            <tbody>
              {facts.holdings.map((holding) => (
                <tr key={holding.key}>
                  <td><strong>{holding.name}</strong><span>{holding.ticker}</span></td>
                  <td>{holding.accounts.map((entry) => `${accountLabel(entry.accountSource)}${holding.assetType === 'cash' ? '' : ` ${quantity(entry.quantity)}`}`).join('、')}</td>
                  <td>{holding.assetType === 'cash' ? '—' : quantity(holding.quantity)}</td>
                  <td>{holding.assetType === 'cash' ? '—' : holding.price === null ? NOT_AVAILABLE : `${holding.currency} ${quantity(holding.price)}`}</td>
                  <td>
                    <strong>{presentHolding(holding, displayCurrency, rates)}</strong>
                    {holding.currency !== displayCurrency ? <span>{holding.currency} {quantity(holding.valueLocal)}</span> : null}
                  </td>
                  <td>{formatRatio(holding.shareOfAssets, {})}</td>
                  <td>{formatRatio(holding.shareOfNet, {})}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {facts.liabilities.length > 0 ? (
        <section className="analysis-report-section-block" data-section="liabilities">
          <h3>期末負債明細</h3>
          <div className="report-holdings-table-shell" tabIndex={0} role="region" aria-label="期末負債明細表">
            <table className="report-holdings-table report-v2-narrow-table">
              <thead><tr><th>項目</th><th>類別</th><th>來源帳戶</th><th>金額</th></tr></thead>
              <tbody>
                {facts.liabilities.map((entry, index) => (
                  <tr key={index}>
                    <td><strong>{entry.name}</strong></td>
                    <td>{liabilityLabels[entry.kind]}</td>
                    <td>{accountLabel(entry.accountSource)}</td>
                    <td><strong>{presentHolding(entry, displayCurrency, rates)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {closing && closing.pricing.length > 0 ? (
        <section className="analysis-report-section-block" data-section="pricing">
          <h3>各市場實際報價時間</h3>
          <div className="report-holdings-table-shell" tabIndex={0} role="region" aria-label="各市場報價時間表">
            <table className="report-holdings-table report-v2-narrow-table">
              <thead><tr><th>市場</th><th>項目</th><th>最早</th><th>最遲</th><th>未保存時間</th></tr></thead>
              <tbody>
                {closing.pricing.map((entry) => (
                  <tr key={entry.market}>
                    <td><strong>{entry.market}</strong></td>
                    <td>{entry.count}</td>
                    <td>{formatHongKongTime(entry.earliest)}</td>
                    <td>{formatHongKongTime(entry.latest)}</td>
                    <td>{entry.unknownCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {facts.flows.days.length > 0 ? (
        <section className="analysis-report-section-block" data-section="reconciliation">
          <h3>資金流水逐日核對</h3>
          <div className="report-holdings-table-shell" tabIndex={0} role="region" aria-label="資金流水逐日核對表">
            <table className="report-holdings-table report-v2-narrow-table">
              <thead><tr><th>日期</th><th>帳戶</th><th>流水帳</th><th>快照所記</th><th>差額</th></tr></thead>
              <tbody>
                {facts.flows.days.map((day) => (
                  <tr key={day.date}>
                    <td><strong>{day.date}</strong></td>
                    <td>{day.accountSources.map(accountLabel).join('、') || '—'}</td>
                    <td>{presentHKD(day.ledgerHKD, displayCurrency, rates, { sign: true })}</td>
                    <td>{presentHKD(day.snapshotHKD, displayCurrency, rates, { sign: true })}<span>{captureLabels[day.snapshotStatus]}</span></td>
                    <td>{presentHKD(day.differenceHKD, displayCurrency, rates, { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
