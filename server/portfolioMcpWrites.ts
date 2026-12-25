import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import * as z from 'zod/v4';
import { getHongKongDateKey } from '../src/lib/dates.js';
import {
  buildOpeningLedgerSeed,
  runLedgerRebuild,
  sortLedgerForRebuild,
  type LedgerEntryForRebuild,
} from '../src/lib/portfolio/transactionRebuild.js';
import {
  SETTLEMENT_CURRENCY,
  calculateSettlementCashDelta,
} from '../src/lib/portfolio/tradeSettlement.js';
import { EXECUTION_SOURCE_MAX_LENGTH, executionMatchesDate, executionTimeZones, parseTradeExecution } from '../src/lib/portfolio/tradeExecution.js';
import { credentialHash } from './portfolioOAuthProvider.js';

const account = z.enum(['Futu', 'IB', 'Other']);
const currency = z.enum(['HKD', 'USD', 'JPY']);
const assetType = z.enum(['stock', 'etf', 'bond']);
const documentId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const date = z.iso.date();
const note = z.string().trim().max(1000);

export const portfolioWriteInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create_trade'),
    symbol: z.string().trim().toUpperCase().max(40).regex(/^[A-Z0-9.^_/-]+$/),
    assetId: documentId.optional(),
    accountSource: account,
    settlementAccountSource: account.optional(),
    transactionType: z.enum(['buy', 'sell']),
    date,
    quantity: z.number().positive().max(Number.MAX_SAFE_INTEGER),
    price: z.number().positive().max(Number.MAX_SAFE_INTEGER),
    fees: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency,
    note: note.optional(),
    execution: z.strictObject({
      at: z.iso.datetime({ offset: true }),
      timeZone: z.enum(executionTimeZones.map((entry) => entry.value)),
      source: z.string().trim().max(EXECUTION_SOURCE_MAX_LENGTH).optional(),
    }).optional().describe('Optional execution time, time zone and source, only when stated on the broker record. Never infer them.'),
  }),
  z.strictObject({
    action: z.literal('update_note'),
    transactionId: documentId,
    note: note.min(1),
  }),
]);

type WriteInput = z.infer<typeof portfolioWriteInput>;
type CreateTrade = Extract<WriteInput, { action: 'create_trade' }>;
type UpdateNote = Extract<WriteInput, { action: 'update_note' }>;
type StoredDocument = Record<string, unknown>;
type Receipt = { action: WriteInput['action']; transactionId: string };

export class PortfolioWriteError extends Error {}

const DRAFT_SECONDS = 10 * 60;

function money(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function time(value: unknown) {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  return label(value);
}

function rebuildEntry(id: string, data: StoredDocument, today: string): LedgerEntryForRebuild {
  return {
    id,
    recordType: data.recordType === 'asset_created' || data.recordType === 'seed'
      ? data.recordType
      : 'trade',
    transactionType: data.transactionType === 'sell' ? 'sell' : 'buy',
    quantity: money(data.quantity),
    price: money(data.price),
    fees: money(data.fees),
    currency: label(data.currency).toUpperCase() || 'HKD',
    date: label(data.date) || today,
    createdAt: time(data.createdAt),
  };
}

function resultFields(entry: ReturnType<typeof runLedgerRebuild>['txResults'][number]) {
  return {
    realizedPnlHKD: entry.realizedPnlHKD,
    quantityAfter: entry.quantityAfter,
    averageCostAfter: entry.averageCostAfter,
  };
}

export class PortfolioMcpWrites {
  constructor(private readonly db: Firestore) {}

  private async planNote(transaction: Transaction, input: UpdateNote) {
    const ref = this.db.collection('portfolio/app/assetTransactions').doc(input.transactionId);
    const snapshot = await transaction.get(ref);
    const entry = snapshot.data();
    if (!entry || entry.recordType !== 'trade') {
      throw new PortfolioWriteError('找不到可修改備註嘅買賣紀錄。');
    }
    const details = rebuildEntry(snapshot.id, entry, '');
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
      note: input.note,
    };
    return {
      preview,
      transactionId: snapshot.id,
      apply: () => transaction.update(ref, {
        note: input.note,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    };
  }

  private async planTrade(
    transaction: Transaction,
    input: CreateTrade,
    id: string,
    createdAt: Date,
  ) {
    const assets = this.db.collection('portfolio/app/assets');
    const trades = this.db.collection('portfolio/app/assetTransactions');
    const candidates = input.assetId
      ? [await transaction.get(assets.doc(input.assetId))]
      : (await transaction.get(assets.where('symbol', '==', input.symbol))).docs;
    const matches = candidates
      .filter((doc) => doc.exists && label(doc.get('symbol')).toUpperCase() === input.symbol &&
        doc.get('accountSource') === input.accountSource &&
        assetType.safeParse(doc.get('assetType')).success && !doc.get('managedCrypto'));
    if (matches.length !== 1) {
      throw new PortfolioWriteError(matches.length
        ? '同一帳戶有多項同代號資產，請確認要記入嘅資產編號。'
        : '呢個帳戶搵唔到對應嘅股票、ETF 或債券資產。');
    }

    const asset = matches[0];
    const assetCurrency = label(asset.get('currency')).toUpperCase();
    if (input.currency !== assetCurrency) {
      throw new PortfolioWriteError(`成交幣別同資產幣別不符，該資產使用 ${assetCurrency}。`);
    }
    const execution = parseTradeExecution(input.execution);
    if (input.execution && (!execution || !executionMatchesDate(execution, input.date))) {
      throw new PortfolioWriteError('成交時間與交易日期不符，請核對日期及時區。');
    }
    const settlementAccountSource = input.settlementAccountSource ?? input.accountSource;
    const trade = {
      assetId: asset.id,
      assetName: label(asset.get('name')),
      symbol: input.symbol,
      assetType: assetType.parse(asset.get('assetType')),
      accountSource: input.accountSource,
      settlementAccountSource,
      transactionType: input.transactionType,
      recordType: 'trade' as const,
      quantity: input.quantity,
      price: input.price,
      fees: input.fees,
      currency: input.currency,
      date: input.date,
      note: input.note ?? '',
      ...(execution ? { execution } : {}),
    };
    const cashDelta = calculateSettlementCashDelta(trade);
    if (!Number.isFinite(cashDelta) || Math.abs(cashDelta) > Number.MAX_SAFE_INTEGER) {
      throw new PortfolioWriteError('交易金額超出可安全記錄範圍。');
    }
    const cashAccounts = cashDelta
      ? (await transaction.get(assets.where('accountSource', '==', settlementAccountSource))).docs
        .filter((doc) => doc.get('assetType') === 'cash' &&
          label(doc.get('currency')).toUpperCase() === SETTLEMENT_CURRENCY &&
          !doc.get('archivedAt') && !doc.get('archived') && !doc.get('managedCrypto'))
      : [];
    if (cashDelta && cashAccounts.length !== 1) {
      throw new PortfolioWriteError(`請先確認 ${settlementAccountSource} 有一個可用嘅 ${SETTLEMENT_CURRENCY} 結算現金帳戶。`);
    }
    const cash = cashAccounts[0];
    const cashBefore = cash ? money(cash.get('currentPrice')) : null;
    const cashAfter = cashBefore === null ? null : cashBefore + cashDelta;
    if (cashAfter !== null && (!Number.isFinite(cashAfter) || Math.abs(cashAfter) > Number.MAX_SAFE_INTEGER)) {
      throw new PortfolioWriteError('結算後餘額超出可安全記錄範圍。');
    }

    const today = getHongKongDateKey(createdAt);
    const historyDocuments = (await transaction.get(trades.where('assetId', '==', asset.id))).docs
      .filter((doc) => doc.get('date') !== undefined);
    const historyById = new Map(historyDocuments.map((doc) => [doc.id, doc]));
    const history = historyDocuments.map((doc) => rebuildEntry(doc.id, doc.data(), today));
    const quantityBefore = money(asset.get('quantity'));
    const opening = buildOpeningLedgerSeed({
      id: asset.id,
      name: trade.assetName,
      symbol: trade.symbol,
      assetType: trade.assetType,
      accountSource: trade.accountSource,
      currency: assetCurrency,
      quantity: quantityBefore,
      averageCost: money(asset.get('averageCost')),
    }, history, today);
    const seedRef = trades.doc(`mcp_seed_${id}`);
    const tradeRef = trades.doc(`mcp_trade_${id}`);
    const entries = sortLedgerForRebuild([
      ...history,
      ...(opening ? [{ ...opening, id: seedRef.id }] : []),
      { ...trade, id: tradeRef.id, createdAt: createdAt.toISOString() },
    ]);
    let rebuilt: ReturnType<typeof runLedgerRebuild>;
    try {
      rebuilt = runLedgerRebuild(entries);
    } catch (error) {
      throw new PortfolioWriteError(error instanceof Error ? error.message : '未能重算交易紀錄。');
    }
    const tradeResult = rebuilt.txResults.find((entry) => entry.id === tradeRef.id)!;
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
      cashAfter,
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
          updatedAt,
        });
        for (const entry of rebuilt.txResults) {
          const fields = resultFields(entry);
          if (entry.id === tradeRef.id) {
            transaction.create(tradeRef, { ...trade, ...fields, createdAt: stamp, updatedAt });
          } else if (entry.id === seedRef.id && opening) {
            transaction.create(seedRef, { ...opening, ...fields, createdAt: stamp, updatedAt });
          } else {
            const previous = historyById.get(entry.id!)!;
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
            updatedAt,
          });
        }
      },
    };
  }

  private plan(transaction: Transaction, input: WriteInput, id: string, createdAt: Date) {
    return input.action === 'create_trade'
      ? this.planTrade(transaction, input, id, createdAt)
      : this.planNote(transaction, input);
  }

  async prepare(grantId: string, input: WriteInput) {
    const draftId = randomUUID();
    const preparedAt = new Date();
    const expiresAt = new Date(preparedAt.getTime() + DRAFT_SECONDS * 1000);
    const draftRef = this.db.collection('portfolioMcpWrites').doc(credentialHash(draftId));
    const preview = await this.db.runTransaction(async (transaction) => {
      const { preview } = await this.plan(transaction, input, draftId, preparedAt);
      transaction.create(draftRef, {
        grantId,
        input,
        previewHash: credentialHash(JSON.stringify(preview)),
        preparedAt: Timestamp.fromDate(preparedAt),
        expiresAt: Timestamp.fromDate(expiresAt),
      });
      return preview;
    });
    return { draftId, expiresAt: expiresAt.toISOString(), preview };
  }

  async commit(
    grantId: string,
    draftId: string,
    assertAuthorized: (transaction: Transaction) => Promise<void>,
  ) {
    const draftRef = this.db.collection('portfolioMcpWrites').doc(credentialHash(draftId));
    return this.db.runTransaction(async (transaction) => {
      await assertAuthorized(transaction);
      const draft = (await transaction.get(draftRef)).data();
      if (!draft || draft.grantId !== grantId) {
        throw new PortfolioWriteError('搵唔到呢次連接嘅交易預覽。');
      }
      if (draft.receipt) return { ...(draft.receipt as Receipt), alreadySaved: true };
      if (draft.expiresAt.toMillis() <= Date.now()) {
        throw new PortfolioWriteError('交易預覽已過期，請重新預覽及確認。');
      }
      const input = portfolioWriteInput.parse(draft.input);
      const plan = await this.plan(transaction, input, draftId, draft.preparedAt.toDate());
      if (credentialHash(JSON.stringify(plan.preview)) !== draft.previewHash) {
        throw new PortfolioWriteError('相關資料已有變更，請重新預覽及確認。');
      }
      const receipt: Receipt = { action: input.action, transactionId: plan.transactionId };
      plan.apply();
      transaction.set(draftRef, { grantId, receipt, committedAt: FieldValue.serverTimestamp() });
      return { ...receipt, alreadySaved: false };
    });
  }
}
