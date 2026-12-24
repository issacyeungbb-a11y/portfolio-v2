import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { runPortfolioAnalysisRequest } from './analyzePortfolio.js';
import { loadMonthlyFactsInput, parseMonth, ReportV2Error, reportPortfolioRef, type ReportV2Dependencies } from './monthlyReportV2.js';
import {
  buildAnalysisRequestFromAssets, buildAnalysisSessionWritePayload, buildReportDataQualitySummary, buildReportFactsPayload,
  generateGroundedSearchSummary, getScheduledAnalysisModel, isAbortTimeoutError, normalizeSnapshotDocument,
  readAnalysisPromptSettings, REPORT_TEXT_FORMAT_RULES, sanitizeForFirestore, SCHEDULED_MODEL_TIMEOUT_MS,
} from './scheduledAnalysis.js';
import { buildReportAllocationSummaryFromHoldings } from '../src/lib/portfolio/reportAllocationSummary.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { DAY_MS, hongKongMidnight } from '../src/lib/reportV2/period.js';
import { buildLimitations, buildReportSections, formatRatio, presentHKD } from '../src/lib/reportV2/present.js';
import { parseDecimal, toNumber, ZERO } from '../src/lib/reportV2/decimal.js';
import { convertStrict, normalizeFxRates } from '../src/lib/reportV2/valuation.js';
import type { AssetType, AccountSource, ReportFactsPayload } from '../src/types/portfolio';
import type { PortfolioAnalysisRequest, PortfolioAnalysisResponse } from '../src/types/portfolioAnalysis';
import type { ReportFactsV2, SnapshotInput } from '../src/types/reportV2';

export const REPORT_V2_PROMPT_VERSION = '2026-12-phase1-1';
/** 現有搜尋只能查「過去一個月」；月結後超過一星期便會混入其他月份的消息。 */
const SEARCH_WINDOW_MS = 7 * DAY_MS;
const MODEL_BUDGET_MS = 270_000;
export const NO_RESULT_NOTICE = '（系統提示：本月投資損益未能核實，正文如提及升跌，只屬帳面變化，不代表投資盈虧。）';

const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密貨幣', cash: '現金' };

function factLines(facts: ReportFactsV2): string[] {
  const sections = buildReportSections(facts, 'HKD').flatMap((section) => [
    `【${section.title}】`, ...section.lines.map((line) => `- ${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}`),
  ]);
  const allocation = facts.allocation.map((slice) =>
    `- ${typeLabels[slice.assetType] ?? slice.assetType}：${presentHKD(slice.valueHKD, 'HKD', {})}，佔正值資產 ${formatRatio(slice.share, {})}`);
  const holdings = facts.holdings.slice(0, 12).map((holding) =>
    `- ${holding.ticker || holding.name}：${presentHKD(holding.valueHKD, 'HKD', {})}，佔淨資產 ${formatRatio(holding.shareOfNet, {})}`);
  return [...sections, '【資產類別】', ...allocation, '【主要持倉】', ...holdings];
}

export function buildMonthlyQuestionV2(facts: ReportFactsV2, search: { summary: string; available: boolean }): string {
  const verified = facts.performance.investmentResultHKD !== null;
  const limitations = buildLimitations(facts);
  return [
    `請以繁體中文書面語撰寫${facts.period.label}的每月資產分析，作用是監察、提示風險及列出下月跟進事項。`,
    '所有金額、比率及核對狀態均由系統計算，並會獨立顯示在正文之前。你只負責解讀，不可自行計算、推算或更改任何數字。',
    '必須按以下次序輸出五段，每段以【】作標題：',
    '【本月一句總結】（一句）',
    '【本月資產變化摘要】（四至六點）',
    '【組合健康檢查】（防守能力、幣別、集中程度及資料品質）',
    '【三個重點觀察】（剛好三點）',
    '【下月行動建議】（二至四點，分為「必須跟進」、「可以考慮」、「暫時不建議」，並寫明觸發條件）',
    '',
    '規則：',
    '只可引用下列系統資料及外部背景，不可虛構新聞、數字、持倉或交易。',
    '淨資產變化包含出入金，不可稱為投資回報、盈利或虧損。',
    verified
      ? '投資損益只可引用系統列出的數字；引用回報率時必須同時寫明口徑，例如「自然月估算回報」，不可稱為正式回報。'
      : '本月未能提供投資損益及回報率。不可寫出任何損益金額或回報率，不可稱本月盈利、虧損、跑贏或跑輸；情境估算亦不可寫入正文。',
    facts.performance.formalMonth.value === null ? '本月沒有正式自然月回報，不可宣稱有。' : '',
    '單項資產的買賣、分派及貢獻計算尚未啟用。不可寫出個別資產的貢獻金額、最大貢獻或最大拖累。',
    '警戒線、目標比重及再平衡規則尚未由使用者設定。任何界線只可稱為示例，不可稱為已觸發警告。',
    '持倉的平均成本如為零，代表成本不詳，不可視為全數盈利。',
    search.available ? '宏觀內容只可引用下列外部背景，並與組合資料對照。' : '本月沒有可用的外部背景。不可作宏觀或市場歸因，只須說明資料未取得。',
    limitations.length ? '【下月行動建議】的「必須跟進」須包括修復下列資料限制。' : '',
    REPORT_TEXT_FORMAT_RULES,
    '',
    '系統資料：',
    ...factLines(facts),
    '',
    '資料限制：',
    ...(limitations.length ? limitations.map((line) => `- ${line}`) : ['- 沒有']),
    '',
    '外部背景：',
    search.available ? search.summary : '未取得。',
  ].filter((line, index, lines) => line !== '' || lines[index - 1] !== '').join('\n');
}

/** 模型逾時時使用：只列系統計算結果，不作任何判讀。 */
export function buildDataOnlyReport(facts: ReportFactsV2): string {
  const limitations = buildLimitations(facts);
  const section = (key: string) => buildReportSections(facts, 'HKD').find((entry) => entry.key === key)?.lines
    .map((line) => `- ${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}`) ?? [];
  return [
    '【本月一句總結】', '分析模型未能及時回應，本報告只列出系統計算結果，不含判讀。', '',
    '【本月資產變化摘要】', ...section('balances'), ...section('performance'), '',
    '【組合健康檢查】', ...facts.allocation.map((slice) => `- ${typeLabels[slice.assetType] ?? slice.assetType}：佔正值資產 ${formatRatio(slice.share, {})}`), ...section('flows'), '',
    '【三個重點觀察】', '（模型未完成，暫不提供。）', '',
    '【下月行動建議】', ...(limitations.length ? limitations.map((line) => `- 必須跟進：${line}`) : ['- 必須跟進：稍後重新生成完整報告。']),
  ].join('\n');
}

/** 以快照自身的成本、數量、價格及匯率組成分析輸入，不讀取當前持倉。 */
function buildRequest(snapshot: SnapshotInput, question: string, background: string, inputDigest: string): PortfolioAnalysisRequest {
  const request = buildAnalysisRequestFromAssets({
    assets: snapshot.holdings.map((holding, index) => ({
      id: `${holding.assetId ?? holding.ticker}-${index}`, name: holding.name, symbol: holding.ticker,
      assetType: holding.assetType as AssetType, accountSource: holding.accountSource as AccountSource, currency: holding.currency,
      quantity: Number(holding.quantity ?? 0), averageCost: Number(holding.averageCost ?? 0), currentPrice: Number(holding.price ?? 0),
    })) as Parameters<typeof buildAnalysisRequestFromAssets>[0]['assets'],
    category: 'asset_analysis', analysisQuestion: question, analysisBackground: background,
    analysisModel: getScheduledAnalysisModel(), snapshotHashOverride: inputDigest,
  });
  const rates = normalizeFxRates(snapshot.fxRates);
  const toHKD = (value: number, currency: string) => {
    const converted = convertStrict(parseDecimal(value) ?? ZERO, currency, 'HKD', rates);
    return converted.ok ? toNumber(converted.value) : null;
  };
  request.holdings = request.holdings.map((holding) => {
    const source = snapshot.holdings.find((entry, index) => `${entry.assetId ?? entry.ticker}-${index}` === holding.id)!;
    return {
      ...holding,
      marketValueHKD: toHKD(holding.marketValue, holding.currency) ?? Number(source.marketValueHKD ?? 0),
      costValueHKD: toHKD(holding.costValue, holding.currency) ?? 0,
    };
  });
  const total = request.holdings.reduce((value, holding) => value + holding.marketValueHKD, 0);
  request.totalValueHKD = total;
  request.totalCostHKD = request.holdings.reduce((value, holding) => value + holding.costValueHKD, 0);
  const share = <Key extends string>(keyOf: (holding: PortfolioAnalysisRequest['holdings'][number]) => Key) => {
    const buckets = new Map<Key, number>();
    for (const holding of request.holdings) buckets.set(keyOf(holding), (buckets.get(keyOf(holding)) ?? 0) + holding.marketValueHKD);
    return [...buckets.entries()].map(([key, value]) => ({ key, totalValueHKD: value, percentage: total > 0 ? (value / total) * 100 : 0 }))
      .sort((left, right) => right.totalValueHKD - left.totalValueHKD);
  };
  request.allocationsByType = share((holding) => holding.assetType).map(({ key, ...rest }) => ({ assetType: key, ...rest }));
  request.allocationsByCurrency = share((holding) => holding.currency).map(({ key, ...rest }) => ({ currency: key, ...rest }));
  return request;
}

/** 舊版欄位同樣只用快照匯率；無法換算的資產不列入，避免以原幣數字充當港元。 */
function strictSnapshot(snapshot: ReturnType<typeof normalizeSnapshotDocument>, fxRates: SnapshotInput['fxRates']) {
  const rates = normalizeFxRates(fxRates);
  const holdings = snapshot.holdings.flatMap((holding) => {
    const converted = convertStrict(parseDecimal(holding.quantity * holding.currentPrice) ?? ZERO, holding.currency, 'HKD', rates);
    return converted.ok ? [{ ...holding, marketValueHKD: toNumber(converted.value) }] : [];
  });
  return { ...snapshot, holdings, totalValueHKD: holdings.reduce((value, holding) => value + holding.marketValueHKD, 0) };
}

interface SavedRevision { id: string; revision: number; inputDigest?: string; isTimeoutFallback: boolean }

const revisionRange = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSessions')
  // 編號為四位數字；冒號緊接在數字之後，剛好作為範圍上限。
  .where(FieldPath.documentId(), '>=', `monthly-${monthKey}-r`).where(FieldPath.documentId(), '<', `monthly-${monthKey}-r:`);

function toRevisions(query: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }): SavedRevision[] {
  return query.docs.map((entry) => {
    const data = entry.data();
    const meta = data.reportV2 as { inputDigest?: string } | undefined;
    return { id: entry.id, revision: Number(entry.id.split('-r').at(-1)), inputDigest: meta?.inputDigest, isTimeoutFallback: data.isTimeoutFallback === true };
  }).filter((entry) => Number.isInteger(entry.revision)).sort((left, right) => left.revision - right.revision);
}

const reusable = (revisions: SavedRevision[], digest: string) =>
  revisions.find((entry) => entry.inputDigest === digest && !entry.isTimeoutFallback);

export interface GenerateDependencies extends ReportV2Dependencies {
  search?: typeof generateGroundedSearchSummary;
  analyze?: typeof runPortfolioAnalysisRequest;
  readPromptSettings?: typeof readAnalysisPromptSettings;
}

const MAX_SEARCH_SYMBOLS = 8;

/**
 * 交給外部搜尋的內容：只有公開股票或基金的代號及名稱。
 * 不帶數量及價格；按代號排列以免透露比重；最多八個且不超過持倉項數一半，故不會等同完整持倉清單。
 */
export function buildSearchTargets(facts: ReportFactsV2) {
  const limit = Math.min(MAX_SEARCH_SYMBOLS, Math.max(1, Math.floor(facts.holdings.length / 2)));
  const listed = facts.holdings.filter((holding) => (holding.assetType === 'stock' || holding.assetType === 'etf') && holding.ticker)
    .slice(0, limit).sort((left, right) => left.ticker.localeCompare(right.ticker))
    .map((holding) => ({ symbol: holding.ticker, name: holding.name, assetType: holding.assetType }));
  // 其他類別只提供類別名稱，不提供個別資產。
  const otherTypes = [...new Set(facts.holdings.map((holding) => holding.assetType))].filter((type) => type !== 'stock' && type !== 'etf')
    .map((assetType) => ({ symbol: '', name: '', assetType }));
  return [...listed, ...otherTypes].map((entry) => ({ ...entry, currency: 'HKD', quantity: 0, currentPrice: 0 })) as
    unknown as Parameters<typeof generateGroundedSearchSummary>[0]['assets'];
}

/** 建立一份新的月報版本。原有月報（包括舊版）一律保留，不會覆蓋。 */
export async function runMonthlyReportV2(month: unknown, generationJobId: string, dependencies: GenerateDependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const monthKey = parseMonth(month, startedAt);
  const { input, closingDocument } = await loadMonthlyFactsInput(monthKey, { db, now });
  const facts = buildMonthlyFactsV2(input);
  if (!input.closing || !closingDocument) throw new ReportV2Error(`未找到${facts.period.label}的期末快照，未能生成月報。`);

  const existing = reusable(toRevisions(await revisionRange(db, monthKey).get()), facts.inputs.inputDigest);
  const reuse = (saved: SavedRevision) => ({
    sessionDocId: saved.id, isTimeoutFallback: false, created: false, message: `資料及核對結果沒有改變，沿用第 ${saved.revision} 版月報。`,
  });
  if (existing) return reuse(existing);

  const settings = await (dependencies.readPromptSettings ?? readAnalysisPromptSettings)();
  const closing = input.closing;
  const assets = buildSearchTargets(facts);
  const deadline = startedAt + MODEL_BUDGET_MS;
  const searchAllowed = startedAt - hongKongMidnight(facts.period.nextStartDate)! <= SEARCH_WINDOW_MS;
  const searched = searchAllowed ? await (dependencies.search ?? generateGroundedSearchSummary)({ assets, mode: 'monthly', deadline }) : null;
  const search = { summary: searched?.summary ?? '', available: Boolean(searched && !searched.error && searched.summary.trim()) };
  const request = buildRequest(closing, buildMonthlyQuestionV2(facts, search), settings.asset_analysis, facts.inputs.inputDigest);

  let response: PortfolioAnalysisResponse;
  try {
    response = await (dependencies.analyze ?? runPortfolioAnalysisRequest)(request, {
      delivery: 'manual', maxTokens: 8000,
      modelTimeoutMs: Math.max(1, Math.min(SCHEDULED_MODEL_TIMEOUT_MS, deadline - now() - 10_000)),
    });
    if (facts.performance.investmentResultHKD === null) response = { ...response, answer: `${response.answer.trim()}\n\n${NO_RESULT_NOTICE}` };
  } catch (error) {
    if (!isAbortTimeoutError(error)) throw error;
    response = {
      ok: true, route: '/api/analyze', mode: 'live', cacheKey: request.cacheKey, category: 'asset_analysis', provider: 'anthropic',
      model: request.analysisModel, snapshotHash: request.snapshotHash, analysisQuestion: request.analysisQuestion ?? '',
      analysisBackground: request.analysisBackground ?? '', delivery: 'manual', generatedAt: new Date(now()).toISOString(),
      answer: buildDataOnlyReport(facts), isTimeoutFallback: true,
    } as PortfolioAnalysisResponse;
  }

  const closingSnapshot = strictSnapshot(normalizeSnapshotDocument(closingDocument, closingDocument.id), closing.fxRates);
  const allocationSummary = buildReportAllocationSummaryFromHoldings({
    holdings: closingSnapshot.holdings, asOfDate: closingSnapshot.date, basis: 'monthly', snapshotFxRates: closing.fxRates,
  });
  // 同時保存舊版欄位，關閉新版後仍可用原有畫面閱讀；損益欄留空，只在新版資料內提供。
  const legacy = buildReportFactsPayload({
    reportType: 'monthly', generatedAt: response.generatedAt,
    periodStartDate: input.opening?.date ?? facts.period.startDate, periodEndDate: closing.date,
    baselineSnapshot: null, currentSnapshot: closingSnapshot, totalCostHKD: request.totalCostHKD, allocationSummary,
    allocationsByCurrency: request.allocationsByCurrency, model: response.model, provider: response.provider,
    snapshotHash: facts.inputs.inputDigest,
    dataQualitySummary: { ...buildReportDataQualitySummary({ assets: [], snapshotMeta: closingSnapshot }), warningMessages: buildLimitations(facts) },
    topHoldingsByHKD: [...request.holdings].sort((left, right) => right.marketValueHKD - left.marketValueHKD),
    comparison: null, fxSource: closingSnapshot.fxSource, fxRatesUsed: closingSnapshot.fxRatesUsed,
  });
  const sessions = reportPortfolioRef(db).collection('analysisSessions');
  return db.runTransaction(async (transaction) => {
    const revisions = toRevisions(await transaction.get(revisionRange(db, monthKey)));
    const duplicate = reusable(revisions, facts.inputs.inputDigest);
    if (duplicate) return reuse(duplicate);
    const revision = (revisions.at(-1)?.revision ?? 0) + 1;
    const id = `monthly-${monthKey}-r${String(revision).padStart(4, '0')}`;
    const payload: ReportFactsPayload = {
      ...legacy, baselineSnapshotId: input.opening?.id, baselineSnapshotDate: input.opening?.date,
      promptVersion: REPORT_V2_PROMPT_VERSION, v2: { ...facts, revision, generatedAt: response.generatedAt },
    };
    transaction.create(sessions.doc(id), {
      ...buildAnalysisSessionWritePayload({
        response: { ...response, assetCount: facts.counts.rawRows }, title: `${facts.period.label}每月資產分析`,
        allocationSummary, reportFactsPayload: payload, delivery: 'manual', periodStartDate: legacy.periodStartDate, periodEndDate: legacy.periodEndDate,
      }),
      generationJobId,
      reportV2: sanitizeForFirestore({
        monthKey, revision, inputDigest: facts.inputs.inputDigest, algorithmVersion: facts.algorithmVersion, policyVersion: facts.policyVersion,
      }),
    });
    return {
      sessionDocId: id, isTimeoutFallback: response.isTimeoutFallback === true, created: true,
      message: response.isTimeoutFallback === true
        ? `模型回應逾時，已儲存只有數據的第 ${revision} 版月報；可稍後重新生成。`
        : `已儲存${facts.period.label}第 ${revision} 版月報，原有版本保留不變。`,
    };
  });
}

