import { decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { canonicalCode, instrumentKey, isListedClass } from "./identity.js";
import { hongKongDate, hongKongMidnight } from "./period.js";
import { isBorrowing } from "./valuation.js";
const RISK_THEMES = ["ai", "semiconductor", "crypto", "rates", "china_tech"];
const KINDS = ["direct", "business", "fund", "leveraged"];
const PRICE_THEMES = ["crypto", "rates"];
const STABLECOINS = /* @__PURE__ */ new Set(["USDT", "USDC", "DAI", "FDUSD", "TUSD", "USDE", "PYUSD", "USDD"]);
const CHINA_TECH = /* @__PURE__ */ new Set(["0700.HK", "9988.HK", "BABA", "9888.HK", "BIDU", "3690.HK", "1810.HK", "9618.HK", "JD", "9999.HK", "NTES", "PDD", "1024.HK", "0981.HK"]);
const LEVERAGED = /* @__PURE__ */ new Set([
  "SOXL",
  "SOXS",
  "TQQQ",
  "SQQQ",
  "QLD",
  "QID",
  "UPRO",
  "SPXU",
  "SPXL",
  "SPXS",
  "SSO",
  "SDS",
  "TECL",
  "TECS",
  "TSLL",
  "TSLQ",
  "NVDL",
  "NVDU",
  "NVDD",
  "NVDX",
  "BITX",
  "BITU",
  "ETHU",
  "CONL",
  "MSTU",
  "MSTX",
  "MSTZ",
  "LABU",
  "LABD",
  "FNGU",
  "FNGD",
  "YINN",
  "YANG",
  "TMF",
  "TMV",
  "UVXY"
]);
const LEVERAGED_NAME = /槓桿|杠杆|反向|[兩两二三]倍|(?:^|[^\d.])-?[23](?:\.0)?\s?[x倍](?![a-z])|\bultra(?:pro|short)?\b|\bleveraged\b|\binverse\b/i;
const riskKey = (entry) => entry.assetType === "crypto" ? `crypto|${canonicalCode(entry.ticker || entry.name || "", "crypto", entry.currency).replace(/[-/](?:USD|USDT|USDC)$/, "")}` : instrumentKey(entry);
const profileKey = (entry) => `${riskKey(entry)}${entry.assetType === "cash" ? `|${entry.name ?? ""}` : ""}`;
const isStablecoin = (entry) => entry.assetType === "crypto" && STABLECOINS.has(riskKey(entry).slice("crypto|".length));
function profileFinder(profiles) {
  const byKey = new Map(profiles.map((profile) => [profileKey(profile), profile]));
  return (entry) => byKey.get(profileKey(entry));
}
function publishedCompositions(funds, valuationMs) {
  const today = hongKongDate(valuationMs);
  const latest = /* @__PURE__ */ new Map();
  for (const fund of funds) {
    if (hongKongMidnight(fund.asOf) === null || hongKongMidnight(fund.publishedAt) === null || fund.publishedAt > today || fund.asOf > fund.publishedAt) continue;
    const key = riskKey(fund);
    const current = latest.get(key);
    if (!current || `${fund.asOf}|${fund.publishedAt}` >= `${current.asOf}|${current.publishedAt}`) latest.set(key, fund);
  }
  return latest;
}
function compositionProblem(fund) {
  const weights = fund.constituents.map((entry) => parseDecimal(entry.weight));
  if (!weights.length || weights.some((weight) => weight === null || weight <= ZERO)) return "fund_weights_invalid";
  if (sum(weights) > ONE) return "fund_weights_over_100";
  return new Set(fund.constituents.map(riskKey)).size === weights.length ? null : "fund_constituents_duplicated";
}
function themeFinder(risk) {
  const profileOf = profileFinder(risk.profiles);
  const layers = new Map(risk.aiLayers.map((entry) => [riskKey(entry), entry]));
  return (entry) => {
    const layer = layers.get(riskKey(entry));
    const manual = profileOf(entry)?.themes;
    const china = isListedClass(entry.assetType) && CHINA_TECH.has(canonicalCode(entry.ticker, entry.assetType, entry.currency));
    const defaults = {
      ai: layer !== void 0 && layer.layer !== "none",
      semiconductor: layer?.layer === "semiconductor",
      crypto: entry.assetType === "crypto" && !isStablecoin(entry),
      rates: entry.assetType === "bond",
      china_tech: china
    };
    return {
      themes: RISK_THEMES.filter((theme) => manual?.[theme] ?? defaults[theme]),
      classified: ["crypto", "bond", "cash"].includes(entry.assetType) || layer !== void 0 || china || manual !== void 0 && Object.keys(manual).length > 0
    };
  };
}
function buildExposure(rows, risk, valuationMs, assets, net) {
  const profileOf = profileFinder(risk.profiles);
  const themesOf = themeFinder(risk);
  const compositions = publishedCompositions(risk.funds, valuationMs);
  const funds = /* @__PURE__ */ new Map();
  const share = (value, base) => base > ZERO ? toText(divide(value, base)) : null;
  const shares = (value) => ({ valueHKD: toText(value), shareOfAssets: share(value, assets), shareOfNet: share(value, net) });
  const isLeveraged = (entry) => {
    const manual = profileOf(entry)?.leverage;
    if (manual) return manual === "leveraged";
    if (!isListedClass(entry.assetType)) return false;
    const code = canonicalCode(entry.ticker, entry.assetType, entry.currency);
    return LEVERAGED.has(code) || entry.assetType === "etf" && /^7[2357]\d\d\.HK$/.test(code) || LEVERAGED_NAME.test(entry.name ?? "");
  };
  const place = (into, ref, key, value, fund, kind, opaque, classification = themesOf(ref)) => {
    const leaf = into.get(key) ?? { ref, key, value: ZERO, parts: /* @__PURE__ */ new Map(), opaque, ...classification };
    if (fund === null && ![...leaf.parts.values()].some((part2) => part2.fund === null)) leaf.ref = ref;
    const part = leaf.parts.get(`${fund ?? ""}|${kind}`) ?? { fund, kind, value: ZERO };
    part.value += value;
    leaf.value += value;
    leaf.parts.set(`${fund ?? ""}|${kind}`, part);
    into.set(key, leaf);
  };
  const expand = (into, ref, key, value, mother, path) => {
    if (isLeveraged(ref)) return place(into, ref, key, value, mother, "leveraged", "leveraged");
    const composition = path.includes(key) ? void 0 : compositions.get(key);
    const problem = composition ? compositionProblem(composition) : null;
    const isFund = ref.assetType === "etf" || composition !== void 0;
    const usable = composition && !problem;
    if (isFund && mother === null) {
      const covered = usable ? sum(composition.constituents.map((entry) => parseDecimal(entry.weight))) : null;
      const current = funds.get(key) ?? { value: ZERO, unknown: ZERO, entry: {
        ticker: ref.ticker,
        name: ref.name,
        status: usable ? "expanded" : "not_expanded",
        reason: usable ? null : problem ?? "fund_composition_missing",
        source: usable ? composition.source : null,
        asOf: usable ? composition.asOf : null,
        publishedAt: usable ? composition.publishedAt : null,
        coveredWeight: covered === null ? null : toText(covered)
      } };
      current.value += value;
      if (covered !== null) current.unknown += value - multiply(value, covered);
      else current.unknown += value;
      funds.set(key, current);
    }
    if (usable) {
      let known = ZERO;
      for (const entry of composition.constituents) {
        const part = multiply(value, parseDecimal(entry.weight));
        known += part;
        expand(into, { ticker: entry.ticker, name: entry.name || entry.ticker, assetType: entry.assetType, currency: entry.currency }, riskKey(entry), part, mother ?? ref.ticker, [...path, key]);
      }
      if (value !== known) place(into, { ...ref, name: `${ref.name}\uFF08\u672A\u77E5\u6210\u5206\uFF09` }, `unknown|${key}`, value - known, mother ?? ref.ticker, "fund", "fund_unknown_part", { themes: [], classified: true });
      return void 0;
    }
    if (isFund) return place(into, ref, key, value, mother ?? ref.ticker, "fund", "fund_not_expanded");
    const business = isListedClass(ref.assetType) && themesOf(ref).themes.some((theme) => PRICE_THEMES.includes(theme));
    return place(into, ref, key, value, mother, mother !== null ? "fund" : business ? "business" : "direct", null);
  };
  const [long, short] = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Map()];
  for (const { row, currency, hkd } of rows) {
    if (row.assetType === "cash" || isBorrowing(row) || hkd === null || hkd === ZERO) continue;
    const ref = { ticker: row.ticker, name: row.name || row.ticker, assetType: row.assetType, currency };
    expand(hkd > ZERO ? long : short, ref, riskKey({ ...ref, instrumentId: row.instrumentId }), hkd, null, []);
  }
  const leaves = [...long.values()].sort((left, right) => left.value === right.value ? left.key.localeCompare(right.key) : left.value > right.value ? -1 : 1);
  const present = (leaf) => ({
    key: leaf.key,
    ticker: leaf.ref.ticker,
    name: leaf.ref.name,
    assetType: leaf.ref.assetType,
    currency: leaf.ref.currency,
    valueHKD: toText(leaf.value),
    parts: [...leaf.parts.values()].map((part) => ({ fund: part.fund, kind: part.kind, valueHKD: toText(part.value) })),
    themes: leaf.themes,
    classified: leaf.classified,
    opaque: leaf.opaque
  });
  const kindIn = (theme, leaf, kind) => kind === "fund" || kind === "leveraged" ? kind : PRICE_THEMES.includes(theme) && isListedClass(leaf.ref.assetType) ? "business" : "direct";
  const kindTotals = (entries) => Object.fromEntries(KINDS.map((kind) => [kind, toText(sum(entries.filter((entry) => entry.kind === kind).map((entry) => entry.value)))]));
  const total = (test) => sum(leaves.filter(test).map((leaf) => leaf.value));
  const themes = RISK_THEMES.map((theme) => {
    const members = leaves.filter((leaf) => leaf.themes.includes(theme));
    return {
      theme,
      ...shares(sum(members.map((leaf) => leaf.value))),
      members: members.map((leaf) => leaf.key),
      byKind: kindTotals(members.flatMap((leaf) => [...leaf.parts.values()].map((part) => ({ kind: kindIn(theme, leaf, part.kind), value: part.value }))))
    };
  });
  const overlaps = RISK_THEMES.flatMap((first, index) => RISK_THEMES.slice(index + 1).map((second) => {
    const [a, b] = [total((leaf) => leaf.themes.includes(first)), total((leaf) => leaf.themes.includes(second))];
    const both = total((leaf) => leaf.themes.includes(first) && leaf.themes.includes(second));
    return { themes: [first, second], firstHKD: toText(a), secondHKD: toText(b), intersectionHKD: toText(both), ...shares(a + b - both) };
  })).filter((entry) => entry.firstHKD !== "0" && entry.secondHKD !== "0");
  const unclassified = leaves.filter((leaf) => !leaf.classified);
  return {
    funds: [...funds.values()].map(({ entry, value, unknown }) => ({ ...entry, valueHKD: toText(value), unknownHKD: toText(unknown) })),
    underlyings: leaves.map(present),
    shorts: [...short.values()].map(present),
    themes,
    overlaps,
    unclassified: { count: unclassified.length, valueHKD: toText(sum(unclassified.map((leaf) => leaf.value))) },
    byKind: kindTotals(leaves.flatMap((leaf) => [...leaf.parts.values()]))
  };
}
const unionOf = (underlyings, themes) => sum(underlyings.filter((entry) => entry.themes.some((theme) => themes.includes(theme))).map((entry) => decimal(entry.valueHKD)));
const largestUnderlying = (entries) => entries.filter((entry) => entry.opaque !== "fund_unknown_part" && entry.opaque !== "fund_not_expanded").reduce((top, entry) => top === null || decimal(entry.valueHKD) > decimal(top.valueHKD) ? entry : top, null);
export {
  PRICE_THEMES,
  RISK_THEMES,
  buildExposure,
  compositionProblem,
  isStablecoin,
  largestUnderlying,
  profileFinder,
  publishedCompositions,
  riskKey,
  themeFinder,
  unionOf
};
