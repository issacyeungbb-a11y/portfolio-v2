import { parseDecimal } from "./decimal.js";
import { metricLabel, ruleLimit } from "./presentPhase3.js";
const sameValue = (left, right) => {
  const [a, b] = [parseDecimal(left), parseDecimal(right)];
  return a === null || b === null ? String(left) === String(right) : a === b;
};
const sameLimit = (left, right) => sameValue(left.threshold, right.threshold) && left.comparator === right.comparator && left.denominator === right.denominator && metricLabel(left.metric) === metricLabel(right.metric);
const conflictOf = (rule) => ({
  version: rule.version,
  threshold: String(rule.threshold),
  comparator: rule.comparator,
  denominator: rule.denominator,
  metric: rule.metric,
  confirmed: rule.confirmed
});
function approvedIn(facts, current) {
  const item = facts?.actions?.items.find((entry) => entry.id === `rule:${current.ruleId}`);
  if (!item?.threshold) return null;
  const from = item.threshold;
  const listed = facts.risk?.rules.find((entry) => entry.ruleId === current.ruleId && entry.version === from.version);
  const { metric, denominator } = { metric: from.metric ?? listed?.metric ?? current.metric, denominator: from.denominator !== void 0 ? from.denominator : (listed ?? current).denominator };
  return { from, release: item.release, previous: listed?.previous ?? null, threshold: from.value, comparator: from.comparator, metric, denominator };
}
function settleRules(facts, saved) {
  if (!facts.risk?.rules.length) return facts;
  let touched = false;
  const rules = facts.risk.rules.map((rule) => {
    const found = saved.flatMap((entry) => approvedIn(entry, rule) ?? []);
    if (!found.length) return rule;
    const approved = found.reduce((best, entry) => entry.from.version > best.from.version ? entry : best);
    if (rule.version <= approved.from.version && (!rule.confirmed || !sameLimit(rule, approved))) {
      touched = true;
      const comparable = metricLabel(rule.metric) === metricLabel(approved.metric) && rule.denominator === approved.denominator;
      return {
        ...rule,
        version: approved.from.version,
        threshold: approved.threshold,
        comparator: approved.comparator,
        metric: approved.metric,
        denominator: approved.denominator,
        confirmed: true,
        effectiveFrom: approved.from.effectiveFrom,
        reason: approved.from.reason,
        release: approved.release ?? rule.release,
        previous: approved.previous,
        observed: comparable ? rule.observed : null,
        status: "unavailable",
        reasons: ["threshold_conflict"],
        conflict: rule.conflict ?? conflictOf(rule)
      };
    }
    const known = [...found.map((entry) => ({ version: entry.from.version, threshold: entry.from.value, comparator: entry.from.comparator })), ...found.flatMap((entry) => entry.previous ?? [])].find((entry) => entry.version === rule.previous?.version);
    if (!known || sameValue(known.threshold, rule.previous.threshold) && known.comparator === rule.previous.comparator) return rule;
    touched = true;
    return { ...rule, previous: known };
  });
  return touched ? { ...facts, risk: { ...facts.risk, rules } } : facts;
}
function settleSavedRules(facts) {
  const settled = settleRules(facts, [facts]);
  const changed = (settled.risk?.rules ?? []).flatMap((rule, index) => {
    const before = facts.risk.rules[index];
    return rule.conflict && !before.conflict ? [{ before, rule }] : [];
  });
  return {
    facts: settled,
    clean: (line) => changed.reduce((text, { before, rule }) => text.includes(metricLabel(before.metric)) ? text.replace(/已觸發|未觸發/g, "\u672A\u80FD\u5224\u65B7").replaceAll(ruleLimit(before), ruleLimit(rule)) : text, line)
  };
}
export {
  conflictOf,
  sameLimit,
  settleRules,
  settleSavedRules
};
