import { decimal, multiply, parseDecimal, toFixedText, toText, ZERO } from "./decimal.js";
const phase3ReasonLabels = {
  fund_composition_missing: "\u6C92\u6709\u622A\u81F3\u5831\u544A\u65E5\u5DF2\u516C\u4F48\u7684\u6210\u5206",
  fund_weights_invalid: "\u6210\u5206\u6B0A\u91CD\u7121\u6548",
  fund_weights_over_100: "\u6210\u5206\u6B0A\u91CD\u5408\u8A08\u8D85\u904E\u767E\u5206\u4E4B\u4E00\u767E",
  fund_constituents_duplicated: "\u6210\u5206\u91CD\u8907",
  fund_not_expanded: "\u57FA\u91D1\u6C92\u6709\u6210\u5206\u8CC7\u6599",
  fund_unknown_part: "\u57FA\u91D1\u672A\u516C\u4F48\u7684\u6210\u5206",
  fund_already_expanded: "\u57FA\u91D1\u5DF2\u6309\u5E95\u5C64\u8CC7\u7522\u8A08\u7B97\uFF0C\u4E0D\u518D\u5C0D\u6BCD\u57FA\u91D1\u91CD\u8907\u5957\u7528",
  leverage_model_missing: "\u69D3\u687F\u6216\u53CD\u5411\u7522\u54C1\u6C92\u6709\u6309\u7522\u54C1\u53CA\u6301\u6709\u671F\u8A2D\u5B9A\u7684\u6A21\u578B",
  related_no_model: "\u8207\u53D7\u58D3\u8CC7\u7522\u540C\u4E00\u4E3B\u984C\uFF0C\u4F46\u6C92\u6709\u53EF\u9760\u7684\u50F9\u683C\u95DC\u4FC2",
  unclassified_unchanged: "\u672A\u5206\u985E\u7684\u8CC7\u7522\u5047\u8A2D\u50F9\u683C\u4E0D\u8B8A",
  borrowing_held_constant: "\u501F\u8CB8\u91D1\u984D\u5047\u8A2D\u4E0D\u8B8A\uFF0C\u6C92\u6709\u8A08\u7B97\u5F37\u5236\u5E73\u5009",
  shock_invalid: "\u5047\u8A2D\u8DCC\u5E45\u9808\u5927\u65BC 0%\uFF0C\u6700\u591A 100%",
  shock_period_invalid: "\u6301\u6709\u671F\u9808\u70BA\u4E00\u81F3\u4E09\u767E\u516D\u5341\u516D\u65E5",
  shock_duplicated: "\u540C\u4E00\u8CC7\u7522\u6216\u4E3B\u984C\u5728\u60C5\u5883\u5167\u91CD\u8907",
  collateral_not_provided: "\u6C92\u6709\u62B5\u62BC\u6578\u91CF\u3001\u6E05\u7B97\u9580\u6ABB\u3001\u93C8\u4E0A\u50F9\u683C\u53CA\u6642\u9593",
  collateral_unavailable: "\u5065\u5EB7\u56E0\u5B50\u672A\u80FD\u8A55\u4F30",
  borrowing_conflict: "\u5FEB\u7167\u6240\u8A18\u501F\u8CB8\u8207\u62B5\u62BC\u7D00\u9304\u4E0D\u7B26",
  borrowing_partly_uncovered: "\u90E8\u5206\u501F\u8CB8\u6C92\u6709\u62B5\u62BC\u8CC7\u6599",
  no_borrowing: "\u6C92\u6709\u501F\u8CB8",
  aave_time_missing: "\u7F3A\u5C11\u8CC7\u6599\u6642\u9593",
  aave_stale: "\u8CC7\u6599\u65E9\u65BC\u4F30\u503C\u8D85\u904E\u4E8C\u5341\u56DB\u5C0F\u6642",
  aave_mode_missing: "\u7F3A\u5C11\u9069\u7528\u6A21\u5F0F",
  aave_collateral_missing: "\u7F3A\u5C11\u62B5\u62BC\u54C1",
  aave_collateral_quantity_missing: "\u7F3A\u5C11\u62B5\u62BC\u6578\u91CF",
  aave_debt_missing: "\u7F3A\u5C11\u501F\u6B3E",
  aave_debt_quantity_missing: "\u7F3A\u5C11\u501F\u6B3E\u6578\u91CF",
  aave_collateral_conflict: "\u6240\u586B\u62B5\u62BC\u6578\u91CF\u591A\u65BC\u5FEB\u7167\u6240\u8A18\u6301\u5009",
  aave_price_missing: "\u7F3A\u5C11\u93C8\u4E0A\u50F9\u683C",
  aave_threshold_missing: "\u7F3A\u5C11\u6709\u6548\u7684\u6E05\u7B97\u9580\u6ABB",
  loan_exceeds_borrowing: "\u9084\u6B3E\u7D00\u9304\u7684\u672C\u91D1\u591A\u65BC\u5FEB\u7167\u6240\u8A18\u501F\u8CB8",
  defence_policy_missing: "\u5C1A\u672A\u78BA\u8A8D\u9632\u5B88\u6DE8\u984D\u7684\u8A08\u7B97\u653F\u7B56",
  depends_on_unknown: "\u7D50\u8AD6\u53D6\u6C7A\u65BC\u672A\u5C55\u958B\u57FA\u91D1\u6216\u672A\u5206\u985E\u8CC7\u7522\uFF0C\u4E0D\u4F5C\u5224\u65B7",
  threshold_invalid: "\u9580\u6ABB\u7121\u6548",
  threshold_conflict: "\u9580\u6ABB\u885D\u7A81\uFF1A\u540C\u4E00\u7248\u672C\u7684\u7D00\u9304\u8207\u5DF2\u6838\u51C6\u9580\u6ABB\u4E0D\u7B26\uFF0C\u6CBF\u7528\u539F\u503C\u4E26\u66AB\u505C\u5224\u65B7\uFF0C\u9808\u53E6\u7ACB\u65B0\u7248\u672C\u6279\u51C6"
};
const themeLabels = { ai: "\u4EBA\u5DE5\u667A\u80FD", semiconductor: "\u534A\u5C0E\u9AD4", crypto: "\u52A0\u5BC6\u8CC7\u7522", rates: "\u5229\u7387", china_tech: "\u4E2D\u570B\u79D1\u6280" };
const kindLabels = { direct: "\u76F4\u63A5\u6301\u6709", business: "\u4F01\u696D\u696D\u52D9\u76F8\u95DC", fund: "\u57FA\u91D1\u5E95\u5C64", leveraged: "\u69D3\u687F\u6216\u53CD\u5411\u7522\u54C1" };
const defenceAssetLabels = { cash: "\u53EF\u52D5\u7528\u73FE\u91D1", treasury_bill: "\u672A\u62B5\u62BC\u77ED\u671F\u570B\u5EAB\u5238", stablecoin: "\u7A69\u5B9A\u5E63", bond: "\u5176\u4ED6\u50B5\u5238" };
const defenceLiabilityLabels = { negative_cash: "\u8CA0\u73FE\u91D1", borrowing: "\u501F\u8CB8", other_negative: "\u5176\u4ED6\u8CA0\u503C" };
const comparatorLabels = { ">": "\u9AD8\u65BC", ">=": "\u4E0D\u4F4E\u65BC", "<": "\u4F4E\u65BC", "<=": "\u4E0D\u9AD8\u65BC" };
const denominatorLabels = { net_assets: "\u6DE8\u8CC7\u7522", positive_assets: "\u6B63\u503C\u8CC7\u7522" };
const typeLabels = { stock: "\u80A1\u7968", etf: "\u57FA\u91D1", bond: "\u50B5\u5238", crypto: "\u52A0\u5BC6\u8CC7\u7522", cash: "\u6B63\u73FE\u91D1" };
const percent = (value) => {
  const parsed = parseDecimal(value);
  return parsed === null ? null : `${toFixedText(multiply(parsed, decimal(100)), 2)}%`;
};
const formatFactor = (value) => {
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.slice(0, 3).padEnd(3, "0")}`;
};
const metricLabel = (metric) => metric.kind === "theme" ? `${metric.themes.map((theme) => themeLabels[theme]).join("\uFF0B")}${metric.themes.length > 1 ? "\u806F\u5408\u66DD\u96AA" : "\u66DD\u96AA"}` : { largest_holding: "\u6700\u5927\u55AE\u4E00\u8CC7\u7522\uFF08\u7A7F\u900F\u5F8C\uFF09", defence_net: "\u9632\u5B88\u6DE8\u984D", borrowing: "\u501F\u8CB8", health_factor: "\u5065\u5EB7\u56E0\u5B50" }[metric.kind];
const targetLabel = (target) => target.kind === "theme" ? `${themeLabels[target.theme]}\u4E3B\u984C` : target.name && target.name !== target.ticker ? `${target.name}\uFF08${target.ticker}\uFF09` : target.ticker;
const shockLabel = (shock) => `${targetLabel(shock.target)} ${percent(String(shock.change)) ?? "\u7121\u6548"}${shock.holdingDays ? `\uFF08\u6301\u6709 ${shock.holdingDays} \u65E5\uFF09` : ""}`;
const ruleLimit = (rule) => `${comparatorLabels[rule.comparator]} ${rule.denominator === null ? String(rule.threshold) : `${percent(String(rule.threshold))}\uFF08\u5206\u6BCD\uFF1A${denominatorLabels[rule.denominator]}\uFF09`}`;
const negative = (value) => toText(-decimal(value));
function stressLine(result, tools) {
  const { money, reasons, join } = tools;
  if (result.status === "unavailable") return { key: `stress-${result.id}`, label: result.name, value: "\u4E0D\u63D0\u4F9B", note: reasons(result.reasons) };
  const uncovered = result.uncovered.length ? `\u672A\u6DB5\u84CB ${result.uncovered.length} \u9805\uFF1A${result.uncovered.slice(0, 5).map((entry) => `${entry.name} ${money(entry.valueHKD)}\uFF08${reasons([entry.reason])}\uFF09`).join("\u3001")}${result.uncovered.length > 5 ? "\u7B49" : ""}` : "";
  return {
    key: `stress-${result.id}`,
    label: result.name,
    value: money(negative(result.lossHKD), true),
    note: join(
      result.shocks.map(shockLabel).join("\u3001"),
      result.items.every((entry) => !entry.held) ? "\u6C92\u6709\u6301\u6709\u6240\u5217\u8CC7\u7522" : "",
      result.lossShareOfNet === null ? "\u6DE8\u8CC7\u7522\u975E\u6B63\uFF0C\u4E0D\u8A08\u7B97\u4F54\u6BD4" : `\u4F54\u6DE8\u8CC7\u7522 ${percent(result.lossShareOfNet)}`,
      `\u58D3\u529B\u5F8C\u6DE8\u8CC7\u7522 ${money(result.netAfterHKD)}`,
      `\u53EF\u7528\u73FE\u91D1 ${money(result.availableCashHKD)}`,
      result.largest ? `\u6700\u5927\u640D\u5931\u4F86\u6E90 ${result.largest.name} ${money(negative(result.largest.lossHKD), true)}` : "",
      uncovered,
      reasons(result.reasons.filter((reason) => reason !== "denominator_not_positive"))
    )
  };
}
const defenceFormula = ({ include, deduct }) => `${include.map((key) => defenceAssetLabels[key]).join("\uFF0B")}${deduct.length ? ` \u2212 ${deduct.map((key) => defenceLiabilityLabels[key]).join(" \u2212 ")}` : ""}`;
const ruleStatus = { triggered: "\u5DF2\u89F8\u767C", not_triggered: "\u672A\u89F8\u767C", example: "\u793A\u4F8B\uFF0C\u672A\u78BA\u8A8D", unavailable: "\u672A\u80FD\u5224\u65B7" };
function buildPhase3Sections(facts, tools) {
  const { risk, stress } = facts;
  if (!risk || !stress) return [];
  const { money, reasons, join, residual } = tools;
  if (risk.status === "unavailable") return [{ key: "riskDirect", title: "\u7A7F\u900F\u98A8\u96AA\u53CA\u58D3\u529B\u6E2C\u8A66", lines: [{ key: "riskStatus", label: "\u72C0\u614B", value: "\u4E0D\u63D0\u4F9B", note: reasons(risk.reasons) }] }];
  const shares = (entry) => join(entry.shareOfAssets === null ? "" : `\u4F54\u6B63\u503C\u8CC7\u7522 ${percent(entry.shareOfAssets)}`, entry.shareOfNet === null ? "\u6DE8\u8CC7\u7522\u975E\u6B63\uFF0C\u4E0D\u8A08\u7B97\u6DE8\u503C\u6BD4\u4F8B" : `\u4F54\u6DE8\u8CC7\u7522 ${percent(entry.shareOfNet)}`);
  const kinds = (byKind) => Object.keys(kindLabels).filter((kind) => byKind[kind] !== "0").map((kind) => `${kindLabels[kind]} ${money(byKind[kind])}`).join("\u3001");
  const { defence, collateral } = risk;
  const factor = factorText(collateral);
  const liabilities = [defence.borrowingHKD, defence.negativeCashHKD, defence.otherNegativeHKD];
  const expanded = risk.funds.filter((fund) => fund.status === "expanded").length;
  const opaque = risk.underlyings.filter((entry) => entry.opaque === "fund_unknown_part" || entry.opaque === "fund_not_expanded");
  const amount = (values) => money(toText(values.reduce((total, value) => total + decimal(value), ZERO)));
  const overlapping = risk.overlaps.filter((entry) => entry.intersectionHKD !== "0");
  const amounts = [
    ["cash", "\u53EF\u52D5\u7528\u73FE\u91D1", defence.cashHKD, "\u4E0D\u5305\u62EC\u5DF2\u8A3B\u660E\u70BA\u53D7\u9650\u5236\u8005"],
    ["treasury_bill", "\u672A\u62B5\u62BC\u77ED\u671F\u570B\u5EAB\u5238", defence.treasuryBillHKD, "\u53EA\u8A08\u7B97\u5DF2\u8A3B\u660E\u5230\u671F\u65E5\u800C\u6C92\u6709\u62B5\u62BC\u8005"],
    ["stablecoin", "\u7A69\u5B9A\u5E63", defence.stablecoinHKD, "\u4E0D\u7B49\u540C\u73FE\u91D1"],
    ["bond", "\u5176\u4ED6\u50B5\u5238", defence.otherBondHKD, "\u4E0D\u7B49\u540C\u73FE\u91D1"],
    ["restricted", "\u53D7\u9650\u5236\u73FE\u91D1", defence.restrictedCashHKD],
    ["pledged", "\u5DF2\u62B5\u62BC\u77ED\u671F\u570B\u5EAB\u5238", defence.pledgedBillHKD],
    ["negative_cash", "\u8CA0\u73FE\u91D1", negative(defence.negativeCashHKD)],
    ["borrowing", "\u501F\u8CB8", negative(defence.borrowingHKD)],
    ["other_negative", "\u5176\u4ED6\u8CA0\u503C", negative(defence.otherNegativeHKD)]
  ];
  return [
    { key: "riskDirect", title: "\u76F4\u63A5\u6301\u5009", lines: [
      ...risk.direct.map((entry) => ({ key: `direct-${entry.assetType}`, label: typeLabels[entry.assetType] ?? entry.assetType, value: money(entry.valueHKD), note: shares(entry) })),
      { key: "direct-liabilities", label: "\u8CA0\u50B5", value: amount(liabilities.map(negative)) },
      { key: "direct-currency", label: "\u5831\u50F9\u5E63\u5225", value: risk.currencies.map((entry) => `${entry.currency} ${percent(entry.shareOfAssets) ?? "\u2014"}`).join("\u3001"), note: "\u4EE5\u6B63\u503C\u8CC7\u7522\u8A08\uFF1B\u53EA\u53CD\u6620\u5831\u50F9\u5E63\u5225\uFF0C\u4E0D\u4EE3\u8868\u7D93\u6FDF\u98A8\u96AA" }
    ] },
    { key: "riskThemes", title: "\u7D93\u6FDF\u4E3B\u984C\uFF08\u57FA\u91D1\u5DF2\u5C55\u958B\u81F3\u5E95\u5C64\u8CC7\u7522\uFF09", lines: [
      ...risk.themes.map((entry) => ({ key: `theme-${entry.theme}`, label: themeLabels[entry.theme], value: money(entry.valueHKD), note: entry.valueHKD === "0" ? "\u6C92\u6709\u5DF2\u6B78\u985E\u7684\u6301\u5009" : join(shares(entry), kinds(entry.byKind)) })),
      ...overlapping.map((entry) => ({
        key: `overlap-${entry.themes.join("-")}`,
        label: `${entry.themes.map((theme) => themeLabels[theme]).join("\uFF0B")}\u806F\u5408\u66DD\u96AA`,
        value: money(entry.valueHKD),
        note: join(shares(entry), `${money(entry.firstHKD)} \uFF0B ${money(entry.secondHKD)} \u2212 \u91CD\u758A ${money(entry.intersectionHKD)}`, residual(entry.valueHKD, [[entry.firstHKD, 1], [entry.secondHKD, 1], [entry.intersectionHKD, -1]]))
      })),
      {
        key: "theme-coverage",
        label: "\u6DB5\u84CB\u7BC4\u570D",
        value: risk.unclassified.count || opaque.length ? "\u4E0D\u5B8C\u6574" : "\u5168\u90E8\u6301\u5009\u5DF2\u6B78\u985E",
        note: join(
          "\u540C\u4E00\u8CC7\u7522\u53EF\u5C6C\u591A\u500B\u4E3B\u984C\uFF0C\u5404\u4E3B\u984C\u4E0D\u53EF\u76F4\u63A5\u76F8\u52A0\uFF1B\u5E02\u503C\u5168\u6578\u8A08\u5165\uFF0C\u4E0D\u4EE3\u8868\u696D\u52D9\u5168\u5C6C\u8A72\u4E3B\u984C",
          risk.unclassified.count ? `\u672A\u5206\u985E ${risk.unclassified.count} \u9805 ${money(risk.unclassified.valueHKD)}` : "",
          risk.funds.length ? `\u57FA\u91D1 ${risk.funds.length} \u96BB\uFF0C\u5DF2\u5C55\u958B ${expanded} \u96BB` : "",
          opaque.length ? `\u5E95\u5C64\u672A\u77E5 ${amount(opaque.map((entry) => entry.valueHKD))}` : ""
        )
      }
    ] },
    { key: "riskSensitivity", title: "\u98A8\u96AA\u654F\u611F\u5EA6", lines: [
      ...Object.keys(kindLabels).map((kind) => ({
        key: `kind-${kind}`,
        label: kindLabels[kind],
        value: money(risk.byKind[kind]),
        note: { direct: "", business: "\u6301\u6709\u8207\u52A0\u5BC6\u8CC7\u7522\u6216\u5229\u7387\u76F8\u95DC\u7684\u4F01\u696D\uFF1B\u5E02\u503C\u4E0D\u7B49\u540C\u7B49\u984D\u73FE\u8CA8", fund: "\u7D93\u57FA\u91D1\u9593\u63A5\u6301\u6709\uFF0C\u5305\u62EC\u672A\u77E5\u6210\u5206", leveraged: "\u6BCF\u65E5\u500D\u6578\u4E0D\u53EF\u76F4\u63A5\u5957\u7528\u65BC\u6574\u500B\u6708" }[kind] || void 0
      })),
      ...risk.shorts.length ? [{ key: "kind-short", label: "\u7A7A\u5009", value: amount(risk.shorts.map((entry) => entry.valueHKD)), note: "\u6C92\u6709\u7528\u4EE5\u62B5\u92B7\u4E0A\u5217\u4E3B\u984C\u66DD\u96AA" }] : []
    ] },
    { key: "stress", title: "\u58D3\u529B\u6E2C\u8A66\uFF08\u5047\u8A2D\u60C5\u5883\uFF0C\u6C92\u6709\u9810\u6E2C\u6A5F\u7387\uFF09", lines: stress.scenarios.map((entry) => stressLine(entry, tools)) },
    { key: "defence", title: "\u9632\u5B88\u8CC7\u91D1", lines: [
      ...amounts.filter(([key, , value]) => value !== "0" || ["cash", "treasury_bill"].includes(key)).map(([key, label, value, note]) => ({ key: `defence-${key}`, label, value: money(value), note })),
      {
        key: "defence-net",
        label: "\u9632\u5B88\u6DE8\u984D",
        value: defence.policy.netHKD === null ? "\u672A\u8A2D\u5B9A" : money(defence.policy.netHKD, true),
        note: defence.policy.status === "not_configured" ? "\u5C1A\u672A\u78BA\u8A8D\u5305\u62EC\u54EA\u4E9B\u8CC7\u7522\u53CA\u6263\u9664\u54EA\u4E9B\u8CA0\u50B5\uFF0C\u7CFB\u7D71\u4E0D\u4EE3\u70BA\u6C7A\u5B9A" : join(
          defenceFormula(defence.policy),
          defence.policy.status === "example" ? "\u53EA\u4F5C\u793A\u4F8B\uFF0C\u653F\u7B56\u672A\u78BA\u8A8D" : `\u653F\u7B56\u7B2C ${defence.policy.version} \u7248`
        )
      }
    ] },
    { key: "collateral", title: "\u501F\u8CB8\u53CA\u62B5\u62BC", lines: [
      {
        key: "collateral-status",
        label: "\u62B5\u62BC\u72C0\u614B",
        value: { no_borrowing: "\u7121\u501F\u8CB8", assessed: "\u5DF2\u8A55\u4F30", unavailable: "\u672A\u80FD\u8A55\u4F30" }[collateral.status],
        note: join(
          collateral.status === "no_borrowing" && defence.negativeCashHKD !== "0" ? `\u53E6\u6709\u8CA0\u73FE\u91D1 ${money(defence.negativeCashHKD)}` : "",
          reasons(collateral.reasons),
          collateral.status === "unavailable" && collateral.uncoveredHKD !== null && collateral.uncoveredHKD !== "0" ? `\u6D89\u53CA\u501F\u8CB8 ${money(collateral.uncoveredHKD)}` : "",
          collateral.status === "unavailable" ? "\u4E0D\u63D0\u4F9B\u6E05\u7B97\u50F9" : ""
        )
      },
      ...collateral.positions.map((entry, index) => ({
        key: `collateral-${index}`,
        label: `\u5065\u5EB7\u56E0\u5B50 ${index + 1}`,
        value: factor(entry),
        note: join(entry.asOf ? `\u622A\u81F3 ${entry.asOf.slice(0, 16).replace("T", " ")}` : "", entry.mode ?? "", collateral.status === "assessed" && entry.status === "assessed" ? "\u4F4E\u65BC 1 \u5373\u53EF\u88AB\u6E05\u7B97\uFF1B\u50F9\u683C\u53CA\u9580\u6ABB\u5176\u5F8C\u53EF\u8B8A\uFF0C\u4E26\u975E\u5B89\u5168\u4FDD\u8B49" : reasons(entry.reasons))
      })),
      ...defence.borrowingHKD === "0" ? [] : [{
        key: "collateral-due",
        label: "\u9084\u6B3E\u5230\u671F\u65E5",
        value: defence.loans.length ? `\u5DF2\u767B\u8A18 ${defence.loans.length} \u7B46` : "\u672A\u6709\u8CC7\u6599",
        note: join(
          defence.loans.map((loan) => `${loan.valueHKD === null ? `${loan.currency} ${loan.principal}` : money(loan.valueHKD)} ${loan.status === "open_ended" ? "\u6C92\u6709\u56FA\u5B9A\u9084\u6B3E\u671F" : `${loan.dueDate} \u5230\u671F${loan.status === "overdue" ? "\uFF08\u5DF2\u904E\u671F\uFF09" : ""}`}`).join("\u3001"),
          defence.undatedBorrowingHKD === null || defence.undatedBorrowingHKD === "0" ? "" : `\u5230\u671F\u65E5\u4E0D\u8A73 ${money(defence.undatedBorrowingHKD)}`,
          reasons(defence.loanReasons)
        )
      }]
    ] },
    { key: "riskRules", title: "\u8B66\u6212\u7DDA", lines: risk.rules.length ? risk.rules.map((rule) => ({
      key: `rule-${rule.ruleId}`,
      label: metricLabel(rule.metric),
      value: ruleStatus[rule.status],
      note: join(`\u689D\u4EF6\uFF1A${ruleLimit(rule)}`, rule.observed === null ? "" : `\u73FE\u70BA ${rule.denominator === null ? formatFactor(rule.observed) : percent(rule.observed)}`, `\u7B2C ${rule.version} \u7248\uFF0C${rule.effectiveFrom} \u8D77\u751F\u6548`, reasons(rule.reasons))
    })) : [{ key: "rule-none", label: "\u8B66\u6212\u7DDA", value: "\u672A\u8A2D\u5B9A", note: "\u9808\u7531\u4F7F\u7528\u8005\u78BA\u8A8D\u9580\u6ABB\uFF0C\u7CFB\u7D71\u4E0D\u4EE3\u70BA\u6C7A\u5B9A" }] }
  ];
}
const factorText = (collateral) => (entry) => entry.status === "no_debt" ? "\u7121\u501F\u8CB8" : collateral.status === "assessed" && entry.status === "assessed" && entry.healthFactor !== null ? formatFactor(entry.healthFactor) : "\u672A\u80FD\u8A55\u4F30";
function buildRiskDetailSections(facts, tools) {
  const { risk, stress } = facts;
  if (!risk || !stress || risk.status === "unavailable") return [];
  const { money, reasons, join } = tools;
  const section = (key, title, lines) => lines.length ? [{ key, title, lines }] : [];
  const sync = stress.scenarios.filter((entry) => entry.status === "available" && (entry.origin === "user" || entry.shocks.length > 1));
  return [
    ...section("riskUnderlyings", "\u7A7F\u900F\u5F8C\u7684\u5E95\u5C64\u8CC7\u7522", risk.underlyings.slice(0, 30).map((entry) => ({
      key: entry.key,
      label: entry.opaque === "fund_unknown_part" ? entry.name : `${entry.name}\uFF08${entry.ticker}\uFF09`,
      value: money(entry.valueHKD),
      note: join(
        entry.parts.map((part) => `${part.fund === null ? kindLabels[part.kind] : part.kind === "leveraged" ? `\u7D93 ${part.fund} \u6301\u6709\u69D3\u687F\u7522\u54C1` : `\u7D93 ${part.fund}`} ${money(part.valueHKD)}`).join("\u3001"),
        entry.themes.map((theme) => themeLabels[theme]).join("\u3001") || (entry.classified ? "" : "\u672A\u5206\u985E"),
        entry.opaque && entry.opaque !== "leveraged" ? reasons([entry.opaque]) : ""
      )
    }))),
    ...section("riskFunds", "\u57FA\u91D1\u6210\u5206\u4F86\u6E90", risk.funds.map((fund) => ({
      key: fund.ticker,
      label: `${fund.name}\uFF08${fund.ticker}\uFF09`,
      value: money(fund.valueHKD),
      note: fund.status === "expanded" ? join(`\u6210\u5206\u622A\u81F3 ${fund.asOf}\uFF0C${fund.publishedAt} \u516C\u4F48`, `\u4F86\u6E90\uFF1A${fund.source}`, `\u8986\u84CB ${percent(fund.coveredWeight)}`, `\u672A\u77E5 ${money(fund.unknownHKD)}`) : reasons([fund.reason])
    }))),
    ...sync.flatMap((entry) => section(`stressItems-${entry.id}`, `\u58D3\u529B\u6E2C\u8A66\u660E\u7D30\uFF1A${entry.name}`, [
      ...entry.items.filter((item) => item.held).map((item, index) => ({ key: `${item.key}-${index}`, label: `${item.name}\uFF08${item.ticker}\uFF09`, value: money(negative(item.lossHKD), true), note: `\u5E02\u503C ${money(item.valueHKD)}\uFF0C\u5047\u8A2D ${percent(item.change)}` })),
      ...entry.uncovered.map((item, index) => ({ key: `uncovered-${item.key}-${index}`, label: `${item.name}\uFF08${item.ticker}\uFF09`, value: "\u672A\u6DB5\u84CB", note: join(`\u5E02\u503C ${money(item.valueHKD)}`, reasons([item.reason])) }))
    ])),
    ...section("riskLoans", "\u501F\u8CB8\u53CA\u9084\u6B3E", risk.defence.loans.map((loan, index) => ({ key: `loan-${index}`, label: loan.name, value: `${loan.currency} ${loan.principal}`, note: join(loan.dueDate === null ? "\u6C92\u6709\u56FA\u5B9A\u9084\u6B3E\u671F" : `${loan.dueDate} \u5230\u671F`, `\u7D00\u9304\u65E5\u671F ${loan.asOf}`) }))),
    ...section("riskAave", "\u62B5\u62BC\u5E33\u6236", risk.collateral.positions.map((entry) => ({ key: entry.id, label: entry.market, value: factorText(risk.collateral)(entry), note: join(entry.collateralValue === null ? "" : `\u62B5\u62BC\u54C1 USD ${toFixedText(decimal(entry.collateralValue), 2)}`, entry.debtValue === null ? "" : `\u501F\u6B3E USD ${toFixedText(decimal(entry.debtValue), 2)}`, `\u4F86\u6E90\uFF1A${entry.source}`) }))),
    ...section("riskPolicies", "\u653F\u7B56\u53CA\u9580\u6ABB\u7D00\u9304", [
      ...risk.defence.policy.version === null ? [] : [{ key: "defence", label: "\u9632\u5B88\u6DE8\u984D", value: `\u7B2C ${risk.defence.policy.version} \u7248`, note: `\u7406\u7531\uFF1A${risk.defence.policy.reason}` }],
      ...risk.rules.map((rule) => ({ key: rule.ruleId, label: metricLabel(rule.metric), value: ruleLimit(rule), note: join(
        rule.previous ? `\u820A\u503C\uFF08\u7B2C ${rule.previous.version} \u7248\uFF09${ruleLimit({ ...rule, ...rule.previous })}` : "",
        rule.conflict ? reasons(["threshold_conflict"]) : "",
        `\u7406\u7531\uFF1A${rule.reason}`,
        `\u89E3\u9664\u689D\u4EF6\uFF1A${rule.release}`
      ) }))
    ])
  ];
}
export {
  buildPhase3Sections,
  buildRiskDetailSections,
  comparatorLabels,
  defenceAssetLabels,
  defenceFormula,
  defenceLiabilityLabels,
  denominatorLabels,
  formatFactor,
  metricLabel,
  phase3ReasonLabels,
  ruleLimit,
  shockLabel,
  stressLine,
  themeLabels
};
