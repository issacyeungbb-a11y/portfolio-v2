import { buildAttribution } from "./attribution.js";
import { absolute, decimal, divide, multiply, sum, toText, ZERO } from "./decimal.js";
import { buildBenchmarks } from "./benchmarks.js";
import { buildDecisions } from "./decisions.js";
import { digestOf } from "./digest.js";
import { reconcileFlows } from "./flows.js";
import { buildMonthPeriod, DAY_MS, hongKongMidnight, parseInstant, toHongKongIso } from "./period.js";
import { describeOffset, formatHongKongTime } from "./present.js";
import { EXACT_VALUATION_GAP_MS, investmentResult, modifiedDietz, moneyWeighted, remainingWeight, timeWeighted } from "./returns.js";
import { buildRisk } from "./risk.js";
import { valueSnapshot } from "./valuation.js";
const REPORT_V2_ALGORITHM_VERSION = "2026-12-decision-quality-1";
const MONTH_PROXY_MAX_OFFSET_MS = 1.5 * DAY_MS;
const LARGE_FLOW_RATIO = decimal("0.1");
const emptyReturn = (reasons) => ({
  value: null,
  method: null,
  startAt: null,
  endAt: null,
  denominatorHKD: null,
  reasons: [...new Set(reasons)],
  notes: []
});
const asReturn = (result, method, startMs, endMs, notes = []) => result.ok === false ? { ...emptyReturn([result.reason]), startAt: toHongKongIso(startMs), endAt: toHongKongIso(endMs) } : {
  value: toText(result.value),
  method,
  startAt: toHongKongIso(startMs),
  endAt: toHongKongIso(endMs),
  denominatorHKD: result.denominator === null ? null : toText(result.denominator),
  reasons: [],
  notes
};
const effectiveAt = (flow) => flow.at ?? flow.dayEnd;
const weighted = (flows, startMs, endMs) => flows.map((flow) => ({ amount: flow.amountHKD, weight: remainingWeight(startMs, endMs, effectiveAt(flow)) }));
function buildMonthlyFactsV2(input) {
  const period = buildMonthPeriod(input.monthKey);
  const monthStart = hongKongMidnight(period.startDate);
  const monthEnd = hongKongMidnight(period.nextStartDate);
  const issues = [];
  const endpoint = (snapshot, boundary, label) => {
    if (!snapshot) {
      issues.push({ code: "endpoint_missing", area: "period", severity: "blocking", message: `\u7F3A\u5C11${label}\u5FEB\u7167\uFF0C\u672A\u80FD\u8A08\u7B97\u672C\u6708\u8B8A\u5316\u3002` });
      return null;
    }
    const result2 = valueSnapshot(snapshot, boundary, label);
    issues.push(...result2.issues);
    const expected = label === "\u671F\u521D" ? period.startDate : period.nextStartDate;
    if (snapshot.date !== expected) {
      issues.push({
        code: "endpoint_date_differs",
        area: "period",
        severity: "review",
        date: snapshot.date,
        source: snapshot.id,
        message: `${label}\u5FEB\u7167\u65E5\u671F\u70BA ${snapshot.date}\uFF0C\u4E26\u975E ${expected}\u3002`
      });
    }
    if (result2.valuationMs === null) {
      issues.push({
        code: "valuation_time_unknown",
        area: "period",
        severity: "blocking",
        date: snapshot.date,
        source: snapshot.id,
        message: `${label}\u5FEB\u7167\u6C92\u6709\u4FDD\u5B58\u5BE6\u969B\u4F30\u503C\u6642\u9593\u3002`
      });
    } else if (!result2.balance.aligned) {
      issues.push({
        code: "valuation_off_boundary",
        area: "period",
        severity: "info",
        date: snapshot.date,
        source: snapshot.id,
        message: `${label}\u4F30\u503C\u6642\u9593\u70BA ${formatHongKongTime(result2.balance.valuationAt)}\uFF08\u9999\u6E2F\u6642\u9593\uFF09\uFF0C${result2.balance.offsetMinutes === 0 ? "" : "\u8F03\u6708\u4EFD\u754C\u7DDA"}${describeOffset(result2.balance.offsetMinutes)}\u3002`
      });
    }
    return result2;
  };
  const opening = endpoint(input.opening, monthStart, "\u671F\u521D");
  const closing = endpoint(input.closing, monthEnd, "\u671F\u672B");
  const openingMs = opening?.valuationMs ?? null;
  const closingMs = closing?.valuationMs ?? null;
  const orderInvalid = openingMs !== null && closingMs !== null && openingMs >= closingMs;
  if (orderInvalid) issues.push({ code: "endpoint_order_invalid", area: "period", severity: "blocking", message: "\u671F\u521D\u4F30\u503C\u4E0D\u65E9\u65BC\u671F\u672B\u4F30\u503C\u3002" });
  const reconciled = reconcileFlows({ input, period, openingMs, closingMs, opening: input.opening, closing: input.closing });
  issues.push(...reconciled.issues);
  const { flows } = reconciled;
  const verified = flows.status === "verified";
  const adjusted = (net, at, snapshot) => net === null || at === null || !snapshot ? net : net + (reconciled.transitAt(at, snapshot.includedFlowEventIds) ?? ZERO);
  const bookBegin = opening?.net ?? null;
  const bookEnd = closing?.net ?? null;
  const begin = adjusted(bookBegin, openingMs, input.opening);
  const end = adjusted(bookEnd, closingMs, input.closing);
  const valuationReasons = [
    ...!opening ? ["opening_missing"] : begin === null ? ["opening_incomplete"] : [],
    ...!closing ? ["closing_missing"] : end === null ? ["closing_incomplete"] : [],
    ...opening && openingMs === null || closing && closingMs === null ? ["valuation_time_unknown"] : [],
    ...orderInvalid ? ["endpoint_order_invalid"] : [],
    // 日期與時間矛盾即無法確定估值屬於哪一刻，損益及各項回報全部停算；資產金額仍照列。
    ...[opening, closing].some((entry) => entry?.balance.alignmentReasons.includes("snapshot_date_conflict")) ? ["snapshot_date_conflict"] : []
  ];
  const ready = valuationReasons.length === 0;
  const resultReasons = [...valuationReasons, ...verified ? [] : ["flows_not_verified"]];
  const windowNet = sum(reconciled.window.map((flow) => flow.amountHKD));
  let snapshotPeriod = emptyReturn(resultReasons);
  let estimatedMonth = emptyReturn(resultReasons);
  let formalMonth = emptyReturn(resultReasons);
  let money = emptyReturn(resultReasons);
  let scenario = null;
  let result = null;
  const monthDeviation = ready && (Math.abs(openingMs - monthStart) > MONTH_PROXY_MAX_OFFSET_MS || Math.abs(closingMs - monthEnd) > MONTH_PROXY_MAX_OFFSET_MS);
  const estimate = () => {
    if (monthDeviation) return { ok: false, reason: "endpoint_too_far" };
    return modifiedDietz(begin - reconciled.openingAdjustment, end - reconciled.closingAdjustment, weighted(reconciled.calendar, monthStart, monthEnd));
  };
  if (ready && verified) {
    result = investmentResult(begin, end, windowNet);
    const notes = [];
    const turnover = sum(reconciled.window.map((flow) => absolute(flow.amountHKD)));
    if (begin > ZERO && turnover > multiply(begin, LARGE_FLOW_RATIO)) notes.push("large_flows");
    const points = [{ at: openingMs, value: begin }, { at: closingMs, value: end }];
    const priceReasons = [input.opening, input.closing].some((snapshot) => (snapshot.fallbackAssetCount ?? 0) > 0) ? ["price_fallback"] : [];
    for (const snapshot of input.valuations ?? []) {
      const at = parseInstant(snapshot.valuationAt);
      if (at === null || at <= openingMs || at >= closingMs) continue;
      const interim = valueSnapshot(snapshot, at, "\u671F\u5167");
      if (interim.balance.alignmentReasons.includes("snapshot_date_conflict")) {
        issues.push(...interim.issues.filter((entry) => entry.code === "snapshot_date_conflict").map((entry) => ({ ...entry, severity: "review" })));
        continue;
      }
      const transit = reconciled.transitAt(at, snapshot.includedFlowEventIds);
      if (interim.net === null || transit === null) continue;
      points.push({ at, value: interim.net + transit });
      if (reconciled.window.some((flow) => flow.at !== null && flow.at >= at && flow.at - at <= EXACT_VALUATION_GAP_MS)) {
        priceReasons.push(...interim.balance.alignmentReasons, ...(snapshot.fallbackAssetCount ?? 0) > 0 ? ["price_fallback"] : []);
      }
    }
    const linked = timeWeighted(points, reconciled.window.map((flow) => ({
      at: flow.at ?? Math.min(flow.dayEnd, closingMs) - 1,
      exact: flow.at !== null,
      amount: flow.amountHKD
    })));
    const linkedReason = linked.ok === false ? linked.reason : null;
    snapshotPeriod = linkedReason === "valuation_missing_at_flow" ? asReturn(modifiedDietz(begin, end, weighted(reconciled.window, openingMs, closingMs)), "modified_dietz", openingMs, closingMs, ["valuation_missing_at_flow", ...notes]) : asReturn(linked, linked.approximate ? "time_weighted_daily" : "time_weighted", openingMs, closingMs, notes);
    estimatedMonth = asReturn(estimate(), "modified_dietz", monthStart, monthEnd, [
      ...opening.balance.aligned && closing.balance.aligned ? [] : ["valuation_off_boundary"],
      ...notes
    ]);
    money = asReturn(moneyWeighted(begin, end, weighted(reconciled.window, openingMs, closingMs)), "money_weighted", openingMs, closingMs, ["not_annualized"]);
    const formalReasons = [
      ...opening.balance.alignmentReasons,
      ...closing.balance.alignmentReasons,
      ...priceReasons,
      ...linkedReason !== null ? [linkedReason] : linked.approximate ? ["daily_approximation_only"] : []
    ];
    formalMonth = formalReasons.length ? { ...emptyReturn(formalReasons), startAt: period.startAt, endAt: period.endAt } : asReturn(linked, "time_weighted", monthStart, monthEnd, notes);
  } else if (ready) {
    const estimated = estimate();
    scenario = {
      assumption: reconciled.excludedIds.length ? "\u5047\u8A2D\u6D41\u6C34\u5E33\u5176\u9918\u7D00\u9304\u5B8C\u6574\uFF1B\u672A\u80FD\u8FA8\u8A8D\u7684\u7D00\u9304\u672A\u8A08\u7B97\u5728\u5167\u3002" : "\u5047\u8A2D\u6D41\u6C34\u5E33\u73FE\u6709\u7D00\u9304\u5B8C\u6574\u7121\u7F3A\u3002",
      netExternalFlowHKD: toText(windowNet),
      investmentResultHKD: toText(investmentResult(begin, end, windowNet)),
      estimatedReturn: estimated.ok ? toText(estimated.value) : null,
      excludedRecordIds: reconciled.excludedIds
    };
  }
  const changeReasons = valuationReasons.filter((reason) => reason !== "valuation_time_unknown");
  const change = bookBegin !== null && bookEnd !== null ? bookEnd - bookBegin : null;
  const attributed = input.trades === void 0 ? null : buildAttribution({
    input,
    opening,
    closing,
    openingMs,
    closingMs,
    movements: reconciled.movements,
    transitDelta: begin === null || end === null || bookBegin === null || bookEnd === null ? ZERO : end - bookEnd - (begin - bookBegin),
    total: result,
    totalReasons: resultReasons
  });
  if (attributed) issues.push(...attributed.issues);
  const benchmarks = attributed && buildBenchmarks({
    input,
    period,
    opening,
    closing,
    openingMs,
    closingMs,
    begin,
    end,
    window: reconciled.window,
    movements: reconciled.movements,
    portfolio: snapshotPeriod,
    verified: result !== null,
    resultReasons,
    attributed
  });
  const decisions = attributed && buildDecisions(input, attributed.trades, closingMs);
  const phase3 = input.risk ? buildRisk(input.risk, closing, period.lastDate) : null;
  if (phase3) issues.push(...phase3.issues);
  const alignment = !opening || !closing || openingMs === null || closingMs === null ? "unknown" : opening.balance.aligned && closing.balance.aligned ? "aligned" : "deviated";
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
      ...input.trades === void 0 ? {} : { tradeIds: input.trades.map((trade) => trade.id) },
      // 生成時間、登記時間、確認時間及確認證據不影響結果，不列入摘要；失效的確認一律只記為失效。
      inputDigest: digestOf({
        ...input,
        generatedAt: void 0,
        // 設定版本號會因無關本月的改動而增加；只有實際採用的內容列入摘要。
        ...input.risk ? { risk: { ...input.risk, version: void 0 } } : {},
        cashFlows: input.cashFlows.map((record) => ({ ...record, recordedAt: void 0 })),
        confirmations: (input.confirmations ?? []).filter(({ accountSource }) => flows.requiredAccounts.includes(accountSource)).map(({ accountSource, digest }) => `${accountSource}|${flows.confirmedAccounts.includes(accountSource) ? digest : "invalidated"}`).sort(),
        algorithmVersion: REPORT_V2_ALGORITHM_VERSION,
        policyVersion: null
      })
    },
    balances: { opening: opening?.balance ?? null, closing: closing?.balance ?? null },
    holdings: closing?.holdings ?? [],
    liabilities: closing?.liabilities ?? [],
    allocation: closing?.allocation ?? [],
    flows,
    performance: {
      assetChangeHKD: change === null ? null : toText(change),
      assetChangeRatio: change !== null && bookBegin > ZERO ? toText(divide(change, bookBegin)) : null,
      assetChangeReasons: change === null ? changeReasons : bookBegin > ZERO ? [] : ["denominator_not_positive"],
      investmentResultHKD: result === null ? null : toText(result),
      investmentResultReasons: result === null ? resultReasons : [],
      snapshotPeriod,
      estimatedMonth,
      formalMonth,
      moneyWeighted: money,
      scenario
    },
    attribution: attributed?.attribution ?? null,
    benchmarks,
    decisions,
    risk: phase3?.risk ?? null,
    stress: phase3?.stress ?? null,
    evidence: null,
    actions: null,
    quality: {
      valuation: !closing ? "unavailable" : opening?.balance.complete && closing.balance.complete ? "ok" : "partial",
      alignment,
      flows: flows.status,
      issues
    },
    counts: {
      rawRows: closing?.balance.rawRowCount ?? 0,
      mergedHoldings: closing?.holdings.length ?? 0,
      liabilities: closing?.liabilities.length ?? 0,
      accounts: new Set(input.closing?.holdings.map((holding) => holding.accountSource) ?? []).size,
      cashFlows: flows.entries.length
    }
  };
}
export {
  REPORT_V2_ALGORITHM_VERSION,
  buildMonthlyFactsV2
};
