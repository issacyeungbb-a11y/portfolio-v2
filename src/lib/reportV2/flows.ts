import type {
  CashFlowRecord, FlowAnnotation, FlowClassification, FlowConfirmation, FlowStatus, MonthlyFactsInput,
  ReportV2Flow, ReportV2Flows, ReportV2Issue, ReportV2ReconciliationDay, SnapshotInput,
} from '../../types/reportV2';
import { normalizeCurrencyCode } from '../currency.js';
import { absolute, decimal, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { digestOf } from './digest.js';
import { DAY_MS, hongKongDate, hongKongMidnight, parseInstant, toHongKongIso } from './period.js';

const MONEY_TOLERANCE = decimal('0.01');

/** 供計算使用的流水；時間未知時 at 為 null，並假設於當日日終生效。 */
export interface ResolvedFlow {
  id: string;
  date: string;
  at: number | null;
  /** 當日日終（翌日零時）。 */
  dayEnd: number;
  amountHKD: Decimal;
}

export interface FlowResult {
  flows: ReportV2Flows;
  issues: ReportV2Issue[];
  /** 自然月內的外部資金。 */
  calendar: ResolvedFlow[];
  /** 兩次估值之間的外部資金。 */
  window: ResolvedFlow[];
  /** 從期初估值移到自然月零時所需剔除的資金。 */
  openingAdjustment: Decimal;
  closingAdjustment: Decimal;
  /** 指定估值時間仍在途中的內部轉帳；正數代表快照漏計，負數代表重複計入，無法判斷時為 null。 */
  transitAt: (valuationMs: number, includedEventIds?: string[]) => Decimal | null;
  excludedIds: string[];
  /** 全部已去重的流水，供損益歸因使用；已剔除未能辨認者。 */
  movements: FlowMovement[];
}

export interface FlowMovement {
  record: CashFlowRecord;
  date: string;
  classification: FlowClassification;
  currency: string;
  /** 以原幣計，流入為正。 */
  local: Decimal;
  rate: Decimal;
  amountHKD: Decimal;
  /** 是否落在兩次估值之間；無法判斷時為 null。 */
  inWindow: boolean | null;
}

/** 把補充註明套用到流水副本，原始紀錄不變。 */
export function applyFlowAnnotations(records: CashFlowRecord[], annotations: Record<string, FlowAnnotation> = {}): CashFlowRecord[] {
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
    // 原始紀錄已有金額時不可改寫。
    if (annotation.amountHKD && record.amount === null) { next.amount = annotation.amountHKD; next.currency = 'HKD'; }
    return next;
  });
}

export const flowDate = (record: Pick<CashFlowRecord, 'date' | 'effectiveAt'>) => {
  const at = parseInstant(record.effectiveAt);
  if (at !== null) return hongKongDate(at);
  return record.date && hongKongMidnight(record.date) !== null ? record.date : null;
};

type SavedRates = MonthlyFactsInput['fxRatesByDate'];

/**
 * 入帳匯率：先用紀錄明載的匯率，其次用同一日快照已保存的匯率；不會套用翌日、即時或固定匯率。
 * 每日快照及月報核對共用這套規則。
 */
export function resolveFlowRate(record: Pick<CashFlowRecord, 'currency' | 'fxRateToHKD'>, date: string, ratesByDate: SavedRates): { rate: Decimal | null; source: ReportV2Flow['fxSource'] } {
  const currency = normalizeCurrencyCode(record.currency || '');
  if (currency === 'HKD') return { rate: ONE, source: 'fixed_hkd' };
  const recorded = parseDecimal(record.fxRateToHKD);
  if (recorded !== null && recorded > ZERO) return { rate: recorded, source: 'record' };
  const saved = parseDecimal(Object.entries(ratesByDate?.[date] ?? {}).find(([code]) => normalizeCurrencyCode(code) === currency)?.[1]);
  return saved !== null && saved > ZERO ? { rate: saved, source: 'snapshot_of_date' } : { rate: null, source: 'missing' };
}

const signature = (record: CashFlowRecord) => ({
  type: record.type,
  amount: parseDecimal(record.amount)?.toString() ?? null,
  currency: normalizeCurrencyCode(record.currency || ''),
  date: flowDate(record),
});

/** 兩份副本均有填寫而數值不同的欄位，同屬衝突；只有一份填寫則不算。 */
function sameDetails(left: CashFlowRecord, right: CashFlowRecord): boolean {
  const details = (record: CashFlowRecord) => [
    record.accountSource || null, record.classification ?? null, record.transferGroupId ?? null,
    parseDecimal(record.fxRateToHKD)?.toString() ?? null, parseInstant(record.effectiveAt),
  ];
  const others = details(right);
  return details(left).every((value, index) => value === null || others[index] === null || value === others[index]);
}

/**
 * 每個帳戶的流水摘要，包括實際採用的入帳匯率。
 * 任何影響計算的改動（包括匯率來源）均令舊有確認失效；只是寫法不同（例如 7.8 與 7.80）則不受影響。
 */
export function flowDigests(records: CashFlowRecord[], accounts: string[], ratesByDate?: SavedRates): Record<string, string> {
  const applied = (record: CashFlowRecord) => {
    const date = flowDate(record);
    if (date === null || parseDecimal(record.amount) === null) return { appliedRate: null, rateSource: null };
    const { rate, source } = resolveFlowRate(record, date, ratesByDate);
    return {
      appliedRate: rate === null ? null : toText(rate), rateSource: source,
      ...(source === 'record' ? { rateEvidence: [record.fxRateSource || null, record.fxRateDate || null] } : {}),
    };
  };
  return Object.fromEntries(accounts.map((account) => [account, digestOf(
    records.filter((record) => record.accountSource === account)
      .map((record) => ({
        ...signature(record), id: record.id, eventId: record.eventId, source: record.source,
        effectiveAt: parseInstant(record.effectiveAt), classification: record.classification ?? null,
        transferGroupId: record.transferGroupId ?? null, ...applied(record),
        // 收益性質影響歸因；沒有註明時不列入，令第一階段的確認維持有效。
        ...(record.incomeKind || record.incomeTicker ? { income: [record.incomeKind ?? null, record.incomeTicker ?? null] } : {}),
      }))
      .sort((left, right) => `${left.source}|${left.id}`.localeCompare(`${right.source}|${right.id}`)),
  )]));
}

export function defaultClassification(record: Pick<CashFlowRecord, 'classification' | 'transferGroupId' | 'type'>): FlowClassification | null {
  if (record.classification) return record.classification;
  if (record.transferGroupId) return 'internal_transfer';
  if (record.type === 'deposit' || record.type === 'withdrawal') return 'external';
  return null;
}

export function reconcileFlows(params: {
  input: MonthlyFactsInput;
  period: { startDate: string; nextStartDate: string };
  openingMs: number | null;
  closingMs: number | null;
  opening: SnapshotInput | null;
  closing: SnapshotInput | null;
}): FlowResult {
  const { input, period } = params;
  const issues: ReportV2Issue[] = [];
  const report = (code: string, severity: ReportV2Issue['severity'], message: string, records: CashFlowRecord[], extra: Partial<ReportV2Issue> = {}) =>
    issues.push({
      code, area: 'flows', severity, message,
      date: records[0] ? flowDate(records[0]) ?? undefined : undefined,
      accountSource: [...new Set(records.map((record) => record.accountSource))].join('、') || undefined,
      source: [...new Set(records.map((record) => record.source))].join('、') || undefined,
      recordIds: records.map((record) => record.id),
      ...extra,
    });

  const monthStart = hongKongMidnight(period.startDate)!;
  const monthEnd = hongKongMidnight(period.nextStartDate)!;
  const firstDate = [period.startDate, params.openingMs === null ? null : hongKongDate(params.openingMs)]
    .filter((value): value is string => value !== null).sort()[0];
  const lastDate = [period.nextStartDate, params.closingMs === null ? null : hongKongDate(params.closingMs)]
    .filter((value): value is string => value !== null).sort().at(-1)!;

  // 只處理兩端估值及自然月所涵蓋日期內的紀錄；沒有有效日期者不能推定屬於其他月份。
  const inPeriod = (record: CashFlowRecord) => {
    const date = flowDate(record);
    return date === null || (date >= firstDate && date <= lastDate);
  };
  // 內部轉帳可能跨月到帳，同組的另一邊須一併取用才可配對。
  const groupsInPeriod = new Set(input.cashFlows.filter(inPeriod).map((record) => record.transferGroupId).filter(Boolean));
  const relevant = input.cashFlows.filter((record) => inPeriod(record) || groupsInPeriod.has(record.transferGroupId ?? ''));
  const excluded = new Set<string>();

  // 一、按原始事件識別碼去重。
  const events = new Map<string, CashFlowRecord[]>();
  for (const record of relevant) {
    const key = record.eventId || `${record.source}:${record.id}`;
    events.set(key, [...(events.get(key) ?? []), record]);
  }
  const unique: CashFlowRecord[] = [];
  let duplicateRecordCount = 0;
  for (const copies of events.values()) {
    const preferred = copies.find((record) => record.source === '資金流水帳') ?? copies[0];
    duplicateRecordCount += copies.length - 1;
    const base = JSON.stringify(signature(preferred));
    const conflicting = copies.filter((record) => record.amount !== null &&
      (JSON.stringify(signature(record)) !== base || !sameDetails(preferred, record)));
    if (conflicting.length > 0) {
      report('duplicate_conflict', 'blocking', '同一事件的兩份副本在帳戶、金額、日期、性質或匯率上不同，須先確認哪一份正確。', copies);
      excluded.add(preferred.id);
      continue;
    }
    unique.push(preferred);
  }

  // 二、基本資料、性質及入帳日匯率。
  interface Working { record: CashFlowRecord; date: string; at: number | null; signed: Decimal; hkd: Decimal | null; entry: ReportV2Flow }
  const working: Working[] = [];
  for (const record of unique) {
    const date = flowDate(record);
    const amount = parseDecimal(record.amount);
    const classification = defaultClassification(record);
    if (date === null) {
      report('date_missing', 'blocking', '資金紀錄沒有有效日期，未能歸入任何月份。', [record]);
      excluded.add(record.id);
      continue;
    }
    // 已註明為非資金進出者（例如數量更正），沒有金額亦不影響計算。
    if (amount === null && classification !== null && !['external', 'internal_transfer'].includes(classification)) continue;
    if (amount === null || amount === ZERO || (record.type !== 'adjustment' && amount < ZERO)) {
      report('amount_invalid', 'blocking', '資金紀錄沒有有效金額；實物轉入或轉出須補上當時價值。', [record]);
      excluded.add(record.id);
      continue;
    }
    if (!['deposit', 'withdrawal', 'adjustment'].includes(record.type)) {
      report('type_unknown', 'blocking', '資金紀錄的類型不明，未能判斷是入金還是提款。', [record]);
      excluded.add(record.id);
      continue;
    }
    if (classification === null) {
      report('adjustment_unclassified', 'blocking', '「調整」紀錄未註明性質，須先分類為外部資金、費用、收益、借還款或估值調整。', [record]);
      excluded.add(record.id);
      continue;
    }
    const currency = normalizeCurrencyCode(record.currency || '');
    const at = parseInstant(record.effectiveAt);
    if (record.effectiveAt && at === null) {
      report('effective_time_invalid', 'review', '生效時間的日期或格式無效，現按登記日期處理，請更正。', [record]);
    }
    const registered = record.date ? hongKongMidnight(record.date) : null;
    if (at !== null && registered !== null && (Math.abs(hongKongMidnight(date)! - registered) > DAY_MS || record.date!.slice(0, 7) !== date.slice(0, 7))) {
      report('effective_date_differs', 'review', `登記日期為 ${record.date}，生效日期為 ${date}；現按生效日期歸入月份，請確認。`, [record]);
    }
    const signed = record.type === 'withdrawal' ? -amount : amount;
    const { rate, source: fxSource } = resolveFlowRate(record, date, input.fxRatesByDate);
    if (fxSource !== 'record' && fxSource !== 'fixed_hkd' && record.fxRateToHKD !== null && record.fxRateToHKD !== undefined && record.fxRateToHKD !== '') {
      report('flow_fx_invalid', 'review', rate === null ? '紀錄明載的入帳匯率無效，請更正。' : `紀錄明載的入帳匯率無效，現改用 ${date} 快照保存的匯率，請更正。`, [record]);
    }
    if (fxSource === 'record' && record.fxRateDate && record.fxRateDate !== date) {
      report('flow_fx_date_differs', 'review', `入帳匯率的報價日期為 ${record.fxRateDate}，與入帳日 ${date} 不同，請確認。`, [record]);
    }
    if (rate === null) {
      report('flow_fx_missing', 'blocking', `缺少 ${date} 的 ${currency || '不明幣種'} 匯率，未能把資金換算為港元。`, [record]);
      excluded.add(record.id);
    }
    const hkd = rate === null ? null : multiply(signed, rate);
    const instant = at ?? hongKongMidnight(date)!;
    working.push({
      record, date, at, signed, hkd,
      entry: {
        id: record.id, eventId: record.eventId, source: record.source, accountSource: record.accountSource, date,
        effectiveAt: at === null ? null : toHongKongIso(at), classification,
        amountLocal: toText(signed), currency, fxRate: rate === null ? null : toText(rate), fxSource,
        ...(fxSource === 'record' && (record.fxRateSource || record.fxRateDate) ? { fxEvidence: { source: record.fxRateSource || null, date: record.fxRateDate || null } } : {}),
        amountHKD: hkd === null ? null : toText(hkd),
        inCalendarMonth: instant >= monthStart && instant < monthEnd,
        inValuationWindow: null,
      },
    });
  }

  // 三、同日同額但識別碼不同者全部保留，只提示複核。
  const similar = new Map<string, Working[]>();
  for (const item of working) {
    const key = [item.record.accountSource, item.date, item.signed, item.entry.currency].join('|');
    similar.set(key, [...(similar.get(key) ?? []), item]);
  }
  for (const group of similar.values()) {
    if (group.length > 1) report('possible_duplicate', 'review', `${group.length} 筆紀錄同日、同帳戶、同金額，但識別碼不同；全部已計入，請確認並非重複登記。`, group.map((item) => item.record));
  }

  // 四、內部轉帳雙邊配對，剔除本金並保留手續費。
  const transferGroups = new Map<string, Working[]>();
  for (const item of working.filter((entry) => entry.entry.classification === 'internal_transfer' || entry.record.transferGroupId)) {
    const key = item.record.transferGroupId || `unpaired:${item.record.id}`;
    transferGroups.set(key, [...(transferGroups.get(key) ?? []), item]);
  }
  let internalTransferCount = 0;
  let transferFees = ZERO;
  const paired: Array<{ incoming: Working[]; outgoing: Working[]; records: CashFlowRecord[] }> = [];
  for (const group of transferGroups.values()) {
    const legs = group.filter((item) => item.entry.classification === 'internal_transfer');
    const fees = group.filter((item) => item.entry.classification === 'fee');
    const records = group.map((item) => item.record);
    const incoming = legs.filter((item) => item.signed > ZERO);
    const outgoing = legs.filter((item) => item.signed < ZERO);
    if (!incoming.length || !outgoing.length || legs.some((item) => item.hkd === null)) {
      report('transfer_unpaired', 'blocking', '內部轉帳只有單邊紀錄，未能確認是否外部資金。', records);
      records.forEach((record) => excluded.add(record.id));
      continue;
    }
    const residual = -sum(legs.map((item) => item.hkd!));
    const declaredFee = -sum(fees.map((item) => item.hkd ?? ZERO));
    if (residual < -MONEY_TOLERANCE) {
      report('transfer_mismatch', 'blocking', '內部轉帳的轉入多於轉出，未能視為已配對。', records, { amountHKD: toText(-residual) });
      records.forEach((record) => excluded.add(record.id));
      continue;
    }
    // 手續費可另列一筆，或已包含在轉出與轉入的差額內。
    const sameFee = absolute(residual - declaredFee) <= MONEY_TOLERANCE;
    const fee = residual > MONEY_TOLERANCE && !sameFee ? residual + declaredFee : declaredFee;
    if (residual > MONEY_TOLERANCE && declaredFee === ZERO) {
      report('transfer_fee_implied', 'review', '轉出與轉入有差額，現按手續費處理並計入投資成本，請確認。', records, { amountHKD: toText(residual) });
    }
    internalTransferCount += 1;
    transferFees += fee;
    paired.push({ incoming, outgoing, records });
  }
  const external = working.filter((item) => item.entry.classification === 'external' && !excluded.has(item.record.id));
  for (const outgoing of external.filter((item) => item.signed < ZERO)) {
    const match = external.find((item) => item.signed > ZERO && item.record.accountSource !== outgoing.record.accountSource &&
      item.hkd !== null && outgoing.hkd !== null &&
      Math.abs(hongKongMidnight(item.date)! - hongKongMidnight(outgoing.date)!) <= 3 * DAY_MS &&
      absolute(item.hkd + outgoing.hkd) * 100n <= absolute(outgoing.hkd));
    if (match) report('possible_transfer', 'review', '不同帳戶在三日內有相近的一出一入，可能是內部轉帳；現時分別計為外部提款及入金。', [outgoing.record, match.record]);
  }

  // 五、按實際估值時間判斷每筆資金是否已包含在兩端估值內。
  const includedInOpening = new Set(params.opening?.includedFlowEventIds ?? []);
  const includedInClosing = new Set(params.closing?.includedFlowEventIds ?? []);
  /** 估值是否已反映該筆資金；無法判斷時回傳 null。 */
  const reflectedIn = (item: Working, valuationMs: number | null, included: Set<string>): boolean | null => {
    if (included.has(item.record.eventId)) return true;
    if (valuationMs === null) return null;
    if (item.at !== null) return item.at < valuationMs;
    const dayStart = hongKongMidnight(item.date)!;
    if (dayStart + DAY_MS <= valuationMs) return true;
    if (dayStart >= valuationMs) return false;
    return null;
  };
  /** 一組轉帳在估值時的途中資金：已轉出而應到帳者，減去已到帳者。 */
  const transitOf = ({ incoming, outgoing }: typeof paired[number], valuationMs: number, included: Set<string>): Decimal | null => {
    const reflected = (legs: Working[]) => {
      const states = legs.map((item) => reflectedIn(item, valuationMs, included));
      return states.includes(null) ? null : absolute(sum(legs.filter((_, index) => states[index]).map((item) => item.hkd!)));
    };
    const [sent, received] = [reflected(outgoing), reflected(incoming)];
    if (sent === null || received === null) return null;
    const expected = sum(incoming.map((item) => item.hkd!));
    return (sent < expected ? sent : expected) - received;
  };
  const transitAt: FlowResult['transitAt'] = (valuationMs, includedEventIds = []) => {
    const values = paired.map((group) => transitOf(group, valuationMs, new Set(includedEventIds)));
    return values.includes(null) ? null : sum(values as Decimal[]);
  };
  for (const [label, snapshot, valuationMs, included] of [
    ['期初', params.opening, params.openingMs, includedInOpening], ['期末', params.closing, params.closingMs, includedInClosing],
  ] as const) {
    if (!snapshot || valuationMs === null) continue;
    for (const group of paired) {
      const transit = transitOf(group, valuationMs, included);
      if (transit === null) {
        report('transfer_boundary_unknown', 'blocking', `內部轉帳與${label}快照同日，但沒有生效時間，未能判斷快照是否已反映兩邊帳戶。`, group.records);
      } else if (transit !== ZERO) {
        report('transfer_in_transit', 'review', transit > ZERO
          ? `${label}估值時有內部轉帳仍在途中，快照沒有包括這筆資金；計算損益時已補回。`
          : `${label}估值時有內部轉帳已到帳而未扣除，快照重複計入；計算損益時已剔除。`, group.records, { amountHKD: toText(transit) });
      }
    }
  }
  const calendar: ResolvedFlow[] = [];
  const window: ResolvedFlow[] = [];
  let openingAdjustment = ZERO;
  let closingAdjustment = ZERO;
  for (const item of external) {
    if (item.hkd === null) continue;
    const instant = item.at ?? hongKongMidnight(item.date)!;
    const resolved: ResolvedFlow = {
      id: item.record.id, date: item.date, at: item.at, dayEnd: hongKongMidnight(item.date)! + DAY_MS, amountHKD: item.hkd,
    };
    const inOpening = reflectedIn(item, params.openingMs, includedInOpening);
    const inClosing = reflectedIn(item, params.closingMs, includedInClosing);
    if (item.entry.inCalendarMonth) calendar.push(resolved);
    if ((inOpening === null && params.opening) || (inClosing === null && params.closing)) {
      report('boundary_time_unknown', 'blocking', '資金與快照同日，但沒有生效時間，未能判斷快照是否已包含這筆資金。', [item.record], { amountHKD: toText(item.hkd) });
      excluded.add(item.record.id);
      continue;
    }
    item.entry.inValuationWindow = inOpening === false && inClosing === true;
    if (item.entry.inValuationWindow) window.push(resolved);
    if (inOpening && instant >= monthStart) {
      openingAdjustment += item.hkd;
      report('included_in_opening', 'info', '這筆資金已包含在期初估值內，計算損益時不再重複扣除。', [item.record], { amountHKD: toText(item.hkd) });
    } else if (inOpening === false && instant < monthStart) openingAdjustment -= item.hkd;
    if (inClosing && instant >= monthEnd) {
      closingAdjustment += item.hkd;
      report('included_in_closing', 'info', '這筆資金屬於下一個月，但已反映在期末快照，計算損益時另行剔除。', [item.record], { amountHKD: toText(item.hkd) });
    } else if (inClosing === false && instant < monthEnd) closingAdjustment -= item.hkd;
  }

  // 六、逐日核對快照所記流水與資金流水帳。
  const days = new Map<string, { ledger: Decimal; snapshot: Decimal; status: ReportV2ReconciliationDay['snapshotStatus']; accounts: Set<string>; ids: string[] }>();
  const dayOf = (date: string) => {
    const current = days.get(date) ?? { ledger: ZERO, snapshot: ZERO, status: 'no_snapshot' as const, accounts: new Set<string>(), ids: [] };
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
  // 同一日如同時有舊式零值及新式逐日紀錄，以後者為準。
  const recordedDates = new Set((input.snapshotFlows ?? []).filter((entry) => entry.status === 'ledger_recorded').map((entry) => entry.date));
  const snapshotFlows = (input.snapshotFlows ?? []).filter((entry) => entry.date >= firstDate && entry.date <= lastDate &&
    (entry.status === 'ledger_recorded' || !recordedDates.has(entry.date)));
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
    date, accountSources: [...day.accounts], ledgerHKD: toText(day.ledger), snapshotHKD: toText(day.snapshot),
    snapshotStatus: day.status, differenceHKD: toText(day.ledger - day.snapshot), recordIds: day.ids,
  }));
  const difference = sum([...days.values()].map((day) => day.ledger - day.snapshot));
  const recorded = sum([...days.values()].map((day) => day.snapshot));

  // 七、每個相關帳戶都須由使用者確認，而且確認後流水沒有改動。
  const accountsIn = (snapshot: SnapshotInput | null) => snapshot?.holdings.map((holding) => holding.accountSource) ?? [];
  const requiredAccounts = [...new Set([...accountsIn(params.opening), ...accountsIn(params.closing), ...relevant.map((record) => record.accountSource)])]
    .filter(Boolean).sort();
  const digestByAccount = flowDigests(relevant, requiredAccounts, input.fxRatesByDate);
  const confirmations = new Map<string, FlowConfirmation>((input.confirmations ?? []).map((entry) => [entry.accountSource, entry]));
  const confirmedAccounts = requiredAccounts.filter((account) => {
    const confirmation = confirmations.get(account);
    return confirmation !== undefined && !confirmation.invalidatedAt && confirmation.digest === digestByAccount[account];
  });
  const staleAccounts = requiredAccounts.filter((account) => confirmations.has(account) && !confirmedAccounts.includes(account));
  const blocking = issues.some((entry) => entry.severity === 'blocking');
  const status: FlowStatus = blocking ? 'needs_review'
    : staleAccounts.length ? 'stale'
    : requiredAccounts.length > 0 && confirmedAccounts.length === requiredAccounts.length ? 'verified'
    : 'unverified';
  if (staleAccounts.length) issues.push({ code: 'confirmation_stale', area: 'flows', severity: 'blocking', accountSource: staleAccounts.join('、'), message: '確認後流水或匯率有改動，原有確認已失效，須重新核對。' });
  const pending = requiredAccounts.filter((account) => !confirmations.has(account));
  if (pending.length) issues.push({ code: 'confirmation_missing', area: 'flows', severity: 'blocking', accountSource: pending.join('、'), message: '帳戶流水尚未確認齊全；快照所記的零值不能證明沒有出入金。' });

  let differenceReason: string | null = null;
  // 快照確有記錄而金額不同，屬事後改動；即使流水已確認，亦須列明。
  const recordedMismatch = dayRows.some((day) => day.snapshotStatus === 'ledger_recorded' && day.differenceHKD !== '0');
  if (difference !== ZERO || recordedMismatch) {
    const onlyDefaultZero = dayRows.every((day) => day.differenceHKD === '0' || day.snapshotStatus !== 'ledger_recorded');
    differenceReason = onlyDefaultZero
      ? status === 'verified' ? '舊快照沒有記錄資金流水，預設為零；現以已核實的流水帳取代。' : '舊快照沒有記錄資金流水，預設為零；流水帳尚未核實。'
      : '流水帳在快照保存後有補登或修改。';
    issues.push({ code: 'snapshot_flow_difference', area: 'flows', severity: status === 'verified' && !recordedMismatch ? 'info' : 'review', message: differenceReason, amountHKD: toText(difference) });
  }

  const transitText = (valuationMs: number | null, snapshot: SnapshotInput | null) => {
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
      days: dayRows,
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
        record: item.record, date: item.date, classification: item.entry.classification, currency: item.entry.currency,
        local: item.signed, rate: parseDecimal(item.entry.fxRate)!, amountHKD: item.hkd!,
        inWindow: inOpening === true || inClosing === false ? false : inOpening === null || inClosing === null ? null : true,
      };
    }),
  };
}
