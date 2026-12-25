import type { ReportFactsV2 } from '../../types/reportV2';
import type { RiskRule, RuleConflict, RuleResult } from '../../types/reportV2Phase3';
import type { ActionThreshold } from '../../types/reportV2Phase4';
import { parseDecimal } from './decimal.js';
import { metricLabel, ruleLimit } from './presentPhase3.js';

type Limit = Pick<RiskRule, 'threshold' | 'comparator' | 'denominator' | 'metric'>;
const sameValue = (left: Limit['threshold'], right: Limit['threshold']) => { const [a, b] = [parseDecimal(left), parseDecimal(right)]; return a === null || b === null ? String(left) === String(right) : a === b; };
export const sameLimit = (left: Limit, right: Limit) => sameValue(left.threshold, right.threshold) && left.comparator === right.comparator && left.denominator === right.denominator && metricLabel(left.metric) === metricLabel(right.metric);
export const conflictOf = (rule: Limit & Pick<RiskRule, 'version' | 'confirmed'>): RuleConflict => ({
  version: rule.version, threshold: String(rule.threshold), comparator: rule.comparator, denominator: rule.denominator, metric: rule.metric, confirmed: rule.confirmed,
});

/** 月報內已列出的核准門檻。較早保存的紀錄沒有監察項目及分母，取自同一份月報的同一版本。 */
function approvedIn(facts: ReportFactsV2 | null | undefined, current: RuleResult): (Limit & { from: ActionThreshold; release: string | null; previous: RuleResult['previous'] }) | null {
  const item = facts?.actions?.items.find((entry) => entry.id === `rule:${current.ruleId}`);
  if (!item?.threshold) return null;
  const from = item.threshold;
  const listed = facts!.risk?.rules.find((entry) => entry.ruleId === current.ruleId && entry.version === from.version);
  const { metric, denominator } = { metric: from.metric ?? listed?.metric ?? current.metric, denominator: from.denominator !== undefined ? from.denominator : (listed ?? current).denominator };
  return { from, release: item.release, previous: listed?.previous ?? null, threshold: from.value, comparator: from.comparator, metric, denominator };
}

/**
 * 警戒線的唯一有效狀態。版本沒有更新而內容與已核准者不同，屬未經批准的改寫：
 * 沿用已核准的門檻、暫停判斷，並另外保留衝突的紀錄。主表、明細、複製、數據版、跟進項目及模型均讀取此結果。
 * saved 依次為上月月報及本月較早的版本。
 */
export function settleRules(facts: ReportFactsV2, saved: Array<ReportFactsV2 | null | undefined>): ReportFactsV2 {
  if (!facts.risk?.rules.length) return facts;
  let touched = false;
  const rules = facts.risk.rules.map((rule): RuleResult => {
    const found = saved.flatMap((entry) => approvedIn(entry, rule) ?? []);
    if (!found.length) return rule;
    const approved = found.reduce((best, entry) => (entry.from.version > best.from.version ? entry : best));
    if (rule.version <= approved.from.version && (!rule.confirmed || !sameLimit(rule, approved))) {
      touched = true;
      const comparable = metricLabel(rule.metric) === metricLabel(approved.metric) && rule.denominator === approved.denominator;
      return {
        ...rule, version: approved.from.version, threshold: approved.threshold, comparator: approved.comparator, metric: approved.metric, denominator: approved.denominator, confirmed: true,
        effectiveFrom: approved.from.effectiveFrom, reason: approved.from.reason, release: approved.release ?? rule.release, previous: approved.previous,
        observed: comparable ? rule.observed : null, status: 'unavailable', reasons: ['threshold_conflict'], conflict: rule.conflict ?? conflictOf(rule),
      };
    }
    // 舊值同樣以月報已列出的紀錄為準，不採用其後被改寫的舊版本。
    const known = [...found.map((entry) => ({ version: entry.from.version, threshold: entry.from.value, comparator: entry.from.comparator })), ...found.flatMap((entry) => entry.previous ?? [])]
      .find((entry) => entry.version === rule.previous?.version);
    if (!known || (sameValue(known.threshold, rule.previous!.threshold) && known.comparator === rule.previous!.comparator)) return rule;
    touched = true;
    return { ...rule, previous: known };
  });
  return touched ? { ...facts, risk: { ...facts.risk, rules } } : facts;
}

/** 較早保存的月報：跟進項目已停止判斷而主表仍作判斷者，按跟進項目所列的核准門檻顯示。 */
export function settleSavedRules(facts: ReportFactsV2): { facts: ReportFactsV2; clean: (line: string) => string } {
  const settled = settleRules(facts, [facts]);
  const changed = (settled.risk?.rules ?? []).flatMap((rule, index) => { const before = facts.risk!.rules[index]; return rule.conflict && !before.conflict ? [{ before, rule }] : []; });
  return {
    facts: settled,
    clean: (line) => changed.reduce((text, { before, rule }) => (text.includes(metricLabel(before.metric))
      ? text.replace(/已觸發|未觸發/g, '未能判斷').replaceAll(ruleLimit(before), ruleLimit(rule)) : text), line),
  };
}
