/** 每日更新的匯率失敗處理：不可用固定匯率冒充市場匯率。全部使用模擬資料，不連線。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { valueSnapshot } from '../src/lib/reportV2/valuation.js';

test('以固定匯率估值的快照：外幣資產只屬估算並註明原因；純港元組合不受影響', () => {
  const row = (currency: string) => ({ ticker: 'DEMO', name: '示範', assetType: 'stock', accountSource: 'IB', currency, quantity: '10', price: '10', priceAsOf: '2026-12-01T04:00:00+08:00' });
  const value = (fxSource: string, currency: string) => valueSnapshot({ id: 'daily-2026-12-01', date: '2026-12-01', valuationAt: '2026-12-01T00:00:00+08:00', fxRates: { HKD: '1', USD: '7.8' }, fxSource, storedTotalHKD: null, missingAssetCount: null, fallbackAssetCount: null, holdings: [row(currency)] } as never, Date.parse('2026-12-01T00:00:00+08:00'), '期末');
  const estimated = value('default', 'USD');
  assert.ok(estimated.balance.alignmentReasons.includes('fx_not_market'));
  assert.ok(estimated.issues.some((entry) => entry.code === 'fx_not_market' && entry.message.includes('估算')));
  for (const [source, currency] of [['live', 'USD'], ['cron_pipeline', 'USD'], ['persisted', 'USD'], ['default', 'HKD']]) assert.equal(value(source, currency).balance.alignmentReasons.includes('fx_not_market'), false);
});
