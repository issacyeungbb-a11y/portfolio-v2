import { FieldPath, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { applyFlowAnnotations } from '../src/lib/reportV2/flows.js';
import { evidenceOf, markInvalidated } from '../src/lib/reportV2/review.js';
import { parseDecimal, sum, toText, ZERO } from '../src/lib/reportV2/decimal.js';
import { buildMonthPeriod, DAY_MS, hongKongDate, hongKongMidnight, parseInstant, shiftDate, shiftMonth } from '../src/lib/reportV2/period.js';
import { policyAnchorMs } from '../src/lib/reportV2/benchmarks.js';
import { TRACKING_DAYS, TRACKING_LOOKBACK_DAYS } from '../src/lib/reportV2/decisions.js';
import { readMarketData, type MarketNeeds } from './reportV2MarketData.js';
import { classifyAiLayers, readAiOverrides, readDecisionSettings, readPolicySettings, readResearchSettings, readRiskSettings, updateReportSettings } from './reportV2Settings.js';
import { readEvidence, type SavedEvidence } from './reportV2Evidence.js';
import type { PreviousReport } from '../src/lib/reportV2/actions.js';
import { actionText } from '../src/lib/reportV2/presentPhase4.js';
import { attachPhase4 } from '../src/lib/reportV2/phase4.js';
import { readSavedReport } from '../src/lib/reportV2/savedReport.js';
import { themeFinder } from '../src/lib/reportV2/exposure.js';
import { riskInstruments, selectRiskSettings } from '../src/lib/reportV2/risk.js';
import type { SettingsChange } from '../src/lib/reportV2/settings.js';
import { instant, numeric, parseMonth, reportPortfolioRef, ReportV2Error, rows, text, type ReportV2Dependencies, type Stored } from './reportV2Shared.js';
import { CRYPTO_CENTRE, cryptoEventId, cryptoRecords, FUNDING_PREFIX, toPositionCreated, toTradeInput } from './reportV2Trades.js';
import type { ReportSettingsView } from '../src/types/reportV2Settings';
import type {
  CashFlowRecord, FlowAnnotation, FlowClassification, FlowReviewHistoryEntry,
  MonthlyFactsInput, MonthlyFlowReview, MonthlyFlowReviewView, PriceEvidence, ReportFactsV2, ReportV2Flows, SnapshotFlowRecord, SnapshotInput,
} from '../src/types/reportV2';

/** 端點快照缺失時，最多向前後各找五日；使用替代日期會明確標示。 */
const ENDPOINT_TOLERANCE_DAYS = 5;
const CLASSIFICATIONS: FlowClassification[] = ['external', 'internal_transfer', 'fee', 'borrowing', 'income', 'valuation_adjustment'];

/** 新版月報及核對功能的總開關，預設關閉。 */
export const isReportV2Enabled = () => process.env.REPORT_V2_ENABLED === 'true';
export { parseMonth, ReportV2Error, reportPortfolioRef, type ReportV2Dependencies };

const reviewRef = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSettings').doc(`report-v2-review-${monthKey}`);

/** 直接讀取原始快照欄位；缺失的價格、數量或匯率一律保留為空值，不作補數。 */
export function toSnapshotInput(document: Stored): SnapshotInput {
  const rates = document.fxRatesUsed && typeof document.fxRatesUsed === 'object' ? document.fxRatesUsed as Record<string, unknown> : null;
  const holdings = Array.isArray(document.holdings) ? document.holdings as Array<Record<string, unknown>> : [];
  return {
    id: document.id,
    date: text(document.date) ?? document.id.replace(/^daily-/, ''),
    valuationAt: instant(document.capturedAt),
    fxRates: rates ? Object.fromEntries(Object.entries(rates).filter((entry): entry is [string, number] => numeric(entry[1]) !== null)) : null,
    fxSource: text(document.fxSource) ?? undefined,
    ...(document.fxAsOf && typeof document.fxAsOf === 'object' ? { fxAsOf: Object.fromEntries(Object.entries(document.fxAsOf).map(([currency, at]) => [currency, instant(at)])) } : {}),
    storedTotalHKD: numeric(document.totalValueHKD),
    missingAssetCount: numeric(document.missingAssetCount),
    fallbackAssetCount: numeric(document.fallbackAssetCount),
    ...(Array.isArray(document.includedFlowEventIds) ? { includedFlowEventIds: document.includedFlowEventIds.filter((id): id is string => typeof id === 'string') } : {}),
    holdings: holdings.filter((holding) => holding && typeof holding === 'object').map((holding) => ({
      assetId: text(holding.assetId) ?? undefined,
      ticker: text(holding.symbol) ?? text(holding.ticker) ?? '',
      name: text(holding.name) ?? text(holding.assetName) ?? '',
      assetType: text(holding.assetType) ?? 'unknown',
      accountSource: text(holding.accountSource) ?? 'unknown',
      currency: text(holding.currency) ?? '',
      quantity: numeric(holding.quantity),
      price: numeric(holding.currentPrice),
      marketValueHKD: numeric(holding.marketValueHKD),
      averageCost: numeric(holding.averageCost),
      // 舊快照的 priceAsOf 欄其實是抓取價格的時間，不能當作市場報價時間；沒有 quoteAsOf 即為不詳。
      priceAsOf: instant(holding.quoteAsOf),
      ...(holding.priceEvidence && typeof holding.priceEvidence === 'object' ? { priceEvidence: holding.priceEvidence as PriceEvidence } : {}),
      ...(holding.isLiability === true ? { isLiability: true } : {}),
    })),
  };
}

function toSnapshotFlow(document: Stored): SnapshotFlowRecord {
  const capture = document.externalFlowCapture as Record<string, unknown> | undefined;
  if (capture && text(capture.date)) {
    return { date: text(capture.date)!, snapshotId: document.id, netExternalFlowHKD: numeric(capture.netExternalFlowHKD),
      status: capture.status === 'ledger_recorded' ? 'ledger_recorded' : 'unavailable' };
  }
  const amount = numeric(document.netExternalFlowHKD);
  return { date: text(document.date) ?? document.id.replace(/^daily-/, ''), snapshotId: document.id, netExternalFlowHKD: amount,
    // 現有程式從未傳入流水，零值只代表沒有記錄。
    status: amount ? 'ledger_recorded' : 'default_zero' };
}

const LEDGER = '資金流水帳';

function toCashFlow(document: Stored): CashFlowRecord & { note?: string } {
  return {
    id: document.id,
    source: LEDGER,
    eventId: document.id.startsWith(FUNDING_PREFIX) ? `crypto-funding:${document.id.slice(FUNDING_PREFIX.length)}` : document.id,
    accountSource: text(document.accountSource) ?? 'unknown',
    type: text(document.type) ?? 'unknown',
    amount: numeric(document.amount),
    currency: text(document.currency) ?? '',
    date: text(document.date),
    effectiveAt: text(document.effectiveAt),
    recordedAt: instant(document.createdAt),
    classification: CLASSIFICATIONS.includes(document.classification as FlowClassification) ? document.classification as FlowClassification : null,
    transferGroupId: text(document.transferGroupId),
    fxRateToHKD: numeric(document.fxRateToHKD) ?? text(document.fxRateToHKD),
    ...(text(document.fxRateSource) ? { fxRateSource: text(document.fxRateSource) } : {}),
    ...(text(document.fxRateDate) ? { fxRateDate: text(document.fxRateDate) } : {}),
    ...(text(document.note) ? { note: text(document.note)! } : {}),
  };
}

/**
 * 加密管理中心的外部轉入轉出。附有資金編號者是資金帳的副本；
 * 沒有對應資金紀錄者未曾計入流水，列為待核對，不會推定價值。
 */
function cryptoTransferRecords(movements: Stored[], ledger: CashFlowRecord[]): Array<CashFlowRecord & { note?: string }> {
  const funding = new Map(ledger.filter((record) => record.eventId.startsWith('crypto-funding:')).map((record) => [record.eventId, record]));
  const groups = new Map<string, Stored[]>();
  for (const movement of movements.filter((entry) => entry.type === 'transfer_in' || entry.type === 'transfer_out')) {
    const key = cryptoEventId(movement);
    groups.set(key, [...(groups.get(key) ?? []), movement]);
  }
  return [...groups.entries()].flatMap(([eventId, entries]) => {
    const original = funding.get(eventId);
    const onOriginalDate = original ? entries.filter((entry) => text(entry.date) === original.date) : [];
    // 與原資金紀錄同日者為副本；其後的更正會改變當月數量，須另行核對。
    const later = entries.filter((entry) => !onOriginalDate.includes(entry));
    const net = sum(later.map((entry) => {
      const quantity = parseDecimal(entry.quantity) ?? ZERO;
      return entry.type === 'transfer_out' ? -quantity : quantity;
    }));
    const records = onOriginalDate.map((entry) => ({ ...original!, id: entry.id, source: CRYPTO_CENTRE, amount: null }));
    // 同月內登記後又撤回，淨數量為零，無須處理。
    if (!later.length || (eventId.startsWith('crypto-funding:') && net === ZERO)) return records;
    const last = later[later.length - 1];
    return [...records, {
      id: last.id, source: CRYPTO_CENTRE,
      eventId: original ? `${eventId}:correction` : eventId,
      accountSource: 'Crypto', type: net < ZERO ? 'withdrawal' : 'deposit', amount: null, currency: 'HKD', date: text(last.date),
      effectiveAt: null, recordedAt: text(last.createdAt), classification: null, transferGroupId: null, fxRateToHKD: null,
      note: `${original ? '資金紀錄其後更正' : net < ZERO ? '外部轉出' : '外部轉入'}：${toText(net)} ${text(last.symbol) ?? ''}`.trim(),
    }];
  });
}

export async function readMonthlyReview(monthKey: string, dependencies: ReportV2Dependencies = {}): Promise<MonthlyFlowReview> {
  const snapshot = await reviewRef(dependencies.db ?? getFirebaseAdminDb(), monthKey).get();
  return normalizeReview(monthKey, snapshot.data());
}

function normalizeReview(monthKey: string, value: Record<string, unknown> | undefined): MonthlyFlowReview {
  return {
    monthKey,
    version: numeric(value?.version) ?? 0,
    annotations: (value?.annotations ?? {}) as MonthlyFlowReview['annotations'],
    confirmations: Array.isArray(value?.confirmations) ? value.confirmations as MonthlyFlowReview['confirmations'] : [],
  };
}

function nearest(snapshots: Stored[], target: string): Stored | null {
  const distance = (date: string) => Math.abs(hongKongMidnight(date)! - hongKongMidnight(target)!);
  return snapshots.map((snapshot) => ({ snapshot, date: toSnapshotInput(snapshot).date }))
    .filter(({ date }) => hongKongMidnight(date) !== null && distance(date) <= ENDPOINT_TOLERANCE_DAYS * 86_400_000)
    .sort((left, right) => distance(left.date) - distance(right.date) || left.date.localeCompare(right.date))[0]?.snapshot ?? null;
}

const takenOnDate = (snapshot: SnapshotInput) => {
  const at = parseInstant(snapshot.valuationAt);
  return at === null || hongKongDate(at) === snapshot.date;
};

/** 按目標月份的日期範圍讀取，不受「最近若干日」限制，亦不讀取當前持倉或即時匯率。 */
export async function loadMonthlyFactsInput(monthKey: string, dependencies: ReportV2Dependencies & { review?: MonthlyFlowReview } = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const period = buildMonthPeriod(monthKey);
  const portfolio = reportPortfolioRef(db);
  const from = shiftDate(period.startDate, -ENDPOINT_TOLERANCE_DAYS);
  const to = shiftDate(period.nextStartDate, ENDPOINT_TOLERANCE_DAYS);
  // 成交追蹤最長一年，須讀取較早的成交；流水及核對仍只看本月前後。
  const tradesFrom = shiftDate(period.startDate, -TRACKING_LOOKBACK_DAYS);
  const [snapshotQuery, ledgerQuery, movementQuery, tradeQuery, policySettings, decisionSettings, riskSettings, aiOverrides, market, review, previousReview, nextReview] = await Promise.all([
    portfolio.collection('portfolioSnapshots').where('date', '>=', from).where('date', '<=', to).get(),
    portfolio.collection('accountCashFlows').get(),
    portfolio.collection('cryptoMovements').where('date', '>=', tradesFrom).where('date', '<=', to).get(),
    portfolio.collection('assetTransactions').where('date', '>=', tradesFrom).where('date', '<=', to).get(),
    readPolicySettings(db), readDecisionSettings(db), readRiskSettings(db), readAiOverrides(db), readMarketData(monthKey, db),
    dependencies.review ? Promise.resolve(dependencies.review) : readMonthlyReview(monthKey, { db }),
    readMonthlyReview(shiftMonth(monthKey, -1), { db }),
    readMonthlyReview(shiftMonth(monthKey, 1), { db }),
  ]);
  // 註明針對紀錄本身：在相鄰月份把生效時間改到本月的流水，本月亦須看見；本月自己的註明優先。
  const inherited = { ...previousReview.annotations, ...nextReview.annotations };
  const annotations = { ...inherited, ...review.annotations };
  const snapshots = rows(snapshotQuery).filter((entry) => /^daily-\d{4}-\d{2}-\d{2}$/.test(entry.id));
  const opening = nearest(snapshots, period.startDate);
  const closing = nearest(snapshots, period.nextStartDate);
  const openingInput = opening ? toSnapshotInput(opening) : null;
  const closingInput = closing ? toSnapshotInput(closing) : null;

  const firstDate = [period.startDate, openingInput?.date ?? period.startDate].sort()[0];
  const lastDate = [period.nextStartDate, closingInput?.date ?? period.nextStartDate].sort()[1];
  const inRange = (date: string | null) => date === null || hongKongMidnight(date) === null || (date >= firstDate && date <= lastDate);
  const ledger = rows(ledgerQuery).map(toCashFlow);
  const movements = rows(movementQuery);
  const transfers = cryptoTransferRecords(movements.filter((entry) => String(entry.date) >= from), ledger);
  // 登記或生效日期任何一個在範圍內都要讀入，由計算核心按生效日期歸屬；遲登記的資金不可靜默遺漏。
  const near = (record: CashFlowRecord) => {
    const effective = parseInstant(annotations[record.id]?.effectiveAt ?? record.effectiveAt);
    return inRange(record.date) || (effective !== null && inRange(hongKongDate(effective)));
  };
  const candidates = [...ledger, ...transfers];
  const groupOf = (record: CashFlowRecord) => annotations[record.id]?.transferGroupId ?? record.transferGroupId;
  // 跨月到帳的內部轉帳須連同另一邊一併讀入。
  const groups = new Set(candidates.filter(near).map(groupOf).filter(Boolean));
  const records = candidates.filter((record) => near(record) || groups.has(groupOf(record) ?? null))
    .sort((left, right) => `${left.source}|${left.id}`.localeCompare(`${right.source}|${right.id}`));

  const within = snapshots.map((snapshot) => ({ snapshot, input: toSnapshotInput(snapshot) }))
    .filter(({ input }) => input.date >= firstDate && input.date <= lastDate)
    .sort((left, right) => left.input.date.localeCompare(right.input.date));
  const cashFlows = applyFlowAnnotations(records.map(({ note: _note, ...record }) => record), annotations);
  // 只有資金進出前後的估值會用於分段計算，其餘不必列入，避免無關改動令版本增加。
  const flowDates = new Set(cashFlows.flatMap((record) => {
    const at = parseInstant(record.effectiveAt);
    const date = at === null ? record.date : hongKongDate(at);
    return date !== null && hongKongMidnight(date) !== null ? [shiftDate(date, -1), date, shiftDate(date, 1)] : [];
  }));
  const byId = <T extends { id: string }>(list: T[]) => list.sort((left, right) => left.id.localeCompare(right.id));
  const transactions = rows(tradeQuery);
  const crypto = cryptoRecords(movements, ledger);
  const trades = byId([...transactions.flatMap(toTradeInput), ...crypto.trades]);
  const openingAssets = new Set(openingInput?.holdings.map((holding) => holding.assetId));
  const positionMoves = byId([...transactions.flatMap((entry) => toPositionCreated(entry, openingAssets)), ...crypto.moves.filter((move) => String(move.date) >= from)]);
  const openingMs = parseInstant(openingInput?.valuationAt);
  const closingMs = parseInstant(closingInput?.valuationAt);
  const anchorMs = openingMs === null ? null : policyAnchorMs(policySettings.policies, period, openingMs);
  // 成交日、到期日及政策起點的匯率，只取自該日保存的快照。
  const lastKnown = closingInput?.date ?? period.lastDate;
  const targets = trades.flatMap((trade) => (trade.date === null ? [] : TRACKING_DAYS.map((days) => ({ trade, date: shiftDate(trade.date!, days) })))).filter((entry) => entry.date <= lastKnown);
  const rateDates = new Set([...trades, ...positionMoves].flatMap((entry) => (entry.date && hongKongMidnight(entry.date) !== null && entry.date <= lastKnown ? [entry.date] : [])));
  for (const { date } of targets) rateDates.add(date);
  if (anchorMs !== null && anchorMs !== openingMs) rateDates.add(hongKongDate(anchorMs));
  const loaded = new Set(within.map(({ input: entry }) => entry.date));
  const extra = await Promise.all([...rateDates].filter((date) => !loaded.has(date)).sort().map(async (date) => {
    const found = await portfolio.collection('portfolioSnapshots').doc(`daily-${date}`).get();
    return found.exists ? [toSnapshotInput({ ...found.data(), id: `daily-${date}` })] : [];
  }));
  const dated = [...within.map((entry) => entry.input), ...extra.flat()].filter(takenOnDate);
  // 加密資產全天候交易，可用當日快照的價格作到期價；上市證券的快照價未必是當日收市價，不可代用。
  const cryptoPrices = targets.filter(({ trade }) => trade.assetType === 'crypto').flatMap(({ trade, date }) => {
    const held = dated.find((entry) => entry.date === date)?.holdings.find((holding) => holding.assetType === 'crypto' && holding.ticker === trade.ticker && holding.currency === 'USD');
    return held?.price ? [{ ticker: trade.ticker, assetType: 'crypto', currency: 'USD', date, price: held.price, asOf: held.priceAsOf ?? null, source: '當日快照' }] : [];
  });
  const priceHistory = [...new Map(cryptoPrices.map((point) => [`${point.ticker}|${point.date}`, point])).values(), ...(market.priceHistory ?? [])];
  const selectedRisk = selectRiskSettings(riskSettings, closingInput, closingMs, period.lastDate);
  const input: MonthlyFactsInput = {
    monthKey,
    generatedAt: new Date(now).toISOString(),
    opening: openingInput,
    closing: closingInput,
    valuations: within.filter(({ snapshot, input: entry }) => snapshot !== opening && snapshot !== closing && flowDates.has(entry.date)).map((entry) => entry.input),
    cashFlows,
    snapshotFlows: within.map(({ snapshot }) => toSnapshotFlow(snapshot)),
    // 快照日期與拍攝時間不符者，不能證明是當日匯率。
    fxRatesByDate: Object.fromEntries(dated.filter((entry) => entry.fxRates && (flowDates.has(entry.date) || rateDates.has(entry.date))).map((entry) => [entry.date, entry.fxRates!])),
    confirmations: review.confirmations,
    trades,
    positionMoves,
    ...(priceHistory.length ? { priceHistory } : {}),
    ...(market.corporateActions ? { corporateActions: market.corporateActions, corporateActionCoverage: market.corporateActionCoverage } : {}),
    ...(market.benchmarkSeries ? { benchmarkSeries: market.benchmarkSeries } : {}),
    ...(policySettings.policies.length ? { policies: policySettings.policies } : {}),
    ...(decisionSettings.switchLinks.length ? { switchLinks: decisionSettings.switchLinks } : {}),
    risk: { ...selectedRisk, aiLayers: classifyAiLayers(riskInstruments(selectedRisk, closingInput), aiOverrides) },
    ...(decisionSettings.rationales.length ? { rationales: decisionSettings.rationales } : {}),
  };
  const marketNeeds: MarketNeeds | null = openingMs === null || closingMs === null ? null : {
    openingMs, closingMs, anchorMs,
    flowInstants: cashFlows.flatMap((record) => {
      const at = parseInstant(record.effectiveAt) ?? (record.date === null || hongKongMidnight(record.date) === null ? null : hongKongMidnight(record.date)! + DAY_MS);
      return at !== null && at > openingMs && at < closingMs ? [at] : [];
    }),
    trades,
  };
  return { input, review, inherited, records, closingDocument: closing, marketNeeds };
}

/** 把讀取改為經同一交易進行，令保存前的核對與寫入屬同一時點；期間如有改動，資料庫會重做或拒絕整個交易。 */
export function readThrough(db: Firestore, transaction: Transaction): Firestore {
  const wrap = <T extends object>(target: T): T => new Proxy(target, {
    get(source, property) {
      if (property === 'get') return () => transaction.get(source as unknown as DocumentReference);
      const member = Reflect.get(source, property, source) as unknown;
      if (typeof member !== 'function') return member;
      return (...parameters: unknown[]) => {
        const next = member.apply(source, parameters) as unknown;
        return ['collection', 'doc', 'where'].includes(String(property)) ? wrap(next as object) : next;
      };
    },
  });
  return { collection: (path: string) => wrap(db.collection(path)) } as unknown as Firestore;
}

export interface SavedRevision { id: string; revision: number; inputDigest?: string; contextDigest?: string; isTimeoutFallback: boolean; facts?: ReportFactsV2 }

export const revisionRange = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSessions')
  // 編號為四位數字；冒號緊接在數字之後，剛好作為範圍上限。
  .where(FieldPath.documentId(), '>=', `monthly-${monthKey}-r`).where(FieldPath.documentId(), '<', `monthly-${monthKey}-r:`);

export function toRevisions(query: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }): SavedRevision[] {
  return query.docs.map((entry) => {
    const data = entry.data();
    const meta = data.reportV2 as { inputDigest?: string; contextDigest?: string } | undefined;
    return { id: entry.id, revision: Number(entry.id.split('-r').at(-1)), inputDigest: meta?.inputDigest, contextDigest: meta?.contextDigest, isTimeoutFallback: data.isTimeoutFallback === true, facts: (data.reportFactsPayload as { v2?: ReportFactsV2 } | undefined)?.v2 };
  }).filter((entry) => Number.isInteger(entry.revision)).sort((left, right) => left.revision - right.revision);
}

/** 上月最新一份月報。沒有上月月報時為 null；舊版沒有保存的欄位維持空白，不以現時資料補寫。 */
export async function readPreviousReport(db: Firestore, monthKey: string): Promise<PreviousReport | null> {
  const previousMonth = shiftMonth(monthKey, -1);
  const [versions, legacy] = await Promise.all([revisionRange(db, previousMonth).get(), reportPortfolioRef(db).collection('analysisSessions').doc(`monthly-${previousMonth}`).get()]);
  const saved = toRevisions(versions).filter((entry) => entry.facts);
  const latest = saved.at(-1);
  if (latest) return { monthKey: previousMonth, id: latest.id, facts: readSavedReport(latest.facts, {}).facts!, narrative: saved.filter((entry) => entry.facts!.narrative?.status === 'validated').at(-1)?.facts ?? null };
  return legacy.exists ? { monthKey: previousMonth, id: legacy.id, facts: null, narrative: null } : null;
}

/** 在已核對的事實上加入已保存的證據、研究紀錄及上月追蹤；不會連線。 */
export async function withPhase4(facts: ReportFactsV2, db: Firestore, evidence?: Pick<SavedEvidence, 'raw' | 'attempts'>): Promise<ReportFactsV2> {
  const [saved, settings, previous, versions] = await Promise.all([evidence ?? readEvidence(facts.period.monthKey, facts.period, db), readResearchSettings(db), readPreviousReport(db, facts.period.monthKey), revisionRange(db, facts.period.monthKey).get()]);
  // 本月首次訂立的門檻沒有上月紀錄，以本月較早的版本核對。
  const sameMonth = readSavedReport(toRevisions(versions).at(-1)?.facts, {}).facts;
  return attachPhase4(facts, { raw: saved.raw, attempts: saved.attempts, settings, previous, sameMonth });
}

const versionOf = (value: Record<string, unknown> | undefined) => numeric(value?.version) ?? 0;

/** 核對紀錄與歷史在同一交易內寫入；歷史只可新增，不可覆蓋。 */
async function saveReview(db: Firestore, expected: number, next: MonthlyFlowReview, at: string, detail: Omit<FlowReviewHistoryEntry, 'version' | 'at'>): Promise<boolean> {
  const ref = reviewRef(db, next.monthKey);
  return db.runTransaction(async (transaction) => {
    if (versionOf((await transaction.get(ref)).data()) !== expected) return false;
    transaction.set(ref, { ...next, updatedAt: at });
    transaction.create(ref.collection('history').doc(`v${String(next.version).padStart(5, '0')}`), { version: next.version, at, ...detail });
    return true;
  });
}

/** 生成月報時，如發現確認已不相符，即時留下失效紀錄。其他人剛好更新核對紀錄時不作改動，由該次更新自行處理。 */
export async function recordInvalidatedConfirmations(review: MonthlyFlowReview, flows: ReportV2Flows, dependencies: ReportV2Dependencies = {}) {
  const at = new Date((dependencies.now ?? Date.now)()).toISOString();
  const { confirmations, invalidated } = markInvalidated(review.confirmations, flows, at);
  if (invalidated.length === 0) return;
  await saveReview(dependencies.db ?? getFirebaseAdminDb(), review.version, { ...review, version: review.version + 1, confirmations }, at, { action: 'invalidate', invalidated });
}

export async function getMonthlyFlowReviewView(month: unknown, dependencies: ReportV2Dependencies = {}): Promise<MonthlyFlowReviewView> {
  const now = (dependencies.now ?? Date.now)();
  const monthKey = parseMonth(month, now);
  const db = dependencies.db ?? getFirebaseAdminDb();
  const [{ input, review, inherited, records }, savedReports, historyQuery] = await Promise.all([
    loadMonthlyFactsInput(monthKey, dependencies), revisionRange(db, monthKey).get(), reviewRef(db, monthKey).collection('history').get(),
  ]);
  const facts = buildMonthlyFactsV2(input);
  const latest = toRevisions(savedReports).at(-1);
  const effective = new Map(input.cashFlows.map((record) => [`${record.source}|${record.id}`, record]));
  return {
    monthKey, label: facts.period.label, review, facts,
    records: records.map((record) => ({
      ...effective.get(`${record.source}|${record.id}`)!, ...(record.note ? { note: record.note } : {}),
      annotated: Boolean(review.annotations[record.id] ?? inherited[record.id]),
      ...(!review.annotations[record.id] && inherited[record.id] ? { inheritedAnnotation: inherited[record.id] } : {}),
    })),
    history: historyQuery.docs.map((entry) => ({ invalidated: [], ...entry.data() }) as unknown as FlowReviewHistoryEntry)
      .sort((left, right) => right.version - left.version),
    latestReportRevision: latest?.revision ?? null,
    // 研究、證據或跟進項目改變後，已保存的月報同樣需要重新生成。
    reportOutdated: latest !== undefined && (latest.inputDigest !== facts.inputs.inputDigest || latest.contextDigest !== (await withPhase4(facts, db)).inputs.contextDigest),
  };
}

/** 政策組合、交易理由及換倉連結的設定畫面所需資料。 */
/** 期末的不重複資產；沒有數量及金額。 */
const riskHoldings = (closing: SnapshotInput | null) => [...new Map((closing?.holdings ?? []).map((holding) => [
  `${holding.assetType}|${holding.ticker}|${holding.currency}|${holding.assetType === 'cash' ? holding.name : ''}`,
  { ticker: holding.ticker, name: holding.name, assetType: holding.assetType, currency: holding.currency },
])).values()];

async function readTracked(db: Firestore, monthKey: string): Promise<ReportSettingsView['tracked']> {
  const { facts } = readSavedReport(toRevisions(await revisionRange(db, monthKey).get()).at(-1)?.facts, {});
  return (facts?.actions?.items ?? []).map((entry) => ({
    id: entry.id, kind: entry.kind, text: actionText(entry), status: entry.status, ...(facts!.risk?.rules.some((rule) => rule.conflict && entry.id === `rule:${rule.ruleId}`) ? { conflict: entry.blocker! } : {}),
  }));
}
export async function getReportSettingsView(month: unknown, dependencies: ReportV2Dependencies = {}): Promise<ReportSettingsView> {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const monthKey = parseMonth(month, (dependencies.now ?? Date.now)());
  const [{ input }, policy, decisions, risk, research, tracked] = await Promise.all([loadMonthlyFactsInput(monthKey, dependencies), readPolicySettings(db), readDecisionSettings(db), readRiskSettings(db), readResearchSettings(db), readTracked(db, monthKey)]);
  const themesOf = themeFinder(input.risk!);
  return {
    monthKey, policy, decisions, risk, research, tracked,
    instruments: riskHoldings(input.closing).map((entry) => ({ ...entry, ...themesOf(entry) })),
    trades: input.trades!.map(({ id, side, date, ticker, name, quantity, price, currency }) => ({ id, side, date, ticker, ...(name ? { name } : {}), quantity, price, currency }))
      .sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '') || left.id.localeCompare(right.id)),
  };
}

export async function changeReportSettings(month: unknown, change: SettingsChange, expectedVersion: unknown, dependencies: ReportV2Dependencies = {}): Promise<ReportSettingsView> {
  const monthKey = parseMonth(month, (dependencies.now ?? Date.now)());
  const [{ input }, tracked] = await Promise.all([loadMonthlyFactsInput(monthKey, dependencies), readTracked(dependencies.db ?? getFirebaseAdminDb(), monthKey)]);
  await updateReportSettings(change, expectedVersion, input.trades!, { monthKey, tracked: tracked.map((entry) => entry.id) }, dependencies);
  return getReportSettingsView(monthKey, dependencies);
}

export function parseAnnotation(value: unknown): FlowAnnotation {
  if (!value || typeof value !== 'object') throw new ReportV2Error('註明內容無效。');
  const raw = value as Record<string, unknown>;
  const annotation: FlowAnnotation = {};
  if (raw.classification) {
    if (!CLASSIFICATIONS.includes(raw.classification as FlowClassification)) throw new ReportV2Error('流水性質無效。');
    annotation.classification = raw.classification as FlowClassification;
  }
  if (raw.effectiveAt) {
    const time = parseInstant(raw.effectiveAt);
    if (time === null) throw new ReportV2Error('生效時間須包含日期、時間及時區。');
    annotation.effectiveAt = raw.effectiveAt as string;
  }
  if (raw.transferGroupId) {
    if (typeof raw.transferGroupId !== 'string' || !/^[\p{L}\p{N}_-]{1,60}$/u.test(raw.transferGroupId)) throw new ReportV2Error('轉帳配對編號只可使用文字、數字、連字號或底線，最多六十字。');
    annotation.transferGroupId = raw.transferGroupId;
  }
  if (raw.incomeKind) {
    if (raw.incomeKind !== 'dividend' && raw.incomeKind !== 'interest') throw new ReportV2Error('收益性質只可為股息或利息。');
    annotation.incomeKind = raw.incomeKind;
  }
  if (raw.incomeTicker) {
    if (annotation.incomeKind !== 'dividend') throw new ReportV2Error('只有股息才可填寫派息證券代號。');
    if (typeof raw.incomeTicker !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(raw.incomeTicker.trim())) throw new ReportV2Error('派息證券代號無效。');
    annotation.incomeTicker = raw.incomeTicker.trim().toUpperCase();
  }
  for (const key of ['fxRateToHKD', 'amountHKD'] as const) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    const parsed = parseDecimal(raw[key]);
    if (parsed === null || parsed <= ZERO) throw new ReportV2Error(key === 'amountHKD' ? '港元價值須為正數。' : '匯率須為正數。');
    annotation[key] = toText(parsed);
  }
  if (raw.fxRateSource) {
    if (typeof raw.fxRateSource !== 'string' || raw.fxRateSource.length > 80) throw new ReportV2Error('匯率來源最多八十字。');
    annotation.fxRateSource = raw.fxRateSource.trim();
  }
  if (raw.fxRateDate) {
    if (typeof raw.fxRateDate !== 'string' || hongKongMidnight(raw.fxRateDate) === null) throw new ReportV2Error('匯率日期無效。');
    annotation.fxRateDate = raw.fxRateDate;
  }
  if ((annotation.fxRateSource || annotation.fxRateDate) && !annotation.fxRateToHKD) throw new ReportV2Error('填寫匯率來源或日期時，須一併填寫匯率。');
  return annotation;
}

type ReviewAction =
  | { action: 'annotate'; recordId: string; annotation: unknown }
  | { action: 'confirm'; accountSource: string; digest: string }
  | { action: 'unconfirm'; accountSource: string };

/** 只寫入獨立的核對紀錄，不會改動原始流水、快照或任何歷史報告。 */
export async function updateMonthlyReview(
  month: unknown, change: ReviewAction, expectedVersion: unknown, dependencies: ReportV2Dependencies = {},
): Promise<MonthlyFlowReviewView> {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const monthKey = parseMonth(month, now);
  const review = await readMonthlyReview(monthKey, { db });
  if (expectedVersion !== review.version) throw new ReportV2Error('核對紀錄已被更新，請重新整理後再試。', 409);
  const at = new Date(now).toISOString();
  const next: MonthlyFlowReview = { ...review, version: review.version + 1, annotations: { ...review.annotations } };
  let detail: Omit<FlowReviewHistoryEntry, 'version' | 'at' | 'invalidated'>;

  if (change.action === 'annotate') {
    const { records } = await loadMonthlyFactsInput(monthKey, { db, now: () => now, review });
    const record = records.find((entry) => entry.id === change.recordId);
    if (!record) throw new ReportV2Error('找不到這筆流水，請重新整理。', 404);
    const annotation = parseAnnotation(change.annotation);
    if (annotation.amountHKD && record.amount !== null) throw new ReportV2Error('原始紀錄已有金額，不可在此改寫。');
    if (Object.keys(annotation).length) next.annotations[record.id] = annotation;
    else delete next.annotations[record.id];
    detail = { action: 'annotate', recordId: record.id, before: review.annotations[record.id] ?? null, after: next.annotations[record.id] ?? null };
  } else if (change.action === 'confirm' || change.action === 'unconfirm') {
    detail = { action: change.action, accountSource: change.accountSource };
  } else throw new ReportV2Error('不支援的核對操作。');

  // 按改動後的註明重新計算，任何不再相符的確認即時失效並保留原有證據。
  const { flows } = buildMonthlyFactsV2((await loadMonthlyFactsInput(monthKey, { db, now: () => now, review: next })).input);
  const { confirmations, invalidated } = markInvalidated(review.confirmations, flows, at);
  next.confirmations = confirmations;
  if (change.action === 'confirm' || change.action === 'unconfirm') {
    next.confirmations = confirmations.filter((entry) => entry.accountSource !== change.accountSource);
    detail.confirmation = confirmations.find((entry) => entry.accountSource === change.accountSource) ?? null;
  }
  if (change.action === 'confirm') {
    const digest = flows.digestByAccount[change.accountSource];
    if (!digest) throw new ReportV2Error('本月沒有這個帳戶。', 404);
    // 使用者確認的必須是伺服器現時所見的同一批流水及匯率。
    if (digest !== change.digest) throw new ReportV2Error('流水或匯率剛有改動，請重新整理及核對後再確認。', 409);
    detail.confirmation = { accountSource: change.accountSource, digest, confirmedAt: at, evidence: evidenceOf(flows, change.accountSource) };
    next.confirmations.push(detail.confirmation);
  }
  if (!await saveReview(db, review.version, next, at, { ...detail, invalidated })) throw new ReportV2Error('核對紀錄已被更新，請重新整理後再試。', 409);
  return getMonthlyFlowReviewView(monthKey, { db, now: () => now });
}
