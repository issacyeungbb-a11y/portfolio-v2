import type { RiskComparator, RiskDenominator, RiskMetric } from './reportV2Phase3';

export type MacroScope = 'rates_growth' | 'fx_flows' | 'ai' | 'crypto';
export type EvidenceScope = MacroScope | 'company';
/** 發佈時間的根據：來源列明時間、來源只列日期、按官方發佈時間表推算、系統內已保存的紀錄。 */
export type PublicationBasis = 'stated_time' | 'stated_date' | 'release_schedule' | 'vintage_date' | 'internal_record';

/** 來源交回的一項資料，尚未按截止時間篩選。 */
export interface RawEvidence {
  scope: EvidenceScope;
  title: string;
  /** 統計所屬期，例如「2026-10」或觀察日期。 */
  period: string | null;
  /** 首次公開時間。只有日期時，以當地該日結束作準。 */
  publishedAt: string | null;
  publicationBasis: PublicationBasis;
  value: string | null;
  previous: string | null;
  unit: string | null;
  sourceName: string;
  /** 系統內紀錄沒有外部連結。 */
  sourceUrl: string | null;
  retrievedAt: string;
}
export interface EvidenceItem extends RawEvidence { id: string; publishedAt: string; holdings: string[] }
export type AttemptOutcome = 'ok' | 'empty' | 'temporary' | 'quota' | 'failed' | 'budget';
export interface SourceAttempt { source: string; role: 'primary' | 'backup'; scopes: MacroScope[]; attempt: number; outcome: AttemptOutcome; at: string; usable: number }
export interface ScopeStatus { scope: MacroScope; status: 'available' | 'missing'; reasons: string[] }
export interface ReportV2Evidence {
  status: 'available' | 'partial' | 'unavailable';
  /** 搜尋範圍：報告所屬自然月，不包括截止時間當刻。 */
  startAt: string;
  cutoffAt: string;
  queryVersion: string;
  items: EvidenceItem[];
  /** 截止後才公佈；只供讀者參考，不可用作解釋當時決定，亦不送往模型。 */
  supplements: EvidenceItem[];
  scopes: ScopeStatus[];
  attempts: SourceAttempt[];
  /** 未獲採用的數量，按原因分類。 */
  rejected: Record<string, number>;
}

export type ActionStatus = 'pending' | 'triggered' | 'handled' | 'expired' | 'insufficient';
export type ActionKind = 'rule' | 'data' | 'macro' | 'suggestion' | 'user';
export interface ActionThreshold { ruleId: string; value: string; comparator: RiskComparator; version: number; effectiveFrom: string; reason: string; text: string; metric?: RiskMetric; denominator?: RiskDenominator | null }
export interface TrackedAction {
  id: string;
  kind: ActionKind;
  /** 首次列出時的原文，其後不改寫。 */
  text: string;
  /** 按本月有效門檻或現況寫成的文字；與原文相同時不保存。顯示及引用一律經 actionText 讀取。 */
  currentText?: string;
  firstMonth: string;
  /** 連續未解決的月數，包括本月。 */
  months: number;
  status: ActionStatus;
  observed: string | null;
  threshold: ActionThreshold | null;
  /** 使用者已批准的門檻變更，保留原值、理由及日期。 */
  thresholdChange: { from: ActionThreshold; to: ActionThreshold } | null;
  release: string | null;
  dueDate: string | null;
  outcome: string | null;
  blocker: string | null;
  evidence: string[];
  /** 使用者自行註明的結果；內容不送往模型。 */
  confirmation: { status: ActionStatus; outcome: string; evidence: string | null; recordedAt: string } | null;
}
export interface ReportV2Actions {
  /** 上月紀錄：有保存、沒有上月月報，或舊版沒有保存。 */
  history: 'available' | 'missing' | 'not_saved';
  previousMonth: string | null;
  previousReportId: string | null;
  items: TrackedAction[];
}
/** 使用者在月報內註明的結果或自行新增的跟進項目。 */
export interface ActionUpdate { id: string; actionId: string; monthKey: string; status: 'handled' | 'expired' | 'reopened'; outcome: string; evidence: string | null; recordedAt: string }
export interface UserAction { id: string; monthKey: string; text: string; dueDate: string | null; recordedAt: string }

export type ResearchView = 'opportunity' | 'weakening';
/** 每股盈利、每股自由現金流、每股收入，或數碼資產的網絡價值除以供應量。 */
export type ResearchBasis = 'earnings' | 'cash_flow' | 'revenue' | 'network_value';
export type ScenarioName = 'bear' | 'base' | 'bull';
export interface ResearchMetric { name: string; value: string; previous: string | null; unit: string | null }
export interface ResearchScenario {
  /** 每年增長率，可為負數。數碼資產不適用。 */
  growth: string | null;
  /** 倍數；數碼資產不適用。 */
  multiple: string | null;
  /** 股數每年變動；正數代表攤薄。 */
  dilution: string | null;
  /** 只供數碼資產：假設的網絡價值及屆時供應量。 */
  networkValue: string | null;
  supply: string | null;
}
export interface ResearchRecord {
  id: string;
  ticker: string;
  assetType: string;
  currency: string;
  view: ResearchView;
  report: { period: string; publishedAt: string; source: string; url: string | null };
  metrics: ResearchMetric[];
  basis: ResearchBasis;
  /** 選用收入或網絡價值作基礎的理由。 */
  basisReason: string | null;
  /** 估值基礎的全公司金額及攤薄股數（單位相同）；數碼資產不適用。 */
  baseAmount: string | null;
  dilutedShares: string | null;
  years: 3 | 4 | 5;
  scenarios: Record<ScenarioName, ResearchScenario>;
  catalysts: string[];
  counterEvidence: string[];
  recordedAt: string;
}
export interface ResearchSettings { version: number; records: ResearchRecord[]; updates: ActionUpdate[]; actions: UserAction[] }
export interface ResearchScenarioResult { name: ScenarioName; valuePerUnit: string; difference: string; impactHKD: string }
export interface ResearchResult {
  key: string;
  name: string;
  ticker: string;
  currency: string;
  assetType: string;
  view: ResearchView;
  labels: Array<'valuation_gap' | 'largest_catalyst' | 'largest_permanent_loss'>;
  price: string;
  valueHKD: string;
  evidenceId: string;
  record: ResearchRecord;
  perUnit: string | null;
  scenarios: ResearchScenarioResult[];
}
export interface ReportV2Research {
  opportunities: ResearchResult[];
  weakening: ResearchResult[];
  /** 未獲採用的研究紀錄及原因。 */
  excluded: Array<{ ticker: string; reasons: string[] }>;
}

export type NarrativeField = 'summary' | 'changes' | 'health' | 'observations' | 'actions';
export interface NarrativeItem { text: string; factIds: string[]; evidenceIds: string[] }
export type Narrative = Record<NarrativeField, NarrativeItem[]>;
export interface ReportV2Narrative {
  status: 'validated' | 'plain' | 'rejected' | 'timeout' | 'failed';
  attempts: number;
  /** 未獲採用的原因代碼；不保存被拒絕的內容。 */
  problems: string[];
  content: Narrative | null;
}
export interface ReportV2Changes {
  previousId: string;
  previousRevision: number;
  reasons: string[];
  lines: Array<{ id: string; label: string; before: string; after: string }>;
  omitted: number;
}
