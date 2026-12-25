import { decimal, divide, parseDecimal, toText, ZERO } from "./decimal.js";
import { largestUnderlying } from "./exposure.js";
import { describeReasons, flowStatusLabels, formatAmount, formatHongKongTime, formatRatio, toolsFor } from "./present.js";
import { formatFactor, metricLabel, ruleLimit, themeLabels } from "./presentPhase3.js";
import { actionText, narrativeStatusText, scopeLabels } from "./presentPhase4.js";
const HOME_FOLLOW_UPS = 3;
const NO_THRESHOLD = "\u672A\u8A2D\u5B9A\u8B66\u6212\u7DDA";
const NO_THRESHOLD_NOTE = "\u672A\u8A2D\u5B9A\u8B66\u6212\u7DDA\u7684\u9805\u76EE\u53EA\u5217\u5BE6\u969B\u4F54\u6BD4\uFF0C\u4E0D\u5224\u5B9A\u504F\u9AD8\u6216\u5B89\u5168\u3002";
const signOf = (value) => {
  const parsed = parseDecimal(value);
  return parsed === null ? null : parsed > ZERO ? 1 : parsed < ZERO ? -1 : 0;
};
const direction = (value) => ({ 1: "up", [-1]: "down" })[signOf(value)] ?? null;
const join = (...parts) => parts.filter(Boolean).join("\uFF5C");
function bestReturn({ performance }) {
  const candidates = [["\u6B63\u5F0F\u81EA\u7136\u6708\u56DE\u5831", performance.formalMonth], ["\u81EA\u7136\u6708\u4F30\u7B97\u56DE\u5831", performance.estimatedMonth], ["\u5FEB\u7167\u671F\u9593\u56DE\u5831", performance.snapshotPeriod]];
  const found = candidates.find(([, entry]) => entry.value !== null);
  return found ? { label: found[0], entry: found[1] } : null;
}
const missingScopes = ({ evidence }) => (evidence?.scopes ?? []).filter((entry) => entry.status === "missing");
const macroTag = (facts) => {
  const missing = missingScopes(facts).length;
  return !facts.evidence || missing === facts.evidence.scopes.length ? { text: "\u5B8F\u89C0\u8CC7\u6599\u7F3A\u5931", tone: "pending" } : missing ? { text: "\u5B8F\u89C0\u8CC7\u6599\u4E0D\u5168", tone: "pending" } : { text: "\u5B8F\u89C0\u8CC7\u6599\u5DF2\u53D6\u5F97", tone: "info" };
};
function summarize(facts, money) {
  const { performance, flows } = facts;
  const [change, result, flow] = [performance.assetChangeHKD, performance.investmentResultHKD, flows.windowNetExternalHKD].map(signOf);
  const size = (value) => money(value?.replace(/^-/, ""));
  const balance = change === null ? "\u672A\u80FD\u8A08\u7B97\u6DE8\u8CC7\u7522\u8B8A\u5316" : change === 0 ? "\u6DE8\u8CC7\u7522\u4E0D\u8B8A" : `\u6DE8\u8CC7\u7522${change > 0 ? "\u4E0A\u5347" : "\u4E0B\u8DCC"} ${size(performance.assetChangeHKD)}`;
  const outcome = result === null ? "" : result === 0 ? "\u6295\u8CC7\u640D\u76CA\u70BA\u96F6" : `\u6295\u8CC7${result > 0 ? "\u7372\u5229" : "\u8667\u640D"} ${size(performance.investmentResultHKD)}`;
  const first = result === null ? `${balance}${change === null ? "" : "\uFF0C\u5305\u542B\u51FA\u5165\u91D1"}\uFF1B${describeReasons(performance.investmentResultReasons) || "\u6295\u8CC7\u640D\u76CA\u672A\u80FD\u63D0\u4F9B"}\uFF0C\u66AB\u4E0D\u5224\u65B7\u76C8\u8667\u3002` : flow === 1 && change === 1 && result === -1 ? `\u6DE8\u5165\u91D1\u4EE4\u7D50\u9918\u4E0A\u5347\uFF0C${outcome}\u3002` : flow === -1 && change === -1 && result === 1 ? `\u6DE8\u63D0\u6B3E\u4EE4\u7D50\u9918\u4E0B\u8DCC\uFF0C${outcome}\u3002` : flow === 0 || flow === null ? `${balance}\uFF0C${outcome}\u3002` : `${balance}\uFF0C\u7576\u4E2D${flow > 0 ? "\u6DE8\u5165\u91D1" : "\u6DE8\u63D0\u6B3E"} ${size(flows.windowNetExternalHKD)}\uFF0C${outcome}\u3002`;
  const best = result === null ? null : bestReturn(facts);
  const missing = missingScopes(facts);
  const market = !facts.evidence || missing.length === facts.evidence.scopes.length ? "\u5916\u90E8\u5E02\u5834\u8CC7\u6599\u6709\u7F3A\u53E3\uFF0C\u672A\u80FD\u5224\u65B7\u5E02\u5834\u539F\u56E0\u3002" : missing.length ? `\u6B20\u7F3A${missing.map((entry) => scopeLabels[entry.scope]).join("\u3001")}\u7684\u622A\u6B62\u524D\u8CC7\u6599\uFF0C\u4E0D\u4F5C\u76F8\u95DC\u5E02\u5834\u6B78\u56E0\u3002` : "";
  return [first, best ? `${best.label}\u70BA ${formatRatio(best.entry.value)}\u3002` : "", market].join("");
}
function shareText(valueHKD, facts) {
  const { closing } = facts.balances;
  for (const [label, base] of [["\u6DE8\u8CC7\u7522", closing?.netAssetsHKD], ["\u6B63\u503C\u8CC7\u7522", closing?.positiveAssetsHKD]]) {
    const total = parseDecimal(base);
    if (total !== null && total > ZERO) return `\u4F54${label} ${formatRatio(toText(divide(decimal(valueHKD), total)), {})}`;
  }
  return "\u5206\u6BCD\u7121\u6548\uFF0C\u4E0D\u8A08\u7B97\u4F54\u6BD4";
}
const ruleTags = {
  triggered: { text: "\u5DF2\u89F8\u767C\u8B66\u6212\u7DDA", tone: "alert" },
  not_triggered: { text: "\u672A\u89F8\u767C\u8B66\u6212\u7DDA", tone: "neutral" },
  unavailable: { text: "\u672A\u80FD\u5224\u65B7", tone: "pending" },
  example: { text: NO_THRESHOLD, tone: "neutral" }
};
const observedText = (rule) => rule.observed === null ? "" : `\u73FE\u70BA ${rule.denominator === null ? formatFactor(rule.observed) : formatRatio(rule.observed, {})}`;
const ruleNote = (rule) => join(`\u689D\u4EF6\uFF1A${ruleLimit(rule)}`, observedText(rule), describeReasons(rule.reasons));
function largestHolding(facts, money) {
  const { closing } = facts.balances;
  const missing = (value, ...note) => ({ value, note, unknown: true });
  if (!closing) return missing("\u7F3A\u5C11\u671F\u672B\u5FEB\u7167\uFF0C\u672A\u80FD\u5217\u51FA");
  const securities = facts.holdings.filter((entry) => entry.assetType !== "cash");
  const unpriced = securities.filter((entry) => entry.valueHKD === null);
  const priced = securities.filter((entry) => signOf(entry.valueHKD) === 1);
  const larger = (best, entry) => best === null || decimal(entry.valueHKD) > decimal(best.valueHKD) ? entry : best;
  if (!closing.complete) {
    const names = unpriced.length ? `${unpriced.slice(0, 3).map((entry) => entry.name || entry.ticker).join("\u3001")}${unpriced.length > 3 ? "\u7B49" : ""}` : "";
    const gap = unpriced.length ? `${unpriced.length} \u9805\u8B49\u5238\u6216\u52A0\u5BC6\u8CC7\u7522\u7F3A\u5C11\u50F9\u683C\u6216\u532F\u7387\uFF08${names}\uFF09` : "\u671F\u672B\u4F30\u503C\u4E0D\u5B8C\u6574\uFF0C\u90E8\u5206\u8CC7\u7522\u6216\u672A\u5217\u5165\u5FEB\u7167";
    const best = priced.reduce(larger, null);
    if (!best) return missing(unpriced.length ? `\u4ECD\u6301\u6709 ${unpriced.length} \u9805\u8B49\u5238\u6216\u52A0\u5BC6\u8CC7\u7522\uFF0C\u672A\u80FD\u4F30\u503C` : "\u671F\u672B\u4F30\u503C\u4E0D\u5B8C\u6574\uFF0C\u672A\u80FD\u5217\u51FA", gap);
    return missing(`${best.name}\uFF08\u53EA\u9650\u5DF2\u4F30\u503C\u9805\u76EE\uFF09`, money(best.valueHKD), `\u6392\u540D\u53EA\u5305\u62EC ${priced.length} \u9805\u5DF2\u4F30\u503C\u6301\u5009\uFF1B${gap}\uFF0C\u672A\u8A08\u5165\u6392\u540D\uFF0C\u5BE6\u969B\u6700\u5927\u8CC7\u7522\u53EF\u80FD\u4E0D\u540C`, "\u4F30\u503C\u4E0D\u5B8C\u6574\uFF0C\u4E0D\u8A08\u7B97\u4F54\u6BD4");
  }
  const risk = facts.risk?.status === "available" ? facts.risk : null;
  const hidden = (risk?.underlyings ?? []).filter((entry) => entry.opaque === "fund_not_expanded" || entry.opaque === "fund_unknown_part");
  const top = risk ? largestUnderlying(risk.underlyings) : priced.reduce(larger, null);
  const scope = hidden.length ? `\u6392\u540D\u4E0D\u5305\u62EC ${hidden.length} \u9805\u672A\u5C55\u958B\u6216\u6210\u5206\u672A\u660E\u7684\u57FA\u91D1\u90E8\u5206` : "";
  if (top) return { value: `${top.name} ${shareText(top.valueHKD, facts)}`, note: [risk ? "\u5DF2\u8A08\u5165\u57FA\u91D1\u5E95\u5C64" : "\u53EA\u8A08\u76F4\u63A5\u6301\u5009", scope, money(top.valueHKD)], unknown: false };
  if (hidden.length) return missing("\u53EA\u6301\u6709\u672A\u5C55\u958B\u7684\u57FA\u91D1\uFF0C\u672A\u80FD\u5217\u51FA\u55AE\u4E00\u8CC7\u7522", scope);
  return { value: securities.some((entry) => signOf(entry.valueHKD) === -1) ? "\u6C92\u6709\u6B63\u503C\u7684\u8B49\u5238\u6216\u52A0\u5BC6\u8CC7\u7522" : "\u6C92\u6709\u8B49\u5238\u6216\u52A0\u5BC6\u8CC7\u7522\u6301\u5009", note: [], unknown: false };
}
function buildRisks(facts, money) {
  const { risk, stress } = facts;
  const available = risk?.status === "available" ? risk : null;
  const rules = (available?.rules ?? []).filter((rule) => rule.confirmed);
  const against = (matches) => {
    const own = rules.filter((rule2) => matches(rule2.metric));
    const rule = own.find((entry) => entry.status === "triggered") ?? own.find((entry) => entry.status === "unavailable") ?? own[0];
    return rule ? { tag: ruleTags[rule.status], limit: ruleNote(rule) } : { tag: { text: NO_THRESHOLD, tone: "neutral" }, limit: "" };
  };
  const risks = [];
  const holding = largestHolding(facts, money);
  const holdingRule = against((metric) => metric.kind === "largest_holding");
  risks.push({ key: "holding", label: "\u6700\u5927\u55AE\u4E00\u8CC7\u7522", value: holding.value, note: join(...holding.note, holdingRule.limit), tag: holding.unknown && !holdingRule.limit ? ruleTags.unavailable : holdingRule.tag, block: "06" });
  const theme = available?.themes.filter((entry) => entry.valueHKD !== "0").reduce((best, entry) => best === null || decimal(entry.valueHKD) > decimal(best.valueHKD) ? entry : best, null);
  if (available) {
    const themeRule = against((metric) => metric.kind === "theme" && metric.themes.length === 1 && metric.themes[0] === theme?.theme);
    risks.push(theme ? { key: "theme", label: "\u6700\u5927\u4E3B\u984C", value: `${themeLabels[theme.theme]} ${shareText(theme.valueHKD, facts)}`, note: join(money(theme.valueHKD), "\u5404\u4E3B\u984C\u53EF\u91CD\u758A\uFF0C\u4E0D\u53EF\u76F8\u52A0", themeRule.limit), tag: themeRule.tag, block: "06" } : { key: "theme", label: "\u6700\u5927\u4E3B\u984C", value: "\u6C92\u6709\u5DF2\u6B78\u985E\u7684\u4E3B\u984C\u6301\u5009", note: "", tag: themeRule.tag, block: "06" });
  }
  const worst = (stress?.scenarios ?? []).filter((entry) => entry.status === "available" && signOf(entry.lossHKD) === 1).reduce((best, entry) => best === null || decimal(entry.lossHKD) > decimal(best.lossHKD) ? entry : best, null);
  if (available) risks.push(worst ? { key: "stress", label: "\u58D3\u529B\u6E2C\u8A66\u6700\u5927\u640D\u5931", value: money(`-${worst.lossHKD}`, true), note: join(worst.name, worst.lossShareOfNet === null ? "" : `\u4F54\u6DE8\u8CC7\u7522 ${formatRatio(worst.lossShareOfNet, {})}`, worst.uncovered.length ? `\u53E6\u6709 ${worst.uncovered.length} \u9805\u672A\u6DB5\u84CB` : ""), tag: { text: "\u5047\u8A2D\u60C5\u5883", tone: "neutral" }, block: "07" } : { key: "stress", label: "\u58D3\u529B\u6E2C\u8A66\u6700\u5927\u640D\u5931", value: "\u6240\u5217\u60C5\u5883\u6C92\u6709\u640D\u5931", note: "\u53EA\u53CD\u6620\u5DF2\u8A2D\u5B9A\u7684\u5047\u8A2D\u8DCC\u5E45", tag: { text: "\u5047\u8A2D\u60C5\u5883", tone: "neutral" }, block: "07" });
  const count = (status) => rules.filter((rule) => rule.status === status).length;
  const [triggered, unknown] = [rules.filter((rule) => rule.status === "triggered"), count("unavailable")];
  if (risk?.status === "unavailable") risks.push({ key: "rules", label: "\u5DF2\u78BA\u8A8D\u8B66\u6212\u7DDA", value: "\u672A\u80FD\u8A55\u4F30", note: join(describeReasons(risk.reasons), "\u4F30\u503C\u88DC\u9F4A\u5F8C\u624D\u53EF\u5224\u65B7\u662F\u5426\u89F8\u767C"), tag: ruleTags.unavailable, block: "06" });
  else risks.push(rules.length ? {
    key: "rules",
    label: "\u5DF2\u78BA\u8A8D\u8B66\u6212\u7DDA",
    value: triggered.length ? `${triggered.length} \u689D\u5DF2\u89F8\u767C\uFF0C\u5171 ${rules.length} \u689D` : unknown ? `${unknown} \u689D\u672A\u80FD\u5224\u65B7\uFF0C\u5171 ${rules.length} \u689D` : `${rules.length} \u689D\u5747\u672A\u89F8\u767C`,
    note: join(triggered.map((rule) => metricLabel(rule.metric)).join("\u3001"), NO_THRESHOLD_NOTE),
    tag: triggered.length ? ruleTags.triggered : unknown ? ruleTags.unavailable : ruleTags.not_triggered,
    block: "06"
  } : { key: "rules", label: "\u5DF2\u78BA\u8A8D\u8B66\u6212\u7DDA", value: "\u672A\u8A2D\u5B9A", note: NO_THRESHOLD_NOTE, tag: { text: NO_THRESHOLD, tone: "neutral" }, block: "06" });
  return risks;
}
const TAGS = {
  triggered: { text: "\u5DF2\u89F8\u767C", tone: "alert" },
  verify: { text: "\u5F85\u6838\u5C0D", tone: "pending" },
  missing: { text: "\u8CC7\u6599\u5F85\u88DC", tone: "pending" },
  open: { text: "\u672A\u89E3\u6C7A", tone: "pending" },
  view: { text: "\u67E5\u770B", tone: "info" }
};
function buildFollowUps(facts, currency) {
  const { flows, quality, risk, evidence, actions, performance, changes } = facts;
  const { money } = toolsFor(facts, currency);
  const list = [];
  const add = (key, tag, text, note, block) => list.push({ key, tag, text, note, block });
  const rules = (risk?.status === "available" ? risk.rules : []).filter((rule) => rule.confirmed);
  for (const rule of rules) if (rule.status === "triggered") add(`rule-${rule.ruleId}`, TAGS.triggered, `\u6AA2\u8A0E${metricLabel(rule.metric)}`, ruleNote(rule), "06");
  for (const rule of rules) if (rule.conflict) add(`conflict-${rule.ruleId}`, TAGS.verify, `\u6838\u5C0D${metricLabel(rule.metric)}\u7684\u9580\u6ABB\u885D\u7A81`, ruleNote(rule), "06");
  if (flows.status !== "verified") add("flows", TAGS.verify, "\u6838\u5C0D\u8CC7\u91D1\u6D41\u6C34", `${flowStatusLabels[flows.status]}\uFF0C\u5DF2\u78BA\u8A8D ${flows.confirmedAccounts.length}\uFF0F${flows.requiredAccounts.length} \u500B\u5E33\u6236\uFF1B\u672A\u6838\u5BE6\u524D\u4E0D\u63D0\u4F9B\u6295\u8CC7\u640D\u76CA`, "02");
  const blocking = quality.issues.filter((entry) => entry.severity === "blocking" && entry.area !== "flows");
  if (blocking.length) add("valuation", TAGS.missing, "\u4FEE\u5FA9\u4F30\u503C\u8CC7\u6599", `${blocking[0].message}${blocking.length > 1 ? `\u53E6\u6709 ${blocking.length - 1} \u9805` : ""}`, "12");
  for (const loan of risk?.defence.loans ?? []) if (loan.status === "overdue") add(`loan-${loan.name}`, TAGS.verify, "\u6838\u5C0D\u5DF2\u904E\u9084\u6B3E\u671F\u7684\u501F\u8CB8", `${loan.dueDate} \u5230\u671F\uFF0C${loan.valueHKD === null ? formatAmount(loan.principal, loan.currency) : money(loan.valueHKD)}`, "06");
  if (risk?.collateral.status === "unavailable") add("collateral", TAGS.missing, "\u88DC\u9F4A\u501F\u8CB8\u7684\u62B5\u62BC\u8CC7\u6599", "\u5065\u5EB7\u56E0\u5B50\u672A\u80FD\u8A55\u4F30\uFF0C\u4E0D\u63D0\u4F9B\u6E05\u7B97\u50F9", "06");
  for (const rule of rules) if (rule.status === "unavailable" && !rule.conflict) add(`unknown-${rule.ruleId}`, TAGS.missing, `\u88DC\u9F4A\u8CC7\u6599\u4EE5\u5224\u65B7${metricLabel(rule.metric)}`, ruleNote(rule), "06");
  for (const entry of actions?.items ?? []) {
    if (["suggestion", "user"].includes(entry.kind) && ["pending", "insufficient", "triggered"].includes(entry.status)) add(`action-${entry.id}`, TAGS.open, actionText(entry), join(`\u9023\u7E8C ${entry.months} \u500B\u6708\u672A\u89E3\u6C7A`, entry.dueDate ? `\u671F\u9650 ${entry.dueDate}` : ""), "10");
  }
  const missing = missingScopes(facts);
  if (!evidence || missing.length) add("macro", TAGS.missing, "\u91CD\u8A66\u672C\u6708\u5B8F\u89C0\u8CC7\u6599", evidence ? `\u6B20\u7F3A\uFF1A${missing.map((entry) => scopeLabels[entry.scope]).join("\u3001")}` : "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u5B8F\u89C0\u8B49\u64DA", "04");
  if (narrativeStatusText(facts.narrative)) add("narrative", TAGS.missing, "\u91CD\u65B0\u751F\u6210\u6B63\u6587", "\u5DF2\u6838\u5C0D\u7684\u6578\u5B57\u4E0D\u53D7\u5F71\u97FF", "11");
  if (performance.formalMonth.value === null && performance.estimatedMonth.value !== null) add("return", TAGS.view, "\u6838\u5C0D\u56DE\u5831\u7B97\u6CD5", `\u73FE\u5217\u4F30\u7B97\u503C\uFF1B\u6B63\u5F0F\u81EA\u7136\u6708\u56DE\u5831\u4E0D\u63D0\u4F9B\uFF1A${describeReasons(performance.formalMonth.reasons)}`, "02");
  const review = new Set(quality.issues.filter((entry) => entry.severity === "review").map((entry) => entry.code)).size;
  if (review) add("limits", TAGS.view, `\u6838\u5C0D ${review} \u985E\u8CC7\u6599\u9650\u5236`, "\u9010\u9805\u539F\u56E0\u53CA\u6D89\u53CA\u91D1\u984D\u898B\u9644\u9304", "12");
  if (changes) add("changes", TAGS.view, `\u6838\u5C0D\u8207\u7B2C ${changes.previousRevision} \u7248\u7684\u5DEE\u7570`, changes.lines.length + changes.omitted ? `\u5171 ${changes.lines.length + changes.omitted} \u9805\uFF1B${changes.reasons.join("\uFF1B")}` : "\u5169\u7248\u6578\u5B57\u76F8\u540C", "12");
  return list;
}
function buildHome(facts, currency) {
  const { money } = toolsFor(facts, currency);
  const { performance, flows, period } = facts;
  const { closing } = facts.balances;
  const best = performance.investmentResultHKD === null ? null : bestReturn(facts);
  const transit = (parseDecimal(flows.closingTransitHKD) ?? ZERO) - (parseDecimal(flows.openingTransitHKD) ?? ZERO);
  return {
    tags: [
      { text: period.label, tone: "neutral" },
      { text: `\u4EE5${{ HKD: "\u6E2F\u5143", USD: "\u7F8E\u5143", JPY: "\u65E5\u5713" }[currency] ?? currency}\u986F\u793A`, tone: "neutral" },
      { text: flowStatusLabels[flows.status], tone: flows.status === "verified" ? "info" : "pending" },
      ...closing?.complete ? [] : [{ text: closing ? "\u4F30\u503C\u4E0D\u5B8C\u6574" : "\u7F3A\u5C11\u671F\u672B\u4F30\u503C", tone: "pending" }],
      macroTag(facts)
    ],
    tiles: [
      { key: "net", label: "\u671F\u672B\u6DE8\u8CC7\u7522", value: money(closing?.netAssetsHKD), detail: closing ? `\u4F30\u503C\u622A\u6B62 ${formatHongKongTime(closing.valuationAt)}` : "\u7F3A\u5C11\u671F\u672B\u5FEB\u7167", direction: null },
      {
        key: "change",
        label: "\u8CC7\u7522\u8B8A\u5316",
        value: performance.assetChangeRatio === null ? money(performance.assetChangeHKD, true) : formatRatio(performance.assetChangeRatio),
        detail: performance.assetChangeHKD === null ? describeReasons(performance.assetChangeReasons) : `${performance.assetChangeRatio === null ? "" : `${money(performance.assetChangeHKD, true)}\uFF0C`}\u5305\u542B\u51FA\u5165\u91D1`,
        direction: direction(performance.assetChangeHKD)
      },
      {
        key: "flow",
        label: "\u6DE8\u5165\u91D1",
        value: money(flows.calendarNetExternalHKD, true),
        detail: flows.status === "verified" ? "\u5DF2\u6838\u5BE6" : "\u53EA\u53CD\u6620\u5E33\u9762\u7D00\u9304\uFF0C\u5C1A\u672A\u6838\u5BE6",
        // 期內損益按兩次估值之間的流水計算；兩者不同時列明，令加減關係可以核對。
        note: join(flows.windowNetExternalHKD !== null && flows.windowNetExternalHKD !== flows.calendarNetExternalHKD ? `\u8A08\u7B97\u640D\u76CA\u6642\u63A1\u7528\u5169\u6B21\u4F30\u503C\u4E4B\u9593\u7684 ${money(flows.windowNetExternalHKD, true)}` : "", transit === ZERO ? "" : `\u53E6\u8A08\u8F49\u5E33\u9014\u4E2D\u8CC7\u91D1 ${money(toText(transit), true)}`) || void 0,
        direction: null
      },
      {
        key: "result",
        label: "\u6295\u8CC7\u640D\u76CA",
        value: performance.investmentResultHKD === null ? "\u4E0D\u63D0\u4F9B" : money(performance.investmentResultHKD, true),
        detail: performance.investmentResultHKD === null ? describeReasons(performance.investmentResultReasons) : best ? `${best.label} ${formatRatio(best.entry.value)}` : "\u56DE\u5831\u7387\u4E0D\u63D0\u4F9B",
        direction: direction(performance.investmentResultHKD)
      }
    ],
    summary: summarize(facts, money),
    risks: buildRisks(facts, money),
    followUps: buildFollowUps(facts, currency)
  };
}
export {
  HOME_FOLLOW_UPS,
  NO_THRESHOLD,
  NO_THRESHOLD_NOTE,
  buildFollowUps,
  buildHome
};
