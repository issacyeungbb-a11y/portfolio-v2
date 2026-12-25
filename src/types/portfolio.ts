import type { FlowClassification, ReportFactsV2 } from './reportV2';

export type AssetType = 'stock' | 'etf' | 'bond' | 'crypto' | 'cash';
export type AccountSource = 'Futu' | 'IB' | 'Crypto' | 'Other';
export type PerformanceRange = '7d' | '30d' | '6m' | '1y';
export type DisplayCurrency = 'HKD' | 'USD' | 'JPY';
export type AllocationBucketKey = AssetType;
export type ReportAllocationBasis = 'monthly' | 'quarterly';
export type ReportAllocationStyleTag = '平衡型' | '進攻型' | '防守型' | '高集中型';
export type InsightTone = 'positive' | 'neutral' | 'caution';
export type ImportStatus = 'completed' | 'processing' | 'review';
export type AccountCashFlowType = 'deposit' | 'withdrawal' | 'adjustment';
export type AssetChangeRange = '1d' | '7d' | '30d';
export type AssetTransactionType = 'buy' | 'sell';
export type AssetTransactionRecordType = 'asset_created' | 'seed' | 'trade';
export type AnalysisCategory = 'asset_analysis' | 'general_question' | 'asset_report';

export interface PortfolioAssetInput {
  name: string;
  symbol: string;
  assetType: AssetType;
  accountSource: AccountSource;
  currency: string;
  quantity: number;
  averageCost: number;
  currentPrice: number;
  managedCrypto?: boolean;
  managedCryptoLiability?: boolean;
  managedManualPrice?: boolean;
  valuationOverrideMonth?: string;
  valuationUsdHkdRate?: number;
}

export interface Holding extends PortfolioAssetInput {
  id: string;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  allocation: number;
  priceAsOf?: string;
  lastPriceUpdatedAt?: string;
  archivedAt?: string;
}

export interface AllocationHolding extends Holding {
  accountSources: AccountSource[];
}

export interface AccountPrincipalEntry {
  managedCrypto?: boolean;
  accountSource: AccountSource;
  principalAmount: number;
  currency: string;
  updatedAt?: string;
}

export interface AccountCashFlowEntry {
  id: string;
  accountSource: AccountSource;
  type: AccountCashFlowType;
  amount: number;
  currency: string;
  date: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
  /** 以下為選填，供投資月報 2.0 按生效時間歸屬及配對內部轉帳。 */
  effectiveAt?: string;
  classification?: FlowClassification;
  transferGroupId?: string;
}

/** 選填的成交資料；沒有保存即為不詳，不可由其他欄位推測。 */
export interface TradeExecution {
  /** 附時區的成交時刻。 */
  at: string;
  timeZone: string;
  source?: string;
}

export interface AssetTransactionEntry {
  id: string;
  assetId: string;
  assetName: string;
  symbol: string;
  assetType: AssetType;
  accountSource: AccountSource;
  settlementAccountSource?: AccountSource;
  transactionType: AssetTransactionType;
  quantity: number;
  price: number;
  fees: number;
  currency: string;
  date: string;
  realizedPnlHKD: number;
  recordType?: AssetTransactionRecordType;
  quantityAfter?: number;
  averageCostAfter?: number;
  note?: string;
  execution?: TradeExecution;
  createdAt?: string;
  updatedAt?: string;
}

export interface SnapshotHoldingPoint {
  assetId: string;
  name: string;
  symbol: string;
  assetType: AssetType;
  accountSource: AccountSource;
  currency: string;
  quantity: number;
  currentPrice: number;
  averageCost: number;
  marketValueHKD: number;
  priceAsOf?: string;
}

export interface SnapshotFxRatesUsed {
  USD?: number;
  JPY?: number;
  HKD?: number;
}

export interface PortfolioPerformancePoint {
  id?: string;
  date: string;
  capturedAt?: string;
  totalValue: number;
  netExternalFlow: number;
  assetCount?: number;
  holdings?: SnapshotHoldingPoint[];
  reason?: 'daily_snapshot' | 'daily_snapshot_fallback';
  snapshotQuality?: 'strict' | 'fallback';
  coveragePct?: number;
  fallbackAssetCount?: number;
  missingAssetCount?: number;
  fxSource?: 'cron_pipeline' | 'persisted' | 'live' | 'default' | 'unknown';
  fxRatesUsed?: SnapshotFxRatesUsed;
}

export interface PortfolioPerformanceSummary {
  range: PerformanceRange | AssetChangeRange;
  label: string;
  startDate: string;
  endDate: string;
  startValue: number;
  endValue: number;
  netExternalFlow: number;
  changeAmount: number;
  returnPct: number;
}

export interface AllocationSlice {
  key: AllocationBucketKey;
  label: string;
  value: number;
  color: string;
  totalValueHKD: number;
  totalValueUSD: number;
  holdings: AllocationHolding[];
}

export interface AccountAllocationSlice {
  key: AccountSource;
  label: string;
  value: number;
  color: string;
  totalValueHKD: number;
  totalValueUSD: number;
  holdings: AllocationHolding[];
}

export interface ReportAllocationSliceSummary {
  key: AllocationBucketKey;
  label: string;
  color: string;
  percentage: number;
  totalValueHKD: number;
  /** 快照沒有保存美元匯率時省略，不以零代替。 */
  totalValueUSD?: number;
}

export interface ReportAllocationDeltaSummary {
  key: AllocationBucketKey;
  deltaPercentagePoints: number;
}

export interface ReportAllocationSummary {
  asOfDate: string;
  basis: ReportAllocationBasis;
  comparisonLabel?: string;
  styleTag: ReportAllocationStyleTag;
  warningTags: string[];
  dominantBucketKey?: AllocationBucketKey;
  slices: ReportAllocationSliceSummary[];
  deltas?: ReportAllocationDeltaSummary[];
  totalValueHKD?: number;
  summarySentence?: string;
}

export interface Insight {
  id: string;
  title: string;
  summary: string;
  tone: InsightTone;
}

export interface ImportJob {
  id: string;
  fileName: string;
  broker: string;
  status: ImportStatus;
  detectedCount: number;
  updatedAt: string;
}

export interface AnalysisSession {
  id: string;
  category: AnalysisCategory;
  title: string;
  question: string;
  result: string;
  model: string;
  provider?: 'google' | 'anthropic';
  snapshotHash?: string;
  delivery?: 'manual' | 'scheduled';
  allocationSummary?: ReportAllocationSummary;
  reportFactsPayload?: ReportFactsPayload;
  updatedAt: string;
  createdAt?: string;
  generationJobId?: string;
  isTimeoutFallback?: boolean;
}

export interface ReportDataQualitySummary {
  status: 'ok' | 'partial' | 'warning';
  coveragePct?: number;
  staleAssetCount: number;
  fallbackAssetCount?: number;
  missingAssetCount?: number;
  fxSource?: 'cron_pipeline' | 'persisted' | 'live' | 'default' | 'unknown';
  fxRatesUsed?: SnapshotFxRatesUsed;
  oldestPriceAsOf?: string;
  warningMessages: string[];
}

export interface ReportHoldingAccountSource {
  accountSource: AccountSource | 'unknown' | string;
  label: string;
  quantity: number;
  marketValueHKD: number;
  marketValueLocal?: number;
}

export interface ReportFactsPayload {
  generatedAt: string;
  reportType: 'monthly' | 'quarterly';
  periodStartDate: string;
  periodEndDate: string;
  baselineSnapshotId?: string;
  baselineSnapshotDate?: string;
  currentSnapshotDate: string;
  totalValueHKD: number;
  totalCostHKD: number;
  netExternalFlowHKD?: number;
  netExternalFlowCoveragePct?: number;
  investmentGainHKD?: number;
  investmentGainPercent?: number;
  cashFlowWarningMessage?: string;
  fxRatesUsed?: SnapshotFxRatesUsed;
  fxSource?: 'cron_pipeline' | 'persisted' | 'live' | 'default' | 'unknown';
  dataQualitySummary: ReportDataQualitySummary;
  topHoldingsByHKD: Array<{
    ticker: string;
    name: string;
    currency: string;
    marketValueHKD: number;
    marketValueLocal?: number;
  }>;
  currentHoldings?: Array<{
    ticker: string;
    name: string;
    assetType?: AssetType;
    currency: string;
    quantity: number;
    currentPrice: number;
    marketValueHKD: number;
    marketValueLocal?: number;
    accountSources?: ReportHoldingAccountSource[];
  }>;
  allocationByType: ReportAllocationSummary['slices'];
  allocationByCurrency: Array<{
    currency: string;
    percentage: number;
    totalValueHKD: number;
  }>;
  model: string;
  provider: 'google' | 'anthropic';
  snapshotHash: string;
  promptVersion: string;
  /** 投資月報 2.0 事實資料；舊版報告沒有此欄。 */
  v2?: ReportFactsV2;
}

export interface AnalysisPromptSettings {
  asset_analysis: string;
  general_question: string;
  asset_report: string;
  updatedAt?: string;
}

export interface PortfolioSnapshot {
  owner: string;
  baseCurrency: string;
  totalValue: number;
  totalCost: number;
  lastUpdatedAt: string;
  holdings: Holding[];
  performanceHistory: PortfolioPerformancePoint[];
  allocations: AllocationSlice[];
  insights: Insight[];
  importJobs: ImportJob[];
  analysisSessions: AnalysisSession[];
  prompts: string[];
}
