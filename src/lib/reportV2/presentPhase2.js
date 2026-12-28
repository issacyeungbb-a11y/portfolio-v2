import { decisionSections } from "./decisionPresentation.js";
import { decimal, multiply, parseDecimal, toFixedText } from "./decimal.js";
const assetLabel = ({ name, ticker }) => name === ticker || !ticker ? name : `${name}\uFF08${ticker}\uFF09`;
const phase2ReasonLabels = {
  quantity_mismatch: "\u6210\u4EA4\u7D00\u9304\u8207\u5169\u7AEF\u6301\u6709\u6578\u91CF\u4E0D\u7B26",
  sold_more_than_held: "\u8CE3\u51FA\u6578\u91CF\u591A\u65BC\u5DF2\u77E5\u6301\u6709\u6578\u91CF",
  trade_recorded_late: "\u90E8\u5206\u6210\u4EA4\u5728\u5FEB\u7167\u4E4B\u5F8C\u624D\u88DC\u767B",
  trade_timing_unknown: "\u6210\u4EA4\u8207\u5FEB\u7167\u540C\u65E5\u800C\u6C92\u6709\u6210\u4EA4\u6642\u9593\uFF0C\u672A\u80FD\u5224\u65B7\u662F\u5426\u5C6C\u65BC\u672C\u671F",
  trade_duplicate_conflict: "\u540C\u4E00\u5B97\u6210\u4EA4\u6709\u5169\u4EFD\u5167\u5BB9\u4E0D\u540C\u7684\u526F\u672C",
  trade_invalid: "\u6210\u4EA4\u6578\u91CF\u6216\u50F9\u683C\u7121\u6548",
  trade_date_missing: "\u6210\u4EA4\u6C92\u6709\u6709\u6548\u65E5\u671F",
  trade_time_invalid: "\u6210\u4EA4\u6642\u9593\u7121\u6548",
  trade_fee_missing: "\u6210\u4EA4\u8CBB\u7528\u4E0D\u8A73",
  trade_fx_missing: "\u7F3A\u5C11\u4EA4\u6613\u65E5\u532F\u7387",
  settlement_amount_missing: "\u7D50\u7B97\u91D1\u984D\u4E0D\u8A73",
  move_invalid: "\u6301\u5009\u8B8A\u52D5\u7D00\u9304\u7121\u6548",
  manual_adjustment: "\u6301\u5009\u66FE\u4EE5\u4EBA\u624B\u66F4\u6B63\u6578\u91CF\uFF0C\u4E26\u975E\u6210\u4EA4",
  position_added_without_trade: "\u65B0\u589E\u6301\u5009\u6C92\u6709\u5C0D\u61C9\u7684\u8CB7\u5165\u7D00\u9304",
  internal_transfer_unpaired: "\u5167\u90E8\u79FB\u5009\u53EA\u6709\u55AE\u908A\u7D00\u9304\u6216\u4ECD\u5728\u9014\u4E2D",
  transfer_value_missing: "\u5BE6\u7269\u8F49\u5165\u6216\u8F49\u51FA\u6C92\u6709\u7576\u6642\u50F9\u503C",
  split_ratio_missing: "\u62C6\u80A1\u6BD4\u7387\u4E0D\u8A73",
  short_position: "\u6301\u6709\u6578\u91CF\u70BA\u8CA0\u6578\uFF0C\u66AB\u4E0D\u652F\u63F4\u9010\u7B46\u62C6\u5206",
  endpoint_value_missing: "\u671F\u521D\u6216\u671F\u672B\u672A\u80FD\u4F30\u503C",
  possible_split: "\u6578\u91CF\u8207\u55AE\u50F9\u53CD\u5411\u8B8A\u52D5\uFF0C\u53EF\u80FD\u6709\u672A\u767B\u8A18\u7684\u62C6\u80A1\u6216\u5408\u80A1",
  some_assets_unresolved: "\u90E8\u5206\u8CC7\u7522\u672A\u80FD\u6B78\u56E0\uFF0C\u4E0D\u5305\u62EC\u5728\u5167",
  movement_timing_unknown: "\u90E8\u5206\u6536\u76CA\u6216\u8CBB\u7528\u8207\u5FEB\u7167\u540C\u65E5\uFF0C\u672A\u80FD\u78BA\u5B9A\u6240\u5C6C\u671F\u9593",
  timing_resolved_by_quantity: "\u540C\u65E5\u6210\u4EA4\u6309\u6301\u6709\u6578\u91CF\u7684\u552F\u4E00\u543B\u5408\u7D50\u679C\u6B78\u671F",
  transfer_carries_basis: "\u5167\u90E8\u79FB\u5009\u6CBF\u7528\u539F\u6709\u6279\u6B21\u7684\u57FA\u6E96\uFF0C\u5169\u908A\u540C\u984D\u62B5\u92B7",
  asset_unresolved: "\u672A\u80FD\u6B78\u56E0\u7684\u8CC7\u7522",
  balance_unreconciled: "\u73FE\u91D1\u6216\u501F\u8CB8\u7D50\u9918\u8207\u7D00\u9304\u4E0D\u7B26\uFF08\u53EF\u80FD\u5305\u62EC\u672A\u767B\u8A18\u7684\u5229\u606F\u3001\u8CBB\u7528\u3001\u8CC7\u91D1\u6216\u6210\u4EA4\uFF09",
  settlement_rate_difference: "\u7D50\u7B97\u6236\u53E3\u63A1\u7528\u7684\u532F\u7387\u8207\u4EA4\u6613\u65E5\u532F\u7387\u4E0D\u540C",
  settlement_amount_difference: "\u7D50\u7B97\u91D1\u984D\u8207\u6210\u4EA4\u984D\u53CA\u8CBB\u7528\u4E0D\u7B26",
  valuation_adjustment: "\u4F30\u503C\u8ABF\u6574\u7D00\u9304",
  unidentified: "\u4F86\u6E90\u4E0D\u660E",
  benchmark_not_provided: "\u6C92\u6709\u57FA\u6E96\u8CC7\u6599",
  benchmark_price_missing: "\u57FA\u6E96\u5728\u671F\u521D\u3001\u671F\u672B\u6216\u8CC7\u91D1\u9032\u51FA\u7576\u65E5\u7F3A\u50F9",
  benchmark_time_mismatch: "\u57FA\u6E96\u5831\u50F9\u6642\u9593\u8207\u4F30\u503C\u6642\u9593\u76F8\u5DEE\u904E\u9060",
  benchmark_close_earlier: "\u7D44\u5408\u5305\u542B\u57FA\u6E96\u6536\u5E02\u5F8C\u7684\u5373\u5E02\u50F9\uFF0C\u57FA\u6E96\u53EA\u6709\u8F03\u65E9\u6536\u5E02\u50F9\uFF0C\u6642\u9593\u4E0D\u540C\uFF0C\u4E0D\u8A08\u7B97\u5DEE\u8DDD",
  portfolio_price_time_unknown: "\u7D44\u5408\u90E8\u5206\u5831\u50F9\u6642\u9593\u4E0D\u8A73\uFF0C\u672A\u80FD\u78BA\u8A8D\u8207\u57FA\u6E96\u540C\u6642\uFF0C\u4E0D\u8A08\u7B97\u5DEE\u8DDD",
  portfolio_price_time_mismatch: "\u7D44\u5408\u90E8\u5206\u5831\u50F9\u8207\u4F30\u503C\u6642\u9593\u4E0D\u7B26\uFF0C\u4E0D\u8A08\u7B97\u5DEE\u8DDD",
  hold_price_earlier: "\u5DF2\u6E05\u5009\u8CC7\u7522\u53EA\u6709\u8F03\u65E9\u50F9\u683C\uFF0C\u8207\u7D44\u5408\u4F30\u503C\u6642\u9593\u4E0D\u540C\uFF0C\u4E0D\u8A08\u7B97\u5DEE\u8DDD",
  benchmark_fx_missing: "\u7F3A\u5C11\u57FA\u6E96\u63DB\u7B97\u532F\u7387",
  price_index_not_allowed: "\u53EA\u6709\u50F9\u683C\u6307\u6578\uFF0C\u4E0D\u5305\u62EC\u80A1\u606F\uFF0C\u4E0D\u53EF\u4EE3\u66FF\u7E3D\u56DE\u5831",
  benchmark_kind_invalid: "\u57FA\u6E96\u985E\u578B\u4E0D\u7B26",
  proxy_not_adjusted: "\u57FA\u91D1\u50F9\u683C\u672A\u8B49\u660E\u5DF2\u8A08\u5165\u6D3E\u606F\u53CA\u62C6\u80A1",
  portfolio_return_unavailable: "\u7D44\u5408\u56DE\u5831\u672A\u80FD\u6838\u5BE6\uFF0C\u4E0D\u8A08\u7B97\u5DEE\u8DDD",
  fund_proxy: "\u4EE5\u7D93\u5206\u6D3E\u8ABF\u6574\u7684\u57FA\u91D1\u4F5C\u4EE3\u7406\uFF0C\u56DE\u5831\u5DF2\u6263\u9664\u57FA\u91D1\u8CBB\u7528\uFF0C\u4E26\u975E\u6307\u6578\u672C\u8EAB",
  fallback_source: "\u9996\u9078\u4F86\u6E90\u4E0D\u53EF\u7528\uFF0C\u5DF2\u6539\u7528\u5F8C\u5099\u4F86\u6E90",
  same_flows_applied: "\u7D44\u5408\u53EA\u80FD\u4EE5\u4FEE\u6B63\u8FEA\u8328\u4F30\u7B97\uFF0C\u57FA\u6E96\u5DF2\u5957\u7528\u76F8\u540C\u65E5\u671F\u53CA\u91D1\u984D\u7684\u8CC7\u91D1\u9032\u51FA",
  policy_not_configured: "\u5C1A\u672A\u8A2D\u5B9A\u653F\u7B56\u7D44\u5408\u6B0A\u91CD\uFF0C\u7CFB\u7D71\u4E0D\u6703\u4EE3\u70BA\u5047\u8A2D",
  policy_not_in_effect: "\u6C92\u6709\u5728\u671F\u521D\u4E4B\u524D\u5DF2\u78BA\u8A8D\u4E26\u751F\u6548\u7684\u653F\u7B56\u7248\u672C\uFF0C\u4E0D\u53EF\u8FFD\u6EAF\u5957\u7528",
  policy_changed_in_period: "\u653F\u7B56\u5728\u671F\u5167\u66F4\u6539\uFF0C\u4E0D\u4F5C\u55AE\u4E00\u6BD4\u8F03",
  policy_weights_invalid: "\u653F\u7B56\u6B0A\u91CD\u7121\u6548\u6216\u5408\u8A08\u4E0D\u662F\u767E\u5206\u4E4B\u4E00\u767E",
  policy_components_invalid: "\u653F\u7B56\u6210\u5206\u91CD\u8907\u6216\u4E0D\u53D7\u652F\u63F4",
  policy_rebalance_invalid: "\u653F\u7B56\u518D\u5E73\u8861\u983B\u7387\u7121\u6548",
  policy_date_invalid: "\u653F\u7B56\u65E5\u671F\u7121\u6548",
  policy_component_missing: "\u653F\u7B56\u6210\u5206\u7F3A\u5C11\u7E3D\u56DE\u5831\u6578\u64DA",
  policy_cash_without_interest: "\u653F\u7B56\u5167\u7684\u73FE\u91D1\u4E0D\u8A08\u5229\u606F",
  trades_incomplete: "\u90E8\u5206\u8CC7\u7522\u7684\u6210\u4EA4\u7D00\u9304\u4E0D\u5168",
  corporate_actions_unknown: "\u672A\u80FD\u78BA\u8A8D\u671F\u5167\u6709\u5426\u6D3E\u606F\u6216\u62C6\u80A1",
  hold_price_missing: "\u5DF2\u6E05\u5009\u8CC7\u7522\u7F3A\u5C11\u671F\u672B\u50F9\u683C",
  hold_fx_missing: "\u7F3A\u5C11\u671F\u672B\u532F\u7387",
  hold_cash_insufficient: "\u4E0D\u8CB7\u8CE3\u7684\u8A71\uFF0C\u539F\u6709\u73FE\u91D1\u4E0D\u8DB3\u4EE5\u652F\u4ED8\u63D0\u6B3E\u6216\u8CBB\u7528\uFF1B\u4E0D\u5047\u8A2D\u65B0\u589E\u501F\u6B3E",
  hold_position_insufficient: "\u4E0D\u8CB7\u8CE3\u7684\u8A71\uFF0C\u539F\u6709\u6301\u5009\u4E0D\u8DB3\u4EE5\u652F\u4ED8\u8F49\u51FA",
  no_trades_in_period: "\u671F\u5167\u6C92\u6709\u8CB7\u8CE3\uFF0C\u5BE6\u969B\u7D44\u5408\u5373\u70BA\u539F\u5009",
  hold_dividend_by_ex_date: "\u6D3E\u606F\u5DEE\u5225\u6309\u9664\u606F\u65E5\u8A08\u7B97\uFF0C\u672A\u6263\u7A05",
  unallocated_in_both: "\u6B78\u56E0\u7684\u672A\u5206\u914D\u9805\u540C\u6642\u5B58\u5728\u65BC\u5169\u908A\uFF0C\u4E0D\u5F71\u97FF\u5DEE\u984D",
  price_missing: "\u5230\u671F\u7576\u65E5\u7F3A\u5C11\u50F9\u683C",
  fx_missing: "\u5230\u671F\u7576\u65E5\u7F3A\u5C11\u532F\u7387",
  switch_trades_invalid: "\u9023\u7D50\u7684\u6210\u4EA4\u4E0D\u5B58\u5728\u3001\u7121\u6548\u6216\u8CB7\u8CE3\u65B9\u5411\u4E0D\u7B26",
  switch_trades_reused: "\u540C\u4E00\u5B97\u6210\u4EA4\u88AB\u9023\u7D50\u591A\u65BC\u4E00\u6B21",
  switch_order_invalid: "\u8CB7\u5165\u65E9\u65BC\u8CE3\u51FA\uFF0C\u5169\u908A\u8D77\u59CB\u91D1\u984D\u4E0D\u540C"
};
const lineLabels = {
  original: "\u539F\u6709\u6301\u5009",
  added: "\u589E\u6301\u6279\u6B21",
  reduced: "\u6E1B\u6301\u90E8\u5206",
  closed: "\u6E05\u5009\u90E8\u5206",
  fx: "\u532F\u7387\u5F71\u97FF",
  dividend: "\u80A1\u606F",
  interest: "\u5229\u606F",
  fees: "\u8CBB\u7528\u53CA\u7A05\u9805",
  income_unclassified: "\u6536\u76CA\uFF08\u672A\u8A3B\u660E\u80A1\u606F\u6216\u5229\u606F\uFF09",
  rewards: "\u8CEA\u62BC\u53CA\u5176\u4ED6\u5BE6\u7269\u6536\u76CA"
};
const partLabels = { assets: "\u8CC7\u7522", cash: "\u73FE\u91D1", borrowing: "\u501F\u8CB8", trades: "\u8CB7\u8CE3", records: "\u5176\u4ED6\u8CBB\u7528", transfers: "\u5167\u90E8\u8F49\u5E33" };
const statusLabels = {
  held: "\u6301\u6709\u4E0D\u8B8A",
  new: "\u65B0\u8CB7\u5165",
  added: "\u589E\u6301",
  reduced: "\u6E1B\u6301",
  closed: "\u5DF2\u6E05\u5009",
  round_trip: "\u671F\u5167\u8CB7\u5165\u4E26\u6E05\u5009",
  distribution_only: "\u53EA\u6709\u6D3E\u606F"
};
const assetStatusLabel = (status) => statusLabels[status];
const componentLabels = {
  sp500: "\u6A19\u666E500\uFF08\u7E3D\u56DE\u5831\uFF09",
  nasdaq100: "\u7D0D\u65AF\u9054\u514B100\uFF08\u7E3D\u56DE\u5831\uFF09",
  bitcoin: "\u6BD4\u7279\u5E63\u73FE\u8CA8",
  cash_hkd: "\u6E2F\u5143\u73FE\u91D1",
  cash_usd: "\u7F8E\u5143\u73FE\u91D1"
};
const rebalanceLabels = { none: "\u4E0D\u4F5C\u518D\u5E73\u8861", monthly: "\u6BCF\u6708", quarterly: "\u6BCF\u5B63", yearly: "\u6BCF\u5E74" };
const kindLabels = { total_return_index: "\u7E3D\u56DE\u5831\u6307\u6578", adjusted_fund_proxy: "\u57FA\u91D1\u4EE3\u7406", spot: "\u73FE\u8CA8", price_index: "\u50F9\u683C\u6307\u6578" };
const attributionStatusLabels = { reconciled: "\u5DF2\u8207\u7D44\u5408\u7E3D\u640D\u76CA\u6838\u5C0D\uFF0C\u6C92\u6709\u672A\u5206\u914D\u9805", partial: "\u5DF2\u8207\u7D44\u5408\u7E3D\u640D\u76CA\u6838\u5C0D\uFF0C\u53E6\u6709\u672A\u5206\u914D\u9805", not_reconciled: "\u7D44\u5408\u7E3D\u640D\u76CA\u672A\u80FD\u6838\u5BE6\uFF0C\u66AB\u4E0D\u63D0\u4F9B\u6B78\u56E0" };
const formatPoints = (value) => {
  const parsed = parseDecimal(value);
  return parsed === null ? "\u4E0D\u63D0\u4F9B" : `${toFixedText(multiply(parsed, decimal(100)), 2, { sign: true })} \u500B\u767E\u5206\u9EDE`;
};
const policyWeights = (policy, dates = false) => `${policy.components.map((entry) => `${componentLabels[entry.key]} ${toFixedText(multiply(decimal(entry.weight), decimal(100)), 2)}%${dates && entry.startDate ? `\uFF08${entry.startDate} \u81F3 ${entry.endDate}\uFF09` : ""}`).join("\u3001")}\uFF0C\u518D\u5E73\u8861\uFF1A${policy.rebalance ? rebalanceLabels[policy.rebalance] : "\u4E0D\u8A73"}`;
function buildPhase2Sections(facts, tools) {
  const { attribution, benchmarks, decisions } = facts;
  if (!attribution || !benchmarks || !decisions) return [];
  const { money, ratio, reasons, join, residual } = tools;
  const verified = attribution.status !== "not_reconciled";
  const result = [];
  const valuedAt = (at) => at?.slice(0, 16).replace("T", " ") ?? "\u6642\u9593\u4E0D\u8A73";
  const compareText = (entry) => entry.difference !== null ? `\u7D44\u5408 ${ratio(entry.portfolioReturn)}\uFF0C\u5DEE\u8DDD ${formatPoints(entry.difference)}` : join(entry.portfolioReturn === null ? "" : `\u7D44\u5408 ${ratio(entry.portfolioReturn)}\uFF08\u4F30\u503C ${valuedAt(facts.balances.opening?.valuationAt)} \u81F3 ${valuedAt(facts.balances.closing?.valuationAt)}\uFF09`, reasons(entry.reasons));
  const always = ["original", "added", "reduced", "closed", "fx", "dividend", "interest", "fees"];
  result.push({ key: "attribution", title: "\u6295\u8CC7\u640D\u76CA\u4F86\u6E90", lines: [
    { key: "attributionStatus", label: "\u6838\u5C0D\u72C0\u614B", value: attributionStatusLabels[attribution.status], note: reasons(attribution.reasons) || void 0 },
    ...verified ? [
      ...attribution.lines.filter((line) => always.includes(line.key) || line.amountHKD !== "0").map((line) => ({
        key: `attribution-${line.key}`,
        label: `${lineLabels[line.key]}${line.netHKD === void 0 ? "" : "\uFF08\u50F9\u683C\u5F71\u97FF\uFF09"}`,
        value: money(line.amountHKD, true),
        note: join(
          line.netHKD !== void 0 && line.netHKD !== line.amountHKD ? `\u8A08\u5165\u532F\u7387\u53CA\u6263\u9664\u8CBB\u7528\u5F8C ${money(line.netHKD, true)}` : "",
          line.parts?.some((part) => part.amountHKD !== "0") ? line.parts.filter((part) => part.amountHKD !== "0").map((part) => `${partLabels[part.key]} ${money(part.amountHKD, true)}`).join("\u3001") : ""
        )
      })),
      {
        key: "attribution-unallocated",
        label: "\u672A\u5206\u914D",
        value: money(attribution.unallocatedHKD, true),
        note: attribution.unallocatedCauses.length ? attribution.unallocatedCauses.slice(0, 6).map((cause) => `${reasons([cause.code])}${cause.ticker ? ` ${cause.ticker}` : ""}${cause.accountSource ? ` ${tools.account(cause.accountSource)}` : ""} ${money(cause.amountHKD, true)}`).join("\uFF1B") : "\u6C92\u6709\u672A\u80FD\u89E3\u91CB\u7684\u5DEE\u984D"
      },
      {
        key: "attribution-total",
        label: "\u5408\u8A08\uFF08\u7D44\u5408\u6295\u8CC7\u640D\u76CA\uFF09",
        value: money(attribution.totalHKD, true),
        note: join("\u8207\u4E0A\u5217\u6295\u8CC7\u640D\u76CA\u76F8\u540C", residual(attribution.totalHKD, [...attribution.lines.map((line) => [line.amountHKD, 1]), [attribution.unallocatedHKD, 1]]))
      }
    ] : []
  ] });
  if (verified) {
    const pick = (keys, label) => keys.map((key, index) => {
      const asset = attribution.assets.find((entry) => entry.key === key);
      return { key: `${label}-${index}`, label: `${label}${index + 1}`, value: `${asset.name} ${money(asset.resultHKD, true)}`, note: statusLabels[asset.status] };
    });
    const lines = [...pick(attribution.topContributors, "\u8CA2\u737B"), ...pick(attribution.topDetractors, "\u62D6\u7D2F")];
    result.push({ key: "contributors", title: "\u4E3B\u8981\u8CA2\u737B\u53CA\u62D6\u7D2F", lines: lines.length ? lines : [{ key: "none", label: "\u55AE\u9805\u8CA2\u737B", value: "\u4E0D\u63D0\u4F9B", note: "\u6C92\u6709\u53EF\u5B8C\u6574\u6B78\u56E0\u7684\u8CC7\u7522\u76C8\u8667" }] });
  }
  result.push({ key: "benchmarks", title: "\u6BD4\u8F03\u57FA\u6E96\uFF08\u540C\u671F\u9593\u3001\u4EE5\u6E2F\u5143\u8A08\uFF09", lines: [
    ...benchmarks.market.map((entry) => ({
      key: `benchmark-${entry.key}`,
      label: componentLabels[entry.key],
      value: entry.returnHKD === null ? "\u4E0D\u63D0\u4F9B" : ratio(entry.returnHKD),
      note: entry.status === "unavailable" ? reasons(entry.reasons) : join(
        compareText(entry),
        `${kindLabels[entry.kind]} ${entry.symbol}\uFF0C${entry.start.date} \u81F3 ${entry.end.date}`,
        reasons(entry.notes)
      )
    })),
    {
      key: "benchmark-policy",
      label: `\u653F\u7B56\u7D44\u5408${benchmarks.policy.version === null ? "" : `\uFF08\u7B2C ${benchmarks.policy.version} \u7248\uFF09`}`,
      value: benchmarks.policy.returnHKD === null ? benchmarks.policy.status === "not_configured" ? "\u672A\u8A2D\u5B9A" : "\u4E0D\u63D0\u4F9B" : ratio(benchmarks.policy.returnHKD),
      note: benchmarks.policy.status !== "available" ? reasons(benchmarks.policy.reasons) : join(
        compareText(benchmarks.policy),
        policyWeights(benchmarks.policy, true),
        reasons(benchmarks.policy.notes)
      )
    },
    {
      key: "benchmark-hold",
      label: "\u7DAD\u6301\u539F\u5009\u4E0D\u52D5",
      value: benchmarks.hold.holdReturn === null ? "\u4E0D\u63D0\u4F9B" : ratio(benchmarks.hold.holdReturn),
      note: benchmarks.hold.status === "unavailable" ? reasons(benchmarks.hold.reasons) : join(benchmarks.hold.earlierPrices?.map((entry) => `${entry.name}\u63A1\u7528 ${entry.date} \u50F9\u683C`).join("\u3001"), reasons([...benchmarks.hold.reasons, ...benchmarks.hold.notes]))
    }
  ] });
  result.push({ key: "operations", title: "\u64CD\u4F5C\u6210\u7E3E\u8868", lines: [
    {
      key: "holdDifference",
      label: "\u5BE6\u969B\u7D44\u5408\u6E1B\u7DAD\u6301\u539F\u5009",
      value: benchmarks.hold.difference === null ? "\u4E0D\u63D0\u4F9B" : formatPoints(benchmarks.hold.difference),
      note: benchmarks.hold.status === "unavailable" ? reasons(benchmarks.hold.reasons) : join(
        benchmarks.hold.actualReturn === null ? "" : `\u5BE6\u969B ${ratio(benchmarks.hold.actualReturn)}\u3001\u539F\u5009 ${ratio(benchmarks.hold.holdReturn)}\uFF08\u540C\u4EE5\u4FEE\u6B63\u8FEA\u8328\u8A08\u7B97\uFF09`,
        benchmarks.hold.difference === null ? reasons(benchmarks.hold.reasons) : "\u5DEE\u8DDD\u5305\u542B\u6301\u5009\u3001\u6642\u6A5F\u53CA\u8CBB\u7528\u5F71\u97FF\uFF0C\u4E0D\u6B78\u56E0\u65BC\u55AE\u4E00\u6C7A\u7B56"
      )
    },
    {
      key: "holdAmount",
      label: "\u671F\u672B\u91D1\u984D\u5DEE",
      value: benchmarks.hold.differenceHKD === null ? "\u4E0D\u63D0\u4F9B" : money(benchmarks.hold.differenceHKD, true),
      note: benchmarks.hold.contributions.length ? benchmarks.hold.contributions.slice(0, 5).map((entry) => `${entry.name} ${money(entry.differenceHKD, true)}`).join("\u3001") : void 0
    },
    ...decisions.summary.map((row) => ({
      key: `tracking-${row.days}`,
      label: `\u6210\u4EA4\u5F8C ${row.days} \u65E5`,
      value: row.favourable + row.unfavourable + row.flat ? `\u6709\u5229 ${row.favourable} \u5B97\u3001\u4E0D\u5229 ${row.unfavourable} \u5B97${row.flat ? `\u3001\u6301\u5E73 ${row.flat} \u5B97` : ""}` : row.tracking ? "\u8FFD\u8E64\u4E2D" : row.unavailable ? "\u8CC7\u6599\u4E0D\u8DB3" : "\u6C92\u6709\u6210\u4EA4",
      note: join(row.tracking ? `\u8FFD\u8E64\u4E2D ${row.tracking} \u5B97` : "", row.unavailable ? `\u8CC7\u6599\u4E0D\u8DB3 ${row.unavailable} \u5B97` : "")
    }))
  ] });
  return result;
}
const resultText = (entry, tools) => entry.status === "tracking" ? `\u8FFD\u8E64\u4E2D\uFF08${entry.targetDate} \u5230\u671F\uFF09` : entry.status === "unavailable" ? `\u8CC7\u6599\u4E0D\u8DB3\uFF1A${tools.reasons(entry.reasons)}` : `${tools.money(entry.effectHKD, true)}\uFF08\u8CC7\u7522\u7E3D\u56DE\u5831 ${tools.ratio(entry.assetReturnHKD)}\uFF0C${entry.priceDate} \u50F9\u683C\uFF09`;
function buildAssetLines(facts, tools) {
  const { attribution } = facts;
  if (!attribution?.assets.length) return [];
  const { money, reasons, join } = tools;
  return [{ key: "attributionAssets", title: "\u5404\u9805\u8CC7\u7522\u640D\u76CA\u660E\u7D30", lines: attribution.assets.map((asset) => ({
    key: asset.key,
    label: assetLabel(asset),
    value: asset.level === "full" ? money(asset.resultHKD, true) : asset.level === "provisional" ? "\u672A\u6838\u5BE6" : "\u4E0D\u63D0\u4F9B",
    note: join(
      statusLabels[asset.status],
      `\u5E02\u503C\u8B8A\u5316 ${money(asset.valueChangeHKD, true)}`,
      asset.parts ? [["original", "\u539F\u6709"], ["added", "\u589E\u6301"], ["reduced", "\u6E1B\u6301"], ["closed", "\u6E05\u5009"]].filter(([key]) => asset.parts[key].netHKD !== "0").map(([key, label]) => `${label} ${money(asset.parts[key].netHKD, true)}`).join("\u3001") : "",
      asset.distributionsHKD && asset.distributionsHKD !== "0" ? `\u80A1\u606F ${money(asset.distributionsHKD, true)}` : "",
      asset.estimatedPriceEffectHKD === null ? "" : `\u6309\u5171\u540C\u6301\u6709\u6578\u91CF\u4F30\u7B97\u7684\u50F9\u683C\u5F71\u97FF ${money(asset.estimatedPriceEffectHKD, true)}`,
      reasons([...asset.reasons, ...asset.notes])
    )
  })) }];
}
function buildDecisionSections(facts, tools) {
  const { decisions } = facts;
  if (!decisions) return [];
  const { money, ratio, reasons, join } = tools;
  const sections = decisionSections(facts);
  if (decisions.trades.length) {
    sections.push({ key: "tradeReviews", title: "\u9010\u5B97\u6210\u4EA4\u8FFD\u8E64", lines: decisions.trades.map((trade) => ({
      key: trade.tradeId,
      label: `${trade.date} ${trade.side === "buy" ? "\u8CB7\u5165" : "\u8CE3\u51FA"} ${trade.name}`,
      value: `${trade.quantity} \xD7 ${trade.currency} ${trade.price}`,
      note: join(
        ...trade.results.map((entry) => `${entry.days} \u65E5\uFF1A${resultText(entry, tools)}`),
        `\u4EA4\u6613\u7406\u7531\uFF1A${trade.rationale ? `${trade.rationale.reason}${trade.rationale.beforeTrade ? "" : trade.rationale.beforeTrade === false ? "\uFF08\u4E8B\u5F8C\u88DC\u8A18\uFF09" : "\uFF08\u672A\u80FD\u78BA\u5B9A\u662F\u5426\u4E8B\u524D\u767B\u8A18\uFF09"}` : "\u6C92\u6709\u7D00\u9304"}`,
        trade.rationale?.invalidation ? `\u5931\u6548\u689D\u4EF6\uFF1A${trade.rationale.invalidation}` : "",
        trade.counterEvidence.length ? `\u53CD\u8B49\uFF1A${trade.counterEvidence.join("")}` : "",
        trade.improvements.length ? `\u53EF\u6539\u5584\uFF1A${trade.improvements.join("")}` : ""
      )
    })) });
  }
  if (decisions.switches.length) {
    sections.push({ key: "switchReviews", title: "\u63DB\u5009\u8FFD\u8E64\uFF08\u6309\u4F7F\u7528\u8005\u9810\u5148\u9023\u7D50\u7684\u7D00\u9304\uFF09", lines: decisions.switches.map((entry) => ({
      key: entry.id,
      label: `${entry.switchDate ?? "\u65E5\u671F\u4E0D\u8A73"} ${entry.sold.join("\u3001") || "\u4E0D\u8A73"} \u2192 ${entry.bought.join("\u3001") || "\u4E0D\u8A73"}`,
      value: entry.startHKD === null ? "\u4E0D\u63D0\u4F9B" : `\u8D77\u59CB\u91D1\u984D ${money(entry.startHKD)}`,
      note: join(reasons(entry.reasons), ...entry.results.map((result) => `${result.days} \u65E5\uFF1A${result.status === "tracking" ? `\u8FFD\u8E64\u4E2D\uFF08${result.targetDate} \u5230\u671F\uFF09` : result.status === "unavailable" ? `\u8CC7\u6599\u4E0D\u8DB3\uFF1A${reasons(result.reasons)}` : `\u65B0\u8CC7\u7522\u8F03\u820A\u8CC7\u7522 ${money(result.differenceHKD, true)}\uFF08${ratio(result.difference)}\uFF09${result.linkedLate ? "\uFF0C\u9023\u7D50\u5728\u5230\u671F\u5F8C\u624D\u767B\u8A18" : ""}`}`))
    })) });
  }
  if (decisions.omittedCount || decisions.invalidTradeIds.length) {
    sections.push({ key: "reviewCoverage", title: "\u8FFD\u8E64\u7BC4\u570D", lines: [
      ...decisions.omittedCount ? [{ key: "omitted", label: "\u672A\u9010\u5B97\u5217\u51FA", value: `${decisions.omittedCount} \u5B97`, note: "\u8F03\u65E9\u7684\u6210\u4EA4\u53EA\u8A08\u5165\u4E0A\u5217\u7D50\u679C\u5206\u4F48" }] : [],
      ...decisions.invalidTradeIds.length ? [{ key: "invalid", label: "\u8CC7\u6599\u7121\u6548", value: `${decisions.invalidTradeIds.length} \u5B97`, note: "\u7F3A\u5C11\u65E5\u671F\u3001\u6578\u91CF\u3001\u50F9\u683C\u3001\u8CBB\u7528\u6216\u532F\u7387\uFF0C\u672A\u80FD\u8FFD\u8E64" }] : []
    ] });
  }
  return sections;
}
export {
  assetLabel,
  assetStatusLabel,
  buildAssetLines,
  buildDecisionSections,
  buildPhase2Sections,
  componentLabels,
  formatPoints,
  phase2ReasonLabels,
  policyWeights,
  rebalanceLabels
};
