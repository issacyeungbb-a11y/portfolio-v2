const MAX_SEARCH_SYMBOLS = 8;
const PUBLIC_TICKER = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/i;
const ACCOUNTS = "\u5BCC\u9014|\u76C8\u900F|\u5238\u5546|\u8B49\u5238\u884C|\u9280\u884C\u6236|\u5E33\u6236|\u6236\u53E3|\u8CEC\u6236|\u8D26\u6237|Futu|Interactive\\s*Brokers|(?<![A-Z])IBK?R?(?![A-Z])|account";
const UNITS = "\u80A1|\u624B|\u4EFD|\u500B|\u7C92|\u679A|\u868A|\u5143|\u5713|\u5186|\u6E2F\u5E63|\u6E2F\u5143|\u7F8E\u5143|\u7F8E\u91D1|\u65E5\u5713|\u65E5\u5143|\u4EBA\u6C11\u5E63|\u842C|\u5343|\u767E|\u5104|\u6210|\u500D|shares?|units?|lots?|coins?|dollars?|HKD|USD|JPY|CNY|RMB|[%\uFF05]";
const CHINESE_NUMBER = "[\u96F6\u4E00\u4E8C\u5169\u4E09\u56DB\u4E94\u516D\u4E03\u516B\u4E5D\u5341\u5EFF\u5345\u767E\u5343\u842C\u5104\u534A\u5E7E]";
const PRIVATE_NAME = new RegExp(`${ACCOUNTS}|[$\xA5\u20AC\xA3]|\\d[\\d,.]*\\s*(?:${UNITS})|\u6210\u672C|\u5099\u8A3B|\u5907\u6CE8|\u8CB7\u5165|\u6CBD|\u6301\u6709|\u5165\u91D1|\u63D0\u6B3E|\u79C1\u4EBA|\u7559\u4FFE|\u7559\u7D66`, "i");
const PRIVATE_CLAUSE = new RegExp([
  ACCOUNTS,
  "[$\xA5\u20AC\xA3@]",
  "https?:",
  `\\d[\\d,.]*\\s*(?:${UNITS})`,
  `${CHINESE_NUMBER}+\\s*(?:${UNITS})`,
  "[\u4E00\u4E8C\u5169\u4E09\u56DB\u4E94\u516D\u4E03\u516B\u4E5D\u5341\u5E7E][\u767E\u5343\u842C\u5104]",
  "\u6301\u6709|\u6301\u5009\u91CF|\u8CB7\u5497|\u8CB7\u4E86|\u8CB7\u5165|\u8CB7\u904E|\u8CE3\u5497|\u8CE3\u51FA|\u8CE3\u4E86|\u6CBD\u5497|\u6CBD\u51FA|\u6CBD\u4E86|\u52A0\u5009|\u6E1B\u5009|\u5EFA\u5009|\u6E05\u5009|\u5165\u91D1|\u51FA\u91D1|\u63D0\u6B3E|\u8F49\u5E33|\u5B58\u5165",
  "\u4F54(?:\u6211|\u7D44\u5408|\u5009|\u5497|\u4E86)|\u4E00\u534A|\u5927\u534A|\u91CD\u5009|\u6210\u672C|\u5E73\u5747\u50F9|\u80A1\u6578|\u6CE8\u78BC|\u672C\u91D1|\u8EAB\u5BB6|\u7A4D\u84C4|\u7D50\u9918|\u9918\u984D|\u4EBA\u5DE5|\u85AA\u91D1|\u8CFA\u5497|\u8755\u5497|\u8CFA\u4E86|\u8667\u4E86|\u5099\u8A3B|\u5BC6\u78BC",
  "\\b(?:bought|sold|hold(?:ing)?s?|own|cost basis|average cost|quantity|balance|deposit|withdraw\\w*|salary|mortgage|my)\\b",
  "(?:\u6211|\u672C\u4EBA|\u81EA\u5DF1|\u5C4B\u4F01|\u5BB6\u4EBA|\u8001\u5A46|\u8001\u516C|\u592A\u592A|\u4E08\u592B).*(?:\u73FE\u91D1|\u5E02\u503C|\u7E3D\u503C|\u6DE8\u8CC7\u7522|\u6578\u91CF|\u501F\u8CB8|\u8CB8\u6B3E|\u6309\u63ED|\u6B20|\u8CA0\u50B5|\u5132\u84C4|\u6536\u5165|\u9000\u4F11|\u8CB7\u6A13|\u7D50\u5A5A)"
].join("|"), "i");
const PUBLIC_NUMBERS = /(?:19|20)\d{2}\s*(?:年|財年|財政年度|Q[1-4]|H[12])?|第?\s*[1-4一二三四]\s*季度?|\bQ[1-4]\b|\bH[12]\b|(?<!\d)(?:1[0-2]|[1-9])\s*月(?:份)?|\b(?:10-[KQ]|8-K|20-F|6-K)\b|S&P\s*500|標普\s*500|標準普爾\s*500|(?:納指|Nasdaq|納斯達克)[-\s]*100|(?:日經|Nikkei)\s*225|Russell\s*2000|羅素\s*2000|滬深\s*300|\b(?:2|5|10|20|30)\s*年期/gi;
const symbolOf = (asset) => (asset.symbol ?? asset.ticker ?? "").trim();
const isSecurity = (asset) => asset.assetType === "stock" || asset.assetType === "etf";
const keyOf = (asset) => `${isSecurity(asset) ? "security" : asset.assetType}|${(symbolOf(asset) || asset.name || "").toUpperCase()}`;
const isPublicSecurity = (asset) => isSecurity(asset) && PUBLIC_TICKER.test(symbolOf(asset));
const publicName = (asset) => {
  const name = (asset.name ?? "").replace(/\s+/g, " ").trim();
  return name.length <= 80 && !PRIVATE_NAME.test(name) ? name : "";
};
const approved = /* @__PURE__ */ new WeakSet();
function selectSearchSecurities(assets) {
  if (assets.length > 0 && assets.every((asset) => approved.has(asset))) {
    return assets.filter((asset) => asset.symbol);
  }
  const byKey = /* @__PURE__ */ new Map();
  for (const asset of assets) if (!byKey.has(keyOf(asset))) byKey.set(keyOf(asset), asset);
  const distinct = [...byKey.values()];
  const securities = distinct.filter(isPublicSecurity);
  const limit = Math.min(MAX_SEARCH_SYMBOLS, Math.floor(distinct.length / 2), Math.floor(securities.length * 3 / 4));
  return securities.slice(0, limit).map((asset) => ({ symbol: symbolOf(asset).toUpperCase(), name: publicName(asset), assetType: asset.assetType })).sort((left, right) => left.symbol < right.symbol ? -1 : 1);
}
function listPublicSecurities(assets) {
  const unique = new Map(assets.filter(isPublicSecurity).map((asset) => [symbolOf(asset).toUpperCase(), asset]));
  return [...unique.entries()].slice(0, MAX_SEARCH_SYMBOLS).map(([symbol, asset]) => ({ symbol, name: publicName(asset), assetType: asset.assetType })).sort((left, right) => left.symbol < right.symbol ? -1 : 1);
}
function approveSearchTargets(targets) {
  targets.forEach((target) => approved.add(target));
  return targets;
}
const describeSecurities = (securities) => securities.map((entry) => entry.name ? `${entry.symbol} (${entry.name})` : entry.symbol).join("\u3001");
function sanitizeSearchQuestion(question, tickers = []) {
  const names = [...new Set(tickers.map((ticker) => ticker.trim()).filter(Boolean))].sort((left, right) => right.length - left.length);
  const escaped = names.map((ticker) => ticker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const tickerPattern = escaped.length ? new RegExp(`(?<![A-Z0-9.])(?:${escaped.join("|")})(?![A-Z0-9])`, "gi") : null;
  const text = question.normalize("NFKC").replace(/(\d),(?=\d{3})/g, "$1");
  const kept = (text.match(/[^。!?;,、\n]+[。!?;,、\n]*/g) ?? []).filter((clause) => {
    const withoutTickers = tickerPattern ? clause.replace(tickerPattern, " ") : clause;
    const remaining = withoutTickers.replace(PUBLIC_NUMBERS, " ");
    return !PRIVATE_CLAUSE.test(remaining) && !/\d/.test(remaining);
  });
  return kept.join("").replace(/[,、;\s]+$/, "").trim().slice(0, 200);
}
const publicReportPeriod = (context) => /^季度報告：\s*(20\d{2}\s*年\s*(?:Q[1-4]|第?[一二三四1-4]季度?))\s*$/m.exec(context ?? "")?.[1] ?? "";
export {
  approveSearchTargets,
  describeSecurities,
  listPublicSecurities,
  publicReportPeriod,
  sanitizeSearchQuestion,
  selectSearchSecurities
};
