import { divide, multiply, ONE, sum, toNumber, ZERO, decimal } from "./decimal.js";
import { DAY_MS, MINUTE_MS } from "./period.js";
const investmentResult = (opening, closing, netFlow) => closing - opening - netFlow;
function modifiedDietz(opening, closing, flows) {
  const denominator = opening + sum(flows.map((flow) => multiply(flow.weight, flow.amount)));
  if (denominator <= ZERO) return { ok: false, reason: "denominator_not_positive" };
  const result = investmentResult(opening, closing, sum(flows.map((flow) => flow.amount)));
  return { ok: true, value: divide(result, denominator), denominator };
}
function remainingWeight(startMs, endMs, atMs) {
  const remaining = Math.min(Math.max(endMs - atMs, 0), endMs - startMs);
  return divide(decimal(remaining), decimal(endMs - startMs));
}
function linkReturns(segments) {
  let growth = ONE;
  for (const segment of segments) {
    if (segment.start <= ZERO) return { ok: false, reason: "denominator_not_positive" };
    growth = multiply(growth, divide(segment.end, segment.start));
  }
  return { ok: true, value: growth - ONE, denominator: null };
}
const EXACT_VALUATION_GAP_MS = 5 * MINUTE_MS;
const DAILY_GAP_MS = 1.5 * DAY_MS;
function timeWeighted(points, flows) {
  const ordered = [...points].sort((left, right) => left.at - right.at);
  const segments = [];
  let approximate = false;
  let anchor = ordered[0];
  let base = anchor.value;
  const pending = [...flows].sort((left, right) => left.at - right.at);
  for (let index = 0; index + 1 < ordered.length; index += 1) {
    const from = ordered[index];
    const to = ordered[index + 1];
    const inside = pending.filter((flow) => flow.at >= from.at && flow.at < to.at);
    if (inside.length === 0) continue;
    if (anchor !== from) segments.push({ start: base, end: from.value });
    const amount = sum(inside.map((flow) => flow.amount));
    if (inside.every((flow) => flow.exact && flow.at - from.at <= EXACT_VALUATION_GAP_MS)) {
      segments.push({ start: from.value + amount, end: to.value });
    } else if (to.at - from.at <= DAILY_GAP_MS) {
      approximate = true;
      segments.push({ start: from.value, end: to.value - amount });
    } else {
      return { ok: false, reason: "valuation_missing_at_flow", approximate };
    }
    anchor = to;
    base = to.value;
  }
  const last = ordered[ordered.length - 1];
  if (anchor !== last) segments.push({ start: base, end: last.value });
  return { ...linkReturns(segments), approximate };
}
function positiveRoots(terms) {
  const merged = /* @__PURE__ */ new Map();
  for (const term of terms) merged.set(term.power, (merged.get(term.power) ?? 0) + term.coefficient);
  const ordered = [...merged.entries()].map(([power, coefficient]) => ({ power, coefficient })).filter((term) => term.coefficient !== 0).sort((left, right) => left.power - right.power);
  if (ordered.length < 2) return [];
  const lowest = ordered[0].power;
  const shifted = ordered.map((term) => ({ power: term.power - lowest, coefficient: term.coefficient }));
  const evaluate = (x) => shifted.reduce((total, term) => total + term.coefficient * x ** term.power, 0);
  const derivative = shifted.slice(1).map((term) => ({ power: term.power - 1, coefficient: term.coefficient * term.power }));
  const lower = 1e-9;
  const upper = 1e9;
  const edges = [lower, ...positiveRoots(derivative).filter((root) => root > lower && root < upper), upper];
  const scale = Math.max(...shifted.map((term) => Math.abs(term.coefficient)));
  const roots = [];
  const add = (root) => {
    if (!roots.some((known) => Math.abs(known - root) <= 1e-9 * Math.max(1, root))) roots.push(root);
  };
  for (let index = 0; index + 1 < edges.length; index += 1) {
    let left = edges[index];
    let right = edges[index + 1];
    const leftValue = evaluate(left);
    const rightValue = evaluate(right);
    if (index > 0 && Math.abs(leftValue) <= scale * 1e-13) {
      add(left);
      continue;
    }
    if (leftValue === 0) {
      add(left);
      continue;
    }
    if (Math.sign(leftValue) === Math.sign(rightValue) || rightValue === 0) continue;
    for (let step = 0; step < 200; step += 1) {
      const middle = left > 0 && right / left > 4 ? Math.sqrt(left * right) : (left + right) / 2;
      if (middle === left || middle === right) break;
      if (Math.sign(evaluate(middle)) === Math.sign(leftValue)) left = middle;
      else right = middle;
    }
    add((left + right) / 2);
  }
  return roots.sort((left, right) => left - right);
}
function moneyWeighted(opening, closing, flows) {
  if (opening <= ZERO && flows.every((flow) => flow.amount <= ZERO)) return { ok: false, reason: "denominator_not_positive" };
  if (closing <= ZERO) return { ok: false, reason: "closing_not_positive" };
  const terms = [
    { coefficient: toNumber(opening), power: 1 },
    ...flows.map((flow) => ({ coefficient: toNumber(flow.amount), power: toNumber(flow.weight) })),
    { coefficient: -toNumber(closing), power: 0 }
  ];
  const roots = positiveRoots(terms);
  if (roots.length !== 1) return { ok: false, reason: "irr_no_unique_solution" };
  return { ok: true, value: decimal((roots[0] - 1).toFixed(12)), denominator: null };
}
export {
  EXACT_VALUATION_GAP_MS,
  investmentResult,
  linkReturns,
  modifiedDietz,
  moneyWeighted,
  remainingWeight,
  timeWeighted
};
