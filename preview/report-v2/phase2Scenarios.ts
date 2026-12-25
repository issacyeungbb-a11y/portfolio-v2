/** 第二階段的模擬個案：損益歸因、比較基準及交易檢討。全部資料均為虛構。 */
import type { MonthlyFactsInput } from '../../src/types/reportV2';
import type { BenchmarkSeriesInput, PolicyPortfolio, PositionMoveInput, TradeInput } from '../../src/types/reportV2Phase2';
import { cash, confirmAll, flow, MONTH_END, MONTH_START, monthInput, snapshot, stock } from './scenarios.ts';

/** 模擬成交；預設為港元股票，成交時間為香港下午二時。 */
export function trade(id: string, side: 'buy' | 'sell', quantity: number, price: number, date: string, options: Partial<TradeInput> = {}): TradeInput {
  return {
    id, source: '買賣紀錄', eventId: id, ticker: 'DEMO-A', name: '示範股票甲', assetType: 'stock', currency: 'HKD', accountSource: 'Futu',
    side, quantity, price, fees: 0, date, executedAt: `${date}T14:00:00+08:00`, ...options,
  };
}

export function move(id: string, kind: PositionMoveInput['kind'], quantity: number, date: string, options: Partial<PositionMoveInput> = {}): PositionMoveInput {
  return { id, source: '持倉變動', eventId: id, kind, quantity, date, effectiveAt: `${date}T14:00:00+08:00`, ticker: 'DEMO-A', name: '示範股票甲', assetType: 'stock', currency: 'HKD', accountSource: 'Futu', ...options };
}

const futuCash = (amount: number) => cash(amount, { accountSource: 'Futu' });

/** 個案丙：期初 10 股每股 100，以 80 增持 5 股，費用 2，期末每股 90。 */
export const caseC = (): MonthlyFactsInput => confirmAll(monthInput({
  opening: snapshot(MONTH_START, [stock(10, 100), futuCash(1_000)]),
  closing: snapshot(MONTH_END, [stock(15, 90), futuCash(598)]),
  trades: [trade('demo-c-buy', 'buy', 5, 80, '2026-11-12', { fees: 2 })],
}));

/** 個案丁：期初 10 股每股 100，以 110 全數賣出，費用 2，結算至現金。 */
export const caseD = (): MonthlyFactsInput => confirmAll(monthInput({
  opening: snapshot(MONTH_START, [stock(10, 100)]),
  closing: snapshot(MONTH_END, [futuCash(1_098)]),
  trades: [trade('demo-d-sell', 'sell', 10, 110, '2026-11-12', { fees: 2 })],
}));

/** 綜合歸因：匯率、股息、利息、費用、減持、清倉、新買入，全部可核對。 */
export function attributionScenario(): MonthlyFactsInput {
  const us = { currency: 'USD', ticker: 'DEMO-US', name: '示範美股', assetId: 'demo-us' };
  const usd = (amount: number) => cash(amount, { ticker: 'CASH-USD', name: '示範美元現金', currency: 'USD', accountSource: 'Futu', assetId: 'demo-usd' });
  const opening = { HKD: 1, USD: 7.8 };
  const closing = { HKD: 1, USD: 7.75 };
  const day = '2026-11-12';
  return confirmAll(monthInput({
    opening: snapshot(MONTH_START, [
      stock(100, 50, us), stock(200, 30, { ticker: 'DEMO-HK', name: '示範港股', assetId: 'demo-hk' }),
      stock(40, 120, { ticker: 'DEMO-OLD', name: '示範清倉股', assetId: 'demo-old' }), usd(5_000), futuCash(20_000),
    ], { fxRates: opening }),
    // 美元現金：5,000 − 買入 1,041 ＋ 股息 60 − 利息 12；港元現金：20,000 ＋ 賣出 1,595 ＋ 清倉 4,190 ＋ 入金 10,000 − 管理費 50。
    closing: snapshot(MONTH_END, [
      stock(120, 54, us), stock(150, 33, { ticker: 'DEMO-HK', name: '示範港股', assetId: 'demo-hk' }), usd(4_007), futuCash(35_735),
    ], { fxRates: closing }),
    fxRatesByDate: { [day]: { HKD: 1, USD: 7.79 }, '2026-11-20': { HKD: 1, USD: 7.76 } },
    cashFlows: [
      flow('demo-deposit', 'deposit', 10_000, day, { accountSource: 'Futu' }),
      flow('demo-dividend', 'adjustment', 60, '2026-11-20', { accountSource: 'Futu', currency: 'USD', classification: 'income', incomeKind: 'dividend', incomeTicker: 'DEMO-US' }),
      flow('demo-interest', 'adjustment', -12, '2026-11-20', { accountSource: 'Futu', currency: 'USD', classification: 'income', incomeKind: 'interest' }),
      flow('demo-fee', 'adjustment', -50, '2026-11-20', { accountSource: 'Futu', classification: 'fee' }),
    ],
    trades: [
      trade('demo-us-buy', 'buy', 20, 52, day, { ticker: 'DEMO-US', name: '示範美股', currency: 'USD', fees: 1 }),
      trade('demo-hk-sell', 'sell', 50, 32, day, { ticker: 'DEMO-HK', name: '示範港股', fees: 5 }),
      trade('demo-old-sell', 'sell', 40, 105, day, { ticker: 'DEMO-OLD', name: '示範清倉股', fees: 10 }),
    ],
  }));
}

const usPoints = (values: Array<[string, number | null]>) => values.map(([date, value]) => ({ date, value }));
/** 模擬基準數值，並非真實市場數據。 */
export const demoBenchmarks = (): BenchmarkSeriesInput[] => [
  { key: 'sp500', kind: 'total_return_index', symbol: 'DEMO-SPTR', source: '模擬來源', currency: 'USD', points: usPoints([['2026-09-29', 9_800], ['2026-10-30', 10_000], ['2026-11-11', 10_100], ['2026-11-27', 10_300]]) },
  { key: 'nasdaq100', kind: 'adjusted_fund_proxy', symbol: 'DEMO-QTR', source: '模擬來源', currency: 'USD', adjustedFor: ['dividend', 'split'], points: usPoints([['2026-09-29', 480], ['2026-10-30', 500], ['2026-11-11', 495], ['2026-11-27', 490]]) },
  { key: 'bitcoin', kind: 'spot', symbol: 'DEMO-BTC', source: '模擬來源', currency: 'USD', points: ([['2026-10-31', 70_000], ['2026-11-12', 68_000], ['2026-11-30', 66_500]] as const).map(([date, value]) => ({ date, value, at: `${date}T16:00:00Z` })) },
];
export const demoPolicy = (options: Partial<PolicyPortfolio> = {}): PolicyPortfolio => ({
  version: 1, effectiveFrom: '2026-10-01', confirmedAt: '2026-09-28T10:00:00+08:00', rebalance: 'monthly',
  components: [{ key: 'sp500', weight: '0.6' }, { key: 'nasdaq100', weight: '0.3' }, { key: 'cash_hkd', weight: '0.1' }], ...options,
});

/** 第二階段綜合示範：歸因、三種基準、已到期與未到期的成交，以及一組預先連結的換倉。 */
export function decisionScenario(): MonthlyFactsInput {
  const base = attributionScenario();
  const hk = (ticker: string) => ({ ticker, assetType: 'stock', currency: 'HKD' });
  const us = { ticker: 'DEMO-US', assetType: 'stock', currency: 'USD' };
  const covered = (instrument: { ticker: string; assetType: string; currency: string }) => ({ ...instrument, from: '2026-01-01', through: '2026-11-30', source: '模擬來源' });
  const past = (id: string, side: 'buy' | 'sell', quantity: number, price: number, date: string, ticker: string, name: string, fees: number) => trade(id, side, quantity, price, date, { ticker, name, fees });
  return confirmAll({
    ...base,
    trades: [
      ...base.trades!,
      past('demo-past-sell', 'sell', 100, 40, '2026-08-20', 'DEMO-P', '示範舊持股', 20),
      past('demo-past-buy', 'buy', 130, 30, '2026-08-20', 'DEMO-HK', '示範港股', 20),
      past('demo-past-loss', 'buy', 50, 20, '2026-10-05', 'DEMO-Q', '示範試探股', 10),
    ],
    corporateActions: [
      { id: 'demo-div', kind: 'cash_dividend', exDate: '2026-11-16', amountPerShare: 0.5, source: '模擬來源', ...us },
      { id: 'demo-div-p', kind: 'cash_dividend', exDate: '2026-09-10', amountPerShare: 1, source: '模擬來源', ...hk('DEMO-P') },
    ],
    corporateActionCoverage: [covered(us), covered(hk('DEMO-HK')), covered(hk('DEMO-OLD')), covered(hk('DEMO-P')), covered(hk('DEMO-Q'))],
    priceHistory: ([
      ['DEMO-OLD', '2026-11-30', 100], ['DEMO-P', '2026-09-18', 41], ['DEMO-P', '2026-11-18', 38], ['DEMO-HK', '2026-09-18', 29], ['DEMO-HK', '2026-11-18', 32], ['DEMO-Q', '2026-11-04', 17],
    ] as const).map(([ticker, date, price]) => ({ ...hk(ticker), date, price, source: '模擬來源' })),
    fxRatesByDate: { ...base.fxRatesByDate, '2026-10-01': { HKD: 1, USD: 7.78 } },
    benchmarkSeries: demoBenchmarks(), policies: [demoPolicy()],
    switchLinks: [{ id: 'demo-switch', sellTradeIds: ['demo-past-sell'], buyTradeIds: ['demo-past-buy'], linkedAt: '2026-08-20T09:00:00+08:00' }],
    rationales: [
      { tradeId: 'demo-past-buy', reason: '示範理由：估值較低', invalidation: '示範條件：盈利連續兩季倒退', recordedAt: '2026-08-20T09:00:00+08:00' },
      { tradeId: 'demo-past-loss', reason: '示範理由：短期走勢', recordedAt: '2026-11-10T09:00:00+08:00' },
    ],
  });
}

/** 與上例相同，但期末為早上六時：美股已收市，組合與基準同為 11 月 30 日收市，可以計算差距。 */
export function alignedDecisionScenario(): MonthlyFactsInput {
  const base = decisionScenario();
  const at = '2026-12-01T06:00:00+08:00';
  const holdings = base.closing!.holdings.map(({ priceAsOf: _time, priceEvidence: _evidence, ...holding }) => holding);
  const values: Record<string, { date: string; value: number; at?: string }> = {
    sp500: { date: '2026-11-30', value: 10_350 }, nasdaq100: { date: '2026-11-30', value: 492 }, bitcoin: { date: '2026-11-30', value: 66_400, at: '2026-11-30T21:55:00Z' },
  };
  return confirmAll({
    ...base, closing: snapshot(at, holdings, { fxRates: base.closing!.fxRates }),
    benchmarkSeries: base.benchmarkSeries!.map((series) => ({ ...series, points: [...series.points, values[series.key]] })),
  });
}
