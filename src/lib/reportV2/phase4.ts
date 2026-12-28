import type { ReportFactsV2 } from '../../types/reportV2';
import type { RawEvidence, ResearchSettings, SourceAttempt } from '../../types/reportV2Phase4';
import { assessDecisions } from './decisionQuality.js';
import { buildActions, type PreviousReport } from './actions.js';
import { digestOf } from './digest.js';
import { buildEvidence } from './evidence.js';
import { parseInstant } from './period.js';
import { buildResearch } from './research.js';
import { settleRules } from './ruleStatus.js';

export const EMPTY_RESEARCH_SETTINGS: ResearchSettings = { version: 0, records: [], updates: [], actions: [] };

/** 在已核對的資產事實之上加入證據、研究及追蹤；不會改動任何金額、回報或核對狀態。sameMonth 為本月較早保存的版本。 */
export function attachPhase4(base: ReportFactsV2, input: { raw: RawEvidence[]; attempts: SourceAttempt[]; settings: ResearchSettings; previous: PreviousReport | null; sameMonth?: ReportFactsV2 | null }): ReportFactsV2 {
  // 先確定警戒線的有效狀態，其後全部內容均以此為準。
  const facts = settleRules(base, [input.previous?.facts, input.sameMonth]);
  const { startAt, endAt } = facts.period;
  const { research, evidence: company } = buildResearch(input.settings.records, facts, parseInstant(startAt)!, parseInstant(endAt)!);
  const evidence = buildEvidence({ startAt, cutoffAt: endAt, raw: [...input.raw, ...company], attempts: input.attempts, facts });
  const actions = buildActions({ facts, evidence, previous: input.previous, updates: input.settings.updates, userActions: input.settings.actions });
  // 擷取時間及重試次數不影響內容，不計入摘要，否則相同資料亦會產生新版本。
  const quality = assessDecisions(facts, input.settings.records);
  const decisions = facts.decisions && quality ? { ...facts.decisions, quality } : facts.decisions;
  const contextDigest = digestOf({ items: evidence.items.map((entry) => entry.id), supplements: evidence.supplements.map((entry) => entry.id), research, actions, ...(quality ? { quality } : {}) });
  return { ...facts, decisions, inputs: { ...facts.inputs, contextDigest }, evidence, research, actions };
}
