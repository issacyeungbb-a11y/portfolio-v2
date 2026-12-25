import type { ReportV2Changes } from '../../types/reportV2Phase4';

interface RegenerationPreviewProps {
  label: string;
  /** 尚未算出時為空。 */
  changes: ReportV2Changes | null;
  error: string | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** 重新讀取最新資料並再計算差異；不會觸發生成。 */
  onRetry?: () => void;
}

/** 重新生成之前先列出數字差異；確認後另存新版本，舊版保留。 */
export function RegenerationPreview({ label, changes, error, busy, onConfirm, onCancel, onRetry }: RegenerationPreviewProps) {
  // 必須已成功列出差異，才可確認。
  const ready = !busy && !error && changes !== null;
  const total = changes ? changes.lines.length + changes.omitted : 0;
  return (
    <section className="card report-v2-regenerate" aria-labelledby="regenerate-title" data-testid="regeneration-preview">
      <h2 id="regenerate-title">重新生成{label}月報：差異預覽</h2>
      {error ? (
        <div role="alert">
          <p className="status-message status-message-error">未能列出差異：{error}</p>
          <p className="table-hint">未能核對差異之前不可生成新版本。現有月報沒有改動。</p>
        </div>
      )
        : !changes ? <p className="status-message" role="status">正在按最新資料計算差異……</p> : (
          <>
            <p role="status">{total ? `按最新資料重算，與已保存的第 ${changes.previousRevision} 版有 ${total} 項差異。` : `按最新資料重算，與已保存的第 ${changes.previousRevision} 版沒有數字差異。`}原因：{changes.reasons.join('；')}。</p>
            {total ? (
              <div className="report-holdings-table-shell" tabIndex={0} role="region" aria-label="重新生成差異表">
                <table className="report-holdings-table report-v2-narrow-table report-v2-table">
                  <thead><tr><th>項目</th><th>第 {changes.previousRevision} 版</th><th>最新計算</th></tr></thead>
                  <tbody>{changes.lines.map((line) => <tr key={line.id}><td><strong>{line.label}</strong></td><td data-label={`第 ${changes.previousRevision} 版`}>{line.before}</td><td data-label="最新計算">{line.after}</td></tr>)}</tbody>
                </table>
              </div>
            ) : null}
            {changes.omitted ? <p className="table-hint">另有 {changes.omitted} 項沒有列出。</p> : null}
          </>
        )}
      <p className="table-hint">金額以港元列示。宏觀證據、研究、跟進項目及正文須在生成時才更新，不包括在上列比較。確認後會另存新版本，現有版本保留不變。</p>
      <div className="analysis-report-actions">
        {error && onRetry ? <button className="button button-secondary" type="button" onClick={onRetry} disabled={busy}>重新讀取差異</button> : null}
        <button className="button button-secondary" type="button" onClick={onCancel}>取消</button>
        <button className="button button-primary" type="button" onClick={() => { if (ready) onConfirm(); }} disabled={!ready}>確認並另存新版本</button>
      </div>
    </section>
  );
}
