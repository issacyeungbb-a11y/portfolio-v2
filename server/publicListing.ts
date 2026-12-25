import type { Firestore } from 'firebase-admin/firestore';

/**
 * 判斷一個代號是否「已核實的公開股票或基金代號」。
 * 格式正確並不足夠：必須有公開報價來源曾以同一代號成功回傳價格的紀錄。
 */
export interface ListedAsset {
  symbol?: string;
  ticker?: string;
  assetType: string;
  currency?: string;
  /** 每日更新價格時一併保存的報價來源。 */
  priceSourceName?: string;
  priceSourceUrl?: string;
}

/** 只信任直接查詢報價服務所得的結果；模型推斷及人手輸入的價格不能證明代號公開。 */
const TRUSTED_SOURCE = /^Yahoo Finance(?: quoteSummary)?$/;
const PUBLIC_CODE = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;
const QUOTE_PAGE = /^https:\/\/finance\.yahoo\.com\/quote\/([^/?#]+)$/;

export const listedSymbol = (asset: ListedAsset) => (asset.symbol ?? asset.ticker ?? '').trim();

/** 把系統代號轉為報價來源所用的寫法，例如 02800 及 02800.HK 均為 2800.HK。 */
export function toQuoteSymbol(asset: { ticker: string; assetType: string; currency?: string }): string {
  if (asset.assetType === 'crypto') return asset.ticker.toUpperCase();
  const ticker = asset.ticker.trim().toUpperCase();
  if (ticker.endsWith('.HK')) {
    const number = ticker.slice(0, -3).replace(/^0+/, '');
    return /^\d{1,5}$/.test(number) ? `${number.padStart(4, '0')}.HK` : ticker;
  }
  if (asset.currency === 'HKD' && /^\d{1,5}$/.test(ticker)) {
    return `${(ticker.replace(/^0+/, '') || ticker).padStart(4, '0')}.HK`;
  }
  return ticker;
}

/** 已核實則回傳報價來源所用的公開代號，否則為 null。資產其後改了代號，舊有報價紀錄即不再算數。 */
export function verifiedPublicCode(asset: ListedAsset): string | null {
  if (asset.assetType !== 'stock' && asset.assetType !== 'etf') return null;
  if (!TRUSTED_SOURCE.test(asset.priceSourceName ?? '')) return null;
  const page = QUOTE_PAGE.exec(asset.priceSourceUrl ?? '');
  const expected = toQuoteSymbol({ ticker: listedSymbol(asset), assetType: asset.assetType, currency: asset.currency });
  return page && PUBLIC_CODE.test(expected) && page[1] === encodeURIComponent(expected) ? expected : null;
}

/** 公開加密貨幣代號與報價來源識別碼的固定對照，已逐項以報價來源核對；不在表內者視為未核實。 */
const PUBLIC_COINS: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', USDC: 'usd-coin', DAI: 'dai', BNB: 'binancecoin', XRP: 'ripple', SOL: 'solana', TRX: 'tron', HYPE: 'hyperliquid',
  STETH: 'staked-ether', WSTETH: 'wrapped-steth', WBTC: 'wrapped-bitcoin', DOGE: 'dogecoin', LINK: 'chainlink', ADA: 'cardano', BCH: 'bitcoin-cash', LTC: 'litecoin',
  NEAR: 'near', UNI: 'uniswap', AVAX: 'avalanche-2', SUI: 'sui', CRO: 'crypto-com-chain', AAVE: 'aave', WLD: 'worldcoin-wld', DOT: 'polkadot', NIGHT: 'midnight-3',
  ATOM: 'cosmos', ATONE: 'atomone', OSMO: 'osmosis', SNEK: 'snek',
};
const COIN_PAGE = /^https:\/\/www\.coingecko\.com\/en\/coins\/([a-z0-9-]+)$/;

/**
 * 可交給分析模型的代號：股票、基金及債券須有同一代號的報價紀錄；
 * 加密貨幣須同時在固定對照表內，並由相應的報價頁成功取價。其餘一律為 null。
 */
export function modelPublicCode(asset: ListedAsset): string | null {
  if (asset.assetType === 'bond') return verifiedPublicCode({ ...asset, assetType: 'stock' });
  if (asset.assetType !== 'crypto') return verifiedPublicCode(asset);
  const symbol = listedSymbol(asset).toUpperCase();
  const page = asset.priceSourceName === 'CoinGecko' ? COIN_PAGE.exec(asset.priceSourceUrl ?? '') : null;
  return page && Object.hasOwn(PUBLIC_COINS, symbol) && PUBLIC_COINS[symbol] === page[1] ? symbol : null;
}

/** 讀取已保存的報價來源，只用作核實代號；不讀取數量、金額或帳戶。讀取失敗即視為沒有證據。 */
export async function readListingEvidence(db: Firestore): Promise<ListedAsset[]> {
  return (await readNamedListings(db)).map(({ name: _name, ...listing }) => listing);
}

/** 連同自訂名稱讀取；名稱只供伺服器找出並移除，不可送往任何外部服務。 */
export async function readNamedListings(db: Firestore): Promise<Array<ListedAsset & { name: string }>> {
  try {
    const query = await db.collection('portfolio').doc('app').collection('assets').get();
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    return query.docs.map((entry) => entry.data() as Record<string, unknown>).map((asset) => ({
      symbol: text(asset.symbol), assetType: text(asset.assetType), currency: text(asset.currency), name: text(asset.name),
      priceSourceName: text(asset.priceSourceName), priceSourceUrl: text(asset.priceSourceUrl),
    }));
  } catch (error) {
    console.warn('[publicListing] 未能讀取報價來源，所有代號視為未核實', { error: error instanceof Error ? error.name : 'unknown_error' });
    return [];
  }
}
