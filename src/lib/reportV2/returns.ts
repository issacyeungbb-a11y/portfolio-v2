import { divide, multiply, ONE, sum, toNumber, ZERO, decimal, type Decimal } from './decimal.js';
import { DAY_MS, MINUTE_MS } from './period.js';

export type ReturnResult =
  | { ok: true; value: Decimal; denominator: Decimal | null }
  | { ok: false; reason: string };

/** G = E − B − ΣF。費用及稅項已反映在期末淨值，不再重複扣除。 */
export const investmentResult = (opening: Decimal, closing: Decimal, netFlow: Decimal): Decimal =>
  closing - opening - netFlow;

/** 修正迪茨：G ÷ (B + ΣwF)，w 為資金在期內的停留時間比例。 */
export function modifiedDietz(opening: Decimal, closing: Decimal, flows: Array<{ amount: Decimal; weight: Decimal }>): ReturnResult {
  const denominator = opening + sum(flows.map((flow) => multiply(flow.weight, flow.amount)));
  if (denominator <= ZERO) return { ok: false, reason: 'denominator_not_positive' };
  const result = investmentResult(opening, closing, sum(flows.map((flow) => flow.amount)));
  return { ok: true, value: divide(result, denominator), denominator };
}

/** 剩餘時間比例，限於 0 至 1。 */
export function remainingWeight(startMs: number, endMs: number, atMs: number): Decimal {
  const remaining = Math.min(Math.max(endMs - atMs, 0), endMs - startMs);
  return divide(decimal(remaining), decimal(endMs - startMs));
}

/** 各分段回報相乘；任何分段分母非正即沒有意義。 */
export function linkReturns(segments: Array<{ start: Decimal; end: Decimal }>): ReturnResult {
  let growth = ONE;
  for (const segment of segments) {
    if (segment.start <= ZERO) return { ok: false, reason: 'denominator_not_positive' };
    growth = multiply(growth, divide(segment.end, segment.start));
  }
  return { ok: true, value: growth - ONE, denominator: null };
}

/** 估值在入金前五分鐘內，視為入金前一刻的估值。 */
export const EXACT_VALUATION_GAP_MS = 5 * MINUTE_MS;
/** 相鄰兩次估值相隔不超過 36 小時，才可作日近似。 */
const DAILY_GAP_MS = 1.5 * DAY_MS;

/**
 * 時間加權回報。每筆資金前須有估值，否則只在相鄰日估值齊備時作日近似：
 * （當日末值 − 當日淨流入）÷ 上日末值 − 1。
 */
export function timeWeighted(
  points: Array<{ at: number; value: Decimal }>,
  flows: Array<{ at: number; exact: boolean; amount: Decimal }>,
): ReturnResult & { approximate: boolean } {
  const ordered = [...points].sort((left, right) => left.at - right.at);
  const segments: Array<{ start: Decimal; end: Decimal }> = [];
  let approximate = false;
  let anchor = ordered[0];
  let base = anchor.value;
  const pending = [...flows].sort((left, right) => left.at - right.at);
  for (let index = 0; index + 1 < ordered.length; index += 1) {
    const from = ordered[index];
    const to = ordered[index + 1];
    const inside = pending.filter((flow) => flow.at >= from.at && flow.at < to.at);
    if (inside.length === 0) continue;
    // 先把沒有資金進出的時段連成一段。
    if (anchor !== from) segments.push({ start: base, end: from.value });
    const amount = sum(inside.map((flow) => flow.amount));
    if (inside.every((flow) => flow.exact && flow.at - from.at <= EXACT_VALUATION_GAP_MS)) {
      segments.push({ start: from.value + amount, end: to.value });
    } else if (to.at - from.at <= DAILY_GAP_MS) {
      approximate = true;
      segments.push({ start: from.value, end: to.value - amount });
    } else {
      return { ok: false, reason: 'valuation_missing_at_flow', approximate };
    }
    anchor = to;
    base = to.value;
  }
  const last = ordered[ordered.length - 1];
  if (anchor !== last) segments.push({ start: base, end: last.value });
  return { ...linkReturns(segments), approximate };
}

interface Term { coefficient: number; power: number }

/** 廣義多項式（指數可為小數）在正數範圍內的全部根，以逐次求導找出單調區間。 */
function positiveRoots(terms: Term[]): number[] {
  const merged = new Map<number, number>();
  for (const term of terms) merged.set(term.power, (merged.get(term.power) ?? 0) + term.coefficient);
  const ordered = [...merged.entries()].map(([power, coefficient]) => ({ power, coefficient }))
    .filter((term) => term.coefficient !== 0).sort((left, right) => left.power - right.power);
  if (ordered.length < 2) return [];
  const lowest = ordered[0].power;
  const shifted = ordered.map((term) => ({ power: term.power - lowest, coefficient: term.coefficient }));
  const evaluate = (x: number) => shifted.reduce((total, term) => total + term.coefficient * x ** term.power, 0);
  const derivative = shifted.slice(1).map((term) => ({ power: term.power - 1, coefficient: term.coefficient * term.power }));
  const lower = 1e-9;
  const upper = 1e9;
  const edges = [lower, ...positiveRoots(derivative).filter((root) => root > lower && root < upper), upper];
  const scale = Math.max(...shifted.map((term) => Math.abs(term.coefficient)));
  const roots: number[] = [];
  const add = (root: number) => {
    if (!roots.some((known) => Math.abs(known - root) <= 1e-9 * Math.max(1, root))) roots.push(root);
  };
  for (let index = 0; index + 1 < edges.length; index += 1) {
    let left = edges[index];
    let right = edges[index + 1];
    const leftValue = evaluate(left);
    const rightValue = evaluate(right);
    // 極值點剛好貼近零，即有重根。
    if (index > 0 && Math.abs(leftValue) <= scale * 1e-13) { add(left); continue; }
    if (leftValue === 0) { add(left); continue; }
    if (Math.sign(leftValue) === Math.sign(rightValue) || rightValue === 0) continue;
    for (let step = 0; step < 200; step += 1) {
      const middle = left > 0 && right / left > 4 ? Math.sqrt(left * right) : (left + right) / 2;
      if (middle === left || middle === right) break;
      if (Math.sign(evaluate(middle)) === Math.sign(leftValue)) left = middle; else right = middle;
    }
    add((left + right) / 2);
  }
  return roots.sort((left, right) => left - right);
}

/**
 * 個人資金加權回報：−B、−F、+E 的現金流解。
 * 直接解出期間增長倍數，等同以 365 日年率求解後再換回期間回報；不作年化。
 */
export function moneyWeighted(opening: Decimal, closing: Decimal, flows: Array<{ amount: Decimal; weight: Decimal }>): ReturnResult {
  if (opening <= ZERO && flows.every((flow) => flow.amount <= ZERO)) return { ok: false, reason: 'denominator_not_positive' };
  if (closing <= ZERO) return { ok: false, reason: 'closing_not_positive' };
  const terms = [
    { coefficient: toNumber(opening), power: 1 },
    ...flows.map((flow) => ({ coefficient: toNumber(flow.amount), power: toNumber(flow.weight) })),
    { coefficient: -toNumber(closing), power: 0 },
  ];
  const roots = positiveRoots(terms);
  if (roots.length !== 1) return { ok: false, reason: 'irr_no_unique_solution' };
  return { ok: true, value: decimal((roots[0] - 1).toFixed(12)), denominator: null };
}
