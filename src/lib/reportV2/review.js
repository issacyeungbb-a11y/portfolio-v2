import { parseDecimal, sum, toText, ZERO } from "./decimal.js";
function evidenceOf(flows, accountSource) {
  const entries = flows.entries.filter((entry) => entry.accountSource === accountSource);
  return {
    netExternalHKD: toText(sum(entries.filter((entry) => entry.classification === "external").map((entry) => parseDecimal(entry.amountHKD) ?? ZERO))),
    records: entries.map(({ id, date, effectiveAt, classification, amountLocal, currency, fxRate, fxSource, fxEvidence, amountHKD }) => ({ id, date, effectiveAt, classification, amountLocal, currency, fxRate, fxSource, ...fxEvidence ? { fxEvidence } : {}, amountHKD }))
  };
}
function markInvalidated(confirmations, flows, at) {
  const invalidated = [];
  const next = confirmations.map((entry) => {
    const digest = flows.digestByAccount[entry.accountSource];
    if (entry.invalidatedAt || digest === void 0 || digest === entry.digest) return entry;
    const outdated = { ...entry, invalidatedAt: at };
    invalidated.push({ ...outdated, current: evidenceOf(flows, entry.accountSource) });
    return outdated;
  });
  return { confirmations: next, invalidated };
}
export {
  evidenceOf,
  markInvalidated
};
