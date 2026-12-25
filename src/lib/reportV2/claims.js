import { decimal, parseDecimal } from "./decimal.js";
import { largestUnderlying } from "./exposure.js";
import { macroAttributionAllowed } from "./evidence.js";
const fail = (problem) => ({ problem });
const words = (text) => text.split(/\s+/).filter(Boolean);
const TOPICS = words(`\u8CC7\u6599 \u6578\u64DA \u5E33\u6236 \u5404\u5E33\u6236 \u6D41\u6C34 \u8CC7\u91D1\u6D41\u6C34 \u51FA\u5165\u91D1 \u6DE8\u5165\u91D1 \u5FEB\u7167 \u532F\u7387 \u5831\u50F9 \u4F30\u503C \u6301\u5009 \u7D44\u5408 \u6295\u8CC7\u7D44\u5408 \u8CC7\u7522 \u6DE8\u8CC7\u7522 \u8CA0\u50B5 \u501F\u8CB8 \u9084\u6B3E \u5230\u671F\u65E5 \u62B5\u62BC \u73FE\u91D1 \u53EF\u52D5\u7528\u73FE\u91D1 \u73FE\u91D1\u6D41 \u81EA\u7531\u73FE\u91D1\u6D41 \u9632\u5B88 \u9632\u5B88\u8CC7\u91D1 \u9632\u5B88\u6DE8\u984D \u9632\u5B88\u8CC7\u7522
  \u98A8\u96AA \u6C38\u4E45\u640D\u5931 \u96C6\u4E2D \u91CD\u758A \u96C6\u4E2D\u98A8\u96AA \u91CD\u758A\u98A8\u96AA \u96C6\u4E2D\u7A0B\u5EA6 \u66DD\u96AA \u4F54\u6BD4 \u6BD4\u91CD \u4E3B\u984C \u4EBA\u5DE5\u667A\u80FD \u534A\u5C0E\u9AD4 \u52A0\u5BC6\u8CC7\u7522 \u52A0\u5BC6\u8CA8\u5E63 \u5229\u7387 \u901A\u8139 \u6536\u76CA\u7387 \u5E63\u5225 \u5916\u5E63 \u7F8E\u5143 \u57FA\u6E96 \u653F\u7B56 \u653F\u7B56\u7D44\u5408 \u76EE\u6A19\u6BD4\u91CD \u8B66\u6212\u7DDA \u9580\u6ABB \u689D\u4EF6 \u89E3\u9664\u689D\u4EF6 \u5047\u8A2D \u6295\u8CC7\u5047\u8A2D \u76C8\u5229 \u76C8\u5229\u5047\u8A2D \u76C8\u5229\u589E\u9577 \u589E\u9577 \u6536\u5165 \u6BDB\u5229\u7387 \u8A02\u55AE
  \u5BA2\u6236 \u9700\u6C42 \u4F9B\u61C9 \u7AF6\u722D \u8CC7\u672C\u958B\u652F \u500D\u6578 \u60C5\u5883 \u58D3\u529B\u6E2C\u8A66 \u58D3\u529B\u640D\u5931 \u53CD\u8B49 \u8B49\u64DA \u65B0\u8B49\u64DA \u5B8F\u89C0 \u8CA1\u5831 \u696D\u7E3E \u50AC\u5316\u56E0\u7D20 \u7814\u7A76 \u7D00\u9304 \u4EA4\u6613\u7D00\u9304 \u7406\u7531 \u4F86\u6E90 \u9650\u5236 \u8CC7\u6599\u9650\u5236 \u72C0\u614B \u9032\u5EA6 \u7D50\u679C \u6B78\u56E0 \u6210\u5206 \u57FA\u91D1\u6210\u5206 \u57FA\u91D1 \u80A1\u7968 \u50B5\u5238 \u9577\u50B5 \u6210\u9577\u80A1 \u79D1\u6280\u80A1 \u516C\u53F8 \u4F01\u696D \u5206\u985E \u8CBB\u7528 \u5206\u6D3E \u5229\u606F \u672A\u5206\u914D\u9805
  \u4E3B\u8981 \u500B\u5225 \u5404\u9805 \u5168\u90E8 \u76F8\u95DC \u6709\u95DC \u672A\u6DB5\u84CB \u4E0A\u6708 \u672C\u6708 \u4E0B\u6708 \u4E09\u81F3\u4E94\u5E74 \u9577\u671F \u4E2D\u671F \u793A\u7BC4 \u65B0\u5275 \u9805\u76EE \u8DDF\u9032\u9805\u76EE \u5167\u90E8\u8F49\u5E33 \u6295\u8CC7\u640D\u76CA \u640D\u76CA \u56DE\u5831 \u8CEA\u62BC \u6D41\u901A\u4F9B\u61C9`);
const LINKS = words("\u7684 \u53CA \u8207 \u548C \u6216 \u3001 \u4E4B \u5C0D \u662F\u5426");
const CHANGES = words("\u4E0A\u5347 \u56DE\u5347 \u4E0B\u8DCC \u56DE\u843D \u589E\u52A0 \u6E1B\u5C11 \u6539\u5584 \u60E1\u5316 \u8F49\u5F31 \u8F49\u5F37 \u653E\u7DE9 \u52A0\u5FEB \u4E0D\u8B8A \u7DAD\u6301 \u7DAD\u6301\u4E0D\u8B8A \u6536\u7A84 \u64F4\u5927 \u5EF6\u9072 \u6D41\u5931 \u52A0\u606F \u6E1B\u606F \u806F\u5132\u5C40 \u5E02\u6CC1 \u5E02\u5834 \u5927\u5E02 \u7D93\u6FDF \u6301\u7E8C \u660E\u986F \u9AD8\u65BC \u4F4E\u65BC \u89F8\u53CA \u89F8\u767C \u9054\u5230 \u672A\u80FD \u51FA\u73FE \u672A\u9054 \u9810\u671F \u843D\u7A7A");
const DENIED = words("\u5E02\u5834 \u5927\u5E02 \u76C8\u8667 \u76C8\u5229 \u8667\u640D \u6295\u8CC7\u56DE\u5831 \u6B63\u5F0F\u56DE\u5831 \u56DE\u5831\u7387 \u8DD1\u8D0F \u8DD1\u8F38 \u8868\u73FE \u5347\u8DCC \u539F\u56E0 \u6210\u56E0 \u9810\u6E2C \u76EE\u6A19\u50F9 \u5224\u65B7 \u8A55\u8A9E \u63A8\u8AD6 \u8CA2\u737B \u62D6\u7D2F \u6E05\u7B97\u50F9 \u5065\u5EB7\u56E0\u5B50 \u81EA\u7136\u6708 \u89F8\u767C \u5DF2\u89F8\u767C \u63DB\u5009 \u52D5\u6A5F \u55AE\u4E00\u6C7A\u7B56 \u6295\u8CC7 \u7D93\u6FDF\u98A8\u96AA");
const ACTIONS = "\u8986\u6838|\u6AA2\u8A0E|\u78BA\u8A8D|\u88DC\u9304|\u88DC\u56DE|\u4FEE\u5FA9|\u66F4\u65B0|\u76E3\u5BDF|\u8DDF\u9032|\u7559\u610F|\u7814\u7A76|\u6BD4\u8F03|\u6838\u5C0D|\u767B\u8A18|\u67E5\u95B1|\u91CD\u8A66|\u8A18\u9304|\u8A2D\u5B9A|\u8A55\u4F30|\u6574\u7406|\u91D0\u6E05|\u8A3B\u660E|\u6AA2\u8996";
const TRADES = "\u52A0\u5009|\u6E1B\u5009|\u8CB7\u5165|\u8CE3\u51FA|\u589E\u6301|\u6E1B\u6301|\u63DB\u5009";
function covers(text, vocabulary) {
  if (!text) return false;
  const longest = Math.max(...[...vocabulary].map((word) => word.length));
  const reach = new Array(text.length + 1).fill(false);
  reach[0] = true;
  for (let start = 0; start < text.length; start += 1) {
    if (!reach[start]) continue;
    for (let size = 1; size <= longest && start + size <= text.length; size += 1) if (vocabulary.has(text.slice(start, start + size))) reach[start + size] = true;
  }
  return reach[text.length];
}
const plain = (text) => text.replace(/[\s的]/g, "");
const withoutBrackets = (text) => text.replace(/（[^（）]*）/g, "");
const ALIASES = {
  "performance.investmentResult": ["\u6295\u8CC7\u640D\u76CA", "\u640D\u76CA", "\u6295\u8CC7\u76C8\u8667", "\u76C8\u8667"],
  "performance.moneyWeighted": ["\u8CC7\u91D1\u52A0\u6B0A\u56DE\u5831"],
  "performance.estimatedMonth": ["\u81EA\u7136\u6708\u4F30\u7B97\u56DE\u5831"],
  "balances.closingNet": ["\u671F\u672B\u6DE8\u8CC7\u7522", "\u6DE8\u8CC7\u7522"],
  "balances.openingNet": ["\u671F\u521D\u6DE8\u8CC7\u7522"],
  "balances.assetChange": ["\u6DE8\u8CC7\u7522\u8B8A\u5316", "\u8CC7\u7522\u8B8A\u5316"],
  "balances.positiveAssets": ["\u671F\u672B\u6B63\u503C\u8CC7\u7522", "\u6B63\u503C\u8CC7\u7522"],
  "balances.liabilities": ["\u671F\u672B\u8CA0\u50B5", "\u7E3D\u8CA0\u50B5"],
  "flows.calendarFlow": ["\u5916\u90E8\u6DE8\u5165\u91D1", "\u672C\u6708\u5916\u90E8\u6DE8\u5165\u91D1", "\u6DE8\u5165\u91D1"],
  "flows.flowStatus": ["\u6D41\u6C34\u6838\u5C0D\u72C0\u614B", "\u6D41\u6C34\u72C0\u614B"],
  "flows.flowDifference": ["\u6D41\u6C34\u5DEE\u7570"],
  "attribution.attributionStatus": ["\u6B78\u56E0\u6838\u5C0D\u72C0\u614B", "\u6B78\u56E0\u72C0\u614B"],
  "attribution.attribution-unallocated": ["\u672A\u5206\u914D\u9805", "\u672A\u5206\u914D\u640D\u76CA"],
  "defence.defence-cash": ["\u53EF\u52D5\u7528\u73FE\u91D1"],
  "defence.defence-net": ["\u9632\u5B88\u6DE8\u984D"],
  "collateral.collateral-status": ["\u62B5\u62BC\u72C0\u614B"]
};
function buildFactNames(catalog) {
  const names = /* @__PURE__ */ new Map();
  const owners = /* @__PURE__ */ new Map();
  const claim = (id, name) => {
    const key = plain(name);
    if (key) {
      names.set(id, (names.get(id) ?? /* @__PURE__ */ new Set()).add(key));
      owners.set(key, (owners.get(key) ?? /* @__PURE__ */ new Set()).add(id));
    }
  };
  for (const { id, label } of catalog.byId.values()) {
    if (id.endsWith(".note")) continue;
    if (id.startsWith("riskRules.")) {
      const base = label.replace(/(?:聯合)?曝險$/, "");
      for (const subject of [label, base, `${base}\u4E3B\u984C`]) for (const suffix of ["\u8B66\u6212\u7DDA", "\u8B66\u6212\u7DDA\u72C0\u614B"]) claim(id, `${subject}${suffix}`);
      continue;
    }
    claim(id, label);
    claim(id, withoutBrackets(label));
    if (id.startsWith("riskThemes.theme-")) for (const suffix of ["\u66DD\u96AA", "\u4E3B\u984C\u66DD\u96AA"]) claim(id, `${label}${suffix}`);
    if (/佔(?:正值資產|淨資產)$/.test(label)) for (const suffix of ["\u6BD4\u4F8B", "\u6BD4\u91CD", "\u6BD4\u7387"]) claim(id, `${label}${suffix}`);
    if (id.startsWith("topHoldings.")) claim(id, label.replace(/佔淨資產$/, "\u4F54\u6BD4"));
    if (/^(?:macro|company)\.E-/.test(id)) claim(id, withoutBrackets(label).replace(/^(?:示範|美國)/, ""));
  }
  for (const [name, ids] of owners) if (ids.size > 1) for (const id of ids) names.get(id).delete(name);
  for (const [id, aliases] of Object.entries(ALIASES)) if (catalog.byId.has(id)) names.set(id, /* @__PURE__ */ new Set([...names.get(id) ?? [], ...aliases.map(plain)]));
  for (const { id } of catalog.byId.values()) if (id.endsWith(".note")) names.set(id, new Set([...names.get(id.slice(0, -5)) ?? []].map((name) => `${name}\u5099\u8A3B`)));
  return names;
}
const EQUITIES = ["\u6210\u9577\u80A1", "\u79D1\u6280\u80A1", "\u80A1\u7968"];
const BONDS = ["\u9577\u50B5", "\u50B5\u5238"];
const FOREIGN = ["\u975E\u6E2F\u5143\u8CC7\u7522", "\u5916\u5E63\u8CC7\u7522", "\u5916\u5E63\u6301\u5009"];
const AI = ["\u4EBA\u5DE5\u667A\u80FD\u6301\u5009", "\u4EBA\u5DE5\u667A\u80FD\u4E3B\u984C", "\u534A\u5C0E\u9AD4\u6301\u5009", "\u534A\u5C0E\u9AD4\u4E3B\u984C"];
const CRYPTO = ["\u52A0\u5BC6\u8CC7\u7522", "\u52A0\u5BC6\u8CC7\u7522\u6301\u5009", "\u52A0\u5BC6\u6301\u5009", "\u52A0\u5BC6\u8CA8\u5E63"];
const topic = (scope, series, targets) => ({ scope, series, targets });
const TOPIC_RULES = [
  [["\u5229\u7387", "\u5229\u7387\u74B0\u5883"], topic("rates_growth", /利率|收益率/, [...EQUITIES, ...BONDS, "\u73FE\u91D1"])],
  [["\u6536\u76CA\u7387", "\u570B\u50B5\u6536\u76CA\u7387", "\u50B5\u606F"], topic("rates_growth", /收益率/, [...EQUITIES, ...BONDS])],
  [["\u901A\u8139", "\u7269\u50F9"], topic("rates_growth", /物價|通脹/, [...EQUITIES, ...BONDS, "\u73FE\u91D1"])],
  [["\u5C31\u696D"], topic("rates_growth", /就業|失業/, [...EQUITIES, ...BONDS])],
  [["\u7D93\u6FDF\u589E\u9577"], topic("rates_growth", /生產總值|經濟增長/, [...EQUITIES, ...BONDS])],
  [["\u532F\u7387"], topic("fx_flows", /匯率/, [...FOREIGN, "\u7F8E\u5143\u8CC7\u7522", "\u7F8E\u5143\u6301\u5009"])],
  [["\u7F8E\u5143", "\u7F8E\u5143\u532F\u7387"], topic("fx_flows", /美元.*匯率/, [...FOREIGN, "\u7F8E\u5143\u8CC7\u7522", "\u7F8E\u5143\u6301\u5009"])],
  [["\u65E5\u5713", "\u65E5\u5713\u532F\u7387"], topic("fx_flows", /日圓.*匯率/, FOREIGN)],
  [["\u4EBA\u5DE5\u667A\u80FD\u8CC7\u672C\u958B\u652F", "\u8CC7\u672C\u958B\u652F"], topic("ai", /資本開支|capex|capital (?:expenditure|spending)/i, AI)],
  [["\u4EBA\u5DE5\u667A\u80FD\u9700\u6C42"], topic("ai", /(?:人工智能|AI).*(?:需求|訂單|demand|orders)/i, AI)],
  [["\u534A\u5C0E\u9AD4\u9700\u6C42"], topic("ai", /(?:半導體|晶片|chip|semiconductor).*(?:需求|訂單|demand|orders)/i, AI)],
  [["\u4EBA\u5DE5\u667A\u80FD\u7522\u696D"], topic("ai", /./, AI)],
  [["\u52A0\u5BC6\u76E3\u7BA1", "\u52A0\u5BC6\u8CC7\u7522\u76E3\u7BA1"], topic("crypto", /監管|法規|法案|牌照|託管|regulat|custody|\bSEC\b/i, CRYPTO)],
  [["\u52A0\u5BC6\u5E02\u5834"], topic("crypto", /./, CRYPTO)]
];
const TOPIC_BY_NAME = new Map(TOPIC_RULES.flatMap(([names, rule]) => names.map((name) => [name, rule])));
const topicsOf = (entry) => TOPIC_RULES.map(([, rule]) => rule).filter((rule) => rule.scope === entry.scope && rule.series.test(entry.title));
const SERIES = [
  [/^通脹$/, /(?:物價|通脹).*(?:升幅|按年|按月|年率|率)/],
  [/^物價$/, /物價指數(?!.*(?:升幅|按年|按月|率))/],
  [/^(?:收益率|債息|國債收益率)$/, /收益率/],
  [/^利率$/, /利率/],
  [/^失業率$/, /失業率/],
  [/^(?:美元|美元匯率)$/, /美元兌.*匯率/],
  [/^匯率$/, /匯率/],
  [/^經濟增長$/, /生產總值.*(?:年率|增長)/]
];
const SHARED = "\u6DE8\u8CC7\u7522\u8B8A\u5316|\u8CC7\u7522\u8B8A\u5316|\u5E02\u503C\u8B8A\u5316|\u5E33\u9762\u8B8A\u5316|\u51FA\u5165\u91D1|\u6DE8\u5165\u91D1|\u5916\u90E8\u6DE8\u5165\u91D1|\u8CB7\u5165\u91D1\u984D|\u6E05\u5009\u91D1\u984D|\u6301\u5009\u8B8A\u5316|\u672A\u5206\u914D\u9805";
const MODEL = "\u58D3\u529B\u6E2C\u8A66|\u58D3\u529B\u640D\u5931|\u60C5\u5883\u50F9\u503C|\u60C5\u5883|\u60B2\u89C0\u60C5\u5883|\u57FA\u6E96\u60C5\u5883|\u6A02\u89C0\u60C5\u5883|\u4F30\u503C";
const BASE = 57344;
const hasReserved = (text) => /[\uE000-\uF8FF]/.test(text);
const T = "[\uE000-\uEFFF]";
const LINE = "[\uF000-\uF6FF]";
const QUOTE = "[\uF700-\uF8FF]";
const TOKENS = /\{\{(fact|line):([^{}]+)\}\}/g;
function checkClaims(item, facts, catalog, names) {
  const ids = [];
  const quoted = [];
  const cited = (facts.evidence?.items ?? []).filter((entry) => item.evidenceIds.includes(entry.id));
  const text = item.text.replace(TOKENS, (_all, kind, id) => {
    ids.push(id);
    return String.fromCharCode((kind === "line" ? 61440 : BASE) + ids.length - 1);
  }).replace(/「([^「」]*)」/g, (all, inside) => {
    if (!cited.some((entry) => entry.title === inside)) return all;
    quoted.push(inside);
    return String.fromCharCode(63232 + quoted.length - 1);
  });
  const factOf = (token) => ids[token.charCodeAt(0) & 4095];
  const holdings = [...facts.holdings, ...facts.risk?.underlyings ?? []].map(({ ticker, name }) => ({ ticker, name }));
  const entities = new Map(holdings.flatMap((entry) => [entry.ticker, entry.name, `${entry.name}\uFF08${entry.ticker}\uFF09`].filter((name) => name && name.length > 1).map((name) => [plain(name), entry])));
  const nouns = /* @__PURE__ */ new Set([...TOPICS, ...LINKS, ...entities.keys()]);
  const tradable = /* @__PURE__ */ new Set([...LINKS, ...words("\u6301\u5009 \u80A1\u7968 \u57FA\u91D1 \u50B5\u5238 \u9577\u50B5 \u6210\u9577\u80A1 \u79D1\u6280\u80A1 \u52A0\u5BC6\u8CC7\u7522 \u52A0\u5BC6\u8CA8\u5E63 \u4EBA\u5DE5\u667A\u80FD \u534A\u5C0E\u9AD4 \u76F8\u95DC \u500B\u5225 \u4E3B\u8981 \u793A\u7BC4"), ...entities.keys()]);
  const hypothetical = /* @__PURE__ */ new Set([...nouns, ...CHANGES]);
  const denied = /* @__PURE__ */ new Set([...nouns, ...DENIED]);
  const listed = new Set(item.factIds.map((id) => id.replace(/\.note$/, "")));
  const rules = facts.risk?.rules ?? [];
  const verified = facts.flows.status === "verified";
  const result = facts.performance.investmentResultHKD;
  const compared = Boolean(facts.benchmarks && [...facts.benchmarks.market, facts.benchmarks.policy, facts.benchmarks.hold].some((entry) => entry.difference !== null));
  const sign = (value2) => {
    const parsed = parseDecimal(value2);
    return parsed === null ? null : parsed > 0n ? 1 : parsed < 0n ? -1 : 0;
  };
  const same = (condition, kind, problem = "contradicts_status") => condition ? kind : fail(problem);
  const states = [
    [/^(?:本月)?(?:帳戶|各帳戶|資金)*(?:流水|出入金)(?:仍|尚)?(?:未|待)(?:完全|全部)?(?:核實|核對|確認)(?:齊全|完整)?$/, () => !verified],
    [/^(?:(?:本月)?(?:帳戶|各帳戶|資金)*(?:流水|出入金)|資料)?(?:均|全部)?已(?:經)?(?:核實|核對|確認)$/, () => verified],
    [/^(?:本月)?(?:投資損益|投資盈虧|損益|盈虧|投資回報)(?:仍|尚)?(?:未能|無法|未)(?:提供|核實|判斷|計算)$/, () => result === null],
    [/^(?:本月)?(?:沒有(?:取得|可用)?(?:任何)?宏觀(?:證據|資料|數據)|宏觀(?:證據|資料|數據)(?:尚?未(?:能)?取得|缺失|不足))$/, () => !macroAttributionAllowed(facts.evidence)],
    [/^(?:部分|部份)宏觀(?:範圍|證據|資料)(?:的?證據)?(?:尚?未(?:能)?取得|缺失)$/, () => Boolean(facts.evidence?.scopes.some((entry) => entry.status === "missing"))],
    [/^(?:本月)?(?:沒有可用(?:的)?(?:比較)?基準(?:差距)?|基準(?:差距)?(?:未能|無法)(?:比較|計算))$/, () => !compared],
    [/^(?:借貸|抵押)(?:的)?(?:抵押)?(?:狀態|資料)?(?:未能評估|資料不足|不足)$/, () => facts.risk?.collateral.status === "unavailable"],
    [/^(?:組合)?沒有(?:借貸|負債)$/, () => sign(facts.balances.closing?.liabilitiesHKD ?? null) === 0],
    [/^(?:警戒線(?:尚)?未(?:設定|訂立)|(?:尚)?沒有已(?:核准|確認)(?:的)?警戒線)$/, () => !rules.some((rule) => rule.confirmed)],
    [/^(?:本月)?沒有(?:已觸發的?警戒線|警戒線(?:被)?觸發)$/, () => rules.some((rule) => rule.confirmed) && rules.filter((rule) => rule.confirmed).every((rule) => rule.status === "not_triggered")],
    [/^防守淨額(?:的?政策)?(?:尚)?未(?:設定|確認|能計算)$/, () => facts.risk?.defence.policy.status !== "applied"],
    [/^個別(?:資產)?(?:的)?貢獻(?:未能|無法)(?:核實|提供)$/, () => !facts.attribution || facts.attribution.status === "not_reconciled"]
  ];
  const nameOf = (id, subject) => names.get(id)?.has(plain(subject)) ?? false;
  const value = (subject, id, action) => {
    let rest = subject;
    if (/^已核實的?/.test(rest)) {
      if (!verified) return fail("contradicts_status");
      rest = rest.replace(/^已核實的?/, "");
    }
    if (/^(?:尚未|未)核實的?/.test(rest)) {
      if (verified) return fail("contradicts_status");
      rest = rest.replace(/^(?:尚未|未)核實的?/, "");
    }
    if (rest === "\u72C0\u614B" && action !== null) {
      const matching = trackedItems.filter((entry) => entry.kind !== "user" && taskOf(entry) === plain(action));
      return same(matching.length === 1 && id === `tracking.${matching[0].id}`, "value", "fact_purpose_mismatch");
    }
    const forms = [rest, rest.replace(/^(?:本月|目前|現時)(?:的)?/, ""), rest.replace(/^(?:本月|目前|現時)?(?:的)?(?:投資組合|組合|整體)(?:的)?/, "")];
    if (forms.some((form) => nameOf(id, form))) return "value";
    if (id.endsWith(".note") && plain(rest) === "\u5099\u8A3B" && listed.has(id.slice(0, -5))) return "value";
    const evidence = /^(?:macro|company)\.(E-[^.]+)$/.exec(id)?.[1];
    const title = cited.find((entry) => entry.id === evidence)?.title;
    if (title && plain(rest).length >= 4 && plain(title).endsWith(plain(rest)) && (facts.evidence?.items ?? []).filter((entry) => plain(entry.title).endsWith(plain(rest)) && entry.title !== title).length === 0) return "value";
    return fail("fact_purpose_mismatch");
  };
  const targetFits = (raw, list, named) => {
    const target = plain(raw);
    const base = target.replace(/(?:估值|價格|收益|回報)$/, "");
    return list.some((entry) => (named ? [named] : topicsOf(entry)).some((rule) => rule.targets.some((name) => name === target || name === base)) || [target, base].some((name) => {
      const found2 = entities.get(name);
      return found2 !== void 0 && entry.holdings.includes(found2.ticker || found2.name);
    }));
  };
  const trackedItems = facts.actions?.items ?? [];
  const taskOf = (entry) => {
    const body = plain(entry.text).replace(/^(?:必須跟進|可以考慮|暫時不建議)[：:]?/, "").replace(/[。；;]$/, "");
    return entry.kind === "suggestion" ? body : body.split("\uFF1A")[0];
  };
  const withoutVerb = (task) => task.replace(new RegExp(`^(?:${ACTIONS})`), "");
  const itemsNamed = (subject) => {
    const own = trackedItems.filter((entry) => listed.has(`tracking.${entry.id}`));
    if (/^(?:上月|上述)?(?:的)?建議$/.test(subject)) return own.every((entry) => entry.kind === "suggestion") ? own.filter((entry) => !subject.startsWith("\u4E0A\u6708") || entry.id.startsWith(`suggestion:${facts.actions?.previousMonth}:`)) : [];
    if (/^(?:上述)?跟進(?:事項|項目)$/.test(subject)) return own;
    const matching = trackedItems.filter((entry) => entry.kind !== "user" && [taskOf(entry), withoutVerb(taskOf(entry))].includes(subject));
    return matching.length === 1 && own.includes(matching[0]) ? matching : [];
  };
  const unchanged = (rule) => {
    const entry = trackedItems.find((candidate) => candidate.id === `rule:${rule.ruleId}`);
    return rule.confirmed && rule.effectiveFrom < facts.period.startDate && (!entry || entry.thresholdChange === null && entry.threshold?.version === rule.version && entry.threshold.value === String(rule.threshold));
  };
  const ruleOf = (id) => rules.find((rule) => id === `riskRules.rule-${rule.ruleId}` || id === `tracking.rule:${rule.ruleId}`);
  const exceeded = (matches) => rules.some((rule) => rule.confirmed && rule.status === "triggered" && [">", ">="].includes(rule.comparator) && listed.has(`riskRules.rule-${rule.ruleId}`) && matches(rule.metric));
  const act = (raw) => {
    const match = new RegExp(`^(?:${ACTIONS})(?:(?:\u53CA|\u4E26|\u548C|\u6216)(?:${ACTIONS}))?(.+)$`).exec(raw);
    return match && covers(plain(match[1]), nouns) ? raw : null;
  };
  const found = [];
  for (const sentence of text.split(/[。；;！!？?\n]/)) {
    let conditional = false;
    let previous = null;
    let action = null;
    for (const original of sentence.split(/[，,]/)) {
      let clause = original.replace(/\s+/g, "");
      if (!clause) continue;
      let concluded = false;
      const lead = /^(?:因此|所以|故此|但|惟|而|同時|另外|此外|其中|並(?!非)|不過|然而|則)/;
      while (lead.test(clause)) {
        concluded ||= /^(?:因此|所以|故此)/.test(clause);
        clause = clause.replace(lead, "");
      }
      const reason = /^(?:由於|因為)/.test(clause);
      if (reason) clause = clause.replace(/^(?:由於|因為)/, "");
      let id = null;
      let sources = [];
      let heading;
      const read = () => {
        let match;
        heading = /^(必須跟進|可以考慮|暫時不建議)[：:]?/.exec(clause)?.[1];
        const body = heading ? clause.replace(/^(?:必須跟進|可以考慮|暫時不建議)[：:]?/, "") : clause;
        if (heading && !body) return "context";
        if (new RegExp(`^${LINE}$`).test(body)) {
          id = factOf(body);
          return /^(?:macro|company)\.E-/.test(id) ? "evidence" : "value";
        }
        if (new RegExp(`^${QUOTE}(?:\u5DF2\u516C\u4F48)?$`).test(body)) {
          sources = cited.filter((entry) => entry.title === quoted[body.charCodeAt(0) - 63232]);
          return "evidence";
        }
        if (match = new RegExp(`^(.+?)(?:\u70BA|\u662F|\u9054|\u9304\u5F97|[\uFF1A:])(${T})$`).exec(body)) {
          id = factOf(match[2]);
          return value(match[1], id, action);
        }
        if (match = new RegExp(`^(?:\u672C\u6708)?(?:\u7D44\u5408)?\u6DE8\u8CC7\u7522(?:\u8B8A\u5316)?(\u4E0A\u5347|\u589E\u52A0|\u6E1B\u5C11|\u4E0B\u8DCC|\u4E0B\u964D)\u4E86?(${T})$`).exec(body)) {
          id = factOf(match[2]);
          if (id !== "balances.assetChange") return fail("fact_purpose_mismatch");
          return same(sign(facts.performance.assetChangeHKD) === (/上升|增加/.test(match[1]) ? 1 : -1), "value", "contradicts_fact");
        }
        if (match = new RegExp(`^(?:\u672C\u6708)?(?:\u6295\u8CC7)?(?:\u7D44\u5408)?(?:\u6574\u9AD4)?(?:\u9304\u5F97|\u51FA\u73FE)?(?:\u6295\u8CC7)?(\u76C8\u5229|\u7372\u5229|\u6536\u76CA|\u8667\u640D)(${T})?$`).exec(body)) {
          id = match[2] ? factOf(match[2]) : "performance.investmentResult";
          if (id !== "performance.investmentResult" || !listed.has(id)) return fail("fact_purpose_mismatch");
          return same(sign(result) === (match[1] === "\u8667\u640D" ? -1 : 1), "result", "contradicts_fact");
        }
        for (const [pattern, holds] of states) if (pattern.test(body)) return same(holds(), "limitation");
        if (match = /^(淨資產變化|資產變化)?(?:已)?(?:包含|包括)(?:本月)?(?:的)?(?:出入金|外部淨入金)$/.exec(body)) return same(Boolean(match[1]) || previous?.id === "balances.assetChange", "context", "fact_purpose_mismatch");
        if (/^沿用(?:已核准|已確認)的?(?:門檻|警戒線)(?:及版本)?$/.test(body)) {
          const named = previous?.id ? ruleOf(previous.id) : void 0;
          const subjects = named ? [named] : rules.filter((rule) => [...listed].some((entry) => ruleOf(entry) === rule));
          return same(subjects.length > 0 && subjects.every(unchanged), "context");
        }
        if (match = /^(.+?)的?警戒線(已觸發|未觸發|仍未觸發)$/.exec(body)) {
          const rule = rules.find((entry) => listed.has(`riskRules.rule-${entry.ruleId}`) && nameOf(`riskRules.rule-${entry.ruleId}`, `${match[1]}\u8B66\u6212\u7DDA`));
          if (rule) id = `riskRules.rule-${rule.ruleId}`;
          return same(rule?.status === (match[2] === "\u5DF2\u89F8\u767C" ? "triggered" : "not_triggered"), "value");
        }
        if (/(?:已|經已|曾|了).*(?:採納|處理|執行|落實|完成|照辦)|(?:採納|處理|執行|落實|完成)了/.test(body)) {
          const subject = /^(.+?)(?:已經|經已|已)處理(?:完畢)?$/.exec(plain(body))?.[1];
          const items = subject ? itemsNamed(subject) : [];
          return same(items.length > 0 && items.every((entry) => entry.status === "handled"), "value");
        }
        if (match = /^(?:如果|如|若|假如|假設|倘若|倘|一旦)(.+)$/.exec(body)) return covers(plain(match[1]), hypothetical) ? "condition" : fail("claim_not_verifiable");
        if ((match = /^(.+?)(?:仍然|仍|可能|或會|會)?(?:影響|牽動)(.+)$/.exec(body)) && TOPIC_BY_NAME.has(plain(match[1]))) {
          const named = TOPIC_BY_NAME.get(plain(match[1]));
          const matching = cited.filter((entry) => entry.scope === named.scope && named.series.test(entry.title));
          sources = matching;
          return same(matching.length > 0 && targetFits(match[2], matching, named), "evidence", "evidence_mismatch");
        }
        if (match = /^(?:只)?(?:屬|是|可作為|作為)(.+?)的?(?:參考|背景)$/.exec(body)) {
          const own = previous?.sources ?? [];
          sources = own;
          return same(own.length > 0 && targetFits(match[1], own), "context", "evidence_mismatch");
        }
        if (!conditional && (match = /^(.+?)(?:較前值)?(上升|回升|下跌|回落|持平)$/.exec(body))) {
          const subject = plain(match[1]);
          const pattern = SERIES.find(([name]) => name.test(subject))?.[1];
          const matching = cited.filter((entry) => entry.value !== null && entry.previous !== null && (pattern ? pattern.test(entry.title) : subject.length >= 4 && plain(entry.title).endsWith(subject)));
          const wanted = match[2] === "\u6301\u5E73" ? 0 : /上升|回升/.test(match[2]) ? 1 : -1;
          sources = matching;
          return same(matching.length > 0 && matching.every((entry) => {
            const change = decimal(entry.value) - decimal(entry.previous);
            return (change > 0n ? 1 : change < 0n ? -1 : 0) === wanted;
          }), "evidence", cited.length ? "evidence_mismatch" : pattern ? "macro_without_evidence" : "claim_not_verifiable");
        }
        if (match = /^(?:涉及|對應|受影響)的?持倉(?:為|包括)(.+)$/.exec(body)) {
          const own = previous?.sources.length ? previous.sources : cited.length === 1 ? cited : [];
          sources = own;
          const held = new Set(own.flatMap((entry) => entry.holdings));
          return same(match[1].split(/[、及]/).every((name) => {
            const entity = entities.get(plain(name));
            return entity !== void 0 && held.has(entity.ticker || entity.name);
          }), "evidence", "evidence_mismatch");
        }
        if (/^(?:組合)?(?:的)?(?:持倉)?集中程度(?:仍然|仍)?(?:偏高|較高)$/.test(body)) return same(exceeded((metric) => metric.kind === "largest_holding" || metric.kind === "theme"), "judgement", "level_without_threshold");
        if (match = /^(.+?)(?:的)?(?:佔比|比重|曝險)(?:仍然|仍)?(?:偏高|較高)$/.exec(body)) {
          const subject = plain(match[1]).replace(/主題$/, "");
          const measured = [...listed].filter((entry) => /^(?:topHoldings|riskThemes|allocation)\./.test(entry) && plain(catalog.byId.get(entry)?.label ?? "").replace(/佔(?:正值資產|淨資產)$/, "") === subject);
          if (!measured.length) return fail("fact_purpose_mismatch");
          const top = largestUnderlying(facts.risk?.underlyings ?? []);
          return same(exceeded((metric) => metric.kind === "theme" ? metric.themes.length === 1 && measured.includes(`riskThemes.theme-${metric.themes[0]}`) : metric.kind === "largest_holding" && top !== null && [top.ticker, top.name].map(plain).includes(subject)), "judgement", "level_without_threshold");
        }
        if (match = /^(.+?)(?:為|是)(?:組合)?(?:期末)?最大(?:單一)?(?:直接)?持倉$/.exec(body)) {
          const top = [...facts.holdings].filter((entry) => entry.shareOfNet !== null).sort((left, right) => {
            const gap = decimal(right.shareOfNet) - decimal(left.shareOfNet);
            return gap > 0n ? 1 : gap < 0n ? -1 : 0;
          })[0];
          return same(top !== void 0 && [top.ticker, top.name].map(plain).includes(plain(match[1])), "judgement", "contradicts_fact");
        }
        if ((match = /^(?:仍|亦)?(?:須|需|需要|仍須|應|要|值得)?(?:留意|關注|注意)(.+)$/.exec(body)) && covers(plain(match[1]), nouns)) return "attention";
        if ((match = /^(.+?)(?:仍|亦)?(?:須|需|需要|值得)(?:留意|關注|注意)$/.exec(body)) && covers(plain(match[1]), nouns)) return "attention";
        if ((match = /^(.*?)(?:只屬|屬|只是)(?:使用者的?)?(?:假設|假設情境|示例)$/.exec(body)) && (match[1] === "" ? previous !== null && /^(?:stress|research)\./.test(previous.id ?? "") : /(?:情境|壓力測試|壓力損失|情境價值)$/.test(match[1]) && covers(plain(match[1]).replace(/悲觀|樂觀|價值$/g, ""), nouns))) return "disclaimer";
        if (match = new RegExp(`^(.*?)(?:\u4E0D\u4EE3\u8868|\u4E0D\u7B49\u65BC|\u4E26\u975E|\u4E0D\u5C6C|\u4E0D\u53EF\u8996\u70BA|\u4E0D\u53EF\u7576\u4F5C)(.+)$`).exec(body)) {
          const [left, right] = [plain(match[1]), plain(match[2])];
          const money = /^(?:本月)?(?:投資|組合)*(?:盈虧|損益|回報|盈利|虧損|收益)$/.test(right);
          const forecast = /^(?:預測|預期損失|目標價|發生機率|投資建議|交易指令)$/.test(right);
          if (left === "") return same(money && /^(?:balances\.|flows\.)/.test(previous?.id ?? "") || forecast && (/^(?:stress|research)\./.test(previous?.id ?? "") || previous?.kind === "disclaimer"), "disclaimer", "claim_not_verifiable");
          return same(money && new RegExp(`^(?:${SHARED})$`).test(left) || forecast && new RegExp(`(?:${MODEL})$`).test(left) && covers(left.replace(/悲觀|樂觀|價值$/g, ""), nouns), "disclaimer", "claim_not_verifiable");
        }
        if (match = /^(.+?)(?:便|就)?會推翻(?:這項|上述|此項)?(?:判斷|假設)$/.exec(body)) return covers(plain(match[1]), hypothetical) ? "consequence" : fail("claim_not_verifiable");
        if (match = /^(.+?)(?:或會|可能會|可能|或)(?:進一步)?(?:受壓|受惠|受影響|轉弱|改善|上升|下跌|增加|減少)$/.exec(body)) return same(conditional && covers(plain(match[1]), nouns), "consequence", "claim_not_verifiable");
        const quiet = body.replace(/^(?:在)?(?:未有|沒有)(?:足夠的?|新的?)?(?:證據|資料)(?:之)?前/, "");
        if (!quiet || /^(?:繼續)?維持觀察$/.test(quiet)) return "action";
        if (heading === "\u66AB\u6642\u4E0D\u5EFA\u8B70") {
          if ((match = new RegExp(`^(?:${TRADES})(.*)$`).exec(quiet)) && (!match[1] || covers(plain(match[1]), tradable))) return "action";
          return fail("claim_not_verifiable");
        }
        if ((match = new RegExp(`^(?:\u66AB\u6642|\u73FE\u968E\u6BB5|\u66AB)?(?:\u4E0D\u5EFA\u8B70|\u4E0D\u5B9C|\u7121\u9808|\u6BCB\u9808)(?:${TRADES})(.*)$`).exec(quiet)) && (!match[1] || covers(plain(match[1]), tradable))) return "action";
        if ((match = /^(?:暫時|暫|本月)?(?:不可|不能|不作|不應|不宜|未能|無法|不)(?:作出|作|稱為|稱|判斷|推算|推斷|估計|比較|解讀為|解讀)?(.*)$/.exec(body)) && /不作|稱|判斷|推算|推斷|估計|比較|解讀/.test(body) && match[1] && covers(plain(match[1]), denied)) return "disclaimer";
        const task = act(quiet.replace(/^(?:下月)?(?:仍)?(?:須|需|應|再)?(?:先)?/, "")) ?? act(quiet);
        if (task !== null) {
          action = task;
          return "action";
        }
        return fail(cited.length ? "evidence_mismatch" : "claim_not_verifiable");
      };
      let verdict = read();
      if (heading && typeof verdict === "string" && !["action", "value", "attention", "limitation", "context"].includes(verdict)) verdict = fail("claim_not_verifiable");
      const allowed = reason ? ["limitation"] : ["limitation", "disclaimer", "action", "attention"];
      if ((reason || concluded) && typeof verdict === "string" && !allowed.includes(verdict)) verdict = fail("claim_not_verifiable");
      if (typeof verdict === "string") {
        if (verdict === "condition") conditional = true;
        if (id !== null || verdict !== "context") previous = { kind: verdict, id, sources: sources.length ? sources : cited.filter((entry) => id !== null && [`macro.${entry.id}`, `company.${entry.id}`].includes(id.replace(/\.note$/, ""))) };
      } else {
        const readable = original.replace(new RegExp(`${T}|${LINE}`, "g"), (token) => `{{${factOf(token)}}}`).replace(new RegExp(QUOTE, "g"), (token) => `\u300C${quoted[token.charCodeAt(0) - 63232]}\u300D`);
        found.push({ code: verdict.problem, clause: readable.trim() });
      }
    }
  }
  return found;
}
const CLAIM_GUIDE = [
  { use: "\u5F15\u7528\u6578\u5B57\uFF1A\u6700\u7A69\u59A5\u662F\u53EA\u5BEB {{line:\u4E8B\u5BE6\u7DE8\u865F}}\uFF0C\u7531\u7CFB\u7D71\u7522\u751F\u300C\u540D\u7A31\u70BA\u6578\u503C\u300D\u7684\u5B8C\u6574\u53E5\u5B50\u3002\u5982\u5BEB\u6210\u300C\u540D\u7A31\u70BA{{fact:\u4E8B\u5BE6\u7DE8\u865F}}\u300D\uFF0C\u540D\u7A31\u5FC5\u9808\u8207\u8A72\u7DE8\u865F\u7684\u6A19\u7C64\u76F8\u540C\uFF0C\u4E0D\u53EF\u628A\u4E00\u9805\u6578\u5B57\u7A31\u4F5C\u53E6\u4E00\u9805", examples: ["{{line:performance.investmentResult}}\u3002", "\u671F\u672B\u6DE8\u8CC7\u7522\u70BA{{fact:balances.closingNet}}\u3002", "\u6DE8\u8CC7\u7522\u8B8A\u5316\u70BA{{fact:balances.assetChange}}\uFF0C\u5305\u542B\u51FA\u5165\u91D1\u3002"] },
  { use: "\u8AAA\u660E\u7528\u9014\u53CA\u5047\u8A2D", examples: ["\u6DE8\u8CC7\u7522\u8B8A\u5316\u4E0D\u4EE3\u8868\u6295\u8CC7\u76C8\u8667\u3002", "\u58D3\u529B\u6E2C\u8A66\u53EA\u5C6C\u5047\u8A2D\u60C5\u5883\uFF0C\u4E26\u975E\u9810\u6E2C\u3002"] },
  { use: "\u63D0\u793A\u95DC\u6CE8\uFF1A\u53EA\u5217\u540D\u8A5E\uFF0C\u4E0D\u5BEB\u5DF2\u767C\u751F\u7684\u4E8B\u4EF6", examples: ["\u7559\u610F\u96C6\u4E2D\u7A0B\u5EA6\u53CA\u4F54\u6BD4\u3002", "\u7559\u610F\u96C6\u4E2D\u98A8\u96AA\u53CA\u73FE\u91D1\u6D41\u3002", "\u91CD\u758A\u98A8\u96AA\u4ECD\u9808\u7559\u610F\u3002"] },
  { use: "\u5047\u8A2D\uFF1A\u4EE5\u300C\u5982\u300D\u300C\u82E5\u300D\u300C\u5047\u8A2D\u300D\u958B\u9996\uFF0C\u5F8C\u679C\u7528\u300C\u6216\u6703\u300D\uFF0C\u6216\u5BEB\u660E\u751A\u9EBC\u6703\u63A8\u7FFB\u5224\u65B7", examples: ["\u5982\u5229\u7387\u4E0A\u5347\uFF0C\u9577\u50B5\u6216\u6703\u53D7\u58D3\u3002", "\u5047\u8A2D\u76C8\u5229\u4E0D\u8B8A\uFF0C\u5229\u7387\u56DE\u5347\u6703\u63A8\u7FFB\u9019\u9805\u5224\u65B7\u3002", "\u4E3B\u8981\u5BA2\u6236\u6E1B\u5C11\u8A02\u55AE\u6703\u63A8\u7FFB\u5224\u65B7\u3002"] },
  { use: "\u8DDF\u9032\u4E8B\u9805\uFF1A\u53EA\u53EF\u8986\u6838\u3001\u6AA2\u8A0E\u3001\u78BA\u8A8D\u3001\u88DC\u9304\u3001\u4FEE\u5FA9\u3001\u76E3\u5BDF\u3001\u7814\u7A76\u3001\u6BD4\u8F03\u3001\u6838\u5C0D\u3001\u66F4\u65B0\u6216\u8A55\u4F30\uFF1B\u4E0D\u53EF\u8981\u6C42\u8CB7\u8CE3", examples: ["\u5FC5\u9808\u8DDF\u9032\uFF1A\u8986\u6838\u8CC7\u6599\u9650\u5236\u3002", "\u53EF\u4EE5\u8003\u616E\uFF1A\u7814\u7A76\u6295\u8CC7\u5047\u8A2D\u53CA\u53CD\u8B49\u3002", "\u66AB\u6642\u4E0D\u5EFA\u8B70\uFF1A\u672A\u6709\u65B0\u8B49\u64DA\u524D\u7DAD\u6301\u89C0\u5BDF\u3002", "\u672A\u6709\u65B0\u8B49\u64DA\u524D\uFF0C\u4E0D\u5EFA\u8B70\u52A0\u5009\u3002"] }
];
export {
  CLAIM_GUIDE,
  buildFactNames,
  checkClaims,
  hasReserved
};
