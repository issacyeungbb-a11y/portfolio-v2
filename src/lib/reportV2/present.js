import { parseDecimal, toFixedText, toText, decimal, multiply, roundTo, sum } from "./decimal.js";
import { buildAssetLines, buildDecisionSections, buildPhase2Sections, phase2ReasonLabels } from "./presentPhase2.js";
import { buildPhase3Sections, buildRiskDetailSections, phase3ReasonLabels } from "./presentPhase3.js";
import { buildPhase4Details, buildPhase4Sections, phase4ReasonLabels } from "./presentPhase4.js";
import { convertStrict, normalizeFxRates } from "./valuation.js";
const NOT_CONVERTIBLE = "\u7121\u6CD5\u63DB\u7B97";
const NOT_AVAILABLE = "\u672A\u6709\u8CC7\u6599";
const reasonLabels = {
  opening_missing: "\u7F3A\u5C11\u671F\u521D\u5FEB\u7167",
  opening_incomplete: "\u671F\u521D\u4F30\u503C\u4E0D\u5B8C\u6574",
  closing_missing: "\u7F3A\u5C11\u671F\u672B\u5FEB\u7167",
  closing_incomplete: "\u671F\u672B\u4F30\u503C\u4E0D\u5B8C\u6574",
  valuation_time_unknown: "\u4F30\u503C\u6642\u9593\u672A\u4FDD\u5B58",
  valuation_off_boundary: "\u4F30\u503C\u6642\u9593\u8207\u6708\u4EFD\u754C\u7DDA\u6709\u504F\u5DEE",
  price_time_unknown: "\u90E8\u5206\u8CC7\u7522\u6C92\u6709\u5831\u50F9\u6642\u9593",
  price_time_off_boundary: "\u90E8\u5206\u5831\u50F9\u904E\u820A\uFF0C\u4E0D\u8DB3\u4EE5\u4EE3\u8868\u6708\u4EFD\u754C\u7DDA\u7576\u523B",
  price_after_boundary: "\u90E8\u5206\u5831\u50F9\u5728\u6708\u4EFD\u754C\u7DDA\u4E4B\u5F8C\uFF0C\u4E0D\u53EF\u63A1\u7528",
  close_not_proven: "\u90E8\u5206\u5831\u50F9\u5728\u6536\u5E02\u5F8C\u624D\u767C\u4F48\uFF0C\u4F86\u6E90\u6C92\u6709\u5217\u660E\u662F\u6B63\u5F0F\u6536\u5E02\u50F9",
  market_hours_unknown: "\u90E8\u5206\u5E02\u5834\u7684\u4EA4\u6613\u6642\u6BB5\u4E0D\u8A73",
  fx_time_unknown: "\u532F\u7387\u6C92\u6709\u4FDD\u5B58\u5831\u50F9\u6642\u9593",
  fx_time_off_boundary: "\u532F\u7387\u5831\u50F9\u904E\u820A",
  fx_after_boundary: "\u532F\u7387\u5831\u50F9\u5728\u6708\u4EFD\u754C\u7DDA\u4E4B\u5F8C\uFF0C\u4E0D\u53EF\u63A1\u7528",
  price_fallback: "\u90E8\u5206\u8CC7\u7522\u6CBF\u7528\u8F03\u820A\u50F9\u683C",
  snapshot_date_conflict: "\u5FEB\u7167\u65E5\u671F\u8207\u4F30\u503C\u6642\u9593\u4E0D\u7B26",
  endpoint_order_invalid: "\u671F\u521D\u4F30\u503C\u4E0D\u65E9\u65BC\u671F\u672B\u4F30\u503C",
  endpoint_too_far: "\u5FEB\u7167\u65E5\u671F\u8207\u6708\u4EFD\u754C\u7DDA\u76F8\u5DEE\u904E\u9060",
  flows_not_verified: "\u8CC7\u91D1\u6D41\u6C34\u672A\u6838\u5BE6",
  valuation_missing_at_flow: "\u7F3A\u5C11\u5165\u91D1\u6216\u63D0\u6B3E\u524D\u7684\u4F30\u503C",
  daily_approximation_only: "\u53EA\u6709\u65E5\u8FD1\u4F3C\u4F30\u503C",
  denominator_not_positive: "\u8A08\u7B97\u57FA\u6578\u70BA\u96F6\u6216\u8CA0\u6578",
  closing_not_positive: "\u671F\u672B\u6DE8\u8CC7\u7522\u70BA\u96F6\u6216\u8CA0\u6578\uFF0C\u8CC7\u91D1\u52A0\u6B0A\u56DE\u5831\u6C92\u6709\u610F\u7FA9",
  irr_no_unique_solution: "\u8CC7\u91D1\u52A0\u6B0A\u56DE\u5831\u6C92\u6709\u552F\u4E00\u89E3",
  large_flows: "\u671F\u5167\u8CC7\u91D1\u9032\u51FA\u4F54\u671F\u521D\u6DE8\u8CC7\u7522\u4E00\u6210\u4EE5\u4E0A\uFF0C\u56DE\u5831\u5C0D\u5165\u5E33\u65E5\u671F\u654F\u611F",
  not_annualized: "\u53EA\u5217\u671F\u9593\u56DE\u5831\uFF0C\u4E0D\u4F5C\u5E74\u5316",
  ...phase2ReasonLabels,
  ...phase3ReasonLabels,
  ...phase4ReasonLabels
};
const methodLabels = {
  time_weighted: "\u6642\u9593\u52A0\u6B0A",
  time_weighted_daily: "\u6642\u9593\u52A0\u6B0A\uFF08\u65E5\u8FD1\u4F3C\uFF09",
  modified_dietz: "\u4FEE\u6B63\u8FEA\u8328\u4F30\u7B97",
  money_weighted: "\u8CC7\u91D1\u52A0\u6B0A"
};
const flowStatusLabels = {
  verified: "\u6D41\u6C34\u5DF2\u6838\u5BE6",
  needs_review: "\u6D41\u6C34\u5F85\u6838\u5C0D",
  stale: "\u78BA\u8A8D\u5F8C\u6709\u6539\u52D5\uFF0C\u9808\u91CD\u65B0\u6838\u5C0D",
  unverified: "\u6D41\u6C34\u672A\u6838\u5BE6"
};
const describeReason = (code) => reasonLabels[code] ?? code;
const describeReasons = (codes) => [...new Set(codes)].map(describeReason).join("\uFF1B");
const accountLabels = { Futu: "Futu", IB: "IB", Crypto: "\u52A0\u5BC6\u8CA8\u5E63", Other: "\u5176\u4ED6", unknown: "\u5E33\u6236\u4E0D\u8A73" };
const accountLabel = (source) => source.split("\u3001").map((entry) => accountLabels[entry] ?? entry).join("\u3001");
const placesFor = (currency) => currency === "JPY" ? 0 : 2;
function formatAmount(value, currency, options = {}) {
  const parsed = parseDecimal(value);
  return parsed === null ? NOT_AVAILABLE : `${currency} ${toFixedText(parsed, placesFor(currency), options)}`;
}
function formatRatio(value, options = { sign: true }) {
  const parsed = parseDecimal(value);
  return parsed === null ? NOT_AVAILABLE : `${toFixedText(multiply(parsed, decimal(100)), 2, options)}%`;
}
function presentHKD(valueHKD, currency, rates, options = {}) {
  const parsed = parseDecimal(valueHKD);
  if (parsed === null) return NOT_AVAILABLE;
  const converted = convertStrict(parsed, "HKD", currency, normalizeFxRates(rates));
  return converted.ok ? `${currency} ${toFixedText(converted.value, placesFor(currency), options)}` : NOT_CONVERTIBLE;
}
function roundingNote(total, parts, currency, rates) {
  const places = placesFor(currency);
  const shown = [total, ...parts.map(([value]) => value)].map((value) => {
    const parsed = parseDecimal(value);
    const converted = parsed === null ? null : convertStrict(parsed, "HKD", currency, normalizeFxRates(rates));
    return converted?.ok ? roundTo(converted.value, places) : null;
  });
  if (shown.some((value) => value === null)) return "";
  const difference = shown[0] - sum(parts.map(([, sign], index) => sign === 1 ? shown[index + 1] : -shown[index + 1]));
  return difference === 0n ? "" : `\u56DB\u6368\u4E94\u5165\u5C3E\u5DEE ${currency} ${toFixedText(difference, places, { sign: true })}`;
}
function presentHolding(holding, currency, rates) {
  return holding.currency === currency ? formatAmount(holding.valueLocal, currency) : holding.valueHKD === null ? NOT_CONVERTIBLE : presentHKD(holding.valueHKD, currency, rates);
}
function formatHongKongTime(value) {
  return value ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : "\u6B77\u53F2\u672A\u4FDD\u5B58";
}
function describeOffset(minutes) {
  if (minutes === null) return "\u672A\u80FD\u8A08\u7B97\u504F\u5DEE";
  if (minutes === 0) return "\u8207\u6708\u4EFD\u754C\u7DDA\u4E00\u81F4";
  const magnitude = Math.abs(minutes);
  const days = Math.floor(magnitude / 1440);
  const hours = Math.floor(magnitude % 1440 / 60);
  const rest = magnitude % 60;
  const text = [days ? `${days} \u65E5` : "", hours ? `${hours} \u5C0F\u6642` : "", rest ? `${rest} \u5206\u9418` : ""].filter(Boolean).join(" ");
  return `${minutes > 0 ? "\u9072" : "\u65E9"} ${text}`;
}
function returnLine(key, label, entry) {
  if (entry.value === null) return { key, label, value: "\u4E0D\u63D0\u4F9B", note: describeReasons(entry.reasons) || void 0 };
  const span = entry.startAt && entry.endAt ? `${formatHongKongTime(entry.startAt)} \u81F3 ${formatHongKongTime(entry.endAt)}` : "";
  return {
    key,
    label,
    value: formatRatio(entry.value),
    note: [entry.method ? methodLabels[entry.method] : "", span, describeReasons(entry.notes)].filter(Boolean).join("\uFF5C") || void 0
  };
}
function toolsFor(facts, currency) {
  const rates = facts.balances.closing?.fxRates ?? facts.balances.opening?.fxRates ?? { HKD: "1" };
  return {
    money: (value, sign = false) => presentHKD(value, currency, rates, { sign }),
    ratio: (value) => formatRatio(value),
    reasons: describeReasons,
    account: accountLabel,
    join: (...notes) => notes.filter(Boolean).join("\uFF5C") || void 0,
    residual: (total, parts) => roundingNote(total, parts, currency, rates)
  };
}
const buildAssetSections = (facts, currency) => buildAssetLines(facts, toolsFor(facts, currency));
const buildTrackingSections = (facts, currency) => [...buildDecisionSections(facts, toolsFor(facts, currency)), ...buildRiskDetailSections(facts, toolsFor(facts, currency)), ...buildPhase4Details(facts, toolsFor(facts, currency))];
function buildReportSections(facts, currency) {
  const { opening, closing } = facts.balances;
  const { performance, flows, period } = facts;
  const rates = closing?.fxRates ?? opening?.fxRates ?? { HKD: "1" };
  const money = (value, sign = false) => presentHKD(value, currency, rates, { sign });
  const transit = toText((parseDecimal(flows.closingTransitHKD) ?? 0n) - (parseDecimal(flows.openingTransitHKD) ?? 0n));
  const residual = (total, parts) => roundingNote(total, parts, currency, rates);
  const join = (...notes) => notes.filter(Boolean).join("\uFF5C") || void 0;
  const verified = flows.status === "verified";
  const endpointLine = (key, label, balance) => balance ? { key, label, value: formatHongKongTime(balance.valuationAt), note: `\u5FEB\u7167 ${balance.snapshotDate}\uFF5C${describeOffset(balance.offsetMinutes)}` } : { key, label, value: "\u7F3A\u5C11\u5FEB\u7167" };
  const sections = [
    { key: "period", title: "\u5831\u544A\u671F\u9593\u53CA\u4F30\u503C\u6642\u9593", lines: [
      { key: "month", label: "\u5831\u544A\u6708\u4EFD", value: period.label, note: `${period.startDate} \u96F6\u6642\u81F3 ${period.nextStartDate} \u96F6\u6642\u524D\uFF08\u9999\u6E2F\u6642\u9593\uFF09` },
      endpointLine("openingTime", "\u671F\u521D\u5BE6\u969B\u4F30\u503C\u6642\u9593", opening),
      endpointLine("closingTime", "\u671F\u672B\u5BE6\u969B\u4F30\u503C\u6642\u9593", closing)
    ] },
    { key: "balances", title: "\u8CC7\u7522\u3001\u8CA0\u50B5\u53CA\u6DE8\u8CC7\u7522", lines: [
      { key: "positiveAssets", label: "\u671F\u672B\u6B63\u503C\u8CC7\u7522", value: money(closing?.positiveAssetsHKD) },
      {
        key: "liabilities",
        label: "\u671F\u672B\u8CA0\u50B5",
        value: money(closing?.liabilitiesHKD),
        note: closing?.complete ? join(
          `\u501F\u8CB8 ${money(closing.borrowingHKD)}\uFF5C\u8CA0\u73FE\u91D1 ${money(closing.negativeCashHKD)}\uFF5C\u5176\u4ED6\u8CA0\u503C ${money(closing.otherNegativeHKD)}`,
          residual(closing.liabilitiesHKD, [[closing.borrowingHKD, 1], [closing.negativeCashHKD, 1], [closing.otherNegativeHKD, 1]])
        ) : void 0
      },
      { key: "openingNet", label: "\u671F\u521D\u6DE8\u8CC7\u7522", value: money(opening?.netAssetsHKD) },
      {
        key: "closingNet",
        label: "\u671F\u672B\u6DE8\u8CC7\u7522",
        value: money(closing?.netAssetsHKD),
        note: join(closing?.complete ? "\u6B63\u503C\u8CC7\u7522\u6E1B\u8CA0\u50B5" : "", residual(closing?.netAssetsHKD, [[closing?.positiveAssetsHKD, 1], [closing?.liabilitiesHKD, -1]]))
      },
      {
        key: "assetChange",
        label: "\u6DE8\u8CC7\u7522\u8B8A\u5316",
        value: money(performance.assetChangeHKD, true),
        note: join(
          performance.assetChangeRatio === null ? describeReasons(performance.assetChangeReasons) : `${formatRatio(performance.assetChangeRatio)}\uFF0C\u5305\u542B\u51FA\u5165\u91D1\uFF0C\u4E26\u975E\u6295\u8CC7\u56DE\u5831`,
          residual(performance.assetChangeHKD, [[closing?.netAssetsHKD, 1], [opening?.netAssetsHKD, -1]])
        )
      }
    ] },
    { key: "flows", title: "\u8CC7\u91D1\u6D41\u6C34\u6838\u5C0D", lines: [
      {
        key: "flowStatus",
        label: "\u6838\u5C0D\u72C0\u614B",
        value: flowStatusLabels[flows.status],
        note: `\u5DF2\u78BA\u8A8D ${flows.confirmedAccounts.length}\uFF0F${flows.requiredAccounts.length} \u500B\u5E33\u6236`
      },
      { key: "calendarFlow", label: "\u672C\u6708\u5916\u90E8\u6DE8\u5165\u91D1", value: money(flows.calendarNetExternalHKD, true), note: verified ? "\u5DF2\u6838\u5BE6" : "\u53EA\u53CD\u6620\u5E33\u9762\u7D00\u9304\uFF0C\u5C1A\u672A\u6838\u5BE6" },
      { key: "snapshotFlow", label: "\u5FEB\u7167\u6240\u8A18\u6DE8\u5165\u91D1", value: money(flows.snapshotRecordedHKD, true) },
      { key: "flowDifference", label: "\u5169\u8005\u5DEE\u7570", value: money(flows.differenceHKD, true), note: flows.differenceReason ?? void 0 },
      { key: "transferFee", label: "\u5167\u90E8\u8F49\u5E33", value: `${flows.internalTransferCount} \u7D44\u5DF2\u914D\u5C0D`, note: `\u624B\u7E8C\u8CBB ${money(flows.internalTransferFeesHKD)}\uFF0C\u8A08\u5165\u6295\u8CC7\u6210\u672C` }
    ] },
    { key: "performance", title: "\u6295\u8CC7\u640D\u76CA\u53CA\u56DE\u5831\uFF08\u4EE5\u6E2F\u5143\u8A08\u7B97\uFF09", lines: [
      {
        key: "investmentResult",
        label: "\u6295\u8CC7\u640D\u76CA",
        value: performance.investmentResultHKD === null ? "\u4E0D\u63D0\u4F9B" : money(performance.investmentResultHKD, true),
        note: performance.investmentResultHKD === null ? describeReasons(performance.investmentResultReasons) : join(
          `\u6DE8\u8CC7\u7522\u8B8A\u5316\u6E1B\u53BB\u5169\u6B21\u4F30\u503C\u4E4B\u9593\u7684\u5916\u90E8\u6DE8\u5165\u91D1 ${money(flows.windowNetExternalHKD, true)}`,
          transit === "0" ? "" : `\u4E26\u8ABF\u6574\u8F49\u5E33\u9014\u4E2D\u8CC7\u91D1 ${money(transit, true)}`,
          residual(performance.investmentResultHKD, [[performance.assetChangeHKD, 1], [flows.windowNetExternalHKD, -1], [transit, 1]])
        )
      },
      returnLine("snapshotPeriod", "\u5FEB\u7167\u671F\u9593\u56DE\u5831", performance.snapshotPeriod),
      returnLine("estimatedMonth", "\u81EA\u7136\u6708\u4F30\u7B97\u56DE\u5831", performance.estimatedMonth),
      returnLine("formalMonth", "\u6B63\u5F0F\u81EA\u7136\u6708\u56DE\u5831", performance.formalMonth),
      returnLine("moneyWeighted", "\u500B\u4EBA\u8CC7\u91D1\u52A0\u6B0A\u56DE\u5831", performance.moneyWeighted)
    ] }
  ];
  sections.push(...buildPhase2Sections(facts, toolsFor(facts, currency)), ...buildPhase3Sections(facts, toolsFor(facts, currency)), ...buildPhase4Sections(facts, toolsFor(facts, currency)));
  if (performance.scenario) {
    sections.push({ key: "scenario", title: "\u60C5\u5883\u4F30\u7B97\uFF08\u4E26\u975E\u6B63\u5F0F\u7D50\u679C\uFF09", lines: [
      { key: "scenarioAssumption", label: "\u5047\u8A2D", value: performance.scenario.assumption },
      {
        key: "scenarioResult",
        label: "\u5047\u8A2D\u6210\u7ACB\u6642\u7684\u640D\u76CA",
        value: money(performance.scenario.investmentResultHKD, true),
        note: performance.scenario.estimatedReturn === null ? void 0 : `\u5047\u8A2D\u6210\u7ACB\u6642\u7684\u4F30\u7B97\u56DE\u5831 ${formatRatio(performance.scenario.estimatedReturn)}`
      }
    ] });
  }
  return sections;
}
function buildLimitations(facts) {
  return facts.quality.issues.filter((entry) => entry.severity !== "info" || entry.area === "period").map((entry) => [entry.message, entry.accountSource ? `\u5E33\u6236\uFF1A${accountLabel(entry.accountSource)}` : "", entry.amountHKD ? `\u6D89\u53CA ${formatAmount(entry.amountHKD, "HKD", { sign: true })}` : ""].filter(Boolean).join("\uFF5C"));
}
function buildCopyTextV2(facts, body, currency) {
  const rates = facts.balances.closing?.fxRates ?? {};
  const rate = currency === "HKD" ? "" : rates[currency] ? `\uFF08\u671F\u672B\u5FEB\u7167\u532F\u7387\uFF1A1 ${currency} = ${rates[currency]} HKD\uFF09` : "\uFF08\u671F\u672B\u5FEB\u7167\u6C92\u6709\u4FDD\u5B58\u532F\u7387\uFF0C\u672A\u80FD\u63DB\u7B97\uFF09";
  const limitations = buildLimitations(facts);
  return [
    `${facts.period.label}\u6295\u8CC7\u6708\u5831${facts.revision ? `\uFF08\u7B2C ${facts.revision} \u7248\uFF09` : ""}`,
    `\u751F\u6210\u6642\u9593\uFF1A${facts.generatedAt}`,
    `\u986F\u793A\u5E63\u5225\uFF1A${currency}${rate}`,
    ...[...buildReportSections(facts, currency), ...buildAssetSections(facts, currency), ...buildTrackingSections(facts, currency)].flatMap((section) => [
      "",
      `\u3010${section.title}\u3011`,
      ...section.lines.map((line) => `${line.label}\uFF1A${line.value}${line.note ? `\uFF08${line.note}\uFF09` : ""}${line.href ? ` ${line.href}` : ""}`)
    ]),
    ...limitations.length ? ["", "\u3010\u8CC7\u6599\u9650\u5236\u3011", ...limitations.map((line) => `- ${line}`)] : [],
    ...body.trim() ? ["", body.trim()] : []
  ].join("\n");
}
function buildLegacyCopyText(params) {
  return [
    params.title,
    `\u751F\u6210\u6642\u9593\uFF1A${params.generatedAt || "\u6B77\u53F2\u672A\u4FDD\u5B58"}`,
    `\u6BD4\u8F03\u671F\u9593\uFF1A${params.startDate && params.endDate ? `${params.startDate} \u81F3 ${params.endDate} \u5FEB\u7167` : "\u6B77\u53F2\u672A\u4FDD\u5B58"}`,
    "\u91D1\u984D\u53E3\u5F91\uFF1A\u6309\u751F\u6210\u7576\u6642\u7684\u6B63\u6587\u53CA\u5E63\u5225\uFF0C\u672A\u4F5C\u63DB\u7B97",
    `\u8CC7\u6599\u9650\u5236\uFF1A${params.warnings?.length ? params.warnings.join("\uFF1B") : "\u820A\u7248\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u8CC7\u91D1\u6D41\u6C34\u6838\u5C0D\u72C0\u614B\uFF0C\u7576\u4E2D\u7684\u6295\u8CC7\u8868\u73FE\u4E0D\u53EF\u8996\u70BA\u5DF2\u6838\u5BE6"}`,
    "",
    params.body.trim()
  ].join("\n");
}
export {
  NOT_AVAILABLE,
  NOT_CONVERTIBLE,
  accountLabel,
  buildAssetSections,
  buildCopyTextV2,
  buildLegacyCopyText,
  buildLimitations,
  buildReportSections,
  buildTrackingSections,
  describeOffset,
  describeReason,
  describeReasons,
  flowStatusLabels,
  formatAmount,
  formatHongKongTime,
  formatRatio,
  presentHKD,
  presentHolding,
  toolsFor
};
