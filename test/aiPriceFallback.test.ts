/**
 * 模型後備查價：預設關閉、只送已核實代號、逐項核對回覆，以及下游不可自動採納。
 * 全部資料均為模擬；所有請求由本機替身截取，沒有連線、真實憑證或資料庫。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AI_PRICE_FALLBACK_INSTRUCTIONS, applyAiPriceFallbackForMissingYahooResults, buildAiPriceFallbackPrompt, checkAiPriceFallback,
} from '../server/aiPriceFallback.js';
import type { ListedAsset } from '../server/publicListing.ts';
import { buildReviewResults, createYahooMarketResult, isStaleQuote } from '../server/updatePrices.js';
import { buildHoldingCaptureFields } from '../src/lib/reportV2/captureFields.js';
import type { PriceUpdateRequestAsset } from '../src/types/priceUpdates.ts';

const PRIVATE = ['青松測試儲備', '子女教育基金', 'IB', '7654.32', 'asset-private-id'];
const asset = (options: Partial<PriceUpdateRequestAsset> = {}): PriceUpdateRequestAsset => ({
  assetId: 'asset-private-id', assetName: '青松測試儲備', ticker: 'ALFA', assetType: 'stock', accountSource: 'IB', currentPrice: 7654.32, currency: 'USD', ...options,
});
const listing = (symbol: string, options: Partial<ListedAsset> = {}): ListedAsset => ({
  symbol, assetType: 'stock', currency: 'USD', priceSourceName: 'Yahoo Finance', priceSourceUrl: `https://finance.yahoo.com/quote/${symbol}`, ...options,
});
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const good = { matched: true, symbol: 'ALFA', price: 88, currency: 'USD', confidence: 0.92, asOf: minutesAgo(1), sourceUrl: 'https://www.example.org/quote/alfa' };
const GROUNDED = 'https://example.org/quote/alfa';
const reply = (value: unknown, chunks: unknown[] = [{ web: { uri: GROUNDED, title: 'example.org' } }]) =>
  ({ candidates: [{ content: { parts: [{ text: typeof value === 'string' ? value : JSON.stringify(value) }] }, groundingMetadata: { groundingChunks: chunks } }] });

interface Run { enabled?: string; assets?: PriceUpdateRequestAsset[]; listings?: ListedAsset[] | 'unavailable' | 'default'; respond?: (code: string) => unknown }
async function run({ enabled = '1', assets = [asset()], listings = [listing('ALFA')], respond = () => reply(good) }: Run) {
  const names = ['AI_PRICE_FALLBACK_ENABLED', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];
  const saved = names.map((name) => process.env[name]);
  const originalFetch = globalThis.fetch;
  const sent: Array<{ host: string; body: string }> = [];
  let evidenceReads = 0;
  try {
    if (enabled === 'unset') delete process.env.AI_PRICE_FALLBACK_ENABLED; else process.env.AI_PRICE_FALLBACK_ENABLED = enabled;
    process.env.GEMINI_API_KEY = 'demo-only';
    delete process.env.GOOGLE_API_KEY;
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      sent.push({ host: new URL(url).host, body: init.body });
      const payload = respond(/Public market symbol: (.*)$/.exec(JSON.parse(init.body).contents[0].parts[0].text)?.[1] ?? '');
      return new Response(JSON.stringify(payload), { status: payload === 'fail' ? 500 : 200 });
    }) as typeof fetch;
    const missing = assets.map((entry) => ({ assetId: entry.assetId, price: null }));
    const read = async () => { evidenceReads += 1; if (listings === 'unavailable') return []; return listings as ListedAsset[]; };
    const results = await (listings === 'default' ? applyAiPriceFallbackForMissingYahooResults(assets, missing) : applyAiPriceFallbackForMissingYahooResults(assets, missing, read));
    return { sent, results, evidenceReads };
  } finally {
    globalThis.fetch = originalFetch;
    names.forEach((name, index) => { if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index]; });
  }
}

test('後備查價預設關閉：沒有設定、空白、0 或其他寫法均不送出請求，亦不讀取核實資料', async () => {
  for (const enabled of ['unset', '', ' ', '0', 'true', 'yes', '01']) {
    const { sent, results, evidenceReads } = await run({ enabled });
    assert.deepEqual([sent, results, evidenceReads], [[], [{ assetId: 'asset-private-id', price: null }], 0], `設定值「${enabled}」`);
  }
});

test('正向對照：明確啟用且伺服器已核實代號時，送出的只有固定指令及標準代號', async () => {
  const { sent, results } = await run({});
  assert.equal(sent.length, 1);
  assert.equal(sent[0].host, 'generativelanguage.googleapis.com');
  // 逐字核對整個請求內容，而非只檢查有沒有某些字眼。
  assert.deepEqual(JSON.parse(sent[0].body), {
    contents: [{ role: 'user', parts: [{ text: `${AI_PRICE_FALLBACK_INSTRUCTIONS}\nPublic market symbol: ALFA` }] }],
    generationConfig: { maxOutputTokens: 1200 }, tools: [{ googleSearch: {} }],
  });
  for (const value of [...PRIVATE, 'USD']) assert.ok(!sent[0].body.includes(value), value);
  const [result] = results;
  assert.equal(result.price, null, '估算不可放入市場價格');
  const { retrievedAt, ...estimate } = result.fallbackEstimate!;
  assert.deepEqual(estimate, { symbol: 'ALFA', price: 88, currency: 'USD', asOf: good.asOf, sourceName: 'example.org', sourceUrl: good.sourceUrl });
  assert.ok(Date.parse(retrievedAt) > Date.parse(estimate.asOf));
  // 系統寫法不同的港股代號一律轉為標準公開代號；換另一代號時，其餘內容不變。
  const hongKong = await run({ assets: [asset({ ticker: '02800', currency: 'HKD', assetType: 'etf' })], listings: [listing('02800', { currency: 'HKD', assetType: 'etf', priceSourceUrl: 'https://finance.yahoo.com/quote/2800.HK' })] });
  assert.equal(hongKong.sent[0].body.replace('2800.HK', 'ALFA'), sent[0].body);
  assert.equal(buildAiPriceFallbackPrompt('X').replace(/X$/, ''), `${AI_PRICE_FALLBACK_INSTRUCTIONS}\nPublic market symbol: `);
});

test('未核實者不送出：人手或模型來源、已改代號、內部代號、幣別不符、債券、加密貨幣及讀取失敗', async () => {
  const cases: Array<[string, Run]> = [
    ['沒有任何證據', { listings: [] }],
    ['讀取失敗', { listings: 'unavailable' }],
    ['沒有資料庫設定', { listings: 'default' }],
    ['人手輸入價格', { listings: [listing('ALFA', { priceSourceName: 'manual', priceSourceUrl: '' })] }],
    ['模型曾提供的價格', { listings: [listing('ALFA', { priceSourceName: 'AI price fallback (Yahoo Finance)' })] }],
    ['報價頁屬另一代號', { listings: [listing('ALFA', { priceSourceUrl: 'https://finance.yahoo.com/quote/OLD' })] }],
    ['只核實了另一代號', { listings: [listing('BETA')] }],
    ['幣別與核實紀錄不同', { listings: [listing('ALFA', { currency: 'JPY' })] }],
    ['以自訂名稱作代號', { assets: [asset({ ticker: '子女教育基金' })], listings: [listing('子女教育基金', { priceSourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent('子女教育基金')}` })] }],
    ['債券', { assets: [asset({ assetType: 'bond' })], listings: [listing('ALFA', { assetType: 'bond' }), listing('ALFA')] }],
    ['加密貨幣', { assets: [asset({ assetType: 'crypto' })] }],
  ];
  for (const [name, options] of cases) assert.deepEqual((await run(options)).sent, [], name);
});

test('同一代號在多個帳戶只查一次；最多三個代號；已有市場價格者不查；查詢失敗時缺價維持不變', async () => {
  const codes = ['ALFA', 'BETA', 'GAMA', 'DLTA'];
  const assets = [asset({ assetId: 'a1' }), asset({ assetId: 'a2', accountSource: 'Futu' }), ...codes.slice(1).map((ticker) => asset({ assetId: ticker, ticker }))];
  const many = await run({ assets, listings: codes.map((code) => listing(code)), respond: (code) => reply({ ...good, symbol: code }) });
  assert.deepEqual(many.sent.map(({ body }) => /symbol: (\w+)"/.exec(body)?.[1]), ['ALFA', 'BETA', 'GAMA']);
  assert.deepEqual(many.results.map((result) => result.fallbackEstimate?.symbol ?? null), ['ALFA', 'ALFA', 'BETA', 'GAMA', null]);
  assert.ok(many.results.every((result) => result.price === null));
  const failed = await run({ respond: () => 'fail' });
  assert.deepEqual([failed.sent.length, failed.results], [1, [{ assetId: 'asset-private-id', price: null }]]);
  const env = process.env.AI_PRICE_FALLBACK_ENABLED;
  process.env.AI_PRICE_FALLBACK_ENABLED = '1'; process.env.GEMINI_API_KEY = 'demo-only';
  try {
    const priced = [{ assetId: 'asset-private-id', price: 90 }];
    assert.equal(await applyAiPriceFallbackForMissingYahooResults([asset()], priced, async () => { throw new Error('不應讀取'); }), priced);
  } finally {
    delete process.env.GEMINI_API_KEY;
    if (env === undefined) delete process.env.AI_PRICE_FALLBACK_ENABLED; else process.env.AI_PRICE_FALLBACK_ENABLED = env;
  }
});

test('回覆核對：以合格樣本為基準，每次只改一項，均因該項原因而被拒', () => {
  const check = (change: Record<string, unknown> | string, sources: string | string[] | null = GROUNDED, type: PriceUpdateRequestAsset['assetType'] = 'stock') => {
    const result = checkAiPriceFallback(asset({ assetType: type }), 'ALFA', typeof change === 'string' ? change : JSON.stringify({ ...good, ...change }), sources);
    return result.ok ? 'ok' : result.reason;
  };
  assert.equal(check({}), 'ok');
  assert.equal(check(`\`\`\`json\n${JSON.stringify(good)}\n\`\`\``), 'ok');
  assert.equal(check({ symbol: ' alfa ', currency: 'usd' }), 'ok');
  const rejected: Array<[Record<string, unknown> | string, string]> = [
    ['沒有找到', 'bad_format'], ['[]', 'bad_format'], ['null', 'bad_format'],
    [{ matched: false }, 'not_matched'], [{ matched: 'true' }, 'not_matched'],
    [{ symbol: 'BETA' }, 'symbol_differs'], [{ symbol: 'ALFA.L' }, 'symbol_differs'], [{ symbol: null }, 'symbol_differs'],
    [{ price: 0 }, 'price_invalid'], [{ price: -1 }, 'price_invalid'], [{ price: '88' }, 'price_invalid'], [{ price: null }, 'price_invalid'],
    [{ currency: 'JPY' }, 'currency_differs'], [{ currency: null }, 'currency_differs'], [{ currency: '' }, 'currency_differs'],
    [{ confidence: 0.74 }, 'low_confidence'], [{ confidence: 92 }, 'low_confidence'], [{ confidence: null }, 'low_confidence'],
    [{ asOf: null }, 'time_missing'], [{ asOf: '' }, 'time_missing'], [{ asOf: good.asOf.slice(0, 10) }, 'time_missing'], [{ asOf: good.asOf.slice(0, 19) }, 'time_missing'],
    [{ asOf: Date.now() }, 'time_missing'], [{ asOf: '2026-02-31T00:00:00Z' }, 'time_missing'],
    [{ asOf: '2099-01-01T00:00:00Z' }, 'time_in_future'], [{ asOf: minutesAgo(-1) }, 'time_in_future'], [{ asOf: minutesAgo(5 * 24 * 60 + 1) }, 'time_stale'],
    [{ sourceUrl: null }, 'source_unverified'], [{ sourceUrl: 'http://example.org/a' }, 'source_unverified'], [{ sourceUrl: 'https://other.example/a' }, 'source_unverified'],
    [{ sourceUrl: 'https://example.org.evil.test/a' }, 'source_unverified'], [{ sourceUrl: 'https://user:pass@example.org/a' }, 'source_unverified'], [{ sourceUrl: 'javascript:alert(1)' }, 'source_unverified'],
  ];
  for (const [change, reason] of rejected) assert.equal(check(change), reason, JSON.stringify(change));
  assert.equal(check({}, null), 'source_unverified', '搜尋服務沒有列出任何來源');
  assert.equal(check({}, []), 'source_unverified');
  assert.equal(check({}, ['https://a.example/', GROUNDED]), 'ok');
});

test('來源以搜尋服務自行列出者為準：轉址網址按標題網域核對，只有模型自填網址不足夠', async () => {
  const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/demo';
  const estimateWith = async (chunks: unknown[]) => (await run({ respond: () => reply(good, chunks) })).results[0].fallbackEstimate?.price ?? null;
  assert.equal(await estimateWith([{ web: { uri: redirect, title: 'example.org' } }]), 88);
  assert.equal(await estimateWith([{ web: { uri: redirect, title: 'other.example' } }]), null);
  assert.equal(await estimateWith([{ web: { uri: redirect, title: 'Example Quote Page' } }]), null);
  assert.equal(await estimateWith([]), null);
});

test('下游：後備估算只列為待核對，市場價格留空；缺少、未來或過期的報價時間不會補上，亦不會自動採納', async () => {
  const review = async (result: Record<string, unknown>, options: Partial<PriceUpdateRequestAsset> = {}) =>
    (await buildReviewResults([asset({ currentPrice: 88, ...options })], [{ assetId: 'asset-private-id', assetName: '青松測試儲備', ticker: 'ALFA', assetType: 'stock', price: null, currency: 'USD', asOf: null,
      sourceName: 'Yahoo Finance', sourceUrl: 'https://finance.yahoo.com/quote/ALFA', ...result } as never]))[0];
  // 手動及排程兩個入口採用的條件：有正數價格而沒有拒絕原因。
  const adopted = (entry: Awaited<ReturnType<typeof review>>) => entry.price != null && entry.price > 0 && !entry.invalidReason;
  const estimate = { symbol: 'ALFA', price: 88, currency: 'USD', asOf: minutesAgo(1), sourceName: 'example.org', sourceUrl: GROUNDED, retrievedAt: minutesAgo(0) };
  const fallback = await review({ fallbackEstimate: estimate });
  assert.deepEqual([adopted(fallback), fallback.price, fallback.isValid, fallback.status, fallback.failureCategory, fallback.asOf], [false, null, false, 'pending', 'price_missing', '']);
  assert.deepEqual([fallback.invalidReason, fallback.fallbackEstimate], ['未取得市場價格，另有未核實估算', estimate]);
  for (const [asOf, reason] of [[null, '來源沒有提供報價時間，須人工核對'], ['', '來源沒有提供報價時間，須人工核對'], [minutesAgo(-10), '報價時間遲於現時，已拒絕使用'], [minutesAgo(6 * 24 * 60), 'quote 時間過時，已拒絕使用']] as const) {
    const entry = await review({ price: 88, asOf });
    assert.deepEqual([adopted(entry), entry.status, entry.failureCategory, entry.invalidReason, entry.asOf, entry.fallbackEstimate], [false, 'pending', 'quote_time', reason, asOf ?? '', null]);
  }
  // 正常市場報價照舊自動採納，時間保持來源原值。
  const asOf = minutesAgo(3);
  const normal = await review({ price: 89, asOf });
  assert.deepEqual([adopted(normal), normal.status, normal.price, normal.asOf], [true, 'confirmed', 89, asOf]);
  assert.deepEqual([isStaleQuote(minutesAgo(-4), 'crypto'), isStaleQuote(minutesAgo(-6), 'crypto'), isStaleQuote(null, 'crypto')], [false, true, true]);
});

test('每日快照：人手輸入及舊版模型後備價格的時間不是市場報價時間，一律記錄為不詳', () => {
  const quoteAsOf = (options: object) => buildHoldingCaptureFields({ symbol: 'ALFA', priceAsOf: '2026-12-01T00:00:00Z', ...options }).quoteAsOf;
  assert.deepEqual([{}, { priceSourceName: 'Yahoo Finance' }, { priceSourceName: 'CoinGecko' }].map(quoteAsOf), Array(3).fill('2026-12-01T00:00:00Z'));
  assert.deepEqual([{ priceSourceName: 'manual' }, { priceSourceName: 'AI price fallback (Nasdaq)' }, { managedManualPrice: true }].map(quoteAsOf), [null, null, null]);
});

test('入口：只有共用的報價流程會呼叫後備查價，手動及排程更新均經同一流程', () => {
  const root = new URL('../', import.meta.url);
  const sources = ['api', 'server'].flatMap((folder) => readdirSync(new URL(folder, root)).filter((name) => name.endsWith('.ts') && !/\.(?:test|d)\.ts$/.test(name))
    .map((name) => [`${folder}/${name}`, readFileSync(new URL(`${folder}/${name}`, root), 'utf8')] as const));
  const using = (pattern: RegExp) => sources.filter(([, code]) => pattern.test(code)).map(([name]) => name);
  assert.deepEqual(using(/from '\.\/aiPriceFallback\.js'/), ['server/updatePrices.ts']);
  assert.deepEqual(using(/\bgeneratePriceUpdates\(/), ['api/update-prices.ts', 'server/cronDailyUpdate.ts', 'server/cryptoManagement.ts', 'server/updatePrices.ts']);
  const updatePrices = sources.find(([name]) => name === 'server/updatePrices.ts')![1];
  assert.equal(updatePrices.match(/applyAiPriceFallbackForMissingYahooResults\(/g)?.length, 1);
  assert.doesNotMatch(updatePrices, /generativelanguage/);
});

test('市場來源沒有列明幣別：不以持倉幣別代入，不自動採納，列為待核對；列明幣別者照常', async () => {
  const quote = { regularMarketPrice: 7654.32, regularMarketTime: new Date(Date.now() - 60_000) };
  const review = async (value: object) => (await buildReviewResults([asset()], [createYahooMarketResult(asset(), 'ALFA', value)]))[0];
  for (const currency of [undefined, null, '']) {
    assert.ok(!createYahooMarketResult(asset(), 'ALFA', { ...quote, currency }).currency);
    const entry = await review({ ...quote, currency });
    assert.deepEqual([entry.isValid, entry.status, entry.failureCategory, entry.invalidReason, entry.marketCurrency], [false, 'pending', 'source_missing', '市場來源沒有列明幣別，請核對後才採用', undefined]);
  }
  const normal = await review({ ...quote, currency: 'USD' });
  assert.deepEqual([normal.isValid, normal.invalidReason, normal.marketCurrency], [true, '', 'USD']);
});
