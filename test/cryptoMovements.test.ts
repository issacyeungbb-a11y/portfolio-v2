import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCryptoQuantity, cryptoEntryLabels, cryptoMovementLabels, planCryptoAdjustment, planCryptoMovement, planCryptoMovementEdit, cryptoMovementDefaultDestination, cryptoMovementDefaultNote } from '../src/lib/cryptoMovements.ts';
import { assertRecordedPositions, commitCryptoAdjustment, commitCryptoMovement, commitCryptoMovementEdit, CryptoMovementConflict } from '../server/cryptoMovementStore.js';
import { saveCryptoPlatform } from '../src/lib/cryptoPlatforms.ts';
import { validateState } from '../server/cryptoManagementCore.js';
import type { CryptoManagementState, CryptoMovementEntry, CryptoMovementInput, CryptoPosition } from '../src/types/cryptoManagement.ts';
const TODAY = '2026-10-03';
const row = (id: string, symbol: string, custodian: string, quantity: number, status = '可用'): CryptoPosition => ({ id, symbol, custodian, quantity, status, network: '', collateralSymbol: '' });
function fixture(): CryptoManagementState {
  return { version: 4, migratedAt: '', sourceChecksum: '', platforms: ['Wallet', 'Exchange'], coins: ['BTC', 'USDT'].map(symbol => ({ symbol, name: symbol, priceSource: 'manual', priceSourceId: '', manualPriceUsd: 1, manualPriceAt: '2026-10-03T00:00:00Z' })), positions: [row('btc_wallet', 'BTC', 'Wallet', 2), row('btc_staked', 'BTC', 'Wallet', 3, '鎖定(質押)'), row('btc_exchange', 'BTC', 'Exchange', 1), row('usdt', 'USDT', 'Exchange', 1000)], liabilities: [], funding: [] };
}
const input = (overrides: Partial<CryptoMovementInput> = {}): CryptoMovementInput => ({ type: 'transfer', date: TODAY, symbol: 'BTC', quantity: .2, sourcePositionId: 'btc_wallet', destinationPositionId: 'btc_exchange', note: '實際平台往來', ...overrides });
const plan = (state: CryptoManagementState, movement: CryptoMovementInput) => planCryptoMovement(state, movement, 'new_position', TODAY);

test('only actual trade, transfer and staking types are accepted', () => {
  assert.equal(Object.keys(cryptoMovementLabels).length, 11);
  assert.throws(() => plan(fixture(), input({ type: 'adjustment' } as unknown as Partial<CryptoMovementInput>)));
  assert.throws(() => plan(fixture(), input({ type: '__proto__' } as unknown as Partial<CryptoMovementInput>)));
});
test('internal transfer balances both sides and preserves the input state', () => {
  const state = fixture(); const original = structuredClone(state); const result = plan(state, input());
  assert.deepEqual(result.legs.map(l => [l.before, l.delta, l.after]), [[2, -.2, 1.8], [1, .2, 1.2]]);
  assert.equal(result.legs.reduce((n, l) => n + l.delta, 0), 0);
  assert.deepEqual(state, original); assert.doesNotThrow(() => validateState(result.state));
});
test('staking moves balances; unstaking restores available assets without changing total coins', () => {
  const staked = plan(fixture(), input({ type: 'stake', destinationPositionId: 'btc_staked', quantity: .5 }));
  assert.equal(staked.state.positions[0].quantity, 1.5); assert.equal(staked.state.positions[1].quantity, 3.5);
  const unstaked = plan(staked.state, input({ type: 'unstake', sourcePositionId: 'btc_staked', destinationPositionId: 'btc_wallet', quantity: .5 }));
  assert.deepEqual(unstaked.state.positions, fixture().positions);
  assert.throws(() => plan(fixture(), input({ type: 'transfer', destinationPositionId: 'btc_staked' })));
  assert.throws(() => plan(fixture(), input({ type: 'stake', sourcePositionId: 'btc_staked', destinationPositionId: 'btc_wallet' })));
  assert.throws(() => plan(fixture(), input({ type: 'unstake', sourcePositionId: 'btc_wallet', destinationPositionId: 'btc_exchange' })));
});
test('staking rewards can compound or be paid to available assets, while recording their staking origin', () => {
  for (const destinationPositionId of ['btc_staked', 'btc_wallet']) {
    const result = plan(fixture(), input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId, quantity: .01 }));
    assert.equal(result.legs.length, 1); assert.equal(result.legs[0].delta, .01);
    assert.equal(result.input.sourcePositionId, 'btc_staked'); assert.match(result.sourceLabel, /質押/);
    assert.equal(result.state.positions[1].quantity, destinationPositionId === 'btc_staked' ? 3.01 : 3);
  }
  assert.throws(() => plan(fixture(), input({ type: 'staking_reward' })));
});
test('staking earnings remain separate from locked principal and can transfer to available holdings', () => {
  const earned = plan(fixture(), input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: '', quantity: .1, destination: { custodian: 'Wallet', status: '質押所賺', network: '' } }));
  assert.equal(earned.state.positions.find(p => p.id === 'btc_staked')?.quantity, 3);
  assert.equal(earned.legs.length, 1); assert.equal(earned.legs[0].status, '質押所賺');
  const released = plan(earned.state, input({ type: 'transfer', sourcePositionId: earned.legs[0].positionId, destinationPositionId: 'btc_wallet', quantity: .1 }));
  assert.equal(released.state.positions[0].quantity, 2.1);
  assert.equal(released.state.positions.find(p => p.status === '質押所賺')?.quantity, 0);
});
test('collateral locking and unlocking conserve quantities and locked collateral cannot be sold or spent', () => {
  const locked = plan(fixture(), input({ type: 'collateral_lock', quantity: .5, destinationPositionId: '', destination: { custodian: 'Wallet', status: '鎖定(抵押)', network: '' } }));
  assert.equal(locked.state.positions[0].quantity, 1.5); assert.equal(locked.legs[1].after, .5);
  assert.deepEqual(locked.state.liabilities, fixture().liabilities);
  const id = locked.legs[1].positionId;
  const unlocked = plan(locked.state, input({ type: 'collateral_unlock', sourcePositionId: id, destinationPositionId: 'btc_wallet', quantity: .5 }));
  assert.equal(unlocked.state.positions[0].quantity, 2);
  assert.throws(() => plan(locked.state, input({ type: 'sell', sourcePositionId: id, unitPrice: 1 })));
  assert.throws(() => plan(locked.state, input({ type: 'stake', sourcePositionId: id, destinationPositionId: 'btc_staked' })));
  assert.throws(() => plan(locked.state, input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: id })));
  assert.throws(() => plan(locked.state, input({ type: 'buy', symbol: 'USDT', destinationPositionId: 'usdt', unitPrice: 1, quoteCurrency: 'BTC', settlementPositionId: id })));
});
test('trades debit and credit settlement balances including fees', () => {
  const bought = plan(fixture(), input({ type: 'buy', quantity: .1, destinationPositionId: 'btc_exchange', unitPrice: 100, fees: 2, quoteCurrency: 'USDT', settlementPositionId: 'usdt' }));
  assert.equal(bought.totalAmount, 12); assert.equal(bought.state.positions[2].quantity, 1.1); assert.equal(bought.state.positions[3].quantity, 988);
  assert.match(bought.sourceLabel, /Exchange · USDT/);
  const sold = plan(bought.state, input({ type: 'sell', quantity: .1, sourcePositionId: 'btc_exchange', unitPrice: 100, fees: 2, quoteCurrency: 'USDT', settlementPositionId: 'usdt' }));
  assert.equal(sold.totalAmount, 8); assert.equal(sold.state.positions[2].quantity, 1); assert.equal(sold.state.positions[3].quantity, 996);
  assert.match(sold.destinationLabel, /Exchange · USDT/);
  assert.throws(() => plan(fixture(), input({ type: 'sell', sourcePositionId: 'btc_staked', unitPrice: 100 })));
  assert.throws(() => plan(fixture(), input({ type: 'sell', unitPrice: 1, fees: 10 })));
  assert.throws(() => plan(fixture(), input({ type: 'buy', unitPrice: 100, quoteCurrency: 'USDT' })));
  assert.throws(() => plan(fixture(), input({ type: 'buy', quantity: 20, unitPrice: 100, quoteCurrency: 'USDT', settlementPositionId: 'usdt' })));
});
test('external transfers require a counterparty and record exactly one changing balance', () => {
  const inbound = plan(fixture(), input({ type: 'transfer_in', counterparty: 'Hardware wallet', destinationPositionId: '', destination: { custodian: 'New wallet', status: '可用', network: 'Bitcoin' } }));
  assert.equal(inbound.legs.length, 1); assert.equal(inbound.legs[0].before, 0); assert.equal(inbound.legs[0].after, .2);
  assert.ok(inbound.state.platforms?.includes('New wallet'));
  const outbound = plan(fixture(), input({ type: 'transfer_out', counterparty: 'Hardware wallet' }));
  assert.equal(outbound.legs.length, 1); assert.equal(outbound.legs[0].after, 1.8);
  assert.throws(() => plan(fixture(), input({ type: 'transfer_out' })));
});
test('new staking holdings distinguish internal staking from external assets and merge repeated arrivals', () => {
  const destination = { custodian: 'New staking platform', status: '鎖定(質押)' as const, network: 'Bitcoin' };
  const internal = plan(fixture(), input({ type: 'stake', quantity: .5, destinationPositionId: '', destination }));
  assert.equal(internal.state.positions[0].quantity, 1.5);
  assert.equal(internal.state.positions.reduce((sum, p) => sum + (p.symbol === 'BTC' ? p.quantity : 0), 0), 6);
  const external = plan(fixture(), input({ type: 'transfer_in', quantity: .5, destinationPositionId: '', destination, counterparty: 'Original external wallet' }));
  assert.equal(external.state.positions[0].quantity, 2);
  assert.equal(external.legs[0].status, '鎖定(質押)');
  const again = plan(external.state, input({ type: 'transfer_in', quantity: .25, destinationPositionId: '', destination, counterparty: 'Original external wallet' }));
  assert.equal(again.state.positions.length, external.state.positions.length);
  assert.equal(again.state.positions.find(p => p.custodian === destination.custodian)?.quantity, .75);
});
test('staking assets can be added on an existing platform without replacing its available assets or creating another platform', () => {
  const state = fixture();
  const destination = { custodian: 'Exchange', status: '鎖定(質押)' as const, network: '' };
  const first = plan(state, input({ type: 'transfer_in', quantity: .5, destinationPositionId: '', destination, counterparty: 'External staking wallet' }));
  assert.deepEqual(first.state.platforms, state.platforms);
  assert.equal(first.state.positions.find(p => p.id === 'btc_exchange')?.quantity, 1);
  assert.equal(first.state.positions.find(p => p.custodian === 'Exchange' && p.status === '鎖定(質押)')?.quantity, .5);
  const second = plan(first.state, input({ type: 'stake', quantity: .25, destinationPositionId: '', destination }));
  assert.deepEqual(second.state.platforms, state.platforms);
  assert.equal(second.state.positions.length, first.state.positions.length);
  assert.equal(second.state.positions.find(p => p.custodian === 'Exchange' && p.status === '鎖定(質押)')?.quantity, .75);
  assert.equal(second.state.positions.find(p => p.id === 'btc_wallet')?.quantity, 1.75);
});
test('invalid dates, missing identities, self transfers, negative, excessive and nonnumeric quantities are rejected', () => {
  for (const overrides of [{ date: '2026-02-31' }, { date: '2026-10-04' }, { sourcePositionId: 'missing' }, { destinationPositionId: 'missing' }, { destinationPositionId: 'usdt' }, { destinationPositionId: 'btc_wallet' }, { quantity: -1 }, { quantity: 0 }, { quantity: 3 }, { quantity: NaN }, { quantity: Infinity }, { note: '' }, { symbol: 'UNKNOWN' }, { quantity: '1' }]) {
    assert.throws(() => plan(fixture(), input(overrides as Partial<CryptoMovementInput>)));
  }
});
test('small rewards and full-balance moves do not leave floating point drift', () => {
  assert.equal(addCryptoQuantity(.1, .2), .3); assert.equal(addCryptoQuantity(.3, -.1), .2);
  assert.equal(addCryptoQuantity(1e-320, 1e-320), 2e-320);
  const state = fixture(); state.positions[0].quantity = .3;
  let result = plan(state, input({ quantity: .1 })); result = plan(result.state, input({ quantity: .2 }));
  assert.equal(result.state.positions[0].quantity, 0);
  const trade = plan(fixture(), input({ type: 'buy', quantity: .1, unitPrice: .2, quoteCurrency: 'USD' }));
  assert.equal(trade.totalAmount, .02);
  const large = fixture(); large.positions[0].quantity = 1e15;
  assert.throws(() => plan(large, input({ quantity: 1e-10 })), /精度/);
});
test('generic saves cannot bypass the movement ledger; platform renaming still works', () => {
  const state = fixture();
  for (const mutate of [(s: CryptoManagementState) => s.positions[0].quantity++, (s: CryptoManagementState) => s.positions.pop(), (s: CryptoManagementState) => s.positions[0].status = '鎖定(質押)', (s: CryptoManagementState) => s.positions[0].custodian = 'Exchange']) {
    const next = structuredClone(state); mutate(next); assert.throws(() => assertRecordedPositions(state, next));
  }
  assert.doesNotThrow(() => assertRecordedPositions(state, { ...state, positions: [...state.positions].reverse() }));
  const renamed = saveCryptoPlatform(state, 'Ledger wallet', 'Wallet');
  assert.doesNotThrow(() => assertRecordedPositions(state, renamed, { previousName: 'Wallet', name: 'Ledger wallet' }));
});

function fakeStore() {
  const refs = { meta: { id: 'current', path: 'meta' }, movement: { id: 'operation_123', path: 'movement' }, audit: { id: 'operation_123', path: 'audit' }, opening: { id: 'current', path: 'opening' }, assets: { path: 'assets' } };
  const db = new Map<string, unknown>([['meta', fixture()], ['locked-month', { locked: true, totalHkd: 100 }]]);
  async function run(payload: Record<string, unknown>, failSync = false, commit = commitCryptoMovement) {
    const writes = new Map<string, unknown>(); let writeStarted = false;
    const tx = {
      get: async (ref: { path: string }) => { assert.equal(writeStarted, false, 'all reads precede writes'); return ref.path === 'assets' ? { docs: [] } : { exists: db.has(ref.path), data: () => structuredClone(db.get(ref.path)) }; },
      set: (ref: { path: string }, value: unknown) => { writeStarted = true; writes.set(ref.path, structuredClone(value)); },
      create: (ref: { path: string }, value: unknown) => { assert.equal(db.has(ref.path), false); writeStarted = true; writes.set(ref.path, structuredClone(value)); },
    };
    await commit(tx as unknown as FirebaseFirestore.Transaction, refs as unknown as Parameters<typeof commitCryptoMovement>[1], payload, () => { if (failSync) throw new Error('asset sync failed'); }, new Date('2026-10-03T00:00:00Z'));
    writes.forEach((value, key) => db.set(key, value)); return writes.size;
  }
  return { db, run };
}
test('one atomic commit persists opening, movement and audit; duplicate submissions are idempotent', async () => {
  const store = fakeStore(); const payload = { action: 'record-movement', expectedVersion: 4, operationId: 'operation_123', movement: input() };
  assert.equal(await store.run(payload), 4);
  const after = structuredClone(store.db);
  assert.equal(await store.run(payload), 0); assert.deepEqual(store.db, after);
  assert.equal((store.db.get('meta') as CryptoManagementState).version, 5);
  assert.deepEqual(store.db.get('locked-month'), { locked: true, totalHkd: 100 });
  assert.deepEqual((store.db.get('opening') as { positions: CryptoPosition[] }).positions, fixture().positions);
  await assert.rejects(store.run({ ...payload, movement: input({ quantity: .5 }) }), CryptoMovementConflict);
});
test('stale versions or failed asset synchronization leave every durable document unchanged', async () => {
  const store = fakeStore(); const before = structuredClone(store.db);
  await assert.rejects(store.run({ expectedVersion: 3, operationId: 'operation_123', movement: input() }), CryptoMovementConflict);
  assert.deepEqual(store.db, before);
  await assert.rejects(store.run({ expectedVersion: 4, operationId: 'operation_123', movement: input() }, true), /asset sync failed/);
  assert.deepEqual(store.db, before);
});


test('movement form defaults choose another platform for transfers and the matching same-platform status for locks', () => {
  const state = fixture(); const source = state.positions[0];
  const transfer = cryptoMovementDefaultDestination(state, 'transfer', 'BTC', source);
  assert.equal(transfer.destinationPositionId, 'btc_exchange');
  assert.equal(cryptoMovementDefaultDestination(state, 'buy', 'BTC', source).destinationPositionId, 'btc_wallet');
  assert.equal(cryptoMovementDefaultDestination(state, 'transfer_in', 'BTC', source).destinationPositionId, 'btc_wallet');
  assert.doesNotThrow(() => plan(state, input({ ...transfer, destinationPositionId: transfer.destinationPositionId })));
  assert.equal(cryptoMovementDefaultDestination(state, 'stake', 'BTC', source).destinationPositionId, 'btc_staked');
  assert.equal(cryptoMovementDefaultDestination(state, 'unstake', 'BTC', state.positions[1]).destinationPositionId, 'btc_wallet');
  const lock = cryptoMovementDefaultDestination(state, 'collateral_lock', 'BTC', source);
  assert.equal(lock.destinationPositionId, ''); assert.equal(lock.custodian, 'Wallet'); assert.equal(lock.status, '鎖定(抵押)');
  const locked = plan(state, input({ type: 'collateral_lock', destinationPositionId: '', destination: lock }));
  assert.equal(cryptoMovementDefaultDestination(locked.state, 'collateral_unlock', 'BTC', locked.state.positions.at(-1)).destinationPositionId, 'btc_wallet');
  const isolated = { ...state, positions: [source] };
  const missing = cryptoMovementDefaultDestination(isolated, 'transfer', 'BTC', source);
  assert.equal(missing.destinationPositionId, ''); assert.equal(missing.custodian, '');
});
test('blank optional form notes generate a meaningful durable operation description', async () => {
  const state = fixture(); const movement = input(); const note = cryptoMovementDefaultNote(movement, state);
  assert.match(note, /資產轉移 0.2 BTC/); assert.match(note, /Wallet/); assert.match(note, /Exchange/);
  const store = fakeStore();
  await store.run({ action: 'record-movement', expectedVersion: 4, operationId: 'operation_123', movement: { ...movement, note } });
  assert.equal((store.db.get('movement') as { note: string }).note, note);
  assert.equal((store.db.get('audit') as { reason: string }).reason, note);
  assert.deepEqual(store.db.get('locked-month'), { locked: true, totalHkd: 100 });
});
test('reward destination defaults keep earnings separate even when the principal can compound', () => {
  const state = fixture(); const destination = cryptoMovementDefaultDestination(state, 'staking_reward', 'BTC', state.positions[1]);
  assert.equal(destination.destinationPositionId, ''); assert.equal(destination.status, '質押所賺'); assert.equal(destination.custodian, 'Wallet');
  const result = plan(state, input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: '', destination }));
  assert.equal(result.state.positions[1].quantity, 3); assert.equal(result.legs[0].status, '質押所賺');
});


test('simple staking reward actions inherit their parent platform and preserve principal', () => {
  const state = fixture();
  const earned = plan(state, input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: undefined, quantity: .3 }));
  const reward = earned.state.positions.find(p => p.status === '質押所賺')!;
  assert.equal(reward.stakingPositionId, 'btc_staked'); assert.equal(reward.custodian, 'Wallet'); assert.equal(reward.quantity, .3);
  assert.equal(earned.state.positions[1].quantity, 3); assert.equal(earned.input.stakingPositionId, 'btc_staked');
  const released = plan(earned.state, input({ type: 'staking_reward_release', sourcePositionId: 'btc_staked', destinationPositionId: undefined, quantity: .1 }));
  assert.equal(released.state.positions[0].quantity, 2.1);
  assert.equal(released.state.positions[1].quantity, 3);
  assert.equal(released.state.positions.find(p => p.id === reward.id)?.quantity, .2);
  assert.equal(released.legs.length, 2); assert.equal(released.input.stakingPositionId, 'btc_staked');
  assert.throws(() => plan(earned.state, input({ type: 'staking_reward_release', sourcePositionId: 'btc_staked', quantity: .4 })), /不可超過/);
  assert.throws(() => plan(state, input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: '', destination: { custodian: 'Exchange', status: '質押所賺', network: '' } })), /對應質押/);
});
test('identical platform and coin staking parents keep their reward balances separate', () => {
  const state = fixture(); state.positions.push(row('second_stake', 'BTC', 'Wallet', 1, '鎖定(質押)'));
  const first = plan(state, input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: undefined, quantity: .1 }));
  assert.equal(cryptoMovementDefaultDestination(first.state, 'staking_reward', 'BTC', state.positions[1]).destinationPositionId, 'new_position');
  assert.equal(cryptoMovementDefaultDestination(first.state, 'staking_reward', 'BTC', state.positions.at(-1)).destinationPositionId, '');
  const second = planCryptoMovement(first.state, input({ type: 'staking_reward', sourcePositionId: 'second_stake', destinationPositionId: undefined, quantity: .2 }), 'second_reward', TODAY);
  assert.equal(second.state.positions.filter(p => p.status === '質押所賺').length, 2);
  const released = plan(second.state, input({ type: 'staking_reward_release', sourcePositionId: 'second_stake', quantity: .15 }));
  assert.equal(released.state.positions.find(p => p.stakingPositionId === 'btc_staked')?.quantity, .1);
  assert.equal(released.state.positions.find(p => p.stakingPositionId === 'second_stake')?.quantity, .05);
  assert.equal(released.state.positions.find(p => p.id === 'second_stake')?.quantity, 1);
});
test('release consumes multiple legacy reward rows once and remains possible after all principal was unstaked', () => {
  const state = fixture(); state.positions[1].quantity = 0;
  state.positions.push({ ...row('earn1', 'BTC', 'Wallet', .1, '質押所賺'), stakingPositionId: 'btc_staked' }, { ...row('earn2', 'BTC', 'Wallet', .2, '質押所賺'), stakingPositionId: 'btc_staked' });
  const released = plan(state, input({ type: 'staking_reward_release', sourcePositionId: 'btc_staked', quantity: .25 }));
  assert.equal(released.legs.length, 3); assert.equal(released.state.positions[0].quantity, 2.25);
  assert.equal(released.state.positions.find(p => p.id === 'earn1')?.quantity, 0);
  assert.equal(released.state.positions.find(p => p.id === 'earn2')?.quantity, .05);
  assert.equal(released.state.positions[1].quantity, 0); assert.doesNotThrow(() => validateState(released.state));
});
test('reward parent and release legs persist atomically with idempotent retries', async () => {
  const store = fakeStore(); const state = fixture();
  state.positions.push({ ...row('earn1', 'BTC', 'Wallet', .2, '質押所賺'), stakingPositionId: 'btc_staked' }); store.db.set('meta', state);
  const payload = { action: 'record-movement', expectedVersion: 4, operationId: 'operation_123', movement: input({ type: 'staking_reward_release', sourcePositionId: 'btc_staked', quantity: .1 }) };
  assert.equal(await store.run(payload), 4); const after = structuredClone(store.db);
  assert.equal(await store.run(payload), 0); assert.deepEqual(store.db, after);
  assert.equal((store.db.get('movement') as { stakingPositionId: string }).stakingPositionId, 'btc_staked');
  assert.deepEqual(store.db.get('locked-month'), { locked: true, totalHkd: 100 });
});

const recorded = (state: CryptoManagementState, movement: CryptoMovementInput, id = 'recorded_1') => {
  const { state: next, input: saved, ...rest } = planCryptoMovement(state, movement, `position_${id}`, TODAY);
  const version = state.version + 1;
  return { state: { ...next, version }, entry: { ...saved, ...rest, id, createdAt: '2026-10-03T00:00:00Z', version } as CryptoMovementEntry };
};
const edit = (state: CryptoManagementState, entry: CryptoMovementEntry, movement: CryptoMovementInput) => planCryptoMovementEdit(state, entry, movement, 'edited_position', TODAY);
const held = (state: CryptoManagementState, id: string) => state.positions.find(p => p.id === id)?.quantity;
const buy = (overrides: Partial<CryptoMovementInput> = {}) => input({ type: 'buy', sourcePositionId: undefined, quantity: .1, unitPrice: 100, fees: 0, quoteCurrency: 'USDT', settlementPositionId: 'usdt', ...overrides });

test('editing a trade corrects both the coin and its settlement by the difference only', () => {
  const { state, entry } = recorded(fixture(), buy());
  const result = edit(state, entry, buy({ quantity: .2, unitPrice: 200 }));
  assert.equal(held(result.state, 'btc_exchange'), 1.2); assert.equal(held(result.state, 'usdt'), 960);
  assert.deepEqual(result.changes.map(c => [c.positionId, c.before, c.after]), [['btc_exchange', 1.1, 1.2], ['usdt', 990, 960]]);
  assert.deepEqual(result.legs.map(l => [l.before, l.delta, l.after]), [[1, .2, 1.2], [1000, -40, 960]]);
  assert.equal(result.totalAmount, 40); assert.doesNotThrow(() => validateState(result.state));
});
test('an edit equals recording the correct movement in the first place, across types, coins and destinations', () => {
  const moves = [input(), buy(), input({ type: 'stake', destinationPositionId: 'btc_staked' }), input({ type: 'transfer_out', counterparty: 'External' }), input({ type: 'staking_reward', sourcePositionId: 'btc_staked', destinationPositionId: undefined }),
    input({ type: 'transfer_in', symbol: 'USDT', quantity: 5, destinationPositionId: '', destination: { custodian: 'New', status: '可用', network: '' }, counterparty: 'External' })];
  const totals = (state: CryptoManagementState) => state.positions.filter(p => p.quantity).map(p => [p.symbol, p.custodian, p.status, p.quantity].join()).sort();
  for (const wrong of moves) for (const right of moves) {
    if (wrong === right) continue;
    const { state, entry } = recorded(fixture(), wrong);
    assert.deepEqual(totals(edit(state, entry, right).state), totals(plan(fixture(), right).state), `${wrong.type} → ${right.type}`);
  }
});
test('edits allow later spending but never leave a negative balance', () => {
  const first = recorded(fixture(), input({ type: 'transfer_in', symbol: 'USDT', quantity: 100, destinationPositionId: 'usdt', counterparty: 'External' }));
  const spent = recorded(first.state, input({ type: 'transfer_out', symbol: 'USDT', quantity: 1080, sourcePositionId: 'usdt', counterparty: 'External' }), 'recorded_2');
  assert.equal(held(spent.state, 'usdt'), 20);
  assert.equal(held(edit(spent.state, first.entry, { ...first.entry, type: 'transfer_in', quantity: 90 }).state, 'usdt'), 10);
  assert.throws(() => edit(spent.state, first.entry, { ...first.entry, type: 'transfer_in', quantity: 50 }), /不足/);
});
test('details can change without touching balances; unchanged, funded and manual entries are refused', () => {
  const { state, entry } = recorded(fixture(), input());
  const result = edit(state, entry, input({ date: '2026-10-01', note: '更正日期' }));
  assert.equal(result.changes.length, 0); assert.deepEqual(result.state.positions, state.positions);
  assert.throws(() => edit(state, entry, input()), /未有任何修改/);
  assert.throws(() => edit(state, { ...entry, fundingId: 'f1' }, input({ quantity: .3 })), /資金紀錄/);
  assert.throws(() => edit(state, { ...entry, type: 'adjustment' }, input({ quantity: .3 })), /人手修改/);
});
test('a manual quantity is recorded as manual, supports gains, losses and zero, and rejects bad input', () => {
  const state = fixture(); const { state: next, entry } = planCryptoAdjustment(state, { positionId: 'usdt', quantity: 500, note: '合約平倉' }, 5, TODAY);
  assert.equal(held(next, 'usdt'), 500); assert.equal(entry.type, 'adjustment'); assert.equal(cryptoEntryLabels[entry.type], '人手修改');
  assert.equal(entry.note, '人手修改數量：1000 → 500 USDT；合約平倉');
  assert.deepEqual(entry.legs.map(l => [l.before, l.delta, l.after]), [[1000, -500, 500]]);
  assert.equal(held(state, 'usdt'), 1000); assert.doesNotThrow(() => validateState(next));
  assert.equal(held(planCryptoAdjustment(state, { positionId: 'usdt', quantity: 0 }, 5, TODAY).state, 'usdt'), 0);
  for (const bad of [{ quantity: 1000 }, { quantity: -1 }, { quantity: NaN }, { quantity: '5' as unknown as number }, { positionId: 'missing', quantity: 1 }]) assert.throws(() => planCryptoAdjustment(state, { positionId: 'usdt', quantity: 1, ...bad }, 5, TODAY));
});
test('editing a trade made before a manual change keeps the manual quantity', () => {
  const { state, entry } = recorded(fixture(), buy());
  const manual = { ...planCryptoAdjustment(state, { positionId: 'usdt', quantity: 500 }, state.version + 1, TODAY).state, version: state.version + 1 };
  const result = edit(manual, entry, buy({ quantity: .2 }));
  assert.equal(held(result.state, 'usdt'), 500); assert.equal(held(result.state, 'btc_exchange'), 1.2);
  assert.deepEqual(result.superseded.map(p => p.id), ['usdt']);
  const later = recorded(manual, buy(), 'recorded_2');
  assert.equal(held(edit(later.state, later.entry, buy({ quantity: .2 })).state, 'usdt'), 480);
});
test('edits and manual changes persist atomically, keep prior contents and are idempotent', async () => {
  const store = fakeStore();
  await store.run({ expectedVersion: 4, operationId: 'operation_123', movement: buy() });
  const original = structuredClone(store.db.get('movement')) as CryptoMovementEntry;
  const payload = { expectedVersion: 5, operationId: 'operation_456', movementId: 'operation_123', movement: buy({ quantity: .2 }), reason: '數量輸入錯誤' };
  store.db.delete('audit');
  const before = structuredClone(store.db);
  await assert.rejects(store.run(payload, true, commitCryptoMovementEdit), /asset sync failed/); assert.deepEqual(store.db, before);
  await store.run(payload, false, commitCryptoMovementEdit);
  const edited = store.db.get('movement') as CryptoMovementEntry;
  assert.equal(edited.quantity, .2); assert.equal(edited.version, 5); assert.equal(edited.createdAt, original.createdAt);
  assert.equal(edited.revisions?.length, 1); assert.equal(edited.revisions?.[0].reason, '數量輸入錯誤'); assert.equal(edited.revisions?.[0].version, 6);
  assert.equal(edited.revisions?.[0].previous.quantity, .1); assert.deepEqual(edited.revisions?.[0].previous.legs, original.legs);
  assert.equal((store.db.get('audit') as { action: string }).action, 'edit-movement');
  const after = structuredClone(store.db);
  assert.equal(await store.run(payload, false, commitCryptoMovementEdit), 0); assert.deepEqual(store.db, after);
  assert.doesNotMatch(JSON.stringify([...store.db.values()].map(value => Object.values(value as object).includes(undefined))), /true/);

  const manual = fakeStore(); const adjust = { expectedVersion: 4, operationId: 'operation_123', adjustment: { positionId: 'usdt', quantity: 500 } };
  await assert.rejects(manual.run({ ...adjust, expectedVersion: 3 }, false, commitCryptoAdjustment), CryptoMovementConflict);
  await manual.run(adjust, false, commitCryptoAdjustment);
  assert.equal(await manual.run(adjust, false, commitCryptoAdjustment), 0);
  assert.equal((manual.db.get('movement') as CryptoMovementEntry).type, 'adjustment');
  assert.equal((manual.db.get('meta') as CryptoManagementState).positions[3].adjustedVersion, 5);
  assert.match((manual.db.get('audit') as { reason: string }).reason, /Exchange · USDT.*人手修改數量：1000 → 500/);
  assert.deepEqual(manual.db.get('locked-month'), { locked: true, totalHkd: 100 });
  await assert.rejects(fakeStore().run(payload.movementId ? { ...payload, expectedVersion: 4 } : {}, false, commitCryptoMovementEdit), /找不到/);
});
