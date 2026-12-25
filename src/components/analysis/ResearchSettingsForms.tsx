import { useState } from 'react';
import { hongKongDate } from '../../lib/reportV2/period.js';
import { actionStatusLabels, researchBasisLabels, scenarioLabels } from '../../lib/reportV2/presentPhase4.js';
import type { ActionUpdate, ResearchBasis, ResearchRecord, ScenarioName } from '../../types/reportV2Phase4';
import { Field, Lines, percentToRatio, Select } from './RiskSettingsForms';
import { timeText, type FormProps } from './ReportSettingsPanel';

const scenarioNames = Object.keys(scenarioLabels) as ScenarioName[];
const viewLabels = { opportunity: '值得深入研究', weakening: '投資假設轉弱' };
const { network_value: _networkValue, ...equityBases } = researchBasisLabels;
const rowsOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

function ResearchForm({ view, busy, onChange }: FormProps) {
  const [index, setIndex] = useState('');
  const [form, setForm] = useState<Record<string, string>>({ view: 'opportunity', years: '5' });
  const set = (key: string) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const holdings = view.instruments.filter((entry) => ['stock', 'etf', 'crypto'].includes(entry.assetType));
  const chosen = index === '' ? undefined : holdings[Number(index)];
  const crypto = chosen?.assetType === 'crypto';
  const basis = (crypto ? 'network_value' : form.basis ?? '') as ResearchBasis | '';
  const field = (key: string, label: string, type?: string) => <Field key={key} label={label} type={type} value={form[key] ?? ''} busy={busy} onChange={set(key)} />;
  const submit = () => chosen && basis && onChange({
    action: 'research-add',
    record: {
      ticker: chosen.ticker, assetType: chosen.assetType, currency: chosen.currency, view: form.view as ResearchRecord['view'], basis, basisReason: form.basisReason ?? null,
      report: { period: form.period ?? '', publishedAt: form.publishedAt ?? '', source: form.source ?? '', url: form.url || null },
      metrics: rowsOf(form.metrics ?? '').map((line) => { const [name = '', value = '', previous = '', unit = ''] = line.split(/[,，\t]/).map((part) => part.trim()); return { name, value, previous: previous || null, unit: unit || null }; }),
      baseAmount: crypto ? null : form.baseAmount ?? '', dilutedShares: crypto ? null : form.dilutedShares ?? '', years: Number(form.years) as ResearchRecord['years'],
      scenarios: Object.fromEntries(scenarioNames.map((name) => [name, crypto
        ? { growth: null, multiple: null, dilution: null, networkValue: form[`${name}-network`] ?? '', supply: form[`${name}-supply`] ?? '' }
        : { growth: percentToRatio(form[`${name}-growth`] ?? ''), multiple: form[`${name}-multiple`] ?? '', dilution: percentToRatio(form[`${name}-dilution`] ?? ''), networkValue: null, supply: null }])) as ResearchRecord['scenarios'],
      catalysts: rowsOf(form.catalysts ?? ''), counterEvidence: rowsOf(form.counter ?? ''),
    },
  });
  return (
    <section data-settings="research">
      <h3>機會研究</h3>
      <p className="table-hint">財報、指標及三個情境均由你填寫，系統只負責計算，不提供預設假設。只有期末持倉、當時已公佈的財報及齊備的反證才會列入月報。催化因素、反證及理由不會送往模型或外部搜尋。</p>
      {view.research.records.length ? (
        <ul className="flow-review-accounts">
          {[...view.research.records].reverse().map((entry) => (
            <li key={entry.id}>
              <div><strong>{entry.ticker}｜{viewLabels[entry.view]}</strong><span className="table-hint">{entry.report.period}，{entry.report.publishedAt} 公佈｜{researchBasisLabels[entry.basis]}｜{timeText(entry.recordedAt)} 登記</span></div>
              <button className="button button-secondary" type="button" disabled={busy} onClick={() => onChange({ action: 'research-remove', recordId: entry.id })}>移除</button>
            </li>
          ))}
        </ul>
      ) : <p className="status-message">尚未登記，月報會如實列出沒有合資格項目。</p>}
      <div className="flow-review-fields">
        <Select label="研究對象" value={index} busy={busy} onChange={setIndex} options={Object.fromEntries(holdings.map((entry, position) => [position, `${entry.name}（${entry.ticker}）`]))} />
        <Select label="研究類別" value={form.view} busy={busy} onChange={set('view')} blank={null} options={viewLabels} />
        {field('period', '財報所屬期')}{field('publishedAt', '財報公佈日期', 'date')}{field('source', '財報來源')}{field('url', '財報連結（選填）', 'url')}
        <Lines label={crypto ? '供應、需求及使用量指標（每行：名稱,數值,前值,單位）' : '核心營運指標（每行：名稱,數值,前值,單位）'} value={form.metrics ?? ''} busy={busy} onChange={set('metrics')} />
        {crypto ? null : <Select label="估值方法" value={form.basis ?? ''} busy={busy} onChange={set('basis')} options={equityBases} />}
        {crypto || basis === 'revenue' ? field('basisReason', '選用此指標的理由') : field('basisReason', '選用此指標的理由（選填）')}
        {crypto ? null : <>{field('baseAmount', '估值基礎金額（全公司）', 'number')}{field('dilutedShares', '攤薄股數', 'number')}</>}
        <Select label="情境年期" value={form.years} busy={busy} onChange={set('years')} blank={null} options={{ 3: '三年', 4: '四年', 5: '五年' }} />
        {scenarioNames.flatMap((name) => (crypto
          ? [field(`${name}-network`, `${scenarioLabels[name]}：網絡價值`, 'number'), field(`${name}-supply`, `${scenarioLabels[name]}：供應量`, 'number')]
          : [field(`${name}-growth`, `${scenarioLabels[name]}：每年增長（%）`, 'number'), field(`${name}-multiple`, `${scenarioLabels[name]}：倍數`, 'number'), field(`${name}-dilution`, `${scenarioLabels[name]}：股數每年變動（%）`, 'number')]))}
        <Lines label="催化因素（每行一項）" value={form.catalysts ?? ''} busy={busy} onChange={set('catalysts')} />
        <Lines label="反證（每行一項）" value={form.counter ?? ''} busy={busy} onChange={set('counter')} />
        <button className="button button-secondary" type="button" disabled={busy || !chosen || !basis || !form.publishedAt || !form.metrics || !form.catalysts || !form.counter} onClick={submit}>登記研究</button>
      </div>
    </section>
  );
}

function ActionForm({ view, busy, onChange }: FormProps) {
  const [update, setUpdate] = useState({ actionId: '', status: 'handled' as ActionUpdate['status'], outcome: '', evidence: '' });
  const [added, setAdded] = useState({ text: '', dueDate: '' });
  return (
    <section data-settings="actions">
      <h3>跟進項目</h3>
      <p className="table-hint">「已處理」只由你註明，系統不會因持倉改變而當作已採納建議。內容只在月報明細顯示；重新生成月報後生效，已保存的版本不變。</p>
      <div className="flow-review-fields">
        <Select label="跟進項目" value={update.actionId} busy={busy} onChange={(actionId) => setUpdate({ ...update, actionId })} blank={view.tracked.length ? '請選擇' : '所選月份未有跟進項目'}
          options={Object.fromEntries(view.tracked.map((entry) => [entry.id, `${actionStatusLabels[entry.status]}｜${entry.text}`]))} />
        <Select label="處理結果" value={update.status} busy={busy} blank={null} options={{ handled: '已處理', expired: '已失效', reopened: '重新跟進' }} onChange={(status) => setUpdate({ ...update, status: status as ActionUpdate['status'] })} />
        <Field label="結果說明" value={update.outcome} busy={busy} onChange={(outcome) => setUpdate({ ...update, outcome })} />
        <Field label="證據（選填）" value={update.evidence} busy={busy} onChange={(evidence) => setUpdate({ ...update, evidence })} />
        <button className="button button-secondary" type="button" disabled={busy || !update.actionId || !update.outcome.trim()} onClick={() => onChange({ action: 'action-update', ...update, evidence: update.evidence || null })}>儲存結果</button>
        <Field label="新增跟進事項" value={added.text} busy={busy} onChange={(text) => setAdded({ ...added, text })} />
        <Field label="期限（選填）" type="date" min={hongKongDate(Date.now())} value={added.dueDate} busy={busy} onChange={(dueDate) => setAdded({ ...added, dueDate })} />
        <button className="button button-secondary" type="button" disabled={busy || !added.text.trim()} onClick={() => onChange({ action: 'action-add', text: added.text, dueDate: added.dueDate || null })}>新增</button>
      </div>
      {view.research.updates.length ? <ul className="report-v2-limitations">{[...view.research.updates].reverse().map((entry) => (
        <li key={entry.id}>{entry.monthKey}｜{entry.status === 'reopened' ? '重新跟進' : actionStatusLabels[entry.status]}｜{view.tracked.find((item) => item.id === entry.actionId)?.text ?? entry.actionId}｜{entry.outcome}</li>
      ))}</ul> : null}
    </section>
  );
}

export function ResearchSettingsForms(props: FormProps) {
  return <><ResearchForm {...props} /><ActionForm {...props} /></>;
}
