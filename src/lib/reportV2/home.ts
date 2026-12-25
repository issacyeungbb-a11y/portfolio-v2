import type { DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2, ReportV2Return } from '../../types/reportV2';
import type { RiskMetric, RiskTheme, RuleResult } from '../../types/reportV2Phase3';
import { decimal, divide, parseDecimal, toText, ZERO } from './decimal.js';
import { largestUnderlying } from './exposure.js';
import { describeReasons, flowStatusLabels, formatAmount, formatHongKongTime, formatRatio, toolsFor } from './present.js';
import { formatFactor, metricLabel, ruleLimit, themeLabels } from './presentPhase3.js';
import { actionText, narrativeStatusText, scopeLabels } from './presentPhase4.js';

/**
 * 首頁（決策摘要）：盈虧、風險及優先跟進。全部由系統計算結果組成，不經模型。
 * 沒有已確認警戒線的項目，只列實際佔比，不判定偏高、偏低或安全。
 */
export type HomeTone = 'alert' | 'pending' | 'info' | 'neutral';
export interface HomeTag { text: string; tone: HomeTone }
export interface HomeTile { key: string; label: string; value: string; detail: string; note?: string; direction: 'up' | 'down' | null }
export interface HomeRisk { key: string; label: string; value: string; note: string; tag: HomeTag; block: string }
export interface FollowUp { key: string; tag: HomeTag; text: string; note: string; block: string }
export interface ReportHome { tags: HomeTag[]; tiles: HomeTile[]; summary: string; risks: HomeRisk[]; followUps: FollowUp[] }

export const HOME_FOLLOW_UPS = 3;
export const NO_THRESHOLD = '未設定警戒線';
export const NO_THRESHOLD_NOTE = '未設定警戒線的項目只列實際佔比，不判定偏高或安全。';

const signOf = (value: string | null | undefined): -1 | 0 | 1 | null => { const parsed = parseDecimal(value); return parsed === null ? null : parsed > ZERO ? 1 : parsed < ZERO ? -1 : 0; };
const direction = (value: string | null | undefined): HomeTile['direction'] => ({ 1: 'up', [-1]: 'down' } as const)[signOf(value) as 1 | -1] ?? null;
const join = (...parts: Array<string | null | undefined>) => parts.filter(Boolean).join('｜');

/** 現有最可靠的一項回報；正式回報未齊備時，明示為估算。 */
function bestReturn({ performance }: ReportFactsV2): { label: string; entry: ReportV2Return } | null {
  const candidates = [['正式自然月回報', performance.formalMonth], ['自然月估算回報', performance.estimatedMonth], ['快照期間回報', performance.snapshotPeriod]] as const;
  const found = candidates.find(([, entry]) => entry.value !== null);
  return found ? { label: found[0], entry: found[1] } : null;
}

const missingScopes = ({ evidence }: ReportFactsV2) => (evidence?.scopes ?? []).filter((entry) => entry.status === 'missing');
const macroTag = (facts: ReportFactsV2): HomeTag => {
  const missing = missingScopes(facts).length;
  return !facts.evidence || missing === facts.evidence.scopes.length ? { text: '宏觀資料缺失', tone: 'pending' } : missing ? { text: '宏觀資料不全', tone: 'pending' } : { text: '宏觀資料已取得', tone: 'info' };
};

/** 以最多三句說明結餘、盈虧及市場資料；流水未核實時不作盈虧判斷。 */
function summarize(facts: ReportFactsV2, money: (value: string | null | undefined, sign?: boolean) => string): string {
  const { performance, flows } = facts;
  const [change, result, flow] = [performance.assetChangeHKD, performance.investmentResultHKD, flows.windowNetExternalHKD].map(signOf);
  const size = (value: string | null | undefined) => money(value?.replace(/^-/, ''));
  const balance = change === null ? '未能計算淨資產變化' : change === 0 ? '淨資產不變' : `淨資產${change > 0 ? '上升' : '下跌'} ${size(performance.assetChangeHKD)}`;
  const outcome = result === null ? '' : result === 0 ? '投資損益為零' : `投資${result > 0 ? '獲利' : '虧損'} ${size(performance.investmentResultHKD)}`;
  const first = result === null ? `${balance}${change === null ? '' : '，包含出入金'}；${describeReasons(performance.investmentResultReasons) || '投資損益未能提供'}，暫不判斷盈虧。`
    : flow === 1 && change === 1 && result === -1 ? `淨入金令結餘上升，${outcome}。`
    : flow === -1 && change === -1 && result === 1 ? `淨提款令結餘下跌，${outcome}。`
    : flow === 0 || flow === null ? `${balance}，${outcome}。` : `${balance}，當中${flow > 0 ? '淨入金' : '淨提款'} ${size(flows.windowNetExternalHKD)}，${outcome}。`;
  const best = result === null ? null : bestReturn(facts);
  const missing = missingScopes(facts);
  const market = !facts.evidence || missing.length === facts.evidence.scopes.length ? '外部市場資料有缺口，未能判斷市場原因。'
    : missing.length ? `欠缺${missing.map((entry) => scopeLabels[entry.scope]).join('、')}的截止前資料，不作相關市場歸因。` : '';
  return [first, best ? `${best.label}為 ${formatRatio(best.entry.value)}。` : '', market].join('');
}

/** 佔淨資產的比例；淨資產非正時改用正值資產，並註明分母。 */
function shareText(valueHKD: string, facts: ReportFactsV2): string {
  const { closing } = facts.balances;
  for (const [label, base] of [['淨資產', closing?.netAssetsHKD], ['正值資產', closing?.positiveAssetsHKD]] as const) {
    const total = parseDecimal(base);
    if (total !== null && total > ZERO) return `佔${label} ${formatRatio(toText(divide(decimal(valueHKD), total)), {})}`;
  }
  return '分母無效，不計算佔比';
}

const ruleTags: Record<RuleResult['status'], HomeTag> = {
  triggered: { text: '已觸發警戒線', tone: 'alert' }, not_triggered: { text: '未觸發警戒線', tone: 'neutral' }, unavailable: { text: '未能判斷', tone: 'pending' }, example: { text: NO_THRESHOLD, tone: 'neutral' },
};
const observedText = (rule: RuleResult) => (rule.observed === null ? '' : `現為 ${rule.denominator === null ? formatFactor(rule.observed) : formatRatio(rule.observed, {})}`);
const ruleNote = (rule: RuleResult) => join(`條件：${ruleLimit(rule)}`, observedText(rule), describeReasons(rule.reasons));

type Holding = ReportFactsV2['holdings'][number];
interface TopHolding { value: string; note: string[]; unknown: boolean }
/**
 * 最大單一資產。未能估值、沒有期末快照或基金未展開，均不等同沒有持倉；
 * 只有部分項目可以比較時，須註明排名範圍。
 */
function largestHolding(facts: ReportFactsV2, money: (value: string | null | undefined) => string): TopHolding {
  const { closing } = facts.balances;
  const missing = (value: string, ...note: string[]): TopHolding => ({ value, note, unknown: true });
  if (!closing) return missing('缺少期末快照，未能列出');
  const securities = facts.holdings.filter((entry) => entry.assetType !== 'cash');
  const unpriced = securities.filter((entry) => entry.valueHKD === null);
  const priced = securities.filter((entry) => signOf(entry.valueHKD) === 1);
  const larger = (best: Holding | null, entry: Holding) => (best === null || decimal(entry.valueHKD!) > decimal(best.valueHKD!) ? entry : best);

  if (!closing.complete) {
    const names = unpriced.length ? `${unpriced.slice(0, 3).map((entry) => entry.name || entry.ticker).join('、')}${unpriced.length > 3 ? '等' : ''}` : '';
    const gap = unpriced.length ? `${unpriced.length} 項證券或加密資產缺少價格或匯率（${names}）` : '期末估值不完整，部分資產或未列入快照';
    const best = priced.reduce(larger, null);
    if (!best) return missing(unpriced.length ? `仍持有 ${unpriced.length} 項證券或加密資產，未能估值` : '期末估值不完整，未能列出', gap);
    return missing(`${best.name}（只限已估值項目）`, money(best.valueHKD), `排名只包括 ${priced.length} 項已估值持倉；${gap}，未計入排名，實際最大資產可能不同`, '估值不完整，不計算佔比');
  }

  const risk = facts.risk?.status === 'available' ? facts.risk : null;
  const hidden = (risk?.underlyings ?? []).filter((entry) => entry.opaque === 'fund_not_expanded' || entry.opaque === 'fund_unknown_part');
  const top = risk ? largestUnderlying(risk.underlyings) : priced.reduce(larger, null);
  const scope = hidden.length ? `排名不包括 ${hidden.length} 項未展開或成分未明的基金部分` : '';
  if (top) return { value: `${top.name} ${shareText(top.valueHKD!, facts)}`, note: [risk ? '已計入基金底層' : '只計直接持倉', scope, money(top.valueHKD)], unknown: false };
  if (hidden.length) return missing('只持有未展開的基金，未能列出單一資產', scope);
  return { value: securities.some((entry) => signOf(entry.valueHKD) === -1) ? '沒有正值的證券或加密資產' : '沒有證券或加密資產持倉', note: [], unknown: false };
}

function buildRisks(facts: ReportFactsV2, money: (value: string | null | undefined, sign?: boolean) => string): HomeRisk[] {
  const { risk, stress } = facts;
  const available = risk?.status === 'available' ? risk : null;
  // 示例未經確認，不可當作已設定的警戒線。
  const rules = (available?.rules ?? []).filter((rule) => rule.confirmed);
  const against = (matches: (metric: RiskMetric) => boolean): { tag: HomeTag; limit: string } => {
    const own = rules.filter((rule) => matches(rule.metric));
    const rule = own.find((entry) => entry.status === 'triggered') ?? own.find((entry) => entry.status === 'unavailable') ?? own[0];
    return rule ? { tag: ruleTags[rule.status], limit: ruleNote(rule) } : { tag: { text: NO_THRESHOLD, tone: 'neutral' }, limit: '' };
  };
  const risks: HomeRisk[] = [];

  const holding = largestHolding(facts, money);
  const holdingRule = against((metric) => metric.kind === 'largest_holding');
  // 未能完整排名而又沒有對應警戒線時，標示資料不足，不可寫成沒有設定。
  risks.push({ key: 'holding', label: '最大單一資產', value: holding.value, note: join(...holding.note, holdingRule.limit), tag: holding.unknown && !holdingRule.limit ? ruleTags.unavailable : holdingRule.tag, block: '06' });

  const theme = available?.themes.filter((entry) => entry.valueHKD !== '0').reduce<{ theme: RiskTheme; valueHKD: string } | null>((best, entry) => (best === null || decimal(entry.valueHKD) > decimal(best.valueHKD) ? entry : best), null);
  if (available) {
    const themeRule = against((metric) => metric.kind === 'theme' && metric.themes.length === 1 && metric.themes[0] === theme?.theme);
    risks.push(theme ? { key: 'theme', label: '最大主題', value: `${themeLabels[theme.theme]} ${shareText(theme.valueHKD, facts)}`, note: join(money(theme.valueHKD), '各主題可重疊，不可相加', themeRule.limit), tag: themeRule.tag, block: '06' }
      : { key: 'theme', label: '最大主題', value: '沒有已歸類的主題持倉', note: '', tag: themeRule.tag, block: '06' });
  }

  const worst = (stress?.scenarios ?? []).filter((entry) => entry.status === 'available' && signOf(entry.lossHKD) === 1).reduce<NonNullable<typeof stress>['scenarios'][number] | null>((best, entry) => (best === null || decimal(entry.lossHKD!) > decimal(best.lossHKD!) ? entry : best), null);
  if (available) risks.push(worst ? { key: 'stress', label: '壓力測試最大損失', value: money(`-${worst.lossHKD}`, true), note: join(worst.name, worst.lossShareOfNet === null ? '' : `佔淨資產 ${formatRatio(worst.lossShareOfNet, {})}`, worst.uncovered.length ? `另有 ${worst.uncovered.length} 項未涵蓋` : ''), tag: { text: '假設情境', tone: 'neutral' }, block: '07' }
    : { key: 'stress', label: '壓力測試最大損失', value: '所列情境沒有損失', note: '只反映已設定的假設跌幅', tag: { text: '假設情境', tone: 'neutral' }, block: '07' });

  const count = (status: RuleResult['status']) => rules.filter((rule) => rule.status === status).length;
  const [triggered, unknown] = [rules.filter((rule) => rule.status === 'triggered'), count('unavailable')];
  if (risk?.status === 'unavailable') risks.push({ key: 'rules', label: '已確認警戒線', value: '未能評估', note: join(describeReasons(risk.reasons), '估值補齊後才可判斷是否觸發'), tag: ruleTags.unavailable, block: '06' });
  else risks.push(rules.length ? {
    key: 'rules', label: '已確認警戒線', value: triggered.length ? `${triggered.length} 條已觸發，共 ${rules.length} 條` : unknown ? `${unknown} 條未能判斷，共 ${rules.length} 條` : `${rules.length} 條均未觸發`,
    note: join(triggered.map((rule) => metricLabel(rule.metric)).join('、'), NO_THRESHOLD_NOTE), tag: triggered.length ? ruleTags.triggered : unknown ? ruleTags.unavailable : ruleTags.not_triggered, block: '06',
  } : { key: 'rules', label: '已確認警戒線', value: '未設定', note: NO_THRESHOLD_NOTE, tag: { text: NO_THRESHOLD, tone: 'neutral' }, block: '06' });
  return risks;
}

const TAGS = {
  triggered: { text: '已觸發', tone: 'alert' }, verify: { text: '待核對', tone: 'pending' }, missing: { text: '資料待補', tone: 'pending' }, open: { text: '未解決', tone: 'pending' }, view: { text: '查看', tone: 'info' },
} satisfies Record<string, HomeTag>;

/** 全部跟進事項，按重要次序排列：觸發、衝突、資金流水及估值、未解決事項、宏觀及正文、其他。 */
export function buildFollowUps(facts: ReportFactsV2, currency: DisplayCurrency): FollowUp[] {
  const { flows, quality, risk, evidence, actions, performance, changes } = facts;
  const { money } = toolsFor(facts, currency);
  const list: FollowUp[] = [];
  const add = (key: string, tag: HomeTag, text: string, note: string, block: string) => list.push({ key, tag, text, note, block });
  const rules = (risk?.status === 'available' ? risk.rules : []).filter((rule) => rule.confirmed);
  for (const rule of rules) if (rule.status === 'triggered') add(`rule-${rule.ruleId}`, TAGS.triggered, `檢討${metricLabel(rule.metric)}`, ruleNote(rule), '06');
  for (const rule of rules) if (rule.conflict) add(`conflict-${rule.ruleId}`, TAGS.verify, `核對${metricLabel(rule.metric)}的門檻衝突`, ruleNote(rule), '06');
  if (flows.status !== 'verified') add('flows', TAGS.verify, '核對資金流水', `${flowStatusLabels[flows.status]}，已確認 ${flows.confirmedAccounts.length}／${flows.requiredAccounts.length} 個帳戶；未核實前不提供投資損益`, '02');
  const blocking = quality.issues.filter((entry) => entry.severity === 'blocking' && entry.area !== 'flows');
  if (blocking.length) add('valuation', TAGS.missing, '修復估值資料', `${blocking[0].message}${blocking.length > 1 ? `另有 ${blocking.length - 1} 項` : ''}`, '12');
  for (const loan of risk?.defence.loans ?? []) if (loan.status === 'overdue') add(`loan-${loan.name}`, TAGS.verify, '核對已過還款期的借貸', `${loan.dueDate} 到期，${loan.valueHKD === null ? formatAmount(loan.principal, loan.currency) : money(loan.valueHKD)}`, '06');
  if (risk?.collateral.status === 'unavailable') add('collateral', TAGS.missing, '補齊借貸的抵押資料', '健康因子未能評估，不提供清算價', '06');
  for (const rule of rules) if (rule.status === 'unavailable' && !rule.conflict) add(`unknown-${rule.ruleId}`, TAGS.missing, `補齊資料以判斷${metricLabel(rule.metric)}`, ruleNote(rule), '06');
  for (const entry of actions?.items ?? []) {
    if (['suggestion', 'user'].includes(entry.kind) && ['pending', 'insufficient', 'triggered'].includes(entry.status)) add(`action-${entry.id}`, TAGS.open, actionText(entry), join(`連續 ${entry.months} 個月未解決`, entry.dueDate ? `期限 ${entry.dueDate}` : ''), '10');
  }
  const missing = missingScopes(facts);
  if (!evidence || missing.length) add('macro', TAGS.missing, '重試本月宏觀資料', evidence ? `欠缺：${missing.map((entry) => scopeLabels[entry.scope]).join('、')}` : '這份月報沒有保存宏觀證據', '04');
  if (narrativeStatusText(facts.narrative)) add('narrative', TAGS.missing, '重新生成正文', '已核對的數字不受影響', '11');
  if (performance.formalMonth.value === null && performance.estimatedMonth.value !== null) add('return', TAGS.view, '核對回報算法', `現列估算值；正式自然月回報不提供：${describeReasons(performance.formalMonth.reasons)}`, '02');
  const review = new Set(quality.issues.filter((entry) => entry.severity === 'review').map((entry) => entry.code)).size;
  if (review) add('limits', TAGS.view, `核對 ${review} 類資料限制`, '逐項原因及涉及金額見附錄', '12');
  if (changes) add('changes', TAGS.view, `核對與第 ${changes.previousRevision} 版的差異`, changes.lines.length + changes.omitted ? `共 ${changes.lines.length + changes.omitted} 項；${changes.reasons.join('；')}` : '兩版數字相同', '12');
  return list;
}

export function buildHome(facts: ReportFactsV2, currency: DisplayCurrency): ReportHome {
  const { money } = toolsFor(facts, currency);
  const { performance, flows, period } = facts;
  const { closing } = facts.balances;
  const best = performance.investmentResultHKD === null ? null : bestReturn(facts);
  const transit = (parseDecimal(flows.closingTransitHKD) ?? ZERO) - (parseDecimal(flows.openingTransitHKD) ?? ZERO);
  return {
    tags: [
      { text: period.label, tone: 'neutral' }, { text: `以${{ HKD: '港元', USD: '美元', JPY: '日圓' }[currency] ?? currency}顯示`, tone: 'neutral' },
      { text: flowStatusLabels[flows.status], tone: flows.status === 'verified' ? 'info' : 'pending' },
      ...(closing?.complete ? [] : [{ text: closing ? '估值不完整' : '缺少期末估值', tone: 'pending' as const }]), macroTag(facts),
    ],
    tiles: [
      { key: 'net', label: '期末淨資產', value: money(closing?.netAssetsHKD), detail: closing ? `估值截止 ${formatHongKongTime(closing.valuationAt)}` : '缺少期末快照', direction: null },
      { key: 'change', label: '資產變化', value: performance.assetChangeRatio === null ? money(performance.assetChangeHKD, true) : formatRatio(performance.assetChangeRatio),
        detail: performance.assetChangeHKD === null ? describeReasons(performance.assetChangeReasons) : `${performance.assetChangeRatio === null ? '' : `${money(performance.assetChangeHKD, true)}，`}包含出入金`, direction: direction(performance.assetChangeHKD) },
      { key: 'flow', label: '淨入金', value: money(flows.calendarNetExternalHKD, true), detail: flows.status === 'verified' ? '已核實' : '只反映帳面紀錄，尚未核實',
        // 期內損益按兩次估值之間的流水計算；兩者不同時列明，令加減關係可以核對。
        note: join(flows.windowNetExternalHKD !== null && flows.windowNetExternalHKD !== flows.calendarNetExternalHKD ? `計算損益時採用兩次估值之間的 ${money(flows.windowNetExternalHKD, true)}` : '', transit === ZERO ? '' : `另計轉帳途中資金 ${money(toText(transit), true)}`) || undefined, direction: null },
      { key: 'result', label: '投資損益', value: performance.investmentResultHKD === null ? '不提供' : money(performance.investmentResultHKD, true),
        detail: performance.investmentResultHKD === null ? describeReasons(performance.investmentResultReasons) : best ? `${best.label} ${formatRatio(best.entry.value)}` : '回報率不提供', direction: direction(performance.investmentResultHKD) },
    ],
    summary: summarize(facts, money), risks: buildRisks(facts, money), followUps: buildFollowUps(facts, currency),
  };
}
