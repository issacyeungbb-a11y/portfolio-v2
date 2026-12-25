import { ONE, parseDecimal, toText } from "./decimal.js";
import { publicationRange } from "./evidence.js";
import { hongKongDate, parseInstant } from "./period.js";
import { SCENARIOS } from "./research.js";
import { chosen, day, entries, instrument, number, optional, record, words } from "./riskSettings.js";
import { SettingsError } from "./settingsError.js";
const RESEARCH_ACTIONS = ["research-add", "research-remove", "action-update", "action-add"];
const MAX_BYTES = 7e5;
const BASES = ["earnings", "cash_flow", "revenue", "network_value"];
const signed = (value, label, minimum) => {
  const parsed = parseDecimal(value);
  if (parsed === null || minimum !== void 0 && parsed <= minimum) throw new SettingsError(`${label}\u7121\u6548\u3002`);
  return toText(parsed);
};
const phrases = (value, label) => {
  if (!Array.isArray(value) || !value.length || value.length > 5) throw new SettingsError(`\u8ACB\u586B\u5BEB\u4E00\u81F3\u4E94\u9805${label}\u3002`);
  return value.map((entry) => words(entry, label, 300));
};
const https = (value) => {
  const text = optional(value, "\u4F86\u6E90\u9023\u7D50", 600);
  if (text === null) return null;
  try {
    const url = new URL(text);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
  }
  throw new SettingsError("\u4F86\u6E90\u9023\u7D50\u9808\u70BA https \u7DB2\u5740\u3002");
};
function parseRecord(value, now) {
  const raw = record(value);
  const base = instrument(raw);
  if (!["stock", "etf", "crypto"].includes(base.assetType)) throw new SettingsError("\u6A5F\u6703\u7814\u7A76\u53EA\u9069\u7528\u65BC\u80A1\u7968\u3001\u57FA\u91D1\u53CA\u6578\u78BC\u8CC7\u7522\u3002");
  const basis = chosen(raw.basis, BASES, "\u4F30\u503C\u65B9\u6CD5");
  const crypto = base.assetType === "crypto";
  if (crypto !== (basis === "network_value")) throw new SettingsError(crypto ? "\u6578\u78BC\u8CC7\u7522\u9808\u7528\u7DB2\u7D61\u50F9\u503C\u53CA\u4F9B\u61C9\u91CF\u5206\u6790\uFF0C\u4E0D\u53EF\u5957\u7528\u76C8\u5229\u500D\u6578\u3002" : "\u7DB2\u7D61\u50F9\u503C\u53EA\u9069\u7528\u65BC\u6578\u78BC\u8CC7\u7522\u3002");
  const report = record(raw.report);
  const publishedAt = words(report.publishedAt, "\u8CA1\u5831\u516C\u4F48\u6642\u9593", 40);
  const range = publicationRange(publishedAt);
  if (!range) throw new SettingsError("\u8CA1\u5831\u516C\u4F48\u6642\u9593\u9808\u70BA\u65E5\u671F\uFF0C\u6216\u9644\u6709\u6642\u5340\u7684\u6642\u9593\u3002");
  if (range.earliest > now) throw new SettingsError("\u8CA1\u5831\u516C\u4F48\u6642\u9593\u4E0D\u53EF\u9072\u65BC\u73FE\u5728\u3002");
  const metrics = entries(raw.metrics, "\u6838\u5FC3\u71DF\u904B\u6307\u6A19", 6).map((entry) => ({
    name: words(entry.name, "\u6307\u6A19\u540D\u7A31", 60),
    value: signed(entry.value, "\u6307\u6A19\u6578\u503C"),
    previous: entry.previous === void 0 || entry.previous === null || entry.previous === "" ? null : signed(entry.previous, "\u6307\u6A19\u524D\u503C"),
    unit: optional(entry.unit, "\u6307\u6A19\u55AE\u4F4D", 20)
  }));
  const minimum = crypto ? 3 : 1;
  if (metrics.length < minimum) throw new SettingsError(crypto ? "\u6578\u78BC\u8CC7\u7522\u9808\u586B\u5BEB\u4F9B\u61C9\u3001\u9700\u6C42\u53CA\u4F7F\u7528\u91CF\u4E09\u9805\u6307\u6A19\u3002" : "\u8ACB\u586B\u5BEB\u81F3\u5C11\u4E00\u9805\u6838\u5FC3\u71DF\u904B\u6307\u6A19\u3002");
  const basisReason = optional(raw.basisReason, "\u9078\u7528\u4F30\u503C\u65B9\u6CD5\u7684\u7406\u7531", 500);
  if ((basis === "revenue" || crypto) && !basisReason) throw new SettingsError("\u8ACB\u8AAA\u660E\u9078\u7528\u6B64\u4F30\u503C\u6307\u6A19\u7684\u7406\u7531\u3002");
  const scenarios = record(raw.scenarios);
  const parseScenario = (name) => {
    const entry = record(scenarios[name]);
    return crypto ? { growth: null, multiple: null, dilution: null, networkValue: number(entry.networkValue, "\u7DB2\u7D61\u50F9\u503C", true), supply: number(entry.supply, "\u4F9B\u61C9\u91CF") } : { growth: signed(entry.growth, "\u6BCF\u5E74\u589E\u9577\u7387", -ONE), multiple: number(entry.multiple, "\u500D\u6578", true), dilution: signed(entry.dilution, "\u80A1\u6578\u6BCF\u5E74\u8B8A\u52D5", -ONE), networkValue: null, supply: null };
  };
  const years = Number(raw.years);
  if (![3, 4, 5].includes(years)) throw new SettingsError("\u60C5\u5883\u5E74\u671F\u9808\u70BA\u4E09\u81F3\u4E94\u5E74\u3002");
  return {
    id: globalThis.crypto.randomUUID(),
    ...base,
    view: chosen(raw.view, ["opportunity", "weakening"], "\u7814\u7A76\u985E\u5225"),
    report: { period: words(report.period, "\u8CA1\u5831\u6240\u5C6C\u671F", 40), publishedAt: parseInstant(publishedAt) === null ? day(publishedAt, "\u8CA1\u5831\u516C\u4F48\u65E5\u671F") : publishedAt, source: words(report.source, "\u8CA1\u5831\u4F86\u6E90", 80), url: https(report.url) },
    metrics,
    basis,
    basisReason,
    // 虧損企業的盈利基礎不可用，須改用收入等其他指標並說明理由。
    baseAmount: crypto ? null : number(raw.baseAmount, "\u4F30\u503C\u57FA\u790E\u91D1\u984D\uFF08\u5982\u70BA\u8667\u640D\uFF0C\u8ACB\u6539\u7528\u5176\u4ED6\u4F30\u503C\u65B9\u6CD5\uFF09"),
    dilutedShares: crypto ? null : number(raw.dilutedShares, "\u6524\u8584\u80A1\u6578"),
    years,
    scenarios: Object.fromEntries(SCENARIOS.map((name) => [name, parseScenario(name)])),
    catalysts: phrases(raw.catalysts, "\u50AC\u5316\u56E0\u7D20"),
    counterEvidence: phrases(raw.counterEvidence, "\u53CD\u8B49"),
    recordedAt: new Date(now).toISOString()
  };
}
function changeResearchSettings(current, change, context, now) {
  const next = { ...current, version: current.version + 1 };
  const recordedAt = new Date(now).toISOString();
  if (change.action === "research-add") next.records = [...current.records, parseRecord(change.record, now)];
  else if (change.action === "research-remove") {
    if (!current.records.some((entry) => entry.id === change.recordId)) throw new SettingsError("\u627E\u4E0D\u5230\u9019\u4EFD\u7814\u7A76\u7D00\u9304\u3002", 404);
    next.records = current.records.filter((entry) => entry.id !== change.recordId);
  } else if (change.action === "action-update") {
    if (typeof change.actionId !== "string" || !context.tracked.includes(change.actionId)) throw new SettingsError("\u627E\u4E0D\u5230\u9019\u500B\u8DDF\u9032\u9805\u76EE\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u5F8C\u518D\u8A66\u3002", 404);
    const update = {
      id: globalThis.crypto.randomUUID(),
      actionId: change.actionId,
      monthKey: context.monthKey,
      status: chosen(change.status, ["handled", "expired", "reopened"], "\u8655\u7406\u7D50\u679C"),
      outcome: words(change.outcome, "\u7D50\u679C", 500),
      evidence: optional(change.evidence, "\u8B49\u64DA", 300),
      recordedAt
    };
    next.updates = [...current.updates, update];
  } else if (change.action === "action-add") {
    const dueDate = change.dueDate === void 0 || change.dueDate === null || change.dueDate === "" ? null : day(change.dueDate, "\u671F\u9650");
    if (dueDate !== null && dueDate < hongKongDate(now)) throw new SettingsError("\u671F\u9650\u4E0D\u53EF\u65E9\u65BC\u4ECA\u65E5\u3002");
    next.actions = [...current.actions, { id: globalThis.crypto.randomUUID(), monthKey: context.monthKey, text: words(change.text, "\u8DDF\u9032\u4E8B\u9805", 300), dueDate, recordedAt }];
  } else throw new SettingsError("\u4E0D\u652F\u63F4\u7684\u8A2D\u5B9A\u64CD\u4F5C\u3002");
  if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_BYTES) throw new SettingsError("\u7814\u7A76\u7D00\u9304\u5DF2\u9054\u5BB9\u91CF\u4E0A\u9650\uFF0C\u8ACB\u5148\u79FB\u9664\u4E0D\u518D\u4F7F\u7528\u7684\u7D00\u9304\u3002");
  return next;
}
export {
  RESEARCH_ACTIONS,
  changeResearchSettings
};
