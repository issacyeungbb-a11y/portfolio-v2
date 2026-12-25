/**
 * 投資月報 2.0 的事實資料。
 * 金額、匯率及比率一律為十進位字串；null 代表未有資料，零只代表已知為零。
 */
import type { MonthlyPhase2Input, ReportV2Attribution, ReportV2Benchmarks, ReportV2Decisions } from './reportV2Phase2';
import type { MonthlyPhase3Input, ReportV2Risk, ReportV2Stress } from './reportV2Phase3';
import type { ReportV2Actions, ReportV2Changes, ReportV2Evidence, ReportV2Narrative, ReportV2Research } from './reportV2Phase4';

export type ReportV2Severity = 'blocking' | 'review' | 'info';
export type ReportV2Area = 'period' | 'valuation' | 'fx' | 'flows' | 'performance' | 'attribution' | 'benchmark' | 'decision' | 'risk';

export interface ReportV2Issue {
  code: string;
  area: ReportV2Area;
  severity: ReportV2Severity;
  message: string;
  date?: string;
  accountSource?: string;
  amountHKD?: string;
  source?: string;
  recordIds?: string[];
}

export interface ReportV2Period {
  monthKey: string;
  label: string;
  timezone: 'Asia/Hong_Kong';
  /** 含首不含尾：當月一日零時至下月一日零時前。 */
  startAt: string;
  endAt: string;
  startDate: string;
  lastDate: string;
  nextStartDate: string;
  days: number;
}

type Numeric = number | string;

/** 補取月界價格時一併保存的證據；一般快照沒有這些資料。 */
export interface PriceEvidence {
  source: string;
  /** last_trade：開市時段內截止前最後成交；last_close：休市時最近收市。 */
  basis: 'last_trade' | 'last_close';
  /** 價格所屬區間（例如五分鐘線）的結束時間；遲於界線即可能帶入未來價格。 */
  coversUntil?: string | null;
  /** 來源證實截至界線為止，該市場最近一個有交易的當地日期。 */
  lastSessionDate?: string | null;
  /** 收市價如取自個別發佈的報價（而非按日期列出的日線紀錄），記錄來源原本的發佈時間。 */
  publishedAt?: string | null;
}

export interface SnapshotHoldingInput {
  assetId?: string;
  ticker: string;
  name: string;
  assetType: string;
  accountSource: string;
  currency: string;
  quantity: Numeric | null;
  price: Numeric | null;
  marketValueHKD?: Numeric | null;
  averageCost?: Numeric | null;
  priceAsOf?: string | null;
  priceEvidence?: PriceEvidence | null;
  isLiability?: boolean;
  /** 合約、槓桿倍數等識別；代號相同而識別不同者不可合併。 */
  instrumentId?: string | null;
}

export interface SnapshotInput {
  id: string;
  date: string;
  /** 實際估值時間（附時區）。 */
  valuationAt: string | null;
  fxRates: Record<string, Numeric> | null;
  fxSource?: string;
  /** 各幣別匯率本身的報價時間；沒有保存即為不詳。 */
  fxAsOf?: Record<string, string | null> | null;
  storedTotalHKD?: Numeric | null;
  missingAssetCount?: number | null;
  fallbackAssetCount?: number | null;
  /** 已證實包含在此估值內的資金事件。 */
  includedFlowEventIds?: string[];
  holdings: SnapshotHoldingInput[];
}

export type FlowClassification =
  | 'external'
  | 'internal_transfer'
  | 'fee'
  | 'borrowing'
  | 'income'
  | 'valuation_adjustment';

export interface CashFlowRecord {
  id: string;
  /** 來源名稱，例如資金流水帳或加密管理中心。 */
  source: string;
  /** 原始事件識別碼；同一事件的副本須相同。 */
  eventId: string;
  accountSource: string;
  type: string;
  amount: Numeric | null;
  currency: string;
  date: string | null;
  effectiveAt?: string | null;
  recordedAt?: string | null;
  classification?: FlowClassification | null;
  transferGroupId?: string | null;
  fxRateToHKD?: Numeric | null;
  /** 入帳匯率的憑證來源及報價日期。 */
  fxRateSource?: string | null;
  fxRateDate?: string | null;
  /** 收益屬股息或利息；沒有註明即列為未分類。 */
  incomeKind?: IncomeKind | null;
  /** 派息所屬資產的代號。 */
  incomeTicker?: string | null;
}

export type IncomeKind = 'dividend' | 'interest';

export interface SnapshotFlowRecord {
  date: string;
  snapshotId: string;
  netExternalFlowHKD: Numeric | null;
  /** default_zero：舊快照沒有保存流水狀態，零值不能證明沒有入金。 */
  status: 'default_zero' | 'ledger_recorded' | 'unavailable';
}

/** 每日快照附帶的上一日流水紀錄。 */
export interface SnapshotFlowCapture {
  date: string;
  status: 'ledger_recorded' | 'unavailable';
  netExternalFlowHKD: number | null;
  recordCount: number;
  digest: string | null;
  /** 每筆實際採用的匯率及來源，供日後與月報核對。 */
  rates?: Array<{ id: string; fxRate: string | null; fxSource: ReportV2Flow['fxSource'] }>;
}

/** 確認當刻所見的流水、匯率及港元金額，供日後查對。 */
export interface FlowConfirmationEvidence {
  netExternalHKD: string;
  records: Array<Pick<ReportV2Flow, 'id' | 'date' | 'effectiveAt' | 'classification' | 'amountLocal' | 'currency' | 'fxRate' | 'fxSource' | 'fxEvidence' | 'amountHKD'>>;
}

export interface FlowConfirmation {
  accountSource: string;
  digest: string;
  confirmedAt: string;
  evidence?: FlowConfirmationEvidence;
  /** 一經記錄失效，即使資料改回原樣亦須重新確認。 */
  invalidatedAt?: string;
}

/** 失效的確認連同當時證據及改動後的情況，一併保留。 */
export interface InvalidatedConfirmation extends FlowConfirmation {
  invalidatedAt: string;
  current: FlowConfirmationEvidence;
}

export interface FlowReviewHistoryEntry {
  version: number;
  at: string;
  action: 'annotate' | 'confirm' | 'unconfirm' | 'invalidate';
  accountSource?: string;
  recordId?: string;
  before?: FlowAnnotation | null;
  after?: FlowAnnotation | null;
  /** 本次建立或取消的確認。 */
  confirmation?: FlowConfirmation | null;
  invalidated: InvalidatedConfirmation[];
}

/** 第二及第三階段的輸入全部選填；沒有提供時，只作較早階段的計算。 */
export interface MonthlyFactsInput extends MonthlyPhase2Input, MonthlyPhase3Input {
  monthKey: string;
  generatedAt: string;
  opening: SnapshotInput | null;
  closing: SnapshotInput | null;
  /** 期內其他估值，用於入金前後的分段回報。 */
  valuations?: SnapshotInput[];
  cashFlows: CashFlowRecord[];
  snapshotFlows?: SnapshotFlowRecord[];
  /** 各日曆日已保存的匯率（一單位原幣等於多少港元）。 */
  fxRatesByDate?: Record<string, Record<string, Numeric> | null | undefined>;
  confirmations?: FlowConfirmation[];
}

export interface ReportV2HoldingSource {
  accountSource: string;
  quantity: string;
  valueLocal: string;
  valueHKD: string | null;
}

export interface ReportV2Holding {
  key: string;
  ticker: string;
  name: string;
  assetType: string;
  currency: string;
  quantity: string;
  price: string | null;
  valueLocal: string;
  valueHKD: string | null;
  /** 佔正值資產的比例。 */
  shareOfAssets: string | null;
  /** 佔淨資產的比例；淨資產非正時為 null。 */
  shareOfNet: string | null;
  rawRowCount: number;
  priceAsOf: string | null;
  accounts: ReportV2HoldingSource[];
}

export interface ReportV2Liability {
  kind: 'borrowing' | 'negative_cash' | 'other_negative';
  name: string;
  accountSource: string;
  currency: string;
  valueLocal: string;
  valueHKD: string | null;
}

export interface ReportV2Balance {
  snapshotId: string;
  snapshotDate: string;
  valuationAt: string | null;
  boundaryAt: string;
  /** 正數代表估值遲於月份界線。 */
  offsetMinutes: number | null;
  aligned: boolean;
  alignmentReasons: string[];
  complete: boolean;
  positiveAssetsHKD: string | null;
  borrowingHKD: string | null;
  negativeCashHKD: string | null;
  otherNegativeHKD: string | null;
  liabilitiesHKD: string | null;
  netAssetsHKD: string | null;
  fxRates: Record<string, string>;
  fxSource: string;
  rawRowCount: number;
  mergedRowCount: number;
  pricing: Array<{ market: string; count: number; earliest: string | null; latest: string | null; unknownCount: number }>;
}

export interface ReportV2Allocation {
  assetType: string;
  valueHKD: string;
  share: string;
}

export interface ReportV2Flow {
  id: string;
  eventId: string;
  source: string;
  accountSource: string;
  date: string;
  effectiveAt: string | null;
  classification: FlowClassification;
  amountLocal: string;
  currency: string;
  fxRate: string | null;
  fxSource: 'fixed_hkd' | 'record' | 'snapshot_of_date' | 'missing';
  /** 入帳匯率的憑證；只在紀錄或註明有填寫時出現。 */
  fxEvidence?: { source: string | null; date: string | null };
  amountHKD: string | null;
  inCalendarMonth: boolean;
  /** 是否落在兩次估值之間，因而須從損益扣除。 */
  inValuationWindow: boolean | null;
}

export interface ReportV2ReconciliationDay {
  date: string;
  accountSources: string[];
  ledgerHKD: string;
  snapshotHKD: string;
  snapshotStatus: SnapshotFlowRecord['status'] | 'no_snapshot';
  differenceHKD: string;
  recordIds: string[];
}

export type FlowStatus = 'verified' | 'needs_review' | 'stale' | 'unverified';

export interface ReportV2Flows {
  status: FlowStatus;
  /** 自然月外部淨入金。 */
  calendarNetExternalHKD: string | null;
  /** 兩次估值之間的外部淨入金，用於計算損益。 */
  windowNetExternalHKD: string | null;
  snapshotRecordedHKD: string;
  differenceHKD: string | null;
  differenceReason: string | null;
  internalTransferCount: number;
  internalTransferFeesHKD: string;
  /** 估值時已轉出而未到帳的內部轉帳；快照沒有包括，計算損益時補回。 */
  openingTransitHKD?: string | null;
  closingTransitHKD?: string | null;
  duplicateRecordCount: number;
  requiredAccounts: string[];
  confirmedAccounts: string[];
  digestByAccount: Record<string, string>;
  entries: ReportV2Flow[];
  days: ReportV2ReconciliationDay[];
}

export type ReturnMethod = 'time_weighted' | 'time_weighted_daily' | 'modified_dietz' | 'money_weighted';

export interface ReportV2Return {
  value: string | null;
  method: ReturnMethod | null;
  startAt: string | null;
  endAt: string | null;
  denominatorHKD: string | null;
  reasons: string[];
  notes: string[];
}

export interface ReportV2Performance {
  assetChangeHKD: string | null;
  assetChangeRatio: string | null;
  assetChangeReasons: string[];
  investmentResultHKD: string | null;
  investmentResultReasons: string[];
  /** 兩次實際估值之間的回報。 */
  snapshotPeriod: ReportV2Return;
  /** 以修正迪茨法估算的自然月回報。 */
  estimatedMonth: ReportV2Return;
  /** 兩端對齊、流水核實及分段估值齊備時才有值。 */
  formalMonth: ReportV2Return;
  /** 個人資金加權的期間回報，不作年化。 */
  moneyWeighted: ReportV2Return;
  /** 流水未核實時的情境估算，不可視為正式結果。 */
  scenario: null | {
    assumption: string;
    netExternalFlowHKD: string;
    investmentResultHKD: string;
    estimatedReturn: string | null;
    excludedRecordIds: string[];
  };
}

export interface ReportFactsV2 {
  schemaVersion: 2;
  algorithmVersion: string;
  policyVersion: string | null;
  revision: number | null;
  generatedAt: string;
  period: ReportV2Period;
  inputs: {
    openingSnapshotId: string | null;
    closingSnapshotId: string | null;
    valuationSnapshotIds: string[];
    flowRecordIds: string[];
    tradeIds?: string[];
    inputDigest: string;
    /** 證據、研究及追蹤項目的摘要；較早版本沒有此欄。 */
    contextDigest?: string;
  };
  balances: { opening: ReportV2Balance | null; closing: ReportV2Balance | null };
  holdings: ReportV2Holding[];
  liabilities: ReportV2Liability[];
  allocation: ReportV2Allocation[];
  flows: ReportV2Flows;
  performance: ReportV2Performance;
  /** 第二階段；沒有提供買賣紀錄時為 null。舊版報告沒有 decisions 欄。 */
  attribution: ReportV2Attribution | null;
  benchmarks: ReportV2Benchmarks | null;
  decisions?: ReportV2Decisions | null;
  /** 第三階段；較早版本的報告沒有 risk 欄，stress 為 null。 */
  risk?: ReportV2Risk | null;
  stress: ReportV2Stress | null;
  /** 第四階段；較早版本的報告固定為 null，其餘欄位不存在。 */
  evidence: ReportV2Evidence | null;
  actions: ReportV2Actions | null;
  research?: ReportV2Research | null;
  narrative?: ReportV2Narrative | null;
  /** 與上一版的差異；第一版為 null。 */
  changes?: ReportV2Changes | null;
  quality: {
    valuation: 'ok' | 'partial' | 'unavailable';
    alignment: 'aligned' | 'deviated' | 'unknown';
    flows: FlowStatus;
    issues: ReportV2Issue[];
  };
  counts: { rawRows: number; mergedHoldings: number; liabilities: number; accounts: number; cashFlows: number };
}

/** 對原始流水的補充註明；不會改寫原始紀錄。 */
export interface FlowAnnotation {
  classification?: FlowClassification | null;
  effectiveAt?: string | null;
  transferGroupId?: string | null;
  fxRateToHKD?: string | null;
  /** 補充入帳匯率時的憑證來源及報價日期。 */
  fxRateSource?: string | null;
  fxRateDate?: string | null;
  /** 只供原始紀錄沒有金額時補充（例如實物轉入轉出當時的港元價值）。 */
  amountHKD?: string | null;
  incomeKind?: IncomeKind | null;
  incomeTicker?: string | null;
}

export interface MonthlyFlowReview {
  monthKey: string;
  version: number;
  annotations: Record<string, FlowAnnotation>;
  confirmations: FlowConfirmation[];
}

/** 核對面板所需資料。 */
export interface MonthlyFlowReviewView {
  monthKey: string;
  label: string;
  review: MonthlyFlowReview;
  facts: ReportFactsV2;
  records: Array<CashFlowRecord & { note?: string; annotated: boolean; inheritedAnnotation?: FlowAnnotation }>;
  /** 由新至舊；只增不改。 */
  history?: FlowReviewHistoryEntry[];
  /** 最新一份已保存的月報，以及它是否已落後於現時資料。 */
  latestReportRevision?: number | null;
  reportOutdated?: boolean;
}
