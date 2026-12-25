import { assetLabel } from "./presentPhase2.js";
import { decimal, multiply, parseDecimal, roundTo, toFixedText, toText } from "./decimal.js";
import { parseInstant, toHongKongIso } from "./period.js";
const phase4ReasonLabels = {
  macro_no_source: "\u6C92\u6709\u555F\u7528\u6216\u53EF\u7528\u7684\u4F86\u6E90",
  macro_empty: "\u4F86\u6E90\u6C92\u6709\u622A\u6B62\u524D\u5DF2\u516C\u4F48\u7684\u8CC7\u6599",
  macro_quota: "\u4F86\u6E90\u5DF2\u9054\u914D\u984D\u4E0A\u9650",
  macro_temporary: "\u4F86\u6E90\u66AB\u6642\u5931\u6557\uFF0C\u91CD\u8A66\u5F8C\u4ECD\u672A\u53D6\u5F97",
  macro_failed: "\u4F86\u6E90\u672A\u80FD\u63D0\u4F9B\u8CC7\u6599",
  macro_budget: "\u8D85\u51FA\u6642\u9593\u9810\u7B97",
  invalid: "\u5167\u5BB9\u6216\u4F86\u6E90\u9023\u7D50\u7121\u6548",
  publication_unknown: "\u6C92\u6709\u767C\u4F48\u6642\u9593",
  publication_uncertain: "\u53EA\u6709\u767C\u4F48\u65E5\u671F\uFF0C\u672A\u80FD\u8B49\u660E\u5728\u622A\u6B62\u524D\u5DF2\u516C\u4F48",
  before_month: "\u5728\u5831\u544A\u6708\u4EFD\u4E4B\u524D\u5DF2\u516C\u4F48",
  published_after_retrieval: "\u6240\u5217\u767C\u4F48\u6642\u9593\u665A\u65BC\u64F7\u53D6\u6642\u9593",
  research_crypto_basis: "\u6578\u78BC\u8CC7\u7522\u4E0D\u53EF\u5957\u7528\u76C8\u5229\u500D\u6578\uFF0C\u9808\u4EE5\u4F9B\u61C9\u3001\u9700\u6C42\u53CA\u4F7F\u7528\u91CF\u5206\u6790",
  research_equity_basis: "\u7DB2\u7D61\u50F9\u503C\u53EA\u9069\u7528\u65BC\u6578\u78BC\u8CC7\u7522",
  research_crypto_metrics: "\u6B20\u7F3A\u4F9B\u61C9\u3001\u9700\u6C42\u53CA\u4F7F\u7528\u91CF\u6307\u6A19",
  research_loss_making: "\u4F30\u503C\u57FA\u790E\u70BA\u96F6\u6216\u8CA0\u6578\uFF0C\u9808\u6539\u7528\u5176\u4ED6\u6307\u6A19\u4E26\u8AAA\u660E\u7406\u7531",
  research_basis_reason: "\u6C92\u6709\u8AAA\u660E\u9078\u7528\u8A72\u4F30\u503C\u6307\u6A19\u7684\u7406\u7531",
  research_metrics_missing: "\u6B20\u7F3A\u6838\u5FC3\u71DF\u904B\u6307\u6A19",
  research_catalyst_missing: "\u6B20\u7F3A\u50AC\u5316\u56E0\u7D20",
  research_counter_missing: "\u6B20\u7F3A\u53CD\u8B49",
  research_scenario_missing: "\u4E09\u500B\u60C5\u5883\u7684\u5047\u8A2D\u4E0D\u5B8C\u6574\u6216\u7121\u6548",
  research_scenario_order: "\u60B2\u89C0\u3001\u57FA\u6E96\u53CA\u6A02\u89C0\u60C5\u5883\u7684\u6B21\u5E8F\u77DB\u76FE",
  research_not_held: "\u671F\u672B\u6C92\u6709\u6301\u6709",
  research_not_published: "\u622A\u6B62\u524D\u672A\u80FD\u8B49\u660E\u8CA1\u5831\u5DF2\u516C\u4F48",
  research_report_stale: "\u6700\u65B0\u8CA1\u5831\u5DF2\u8D85\u904E\u5341\u4E94\u500B\u6708",
  research_price_missing: "\u671F\u672B\u50F9\u683C\u6216\u4F30\u503C\u4E0D\u5B8C\u6574",
  research_limit: "\u5DF2\u8D85\u51FA\u6BCF\u985E\u4E09\u9805\u7684\u4E0A\u9650",
  invalid_structure: "\u7D50\u69CB\u4E0D\u7B26",
  unknown_fact: "\u5F15\u7528\u4E0D\u5B58\u5728\u7684\u4E8B\u5BE6\u7DE8\u865F",
  fact_not_listed: "\u4E8B\u5BE6\u7DE8\u865F\u6C92\u6709\u5217\u660E",
  unknown_evidence: "\u5F15\u7528\u4E0D\u5B58\u5728\u7684\u8B49\u64DA",
  evidence_after_cutoff: "\u5F15\u7528\u622A\u6B62\u5F8C\u624D\u516C\u4F48\u7684\u8CC7\u6599",
  evidence_not_listed: "\u8B49\u64DA\u7DE8\u865F\u6C92\u6709\u5217\u660E",
  unapproved_number: "\u81EA\u884C\u586B\u5BEB\u6578\u5B57",
  unverified_result: "\u640D\u76CA\u672A\u6838\u5BE6\u537B\u4F5C\u76C8\u8667\u5224\u65B7",
  unavailable_benchmark: "\u6C92\u6709\u57FA\u6E96\u5DEE\u8DDD\u537B\u4F5C\u6BD4\u8F03",
  contradicts_fact: "\u8AAA\u6CD5\u8207\u7CFB\u7D71\u6578\u5B57\u76F8\u53CD",
  contradicts_status: "\u8AAA\u6CD5\u8207\u7CFB\u7D71\u72C0\u614B\u77DB\u76FE",
  threshold_rewritten: "\u6539\u5BEB\u5DF2\u6838\u51C6\u9580\u6ABB",
  trading_instruction: "\u542B\u6709\u4EA4\u6613\u6307\u4EE4",
  macro_without_evidence: "\u6C92\u6709\u8B49\u64DA\u7684\u5E02\u5834\u6B78\u56E0",
  observation_without_support: "\u89C0\u5BDF\u6C92\u6709\u4E8B\u5BE6\u6216\u8B49\u64DA\u652F\u6301",
  fact_purpose_mismatch: "\u6578\u503C\u7528\u9014\u8207\u6558\u8FF0\u4E0D\u7B26",
  evidence_mismatch: "\u8B49\u64DA\u5167\u5BB9\u8207\u7D50\u8AD6\u4E0D\u7B26",
  level_without_threshold: "\u6C92\u6709\u5DF2\u89F8\u767C\u7684\u8B66\u6212\u7DDA\u537B\u5224\u5B9A\u504F\u9AD8",
  claim_not_verifiable: "\u8AAA\u6CD5\u4E0D\u5728\u53EF\u6838\u5BE6\u7684\u7BC4\u570D",
  model_timeout: "\u6A21\u578B\u56DE\u61C9\u903E\u6642",
  model_failed: "\u6A21\u578B\u672A\u80FD\u5B8C\u6210\u56DE\u61C9",
  model_quota: "\u6A21\u578B\u984D\u5EA6\u4E0D\u8DB3\u6216\u5DF2\u9054\u4F7F\u7528\u4E0A\u9650",
  model_busy: "\u6A21\u578B\u670D\u52D9\u7E41\u5FD9\u6216\u66AB\u6642\u4E2D\u65B7",
  model_auth: "\u6A21\u578B\u5B58\u53D6\u6191\u8B49\u7121\u6548\u6216\u6C92\u6709\u6B0A\u9650",
  model_request_rejected: "\u6A21\u578B\u4E0D\u63A5\u53D7\u9019\u6B21\u8ACB\u6C42",
  model_refused: "\u6A21\u578B\u62D2\u7D55\u56DE\u7B54",
  model_empty: "\u6A21\u578B\u6C92\u6709\u56DE\u50B3\u5167\u5BB9",
  model_incomplete: "\u6A21\u578B\u56DE\u61C9\u672A\u5B8C\u6210",
  model_unreachable: "\u672A\u80FD\u9023\u63A5\u6A21\u578B\u670D\u52D9",
  model_not_configured: "\u672A\u8A2D\u5B9A\u6A21\u578B\u670D\u52D9",
  model_disabled: "\u6C92\u6709\u555F\u7528\u6A21\u578B\u6B63\u6587\uFF0C\u53EA\u63D0\u4F9B\u7CFB\u7D71\u8A08\u7B97\u7D50\u679C"
};
const reason = (code) => phase4ReasonLabels[code] ?? code;
const scopeLabels = { rates_growth: "\u5229\u7387\u3001\u901A\u8139\u53CA\u589E\u9577", fx_flows: "\u7F8E\u5143\u8207\u8CC7\u91D1\u6D41", ai: "\u4EBA\u5DE5\u667A\u80FD\u7522\u696D", crypto: "\u52A0\u5BC6\u5E02\u5834" };
const outcomeLabels = { ok: "\u5DF2\u53D6\u5F97", empty: "\u6C92\u6709\u5408\u7528\u8CC7\u6599", temporary: "\u66AB\u6642\u5931\u6557", quota: "\u5DF2\u9054\u914D\u984D\u4E0A\u9650", failed: "\u5931\u6557", budget: "\u8D85\u51FA\u6642\u9593\u9810\u7B97" };
const actionStatusLabels = { pending: "\u5F85\u89F8\u767C", triggered: "\u5DF2\u89F8\u767C", handled: "\u5DF2\u8655\u7406", expired: "\u5DF2\u5931\u6548", insufficient: "\u8CC7\u6599\u4E0D\u8DB3" };
const basisLabels = {
  stated_time: "",
  stated_date: "\u4F86\u6E90\u53EA\u5217\u65E5\u671F",
  release_schedule: "\u6309\u5B98\u65B9\u767C\u4F48\u6642\u9593\u8868\u4FDD\u5B88\u63A8\u7B97",
  vintage_date: "\u6309\u5B98\u65B9\u6B77\u53F2\u7248\u672C\u67E5\u8B49",
  internal_record: "\u7CFB\u7D71\u5167\u5DF2\u4FDD\u5B58\u7684\u7D00\u9304"
};
const researchBasisLabels = { earnings: "\u6BCF\u80A1\u76C8\u5229\u500D\u6578", cash_flow: "\u6BCF\u80A1\u81EA\u7531\u73FE\u91D1\u6D41\u500D\u6578", revenue: "\u6BCF\u80A1\u6536\u5165\u500D\u6578", network_value: "\u7DB2\u7D61\u50F9\u503C\u9664\u4EE5\u4F9B\u61C9\u91CF" };
const scenarioLabels = { bear: "\u60B2\u89C0", base: "\u57FA\u6E96", bull: "\u6A02\u89C0" };
const labelNames = { valuation_gap: "\u4F30\u503C\u843D\u5DEE\u5019\u9078", largest_catalyst: "\u6700\u5927\u50AC\u5316\u56E0\u7D20", largest_permanent_loss: "\u6700\u5927\u6C38\u4E45\u640D\u5931\u98A8\u96AA" };
const time = (value) => {
  const at = parseInstant(value);
  return at === null ? value : toHongKongIso(at).slice(0, 16).replace("T", " ");
};
const percent = (value, sign = false) => {
  const parsed = parseDecimal(value);
  return parsed === null ? "\u4E0D\u8A73" : `${toFixedText(multiply(parsed, decimal(100)), 2, { sign })}%`;
};
const amount = (value, unit) => value === null ? "\u6C92\u6709\u6578\u503C" : `${value}${unit ? unit === "%" ? "%" : ` ${unit}` : ""}`;
const price = (value, currency) => {
  const parsed = decimal(value);
  return `${currency} ${toFixedText(parsed, 2) === "0.00" && parsed !== 0n ? toText(roundTo(parsed, 8)) : toFixedText(parsed, 2)}`;
};
const named = (names) => names.length ? `\u5C0D\u61C9\u6301\u5009\uFF1A${names.slice(0, 6).join("\u3001")}${names.length > 6 ? `\u7B49 ${names.length} \u9805` : ""}` : "\u6C92\u6709\u76F8\u61C9\u6301\u5009";
function evidenceLine(entry, tools) {
  return {
    key: entry.id,
    label: `${entry.title}${entry.period && !entry.title.includes(entry.period) ? `\uFF08${entry.period}\uFF09` : ""}`,
    value: entry.value === null ? "\u5DF2\u516C\u4F48" : amount(entry.value, entry.unit),
    ...entry.sourceUrl ? { href: entry.sourceUrl } : {},
    note: tools.join(
      `\u8B49\u64DA ${entry.id}`,
      entry.previous === null ? "" : `\u524D\u503C ${amount(entry.previous, entry.unit)}`,
      `\u767C\u4F48 ${time(entry.publishedAt)}${basisLabels[entry.publicationBasis] ? `\uFF08${basisLabels[entry.publicationBasis]}\uFF09` : ""}`,
      `\u4F86\u6E90\uFF1A${entry.sourceName}`,
      `\u64F7\u53D6 ${time(entry.retrievedAt)}`,
      entry.scope === "company" ? "" : named(entry.holdings)
    )
  };
}
function actionText(entry) {
  if (entry.currentText !== void 0) return entry.currentText;
  const split = entry.text.indexOf("\uFF1A");
  return entry.kind === "rule" && entry.threshold && split > 0 ? `${entry.text.slice(0, split)}\uFF1A${entry.threshold.text}` : entry.text;
}
function actionLine(entry, index, tools) {
  const change = entry.thresholdChange;
  return {
    key: entry.id,
    value: actionStatusLabels[entry.status],
    // 使用者自行輸入的文字只在明細顯示，不送往模型。
    label: entry.kind === "user" ? `\u4F7F\u7528\u8005\u8DDF\u9032\u9805\u76EE ${index + 1}` : actionText(entry),
    note: tools.join(
      entry.observed === null ? "" : `\u89C0\u5BDF\u503C ${entry.observed}`,
      entry.threshold ? `\u9580\u6ABB ${entry.threshold.text}\uFF0C\u7B2C ${entry.threshold.version} \u7248\uFF0C${entry.threshold.effectiveFrom} \u8D77\u751F\u6548` : "\u6C92\u6709\u5DF2\u6838\u51C6\u9580\u6ABB",
      change ? `\u5DF2\u6279\u51C6\u8B8A\u66F4\uFF1A\u7531\u7B2C ${change.from.version} \u7248 ${change.from.text} \u6539\u70BA\u7B2C ${change.to.version} \u7248 ${change.to.text}` : "",
      entry.dueDate ? `\u671F\u9650 ${entry.dueDate}` : "",
      ["handled", "expired"].includes(entry.status) || entry.kind === "rule" && entry.status === "pending" ? "" : `\u9023\u7E8C ${entry.months} \u500B\u6708\u672A\u89E3\u6C7A\uFF0C\u59CB\u65BC ${entry.firstMonth}`,
      entry.blocker ? `\u963B\u7919\uFF1A${entry.blocker}` : "",
      entry.outcome ? `\u7D50\u679C\uFF1A${entry.outcome}` : "",
      entry.confirmation && entry.confirmation.status !== entry.status ? `\u4F7F\u7528\u8005\u5DF2\u8A3B\u660E${actionStatusLabels[entry.confirmation.status]}\uFF0C\u7CFB\u7D71\u72C0\u614B\u4ECD\u6309\u89C0\u5BDF\u503C\u5224\u5B9A` : "",
      entry.evidence.length ? `\u8B49\u64DA ${entry.evidence.join("\u3001")}` : ""
    )
  };
}
function researchLines(entry, tools) {
  const { record } = entry;
  return [
    {
      key: entry.ticker,
      label: assetLabel(entry),
      value: entry.labels.length ? entry.labels.map((label) => labelNames[label]).join("\u3001") : entry.view === "opportunity" ? "\u503C\u5F97\u6DF1\u5165\u7814\u7A76" : "\u6295\u8CC7\u5047\u8A2D\u8F49\u5F31",
      note: tools.join(
        `\u671F\u672B\u50F9\u683C ${price(entry.price, entry.currency)}`,
        `\u6301\u5009 ${tools.money(entry.valueHKD)}`,
        `${record.basis === "network_value" ? "\u6700\u65B0\u8CC7\u6599" : "\u6700\u65B0\u8CA1\u5831"} ${record.report.period}\uFF0C${time(record.report.publishedAt)} \u516C\u4F48\uFF0C\u8B49\u64DA ${entry.evidenceId}`,
        `\u6838\u5FC3\u6307\u6A19 ${record.metrics.map((metric) => `${metric.name} ${amount(metric.value, metric.unit)}${metric.previous === null ? "" : `\uFF08\u524D\u503C ${amount(metric.previous, metric.unit)}\uFF09`}`).join("\u3001")}`,
        `\u4F30\u503C\u65B9\u6CD5\uFF1A${researchBasisLabels[record.basis]}`,
        entry.perUnit === null ? "" : `\u6BCF\u80A1\u57FA\u790E ${price(entry.perUnit, entry.currency)}`
      )
    },
    ...entry.scenarios.map((scenario) => {
      const assumption = record.scenarios[scenario.name];
      return {
        key: `${entry.ticker}-${scenario.name}`,
        label: `${entry.ticker} ${scenarioLabels[scenario.name]}\u60C5\u5883\uFF08${record.years} \u5E74\u5F8C\uFF09`,
        value: `${price(scenario.valuePerUnit, entry.currency)}`,
        note: tools.join(`\u8F03\u671F\u672B\u50F9\u683C ${percent(scenario.difference, true)}`, `\u6309\u6301\u5009\u8A08 ${tools.money(scenario.impactHKD, true)}`, record.basis === "network_value" ? `\u5047\u8A2D\u7DB2\u7D61\u50F9\u503C ${grouped(assumption.networkValue)}\u3001\u4F9B\u61C9\u91CF ${grouped(assumption.supply)}` : `\u5047\u8A2D\u6BCF\u5E74\u589E\u9577 ${percent(assumption.growth, true)}\u3001\u500D\u6578 ${assumption.multiple}\u3001\u80A1\u6578\u6BCF\u5E74\u8B8A\u52D5 ${percent(assumption.dilution, true)}`, "\u53EA\u5C6C\u4F7F\u7528\u8005\u5047\u8A2D\uFF0C\u4E26\u975E\u9810\u6E2C")
      };
    })
  ];
}
const grouped = (value) => (value ?? "").replace(/^-?\d+/, (digits) => digits.replace(/\B(?=(?:\d{3})+$)/g, ","));
function buildPhase4Sections(facts, tools) {
  const { evidence, research, actions } = facts;
  const sections = [];
  if (evidence) {
    const rejected = Object.entries(evidence.rejected);
    sections.push({ key: "macro", title: "\u5B8F\u89C0\u8B49\u64DA\uFF08\u53EA\u9650\u622A\u6B62\u524D\u5DF2\u516C\u4F48\uFF09", lines: [
      { key: "range", label: "\u641C\u5C0B\u7BC4\u570D", value: `${time(evidence.startAt)} \u81F3 ${time(evidence.cutoffAt)} \u524D`, note: "\u6309\u9996\u6B21\u516C\u958B\u6642\u9593\u7BE9\u9078\uFF0C\u4E0D\u6309\u7D71\u8A08\u6240\u5C6C\u671F" },
      ...evidence.scopes.map((entry) => ({ key: `scope-${entry.scope}`, label: scopeLabels[entry.scope], value: entry.status === "available" ? "\u5DF2\u53D6\u5F97" : "\u8CC7\u6599\u7F3A\u5931", note: entry.status === "available" ? void 0 : `${entry.reasons.map(reason).join("\uFF1B")}\uFF1B\u4E0D\u4F5C\u76F8\u95DC\u5E02\u5834\u6B78\u56E0` })),
      ...evidence.items.filter((entry) => entry.scope !== "company").map((entry) => evidenceLine(entry, tools)),
      { key: "attempts", label: "\u4F86\u6E90\u53CA\u91CD\u8A66\u7D00\u9304", value: `\u5171 ${evidence.attempts.length} \u6B21`, note: tools.join(
        evidence.attempts.map((entry) => `${entry.source}\uFF08${entry.role === "primary" ? "\u4E3B\u4F86\u6E90" : "\u5099\u63F4"}\uFF09\u7B2C ${entry.attempt} \u6B21\uFF1A${outcomeLabels[entry.outcome]}`).join("\u3001"),
        rejected.length ? `\u4E0D\u63A1\u7528 ${rejected.map(([code, count]) => `${reason(code)} ${count} \u9805`).join("\u3001")}` : ""
      ) }
    ] });
    const company = evidence.items.filter((entry) => entry.scope === "company");
    if (company.length) sections.push({ key: "company", title: "\u516C\u53F8\u53CA\u8CC7\u7522\u8B49\u64DA", lines: company.map((entry) => evidenceLine(entry, tools)) });
  }
  if (research) {
    const listed = [...research.opportunities, ...research.weakening];
    sections.push({ key: "research", title: "\u6A5F\u6703\u7814\u7A76", lines: listed.length ? listed.flatMap((entry) => researchLines(entry, tools)) : [{ key: "none", label: "\u5408\u8CC7\u683C\u9805\u76EE", value: "\u6C92\u6709", note: "\u8B49\u64DA\u4E0D\u8DB3\u6642\u4E0D\u52C9\u5F37\u5217\u51FA\uFF1B\u9808\u5148\u6709\u7576\u6642\u53EF\u77E5\u7684\u8CA1\u5831\u3001\u4E09\u500B\u60C5\u5883\u3001\u50AC\u5316\u56E0\u7D20\u53CA\u53CD\u8B49" }] });
  }
  if (actions) {
    sections.push({ key: "tracking", title: "\u4E0A\u6708\u8FFD\u8E64\u53CA\u8DDF\u9032\u9805\u76EE", lines: [
      { key: "history", label: "\u4E0A\u6708\u7D00\u9304", value: { available: "\u5DF2\u627F\u63A5", missing: "\u6C92\u6709\u4E0A\u6708\u6708\u5831", not_saved: "\u6B77\u53F2\u672A\u4FDD\u5B58" }[actions.history], note: tools.join(actions.previousReportId ?? "", actions.history === "available" ? "" : "\u4E0D\u4EE5\u76EE\u524D\u6301\u5009\u88DC\u5BEB\u4E0A\u6708\u5EFA\u8B70") },
      ...actions.items.map((entry, index) => actionLine(entry, index, tools))
    ] });
  }
  return sections;
}
function narrativeStatusText(narrative) {
  if (!narrative || narrative.status === "validated" || narrative.status === "plain") return null;
  return `\u6B63\u6587\u66AB\u672A\u751F\u6210\uFF1A${[...new Set(narrative.problems)].map(reason).join("\uFF1B")}\u3002\u5DF2\u6838\u5C0D\u7684\u6578\u5B57\u4E0D\u53D7\u5F71\u97FF\uFF0C\u53EF\u7A0D\u5F8C\u91CD\u65B0\u751F\u6210\u3002`;
}
function buildPhase4Details(facts, tools) {
  const { evidence, research, actions, changes } = facts;
  const section = (key, title, lines) => lines.length ? [{ key, title, lines }] : [];
  const listed = research ? [...research.opportunities, ...research.weakening] : [];
  return [
    ...section("supplements", "\u4E8B\u5F8C\u88DC\u5145\uFF08\u622A\u6B62\u5F8C\u624D\u516C\u4F48\uFF0C\u4E0D\u53EF\u7528\u4F5C\u89E3\u91CB\u7576\u6642\u6C7A\u5B9A\uFF09", (evidence?.supplements ?? []).map((entry) => evidenceLine(entry, tools))),
    ...section("researchNotes", "\u7814\u7A76\u7406\u64DA", listed.flatMap((entry) => [
      { key: `${entry.ticker}-catalyst`, label: `${entry.ticker} \u50AC\u5316\u56E0\u7D20`, value: entry.record.catalysts.join("\uFF1B") },
      {
        key: `${entry.ticker}-counter`,
        label: `${entry.ticker} \u53CD\u8B49`,
        value: entry.record.counterEvidence.join("\uFF1B"),
        note: tools.join(entry.record.basisReason ? `\u9078\u7528${researchBasisLabels[entry.record.basis]}\u7684\u7406\u7531\uFF1A${entry.record.basisReason}` : "", `\u767B\u8A18\u6642\u9593 ${time(entry.record.recordedAt)}`, evidence && parseInstant(entry.record.recordedAt) >= parseInstant(evidence.cutoffAt) ? "\u5047\u8A2D\u5728\u5831\u544A\u6708\u4EFD\u4E4B\u5F8C\u624D\u767B\u8A18" : "")
      }
    ])),
    ...section("researchExcluded", "\u672A\u5217\u5165\u7684\u7814\u7A76\u7D00\u9304", (research?.excluded ?? []).map((entry, index) => ({ key: `${entry.ticker}-${index}`, label: entry.ticker, value: "\u4E0D\u5217\u5165", note: entry.reasons.map(reason).join("\uFF1B") }))),
    ...section("trackingNotes", "\u8DDF\u9032\u9805\u76EE\u7684\u7406\u7531\u53CA\u8A3B\u660E", (actions?.items ?? []).flatMap((entry, index) => {
      const note = tools.join(
        actionText(entry) === entry.text ? "" : `\u9996\u6B21\u5217\u51FA\u6642\u539F\u6587\uFF1A${entry.text}`,
        entry.threshold ? `\u9580\u6ABB\u7406\u7531\uFF1A${entry.threshold.reason}` : "",
        entry.thresholdChange ? `\u8B8A\u66F4\u65E5\u671F ${entry.thresholdChange.to.effectiveFrom}` : "",
        entry.release ? `\u89E3\u9664\u689D\u4EF6\uFF1A${entry.release}` : "",
        entry.confirmation ? `\u4F7F\u7528\u8005\u65BC ${time(entry.confirmation.recordedAt)} \u8A3B\u660E${actionStatusLabels[entry.confirmation.status]}\uFF1A${entry.confirmation.outcome}${entry.confirmation.evidence ? `\uFF08\u8B49\u64DA\uFF1A${entry.confirmation.evidence}\uFF09` : ""}` : ""
      );
      return note || entry.kind === "user" ? [{ key: entry.id, label: entry.kind === "user" ? `\u4F7F\u7528\u8005\u8DDF\u9032\u9805\u76EE ${index + 1}\uFF1A${entry.text}` : actionText(entry), value: actionStatusLabels[entry.status], note }] : [];
    })),
    ...section("changes", changes ? `\u8207\u7B2C ${changes.previousRevision} \u7248\u7684\u5DEE\u7570` : "", !changes ? [] : [
      { key: "reason", label: "\u5EFA\u7ACB\u65B0\u7248\u672C\u7684\u539F\u56E0", value: changes.reasons.join("\uFF1B"), note: `\u4E0A\u4E00\u7248 ${changes.previousId}` },
      ...changes.lines.map((line) => ({ key: line.id, label: line.label, value: line.after, note: `\u4E0A\u4E00\u7248\uFF1A${line.before}` })),
      ...changes.omitted ? [{ key: "omitted", label: "\u5176\u9918\u5DEE\u7570", value: `\u53E6\u6709 ${changes.omitted} \u9805`, note: "\u53EF\u958B\u555F\u4E0A\u4E00\u7248\u9010\u9805\u6838\u5C0D" }] : []
    ])
  ];
}
const trackedForSettings = (facts) => (facts?.actions?.items ?? []).map((entry) => ({
  id: entry.id,
  kind: entry.kind,
  text: actionText(entry),
  status: entry.status,
  ...facts.risk?.rules.some((rule) => rule.conflict && entry.id === `rule:${rule.ruleId}`) ? { conflict: entry.blocker } : {}
}));
export {
  actionStatusLabels,
  actionText,
  buildPhase4Details,
  buildPhase4Sections,
  narrativeStatusText,
  phase4ReasonLabels,
  researchBasisLabels,
  scenarioLabels,
  scopeLabels,
  trackedForSettings
};
