import { getFirebaseAdminDb } from "./firebaseAdmin.js";
import { runPortfolioAnalysisRequest } from "./analyzePortfolio.js";
import {
  loadMonthlyFactsInput,
  parseMonth,
  recordInvalidatedConfirmations,
  ReportV2Error,
  reportPortfolioRef,
  revisionRange,
  toRevisions
} from "./monthlyReportV2.js";
import {
  buildAnalysisRequestFromAssets,
  buildAnalysisSessionWritePayload,
  buildReportDataQualitySummary,
  buildReportFactsPayload,
  generateGroundedSearchSummary,
  getScheduledAnalysisModel,
  isAbortTimeoutError,
  normalizeSnapshotDocument,
  readAnalysisPromptSettings,
  REPORT_TEXT_FORMAT_RULES,
  sanitizeForFirestore,
  SCHEDULED_MODEL_TIMEOUT_MS
} from "./scheduledAnalysis.js";
import { readListingEvidence } from "./publicListing.js";
import { isMarketDataEnabled, refreshMarketData } from "./reportV2MarketData.js";
import { approveSearchTargets, selectSearchSecurities } from "./searchPrivacy.js";
import { buildReportAllocationSummaryFromHoldings } from "../src/lib/portfolio/reportAllocationSummary.js";
import { buildMonthlyFactsV2 } from "../src/lib/reportV2/buildFacts.js";
import { DAY_MS, hongKongMidnight } from "../src/lib/reportV2/period.js";
import { buildAssetSections, buildLimitations, buildReportSections, formatRatio, presentHKD } from "../src/lib/reportV2/present.js";
import { parseDecimal, toNumber, ZERO } from "../src/lib/reportV2/decimal.js";
import { convertStrict, normalizeFxRates } from "../src/lib/reportV2/valuation.js";
const REPORT_V2_PROMPT_VERSION = "2026-12-phase3-1";
const SEARCH_WINDOW_MS = 7 * DAY_MS;
const MODEL_BUDGET_MS = 27e4;
const NO_RESULT_NOTICE = "\uFF08\u7CFB\u7D71\u63D0\u793A\uFF1A\u672C\u6708\u6295\u8CC7\u640D\u76CA\u672A\u80FD\u6838\u5BE6\uFF0C\u6B63\u6587\u5982\u63D0\u53CA\u5347\u8DCC\uFF0C\u53EA\u5C6C\u5E33\u9762\u8B8A\u5316\uFF0C\u4E0D\u4EE3\u8868\u6295\u8CC7\u76C8\u8667\u3002\uFF09";
const typeLabels = { stock: "\u80A1\u7968", etf: "\u57FA\u91D1", bond: "\u50B5\u5238", crypto: "\u52A0\u5BC6\u8CA8\u5E63", cash: "\u73FE\u91D1" };
function factLines(facts) {
  const sections = [...buildReportSections(facts, "HKD"), ...buildAssetSections(facts, "HKD")].flatMap((section) => [
    `\u3010${section.title}\u3011`,
    ...section.lines.map((line) => `- ${line.label}\uFF1A${line.value}${line.note ? `\uFF08${line.note}\uFF09` : ""}`)
  ]);
  const allocation = facts.allocation.map((slice) => `- ${typeLabels[slice.assetType] ?? slice.assetType}\uFF1A${presentHKD(slice.valueHKD, "HKD", {})}\uFF0C\u4F54\u6B63\u503C\u8CC7\u7522 ${formatRatio(slice.share, {})}`);
  const holdings = facts.holdings.slice(0, 12).map((holding) => `- ${holding.ticker || holding.name}\uFF1A${presentHKD(holding.valueHKD, "HKD", {})}\uFF0C\u4F54\u6DE8\u8CC7\u7522 ${formatRatio(holding.shareOfNet, {})}`);
  return [...sections, "\u3010\u8CC7\u7522\u985E\u5225\u3011", ...allocation, "\u3010\u4E3B\u8981\u6301\u5009\u3011", ...holdings];
}
function phase2Rules(facts) {
  const { attribution, benchmarks } = facts;
  if (!attribution || !benchmarks || attribution.status === "not_reconciled") {
    return ["\u55AE\u9805\u8CC7\u7522\u7684\u8CB7\u8CE3\u3001\u5206\u6D3E\u53CA\u8CA2\u737B\u672A\u80FD\u6838\u5BE6\u3002\u4E0D\u53EF\u5BEB\u51FA\u500B\u5225\u8CC7\u7522\u7684\u8CA2\u737B\u91D1\u984D\u3001\u6700\u5927\u8CA2\u737B\u6216\u6700\u5927\u62D6\u7D2F\uFF1B\u53EA\u53EF\u63CF\u8FF0\u5E02\u503C\u8B8A\u5316\uFF0C\u4E26\u8A3B\u660E\u4E26\u975E\u76C8\u8667\u3002", "\u4E0D\u53EF\u7A31\u7D44\u5408\u8DD1\u8D0F\u6216\u8DD1\u8F38\u4EFB\u4F55\u57FA\u6E96\u3002"];
  }
  const compared = [...benchmarks.market, benchmarks.policy, benchmarks.hold].some((entry) => entry.difference !== null);
  return [
    "\u500B\u5225\u8CC7\u7522\u7684\u8CA2\u737B\u53EA\u53EF\u5F15\u7528\u3010\u6295\u8CC7\u640D\u76CA\u4F86\u6E90\u3011\u3001\u3010\u4E3B\u8981\u8CA2\u737B\u53CA\u62D6\u7D2F\u3011\u53CA\u3010\u5404\u9805\u8CC7\u7522\u640D\u76CA\u660E\u7D30\u3011\u6240\u5217\u6578\u5B57\u3002\u65B0\u8CB7\u5165\u6216\u6E05\u5009\u91D1\u984D\u4E26\u975E\u76C8\u8667\uFF0C\u4E0D\u53EF\u7576\u4F5C\u8CA2\u737B\u3002",
    "\u6A19\u793A\u300C\u4E0D\u63D0\u4F9B\u300D\u7684\u8CC7\u7522\u53EA\u53EF\u63CF\u8FF0\u5E02\u503C\u8B8A\u5316\uFF0C\u4E0D\u53EF\u63A8\u7B97\u76C8\u8667\u3002\u6709\u672A\u5206\u914D\u9805\u6642\u5FC5\u9808\u5BEB\u660E\u91D1\u984D\uFF0C\u4E26\u8AAA\u660E\u4E0D\u5C6C\u4EFB\u4F55\u55AE\u4E00\u8CC7\u7522\u3002",
    compared ? "\u53EA\u53EF\u5C31\u5217\u6709\u5DEE\u8DDD\u7684\u57FA\u6E96\u6BD4\u8F03\u8868\u73FE\uFF0C\u4E26\u4EE5\u767E\u5206\u9EDE\u8868\u9054\uFF1B\u6A19\u793A\u300C\u4E0D\u63D0\u4F9B\u300D\u300C\u672A\u8A2D\u5B9A\u300D\u6216\u300C\u4E0D\u8A08\u7B97\u5DEE\u8DDD\u300D\u7684\u57FA\u6E96\u4E0D\u53EF\u6BD4\u8F03\uFF0C\u4EA6\u4E0D\u53EF\u81EA\u884C\u76F8\u6E1B\u6216\u4F30\u8A08\u3002" : "\u672C\u6708\u6C92\u6709\u53EF\u7528\u7684\u57FA\u6E96\u5DEE\u8DDD\uFF0C\u4E0D\u53EF\u7A31\u7D44\u5408\u8DD1\u8D0F\u6216\u8DD1\u8F38\u4EFB\u4F55\u57FA\u6E96\u3002",
    "\u64CD\u4F5C\u6210\u7E3E\u7684\u5DEE\u8DDD\u5305\u542B\u6301\u5009\u3001\u6642\u6A5F\u53CA\u8CBB\u7528\u5F71\u97FF\uFF0C\u4E0D\u53EF\u6B78\u56E0\u65BC\u55AE\u4E00\u6C7A\u7B56\uFF1B\u6A19\u793A\u300C\u8FFD\u8E64\u4E2D\u300D\u7684\u6210\u4EA4\u4E0D\u53EF\u4E0B\u7D50\u8AD6\u3002",
    "\u7CFB\u7D71\u6C92\u6709\u63D0\u4F9B\u4EA4\u6613\u6216\u63DB\u5009\u7684\u52D5\u6A5F\u3002\u4E0D\u53EF\u63A8\u6E2C\u8CB7\u8CE3\u6216\u63DB\u5009\u7684\u539F\u56E0\uFF0C\u4EA6\u4E0D\u53EF\u628A\u4E00\u5B97\u8CE3\u51FA\u8207\u53E6\u4E00\u5B97\u8CB7\u5165\u81EA\u884C\u9023\u6210\u63DB\u5009\u3002"
  ];
}
function phase3Rules(facts) {
  const { risk } = facts;
  if (!risk) return ["\u8B66\u6212\u7DDA\u3001\u76EE\u6A19\u6BD4\u91CD\u53CA\u518D\u5E73\u8861\u898F\u5247\u5C1A\u672A\u7531\u4F7F\u7528\u8005\u8A2D\u5B9A\u3002\u4EFB\u4F55\u754C\u7DDA\u53EA\u53EF\u7A31\u70BA\u793A\u4F8B\uFF0C\u4E0D\u53EF\u7A31\u70BA\u5DF2\u89F8\u767C\u8B66\u544A\u3002"];
  if (risk.status !== "available") return ["\u672C\u6708\u672A\u80FD\u8A08\u7B97\u7A7F\u900F\u98A8\u96AA\u53CA\u58D3\u529B\u6E2C\u8A66\uFF0C\u4E0D\u53EF\u4F30\u8A08\u4E3B\u984C\u66DD\u96AA\u3001\u58D3\u529B\u640D\u5931\u3001\u9632\u5B88\u80FD\u529B\u6216\u5065\u5EB7\u56E0\u5B50\u3002"];
  const applied = risk.rules.filter((rule) => rule.status === "triggered" || rule.status === "not_triggered");
  return [
    "\u3010\u7D44\u5408\u5065\u5EB7\u6AA2\u67E5\u3011\u9808\u4EA4\u4EE3\u91CD\u758A\u98A8\u96AA\u3001\u53EF\u52D5\u7528\u9632\u5B88\u8CC7\u91D1\u53CA\u58D3\u529B\u640D\u5931\uFF0C\u4E26\u6307\u51FA\u672A\u6DB5\u84CB\u7BC4\u570D\u3002",
    "\u4E3B\u984C\u66DD\u96AA\u53EA\u53EF\u5F15\u7528\u3010\u7D93\u6FDF\u4E3B\u984C\u3011\u6240\u5217\u6578\u5B57\uFF1B\u540C\u4E00\u8CC7\u7522\u53EF\u5C6C\u591A\u500B\u4E3B\u984C\uFF0C\u4E0D\u53EF\u628A\u5404\u4E3B\u984C\u76F8\u52A0\u3002\u76F8\u95DC\u4F01\u696D\u7684\u5E02\u503C\u4E0D\u53EF\u7576\u4F5C\u7B49\u984D\u52A0\u5BC6\u8CC7\u7522\u73FE\u8CA8\u3002",
    "\u58D3\u529B\u6E2C\u8A66\u53EA\u5C6C\u5047\u8A2D\u60C5\u5883\uFF0C\u4E0D\u53EF\u7A31\u70BA\u9810\u6E2C\u3001\u9810\u671F\u640D\u5931\u6216\u767C\u751F\u6A5F\u7387\uFF1B\u5F15\u7528\u640D\u5931\u6642\u9808\u8AAA\u660E\u6709\u672A\u6DB5\u84CB\u7684\u6301\u5009\uFF08\u5982\u6709\uFF09\uFF0C\u4E0D\u53EF\u81EA\u884C\u63A8\u7B97\u5176\u4ED6\u8DCC\u5E45\u3002",
    risk.collateral.status === "assessed" ? "\u5065\u5EB7\u56E0\u5B50\u53EA\u53CD\u6620\u6240\u5217\u6642\u9593\u7684\u8CC7\u6599\uFF0C\u4E0D\u53EF\u7A31\u70BA\u5B89\u5168\uFF0C\u4EA6\u4E0D\u53EF\u63A8\u7B97\u6E05\u7B97\u50F9\u3002" : risk.collateral.status === "no_borrowing" ? "" : "\u501F\u8CB8\u7684\u62B5\u62BC\u8CC7\u6599\u4E0D\u8DB3\u3002\u53EA\u53EF\u5BEB\u300C\u672A\u80FD\u8A55\u4F30\u300D\uFF0C\u4E0D\u53EF\u4F30\u8A08\u5065\u5EB7\u56E0\u5B50\u6216\u6E05\u7B97\u50F9\uFF0C\u4EA6\u4E0D\u53EF\u7A31\u501F\u8CB8\u5B89\u5168\u6216\u5371\u96AA\u3002",
    risk.defence.policy.status === "applied" ? "\u9632\u5B88\u6DE8\u984D\u6309\u4F7F\u7528\u8005\u5DF2\u78BA\u8A8D\u7684\u653F\u7B56\u8A08\u7B97\uFF0C\u4E0D\u53EF\u66F4\u6539\u7576\u4E2D\u5305\u62EC\u7684\u9805\u76EE\u3002" : "\u9632\u5B88\u6DE8\u984D\u7684\u8A08\u7B97\u653F\u7B56\u5C1A\u672A\u78BA\u8A8D\uFF0C\u4E0D\u53EF\u81EA\u884C\u8A08\u7B97\u9632\u5B88\u6DE8\u984D\uFF0C\u4EA6\u4E0D\u53EF\u628A\u7A69\u5B9A\u5E63\u6216\u9577\u50B5\u7576\u4F5C\u73FE\u91D1\u3002",
    applied.length ? "\u53EA\u6709\u3010\u8B66\u6212\u7DDA\u3011\u6A19\u793A\u300C\u5DF2\u89F8\u767C\u300D\u8005\u624D\u53EF\u7A31\u70BA\u89F8\u767C\uFF1B\u4E0D\u53EF\u66F4\u6539\u9580\u6ABB\uFF0C\u4EA6\u4E0D\u53EF\u81EA\u884C\u52A0\u5165\u5176\u4ED6\u9580\u6ABB\u3002" : "\u6C92\u6709\u5DF2\u78BA\u8A8D\u4E26\u53EF\u5224\u65B7\u7684\u8B66\u6212\u7DDA\uFF0C\u4E0D\u53EF\u7A31\u4EFB\u4F55\u8B66\u544A\u5DF2\u89F8\u767C\uFF0C\u4EA6\u4E0D\u53EF\u81EA\u884C\u8A02\u7ACB\u9580\u6ABB\u3002",
    "\u76EE\u6A19\u6BD4\u91CD\u53CA\u518D\u5E73\u8861\u898F\u5247\u5982\u672A\u5217\u51FA\uFF0C\u53EA\u53EF\u7A31\u70BA\u793A\u4F8B\u3002\u4F7F\u7528\u8005\u80FD\u627F\u53D7\u500B\u5225\u80A1\u7968\u5927\u5E45\u56DE\u843D\uFF0C\u4E0D\u4EE3\u8868\u6574\u500B\u7D44\u5408\u3001\u501F\u8CB8\u6216\u69D3\u687F\u4EA6\u53EF\u627F\u53D7\u3002"
  ].filter(Boolean);
}
function buildMonthlyQuestionV2(facts, search) {
  const verified = facts.performance.investmentResultHKD !== null;
  const limitations = buildLimitations(facts);
  return [
    `\u8ACB\u4EE5\u7E41\u9AD4\u4E2D\u6587\u66F8\u9762\u8A9E\u64B0\u5BEB${facts.period.label}\u7684\u6BCF\u6708\u8CC7\u7522\u5206\u6790\uFF0C\u4F5C\u7528\u662F\u76E3\u5BDF\u3001\u63D0\u793A\u98A8\u96AA\u53CA\u5217\u51FA\u4E0B\u6708\u8DDF\u9032\u4E8B\u9805\u3002`,
    "\u6240\u6709\u91D1\u984D\u3001\u6BD4\u7387\u53CA\u6838\u5C0D\u72C0\u614B\u5747\u7531\u7CFB\u7D71\u8A08\u7B97\uFF0C\u4E26\u6703\u7368\u7ACB\u986F\u793A\u5728\u6B63\u6587\u4E4B\u524D\u3002\u4F60\u53EA\u8CA0\u8CAC\u89E3\u8B80\uFF0C\u4E0D\u53EF\u81EA\u884C\u8A08\u7B97\u3001\u63A8\u7B97\u6216\u66F4\u6539\u4EFB\u4F55\u6578\u5B57\u3002",
    "\u5FC5\u9808\u6309\u4EE5\u4E0B\u6B21\u5E8F\u8F38\u51FA\u4E94\u6BB5\uFF0C\u6BCF\u6BB5\u4EE5\u3010\u3011\u4F5C\u6A19\u984C\uFF1A",
    "\u3010\u672C\u6708\u4E00\u53E5\u7E3D\u7D50\u3011\uFF08\u4E00\u53E5\uFF09",
    "\u3010\u672C\u6708\u8CC7\u7522\u8B8A\u5316\u6458\u8981\u3011\uFF08\u56DB\u81F3\u516D\u9EDE\uFF09",
    "\u3010\u7D44\u5408\u5065\u5EB7\u6AA2\u67E5\u3011\uFF08\u9632\u5B88\u80FD\u529B\u3001\u5E63\u5225\u3001\u96C6\u4E2D\u7A0B\u5EA6\u53CA\u8CC7\u6599\u54C1\u8CEA\uFF09",
    "\u3010\u4E09\u500B\u91CD\u9EDE\u89C0\u5BDF\u3011\uFF08\u525B\u597D\u4E09\u9EDE\uFF09",
    "\u3010\u4E0B\u6708\u884C\u52D5\u5EFA\u8B70\u3011\uFF08\u4E8C\u81F3\u56DB\u9EDE\uFF0C\u5206\u70BA\u300C\u5FC5\u9808\u8DDF\u9032\u300D\u3001\u300C\u53EF\u4EE5\u8003\u616E\u300D\u3001\u300C\u66AB\u6642\u4E0D\u5EFA\u8B70\u300D\uFF0C\u4E26\u5BEB\u660E\u89F8\u767C\u689D\u4EF6\uFF09",
    "",
    "\u898F\u5247\uFF1A",
    "\u53EA\u53EF\u5F15\u7528\u4E0B\u5217\u7CFB\u7D71\u8CC7\u6599\u53CA\u5916\u90E8\u80CC\u666F\uFF0C\u4E0D\u53EF\u865B\u69CB\u65B0\u805E\u3001\u6578\u5B57\u3001\u6301\u5009\u6216\u4EA4\u6613\u3002",
    "\u6DE8\u8CC7\u7522\u8B8A\u5316\u5305\u542B\u51FA\u5165\u91D1\uFF0C\u4E0D\u53EF\u7A31\u70BA\u6295\u8CC7\u56DE\u5831\u3001\u76C8\u5229\u6216\u8667\u640D\u3002",
    verified ? "\u6295\u8CC7\u640D\u76CA\u53EA\u53EF\u5F15\u7528\u7CFB\u7D71\u5217\u51FA\u7684\u6578\u5B57\uFF1B\u5F15\u7528\u56DE\u5831\u7387\u6642\u5FC5\u9808\u540C\u6642\u5BEB\u660E\u53E3\u5F91\uFF0C\u4F8B\u5982\u300C\u81EA\u7136\u6708\u4F30\u7B97\u56DE\u5831\u300D\uFF0C\u4E0D\u53EF\u7A31\u70BA\u6B63\u5F0F\u56DE\u5831\u3002" : "\u672C\u6708\u672A\u80FD\u63D0\u4F9B\u6295\u8CC7\u640D\u76CA\u53CA\u56DE\u5831\u7387\u3002\u4E0D\u53EF\u5BEB\u51FA\u4EFB\u4F55\u640D\u76CA\u91D1\u984D\u6216\u56DE\u5831\u7387\uFF0C\u4E0D\u53EF\u7A31\u672C\u6708\u76C8\u5229\u3001\u8667\u640D\u3001\u8DD1\u8D0F\u6216\u8DD1\u8F38\uFF1B\u60C5\u5883\u4F30\u7B97\u4EA6\u4E0D\u53EF\u5BEB\u5165\u6B63\u6587\u3002",
    facts.performance.formalMonth.value === null ? "\u672C\u6708\u6C92\u6709\u6B63\u5F0F\u81EA\u7136\u6708\u56DE\u5831\uFF0C\u4E0D\u53EF\u5BA3\u7A31\u6709\u3002" : "",
    ...phase2Rules(facts),
    ...phase3Rules(facts),
    "\u6301\u5009\u7684\u5E73\u5747\u6210\u672C\u5982\u70BA\u96F6\uFF0C\u4EE3\u8868\u6210\u672C\u4E0D\u8A73\uFF0C\u4E0D\u53EF\u8996\u70BA\u5168\u6578\u76C8\u5229\u3002",
    search.available ? "\u5B8F\u89C0\u5167\u5BB9\u53EA\u53EF\u5F15\u7528\u4E0B\u5217\u5916\u90E8\u80CC\u666F\uFF0C\u4E26\u8207\u7D44\u5408\u8CC7\u6599\u5C0D\u7167\u3002" : "\u672C\u6708\u6C92\u6709\u53EF\u7528\u7684\u5916\u90E8\u80CC\u666F\u3002\u4E0D\u53EF\u4F5C\u5B8F\u89C0\u6216\u5E02\u5834\u6B78\u56E0\uFF0C\u53EA\u9808\u8AAA\u660E\u8CC7\u6599\u672A\u53D6\u5F97\u3002",
    limitations.length ? "\u3010\u4E0B\u6708\u884C\u52D5\u5EFA\u8B70\u3011\u7684\u300C\u5FC5\u9808\u8DDF\u9032\u300D\u9808\u5305\u62EC\u4FEE\u5FA9\u4E0B\u5217\u8CC7\u6599\u9650\u5236\u3002" : "",
    REPORT_TEXT_FORMAT_RULES,
    "",
    "\u7CFB\u7D71\u8CC7\u6599\uFF1A",
    ...factLines(facts),
    "",
    "\u8CC7\u6599\u9650\u5236\uFF1A",
    ...limitations.length ? limitations.map((line) => `- ${line}`) : ["- \u6C92\u6709"],
    "",
    "\u5916\u90E8\u80CC\u666F\uFF1A",
    search.available ? search.summary : "\u672A\u53D6\u5F97\u3002"
  ].filter((line, index, lines) => line !== "" || lines[index - 1] !== "").join("\n");
}
function buildDataOnlyReport(facts) {
  const limitations = buildLimitations(facts);
  const section = (key) => buildReportSections(facts, "HKD").find((entry) => entry.key === key)?.lines.map((line) => `- ${line.label}\uFF1A${line.value}${line.note ? `\uFF08${line.note}\uFF09` : ""}`) ?? [];
  return [
    "\u3010\u672C\u6708\u4E00\u53E5\u7E3D\u7D50\u3011",
    "\u5206\u6790\u6A21\u578B\u672A\u80FD\u53CA\u6642\u56DE\u61C9\uFF0C\u672C\u5831\u544A\u53EA\u5217\u51FA\u7CFB\u7D71\u8A08\u7B97\u7D50\u679C\uFF0C\u4E0D\u542B\u5224\u8B80\u3002",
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
    "\uFF08\u6A21\u578B\u672A\u5B8C\u6210\uFF0C\u66AB\u4E0D\u63D0\u4F9B\u3002\uFF09",
    "",
    "\u3010\u4E0B\u6708\u884C\u52D5\u5EFA\u8B70\u3011",
    ...limitations.length ? limitations.map((line) => `- \u5FC5\u9808\u8DDF\u9032\uFF1A${line}`) : ["- \u5FC5\u9808\u8DDF\u9032\uFF1A\u7A0D\u5F8C\u91CD\u65B0\u751F\u6210\u5B8C\u6574\u5831\u544A\u3002"]
  ].join("\n");
}
function buildRequest(snapshot, question, background, inputDigest) {
  const request = buildAnalysisRequestFromAssets({
    assets: snapshot.holdings.map((holding, index) => ({
      id: `${holding.assetId ?? holding.ticker}-${index}`,
      name: holding.name,
      symbol: holding.ticker,
      assetType: holding.assetType,
      accountSource: holding.accountSource,
      currency: holding.currency,
      quantity: Number(holding.quantity ?? 0),
      averageCost: Number(holding.averageCost ?? 0),
      currentPrice: Number(holding.price ?? 0)
    })),
    category: "asset_analysis",
    analysisQuestion: question,
    analysisBackground: background,
    analysisModel: getScheduledAnalysisModel(),
    snapshotHashOverride: inputDigest
  });
  const rates = normalizeFxRates(snapshot.fxRates);
  const toHKD = (value, currency) => {
    const converted = convertStrict(parseDecimal(value) ?? ZERO, currency, "HKD", rates);
    return converted.ok ? toNumber(converted.value) : null;
  };
  request.holdings = request.holdings.map((holding) => {
    const source = snapshot.holdings.find((entry, index) => `${entry.assetId ?? entry.ticker}-${index}` === holding.id);
    return {
      ...holding,
      marketValueHKD: toHKD(holding.marketValue, holding.currency) ?? Number(source.marketValueHKD ?? 0),
      costValueHKD: toHKD(holding.costValue, holding.currency) ?? 0
    };
  });
  const total = request.holdings.reduce((value, holding) => value + holding.marketValueHKD, 0);
  request.totalValueHKD = total;
  request.totalCostHKD = request.holdings.reduce((value, holding) => value + holding.costValueHKD, 0);
  const share = (keyOf) => {
    const buckets = /* @__PURE__ */ new Map();
    for (const holding of request.holdings) buckets.set(keyOf(holding), (buckets.get(keyOf(holding)) ?? 0) + holding.marketValueHKD);
    return [...buckets.entries()].map(([key, value]) => ({ key, totalValueHKD: value, percentage: total > 0 ? value / total * 100 : 0 })).sort((left, right) => right.totalValueHKD - left.totalValueHKD);
  };
  request.allocationsByType = share((holding) => holding.assetType).map(({ key, ...rest }) => ({ assetType: key, ...rest }));
  request.allocationsByCurrency = share((holding) => holding.currency).map(({ key, ...rest }) => ({ currency: key, ...rest }));
  return request;
}
function strictSnapshot(snapshot, fxRates) {
  const rates = normalizeFxRates(fxRates);
  const holdings = snapshot.holdings.flatMap((holding) => {
    const converted = convertStrict(parseDecimal(holding.quantity * holding.currentPrice) ?? ZERO, holding.currency, "HKD", rates);
    return converted.ok ? [{ ...holding, marketValueHKD: toNumber(converted.value) }] : [];
  });
  return { ...snapshot, holdings, totalValueHKD: holdings.reduce((value, holding) => value + holding.marketValueHKD, 0) };
}
function reusable(revisions, digest) {
  const latest = revisions.at(-1);
  return latest && latest.inputDigest === digest && !latest.isTimeoutFallback ? latest : void 0;
}
function buildSearchTargets(facts, listings = []) {
  const targets = selectSearchSecurities(facts.holdings.map(({ ticker, assetType, currency }) => ({ symbol: ticker, assetType, currency })), listings).map((entry) => ({ ...entry, currency: "HKD", quantity: 0, currentPrice: 0 }));
  return approveSearchTargets(targets);
}
async function runMonthlyReportV2(month, generationJobId, dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const monthKey = parseMonth(month, startedAt);
  let loaded = await loadMonthlyFactsInput(monthKey, { db, now });
  if (loaded.marketNeeds && (dependencies.marketData || isMarketDataEnabled()) && await refreshMarketData(monthKey, loaded.marketNeeds, () => readListingEvidence(db), { db, now, source: dependencies.marketData })) {
    loaded = await loadMonthlyFactsInput(monthKey, { db, now });
  }
  const { input, review, closingDocument } = loaded;
  const facts = buildMonthlyFactsV2(input);
  if (!input.closing || !closingDocument) throw new ReportV2Error(`\u672A\u627E\u5230${facts.period.label}\u7684\u671F\u672B\u5FEB\u7167\uFF0C\u672A\u80FD\u751F\u6210\u6708\u5831\u3002`);
  await recordInvalidatedConfirmations(review, facts.flows, { db, now });
  const existing = reusable(toRevisions(await revisionRange(db, monthKey).get()), facts.inputs.inputDigest);
  const reuse = (saved) => ({
    sessionDocId: saved.id,
    isTimeoutFallback: false,
    created: false,
    message: `\u8CC7\u6599\u53CA\u6838\u5C0D\u7D50\u679C\u6C92\u6709\u6539\u8B8A\uFF0C\u6CBF\u7528\u7B2C ${saved.revision} \u7248\u6708\u5831\u3002`
  });
  if (existing) return reuse(existing);
  const settings = await (dependencies.readPromptSettings ?? readAnalysisPromptSettings)();
  const closing = input.closing;
  const deadline = startedAt + MODEL_BUDGET_MS;
  const searchAllowed = startedAt - hongKongMidnight(facts.period.nextStartDate) <= SEARCH_WINDOW_MS;
  const assets = searchAllowed ? buildSearchTargets(facts, await readListingEvidence(db)) : [];
  const searched = searchAllowed ? await (dependencies.search ?? generateGroundedSearchSummary)({ assets, mode: "monthly", deadline }) : null;
  const search = { summary: searched?.summary ?? "", available: Boolean(searched && !searched.error && searched.summary.trim()) };
  const request = buildRequest(closing, buildMonthlyQuestionV2(facts, search), settings.asset_analysis, facts.inputs.inputDigest);
  let response;
  try {
    response = await (dependencies.analyze ?? runPortfolioAnalysisRequest)(request, {
      delivery: "manual",
      maxTokens: 8e3,
      modelTimeoutMs: Math.max(1, Math.min(SCHEDULED_MODEL_TIMEOUT_MS, deadline - now() - 1e4))
    });
    if (facts.performance.investmentResultHKD === null) response = { ...response, answer: `${response.answer.trim()}

${NO_RESULT_NOTICE}` };
  } catch (error) {
    if (!isAbortTimeoutError(error)) throw error;
    response = {
      ok: true,
      route: "/api/analyze",
      mode: "live",
      cacheKey: request.cacheKey,
      category: "asset_analysis",
      provider: "anthropic",
      model: request.analysisModel,
      snapshotHash: request.snapshotHash,
      analysisQuestion: request.analysisQuestion ?? "",
      analysisBackground: request.analysisBackground ?? "",
      delivery: "manual",
      generatedAt: new Date(now()).toISOString(),
      answer: buildDataOnlyReport(facts),
      isTimeoutFallback: true
    };
  }
  const closingSnapshot = strictSnapshot(normalizeSnapshotDocument(closingDocument, closingDocument.id), closing.fxRates);
  const allocationSummary = buildReportAllocationSummaryFromHoldings({
    holdings: closingSnapshot.holdings,
    asOfDate: closingSnapshot.date,
    basis: "monthly",
    snapshotFxRates: closing.fxRates
  });
  const legacy = buildReportFactsPayload({
    reportType: "monthly",
    generatedAt: response.generatedAt,
    periodStartDate: input.opening?.date ?? facts.period.startDate,
    periodEndDate: closing.date,
    baselineSnapshot: null,
    currentSnapshot: closingSnapshot,
    totalCostHKD: request.totalCostHKD,
    allocationSummary,
    allocationsByCurrency: request.allocationsByCurrency,
    model: response.model,
    provider: response.provider,
    snapshotHash: facts.inputs.inputDigest,
    dataQualitySummary: { ...buildReportDataQualitySummary({ assets: [], snapshotMeta: closingSnapshot }), warningMessages: buildLimitations(facts) },
    topHoldingsByHKD: [...request.holdings].sort((left, right) => right.marketValueHKD - left.marketValueHKD),
    comparison: null,
    fxSource: closingSnapshot.fxSource,
    fxRatesUsed: closingSnapshot.fxRatesUsed
  });
  const sessions = reportPortfolioRef(db).collection("analysisSessions");
  return db.runTransaction(async (transaction) => {
    const revisions = toRevisions(await transaction.get(revisionRange(db, monthKey)));
    const duplicate = reusable(revisions, facts.inputs.inputDigest);
    if (duplicate) return reuse(duplicate);
    const revision = (revisions.at(-1)?.revision ?? 0) + 1;
    const id = `monthly-${monthKey}-r${String(revision).padStart(4, "0")}`;
    const payload = {
      ...legacy,
      baselineSnapshotId: input.opening?.id,
      baselineSnapshotDate: input.opening?.date,
      promptVersion: REPORT_V2_PROMPT_VERSION,
      v2: { ...facts, revision, generatedAt: response.generatedAt }
    };
    transaction.create(sessions.doc(id), {
      ...buildAnalysisSessionWritePayload({
        response: { ...response, assetCount: facts.counts.rawRows },
        title: `${facts.period.label}\u6BCF\u6708\u8CC7\u7522\u5206\u6790`,
        allocationSummary,
        reportFactsPayload: payload,
        delivery: "manual",
        periodStartDate: legacy.periodStartDate,
        periodEndDate: legacy.periodEndDate
      }),
      generationJobId,
      reportV2: sanitizeForFirestore({
        monthKey,
        revision,
        inputDigest: facts.inputs.inputDigest,
        algorithmVersion: facts.algorithmVersion,
        policyVersion: facts.policyVersion
      })
    });
    return {
      sessionDocId: id,
      isTimeoutFallback: response.isTimeoutFallback === true,
      created: true,
      message: response.isTimeoutFallback === true ? `\u6A21\u578B\u56DE\u61C9\u903E\u6642\uFF0C\u5DF2\u5132\u5B58\u53EA\u6709\u6578\u64DA\u7684\u7B2C ${revision} \u7248\u6708\u5831\uFF1B\u53EF\u7A0D\u5F8C\u91CD\u65B0\u751F\u6210\u3002` : `\u5DF2\u5132\u5B58${facts.period.label}\u7B2C ${revision} \u7248\u6708\u5831\uFF0C\u539F\u6709\u7248\u672C\u4FDD\u7559\u4E0D\u8B8A\u3002`
    };
  });
}
export {
  NO_RESULT_NOTICE,
  REPORT_V2_PROMPT_VERSION,
  buildDataOnlyReport,
  buildMonthlyQuestionV2,
  buildSearchTargets,
  runMonthlyReportV2
};
