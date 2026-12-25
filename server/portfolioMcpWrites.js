import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import * as z from "zod/v4";
import { getHongKongDateKey } from "../src/lib/dates.js";
import {
  buildOpeningLedgerSeed,
  runLedgerRebuild,
  sortLedgerForRebuild
} from "../src/lib/portfolio/transactionRebuild.js";
import {
  SETTLEMENT_CURRENCY,
  calculateSettlementCashDelta
} from "../src/lib/portfolio/tradeSettlement.js";
import { EXECUTION_SOURCE_MAX_LENGTH, executionMatchesDate, executionTimeZones, parseTradeExecution } from "../src/lib/portfolio/tradeExecution.js";
import { credentialHash } from "./portfolioOAuthProvider.js";
const account = z.enum(["Futu", "IB", "Other"]);
const currency = z.enum(["HKD", "USD", "JPY"]);
const assetType = z.enum(["stock", "etf", "bond"]);
const documentId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.iso.date();
const note = z.string().trim().max(1e3);
const portfolioWriteInput = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create_trade"),
    symbol: z.string().trim().toUpperCase().max(40).regex(/^[A-Z0-9.^_/-]+$/),
    assetId: documentId.optional(),
    accountSource: account,
    settlementAccountSource: account.optional(),
    transactionType: z.enum(["buy", "sell"]),
    date,
    quantity: z.number().positive().max(Number.MAX_SAFE_INTEGER),
    price: z.number().positive().max(Number.MAX_SAFE_INTEGER),
    fees: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency,
    note: note.optional(),
    execution: z.strictObject({
      at: z.iso.datetime({ offset: true }),
      timeZone: z.enum(executionTimeZones.map((entry) => entry.value)),
      source: z.string().trim().max(EXECUTION_SOURCE_MAX_LENGTH).optional()
    }).optional().describe("Optional execution time, time zone and source, only when stated on the broker record. Never infer them.")
  }),
  z.strictObject({
    action: z.literal("update_note"),
    transactionId: documentId,
    note: note.min(1)
  })
]);
class PortfolioWriteError extends Error {
}
const DRAFT_SECONDS = 10 * 60;
function money(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
function label(value) {
  return typeof value === "string" ? value.trim() : "";
}
function time(value) {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  return label(value);
}
function rebuildEntry(id, data, today) {
  return {
    id,
    recordType: data.recordType === "asset_created" || data.recordType === "seed" ? data.recordType : "trade",
    transactionType: data.transactionType === "sell" ? "sell" : "buy",
    quantity: money(data.quantity),
    price: money(data.price),
    fees: money(data.fees),
    currency: label(data.currency).toUpperCase() || "HKD",
    date: label(data.date) || today,
    createdAt: time(data.createdAt)
  };
}
function resultFields(entry) {
  return {
    realizedPnlHKD: entry.realizedPnlHKD,
    quantityAfter: entry.quantityAfter,
    averageCostAfter: entry.averageCostAfter
  };
}
class PortfolioMcpWrites {
  constructor(db) {
    this.db = db;
  }
  db;
  async planNote(transaction, input) {
    const ref = this.db.collection("portfolio/app/assetTransactions").doc(input.transactionId);
    const snapshot = await transaction.get(ref);
    const entry = snapshot.data();
    if (!entry || entry.recordType !== "trade") {
      throw new PortfolioWriteError("\u627E\u4E0D\u5230\u53EF\u4FEE\u6539\u5099\u8A3B\u5605\u8CB7\u8CE3\u7D00\u9304\u3002");
    }
    const details = rebuildEntry(snapshot.id, entry, "");
    const preview = {
      action: input.action,
      transactionId: snapshot.id,
      symbol: label(entry.symbol),
      accountSource: label(entry.accountSource),
      date: details.date,
      transactionType: details.transactionType,
      quantity: details.quantity,
      price: details.price,
      currency: details.currency,
      previousNote: label(entry.note),
      note: input.note
    };
    return {
      preview,
      transactionId: snapshot.id,
      apply: () => transaction.update(ref, {
        note: input.note,
        updatedAt: FieldValue.serverTimestamp()
      })
    };
  }
  async planTrade(transaction, input, id, createdAt) {
    const assets = this.db.collection("portfolio/app/assets");
    const trades = this.db.collection("portfolio/app/assetTransactions");
    const candidates = input.assetId ? [await transaction.get(assets.doc(input.assetId))] : (await transaction.get(assets.where("symbol", "==", input.symbol))).docs;
    const matches = candidates.filter((doc) => doc.exists && label(doc.get("symbol")).toUpperCase() === input.symbol && doc.get("accountSource") === input.accountSource && assetType.safeParse(doc.get("assetType")).success && !doc.get("managedCrypto"));
    if (matches.length !== 1) {
      throw new PortfolioWriteError(matches.length ? "\u540C\u4E00\u5E33\u6236\u6709\u591A\u9805\u540C\u4EE3\u865F\u8CC7\u7522\uFF0C\u8ACB\u78BA\u8A8D\u8981\u8A18\u5165\u5605\u8CC7\u7522\u7DE8\u865F\u3002" : "\u5462\u500B\u5E33\u6236\u6435\u5514\u5230\u5C0D\u61C9\u5605\u80A1\u7968\u3001ETF \u6216\u50B5\u5238\u8CC7\u7522\u3002");
    }
    const asset = matches[0];
    const assetCurrency = label(asset.get("currency")).toUpperCase();
    if (input.currency !== assetCurrency) {
      throw new PortfolioWriteError(`\u6210\u4EA4\u5E63\u5225\u540C\u8CC7\u7522\u5E63\u5225\u4E0D\u7B26\uFF0C\u8A72\u8CC7\u7522\u4F7F\u7528 ${assetCurrency}\u3002`);
    }
    const execution = parseTradeExecution(input.execution);
    if (input.execution && (!execution || !executionMatchesDate(execution, input.date))) {
      throw new PortfolioWriteError("\u6210\u4EA4\u6642\u9593\u8207\u4EA4\u6613\u65E5\u671F\u4E0D\u7B26\uFF0C\u8ACB\u6838\u5C0D\u65E5\u671F\u53CA\u6642\u5340\u3002");
    }
    const settlementAccountSource = input.settlementAccountSource ?? input.accountSource;
    const trade = {
      assetId: asset.id,
      assetName: label(asset.get("name")),
      symbol: input.symbol,
      assetType: assetType.parse(asset.get("assetType")),
      accountSource: input.accountSource,
      settlementAccountSource,
      transactionType: input.transactionType,
      recordType: "trade",
      quantity: input.quantity,
      price: input.price,
      fees: input.fees,
      currency: input.currency,
      date: input.date,
      note: input.note ?? "",
      ...execution ? { execution } : {}
    };
    const cashDelta = calculateSettlementCashDelta(trade);
    if (!Number.isFinite(cashDelta) || Math.abs(cashDelta) > Number.MAX_SAFE_INTEGER) {
      throw new PortfolioWriteError("\u4EA4\u6613\u91D1\u984D\u8D85\u51FA\u53EF\u5B89\u5168\u8A18\u9304\u7BC4\u570D\u3002");
    }
    const cashAccounts = cashDelta ? (await transaction.get(assets.where("accountSource", "==", settlementAccountSource))).docs.filter((doc) => doc.get("assetType") === "cash" && label(doc.get("currency")).toUpperCase() === SETTLEMENT_CURRENCY && !doc.get("archivedAt") && !doc.get("archived") && !doc.get("managedCrypto")) : [];
    if (cashDelta && cashAccounts.length !== 1) {
      throw new PortfolioWriteError(`\u8ACB\u5148\u78BA\u8A8D ${settlementAccountSource} \u6709\u4E00\u500B\u53EF\u7528\u5605 ${SETTLEMENT_CURRENCY} \u7D50\u7B97\u73FE\u91D1\u5E33\u6236\u3002`);
    }
    const cash = cashAccounts[0];
    const cashBefore = cash ? money(cash.get("currentPrice")) : null;
    const cashAfter = cashBefore === null ? null : cashBefore + cashDelta;
    if (cashAfter !== null && (!Number.isFinite(cashAfter) || Math.abs(cashAfter) > Number.MAX_SAFE_INTEGER)) {
      throw new PortfolioWriteError("\u7D50\u7B97\u5F8C\u9918\u984D\u8D85\u51FA\u53EF\u5B89\u5168\u8A18\u9304\u7BC4\u570D\u3002");
    }
    const today = getHongKongDateKey(createdAt);
    const historyDocuments = (await transaction.get(trades.where("assetId", "==", asset.id))).docs.filter((doc) => doc.get("date") !== void 0);
    const historyById = new Map(historyDocuments.map((doc) => [doc.id, doc]));
    const history = historyDocuments.map((doc) => rebuildEntry(doc.id, doc.data(), today));
    const quantityBefore = money(asset.get("quantity"));
    const opening = buildOpeningLedgerSeed({
      id: asset.id,
      name: trade.assetName,
      symbol: trade.symbol,
      assetType: trade.assetType,
      accountSource: trade.accountSource,
      currency: assetCurrency,
      quantity: quantityBefore,
      averageCost: money(asset.get("averageCost"))
    }, history, today);
    const seedRef = trades.doc(`mcp_seed_${id}`);
    const tradeRef = trades.doc(`mcp_trade_${id}`);
    const entries = sortLedgerForRebuild([
      ...history,
      ...opening ? [{ ...opening, id: seedRef.id }] : [],
      { ...trade, id: tradeRef.id, createdAt: createdAt.toISOString() }
    ]);
    let rebuilt;
    try {
      rebuilt = runLedgerRebuild(entries);
    } catch (error) {
      throw new PortfolioWriteError(error instanceof Error ? error.message : "\u672A\u80FD\u91CD\u7B97\u4EA4\u6613\u7D00\u9304\u3002");
    }
    const tradeResult = rebuilt.txResults.find((entry) => entry.id === tradeRef.id);
    const preview = {
      action: input.action,
      ...trade,
      quantityBefore,
      quantityAfter: rebuilt.finalQuantity,
      averageCostAfter: rebuilt.finalAverageCost,
      realizedPnlHKD: tradeResult.realizedPnlHKD,
      settlementCurrency: SETTLEMENT_CURRENCY,
      cashAccountId: cash?.id ?? null,
      cashDelta,
      cashBefore,
      cashAfter
    };
    return {
      preview,
      transactionId: tradeRef.id,
      apply: () => {
        const stamp = Timestamp.fromDate(createdAt);
        const updatedAt = FieldValue.serverTimestamp();
        transaction.update(asset.ref, {
          quantity: rebuilt.finalQuantity,
          averageCost: rebuilt.finalAverageCost,
          currentPrice: rebuilt.finalLatestTradePrice,
          lastPriceUpdatedAt: updatedAt,
          archivedAt: rebuilt.finalQuantity === 0 ? updatedAt : FieldValue.delete(),
          updatedAt
        });
        for (const entry of rebuilt.txResults) {
          const fields = resultFields(entry);
          if (entry.id === tradeRef.id) {
            transaction.create(tradeRef, { ...trade, ...fields, createdAt: stamp, updatedAt });
          } else if (entry.id === seedRef.id && opening) {
            transaction.create(seedRef, { ...opening, ...fields, createdAt: stamp, updatedAt });
          } else {
            const previous = historyById.get(entry.id);
            if (Object.entries(fields).some(([key, value]) => previous.get(key) !== value)) {
              transaction.update(previous.ref, { ...fields, updatedAt });
            }
          }
        }
        if (cash && cashAfter !== null) {
          transaction.update(cash.ref, {
            quantity: 1,
            averageCost: cashAfter,
            currentPrice: cashAfter,
            lastPriceUpdatedAt: updatedAt,
            archivedAt: FieldValue.delete(),
            updatedAt
          });
        }
      }
    };
  }
  plan(transaction, input, id, createdAt) {
    return input.action === "create_trade" ? this.planTrade(transaction, input, id, createdAt) : this.planNote(transaction, input);
  }
  async prepare(grantId, input) {
    const draftId = randomUUID();
    const preparedAt = /* @__PURE__ */ new Date();
    const expiresAt = new Date(preparedAt.getTime() + DRAFT_SECONDS * 1e3);
    const draftRef = this.db.collection("portfolioMcpWrites").doc(credentialHash(draftId));
    const preview = await this.db.runTransaction(async (transaction) => {
      const { preview: preview2 } = await this.plan(transaction, input, draftId, preparedAt);
      transaction.create(draftRef, {
        grantId,
        input,
        previewHash: credentialHash(JSON.stringify(preview2)),
        preparedAt: Timestamp.fromDate(preparedAt),
        expiresAt: Timestamp.fromDate(expiresAt)
      });
      return preview2;
    });
    return { draftId, expiresAt: expiresAt.toISOString(), preview };
  }
  async commit(grantId, draftId, assertAuthorized) {
    const draftRef = this.db.collection("portfolioMcpWrites").doc(credentialHash(draftId));
    return this.db.runTransaction(async (transaction) => {
      await assertAuthorized(transaction);
      const draft = (await transaction.get(draftRef)).data();
      if (!draft || draft.grantId !== grantId) {
        throw new PortfolioWriteError("\u6435\u5514\u5230\u5462\u6B21\u9023\u63A5\u5605\u4EA4\u6613\u9810\u89BD\u3002");
      }
      if (draft.receipt) return { ...draft.receipt, alreadySaved: true };
      if (draft.expiresAt.toMillis() <= Date.now()) {
        throw new PortfolioWriteError("\u4EA4\u6613\u9810\u89BD\u5DF2\u904E\u671F\uFF0C\u8ACB\u91CD\u65B0\u9810\u89BD\u53CA\u78BA\u8A8D\u3002");
      }
      const input = portfolioWriteInput.parse(draft.input);
      const plan = await this.plan(transaction, input, draftId, draft.preparedAt.toDate());
      if (credentialHash(JSON.stringify(plan.preview)) !== draft.previewHash) {
        throw new PortfolioWriteError("\u76F8\u95DC\u8CC7\u6599\u5DF2\u6709\u8B8A\u66F4\uFF0C\u8ACB\u91CD\u65B0\u9810\u89BD\u53CA\u78BA\u8A8D\u3002");
      }
      const receipt = { action: input.action, transactionId: plan.transactionId };
      plan.apply();
      transaction.set(draftRef, { grantId, receipt, committedAt: FieldValue.serverTimestamp() });
      return { ...receipt, alreadySaved: false };
    });
  }
}
export {
  PortfolioMcpWrites,
  PortfolioWriteError,
  portfolioWriteInput
};
