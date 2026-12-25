import { useEffect, useState, type FormEvent } from 'react';

import { formatCurrencyRounded, getAccountSourceLabel, getAssetTypeLabel } from '../../data/mockPortfolio';
import type { AssetTransactionDraft } from '../../hooks/useAssetTransactions';
import { getHongKongDateKey } from '../../lib/dates';
import { buildTradeExecution, executionDraft } from '../../lib/portfolio/tradeExecution';
import { REPORT_V2_UI_ENABLED } from '../../lib/reportV2Flag';
import type { AccountSource, AssetTransactionEntry, Holding } from '../../types/portfolio';
import { TradeExecutionFields } from '../transactions/TradeExecutionFields';

interface AssetTransactionFormProps {
  holding: Holding;
  initialValue?: Partial<AssetTransactionEntry>;
  title?: string;
  submitLabel?: string;
  deleteLabel?: string;
  onSubmit: (payload: AssetTransactionDraft) => Promise<void> | void;
  onDelete?: () => Promise<void> | void;
  onCancel: () => void;
  isSubmitting?: boolean;
  isDeleting?: boolean;
  error?: string | null;
}

export function AssetTransactionForm({
  holding,
  initialValue,
  title,
  submitLabel = '儲存交易',
  deleteLabel = '刪除交易',
  onSubmit,
  onDelete,
  onCancel,
  isSubmitting = false,
  isDeleting = false,
  error = null,
}: AssetTransactionFormProps) {
  const accountSourceOptions: AccountSource[] = ['Futu', 'IB', 'Crypto'];
  const settlementCurrency = 'USD';
  const [transactionType, setTransactionType] = useState<'buy' | 'sell'>(initialValue?.transactionType ?? 'buy');
  const [settlementAccountSource, setSettlementAccountSource] = useState<AccountSource>(
    initialValue?.settlementAccountSource ?? initialValue?.accountSource ?? holding.accountSource,
  );
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState(
    String(initialValue?.price ?? holding.currentPrice ?? holding.averageCost ?? ''),
  );
  const [fees, setFees] = useState(String(initialValue?.fees ?? 0));
  const [date, setDate] = useState(() => initialValue?.date ?? getHongKongDateKey());
  const [note, setNote] = useState(initialValue?.note ?? '');
  const [execution, setExecution] = useState(() => executionDraft(initialValue?.execution));
  const [executionError, setExecutionError] = useState<string | null>(null);

  useEffect(() => {
    setTransactionType(initialValue?.transactionType ?? 'buy');
    setSettlementAccountSource(
      initialValue?.settlementAccountSource ?? initialValue?.accountSource ?? holding.accountSource,
    );
    setQuantity(initialValue?.quantity != null ? String(initialValue.quantity) : '');
    setPrice(String(initialValue?.price ?? holding.currentPrice ?? holding.averageCost ?? ''));
    setFees(String(initialValue?.fees ?? 0));
    setDate(initialValue?.date ?? getHongKongDateKey());
    setNote(initialValue?.note ?? '');
    setExecution(executionDraft(initialValue?.execution));
    setExecutionError(null);
  }, [
    holding.id,
    holding.currentPrice,
    holding.averageCost,
    initialValue?.transactionType,
    initialValue?.settlementAccountSource,
    initialValue?.accountSource,
    initialValue?.quantity,
    initialValue?.price,
    initialValue?.fees,
    initialValue?.date,
    initialValue?.note,
    initialValue?.execution?.at,
    initialValue?.execution?.timeZone,
    initialValue?.execution?.source,
  ]);

  const quantityValue = Number(quantity) || 0;
  const priceValue = Number(price) || 0;
  const feesValue = Number(fees) || 0;
  const grossAmount = quantityValue * priceValue;
  const netAmount = transactionType === 'buy' ? grossAmount + feesValue : grossAmount - feesValue;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    let executionChange: Pick<AssetTransactionDraft, 'execution'> = {};
    if (REPORT_V2_UI_ENABLED) {
      try {
        executionChange = { execution: buildTradeExecution({ ...execution, date }) };
        setExecutionError(null);
      } catch (reason) {
        setExecutionError(reason instanceof Error ? reason.message : '成交資料無效。');
        return;
      }
    }

    try {
      await onSubmit({
        assetId: holding.id,
        assetName: holding.name,
        symbol: holding.symbol,
        assetType: holding.assetType,
        accountSource: holding.accountSource,
        settlementAccountSource,
        transactionType,
        quantity: quantityValue,
        price: priceValue,
        fees: feesValue,
        currency: holding.currency,
        date,
        note: note.trim() || undefined,
        ...executionChange,
      });
    } catch {
      return;
    }
  }

  return (
    <section className="asset-form-panel">
      <div className="section-heading">
        <div>
          <h2>{title ?? `交易 ${holding.symbol}`}</h2>
          <p className="table-hint">
            {holding.name} · {getAssetTypeLabel(holding.assetType)} · {getAccountSourceLabel(holding.accountSource)}
          </p>
        </div>
        <button className="button button-secondary" type="button" onClick={onCancel}>
          關閉
        </button>
      </div>

      <form className="asset-form" onSubmit={handleSubmit}>
        <div className="asset-form-grid">
          <label className="form-field">
            <span>交易類型</span>
            <select
              value={transactionType}
              onChange={(event) => setTransactionType(event.target.value as 'buy' | 'sell')}
              disabled={isSubmitting}
            >
              <option value="buy">買入</option>
              <option value="sell">賣出</option>
            </select>
          </label>

          <label className="form-field">
            <span>交易日期</span>
            <input
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              disabled={isSubmitting}
            />
          </label>

          <label className="form-field">
            <span>現金帳戶</span>
            <select
              value={settlementAccountSource}
              onChange={(event) => setSettlementAccountSource(event.target.value as AccountSource)}
              disabled={isSubmitting}
            >
              {accountSourceOptions.map((option) => (
                <option key={option} value={option}>
                  {getAccountSourceLabel(option)}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>數量</span>
            <input
              type="number"
              min="0"
              step="any"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              disabled={isSubmitting}
              required
            />
          </label>

          <label className="form-field">
            <span>成交價</span>
            <input
              type="number"
              min="0"
              step="any"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              disabled={isSubmitting}
              required
            />
          </label>

          <label className="form-field">
            <span>手續費</span>
            <input
              type="number"
              min="0"
              step="any"
              value={fees}
              onChange={(event) => setFees(event.target.value)}
              disabled={isSubmitting}
            />
          </label>

          <label className="form-field">
            <span>備註</span>
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={isSubmitting}
            />
          </label>
          {REPORT_V2_UI_ENABLED ? (
            <TradeExecutionFields draft={execution} disabled={isSubmitting}
              onChange={(field, value) => setExecution((current) => ({ ...current, [field]: value }))} />
          ) : null}
        </div>

        <div className="derived-preview">
          <div className="derived-card">
            <span>交易總額</span>
            <strong>{formatCurrencyRounded(netAmount, holding.currency)}</strong>
            <small>
              毛額 {formatCurrencyRounded(grossAmount, holding.currency)} · 手續費 {formatCurrencyRounded(feesValue, holding.currency)}
            </small>
          </div>
          <div className="derived-card">
            <span>現金流向</span>
            <strong>{getAccountSourceLabel(settlementAccountSource)}</strong>
            <small>{transactionType === 'buy' ? `買入會扣減 ${settlementCurrency} 現金` : `賣出會增加 ${settlementCurrency} 現金`}</small>
          </div>
        </div>

        {executionError ?? error ? <p className="status-message status-message-error">{executionError ?? error}</p> : null}

        <div className="form-actions">
          <button className="button button-primary" type="submit" disabled={isSubmitting}>
            {isSubmitting ? '儲存中...' : submitLabel}
          </button>
          {onDelete ? (
            <button
              className="button button-secondary button-danger-text"
              type="button"
              onClick={() => void onDelete()}
              disabled={isSubmitting || isDeleting}
            >
              {isDeleting ? '刪除中...' : deleteLabel}
            </button>
          ) : null}
          <button className="button button-secondary" type="button" onClick={onCancel} disabled={isSubmitting}>
            取消
          </button>
        </div>
      </form>
    </section>
  );
}
