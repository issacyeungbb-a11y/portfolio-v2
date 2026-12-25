import { EXECUTION_SOURCE_MAX_LENGTH, executionTimeZones } from '../../lib/portfolio/tradeExecution';

export interface TradeExecutionDraft { localTime: string; timeZone: string; source: string }

/** 三個選填欄位；留空即維持不詳，不會自動填寫。 */
export function TradeExecutionFields({ draft, disabled, onChange }: {
  draft: TradeExecutionDraft; disabled: boolean; onChange: (field: keyof TradeExecutionDraft, value: string) => void;
}) {
  return (
    <>
      <label className="form-field">
        <span>成交時間（選填，按結單）</span>
        <input type="datetime-local" step="1" value={draft.localTime} disabled={disabled} onChange={(event) => onChange('localTime', event.target.value)} />
      </label>
      <label className="form-field">
        <span>成交時區（選填）</span>
        <select value={draft.timeZone} disabled={disabled} onChange={(event) => onChange('timeZone', event.target.value)}>
          <option value="">未填寫</option>
          {executionTimeZones.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <label className="form-field">
        <span>成交資料來源（選填）</span>
        <input value={draft.source} maxLength={EXECUTION_SOURCE_MAX_LENGTH} placeholder="例如券商成交單" disabled={disabled} onChange={(event) => onChange('source', event.target.value)} />
      </label>
    </>
  );
}
