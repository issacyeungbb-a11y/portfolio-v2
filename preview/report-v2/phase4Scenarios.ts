/** 第四階段模擬個案。所有持倉、數值、公司財報及來源網址均為虛構。 */
import { EMPTY_RISK_SETTINGS } from '../../src/lib/reportV2/risk.js';
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import { validateNarrative } from '../../src/lib/reportV2/narrative.js';
import { buildChanges } from '../../src/lib/reportV2/revisionDiff.js';
import { attachPhase4 } from '../../src/lib/reportV2/phase4.js';
import type { PreviousReport } from '../../src/lib/reportV2/actions.js';
import type { MonthlyFactsInput, ReportFactsV2, SnapshotHoldingInput } from '../../src/types/reportV2';
import type { MacroScope, Narrative, RawEvidence, ResearchRecord, ResearchSettings, SourceAttempt } from '../../src/types/reportV2Phase4';
import type { RiskInput, RiskRule } from '../../src/types/reportV2Phase3';
import { cash, confirmAll, MONTH_END, MONTH_START, monthInput, snapshot, stock } from './scenarios.ts';

const RETRIEVED = '2026-12-21T09:00:00+08:00';
const us = (ticker: string, name: string, quantity: number, price: number, options: Partial<SnapshotHoldingInput> = {}) => stock(quantity, price, { assetId: ticker, ticker, name, accountSource: 'IB', currency: 'USD', ...options });
export const macro = (scope: MacroScope, title: string, publishedAt: string | null, value: string | null, options: Partial<RawEvidence> = {}): RawEvidence => ({
  scope, title, period: '2026-10', publishedAt, publicationBasis: 'stated_time', value, previous: null, unit: value === null ? null : '%', sourceName: '模擬統計機構', sourceUrl: `https://example.com/${scope}`, retrievedAt: RETRIEVED, ...options,
});
export const demoRaw = (): RawEvidence[] => [
  macro('rates_growth', '示範十年期國債收益率', '2026-11-26T05:15:00+08:00', '4.10', { period: '2026-11-25', previous: '4.32' }),
  macro('rates_growth', '示範十月消費物價按年升幅', '2026-11-12T21:30:00+08:00', '2.6', { previous: '2.9' }),
  macro('fx_flows', '示範美元兌港元匯率', '2026-11-24T05:15:00+08:00', '7.79', { period: '2026-11-20', previous: '7.80', unit: '港元' }),
  macro('ai', '示範大型雲端公司提高資本開支指引', '2026-11-05', null, { period: null, publicationBasis: 'stated_date', sourceName: '模擬公司新聞室' }),
  macro('crypto', '示範監管機構公佈託管新規', '2026-11-18T22:00:00+08:00', null, { period: null, sourceName: '模擬監管機構' }),
  // 十二月才公佈的十一月統計，以及十二月的消息。
  macro('rates_growth', '示範十一月消費物價按年升幅', '2026-12-10T21:30:00+08:00', '3.4', { period: '2026-11', previous: '2.6' }),
  macro('ai', '示範晶片公司下調展望', '2026-12-15T05:00:00+08:00', null, { period: null }),
  // 只有日期，未能證明在香港時間十二月一日零時之前已公佈。
  macro('crypto', '示範月底才公佈的協議數據', '2026-11-30', '12', { publicationBasis: 'stated_date' }),
];
export const okAttempts: SourceAttempt[] = [{ source: '模擬主來源', role: 'primary', scopes: ['rates_growth', 'fx_flows', 'ai', 'crypto'], attempt: 1, outcome: 'ok', at: RETRIEVED, usable: 5 }];
export const failedAttempts: SourceAttempt[] = [
  { source: '模擬主來源', role: 'primary', scopes: ['rates_growth', 'fx_flows', 'ai', 'crypto'], attempt: 1, outcome: 'quota', at: RETRIEVED, usable: 0 },
  { source: '模擬備援', role: 'backup', scopes: ['rates_growth', 'fx_flows', 'ai', 'crypto'], attempt: 1, outcome: 'temporary', at: RETRIEVED, usable: 0 },
  { source: '模擬備援', role: 'backup', scopes: ['rates_growth', 'fx_flows', 'ai', 'crypto'], attempt: 2, outcome: 'temporary', at: RETRIEVED, usable: 0 },
];

const equity = (growth: string, multiple: string, dilution = '0') => ({ growth, multiple, dilution, networkValue: null, supply: null });
export const researchRecord = (ticker: string, options: Partial<ResearchRecord> = {}): ResearchRecord => ({
  id: `research-${ticker}`, ticker, assetType: 'stock', currency: 'USD', view: 'opportunity', report: { period: '2026年第三季', publishedAt: '2026-11-05', source: '模擬公司季報', url: 'https://example.com/report' },
  metrics: [{ name: '收入', value: '1200', previous: '1000', unit: '百萬美元' }], basis: 'earnings', basisReason: null, baseAmount: '2400', dilutedShares: '200', years: 3,
  scenarios: { bear: equity('-0.1', '10'), base: equity('0.1', '18'), bull: equity('0.2', '24') }, catalysts: ['示範：新產品量產'], counterEvidence: ['示範：主要客戶減少訂單'], recordedAt: '2026-11-20T10:00:00+08:00', ...options,
});
export const demoResearch = (): ResearchSettings => ({
  version: 1, updates: [], actions: [],
  records: [
    researchRecord('DEMO-AI'),
    researchRecord('DEMO-LOSS', { view: 'weakening', basis: 'revenue', basisReason: '示範：仍未有盈利，改以收入倍數估算', metrics: [{ name: '毛利率', value: '31', previous: '38', unit: '%' }], scenarios: { bear: equity('-0.1', '1', '0.05'), base: equity('0', '3', '0.05'), bull: equity('0.15', '4', '0.02') } }),
    researchRecord('ETH', { assetType: 'crypto', report: { period: '2026-11-25 鏈上數據', publishedAt: '2026-11-26', source: '模擬協議統計', url: 'https://example.com/chain' }, recordedAt: '2026-11-28T10:00:00+08:00', basis: 'network_value', basisReason: '示範：以網絡使用量估算', baseAmount: null, dilutedShares: null,
      metrics: [{ name: '流通供應', value: '120', previous: '119.8', unit: '百萬枚' }, { name: '質押需求', value: '34', previous: '33', unit: '百萬枚' }, { name: '每日交易', value: '1.5', previous: '1.3', unit: '百萬宗' }],
      scenarios: Object.fromEntries([['bear', '120000000000', '122000000'], ['base', '480000000000', '121000000'], ['bull', '900000000000', '120000000']].map(([name, networkValue, supply]) => [name, { growth: null, multiple: null, dilution: null, networkValue, supply }])) as ResearchRecord['scenarios'] }),
    // 期末沒有持有，以及截止後才公佈的財報，均不應列入。
    researchRecord('DEMO-GONE'), researchRecord('DEMO-IDLE', { report: { period: '2026年第四季', publishedAt: '2026-12-15', source: '模擬公司季報', url: null } }),
  ],
});

const rule = (version: number, threshold: string, effectiveFrom: string, reason: string): RiskRule => ({
  ruleId: 'demo-ai-limit', version, metric: { kind: 'theme', themes: ['ai'] }, denominator: 'net_assets', comparator: '>', threshold, release: '示範：回落至三成五以下', reason, effectiveFrom, recordedAt: '2026-09-30T09:00:00+08:00', confirmed: true,
} as RiskRule);
export const originalRule = rule(1, '0.4', '2026-10-01', '示範理由：限制單一主題');
export const approvedRule = rule(2, '0.3', '2026-11-15', '示範理由：經檢討後調低');
const book = (price: number) => [us('DEMO-AI', '示範智能晶片', 40, price), us('DEMO-LOSS', '示範新創企業', 50, 40), us('DEMO-IDLE', '示範工業股', 20, 50), us('ETH', '以太幣', 2, 3_000, { assetType: 'crypto', accountSource: 'Crypto' }), cash(60_000)];
const risk = (rules: RiskRule[]): RiskInput => ({
  ...EMPTY_RISK_SETTINGS, version: 1, aiLayers: [{ ticker: 'DEMO-AI', assetType: 'stock', currency: 'USD', layer: 'semiconductor', by: 'default' }], rules,
  profiles: ['DEMO-LOSS', 'DEMO-IDLE'].map((ticker) => ({ ticker, assetType: 'stock', currency: 'USD', themes: { ai: false } })),
}) as RiskInput;
/** 人工智能主題佔淨資產約三成七：高於三成，但低於已核准的四成門檻。 */
export const trackedInput = (rules: RiskRule[] = [originalRule]): MonthlyFactsInput => confirmAll(monthInput({
  opening: snapshot(MONTH_START, book(190)), closing: snapshot(MONTH_END, book(235)), risk: risk(rules),
}));
const octoberInput = (): MonthlyFactsInput => monthInput({
  monthKey: '2026-10', generatedAt: '2026-11-01T08:10:00+08:00', opening: snapshot('2026-10-01T00:00:00+08:00', book(180)), closing: snapshot(MONTH_START, book(190)), risk: risk([originalRule]),
});

/** 上月月報：一條四成門檻、一項文字建議及尚未核對流水的資料限制。 */
export function previousReport(): PreviousReport {
  const base = attachPhase4(buildMonthlyFactsV2(octoberInput()), { raw: [], attempts: failedAttempts, settings: { version: 0, records: [], updates: [], actions: [] }, previous: null });
  const line = (text: string) => ({ text, factIds: [], evidenceIds: [] });
  const content: Narrative = { summary: [line('示範：上月資料未核實')], changes: [line('示範')], health: [line('示範')], observations: [], actions: [line('可以考慮：覆核示範新創企業的現金流假設')] };
  return { monthKey: '2026-10', id: 'monthly-2026-10-r0001', facts: { ...base, revision: 1, narrative: { status: 'validated', attempts: 1, problems: [], content } } };
}

export const phase4Facts = (options: { raw?: RawEvidence[]; attempts?: SourceAttempt[]; settings?: ResearchSettings; previous?: PreviousReport | null; rules?: RiskRule[] } = {}): ReportFactsV2 => attachPhase4(buildMonthlyFactsV2(trackedInput(options.rules)), {
  raw: options.raw ?? demoRaw(), attempts: options.attempts ?? okAttempts, settings: options.settings ?? demoResearch(), previous: options.previous === undefined ? previousReport() : options.previous,
});

/** 通過核對的示範正文：全部數字由系統填入。 */
export function demoNarrative(facts: ReportFactsV2): Narrative {
  const rate = facts.evidence?.items.find((entry) => entry.scope === 'rates_growth' && entry.title.includes('十年期'))?.id;
  const line = (text: string, factIds: string[] = [], evidenceIds: string[] = []) => ({ text, factIds, evidenceIds });
  return {
    summary: [line('本月投資損益為 {{fact:performance.investmentResult}}，集中風險仍須留意。', ['performance.investmentResult'])],
    changes: [line(`期末淨資產為 {{fact:balances.closingNet}}，${facts.flows.status === 'verified' ? '已核實' : '尚未核實'}的外部淨入金為 {{fact:flows.calendarFlow}}。`, ['balances.closingNet', 'flows.calendarFlow'])],
    health: [line(`人工智能主題的警戒線為{{fact:riskRules.rule-demo-ai-limit}}${facts.risk?.rules.some((entry) => entry.previous) ? '' : '，沿用已核准的門檻'}。`, ['riskRules.rule-demo-ai-limit'])],
    observations: [
      ...(rate ? [line(`十年期國債收益率為 {{fact:macro.${rate}}}，屬成長股估值的背景。假設盈利不變，收益率回升會推翻這項判斷。`, [`macro.${rate}`], [rate])] : [line('宏觀資料未取得，不作市場歸因。', ['macro.range'])]),
      line('示範智能晶片的基準情境只屬使用者假設，主要客戶減少訂單會推翻判斷。', ['research.DEMO-AI-base']),
    ],
    actions: [line('必須跟進：覆核示範新創企業的現金流假設，狀態為{{fact:tracking.suggestion:2026-10:1}}。', ['tracking.suggestion:2026-10:1']), line('暫時不建議：未有新證據前維持觀察。')],
  };
}

export interface Phase4Demo { label: string; id: string; revision: number; input: MonthlyFactsInput; facts: ReportFactsV2 }
const validated = (facts: ReportFactsV2): ReportFactsV2 => {
  const checked = validateNarrative(JSON.stringify(demoNarrative(facts)), facts);
  if ('problems' in checked) throw new Error(`示範正文未能通過核對：${checked.problems.join('、')}`);
  return { ...facts, narrative: { status: 'validated', attempts: 1, problems: [], content: checked.narrative } };
};
/** 模型把已核准的四成門檻改寫為三成，並自行填寫金額及虛構證據。 */
export const tamperedAnswer = (facts: ReportFactsV2) => {
  const draft = demoNarrative(facts);
  return JSON.stringify({ ...draft, health: [{ text: '人工智能主題的警戒線改為三成。', factIds: ['riskRules.rule-demo-ai-limit'], evidenceIds: [] }], observations: [{ text: '示範公司獲利 HKD 88,888。', factIds: [], evidenceIds: ['E-0000000000'] }] });
};
/** 同一版本的門檻由四成改為三成，沒有另立版本。 */
export const conflictRules = [{ ...originalRule, threshold: '0.3' }];
export function conflictDemo(): Phase4Demo {
  const rules = conflictRules;
  return { label: '門檻衝突', id: 'case-conflict', revision: 6, input: trackedInput(rules), facts: validated(phase4Facts({ rules })) };
}
/** 同樣補錄入金，另把已核准的四成門檻改為四成五；兩者均未觸發，差異仍須列出新舊門檻及版本。 */
export const raisedRule = { ...approvedRule, threshold: '0.45', reason: '示範理由：經檢討後調高' };
export function regenerationDemo(): Phase4Demo {
  const late = phase4Demos().at(-1)!.input;
  const input: MonthlyFactsInput = { ...late, risk: risk([originalRule, raisedRule]) };
  return { label: '補錄及更改門檻後', id: 'case-regenerate', revision: 2, input, facts: validated(attachPhase4(buildMonthlyFactsV2(input), { raw: demoRaw(), attempts: okAttempts, settings: demoResearch(), previous: previousReport() })) };
}
/** 缺價仍屬持有；只有部分持倉有價時，須註明排名範圍。 */
export function missingPriceDemos(): Phase4Demo[] {
  const build = (label: string, id: string, revision: number, closing: ReturnType<typeof book>): Phase4Demo => {
    const input = monthInput({ opening: snapshot(MONTH_START, book(190)), closing: snapshot(MONTH_END, closing), risk: risk([originalRule]) });
    return { label, id, revision, input, facts: attachPhase4(buildMonthlyFactsV2(input), { raw: demoRaw(), attempts: okAttempts, settings: demoResearch(), previous: null }) };
  };
  const rows = book(235);
  const without = (keep: (index: number) => boolean) => rows.map((entry, index) => (entry.assetType === 'cash' || keep(index) ? entry : { ...entry, price: null, marketValueHKD: null }));
  return [build('部分持倉缺價', 'case-price-partial', 7, without((index) => index !== 0)), build('全部持倉缺價', 'case-price-none', 8, without(() => false))];
}
/** 驗收19、20、21、23、24的畫面個案；各版本均以正式流程的函數計算。 */
export function phase4Demos(): Phase4Demo[] {
  const input = trackedInput();
  const complete = validated(phase4Facts());
  const failed = validated(phase4Facts({ raw: [], attempts: failedAttempts }));
  const plain = phase4Facts();
  const checked = validateNarrative(tamperedAnswer(plain), plain);
  const rejected: ReportFactsV2 = { ...plain, narrative: { status: 'rejected', attempts: 2, problems: 'problems' in checked ? checked.problems : [], content: null } };
  // 遲到入金：第一版已保存，補錄後另建第二版。
  const lateInput: MonthlyFactsInput = confirmAll({ ...input, confirmations: [], cashFlows: [...input.cashFlows, { id: 'demo-late', source: '資金流水帳', eventId: 'demo-late', accountSource: 'Futu', type: 'deposit', amount: 3_000, currency: 'HKD', date: '2026-11-25' }] });
  const late = validated(attachPhase4(buildMonthlyFactsV2(lateInput), { raw: demoRaw(), attempts: okAttempts, settings: demoResearch(), previous: previousReport() }));
  const approved = phase4Facts({ rules: [originalRule, approvedRule] });
  const handled = { ...demoResearch(), updates: [{ id: 'demo-update', actionId: 'suggestion:2026-10:1', monthKey: '2026-11', status: 'handled' as const, outcome: '示範：已完成覆核', evidence: '示範紀錄', recordedAt: '2026-11-28T10:00:00+08:00' }] };
  return [
    { label: '驗收19 宏觀證據、研究及追蹤', id: 'case-19', revision: 1, input, facts: complete },
    { label: '驗收20 宏觀來源全部失敗', id: 'case-20', revision: 2, input, facts: failed },
    { label: '驗收21、23 模型輸出不獲採用', id: 'case-21', revision: 3, input, facts: rejected },
    { label: '已批准的門檻變更及已處理項目', id: 'case-21-approved', revision: 4, input: trackedInput([originalRule, approvedRule]), facts: validated(attachPhase4(approved, { raw: demoRaw(), attempts: okAttempts, settings: handled, previous: previousReport() })) },
    { label: '驗收24 補錄後的新版本', id: 'case-24', revision: 5, input: lateInput, facts: { ...late, changes: buildChanges('case-19', { ...complete, revision: 1 }, late) } },
  ];
}
