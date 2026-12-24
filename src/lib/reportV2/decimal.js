const SCALE = 18;
const UNIT = 10n ** 18n;
const ZERO = 0n;
const ONE = UNIT;
function roundDivide(numerator, denominator) {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const rounded = (n * 2n + d) / (d * 2n);
  return negative ? -rounded : rounded;
}
function parseDecimal(value) {
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(String(value).trim());
  if (!match || !(match[2] || match[3])) return null;
  const fraction = match[3] ?? "";
  const shift = Number(match[4] ?? 0) - fraction.length + SCALE;
  if (shift > 80) return null;
  const digits = BigInt(`${match[2] ?? ""}${fraction}` || "0");
  const scaled = shift >= 0 ? digits * 10n ** BigInt(shift) : roundDivide(digits, 10n ** BigInt(-shift));
  return match[1] === "-" ? -scaled : scaled;
}
function decimal(value) {
  const parsed = parseDecimal(value);
  if (parsed === null) throw new Error("\u6578\u503C\u683C\u5F0F\u7121\u6548\u3002");
  return parsed;
}
const multiply = (left, right) => roundDivide(left * right, UNIT);
function divide(left, right) {
  if (right === 0n) throw new Error("\u9664\u6578\u4E0D\u53EF\u70BA\u96F6\u3002");
  return roundDivide(left * UNIT, right);
}
const absolute = (value) => value < 0n ? -value : value;
const sum = (values) => {
  let total = 0n;
  for (const value of values) total += value;
  return total;
};
function roundTo(value, places) {
  if (places >= SCALE) return value;
  const factor = 10n ** BigInt(SCALE - places);
  return roundDivide(value, factor) * factor;
}
function toText(value) {
  const magnitude = value < 0n ? -value : value;
  const fraction = (magnitude % UNIT).toString().padStart(SCALE, "0").replace(/0+$/, "");
  return `${value < 0n ? "-" : ""}${magnitude / UNIT}${fraction ? `.${fraction}` : ""}`;
}
function toFixedText(value, places, options = {}) {
  const rounded = roundTo(value, places);
  const magnitude = rounded < 0n ? -rounded : rounded;
  const whole = (magnitude / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = places > 0 ? `.${(magnitude % UNIT).toString().padStart(SCALE, "0").slice(0, places)}` : "";
  const sign = rounded < 0n ? "-" : options.sign && rounded > 0n ? "+" : "";
  return `${sign}${whole}${fraction}`;
}
const toNumber = (value) => Number(toText(value));
export {
  ONE,
  ZERO,
  absolute,
  decimal,
  divide,
  multiply,
  parseDecimal,
  roundTo,
  sum,
  toFixedText,
  toNumber,
  toText
};
