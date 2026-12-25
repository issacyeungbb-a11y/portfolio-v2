import { normalizeCurrencyCode } from "../currency.js";
import { absolute, decimal, multiply, ONE, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { digestOf } from "./digest.js";
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, toHongKongIso } from "./period.js";
const MONEY_TOLERANCE = decimal("0.01");
function applyFlowAnnotations(records, annotations = {}) {
  return records.map((record) => {
    const annotation = annotations[record.id];
    if (!annotation) return record;
    const next = { ...record };
    if (annotation.classification) next.classification = annotation.classification;
    if (annotation.effectiveAt) next.effectiveAt = annotation.effectiveAt;
    if (annotation.transferGroupId) next.transferGroupId = annotation.transferGroupId;
    if (annotation.incomeKind) next.incomeKind = annotation.incomeKind;
    if (annotation.incomeTicker) next.incomeTicker = annotation.incomeTicker;
    if (annotation.fxRateToHKD) {
      next.fxRateToHKD = annotation.fxRateToHKD;
      next.fxRateSource = annotation.fxRateSource ?? null;
      next.fxRateDate = annotation.fxRateDate ?? null;
    }
    if (annotation.amountHKD && record.amount === null) {
      next.amount = annotation.amountHKD;
      next.currency = "HKD";
    }
    return next;
  });
}
const flowDate = (record) => {
  const at = parseInstant(record.effectiveAt);
  if (at !== null) return hongKongDate(at);
  return record.date && hongKongMidnight(record.date) !== null ? record.date : null;
};
function resolveFlowRate(record, date, ratesByDate) {
  const currency = normalizeCurrencyCode(record.currency || "");
  if (currency === "HKD") return { rate: ONE, source: "fixed_hkd" };
  const recorded = parseDecimal(record.fxRateToHKD);
  if (recorded !== null && recorded > ZERO) return { rate: recorded, source: "record" };
  const saved = parseDecimal(Object.entries(ratesByDate?.[date] ?? {}).find(([code]) => normalizeCurrencyCode(code) === currency)?.[1]);
  return saved !== null && saved > ZERO ? { rate: saved, source: "snapshot_of_date" } : { rate: null, source: "missing" };
}
const signature = (record) => ({
  type: record.type,
  amount: parseDecimal(record.amount)?.toString() ?? null,
  currency: normalizeCurrencyCode(record.currency || ""),
  date: flowDate(record)
});
function sameDetails(left, right) {
  const details = (record) => [
    record.accountSource || null,
    record.classification ?? null,
    record.transferGroupId ?? null,
    parseDecimal(record.fxRateToHKD)?.toString() ?? null,
    parseInstant(record.effectiveAt)
  ];
  const others = details(right);
  return details(left).every((value, index) => value === null || others[index] === null || value === others[index]);
}
function flowDigests(records, accounts, ratesByDate) {
  const applied = (record) => {
    const date = flowDate(record);
    if (date === null || parseDecimal(record.amount) === null) return { appliedRate: null, rateSource: null };
    const { rate, source } = resolveFlowRate(record, date, ratesByDate);
    return {
      appliedRate: rate === null ? null : toText(rate),
      rateSource: source,
      ...source === "record" ? { rateEvidence: [record.fxRateSource || null, record.fxRateDate || null] } : {}
    };
  };
  return Object.fromEntries(accounts.map((account) => [account, digestOf(
    records.filter((record) => record.accountSource === account).map((record) => ({
      ...signature(record),
      id: record.id,
      eventId: record.eventId,
      source: record.source,
      effectiveAt: parseInstant(record.effectiveAt),
      classification: record.classification ?? null,
      transferGroupId: record.transferGroupId ?? null,
      ...applied(record),
      // 收益性質影響歸因；沒有註明時不列入，令第一階段的確認維持有效。
      ...record.incomeKind || record.incomeTicker ? { income: [record.incomeKind ?? null, record.incomeTicker ?? null] } : {}
    })).sort((left, right) => `${left.source}|${left.id}`.localeCompare(`${right.source}|${right.id}`))
  )]));
}
function defaultClassification(record) {
  if (record.classification) return record.classification;
  if (record.transferGroupId) return "internal_transfer";
  if (record.type === "deposit" || record.type === "withdrawal") return "external";
  return null;
}
function reconcileFlows(params) {
  const { input, period } = params;
  const issues = [];
  const report = (code, severity, message, records, extra = {}) => issues.push({
    code,
    area: "flows",
    severity,
    message,
    date: records[0] ? flowDate(records[0]) ?? void 0 : void 0,
    accountSource: [...new Set(records.map((record) => record.accountSource))].join("\u3001") || void 0,
    source: [...new Set(records.map((record) => record.source))].join("\u3001") || void 0,
    recordIds: records.map((record) => record.id),
    ...extra
  });
  const monthStart = hongKongMidnight(period.startDate);
  const monthEnd = hongKongMidnight(period.nextStartDate);
  const firstDate = [period.startDate, params.openingMs === null ? null : hongKongDate(params.openingMs)].filter((value) => value !== null).sort()[0];
  const lastDate = [period.nextStartDate, params.closingMs === null ? null : hongKongDate(params.closingMs)].filter((value) => value !== null).sort().at(-1);
  const inPeriod = (record) => {
    const date = flowDate(record);
    return date === null || date >= firstDate && date <= lastDate;
  };
  const groupsInPeriod = new Set(input.cashFlows.filter(inPeriod).map((record) => record.transferGroupId).filter(Boolean));
  const relevant = input.cashFlows.filter((record) => inPeriod(record) || groupsInPeriod.has(record.transferGroupId ?? ""));
  const excluded = /* @__PURE__ */ new Set();
  const events = /* @__PURE__ */ new Map();
  for (const record of relevant) {
    const key = record.eventId || `${record.source}:${record.id}`;
    events.set(key, [...events.get(key) ?? [], record]);
  }
  const unique = [];
  let duplicateRecordCount = 0;
  for (const copies of events.values()) {
    const preferred = copies.find((record) => record.source === "\u8CC7\u91D1\u6D41\u6C34\u5E33") ?? copies[0];
    duplicateRecordCount += copies.length - 1;
    const base = JSON.stringify(signature(preferred));
    const conflicting = copies.filter((record) => record.amount !== null && (JSON.stringify(signature(record)) !== base || !sameDetails(preferred, record)));
    if (conflicting.length > 0) {
      report("duplicate_conflict", "blocking", "\u540C\u4E00\u4E8B\u4EF6\u7684\u5169\u4EFD\u526F\u672C\u5728\u5E33\u6236\u3001\u91D1\u984D\u3001\u65E5\u671F\u3001\u6027\u8CEA\u6216\u532F\u7387\u4E0A\u4E0D\u540C\uFF0C\u9808\u5148\u78BA\u8A8D\u54EA\u4E00\u4EFD\u6B63\u78BA\u3002", copies);
      excluded.add(preferred.id);
      continue;
    }
    unique.push(preferred);
  }
  const working = [];
  for (const record of unique) {
    const date = flowDate(record);
    const amount = parseDecimal(record.amount);
    const classification = defaultClassification(record);
    if (date === null) {
      report("date_missing", "blocking", "\u8CC7\u91D1\u7D00\u9304\u6C92\u6709\u6709\u6548\u65E5\u671F\uFF0C\u672A\u80FD\u6B78\u5165\u4EFB\u4F55\u6708\u4EFD\u3002", [record]);
      excluded.add(record.id);
      continue;
    }
    if (amount === null && classification !== null && !["external", "internal_transfer"].includes(classification)) continue;
    if (amount === null || amount === ZERO || record.type !== "adjustment" && amount < ZERO) {
      report("amount_invalid", "blocking", "\u8CC7\u91D1\u7D00\u9304\u6C92\u6709\u6709\u6548\u91D1\u984D\uFF1B\u5BE6\u7269\u8F49\u5165\u6216\u8F49\u51FA\u9808\u88DC\u4E0A\u7576\u6642\u50F9\u503C\u3002", [record]);
      excluded.add(record.id);
      continue;
    }
    if (!["deposit", "withdrawal", "adjustment"].includes(record.type)) {
      report("type_unknown", "blocking", "\u8CC7\u91D1\u7D00\u9304\u7684\u985E\u578B\u4E0D\u660E\uFF0C\u672A\u80FD\u5224\u65B7\u662F\u5165\u91D1\u9084\u662F\u63D0\u6B3E\u3002", [record]);
      excluded.add(record.id);
      continue;
    }
    if (classification === null) {
      report("adjustment_unclassified", "blocking", "\u300C\u8ABF\u6574\u300D\u7D00\u9304\u672A\u8A3B\u660E\u6027\u8CEA\uFF0C\u9808\u5148\u5206\u985E\u70BA\u5916\u90E8\u8CC7\u91D1\u3001\u8CBB\u7528\u3001\u6536\u76CA\u3001\u501F\u9084\u6B3E\u6216\u4F30\u503C\u8ABF\u6574\u3002", [record]);
      excluded.add(record.id);
      continue;
    }
    const currency = normalizeCurrencyCode(record.currency || "");
    const at = parseInstant(record.effectiveAt);
    if (record.effectiveAt && at === null) {
      report("effective_time_invalid", "review", "\u751F\u6548\u6642\u9593\u7684\u65E5\u671F\u6216\u683C\u5F0F\u7121\u6548\uFF0C\u73FE\u6309\u767B\u8A18\u65E5\u671F\u8655\u7406\uFF0C\u8ACB\u66F4\u6B63\u3002", [record]);
    }
    const registered = record.date ? hongKongMidnight(record.date) : null;
    if (at !== null && registered !== null && (Math.abs(hongKongMidnight(date) - registered) > DAY_MS || record.date.slice(0, 7) !== date.slice(0, 7))) {
      report("effective_date_differs", "review", `\u767B\u8A18\u65E5\u671F\u70BA ${record.date}\uFF0C\u751F\u6548\u65E5\u671F\u70BA ${date}\uFF1B\u73FE\u6309\u751F\u6548\u65E5\u671F\u6B78\u5165\u6708\u4EFD\uFF0C\u8ACB\u78BA\u8A8D\u3002`, [record]);
    }
    const signed = record.type === "withdrawal" ? -amount : amount;
    const { rate, source: fxSource } = resolveFlowRate(record, date, input.fxRatesByDate);
    if (fxSource !== "record" && fxSource !== "fixed_hkd" && record.fxRateToHKD !== null && record.fxRateToHKD !== void 0 && record.fxRateToHKD !== "") {
      report("flow_fx_invalid", "review", rate === null ? "\u7D00\u9304\u660E\u8F09\u7684\u5165\u5E33\u532F\u7387\u7121\u6548\uFF0C\u8ACB\u66F4\u6B63\u3002" : `\u7D00\u9304\u660E\u8F09\u7684\u5165\u5E33\u532F\u7387\u7121\u6548\uFF0C\u73FE\u6539\u7528 ${date} \u5FEB\u7167\u4FDD\u5B58\u7684\u532F\u7387\uFF0C\u8ACB\u66F4\u6B63\u3002`, [record]);
    }
    if (fxSource === "record" && record.fxRateDate && record.fxRateDate !== date) {
      report("flow_fx_date_differs", "review", `\u5165\u5E33\u532F\u7387\u7684\u5831\u50F9\u65E5\u671F\u70BA ${record.fxRateDate}\uFF0C\u8207\u5165\u5E33\u65E5 ${date} \u4E0D\u540C\uFF0C\u8ACB\u78BA\u8A8D\u3002`, [record]);
    }
    if (rate === null) {
      report("flow_fx_missing", "blocking", `\u7F3A\u5C11 ${date} \u7684 ${currency || "\u4E0D\u660E\u5E63\u7A2E"} \u532F\u7387\uFF0C\u672A\u80FD\u628A\u8CC7\u91D1\u63DB\u7B97\u70BA\u6E2F\u5143\u3002`, [record]);
      excluded.add(record.id);
    }
    const hkd = rate === null ? null : multiply(signed, rate);
    const instant = at ?? hongKongMidnight(date);
    working.push({
      record,
      date,
      at,
      signed,
      hkd,
      entry: {
        id: record.id,
        eventId: record.eventId,
        source: record.source,
        accountSource: record.accountSource,
        date,
        effectiveAt: at === null ? null : toHongKongIso(at),
        classification,
        amountLocal: toText(signed),
        currency,
        fxRate: rate === null ? null : toText(rate),
        fxSource,
        ...fxSource === "record" && (record.fxRateSource || record.fxRateDate) ? { fxEvidence: { source: record.fxRateSource || null, date: record.fxRateDate || null } } : {},
        amountHKD: hkd === null ? null : toText(hkd),
        inCalendarMonth: instant >= monthStart && instant < monthEnd,
        inValuationWindow: null
      }
    });
  }
  const similar = /* @__PURE__ */ new Map();
  for (const item of working) {
    const key = [item.record.accountSource, item.date, item.signed, item.entry.currency].join("|");
    similar.set(key, [...similar.get(key) ?? [], item]);
  }
  for (const group of similar.values()) {
    if (group.length > 1) report("possible_duplicate", "review", `${group.length} \u7B46\u7D00\u9304\u540C\u65E5\u3001\u540C\u5E33\u6236\u3001\u540C\u91D1\u984D\uFF0C\u4F46\u8B58\u5225\u78BC\u4E0D\u540C\uFF1B\u5168\u90E8\u5DF2\u8A08\u5165\uFF0C\u8ACB\u78BA\u8A8D\u4E26\u975E\u91CD\u8907\u767B\u8A18\u3002`, group.map((item) => item.record));
  }
  const transferGroups = /* @__PURE__ */ new Map();
  for (const item of working.filter((entry) => entry.entry.classification === "internal_transfer" || entry.record.transferGroupId)) {
    const key = item.record.transferGroupId || `unpaired:${item.record.id}`;
    transferGroups.set(key, [...transferGroups.get(key) ?? [], item]);
  }
  let internalTransferCount = 0;
  let transferFees = ZERO;
  const paired = [];
  for (const group of transferGroups.values()) {
    const legs = group.filter((item) => item.entry.classification === "internal_transfer");
    const fees = group.filter((item) => item.entry.classification === "fee");
    const records = group.map((item) => item.record);
    const incoming = legs.filter((item) => item.signed > ZERO);
    const outgoing = legs.filter((item) => item.signed < ZERO);
    if (!incoming.length || !outgoing.length || legs.some((item) => item.hkd === null)) {
      report("transfer_unpaired", "blocking", "\u5167\u90E8\u8F49\u5E33\u53EA\u6709\u55AE\u908A\u7D00\u9304\uFF0C\u672A\u80FD\u78BA\u8A8D\u662F\u5426\u5916\u90E8\u8CC7\u91D1\u3002", records);
      records.forEach((record) => excluded.add(record.id));
      continue;
    }
    const residual = -sum(legs.map((item) => item.hkd));
    const declaredFee = -sum(fees.map((item) => item.hkd ?? ZERO));
    if (residual < -MONEY_TOLERANCE) {
      report("transfer_mismatch", "blocking", "\u5167\u90E8\u8F49\u5E33\u7684\u8F49\u5165\u591A\u65BC\u8F49\u51FA\uFF0C\u672A\u80FD\u8996\u70BA\u5DF2\u914D\u5C0D\u3002", records, { amountHKD: toText(-residual) });
      records.forEach((record) => excluded.add(record.id));
      continue;
    }
    const sameFee = absolute(residual - declaredFee) <= MONEY_TOLERANCE;
    const fee = residual > MONEY_TOLERANCE && !sameFee ? residual + declaredFee : declaredFee;
    if (residual > MONEY_TOLERANCE && declaredFee === ZERO) {
      report("transfer_fee_implied", "review", "\u8F49\u51FA\u8207\u8F49\u5165\u6709\u5DEE\u984D\uFF0C\u73FE\u6309\u624B\u7E8C\u8CBB\u8655\u7406\u4E26\u8A08\u5165\u6295\u8CC7\u6210\u672C\uFF0C\u8ACB\u78BA\u8A8D\u3002", records, { amountHKD: toText(residual) });
    }
    internalTransferCount += 1;
    transferFees += fee;
    paired.push({ incoming, outgoing, records });
  }
  const external = working.filter((item) => item.entry.classification === "external" && !excluded.has(item.record.id));
  for (const outgoing of external.filter((item) => item.signed < ZERO)) {
    const match = external.find((item) => item.signed > ZERO && item.record.accountSource !== outgoing.record.accountSource && item.hkd !== null && outgoing.hkd !== null && Math.abs(hongKongMidnight(item.date) - hongKongMidnight(outgoing.date)) <= 3 * DAY_MS && absolute(item.hkd + outgoing.hkd) * 100n <= absolute(outgoing.hkd));
    if (match) report("possible_transfer", "review", "\u4E0D\u540C\u5E33\u6236\u5728\u4E09\u65E5\u5167\u6709\u76F8\u8FD1\u7684\u4E00\u51FA\u4E00\u5165\uFF0C\u53EF\u80FD\u662F\u5167\u90E8\u8F49\u5E33\uFF1B\u73FE\u6642\u5206\u5225\u8A08\u70BA\u5916\u90E8\u63D0\u6B3E\u53CA\u5165\u91D1\u3002", [outgoing.record, match.record]);
  }
  const includedInOpening = new Set(params.opening?.includedFlowEventIds ?? []);
  const includedInClosing = new Set(params.closing?.includedFlowEventIds ?? []);
  const reflectedIn = (item, valuationMs, included) => {
    if (included.has(item.record.eventId)) return true;
    if (valuationMs === null) return null;
    if (item.at !== null) return item.at < valuationMs;
    const dayStart = hongKongMidnight(item.date);
    if (dayStart + DAY_MS <= valuationMs) return true;
    if (dayStart >= valuationMs) return false;
    return null;
  };
  const transitOf = ({ incoming, outgoing }, valuationMs, included) => {
    const reflected = (legs) => {
      const states = legs.map((item) => reflectedIn(item, valuationMs, included));
      return states.includes(null) ? null : absolute(sum(legs.filter((_, index) => states[index]).map((item) => item.hkd)));
    };
    const [sent, received] = [reflected(outgoing), reflected(incoming)];
    if (sent === null || received === null) return null;
    const expected = sum(incoming.map((item) => item.hkd));
    return (sent < expected ? sent : expected) - received;
  };
  const transitAt = (valuationMs, includedEventIds = []) => {
    const values = paired.map((group) => transitOf(group, valuationMs, new Set(includedEventIds)));
    return values.includes(null) ? null : sum(values);
  };
  for (const [label, snapshot, valuationMs, included] of [
    ["\u671F\u521D", params.opening, params.openingMs, includedInOpening],
    ["\u671F\u672B", params.closing, params.closingMs, includedInClosing]
  ]) {
    if (!snapshot || valuationMs === null) continue;
    for (const group of paired) {
      const transit = transitOf(group, valuationMs, included);
      if (transit === null) {
        report("transfer_boundary_unknown", "blocking", `\u5167\u90E8\u8F49\u5E33\u8207${label}\u5FEB\u7167\u540C\u65E5\uFF0C\u4F46\u6C92\u6709\u751F\u6548\u6642\u9593\uFF0C\u672A\u80FD\u5224\u65B7\u5FEB\u7167\u662F\u5426\u5DF2\u53CD\u6620\u5169\u908A\u5E33\u6236\u3002`, group.records);
      } else if (transit !== ZERO) {
        report("transfer_in_transit", "review", transit > ZERO ? `${label}\u4F30\u503C\u6642\u6709\u5167\u90E8\u8F49\u5E33\u4ECD\u5728\u9014\u4E2D\uFF0C\u5FEB\u7167\u6C92\u6709\u5305\u62EC\u9019\u7B46\u8CC7\u91D1\uFF1B\u8A08\u7B97\u640D\u76CA\u6642\u5DF2\u88DC\u56DE\u3002` : `${label}\u4F30\u503C\u6642\u6709\u5167\u90E8\u8F49\u5E33\u5DF2\u5230\u5E33\u800C\u672A\u6263\u9664\uFF0C\u5FEB\u7167\u91CD\u8907\u8A08\u5165\uFF1B\u8A08\u7B97\u640D\u76CA\u6642\u5DF2\u5254\u9664\u3002`, group.records, { amountHKD: toText(transit) });
      }
    }
  }
  const calendar = [];
  const window = [];
  let openingAdjustment = ZERO;
  let closingAdjustment = ZERO;
  for (const item of external) {
    if (item.hkd === null) continue;
    const instant = item.at ?? hongKongMidnight(item.date);
    const resolved = {
      id: item.record.id,
      date: item.date,
      at: item.at,
      dayEnd: hongKongMidnight(item.date) + DAY_MS,
      amountHKD: item.hkd
    };
    const inOpening = reflectedIn(item, params.openingMs, includedInOpening);
    const inClosing = reflectedIn(item, params.closingMs, includedInClosing);
    if (item.entry.inCalendarMonth) calendar.push(resolved);
    if (inOpening === null && params.opening || inClosing === null && params.closing) {
      report("boundary_time_unknown", "blocking", "\u8CC7\u91D1\u8207\u5FEB\u7167\u540C\u65E5\uFF0C\u4F46\u6C92\u6709\u751F\u6548\u6642\u9593\uFF0C\u672A\u80FD\u5224\u65B7\u5FEB\u7167\u662F\u5426\u5DF2\u5305\u542B\u9019\u7B46\u8CC7\u91D1\u3002", [item.record], { amountHKD: toText(item.hkd) });
      excluded.add(item.record.id);
      continue;
    }
    item.entry.inValuationWindow = inOpening === false && inClosing === true;
    if (item.entry.inValuationWindow) window.push(resolved);
    if (inOpening && instant >= monthStart) {
      openingAdjustment += item.hkd;
      report("included_in_opening", "info", "\u9019\u7B46\u8CC7\u91D1\u5DF2\u5305\u542B\u5728\u671F\u521D\u4F30\u503C\u5167\uFF0C\u8A08\u7B97\u640D\u76CA\u6642\u4E0D\u518D\u91CD\u8907\u6263\u9664\u3002", [item.record], { amountHKD: toText(item.hkd) });
    } else if (inOpening === false && instant < monthStart) openingAdjustment -= item.hkd;
    if (inClosing && instant >= monthEnd) {
      closingAdjustment += item.hkd;
      report("included_in_closing", "info", "\u9019\u7B46\u8CC7\u91D1\u5C6C\u65BC\u4E0B\u4E00\u500B\u6708\uFF0C\u4F46\u5DF2\u53CD\u6620\u5728\u671F\u672B\u5FEB\u7167\uFF0C\u8A08\u7B97\u640D\u76CA\u6642\u53E6\u884C\u5254\u9664\u3002", [item.record], { amountHKD: toText(item.hkd) });
    } else if (inClosing === false && instant < monthEnd) closingAdjustment -= item.hkd;
  }
  const days = /* @__PURE__ */ new Map();
  const dayOf = (date) => {
    const current = days.get(date) ?? { ledger: ZERO, snapshot: ZERO, status: "no_snapshot", accounts: /* @__PURE__ */ new Set(), ids: [] };
    days.set(date, current);
    return current;
  };
  for (const item of external) {
    if (item.hkd === null) continue;
    const day = dayOf(item.date);
    day.ledger += item.hkd;
    day.accounts.add(item.record.accountSource);
    day.ids.push(item.record.id);
  }
  const recordedDates = new Set((input.snapshotFlows ?? []).filter((entry) => entry.status === "ledger_recorded").map((entry) => entry.date));
  const snapshotFlows = (input.snapshotFlows ?? []).filter((entry) => entry.date >= firstDate && entry.date <= lastDate && (entry.status === "ledger_recorded" || !recordedDates.has(entry.date)));
  for (const entry of snapshotFlows) {
    const amount = parseDecimal(entry.netExternalFlowHKD);
    const known = days.get(entry.date);
    if (!known && (amount === null || amount === ZERO)) continue;
    const day = dayOf(entry.date);
    day.snapshot += amount ?? ZERO;
    day.status = entry.status;
  }
  const windowNet = sum(window.map((flow) => flow.amountHKD));
  const calendarNet = sum(calendar.map((flow) => flow.amountHKD));
  const dayRows = [...days.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, day]) => ({
    date,
    accountSources: [...day.accounts],
    ledgerHKD: toText(day.ledger),
    snapshotHKD: toText(day.snapshot),
    snapshotStatus: day.status,
    differenceHKD: toText(day.ledger - day.snapshot),
    recordIds: day.ids
  }));
  const difference = sum([...days.values()].map((day) => day.ledger - day.snapshot));
  const recorded = sum([...days.values()].map((day) => day.snapshot));
  const accountsIn = (snapshot) => snapshot?.holdings.map((holding) => holding.accountSource) ?? [];
  const requiredAccounts = [.../* @__PURE__ */ new Set([...accountsIn(params.opening), ...accountsIn(params.closing), ...relevant.map((record) => record.accountSource)])].filter(Boolean).sort();
  const digestByAccount = flowDigests(relevant, requiredAccounts, input.fxRatesByDate);
  const confirmations = new Map((input.confirmations ?? []).map((entry) => [entry.accountSource, entry]));
  const confirmedAccounts = requiredAccounts.filter((account) => {
    const confirmation = confirmations.get(account);
    return confirmation !== void 0 && !confirmation.invalidatedAt && confirmation.digest === digestByAccount[account];
  });
  const staleAccounts = requiredAccounts.filter((account) => confirmations.has(account) && !confirmedAccounts.includes(account));
  const blocking = issues.some((entry) => entry.severity === "blocking");
  const status = blocking ? "needs_review" : staleAccounts.length ? "stale" : requiredAccounts.length > 0 && confirmedAccounts.length === requiredAccounts.length ? "verified" : "unverified";
  if (staleAccounts.length) issues.push({ code: "confirmation_stale", area: "flows", severity: "blocking", accountSource: staleAccounts.join("\u3001"), message: "\u78BA\u8A8D\u5F8C\u6D41\u6C34\u6216\u532F\u7387\u6709\u6539\u52D5\uFF0C\u539F\u6709\u78BA\u8A8D\u5DF2\u5931\u6548\uFF0C\u9808\u91CD\u65B0\u6838\u5C0D\u3002" });
  const pending = requiredAccounts.filter((account) => !confirmations.has(account));
  if (pending.length) issues.push({ code: "confirmation_missing", area: "flows", severity: "blocking", accountSource: pending.join("\u3001"), message: "\u5E33\u6236\u6D41\u6C34\u5C1A\u672A\u78BA\u8A8D\u9F4A\u5168\uFF1B\u5FEB\u7167\u6240\u8A18\u7684\u96F6\u503C\u4E0D\u80FD\u8B49\u660E\u6C92\u6709\u51FA\u5165\u91D1\u3002" });
  let differenceReason = null;
  const recordedMismatch = dayRows.some((day) => day.snapshotStatus === "ledger_recorded" && day.differenceHKD !== "0");
  if (difference !== ZERO || recordedMismatch) {
    const onlyDefaultZero = dayRows.every((day) => day.differenceHKD === "0" || day.snapshotStatus !== "ledger_recorded");
    differenceReason = onlyDefaultZero ? status === "verified" ? "\u820A\u5FEB\u7167\u6C92\u6709\u8A18\u9304\u8CC7\u91D1\u6D41\u6C34\uFF0C\u9810\u8A2D\u70BA\u96F6\uFF1B\u73FE\u4EE5\u5DF2\u6838\u5BE6\u7684\u6D41\u6C34\u5E33\u53D6\u4EE3\u3002" : "\u820A\u5FEB\u7167\u6C92\u6709\u8A18\u9304\u8CC7\u91D1\u6D41\u6C34\uFF0C\u9810\u8A2D\u70BA\u96F6\uFF1B\u6D41\u6C34\u5E33\u5C1A\u672A\u6838\u5BE6\u3002" : "\u6D41\u6C34\u5E33\u5728\u5FEB\u7167\u4FDD\u5B58\u5F8C\u6709\u88DC\u767B\u6216\u4FEE\u6539\u3002";
    issues.push({ code: "snapshot_flow_difference", area: "flows", severity: status === "verified" && !recordedMismatch ? "info" : "review", message: differenceReason, amountHKD: toText(difference) });
  }
  const transitText = (valuationMs, snapshot) => {
    const transit = valuationMs === null || !snapshot ? null : transitAt(valuationMs, snapshot.includedFlowEventIds);
    return transit === null ? null : toText(transit);
  };
  return {
    flows: {
      status,
      calendarNetExternalHKD: blocking ? null : toText(calendarNet),
      windowNetExternalHKD: blocking || params.openingMs === null || params.closingMs === null ? null : toText(windowNet),
      snapshotRecordedHKD: toText(recorded),
      differenceHKD: toText(difference),
      differenceReason,
      internalTransferCount,
      internalTransferFeesHKD: toText(transferFees),
      openingTransitHKD: transitText(params.openingMs, params.opening),
      closingTransitHKD: transitText(params.closingMs, params.closing),
      duplicateRecordCount,
      requiredAccounts,
      confirmedAccounts,
      digestByAccount,
      entries: working.map((item) => item.entry).sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id)),
      days: dayRows
    },
    issues,
    calendar,
    window,
    openingAdjustment,
    closingAdjustment,
    transitAt,
    excludedIds: [...excluded],
    movements: working.filter((item) => item.hkd !== null && !excluded.has(item.record.id)).map((item) => {
      const inOpening = reflectedIn(item, params.openingMs, includedInOpening);
      const inClosing = reflectedIn(item, params.closingMs, includedInClosing);
      return {
        record: item.record,
        date: item.date,
        classification: item.entry.classification,
        currency: item.entry.currency,
        local: item.signed,
        rate: parseDecimal(item.entry.fxRate),
        amountHKD: item.hkd,
        inWindow: inOpening === true || inClosing === false ? false : inOpening === null || inClosing === null ? null : true
      };
    })
  };
}
export {
  applyFlowAnnotations,
  defaultClassification,
  flowDate,
  flowDigests,
  reconcileFlows,
  resolveFlowRate
};
