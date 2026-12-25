import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { numeric, reportPortfolioRef, ReportV2Error, type ReportV2Dependencies } from './reportV2Shared.js';
import { addPolicy, changeDecisions, SettingsError, type SettingsChange } from '../src/lib/reportV2/settings.js';
import type { PolicyPortfolio, SwitchLink, TradeInput, TradeRationale } from '../src/types/reportV2Phase2';
import type { DecisionSettings, PolicySettings, TradePlan } from '../src/types/reportV2Settings';

const POLICY = 'report-v2-policy';
const DECISIONS = 'report-v2-decisions';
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

async function save(db: Firestore, id: string, expected: number, next: PolicySettings | DecisionSettings, at: string, detail: object) {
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
export async function updateReportSettings(change: SettingsChange, expectedVersion: unknown, trades: TradeInput[], dependencies: ReportV2Dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const at = new Date(now).toISOString();
  try {
    const [id, current] = change.action === 'policy-add' ? [POLICY, await readPolicySettings(db)] as const : [DECISIONS, await readDecisionSettings(db)] as const;
    if (expectedVersion !== current.version) throw new ReportV2Error('設定已被更新，請重新整理後再試。', 409);
    const next = change.action === 'policy-add' ? addPolicy(current as PolicySettings, change.policy, now) : changeDecisions(current as DecisionSettings, change, trades, now);
    await save(db, id, current.version, next, at, { action: change.action });
  } catch (error) {
    throw error instanceof SettingsError ? new ReportV2Error(error.message, error.status) : error;
  }
}
