import type {
  MonthlyFactsInput, ReportFactsV2, ReportV2Issue, ReportV2Return, ReturnMethod,
} from '../../types/reportV2';
import { buildAttribution } from './attribution.js';
import { absolute, decimal, divide, multiply, sum, toText, ZERO, type Decimal } from './decimal.js';
import { buildBenchmarks } from './benchmarks.js';
import { buildDecisions } from './decisions.js';
import { digestOf } from './digest.js';
import { reconcileFlows, type ResolvedFlow } from './flows.js';
import { buildMonthPeriod, DAY_MS, hongKongMidnight, parseInstant, toHongKongIso } from './period.js';
import { describeOffset, formatHongKongTime } from './present.js';
import { EXACT_VALUATION_GAP_MS, investmentResult, modifiedDietz, moneyWeighted, remainingWeight, timeWeighted, type ReturnResult } from './returns.js';
import { buildRisk } from './risk.js';
import { valueSnapshot, type ValuationResult } from './valuation.js';

export const REPORT_V2_ALGORITHM_VERSION = '2026-12-decision-quality-1';

/** 快照日期與月份界線相差超過一日，便不足以代表該自然月。 */
const MONTH_PROXY_MAX_OFFSET_MS = 1.5 * DAY_MS;
const LARGE_FLOW_RATIO = decimal('0.1');

const emptyReturn = (reasons: string[]): ReportV2Return => ({
  value: null, method: null, startAt: null, endAt: null, denominatorHKD: null, reasons: [...new Set(reasons)], notes: [],
});

const asReturn = (result: ReturnResult, method: ReturnMethod, startMs: number, endMs: number, notes: string[] = []): ReportV2Return =>
  result.ok === false
    ? { ...emptyReturn([result.reason]), startAt: toHongKongIso(startMs), endAt: toHongKongIso(endMs) }
    : { value: toText(result.value), method, startAt: toHongKongIso(startMs), endAt: toHongKongIso(endMs),
        denominatorHKD: result.denominator === null ? null : toText(result.denominator), reasons: [], notes };

const effectiveAt = (flow: ResolvedFlow) => flow.at ?? flow.dayEnd;
const weighted = (flows: ResolvedFlow[], startMs: number, endMs: number) =>
  flows.map((flow) => ({ amount: flow.amountHKD, weight: remainingWeight(startMs, endMs, effectiveAt(flow)) }));

/**
 * 由已保存的快照及流水組成月報事實。純函數：相同輸入必得相同輸出，
 * 不讀取當前持倉、即時匯率或系統時間。
 */
export function buildMonthlyFactsV2(input: MonthlyFactsInput): ReportFactsV2 {
  const period = buildMonthPeriod(input.monthKey);
  const monthStart = hongKongMidnight(period.startDate)!;
  const monthEnd = hongKongMidnight(period.nextStartDate)!;
  const issues: ReportV2Issue[] = [];

  const endpoint = (snapshot: MonthlyFactsInput['opening'], boundary: number, label: '期初' | '期末'): ValuationResult | null => {
    if (!snapshot) {
      issues.push({ code: 'endpoint_missing', area: 'period', severity: 'blocking', message: `缺少${label}快照，未能計算本月變化。` });
      return null;
    }
    const result = valueSnapshot(snapshot, boundary, label);
    issues.push(...result.issues);
    const expected = label === '期初' ? period.startDate : period.nextStartDate;
    if (snapshot.date !== expected) {
      issues.push({ code: 'endpoint_date_differs', area: 'period', severity: 'review', date: snapshot.date, source: snapshot.id,
        message: `${label}快照日期為 ${snapshot.date}，並非 ${expected}。` });
    }
    if (result.valuationMs === null) {
      issues.push({ code: 'valuation_time_unknown', area: 'period', severity: 'blocking', date: snapshot.date, source: snapshot.id,
        message: `${label}快照沒有保存實際估值時間。` });
    } else if (!result.balance.aligned) {
      issues.push({ code: 'valuation_off_boundary', area: 'period', severity: 'info', date: snapshot.date, source: snapshot.id,
        message: `${label}估值時間為 ${formatHongKongTime(result.balance.valuationAt)}（香港時間），${result.balance.offsetMinutes === 0 ? '' : '較月份界線'}${describeOffset(result.balance.offsetMinutes)}。` });
    }
    return result;
  };
  const opening = endpoint(input.opening, monthStart, '期初');
  const closing = endpoint(input.closing, monthEnd, '期末');
  const openingMs = opening?.valuationMs ?? null;
  const closingMs = closing?.valuationMs ?? null;
  const orderInvalid = openingMs !== null && closingMs !== null && openingMs >= closingMs;
  if (orderInvalid) issues.push({ code: 'endpoint_order_invalid', area: 'period', severity: 'blocking', message: '期初估值不早於期末估值。' });

  const reconciled = reconcileFlows({ input, period, openingMs, closingMs, opening: input.opening, closing: input.closing });
  issues.push(...reconciled.issues);
  const { flows } = reconciled;
  const verified = flows.status === 'verified';

  // 帳面淨資產照快照列出；計算損益及回報時，另行補回兩端仍在途中的內部轉帳。
  const adjusted = (net: Decimal | null, at: number | null, snapshot: MonthlyFactsInput['opening']) =>
    net === null || at === null || !snapshot ? net : net + (reconciled.transitAt(at, snapshot.includedFlowEventIds) ?? ZERO);
  const bookBegin = opening?.net ?? null;
  const bookEnd = closing?.net ?? null;
  const begin = adjusted(bookBegin, openingMs, input.opening);
  const end = adjusted(bookEnd, closingMs, input.closing);
  const valuationReasons = [
    ...(!opening ? ['opening_missing'] : begin === null ? ['opening_incomplete'] : []),
    ...(!closing ? ['closing_missing'] : end === null ? ['closing_incomplete'] : []),
    ...(opening && openingMs === null || closing && closingMs === null ? ['valuation_time_unknown'] : []),
    ...(orderInvalid ? ['endpoint_order_invalid'] : []),
    // 日期與時間矛盾即無法確定估值屬於哪一刻，損益及各項回報全部停算；資產金額仍照列。
    ...([opening, closing].some((entry) => entry?.balance.alignmentReasons.includes('snapshot_date_conflict')) ? ['snapshot_date_conflict'] : []),
  ];
  const ready = valuationReasons.length === 0;
  const resultReasons = [...valuationReasons, ...(verified ? [] : ['flows_not_verified'])];
  const windowNet = sum(reconciled.window.map((flow) => flow.amountHKD));

  let snapshotPeriod = emptyReturn(resultReasons);
  let estimatedMonth = emptyReturn(resultReasons);
  let formalMonth = emptyReturn(resultReasons);
  let money = emptyReturn(resultReasons);
  let scenario: ReportFactsV2['performance']['scenario'] = null;
  let result: Decimal | null = null;

  const monthDeviation = ready && (Math.abs(openingMs! - monthStart) > MONTH_PROXY_MAX_OFFSET_MS || Math.abs(closingMs! - monthEnd) > MONTH_PROXY_MAX_OFFSET_MS);
  const estimate = (): ReturnResult => {
    if (monthDeviation) return { ok: false, reason: 'endpoint_too_far' };
    // 把兩端估值內屬於其他月份的資金剔除，再按自然月日數加權。
    return modifiedDietz(begin! - reconciled.openingAdjustment, end! - reconciled.closingAdjustment, weighted(reconciled.calendar, monthStart, monthEnd));
  };

  if (ready && verified) {
    result = investmentResult(begin!, end!, windowNet);
    const notes: string[] = [];
    const turnover = sum(reconciled.window.map((flow) => absolute(flow.amountHKD)));
    if (begin! > ZERO && turnover > multiply(begin!, LARGE_FLOW_RATIO)) notes.push('large_flows');

    const points = [{ at: openingMs!, value: begin! }, { at: closingMs!, value: end! }];
    const priceReasons = [input.opening!, input.closing!].some((snapshot) => (snapshot.fallbackAssetCount ?? 0) > 0) ? ['price_fallback'] : [];
    for (const snapshot of input.valuations ?? []) {
      const at = parseInstant(snapshot.valuationAt);
      if (at === null || at <= openingMs! || at >= closingMs!) continue;
      const interim = valueSnapshot(snapshot, at, '期內');
      if (interim.balance.alignmentReasons.includes('snapshot_date_conflict')) {
        issues.push(...interim.issues.filter((entry) => entry.code === 'snapshot_date_conflict').map((entry) => ({ ...entry, severity: 'review' as const })));
        continue;
      }
      const transit = reconciled.transitAt(at, snapshot.includedFlowEventIds);
      if (interim.net === null || transit === null) continue;
      points.push({ at, value: interim.net + transit });
      // 只有緊接資金進出前的估值會影響分段回報，其報價時間須同樣合格。
      if (reconciled.window.some((flow) => flow.at !== null && flow.at >= at && flow.at - at <= EXACT_VALUATION_GAP_MS)) {
        priceReasons.push(...interim.balance.alignmentReasons, ...((snapshot.fallbackAssetCount ?? 0) > 0 ? ['price_fallback'] : []));
      }
    }
    const linked = timeWeighted(points, reconciled.window.map((flow) => ({
      at: flow.at ?? Math.min(flow.dayEnd, closingMs!) - 1, exact: flow.at !== null, amount: flow.amountHKD,
    })));
    const linkedReason = linked.ok === false ? linked.reason : null;
    snapshotPeriod = linkedReason === 'valuation_missing_at_flow'
      ? asReturn(modifiedDietz(begin!, end!, weighted(reconciled.window, openingMs!, closingMs!)), 'modified_dietz', openingMs!, closingMs!, ['valuation_missing_at_flow', ...notes])
      : asReturn(linked, linked.approximate ? 'time_weighted_daily' : 'time_weighted', openingMs!, closingMs!, notes);
    estimatedMonth = asReturn(estimate(), 'modified_dietz', monthStart, monthEnd, [
      ...(opening!.balance.aligned && closing!.balance.aligned ? [] : ['valuation_off_boundary']), ...notes,
    ]);
    money = asReturn(moneyWeighted(begin!, end!, weighted(reconciled.window, openingMs!, closingMs!)), 'money_weighted', openingMs!, closingMs!, ['not_annualized']);

    const formalReasons = [
      ...opening!.balance.alignmentReasons, ...closing!.balance.alignmentReasons, ...priceReasons,
      ...(linkedReason !== null ? [linkedReason] : linked.approximate ? ['daily_approximation_only'] : []),
    ];
    formalMonth = formalReasons.length ? { ...emptyReturn(formalReasons), startAt: period.startAt, endAt: period.endAt }
      : asReturn(linked, 'time_weighted', monthStart, monthEnd, notes);
  } else if (ready) {
    const estimated = estimate();
    scenario = {
      assumption: reconciled.excludedIds.length
        ? '假設流水帳其餘紀錄完整；未能辨認的紀錄未計算在內。'
        : '假設流水帳現有紀錄完整無缺。',
      netExternalFlowHKD: toText(windowNet),
      investmentResultHKD: toText(investmentResult(begin!, end!, windowNet)),
      estimatedReturn: estimated.ok ? toText(estimated.value) : null,
      excludedRecordIds: reconciled.excludedIds,
    };
  }

  const changeReasons = valuationReasons.filter((reason) => reason !== 'valuation_time_unknown');
  const change = bookBegin !== null && bookEnd !== null ? bookEnd - bookBegin : null;
  // 沒有提供買賣紀錄時不作歸因；提供空白清單則代表已知期內沒有成交。
  const attributed = input.trades === undefined ? null : buildAttribution({
    input, opening, closing, openingMs, closingMs, movements: reconciled.movements,
    transitDelta: begin === null || end === null || bookBegin === null || bookEnd === null ? ZERO : (end - bookEnd) - (begin - bookBegin),
    total: result, totalReasons: resultReasons,
  });
  if (attributed) issues.push(...attributed.issues);
  const benchmarks = attributed && buildBenchmarks({
    input, period, opening, closing, openingMs, closingMs, begin, end, window: reconciled.window, movements: reconciled.movements,
    portfolio: snapshotPeriod, verified: result !== null, resultReasons, attributed,
  });
  const decisions = attributed && buildDecisions(input, attributed.trades, closingMs);
  const phase3 = input.risk ? buildRisk(input.risk, closing, period.lastDate) : null;
  if (phase3) issues.push(...phase3.issues);
  const alignment = !opening || !closing || openingMs === null || closingMs === null ? 'unknown'
    : opening.balance.aligned && closing.balance.aligned ? 'aligned' : 'deviated';

  return {
    schemaVersion: 2,
    algorithmVersion: REPORT_V2_ALGORITHM_VERSION,
    policyVersion: benchmarks?.policy.version == null ? null : `v${benchmarks.policy.version}`,
    revision: null,
    generatedAt: input.generatedAt,
    period,
    inputs: {
      openingSnapshotId: input.opening?.id ?? null,
      closingSnapshotId: input.closing?.id ?? null,
      valuationSnapshotIds: (input.valuations ?? []).map((snapshot) => snapshot.id),
      flowRecordIds: flows.entries.map((entry) => entry.id),
      ...(input.trades === undefined ? {} : { tradeIds: input.trades.map((trade) => trade.id) }),
      // 生成時間、登記時間、確認時間及確認證據不影響結果，不列入摘要；失效的確認一律只記為失效。
      inputDigest: digestOf({
        ...input,
        generatedAt: undefined,
        // 設定版本號會因無關本月的改動而增加；只有實際採用的內容列入摘要。
        ...(input.risk ? { risk: { ...input.risk, version: undefined } } : {}),
        cashFlows: input.cashFlows.map((record) => ({ ...record, recordedAt: undefined })),
        confirmations: (input.confirmations ?? []).filter(({ accountSource }) => flows.requiredAccounts.includes(accountSource))
          .map(({ accountSource, digest }) => `${accountSource}|${flows.confirmedAccounts.includes(accountSource) ? digest : 'invalidated'}`).sort(),
        algorithmVersion: REPORT_V2_ALGORITHM_VERSION,
        policyVersion: null,
      }),
    },
    balances: { opening: opening?.balance ?? null, closing: closing?.balance ?? null },
    holdings: closing?.holdings ?? [],
    liabilities: closing?.liabilities ?? [],
    allocation: closing?.allocation ?? [],
    flows,
    performance: {
      assetChangeHKD: change === null ? null : toText(change),
      assetChangeRatio: change !== null && bookBegin! > ZERO ? toText(divide(change, bookBegin!)) : null,
      assetChangeReasons: change === null ? changeReasons : bookBegin! > ZERO ? [] : ['denominator_not_positive'],
      investmentResultHKD: result === null ? null : toText(result),
      investmentResultReasons: result === null ? resultReasons : [],
      snapshotPeriod, estimatedMonth, formalMonth, moneyWeighted: money, scenario,
    },
    attribution: attributed?.attribution ?? null, benchmarks, decisions,
    risk: phase3?.risk ?? null, stress: phase3?.stress ?? null, evidence: null, actions: null,
    quality: {
      valuation: !closing ? 'unavailable' : opening?.balance.complete && closing.balance.complete ? 'ok' : 'partial',
      alignment,
      flows: flows.status,
      issues,
    },
    counts: {
      rawRows: closing?.balance.rawRowCount ?? 0,
      mergedHoldings: closing?.holdings.length ?? 0,
      liabilities: closing?.liabilities.length ?? 0,
      accounts: new Set(input.closing?.holdings.map((holding) => holding.accountSource) ?? []).size,
      cashFlows: flows.entries.length,
    },
  };
}
