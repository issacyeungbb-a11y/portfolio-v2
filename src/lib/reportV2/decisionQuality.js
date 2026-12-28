import { decimal, divide, multiply, ONE, parseDecimal, toFixedText, toText, ZERO } from "./decimal.js";
import { instrumentKey } from "./identity.js";
import { DAY_MS, hongKongMidnight, parseInstant } from "./period.js";
import { researchProblems, scenarioValue } from "./research.js";
const criteria = ["\u57FA\u672C\u56E0\u7D20", "\u6210\u4EA4\u4F30\u503C", "\u4E09\u81F3\u4E94\u5E74\u6F5B\u529B", "\u7D44\u5408\u98A8\u96AA", "\u6642\u6A5F\u8207\u8CC7\u91D1", "\u6295\u8CC7\u7D00\u5F8B"];
const weights = [25, 20, 20, 15, 10, 10];
const hundred = decimal(100);
const pct = (x) => toFixedText(multiply(x, hundred), 2) + "%";
function researchAt(trade, records) {
  const basis = trade.basis;
  const candidates = records.flatMap((record) => {
    if (record.assetType !== basis.assetType || record.currency !== trade.currency || instrumentKey(record) !== trade.key) return [];
    const saved = parseInstant(record.recordedAt);
    const day = hongKongMidnight(record.report.publishedAt);
    const published = parseInstant(record.report.publishedAt) ?? (day === null ? null : day + DAY_MS - 1);
    if (saved === null || published === null || saved >= basis.at || published > saved || basis.at - published > 460 * DAY_MS) return [];
    return [{ record, saved, published }];
  }).sort((a, b) => b.published - a.published || b.saved - a.saved);
  const item = candidates[0]?.record;
  return item && !researchProblems(item).length ? item : null;
}
function assessDecisions(facts, records) {
  const d = facts.decisions;
  if (!d?.quality) return;
  const opening = facts.balances.opening;
  const nav = opening?.complete ? parseDecimal(opening.netAssetsHKD) : null;
  const opened = parseInstant(opening?.valuationAt);
  const issues = new Set(facts.quality.issues.filter((i) => i.code === "possible_duplicate_trade").flatMap((i) => i.recordIds ?? []));
  const entries = d.trades.flatMap((trade, index) => trade.basis?.day.startsWith(facts.period.monthKey + "-") ? [{ trade, index }] : []);
  const rows = [];
  let invalid = d.quality.invalid;
  for (const { trade: t, index } of entries) {
    const b = t.basis;
    const price = decimal(t.price), qty = decimal(t.quantity), fees = decimal(b.fees);
    const gross = multiply(price, qty);
    const buy = t.side === "buy";
    const net = buy ? gross + fees : gross - fees;
    if (issues.has(t.tradeId) || gross <= ZERO || net <= ZERO || qty <= ZERO) {
      invalid++;
      continue;
    }
    const unit = divide(net, qty);
    if (unit <= ZERO) {
      invalid++;
      continue;
    }
    const before = t.rationale?.beforeTrade === true;
    const plan = before ? b.plan : null;
    const research = researchAt(t, records);
    const parts = [];
    const add = (pass, note) => parts.push({ points: pass === null ? null : pass ? weights[parts.length] : 0, note });
    if (plan?.metric && plan.actual && plan.required) {
      const high = plan.comparison === "gte";
      const actual = decimal(plan.actual), required = decimal(plan.required);
      add(
        high ? actual >= required : actual <= required,
        `${plan.metric}\u73FE\u503C ${plan.actual}\uFF0C\u4E8B\u524D\u689D\u4EF6\u70BA${high ? "\u81F3\u5C11" : "\u4E0D\u9AD8\u65BC"} ${plan.required}`
      );
    } else if (research) {
      const positive = research.view === "opportunity";
      add(positive === buy, `\u6210\u4EA4\u524D\u7814\u7A76\u5217\u70BA${positive ? "\u6A5F\u6703" : "\u8F49\u5F31"}\uFF0C\u8CA1\u5831\u516C\u5E03\u65BC ${research.report.publishedAt}\uFF0C\u53EA\u6838\u5C0D\u7814\u7A76\u65B9\u5411`);
    } else add(null, "\u6B20\u6210\u4EA4\u524D\u71DF\u904B\u6307\u6A19\u6216\u6709\u6548\u7814\u7A76");
    const netLabel = `\u6BCF\u55AE\u4F4D${buy ? "\u9023\u8CBB\u6210\u672C" : "\u6263\u8CBB\u6240\u5F97"} ${t.currency} ${toText(unit)}`;
    if (plan?.fair) {
      const fair = decimal(plan.fair);
      add(buy ? unit <= fair : unit >= fair, `${netLabel}\uFF0C\u8F03\u4E8B\u524D\u5408\u7406\u50F9 ${plan.fair} \u76F8\u5DEE ${pct(divide(unit, fair) - ONE)}`);
    } else add(null, netLabel + "\uFF0C\u6B20\u4E8B\u524D\u5408\u7406\u50F9");
    const years = plan?.future ? Number(plan.years) : research?.years;
    const future = plan?.future ? decimal(plan.future) : research ? scenarioValue(research, research.scenarios.base) : null;
    if (years && future !== null) {
      let minimum = unit;
      if (plan?.hurdle) for (let n = 0; n < years; n++) minimum = multiply(minimum, ONE + divide(decimal(plan.hurdle), hundred));
      add(
        plan?.hurdle ? buy ? future >= minimum : future <= minimum : null,
        `${years}\u5E74${plan?.future ? "\u8A08\u5283" : "\u7814\u7A76\u57FA\u6E96"}\u60C5\u5883\u50F9 ${t.currency} ${toText(future)}\uFF0C\u76F8\u5C0D\u6210\u4EA4\u6DE8\u50F9 ${pct(divide(future, unit) - ONE)}\uFF0C${plan?.hurdle ? "\u6BCF\u5E74\u8981\u6C42 " + plan.hurdle + "%" : "\u6B20\u5E74\u56DE\u5831\u8981\u6C42"}`
      );
    } else add(null, "\u6B20\u4E8B\u524D\u4E09\u81F3\u4E94\u5E74\u60C5\u5883\u5047\u8A2D");
    const size = nav !== null && nav > ZERO && opened !== null && opened <= b.at ? divide(decimal(b.grossHKD), nav) : null;
    const cap = plan?.maxPercent;
    add(
      size !== null && cap ? multiply(size, hundred) <= decimal(cap) : null,
      size === null ? "\u671F\u521D\u6DE8\u8CC7\u7522\u672A\u80FD\u6838\u5BE6" : `\u672C\u7B46${buy ? "\u589E\u52A0" : "\u6E1B\u5C11"}\u76F4\u63A5\u6301\u5009\u7684\u6210\u4EA4\u984D\u76F8\u7576\u65BC\u671F\u521D\u6DE8\u8CC7\u7522 ${pct(size)}\uFF0C${cap ? "\u55AE\u7B46\u4E0A\u9650 " + cap + "%" : "\u6B20\u55AE\u7B46\u4E0A\u9650"}`
    );
    const cost = divide(fees, gross);
    add(
      plan?.limit ? buy ? price <= decimal(plan.limit) : price >= decimal(plan.limit) : null,
      `\u6210\u4EA4\u50F9 ${t.currency} ${t.price}\uFF0C\u8CBB\u7528\u4F54\u6210\u4EA4\u984D ${pct(cost)}\uFF0C${plan?.limit ? (buy ? "\u8CB7\u5165\u4E0A\u9650 " : "\u8CE3\u51FA\u4E0B\u9650 ") + plan.limit : "\u6B20\u8A08\u5283\u50F9\u4F4D"}`
    );
    parts.push(before && t.rationale?.reason.trim() ? { points: t.rationale.invalidation?.trim() ? 10 : 5, note: t.rationale.invalidation?.trim() ? "\u5DF2\u9810\u5148\u8A18\u9304\u7406\u7531\u53CA\u5931\u6548\u689D\u4EF6" : "\u5DF2\u6709\u4E8B\u524D\u7406\u7531\uFF0C\u6B20\u5931\u6548\u689D\u4EF6" } : { points: null, note: !t.rationale ? "\u6C92\u6709\u4E8B\u524D\u8A08\u5283\u7D00\u9304" : t.rationale.beforeTrade === false ? "\u4E8B\u5F8C\u88DC\u8A18\uFF0C\u4E0D\u4F5C\u4E8B\u524D\u4F9D\u64DA" : "\u7121\u6CD5\u8B49\u660E\u7406\u7531\u5728\u6210\u4EA4\u524D\u5DF2\u767B\u8A18" });
    const reversal = entries.some(({ trade: other }) => other.key === t.key && other.side !== t.side && !issues.has(other.tradeId) && other.basis.at < b.at && b.at - other.basis.at <= 7 * DAY_MS && other.basis.day !== b.day);
    rows.push({
      index,
      parts,
      size: size === null ? null : toText(size),
      cost: toText(cost),
      reversal,
      total: parts.every((p) => p.points !== null) ? parts.reduce((s, p) => s + p.points, 0) : null
    });
  }
  return { ...d.quality, ready: true, rows, invalid };
}
function priorities(row) {
  const weak = row.parts.flatMap((p, i) => p.points !== null && p.points < weights[i] ? [i] : []);
  const unknown = row.parts.flatMap((p, i) => p.points === null ? [i] : []);
  const flags = [...weak, ...row.reversal ? [6] : []];
  return flags.length ? flags : unknown.length ? unknown : [0, 1, 2, 3, 4, 5];
}
function qualityPrompt(q) {
  if (!q?.rows.length) return "";
  return [
    "\u6B63\u6587\u4EE5\u5916\uFF0C\u8ACB\u5728\u540C\u4E00\u7269\u4EF6\u9644\u52A0 review \u6574\u6578\u9663\u5217\u3002\u6309\u4EE5\u4E0B\u533F\u540D\u6B21\u5E8F\uFF0C\u70BA\u6BCF\u5B97\u6C7A\u7B56\u9078\u4E00\u500B\u6700\u503C\u5F97\u53CD\u601D\u7684\u7DE8\u865F\uFF0C\u53EA\u53EF\u9078\u8A72\u5217\u5019\u9078\u3002\u512A\u5148\u6AA2\u67E5\u53EF\u80FD\u9020\u6210\u9577\u671F\u640D\u5931\u7684\u5047\u8A2D\uFF0C\u4E0D\u8A55\u65B7\u60C5\u7DD2\uFF0C\u4E0D\u4EE5\u4E8B\u5F8C\u56DE\u5831\u8A55\u5206\u3002",
    "\u6309\u4EE5\u4E0B\u516D\u9805\u6B21\u5E8F\uFF0C\u5408\u6307\u7B26\u5408\u8A08\u5283\uFF0C\u67E5\u6307\u672A\u5B8C\u5168\u7B26\u5408\uFF0C\u554F\u865F\u8868\u793A\u8CC7\u6599\u4E0D\u8DB3\u3002",
    criteria.concat("\u77ED\u671F\u53CD\u5411\u6210\u4EA4").map((label, i) => i + "=" + label).join("\u3001"),
    ...q.rows.map((r, i) => `\u7B2C${i + 1}\u5B97 ${r.parts.map((p, j) => p.points === null ? "?" : p.points === weights[j] ? "\u5408" : "\u67E5").join("")} \u5019\u9078 ${priorities(r).join(",")}`)
  ].join("\n");
}
function splitReview(answer, q) {
  if (!q?.rows.length) return { body: answer };
  try {
    const value = JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    if (!value || Array.isArray(value) || !Object.prototype.hasOwnProperty.call(value, "review")) return { body: answer };
    const { review, ...rest } = value;
    const ok = Array.isArray(review) && review.length === q.rows.length && review.every((v, i) => Number.isInteger(v) && priorities(q.rows[i]).includes(v));
    return { body: JSON.stringify(rest), ...ok ? { choices: review } : {} };
  } catch {
    return { body: answer };
  }
}
export {
  assessDecisions,
  criteria,
  priorities,
  qualityPrompt,
  splitReview,
  weights
};
