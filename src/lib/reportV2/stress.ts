import type { ReportV2Risk, ShockTarget, StressItem, StressResult, StressScenario, StressShock, StressUncovered, UnderlyingExposure } from '../../types/reportV2Phase3';
import { decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { PRICE_THEMES, riskKey } from './exposure.js';
import { isListedClass } from './identity.js';

const asset = (ticker: string, name: string, assetType: string, change: string): StressShock => ({ target: { kind: 'asset', ticker, name, assetType, currency: 'USD' }, change });
const DEMO_SHOCKS = [asset('BTC', '比特幣', 'crypto', '-0.3'), asset('ETH', '以太幣', 'crypto', '-0.4'), asset('TSLA', '特斯拉', 'stock', '-0.4'), asset('NVDA', '英偉達', 'stock', '-0.3')];
/** 規格指定的示範參數；只供敏感度測試，沒有預測機率。 */
export const DEMO_SCENARIOS: StressScenario[] = [
  { id: 'demo-sync', name: '同步下跌', origin: 'demo', shocks: DEMO_SHOCKS },
  ...DEMO_SHOCKS.map((shock): StressScenario => ({ id: `demo-${riskKey(shock.target as Extract<ShockTarget, { kind: 'asset' }>)}`, name: `${(shock.target as { name: string }).name}單項下跌`, origin: 'demo', shocks: [shock] })),
];

/** 只接受下跌情境：大於 0% 至 100% 的跌幅。 */
export function shockProblem(shock: StressShock): string | null {
  const change = parseDecimal(shock.change);
  if (change === null || change >= ZERO || change < -ONE) return 'shock_invalid';
  return shock.holdingDays === undefined || (Number.isInteger(shock.holdingDays) && shock.holdingDays > 0 && shock.holdingDays <= 366) ? null : 'shock_period_invalid';
}
export const targetKey = (target: ShockTarget) => (target.kind === 'asset' ? riskKey(target) : `theme|${target.theme}`);

/**
 * 其他價格、匯率及負債固定時的直接損益。
 * 每項底層資產只套用一次最終衝擊：個別資產的指定變幅優先，其次為所屬主題之中跌幅最大者。
 */
export function runStress(risk: ReportV2Risk, scenario: StressScenario): StressResult {
  const base = { id: scenario.id, name: scenario.name, origin: scenario.origin, shocks: scenario.shocks };
  const net = parseDecimal(risk.netAssetsHKD);
  const problems = scenario.shocks.map(shockProblem).filter((problem): problem is string => problem !== null);
  const keys = scenario.shocks.map((shock) => targetKey(shock.target));
  if (!keys.length) problems.push('shock_invalid');
  if (new Set(keys).size !== keys.length) problems.push('shock_duplicated');
  if (risk.status !== 'available' || net === null || problems.length) {
    return { ...base, status: 'unavailable', reasons: problems.length ? [...new Set(problems)] : risk.reasons, items: [], lossHKD: null, lossShareOfNet: null, netBeforeHKD: risk.netAssetsHKD,
      netAfterHKD: null, availableCashHKD: null, largest: null, uncovered: [] };
  }
  const assets = new Map(scenario.shocks.flatMap((shock) => (shock.target.kind === 'asset' ? [[riskKey(shock.target), shock] as const] : [])));
  const themes = scenario.shocks.flatMap((shock) => (shock.target.kind === 'theme' ? [{ theme: shock.target.theme, change: decimal(shock.change) }] : []));
  const positions = [...risk.underlyings, ...risk.shorts];
  // 與受壓資產同一主題而沒有假設的持倉，須列為未涵蓋。
  const related = new Set([
    ...themes.map((entry) => entry.theme), ...positions.filter((entry) => assets.has(entry.key)).flatMap((entry) => entry.themes),
    ...risk.targetThemes.filter((entry) => assets.has(entry.key)).flatMap((entry) => entry.themes),
  ]);
  const items: Array<StressItem & { loss: Decimal }> = [];
  const uncovered: StressUncovered[] = [];
  const omit = (entry: Pick<UnderlyingExposure, 'key' | 'name' | 'ticker' | 'valueHKD'>, reason: string) => uncovered.push({ key: entry.key, name: entry.name, ticker: entry.ticker, valueHKD: entry.valueHKD, reason });
  for (const entry of positions) {
    const direct = assets.get(entry.key);
    let change: Decimal | null = null;
    if (entry.opaque === 'fund_unknown_part') { omit(entry, 'fund_unknown_part'); continue; }
    if (entry.opaque === 'leveraged') {
      // 每日倍數不可直接套用；只有使用者按產品及持有期指定變幅時才計算。
      if (!direct || direct.holdingDays === undefined) { omit(entry, 'leverage_model_missing'); continue; }
      change = decimal(direct.change);
    } else if (direct) change = decimal(direct.change);
    else if (entry.opaque) { omit(entry, 'fund_not_expanded'); continue; }
    else {
      const matched = themes.filter(({ theme }) => entry.themes.includes(theme) && !(PRICE_THEMES.includes(theme) && isListedClass(entry.assetType))).map((shock) => shock.change);
      if (matched.length) change = matched.reduce((worst, value) => (value < worst ? value : worst));
    }
    if (change === null) {
      // 同一代號的合約（例如期權）與正股不同，不可套用正股跌幅。
      const contract = [...assets.keys()].some((key) => key.endsWith('|') && entry.key.startsWith(key));
      if (contract || entry.themes.some((theme) => related.has(theme))) omit(entry, 'related_no_model');
      continue;
    }
    const loss = -multiply(decimal(entry.valueHKD), change);
    items.push({ key: entry.key, name: entry.name, ticker: entry.ticker, valueHKD: entry.valueHKD, change: toText(change), lossHKD: toText(loss), held: true, loss });
  }
  for (const shock of scenario.shocks) {
    if (shock.target.kind !== 'asset' || positions.some((entry) => entry.key === riskKey(shock.target as Extract<ShockTarget, { kind: 'asset' }>))) continue;
    const target = shock.target;
    const fund = risk.funds.find((entry) => entry.status === 'expanded' && riskKey({ ...target, ticker: entry.ticker }) === riskKey(target));
    // 已展開的基金只按底層資產計算，母基金不可再套用一次。
    if (fund) omit({ key: riskKey(target), name: fund.name, ticker: fund.ticker, valueHKD: fund.valueHKD }, 'fund_already_expanded');
    else items.push({ key: riskKey(target), name: target.name ?? target.ticker, ticker: target.ticker, valueHKD: '0', change: toText(decimal(shock.change)), lossHKD: '0', held: false, loss: ZERO });
  }
  items.sort((left, right) => (left.loss === right.loss ? 0 : left.loss > right.loss ? -1 : 1));
  const loss = sum(items.map((entry) => entry.loss));
  const largest = items[0]?.loss > ZERO ? items[0] : null;
  return {
    ...base, status: 'available', reasons: [...(risk.defence.borrowingHKD !== '0' ? ['borrowing_held_constant'] : []), ...(positions.some((entry) => !entry.classified && !assets.has(entry.key)) ? ['unclassified_unchanged'] : []), ...(net <= ZERO ? ['denominator_not_positive'] : [])],
    items: items.map(({ loss: _loss, ...entry }) => entry), lossHKD: toText(loss), lossShareOfNet: net > ZERO ? toText(divide(loss, net)) : null,
    netBeforeHKD: toText(net), netAfterHKD: toText(net - loss), availableCashHKD: risk.defence.cashHKD,
    largest: largest && { name: largest.name, ticker: largest.ticker, lossHKD: largest.lossHKD },
    uncovered: uncovered.sort((left, right) => Number(decimal(right.valueHKD) - decimal(left.valueHKD))),
  };
}
