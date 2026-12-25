import { FieldPath } from "firebase-admin/firestore";
import { getFirebaseAdminDb } from "./firebaseAdmin.js";
import { buildMonthlyFactsV2 } from "../src/lib/reportV2/buildFacts.js";
import { applyFlowAnnotations } from "../src/lib/reportV2/flows.js";
import { evidenceOf, markInvalidated } from "../src/lib/reportV2/review.js";
import { parseDecimal, sum, toText, ZERO } from "../src/lib/reportV2/decimal.js";
import { buildMonthPeriod, DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, shiftMonth } from "../src/lib/reportV2/period.js";
import { policyAnchorMs } from "../src/lib/reportV2/benchmarks.js";
import { TRACKING_DAYS, TRACKING_LOOKBACK_DAYS } from "../src/lib/reportV2/decisions.js";
import { readMarketData } from "./reportV2MarketData.js";
import { classifyAiLayers, readAiOverrides, readDecisionSettings, readPolicySettings, readResearchSettings, readRiskSettings, updateReportSettings } from "./reportV2Settings.js";
import { readEvidence } from "./reportV2Evidence.js";
import { actionText } from "../src/lib/reportV2/presentPhase4.js";
import { attachPhase4 } from "../src/lib/reportV2/phase4.js";
import { readSavedReport } from "../src/lib/reportV2/savedReport.js";
import { themeFinder } from "../src/lib/reportV2/exposure.js";
import { riskInstruments, selectRiskSettings } from "../src/lib/reportV2/risk.js";
import { instant, numeric, parseMonth, reportPortfolioRef, ReportV2Error, rows, text } from "./reportV2Shared.js";
import { CRYPTO_CENTRE, cryptoEventId, cryptoRecords, FUNDING_PREFIX, toPositionCreated, toTradeInput } from "./reportV2Trades.js";
const ENDPOINT_TOLERANCE_DAYS = 5;
const CLASSIFICATIONS = ["external", "internal_transfer", "fee", "borrowing", "income", "valuation_adjustment"];
const isReportV2Enabled = () => process.env.REPORT_V2_ENABLED === "true";
const reviewRef = (db, monthKey) => reportPortfolioRef(db).collection("analysisSettings").doc(`report-v2-review-${monthKey}`);
function toSnapshotInput(document) {
  const rates = document.fxRatesUsed && typeof document.fxRatesUsed === "object" ? document.fxRatesUsed : null;
  const holdings = Array.isArray(document.holdings) ? document.holdings : [];
  return {
    id: document.id,
    date: text(document.date) ?? document.id.replace(/^daily-/, ""),
    valuationAt: instant(document.capturedAt),
    fxRates: rates ? Object.fromEntries(Object.entries(rates).filter((entry) => numeric(entry[1]) !== null)) : null,
    fxSource: text(document.fxSource) ?? void 0,
    ...document.fxAsOf && typeof document.fxAsOf === "object" ? { fxAsOf: Object.fromEntries(Object.entries(document.fxAsOf).map(([currency, at]) => [currency, instant(at)])) } : {},
    storedTotalHKD: numeric(document.totalValueHKD),
    missingAssetCount: numeric(document.missingAssetCount),
    fallbackAssetCount: numeric(document.fallbackAssetCount),
    ...Array.isArray(document.includedFlowEventIds) ? { includedFlowEventIds: document.includedFlowEventIds.filter((id) => typeof id === "string") } : {},
    holdings: holdings.filter((holding) => holding && typeof holding === "object").map((holding) => ({
      assetId: text(holding.assetId) ?? void 0,
      ticker: text(holding.symbol) ?? text(holding.ticker) ?? "",
      name: text(holding.name) ?? text(holding.assetName) ?? "",
      assetType: text(holding.assetType) ?? "unknown",
      accountSource: text(holding.accountSource) ?? "unknown",
      currency: text(holding.currency) ?? "",
      quantity: numeric(holding.quantity),
      price: numeric(holding.currentPrice),
      marketValueHKD: numeric(holding.marketValueHKD),
      averageCost: numeric(holding.averageCost),
      // 舊快照的 priceAsOf 欄其實是抓取價格的時間，不能當作市場報價時間；沒有 quoteAsOf 即為不詳。
      priceAsOf: instant(holding.quoteAsOf),
      ...holding.priceEvidence && typeof holding.priceEvidence === "object" ? { priceEvidence: holding.priceEvidence } : {},
      ...holding.isLiability === true ? { isLiability: true } : {}
    }))
  };
}
function toSnapshotFlow(document) {
  const capture = document.externalFlowCapture;
  if (capture && text(capture.date)) {
    return {
      date: text(capture.date),
      snapshotId: document.id,
      netExternalFlowHKD: numeric(capture.netExternalFlowHKD),
      status: capture.status === "ledger_recorded" ? "ledger_recorded" : "unavailable"
    };
  }
  const amount = numeric(document.netExternalFlowHKD);
  return {
    date: text(document.date) ?? document.id.replace(/^daily-/, ""),
    snapshotId: document.id,
    netExternalFlowHKD: amount,
    // 現有程式從未傳入流水，零值只代表沒有記錄。
    status: amount ? "ledger_recorded" : "default_zero"
  };
}
const LEDGER = "\u8CC7\u91D1\u6D41\u6C34\u5E33";
function toCashFlow(document) {
  return {
    id: document.id,
    source: LEDGER,
    eventId: document.id.startsWith(FUNDING_PREFIX) ? `crypto-funding:${document.id.slice(FUNDING_PREFIX.length)}` : document.id,
    accountSource: text(document.accountSource) ?? "unknown",
    type: text(document.type) ?? "unknown",
    amount: numeric(document.amount),
    currency: text(document.currency) ?? "",
    date: text(document.date),
    effectiveAt: text(document.effectiveAt),
    recordedAt: instant(document.createdAt),
    classification: CLASSIFICATIONS.includes(document.classification) ? document.classification : null,
    transferGroupId: text(document.transferGroupId),
    fxRateToHKD: numeric(document.fxRateToHKD) ?? text(document.fxRateToHKD),
    ...text(document.fxRateSource) ? { fxRateSource: text(document.fxRateSource) } : {},
    ...text(document.fxRateDate) ? { fxRateDate: text(document.fxRateDate) } : {},
    ...text(document.note) ? { note: text(document.note) } : {}
  };
}
function cryptoTransferRecords(movements, ledger) {
  const funding = new Map(ledger.filter((record) => record.eventId.startsWith("crypto-funding:")).map((record) => [record.eventId, record]));
  const groups = /* @__PURE__ */ new Map();
  for (const movement of movements.filter((entry) => entry.type === "transfer_in" || entry.type === "transfer_out")) {
    const key = cryptoEventId(movement);
    groups.set(key, [...groups.get(key) ?? [], movement]);
  }
  return [...groups.entries()].flatMap(([eventId, entries]) => {
    const original = funding.get(eventId);
    const onOriginalDate = original ? entries.filter((entry) => text(entry.date) === original.date) : [];
    const later = entries.filter((entry) => !onOriginalDate.includes(entry));
    const net = sum(later.map((entry) => {
      const quantity = parseDecimal(entry.quantity) ?? ZERO;
      return entry.type === "transfer_out" ? -quantity : quantity;
    }));
    const records = onOriginalDate.map((entry) => ({ ...original, id: entry.id, source: CRYPTO_CENTRE, amount: null }));
    if (!later.length || eventId.startsWith("crypto-funding:") && net === ZERO) return records;
    const last = later[later.length - 1];
    return [...records, {
      id: last.id,
      source: CRYPTO_CENTRE,
      eventId: original ? `${eventId}:correction` : eventId,
      accountSource: "Crypto",
      type: net < ZERO ? "withdrawal" : "deposit",
      amount: null,
      currency: "HKD",
      date: text(last.date),
      effectiveAt: null,
      recordedAt: text(last.createdAt),
      classification: null,
      transferGroupId: null,
      fxRateToHKD: null,
      note: `${original ? "\u8CC7\u91D1\u7D00\u9304\u5176\u5F8C\u66F4\u6B63" : net < ZERO ? "\u5916\u90E8\u8F49\u51FA" : "\u5916\u90E8\u8F49\u5165"}\uFF1A${toText(net)} ${text(last.symbol) ?? ""}`.trim()
    }];
  });
}
async function readMonthlyReview(monthKey, dependencies = {}) {
  const snapshot = await reviewRef(dependencies.db ?? getFirebaseAdminDb(), monthKey).get();
  return normalizeReview(monthKey, snapshot.data());
}
function normalizeReview(monthKey, value) {
  return {
    monthKey,
    version: numeric(value?.version) ?? 0,
    annotations: value?.annotations ?? {},
    confirmations: Array.isArray(value?.confirmations) ? value.confirmations : []
  };
}
function nearest(snapshots, target) {
  const distance = (date) => Math.abs(hongKongMidnight(date) - hongKongMidnight(target));
  return snapshots.map((snapshot) => ({ snapshot, date: toSnapshotInput(snapshot).date })).filter(({ date }) => hongKongMidnight(date) !== null && distance(date) <= ENDPOINT_TOLERANCE_DAYS * 864e5).sort((left, right) => distance(left.date) - distance(right.date) || left.date.localeCompare(right.date))[0]?.snapshot ?? null;
}
const takenOnDate = (snapshot) => {
  const at = parseInstant(snapshot.valuationAt);
  return at === null || hongKongDate(at) === snapshot.date;
};
async function loadMonthlyFactsInput(monthKey, dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const period = buildMonthPeriod(monthKey);
  const portfolio = reportPortfolioRef(db);
  const from = shiftDate(period.startDate, -ENDPOINT_TOLERANCE_DAYS);
  const to = shiftDate(period.nextStartDate, ENDPOINT_TOLERANCE_DAYS);
  const tradesFrom = shiftDate(period.startDate, -TRACKING_LOOKBACK_DAYS);
  const [snapshotQuery, ledgerQuery, movementQuery, tradeQuery, policySettings, decisionSettings, riskSettings, aiOverrides, market, review, previousReview, nextReview] = await Promise.all([
    portfolio.collection("portfolioSnapshots").where("date", ">=", from).where("date", "<=", to).get(),
    portfolio.collection("accountCashFlows").get(),
    portfolio.collection("cryptoMovements").where("date", ">=", tradesFrom).where("date", "<=", to).get(),
    portfolio.collection("assetTransactions").where("date", ">=", tradesFrom).where("date", "<=", to).get(),
    readPolicySettings(db),
    readDecisionSettings(db),
    readRiskSettings(db),
    readAiOverrides(db),
    readMarketData(monthKey, db),
    dependencies.review ? Promise.resolve(dependencies.review) : readMonthlyReview(monthKey, { db }),
    readMonthlyReview(shiftMonth(monthKey, -1), { db }),
    readMonthlyReview(shiftMonth(monthKey, 1), { db })
  ]);
  const inherited = { ...previousReview.annotations, ...nextReview.annotations };
  const annotations = { ...inherited, ...review.annotations };
  const snapshots = rows(snapshotQuery).filter((entry) => /^daily-\d{4}-\d{2}-\d{2}$/.test(entry.id));
  const opening = nearest(snapshots, period.startDate);
  const closing = nearest(snapshots, period.nextStartDate);
  const openingInput = opening ? toSnapshotInput(opening) : null;
  const closingInput = closing ? toSnapshotInput(closing) : null;
  const firstDate = [period.startDate, openingInput?.date ?? period.startDate].sort()[0];
  const lastDate = [period.nextStartDate, closingInput?.date ?? period.nextStartDate].sort()[1];
  const inRange = (date) => date === null || hongKongMidnight(date) === null || date >= firstDate && date <= lastDate;
  const ledger = rows(ledgerQuery).map(toCashFlow);
  const movements = rows(movementQuery);
  const transfers = cryptoTransferRecords(movements.filter((entry) => String(entry.date) >= from), ledger);
  const near = (record) => {
    const effective = parseInstant(annotations[record.id]?.effectiveAt ?? record.effectiveAt);
    return inRange(record.date) || effective !== null && inRange(hongKongDate(effective));
  };
  const candidates = [...ledger, ...transfers];
  const groupOf = (record) => annotations[record.id]?.transferGroupId ?? record.transferGroupId;
  const groups = new Set(candidates.filter(near).map(groupOf).filter(Boolean));
  const records = candidates.filter((record) => near(record) || groups.has(groupOf(record) ?? null)).sort((left, right) => `${left.source}|${left.id}`.localeCompare(`${right.source}|${right.id}`));
  const within = snapshots.map((snapshot) => ({ snapshot, input: toSnapshotInput(snapshot) })).filter(({ input: input2 }) => input2.date >= firstDate && input2.date <= lastDate).sort((left, right) => left.input.date.localeCompare(right.input.date));
  const cashFlows = applyFlowAnnotations(records.map(({ note: _note, ...record }) => record), annotations);
  const flowDates = new Set(cashFlows.flatMap((record) => {
    const at = parseInstant(record.effectiveAt);
    const date = at === null ? record.date : hongKongDate(at);
    return date !== null && hongKongMidnight(date) !== null ? [shiftDate(date, -1), date, shiftDate(date, 1)] : [];
  }));
  const byId = (list) => list.sort((left, right) => left.id.localeCompare(right.id));
  const transactions = rows(tradeQuery);
  const crypto = cryptoRecords(movements, ledger);
  const trades = byId([...transactions.flatMap(toTradeInput), ...crypto.trades]);
  const openingAssets = new Set(openingInput?.holdings.map((holding) => holding.assetId));
  const positionMoves = byId([...transactions.flatMap((entry) => toPositionCreated(entry, openingAssets)), ...crypto.moves.filter((move) => String(move.date) >= from)]);
  const openingMs = parseInstant(openingInput?.valuationAt);
  const closingMs = parseInstant(closingInput?.valuationAt);
  const anchorMs = openingMs === null ? null : policyAnchorMs(policySettings.policies, period, openingMs);
  const lastKnown = closingInput?.date ?? period.lastDate;
  const targets = trades.flatMap((trade) => trade.date === null ? [] : TRACKING_DAYS.map((days) => ({ trade, date: shiftDate(trade.date, days) }))).filter((entry) => entry.date <= lastKnown);
  const rateDates = new Set([...trades, ...positionMoves].flatMap((entry) => entry.date && hongKongMidnight(entry.date) !== null && entry.date <= lastKnown ? [entry.date] : []));
  for (const { date } of targets) rateDates.add(date);
  if (anchorMs !== null && anchorMs !== openingMs) rateDates.add(hongKongDate(anchorMs));
  const loaded = new Set(within.map(({ input: entry }) => entry.date));
  const extra = await Promise.all([...rateDates].filter((date) => !loaded.has(date)).sort().map(async (date) => {
    const found = await portfolio.collection("portfolioSnapshots").doc(`daily-${date}`).get();
    return found.exists ? [toSnapshotInput({ ...found.data(), id: `daily-${date}` })] : [];
  }));
  const dated = [...within.map((entry) => entry.input), ...extra.flat()].filter(takenOnDate);
  const cryptoPrices = targets.filter(({ trade }) => trade.assetType === "crypto").flatMap(({ trade, date }) => {
    const held = dated.find((entry) => entry.date === date)?.holdings.find((holding) => holding.assetType === "crypto" && holding.ticker === trade.ticker && holding.currency === "USD");
    return held?.price ? [{ ticker: trade.ticker, assetType: "crypto", currency: "USD", date, price: held.price, asOf: held.priceAsOf ?? null, source: "\u7576\u65E5\u5FEB\u7167" }] : [];
  });
  const priceHistory = [...new Map(cryptoPrices.map((point) => [`${point.ticker}|${point.date}`, point])).values(), ...market.priceHistory ?? []];
  const selectedRisk = selectRiskSettings(riskSettings, closingInput, closingMs, period.lastDate);
  const input = {
    monthKey,
    generatedAt: new Date(now).toISOString(),
    opening: openingInput,
    closing: closingInput,
    valuations: within.filter(({ snapshot, input: entry }) => snapshot !== opening && snapshot !== closing && flowDates.has(entry.date)).map((entry) => entry.input),
    cashFlows,
    snapshotFlows: within.map(({ snapshot }) => toSnapshotFlow(snapshot)),
    // 快照日期與拍攝時間不符者，不能證明是當日匯率。
    fxRatesByDate: Object.fromEntries(dated.filter((entry) => entry.fxRates && (flowDates.has(entry.date) || rateDates.has(entry.date))).map((entry) => [entry.date, entry.fxRates])),
    confirmations: review.confirmations,
    trades,
    positionMoves,
    ...priceHistory.length ? { priceHistory } : {},
    ...market.corporateActions ? { corporateActions: market.corporateActions, corporateActionCoverage: market.corporateActionCoverage } : {},
    ...market.benchmarkSeries ? { benchmarkSeries: market.benchmarkSeries } : {},
    ...policySettings.policies.length ? { policies: policySettings.policies } : {},
    ...decisionSettings.switchLinks.length ? { switchLinks: decisionSettings.switchLinks } : {},
    risk: { ...selectedRisk, aiLayers: classifyAiLayers(riskInstruments(selectedRisk, closingInput), aiOverrides) },
    ...decisionSettings.rationales.length ? { rationales: decisionSettings.rationales } : {}
  };
  const marketNeeds = openingMs === null || closingMs === null ? null : {
    openingMs,
    closingMs,
    anchorMs,
    flowInstants: cashFlows.flatMap((record) => {
      const at = parseInstant(record.effectiveAt) ?? (record.date === null || hongKongMidnight(record.date) === null ? null : hongKongMidnight(record.date) + DAY_MS);
      return at !== null && at > openingMs && at < closingMs ? [at] : [];
    }),
    trades
  };
  return { input, review, inherited, records, closingDocument: closing, marketNeeds };
}
function readThrough(db, transaction) {
  const wrap = (target) => new Proxy(target, {
    get(source, property) {
      if (property === "get") return () => transaction.get(source);
      const member = Reflect.get(source, property, source);
      if (typeof member !== "function") return member;
      return (...parameters) => {
        const next = member.apply(source, parameters);
        return ["collection", "doc", "where"].includes(String(property)) ? wrap(next) : next;
      };
    }
  });
  return { collection: (path) => wrap(db.collection(path)) };
}
const revisionRange = (db, monthKey) => reportPortfolioRef(db).collection("analysisSessions").where(FieldPath.documentId(), ">=", `monthly-${monthKey}-r`).where(FieldPath.documentId(), "<", `monthly-${monthKey}-r:`);
function toRevisions(query) {
  return query.docs.map((entry) => {
    const data = entry.data();
    const meta = data.reportV2;
    return { id: entry.id, revision: Number(entry.id.split("-r").at(-1)), inputDigest: meta?.inputDigest, contextDigest: meta?.contextDigest, isTimeoutFallback: data.isTimeoutFallback === true, facts: data.reportFactsPayload?.v2 };
  }).filter((entry) => Number.isInteger(entry.revision)).sort((left, right) => left.revision - right.revision);
}
async function readPreviousReport(db, monthKey) {
  const previousMonth = shiftMonth(monthKey, -1);
  const [versions, legacy] = await Promise.all([revisionRange(db, previousMonth).get(), reportPortfolioRef(db).collection("analysisSessions").doc(`monthly-${previousMonth}`).get()]);
  const saved = toRevisions(versions).filter((entry) => entry.facts);
  const latest = saved.at(-1);
  if (latest) return { monthKey: previousMonth, id: latest.id, facts: readSavedReport(latest.facts, {}).facts, narrative: saved.filter((entry) => entry.facts.narrative?.status === "validated").at(-1)?.facts ?? null };
  return legacy.exists ? { monthKey: previousMonth, id: legacy.id, facts: null, narrative: null } : null;
}
async function withPhase4(facts, db, evidence) {
  const [saved, settings, previous, versions] = await Promise.all([evidence ?? readEvidence(facts.period.monthKey, facts.period, db), readResearchSettings(db), readPreviousReport(db, facts.period.monthKey), revisionRange(db, facts.period.monthKey).get()]);
  const sameMonth = readSavedReport(toRevisions(versions).at(-1)?.facts, {}).facts;
  return attachPhase4(facts, { raw: saved.raw, attempts: saved.attempts, settings, previous, sameMonth });
}
const versionOf = (value) => numeric(value?.version) ?? 0;
async function saveReview(db, expected, next, at, detail) {
  const ref = reviewRef(db, next.monthKey);
  return db.runTransaction(async (transaction) => {
    if (versionOf((await transaction.get(ref)).data()) !== expected) return false;
    transaction.set(ref, { ...next, updatedAt: at });
    transaction.create(ref.collection("history").doc(`v${String(next.version).padStart(5, "0")}`), { version: next.version, at, ...detail });
    return true;
  });
}
async function recordInvalidatedConfirmations(review, flows, dependencies = {}) {
  const at = new Date((dependencies.now ?? Date.now)()).toISOString();
  const { confirmations, invalidated } = markInvalidated(review.confirmations, flows, at);
  if (invalidated.length === 0) return;
  await saveReview(dependencies.db ?? getFirebaseAdminDb(), review.version, { ...review, version: review.version + 1, confirmations }, at, { action: "invalidate", invalidated });
}
async function getMonthlyFlowReviewView(month, dependencies = {}) {
  const now = (dependencies.now ?? Date.now)();
  const monthKey = parseMonth(month, now);
  const db = dependencies.db ?? getFirebaseAdminDb();
  const [{ input, review, inherited, records }, savedReports, historyQuery] = await Promise.all([
    loadMonthlyFactsInput(monthKey, dependencies),
    revisionRange(db, monthKey).get(),
    reviewRef(db, monthKey).collection("history").get()
  ]);
  const facts = buildMonthlyFactsV2(input);
  const latest = toRevisions(savedReports).at(-1);
  const effective = new Map(input.cashFlows.map((record) => [`${record.source}|${record.id}`, record]));
  return {
    monthKey,
    label: facts.period.label,
    review,
    facts,
    records: records.map((record) => ({
      ...effective.get(`${record.source}|${record.id}`),
      ...record.note ? { note: record.note } : {},
      annotated: Boolean(review.annotations[record.id] ?? inherited[record.id]),
      ...!review.annotations[record.id] && inherited[record.id] ? { inheritedAnnotation: inherited[record.id] } : {}
    })),
    history: historyQuery.docs.map((entry) => ({ invalidated: [], ...entry.data() })).sort((left, right) => right.version - left.version),
    latestReportRevision: latest?.revision ?? null,
    // 研究、證據或跟進項目改變後，已保存的月報同樣需要重新生成。
    reportOutdated: latest !== void 0 && (latest.inputDigest !== facts.inputs.inputDigest || latest.contextDigest !== (await withPhase4(facts, db)).inputs.contextDigest)
  };
}
const riskHoldings = (closing) => [...new Map((closing?.holdings ?? []).map((holding) => [
  `${holding.assetType}|${holding.ticker}|${holding.currency}|${holding.assetType === "cash" ? holding.name : ""}`,
  { ticker: holding.ticker, name: holding.name, assetType: holding.assetType, currency: holding.currency }
])).values()];
async function readTracked(db, monthKey) {
  const { facts } = readSavedReport(toRevisions(await revisionRange(db, monthKey).get()).at(-1)?.facts, {});
  return (facts?.actions?.items ?? []).map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    text: actionText(entry),
    status: entry.status,
    ...facts.risk?.rules.some((rule) => rule.conflict && entry.id === `rule:${rule.ruleId}`) ? { conflict: entry.blocker } : {}
  }));
}
async function getReportSettingsView(month, dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const monthKey = parseMonth(month, (dependencies.now ?? Date.now)());
  const [{ input }, policy, decisions, risk, research, tracked] = await Promise.all([loadMonthlyFactsInput(monthKey, dependencies), readPolicySettings(db), readDecisionSettings(db), readRiskSettings(db), readResearchSettings(db), readTracked(db, monthKey)]);
  const themesOf = themeFinder(input.risk);
  return {
    monthKey,
    policy,
    decisions,
    risk,
    research,
    tracked,
    instruments: riskHoldings(input.closing).map((entry) => ({ ...entry, ...themesOf(entry) })),
    trades: input.trades.map(({ id, side, date, ticker, name, quantity, price, currency }) => ({ id, side, date, ticker, ...name ? { name } : {}, quantity, price, currency })).sort((left, right) => (right.date ?? "").localeCompare(left.date ?? "") || left.id.localeCompare(right.id))
  };
}
async function changeReportSettings(month, change, expectedVersion, dependencies = {}) {
  const monthKey = parseMonth(month, (dependencies.now ?? Date.now)());
  const [{ input }, tracked] = await Promise.all([loadMonthlyFactsInput(monthKey, dependencies), readTracked(dependencies.db ?? getFirebaseAdminDb(), monthKey)]);
  await updateReportSettings(change, expectedVersion, input.trades, { monthKey, tracked: tracked.map((entry) => entry.id) }, dependencies);
  return getReportSettingsView(monthKey, dependencies);
}
function parseAnnotation(value) {
  if (!value || typeof value !== "object") throw new ReportV2Error("\u8A3B\u660E\u5167\u5BB9\u7121\u6548\u3002");
  const raw = value;
  const annotation = {};
  if (raw.classification) {
    if (!CLASSIFICATIONS.includes(raw.classification)) throw new ReportV2Error("\u6D41\u6C34\u6027\u8CEA\u7121\u6548\u3002");
    annotation.classification = raw.classification;
  }
  if (raw.effectiveAt) {
    const time = parseInstant(raw.effectiveAt);
    if (time === null) throw new ReportV2Error("\u751F\u6548\u6642\u9593\u9808\u5305\u542B\u65E5\u671F\u3001\u6642\u9593\u53CA\u6642\u5340\u3002");
    annotation.effectiveAt = raw.effectiveAt;
  }
  if (raw.transferGroupId) {
    if (typeof raw.transferGroupId !== "string" || !/^[\p{L}\p{N}_-]{1,60}$/u.test(raw.transferGroupId)) throw new ReportV2Error("\u8F49\u5E33\u914D\u5C0D\u7DE8\u865F\u53EA\u53EF\u4F7F\u7528\u6587\u5B57\u3001\u6578\u5B57\u3001\u9023\u5B57\u865F\u6216\u5E95\u7DDA\uFF0C\u6700\u591A\u516D\u5341\u5B57\u3002");
    annotation.transferGroupId = raw.transferGroupId;
  }
  if (raw.incomeKind) {
    if (raw.incomeKind !== "dividend" && raw.incomeKind !== "interest") throw new ReportV2Error("\u6536\u76CA\u6027\u8CEA\u53EA\u53EF\u70BA\u80A1\u606F\u6216\u5229\u606F\u3002");
    annotation.incomeKind = raw.incomeKind;
  }
  if (raw.incomeTicker) {
    if (annotation.incomeKind !== "dividend") throw new ReportV2Error("\u53EA\u6709\u80A1\u606F\u624D\u53EF\u586B\u5BEB\u6D3E\u606F\u8B49\u5238\u4EE3\u865F\u3002");
    if (typeof raw.incomeTicker !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(raw.incomeTicker.trim())) throw new ReportV2Error("\u6D3E\u606F\u8B49\u5238\u4EE3\u865F\u7121\u6548\u3002");
    annotation.incomeTicker = raw.incomeTicker.trim().toUpperCase();
  }
  for (const key of ["fxRateToHKD", "amountHKD"]) {
    if (raw[key] === void 0 || raw[key] === null || raw[key] === "") continue;
    const parsed = parseDecimal(raw[key]);
    if (parsed === null || parsed <= ZERO) throw new ReportV2Error(key === "amountHKD" ? "\u6E2F\u5143\u50F9\u503C\u9808\u70BA\u6B63\u6578\u3002" : "\u532F\u7387\u9808\u70BA\u6B63\u6578\u3002");
    annotation[key] = toText(parsed);
  }
  if (raw.fxRateSource) {
    if (typeof raw.fxRateSource !== "string" || raw.fxRateSource.length > 80) throw new ReportV2Error("\u532F\u7387\u4F86\u6E90\u6700\u591A\u516B\u5341\u5B57\u3002");
    annotation.fxRateSource = raw.fxRateSource.trim();
  }
  if (raw.fxRateDate) {
    if (typeof raw.fxRateDate !== "string" || hongKongMidnight(raw.fxRateDate) === null) throw new ReportV2Error("\u532F\u7387\u65E5\u671F\u7121\u6548\u3002");
    annotation.fxRateDate = raw.fxRateDate;
  }
  if ((annotation.fxRateSource || annotation.fxRateDate) && !annotation.fxRateToHKD) throw new ReportV2Error("\u586B\u5BEB\u532F\u7387\u4F86\u6E90\u6216\u65E5\u671F\u6642\uFF0C\u9808\u4E00\u4F75\u586B\u5BEB\u532F\u7387\u3002");
  return annotation;
}
async function updateMonthlyReview(month, change, expectedVersion, dependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const monthKey = parseMonth(month, now);
  const review = await readMonthlyReview(monthKey, { db });
  if (expectedVersion !== review.version) throw new ReportV2Error("\u6838\u5C0D\u7D00\u9304\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u5F8C\u518D\u8A66\u3002", 409);
  const at = new Date(now).toISOString();
  const next = { ...review, version: review.version + 1, annotations: { ...review.annotations } };
  let detail;
  if (change.action === "annotate") {
    const { records } = await loadMonthlyFactsInput(monthKey, { db, now: () => now, review });
    const record = records.find((entry) => entry.id === change.recordId);
    if (!record) throw new ReportV2Error("\u627E\u4E0D\u5230\u9019\u7B46\u6D41\u6C34\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u3002", 404);
    const annotation = parseAnnotation(change.annotation);
    if (annotation.amountHKD && record.amount !== null) throw new ReportV2Error("\u539F\u59CB\u7D00\u9304\u5DF2\u6709\u91D1\u984D\uFF0C\u4E0D\u53EF\u5728\u6B64\u6539\u5BEB\u3002");
    if (Object.keys(annotation).length) next.annotations[record.id] = annotation;
    else delete next.annotations[record.id];
    detail = { action: "annotate", recordId: record.id, before: review.annotations[record.id] ?? null, after: next.annotations[record.id] ?? null };
  } else if (change.action === "confirm" || change.action === "unconfirm") {
    detail = { action: change.action, accountSource: change.accountSource };
  } else throw new ReportV2Error("\u4E0D\u652F\u63F4\u7684\u6838\u5C0D\u64CD\u4F5C\u3002");
  const { flows } = buildMonthlyFactsV2((await loadMonthlyFactsInput(monthKey, { db, now: () => now, review: next })).input);
  const { confirmations, invalidated } = markInvalidated(review.confirmations, flows, at);
  next.confirmations = confirmations;
  if (change.action === "confirm" || change.action === "unconfirm") {
    next.confirmations = confirmations.filter((entry) => entry.accountSource !== change.accountSource);
    detail.confirmation = confirmations.find((entry) => entry.accountSource === change.accountSource) ?? null;
  }
  if (change.action === "confirm") {
    const digest = flows.digestByAccount[change.accountSource];
    if (!digest) throw new ReportV2Error("\u672C\u6708\u6C92\u6709\u9019\u500B\u5E33\u6236\u3002", 404);
    if (digest !== change.digest) throw new ReportV2Error("\u6D41\u6C34\u6216\u532F\u7387\u525B\u6709\u6539\u52D5\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u53CA\u6838\u5C0D\u5F8C\u518D\u78BA\u8A8D\u3002", 409);
    detail.confirmation = { accountSource: change.accountSource, digest, confirmedAt: at, evidence: evidenceOf(flows, change.accountSource) };
    next.confirmations.push(detail.confirmation);
  }
  if (!await saveReview(db, review.version, next, at, { ...detail, invalidated })) throw new ReportV2Error("\u6838\u5C0D\u7D00\u9304\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u6574\u7406\u5F8C\u518D\u8A66\u3002", 409);
  return getMonthlyFlowReviewView(monthKey, { db, now: () => now });
}
export {
  ReportV2Error,
  changeReportSettings,
  getMonthlyFlowReviewView,
  getReportSettingsView,
  isReportV2Enabled,
  loadMonthlyFactsInput,
  parseAnnotation,
  parseMonth,
  readMonthlyReview,
  readPreviousReport,
  readThrough,
  recordInvalidatedConfirmations,
  reportPortfolioRef,
  revisionRange,
  toRevisions,
  toSnapshotInput,
  updateMonthlyReview,
  withPhase4
};
