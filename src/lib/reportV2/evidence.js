import { parseDecimal } from "./decimal.js";
import { digestOf } from "./digest.js";
import { hongKongMidnight, parseInstant } from "./period.js";
const MACRO_SCOPES = ["rates_growth", "fx_flows", "ai", "crypto"];
const EVIDENCE_QUERY_VERSION = "2026-12-evidence-1";
const HOUR_MS = 36e5;
const MAX_SUPPLEMENTS = 12;
function publicationRange(publishedAt) {
  const at = parseInstant(publishedAt);
  if (at !== null) return { earliest: at, latest: at };
  if (publishedAt === null || hongKongMidnight(publishedAt) === null) return null;
  const utc = Date.parse(`${publishedAt}T00:00:00Z`);
  return { earliest: utc - 14 * HOUR_MS, latest: utc + 36 * HOUR_MS };
}
function compareTime(left, right) {
  const [first, second] = [publicationRange(left)?.latest, publicationRange(right)?.latest];
  return first === void 0 || second === void 0 ? Number(first !== void 0) - Number(second !== void 0) : first - second;
}
const plainText = (value, max) => value.replace(/[\p{Cc}\p{Cf}{}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
const webAddress = (value) => {
  if (value === null || value.length > 600) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};
function classifyEvidence(raw, startMs, cutoffMs) {
  const retrieved = parseInstant(raw.retrievedAt);
  const known = raw.scope === "company" || MACRO_SCOPES.includes(raw.scope);
  const numbers = [raw.value, raw.previous].every((value) => value === null || typeof value === "string" && value.length <= 40 && parseDecimal(value) !== null);
  if (!known || !numbers || retrieved === null || !plainText(raw.title ?? "", 200) || !plainText(raw.sourceName ?? "", 200)) return "invalid";
  if (raw.publicationBasis !== "internal_record" && webAddress(raw.sourceUrl) === null) return "invalid";
  const range = publicationRange(raw.publishedAt);
  if (!range) return "publication_unknown";
  if (range.earliest > retrieved) return "published_after_retrieval";
  if (range.earliest >= cutoffMs) return "supplement";
  if (range.latest >= cutoffMs) return "publication_uncertain";
  return raw.scope !== "company" && range.latest < startMs ? "before_month" : "usable";
}
const scopeThemes = { rates_growth: ["rates"], fx_flows: [], ai: ["ai", "semiconductor"], crypto: ["crypto"], company: [] };
function affectedHoldings(scope, facts) {
  const names = /* @__PURE__ */ new Set();
  const add = (list) => list.forEach((entry) => names.add(entry.ticker || entry.name));
  if (scope === "company") return [];
  add((facts.risk?.underlyings ?? []).filter((entry) => entry.themes.some((theme) => scopeThemes[scope].includes(theme))));
  if (scope === "rates_growth") add(facts.holdings.filter((entry) => entry.assetType === "bond" || entry.assetType === "cash" || entry.assetType === "stock"));
  if (scope === "fx_flows") add(facts.holdings.filter((entry) => entry.currency !== "HKD"));
  if (scope === "crypto") add(facts.holdings.filter((entry) => entry.assetType === "crypto"));
  return [...names];
}
const clean = (raw) => ({
  scope: raw.scope,
  title: plainText(raw.title, 160),
  period: raw.period === null ? null : plainText(raw.period, 40),
  publishedAt: raw.publishedAt,
  publicationBasis: raw.publicationBasis,
  // 保留來源的原始寫法，包括小數位。
  value: raw.value === null ? null : raw.value.trim(),
  previous: raw.previous === null ? null : raw.previous.trim(),
  unit: raw.unit === null ? null : plainText(raw.unit, 20),
  sourceName: plainText(raw.sourceName, 80),
  sourceUrl: webAddress(raw.sourceUrl),
  retrievedAt: raw.retrievedAt
});
const evidenceId = (raw) => {
  const { retrievedAt: _retrievedAt, publicationBasis: _basis, ...content } = clean(raw);
  return `E-${digestOf(content).slice(0, 10)}`;
};
function buildEvidence(input) {
  const [startMs, cutoffMs] = [parseInstant(input.startAt), parseInstant(input.cutoffAt)];
  const rejected = {};
  const found = { usable: /* @__PURE__ */ new Map(), supplement: /* @__PURE__ */ new Map() };
  for (const raw of input.raw) {
    const verdict = classifyEvidence(raw, startMs, cutoffMs);
    if (verdict !== "usable" && verdict !== "supplement") {
      rejected[verdict] = (rejected[verdict] ?? 0) + 1;
      continue;
    }
    const item = clean(raw);
    const id = evidenceId(item);
    if (!found[verdict].has(id)) found[verdict].set(id, { ...item, id, publishedAt: item.publishedAt, holdings: affectedHoldings(item.scope, input.facts) });
  }
  const order = (left, right) => MACRO_SCOPES.indexOf(left.scope) - MACRO_SCOPES.indexOf(right.scope) || compareTime(left.publishedAt, right.publishedAt) || left.id.localeCompare(right.id);
  const items = [...found.usable.values()].sort(order);
  const scopes = MACRO_SCOPES.map((scope) => {
    if (items.some((entry) => entry.scope === scope)) return { scope, status: "available", reasons: [] };
    const outcomes = new Set(input.attempts.filter((entry) => entry.scopes.includes(scope)).map((entry) => entry.outcome));
    const reasons = outcomes.size === 0 ? ["macro_no_source"] : ["quota", "temporary", "failed", "budget"].filter((outcome) => outcomes.has(outcome)).map((outcome) => `macro_${outcome}`);
    return { scope, status: "missing", reasons: reasons.length ? reasons : ["macro_empty"] };
  });
  const available = scopes.filter((entry) => entry.status === "available").length;
  return {
    status: available === MACRO_SCOPES.length ? "available" : available ? "partial" : "unavailable",
    startAt: input.startAt,
    cutoffAt: input.cutoffAt,
    queryVersion: input.queryVersion ?? EVIDENCE_QUERY_VERSION,
    items,
    supplements: [...found.supplement.values()].sort(order).slice(0, MAX_SUPPLEMENTS),
    scopes,
    attempts: input.attempts,
    rejected
  };
}
const macroAttributionAllowed = (evidence) => Boolean(evidence?.items.some((entry) => entry.scope !== "company"));
export {
  EVIDENCE_QUERY_VERSION,
  MACRO_SCOPES,
  affectedHoldings,
  buildEvidence,
  classifyEvidence,
  compareTime,
  evidenceId,
  macroAttributionAllowed,
  plainText,
  publicationRange
};
