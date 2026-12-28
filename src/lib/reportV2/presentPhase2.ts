import { decisionSections } from './decisionPresentation.js';
import type { ReportFactsV2 } from '../../types/reportV2';
import type { AssetTradeStatus, AttributionLineKey, PolicyComponentKey, ReportV2PolicyBenchmark, RebalanceFrequency, TrackingResult } from '../../types/reportV2Phase2';
import type { ReportV2Section } from './present';
import { decimal, multiply, parseDecimal, toFixedText } from './decimal.js';

/** 名稱與代號相同時只寫一次。 */
export const assetLabel = ({ name, ticker }: { name: string; ticker: string }) => (name === ticker || !ticker ? name : `${name}（${ticker}）`);

/** 第二階段的顯示文字。原因碼對照表併入 present.ts，畫面、複製、匯出及模型輸入均由此取用。 */
export const phase2ReasonLabels: Record<string, string> = {
  quantity_mismatch: '成交紀錄與兩端持有數量不符',
  sold_more_than_held: '賣出數量多於已知持有數量',
  trade_recorded_late: '部分成交在快照之後才補登',
  trade_timing_unknown: '成交與快照同日而沒有成交時間，未能判斷是否屬於本期',
  trade_duplicate_conflict: '同一宗成交有兩份內容不同的副本',
  trade_invalid: '成交數量或價格無效',
  trade_date_missing: '成交沒有有效日期',
  trade_time_invalid: '成交時間無效',
  trade_fee_missing: '成交費用不詳',
  trade_fx_missing: '缺少交易日匯率',
  settlement_amount_missing: '結算金額不詳',
  move_invalid: '持倉變動紀錄無效',
  manual_adjustment: '持倉曾以人手更正數量，並非成交',
  position_added_without_trade: '新增持倉沒有對應的買入紀錄',
  internal_transfer_unpaired: '內部移倉只有單邊紀錄或仍在途中',
  transfer_value_missing: '實物轉入或轉出沒有當時價值',
  split_ratio_missing: '拆股比率不詳',
  short_position: '持有數量為負數，暫不支援逐筆拆分',
  endpoint_value_missing: '期初或期末未能估值',
  possible_split: '數量與單價反向變動，可能有未登記的拆股或合股',
  some_assets_unresolved: '部分資產未能歸因，不包括在內',
  movement_timing_unknown: '部分收益或費用與快照同日，未能確定所屬期間',
  timing_resolved_by_quantity: '同日成交按持有數量的唯一吻合結果歸期',
  transfer_carries_basis: '內部移倉沿用原有批次的基準，兩邊同額抵銷',
  asset_unresolved: '未能歸因的資產',
  balance_unreconciled: '現金或借貸結餘與紀錄不符（可能包括未登記的利息、費用、資金或成交）',
  settlement_rate_difference: '結算戶口採用的匯率與交易日匯率不同',
  settlement_amount_difference: '結算金額與成交額及費用不符',
  valuation_adjustment: '估值調整紀錄',
  unidentified: '來源不明',
  benchmark_not_provided: '沒有基準資料',
  benchmark_price_missing: '基準在期初、期末或資金進出當日缺價',
  benchmark_time_mismatch: '基準報價時間與估值時間相差過遠',
  benchmark_close_earlier: '組合包含基準收市後的即市價，基準只有較早收市價，時間不同，不計算差距',
  portfolio_price_time_unknown: '組合部分報價時間不詳，未能確認與基準同時，不計算差距',
  portfolio_price_time_mismatch: '組合部分報價與估值時間不符，不計算差距',
  hold_price_earlier: '已清倉資產只有較早價格，與組合估值時間不同，不計算差距',
  benchmark_fx_missing: '缺少基準換算匯率',
  price_index_not_allowed: '只有價格指數，不包括股息，不可代替總回報',
  benchmark_kind_invalid: '基準類型不符',
  proxy_not_adjusted: '基金價格未證明已計入派息及拆股',
  portfolio_return_unavailable: '組合回報未能核實，不計算差距',
  fund_proxy: '以經分派調整的基金作代理，回報已扣除基金費用，並非指數本身',
  fallback_source: '首選來源不可用，已改用後備來源',
  same_flows_applied: '組合只能以修正迪茨估算，基準已套用相同日期及金額的資金進出',
  policy_not_configured: '尚未設定政策組合權重，系統不會代為假設',
  policy_not_in_effect: '沒有在期初之前已確認並生效的政策版本，不可追溯套用',
  policy_changed_in_period: '政策在期內更改，不作單一比較',
  policy_weights_invalid: '政策權重無效或合計不是百分之一百',
  policy_components_invalid: '政策成分重複或不受支援',
  policy_rebalance_invalid: '政策再平衡頻率無效',
  policy_date_invalid: '政策日期無效',
  policy_component_missing: '政策成分缺少總回報數據',
  policy_cash_without_interest: '政策內的現金不計利息',
  trades_incomplete: '部分資產的成交紀錄不全',
  corporate_actions_unknown: '未能確認期內有否派息或拆股',
  hold_price_missing: '已清倉資產缺少期末價格',
  hold_fx_missing: '缺少期末匯率',
  hold_cash_insufficient: '不買賣的話，原有現金不足以支付提款或費用；不假設新增借款',
  hold_position_insufficient: '不買賣的話，原有持倉不足以支付轉出',
  no_trades_in_period: '期內沒有買賣，實際組合即為原倉',
  hold_dividend_by_ex_date: '派息差別按除息日計算，未扣稅',
  unallocated_in_both: '歸因的未分配項同時存在於兩邊，不影響差額',
  price_missing: '到期當日缺少價格',
  fx_missing: '到期當日缺少匯率',
  switch_trades_invalid: '連結的成交不存在、無效或買賣方向不符',
  switch_trades_reused: '同一宗成交被連結多於一次',
  switch_order_invalid: '買入早於賣出，兩邊起始金額不同',
};

const lineLabels: Record<AttributionLineKey, string> = {
  original: '原有持倉', added: '增持批次', reduced: '減持部分', closed: '清倉部分', fx: '匯率影響', dividend: '股息', interest: '利息', fees: '費用及稅項',
  income_unclassified: '收益（未註明股息或利息）', rewards: '質押及其他實物收益',
};
const partLabels: Record<string, string> = { assets: '資產', cash: '現金', borrowing: '借貸', trades: '買賣', records: '其他費用', transfers: '內部轉帳' };
const statusLabels: Record<AssetTradeStatus, string> = {
  held: '持有不變', new: '新買入', added: '增持', reduced: '減持', closed: '已清倉', round_trip: '期內買入並清倉', distribution_only: '只有派息',
};
export const assetStatusLabel = (status: AssetTradeStatus) => statusLabels[status];
export const componentLabels: Record<PolicyComponentKey, string> = {
  sp500: '標普500（總回報）', nasdaq100: '納斯達克100（總回報）', bitcoin: '比特幣現貨', cash_hkd: '港元現金', cash_usd: '美元現金',
};
export const rebalanceLabels: Record<RebalanceFrequency, string> = { none: '不作再平衡', monthly: '每月', quarterly: '每季', yearly: '每年' };
const kindLabels: Record<string, string> = { total_return_index: '總回報指數', adjusted_fund_proxy: '基金代理', spot: '現貨', price_index: '價格指數' };
const attributionStatusLabels = { reconciled: '已與組合總損益核對，沒有未分配項', partial: '已與組合總損益核對，另有未分配項', not_reconciled: '組合總損益未能核實，暫不提供歸因' };

export const formatPoints = (value: string | null) => {
  const parsed = parseDecimal(value);
  return parsed === null ? '不提供' : `${toFixedText(multiply(parsed, decimal(100)), 2, { sign: true })} 個百分點`;
};

export interface PresentTools {
  money: (value: string | null | undefined, sign?: boolean) => string;
  ratio: (value: string | null | undefined) => string;
  reasons: (codes: string[]) => string;
  account: (source: string) => string;
  join: (...notes: Array<string | null | undefined>) => string | undefined;
  residual: (total: string | null | undefined, parts: Array<[string | null | undefined, 1 | -1]>) => string;
}

/** 政策權重及再平衡方式；月報與版本差異共用。 */
export const policyWeights = (policy: ReportV2PolicyBenchmark, dates = false) =>
  `${policy.components.map((entry) => `${componentLabels[entry.key]} ${toFixedText(multiply(decimal(entry.weight), decimal(100)), 2)}%${dates && entry.startDate ? `（${entry.startDate} 至 ${entry.endDate}）` : ''}`).join('、')}，再平衡：${policy.rebalance ? rebalanceLabels[policy.rebalance] : '不詳'}`;

/** 正文前的摘要段落：歸因、首三項貢獻及拖累、比較基準、操作成績。 */
export function buildPhase2Sections(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { attribution, benchmarks, decisions } = facts;
  if (!attribution || !benchmarks || !decisions) return [];
  const { money, ratio, reasons, join, residual } = tools;
  const verified = attribution.status !== 'not_reconciled';
  const result: ReportV2Section[] = [];
  const valuedAt = (at: string | null | undefined) => at?.slice(0, 16).replace('T', ' ') ?? '時間不詳';
  /** 不能相減時，兩邊回報及實際日期仍分別列出。 */
  const compareText = (entry: { difference: string | null; portfolioReturn: string | null; reasons: string[] }) => entry.difference !== null
    ? `組合 ${ratio(entry.portfolioReturn)}，差距 ${formatPoints(entry.difference)}`
    : join(entry.portfolioReturn === null ? '' : `組合 ${ratio(entry.portfolioReturn)}（估值 ${valuedAt(facts.balances.opening?.valuationAt)} 至 ${valuedAt(facts.balances.closing?.valuationAt)}）`, reasons(entry.reasons));
  const always: AttributionLineKey[] = ['original', 'added', 'reduced', 'closed', 'fx', 'dividend', 'interest', 'fees'];
  result.push({ key: 'attribution', title: '投資損益來源', lines: [
    { key: 'attributionStatus', label: '核對狀態', value: attributionStatusLabels[attribution.status], note: reasons(attribution.reasons) || undefined },
    ...(verified ? [
      ...attribution.lines.filter((line) => always.includes(line.key) || line.amountHKD !== '0').map((line) => ({
        key: `attribution-${line.key}`, label: `${lineLabels[line.key]}${line.netHKD === undefined ? '' : '（價格影響）'}`, value: money(line.amountHKD, true),
        note: join(line.netHKD !== undefined && line.netHKD !== line.amountHKD ? `計入匯率及扣除費用後 ${money(line.netHKD, true)}` : '',
          line.parts?.some((part) => part.amountHKD !== '0') ? line.parts.filter((part) => part.amountHKD !== '0').map((part) => `${partLabels[part.key]} ${money(part.amountHKD, true)}`).join('、') : ''),
      })),
      { key: 'attribution-unallocated', label: '未分配', value: money(attribution.unallocatedHKD, true),
        note: attribution.unallocatedCauses.length ? attribution.unallocatedCauses.slice(0, 6)
          .map((cause) => `${reasons([cause.code])}${cause.ticker ? ` ${cause.ticker}` : ''}${cause.accountSource ? ` ${tools.account(cause.accountSource)}` : ''} ${money(cause.amountHKD, true)}`).join('；') : '沒有未能解釋的差額' },
      { key: 'attribution-total', label: '合計（組合投資損益）', value: money(attribution.totalHKD, true),
        note: join('與上列投資損益相同', residual(attribution.totalHKD, [...attribution.lines.map((line) => [line.amountHKD, 1] as [string | null, 1]), [attribution.unallocatedHKD, 1]])) },
    ] : []),
  ] });
  if (verified) {
    const pick = (keys: string[], label: string) => keys.map((key, index) => {
      const asset = attribution.assets.find((entry) => entry.key === key)!;
      return { key: `${label}-${index}`, label: `${label}${index + 1}`, value: `${asset.name} ${money(asset.resultHKD, true)}`, note: statusLabels[asset.status] };
    });
    const lines = [...pick(attribution.topContributors, '貢獻'), ...pick(attribution.topDetractors, '拖累')];
    result.push({ key: 'contributors', title: '主要貢獻及拖累', lines: lines.length ? lines : [{ key: 'none', label: '單項貢獻', value: '不提供', note: '沒有可完整歸因的資產盈虧' }] });
  }

  result.push({ key: 'benchmarks', title: '比較基準（同期間、以港元計）', lines: [
    ...benchmarks.market.map((entry) => ({
      key: `benchmark-${entry.key}`, label: componentLabels[entry.key], value: entry.returnHKD === null ? '不提供' : ratio(entry.returnHKD),
      note: entry.status === 'unavailable' ? reasons(entry.reasons) : join(
        compareText(entry),
        `${kindLabels[entry.kind!]} ${entry.symbol}，${entry.start!.date} 至 ${entry.end!.date}`, reasons(entry.notes)),
    })),
    { key: 'benchmark-policy', label: `政策組合${benchmarks.policy.version === null ? '' : `（第 ${benchmarks.policy.version} 版）`}`,
      value: benchmarks.policy.returnHKD === null ? (benchmarks.policy.status === 'not_configured' ? '未設定' : '不提供') : ratio(benchmarks.policy.returnHKD),
      note: benchmarks.policy.status !== 'available' ? reasons(benchmarks.policy.reasons) : join(
        compareText(benchmarks.policy),
        policyWeights(benchmarks.policy, true),
        reasons(benchmarks.policy.notes)) },
    { key: 'benchmark-hold', label: '維持原倉不動', value: benchmarks.hold.holdReturn === null ? '不提供' : ratio(benchmarks.hold.holdReturn),
      note: benchmarks.hold.status === 'unavailable' ? reasons(benchmarks.hold.reasons)
        : join(benchmarks.hold.earlierPrices?.map((entry) => `${entry.name}採用 ${entry.date} 價格`).join('、'), reasons([...benchmarks.hold.reasons, ...benchmarks.hold.notes])) },
  ] });

  result.push({ key: 'operations', title: '操作成績表', lines: [
    { key: 'holdDifference', label: '實際組合減維持原倉', value: benchmarks.hold.difference === null ? '不提供' : formatPoints(benchmarks.hold.difference),
      note: benchmarks.hold.status === 'unavailable' ? reasons(benchmarks.hold.reasons)
        : join(benchmarks.hold.actualReturn === null ? '' : `實際 ${ratio(benchmarks.hold.actualReturn)}、原倉 ${ratio(benchmarks.hold.holdReturn)}（同以修正迪茨計算）`,
          benchmarks.hold.difference === null ? reasons(benchmarks.hold.reasons) : '差距包含持倉、時機及費用影響，不歸因於單一決策') },
    { key: 'holdAmount', label: '期末金額差', value: benchmarks.hold.differenceHKD === null ? '不提供' : money(benchmarks.hold.differenceHKD, true),
      note: benchmarks.hold.contributions.length ? benchmarks.hold.contributions.slice(0, 5).map((entry) => `${entry.name} ${money(entry.differenceHKD, true)}`).join('、') : undefined },
    ...decisions.summary.map((row) => ({
      key: `tracking-${row.days}`, label: `成交後 ${row.days} 日`,
      value: row.favourable + row.unfavourable + row.flat ? `有利 ${row.favourable} 宗、不利 ${row.unfavourable} 宗${row.flat ? `、持平 ${row.flat} 宗` : ''}` : row.tracking ? '追蹤中' : row.unavailable ? '資料不足' : '沒有成交',
      note: join(row.tracking ? `追蹤中 ${row.tracking} 宗` : '', row.unavailable ? `資料不足 ${row.unavailable} 宗` : ''),
    })),
  ] });
  return result;
}

const resultText = (entry: TrackingResult, tools: PresentTools) => entry.status === 'tracking' ? `追蹤中（${entry.targetDate} 到期）`
  : entry.status === 'unavailable' ? `資料不足：${tools.reasons(entry.reasons)}`
  : `${tools.money(entry.effectHKD, true)}（資產總回報 ${tools.ratio(entry.assetReturnHKD)}，${entry.priceDate} 價格）`;

/** 全部資產的歸因明細，包括已清倉者。 */
export function buildAssetLines(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { attribution } = facts;
  if (!attribution?.assets.length) return [];
  const { money, reasons, join } = tools;
  return [{ key: 'attributionAssets', title: '各項資產損益明細', lines: attribution.assets.map((asset) => ({
    key: asset.key, label: assetLabel(asset),
    value: asset.level === 'full' ? money(asset.resultHKD, true) : asset.level === 'provisional' ? '未核實' : '不提供',
    note: join(statusLabels[asset.status], `市值變化 ${money(asset.valueChangeHKD, true)}`,
      asset.parts ? ([['original', '原有'], ['added', '增持'], ['reduced', '減持'], ['closed', '清倉']] as const).filter(([key]) => asset.parts![key].netHKD !== '0').map(([key, label]) => `${label} ${money(asset.parts![key].netHKD, true)}`).join('、') : '',
      asset.distributionsHKD && asset.distributionsHKD !== '0' ? `股息 ${money(asset.distributionsHKD, true)}` : '',
      asset.estimatedPriceEffectHKD === null ? '' : `按共同持有數量估算的價格影響 ${money(asset.estimatedPriceEffectHKD, true)}`,
      reasons([...asset.reasons, ...asset.notes])),
  })) }];
}

/** 逐宗成交及換倉的追蹤結果；理由屬私人內容，只供畫面及使用者自行複製。 */
export function buildDecisionSections(facts: ReportFactsV2, tools: PresentTools): ReportV2Section[] {
  const { decisions } = facts;
  if (!decisions) return [];
  const { money, ratio, reasons, join } = tools;
  const sections: ReportV2Section[] = decisionSections(facts);
  if (decisions.trades.length) {
    sections.push({ key: 'tradeReviews', title: '逐宗成交追蹤', lines: decisions.trades.map((trade) => ({
      key: trade.tradeId, label: `${trade.date} ${trade.side === 'buy' ? '買入' : '賣出'} ${trade.name}`, value: `${trade.quantity} × ${trade.currency} ${trade.price}`,
      note: join(...trade.results.map((entry) => `${entry.days} 日：${resultText(entry, tools)}`),
        `交易理由：${trade.rationale ? `${trade.rationale.reason}${trade.rationale.beforeTrade ? '' : trade.rationale.beforeTrade === false ? '（事後補記）' : '（未能確定是否事前登記）'}` : '沒有紀錄'}`,
        trade.rationale?.invalidation ? `失效條件：${trade.rationale.invalidation}` : '',
        trade.counterEvidence.length ? `反證：${trade.counterEvidence.join('')}` : '', trade.improvements.length ? `可改善：${trade.improvements.join('')}` : ''),
    })) });
  }
  if (decisions.switches.length) {
    sections.push({ key: 'switchReviews', title: '換倉追蹤（按使用者預先連結的紀錄）', lines: decisions.switches.map((entry) => ({
      key: entry.id, label: `${entry.switchDate ?? '日期不詳'} ${entry.sold.join('、') || '不詳'} → ${entry.bought.join('、') || '不詳'}`,
      value: entry.startHKD === null ? '不提供' : `起始金額 ${money(entry.startHKD)}`,
      note: join(reasons(entry.reasons), ...entry.results.map((result) => `${result.days} 日：${result.status === 'tracking' ? `追蹤中（${result.targetDate} 到期）` : result.status === 'unavailable' ? `資料不足：${reasons(result.reasons)}`
        : `新資產較舊資產 ${money(result.differenceHKD, true)}（${ratio(result.difference)}）${result.linkedLate ? '，連結在到期後才登記' : ''}`}`)),
    })) });
  }
  if (decisions.omittedCount || decisions.invalidTradeIds.length) {
    sections.push({ key: 'reviewCoverage', title: '追蹤範圍', lines: [
      ...(decisions.omittedCount ? [{ key: 'omitted', label: '未逐宗列出', value: `${decisions.omittedCount} 宗`, note: '較早的成交只計入上列結果分佈' }] : []),
      ...(decisions.invalidTradeIds.length ? [{ key: 'invalid', label: '資料無效', value: `${decisions.invalidTradeIds.length} 宗`, note: '缺少日期、數量、價格、費用或匯率，未能追蹤' }] : []),
    ] });
  }
  return sections;
}
