import type { SnapshotHoldingInput } from '../../types/reportV2';
import type {
  AiLayerRecord, AssetRiskProfile, ExposureKind, FundComposition, FundLookThrough, RiskInput, RiskInstrument, RiskTheme, ThemeExposure, ThemeOverlap, UnderlyingExposure,
} from '../../types/reportV2Phase3';
import { decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { canonicalCode, instrumentKey, isListedClass } from './identity.js';
import { hongKongDate, hongKongMidnight } from './period.js';
import { isBorrowing, type ValuedRow } from './valuation.js';

export const RISK_THEMES: RiskTheme[] = ['ai', 'semiconductor', 'crypto', 'rates', 'china_tech'];
const KINDS: ExposureKind[] = ['direct', 'business', 'fund', 'leveraged'];
/** 這兩個主題指資產本身的價格；相關企業的市值不等同等額現貨。 */
export const PRICE_THEMES: RiskTheme[] = ['crypto', 'rates'];
const STABLECOINS = new Set(['USDT', 'USDC', 'DAI', 'FDUSD', 'TUSD', 'USDE', 'PYUSD', 'USDD']);
/** 只收錄業務明確的常見代號作預設；其餘由使用者自行歸類。 */
const CHINA_TECH = new Set(['0700.HK', '9988.HK', 'BABA', '9888.HK', 'BIDU', '3690.HK', '1810.HK', '9618.HK', 'JD', '9999.HK', 'NTES', 'PDD', '1024.HK', '0981.HK']);
const LEVERAGED = new Set([
  'SOXL', 'SOXS', 'TQQQ', 'SQQQ', 'QLD', 'QID', 'UPRO', 'SPXU', 'SPXL', 'SPXS', 'SSO', 'SDS', 'TECL', 'TECS', 'TSLL', 'TSLQ', 'NVDL', 'NVDU', 'NVDD', 'NVDX',
  'BITX', 'BITU', 'ETHU', 'CONL', 'MSTU', 'MSTX', 'MSTZ', 'LABU', 'LABD', 'FNGU', 'FNGD', 'YINN', 'YANG', 'TMF', 'TMV', 'UVXY',
]);
const LEVERAGED_NAME = /槓桿|杠杆|反向|[兩两二三]倍|(?:^|[^\d.])-?[23](?:\.0)?\s?[x倍](?![a-z])|\bultra(?:pro|short)?\b|\bleveraged\b|\binverse\b/i;

/** 風險分析用的識別碼。加密資產不論報價幣別，同屬一項。 */
export const riskKey = (entry: RiskInstrument & { name?: string; instrumentId?: string | null }) => (entry.assetType === 'crypto'
  ? `crypto|${canonicalCode(entry.ticker || entry.name || '', 'crypto', entry.currency).replace(/[-/](?:USD|USDT|USDC)$/, '')}`
  : instrumentKey(entry));
const profileKey = (entry: RiskInstrument & { name?: string }) => `${riskKey(entry)}${entry.assetType === 'cash' ? `|${entry.name ?? ''}` : ''}`;
export const isStablecoin = (entry: RiskInstrument) => entry.assetType === 'crypto' && STABLECOINS.has(riskKey(entry).slice('crypto|'.length));

export function profileFinder(profiles: AssetRiskProfile[]) {
  const byKey = new Map(profiles.map((profile) => [profileKey(profile), profile]));
  return (entry: RiskInstrument & { name?: string }) => byKey.get(profileKey(entry));
}

/** 截至估值日已公佈的最新一份成分；之後公佈或資料日期較後者不可使用。 */
export function publishedCompositions(funds: FundComposition[], valuationMs: number): Map<string, FundComposition> {
  const today = hongKongDate(valuationMs);
  const latest = new Map<string, FundComposition>();
  for (const fund of funds) {
    if (hongKongMidnight(fund.asOf) === null || hongKongMidnight(fund.publishedAt) === null || fund.publishedAt > today || fund.asOf > fund.publishedAt) continue;
    const key = riskKey(fund);
    const current = latest.get(key);
    if (!current || `${fund.asOf}|${fund.publishedAt}` >= `${current.asOf}|${current.publishedAt}`) latest.set(key, fund);
  }
  return latest;
}

/** 成分及權重不符規則者一律不採用；合計可少於百分之一百，不足部分列為未知。 */
export function compositionProblem(fund: Pick<FundComposition, 'constituents'>): string | null {
  const weights = fund.constituents.map((entry) => parseDecimal(entry.weight));
  if (!weights.length || weights.some((weight) => weight === null || weight <= ZERO)) return 'fund_weights_invalid';
  if (sum(weights as Decimal[]) > ONE) return 'fund_weights_over_100';
  return new Set(fund.constituents.map(riskKey)).size === weights.length ? null : 'fund_constituents_duplicated';
}

export function themeFinder(risk: Pick<RiskInput, 'profiles'> & { aiLayers: AiLayerRecord[] }) {
  const profileOf = profileFinder(risk.profiles);
  const layers = new Map(risk.aiLayers.map((entry) => [riskKey(entry), entry]));
  return (entry: RiskInstrument & { name?: string }): { themes: RiskTheme[]; classified: boolean } => {
    const layer = layers.get(riskKey(entry));
    const manual = profileOf(entry)?.themes;
    const china = isListedClass(entry.assetType) && CHINA_TECH.has(canonicalCode(entry.ticker, entry.assetType, entry.currency));
    const defaults: Record<RiskTheme, boolean> = {
      ai: layer !== undefined && layer.layer !== 'none',
      semiconductor: layer?.layer === 'semiconductor',
      crypto: entry.assetType === 'crypto' && !isStablecoin(entry),
      rates: entry.assetType === 'bond',
      china_tech: china,
    };
    return {
      themes: RISK_THEMES.filter((theme) => manual?.[theme] ?? defaults[theme]),
      classified: ['crypto', 'bond', 'cash'].includes(entry.assetType) || layer !== undefined || china || (manual !== undefined && Object.keys(manual).length > 0),
    };
  };
}

interface Leaf { ref: RiskInstrument & { name: string }; key: string; value: Decimal; parts: Map<string, { fund: string | null; kind: ExposureKind; value: Decimal }>; themes: RiskTheme[]; classified: boolean; opaque: UnderlyingExposure['opaque'] }

export interface ExposureResult {
  funds: FundLookThrough[];
  underlyings: UnderlyingExposure[];
  shorts: UnderlyingExposure[];
  themes: ThemeExposure[];
  overlaps: ThemeOverlap[];
  unclassified: { count: number; valueHKD: string };
  byKind: Record<ExposureKind, string>;
}

/** 現金及借貸另行處理；其餘持倉展開至底層資產後按主題及敏感度歸類。每項底層資產只計一次。 */
export function buildExposure(rows: ValuedRow[], risk: RiskInput, valuationMs: number, assets: Decimal, net: Decimal): ExposureResult {
  const profileOf = profileFinder(risk.profiles);
  const themesOf = themeFinder(risk);
  const compositions = publishedCompositions(risk.funds, valuationMs);
  const funds = new Map<string, { entry: Omit<FundLookThrough, 'valueHKD' | 'unknownHKD'>; value: Decimal; unknown: Decimal }>();
  const share = (value: Decimal, base: Decimal) => (base > ZERO ? toText(divide(value, base)) : null);
  const shares = (value: Decimal) => ({ valueHKD: toText(value), shareOfAssets: share(value, assets), shareOfNet: share(value, net) });

  const isLeveraged = (entry: RiskInstrument & { name?: string }) => {
    const manual = profileOf(entry)?.leverage;
    if (manual) return manual === 'leveraged';
    if (!isListedClass(entry.assetType)) return false;
    const code = canonicalCode(entry.ticker, entry.assetType, entry.currency);
    return LEVERAGED.has(code) || (entry.assetType === 'etf' && /^7[2357]\d\d\.HK$/.test(code)) || LEVERAGED_NAME.test(entry.name ?? '');
  };
  const place = (into: Map<string, Leaf>, ref: Leaf['ref'], key: string, value: Decimal, fund: string | null, kind: ExposureKind, opaque: Leaf['opaque'], classification = themesOf(ref)) => {
    const leaf = into.get(key) ?? { ref, key, value: ZERO, parts: new Map(), opaque, ...classification };
    // 直接持有的名稱及類型優先於基金公佈的寫法。
    if (fund === null && ![...leaf.parts.values()].some((part) => part.fund === null)) leaf.ref = ref;
    const part = leaf.parts.get(`${fund ?? ''}|${kind}`) ?? { fund, kind, value: ZERO };
    part.value += value;
    leaf.value += value;
    leaf.parts.set(`${fund ?? ''}|${kind}`, part);
    into.set(key, leaf);
  };
  const expand = (into: Map<string, Leaf>, ref: Leaf['ref'], key: string, value: Decimal, mother: string | null, path: string[]) => {
    if (isLeveraged(ref)) return place(into, ref, key, value, mother, 'leveraged', 'leveraged');
    const composition = path.includes(key) ? undefined : compositions.get(key);
    const problem = composition ? compositionProblem(composition) : null;
    const isFund = ref.assetType === 'etf' || composition !== undefined;
    const usable = composition && !problem;
    if (isFund && mother === null) {
      const covered = usable ? sum(composition.constituents.map((entry) => parseDecimal(entry.weight)!)) : null;
      const current = funds.get(key) ?? { value: ZERO, unknown: ZERO, entry: {
        ticker: ref.ticker, name: ref.name, status: usable ? 'expanded' as const : 'not_expanded' as const, reason: usable ? null : problem ?? 'fund_composition_missing',
        source: usable ? composition.source : null, asOf: usable ? composition.asOf : null, publishedAt: usable ? composition.publishedAt : null, coveredWeight: covered === null ? null : toText(covered),
      } };
      current.value += value;
      if (covered !== null) current.unknown += value - multiply(value, covered);
      else current.unknown += value;
      funds.set(key, current);
    }
    if (usable) {
      let known = ZERO;
      for (const entry of composition.constituents) {
        const part = multiply(value, parseDecimal(entry.weight)!);
        known += part;
        expand(into, { ticker: entry.ticker, name: entry.name || entry.ticker, assetType: entry.assetType, currency: entry.currency }, riskKey(entry), part, mother ?? ref.ticker, [...path, key]);
      }
      if (value !== known) place(into, { ...ref, name: `${ref.name}（未知成分）` }, `unknown|${key}`, value - known, mother ?? ref.ticker, 'fund', 'fund_unknown_part', { themes: [], classified: true });
      return undefined;
    }
    if (isFund) return place(into, ref, key, value, mother ?? ref.ticker, 'fund', 'fund_not_expanded');
    const business = isListedClass(ref.assetType) && themesOf(ref).themes.some((theme) => PRICE_THEMES.includes(theme));
    return place(into, ref, key, value, mother, mother !== null ? 'fund' : business ? 'business' : 'direct', null);
  };

  const [long, short] = [new Map<string, Leaf>(), new Map<string, Leaf>()];
  for (const { row, currency, hkd } of rows) {
    if (row.assetType === 'cash' || isBorrowing(row) || hkd === null || hkd === ZERO) continue;
    const ref = { ticker: row.ticker, name: row.name || row.ticker, assetType: row.assetType, currency };
    expand(hkd > ZERO ? long : short, ref, riskKey({ ...ref, instrumentId: (row as SnapshotHoldingInput).instrumentId }), hkd, null, []);
  }

  const leaves = [...long.values()].sort((left, right) => (left.value === right.value ? left.key.localeCompare(right.key) : left.value > right.value ? -1 : 1));
  const present = (leaf: Leaf): UnderlyingExposure => ({
    key: leaf.key, ticker: leaf.ref.ticker, name: leaf.ref.name, assetType: leaf.ref.assetType, currency: leaf.ref.currency, valueHKD: toText(leaf.value),
    parts: [...leaf.parts.values()].map((part) => ({ fund: part.fund, kind: part.kind, valueHKD: toText(part.value) })), themes: leaf.themes, classified: leaf.classified, opaque: leaf.opaque,
  });
  const kindIn = (theme: RiskTheme, leaf: Leaf, kind: ExposureKind): ExposureKind =>
    (kind === 'fund' || kind === 'leveraged' ? kind : PRICE_THEMES.includes(theme) && isListedClass(leaf.ref.assetType) ? 'business' : 'direct');
  const kindTotals = (entries: Array<{ kind: ExposureKind; value: Decimal }>) =>
    Object.fromEntries(KINDS.map((kind) => [kind, toText(sum(entries.filter((entry) => entry.kind === kind).map((entry) => entry.value)))])) as Record<ExposureKind, string>;
  const total = (test: (leaf: Leaf) => boolean) => sum(leaves.filter(test).map((leaf) => leaf.value));
  const themes = RISK_THEMES.map((theme): ThemeExposure => {
    const members = leaves.filter((leaf) => leaf.themes.includes(theme));
    return { theme, ...shares(sum(members.map((leaf) => leaf.value))), members: members.map((leaf) => leaf.key),
      byKind: kindTotals(members.flatMap((leaf) => [...leaf.parts.values()].map((part) => ({ kind: kindIn(theme, leaf, part.kind), value: part.value })))) };
  });
  const overlaps = RISK_THEMES.flatMap((first, index) => RISK_THEMES.slice(index + 1).map((second): ThemeOverlap => {
    const [a, b] = [total((leaf) => leaf.themes.includes(first)), total((leaf) => leaf.themes.includes(second))];
    const both = total((leaf) => leaf.themes.includes(first) && leaf.themes.includes(second));
    return { themes: [first, second], firstHKD: toText(a), secondHKD: toText(b), intersectionHKD: toText(both), ...shares(a + b - both) };
  })).filter((entry) => entry.firstHKD !== '0' && entry.secondHKD !== '0');
  const unclassified = leaves.filter((leaf) => !leaf.classified);
  return {
    funds: [...funds.values()].map(({ entry, value, unknown }) => ({ ...entry, valueHKD: toText(value), unknownHKD: toText(unknown) })),
    underlyings: leaves.map(present), shorts: [...short.values()].map(present), themes, overlaps,
    unclassified: { count: unclassified.length, valueHKD: toText(sum(unclassified.map((leaf) => leaf.value))) },
    byKind: kindTotals(leaves.flatMap((leaf) => [...leaf.parts.values()])),
  };
}

/** 主題聯合曝險的金額；每項資產只計一次。 */
export const unionOf = (underlyings: UnderlyingExposure[], themes: RiskTheme[]): Decimal =>
  sum(underlyings.filter((entry) => entry.themes.some((theme) => themes.includes(theme))).map((entry) => decimal(entry.valueHKD)));

/** 最大單一資產；未展開的基金並非單一資產，不計在內。與警戒線的計法一致。 */
export const largestUnderlying = (entries: UnderlyingExposure[]): UnderlyingExposure | null => entries.filter((entry) => entry.opaque !== 'fund_unknown_part' && entry.opaque !== 'fund_not_expanded')
  .reduce<UnderlyingExposure | null>((top, entry) => (top === null || decimal(entry.valueHKD) > decimal(top.valueHKD) ? entry : top), null);
