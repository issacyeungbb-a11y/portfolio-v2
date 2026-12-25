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
const PUBLIC_COINS = {
  BTC: "bitcoin",
  ETH: "ethereum",
  USDT: "tether",
  USDC: "usd-coin",
  DAI: "dai",
  BNB: "binancecoin",
  XRP: "ripple",
  SOL: "solana",
  TRX: "tron",
  HYPE: "hyperliquid",
  STETH: "staked-ether",
  WSTETH: "wrapped-steth",
  WBTC: "wrapped-bitcoin",
  DOGE: "dogecoin",
  LINK: "chainlink",
  ADA: "cardano",
  BCH: "bitcoin-cash",
  LTC: "litecoin",
  NEAR: "near",
  UNI: "uniswap",
  AVAX: "avalanche-2",
  SUI: "sui",
  CRO: "crypto-com-chain",
  AAVE: "aave",
  WLD: "worldcoin-wld",
  DOT: "polkadot",
  NIGHT: "midnight-3",
  ATOM: "cosmos",
  ATONE: "atomone",
  OSMO: "osmosis",
  SNEK: "snek"
};
const COIN_PAGE = /^https:\/\/www\.coingecko\.com\/en\/coins\/([a-z0-9-]+)$/;
function modelPublicCode(asset) {
  if (asset.assetType === "bond") return verifiedPublicCode({ ...asset, assetType: "stock" });
  if (asset.assetType !== "crypto") return verifiedPublicCode(asset);
  const symbol = listedSymbol(asset).toUpperCase();
  const page = asset.priceSourceName === "CoinGecko" ? COIN_PAGE.exec(asset.priceSourceUrl ?? "") : null;
  return page && Object.hasOwn(PUBLIC_COINS, symbol) && PUBLIC_COINS[symbol] === page[1] ? symbol : null;
}
async function readListingEvidence(db) {
  return (await readNamedListings(db)).map(({ name: _name, ...listing }) => listing);
}
async function readNamedListings(db) {
  try {
    const query = await db.collection("portfolio").doc("app").collection("assets").get();
    const text = (value) => typeof value === "string" ? value : "";
    return query.docs.map((entry) => entry.data()).map((asset) => ({
      symbol: text(asset.symbol),
      assetType: text(asset.assetType),
      currency: text(asset.currency),
      name: text(asset.name),
      priceSourceName: text(asset.priceSourceName),
      priceSourceUrl: text(asset.priceSourceUrl)
    }));
  } catch (error) {
    console.warn("[publicListing] \u672A\u80FD\u8B80\u53D6\u5831\u50F9\u4F86\u6E90\uFF0C\u6240\u6709\u4EE3\u865F\u8996\u70BA\u672A\u6838\u5BE6", { error: error instanceof Error ? error.name : "unknown_error" });
    return [];
  }
}
export {
  listedSymbol,
  modelPublicCode,
  readListingEvidence,
  readNamedListings,
  toQuoteSymbol,
  verifiedPublicCode
};
