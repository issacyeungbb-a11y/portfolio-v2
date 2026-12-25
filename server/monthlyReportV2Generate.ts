import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { runPortfolioAnalysisRequest } from './analyzePortfolio.js';
import {
  loadMonthlyFactsInput, parseMonth, recordInvalidatedConfirmations, ReportV2Error, reportPortfolioRef, revisionRange, toRevisions,
  type ReportV2Dependencies, type SavedRevision,
} from './monthlyReportV2.js';
import {
  buildAnalysisRequestFromAssets, buildAnalysisSessionWritePayload, buildReportDataQualitySummary, buildReportFactsPayload,
  generateGroundedSearchSummary, getScheduledAnalysisModel, isAbortTimeoutError, normalizeSnapshotDocument,
  readAnalysisPromptSettings, REPORT_TEXT_FORMAT_RULES, sanitizeForFirestore, SCHEDULED_MODEL_TIMEOUT_MS,
} from './scheduledAnalysis.js';
import { readListingEvidence, type ListedAsset } from './publicListing.js';
import { isMarketDataEnabled, refreshMarketData, type MarketDataSource } from './reportV2MarketData.js';
import { approveSearchTargets, selectSearchSecurities } from './searchPrivacy.js';
import { buildReportAllocationSummaryFromHoldings } from '../src/lib/portfolio/reportAllocationSummary.js';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { DAY_MS, hongKongMidnight } from '../src/lib/reportV2/period.js';
import { buildAssetSections, buildLimitations, buildReportSections, formatRatio, presentHKD } from '../src/lib/reportV2/present.js';
import { parseDecimal, toNumber, ZERO } from '../src/lib/reportV2/decimal.js';
import { convertStrict, normalizeFxRates } from '../src/lib/reportV2/valuation.js';
import type { AssetType, AccountSource, ReportFactsPayload } from '../src/types/portfolio';
import type { PortfolioAnalysisRequest, PortfolioAnalysisResponse } from '../src/types/portfolioAnalysis';
import type { ReportFactsV2, SnapshotInput } from '../src/types/reportV2';

export const REPORT_V2_PROMPT_VERSION = '2026-12-phase3-2';
/** 現有搜尋只能查「過去一個月」；月結後超過一星期便會混入其他月份的消息。 */
const SEARCH_WINDOW_MS = 7 * DAY_MS;
const MODEL_BUDGET_MS = 270_000;
export const NO_RESULT_NOTICE = '（系統提示：本月投資損益未能核實，正文如提及升跌，只屬帳面變化，不代表投資盈虧。）';

const typeLabels: Record<string, string> = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密貨幣', cash: '現金' };

function factLines(facts: ReportFactsV2): string[] {
  // 逐宗交易的理由屬私人內容，不列入模型輸入。
  const sections = [...buildReportSections(facts, 'HKD'), ...buildAssetSections(facts, 'HKD')].flatMap((section) => [
    `【${section.title}】`, ...section.lines.map((line) => `- ${line.label}：${line.value}${line.note ? `（${line.note}）` : ''}`),
  ]);
  const allocation = facts.allocation.map((slice) =>
    `- ${typeLabels[slice.assetType] ?? slice.assetType}：${presentHKD(slice.valueHKD, 'HKD', {})}，佔正值資產 ${formatRatio(slice.share, {})}`);
  const holdings = facts.holdings.slice(0, 12).map((holding) =>
    `- ${holding.ticker || holding.name}：${presentHKD(holding.valueHKD, 'HKD', {})}，佔淨資產 ${formatRatio(holding.shareOfNet, {})}`);
  return [...sections, '【資產類別】', ...allocation, '【主要持倉】', ...holdings];
}

/** 按實際可用的證據，限制正文可寫的歸因、基準及操作評語。 */
function phase2Rules(facts: ReportFactsV2): string[] {
  const { attribution, benchmarks } = facts;
  if (!attribution || !benchmarks || attribution.status === 'not_reconciled') {
    return ['單項資產的買賣、分派及貢獻未能核實。不可寫出個別資產的貢獻金額、最大貢獻或最大拖累；只可描述市值變化，並註明並非盈虧。', '不可稱組合跑贏或跑輸任何基準。'];
  }
  const compared = [...benchmarks.market, benchmarks.policy, benchmarks.hold].some((entry) => entry.difference !== null);
  return [
    '個別資產的貢獻只可引用【投資損益來源】、【主要貢獻及拖累】及【各項資產損益明細】所列數字。新買入或清倉金額並非盈虧，不可當作貢獻。',
    '標示「不提供」的資產只可描述市值變化，不可推算盈虧。有未分配項時必須寫明金額，並說明不屬任何單一資產。',
    compared
      ? '只可就列有差距的基準比較表現，並以百分點表達；標示「不提供」「未設定」或「不計算差距」的基準不可比較，亦不可自行相減或估計。'
      : '本月沒有可用的基準差距，不可稱組合跑贏或跑輸任何基準。',
    '操作成績的差距包含持倉、時機及費用影響，不可歸因於單一決策；標示「追蹤中」的成交不可下結論。',
    '系統沒有提供交易或換倉的動機。不可推測買賣或換倉的原因，亦不可把一宗賣出與另一宗買入自行連成換倉。',
  ];
}

/** 風險、壓力測試、抵押及警戒線的寫法限制。 */
function phase3Rules(facts: ReportFactsV2): string[] {
  const { risk } = facts;
  if (!risk) return ['警戒線、目標比重及再平衡規則尚未由使用者設定。任何界線只可稱為示例，不可稱為已觸發警告。'];
  if (risk.status !== 'available') return ['本月未能計算穿透風險及壓力測試，不可估計主題曝險、壓力損失、防守能力或健康因子。'];
  const applied = risk.rules.filter((rule) => rule.status === 'triggered' || rule.status === 'not_triggered');
  return [
    '【組合健康檢查】須交代重疊風險、可動用防守資金及壓力損失，並指出未涵蓋範圍。',
    '主題曝險只可引用【經濟主題】所列數字；同一資產可屬多個主題，不可把各主題相加。相關企業的市值不可當作等額加密資產現貨。',
    '壓力測試只屬假設情境，不可稱為預測、預期損失或發生機率；引用損失時須說明有未涵蓋的持倉（如有），不可自行推算其他跌幅。',
    risk.collateral.status === 'assessed' ? '健康因子只反映所列時間的資料，不可稱為安全，亦不可推算清算價。'
      : risk.collateral.status === 'no_borrowing' ? '' : '借貸的抵押資料不足。只可寫「未能評估」，不可估計健康因子或清算價，亦不可稱借貸安全或危險。',
    risk.defence.policy.status === 'applied' ? '防守淨額按使用者已確認的政策計算，不可更改當中包括的項目。' : '防守淨額的計算政策尚未確認，不可自行計算防守淨額，亦不可把穩定幣或長債當作現金。',
    applied.length ? '只有【警戒線】標示「已觸發」者才可稱為觸發；不可更改門檻，亦不可自行加入其他門檻。' : '沒有已確認並可判斷的警戒線，不可稱任何警告已觸發，亦不可自行訂立門檻。',
    '目標比重及再平衡規則如未列出，只可稱為示例。使用者能承受個別股票大幅回落，不代表整個組合、借貸或槓桿亦可承受。',
  ].filter(Boolean);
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
    ...phase2Rules(facts),
    ...phase3Rules(facts),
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
    '【本月資產變化摘要】', ...section('balances'), ...section('performance'), ...section('attribution'), ...section('contributors'), ...section('benchmarks'), '',
    '【組合健康檢查】', ...facts.allocation.map((slice) => `- ${typeLabels[slice.assetType] ?? slice.assetType}：佔正值資產 ${formatRatio(slice.share, {})}`), ...['riskThemes', 'stress', 'defence', 'collateral', 'riskRules', 'flows'].flatMap(section), '',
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

/** 只有最新一版的資料與現時相同才沿用；資料曾經改變後又改回，仍須另建版本，令最新版本反映現況。 */
function reusable(revisions: SavedRevision[], digest: string): SavedRevision | undefined {
  const latest = revisions.at(-1);
  return latest && latest.inputDigest === digest && !latest.isTimeoutFallback ? latest : undefined;
}

export interface GenerateDependencies extends ReportV2Dependencies {
  search?: typeof generateGroundedSearchSummary;
  /** 比較基準及到期價格的數據來源；沒有提供而又未啟用者，一律不連線。 */
  marketData?: MarketDataSource;
  analyze?: typeof runPortfolioAnalysisRequest;
  readPromptSettings?: typeof readAnalysisPromptSettings;
}

/** 交給外部搜尋的內容：只有部分已核實的公開代號；挑選規則與舊版月報及季報共用。 */
export function buildSearchTargets(facts: ReportFactsV2, listings: ListedAsset[] = []) {
  const targets = selectSearchSecurities(facts.holdings.map(({ ticker, assetType, currency }) => ({ symbol: ticker, assetType, currency })), listings)
    .map((entry) => ({ ...entry, currency: 'HKD', quantity: 0, currentPrice: 0 }));
  return approveSearchTargets(targets) as unknown as Parameters<typeof generateGroundedSearchSummary>[0]['assets'];
}

/** 建立一份新的月報版本。原有月報（包括舊版）一律保留，不會覆蓋。 */
export async function runMonthlyReportV2(month: unknown, generationJobId: string, dependencies: GenerateDependencies = {}) {
  const db = dependencies.db ?? getFirebaseAdminDb();
  const now = dependencies.now ?? Date.now;
  const startedAt = now();
  const monthKey = parseMonth(month, startedAt);
  let loaded = await loadMonthlyFactsInput(monthKey, { db, now });
  if (loaded.marketNeeds && (dependencies.marketData || isMarketDataEnabled())
    && await refreshMarketData(monthKey, loaded.marketNeeds, () => readListingEvidence(db), { db, now, source: dependencies.marketData })) {
    loaded = await loadMonthlyFactsInput(monthKey, { db, now });
  }
  const { input, review, closingDocument } = loaded;
  const facts = buildMonthlyFactsV2(input);
  if (!input.closing || !closingDocument) throw new ReportV2Error(`未找到${facts.period.label}的期末快照，未能生成月報。`);
  await recordInvalidatedConfirmations(review, facts.flows, { db, now });

  const existing = reusable(toRevisions(await revisionRange(db, monthKey).get()), facts.inputs.inputDigest);
  const reuse = (saved: SavedRevision) => ({
    sessionDocId: saved.id, isTimeoutFallback: false, created: false, message: `資料及核對結果沒有改變，沿用第 ${saved.revision} 版月報。`,
  });
  if (existing) return reuse(existing);

  const settings = await (dependencies.readPromptSettings ?? readAnalysisPromptSettings)();
  const closing = input.closing;
  const deadline = startedAt + MODEL_BUDGET_MS;
  const searchAllowed = startedAt - hongKongMidnight(facts.period.nextStartDate)! <= SEARCH_WINDOW_MS;
  // 只取報價來源作核實代號之用，不會以現時持倉改變歷史數字。
  const assets = searchAllowed ? buildSearchTargets(facts, await readListingEvidence(db)) : [];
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

