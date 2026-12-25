import { decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { PRICE_THEMES, riskKey } from "./exposure.js";
import { isListedClass } from "./identity.js";
const asset = (ticker, name, assetType, change) => ({ target: { kind: "asset", ticker, name, assetType, currency: "USD" }, change });
const DEMO_SHOCKS = [asset("BTC", "\u6BD4\u7279\u5E63", "crypto", "-0.3"), asset("ETH", "\u4EE5\u592A\u5E63", "crypto", "-0.4"), asset("TSLA", "\u7279\u65AF\u62C9", "stock", "-0.4"), asset("NVDA", "\u82F1\u5049\u9054", "stock", "-0.3")];
const DEMO_SCENARIOS = [
  { id: "demo-sync", name: "\u540C\u6B65\u4E0B\u8DCC", origin: "demo", shocks: DEMO_SHOCKS },
  ...DEMO_SHOCKS.map((shock) => ({ id: `demo-${riskKey(shock.target)}`, name: `${shock.target.name}\u55AE\u9805\u4E0B\u8DCC`, origin: "demo", shocks: [shock] }))
];
function shockProblem(shock) {
  const change = parseDecimal(shock.change);
  if (change === null || change >= ZERO || change < -ONE) return "shock_invalid";
  return shock.holdingDays === void 0 || Number.isInteger(shock.holdingDays) && shock.holdingDays > 0 && shock.holdingDays <= 366 ? null : "shock_period_invalid";
}
const targetKey = (target) => target.kind === "asset" ? riskKey(target) : `theme|${target.theme}`;
function runStress(risk, scenario) {
  const base = { id: scenario.id, name: scenario.name, origin: scenario.origin, shocks: scenario.shocks };
  const net = parseDecimal(risk.netAssetsHKD);
  const problems = scenario.shocks.map(shockProblem).filter((problem) => problem !== null);
  const keys = scenario.shocks.map((shock) => targetKey(shock.target));
  if (!keys.length) problems.push("shock_invalid");
  if (new Set(keys).size !== keys.length) problems.push("shock_duplicated");
  if (risk.status !== "available" || net === null || problems.length) {
    return {
      ...base,
      status: "unavailable",
      reasons: problems.length ? [...new Set(problems)] : risk.reasons,
      items: [],
      lossHKD: null,
      lossShareOfNet: null,
      netBeforeHKD: risk.netAssetsHKD,
      netAfterHKD: null,
      availableCashHKD: null,
      largest: null,
      uncovered: []
    };
  }
  const assets = new Map(scenario.shocks.flatMap((shock) => shock.target.kind === "asset" ? [[riskKey(shock.target), shock]] : []));
  const themes = scenario.shocks.flatMap((shock) => shock.target.kind === "theme" ? [{ theme: shock.target.theme, change: decimal(shock.change) }] : []);
  const positions = [...risk.underlyings, ...risk.shorts];
  const related = /* @__PURE__ */ new Set([
    ...themes.map((entry) => entry.theme),
    ...positions.filter((entry) => assets.has(entry.key)).flatMap((entry) => entry.themes),
    ...risk.targetThemes.filter((entry) => assets.has(entry.key)).flatMap((entry) => entry.themes)
  ]);
  const items = [];
  const uncovered = [];
  const omit = (entry, reason) => uncovered.push({ key: entry.key, name: entry.name, ticker: entry.ticker, valueHKD: entry.valueHKD, reason });
  for (const entry of positions) {
    const direct = assets.get(entry.key);
    let change = null;
    if (entry.opaque === "fund_unknown_part") {
      omit(entry, "fund_unknown_part");
      continue;
    }
    if (entry.opaque === "leveraged") {
      if (!direct || direct.holdingDays === void 0) {
        omit(entry, "leverage_model_missing");
        continue;
      }
      change = decimal(direct.change);
    } else if (direct) change = decimal(direct.change);
    else if (entry.opaque) {
      omit(entry, "fund_not_expanded");
      continue;
    } else {
      const matched = themes.filter(({ theme }) => entry.themes.includes(theme) && !(PRICE_THEMES.includes(theme) && isListedClass(entry.assetType))).map((shock) => shock.change);
      if (matched.length) change = matched.reduce((worst, value) => value < worst ? value : worst);
    }
    if (change === null) {
      const contract = [...assets.keys()].some((key) => key.endsWith("|") && entry.key.startsWith(key));
      if (contract || entry.themes.some((theme) => related.has(theme))) omit(entry, "related_no_model");
      continue;
    }
    const loss2 = -multiply(decimal(entry.valueHKD), change);
    items.push({ key: entry.key, name: entry.name, ticker: entry.ticker, valueHKD: entry.valueHKD, change: toText(change), lossHKD: toText(loss2), held: true, loss: loss2 });
  }
  for (const shock of scenario.shocks) {
    if (shock.target.kind !== "asset" || positions.some((entry) => entry.key === riskKey(shock.target))) continue;
    const target = shock.target;
    const fund = risk.funds.find((entry) => entry.status === "expanded" && riskKey({ ...target, ticker: entry.ticker }) === riskKey(target));
    if (fund) omit({ key: riskKey(target), name: fund.name, ticker: fund.ticker, valueHKD: fund.valueHKD }, "fund_already_expanded");
    else items.push({ key: riskKey(target), name: target.name ?? target.ticker, ticker: target.ticker, valueHKD: "0", change: toText(decimal(shock.change)), lossHKD: "0", held: false, loss: ZERO });
  }
  items.sort((left, right) => left.loss === right.loss ? 0 : left.loss > right.loss ? -1 : 1);
  const loss = sum(items.map((entry) => entry.loss));
  const largest = items[0]?.loss > ZERO ? items[0] : null;
  return {
    ...base,
    status: "available",
    reasons: [...risk.defence.borrowingHKD !== "0" ? ["borrowing_held_constant"] : [], ...positions.some((entry) => !entry.classified && !assets.has(entry.key)) ? ["unclassified_unchanged"] : [], ...net <= ZERO ? ["denominator_not_positive"] : []],
    items: items.map(({ loss: _loss, ...entry }) => entry),
    lossHKD: toText(loss),
    lossShareOfNet: net > ZERO ? toText(divide(loss, net)) : null,
    netBeforeHKD: toText(net),
    netAfterHKD: toText(net - loss),
    availableCashHKD: risk.defence.cashHKD,
    largest: largest && { name: largest.name, ticker: largest.ticker, lossHKD: largest.lossHKD },
    uncovered: uncovered.sort((left, right) => Number(decimal(right.valueHKD) - decimal(left.valueHKD)))
  };
}
export {
  DEMO_SCENARIOS,
  runStress,
  shockProblem,
  targetKey
};
