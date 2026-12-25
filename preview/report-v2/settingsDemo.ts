import { addPolicy, changeDecisions } from '../../src/lib/reportV2/settings.js';
import type { ReportSettingsChange, ReportSettingsView } from '../../src/types/reportV2Settings';
import { decisionScenario } from './phase2Scenarios';

const scenario = decisionScenario();
export const demoSettingsView: ReportSettingsView = {
  monthKey: scenario.monthKey,
  policy: { version: 1, policies: scenario.policies! },
  decisions: { version: 1, plans: [], switchLinks: scenario.switchLinks!, rationales: scenario.rationales! },
  trades: scenario.trades!.map(({ id, side, date, ticker, name, quantity, price, currency }) => ({ id, side, date, ticker, name, quantity, price, currency }))
    .sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '')),
};
/** 直接使用正式流程的規則函數。 */
export const applySettingsChange = (view: ReportSettingsView, change: ReportSettingsChange, now: number): ReportSettingsView => (change.action === 'policy-add'
  ? { ...view, policy: addPolicy(view.policy, change.policy, now) }
  : { ...view, decisions: changeDecisions(view.decisions, change, scenario.trades!, now) });
