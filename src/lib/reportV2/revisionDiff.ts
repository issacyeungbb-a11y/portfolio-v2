import type { ReportFactsV2 } from '../../types/reportV2';
import type { ReportV2Changes } from '../../types/reportV2Phase4';
import { buildFactCatalog } from './narrative.js';
import { settleRules } from './ruleStatus.js';
import { readSavedReport } from './savedReport.js';

const MAX_LINES = 60;

/** 與上一版逐項比較已核實的數字及狀態；舊版沒有保存的欄位標示「歷史未保存」，不以現時資料補寫。 */
export function buildChanges(previousId: string, before: ReportFactsV2, after: ReportFactsV2): ReportV2Changes {
  // 上一版如含有已停用的健康因子，須先除去，不可在差異內重新出現。
  const safe = readSavedReport(before, {}).facts!;
  const [left, right] = [buildFactCatalog(safe, 'HKD'), buildFactCatalog(after, 'HKD')];
  const groupOf = (id: string) => id.split('.')[0];
  const savedGroups = new Set([...left.byId.keys()].map(groupOf));
  const ignored = (id: string) => groupOf(id) === 'topHoldings' || id.startsWith('macro.attempts') || id.endsWith('.note');
  const lines = [...new Set([...left.byId.keys(), ...right.byId.keys()])].filter((id) => !ignored(id)).flatMap((id) => {
    const [old, next] = [left.byId.get(id), right.byId.get(id)];
    if (old && next && old.text === next.text) return [];
    return [{ id, label: (next ?? old)!.label, before: old?.text ?? (savedGroups.has(groupOf(id)) ? '沒有此項' : '歷史未保存'), after: next?.text ?? '本版沒有此項' }];
  });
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
