import type { ReportFactsV2 } from '../../types/reportV2';
import type { EvidenceItem, EvidenceScope, MacroScope, RawEvidence, ReportV2Evidence, SourceAttempt } from '../../types/reportV2Phase4';
import type { RiskTheme } from '../../types/reportV2Phase3';
import { parseDecimal } from './decimal.js';
import { digestOf } from './digest.js';
import { hongKongMidnight, parseInstant } from './period.js';

export const MACRO_SCOPES: MacroScope[] = ['rates_growth', 'fx_flows', 'ai', 'crypto'];
/** 更改查詢內容、來源或篩選規則時須更新，令舊快取失效。 */
export const EVIDENCE_QUERY_VERSION = '2026-12-evidence-1';
const HOUR_MS = 3_600_000;
const MAX_SUPPLEMENTS = 12;

/**
 * 首次公開時間的可能範圍。只有日期而沒有時間及時區時，全球各地的該日均有可能，
 * 因此最遲可至該日在最西時區結束，不可當作香港時間的當日。
 */
export function publicationRange(publishedAt: string | null): { earliest: number; latest: number } | null {
  const at = parseInstant(publishedAt);
  if (at !== null) return { earliest: at, latest: at };
  if (publishedAt === null || hongKongMidnight(publishedAt) === null) return null;
  const utc = Date.parse(`${publishedAt}T00:00:00Z`);
  return { earliest: utc - 14 * HOUR_MS, latest: utc + 36 * HOUR_MS };
}

/** 比較實際時刻，不比較文字；只有日期者按最遲可能時刻計算。相同時刻時結果為零。 */
export function compareTime(left: string, right: string): number {
  const [first, second] = [publicationRange(left)?.latest, publicationRange(right)?.latest];
  return first === undefined || second === undefined ? Number(first !== undefined) - Number(second !== undefined) : first - second;
}

/** 外來文字只作資料：除去換行、控制字元及大括號，令其不可冒充事實編號，並限制長度。 */
export const plainText = (value: string, max: number) => value.replace(/[\p{Cc}\p{Cf}{}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const webAddress = (value: string | null) => {
  if (value === null || value.length > 600) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; } catch { return null; }
};

type Verdict = 'usable' | 'supplement' | 'invalid' | 'publication_unknown' | 'publication_uncertain' | 'before_month' | 'published_after_retrieval';

/** 按首次公開時間篩選；未能證明在截止前已公佈者，一律不當作當時可知。 */
export function classifyEvidence(raw: RawEvidence, startMs: number, cutoffMs: number): Verdict {
  const retrieved = parseInstant(raw.retrievedAt);
  const known = raw.scope === 'company' || MACRO_SCOPES.includes(raw.scope as MacroScope);
  const numbers = [raw.value, raw.previous].every((value) => value === null || (typeof value === 'string' && value.length <= 40 && parseDecimal(value) !== null));
  if (!known || !numbers || retrieved === null || !plainText(raw.title ?? '', 200) || !plainText(raw.sourceName ?? '', 200)) return 'invalid';
  if (raw.publicationBasis !== 'internal_record' && webAddress(raw.sourceUrl) === null) return 'invalid';
  const range = publicationRange(raw.publishedAt);
  if (!range) return 'publication_unknown';
  if (range.earliest > retrieved) return 'published_after_retrieval';
  if (range.earliest >= cutoffMs) return 'supplement';
  if (range.latest >= cutoffMs) return 'publication_uncertain';
  // 公司財報可早於本月公佈，仍屬當時可知的最新資料；宏觀資料只限報告所屬自然月。
  return raw.scope !== 'company' && range.latest < startMs ? 'before_month' : 'usable';
}

const scopeThemes: Record<EvidenceScope, RiskTheme[]> = { rates_growth: ['rates'], fx_flows: [], ai: ['ai', 'semiconductor'], crypto: ['crypto'], company: [] };

/** 按期末持倉及其主題列出對應資產；沒有相應持倉時為空。 */
export function affectedHoldings(scope: EvidenceScope, facts: Pick<ReportFactsV2, 'holdings' | 'risk'>): string[] {
  const names = new Set<string>();
  const add = (list: Array<{ ticker: string; name: string }>) => list.forEach((entry) => names.add(entry.ticker || entry.name));
  if (scope === 'company') return [];
  add((facts.risk?.underlyings ?? []).filter((entry) => entry.themes.some((theme) => scopeThemes[scope].includes(theme))));
  if (scope === 'rates_growth') add(facts.holdings.filter((entry) => entry.assetType === 'bond' || entry.assetType === 'cash' || entry.assetType === 'stock'));
  if (scope === 'fx_flows') add(facts.holdings.filter((entry) => entry.currency !== 'HKD'));
  if (scope === 'crypto') add(facts.holdings.filter((entry) => entry.assetType === 'crypto'));
  return [...names];
}

const clean = (raw: RawEvidence): RawEvidence => ({
  scope: raw.scope, title: plainText(raw.title, 160), period: raw.period === null ? null : plainText(raw.period, 40), publishedAt: raw.publishedAt, publicationBasis: raw.publicationBasis,
  // 保留來源的原始寫法，包括小數位。
  value: raw.value === null ? null : raw.value.trim(), previous: raw.previous === null ? null : raw.previous.trim(), unit: raw.unit === null ? null : plainText(raw.unit, 20),
  sourceName: plainText(raw.sourceName, 80), sourceUrl: webAddress(raw.sourceUrl), retrievedAt: raw.retrievedAt,
});
/** 編號只取決於內容，相同資料在任何一次擷取均得相同編號。 */
export const evidenceId = (raw: RawEvidence) => {
  const { retrievedAt: _retrievedAt, publicationBasis: _basis, ...content } = clean(raw);
  return `E-${digestOf(content).slice(0, 10)}`;
};

export function buildEvidence(input: {
  startAt: string; cutoffAt: string; raw: RawEvidence[]; attempts: SourceAttempt[]; facts: Pick<ReportFactsV2, 'holdings' | 'risk'>; queryVersion?: string;
}): ReportV2Evidence {
  const [startMs, cutoffMs] = [parseInstant(input.startAt)!, parseInstant(input.cutoffAt)!];
  const rejected: Record<string, number> = {};
  const found = { usable: new Map<string, EvidenceItem>(), supplement: new Map<string, EvidenceItem>() };
  for (const raw of input.raw) {
    const verdict = classifyEvidence(raw, startMs, cutoffMs);
    if (verdict !== 'usable' && verdict !== 'supplement') { rejected[verdict] = (rejected[verdict] ?? 0) + 1; continue; }
    const item = clean(raw);
    const id = evidenceId(item);
    // 同一資料只取首次擷取的紀錄。
    if (!found[verdict].has(id)) found[verdict].set(id, { ...item, id, publishedAt: item.publishedAt!, holdings: affectedHoldings(item.scope, input.facts) });
  }
  const order = (left: EvidenceItem, right: EvidenceItem) => MACRO_SCOPES.indexOf(left.scope as MacroScope) - MACRO_SCOPES.indexOf(right.scope as MacroScope)
    || compareTime(left.publishedAt, right.publishedAt) || left.id.localeCompare(right.id);
  const items = [...found.usable.values()].sort(order);
  const scopes = MACRO_SCOPES.map((scope) => {
    if (items.some((entry) => entry.scope === scope)) return { scope, status: 'available' as const, reasons: [] };
    const outcomes = new Set(input.attempts.filter((entry) => entry.scopes.includes(scope)).map((entry) => entry.outcome));
    const reasons = outcomes.size === 0 ? ['macro_no_source'] : (['quota', 'temporary', 'failed', 'budget'] as const).filter((outcome) => outcomes.has(outcome)).map((outcome) => `macro_${outcome}`);
    return { scope, status: 'missing' as const, reasons: reasons.length ? reasons : ['macro_empty'] };
  });
  const available = scopes.filter((entry) => entry.status === 'available').length;
  return {
    status: available === MACRO_SCOPES.length ? 'available' : available ? 'partial' : 'unavailable',
    startAt: input.startAt, cutoffAt: input.cutoffAt, queryVersion: input.queryVersion ?? EVIDENCE_QUERY_VERSION,
    items, supplements: [...found.supplement.values()].sort(order).slice(0, MAX_SUPPLEMENTS), scopes, attempts: input.attempts, rejected,
  };
}

/** 只有截止前已公佈的宏觀證據，才可作市場歸因。 */
export const macroAttributionAllowed = (evidence: ReportV2Evidence | null | undefined) => Boolean(evidence?.items.some((entry) => entry.scope !== 'company'));
