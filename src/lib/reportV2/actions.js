import { compareTime, macroAttributionAllowed } from "./evidence.js";
import { buildMonthPeriod, shiftMonth } from "./period.js";
import { formatRatio } from "./present.js";
import { formatFactor, metricLabel, ruleLimit } from "./presentPhase3.js";
import { actionText } from "./presentPhase4.js";
import { renderText } from "./narrative.js";
const SUGGESTION_MONTHS = 3;
const RESOLVED = ["handled", "expired"];
const thresholdOf = (rule) => ({
  ruleId: rule.ruleId,
  value: String(rule.threshold),
  comparator: rule.comparator,
  version: rule.version,
  effectiveFrom: rule.effectiveFrom,
  reason: rule.reason,
  text: ruleLimit(rule),
  metric: rule.metric,
  denominator: rule.denominator
});
const observedText = (rule) => rule.observed === null ? null : rule.denominator === null ? formatFactor(rule.observed) : formatRatio(rule.observed, {});
const sameThreshold = (left, right) => left.value === right.value && left.comparator === right.comparator && left.text === right.text;
function suggestionsOf(previous) {
  const source = previous.narrative ?? previous.facts;
  const content = source?.narrative?.content;
  if (!source || source.narrative?.status !== "validated" || !content) return [];
  return content.actions.flatMap((entry, index) => entry.factIds.some((id) => id.startsWith("riskRules.") || id.startsWith("tracking.")) ? [] : [{ id: `suggestion:${previous.monthKey}:${index + 1}`, text: renderText(entry.text, source, "HKD"), evidence: entry.evidenceIds }]);
}
function buildActions(input) {
  const { facts, evidence, previous } = input;
  const month = facts.period.monthKey;
  const nextCheck = buildMonthPeriod(shiftMonth(month, 1)).lastDate;
  const adjacent = previous?.monthKey === shiftMonth(month, -1);
  const earlier = new Map((previous?.facts?.actions?.items ?? []).map((entry) => [entry.id, entry]));
  const updates = /* @__PURE__ */ new Map();
  for (const update of [...input.updates ?? []].sort((left, right) => compareTime(left.recordedAt, right.recordedAt))) {
    if (update.monthKey <= month) updates.set(update.actionId, update);
  }
  const make = (fields) => {
    const before = earlier.get(fields.id);
    const open = before && !RESOLVED.includes(before.status) && !(before.kind === "rule" && before.status === "pending") && !(fields.kind === "rule" && fields.status === "pending");
    const update = updates.get(fields.id);
    const { currentText = fields.text, ...rest } = fields;
    const text = before?.text ?? fields.text;
    return {
      firstMonth: open ? before.firstMonth : month,
      months: open ? before.months + (adjacent ? 1 : 0) : 1,
      observed: null,
      threshold: null,
      thresholdChange: null,
      release: null,
      dueDate: nextCheck,
      outcome: null,
      blocker: null,
      evidence: [],
      // 警戒線及資料限制逐月重新判定，註明只適用於該月；文字及自訂項目則一直有效。
      confirmation: update && update.status !== "reopened" && (update.monthKey === month || fields.kind === "suggestion" || fields.kind === "user") ? { status: update.status, outcome: update.outcome, evidence: update.evidence, recordedAt: update.recordedAt } : null,
      ...rest,
      text,
      ...currentText === text ? {} : { currentText }
    };
  };
  const items = [];
  const rules = (facts.risk?.rules ?? []).filter((rule) => rule.confirmed);
  for (const rule of rules) {
    const id = `rule:${rule.ruleId}`;
    const before = earlier.get(id)?.threshold ?? null;
    const current = thresholdOf(rule);
    const changed = before !== null && !rule.conflict && !sameThreshold(before, current);
    const status = rule.status === "unavailable" ? "insufficient" : rule.status === "triggered" ? "triggered" : "pending";
    const cleared = earlier.get(id)?.status === "triggered" && status === "pending";
    items.push(make({
      id,
      kind: "rule",
      text: `\u76E3\u5BDF${metricLabel(rule.metric)}\uFF1A${current.text}`,
      status,
      observed: observedText(rule),
      threshold: current,
      thresholdChange: changed ? { from: before, to: current } : null,
      release: rule.release,
      outcome: cleared ? "\u672C\u6708\u89C0\u5BDF\u503C\u5DF2\u4E0D\u7B26\u5408\u89F8\u767C\u689D\u4EF6\uFF1B\u9019\u53EA\u53CD\u6620\u6578\u503C\u6539\u8B8A\uFF0C\u4E0D\u4EE3\u8868\u66FE\u6309\u5EFA\u8B70\u884C\u52D5" : null,
      blocker: rule.conflict ? "\u9580\u6ABB\u885D\u7A81\uFF1A\u540C\u4E00\u7248\u672C\u7684\u7D00\u9304\u8207\u5DF2\u6838\u51C6\u9580\u6ABB\u4E0D\u7B26\uFF0C\u6CBF\u7528\u539F\u503C\u4E26\u66AB\u505C\u5224\u65B7\uFF0C\u9808\u53E6\u7ACB\u65B0\u7248\u672C\u6279\u51C6" : rule.status === "unavailable" ? "\u8CC7\u6599\u4E0D\u8DB3\uFF0C\u672A\u80FD\u8207\u9580\u6ABB\u6BD4\u8F03" : status === "triggered" ? "\u4ECD\u5728\u89F8\u767C\u7BC4\u570D\uFF0C\u5C1A\u672A\u7B26\u5408\u89E3\u9664\u689D\u4EF6" : null
    }));
  }
  for (const before of earlier.values()) {
    if (before.kind !== "rule" || RESOLVED.includes(before.status) || items.some((entry) => entry.id === before.id)) continue;
    const unknown = facts.risk?.status !== "available";
    items.push(make({
      ...before,
      currentText: actionText(before),
      status: unknown ? "insufficient" : "expired",
      observed: null,
      dueDate: unknown ? nextCheck : null,
      confirmation: null,
      thresholdChange: null,
      outcome: unknown ? null : "\u9019\u689D\u8B66\u6212\u7DDA\u5DF2\u7531\u4F7F\u7528\u8005\u505C\u7528\u6216\u4E0D\u518D\u751F\u6548",
      blocker: unknown ? "\u672C\u6708\u672A\u80FD\u8A08\u7B97\u98A8\u96AA\uFF0C\u6C92\u6709\u89C0\u5BDF\u503C" : null,
      firstMonth: before.firstMonth,
      months: before.months + (adjacent ? 1 : 0)
    }));
  }
  const issues = /* @__PURE__ */ new Map();
  for (const issue of facts.quality.issues) if (issue.severity !== "info") issues.set(issue.code, [...issues.get(issue.code) ?? [], issue]);
  for (const [code, list] of issues) {
    items.push(make({
      id: `data:${code}`,
      kind: "data",
      text: `\u4FEE\u5FA9\u8CC7\u6599\u9650\u5236\uFF1A${list[0].message}`,
      status: "insufficient",
      observed: `\u672C\u6708 ${list.length} \u9805`,
      blocker: earlier.get(`data:${code}`)?.text.endsWith(list[0].message) === false ? `\u73FE\u6CC1\uFF1A${list[0].message}` : "\u5C1A\u672A\u4FEE\u5FA9"
    }));
  }
  if (evidence && evidence.scopes.some((entry) => entry.status === "missing")) {
    items.push(make({
      id: "macro:missing",
      kind: "macro",
      text: "\u91CD\u8A66\u672C\u6708\u5B8F\u89C0\u8CC7\u6599",
      status: "insufficient",
      observed: `\u5DF2\u53D6\u5F97 ${evidence.scopes.filter((entry) => entry.status === "available").length}\uFF0F${evidence.scopes.length} \u500B\u7BC4\u570D`,
      blocker: macroAttributionAllowed(evidence) ? "\u90E8\u5206\u7BC4\u570D\u6C92\u6709\u622A\u6B62\u524D\u5DF2\u516C\u4F48\u7684\u8B49\u64DA" : "\u6C92\u6709\u4EFB\u4F55\u622A\u6B62\u524D\u5DF2\u516C\u4F48\u7684\u5B8F\u89C0\u8B49\u64DA\uFF0C\u5E02\u5834\u6B78\u56E0\u505C\u7528"
    }));
  }
  for (const before of earlier.values()) {
    if (before.kind !== "data" && before.kind !== "macro" || RESOLVED.includes(before.status) || items.some((entry) => entry.id === before.id)) continue;
    if (before.kind === "macro" && !evidence) continue;
    items.push(make({ ...before, currentText: actionText(before), status: "expired", observed: null, dueDate: null, blocker: null, thresholdChange: null, confirmation: null, outcome: "\u672C\u6708\u6C92\u6709\u518D\u51FA\u73FE\u540C\u985E\u9650\u5236\uFF1B\u4E0A\u6708\u662F\u5426\u5DF2\u4FEE\u5FA9\uFF0C\u4EE5\u8A72\u6708\u6700\u65B0\u7248\u672C\u70BA\u6E96" }));
  }
  const manual = [
    ...(previous ? suggestionsOf(previous) : []).map((entry) => ({ ...entry, kind: "suggestion", firstMonth: previous.monthKey, dueDate: nextCheck })),
    ...[...earlier.values()].filter((entry) => entry.kind === "suggestion" && !RESOLVED.includes(entry.status)),
    ...(input.userActions ?? []).filter((entry) => entry.monthKey <= month && (updates.get(`user:${entry.id}`)?.status === "reopened" || !RESOLVED.includes(earlier.get(`user:${entry.id}`)?.status ?? "pending"))).map((entry) => ({ id: `user:${entry.id}`, kind: "user", text: entry.text, firstMonth: entry.monthKey, dueDate: entry.dueDate, evidence: [] }))
  ];
  for (const entry of new Map(manual.map((item) => [item.id, item])).values()) {
    const update = updates.get(entry.id);
    const months = monthsBetween(entry.firstMonth, month) + 1;
    const stale = entry.kind === "suggestion" && months > SUGGESTION_MONTHS;
    const decided = update && update.status !== "reopened" ? update.status : null;
    const overdue = entry.dueDate !== null && entry.dueDate <= facts.period.lastDate;
    items.push(make({
      id: entry.id,
      kind: entry.kind,
      text: entry.text,
      firstMonth: entry.firstMonth,
      months,
      evidence: entry.evidence,
      dueDate: entry.kind === "suggestion" ? nextCheck : entry.dueDate,
      status: decided ?? (stale ? "expired" : entry.kind === "user" ? "pending" : "insufficient"),
      outcome: decided ? "\u4F7F\u7528\u8005\u5DF2\u8A3B\u660E\u7D50\u679C" : stale ? "\u9023\u7E8C\u4E09\u500B\u6708\u6C92\u6709\u65B0\u8B49\u64DA\u6216\u4F7F\u7528\u8005\u8A3B\u660E" : null,
      blocker: decided || stale ? null : `${overdue && entry.kind === "user" ? "\u5DF2\u904E\u671F\u9650\uFF1B" : ""}\u6C92\u6709\u5DF2\u6838\u51C6\u9580\u6ABB\uFF0C\u9808\u7531\u4F7F\u7528\u8005\u8A3B\u660E\u7D50\u679C`
    }));
  }
  const rank = { triggered: 0, insufficient: 1, pending: 2, handled: 3, expired: 4 };
  return {
    history: !previous ? "missing" : previous.facts?.actions ? "available" : "not_saved",
    previousMonth: previous?.monthKey ?? null,
    previousReportId: previous?.id ?? null,
    items: items.sort((left, right) => rank[left.status] - rank[right.status] || left.id.localeCompare(right.id))
  };
}
const monthsBetween = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
export {
  buildActions
};
