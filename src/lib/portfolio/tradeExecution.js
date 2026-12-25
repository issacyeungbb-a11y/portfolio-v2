import { DAY_MS, MINUTE_MS, parseInstant } from "../reportV2/period.js";
const executionTimeZones = [
  { value: "Asia/Hong_Kong", label: "\u9999\u6E2F\u6642\u9593" },
  { value: "America/New_York", label: "\u7D10\u7D04\u6642\u9593" },
  { value: "Asia/Tokyo", label: "\u65E5\u672C\u6642\u9593" }
];
const EXECUTION_SOURCE_MAX_LENGTH = 80;
const knownZone = (zone) => executionTimeZones.some((entry) => entry.value === zone);
function localClock(instantMs, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(instantMs).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}
function offsetText(minutes) {
  const absolute = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
}
function toInstant(local, timeZone) {
  const clock = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00` : local;
  const asUtc = parseInstant(`${clock}Z`);
  if (asUtc === null) throw new Error("\u6210\u4EA4\u6642\u9593\u683C\u5F0F\u7121\u6548\u3002");
  const offsets = [-DAY_MS, DAY_MS].map((shift) => parseInstant(`${localClock(asUtc + shift, timeZone)}Z`) - (asUtc + shift));
  const matches = [...new Set(offsets)].filter((offset) => localClock(asUtc - offset, timeZone) === clock);
  if (matches.length !== 1) throw new Error("\u9019\u500B\u6210\u4EA4\u6642\u9593\u6B63\u503C\u7576\u5730\u590F\u4EE4\u6642\u9593\u8F49\u63DB\uFF0C\u672A\u80FD\u78BA\u5B9A\uFF0C\u8ACB\u6838\u5C0D\u7D50\u55AE\u3002");
  return `${clock}${offsetText(matches[0] / MINUTE_MS)}`;
}
function executionMatchesDate(execution, date) {
  const at = parseInstant(execution.at);
  if (at === null) return false;
  return [execution.timeZone, "Asia/Hong_Kong"].some((zone) => localClock(at, zone).slice(0, 10) === date);
}
function buildTradeExecution(draft) {
  const [localTime, timeZone, source] = [draft.localTime, draft.timeZone, draft.source].map((value) => value?.trim() ?? "");
  if (!localTime && !source) return null;
  if (!localTime) throw new Error("\u586B\u5BEB\u8CC7\u6599\u4F86\u6E90\u6642\uFF0C\u9808\u4E00\u4F75\u586B\u5BEB\u6210\u4EA4\u6642\u9593\u3002");
  if (!knownZone(timeZone)) throw new Error("\u586B\u5BEB\u6210\u4EA4\u6642\u9593\u6642\uFF0C\u9808\u9078\u64C7\u6642\u5340\u3002");
  if (source.length > EXECUTION_SOURCE_MAX_LENGTH) throw new Error("\u8CC7\u6599\u4F86\u6E90\u6700\u591A\u516B\u5341\u5B57\u3002");
  const execution = { at: toInstant(localTime, timeZone), timeZone, ...source ? { source } : {} };
  if (!executionMatchesDate(execution, draft.date)) throw new Error("\u6210\u4EA4\u6642\u9593\u8207\u4EA4\u6613\u65E5\u671F\u4E0D\u7B26\uFF0C\u8ACB\u6838\u5C0D\u65E5\u671F\u53CA\u6642\u5340\u3002");
  return execution;
}
function parseTradeExecution(value) {
  if (!value || typeof value !== "object") return void 0;
  const { at, timeZone, source } = value;
  if (parseInstant(at) === null || typeof timeZone !== "string" || !knownZone(timeZone)) return void 0;
  return { at, timeZone, ...typeof source === "string" && source.trim() ? { source: source.trim() } : {} };
}
function executionDraft(execution) {
  const at = execution ? parseInstant(execution.at) : null;
  return at === null ? { localTime: "", timeZone: "", source: "" } : { localTime: localClock(at, execution.timeZone), timeZone: execution.timeZone, source: execution.source ?? "" };
}
function describeExecution(execution) {
  const { localTime, source } = executionDraft(execution);
  const zone = executionTimeZones.find((entry) => entry.value === execution.timeZone)?.label ?? execution.timeZone;
  return `\u6210\u4EA4\u65BC ${localTime.replace("T", " ")}\uFF08${zone}\uFF09\uFF5C\u4F86\u6E90\uFF1A${source || "\u672A\u8A3B\u660E"}`;
}
export {
  EXECUTION_SOURCE_MAX_LENGTH,
  buildTradeExecution,
  describeExecution,
  executionDraft,
  executionMatchesDate,
  executionTimeZones,
  localClock,
  parseTradeExecution
};
