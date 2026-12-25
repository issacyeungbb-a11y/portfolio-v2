import { useEffect, useMemo, useState } from 'react';

import { ImportPreviewEditor } from '../import/ImportPreviewEditor';
import { usePortfolioAssets } from '../../hooks/usePortfolioAssets';
import { callPortfolioFunction } from '../../lib/api/vercelFunctions';
import { getHongKongDateKey } from '../../lib/dates';
import { createAssetTransaction, getAssetTransactionsErrorMessage } from '../../lib/firebase/assetTransactions';
import { createPortfolioAsset, getFirebaseAssetsErrorMessage } from '../../lib/firebase/assets';
import type {
  AccountSource,
  AssetTransactionType,
  AssetType,
  Holding,
  PortfolioAssetInput,
} from '../../types/portfolio';
import type {
  ImportPreviewClassification,
  ImportPreviewItem,
  ParseTransactionsCommandRequest,
  ParseTransactionsCommandResponse,
} from '../../types/extractAssets';
import {
  DEFAULT_TRADE_CURRENCY,
  inferTradeCurrencyFromSymbol,
  resolveTradeCurrency,
  toTradeCurrency,
} from '../../lib/portfolio/tradeCurrency';
import { buildTradeExecution } from '../../lib/portfolio/tradeExecution';
import { REPORT_V2_UI_ENABLED } from '../../lib/reportV2Flag';

type InputMode = 'ai' | 'manual';

const LOCKED_CASH_ACCOUNT_SOURCES: AccountSource[] = ['IB', 'Futu', 'Crypto'];
// 所有帳戶的現金池統一係 USD；交易本身的計價幣別跟上市市場（見 tradeCurrency.ts），
// 寫入時會由交易幣別折算返 USD 扣數。
const SETTLEMENT_CURRENCY = 'USD';

function normalizeUppercase(value: string) {
  return value.trim().toUpperCase();
}

function buildHoldingLookupKey(symbol: string, accountSource: AccountSource) {
  return `${symbol.trim().toUpperCase()}::${accountSource}`;
}

function selectDefaultCashAccountSource(
  preferredAccountSource: AccountSource,
  availableCashAccountSources: AccountSource[],
) {
  if (availableCashAccountSources.includes(preferredAccountSource)) {
    return preferredAccountSource;
  }

  return availableCashAccountSources[0] ?? '';
}

function createBlankItem(
  index: number,
  assetAccountSource: AccountSource,
  settlementAccountSource: AccountSource | '',
  classification: ImportPreviewClassification = 'new_asset',
): ImportPreviewItem {
  return {
    id: `manual-${index}-${Date.now()}`,
    name: '',
    ticker: '',
    type: '',
    classification,
    existingAssetId: '',
    assetAccountSource,
    settlementAccountSource,
    transactionType: 'buy',
    quantity: '',
    currency: DEFAULT_TRADE_CURRENCY,
    price: '',
    fees: '0',
    date: getHongKongDateKey(),
    note: '',
  };
}

function createPresetExistingTransactionItem(
  holding: Holding,
  settlementAccountSource: AccountSource | '',
): ImportPreviewItem {
  return {
    id: `preset-${holding.id}`,
    name: holding.name,
    ticker: holding.symbol,
    type: holding.assetType,
    classification: 'existing_transaction',
    existingAssetId: holding.id,
    assetAccountSource: holding.accountSource,
    settlementAccountSource,
    transactionType: 'buy',
    quantity: '',
    currency: resolveTradeCurrency({
      symbol: holding.symbol,
      assetType: holding.assetType,
      holdingCurrency: holding.currency,
    }),
    price: '',
    fees: '0',
    date: getHongKongDateKey(),
    note: '',
  };
}

function buildPreviewItemFromTransaction(
  itemId: string,
  entry: ParseTransactionsCommandResponse['transactions'][number],
  classification: ImportPreviewClassification,
  assetAccountSource: AccountSource,
  settlementAccountSource: AccountSource | '',
  existingAssetId = '',
  matchedHolding?: Holding,
) {
  return {
    id: itemId,
    name: entry.name ?? '',
    ticker: entry.ticker ?? '',
    type: entry.type ?? '',
    classification,
    existingAssetId,
    assetAccountSource,
    settlementAccountSource,
    transactionType: entry.transactionType ?? '',
    quantity: entry.quantity == null ? '' : String(entry.quantity),
    currency: resolveTradeCurrency({
      symbol: entry.ticker ?? matchedHolding?.symbol ?? '',
      assetType: entry.type ?? matchedHolding?.assetType ?? '',
      holdingCurrency: matchedHolding?.currency,
      parsedCurrency: entry.currency,
    }),
    price: entry.price == null ? '' : String(entry.price),
    fees: entry.fees == null ? '0' : String(entry.fees),
    date: entry.date ?? getHongKongDateKey(),
    note: entry.note ?? '',
  } satisfies ImportPreviewItem;
}

function getMissingPreviewFields(item: ImportPreviewItem) {
  const missing: string[] = [];

  if (!item.name.trim()) {
    missing.push('名稱');
  }
  if (!item.ticker.trim()) {
    missing.push('Ticker');
  }
  if (!item.type) {
    missing.push('類型');
  }
  if (!item.assetAccountSource) {
    missing.push('資產帳戶');
  }
  if (!item.settlementAccountSource) {
    missing.push('現金帳戶');
  }
  if (item.classification === 'existing_transaction' && !item.existingAssetId) {
    missing.push('對應資產');
  }
  if (!item.transactionType) {
    missing.push('交易類型');
  }
  if (!item.quantity.trim()) {
    missing.push('數量');
  }
  if (!item.currency.trim()) {
    missing.push('幣別');
  }
  if (!item.price.trim()) {
    missing.push('成交價');
  }
  if (!item.date.trim()) {
    missing.push('日期');
  }

  return missing;
}

// 畫面上揀咗嘅幣別優先（用家可以人手改正舊資產記錯幣別的情況），
// 只有欄位空白或者唔係支援幣別時，先重新推斷。
function getItemTradeCurrency(item: ImportPreviewItem, holding?: Holding) {
  return (
    toTradeCurrency(item.currency) ??
    resolveTradeCurrency({
      symbol: item.ticker || holding?.symbol || '',
      assetType: item.type || holding?.assetType || '',
      holdingCurrency: holding?.currency,
    })
  );
}

/** 新版畫面關閉時不會有成交資料；填寫不全時先拒絕，不寫入任何紀錄。 */
function getItemExecution(item: ImportPreviewItem) {
  return REPORT_V2_UI_ENABLED
    ? buildTradeExecution({ localTime: item.executedLocalTime, timeZone: item.executedTimeZone, source: item.executionSource, date: item.date })
    : null;
}

function assertTransactionType(value: ImportPreviewItem['transactionType']): AssetTransactionType {
  if (value === 'buy' || value === 'sell') {
    return value;
  }

  throw new Error('交易類型未設定，請先揀選買入或賣出。');
}

interface TransactionInputPanelProps {
  onClose: () => void;
  presetHolding?: Holding | null;
}

export function TransactionInputPanel({ onClose, presetHolding = null }: TransactionInputPanelProps) {
  const { holdings } = usePortfolioAssets();
  const tradeableHoldings = useMemo(
    () => holdings.filter((holding) => holding.assetType !== 'cash'),
    [holdings],
  );
  const holdingsById = useMemo(
    () => new Map(tradeableHoldings.map((holding) => [holding.id, holding])),
    [tradeableHoldings],
  );
  const holdingsByTickerAndSource = useMemo(
    () =>
      new Map(
        tradeableHoldings.map((holding) => [
          buildHoldingLookupKey(holding.symbol, holding.accountSource),
          holding,
        ] as const),
      ),
    [tradeableHoldings],
  );
  const lockedCashHoldings = useMemo(
    () =>
      holdings.filter(
        (holding) =>
          holding.assetType === 'cash' &&
          LOCKED_CASH_ACCOUNT_SOURCES.includes(holding.accountSource) &&
          holding.currency === SETTLEMENT_CURRENCY,
      ),
    [holdings],
  );
  const availableCashAccountSources = useMemo(
    () => Array.from(new Set(lockedCashHoldings.map((holding) => holding.accountSource))),
    [lockedCashHoldings],
  );
  const defaultAssetAccountSource = useMemo(
    () => tradeableHoldings[0]?.accountSource ?? 'Other',
    [tradeableHoldings],
  );
  const defaultCashAccountSource = useMemo(
    () => selectDefaultCashAccountSource(defaultAssetAccountSource, availableCashAccountSources),
    [availableCashAccountSources, defaultAssetAccountSource],
  );
  // When trading from a preset holding the cash account is hidden, so settle
  // against the holding's own account (e.g. a Futu holding → Futu cash).
  const presetCashAccountSource = useMemo(
    () =>
      presetHolding
        ? selectDefaultCashAccountSource(presetHolding.accountSource, availableCashAccountSources)
        : defaultCashAccountSource,
    [availableCashAccountSources, defaultCashAccountSource, presetHolding],
  );
  const existingAssetOptions = useMemo(
    () =>
      tradeableHoldings.map((holding) => ({
        id: holding.id,
        label: `${holding.symbol} · ${holding.name} · ${holding.accountSource}`,
        accountSource: holding.accountSource,
        currency: holding.currency,
      })),
    [tradeableHoldings],
  );
  const [inputMode, setInputMode] = useState<InputMode>('ai');
  const [commandText, setCommandText] = useState('');
  const [extractStatus, setExtractStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [extractError, setExtractError] = useState<string | null>(null);
  const [previewItems, setPreviewItems] = useState<ImportPreviewItem[]>([]);
  const [confirmStatus, setConfirmStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [confirmSuccess, setConfirmSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (presetHolding) {
      setInputMode('manual');
      setPreviewItems([
        createPresetExistingTransactionItem(presetHolding, presetCashAccountSource),
      ]);
      setExtractStatus('idle');
      setExtractError(null);
      setConfirmStatus('idle');
      setConfirmError(null);
      setConfirmSuccess(null);
      return;
    }

    if (inputMode !== 'manual') {
      return;
    }

    setPreviewItems((current) =>
      current.length > 0
        ? current
        : [
            createBlankItem(
              0,
              defaultAssetAccountSource,
              defaultCashAccountSource,
              'new_asset',
            ),
          ],
    );
  }, [inputMode, defaultAssetAccountSource, defaultCashAccountSource, presetCashAccountSource, presetHolding]);

  function findMatchedHolding(symbol: string, accountSource: AccountSource) {
    const normalizedSymbol = normalizeUppercase(symbol);

    return (
      holdingsByTickerAndSource.get(buildHoldingLookupKey(normalizedSymbol, accountSource)) ??
      tradeableHoldings.find((holding) => holding.symbol === normalizedSymbol)
    );
  }

  function replaceItems(nextItems: ImportPreviewItem[]) {
    setPreviewItems(nextItems);
    setConfirmStatus('idle');
    setConfirmError(null);
    setConfirmSuccess(null);
  }

  function handleChangeItem(itemId: string, field: keyof ImportPreviewItem, value: string) {
    setPreviewItems((current) =>
      current.map((item) => {
        if (item.id !== itemId) {
          return item;
        }

        const nextValue = field === 'ticker' || field === 'currency' ? value.toUpperCase() : value;
        const updated = {
          ...item,
          [field]: nextValue,
        };

        // 改 ticker 或資產類型時重新推斷市場幣別，但只限使用者未曾自己改過幣別
        // （即現時幣別仍然等於舊 ticker 推斷出的結果），否則保留手動選擇。
        if (field === 'ticker' || field === 'type') {
          const previousInferred = inferTradeCurrencyFromSymbol(item.ticker, item.type);
          if (item.currency === previousInferred) {
            updated.currency = inferTradeCurrencyFromSymbol(updated.ticker, updated.type);
          }
        }

        if (field === 'classification' && value === 'new_asset') {
          updated.existingAssetId = '';
        }

        if (field === 'classification' && value === 'existing_transaction') {
          const matchedHolding = findMatchedHolding(
            updated.ticker,
            updated.assetAccountSource || defaultAssetAccountSource,
          );
          if (matchedHolding) {
            updated.existingAssetId = matchedHolding.id;
            updated.assetAccountSource = matchedHolding.accountSource;
            updated.currency = resolveTradeCurrency({
              symbol: matchedHolding.symbol,
              assetType: matchedHolding.assetType,
              holdingCurrency: matchedHolding.currency,
            });
          }
        }

        if (field === 'ticker' && item.classification === 'existing_transaction') {
          updated.existingAssetId = '';
        }

        if (field === 'existingAssetId') {
          const selectedHolding = holdingsById.get(value);
          if (selectedHolding) {
            updated.assetAccountSource = selectedHolding.accountSource;
            updated.ticker = selectedHolding.symbol;
            updated.name = item.name || selectedHolding.name;
            updated.type = item.type || selectedHolding.assetType;
            // 現有資產的 averageCost / currentPrice 都以資產本身幣別記錄，
            // 交易必須跟返同一個幣別先唔會撈亂平均成本。
            updated.currency = resolveTradeCurrency({
              symbol: selectedHolding.symbol,
              assetType: selectedHolding.assetType,
              holdingCurrency: selectedHolding.currency,
            });
          }
        }

        return updated;
      }),
    );
    setConfirmStatus('idle');
    setConfirmError(null);
    setConfirmSuccess(null);
  }

  function handleAddManualItem() {
    setPreviewItems((current) => [
      ...current,
      createBlankItem(
        current.length,
        defaultAssetAccountSource,
        defaultCashAccountSource,
        'new_asset',
      ),
    ]);
    setConfirmStatus('idle');
    setConfirmError(null);
    setConfirmSuccess(null);
  }

  function handleRemoveItem(itemId: string) {
    setPreviewItems((current) => current.filter((item) => item.id !== itemId));
    setConfirmStatus('idle');
    setConfirmError(null);
    setConfirmSuccess(null);
  }

  async function handleParseCommand() {
    if (!commandText.trim()) {
      setExtractStatus('error');
      setExtractError('請先輸入交易內容，再開始解析。');
      return;
    }

    setExtractStatus('loading');
    setExtractError(null);
    setConfirmStatus('idle');
    setConfirmError(null);
    setConfirmSuccess(null);

    try {
      const payload: ParseTransactionsCommandRequest = { text: commandText.trim() };
      const response = (await callPortfolioFunction(
        'parse-transactions-command',
        payload,
      )) as ParseTransactionsCommandResponse;

      const items = response.transactions.map((entry, index) => {
        const matchedHolding =
          entry.ticker == null ? undefined : findMatchedHolding(entry.ticker, defaultAssetAccountSource);

        return buildPreviewItemFromTransaction(
          `preview-transaction-${index}-${entry.ticker ?? 'item'}`,
          entry,
          matchedHolding ? 'existing_transaction' : 'new_asset',
          matchedHolding?.accountSource ?? defaultAssetAccountSource,
          defaultCashAccountSource,
          matchedHolding?.id ?? '',
          matchedHolding,
        );
      });

      replaceItems(items);
      setExtractStatus('success');
    } catch (error) {
      setExtractStatus('error');
      setExtractError(error instanceof Error ? error.message : '解析交易內容失敗，請稍後再試。');
    }
  }

  async function createAssetAndTrade(item: ImportPreviewItem) {
    if (item.transactionType !== 'buy') {
      throw new Error('新增資產只支援買入交易；如果係現有持倉買賣，請改揀「現有資產交易」。');
    }

    if (item.type === 'cash') {
      throw new Error('不可新增現金資產，請改用既有 IB、富途或穩定幣現金資產。');
    }

    const tradeCurrency = getItemTradeCurrency(item);

    const assetPayload: PortfolioAssetInput = {
      name: item.name.trim(),
      symbol: normalizeUppercase(item.ticker),
      assetType: item.type as Exclude<AssetType, 'cash'>,
      accountSource: item.assetAccountSource as AccountSource,
      currency: tradeCurrency,
      quantity: 0,
      averageCost: 0,
      currentPrice: 0,
    };
    const assetId = await createPortfolioAsset(assetPayload);
    const transactionType = assertTransactionType(item.transactionType);

    await createAssetTransaction({
      assetId,
      assetName: assetPayload.name,
      symbol: assetPayload.symbol,
      assetType: assetPayload.assetType,
      accountSource: assetPayload.accountSource,
      settlementAccountSource: item.settlementAccountSource as AccountSource,
      transactionType,
      quantity: Number(item.quantity),
      price: Number(item.price),
      fees: Number(item.fees) || 0,
      currency: tradeCurrency,
      date: item.date,
      note: item.note.trim() || undefined,
      execution: getItemExecution(item) ?? undefined,
    });
  }

  async function handleConfirm() {
    const invalidItem = previewItems.find((item) => getMissingPreviewFields(item).length > 0);

    if (invalidItem) {
      setConfirmStatus('error');
      setConfirmError('仍有缺少欄位，請先補齊再確認匯入。');
      return;
    }

    if (previewItems.length === 0) {
      setConfirmStatus('error');
      setConfirmError('未有可儲存的交易預覽。');
      return;
    }

    if (availableCashAccountSources.length === 0) {
      setConfirmStatus('error');
      setConfirmError('未找到既有的 IB、富途或穩定幣現金資產，暫時無法匯入交易。');
      return;
    }

    setConfirmStatus('loading');
    setConfirmError(null);
    setConfirmSuccess(null);

    try {
      let createdAssetCount = 0;
      let createdTransactionCount = 0;
      // 先核對全部成交資料，避免寫入一半才發現錯誤。
      previewItems.forEach(getItemExecution);

      for (const item of previewItems) {
        if (item.classification === 'new_asset') {
          await createAssetAndTrade(item);
          createdAssetCount += 1;
          createdTransactionCount += 1;
          continue;
        }

        const matchedHolding = holdingsById.get(item.existingAssetId);
        if (!matchedHolding) {
          throw new Error(`${item.ticker} 未揀選對應現有資產。`);
        }

        const transactionType = assertTransactionType(item.transactionType);

        await createAssetTransaction({
          assetId: matchedHolding.id,
          assetName: matchedHolding.name,
          symbol: matchedHolding.symbol,
          assetType: matchedHolding.assetType,
          accountSource: matchedHolding.accountSource,
          settlementAccountSource: item.settlementAccountSource as AccountSource,
          transactionType,
          quantity: Number(item.quantity),
          price: Number(item.price),
          fees: Number(item.fees) || 0,
          currency: getItemTradeCurrency(item, matchedHolding),
          date: item.date,
          note: item.note.trim() || undefined,
          execution: getItemExecution(item) ?? undefined,
        });
        createdTransactionCount += 1;
      }

      setConfirmStatus('success');
      setConfirmSuccess(
        createdAssetCount > 0
          ? `已新增 ${createdAssetCount} 項資產，並寫入 ${createdTransactionCount} 筆交易記錄。`
          : `已寫入 ${createdTransactionCount} 筆交易記錄。`,
      );
    } catch (error) {
      setConfirmStatus('error');
      const message =
        error instanceof Error
          ? error.message
          : previewItems.some((item) => item.classification === 'new_asset')
            ? getFirebaseAssetsErrorMessage(error)
            : getAssetTransactionsErrorMessage(error);
      setConfirmError(message);
    }
  }

  const hasPreviewItems = previewItems.length > 0;

  return (
    <section className="card">
      <div className="section-heading">
        <div>
          <h2>輸入交易</h2>
        </div>
        <button className="button button-secondary" type="button" onClick={onClose}>
          關閉
        </button>
      </div>

      {!presetHolding ? (
        <div className="import-mode-row" role="tablist" aria-label="選擇輸入方式">
          <button
            className={inputMode === 'ai' ? 'filter-chip active' : 'filter-chip'}
            type="button"
            onClick={() => setInputMode('ai')}
          >
            AI 文字輸入
          </button>
          <button
            className={inputMode === 'manual' ? 'filter-chip active' : 'filter-chip'}
            type="button"
            onClick={() => setInputMode('manual')}
          >
            手動輸入
          </button>
        </div>
      ) : null}

      {inputMode === 'ai' ? (
        <div className="prompt-box import-command-box">
          <strong>貼入交易描述</strong>
          <textarea
            value={commandText}
            onChange={(event) => setCommandText(event.target.value)}
            placeholder="例如：買入 TSLA 5 股，240 美元，手續費 1.5"
          />
          <div className="button-row">
            <button className="button button-primary" type="button" onClick={handleParseCommand}>
              {extractStatus === 'loading' ? '解析中...' : '開始解析'}
            </button>
            <button
              className="button button-secondary"
              type="button"
              onClick={() => {
                setCommandText('');
                setPreviewItems([]);
                setExtractStatus('idle');
                setExtractError(null);
              }}
            >
              清除
            </button>
          </div>
        </div>
      ) : (
        <div className="prompt-box import-command-box">
          <strong>{presetHolding ? `為 ${presetHolding.symbol} 輸入交易` : '手動輸入交易'}</strong>
          <div className="button-row">
            {!presetHolding ? (
              <button className="button button-secondary" type="button" onClick={handleAddManualItem}>
                新增一筆交易
              </button>
            ) : null}
            <button
              className="button button-secondary"
              type="button"
              onClick={() =>
                setPreviewItems(
                  presetHolding
                    ? [createPresetExistingTransactionItem(presetHolding, presetCashAccountSource)]
                    : [createBlankItem(0, defaultAssetAccountSource, defaultCashAccountSource)],
                )
              }
            >
              重設
            </button>
          </div>
        </div>
      )}

      {extractError ? <p className="status-message status-message-error">{extractError}</p> : null}
      {confirmError ? <p className="status-message status-message-error">{confirmError}</p> : null}
      {confirmSuccess ? <p className="status-message status-message-success">{confirmSuccess}</p> : null}

      {hasPreviewItems ? (
        <ImportPreviewEditor
          items={previewItems}
          existingAssetOptions={existingAssetOptions}
          cashAccountSources={availableCashAccountSources}
          onChangeItem={handleChangeItem}
          onRemoveItem={handleRemoveItem}
          onConfirm={handleConfirm}
          isConfirming={confirmStatus === 'loading'}
          confirmError={confirmError}
          confirmSuccess={confirmSuccess}
          lockedAsset={Boolean(presetHolding)}
        />
      ) : null}
    </section>
  );
}
