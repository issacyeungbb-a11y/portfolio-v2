import type { ReportFactsV2 } from '../../types/reportV2';
import type { ReportV2Changes } from '../../types/reportV2Phase4';
import { buildFactCatalog } from './narrative.js';
import { policyWeights } from './presentPhase2.js';
import { defenceFormula, metricLabel, ruleLimit, shockLabel } from './presentPhase3.js';
import { settleRules } from './ruleStatus.js';
import { readSavedReport } from './savedReport.js';

const MAX_LINES = 60;

interface Setting { id: string; label: string; text: string }
/** 已保存的設定，按類別列出內容及版本；null 代表該份月報沒有這類資料，不等同沒有設定。 */
function settingsOf(facts: ReportFactsV2): Array<{ group: string; entries: Setting[] | null }> {
  const { benchmarks, stress } = facts;
  const risk = facts.risk?.status === 'available' ? facts.risk : null;
  const policy = risk?.defence.policy;
  return [
    { group: 'rule', entries: risk && risk.rules.map((rule) => ({ id: `rule-${rule.ruleId}`, label: `${metricLabel(rule.metric)}的警戒線設定`,
      text: `第 ${rule.version} 版：${metricLabel(rule.metric)}${ruleLimit(rule)}，${rule.effectiveFrom} 起生效${rule.confirmed ? '' : '，未確認'}` })) },
    { group: 'defence', entries: policy ? (policy.status === 'not_configured' ? [] : [{ id: 'defence', label: '防守淨額的計算政策', text: `第 ${policy.version} 版：${defenceFormula(policy)}${policy.status === 'applied' ? '' : '，未確認'}` }]) : null },
    { group: 'policy', entries: benchmarks ? (benchmarks.policy.version === null ? [] : [{ id: 'policy', label: '政策組合', text: `第 ${benchmarks.policy.version} 版${benchmarks.policy.components.length ? `：${policyWeights(benchmarks.policy)}` : ''}` }]) : null },
    { group: 'stress', entries: risk && stress ? stress.scenarios.map((entry) => ({ id: `stress-${entry.id}`, label: `${entry.name}的假設`, text: entry.shocks.map(shockLabel).join('、') })) : null },
    { group: 'loans', entries: risk && (risk.defence.loans.length ? [{ id: 'loans', label: '已登記的借貸條款', text: risk.defence.loans.map((loan) => `${loan.currency} ${loan.principal}，${loan.dueDate === null ? '沒有固定還款期' : `${loan.dueDate} 到期`}`).join('；') }] : []) },
  ];
}

/** 設定改變即使沒有令結果或狀態改變，亦須列出新舊內容及版本。 */
function settingLines(before: ReportFactsV2, after: ReportFactsV2): ReportV2Changes['lines'] {
  const next = settingsOf(after);
  return settingsOf(before).flatMap(({ entries: left }, index) => {
    const right = next[index].entries;
    // 兩版均沒有列出內容時，並無可比較的設定。
    return [...new Set([...(left ?? []), ...(right ?? [])].map((entry) => entry.id))].flatMap((id) => {
      const [old, now] = [left?.find((entry) => entry.id === id), right?.find((entry) => entry.id === id)];
      if (old?.text === now?.text) return [];
      return [{ id: `settings.${id}`, label: (now ?? old)!.label, before: old?.text ?? (left ? '沒有此項' : '歷史未保存'), after: now?.text ?? (right ? '本版沒有此項' : '本版資料不足，未能列出') }];
    });
  });
}

/** 與上一版逐項比較已核實的數字、狀態及設定；舊版沒有保存的欄位標示「歷史未保存」，不以現時資料補寫。 */
export function buildChanges(previousId: string, before: ReportFactsV2, after: ReportFactsV2): ReportV2Changes {
  // 上一版如含有已停用的健康因子，須先除去，不可在差異內重新出現。
  const safe = readSavedReport(before, {}).facts!;
  const [left, right] = [buildFactCatalog(safe, 'HKD'), buildFactCatalog(after, 'HKD')];
  const groupOf = (id: string) => id.split('.')[0];
  const savedGroups = new Set([...left.byId.keys()].map(groupOf));
  const ignored = (id: string) => groupOf(id) === 'topHoldings' || id.startsWith('macro.attempts') || id.endsWith('.note');
  // 設定改變排在最前，不會因差異過多而被省略。
  const lines = [...settingLines(safe, after), ...[...new Set([...left.byId.keys(), ...right.byId.keys()])].filter((id) => !ignored(id)).flatMap((id) => {
    const [old, next] = [left.byId.get(id), right.byId.get(id)];
    if (old && next && old.text === next.text) return [];
    return [{ id, label: (next ?? old)!.label, before: old?.text ?? (savedGroups.has(groupOf(id)) ? '沒有此項' : '歷史未保存'), after: next?.text ?? '本版沒有此項' }];
  })];
  const reasons = [
    before.inputs.inputDigest !== after.inputs.inputDigest && before.algorithmVersion === after.algorithmVersion ? '資產、流水、設定或市場資料有改變' : '',
    before.algorithmVersion !== after.algorithmVersion ? `計算版本由 ${before.algorithmVersion} 改為 ${after.algorithmVersion}` : '',
    before.policyVersion !== after.policyVersion ? '政策版本有改變' : '',
    before.inputs.contextDigest !== after.inputs.contextDigest && before.inputs.contextDigest !== undefined ? '證據、研究或跟進項目有改變' : '',
    before.narrative && !['validated', 'plain'].includes(before.narrative.status) ? '補回上一版未生成的正文' : '',
  ].filter(Boolean);
  return { previousId, previousRevision: before.revision ?? 0, reasons: reasons.length ? reasons : ['重新生成'], lines: lines.slice(0, MAX_LINES), omitted: Math.max(0, lines.length - MAX_LINES) };
}

/**
 * 重新生成之前的預覽：以最新資料即時計算的事實，與已保存的最新版本比較。
 * 即時計算不包括宏觀證據、研究、跟進項目及正文，因此這些部分不列入比較，亦不可顯示為「已刪除」。
 */
export function previewChanges(previousId: string, saved: ReportFactsV2, current: ReportFactsV2): ReportV2Changes {
  const comparable = (facts: ReportFactsV2): ReportFactsV2 => ({ ...facts, evidence: undefined, research: undefined, actions: undefined, narrative: undefined, changes: undefined, inputs: { ...facts.inputs, contextDigest: undefined } });
  return buildChanges(previousId, comparable(saved), comparable(settleRules(current, [saved])));
}
