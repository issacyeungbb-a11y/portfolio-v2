import { convertCurrency } from "../currency.js";
const SETTLEMENT_CURRENCY = "USD";
function calculateCashDelta(entry) {
  if (entry.recordType !== "trade") {
    return 0;
  }
  const grossAmount = entry.quantity * entry.price;
  return entry.transactionType === "buy" ? -(grossAmount + entry.fees) : grossAmount - entry.fees;
}
function convertToSettlementAmount(amount, currency) {
  const converted = convertCurrency(amount, currency, SETTLEMENT_CURRENCY);
  return Math.round(converted * 100) / 100;
}
function calculateSettlementCashDelta(entry) {
  return convertToSettlementAmount(calculateCashDelta(entry), entry.currency);
}
export {
  SETTLEMENT_CURRENCY,
  calculateCashDelta,
  calculateSettlementCashDelta,
  convertToSettlementAmount
};
