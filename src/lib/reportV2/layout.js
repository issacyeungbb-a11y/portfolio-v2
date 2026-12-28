import { absolute, decimal, divide, parseDecimal, toNumber, toText, ZERO } from "./decimal.js";
import { largestUnderlying } from "./exposure.js";
import { buildHome, HOME_FOLLOW_UPS, NO_THRESHOLD_NOTE } from "./home.js";
import { bodyFollowsCurrency, NARRATIVE_FIELDS } from "./narrative.js";
import { buildAssetSections, buildLimitations, buildReportSections, buildTrackingSections, formatHongKongTime, formatRatio, toolsFor } from "./present.js";
import { themeLabels } from "./presentPhase3.js";
import { scopeLabels } from "./presentPhase4.js";
const FIXED_HKD_NOTE = "\u6B63\u6587\u91D1\u984D\u70BA\u751F\u6210\u7576\u6642\u7684\u6E2F\u5143\u6578\u503C\uFF0C\u6C92\u6709\u63DB\u7B97\uFF1B\u4EE5\u4E0A\u8868\u683C\u6309\u6240\u9078\u5E63\u5225\u63DB\u7B97\u3002";
const DEDUPED_NOTE = "\u5DF2\u6838\u5C0D\u7684\u6578\u5B57\u898B\u672C\u5340\u5404\u8868\uFF0C\u6B63\u6587\u4E0D\u518D\u91CD\u8907\u3002";
const BLOCKS = [
  { number: "01", title: "\u6C7A\u7B56\u6458\u8981", field: "summary", sections: [] },
  { number: "02", title: "\u8CC7\u7522\u53CA\u56DE\u5831", field: "changes", sections: ["period", "balances", "flows", "performance", "scenario"] },
  { number: "03", title: "\u57FA\u6E96\u6BD4\u8F03", sections: ["benchmarks"] },
  { number: "04", title: "\u5B8F\u89C0\u8207\u8CC7\u91D1", sections: ["macro", "supplements"] },
  { number: "05", title: "\u56DE\u5831\u4F86\u6E90", sections: ["attribution", "contributors", "attributionAssets"] },
  { number: "06", title: "\u771F\u5BE6\u98A8\u96AA", field: "health", sections: ["riskRules", "riskThemes", "riskUnderlyings", "riskDirect", "defence", "collateral", "riskSensitivity", "riskFunds", "riskLoans", "riskAave", "riskPolicies"] },
  { number: "07", title: "\u58D3\u529B\u6E2C\u8A66", sections: ["stress", "stressItems"] },
  { number: "08", title: "\u64CD\u4F5C\u6AA2\u8A0E", sections: ["decisionQuality", "decisionItem", "operations", "tradeReviews", "switchReviews", "reviewCoverage"] },
  { number: "09", title: "\u6295\u8CC7\u6A5F\u6703", field: "observations", sections: ["research", "company", "researchNotes", "researchExcluded"] },
  { number: "10", title: "\u4E0A\u6708\u8FFD\u8E64", sections: ["tracking", "trackingNotes"] },
  { number: "11", title: "\u4E0B\u6708\u884C\u52D5", field: "actions", sections: [] },
  { number: "12", title: "\u6301\u5009\u53CA\u54C1\u8CEA\u9644\u9304", sections: ["changes"] }
];
const APPENDIX = "12";
const lineText = (line) => `${line.label}\uFF1A${line.value}${line.note ? `\uFF08${line.note}\uFF09` : ""}`;
const copyLine = (line) => `${lineText(line)}${line.href ? ` ${line.href}` : ""}`;
const blockOf = (key) => BLOCKS.find((block) => block.sections.includes(key.startsWith("decisionItem-") ? "decisionItem" : key.startsWith("stressItems-") ? "stressItems" : key))?.number ?? APPENDIX;
function splitBody(body) {
  const parts = Object.fromEntries(NARRATIVE_FIELDS.map(({ field }) => [field, []]));
  const notices = [];
  let current = "summary";
  for (const line of body.split("\n")) {
    if (line.startsWith("\uFF08\u7CFB\u7D71\u63D0\u793A\uFF1A")) {
      notices.push(line);
      continue;
    }
    current = NARRATIVE_FIELDS.find(({ title }) => line.trimStart().startsWith(`\u3010${title}\u3011`))?.field ?? current;
    parts[current].push(line);
  }
  return { parts: Object.fromEntries(Object.entries(parts).map(([field, lines]) => [field, lines.join("\n").trim()])), notices };
}
function withoutRepeats(text, known) {
  const lines = text.split("\n");
  const kept = lines.filter((line) => !known.has(line.replace(/^[-•]\s*/, "").trim()) || !/^[-•]/.test(line));
  const empty = kept.every((line) => !line.trim() || /^【[^】]+】$/.test(line.trim()));
  return { text: empty && kept.length < lines.length ? "" : kept.join("\n").trim(), removed: lines.length - kept.length };
}
const urgency = { triggered: 0, insufficient: 1, pending: 2, handled: 4, expired: 5 };
const orderActions = (items) => [...items].sort((left, right) => rank(left) - rank(right));
const rank = (entry) => entry.kind === "rule" && entry.status === "pending" ? 3 : urgency[entry.status];
function sortTracking(section, facts) {
  const order = new Map(orderActions(facts.actions?.items ?? []).map((entry, index) => [entry.id, index]));
  return { ...section, lines: [...section.lines].sort((left, right) => (order.get(left.key) ?? -1) - (order.get(right.key) ?? -1)) };
}
const isPositive = (value) => (parseDecimal(value) ?? ZERO) > ZERO;
function buildKeyLines(facts, currency, home, limitations) {
  const { money } = toolsFor(facts, currency);
  const { attribution, benchmarks, decisions, evidence, research, actions, stress, changes } = facts;
  const risk = facts.risk?.status === "available" ? facts.risk : null;
  const riskText = (key) => {
    const entry = home.risks.find((item) => item.key === key);
    return entry ? `${entry.label}\uFF1A${entry.value}\u3014${entry.tag.text}\u3015` : "";
  };
  const compared = [...benchmarks?.market ?? [], ...benchmarks ? [benchmarks.policy, benchmarks.hold] : []];
  const usable = compared.filter((entry) => entry.difference !== null).length;
  const macro = (evidence?.items ?? []).filter((entry) => entry.scope !== "company");
  const missing = (evidence?.scopes ?? []).filter((entry) => entry.status === "missing").map((entry) => scopeLabels[entry.scope]);
  const trends = macro.filter((entry) => entry.value !== null && entry.previous !== null).map((entry) => {
    const [now, before] = [parseDecimal(entry.value), parseDecimal(entry.previous)];
    const unit = entry.unit === "%" ? "%" : entry.unit ? ` ${entry.unit}` : "";
    return { key: entry.id, label: entry.title, current: `${entry.value}${unit}`, previous: `${entry.previous}${unit}`, direction: now === null || before === null ? "\u672A\u80FD\u6BD4\u8F03" : now > before ? "\u25B2 \u9AD8\u65BC\u524D\u503C" : now < before ? "\u25BC \u4F4E\u65BC\u524D\u503C" : "\uFF1D \u8207\u524D\u503C\u76F8\u540C" };
  });
  const reconciled = attribution && attribution.status !== "not_reconciled" ? attribution : null;
  const results = (keys) => keys.flatMap((key) => {
    const asset = reconciled?.assets.find((entry) => entry.key === key);
    return asset?.resultHKD ? [{ key, label: asset.name, value: money(asset.resultHKD, true), amount: toNumber(decimal(asset.resultHKD)) }] : [];
  });
  const [gains, drags] = [results(reconciled?.topContributors ?? []), results(reconciled?.topDetractors ?? [])];
  const net = parseDecimal(facts.balances.closing?.netAssetsHKD) ?? ZERO;
  const share = (value) => divide(decimal(value), net);
  const top = risk ? largestUnderlying(risk.underlyings) : null;
  const exposures = risk && net > ZERO ? [
    ...top ? [{ key: "holding", label: `${top.name}\uFF08\u55AE\u4E00\u8CC7\u7522\uFF09`, value: formatRatio(toText(share(top.valueHKD)), {}), amount: toNumber(share(top.valueHKD)) }] : [],
    ...risk.themes.filter((entry) => isPositive(entry.valueHKD)).map((entry) => ({ key: entry.theme, label: `${themeLabels[entry.theme]}\uFF08\u4E3B\u984C\uFF09`, value: formatRatio(toText(share(entry.valueHKD)), {}), amount: toNumber(share(entry.valueHKD)) })).sort((left, right) => right.amount - left.amount)
  ] : [];
  const worst = (stress?.scenarios ?? []).filter((entry) => entry.status === "available" && isPositive(entry.lossHKD)).sort((left, right) => toNumber(decimal(right.lossHKD)) - toNumber(decimal(left.lossHKD)))[0];
  const best = (stress?.scenarios ?? []).filter((entry) => entry.status === "available" && !isPositive(entry.lossHKD)).length;
  const outcomes = (decisions?.trades ?? []).flatMap((trade) => {
    const last = trade.results.filter((entry) => entry.status === "available" && entry.effectHKD !== null).at(-1);
    return last ? [{ trade, last }] : [];
  });
  const largest = outcomes.sort((left, right) => toNumber(absolute(decimal(right.last.effectHKD))) - toNumber(absolute(decimal(left.last.effectHKD))))[0];
  const listed = research ? [...research.opportunities, ...research.weakening] : [];
  const base = (entry) => entry.scenarios.find((scenario) => scenario.name === "base")?.impactHKD ?? null;
  const size = (value) => value === null ? -1 : toNumber(absolute(decimal(value)));
  const leading = [...listed].sort((left, right) => size(base(right)) - size(base(left)))[0];
  const items = actions?.items ?? [];
  const count = (matches) => items.filter(matches).length;
  const triggered = count((entry) => entry.status === "triggered");
  const open = count((entry) => entry.status === "insufficient" || entry.status === "pending" && entry.kind !== "rule");
  const assets = facts.holdings.filter((entry) => !(entry.valueHKD ?? "").startsWith("-")).length;
  return {
    "03": { keyLine: !benchmarks ? "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u6BD4\u8F03\u57FA\u6E96\u3002" : usable ? `${compared.length} \u9805\u57FA\u6E96\u4E4B\u4E2D\uFF0C${usable} \u9805\u53EF\u8A08\u7B97\u5DEE\u8DDD\uFF1B\u5176\u9918\u53EA\u5206\u5225\u5217\u793A\u56DE\u5831\u6216\u539F\u56E0\u3002` : "\u6C92\u6709\u53EF\u8A08\u7B97\u5DEE\u8DDD\u7684\u57FA\u6E96\uFF0C\u53EA\u5206\u5225\u5217\u793A\u5169\u908A\u56DE\u5831\u6216\u539F\u56E0\u3002" },
    "04": { keyLine: !evidence ? "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u5B8F\u89C0\u8B49\u64DA\uFF0C\u4E0D\u4F5C\u5E02\u5834\u6B78\u56E0\u3002" : `\u53D6\u5F97 ${macro.length} \u9805\u622A\u6B62\u524D\u5DF2\u516C\u4F48\u7684\u8B49\u64DA\u3002${missing.length ? `\u6B20\u7F3A${missing.join("\u3001")}\uFF0C\u4E0D\u4F5C\u76F8\u95DC\u5E02\u5834\u6B78\u56E0\u3002` : "\u56DB\u500B\u7BC4\u570D\u5747\u6709\u8CC7\u6599\u3002"}`, trends },
    "05": reconciled ? {
      keyLine: `${gains[0] ? `\u6700\u5927\u8CA2\u737B\uFF1A${gains[0].label} ${gains[0].value}` : "\u6C92\u6709\u6B63\u8CA2\u737B\u8CC7\u7522"}\uFF1B${drags[0] ? `\u6700\u5927\u62D6\u7D2F\uFF1A${drags[0].label} ${drags[0].value}` : "\u6C92\u6709\u8CA0\u8CA2\u737B\u8CC7\u7522"}\uFF1B\u672A\u5206\u914D ${money(reconciled.unallocatedHKD, true)}\u3002`,
      chart: gains.length + drags.length ? { kind: "signed", title: "\u4E3B\u8981\u8CA2\u737B\u53CA\u62D6\u7D2F", rows: [...gains, ...drags.filter((entry) => !gains.some((gain) => gain.key === entry.key)).reverse()] } : void 0
    } : { keyLine: attribution ? "\u6295\u8CC7\u640D\u76CA\u672A\u80FD\u6838\u5BE6\uFF0C\u4E0D\u5217\u51FA\u500B\u5225\u8CC7\u7522\u7684\u8CA2\u737B\u3002" : "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u640D\u76CA\u6B78\u56E0\u3002" },
    "06": risk ? { keyLine: `${[riskText("holding"), riskText("theme"), riskText("rules")].filter(Boolean).join("\uFF1B")}\u3002${NO_THRESHOLD_NOTE}`, chart: exposures.length ? { kind: "share", title: "\u4F54\u6DE8\u8CC7\u7522\u6BD4\u4F8B\uFF08\u5404\u4E3B\u984C\u53EF\u91CD\u758A\uFF0C\u4E0D\u53EF\u76F8\u52A0\uFF09", rows: exposures } : void 0 } : { keyLine: facts.risk ? "\u671F\u672B\u4F30\u503C\u672A\u80FD\u4F7F\u7528\uFF0C\u4E0D\u4F5C\u98A8\u96AA\u8A55\u4F30\u3002" : "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u98A8\u96AA\u8CC7\u6599\u3002" },
    "07": !risk || !stress ? { keyLine: "\u6C92\u6709\u53EF\u7528\u7684\u58D3\u529B\u6E2C\u8A66\u3002" } : worst ? {
      keyLine: `\u6700\u5927\u5F71\u97FF\uFF1A${worst.name}\uFF0C\u640D\u5931 ${money(worst.lossHKD)}${worst.lossShareOfNet === null ? "" : `\uFF0C\u4F54\u6DE8\u8CC7\u7522 ${formatRatio(worst.lossShareOfNet, {})}`}\u3002`,
      counter: `\u8DCC\u5E45\u5C6C\u5047\u8A2D\uFF0C\u4E26\u975E\u9810\u6E2C\uFF1B\u6C92\u6709\u6307\u5B9A\u8DCC\u5E45\u7684\u6301\u5009\u4E00\u5F8B\u7576\u4F5C\u4E0D\u8B8A\u3002${worst.uncovered.length ? `\u6709 ${worst.uncovered.length} \u9805\u76F8\u95DC\u6301\u5009\u672A\u6DB5\u84CB\uFF0C\u5BE6\u969B\u5F71\u97FF\u53EF\u80FD\u66F4\u5927\u3002` : ""}${best ? `\u6709 ${best} \u500B\u60C5\u5883\u6C92\u6709\u640D\u5931\u3002` : ""}`
    } : { keyLine: "\u6240\u5217\u60C5\u5883\u6C92\u6709\u640D\u5931\u3002", counter: "\u53EA\u53CD\u6620\u5DF2\u8A2D\u5B9A\u7684\u5047\u8A2D\u8DCC\u5E45\uFF0C\u4E26\u975E\u9810\u6E2C\u3002" },
    "08": !decisions ? { keyLine: "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u64CD\u4F5C\u6AA2\u8A0E\u3002" } : largest ? {
      keyLine: `\u5F71\u97FF\u6700\u5927\uFF1A${largest.trade.date} ${largest.trade.side === "buy" ? "\u8CB7\u5165" : "\u8CE3\u51FA"} ${largest.trade.name}\uFF0C${largest.last.days} \u65E5\u5F8C${largest.trade.side === "buy" ? "\u640D\u76CA" : "\u76F8\u5C0D\u7E7C\u7E8C\u6301\u6709"} ${money(largest.last.effectHKD, true)}\u3002`,
      counter: largest.trade.counterEvidence.join("") || "\u6C92\u6709\u5217\u51FA\u53CD\u8B49\uFF1B\u55AE\u4E00\u671F\u9650\u7684\u7D50\u679C\u4E0D\u8DB3\u4EE5\u8A55\u5B9A\u6C7A\u7B56\u512A\u52A3\u3002"
    } : { keyLine: decisions.trades.length ? `${decisions.trades.length} \u5B97\u6210\u4EA4\u5747\u672A\u6709\u5230\u671F\u7D50\u679C\u3002` : "\u6C92\u6709\u53EF\u8FFD\u8E64\u7684\u6210\u4EA4\u3002", counter: "\u672A\u6709\u5230\u671F\u7D50\u679C\uFF0C\u4E0D\u8A55\u5B9A\u6C7A\u7B56\u512A\u52A3\u3002" },
    "09": !research ? { keyLine: "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u6A5F\u6703\u7814\u7A76\u3002" } : listed.length ? { keyLine: `\u5408\u8CC7\u683C\u6A5F\u6703 ${research.opportunities.length} \u9805\uFF0C\u8F49\u5F31 ${research.weakening.length} \u9805\u3002\u5F71\u97FF\u6700\u5927\uFF1A${leading.name}${base(leading) === null ? "" : `\uFF0C\u57FA\u6E96\u60C5\u5883 ${money(base(leading), true)}`}\uFF08\u4F7F\u7528\u8005\u5047\u8A2D\uFF09\u3002`, counter: leading.record.counterEvidence.join("\uFF1B") } : { keyLine: "\u6C92\u6709\u5408\u8CC7\u683C\u9805\u76EE\u3002", counter: "\u8B49\u64DA\u4E0D\u8DB3\u6642\u4E0D\u52C9\u5F37\u5217\u51FA\u3002" },
    "10": !actions ? { keyLine: "\u9019\u4EFD\u6708\u5831\u6C92\u6709\u4FDD\u5B58\u8DDF\u9032\u7D00\u9304\u3002" } : { keyLine: `\u5DF2\u89F8\u767C ${triggered} \u9805\uFF0C\u672A\u89E3\u6C7A ${open} \u9805\uFF0C\u5DF2\u8655\u7406\u6216\u5931\u6548 ${count((entry) => entry.status === "handled" || entry.status === "expired")} \u9805\u3002${actions.history === "available" ? "" : "\u4E0A\u6708\u7D00\u9304\u672A\u80FD\u627F\u63A5\u3002"}` },
    "11": { keyLine: home.followUps.length ? `\u5171 ${home.followUps.length} \u9805\u8DDF\u9032\uFF0C\u9996\u9805\uFF1A\u3014${home.followUps[0].tag.text}\u3015${home.followUps[0].text}\u3002` : "\u6C92\u6709\u5F85\u8DDF\u9032\u4E8B\u9805\u3002" },
    "12": { keyLine: `\u8CC7\u7522 ${assets} \u9805\uFF0C\u8CA0\u50B5 ${facts.holdings.length - assets} \u9805\uFF0C\u8CC7\u6599\u9650\u5236 ${limitations.length} \u9805${changes ? `\uFF0C\u8207\u7B2C ${changes.previousRevision} \u7248\u6709 ${changes.lines.length + changes.omitted} \u9805\u5DEE\u7570` : ""}\u3002` }
  };
}
function buildReportLayout(facts, body, currency) {
  const all = (shown) => [...buildReportSections(facts, shown), ...buildAssetSections(facts, shown), ...buildTrackingSections(facts, shown)];
  const sections = all(currency);
  const limitations = buildLimitations(facts);
  const home = buildHome(facts, currency);
  const keyLines = buildKeyLines(facts, currency, home, limitations);
  const quality = facts.decisions?.quality;
  if (quality?.ready && quality.rows.length) {
    const lead = keyLines["08"];
    lead.keyLine = `\u672C\u6708\u6AA2\u8A0E ${quality.rows.length} \u7B46\uFF0C\u5B8C\u6574\u8A55\u5206 ${quality.rows.filter((r) => r.total !== null).length} \u7B46\u3002` + lead.keyLine;
    lead.counter = lead.counter?.replace("\u672A\u6709\u5230\u671F\u7D50\u679C\uFF0C\u4E0D\u8A55\u5B9A\u6C7A\u7B56\u512A\u52A3\u3002", "\u4E8B\u5F8C\u8868\u73FE\u4ECD\u5728\u8FFD\u8E64\uFF0C\u4E8B\u524D\u6C7A\u7B56\u53E6\u5217\u8A55\u4F30\u3002");
  }
  const { parts, notices } = splitBody(body);
  const direct = facts.risk?.status === "available" ? facts.allocation.map((slice) => `${typeLabels[slice.assetType] ?? slice.assetType}\uFF1A\u4F54\u6B63\u503C\u8CC7\u7522 ${formatRatio(slice.share, {})}`) : [];
  const known = /* @__PURE__ */ new Set([...all("HKD").flatMap((section) => section.lines.map(lineText)), ...limitations.map((line) => `\u5FC5\u9808\u8DDF\u9032\uFF1A${line}`), ...direct]);
  const fixed = currency !== "HKD" && !bodyFollowsCurrency(facts);
  const { closing } = facts.balances;
  const meta = [facts.period.label, currency, closing ? `\u4F30\u503C\u622A\u6B62 ${formatHongKongTime(closing.valuationAt)}` : "\u7F3A\u5C11\u671F\u672B\u4F30\u503C", home.tags[2].text].join("\uFF5C");
  const blocks = BLOCKS.map(({ number, title, field, sections: keys }) => {
    const own = sections.filter((section) => blockOf(section.key) === number).map((section) => section.key === "tracking" ? sortTracking(section, facts) : section);
    const position = (key) => keys.findIndex((entry) => key === entry || key.startsWith(`${entry}-`));
    const narrative = field ? withoutRepeats(parts[field], known) : { text: "", removed: 0 };
    const lead = keyLines[number];
    return {
      number,
      title,
      open: Number(number) <= 3,
      meta: Number(number) <= 3 ? meta : "",
      keyLine: lead?.keyLine ?? "",
      counter: lead?.counter ?? "",
      chart: lead?.chart ?? null,
      trends: lead?.trends ?? [],
      sections: own.sort((left, right) => position(left.key) - position(right.key)),
      body: narrative.text,
      bodyNotes: [...number === "01" ? notices : [], ...narrative.removed && !narrative.text ? [DEDUPED_NOTE] : [], ...fixed && /HKD|港元/.test(narrative.text) ? [FIXED_HKD_NOTE] : []]
    };
  });
  return { home, blocks, limitations };
}
const typeLabels = { stock: "\u80A1\u7968", etf: "\u57FA\u91D1", bond: "\u50B5\u5238", crypto: "\u52A0\u5BC6\u8CA8\u5E63", cash: "\u73FE\u91D1" };
const followUpText = (entry) => `- \u3014${entry.tag.text}\u3015${entry.text}${entry.note ? `\uFF08${entry.note}\uFF09` : ""}`;
function buildCopyTextV2(facts, body, currency) {
  const rates = facts.balances.closing?.fxRates ?? {};
  const rate = currency === "HKD" ? "" : rates[currency] ? `\uFF08\u671F\u672B\u5FEB\u7167\u532F\u7387\uFF1A1 ${currency} = ${rates[currency]} HKD\uFF09` : "\uFF08\u671F\u672B\u5FEB\u7167\u6C92\u6709\u4FDD\u5B58\u532F\u7387\uFF0C\u672A\u80FD\u63DB\u7B97\uFF09";
  const { home, blocks, limitations } = buildReportLayout(facts, body, currency);
  const more = home.followUps.length - HOME_FOLLOW_UPS;
  const homeLines = [
    `\u8CC7\u6599\u72C0\u614B\uFF1A${home.tags.map((tag) => tag.text).join("\uFF5C")}`,
    ...home.tiles.map((tile) => `${tile.label}\uFF1A${tile.value}\uFF08${[tile.detail, tile.note].filter(Boolean).join("\uFF1B")}\uFF09`),
    `\u7CFB\u7D71\u6458\u8981\uFF1A${home.summary}`,
    ...home.risks.map((entry) => `${entry.label}\uFF1A${entry.value}\u3014${entry.tag.text}\u3015${entry.note ? `\uFF08${entry.note}\uFF09` : ""}`),
    "\u512A\u5148\u8DDF\u9032\uFF1A",
    ...home.followUps.length ? home.followUps.slice(0, HOME_FOLLOW_UPS).map(followUpText) : ["- \u6C92\u6709\u5F85\u8DDF\u9032\u4E8B\u9805"],
    ...more > 0 ? [`- \u53E6\u6709 ${more} \u9805\uFF0C\u898B\u7B2C 11 \u5340`] : []
  ];
  return [
    `${facts.period.label}\u6295\u8CC7\u6708\u5831${facts.revision ? `\uFF08\u7B2C ${facts.revision} \u7248\uFF09` : ""}`,
    `\u751F\u6210\u6642\u9593\uFF1A${facts.generatedAt}`,
    `\u986F\u793A\u5E63\u5225\uFF1A${currency}${rate}`,
    ...blocks.flatMap((block) => [
      "",
      `${block.number}\u3000${block.title}`,
      ...block.number === "01" ? homeLines : [],
      ...block.keyLine ? [block.keyLine] : [],
      ...block.counter ? [`\u53CD\u8B49\uFF1A${block.counter}`] : [],
      ...block.number === "11" ? home.followUps.map(followUpText) : [],
      ...block.sections.flatMap((section) => ["", `\u3010${section.title}\u3011`, ...section.lines.map(copyLine)]),
      ...block.number === APPENDIX ? [...limitations.length ? ["", "\u3010\u8CC7\u6599\u9650\u5236\u3011", ...limitations.map((line) => `- ${line}`)] : [], "\u9010\u9805\u6301\u5009\u3001\u8CA0\u50B5\u53CA\u5831\u50F9\u6642\u9593\u53EA\u5728\u756B\u9762\u5217\u51FA\u3002"] : [],
      ...block.body ? ["", block.body] : [],
      ...block.bodyNotes
    ])
  ].join("\n");
}
export {
  APPENDIX,
  FIXED_HKD_NOTE,
  buildCopyTextV2,
  buildReportLayout,
  orderActions,
  splitBody
};
