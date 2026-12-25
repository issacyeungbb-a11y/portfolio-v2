import { createHash } from 'node:crypto';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';

import { getFirebaseAdminDb } from './firebaseAdmin.js';
import {
  getAnalyzePortfolioErrorResponse,
  runPortfolioAnalysisRequest,
} from './analyzePortfolio.js';
import type { ModelInstrument } from './modelIdentity.js';
import { MODEL_FAILURE_TEXT, modelFailureOf } from './modelService.js';
// Runtime note:
// Vercel API routes currently import `server/scheduledAnalysis.js` directly.
// When you edit this file, you must keep `server/scheduledAnalysis.js` in sync
// until the runtime architecture is unified to a single maintained source.
import {
  compareSnapshots,
  selectRecentDistinctMonthlySnapshots,
  selectQuarterMonthEndSnapshots,
  type SnapshotComparisonSource,
} from './snapshotComparison.js';
import { readAdminPortfolioAssets } from './portfolioSnapshotAdmin.js';
import { describeSecurities, selectSearchSecurities } from './searchPrivacy.js';
import { buildReportAllocationSummaryFromHoldings } from '../src/lib/portfolio/reportAllocationSummary.js';
import {
  convertToHKDValue,
  normalizeCurrencyCode,
} from '../src/lib/currency.js';
import type {
  AnalysisCategory,
  AnalysisPromptSettings,
  AssetType,
  ReportDataQualitySummary,
  ReportFactsPayload,
  ReportAllocationSummary,
  SnapshotFxRatesUsed,
} from '../src/types/portfolio';
import type {
  PortfolioAnalysisModel,
  PortfolioAnalysisProvider,
  PortfolioAnalysisRequest,
  PortfolioAnalysisResponse,
} from '../src/types/portfolioAnalysis.js';

const SHARED_PORTFOLIO_COLLECTION = 'portfolio';
const SHARED_PORTFOLIO_DOC_ID = 'app';
const MONTHLY_ROUTE = '/api/cron-monthly-analysis' as const;
const QUARTERLY_ROUTE = '/api/manual-quarterly-report' as const;
const DEFAULT_DIAGNOSTIC_MODEL = 'claude-opus-5-6' as const;
const DEFAULT_DIAGNOSTIC_FALLBACK_MODEL = 'gemini-3.1-pro-preview' as const;
const PREFERRED_GROUNDED_SEARCH_MODEL = 'gemini-2.5-flash' as const;
const GROUNDED_SEARCH_FALLBACK_MODELS = ['gemini-2.5-pro', 'gemini-3.1-pro-preview'] as const;
export const SCHEDULED_MODEL_TIMEOUT_MS = 180_000;
const GROUNDED_SEARCH_BUDGET_MS = 60_000;
const MONTHLY_BASELINE_SNAPSHOT_TOLERANCE_DAYS = 5;
export const SCHEDULED_ANALYSIS_LOGIC_VERSION = '2026-05-01-p0-round3';
const REPORT_PROMPT_VERSION = '2026-05-01-p0-round3';

type AdminAsset = Awaited<ReturnType<typeof readAdminPortfolioAssets>>[number];
type ScheduledCategory = Extract<AnalysisCategory, 'asset_analysis' | 'asset_report'>;

interface SnapshotDocument {
  id?: string;
  date: string;
  totalValueHKD: number;
  netExternalFlowHKD?: number;
  snapshotQuality?: 'strict' | 'fallback';
  coveragePct?: number;
  fallbackAssetCount?: number;
  missingAssetCount?: number;
  fxSource?: 'cron_pipeline' | 'persisted' | 'live' | 'unknown';
  fxRatesUsed?: SnapshotFxRatesUsed;
  holdings: SnapshotComparisonSource['holdings'];
}

interface ResolvedMonthlySessionTarget {
  docId: string;
  collisionWithLegacy: boolean;
}

export class ScheduledAnalysisError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = 'ScheduledAnalysisError';
    this.status = status;
  }
}

function getGeminiApiKey() {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();

  if (!apiKey) {
    throw new ScheduledAnalysisError(
      '未設定 GEMINI_API_KEY 或 GOOGLE_API_KEY，暫時無法執行自動分析。',
      500,
    );
  }

  return apiKey;
}

export function getScheduledAnalysisModel(): PortfolioAnalysisModel {
  return process.env.ANTHROPIC_API_KEY?.trim()
    ? DEFAULT_DIAGNOSTIC_MODEL
    : DEFAULT_DIAGNOSTIC_FALLBACK_MODEL;
}

function resolveScheduledModelProvider(model: PortfolioAnalysisModel): PortfolioAnalysisProvider {
  return model.startsWith('claude-') ? 'anthropic' : 'google';
}

export function isAbortTimeoutError(error: unknown) {
  return modelFailureOf(error) === 'model_timeout';
}

function formatHKD(value: number) {
  return `${value.toLocaleString('en-HK', {
    maximumFractionDigits: 0,
  })} HKD`;
}

export function buildScheduledAnalysisTimeoutFallback(
  request: PortfolioAnalysisRequest,
  params: {
    title: string;
    model: PortfolioAnalysisModel;
    category: ScheduledCategory;
    delivery?: 'manual' | 'scheduled';
    error?: unknown;
  },
): PortfolioAnalysisResponse {
  const sortedHoldings = [...request.holdings].sort((left, right) => right.marketValueHKD - left.marketValueHKD);
  const totalValueHKD =
    request.totalValueHKD || sortedHoldings.reduce((sum, holding) => sum + holding.marketValueHKD, 0);
  const topHoldings = sortedHoldings.slice(0, 8);
  const topHoldingLines = topHoldings.map((holding, index) => {
    const weight = totalValueHKD > 0 ? (holding.marketValueHKD / totalValueHKD) * 100 : 0;
    const gainLossHKD = holding.marketValueHKD - holding.costValueHKD;

    return `${index + 1}. ${holding.ticker}｜${holding.name}｜市值 ${formatHKD(
      holding.marketValueHKD,
    )}｜佔比 ${weight.toFixed(1)}%｜帳面 ${gainLossHKD >= 0 ? '+' : ''}${formatHKD(gainLossHKD)}`;
  });
  const assetTypeLines = request.allocationsByType
    .slice(0, 8)
    .map((item) => `- ${item.assetType}：${item.percentage.toFixed(1)}%，${formatHKD(item.totalValueHKD)}`);
  const currencyLines = request.allocationsByCurrency
    .slice(0, 8)
    .map((item) => `- ${item.currency}：${item.percentage.toFixed(1)}%，${formatHKD(item.totalValueHKD)}`);
  const reason = modelFailureOf(params.error) ?? 'model_timeout';
  const failure = reason === 'model_timeout' ? '分析模型今次回應超時' : MODEL_FAILURE_TEXT[reason];

  const answer = [
    `【${params.title}】`,
    `一句話結論：${failure}，系統已先用已同步持倉、配置與快照資料生成可用版本，避免報告完全失敗。`,
    '',
    '【資產概況】',
    `- 總市值：約 ${formatHKD(totalValueHKD)}`,
    `- 資產數量：${request.assetCount} 項`,
    ...assetTypeLines,
    '',
    '【主要持倉】',
    ...topHoldingLines,
    sortedHoldings.length > topHoldings.length
      ? `- 其餘 ${sortedHoldings.length - topHoldings.length} 項合計約 ${formatHKD(
          sortedHoldings.slice(topHoldings.length).reduce((sum, holding) => sum + holding.marketValueHKD, 0),
        )}`
      : '',
    '',
    '【幣別曝險】',
    ...currencyLines,
    '',
    '【後續跟進】',
    '1. 優先檢查最大持倉與最大帳面虧損項目，確認是否需要調整集中度。',
    '2. 留意幣別曝險是否集中於單一貨幣，尤其是現金流與投資貨幣不一致的部分。',
    '3. 待模型回應穩定後，可重新生成一次報告取得完整宏觀連結與行動建議。',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ok: true,
    route: '/api/analyze',
    mode: 'live',
    cacheKey: request.cacheKey,
    category: params.category,
    provider: resolveScheduledModelProvider(params.model),
    model: params.model,
    snapshotHash: request.snapshotHash,
    enrichmentStatus: 'partial',
    analysisQuestion: request.analysisQuestion ?? '',
    analysisBackground: request.analysisBackground ?? '',
    delivery: params.delivery ?? 'scheduled',
    generatedAt: new Date().toISOString(),
    answer,
    usedPortfolioFacts: [
      `總市值約 ${formatHKD(totalValueHKD)}`,
      `持倉數量 ${request.assetCount} 項`,
      topHoldings[0] ? `最大持倉 ${topHoldings[0].ticker}` : '',
    ].filter(Boolean),
    uncertainty: [
      `${reason === 'model_timeout' ? '分析模型回應超時' : failure}，已改用持倉資料生成簡化報告。`,
      '此版本未完成模型深度推理；如需要完整宏觀連結，可稍後重新生成。',
    ],
    suggestedActions: ['稍後重新生成完整月報。', '先檢查主要持倉、資產類別與幣別集中度。'],
    isTimeoutFallback: true,
  };
}

function getAssetMarketValueHKD(asset: Pick<AdminAsset, 'quantity' | 'currentPrice' | 'currency'>) {
  return convertToHKDValue(asset.quantity * asset.currentPrice, asset.currency);
}

function getAssetCostValueHKD(asset: Pick<AdminAsset, 'quantity' | 'averageCost' | 'currency'>) {
  return convertToHKDValue(asset.quantity * asset.averageCost, asset.currency);
}

function getHongKongDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getHongKongYearMonthLabel(date = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: 'long',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${year}年${month.endsWith('月') ? month : `${month}月`}`;
}

function getHongKongMonthKey(date = new Date()) {
  const { year, month } = getHongKongDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getCoveredMonthKey(date = new Date()) {
  const { year, month } = getHongKongDateParts(date);
  const coveredMonth = month === 1 ? 12 : month - 1;
  const coveredYear = month === 1 ? year - 1 : year;
  return `${coveredYear}-${String(coveredMonth).padStart(2, '0')}`;
}

export function getCoveredMonthLabel(date = new Date()) {
  const [year, month] = getCoveredMonthKey(date).split('-');
  return `${year}年${Number(month)}月`;
}

function getCurrentQuarterNumber(date = new Date()) {
  const month = Number(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Hong_Kong',
      month: 'numeric',
    }).format(date),
  );

  return Math.floor((month - 1) / 3) + 1;
}

function getHongKongQuarterLabel(date = new Date()) {
  return `${new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
  }).format(date)}年Q${getCurrentQuarterNumber(date)}`;
}

export function getPreviousCompletedQuarterLabel(date = new Date()) {
  const { year } = getHongKongDateParts(date);
  const currentQuarterNumber = getCurrentQuarterNumber(date);
  const previousQuarterNumber = currentQuarterNumber === 1 ? 4 : currentQuarterNumber - 1;
  const previousQuarterYear = currentQuarterNumber === 1 ? year - 1 : year;
  return `${previousQuarterYear}年Q${previousQuarterNumber}`;
}

function getHongKongDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    Number(formatter.find((part) => part.type === type)?.value ?? '0');

  return {
    year: getPart('year'),
    month: getPart('month'),
    day: getPart('day'),
    hour: getPart('hour'),
  };
}

function getQuarterStartMonth(month: number) {
  return Math.floor((month - 1) / 3) * 3 + 1;
}

async function resolveMonthlyAnalysisSessionTarget(params: {
  coveredMonthKey: string;
  periodStartDate: string;
  periodEndDate: string;
}): Promise<ResolvedMonthlySessionTarget> {
  const db = getFirebaseAdminDb();
  const docId = getCoveredMonthlyAnalysisSessionDocId(params.coveredMonthKey);
  const monthlyDoc = await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('analysisSessions')
    .doc(docId)
    .get();

  if (!monthlyDoc.exists) {
    return { docId, collisionWithLegacy: false };
  }

  const data = monthlyDoc.data() as Record<string, unknown> | undefined;
  const reportFactsPayload =
    data && typeof data.reportFactsPayload === 'object' && data.reportFactsPayload !== null
      ? (data.reportFactsPayload as Record<string, unknown>)
      : null;
  const periodStartDate =
    typeof reportFactsPayload?.periodStartDate === 'string'
      ? reportFactsPayload.periodStartDate
      : typeof data?.periodStartDate === 'string'
        ? data.periodStartDate
        : '';
  const periodEndDate =
    typeof reportFactsPayload?.periodEndDate === 'string'
      ? reportFactsPayload.periodEndDate
      : typeof data?.periodEndDate === 'string'
        ? data.periodEndDate
        : '';

  if (periodStartDate === params.periodStartDate && periodEndDate === params.periodEndDate) {
    return { docId, collisionWithLegacy: false };
  }

  return { docId: `${docId}-v2`, collisionWithLegacy: true };
}

/** 指定文件是否載有完整（並非簡化版）的報告。 */
async function hasCompleteReport(collection: 'analysisSessions' | 'quarterlyReports', docId: string) {
  const data = (await getFirebaseAdminDb().collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID).collection(collection).doc(docId).get()).data();
  return Boolean(data && (data.result || data.report) && data.isTimeoutFallback !== true);
}

const comparisonInstruments = (comparisons: Array<ReturnType<typeof compareSnapshots> | null>): ModelInstrument[] =>
  comparisons.flatMap((comparison) => (comparison?.holdingChanges ?? []).map(({ ticker, name }) => ({ ticker, name })));

async function hasExistingMonthlyAnalysis(params: {
  title: string;
  sessionDocId: string;
  periodStartDate: string;
  periodEndDate: string;
}) {
  const db = getFirebaseAdminDb();
  const monthlyDoc = await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('analysisSessions')
    .doc(params.sessionDocId)
    .get();

  if (monthlyDoc.exists) {
    const data = monthlyDoc.data() as Record<string, unknown> | undefined;
    const reportFactsPayload =
      data && typeof data.reportFactsPayload === 'object' && data.reportFactsPayload !== null
        ? (data.reportFactsPayload as Record<string, unknown>)
        : null;
    const periodStartDate =
      typeof reportFactsPayload?.periodStartDate === 'string'
        ? reportFactsPayload.periodStartDate
        : typeof data?.periodStartDate === 'string'
          ? data.periodStartDate
          : '';
    const periodEndDate =
      typeof reportFactsPayload?.periodEndDate === 'string'
        ? reportFactsPayload.periodEndDate
        : typeof data?.periodEndDate === 'string'
          ? data.periodEndDate
          : '';

    return periodStartDate === params.periodStartDate && periodEndDate === params.periodEndDate;
  }

  const snapshot = await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('analysisSessions')
    .where('category', '==', 'asset_analysis')
    .where('title', '==', params.title)
    .limit(1)
    .get();

  return !snapshot.empty;
}


function getPreviousQuarterEndDate(date = new Date()) {
  const { year, month } = getHongKongDateParts(date);
  const quarterStartMonth = getQuarterStartMonth(month);
  const previousQuarterEnd = new Date(year, quarterStartMonth - 1, 0);

  return [
    previousQuarterEnd.getFullYear(),
    String(previousQuarterEnd.getMonth() + 1).padStart(2, '0'),
    String(previousQuarterEnd.getDate()).padStart(2, '0'),
  ].join('-');
}

export function getQuarterEndDateBefore(quarterEndDate: string) {
  const normalized = quarterEndDate.trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(normalized);

  if (!match) {
    throw new Error(`Invalid quarter end date: ${quarterEndDate}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);

  if (month === 3) return `${year - 1}-12-31`;
  if (month === 6) return `${year}-03-31`;
  if (month === 9) return `${year}-06-30`;
  if (month === 12) return `${year}-09-30`;

  throw new Error(`Invalid quarter end month: ${quarterEndDate}`);
}

export function getMonthlyAnalysisSessionDocId(dateKey: string) {
  const normalized = dateKey.trim();

  if (!normalized) {
    return 'monthly-unknown';
  }

  return `monthly-${normalized.slice(0, 7)}`;
}

export function getCoveredMonthlyAnalysisSessionDocId(coveredMonthKey: string) {
  const normalized = coveredMonthKey.trim();
  return normalized ? `monthly-${normalized.slice(0, 7)}` : 'monthly-unknown';
}

function getQuarterlyReportDocId(quarter: string) {
  return `quarterly-${quarter}`;
}

function isFirestoreAlreadyExistsError(error: unknown) {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const value = error as Record<string, unknown>;
  const code = value.code;
  const message = typeof value.message === 'string' ? value.message.toLowerCase() : '';

  return (
    code === 6 ||
    code === '6' ||
    (typeof code === 'string' && code.toLowerCase().includes('already-exists')) ||
    message.includes('already exists')
  );
}

export function getDefaultServerPromptSettings(): AnalysisPromptSettings {
  return {
    asset_analysis: [
      '你是每月資產分析助手，定位是監察、告警、下月行動。',
      '系統會在正文前顯示結構化「資產分佈總覽」圖像卡；你不要生成圖表、表格或圖表資料，也不要逐項重覆卡片上的百分比分布。',
      '你必須引用系統提供的「過去一個月宏觀與市場背景摘要」，並將其與目前資產配置、月度變化、幣別曝險逐項對照；不要只做一般配置診斷。',
      '固定輸出欄目，並按順序使用以下標題：',
      '1. 【本月一句總結】（必須同時提及本月資產變化方向、過去一個月主要宏觀 / 市場背景、組合最大風險或最大機會）',
      '2. 【本月資產變化摘要】（以 4-6 個「- 」開頭的短點輸出，每點一行，必須區分總資產變化、淨入金 / 出金、扣除資金流後表現、資金流覆蓋率、最大貢獻者 / 最大拖累者，並判斷升幅是否集中於少數高 beta / 加密 / 科技資產）',
      '3. 【組合健康檢查】（以「- 」列點做宏觀壓力測試：risk-on 持續時如何受惠、risk-off 時最大風險、現金 / 債券是否足夠防守、USD / HKD / JPY 幣別曝險是否需要留意；如果 dataQualitySummary.status 不是 ok，要限制結論強度）',
      '4. 【三個重點觀察】（剛好 3 點；每點必須使用「宏觀背景 → 對我資產的影響 → 投資含義」格式，不可只列持倉集中度，亦不可只寫普通新聞摘要）',
      '5. 【下月行動建議】（必須分成「必須跟進 / 可以考慮 / 暫時不建議」，每項都要有觸發條件；不要寫成直接買賣指令，不要給確定性價格預測）',
      '每段要引用可核對的持倉、變化、資金流、幣別或風險；如果資料不足，要直說，並降低結論強度。',
      '如果 comparison 顯示持倉 previous value 為 0，或大量持倉被標示為 new，不可直接解讀為單月價格貢獻；必須說明可能混合新建倉、資料補錄、snapshot matching 或 baseline holdings 缺失。',
      '如果某資產 costValue 或 averageCost 為 0，不可判斷為全為未實現利潤；必須寫明成本資料為 0 或缺失，無法準確判斷實際盈虧，並把補回成本資料列為必須跟進。',
      '幣別曝險必須分清報價貨幣曝險與經濟風險曝險；加密貨幣以 USD 報價，不等於完全美元資產。',
      '下月行動建議的觸發條件要盡量量化，例如單一資產 > 20%、加密合計 > 30%、現金 < 3%、SGOV + 現金 < 10%、BTC 7 日跌幅 > 15%、高 beta 股票合計超過股票部位 60%。',
      '如果 dataQualitySummary.status 是 partial / warning，必須把資料修復列入「必須跟進」，不可只放在備註。',
    ].join('\n'),
    general_question: '你是投資組合對話助手，請直接回答我當次提出的問題。',
    asset_report: [
      '你是季度資產報告撰寫助手，定位是季度總結、歸因、正式歸檔。',
      '系統會在正文前顯示結構化「資產分佈總覽」圖像卡；你不要生成圖表、表格或圖表資料，也不要逐項重覆卡片上的百分比分布。',
      '你只需要承接系統提供的分佈判讀、季度對比、趨勢與外部背景，寫成可歸檔的正式文字。',
      '固定輸出欄目，並按順序使用以下標題：',
      '1. 【管理層摘要】',
      '2. 【季度總覽】',
      '3. 【資產配置分佈】',
      '4. 【幣別曝險】',
      '5. 【重點持倉分析】',
      '6. 【季度對比摘要】',
      '7. 【主要風險與集中度】',
      '8. 【下季觀察重點】',
      '寫作要短而準，避免空泛投資常識；如果資料不足，要直說。',
      '涉及多個重點的段落，每個重點獨立一行並以「- 」開頭；限制提示用全形括號（）包住獨立成行。',
    ].join('\n'),
  };
}

function normalizePromptValue(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export async function readAnalysisPromptSettings() {
  const db = getFirebaseAdminDb();
  const defaults = getDefaultServerPromptSettings();
  const snapshot = await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('analysisSettings')
    .doc('prompts')
    .get();
  const value = snapshot.exists ? (snapshot.data() as Record<string, unknown>) : {};

  return {
    asset_analysis: normalizePromptValue(value.asset_analysis, defaults.asset_analysis),
    general_question: normalizePromptValue(value.general_question, defaults.general_question),
    asset_report: normalizePromptValue(value.asset_report, defaults.asset_report),
  } satisfies AnalysisPromptSettings;
}

function normalizeHoldingForSignature(asset: AdminAsset) {
  return {
    id: asset.id,
    name: asset.name,
    symbol: asset.symbol,
    assetType: asset.assetType,
    accountSource: asset.accountSource,
    currency: asset.currency,
    quantity: Number(asset.quantity.toFixed(8)),
    averageCost: Number(asset.averageCost.toFixed(8)),
    currentPrice: Number(asset.currentPrice.toFixed(8)),
  };
}

function createSnapshotHashFromAssets(assets: AdminAsset[]) {
  const normalized = [...assets]
    .map(normalizeHoldingForSignature)
    .sort((left, right) => left.id.localeCompare(right.id));

  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function createSnapshotHashFromSnapshot(snapshot: SnapshotComparisonSource) {
  const normalized = {
    date: snapshot.date,
    totalValueHKD: Number(snapshot.totalValueHKD.toFixed(4)),
    holdings: [...snapshot.holdings]
      .map((holding) => ({
        assetId: holding.assetId,
        ticker: holding.ticker,
        name: holding.name,
        assetType: holding.assetType,
        accountSource: holding.accountSource ?? '',
        currency: holding.currency,
        quantity: Number(holding.quantity.toFixed(8)),
        currentPrice: Number(holding.currentPrice.toFixed(8)),
        marketValueHKD: Number(holding.marketValueHKD.toFixed(4)),
      }))
      .sort((left, right) =>
        `${left.assetId}|${left.ticker}|${left.currency}`.localeCompare(
          `${right.assetId}|${right.ticker}|${right.currency}`,
        ),
      ),
  };

  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function createCacheKey(
  snapshotHash: string,
  category: AnalysisCategory,
  analysisModel: PortfolioAnalysisModel,
  analysisQuestion: string,
  analysisBackground: string,
) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        snapshotHash,
        category,
        analysisModel,
        analysisQuestion: analysisQuestion.trim(),
        analysisBackground: analysisBackground.trim(),
      }),
    )
    .digest('hex');
}

export function buildAnalysisRequestFromAssets(params: {
  assets: AdminAsset[];
  category: AnalysisCategory;
  analysisQuestion: string;
  analysisBackground: string;
  analysisModel: PortfolioAnalysisModel;
  conversationContext?: string;
  snapshotHashOverride?: string;
}): PortfolioAnalysisRequest {
  const {
    assets,
    category,
    analysisQuestion,
    analysisBackground,
    analysisModel,
    conversationContext = '',
    snapshotHashOverride,
  } = params;
  const snapshotHash = snapshotHashOverride || createSnapshotHashFromAssets(assets);
  const cacheKey = createCacheKey(
    snapshotHash,
    category,
    analysisModel,
    analysisQuestion,
    analysisBackground,
  );
  const totalValueHKD = assets.reduce(
    (sum, asset) => sum + getAssetMarketValueHKD(asset),
    0,
  );
  const totalCostHKD = assets.reduce(
    (sum, asset) => sum + getAssetCostValueHKD(asset),
    0,
  );
  const typeBuckets = new Map<AssetType, number>();
  const currencyBuckets = new Map<string, number>();

  for (const asset of assets) {
    const valueHKD = getAssetMarketValueHKD(asset);
    typeBuckets.set(asset.assetType, (typeBuckets.get(asset.assetType) ?? 0) + valueHKD);
    const normalizedCurrency = normalizeCurrencyCode(asset.currency);
    currencyBuckets.set(normalizedCurrency, (currencyBuckets.get(normalizedCurrency) ?? 0) + valueHKD);
  }

  return {
    cacheKey,
    snapshotHash,
    category,
    analysisModel,
    analysisQuestion,
    analysisBackground,
    conversationContext,
    assetCount: assets.length,
    totalValueHKD,
    totalCostHKD,
    holdings: [...assets]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((asset) => ({
        id: asset.id,
        name: asset.name,
        ticker: asset.symbol,
        assetType: asset.assetType,
        accountSource: asset.accountSource,
        currency: asset.currency,
        quantity: asset.quantity,
        averageCost: asset.averageCost,
        currentPrice: asset.currentPrice,
        marketValue: asset.quantity * asset.currentPrice,
        marketValueHKD: getAssetMarketValueHKD(asset),
        costValue: asset.quantity * asset.averageCost,
        costValueHKD: getAssetCostValueHKD(asset),
      })),
    allocationsByType: [...typeBuckets.entries()]
      .map(([assetType, bucketTotal]) => ({
        assetType,
        totalValueHKD: bucketTotal,
        percentage: totalValueHKD === 0 ? 0 : (bucketTotal / totalValueHKD) * 100,
      }))
      .sort((left, right) => right.totalValueHKD - left.totalValueHKD),
    allocationsByCurrency: [...currencyBuckets.entries()]
      .map(([currency, bucketTotal]) => ({
        currency,
        totalValueHKD: bucketTotal,
        percentage: totalValueHKD === 0 ? 0 : (bucketTotal / totalValueHKD) * 100,
      }))
      .sort((left, right) => right.totalValueHKD - left.totalValueHKD),
  };
}

/** 固定文字，不隨實際組合改變。 */
const SEARCH_SCOPE_NOTE = '涵蓋資產類別：股票、基金、債券、加密貨幣及現金（以上代號只屬部分公開證券，次序與比重無關）';

export function getSearchSummaryPrompt(params: {
  assets: AdminAsset[];
  mode: 'monthly' | 'quarterly';
}) {
  const tickers = describeSecurities(selectSearchSecurities(params.assets)) || '沒有指定，請只整理整體市場背景';

  if (params.mode === 'quarterly') {
    return [
      '請使用 Google Search 幫我整理投資組合相關的外部市場摘要，只輸出摘要文字，不要做投資分析或建議。',
      '重點整理：',
      '1. 當季主要市場表現與宏觀環境',
      '2. 目前主要持倉近況',
      '3. 可能影響本季度投資組合的關鍵背景',
      `主要股票 / ETF 代碼：${tickers}`,
      SEARCH_SCOPE_NOTE,
      '請用繁體中文，寫成可直接提供給另一個 AI 做季度報告的背景摘要。',
    ].join('\n');
  }

  return [
    '請使用 Google Search 幫我整理投資組合相關的外部市場背景，只輸出精簡摘要，不要做投資分析、買賣建議或價格預測。',
    '時間範圍：只總結過去一個月最重要的變化。',
    '請按以下結構輸出，每部分 1-3 句，避免長篇新聞摘要：',
    '1. 過去一個月市場主線：必須明確判斷偏 risk-on / risk-off / mixed，並簡述主因',
    '2. 主要宏觀因素：聚焦利率、通脹、美元、股市情緒、加密市場',
    '3. 股票 / ETF 影響',
    '4. 加密貨幣影響',
    '5. 現金 / 債券 / 利率影響',
    '6. 匯率與 USD / HKD / JPY 影響',
    '7. 下月值得觀察的 3-5 個外部因素',
    `主要股票 / ETF 代碼：${tickers}`,
    SEARCH_SCOPE_NOTE,
    '請優先整理可能影響上述持倉與資產類別的共同背景，不要逐項覆述所有新聞。',
    '請用繁體中文，控制在 800-1200 中文字以內，寫成可直接提供給另一個 AI 做每月資產診斷的背景摘要。',
  ].join('\n');
}

function getSearchModelCandidates() {
  const preferred = process.env.GROUNDED_GEMINI_MODEL?.trim() || PREFERRED_GROUNDED_SEARCH_MODEL;
  return [preferred, ...GROUNDED_SEARCH_FALLBACK_MODELS.filter((model) => model !== preferred)];
}

function getGeminiResponseText(response: unknown) {
  if (typeof (response as { text?: unknown })?.text === 'string') {
    return ((response as { text: string }).text).trim();
  }

  const candidates = (response as Record<string, unknown>)?.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  const content = (candidates[0] as Record<string, unknown>)?.content as Record<string, unknown> | undefined;
  const parts = content?.parts;
  if (!Array.isArray(parts)) return '';

  return parts
    .map((part) => {
      if (typeof part !== 'object' || part === null) return '';
      const text = (part as Record<string, unknown>).text;
      return typeof text === 'string' ? text : '';
    })
    .join('\n')
    .trim();
}

function getGroundingFailureReason(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '');

  if (/spending cap/i.test(message)) {
    return {
      reason: 'Google AI Studio 專案已超出每月 spending cap，因此 Gemini Google Search grounding 被暫停。',
      followUp: '請到 AI Studio 的 Spend / Billing 設定提高或重設每月上限，然後重新生成報告。',
    };
  }

  if (/quota|rate limit|resource exhausted|429/i.test(message)) {
    return {
      reason: 'Google Gemini / Google Search grounding 配額暫時用盡或被限流。',
      followUp: '請稍後再試，或檢查 Google AI Studio / Google Cloud 的 API 配額設定。',
    };
  }

  if (/api key|permission|forbidden|unauthorized|billing/i.test(message)) {
    return {
      reason: 'Google API key、權限或帳單設定未能通過 Google Search grounding 要求。',
      followUp: '請檢查 Vercel 環境變數內的 GEMINI_API_KEY / GOOGLE_API_KEY，以及 Google AI Studio 帳單與權限設定。',
    };
  }

  if (isAbortTimeoutError(error)) {
    return {
      reason: 'Google Search grounding 請求逾時，未能在限定時間內回傳摘要。',
      followUp: '請稍後重新生成；如情況持續，可能需要延長 function timeout 或降低搜尋摘要範圍。',
    };
  }

  return {
    reason: 'Google Search grounding 未能回傳有效摘要。',
    followUp: '請稍後重新生成；如情況持續，請檢查 Vercel runtime logs 內的 Gemini grounding 錯誤。',
  };
}

export function buildGroundingUnavailableSummary(params: {
  mode: 'monthly' | 'quarterly';
  error: unknown;
}) {
  const periodLabel = params.mode === 'monthly' ? '本月' : '本季';
  const { reason, followUp } = getGroundingFailureReason(params.error);

  return [
    `宏觀背景${periodLabel}未能取得有效 Google Search 摘要。`,
    `原因：${reason}`,
    `跟進：${followUp}`,
    '在重新生成前，報告只會以目前持倉、資產快照、資產分佈與月度/季度變化作為主要分析基礎；請避免把宏觀判讀視為已完成的外部市場核實。',
  ].join('\n');
}

async function generateGeminiContentViaRest(args: {
  apiKey: string;
  model: string;
  prompt: string;
  maxOutputTokens?: number;
  googleSearch?: boolean;
  timeoutMs?: number;
}) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    args.model,
  )}:generateContent?key=${encodeURIComponent(args.apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: args.prompt }] }],
      generationConfig: {
        ...(typeof args.maxOutputTokens === 'number' ? { maxOutputTokens: args.maxOutputTokens } : {}),
      },
      ...(args.googleSearch ? { tools: [{ googleSearch: {} }] } : {}),
    }),
    signal: AbortSignal.timeout(args.timeoutMs ?? (args.googleSearch ? 45_000 : 60_000)),
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const message =
      typeof payload === 'object' &&
      payload !== null &&
      'error' in payload &&
      typeof (payload as { error?: { message?: unknown } }).error?.message === 'string'
        ? (payload as { error: { message: string } }).error.message
        : `Gemini REST request failed with status ${response.status}`;
    throw new Error(message);
  }

  return payload;
}

export async function generateGroundedSearchSummary(params: {
  assets: AdminAsset[];
  mode: 'monthly' | 'quarterly';
  deadline?: number;
}) {
  const prompt = getSearchSummaryPrompt(params);
  const candidates = getSearchModelCandidates();
  let lastError: unknown = null;
  const deadline = Math.min(Date.now() + GROUNDED_SEARCH_BUDGET_MS, (params.deadline ?? Infinity) - 20_000);

  for (const model of candidates) {
    if (Date.now() >= deadline) break;
    try {
      const response = await generateGeminiContentViaRest({
        apiKey: getGeminiApiKey(),
        model,
        prompt,
        maxOutputTokens: 2500,
        googleSearch: true,
        timeoutMs: Math.max(1, Math.min(45_000, deadline - Date.now())),
      });

      const summary = getGeminiResponseText(response);

      if (summary) {
        return {
          provider: 'google' as const,
          model,
          summary,
        };
      }

      console.warn(
        `[scheduledAnalysis] Gemini grounding returned empty summary for model ${model}; trying fallback if available.`,
      );
    } catch (error) {
      console.warn(
        `[scheduledAnalysis] Gemini grounding fallback from model ${model}: ${
          error instanceof Error ? error.message : 'unknown_error'
        }`,
      );
      lastError = error;
    }
  }

  return {
    provider: 'google' as const,
    model: candidates[0],
    summary: buildGroundingUnavailableSummary({ mode: params.mode, error: lastError }),
    error: lastError instanceof Error ? lastError.message : 'grounding_failed',
  };
}

export function normalizeSnapshotDocument(
  value: Record<string, unknown>,
  snapshotId?: string,
): SnapshotDocument {
  const holdings = Array.isArray(value.holdings)
    ? value.holdings
        .filter((item) => typeof item === 'object' && item !== null)
        .map((item) => {
          const holding = item as Record<string, unknown>;

          return {
            assetId: typeof holding.assetId === 'string' ? holding.assetId : '',
            ticker:
              typeof holding.symbol === 'string'
                ? holding.symbol
                : typeof holding.ticker === 'string'
                  ? holding.ticker
                  : '',
            name:
              typeof holding.name === 'string'
                ? holding.name
                : typeof holding.assetName === 'string'
                  ? holding.assetName
                  : '',
            assetType:
              holding.assetType === 'stock' ||
              holding.assetType === 'etf' ||
              holding.assetType === 'bond' ||
              holding.assetType === 'crypto' ||
              holding.assetType === 'cash'
                ? holding.assetType
                : 'stock',
            accountSource:
              typeof holding.accountSource === 'string' && holding.accountSource.trim()
                ? holding.accountSource.trim()
                : undefined,
            currency:
              typeof holding.currency === 'string'
                ? normalizeCurrencyCode(holding.currency)
                : 'HKD',
            quantity: typeof holding.quantity === 'number' ? holding.quantity : 0,
            currentPrice: typeof holding.currentPrice === 'number' ? holding.currentPrice : 0,
            priceAsOf: typeof holding.priceAsOf === 'string' ? holding.priceAsOf : undefined,
            marketValueHKD: (() => {
              if (typeof holding.marketValueHKD === 'number') {
                return holding.marketValueHKD;
              }

              const currency =
                typeof holding.currency === 'string' ? holding.currency : 'HKD';

              if (typeof holding.marketValue === 'number') {
                return convertToHKDValue(holding.marketValue, currency);
              }

              const quantity = typeof holding.quantity === 'number' ? holding.quantity : 0;
              const currentPrice =
                typeof holding.currentPrice === 'number' ? holding.currentPrice : 0;
              return convertToHKDValue(quantity * currentPrice, currency);
            })(),
          };
        })
    : [];

  const fallbackTotalValueHKD = holdings.reduce((sum, holding) => sum + holding.marketValueHKD, 0);

  return {
    id: snapshotId,
    date: typeof value.date === 'string' ? value.date : '',
    totalValueHKD:
      typeof value.totalValueHKD === 'number' ? value.totalValueHKD : fallbackTotalValueHKD,
    netExternalFlowHKD:
      typeof value.netExternalFlowHKD === 'number' ? value.netExternalFlowHKD : undefined,
    snapshotQuality: value.snapshotQuality === 'fallback' ? 'fallback' : 'strict',
    coveragePct: typeof value.coveragePct === 'number' ? value.coveragePct : undefined,
    fallbackAssetCount:
      typeof value.fallbackAssetCount === 'number' ? value.fallbackAssetCount : undefined,
    missingAssetCount:
      typeof value.missingAssetCount === 'number' ? value.missingAssetCount : undefined,
    fxSource:
      value.fxSource === 'cron_pipeline' ||
      value.fxSource === 'persisted' ||
      value.fxSource === 'live'
        ? value.fxSource
        : 'unknown',
    fxRatesUsed:
      typeof value.fxRatesUsed === 'object' && value.fxRatesUsed !== null
        ? {
            USD:
              typeof (value.fxRatesUsed as Record<string, unknown>).USD === 'number'
                ? ((value.fxRatesUsed as Record<string, unknown>).USD as number)
                : undefined,
            JPY:
              typeof (value.fxRatesUsed as Record<string, unknown>).JPY === 'number'
                ? ((value.fxRatesUsed as Record<string, unknown>).JPY as number)
                : undefined,
            HKD:
              typeof (value.fxRatesUsed as Record<string, unknown>).HKD === 'number'
                ? ((value.fxRatesUsed as Record<string, unknown>).HKD as number)
                : undefined,
          }
        : undefined,
    holdings,
  };
}

function buildSnapshotFromAssets(
  assets: AdminAsset[],
  date: string,
): SnapshotComparisonSource {
  return {
    date,
    totalValueHKD: assets.reduce(
      (sum, asset) => sum + getAssetMarketValueHKD(asset),
      0,
    ),
    holdings: assets
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((asset) => ({
        assetId: asset.id,
        ticker: asset.symbol,
        name: asset.name,
        assetType: asset.assetType,
        accountSource: asset.accountSource,
        currency: asset.currency,
        quantity: asset.quantity,
        currentPrice: asset.currentPrice,
        marketValueHKD: getAssetMarketValueHKD(asset),
      })),
  };
}

function getSnapshotAssetLookupKey(value: {
  symbol?: string;
  ticker?: string;
  currency?: string;
}) {
  return `${(value.symbol ?? value.ticker ?? '').trim().toUpperCase()}|${(value.currency ?? '').trim().toUpperCase()}`;
}

function buildAssetsFromSnapshot(
  snapshot: SnapshotComparisonSource,
  liveAssets: AdminAsset[],
): AdminAsset[] {
  const assetsById = new Map(liveAssets.map((asset) => [asset.id, asset]));
  const assetsByTickerCurrency = new Map(
    liveAssets.map((asset) => [getSnapshotAssetLookupKey(asset), asset]),
  );

  return snapshot.holdings.map((holding) => {
    const matchedAsset =
      assetsById.get(holding.assetId) ??
      assetsByTickerCurrency.get(getSnapshotAssetLookupKey(holding));
    const averageCost = matchedAsset?.averageCost ?? 0;

    return {
      id: holding.assetId || getSnapshotAssetLookupKey(holding),
      name: holding.name,
      symbol: holding.ticker,
      assetType: holding.assetType as AssetType,
      accountSource:
        holding.accountSource === 'Futu' ||
        holding.accountSource === 'IB' ||
        holding.accountSource === 'Crypto' ||
        holding.accountSource === 'Other'
          ? holding.accountSource
          : matchedAsset?.accountSource ?? 'Other',
      currency: holding.currency,
      quantity: holding.quantity,
      averageCost,
      currentPrice: holding.currentPrice,
      priceSourceName: matchedAsset?.priceSourceName,
      priceSourceUrl: matchedAsset?.priceSourceUrl,
    };
  });
}

function buildSnapshotDataQualitySummary(params: {
  snapshotMeta: SnapshotDocument;
}): ReportDataQualitySummary {
  const warningMessages: string[] = ['以季末／月初歸檔快照品質為準；過期即時價格數量不適用。'];
  const coveragePct = params.snapshotMeta.coveragePct;
  const fallbackAssetCount = params.snapshotMeta.fallbackAssetCount;
  const missingAssetCount = params.snapshotMeta.missingAssetCount;

  if (params.snapshotMeta.snapshotQuality === 'fallback') {
    warningMessages.push('快照使用 fallback 價格或降級資料。');
  }
  if (typeof coveragePct === 'number' && coveragePct < 100) {
    warningMessages.push(`快照價格覆蓋率只有 ${coveragePct}%。`);
  }
  if (typeof fallbackAssetCount === 'number' && fallbackAssetCount > 0) {
    warningMessages.push(`快照有 ${fallbackAssetCount} 項資產沿用 fallback 價格。`);
  }
  if (typeof missingAssetCount === 'number' && missingAssetCount > 0) {
    warningMessages.push(`快照有 ${missingAssetCount} 項資產缺少價格或資料。`);
  }

  let status: ReportDataQualitySummary['status'] = 'ok';
  if (
    (typeof missingAssetCount === 'number' && missingAssetCount > 0) ||
    (typeof coveragePct === 'number' && coveragePct < 80)
  ) {
    status = 'warning';
  } else if (
    params.snapshotMeta.snapshotQuality === 'fallback' ||
    (typeof coveragePct === 'number' && coveragePct < 100) ||
    (typeof fallbackAssetCount === 'number' && fallbackAssetCount > 0)
  ) {
    status = 'partial';
  }

  return {
    status,
    coveragePct,
    staleAssetCount: 0,
    fallbackAssetCount,
    missingAssetCount,
    fxSource: params.snapshotMeta.fxSource ?? 'unknown',
    fxRatesUsed: params.snapshotMeta.fxRatesUsed,
    oldestPriceAsOf: '',
    warningMessages,
  };
}

async function readSnapshotOnOrBefore(targetDate: string) {
  const db = getFirebaseAdminDb();
  const portfolioRef = db.collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID);
  const snapshotBefore = await portfolioRef
    .collection('portfolioSnapshots')
    .where('date', '<=', targetDate)
    .orderBy('date', 'desc')
    .limit(1)
    .get();

  if (!snapshotBefore.empty) {
    return normalizeSnapshotDocument(
      snapshotBefore.docs[0].data() as Record<string, unknown>,
      snapshotBefore.docs[0].id,
    );
  }

  return null;
}

async function readRecentSnapshotHistory(limitCount = 120) {
  const db = getFirebaseAdminDb();
  const snapshot = await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('portfolioSnapshots')
    .orderBy('date', 'desc')
    .limit(limitCount)
    .get();

  return snapshot.docs.map((document) =>
    normalizeSnapshotDocument(document.data() as Record<string, unknown>, document.id),
  );
}

function getMonthKey(value: string) {
  return value.slice(0, 7);
}

async function readPreviousQuarterSnapshot() {
  const previousQuarterEndDate = getPreviousQuarterEndDate();
  return readSnapshotOnOrBefore(previousQuarterEndDate);
}

async function readLatestSnapshotMeta(date = getHongKongDate()) {
  return readSnapshotOnOrBefore(date);
}

export function getPreviousMonthStartDate(date = new Date()) {
  const { year, month } = getHongKongDateParts(date);
  const previousMonth = month === 1 ? 12 : month - 1;
  const previousYear = month === 1 ? year - 1 : year;
  return `${previousYear}-${String(previousMonth).padStart(2, '0')}-01`;
}

export function getCurrentMonthStartDate(date = new Date()) {
  const { year, month } = getHongKongDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

function getDateDistanceInDays(leftDate: string, rightDate: string) {
  const left = new Date(`${leftDate}T00:00:00Z`);
  const right = new Date(`${rightDate}T00:00:00Z`);
  return Math.abs(left.getTime() - right.getTime()) / (24 * 60 * 60 * 1000);
}

export function selectNearestSnapshotToDate(
  snapshots: SnapshotDocument[],
  targetDate: string,
  toleranceDays = MONTHLY_BASELINE_SNAPSHOT_TOLERANCE_DAYS,
) {
  const exactMonth = getMonthKey(targetDate);
  const candidates = snapshots
    .filter((snapshot) => snapshot.date && getDateDistanceInDays(snapshot.date, targetDate) <= toleranceDays)
    .sort((left, right) => {
      const distanceDelta =
        getDateDistanceInDays(left.date, targetDate) -
        getDateDistanceInDays(right.date, targetDate);

      if (distanceDelta !== 0) {
        return distanceDelta;
      }

      const leftSameMonth = getMonthKey(left.date) === exactMonth ? 1 : 0;
      const rightSameMonth = getMonthKey(right.date) === exactMonth ? 1 : 0;

      if (leftSameMonth !== rightSameMonth) {
        return rightSameMonth - leftSameMonth;
      }

      return left.date.localeCompare(right.date);
    });

  return candidates[0] ?? null;
}

async function readPreviousMonthSnapshot(date = new Date()) {
  const targetDate = getPreviousMonthStartDate(date);
  const history = await readRecentSnapshotHistory(120);
  return selectNearestSnapshotToDate(history, targetDate);
}

async function readCurrentMonthStartSnapshot(date = new Date()) {
  const targetDate = getCurrentMonthStartDate(date);
  const history = await readRecentSnapshotHistory(120);
  return selectNearestSnapshotToDate(history, targetDate, MONTHLY_BASELINE_SNAPSHOT_TOLERANCE_DAYS);
}

function getOldestPriceDate(assets: AdminAsset[]) {
  return assets
    .map((asset) => asset.lastPriceUpdatedAt ?? asset.priceAsOf ?? '')
    .filter(Boolean)
    .sort()[0];
}

function getStaleAssetCount(assets: AdminAsset[], now = new Date()) {
  return assets.filter((asset) => {
    const timestamp = asset.lastPriceUpdatedAt ?? asset.priceAsOf;
    if (!timestamp) {
      return true;
    }

    const updatedAt = new Date(timestamp);

    if (Number.isNaN(updatedAt.getTime())) {
      return true;
    }

    return now.getTime() - updatedAt.getTime() > 24 * 60 * 60 * 1000;
  }).length;
}

export function buildReportDataQualitySummary(params: {
  assets: AdminAsset[];
  snapshotMeta?: SnapshotDocument | null;
  now?: Date;
}): ReportDataQualitySummary {
  const now = params.now ?? new Date();
  const snapshotMeta = params.snapshotMeta ?? null;
  const staleAssetCount = getStaleAssetCount(params.assets, now);
  const coveragePct = snapshotMeta?.coveragePct;
  const fallbackAssetCount = snapshotMeta?.fallbackAssetCount;
  const missingAssetCount = snapshotMeta?.missingAssetCount;
  const warningMessages: string[] = [];

  if (snapshotMeta?.snapshotQuality === 'fallback') {
    warningMessages.push('快照使用 fallback 價格或降級資料。');
  }
  if (typeof coveragePct === 'number' && coveragePct < 100) {
    warningMessages.push(`價格覆蓋率只有 ${coveragePct}%。`);
  }
  if (typeof fallbackAssetCount === 'number' && fallbackAssetCount > 0) {
    warningMessages.push(`有 ${fallbackAssetCount} 項資產沿用 fallback 價格。`);
  }
  if (typeof missingAssetCount === 'number' && missingAssetCount > 0) {
    warningMessages.push(`有 ${missingAssetCount} 項資產缺少價格或快照資料。`);
  }
  if (staleAssetCount > 0) {
    warningMessages.push(`有 ${staleAssetCount} 項資產價格超過 24 小時未更新。`);
  }
  if (!snapshotMeta) {
    warningMessages.push('未能讀到最新 snapshot metadata，部分資料品質指標可能不足。');
  }

  let status: ReportDataQualitySummary['status'] = 'ok';
  if (
    warningMessages.length > 0 &&
    ((typeof missingAssetCount === 'number' && missingAssetCount > 0) ||
      (typeof coveragePct === 'number' && coveragePct < 80) ||
      !snapshotMeta)
  ) {
    status = 'warning';
  } else if (warningMessages.length > 0) {
    status = 'partial';
  }

  return {
    status,
    coveragePct,
    staleAssetCount,
    fallbackAssetCount,
    missingAssetCount,
    fxSource: snapshotMeta?.fxSource ?? 'unknown',
    fxRatesUsed: snapshotMeta?.fxRatesUsed,
    oldestPriceAsOf: getOldestPriceDate(params.assets),
    warningMessages,
  };
}

function formatReportDataQualitySummaryForPrompt(
  summary: ReportDataQualitySummary,
  title: '【資料品質檢查】' | '【資料品質與限制】',
) {
  const lines = [
    `${title}`,
    `- 狀態：${summary.status}`,
    `- 價格覆蓋率：${typeof summary.coveragePct === 'number' ? `${summary.coveragePct}%` : '未提供'}`,
    `- 匯率來源：${summary.fxSource ?? 'unknown'}`,
    `- 過期價格資產數：${summary.staleAssetCount}`,
  ];

  if (summary.oldestPriceAsOf) {
    lines.push(`- 最舊價格日期：${summary.oldestPriceAsOf}`);
  }

  if (typeof summary.fallbackAssetCount === 'number') {
    lines.push(`- fallback 價格資產數：${summary.fallbackAssetCount}`);
  }
  if (typeof summary.missingAssetCount === 'number') {
    lines.push(`- 缺失資產數：${summary.missingAssetCount}`);
  }

  if (summary.warningMessages.length > 0) {
    lines.push(...summary.warningMessages.map((message) => `- 限制：${message}`));
  } else {
    lines.push('- 資料完整，可作一般解讀。');
  }

  return lines.join('\n');
}

function getAccountSourceLabel(accountSource: string) {
  if (accountSource === 'Futu') return 'Futu';
  if (accountSource === 'IB') return 'IB';
  if (accountSource === 'Crypto') return 'Crypto';
  if (accountSource === 'Other') return '其他';
  return accountSource || '未記錄';
}

function getReportHoldingGroupKey(
  holding: SnapshotComparisonSource['holdings'][number],
) {
  return [
    holding.ticker.trim().toUpperCase(),
    holding.name.trim().toLowerCase(),
    String(holding.assetType || '').trim().toLowerCase(),
    holding.currency.trim().toUpperCase(),
  ].join('|');
}

function buildGroupedCurrentHoldings(
  holdings: SnapshotComparisonSource['holdings'],
): ReportFactsPayload['currentHoldings'] {
  const groups = new Map<string, NonNullable<ReportFactsPayload['currentHoldings']>[number]>();

  for (const holding of holdings) {
    const groupKey = getReportHoldingGroupKey(holding);
    const marketValueLocal = holding.quantity * holding.currentPrice;
    const accountSource = holding.accountSource?.trim() || 'unknown';
    const existing = groups.get(groupKey);

    if (!existing) {
      groups.set(groupKey, {
        ticker: holding.ticker,
        name: holding.name,
        assetType: holding.assetType as AssetType,
        currency: holding.currency,
        quantity: holding.quantity,
        currentPrice: holding.currentPrice,
        marketValueHKD: holding.marketValueHKD,
        marketValueLocal,
        accountSources: [
          {
            accountSource,
            label: getAccountSourceLabel(accountSource),
            quantity: holding.quantity,
            marketValueHKD: holding.marketValueHKD,
            marketValueLocal,
          },
        ],
      });
      continue;
    }

    existing.quantity += holding.quantity;
    existing.marketValueHKD += holding.marketValueHKD;
    existing.marketValueLocal = (existing.marketValueLocal ?? 0) + marketValueLocal;
    existing.currentPrice =
      existing.quantity === 0 ? holding.currentPrice : (existing.marketValueLocal ?? 0) / existing.quantity;

    const accountSources = existing.accountSources ?? [];
    const accountEntry = accountSources.find((entry) => entry.accountSource === accountSource);

    if (accountEntry) {
      accountEntry.quantity += holding.quantity;
      accountEntry.marketValueHKD += holding.marketValueHKD;
      accountEntry.marketValueLocal = (accountEntry.marketValueLocal ?? 0) + marketValueLocal;
    } else {
      accountSources.push({
        accountSource,
        label: getAccountSourceLabel(accountSource),
        quantity: holding.quantity,
        marketValueHKD: holding.marketValueHKD,
        marketValueLocal,
      });
    }

    existing.accountSources = accountSources.sort((left, right) =>
      right.marketValueHKD - left.marketValueHKD,
    );
  }

  return [...groups.values()].sort((left, right) => right.marketValueHKD - left.marketValueHKD);
}

export function buildReportFactsPayload(params: {
  reportType: 'monthly' | 'quarterly';
  generatedAt: string;
  periodStartDate: string;
  periodEndDate: string;
  baselineSnapshot?: SnapshotDocument | null;
  currentSnapshot: SnapshotComparisonSource;
  totalCostHKD: number;
  allocationSummary: ReportAllocationSummary;
  allocationsByCurrency: PortfolioAnalysisRequest['allocationsByCurrency'];
  model: string;
  provider: 'google' | 'anthropic';
  snapshotHash: string;
  dataQualitySummary: ReportDataQualitySummary;
  topHoldingsByHKD: PortfolioAnalysisRequest['holdings'];
  comparison?: ReturnType<typeof compareSnapshots> | null;
  fxSource?: SnapshotDocument['fxSource'];
  fxRatesUsed?: SnapshotFxRatesUsed;
}) {
  const comparison = params.comparison ?? null;

  return {
    generatedAt: params.generatedAt,
    reportType: params.reportType,
    periodStartDate: params.periodStartDate,
    periodEndDate: params.periodEndDate,
    baselineSnapshotId: params.baselineSnapshot?.id,
    baselineSnapshotDate: params.baselineSnapshot?.date,
    currentSnapshotDate: params.currentSnapshot.date,
    totalValueHKD: params.currentSnapshot.totalValueHKD,
    totalCostHKD: params.totalCostHKD,
    netExternalFlowHKD: comparison?.totalValue.netExternalFlowHKD,
    netExternalFlowCoveragePct: comparison?.totalValue.netExternalFlowCoveragePct,
    investmentGainHKD: comparison?.totalValue.investmentGainHKD,
    investmentGainPercent: comparison?.totalValue.investmentGainPercent,
    cashFlowWarningMessage: comparison?.totalValue.cashFlowWarningMessage,
    fxRatesUsed: params.fxRatesUsed,
    fxSource: params.fxSource ?? 'unknown',
    dataQualitySummary: params.dataQualitySummary,
    topHoldingsByHKD: params.topHoldingsByHKD.slice(0, 10).map((holding) => ({
      ticker: holding.ticker,
      name: holding.name,
      currency: holding.currency,
      marketValueHKD: holding.marketValueHKD,
      marketValueLocal: holding.marketValue,
    })),
    currentHoldings: buildGroupedCurrentHoldings(params.currentSnapshot.holdings),
    allocationByType: params.allocationSummary.slices,
    allocationByCurrency: params.allocationsByCurrency,
    model: params.model,
    provider: params.provider,
    snapshotHash: params.snapshotHash,
    promptVersion: REPORT_PROMPT_VERSION,
  } satisfies ReportFactsPayload;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function sanitizeForFirestore<T>(value: T): T {
  if (value === undefined) {
    return undefined as T;
  }

  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeForFirestore(item))
      .filter((item) => item !== undefined) as T;
  }

  if (value instanceof Date) {
    return value;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const sanitizedEntries = Object.entries(value).flatMap(([key, nestedValue]) => {
    const sanitizedValue = sanitizeForFirestore(nestedValue);
    return sanitizedValue === undefined ? [] : [[key, sanitizedValue] as const];
  });

  return Object.fromEntries(sanitizedEntries) as T;
}

export function buildAnalysisSessionWritePayload(params: {
  response: PortfolioAnalysisResponse & { assetCount: number; isTimeoutFallback?: boolean };
  title: string;
  allocationSummary?: ReportAllocationSummary;
  reportFactsPayload?: ReportFactsPayload;
  delivery?: 'manual' | 'scheduled';
  periodStartDate?: string;
  periodEndDate?: string;
}) {
  const sanitizedReportFactsPayload = params.reportFactsPayload
    ? sanitizeForFirestore(params.reportFactsPayload)
    : undefined;

  return {
    category: params.response.category,
    title: params.title,
    question: params.response.analysisQuestion,
    result: params.response.answer,
    model: params.response.model,
    provider: params.response.provider,
    snapshotHash: params.response.snapshotHash,
    delivery: params.delivery ?? 'scheduled',
    isTimeoutFallback: params.response.isTimeoutFallback === true,
    ...(params.periodStartDate ? { periodStartDate: params.periodStartDate } : {}),
    ...(params.periodEndDate ? { periodEndDate: params.periodEndDate } : {}),
    ...(params.allocationSummary ? { allocationSummary: params.allocationSummary } : {}),
    ...(sanitizedReportFactsPayload ? { reportFactsPayload: sanitizedReportFactsPayload } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

export function buildQuarterlyReportWritePayload(params: {
  quarter: string;
  generatedAt: string;
  report: string;
  currentSnapshotHash: string;
  previousSnapshotDate?: string;
  searchSummary: string;
  model: string;
  provider: string;
  isTimeoutFallback?: boolean;
  allocationSummary?: ReportAllocationSummary;
  reportFactsPayload?: ReportFactsPayload;
  generationJobId?: string;
}) {
  const sanitizedReportFactsPayload = params.reportFactsPayload
    ? sanitizeForFirestore(params.reportFactsPayload)
    : undefined;

  return {
    quarter: params.quarter,
    generatedAt: params.generatedAt,
    report: params.report,
    currentSnapshotHash: params.currentSnapshotHash,
    previousSnapshotDate: params.previousSnapshotDate ?? '',
    searchSummary: params.searchSummary,
    model: params.model,
    provider: params.provider,
    isTimeoutFallback: params.isTimeoutFallback === true,
    ...(params.allocationSummary ? { allocationSummary: params.allocationSummary } : {}),
    ...(sanitizedReportFactsPayload ? { reportFactsPayload: sanitizedReportFactsPayload } : {}),
    ...(params.generationJobId ? { generationJobId: params.generationJobId } : {}),
    pdfUrl: '',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function buildMonthlyTrendSnapshots(snapshots: SnapshotComparisonSource[]) {
  return selectRecentDistinctMonthlySnapshots(snapshots, 3);
}

function buildComparisonPromptSections(
  comparison: ReturnType<typeof compareSnapshots>,
  opts?: { limitHoldings?: number },
) {
  const limitHoldings = opts?.limitHoldings ?? 12;
  const holdingLines = comparison.holdingChanges
    .filter((change) => change.status !== 'unchanged' || Math.abs(change.contributionToPortfolioChange) > 0.01)
    .slice(0, limitHoldings)
    .map(
      (change) =>
        `- ${change.ticker} ${change.name}｜${change.status}｜` +
        `現值 ${change.currentValue.toFixed(2)} HKD｜前值 ${change.previousValue.toFixed(2)} HKD｜` +
        `倉位變化 ${change.quantityChange.toFixed(2)}｜價格變化 ${change.priceChangePercent.toFixed(1)}%｜` +
        `價格效應 ${change.priceEffectHKD.toFixed(2)} HKD｜買賣效應 ${change.flowEffectHKD.toFixed(2)} HKD｜` +
        `組合變化 ${change.contributionToPortfolioChange.toFixed(2)} HKD`,
    );

  const gainers = comparison.topMovers.gainers
    .map(
      (item) =>
        `- ${item.ticker}：${item.changePercent.toFixed(1)}%｜貢獻 ${item.contributionHKD.toFixed(2)} HKD`,
    )
    .join('\n');

  const losers = comparison.topMovers.losers
    .map(
      (item) =>
        `- ${item.ticker}：${item.changePercent.toFixed(1)}%｜拖累 ${item.contributionHKD.toFixed(2)} HKD`,
    )
    .join('\n');

  return [
    `【期間】${comparison.periodLabel}`,
    `【總資產變化】現值 ${comparison.totalValue.current.toFixed(2)} HKD｜前值 ${comparison.totalValue.previous.toFixed(2)} HKD｜` +
      `變化 ${comparison.totalValue.changeHKD.toFixed(2)} HKD｜${comparison.totalValue.changePercent.toFixed(1)}%`,
    typeof comparison.totalValue.netExternalFlowCoveragePct === 'number' &&
    comparison.totalValue.netExternalFlowCoveragePct < 80
      ? '【扣除資金流後變化】資金流覆蓋不足，暫不計扣除資金流後表現。'
      : typeof comparison.totalValue.netExternalFlowHKD === 'number' &&
          typeof comparison.totalValue.investmentGainHKD === 'number' &&
          typeof comparison.totalValue.investmentGainPercent === 'number'
        ? comparison.totalValue.cashFlowDataComplete
          ? `【扣除資金流後變化】淨入金／出金 ${comparison.totalValue.netExternalFlowHKD.toFixed(2)} HKD｜` +
            `投資表現 ${comparison.totalValue.investmentGainHKD.toFixed(2)} HKD｜${comparison.totalValue.investmentGainPercent.toFixed(1)}%`
          : `【扣除資金流後變化】資金流資料未完全覆蓋｜淨入金／出金 ${comparison.totalValue.netExternalFlowHKD.toFixed(2)} HKD｜` +
            `投資表現 ${comparison.totalValue.investmentGainHKD.toFixed(2)} HKD｜${comparison.totalValue.investmentGainPercent.toFixed(1)}%`
        : '【扣除資金流後變化】未能完整扣除入金／出金，以下只反映總資產變化。',
    `【資產類別變化】`,
    ...comparison.assetTypeChanges.map(
      (entry) =>
        `- ${entry.assetType}：${entry.previousPercent.toFixed(1)}% → ${entry.currentPercent.toFixed(1)}%（${entry.deltaPercent.toFixed(1)}pp）`,
    ),
    `【幣別曝險變化】`,
    ...comparison.currencyChanges.map(
      (entry) =>
        `- ${entry.currency}：${entry.previousPercent.toFixed(1)}% → ${entry.currentPercent.toFixed(1)}%（${entry.deltaPercent.toFixed(1)}pp）`,
    ),
    `【持倉變動】`,
    ...holdingLines,
    `【最大貢獻者】`,
    gainers || '- 無正貢獻持倉',
    `【最大拖累者】`,
    losers || '- 無負貢獻持倉',
    `【期內新增持倉】`,
    comparison.newHoldings
      .map((item) => `- ${item.ticker}：${item.valueHKD.toFixed(2)} HKD`)
      .join('\n') || '- 無新增持倉',
  ].join('\n');
}

function formatReportAllocationSummaryForPrompt(summary: ReportAllocationSummary) {
  const sliceLines = summary.slices.map(
    (slice) =>
      `- ${slice.label}：${slice.percentage.toFixed(1)}%，${slice.totalValueHKD.toFixed(2)} HKD`,
  );
  const deltaLines = summary.deltas?.length
    ? summary.deltas.map((delta) => {
        const slice = summary.slices.find((item) => item.key === delta.key);
        const label = slice?.label ?? delta.key;
        return `- ${label}：${delta.deltaPercentagePoints >= 0 ? '+' : ''}${delta.deltaPercentagePoints.toFixed(1)}pp`;
      })
    : ['- 未有可比較的上期快照'];

  return [
    `【系統資產分佈總覽】截至 ${summary.asOfDate}`,
    `配置風格：${summary.styleTag}`,
    `提示標籤：${summary.warningTags.join('、') || '無'}`,
    `系統判讀：${summary.summarySentence ?? '未有判讀'}`,
    '目前分佈：',
    ...sliceLines,
    `${summary.comparisonLabel ?? '上期'}變化：`,
    ...deltaLines,
    '注意：以上分佈已由系統在圖像卡顯示，正文只可做判讀，不要重覆列出每個百分比。',
  ].join('\n');
}

/**
 * 排版格式規則 — 前端 ReportBody 會將列點、分類標籤、箭咀流程、
 * 括號備註解析成結構化排版；呢度嘅格式約定必須同 reportRichText.ts 一致。
 */
export const REPORT_TEXT_FORMAT_RULES = [
  '排版格式規則（必須遵守，系統會按此做結構化排版）：',
  '涉及多個重點的段落，每個重點獨立一行並以「- 」開頭；不要用分號把多個重點串成一句長句。',
  '每句盡量不超過 40 字；先講結論，再講原因。',
  '金額寫法統一為「數字 + 幣別」（例如 -7.5 萬 HKD、USD 234,008）；升跌一律帶正負號（+28.3% / -10.7%）。',
  '列點內如有分類或主題，用「主題：內容」格式開頭（例如「Risk-off 情境：…」），主題保持精簡。',
  '限制提示或備註用全形括號（）包住整段，獨立成行放在該段最後。',
].join('\n');

export function buildMonthlyAnalysisQuestion(params: {
  comparison: ReturnType<typeof compareSnapshots> | null;
  allocationSummary: ReportAllocationSummary;
  dataQualitySummary: ReportDataQualitySummary;
  searchSummary: string;
}) {
  const comparisonText = params.comparison
    ? buildComparisonPromptSections(params.comparison, { limitHoldings: 12 })
    : '缺少基準 snapshot（上個月 1 號或合理容忍範圍內未找到）；請明確指出缺少基準 snapshot，並只根據目前持倉與系統分佈總覽做監察及下月行動建議，不要假設月度變化。';
  const macroSummaryText = [
    '【過去一個月宏觀與市場背景摘要】',
    params.searchSummary.trim() || '未有可用的外部市場背景摘要；如引用宏觀判讀，請明確指出資料限制。',
    '你必須引用此摘要，並將其與目前資產配置、月度變化、幣別曝險逐項對照；不可只做一般配置診斷。',
  ].join('\n');

  return [
    '請撰寫一份「每月資產分析」，定位係監察 / 告警 / 下月行動。',
    '你會同時收到：外部市場背景摘要、系統資產分佈總覽、月度對比、cash-flow adjusted return 與資料品質檢查。請把宏觀背景同我實際資產分佈、資產變化互相對照，而唔係分開各講各。',
    '資產分佈總覽已由系統用真實資料計算並顯示在正文前；不要輸出圖表資料、表格，亦不要逐項重覆百分比分布或列出所有持倉。',
    '必須按以下順序輸出，每段用【】做標題：',
    '【本月一句總結】（1 句；必須同時提及本月資產變化方向、主要宏觀 / 市場背景，以及組合最大風險或最重要機會）',
    '【本月資產變化摘要】（以 4-6 個「- 」開頭的短點輸出，每點一行：a. 總資產變化＋淨入金／出金＋資金流覆蓋率；b. 最大拖累者及金額；c. 最大貢獻者及金額；d. 回報是否集中於少數高 beta / 加密 / 科技資產；e. 倉位調整或資料雜訊提醒（如有））',
    '【組合健康檢查】（開頭可用一句交代資料品質，之後以「- 」列點：Risk-on 情境、Risk-off 情境、防守能力、幣別曝險各一點；如資料品質有限要主動收窄結論）',
    '【三個重點觀察】（剛好 3 點；每點都要用「宏觀背景 → 對我資產的影響 → 投資含義」格式，並引用持倉、金額、分佈或變化）',
    '【下月行動建議】（2-4 點，必須分成「必須跟進 / 可以考慮 / 暫時不建議」類型，全部都要寫明觸發條件；不要寫成直接買賣指令或確定性價格預測）',
    '',
    '規則：',
    '所有結論必須引用 input 內的資料；不要虛構新聞、估值或宏觀資料。',
    '如果 staleAssetCount > 0，要明確指出哪些結論受價格時效限制影響。',
    '如果 dataQualitySummary.status 係 partial 或 warning，組合健康檢查與下月行動建議要偏保守，避免下過強判斷。',
    '如果 dataQualitySummary.status 係 partial 或 warning，【下月行動建議】必須把資料修復列入「必須跟進」，不可只放在備註。',
    '如果資金流覆蓋率唔係 100%，要保留限制提示，避免把所有升跌都當成投資回報。',
    '如果 comparison 顯示某持倉 previous value 為 0，或大量持倉被標示為 new，不可直接說該持倉貢獻了全部升幅；除非有可比前值，否則必須寫明變化可能混合新建倉、資料補錄、snapshot matching 或 baseline holdings 缺失。',
    '如果某資產 costValue 或 averageCost 為 0，不可把差額判斷為全為未實現利潤；必須寫成「成本資料為 0 或缺失，無法準確判斷實際盈虧」，並把補回成本資料列為「必須跟進」。',
    '幣別曝險分析必須分清報價貨幣曝險、經濟風險曝險；加密貨幣以 USD 報價，不等於完全美元資產。',
    '下月行動建議的觸發條件必須盡量量化，例如：單一資產 > 20%、加密合計 > 30%、現金 < 3%、SGOV + 現金 < 10%、BTC 7 日跌幅 > 15%、高 beta 股票合計超過股票部位 60%。',
    '不要重覆 summary card 已顯示的百分比分布，只需輸出高價值觀察。',
    '每段短而準，繁體中文輸出，整份月報保持清晰可讀，不要寫成長篇文章。',
    '',
    REPORT_TEXT_FORMAT_RULES,
    '',
    macroSummaryText,
    '',
    formatReportAllocationSummaryForPrompt(params.allocationSummary),
    '',
    formatReportDataQualitySummaryForPrompt(params.dataQualitySummary, '【資料品質檢查】'),
    '',
    '對比數據：',
    comparisonText,
  ].join('\n');
}

function buildQuarterlyAnalysisQuestion(
  params: {
    currentComparison: ReturnType<typeof compareSnapshots> | null;
    trendComparisons: ReturnType<typeof compareSnapshots>[];
    allocationSummary: ReportAllocationSummary;
    dataQualitySummary: ReportDataQualitySummary;
    searchSummary: string;
    trendMissingLabels?: string[];
  },
) {
  const { currentComparison, trendComparisons, allocationSummary, dataQualitySummary } = params;
  const currentComparisonText = currentComparison
    ? buildComparisonPromptSections(currentComparison, { limitHoldings: 12 })
    : '未有可比較的上上季末快照；請只根據季末快照、系統分佈總覽與可用趨勢資料歸檔，不要假設季度變化。';
  const trendSections = trendComparisons
    .map(
      (comparison, index) =>
        [`【趨勢 ${index + 1}】`, buildComparisonPromptSections(comparison, { limitHoldings: 8 })].join('\n'),
    )
    .join('\n\n');
  const macroSummaryText = [
    '【本季宏觀與市場背景摘要】',
    params.searchSummary.trim() || '未有可用的外部市場背景摘要；如引用宏觀判讀，請明確指出資料限制。',
    '你必須引用此摘要，並將其與季度資產變化、配置分佈、幣別曝險互相對照；不可只做一般配置診斷。',
  ].join('\n');
  const trendMissingText = params.trendMissingLabels?.length
    ? `季內月度趨勢限制：${params.trendMissingLabels.join('、')} 快照缺失，趨勢段不完整。`
    : '季內月度趨勢快照完整。';

  return [
    '請撰寫一份「季度資產報告」，定位係總結 / 歸因 / 正式歸檔。',
    '資產分佈總覽已由系統用真實資料計算並顯示在正文前；不要輸出圖表資料、表格，亦不要逐項重覆百分比分布。',
    '必須按以下順序輸出，每段用【】做標題：',
    '【管理層摘要】',
    '【季度總覽】',
    '【資產配置分佈】',
    '【幣別曝險】',
    '【重點持倉分析】',
    '【季度對比摘要】（以「- 」列點交代：總資產變化、淨入金／出金、扣除資金流後變化；如資料不足要明確講限制）',
    '【主要風險與集中度】（以「- 」列點，每點一個風險，用「主題：內容」格式開頭）',
    '【下季觀察重點】（以「- 」列點，每點一行並帶量化觸發條件）',
    '',
    macroSummaryText,
    '',
    '規則：',
    '所有結論必須引用 input 內的資料；不要虛構新聞、估值或宏觀資料。',
    '最大貢獻者／拖累者按價格效應排序；買賣效應代表加減倉行為，不可與投資回報混為一談。',
    '如果某資產 costValue 或 averageCost 為 0，不可判斷為全為未實現利潤；必須寫明成本資料為 0 或缺失，無法準確判斷實際盈虧，並把補回成本資料列為下季觀察重點。',
    '如果 previousValue 為 0 或大量 new 持倉，不可直接解讀為季度價格貢獻；必須說明可能混合新建倉、資料補錄、snapshot matching 或 baseline holdings 缺失。',
    '幣別曝險必須分清報價貨幣曝險與經濟風險曝險；加密貨幣以 USD 報價，不等於完全美元資產。',
    '如果 dataQualitySummary.status 是 partial / warning，結論要保守化，並把資料修復列入下季觀察重點。',
    '如果資金流覆蓋率唔係 100%，要保留限制提示，避免把所有升跌都當成投資回報。',
    '【下季觀察重點】每點須帶量化觸發條件，例如單一資產 > 20%、加密合計 > 30%、現金 < 3%、SGOV + 現金 < 10%、BTC 7 日跌幅 > 15%、高 beta 股票合計超過股票部位 60%。',
    '不要重覆 summary card 已顯示的百分比分布，只需做判讀、歸因和歸檔摘要。',
    '短而準，繁體中文輸出；資料不足就直說。',
    '【管理層摘要】限 3 句以內，突出本季最重要的變化、歸因與風險。',
    '',
    REPORT_TEXT_FORMAT_RULES,
    '',
    formatReportAllocationSummaryForPrompt(allocationSummary),
    '',
    formatReportDataQualitySummaryForPrompt(dataQualitySummary, '【資料品質與限制】'),
    '',
    '今季 vs 上季對比數據：',
    currentComparisonText,
    '',
    '季內月度趨勢數據：',
    trendMissingText,
    trendSections || '未有足夠三個月趨勢資料。',
  ].join('\n');
}

async function saveScheduledAnalysis(
  response: PortfolioAnalysisResponse & { assetCount: number; isTimeoutFallback?: boolean },
  title: string,
  allocationSummary?: ReportAllocationSummary,
  reportFactsPayload?: ReportFactsPayload,
  sessionDocId?: string,
  delivery: 'manual' | 'scheduled' = 'scheduled',
  overwriteSession = false,
  periodStartDate?: string,
  periodEndDate?: string,
  generationJobId?: string,
) {
  const db = getFirebaseAdminDb();
  const portfolioRef = db.collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID);
  const sanitizedReportFactsPayload = reportFactsPayload
    ? sanitizeForFirestore(reportFactsPayload)
    : undefined;

  await portfolioRef.collection('analysisCache').doc(response.cacheKey).set(
    {
      cacheKey: response.cacheKey,
      snapshotHash: response.snapshotHash,
      category: response.category,
      provider: response.provider,
      model: response.model,
      analysisQuestion: response.analysisQuestion,
      analysisBackground: response.analysisBackground,
      delivery,
      generatedAt: response.generatedAt,
      assetCount: response.assetCount,
      answer: response.answer,
      isTimeoutFallback: response.isTimeoutFallback === true,
      ...(allocationSummary ? { allocationSummary } : {}),
      ...(sanitizedReportFactsPayload ? { reportFactsPayload: sanitizedReportFactsPayload } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  const sessionPayload = buildAnalysisSessionWritePayload({
    response,
    title,
    allocationSummary,
    reportFactsPayload: sanitizedReportFactsPayload,
    delivery,
    periodStartDate,
    periodEndDate,
  });

  if (generationJobId) Object.assign(sessionPayload, { generationJobId });

  if (sessionDocId) {
    const sessionRef = portfolioRef.collection('analysisSessions').doc(sessionDocId);

    if (overwriteSession) {
      await sessionRef.set(sessionPayload);
    } else {
      await sessionRef.create(sessionPayload);
    }
    return;
  }

  await portfolioRef.collection('analysisSessions').add(sessionPayload);
}

async function saveQuarterlyReport(params: {
  quarter: string;
  generatedAt: string;
  report: string;
  currentSnapshotHash: string;
  previousSnapshotDate?: string;
  searchSummary: string;
  model: string;
  provider: string;
  isTimeoutFallback?: boolean;
  allocationSummary?: ReportAllocationSummary;
  reportFactsPayload?: ReportFactsPayload;
  generationJobId?: string;
}) {
  const db = getFirebaseAdminDb();

  await db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('quarterlyReports')
    .doc(getQuarterlyReportDocId(params.quarter))
    .set(buildQuarterlyReportWritePayload(params));
}

async function runScheduledCategoryAnalysis(params: {
  category: ScheduledCategory;
  title: string;
  question: string;
  conversationContext: string;
  maxTokens: number;
  assets?: AdminAsset[];
  snapshotHashOverride?: string;
  delivery?: 'manual' | 'scheduled';
  deadline?: number;
  /** 比較段落提及的資產，包括期內已清倉者；用作清除自訂名稱。 */
  relatedInstruments?: ModelInstrument[];
  /** 同一期間是否已有完整報告；有的話，模型失敗時不可用簡化版覆蓋。 */
  hasCompleteReport?: () => Promise<boolean>;
}) {
  const assets = params.assets ?? await readAdminPortfolioAssets();

  if (assets.length === 0) {
    throw new ScheduledAnalysisError(
      params.delivery === 'manual'
        ? '目前沒有可分析的資產，已跳過分析。'
        : '目前沒有可分析的資產，已跳過自動分析。',
      400,
    );
  }

  const promptSettings = await readAnalysisPromptSettings();
  const request = buildAnalysisRequestFromAssets({
    assets,
    category: params.category,
    analysisQuestion: params.question,
    analysisBackground: promptSettings[params.category],
    analysisModel: getScheduledAnalysisModel(),
    conversationContext: params.conversationContext,
    snapshotHashOverride: params.snapshotHashOverride,
  });
  let response: PortfolioAnalysisResponse;
  try {
    response = await runPortfolioAnalysisRequest(request, {
      delivery: params.delivery ?? 'scheduled',
      maxTokens: params.maxTokens,
      relatedInstruments: params.relatedInstruments,
      modelTimeoutMs: Math.max(1, Math.min(SCHEDULED_MODEL_TIMEOUT_MS, (params.deadline ?? Infinity) - Date.now() - 10_000)),
    });
  } catch (error) {
    // 只有模型服務本身失敗才改用簡化版；計算、資料庫及權限錯誤照常拋出。
    const reason = modelFailureOf(error);
    if (!reason) {
      throw error;
    }
    if (await params.hasCompleteReport?.()) {
      throw new ScheduledAnalysisError(`${MODEL_FAILURE_TEXT[reason]}。原有完整報告保留不變，請稍後重新生成。`, 503);
    }

    response = buildScheduledAnalysisTimeoutFallback(request, {
      title: params.title,
      model: request.analysisModel,
      category: params.category,
      delivery: params.delivery ?? 'scheduled',
      error,
    });
  }

  const payload = {
    ...response,
    assetCount: request.assetCount,
  };

  return {
    response: payload,
    request,
  };
}

export async function runMonthlyAssetAnalysis(
  options: { overwriteExisting?: boolean; delivery?: 'manual' | 'scheduled'; generationJobId?: string } = {},
) {
  const deadline = Date.now() + 270_000;
  const liveAssets = await readAdminPortfolioAssets();
  const currentSnapshot = await readCurrentMonthStartSnapshot();
  if (!currentSnapshot) {
    throw new ScheduledAnalysisError('未找到本月月初快照，無法生成每月資產分析。', 400);
  }
  const assets = buildAssetsFromSnapshot(currentSnapshot, liveAssets);
  const currentSnapshotHash = createSnapshotHashFromSnapshot(currentSnapshot);
  const recentSnapshotHistory = await readRecentSnapshotHistory(120);
  const previousMonthSnapshot = await readPreviousMonthSnapshot();
  const coveredMonthKey = getCoveredMonthKey();
  const title = `${getCoveredMonthLabel()}每月資產分析`;
  const monthlySessionTarget = await resolveMonthlyAnalysisSessionTarget({
    coveredMonthKey,
    periodStartDate: previousMonthSnapshot?.date ?? getPreviousMonthStartDate(),
    periodEndDate: currentSnapshot.date,
  });
  const existingMonthlyAnalysis = await hasExistingMonthlyAnalysis({
    title,
    sessionDocId: monthlySessionTarget.docId,
    periodStartDate: previousMonthSnapshot?.date ?? getPreviousMonthStartDate(),
    periodEndDate: currentSnapshot.date,
  });

  if (!options.overwriteExisting && existingMonthlyAnalysis) {
    return {
      ok: true,
      skipped: true,
      sessionDocId: monthlySessionTarget.docId,
      isTimeoutFallback: false,
      category: 'asset_analysis' as const,
      title,
      route: MONTHLY_ROUTE,
      message: '覆蓋月份嘅每月資產分析已經生成，毋須重複建立。',
    };
  }

  const dataQualitySummary = buildSnapshotDataQualitySummary({
    snapshotMeta: currentSnapshot,
  });
  const allocationSummary = buildReportAllocationSummaryFromHoldings({
    holdings: currentSnapshot.holdings,
    asOfDate: currentSnapshot.date,
    basis: 'monthly',
    comparisonHoldings: previousMonthSnapshot?.holdings,
    comparisonLabel: previousMonthSnapshot ? `較 ${previousMonthSnapshot.date} 基準` : undefined,
  });
  const searchSummary = await generateGroundedSearchSummary({
    assets,
    mode: 'monthly',
    deadline,
  });
  const comparison = previousMonthSnapshot
    ? compareSnapshots(currentSnapshot, previousMonthSnapshot, {
        periodSnapshots: recentSnapshotHistory,
      })
    : null;
  const question = buildMonthlyAnalysisQuestion({
    comparison,
    allocationSummary,
    dataQualitySummary,
    searchSummary: searchSummary.summary,
  });
  const { response, request } = await runScheduledCategoryAnalysis({
    category: 'asset_analysis',
    title,
    question,
    conversationContext: '',
    maxTokens: 8000,
    deadline,
    assets,
    snapshotHashOverride: currentSnapshotHash,
    delivery: options.delivery ?? 'scheduled',
    relatedInstruments: comparisonInstruments([comparison]),
    hasCompleteReport: () => hasCompleteReport('analysisSessions', monthlySessionTarget.docId),
  });
  const reportFactsPayload = buildReportFactsPayload({
    reportType: 'monthly',
    generatedAt: response.generatedAt,
    periodStartDate: previousMonthSnapshot?.date ?? getPreviousMonthStartDate(),
    periodEndDate: currentSnapshot.date,
    baselineSnapshot: previousMonthSnapshot,
    currentSnapshot,
    totalCostHKD: request.totalCostHKD,
    allocationSummary,
    allocationsByCurrency: request.allocationsByCurrency,
    model: response.model,
    provider: response.provider,
    snapshotHash: currentSnapshotHash,
    dataQualitySummary,
    topHoldingsByHKD: [...request.holdings].sort((left, right) => right.marketValueHKD - left.marketValueHKD),
    comparison,
    fxSource: currentSnapshot.fxSource,
    fxRatesUsed: currentSnapshot.fxRatesUsed,
  });
  try {
    await saveScheduledAnalysis(
      response,
      title,
      allocationSummary,
      reportFactsPayload,
      monthlySessionTarget.docId,
      options.delivery ?? 'scheduled',
      options.overwriteExisting === true,
      previousMonthSnapshot?.date ?? getPreviousMonthStartDate(),
      currentSnapshot.date,
      options.generationJobId,
    );
  } catch (error) {
    if (!options.overwriteExisting && isFirestoreAlreadyExistsError(error)) {
      return {
        ok: true,
        skipped: true,
        sessionDocId: monthlySessionTarget.docId,
        isTimeoutFallback: false,
        category: 'asset_analysis' as const,
        title,
        route: MONTHLY_ROUTE,
        message: '覆蓋月份嘅每月資產分析已經生成，毋須重複建立。',
      };
    }

    throw error;
  }

  return {
    ok: true,
    category: 'asset_analysis' as const,
    title,
    model: response.model,
    provider: response.provider,
    searchModel: searchSummary.model,
    searchProvider: searchSummary.provider,
    generatedAt: response.generatedAt,
    snapshotHash: response.snapshotHash,
    cacheKey: response.cacheKey,
    replacedExisting: existingMonthlyAnalysis && options.overwriteExisting === true,
    legacyCollision: monthlySessionTarget.collisionWithLegacy,
    sessionDocId: monthlySessionTarget.docId,
    isTimeoutFallback: response.isTimeoutFallback === true,
    message: monthlySessionTarget.collisionWithLegacy
      ? '已生成每月資產分析；偵測到舊制同名文件，今次已寫入 v2 文件，舊制文件需人手處理。'
      : undefined,
  };
}

export async function runManualMonthlyAssetAnalysis(generationJobId?: string) {
  const result = await runMonthlyAssetAnalysis({ overwriteExisting: true, delivery: 'manual', generationJobId });
  return {
    ...result,
    route: MONTHLY_ROUTE,
    message: typeof result.message === 'string'
      ? result.message
      : result.isTimeoutFallback
      ? '分析模型未能完成回應，已儲存簡化月報（原因見報告內文）；可稍後重新生成完整報告。'
      : result.replacedExisting
      ? '已重新生成並覆蓋本月每月資產分析。'
      : '已完成每月資產分析。',
  };
}

export async function runQuarterlyAssetReport(generationJobId?: string) {
  const deadline = Date.now() + 270_000;
  const liveAssets = await readAdminPortfolioAssets();
  const quarterEndDate = getPreviousQuarterEndDate();
  const quarterStartBaselineDate = getQuarterEndDateBefore(quarterEndDate);
  const currentSnapshot = await readSnapshotOnOrBefore(quarterEndDate);
  if (!currentSnapshot) {
    throw new ScheduledAnalysisError(`未找到 ${quarterEndDate} 或之前的季末快照，無法生成季度報告。`, 400);
  }
  const previousQuarterSnapshot = await readSnapshotOnOrBefore(quarterStartBaselineDate);
  const assets = buildAssetsFromSnapshot(currentSnapshot, liveAssets);
  const currentSnapshotHash = createSnapshotHashFromSnapshot(currentSnapshot);
  const recentSnapshotHistory = await readRecentSnapshotHistory(120);
  const dataQualitySummary = buildSnapshotDataQualitySummary({
    snapshotMeta: currentSnapshot,
  });
  const allocationSummary = buildReportAllocationSummaryFromHoldings({
    holdings: currentSnapshot.holdings,
    asOfDate: currentSnapshot.date,
    basis: 'quarterly',
    comparisonHoldings: previousQuarterSnapshot?.holdings,
    comparisonLabel: previousQuarterSnapshot ? `較 ${previousQuarterSnapshot.date} 基準` : undefined,
  });
  const quarterTrend = selectQuarterMonthEndSnapshots(
    [currentSnapshot, ...recentSnapshotHistory],
    quarterEndDate,
    previousQuarterSnapshot?.date ?? quarterStartBaselineDate,
  );
  const trendComparisons = quarterTrend.points
    .slice(1)
    .flatMap((point, index) => {
      const previousPoint = quarterTrend.points[index];
      if (!point.snapshot || !previousPoint?.snapshot) {
        return [];
      }

      return [
        compareSnapshots(point.snapshot, previousPoint.snapshot, {
          periodSnapshots: recentSnapshotHistory,
        }),
      ];
    });
  const searchSummary = await generateGroundedSearchSummary({
    assets,
    mode: 'quarterly',
    deadline,
  });
  const quarter = getPreviousCompletedQuarterLabel();
  const title = `${quarter}資產報告`;
  const currentComparison = previousQuarterSnapshot
    ? compareSnapshots(currentSnapshot, previousQuarterSnapshot, {
        periodSnapshots: recentSnapshotHistory,
      })
    : null;
  const currentComparisonText = currentComparison
    ? buildComparisonPromptSections(currentComparison, { limitHoldings: 12 })
    : '未有可比較的上季季末快照。';
  const question = buildQuarterlyAnalysisQuestion({
    currentComparison,
    trendComparisons,
    allocationSummary,
    dataQualitySummary,
    searchSummary: searchSummary.summary,
    trendMissingLabels: quarterTrend.missingLabels,
  });
  const { response, request } = await runScheduledCategoryAnalysis({
    category: 'asset_report',
    title,
    question,
    conversationContext: '',
    maxTokens: 8000,
    deadline,
    assets,
    snapshotHashOverride: currentSnapshotHash,
    delivery: 'manual',
    relatedInstruments: comparisonInstruments([currentComparison, ...trendComparisons]),
    hasCompleteReport: () => hasCompleteReport('quarterlyReports', getQuarterlyReportDocId(quarter)),
  });
  const reportFactsPayload = buildReportFactsPayload({
    reportType: 'quarterly',
    generatedAt: response.generatedAt,
    periodStartDate: previousQuarterSnapshot?.date ?? quarterStartBaselineDate,
    periodEndDate: currentSnapshot.date,
    baselineSnapshot: previousQuarterSnapshot,
    currentSnapshot,
    totalCostHKD: request.totalCostHKD,
    allocationSummary,
    allocationsByCurrency: request.allocationsByCurrency,
    model: response.model,
    provider: response.provider,
    snapshotHash: currentSnapshotHash || response.snapshotHash,
    dataQualitySummary,
    topHoldingsByHKD: [...request.holdings].sort((left, right) => right.marketValueHKD - left.marketValueHKD),
    comparison: currentComparison,
    fxSource: currentSnapshot.fxSource,
    fxRatesUsed: currentSnapshot.fxRatesUsed,
  });
  await saveScheduledAnalysis(
    response,
    title,
    allocationSummary,
    reportFactsPayload,
    undefined,
    'manual',
    true,
    previousQuarterSnapshot?.date ?? quarterStartBaselineDate,
    currentSnapshot.date,
  );

  await saveQuarterlyReport({
    quarter,
    generationJobId,
    generatedAt: response.generatedAt,
    report: response.answer,
    currentSnapshotHash,
    previousSnapshotDate: previousQuarterSnapshot?.date,
    searchSummary: searchSummary.summary,
    model: response.model,
    provider: response.provider,
    isTimeoutFallback: response.isTimeoutFallback === true,
    allocationSummary,
    reportFactsPayload,
  });

  return {
    ok: true,
    category: 'asset_report' as const,
    title,
    reportDocId: getQuarterlyReportDocId(quarter),
    isTimeoutFallback: response.isTimeoutFallback === true,
    model: response.model,
    provider: response.provider,
    searchModel: searchSummary.model,
    searchProvider: searchSummary.provider,
    generatedAt: response.generatedAt,
    snapshotHash: currentSnapshotHash || response.snapshotHash,
    cacheKey: response.cacheKey,
    previousQuarterSnapshotDate: previousQuarterSnapshot?.date ?? '',
  };
}

export async function runManualQuarterlyAssetReport(
  options: { overwriteExisting?: boolean; generationJobId?: string; expectedQuarter?: string } = {},
) {
  const quarter = getPreviousCompletedQuarterLabel();

  if (options.expectedQuarter && options.expectedQuarter !== quarter) {
    throw new ScheduledAnalysisError('報告季度已切換，請重新生成新季度報告。', 409);
  }

  const result = await runQuarterlyAssetReport(options.generationJobId);
  return {
    ...result,
    route: QUARTERLY_ROUTE,
    message: result.isTimeoutFallback
      ? '分析模型未能完成回應，已儲存簡化季報（原因見報告內文）；可重新生成完整報告。'
      : options.overwriteExisting ? '已重新生成並覆蓋季度報告。' : '已完成季度報告。',
  };
}

export function getScheduledAnalysisErrorResponse(
  error: unknown,
  route: typeof MONTHLY_ROUTE | typeof QUARTERLY_ROUTE,
) {
  if (error instanceof ScheduledAnalysisError) {
    return {
      status: error.status,
      body: {
        ok: false,
        route,
        message: error.message,
      },
    };
  }

  const formatted = getAnalyzePortfolioErrorResponse(error);
  return {
    status: formatted.status,
    body: {
      ...formatted.body,
      route,
    },
  };
}
