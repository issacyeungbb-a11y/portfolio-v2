import type { ReportFactsV2 } from '../../types/reportV2';
import type { DecisionGrade } from '../../types/reportV2Phase2';
import type { ReportV2Line, ReportV2Section } from './present';
import { decimal, multiply, toFixedText } from './decimal.js';
import { criteria, weights, priorities } from './decisionQuality.js';

const questions = [
  '哪一項營運數據會推翻原來的投資理據？',
  '若沿用事前合理價，計入費用後是否仍有足夠空間？',
  '若增長放緩或股本攤薄，三至五年情境仍符合要求嗎？',
  '若把同一資產及基金內的重疊持倉合計，能否承受同步下跌？',
  '若嚴守原定價位或分批處理，會如何改變成本及錯失成交的風險？',
  '下次成交前，能否先記錄理由、失效條件及替代方案？',
  '短期反向操作有新證據支持嗎？若維持原倉，可省下多少費用？',
];

export function decisionSections(facts: ReportFactsV2): ReportV2Section[] {
  const d = facts.decisions, q = d?.quality;
  if (!d || !q?.ready || q.version !== 1) return [];
  const rows = q.rows;
  const full = rows.filter(r => r.total !== null).sort((a, b) => b.total! - a.total!);
  const title = (r: DecisionGrade) => {
    const t = d.trades[r.index];
    return `${t.basis!.day} ${t.side === 'buy' ? '買入' : '賣出'} ${t.ticker || t.name}（第 ${r.index + 1} 筆）`;
  };
  const reversals = rows.filter(r => r.reversal);
  const breaks = rows.filter(r => r.parts[4].points === 0);
  const long = rows.filter(r => r.parts[2].points !== null);
  const focus = (r: DecisionGrade) => {
    const options = priorities(r);
    const ai = r.prompt !== undefined && options.includes(r.prompt);
    return (ai ? '人工智能選出的覆核問題' : '覆核問題') + '｜' + questions[ai ? r.prompt! : options[0]];
  };
  const partial = q.omitted + q.invalid + q.uncertain > 0;
  const summary: ReportV2Line[] = [{
    key: 'coverage', label: '本月評估範圍', value: `${rows.length} 筆可檢討，${full.length} 筆有完整評分`,
    note: `按香港成交月份及估值截止時間。無效或待核對 ${q.invalid} 筆，超出明細上限 ${q.omitted} 筆，另有 ${q.uncertain} 筆日期不明。缺資料不算零分。`,
  }];
  if (rows.length) {
    const biggest = rows.filter(r => r.size !== null).sort((a, b) => Number(b.size) - Number(a.size))[0];
    const largestFee = [...rows].sort((a, b) => Number(b.cost) - Number(a.cost))[0];
    const percent = (v: string) => toFixedText(multiply(decimal(v), decimal(100)), 2) + '%';
    const best = full[0], last = full[full.length - 1];
    const comparable = !partial && full.length === rows.length && full.length >= 2 && best.total !== last.total;
    const ranked = (r: DecisionGrade) => full.filter(a => a.total === r.total);
    const rankLabel = (r: DecisionGrade) => `${title(r)} · ${r.total} 分${ranked(r).length > 1 ? '（並列共 ' + ranked(r).length + ' 筆）' : ''}`;
    summary.push(
      { key: 'best', label: '最符合計劃', value: comparable ? rankLabel(best) : '資料不全、少於兩筆或同分，不排名' },
      { key: 'review', label: '最值得反思', value: comparable ? rankLabel(last) : '逐筆查看下方覆核問題', ...(comparable ? { note: focus(last) } : {}) },
      ...(biggest ? [{ key: 'size', label: '相對期初淨資產最大一筆', value: title(biggest), note: '成交額佔 ' + percent(biggest.size!) + '，可比較分批操作對單次風險的影響。' }] : []),
      { key: 'cost', label: '最高單筆費率', value: percent(largestFee.cost), note: Number(largestFee.cost) > 0 ? title(largestFee) : '按已登記費用計算，零值可能包括漏填。' },
      { key: 'turnover', label: '交易頻率', value: `七日內反向操作 ${reversals.length} 筆`, note: '只比較本月同一資產的跨日買賣。分批調倉也可能出現，不能單憑次數判定過度交易。' },
      { key: 'limits', label: '追高或急售線索', value: `偏離計劃價位 ${breaks.length} 筆，欠價位 ${rows.filter(r => r.parts[4].points === null).length} 筆`, note: '只核對買高於上限或賣低於下限，不推斷動機或情緒。' },
      { key: 'horizon', label: '長期策略', value: `${long.length} 筆可核對，其中 ${long.filter(r => !r.parts[2].points).length} 筆方向與長期要求不符`,
        note: '買入須達到最低年回報，賣出則檢查繼續持有的情境回報是否不高於該要求。減倉避險可有其他考慮。' },
      { key: 'rules', label: '評分準則', value: '只衡量事前假設與執行是否一致，與後來升跌分開。',
        note: '六項按所列權重達標得分。紀律按理由及失效條件各佔五分。估值與情境為個人假設，不計未來股息、匯率或退出費用。風險僅衡量單筆規模，組合總風險見第六區。' });
  }
  const details = rows.map((r): ReportV2Section => ({
    key: 'decisionItem-' + r.index, title: title(r),
    lines: [{
      key: 'score', label: '決策質素', value: r.total === null ? `資料不足（可評 ${r.parts.filter(p => p.points !== null).length}／6 項）` : `${r.total}／100 分`,
      note: (r.reversal ? '七日內曾作反向交易。' : '') + focus(r),
    }, ...r.parts.map((p, i) => ({ key: 'part-' + i, label: criteria[i], value: p.points === null ? '未能評分' : `${p.points}／${weights[i]} 分`, note: p.note }))],
  }));
  return [{ key: 'decisionQuality', title: '當月交易決策質素評估', lines: summary }, ...details];
}
