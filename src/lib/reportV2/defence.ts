import type { AavePosition, AaveResult, DefencePolicy, LoanTerm, ReportV2Collateral, ReportV2Defence, RiskInput } from '../../types/reportV2Phase3';
import { absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { isStablecoin, profileFinder, riskKey } from './exposure.js';
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, toHongKongIso } from './period.js';
import { convertStrict, isBorrowing, type FxTable, type ValuedRow } from './valuation.js';

/** 鏈上資料須在估值前二十四小時之內，較舊者不可代表報告日。 */
const AAVE_MAX_AGE_MS = DAY_MS;
/** 兩個來源的借款金額或抵押數量因報價時刻不同而出現的容許差距。 */
const DEBT_TOLERANCE = decimal('0.01');

/** 每筆借貸只採用估值日或之前的最新一份紀錄；已清還者不列。 */
export function currentLoans(loans: LoanTerm[], valuationMs: number): LoanTerm[] {
  const today = hongKongDate(valuationMs);
  const latest = new Map<string, LoanTerm>();
  for (const loan of loans) {
    if (hongKongMidnight(loan.asOf) === null || loan.asOf > today) continue;
    if ((latest.get(loan.id)?.asOf ?? '') <= loan.asOf) latest.set(loan.id, loan);
  }
  return [...latest.values()].filter((loan) => (parseDecimal(loan.principal) ?? ONE) !== ZERO);
}

/** 每個帳戶只採用估值時或之前的最新一份紀錄；沒有時間者保留，以便列明缺少時間。 */
export function currentAave(positions: AavePosition[], valuationMs: number): AavePosition[] {
  const latest = new Map<string, AavePosition>();
  const timeOf = (entry: AavePosition | undefined) => parseInstant(entry?.asOf) ?? -Infinity;
  for (const position of positions) {
    if (timeOf(position) > valuationMs) continue;
    if (!latest.has(position.id) || timeOf(position) >= timeOf(latest.get(position.id))) latest.set(position.id, position);
  }
  return [...latest.values()];
}

/** 已生效的最新版本；已確認者優先，只有未確認版本時才作示例。 */
export function effectivePolicy<T extends { version: number; effectiveFrom: string; confirmed: boolean }>(versions: T[], date: string): T | null {
  const effective = versions.filter((entry) => hongKongMidnight(entry.effectiveFrom) !== null && entry.effectiveFrom <= date).sort((left, right) => left.version - right.version);
  return effective.filter((entry) => entry.confirmed).at(-1) ?? effective.at(-1) ?? null;
}

export function buildDefence(rows: ValuedRow[], risk: RiskInput, rates: FxTable, valuationMs: number, policyDate: string): ReportV2Defence {
  const today = hongKongDate(valuationMs);
  const profileOf = profileFinder(risk.profiles);
  const totals = { cash: ZERO, restricted: ZERO, treasury_bill: ZERO, pledged: ZERO, bond: ZERO, stablecoin: ZERO, negative_cash: ZERO, borrowing: ZERO, other_negative: ZERO };
  for (const { row, currency, hkd } of rows) {
    if (hkd === null) continue;
    const ref = { ticker: row.ticker, name: row.name, assetType: row.assetType, currency };
    const mark = profileOf(ref)?.defence;
    if (isBorrowing(row)) totals.borrowing -= hkd;
    else if (row.assetType === 'cash') {
      if (hkd < ZERO) totals.negative_cash -= hkd;
      else totals[mark?.kind === 'restricted' ? 'restricted' : 'cash'] += hkd;
    } else if (hkd < ZERO) totals.other_negative -= hkd;
    else if (row.assetType === 'bond') {
      // 沒有註明到期日及抵押狀態的債券，不可推定為短期國庫券。
      const bill = mark?.kind === 'treasury_bill' && mark.maturity >= today && mark.maturity <= shiftDate(today, 366);
      totals[!bill ? 'bond' : mark.pledged ? 'pledged' : 'treasury_bill'] += hkd;
    } else if (isStablecoin(ref)) totals.stablecoin += hkd;
  }
  const policy: DefencePolicy | null = effectivePolicy(risk.defence, policyDate);
  const loans = currentLoans(risk.loans, valuationMs).map((loan) => {
    const converted = convertStrict(parseDecimal(loan.principal) ?? ZERO, loan.currency, 'HKD', rates);
    return { loan, hkd: converted.ok && parseDecimal(loan.principal) !== null ? converted.value : null };
  });
  const known = loans.every((entry) => entry.hkd !== null) ? sum(loans.map((entry) => entry.hkd!)) : null;
  const text = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, toText(value)])) as Record<keyof typeof totals, string>;
  return {
    cashHKD: text.cash, restrictedCashHKD: text.restricted, treasuryBillHKD: text.treasury_bill, pledgedBillHKD: text.pledged, otherBondHKD: text.bond, stablecoinHKD: text.stablecoin,
    negativeCashHKD: text.negative_cash, borrowingHKD: text.borrowing, otherNegativeHKD: text.other_negative,
    policy: policy ? {
      status: policy.confirmed ? 'applied' : 'example', version: policy.version, include: policy.include, deduct: policy.deduct, reason: policy.reason,
      netHKD: toText(sum(policy.include.map((key) => totals[key])) - sum(policy.deduct.map((key) => totals[key]))),
    } : { status: 'not_configured', version: null, include: [], deduct: [], netHKD: null, reason: null },
    loans: loans.map(({ loan, hkd }) => ({
      name: loan.name, currency: loan.currency, principal: toText(parseDecimal(loan.principal) ?? ZERO), valueHKD: hkd === null ? null : toText(hkd), dueDate: loan.dueDate, asOf: loan.asOf,
      status: loan.dueDate === null ? 'open_ended' as const : loan.dueDate < today ? 'overdue' as const : 'dated' as const,
    })),
    undatedBorrowingHKD: known === null ? null : toText(totals.borrowing > known ? totals.borrowing - known : ZERO),
    loanReasons: known === null ? ['fx_missing'] : known > totals.borrowing ? ['loan_exceeds_borrowing'] : [],
  };
}

function assess(position: AavePosition, valuationMs: number): AaveResult & { debt: Decimal | null } {
  const at = parseInstant(position.asOf);
  const reasons = new Set<string>();
  if (at === null) reasons.add('aave_time_missing');
  else if (valuationMs - at > AAVE_MAX_AGE_MS) reasons.add('aave_stale');
  const amounts = (rows: Array<{ quantity: unknown; price: unknown }>, side: 'collateral' | 'debt') => rows.map((row) => {
    const [quantity, price] = [parseDecimal(row.quantity), parseDecimal(row.price)];
    // 資料無效與沒有填寫同樣處理，不會當作零。
    if (quantity === null || quantity < ZERO) reasons.add(`aave_${side}_quantity_missing`);
    if ((price === null || price <= ZERO) && quantity !== ZERO) reasons.add('aave_price_missing');
    return quantity === null || price === null ? ZERO : multiply(quantity, price);
  });
  if (position.debts === null) reasons.add('aave_debt_missing');
  const debts = amounts(position.debts ?? [], 'debt');
  const debt = position.debts === null || reasons.size ? null : sum(debts);
  const base = { id: position.id, market: position.market, mode: position.mode, asOf: at === null ? null : toHongKongIso(at), source: position.source };
  if (debt === ZERO) return { ...base, status: 'no_debt', healthFactor: null, collateralValue: null, debtValue: '0', reasons: [], debt };
  if (!position.mode?.trim()) reasons.add('aave_mode_missing');
  if (!position.collaterals.length) reasons.add('aave_collateral_missing');
  const thresholds = position.collaterals.map((row) => parseDecimal(row.liquidationThreshold));
  if (thresholds.some((value) => value === null || value <= ZERO || value > ONE)) reasons.add('aave_threshold_missing');
  const collaterals = amounts(position.collaterals, 'collateral');
  if (reasons.size || debt === null) return { ...base, status: 'unavailable', healthFactor: null, collateralValue: null, debtValue: null, reasons: [...reasons], debt };
  return { ...base, status: 'assessed', reasons: [], collateralValue: toText(sum(collaterals)), debtValue: toText(debt), debt,
    healthFactor: toText(divide(sum(collaterals.map((value, index) => multiply(value, thresholds[index]!))), debt)) };
}

/** 整體未能評估時，個別帳戶亦不提供健康因子及其計算基礎；原因併入各帳戶，沒有借款的帳戶照舊列出。 */
export function withholdFactors(positions: AaveResult[], reasons: string[]): AaveResult[] {
  return positions.map((entry) => entry.status === 'no_debt' ? entry
    : { ...entry, status: 'unavailable', healthFactor: null, collateralValue: null, debtValue: null, reasons: entry.reasons.length ? entry.reasons : reasons });
}

/** 健康因子＝各抵押品價值乘適用清算門檻後求和，再除以借款總值。資料不齊即不評估，亦不提供清算價。 */
export function buildCollateral(rows: ValuedRow[], risk: RiskInput, borrowing: Decimal, rates: FxTable, valuationMs: number): ReportV2Collateral {
  const current = currentAave(risk.aave, valuationMs);
  const results = current.map((position) => assess(position, valuationMs));
  // 抵押品是持倉的一部分；所填數量多於快照所記，即兩者矛盾。快照沒有的代號（例如包裝代幣）無從核對。
  const quantities = (entries: Array<{ ticker: string; quantity: unknown }>) => entries.reduce((totals, entry) => {
    const key = riskKey({ ticker: entry.ticker, assetType: 'crypto', currency: 'USD' });
    return totals.set(key, (totals.get(key) ?? ZERO) + (parseDecimal(entry.quantity) ?? ZERO));
  }, new Map<string, Decimal>());
  const held = quantities(rows.filter(({ row }) => row.assetType === 'crypto').map(({ row }) => row));
  const conflicting = [...quantities(current.flatMap((position) => position.collaterals))].some(([key, quantity]) => held.has(key) && quantity > multiply(held.get(key)!, ONE + DEBT_TOLERANCE));
  const positions = results.map(({ debt: _debt, ...result }) => result);
  const reasons = new Set<string>();
  if (borrowing === ZERO) {
    // 快照沒有借貸，但抵押紀錄列有借款或未知借款，兩者矛盾，不可宣稱沒有借貸。
    if (results.some((entry) => entry.status !== 'no_debt' && !entry.reasons.includes('aave_stale'))) return { status: 'unavailable', borrowingHKD: '0', uncoveredHKD: null, reasons: ['borrowing_conflict'], positions: withholdFactors(positions, ['borrowing_conflict']) };
    return { status: 'no_borrowing', borrowingHKD: '0', uncoveredHKD: '0', reasons: [], positions: positions.filter((entry) => entry.status === 'no_debt') };
  }
  if (!results.length) reasons.add('collateral_not_provided');
  if (conflicting) reasons.add('aave_collateral_conflict');
  for (const entry of results) for (const reason of entry.reasons) reasons.add(reason);
  const usd = rates.USD;
  const assessed = results.filter((entry) => entry.status === 'assessed');
  if (assessed.length && usd === undefined) reasons.add('fx_missing');
  const covered = usd === undefined ? ZERO : multiply(sum(assessed.map((entry) => entry.debt!)), usd);
  const gap = borrowing - covered;
  if (absolute(gap) > multiply(borrowing, DEBT_TOLERANCE) && results.length) reasons.add(gap > ZERO ? 'borrowing_partly_uncovered' : 'borrowing_conflict');
  return { status: reasons.size ? 'unavailable' : 'assessed', borrowingHKD: toText(borrowing), uncoveredHKD: toText(gap > ZERO ? gap : ZERO), reasons: [...reasons], positions: reasons.size ? withholdFactors(positions, [...reasons]) : positions };
}
