import type { ReportFactsV2, ReportV2Issue } from '../../types/reportV2';
import type { RuleResult } from '../../types/reportV2Phase3';
import type { ActionStatus, ActionThreshold, ActionUpdate, ReportV2Actions, ReportV2Evidence, TrackedAction, UserAction } from '../../types/reportV2Phase4';
import { compareTime, macroAttributionAllowed } from './evidence.js';
import { buildMonthPeriod, shiftMonth } from './period.js';
import { formatRatio } from './present.js';
import { formatFactor, metricLabel, ruleLimit } from './presentPhase3.js';
import { actionText } from './presentPhase4.js';
import { renderText } from './narrative.js';

/** 沒有核准門檻的文字建議，連續三個月沒有新證據或使用者註明，便列為已失效。 */
const SUGGESTION_MONTHS = 3;
const RESOLVED: ActionStatus[] = ['handled', 'expired'];

export interface PreviousReport {
  monthKey: string;
  id: string;
  /** 只有舊版月報時為 null。 */
  facts: ReportFactsV2 | null;
  /** 上月最新而有正文的版本；最新版本如只有數據，建議原文仍取自此版。 */
  narrative?: ReportFactsV2 | null;
}

const thresholdOf = (rule: RuleResult): ActionThreshold => ({
  ruleId: rule.ruleId, value: String(rule.threshold), comparator: rule.comparator, version: rule.version, effectiveFrom: rule.effectiveFrom, reason: rule.reason, text: ruleLimit(rule),
});
const observedText = (rule: RuleResult) => (rule.observed === null ? null : rule.denominator === null ? formatFactor(rule.observed) : formatRatio(rule.observed, {}));
const sameLimit = (left: ActionThreshold, right: ActionThreshold) => left.value === right.value && left.comparator === right.comparator && left.text === right.text;

/** 上月的文字建議如已引用警戒線或證據，會由相應項目追蹤，不另立重複項目。 */
function suggestionsOf(previous: PreviousReport): Array<{ id: string; text: string; evidence: string[] }> {
  const source = previous.narrative ?? previous.facts;
  const content = source?.narrative?.content;
  if (!source || source.narrative?.status !== 'validated' || !content) return [];
  return content.actions.flatMap((entry, index) => (entry.factIds.some((id) => id.startsWith('riskRules.') || id.startsWith('tracking.')) ? []
    : [{ id: `suggestion:${previous.monthKey}:${index + 1}`, text: renderText(entry.text, source, 'HKD'), evidence: entry.evidenceIds }]));
}

/**
 * 延續上月的跟進項目，並按本月的警戒線、資料限制及證據更新狀態。
 * 門檻只取自使用者已核准的政策；「已處理」只可由使用者註明，持倉變化不會被當作採納建議。
 */
export function buildActions(input: {
  facts: ReportFactsV2; evidence: ReportV2Evidence | null; previous: PreviousReport | null; updates?: ActionUpdate[]; userActions?: UserAction[];
}): ReportV2Actions {
  const { facts, evidence, previous } = input;
  const month = facts.period.monthKey;
  const nextCheck = buildMonthPeriod(shiftMonth(month, 1)).lastDate;
  const adjacent = previous?.monthKey === shiftMonth(month, -1);
  const earlier = new Map((previous?.facts?.actions?.items ?? []).map((entry) => [entry.id, entry]));
  const updates = new Map<string, ActionUpdate>();
  for (const update of [...(input.updates ?? [])].sort((left, right) => compareTime(left.recordedAt, right.recordedAt))) {
    if (update.monthKey <= month) updates.set(update.actionId, update);
  }
  const make = (fields: Pick<TrackedAction, 'id' | 'kind' | 'text' | 'status'> & Partial<TrackedAction>): TrackedAction => {
    const before = earlier.get(fields.id);
    // 待觸發的警戒線並非未解決事項；其後再觸發時重新起計。
    const open = before && !RESOLVED.includes(before.status) && !(before.kind === 'rule' && before.status === 'pending') && !(fields.kind === 'rule' && fields.status === 'pending');
    const update = updates.get(fields.id);
    // 原文不變；現況文字與原文不同時才另外保存。
    const { currentText = fields.text, ...rest } = fields;
    const text = before?.text ?? fields.text;
    return {
      firstMonth: open ? before.firstMonth : month, months: open ? before.months + (adjacent ? 1 : 0) : 1,
      observed: null, threshold: null, thresholdChange: null, release: null, dueDate: nextCheck, outcome: null, blocker: null, evidence: [],
      // 警戒線及資料限制逐月重新判定，註明只適用於該月；文字及自訂項目則一直有效。
      confirmation: update && update.status !== 'reopened' && (update.monthKey === month || fields.kind === 'suggestion' || fields.kind === 'user') ? { status: update.status, outcome: update.outcome, evidence: update.evidence, recordedAt: update.recordedAt } : null,
      ...rest, text, ...(currentText === text ? {} : { currentText }),
    };
  };
  const items: TrackedAction[] = [];

  // 警戒線：觀察值及狀態由程式判定，示例未經確認，不列入追蹤。
  const rules = (facts.risk?.rules ?? []).filter((rule) => rule.confirmed);
  for (const rule of rules) {
    const id = `rule:${rule.ruleId}`;
    const before = earlier.get(id)?.threshold ?? null;
    const current = thresholdOf(rule);
    const changed = before !== null && !sameLimit(before, current);
    // 版本沒有更新而門檻不同，屬未經批准的改寫：保留原值，不作判斷。
    const unapproved = changed && current.version <= before.version;
    const status: ActionStatus = unapproved || rule.status === 'unavailable' ? 'insufficient' : rule.status === 'triggered' ? 'triggered' : 'pending';
    const cleared = earlier.get(id)?.status === 'triggered' && status === 'pending';
    items.push(make({
      id, kind: 'rule', text: `監察${metricLabel(rule.metric)}：${(unapproved ? before : current).text}`, status, observed: observedText(rule), threshold: unapproved ? before : current,
      thresholdChange: changed && !unapproved ? { from: before, to: current } : null, release: rule.release,
      outcome: cleared ? '本月觀察值已不符合觸發條件；這只反映數值改變，不代表曾按建議行動' : null,
      blocker: unapproved ? '門檻與已核准的同一版本不符，沿用原值並停止判斷' : rule.status === 'unavailable' ? '資料不足，未能與門檻比較' : status === 'triggered' ? '仍在觸發範圍，尚未符合解除條件' : null,
    }));
  }
  for (const before of earlier.values()) {
    if (before.kind !== 'rule' || RESOLVED.includes(before.status) || items.some((entry) => entry.id === before.id)) continue;
    // 風險資料未能計算時，不可把仍然有效的警戒線當作已停用。
    const unknown = facts.risk?.status !== 'available';
    items.push(make({ ...before, currentText: actionText(before), status: unknown ? 'insufficient' : 'expired', observed: null, dueDate: unknown ? nextCheck : null, confirmation: null, thresholdChange: null,
      outcome: unknown ? null : '這條警戒線已由使用者停用或不再生效', blocker: unknown ? '本月未能計算風險，沒有觀察值' : null, firstMonth: before.firstMonth, months: before.months + (adjacent ? 1 : 0) }));
  }

  // 資料限制：同類只列一項；下月沒有再出現只代表本月沒有同類限制。
  const issues = new Map<string, ReportV2Issue[]>();
  for (const issue of facts.quality.issues) if (issue.severity !== 'info') issues.set(issue.code, [...(issues.get(issue.code) ?? []), issue]);
  for (const [code, list] of issues) {
    items.push(make({ id: `data:${code}`, kind: 'data', text: `修復資料限制：${list[0].message}`, status: 'insufficient', observed: `本月 ${list.length} 項`,
      blocker: earlier.get(`data:${code}`)?.text.endsWith(list[0].message) === false ? `現況：${list[0].message}` : '尚未修復' }));
  }
  if (evidence && evidence.scopes.some((entry) => entry.status === 'missing')) {
    items.push(make({ id: 'macro:missing', kind: 'macro', text: '重試本月宏觀資料', status: 'insufficient', observed: `已取得 ${evidence.scopes.filter((entry) => entry.status === 'available').length}／${evidence.scopes.length} 個範圍`,
      blocker: macroAttributionAllowed(evidence) ? '部分範圍沒有截止前已公佈的證據' : '沒有任何截止前已公佈的宏觀證據，市場歸因停用' }));
  }
  for (const before of earlier.values()) {
    if ((before.kind !== 'data' && before.kind !== 'macro') || RESOLVED.includes(before.status) || items.some((entry) => entry.id === before.id)) continue;
    if (before.kind === 'macro' && !evidence) continue;
    items.push(make({ ...before, currentText: actionText(before), status: 'expired', observed: null, dueDate: null, blocker: null, thresholdChange: null, confirmation: null, outcome: '本月沒有再出現同類限制；上月是否已修復，以該月最新版本為準' }));
  }

  // 文字建議及使用者自行新增的項目：沒有核准門檻，系統不作自動判斷。
  const manual = [
    ...(previous ? suggestionsOf(previous) : []).map((entry) => ({ ...entry, kind: 'suggestion' as const, firstMonth: previous!.monthKey, dueDate: nextCheck })),
    ...[...earlier.values()].filter((entry) => entry.kind === 'suggestion' && !RESOLVED.includes(entry.status)),
    ...(input.userActions ?? []).filter((entry) => entry.monthKey <= month && (updates.get(`user:${entry.id}`)?.status === 'reopened' || !RESOLVED.includes(earlier.get(`user:${entry.id}`)?.status ?? 'pending')))
      .map((entry) => ({ id: `user:${entry.id}`, kind: 'user' as const, text: entry.text, firstMonth: entry.monthKey, dueDate: entry.dueDate, evidence: [] })),
  ];
  for (const entry of new Map(manual.map((item) => [item.id, item])).values()) {
    const update = updates.get(entry.id);
    const months = monthsBetween(entry.firstMonth, month) + 1;
    const stale = entry.kind === 'suggestion' && months > SUGGESTION_MONTHS;
    const decided = update && update.status !== 'reopened' ? update.status : null;
    const overdue = entry.dueDate !== null && entry.dueDate <= facts.period.lastDate;
    items.push(make({
      id: entry.id, kind: entry.kind, text: entry.text, firstMonth: entry.firstMonth, months, evidence: entry.evidence, dueDate: entry.kind === 'suggestion' ? nextCheck : entry.dueDate,
      status: decided ?? (stale ? 'expired' : entry.kind === 'user' ? 'pending' : 'insufficient'),
      outcome: decided ? '使用者已註明結果' : stale ? '連續三個月沒有新證據或使用者註明' : null,
      blocker: decided || stale ? null : `${overdue && entry.kind === 'user' ? '已過期限；' : ''}沒有已核准門檻，須由使用者註明結果`,
    }));
  }
  const rank: Record<ActionStatus, number> = { triggered: 0, insufficient: 1, pending: 2, handled: 3, expired: 4 };
  return {
    history: !previous ? 'missing' : previous.facts?.actions ? 'available' : 'not_saved', previousMonth: previous?.monthKey ?? null, previousReportId: previous?.id ?? null,
    items: items.sort((left, right) => rank[left.status] - rank[right.status] || left.id.localeCompare(right.id)),
  };
}

const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
