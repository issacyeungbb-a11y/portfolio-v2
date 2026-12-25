import { getFirebaseAdminDb } from "./firebaseAdmin.js";
import { numeric, reportPortfolioRef, ReportV2Error } from "./reportV2Shared.js";
import { addPolicy, changeDecisions, SettingsError } from "../src/lib/reportV2/settings.js";
const POLICY = "report-v2-policy";
const DECISIONS = "report-v2-decisions";
const settingsRef = (db, id) => reportPortfolioRef(db).collection("analysisSettings").doc(id);
const list = (value) => Array.isArray(value) ? value : [];
async function readPolicySettings(db) {
  const data = (await settingsRef(db, POLICY).get()).data();
  return { version: numeric(data?.version) ?? 0, policies: list(data?.policies) };
}
async function readDecisionSettings(db) {
  const data = (await settingsRef(db, DECISIONS).get()).data();
  return { version: numeric(data?.version) ?? 0, plans: list(data?.plans), switchLinks: list(data?.switchLinks), rationales: list(data?.rationales) };
}
async function save(db, id, expected, next, at, detail) {
  const ref = settingsRef(db, id);
  const saved = await db.runTransaction(async (transaction) => {
    if ((numeric((await transaction.get(ref)).data()?.version) ?? 0) !== expected) return false;
    transaction.set(ref, { ...next, updatedAt: at });
    transaction.create(ref.collection("history").doc(`v${String(next.version).padStart(5, "0")}`), { at, ...detail, ...next });
    return true;
  });
  if (!saved) throw new ReportV2Error("\u8A2D\u5B9A\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u5F8C\u518D\u8A66\u3002", 409);
}
async function updateReportSettings(change, expectedVersion, trades, dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const at = new Date(now).toISOString();
  try {
    const [id, current] = change.action === "policy-add" ? [POLICY, await readPolicySettings(db)] : [DECISIONS, await readDecisionSettings(db)];
    if (expectedVersion !== current.version) throw new ReportV2Error("\u8A2D\u5B9A\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u5F8C\u518D\u8A66\u3002", 409);
    const next = change.action === "policy-add" ? addPolicy(current, change.policy, now) : changeDecisions(current, change, trades, now);
    await save(db, id, current.version, next, at, { action: change.action });
  } catch (error) {
    throw error instanceof SettingsError ? new ReportV2Error(error.message, error.status) : error;
  }
}
export {
  readDecisionSettings,
  readPolicySettings,
  updateReportSettings
};
