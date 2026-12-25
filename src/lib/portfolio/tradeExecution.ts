import type { TradeExecution } from '../../types/portfolio';
import { DAY_MS, MINUTE_MS, parseInstant } from '../reportV2/period.js';

/**
 * 可選填的成交時間、時區及資料來源。
 * 沒有填寫即為不詳：不會以登記時間、交易日期或市場時段推測，舊紀錄維持原狀。
 */
export const executionTimeZones = [
  { value: 'Asia/Hong_Kong', label: '香港時間' },
  { value: 'America/New_York', label: '紐約時間' },
  { value: 'Asia/Tokyo', label: '日本時間' },
] as const;
export const EXECUTION_SOURCE_MAX_LENGTH = 80;

const knownZone = (zone: string) => executionTimeZones.some((entry) => entry.value === zone);

/** 某一時刻在指定時區的當地時間，格式為 YYYY-MM-DDTHH:mm:ss。 */
export function localClock(instantMs: number, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(instantMs).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function offsetText(minutes: number) {
  const absolute = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

/** 把使用者填寫的當地時間轉為附時區的時刻；夏令時間轉換時不存在或重複的時間一律拒絕。 */
function toInstant(local: string, timeZone: string): string {
  const clock = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00` : local;
  const asUtc = parseInstant(`${clock}Z`);
  if (asUtc === null) throw new Error('成交時間格式無效。');
  const offsets = [-DAY_MS, DAY_MS].map((shift) => parseInstant(`${localClock(asUtc + shift, timeZone)}Z`)! - (asUtc + shift));
  const matches = [...new Set(offsets)].filter((offset) => localClock(asUtc - offset, timeZone) === clock);
  if (matches.length !== 1) throw new Error('這個成交時間正值當地夏令時間轉換，未能確定，請核對結單。');
  return `${clock}${offsetText(matches[0] / MINUTE_MS)}`;
}

/** 交易日期可能按香港或交易所當地填寫，因此容許與成交時間相差一日。 */
export function executionMatchesDate(execution: Pick<TradeExecution, 'at' | 'timeZone'>, date: string): boolean {
  const at = parseInstant(execution.at);
  if (at === null) return false;
  return [execution.timeZone, 'Asia/Hong_Kong'].some((zone) => localClock(at, zone).slice(0, 10) === date);
}

/** 由表單內容建立成交資料；全部留空即沒有資料。 */
export function buildTradeExecution(draft: { localTime?: string; timeZone?: string; source?: string; date: string }): TradeExecution | null {
  const [localTime, timeZone, source] = [draft.localTime, draft.timeZone, draft.source].map((value) => value?.trim() ?? '');
  if (!localTime && !source) return null;
  if (!localTime) throw new Error('填寫資料來源時，須一併填寫成交時間。');
  if (!knownZone(timeZone)) throw new Error('填寫成交時間時，須選擇時區。');
  if (source.length > EXECUTION_SOURCE_MAX_LENGTH) throw new Error('資料來源最多八十字。');
  const execution: TradeExecution = { at: toInstant(localTime, timeZone), timeZone, ...(source ? { source } : {}) };
  if (!executionMatchesDate(execution, draft.date)) throw new Error('成交時間與交易日期不符，請核對日期及時區。');
  return execution;
}

/** 讀取已保存的資料；格式不符即視為不詳，不作修正。 */
export function parseTradeExecution(value: unknown): TradeExecution | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { at, timeZone, source } = value as Record<string, unknown>;
  if (parseInstant(at) === null || typeof timeZone !== 'string' || !knownZone(timeZone)) return undefined;
  return { at: at as string, timeZone, ...(typeof source === 'string' && source.trim() ? { source: source.trim() } : {}) };
}

/** 表單的初始內容；沒有資料時全部留空，不預設任何時間或時區。 */
export function executionDraft(execution: TradeExecution | undefined) {
  const at = execution ? parseInstant(execution.at) : null;
  return at === null ? { localTime: '', timeZone: '', source: '' }
    : { localTime: localClock(at, execution!.timeZone), timeZone: execution!.timeZone, source: execution!.source ?? '' };
}

export function describeExecution(execution: TradeExecution): string {
  const { localTime, source } = executionDraft(execution);
  const zone = executionTimeZones.find((entry) => entry.value === execution.timeZone)?.label ?? execution.timeZone;
  return `成交於 ${localTime.replace('T', ' ')}（${zone}）｜來源：${source || '未註明'}`;
}
