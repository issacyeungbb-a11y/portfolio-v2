import { multiply, parseDecimal, sum, toNumber, toText, ZERO } from "./decimal.js";
import { digestOf } from "./digest.js";
import { defaultClassification, flowDate, resolveFlowRate } from "./flows.js";
import { parseInstant } from "./period.js";
function buildHoldingCaptureFields(holding) {
  const notMarketQuote = holding.managedManualPrice === true || /^(?:manual$|AI price fallback)/.test(holding.priceSourceName ?? "");
  return {
    // 市場報價時間；原有 priceAsOf 欄保存的是抓取價格的時間。
    quoteAsOf: notMarketQuote ? null : holding.priceAsOf ?? null,
    isLiability: holding.managedCryptoLiability === true || holding.symbol === "CRYPTO-DEBT"
  };
}
function buildFlowCapture(date, records, ratesOfDate) {
  if (records === null) return { date, status: "unavailable", netExternalFlowHKD: null, recordCount: 0, digest: null };
  const rates = { [date]: ratesOfDate };
  const entries = records.map((raw) => ({ date, ...raw })).filter((record) => (flowDate(record) ?? date) === date).map((record) => {
    const amount = parseDecimal(record.amount);
    const classification = defaultClassification(record);
    const { rate, source } = typeof record.currency === "string" && record.currency ? resolveFlowRate(record, date, rates) : { rate: null, source: "missing" };
    const signed = amount === null || amount === ZERO || record.type !== "adjustment" && amount < ZERO ? null : record.type === "withdrawal" ? -amount : amount;
    const value = classification !== null && classification !== "external" ? ZERO : classification === null || signed === null || rate === null ? null : multiply(signed, rate);
    return { record, amount, classification, fxRate: rate === null ? null : toText(rate), fxSource: source, value };
  });
  const complete = entries.every((entry) => entry.value !== null);
  return {
    date,
    // 任何一筆未能分類或換算，都不可當作已知金額。
    status: complete ? "ledger_recorded" : "unavailable",
    netExternalFlowHKD: complete ? toNumber(sum(entries.map((entry) => entry.value))) : null,
    recordCount: entries.length,
    digest: digestOf(entries.map(({ record, amount, classification, fxRate, fxSource }) => ({
      id: record.id,
      type: record.type ?? null,
      amount: amount === null ? null : toText(amount),
      currency: record.currency ?? null,
      accountSource: record.accountSource ?? null,
      classification,
      effectiveAt: parseInstant(record.effectiveAt),
      fxRate,
      fxSource
    })).sort((left, right) => left.id.localeCompare(right.id))),
    rates: entries.map(({ record, fxRate, fxSource }) => ({ id: record.id, fxRate, fxSource }))
  };
}
export {
  buildFlowCapture,
  buildHoldingCaptureFields
};
