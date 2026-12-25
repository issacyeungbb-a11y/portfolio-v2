import type { PolicyPortfolio, SwitchLink, TradeInput, TradeRationale } from './reportV2Phase2';

/** 成交之前登記的理由；成交入帳後可與該宗成交連結，並保留原本的登記時間。 */
export interface TradePlan { id: string; ticker: string; side: 'buy' | 'sell'; reason: string; invalidation?: string; recordedAt: string }
export interface PolicySettings { version: number; policies: PolicyPortfolio[] }
export interface DecisionSettings { version: number; plans: TradePlan[]; switchLinks: SwitchLink[]; rationales: TradeRationale[] }
export interface ReportSettingsView {
  monthKey: string;
  policy: PolicySettings;
  decisions: DecisionSettings;
  /** 仍在追蹤範圍內的成交，由新至舊。 */
  trades: Array<Pick<TradeInput, 'id' | 'side' | 'date' | 'ticker' | 'name' | 'quantity' | 'price' | 'currency'>>;
}
export type ReportSettingsChange =
  | { action: 'policy-add'; policy: Pick<PolicyPortfolio, 'effectiveFrom' | 'rebalance' | 'components' | 'note'> }
  | { action: 'plan-add'; ticker: string; side: 'buy' | 'sell'; reason: string; invalidation?: string }
  | { action: 'rationale-set'; tradeId: string; planId?: string; reason?: string; invalidation?: string }
  | { action: 'switch-link'; sellTradeIds: string[]; buyTradeIds: string[] }
  | { action: 'switch-unlink'; linkId: string };
