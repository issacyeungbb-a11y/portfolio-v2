import type { ReportFactsV2 } from '../../types/reportV2';
import type { RawEvidence, ReportV2Research, ResearchRecord, ResearchResult, ResearchScenario, ResearchScenarioResult, ScenarioName } from '../../types/reportV2Phase4';
import { absolute, decimal, divide, multiply, ONE, parseDecimal, toText, ZERO, type Decimal } from './decimal.js';
import { classifyEvidence, compareTime, evidenceId } from './evidence.js';
import { riskKey } from './exposure.js';
import { DAY_MS, parseInstant } from './period.js';

export const SCENARIOS: ScenarioName[] = ['bear', 'base', 'bull'];
/** 超過十五個月的財報不再視為「當時可知的最新財報」。 */
const MAX_REPORT_AGE_MS = 460 * DAY_MS;
const MAX_ENTRIES = 3;
const MAX_GAPS = 2;

const power = (base: Decimal, years: number) => { let value = ONE; for (let count = 0; count < years; count += 1) value = multiply(value, base); return value; };

/** 每股（每單位）情境價值；缺少任何假設即不計算，不代為補上。 */
export function scenarioValue(record: Pick<ResearchRecord, 'basis' | 'baseAmount' | 'dilutedShares' | 'years'>, scenario: ResearchScenario): Decimal | null {
  if (record.basis === 'network_value') {
    const [value, supply] = [parseDecimal(scenario.networkValue), parseDecimal(scenario.supply)];
    return value === null || supply === null || value < ZERO || supply <= ZERO ? null : divide(value, supply);
  }
  const [amount, shares, growth, multiple, dilution] = [record.baseAmount, record.dilutedShares, scenario.growth, scenario.multiple, scenario.dilution].map((entry) => parseDecimal(entry));
  if (amount === null || shares === null || growth === null || multiple === null || dilution === null) return null;
  if (amount <= ZERO || shares <= ZERO || multiple < ZERO || growth <= -ONE || dilution <= -ONE) return null;
  return multiply(divide(multiply(amount, power(ONE + growth, record.years)), multiply(shares, power(ONE + dilution, record.years))), multiple);
}

/** 研究紀錄未符合採用條件的原因；空陣列代表可採用。 */
export function researchProblems(record: ResearchRecord): string[] {
  const reasons: string[] = [];
  const crypto = record.assetType === 'crypto';
  if (crypto !== (record.basis === 'network_value')) reasons.push(crypto ? 'research_crypto_basis' : 'research_equity_basis');
  if (crypto && record.metrics.length < 3) reasons.push('research_crypto_metrics');
  if (!crypto && (record.basis === 'earnings' || record.basis === 'cash_flow') && (parseDecimal(record.baseAmount) ?? ZERO) <= ZERO) reasons.push('research_loss_making');
  if ((record.basis === 'revenue' || crypto) && !record.basisReason) reasons.push('research_basis_reason');
  if (!record.metrics.length) reasons.push('research_metrics_missing');
  if (!record.catalysts.length) reasons.push('research_catalyst_missing');
  if (!record.counterEvidence.length) reasons.push('research_counter_missing');
  const values = SCENARIOS.map((name) => scenarioValue(record, record.scenarios[name]));
  if (!reasons.includes('research_loss_making') && values.some((value) => value === null)) reasons.push('research_scenario_missing');
  else if (values.every((value) => value !== null) && !(values[0]! <= values[1]! && values[1]! <= values[2]!)) reasons.push('research_scenario_order');
  return reasons;
}

export const researchEvidence = (record: ResearchRecord, name: string): RawEvidence => ({
  scope: 'company', title: `${name}：${record.report.period}`, period: record.report.period, publishedAt: record.report.publishedAt,
  publicationBasis: parseInstant(record.report.publishedAt) === null ? 'stated_date' : 'stated_time', value: null, previous: null, unit: null,
  sourceName: record.report.source, sourceUrl: record.report.url, retrievedAt: record.recordedAt,
});

/**
 * 從持倉中挑選值得深入研究及投資假設轉弱的項目，各最多三個。
 * 假設全部由使用者填寫，程式只計算情境價值；證據不足時數目可以為零。
 */
export function buildResearch(records: ResearchRecord[], facts: Pick<ReportFactsV2, 'holdings' | 'balances'>, startMs: number, cutoffMs: number): { research: ReportV2Research; evidence: RawEvidence[] } {
  const excluded: ReportV2Research['excluded'] = [];
  const evidence: RawEvidence[] = [];
  const results: Array<ResearchResult & { gap: Decimal; spread: Decimal; loss: Decimal }> = [];
  // 同一資產只取截止前已公佈的最新一份；重複資產只列一次。
  const byAsset = new Map<string, ResearchRecord[]>();
  for (const record of records) byAsset.set(riskKey(record), [...(byAsset.get(riskKey(record)) ?? []), record]);
  for (const [key, entries] of byAsset) {
    const ticker = entries[0].ticker;
    const holding = facts.holdings.find((entry) => riskKey(entry) === key);
    if (!holding) { excluded.push({ ticker, reasons: ['research_not_held'] }); continue; }
    const known = entries.filter((entry) => classifyEvidence(researchEvidence(entry, holding.name), startMs, cutoffMs) === 'usable')
      .sort((left, right) => compareTime(left.report.publishedAt, right.report.publishedAt) || compareTime(left.recordedAt, right.recordedAt) || left.id.localeCompare(right.id));
    const record = known.at(-1);
    if (!record) { excluded.push({ ticker, reasons: ['research_not_published'] }); continue; }
    const published = parseInstant(record.report.publishedAt) ?? Date.parse(`${record.report.publishedAt}T00:00:00Z`);
    const reasons = [...researchProblems(record), ...(cutoffMs - published > MAX_REPORT_AGE_MS ? ['research_report_stale'] : [])];
    const [price, value, units] = [parseDecimal(holding.price), parseDecimal(holding.valueHKD), parseDecimal(holding.valueLocal)];
    if (price === null || price <= ZERO || value === null || units === null || units <= ZERO) reasons.push('research_price_missing');
    if (reasons.length) { excluded.push({ ticker, reasons }); continue; }
    const targets = SCENARIOS.map((name) => scenarioValue(record, record.scenarios[name])!);
    const difference = targets.map((target) => divide(target, price!) - ONE);
    const scenarios: ResearchScenarioResult[] = SCENARIOS.map((name, index) => ({
      name, valuePerUnit: toText(targets[index]), difference: toText(difference[index]), impactHKD: toText(multiply(value!, difference[index])),
    }));
    const source = researchEvidence(record, holding.name);
    results.push({
      key, name: holding.name, ticker: holding.ticker, currency: holding.currency, assetType: holding.assetType, view: record.view, labels: [], price: holding.price!, valueHKD: holding.valueHKD!, evidenceId: evidenceId(source), record,
      perUnit: record.basis === 'network_value' ? null : toText(divide(decimal(record.baseAmount!), decimal(record.dilutedShares!))), scenarios,
      gap: absolute(difference[1]), spread: multiply(value!, difference[2] - difference[1]), loss: -multiply(value!, difference[0]),
    });
    evidence.push(source);
  }
  const top = (list: typeof results, score: (entry: typeof results[number]) => Decimal) => [...list].sort((left, right) => (score(right) > score(left) ? 1 : score(right) < score(left) ? -1 : left.key.localeCompare(right.key)));
  const base = (entry: typeof results[number]) => decimal(entry.scenarios[1].difference);
  const opportunities = top(results.filter((entry) => entry.view === 'opportunity'), base).slice(0, MAX_ENTRIES);
  const weakening = top(results.filter((entry) => entry.view === 'weakening'), (entry) => -base(entry)).slice(0, MAX_ENTRIES);
  const listed = [...opportunities, ...weakening];
  excluded.push(...results.filter((entry) => !listed.includes(entry)).map((entry) => ({ ticker: entry.ticker, reasons: ['research_limit'] })));
  top(listed, (entry) => entry.gap).slice(0, MAX_GAPS).filter((entry) => entry.gap > ZERO).forEach((entry) => entry.labels.push('valuation_gap'));
  const catalyst = top(listed, (entry) => entry.spread)[0];
  if (catalyst && catalyst.spread > ZERO) catalyst.labels.push('largest_catalyst');
  const loss = top(listed, (entry) => entry.loss)[0];
  if (loss && loss.loss > ZERO) loss.labels.push('largest_permanent_loss');
  const strip = ({ gap: _gap, spread: _spread, loss: _loss, ...entry }: typeof results[number]): ResearchResult => entry;
  const used = new Set(listed.map((entry) => entry.evidenceId));
  return {
    research: { opportunities: opportunities.map(strip), weakening: weakening.map(strip), excluded: excluded.sort((left, right) => left.ticker.localeCompare(right.ticker)) },
    evidence: evidence.filter((entry) => used.has(evidenceId(entry))),
  };
}
