import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { numeric, reportPortfolioRef, ReportV2Error, type ReportV2Dependencies } from './reportV2Shared.js';
import { classifyAiHolding, sanitizeOverrides } from './aiCycleCore.js';
import { RISK_ACTIONS, changeRiskSettings, type RiskSettingsChange } from '../src/lib/reportV2/riskSettings.js';
import { EMPTY_RESEARCH_SETTINGS } from '../src/lib/reportV2/phase4.js';
import { RESEARCH_ACTIONS, changeResearchSettings, type ResearchSettingsChange } from '../src/lib/reportV2/researchSettings.js';
import { EMPTY_RISK_SETTINGS } from '../src/lib/reportV2/risk.js';
import { addPolicy, changeDecisions, SettingsError, type SettingsChange } from '../src/lib/reportV2/settings.js';
import type { AiLayerRecord, RiskInstrument, RiskSettings } from '../src/types/reportV2Phase3';
import type { PolicyPortfolio, SwitchLink, TradeInput, TradeRationale } from '../src/types/reportV2Phase2';
import type { ResearchSettings } from '../src/types/reportV2Phase4';
import type { DecisionSettings, PolicySettings, TradePlan } from '../src/types/reportV2Settings';

const POLICY = 'report-v2-policy';
const DECISIONS = 'report-v2-decisions';
const RISK = 'report-v2-risk';
const RESEARCH = 'report-v2-research';
const settingsRef = (db: Firestore, id: string) => reportPortfolioRef(db).collection('analysisSettings').doc(id);
const list = <T>(value: unknown) => (Array.isArray(value) ? value as T[] : []);

export async function readPolicySettings(db: Firestore): Promise<PolicySettings> {
  const data = (await settingsRef(db, POLICY).get()).data();
  return { version: numeric(data?.version) ?? 0, policies: list<PolicyPortfolio>(data?.policies) };
}
export async function readDecisionSettings(db: Firestore): Promise<DecisionSettings> {
  const data = (await settingsRef(db, DECISIONS).get()).data();
  return { version: numeric(data?.version) ?? 0, plans: list<TradePlan>(data?.plans), switchLinks: list<SwitchLink>(data?.switchLinks), rationales: list<TradeRationale>(data?.rationales) };
}

export async function readRiskSettings(db: Firestore): Promise<RiskSettings> {
  const data = (await settingsRef(db, RISK).get()).data();
  const stored = Object.fromEntries(Object.keys(EMPTY_RISK_SETTINGS).map((key) => [key, list(data?.[key])]));
  return { ...stored as unknown as RiskSettings, version: numeric(data?.version) ?? 0 };
}

export async function readResearchSettings(db: Firestore): Promise<ResearchSettings> {
  const data = (await settingsRef(db, RESEARCH).get()).data();
  return { ...EMPTY_RESEARCH_SETTINGS, version: numeric(data?.version) ?? 0, records: list(data?.records), updates: list(data?.updates), actions: list(data?.actions) };
}
/** 沿用人工智能週期系統的預設分類及使用者手動調整；只讀，不會改動該頁面的設定。 */
export async function readAiOverrides(db: Firestore) {
  return sanitizeOverrides((await reportPortfolioRef(db).collection('aiCycle').doc('settings').get()).data()?.overrides);
}
export const classifyAiLayers = (instruments: RiskInstrument[], overrides: ReturnType<typeof sanitizeOverrides>): AiLayerRecord[] => instruments.flatMap((entry) => {
  const { layer, classifiedBy } = classifyAiHolding(entry.ticker, overrides, entry.currency, entry.assetType);
  return classifiedBy === 'unclassified' ? [] : [{ ...entry, layer, by: classifiedBy }];
});

async function save(db: Firestore, id: string, expected: number, next: PolicySettings | DecisionSettings | RiskSettings | ResearchSettings, at: string, detail: object) {
  const ref = settingsRef(db, id);
  const saved = await db.runTransaction(async (transaction) => {
    if ((numeric((await transaction.get(ref)).data()?.version) ?? 0) !== expected) return false;
    transaction.set(ref, { ...next, updatedAt: at });
    // 每次改動另存一份，只增不改。
    transaction.create(ref.collection('history').doc(`v${String(next.version).padStart(5, '0')}`), { at, ...detail, ...next });
    return true;
  });
  if (!saved) throw new ReportV2Error('設定已被更新，請重新整理後再試。', 409);
}

/** 只寫入獨立設定，不會改動交易、持倉或任何歷史報告。登記時間一律由伺服器記錄。 */
export async function updateReportSettings(change: SettingsChange, expectedVersion: unknown, trades: TradeInput[], context: { monthKey: string; tracked: string[] }, dependencies: ReportV2Dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const at = new Date(now).toISOString();
  try {
    if (RISK_ACTIONS.includes(change.action)) {
      const current = await readRiskSettings(db);
      if (expectedVersion !== current.version) throw new ReportV2Error('設定已被更新，請重新整理後再試。', 409);
      await save(db, RISK, current.version, changeRiskSettings(current, change as RiskSettingsChange, now), at, { action: change.action });
      return;
    }
    if (RESEARCH_ACTIONS.includes(change.action)) {
      const current = await readResearchSettings(db);
      if (expectedVersion !== current.version) throw new ReportV2Error('設定已被更新，請重新整理後再試。', 409);
      await save(db, RESEARCH, current.version, changeResearchSettings(current, change as ResearchSettingsChange, context, now), at, { action: change.action });
      return;
    }
    const [id, current] = change.action === 'policy-add' ? [POLICY, await readPolicySettings(db)] as const : [DECISIONS, await readDecisionSettings(db)] as const;
    if (expectedVersion !== current.version) throw new ReportV2Error('設定已被更新，請重新整理後再試。', 409);
    const next = change.action === 'policy-add' ? addPolicy(current as PolicySettings, change.policy, now) : changeDecisions(current as DecisionSettings, change, trades, now);
    await save(db, id, current.version, next, at, { action: change.action });
  } catch (error) {
    throw error instanceof SettingsError ? new ReportV2Error(error.message, error.status) : error;
  }
}
