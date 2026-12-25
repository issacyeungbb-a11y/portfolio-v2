import { useEffect, useState } from 'react';

import type { AnalysisSession } from '../types/portfolio';
import {
  createAnalysisSession,
  deleteAnalysisSession,
  getAnalysisSessionsErrorMessage,
  subscribeToAnalysisSessions,
} from '../lib/firebase/analysisSessions';

type AnalysisSessionsStatus = 'idle' | 'loading' | 'ready' | 'error';

interface AnalysisSessionsState {
  status: AnalysisSessionsStatus;
  entries: AnalysisSession[];
  error: string | null;
}

export function useAnalysisSessions() {
  const [state, setState] = useState<AnalysisSessionsState>({
    status: 'loading',
    entries: [],
    error: null,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setState((current) => ({
      status: 'loading',
      entries: current.entries,
      error: null,
    }));

    const unsubscribe = subscribeToAnalysisSessions(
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
          error: getAnalysisSessionsErrorMessage(error),
        });
      },
    );

    return unsubscribe;
  }, [attempt]);

  async function addAnalysisSession(
    entry: Omit<AnalysisSession, 'id' | 'updatedAt' | 'createdAt'>,
  ) {
    try {
      await createAnalysisSession(entry);
    } catch (error) {
      const message = getAnalysisSessionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  async function removeAnalysisSession(sessionId: string) {
    try {
      await deleteAnalysisSession(sessionId);
    } catch (error) {
      const message = getAnalysisSessionsErrorMessage(error);
      setState((current) => ({
        ...current,
        error: message,
      }));
      throw new Error(message);
    }
  }

  return {
    ...state,
    /** 讀取失敗後，監聽已被中止，須重新訂閱。 */
    retry: () => setAttempt((current) => current + 1),
    addAnalysisSession,
    removeAnalysisSession,
  };
}
