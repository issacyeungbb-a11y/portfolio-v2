/**
 * 投資月報 2.0 第二階段：損益歸因、比較基準及交易檢討。
 * 金額、匯率及比率一律為十進位字串；null 代表未有資料並附原因碼，零只代表已知為零。
 */
type Numeric = number | string;

/* ---------- 輸入 ---------- */

/** 成交的結算去向；沒有列明時，按成交幣別在同一帳戶以現金結算。 */
export interface TradeSettlement {
  accountSource: string;
  currency: string;
  /** 帳目實際入帳的金額：買入為負，賣出為正。 */
  amount: Numeric | null;
  /** 以另一項持倉（例如穩定幣）結算時的代號。 */
  ticker?: string;
}

interface InstrumentRef {
  ticker: string;
  assetType: string;
  currency: string;
  /** 合約、槓桿倍數等識別；代號相同而識別不同者不可合併。 */
  instrumentId?: string | null;
}

export interface TradeInput extends InstrumentRef {
  id: string;
  source: string;
  /** 同一宗成交的副本須相同；沒有填寫即以來源及編號識別。 */
  eventId?: string | null;
  name?: string;
  accountSource: string;
  side: 'buy' | 'sell';
  quantity: Numeric | null;
  /** 未扣費成交價，以成交幣別計。 */
  price: Numeric | null;
  /** 費用及稅項，以成交幣別計；null 代表不詳，不當作零。 */
  fees: Numeric | null;
  /** 持倉的計價幣別；與成交幣別不同時須填寫。 */
  positionCurrency?: string | null;
  date: string | null;
  executedAt?: string | null;
  recordedAt?: string | null;
  changedAt?: string | null;
  fxRateToHKD?: Numeric | null;
  settlement?: TradeSettlement | null;
}

/** 不經買賣的持倉增減。 */
export interface PositionMoveInput extends InstrumentRef {
  id: string;
  source: string;
  /** 與資金流水帳對應的事件編號；外部實物轉移的公允值取自該筆流水。 */
  eventId?: string | null;
  name?: string;
  accountSource: string;
  kind: 'external_transfer' | 'internal_transfer' | 'reward' | 'manual_adjustment' | 'position_created';
  /** 轉入為正，轉出為負。 */
  quantity: Numeric | null;
  date: string | null;
  effectiveAt?: string | null;
  recordedAt?: string | null;
}

export interface CorporateActionInput extends InstrumentRef {
  id: string;
  kind: 'split' | 'cash_dividend';
  /** 除權或除息日（市場當地日期）。 */
  exDate: string;
  /** 一股變為多少股。 */
  ratio?: Numeric | null;
  /** 每股派息，以持倉幣別及派息當時的股數計。 */
  amountPerShare?: Numeric | null;
  source: string;
}

/** 來源已查核某證券在一段期間內的全部派息及拆股；沒有涵蓋即為不詳，不等於沒有派息。 */
export interface CorporateActionCoverage extends InstrumentRef {
  from: string;
  through: string;
  source: string;
}

/** 某證券某交易日的收市價，按當日實際股數計，不作拆股或派息調整。 */
export interface PriceHistoryPoint extends InstrumentRef {
  date: string;
  price: Numeric | null;
  source: string;
  /** 全天候資產的實際報價時間；沒有即不能證明與期末估值同時。 */
  asOf?: string | null;
}

export type BenchmarkKey = 'sp500' | 'nasdaq100' | 'bitcoin';
export type BenchmarkKind = 'total_return_index' | 'adjusted_fund_proxy' | 'spot' | 'price_index';

export interface BenchmarkSeriesInput {
  key: BenchmarkKey;
  kind: BenchmarkKind;
  symbol: string;
  source: string;
  currency: string;
  /** 基金代理基準必須證明價格已計入派息及拆股。 */
  adjustedFor?: Array<'dividend' | 'split'>;
  retrievedAt?: string | null;
  /** 指數及基金按市場當地交易日列示收市值；現貨須附報價時刻。 */
  points: Array<{ date: string; value: Numeric | null; at?: string | null }>;
}

export type PolicyComponentKey = BenchmarkKey | 'cash_hkd' | 'cash_usd';
export type RebalanceFrequency = 'none' | 'monthly' | 'quarterly' | 'yearly';

export interface PolicyPortfolio {
  version: number;
  /** 由哪一日起適用；不可追溯至確認之前。 */
  effectiveFrom: string;
  confirmedAt: string;
  rebalance: RebalanceFrequency;
  /** 比重合計必須為一（即百分之一百）。 */
  components: Array<{ key: PolicyComponentKey; weight: Numeric }>;
  note?: string;
}

/** 由使用者預先連結的換倉；系統不會自行配對。 */
export interface SwitchLink {
  id: string;
  sellTradeIds: string[];
  buyTradeIds: string[];
  linkedAt: string;
}

/** 使用者自行填寫的交易理由；登記時間由系統記錄，用以分辨事前與事後。 */
export interface DecisionPlan {
  currency: string;
  metric?: string;
  actual?: string;
  required?: string;
  comparison?: 'gte' | 'lte';
  fair?: string;
  future?: string;
  years?: '3' | '4' | '5';
  hurdle?: string;
  maxPercent?: string;
  limit?: string;
}

export interface TradeRationale {
  assessment?: DecisionPlan;
  planTicker?: string;
  planSide?: 'buy' | 'sell';
  tradeId: string;
  reason: string;
  /** 出現甚麼情況即代表判斷有誤。 */
  invalidation?: string;
  recordedAt: string;
}

export interface MonthlyPhase2Input {
  trades?: TradeInput[];
  positionMoves?: PositionMoveInput[];
  corporateActions?: CorporateActionInput[];
  corporateActionCoverage?: CorporateActionCoverage[];
  priceHistory?: PriceHistoryPoint[];
  benchmarkSeries?: BenchmarkSeriesInput[];
  policies?: PolicyPortfolio[];
  switchLinks?: SwitchLink[];
  rationales?: TradeRationale[];
}

/* ---------- 一、損益歸因 ---------- */

/** 一個批次類別的貢獻；net＝價格＋匯率−費用。 */
export interface AttributionPart {
  priceHKD: string;
  fxHKD: string;
  feesHKD: string;
  netHKD: string;
}

export type AssetTradeStatus = 'held' | 'new' | 'added' | 'reduced' | 'closed' | 'round_trip' | 'distribution_only';

export interface ReportV2AssetAttribution {
  key: string;
  ticker: string;
  name: string;
  assetType: string;
  currency: string;
  status: AssetTradeStatus;
  /** full：逐筆歸因；value_only：只有市值變化；provisional：組合總損益未能核實，單項結果不作準。 */
  level: 'full' | 'value_only' | 'provisional';
  openingQuantity: string;
  closingQuantity: string;
  openingValueHKD: string | null;
  closingValueHKD: string | null;
  valueChangeHKD: string | null;
  purchasesHKD: string | null;
  salesHKD: string | null;
  distributionsHKD: string | null;
  feesHKD: string | null;
  netTransferHKD: string | null;
  resultHKD: string | null;
  /** 組合總損益未核實時的情境數字，不可視為正式結果。 */
  provisionalHKD: string | null;
  parts: null | { original: AttributionPart; added: AttributionPart; reduced: AttributionPart; closed: AttributionPart; rewardsHKD: string };
  /** 資料不足時，以兩端均持有的數量估算價格影響；不計入歸因。 */
  estimatedPriceEffectHKD: string | null;
  accounts: Array<{ accountSource: string; openingQuantity: string; closingQuantity: string; resultHKD: string | null }>;
  tradeIds: string[];
  reasons: string[];
  notes: string[];
}

export type AttributionLineKey =
  | 'original' | 'added' | 'reduced' | 'closed' | 'fx' | 'dividend' | 'interest' | 'fees' | 'income_unclassified' | 'rewards';

export interface ReportV2AttributionLine {
  key: AttributionLineKey;
  /** 四個批次類別只計價格影響，匯率及費用另列，各行相加即為已解釋的損益。 */
  amountHKD: string | null;
  /** 只適用於批次類別：計入該批匯率影響並扣除費用後的淨損益。 */
  netHKD?: string;
  /** 分項；合計等於本項金額。 */
  parts?: Array<{ key: string; amountHKD: string }>;
  reasons: string[];
}

export interface UnallocatedCause {
  code: string;
  amountHKD: string;
  accountSource?: string;
  ticker?: string;
  recordIds?: string[];
}

export interface ReportV2Attribution {
  /** reconciled：未分配為零；partial：已與總損益核對但有未分配項；not_reconciled：總損益未能核實。 */
  status: 'reconciled' | 'partial' | 'not_reconciled';
  /** 賣出時先扣期初持倉，再按買入先後扣減。 */
  lotMethod: 'fifo_opening_first';
  totalHKD: string | null;
  explainedHKD: string | null;
  unallocatedHKD: string | null;
  lines: ReportV2AttributionLine[];
  unallocatedCauses: UnallocatedCause[];
  assets: ReportV2AssetAttribution[];
  topContributors: string[];
  topDetractors: string[];
  unresolvedCount: number;
  tradeCount: number;
  reasons: string[];
}

/* ---------- 二、比較基準 ---------- */

export interface BenchmarkLevel { date: string; asOf: string; value: string; fxRate: string }

export interface ReportV2BenchmarkEntry {
  key: BenchmarkKey;
  status: 'available' | 'unavailable';
  kind: BenchmarkKind | null;
  symbol: string | null;
  source: string | null;
  currency: string | null;
  retrievedAt: string | null;
  start: BenchmarkLevel | null;
  end: BenchmarkLevel | null;
  /** 以港元計的同期回報。 */
  returnHKD: string | null;
  returnLocal: string | null;
  portfolioReturn: string | null;
  /** 組合回報減基準回報；一等於一百個百分點。兩邊價格時間不同時一律留空，只分別列示。 */
  difference: string | null;
  method: 'point_to_point' | 'same_flows_modified_dietz' | null;
  reasons: string[];
  notes: string[];
}

export interface ReportV2HoldBenchmark {
  status: 'available' | 'unavailable';
  actualReturn: string | null;
  holdReturn: string | null;
  difference: string | null;
  actualEndHKD: string | null;
  holdEndHKD: string | null;
  differenceHKD: string | null;
  /** 令兩者出現差距的各項已成交資產。 */
  contributions: Array<{ key: string; ticker: string; name: string; differenceHKD: string }>;
  /** 已清倉資產只有較早價格可用時，列明實際日期；此時不計算差距。 */
  earlierPrices?: Array<{ ticker: string; name: string; date: string }>;
  reasons: string[];
  notes: string[];
}

export interface ReportV2PolicyBenchmark {
  status: 'available' | 'unavailable' | 'not_configured';
  version: number | null;
  rebalance: RebalanceFrequency | null;
  anchorDate: string | null;
  components: Array<{ key: PolicyComponentKey; weight: string; returnHKD: string | null; startDate?: string; endDate?: string }>;
  returnHKD: string | null;
  portfolioReturn: string | null;
  difference: string | null;
  method: 'point_to_point' | 'same_flows_modified_dietz' | null;
  reasons: string[];
  notes: string[];
}

export interface ReportV2Benchmarks {
  market: ReportV2BenchmarkEntry[];
  policy: ReportV2PolicyBenchmark;
  hold: ReportV2HoldBenchmark;
  coverage: { available: number; total: number };
}

/* ---------- 三、交易檢討 ---------- */

export type TrackingDays = 30 | 90 | 180 | 365;

export interface TrackingResult {
  days: TrackingDays;
  targetDate: string;
  /** tracking：未到期；unavailable：已到期但資料不足。 */
  status: 'tracking' | 'available' | 'unavailable';
  priceDate: string | null;
  price: string | null;
  /** 該資產由成交至到期的總回報（計入拆股及派息），以原幣及港元計。 */
  assetReturnLocal: string | null;
  assetReturnHKD: string | null;
  /** 買入：扣費後相對成本的損益；賣出：相對繼續持有的得失。以港元計。 */
  effectHKD: string | null;
  reasons: string[];
}

export interface TradeReview {
  /** 僅用於本月評估，不外送。 */
  basis?: {
    day: string; at: number; grossHKD: string; fees: string;
    assetType: string; plan: DecisionPlan | null;
  };
  tradeId: string;
  key: string;
  ticker: string;
  name: string;
  side: 'buy' | 'sell';
  date: string;
  quantity: string;
  price: string;
  currency: string;
  switchId: string | null;
  results: TrackingResult[];
  /** 只列出使用者的紀錄；beforeTrade 為假即屬事後補記，為空即未能確定先後。 */
  rationale: null | { reason: string; invalidation: string | null; recordedAt: string; beforeTrade: boolean | null };
  counterEvidence: string[];
  improvements: string[];
}

export interface SwitchResult {
  days: TrackingDays;
  targetDate: string;
  status: 'tracking' | 'available' | 'unavailable';
  /** 兩邊均以賣出當日的成交總額作相同起始金額。 */
  oldEndHKD: string | null;
  newEndHKD: string | null;
  differenceHKD: string | null;
  /** 差額佔起始金額的比例。 */
  difference: string | null;
  /** 連結在到期之後才登記，可能已知道結果。 */
  linkedLate: boolean;
  reasons: string[];
}

export interface SwitchReview {
  id: string;
  sellTradeIds: string[];
  buyTradeIds: string[];
  sold: string[];
  bought: string[];
  switchDate: string | null;
  linkedAt: string;
  startHKD: string | null;
  results: SwitchResult[];
  reasons: string[];
}

export interface DecisionGrade {
  index: number;
  parts: Array<{ points: number | null; note: string }>;
  total: number | null;
  size: string | null;
  cost: string;
  reversal: boolean;
  prompt?: number;
}
export interface DecisionQuality {
  ready?: true;
  version: 1;
  rows: DecisionGrade[];
  invalid: number;
  omitted: number;
  uncertain: number;
}
export interface ReportV2Decisions {
  quality?: DecisionQuality;
  /** 評估截止時間；其後的價格一律不用。 */
  asOf: string | null;
  trades: TradeReview[];
  switches: SwitchReview[];
  /** 每段期限全部成交的結果分佈，成功、失敗、追蹤中及缺資料一併列出。 */
  summary: Array<{ days: TrackingDays; favourable: number; unfavourable: number; flat: number; tracking: number; unavailable: number }>;
  omittedCount: number;
  /** 資料無效而未能追蹤的成交。 */
  invalidTradeIds: string[];
}
