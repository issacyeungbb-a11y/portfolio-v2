import { buildLimitations, buildReportSections, describeReason, formatRatio } from "./present.js";
const typeLabels = { stock: "\u80A1\u7968", etf: "\u57FA\u91D1", bond: "\u50B5\u5238", crypto: "\u52A0\u5BC6\u8CA8\u5E63", cash: "\u73FE\u91D1" };
function buildDataOnlyReport(facts, narrative) {
  const rejected = narrative?.status === "rejected";
  const cause = narrative?.problems.length ? narrative.problems.map(describeReason).join("\u3001") : "\u5206\u6790\u6A21\u578B\u672A\u80FD\u53CA\u6642\u56DE\u61C9";
  const limitations = buildLimitations(facts);
  const section = (key) => buildReportSections(facts, "HKD").find((entry) => entry.key === key)?.lines.map((line) => `- ${line.label}\uFF1A${line.value}${line.note ? `\uFF08${line.note}\uFF09` : ""}`) ?? [];
  return [
    "\u3010\u672C\u6708\u4E00\u53E5\u7E3D\u7D50\u3011",
    rejected ? `\u66AB\u672A\u751F\u6210\uFF1A\u6A21\u578B\u8F38\u51FA\u672A\u80FD\u901A\u904E\u6838\u5C0D\uFF08${cause}\uFF09\uFF0C\u672C\u5831\u544A\u53EA\u5217\u51FA\u7CFB\u7D71\u8A08\u7B97\u7D50\u679C\uFF0C\u4E0D\u542B\u5224\u8B80\u3002` : `${cause}\uFF0C\u672C\u5831\u544A\u53EA\u5217\u51FA\u7CFB\u7D71\u8A08\u7B97\u7D50\u679C\uFF0C\u4E0D\u542B\u5224\u8B80\u3002`,
    "",
    "\u3010\u672C\u6708\u8CC7\u7522\u8B8A\u5316\u6458\u8981\u3011",
    ...section("balances"),
    ...section("performance"),
    ...section("attribution"),
    ...section("contributors"),
    ...section("benchmarks"),
    "",
    "\u3010\u7D44\u5408\u5065\u5EB7\u6AA2\u67E5\u3011",
    ...facts.allocation.map((slice) => `- ${typeLabels[slice.assetType] ?? slice.assetType}\uFF1A\u4F54\u6B63\u503C\u8CC7\u7522 ${formatRatio(slice.share, {})}`),
    ...["riskThemes", "stress", "defence", "collateral", "riskRules", "flows"].flatMap(section),
    "",
    "\u3010\u4E09\u500B\u91CD\u9EDE\u89C0\u5BDF\u3011",
    rejected ? "\uFF08\u66AB\u672A\u751F\u6210\u3002\u8F38\u51FA\u672A\u80FD\u901A\u904E\u6838\u5C0D\uFF0C\u66AB\u4E0D\u63D0\u4F9B\u3002\uFF09" : "\uFF08\u66AB\u672A\u751F\u6210\u3002\u6A21\u578B\u672A\u5B8C\u6210\uFF0C\u66AB\u4E0D\u63D0\u4F9B\u3002\uFF09",
    "",
    "\u3010\u4E0B\u6708\u884C\u52D5\u5EFA\u8B70\u3011",
    ...limitations.length ? limitations.map((line) => `- \u5FC5\u9808\u8DDF\u9032\uFF1A${line}`) : ["- \u5FC5\u9808\u8DDF\u9032\uFF1A\u7A0D\u5F8C\u91CD\u65B0\u751F\u6210\u5B8C\u6574\u5831\u544A\u3002"]
  ].join("\n");
}
export {
  buildDataOnlyReport
};
