import type { AavePosition, AssetRiskProfile, DefencePolicy, FundComposition, LoanTerm, RiskInstrument, RiskRule, RiskSettings, RiskTheme, StressScenario } from './reportV2Phase3';
import type { ActionUpdate, ResearchRecord, ResearchSettings, TrackedAction, UserAction } from './reportV2Phase4';
import type { DecisionPlan, PolicyPortfolio, SwitchLink, TradeInput, TradeRationale } from './reportV2Phase2';

/** 成交之前登記的理由；成交入帳後可與該宗成交連結，並保留原本的登記時間。 */
export interface TradePlan { assessment?: DecisionPlan; id: string; ticker: string; side: 'buy' | 'sell'; reason: string; invalidation?: string; recordedAt: string }
export interface PolicySettings { version: number; policies: PolicyPortfolio[] }
export interface DecisionSettings { version: number; plans: TradePlan[]; switchLinks: SwitchLink[]; rationales: TradeRationale[] }
export interface ReportSettingsView {
  monthKey: string;
  policy: PolicySettings;
  decisions: DecisionSettings;
  risk: RiskSettings;
  research: ResearchSettings;
  /** 所選月份最新月報的跟進項目；未有新版月報時為空。 */
  tracked: Array<Pick<TrackedAction, 'id' | 'kind' | 'text' | 'status'> & { conflict?: string }>;
  /** 期末持倉及其現行主題分類，供設定表格選擇。 */
  instruments: Array<RiskInstrument & { name: string; themes: RiskTheme[]; classified: boolean }>;
  /** 仍在追蹤範圍內的成交，由新至舊。 */
  trades: Array<Pick<TradeInput, 'id' | 'side' | 'date' | 'ticker' | 'name' | 'quantity' | 'price' | 'currency'>>;
}
export type ReportSettingsChange =
  | { action: 'policy-add'; policy: Pick<PolicyPortfolio, 'effectiveFrom' | 'rebalance' | 'components' | 'note'> }
  | { action: 'plan-add'; assessment?: DecisionPlan; ticker: string; side: 'buy' | 'sell'; reason: string; invalidation?: string }
  | { action: 'rationale-set'; tradeId: string; planId?: string; reason?: string; invalidation?: string }
  | { action: 'switch-link'; sellTradeIds: string[]; buyTradeIds: string[] }
  | { action: 'switch-unlink'; linkId: string }
  | { action: 'risk-profile-set'; profile: AssetRiskProfile }
  | { action: 'risk-fund-add'; fund: Omit<FundComposition, 'id'> }
  | { action: 'risk-loan-add'; loan: Omit<LoanTerm, 'id'> & { id?: string } }
  | { action: 'risk-aave-add'; position: Omit<AavePosition, 'id'> }
  | { action: 'risk-scenario-set'; scenario: Pick<StressScenario, 'name' | 'shocks'> }
  | { action: 'risk-scenario-remove'; scenarioId: string }
  | { action: 'risk-rule-add'; rule: Partial<Omit<RiskRule, 'version' | 'recordedAt'>> }
  | { action: 'risk-defence-add'; policy: Omit<DefencePolicy, 'version' | 'recordedAt'> }
  | { action: 'research-add'; record: Omit<ResearchRecord, 'id' | 'recordedAt'> }
  | { action: 'research-remove'; recordId: string }
  | ({ action: 'action-update' } & Pick<ActionUpdate, 'actionId' | 'status' | 'outcome' | 'evidence'>)
  | ({ action: 'action-add' } & Pick<UserAction, 'text' | 'dueDate'>);
