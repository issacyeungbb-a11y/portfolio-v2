const MINUTE_MS = 6e4;
const DAY_MS = 864e5;
const HONG_KONG_OFFSET_MS = 8 * 60 * MINUTE_MS;
function hongKongDate(instantMs) {
  return new Date(instantMs + HONG_KONG_OFFSET_MS).toISOString().slice(0, 10);
}
function hongKongMidnight(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== date) return null;
  return utc - HONG_KONG_OFFSET_MS;
}
const INSTANT = /^(\d{4}-\d{2}-\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?)(?:Z|([+-](?:0\d|1[0-4])):?([0-5]\d))$/;
function parseInstant(value) {
  const parts = typeof value === "string" ? INSTANT.exec(value) : null;
  if (!parts || hongKongMidnight(parts[1]) === null) return null;
  const time = Date.parse(`${parts[1]}${parts[2]}${parts[3] ? `${parts[3]}:${parts[4]}` : "Z"}`);
  return Number.isFinite(time) ? time : null;
}
function toHongKongIso(instantMs) {
  return `${new Date(instantMs + HONG_KONG_OFFSET_MS).toISOString().slice(0, 19)}+08:00`;
}
function shiftDate(date, days) {
  const start = hongKongMidnight(date);
  if (start === null) throw new Error("\u65E5\u671F\u683C\u5F0F\u7121\u6548\u3002");
  return hongKongDate(start + days * DAY_MS);
}
function isMonthKey(value) {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 2e3;
}
function shiftMonth(monthKey, months) {
  const total = Number(monthKey.slice(0, 4)) * 12 + Number(monthKey.slice(5, 7)) - 1 + months;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, "0")}`;
}
function previousCompleteMonth(nowMs) {
  return shiftMonth(hongKongDate(nowMs).slice(0, 7), -1);
}
function buildMonthPeriod(monthKey) {
  if (!isMonthKey(monthKey)) throw new Error("\u5831\u544A\u6708\u4EFD\u683C\u5F0F\u7121\u6548\uFF0C\u8ACB\u4F7F\u7528\u300C\u5E74-\u6708\u300D\u3002");
  const startDate = `${monthKey}-01`;
  const nextStartDate = `${shiftMonth(monthKey, 1)}-01`;
  const start = hongKongMidnight(startDate);
  const end = hongKongMidnight(nextStartDate);
  return {
    monthKey,
    label: `${Number(monthKey.slice(0, 4))}\u5E74${Number(monthKey.slice(5, 7))}\u6708`,
    timezone: "Asia/Hong_Kong",
    startAt: toHongKongIso(start),
    endAt: toHongKongIso(end),
    startDate,
    lastDate: hongKongDate(end - 1),
    nextStartDate,
    days: Math.round((end - start) / DAY_MS)
  };
}
function resolveReportMonth(requested, nowMs) {
  const latest = previousCompleteMonth(nowMs);
  if (requested === void 0 || requested === null || requested === "") return latest;
  if (!isMonthKey(requested)) throw new Error("\u5831\u544A\u6708\u4EFD\u683C\u5F0F\u7121\u6548\uFF0C\u8ACB\u4F7F\u7528\u300C\u5E74-\u6708\u300D\u3002");
  if (requested > latest) throw new Error("\u53EA\u53EF\u9078\u64C7\u5DF2\u5B8C\u7D50\u7684\u6708\u4EFD\u3002");
  return requested;
}
export {
  DAY_MS,
  MINUTE_MS,
  buildMonthPeriod,
  hongKongDate,
  hongKongMidnight,
  isMonthKey,
  parseInstant,
  previousCompleteMonth,
  resolveReportMonth,
  shiftDate,
  shiftMonth,
  toHongKongIso
};
