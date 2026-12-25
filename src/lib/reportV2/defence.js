import { absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { isStablecoin, profileFinder, riskKey } from "./exposure.js";
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, toHongKongIso } from "./period.js";
import { convertStrict, isBorrowing } from "./valuation.js";
const AAVE_MAX_AGE_MS = DAY_MS;
const DEBT_TOLERANCE = decimal("0.01");
function currentLoans(loans, valuationMs) {
  const today = hongKongDate(valuationMs);
  const latest = /* @__PURE__ */ new Map();
  for (const loan of loans) {
    if (hongKongMidnight(loan.asOf) === null || loan.asOf > today) continue;
    if ((latest.get(loan.id)?.asOf ?? "") <= loan.asOf) latest.set(loan.id, loan);
  }
  return [...latest.values()].filter((loan) => (parseDecimal(loan.principal) ?? ONE) !== ZERO);
}
function currentAave(positions, valuationMs) {
  const latest = /* @__PURE__ */ new Map();
  const timeOf = (entry) => parseInstant(entry?.asOf) ?? -Infinity;
  for (const position of positions) {
    if (timeOf(position) > valuationMs) continue;
    if (!latest.has(position.id) || timeOf(position) >= timeOf(latest.get(position.id))) latest.set(position.id, position);
  }
  return [...latest.values()];
}
function effectivePolicy(versions, date) {
  const effective = versions.filter((entry) => hongKongMidnight(entry.effectiveFrom) !== null && entry.effectiveFrom <= date).sort((left, right) => left.version - right.version);
  return effective.filter((entry) => entry.confirmed).at(-1) ?? effective.at(-1) ?? null;
}
function buildDefence(rows, risk, rates, valuationMs, policyDate) {
  const today = hongKongDate(valuationMs);
  const profileOf = profileFinder(risk.profiles);
  const totals = { cash: ZERO, restricted: ZERO, treasury_bill: ZERO, pledged: ZERO, bond: ZERO, stablecoin: ZERO, negative_cash: ZERO, borrowing: ZERO, other_negative: ZERO };
  for (const { row, currency, hkd } of rows) {
    if (hkd === null) continue;
    const ref = { ticker: row.ticker, name: row.name, assetType: row.assetType, currency };
    const mark = profileOf(ref)?.defence;
    if (isBorrowing(row)) totals.borrowing -= hkd;
    else if (row.assetType === "cash") {
      if (hkd < ZERO) totals.negative_cash -= hkd;
      else totals[mark?.kind === "restricted" ? "restricted" : "cash"] += hkd;
    } else if (hkd < ZERO) totals.other_negative -= hkd;
    else if (row.assetType === "bond") {
      const bill = mark?.kind === "treasury_bill" && mark.maturity >= today && mark.maturity <= shiftDate(today, 366);
      totals[!bill ? "bond" : mark.pledged ? "pledged" : "treasury_bill"] += hkd;
    } else if (isStablecoin(ref)) totals.stablecoin += hkd;
  }
  const policy = effectivePolicy(risk.defence, policyDate);
  const loans = currentLoans(risk.loans, valuationMs).map((loan) => {
    const converted = convertStrict(parseDecimal(loan.principal) ?? ZERO, loan.currency, "HKD", rates);
    return { loan, hkd: converted.ok && parseDecimal(loan.principal) !== null ? converted.value : null };
  });
  const known = loans.every((entry) => entry.hkd !== null) ? sum(loans.map((entry) => entry.hkd)) : null;
  const text = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, toText(value)]));
  return {
    cashHKD: text.cash,
    restrictedCashHKD: text.restricted,
    treasuryBillHKD: text.treasury_bill,
    pledgedBillHKD: text.pledged,
    otherBondHKD: text.bond,
    stablecoinHKD: text.stablecoin,
    negativeCashHKD: text.negative_cash,
    borrowingHKD: text.borrowing,
    otherNegativeHKD: text.other_negative,
    policy: policy ? {
      status: policy.confirmed ? "applied" : "example",
      version: policy.version,
      include: policy.include,
      deduct: policy.deduct,
      reason: policy.reason,
      netHKD: toText(sum(policy.include.map((key) => totals[key])) - sum(policy.deduct.map((key) => totals[key])))
    } : { status: "not_configured", version: null, include: [], deduct: [], netHKD: null, reason: null },
    loans: loans.map(({ loan, hkd }) => ({
      name: loan.name,
      currency: loan.currency,
      principal: toText(parseDecimal(loan.principal) ?? ZERO),
      valueHKD: hkd === null ? null : toText(hkd),
      dueDate: loan.dueDate,
      asOf: loan.asOf,
      status: loan.dueDate === null ? "open_ended" : loan.dueDate < today ? "overdue" : "dated"
    })),
    undatedBorrowingHKD: known === null ? null : toText(totals.borrowing > known ? totals.borrowing - known : ZERO),
    loanReasons: known === null ? ["fx_missing"] : known > totals.borrowing ? ["loan_exceeds_borrowing"] : []
  };
}
function assess(position, valuationMs) {
  const at = parseInstant(position.asOf);
  const reasons = /* @__PURE__ */ new Set();
  if (at === null) reasons.add("aave_time_missing");
  else if (valuationMs - at > AAVE_MAX_AGE_MS) reasons.add("aave_stale");
  const amounts = (rows, side) => rows.map((row) => {
    const [quantity, price] = [parseDecimal(row.quantity), parseDecimal(row.price)];
    if (quantity === null || quantity < ZERO) reasons.add(`aave_${side}_quantity_missing`);
    if ((price === null || price <= ZERO) && quantity !== ZERO) reasons.add("aave_price_missing");
    return quantity === null || price === null ? ZERO : multiply(quantity, price);
  });
  if (position.debts === null) reasons.add("aave_debt_missing");
  const debts = amounts(position.debts ?? [], "debt");
  const debt = position.debts === null || reasons.size ? null : sum(debts);
  const base = { id: position.id, market: position.market, mode: position.mode, asOf: at === null ? null : toHongKongIso(at), source: position.source };
  if (debt === ZERO) return { ...base, status: "no_debt", healthFactor: null, collateralValue: null, debtValue: "0", reasons: [], debt };
  if (!position.mode?.trim()) reasons.add("aave_mode_missing");
  if (!position.collaterals.length) reasons.add("aave_collateral_missing");
  const thresholds = position.collaterals.map((row) => parseDecimal(row.liquidationThreshold));
  if (thresholds.some((value) => value === null || value <= ZERO || value > ONE)) reasons.add("aave_threshold_missing");
  const collaterals = amounts(position.collaterals, "collateral");
  if (reasons.size || debt === null) return { ...base, status: "unavailable", healthFactor: null, collateralValue: null, debtValue: null, reasons: [...reasons], debt };
  return {
    ...base,
    status: "assessed",
    reasons: [],
    collateralValue: toText(sum(collaterals)),
    debtValue: toText(debt),
    debt,
    healthFactor: toText(divide(sum(collaterals.map((value, index) => multiply(value, thresholds[index]))), debt))
  };
}
function withholdFactors(positions, reasons) {
  return positions.map((entry) => entry.status === "no_debt" ? entry : { ...entry, status: "unavailable", healthFactor: null, collateralValue: null, debtValue: null, reasons: entry.reasons.length ? entry.reasons : reasons });
}
function buildCollateral(rows, risk, borrowing, rates, valuationMs) {
  const current = currentAave(risk.aave, valuationMs);
  const results = current.map((position) => assess(position, valuationMs));
  const quantities = (entries) => entries.reduce((totals, entry) => {
    const key = riskKey({ ticker: entry.ticker, assetType: "crypto", currency: "USD" });
    return totals.set(key, (totals.get(key) ?? ZERO) + (parseDecimal(entry.quantity) ?? ZERO));
  }, /* @__PURE__ */ new Map());
  const held = quantities(rows.filter(({ row }) => row.assetType === "crypto").map(({ row }) => row));
  const conflicting = [...quantities(current.flatMap((position) => position.collaterals))].some(([key, quantity]) => held.has(key) && quantity > multiply(held.get(key), ONE + DEBT_TOLERANCE));
  const positions = results.map(({ debt: _debt, ...result }) => result);
  const reasons = /* @__PURE__ */ new Set();
  if (borrowing === ZERO) {
    if (results.some((entry) => entry.status !== "no_debt" && !entry.reasons.includes("aave_stale"))) return { status: "unavailable", borrowingHKD: "0", uncoveredHKD: null, reasons: ["borrowing_conflict"], positions: withholdFactors(positions, ["borrowing_conflict"]) };
    return { status: "no_borrowing", borrowingHKD: "0", uncoveredHKD: "0", reasons: [], positions: positions.filter((entry) => entry.status === "no_debt") };
  }
  if (!results.length) reasons.add("collateral_not_provided");
  if (conflicting) reasons.add("aave_collateral_conflict");
  for (const entry of results) for (const reason of entry.reasons) reasons.add(reason);
  const usd = rates.USD;
  const assessed = results.filter((entry) => entry.status === "assessed");
  if (assessed.length && usd === void 0) reasons.add("fx_missing");
  const covered = usd === void 0 ? ZERO : multiply(sum(assessed.map((entry) => entry.debt)), usd);
  const gap = borrowing - covered;
  if (absolute(gap) > multiply(borrowing, DEBT_TOLERANCE) && results.length) reasons.add(gap > ZERO ? "borrowing_partly_uncovered" : "borrowing_conflict");
  return { status: reasons.size ? "unavailable" : "assessed", borrowingHKD: toText(borrowing), uncoveredHKD: toText(gap > ZERO ? gap : ZERO), reasons: [...reasons], positions: reasons.size ? withholdFactors(positions, [...reasons]) : positions };
}
export {
  buildCollateral,
  buildDefence,
  currentAave,
  currentLoans,
  effectivePolicy,
  withholdFactors
};
