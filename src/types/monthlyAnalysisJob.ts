export interface MonthlyAnalysisJob {
  id: string;
  coveredMonthKey: string;
  status: 'running' | 'succeeded' | 'failed';
  startedAt: number;
  finishedAt?: number;
  message?: string;
  sessionDocId?: string;
  isTimeoutFallback?: boolean;
  /** 投資月報 2.0；舊版工作沒有此欄。 */
  reportVersion?: 2;
}
