import type { AssetType } from './portfolio';
import type { AccountSource } from './portfolio';

export type PriceSource = 'api_auto' | 'api_auto_cron' | 'api_review_confirmed' | 'manual';

export interface PriceUpdateRequestAsset {
  assetId: string;
  assetName: string;
  ticker: string;
  assetType: AssetType;
  accountSource?: AccountSource;
  currentPrice: number;
  currency: string;
}

export interface PriceUpdateRequest {
  assets: PriceUpdateRequestAsset[];
}

export interface PriceUpdateModelResult {
  assetName: string | null;
  ticker: string | null;
  assetType: AssetType | null;
  price: number | null;
  currency: string | null;
  asOf: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  isValid: boolean;
}

/**
 * 模型後備查價所得的估算，未經核實。與 price 分開存放：
 * 任何流程均不可自動採納，亦不可用作核實代號；使用者如要採用，須自行核對後手動輸入價格。
 */
export interface PriceFallbackEstimate {
  symbol: string;
  price: number;
  currency: string;
  /** 來源網頁列出的報價時間。 */
  asOf: string;
  sourceName: string;
  sourceUrl: string;
  /** 本系統查詢的時間，與報價時間不同。 */
  retrievedAt: string;
}

export interface PriceUpdateResponse {
  ok: boolean;
  route: '/api/update-prices';
  mode: 'live';
  model: string;
  results: PendingPriceUpdateReview[];
}

export interface PendingPriceUpdateReview extends PriceUpdateModelResult {
  id: string;
  assetId: string;
  assetName: string;
  ticker: string;
  assetType: AssetType;
  accountSource?: AccountSource;
  currentPrice: number;
  currency: string;
  assetCurrency?: string;
  comparisonCurrentPrice?: number;
  comparisonCurrency?: string;
  marketCurrency?: string;
  currencyMismatch?: boolean;
  asOf: string;
  sourceName: string;
  sourceUrl: string;
  diffPct: number;
  failureCategory?:
    | 'ticker_format'
    | 'quote_time'
    | 'source_missing'
    | 'response_format'
    | 'price_missing'
    | 'confidence_low'
    | 'diff_too_large'
    | 'unknown';
  invalidReason?: string;
  fallbackEstimate?: PriceFallbackEstimate | null;
  status: 'pending' | 'confirmed' | 'dismissed';
}

export interface AssetPriceHistoryEntry {
  id: string;
  assetId: string;
  assetName: string;
  ticker: string;
  assetType: AssetType;
  price: number;
  currency: string;
  asOf: string;
  sourceName: string;
  sourceUrl: string;
  recordedAt: string;
}
