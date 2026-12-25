import type { ReportV2Issue, SnapshotInput } from '../../types/reportV2';
import type { ReportV2Risk, ReportV2Stress, RiskInput, RiskInstrument, RiskMetric, RiskRule, RiskSettings, RuleResult, StressScenario } from '../../types/reportV2Phase3';
import { decimal, divide, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { buildCollateral, buildDefence, currentAave, currentLoans, effectivePolicy } from './defence.js';
import { buildExposure, publishedCompositions, riskKey, themeFinder, unionOf } from './exposure.js';
import { conflictOf, sameLimit } from './ruleStatus.js';
import { DEMO_SCENARIOS, runStress } from './stress.js';
import type { ValuationResult } from './valuation.js';

export const EMPTY_RISK_SETTINGS: RiskSettings = { version: 0, profiles: [], funds: [], loans: [], aave: [], scenarios: [], rules: [], defence: [] };

const scenarioTargets = (scenarios: StressScenario[]) =>
  new Map(scenarios.flatMap((scenario) => scenario.shocks).flatMap(({ target }) => (target.kind === 'asset' ? [[riskKey(target), target] as const] : [])));

/** 需要分類的全部資產：期末持倉、已採用基金的成分及情境所指的資產。 */
export function riskInstruments(settings: RiskSettings, closing: SnapshotInput | null): RiskInstrument[] {
  const listed: RiskInstrument[] = [...(closing?.holdings ?? []), ...settings.funds.flatMap((fund) => fund.constituents), ...scenarioTargets([...settings.scenarios, ...DEMO_SCENARIOS]).values()];
  return [...new Map(listed.map((entry) => [riskKey(entry), { ticker: entry.ticker, assetType: entry.assetType, currency: entry.currency }])).entries()]
    .sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry);
}

/** 只保留與本月有關的設定，避免日後新增紀錄令舊月份無故產生新版本。 */
export function selectRiskSettings(settings: RiskSettings, closing: SnapshotInput | null, valuationMs: number | null, policyDate: string): RiskSettings {
  if (!closing || valuationMs === null) return { ...EMPTY_RISK_SETTINGS, version: settings.version };
  const compositions = publishedCompositions(settings.funds, valuationMs);
  const keys = new Set(closing.holdings.map((holding) => riskKey(holding)));
  const funds = [];
  // 基金之內可再有基金；keys 在逐項加入時仍會繼續走訪。
  for (const key of keys) {
    const fund = compositions.get(key);
    if (fund) { funds.push(fund); fund.constituents.forEach((entry) => keys.add(riskKey(entry))); }
  }
  const effective = <T extends { effectiveFrom: string }>(entries: T[]) => entries.filter((entry) => entry.effectiveFrom <= policyDate);
  // 情境所指而沒有持有的資產，其分類亦會影響哪些持倉列為未涵蓋。
  const targets = scenarioTargets([...settings.scenarios, ...DEMO_SCENARIOS]).keys();
  const relevant = new Set([...keys, ...targets]);
  return {
    version: settings.version, funds, profiles: settings.profiles.filter((profile) => relevant.has(riskKey(profile))),
    loans: currentLoans(settings.loans, valuationMs), aave: currentAave(settings.aave, valuationMs), scenarios: settings.scenarios,
    rules: effective(settings.rules), defence: effective(settings.defence),
  };
}

const crossed = (value: Decimal, comparator: RiskRule['comparator'], threshold: Decimal) =>
  (comparator === '>' ? value > threshold : comparator === '>=' ? value >= threshold : comparator === '<' ? value < threshold : value <= threshold);

/** 觀察值及其上限；穿透不全時，真實數值可介乎兩者之間。 */
function observe(metric: RiskMetric, risk: Omit<ReportV2Risk, 'rules'>): { low: Decimal; high: Decimal } | string {
  const value = (text: string) => decimal(text);
  if (metric.kind === 'largest_holding') {
    // 未展開的基金並非單一資產，其內容可能分散，亦可能與最大資產重疊。
    const hidden = risk.underlyings.filter((entry) => entry.opaque === 'fund_unknown_part' || entry.opaque === 'fund_not_expanded');
    const low = risk.underlyings.filter((entry) => !hidden.includes(entry)).map((entry) => value(entry.valueHKD)).reduce((top, entry) => (entry > top ? entry : top), ZERO);
    return { low, high: low + sum(hidden.map((entry) => value(entry.valueHKD))) };
  }
  if (metric.kind === 'theme') {
    const low = unionOf(risk.underlyings, metric.themes);
    const doubtful = risk.underlyings.filter((entry) => (!entry.classified || entry.opaque === 'fund_unknown_part') && !entry.themes.some((theme) => metric.themes.includes(theme)));
    return { low, high: low + sum(doubtful.map((entry) => value(entry.valueHKD))) };
  }
  if (metric.kind === 'defence_net') {
    if (risk.defence.policy.status !== 'applied') return 'defence_policy_missing';
    return { low: value(risk.defence.policy.netHKD!), high: value(risk.defence.policy.netHKD!) };
  }
  if (metric.kind === 'borrowing') return { low: value(risk.defence.borrowingHKD), high: value(risk.defence.borrowingHKD) };
  if (risk.collateral.status !== 'assessed') return risk.collateral.status === 'no_borrowing' ? 'no_borrowing' : 'collateral_unavailable';
  const factors = risk.collateral.positions.filter((entry) => entry.healthFactor !== null).map((entry) => value(entry.healthFactor!));
  const lowest = factors.reduce((least, entry) => (entry < least ? entry : least));
  return { low: lowest, high: lowest };
}

function evaluate(rules: RiskRule[], policyDate: string, risk: Omit<ReportV2Risk, 'rules'>): RuleResult[] {
  return [...new Set(rules.map((rule) => rule.ruleId))].flatMap((ruleId): RuleResult[] => {
    const versions = rules.filter((rule) => rule.ruleId === ruleId);
    const latest = effectivePolicy(versions, policyDate);
    if (!latest || latest.retired) return [];
    // 同一版本有兩筆內容不同的紀錄時，以最先確認的一筆為準，並停止判斷。
    const rule = versions.find((entry) => entry.version === latest.version && entry.confirmed) ?? latest;
    const rewritten = versions.find((entry) => entry.version === rule.version && !entry.retired && !sameLimit(entry, rule));
    const { recordedAt: _recordedAt, ...shown } = rule;
    const earlier = versions.filter((entry) => entry.version < rule.version && entry.confirmed).sort((left, right) => left.version - right.version).at(-1);
    const previous = earlier ? { version: earlier.version, threshold: String(earlier.threshold), comparator: earlier.comparator } : null;
    const unavailable = (reason: string, observed: string | null = null): RuleResult[] => [{ ...shown, observed, status: 'unavailable', reasons: [reason], previous }];
    if (rewritten) return [{ ...unavailable('threshold_conflict')[0], conflict: conflictOf(rewritten) }];
    const threshold = parseDecimal(rule.threshold);
    if (threshold === null) return unavailable('threshold_invalid');
    const range = observe(rule.metric, risk);
    if (typeof range === 'string') return range === 'no_borrowing' ? [{ ...shown, observed: null, status: rule.confirmed ? 'not_triggered' : 'example', reasons: [range], previous }] : unavailable(range);
    let { low, high } = range;
    if (rule.denominator !== null) {
      const base = parseDecimal(rule.denominator === 'net_assets' ? risk.netAssetsHKD : risk.positiveAssetsHKD);
      if (base === null || base <= ZERO) return unavailable('denominator_not_positive');
      [low, high] = [divide(low, base), divide(high, base)];
    }
    const [first, last] = [crossed(low, rule.comparator, threshold), crossed(high, rule.comparator, threshold)];
    // 未知部分足以改變結論時，不判定為已觸發或未觸發。
    if (first !== last) return unavailable('depends_on_unknown', toText(low));
    return [{ ...shown, observed: toText(low), status: !rule.confirmed ? 'example' : first ? 'triggered' : 'not_triggered', reasons: [], previous }];
  });
}

const EMPTY_DEFENCE: ReportV2Risk['defence'] = {
  cashHKD: '0', restrictedCashHKD: '0', treasuryBillHKD: '0', pledgedBillHKD: '0', otherBondHKD: '0', stablecoinHKD: '0', negativeCashHKD: '0', borrowingHKD: '0', otherNegativeHKD: '0',
  policy: { status: 'not_configured', version: null, include: [], deduct: [], netHKD: null, reason: null }, loans: [], undatedBorrowingHKD: null, loanReasons: [],
};

/** 期末的穿透風險、防守、抵押、警戒線及壓力測試。純函數，只用期末快照及已保存的設定。 */
export function buildRisk(input: RiskInput, closing: ValuationResult | null, policyDate: string): { risk: ReportV2Risk; stress: ReportV2Stress; issues: ReportV2Issue[] } {
  const scenarios: StressScenario[] = [...input.scenarios, ...DEMO_SCENARIOS];
  const reasons = !closing ? ['closing_missing'] : closing.net === null ? ['closing_incomplete'] : closing.valuationMs === null ? ['valuation_time_unknown'] : [];
  if (reasons.length || !closing) {
    const risk: ReportV2Risk = {
      status: 'unavailable', settingsVersion: input.version, reasons, positiveAssetsHKD: null, netAssetsHKD: null, direct: [], currencies: [], funds: [], underlyings: [], shorts: [], themes: [], overlaps: [],
      unclassified: { count: 0, valueHKD: '0' }, byKind: { direct: '0', business: '0', fund: '0', leveraged: '0' }, targetThemes: [], defence: EMPTY_DEFENCE,
      collateral: { status: 'unavailable', borrowingHKD: '0', uncoveredHKD: null, reasons, positions: [] }, rules: [],
    };
    return { risk, stress: { scenarios: scenarios.map((scenario) => runStress(risk, scenario)) }, issues: [] };
  }
  const net = closing.net!;
  const valuationMs = closing.valuationMs!;
  const assets = decimal(closing.balance.positiveAssetsHKD!);
  const share = (value: Decimal, base: Decimal) => (base > ZERO ? toText(divide(value, base)) : null);
  const exposure = buildExposure(closing.rows, input, valuationMs, assets, net);
  const themesOf = themeFinder(input);
  const currencies = new Map<string, Decimal>();
  for (const { currency, hkd } of closing.rows) if (hkd !== null && hkd > ZERO) currencies.set(currency, (currencies.get(currency) ?? ZERO) + hkd);
  const targets = scenarioTargets(scenarios);
  const defence = buildDefence(closing.rows, input, closing.rates, valuationMs, policyDate);
  const partial = {
    status: 'available' as const, settingsVersion: input.version, reasons: net > ZERO ? [] : ['denominator_not_positive'], positiveAssetsHKD: toText(assets), netAssetsHKD: toText(net),
    direct: closing.allocation.map((slice) => ({ assetType: slice.assetType, valueHKD: slice.valueHKD, shareOfAssets: slice.share, shareOfNet: share(decimal(slice.valueHKD), net) })),
    currencies: [...currencies.entries()].sort(([, left], [, right]) => (left > right ? -1 : 1)).map(([currency, value]) => ({ currency, valueHKD: toText(value), shareOfAssets: share(value, assets) })),
    ...exposure,
    targetThemes: [...targets.entries()].map(([key, target]) => ({ key, themes: themesOf(target).themes })),
    defence, collateral: buildCollateral(closing.rows, input, decimal(defence.borrowingHKD), closing.rates, valuationMs),
  };
  const risk: ReportV2Risk = { ...partial, rules: evaluate(input.rules, policyDate, partial) };

  const issues: ReportV2Issue[] = [];
  const issue = (code: string, message: string, amountHKD?: string) => issues.push({ code, area: 'risk', severity: 'review', message, ...(amountHKD ? { amountHKD } : {}) });
  const opaque = (kind: string) => risk.underlyings.filter((entry) => entry.opaque === kind);
  const totalOf = (entries: typeof risk.underlyings) => toText(sum(entries.map((entry) => decimal(entry.valueHKD))));
  const unexpanded = opaque('fund_not_expanded');
  if (unexpanded.length) issue('fund_not_expanded', `有 ${unexpanded.length} 隻基金沒有可用的成分資料，未能展開至底層資產，主題曝險可能偏低。`, totalOf(unexpanded));
  const unknown = opaque('fund_unknown_part');
  if (unknown.length) issue('fund_unknown_part', '部分基金的成分資料未涵蓋全部權重，其餘列為未知。', totalOf(unknown));
  if (risk.unclassified.count) issue('theme_unclassified', `有 ${risk.unclassified.count} 項股票或基金未歸類主題，主題曝險可能偏低。`, risk.unclassified.valueHKD);
  if (risk.collateral.status === 'unavailable') issue('collateral_unavailable', '借貸的抵押資料不足，未能評估健康因子，亦不提供清算價。', risk.collateral.borrowingHKD === '0' ? undefined : risk.collateral.borrowingHKD);
  return { risk, stress: { scenarios: scenarios.map((scenario) => runStress(risk, scenario)) }, issues };
}
