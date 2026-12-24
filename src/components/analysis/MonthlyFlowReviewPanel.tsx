import { useState } from 'react';
import type { FlowReviewChange } from '../../hooks/useMonthlyFlowReview';
import { accountLabel, flowStatusLabels, formatAmount, NOT_AVAILABLE } from '../../lib/reportV2/present.js';
import type { FlowAnnotation, FlowClassification, MonthlyFlowReviewView } from '../../types/reportV2';

interface MonthlyFlowReviewPanelProps {
  view: MonthlyFlowReviewView | null;
  busy: boolean;
  error: string | null;
  onReload: () => void;
  onChange: (change: FlowReviewChange) => void;
}

export const flowClassificationOptions: Array<{ value: FlowClassification; label: string }> = [
  { value: 'external', label: '外部資金' },
  { value: 'internal_transfer', label: '帳戶互轉' },
  { value: 'fee', label: '手續費' },
  { value: 'borrowing', label: '借款或還款' },
  { value: 'income', label: '股息或利息' },
  { value: 'valuation_adjustment', label: '估值調整' },
];
const typeLabels: Record<string, string> = { deposit: '入金', withdrawal: '提款', adjustment: '調整' };

function RecordRow({ record, initial, busy, onSave }: {
  record: MonthlyFlowReviewView['records'][number]; initial: FlowAnnotation; busy: boolean; onSave: (annotation: FlowAnnotation) => void;
}) {
  const [draft, setDraft] = useState<FlowAnnotation>(initial);
  const set = (key: keyof FlowAnnotation, value: string) => setDraft((current) => ({ ...current, [key]: value || null }));
  const needsAmount = record.amount === null;
  return (
    <li className="flow-review-record" data-record={record.id}>
      <div className="flow-review-record-head">
        <strong>{record.date ?? '沒有日期'}｜{accountLabel(record.accountSource)}｜{typeLabels[record.type] ?? record.type}</strong>
        <span>{needsAmount ? NOT_AVAILABLE : formatAmount(String(record.amount), record.currency || '幣別不詳')}</span>
      </div>
      <p className="table-hint">
        來源：{record.source}{record.note ? `｜備註：${record.note}` : ''}{record.annotated ? '｜已有註明' : ''}
      </p>
      <div className="flow-review-fields">
        <label className="form-field">
          <span>性質</span>
          <select value={draft.classification ?? ''} disabled={busy} onChange={(event) => set('classification', event.target.value)}>
            <option value="">按原始類型判斷</option>
            {flowClassificationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="form-field">
          <span>生效時間（香港）</span>
          <input
            type="datetime-local" value={draft.effectiveAt?.slice(0, 16) ?? ''} disabled={busy}
            onChange={(event) => set('effectiveAt', event.target.value ? `${event.target.value}:00+08:00` : '')}
          />
        </label>
        <label className="form-field">
          <span>轉帳配對編號</span>
          <input value={draft.transferGroupId ?? ''} disabled={busy} placeholder="轉出及轉入填相同編號" onChange={(event) => set('transferGroupId', event.target.value.trim())} />
        </label>
        {needsAmount ? (
          <label className="form-field">
            <span>當時港元價值</span>
            <input type="number" min="0" step="any" value={draft.amountHKD ?? ''} disabled={busy} onChange={(event) => set('amountHKD', event.target.value)} />
          </label>
        ) : null}
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => onSave(draft)}>儲存註明</button>
      </div>
    </li>
  );
}

/** 逐帳戶核對某月份的資金流水；所有註明另行保存，原始流水不變。 */
export function MonthlyFlowReviewPanel({ view, busy, error, onReload, onChange }: MonthlyFlowReviewPanelProps) {
  const flows = view?.facts.flows;
  const issues = view?.facts.quality.issues.filter((issue) => issue.area === 'flows' && issue.severity !== 'info') ?? [];
  return (
    <section className="card flow-review-panel" aria-busy={busy}>
      <div className="section-heading">
        <div>
          <h2>{view ? `${view.label}資金流水核對` : '資金流水核對'}</h2>
          <p className="table-hint">所有帳戶確認後，月報才會列出投資損益及回報率。這裡的註明另行保存，不會改寫原始流水。</p>
        </div>
        {flows ? <span className="chip chip-soft">{flowStatusLabels[flows.status]}</span> : null}
      </div>
      {error ? <p className="status-message status-message-error" role="alert">{error}</p> : null}
      {!view ? (
        <p className="status-message">{busy ? '讀取中…' : '未有資料。'} <button className="button button-secondary" type="button" disabled={busy} onClick={onReload}>重新讀取</button></p>
      ) : (
        <>
          {issues.length > 0 ? (
            <ul className="report-v2-limitations">
              {issues.map((issue, index) => (
                <li key={index}>
                  {issue.message}
                  {issue.accountSource ? `｜帳戶：${accountLabel(issue.accountSource)}` : ''}
                  {issue.date ? `｜日期：${issue.date}` : ''}
                  {issue.amountHKD ? `｜涉及 ${formatAmount(issue.amountHKD, 'HKD', { sign: true })}` : ''}
                </li>
              ))}
            </ul>
          ) : null}
          <h3>流水紀錄（{view.records.length} 筆）</h3>
          {view.records.length > 0 ? (
            <ul className="flow-review-records">
              {view.records.map((record) => (
                <RecordRow
                  key={`${record.source}|${record.id}|${view.review.version}`} record={record} busy={busy}
                  initial={view.review.annotations[record.id] ?? {}}
                  onSave={(annotation) => onChange({ action: 'annotate', recordId: record.id, annotation })}
                />
              ))}
            </ul>
          ) : <p className="status-message">本月沒有流水紀錄。沒有紀錄不等於沒有出入金，仍須逐一確認。</p>}
          <h3>逐一確認帳戶</h3>
          <ul className="flow-review-accounts">
            {flows!.requiredAccounts.map((account) => {
              const confirmed = flows!.confirmedAccounts.includes(account);
              const outdated = !confirmed && view.review.confirmations.some((entry) => entry.accountSource === account);
              const count = view.records.filter((record) => record.accountSource === account).length;
              return (
                <li key={account} data-account={account}>
                  <div>
                    <strong>{accountLabel(account)}</strong>
                    <span className="table-hint">{count} 筆流水｜{confirmed ? '已確認' : outdated ? '確認後有改動，須重新核對' : '未確認'}</span>
                  </div>
                  {confirmed ? (
                    <button className="button button-secondary" type="button" disabled={busy} onClick={() => onChange({ action: 'unconfirm', accountSource: account })}>取消確認</button>
                  ) : (
                    <button className="button button-primary" type="button" disabled={busy}
                      onClick={() => onChange({ action: 'confirm', accountSource: account, digest: flows!.digestByAccount[account] })}>
                      {count > 0 ? '確認流水齊全及正確' : '確認本月沒有出入金'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
