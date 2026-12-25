import { useCallback, useEffect, useState } from 'react';
import { callPortfolioFunction } from '../lib/api/vercelFunctions';
import type { ReportSettingsChange, ReportSettingsView } from '../types/reportV2Settings';

/** 政策組合、交易理由、換倉連結及風險設定。只寫入獨立設定，不會改動成交、持倉或已保存的月報。 */
export function useReportSettings(month: string, enabled: boolean) {
  const [view, setView] = useState<ReportSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    setBusy(true);
    setError(null);
    try {
      const payload = await callPortfolioFunction('report-settings', { month }) as { settings: ReportSettingsView };
      if (isActive()) setView(payload.settings);
    } catch (nextError) {
      if (isActive()) { setView(null); setError(nextError instanceof Error ? nextError.message : '未能讀取設定。'); }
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

  const change = useCallback(async (next: ReportSettingsChange) => {
    if (!view) return;
    setSaving(true);
    setBusy(true);
    setError(null);
    try {
      const expectedVersion = next.action === 'policy-add' ? view.policy.version : next.action.startsWith('risk-') ? view.risk.version : view.decisions.version;
      const payload = await callPortfolioFunction('manual-monthly-analysis', { reportVersion: 2, month, expectedVersion, ...next }) as { settings: ReportSettingsView };
      setView(payload.settings);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : '未能儲存設定。');
    } finally {
      setSaving(false);
      setBusy(false);
    }
  }, [month, view]);

  return { view, busy, saving, error, reload: () => void load(), change: (next: ReportSettingsChange) => void change(next) };
}
