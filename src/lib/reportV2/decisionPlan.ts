import type { DecisionPlan } from '../../types/reportV2Phase2';
import { decimal, parseDecimal, toText, ZERO } from './decimal.js';
import { SettingsError } from './settingsError.js';

/** 只收下列欄位。伺服器另記時間，不能由客戶端提供分數或事前狀態。 */
export function parseDecisionPlan(raw: unknown): DecisionPlan | null {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new SettingsError('決策評估格式不符。');
  const input = raw as Record<string, unknown>;
  const currency = String(input.currency ?? '').trim().toUpperCase();
  const plan: DecisionPlan = { currency };
  const has = (k: string) => input[k] != null && input[k] !== '';
  for (const key of ['actual', 'required', 'fair', 'future', 'hurdle', 'maxPercent', 'limit'] as const) {
    if (!has(key)) continue;
    const value = input[key];
    const v = typeof value === 'string' && /^-?\d{1,16}(\.\d{1,12})?$/.test(value.trim()) ? parseDecimal(value) : null;
    if (v === null || (['fair', 'limit', 'maxPercent'].includes(key) && v <= ZERO) ||
        (key === 'future' && v < ZERO) || (key === 'maxPercent' && v > decimal(100)) ||
        (key === 'hurdle' && (v <= decimal(-100) || v > decimal(10000)))) {
      throw new SettingsError('請核對評估數值、價格及百分比，金額請勿加逗號。');
    }
    plan[key] = toText(v);
  }
  if (has('metric') || has('actual') || has('required')) {
    if (typeof input.metric !== 'string' || !input.metric.trim() || input.metric.length > 60 || /[\r\n]/.test(input.metric) ||
        !plan.actual || !plan.required || (input.comparison !== 'gte' && input.comparison !== 'lte')) {
      throw new SettingsError('請填妥營運指標、現值、比較方向及門檻。');
    }
    plan.metric = input.metric.trim();
    plan.comparison = input.comparison;
  }
  if (has('future')) {
    if (!['3', '4', '5'].includes(String(input.years)) || !plan.hurdle) throw new SettingsError('請填妥年期及最低年回報要求。');
    plan.years = String(input.years) as DecisionPlan['years'];
  }
  if (Object.keys(plan).length === 1) return null;
  if (!/^[A-Z]{3,6}$/.test(currency)) throw new SettingsError('請填寫成交幣別。');
  return plan;
}
