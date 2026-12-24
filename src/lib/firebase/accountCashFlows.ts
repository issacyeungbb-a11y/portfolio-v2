import {
  addDoc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';

import type { AccountCashFlowEntry, AccountCashFlowType, AccountSource } from '../../types/portfolio';
import { getHongKongDateKey } from '../dates';
import { hasFirebaseConfig, missingFirebaseEnvKeys } from './client';
import { getSharedAccountCashFlowsCollectionRef } from './sharedPortfolio';
import { callPortfolioFunction } from '../api/vercelFunctions';

function createMissingConfigError() {
  return new Error(
    `Missing Firebase env vars: ${missingFirebaseEnvKeys.join(', ')}`,
  );
}

function sanitizeNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function sanitizeString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function sanitizeAccountSource(value: unknown): AccountSource {
  if (value === 'Futu' || value === 'IB' || value === 'Crypto' || value === 'Other') {
    return value;
  }

  return 'Other';
}

function sanitizeType(value: unknown): AccountCashFlowType {
  if (value === 'deposit' || value === 'withdrawal' || value === 'adjustment') {
    return value;
  }

  return 'deposit';
}

function formatTimestamp(value: unknown) {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }

  return typeof value === 'string' ? value : '';
}

function normalizeAccountCashFlow(
  id: string,
  value: Record<string, unknown>,
): AccountCashFlowEntry {
  return {
    id,
    accountSource: sanitizeAccountSource(value.accountSource),
    type: sanitizeType(value.type),
    amount: sanitizeNumber(value.amount),
    currency: sanitizeString(value.currency).toUpperCase() || 'HKD',
    date: sanitizeString(value.date) || getHongKongDateKey(),
    note: sanitizeString(value.note) || undefined,
    createdAt: formatTimestamp(value.createdAt),
    updatedAt: formatTimestamp(value.updatedAt),
  };
}

export function getAccountCashFlowsErrorMessage(error?: unknown) {
  if (!hasFirebaseConfig) {
    return `Firebase 尚未設定完成，請先填入 .env.local 或 .env 內的設定值：${missingFirebaseEnvKeys.join(', ')}`;
  }

  if (error instanceof Error) {
    if (error.message.includes('permission-denied')) {
      return 'Firestore 權限被拒絕，請確認 rules 已容許共享投資組合讀寫 `portfolio/app/accountCashFlows`。';
    }

    return error.message;
  }

  return '讀取或儲存資金流水失敗，請稍後再試。';
}

export function subscribeToAccountCashFlows(
  onData: (entries: AccountCashFlowEntry[]) => void,
  onError: (error: unknown) => void,
) {
  if (!hasFirebaseConfig) {
    throw createMissingConfigError();
  }

  const collectionRef = getSharedAccountCashFlowsCollectionRef();
  const cashFlowQuery = query(collectionRef, orderBy('date', 'desc'));

  return onSnapshot(
    cashFlowQuery,
    (snapshot) => {
      onData(
        snapshot.docs.map((entry) =>
          normalizeAccountCashFlow(entry.id, entry.data() as Record<string, unknown>),
        ),
      );
    },
    onError,
  );
}

export async function createAccountCashFlow(
  entry: Omit<AccountCashFlowEntry, 'id' | 'createdAt' | 'updatedAt'>,
) {
  if (entry.accountSource === 'Crypto' && (await callPortfolioFunction('crypto-management', { action: 'read' }) as { state: unknown }).state) throw new Error('Crypto 資金請於持倉管理中心記錄。');
  if (!hasFirebaseConfig) {
    throw createMissingConfigError();
  }

  const normalizedCurrency = entry.currency.trim().toUpperCase() || 'HKD';
  const parsedAmount = typeof entry.amount === 'number' ? entry.amount : Number(entry.amount);
  if (!Number.isFinite(parsedAmount)) {
    throw new Error('金額必須為有效數字。');
  }
  if (entry.type === 'deposit' || entry.type === 'withdrawal') {
    if (parsedAmount <= 0) {
      throw new Error('存款／提款金額必須大過零。');
    }
  } else if (entry.type === 'adjustment' && parsedAmount === 0) {
    throw new Error('調整金額不能為零。');
  }

  await addDoc(getSharedAccountCashFlowsCollectionRef(), {
    accountSource: entry.accountSource,
    type: entry.type,
    amount: parsedAmount,
    currency: normalizedCurrency,
    date: entry.date,
    note: entry.note?.trim() || '',
    // 只在有填寫時寫入，未啟用新版月報時文件欄位與以往相同。
    ...(entry.effectiveAt ? { effectiveAt: entry.effectiveAt } : {}),
    ...(entry.classification ? { classification: entry.classification } : {}),
    ...(entry.transferGroupId?.trim() ? { transferGroupId: entry.transferGroupId.trim() } : {}),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}
