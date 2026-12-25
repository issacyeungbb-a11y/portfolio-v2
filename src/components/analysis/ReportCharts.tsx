import type { ReportChart, ReportTrend } from '../../lib/reportV2/layout.js';

const size = (value: number) => `${Math.min(100, Math.max(0, value)).toFixed(2)}%`;

/** 橫條圖：每條均直接標示名稱及數值，顏色之外另以左右位置及正負號區分。 */
export function ReportChartView({ chart }: { chart: ReportChart }) {
  const largest = Math.max(...chart.rows.map((row) => Math.abs(row.amount)), 0);
  // 佔比以淨資產的百分之一百為滿格；有槓桿而超出時，才以最大值為滿格。
  const full = chart.kind === 'share' ? Math.max(1, largest) : largest || 1;
  return (
    <figure className="report-v2-chart" data-chart={chart.kind}>
      <figcaption>{chart.title}{chart.kind === 'share' ? `｜滿格為 ${(full * 100).toFixed(0)}%` : '｜左為虧損，右為盈利'}</figcaption>
      <ul>
        {chart.rows.map((row) => (
          <li key={row.key} title={`${row.label}：${row.value}`}>
            <span>{row.label}</span>
            <strong>{row.value}</strong>
            <span className={`report-v2-bar is-${chart.kind}`} aria-hidden="true">
              <i className={row.amount < 0 ? 'is-negative' : 'is-positive'}
                style={chart.kind === 'share' ? { width: size((row.amount / full) * 100) }
                  : { width: size((Math.abs(row.amount) / full) * 50), left: row.amount < 0 ? size(50 - (Math.abs(row.amount) / full) * 50) : '50%' }} />
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** 宏觀指標單位各異，不可共用座標軸，因此並列現值、前值及方向。 */
export function ReportTrendTable({ trends }: { trends: ReportTrend[] }) {
  return (
    <table className="report-v2-trends">
      <caption>宏觀指標現值與前值（單位不同，不可互相比較）</caption>
      <thead><tr><th scope="col">指標</th><th scope="col">現值</th><th scope="col">前值</th><th scope="col">方向</th></tr></thead>
      <tbody>{trends.map((entry) => <tr key={entry.key}><th scope="row">{entry.label}</th><td>{entry.current}</td><td>{entry.previous}</td><td>{entry.direction}</td></tr>)}</tbody>
    </table>
  );
}
