import { decimal, parseDecimal, toText, ZERO } from "./decimal.js";
import { SettingsError } from "./settingsError.js";
function parseDecisionPlan(raw) {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new SettingsError("\u6C7A\u7B56\u8A55\u4F30\u683C\u5F0F\u4E0D\u7B26\u3002");
  const input = raw;
  const currency = String(input.currency ?? "").trim().toUpperCase();
  const plan = { currency };
  const has = (k) => input[k] != null && input[k] !== "";
  for (const key of ["actual", "required", "fair", "future", "hurdle", "maxPercent", "limit"]) {
    if (!has(key)) continue;
    const value = input[key];
    const v = typeof value === "string" && /^-?\d{1,16}(\.\d{1,12})?$/.test(value.trim()) ? parseDecimal(value) : null;
    if (v === null || ["fair", "limit", "maxPercent"].includes(key) && v <= ZERO || key === "future" && v < ZERO || key === "maxPercent" && v > decimal(100) || key === "hurdle" && (v <= decimal(-100) || v > decimal(1e4))) {
      throw new SettingsError("\u8ACB\u6838\u5C0D\u8A55\u4F30\u6578\u503C\u3001\u50F9\u683C\u53CA\u767E\u5206\u6BD4\uFF0C\u91D1\u984D\u8ACB\u52FF\u52A0\u9017\u865F\u3002");
    }
    plan[key] = toText(v);
  }
  if (has("metric") || has("actual") || has("required")) {
    if (typeof input.metric !== "string" || !input.metric.trim() || input.metric.length > 60 || /[\r\n]/.test(input.metric) || !plan.actual || !plan.required || input.comparison !== "gte" && input.comparison !== "lte") {
      throw new SettingsError("\u8ACB\u586B\u59A5\u71DF\u904B\u6307\u6A19\u3001\u73FE\u503C\u3001\u6BD4\u8F03\u65B9\u5411\u53CA\u9580\u6ABB\u3002");
    }
    plan.metric = input.metric.trim();
    plan.comparison = input.comparison;
  }
  if (has("future")) {
    if (!["3", "4", "5"].includes(String(input.years)) || !plan.hurdle) throw new SettingsError("\u8ACB\u586B\u59A5\u5E74\u671F\u53CA\u6700\u4F4E\u5E74\u56DE\u5831\u8981\u6C42\u3002");
    plan.years = String(input.years);
  }
  if (Object.keys(plan).length === 1) return null;
  if (!/^[A-Z]{3,6}$/.test(currency)) throw new SettingsError("\u8ACB\u586B\u5BEB\u6210\u4EA4\u5E63\u5225\u3002");
  return plan;
}
export {
  parseDecisionPlan
};
