import { buildFactCatalog } from "./narrative.js";
import { settleRules } from "./ruleStatus.js";
import { readSavedReport } from "./savedReport.js";
const MAX_LINES = 60;
function buildChanges(previousId, before, after) {
  const safe = readSavedReport(before, {}).facts;
  const [left, right] = [buildFactCatalog(safe, "HKD"), buildFactCatalog(after, "HKD")];
  const groupOf = (id) => id.split(".")[0];
  const savedGroups = new Set([...left.byId.keys()].map(groupOf));
  const ignored = (id) => groupOf(id) === "topHoldings" || id.startsWith("macro.attempts") || id.endsWith(".note");
  const lines = [.../* @__PURE__ */ new Set([...left.byId.keys(), ...right.byId.keys()])].filter((id) => !ignored(id)).flatMap((id) => {
    const [old, next] = [left.byId.get(id), right.byId.get(id)];
    if (old && next && old.text === next.text) return [];
    return [{ id, label: (next ?? old).label, before: old?.text ?? (savedGroups.has(groupOf(id)) ? "\u6C92\u6709\u6B64\u9805" : "\u6B77\u53F2\u672A\u4FDD\u5B58"), after: next?.text ?? "\u672C\u7248\u6C92\u6709\u6B64\u9805" }];
  });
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
