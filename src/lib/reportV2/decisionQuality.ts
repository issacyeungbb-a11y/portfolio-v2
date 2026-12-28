import type { ReportFactsV2 } from '../../types/reportV2';
import type { DecisionGrade, DecisionQuality, TradeReview } from '../../types/reportV2Phase2';
import type { ResearchRecord } from '../../types/reportV2Phase4';
import { decimal, divide, multiply, ONE, parseDecimal, toFixedText, toText, ZERO } from './decimal.js';
import { instrumentKey } from './identity.js';
import { DAY_MS, hongKongMidnight, parseInstant } from './period.js';
import { researchProblems, scenarioValue } from './research.js';

export const criteria = ['基本因素', '成交估值', '三至五年潛力', '組合風險', '時機與資金', '投資紀律'];
export const weights = [25, 20, 20, 15, 10, 10];
const hundred = decimal(100);
const pct = (x: bigint) => toFixedText(multiply(x, hundred), 2) + '%';

/** 僅採用成交前已登記且已公布的同一資產研究。沒有公布時刻，待該日完結才採用。 */
function researchAt(trade: TradeReview, records: ResearchRecord[]) {
  const basis = trade.basis!;
  const candidates = records.flatMap(record => {
    if (record.assetType !== basis.assetType || record.currency !== trade.currency || instrumentKey(record) !== trade.key) return [];
    const saved = parseInstant(record.recordedAt);
    const day = hongKongMidnight(record.report.publishedAt);
    const published = parseInstant(record.report.publishedAt) ?? (day === null ? null : day + DAY_MS - 1);
    if (saved === null || published === null || saved >= basis.at || published > saved ||
        basis.at - published > 460 * DAY_MS) return [];
    return [{ record, saved, published }];
  }).sort((a, b) => b.published - a.published || b.saved - a.saved);
  const item = candidates[0]?.record;
  return item && !researchProblems(item).length ? item : null;
}

/** 不讀成交後表現、月末價格或後來的持倉。只有完整覆蓋六項才顯示百分制總分。 */
export function assessDecisions(facts: ReportFactsV2, records: ResearchRecord[]): DecisionQuality | undefined {
  const d = facts.decisions;
  if (!d?.quality) return;
  const opening = facts.balances.opening;
  const nav = opening?.complete ? parseDecimal(opening.netAssetsHKD) : null;
  const opened = parseInstant(opening?.valuationAt);
  const issues = new Set(facts.quality.issues.filter(i => i.code === 'possible_duplicate_trade').flatMap(i => i.recordIds ?? []));
  const entries = d.trades.flatMap((trade, index) =>
    trade.basis?.day.startsWith(facts.period.monthKey + '-') ? [{ trade, index }] : []);
  const rows: DecisionGrade[] = [];
  let invalid = d.quality.invalid;
  for (const { trade: t, index } of entries) {
    const b = t.basis!;
    const price = decimal(t.price), qty = decimal(t.quantity), fees = decimal(b.fees);
    const gross = multiply(price, qty);
    const buy = t.side === 'buy';
    const net = buy ? gross + fees : gross - fees;
    if (issues.has(t.tradeId) || gross <= ZERO || net <= ZERO || qty <= ZERO) { invalid++; continue; }
    const unit = divide(net, qty);
    if (unit <= ZERO) { invalid++; continue; }
    const before = t.rationale?.beforeTrade === true;
    const plan = before ? b.plan : null;
    const research = researchAt(t, records);
    const parts: DecisionGrade['parts'] = [];
    const add = (pass: boolean | null, note: string) =>
      parts.push({ points: pass === null ? null : pass ? weights[parts.length] : 0, note });
    if (plan?.metric && plan.actual && plan.required) {
      const high = plan.comparison === 'gte';
      const actual = decimal(plan.actual), required = decimal(plan.required);
      add(high ? actual >= required : actual <= required,
        `${plan.metric}現值 ${plan.actual}，事前條件為${high ? '至少' : '不高於'} ${plan.required}`);
    } else if (research) {
      const positive = research.view === 'opportunity';
      add(positive === buy, `成交前研究列為${positive ? '機會' : '轉弱'}，財報公布於 ${research.report.publishedAt}，只核對研究方向`);
    } else add(null, '欠成交前營運指標或有效研究');
    const netLabel = `每單位${buy ? '連費成本' : '扣費所得'} ${t.currency} ${toText(unit)}`;
    if (plan?.fair) {
      const fair = decimal(plan.fair);
      add(buy ? unit <= fair : unit >= fair, `${netLabel}，較事前合理價 ${plan.fair} 相差 ${pct(divide(unit, fair) - ONE)}`);
    } else add(null, netLabel + '，欠事前合理價');
    const years = plan?.future ? Number(plan.years) : research?.years;
    const future = plan?.future ? decimal(plan.future) : research ? scenarioValue(research, research.scenarios.base) : null;
    if (years && future !== null) {
      let minimum = unit;
      if (plan?.hurdle) for (let n = 0; n < years; n++) minimum = multiply(minimum, ONE + divide(decimal(plan.hurdle), hundred));
      add(plan?.hurdle ? (buy ? future >= minimum : future <= minimum) : null,
        `${years}年${plan?.future ? '計劃' : '研究基準'}情境價 ${t.currency} ${toText(future)}，相對成交淨價 ${pct(divide(future, unit) - ONE)}，${plan?.hurdle ? '每年要求 ' + plan.hurdle + '%' : '欠年回報要求'}`);
    } else add(null, '欠事前三至五年情境假設');
    const size = nav !== null && nav > ZERO && opened !== null && opened <= b.at ? divide(decimal(b.grossHKD), nav) : null;
    const cap = plan?.maxPercent;
    add(size !== null && cap ? multiply(size, hundred) <= decimal(cap) : null,
      size === null ? '期初淨資產未能核實' : `本筆${buy ? '增加' : '減少'}直接持倉的成交額相當於期初淨資產 ${pct(size)}，${cap ? '單筆上限 ' + cap + '%' : '欠單筆上限'}`);
    const cost = divide(fees, gross);
    add(plan?.limit ? (buy ? price <= decimal(plan.limit) : price >= decimal(plan.limit)) : null,
      `成交價 ${t.currency} ${t.price}，費用佔成交額 ${pct(cost)}，${plan?.limit ? (buy ? '買入上限 ' : '賣出下限 ') + plan.limit : '欠計劃價位'}`);
    parts.push(before && t.rationale?.reason.trim()
      ? { points: t.rationale.invalidation?.trim() ? 10 : 5, note: t.rationale.invalidation?.trim() ? '已預先記錄理由及失效條件' : '已有事前理由，欠失效條件' }
      : { points: null, note: !t.rationale ? '沒有事前計劃紀錄' : t.rationale.beforeTrade === false ? '事後補記，不作事前依據' : '無法證明理由在成交前已登記' });
    const reversal = entries.some(({ trade: other }) => other.key === t.key && other.side !== t.side &&
      !issues.has(other.tradeId) && other.basis!.at < b.at && b.at - other.basis!.at <= 7 * DAY_MS &&
      other.basis!.day !== b.day);
    rows.push({ index, parts, size: size === null ? null : toText(size), cost: toText(cost), reversal,
      total: parts.every(p => p.points !== null) ? parts.reduce((s, p) => s + p.points!, 0) : null });
  }
  return { ...d.quality, ready: true, rows, invalid };
}

/** 優先覆核未達項目，再看缺證項目。編號 6 代表短期反向成交。 */
export function priorities(row: DecisionGrade): number[] {
  const weak = row.parts.flatMap((p, i) => p.points !== null && p.points < weights[i] ? [i] : []);
  const unknown = row.parts.flatMap((p, i) => p.points === null ? [i] : []);
  const flags = [...weak, ...(row.reversal ? [6] : [])];
  return flags.length ? flags : unknown.length ? unknown : [0, 1, 2, 3, 4, 5];
}

/** 模型只能收到匿名序號及待覆核項目，不接收計劃、價格、代號或自由文字。 */
export function qualityPrompt(q?: DecisionQuality): string {
  if (!q?.rows.length) return '';
  return [
    '正文以外，請在同一物件附加 review 整數陣列。按以下匿名次序，為每宗決策選一個最值得反思的編號，只可選該列候選。優先檢查可能造成長期損失的假設，不評斷情緒，不以事後回報評分。',
    '按以下六項次序，合指符合計劃，查指未完全符合，問號表示資料不足。',
    criteria.concat('短期反向成交').map((label, i) => i + '=' + label).join('、'),
    ...q.rows.map((r, i) => `第${i + 1}宗 ${r.parts.map((p, j) => p.points === null ? '?' : p.points === weights[j] ? '合' : '查').join('')} 候選 ${priorities(r).join(',')}`),
  ].join('\n');
}

/** 只接受與每列對應的白名單選項。正文仍須獨立通過原有五欄核對。 */
export function splitReview(answer: string, q?: DecisionQuality): { body: string; choices?: number[] } {
  if (!q?.rows.length) return { body: answer };
  try {
    const value = JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
    if (!value || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, 'review')) return { body: answer };
    const { review, ...rest } = value;
    const ok = Array.isArray(review) && review.length === q.rows.length &&
      review.every((v, i) => Number.isInteger(v) && priorities(q.rows[i]).includes(v));
    return { body: JSON.stringify(rest), ...(ok ? { choices: review } : {}) };
  } catch { return { body: answer }; }
}
