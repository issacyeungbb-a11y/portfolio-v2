import { calculateSettlementCashDelta, SETTLEMENT_CURRENCY } from '../src/lib/portfolio/tradeSettlement.js';
import { parseDecimal, sum, toText, ZERO } from '../src/lib/reportV2/decimal.js';
import { instant, numeric, text, type Stored } from './reportV2Shared.js';
import type { CashFlowRecord } from '../src/types/reportV2';
import type { PositionMoveInput, TradeInput } from '../src/types/reportV2Phase2';

export const CRYPTO_CENTRE = '加密管理中心';
export const FUNDING_PREFIX = 'crypto_funding_';
const TRADE_LEDGER = '交易紀錄';
/** 現有系統以美元等值記帳的穩定幣；與美元的偏離會反映在該穩定幣持倉本身的價格影響。 */
const DOLLAR_COINS = new Set(['USD', 'USDT', 'USDC']);

/** 交易紀錄轉為歸因輸入；欠缺的數量、價格或費用保留空值，不當作零。 */
export function toTradeInput(document: Stored): TradeInput[] {
  if (document.recordType === 'seed' || document.recordType === 'asset_created') return [];
  const execution = document.execution as { at?: unknown } | undefined;
  const [quantity, price, fees] = [numeric(document.quantity), numeric(document.price), numeric(document.fees)];
  const currency = text(document.currency) ?? '';
  const accountSource = text(document.accountSource) ?? 'unknown';
  const side = document.transactionType === 'sell' ? 'sell' as const : document.transactionType === 'buy' ? 'buy' as const : null;
  return [{
    id: document.id, source: TRADE_LEDGER, ticker: text(document.symbol) ?? '', name: text(document.assetName) ?? undefined,
    assetType: text(document.assetType) ?? 'unknown', currency, accountSource,
    // 買賣方向不明時令數量失效，整宗成交列為無效，不推測方向。
    side: side ?? 'buy', quantity: side ? quantity : null, price, fees, date: text(document.date),
    ...(execution?.at ? { executedAt: text(execution.at) } : {}),
    recordedAt: instant(document.createdAt), changedAt: instant(document.updatedAt),
    // 帳目實際入帳的是按系統固定匯率折算的美元金額，須按實際入帳核對現金。
    settlement: {
      accountSource: text(document.settlementAccountSource) ?? accountSource, currency: SETTLEMENT_CURRENCY,
      amount: side && quantity !== null && price !== null && fees !== null
        ? calculateSettlementCashDelta({ recordType: 'trade', transactionType: side, quantity, price, fees, currency }) : null,
    },
  }];
}

/** 期內以「新增資產」直接建立而期初沒有的持倉：沒有買入紀錄，不可當作盈利或無成本。 */
export function toPositionCreated(document: Stored, openingAssets: Set<string | undefined>): PositionMoveInput[] {
  if (document.recordType !== 'seed' || document.note !== '新增資產' || openingAssets.has(text(document.assetId) ?? undefined)) return [];
  return [{
    id: document.id, source: TRADE_LEDGER, ticker: text(document.symbol) ?? '', name: text(document.assetName) ?? undefined, assetType: text(document.assetType) ?? 'unknown',
    currency: text(document.currency) ?? '', accountSource: text(document.accountSource) ?? 'unknown', kind: 'position_created', quantity: numeric(document.quantity), date: text(document.date),
  }];
}

export const cryptoEventId = (movement: Stored) => (text(movement.fundingId) ? `crypto-funding:${text(movement.fundingId)}` : `crypto-movement:${movement.id}`);

/** 加密管理中心的往來。同一帳戶內的錢包轉移、質押及抵押不改變總數量，無須列入。 */
export function cryptoRecords(movements: Stored[], ledger: CashFlowRecord[]): { trades: TradeInput[]; moves: PositionMoveInput[] } {
  const trades: TradeInput[] = [];
  const moves: PositionMoveInput[] = [];
  const base = (symbol: string) => ({ source: CRYPTO_CENTRE, ticker: symbol, assetType: 'crypto', currency: 'USD', accountSource: 'Crypto' });
  const netBySymbol = (movement: Stored) => {
    const totals = new Map<string, bigint>();
    for (const leg of Array.isArray(movement.legs) ? movement.legs as Array<Record<string, unknown>> : []) {
      const symbol = text(leg.symbol) ?? '';
      totals.set(symbol, (totals.get(symbol) ?? ZERO) + (parseDecimal(leg.delta) ?? ZERO));
    }
    return [...totals.entries()].filter(([, quantity]) => quantity !== ZERO);
  };
  const external = new Map<string, Stored[]>();
  for (const movement of movements) {
    const symbol = text(movement.symbol) ?? '';
    const date = text(movement.date);
    const recordedAt = instant(movement.createdAt);
    if (movement.type === 'buy' || movement.type === 'sell') {
      const quote = (text(movement.quoteCurrency) ?? 'USD').toUpperCase();
      const total = parseDecimal(movement.totalAmount);
      trades.push({
        id: movement.id, ...base(symbol), side: movement.type, quantity: numeric(movement.quantity), price: numeric(movement.unitPrice), fees: numeric(movement.fees),
        currency: DOLLAR_COINS.has(quote) ? 'USD' : quote, positionCurrency: 'USD', date, recordedAt,
        settlement: {
          accountSource: 'Crypto', currency: 'USD', amount: total === null ? null : toText(movement.type === 'buy' ? -total : total),
          ...(quote === 'USD' ? {} : { ticker: quote }),
        },
      });
    } else if (movement.type === 'transfer_in' || movement.type === 'transfer_out') {
      external.set(cryptoEventId(movement), [...(external.get(cryptoEventId(movement)) ?? []), movement]);
    } else {
      // 質押收益列為實物收益；人手更改數量沒有來源，不可當作成交或盈虧。
      const kind = movement.type === 'staking_reward' ? 'reward' as const : 'manual_adjustment' as const;
      for (const [code, quantity] of netBySymbol(movement)) moves.push({ id: `${movement.id}:${code}`, ...base(code), kind, quantity: toText(quantity), date, recordedAt });
    }
  }
  // 外部轉入轉出按事件合計，與資金流水帳使用相同編號，令同一筆資金只計一次。
  for (const [eventId, entries] of external) {
    const originalDate = ledger.find((record) => record.eventId === eventId)?.date ?? null;
    const signed = (list: Stored[]) => sum(list.map((entry) => (entry.type === 'transfer_out' ? -(parseDecimal(entry.quantity) ?? ZERO) : parseDecimal(entry.quantity) ?? ZERO)));
    const original = originalDate === null ? [] : entries.filter((entry) => text(entry.date) === originalDate);
    const later = entries.filter((entry) => !original.includes(entry));
    for (const [id, list] of [[eventId, original], [originalDate === null ? eventId : `${eventId}:correction`, later]] as const) {
      const quantity = signed(list);
      const last = list.at(-1);
      if (last && quantity !== ZERO) moves.push({ id: `${id}:position`, ...base(text(last.symbol) ?? ''), eventId: id, kind: 'external_transfer', quantity: toText(quantity), date: text(last.date), recordedAt: instant(last.createdAt) });
    }
  }
  return { trades, moves };
}
