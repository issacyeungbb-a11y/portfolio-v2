import { convertToHKDValue, normalizeCurrencyCode } from "../src/lib/currency.js";
const AI_LAYER_OPTIONS = [
  { code: "semiconductor", label: "\u534A\u5C0E\u9AD4" },
  { code: "infrastructure", label: "\u57FA\u5EFA\uFF08\u4F3A\u670D\u5668\u3001\u7DB2\u7D61\u3001\u96FB\u529B\u3001\u6578\u64DA\u4E2D\u5FC3\uFF09" },
  { code: "cloud", label: "\u96F2\u7AEF\u5E73\u53F0" },
  { code: "application", label: "\u61C9\u7528\u8207\u8EDF\u4EF6" },
  { code: "fund", label: "\u4EBA\u5DE5\u667A\u80FD\u4E3B\u984C\u57FA\u91D1" },
  { code: "other", label: "\u5176\u4ED6\u4EBA\u5DE5\u667A\u80FD\u76F8\u95DC" },
  { code: "crypto", label: "\u4EBA\u5DE5\u667A\u80FD\u6982\u5FF5\u52A0\u5BC6\u8CA8\u5E63" },
  { code: "none", label: "\u975E\u4EBA\u5DE5\u667A\u80FD" }
];
const LAYER_LABELS = Object.fromEntries(AI_LAYER_OPTIONS.map((item) => [item.code, item.label]));
const AI_LAYER_CODES = new Set(AI_LAYER_OPTIONS.map((item) => item.code));
const MONITORED_SYMBOLS = /* @__PURE__ */ new Set([
  "MSFT",
  "NVDA",
  "PLTR",
  "GOOGL",
  "GOOG",
  "AMZN",
  "META",
  "ORCL",
  "AMD",
  "AVGO",
  "CRM",
  "ADBE",
  "NOW",
  "WDAY"
]);
const DEFAULT_LAYERS = {
  NVDA: "semiconductor",
  AMD: "semiconductor",
  AVGO: "semiconductor",
  TSM: "semiconductor",
  "2330.TW": "semiconductor",
  ASML: "semiconductor",
  MU: "semiconductor",
  MRVL: "semiconductor",
  ARM: "semiconductor",
  AMAT: "semiconductor",
  LRCX: "semiconductor",
  KLAC: "semiconductor",
  "0981.HK": "semiconductor",
  ALAB: "semiconductor",
  CRDO: "semiconductor",
  "000660.KS": "semiconductor",
  "8035.T": "semiconductor",
  "6857.T": "semiconductor",
  "6146.T": "semiconductor",
  SMCI: "infrastructure",
  DELL: "infrastructure",
  ANET: "infrastructure",
  VRT: "infrastructure",
  CRWV: "infrastructure",
  EQIX: "infrastructure",
  DLR: "infrastructure",
  COHR: "infrastructure",
  LITE: "infrastructure",
  CIEN: "infrastructure",
  HPE: "infrastructure",
  MSFT: "cloud",
  AMZN: "cloud",
  GOOGL: "cloud",
  GOOG: "cloud",
  ORCL: "cloud",
  BABA: "cloud",
  "9988.HK": "cloud",
  NBIS: "cloud",
  META: "application",
  PLTR: "application",
  CRM: "application",
  NOW: "application",
  ADBE: "application",
  WDAY: "application",
  SNOW: "application",
  "0700.HK": "application",
  BIDU: "application",
  "9888.HK": "application",
  SMH: "fund",
  SOXX: "fund",
  SOXL: "fund",
  BOTZ: "fund",
  AIQ: "fund",
  CHAT: "fund",
  WTAI: "fund",
  THNQ: "fund"
};
const DEFAULT_AI_CRYPTO = /* @__PURE__ */ new Set(["RENDER", "RNDR", "AKT", "FET", "ASI", "AGIX", "TAO", "VIRTUAL"]);
const STABLECOINS = /* @__PURE__ */ new Set(["USDT", "USDC", "DAI", "FDUSD", "TUSD", "USDE", "PYUSD", "USDD"]);
const CRYPTO_KEY_PREFIX = "crypto:";
const HK_PREFIX = /^(?:HK|HKEX|SEHK)[.:]/;
const US_PREFIX = /^(?:US|NASDAQ|NYSE|AMEX)[.:]/;
const JP_PREFIX = /^(?:JP|TSE)[.:]/;
function normalizeAiSymbol(raw, currency = "") {
  let symbol = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!symbol) return "";
  let market = "";
  if (HK_PREFIX.test(symbol)) {
    market = "HK";
    symbol = symbol.replace(HK_PREFIX, "");
  } else if (JP_PREFIX.test(symbol)) {
    market = "JP";
    symbol = symbol.replace(JP_PREFIX, "");
  } else if (US_PREFIX.test(symbol)) {
    market = "US";
    symbol = symbol.replace(US_PREFIX, "");
  }
  if (/\.(?:HK|HKG)$/.test(symbol)) {
    market = "HK";
    symbol = symbol.replace(/\.(?:HK|HKG)$/, "");
  } else if (/\.(?:T|JP)$/.test(symbol)) {
    market = "JP";
    symbol = symbol.replace(/\.(?:T|JP)$/, "");
  } else if (/\.US$/.test(symbol)) {
    market = "US";
    symbol = symbol.replace(/\.US$/, "");
  }
  if (/^\d+$/.test(symbol)) {
    if (!market) market = normalizeCurrencyCode(currency) === "JPY" ? "JP" : "HK";
    if (market === "JP") return `${symbol}.T`;
    if (market === "HK") return `${String(Number(symbol)).padStart(4, "0")}.HK`;
  }
  return symbol;
}
function normalizeCryptoSymbol(raw) {
  return String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "").replace(/[-/](?:USD|USDT|USDC)$/, "");
}
function aiClassKey(symbol, currency = "", assetType = "") {
  if (assetType === "crypto") {
    const crypto = normalizeCryptoSymbol(symbol);
    return crypto ? `${CRYPTO_KEY_PREFIX}${crypto}` : "";
  }
  return normalizeAiSymbol(symbol, currency);
}
const isCryptoKey = (key) => key.startsWith(CRYPTO_KEY_PREFIX);
function isLayerAllowedForKey(key, layer) {
  if (!AI_LAYER_CODES.has(layer)) return false;
  return isCryptoKey(key) ? layer === "crypto" || layer === "none" : layer !== "crypto";
}
function sanitizeOverrides(raw) {
  const output = {};
  if (!raw || typeof raw !== "object") return output;
  for (const [rawKey, value] of Object.entries(raw)) {
    const trimmed = rawKey.trim();
    const key = trimmed.toLowerCase().startsWith(CRYPTO_KEY_PREFIX) ? aiClassKey(trimmed.slice(CRYPTO_KEY_PREFIX.length), "", "crypto") : normalizeAiSymbol(trimmed);
    if (key && typeof value === "string" && isLayerAllowedForKey(key, value)) output[key] = value;
  }
  return output;
}
const NEVER_AI_ASSET_TYPES = /* @__PURE__ */ new Set(["bond", "cash"]);
function classifyAiHolding(symbol, overrides = {}, currency = "", assetType = "") {
  const unclassified = { layer: "none", classifiedBy: "unclassified" };
  if (NEVER_AI_ASSET_TYPES.has(assetType)) return unclassified;
  const key = aiClassKey(symbol, currency, assetType);
  if (!key) return unclassified;
  if (overrides[key]) return { layer: overrides[key], classifiedBy: "override" };
  if (isCryptoKey(key)) {
    return DEFAULT_AI_CRYPTO.has(key.slice(CRYPTO_KEY_PREFIX.length)) ? { layer: "crypto", classifiedBy: "default" } : unclassified;
  }
  if (DEFAULT_LAYERS[key]) return { layer: DEFAULT_LAYERS[key], classifiedBy: "default" };
  return unclassified;
}
function mergeByKey(rows, totalValueHKD) {
  const merged = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const key = row.classKey || row.id;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...row, accountSources: [...row.accountSources] });
      continue;
    }
    existing.valueHKD += row.valueHKD;
    for (const source of row.accountSources) {
      if (!existing.accountSources.includes(source)) existing.accountSources.push(source);
    }
  }
  const result = [...merged.values()];
  for (const row of result) row.shareOfTotal = totalValueHKD > 0 ? row.valueHKD / totalValueHKD : 0;
  return result.sort((a, b) => b.valueHKD - a.valueHKD);
}
function computeAiExposure(holdings, overrides = {}, fxRates) {
  const rows = holdings.map((holding) => {
    const { layer, classifiedBy } = classifyAiHolding(holding.symbol, overrides, holding.currency, holding.assetType);
    const isCrypto = holding.assetType === "crypto";
    const symbol = isCrypto ? normalizeCryptoSymbol(holding.symbol) : normalizeAiSymbol(holding.symbol, holding.currency);
    return {
      id: holding.id,
      symbol: symbol || holding.symbol,
      classKey: aiClassKey(holding.symbol, holding.currency, holding.assetType),
      name: holding.name,
      assetType: holding.assetType,
      accountSources: holding.accountSource ? [holding.accountSource] : [],
      valueHKD: convertToHKDValue(Number(holding.marketValue) || 0, holding.currency, fxRates),
      shareOfTotal: 0,
      layer,
      layerLabel: LAYER_LABELS[layer],
      classifiedBy,
      monitored: !isCrypto && MONITORED_SYMBOLS.has(symbol)
    };
  });
  const totalValueHKD = rows.reduce((sum, row) => sum + row.valueHKD, 0);
  const debtValueHKD = rows.reduce((sum, row) => sum + (row.valueHKD < 0 ? -row.valueHKD : 0), 0);
  for (const row of rows) row.shareOfTotal = totalValueHKD > 0 ? row.valueHKD / totalValueHKD : 0;
  const ai = mergeByKey(rows.filter((row) => row.layer !== "none" && row.valueHKD > 0), totalValueHKD);
  const aiValueHKD = ai.reduce((sum, row) => sum + row.valueHKD, 0);
  const layers = AI_LAYER_OPTIONS.filter((option) => option.code !== "none").map((option) => {
    const members = ai.filter((row) => row.layer === option.code);
    const valueHKD = members.reduce((sum, row) => sum + row.valueHKD, 0);
    return {
      code: option.code,
      label: option.label,
      valueHKD,
      count: members.length,
      shareOfTotal: totalValueHKD > 0 ? valueHKD / totalValueHKD : 0,
      shareOfAi: aiValueHKD > 0 ? valueHKD / aiValueHKD : 0
    };
  }).filter((layer) => layer.count > 0);
  const candidates = mergeByKey(
    rows.filter((row) => row.layer === "none" && row.valueHKD > 0 && (row.assetType === "stock" || row.assetType === "etf" || row.assetType === "crypto" && !STABLECOINS.has(normalizeCryptoSymbol(row.symbol)))),
    totalValueHKD
  );
  return {
    totalValueHKD,
    debtValueHKD,
    aiValueHKD,
    aiShare: totalValueHKD > 0 ? aiValueHKD / totalValueHKD : 0,
    fxSource: fxRates ? "persisted" : "default",
    layers,
    holdings: ai,
    candidates,
    monitoredCount: ai.filter((row) => row.monitored).length,
    unmonitoredCount: ai.filter((row) => !row.monitored).length
  };
}
const EXPOSURE_BANDS = { moderate: 0.1, elevated: 0.25, concentrated: 0.4, singleName: 0.1, layerDominance: 0.7 };
const percent = (value) => `${(value * 100).toFixed(1)}%`;
function buildAiCycleGuidance(signal, exposure) {
  const items = [];
  const level = signal.stance.level;
  const share = exposure.aiShare;
  const shareText = percent(share);
  if (exposure.holdings.length === 0) {
    items.push({
      tone: "neutral",
      title: "\u672A\u6709\u4EBA\u5DE5\u667A\u80FD\u76F8\u95DC\u6301\u5009",
      text: "\u7D44\u5408\u5167\u672A\u6709\u88AB\u6B78\u985E\u70BA\u4EBA\u5DE5\u667A\u80FD\u76F8\u95DC\u7684\u6301\u5009\uFF0C\u677F\u584A\u8A0A\u865F\u66AB\u6642\u53EA\u4F5C\u80CC\u666F\u53C3\u8003\u3002\u5982\u5206\u985E\u6709\u907A\u6F0F\uFF0C\u53EF\u5728\u4E0B\u65B9\u300C\u672A\u5206\u985E\u7684\u80A1\u7968\u53CA\u57FA\u91D1\u300D\u66F4\u6B63\u3002"
    });
  } else if (level === null) {
    items.push({
      tone: "neutral",
      title: "\u66AB\u7121\u52A0\u6E1B\u78BC\u50BE\u5411",
      text: `\u76E3\u5BDF\u7CFB\u7D71\u672C\u6B21\u672A\u80FD\u7D66\u51FA\u66AB\u5B9A\u8B80\u6578\uFF1B\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\uFF0C\u8ACB\u6309\u539F\u6709\u8A08\u5283\u8655\u7406\u3002`
    });
  } else if (level <= -2) {
    items.push(share >= EXPOSURE_BANDS.moderate ? { tone: "danger", title: "\u8A0A\u865F\u5C6C\u660E\u986F\u6E1B\u78BC", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u53EF\u8003\u616E\u5206\u6279\u964D\u4F4E\uFF0C\u5148\u8655\u7406\u4F54\u6BD4\u6700\u5927\u7684\u9805\u76EE\uFF1B\u65B0\u589E\u8CC7\u91D1\u4E0D\u5B9C\u6295\u5165\u6B64\u677F\u584A\u3002` } : { tone: "caution", title: "\u8A0A\u865F\u5C6C\u660E\u986F\u6E1B\u78BC", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u53EA\u6709 ${shareText}\uFF0C\u5F71\u97FF\u6709\u9650\uFF1B\u907F\u514D\u52A0\u78BC\u5373\u53EF\u3002` });
  } else if (level === -1) {
    items.push(share >= EXPOSURE_BANDS.elevated ? { tone: "caution", title: "\u8A0A\u865F\u504F\u5411\u6E1B\u78BC\uFF0C\u800C\u4F54\u6BD4\u504F\u9AD8", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u65B0\u589E\u8CC7\u91D1\u5B9C\u66AB\u7DE9\u6295\u5165\u6B64\u677F\u584A\uFF0C\u4E26\u53EF\u70BA\u6700\u5927\u7684\u6301\u5009\u9810\u5148\u8A02\u7ACB\u5206\u6279\u6E1B\u6301\u7684\u689D\u4EF6\u3002` } : { tone: "caution", title: "\u8A0A\u865F\u504F\u5411\u6E1B\u78BC", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\uFF0C\u672A\u7B97\u504F\u9AD8\uFF1B\u7DAD\u6301\u73FE\u72C0\u3001\u907F\u514D\u52A0\u78BC\u5373\u53EF\u3002` });
  } else if (level === 0) {
    items.push(share >= EXPOSURE_BANDS.concentrated ? { tone: "caution", title: "\u8A0A\u865F\u4E2D\u6027\uFF0C\u4F46\u4F54\u6BD4\u5DF2\u9AD8\u5EA6\u96C6\u4E2D", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u96C6\u4E2D\u5EA6\u672C\u8EAB\u5DF2\u662F\u4E3B\u8981\u98A8\u96AA\uFF0C\u4E0D\u5B9C\u518D\u52A0\u3002` } : { tone: "neutral", title: "\u8A0A\u865F\u4E2D\u6027", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u7DAD\u6301\u73FE\u6709\u90E8\u7F72\uFF0C\u6BCB\u9808\u56E0\u672C\u9031\u8B80\u6578\u8ABF\u6574\u3002` });
  } else if (share >= EXPOSURE_BANDS.concentrated) {
    items.push({ tone: "caution", title: "\u8A0A\u865F\u504F\u5411\u52A0\u78BC\uFF0C\u4F46\u4F54\u6BD4\u5DF2\u9AD8\u5EA6\u96C6\u4E2D", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u5DF2\u9054 ${shareText}\uFF0C\u52A0\u78BC\u7A7A\u9593\u6709\u9650\uFF1B\u8A0A\u865F\u8F49\u597D\u4E26\u4E0D\u7B49\u65BC\u61C9\u8A72\u63D0\u9AD8\u96C6\u4E2D\u5EA6\u3002` });
  } else if (share >= EXPOSURE_BANDS.elevated) {
    items.push({ tone: "neutral", title: "\u8A0A\u865F\u504F\u5411\u52A0\u78BC\uFF0C\u4F54\u6BD4\u5DF2\u4E0D\u4F4E", text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u5982\u8981\u589E\u6301\uFF0C\u5B9C\u5C0F\u984D\u5206\u6279\uFF0C\u4E26\u4EE5 ${percent(EXPOSURE_BANDS.concentrated)} \u70BA\u53C3\u8003\u4E0A\u9650\u3002` });
  } else {
    items.push({
      tone: "positive",
      title: level >= 2 ? "\u8A0A\u865F\u5C6C\u660E\u986F\u52A0\u78BC\uFF0C\u4F54\u6BD4\u4ECD\u6709\u7A7A\u9593" : "\u8A0A\u865F\u504F\u5411\u52A0\u78BC\uFF0C\u4F54\u6BD4\u4ECD\u6709\u7A7A\u9593",
      text: `\u4F60\u7684\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u70BA ${shareText}\u3002\u5982\u8981\u589E\u6301\uFF0C\u5B9C\u5206\u6279\u9032\u884C\uFF0C\u4E26\u4EE5 ${percent(EXPOSURE_BANDS.elevated)} \u70BA\u53C3\u8003\u4E0A\u9650\u3002`
    });
  }
  const largest = exposure.holdings[0];
  if (largest && largest.shareOfTotal >= EXPOSURE_BANDS.singleName) {
    items.push({
      tone: "caution",
      title: "\u55AE\u4E00\u6301\u5009\u6BD4\u91CD\u504F\u9AD8",
      text: `${largest.symbol} \u4F54\u7E3D\u8CC7\u7522 ${percent(largest.shareOfTotal)}\u3002\u677F\u584A\u8A0A\u865F\u4E26\u4E0D\u6DB5\u84CB\u500B\u5225\u516C\u53F8\u7684\u98A8\u96AA\uFF0C\u55AE\u4E00\u6301\u5009\u7684\u6CE2\u52D5\u53EF\u4EE5\u9060\u5927\u65BC\u677F\u584A\u3002`
    });
  }
  const dominant = exposure.layers.find((layer) => layer.code !== "crypto" && layer.shareOfAi >= EXPOSURE_BANDS.layerDominance);
  if (dominant && exposure.holdings.length > 1) {
    items.push({
      tone: "neutral",
      title: "\u96C6\u4E2D\u5728\u50F9\u503C\u93C8\u7684\u55AE\u4E00\u74B0\u7BC0",
      text: `\u4EBA\u5DE5\u667A\u80FD\u6301\u5009\u4E2D\u6709 ${percent(dominant.shareOfAi)} \u96C6\u4E2D\u5728\u300C${dominant.label}\u300D\u3002\u8A72\u74B0\u7BC0\u4E00\u65E6\u8F49\u5F31\uFF0C\u5176\u4ED6\u74B0\u7BC0\u672A\u5FC5\u80FD\u5920\u62B5\u92B7\u3002`
    });
  }
  const crypto = exposure.layers.find((layer) => layer.code === "crypto");
  if (crypto) {
    items.push({
      tone: crypto.shareOfTotal >= EXPOSURE_BANDS.singleName ? "caution" : "neutral",
      title: "\u4EBA\u5DE5\u667A\u80FD\u6982\u5FF5\u52A0\u5BC6\u8CA8\u5E63\u4E0D\u5728\u8A0A\u865F\u7BC4\u570D",
      text: `\u4EBA\u5DE5\u667A\u80FD\u6982\u5FF5\u52A0\u5BC6\u8CA8\u5E63\u4F54\u7E3D\u8CC7\u7522 ${percent(crypto.shareOfTotal)}\uFF08\u4F54\u4EBA\u5DE5\u667A\u80FD\u6301\u5009 ${percent(crypto.shareOfAi)}\uFF09\u3002\u5B83\u5011\u7684\u8D70\u52E2\u4E3B\u8981\u7531\u52A0\u5BC6\u5E02\u5834\u7684\u8CC7\u91D1\u8207\u6558\u4E8B\u5E36\u52D5\uFF0C\u677F\u584A\u8A0A\u865F\u53EA\u6DB5\u84CB\u5341\u4E09\u9593\u7F8E\u570B\u4E0A\u5E02\u5927\u578B\u516C\u53F8\uFF0C\u5C0D\u9019\u90E8\u5206\u5E7E\u4E4E\u6C92\u6709\u4EE3\u8868\u6027\uFF0C\u4EA6\u4E0D\u53CD\u6620\u4EE3\u5E63\u672C\u8EAB\u7684\u98A8\u96AA\u3002`
    });
  }
  if (exposure.unmonitoredCount > 0) {
    items.push({
      tone: "neutral",
      title: "\u90E8\u5206\u6301\u5009\u4E0D\u5728\u76E3\u5BDF\u7BC4\u570D",
      text: `\u6709 ${exposure.unmonitoredCount} \u9805\u4EBA\u5DE5\u667A\u80FD\u6301\u5009\u4E0D\u5C6C\u65BC\u76E3\u5BDF\u7CFB\u7D71\u6DB5\u84CB\u7684\u5341\u4E09\u9593\u516C\u53F8\uFF0C\u8A0A\u865F\u5C0D\u9019\u4E9B\u6301\u5009\u7684\u4EE3\u8868\u6027\u8F03\u4F4E\u3002`
    });
  }
  if (signal.freshness.stale) {
    items.push({
      tone: "caution",
      title: "\u57FA\u672C\u9762\u6578\u64DA\u5DF2\u904E\u671F",
      text: `${signal.freshness.stale_reason_zh ?? "\u6700\u65B0\u4E00\u5B63\u696D\u7E3E\u5C1A\u672A\u5165\u5EAB"}\u3002\u4EE5\u4E0A\u63D0\u793A\u53EA\u5B9C\u4F5C\u80CC\u666F\u53C3\u8003\u3002`
    });
  } else if (signal.stance.confidence === "LOW") {
    items.push({ tone: "caution", title: "\u672C\u6B21\u4FE1\u5FC3\u5C6C\u4F4E", text: `${signal.stance.confidence_notes_zh.join("\uFF1B")}\u3002\u4EE5\u4E0A\u63D0\u793A\u53EA\u5B9C\u4F5C\u80CC\u666F\u53C3\u8003\u3002` });
  }
  return items;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requireScore(value, label) {
  if (value === null) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`\u8A0A\u865F\u6A94\u7684${label}\u5206\u6578\u7121\u6548\u3002`);
  }
}
function parseAiCycleSignal(raw) {
  if (!isRecord(raw)) throw new Error("\u8A0A\u865F\u6A94\u4E0D\u662F\u6709\u6548\u7684\u8CC7\u6599\u7269\u4EF6\u3002");
  if (raw.schema_version !== 1) throw new Error(`\u4E0D\u652F\u63F4\u7684\u8A0A\u865F\u6A94\u7248\u672C\uFF1A${String(raw.schema_version)}\u3002`);
  if (typeof raw.as_of_date !== "string" || !ISO_DATE.test(raw.as_of_date)) throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u6709\u6548\u7684\u8B80\u6578\u65E5\u671F\u3002");
  if (typeof raw.generated_at !== "string" || Number.isNaN(Date.parse(raw.generated_at))) throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u6709\u6548\u7684\u7522\u751F\u6642\u9593\u3002");
  for (const key of ["ami", "abri"]) {
    const index = raw[key];
    if (!isRecord(index)) throw new Error(`\u8A0A\u865F\u6A94\u7F3A\u5C11 ${key} \u8B80\u6578\u3002`);
    requireScore(index.score, key === "ami" ? "\u8B8A\u73FE\u6307\u6578" : "\u6CE1\u6CAB\u98A8\u96AA\u6307\u6578");
    if (typeof index.weight_covered !== "number" || index.weight_covered < 0 || index.weight_covered > 1.0001) {
      throw new Error(`\u8A0A\u865F\u6A94\u7684 ${key} \u5DF2\u8986\u84CB\u6B0A\u91CD\u7121\u6548\u3002`);
    }
    if (!Array.isArray(index.pillars_used) || !Array.isArray(index.pillars_not_used)) throw new Error(`\u8A0A\u865F\u6A94\u7684 ${key} \u652F\u67F1\u6E05\u55AE\u7121\u6548\u3002`);
  }
  const stance = raw.stance;
  if (!isRecord(stance) || typeof stance.code !== "string" || typeof stance.label_zh !== "string") throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u52A0\u6E1B\u78BC\u50BE\u5411\u3002");
  if (stance.level !== null && (typeof stance.level !== "number" || !Number.isInteger(stance.level) || Math.abs(stance.level) > 2)) {
    throw new Error("\u8A0A\u865F\u6A94\u7684\u52A0\u6E1B\u78BC\u7D1A\u5225\u7121\u6548\u3002");
  }
  if (!["LOW", "MEDIUM", "HIGH"].includes(String(stance.confidence))) throw new Error("\u8A0A\u865F\u6A94\u7684\u4FE1\u5FC3\u7D1A\u5225\u7121\u6548\u3002");
  if (!Array.isArray(stance.reasons_zh) || !Array.isArray(stance.confidence_notes_zh) || !Array.isArray(stance.caps_zh)) {
    throw new Error("\u8A0A\u865F\u6A94\u7684\u50BE\u5411\u7406\u7531\u7121\u6548\u3002");
  }
  const ami = raw.ami;
  const abri = raw.abri;
  if (stance.level !== null && (ami.score === null || abri.score === null)) throw new Error("\u8A0A\u865F\u6A94\u6709\u50BE\u5411\u7D1A\u5225\u4F46\u7F3A\u5C11\u66AB\u5B9A\u5206\u6578\u3002");
  const pillars = raw.pillars;
  if (!isRecord(pillars) || !Array.isArray(pillars.ami) || !Array.isArray(pillars.abri)) throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u652F\u67F1\u660E\u7D30\u3002");
  for (const pillar of [...pillars.ami, ...pillars.abri]) {
    if (!isRecord(pillar) || typeof pillar.code !== "string") throw new Error("\u8A0A\u865F\u6A94\u7684\u652F\u67F1\u660E\u7D30\u7121\u6548\u3002");
    requireScore(pillar.score, `\u652F\u67F1 ${pillar.code} `);
  }
  if (!isRecord(raw.cycle)) throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u9031\u671F\u8B80\u6578\u3002");
  const pulse = raw.pulse;
  if (!isRecord(pulse) || !["OK", "PARTIAL", "UNAVAILABLE"].includes(String(pulse.status)) || !Array.isArray(pulse.macro) || !Array.isArray(pulse.flags)) {
    throw new Error("\u8A0A\u865F\u6A94\u7684\u6BCF\u9031\u8108\u640F\u7121\u6548\u3002");
  }
  if (!isRecord(raw.freshness) || typeof raw.freshness.stale !== "boolean") throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u65B0\u9BAE\u5EA6\u8CC7\u6599\u3002");
  if (!Array.isArray(raw.history)) throw new Error("\u8A0A\u865F\u6A94\u7F3A\u5C11\u6B77\u53F2\u8B80\u6578\u3002");
  return normalizeForDisplay(raw);
}
function normalizeForDisplay(raw) {
  const pulse = raw.pulse;
  const keepRecords = (items) => Array.isArray(items) ? items.filter(isRecord) : [];
  const history = /* @__PURE__ */ new Map();
  for (const row of keepRecords(raw.history)) {
    if (typeof row.as_of_date === "string" && ISO_DATE.test(row.as_of_date) && typeof row.period === "string") history.set(row.as_of_date, row);
  }
  const index = (value) => {
    const entry = value;
    return { ...entry, pillars_not_used: keepRecords(entry.pillars_not_used) };
  };
  const universe = isRecord(raw.coverage_universe) ? raw.coverage_universe : {};
  return {
    ...raw,
    ami: index(raw.ami),
    abri: index(raw.abri),
    pulse: {
      ...pulse,
      macro: keepRecords(pulse.macro).filter((item) => typeof item.code === "string" && typeof item.label_zh === "string" && typeof item.value === "number" && Number.isFinite(item.value)),
      flags: keepRecords(pulse.flags).filter((item) => typeof item.label_zh === "string"),
      failures: keepRecords(pulse.failures)
    },
    history: [...history.values()].sort((a, b) => String(a.as_of_date).localeCompare(String(b.as_of_date))),
    coverage_universe: {
      company_count: typeof universe.company_count === "number" ? universe.company_count : 0,
      note_zh: typeof universe.note_zh === "string" ? universe.note_zh : ""
    }
  };
}
function describeFormalIndexStatus(signal) {
  const pct = (value) => typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "\u2014";
  const coverage = `\u8B8A\u73FE\u6307\u6578\u8CC7\u6599\u8986\u84CB ${pct(signal.ami.formal_data_coverage)}\u3001\u6CE1\u6CAB\u98A8\u96AA\u6307\u6578 ${pct(signal.abri.formal_data_coverage)}`;
  const published = [
    typeof signal.ami.formal_score === "number" ? `\u8B8A\u73FE\u6307\u6578 ${signal.ami.formal_score.toFixed(1)}` : null,
    typeof signal.abri.formal_score === "number" ? `\u6CE1\u6CAB\u98A8\u96AA\u6307\u6578 ${signal.abri.formal_score.toFixed(1)}` : null
  ].filter((item) => item !== null);
  if (published.length === 2) return `\u6B63\u5F0F\u5206\u6578\u5DF2\u767C\u5E03\uFF1A${published.join("\u3001")}\uFF08${coverage}\uFF09\u3002`;
  if (published.length === 1) return `\u53EA\u6709\u90E8\u5206\u6B63\u5F0F\u5206\u6578\u5DF2\u767C\u5E03\uFF1A${published[0]}\uFF1B\u53E6\u4E00\u9805\u5C1A\u672A\u9054\u5230\u767C\u5E03\u689D\u4EF6\uFF08${coverage}\uFF09\u3002`;
  return `\u6B63\u5F0F\u5206\u6578\u5747\u5C1A\u672A\u767C\u5E03\uFF08${coverage}\uFF1B\u6B63\u5F0F\u6307\u6578\u9808\u8986\u84CB\u7387\u9054\u516D\u6210\u624D\u767C\u5E03\uFF09\uFF0C\u4EE5\u4E0A\u5747\u70BA\u66AB\u5B9A\u8B80\u6578\u3002`;
}
const MAX_WEEKLY_RUNS = 104;
function parseAiCycleWeeklyRuns(raw) {
  if (!isRecord(raw) || !Array.isArray(raw.runs)) return [];
  const byDate = /* @__PURE__ */ new Map();
  for (const run of raw.runs) {
    if (isRecord(run) && typeof run.as_of_date === "string" && ISO_DATE.test(run.as_of_date) && typeof run.stance_code === "string") {
      byDate.set(run.as_of_date, run);
    }
  }
  return [...byDate.values()].sort((a, b) => a.as_of_date.localeCompare(b.as_of_date)).slice(-MAX_WEEKLY_RUNS);
}
function isNewerSignal(candidate, stored) {
  if (!stored) return true;
  return Date.parse(candidate.generated_at) >= Date.parse(stored.generated_at);
}
function signalAgeDays(signal, now = /* @__PURE__ */ new Date()) {
  const asOf = Date.parse(`${signal.as_of_date}T00:00:00Z`);
  return Math.max(0, Math.floor((now.getTime() - asOf) / 864e5));
}
const SIGNAL_OVERDUE_DAYS = 10;
const AI_CYCLE_ANALYSIS_SYSTEM_PROMPT = [
  "\u4F60\u662F\u4E00\u540D\u5BE9\u614E\u7684\u6295\u8CC7\u7D44\u5408\u5206\u6790\u54E1\uFF0C\u70BA\u4E00\u4F4D\u500B\u4EBA\u6295\u8CC7\u8005\u89E3\u8B80\u300C\u4EBA\u5DE5\u667A\u80FD\u7522\u696D\u9031\u671F\u300D\u8A0A\u865F\u8207\u5176\u6301\u5009\u7684\u95DC\u4FC2\u3002",
  "\u5FC5\u9808\u9075\u5B88\uFF1A",
  "1. \u5168\u6587\u4F7F\u7528\u66F8\u9762\u4E2D\u6587\uFF0C\u4E0D\u53EF\u593E\u96DC\u82F1\u6587\uFF1B\u516C\u53F8\u4EE5\u80A1\u7968\u4EE3\u865F\u7A31\u547C\u5373\u53EF\u3002",
  "2. \u53EA\u53EF\u5F15\u7528\u8F38\u5165\u8CC7\u6599\u5167\u7684\u6578\u5B57\u8207\u7D50\u8AD6\uFF0C\u4E0D\u53EF\u52A0\u5165\u8F38\u5165\u4EE5\u5916\u7684\u65B0\u805E\u3001\u4F30\u503C\u3001\u50F9\u683C\u6216\u9810\u6E2C\u3002",
  "3. \u8A0A\u865F\u662F\u6574\u500B\u677F\u584A\u7684\u5B63\u5EA6\u6EEF\u5F8C\u53C3\u8003\uFF0C\u4E0D\u662F\u500B\u5225\u80A1\u7968\u7684\u8CB7\u8CE3\u8A0A\u865F\uFF0C\u4EA6\u4E0D\u662F\u50F9\u683C\u9810\u6E2C\uFF1B\u4E0D\u53EF\u628A\u5B83\u8AAA\u6210\u78BA\u5B9A\u7684\u7D50\u8AD6\u3002",
  "4. \u5982\u8A0A\u865F\u4FE1\u5FC3\u5C6C\u4F4E\u6216\u57FA\u672C\u9762\u6578\u64DA\u5DF2\u904E\u671F\uFF0C\u5FC5\u9808\u5728\u958B\u9996\u8AAA\u660E\uFF0C\u4E26\u76F8\u61C9\u964D\u4F4E\u7D50\u8AD6\u7684\u5F37\u5EA6\u3002",
  "5. \u7167\u5BE6\u8AAA\uFF0C\u4E0D\u8981\u7F8E\u5316\uFF1B\u8CC7\u6599\u4E0D\u8DB3\u4EE5\u652F\u6301\u7684\u5224\u65B7\uFF0C\u76F4\u63A5\u8AAA\u660E\u7121\u6CD5\u5224\u65B7\u3002",
  "6. \u4E0D\u8981\u5EFA\u8B70\u5177\u9AD4\u8CB7\u8CE3\u50F9\u4F4D\u6216\u80A1\u6578\u3002",
  "7. \u4EBA\u5DE5\u667A\u80FD\u6982\u5FF5\u52A0\u5BC6\u8CA8\u5E63\u7684\u8D70\u52E2\u4E3B\u8981\u7531\u52A0\u5BC6\u5E02\u5834\u9A45\u52D5\uFF0C\u677F\u584A\u8A0A\u865F\u5C0D\u5B83\u5011\u5E7E\u4E4E\u6C92\u6709\u4EE3\u8868\u6027\uFF0C\u5982\u6301\u5009\u5167\u6709\uFF0C\u5FC5\u9808\u5982\u5BE6\u8AAA\u660E\u3002",
  "\u8F38\u51FA\u683C\u5F0F\uFF08\u7D14\u6587\u5B57\uFF0C\u4F7F\u7528\u4EE5\u4E0B\u4E94\u500B\u6A19\u984C\uFF0C\u6BCF\u500B\u6A19\u984C\u7368\u4F54\u4E00\u884C\u4E26\u4EE5\u3010\u3011\u5305\u4F4F\uFF09\uFF1A",
  "\u3010\u4E00\u53E5\u7E3D\u7D50\u3011",
  "\u3010\u9031\u671F\u4F4D\u7F6E\u3011\uFF08\u8B8A\u73FE\u8207\u6CE1\u6CAB\u98A8\u96AA\u5169\u500B\u8B80\u6578\u5404\u81EA\u8AAA\u660E\u751A\u9EBC\u3001\u7F3A\u4E86\u54EA\u4E9B\u652F\u67F1\u3001\u52D5\u91CF\u65B9\u5411\uFF09",
  "\u3010\u5C0D\u6211\u6301\u5009\u7684\u542B\u7FA9\u3011\uFF08\u5F15\u7528\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u3001\u6700\u5927\u6301\u5009\u3001\u6240\u5C6C\u74B0\u7BC0\uFF09",
  "\u3010\u53EF\u8003\u616E\u7684\u505A\u6CD5\u3011\uFF08\u5206\u5225\u8AAA\u660E\u5728\u751A\u9EBC\u60C5\u6CC1\u4E0B\u52A0\u78BC\u3001\u6301\u6709\u3001\u6E1B\u78BC\u624D\u5408\u7406\uFF0C\u4E26\u6307\u51FA\u672C\u6B21\u8B80\u6578\u8F03\u63A5\u8FD1\u54EA\u4E00\u7A2E\uFF09",
  "\u3010\u8CC7\u6599\u9650\u5236\u3011",
  "\u5168\u6587\u4E0D\u8D85\u904E\u4E03\u767E\u5B57\u3002"
].join("\n");
function buildAiCycleAnalysisPrompt(signal, exposure, guidance, question = "") {
  const round = (value) => Math.round(value * 1e3) / 1e3;
  const input = {
    \u8B80\u6578\u65E5\u671F: signal.as_of_date,
    \u52A0\u6E1B\u78BC\u50BE\u5411: {
      \u7D50\u8AD6: signal.stance.label_zh,
      \u7D1A\u5225: signal.stance.level,
      \u4FE1\u5FC3: signal.stance.confidence_zh,
      \u7406\u7531: signal.stance.reasons_zh,
      \u4FE1\u5FC3\u8AAA\u660E: signal.stance.confidence_notes_zh,
      \u4E0A\u9650\u8AAA\u660E: signal.stance.caps_zh
    },
    \u8B8A\u73FE\u6307\u6578: {
      \u66AB\u5B9A\u5206\u6578: signal.ami.score,
      \u5DF2\u8986\u84CB\u6B0A\u91CD: signal.ami.weight_covered,
      \u5169\u5B63\u8B8A\u5316: signal.ami.change_2q,
      \u56DB\u5B63\u8B8A\u5316: signal.ami.change_4q,
      \u672A\u63A1\u7528\u652F\u67F1: signal.ami.pillars_not_used.map((item) => `${item.label_zh}\uFF1A${item.reason_zh ?? ""}`)
    },
    \u6CE1\u6CAB\u98A8\u96AA\u6307\u6578: {
      \u66AB\u5B9A\u5206\u6578: signal.abri.score,
      \u5DF2\u8986\u84CB\u6B0A\u91CD: signal.abri.weight_covered,
      \u5169\u5B63\u8B8A\u5316: signal.abri.change_2q,
      \u56DB\u5B63\u8B8A\u5316: signal.abri.change_4q,
      \u672A\u63A1\u7528\u652F\u67F1: signal.abri.pillars_not_used.map((item) => `${item.label_zh}\uFF1A${item.reason_zh ?? ""}`)
    },
    \u5019\u9078\u9031\u671F: signal.cycle.candidate_state_zh,
    \u6B63\u5F0F\u6307\u6578\u72C0\u614B: describeFormalIndexStatus(signal),
    \u652F\u67F1\u5206\u6578: [...signal.pillars.ami, ...signal.pillars.abri].filter((pillar) => pillar.used_in_provisional).map((pillar) => ({ \u652F\u67F1: pillar.label_zh, \u5206\u6578: pillar.score, \u4F86\u6E90\u7D1A\u5225: pillar.source_tier })),
    \u6BCF\u9031\u8108\u640F: signal.pulse.status === "UNAVAILABLE" ? "\u672C\u6B21\u672A\u80FD\u53D6\u5F97" : {
      \u89C0\u5BDF\u540D\u55AE: signal.pulse.basket,
      \u5B8F\u89C0: signal.pulse.macro.map((item) => ({ \u9805\u76EE: item.label_zh, \u6578\u503C: item.value, \u56DB\u9031\u8B8A\u5316: item.change_4w, \u65E5\u671F: item.date })),
      \u8B66\u793A: signal.pulse.flags.map((flag) => flag.label_zh)
    },
    \u57FA\u672C\u9762\u65B0\u9BAE\u5EA6: { \u5DF2\u904E\u671F: signal.freshness.stale, \u8AAA\u660E: signal.freshness.stale_reason_zh, \u6700\u65B0\u5B63\u7D50\u65E5: signal.freshness.fundamentals_latest_period_end },
    \u6DB5\u84CB\u7BC4\u570D: signal.coverage_universe.note_zh,
    \u6211\u7684\u6301\u5009: {
      \u8A08\u7B97\u57FA\u790E: exposure.debtValueHKD > 0 ? "\u4F54\u6BD4\u4EE5\u6DE8\u8CC7\u7522\u8A08\uFF08\u5DF2\u6263\u9664\u501F\u8CB8\u8CA0\u50B5\uFF09" : "\u4F54\u6BD4\u4EE5\u7E3D\u8CC7\u7522\u8A08",
      ...exposure.debtValueHKD > 0 && exposure.totalValueHKD > 0 ? { \u501F\u8CB8\u8CA0\u50B5\u4F54\u6DE8\u8CC7\u7522: round(exposure.debtValueHKD / exposure.totalValueHKD) } : {},
      \u4EBA\u5DE5\u667A\u80FD\u4F54\u7E3D\u8CC7\u7522: round(exposure.aiShare),
      \u6309\u74B0\u7BC0: exposure.layers.map((layer) => ({ \u74B0\u7BC0: layer.label, \u4F54\u7E3D\u8CC7\u7522: round(layer.shareOfTotal), \u4F54\u4EBA\u5DE5\u667A\u80FD\u6301\u5009: round(layer.shareOfAi), \u6578\u76EE: layer.count })),
      \u6301\u5009: exposure.holdings.slice(0, 20).map((holding) => ({
        \u4EE3\u865F: holding.symbol,
        \u985E\u5225: holding.assetType === "crypto" ? "\u52A0\u5BC6\u8CA8\u5E63" : "\u80A1\u7968\u6216\u57FA\u91D1",
        \u74B0\u7BC0: holding.layerLabel,
        \u4F54\u7E3D\u8CC7\u7522: round(holding.shareOfTotal),
        \u5C6C\u76E3\u5BDF\u7BC4\u570D: holding.monitored
      }))
    },
    \u7CFB\u7D71\u898F\u5247\u63D0\u793A: guidance.map((item) => `${item.title}\uFF1A${item.text}`)
  };
  return [
    "\u4EE5\u4E0B\u662F\u672C\u9031\u7684\u8A0A\u865F\u8207\u6211\u7684\u6301\u5009\u8CC7\u6599\uFF08\u6BD4\u4F8B\u4EE5\u5C0F\u6578\u8868\u793A\uFF09\uFF1A",
    JSON.stringify(input, null, 1),
    question.trim() ? `\u6211\u53E6\u5916\u60F3\u77E5\u9053\uFF1A${question.trim().slice(0, 500)}` : "",
    "\u8ACB\u6309\u7CFB\u7D71\u6307\u793A\u7684\u683C\u5F0F\u4F5C\u7B54\u3002"
  ].filter(Boolean).join("\n\n");
}
const ANALYSIS_STALE_SHARE_DELTA = 0.02;
function buildAnalysisBasis(exposure) {
  return {
    aiShare: exposure.aiShare,
    holdings: exposure.holdings.map((holding) => ({ key: holding.classKey || holding.id, layer: holding.layer, share: holding.shareOfTotal }))
  };
}
function parseAnalysisBasis(raw) {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : null;
    if (!isRecord(value) || typeof value.aiShare !== "number" || !Array.isArray(value.holdings)) return null;
    const holdings = value.holdings.filter((item) => isRecord(item) && typeof item.key === "string" && typeof item.layer === "string" && typeof item.share === "number");
    return { aiShare: value.aiShare, holdings };
  } catch {
    return null;
  }
}
function describeAnalysisStaleness(stored, current) {
  const reasons = [];
  if (stored.signalAsOf && stored.signalAsOf !== current.signalAsOf) {
    reasons.push(`\u8A0A\u865F\u5DF2\u7531 ${stored.signalAsOf} \u7684\u8B80\u6578\u66F4\u65B0\u70BA ${current.signalAsOf}`);
  }
  const basis = stored.basis;
  if (!basis) return reasons;
  const before = new Map(basis.holdings.map((holding) => [holding.key, holding]));
  const now = buildAnalysisBasis(current.exposure);
  const sameSet = before.size === now.holdings.length && now.holdings.every((holding) => before.get(holding.key)?.layer === holding.layer);
  if (!sameSet) reasons.push("\u4EBA\u5DE5\u667A\u80FD\u6301\u5009\u7684\u540D\u55AE\u6216\u5206\u985E\u5DF2\u6709\u6539\u8B8A");
  if (Math.abs(now.aiShare - basis.aiShare) >= ANALYSIS_STALE_SHARE_DELTA) {
    reasons.push(`\u4EBA\u5DE5\u667A\u80FD\u4F54\u6BD4\u5DF2\u7531 ${percent(basis.aiShare)} \u8B8A\u70BA ${percent(now.aiShare)}`);
  } else if (sameSet && now.holdings.some((holding) => Math.abs(holding.share - (before.get(holding.key)?.share ?? 0)) >= ANALYSIS_STALE_SHARE_DELTA)) {
    reasons.push("\u500B\u5225\u6301\u5009\u7684\u6BD4\u91CD\u5DF2\u6709\u660E\u986F\u8B8A\u5316");
  }
  return reasons;
}
export {
  AI_CYCLE_ANALYSIS_SYSTEM_PROMPT,
  AI_LAYER_OPTIONS,
  ANALYSIS_STALE_SHARE_DELTA,
  EXPOSURE_BANDS,
  MAX_WEEKLY_RUNS,
  MONITORED_SYMBOLS,
  SIGNAL_OVERDUE_DAYS,
  aiClassKey,
  buildAiCycleAnalysisPrompt,
  buildAiCycleGuidance,
  buildAnalysisBasis,
  classifyAiHolding,
  computeAiExposure,
  describeAnalysisStaleness,
  describeFormalIndexStatus,
  isLayerAllowedForKey,
  isNewerSignal,
  normalizeAiSymbol,
  normalizeCryptoSymbol,
  parseAiCycleSignal,
  parseAiCycleWeeklyRuns,
  parseAnalysisBasis,
  sanitizeOverrides,
  signalAgeDays
};
