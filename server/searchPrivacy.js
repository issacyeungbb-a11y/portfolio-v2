import { listedSymbol, toQuoteSymbol, verifiedPublicCode } from "./publicListing.js";
const MAX_SEARCH_SYMBOLS = 8;
const searchLimit = (verifiedCount) => Math.min(MAX_SEARCH_SYMBOLS, Math.floor(verifiedCount / 2));
const approved = /* @__PURE__ */ new WeakSet();
function verifiedSecurities(assets, listings) {
  const evidence = /* @__PURE__ */ new Map();
  for (const listing of listings) {
    const code = verifiedPublicCode(listing);
    if (code) evidence.set(code, code);
  }
  const unique = /* @__PURE__ */ new Map();
  for (const asset of assets) {
    if (asset.assetType !== "stock" && asset.assetType !== "etf") continue;
    const symbol = listedSymbol(asset);
    const code = verifiedPublicCode(asset) ?? evidence.get(toQuoteSymbol({ ticker: symbol, assetType: asset.assetType, currency: asset.currency }));
    if (!code) continue;
    const entry = unique.get(code) ?? { symbol: code, assetType: asset.assetType, aliases: /* @__PURE__ */ new Set([code]) };
    if (asset.assetType === "etf") entry.assetType = "etf";
    entry.aliases.add(symbol.toUpperCase());
    unique.set(code, entry);
  }
  return [...unique.values()].sort((left, right) => left.symbol < right.symbol ? -1 : 1);
}
const publicOnly = ({ symbol, assetType }) => ({ symbol, assetType });
function selectSearchSecurities(assets, listings = []) {
  if (assets.length > 0 && assets.every((asset) => approved.has(asset))) {
    return assets.map((asset) => ({ symbol: listedSymbol(asset), assetType: asset.assetType })).filter((asset) => asset.symbol);
  }
  const verified = verifiedSecurities(assets, listings);
  return verified.slice(0, searchLimit(verified.length)).map(publicOnly);
}
function approveSearchTargets(targets) {
  targets.forEach((target) => approved.add(target));
  return targets;
}
const describeSecurities = (securities) => securities.map((entry) => entry.symbol).join("\u3001");
const TOPICS = [
  [/業績|財報|盈利|盈測|營收|收入增長|毛利|指引|earnings|revenue|\bEPS\b|guidance|10-[KQ]/i, "\u6700\u65B0\u5B63\u5EA6\u6216\u5E74\u5EA6\u696D\u7E3E\u3001\u6536\u5165\u3001\u76C8\u5229\u53CA\u7BA1\u7406\u5C64\u6307\u5F15"],
  [/估值|市盈率|市帳率|目標價|valuation|\bP\/?E\b/i, "\u4F30\u503C\u6C34\u5E73\u53CA\u5E02\u5834\u9810\u671F"],
  [/派息|股息|分紅|dividend/i, "\u80A1\u606F\u53CA\u6D3E\u606F\u653F\u7B56"],
  [/回購|buy\s?back/i, "\u80A1\u4EFD\u56DE\u8CFC"],
  [/減息|加息|利率|議息|聯儲局|美聯儲|央行|\bFed\b|FOMC|interest rate/i, "\u5229\u7387\u53CA\u4E2D\u592E\u9280\u884C\u653F\u7B56"],
  [/通脹|通縮|物價|\bCPI\b|\bPCE\b|inflation/i, "\u901A\u8139\u6578\u64DA"],
  [/就業|非農|失業|payroll|unemployment/i, "\u5C31\u696D\u6578\u64DA"],
  [/債息|國債|孳息|債券|債市|treasury|bond|yield/i, "\u50B5\u606F\u53CA\u50B5\u5238\u5E02\u5834"],
  [/美元|日圓|日元|人民幣匯|匯率|外匯|\bDXY\b/i, "\u7F8E\u5143\u53CA\u4E3B\u8981\u8CA8\u5E63\u532F\u7387"],
  [/加密|比特幣|以太|穩定幣|crypto|bitcoin|\bBTC\b|\bETH\b/i, "\u52A0\u5BC6\u8CA8\u5E63\u5E02\u5834"],
  [/黃金|金價|\bgold\b/i, "\u9EC3\u91D1\u50F9\u683C"],
  [/油價|原油|石油|\boil\b/i, "\u539F\u6CB9\u53CA\u80FD\u6E90\u50F9\u683C"],
  [/關稅|貿易戰|出口管制|制裁|tariff/i, "\u8CBF\u6613\u3001\u95DC\u7A05\u53CA\u51FA\u53E3\u7BA1\u5236\u653F\u7B56"],
  [/監管|反壟斷|regulat|antitrust/i, "\u76E3\u7BA1\u653F\u7B56"],
  [/大選|選舉|election/i, "\u9078\u8209\u53CA\u653F\u7B56\u8B8A\u5316"],
  [/地緣|戰爭|衝突升級|geopolit/i, "\u5730\u7DE3\u653F\u6CBB\u98A8\u96AA"],
  [/衰退|經濟增長|經濟數據|\bGDP\b|recession/i, "\u7D93\u6FDF\u589E\u9577\u53CA\u8870\u9000\u98A8\u96AA"],
  [/波動|避險|風險偏好|回調|股災|\bVIX\b|risk-o(?:n|ff)/i, "\u5E02\u5834\u6CE2\u52D5\u53CA\u98A8\u96AA\u60C5\u7DD2"],
  [/半導體|晶片|芯片|semiconductor/i, "\u534A\u5C0E\u9AD4\u884C\u696D"],
  [/人工智能|人工智慧|生成式|\bAI\b/i, "\u4EBA\u5DE5\u667A\u80FD\u884C\u696D"],
  [/雲端|雲計算|cloud/i, "\u96F2\u7AEF\u904B\u7B97\u884C\u696D"],
  [/電動車|新能源車|\bEVs?\b/i, "\u96FB\u52D5\u8ECA\u884C\u696D"],
  [/銀行股|銀行業|金融股|內銀/i, "\u9280\u884C\u53CA\u91D1\u878D\u884C\u696D"],
  [/醫藥股|生物科技|醫療股|biotech|healthcare/i, "\u91AB\u7642\u53CA\u751F\u7269\u79D1\u6280\u884C\u696D"],
  [/地產股|房託|房地產信託|\bREITs?\b/i, "\u623F\u5730\u7522\u53CA\u623F\u8A17\u884C\u696D"],
  [/美股|納指|標普|道指|S&P|Nasdaq/i, "\u7F8E\u570B\u80A1\u5E02"],
  [/港股|恒指|恆指|恒生|恆生/i, "\u9999\u6E2F\u80A1\u5E02"],
  [/日股|日經|東證|Nikkei/i, "\u65E5\u672C\u80A1\u5E02"],
  [/A股|滬深|內地股市/i, "\u4E2D\u570B\u5167\u5730\u80A1\u5E02"],
  [/新聞|消息|近況|最新動態|\bnews\b/i, "\u8FD1\u671F\u91CD\u5927\u516C\u958B\u6D88\u606F"]
];
const GENERAL_TOPIC = "\u6574\u9AD4\u5E02\u5834\u80CC\u666F";
function publicSearchTopics(question) {
  const text = (question ?? "").normalize("NFKC");
  const topics = TOPICS.filter(([pattern]) => pattern.test(text)).map(([, topic]) => topic);
  return topics.length ? topics : [GENERAL_TOPIC];
}
const QUARTERS = { \u4E00: "1", \u4E8C: "2", \u4E09: "3", \u56DB: "4" };
function publicQuarter(text) {
  const match = /(?<!\d)(20\d{2})\s*年?\s*(?:Q([1-4])|第\s*([一二三四1-4])\s*季)/i.exec((text ?? "").normalize("NFKC"));
  return match ? `${match[1]}\u5E74Q${match[2] ?? QUARTERS[match[3]] ?? match[3]}` : "";
}
const publicReportPeriod = (context) => publicQuarter(/^季度報告：(.*)$/m.exec(context ?? "")?.[1]);
const mentionedSymbols = (question, symbols) => [...new Set(symbols.filter((symbol) => {
  const ticker = symbol.trim();
  return ticker !== "" && new RegExp(`(^|[^A-Z0-9.])${ticker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Z0-9.]|$)`, "i").test(question);
}))];
function buildPublicSearchQuery(params) {
  const verified = verifiedSecurities(params.assets, params.listings ?? []);
  const mentioned = new Set((params.mentioned ?? []).map((ticker) => ticker.trim().toUpperCase()).filter(Boolean));
  const topics = publicSearchTopics(params.question);
  const relevant = mentioned.size ? verified.filter((entry) => [...entry.aliases].some((alias) => mentioned.has(alias))) : topics.includes(GENERAL_TOPIC) ? [] : verified;
  return {
    topics,
    securities: relevant.slice(0, searchLimit(verified.length)).map(publicOnly),
    period: publicQuarter(params.question) || publicReportPeriod(params.context)
  };
}
export {
  GENERAL_TOPIC,
  approveSearchTargets,
  buildPublicSearchQuery,
  describeSecurities,
  mentionedSymbols,
  publicQuarter,
  publicReportPeriod,
  publicSearchTopics,
  searchLimit,
  selectSearchSecurities
};
