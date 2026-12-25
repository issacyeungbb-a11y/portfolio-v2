import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../../src/styles/global.css';
import './preview.css';
import { MonthlyFlowReviewPanel } from '../../src/components/analysis/MonthlyFlowReviewPanel';
import { MonthlyReportPanel } from '../../src/components/analysis/MonthlyReportPanel';
import { MonthlyReportV2Details, MonthlyReportV2Summary } from '../../src/components/analysis/MonthlyReportV2View';
import { QuarterlyReportPanel } from '../../src/components/analysis/QuarterlyReportPanel';
import { CurrencyToggle } from '../../src/components/ui/CurrencyToggle';
import type { FlowReviewChange } from '../../src/hooks/useMonthlyFlowReview';
import { buildMonthlyCopyText } from '../../src/lib/portfolio/monthlyReportCopy';
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import { applyFlowAnnotations } from '../../src/lib/reportV2/flows.js';
import { describeReason } from '../../src/lib/reportV2/present.js';
import { evidenceOf, markInvalidated } from '../../src/lib/reportV2/review.js';
import { describeSecurities, sanitizeSearchQuestion, selectSearchSecurities } from '../../server/searchPrivacy.js';
import type { AnalysisSession, DisplayCurrency } from '../../src/types/portfolio';
import type { FlowAnnotation, FlowReviewHistoryEntry, MonthlyFactsInput, MonthlyFlowReview, ReportFactsV2 } from '../../src/types/reportV2';
import { caseA, caseAMorning, caseAUnverified, caseB, incompleteScenario, normalScenario, reviewScenario, transitScenario } from './scenarios';
import { legacySession, quarterlyReport, v2Session } from './sessions';

type Tab = 'reports' | 'review' | 'quarterly' | 'privacy' | 'custom';
const tabs: Array<{ value: Tab; label: string }> = [
  { value: 'reports', label: '月報畫面' },
  { value: 'review', label: '流水核對示範' },
  { value: 'quarterly', label: '季報幣別修正' },
  { value: 'privacy', label: '外部搜尋私隱' },
  { value: 'custom', label: '自訂驗收個案' },
];
const formatTime = (value: string) => value ? new Intl.DateTimeFormat('zh-HK', { timeZone: 'Asia/Hong_Kong', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '尚未生成';
const label = (text: string) => (session: AnalysisSession): AnalysisSession => ({ ...session, title: `${session.title}｜${text}` });
const nothing = () => undefined;

const initialSessions: AnalysisSession[] = [
  label('資料齊全')(v2Session('normal', normalScenario(), 1)),
  label('資料不全')(v2Session('incomplete', incompleteScenario(), 1)),
  label('個案甲')(v2Session('case-a', caseA(), 1)),
  label('個案甲（早上六時快照）')(v2Session('case-a-morning', caseAMorning(), 2)),
  label('個案甲（流水未核實）')(v2Session('case-a-unverified', caseAUnverified(), 3)),
  label('個案乙')(v2Session('case-b', caseB(), 1)),
  label('轉帳途中跨月')(v2Session('transit', transitScenario(), 1)),
  label('舊版月報')(legacySession('legacy', normalScenario())),
];

async function copy(text: string, onDone: (message: string) => void) {
  try { await navigator.clipboard.writeText(text); onDone('已複製。內容亦顯示於下方，可與畫面逐項比對。'); }
  catch { onDone('瀏覽器不容許自動複製，請從下方選取內容。'); }
}

function Reports({ currency }: { currency: DisplayCurrency }) {
  const [sessions, setSessions] = useState(initialSessions);
  const [selected, setSelected] = useState(initialSessions[0].id);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState('');
  const current = sessions.find((session) => session.id === selected) ?? sessions[0];
  return (
    <>
      {message ? <p className="status-message" role="status">{message}</p> : null}
      {copied ? <section className="card"><h2>複製內容</h2><pre className="preview-output" data-testid="copied">{copied}</pre></section> : null}
      <MonthlyReportPanel
        reportV2Enabled monthlyAnalysisSessions={sessions} selectedMonthlyAnalysisId={current?.id ?? null} displayCurrency={currency}
        canGenerateCurrentMonthAnalysis deletingMonthlyAnalysisId={null}
        onDeleteMonthlyAnalysisReport={(session) => { setSessions((all) => all.filter((entry) => entry.id !== session.id)); setMessage('已從本頁移除（重新整理即可還原）。'); }}
        onSelectedMonthlyAnalysisIdChange={(id) => { setSelected(id); setCopied(''); setMessage(''); }}
        onCopyReport={() => { const text = buildMonthlyCopyText(current, currency); setCopied(text); void copy(text, setMessage); }}
        formatGeneratedAt={formatTime} getAnalysisModelLabel={(model) => model}
      />
    </>
  );
}

const SAVED_USD_RATE = 7.783;
const CORRECTED_USD_RATE = 7.7;

function Review({ currency }: { currency: DisplayCurrency }) {
  const [usdRate, setUsdRate] = useState(SAVED_USD_RATE);
  const base = useMemo<MonthlyFactsInput>(() => reviewScenario(usdRate), [usdRate]);
  const [review, setReview] = useState<MonthlyFlowReview>({ monthKey: base.monthKey, version: 0, annotations: {}, confirmations: [] });
  const [history, setHistory] = useState<FlowReviewHistoryEntry[]>([]);
  const calculate = (input: MonthlyFactsInput, state: MonthlyFlowReview) =>
    buildMonthlyFactsV2({ ...input, cashFlows: applyFlowAnnotations(input.cashFlows, state.annotations), confirmations: state.confirmations });
  const cashFlows = applyFlowAnnotations(base.cashFlows, review.annotations);
  const facts = calculate(base, review);
  const now = () => new Date().toISOString();
  const save = (next: MonthlyFlowReview, detail: Omit<FlowReviewHistoryEntry, 'version' | 'at'>) => {
    setReview(next);
    setHistory((entries) => [{ version: next.version, at: now(), ...detail }, ...entries]);
  };
  const change = (next: FlowReviewChange) => {
    const annotations = { ...review.annotations };
    if (next.action === 'annotate') {
      annotations[next.recordId] = Object.fromEntries(Object.entries(next.annotation).filter(([, value]) => value)) as FlowAnnotation;
    }
    const { flows } = calculate(base, { ...review, annotations });
    const { confirmations, invalidated } = markInvalidated(review.confirmations, flows, now());
    const version = review.version + 1;
    if (next.action === 'annotate') {
      return save({ ...review, version, annotations, confirmations }, { action: 'annotate', recordId: next.recordId, invalidated });
    }
    const { accountSource } = next;
    const others = confirmations.filter((entry) => entry.accountSource !== accountSource);
    const confirmation = next.action === 'confirm' ? { accountSource, digest: next.digest, confirmedAt: now(), evidence: evidenceOf(flows, accountSource) } : null;
    save({ ...review, version, confirmations: confirmation ? [...others, confirmation] : others }, { action: next.action, accountSource, confirmation, invalidated });
  };
  const changeRate = () => {
    const nextRate = usdRate === SAVED_USD_RATE ? CORRECTED_USD_RATE : SAVED_USD_RATE;
    const { confirmations, invalidated } = markInvalidated(review.confirmations, calculate(reviewScenario(nextRate), review).flows, now());
    setUsdRate(nextRate);
    if (invalidated.length) save({ ...review, version: review.version + 1, confirmations }, { action: 'invalidate', invalidated });
  };
  return (
    <>
      <section className="card">
        <h2>模擬匯率更正</h2>
        <p className="table-hint">11 月 14 日有一筆 100 美元入金，入帳匯率取自當日快照，現為 <strong data-testid="usd-rate">{usdRate}</strong>。確認流水後更改匯率，原有確認即告失效；改回原值亦須重新確認。</p>
        <button className="button button-secondary" type="button" onClick={changeRate}>
          把當日匯率改為 {usdRate === SAVED_USD_RATE ? CORRECTED_USD_RATE : SAVED_USD_RATE}
        </button>
      </section>
      <MonthlyFlowReviewPanel
        view={{ monthKey: base.monthKey, label: facts.period.label, review, facts, history,
          records: cashFlows.map((record) => ({ ...record, annotated: Boolean(review.annotations[record.id]) })) }}
        busy={false} error={null} onReload={nothing} onChange={change}
      />
      <section className="card"><h2>即時計算結果</h2><MonthlyReportV2Summary facts={facts} displayCurrency={currency} /></section>
    </>
  );
}

const demoHoldings = [
  { symbol: 'DEMO-US', name: 'Demo US Holdings', assetType: 'stock' },
  { symbol: 'DEMO-HK', name: '示範港股（富途帳戶 300 股 成本 21.6 元）', assetType: 'stock' },
  { symbol: 'DEMO-ETF', name: 'Demo Index Fund', assetType: 'etf' },
  { symbol: 'DEMO-JP', name: 'Demo Japan Industries', assetType: 'stock' },
  { symbol: 'DEMO-COIN', name: '示範加密貨幣', assetType: 'crypto' },
  { symbol: 'CASH', name: '示範現金', assetType: 'cash' },
];

/** 直接使用正式流程的篩選函數；只在瀏覽器內運算，不會進行任何搜尋。 */
function Privacy() {
  const [question, setQuestion] = useState('我在富途用八萬元買了 321 股 DEMO-US，成本 12.5 美元，最新業績如何？聯儲局 2026 年減息有何影響？');
  const kept = sanitizeSearchQuestion(question, demoHoldings.map((holding) => holding.symbol));
  return (
    <section className="card preview-case">
      <h2>外部搜尋私隱</h2>
      <p className="table-hint">本頁只顯示篩選結果，不會進行搜尋。新舊月報、季報及季報追問共用同一套規則。</p>
      <h3>月報及季報：模擬持倉（由大至小）</h3>
      <ul className="report-v2-limitations">{demoHoldings.map((holding) => <li key={holding.symbol}>{holding.symbol}｜{holding.name}</li>)}</ul>
      <p>實際送出：<strong data-testid="search-targets">{describeSecurities(selectSearchSecurities(demoHoldings)) || '沒有'}</strong></p>
      <h3>季報追問</h3>
      <label className="form-field"><span>輸入任何問題試驗</span><textarea value={question} rows={4} onChange={(event) => setQuestion(event.target.value)} /></label>
      <p>實際送出：<strong data-testid="search-question">{kept || '（全句涉及私人資料，不送出問題內容）'}</strong></p>
      <p className="table-hint">季報內文、金額及對話上下文一律不送出。</p>
    </section>
  );
}

function Quarterly({ currency }: { currency: DisplayCurrency }) {
  const reports = useMemo(() => [
    quarterlyReport('q3', '2026年Q3（已保存匯率）', normalScenario(), true),
    quarterlyReport('q2', '2026年Q2（沒有保存匯率）', normalScenario(), false),
  ], []);
  const [selected, setSelected] = useState('q3');
  const report = reports.find((entry) => entry.id === selected)!;
  return (
    <QuarterlyReportPanel
      reports={reports} reportsStatus="ready" selectedReport={report} selectedReportId={selected} selectedSections={[{ title: '【季度總結】', body: '（示範）季報正文維持原狀。' }]}
      displayCurrency={currency} generatingReportId={null} deletingReportId={null} selectedQuarterlyReportThreadExists={false}
      selectedQuarterlyThreadTurnsStatus="idle" quarterlyActiveConversationTurns={[]} followUpQuestion="" isAnalyzing={false} canGenerateCurrentQuarterReport
      onGeneratePdf={nothing} onDeleteReport={nothing} onRegenerateFullReport={nothing} onSelectedReportIdChange={setSelected} onCopyReport={nothing}
      onFollowUpQuestionChange={nothing} onQuarterlyReportFollowUp={nothing} formatGeneratedAt={formatTime} formatAnalysisTime={formatTime} getAnalysisModelLabel={(model) => model}
    />
  );
}

const templates = { 個案甲: caseAUnverified, 個案乙: () => ({ ...caseB(), confirmations: [] }), 資料齊全: () => ({ ...normalScenario(), confirmations: [] }), 轉帳途中: transitScenario, 資料不全: incompleteScenario };

function Custom({ currency }: { currency: DisplayCurrency }) {
  const [text, setText] = useState(() => JSON.stringify(caseAUnverified(), null, 2));
  const [confirmed, setConfirmed] = useState(true);
  const [facts, setFacts] = useState<ReportFactsV2 | null>(null);
  const [error, setError] = useState('');
  const calculate = () => {
    try {
      const input = JSON.parse(text) as MonthlyFactsInput;
      const first = buildMonthlyFactsV2({ ...input, confirmations: confirmed ? [] : input.confirmations ?? [] });
      setFacts(confirmed ? buildMonthlyFactsV2({ ...input, confirmations: Object.entries(first.flows.digestByAccount)
        .map(([accountSource, digest]) => ({ accountSource, digest, confirmedAt: input.generatedAt })) }) : first);
      setError('');
    } catch (nextError) {
      setFacts(null);
      setError(`未能計算：${nextError instanceof Error ? describeReason(nextError.message) : '輸入格式有誤'}`);
    }
  };
  return (
    <>
      <section className="card preview-case">
        <h2>自訂驗收個案</h2>
        <p className="table-hint">先載入範本，再修改期初、期末、匯率及流水，然後按「計算」。內容只在本頁瀏覽器內計算，不會傳送或保存。</p>
        <div className="preview-tabs">
          {Object.entries(templates).map(([name, build]) => (
            <button key={name} className="button button-secondary" type="button" onClick={() => { setText(JSON.stringify(build(), null, 2)); setFacts(null); setError(''); }}>載入{name}</button>
          ))}
        </div>
        <label className="form-field"><span>個案資料</span><textarea value={text} spellCheck={false} onChange={(event) => setText(event.target.value)} /></label>
        <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> 視為已逐一確認所有帳戶流水</label>
        <p><button className="button button-primary" type="button" onClick={calculate}>計算</button></p>
        {error ? <p className="status-message status-message-error" role="alert">{error}</p> : null}
      </section>
      {facts ? (
        <section className="card">
          <h2>計算結果</h2>
          <MonthlyReportV2Summary facts={facts} displayCurrency={currency} />
          <MonthlyReportV2Details facts={facts} displayCurrency={currency} />
        </section>
      ) : null}
    </>
  );
}

function App() {
  const [tab, setTab] = useState<Tab>('reports');
  const [currency, setCurrency] = useState<DisplayCurrency>('HKD');
  return (
    <main className="preview-shell">
      <header className="card">
        <h1>投資月報 2.0 模擬預覽</h1>
        <p className="table-hint">第一階段驗收用。全部資料均為虛構；本頁沒有連接任何資料庫、排程、模型或外部服務。</p>
        <div className="preview-bar">
          <div className="preview-tabs" role="tablist" aria-label="預覽內容">
            {tabs.map((entry) => (
              <button key={entry.value} type="button" role="tab" aria-selected={tab === entry.value}
                className={tab === entry.value ? 'button button-primary' : 'button button-secondary'} onClick={() => setTab(entry.value)}>{entry.label}</button>
            ))}
          </div>
          <CurrencyToggle value={currency} onChange={setCurrency} />
        </div>
      </header>
      {tab === 'reports' ? <Reports currency={currency} /> : tab === 'review' ? <Review currency={currency} />
        : tab === 'quarterly' ? <Quarterly currency={currency} /> : tab === 'privacy' ? <Privacy /> : <Custom currency={currency} />}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
