import type { DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2, ReportV2Return, ReturnMethod } from '../../types/reportV2';
import { parseDecimal, toFixedText, toText, decimal, multiply, roundTo, sum } from './decimal.js';
import { buildAssetLines, buildDecisionSections, buildPhase2Sections, phase2ReasonLabels, type PresentTools } from './presentPhase2.js';
import { buildPhase3Sections, buildRiskDetailSections, phase3ReasonLabels } from './presentPhase3.js';
import { buildPhase4Details, buildPhase4Sections, phase4ReasonLabels } from './presentPhase4.js';
import { convertStrict, normalizeFxRates } from './valuation.js';

/** 顯示、複製及匯出共用同一套文字，確保金額一致。 */
export const NOT_CONVERTIBLE = '無法換算';
export const NOT_AVAILABLE = '未有資料';

const reasonLabels: Record<string, string> = {
  opening_missing: '缺少期初快照',
  opening_incomplete: '期初估值不完整',
  closing_missing: '缺少期末快照',
  closing_incomplete: '期末估值不完整',
  valuation_time_unknown: '估值時間未保存',
  valuation_off_boundary: '估值時間與月份界線有偏差',
  price_time_unknown: '部分資產沒有報價時間',
  price_time_off_boundary: '部分報價過舊，不足以代表月份界線當刻',
  price_after_boundary: '部分報價在月份界線之後，不可採用',
  close_not_proven: '部分報價在收市後才發佈，來源沒有列明是正式收市價',
  market_hours_unknown: '部分市場的交易時段不詳',
  fx_time_unknown: '匯率沒有保存報價時間',
  fx_time_off_boundary: '匯率報價過舊',
  fx_after_boundary: '匯率報價在月份界線之後，不可採用',
  price_fallback: '部分資產沿用較舊價格',
  snapshot_date_conflict: '快照日期與估值時間不符',
  endpoint_order_invalid: '期初估值不早於期末估值',
  endpoint_too_far: '快照日期與月份界線相差過遠',
  flows_not_verified: '資金流水未核實',
  valuation_missing_at_flow: '缺少入金或提款前的估值',
  daily_approximation_only: '只有日近似估值',
  denominator_not_positive: '計算基數為零或負數',
  closing_not_positive: '期末淨資產為零或負數，資金加權回報沒有意義',
  irr_no_unique_solution: '資金加權回報沒有唯一解',
  large_flows: '期內資金進出佔期初淨資產一成以上，回報對入帳日期敏感',
  not_annualized: '只列期間回報，不作年化',
  ...phase2ReasonLabels,
  ...phase3ReasonLabels,
  ...phase4ReasonLabels,
};
const methodLabels: Record<ReturnMethod, string> = {
  time_weighted: '時間加權',
  time_weighted_daily: '時間加權（日近似）',
  modified_dietz: '修正迪茨估算',
  money_weighted: '資金加權',
};
export const flowStatusLabels: Record<ReportFactsV2['flows']['status'], string> = {
  verified: '流水已核實',
  needs_review: '流水待核對',
  stale: '確認後有改動，須重新核對',
  unverified: '流水未核實',
};
export const describeReason = (code: string) => reasonLabels[code] ?? code;
export const describeReasons = (codes: string[]) => [...new Set(codes)].map(describeReason).join('；');

const accountLabels: Record<string, string> = { Futu: 'Futu', IB: 'IB', Crypto: '加密貨幣', Other: '其他', unknown: '帳戶不詳' };
export const accountLabel = (source: string) => source.split('、').map((entry) => accountLabels[entry] ?? entry).join('、');

const placesFor = (currency: string) => (currency === 'JPY' ? 0 : 2);

export function formatAmount(value: string | null | undefined, currency: string, options: { sign?: boolean } = {}): string {
  const parsed = parseDecimal(value);
  return parsed === null ? NOT_AVAILABLE : `${currency} ${toFixedText(parsed, placesFor(currency), options)}`;
}

export function formatRatio(value: string | null | undefined, options: { sign?: boolean } = { sign: true }): string {
  const parsed = parseDecimal(value);
  return parsed === null ? NOT_AVAILABLE : `${toFixedText(multiply(parsed, decimal(100)), 2, options)}%`;
}

/** 港元值換算為顯示幣別，只用該次快照保存的匯率。 */
export function presentHKD(
  valueHKD: string | null | undefined, currency: DisplayCurrency, rates: Record<string, string>, options: { sign?: boolean } = {},
): string {
  const parsed = parseDecimal(valueHKD);
  if (parsed === null) return NOT_AVAILABLE;
  const converted = convertStrict(parsed, 'HKD', currency, normalizeFxRates(rates));
  return converted.ok ? `${currency} ${toFixedText(converted.value, placesFor(currency), options)}` : NOT_CONVERTIBLE;
}

/** 各項均先加總後捨入；顯示值相加如有尾差，必須列明。 */
function roundingNote(
  total: string | null | undefined, parts: Array<[value: string | null | undefined, sign: 1 | -1]>, currency: DisplayCurrency, rates: Record<string, string>,
): string {
  const places = placesFor(currency);
  const shown = [total, ...parts.map(([value]) => value)].map((value) => {
    const parsed = parseDecimal(value);
    const converted = parsed === null ? null : convertStrict(parsed, 'HKD', currency, normalizeFxRates(rates));
    return converted?.ok ? roundTo(converted.value, places) : null;
  });
  if (shown.some((value) => value === null)) return '';
  const difference = shown[0]! - sum(parts.map(([, sign], index) => (sign === 1 ? shown[index + 1]! : -shown[index + 1]!)));
  return difference === 0n ? '' : `四捨五入尾差 ${currency} ${toFixedText(difference, places, { sign: true })}`;
}

/** 資產如本身以顯示幣別計價，直接用快照原值，不作來回換算。 */
export function presentHolding(
  holding: { valueLocal: string; valueHKD: string | null; currency: string }, currency: DisplayCurrency, rates: Record<string, string>,
): string {
  return holding.currency === currency
    ? formatAmount(holding.valueLocal, currency)
    : holding.valueHKD === null ? NOT_CONVERTIBLE : presentHKD(holding.valueHKD, currency, rates);
}

export function formatHongKongTime(value: string | null): string {
  return value ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : '歷史未保存';
}

export function describeOffset(minutes: number | null): string {
  if (minutes === null) return '未能計算偏差';
  if (minutes === 0) return '與月份界線一致';
  const magnitude = Math.abs(minutes);
  const days = Math.floor(magnitude / 1440);
  const hours = Math.floor((magnitude % 1440) / 60);
  const rest = magnitude % 60;
  const text = [days ? `${days} 日` : '', hours ? `${hours} 小時` : '', rest ? `${rest} 分鐘` : ''].filter(Boolean).join(' ');
  return `${minutes > 0 ? '遲' : '早'} ${text}`;
}

export interface ReportV2Line { key: string; label: string; value: string; note?: string; /** 來源連結。 */ href?: string }
export interface ReportV2Section { key: string; title: string; lines: ReportV2Line[] }

function returnLine(key: string, label: string, entry: ReportV2Return): ReportV2Line {
  if (entry.value === null) return { key, label, value: '不提供', note: describeReasons(entry.reasons) || undefined };
  const span = entry.startAt && entry.endAt ? `${formatHongKongTime(entry.startAt)} 至 ${formatHongKongTime(entry.endAt)}` : '';
  return {
    key, label, value: formatRatio(entry.value),
    note: [entry.method ? methodLabels[entry.method] : '', span, describeReasons(entry.notes)].filter(Boolean).join('｜') || undefined,
  };
}

export function toolsFor(facts: ReportFactsV2, currency: DisplayCurrency): PresentTools {
  const rates = facts.balances.closing?.fxRates ?? facts.balances.opening?.fxRates ?? { HKD: '1' };
  return {
    money: (value, sign = false) => presentHKD(value, currency, rates, { sign }), ratio: (value) => formatRatio(value), reasons: describeReasons, account: accountLabel,
    join: (...notes) => notes.filter(Boolean).join('｜') || undefined, residual: (total, parts) => roundingNote(total, parts, currency, rates),
  };
}

/** 各項資產的完整歸因清單，包括已清倉資產。 */
export const buildAssetSections = (facts: ReportFactsV2, currency: DisplayCurrency) => buildAssetLines(facts, toolsFor(facts, currency));
/** 逐宗成交、換倉及風險明細；內含使用者自行填寫的理由，不可送往模型或外部服務。 */
export const buildTrackingSections = (facts: ReportFactsV2, currency: DisplayCurrency) =>
  [...buildDecisionSections(facts, toolsFor(facts, currency)), ...buildRiskDetailSections(facts, toolsFor(facts, currency)), ...buildPhase4Details(facts, toolsFor(facts, currency))];

export function buildReportSections(facts: ReportFactsV2, currency: DisplayCurrency): ReportV2Section[] {
  const { opening, closing } = facts.balances;
  const { performance, flows, period } = facts;
  // 整份報告用同一套期末快照匯率顯示，令加減關係在任何幣別下均成立。
  const rates = closing?.fxRates ?? opening?.fxRates ?? { HKD: '1' };
  const money = (value: string | null | undefined, sign = false) => presentHKD(value, currency, rates, { sign });
  const transit = toText((parseDecimal(flows.closingTransitHKD) ?? 0n) - (parseDecimal(flows.openingTransitHKD) ?? 0n));
  const residual = (total: string | null | undefined, parts: Parameters<typeof roundingNote>[1]) => roundingNote(total, parts, currency, rates);
  const join = (...notes: Array<string | null | undefined>) => notes.filter(Boolean).join('｜') || undefined;
  const verified = flows.status === 'verified';
  const endpointLine = (key: string, label: string, balance: typeof opening): ReportV2Line => balance
    ? { key, label, value: formatHongKongTime(balance.valuationAt), note: `快照 ${balance.snapshotDate}｜${describeOffset(balance.offsetMinutes)}` }
    : { key, label, value: '缺少快照' };
  const sections: ReportV2Section[] = [
    { key: 'period', title: '報告期間及估值時間', lines: [
      { key: 'month', label: '報告月份', value: period.label, note: `${period.startDate} 零時至 ${period.nextStartDate} 零時前（香港時間）` },
      endpointLine('openingTime', '期初實際估值時間', opening),
      endpointLine('closingTime', '期末實際估值時間', closing),
    ] },
    { key: 'balances', title: '資產、負債及淨資產', lines: [
      { key: 'positiveAssets', label: '期末正值資產', value: money(closing?.positiveAssetsHKD) },
      { key: 'liabilities', label: '期末負債', value: money(closing?.liabilitiesHKD),
        note: closing?.complete ? join(`借貸 ${money(closing.borrowingHKD)}｜負現金 ${money(closing.negativeCashHKD)}｜其他負值 ${money(closing.otherNegativeHKD)}`,
          residual(closing.liabilitiesHKD, [[closing.borrowingHKD, 1], [closing.negativeCashHKD, 1], [closing.otherNegativeHKD, 1]])) : undefined },
      { key: 'openingNet', label: '期初淨資產', value: money(opening?.netAssetsHKD) },
      { key: 'closingNet', label: '期末淨資產', value: money(closing?.netAssetsHKD),
        note: join(closing?.complete ? '正值資產減負債' : '', residual(closing?.netAssetsHKD, [[closing?.positiveAssetsHKD, 1], [closing?.liabilitiesHKD, -1]])) },
      { key: 'assetChange', label: '淨資產變化', value: money(performance.assetChangeHKD, true),
        note: join(performance.assetChangeRatio === null
          ? describeReasons(performance.assetChangeReasons)
          : `${formatRatio(performance.assetChangeRatio)}，包含出入金，並非投資回報`,
        residual(performance.assetChangeHKD, [[closing?.netAssetsHKD, 1], [opening?.netAssetsHKD, -1]])) },
    ] },
    { key: 'flows', title: '資金流水核對', lines: [
      { key: 'flowStatus', label: '核對狀態', value: flowStatusLabels[flows.status],
        note: `已確認 ${flows.confirmedAccounts.length}／${flows.requiredAccounts.length} 個帳戶` },
      { key: 'calendarFlow', label: '本月外部淨入金', value: money(flows.calendarNetExternalHKD, true), note: verified ? '已核實' : '只反映帳面紀錄，尚未核實' },
      { key: 'snapshotFlow', label: '快照所記淨入金', value: money(flows.snapshotRecordedHKD, true) },
      { key: 'flowDifference', label: '兩者差異', value: money(flows.differenceHKD, true), note: flows.differenceReason ?? undefined },
      { key: 'transferFee', label: '內部轉帳', value: `${flows.internalTransferCount} 組已配對`, note: `手續費 ${money(flows.internalTransferFeesHKD)}，計入投資成本` },
    ] },
    { key: 'performance', title: '投資損益及回報（以港元計算）', lines: [
      { key: 'investmentResult', label: '投資損益', value: performance.investmentResultHKD === null ? '不提供' : money(performance.investmentResultHKD, true),
        note: performance.investmentResultHKD === null
          ? describeReasons(performance.investmentResultReasons)
          : join(`淨資產變化減去兩次估值之間的外部淨入金 ${money(flows.windowNetExternalHKD, true)}`,
            transit === '0' ? '' : `並調整轉帳途中資金 ${money(transit, true)}`,
            residual(performance.investmentResultHKD, [[performance.assetChangeHKD, 1], [flows.windowNetExternalHKD, -1], [transit, 1]])) },
      returnLine('snapshotPeriod', '快照期間回報', performance.snapshotPeriod),
      returnLine('estimatedMonth', '自然月估算回報', performance.estimatedMonth),
      returnLine('formalMonth', '正式自然月回報', performance.formalMonth),
      returnLine('moneyWeighted', '個人資金加權回報', performance.moneyWeighted),
    ] },
  ];
  sections.push(...buildPhase2Sections(facts, toolsFor(facts, currency)), ...buildPhase3Sections(facts, toolsFor(facts, currency)), ...buildPhase4Sections(facts, toolsFor(facts, currency)));
  if (performance.scenario) {
    sections.push({ key: 'scenario', title: '情境估算（並非正式結果）', lines: [
      { key: 'scenarioAssumption', label: '假設', value: performance.scenario.assumption },
      { key: 'scenarioResult', label: '假設成立時的損益', value: money(performance.scenario.investmentResultHKD, true),
        note: performance.scenario.estimatedReturn === null ? undefined : `假設成立時的估算回報 ${formatRatio(performance.scenario.estimatedReturn)}` },
    ] });
  }
  return sections;
}

export function buildLimitations(facts: ReportFactsV2): string[] {
  return facts.quality.issues.filter((entry) => entry.severity !== 'info' || entry.area === 'period')
    .map((entry) => [entry.message, entry.accountSource ? `帳戶：${accountLabel(entry.accountSource)}` : '', entry.amountHKD ? `涉及 ${formatAmount(entry.amountHKD, 'HKD', { sign: true })}` : '']
      .filter(Boolean).join('｜'));
}

/** 複製內容：附日期、口徑、幣別及限制，金額與畫面逐字一致。 */
export function buildCopyTextV2(facts: ReportFactsV2, body: string, currency: DisplayCurrency): string {
  const rates = facts.balances.closing?.fxRates ?? {};
  const rate = currency === 'HKD' ? '' : rates[currency] ? `（期末快照匯率：1 ${currency} = ${rates[currency]} HKD）` : '（期末快照沒有保存匯率，未能換算）';
  const limitations = buildLimitations(facts);
  return [
    `${facts.period.label}投資月報${facts.revision ? `（第 ${facts.revision} 版）` : ''}`,
    `生成時間：${facts.generatedAt}`,
    `顯示幣別：${currency}${rate}`,
    ...[...buildReportSections(facts, currency), ...buildAssetSections(facts, currency), ...buildTrackingSections(facts, currency)].flatMap((section) => [
      '', `【${section.title}】`,
      ...section.lines.map((line) => `${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}${line.href ? ` ${line.href}` : ''}`),
    ]),
    ...(limitations.length ? ['', '【資料限制】', ...limitations.map((line) => `- ${line}`)] : []),
    ...(body.trim() ? ['', body.trim()] : []),
  ].join('\n');
}

/** 舊版月報沒有新版事實資料，只附上已保存的日期、口徑及限制。 */
export function buildLegacyCopyText(params: {
  title: string; generatedAt: string; startDate?: string; endDate?: string; warnings?: string[]; body: string;
}): string {
  return [
    params.title,
    `生成時間：${params.generatedAt || '歷史未保存'}`,
    `比較期間：${params.startDate && params.endDate ? `${params.startDate} 至 ${params.endDate} 快照` : '歷史未保存'}`,
    '金額口徑：按生成當時的正文及幣別，未作換算',
    `資料限制：${params.warnings?.length ? params.warnings.join('；') : '舊版月報沒有保存資金流水核對狀態，當中的投資表現不可視為已核實'}`,
    '',
    params.body.trim(),
  ].join('\n');
}
