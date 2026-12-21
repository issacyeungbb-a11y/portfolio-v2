import { planCryptoAdjustment, planCryptoMovement, planCryptoMovementEdit } from '../src/lib/cryptoMovements.js';
import { saveCryptoPlatform } from '../src/lib/cryptoPlatforms.js';
import { checksum, validateState } from './cryptoManagementCore.js';
import { normalizeCryptoState, linkStakingReward } from '../src/lib/cryptoClassification.js';
import { CryptoManagementError, validateCryptoInput } from './cryptoManagementErrors.js';
import type { CryptoManagementState, CryptoMovementEntry, CryptoMovementInput, CryptoPosition } from '../src/types/cryptoManagement';

export function assertRecordedPositions(previous: CryptoManagementState, next: CryptoManagementState, rename?: unknown, stakingRewardLink?: unknown) {
  let expected = normalizeCryptoState(previous);
  if (rename !== undefined) {
    const r = rename as { previousName?: string; name?: string };
    if (!r || typeof r.previousName !== 'string' || typeof r.name !== 'string') throw new Error('平台改名格式不正確。');
    expected = saveCryptoPlatform(expected, r.name, r.previousName);
  }
  if (stakingRewardLink !== undefined) {
    const link = stakingRewardLink as { positionId?: string; parentId?: string };
    if (!link || typeof link.positionId !== 'string' || typeof link.parentId !== 'string') throw new Error('質押收益關聯格式不正確。');
    expected = linkStakingReward(expected, link.positionId, link.parentId);
  }
  const canonical = (rows: CryptoPosition[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id)).map(p => ({ id: p.id, symbol: p.symbol, custodian: p.custodian, quantity: p.quantity, status: p.status, network: p.network, collateralSymbol: p.collateralSymbol, stakingPositionId: p.stakingPositionId ?? '', adjustedVersion: p.adjustedVersion ?? 0 }));
  if (checksum(canonical(expected.positions)) !== checksum(canonical(normalizeCryptoState(next).positions))) throw new Error('持倉數量、平台及鎖定狀態請透過 Crypto 變動記錄交易或轉移。');
}

export class CryptoMovementConflict extends Error {}
type Ref = FirebaseFirestore.DocumentReference;
type Refs = { meta: Ref; movement: Ref; audit: Ref; opening: Ref; assets: FirebaseFirestore.CollectionReference };
type Sync = (state: CryptoManagementState, stored: FirebaseFirestore.QuerySnapshot, previous: CryptoManagementState) => void;
type Plan = (context: { previous: CryptoManagementState; recorded: CryptoMovementEntry | undefined; version: number; today: string; at: string }) => { state: CryptoManagementState; entry: CryptoMovementEntry; reason: string };

// All effects and the durable record commit together; a retry cannot apply a quantity twice.
async function commitLedger(tx: FirebaseFirestore.Transaction, refs: Refs, payload: Record<string, unknown>, sync: Sync, now: Date, action: string, plan: Plan) {
  const [meta, completed, stored, opening, movement] = await Promise.all([tx.get(refs.meta), tx.get(refs.audit), tx.get(refs.assets), tx.get(refs.opening), tx.get(refs.movement)]);
  const requestChecksum = checksum(payload);
  if (completed.exists) {
    if (completed.data()?.requestChecksum !== requestChecksum) throw new CryptoMovementConflict('操作 ID 已用於另一筆往來。');
    return;
  }
  const previous = meta.data() as CryptoManagementState | undefined;
  if (!previous || previous.version !== payload.expectedVersion) throw new CryptoMovementConflict('持倉已被更新，請重新整理再記錄往來。');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const at = now.toISOString(); const version = previous.version + 1;
  const recorded = movement.exists ? { ...movement.data(), id: refs.movement.id } as CryptoMovementEntry : undefined;
  const planned = validateCryptoInput(() => plan({ previous, recorded, version, today, at }));
  const next = { ...planned.state, version };
  validateCryptoInput(() => validateState(next));
  sync(next, stored, previous);
  tx.set(refs.meta, next);
  if (recorded) tx.set(refs.movement, planned.entry); else tx.create(refs.movement, planned.entry);
  if (!opening.exists) tx.create(refs.opening, { at, version: previous.version, positions: previous.positions });
  tx.create(refs.audit, { action, reason: planned.reason, at, version, previous, next, movementId: refs.movement.id, requestChecksum });
}
const newPositionId = (payload: Record<string, unknown>) => `position_${checksum(payload.operationId).slice(0, 32)}`;

export function commitCryptoMovement(tx: FirebaseFirestore.Transaction, refs: Refs, payload: Record<string, unknown>, sync: Sync, now = new Date()) {
  return commitLedger(tx, refs, payload, sync, now, 'record-movement', ({ previous, version, today, at }) => {
    const { state, input, ...planned } = planCryptoMovement(previous, payload.movement as CryptoMovementInput, newPositionId(payload), today);
    return { state, entry: { ...input, ...planned, id: refs.movement.id, createdAt: at, version }, reason: input.note };
  });
}

/** Correct a recorded movement in place. The earlier contents stay in its revision history. */
export function commitCryptoMovementEdit(tx: FirebaseFirestore.Transaction, refs: Refs, payload: Record<string, unknown>, sync: Sync, now = new Date()) {
  return commitLedger(tx, refs, payload, sync, now, 'edit-movement', ({ previous, recorded, version, today, at }) => {
    if (!recorded) throw new CryptoManagementError('找不到要修改的往來。', 404);
    const given = payload.reason ?? '';
    if (typeof given !== 'string' || given.length > 300) throw new Error('修改原因格式不正確。');
    const { state, input, changes, superseded: _superseded, ...planned } = planCryptoMovementEdit(previous, recorded, payload.movement as CryptoMovementInput, newPositionId(payload), today);
    const reason = given.trim() || `修改往來：${input.note}`.slice(0, 300);
    const { id, createdAt, version: recordedVersion, revisions = [], ...old } = recorded;
    return { state, entry: { ...input, ...planned, id, createdAt, version: recordedVersion, revisions: [...revisions, { at, version, reason, changes, previous: old }] }, reason };
  });
}

/** Record a balance typed in by hand, clearly separate from trades and transfers. */
export function commitCryptoAdjustment(tx: FirebaseFirestore.Transaction, refs: Refs, payload: Record<string, unknown>, sync: Sync, now = new Date()) {
  return commitLedger(tx, refs, payload, sync, now, 'adjust-position', ({ previous, version, today, at }) => {
    const { state, entry } = planCryptoAdjustment(previous, payload.adjustment as Parameters<typeof planCryptoAdjustment>[1], version, today);
    return { state, entry: { ...entry, id: refs.movement.id, createdAt: at, version }, reason: `${entry.sourceLabel} · ${entry.note}` };
  });
}
