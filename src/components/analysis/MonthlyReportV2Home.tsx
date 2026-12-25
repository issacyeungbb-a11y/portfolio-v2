import type { ReportHome } from '../../lib/reportV2/home.js';
import { HOME_FOLLOW_UPS, type FollowUp, type HomeTag } from '../../lib/reportV2/home.js';

export const StatusTag = ({ tag }: { tag: HomeTag }) => <span className={`report-v2-tag tone-${tag.tone}`}>{tag.text}</span>;

export function FollowUpList({ items, onJump }: { items: FollowUp[]; onJump: (block: string) => void }) {
  if (!items.length) return <p className="table-hint">沒有待跟進事項。</p>;
  return (
    <ol className="report-v2-follow-ups">
      {items.map((entry) => (
        <li key={entry.key} data-follow-up={entry.key}>
          <button type="button" onClick={() => onJump(entry.block)}>
            <StatusTag tag={entry.tag} />
            <strong>{entry.text}</strong>
            <span className="report-v2-jump">第 {entry.block} 區 ›</span>
            {entry.note ? <small>{entry.note}</small> : null}
          </button>
        </li>
      ))}
    </ol>
  );
}

const arrows = { up: '▲', down: '▼' };

/** 首頁：一分鐘內掌握盈虧、優先跟進及風險。全部為系統計算結果。 */
export function MonthlyReportV2Home({ home, onJump }: { home: ReportHome; onJump: (block: string) => void }) {
  const more = home.followUps.length - HOME_FOLLOW_UPS;
  return (
    <div className="report-v2-home" data-testid="report-home">
      <ul className="report-v2-tags" aria-label="資料狀態">{home.tags.map((tag) => <li key={tag.text}><StatusTag tag={tag} /></li>)}</ul>
      <p className="report-v2-lead" data-testid="home-summary">{home.summary}</p>
      <dl className="report-v2-tiles">
        {home.tiles.map((tile) => (
          <div key={tile.key} data-tile={tile.key} className={tile.key === 'result' && tile.direction ? `is-${tile.direction}` : undefined}>
            <dt>{tile.label}</dt>
            <dd>
              <strong>{tile.direction ? <i aria-hidden="true">{arrows[tile.direction]} </i> : null}{tile.value}</strong>
              <span>{tile.detail}</span>
              {tile.note ? <span>{tile.note}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
      <div className="report-v2-home-columns">
        <section aria-labelledby="home-follow-ups">
          <h4 id="home-follow-ups">優先跟進</h4>
          <FollowUpList items={home.followUps.slice(0, HOME_FOLLOW_UPS)} onJump={onJump} />
          {more > 0 ? <button type="button" className="report-v2-link" onClick={() => onJump('11')}>另有 {more} 項，見第 11 區</button> : null}
        </section>
        <section aria-labelledby="home-risks">
          <h4 id="home-risks">風險實況</h4>
          <ul className="report-v2-risks">
            {home.risks.map((entry) => (
              <li key={entry.key} data-risk={entry.key}>
                <span className="report-v2-risk-label">{entry.label}</span>
                <StatusTag tag={entry.tag} />
                <strong>{entry.value}</strong>
                {entry.note ? <small>{entry.note}</small> : null}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
