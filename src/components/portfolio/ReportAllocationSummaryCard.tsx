import { convertReportValue, type ReportFxRates } from '../../lib/portfolio/reportCurrency';
import { NOT_CONVERTIBLE } from '../../lib/reportV2/present.js';
import { MoneyValue, PercentValue } from '../ui/FinanceValue';
import type {
  ReportAllocationDeltaSummary,
  ReportAllocationSummary,
  DisplayCurrency,
} from '../../types/portfolio';

interface ReportAllocationSummaryCardProps {
  summary?: ReportAllocationSummary;
  emptyMessage?: string;
  className?: string;
  displayCurrency?: DisplayCurrency;
  /** 報告自身保存的匯率；沒有時非港元金額標示「無法換算」。 */
  fxRates?: ReportFxRates;
  /** 新版月報使用：只列事實，不顯示未經使用者設定的風格標籤及警告。 */
  factsOnly?: { totalLabel: string; caption: string; formatValue: (valueHKD: number) => string };
}

const DEFAULT_EMPTY_MESSAGE = '此舊報告生成時未保存資產分佈快照，因此未能顯示圖像總覽。';

function formatDateLabel(value: string) {
  if (!value) {
    return '未提供日期';
  }

  try {
    return new Intl.DateTimeFormat('zh-HK', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function formatPercentage(value: number) {
  return `${Math.round(value)}%`;
}

function formatDelta(value: number) {
  if (Math.abs(value) < 0.05) {
    return '0pp';
  }

  return `${value > 0 ? '+' : ''}${Math.round(value)}pp`;
}

function polarToCartesian(cx: number, cy: number, radius: number, angleInDegrees: number) {
  const angleInRadians = ((angleInDegrees - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(angleInRadians),
    y: cy + radius * Math.sin(angleInRadians),
  };
}

function describeArc(cx: number, cy: number, radius: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, radius, endAngle);
  const end = polarToCartesian(cx, cy, radius, startAngle);
  const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0;

  return ['M', start.x, start.y, 'A', radius, radius, 0, largeArcFlag, 0, end.x, end.y].join(' ');
}

function getDeltaForKey(
  deltas: ReportAllocationDeltaSummary[] | undefined,
  key: ReportAllocationDeltaSummary['key'],
) {
  return deltas?.find((delta) => delta.key === key)?.deltaPercentagePoints;
}

function getComparisonText(summary: ReportAllocationSummary) {
  if (summary.comparisonLabel && summary.deltas?.length) {
    return `${summary.comparisonLabel}變化`;
  }

  return '未有可比較的上期快照';
}

export function ReportAllocationSummaryCard({
  summary,
  emptyMessage = DEFAULT_EMPTY_MESSAGE,
  className = '',
  displayCurrency = 'HKD',
  fxRates = null,
  factsOnly,
}: ReportAllocationSummaryCardProps) {
  const cardClassName = ['report-allocation-summary-card', className]
    .filter(Boolean)
    .join(' ');

  if (!summary) {
    return (
      <article className={`${cardClassName} report-allocation-summary-card-muted`}>
        <div className="section-heading">
          <div>
            <h2>資產分佈總覽</h2>
          </div>
        </div>
        <p className="status-message">{emptyMessage}</p>
      </article>
    );
  }

  const slices = summary.slices.filter((slice) => slice.percentage > 0);
  const chartSize = 220;
  const chartRadius = 88;
  let currentAngle = 0;
  const chartArcs = slices.map((slice) => {
    const startAngle = currentAngle;
    const sliceAngle = (slice.percentage / 100) * 360;
    currentAngle += sliceAngle;

    return {
      ...slice,
      arcPath: describeArc(chartSize / 2, chartSize / 2, chartRadius, startAngle, currentAngle),
    };
  });

  const renderValue = (valueHKD: number) => factsOnly
    ? <span className="finance-value money-value">{factsOnly.formatValue(valueHKD)}</span>
    : <MoneyValue value={convertReportValue(valueHKD, displayCurrency, fxRates)} currency={displayCurrency} fallback={NOT_CONVERTIBLE} />;

  return (
    <article className={cardClassName}>
      <div className="section-heading report-allocation-summary-heading">
        <div>
          <h2>資產分佈總覽</h2>
          <p className="table-hint">
            截至 {formatDateLabel(summary.asOfDate)} · {factsOnly?.caption ?? getComparisonText(summary)}
          </p>
        </div>
        {factsOnly ? null : <span className="chip chip-strong">{summary.styleTag}</span>}
      </div>

      {summary.totalValueHKD != null ? (
        <p className="report-allocation-total">
          {factsOnly?.totalLabel ?? '總值'} {renderValue(summary.totalValueHKD)}
        </p>
      ) : null}

      {slices.length > 0 ? (
        <div className="report-allocation-chart-shell">
          <div
            className="report-allocation-donut"
            role="img"
            aria-label={`資產分佈：${slices
              .map((slice) => `${slice.label} ${formatPercentage(slice.percentage)}`)
              .join('，')}`}
          >
            <svg viewBox={`0 0 ${chartSize} ${chartSize}`} aria-hidden="true">
              <circle
                className="report-allocation-donut-track"
                cx={chartSize / 2}
                cy={chartSize / 2}
                r={chartRadius}
              />
              {chartArcs.map((slice) => (
                <path
                  key={slice.key}
                  d={slice.arcPath}
                  className="report-allocation-donut-arc"
                  style={{ stroke: slice.color }}
                >
                  <title>{`${slice.label} ${formatPercentage(slice.percentage)}`}</title>
                </path>
              ))}
            </svg>
            <div className="report-allocation-donut-center">
              <span>最大配置</span>
              <strong>{slices[0]?.label ?? '未提供'}</strong>
              <small>{formatPercentage(slices[0]?.percentage ?? 0)}</small>
            </div>
          </div>

          <div className="report-allocation-chart-metrics" aria-label="資產分佈重點">
            {chartArcs.slice(0, 3).map((slice) => (
              <div key={slice.key} className="report-allocation-chart-metric">
                <span
                  className="allocation-dot"
                  style={{ backgroundColor: slice.color }}
                  aria-hidden="true"
                />
                <div>
                  <strong>{slice.label}</strong>
                  <p>
                    {renderValue(slice.totalValueHKD)}{' '}
                    · <PercentValue value={slice.percentage} showSign={false} />
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="status-message">未有有效資產分佈資料。</p>
      )}

      <div className="report-allocation-legend">
        {slices.map((slice) => {
          const delta = getDeltaForKey(summary.deltas, slice.key);
          return (
            <div key={slice.key} className="report-allocation-legend-row">
              <span
                className="allocation-dot"
                style={{ backgroundColor: slice.color }}
                aria-hidden="true"
              />
              <span>{slice.label}</span>
              <strong>
                {renderValue(slice.totalValueHKD)}
              </strong>
              {typeof delta === 'number' ? (
                <small className={delta >= 0 ? 'positive-text' : 'caution-text'}>
                  {formatDelta(delta)}
                </small>
              ) : null}
            </div>
          );
        })}
      </div>

      {summary.summarySentence && !factsOnly ? (
        <p className="report-allocation-sentence">{summary.summarySentence}</p>
      ) : null}

      {factsOnly ? null : (
        <div className="report-allocation-tags">
          {summary.warningTags.map((tag) => (
            <span key={tag} className="chip chip-soft">
              {tag}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}
