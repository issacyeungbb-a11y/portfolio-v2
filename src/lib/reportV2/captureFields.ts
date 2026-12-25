import type { CashFlowRecord, SnapshotFlowCapture } from '../../types/reportV2';
import { multiply, parseDecimal, sum, toNumber, toText, ZERO } from './decimal.js';
import { digestOf } from './digest.js';
import { defaultClassification, flowDate, resolveFlowRate } from './flows.js';
import { parseInstant } from './period.js';

/** 每日快照新增的持倉欄位；只增不改，舊欄位及其數值維持原狀。 */
export function buildHoldingCaptureFields(holding: {
  symbol: string; priceAsOf?: string | null; managedCryptoLiability?: boolean; managedManualPrice?: boolean; priceSourceName?: string;
}) {
  // 人手輸入的價格只有輸入時間；舊版曾自動採納的模型後備價格，其時間可能是查詢時間。兩者均不是市場報價時間。
  const notMarketQuote = holding.managedManualPrice === true || /^(?:manual$|AI price fallback)/.test(holding.priceSourceName ?? '');
  return {
    // 市場報價時間；原有 priceAsOf 欄保存的是抓取價格的時間。
    quoteAsOf: notMarketQuote ? null : holding.priceAsOf ?? null,
    isLiability: holding.managedCryptoLiability === true || holding.symbol === 'CRYPTO-DEBT',
  };
}

/**
 * 記錄上一個完整香港日的帳面流水，令「零」有別於「沒有記錄」。
 * 分類、歸日及匯率規則與月報核對共用。ratesOfDate 必須是流水當日的快照匯率；
 * 沒有當日匯率而紀錄亦沒有明載，即為待核對，不可改用拍攝快照當日（即翌日）的匯率。
 */
export function buildFlowCapture(
  date: string, records: Array<{ id: string } & Record<string, unknown>> | null, ratesOfDate: Record<string, unknown> | null,
): SnapshotFlowCapture {
  if (records === null) return { date, status: 'unavailable', netExternalFlowHKD: null, recordCount: 0, digest: null };
  const rates = { [date]: ratesOfDate as Record<string, number> | null };
  // 已註明在另一日生效的流水屬於該日，不計入本日。
  const entries = records.map((raw) => ({ date, ...raw }) as unknown as CashFlowRecord).filter((record) => (flowDate(record) ?? date) === date)
    .map((record) => {
      const amount = parseDecimal(record.amount);
      const classification = defaultClassification(record);
      const { rate, source } = typeof record.currency === 'string' && record.currency
        ? resolveFlowRate(record, date, rates) : { rate: null, source: 'missing' as const };
      const signed = amount === null || amount === ZERO || (record.type !== 'adjustment' && amount < ZERO) ? null
        : record.type === 'withdrawal' ? -amount : amount;
      const value = classification !== null && classification !== 'external' ? ZERO
        : classification === null || signed === null || rate === null ? null : multiply(signed, rate);
      return { record, amount, classification, fxRate: rate === null ? null : toText(rate), fxSource: source, value };
    });
  const complete = entries.every((entry) => entry.value !== null);
  return {
    date,
    // 任何一筆未能分類或換算，都不可當作已知金額。
    status: complete ? 'ledger_recorded' : 'unavailable',
    netExternalFlowHKD: complete ? toNumber(sum(entries.map((entry) => entry.value!))) : null,
    recordCount: entries.length,
    digest: digestOf(entries.map(({ record, amount, classification, fxRate, fxSource }) => ({
      id: record.id, type: record.type ?? null, amount: amount === null ? null : toText(amount), currency: record.currency ?? null, accountSource: record.accountSource ?? null,
      classification, effectiveAt: parseInstant(record.effectiveAt), fxRate, fxSource,
    })).sort((left, right) => left.id.localeCompare(right.id))),
    rates: entries.map(({ record, fxRate, fxSource }) => ({ id: record.id, fxRate, fxSource })),
  };
}
