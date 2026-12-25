/** 虛構組合資料：代號為公開代號，數量、成本、名稱、備註及帳戶全屬虛構。PRIVATE 為私隱標記，不可在任何外送內容出現。 */
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { ACCESS_CODE, CRON_SECRET, PROJECT } from './stack.mjs';

export const PRIVATE = ['私隱標記甲', '私隱標記乙', '私隱標記丙', 'PRIVATEMARK', '7654321', '1234567'];
const hk = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
export { hk as hongKongDay, Timestamp };

export function connect(stack, label) {
  process.env.FIRESTORE_EMULATOR_HOST = stack.hosts.FIRESTORE_EMULATOR_HOST;
  const firebase = initializeApp({ projectId: PROJECT }, label);
  const db = getFirestore(firebase);
  const app = db.collection('portfolio').doc('app');
  return {
    db, app,
    clear: async () => { const response = await fetch(`http://${stack.hosts.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' }); if (!response.ok) throw new Error('未能清空模擬資料庫'); },
    api: async (path, { code = ACCESS_CODE, method = 'GET', body, cron = false, headers = {} } = {}) => {
      const response = await fetch(`${stack.origin}${path}`, { method, headers: { ...(cron ? { authorization: `Bearer ${CRON_SECRET}` } : { 'x-portfolio-access-code': code }), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      let parsed = null; try { parsed = JSON.parse(text); } catch { /* 非接口回覆 */ }
      return { status: response.status, body: parsed, text };
    },
    docs: async (name) => (await app.collection(name).get()).docs.map((doc) => ({ id: doc.id, ...doc.data() })),
    doc: async (path) => (await app.firestore.doc(`portfolio/app/${path}`).get()).data() ?? null,
    close: () => deleteApp(firebase),
  };
}

export const holdings = [
  { id: 'big', symbol: 'MSFT', name: '私隱標記甲長線倉', assetType: 'stock', accountSource: 'IB', currency: 'USD', quantity: 300, averageCost: 71.23, price: 100 },
  ...['AAPL', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSM', 'JPM', 'KO'].map((symbol, index) => ({ id: `s${index}`, symbol, name: `示範股票${index + 1}`, assetType: 'stock', accountSource: index % 2 ? 'Futu' : 'IB', currency: 'USD', quantity: 60, averageCost: 80, price: 100 })),
  { id: 'etf', symbol: 'QQQ', name: '示範基金', assetType: 'etf', accountSource: 'Futu', currency: 'USD', quantity: 60, averageCost: 90, price: 100 },
  { id: 'btc', symbol: 'BTC', name: '示範加密貨幣', assetType: 'crypto', accountSource: 'Crypto', currency: 'USD', quantity: 0.1, averageCost: 50_000, price: 90_000 },
  { id: 'cash', symbol: 'HKD', name: '港元現金', assetType: 'cash', accountSource: 'Other', currency: 'HKD', quantity: 1, averageCost: 50_000, price: 50_000 },
];
const RATES = { USD: 7.8, JPY: 0.05, HKD: 1 };
const source = (symbol, type) => (type === 'crypto' ? { priceSourceName: 'CoinGecko', priceSourceUrl: 'https://www.coingecko.com/en/coins/bitcoin' } : { priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${symbol}` });

export async function seedAssets(app, at, rows = holdings) {
  await Promise.all(rows.map(({ id, price, ...row }) => app.collection('assets').doc(id).set({
    ...row, currentPrice: price, createdAt: Timestamp.fromMillis(at), updatedAt: Timestamp.fromMillis(at),
    ...(row.assetType === 'cash' ? {} : { lastPriceUpdatedAt: Timestamp.fromMillis(at), priceAsOf: new Date(at).toISOString(), ...source(row.symbol, row.assetType) }),
  })));
  await app.set({ fxRates: { ...RATES, updatedAt: new Date(at).toISOString() } });
}
/** 每日早上六時快照，格式與正式排程所寫入者相同。 */
export async function seedSnapshot(app, date, { rows = holdings, price = (row) => row.price, ...extra } = {}) {
  const at = Date.parse(`${date}T06:00:20+08:00`);
  const list = rows.map((row) => ({
    assetId: row.id, name: row.name, symbol: row.symbol, assetType: row.assetType, accountSource: row.accountSource, currency: row.currency, quantity: row.quantity, averageCost: row.averageCost,
    currentPrice: price(row), priceAsOf: new Date(at - 60_000).toISOString(), marketValueHKD: row.quantity * price(row) * RATES[row.currency], ...(row.assetType === 'cash' ? {} : source(row.symbol, row.assetType)),
  }));
  await app.collection('portfolioSnapshots').doc(`daily-${date}`).set({ date, capturedAt: Timestamp.fromMillis(at), totalValueHKD: list.reduce((sum, row) => sum + row.marketValueHKD, 0), netExternalFlowHKD: 0, assetCount: list.length, holdings: list, reason: 'daily_snapshot', coveragePct: 100, fallbackAssetCount: 0, missingAssetCount: 0, snapshotQuality: 'strict', fxRatesUsed: RATES, fxSource: 'live', ...extra });
}
export const eachDay = (from, to) => { const days = []; for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86_400_000) days.push(new Date(at).toISOString().slice(0, 10)); return days; };
