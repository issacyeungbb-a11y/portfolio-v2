import { buildFactCatalog } from "./narrative.js";
import { policyWeights } from "./presentPhase2.js";
import { defenceFormula, metricLabel, ruleLimit, shockLabel } from "./presentPhase3.js";
import { settleRules } from "./ruleStatus.js";
import { readSavedReport } from "./savedReport.js";
const MAX_LINES = 60;
function settingsOf(facts) {
  const { benchmarks, stress } = facts;
  const risk = facts.risk?.status === "available" ? facts.risk : null;
  const policy = risk?.defence.policy;
  return [
    { group: "rule", entries: risk && risk.rules.map((rule) => ({
      id: `rule-${rule.ruleId}`,
      label: `${metricLabel(rule.metric)}\u7684\u8B66\u6212\u7DDA\u8A2D\u5B9A`,
      text: `\u7B2C ${rule.version} \u7248\uFF1A${metricLabel(rule.metric)}${ruleLimit(rule)}\uFF0C${rule.effectiveFrom} \u8D77\u751F\u6548${rule.confirmed ? "" : "\uFF0C\u672A\u78BA\u8A8D"}`
    })) },
    { group: "defence", entries: policy ? policy.status === "not_configured" ? [] : [{ id: "defence", label: "\u9632\u5B88\u6DE8\u984D\u7684\u8A08\u7B97\u653F\u7B56", text: `\u7B2C ${policy.version} \u7248\uFF1A${defenceFormula(policy)}${policy.status === "applied" ? "" : "\uFF0C\u672A\u78BA\u8A8D"}` }] : null },
    { group: "policy", entries: benchmarks ? benchmarks.policy.version === null ? [] : [{ id: "policy", label: "\u653F\u7B56\u7D44\u5408", text: `\u7B2C ${benchmarks.policy.version} \u7248${benchmarks.policy.components.length ? `\uFF1A${policyWeights(benchmarks.policy)}` : ""}` }] : null },
    { group: "stress", entries: risk && stress ? stress.scenarios.map((entry) => ({ id: `stress-${entry.id}`, label: `${entry.name}\u7684\u5047\u8A2D`, text: entry.shocks.map(shockLabel).join("\u3001") })) : null },
    { group: "loans", entries: risk && (risk.defence.loans.length ? [{ id: "loans", label: "\u5DF2\u767B\u8A18\u7684\u501F\u8CB8\u689D\u6B3E", text: risk.defence.loans.map((loan) => `${loan.currency} ${loan.principal}\uFF0C${loan.dueDate === null ? "\u6C92\u6709\u56FA\u5B9A\u9084\u6B3E\u671F" : `${loan.dueDate} \u5230\u671F`}`).join("\uFF1B") }] : []) }
  ];
}
function settingLines(before, after) {
  const next = settingsOf(after);
  return settingsOf(before).flatMap(({ entries: left }, index) => {
    const right = next[index].entries;
    return [...new Set([...left ?? [], ...right ?? []].map((entry) => entry.id))].flatMap((id) => {
      const [old, now] = [left?.find((entry) => entry.id === id), right?.find((entry) => entry.id === id)];
      if (old?.text === now?.text) return [];
      return [{ id: `settings.${id}`, label: (now ?? old).label, before: old?.text ?? (left ? "\u6C92\u6709\u6B64\u9805" : "\u6B77\u53F2\u672A\u4FDD\u5B58"), after: now?.text ?? (right ? "\u672C\u7248\u6C92\u6709\u6B64\u9805" : "\u672C\u7248\u8CC7\u6599\u4E0D\u8DB3\uFF0C\u672A\u80FD\u5217\u51FA") }];
    });
  });
}
function buildChanges(previousId, before, after) {
  const safe = readSavedReport(before, {}).facts;
  const [left, right] = [buildFactCatalog(safe, "HKD"), buildFactCatalog(after, "HKD")];
  const groupOf = (id) => id.split(".")[0];
  const savedGroups = new Set([...left.byId.keys()].map(groupOf));
  const ignored = (id) => groupOf(id) === "topHoldings" || id.startsWith("macro.attempts") || id.endsWith(".note");
  const lines = [...settingLines(safe, after), ...[.../* @__PURE__ */ new Set([...left.byId.keys(), ...right.byId.keys()])].filter((id) => !ignored(id)).flatMap((id) => {
    const [old, next] = [left.byId.get(id), right.byId.get(id)];
    if (old && next && old.text === next.text) return [];
    return [{ id, label: (next ?? old).label, before: old?.text ?? (savedGroups.has(groupOf(id)) ? "\u6C92\u6709\u6B64\u9805" : "\u6B77\u53F2\u672A\u4FDD\u5B58"), after: next?.text ?? "\u672C\u7248\u6C92\u6709\u6B64\u9805" }];
  })];
  const reasons = [
    before.inputs.inputDigest !== after.inputs.inputDigest && before.algorithmVersion === after.algorithmVersion ? "\u8CC7\u7522\u3001\u6D41\u6C34\u3001\u8A2D\u5B9A\u6216\u5E02\u5834\u8CC7\u6599\u6709\u6539\u8B8A" : "",
    before.algorithmVersion !== after.algorithmVersion ? `\u8A08\u7B97\u7248\u672C\u7531 ${before.algorithmVersion} \u6539\u70BA ${after.algorithmVersion}` : "",
    before.policyVersion !== after.policyVersion ? "\u653F\u7B56\u7248\u672C\u6709\u6539\u8B8A" : "",
    before.inputs.contextDigest !== after.inputs.contextDigest && before.inputs.contextDigest !== void 0 ? "\u8B49\u64DA\u3001\u7814\u7A76\u6216\u8DDF\u9032\u9805\u76EE\u6709\u6539\u8B8A" : "",
    before.narrative && !["validated", "plain"].includes(before.narrative.status) ? "\u88DC\u56DE\u4E0A\u4E00\u7248\u672A\u751F\u6210\u7684\u6B63\u6587" : ""
  ].filter(Boolean);
  return { previousId, previousRevision: before.revision ?? 0, reasons: reasons.length ? reasons : ["\u91CD\u65B0\u751F\u6210"], lines: lines.slice(0, MAX_LINES), omitted: Math.max(0, lines.length - MAX_LINES) };
}
function previewChanges(previousId, saved, current) {
  const comparable = (facts) => ({ ...facts, evidence: void 0, research: void 0, actions: void 0, narrative: void 0, changes: void 0, inputs: { ...facts.inputs, contextDigest: void 0 } });
  return buildChanges(previousId, comparable(saved), comparable(settleRules(current, [saved])));
}
export {
  buildChanges,
  previewChanges
};
