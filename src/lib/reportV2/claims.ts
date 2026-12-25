import type { ReportFactsV2 } from '../../types/reportV2';
import type { RiskMetric, RuleResult } from '../../types/reportV2Phase3';
import type { EvidenceItem, EvidenceScope, NarrativeItem, TrackedAction } from '../../types/reportV2Phase4';
import { decimal, parseDecimal } from './decimal.js';
import { largestUnderlying } from './exposure.js';
import { macroAttributionAllowed } from './evidence.js';
import type { FactCatalog } from './narrative.js';

/**
 * 逐句解讀正文。每個分句必須完整歸入下列其中一類可核對的說法，並與所引事實的用途、證據內容及系統狀態相符；
 * 未能歸類者一律不採用。這是「只接受能夠核實者」，並非以禁用字眼逐一攔截。
 */
export interface ClaimProblem { code: string; clause: string }
type Kind = 'value' | 'result' | 'evidence' | 'judgement' | 'attention' | 'limitation' | 'disclaimer' | 'condition' | 'consequence' | 'action' | 'context';
type Verdict = Kind | { problem: string };
const fail = (problem: string): Verdict => ({ problem });

const words = (text: string) => text.split(/\s+/).filter(Boolean);
/** 分析對象：只有名詞，不含任何已發生的事件、升跌或買賣動作。 */
const TOPICS = words(`資料 數據 帳戶 各帳戶 流水 資金流水 出入金 淨入金 快照 匯率 報價 估值 持倉 組合 投資組合 資產 淨資產 負債 借貸 還款 到期日 抵押 現金 可動用現金 現金流 自由現金流 防守 防守資金 防守淨額 防守資產
  風險 永久損失 集中 重疊 集中風險 重疊風險 集中程度 曝險 佔比 比重 主題 人工智能 半導體 加密資產 加密貨幣 利率 通脹 收益率 幣別 外幣 美元 基準 政策 政策組合 目標比重 警戒線 門檻 條件 解除條件 假設 投資假設 盈利 盈利假設 盈利增長 增長 收入 毛利率 訂單
  客戶 需求 供應 競爭 資本開支 倍數 情境 壓力測試 壓力損失 反證 證據 新證據 宏觀 財報 業績 催化因素 研究 紀錄 交易紀錄 理由 來源 限制 資料限制 狀態 進度 結果 歸因 成分 基金成分 基金 股票 債券 長債 成長股 科技股 公司 企業 分類 費用 分派 利息 未分配項
  主要 個別 各項 全部 相關 有關 未涵蓋 上月 本月 下月 三至五年 長期 中期 示範 新創 項目 跟進項目 內部轉帳 投資損益 損益 回報 質押 流通供應`);
const LINKS = words('的 及 與 和 或 、 之 對 是否');
/** 只可用於假設句；不可用來陳述已發生的事。 */
const CHANGES = words('上升 回升 下跌 回落 增加 減少 改善 惡化 轉弱 轉強 放緩 加快 不變 維持 維持不變 收窄 擴大 延遲 流失 加息 減息 聯儲局 市況 市場 大市 經濟 持續 明顯 高於 低於 觸及 觸發 達到 未能 出現 未達 預期 落空');
/** 「不可稱」「不作」等否定句的內容。 */
const DENIED = words('市場 大市 盈虧 盈利 虧損 投資回報 正式回報 回報率 跑贏 跑輸 表現 升跌 原因 成因 預測 目標價 判斷 評語 推論 貢獻 拖累 清算價 健康因子 自然月 觸發 已觸發 換倉 動機 單一決策 投資 經濟風險');
const ACTIONS = '覆核|檢討|確認|補錄|補回|修復|更新|監察|跟進|留意|研究|比較|核對|登記|查閱|重試|記錄|設定|評估|整理|釐清|註明|檢視';
const TRADES = '加倉|減倉|買入|賣出|增持|減持|換倉';

/** 整段文字能否完全由指定詞語組成；有任何一字不在其中即不成立。 */
function covers(text: string, vocabulary: ReadonlySet<string>): boolean {
  if (!text) return false;
  const longest = Math.max(...[...vocabulary].map((word) => word.length));
  const reach = new Array<boolean>(text.length + 1).fill(false);
  reach[0] = true;
  for (let start = 0; start < text.length; start += 1) {
    if (!reach[start]) continue;
    for (let size = 1; size <= longest && start + size <= text.length; size += 1) if (vocabulary.has(text.slice(start, start + size))) reach[start + size] = true;
  }
  return reach[text.length];
}

const plain = (text: string) => text.replace(/[\s的]/g, '');
const withoutBrackets = (text: string) => text.replace(/（[^（）]*）/g, '');

/** 同一數字只可按其用途稱呼：名稱取自系統標籤，另加少數指明的別稱。 */
const ALIASES: Record<string, string[]> = {
  'performance.investmentResult': ['投資損益', '損益', '投資盈虧', '盈虧'], 'performance.moneyWeighted': ['資金加權回報'], 'performance.estimatedMonth': ['自然月估算回報'],
  'balances.closingNet': ['期末淨資產', '淨資產'], 'balances.openingNet': ['期初淨資產'], 'balances.assetChange': ['淨資產變化', '資產變化'], 'balances.positiveAssets': ['期末正值資產', '正值資產'], 'balances.liabilities': ['期末負債', '總負債'],
  'flows.calendarFlow': ['外部淨入金', '本月外部淨入金', '淨入金'], 'flows.flowStatus': ['流水核對狀態', '流水狀態'], 'flows.flowDifference': ['流水差異'],
  'attribution.attributionStatus': ['歸因核對狀態', '歸因狀態'], 'attribution.attribution-unallocated': ['未分配項', '未分配損益'],
  'defence.defence-cash': ['可動用現金'], 'defence.defence-net': ['防守淨額'], 'collateral.collateral-status': ['抵押狀態'],
};
export function buildFactNames(catalog: FactCatalog): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  const owners = new Map<string, Set<string>>();
  const claim = (id: string, name: string) => { const key = plain(name); if (key) { names.set(id, (names.get(id) ?? new Set()).add(key)); owners.set(key, (owners.get(key) ?? new Set()).add(id)); } };
  for (const { id, label } of catalog.byId.values()) {
    if (id.endsWith('.note')) continue;
    // 警戒線的事實是觸發狀態，不是曝險金額或比率，因此必須稱為「警戒線」或「狀態」。
    if (id.startsWith('riskRules.')) {
      const base = label.replace(/(?:聯合)?曝險$/, '');
      for (const subject of [label, base, `${base}主題`]) for (const suffix of ['警戒線', '警戒線狀態']) claim(id, `${subject}${suffix}`);
      continue;
    }
    claim(id, label); claim(id, withoutBrackets(label));
    if (id.startsWith('riskThemes.theme-')) for (const suffix of ['曝險', '主題曝險']) claim(id, `${label}${suffix}`);
    if (/佔(?:正值資產|淨資產)$/.test(label)) for (const suffix of ['比例', '比重', '比率']) claim(id, `${label}${suffix}`);
    if (id.startsWith('topHoldings.')) claim(id, label.replace(/佔淨資產$/, '佔比'));
    if (/^(?:macro|company)\.E-/.test(id)) claim(id, withoutBrackets(label).replace(/^(?:示範|美國)/, ''));
  }
  // 同一名稱如屬多於一項事實，便不能證明所指為何，不接受單獨使用。
  for (const [name, ids] of owners) if (ids.size > 1) for (const id of ids) names.get(id)!.delete(name);
  for (const [id, aliases] of Object.entries(ALIASES)) if (catalog.byId.has(id)) names.set(id, new Set([...(names.get(id) ?? []), ...aliases.map(plain)]));
  for (const { id } of catalog.byId.values()) if (id.endsWith('.note')) names.set(id, new Set([...(names.get(id.slice(0, -5)) ?? [])].map((name) => `${name}備註`)));
  return names;
}

/** 主題須對應具體指標，不可只憑同屬一個範圍；影響對象亦按主題限定。 */
interface Topic { scope: EvidenceScope; series: RegExp; targets: string[] }
const EQUITIES = ['成長股', '科技股', '股票'];
const BONDS = ['長債', '債券'];
const FOREIGN = ['非港元資產', '外幣資產', '外幣持倉'];
const AI = ['人工智能持倉', '人工智能主題', '半導體持倉', '半導體主題'];
const CRYPTO = ['加密資產', '加密資產持倉', '加密持倉', '加密貨幣'];
const topic = (scope: EvidenceScope, series: RegExp, targets: string[]): Topic => ({ scope, series, targets });
const TOPIC_RULES: Array<[string[], Topic]> = [
  [['利率', '利率環境'], topic('rates_growth', /利率|收益率/, [...EQUITIES, ...BONDS, '現金'])],
  [['收益率', '國債收益率', '債息'], topic('rates_growth', /收益率/, [...EQUITIES, ...BONDS])],
  [['通脹', '物價'], topic('rates_growth', /物價|通脹/, [...EQUITIES, ...BONDS, '現金'])],
  [['就業'], topic('rates_growth', /就業|失業/, [...EQUITIES, ...BONDS])],
  [['經濟增長'], topic('rates_growth', /生產總值|經濟增長/, [...EQUITIES, ...BONDS])],
  [['匯率'], topic('fx_flows', /匯率/, [...FOREIGN, '美元資產', '美元持倉'])],
  [['美元', '美元匯率'], topic('fx_flows', /美元.*匯率/, [...FOREIGN, '美元資產', '美元持倉'])],
  [['日圓', '日圓匯率'], topic('fx_flows', /日圓.*匯率/, FOREIGN)],
  [['人工智能資本開支', '資本開支'], topic('ai', /資本開支|capex|capital (?:expenditure|spending)/i, AI)],
  [['人工智能需求'], topic('ai', /(?:人工智能|AI).*(?:需求|訂單|demand|orders)/i, AI)],
  [['半導體需求'], topic('ai', /(?:半導體|晶片|chip|semiconductor).*(?:需求|訂單|demand|orders)/i, AI)],
  [['人工智能產業'], topic('ai', /./, AI)],
  [['加密監管', '加密資產監管'], topic('crypto', /監管|法規|法案|牌照|託管|regulat|custody|\bSEC\b/i, CRYPTO)],
  [['加密市場'], topic('crypto', /./, CRYPTO)],
];
const TOPIC_BY_NAME = new Map(TOPIC_RULES.flatMap(([names, rule]) => names.map((name) => [name, rule] as const)));
/** 證據標題所屬的指標；「屬成長股估值的背景」等承接句按此核對影響對象。 */
const topicsOf = (entry: EvidenceItem) => TOPIC_RULES.map(([, rule]) => rule).filter((rule) => rule.scope === entry.scope && rule.series.test(entry.title));
/** 升跌方向只可由同一數列的現值及前值證明；物價指數與物價升幅的方向意義不同，不可互換。 */
const SERIES: Array<[RegExp, RegExp]> = [
  [/^通脹$/, /(?:物價|通脹).*(?:升幅|按年|按月|年率|率)/], [/^物價$/, /物價指數(?!.*(?:升幅|按年|按月|率))/], [/^(?:收益率|債息|國債收益率)$/, /收益率/], [/^利率$/, /利率/], [/^失業率$/, /失業率/], [/^(?:美元|美元匯率)$/, /美元兌.*匯率/], [/^匯率$/, /匯率/], [/^經濟增長$/, /生產總值.*(?:年率|增長)/],
];
const SHARED = '淨資產變化|資產變化|市值變化|帳面變化|出入金|淨入金|外部淨入金|買入金額|清倉金額|持倉變化|未分配項';
const MODEL = '壓力測試|壓力損失|情境價值|情境|悲觀情境|基準情境|樂觀情境|估值';

/** 數值以私用區字元代替，方便按位置解讀；原文如已含有這類字元，在此之前已被拒收。 */
const BASE = 0xe000;
export const hasReserved = (text: string) => /[\uE000-\uF8FF]/.test(text);
const T = '[\uE000-\uEFFF]';
const LINE = '[\uF000-\uF6FF]';
const QUOTE = '[\uF700-\uF8FF]';
const TOKENS = /\{\{(fact|line):([^{}]+)\}\}/g;

export function checkClaims(item: NarrativeItem, facts: ReportFactsV2, catalog: FactCatalog, names: Map<string, Set<string>>): ClaimProblem[] {
  const ids: string[] = [];
  const quoted: string[] = [];
  const cited = (facts.evidence?.items ?? []).filter((entry) => item.evidenceIds.includes(entry.id));
  const text = item.text
    .replace(TOKENS, (_all, kind: string, id: string) => { ids.push(id); return String.fromCharCode((kind === 'line' ? 0xf000 : BASE) + ids.length - 1); })
    .replace(/「([^「」]*)」/g, (all, inside: string) => { if (!cited.some((entry) => entry.title === inside)) return all; quoted.push(inside); return String.fromCharCode(0xf700 + quoted.length - 1); });
  const factOf = (token: string) => ids[token.charCodeAt(0) & 0x0fff];

  const holdings = [...facts.holdings, ...(facts.risk?.underlyings ?? [])].map(({ ticker, name }) => ({ ticker, name }));
  const entities = new Map(holdings.flatMap((entry) => [entry.ticker, entry.name, `${entry.name}（${entry.ticker}）`].filter((name) => name && name.length > 1).map((name) => [plain(name), entry] as const)));
  const nouns = new Set([...TOPICS, ...LINKS, ...entities.keys()]);
  const tradable = new Set([...LINKS, ...words('持倉 股票 基金 債券 長債 成長股 科技股 加密資產 加密貨幣 人工智能 半導體 相關 個別 主要 示範'), ...entities.keys()]);
  const hypothetical = new Set([...nouns, ...CHANGES]);
  const denied = new Set([...nouns, ...DENIED]);
  const listed = new Set(item.factIds.map((id) => id.replace(/\.note$/, '')));
  const rules = facts.risk?.rules ?? [];
  const verified = facts.flows.status === 'verified';
  const result = facts.performance.investmentResultHKD;
  const compared = Boolean(facts.benchmarks && [...facts.benchmarks.market, facts.benchmarks.policy, facts.benchmarks.hold].some((entry) => entry.difference !== null));
  const sign = (value: string | null) => { const parsed = parseDecimal(value); return parsed === null ? null : parsed > 0n ? 1 : parsed < 0n ? -1 : 0; };
  const same = (condition: boolean, kind: Kind, problem = 'contradicts_status'): Verdict => (condition ? kind : fail(problem));

  /** 資料限制及核對狀態：每句均對應一項系統狀態，不符即拒收。 */
  const states: Array<[RegExp, () => boolean]> = [
    [/^(?:本月)?(?:帳戶|各帳戶|資金)*(?:流水|出入金)(?:仍|尚)?(?:未|待)(?:完全|全部)?(?:核實|核對|確認)(?:齊全|完整)?$/, () => !verified],
    [/^(?:(?:本月)?(?:帳戶|各帳戶|資金)*(?:流水|出入金)|資料)?(?:均|全部)?已(?:經)?(?:核實|核對|確認)$/, () => verified],
    [/^(?:本月)?(?:投資損益|投資盈虧|損益|盈虧|投資回報)(?:仍|尚)?(?:未能|無法|未)(?:提供|核實|判斷|計算)$/, () => result === null],
    [/^(?:本月)?(?:沒有(?:取得|可用)?(?:任何)?宏觀(?:證據|資料|數據)|宏觀(?:證據|資料|數據)(?:尚?未(?:能)?取得|缺失|不足))$/, () => !macroAttributionAllowed(facts.evidence)],
    [/^(?:部分|部份)宏觀(?:範圍|證據|資料)(?:的?證據)?(?:尚?未(?:能)?取得|缺失)$/, () => Boolean(facts.evidence?.scopes.some((entry) => entry.status === 'missing'))],
    [/^(?:本月)?(?:沒有可用(?:的)?(?:比較)?基準(?:差距)?|基準(?:差距)?(?:未能|無法)(?:比較|計算))$/, () => !compared],
    [/^(?:借貸|抵押)(?:的)?(?:抵押)?(?:狀態|資料)?(?:未能評估|資料不足|不足)$/, () => facts.risk?.collateral.status === 'unavailable'],
    [/^(?:組合)?沒有(?:借貸|負債)$/, () => sign(facts.balances.closing?.liabilitiesHKD ?? null) === 0],
    [/^(?:警戒線(?:尚)?未(?:設定|訂立)|(?:尚)?沒有已(?:核准|確認)(?:的)?警戒線)$/, () => !rules.some((rule) => rule.confirmed)],
    [/^(?:本月)?沒有(?:已觸發的?警戒線|警戒線(?:被)?觸發)$/, () => rules.some((rule) => rule.confirmed) && rules.filter((rule) => rule.confirmed).every((rule) => rule.status === 'not_triggered')],
    [/^防守淨額(?:的?政策)?(?:尚)?未(?:設定|確認|能計算)$/, () => facts.risk?.defence.policy.status !== 'applied'],
    [/^個別(?:資產)?(?:的)?貢獻(?:未能|無法)(?:核實|提供)$/, () => !facts.attribution || facts.attribution.status === 'not_reconciled'],
  ];

  const nameOf = (id: string, subject: string) => names.get(id)?.has(plain(subject)) ?? false;
  /** 「名稱為數值」：名稱必須屬於該項事實。 */
  const value = (subject: string, id: string, action: string | null): Verdict => {
    let rest = subject;
    if (/^已核實的?/.test(rest)) { if (!verified) return fail('contradicts_status'); rest = rest.replace(/^已核實的?/, ''); }
    if (/^(?:尚未|未)核實的?/.test(rest)) { if (verified) return fail('contradicts_status'); rest = rest.replace(/^(?:尚未|未)核實的?/, ''); }
    // 「狀態」承接同一項目前文的跟進事項，須與該事項原文相符。
    if (rest === '狀態' && action !== null) {
      const matching = trackedItems.filter((entry) => entry.kind !== 'user' && taskOf(entry) === plain(action));
      return same(matching.length === 1 && id === `tracking.${matching[0].id}`, 'value', 'fact_purpose_mismatch');
    }
    const forms = [rest, rest.replace(/^(?:本月|目前|現時)(?:的)?/, ''), rest.replace(/^(?:本月|目前|現時)?(?:的)?(?:投資組合|組合|整體)(?:的)?/, '')];
    if (forms.some((form) => nameOf(id, form))) return 'value';
    if (id.endsWith('.note') && plain(rest) === '備註' && listed.has(id.slice(0, -5))) return 'value';
    const evidence = /^(?:macro|company)\.(E-[^.]+)$/.exec(id)?.[1];
    const title = cited.find((entry) => entry.id === evidence)?.title;
    // 證據可用標題的結尾簡稱，但只限同一範圍內沒有其他證據同樣以此結尾。
    if (title && plain(rest).length >= 4 && plain(title).endsWith(plain(rest)) && (facts.evidence?.items ?? []).filter((entry) => plain(entry.title).endsWith(plain(rest)) && entry.title !== title).length === 0) return 'value';
    return fail('fact_purpose_mismatch');
  };
  /** topic 為句中主題；沒有寫明時，按證據本身的指標判斷。 */
  const targetFits = (raw: string, list: EvidenceItem[], named?: Topic) => {
    const target = plain(raw);
    const base = target.replace(/(?:估值|價格|收益|回報)$/, '');
    return list.some((entry) => (named ? [named] : topicsOf(entry)).some((rule) => rule.targets.some((name) => name === target || name === base)) || [target, base].some((name) => { const found = entities.get(name); return found !== undefined && entry.holdings.includes(found.ticker || found.name); }));
  };
  const trackedItems = facts.actions?.items ?? [];
  /** 跟進事項的內容：除去行動標題及門檻等細節。 */
  const taskOf = (entry: TrackedAction) => { const body = plain(entry.text).replace(/^(?:必須跟進|可以考慮|暫時不建議)[：:]?/, '').replace(/[。；;]$/, ''); return entry.kind === 'suggestion' ? body : body.split('：')[0]; };
  const withoutVerb = (task: string) => task.replace(new RegExp(`^(?:${ACTIONS})`), '');
  /**
   * 一句說明所指的跟進事項。統稱（如「上月建議」）指所列的同類項目；其他說法須與某一項的內容完全相同，
   * 而且沒有另一項同樣如此稱呼。只列出一個無關編號，不能證明所說的事項。
   */
  const itemsNamed = (subject: string): TrackedAction[] => {
    const own = trackedItems.filter((entry) => listed.has(`tracking.${entry.id}`));
    if (/^(?:上月|上述)?(?:的)?建議$/.test(subject)) return own.every((entry) => entry.kind === 'suggestion') ? own.filter((entry) => !subject.startsWith('上月') || entry.id.startsWith(`suggestion:${facts.actions?.previousMonth}:`)) : [];
    if (/^(?:上述)?跟進(?:事項|項目)$/.test(subject)) return own;
    const matching = trackedItems.filter((entry) => entry.kind !== 'user' && [taskOf(entry), withoutVerb(taskOf(entry))].includes(subject));
    return matching.length === 1 && own.includes(matching[0]) ? matching : [];
  };
  /** 門檻自月初前已生效，而且與上月月報所列者相同，才可稱為「沿用」。 */
  const unchanged = (rule: RuleResult) => {
    const entry = trackedItems.find((candidate) => candidate.id === `rule:${rule.ruleId}`);
    return rule.confirmed && rule.effectiveFrom < facts.period.startDate && (!entry || (entry.thresholdChange === null && entry.threshold?.version === rule.version && entry.threshold.value === String(rule.threshold)));
  };
  const ruleOf = (id: string) => rules.find((rule) => id === `riskRules.rule-${rule.ruleId}` || id === `tracking.rule:${rule.ruleId}`);
  /** 「偏高」須有依據：同一指標設有已確認的上限，本月已觸發，而且引用了該條警戒線。沒有設定時只可列實際佔比。 */
  const exceeded = (matches: (metric: RiskMetric) => boolean) => rules.some((rule) => rule.confirmed && rule.status === 'triggered' && ['>', '>='].includes(rule.comparator) && listed.has(`riskRules.rule-${rule.ruleId}`) && matches(rule.metric));
  const act = (raw: string): string | null => {
    const match = new RegExp(`^(?:${ACTIONS})(?:(?:及|並|和|或)(?:${ACTIONS}))?(.+)$`).exec(raw);
    return match && covers(plain(match[1]), nouns) ? raw : null;
  };

  const found: ClaimProblem[] = [];
  for (const sentence of text.split(/[。；;！!？?\n]/)) {
    let conditional = false;
    /** sources 為該句實際所指的證據；承接句只可沿用這些證據，不可借用另一項。 */
    let previous: { kind: Kind; id: string | null; sources: EvidenceItem[] } | null = null;
    let action: string | null = null;
    for (const original of sentence.split(/[，,]/)) {
      let clause = original.replace(/\s+/g, '');
      if (!clause) continue;
      let concluded = false;
      const lead = /^(?:因此|所以|故此|但|惟|而|同時|另外|此外|其中|並(?!非)|不過|然而|則)/;
      while (lead.test(clause)) { concluded ||= /^(?:因此|所以|故此)/.test(clause); clause = clause.replace(lead, ''); }
      const reason = /^(?:由於|因為)/.test(clause);
      if (reason) clause = clause.replace(/^(?:由於|因為)/, '');
      let id: string | null = null;
      let sources: EvidenceItem[] = [];
      let heading: string | undefined;

      const read = (): Verdict => {
        let match: RegExpExecArray | null;
        heading = /^(必須跟進|可以考慮|暫時不建議)[：:]?/.exec(clause)?.[1];
        const body = heading ? clause.replace(/^(?:必須跟進|可以考慮|暫時不建議)[：:]?/, '') : clause;
        if (heading && !body) return 'context';
        // 由系統產生的完整句子，名稱與數值必然相配。
        if (new RegExp(`^${LINE}$`).test(body)) { id = factOf(body); return /^(?:macro|company)\.E-/.test(id) ? 'evidence' : 'value'; }
        if (new RegExp(`^${QUOTE}(?:已公佈)?$`).test(body)) { sources = cited.filter((entry) => entry.title === quoted[body.charCodeAt(0) - 0xf700]); return 'evidence'; }
        if ((match = new RegExp(`^(.+?)(?:為|是|達|錄得|[：:])(${T})$`).exec(body))) { id = factOf(match[2]); return value(match[1], id, action); }
        // 帶升跌方向的淨資產變化及損益，須引用相應事實，方向亦須相符。
        if ((match = new RegExp(`^(?:本月)?(?:組合)?淨資產(?:變化)?(上升|增加|減少|下跌|下降)了?(${T})$`).exec(body))) {
          id = factOf(match[2]);
          if (id !== 'balances.assetChange') return fail('fact_purpose_mismatch');
          return same(sign(facts.performance.assetChangeHKD) === (/上升|增加/.test(match[1]) ? 1 : -1), 'value', 'contradicts_fact');
        }
        if ((match = new RegExp(`^(?:本月)?(?:投資)?(?:組合)?(?:整體)?(?:錄得|出現)?(?:投資)?(盈利|獲利|收益|虧損)(${T})?$`).exec(body))) {
          id = match[2] ? factOf(match[2]) : 'performance.investmentResult';
          if (id !== 'performance.investmentResult' || !listed.has(id)) return fail('fact_purpose_mismatch');
          return same(sign(result) === (match[1] === '虧損' ? -1 : 1), 'result', 'contradicts_fact');
        }
        for (const [pattern, holds] of states) if (pattern.test(body)) return same(holds(), 'limitation');
        if ((match = /^(淨資產變化|資產變化)?(?:已)?(?:包含|包括)(?:本月)?(?:的)?(?:出入金|外部淨入金)$/.exec(body))) return same(Boolean(match[1]) || previous?.id === 'balances.assetChange', 'context', 'fact_purpose_mismatch');
        if (/^沿用(?:已核准|已確認)的?(?:門檻|警戒線)(?:及版本)?$/.test(body)) {
          // 前文已指明一條警戒線時只看該條；否則所列的每一條均須沒有變更。
          const named = previous?.id ? ruleOf(previous.id) : undefined;
          const subjects = named ? [named] : rules.filter((rule) => [...listed].some((entry) => ruleOf(entry) === rule));
          return same(subjects.length > 0 && subjects.every(unchanged), 'context');
        }
        if ((match = /^(.+?)的?警戒線(已觸發|未觸發|仍未觸發)$/.exec(body))) {
          const rule = rules.find((entry) => listed.has(`riskRules.rule-${entry.ruleId}`) && nameOf(`riskRules.rule-${entry.ruleId}`, `${match![1]}警戒線`));
          if (rule) id = `riskRules.rule-${rule.ruleId}`;
          return same(rule?.status === (match[2] === '已觸發' ? 'triggered' : 'not_triggered'), 'value');
        }
        // 「已處理」只可由使用者就同一事項的註明證明。
        if (/(?:已|經已|曾|了).*(?:採納|處理|執行|落實|完成|照辦)|(?:採納|處理|執行|落實|完成)了/.test(body)) {
          // 使用者註明的是「已處理」；是否採納、執行或落實，系統沒有紀錄可以證明。
          const subject = /^(.+?)(?:已經|經已|已)處理(?:完畢)?$/.exec(plain(body))?.[1];
          const items = subject ? itemsNamed(subject) : [];
          return same(items.length > 0 && items.every((entry) => entry.status === 'handled'), 'value');
        }

        // 假設句須先於升跌方向判斷，否則「如利率上升」會被當作已發生的事。
        if ((match = /^(?:如果|如|若|假如|假設|倘若|倘|一旦)(.+)$/.exec(body))) return covers(plain(match[1]), hypothetical) ? 'condition' : fail('claim_not_verifiable');

        // 證據陳述：主題、方向及受影響對象均須由所附證據支持。
        if ((match = /^(.+?)(?:仍然|仍|可能|或會|會)?(?:影響|牽動)(.+)$/.exec(body)) && TOPIC_BY_NAME.has(plain(match[1]))) {
          const named = TOPIC_BY_NAME.get(plain(match[1]))!;
          const matching = cited.filter((entry) => entry.scope === named.scope && named.series.test(entry.title));
          sources = matching;
          return same(matching.length > 0 && targetFits(match[2], matching, named), 'evidence', 'evidence_mismatch');
        }
        if ((match = /^(?:只)?(?:屬|是|可作為|作為)(.+?)的?(?:參考|背景)$/.exec(body))) {
          const own = previous?.sources ?? [];
          sources = own;
          return same(own.length > 0 && targetFits(match[1], own), 'context', 'evidence_mismatch');
        }
        if (!conditional && (match = /^(.+?)(?:較前值)?(上升|回升|下跌|回落|持平)$/.exec(body))) {
          const subject = plain(match[1]);
          const pattern = SERIES.find(([name]) => name.test(subject))?.[1];
          const matching = cited.filter((entry) => entry.value !== null && entry.previous !== null && (pattern ? pattern.test(entry.title) : subject.length >= 4 && plain(entry.title).endsWith(subject)));
          const wanted = match[2] === '持平' ? 0 : /上升|回升/.test(match[2]) ? 1 : -1;
          sources = matching;
          // 多於一項數列符合時，方向必須一致，否則不能證明所指為何。
          return same(matching.length > 0 && matching.every((entry) => { const change = decimal(entry.value!) - decimal(entry.previous!); return (change > 0n ? 1 : change < 0n ? -1 : 0) === wanted; }), 'evidence', cited.length ? 'evidence_mismatch' : pattern ? 'macro_without_evidence' : 'claim_not_verifiable');
        }
        if ((match = /^(?:涉及|對應|受影響)的?持倉(?:為|包括)(.+)$/.exec(body))) {
          // 有前文證據時只看該項；沒有時須只附一項證據，否則不能證明所指為何。
          const own = previous?.sources.length ? previous.sources : cited.length === 1 ? cited : [];
          sources = own;
          const held = new Set(own.flatMap((entry) => entry.holdings));
          return same(match[1].split(/[、及]/).every((name) => { const entity = entities.get(plain(name)); return entity !== undefined && held.has(entity.ticker || entity.name); }), 'evidence', 'evidence_mismatch');
        }

        // 判斷及提示。
        if (/^(?:組合)?(?:的)?(?:持倉)?集中程度(?:仍然|仍)?(?:偏高|較高)$/.test(body)) return same(exceeded((metric) => metric.kind === 'largest_holding' || metric.kind === 'theme'), 'judgement', 'level_without_threshold');
        if ((match = /^(.+?)(?:的)?(?:佔比|比重|曝險)(?:仍然|仍)?(?:偏高|較高)$/.exec(body))) {
          const subject = plain(match[1]).replace(/主題$/, '');
          const measured = [...listed].filter((entry) => /^(?:topHoldings|riskThemes|allocation)\./.test(entry) && plain(catalog.byId.get(entry)?.label ?? '').replace(/佔(?:正值資產|淨資產)$/, '') === subject);
          if (!measured.length) return fail('fact_purpose_mismatch');
          const top = largestUnderlying(facts.risk?.underlyings ?? []);
          return same(exceeded((metric) => (metric.kind === 'theme' ? metric.themes.length === 1 && measured.includes(`riskThemes.theme-${metric.themes[0]}`)
            : metric.kind === 'largest_holding' && top !== null && [top.ticker, top.name].map(plain).includes(subject))), 'judgement', 'level_without_threshold');
        }
        if ((match = /^(.+?)(?:為|是)(?:組合)?(?:期末)?最大(?:單一)?(?:直接)?持倉$/.exec(body))) {
          const top = [...facts.holdings].filter((entry) => entry.shareOfNet !== null).sort((left, right) => { const gap = decimal(right.shareOfNet!) - decimal(left.shareOfNet!); return gap > 0n ? 1 : gap < 0n ? -1 : 0; })[0];
          return same(top !== undefined && [top.ticker, top.name].map(plain).includes(plain(match[1])), 'judgement', 'contradicts_fact');
        }
        if ((match = /^(?:仍|亦)?(?:須|需|需要|仍須|應|要|值得)?(?:留意|關注|注意)(.+)$/.exec(body)) && covers(plain(match[1]), nouns)) return 'attention';
        if ((match = /^(.+?)(?:仍|亦)?(?:須|需|需要|值得)(?:留意|關注|注意)$/.exec(body)) && covers(plain(match[1]), nouns)) return 'attention';
        if ((match = /^(.*?)(?:只屬|屬|只是)(?:使用者的?)?(?:假設|假設情境|示例)$/.exec(body)) && (match[1] === '' ? previous !== null && /^(?:stress|research)\./.test(previous.id ?? '') : /(?:情境|壓力測試|壓力損失|情境價值)$/.test(match[1]) && covers(plain(match[1]).replace(/悲觀|樂觀|價值$/g, ''), nouns))) return 'disclaimer';
        if ((match = new RegExp(`^(.*?)(?:不代表|不等於|並非|不屬|不可視為|不可當作)(.+)$`).exec(body))) {
          const [left, right] = [plain(match[1]), plain(match[2])];
          const money = /^(?:本月)?(?:投資|組合)*(?:盈虧|損益|回報|盈利|虧損|收益)$/.test(right);
          const forecast = /^(?:預測|預期損失|目標價|發生機率|投資建議|交易指令)$/.test(right);
          if (left === '') return same((money && /^(?:balances\.|flows\.)/.test(previous?.id ?? '')) || (forecast && (/^(?:stress|research)\./.test(previous?.id ?? '') || previous?.kind === 'disclaimer')), 'disclaimer', 'claim_not_verifiable');
          return same((money && new RegExp(`^(?:${SHARED})$`).test(left)) || (forecast && new RegExp(`(?:${MODEL})$`).test(left) && covers(left.replace(/悲觀|樂觀|價值$/g, ''), nouns)), 'disclaimer', 'claim_not_verifiable');
        }

        // 假設的後果；沒有前提的後果只接受「會推翻判斷」。
        if ((match = /^(.+?)(?:便|就)?會推翻(?:這項|上述|此項)?(?:判斷|假設)$/.exec(body))) return covers(plain(match[1]), hypothetical) ? 'consequence' : fail('claim_not_verifiable');
        if ((match = /^(.+?)(?:或會|可能會|可能|或)(?:進一步)?(?:受壓|受惠|受影響|轉弱|改善|上升|下跌|增加|減少)$/.exec(body))) return same(conditional && covers(plain(match[1]), nouns), 'consequence', 'claim_not_verifiable');

        // 否定及跟進。買賣字眼只可出現在「不建議」之後。
        const quiet = body.replace(/^(?:在)?(?:未有|沒有)(?:足夠的?|新的?)?(?:證據|資料)(?:之)?前/, '');
        if (!quiet || /^(?:繼續)?維持觀察$/.test(quiet)) return 'action';
        if (heading === '暫時不建議') { if ((match = new RegExp(`^(?:${TRADES})(.*)$`).exec(quiet)) && (!match[1] || covers(plain(match[1]), tradable))) return 'action'; return fail('claim_not_verifiable'); }
        if ((match = new RegExp(`^(?:暫時|現階段|暫)?(?:不建議|不宜|無須|毋須)(?:${TRADES})(.*)$`).exec(quiet)) && (!match[1] || covers(plain(match[1]), tradable))) return 'action';
        if ((match = /^(?:暫時|暫|本月)?(?:不可|不能|不作|不應|不宜|未能|無法|不)(?:作出|作|稱為|稱|判斷|推算|推斷|估計|比較|解讀為|解讀)?(.*)$/.exec(body)) && /不作|稱|判斷|推算|推斷|估計|比較|解讀/.test(body) && match[1] && covers(plain(match[1]), denied)) return 'disclaimer';
        const task = act(quiet.replace(/^(?:下月)?(?:仍)?(?:須|需|應|再)?(?:先)?/, '')) ?? act(quiet);
        if (task !== null) { action = task; return 'action'; }
        return fail(cited.length ? 'evidence_mismatch' : 'claim_not_verifiable');
      };

      let verdict = read();
      // 行動標題之後只可列出跟進事項、狀態或限制，不可夾帶判斷及市場陳述。
      if (heading && typeof verdict === 'string' && !['action', 'value', 'attention', 'limitation', 'context'].includes(verdict)) verdict = fail('claim_not_verifiable');
      const allowed: Kind[] = reason ? ['limitation'] : ['limitation', 'disclaimer', 'action', 'attention'];
      // 因果字眼只可連接資料限制與不作判斷，不可用來解釋升跌。
      if ((reason || concluded) && typeof verdict === 'string' && !allowed.includes(verdict)) verdict = fail('claim_not_verifiable');
      if (typeof verdict === 'string') {
        if (verdict === 'condition') conditional = true;
        if (id !== null || verdict !== 'context') previous = { kind: verdict, id, sources: sources.length ? sources : cited.filter((entry) => id !== null && [`macro.${entry.id}`, `company.${entry.id}`].includes(id.replace(/\.note$/, ''))) };
      } else {
        const readable = original.replace(new RegExp(`${T}|${LINE}`, 'g'), (token) => `{{${factOf(token)}}}`).replace(new RegExp(QUOTE, 'g'), (token) => `「${quoted[token.charCodeAt(0) - 0xf700]}」`);
        found.push({ code: verdict.problem, clause: readable.trim() });
      }
    }
  }
  return found;
}

/** 送往模型的寫法說明；例句由測試逐一以上列規則核對，避免說明與規則不一致。 */
export const CLAIM_GUIDE: Array<{ use: string; examples: string[] }> = [
  { use: '引用數字：最穩妥是只寫 {{line:事實編號}}，由系統產生「名稱為數值」的完整句子。如寫成「名稱為{{fact:事實編號}}」，名稱必須與該編號的標籤相同，不可把一項數字稱作另一項', examples: ['{{line:performance.investmentResult}}。', '期末淨資產為{{fact:balances.closingNet}}。', '淨資產變化為{{fact:balances.assetChange}}，包含出入金。'] },
  { use: '說明用途及假設', examples: ['淨資產變化不代表投資盈虧。', '壓力測試只屬假設情境，並非預測。'] },
  { use: '提示關注：只列名詞，不寫已發生的事件', examples: ['留意集中程度及佔比。', '留意集中風險及現金流。', '重疊風險仍須留意。'] },
  { use: '假設：以「如」「若」「假設」開首，後果用「或會」，或寫明甚麼會推翻判斷', examples: ['如利率上升，長債或會受壓。', '假設盈利不變，利率回升會推翻這項判斷。', '主要客戶減少訂單會推翻判斷。'] },
  { use: '跟進事項：只可覆核、檢討、確認、補錄、修復、監察、研究、比較、核對、更新或評估；不可要求買賣', examples: ['必須跟進：覆核資料限制。', '可以考慮：研究投資假設及反證。', '暫時不建議：未有新證據前維持觀察。', '未有新證據前，不建議加倉。'] },
];
