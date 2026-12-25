import { Timestamp, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { resolveReportMonth } from '../src/lib/reportV2/period.js';

export class ReportV2Error extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ReportV2Error';
    this.status = status;
  }
}

export interface ReportV2Dependencies { db?: Firestore; now?: () => number }
export type Stored = { id: string } & Record<string, unknown>;

export const reportPortfolioRef = (db: Firestore): DocumentReference => db.collection('portfolio').doc('app');

export const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
export const numeric = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
export const instant = (value: unknown) => (value instanceof Timestamp ? value.toDate().toISOString() : text(value));
export const rows = (query: { docs: Array<{ id: string; data: () => Record<string, unknown> }> }): Stored[] =>
  query.docs.map((entry) => ({ ...entry.data(), id: entry.id }));

export function parseMonth(month: unknown, now: number): string {
  try { return resolveReportMonth(month, now); }
  catch (error) { throw new ReportV2Error(error instanceof Error ? error.message : '報告月份無效。'); }
}
