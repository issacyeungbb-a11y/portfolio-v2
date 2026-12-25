import type { FlowConfirmation, FlowConfirmationEvidence, InvalidatedConfirmation, ReportV2Flows } from '../../types/reportV2';
import { parseDecimal, sum, toText, ZERO } from './decimal.js';

/** 保存確認當刻的證據：每筆流水的金額、匯率、來源及時間。 */
export function evidenceOf(flows: ReportV2Flows, accountSource: string): FlowConfirmationEvidence {
  const entries = flows.entries.filter((entry) => entry.accountSource === accountSource);
  return {
    netExternalHKD: toText(sum(entries.filter((entry) => entry.classification === 'external').map((entry) => parseDecimal(entry.amountHKD) ?? ZERO))),
    records: entries.map(({ id, date, effectiveAt, classification, amountLocal, currency, fxRate, fxSource, fxEvidence, amountHKD }) =>
      ({ id, date, effectiveAt, classification, amountLocal, currency, fxRate, fxSource, ...(fxEvidence ? { fxEvidence } : {}), amountHKD })),
  };
}

/** 找出摘要不再相符的確認並標示失效；每次失效只記錄一次。 */
export function markInvalidated(confirmations: FlowConfirmation[], flows: ReportV2Flows, at: string) {
  const invalidated: InvalidatedConfirmation[] = [];
  const next = confirmations.map((entry) => {
    const digest = flows.digestByAccount[entry.accountSource];
    if (entry.invalidatedAt || digest === undefined || digest === entry.digest) return entry;
    const outdated = { ...entry, invalidatedAt: at };
    invalidated.push({ ...outdated, current: evidenceOf(flows, entry.accountSource) });
    return outdated;
  });
  return { confirmations: next, invalidated };
}
