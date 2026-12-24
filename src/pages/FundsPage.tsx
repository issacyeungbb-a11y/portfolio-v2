import { useEffect, useMemo, useState } from 'react';

import {
  convertCurrency,
  formatCurrency,
  formatCurrencyRounded,
  getAccountSourceLabel,
  getCashFlowSignedAmount,
} from '../data/mockPortfolio';
import { CurrencyToggle } from '../components/ui/CurrencyToggle';
import { EmptyState } from '../components/ui/EmptyState';
import { PageSection } from '../components/ui/DesignSystem';
import { getHongKongDateKey } from '../lib/dates';
import { buildAccountPrincipalOverview } from '../lib/portfolio/overviewSelectors';
import { useAccountCashFlows } from '../hooks/useAccountCashFlows';
import { useAccountPrincipals } from '../hooks/useAccountPrincipals';
import { useDisplayCurrency } from '../hooks/useDisplayCurrency';
import { usePortfolioAccess } from '../hooks/usePortfolioAccess';
import { useTopBar, type TopBarConfig } from '../layout/TopBarContext';
import { flowClassificationOptions } from '../components/analysis/MonthlyFlowReviewPanel';
import { REPORT_V2_UI_ENABLED } from '../lib/reportV2Flag';
import type { FlowClassification } from '../types/reportV2';
import type {
  AccountCashFlowEntry,
  AccountCashFlowType,
  AccountPrincipalEntry,
  AccountSource,
} from '../types/portfolio';

const accountSourceOptions: AccountSource[] = ['Futu', 'IB', 'Crypto', 'Other'];
const cashFlowTypeOptions: Array<{ value: AccountCashFlowType; label: string }> = [
  { value: 'deposit', label: '入金' },
  { value: 'withdrawal', label: '提款' },
  { value: 'adjustment', label: '調整' },
];

function getCashFlowTypeLabel(type: AccountCashFlowType) {
  return cashFlowTypeOptions.find((option) => option.value === type)?.label ?? type;
}

export function FundsPage() {
  const { status: accessStatus, lock } = usePortfolioAccess();
  const {
    entries: accountPrincipals,
    error: accountPrincipalsError,
    status: accountPrincipalStatus,
    updateAccountPrincipal,
  } = useAccountPrincipals();
  const {
    entries: cashFlows,
    error: cashFlowsError,
    status: cashFlowStatus,
    addCashFlow,
  } = useAccountCashFlows();
  const [accountSource, setAccountSource] = useState<AccountSource>('Futu');
  const [type, setType] = useState<AccountCashFlowType>('deposit');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('HKD');
  const [displayCurrency, setDisplayCurrency] = useDisplayCurrency();
  const [date, setDate] = useState(() => getHongKongDateKey());
  const [note, setNote] = useState('');
  const [effectiveTime, setEffectiveTime] = useState('');
  const [classification, setClassification] = useState<FlowClassification | ''>('');
  const [transferGroupId, setTransferGroupId] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [savingAccountSource, setSavingAccountSource] = useState<AccountSource | null>(null);
  const [principalSaveMessage, setPrincipalSaveMessage] = useState<string | null>(null);
  const [principalSaveError, setPrincipalSaveError] = useState<string | null>(null);
  const [visibleFlowCount, setVisibleFlowCount] = useState(12);

  const principalEntries = useMemo(() => {
    const entryMap = new Map<AccountSource, AccountPrincipalEntry>();

    accountSourceOptions.forEach((source) => {
      entryMap.set(source, {
        accountSource: source,
        principalAmount: 0,
        currency: 'HKD',
      });
    });

    accountPrincipals.forEach((entry) => {
      entryMap.set(entry.accountSource, entry);
    });

    return accountSourceOptions.map((source) => entryMap.get(source)!);
  }, [accountPrincipals]);

  const principalOverview = useMemo(
    () => buildAccountPrincipalOverview(accountPrincipals, cashFlows, getHongKongDateKey()),
    [accountPrincipals, cashFlows],
  );
  const accountSummaries = principalOverview.accountSummaries;
  const totalPrincipalHKD = principalOverview.totalPrincipalHKD;
  const totalPrincipalDisplay = convertCurrency(totalPrincipalHKD, 'HKD', displayCurrency);
  const latestCashFlowDateLabel = useMemo(() => {
    const latestDate = [...cashFlows]
      .map((entry) => entry.date)
      .filter(Boolean)
      .sort((left, right) => right.localeCompare(left))[0];

    if (!latestDate) {
      return '暫無流水';
    }

    try {
      return `最近流水 ${new Intl.DateTimeFormat('zh-HK', {
        dateStyle: 'medium',
      }).format(new Date(`${latestDate}T00:00:00`))}`;
    } catch {
      return `最近流水 ${latestDate}`;
    }
  }, [cashFlows]);
  const topBarConfig = useMemo<TopBarConfig>(
    () => ({
      title: '資金流水',
      primaryStatus: {
        label: latestCashFlowDateLabel,
        tone: cashFlows.length > 0 ? 'success' : 'neutral',
      },
    }),
    [
      cashFlows.length,
      latestCashFlowDateLabel,
    ],
  );

  useTopBar(topBarConfig);

  async function handleSavePrincipal(entry: AccountPrincipalEntry) {
    setSavingAccountSource(entry.accountSource);
    setPrincipalSaveError(null);
    setPrincipalSaveMessage(null);

    try {
      await updateAccountPrincipal(entry);
      setPrincipalSaveMessage(`${getAccountSourceLabel(entry.accountSource)} 本金已更新。`);
    } catch (error) {
      setPrincipalSaveError(
        error instanceof Error ? error.message : '儲存帳戶本金失敗，請稍後再試。',
      );
    } finally {
      setSavingAccountSource(null);
    }
  }

  async function handleCreateCashFlow() {
    if (!amount.trim()) {
      setSaveError('請先輸入金額。');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaveSuccess(null);

    try {
      await addCashFlow({
        accountSource,
        type,
        amount: Number(amount) || 0,
        currency: currency.trim().toUpperCase() || 'HKD',
        date,
        note: note.trim() || undefined,
        ...(REPORT_V2_UI_ENABLED ? {
          effectiveAt: effectiveTime ? `${date}T${effectiveTime}:00+08:00` : undefined,
          classification: classification || undefined,
          transferGroupId: transferGroupId.trim() || undefined,
        } : {}),
      });

      setAmount('');
      setNote('');
      setEffectiveTime('');
      setSaveSuccess('資金流水已新增。');
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : '新增資金流水失敗，請稍後再試。',
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="page-stack">
      {accountPrincipalsError ? (
        <p className="status-message status-message-error">{accountPrincipalsError}</p>
      ) : null}
      {cashFlowsError ? (
        <p className="status-message status-message-error">{cashFlowsError}</p>
      ) : null}

      <PageSection
        title="本金總覽"
        actions={<CurrencyToggle value={displayCurrency} onChange={setDisplayCurrency} />}
      >
        <div className="summary-grid">
          <article className="summary-card">
            <p className="summary-label">本金總數</p>
            <strong className="summary-value">{formatCurrency(totalPrincipalDisplay, displayCurrency)}</strong>
            <p className="summary-hint">含入金及提款</p>
          </article>
          {accountSummaries.map((summary) => (
            <article key={summary.accountSource} className="summary-card">
              <p className="summary-label">{getAccountSourceLabel(summary.accountSource)}</p>
              <strong className="summary-value">
                {formatCurrency(
                  convertCurrency(summary.totalPrincipalHKD, 'HKD', displayCurrency),
                  displayCurrency,
                )}
              </strong>
              <p className="summary-hint">
                初始 {formatCurrency(
                  convertCurrency(
                    summary.baseline.principalAmount,
                    summary.baseline.currency,
                    displayCurrency,
                  ),
                  displayCurrency,
                )} ·
                流水 {summary.recentCount} 筆
              </p>
            </article>
          ))}
        </div>
      </PageSection>

      <section className="card" id="funds-form">
        <div className="section-heading">
          <div>
            <h2>各帳戶本金</h2>
          </div>
          {accountPrincipalStatus === 'loading' ? <span className="chip chip-soft">同步中</span> : null}
        </div>

        {principalSaveError ? <p className="status-message status-message-error">{principalSaveError}</p> : null}
        {principalSaveMessage ? <p className="status-message status-message-success">{principalSaveMessage}</p> : null}

        <div className="settings-list">
          {principalEntries.map((entry) => (
            <AccountPrincipalRow
              key={entry.accountSource}
              entry={entry}
              isSaving={savingAccountSource === entry.accountSource}
              onSave={handleSavePrincipal}
            />
          ))}
        </div>
      </section>

      <section className="card" id="cash-flow-form">
        <div className="section-heading">
          <div>
            <h2>新增資金流水</h2>
          </div>
        </div>

        {saveError ? <p className="status-message status-message-error">{saveError}</p> : null}
        {saveSuccess ? <p className="status-message status-message-success">{saveSuccess}</p> : null}

        <div className="asset-form-grid">
          <label className="form-field">
            <span>帳戶來源</span>
            <select
              value={accountSource}
              onChange={(event) => setAccountSource(event.target.value as AccountSource)}
              disabled={isSaving}
            >
              {accountSourceOptions.map((option) => (
                <option key={option} value={option}>
                  {getAccountSourceLabel(option)}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>類型</span>
            <select
              value={type}
              onChange={(event) => setType(event.target.value as AccountCashFlowType)}
              disabled={isSaving}
            >
              {cashFlowTypeOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>金額</span>
            <input
              type="number"
              step="any"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              disabled={isSaving}
              placeholder="例如 10000"
            />
          </label>

          <label className="form-field">
            <span>幣別</span>
            <input
              value={currency}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())}
              disabled={isSaving}
              placeholder="例如 HKD / USD"
            />
          </label>

          <label className="form-field">
            <span>日期</span>
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              disabled={isSaving}
            />
          </label>

          <label className="form-field">
            <span>備註</span>
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={isSaving}
              placeholder="例如 四月加倉入金"
            />
          </label>

          {REPORT_V2_UI_ENABLED ? (
            <>
              <label className="form-field">
                <span>入帳時間（香港，選填）</span>
                <input type="time" value={effectiveTime} onChange={(event) => setEffectiveTime(event.target.value)} disabled={isSaving} />
              </label>
              <label className="form-field">
                <span>性質（選填）</span>
                <select value={classification} onChange={(event) => setClassification(event.target.value as FlowClassification | '')} disabled={isSaving}>
                  <option value="">按類型判斷</option>
                  {flowClassificationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="form-field">
                <span>轉帳配對編號（選填）</span>
                <input value={transferGroupId} onChange={(event) => setTransferGroupId(event.target.value)} disabled={isSaving} placeholder="轉出及轉入填相同編號" />
              </label>
            </>
          ) : null}
        </div>

        <div className="form-actions">
          <button
            className="button button-primary"
            type="button"
            onClick={handleCreateCashFlow}
            disabled={isSaving}
          >
            {isSaving ? '新增中...' : '新增資金流水'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="section-heading">
          <div>
            <h2>最近資金紀錄</h2>
          </div>
        </div>

        <div className="settings-list">
          {cashFlows.length > 0 ? (
            cashFlows.slice(0, visibleFlowCount).map((entry) => {
              const signedAmount = getCashFlowSignedAmount(entry);
              return (
                <div key={entry.id} className="setting-row cash-flow-row">
                  <div>
                    <strong>
                      {getAccountSourceLabel(entry.accountSource)} · {getCashFlowTypeLabel(entry.type)}
                    </strong>
                    <p>
                      {entry.date}
                      {entry.note ? ` · ${entry.note}` : ''}
                    </p>
                  </div>
                  <span className={signedAmount >= 0 ? 'chip chip-strong' : 'chip chip-soft'}>
                    {signedAmount >= 0 ? '+' : '-'}
                    {formatCurrency(
                      Math.abs(convertCurrency(signedAmount, entry.currency, displayCurrency)),
                      displayCurrency,
                    )}
                  </span>
                </div>
              );
            })
          ) : (
            <EmptyState
              title="尚未有資金流水"
              reason="喺上方新增第一筆入金、提款或調整。"
              primaryAction={
                <a className="button button-secondary" href="#funds-form">
                  前往輸入區
                </a>
              }
            />
          )}
          {cashFlows.length > visibleFlowCount ? (
            <div className="button-row" style={{ justifyContent: 'center', padding: '0.5rem 0' }}>
              <button
                className="button button-secondary"
                type="button"
                onClick={() => setVisibleFlowCount((current) => Math.min(current + 12, cashFlows.length))}
              >
                載入更多（剩餘 {cashFlows.length - visibleFlowCount} 筆）
              </button>
            </div>
          ) : null}
        </div>
      </section>

      <details className="compact-settings-row">
        <summary>進階</summary>
        <div className="settings-list">
          <div className="setting-row compact-settings-content">
            <div>
              <strong>目前模式</strong>
              <p>{accessStatus === 'unlocked' ? '已解鎖' : accessStatus === 'checking' ? '檢查中' : '已鎖定'}</p>
            </div>
            <button className="button button-secondary" type="button" onClick={() => void lock().then(() => window.location.reload())}>
              重新鎖定此裝置
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}

function AccountPrincipalRow({
  entry,
  isSaving,
  onSave,
}: {
  entry: AccountPrincipalEntry;
  isSaving: boolean;
  onSave: (entry: AccountPrincipalEntry) => Promise<void>;
}) {
  const [principalAmount, setPrincipalAmount] = useState(String(entry.principalAmount));
  const [currency, setCurrency] = useState(entry.currency || 'HKD');

  useEffect(() => {
    setPrincipalAmount(String(entry.principalAmount));
    setCurrency(entry.currency || 'HKD');
  }, [entry.accountSource, entry.principalAmount, entry.currency]);

  return (
    <div className="setting-row setting-row-form">
      <div className="setting-row-copy">
        <strong>{getAccountSourceLabel(entry.accountSource)}</strong>
        <p>
          目前本金 {formatCurrency(entry.principalAmount, entry.currency)}
          {entry.updatedAt
            ? ` · 更新於 ${new Intl.DateTimeFormat('zh-HK', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.updatedAt))}`
            : ''}
        </p>
      </div>
      <div className="setting-row-controls">
        <input
          className="settings-inline-input"
          type="number"
          step="any"
          value={principalAmount}
          onChange={(event) => setPrincipalAmount(event.target.value)}
          placeholder="本金金額"
          disabled={isSaving || entry.managedCrypto}
        />
        <input
          className="settings-inline-input settings-inline-currency"
          value={currency}
          onChange={(event) => setCurrency(event.target.value.toUpperCase())}
          placeholder="幣別"
          disabled={isSaving || entry.managedCrypto}
        />
        <button
          className="button button-secondary"
          type="button"
          onClick={() =>
            onSave({
              accountSource: entry.accountSource,
              principalAmount: Number(principalAmount) || 0,
              currency: currency.trim().toUpperCase() || 'HKD',
            })
          }
          disabled={isSaving || entry.managedCrypto}
        >
          {entry.managedCrypto ? '於 Crypto 管理中心修改' : isSaving ? '儲存中...' : '儲存'}
        </button>
      </div>
    </div>
  );
}
