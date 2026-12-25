/**
 * 後備報價的入口檢查：在本機模擬資料庫實際執行手動更新接口及每日排程，截取全部外送請求。
 * 不連線、不使用真實憑證。執行：FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm run check:price-fallback-emulator
 */
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('必須設定本機模擬器位址，已停止。');
// 「demo-」開頭的專案只存在於模擬器，即使設定出錯亦不會連到真實專案。
initializeApp({ projectId: 'demo-price-fallback' });
const db = getFirestore();
const app = db.collection('portfolio').doc('app');
Object.assign(process.env, { PORTFOLIO_ACCESS_CODE: 'demo-access', CRON_SECRET: 'demo-cron', GEMINI_API_KEY: 'demo-only', GOOGLE_API_KEY: '', COINGECKO_API_KEY: '', METADATA_SERVER_DETECTION: 'none' });

const now = Date.now();
const recent = new Date(now - 60_000).toISOString();
const sent: Array<{ host: string; path: string; body: string }> = [];
/** 市場報價替身：BETA 正常；GAMA 有價格但沒有報價時間；其餘代號沒有報價。 */
const quote = (symbol: string, price: number, time: number | undefined, currency = 'USD') => ({
  language: 'en-US', region: 'US', quoteType: symbol.endsWith('=X') ? 'CURRENCY' : 'EQUITY', symbol, currency, marketState: 'REGULAR', regularMarketPrice: price, ...(time ? { regularMarketTime: time } : {}),
  exchange: 'DEM', fullExchangeName: 'Demo', exchangeTimezoneName: 'America/New_York', exchangeTimezoneShortName: 'EST', gmtOffSetMilliseconds: -18_000_000, market: 'us_market', esgPopulated: false,
  tradeable: false, triggerable: true, sourceInterval: 15, exchangeDataDelayedBy: 0, priceHint: 2, cryptoTradeable: false, customPriceAlertConfidence: 'HIGH', hasPrePostMarketData: false, firstTradeDateMilliseconds: 0,
});
const seconds = Math.floor(now / 1_000) - 60;
const quotes: Record<string, object> = {
  BETA: quote('BETA', 50, seconds), GAMA: quote('GAMA', 60, undefined), 'USDHKD=X': quote('USDHKD=X', 7.8, seconds, 'HKD'), 'USDJPY=X': quote('USDJPY=X', 150, seconds, 'JPY'),
};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  sent.push({ host: url.host, path: url.pathname, body: `${url.search}${typeof init?.body === 'string' ? init.body : ''}` });
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  if (url.host === 'generativelanguage.googleapis.com') {
    return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ matched: true, symbol: 'ALFA', price: 88, currency: 'USD', confidence: 0.92, asOf: recent, sourceUrl: 'https://example.org/quote/alfa' }) }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.org/quote/alfa', title: 'example.org' } }] } }] });
  }
  if (url.pathname.endsWith('/getcrumb')) return new Response('demo-crumb');
  if (url.pathname === '/v7/finance/quote') return json({ quoteResponse: { result: (url.searchParams.get('symbols') ?? '').split(',').flatMap((symbol) => quotes[symbol] ?? []), error: null } });
  if (url.host.endsWith('yahoo.com') && url.pathname.startsWith('/v10/')) return json({ quoteSummary: { result: null, error: { code: 'Not Found', description: '示範：沒有報價' } } }, 404);
  if (url.host.endsWith('yahoo.com')) return new Response('', { headers: { 'set-cookie': 'A3=demo; Domain=.yahoo.com; Path=/; Max-Age=3600' } });
  return json({}, 404);
}) as typeof fetch;

const { default: manualHandler } = await import('../api/update-prices.ts');
const { default: cronHandler } = await import('../api/cron-daily-update.ts');
const { AI_PRICE_FALLBACK_INSTRUCTIONS } = await import('../server/aiPriceFallback.js');

const PRIVATE = ['青松測試儲備', '子女教育基金', '家庭債券', 'private-asset', '7654.32', '123.456'];
const yahoo = (symbol: string) => ({ priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${symbol}` });
const assets: Record<string, Record<string, unknown>> = {
  'private-asset-alfa': { name: '青松測試儲備', symbol: 'ALFA', assetType: 'stock', ...yahoo('ALFA') },
  'private-asset-unverified': { name: '子女教育基金', symbol: 'ZETA', assetType: 'stock', priceSourceName: 'manual', priceSourceUrl: '' },
  'private-asset-bond': { name: '家庭債券', symbol: 'DEMOBOND', assetType: 'bond', ...yahoo('DEMOBOND') },
  'private-asset-beta': { name: '正常報價', symbol: 'BETA', assetType: 'stock', ...yahoo('BETA'), currentPrice: 49 },
  'private-asset-gama': { name: '沒有報價時間', symbol: 'GAMA', assetType: 'stock', ...yahoo('GAMA'), currentPrice: 59 },
};
const lastUpdated = Timestamp.fromMillis(now - 24 * 3_600_000);
for (const [id, data] of Object.entries(assets)) {
  await app.collection('assets').doc(id).set({ accountSource: 'IB', currency: 'USD', quantity: 123.456, averageCost: 10, currentPrice: 7654.32, updatedAt: lastUpdated, lastPriceUpdatedAt: lastUpdated, ...data });
}
const asset = async (id: string) => (await app.collection('assets').doc(`private-asset-${id}`).get()).data()!;
const review = async (id: string) => (await app.collection('priceUpdateReviews').doc(`private-asset-${id}`).get()).data() ?? {};
const history = async (id: string) => (await app.collection('assets').doc(`private-asset-${id}`).collection('priceHistory').get()).size;

async function call(handler: (request: never, response: never) => Promise<void>, request: object) {
  sent.length = 0;
  let status = 0;
  let body = '';
  const response = { set statusCode(value: number) { status = value; }, setHeader() {}, end(value: string) { body = value; } };
  await handler(request as never, response as never);
  const model = sent.filter((entry) => entry.host === 'generativelanguage.googleapis.com');
  const hosts = new Set(sent.map((entry) => entry.host));
  assert.ok([...hosts].every((entry) => entry.endsWith('yahoo.com') || entry === 'generativelanguage.googleapis.com'), `意外的對外網站：${[...hosts].join('、')}`);
  for (const value of PRIVATE) assert.ok(sent.every((entry) => !decodeURIComponent(entry.body).includes(value)), `送出了私人資料：${value}`);
  return { status, body: JSON.parse(body) as Record<string, any>, model };
}
const manual = () => call(manualHandler, {
  method: 'POST', headers: { 'x-portfolio-access-code': 'demo-access' },
  body: { assets: Object.entries(assets).map(([assetId, data]) => ({ assetId, assetName: data.name, ticker: data.symbol, assetType: data.assetType, accountSource: 'IB', currentPrice: data.currentPrice ?? 7654.32, currency: 'USD' })) },
});
async function cron() {
  // 清除模擬工作紀錄，以便同一日重覆執行。
  for (const name of ['dailyJobs', 'portfolioSnapshots']) for (const doc of (await app.collection(name).get()).docs) await doc.ref.delete();
  return call(cronHandler, { method: 'GET', headers: { authorization: 'Bearer demo-cron' } });
}
const expectedBody = { contents: [{ role: 'user', parts: [{ text: `${AI_PRICE_FALLBACK_INSTRUCTIONS}\nPublic market symbol: ALFA` }] }], generationConfig: { maxOutputTokens: 1200 }, tools: [{ googleSearch: {} }] };

let count = 0;
async function check(name: string, run: () => Promise<void>) { await run(); count += 1; console.log(`通過：${name}`); }
const quiet = { warn: console.warn, error: console.error, info: console.info };
Object.assign(console, { warn() {}, error() {}, info() {} });

await check('手動更新，預設關閉：正常市場報價照常採納，模型請求為零，缺價維持待核對', async () => {
  delete process.env.AI_PRICE_FALLBACK_ENABLED;
  const { status, body, model } = await manual();
  assert.deepEqual([status, model.length], [200, 0]);
  const byTicker = Object.fromEntries(body.results.map((entry: Record<string, unknown>) => [entry.ticker, [entry.price, entry.status, entry.failureCategory ?? null, entry.fallbackEstimate]]));
  assert.deepEqual(byTicker, {
    ALFA: [null, 'pending', 'price_missing', null], ZETA: [null, 'pending', 'price_missing', null], DEMOBOND: [null, 'pending', 'price_missing', null],
    BETA: [50, 'confirmed', null, null], GAMA: [60, 'pending', 'quote_time', null],
  });
});
await check('手動更新，明確啟用：只就一個已核實代號送出一次固定指令；結果只列為估算', async () => {
  process.env.AI_PRICE_FALLBACK_ENABLED = '1';
  const { status, body, model } = await manual();
  assert.deepEqual([status, model.length], [200, 1]);
  assert.deepEqual(JSON.parse(model[0].body.slice(model[0].body.indexOf('{'))), expectedBody);
  const alfa = body.results.find((entry: Record<string, unknown>) => entry.ticker === 'ALFA');
  assert.deepEqual([alfa.price, alfa.isValid, alfa.status, alfa.asOf, alfa.fallbackEstimate.price, alfa.fallbackEstimate.asOf], [null, false, 'pending', '', 88, recent]);
  assert.equal(body.results.filter((entry: Record<string, unknown>) => entry.fallbackEstimate).length, 1);
});
await check('每日排程，明確啟用：送出內容相同；估算沒有寫入資產價格、來源或價格歷史', async () => {
  const before = await asset('alfa');
  const { model } = await cron();
  assert.equal(model.length, 1);
  assert.deepEqual(JSON.parse(model[0].body.slice(model[0].body.indexOf('{'))), expectedBody);
  assert.deepEqual(await asset('alfa'), before);
  const saved = await review('alfa');
  assert.deepEqual([saved.price, saved.status, saved.fallbackEstimate.price, await history('alfa')], [null, 'pending', 88, 0]);
  // 正常報價照常寫入；沒有報價時間者不採納，亦不補上時間。
  assert.deepEqual([(await asset('beta')).currentPrice, (await asset('beta')).priceAsOf, await history('beta')], [50, new Date(seconds * 1_000).toISOString(), 1]);
  assert.deepEqual([(await asset('gama')).currentPrice, (await review('gama')).asOf, (await review('gama')).failureCategory, await history('gama')], [59, '', 'quote_time', 0]);
});
await check('每日排程，沒有設定變數：模型請求為零，缺價資產原價不變，上一次的估算不會殘留', async () => {
  delete process.env.AI_PRICE_FALLBACK_ENABLED;
  const { model } = await cron();
  assert.equal(model.length, 0);
  const saved = await review('alfa');
  assert.deepEqual([saved.price, saved.status, saved.fallbackEstimate, (await asset('alfa')).currentPrice], [null, 'pending', null, 7654.32]);
  assert.deepEqual(await Promise.all(['unverified', 'bond', 'gama', 'beta'].map(async (id) => (await asset(id)).currentPrice)), [7654.32, 7654.32, 59, 50]);
  assert.deepEqual(await Promise.all(['alfa', 'unverified', 'bond', 'gama'].map(history)), [0, 0, 0, 0]);
});
Object.assign(console, quiet);
console.log(`後備報價入口檢查全部通過，共 ${count} 項。`);
process.exit(0);
