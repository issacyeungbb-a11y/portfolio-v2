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

/** 讀取已保存的報價來源，只用作核實代號；不讀取數量、金額或帳戶。讀取失敗即視為沒有證據。 */
export async function readListingEvidence(db: Firestore): Promise<ListedAsset[]> {
  try {
    const query = await db.collection('portfolio').doc('app').collection('assets').get();
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    return query.docs.map((entry) => entry.data() as Record<string, unknown>).map((asset) => ({
      symbol: text(asset.symbol), assetType: text(asset.assetType), currency: text(asset.currency),
      priceSourceName: text(asset.priceSourceName), priceSourceUrl: text(asset.priceSourceUrl),
    }));
  } catch (error) {
    console.warn('[publicListing] 未能讀取報價來源，外部搜尋只查大市', { error: error instanceof Error ? error.name : 'unknown_error' });
    return [];
  }
}
