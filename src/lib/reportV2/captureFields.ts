import type { SnapshotFlowCapture } from '../../types/reportV2';
import { parseDecimal, sum, toNumber, ZERO } from './decimal.js';
import { digestOf } from './digest.js';
import { convertStrict, normalizeFxRates } from './valuation.js';

/** 每日快照新增的持倉欄位；只增不改，舊欄位及其數值維持原狀。 */
export function buildHoldingCaptureFields(holding: { symbol: string; priceAsOf?: string | null; managedCryptoLiability?: boolean }) {
  return {
    // 市場報價時間；原有 priceAsOf 欄保存的是抓取價格的時間。
    quoteAsOf: holding.priceAsOf ?? null,
    isLiability: holding.managedCryptoLiability === true || holding.symbol === 'CRYPTO-DEBT',
  };
}

/** 記錄上一個完整香港日的帳面流水，令「零」有別於「沒有記錄」。 */
export function buildFlowCapture(
  date: string, records: Array<{ id: string } & Record<string, unknown>> | null, rates: Record<string, unknown>,
): SnapshotFlowCapture {
  if (records === null) return { date, status: 'unavailable', netExternalFlowHKD: null, recordCount: 0, digest: null };
  const table = normalizeFxRates(rates);
  const signed = records.map((record) => {
    const amount = parseDecimal(record.amount);
    const classification = record.classification ?? (record.type === 'deposit' || record.type === 'withdrawal' ? 'external' : null);
    if (classification !== null && classification !== 'external') return ZERO;
    if (classification === null || amount === null || typeof record.currency !== 'string') return null;
    const converted = convertStrict(record.type === 'withdrawal' ? -amount : amount, record.currency, 'HKD', table);
    return converted.ok ? converted.value : null;
  });
  const complete = signed.every((value) => value !== null);
  return {
    date,
    // 任何一筆未能分類或換算，都不可當作已知金額。
    status: complete ? 'ledger_recorded' : 'unavailable',
    netExternalFlowHKD: complete ? toNumber(sum(signed as bigint[])) : null,
    recordCount: records.length,
    digest: digestOf(records.map((record) => ({
      id: record.id, type: record.type ?? null, amount: record.amount ?? null, currency: record.currency ?? null, accountSource: record.accountSource ?? null,
    })).sort((left, right) => left.id.localeCompare(right.id))),
  };
}
