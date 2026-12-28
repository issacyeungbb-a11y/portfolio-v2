import { parseDecisionPlan } from './decisionPlan.js';
import { policyProblem } from './benchmarks.js';
import { parseDecimal, toText } from './decimal.js';
import { hongKongDate, hongKongMidnight } from './period.js';
import { describeReason } from './present.js';
import { RISK_ACTIONS, type RiskSettingsChange } from './riskSettings.js';
import { RESEARCH_ACTIONS, type ResearchSettingsChange } from './researchSettings.js';
import { SettingsError } from './settingsError.js';
import type { PolicyPortfolio, TradeInput, TradeRationale } from '../../types/reportV2Phase2';
import type { DecisionSettings, PolicySettings } from '../../types/reportV2Settings';

export { SettingsError };
const list = <T>(value: unknown) => (Array.isArray(value) ? value as T[] : []);
const sentence = (value: unknown, label: string, required: boolean): string | undefined => {
  if (value === undefined || value === null || value === '') { if (required) throw new SettingsError(`請填寫${label}。`); return undefined; }
  if (typeof value !== 'string' || !value.trim() || value.length > 500) throw new SettingsError(`${label}須為五百字以內的文字。`);
  return value.trim();
};
const idList = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length || value.length > 20 || value.some((id) => typeof id !== 'string' || !id || id.length > 200) || new Set(value).size !== value.length) throw new SettingsError('請選擇一至二十宗不重複的成交。');
  return value as string[];
};

/** 新增一個政策版本。舊版本一律保留；權重必須由使用者填寫，系統不提供預設值。 */
function parsePolicy(value: unknown, version: number, now: number): PolicyPortfolio {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const today = hongKongDate(now);
  const components = list<Record<string, unknown>>(raw.components).map((entry) => {
    const weight = parseDecimal(entry?.weight);
    if (weight === null) throw new SettingsError('政策比重無效。');
    return { key: entry.key as PolicyPortfolio['components'][number]['key'], weight: toText(weight) };
  });
  const note = sentence(raw.note, '備註', false);
  const policy: PolicyPortfolio = {
    version, effectiveFrom: String(raw.effectiveFrom ?? ''), confirmedAt: new Date(now).toISOString(), rebalance: raw.rebalance as PolicyPortfolio['rebalance'], components, ...(note ? { note } : {}),
  };
  const problem = policyProblem(policy);
  if (problem) throw new SettingsError(`${describeReason(problem)}。`);
  if (hongKongMidnight(policy.effectiveFrom)! < hongKongMidnight(today)!) throw new SettingsError('生效日期不可早於今日，政策不可追溯套用。');
  return policy;
}

/** 未經驗證的設定要求。 */
export type SettingsChange =
  | { action: 'policy-add'; policy: unknown }
  | { action: 'plan-add'; assessment?: unknown; ticker: unknown; side: unknown; reason: unknown; invalidation?: unknown }
  | { action: 'rationale-set'; tradeId: unknown; planId?: unknown; reason?: unknown; invalidation?: unknown }
  | { action: 'switch-link'; sellTradeIds: unknown; buyTradeIds: unknown }
  | { action: 'switch-unlink'; linkId: unknown }
  | RiskSettingsChange
  | ResearchSettingsChange;
export const SETTINGS_ACTIONS = ['policy-add', 'plan-add', 'rationale-set', 'switch-link', 'switch-unlink', ...RISK_ACTIONS, ...RESEARCH_ACTIONS];

export function addPolicy(current: PolicySettings, value: unknown, now: number): PolicySettings {
  return { version: current.version + 1, policies: [...current.policies, parsePolicy(value, (current.policies.at(-1)?.version ?? 0) + 1, now)] };
}

/** 套用一次交易檢討設定；登記時間一律採用傳入的系統時間，不接受使用者自行填寫。 */
export function changeDecisions(current: DecisionSettings, change: SettingsChange, trades: TradeInput[], now: number): DecisionSettings {
  const at = new Date(now).toISOString();
  const next: DecisionSettings = { ...current, version: current.version + 1 };
  const tradeOf = (id: unknown, side?: TradeInput['side']) => {
    const matches = trades.filter((trade) => trade.id === id);
    if (matches.length !== 1 || (side && matches[0].side !== side)) throw new SettingsError('找不到所選成交，或買賣方向不符。', 404);
    return matches[0];
  };
  if (change.action === 'plan-add') {
    if (typeof change.ticker !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(change.ticker.trim())) throw new SettingsError('證券代號無效。');
    if (change.side !== 'buy' && change.side !== 'sell') throw new SettingsError('請選擇買入或賣出。');
    const invalidation = sentence(change.invalidation, '失效條件', false);
    const assessment = parseDecisionPlan(change.assessment);
    next.plans = [...next.plans, { id: globalThis.crypto.randomUUID(), ...(assessment ? { assessment } : {}), ticker: change.ticker.trim().toUpperCase(), side: change.side, reason: sentence(change.reason, '交易理由', true)!, ...(invalidation ? { invalidation } : {}), recordedAt: at }];
  } else if (change.action === 'rationale-set') {
    const trade = tradeOf(change.tradeId);
    let rationale: TradeRationale;
    if (change.planId) {
      const plan = next.plans.find((entry) => entry.id === change.planId);
      if (!plan) throw new SettingsError('找不到所選計劃。', 404);
      if (plan.side !== trade.side || plan.ticker !== trade.ticker.toUpperCase()) throw new SettingsError('計劃與成交的代號或買賣方向不符。');
      if (plan.assessment && plan.assessment.currency !== trade.currency.trim().toUpperCase()) throw new SettingsError('計劃與成交幣別不同，請選擇相符的計劃。');
      // 沿用計劃原本的登記時間，才可證明是在成交之前。
      rationale = { tradeId: trade.id, reason: plan.reason, ...(plan.assessment ? { assessment: plan.assessment, planTicker: plan.ticker, planSide: plan.side } : {}), ...(plan.invalidation ? { invalidation: plan.invalidation } : {}), recordedAt: plan.recordedAt };
    } else {
      const invalidation = sentence(change.invalidation, '失效條件', false);
      rationale = { tradeId: trade.id, reason: sentence(change.reason, '交易理由', true)!, ...(invalidation ? { invalidation } : {}), recordedAt: at };
    }
    next.rationales = [...next.rationales.filter((entry) => entry.tradeId !== trade.id), rationale];
  } else if (change.action === 'switch-link') {
    const [sellTradeIds, buyTradeIds] = [idList(change.sellTradeIds), idList(change.buyTradeIds)];
    sellTradeIds.forEach((id) => tradeOf(id, 'sell'));
    buyTradeIds.forEach((id) => tradeOf(id, 'buy'));
    const used = new Set(next.switchLinks.flatMap((link) => [...link.sellTradeIds, ...link.buyTradeIds]));
    if ([...sellTradeIds, ...buyTradeIds].some((id) => used.has(id))) throw new SettingsError('其中一宗成交已屬於另一組換倉。');
    next.switchLinks = [...next.switchLinks, { id: globalThis.crypto.randomUUID(), sellTradeIds, buyTradeIds, linkedAt: at }];
  } else if (change.action === 'switch-unlink') {
    if (!next.switchLinks.some((link) => link.id === change.linkId)) throw new SettingsError('找不到這組換倉。', 404);
    next.switchLinks = next.switchLinks.filter((link) => link.id !== change.linkId);
  } else throw new SettingsError('不支援的設定操作。');
  return next;
}
