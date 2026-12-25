import { useState } from 'react';
import type { FlowReviewChange } from '../../hooks/useMonthlyFlowReview';
import { parseInstant, toHongKongIso } from '../../lib/reportV2/period.js';
import { accountLabel, flowStatusLabels, formatAmount, formatHongKongTime, NOT_AVAILABLE } from '../../lib/reportV2/present.js';
import type { FlowAnnotation, FlowClassification, FlowConfirmationEvidence, FlowReviewHistoryEntry, MonthlyFlowReviewView } from '../../types/reportV2';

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
        來源：{record.source}{record.note ? `｜備註：${record.note}` : ''}{record.inheritedAnnotation ? '｜沿用相鄰月份的註明' : record.annotated ? '｜已有註明' : ''}
      </p>
      <div className="flow-review-fields">
        <label className="form-field">
          <span>性質</span>
          <select value={draft.classification ?? ''} disabled={busy} onChange={(event) => setDraft((current) => ({ ...current, classification: (event.target.value || null) as FlowAnnotation['classification'], incomeKind: null, incomeTicker: null }))}>
            <option value="">按原始類型判斷</option>
            {flowClassificationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        {(draft.classification ?? record.classification) === 'income' ? (
          <label className="form-field">
            <span>收益種類</span>
            <select value={draft.incomeKind ?? ''} disabled={busy} onChange={(event) => setDraft((current) => ({ ...current, incomeKind: (event.target.value || null) as FlowAnnotation['incomeKind'], incomeTicker: null }))}>
              <option value="">不詳</option><option value="dividend">股息</option><option value="interest">利息</option>
            </select>
          </label>
        ) : null}
        {draft.incomeKind === 'dividend' ? (
          <label className="form-field">
            <span>派息證券代號</span>
            <input value={draft.incomeTicker ?? ''} maxLength={20} disabled={busy} placeholder="留空則不分配至個別資產" onChange={(event) => set('incomeTicker', event.target.value.trim())} />
          </label>
        ) : null}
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
        {record.currency && record.currency.toUpperCase() !== 'HKD' ? (
          <>
            <label className="form-field">
              <span>入帳匯率（一{record.currency}兌港元）</span>
              <input type="number" min="0" step="any" value={draft.fxRateToHKD ?? ''} disabled={busy}
                placeholder={record.fxRateToHKD ? String(record.fxRateToHKD) : '按結單填寫'} onChange={(event) => set('fxRateToHKD', event.target.value)} />
            </label>
            <label className="form-field">
              <span>匯率來源</span>
              <input value={draft.fxRateSource ?? ''} maxLength={80} disabled={busy} placeholder="例如銀行入帳通知" onChange={(event) => set('fxRateSource', event.target.value)} />
            </label>
            <label className="form-field">
              <span>匯率日期</span>
              <input type="date" value={draft.fxRateDate ?? ''} disabled={busy} onChange={(event) => set('fxRateDate', event.target.value)} />
            </label>
          </>
        ) : null}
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

const actionLabels: Record<FlowReviewHistoryEntry['action'], string> = {
  annotate: '改動註明', confirm: '確認流水', unconfirm: '取消確認', invalidate: '生成月報時發現資料已改動',
};
const rateSourceLabels = { fixed_hkd: '固定', record: '紀錄明載', snapshot_of_date: '當日快照', missing: '沒有來源' };
const rateSourceText = ({ fxSource, fxEvidence }: FlowConfirmationEvidence['records'][number]) =>
  [rateSourceLabels[fxSource], fxEvidence?.source, fxEvidence?.date].filter(Boolean).join('，');
const evidenceText = (evidence: FlowConfirmationEvidence | undefined) => evidence
  ? `外部淨入金 ${formatAmount(evidence.netExternalHKD, 'HKD', { sign: true })}（${evidence.records
      .map((record) => `${record.date} ${formatAmount(record.amountLocal, record.currency, { sign: true })}${record.currency !== 'HKD' ? `，匯率 ${record.fxRate ?? NOT_AVAILABLE}（${rateSourceText(record)}）` : ''}`)
      .join('；') || '沒有流水'}）`
  : '當時沒有保存明細';
const timeText = (value: string) => {
  const at = parseInstant(value);
  return at === null ? value : formatHongKongTime(toHongKongIso(at));
};

/** 每次確認、改動及失效的紀錄，只增不改。 */
function ReviewHistory({ entries }: { entries: FlowReviewHistoryEntry[] }) {
  return (
    <details className="flow-review-history">
      <summary>核對歷史（{entries.length} 次）</summary>
      <ul className="report-v2-limitations">
        {entries.map((entry) => (
          <li key={entry.version} data-history={entry.version}>
            第 {entry.version} 次｜{timeText(entry.at)}｜{actionLabels[entry.action]}
            {entry.accountSource ? `｜${accountLabel(entry.accountSource)}` : ''}
            {entry.action === 'confirm' && entry.confirmation ? `｜${evidenceText(entry.confirmation.evidence)}` : ''}
            {entry.invalidated.map((item) => (
              <div key={item.accountSource}>
                {accountLabel(item.accountSource)}於 {timeText(item.confirmedAt)} 的確認已失效｜當時：{evidenceText(item.evidence)}｜改動後：{evidenceText(item.current)}
              </div>
            ))}
          </li>
        ))}
      </ul>
    </details>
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
      {view?.reportOutdated ? (
        <p className="status-message status-message-warning" role="status">
          已保存的第 {view.latestReportRevision} 版月報之後，流水、匯率、快照或確認狀況有改動。舊版本保留不變，請核對後重新生成新版本。
        </p>
      ) : null}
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
                  initial={view.review.annotations[record.id] ?? record.inheritedAnnotation ?? {}}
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
                    <span className="table-hint">{count} 筆流水｜{confirmed ? '已確認' : outdated ? '原有確認已失效，須重新核對' : '未確認'}</span>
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
          {view.history?.length ? <ReviewHistory entries={view.history} /> : null}
        </>
      )}
    </section>
  );
}
