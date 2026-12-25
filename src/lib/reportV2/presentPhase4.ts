import type { ReportFactsV2 } from '../../types/reportV2';
import type { ActionStatus, AttemptOutcome, EvidenceItem, MacroScope, ReportV2Narrative, ResearchBasis, ResearchResult, ScenarioName, TrackedAction } from '../../types/reportV2Phase4';
import type { ReportSettingsView } from '../../types/reportV2Settings';
import type { ReportV2Line, ReportV2Section } from './present';
import type { PresentTools } from './presentPhase2';
import { assetLabel } from './presentPhase2.js';
import { decimal, multiply, parseDecimal, roundTo, toFixedText, toText } from './decimal.js';
import { parseInstant, toHongKongIso } from './period.js';

/** 第四階段的顯示文字。畫面、複製及模型輸入共用。 */
export const phase4ReasonLabels: Record<string, string> = {
  macro_no_source: '沒有啟用或可用的來源', macro_empty: '來源沒有截止前已公佈的資料', macro_quota: '來源已達配額上限', macro_temporary: '來源暫時失敗，重試後仍未取得', macro_failed: '來源未能提供資料', macro_budget: '超出時間預算',
  invalid: '內容或來源連結無效', publication_unknown: '沒有發佈時間', publication_uncertain: '只有發佈日期，未能證明在截止前已公佈', before_month: '在報告月份之前已公佈', published_after_retrieval: '所列發佈時間晚於擷取時間',
  research_crypto_basis: '數碼資產不可套用盈利倍數，須以供應、需求及使用量分析', research_equity_basis: '網絡價值只適用於數碼資產', research_crypto_metrics: '欠缺供應、需求及使用量指標', research_loss_making: '估值基礎為零或負數，須改用其他指標並說明理由',
  research_basis_reason: '沒有說明選用該估值指標的理由', research_metrics_missing: '欠缺核心營運指標', research_catalyst_missing: '欠缺催化因素', research_counter_missing: '欠缺反證', research_scenario_missing: '三個情境的假設不完整或無效', research_scenario_order: '悲觀、基準及樂觀情境的次序矛盾',
  research_not_held: '期末沒有持有', research_not_published: '截止前未能證明財報已公佈', research_report_stale: '最新財報已超過十五個月', research_price_missing: '期末價格或估值不完整', research_limit: '已超出每類三項的上限',
  invalid_structure: '結構不符', unknown_fact: '引用不存在的事實編號', fact_not_listed: '事實編號沒有列明', unknown_evidence: '引用不存在的證據', evidence_after_cutoff: '引用截止後才公佈的資料', evidence_not_listed: '證據編號沒有列明', unapproved_number: '自行填寫數字',
  unverified_result: '損益未核實卻作盈虧判斷', unavailable_benchmark: '沒有基準差距卻作比較', contradicts_fact: '說法與系統數字相反', contradicts_status: '說法與系統狀態矛盾', threshold_rewritten: '改寫已核准門檻', trading_instruction: '含有交易指令',
  macro_without_evidence: '沒有證據的市場歸因', observation_without_support: '觀察沒有事實或證據支持', fact_purpose_mismatch: '數值用途與敘述不符', evidence_mismatch: '證據內容與結論不符', level_without_threshold: '沒有已觸發的警戒線卻判定偏高', claim_not_verifiable: '說法不在可核實的範圍', model_timeout: '模型回應逾時', model_failed: '模型未能完成回應',
  model_quota: '模型額度不足或已達使用上限', model_busy: '模型服務繁忙或暫時中斷', model_auth: '模型存取憑證無效或沒有權限', model_request_rejected: '模型不接受這次請求', model_refused: '模型拒絕回答',
  model_empty: '模型沒有回傳內容', model_incomplete: '模型回應未完成', model_unreachable: '未能連接模型服務', model_not_configured: '未設定模型服務', model_disabled: '沒有啟用模型正文，只提供系統計算結果',
};
const reason = (code: string) => phase4ReasonLabels[code] ?? code;
export const scopeLabels: Record<MacroScope, string> = { rates_growth: '利率、通脹及增長', fx_flows: '美元與資金流', ai: '人工智能產業', crypto: '加密市場' };
const outcomeLabels: Record<AttemptOutcome, string> = { ok: '已取得', empty: '沒有合用資料', temporary: '暫時失敗', quota: '已達配額上限', failed: '失敗', budget: '超出時間預算' };
export const actionStatusLabels: Record<ActionStatus, string> = { pending: '待觸發', triggered: '已觸發', handled: '已處理', expired: '已失效', insufficient: '資料不足' };
const basisLabels: Record<EvidenceItem['publicationBasis'], string> = {
  stated_time: '', stated_date: '來源只列日期', release_schedule: '按官方發佈時間表保守推算', vintage_date: '按官方歷史版本查證', internal_record: '系統內已保存的紀錄',
};
export const researchBasisLabels: Record<ResearchBasis, string> = { earnings: '每股盈利倍數', cash_flow: '每股自由現金流倍數', revenue: '每股收入倍數', network_value: '網絡價值除以供應量' };
export const scenarioLabels: Record<ScenarioName, string> = { bear: '悲觀', base: '基準', bull: '樂觀' };
const labelNames: Record<ResearchResult['labels'][number], string> = { valuation_gap: '估值落差候選', largest_catalyst: '最大催化因素', largest_permanent_loss: '最大永久損失風險' };

const time = (value: string) => { const at = parseInstant(value); return at === null ? value : toHongKongIso(at).slice(0, 16).replace('T', ' '); };
const percent = (value: string | null, sign = false) => { const parsed = parseDecimal(value); return parsed === null ? '不詳' : `${toFixedText(multiply(parsed, decimal(100)), 2, { sign })}%`; };
const amount = (value: string | null, unit: string | null) => (value === null ? '沒有數值' : `${value}${unit ? (unit === '%' ? '%' : ` ${unit}`) : ''}`);
const price = (value: string, currency: string) => { const parsed = decimal(value); return `${currency} ${toFixedText(parsed, 2) === '0.00' && parsed !== 0n ? toText(roundTo(parsed, 8)) : toFixedText(parsed, 2)}`; };
const named = (names: string[]) => (names.length ? `對應持倉：${names.slice(0, 6).join('、')}${names.length > 6 ? `等 ${names.length} 項` : ''}` : '沒有相應持倉');

function evidenceLine(entry: EvidenceItem, tools: PresentTools): ReportV2Line {
  return {
    key: entry.id, label: `${entry.title}${entry.period && !entry.title.includes(entry.period) ? `（${entry.period}）` : ''}`, value: entry.value === null ? '已公佈' : amount(entry.value, entry.unit), ...(entry.sourceUrl ? { href: entry.sourceUrl } : {}),
    note: tools.join(`證據 ${entry.id}`, entry.previous === null ? '' : `前值 ${amount(entry.previous, entry.unit)}`, `發佈 ${time(entry.publishedAt)}${basisLabels[entry.publicationBasis] ? `（${basisLabels[entry.publicationBasis]}）` : ''}`,
      `來源：${entry.sourceName}`, `擷取 ${time(entry.retrievedAt)}`, entry.scope === 'company' ? '' : named(entry.holdings)),
  };
}

/**
 * 本月顯示及引用所用的文字。原文可能載有已失效的門檻，只供追溯；警戒線一律採用本月有效的門檻，
 * 較早保存而沒有 currentText 的月報亦按已保存的有效門檻改寫。
 */
export function actionText(entry: Pick<TrackedAction, 'kind' | 'text' | 'currentText' | 'threshold'>): string {
  if (entry.currentText !== undefined) return entry.currentText;
  const split = entry.text.indexOf('：');
  return entry.kind === 'rule' && entry.threshold && split > 0 ? `${entry.text.slice(0, split)}：${entry.threshold.text}` : entry.text;
}

function actionLine(entry: TrackedAction, index: number, tools: PresentTools): ReportV2Line {
  const change = entry.thresholdChange;
  return {
    key: entry.id, value: actionStatusLabels[entry.status],
    // 使用者自行輸入的文字只在明細顯示，不送往模型。
    label: entry.kind === 'user' ? `使用者跟進項目 ${index + 1}` : actionText(entry),
    note: tools.join(
      entry.observed === null ? '' : `觀察值 ${entry.observed}`, entry.threshold ? `門檻 ${entry.threshold.text}，第 ${entry.threshold.version} 版，${entry.threshold.effectiveFrom} 起生效` : '沒有已核准門檻',
      change ? `已批准變更：由第 ${change.from.version} 版 ${change.from.text} 改為第 ${change.to.version} 版 ${change.to.text}` : '', entry.dueDate ? `期限 ${entry.dueDate}` : '',
      ['handled', 'expired'].includes(entry.status) || (entry.kind === 'rule' && entry.status === 'pending') ? '' : `連續 ${entry.months} 個月未解決，始於 ${entry.firstMonth}`, entry.blocker ? `阻礙：${entry.blocker}` : '', entry.outcome ? `結果：${entry.outcome}` : '',
      entry.confirmation && entry.confirmation.status !== entry.status ? `使用者已註明${actionStatusLabels[entry.confirmation.status]}，系統狀態仍按觀察值判定` : '',
      entry.evidence.length ? `證據 ${entry.evidence.join('、')}` : ''),
  };
}

function researchLines(entry: ResearchResult, tools: PresentTools): ReportV2Line[] {
  const { record } = entry;
  return [
    { key: entry.ticker, label: assetLabel(entry), value: entry.labels.length ? entry.labels.map((label) => labelNames[label]).join('、') : entry.view === 'opportunity' ? '值得深入研究' : '投資假設轉弱',
      note: tools.join(`期末價格 ${price(entry.price, entry.currency)}`, `持倉 ${tools.money(entry.valueHKD)}`, `${record.basis === 'network_value' ? '最新資料' : '最新財報'} ${record.report.period}，${time(record.report.publishedAt)} 公佈，證據 ${entry.evidenceId}`,
        `核心指標 ${record.metrics.map((metric) => `${metric.name} ${amount(metric.value, metric.unit)}${metric.previous === null ? '' : `（前值 ${amount(metric.previous, metric.unit)}）`}`).join('、')}`,
        `估值方法：${researchBasisLabels[record.basis]}`, entry.perUnit === null ? '' : `每股基礎 ${price(entry.perUnit, entry.currency)}`) },
    ...entry.scenarios.map((scenario) => {
      const assumption = record.scenarios[scenario.name];
      return { key: `${entry.ticker}-${scenario.name}`, label: `${entry.ticker} ${scenarioLabels[scenario.name]}情境（${record.years} 年後）`, value: `${price(scenario.valuePerUnit, entry.currency)}`,
        note: tools.join(`較期末價格 ${percent(scenario.difference, true)}`, `按持倉計 ${tools.money(scenario.impactHKD, true)}`, record.basis === 'network_value' ? `假設網絡價值 ${grouped(assumption.networkValue)}、供應量 ${grouped(assumption.supply)}`
          : `假設每年增長 ${percent(assumption.growth, true)}、倍數 ${assumption.multiple}、股數每年變動 ${percent(assumption.dilution, true)}`, '只屬使用者假設，並非預測') };
    }),
  ];
}

const grouped = (value: string | null) => (value ?? '').replace(/^-?\d+/, (digits) => digits.replace(/\B(?=(?:\d{3})+$)/g, ','));
/** 正文前的摘要，可供模型使用；不含使用者自行輸入的理由及備註。 */
export function buildPhase4Sections(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { evidence, research, actions } = facts;
  const sections: ReportV2Section[] = [];
  if (evidence) {
    const rejected = Object.entries(evidence.rejected);
    sections.push({ key: 'macro', title: '宏觀證據（只限截止前已公佈）', lines: [
      { key: 'range', label: '搜尋範圍', value: `${time(evidence.startAt)} 至 ${time(evidence.cutoffAt)} 前`, note: '按首次公開時間篩選，不按統計所屬期' },
      ...evidence.scopes.map((entry) => ({ key: `scope-${entry.scope}`, label: scopeLabels[entry.scope], value: entry.status === 'available' ? '已取得' : '資料缺失', note: entry.status === 'available' ? undefined : `${entry.reasons.map(reason).join('；')}；不作相關市場歸因` })),
      ...evidence.items.filter((entry) => entry.scope !== 'company').map((entry) => evidenceLine(entry, tools)),
      { key: 'attempts', label: '來源及重試紀錄', value: `共 ${evidence.attempts.length} 次`, note: tools.join(evidence.attempts.map((entry) => `${entry.source}（${entry.role === 'primary' ? '主來源' : '備援'}）第 ${entry.attempt} 次：${outcomeLabels[entry.outcome]}`).join('、'),
        rejected.length ? `不採用 ${rejected.map(([code, count]) => `${reason(code)} ${count} 項`).join('、')}` : '') },
    ] });
    const company = evidence.items.filter((entry) => entry.scope === 'company');
    if (company.length) sections.push({ key: 'company', title: '公司及資產證據', lines: company.map((entry) => evidenceLine(entry, tools)) });
  }
  if (research) {
    const listed = [...research.opportunities, ...research.weakening];
    sections.push({ key: 'research', title: '機會研究', lines: listed.length ? listed.flatMap((entry) => researchLines(entry, tools))
      : [{ key: 'none', label: '合資格項目', value: '沒有', note: '證據不足時不勉強列出；須先有當時可知的財報、三個情境、催化因素及反證' }] });
  }
  if (actions) {
    sections.push({ key: 'tracking', title: '上月追蹤及跟進項目', lines: [
      { key: 'history', label: '上月紀錄', value: { available: '已承接', missing: '沒有上月月報', not_saved: '歷史未保存' }[actions.history], note: tools.join(actions.previousReportId ?? '', actions.history === 'available' ? '' : '不以目前持倉補寫上月建議') },
      ...actions.items.map((entry, index) => actionLine(entry, index, tools)),
    ] });
  }
  return sections;
}

export function narrativeStatusText(narrative: ReportV2Narrative | null | undefined): string | null {
  if (!narrative || narrative.status === 'validated' || narrative.status === 'plain') return null;
  return `正文暫未生成：${[...new Set(narrative.problems)].map(reason).join('；')}。已核對的數字不受影響，可稍後重新生成。`;
}

/** 事後補充、催化因素及反證、使用者註明的結果、門檻理由及版本差異；不送往模型。 */
export function buildPhase4Details(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { evidence, research, actions, changes } = facts;
  const section = (key: string, title: string, lines: ReportV2Line[]): ReportV2Section[] => (lines.length ? [{ key, title, lines }] : []);
  const listed = research ? [...research.opportunities, ...research.weakening] : [];
  return [
    ...section('supplements', '事後補充（截止後才公佈，不可用作解釋當時決定）', (evidence?.supplements ?? []).map((entry) => evidenceLine(entry, tools))),
    ...section('researchNotes', '研究理據', listed.flatMap((entry) => [
      { key: `${entry.ticker}-catalyst`, label: `${entry.ticker} 催化因素`, value: entry.record.catalysts.join('；') },
      { key: `${entry.ticker}-counter`, label: `${entry.ticker} 反證`, value: entry.record.counterEvidence.join('；'),
        note: tools.join(entry.record.basisReason ? `選用${researchBasisLabels[entry.record.basis]}的理由：${entry.record.basisReason}` : '', `登記時間 ${time(entry.record.recordedAt)}`, evidence && parseInstant(entry.record.recordedAt)! >= parseInstant(evidence.cutoffAt)! ? '假設在報告月份之後才登記' : '') },
    ])),
    ...section('researchExcluded', '未列入的研究紀錄', (research?.excluded ?? []).map((entry, index) => ({ key: `${entry.ticker}-${index}`, label: entry.ticker, value: '不列入', note: entry.reasons.map(reason).join('；') }))),
    ...section('trackingNotes', '跟進項目的理由及註明', (actions?.items ?? []).flatMap((entry, index) => {
      const note = tools.join(actionText(entry) === entry.text ? '' : `首次列出時原文：${entry.text}`, entry.threshold ? `門檻理由：${entry.threshold.reason}` : '', entry.thresholdChange ? `變更日期 ${entry.thresholdChange.to.effectiveFrom}` : '', entry.release ? `解除條件：${entry.release}` : '',
        entry.confirmation ? `使用者於 ${time(entry.confirmation.recordedAt)} 註明${actionStatusLabels[entry.confirmation.status]}：${entry.confirmation.outcome}${entry.confirmation.evidence ? `（證據：${entry.confirmation.evidence}）` : ''}` : '');
      return note || entry.kind === 'user' ? [{ key: entry.id, label: entry.kind === 'user' ? `使用者跟進項目 ${index + 1}：${entry.text}` : actionText(entry), value: actionStatusLabels[entry.status], note }] : [];
    })),
    ...section('changes', changes ? `與第 ${changes.previousRevision} 版的差異` : '', !changes ? [] : [
      { key: 'reason', label: '建立新版本的原因', value: changes.reasons.join('；'), note: `上一版 ${changes.previousId}` },
      ...changes.lines.map((line) => ({ key: line.id, label: line.label, value: line.after, note: `上一版：${line.before}` })),
      ...(changes.omitted ? [{ key: 'omitted', label: '其餘差異', value: `另有 ${changes.omitted} 項`, note: '可開啟上一版逐項核對' }] : []),
    ]),
  ];
}

/** 設定畫面所列的跟進項目；警戒線有衝突時附上月報現行有效的門檻及原因。 */
export const trackedForSettings = (facts: ReportFactsV2 | null | undefined): ReportSettingsView['tracked'] => (facts?.actions?.items ?? []).map((entry) => ({
  id: entry.id, kind: entry.kind, text: actionText(entry), status: entry.status,
  ...(facts!.risk?.rules.some((rule) => rule.conflict && entry.id === `rule:${rule.ruleId}`) ? { conflict: entry.blocker! } : {}),
}));
