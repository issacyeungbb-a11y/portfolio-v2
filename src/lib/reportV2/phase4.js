import { assessDecisions } from "./decisionQuality.js";
import { buildActions } from "./actions.js";
import { digestOf } from "./digest.js";
import { buildEvidence } from "./evidence.js";
import { parseInstant } from "./period.js";
import { buildResearch } from "./research.js";
import { settleRules } from "./ruleStatus.js";
const EMPTY_RESEARCH_SETTINGS = { version: 0, records: [], updates: [], actions: [] };
function attachPhase4(base, input) {
  const facts = settleRules(base, [input.previous?.facts, input.sameMonth]);
  const { startAt, endAt } = facts.period;
  const { research, evidence: company } = buildResearch(input.settings.records, facts, parseInstant(startAt), parseInstant(endAt));
  const evidence = buildEvidence({ startAt, cutoffAt: endAt, raw: [...input.raw, ...company], attempts: input.attempts, facts });
  const actions = buildActions({ facts, evidence, previous: input.previous, updates: input.settings.updates, userActions: input.settings.actions });
  const quality = assessDecisions(facts, input.settings.records);
  const decisions = facts.decisions && quality ? { ...facts.decisions, quality } : facts.decisions;
  const contextDigest = digestOf({ items: evidence.items.map((entry) => entry.id), supplements: evidence.supplements.map((entry) => entry.id), research, actions, ...quality ? { quality } : {} });
  return { ...facts, decisions, inputs: { ...facts.inputs, contextDigest }, evidence, research, actions };
}
export {
  EMPTY_RESEARCH_SETTINGS,
  attachPhase4
};
