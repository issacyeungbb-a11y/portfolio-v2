/**
 * 投資月報 2.0 的模擬個案。全部資料均為虛構，供驗收測試及獨立預覽共用。
 */
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import { latestSession } from '../../src/lib/reportV2/valuation.js';
import type {
  CashFlowRecord, MonthlyFactsInput, SnapshotHoldingInput, SnapshotInput,
} from '../../src/types/reportV2';

export const MONTH = '2026-11';
export const MONTH_START = '2026-11-01T00:00:00+08:00';
export const MONTH_END = '2026-12-01T00:00:00+08:00';
export const GENERATED_AT = '2026-12-01T08:10:00+08:00';
const RATES = { HKD: 1, USD: 7.8, JPY: 0.052 };

export function cash(amount: number, options: Partial<SnapshotHoldingInput> = {}): SnapshotHoldingInput {
  return { assetId: 'demo-cash', ticker: 'CASH-HKD', name: '示範現金', assetType: 'cash', accountSource: 'Other', currency: 'HKD', quantity: 1, price: amount, ...options };
}

export function stock(quantity: number, price: number, options: Partial<SnapshotHoldingInput> = {}): SnapshotHoldingInput {
  return { assetId: 'demo-stock', ticker: 'DEMO-A', name: '示範股票甲', assetType: 'stock', accountSource: 'Futu', currency: 'HKD', quantity, price, ...options };
}

function closeEvidence(holding: SnapshotHoldingInput, at: string): Pick<SnapshotHoldingInput, 'priceEvidence'> {
  const market = ({ HKD: '香港市場', USD: '美國市場', JPY: '日本市場' } as Record<string, string>)[holding.currency];
  const session = ['stock', 'etf'].includes(holding.assetType) && market ? latestSession(market, Date.parse(at)) : null;
  return session && !session.open ? { priceEvidence: { source: '模擬報價來源', basis: 'last_close', lastSessionDate: session.date, publishedAt: at } } : {};
}

export function snapshot(at: string, holdings: SnapshotHoldingInput[], options: Partial<SnapshotInput> = {}): SnapshotInput {
  const date = at.slice(0, 10);
  return {
    id: `daily-${date}`, date, valuationAt: at, fxRates: RATES, fxSource: 'live', missingAssetCount: 0, fallbackAssetCount: 0,
    // 模擬個案的報價時間一律等於估值時間，除非另行指定；當時休市的上市證券附有來源列明的收市證據。
    holdings: holdings.map((holding) => ({ priceAsOf: holding.assetType === 'cash' ? null : at, ...(holding.priceAsOf === undefined ? closeEvidence(holding, at) : {}), ...holding })),
    ...options,
  };
}

export function flow(id: string, type: string, amount: number, date: string, options: Partial<CashFlowRecord> = {}): CashFlowRecord {
  return { id, source: '資金流水帳', eventId: id, accountSource: 'Other', type, amount, currency: 'HKD', date, ...options };
}

export function monthInput(options: Partial<MonthlyFactsInput>): MonthlyFactsInput {
  return { monthKey: MONTH, generatedAt: GENERATED_AT, opening: null, closing: null, cashFlows: [], ...options };
}

/** 模擬每日更新價格時保存的報價來源，即某代號已獲公開來源核實。 */
export const listed = (symbol: string) => ({ priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}` });

/** 模擬使用者逐一確認所有帳戶的流水。 */
export function confirmAll(input: MonthlyFactsInput): MonthlyFactsInput {
  const { digestByAccount } = buildMonthlyFactsV2(input).flows;
  return {
    ...input,
    confirmations: Object.entries(digestByAccount).map(([accountSource, digest]) => ({ accountSource, digest, confirmedAt: '2026-12-01T08:00:00+08:00' })),
  };
}

const caseAClosing = [
  stock(100, 700, { accountSource: 'Futu' }),
  cash(40_000, { accountSource: 'Other' }),
  cash(-200, { assetId: 'demo-overdraft', ticker: 'CASH-OD', name: '示範透支現金', accountSource: 'IB' }),
  { assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '示範借貸', assetType: 'cash', accountSource: 'Crypto', currency: 'HKD', quantity: 1, price: -4_800, isLiability: true },
];
const caseADeposit = flow('demo-deposit-1', 'deposit', 10_000, '2026-11-15');
const caseASnapshotFlows = [{ date: '2026-11-15', snapshotId: 'daily-2026-11-15', netExternalFlowHKD: 0, status: 'default_zero' as const }];

/** 個案甲：期初 100,000、期末淨資產 105,000、第 15 日日終入金 10,000。流水未核實。 */
export function caseAUnverified(): MonthlyFactsInput {
  return monthInput({
    opening: snapshot(MONTH_START, [stock(100, 750), cash(25_000)]),
    closing: snapshot(MONTH_END, caseAClosing),
    cashFlows: [caseADeposit],
    snapshotFlows: caseASnapshotFlows,
  });
}
export const caseA = () => confirmAll(caseAUnverified());

/** 與現行排程相同：估值時間為每月一日早上六時。 */
export function caseAMorning(): MonthlyFactsInput {
  return confirmAll(monthInput({
    opening: snapshot('2026-11-01T06:00:05+08:00', [stock(100, 750), cash(25_000)]),
    closing: snapshot('2026-12-01T06:00:07+08:00', caseAClosing),
    cashFlows: [caseADeposit],
    snapshotFlows: caseASnapshotFlows,
  }));
}

/** 個案甲加入兩筆帳戶間轉入轉出，本金配對後不影響外部淨入金。 */
export function caseAWithTransfers(): MonthlyFactsInput {
  const base = caseAUnverified();
  return confirmAll({
    ...base,
    cashFlows: [...base.cashFlows, ...['1', '2'].flatMap((group) => [
      flow(`demo-out-${group}`, 'withdrawal', 3_000, '2026-11-10', { accountSource: 'Futu', transferGroupId: `demo-transfer-${group}` }),
      flow(`demo-in-${group}`, 'deposit', 3_000, '2026-11-10', { accountSource: 'IB', transferGroupId: `demo-transfer-${group}` }),
    ])],
  });
}

const caseBHoldings = (at: string, rates: SnapshotInput['fxRates'], options: Partial<SnapshotInput> = {}) => snapshot(at, [
  stock(4, 50, { currency: 'USD', accountSource: 'Futu', assetId: 'demo-b-1' }),
  stock(6, 50, { currency: 'USD', accountSource: 'IB', assetId: 'demo-b-2' }),
], { fxRates: rates, ...options });

/** 個案乙：同一資產分存兩個帳戶，合共 10 股、500 美元。 */
export function caseB(rates: SnapshotInput['fxRates'] = RATES): MonthlyFactsInput {
  return confirmAll(monthInput({ opening: caseBHoldings(MONTH_START, RATES), closing: caseBHoldings(MONTH_END, rates) }));
}

/** 綜合示範：多種資產、三種幣別、負現金、借貸、內部轉帳及外部入金，全部核實。 */
export function normalScenario(): MonthlyFactsInput {
  const holdings = (scale: number, extraCash: number): SnapshotHoldingInput[] => [
    stock(60, 82.4 * scale, { assetId: 'demo-1', ticker: 'DEMO-US', name: '示範美股', currency: 'USD', accountSource: 'Futu' }),
    stock(40, 82.4 * scale, { assetId: 'demo-2', ticker: 'DEMO-US', name: '示範美股', currency: 'USD', accountSource: 'IB' }),
    stock(1_200, 21.65 * scale, { assetId: 'demo-3', ticker: 'DEMO-HK', name: '示範港股', accountSource: 'Futu' }),
    stock(300, 1_512 * scale, { assetId: 'demo-4', ticker: 'DEMO-JP', name: '示範日股', currency: 'JPY', accountSource: 'IB' }),
    stock(25, 410.2, { assetId: 'demo-5', ticker: 'DEMO-ETF', name: '示範基金', assetType: 'etf', currency: 'USD', accountSource: 'IB' }),
    stock(0.35, 9_800 * scale, { assetId: 'demo-6', ticker: 'DEMO-COIN', name: '示範加密貨幣', assetType: 'crypto', currency: 'USD', accountSource: 'Crypto' }),
    cash(58_000 + extraCash, { assetId: 'demo-7' }),
    cash(-120, { assetId: 'demo-8', ticker: 'CASH-USD', name: '示範美元透支', currency: 'USD', accountSource: 'IB' }),
    { assetId: 'crypto_liabilities', ticker: 'CRYPTO-DEBT', name: '示範借貸', assetType: 'cash', accountSource: 'Crypto', currency: 'USD', quantity: 1, price: -900, isLiability: true },
  ];
  return confirmAll(monthInput({
    opening: snapshot('2026-11-01T06:00:05+08:00', holdings(1, 0), { fxRates: { HKD: 1, USD: 7.7821, JPY: 0.0508 } }),
    closing: snapshot('2026-12-01T06:00:07+08:00', holdings(1.031, 20_000), { fxRates: { HKD: 1, USD: 7.7854, JPY: 0.0512 } }),
    valuations: [
      snapshot('2026-11-14T06:00:04+08:00', holdings(1.012, 0), { fxRates: { HKD: 1, USD: 7.783, JPY: 0.051 } }),
      snapshot('2026-11-15T06:00:04+08:00', holdings(1.015, 20_000), { fxRates: { HKD: 1, USD: 7.783, JPY: 0.051 } }),
    ],
    cashFlows: [
      flow('demo-n-1', 'deposit', 20_000, '2026-11-14', { effectiveAt: '2026-11-14T11:30:00+08:00' }),
      flow('demo-n-2', 'withdrawal', 5_010, '2026-11-20', { accountSource: 'Futu', transferGroupId: 'demo-n-transfer' }),
      flow('demo-n-3', 'deposit', 5_000, '2026-11-20', { accountSource: 'IB', transferGroupId: 'demo-n-transfer' }),
    ],
    snapshotFlows: [{ date: '2026-11-14', snapshotId: 'daily-2026-11-15', netExternalFlowHKD: 20_000, status: 'ledger_recorded' }],
  }));
}

/** 內部轉帳在月底轉出、下月一日才到帳：快照漏計 3,000，計算損益時補回，只有手續費 5 元屬成本。 */
export function transitScenario(): MonthlyFactsInput {
  const accounts = (first: number, second: number) => [
    cash(first, { assetId: 'demo-t-1', accountSource: 'Futu' }), cash(second, { assetId: 'demo-t-2', accountSource: 'IB' }),
  ];
  return confirmAll(monthInput({
    opening: snapshot(MONTH_START, accounts(5_000, 1_000)), closing: snapshot(MONTH_END, accounts(1_995, 1_000)),
    cashFlows: [
      flow('demo-t-out', 'withdrawal', 3_005, '2026-11-30', { accountSource: 'Futu', transferGroupId: 'demo-transit', effectiveAt: '2026-11-30T10:00:00+08:00' }),
      flow('demo-t-in', 'deposit', 3_000, '2026-12-01', { accountSource: 'IB', transferGroupId: 'demo-transit', effectiveAt: '2026-12-01T10:00:00+08:00' }),
    ],
  }));
}

/** 核對示範：綜合個案另加一筆美元入金，入帳匯率取自當日快照，可模擬事後更正匯率。 */
export function reviewScenario(usdRate: number): MonthlyFactsInput {
  const base = normalScenario();
  return {
    ...base, confirmations: [],
    cashFlows: [...base.cashFlows, flow('demo-r-usd', 'deposit', 100, '2026-11-14', { currency: 'USD', effectiveAt: '2026-11-14T11:35:00+08:00' })],
    fxRatesByDate: { '2026-11-14': { HKD: 1, USD: usdRate, JPY: 0.051 } },
  };
}

/** 資料不全：缺少日圓匯率、資產缺價、單邊轉帳、未分類調整及重複疑點。 */
export function incompleteScenario(): MonthlyFactsInput {
  return monthInput({
    opening: snapshot('2026-11-01T06:00:05+08:00', [stock(100, 750), cash(25_000)]),
    closing: snapshot('2026-12-01T08:00:11+08:00', [
      stock(100, 700), cash(45_000),
      stock(300, 1_512, { assetId: 'demo-jp', ticker: 'DEMO-JP', name: '示範日股', currency: 'JPY', accountSource: 'IB', marketValueHKD: 453_600 }),
      stock(10, 1, { assetId: 'demo-missing', ticker: 'DEMO-X', name: '示範缺價股票', price: null, accountSource: 'IB' }),
    ], { fxRates: { HKD: 1, USD: 7.8 }, fallbackAssetCount: 1 }),
    cashFlows: [
      flow('demo-i-1', 'deposit', 10_000, '2026-11-15'),
      flow('demo-i-2', 'deposit', 10_000, '2026-11-15'),
      flow('demo-i-3', 'withdrawal', 3_000, '2026-11-18', { accountSource: 'Futu', transferGroupId: 'demo-i-transfer' }),
      flow('demo-i-4', 'adjustment', 500, '2026-11-21', { accountSource: 'IB' }),
    ],
    snapshotFlows: caseASnapshotFlows,
  });
}
