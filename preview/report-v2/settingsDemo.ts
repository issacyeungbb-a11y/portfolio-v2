import { addPolicy, changeDecisions } from '../../src/lib/reportV2/settings.js';
import { changeRiskSettings, RISK_ACTIONS, type RiskSettingsChange } from '../../src/lib/reportV2/riskSettings.js';
import { EMPTY_RESEARCH_SETTINGS } from '../../src/lib/reportV2/phase4.js';
import { changeResearchSettings, RESEARCH_ACTIONS, type ResearchSettingsChange } from '../../src/lib/reportV2/researchSettings.js';
import { EMPTY_RISK_SETTINGS } from '../../src/lib/reportV2/risk.js';
import { themeFinder } from '../../src/lib/reportV2/exposure.js';
import type { ReportSettingsChange, ReportSettingsView } from '../../src/types/reportV2Settings';
import { decisionScenario } from './phase2Scenarios';
import { trackedForSettings } from '../../src/lib/reportV2/presentPhase4.js';
import { conflictDemo, conflictRules } from './phase4Scenarios';

const scenario = decisionScenario();
const instrumentsOf = (profiles: ReportSettingsView['risk']['profiles']) => {
  const themesOf = themeFinder({ profiles, aiLayers: [] });
  return scenario.closing!.holdings.map(({ ticker, name, assetType, currency }) => ({ ticker, name, assetType, currency, ...themesOf({ ticker, name, assetType, currency }) }));
};
export const demoSettingsView: ReportSettingsView = {
  monthKey: scenario.monthKey,
  policy: { version: 1, policies: scenario.policies! },
  decisions: { version: 1, plans: [], switchLinks: scenario.switchLinks!, rationales: scenario.rationales! },
  research: EMPTY_RESEARCH_SETTINGS, tracked: trackedForSettings(conflictDemo().facts),
  // 示範：警戒線由四成改為三成，但沒有另立版本；月報沿用已核准的四成並暫停判斷。
  risk: { ...EMPTY_RISK_SETTINGS, rules: conflictRules }, instruments: instrumentsOf([]),
  trades: scenario.trades!.map(({ id, side, date, ticker, name, quantity, price, currency }) => ({ id, side, date, ticker, name, quantity, price, currency }))
    .sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '')),
};
/** 直接使用正式流程的規則函數。 */
export const applySettingsChange = (view: ReportSettingsView, change: ReportSettingsChange, now: number): ReportSettingsView => {
  if (RISK_ACTIONS.includes(change.action)) {
    const risk = changeRiskSettings(view.risk, change as RiskSettingsChange, now);
    return { ...view, risk, instruments: instrumentsOf(risk.profiles) };
  }
  if (RESEARCH_ACTIONS.includes(change.action)) {
    return { ...view, research: changeResearchSettings(view.research, change as ResearchSettingsChange, { monthKey: view.monthKey, tracked: view.tracked.map((entry) => entry.id) }, now) };
  }
  return change.action === 'policy-add' ? { ...view, policy: addPolicy(view.policy, change.policy, now) } : { ...view, decisions: changeDecisions(view.decisions, change, scenario.trades!, now) };
};
