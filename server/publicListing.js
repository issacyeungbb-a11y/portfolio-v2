const TRUSTED_SOURCE = /^Yahoo Finance(?: quoteSummary)?$/;
const PUBLIC_CODE = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;
const QUOTE_PAGE = /^https:\/\/finance\.yahoo\.com\/quote\/([^/?#]+)$/;
const listedSymbol = (asset) => (asset.symbol ?? asset.ticker ?? "").trim();
function toQuoteSymbol(asset) {
  if (asset.assetType === "crypto") return asset.ticker.toUpperCase();
  const ticker = asset.ticker.trim().toUpperCase();
  if (ticker.endsWith(".HK")) {
    const number = ticker.slice(0, -3).replace(/^0+/, "");
    return /^\d{1,5}$/.test(number) ? `${number.padStart(4, "0")}.HK` : ticker;
  }
  if (asset.currency === "HKD" && /^\d{1,5}$/.test(ticker)) {
    return `${(ticker.replace(/^0+/, "") || ticker).padStart(4, "0")}.HK`;
  }
  return ticker;
}
function verifiedPublicCode(asset) {
  if (asset.assetType !== "stock" && asset.assetType !== "etf") return null;
  if (!TRUSTED_SOURCE.test(asset.priceSourceName ?? "")) return null;
  const page = QUOTE_PAGE.exec(asset.priceSourceUrl ?? "");
  const expected = toQuoteSymbol({ ticker: listedSymbol(asset), assetType: asset.assetType, currency: asset.currency });
  return page && PUBLIC_CODE.test(expected) && page[1] === encodeURIComponent(expected) ? expected : null;
}
async function readListingEvidence(db) {
  try {
    const query = await db.collection("portfolio").doc("app").collection("assets").get();
    const text = (value) => typeof value === "string" ? value : "";
    return query.docs.map((entry) => entry.data()).map((asset) => ({
      symbol: text(asset.symbol),
      assetType: text(asset.assetType),
      currency: text(asset.currency),
      priceSourceName: text(asset.priceSourceName),
      priceSourceUrl: text(asset.priceSourceUrl)
    }));
  } catch (error) {
    console.warn("[publicListing] \u672A\u80FD\u8B80\u53D6\u5831\u50F9\u4F86\u6E90\uFF0C\u5916\u90E8\u641C\u5C0B\u53EA\u67E5\u5927\u5E02", { error: error instanceof Error ? error.name : "unknown_error" });
    return [];
  }
}
export {
  listedSymbol,
  readListingEvidence,
  toQuoteSymbol,
  verifiedPublicCode
};
