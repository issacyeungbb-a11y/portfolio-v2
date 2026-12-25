import { useEffect, useMemo, useState } from 'react';

import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';

import { MonthlyReportPanel } from '../components/analysis/MonthlyReportPanel';
import { QuarterlyReportPanel } from '../components/analysis/QuarterlyReportPanel';
import { getHoldingValueInCurrency, mockPortfolio } from '../data/mockPortfolio';
import { useAnalysisSessions } from '../hooks/useAnalysisSessions';
import { useAnalysisThreadTurns, useAnalysisThreads } from '../hooks/useAnalysisThreads';
import { useAnalysisSettings } from '../hooks/useAnalysisSettings';
import { useDisplayCurrency } from '../hooks/useDisplayCurrency';
import { usePortfolioAssets } from '../hooks/usePortfolioAssets';
import { useTopBar, type TopBarConfig } from '../layout/TopBarContext';
import { storage } from '../lib/firebase/client';
import {
  appendAnalysisThreadTurn,
  createAnalysisThreadWithTurn,
} from '../lib/firebase/analysisThreads';
import { recalculateHoldingAllocations } from '../lib/firebase/assets';
import {
  deleteQuarterlyReport,
  getQuarterlyReportsErrorMessage,
  subscribeToQuarterlyReports,
  updateQuarterlyReportPdfUrl,
  type QuarterlyReport,
} from '../lib/firebase/quarterlyReports';
import { callPortfolioFunction } from '../lib/api/vercelFunctions';
import { usePeriodicReportGeneration } from '../hooks/usePeriodicReportGeneration';
import { getMonthlyReportPeriod, listCompletedReportMonths } from '../lib/portfolio/monthlyAnalysisJob';
import { useMonthlyFlowReview } from '../hooks/useMonthlyFlowReview';
import { useReportSettings } from '../hooks/useReportSettings';
import { ReportSettingsPanel } from '../components/analysis/ReportSettingsPanel';
import { MonthlyFlowReviewPanel } from '../components/analysis/MonthlyFlowReviewPanel';
import { RegenerationPreview } from '../components/analysis/RegenerationPreview';
import { canStartGeneration, regenerationGate } from '../lib/reportV2/regeneration.js';
import { buildMonthlyCopyText } from '../lib/portfolio/monthlyReportCopy';
import { REPORT_V2_UI_ENABLED } from '../lib/reportV2Flag';
import {
  buildPortfolioAnalysisRequest,
  createPortfolioAnalysisCacheKey,
  createPortfolioSnapshotHash,
  createPortfolioSnapshotSignature,
} from '../lib/portfolio/analysisSnapshot';
import {
  createQuarterlyReportPdf,
  splitReportIntoSections,
} from '../lib/portfolio/quarterlyReportPdf';
import { sortMonthlyAnalysisSessions } from '../lib/portfolio/overviewSelectors';
import { StatusMessages } from '../components/ui/StatusMessages';
import type { AnalysisSession, Holding } from '../types/portfolio';
import type {
  PortfolioAnalysisModel,
  PortfolioAnalysisResponse,
} from '../types/portfolioAnalysis';

type SnapshotHashStatus = 'idle' | 'loading' | 'ready' | 'error';
type ReportTab = 'asset_analysis' | 'asset_report';

const reportTabOptions: Array<{
  value: ReportTab;
  label: string;
}> = [
  {
    value: 'asset_analysis',
    label: '每月資產分析',
  },
  {
    value: 'asset_report',
    label: '季度投資報告',
  },
];

function formatAnalysisTime(value: string) {
  if (!value) {
    return '尚未分析';
  }

  try {
    return new Intl.DateTimeFormat('zh-HK', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function formatGeneratedAt(value: string) {
  if (!value) {
    return '尚未生成';
  }

  try {
    return new Intl.DateTimeFormat('zh-HK', {
      timeZone: 'Asia/Hong_Kong',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(value));
  } catch {
    return value;
  }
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

function getCurrentQuarterNumber(date = new Date()) {
  const { month } = getHongKongDateParts(date);
  return Math.floor((month - 1) / 3) + 1;
}

function getHongKongQuarterLabel(date = new Date()) {
  return `${new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
  }).format(date)}年Q${getCurrentQuarterNumber(date)}`;
}

function getPreviousCompletedQuarterLabel(date = new Date()) {
  const { year } = getHongKongDateParts(date);
  const currentQuarterNumber = getCurrentQuarterNumber(date);
  const previousQuarterNumber = currentQuarterNumber === 1 ? 4 : currentQuarterNumber - 1;
  const previousQuarterYear = currentQuarterNumber === 1 ? year - 1 : year;
  return `${previousQuarterYear}年Q${previousQuarterNumber}`;
}

function isMonthlyAnalysisRecord(title: string) {
  const normalized = title.trim();

  if (!normalized) {
    return false;
  }

  return /^\d{4}年.+(每月)?資產分析$/.test(normalized);
}

function getAnalysisModelLabel(model: string) {
  return model || '未指定模型';
}

function buildQuarterlyReportContext(report: QuarterlyReport) {
  return [
    `季度報告：${report.quarter}`,
    `生成時間：${report.generatedAt}`,
    `snapshotHash：${report.currentSnapshotHash ?? '未提供'}`,
    '',
    report.report,
  ].join('\n');
}

function sanitizeQuarterStorageKey(quarter: string) {
  return quarter.trim().replace(/\s+/g, '').replace(/[/:?#[\]@!$&'()*+,;=%]/g, '-');
}

export function AnalysisPage() {
  const {
    holdings: firestoreHoldings,
    status: assetsStatus,
    error: assetsError,
    isEmpty,
  } = usePortfolioAssets();
  const {
    settings: savedPromptSettings,
    error: analysisSettingsError,
  } = useAnalysisSettings();
  const [snapshotHash, setSnapshotHash] = useState<string | null>(null);
  const [snapshotHashStatus, setSnapshotHashStatus] = useState<SnapshotHashStatus>('idle');
  const [snapshotHashError, setSnapshotHashError] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState<ReportTab>('asset_analysis');
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [analysisSuccess, setAnalysisSuccess] = useState<string | null>(null);
  const [enrichmentWarning, setEnrichmentWarning] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [selectedMonthlyAnalysisId, setSelectedMonthlyAnalysisId] = useState<string | null>(null);
  const [followUpQuestion, setFollowUpQuestion] = useState('');
  const [reports, setReports] = useState<QuarterlyReport[]>([]);
  const [reportsStatus, setReportsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [generatingReportId, setGeneratingReportId] = useState<string | null>(null);
  const [deletingMonthlyAnalysisId, setDeletingMonthlyAnalysisId] = useState<string | null>(null);
  const [deletingQuarterlyReportId, setDeletingQuarterlyReportId] = useState<string | null>(null);
  const [reportActionMessage, setReportActionMessage] = useState<string | null>(null);
  const [reportActionError, setReportActionError] = useState<string | null>(null);
  const [currentTimeMs, setCurrentTimeMs] = useState(() => Date.now());
  const [displayCurrency] = useDisplayCurrency();

  const holdings: Holding[] = recalculateHoldingAllocations(
    firestoreHoldings,
    (holding) => getHoldingValueInCurrency(holding, mockPortfolio.baseCurrency),
  );
  const snapshotSignature = holdings.length > 0 ? createPortfolioSnapshotSignature(holdings) : '';
  const currentTime = useMemo(() => new Date(currentTimeMs), [currentTimeMs]);
  const isMonthlyTab = selectedTab === 'asset_analysis';
  const isQuarterlyTab = selectedTab === 'asset_report';
  const currentMonthPeriod = useMemo(
    () => getMonthlyReportPeriod(currentTime),
    [currentTime],
  );
  const currentQuarterLabel = useMemo(() => getPreviousCompletedQuarterLabel(currentTime), [currentTime]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCurrentTimeMs(Date.now());
    }, 60 * 1000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setReportsStatus('loading');
    setReportsError(null);

    const unsubscribe = subscribeToQuarterlyReports(
      (entries) => {
        setReports(entries);
        setReportsStatus('ready');
        setReportsError(null);
      },
      (nextError) => {
        setReportsStatus('error');
        setReportsError(getQuarterlyReportsErrorMessage(nextError));
      },
    );

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (reports.length === 0) {
      setSelectedReportId(null);
      return;
    }

    setSelectedReportId((current) =>
      current && reports.some((report) => report.id === current) ? current : reports[0].id,
    );
  }, [reports]);

  useEffect(() => {
    if (!snapshotSignature) {
      setSnapshotHash(null);
      setSnapshotHashStatus(holdings.length === 0 ? 'idle' : 'loading');
      setSnapshotHashError(null);
      return;
    }

    let isActive = true;
    setSnapshotHashStatus('loading');
    setSnapshotHashError(null);

    createPortfolioSnapshotHash(snapshotSignature)
      .then((hash) => {
        if (!isActive) {
          return;
        }

        setSnapshotHash(hash);
        setSnapshotHashStatus('ready');
      })
      .catch((error) => {
        if (!isActive) {
          return;
        }

        setSnapshotHash(null);
        setSnapshotHashStatus('error');
        setSnapshotHashError(
          error instanceof Error ? error.message : '建立投資組合快照失敗，請稍後再試。',
        );
      });

    return () => {
      isActive = false;
    };
  }, [snapshotSignature, holdings.length]);

  const {
    entries: analysisSessions,
    status: analysisSessionsStatus,
    error: analysisSessionsError,
    retry: retryAnalysisSessions,
    removeAnalysisSession,
  } = useAnalysisSessions();
  const {
    entries: analysisThreads,
    error: analysisThreadsError,
  } = useAnalysisThreads();
  const monthlyAnalysisSessions = useMemo(
    () =>
      sortMonthlyAnalysisSessions(
        analysisSessions.filter(
          (session) =>
            session.category === 'asset_analysis' && isMonthlyAnalysisRecord(session.title ?? ''),
        ),
      ),
    [analysisSessions],
  );
  const currentMonthAnalysis = useMemo(
    () => {
      return monthlyAnalysisSessions.find(
        (session) => session.id === currentMonthPeriod.docId || session.title === currentMonthPeriod.title,
      ) ?? null;
    },
    [currentMonthPeriod, monthlyAnalysisSessions],
  );
  const hasCurrentMonthAnalysis = currentMonthAnalysis != null;
  const canGenerateCurrentMonthAnalysis = true;

  useEffect(() => {
    if (monthlyAnalysisSessions.length === 0) {
      setSelectedMonthlyAnalysisId(null);
      return;
    }

    setSelectedMonthlyAnalysisId((current) =>
      current && monthlyAnalysisSessions.some((session) => session.id === current)
        ? current
        : monthlyAnalysisSessions[0].id,
    );
  }, [monthlyAnalysisSessions]);

  const monthlyGeneration = usePeriodicReportGeneration({
    kind: 'monthly', records: monthlyAnalysisSessions,
    onComplete: setSelectedMonthlyAnalysisId,
    onMessage: setReportActionMessage, onError: setReportActionError,
  });
  const quarterlyGeneration = usePeriodicReportGeneration({
    kind: 'quarterly', records: reports,
    onComplete: setSelectedReportId,
    onMessage: setReportActionMessage, onError: setReportActionError,
  });
  const [reportMonth, setReportMonth] = useState<string | null>(null);
  const [isFlowReviewOpen, setIsFlowReviewOpen] = useState(false);
  const selectedReportMonth = reportMonth ?? currentMonthPeriod.key;
  const [isRegenerationOpen, setIsRegenerationOpen] = useState(false);
  const flowReview = useMonthlyFlowReview(selectedReportMonth, REPORT_V2_UI_ENABLED && (isFlowReviewOpen || isRegenerationOpen));
  /** 所選月份已保存的最新新版月報；重新生成前與最新資料比較。 */
  const savedReport = useMemo(
    () => monthlyAnalysisSessions.filter((session) => session.reportFactsPayload?.v2?.period.monthKey === selectedReportMonth)
      .reduce<AnalysisSession | null>((latest, session) => (latest && (latest.reportFactsPayload!.v2!.revision ?? 0) >= (session.reportFactsPayload!.v2!.revision ?? 0) ? latest : session), null),
    [monthlyAnalysisSessions, selectedReportMonth],
  );
  /** 按鈕及生成入口共用同一把關結果。 */
  const regeneration = useMemo(
    () => regenerationGate({
      sessions: { status: analysisSessionsStatus, error: analysisSessionsError },
      saved: savedReport ? { id: savedReport.id, facts: savedReport.reportFactsPayload!.v2! } : null,
      month: selectedReportMonth, open: isRegenerationOpen,
      review: { view: flowReview.view, busy: flowReview.busy, error: flowReview.error },
    }),
    [analysisSessionsStatus, analysisSessionsError, savedReport, selectedReportMonth, isRegenerationOpen, flowReview.view, flowReview.busy, flowReview.error],
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const reportSettings = useReportSettings(selectedReportMonth, REPORT_V2_UI_ENABLED && isSettingsOpen);
  const generatingPeriodicReport = monthlyGeneration.running ? 'monthly'
    : quarterlyGeneration.running ? 'quarterly' : null;

  const selectedReport = useMemo(
    () => reports.find((report) => report.id === selectedReportId) ?? null,
    [reports, selectedReportId],
  );
  const currentQuarterReport = useMemo(
    () => reports.find((report) => report.quarter === currentQuarterLabel) ?? null,
    [currentQuarterLabel, reports],
  );
  const canGenerateCurrentQuarterReport = true;
  const selectedQuarterlyReportThread = useMemo(
    () =>
      selectedReport
        ? analysisThreads.find((thread) => thread.sourceReportId === selectedReport.id) ?? null
        : null,
    [analysisThreads, selectedReport],
  );
  const selectedSections = useMemo(
    () => splitReportIntoSections(selectedReport?.report ?? ''),
    [selectedReport],
  );
  const selectedQuarterlyReportThreadId = selectedQuarterlyReportThread?.id ?? null;
  const {
    entries: selectedQuarterlyThreadTurns,
    status: selectedQuarterlyThreadTurnsStatus,
  } = useAnalysisThreadTurns(selectedQuarterlyReportThreadId);
  const quarterlyActiveConversationTurns = useMemo(
    () =>
      selectedQuarterlyThreadTurns.map((turn) => ({
        question: turn.question,
        answer: turn.answer,
        generatedAt: turn.generatedAt,
        model: turn.model,
      })),
    [selectedQuarterlyThreadTurns],
  );
  const topBarConfig = useMemo<TopBarConfig>(
    () => ({
      title: '分析與報告',
      primaryStatus: {
        label:
          isAnalyzing || generatingPeriodicReport
            ? '生成中'
            : analysisError || reportActionError || snapshotHashStatus === 'error'
              ? '生成失敗'
              : canGenerateCurrentMonthAnalysis || canGenerateCurrentQuarterReport
                ? '可生成'
                : '已就緒',
        tone:
          analysisError || reportActionError || snapshotHashStatus === 'error'
            ? 'danger'
            : isAnalyzing || generatingPeriodicReport || canGenerateCurrentMonthAnalysis || canGenerateCurrentQuarterReport
              ? 'warning'
              : 'success',
      },
    }),
    [
      analysisError,
      canGenerateCurrentMonthAnalysis,
      canGenerateCurrentQuarterReport,
      generatingPeriodicReport,
      isAnalyzing,
      reportActionError,
      snapshotHashStatus,
    ],
  );
  useTopBar(topBarConfig);

  async function handleQuarterlyReportFollowUp() {
    if (!selectedReport) {
      return;
    }

    const effectiveFollowUpQuestion = followUpQuestion.trim();
    if (!effectiveFollowUpQuestion) {
      return;
    }

    setAnalysisError(null);
    setAnalysisSuccess(null);
    setEnrichmentWarning(null);
    setIsAnalyzing(true);

    try {
      const conversationContext = buildQuarterlyReportContext(selectedReport);
      const followUpModel: PortfolioAnalysisModel = 'claude-opus-5-6';
      const followUpCacheKey = await createPortfolioAnalysisCacheKey(
        snapshotHash ?? selectedReport.currentSnapshotHash ?? '',
        'general_question',
        followUpModel,
        effectiveFollowUpQuestion,
        savedPromptSettings.general_question,
      );
      const request = await buildPortfolioAnalysisRequest(
        holdings,
        snapshotHash ?? selectedReport.currentSnapshotHash ?? '',
        followUpCacheKey,
        'general_question',
        followUpModel,
        effectiveFollowUpQuestion,
        savedPromptSettings.general_question,
        conversationContext,
      );
      const response = (await callPortfolioFunction('analyze', request)) as PortfolioAnalysisResponse;

      if (response.enrichmentStatus && response.enrichmentStatus !== 'ok') {
        setEnrichmentWarning('部分歷史數據載入失敗，AI 內容可能不完整');
      }

      setFollowUpQuestion('');
      if (selectedQuarterlyReportThread) {
        await appendAnalysisThreadTurn(selectedQuarterlyReportThread.id, {
          question: response.analysisQuestion,
          answer: response.answer,
          model: response.model,
          provider: response.provider,
          snapshotHash: response.snapshotHash,
          generatedAt: response.generatedAt,
        });
      } else {
        await createAnalysisThreadWithTurn({
          title: `${selectedReport.quarter} 追問`,
          question: response.analysisQuestion,
          answer: response.answer,
          model: response.model,
          provider: response.provider,
          snapshotHash: response.snapshotHash,
          generatedAt: response.generatedAt,
          sourceReportId: selectedReport.id,
        });
      }
      setAnalysisSuccess('已向季度報告追問。');
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : '追問分析失敗，請稍後再試。');
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleGenerateMonthlyAnalysisReport(confirmed = false) {
    if (REPORT_V2_UI_ENABLED) {
      if (generatingPeriodicReport !== null || reportSettings.saving || regeneration.status === 'unknown') return;
      if (regeneration.status !== 'first' && !confirmed) {
        // 流水核對或差異已開啟時重新讀取，確保設定改動亦反映於差異。
        if (isFlowReviewOpen || isRegenerationOpen) flowReview.reload();
        setIsRegenerationOpen(true);
        return;
      }
      if (!canStartGeneration(regeneration, confirmed)) return;
    }
    setIsRegenerationOpen(false);
    setAnalysisError(null);
    setAnalysisSuccess(null);
    await monthlyGeneration.start(REPORT_V2_UI_ENABLED ? { reportVersion: 2, month: selectedReportMonth } : undefined);
  }

  async function handleGenerateQuarterlyReport() {
    setAnalysisError(null);
    setAnalysisSuccess(null);
    await quarterlyGeneration.start();
  }

  async function handleDeleteMonthlyAnalysisReport(session: AnalysisSession) {
    if (!window.confirm(`是否確認刪除「${session.title}」？此操作無法復原。`)) {
      return;
    }

    setAnalysisError(null);
    setAnalysisSuccess(null);
    setReportActionError(null);
    setReportActionMessage(null);
    setDeletingMonthlyAnalysisId(session.id);

    try {
      await removeAnalysisSession(session.id);
      setReportActionMessage(`已刪除「${session.title}」。`);
    } catch (error) {
      setReportActionError(error instanceof Error ? error.message : '刪除每月資產分析失敗，請稍後再試。');
    } finally {
      setDeletingMonthlyAnalysisId(null);
    }
  }

  async function generateAndUploadPdf(report: QuarterlyReport) {
    if (!storage) {
      throw new Error('Firebase Storage 尚未設定完成，請先補上 storageBucket。');
    }

    const pdf = await createQuarterlyReportPdf(report);
    const arrayBuffer = pdf.output('arraybuffer');
    const storageRef = ref(
      storage,
      `reports/quarterly/${sanitizeQuarterStorageKey(report.quarter)}.pdf`,
    );

    await uploadBytes(storageRef, new Uint8Array(arrayBuffer), {
      contentType: 'application/pdf',
      customMetadata: {
        quarter: report.quarter,
        generatedAt: report.generatedAt,
      },
    });

    const downloadUrl = await getDownloadURL(storageRef);
    await updateQuarterlyReportPdfUrl(report.id, downloadUrl);
    return downloadUrl;
  }

  async function handleGeneratePdf(report: QuarterlyReport) {
    setGeneratingReportId(report.id);
    setReportActionMessage(null);
    setReportActionError(null);

    try {
      await generateAndUploadPdf(report);
      setReportActionMessage(`${report.quarter} PDF 已生成。`);
    } catch (nextError) {
      setReportActionError(getQuarterlyReportsErrorMessage(nextError));
    } finally {
      setGeneratingReportId(null);
    }
  }

  async function handleDeleteQuarterlyReport(report: QuarterlyReport) {
    if (!window.confirm(`是否確認刪除「${report.quarter}」季度報告？此操作無法復原。`)) {
      return;
    }

    const nextReports = reports.filter((entry) => entry.id !== report.id);

    setReportActionMessage(null);
    setReportActionError(null);
    setDeletingQuarterlyReportId(report.id);
    setReports(nextReports);
    setSelectedReportId((current) =>
      current === report.id ? nextReports[0]?.id ?? null : current,
    );

    try {
      await deleteQuarterlyReport(report.id);
      setReportActionMessage(`已刪除「${report.quarter}」。`);
    } catch (nextError) {
      setReports((current) =>
        current.some((entry) => entry.id === report.id) ? current : [report, ...current],
      );
      setSelectedReportId((current) => current ?? report.id);
      setReportActionError(getQuarterlyReportsErrorMessage(nextError));
    } finally {
      setDeletingQuarterlyReportId(null);
    }
  }

  const latestMonthlyAnalysis = currentMonthAnalysis ?? monthlyAnalysisSessions[0] ?? null;
  const selectedMonthlyAnalysisForResponse =
    monthlyAnalysisSessions.find((session) => session.id === selectedMonthlyAnalysisId) ??
    latestMonthlyAnalysis;
  const currentResponse = isMonthlyTab
    ? selectedMonthlyAnalysisForResponse?.result ?? null
    : selectedReport?.report ?? null;

  function handleCopyCurrentResponse() {
    if (!currentResponse) {
      return;
    }

    void navigator.clipboard.writeText(
      REPORT_V2_UI_ENABLED && isMonthlyTab && selectedMonthlyAnalysisForResponse
        ? buildMonthlyCopyText(selectedMonthlyAnalysisForResponse, displayCurrency)
        : currentResponse,
    );
    setAnalysisSuccess('已複製目前內容。');
  }

  const monthlyStatusText = REPORT_V2_UI_ENABLED
    ? '新版月報會另存新版本，原有月報保留不變。'
    : hasCurrentMonthAnalysis
    ? '本月月報已生成，可隨時重新生成。' : '可隨時生成上一個完整月份嘅月報。';
  const quarterlyStatusText = currentQuarterReport
    ? '本季季報已生成，可隨時重新生成。' : '可隨時生成上一個完整季度嘅季報。';

  return (
    <div className="page-stack analysis-page">
      <section className="card analysis-action-panel">
        <div className="analysis-tab-grid" role="tablist" aria-label="報告類型">
          {reportTabOptions.map((option) => {
            const isActive = selectedTab === option.value;

            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={isActive ? 'analysis-tab-card active' : 'analysis-tab-card'}
                onClick={() => setSelectedTab(option.value)}
              >
                <strong>{option.label}</strong>
              </button>
            );
          })}
        </div>

        {REPORT_V2_UI_ENABLED && isMonthlyTab ? (
          <div className="report-v2-controls">
            <label className="form-field">
              <span>報告月份</span>
              <select value={selectedReportMonth} onChange={(event) => { setReportMonth(event.target.value); setIsRegenerationOpen(false); }} disabled={generatingPeriodicReport !== null}>
                {listCompletedReportMonths(currentTime).map((month) => <option key={month.value} value={month.value}>{month.label}</option>)}
              </select>
            </label>
            <button className="button button-secondary" type="button" aria-expanded={isFlowReviewOpen} onClick={() => setIsFlowReviewOpen((open) => !open)}>
              {isFlowReviewOpen ? '收起流水核對' : '核對資金流水'}
            </button>
            <button className="button button-secondary" type="button" aria-expanded={isSettingsOpen} onClick={() => setIsSettingsOpen((open) => !open)}>
              {isSettingsOpen ? '收起設定' : '基準及交易檢討設定'}
            </button>
          </div>
        ) : null}

        <div className="analysis-generate-strip">
          <p className="status-message">
            {isMonthlyTab ? monthlyStatusText : quarterlyStatusText}
          </p>
          {isMonthlyTab ? (
            <button
              className="button button-primary"
              type="button"
              onClick={() => void handleGenerateMonthlyAnalysisReport()}
              disabled={generatingPeriodicReport !== null || (REPORT_V2_UI_ENABLED && (regeneration.status === 'unknown' || reportSettings.saving))}
            >
              {generatingPeriodicReport === 'monthly'
                ? '生成中...'
                : hasCurrentMonthAnalysis && !REPORT_V2_UI_ENABLED
                  ? '重新生成月報'
                  : savedReport && REPORT_V2_UI_ENABLED ? '重新生成（先看差異）' : '生成月報'}
            </button>
          ) : (
            <button
              className="button button-primary"
              type="button"
              onClick={() => void handleGenerateQuarterlyReport()}
              disabled={generatingPeriodicReport !== null}
            >
              {generatingPeriodicReport === 'quarterly'
                ? '生成中...'
                : currentQuarterReport
                  ? '重新生成季報'
                  : '生成季報'}
            </button>
          )}
        </div>
      </section>

      <StatusMessages
        errors={[
          assetsError,
          snapshotHashError,
          analysisSessionsError,
          analysisThreadsError,
          analysisSettingsError,
          analysisError,
          reportsError,
          reportActionError,
        ]}
        successes={[analysisSuccess, reportActionMessage]}
      />
      {enrichmentWarning ? (
        <p className="status-message status-message-warning">{enrichmentWarning}</p>
      ) : null}
      {assetsStatus === 'loading' && isMonthlyTab ? (
        <p className="status-message">同步中</p>
      ) : null}
      {isEmpty && isMonthlyTab ? <p className="status-message">尚未有可分析資產</p> : null}

      {REPORT_V2_UI_ENABLED && isMonthlyTab && regeneration.status === 'unknown' ? (
        <div className="report-v2-gate" role="status">
          <p className="status-message">{regeneration.error ? '未能讀取已保存的月報，無法確定有沒有舊版，暫不可生成。' : '正在讀取已保存的月報……'}</p>
          {regeneration.error ? <button className="button button-secondary" type="button" onClick={retryAnalysisSessions}>重新讀取已保存月報</button> : null}
        </div>
      ) : null}
      {REPORT_V2_UI_ENABLED && isMonthlyTab && isRegenerationOpen && savedReport ? (
        <RegenerationPreview label={savedReport.reportFactsPayload!.v2!.period.label} changes={regeneration.status === 'ready' ? regeneration.changes : null}
          error={regeneration.status === 'failed' ? regeneration.error : null} busy={generatingPeriodicReport !== null || regeneration.status === 'loading' || reportSettings.saving}
          onRetry={flowReview.reload} onCancel={() => setIsRegenerationOpen(false)} onConfirm={() => void handleGenerateMonthlyAnalysisReport(true)} />
      ) : null}
      {REPORT_V2_UI_ENABLED && isMonthlyTab && isFlowReviewOpen ? (
        <MonthlyFlowReviewPanel view={flowReview.view} busy={flowReview.busy} error={flowReview.error} onReload={flowReview.reload} onChange={flowReview.change} />
      ) : null}
      {REPORT_V2_UI_ENABLED && isMonthlyTab && isSettingsOpen ? (
        <ReportSettingsPanel view={reportSettings.view} busy={reportSettings.busy} error={reportSettings.error} onReload={reportSettings.reload}
          onChange={(next) => { setIsRegenerationOpen(false); reportSettings.change(next); }} />
      ) : null}

      <div id="stored-reports">
        {isMonthlyTab ? (
          <MonthlyReportPanel
          monthlyAnalysisSessions={monthlyAnalysisSessions}
          selectedMonthlyAnalysisId={selectedMonthlyAnalysisId}
          displayCurrency={displayCurrency}
          reportV2Enabled={REPORT_V2_UI_ENABLED}
          canGenerateCurrentMonthAnalysis={canGenerateCurrentMonthAnalysis}
          deletingMonthlyAnalysisId={deletingMonthlyAnalysisId}
          onDeleteMonthlyAnalysisReport={(session) => void handleDeleteMonthlyAnalysisReport(session)}
          onSelectedMonthlyAnalysisIdChange={setSelectedMonthlyAnalysisId}
          onCopyReport={handleCopyCurrentResponse}
          formatGeneratedAt={formatGeneratedAt}
          getAnalysisModelLabel={getAnalysisModelLabel}
          />
        ) : (
          <QuarterlyReportPanel
          reports={reports}
          reportsStatus={reportsStatus}
          selectedReport={selectedReport}
          selectedReportId={selectedReportId}
          selectedSections={selectedSections}
          displayCurrency={displayCurrency}
          generatingReportId={generatingReportId}
          deletingReportId={deletingQuarterlyReportId}
          selectedQuarterlyReportThreadExists={Boolean(selectedQuarterlyReportThread)}
          selectedQuarterlyThreadTurnsStatus={selectedQuarterlyThreadTurnsStatus}
          quarterlyActiveConversationTurns={quarterlyActiveConversationTurns}
          followUpQuestion={followUpQuestion}
          isAnalyzing={isAnalyzing}
          canGenerateCurrentQuarterReport={canGenerateCurrentQuarterReport}
          onGeneratePdf={(report) => void handleGeneratePdf(report)}
          onDeleteReport={(report) => void handleDeleteQuarterlyReport(report)}
          onRegenerateFullReport={() => void handleGenerateQuarterlyReport()}
          onSelectedReportIdChange={setSelectedReportId}
          onCopyReport={handleCopyCurrentResponse}
          onFollowUpQuestionChange={setFollowUpQuestion}
          onQuarterlyReportFollowUp={() => void handleQuarterlyReportFollowUp()}
          formatGeneratedAt={formatGeneratedAt}
          formatAnalysisTime={formatAnalysisTime}
          getAnalysisModelLabel={getAnalysisModelLabel}
          />
        )}
      </div>
    </div>
  );
}
