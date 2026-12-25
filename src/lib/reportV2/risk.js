import { decimal, divide, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { buildCollateral, buildDefence, currentAave, currentLoans, effectivePolicy } from "./defence.js";
import { buildExposure, publishedCompositions, riskKey, themeFinder, unionOf } from "./exposure.js";
import { conflictOf, sameLimit } from "./ruleStatus.js";
import { DEMO_SCENARIOS, runStress } from "./stress.js";
const EMPTY_RISK_SETTINGS = { version: 0, profiles: [], funds: [], loans: [], aave: [], scenarios: [], rules: [], defence: [] };
const scenarioTargets = (scenarios) => new Map(scenarios.flatMap((scenario) => scenario.shocks).flatMap(({ target }) => target.kind === "asset" ? [[riskKey(target), target]] : []));
function riskInstruments(settings, closing) {
  const listed = [...closing?.holdings ?? [], ...settings.funds.flatMap((fund) => fund.constituents), ...scenarioTargets([...settings.scenarios, ...DEMO_SCENARIOS]).values()];
  return [...new Map(listed.map((entry) => [riskKey(entry), { ticker: entry.ticker, assetType: entry.assetType, currency: entry.currency }])).entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry);
}
function selectRiskSettings(settings, closing, valuationMs, policyDate) {
  if (!closing || valuationMs === null) return { ...EMPTY_RISK_SETTINGS, version: settings.version };
  const compositions = publishedCompositions(settings.funds, valuationMs);
  const keys = new Set(closing.holdings.map((holding) => riskKey(holding)));
  const funds = [];
  for (const key of keys) {
    const fund = compositions.get(key);
    if (fund) {
      funds.push(fund);
      fund.constituents.forEach((entry) => keys.add(riskKey(entry)));
    }
  }
  const effective = (entries) => entries.filter((entry) => entry.effectiveFrom <= policyDate);
  const targets = scenarioTargets([...settings.scenarios, ...DEMO_SCENARIOS]).keys();
  const relevant = /* @__PURE__ */ new Set([...keys, ...targets]);
  return {
    version: settings.version,
    funds,
    profiles: settings.profiles.filter((profile) => relevant.has(riskKey(profile))),
    loans: currentLoans(settings.loans, valuationMs),
    aave: currentAave(settings.aave, valuationMs),
    scenarios: settings.scenarios,
    rules: effective(settings.rules),
    defence: effective(settings.defence)
  };
}
const crossed = (value, comparator, threshold) => comparator === ">" ? value > threshold : comparator === ">=" ? value >= threshold : comparator === "<" ? value < threshold : value <= threshold;
function observe(metric, risk) {
  const value = (text) => decimal(text);
  if (metric.kind === "largest_holding") {
    const hidden = risk.underlyings.filter((entry) => entry.opaque === "fund_unknown_part" || entry.opaque === "fund_not_expanded");
    const low = risk.underlyings.filter((entry) => !hidden.includes(entry)).map((entry) => value(entry.valueHKD)).reduce((top, entry) => entry > top ? entry : top, ZERO);
    return { low, high: low + sum(hidden.map((entry) => value(entry.valueHKD))) };
  }
  if (metric.kind === "theme") {
    const low = unionOf(risk.underlyings, metric.themes);
    const doubtful = risk.underlyings.filter((entry) => (!entry.classified || entry.opaque === "fund_unknown_part") && !entry.themes.some((theme) => metric.themes.includes(theme)));
    return { low, high: low + sum(doubtful.map((entry) => value(entry.valueHKD))) };
  }
  if (metric.kind === "defence_net") {
    if (risk.defence.policy.status !== "applied") return "defence_policy_missing";
    return { low: value(risk.defence.policy.netHKD), high: value(risk.defence.policy.netHKD) };
  }
  if (metric.kind === "borrowing") return { low: value(risk.defence.borrowingHKD), high: value(risk.defence.borrowingHKD) };
  if (risk.collateral.status !== "assessed") return risk.collateral.status === "no_borrowing" ? "no_borrowing" : "collateral_unavailable";
  const factors = risk.collateral.positions.filter((entry) => entry.healthFactor !== null).map((entry) => value(entry.healthFactor));
  const lowest = factors.reduce((least, entry) => entry < least ? entry : least);
  return { low: lowest, high: lowest };
}
function evaluate(rules, policyDate, risk) {
  return [...new Set(rules.map((rule) => rule.ruleId))].flatMap((ruleId) => {
    const versions = rules.filter((rule2) => rule2.ruleId === ruleId);
    const latest = effectivePolicy(versions, policyDate);
    if (!latest || latest.retired) return [];
    const rule = versions.find((entry) => entry.version === latest.version && entry.confirmed) ?? latest;
    const rewritten = versions.find((entry) => entry.version === rule.version && !entry.retired && !sameLimit(entry, rule));
    const { recordedAt: _recordedAt, ...shown } = rule;
    const earlier = versions.filter((entry) => entry.version < rule.version && entry.confirmed).sort((left, right) => left.version - right.version).at(-1);
    const previous = earlier ? { version: earlier.version, threshold: String(earlier.threshold), comparator: earlier.comparator } : null;
    const unavailable = (reason, observed = null) => [{ ...shown, observed, status: "unavailable", reasons: [reason], previous }];
    if (rewritten) return [{ ...unavailable("threshold_conflict")[0], conflict: conflictOf(rewritten) }];
    const threshold = parseDecimal(rule.threshold);
    if (threshold === null) return unavailable("threshold_invalid");
    const range = observe(rule.metric, risk);
    if (typeof range === "string") return range === "no_borrowing" ? [{ ...shown, observed: null, status: rule.confirmed ? "not_triggered" : "example", reasons: [range], previous }] : unavailable(range);
    let { low, high } = range;
    if (rule.denominator !== null) {
      const base = parseDecimal(rule.denominator === "net_assets" ? risk.netAssetsHKD : risk.positiveAssetsHKD);
      if (base === null || base <= ZERO) return unavailable("denominator_not_positive");
      [low, high] = [divide(low, base), divide(high, base)];
    }
    const [first, last] = [crossed(low, rule.comparator, threshold), crossed(high, rule.comparator, threshold)];
    if (first !== last) return unavailable("depends_on_unknown", toText(low));
    return [{ ...shown, observed: toText(low), status: !rule.confirmed ? "example" : first ? "triggered" : "not_triggered", reasons: [], previous }];
  });
}
const EMPTY_DEFENCE = {
  cashHKD: "0",
  restrictedCashHKD: "0",
  treasuryBillHKD: "0",
  pledgedBillHKD: "0",
  otherBondHKD: "0",
  stablecoinHKD: "0",
  negativeCashHKD: "0",
  borrowingHKD: "0",
  otherNegativeHKD: "0",
  policy: { status: "not_configured", version: null, include: [], deduct: [], netHKD: null, reason: null },
  loans: [],
  undatedBorrowingHKD: null,
  loanReasons: []
};
function buildRisk(input, closing, policyDate) {
  const scenarios = [...input.scenarios, ...DEMO_SCENARIOS];
  const reasons = !closing ? ["closing_missing"] : closing.net === null ? ["closing_incomplete"] : closing.valuationMs === null ? ["valuation_time_unknown"] : [];
  if (reasons.length || !closing) {
    const risk2 = {
      status: "unavailable",
      settingsVersion: input.version,
      reasons,
      positiveAssetsHKD: null,
      netAssetsHKD: null,
      direct: [],
      currencies: [],
      funds: [],
      underlyings: [],
      shorts: [],
      themes: [],
      overlaps: [],
      unclassified: { count: 0, valueHKD: "0" },
      byKind: { direct: "0", business: "0", fund: "0", leveraged: "0" },
      targetThemes: [],
      defence: EMPTY_DEFENCE,
      collateral: { status: "unavailable", borrowingHKD: "0", uncoveredHKD: null, reasons, positions: [] },
      rules: []
    };
    return { risk: risk2, stress: { scenarios: scenarios.map((scenario) => runStress(risk2, scenario)) }, issues: [] };
  }
  const net = closing.net;
  const valuationMs = closing.valuationMs;
  const assets = decimal(closing.balance.positiveAssetsHKD);
  const share = (value, base) => base > ZERO ? toText(divide(value, base)) : null;
  const exposure = buildExposure(closing.rows, input, valuationMs, assets, net);
  const themesOf = themeFinder(input);
  const currencies = /* @__PURE__ */ new Map();
  for (const { currency, hkd } of closing.rows) if (hkd !== null && hkd > ZERO) currencies.set(currency, (currencies.get(currency) ?? ZERO) + hkd);
  const targets = scenarioTargets(scenarios);
  const defence = buildDefence(closing.rows, input, closing.rates, valuationMs, policyDate);
  const partial = {
    status: "available",
    settingsVersion: input.version,
    reasons: net > ZERO ? [] : ["denominator_not_positive"],
    positiveAssetsHKD: toText(assets),
    netAssetsHKD: toText(net),
    direct: closing.allocation.map((slice) => ({ assetType: slice.assetType, valueHKD: slice.valueHKD, shareOfAssets: slice.share, shareOfNet: share(decimal(slice.valueHKD), net) })),
    currencies: [...currencies.entries()].sort(([, left], [, right]) => left > right ? -1 : 1).map(([currency, value]) => ({ currency, valueHKD: toText(value), shareOfAssets: share(value, assets) })),
    ...exposure,
    targetThemes: [...targets.entries()].map(([key, target]) => ({ key, themes: themesOf(target).themes })),
    defence,
    collateral: buildCollateral(closing.rows, input, decimal(defence.borrowingHKD), closing.rates, valuationMs)
  };
  const risk = { ...partial, rules: evaluate(input.rules, policyDate, partial) };
  const issues = [];
  const issue = (code, message, amountHKD) => issues.push({ code, area: "risk", severity: "review", message, ...amountHKD ? { amountHKD } : {} });
  const opaque = (kind) => risk.underlyings.filter((entry) => entry.opaque === kind);
  const totalOf = (entries) => toText(sum(entries.map((entry) => decimal(entry.valueHKD))));
  const unexpanded = opaque("fund_not_expanded");
  if (unexpanded.length) issue("fund_not_expanded", `\u6709 ${unexpanded.length} \u96BB\u57FA\u91D1\u6C92\u6709\u53EF\u7528\u7684\u6210\u5206\u8CC7\u6599\uFF0C\u672A\u80FD\u5C55\u958B\u81F3\u5E95\u5C64\u8CC7\u7522\uFF0C\u4E3B\u984C\u66DD\u96AA\u53EF\u80FD\u5C11\u8A08\u3002`, totalOf(unexpanded));
  const unknown = opaque("fund_unknown_part");
  if (unknown.length) issue("fund_unknown_part", "\u90E8\u5206\u57FA\u91D1\u7684\u6210\u5206\u8CC7\u6599\u672A\u6DB5\u84CB\u5168\u90E8\u6B0A\u91CD\uFF0C\u5176\u9918\u5217\u70BA\u672A\u77E5\u3002", totalOf(unknown));
  if (risk.unclassified.count) issue("theme_unclassified", `\u6709 ${risk.unclassified.count} \u9805\u80A1\u7968\u6216\u57FA\u91D1\u672A\u6B78\u985E\u4E3B\u984C\uFF0C\u4E3B\u984C\u66DD\u96AA\u53EF\u80FD\u5C11\u8A08\u3002`, risk.unclassified.valueHKD);
  if (risk.collateral.status === "unavailable") issue("collateral_unavailable", "\u501F\u8CB8\u7684\u62B5\u62BC\u8CC7\u6599\u4E0D\u8DB3\uFF0C\u672A\u80FD\u8A55\u4F30\u5065\u5EB7\u56E0\u5B50\uFF0C\u4EA6\u4E0D\u63D0\u4F9B\u6E05\u7B97\u50F9\u3002", risk.collateral.borrowingHKD === "0" ? void 0 : risk.collateral.borrowingHKD);
  return { risk, stress: { scenarios: scenarios.map((scenario) => runStress(risk, scenario)) }, issues };
}
export {
  EMPTY_RISK_SETTINGS,
  buildRisk,
  riskInstruments,
  selectRiskSettings
};
