/**
 * 只供分析頁瀏覽器檢查使用的假 Firebase：資料全部放在本頁記憶體，不會連線。
 * 分析頁、讀取工具及接口呼叫均使用正式程式碼，只有這個套件被替換。
 */
type Row = Record<string, unknown>;
interface Reference { path: string }
interface Listener { path: string; next: (snapshot: unknown) => void; fail?: (error: Error) => void }

const data = new Map<string, Record<string, Row>>();
const failing = new Set<string>();
const held = new Set<string>();
const listeners = new Set<Listener>();
const pathOf = (parts: unknown[]) => parts.map((part) => (typeof part === 'string' ? part : (part as Reference).path ?? '')).filter(Boolean).join('/');

function emit(listener: Listener) {
  const name = listener.path.split('/').at(-1)!;
  if (held.has(name)) return;
  if (failing.has(name)) { listeners.delete(listener); listener.fail?.(new Error('模擬：未能讀取已保存的資料')); return; }
  const docs = Object.entries(data.get(name) ?? {}).map(([id, row]) => ({ id, exists: () => true, data: () => row }));
  listener.next({ docs, empty: docs.length === 0, size: docs.length, metadata: { fromCache: false }, exists: () => false, data: () => undefined, id: name });
}

/** 檢查腳本用以控制資料的入口。 */
export const control = {
  set(name: string, rows: Record<string, Row>) { data.set(name, rows); for (const entry of [...listeners]) if (entry.path.endsWith(name)) emit(entry); },
  fail(name: string, on: boolean) { if (on) failing.add(name); else failing.delete(name); },
  hold(name: string, on: boolean) { if (on) held.add(name); else { held.delete(name); for (const entry of [...listeners]) if (entry.path.endsWith(name)) emit(entry); } },
};

export class Timestamp { static now() { return new Timestamp(); } static fromDate() { return new Timestamp(); } toDate() { return new Date(0); } toMillis() { return 0; } }
export const collection = (...parts: unknown[]) => ({ path: pathOf(parts) });
export const doc = collection;
export const query = (reference: Reference) => reference;
export const orderBy = () => null;
export const where = orderBy;
export const limit = orderBy;
export const startAfter = orderBy;
export function onSnapshot(reference: Reference, ...rest: unknown[]) {
  const [next, fail] = rest.filter((entry) => typeof entry === 'function') as [Listener['next'], Listener['fail']];
  const listener: Listener = { path: reference.path, next, fail };
  listeners.add(listener);
  queueMicrotask(() => { if (listeners.has(listener)) emit(listener); });
  return () => { listeners.delete(listener); };
}
const denied = async (): Promise<never> => { throw new Error('分析頁檢查不應讀寫此資料'); };
export const addDoc = denied;
export const deleteDoc = denied;
export const setDoc = denied;
export const updateDoc = denied;
export const runTransaction = denied;
export const getCountFromServer = denied;
export const getDoc = denied;
export const getDocFromServer = denied;
export const getDocs = denied;
export const getDocsFromServer = denied;
export const uploadBytes = denied;
export const getDownloadURL = denied;
export const signInAnonymously = denied;
export const signInWithCustomToken = denied;
export const signOut = denied;
export const writeBatch = () => { throw new Error('分析頁檢查不應寫入資料'); };
export const deleteField = () => null;
export const increment = () => null;
export const serverTimestamp = () => null;
export const getFirestore = () => ({});
export const getApp = () => ({});
export const getApps = () => [];
export const initializeApp = () => ({});
export const getAuth = () => ({ currentUser: null });
export const onAuthStateChanged = () => () => undefined;
export const getStorage = () => ({});
export const ref = () => ({});
