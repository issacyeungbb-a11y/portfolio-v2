import { useState } from 'react';
import { componentLabels, rebalanceLabels } from '../../lib/reportV2/presentPhase2.js';
import { decimal, multiply, parseDecimal, sum, toText } from '../../lib/reportV2/decimal.js';
import { hongKongDate, parseInstant, toHongKongIso } from '../../lib/reportV2/period.js';
import { formatHongKongTime, formatRatio } from '../../lib/reportV2/present.js';
import { ResearchSettingsForms } from './ResearchSettingsForms';
import { RiskSettingsForms } from './RiskSettingsForms';
import type { DecisionPlan, PolicyComponentKey, RebalanceFrequency } from '../../types/reportV2Phase2';
import type { ReportSettingsChange, ReportSettingsView } from '../../types/reportV2Settings';

interface ReportSettingsPanelProps {
  view: ReportSettingsView | null;
  busy: boolean;
  error: string | null;
  onReload: () => void;
  onChange: (change: ReportSettingsChange) => void;
}
export type FormProps = { view: ReportSettingsView; busy: boolean; onChange: (change: ReportSettingsChange) => void };

const componentKeys = Object.keys(componentLabels) as PolicyComponentKey[];
const sideText = (side: string) => (side === 'buy' ? '買入' : '賣出');
export const timeText = (value: string) => { const at = parseInstant(value); return at === null ? value : formatHongKongTime(toHongKongIso(at)); };
const tradeText = (trade: ReportSettingsView['trades'][number] | undefined) =>
  trade ? `${trade.date ?? '沒有日期'} ${sideText(trade.side)} ${trade.name ?? trade.ticker}（${trade.ticker}）${trade.quantity ?? '數量不詳'} 股` : '成交不在本月追蹤範圍';

function PolicyForm({ view, busy, onChange }: FormProps) {
  const [percent, setPercent] = useState<Partial<Record<PolicyComponentKey, string>>>({});
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [rebalance, setRebalance] = useState<RebalanceFrequency | ''>('');
  const filled = componentKeys.filter((key) => (parseDecimal(percent[key]) ?? 0n) !== 0n);
  const total = sum(filled.map((key) => parseDecimal(percent[key])!));
  return (
    <section data-settings="policy">
      <h3>政策組合</h3>
      <p className="table-hint">權重及再平衡頻率由你決定，系統不提供建議或預設值。每次儲存另立版本，舊版本保留；生效日期不可早於今日，亦不會套用於之前的月份。</p>
      {view.policy.policies.length ? (
        <ul className="report-v2-limitations">
          {[...view.policy.policies].reverse().map((policy) => (
            <li key={policy.version}>
              第 {policy.version} 版｜{policy.effectiveFrom} 起生效｜{timeText(policy.confirmedAt)} 確認｜再平衡：{rebalanceLabels[policy.rebalance]}｜
              {policy.components.map((entry) => `${componentLabels[entry.key]} ${formatRatio(String(entry.weight), {})}`).join('、')}
            </li>
          ))}
        </ul>
      ) : <p className="status-message">尚未設定，月報不會列出政策組合對照。</p>}
      <div className="flow-review-fields">
        {componentKeys.map((key) => (
          <label className="form-field" key={key}>
            <span>{componentLabels[key]}（%）</span>
            <input type="number" min="0" max="100" step="any" value={percent[key] ?? ''} disabled={busy} onChange={(event) => setPercent((current) => ({ ...current, [key]: event.target.value }))} />
          </label>
        ))}
        <label className="form-field">
          <span>再平衡頻率</span>
          <select value={rebalance} disabled={busy} onChange={(event) => setRebalance(event.target.value as RebalanceFrequency)}>
            <option value="">請選擇</option>
            {Object.entries(rebalanceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="form-field">
          <span>生效日期</span>
          <input type="date" min={hongKongDate(Date.now())} value={effectiveFrom} disabled={busy} onChange={(event) => setEffectiveFrom(event.target.value)} />
        </label>
        <button className="button button-secondary" type="button" disabled={busy || total !== decimal('100') || !rebalance || !effectiveFrom}
          onClick={() => onChange({ action: 'policy-add', policy: { effectiveFrom, rebalance: rebalance as RebalanceFrequency,
            components: filled.map((key) => ({ key, weight: toText(multiply(parseDecimal(percent[key])!, decimal('0.01'))) })) } })}>確認並儲存新版本</button>
      </div>
      <p className="table-hint" data-testid="policy-total">合計 {toText(total)}%，必須為 100%。</p>
    </section>
  );
}

function AssessmentFields({ value, update, busy, buy }: {
  value: DecisionPlan; update: (value: DecisionPlan) => void; busy: boolean; buy: boolean;
}) {
  const field = (key: keyof DecisionPlan, label: string, text = false) => (
    <label className="form-field"><span>{label}</span>
      <input value={value[key] ?? ''} maxLength={text ? 60 : 30} inputMode={text ? 'text' : 'decimal'} disabled={busy}
        onChange={event => update({ ...value, [key]: event.target.value })} />
    </label>
  );
  return (
    <details className="analysis-report-section-block" data-assessment>
      <summary>事前決策評估（選填）</summary>
      <p className="table-hint">請在成交前填寫，再把計劃連結到成交。每組可獨立填寫。只按已登記的假設評分，缺資料不會扣分。所有價位均以成交幣別計。</p>
      <div className="flow-review-fields">
        {field('currency', '成交幣別代碼', true)}
        {field('metric', '營運指標及單位', true)}
        {field('actual', '已公布的指標現值')}
        <label className="form-field"><span>支持這次操作的條件</span>
          <select disabled={busy} value={value.comparison} onChange={e => update({ ...value, comparison: e.target.value as DecisionPlan['comparison'] })}>
            <option value="gte">現值至少達到門檻</option><option value="lte">現值不高於門檻</option>
          </select>
        </label>
        {field('required', '指標門檻')}
        {field('fair', '現時每單位合理價')}
        <label className="form-field"><span>情境年期</span>
          <select disabled={busy} value={value.years} onChange={e => update({ ...value, years: e.target.value as DecisionPlan['years'] })}>
            <option value="3">三年</option><option value="4">四年</option><option value="5">五年</option>
          </select>
        </label>
        {field('future', '期末每單位情境價')}
        {field('hurdle', '最低年回報要求（%）')}
        {field('maxPercent', '單筆成交額佔月初淨資產上限（%）')}
        {field('limit', buy ? '最高買入價（未計費）' : '最低賣出價（未計費）')}
      </div>
      <p className="table-hint">未填指標或情境價時，可沿用成交前合資格的研究及其年期。賣出時會比較繼續持有的情境回報與最低要求。私人文字不交給模型。</p>
    </details>
  );
}

const blankAssessment: DecisionPlan = { currency: '', years: '3', comparison: 'gte' };

function RationaleForms({ view, busy, onChange }: FormProps) {
  const [plan, setPlan] = useState({ ticker: '', side: 'buy' as 'buy' | 'sell', reason: '', invalidation: '' });
  const [assessment, setAssessment] = useState<DecisionPlan>(blankAssessment);
  const [entry, setEntry] = useState({ tradeId: '', planId: '', reason: '', invalidation: '' });
  const { plans, rationales } = view.decisions;
  const trade = view.trades.find((item) => item.id === entry.tradeId);
  const usable = plans.filter((item) => trade && item.side === trade.side && item.ticker === trade.ticker.toUpperCase() && (!item.assessment || item.assessment.currency === trade.currency.toUpperCase()));
  return (
    <section data-settings="rationale">
      <h3>交易理由</h3>
      <p className="table-hint">在成交之前登記計劃，成交後再連結，才可證明理由在事前已存在。成交後才填寫的理由會標示為事後補記。理由及價位留在系統內。啟用正文分析時，模型只按匿名評估狀態選出覆核問題。</p>
      <div className="flow-review-fields">
        <label className="form-field"><span>計劃代號</span><input value={plan.ticker} maxLength={20} disabled={busy} onChange={(event) => setPlan({ ...plan, ticker: event.target.value })} /></label>
        <label className="form-field"><span>計劃方向</span>
          <select value={plan.side} disabled={busy} onChange={(event) => setPlan({ ...plan, side: event.target.value as 'buy' | 'sell' })}><option value="buy">買入</option><option value="sell">賣出</option></select>
        </label>
        <label className="form-field"><span>計劃理由</span><input value={plan.reason} maxLength={500} disabled={busy} onChange={(event) => setPlan({ ...plan, reason: event.target.value })} /></label>
        <label className="form-field"><span>失效條件（選填）</span><input value={plan.invalidation} maxLength={500} disabled={busy} onChange={(event) => setPlan({ ...plan, invalidation: event.target.value })} /></label>
      </div>
      <AssessmentFields value={assessment} update={setAssessment} busy={busy} buy={plan.side === 'buy'} />
      <div className="flow-review-fields">
        <button className="button button-secondary" type="button" disabled={busy || !plan.ticker.trim() || !plan.reason.trim()} onClick={() => onChange({ action: 'plan-add', ...plan, assessment })}>登記計劃</button>
      </div>
      {plans.length ? <ul className="report-v2-limitations">{[...plans].reverse().map((item) => <li key={item.id}>{timeText(item.recordedAt)} 登記｜{sideText(item.side)} {item.ticker}｜{item.reason}{item.assessment ? `｜已設定評估（${item.assessment.currency}）` : null}{item.invalidation ? `｜失效條件：${item.invalidation}` : ''}</li>)}</ul> : null}
      <div className="flow-review-fields">
        <label className="form-field"><span>成交</span>
          <select value={entry.tradeId} disabled={busy} onChange={(event) => setEntry({ ...entry, tradeId: event.target.value, planId: '' })}>
            <option value="">請選擇</option>{view.trades.map((item) => <option key={item.id} value={item.id}>{tradeText(item)}</option>)}
          </select>
        </label>
        <label className="form-field"><span>連結計劃</span>
          <select value={entry.planId} disabled={busy || !usable.length} onChange={(event) => setEntry({ ...entry, planId: event.target.value })}>
            <option value="">{usable.length ? '不連結，直接填寫' : '沒有相符的計劃'}</option>{usable.map((item) => <option key={item.id} value={item.id}>{timeText(item.recordedAt)}｜{item.reason}</option>)}
          </select>
        </label>
        {entry.planId ? null : (
          <>
            <label className="form-field"><span>補記理由</span><input value={entry.reason} maxLength={500} disabled={busy} onChange={(event) => setEntry({ ...entry, reason: event.target.value })} /></label>
            <label className="form-field"><span>補記失效條件（選填）</span><input value={entry.invalidation} maxLength={500} disabled={busy} onChange={(event) => setEntry({ ...entry, invalidation: event.target.value })} /></label>
          </>
        )}
        <button className="button button-secondary" type="button" disabled={busy || !entry.tradeId || (!entry.planId && !entry.reason.trim())}
          onClick={() => onChange(entry.planId ? { action: 'rationale-set', tradeId: entry.tradeId, planId: entry.planId } : { action: 'rationale-set', tradeId: entry.tradeId, reason: entry.reason, invalidation: entry.invalidation })}>儲存理由</button>
      </div>
      {rationales.length ? <ul className="report-v2-limitations">{rationales.map((item) => <li key={item.tradeId}>{tradeText(view.trades.find((row) => row.id === item.tradeId))}｜{item.reason}</li>)}</ul> : null}
    </section>
  );
}

function SwitchForm({ view, busy, onChange }: FormProps) {
  const [chosen, setChosen] = useState<string[]>([]);
  const { switchLinks } = view.decisions;
  const linked = new Set(switchLinks.flatMap((link) => [...link.sellTradeIds, ...link.buyTradeIds]));
  const free = view.trades.filter((trade) => !linked.has(trade.id));
  const ids = (side: 'buy' | 'sell') => free.filter((trade) => trade.side === side && chosen.includes(trade.id)).map((trade) => trade.id);
  const [sellTradeIds, buyTradeIds] = [ids('sell'), ids('buy')];
  const names = (list: string[]) => list.map((id) => tradeText(view.trades.find((trade) => trade.id === id))).join('、');
  return (
    <section data-settings="switch">
      <h3>換倉連結</h3>
      <p className="table-hint">只有你在此連結的賣出及買入才會當作換倉比較；系統不會按時間或金額自行配對，亦不會推測原因。</p>
      {switchLinks.length ? (
        <ul className="flow-review-accounts">
          {switchLinks.map((link) => (
            <li key={link.id}>
              <div><strong>{names(link.sellTradeIds)} → {names(link.buyTradeIds)}</strong><span className="table-hint">{timeText(link.linkedAt)} 連結</span></div>
              <button className="button button-secondary" type="button" disabled={busy} onClick={() => onChange({ action: 'switch-unlink', linkId: link.id })}>取消連結</button>
            </li>
          ))}
        </ul>
      ) : null}
      {free.length ? (
        <ul className="report-v2-limitations">
          {free.map((trade) => (
            <li key={trade.id}><label><input type="checkbox" disabled={busy} checked={chosen.includes(trade.id)}
              onChange={(event) => setChosen((current) => (event.target.checked ? [...current, trade.id] : current.filter((id) => id !== trade.id)))} /> {tradeText(trade)}</label></li>
          ))}
        </ul>
      ) : <p className="status-message">沒有可連結的成交。</p>}
      <button className="button button-secondary" type="button" disabled={busy || !sellTradeIds.length || !buyTradeIds.length}
        onClick={() => onChange({ action: 'switch-link', sellTradeIds, buyTradeIds })}>連結為一組換倉（賣出 {sellTradeIds.length} 宗、買入 {buyTradeIds.length} 宗）</button>
    </section>
  );
}

/** 使用者自行管理的政策組合、交易理由、換倉連結、風險設定、機會研究及跟進結果。 */
export function ReportSettingsPanel({ view, busy, error, onReload, onChange }: ReportSettingsPanelProps) {
  return (
    <section className="card flow-review-panel" aria-busy={busy}>
      <div className="section-heading">
        <div><h2>比較基準、交易檢討、風險及研究設定</h2><p className="table-hint">設定另行保存並保留歷史，不會改動成交、持倉或已保存的月報。</p></div>
      </div>
      {error ? <p className="status-message status-message-error" role="alert">{error}</p> : null}
      {view ? (
        // 儲存後以新版本重建表格，清除已提交的內容。
        <>
          <PolicyForm key={`p${view.policy.version}`} view={view} busy={busy} onChange={onChange} />
          <RationaleForms key={`r${view.decisions.version}`} view={view} busy={busy} onChange={onChange} />
          <SwitchForm key={`s${view.decisions.version}`} view={view} busy={busy} onChange={onChange} />
          <RiskSettingsForms key={`k${view.risk.version}`} view={view} busy={busy} onChange={onChange} />
          <ResearchSettingsForms key={`e${view.research.version}`} view={view} busy={busy} onChange={onChange} />
        </>
      ) : <p className="status-message">{busy ? '讀取中…' : '未有資料。'} <button className="button button-secondary" type="button" disabled={busy} onClick={onReload}>重新讀取</button></p>}
    </section>
  );
}
