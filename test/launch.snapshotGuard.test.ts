/** 快照的比重把關：從未取得價格的持倉不可憑零市值避過。只替換資料庫查詢，不連線。 */
import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { verifyAssetsReadyForDailySnapshot } from '../server/cronCaptureSnapshot.js';

const app = getApps()[0] ?? initializeApp({ projectId: 'demo-snapshot-guard' });
const query = { where: () => query, get: async () => ({ docs: [], size: 0, empty: true }), collection: () => query, doc: () => query };
mock.method(getFirestore(app), 'collection', () => query);
after(() => deleteApp(app));

const RATES = { USD: 8, JPY: 0.05, HKD: 1 };
type Assets = NonNullable<Parameters<typeof verifyAssetsReadyForDailySnapshot>[0]>;
/** 九項已更新的持倉各值 1,000 美元，另加一項從未取得價格的新持倉。 */
const portfolio = (cost: number, currency = 'USD') => [
  ...Array.from({ length: 9 }, (_, index) => ({ id: `s${index}`, symbol: `S${index}`, name: 'x', assetType: 'stock', currency: 'USD', quantity: 10, averageCost: 90, currentPrice: 100, lastPriceUpdatedAt: new Date().toISOString() })),
  { id: 'new', symbol: 'NEW', name: 'x', assetType: 'stock', currency, quantity: 10, averageCost: cost, currentPrice: 0 },
] as unknown as Assets;
const check = (assets: Assets) => verifyAssetsReadyForDailySnapshot(assets, RATES as never);

test('大型新持倉從未有價格：以成本估計比重，不可建立後備快照', async () => {
  const result = await check(portfolio(400));
  assert.equal(result.canUseFallback, false);
  assert.equal(result.valueWeightedHighRisk, true);
  assert.equal(result.largestStaleAssetSymbol, 'NEW');
  assert.equal(result.largestStaleAssetPct, Math.round((4_000 / 13_000) * 100));
});

test('外幣成本先換算再比較；小型新持倉仍可建立後備快照，並列明缺少一項', async () => {
  const yen = await check(portfolio(400, 'JPY'));
  assert.equal(yen.canUseFallback, true);
  assert.equal(yen.missingAssetCount, 1);
  const small = await check(portfolio(20));
  assert.equal(small.canUseFallback, true);
  assert.equal(small.isReady, false);
  assert.equal(small.missingAssetCount, 1);
});
