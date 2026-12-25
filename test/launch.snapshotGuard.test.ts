/** 快照的比重把關：從未取得價格的持倉不可憑零市值避過。只替換資料庫查詢，不連線。 */
import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { verifyAssetsReadyForDailySnapshot } from '../server/cronCaptureSnapshot.js';

const app = getApps()[0] ?? initializeApp({ projectId: 'demo-snapshot-guard' });
let pending: string[] = [];
const query = { where: () => query, get: async () => ({ docs: pending.map((id) => ({ id, data: () => ({ failureCategory: 'quote_time' }) })), size: pending.length, empty: pending.length === 0 }), collection: () => query, doc: () => query };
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

test('已移除資產遺留的待核對紀錄不阻礙快照；仍持有者照樣計算', async () => {
  const held = portfolio(400).slice(0, 9) as Assets;
  pending = ['gone1', 'gone2', 'gone3', 'gone4'];
  const clean = await check(held);
  assert.equal(clean.isReady, true);
  assert.equal(clean.pendingReviewCount, 0);
  pending = ['gone1', 's0', 's1', 's2'];
  const waiting = await check(held);
  assert.equal(waiting.isReady, false);
  assert.equal(waiting.pendingReviewCount, 3);
  pending = [];
});
