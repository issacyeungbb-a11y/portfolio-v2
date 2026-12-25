import type {
  AavePosition, AssetRiskProfile, DefenceAsset, DefenceLiability, DefencePolicy, FundComposition, FundConstituent, LoanTerm, RiskInstrument, RiskMetric, RiskRule, RiskSettings, RiskTheme, ShockTarget, StressScenario, StressShock,
} from '../../types/reportV2Phase3';
import { decimal, multiply, ONE, parseDecimal, toText, ZERO, type Decimal } from './decimal.js';
import { compositionProblem, RISK_THEMES, riskKey } from './exposure.js';
import { hongKongDate, hongKongMidnight, parseInstant } from './period.js';
import { describeReason } from './present.js';
import { SettingsError } from './settingsError.js';
import { shockProblem, targetKey } from './stress.js';

/** 未經驗證的風險設定要求。 */
export type RiskSettingsChange =
  | { action: 'risk-profile-set'; profile: unknown }
  | { action: 'risk-fund-add'; fund: unknown }
  | { action: 'risk-loan-add'; loan: unknown }
  | { action: 'risk-aave-add'; position: unknown }
  | { action: 'risk-scenario-set'; scenario: unknown }
  | { action: 'risk-scenario-remove'; scenarioId: unknown }
  | { action: 'risk-rule-add'; rule: unknown }
  | { action: 'risk-defence-add'; policy: unknown };
export const RISK_ACTIONS = ['risk-profile-set', 'risk-fund-add', 'risk-loan-add', 'risk-aave-add', 'risk-scenario-set', 'risk-scenario-remove', 'risk-rule-add', 'risk-defence-add'];
/** 單一設定文件的容量上限，預留空間以免超出資料庫限制。 */
const MAX_BYTES = 700_000;
const MAX_CONSTITUENTS = 600;

export const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
export const words = (value: unknown, label: string, max = 500): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new SettingsError(`請填寫${label}，最多${max}字。`);
  return value.trim();
};
export const optional = (value: unknown, label: string, max = 100) => (value === undefined || value === null || value === '' ? null : words(value, label, max));
export const day = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || hongKongMidnight(value) === null) throw new SettingsError(`${label}無效。`);
  return value;
};
export const pastDay = (value: unknown, label: string, now: number) => {
  const date = day(value, label);
  if (date > hongKongDate(now)) throw new SettingsError(`${label}不可遲於今日。`);
  return date;
};
export const number = (value: unknown, label: string, allowZero = false): string => {
  const parsed = parseDecimal(value);
  if (parsed === null || parsed < ZERO || (!allowZero && parsed === ZERO)) throw new SettingsError(`${label}須為${allowZero ? '零或' : ''}正數。`);
  return toText(parsed);
};
/** 不知道的項目保留為空值，由月報列明缺少甚麼；填寫了卻無效則拒絕。 */
const numberOrNull = (value: unknown, label: string, allowZero = false) => (value === undefined || value === null || value === '' ? null : number(value, label, allowZero));
export const entries = (value: unknown, label: string, max: number): Array<Record<string, unknown>> => {
  if (!Array.isArray(value) || value.length > max) throw new SettingsError(`${label}無效，最多 ${max} 項。`);
  return value.map(record);
};
export const chosen = <T extends string>(value: unknown, allowed: readonly T[], label: string): T => {
  if (!allowed.includes(value as T)) throw new SettingsError(`請選擇${label}。`);
  return value as T;
};
const subset = <T extends string>(value: unknown, allowed: readonly T[], label: string): T[] => {
  if (!Array.isArray(value) || value.some((entry) => !allowed.includes(entry as T)) || new Set(value).size !== value.length) throw new SettingsError(`${label}無效。`);
  return allowed.filter((entry) => value.includes(entry));
};
export function instrument(value: Record<string, unknown>): RiskInstrument {
  const ticker = words(value.ticker, '代號', 40);
  const currency = typeof value.currency === 'string' ? value.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) throw new SettingsError('幣別須為三個英文字母，例如 HKD。');
  return { ticker: ticker.toUpperCase(), assetType: chosen(value.assetType, ['stock', 'etf', 'bond', 'crypto', 'cash'], '資產類型'), currency };
}

function parseProfile(value: unknown): AssetRiskProfile {
  const raw = record(value);
  const base = instrument(raw);
  const name = optional(raw.name, '名稱', 200);
  const profile: AssetRiskProfile = { ...base, ...(name ? { name } : {}) };
  const themes = Object.entries(record(raw.themes)).filter(([, on]) => on !== undefined && on !== null);
  if (themes.some(([theme, on]) => !RISK_THEMES.includes(theme as RiskTheme) || typeof on !== 'boolean')) throw new SettingsError('主題分類無效。');
  if (themes.length) profile.themes = Object.fromEntries(themes);
  if (raw.leverage) profile.leverage = chosen(raw.leverage, ['none', 'leveraged'] as const, '槓桿類別');
  if (raw.defence) {
    const defence = record(raw.defence);
    const kind = chosen(defence.kind, ['restricted', 'treasury_bill'] as const, '防守類別');
    if ((kind === 'restricted') !== (base.assetType === 'cash') || (kind === 'treasury_bill' && base.assetType !== 'bond')) throw new SettingsError('受限制只適用於現金，短期國庫券只適用於債券。');
    if (kind === 'treasury_bill' && typeof defence.pledged !== 'boolean') throw new SettingsError('請註明國庫券是否已抵押。');
    profile.defence = kind === 'restricted' ? { kind } : { kind, maturity: day(defence.maturity, '到期日'), pledged: defence.pledged as boolean };
  }
  return profile;
}

function parseFund(value: unknown, now: number): FundComposition {
  const raw = record(value);
  const base = instrument(raw);
  const constituents = entries(raw.constituents, '基金成分', MAX_CONSTITUENTS).map((entry): FundConstituent => {
    const name = optional(entry.name, '成分名稱', 200);
    return { ...instrument(entry), ...(name ? { name } : {}), weight: number(entry.weight, '成分權重') };
  });
  const fund: FundComposition = { ...base, id: globalThis.crypto.randomUUID(), asOf: pastDay(raw.asOf, '成分日期', now), publishedAt: pastDay(raw.publishedAt, '公佈日期', now), source: words(raw.source, '成分來源', 300), constituents };
  if (fund.asOf > fund.publishedAt) throw new SettingsError('公佈日期不可早於成分日期。');
  const problem = compositionProblem(fund);
  if (problem) throw new SettingsError(`${describeReason(problem)}。`);
  if (constituents.some((entry) => riskKey(entry) === riskKey(base))) throw new SettingsError('基金成分不可包括基金自身。');
  return fund;
}

function parseLoan(value: unknown, loans: LoanTerm[], now: number): LoanTerm {
  const raw = record(value);
  if (raw.id && !loans.some((entry) => entry.id === raw.id)) throw new SettingsError('找不到所選借貸。', 404);
  const currency = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) throw new SettingsError('幣別須為三個英文字母，例如 HKD。');
  // 沒有固定還款期須明確選擇，不可由空白推斷。
  if (raw.dueDate !== null && !raw.dueDate) throw new SettingsError('請填寫到期日，或註明沒有固定還款期。');
  return { id: (raw.id as string) || globalThis.crypto.randomUUID(), name: words(raw.name, '借貸名稱', 100), currency, principal: number(raw.principal, '本金', true), dueDate: raw.dueDate === null ? null : day(raw.dueDate, '到期日'), asOf: pastDay(raw.asOf, '紀錄日期', now) };
}

function parseAave(value: unknown, now: number): AavePosition {
  const raw = record(value);
  const asOf = optional(raw.asOf, '資料時間', 40);
  const at = asOf === null ? null : parseInstant(asOf);
  if (asOf !== null && (at === null || at > now)) throw new SettingsError('資料時間須包含日期、時間及時區，並且不可遲於現在。');
  const market = words(raw.market, '市場名稱', 100);
  const asset = (entry: Record<string, unknown>) => ({ ticker: words(entry.ticker, '代號', 40).toUpperCase(), quantity: numberOrNull(entry.quantity, '數量', true), price: numberOrNull(entry.price, '鏈上價格') });
  return {
    // 同一市場及帳戶名稱視為同一帳戶，較新的紀錄取代較舊者。
    id: market, market, mode: optional(raw.mode, '適用模式'), asOf, source: words(raw.source, '資料來源', 300),
    collaterals: entries(raw.collaterals, '抵押品', 30).map((entry) => {
      const threshold = numberOrNull(entry.liquidationThreshold, '清算門檻');
      if (threshold !== null && decimal(threshold) > ONE) throw new SettingsError('清算門檻不可超過 100%。');
      return { ...asset(entry), liquidationThreshold: threshold };
    }),
    debts: raw.debts === null ? null : entries(raw.debts, '借款', 30).map(asset),
  };
}

function parseScenario(value: unknown): StressScenario {
  const raw = record(value);
  const shocks = entries(raw.shocks, '假設跌幅', 20).map((entry): StressShock => {
    const target = record(entry.target);
    const name = target.kind === 'asset' ? optional(target.name, '名稱', 200) : null;
    const shock: StressShock = {
      target: target.kind === 'theme' ? { kind: 'theme', theme: chosen(target.theme, RISK_THEMES, '主題') } : { kind: 'asset', ...instrument(target), ...(name ? { name } : {}) } as ShockTarget,
      change: String(entry.change ?? ''), ...(entry.holdingDays === undefined || entry.holdingDays === null || entry.holdingDays === '' ? {} : { holdingDays: Number(entry.holdingDays) }),
    };
    const problem = shockProblem(shock);
    if (problem) throw new SettingsError(`${describeReason(problem)}。`);
    return { ...shock, change: toText(parseDecimal(shock.change)!) };
  });
  if (!shocks.length) throw new SettingsError('請填寫最少一項假設跌幅。');
  if (new Set(shocks.map((shock) => targetKey(shock.target))).size !== shocks.length) throw new SettingsError(`${describeReason('shock_duplicated')}。`);
  return { id: globalThis.crypto.randomUUID(), name: words(raw.name, '情境名稱', 60), origin: 'user', shocks };
}

/** 政策及門檻不可追溯；登記時間一律採用系統時間。 */
function versionFields(raw: Record<string, unknown>, version: number, now: number) {
  const effectiveFrom = day(raw.effectiveFrom, '生效日期');
  if (effectiveFrom < hongKongDate(now)) throw new SettingsError('生效日期不可早於今日，政策不可追溯套用。');
  if (typeof raw.confirmed !== 'boolean') throw new SettingsError('請註明是否已確認採用。');
  return { version, effectiveFrom, recordedAt: new Date(now).toISOString(), reason: words(raw.reason, '理由'), confirmed: raw.confirmed };
}

function parseMetric(value: unknown): RiskMetric {
  const raw = record(value);
  const kind = chosen(raw.kind, ['largest_holding', 'theme', 'defence_net', 'borrowing', 'health_factor'] as const, '監察項目');
  if (kind !== 'theme') return { kind };
  const themes = subset(raw.themes, RISK_THEMES, '主題');
  if (!themes.length) throw new SettingsError('請選擇最少一個主題。');
  return { kind, themes };
}

function parseRule(value: unknown, rules: RiskRule[], now: number): RiskRule {
  const raw = record(value);
  const versions = rules.filter((rule) => rule.ruleId === raw.ruleId).sort((left, right) => left.version - right.version);
  const latest = versions.at(-1);
  if (raw.ruleId && !latest) throw new SettingsError('找不到所選警戒線。', 404);
  const fields = versionFields(raw.retired ? { ...raw, confirmed: true } : raw, (latest?.version ?? 0) + 1, now);
  if (raw.retired) {
    if (!latest) throw new SettingsError('找不到所選警戒線。', 404);
    return { ...latest, ...fields, retired: true };
  }
  const { retired: _retired, ...kept } = latest ?? {} as RiskRule;
  // 更改門檻時沿用原有監察項目及分母，令新舊值可以直接比較。
  const metric = latest ? kept.metric : parseMetric(raw.metric);
  const denominator = latest ? kept.denominator : metric.kind === 'health_factor' ? null : chosen(raw.denominator, ['net_assets', 'positive_assets'] as const, '分母');
  const threshold = parseDecimal(raw.threshold);
  if (threshold === null || (threshold < ZERO && metric.kind !== 'defence_net') || (denominator !== null && metric.kind !== 'borrowing' && threshold > ONE)) throw new SettingsError('門檻無效。');
  return { ruleId: latest?.ruleId ?? globalThis.crypto.randomUUID(), ...fields, metric, denominator, comparator: chosen(raw.comparator, ['>', '>=', '<', '<='] as const, '比較方式'), threshold: toText(threshold), release: words(raw.release, '解除條件') };
}

function parseDefence(value: unknown, policies: DefencePolicy[], now: number): DefencePolicy {
  const raw = record(value);
  const include = subset(raw.include, ['cash', 'treasury_bill', 'stablecoin', 'bond'] as DefenceAsset[], '包含資產');
  if (!include.length) throw new SettingsError('請選擇最少一類可用資產。');
  return { ...versionFields(raw, (policies.at(-1)?.version ?? 0) + 1, now), include, deduct: subset(raw.deduct, ['negative_cash', 'borrowing', 'other_negative'] as DefenceLiability[], '扣除負債') };
}

const profileId = (profile: AssetRiskProfile) => `${riskKey(profile)}|${profile.assetType === 'cash' ? profile.name ?? '' : ''}`;

/** 套用一次風險設定；成分、借貸、抵押、警戒線及防守政策只增不改。 */
export function changeRiskSettings(current: RiskSettings, change: RiskSettingsChange, now: number): RiskSettings {
  const next: RiskSettings = { ...current, version: current.version + 1 };
  if (change.action === 'risk-profile-set') {
    const profile = parseProfile(change.profile);
    const others = next.profiles.filter((entry) => profileId(entry) !== profileId(profile));
    next.profiles = profile.themes || profile.leverage || profile.defence ? [...others, profile] : others;
  } else if (change.action === 'risk-fund-add') next.funds = [...next.funds, parseFund(change.fund, now)];
  else if (change.action === 'risk-loan-add') next.loans = [...next.loans, parseLoan(change.loan, next.loans, now)];
  else if (change.action === 'risk-aave-add') next.aave = [...next.aave, parseAave(change.position, now)];
  else if (change.action === 'risk-scenario-set') {
    if (next.scenarios.length >= 10) throw new SettingsError('最多保存十個情境，請先刪除不需要的情境。');
    next.scenarios = [...next.scenarios, parseScenario(change.scenario)];
  } else if (change.action === 'risk-scenario-remove') {
    if (!next.scenarios.some((entry) => entry.id === change.scenarioId)) throw new SettingsError('找不到這個情境。', 404);
    next.scenarios = next.scenarios.filter((entry) => entry.id !== change.scenarioId);
  } else if (change.action === 'risk-rule-add') next.rules = [...next.rules, parseRule(change.rule, next.rules, now)];
  else if (change.action === 'risk-defence-add') next.defence = [...next.defence, parseDefence(change.policy, next.defence, now)];
  else throw new SettingsError('不支援的設定操作。');
  if (new TextEncoder().encode(JSON.stringify(next)).length > MAX_BYTES) throw new SettingsError('風險設定已達容量上限，未有儲存。請減少基金成分的項目。');
  return next;
}

const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => line.split(/[,，\t]/).map((cell) => cell.trim()));
const fraction = (value: string | undefined): string => {
  const parsed: Decimal | null = parseDecimal((value ?? '').replace(/[%％]$/, '').trim());
  return parsed === null ? '' : toText(multiply(parsed, decimal('0.01')));
};
const typeNames: Record<string, string> = { 股票: 'stock', 基金: 'etf', 債券: 'bond', 加密資產: 'crypto', 現金: 'cash' };
/** 每行一項：代號，權重百分比，名稱，類型，幣別；後三項可留空。 */
export const parseConstituentText = (text: string, currency: string) => lines(text).map(([ticker, weight, name, type, own]) =>
  ({ ticker, weight: fraction(weight), ...(name ? { name } : {}), assetType: type ? typeNames[type] ?? type : 'stock', currency: own || currency }));
/** 每行一項：代號，數量，鏈上價格，清算門檻百分比；不知道的項目留空。 */
export const parseAaveText = (text: string) => lines(text).map(([ticker, quantity, price, threshold]) =>
  ({ ticker, quantity: quantity || null, price: price || null, liquidationThreshold: threshold ? fraction(threshold) || threshold : null }));
