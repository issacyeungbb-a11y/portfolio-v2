import { calculateSettlementCashDelta, SETTLEMENT_CURRENCY } from "../src/lib/portfolio/tradeSettlement.js";
import { parseDecimal, sum, toText, ZERO } from "../src/lib/reportV2/decimal.js";
import { instant, numeric, text } from "./reportV2Shared.js";
const CRYPTO_CENTRE = "\u52A0\u5BC6\u7BA1\u7406\u4E2D\u5FC3";
const FUNDING_PREFIX = "crypto_funding_";
const TRADE_LEDGER = "\u4EA4\u6613\u7D00\u9304";
const DOLLAR_COINS = /* @__PURE__ */ new Set(["USD", "USDT", "USDC"]);
function toTradeInput(document) {
  if (document.recordType === "seed" || document.recordType === "asset_created") return [];
  const execution = document.execution;
  const [quantity, price, fees] = [numeric(document.quantity), numeric(document.price), numeric(document.fees)];
  const currency = text(document.currency) ?? "";
  const accountSource = text(document.accountSource) ?? "unknown";
  const side = document.transactionType === "sell" ? "sell" : document.transactionType === "buy" ? "buy" : null;
  return [{
    id: document.id,
    source: TRADE_LEDGER,
    ticker: text(document.symbol) ?? "",
    name: text(document.assetName) ?? void 0,
    assetType: text(document.assetType) ?? "unknown",
    currency,
    accountSource,
    // 買賣方向不明時令數量失效，整宗成交列為無效，不推測方向。
    side: side ?? "buy",
    quantity: side ? quantity : null,
    price,
    fees,
    date: text(document.date),
    ...execution?.at ? { executedAt: text(execution.at) } : {},
    recordedAt: instant(document.createdAt),
    changedAt: instant(document.updatedAt),
    // 帳目實際入帳的是按系統固定匯率折算的美元金額，須按實際入帳核對現金。
    settlement: {
      accountSource: text(document.settlementAccountSource) ?? accountSource,
      currency: SETTLEMENT_CURRENCY,
      amount: side && quantity !== null && price !== null && fees !== null ? calculateSettlementCashDelta({ recordType: "trade", transactionType: side, quantity, price, fees, currency }) : null
    }
  }];
}
function toPositionCreated(document, openingAssets) {
  if (document.recordType !== "seed" || document.note !== "\u65B0\u589E\u8CC7\u7522" || openingAssets.has(text(document.assetId) ?? void 0)) return [];
  return [{
    id: document.id,
    source: TRADE_LEDGER,
    ticker: text(document.symbol) ?? "",
    name: text(document.assetName) ?? void 0,
    assetType: text(document.assetType) ?? "unknown",
    currency: text(document.currency) ?? "",
    accountSource: text(document.accountSource) ?? "unknown",
    kind: "position_created",
    quantity: numeric(document.quantity),
    date: text(document.date)
  }];
}
const cryptoEventId = (movement) => text(movement.fundingId) ? `crypto-funding:${text(movement.fundingId)}` : `crypto-movement:${movement.id}`;
function cryptoRecords(movements, ledger) {
  const trades = [];
  const moves = [];
  const base = (symbol) => ({ source: CRYPTO_CENTRE, ticker: symbol, assetType: "crypto", currency: "USD", accountSource: "Crypto" });
  const netBySymbol = (movement) => {
    const totals = /* @__PURE__ */ new Map();
    for (const leg of Array.isArray(movement.legs) ? movement.legs : []) {
      const symbol = text(leg.symbol) ?? "";
      totals.set(symbol, (totals.get(symbol) ?? ZERO) + (parseDecimal(leg.delta) ?? ZERO));
    }
    return [...totals.entries()].filter(([, quantity]) => quantity !== ZERO);
  };
  const external = /* @__PURE__ */ new Map();
  for (const movement of movements) {
    const symbol = text(movement.symbol) ?? "";
    const date = text(movement.date);
    const recordedAt = instant(movement.createdAt);
    if (movement.type === "buy" || movement.type === "sell") {
      const quote = (text(movement.quoteCurrency) ?? "USD").toUpperCase();
      const total = parseDecimal(movement.totalAmount);
      trades.push({
        id: movement.id,
        ...base(symbol),
        side: movement.type,
        quantity: numeric(movement.quantity),
        price: numeric(movement.unitPrice),
        fees: numeric(movement.fees),
        currency: DOLLAR_COINS.has(quote) ? "USD" : quote,
        positionCurrency: "USD",
        date,
        recordedAt,
        settlement: {
          accountSource: "Crypto",
          currency: "USD",
          amount: total === null ? null : toText(movement.type === "buy" ? -total : total),
          ...quote === "USD" ? {} : { ticker: quote }
        }
      });
    } else if (movement.type === "transfer_in" || movement.type === "transfer_out") {
      external.set(cryptoEventId(movement), [...external.get(cryptoEventId(movement)) ?? [], movement]);
    } else {
      const kind = movement.type === "staking_reward" ? "reward" : "manual_adjustment";
      for (const [code, quantity] of netBySymbol(movement)) moves.push({ id: `${movement.id}:${code}`, ...base(code), kind, quantity: toText(quantity), date, recordedAt });
    }
  }
  for (const [eventId, entries] of external) {
    const originalDate = ledger.find((record) => record.eventId === eventId)?.date ?? null;
    const signed = (list) => sum(list.map((entry) => entry.type === "transfer_out" ? -(parseDecimal(entry.quantity) ?? ZERO) : parseDecimal(entry.quantity) ?? ZERO));
    const original = originalDate === null ? [] : entries.filter((entry) => text(entry.date) === originalDate);
    const later = entries.filter((entry) => !original.includes(entry));
    for (const [id, list] of [[eventId, original], [originalDate === null ? eventId : `${eventId}:correction`, later]]) {
      const quantity = signed(list);
      const last = list.at(-1);
      if (last && quantity !== ZERO) moves.push({ id: `${id}:position`, ...base(text(last.symbol) ?? ""), eventId: id, kind: "external_transfer", quantity: toText(quantity), date: text(last.date), recordedAt: instant(last.createdAt) });
    }
  }
  return { trades, moves };
}
export {
  CRYPTO_CENTRE,
  FUNDING_PREFIX,
  cryptoEventId,
  cryptoRecords,
  toPositionCreated,
  toTradeInput
};
