import type { DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2 } from '../../types/reportV2';
import type { NarrativeField, TrackedAction } from '../../types/reportV2Phase4';
import { absolute, decimal, divide, parseDecimal, toNumber, toText, ZERO } from './decimal.js';
import { largestUnderlying } from './exposure.js';
import { buildHome, HOME_FOLLOW_UPS, NO_THRESHOLD_NOTE, type FollowUp, type ReportHome } from './home.js';
import { bodyFollowsCurrency, NARRATIVE_FIELDS } from './narrative.js';
import { buildAssetSections, buildLimitations, buildReportSections, buildTrackingSections, formatHongKongTime, formatRatio, toolsFor, type ReportV2Line, type ReportV2Section } from './present.js';
import { themeLabels } from './presentPhase3.js';
import { scopeLabels } from './presentPhase4.js';

/** 十二個閱讀區塊：畫面與複製文字使用同一份編排，每項內容只出現一次。 */
export interface ReportChart {
  /** share：佔淨資產比例；signed：正負金額，以零為界。 */
  kind: 'share' | 'signed';
  title: string;
  rows: Array<{ key: string; label: string; value: string; amount: number }>;
}
export interface ReportTrend { key: string; label: string; current: string; previous: string; direction: string }
export interface ReportBlock {
  number: string;
  title: string;
  /** 首三區預設展開，其餘先顯示關鍵一句。 */
  open: boolean;
  /** 資料狀態、月份、幣別及截止日，只列於首三區。 */
  meta: string;
  keyLine: string;
  /** 反證或反面情況，只用於第 07 至 09 區。 */
  counter: string;
  chart: ReportChart | null;
  trends: ReportTrend[];
  sections: ReportV2Section[];
  /** 正文原文，包括段落標題；已與系統表格相同的行會略去。 */
  body: string;
  bodyNotes: string[];
}
export interface ReportLayout { home: ReportHome; blocks: ReportBlock[]; limitations: string[] }

export const FIXED_HKD_NOTE = '正文金額為生成當時的港元數值，沒有換算；以上表格按所選幣別換算。';
const DEDUPED_NOTE = '已核對的數字見本區各表，正文不再重複。';

const BLOCKS: Array<{ number: string; title: string; field?: NarrativeField; sections: string[] }> = [
  { number: '01', title: '決策摘要', field: 'summary', sections: [] },
  { number: '02', title: '資產及回報', field: 'changes', sections: ['period', 'balances', 'flows', 'performance', 'scenario'] },
  { number: '03', title: '基準比較', sections: ['benchmarks'] },
  { number: '04', title: '宏觀與資金', sections: ['macro', 'supplements'] },
  { number: '05', title: '回報來源', sections: ['attribution', 'contributors', 'attributionAssets'] },
  { number: '06', title: '真實風險', field: 'health', sections: ['riskRules', 'riskThemes', 'riskUnderlyings', 'riskDirect', 'defence', 'collateral', 'riskSensitivity', 'riskFunds', 'riskLoans', 'riskAave', 'riskPolicies'] },
  { number: '07', title: '壓力測試', sections: ['stress', 'stressItems'] },
  { number: '08', title: '操作檢討', sections: ['decisionQuality', 'decisionItem', 'operations', 'tradeReviews', 'switchReviews', 'reviewCoverage'] },
  { number: '09', title: '投資機會', field: 'observations', sections: ['research', 'company', 'researchNotes', 'researchExcluded'] },
  { number: '10', title: '上月追蹤', sections: ['tracking', 'trackingNotes'] },
  { number: '11', title: '下月行動', field: 'actions', sections: [] },
  { number: '12', title: '持倉及品質附錄', sections: ['changes'] },
];
export const APPENDIX = '12';

const lineText = (line: ReportV2Line) => `${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}`;
const copyLine = (line: ReportV2Line) => `${lineText(line)}${line.href ? ` ${line.href}` : ''}`;
const blockOf = (key: string) => BLOCKS.find((block) => block.sections.includes(key.startsWith('decisionItem-') ? 'decisionItem' : key.startsWith('stressItems-') ? 'stressItems' : key))?.number ?? APPENDIX;

/** 按五個固定標題拆開正文；標題以外的文字不會遺失，未能歸類者留在第 01 區。 */
export function splitBody(body: string): { parts: Record<NarrativeField, string>; notices: string[] } {
  const parts = Object.fromEntries(NARRATIVE_FIELDS.map(({ field }) => [field, [] as string[]])) as Record<NarrativeField, string[]>;
  const notices: string[] = [];
  let current: NarrativeField = 'summary';
  for (const line of body.split('\n')) {
    if (line.startsWith('（系統提示：')) { notices.push(line); continue; }
    current = NARRATIVE_FIELDS.find(({ title }) => line.trimStart().startsWith(`【${title}】`))?.field ?? current;
    parts[current].push(line);
  }
  return { parts: Object.fromEntries(Object.entries(parts).map(([field, lines]) => [field, lines.join('\n').trim()])) as Record<NarrativeField, string>, notices };
}

/** 除去與系統表格逐字相同的行；只比對整行，改寫過的句子一律保留。 */
function withoutRepeats(text: string, known: Set<string>): { text: string; removed: number } {
  const lines = text.split('\n');
  const kept = lines.filter((line) => !known.has(line.replace(/^[-•]\s*/, '').trim()) || !/^[-•]/.test(line));
  const empty = kept.every((line) => !line.trim() || /^【[^】]+】$/.test(line.trim()));
  return { text: empty && kept.length < lines.length ? '' : kept.join('\n').trim(), removed: lines.length - kept.length };
}

const urgency: Record<TrackedAction['status'], number> = { triggered: 0, insufficient: 1, pending: 2, handled: 4, expired: 5 };
/** 已觸發及未解決者先列；警戒線「待觸發」即未觸發，排在未解決事項之後。 */
export const orderActions = (items: TrackedAction[]): TrackedAction[] => [...items].sort((left, right) => rank(left) - rank(right));
const rank = (entry: TrackedAction) => (entry.kind === 'rule' && entry.status === 'pending' ? 3 : urgency[entry.status]);
function sortTracking(section: ReportV2Section, facts: ReportFactsV2): ReportV2Section {
  const order = new Map(orderActions(facts.actions?.items ?? []).map((entry, index) => [entry.id, index]));
  return { ...section, lines: [...section.lines].sort((left, right) => (order.get(left.key) ?? -1) - (order.get(right.key) ?? -1)) };
}

const isPositive = (value: string | null | undefined) => (parseDecimal(value) ?? ZERO) > ZERO;

function buildKeyLines(facts: ReportFactsV2, currency: DisplayCurrency, home: ReportHome, limitations: string[]): Record<string, { keyLine: string; counter?: string; chart?: ReportChart; trends?: ReportTrend[] }> {
  const { money } = toolsFor(facts, currency);
  const { attribution, benchmarks, decisions, evidence, research, actions, stress, changes } = facts;
  const risk = facts.risk?.status === 'available' ? facts.risk : null;
  const riskText = (key: string) => { const entry = home.risks.find((item) => item.key === key); return entry ? `${entry.label}：${entry.value}〔${entry.tag.text}〕` : ''; };

  const compared = [...(benchmarks?.market ?? []), ...(benchmarks ? [benchmarks.policy, benchmarks.hold] : [])];
  const usable = compared.filter((entry) => entry.difference !== null).length;

  const macro = (evidence?.items ?? []).filter((entry) => entry.scope !== 'company');
  const missing = (evidence?.scopes ?? []).filter((entry) => entry.status === 'missing').map((entry) => scopeLabels[entry.scope]);
  const trends = macro.filter((entry) => entry.value !== null && entry.previous !== null).map((entry): ReportTrend => {
    const [now, before] = [parseDecimal(entry.value), parseDecimal(entry.previous)];
    const unit = entry.unit === '%' ? '%' : entry.unit ? ` ${entry.unit}` : '';
    return { key: entry.id, label: entry.title, current: `${entry.value}${unit}`, previous: `${entry.previous}${unit}`, direction: now === null || before === null ? '未能比較' : now > before ? '▲ 高於前值' : now < before ? '▼ 低於前值' : '＝ 與前值相同' };
  });

  const reconciled = attribution && attribution.status !== 'not_reconciled' ? attribution : null;
  const results = (keys: string[]) => keys.flatMap((key) => { const asset = reconciled?.assets.find((entry) => entry.key === key); return asset?.resultHKD ? [{ key, label: asset.name, value: money(asset.resultHKD, true), amount: toNumber(decimal(asset.resultHKD)) }] : []; });
  const [gains, drags] = [results(reconciled?.topContributors ?? []), results(reconciled?.topDetractors ?? [])];

  const net = parseDecimal(facts.balances.closing?.netAssetsHKD) ?? ZERO;
  const share = (value: string) => divide(decimal(value), net);
  const top = risk ? largestUnderlying(risk.underlyings) : null;
  const exposures = risk && net > ZERO ? [
    ...(top ? [{ key: 'holding', label: `${top.name}（單一資產）`, value: formatRatio(toText(share(top.valueHKD)), {}), amount: toNumber(share(top.valueHKD)) }] : []),
    ...risk.themes.filter((entry) => isPositive(entry.valueHKD)).map((entry) => ({ key: entry.theme, label: `${themeLabels[entry.theme]}（主題）`, value: formatRatio(toText(share(entry.valueHKD)), {}), amount: toNumber(share(entry.valueHKD)) })).sort((left, right) => right.amount - left.amount),
  ] : [];

  const worst = (stress?.scenarios ?? []).filter((entry) => entry.status === 'available' && isPositive(entry.lossHKD)).sort((left, right) => toNumber(decimal(right.lossHKD!)) - toNumber(decimal(left.lossHKD!)))[0];
  const best = (stress?.scenarios ?? []).filter((entry) => entry.status === 'available' && !isPositive(entry.lossHKD)).length;

  // 影響最大的一宗：取各成交最近一個已到期的結果，再按絕對值比較。
  const outcomes = (decisions?.trades ?? []).flatMap((trade) => { const last = trade.results.filter((entry) => entry.status === 'available' && entry.effectHKD !== null).at(-1); return last ? [{ trade, last }] : []; });
  const largest = outcomes.sort((left, right) => toNumber(absolute(decimal(right.last.effectHKD!))) - toNumber(absolute(decimal(left.last.effectHKD!))))[0];

  const listed = research ? [...research.opportunities, ...research.weakening] : [];
  const base = (entry: (typeof listed)[number]) => entry.scenarios.find((scenario) => scenario.name === 'base')?.impactHKD ?? null;
  const size = (value: string | null) => (value === null ? -1 : toNumber(absolute(decimal(value))));
  const leading = [...listed].sort((left, right) => size(base(right)) - size(base(left)))[0];

  const items = actions?.items ?? [];
  const count = (matches: (entry: TrackedAction) => boolean) => items.filter(matches).length;
  const triggered = count((entry) => entry.status === 'triggered');
  const open = count((entry) => entry.status === 'insufficient' || (entry.status === 'pending' && entry.kind !== 'rule'));

  const assets = facts.holdings.filter((entry) => !(entry.valueHKD ?? '').startsWith('-')).length;
  return {
    '03': { keyLine: !benchmarks ? '這份月報沒有保存比較基準。' : usable ? `${compared.length} 項基準之中，${usable} 項可計算差距；其餘只分別列示回報或原因。` : '沒有可計算差距的基準，只分別列示兩邊回報或原因。' },
    '04': { keyLine: !evidence ? '這份月報沒有保存宏觀證據，不作市場歸因。' : `取得 ${macro.length} 項截止前已公佈的證據。${missing.length ? `欠缺${missing.join('、')}，不作相關市場歸因。` : '四個範圍均有資料。'}`, trends },
    '05': reconciled ? { keyLine: `${gains[0] ? `最大貢獻：${gains[0].label} ${gains[0].value}` : '沒有正貢獻資產'}；${drags[0] ? `最大拖累：${drags[0].label} ${drags[0].value}` : '沒有負貢獻資產'}；未分配 ${money(reconciled.unallocatedHKD, true)}。`,
      chart: gains.length + drags.length ? { kind: 'signed', title: '主要貢獻及拖累', rows: [...gains, ...drags.filter((entry) => !gains.some((gain) => gain.key === entry.key)).reverse()] } : undefined }
      : { keyLine: attribution ? '投資損益未能核實，不列出個別資產的貢獻。' : '這份月報沒有保存損益歸因。' },
    '06': risk ? { keyLine: `${[riskText('holding'), riskText('theme'), riskText('rules')].filter(Boolean).join('；')}。${NO_THRESHOLD_NOTE}`, chart: exposures.length ? { kind: 'share', title: '佔淨資產比例（各主題可重疊，不可相加）', rows: exposures } : undefined }
      : { keyLine: facts.risk ? '期末估值未能使用，不作風險評估。' : '這份月報沒有保存風險資料。' },
    '07': !risk || !stress ? { keyLine: '沒有可用的壓力測試。' } : worst ? { keyLine: `最大影響：${worst.name}，損失 ${money(worst.lossHKD)}${worst.lossShareOfNet === null ? '' : `，佔淨資產 ${formatRatio(worst.lossShareOfNet, {})}`}。`,
      counter: `跌幅屬假設，並非預測；沒有指定跌幅的持倉一律當作不變。${worst.uncovered.length ? `有 ${worst.uncovered.length} 項相關持倉未涵蓋，實際影響可能更大。` : ''}${best ? `有 ${best} 個情境沒有損失。` : ''}` } : { keyLine: '所列情境沒有損失。', counter: '只反映已設定的假設跌幅，並非預測。' },
    '08': !decisions ? { keyLine: '這份月報沒有保存操作檢討。' } : largest ? { keyLine: `影響最大：${largest.trade.date} ${largest.trade.side === 'buy' ? '買入' : '賣出'} ${largest.trade.name}，${largest.last.days} 日後${largest.trade.side === 'buy' ? '損益' : '相對繼續持有'} ${money(largest.last.effectHKD, true)}。`,
      counter: largest.trade.counterEvidence.join('') || '沒有列出反證；單一期限的結果不足以評定決策優劣。' } : { keyLine: decisions.trades.length ? `${decisions.trades.length} 宗成交均未有到期結果。` : '沒有可追蹤的成交。', counter: '未有到期結果，不評定決策優劣。' },
    '09': !research ? { keyLine: '這份月報沒有保存機會研究。' } : listed.length ? { keyLine: `合資格機會 ${research.opportunities.length} 項，轉弱 ${research.weakening.length} 項。影響最大：${leading.name}${base(leading) === null ? '' : `，基準情境 ${money(base(leading), true)}`}（使用者假設）。`, counter: leading.record.counterEvidence.join('；') }
      : { keyLine: '沒有合資格項目。', counter: '證據不足時不勉強列出。' },
    '10': !actions ? { keyLine: '這份月報沒有保存跟進紀錄。' } : { keyLine: `已觸發 ${triggered} 項，未解決 ${open} 項，已處理或失效 ${count((entry) => entry.status === 'handled' || entry.status === 'expired')} 項。${actions.history === 'available' ? '' : '上月紀錄未能承接。'}` },
    '11': { keyLine: home.followUps.length ? `共 ${home.followUps.length} 項跟進，首項：〔${home.followUps[0].tag.text}〕${home.followUps[0].text}。` : '沒有待跟進事項。' },
    '12': { keyLine: `資產 ${assets} 項，負債 ${facts.holdings.length - assets} 項，資料限制 ${limitations.length} 項${changes ? `，與第 ${changes.previousRevision} 版有 ${changes.lines.length + changes.omitted} 項差異` : ''}。` },
  };
}

/** body 為 reportBody 按所選幣別寫成的正文。 */
export function buildReportLayout(facts: ReportFactsV2, body: string, currency: DisplayCurrency): ReportLayout {
  const all = (shown: DisplayCurrency) => [...buildReportSections(facts, shown), ...buildAssetSections(facts, shown), ...buildTrackingSections(facts, shown)];
  const sections = all(currency);
  const limitations = buildLimitations(facts);
  const home = buildHome(facts, currency);
  const keyLines = buildKeyLines(facts, currency, home, limitations);
  const quality = facts.decisions?.quality;
  if (quality?.ready && quality.rows.length) {
    const lead = keyLines['08'];
    lead.keyLine = `本月檢討 ${quality.rows.length} 筆，完整評分 ${quality.rows.filter(r => r.total !== null).length} 筆。` + lead.keyLine;
    lead.counter = lead.counter?.replace('未有到期結果，不評定決策優劣。', '事後表現仍在追蹤，事前決策另列評估。');
  }
  const { parts, notices } = splitBody(body);
  // 未能按幣別填寫的正文均以港元寫成，因此與港元版表格比對。
  const direct = facts.risk?.status === 'available' ? facts.allocation.map((slice) => `${typeLabels[slice.assetType] ?? slice.assetType}：佔正值資產 ${formatRatio(slice.share, {})}`) : [];
  const known = new Set([...all('HKD').flatMap((section) => section.lines.map(lineText)), ...limitations.map((line) => `必須跟進：${line}`), ...direct]);
  const fixed = currency !== 'HKD' && !bodyFollowsCurrency(facts);
  const { closing } = facts.balances;
  const meta = [facts.period.label, currency, closing ? `估值截止 ${formatHongKongTime(closing.valuationAt)}` : '缺少期末估值', home.tags[2].text].join('｜');
  const blocks = BLOCKS.map(({ number, title, field, sections: keys }): ReportBlock => {
    const own = sections.filter((section) => blockOf(section.key) === number).map((section) => (section.key === 'tracking' ? sortTracking(section, facts) : section));
    const position = (key: string) => keys.findIndex((entry) => key === entry || key.startsWith(`${entry}-`));
    const narrative = field ? withoutRepeats(parts[field], known) : { text: '', removed: 0 };
    const lead = keyLines[number];
    return {
      number, title, open: Number(number) <= 3, meta: Number(number) <= 3 ? meta : '',
      keyLine: lead?.keyLine ?? '', counter: lead?.counter ?? '', chart: lead?.chart ?? null, trends: lead?.trends ?? [],
      sections: own.sort((left, right) => position(left.key) - position(right.key)),
      body: narrative.text,
      bodyNotes: [...(number === '01' ? notices : []), ...(narrative.removed && !narrative.text ? [DEDUPED_NOTE] : []), ...(fixed && /HKD|港元/.test(narrative.text) ? [FIXED_HKD_NOTE] : [])],
    };
  });
  return { home, blocks, limitations };
}
const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密貨幣', cash: '現金' };

const followUpText = (entry: FollowUp) => `- 〔${entry.tag.text}〕${entry.text}${entry.note ? `（${entry.note}）` : ''}`;

/** 複製內容：附日期、口徑、幣別及限制，次序及金額與畫面一致。 */
export function buildCopyTextV2(facts: ReportFactsV2, body: string, currency: DisplayCurrency): string {
  const rates = facts.balances.closing?.fxRates ?? {};
  const rate = currency === 'HKD' ? '' : rates[currency] ? `（期末快照匯率：1 ${currency} = ${rates[currency]} HKD）` : '（期末快照沒有保存匯率，未能換算）';
  const { home, blocks, limitations } = buildReportLayout(facts, body, currency);
  const more = home.followUps.length - HOME_FOLLOW_UPS;
  const homeLines = [
    `資料狀態：${home.tags.map((tag) => tag.text).join('｜')}`,
    ...home.tiles.map((tile) => `${tile.label}：${tile.value}（${[tile.detail, tile.note].filter(Boolean).join('；')}）`),
    `系統摘要：${home.summary}`,
    ...home.risks.map((entry) => `${entry.label}：${entry.value}〔${entry.tag.text}〕${entry.note ? `（${entry.note}）` : ''}`),
    '優先跟進：', ...(home.followUps.length ? home.followUps.slice(0, HOME_FOLLOW_UPS).map(followUpText) : ['- 沒有待跟進事項']), ...(more > 0 ? [`- 另有 ${more} 項，見第 11 區`] : []),
  ];
  return [
    `${facts.period.label}投資月報${facts.revision ? `（第 ${facts.revision} 版）` : ''}`,
    `生成時間：${facts.generatedAt}`,
    `顯示幣別：${currency}${rate}`,
    ...blocks.flatMap((block) => [
      '', `${block.number}　${block.title}`,
      ...(block.number === '01' ? homeLines : []),
      ...(block.keyLine ? [block.keyLine] : []), ...(block.counter ? [`反證：${block.counter}`] : []),
      ...(block.number === '11' ? home.followUps.map(followUpText) : []),
      ...block.sections.flatMap((section) => ['', `【${section.title}】`, ...section.lines.map(copyLine)]),
      ...(block.number === APPENDIX ? [...(limitations.length ? ['', '【資料限制】', ...limitations.map((line) => `- ${line}`)] : []), '逐項持倉、負債及報價時間只在畫面列出。'] : []),
      ...(block.body ? ['', block.body] : []), ...block.bodyNotes,
    ]),
  ].join('\n');
}
