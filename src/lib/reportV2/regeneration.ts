import type { MonthlyFlowReviewView, ReportFactsV2 } from '../../types/reportV2';
import type { ReportV2Changes } from '../../types/reportV2Phase4';
import { previewChanges } from './revisionDiff.js';

/** 重新生成的把關狀態；按鈕及生成入口必須共用，不可各自判斷。 */
export type RegenerationGate =
  | { status: 'first' } // 已確定沒有舊版，可直接生成。
  | { status: 'unknown'; error: string | null } // 未能確定有沒有舊版，不可生成。
  | { status: 'closed' } // 有舊版，未開啟差異預覽。
  | { status: 'loading' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; changes: ReportV2Changes };

export interface RegenerationInput {
  /** 已保存月報的讀取狀態；只有 ready 才可確定有沒有舊版。 */
  sessions: { status: 'idle' | 'loading' | 'ready' | 'error'; error: string | null };
  saved: { id: string; facts: ReportFactsV2 } | null;
  month: string;
  open: boolean;
  review: { view: Pick<MonthlyFlowReviewView, 'monthKey' | 'facts'> | null; busy: boolean; error: string | null };
}

const INCOMPLETE = '最新資料不完整，未能算出差異。';

export function regenerationGate({ sessions, saved, month, open, review }: RegenerationInput): RegenerationGate {
  if (sessions.status !== 'ready') return { status: 'unknown', error: sessions.status === 'error' ? sessions.error ?? '未能讀取已保存的月報。' : null };
  if (!saved) return { status: 'first' };
  if (!open) return { status: 'closed' };
  if (review.busy) return { status: 'loading' };
  if (review.error) return { status: 'failed', error: review.error };
  if (review.view?.monthKey !== month) return { status: 'loading' };
  try {
    return { status: 'ready', changes: previewChanges(saved.id, saved.facts, review.view.facts) };
  } catch {
    return { status: 'failed', error: INCOMPLETE };
  }
}

/** 是否可以送出生成要求：沒有舊版，或已列出差異並經使用者確認。 */
export function canStartGeneration(gate: RegenerationGate, confirmed: boolean) {
  return gate.status === 'first' || (gate.status === 'ready' && confirmed);
}
