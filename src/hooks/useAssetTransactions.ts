import { useEffect, useState } from 'react';

import type { AssetTransactionEntry, TradeExecution } from '../types/portfolio';
import {
  createAssetTransaction,
  deleteAssetTransaction,
  getAssetTransactionsErrorMessage,
  loadMoreTransactions as loadMoreAssetTransactions,
  subscribeToAssetTransactions,
  updateAssetTransaction,
} from '../lib/firebase/assetTransactions';

type AssetTransactionsStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 表單提交的內容；成交資料沒有提供即不改動，null 代表清除。 */
export type AssetTransactionDraft = Omit<AssetTransactionEntry, 'id' | 'createdAt' | 'updatedAt' | 'realizedPnlHKD' | 'execution'> & {
  execution?: TradeExecution | null;
};

interface AssetTransactionsState {
  status: AssetTransactionsStatus;
  entries: AssetTransactionEntry[];
  error: string | null;
}

export function useAssetTransactions(options: { limitCount?: number } = {}) {
  const [state, setState] = useState<AssetTransactionsState>({
    status: 'loading',
    entries: [],
    error: null,
  });

  useEffect(() => {
    setState((current) => ({
      status: 'loading',
      entries: current.entries,
      error: null,
    }));

    const unsubscribe = subscribeToAssetTransactions(
      (entries) => {
        setState({
          status: 'ready',
          entries,
          error: null,
        });
      },
      (error) => {
        setState({
          status: 'error',
          entries: [],
          error: getAssetTransactionsErrorMessage(error),
        });
      },
      options,
    );

    return unsubscribe;
  }, [options.limitCount]);

  async function addTransaction(
    entry: AssetTransactionDraft,
  ) {
    try {
      await createAssetTransaction(entry);
    } catch (error) {
      const message = getAssetTransactionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  async function editTransaction(
    entryId: string,
    entry: AssetTransactionDraft,
  ) {
    try {
      await updateAssetTransaction(entryId, entry);
    } catch (error) {
      const message = getAssetTransactionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  async function removeTransaction(entryId: string) {
    try {
      await deleteAssetTransaction(entryId);
    } catch (error) {
      const message = getAssetTransactionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  async function loadMoreTransactions(cursor: { date: string }) {
    try {
      return await loadMoreAssetTransactions(cursor);
    } catch (error) {
      const message = getAssetTransactionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  return {
    ...state,
    addTransaction,
    editTransaction,
    loadMoreTransactions,
    removeTransaction,
  };
}
