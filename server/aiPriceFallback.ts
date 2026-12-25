/**
 * 模型後備查價。預設關閉；只有 AI_PRICE_FALLBACK_ENABLED=1 才會執行。
 *
 * 界線：
 * - 只查伺服器已有公開報價紀錄的股票或基金代號；請求內容本身不能證明代號公開。
 * - 送出的只有固定指令及該代號。名稱、帳戶、幣別、持倉及其他資料一律不送。
 * - 結果只是估算，存於 fallbackEstimate，與 price 分開；任何流程均不可自動採納，亦不能用來核實代號。
 */
import type { PriceFallbackEstimate, PriceUpdateRequestAsset } from '../src/types/priceUpdates';
import { parseInstant } from '../src/lib/reportV2/period.js';
import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { QUOTE_FRESHNESS_WINDOW_MS } from './priceFreshness.js';
import { readListingEvidence, toQuoteSymbol, verifiedPublicCode, type ListedAsset } from './publicListing.js';

const TIMEOUT_MS = 10000;
const MIN_CONFIDENCE = 0.75;
const MAX_ASSETS_ENV = Number.parseInt(process.env.AI_PRICE_FALLBACK_MAX_ASSETS ?? '3', 10);
const MAX_ASSETS = Math.max(0, Number.isFinite(MAX_ASSETS_ENV) ? MAX_ASSETS_ENV : 3);
const MODEL = process.env.AI_PRICE_FALLBACK_MODEL?.trim() || process.env.GROUNDED_GEMINI_MODEL?.trim() || 'gemini-2.5-flash';

/** 沒有設定、空白或任何其他值均視為關閉。 */
export function isAiPriceFallbackEnabled() {
  return process.env.AI_PRICE_FALLBACK_ENABLED?.trim() === '1' && MAX_ASSETS > 0;
}

/** 固定指令；除最後一行的公開代號外，每次送出的內容完全相同。 */
export const AI_PRICE_FALLBACK_INSTRUCTIONS = [
  'Use Google Search to find the latest regular-session market price of the listed security identified by the public market symbol on the last line.',
  'Do not guess. Use only a page that clearly identifies the same symbol, exchange and share class.',
  'Prefer official exchange pages, issuer pages or other reputable market-data pages.',
  'Return only one valid JSON object with these keys and no markdown:',
  '"matched": true only if the page is for exactly this symbol;',
  '"symbol": the symbol shown on the page, written in the same format as the last line;',
  '"price": the price as a number;',
  '"currency": the ISO currency code shown on the page;',
  '"asOf": the quote time printed on the page, as ISO 8601 with a UTC offset, or null if the page does not print one. Never use the current time;',
  '"sourceUrl": the https address of the page;',
  '"confidence": a number from 0 to 1, below 0.75 if anything is ambiguous.',
].join('\n');

export const buildAiPriceFallbackPrompt = (code: string) => `${AI_PRICE_FALLBACK_INSTRUCTIONS}\nPublic market symbol: ${code}`;

export type FallbackRejection =
  | 'bad_format' | 'not_matched' | 'symbol_differs' | 'price_invalid' | 'currency_differs' | 'low_confidence'
  | 'time_missing' | 'time_in_future' | 'time_stale' | 'source_unverified';

const record = (value: unknown) => (typeof value === 'object' && value !== null ? value as Record<string, unknown> : {});
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function publicHost(address: string): string | null {
  try {
    const url = new URL(address);
    // 只接受一般網站：須為加密連線、不含帳號密碼或連接埠，並且是正常網域名稱。
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname)) return null;
    return url.hostname.replace(/^www\./, '');
  } catch { return null; }
}

function parseReply(raw: string): Record<string, unknown> | null {
  const body = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
  try {
    const parsed: unknown = JSON.parse(body.trim());
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * 逐項核對模型回覆，不靠模型自稱相符。任何一項缺失或不符即拒絕，不會代為補上。
 * groundingSource 是搜尋服務本身列出的來源網址；模型自行填寫的網址必須屬其中一個網站。
 */
export function checkAiPriceFallback(
  asset: Pick<PriceUpdateRequestAsset, 'assetType' | 'currency'>, symbol: string, payloadText: string,
  groundingSource: string | readonly string[] | null, nowMs = Date.now(),
): { ok: true; estimate: PriceFallbackEstimate } | { ok: false; reason: FallbackRejection } {
  const reject = (reason: FallbackRejection) => ({ ok: false as const, reason });
  const reply = parseReply(payloadText);
  if (reply === null) return reject('bad_format');
  if (reply.matched !== true) return reject('not_matched');
  if (text(reply.symbol).toUpperCase() !== symbol) return reject('symbol_differs');
  const { price, confidence } = reply;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return reject('price_invalid');
  const currency = text(reply.currency).toUpperCase();
  if (!currency || currency !== asset.currency.trim().toUpperCase()) return reject('currency_differs');
  if (typeof confidence !== 'number' || !(confidence >= MIN_CONFIDENCE && confidence <= 1)) return reject('low_confidence');
  // 必須有附時區的完整時間；只有日期者不足以代表報價時間。
  const at = parseInstant(reply.asOf);
  if (at === null) return reject('time_missing');
  if (at > nowMs) return reject('time_in_future');
  if (nowMs - at > QUOTE_FRESHNESS_WINDOW_MS[asset.assetType === 'etf' ? 'etf' : 'stock']) return reject('time_stale');
  const host = publicHost(text(reply.sourceUrl));
  if (host === null || ![groundingSource ?? []].flat().some((address) => publicHost(address) === host)) return reject('source_unverified');
  return {
    ok: true,
    estimate: { symbol, price, currency, asOf: new Date(at).toISOString(), sourceName: host, sourceUrl: text(reply.sourceUrl), retrievedAt: new Date(nowMs).toISOString() },
  };
}

/** 合格則回傳估算，否則為 null。 */
export function normalizeAiPriceFallback(
  asset: PriceUpdateRequestAsset, symbol: string, payloadText: string, groundingSource: string | readonly string[] | null,
): PriceFallbackEstimate | null {
  const result = checkAiPriceFallback(asset, symbol, payloadText, groundingSource);
  if (result.ok === false) {
    console.warn('[aiPriceFallback] 回覆未通過核對，不採用', { symbol, reason: result.reason });
    return null;
  }
  return result.estimate;
}

function readReply(response: unknown): { reply: string; sources: string[] } {
  const candidates = record(response).candidates;
  const candidate = record(Array.isArray(candidates) ? candidates[0] : null);
  const parts = record(candidate.content).parts;
  const chunks = record(candidate.groundingMetadata).groundingChunks;
  return {
    reply: (Array.isArray(parts) ? parts : []).map((part) => text(record(part).text)).filter(Boolean).join('\n'),
    sources: (Array.isArray(chunks) ? chunks : []).map((chunk) => {
      const web = record(record(chunk).web);
      // 搜尋服務的網址通常是自家轉址，真正網站的網域則列於標題。
      return publicHost(text(web.uri)) === 'vertexaisearch.cloud.google.com' ? `https://${text(web.title).toLowerCase()}/` : text(web.uri);
    }),
  };
}

async function requestEstimate(code: string, apiKey: string): Promise<{ reply: string; sources: string[] }> {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: buildAiPriceFallbackPrompt(code) }] }],
      generationConfig: { maxOutputTokens: 1200 },
      tools: [{ googleSearch: {} }],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return readReply(await response.json());
}

/** 從伺服器已保存的報價來源讀取證據；讀取失敗即沒有證據，不會送出任何查詢。 */
async function readServerListings(): Promise<ListedAsset[]> {
  try { return await readListingEvidence(getFirebaseAdminDb()); } catch { return []; }
}

/**
 * 主報價來源沒有價格時的後備查詢。price 一律保持空白，合格的回覆只附於 fallbackEstimate。
 * 債券沒有核實機制，因此不查。
 */
export async function applyAiPriceFallbackForMissingYahooResults<T extends { assetId: string; price: number | null }>(
  assets: PriceUpdateRequestAsset[], results: T[], readListings: () => Promise<ListedAsset[]> = readServerListings,
): Promise<Array<T & { fallbackEstimate?: PriceFallbackEstimate }>> {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!isAiPriceFallbackEnabled() || !apiKey) return results;
  const missing = new Set(results.filter((result) => result.price == null || result.price <= 0).map((result) => result.assetId));
  const candidates = assets.filter((asset) => missing.has(asset.assetId) && (asset.assetType === 'stock' || asset.assetType === 'etf'));
  if (candidates.length === 0) return results;

  const verified = new Set((await readListings()).flatMap((listing) => {
    const code = verifiedPublicCode(listing);
    return code === null ? [] : [`${code}|${(listing.currency ?? '').trim().toUpperCase()}`];
  }));
  const estimates = new Map<string, PriceFallbackEstimate>();
  // 同一代號在不同帳戶只查一次。
  const byCode = new Map<string, PriceUpdateRequestAsset[]>();
  for (const asset of candidates) {
    const code = toQuoteSymbol(asset);
    if (verified.has(`${code}|${asset.currency.trim().toUpperCase()}`)) byCode.set(code, [...(byCode.get(code) ?? []), asset]);
  }
  for (const [code, group] of [...byCode].slice(0, MAX_ASSETS)) {
    try {
      const { reply, sources } = await requestEstimate(code, apiKey);
      for (const asset of group) {
        const estimate = normalizeAiPriceFallback(asset, code, reply, sources);
        if (estimate) estimates.set(asset.assetId, estimate);
      }
    } catch (error) {
      console.warn('[aiPriceFallback] 查詢失敗', { symbol: code, error: error instanceof Error ? error.message : 'unknown_error' });
    }
  }
  return results.map((result) => {
    const fallbackEstimate = estimates.get(result.assetId);
    return fallbackEstimate ? { ...result, price: null, fallbackEstimate } : result;
  });
}
