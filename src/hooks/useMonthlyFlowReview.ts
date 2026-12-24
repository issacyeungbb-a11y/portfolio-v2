import { useCallback, useEffect, useState } from 'react';
import { callPortfolioFunction } from '../lib/api/vercelFunctions';
import type { FlowAnnotation, MonthlyFlowReviewView } from '../types/reportV2';

export type FlowReviewChange =
  | { action: 'annotate'; recordId: string; annotation: FlowAnnotation }
  | { action: 'confirm'; accountSource: string; digest: string }
  | { action: 'unconfirm'; accountSource: string };

/** 讀取及更新某月份的流水核對紀錄。只會寫入獨立的核對紀錄，不會改動原始流水。 */
export function useMonthlyFlowReview(month: string, enabled: boolean) {
  const [view, setView] = useState<MonthlyFlowReviewView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    setBusy(true);
    setError(null);
    try {
      const payload = await callPortfolioFunction('monthly-flow-review', { month }) as { view: MonthlyFlowReviewView };
      if (isActive()) setView(payload.view);
    } catch (nextError) {
      if (isActive()) { setView(null); setError(nextError instanceof Error ? nextError.message : '未能讀取流水核對資料。'); }
    } finally {
      if (isActive()) setBusy(false);
    }
  }, [month]);

  useEffect(() => {
    setView(null);
    if (!enabled) return;
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [enabled, load]);

  const change = useCallback(async (next: FlowReviewChange) => {
    if (!view) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await callPortfolioFunction('manual-monthly-analysis', {
        reportVersion: 2, month, expectedVersion: view.review.version, ...next,
      }) as { view: MonthlyFlowReviewView };
      setView(payload.view);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : '未能儲存核對紀錄。');
    } finally {
      setBusy(false);
    }
  }, [month, view]);

  return { view, busy, error, reload: () => void load(), change: (next: FlowReviewChange) => void change(next) };
}
