const FX_TO_HKD = { HKD: 1, USD: 7.8, JPY: 0.052 };
function convertToHKD(amount, currency) {
  const rate = FX_TO_HKD[currency.trim().toUpperCase()] ?? 1;
  return amount * rate;
}
function rebuildOrderRank(recordType) {
  if (recordType === "asset_created") {
    return 0;
  }
  if (recordType === "seed") {
    return 1;
  }
  return 2;
}
function computeOpeningBaselineQuantity(currentQuantity, trades) {
  const netTradeDelta = trades.reduce((sum, trade) => {
    if (trade.recordType !== "trade") {
      return sum;
    }
    return sum + (trade.transactionType === "buy" ? trade.quantity : -trade.quantity);
  }, 0);
  return currentQuantity - netTradeDelta;
}
function buildOpeningLedgerSeed(holding, trades, today) {
  if (trades.some((entry) => entry.recordType === "seed")) return null;
  const quantity = computeOpeningBaselineQuantity(holding.quantity, trades);
  if (quantity <= 0) return null;
  const date = trades.filter((entry) => entry.recordType === "trade").map((entry) => entry.date).sort()[0] ?? today;
  return {
    assetId: holding.id,
    assetName: holding.name,
    symbol: holding.symbol,
    assetType: holding.assetType,
    accountSource: holding.accountSource,
    transactionType: "buy",
    quantity,
    price: holding.averageCost,
    fees: 0,
    currency: holding.currency,
    date,
    note: "\u6B77\u53F2\u6301\u5009\u57FA\u7DDA",
    recordType: "seed"
  };
}
function sortLedgerForRebuild(entries) {
  return [...entries].sort((left, right) => {
    const rankDiff = rebuildOrderRank(left.recordType) - rebuildOrderRank(right.recordType);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const dateDiff = left.date.localeCompare(right.date);
    if (dateDiff !== 0) {
      return dateDiff;
    }
    const createdDiff = (left.createdAt ?? "").localeCompare(right.createdAt ?? "");
    if (createdDiff !== 0) {
      return createdDiff;
    }
    return (left.id ?? "").localeCompare(right.id ?? "");
  });
}
function validateLedgerEntry(entry, quantityBefore) {
  if (entry.recordType === "asset_created") {
    return;
  }
  if (entry.quantity <= 0 || entry.price <= 0) {
    throw new Error("\u4EA4\u6613\u6578\u91CF\u540C\u6210\u4EA4\u50F9\u90FD\u5FC5\u9808\u5927\u904E 0\u3002");
  }
  if (entry.recordType !== "seed" && entry.transactionType === "sell" && entry.quantity > quantityBefore) {
    throw new Error("\u8CE3\u51FA\u6578\u91CF\u4E0D\u53EF\u5927\u904E\u7576\u6642\u6301\u5009\u3002");
  }
}
function computeValueWeightedRisk(staleAssets, allNonCashAssets, fxRates) {
  if (allNonCashAssets.length === 0) {
    return { valueWeightedHighRisk: false, staleValuePct: 0 };
  }
  const toHKD = (amount, currency) => {
    const cur = currency.trim().toUpperCase();
    if (cur === "USD") return amount * fxRates.USD;
    if (cur === "JPY") return amount * fxRates.JPY;
    return amount;
  };
  const totalHKD = allNonCashAssets.reduce((sum, a) => sum + toHKD(a.quantity * a.currentPrice, a.currency), 0);
  if (totalHKD <= 0) {
    return { valueWeightedHighRisk: false, staleValuePct: 0 };
  }
  const staleHKD = staleAssets.reduce((sum, a) => sum + toHKD(a.quantity * a.currentPrice, a.currency), 0);
  const staleValuePct = Math.round(staleHKD / totalHKD * 100);
  let valueWeightedHighRisk = staleValuePct > 20;
  let largestStaleAssetSymbol;
  let largestStaleAssetPct;
  let largestAssetHKD = 0;
  for (const asset of staleAssets) {
    const assetHKD = toHKD(asset.quantity * asset.currentPrice, asset.currency);
    if (assetHKD > largestAssetHKD) {
      largestAssetHKD = assetHKD;
      largestStaleAssetSymbol = asset.symbol;
      largestStaleAssetPct = Math.round(assetHKD / totalHKD * 100);
    }
    if (assetHKD / totalHKD > 0.15) {
      valueWeightedHighRisk = true;
    }
  }
  return { valueWeightedHighRisk, staleValuePct, largestStaleAssetSymbol, largestStaleAssetPct };
}
function runLedgerRebuild(transactions) {
  let quantity = 0;
  let averageCost = 0;
  let latestTradePrice = 0;
  const txResults = [];
  for (const transaction of transactions) {
    validateLedgerEntry(transaction, quantity);
    let nextQuantity = quantity;
    let nextAverageCost = averageCost;
    let realizedPnl = 0;
    if (transaction.recordType === "asset_created") {
    } else if (transaction.recordType === "seed") {
      nextQuantity = transaction.quantity;
      nextAverageCost = transaction.quantity === 0 ? 0 : (transaction.quantity * transaction.price + transaction.fees) / transaction.quantity;
    } else if (transaction.transactionType === "buy") {
      nextQuantity = quantity + transaction.quantity;
      nextAverageCost = nextQuantity === 0 ? 0 : (quantity * averageCost + transaction.quantity * transaction.price + transaction.fees) / nextQuantity;
    } else {
      nextQuantity = Math.max(0, quantity - transaction.quantity);
      realizedPnl = (transaction.price - averageCost) * transaction.quantity - transaction.fees;
      nextAverageCost = nextQuantity === 0 ? 0 : averageCost;
    }
    latestTradePrice = transaction.price;
    quantity = nextQuantity;
    averageCost = nextAverageCost;
    txResults.push({
      id: transaction.id,
      realizedPnlHKD: convertToHKD(realizedPnl, transaction.currency),
      quantityAfter: nextQuantity,
      averageCostAfter: nextAverageCost
    });
  }
  return {
    finalQuantity: quantity,
    finalAverageCost: averageCost,
    finalLatestTradePrice: latestTradePrice,
    txResults
  };
}
export {
  buildOpeningLedgerSeed,
  computeOpeningBaselineQuantity,
  computeValueWeightedRisk,
  runLedgerRebuild,
  sortLedgerForRebuild,
  validateLedgerEntry
};
