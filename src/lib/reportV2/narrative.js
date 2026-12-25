import { buildFactNames, checkClaims, hasReserved } from "./claims.js";
import { macroAttributionAllowed } from "./evidence.js";
import { hongKongDate, parseInstant } from "./period.js";
import { buildAssetSections, buildReportSections, formatRatio, presentHKD } from "./present.js";
const NARRATIVE_FIELDS = [
  { field: "summary", title: "\u672C\u6708\u4E00\u53E5\u7E3D\u7D50", min: 1, max: 1 },
  { field: "changes", title: "\u672C\u6708\u8CC7\u7522\u8B8A\u5316\u6458\u8981", min: 1, max: 8 },
  { field: "health", title: "\u7D44\u5408\u5065\u5EB7\u6AA2\u67E5", min: 1, max: 8 },
  { field: "observations", title: "\u4E09\u500B\u91CD\u9EDE\u89C0\u5BDF", min: 0, max: 3 },
  { field: "actions", title: "\u4E0B\u6708\u884C\u52D5\u5EFA\u8B70", min: 1, max: 8 }
];
const MAX_ITEM_LENGTH = 400;
const typeLabels = { stock: "\u80A1\u7968", etf: "\u57FA\u91D1", bond: "\u50B5\u5238", crypto: "\u52A0\u5BC6\u8CA8\u5E63", cash: "\u73FE\u91D1" };
const TOKEN = /\{\{(?:fact|line):([^{}]+)\}\}/g;
function buildFactCatalog(facts, currency) {
  const rates = facts.balances.closing?.fxRates ?? facts.balances.opening?.fxRates ?? { HKD: "1" };
  const money = (value) => presentHKD(value, currency, rates, {});
  const sections = [
    ...buildReportSections(facts, currency).filter((section) => section.key !== "scenario"),
    ...buildAssetSections(facts, currency),
    { key: "allocation", title: "\u8CC7\u7522\u985E\u5225", lines: facts.allocation.map((slice) => ({ key: slice.assetType, label: `${typeLabels[slice.assetType] ?? slice.assetType}\u4F54\u6B63\u503C\u8CC7\u7522`, value: formatRatio(slice.share, {}), note: money(slice.valueHKD) })) },
    { key: "topHoldings", title: "\u4E3B\u8981\u6301\u5009", lines: facts.holdings.slice(0, 12).map((holding, index) => ({ key: String(index + 1), label: `${holding.ticker || holding.name}\u4F54\u6DE8\u8CC7\u7522`, value: formatRatio(holding.shareOfNet, {}), note: money(holding.valueHKD) })) }
  ];
  const byId = /* @__PURE__ */ new Map();
  const unique = (wanted) => {
    let id = wanted;
    for (let count = 2; byId.has(id); count += 1) id = `${wanted}~${count}`;
    return id;
  };
  return {
    byId,
    sections: sections.map((section) => ({
      title: section.title,
      facts: section.lines.map((line) => {
        const id = unique(`${section.key}.${line.key}`.replace(/[\s{},，。；;！？!?]+/g, "_"));
        byId.set(id, { id, label: line.label, text: line.value });
        if (line.note) byId.set(`${id}.note`, { id: `${id}.note`, label: `${line.label}\uFF08\u5099\u8A3B\uFF09`, text: line.note });
        return { id, label: line.label, text: line.value, ...line.note ? { note: line.note } : {} };
      })
    }))
  };
}
function factSentence({ id, label, text }) {
  if (/^(?:macro|company)\.E-/.test(id) && text === "\u5DF2\u516C\u4F48") return `\u300C${label}\u300D\u5DF2\u516C\u4F48`;
  return /^(?:riskRules|tracking)\./.test(id) ? `\u300C${label}\u300D\u7684\u72C0\u614B\u70BA${text}` : `${label}\u70BA ${text}`;
}
const renderText = (text, facts, currency, catalog = buildFactCatalog(facts, currency)) => text.replace(TOKEN, (all, id) => {
  const fact = catalog.byId.get(id.trim());
  return !fact ? "\u3014\u8CC7\u6599\u5DF2\u79FB\u9664\u3015" : all.startsWith("{{line:") ? factSentence(fact) : fact.text;
});
const parse = (answer) => {
  const text = answer.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isIds = (value) => Array.isArray(value) && value.length <= 40 && value.every((entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 200);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NUMBER = /[0-9０-９%％‰$€£¥＄]/;
const CHINESE_NUMBER = /分之|一半|過半|半數|(?<![同單唯統每另任某第逐])(?:[零〇一二三四五六七八九十百千兩半幾數]+(?:點[零〇一二三四五六七八九]+)?)(?:個百分點|成(?!為|本|份|長|熟|功|交|立|分|員|果|效)|倍|萬|億|千|百|厘|元|港元|美元|基點)/;
const clauses = (text) => text.split(/[，,。；;！？!?\n]/).filter((part) => part.trim());
const DENIAL = "\u6C92\u6709|\u4E26\u975E|\u7121\u6CD5|\u505C\u7528|\u7F3A(?:\u5931|\u5C11|\u4E4F)|\u672A\u53D6\u5F97|\u672A\u80FD|\u672A\u6709|\u5047\u8A2D|\u5982\u679C|\u5982(?=\u5229\u7387|\u901A\u8139|\u5E02\u6CC1|\u5927\u5E02|\u7D93\u6FDF|\u7F8E\u5143|\u50B5\u606F)|\u5018|\u82E5|\u4E0D[\u4F5C\u53EF\u80FD\u662F\u5C6C\u61C9\u4EE3\u7B49\u7576\u7A31\u8996\u7B97\u5F97\u5B9C]";
const denies = (text) => new RegExp(`${DENIAL}|\u672A(?!\u4F86)`).test(text);
const deniesMacro = (text) => new RegExp(DENIAL.replace("\u672A\u80FD|\u672A\u6709|", "")).test(text) || /未能(?:取得|判斷|核實|提供)|未有(?:可用|足夠|證據|資料)/.test(text);
const PROFIT = /盈利|獲利|賺|跑贏|優於基準/;
const LOSS = /虧損|虧蝕|蝕|跑輸|遜於基準/;
const MACRO = /宏觀|通脹|通縮|利率|加息|減息|聯儲|央行|經濟|就業|關稅|市場情緒|市況|大市|風險偏好|資金流向|地緣|匯市|債息|孳息|新聞|消息|財報|業績公佈/;
const CAUSE = /因為|由於|受到?|帶動|拖累|影響|所致|推動|導致|令|使|促使|支持|歸因/;
const EVENT = /公佈|宣佈|上升|下跌|回落|回升|升溫|降溫|加息|減息|放緩|轉弱|轉強|改善|惡化|收緊|寬鬆/;
const HYPOTHETICAL = /會|屆時|壓力|情境|風險|留意|關注|監察/;
const MONTHS = ["\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u4E03", "\u516B", "\u4E5D", "\u5341", "\u5341\u4E00", "\u5341\u4E8C"];
const TRADE = "\u8CB7\u5165|\u8CE3\u51FA|\u6CBD\u51FA|\u52A0\u5009|\u6E1B\u5009|\u6E05\u5009|\u589E\u6301|\u6E1B\u6301|\u5E73\u5009|\u8CB7\u9032|\u8CE3\u6389";
const ORDER = /(?:立即|馬上|即時|即刻|應當|應該|應|必須|務必|請|建議)[^，。；]{0,8}(?:買入|賣出|沽出|加倉|減倉|清倉|增持|減持|平倉|買進|賣掉)/;
const IMPERATIVE = new RegExp(`^\\s*(?:\u5FC5\u9808\u8DDF\u9032|\u53EF\u4EE5\u8003\u616E)?[\uFF1A:]?\\s*(?:${TRADE})(?!\u6210\u4EA4|\u7D00\u9304|\u91D1\u984D|\u8CA2\u737B|\u7684|\u5F8C|\u53CA|\u8207)`);
const THRESHOLD_EDIT = /(?:改|調|放寬|收緊|提高|降低)[^，。；]{0,8}(?:門檻|警戒線|上限|下限)|(?:門檻|警戒線|上限|下限)[^，。；]{0,8}(?:改為|改成|調低|調高|下調|上調|放寬|收緊|提高至|降低至)/;
function validateNarrative(answer, facts) {
  const problems = /* @__PURE__ */ new Set();
  const value = parse(answer);
  if (!isRecord(value) || Object.keys(value).length !== NARRATIVE_FIELDS.length || NARRATIVE_FIELDS.some(({ field }) => !Array.isArray(value[field]))) return { ok: false, problems: ["invalid_structure"] };
  const catalog = buildFactCatalog(facts, "HKD");
  const names = buildFactNames(catalog);
  const rejected = [];
  const usable = new Set((facts.evidence?.items ?? []).map((entry) => entry.id));
  const expired = new Set((facts.evidence?.supplements ?? []).map((entry) => entry.id));
  const macroItems = new Set((facts.evidence?.items ?? []).filter((entry) => entry.scope !== "company").map((entry) => entry.id));
  const codes = [.../* @__PURE__ */ new Set([...facts.holdings.flatMap((entry) => [entry.ticker, entry.name]), ...(facts.risk?.underlyings ?? []).flatMap((entry) => [entry.ticker, entry.name]), "\u6A19\u666E 500", "\u6A19\u666E500", "\u7D0D\u6307 100", "\u7D0D\u6307100", "\u7D0D\u65AF\u9054\u514B 100", "\u7D0D\u65AF\u9054\u514B100"])].filter((name) => /[0-9]/.test(name) && !/^[0-9]{1,3}$/.test(name)).sort((left, right) => right.length - left.length);
  const known = codes.length ? new RegExp(`(?<![0-9.,%$])(?:${codes.map(escape).join("|")})(?![0-9%\uFF05]|[.,][0-9]|\\s*(?:\u842C|\u5104|\u6E2F\u5143|\u7F8E\u5143|\u5143|\u6210|\u500D))`, "g") : null;
  const triggered = /* @__PURE__ */ new Set([
    ...(facts.risk?.rules ?? []).filter((rule) => rule.status === "triggered").map((rule) => `riskRules.rule-${rule.ruleId}`),
    ...(facts.actions?.items ?? []).filter((entry) => entry.status === "triggered").map((entry) => `tracking.${entry.id}`)
  ]);
  const handled = new Set((facts.actions?.items ?? []).filter((entry) => entry.status === "handled").map((entry) => `tracking.${entry.id}`));
  const month = Number(facts.period.monthKey.slice(5));
  const later = new RegExp(`(?<!\u5341)(?:${[1, 2].map((ahead) => MONTHS[(month - 1 + ahead) % 12]).join("|")})\u6708[^\u3002\uFF1B]{0,16}(?:\u516C\u4F48|\u6578\u64DA|\u6D88\u606F|\u8CA1\u5831|\u5BA3\u4F48)`);
  const approvedChange = /* @__PURE__ */ new Set([
    ...(facts.risk?.rules ?? []).filter((rule) => rule.previous).map((rule) => `riskRules.rule-${rule.ruleId}`),
    ...(facts.actions?.items ?? []).filter((entry) => entry.thresholdChange).map((entry) => `tracking.${entry.id}`)
  ]);
  const result = facts.performance.investmentResultHKD;
  const compared = Boolean(facts.benchmarks && [...facts.benchmarks.market, facts.benchmarks.policy, facts.benchmarks.hold].some((entry) => entry.difference !== null));
  const factorAllowed = !facts.risk || facts.risk.collateral.status !== "unavailable";
  const check = (raw) => {
    if (!isRecord(raw) || Object.keys(raw).length !== 3 || typeof raw.text !== "string" || !raw.text.trim() || !isIds(raw.factIds) || !isIds(raw.evidenceIds)) {
      problems.add("invalid_structure");
      return null;
    }
    const item = { text: raw.text.trim(), factIds: raw.factIds, evidenceIds: raw.evidenceIds };
    if (hasReserved(item.text)) {
      problems.add("invalid_structure");
      return null;
    }
    const used = [...item.text.matchAll(TOKEN)].map((match) => match[1]);
    if ([...item.factIds, ...used].some((id) => !catalog.byId.has(id))) problems.add("unknown_fact");
    if (used.some((id) => !item.factIds.includes(id))) problems.add("fact_not_listed");
    for (const id of item.evidenceIds) if (!usable.has(id)) problems.add(expired.has(id) ? "evidence_after_cutoff" : "unknown_evidence");
    if (used.some((id) => /^(?:macro|company)\.E-/.test(id) && !item.evidenceIds.includes(id.replace(/^(?:macro|company)\./, "").replace(/\.note$/, "")))) problems.add("evidence_not_listed");
    const bare = item.text.replace(TOKEN, "");
    if (/[{}]/.test(bare)) problems.add("invalid_structure");
    if (item.text.length > MAX_ITEM_LENGTH + used.join("").length || /https?:|<\/?[a-z]/i.test(bare) || /[【】]/.test(bare)) problems.add("invalid_structure");
    const text = known ? bare.replace(known, "") : bare;
    if (NUMBER.test(text) || CHINESE_NUMBER.test(text)) problems.add("unapproved_number");
    for (const clause of clauses(item.text)) {
      const plain = clause.replace(TOKEN, "");
      const denied = denies(plain);
      const cited = [...clause.matchAll(TOKEN)].map((match) => match[1]);
      const signs = new Set(cited.map((id) => /^(?:[A-Z]{3} )?([+-])/.exec(catalog.byId.get(id)?.text ?? "")?.[1]).filter(Boolean));
      if (!denied) {
        const ofCompany = /公司|企業|每股|業績|推翻|盈利(?:增長|改善|能力|預測|質素)/.test(plain) && !/本月|組合|投資損益/.test(plain);
        const [profit, loss] = ofCompany ? [false, false] : [PROFIT.test(plain), LOSS.test(plain) && !/壓力|假設|情境|損失/.test(plain)];
        if ((profit || loss) && result === null) problems.add("unverified_result");
        if (/跑贏|跑輸|優於基準|遜於基準/.test(plain) && !compared) problems.add("unavailable_benchmark");
        if (profit !== loss && signs.size === 1 && signs.has(profit ? "-" : "+")) problems.add("contradicts_fact");
        if (profit !== loss && !cited.length && result !== null && /本月|投資損益|組合/.test(plain) && !/跑贏|跑輸|基準/.test(plain) && (profit ? result.startsWith("-") || result === "0" : !result.startsWith("-"))) problems.add("contradicts_fact");
        const [up, down] = [/上升|增加|升至/.test(plain), /下跌|減少|跌至|下降/.test(plain)];
        if (up !== down && signs.size === 1 && signs.has(up ? "-" : "+")) problems.add("contradicts_fact");
        if (/已觸發|觸發了|已觸及/.test(plain) && !item.factIds.some((id) => triggered.has(id.replace(/\.note$/, "")))) problems.add("contradicts_status");
        if (THRESHOLD_EDIT.test(plain) && !item.factIds.some((id) => approvedChange.has(id.replace(/\.note$/, "")))) problems.add("threshold_rewritten");
        if (/健康因子/.test(plain) && /安全|穩健|充足|足夠/.test(plain)) problems.add("contradicts_status");
        if (!factorAllowed && /清算價|借貸(?:十分|相當|仍然)?安全/.test(plain)) problems.add("contradicts_status");
      }
      if ((ORDER.test(plain) || IMPERATIVE.test(plain)) && !/不應|不建議|不可|暫時不/.test(plain)) problems.add("trading_instruction");
      if (/投資損益|投資回報|回報率|盈虧|盈利|虧損/.test(plain) && !denied && cited.some((id) => /^(?:balances|flows)\./.test(id))) problems.add("contradicts_fact");
      if (/門檻|警戒線/.test(plain) && cited.some((id) => !/^(?:riskRules|tracking)\./.test(id))) problems.add("threshold_rewritten");
      if (!denied && /已處理|已採納|採納了|按(?:上月|上述)?建議(?:行動|買入|賣出|減持|增持)/.test(plain) && !item.factIds.some((id) => handled.has(id.replace(/\.note$/, "")))) problems.add("contradicts_status");
    }
    if (later.test(bare) && !/下次|屆時|預定|待/.test(bare)) problems.add("evidence_after_cutoff");
    for (const sentence of bare.split(/[。；;\n]/)) {
      const claims = clauses(sentence).filter((clause) => MACRO.test(clause) && !deniesMacro(clause));
      if (!claims.length) continue;
      const supported = item.evidenceIds.some((id) => macroItems.has(id) || usable.has(id) && /財報|業績公佈/.test(sentence));
      if (!supported && (CAUSE.test(sentence) || claims.some((clause) => EVENT.test(clause) && !HYPOTHETICAL.test(clause)))) problems.add("macro_without_evidence");
    }
    if (!macroAttributionAllowed(facts.evidence) && /(?:因為|由於|受|歸因於)[^。；]{0,12}市場/.test(bare) && !deniesMacro(bare)) problems.add("macro_without_evidence");
    if ([...item.factIds, ...used].every((id) => catalog.byId.has(id)) && item.evidenceIds.every((id) => usable.has(id))) {
      for (const entry of checkClaims(item, facts, catalog, names)) {
        problems.add(entry.code);
        rejected.push(entry);
      }
    }
    return item;
  };
  const narrative = {};
  for (const { field, min, max } of NARRATIVE_FIELDS) {
    const list = value[field];
    if (list.length < min || list.length > max) problems.add("invalid_structure");
    narrative[field] = list.slice(0, 20).flatMap((entry) => {
      const item = check(entry);
      return item ? [item] : [];
    });
  }
  if (narrative.observations.some((entry) => !entry.factIds.length && !entry.evidenceIds.length)) problems.add("observation_without_support");
  return problems.size ? { ok: false, problems: [...problems].sort(), ...rejected.length ? { clauses: rejected } : {} } : { ok: true, narrative };
}
const publishedOn = (value) => {
  const at = parseInstant(value);
  return at === null ? value.slice(0, 10) : hongKongDate(at);
};
function renderNarrative(narrative, facts, currency) {
  const catalog = buildFactCatalog(facts, currency);
  const evidence = new Map((facts.evidence?.items ?? []).map((entry) => [entry.id, entry]));
  return NARRATIVE_FIELDS.map(({ field, title }) => {
    const lines = narrative[field].map((item, index) => {
      const sources = item.evidenceIds.flatMap((id) => {
        const found = evidence.get(id);
        return found ? [`${found.sourceName}\uFF0C${publishedOn(found.publishedAt)} \u767C\u4F48\uFF0C${id}`] : [];
      });
      return `${field === "summary" ? "" : field === "observations" ? `${index + 1}. ` : "- "}${renderText(item.text, facts, currency, catalog)}${sources.length ? `\u3014\u8B49\u64DA\uFF1A${sources.join("\uFF1B")}\u3015` : ""}`;
    });
    return [`\u3010${title}\u3011`, ...lines.length ? lines : ["\uFF08\u8B49\u64DA\u4E0D\u8DB3\uFF0C\u672C\u6708\u6C92\u6709\u91CD\u9EDE\u89C0\u5BDF\u3002\uFF09"]].join("\n");
  }).join("\n\n");
}
const fillable = (facts, currency) => {
  const content = facts.narrative?.status === "validated" ? facts.narrative.content : null;
  if (!content) return null;
  const catalog = buildFactCatalog(facts, currency);
  return NARRATIVE_FIELDS.some(({ field }) => content[field].some((entry) => entry.factIds.some((id) => !catalog.byId.has(id)))) ? null : content;
};
const bodyFollowsCurrency = (facts) => fillable(facts, "HKD") !== null;
function reportBody(facts, saved, currency) {
  const content = facts ? fillable(facts, currency) : null;
  if (!facts || !content) return saved;
  const notice = saved.split("\n").filter((line) => line.startsWith("\uFF08\u7CFB\u7D71\u63D0\u793A\uFF1A"));
  return [renderNarrative(content, facts, currency), ...notice].join("\n\n");
}
export {
  NARRATIVE_FIELDS,
  TOKEN,
  bodyFollowsCurrency,
  buildFactCatalog,
  renderNarrative,
  renderText,
  reportBody,
  validateNarrative
};
