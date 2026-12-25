import type { ReportFactsV2 } from '../../types/reportV2';
import type {
  AaveResult, DefenceAsset, DefenceLiability, ExposureKind, ReportV2Collateral, ReportV2Defence, RiskComparator, RiskDenominator, RiskMetric, RiskTheme, RuleResult, ShockTarget, StressResult, StressShock,
} from '../../types/reportV2Phase3';
import type { ReportV2Section } from './present';
import type { PresentTools } from './presentPhase2';
import { decimal, multiply, parseDecimal, toFixedText, toText, ZERO } from './decimal.js';

/** 第三階段的顯示文字。畫面、複製及模型輸入共用。 */
export const phase3ReasonLabels: Record<string, string> = {
  fund_composition_missing: '沒有截至報告日已公佈的成分',
  fund_weights_invalid: '成分權重無效',
  fund_weights_over_100: '成分權重合計超過百分之一百',
  fund_constituents_duplicated: '成分重複',
  fund_not_expanded: '基金沒有成分資料',
  fund_unknown_part: '基金未公佈的成分',
  fund_already_expanded: '基金已按底層資產計算，不再對母基金重複套用',
  leverage_model_missing: '槓桿或反向產品沒有按產品及持有期設定的模型',
  related_no_model: '與受壓資產同一主題，但沒有可靠的價格關係',
  unclassified_unchanged: '未分類的資產假設價格不變',
  borrowing_held_constant: '借貸金額假設不變，沒有計算強制平倉',
  shock_invalid: '假設跌幅須大於 0%，最多 100%',
  shock_period_invalid: '持有期須為一至三百六十六日',
  shock_duplicated: '同一資產或主題在情境內重複',
  collateral_not_provided: '沒有抵押數量、清算門檻、鏈上價格及時間',
  collateral_unavailable: '健康因子未能評估',
  borrowing_conflict: '快照所記借貸與抵押紀錄不符',
  borrowing_partly_uncovered: '部分借貸沒有抵押資料',
  no_borrowing: '沒有借貸',
  aave_time_missing: '缺少資料時間',
  aave_stale: '資料早於估值超過二十四小時',
  aave_mode_missing: '缺少適用模式',
  aave_collateral_missing: '缺少抵押品',
  aave_collateral_quantity_missing: '缺少抵押數量',
  aave_debt_missing: '缺少借款',
  aave_debt_quantity_missing: '缺少借款數量',
  aave_collateral_conflict: '所填抵押數量多於快照所記持倉',
  aave_price_missing: '缺少鏈上價格',
  aave_threshold_missing: '缺少有效的清算門檻',
  loan_exceeds_borrowing: '還款紀錄的本金多於快照所記借貸',
  defence_policy_missing: '尚未確認防守淨額的計算政策',
  depends_on_unknown: '結論取決於未展開基金或未分類資產，不作判斷',
  threshold_invalid: '門檻無效',
  threshold_conflict: '門檻衝突：同一版本的紀錄與已核准門檻不符，沿用原值並暫停判斷，須另立新版本批准',
};
export const themeLabels: Record<RiskTheme, string> = { ai: '人工智能', semiconductor: '半導體', crypto: '加密資產', rates: '利率', china_tech: '中國科技' };
const kindLabels: Record<ExposureKind, string> = { direct: '直接持有', business: '企業業務相關', fund: '基金底層', leveraged: '槓桿或反向產品' };
export const defenceAssetLabels: Record<DefenceAsset, string> = { cash: '可動用現金', treasury_bill: '未抵押短期國庫券', stablecoin: '穩定幣', bond: '其他債券' };
export const defenceLiabilityLabels: Record<DefenceLiability, string> = { negative_cash: '負現金', borrowing: '借貸', other_negative: '其他負值' };
export const comparatorLabels: Record<RiskComparator, string> = { '>': '高於', '>=': '不低於', '<': '低於', '<=': '不高於' };
export const denominatorLabels: Record<RiskDenominator, string> = { net_assets: '淨資產', positive_assets: '正值資產' };
const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密資產', cash: '正現金' };

const percent = (value: string | null) => { const parsed = parseDecimal(value); return parsed === null ? null : `${toFixedText(multiply(parsed, decimal(100)), 2)}%`; };
/** 健康因子只會向下捨入，以免 0.9996 顯示為 1.000。 */
export const formatFactor = (value: string) => { const [whole, fraction = ''] = value.split('.'); return `${whole}.${fraction.slice(0, 3).padEnd(3, '0')}`; };
export const metricLabel = (metric: RiskMetric) => (metric.kind === 'theme' ? `${metric.themes.map((theme) => themeLabels[theme]).join('＋')}${metric.themes.length > 1 ? '聯合曝險' : '曝險'}`
  : { largest_holding: '最大單一資產（穿透後）', defence_net: '防守淨額', borrowing: '借貸', health_factor: '健康因子' }[metric.kind]);
const targetLabel = (target: ShockTarget) => (target.kind === 'theme' ? `${themeLabels[target.theme]}主題` : target.name && target.name !== target.ticker ? `${target.name}（${target.ticker}）` : target.ticker);
export const shockLabel = (shock: StressShock) => `${targetLabel(shock.target)} ${percent(String(shock.change)) ?? '無效'}${shock.holdingDays ? `（持有 ${shock.holdingDays} 日）` : ''}`;
export const ruleLimit = (rule: Pick<RuleResult, 'metric' | 'denominator' | 'comparator' | 'threshold'>) =>
  `${comparatorLabels[rule.comparator]} ${rule.denominator === null ? String(rule.threshold) : `${percent(String(rule.threshold))}（分母：${denominatorLabels[rule.denominator]}）`}`;
const negative = (value: string) => toText(-decimal(value));

/** 一個情境的完整文字；月報及即時試算共用。 */
export function stressLine(result: StressResult, tools: Pick<PresentTools, 'money' | 'reasons' | 'join'>) {
  const { money, reasons, join } = tools;
  if (result.status === 'unavailable') return { key: `stress-${result.id}`, label: result.name, value: '不提供', note: reasons(result.reasons) };
  const uncovered = result.uncovered.length ? `未涵蓋 ${result.uncovered.length} 項：${result.uncovered.slice(0, 5).map((entry) => `${entry.name} ${money(entry.valueHKD)}（${reasons([entry.reason])}）`).join('、')}${result.uncovered.length > 5 ? '等' : ''}` : '';
  return {
    key: `stress-${result.id}`, label: result.name, value: money(negative(result.lossHKD!), true),
    note: join(result.shocks.map(shockLabel).join('、'), result.items.every((entry) => !entry.held) ? '沒有持有所列資產' : '',
      result.lossShareOfNet === null ? '淨資產非正，不計算佔比' : `佔淨資產 ${percent(result.lossShareOfNet)}`, `壓力後淨資產 ${money(result.netAfterHKD)}`, `可用現金 ${money(result.availableCashHKD)}`,
      result.largest ? `最大損失來源 ${result.largest.name} ${money(negative(result.largest.lossHKD), true)}` : '', uncovered, reasons(result.reasons.filter((reason) => reason !== 'denominator_not_positive'))),
  };
}

/** 防守淨額所包括的資產及扣除的負債；月報與版本差異共用。 */
export const defenceFormula = ({ include, deduct }: ReportV2Defence['policy']) => `${include.map((key) => defenceAssetLabels[key]).join('＋')}${deduct.length ? ` − ${deduct.map((key) => defenceLiabilityLabels[key]).join(' − ')}` : ''}`;

const ruleStatus: Record<RuleResult['status'], string> = { triggered: '已觸發', not_triggered: '未觸發', example: '示例，未確認', unavailable: '未能判斷' };

/** 正文前的摘要。沒有使用者自行填寫的理由或借貸名稱，可供模型使用。 */
export function buildPhase3Sections(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { risk, stress } = facts;
  if (!risk || !stress) return [];
  const { money, reasons, join, residual } = tools;
  if (risk.status === 'unavailable') return [{ key: 'riskDirect', title: '穿透風險及壓力測試', lines: [{ key: 'riskStatus', label: '狀態', value: '不提供', note: reasons(risk.reasons) }] }];
  const shares = (entry: { shareOfAssets: string | null; shareOfNet: string | null }) =>
    join(entry.shareOfAssets === null ? '' : `佔正值資產 ${percent(entry.shareOfAssets)}`, entry.shareOfNet === null ? '淨資產非正，不計算淨值比例' : `佔淨資產 ${percent(entry.shareOfNet)}`);
  const kinds = (byKind: Record<ExposureKind, string>) => (Object.keys(kindLabels) as ExposureKind[]).filter((kind) => byKind[kind] !== '0').map((kind) => `${kindLabels[kind]} ${money(byKind[kind])}`).join('、');
  const { defence, collateral } = risk;
  const factor = factorText(collateral);
  const liabilities = [defence.borrowingHKD, defence.negativeCashHKD, defence.otherNegativeHKD];
  const expanded = risk.funds.filter((fund) => fund.status === 'expanded').length;
  const opaque = risk.underlyings.filter((entry) => entry.opaque === 'fund_unknown_part' || entry.opaque === 'fund_not_expanded');
  const amount = (values: string[]) => money(toText(values.reduce((total, value) => total + decimal(value), ZERO)));
  const overlapping = risk.overlaps.filter((entry) => entry.intersectionHKD !== '0');
  const amounts: Array<[string, string, string, string?]> = [
    ['cash', '可動用現金', defence.cashHKD, '不包括已註明為受限制者'], ['treasury_bill', '未抵押短期國庫券', defence.treasuryBillHKD, '只計算已註明到期日而沒有抵押者'],
    ['stablecoin', '穩定幣', defence.stablecoinHKD, '不等同現金'], ['bond', '其他債券', defence.otherBondHKD, '不等同現金'],
    ['restricted', '受限制現金', defence.restrictedCashHKD], ['pledged', '已抵押短期國庫券', defence.pledgedBillHKD],
    ['negative_cash', '負現金', negative(defence.negativeCashHKD)], ['borrowing', '借貸', negative(defence.borrowingHKD)], ['other_negative', '其他負值', negative(defence.otherNegativeHKD)],
  ];
  return [
    { key: 'riskDirect', title: '直接持倉', lines: [
      ...risk.direct.map((entry) => ({ key: `direct-${entry.assetType}`, label: typeLabels[entry.assetType] ?? entry.assetType, value: money(entry.valueHKD), note: shares(entry) })),
      { key: 'direct-liabilities', label: '負債', value: amount(liabilities.map(negative)) },
      { key: 'direct-currency', label: '報價幣別', value: risk.currencies.map((entry) => `${entry.currency} ${percent(entry.shareOfAssets) ?? '—'}`).join('、'), note: '以正值資產計；只反映報價幣別，不代表經濟風險' },
    ] },
    { key: 'riskThemes', title: '經濟主題（基金已展開至底層資產）', lines: [
      ...risk.themes.map((entry) => ({ key: `theme-${entry.theme}`, label: themeLabels[entry.theme], value: money(entry.valueHKD), note: entry.valueHKD === '0' ? '沒有已歸類的持倉' : join(shares(entry), kinds(entry.byKind)) })),
      ...overlapping.map((entry) => ({ key: `overlap-${entry.themes.join('-')}`, label: `${entry.themes.map((theme) => themeLabels[theme]).join('＋')}聯合曝險`, value: money(entry.valueHKD),
        note: join(shares(entry), `${money(entry.firstHKD)} ＋ ${money(entry.secondHKD)} − 重疊 ${money(entry.intersectionHKD)}`, residual(entry.valueHKD, [[entry.firstHKD, 1], [entry.secondHKD, 1], [entry.intersectionHKD, -1]])) })),
      { key: 'theme-coverage', label: '涵蓋範圍', value: risk.unclassified.count || opaque.length ? '不完整' : '全部持倉已歸類',
        note: join('同一資產可屬多個主題，各主題不可直接相加；市值全數計入，不代表業務全屬該主題', risk.unclassified.count ? `未分類 ${risk.unclassified.count} 項 ${money(risk.unclassified.valueHKD)}` : '',
          risk.funds.length ? `基金 ${risk.funds.length} 隻，已展開 ${expanded} 隻` : '', opaque.length ? `底層未知 ${amount(opaque.map((entry) => entry.valueHKD))}` : '') },
    ] },
    { key: 'riskSensitivity', title: '風險敏感度', lines: [
      ...(Object.keys(kindLabels) as ExposureKind[]).map((kind) => ({ key: `kind-${kind}`, label: kindLabels[kind], value: money(risk.byKind[kind]),
        note: { direct: '', business: '持有與加密資產或利率相關的企業；市值不等同等額現貨', fund: '經基金間接持有，包括未知成分', leveraged: '每日倍數不可直接套用於整個月' }[kind] || undefined })),
      ...(risk.shorts.length ? [{ key: 'kind-short', label: '空倉', value: amount(risk.shorts.map((entry) => entry.valueHKD)), note: '沒有用以抵銷上列主題曝險' }] : []),
    ] },
    { key: 'stress', title: '壓力測試（假設情境，沒有預測機率）', lines: stress.scenarios.map((entry) => stressLine(entry, tools)) },
    { key: 'defence', title: '防守資金', lines: [
      ...amounts.filter(([key, , value]) => value !== '0' || ['cash', 'treasury_bill'].includes(key)).map(([key, label, value, note]) => ({ key: `defence-${key}`, label, value: money(value), note })),
      { key: 'defence-net', label: '防守淨額', value: defence.policy.netHKD === null ? '未設定' : money(defence.policy.netHKD, true),
        note: defence.policy.status === 'not_configured' ? '尚未確認包括哪些資產及扣除哪些負債，系統不代為決定'
          : join(defenceFormula(defence.policy),
            defence.policy.status === 'example' ? '只作示例，政策未確認' : `政策第 ${defence.policy.version} 版`) },
    ] },
    { key: 'collateral', title: '借貸及抵押', lines: [
      { key: 'collateral-status', label: '抵押狀態', value: { no_borrowing: '無借貸', assessed: '已評估', unavailable: '未能評估' }[collateral.status],
        note: join(collateral.status === 'no_borrowing' && defence.negativeCashHKD !== '0' ? `另有負現金 ${money(defence.negativeCashHKD)}` : '', reasons(collateral.reasons),
          collateral.status === 'unavailable' && collateral.uncoveredHKD !== null && collateral.uncoveredHKD !== '0' ? `涉及借貸 ${money(collateral.uncoveredHKD)}` : '', collateral.status === 'unavailable' ? '不提供清算價' : '') },
      ...collateral.positions.map((entry, index) => ({ key: `collateral-${index}`, label: `健康因子 ${index + 1}`,
        value: factor(entry),
        note: join(entry.asOf ? `截至 ${entry.asOf.slice(0, 16).replace('T', ' ')}` : '', entry.mode ?? '', collateral.status === 'assessed' && entry.status === 'assessed' ? '低於 1 即可被清算；價格及門檻其後可變，並非安全保證' : reasons(entry.reasons)) })),
      ...(defence.borrowingHKD === '0' ? [] : [{ key: 'collateral-due', label: '還款到期日', value: defence.loans.length ? `已登記 ${defence.loans.length} 筆` : '未有資料',
        note: join(defence.loans.map((loan) => `${loan.valueHKD === null ? `${loan.currency} ${loan.principal}` : money(loan.valueHKD)} ${loan.status === 'open_ended' ? '沒有固定還款期' : `${loan.dueDate} 到期${loan.status === 'overdue' ? '（已過期）' : ''}`}`).join('、'),
          defence.undatedBorrowingHKD === null || defence.undatedBorrowingHKD === '0' ? '' : `到期日不詳 ${money(defence.undatedBorrowingHKD)}`, reasons(defence.loanReasons)) }]),
    ] },
    { key: 'riskRules', title: '警戒線', lines: risk.rules.length ? risk.rules.map((rule) => ({
      key: `rule-${rule.ruleId}`, label: metricLabel(rule.metric), value: ruleStatus[rule.status],
      note: join(`條件：${ruleLimit(rule)}`, rule.observed === null ? '' : `現為 ${rule.denominator === null ? formatFactor(rule.observed) : percent(rule.observed)}`, `第 ${rule.version} 版，${rule.effectiveFrom} 起生效`, reasons(rule.reasons)),
    })) : [{ key: 'rule-none', label: '警戒線', value: '未設定', note: '須由使用者確認門檻，系統不代為決定' }] },
  ];
}

/** 只有整體已評估時才顯示健康因子；舊版已保存的個別數值同樣不顯示。 */
const factorText = (collateral: ReportV2Collateral) => (entry: AaveResult): string => entry.status === 'no_debt' ? '無借貸'
  : collateral.status === 'assessed' && entry.status === 'assessed' && entry.healthFactor !== null ? formatFactor(entry.healthFactor) : '未能評估';

/** 底層資產、基金來源、逐項損失、借貸名稱及政策理由；內含使用者自行填寫的文字，不送往模型。 */
export function buildRiskDetailSections(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { risk, stress } = facts;
  if (!risk || !stress || risk.status === 'unavailable') return [];
  const { money, reasons, join } = tools;
  const section = (key: string, title: string, lines: ReportV2Section['lines']): ReportV2Section[] => (lines.length ? [{ key, title, lines }] : []);
  const sync = stress.scenarios.filter((entry) => entry.status === 'available' && (entry.origin === 'user' || entry.shocks.length > 1));
  return [
    ...section('riskUnderlyings', '穿透後的底層資產', risk.underlyings.slice(0, 30).map((entry) => ({ key: entry.key, label: entry.opaque === 'fund_unknown_part' ? entry.name : `${entry.name}（${entry.ticker}）`, value: money(entry.valueHKD),
      note: join(entry.parts.map((part) => `${part.fund === null ? kindLabels[part.kind] : part.kind === 'leveraged' ? `經 ${part.fund} 持有槓桿產品` : `經 ${part.fund}`} ${money(part.valueHKD)}`).join('、'),
        entry.themes.map((theme) => themeLabels[theme]).join('、') || (entry.classified ? '' : '未分類'), entry.opaque && entry.opaque !== 'leveraged' ? reasons([entry.opaque]) : '') }))),
    ...section('riskFunds', '基金成分來源', risk.funds.map((fund) => ({ key: fund.ticker, label: `${fund.name}（${fund.ticker}）`, value: money(fund.valueHKD),
      note: fund.status === 'expanded' ? join(`成分截至 ${fund.asOf}，${fund.publishedAt} 公佈`, `來源：${fund.source}`, `覆蓋 ${percent(fund.coveredWeight)}`, `未知 ${money(fund.unknownHKD)}`) : reasons([fund.reason!]) }))),
    ...sync.flatMap((entry) => section(`stressItems-${entry.id}`, `壓力測試明細：${entry.name}`, [
      ...entry.items.filter((item) => item.held).map((item, index) => ({ key: `${item.key}-${index}`, label: `${item.name}（${item.ticker}）`, value: money(negative(item.lossHKD), true), note: `市值 ${money(item.valueHKD)}，假設 ${percent(item.change)}` })),
      ...entry.uncovered.map((item, index) => ({ key: `uncovered-${item.key}-${index}`, label: `${item.name}（${item.ticker}）`, value: '未涵蓋', note: join(`市值 ${money(item.valueHKD)}`, reasons([item.reason])) })),
    ])),
    ...section('riskLoans', '借貸及還款', risk.defence.loans.map((loan, index) => ({ key: `loan-${index}`, label: loan.name, value: `${loan.currency} ${loan.principal}`, note: join(loan.dueDate === null ? '沒有固定還款期' : `${loan.dueDate} 到期`, `紀錄日期 ${loan.asOf}`) }))),
    ...section('riskAave', '抵押帳戶', risk.collateral.positions.map((entry) => ({ key: entry.id, label: entry.market, value: factorText(risk.collateral)(entry), note: join(entry.collateralValue === null ? '' : `抵押品 USD ${toFixedText(decimal(entry.collateralValue), 2)}`, entry.debtValue === null ? '' : `借款 USD ${toFixedText(decimal(entry.debtValue), 2)}`, `來源：${entry.source}`) }))),
    ...section('riskPolicies', '政策及門檻紀錄', [
      ...(risk.defence.policy.version === null ? [] : [{ key: 'defence', label: '防守淨額', value: `第 ${risk.defence.policy.version} 版`, note: `理由：${risk.defence.policy.reason}` }]),
      ...risk.rules.map((rule) => ({ key: rule.ruleId, label: metricLabel(rule.metric), value: ruleLimit(rule), note: join(
        rule.previous ? `舊值（第 ${rule.previous.version} 版）${ruleLimit({ ...rule, ...rule.previous })}` : '', rule.conflict ? reasons(['threshold_conflict']) : '', `理由：${rule.reason}`, `解除條件：${rule.release}`) })),
    ]),
  ];
}
