import type { ReportFactsV2 } from '../../types/reportV2';
import type { ReportV2Narrative } from '../../types/reportV2Phase4';
import { buildLimitations, buildReportSections, describeReason, formatRatio } from './present.js';

const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密貨幣', cash: '現金' };

/** 模型未能提供合格正文時使用：只列系統計算結果並註明原因，不作任何判讀。 */
export function buildDataOnlyReport(facts: ReportFactsV2, narrative?: Pick<ReportV2Narrative, 'status' | 'problems'>): string {
  const rejected = narrative?.status === 'rejected';
  const cause = narrative?.problems.length ? narrative.problems.map(describeReason).join('、') : '分析模型未能及時回應';
  const limitations = buildLimitations(facts);
  const section = (key: string) => buildReportSections(facts, 'HKD').find((entry) => entry.key === key)?.lines
    .map((line) => `- ${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}`) ?? [];
  return [
    '【本月一句總結】', rejected ? `暫未生成：模型輸出未能通過核對（${cause}），本報告只列出系統計算結果，不含判讀。` : `${cause}，本報告只列出系統計算結果，不含判讀。`, '',
    '【本月資產變化摘要】', ...section('balances'), ...section('performance'), ...section('attribution'), ...section('contributors'), ...section('benchmarks'), '',
    '【組合健康檢查】', ...facts.allocation.map((slice) => `- ${typeLabels[slice.assetType] ?? slice.assetType}：佔正值資產 ${formatRatio(slice.share, {})}`), ...['riskThemes', 'stress', 'defence', 'collateral', 'riskRules', 'flows'].flatMap(section), '',
    '【三個重點觀察】', rejected ? '（暫未生成。輸出未能通過核對，暫不提供。）' : '（暫未生成。模型未完成，暫不提供。）', '',
    '【下月行動建議】', ...(limitations.length ? limitations.map((line) => `- 必須跟進：${line}`) : ['- 必須跟進：稍後重新生成完整報告。']),
  ].join('\n');
}
