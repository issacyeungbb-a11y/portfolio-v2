import { planCryptoAdjustment, planCryptoMovement, planCryptoMovementEdit } from "../src/lib/cryptoMovements.js";
import { saveCryptoPlatform } from "../src/lib/cryptoPlatforms.js";
import { checksum, validateState } from "./cryptoManagementCore.js";
import { normalizeCryptoState, linkStakingReward } from "../src/lib/cryptoClassification.js";
import { CryptoManagementError, validateCryptoInput } from "./cryptoManagementErrors.js";
function assertRecordedPositions(previous, next, rename, stakingRewardLink) {
  let expected = normalizeCryptoState(previous);
  if (rename !== void 0) {
    const r = rename;
    if (!r || typeof r.previousName !== "string" || typeof r.name !== "string") throw new Error("\u5E73\u53F0\u6539\u540D\u683C\u5F0F\u4E0D\u6B63\u78BA\u3002");
    expected = saveCryptoPlatform(expected, r.name, r.previousName);
  }
  if (stakingRewardLink !== void 0) {
    const link = stakingRewardLink;
    if (!link || typeof link.positionId !== "string" || typeof link.parentId !== "string") throw new Error("\u8CEA\u62BC\u6536\u76CA\u95DC\u806F\u683C\u5F0F\u4E0D\u6B63\u78BA\u3002");
    expected = linkStakingReward(expected, link.positionId, link.parentId);
  }
  const canonical = (rows) => [...rows].sort((a, b) => a.id.localeCompare(b.id)).map((p) => ({ id: p.id, symbol: p.symbol, custodian: p.custodian, quantity: p.quantity, status: p.status, network: p.network, collateralSymbol: p.collateralSymbol, stakingPositionId: p.stakingPositionId ?? "", adjustedVersion: p.adjustedVersion ?? 0 }));
  if (checksum(canonical(expected.positions)) !== checksum(canonical(normalizeCryptoState(next).positions))) throw new Error("\u6301\u5009\u6578\u91CF\u3001\u5E73\u53F0\u53CA\u9396\u5B9A\u72C0\u614B\u8ACB\u900F\u904E Crypto \u8B8A\u52D5\u8A18\u9304\u4EA4\u6613\u6216\u8F49\u79FB\u3002");
}
class CryptoMovementConflict extends Error {
}
async function commitLedger(tx, refs, payload, sync, now, action, plan) {
  const [meta, completed, stored, opening, movement] = await Promise.all([tx.get(refs.meta), tx.get(refs.audit), tx.get(refs.assets), tx.get(refs.opening), tx.get(refs.movement)]);
  const requestChecksum = checksum(payload);
  if (completed.exists) {
    if (completed.data()?.requestChecksum !== requestChecksum) throw new CryptoMovementConflict("\u64CD\u4F5C ID \u5DF2\u7528\u65BC\u53E6\u4E00\u7B46\u5F80\u4F86\u3002");
    return;
  }
  const previous = meta.data();
  if (!previous || previous.version !== payload.expectedVersion) throw new CryptoMovementConflict("\u6301\u5009\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u518D\u8A18\u9304\u5F80\u4F86\u3002");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const at = now.toISOString();
  const version = previous.version + 1;
  const recorded = movement.exists ? { ...movement.data(), id: refs.movement.id } : void 0;
  const planned = validateCryptoInput(() => plan({ previous, recorded, version, today, at }));
  const next = { ...planned.state, version };
  validateCryptoInput(() => validateState(next));
  sync(next, stored, previous);
  tx.set(refs.meta, next);
  if (recorded) tx.set(refs.movement, planned.entry);
  else tx.create(refs.movement, planned.entry);
  if (!opening.exists) tx.create(refs.opening, { at, version: previous.version, positions: previous.positions });
  tx.create(refs.audit, { action, reason: planned.reason, at, version, previous, next, movementId: refs.movement.id, requestChecksum });
}
const newPositionId = (payload) => `position_${checksum(payload.operationId).slice(0, 32)}`;
function commitCryptoMovement(tx, refs, payload, sync, now = /* @__PURE__ */ new Date()) {
  return commitLedger(tx, refs, payload, sync, now, "record-movement", ({ previous, version, today, at }) => {
    const { state, input, ...planned } = planCryptoMovement(previous, payload.movement, newPositionId(payload), today);
    return { state, entry: { ...input, ...planned, id: refs.movement.id, createdAt: at, version }, reason: input.note };
  });
}
function commitCryptoMovementEdit(tx, refs, payload, sync, now = /* @__PURE__ */ new Date()) {
  return commitLedger(tx, refs, payload, sync, now, "edit-movement", ({ previous, recorded, version, today, at }) => {
    if (!recorded) throw new CryptoManagementError("\u627E\u4E0D\u5230\u8981\u4FEE\u6539\u7684\u5F80\u4F86\u3002", 404);
    const given = payload.reason ?? "";
    if (typeof given !== "string" || given.length > 300) throw new Error("\u4FEE\u6539\u539F\u56E0\u683C\u5F0F\u4E0D\u6B63\u78BA\u3002");
    const { state, input, changes, superseded: _superseded, ...planned } = planCryptoMovementEdit(previous, recorded, payload.movement, newPositionId(payload), today);
    const reason = given.trim() || `\u4FEE\u6539\u5F80\u4F86\uFF1A${input.note}`.slice(0, 300);
    const { id, createdAt, version: recordedVersion, revisions = [], ...old } = recorded;
    return { state, entry: { ...input, ...planned, id, createdAt, version: recordedVersion, revisions: [...revisions, { at, version, reason, changes, previous: old }] }, reason };
  });
}
function commitCryptoAdjustment(tx, refs, payload, sync, now = /* @__PURE__ */ new Date()) {
  return commitLedger(tx, refs, payload, sync, now, "adjust-position", ({ previous, version, today, at }) => {
    const { state, entry } = planCryptoAdjustment(previous, payload.adjustment, version, today);
    return { state, entry: { ...entry, id: refs.movement.id, createdAt: at, version }, reason: `${entry.sourceLabel} \xB7 ${entry.note}` };
  });
}
export {
  CryptoMovementConflict,
  assertRecordedPositions,
  commitCryptoAdjustment,
  commitCryptoMovement,
  commitCryptoMovementEdit
};
