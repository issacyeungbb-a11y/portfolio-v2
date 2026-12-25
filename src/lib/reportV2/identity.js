import { normalizeCurrencyCode } from "../currency.js";
const assetClassOf = (assetType) => assetType === "stock" || assetType === "etf" ? "listed" : assetType;
const isListedClass = (assetType) => assetClassOf(assetType) === "listed";
function canonicalCode(ticker, assetType, currency) {
  const code = ticker.trim().toUpperCase();
  if (!isListedClass(assetType)) return code;
  const market = normalizeCurrencyCode(currency);
  const hongKong = /^0*(\d{1,5})(?:\.HK)?$/.exec(code);
  if (market === "HKD" && hongKong) return `${hongKong[1].padStart(4, "0")}.HK`;
  const japan = /^(\d{3}[\dA-Z])(?:\.T)?$/.exec(code);
  if (market === "JPY" && japan) return `${japan[1]}.T`;
  return market === "USD" && /^[A-Z]{1,5}[.][A-Z]$/.test(code) ? code.replace(".", "-") : code;
}
const instrumentKey = (entry) => [
  assetClassOf(entry.assetType),
  canonicalCode(entry.ticker || entry.name || "", entry.assetType, entry.currency),
  normalizeCurrencyCode(entry.currency || ""),
  entry.instrumentId ?? ""
].join("|");
export {
  assetClassOf,
  canonicalCode,
  instrumentKey,
  isListedClass
};
