import { parseInstant } from "../src/lib/reportV2/period.js";
import { getFirebaseAdminDb } from "./firebaseAdmin.js";
import { QUOTE_FRESHNESS_WINDOW_MS } from "./priceFreshness.js";
import { readListingEvidence, toQuoteSymbol, verifiedPublicCode } from "./publicListing.js";
const TIMEOUT_MS = 1e4;
const MIN_CONFIDENCE = 0.75;
const MAX_ASSETS_ENV = Number.parseInt(process.env.AI_PRICE_FALLBACK_MAX_ASSETS ?? "3", 10);
const MAX_ASSETS = Math.max(0, Number.isFinite(MAX_ASSETS_ENV) ? MAX_ASSETS_ENV : 3);
const MODEL = process.env.AI_PRICE_FALLBACK_MODEL?.trim() || process.env.GROUNDED_GEMINI_MODEL?.trim() || "gemini-2.5-flash";
function isAiPriceFallbackEnabled() {
  return process.env.AI_PRICE_FALLBACK_ENABLED?.trim() === "1" && MAX_ASSETS > 0;
}
const AI_PRICE_FALLBACK_INSTRUCTIONS = [
  "Use Google Search to find the latest regular-session market price of the listed security identified by the public market symbol on the last line.",
  "Do not guess. Use only a page that clearly identifies the same symbol, exchange and share class.",
  "Prefer official exchange pages, issuer pages or other reputable market-data pages.",
  "Return only one valid JSON object with these keys and no markdown:",
  '"matched": true only if the page is for exactly this symbol;',
  '"symbol": the symbol shown on the page, written in the same format as the last line;',
  '"price": the price as a number;',
  '"currency": the ISO currency code shown on the page;',
  '"asOf": the quote time printed on the page, as ISO 8601 with a UTC offset, or null if the page does not print one. Never use the current time;',
  '"sourceUrl": the https address of the page;',
  '"confidence": a number from 0 to 1, below 0.75 if anything is ambiguous.'
].join("\n");
const buildAiPriceFallbackPrompt = (code) => `${AI_PRICE_FALLBACK_INSTRUCTIONS}
Public market symbol: ${code}`;
const record = (value) => typeof value === "object" && value !== null ? value : {};
const text = (value) => typeof value === "string" ? value.trim() : "";
function publicHost(address) {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(url.hostname)) return null;
    return url.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}
function parseReply(raw) {
  const body = raw.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] ?? raw.match(/\{[\s\S]*\}/)?.[0] ?? raw;
  try {
    const parsed = JSON.parse(body.trim());
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function checkAiPriceFallback(asset, symbol, payloadText, groundingSource, nowMs = Date.now()) {
  const reject = (reason) => ({ ok: false, reason });
  const reply = parseReply(payloadText);
  if (reply === null) return reject("bad_format");
  if (reply.matched !== true) return reject("not_matched");
  if (text(reply.symbol).toUpperCase() !== symbol) return reject("symbol_differs");
  const { price, confidence } = reply;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return reject("price_invalid");
  const currency = text(reply.currency).toUpperCase();
  if (!currency || currency !== asset.currency.trim().toUpperCase()) return reject("currency_differs");
  if (typeof confidence !== "number" || !(confidence >= MIN_CONFIDENCE && confidence <= 1)) return reject("low_confidence");
  const at = parseInstant(reply.asOf);
  if (at === null) return reject("time_missing");
  if (at > nowMs) return reject("time_in_future");
  if (nowMs - at > QUOTE_FRESHNESS_WINDOW_MS[asset.assetType === "etf" ? "etf" : "stock"]) return reject("time_stale");
  const host = publicHost(text(reply.sourceUrl));
  if (host === null || ![groundingSource ?? []].flat().some((address) => publicHost(address) === host)) return reject("source_unverified");
  return {
    ok: true,
    estimate: { symbol, price, currency, asOf: new Date(at).toISOString(), sourceName: host, sourceUrl: text(reply.sourceUrl), retrievedAt: new Date(nowMs).toISOString() }
  };
}
function normalizeAiPriceFallback(asset, symbol, payloadText, groundingSource) {
  const result = checkAiPriceFallback(asset, symbol, payloadText, groundingSource);
  if (result.ok === false) {
    console.warn("[aiPriceFallback] \u56DE\u8986\u672A\u901A\u904E\u6838\u5C0D\uFF0C\u4E0D\u63A1\u7528", { symbol, reason: result.reason });
    return null;
  }
  return result.estimate;
}
function readReply(response) {
  const candidates = record(response).candidates;
  const candidate = record(Array.isArray(candidates) ? candidates[0] : null);
  const parts = record(candidate.content).parts;
  const chunks = record(candidate.groundingMetadata).groundingChunks;
  return {
    reply: (Array.isArray(parts) ? parts : []).map((part) => text(record(part).text)).filter(Boolean).join("\n"),
    sources: (Array.isArray(chunks) ? chunks : []).map((chunk) => {
      const web = record(record(chunk).web);
      return publicHost(text(web.uri)) === "vertexaisearch.cloud.google.com" ? `https://${text(web.title).toLowerCase()}/` : text(web.uri);
    })
  };
}
async function requestEstimate(code, apiKey) {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildAiPriceFallbackPrompt(code) }] }],
      generationConfig: { maxOutputTokens: 1200 },
      tools: [{ googleSearch: {} }]
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  return readReply(await response.json());
}
async function readServerListings() {
  try {
    return await readListingEvidence(getFirebaseAdminDb());
  } catch {
    return [];
  }
}
async function applyAiPriceFallbackForMissingYahooResults(assets, results, readListings = readServerListings) {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!isAiPriceFallbackEnabled() || !apiKey) return results;
  const missing = new Set(results.filter((result) => result.price == null || result.price <= 0).map((result) => result.assetId));
  const candidates = assets.filter((asset) => missing.has(asset.assetId) && (asset.assetType === "stock" || asset.assetType === "etf"));
  if (candidates.length === 0) return results;
  const verified = new Set((await readListings()).flatMap((listing) => {
    const code = verifiedPublicCode(listing);
    return code === null ? [] : [`${code}|${(listing.currency ?? "").trim().toUpperCase()}`];
  }));
  const estimates = /* @__PURE__ */ new Map();
  const byCode = /* @__PURE__ */ new Map();
  for (const asset of candidates) {
    const code = toQuoteSymbol(asset);
    if (verified.has(`${code}|${asset.currency.trim().toUpperCase()}`)) byCode.set(code, [...byCode.get(code) ?? [], asset]);
  }
  for (const [code, group] of [...byCode].slice(0, MAX_ASSETS)) {
    try {
      const { reply, sources } = await requestEstimate(code, apiKey);
      for (const asset of group) {
        const estimate = normalizeAiPriceFallback(asset, code, reply, sources);
        if (estimate) estimates.set(asset.assetId, estimate);
      }
    } catch (error) {
      console.warn("[aiPriceFallback] \u67E5\u8A62\u5931\u6557", { symbol: code, error: error instanceof Error ? error.message : "unknown_error" });
    }
  }
  return results.map((result) => {
    const fallbackEstimate = estimates.get(result.assetId);
    return fallbackEstimate ? { ...result, price: null, fallbackEstimate } : result;
  });
}
export {
  AI_PRICE_FALLBACK_INSTRUCTIONS,
  applyAiPriceFallbackForMissingYahooResults,
  buildAiPriceFallbackPrompt,
  checkAiPriceFallback,
  isAiPriceFallbackEnabled,
  normalizeAiPriceFallback
};
