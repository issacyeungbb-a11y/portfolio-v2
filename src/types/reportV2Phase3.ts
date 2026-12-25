/**
 * 投資月報 2.0 第三階段：穿透風險、壓力測試、防守資金、抵押及警戒線。
 * 金額及比率一律為十進位字串；null 代表未有資料並附原因碼，零只代表已知為零。
 */
import type { AiLayerCode } from './aiCycle';

type Numeric = number | string;

export type RiskTheme = 'ai' | 'semiconductor' | 'crypto' | 'rates' | 'china_tech';
/** 風險敏感度：直接持有、企業業務相關、基金底層、槓桿產品。四者不可互相當作等額風險。 */
export type ExposureKind = 'direct' | 'business' | 'fund' | 'leveraged';

export interface RiskInstrument { ticker: string; assetType: string; currency: string }

/* ---------- 使用者設定（連同歷史另行保存） ---------- */

/** 使用者對單一資產的手動調整；沒有填寫的項目沿用預設。 */
export interface AssetRiskProfile extends RiskInstrument {
  /** 只用於分辨代號相同的現金戶口。 */
  name?: string;
  themes?: Partial<Record<RiskTheme, boolean>>;
  leverage?: 'none' | 'leveraged';
  /** restricted：不可動用的現金；treasury_bill：短期國庫券，須有到期日及是否已抵押。 */
  defence?: { kind: 'restricted' } | { kind: 'treasury_bill'; maturity: string; pledged: boolean };
}

export interface FundConstituent extends RiskInstrument { name?: string; weight: Numeric }
/** 基金已公佈的成分；只可用於公佈日期之後的報告。 */
export interface FundComposition extends RiskInstrument {
  id: string;
  asOf: string;
  publishedAt: string;
  source: string;
  constituents: FundConstituent[];
}

export interface LoanTerm {
  id: string;
  name: string;
  currency: string;
  principal: Numeric;
  /** null 代表已確認沒有固定還款期。 */
  dueDate: string | null;
  asOf: string;
}

/** Aave 帳戶在某一刻的資料；不知道的項目保留為 null，由系統列明缺少甚麼。 */
export interface AavePosition {
  id: string;
  market: string;
  /** 適用模式，例如標準模式或某個高效率模式。 */
  mode: string | null;
  asOf: string | null;
  source: string;
  collaterals: Array<{ ticker: string; quantity: Numeric | null; price: Numeric | null; liquidationThreshold: Numeric | null }>;
  /** 價格以美元計。null 代表借款不詳；空白清單代表已確認沒有借款。 */
  debts: Array<{ ticker: string; quantity: Numeric | null; price: Numeric | null }> | null;
}

export type ShockTarget = ({ kind: 'asset'; name?: string } & RiskInstrument) | { kind: 'theme'; theme: RiskTheme };
export interface StressShock {
  target: ShockTarget;
  /** 假設變幅，例如 -0.3 代表下跌三成。 */
  change: Numeric;
  /** 只供槓桿產品：這個變幅所指的持有期（日）；沒有填寫即不套用。 */
  holdingDays?: number;
}
export interface StressScenario { id: string; name: string; origin: 'demo' | 'user'; shocks: StressShock[] }

export type RiskDenominator = 'net_assets' | 'positive_assets';
export type RiskComparator = '>' | '>=' | '<' | '<=';
export type RiskMetric =
  | { kind: 'largest_holding' }
  | { kind: 'theme'; themes: RiskTheme[] }
  | { kind: 'defence_net' }
  | { kind: 'borrowing' }
  | { kind: 'health_factor' };

interface PolicyVersion {
  version: number;
  effectiveFrom: string;
  recordedAt: string;
  reason: string;
  /** 未確認者只作示例，不會判定為已觸發。 */
  confirmed: boolean;
}
export interface RiskRule extends PolicyVersion {
  ruleId: string;
  metric: RiskMetric;
  /** 健康因子沒有分母。 */
  denominator: RiskDenominator | null;
  comparator: RiskComparator;
  threshold: Numeric;
  release: string;
  /** 由此版本起停用。 */
  retired?: boolean;
}
export type DefenceAsset = 'cash' | 'treasury_bill' | 'stablecoin' | 'bond';
export type DefenceLiability = 'negative_cash' | 'borrowing' | 'other_negative';
export interface DefencePolicy extends PolicyVersion { include: DefenceAsset[]; deduct: DefenceLiability[] }

export interface RiskSettings {
  version: number;
  profiles: AssetRiskProfile[];
  funds: FundComposition[];
  loans: LoanTerm[];
  aave: AavePosition[];
  scenarios: StressScenario[];
  rules: RiskRule[];
  defence: DefencePolicy[];
}

/** 沿用人工智能週期系統的分類結果；none 只在使用者手動指定時出現。 */
export interface AiLayerRecord extends RiskInstrument { layer: AiLayerCode; by: 'default' | 'override' }
export interface RiskInput extends RiskSettings { aiLayers: AiLayerRecord[] }
/** 沒有提供時只作第一、二階段計算。 */
export interface MonthlyPhase3Input { risk?: RiskInput }

/* ---------- 結果 ---------- */

export interface ExposurePart {
  /** null 代表直接持有；否則為母基金代號。 */
  fund: string | null;
  kind: ExposureKind;
  valueHKD: string;
}
/** 穿透後的底層資產；同一資產不論來自直接持有或多隻基金，只列一項。 */
export interface UnderlyingExposure extends RiskInstrument {
  key: string;
  name: string;
  valueHKD: string;
  parts: ExposurePart[];
  themes: RiskTheme[];
  /** 股票及基金如沒有預設或手動分類，列為未分類。 */
  classified: boolean;
  /** 未能按底層資產估算價格變動的原因；null 代表可以。 */
  opaque: 'leveraged' | 'fund_not_expanded' | 'fund_unknown_part' | null;
}
export interface FundLookThrough {
  ticker: string;
  name: string;
  valueHKD: string;
  status: 'expanded' | 'not_expanded';
  reason: string | null;
  source: string | null;
  asOf: string | null;
  publishedAt: string | null;
  coveredWeight: string | null;
  unknownHKD: string;
}
interface Shares { valueHKD: string; shareOfAssets: string | null; shareOfNet: string | null }
export interface ThemeExposure extends Shares { theme: RiskTheme; byKind: Record<ExposureKind, string>; members: string[] }
export interface ThemeOverlap extends Shares { themes: [RiskTheme, RiskTheme]; firstHKD: string; secondHKD: string; intersectionHKD: string }

export interface ReportV2Defence {
  cashHKD: string;
  restrictedCashHKD: string;
  treasuryBillHKD: string;
  pledgedBillHKD: string;
  otherBondHKD: string;
  stablecoinHKD: string;
  negativeCashHKD: string;
  borrowingHKD: string;
  otherNegativeHKD: string;
  policy: { status: 'applied' | 'example' | 'not_configured'; version: number | null; include: DefenceAsset[]; deduct: DefenceLiability[]; netHKD: string | null; reason: string | null };
  loans: Array<{ name: string; currency: string; principal: string; valueHKD: string | null; dueDate: string | null; asOf: string; status: 'dated' | 'open_ended' | 'overdue' }>;
  /** 沒有還款期資料的借貸金額。 */
  undatedBorrowingHKD: string | null;
  loanReasons: string[];
}
export interface AaveResult {
  id: string;
  market: string;
  mode: string | null;
  asOf: string | null;
  source: string;
  status: 'assessed' | 'no_debt' | 'unavailable';
  healthFactor: string | null;
  collateralValue: string | null;
  debtValue: string | null;
  reasons: string[];
}
export interface ReportV2Collateral {
  status: 'no_borrowing' | 'assessed' | 'unavailable';
  borrowingHKD: string;
  /** 沒有對應抵押資料的借貸。 */
  uncoveredHKD: string | null;
  reasons: string[];
  positions: AaveResult[];
}
/** 版本相同而內容不同的紀錄；只作保留，不用作判斷，亦不列為有效門檻。 */
export interface RuleConflict extends Pick<RiskRule, 'version' | 'comparator' | 'denominator' | 'metric' | 'confirmed'> { threshold: string }
export interface RuleResult extends Omit<RiskRule, 'recordedAt'> {
  observed: string | null;
  status: 'triggered' | 'not_triggered' | 'example' | 'unavailable';
  reasons: string[];
  previous: { version: number; threshold: string; comparator: RiskComparator } | null;
  conflict?: RuleConflict;
}

export interface StressItem {
  key: string;
  name: string;
  ticker: string;
  valueHKD: string;
  change: string;
  lossHKD: string;
  held: boolean;
}
export interface StressUncovered { key: string; name: string; ticker: string; valueHKD: string; reason: string }
export interface StressResult {
  id: string;
  name: string;
  origin: 'demo' | 'user';
  shocks: StressShock[];
  status: 'available' | 'unavailable';
  reasons: string[];
  items: StressItem[];
  /** 正數代表損失。 */
  lossHKD: string | null;
  lossShareOfNet: string | null;
  netBeforeHKD: string | null;
  netAfterHKD: string | null;
  availableCashHKD: string | null;
  largest: { name: string; ticker: string; lossHKD: string } | null;
  uncovered: StressUncovered[];
}
export interface ReportV2Risk {
  status: 'available' | 'unavailable';
  settingsVersion: number;
  reasons: string[];
  positiveAssetsHKD: string | null;
  netAssetsHKD: string | null;
  direct: Array<Shares & { assetType: string }>;
  currencies: Array<{ currency: string; valueHKD: string; shareOfAssets: string | null }>;
  funds: FundLookThrough[];
  underlyings: UnderlyingExposure[];
  /** 空倉及其他負值證券；不抵銷主題曝險。 */
  shorts: UnderlyingExposure[];
  themes: ThemeExposure[];
  overlaps: ThemeOverlap[];
  unclassified: { count: number; valueHKD: string };
  byKind: Record<ExposureKind, string>;
  /** 情境所指資產的主題，即使沒有持有，亦可找出相關而未涵蓋的持倉。 */
  targetThemes: Array<{ key: string; themes: RiskTheme[] }>;
  defence: ReportV2Defence;
  collateral: ReportV2Collateral;
  rules: RuleResult[];
}
export interface ReportV2Stress { scenarios: StressResult[] }
