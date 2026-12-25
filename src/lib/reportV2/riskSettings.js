import { decimal, multiply, ONE, parseDecimal, toText, ZERO } from "./decimal.js";
import { compositionProblem, RISK_THEMES, riskKey } from "./exposure.js";
import { hongKongDate, hongKongMidnight, parseInstant } from "./period.js";
import { describeReason } from "./present.js";
import { SettingsError } from "./settingsError.js";
import { shockProblem, targetKey } from "./stress.js";
const RISK_ACTIONS = ["risk-profile-set", "risk-fund-add", "risk-loan-add", "risk-aave-add", "risk-scenario-set", "risk-scenario-remove", "risk-rule-add", "risk-defence-add"];
const MAX_BYTES = 7e5;
const MAX_CONSTITUENTS = 600;
const record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const words = (value, label, max = 500) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new SettingsError(`\u8ACB\u586B\u5BEB${label}\uFF0C\u6700\u591A${max}\u5B57\u3002`);
  return value.trim();
};
const optional = (value, label, max = 100) => value === void 0 || value === null || value === "" ? null : words(value, label, max);
const day = (value, label) => {
  if (typeof value !== "string" || hongKongMidnight(value) === null) throw new SettingsError(`${label}\u7121\u6548\u3002`);
  return value;
};
const pastDay = (value, label, now) => {
  const date = day(value, label);
  if (date > hongKongDate(now)) throw new SettingsError(`${label}\u4E0D\u53EF\u9072\u65BC\u4ECA\u65E5\u3002`);
  return date;
};
const number = (value, label, allowZero = false) => {
  const parsed = parseDecimal(value);
  if (parsed === null || parsed < ZERO || !allowZero && parsed === ZERO) throw new SettingsError(`${label}\u9808\u70BA${allowZero ? "\u96F6\u6216" : ""}\u6B63\u6578\u3002`);
  return toText(parsed);
};
const numberOrNull = (value, label, allowZero = false) => value === void 0 || value === null || value === "" ? null : number(value, label, allowZero);
const entries = (value, label, max) => {
  if (!Array.isArray(value) || value.length > max) throw new SettingsError(`${label}\u7121\u6548\uFF0C\u6700\u591A ${max} \u9805\u3002`);
  return value.map(record);
};
const chosen = (value, allowed, label) => {
  if (!allowed.includes(value)) throw new SettingsError(`\u8ACB\u9078\u64C7${label}\u3002`);
  return value;
};
const subset = (value, allowed, label) => {
  if (!Array.isArray(value) || value.some((entry) => !allowed.includes(entry)) || new Set(value).size !== value.length) throw new SettingsError(`${label}\u7121\u6548\u3002`);
  return allowed.filter((entry) => value.includes(entry));
};
function instrument(value) {
  const ticker = words(value.ticker, "\u4EE3\u865F", 40);
  const currency = typeof value.currency === "string" ? value.currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new SettingsError("\u5E63\u5225\u9808\u70BA\u4E09\u500B\u82F1\u6587\u5B57\u6BCD\uFF0C\u4F8B\u5982 HKD\u3002");
  return { ticker: ticker.toUpperCase(), assetType: chosen(value.assetType, ["stock", "etf", "bond", "crypto", "cash"], "\u8CC7\u7522\u985E\u578B"), currency };
}
function parseProfile(value) {
  const raw = record(value);
  const base = instrument(raw);
  const name = optional(raw.name, "\u540D\u7A31", 200);
  const profile = { ...base, ...name ? { name } : {} };
  const themes = Object.entries(record(raw.themes)).filter(([, on]) => on !== void 0 && on !== null);
  if (themes.some(([theme, on]) => !RISK_THEMES.includes(theme) || typeof on !== "boolean")) throw new SettingsError("\u4E3B\u984C\u5206\u985E\u7121\u6548\u3002");
  if (themes.length) profile.themes = Object.fromEntries(themes);
  if (raw.leverage) profile.leverage = chosen(raw.leverage, ["none", "leveraged"], "\u69D3\u687F\u985E\u5225");
  if (raw.defence) {
    const defence = record(raw.defence);
    const kind = chosen(defence.kind, ["restricted", "treasury_bill"], "\u9632\u5B88\u985E\u5225");
    if (kind === "restricted" !== (base.assetType === "cash") || kind === "treasury_bill" && base.assetType !== "bond") throw new SettingsError("\u53D7\u9650\u5236\u53EA\u9069\u7528\u65BC\u73FE\u91D1\uFF0C\u77ED\u671F\u570B\u5EAB\u5238\u53EA\u9069\u7528\u65BC\u50B5\u5238\u3002");
    if (kind === "treasury_bill" && typeof defence.pledged !== "boolean") throw new SettingsError("\u8ACB\u8A3B\u660E\u570B\u5EAB\u5238\u662F\u5426\u5DF2\u62B5\u62BC\u3002");
    profile.defence = kind === "restricted" ? { kind } : { kind, maturity: day(defence.maturity, "\u5230\u671F\u65E5"), pledged: defence.pledged };
  }
  return profile;
}
function parseFund(value, now) {
  const raw = record(value);
  const base = instrument(raw);
  const constituents = entries(raw.constituents, "\u57FA\u91D1\u6210\u5206", MAX_CONSTITUENTS).map((entry) => {
    const name = optional(entry.name, "\u6210\u5206\u540D\u7A31", 200);
    return { ...instrument(entry), ...name ? { name } : {}, weight: number(entry.weight, "\u6210\u5206\u6B0A\u91CD") };
  });
  const fund = { ...base, id: globalThis.crypto.randomUUID(), asOf: pastDay(raw.asOf, "\u6210\u5206\u65E5\u671F", now), publishedAt: pastDay(raw.publishedAt, "\u516C\u4F48\u65E5\u671F", now), source: words(raw.source, "\u6210\u5206\u4F86\u6E90", 300), constituents };
  if (fund.asOf > fund.publishedAt) throw new SettingsError("\u516C\u4F48\u65E5\u671F\u4E0D\u53EF\u65E9\u65BC\u6210\u5206\u65E5\u671F\u3002");
  const problem = compositionProblem(fund);
  if (problem) throw new SettingsError(`${describeReason(problem)}\u3002`);
  if (constituents.some((entry) => riskKey(entry) === riskKey(base))) throw new SettingsError("\u57FA\u91D1\u6210\u5206\u4E0D\u53EF\u5305\u62EC\u57FA\u91D1\u81EA\u8EAB\u3002");
  return fund;
}
function parseLoan(value, loans, now) {
  const raw = record(value);
  if (raw.id && !loans.some((entry) => entry.id === raw.id)) throw new SettingsError("\u627E\u4E0D\u5230\u6240\u9078\u501F\u8CB8\u3002", 404);
  const currency = typeof raw.currency === "string" ? raw.currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new SettingsError("\u5E63\u5225\u9808\u70BA\u4E09\u500B\u82F1\u6587\u5B57\u6BCD\uFF0C\u4F8B\u5982 HKD\u3002");
  if (raw.dueDate !== null && !raw.dueDate) throw new SettingsError("\u8ACB\u586B\u5BEB\u5230\u671F\u65E5\uFF0C\u6216\u8A3B\u660E\u6C92\u6709\u56FA\u5B9A\u9084\u6B3E\u671F\u3002");
  return { id: raw.id || globalThis.crypto.randomUUID(), name: words(raw.name, "\u501F\u8CB8\u540D\u7A31", 100), currency, principal: number(raw.principal, "\u672C\u91D1", true), dueDate: raw.dueDate === null ? null : day(raw.dueDate, "\u5230\u671F\u65E5"), asOf: pastDay(raw.asOf, "\u7D00\u9304\u65E5\u671F", now) };
}
function parseAave(value, now) {
  const raw = record(value);
  const asOf = optional(raw.asOf, "\u8CC7\u6599\u6642\u9593", 40);
  const at = asOf === null ? null : parseInstant(asOf);
  if (asOf !== null && (at === null || at > now)) throw new SettingsError("\u8CC7\u6599\u6642\u9593\u9808\u5305\u542B\u65E5\u671F\u3001\u6642\u9593\u53CA\u6642\u5340\uFF0C\u4E26\u4E14\u4E0D\u53EF\u9072\u65BC\u73FE\u5728\u3002");
  const market = words(raw.market, "\u5E02\u5834\u540D\u7A31", 100);
  const asset = (entry) => ({ ticker: words(entry.ticker, "\u4EE3\u865F", 40).toUpperCase(), quantity: numberOrNull(entry.quantity, "\u6578\u91CF", true), price: numberOrNull(entry.price, "\u93C8\u4E0A\u50F9\u683C") });
  return {
    // 同一市場及帳戶名稱視為同一帳戶，較新的紀錄取代較舊者。
    id: market,
    market,
    mode: optional(raw.mode, "\u9069\u7528\u6A21\u5F0F"),
    asOf,
    source: words(raw.source, "\u8CC7\u6599\u4F86\u6E90", 300),
    collaterals: entries(raw.collaterals, "\u62B5\u62BC\u54C1", 30).map((entry) => {
      const threshold = numberOrNull(entry.liquidationThreshold, "\u6E05\u7B97\u9580\u6ABB");
      if (threshold !== null && decimal(threshold) > ONE) throw new SettingsError("\u6E05\u7B97\u9580\u6ABB\u4E0D\u53EF\u8D85\u904E 100%\u3002");
      return { ...asset(entry), liquidationThreshold: threshold };
    }),
    debts: raw.debts === null ? null : entries(raw.debts, "\u501F\u6B3E", 30).map(asset)
  };
}
function parseScenario(value) {
  const raw = record(value);
  const shocks = entries(raw.shocks, "\u5047\u8A2D\u8DCC\u5E45", 20).map((entry) => {
    const target = record(entry.target);
    const name = target.kind === "asset" ? optional(target.name, "\u540D\u7A31", 200) : null;
    const shock = {
      target: target.kind === "theme" ? { kind: "theme", theme: chosen(target.theme, RISK_THEMES, "\u4E3B\u984C") } : { kind: "asset", ...instrument(target), ...name ? { name } : {} },
      change: String(entry.change ?? ""),
      ...entry.holdingDays === void 0 || entry.holdingDays === null || entry.holdingDays === "" ? {} : { holdingDays: Number(entry.holdingDays) }
    };
    const problem = shockProblem(shock);
    if (problem) throw new SettingsError(`${describeReason(problem)}\u3002`);
    return { ...shock, change: toText(parseDecimal(shock.change)) };
  });
  if (!shocks.length) throw new SettingsError("\u8ACB\u586B\u5BEB\u6700\u5C11\u4E00\u9805\u5047\u8A2D\u8DCC\u5E45\u3002");
  if (new Set(shocks.map((shock) => targetKey(shock.target))).size !== shocks.length) throw new SettingsError(`${describeReason("shock_duplicated")}\u3002`);
  return { id: globalThis.crypto.randomUUID(), name: words(raw.name, "\u60C5\u5883\u540D\u7A31", 60), origin: "user", shocks };
}
function versionFields(raw, version, now) {
  const effectiveFrom = day(raw.effectiveFrom, "\u751F\u6548\u65E5\u671F");
  if (effectiveFrom < hongKongDate(now)) throw new SettingsError("\u751F\u6548\u65E5\u671F\u4E0D\u53EF\u65E9\u65BC\u4ECA\u65E5\uFF0C\u653F\u7B56\u4E0D\u53EF\u8FFD\u6EAF\u5957\u7528\u3002");
  if (typeof raw.confirmed !== "boolean") throw new SettingsError("\u8ACB\u8A3B\u660E\u662F\u5426\u5DF2\u78BA\u8A8D\u63A1\u7528\u3002");
  return { version, effectiveFrom, recordedAt: new Date(now).toISOString(), reason: words(raw.reason, "\u7406\u7531"), confirmed: raw.confirmed };
}
function parseMetric(value) {
  const raw = record(value);
  const kind = chosen(raw.kind, ["largest_holding", "theme", "defence_net", "borrowing", "health_factor"], "\u76E3\u5BDF\u9805\u76EE");
  if (kind !== "theme") return { kind };
  const themes = subset(raw.themes, RISK_THEMES, "\u4E3B\u984C");
  if (!themes.length) throw new SettingsError("\u8ACB\u9078\u64C7\u6700\u5C11\u4E00\u500B\u4E3B\u984C\u3002");
  return { kind, themes };
}
function parseRule(value, rules, now) {
  const raw = record(value);
  const versions = rules.filter((rule) => rule.ruleId === raw.ruleId).sort((left, right) => left.version - right.version);
  const latest = versions.at(-1);
  if (raw.ruleId && !latest) throw new SettingsError("\u627E\u4E0D\u5230\u6240\u9078\u8B66\u6212\u7DDA\u3002", 404);
  const fields = versionFields(raw.retired ? { ...raw, confirmed: true } : raw, (latest?.version ?? 0) + 1, now);
  if (raw.retired) {
    if (!latest) throw new SettingsError("\u627E\u4E0D\u5230\u6240\u9078\u8B66\u6212\u7DDA\u3002", 404);
    return { ...latest, ...fields, retired: true };
  }
  const { retired: _retired, ...kept } = latest ?? {};
  const metric = latest ? kept.metric : parseMetric(raw.metric);
  const denominator = latest ? kept.denominator : metric.kind === "health_factor" ? null : chosen(raw.denominator, ["net_assets", "positive_assets"], "\u5206\u6BCD");
  const threshold = parseDecimal(raw.threshold);
  if (threshold === null || threshold < ZERO && metric.kind !== "defence_net" || denominator !== null && metric.kind !== "borrowing" && threshold > ONE) throw new SettingsError("\u9580\u6ABB\u7121\u6548\u3002");
  return { ruleId: latest?.ruleId ?? globalThis.crypto.randomUUID(), ...fields, metric, denominator, comparator: chosen(raw.comparator, [">", ">=", "<", "<="], "\u6BD4\u8F03\u65B9\u5F0F"), threshold: toText(threshold), release: words(raw.release, "\u89E3\u9664\u689D\u4EF6") };
}
function parseDefence(value, policies, now) {
  const raw = record(value);
  const include = subset(raw.include, ["cash", "treasury_bill", "stablecoin", "bond"], "\u5305\u542B\u8CC7\u7522");
  if (!include.length) throw new SettingsError("\u8ACB\u9078\u64C7\u6700\u5C11\u4E00\u985E\u53EF\u7528\u8CC7\u7522\u3002");
  return { ...versionFields(raw, (policies.at(-1)?.version ?? 0) + 1, now), include, deduct: subset(raw.deduct, ["negative_cash", "borrowing", "other_negative"], "\u6263\u9664\u8CA0\u50B5") };
}
const profileId = (profile) => `${riskKey(profile)}|${profile.assetType === "cash" ? profile.name ?? "" : ""}`;
function changeRiskSettings(current, change, now) {
  const next = { ...current, version: current.version + 1 };
  if (change.action === "risk-profile-set") {
    const profile = parseProfile(change.profile);
    const others = next.profiles.filter((entry) => profileId(entry) !== profileId(profile));
    next.profiles = profile.themes || profile.leverage || profile.defence ? [...others, profile] : others;
  } else if (change.action === "risk-fund-add") next.funds = [...next.funds, parseFund(change.fund, now)];
  else if (change.action === "risk-loan-add") next.loans = [...next.loans, parseLoan(change.loan, next.loans, now)];
  else if (change.action === "risk-aave-add") next.aave = [...next.aave, parseAave(change.position, now)];
  else if (change.action === "risk-scenario-set") {
    if (next.scenarios.length >= 10) throw new SettingsError("\u6700\u591A\u4FDD\u5B58\u5341\u500B\u60C5\u5883\uFF0C\u8ACB\u5148\u522A\u9664\u4E0D\u9700\u8981\u7684\u60C5\u5883\u3002");
    next.scenarios = [...next.scenarios, parseScenario(change.scenario)];
  } else if (change.action === "risk-scenario-remove") {
    if (!next.scenarios.some((entry) => entry.id === change.scenarioId)) throw new SettingsError("\u627E\u4E0D\u5230\u9019\u500B\u60C5\u5883\u3002", 404);
    next.scenarios = next.scenarios.filter((entry) => entry.id !== change.scenarioId);
  } else if (change.action === "risk-rule-add") next.rules = [...next.rules, parseRule(change.rule, next.rules, now)];
  else if (change.action === "risk-defence-add") next.defence = [...next.defence, parseDefence(change.policy, next.defence, now)];
  else throw new SettingsError("\u4E0D\u652F\u63F4\u7684\u8A2D\u5B9A\u64CD\u4F5C\u3002");
  if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_BYTES) throw new SettingsError("\u98A8\u96AA\u8A2D\u5B9A\u5DF2\u9054\u5BB9\u91CF\u4E0A\u9650\uFF0C\u672A\u6709\u5132\u5B58\u3002\u8ACB\u6E1B\u5C11\u57FA\u91D1\u6210\u5206\u7684\u9805\u76EE\u3002");
  return next;
}
const lines = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => line.split(/[,，\t]/).map((cell) => cell.trim()));
const fraction = (value) => {
  const parsed = parseDecimal((value ?? "").replace(/[%％]$/, "").trim());
  return parsed === null ? "" : toText(multiply(parsed, decimal("0.01")));
};
const typeNames = { \u80A1\u7968: "stock", \u57FA\u91D1: "etf", \u50B5\u5238: "bond", \u52A0\u5BC6\u8CC7\u7522: "crypto", \u73FE\u91D1: "cash" };
const parseConstituentText = (text, currency) => lines(text).map(([ticker, weight, name, type, own]) => ({ ticker, weight: fraction(weight), ...name ? { name } : {}, assetType: type ? typeNames[type] ?? type : "stock", currency: own || currency }));
const parseAaveText = (text) => lines(text).map(([ticker, quantity, price, threshold]) => ({ ticker, quantity: quantity || null, price: price || null, liquidationThreshold: threshold ? fraction(threshold) || threshold : null }));
export {
  RISK_ACTIONS,
  changeRiskSettings,
  chosen,
  day,
  entries,
  instrument,
  number,
  optional,
  parseAaveText,
  parseConstituentText,
  pastDay,
  record,
  words
};
