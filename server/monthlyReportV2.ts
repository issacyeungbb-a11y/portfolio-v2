import { Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { applyFlowAnnotations } from '../src/lib/reportV2/flows.js';
import { parseDecimal, sum, toText, ZERO } from '../src/lib/reportV2/decimal.js';
import { buildMonthPeriod, hongKongDate, hongKongMidnight, parseInstant, resolveReportMonth, shiftDate } from '../src/lib/reportV2/period.js';
import type {
  CashFlowRecord, FlowAnnotation, FlowClassification, MonthlyFactsInput, MonthlyFlowReview, MonthlyFlowReviewView,
  SnapshotFlowRecord, SnapshotInput,
} from '../src/types/reportV2';

/** 端點快照缺失時，最多向前後各找五日；使用替代日期會明確標示。 */
const ENDPOINT_TOLERANCE_DAYS = 5;
const CLASSIFICATIONS: FlowClassification[] = ['external', 'internal_transfer', 'fee', 'borrowing', 'income', 'valuation_adjustment'];

/** 新版月報及核對功能的總開關，預設關閉。 */
export const isReportV2Enabled = () => process.env.REPORT_V2_ENABLED === 'true';

export class ReportV2Error extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ReportV2Error';
    this.status = status;
  }
}

export interface ReportV2Dependencies { db?: Firestore; now?: () => number }
type Stored = { id: string } & Record<string, unknown>;

export const reportPortfolioRef = (db: Firestore): DocumentReference => db.collection('portfolio').doc('app');
const reviewRef = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSettings').doc(`report-v2-review-${monthKey}`);

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const numeric = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const instant = (value: unknown) => (value instanceof Timestamp ? value.toDate().toISOString() : text(value));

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
      priceAsOf: instant(holding.quoteAsOf) ?? instant(holding.priceAsOf),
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
const CRYPTO_CENTRE = '加密管理中心';
const FUNDING_PREFIX = 'crypto_funding_';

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
    const fundingId = text(movement.fundingId);
    const key = fundingId ? `crypto-funding:${fundingId}` : `crypto-movement:${movement.id}`;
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

/** 按目標月份的日期範圍讀取，不受「最近若干日」限制，亦不讀取當前持倉或即時匯率。 */
export async function loadMonthlyFactsInput(monthKey: string, dependencies: ReportV2Dependencies & { review?: MonthlyFlowReview } = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = (dependencies.now ?? Date.now)();
  const period = buildMonthPeriod(monthKey);
  const portfolio = reportPortfolioRef(db);
  const from = shiftDate(period.startDate, -ENDPOINT_TOLERANCE_DAYS);
  const to = shiftDate(period.nextStartDate, ENDPOINT_TOLERANCE_DAYS);
  const [snapshotQuery, ledgerQuery, movementQuery, review] = await Promise.all([
    portfolio.collection('portfolioSnapshots').where('date', '>=', from).where('date', '<=', to).get(),
    portfolio.collection('accountCashFlows').get(),
    portfolio.collection('cryptoMovements').where('date', '>=', from).where('date', '<=', to).get(),
    dependencies.review ? Promise.resolve(dependencies.review) : readMonthlyReview(monthKey, { db }),
  ]);
  const rows = (query: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }): Stored[] =>
    query.docs.map((entry) => ({ ...entry.data(), id: entry.id }));
  const snapshots = rows(snapshotQuery).filter((entry) => /^daily-\d{4}-\d{2}-\d{2}$/.test(entry.id));
  const opening = nearest(snapshots, period.startDate);
  const closing = nearest(snapshots, period.nextStartDate);
  const openingInput = opening ? toSnapshotInput(opening) : null;
  const closingInput = closing ? toSnapshotInput(closing) : null;

  const firstDate = [period.startDate, openingInput?.date ?? period.startDate].sort()[0];
  const lastDate = [period.nextStartDate, closingInput?.date ?? period.nextStartDate].sort()[1];
  const inRange = (date: string | null) => date === null || hongKongMidnight(date) === null || (date >= firstDate && date <= lastDate);
  const ledger = rows(ledgerQuery).map(toCashFlow);
  const transfers = cryptoTransferRecords(rows(movementQuery), ledger);
  // 生效時間可令紀錄跨日，故前後各留一日，由計算核心按生效時間歸屬。
  const near = (record: CashFlowRecord) => inRange(record.date) || (record.effectiveAt != null && record.date !== null &&
    record.date >= shiftDate(firstDate, -1) && record.date <= shiftDate(lastDate, 1));
  const records = [...ledger, ...transfers].filter(near)
    .sort((left, right) => `${left.source}|${left.id}`.localeCompare(`${right.source}|${right.id}`));

  const within = snapshots.map((snapshot) => ({ snapshot, input: toSnapshotInput(snapshot) }))
    .filter(({ input }) => input.date >= firstDate && input.date <= lastDate)
    .sort((left, right) => left.input.date.localeCompare(right.input.date));
  const cashFlows = applyFlowAnnotations(records.map(({ note: _note, ...record }) => record), review.annotations);
  // 只有資金進出前後的估值會用於分段計算，其餘不必列入，避免無關改動令版本增加。
  const flowDates = new Set(cashFlows.flatMap((record) => {
    const at = parseInstant(record.effectiveAt);
    const date = at === null ? record.date : hongKongDate(at);
    return date !== null && hongKongMidnight(date) !== null ? [shiftDate(date, -1), date, shiftDate(date, 1)] : [];
  }));
  const input: MonthlyFactsInput = {
    monthKey,
    generatedAt: new Date(now).toISOString(),
    opening: openingInput,
    closing: closingInput,
    valuations: within.filter(({ snapshot, input: entry }) => snapshot !== opening && snapshot !== closing && flowDates.has(entry.date)).map((entry) => entry.input),
    cashFlows,
    snapshotFlows: within.map(({ snapshot }) => toSnapshotFlow(snapshot)),
    fxRatesByDate: Object.fromEntries(within.filter(({ input: entry }) => entry.fxRates && flowDates.has(entry.date)).map(({ input: entry }) => [entry.date, entry.fxRates])),
    confirmations: review.confirmations,
  };
  return { input, review, records, closingDocument: closing };
}

export async function getMonthlyFlowReviewView(month: unknown, dependencies: ReportV2Dependencies = {}): Promise<MonthlyFlowReviewView> {
  const now = (dependencies.now ?? Date.now)();
  const monthKey = parseMonth(month, now);
  const { input, review, records } = await loadMonthlyFactsInput(monthKey, dependencies);
  const facts = buildMonthlyFactsV2(input);
  const effective = new Map(input.cashFlows.map((record) => [`${record.source}|${record.id}`, record]));
  return {
    monthKey, label: facts.period.label, review, facts,
    records: records.map((record) => ({
      ...effective.get(`${record.source}|${record.id}`)!, ...(record.note ? { note: record.note } : {}), annotated: Boolean(review.annotations[record.id]),
    })),
  };
}

export function parseMonth(month: unknown, now: number): string {
  try { return resolveReportMonth(month, now); }
  catch (error) { throw new ReportV2Error(error instanceof Error ? error.message : '報告月份無效。'); }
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
  for (const key of ['fxRateToHKD', 'amountHKD'] as const) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    const parsed = parseDecimal(raw[key]);
    if (parsed === null || parsed <= ZERO) throw new ReportV2Error(key === 'amountHKD' ? '港元價值須為正數。' : '匯率須為正數。');
    annotation[key] = toText(parsed);
  }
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
  const next: MonthlyFlowReview = { ...review, version: review.version + 1, annotations: { ...review.annotations }, confirmations: [...review.confirmations] };
  let detail: Record<string, unknown>;
  const { records, input } = await loadMonthlyFactsInput(monthKey, { db, now: () => now, review });

  if (change.action === 'annotate') {
    const record = records.find((entry) => entry.id === change.recordId);
    if (!record) throw new ReportV2Error('找不到這筆流水，請重新整理。', 404);
    const annotation = parseAnnotation(change.annotation);
    if (annotation.amountHKD && record.amount !== null) throw new ReportV2Error('原始紀錄已有金額，不可在此改寫。');
    if (Object.keys(annotation).length) next.annotations[record.id] = annotation;
    else delete next.annotations[record.id];
    detail = { recordId: record.id, before: review.annotations[record.id] ?? null, after: next.annotations[record.id] ?? null };
  } else if (change.action === 'confirm' || change.action === 'unconfirm') {
    next.confirmations = next.confirmations.filter((entry) => entry.accountSource !== change.accountSource);
    if (change.action === 'confirm') {
      const { flows } = buildMonthlyFactsV2(input);
      const digest = flows.digestByAccount[change.accountSource];
      if (!digest) throw new ReportV2Error('本月沒有這個帳戶。', 404);
      // 使用者確認的必須是伺服器現時所見的同一批流水。
      if (digest !== change.digest) throw new ReportV2Error('流水剛有改動，請重新整理及核對後再確認。', 409);
      next.confirmations.push({ accountSource: change.accountSource, digest, confirmedAt: at });
    }
    detail = { accountSource: change.accountSource };
  } else throw new ReportV2Error('不支援的核對操作。');

  const ref = reviewRef(db, monthKey);
  await db.runTransaction(async (transaction) => {
    const latest = await transaction.get(ref);
    if ((numeric(latest.data()?.version) ?? 0) !== review.version) throw new ReportV2Error('核對紀錄已被更新，請重新整理後再試。', 409);
    transaction.set(ref, { ...next, updatedAt: at });
    transaction.set(ref.collection('history').doc(`v${String(next.version).padStart(5, '0')}`), { version: next.version, at, action: change.action, ...detail });
  });
  return getMonthlyFlowReviewView(monthKey, { db, now: () => now });
}
