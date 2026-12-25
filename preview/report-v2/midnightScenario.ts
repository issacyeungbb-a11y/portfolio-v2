/**
 * 零時估值重建的隔離模擬。全部持倉、價格及事件均為虛構，供測試及獨立預覽共用。
 */
import {
  borrowingEvent, buildMidnightValuation, cashFlowEvent, selectContinuousPrice, selectListedPrice, tradeEvent, withMidnightValuations,
  type HoldingIdentity, type MarketSession, type MidnightPrice, type PriceBar, type StateEvent,
} from '../../src/lib/reportV2/midnight.js';
import { MINUTE_MS, parseInstant } from '../../src/lib/reportV2/period.js';
import type { AssetTransactionEntry } from '../../src/types/portfolio';
import type { MonthlyFactsInput, SnapshotHoldingInput, SnapshotInput } from '../../src/types/reportV2';
import { cash, confirmAll, flow, monthInput, snapshot, stock } from './scenarios.ts';

const ms = (at: string) => parseInstant(at)!;
const NOVEMBER = ms('2026-11-01T00:00:00+08:00');
const DECEMBER = ms('2026-12-01T00:00:00+08:00');

/** 模擬某一刻前後的五分鐘線；截止後開始的兩條不可採用。 */
const barsAround = (cutoff: number, before: number, after: number): PriceBar[] => [
  { startAt: cutoff - 10 * MINUTE_MS, endAt: cutoff - 5 * MINUTE_MS, close: before - 1, volume: 900 },
  { startAt: cutoff - 5 * MINUTE_MS, endAt: cutoff, close: before, volume: 700 },
  { startAt: cutoff, endAt: cutoff + 5 * MINUTE_MS, close: after, volume: 800 },
  { startAt: cutoff + 5 * MINUTE_MS, endAt: cutoff + 10 * MINUTE_MS, close: after, volume: 800 },
];
const session = (date: string, openAt: string, closeAt: string): MarketSession => ({ date, openAt: ms(openAt), closeAt: ms(closeAt) });
/** 十一月一日零時為紐約星期六正午，全部上市市場休市；十二月一日零時美股正在交易。 */
export const demoSessions = {
  USD: [session('2026-10-30', '2026-10-30T09:30:00-04:00', '2026-10-30T16:00:00-04:00'), session('2026-11-30', '2026-11-30T09:30:00-05:00', '2026-11-30T16:00:00-05:00')],
  HKD: [session('2026-10-30', '2026-10-30T09:30:00+08:00', '2026-10-30T16:00:00+08:00'), session('2026-11-30', '2026-11-30T09:30:00+08:00', '2026-11-30T16:00:00+08:00')],
  JPY: [session('2026-10-30', '2026-10-30T09:00:00+09:00', '2026-10-30T15:30:00+09:00'), session('2026-11-30', '2026-11-30T09:00:00+09:00', '2026-11-30T15:30:00+09:00')],
};
const SOURCE = '模擬報價來源';
const listedQuote = (currency: 'USD' | 'HKD' | 'JPY', cutoff: number, closes: Record<string, number>, bars: PriceBar[] = []) =>
  selectListedPrice({ source: SOURCE, currency, bars, closes: Object.entries(closes).map(([date, close]) => ({ date, close })) }, demoSessions[currency], cutoff);
const spot = (currency: string, cutoff: number, before: number, after: number) => selectContinuousPrice({ source: SOURCE, currency, closes: [], bars: barsAround(cutoff, before, after) }, cutoff);
/** 外匯週末休市，以香港星期六凌晨收市前的報價為準。 */
const fridayFx = (rate: number) => selectContinuousPrice({ source: SOURCE, currency: 'HKD', closes: [], bars: barsAround(ms('2026-10-31T04:55:00+08:00'), rate, rate) }, NOVEMBER);

export function demoQuotes(cutoff: 'opening' | 'closing'): { quotes: Record<string, MidnightPrice>; fx: Record<string, MidnightPrice> } {
  const at = cutoff === 'opening' ? NOVEMBER : DECEMBER;
  return cutoff === 'opening'
    ? { quotes: {
        'DEMO-US|USD': listedQuote('USD', at, { '2026-10-30': 48 }), 'DEMO-ETF|USD': listedQuote('USD', at, { '2026-10-30': 30 }),
        'DEMO-HK|HKD': listedQuote('HKD', at, { '2026-10-30': 20 }), 'DEMO-JP|JPY': listedQuote('JPY', at, { '2026-10-30': 1_500 }),
        'DEMO-COIN|USD': spot('USD', at, 400, 390),
      }, fx: { USD: fridayFx(7.78), JPY: fridayFx(0.051) } }
    : { quotes: {
        // 美股零時成交價 50 美元，早上六時已收市於 53 美元。
        'DEMO-US|USD': listedQuote('USD', at, { '2026-11-30': 53 }, barsAround(at, 50, 51)), 'DEMO-ETF|USD': listedQuote('USD', at, { '2026-11-30': 33 }, barsAround(at, 32, 33)),
        'DEMO-HK|HKD': listedQuote('HKD', at, { '2026-11-30': 21 }), 'DEMO-JP|JPY': listedQuote('JPY', at, { '2026-11-30': 1_600 }),
        'DEMO-COIN|USD': spot('USD', at, 420, 380),
      }, fx: { USD: spot('HKD', at, 7.8, 7.79), JPY: spot('HKD', at, 0.052, 0.0515) } };
}

const us = (quantity: number, price: number) => stock(quantity, price, { assetId: 'm-us', ticker: 'DEMO-US', name: '示範美股', currency: 'USD', accountSource: 'IB' });
const etf = (quantity: number, price: number) => stock(quantity, price, { assetId: 'm-etf', ticker: 'DEMO-ETF', name: '示範基金', assetType: 'etf', currency: 'USD', accountSource: 'IB' });
const hk = (quantity: number, price: number) => stock(quantity, price, { assetId: 'm-hk', ticker: 'DEMO-HK', name: '示範港股' });
const jp = (quantity: number, price: number) => stock(quantity, price, { assetId: 'm-jp', ticker: 'DEMO-JP', name: '示範日股', currency: 'JPY', accountSource: 'IB' });
const coin = (quantity: number, price: number) => stock(quantity, price, { assetId: 'm-coin', ticker: 'DEMO-COIN', name: '示範加密貨幣', assetType: 'crypto', currency: 'USD', accountSource: 'Crypto' });
const usdCash = (amount: number) => cash(amount, { assetId: 'm-usd', ticker: 'CASH-USD', name: '示範美元現金', currency: 'USD', accountSource: 'IB' });
const hkdCash = (amount: number) => cash(amount, { assetId: 'm-hkd', ticker: 'CASH-HKD', name: '示範港元現金' });
export const debtIdentity: HoldingIdentity = { assetId: 'm-debt', ticker: 'DEBT', name: '示範融資', assetType: 'cash', accountSource: 'IB', currency: 'USD', isLiability: true };
const debt = (amount: number): SnapshotHoldingInput => ({ ...debtIdentity, quantity: 1, price: -amount });

/** 早上六時快照：保存當時（而非零時）的數量、餘額、價格及匯率。 */
export const demoMorning = {
  opening: (): SnapshotInput => snapshot('2026-11-01T06:00:05+08:00', [us(100, 48), etf(50, 30), hk(1_000, 20), jp(200, 1_500), coin(5, 390), usdCash(2_000), hkdCash(30_000), debt(1_000)],
    { fxRates: { HKD: 1, USD: 7.78, JPY: 0.051 } }),
  // 示範基金在凌晨全數賣出，因此六時快照已沒有這一項。
  closing: (): SnapshotInput => snapshot('2026-12-01T06:00:07+08:00', [us(140, 53), hk(1_000, 21), jp(200, 1_600), coin(5, 380), usdCash(2_097), hkdCash(40_000), debt(1_500)],
    { fxRates: { HKD: 1, USD: 7.79, JPY: 0.0515 }, includedFlowEventIds: ['m-deposit-late'] }),
};

export const demoTrade = (id: string, options: Partial<AssetTransactionEntry>): AssetTransactionEntry => ({
  id, assetId: 'm-us', assetName: '示範美股', symbol: 'DEMO-US', assetType: 'stock', accountSource: 'IB', settlementAccountSource: 'IB', recordType: 'trade',
  transactionType: 'buy', quantity: 1, price: 1, fees: 0, currency: 'USD', date: '2026-11-30', realizedPnlHKD: 0, ...options,
});
const newYork = (at: string) => ({ at: `${at}-05:00`, timeZone: 'America/New_York', source: '模擬成交單' });

/** 截止前後各種情況：已反映、未反映、須倒推、須補上及毋須處理。 */
export const demoTrades = (): AssetTransactionEntry[] => [
  // 零時前成交並已登記：快照已正確反映，維持不變。
  demoTrade('m-t-kept', { quantity: 10, price: 49, fees: 1, date: '2026-11-30', execution: newYork('2026-11-30T09:45:00'), createdAt: '2026-11-30T23:10:00+08:00' }),
  // 凌晨二時才買入 30 股，六時快照已包含：須扣除股數並加回現金 1,561 美元。
  demoTrade('m-t-late-buy', { quantity: 30, price: 52, fees: 1, execution: newYork('2026-11-30T13:00:00'), createdAt: '2026-12-01T02:05:00+08:00' }),
  // 凌晨四時全數賣出示範基金：須還原 50 股並扣回現金 1,649 美元。
  demoTrade('m-t-late-sell', { assetId: 'm-etf', assetName: '示範基金', symbol: 'DEMO-ETF', assetType: 'etf', transactionType: 'sell', quantity: 50, price: 33, fees: 1, execution: newYork('2026-11-30T15:00:00'), createdAt: '2026-12-01T04:10:00+08:00' }),
  // 零時前買入 10 股，翌日中午才登記：快照沒有包含，須補上並扣除現金 501 美元。
  demoTrade('m-t-backfill', { quantity: 10, price: 50, fees: 1, execution: newYork('2026-11-30T10:30:00'), createdAt: '2026-12-01T12:00:00+08:00' }),
  // 十二月的買賣，快照亦沒有包含：毋須處理。
  demoTrade('m-t-next', { quantity: 5, price: 54, date: '2026-12-02', createdAt: '2026-12-02T23:00:00+08:00' }),
];
export const demoFlows = [
  // 零時後入金 10,000 港元，六時快照已包含：須扣除，並歸入十二月。
  flow('m-deposit-late', 'deposit', 10_000, '2026-12-01', { effectiveAt: '2026-12-01T01:30:00+08:00' }),
];
/** 凌晨三時借入 500 美元：須同時扣減負債及現金。 */
export const demoBorrowing = { id: 'm-borrow-late', at: '2026-12-01T03:00:00+08:00', date: '2026-12-01', liability: debtIdentity, direction: 'borrow' as const, amount: 500, reflected: true };

export function closingEvents(morning = demoMorning.closing(), trades = demoTrades()): StateEvent[] {
  return [
    ...trades.map((trade) => tradeEvent(trade, morning)),
    ...demoFlows.map((entry) => cashFlowEvent(entry, morning, DECEMBER)),
    borrowingEvent(demoBorrowing, morning),
  ].filter((event): event is StateEvent => event !== null);
}

export function midnightDemo(options: { trades?: AssetTransactionEntry[]; quotes?: ReturnType<typeof demoQuotes>; debtStoredPositive?: boolean } = {}) {
  const morning = demoMorning.closing();
  // 對照：同一筆負債改以正數保存，結果必須相同。
  if (options.debtStoredPositive) morning.holdings = morning.holdings.map((row) => (row.assetId === debtIdentity.assetId ? { ...row, price: 1_500 } : row));
  const opening = buildMidnightValuation({ morning: demoMorning.opening(), cutoffDate: '2026-11-01', events: [], ...demoQuotes('opening') });
  const closing = buildMidnightValuation({ morning, cutoffDate: '2026-12-01', events: closingEvents(morning, options.trades), ...(options.quotes ?? demoQuotes('closing')) });
  const before: MonthlyFactsInput = confirmAll(monthInput({ opening: demoMorning.opening(), closing: morning, cashFlows: demoFlows }));
  const { input, usable } = withMidnightValuations(before, opening, closing);
  return { before, after: confirmAll(input), usable, opening, closing };
}

/** 對照：同一筆凌晨買入沒有填寫成交時間，只有日期。 */
export const demoTradesWithoutTime = () => demoTrades().map((trade) => (trade.id === 'm-t-late-buy' ? { ...trade, execution: undefined } : trade));
