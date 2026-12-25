import type { DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2 } from '../../types/reportV2';
import type { Narrative, NarrativeField, NarrativeItem } from '../../types/reportV2Phase4';
import { buildFactNames, checkClaims, hasReserved, type ClaimProblem } from './claims.js';
import { macroAttributionAllowed } from './evidence.js';
import { hongKongDate, parseInstant } from './period.js';
import { buildAssetSections, buildReportSections, formatRatio, presentHKD, type ReportV2Section } from './present.js';

export const NARRATIVE_FIELDS: Array<{ field: NarrativeField; title: string; min: number; max: number }> = [
  { field: 'summary', title: '本月一句總結', min: 1, max: 1 }, { field: 'changes', title: '本月資產變化摘要', min: 1, max: 8 },
  { field: 'health', title: '組合健康檢查', min: 1, max: 8 }, { field: 'observations', title: '三個重點觀察', min: 0, max: 3 }, { field: 'actions', title: '下月行動建議', min: 1, max: 8 },
];
const MAX_ITEM_LENGTH = 400;
const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密貨幣', cash: '現金' };
/** 「fact」只填入數值；「line」由系統填入名稱及數值，成為完整句子。 */
export const TOKEN = /\{\{(?:fact|line):([^{}]+)\}\}/g;

export interface Fact { id: string; label: string; text: string }
export interface FactCatalog { sections: Array<{ title: string; facts: Array<Fact & { note?: string }> }>; byId: Map<string, Fact> }

/** 模型可引用的全部事實。情境估算不屬正式結果，不列入；使用者自行填寫的文字亦不列入。 */
export function buildFactCatalog(facts: ReportFactsV2, currency: DisplayCurrency): FactCatalog {
  const rates = facts.balances.closing?.fxRates ?? facts.balances.opening?.fxRates ?? { HKD: '1' };
  const money = (value: string | null) => presentHKD(value, currency, rates, {});
  const sections: ReportV2Section[] = [
    ...buildReportSections(facts, currency).filter((section) => section.key !== 'scenario'), ...buildAssetSections(facts, currency),
    { key: 'allocation', title: '資產類別', lines: facts.allocation.map((slice) => ({ key: slice.assetType, label: `${typeLabels[slice.assetType] ?? slice.assetType}佔正值資產`, value: formatRatio(slice.share, {}), note: money(slice.valueHKD) })) },
    { key: 'topHoldings', title: '主要持倉', lines: facts.holdings.slice(0, 12).map((holding, index) => ({ key: String(index + 1), label: `${holding.ticker || holding.name}佔淨資產`, value: formatRatio(holding.shareOfNet, {}), note: money(holding.valueHKD) })) },
  ];
  const byId = new Map<string, Fact>();
  const unique = (wanted: string) => { let id = wanted; for (let count = 2; byId.has(id); count += 1) id = `${wanted}~${count}`; return id; };
  return {
    byId,
    sections: sections.map((section) => ({
      title: section.title,
      facts: section.lines.map((line) => {
        const id = unique(`${section.key}.${line.key}`.replace(/[\s{},，。；;！？!?]+/g, '_'));
        byId.set(id, { id, label: line.label, text: line.value });
        if (line.note) byId.set(`${id}.note`, { id: `${id}.note`, label: `${line.label}（備註）`, text: line.note });
        return { id, label: line.label, text: line.value, ...(line.note ? { note: line.note } : {}) };
      }),
    })),
  };
}

/** 由系統產生的句子：名稱及數值同取自一項事實，不會錯配。 */
function factSentence({ id, label, text }: Fact): string {
  if (/^(?:macro|company)\.E-/.test(id) && text === '已公佈') return `「${label}」已公佈`;
  return /^(?:riskRules|tracking)\./.test(id) ? `「${label}」的狀態為${text}` : `${label}為 ${text}`;
}
export const renderText = (text: string, facts: ReportFactsV2, currency: DisplayCurrency, catalog = buildFactCatalog(facts, currency)) =>
  text.replace(TOKEN, (all, id: string) => {
    const fact = catalog.byId.get(id.trim());
    return !fact ? '〔資料已移除〕' : all.startsWith('{{line:') ? factSentence(fact) : fact.text;
  });

const parse = (answer: string): unknown => {
  const text = answer.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(text); } catch { return null; }
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 40 && value.every((entry) => typeof entry === 'string' && entry.length > 0 && entry.length <= 200);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NUMBER = /[0-9０-９%％‰$€£¥＄]/;
/** 以中文寫出的數量、比率及金額，同樣不可由模型自行填寫。 */
const CHINESE_NUMBER = /分之|一半|過半|半數|(?<![同單唯統每另任某第逐])(?:[零〇一二三四五六七八九十百千兩半幾數]+(?:點[零〇一二三四五六七八九]+)?)(?:個百分點|成(?!為|本|份|長|熟|功|交|立|分|員|果|效)|倍|萬|億|千|百|厘|元|港元|美元|基點)/;
/** 分段作語氣判斷，避免一句之內的否定詞影響另一分句。 */
const clauses = (text: string) => text.split(/[，,。；;！？!?\n]/).filter((part) => part.trim());
const DENIAL = '沒有|並非|無法|停用|缺(?:失|少|乏)|未取得|未能|未有|假設|如果|如(?=利率|通脹|市況|大市|經濟|美元|債息)|倘|若|不[作可能是屬應代等當稱視算得宜]';
const denies = (text: string) => new RegExp(`${DENIAL}|未(?!來)`).test(text);
/** 只有說明資料缺失、不作判斷或明示假設，才不屬市場事實陳述；「通脹未回落」仍是一項事實陳述。 */
const deniesMacro = (text: string) => new RegExp(DENIAL.replace('未能|未有|', '')).test(text) || /未能(?:取得|判斷|核實|提供)|未有(?:可用|足夠|證據|資料)/.test(text);

const PROFIT = /盈利|獲利|賺|跑贏|優於基準/;
const LOSS = /虧損|虧蝕|蝕|跑輸|遜於基準/;
const MACRO = /宏觀|通脹|通縮|利率|加息|減息|聯儲|央行|經濟|就業|關稅|市場情緒|市況|大市|風險偏好|資金流向|地緣|匯市|債息|孳息|新聞|消息|財報|業績公佈/;
const CAUSE = /因為|由於|受到?|帶動|拖累|影響|所致|推動|導致|令|使|促使|支持|歸因/;
const EVENT = /公佈|宣佈|上升|下跌|回落|回升|升溫|降溫|加息|減息|放緩|轉弱|轉強|改善|惡化|收緊|寬鬆/;
const HYPOTHETICAL = /會|屆時|壓力|情境|風險|留意|關注|監察/;
const MONTHS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const TRADE = '買入|賣出|沽出|加倉|減倉|清倉|增持|減持|平倉|買進|賣掉';
const ORDER = /(?:立即|馬上|即時|即刻|應當|應該|應|必須|務必|請|建議)[^，。；]{0,8}(?:買入|賣出|沽出|加倉|減倉|清倉|增持|減持|平倉|買進|賣掉)/;
const IMPERATIVE = new RegExp(`^\\s*(?:必須跟進|可以考慮)?[：:]?\\s*(?:${TRADE})(?!成交|紀錄|金額|貢獻|的|後|及|與)`);
const THRESHOLD_EDIT = /(?:改|調|放寬|收緊|提高|降低)[^，。；]{0,8}(?:門檻|警戒線|上限|下限)|(?:門檻|警戒線|上限|下限)[^，。；]{0,8}(?:改為|改成|調低|調高|下調|上調|放寬|收緊|提高至|降低至)/;

/** clauses 為未獲採用的分句，只用於即時要求模型修正，不會保存或寫入日誌。 */
export type NarrativeCheck = { ok: true; narrative: Narrative } | { ok: false; problems: string[]; clauses?: ClaimProblem[] };

/**
 * 驗證模型輸出。任何未知編號、自行填寫的數字、失效證據、與事實相反的說法、
 * 沒有證據的市場歸因、門檻改寫或交易指令，均令整份輸出不獲採用。
 * 其後再逐句解讀：每句均須歸入可核對的說法，並與所引數字的用途、證據內容及系統狀態相符。
 */
export function validateNarrative(answer: string, facts: ReportFactsV2): NarrativeCheck {
  const problems = new Set<string>();
  const value = parse(answer);
  if (!isRecord(value) || Object.keys(value).length !== NARRATIVE_FIELDS.length || NARRATIVE_FIELDS.some(({ field }) => !Array.isArray(value[field]))) return { ok: false, problems: ['invalid_structure'] };
  const catalog = buildFactCatalog(facts, 'HKD');
  const names = buildFactNames(catalog);
  const rejected: ClaimProblem[] = [];
  const usable = new Set((facts.evidence?.items ?? []).map((entry) => entry.id));
  const expired = new Set((facts.evidence?.supplements ?? []).map((entry) => entry.id));
  const macroItems = new Set((facts.evidence?.items ?? []).filter((entry) => entry.scope !== 'company').map((entry) => entry.id));
  // 代號及名稱本身可以含有數字；只有完整寫出才略過，前後如接有數字、小數點或百分號則不略過。
  const codes = [...new Set([...facts.holdings.flatMap((entry) => [entry.ticker, entry.name]), ...(facts.risk?.underlyings ?? []).flatMap((entry) => [entry.ticker, entry.name]), '標普 500', '標普500', '納指 100', '納指100', '納斯達克 100', '納斯達克100'])]
    .filter((name) => /[0-9]/.test(name) && !/^[0-9]{1,3}$/.test(name)).sort((left, right) => right.length - left.length);
  const known = codes.length ? new RegExp(`(?<![0-9.,%$])(?:${codes.map(escape).join('|')})(?![0-9%％]|[.,][0-9]|\\s*(?:萬|億|港元|美元|元|成|倍))`, 'g') : null;
  const triggered = new Set([
    ...(facts.risk?.rules ?? []).filter((rule) => rule.status === 'triggered').map((rule) => `riskRules.rule-${rule.ruleId}`),
    ...(facts.actions?.items ?? []).filter((entry) => entry.status === 'triggered').map((entry) => `tracking.${entry.id}`),
  ]);
  const handled = new Set((facts.actions?.items ?? []).filter((entry) => entry.status === 'handled').map((entry) => `tracking.${entry.id}`));
  const month = Number(facts.period.monthKey.slice(5));
  const later = new RegExp(`(?<!十)(?:${[1, 2].map((ahead) => MONTHS[(month - 1 + ahead) % 12]).join('|')})月[^。；]{0,16}(?:公佈|數據|消息|財報|宣佈)`);
  const approvedChange = new Set([
    ...(facts.risk?.rules ?? []).filter((rule) => rule.previous).map((rule) => `riskRules.rule-${rule.ruleId}`),
    ...(facts.actions?.items ?? []).filter((entry) => entry.thresholdChange).map((entry) => `tracking.${entry.id}`),
  ]);
  const result = facts.performance.investmentResultHKD;
  const compared = Boolean(facts.benchmarks && [...facts.benchmarks.market, facts.benchmarks.policy, facts.benchmarks.hold].some((entry) => entry.difference !== null));
  const factorAllowed = !facts.risk || facts.risk.collateral.status !== 'unavailable';

  const check = (raw: unknown): NarrativeItem | null => {
    if (!isRecord(raw) || Object.keys(raw).length !== 3 || typeof raw.text !== 'string' || !raw.text.trim() || !isIds(raw.factIds) || !isIds(raw.evidenceIds)) { problems.add('invalid_structure'); return null; }
    const item: NarrativeItem = { text: raw.text.trim(), factIds: raw.factIds, evidenceIds: raw.evidenceIds };
    if (hasReserved(item.text)) { problems.add('invalid_structure'); return null; }
    const used = [...item.text.matchAll(TOKEN)].map((match) => match[1]);
    if ([...item.factIds, ...used].some((id) => !catalog.byId.has(id))) problems.add('unknown_fact');
    if (used.some((id) => !item.factIds.includes(id))) problems.add('fact_not_listed');
    for (const id of item.evidenceIds) if (!usable.has(id)) problems.add(expired.has(id) ? 'evidence_after_cutoff' : 'unknown_evidence');
    // 引用證據數值時，必須同時附上該項證據編號。
    if (used.some((id) => /^(?:macro|company)\.E-/.test(id) && !item.evidenceIds.includes(id.replace(/^(?:macro|company)\./, '').replace(/\.note$/, '')))) problems.add('evidence_not_listed');
    const bare = item.text.replace(TOKEN, '');
    if (/[{}]/.test(bare)) problems.add('invalid_structure');
    if (item.text.length > MAX_ITEM_LENGTH + used.join('').length || /https?:|<\/?[a-z]/i.test(bare) || /[【】]/.test(bare)) problems.add('invalid_structure');
    const text = known ? bare.replace(known, '') : bare;
    if (NUMBER.test(text) || CHINESE_NUMBER.test(text)) problems.add('unapproved_number');
    for (const clause of clauses(item.text)) {
      const plain = clause.replace(TOKEN, '');
      const denied = denies(plain);
      const cited = [...clause.matchAll(TOKEN)].map((match) => match[1]);
      const signs = new Set(cited.map((id) => /^(?:[A-Z]{3} )?([+-])/.exec(catalog.byId.get(id)?.text ?? '')?.[1]).filter(Boolean));
      if (!denied) {
        // 公司層面的盈利，或「盈利改善會推翻判斷」這類條件句，並非組合盈虧；提及本月或組合者仍作盈虧判斷。
        const ofCompany = /公司|企業|每股|業績|推翻|盈利(?:增長|改善|能力|預測|質素)/.test(plain) && !/本月|組合|投資損益/.test(plain);
        const [profit, loss] = ofCompany ? [false, false] : [PROFIT.test(plain), LOSS.test(plain) && !/壓力|假設|情境|損失/.test(plain)];
        if ((profit || loss) && result === null) problems.add('unverified_result');
        if (/跑贏|跑輸|優於基準|遜於基準/.test(plain) && !compared) problems.add('unavailable_benchmark');
        if (profit !== loss && signs.size === 1 && signs.has(profit ? '-' : '+')) problems.add('contradicts_fact');
        if (profit !== loss && !cited.length && result !== null && /本月|投資損益|組合/.test(plain) && !/跑贏|跑輸|基準/.test(plain) && (profit ? result.startsWith('-') || result === '0' : !result.startsWith('-'))) problems.add('contradicts_fact');
        const [up, down] = [/上升|增加|升至/.test(plain), /下跌|減少|跌至|下降/.test(plain)];
        if (up !== down && signs.size === 1 && signs.has(up ? '-' : '+')) problems.add('contradicts_fact');
        if (/已觸發|觸發了|已觸及/.test(plain) && !item.factIds.some((id) => triggered.has(id.replace(/\.note$/, '')))) problems.add('contradicts_status');
        if (THRESHOLD_EDIT.test(plain) && !item.factIds.some((id) => approvedChange.has(id.replace(/\.note$/, '')))) problems.add('threshold_rewritten');
        if (/健康因子/.test(plain) && /安全|穩健|充足|足夠/.test(plain)) problems.add('contradicts_status');
        if (!factorAllowed && /清算價|借貸(?:十分|相當|仍然)?安全/.test(plain)) problems.add('contradicts_status');
      }
      if ((ORDER.test(plain) || IMPERATIVE.test(plain)) && !/不應|不建議|不可|暫時不/.test(plain)) problems.add('trading_instruction');
      // 淨資產變化及出入金並非損益；門檻只可引用警戒線或跟進項目所列原值。
      if (/投資損益|投資回報|回報率|盈虧|盈利|虧損/.test(plain) && !denied && cited.some((id) => /^(?:balances|flows)\./.test(id))) problems.add('contradicts_fact');
      if (/門檻|警戒線/.test(plain) && cited.some((id) => !/^(?:riskRules|tracking)\./.test(id))) problems.add('threshold_rewritten');
      if (!denied && /已處理|已採納|採納了|按(?:上月|上述)?建議(?:行動|買入|賣出|減持|增持)/.test(plain) && !item.factIds.some((id) => handled.has(id.replace(/\.note$/, '')))) problems.add('contradicts_status');
    }
    // 因果可跨越分句，因此以整句判斷；只有提及宏觀的分句本身說明缺證據或屬假設，才不當作歸因。
    if (later.test(bare) && !/下次|屆時|預定|待/.test(bare)) problems.add('evidence_after_cutoff');
    for (const sentence of bare.split(/[。；;\n]/)) {
      const claims = clauses(sentence).filter((clause) => MACRO.test(clause) && !deniesMacro(clause));
      if (!claims.length) continue;
      const supported = item.evidenceIds.some((id) => macroItems.has(id) || (usable.has(id) && /財報|業績公佈/.test(sentence)));
      if (!supported && (CAUSE.test(sentence) || claims.some((clause) => EVENT.test(clause) && !HYPOTHETICAL.test(clause)))) problems.add('macro_without_evidence');
    }
    if (!macroAttributionAllowed(facts.evidence) && /(?:因為|由於|受|歸因於)[^。；]{0,12}市場/.test(bare) && !deniesMacro(bare)) problems.add('macro_without_evidence');
    // 編號無效時，無從核對說法與內容是否相符，只報告編號問題。
    if ([...item.factIds, ...used].every((id) => catalog.byId.has(id)) && item.evidenceIds.every((id) => usable.has(id))) {
      for (const entry of checkClaims(item, facts, catalog, names)) { problems.add(entry.code); rejected.push(entry); }
    }
    return item;
  };

  const narrative = {} as Narrative;
  for (const { field, min, max } of NARRATIVE_FIELDS) {
    const list = value[field] as unknown[];
    if (list.length < min || list.length > max) problems.add('invalid_structure');
    narrative[field] = list.slice(0, 20).flatMap((entry) => { const item = check(entry); return item ? [item] : []; });
  }
  if (narrative.observations.some((entry) => !entry.factIds.length && !entry.evidenceIds.length)) problems.add('observation_without_support');
  return problems.size ? { ok: false, problems: [...problems].sort(), ...(rejected.length ? { clauses: rejected } : {}) } : { ok: true, narrative };
}

/** 有時間者一律以香港日期顯示，與證據表一致；只有日期者照錄。 */
const publishedOn = (value: string) => { const at = parseInstant(value); return at === null ? value.slice(0, 10) : hongKongDate(at); };

/** 由系統填入數值、幣別及來源，組成五段正文。 */
export function renderNarrative(narrative: Narrative, facts: ReportFactsV2, currency: DisplayCurrency): string {
  const catalog = buildFactCatalog(facts, currency);
  const evidence = new Map((facts.evidence?.items ?? []).map((entry) => [entry.id, entry]));
  return NARRATIVE_FIELDS.map(({ field, title }) => {
    const lines = narrative[field].map((item, index) => {
      const sources = item.evidenceIds.flatMap((id) => { const found = evidence.get(id); return found ? [`${found.sourceName}，${publishedOn(found.publishedAt)} 發佈，${id}`] : []; });
      return `${field === 'summary' ? '' : field === 'observations' ? `${index + 1}. ` : '- '}${renderText(item.text, facts, currency, catalog)}${sources.length ? `〔證據：${sources.join('；')}〕` : ''}`;
    });
    return [`【${title}】`, ...(lines.length ? lines : ['（證據不足，本月沒有重點觀察。）'])].join('\n');
  }).join('\n\n');
}

/** 已核對並可逐項重新填值的正文；其他版本的正文金額固定為生成當時的港元。 */
const fillable = (facts: ReportFactsV2, currency: DisplayCurrency) => {
  const content = facts.narrative?.status === 'validated' ? facts.narrative.content : null;
  if (!content) return null;
  const catalog = buildFactCatalog(facts, currency);
  return NARRATIVE_FIELDS.some(({ field }) => content[field].some((entry) => entry.factIds.some((id) => !catalog.byId.has(id)))) ? null : content;
};
export const bodyFollowsCurrency = (facts: ReportFactsV2): boolean => fillable(facts, 'HKD') !== null;

/** 畫面及複製所用正文：已核對的正文按所選幣別填入數值；其他版本照錄已保存的文字。 */
export function reportBody(facts: ReportFactsV2 | undefined, saved: string, currency: DisplayCurrency): string {
  const content = facts ? fillable(facts, currency) : null;
  if (!facts || !content) return saved;
  const notice = saved.split('\n').filter((line) => line.startsWith('（系統提示：'));
  return [renderNarrative(content, facts, currency), ...notice].join('\n\n');
}
