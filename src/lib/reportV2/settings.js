import { parseDecisionPlan } from "./decisionPlan.js";
import { policyProblem } from "./benchmarks.js";
import { parseDecimal, toText } from "./decimal.js";
import { hongKongDate, hongKongMidnight } from "./period.js";
import { describeReason } from "./present.js";
import { RISK_ACTIONS } from "./riskSettings.js";
import { RESEARCH_ACTIONS } from "./researchSettings.js";
import { SettingsError } from "./settingsError.js";
const list = (value) => Array.isArray(value) ? value : [];
const sentence = (value, label, required) => {
  if (value === void 0 || value === null || value === "") {
    if (required) throw new SettingsError(`\u8ACB\u586B\u5BEB${label}\u3002`);
    return void 0;
  }
  if (typeof value !== "string" || !value.trim() || value.length > 500) throw new SettingsError(`${label}\u9808\u70BA\u4E94\u767E\u5B57\u4EE5\u5167\u7684\u6587\u5B57\u3002`);
  return value.trim();
};
const idList = (value) => {
  if (!Array.isArray(value) || !value.length || value.length > 20 || value.some((id) => typeof id !== "string" || !id || id.length > 200) || new Set(value).size !== value.length) throw new SettingsError("\u8ACB\u9078\u64C7\u4E00\u81F3\u4E8C\u5341\u5B97\u4E0D\u91CD\u8907\u7684\u6210\u4EA4\u3002");
  return value;
};
function parsePolicy(value, version, now) {
  const raw = value && typeof value === "object" ? value : {};
  const today = hongKongDate(now);
  const components = list(raw.components).map((entry) => {
    const weight = parseDecimal(entry?.weight);
    if (weight === null) throw new SettingsError("\u653F\u7B56\u6BD4\u91CD\u7121\u6548\u3002");
    return { key: entry.key, weight: toText(weight) };
  });
  const note = sentence(raw.note, "\u5099\u8A3B", false);
  const policy = {
    version,
    effectiveFrom: String(raw.effectiveFrom ?? ""),
    confirmedAt: new Date(now).toISOString(),
    rebalance: raw.rebalance,
    components,
    ...note ? { note } : {}
  };
  const problem = policyProblem(policy);
  if (problem) throw new SettingsError(`${describeReason(problem)}\u3002`);
  if (hongKongMidnight(policy.effectiveFrom) < hongKongMidnight(today)) throw new SettingsError("\u751F\u6548\u65E5\u671F\u4E0D\u53EF\u65E9\u65BC\u4ECA\u65E5\uFF0C\u653F\u7B56\u4E0D\u53EF\u8FFD\u6EAF\u5957\u7528\u3002");
  return policy;
}
const SETTINGS_ACTIONS = ["policy-add", "plan-add", "rationale-set", "switch-link", "switch-unlink", ...RISK_ACTIONS, ...RESEARCH_ACTIONS];
function addPolicy(current, value, now) {
  return { version: current.version + 1, policies: [...current.policies, parsePolicy(value, (current.policies.at(-1)?.version ?? 0) + 1, now)] };
}
function changeDecisions(current, change, trades, now) {
  const at = new Date(now).toISOString();
  const next = { ...current, version: current.version + 1 };
  const tradeOf = (id, side) => {
    const matches = trades.filter((trade) => trade.id === id);
    if (matches.length !== 1 || side && matches[0].side !== side) throw new SettingsError("\u627E\u4E0D\u5230\u6240\u9078\u6210\u4EA4\uFF0C\u6216\u8CB7\u8CE3\u65B9\u5411\u4E0D\u7B26\u3002", 404);
    return matches[0];
  };
  if (change.action === "plan-add") {
    if (typeof change.ticker !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(change.ticker.trim())) throw new SettingsError("\u8B49\u5238\u4EE3\u865F\u7121\u6548\u3002");
    if (change.side !== "buy" && change.side !== "sell") throw new SettingsError("\u8ACB\u9078\u64C7\u8CB7\u5165\u6216\u8CE3\u51FA\u3002");
    const invalidation = sentence(change.invalidation, "\u5931\u6548\u689D\u4EF6", false);
    const assessment = parseDecisionPlan(change.assessment);
    next.plans = [...next.plans, { id: globalThis.crypto.randomUUID(), ...assessment ? { assessment } : {}, ticker: change.ticker.trim().toUpperCase(), side: change.side, reason: sentence(change.reason, "\u4EA4\u6613\u7406\u7531", true), ...invalidation ? { invalidation } : {}, recordedAt: at }];
  } else if (change.action === "rationale-set") {
    const trade = tradeOf(change.tradeId);
    let rationale;
    if (change.planId) {
      const plan = next.plans.find((entry) => entry.id === change.planId);
      if (!plan) throw new SettingsError("\u627E\u4E0D\u5230\u6240\u9078\u8A08\u5283\u3002", 404);
      if (plan.side !== trade.side || plan.ticker !== trade.ticker.toUpperCase()) throw new SettingsError("\u8A08\u5283\u8207\u6210\u4EA4\u7684\u4EE3\u865F\u6216\u8CB7\u8CE3\u65B9\u5411\u4E0D\u7B26\u3002");
      if (plan.assessment && plan.assessment.currency !== trade.currency.trim().toUpperCase()) throw new SettingsError("\u8A08\u5283\u8207\u6210\u4EA4\u5E63\u5225\u4E0D\u540C\uFF0C\u8ACB\u9078\u64C7\u76F8\u7B26\u7684\u8A08\u5283\u3002");
      rationale = { tradeId: trade.id, reason: plan.reason, ...plan.assessment ? { assessment: plan.assessment, planTicker: plan.ticker, planSide: plan.side } : {}, ...plan.invalidation ? { invalidation: plan.invalidation } : {}, recordedAt: plan.recordedAt };
    } else {
      const invalidation = sentence(change.invalidation, "\u5931\u6548\u689D\u4EF6", false);
      rationale = { tradeId: trade.id, reason: sentence(change.reason, "\u4EA4\u6613\u7406\u7531", true), ...invalidation ? { invalidation } : {}, recordedAt: at };
    }
    next.rationales = [...next.rationales.filter((entry) => entry.tradeId !== trade.id), rationale];
  } else if (change.action === "switch-link") {
    const [sellTradeIds, buyTradeIds] = [idList(change.sellTradeIds), idList(change.buyTradeIds)];
    sellTradeIds.forEach((id) => tradeOf(id, "sell"));
    buyTradeIds.forEach((id) => tradeOf(id, "buy"));
    const used = new Set(next.switchLinks.flatMap((link) => [...link.sellTradeIds, ...link.buyTradeIds]));
    if ([...sellTradeIds, ...buyTradeIds].some((id) => used.has(id))) throw new SettingsError("\u5176\u4E2D\u4E00\u5B97\u6210\u4EA4\u5DF2\u5C6C\u65BC\u53E6\u4E00\u7D44\u63DB\u5009\u3002");
    next.switchLinks = [...next.switchLinks, { id: globalThis.crypto.randomUUID(), sellTradeIds, buyTradeIds, linkedAt: at }];
  } else if (change.action === "switch-unlink") {
    if (!next.switchLinks.some((link) => link.id === change.linkId)) throw new SettingsError("\u627E\u4E0D\u5230\u9019\u7D44\u63DB\u5009\u3002", 404);
    next.switchLinks = next.switchLinks.filter((link) => link.id !== change.linkId);
  } else throw new SettingsError("\u4E0D\u652F\u63F4\u7684\u8A2D\u5B9A\u64CD\u4F5C\u3002");
  return next;
}
export {
  SETTINGS_ACTIONS,
  SettingsError,
  addPolicy,
  changeDecisions
};
