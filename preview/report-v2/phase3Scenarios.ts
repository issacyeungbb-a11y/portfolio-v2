import { EMPTY_RISK_SETTINGS } from '../../src/lib/reportV2/risk.js';
import type { MonthlyFactsInput, SnapshotHoldingInput } from '../../src/types/reportV2';
import type { AavePosition, AssetRiskProfile, RiskInput, RiskTheme } from '../../src/types/reportV2Phase3';
import { cash, confirmAll, MONTH_END, MONTH_START, monthInput, snapshot, stock } from './scenarios.ts';

const hk = (ticker: string, name: string, value: number, options: Partial<SnapshotHoldingInput> = {}) => stock(1, value, { assetId: ticker, ticker, name, ...options });
const us = (ticker: string, name: string, quantity: number, price: number, options: Partial<SnapshotHoldingInput> = {}) => stock(quantity, price, { assetId: ticker, ticker, name, accountSource: 'IB', currency: 'USD', ...options });
const coin = (ticker: string, name: string, quantity: number, price: number) => us(ticker, name, quantity, price, { assetType: 'crypto', accountSource: 'Crypto' });
const debt = (value: number) => cash(-value, { assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '示範借貸', accountSource: 'Crypto', currency: 'USD', isLiability: true });
const tagged = (ticker: string, themes: RiskTheme[], currency = 'HKD', assetType = 'stock'): AssetRiskProfile => ({ ticker, assetType, currency, themes: Object.fromEntries(themes.map((theme) => [theme, true])) });
const scenario = (closing: SnapshotHoldingInput[], risk: Partial<RiskInput>): MonthlyFactsInput => confirmAll(monthInput({
  opening: snapshot(MONTH_START, closing), closing: snapshot(MONTH_END, closing), risk: { ...EMPTY_RISK_SETTINGS, version: 1, aiLayers: [], ...risk },
}));

/** 驗收16：主題市值 40 及 35，交集 15，淨值 100。 */
export const overlapScenario = () => scenario([hk('DEMO-A', '示範人工智能股', 25), hk('DEMO-AB', '示範晶片股', 15), hk('DEMO-B', '示範設備股', 20), cash(40)], {
  profiles: [tagged('DEMO-A', ['ai']), tagged('DEMO-AB', ['ai', 'semiconductor']), tagged('DEMO-B', ['semiconductor'])],
  scenarios: [{ id: 'demo-themes', name: '兩個主題同步下跌一成', origin: 'user', shocks: [{ target: { kind: 'theme', theme: 'ai' }, change: '-0.1' }, { target: { kind: 'theme', theme: 'semiconductor' }, change: '-0.1' }] }],
});

/** 驗收17：持倉 100 跌三成、200 跌四成；另有未涵蓋的持倉。 */
export const stressScenario = () => scenario([hk('DEMO-X', '示範甲股', 100), hk('DEMO-Y', '示範乙股', 200), hk('DEMO-PEER', '示範同業股', 50), hk('DEMO-F', '示範未展開基金', 70, { assetType: 'etf' }), cash(20)], {
  profiles: [tagged('DEMO-X', ['ai']), tagged('DEMO-PEER', ['ai'])],
  scenarios: [{ id: 'demo-two', name: '甲跌三成、乙跌四成', origin: 'user', shocks: [
    { target: { kind: 'asset', ticker: 'DEMO-X', name: '示範甲股', assetType: 'stock', currency: 'HKD' }, change: '-0.3' }, { target: { kind: 'asset', ticker: 'DEMO-Y', name: '示範乙股', assetType: 'stock', currency: 'HKD' }, change: '-0.4' }] }],
});

/** 驗收18：只有借款金額，沒有抵押量及清算門檻。 */
export const debtOnlyScenario = () => scenario([coin('ETH', '以太幣', 10, 3_000), debt(1_000)], {});

const position: AavePosition = {
  id: '示範市場', market: '示範市場', mode: '標準模式', asOf: '2026-11-30T23:30:00+08:00', source: '模擬鏈上資料',
  collaterals: [{ ticker: 'ETH', quantity: '10', price: '3000', liquidationThreshold: '0.83' }], debts: [{ ticker: 'USDC', quantity: '9000', price: '1' }],
};
/** 第三階段綜合示範：基金穿透、主題重疊、相關企業、槓桿產品、抵押及警戒線。 */
export function riskScenario(): MonthlyFactsInput {
  const policy = { effectiveFrom: '2026-11-01', recordedAt: '2026-10-30T09:00:00+08:00', confirmed: true };
  return scenario([
    us('NVDA', '英偉達', 20, 180), us('TSLA', '特斯拉', 10, 400), us('MSTR', '示範持幣企業', 5, 300), us('SOXL', '三倍半導體基金', 30, 40, { assetType: 'etf' }),
    us('DEMO-IDX', '示範指數基金', 50, 200, { assetType: 'etf' }), hk('0700.HK', '騰訊控股', 500, { quantity: 100 }), hk('DEMO-UNK', '示範未分類股', 20_000),
    coin('BTC', '比特幣', 0.2, 60_000), coin('ETH', '以太幣', 10, 3_000), coin('USDC', '穩定幣', 2_000, 1),
    us('DEMO-BILL', '示範國庫券', 50, 100, { assetType: 'bond' }), us('DEMO-LONG', '示範長債基金', 40, 90, { assetType: 'bond' }), cash(80_000), debt(9_000),
  ], {
    aiLayers: [{ ticker: 'NVDA', assetType: 'stock', currency: 'USD', layer: 'semiconductor', by: 'default' }, { ticker: 'SOXL', assetType: 'etf', currency: 'USD', layer: 'fund', by: 'default' }, { ticker: '0700.HK', assetType: 'stock', currency: 'HKD', layer: 'application', by: 'default' }],
    profiles: [tagged('MSTR', ['crypto'], 'USD'), { ticker: 'DEMO-BILL', assetType: 'bond', currency: 'USD', defence: { kind: 'treasury_bill', maturity: '2027-03-31', pledged: false } }],
    funds: [{ id: 'demo-fund', ticker: 'DEMO-IDX', assetType: 'etf', currency: 'USD', asOf: '2026-10-31', publishedAt: '2026-11-10', source: '模擬基金公司網頁', constituents: [
      { ticker: 'NVDA', name: '英偉達', assetType: 'stock', currency: 'USD', weight: '0.08' }, { ticker: 'TSLA', name: '特斯拉', assetType: 'stock', currency: 'USD', weight: '0.02' }, { ticker: 'DEMO-Z', name: '示範成分股', assetType: 'stock', currency: 'USD', weight: '0.3' }] }],
    loans: [{ id: 'demo-loan', name: '示範循環借貸', currency: 'USD', principal: '9000', dueDate: null, asOf: '2026-11-20' }],
    aave: [position],
    rules: [
      { ...policy, ruleId: 'demo-overlap', version: 1, metric: { kind: 'theme', themes: ['crypto'] }, denominator: 'net_assets', comparator: '>', threshold: '0.4', release: '示範：回落至 35% 以下', reason: '示範理由：控制集中程度' },
      { ...policy, ruleId: 'demo-overlap', version: 2, metric: { kind: 'theme', themes: ['crypto'] }, denominator: 'net_assets', comparator: '>', threshold: '0.3', release: '示範：回落至 25% 以下', reason: '示範理由：調低上限', effectiveFrom: '2026-11-15' },
      { ...policy, ruleId: 'demo-health', version: 1, metric: { kind: 'health_factor' }, denominator: null, comparator: '<', threshold: '2', release: '示範：回升至 2.2 以上', reason: '示範理由：未確認的例子', confirmed: false },
    ],
    defence: [{ ...policy, version: 1, include: ['cash', 'treasury_bill'], deduct: ['negative_cash', 'borrowing'], reason: '示範理由：只計隨時可用資產' }],
  });
}
