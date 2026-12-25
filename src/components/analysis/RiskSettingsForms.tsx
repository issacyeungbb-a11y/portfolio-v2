import { useState } from 'react';
import { decimal, multiply, parseDecimal, toText } from '../../lib/reportV2/decimal.js';
import { RISK_THEMES, riskKey } from '../../lib/reportV2/exposure.js';
import { hongKongDate } from '../../lib/reportV2/period.js';
import { formatRatio } from '../../lib/reportV2/present.js';
import { comparatorLabels, defenceAssetLabels, defenceLiabilityLabels, denominatorLabels, metricLabel, ruleLimit, shockLabel, themeLabels } from '../../lib/reportV2/presentPhase3.js';
import { parseAaveText, parseConstituentText } from '../../lib/reportV2/riskSettings.js';
import type { AssetRiskProfile, DefenceAsset, DefenceLiability, RiskComparator, RiskDenominator, RiskMetric, RiskRule, RiskTheme } from '../../types/reportV2Phase3';
import type { FormProps } from './ReportSettingsPanel';

const typeOptions = { stock: '股票', etf: '基金', bond: '債券', crypto: '加密資產' };
const metricOptions: Record<RiskMetric['kind'], string> = { theme: '主題曝險', largest_holding: '最大單一資產', defence_net: '防守淨額', borrowing: '借貸', health_factor: '健康因子' };
export const percentToRatio = (value: string) => { const parsed = parseDecimal(value); return parsed === null ? '' : toText(multiply(parsed, decimal('0.01'))); };
const toggle = <T,>(list: T[], value: T, on: boolean) => (on ? [...list, value] : list.filter((entry) => entry !== value));

interface FieldProps { label: string; value: string; busy: boolean; onChange: (value: string) => void; type?: string; min?: string; max?: string }
export const Field = ({ label, value, busy, onChange, type = 'text', ...limits }: FieldProps) => (
  <label className="form-field"><span>{label}</span><input type={type} value={value} disabled={busy} {...limits} {...(type === 'number' ? { step: 'any' } : {})} onChange={(event) => onChange(event.target.value)} /></label>
);
export const Select = ({ label, value, busy, onChange, options, blank = '請選擇' }: FieldProps & { options: Record<string, string>; blank?: string | null }) => (
  <label className="form-field"><span>{label}</span>
    <select value={value} disabled={busy} onChange={(event) => onChange(event.target.value)}>
      {blank === null ? null : <option value="">{blank}</option>}{Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>
);
export const Lines = ({ label, value, busy, onChange }: FieldProps) => (
  <label className="form-field"><span>{label}</span><textarea rows={4} value={value} disabled={busy} onChange={(event) => onChange(event.target.value)} /></label>
);
const Checks = <T extends string>({ label, options, value, busy, onChange }: { label: string; options: Record<T, string>; value: T[]; busy: boolean; onChange: (value: T[]) => void }) => (
  <fieldset className="report-v2-checks"><legend>{label}</legend>
    {(Object.entries(options) as Array<[T, string]>).map(([key, text]) => (
      <label key={key}><input type="checkbox" checked={value.includes(key)} disabled={busy} onChange={(event) => onChange(toggle(value, key, event.target.checked))} /> {text}</label>
    ))}
  </fieldset>
);

function ProfileForm({ view, busy, onChange }: FormProps) {
  const [index, setIndex] = useState('');
  const chosen = index === '' ? undefined : view.instruments[Number(index)];
  const saved = chosen && view.risk.profiles.find((entry) => riskKey(entry) === riskKey(chosen) && (chosen.assetType !== 'cash' || entry.name === chosen.name));
  const [draft, setDraft] = useState<Pick<AssetRiskProfile, 'themes' | 'leverage' | 'defence'>>({});
  const pick = (value: string) => {
    const next = value === '' ? undefined : view.instruments[Number(value)];
    const profile = next && view.risk.profiles.find((entry) => riskKey(entry) === riskKey(next) && (next.assetType !== 'cash' || entry.name === next.name));
    setIndex(value);
    setDraft(profile ? { themes: profile.themes, leverage: profile.leverage, defence: profile.defence } : {});
  };
  const submit = (next: typeof draft) => chosen && onChange({ action: 'risk-profile-set', profile: { ticker: chosen.ticker, name: chosen.name, assetType: chosen.assetType, currency: chosen.currency, ...next } });
  const bill = draft.defence?.kind === 'treasury_bill' ? draft.defence : null;
  return (
    <section data-settings="risk-profile">
      <h3>資產主題及防守分類</h3>
      <p className="table-hint">人工智能及半導體沿用週期頁面的分類，其餘主題有基本預設；可在此逐項改寫，一項資產可屬多個主題。改動只影響其後生成的月報。</p>
      <div className="flow-review-fields">
        <Select label="期末持倉" value={index} busy={busy} onChange={pick}
          options={Object.fromEntries(view.instruments.map((entry, position) => [position, `${entry.name}（${entry.ticker}）${entry.themes.length ? `｜${entry.themes.map((theme) => themeLabels[theme]).join('、')}` : entry.classified ? '' : '｜未分類'}`]))} />
        {chosen && chosen.assetType !== 'cash' ? RISK_THEMES.map((theme) => (
          <Select key={theme} label={themeLabels[theme]} busy={busy} blank="沿用預設" options={{ yes: '屬於', no: '不屬於' }} value={draft.themes?.[theme] === undefined ? '' : draft.themes[theme] ? 'yes' : 'no'}
            onChange={(value) => { const { [theme]: _old, ...rest } = draft.themes ?? {}; setDraft({ ...draft, themes: value ? { ...rest, [theme]: value === 'yes' } : rest }); }} />
        )) : null}
        {chosen && (chosen.assetType === 'stock' || chosen.assetType === 'etf') ? (
          <Select label="槓桿或反向產品" busy={busy} blank="沿用預設" options={{ leveraged: '是', none: '不是' }} value={draft.leverage ?? ''} onChange={(value) => setDraft({ ...draft, leverage: (value || undefined) as AssetRiskProfile['leverage'] })} />
        ) : null}
        {chosen?.assetType === 'cash' ? <Select label="能否動用" busy={busy} blank="可動用" options={{ restricted: '受限制' }} value={draft.defence ? 'restricted' : ''} onChange={(value) => setDraft({ defence: value ? { kind: 'restricted' } : undefined })} /> : null}
        {chosen?.assetType === 'bond' ? (
          <>
            <Select label="短期國庫券" busy={busy} blank="不是或不詳" options={{ free: '是，未抵押', pledged: '是，已抵押' }} value={bill ? bill.pledged ? 'pledged' : 'free' : ''}
              onChange={(value) => setDraft({ ...draft, defence: value ? { kind: 'treasury_bill', maturity: bill?.maturity ?? '', pledged: value === 'pledged' } : undefined })} />
            {bill ? <Field label="國庫券到期日" type="date" value={bill.maturity} busy={busy} onChange={(maturity) => setDraft({ ...draft, defence: { ...bill, maturity } })} /> : null}
          </>
        ) : null}
        <button className="button button-secondary" type="button" disabled={busy || !chosen || (bill !== null && !bill.maturity)} onClick={() => submit(draft)}>儲存分類</button>
        {saved ? <button className="button button-secondary" type="button" disabled={busy} onClick={() => submit({})}>還原預設</button> : null}
      </div>
    </section>
  );
}

function FundForm({ view, busy, onChange }: FormProps) {
  const [form, setForm] = useState({ ticker: '', currency: '', asOf: '', publishedAt: '', source: '', text: '' });
  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });
  return (
    <section data-settings="risk-fund">
      <h3>基金成分</h3>
      <p className="table-hint">請按基金公司已公佈的資料填寫。月報只採用在報告日之前已公佈的最新一份；權重不足百分之一百的部分列為未知。系統沒有免費而可靠的自動來源，不會代為估計。</p>
      <div className="flow-review-fields">
        <Field label="基金代號" value={form.ticker} busy={busy} onChange={set('ticker')} /><Field label="基金幣別" value={form.currency} busy={busy} onChange={set('currency')} />
        <Field label="成分日期" type="date" value={form.asOf} busy={busy} onChange={set('asOf')} /><Field label="公佈日期" type="date" value={form.publishedAt} busy={busy} onChange={set('publishedAt')} />
        <Field label="資料來源" value={form.source} busy={busy} onChange={set('source')} />
        <Lines label="成分（每行：代號，權重%，名稱，類型，幣別；後三項可留空）" value={form.text} busy={busy} onChange={set('text')} />
        <button className="button button-secondary" type="button" disabled={busy || !form.ticker.trim() || !form.text.trim()}
          onClick={() => onChange({ action: 'risk-fund-add', fund: { ticker: form.ticker, assetType: 'etf', currency: form.currency, asOf: form.asOf, publishedAt: form.publishedAt, source: form.source, constituents: parseConstituentText(form.text, form.currency) } })}>儲存成分</button>
      </div>
      {view.risk.funds.length ? <ul className="report-v2-limitations">{[...view.risk.funds].reverse().map((fund) => <li key={fund.id}>{fund.ticker}｜截至 {fund.asOf}，{fund.publishedAt} 公佈｜{fund.constituents.length} 項｜來源：{fund.source}</li>)}</ul> : null}
    </section>
  );
}

function LoanForm({ view, busy, onChange }: FormProps) {
  const [form, setForm] = useState({ id: '', name: '', currency: '', principal: '', term: '', dueDate: '', asOf: '' });
  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });
  const latest = [...new Map(view.risk.loans.map((loan) => [loan.id, loan])).values()];
  return (
    <section data-settings="risk-loan">
      <h3>借貸還款期</h3>
      <p className="table-hint">只用於列出還款時間，不會改動借貸餘額。更新或清還時另存一份新紀錄，清還請把本金填為零。</p>
      <div className="flow-review-fields">
        <Select label="借貸" value={form.id} busy={busy} blank="新增一筆" options={Object.fromEntries(latest.map((loan) => [loan.id, loan.name]))}
          onChange={(id) => { const loan = latest.find((entry) => entry.id === id); setForm({ ...form, id, name: loan?.name ?? '', currency: loan?.currency ?? '' }); }} />
        <Field label="借貸名稱" value={form.name} busy={busy} onChange={set('name')} /><Field label="借貸幣別" value={form.currency} busy={busy} onChange={set('currency')} />
        <Field label="本金" type="number" min="0" value={form.principal} busy={busy} onChange={set('principal')} />
        <Select label="還款期" value={form.term} busy={busy} options={{ dated: '有到期日', open: '沒有固定還款期' }} onChange={set('term')} />
        {form.term === 'dated' ? <Field label="還款到期日" type="date" value={form.dueDate} busy={busy} onChange={set('dueDate')} /> : null}
        <Field label="紀錄日期" type="date" value={form.asOf} busy={busy} onChange={set('asOf')} />
        <button className="button button-secondary" type="button" disabled={busy || !form.name.trim() || !form.principal || !form.term || !form.asOf}
          onClick={() => onChange({ action: 'risk-loan-add', loan: { ...(form.id ? { id: form.id } : {}), name: form.name, currency: form.currency, principal: form.principal, dueDate: form.term === 'open' ? null : form.dueDate, asOf: form.asOf } })}>儲存借貸紀錄</button>
      </div>
      {latest.length ? <ul className="report-v2-limitations">{latest.map((loan) => <li key={loan.id}>{loan.name}｜{loan.currency} {loan.principal}｜{loan.dueDate ? `${loan.dueDate} 到期` : '沒有固定還款期'}｜{loan.asOf} 紀錄</li>)}</ul> : null}
    </section>
  );
}

function AaveForm({ view, busy, onChange }: FormProps) {
  const [form, setForm] = useState({ market: '', mode: '', asOf: '', source: '', collaterals: '', debtState: '', debts: '' });
  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });
  return (
    <section data-settings="risk-aave">
      <h3>Aave 抵押資料</h3>
      <p className="table-hint">須填寫報告日前二十四小時內的抵押數量、借款數量、鏈上美元價格及適用清算門檻。不知道的項目請留空，月報會列為「未能評估」，不會估計清算價。</p>
      <div className="flow-review-fields">
        <Field label="市場及帳戶名稱" value={form.market} busy={busy} onChange={set('market')} /><Field label="適用模式" value={form.mode} busy={busy} onChange={set('mode')} />
        <Field label="資料時間（香港時間）" type="datetime-local" value={form.asOf} busy={busy} onChange={set('asOf')} /><Field label="抵押資料來源" value={form.source} busy={busy} onChange={set('source')} />
        <Lines label="抵押品（每行：代號，數量，鏈上價格，清算門檻%）" value={form.collaterals} busy={busy} onChange={set('collaterals')} />
        <Select label="借款資料" value={form.debtState} busy={busy} blank="不詳" options={{ none: '已確認沒有借款', listed: '列出借款' }} onChange={set('debtState')} />
        {form.debtState === 'listed' ? <Lines label="借款（每行：代號，數量，鏈上價格）" value={form.debts} busy={busy} onChange={set('debts')} /> : null}
        <button className="button button-secondary" type="button" disabled={busy || !form.market.trim() || !form.source.trim() || (form.debtState === 'listed' && !form.debts.trim())}
          onClick={() => onChange({ action: 'risk-aave-add', position: { market: form.market, mode: form.mode || null, asOf: form.asOf ? `${form.asOf.length === 16 ? `${form.asOf}:00` : form.asOf}+08:00` : null, source: form.source, collaterals: parseAaveText(form.collaterals),
            debts: form.debtState === '' ? null : form.debtState === 'none' ? [] : parseAaveText(form.debts).map(({ liquidationThreshold: _unused, ...debt }) => debt) } })}>儲存抵押資料</button>
      </div>
      {view.risk.aave.length ? <ul className="report-v2-limitations">{[...view.risk.aave].reverse().map((entry, position) => <li key={position}>{entry.market}｜{entry.asOf ?? '沒有時間'}｜抵押品 {entry.collaterals.length} 項｜{entry.debts === null ? '借款不詳' : `借款 ${entry.debts.length} 項`}</li>)}</ul> : null}
    </section>
  );
}

function ScenarioForm({ view, busy, onChange }: FormProps) {
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Record<string, string>>({});
  const targets: Array<[string, string, RiskTheme | null]> = [...RISK_THEMES.map((theme): [string, string, RiskTheme] => [`theme-${theme}`, `${themeLabels[theme]}主題`, theme]),
    ...view.instruments.flatMap((entry, position): Array<[string, string, null]> => (entry.assetType === 'cash' ? [] : [[String(position), `${entry.name}（${entry.ticker}）`, null]]))];
  const filled = targets.filter(([key]) => (rows[key] ?? '').trim());
  return (
    <section data-settings="risk-scenario">
      <h3>自訂壓力情境</h3>
      <p className="table-hint">填寫假設跌幅（%）。同一資產只套用一次：個別資產優先，其次為所屬主題中跌幅最大者。情境沒有預測機率。</p>
      <details><summary>選擇資產及主題</summary><div className="flow-review-fields">
        {targets.map(([key, label]) => <Field key={key} label={`${label} 跌幅%`} type="number" min="0" max="100" value={rows[key] ?? ''} busy={busy} onChange={(value) => setRows({ ...rows, [key]: value })} />)}
      </div></details>
      <div className="flow-review-fields">
        <Field label="情境名稱" value={name} busy={busy} onChange={setName} />
        <button className="button button-secondary" type="button" disabled={busy || !name.trim() || !filled.length} onClick={() => onChange({ action: 'risk-scenario-set', scenario: { name, shocks: filled.map(([key, , theme]) => {
          const { ticker, name: label, assetType, currency } = theme ? { ticker: '', name: '', assetType: '', currency: '' } : view.instruments[Number(key)];
          return { target: theme ? { kind: 'theme' as const, theme } : { kind: 'asset' as const, ticker, name: label, assetType, currency }, change: `-${percentToRatio(rows[key])}` };
        }) } })}>儲存情境</button>
      </div>
      {view.risk.scenarios.length ? <ul className="flow-review-accounts">{view.risk.scenarios.map((entry) => (
        <li key={entry.id}><div><strong>{entry.name}</strong><span className="table-hint">{entry.shocks.map(shockLabel).join('、')}</span></div>
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => onChange({ action: 'risk-scenario-remove', scenarioId: entry.id })}>刪除</button></li>
      ))}</ul> : null}
    </section>
  );
}

const confirmOptions = { yes: '已確認採用', no: '只作示例' };
const isRatio = (kind: string, denominator: string) => kind !== 'health_factor' && denominator !== '';

function RuleForm({ view, busy, onChange }: FormProps) {
  const [form, setForm] = useState({ ruleId: '', kind: '', denominator: '', comparator: '', threshold: '', effectiveFrom: '', reason: '', release: '', confirmed: '' });
  const [themes, setThemes] = useState<RiskTheme[]>([]);
  const set = (key: keyof typeof form) => (value: string) => setForm({ ...form, [key]: value });
  const latest = [...new Map(view.risk.rules.map((rule) => [rule.ruleId, rule])).values()].filter((rule) => !rule.retired);
  const current = latest.find((rule) => rule.ruleId === form.ruleId);
  const kind = current?.metric.kind ?? form.kind;
  const denominator = current ? current.denominator ?? '' : kind === 'health_factor' ? '' : form.denominator;
  const base = { effectiveFrom: form.effectiveFrom, reason: form.reason };
  const describe = (rule: RiskRule) => `${metricLabel(rule.metric)}｜${ruleLimit(rule)}`;
  const conflicts = view.tracked.filter((entry) => entry.conflict);
  return (
    <section data-settings="risk-rule">
      <h3>警戒線</h3>
      <p className="table-hint">門檻由你決定，系統不提供建議值。更改門檻會另立版本，月報同時列出舊值、新值及原因；生效日期不可早於今日，不會改寫過去的月報。</p>
      {conflicts.map((entry) => <p key={entry.id} className="status-message status-message-warning" role="status" data-conflict={entry.id}><strong>門檻衝突，待你處理。</strong>月報現行有效：{entry.text}。{entry.conflict}。</p>)}
      <div className="flow-review-fields">
        <Select label="警戒線" value={form.ruleId} busy={busy} blank="新增一條" options={Object.fromEntries(latest.map((rule) => [rule.ruleId, describe(rule)]))} onChange={set('ruleId')} />
        {current ? null : <Select label="監察項目" value={form.kind} busy={busy} options={metricOptions} onChange={set('kind')} />}
        {!current && kind === 'theme' ? <Checks label="主題（多選即為聯合曝險）" options={themeLabels} value={themes} busy={busy} onChange={setThemes} /> : null}
        {current || kind === 'health_factor' ? null : <Select label="分母" value={form.denominator} busy={busy} options={denominatorLabels} onChange={set('denominator')} />}
        <Select label="比較方式" value={form.comparator} busy={busy} options={comparatorLabels} onChange={set('comparator')} />
        <Field label={isRatio(kind, denominator) ? '門檻（%）' : '門檻'} type="number" value={form.threshold} busy={busy} onChange={set('threshold')} />
        <Field label="警戒線生效日期" type="date" min={hongKongDate(Date.now())} value={form.effectiveFrom} busy={busy} onChange={set('effectiveFrom')} />
        <Field label="設定理由" value={form.reason} busy={busy} onChange={set('reason')} /><Field label="解除條件" value={form.release} busy={busy} onChange={set('release')} />
        <Select label="是否採用" value={form.confirmed} busy={busy} options={confirmOptions} onChange={set('confirmed')} />
        <button className="button button-secondary" type="button" disabled={busy || !kind || !form.comparator || !form.threshold || !form.effectiveFrom || !form.reason.trim() || !form.release.trim() || !form.confirmed || (!current && kind === 'theme' && !themes.length)}
          onClick={() => onChange({ action: 'risk-rule-add', rule: { ...(current ? { ruleId: current.ruleId } : { metric: (kind === 'theme' ? { kind, themes } : { kind }) as RiskMetric, denominator: (denominator || null) as RiskDenominator | null }),
            comparator: form.comparator as RiskComparator, threshold: isRatio(kind, denominator) ? percentToRatio(form.threshold) : form.threshold, release: form.release, confirmed: form.confirmed === 'yes', ...base } })}>儲存警戒線</button>
        {current ? <button className="button button-secondary" type="button" disabled={busy || !form.effectiveFrom || !form.reason.trim()} onClick={() => onChange({ action: 'risk-rule-add', rule: { ruleId: current.ruleId, retired: true, ...base } })}>由生效日期起停用</button> : null}
      </div>
      {view.risk.rules.length ? <ul className="report-v2-limitations">{[...view.risk.rules].reverse().map((rule) => <li key={`${rule.ruleId}-${rule.version}`}>{describe(rule)}｜第 {rule.version} 版｜{rule.effectiveFrom} 起{rule.retired ? '停用' : `生效｜${rule.confirmed ? '已確認' : '示例'}`}｜理由：{rule.reason}</li>)}</ul> : null}
    </section>
  );
}

function DefenceForm({ view, busy, onChange }: FormProps) {
  const [include, setInclude] = useState<DefenceAsset[]>([]);
  const [deduct, setDeduct] = useState<DefenceLiability[]>([]);
  const [form, setForm] = useState({ effectiveFrom: '', reason: '', confirmed: '' });
  return (
    <section data-settings="risk-defence">
      <h3>防守淨額政策</h3>
      <p className="table-hint">防守淨額＝你選擇包括的資產，減去指定的負債。穩定幣及長債不會自動當作現金；尚未設定時，月報只分項列出，不計算淨額。</p>
      <div className="flow-review-fields">
        <Checks label="包括" options={defenceAssetLabels} value={include} busy={busy} onChange={setInclude} /><Checks label="扣除" options={defenceLiabilityLabels} value={deduct} busy={busy} onChange={setDeduct} />
        <Field label="政策生效日期" type="date" min={hongKongDate(Date.now())} value={form.effectiveFrom} busy={busy} onChange={(effectiveFrom) => setForm({ ...form, effectiveFrom })} />
        <Field label="政策理由" value={form.reason} busy={busy} onChange={(reason) => setForm({ ...form, reason })} />
        <Select label="是否採用" value={form.confirmed} busy={busy} options={confirmOptions} onChange={(confirmed) => setForm({ ...form, confirmed })} />
        <button className="button button-secondary" type="button" disabled={busy || !include.length || !form.effectiveFrom || !form.reason.trim() || !form.confirmed}
          onClick={() => onChange({ action: 'risk-defence-add', policy: { include, deduct, effectiveFrom: form.effectiveFrom, reason: form.reason, confirmed: form.confirmed === 'yes' } })}>儲存防守政策</button>
      </div>
      {view.risk.defence.length ? <ul className="report-v2-limitations">{[...view.risk.defence].reverse().map((policy) => <li key={policy.version}>第 {policy.version} 版｜{policy.effectiveFrom} 起生效｜{policy.confirmed ? '已確認' : '示例'}｜{policy.include.map((key) => defenceAssetLabels[key]).join('＋')}{policy.deduct.length ? ` − ${policy.deduct.map((key) => defenceLiabilityLabels[key]).join(' − ')}` : ''}｜理由：{policy.reason}</li>)}</ul> : null}
    </section>
  );
}

/** 穿透風險、借貸、抵押、情境及警戒線的設定；每次儲存另存歷史版本。 */
export function RiskSettingsForms(props: FormProps) {
  return <><ProfileForm {...props} /><FundForm {...props} /><LoanForm {...props} /><AaveForm {...props} /><ScenarioForm {...props} /><RuleForm {...props} /><DefenceForm {...props} /></>;
}
