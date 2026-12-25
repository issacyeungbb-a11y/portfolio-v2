/** 測試用的記憶體資料庫替身；只支援月報 2.0 用到的讀寫方法，並拒絕覆蓋以新增方式建立的文件。 */
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';

type Row = Record<string, unknown>;
type Filter = [field: string | null, operator: string, value: string];

export function memoryDb(seed: Record<string, Row>) {
  const data = new Map(Object.entries(seed));
  const document = (path: string): any => ({
    path, id: path.split('/').at(-1), collection: (name: string) => collection(`${path}/${name}`),
    get: async () => ({ exists: data.has(path), id: path.split('/').at(-1), data: () => data.get(path) }),
  });
  const collection = (path: string, filters: Filter[] = []): any => ({
    doc: (id: string) => document(`${path}/${id}`),
    where: (field: unknown, operator: string, value: string) => collection(path, [...filters, [typeof field === 'string' ? field : null, operator, value]]),
    get: async () => ({
      docs: [...data.entries()].filter(([key]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
        .map(([key, value]) => ({ id: key.slice(path.length + 1), data: () => value }))
        .filter((entry) => filters.every(([field, operator, value]) => {
          const actual = String(field === null ? entry.id : entry.data()[field]);
          return operator === '>=' ? actual >= value : operator === '<=' ? actual <= value : operator === '<' ? actual < value : actual === value;
        })),
    }),
  });
  const db = {
    collection,
    runTransaction: async (run: (transaction: unknown) => Promise<unknown>) => run({
      get: (reference: { get: () => Promise<unknown> }) => reference.get(),
      set: (reference: { path: string }, value: Row) => { data.set(reference.path, value); },
      create: (reference: { path: string }, value: Row) => { assert.equal(data.has(reference.path), false, '不可覆蓋既有文件'); data.set(reference.path, value); },
    }),
  };
  return { db: db as unknown as Firestore, data };
}
