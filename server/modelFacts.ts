import { createModelIdentity, type ModelIdentity, type ModelInstrument, type NamedListing } from './modelIdentity.js';
import { buildFactCatalog, TOKEN } from '../src/lib/reportV2/narrative.js';
import type { ReportFactsV2 } from '../src/types/reportV2';
import type { Narrative, NarrativeField } from '../src/types/reportV2Phase4';

/**
 * 月報 2.0 交給分析模型的事實資料。
 * 只複製已計好的事實並替換識別文字，不會重新計算；段落及項目的次序與原本完全相同，因此可按位置對應編號。
 */
export interface ModelFacts {
  facts: ReportFactsV2;
  identity: ModelIdentity;
  /** 把已通過核對的正文換回原有名稱及編號，供系統內保存及顯示。 */
  restore(narrative: Narrative): Narrative;
}

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const NUMERIC = /^[-+]?[\d.,]+$/;
/** 固定選項及摘要，不含使用者文字，照原值保留。 */
const FIXED_KEYS = new Set(['status', 'severity', 'area', 'code', 'kind', 'currency', 'assetType', 'inputDigest', 'contextDigest', 'algorithmVersion', 'monthKey', 'scope', 'theme', 'origin', 'level']);

function collectInstruments(value: unknown, found: ModelInstrument[] = []): ModelInstrument[] {
  if (Array.isArray(value)) value.forEach((entry) => collectInstruments(entry, found));
  else if (isRecord(value)) {
    if (typeof value.ticker === 'string') found.push(instrumentOf(value));
    Object.values(value).forEach((entry) => collectInstruments(entry, found));
  }
  return found;
}
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const instrumentOf = (value: Fields): ModelInstrument => ({ ticker: text(value.ticker), name: text(value.name), assetType: text(value.assetType), currency: text(value.currency) });

/** 常用營運指標及單位可照錄；其他由使用者自行填寫的字眼改用中性標籤。 */
const COMMON_METRICS = new Set(['收入', '營收', '營業額', '毛利率', '營業利潤', '營業利潤率', '淨利潤', '淨利率', '純利', '每股盈利', '每股收入', '自由現金流', '營運現金流', '資本開支', '收入增長', '盈利增長', '同店銷售', '訂單', '積壓訂單',
  '活躍用戶', '用戶數目', '供應量', '流通量', '最大供應量', '質押量', '質押比率', '交易量', '鏈上交易量', '活躍地址', '總鎖倉價值', '網絡費用', '手續費收入', '通脹率', '使用量', '需求']);
const COMMON_UNIT = /^(?:%|％|(?:百|千|萬|億|百萬|十億)?(?:美元|港元|日圓|人民幣|歐元|股|枚|個|人|倍|USD|HKD|JPY|CNY|EUR|GBP|ETH|BTC)?)$/;
const COMMON_PERIOD = /^[\d\s年月日季度第一二三四上下半全財至\-–/.QHFY]+$/i;

function neutralise(facts: ReportFactsV2, identity: ModelIdentity): void {
  for (const issue of facts.quality.issues) delete issue.accountSource;
  for (const cause of facts.attribution?.unallocatedCauses ?? []) delete cause.accountSource;
  for (const scenario of facts.stress?.scenarios ?? []) if (scenario.origin === 'user') scenario.name = identity.neutral('自訂情境', scenario.name);
  if (facts.risk) {
    for (const position of facts.risk.collateral.positions) position.mode = null;
    for (const loan of facts.risk.defence.loans) loan.name = '借貸';
    facts.risk.defence.policy.reason = null;
    for (const rule of facts.risk.rules) { rule.reason = ''; rule.release = ''; }
  }
  const period = (value: string) => (COMMON_PERIOD.test(value.trim()) ? value : identity.neutral('所填期間', value));
  for (const entry of [...(facts.research?.opportunities ?? []), ...(facts.research?.weakening ?? [])]) {
    const { record } = entry;
    record.report = { ...record.report, period: period(record.report.period), source: '使用者登記', url: null };
    record.metrics = record.metrics.map((metric) => ({ ...metric, name: COMMON_METRICS.has(metric.name.trim()) ? metric.name : identity.neutral('營運指標', metric.name), unit: metric.unit !== null && COMMON_UNIT.test(metric.unit.trim()) ? metric.unit : null }));
    record.catalysts = []; record.counterEvidence = []; record.basisReason = null;
  }
  for (const item of facts.evidence?.items ?? []) {
    if (item.scope !== 'company') continue;
    // 標題由「資產名稱：期間」組成；兩者均由使用者填寫。
    if (item.period) {
      const safe = period(item.period);
      if (item.title.endsWith(item.period)) item.title = `${item.title.slice(0, -item.period.length)}${safe}`;
      item.period = safe;
    }
    item.sourceName = '使用者登記'; item.sourceUrl = null;
  }
  for (const action of facts.actions?.items ?? []) {
    if (action.kind === 'user') { action.text = '使用者跟進項目'; delete action.currentText; }
    action.confirmation = action.confirmation && { ...action.confirmation, outcome: '', evidence: null };
    if (action.threshold) action.threshold.reason = '';
    action.release = null;
  }
  // 逐宗交易的理由及流水備註不屬分析所需資料。
  if (facts.decisions) {
    delete facts.decisions.quality;
    facts.decisions.trades = facts.decisions.trades.map(({ basis, ...trade }) => ({ ...trade, rationale: null, counterEvidence: [], improvements: [] }));
  }
}

export function buildModelFacts(source: ReportFactsV2, listings: NamedListing[]): ModelFacts {
  // 持倉最先登記，令標籤次序與主要持倉一致。
  const identity = createModelIdentity([...source.holdings, ...collectInstruments(source)], listings);
  const walk = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return FIXED_KEYS.has(key) || NUMERIC.test(value) ? value : identity.scrub(value);
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
    if (!isRecord(value)) return value;
    const copy: Fields = {};
    for (const [name, entry] of Object.entries(value)) copy[name] = walk(entry, name);
    if (typeof value.ticker === 'string') {
      const label = identity.identify(instrumentOf(value));
      copy.ticker = label;
      if ('name' in value) copy.name = label;
    }
    return copy;
  };
  const draft = structuredClone(source);
  neutralise(draft, identity);
  const facts = walk(draft) as ReportFactsV2;

  const flat = (entry: ReportFactsV2) => [...buildFactCatalog(entry, 'HKD').byId.keys()];
  const [own, original] = [flat(facts), flat(source)];
  const evidence = new Map((facts.evidence?.items ?? []).map((item, index) => [item.id, source.evidence!.items[index].id]));
  if (own.length !== original.length) throw new Error('交給分析模型的事實資料與原有資料的項目數不符。');
  const ids = new Map(own.map((id, index) => [id, original[index]]));
  const restoreText = (value: string) => {
    let result = '';
    let last = 0;
    for (const match of value.matchAll(TOKEN)) {
      result += identity.restore(value.slice(last, match.index)) + match[0].replace(match[1], () => ids.get(match[1].trim()) ?? match[1]);
      last = match.index + match[0].length;
    }
    return result + identity.restore(value.slice(last));
  };
  return {
    facts, identity,
    restore: (narrative) => Object.fromEntries(Object.entries(narrative).map(([field, items]) => [field, items.map((item) => ({
      text: restoreText(item.text), factIds: item.factIds.map((id) => ids.get(id) ?? id), evidenceIds: item.evidenceIds.map((id) => evidence.get(id) ?? id),
    }))])) as Record<NarrativeField, Narrative[NarrativeField]>,
  };
}
