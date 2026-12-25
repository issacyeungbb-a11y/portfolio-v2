import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { EMPTY_RISK_SETTINGS, selectRiskSettings } from '../src/lib/reportV2/risk.js';
import { DEMO_SCENARIOS, runStress } from '../src/lib/reportV2/stress.js';
import type { SnapshotHoldingInput } from '../src/types/reportV2';
import type { AavePosition, AiLayerRecord, FundComposition, RiskInput, RiskRule, StressScenario } from '../src/types/reportV2Phase3';
import { cash, MONTH_END, MONTH_START, monthInput, snapshot, stock } from '../preview/report-v2/scenarios.ts';

const hk = (ticker: string, value: number, options: Partial<SnapshotHoldingInput> = {}) => stock(1, value, { assetId: ticker, ticker, name: ticker, ...options });
const coin = (ticker: string, value: number) => stock(1, value, { assetId: ticker, ticker, name: ticker, assetType: 'crypto', accountSource: 'Crypto', currency: 'HKD' });
const debt = (value: number) => cash(-value, { assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '加密借貸', accountSource: 'Crypto' });
const themes = (ticker: string, ...on: Array<'ai' | 'semiconductor' | 'crypto' | 'rates' | 'china_tech'>) =>
  ({ ticker, assetType: 'stock', currency: 'HKD', themes: Object.fromEntries(on.map((theme) => [theme, true])) });
const build = (holdings: SnapshotHoldingInput[], risk: Partial<RiskInput> = {}, at = MONTH_END) => {
  const facts = buildMonthlyFactsV2(monthInput({ opening: snapshot(MONTH_START, [cash(1)]), closing: snapshot(at, holdings), risk: { ...EMPTY_RISK_SETTINGS, aiLayers: [], ...risk } }));
  return { facts, risk: facts.risk!, stress: facts.stress!.scenarios };
};
const shock = (ticker: string, change: string, assetType = 'stock', currency = 'HKD') => ({ target: { kind: 'asset' as const, ticker, assetType, currency }, change });
const scenario = (...shocks: StressScenario['shocks']): StressScenario => ({ id: 's', name: '測試', origin: 'user', shocks });
const fund = (constituents: FundComposition['constituents'], options: Partial<FundComposition> = {}): FundComposition =>
  ({ id: 'f', ticker: 'DEMO-F', assetType: 'etf', currency: 'HKD', asOf: '2026-10-31', publishedAt: '2026-11-10', source: '模擬基金公司', constituents, ...options });
const stockOf = (ticker: string, weight: string) => ({ ticker, assetType: 'stock', currency: 'HKD', weight });

test('驗收16：主題市值 40 及 35，交集 15，淨值 100，聯合曝險為 60%；同步壓力不重扣交集', () => {
  const holdings = [hk('A', 25), hk('AB', 15), hk('B', 20), cash(40)];
  const profiles = [themes('A', 'ai'), themes('AB', 'ai', 'semiconductor'), themes('B', 'semiconductor')];
  const { risk } = build(holdings, { profiles });
  const overlap = risk.overlaps.find((entry) => entry.themes.join() === 'ai,semiconductor')!;
  assert.deepEqual([overlap.firstHKD, overlap.secondHKD, overlap.intersectionHKD, overlap.valueHKD, overlap.shareOfNet], ['40', '35', '15', '60', '0.6']);
  const same = runStress(risk, scenario({ target: { kind: 'theme', theme: 'ai' }, change: '-0.1' }, { target: { kind: 'theme', theme: 'semiconductor' }, change: '-0.1' }));
  assert.deepEqual([same.lossHKD, same.items.length, same.netAfterHKD, same.lossShareOfNet], ['6', 3, '94', '0.06']);
  // 兩個主題跌幅不同時，交集只套用較大的一個；個別資產的指定跌幅優先。
  const mixed = runStress(risk, scenario({ target: { kind: 'theme', theme: 'ai' }, change: '-0.1' }, { target: { kind: 'theme', theme: 'semiconductor' }, change: '-0.2' }));
  assert.equal(mixed.lossHKD, '9.5');
  const direct = runStress(risk, scenario({ target: { kind: 'theme', theme: 'ai' }, change: '-0.1' }, shock('AB', '-0.5')));
  assert.equal(direct.lossHKD, '10');
});

test('驗收17：持倉 100 跌三成、200 跌四成，合計損失 110，其餘資產不變；未涵蓋項目另列', () => {
  const holdings = [hk('X', 100), hk('Y', 200), hk('PEER', 50), hk('PLAIN', 60), hk('DEMO-F', 70, { assetType: 'etf' }), cash(20)];
  const { risk, facts } = build(holdings, { profiles: [themes('X', 'ai'), themes('PEER', 'ai')], scenarios: [scenario(shock('X', '-0.3'), shock('Y', '-0.4'))] });
  const result = facts.stress!.scenarios[0];
  assert.deepEqual([result.lossHKD, result.netBeforeHKD, result.netAfterHKD, result.availableCashHKD], ['110', '500', '390', '20']);
  assert.deepEqual(result.items.map((item) => [item.ticker, item.lossHKD]), [['Y', '80'], ['X', '30']]);
  assert.equal(result.largest!.ticker, 'Y');
  assert.deepEqual(result.uncovered.map((item) => [item.ticker, item.reason, item.valueHKD]), [['DEMO-F', 'fund_not_expanded', '70'], ['PEER', 'related_no_model', '50']]);
  assert.equal(risk.netAssetsHKD, '500');
});

test('驗收18：只有借款金額，缺抵押量或清算門檻，顯示未能評估，沒有清算價或安全保證', () => {
  const position = (options: Partial<AavePosition> = {}): AavePosition => ({
    id: 'p', market: '示範市場', mode: '標準模式', asOf: '2026-11-30T23:30:00+08:00', source: '模擬',
    collaterals: [{ ticker: 'ETH', quantity: '10', price: '3000', liquidationThreshold: '0.8' }], debts: [{ ticker: 'USDC', quantity: '1000', price: '1' }], ...options,
  });
  const eth10 = { ...coin('ETH', 23_400), quantity: 10 };
  const holdings = [eth10, debt(7_800)];
  const collateral = (aave: AavePosition[], rows = holdings) => build(rows, { aave }).risk.collateral;
  const none = collateral([]);
  assert.deepEqual([none.status, none.borrowingHKD, none.uncoveredHKD, none.reasons], ['unavailable', '7800', '7800', ['collateral_not_provided']]);
  const eth = { ticker: 'ETH', quantity: '10', price: '3000', liquidationThreshold: '0.8' };
  for (const [options, reason] of [
    [{ collaterals: [] }, 'aave_collateral_missing'], [{ collaterals: [{ ...eth, quantity: null }] }, 'aave_collateral_quantity_missing'],
    [{ collaterals: [{ ...eth, liquidationThreshold: null }] }, 'aave_threshold_missing'], [{ collaterals: [{ ...eth, price: null }] }, 'aave_price_missing'],
    [{ collaterals: [{ ...eth, liquidationThreshold: '1.2' }] }, 'aave_threshold_missing'],
    [{ mode: null }, 'aave_mode_missing'], [{ asOf: null }, 'aave_time_missing'], [{ debts: null }, 'aave_debt_missing'],
    [{ debts: [{ ticker: 'USDC', quantity: null, price: '1' }] }, 'aave_debt_quantity_missing'], [{ asOf: '2026-11-29T23:30:00+08:00' }, 'aave_stale'],
  ] as const) {
    const result = collateral([position(options as Partial<AavePosition>)]);
    assert.equal(result.status, 'unavailable', reason);
    assert.ok(result.reasons.includes(reason), reason);
    assert.ok(result.positions.every((entry) => entry.healthFactor === null), reason);
  }
  // 估值之後的紀錄不可使用。
  assert.deepEqual(collateral([position({ asOf: '2026-12-01T00:30:00+08:00' })]).reasons, ['collateral_not_provided']);
  // 正向對照：10 × 3,000 × 0.8 ÷ 1,000 ＝ 24。
  const full = collateral([position()]);
  assert.deepEqual([full.status, full.positions[0].healthFactor, full.uncoveredHKD], ['assessed', '24', '0']);
  // 兩種抵押品分別套用門檻，不可先合計再取平均。
  const two = collateral([position({ collaterals: [eth, { ticker: 'BTC', quantity: '1', price: '60000', liquidationThreshold: '0.5' }] })]);
  assert.equal(two.positions[0].healthFactor, '54');
  // 所填抵押數量多於快照持倉，兩者矛盾，不可評估。
  assert.deepEqual(collateral([position()], [{ ...eth10, quantity: 5 }, debt(7_800)]).reasons, ['aave_collateral_conflict']);
  // 只涵蓋部分借貸，不可當作已評估；零借款才顯示沒有借貸。
  const partial = collateral([position()], [eth10, debt(15_600)]);
  assert.deepEqual([partial.status, partial.uncoveredHKD, partial.reasons], ['unavailable', '7800', ['borrowing_partly_uncovered']]);
  assert.equal(collateral([], [cash(10)]).status, 'no_borrowing');
  assert.deepEqual(collateral([position()], [cash(10)]).reasons, ['borrowing_conflict']);
  assert.equal(collateral([position({ debts: [] })]).status, 'unavailable');
});

test('基金穿透：展開後不再計母基金，與直接持有合併；未覆蓋部分列未知，合計不變', () => {
  const holdings = [hk('DEMO-F', 1_000, { assetType: 'etf' }), hk('X', 100), cash(100)];
  const { risk, facts } = build(holdings, { funds: [fund([stockOf('X', '0.25'), stockOf('Y', '0.3')])], profiles: [themes('X', 'ai')], scenarios: [scenario(shock('X', '-0.4')), { ...scenario(shock('DEMO-F', '-0.5', 'etf')), id: 't' }] });
  assert.deepEqual(risk.underlyings.map((entry) => [entry.key.split('|').slice(0, 2).join('|'), entry.valueHKD, entry.opaque]),
    [['unknown|listed', '450', 'fund_unknown_part'], ['listed|X', '350', null], ['listed|Y', '300', null]]);
  assert.deepEqual(risk.underlyings[1].parts, [{ fund: 'DEMO-F', kind: 'fund', valueHKD: '250' }, { fund: null, kind: 'direct', valueHKD: '100' }]);
  assert.deepEqual([risk.funds[0].coveredWeight, risk.funds[0].unknownHKD, risk.funds[0].publishedAt], ['0.55', '450', '2026-11-10']);
  assert.deepEqual([risk.themes[0].valueHKD, risk.themes[0].byKind.direct, risk.themes[0].byKind.fund], ['350', '100', '250']);
  // 對底層資產的衝擊同時涵蓋直接及基金持有；母基金不可再扣一次。
  assert.equal(facts.stress!.scenarios[0].lossHKD, '140');
  assert.deepEqual([facts.stress!.scenarios[1].lossHKD, facts.stress!.scenarios[1].uncovered.some((entry) => entry.reason === 'fund_already_expanded')], ['0', true]);
  // 報告日之後才公佈、權重超過百分之一百或重複者，一律不採用。
  for (const bad of [fund([stockOf('X', '1')], { publishedAt: '2026-12-02' }), fund([stockOf('X', '0.6'), stockOf('Y', '0.5')]), fund([stockOf('X', '0.3'), stockOf('X', '0.3')]), fund([stockOf('X', '-0.1')])]) {
    const result = build(holdings, { funds: [bad] }).risk;
    assert.equal(result.funds[0].status, 'not_expanded');
    assert.equal(result.underlyings[0].opaque, 'fund_not_expanded');
  }
  // 多份成分取截至報告日的最新一份；基金之內的基金亦展開，循環持有不會重複計算。
  const nested = build([hk('DEMO-F', 1_000, { assetType: 'etf' }), cash(1)], { funds: [
    fund([stockOf('OLD', '1')], { asOf: '2026-08-31', publishedAt: '2026-09-10' }), fund([{ ticker: 'DEMO-G', assetType: 'etf', currency: 'HKD', weight: '0.5' }]),
    fund([stockOf('X', '0.8'), { ticker: 'DEMO-F', assetType: 'etf', currency: 'HKD', weight: '0.2' }], { ticker: 'DEMO-G' }),
  ] }).risk;
  assert.deepEqual(nested.underlyings.map((entry) => [entry.name, entry.valueHKD]).sort(), [['DEMO-F', '100'], ['DEMO-F（未知成分）', '500'], ['X', '400']]);
});

test('主題分類：沿用週期系統並可手動調整；相關企業與現貨、槓桿產品分開，不當作等額風險', () => {
  const holdings = [coin('BTC', 100), coin('USDT', 50), hk('MINER', 80), hk('SOXL', 40, { assetType: 'etf', currency: 'USD', price: 40 / 7.8, name: '三倍半導體' }), hk('CHIP', 60), hk('0700.HK', 30), hk('WHO', 25), cash(15)];
  const aiLayers: AiLayerRecord[] = [{ ticker: 'CHIP', assetType: 'stock', currency: 'HKD', layer: 'semiconductor', by: 'default' }, { ticker: 'SOXL', assetType: 'etf', currency: 'USD', layer: 'fund', by: 'default' }];
  const { risk, stress } = build(holdings, { aiLayers, profiles: [themes('MINER', 'crypto')] });
  const theme = (key: string) => risk.themes.find((entry) => entry.theme === key)!;
  assert.deepEqual([theme('crypto').valueHKD, theme('crypto').byKind], ['180', { direct: '100', business: '80', fund: '0', leveraged: '0' }]);
  assert.equal(theme('semiconductor').valueHKD, '60');
  assert.equal(Number(theme('ai').byKind.leveraged).toFixed(6), '40.000000');
  assert.equal(theme('china_tech').valueHKD, '30');
  assert.deepEqual([risk.unclassified.count, risk.unclassified.valueHKD, risk.defence.stablecoinHKD], [1, '25', '50']);
  const sync = stress.find((entry) => entry.id === 'demo-sync')!;
  assert.equal(sync.lossHKD, '30');
  assert.deepEqual(sync.uncovered.map((entry) => [entry.ticker, entry.reason]), [['MINER', 'related_no_model'], ['SOXL', 'leverage_model_missing']]);
  assert.ok(sync.items.filter((entry) => !entry.held).every((entry) => entry.lossHKD === '0'));
  // 加密主題下跌只套用於加密資產；相關企業仍列未涵蓋。
  const crypto = runStress(risk, scenario({ target: { kind: 'theme', theme: 'crypto' }, change: '-0.5' }));
  assert.deepEqual([crypto.lossHKD, crypto.uncovered.some((entry) => entry.ticker === 'MINER')], ['50', true]);
  // 槓桿產品不套用倍數；只有指定持有期的變幅才計算。
  const leveraged = (holdingDays?: number) => runStress(risk, scenario({ ...shock('SOXL', '-0.6', 'etf', 'USD'), ...(holdingDays ? { holdingDays } : {}) }));
  assert.deepEqual([leveraged().lossHKD, leveraged().uncovered.find((entry) => entry.ticker === 'SOXL')!.reason], ['0', 'leverage_model_missing']);
  assert.equal(Number(leveraged(30).lossHKD).toFixed(6), '24.000000');
  // 手動取消及「非人工智能」指定均優先於預設。
  const manual = build(holdings, { aiLayers: [{ ...aiLayers[0], layer: 'none', by: 'override' }], profiles: [{ ticker: 'BTC', assetType: 'crypto', currency: 'USD', themes: { crypto: false } }] }).risk;
  assert.deepEqual([manual.themes[0].valueHKD, manual.themes[2].valueHKD, manual.unclassified.count], ['0', '0', 3]);
});

test('壓力測試：四項預設參數；無效、重複、上升或淨資產非正時的處理；空倉不抵銷主題曝險', () => {
  assert.deepEqual(DEMO_SCENARIOS[0].shocks.map((entry) => [entry.target.kind === 'asset' && entry.target.ticker, entry.change]), [['BTC', '-0.3'], ['ETH', '-0.4'], ['TSLA', '-0.4'], ['NVDA', '-0.3']]);
  assert.equal(DEMO_SCENARIOS.length, 5);
  const { risk } = build([hk('X', 100), hk('S', 50, { quantity: -1 }), cash(100)], { profiles: [themes('X', 'ai'), themes('S', 'ai')] });
  assert.deepEqual([risk.themes[0].valueHKD, risk.shorts[0].valueHKD, risk.netAssetsHKD], ['100', '-50', '150']);
  assert.equal(runStress(risk, scenario({ target: { kind: 'theme', theme: 'ai' }, change: '-0.2' })).lossHKD, '10');
  for (const [bad, reason] of [[[shock('X', '0.1')], 'shock_invalid'], [[shock('X', '-1.1')], 'shock_invalid'], [[shock('X', 'abc')], 'shock_invalid'], [[], 'shock_invalid'], [[shock('X', '-0.1'), shock('X', '-0.2')], 'shock_duplicated']] as const) {
    const result = runStress(risk, scenario(...bad));
    assert.deepEqual([result.status, result.lossHKD, result.reasons], ['unavailable', null, [reason]]);
  }
  // 期權等合約與正股代號相同，亦不可套用正股跌幅。
  const option = build([hk('X', 100), hk('X', 30, { assetId: 'x-call', instrumentId: 'X-CALL' }), cash(10)]).risk;
  const optionResult = runStress(option, scenario(shock('X', '-0.1')));
  assert.deepEqual([optionResult.lossHKD, optionResult.uncovered.map((entry) => [entry.valueHKD, entry.reason])], ['10', [['30', 'related_no_model']]]);
  const under = build([hk('X', 100), debt(200)]).risk;
  assert.ok(under.direct.every((entry) => entry.shareOfNet === null && entry.shareOfAssets !== null));
  assert.equal(runStress(under, scenario(shock('X', '-0.1'))).lossShareOfNet, null);
  const incomplete = build([hk('X', 100, { price: null })]);
  assert.deepEqual([incomplete.risk.status, incomplete.stress[0].status, incomplete.stress[0].lossHKD], ['unavailable', 'unavailable', null]);
});

test('防守：現金、短期國庫券、長債及穩定幣分列；沒有政策便不計算淨額，只有未確認政策則作示例', () => {
  const bond = (ticker: string, value: number) => hk(ticker, value, { assetType: 'bond' });
  const holdings = [cash(100), cash(40, { assetId: 'fd', ticker: 'FD', name: '定期存款' }), cash(-30, { assetId: 'margin', ticker: 'MARGIN', name: '孖展' }), bond('BILL', 200), bond('PLEDGED', 60), bond('OLD', 10), bond('LONG', 300), coin('USDC', 70), debt(50)];
  const mark = (ticker: string, maturity: string, pledged = false) => ({ ticker, assetType: 'bond', currency: 'HKD', defence: { kind: 'treasury_bill' as const, maturity, pledged } });
  const profiles = [mark('BILL', '2027-05-01'), mark('PLEDGED', '2027-05-01', true), mark('OLD', '2026-10-01'), mark('LONG', '2036-01-01'), { ticker: 'FD', name: '定期存款', assetType: 'cash', currency: 'HKD', defence: { kind: 'restricted' as const } }];
  const policy = { version: 1, effectiveFrom: '2026-11-01', recordedAt: '2026-10-30T00:00:00Z', reason: '示範', confirmed: true, include: ['cash', 'treasury_bill'] as const, deduct: ['negative_cash', 'borrowing'] as const };
  const loans = [{ id: 'l', name: '示範借貸', currency: 'HKD', principal: '30', dueDate: '2027-01-31', asOf: '2026-11-20' }, { id: 'l', name: '示範借貸', currency: 'HKD', principal: '45', dueDate: '2027-01-31', asOf: '2026-10-01' }, { id: 'later', name: '其後借貸', currency: 'HKD', principal: '9', dueDate: null, asOf: '2026-12-05' }];
  const defence = (options: Partial<RiskInput> = {}) => build(holdings, { profiles, loans, ...options }).risk.defence;
  const plain = defence();
  assert.deepEqual([plain.cashHKD, plain.restrictedCashHKD, plain.treasuryBillHKD, plain.pledgedBillHKD, plain.otherBondHKD, plain.stablecoinHKD, plain.negativeCashHKD, plain.borrowingHKD], ['100', '40', '200', '60', '310', '70', '30', '50']);
  assert.deepEqual([plain.policy.status, plain.policy.netHKD], ['not_configured', null]);
  assert.deepEqual([plain.loans.map((loan) => [loan.principal, loan.status]), plain.undatedBorrowingHKD], [[['30', 'dated']], '20']);
  assert.equal(build(holdings, {}).risk.defence.treasuryBillHKD, '0', '沒有註明的債券不可推定為國庫券');
  const applied = defence({ defence: [{ ...policy, include: [...policy.include], deduct: [...policy.deduct] }] });
  assert.deepEqual([applied.policy.status, applied.policy.netHKD], ['applied', '220']);
  assert.equal(defence({ defence: [{ ...policy, include: ['cash'], deduct: [], confirmed: false }] }).policy.status, 'example');
  assert.equal(defence({ defence: [{ ...policy, include: ['cash'], deduct: [], effectiveFrom: '2026-12-01' }] }).policy.status, 'not_configured', '下月才生效，不可追溯');
});

test('警戒線：按分母、比較符號及生效日判斷；未確認只作示例，更改保留舊值，穿透不足時不下結論', () => {
  const rule = (options: Partial<RiskRule> = {}): RiskRule => ({ ruleId: 'r', version: 1, metric: { kind: 'theme', themes: ['ai', 'semiconductor'] }, denominator: 'net_assets', comparator: '>', threshold: '0.4', release: '降至 35% 以下',
    effectiveFrom: '2026-11-01', recordedAt: '2026-10-30T00:00:00Z', reason: '示範', confirmed: true, ...options });
  const holdings = [hk('A', 25), hk('AB', 15), hk('B', 20), cash(40)];
  const profiles = [themes('A', 'ai'), themes('AB', 'ai', 'semiconductor'), themes('B', 'semiconductor')];
  const results = (rules: RiskRule[], rows = holdings, extra: Partial<RiskInput> = {}) => build(rows, { rules, profiles, ...extra }).risk.rules;
  assert.deepEqual(results([rule()]).map((entry) => [entry.observed, entry.status]), [['0.6', 'triggered']]);
  assert.equal(results([rule({ threshold: '0.6' })])[0].status, 'not_triggered');
  assert.equal(results([rule({ threshold: '0.6', comparator: '>=' })])[0].status, 'triggered');
  assert.equal(results([rule({ confirmed: false })])[0].status, 'example');
  assert.deepEqual(results([rule({ effectiveFrom: '2026-12-01' })]), []);
  const changed = results([rule(), rule({ version: 2, threshold: '0.7', effectiveFrom: '2026-11-15', reason: '改動原因' })])[0];
  assert.deepEqual([changed.version, changed.status, changed.previous, changed.reason], [2, 'not_triggered', { version: 1, threshold: '0.4', comparator: '>' }, '改動原因']);
  assert.equal(results([rule(), rule({ version: 2, threshold: '0.9', confirmed: false })])[0].version, 1, '未確認的改動不可取代已確認版本');
  assert.deepEqual(results([rule(), rule({ version: 2, retired: true })]), []);
  const unsure = results([rule({ threshold: '0.4' })], [hk('A', 30), hk('UNKNOWN', 30), cash(40)]);
  assert.deepEqual([unsure[0].status, unsure[0].observed, unsure[0].reasons], ['unavailable', '0.3', ['depends_on_unknown']]);
  // 未展開的基金不是單一資產，不可據此判定最大單一資產已超出門檻。
  const largest = results([rule({ metric: { kind: 'largest_holding' }, threshold: '0.5' })], [hk('A', 20), hk('DEMO-F', 60, { assetType: 'etf' }), cash(20)])[0];
  assert.deepEqual([largest.status, largest.observed, largest.reasons], ['unavailable', '0.2', ['depends_on_unknown']]);
  assert.equal(results([rule({ metric: { kind: 'health_factor' }, denominator: null, comparator: '<', threshold: '1.5' })], [cash(100), debt(10)])[0].reasons[0], 'collateral_unavailable');
  assert.equal(results([rule({ metric: { kind: 'defence_net' }, comparator: '<' })])[0].reasons[0], 'defence_policy_missing');
  assert.equal(results([rule()], [hk('A', 10), debt(20)])[0].reasons[0], 'denominator_not_positive');
});

test('沒有提供風險設定時只作舊有計算；無關本月的設定不影響輸入摘要', () => {
  const closing = snapshot(MONTH_END, [hk('X', 100), cash(100)]);
  const base = monthInput({ opening: snapshot(MONTH_START, [cash(200)]), closing });
  const before = buildMonthlyFactsV2(base);
  assert.deepEqual([before.risk, before.stress], [null, null]);
  const settings = { ...EMPTY_RISK_SETTINGS, version: 4, loans: [{ id: 'n', name: '新借貸', currency: 'HKD', principal: '1', dueDate: null, asOf: '2026-12-20' }], funds: [fund([stockOf('X', '1')])], profiles: [themes('NOT-HELD', 'ai')] };
  const digest = (value: typeof settings) => buildMonthlyFactsV2({ ...base, risk: { ...selectRiskSettings(value, closing, Date.parse(MONTH_END), '2026-11-30'), aiLayers: [] } }).inputs.inputDigest;
  assert.equal(digest(settings), digest({ ...EMPTY_RISK_SETTINGS, version: 1 } as typeof settings));
  assert.notEqual(digest({ ...settings, profiles: [themes('X', 'ai')] }), digest(settings));
});

test('隨機組合：展開後合計必等於非現金正值資產；聯合曝險與逐項相加一致；同步損失等於逐項損失之和', () => {
  let seed = 7;
  const random = (limit: number) => { seed = (seed * 48271) % 2147483647; return seed % limit; };
  const add = (values: string[]) => values.reduce((total, value) => total + Math.round(Number(value) * 1e6), 0);
  for (let round = 0; round < 60; round += 1) {
    const holdings = [...Array.from({ length: 5 }, (_, index) => hk(`S${index}`, 1 + random(500))), hk('DEMO-F', 1 + random(900), { assetType: 'etf' }), cash(1 + random(100))];
    const profiles = [0, 1, 2, 3, 4].map((index) => themes(`S${index}`, ...(['ai', 'semiconductor'] as const).filter(() => random(2))));
    const { risk } = build(holdings, { profiles, funds: random(3) ? [fund([stockOf('S0', `0.${1 + random(4)}`), stockOf('S7', '0.37')])] : [] });
    assert.equal(add(risk.underlyings.map((entry) => entry.valueHKD)) + add([risk.defence.cashHKD]), add([risk.positiveAssetsHKD!]));
    const joint = risk.overlaps.find((entry) => entry.themes.join() === 'ai,semiconductor');
    if (joint) assert.equal(add([joint.valueHKD]), add(risk.underlyings.filter((entry) => entry.themes.length).map((entry) => entry.valueHKD)));
    const parts = [0, 1, 2].map((index) => shock(`S${index}`, `-0.${1 + random(8)}`));
    assert.equal(add([runStress(risk, scenario(...parts)).lossHKD!]), add(parts.map((entry) => runStress(risk, scenario(entry)).lossHKD!)));
  }
});
