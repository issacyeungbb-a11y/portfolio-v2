import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../../src/styles/global.css';
import './preview.css';
import { MonthlyFlowReviewPanel } from '../../src/components/analysis/MonthlyFlowReviewPanel';
import { ReportSettingsPanel } from '../../src/components/analysis/ReportSettingsPanel';
import { MonthlyReportPanel } from '../../src/components/analysis/MonthlyReportPanel';
import { MonthlyReportV2Details, MonthlyReportV2Summary } from '../../src/components/analysis/MonthlyReportV2View';
import { RegenerationPreview } from '../../src/components/analysis/RegenerationPreview';
import { buildChanges } from '../../src/lib/reportV2/revisionDiff.js';
import { canStartGeneration, regenerationGate } from '../../src/lib/reportV2/regeneration.js';
import { QuarterlyReportPanel } from '../../src/components/analysis/QuarterlyReportPanel';
import { CurrencyToggle } from '../../src/components/ui/CurrencyToggle';
import type { FlowReviewChange } from '../../src/hooks/useMonthlyFlowReview';
import { buildMonthlyCopyText } from '../../src/lib/portfolio/monthlyReportCopy';
import { buildDataOnlyReport } from '../../src/lib/reportV2/dataOnly.js';
import { attachPhase4, EMPTY_RESEARCH_SETTINGS } from '../../src/lib/reportV2/phase4.js';
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import { applyFlowAnnotations } from '../../src/lib/reportV2/flows.js';
import { describeReason } from '../../src/lib/reportV2/present.js';
import { evidenceOf, markInvalidated } from '../../src/lib/reportV2/review.js';
import { midnightReasonText, type StateAction } from '../../src/lib/reportV2/midnight.js';
import { buildTradeExecution, describeExecution } from '../../src/lib/portfolio/tradeExecution.js';
import { TradeExecutionFields } from '../../src/components/transactions/TradeExecutionFields';
import { verifiedPublicCode } from '../../server/publicListing.js';
import { buildPublicSearchQuery, describeSecurities, mentionedSymbols, selectSearchSecurities } from '../../server/searchPrivacy.js';
import type { AnalysisSession, DisplayCurrency } from '../../src/types/portfolio';
import type { FlowAnnotation, FlowReviewHistoryEntry, MonthlyFactsInput, MonthlyFlowReview, ReportFactsV2 } from '../../src/types/reportV2';
import { caseA, caseAMorning, caseAUnverified, caseB, incompleteScenario, listed, normalScenario, reviewScenario, transitScenario } from './scenarios';
import { alignedDecisionScenario, attributionScenario, caseC, caseD, decisionScenario } from './phase2Scenarios';
import { debtOnlyScenario, overlapScenario, riskScenario, stressScenario } from './phase3Scenarios';
import { conflictDemo, missingPriceDemos, phase4Demos, regenerationDemo } from './phase4Scenarios';
import { applySettingsChange, demoSettingsView } from './settingsDemo';
import { demoTrades, demoTradesWithoutTime, midnightDemo } from './midnightScenario';
import { legacySession, quarterlyReport, v2Session } from './sessions';

type Tab = 'reports' | 'regenerate' | 'review' | 'settings' | 'quarterly' | 'privacy' | 'midnight' | 'custom';
const tabs: Array<{ value: Tab; label: string }> = [
  { value: 'reports', label: '月報畫面' },
  { value: 'regenerate', label: '重新生成預覽' },
  { value: 'review', label: '流水核對示範' },
  { value: 'settings', label: '基準、交易及風險設定' },
  { value: 'quarterly', label: '季報幣別修正' },
  { value: 'privacy', label: '外部搜尋私隱' },
  { value: 'midnight', label: '零時估值模擬' },
  { value: 'custom', label: '自訂驗收個案' },
];
const formatTime = (value: string) => value ? new Intl.DateTimeFormat('zh-HK', { timeZone: 'Asia/Hong_Kong', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '尚未生成';
const label = (text: string) => (session: AnalysisSession): AnalysisSession => ({ ...session, title: `${session.title}｜${text}` });
const nothing = () => undefined;

// 在原有模擬個案上附加事前計劃，不改動其買賣、價格或損益。
function decisionDemo() {
  const input = caseC();
  input.rationales = [{
    tradeId: 'demo-c-buy', planTicker: 'DEMO-A', planSide: 'buy', recordedAt: '2026-11-03T08:00:00+08:00',
    reason: '示範增持計劃', invalidation: '若毛利率跌破原定條件，重新檢討。',
    assessment: { currency: 'HKD', metric: '毛利率（%）', actual: '32', required: '30', comparison: 'gte',
      fair: '90', future: '150', years: '4', hurdle: '12', maxPercent: '15', limit: '80' },
  }];
  const facts = attachPhase4(buildMonthlyFactsV2(input), { raw: [], attempts: [], previous: null, settings: EMPTY_RESEARCH_SETTINGS });
  return v2Session('case-c', input, 1, undefined, facts);
}

const initialSessions: AnalysisSession[] = [
  label('資料齊全')(v2Session('normal', normalScenario(), 1)),
  label('資料不全')(v2Session('incomplete', incompleteScenario(), 1)),
  label('個案甲')(v2Session('case-a', caseA(), 1)),
  label('個案甲（早上六時快照）')(v2Session('case-a-morning', caseAMorning(), 2)),
  label('個案甲（流水未核實）')(v2Session('case-a-unverified', caseAUnverified(), 3)),
  label('個案乙')(v2Session('case-b', caseB(), 1)),
  label('轉帳途中跨月')(v2Session('transit', transitScenario(), 1)),
  label('個案丙・當月決策評估')(decisionDemo()),
  label('個案丁')(v2Session('case-d', caseD(), 1)),
  label('歸因、基準及交易檢討')(v2Session('decisions', decisionScenario(), 1)),
  label('比較基準（收市日一致）')(v2Session('decisions-aligned', alignedDecisionScenario(), 2)),
  label('有歸因但缺基準數據')(v2Session('no-benchmark', attributionScenario(), 1)),
  label('穿透風險綜合示範')(v2Session('risk', riskScenario(), 1)),
  label('驗收16 主題重疊')(v2Session('case-16', overlapScenario(), 2)),
  label('驗收17 壓力測試')(v2Session('case-17', stressScenario(), 3)),
  label('驗收18 只有借款')(v2Session('case-18', debtOnlyScenario(), 4)),
  ...[...phase4Demos(), conflictDemo(), ...missingPriceDemos()].map((entry) => label(entry.label)(v2Session(entry.id, entry.input, entry.revision, buildDataOnlyReport(entry.facts, entry.facts.narrative ?? undefined), entry.facts))),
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

/** 重新生成示範：補錄遲到入金後，先列差異，確認後才另存第 2 版。 */
function Regenerate({ currency }: { currency: DisplayCurrency }) {
  const [stage, setStage] = useState<'saved' | 'preview' | 'done'>('saved');
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [review, setReview] = useState<{ error: string | null }>({ error: null });
  const { first, late, saved, current } = useMemo(() => {
    const [original] = phase4Demos();
    const revised = regenerationDemo();
    const session = (demo: typeof original, revision: number, text: string) => label(text)(v2Session(`regenerate-${revision}`, demo.input, revision, '', demo.facts));
    return { first: session(original, 1, '原有版本'), late: session({ ...revised, facts: { ...revised.facts, changes: buildChanges('regenerate-1', { ...original.facts, revision: 1 }, revised.facts) } }, 2, '補錄及更改門檻後'), saved: { id: 'regenerate-1', facts: { ...original.facts, revision: 1 } }, current: buildMonthlyFactsV2(revised.input) };
  }, []);
  const read = () => setReview({ error: simulateFailure ? '模擬：未能讀取最新資料。' : null });
  // 與分析頁共用同一把關。
  const gate = regenerationGate({ sessions: { status: 'ready', error: null }, saved, month: current.period.monthKey, open: stage === 'preview', review: { view: review.error ? null : { monthKey: current.period.monthKey, facts: current }, busy: false, error: review.error } });
  const sessions = stage === 'done' ? [late, first] : [first];
  const [selected, setSelected] = useState(first.id);
  return (
    <>
      <section className="card">
        <h2>重新生成月報</h2>
        <p className="table-hint">示範情況：第 1 版保存後，補錄了 11 月 25 日一筆 3,000 港元入金，並把人工智能曝險的門檻由 40% 改為 45%。</p>
        {stage === 'done' ? <p className="status-message" role="status">已另存第 2 版，第 1 版仍保留，可在歷史月報查閱。</p> : null}
        <button className="button button-primary" type="button" disabled={stage !== 'saved'} onClick={() => { read(); setStage('preview'); }}>重新生成（先看差異）</button>
        <label><input type="checkbox" checked={simulateFailure} disabled={stage === 'done'} onChange={(event) => setSimulateFailure(event.target.checked)} /> 模擬差異讀取失敗（取消勾選後按「重新讀取差異」即恢復）</label>
      </section>
      {stage === 'preview' ? <RegenerationPreview label={first.reportFactsPayload!.v2!.period.label} changes={gate.status === 'ready' ? gate.changes : null} error={gate.status === 'failed' ? gate.error : null} busy={false}
        onRetry={read} onCancel={() => setStage('saved')} onConfirm={() => { if (!canStartGeneration(gate, true)) return; setStage('done'); setSelected(late.id); }} /> : null}
      <MonthlyReportPanel reportV2Enabled monthlyAnalysisSessions={sessions} selectedMonthlyAnalysisId={selected} displayCurrency={currency} canGenerateCurrentMonthAnalysis deletingMonthlyAnalysisId={null}
        onDeleteMonthlyAnalysisReport={nothing} onSelectedMonthlyAnalysisIdChange={setSelected} onCopyReport={nothing} formatGeneratedAt={formatTime} getAnalysisModelLabel={(model) => model} />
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

/** 設定示範：套用與正式流程相同的規則，只保存在本頁記憶體。 */
function Settings({ currency }: { currency: DisplayCurrency }) {
  const [view, setView] = useState(demoSettingsView);
  const [error, setError] = useState<string | null>(null);
  const facts = useMemo(() => buildMonthlyFactsV2({
    ...decisionScenario(), policies: view.policy.policies, switchLinks: view.decisions.switchLinks, rationales: view.decisions.rationales, risk: { ...view.risk, aiLayers: [] },
  }), [view]);
  return (
    <>
      <ReportSettingsPanel view={view} busy={false} error={error} onReload={nothing} onChange={(change) => {
        try { setView(applySettingsChange(view, change, Date.now())); setError(null); }
        catch (reason) { setError(reason instanceof Error ? reason.message : '設定無效。'); }
      }} />
      <section className="card"><h2>模擬月報的即時結果</h2>
        <p className="table-hint">新政策、警戒線及防守政策由今日或之後才生效，因此不會改變這份 2026 年 11 月的模擬月報；主題分類、基金成分及情境會即時反映。</p>
        <MonthlyReportV2Summary facts={facts} displayCurrency={currency} /><MonthlyReportV2Details facts={facts} displayCurrency={currency} />
      </section>
    </>
  );
}

const demoHoldings = [
  { symbol: 'DEMO-US', name: 'Demo US Holdings', assetType: 'stock', ...listed('DEMO-US') },
  { symbol: 'DEMO-HK', name: '青松教育儲備（富途帳戶 300 股 成本 21.6 元）', assetType: 'stock', ...listed('DEMO-HK') },
  { symbol: 'DEMO-ETF', name: 'Demo Index Fund', assetType: 'etf', ...listed('DEMO-ETF') },
  { symbol: 'DEMO-JP', name: 'Demo Japan Industries', assetType: 'stock', ...listed('DEMO-JP') },
  { symbol: 'DEMO-OWN', name: '自行輸入的代號，價格由人手填寫', assetType: 'stock', priceSourceName: 'manual' },
  { symbol: 'DEMO-COIN', name: '示範加密貨幣', assetType: 'crypto' },
  { symbol: 'CASH', name: '示範現金', assetType: 'cash' },
];

/** 直接使用正式流程的篩選函數；只在瀏覽器內運算，不會進行任何搜尋。 */
function Privacy() {
  const [question, setQuestion] = useState('我個仔叫小松。我在富途用八萬元買了 321 股 DEMO-US，成本 12.5 美元，2026 年第三季業績如何？聯儲局減息有何影響？');
  const query = buildPublicSearchQuery({ question, assets: demoHoldings, mentioned: mentionedSymbols(question, demoHoldings.map((holding) => holding.symbol)) });
  return (
    <section className="card preview-case">
      <h2>外部搜尋私隱</h2>
      <p className="table-hint">本頁只顯示篩選結果，不會進行搜尋。新舊月報、季報及季報追問共用同一套規則。</p>
      <h3>月報及季報：模擬持倉（由大至小）</h3>
      <ul className="report-v2-limitations">{demoHoldings.map((holding) => <li key={holding.symbol}>{holding.symbol}｜{holding.name}｜{verifiedPublicCode(holding) ? '代號已核實' : '不可送出'}</li>)}</ul>
      <p>實際送出：<strong data-testid="search-targets">{describeSecurities(selectSearchSecurities(demoHoldings)) || '沒有'}</strong></p>
      <h3>季報追問</h3>
      <label className="form-field"><span>輸入任何問題試驗</span><textarea value={question} rows={4} onChange={(event) => setQuestion(event.target.value)} /></label>
      <p>實際送出的主題：<strong data-testid="search-question">{query.topics.join('、')}</strong></p>
      <p>實際送出的季度：<strong data-testid="search-period">{query.period || '沒有'}</strong></p>
      <p>實際送出的代號：<strong data-testid="search-question-codes">{describeSecurities(query.securities) || '沒有'}</strong></p>
      <p className="table-hint">查詢由固定主題重新組成，使用者原句、季報內文及金額一律不送出。</p>
    </section>
  );
}

const actionText: Record<StateAction, string> = { kept: '已正確反映，不變', added: '快照沒有，補上', reversed: '零時後發生，扣除', ignored: '零時後發生，快照亦沒有', unresolved: '未能判斷，留空' };
const percent = (value: string | null) => (value === null ? '留空' : `${Number(value) >= 0 ? '+' : ''}${(Number(value) * 100).toFixed(4)}%`);
const hkd = (value: string | null | undefined) => (value === null || value === undefined ? '留空' : `HKD ${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

function ExecutionDemo() {
  const [draft, setDraft] = useState({ localTime: '2026-11-30T10:59:59', timeZone: 'America/New_York', source: '示範成交單' });
  let result: string;
  try {
    const execution = buildTradeExecution({ ...draft, date: '2026-11-30' });
    result = execution ? `${describeExecution(execution)}｜保存為 ${execution.at}` : '沒有填寫：不保存任何成交資料，維持不詳。';
  } catch (reason) { result = reason instanceof Error ? reason.message : '成交資料無效。'; }
  return (
    <>
      <h3>買賣紀錄的選填欄位（交易日期為 2026-11-30）</h3>
      <div className="asset-form-grid"><TradeExecutionFields draft={draft} disabled={false} onChange={(field, value) => setDraft((current) => ({ ...current, [field]: value }))} /></div>
      <p data-testid="execution-result">{result.split(/(\d{4}-\d{2}-\d{2}T[^ ]+)/).map((part, i) =>
        i % 2 ? <span key={i} style={{ whiteSpace: 'nowrap' }}>{part}</span> : part)}</p>
    </>
  );
}

function Midnight() {
  const [timed, setTimed] = useState(true);
  const [positive, setPositive] = useState(false);
  const demo = useMemo(() => midnightDemo({ trades: timed ? demoTrades() : demoTradesWithoutTime(), debtStoredPositive: positive }), [timed, positive]);
  const [morning, rebuilt] = useMemo(() => [buildMonthlyFactsV2(demo.before), buildMonthlyFactsV2(demo.after)], [demo]);
  const before = new Map(demo.before.closing!.holdings.map((row) => [row.assetId, row]));
  const cell = (row: { assetType: string; quantity: unknown; price: unknown } | undefined) =>
    !row ? '沒有' : row.quantity === null || row.price === null ? '留空' : row.assetType === 'cash' ? String(row.price) : `${row.quantity} × ${row.price}`;
  return (
    <section className="card preview-case">
      <h2>零時估值隔離模擬</h2>
      <p className="table-hint">由早上六時快照及事件紀錄，還原 2026 年 12 月 1 日零時的數量、現金、負債、價格及匯率。全部資料均為虛構；此功能未接入排程、資料庫或正式報告。</p>
      <label><input type="checkbox" checked={timed} onChange={(event) => setTimed(event.target.checked)} /> 凌晨買入已填寫成交時間</label>
      <label><input type="checkbox" checked={positive} onChange={(event) => setPositive(event.target.checked)} /> 六時快照的融資以正數保存（標明為負債）</label>
      <h3>期末結果</h3>
      <ul className="report-v2-limitations">
        <li>六時快照淨資產：<strong data-testid="morning-net">{hkd(morning.balances.closing?.netAssetsHKD)}</strong></li>
        <li>零時淨資產：<strong data-testid="midnight-net">{demo.usable ? hkd(rebuilt.balances.closing?.netAssetsHKD) : '留空'}</strong></li>
        <li>正式自然月回報（只用六時快照）：<strong data-testid="morning-formal">{percent(morning.performance.formalMonth.value)}</strong></li>
        <li>正式自然月回報（零時估值）：<strong data-testid="midnight-formal">{percent(rebuilt.performance.formalMonth.value)}</strong></li>
      </ul>
      <h3>持倉、現金及負債</h3>
      <div className="preview-scroll"><table className="report-holdings-table"><thead><tr><th>項目</th><th>六時快照</th><th>零時還原</th><th>價格依據</th></tr></thead><tbody>
        {demo.closing.snapshot.holdings.map((row) => (
          <tr key={row.assetId}><td>{row.name}</td><td>{cell(before.get(row.assetId))}</td><td>{cell(row)}</td>
            <td>{row.priceEvidence ? `${row.priceEvidence.basis === 'last_close' ? '最近收市' : '截止前最後成交'}｜${row.priceAsOf}` : '不適用'}</td></tr>))}
        {Object.entries(demo.closing.snapshot.fxRates ?? {}).filter(([code]) => code !== 'HKD').map(([code, rate]) => (
          <tr key={code}><td>{code} 匯率</td><td>{String(demo.before.closing!.fxRates?.[code])}</td><td>{String(rate)}</td><td>{demo.closing.snapshot.fxAsOf?.[code]}</td></tr>))}
      </tbody></table></div>
      <h3>逐項事件</h3>
      <ul className="report-v2-limitations" data-testid="midnight-trace">
        {demo.closing.trace.map((entry) => <li key={entry.id}>{entry.label}（{entry.id}）：{actionText[entry.action]}{entry.reason ? `｜${midnightReasonText[entry.reason]}` : ''}</li>)}
      </ul>
      <ExecutionDemo />
    </section>
  );
}

function Quarterly({ currency }: { currency: DisplayCurrency }) {
  const reports = useMemo(() => [
    quarterlyReport('q3', '2026年Q3（已保存匯率）', normalScenario(), true, ['2026-07-01', '2026-10-01']),
    quarterlyReport('q2', '2026年Q2（沒有保存匯率）', normalScenario(), false, ['2026-04-01', '2026-07-01']),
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

const templates = { 風險綜合: riskScenario, 驗收16: overlapScenario, 驗收17: stressScenario, 驗收18: debtOnlyScenario, 個案丙: caseC, 個案丁: caseD, 交易檢討: decisionScenario, 個案甲: caseAUnverified, 個案乙: () => ({ ...caseB(), confirmations: [] }), 資料齊全: () => ({ ...normalScenario(), confirmations: [] }), 轉帳途中: transitScenario, 資料不全: incompleteScenario };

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
        <p className="table-hint">第五階段驗收用：首頁及十二區塊（包含第一至四階段全部內容）。全部資料均為虛構；本頁沒有連接任何資料庫、排程、模型或外部服務。</p>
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
      {tab === 'reports' ? <Reports currency={currency} /> : tab === 'regenerate' ? <Regenerate currency={currency} /> : tab === 'review' ? <Review currency={currency} />
        : tab === 'settings' ? <Settings currency={currency} /> : tab === 'quarterly' ? <Quarterly currency={currency} /> : tab === 'privacy' ? <Privacy /> : tab === 'midnight' ? <Midnight /> : <Custom currency={currency} />}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
