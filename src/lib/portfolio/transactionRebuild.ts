import type { AssetTransactionRecordType, AssetTransactionType, PortfolioAssetInput } from '../../types/portfolio';

// Static rates mirror FX_TO_HKD in src/lib/currency.ts — kept inline to preserve zero imports.
const FX_TO_HKD: Record<string, number> = { HKD: 1, USD: 7.8, JPY: 0.052 };

function convertToHKD(amount: number, currency: string) {
  const rate = FX_TO_HKD[currency.trim().toUpperCase()] ?? 1;
  return amount * rate;
}

export interface LedgerEntryForRebuild {
  id?: string;
  transactionType: AssetTransactionType;
  quantity: number;
  price: number;
  fees: number;
  currency: string;
  date: string;
  createdAt?: string;
  recordType: AssetTransactionRecordType;
}

export interface TxRebuildResult {
  id?: string;
  realizedPnlHKD: number;
  quantityAfter: number;
  averageCostAfter: number;
}

export interface LedgerSortable {
  recordType: AssetTransactionRecordType;
  date: string;
  createdAt?: string;
  id?: string;
}

// Baseline records describe holdings that already existed before any trade was
// recorded, so they must always rebuild before dated trades — otherwise a
// back-dated sell (date earlier than the auto-captured baseline) would sort
// ahead of the baseline and be measured against a zero opening position.
function rebuildOrderRank(recordType: AssetTransactionRecordType) {
  if (recordType === 'asset_created') {
    return 0;
  }

  if (recordType === 'seed') {
    return 1;
  }

  return 2;
}

// The opening baseline is the position that must have existed before the first
// recorded trade for the ledger to reconcile to the holding's current quantity:
//   current = opening + Σ(buys) − Σ(sells)  ⇒  opening = current − netTradeDelta
// Used to backfill a missing seed for legacy holdings whose earliest recorded
// trade is a sell with no preceding buy/seed (otherwise the rebuild starts from
// a zero position and wrongly rejects that historical sell).
export function computeOpeningBaselineQuantity(
  currentQuantity: number,
  trades: Array<{
    recordType: AssetTransactionRecordType;
    transactionType: AssetTransactionType;
    quantity: number;
  }>,
): number {
  const netTradeDelta = trades.reduce((sum, trade) => {
    if (trade.recordType !== 'trade') {
      return sum;
    }

    return sum + (trade.transactionType === 'buy' ? trade.quantity : -trade.quantity);
  }, 0);

  return currentQuantity - netTradeDelta;
}

export function buildOpeningLedgerSeed(
  holding: Pick<PortfolioAssetInput, 'name' | 'symbol' | 'assetType' | 'accountSource' | 'currency' | 'quantity' | 'averageCost'> & { id: string },
  trades: LedgerEntryForRebuild[],
  today: string,
) {
  if (trades.some((entry) => entry.recordType === 'seed')) return null;
  const quantity = computeOpeningBaselineQuantity(holding.quantity, trades);
  if (quantity <= 0) return null;

  const date = trades
    .filter((entry) => entry.recordType === 'trade')
    .map((entry) => entry.date)
    .sort()[0] ?? today;
  return {
    assetId: holding.id,
    assetName: holding.name,
    symbol: holding.symbol,
    assetType: holding.assetType,
    accountSource: holding.accountSource,
    transactionType: 'buy' as const,
    quantity,
    price: holding.averageCost,
    fees: 0,
    currency: holding.currency,
    date,
    note: '歷史持倉基線',
    recordType: 'seed' as const,
  };
}

export function sortLedgerForRebuild<T extends LedgerSortable>(entries: T[]): T[] {
  return [...entries].sort((left, right) => {
    const rankDiff = rebuildOrderRank(left.recordType) - rebuildOrderRank(right.recordType);
    if (rankDiff !== 0) {
      return rankDiff;
    }

    const dateDiff = left.date.localeCompare(right.date);
    if (dateDiff !== 0) {
      return dateDiff;
    }

    const createdDiff = (left.createdAt ?? '').localeCompare(right.createdAt ?? '');
    if (createdDiff !== 0) {
      return createdDiff;
    }

    return (left.id ?? '').localeCompare(right.id ?? '');
  });
}

export interface LedgerRebuildResult {
  finalQuantity: number;
  finalAverageCost: number;
  finalLatestTradePrice: number;
  txResults: TxRebuildResult[];
}

export function validateLedgerEntry(entry: LedgerEntryForRebuild, quantityBefore: number) {
  if (entry.recordType === 'asset_created') {
    return;
  }

  if (entry.quantity <= 0 || entry.price <= 0) {
    throw new Error('交易數量同成交價都必須大過 0。');
  }

  if (
    entry.recordType !== 'seed' &&
    entry.transactionType === 'sell' &&
    entry.quantity > quantityBefore
  ) {
    throw new Error('賣出數量不可大過當時持倉。');
  }
}

export interface AssetValueWeight {
  symbol: string;
  quantity: number;
  currentPrice: number;
  currency: string;
}

export interface ValueWeightedRiskResult {
  valueWeightedHighRisk: boolean;
  staleValuePct: number;
  largestStaleAssetSymbol?: string;
  largestStaleAssetPct?: number;
}

export function computeValueWeightedRisk(
  staleAssets: AssetValueWeight[],
  allNonCashAssets: AssetValueWeight[],
  fxRates: { USD: number; JPY: number; HKD?: number },
): ValueWeightedRiskResult {
  if (allNonCashAssets.length === 0) {
    return { valueWeightedHighRisk: false, staleValuePct: 0 };
  }

  const toHKD = (amount: number, currency: string) => {
    const cur = currency.trim().toUpperCase();
    if (cur === 'USD') return amount * fxRates.USD;
    if (cur === 'JPY') return amount * fxRates.JPY;
    return amount;
  };

  const totalHKD = allNonCashAssets.reduce((sum, a) => sum + toHKD(a.quantity * a.currentPrice, a.currency), 0);

  if (totalHKD <= 0) {
    return { valueWeightedHighRisk: false, staleValuePct: 0 };
  }

  const staleHKD = staleAssets.reduce((sum, a) => sum + toHKD(a.quantity * a.currentPrice, a.currency), 0);
  const staleValuePct = Math.round((staleHKD / totalHKD) * 100);
  let valueWeightedHighRisk = staleValuePct > 20;
  let largestStaleAssetSymbol: string | undefined;
  let largestStaleAssetPct: number | undefined;
  let largestAssetHKD = 0;

  for (const asset of staleAssets) {
    const assetHKD = toHKD(asset.quantity * asset.currentPrice, asset.currency);
    if (assetHKD > largestAssetHKD) {
      largestAssetHKD = assetHKD;
      largestStaleAssetSymbol = asset.symbol;
      largestStaleAssetPct = Math.round((assetHKD / totalHKD) * 100);
    }
    if (assetHKD / totalHKD > 0.15) {
      valueWeightedHighRisk = true;
    }
  }

  return { valueWeightedHighRisk, staleValuePct, largestStaleAssetSymbol, largestStaleAssetPct };
}

export function runLedgerRebuild(transactions: LedgerEntryForRebuild[]): LedgerRebuildResult {
  let quantity = 0;
  let averageCost = 0;
  let latestTradePrice = 0;
  const txResults: TxRebuildResult[] = [];

  for (const transaction of transactions) {
    validateLedgerEntry(transaction, quantity);

    let nextQuantity = quantity;
    let nextAverageCost = averageCost;
    let realizedPnl = 0;

    if (transaction.recordType === 'asset_created') {
      // no-op: placeholder record, no quantity or cost change
    } else if (transaction.recordType === 'seed') {
      nextQuantity = transaction.quantity;
      nextAverageCost =
        transaction.quantity === 0
          ? 0
          : ((transaction.quantity * transaction.price) + transaction.fees) / transaction.quantity;
    } else if (transaction.transactionType === 'buy') {
      nextQuantity = quantity + transaction.quantity;
      nextAverageCost =
        nextQuantity === 0
          ? 0
          : ((quantity * averageCost) +
              (transaction.quantity * transaction.price) +
              transaction.fees) /
            nextQuantity;
    } else {
      nextQuantity = Math.max(0, quantity - transaction.quantity);
      realizedPnl =
        (transaction.price - averageCost) * transaction.quantity - transaction.fees;
      nextAverageCost = nextQuantity === 0 ? 0 : averageCost;
    }

    latestTradePrice = transaction.price;
    quantity = nextQuantity;
    averageCost = nextAverageCost;

    txResults.push({
      id: transaction.id,
      realizedPnlHKD: convertToHKD(realizedPnl, transaction.currency),
      quantityAfter: nextQuantity,
      averageCostAfter: nextAverageCost,
    });
  }

  return {
    finalQuantity: quantity,
    finalAverageCost: averageCost,
    finalLatestTradePrice: latestTradePrice,
    txResults,
  };
}
