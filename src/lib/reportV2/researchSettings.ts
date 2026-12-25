import type { ActionUpdate, ResearchBasis, ResearchRecord, ResearchScenario, ResearchSettings } from '../../types/reportV2Phase4';
import { ONE, parseDecimal, toText } from './decimal.js';
import { publicationRange } from './evidence.js';
import { hongKongDate, parseInstant } from './period.js';
import { SCENARIOS } from './research.js';
import { chosen, day, entries, instrument, number, optional, record, words } from './riskSettings.js';
import { SettingsError } from './settingsError.js';

/** 未經驗證的研究及跟進設定要求。 */
export type ResearchSettingsChange =
  | { action: 'research-add'; record: unknown }
  | { action: 'research-remove'; recordId: unknown }
  | { action: 'action-update'; actionId: unknown; status: unknown; outcome: unknown; evidence?: unknown }
  | { action: 'action-add'; text: unknown; dueDate?: unknown };
export const RESEARCH_ACTIONS = ['research-add', 'research-remove', 'action-update', 'action-add'];
const MAX_BYTES = 700_000;
const BASES: ResearchBasis[] = ['earnings', 'cash_flow', 'revenue', 'network_value'];

/** 可為負數；沒有填寫即拒絕，不以零代替。 */
const signed = (value: unknown, label: string, minimum?: bigint): string => {
  const parsed = parseDecimal(value);
  if (parsed === null || (minimum !== undefined && parsed <= minimum)) throw new SettingsError(`${label}無效。`);
  return toText(parsed);
};
const phrases = (value: unknown, label: string) => {
  if (!Array.isArray(value) || !value.length || value.length > 5) throw new SettingsError(`請填寫一至五項${label}。`);
  return value.map((entry) => words(entry, label, 300));
};
const https = (value: unknown): string | null => {
  const text = optional(value, '來源連結', 600);
  if (text === null) return null;
  try { const url = new URL(text); if (url.protocol === 'https:' && !url.username && !url.password) return url.href; } catch { /* 由下方統一回覆 */ }
  throw new SettingsError('來源連結須為 https 網址。');
};

function parseRecord(value: unknown, now: number): ResearchRecord {
  const raw = record(value);
  const base = instrument(raw);
  if (!['stock', 'etf', 'crypto'].includes(base.assetType)) throw new SettingsError('機會研究只適用於股票、基金及數碼資產。');
  const basis = chosen(raw.basis, BASES, '估值方法');
  const crypto = base.assetType === 'crypto';
  if (crypto !== (basis === 'network_value')) throw new SettingsError(crypto ? '數碼資產須用網絡價值及供應量分析，不可套用盈利倍數。' : '網絡價值只適用於數碼資產。');
  const report = record(raw.report);
  const publishedAt = words(report.publishedAt, '財報公佈時間', 40);
  const range = publicationRange(publishedAt);
  if (!range) throw new SettingsError('財報公佈時間須為日期，或附有時區的時間。');
  if (range.earliest > now) throw new SettingsError('財報公佈時間不可遲於現在。');
  const metrics = entries(raw.metrics, '核心營運指標', 6).map((entry) => ({
    name: words(entry.name, '指標名稱', 60), value: signed(entry.value, '指標數值'), previous: entry.previous === undefined || entry.previous === null || entry.previous === '' ? null : signed(entry.previous, '指標前值'), unit: optional(entry.unit, '指標單位', 20),
  }));
  const minimum = crypto ? 3 : 1;
  if (metrics.length < minimum) throw new SettingsError(crypto ? '數碼資產須填寫供應、需求及使用量三項指標。' : '請填寫至少一項核心營運指標。');
  const basisReason = optional(raw.basisReason, '選用估值方法的理由', 500);
  if ((basis === 'revenue' || crypto) && !basisReason) throw new SettingsError('請說明選用此估值指標的理由。');
  const scenarios = record(raw.scenarios);
  const parseScenario = (name: string): ResearchScenario => {
    const entry = record(scenarios[name]);
    return crypto
      ? { growth: null, multiple: null, dilution: null, networkValue: number(entry.networkValue, '網絡價值', true), supply: number(entry.supply, '供應量') }
      : { growth: signed(entry.growth, '每年增長率', -ONE), multiple: number(entry.multiple, '倍數', true), dilution: signed(entry.dilution, '股數每年變動', -ONE), networkValue: null, supply: null };
  };
  const years = Number(raw.years);
  if (![3, 4, 5].includes(years)) throw new SettingsError('情境年期須為三至五年。');
  return {
    id: globalThis.crypto.randomUUID(), ...base, view: chosen(raw.view, ['opportunity', 'weakening'] as const, '研究類別'),
    report: { period: words(report.period, '財報所屬期', 40), publishedAt: parseInstant(publishedAt) === null ? day(publishedAt, '財報公佈日期') : publishedAt, source: words(report.source, '財報來源', 80), url: https(report.url) }, metrics, basis, basisReason,
    // 虧損企業的盈利基礎不可用，須改用收入等其他指標並說明理由。
    baseAmount: crypto ? null : number(raw.baseAmount, '估值基礎金額（如為虧損，請改用其他估值方法）'), dilutedShares: crypto ? null : number(raw.dilutedShares, '攤薄股數'),
    years: years as ResearchRecord['years'], scenarios: Object.fromEntries(SCENARIOS.map((name) => [name, parseScenario(name)])) as ResearchRecord['scenarios'],
    catalysts: phrases(raw.catalysts, '催化因素'), counterEvidence: phrases(raw.counterEvidence, '反證'), recordedAt: new Date(now).toISOString(),
  };
}

/** 套用一次研究或跟進設定。登記時間由伺服器記錄；註明結果只適用於所選月份及其後的月報。 */
export function changeResearchSettings(current: ResearchSettings, change: ResearchSettingsChange, context: { monthKey: string; tracked: string[] }, now: number): ResearchSettings {
  const next: ResearchSettings = { ...current, version: current.version + 1 };
  const recordedAt = new Date(now).toISOString();
  if (change.action === 'research-add') next.records = [...current.records, parseRecord(change.record, now)];
  else if (change.action === 'research-remove') {
    if (!current.records.some((entry) => entry.id === change.recordId)) throw new SettingsError('找不到這份研究紀錄。', 404);
    next.records = current.records.filter((entry) => entry.id !== change.recordId);
  } else if (change.action === 'action-update') {
    if (typeof change.actionId !== 'string' || !context.tracked.includes(change.actionId)) throw new SettingsError('找不到這個跟進項目，請重新整理後再試。', 404);
    const update: ActionUpdate = {
      id: globalThis.crypto.randomUUID(), actionId: change.actionId, monthKey: context.monthKey, status: chosen(change.status, ['handled', 'expired', 'reopened'] as const, '處理結果'),
      outcome: words(change.outcome, '結果', 500), evidence: optional(change.evidence, '證據', 300), recordedAt,
    };
    next.updates = [...current.updates, update];
  } else if (change.action === 'action-add') {
    const dueDate = change.dueDate === undefined || change.dueDate === null || change.dueDate === '' ? null : day(change.dueDate, '期限');
    if (dueDate !== null && dueDate < hongKongDate(now)) throw new SettingsError('期限不可早於今日。');
    next.actions = [...current.actions, { id: globalThis.crypto.randomUUID(), monthKey: context.monthKey, text: words(change.text, '跟進事項', 300), dueDate, recordedAt }];
  } else throw new SettingsError('不支援的設定操作。');
  if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_BYTES) throw new SettingsError('研究紀錄已達容量上限，請先移除不再使用的紀錄。');
  return next;
}
