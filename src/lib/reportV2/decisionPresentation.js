import { decimal, multiply, toFixedText } from "./decimal.js";
import { criteria, weights, priorities } from "./decisionQuality.js";
const questions = [
  "\u54EA\u4E00\u9805\u71DF\u904B\u6578\u64DA\u6703\u63A8\u7FFB\u539F\u4F86\u7684\u6295\u8CC7\u7406\u64DA\uFF1F",
  "\u82E5\u6CBF\u7528\u4E8B\u524D\u5408\u7406\u50F9\uFF0C\u8A08\u5165\u8CBB\u7528\u5F8C\u662F\u5426\u4ECD\u6709\u8DB3\u5920\u7A7A\u9593\uFF1F",
  "\u82E5\u589E\u9577\u653E\u7DE9\u6216\u80A1\u672C\u6524\u8584\uFF0C\u4E09\u81F3\u4E94\u5E74\u60C5\u5883\u4ECD\u7B26\u5408\u8981\u6C42\u55CE\uFF1F",
  "\u82E5\u628A\u540C\u4E00\u8CC7\u7522\u53CA\u57FA\u91D1\u5167\u7684\u91CD\u758A\u6301\u5009\u5408\u8A08\uFF0C\u80FD\u5426\u627F\u53D7\u540C\u6B65\u4E0B\u8DCC\uFF1F",
  "\u82E5\u56B4\u5B88\u539F\u5B9A\u50F9\u4F4D\u6216\u5206\u6279\u8655\u7406\uFF0C\u6703\u5982\u4F55\u6539\u8B8A\u6210\u672C\u53CA\u932F\u5931\u6210\u4EA4\u7684\u98A8\u96AA\uFF1F",
  "\u4E0B\u6B21\u6210\u4EA4\u524D\uFF0C\u80FD\u5426\u5148\u8A18\u9304\u7406\u7531\u3001\u5931\u6548\u689D\u4EF6\u53CA\u66FF\u4EE3\u65B9\u6848\uFF1F",
  "\u77ED\u671F\u53CD\u5411\u64CD\u4F5C\u6709\u65B0\u8B49\u64DA\u652F\u6301\u55CE\uFF1F\u82E5\u7DAD\u6301\u539F\u5009\uFF0C\u53EF\u7701\u4E0B\u591A\u5C11\u8CBB\u7528\uFF1F"
];
function decisionSections(facts) {
  const d = facts.decisions, q = d?.quality;
  if (!d || !q?.ready || q.version !== 1) return [];
  const rows = q.rows;
  const full = rows.filter((r) => r.total !== null).sort((a, b) => b.total - a.total);
  const title = (r) => {
    const t = d.trades[r.index];
    return `${t.basis.day} ${t.side === "buy" ? "\u8CB7\u5165" : "\u8CE3\u51FA"} ${t.ticker || t.name}\uFF08\u7B2C ${r.index + 1} \u7B46\uFF09`;
  };
  const reversals = rows.filter((r) => r.reversal);
  const breaks = rows.filter((r) => r.parts[4].points === 0);
  const long = rows.filter((r) => r.parts[2].points !== null);
  const focus = (r) => {
    const options = priorities(r);
    const ai = r.prompt !== void 0 && options.includes(r.prompt);
    return (ai ? "\u4EBA\u5DE5\u667A\u80FD\u9078\u51FA\u7684\u8986\u6838\u554F\u984C" : "\u8986\u6838\u554F\u984C") + "\uFF5C" + questions[ai ? r.prompt : options[0]];
  };
  const partial = q.omitted + q.invalid + q.uncertain > 0;
  const summary = [{
    key: "coverage",
    label: "\u672C\u6708\u8A55\u4F30\u7BC4\u570D",
    value: `${rows.length} \u7B46\u53EF\u6AA2\u8A0E\uFF0C${full.length} \u7B46\u6709\u5B8C\u6574\u8A55\u5206`,
    note: `\u6309\u9999\u6E2F\u6210\u4EA4\u6708\u4EFD\u53CA\u4F30\u503C\u622A\u6B62\u6642\u9593\u3002\u7121\u6548\u6216\u5F85\u6838\u5C0D ${q.invalid} \u7B46\uFF0C\u8D85\u51FA\u660E\u7D30\u4E0A\u9650 ${q.omitted} \u7B46\uFF0C\u53E6\u6709 ${q.uncertain} \u7B46\u65E5\u671F\u4E0D\u660E\u3002\u7F3A\u8CC7\u6599\u4E0D\u7B97\u96F6\u5206\u3002`
  }];
  if (rows.length) {
    const biggest = rows.filter((r) => r.size !== null).sort((a, b) => Number(b.size) - Number(a.size))[0];
    const largestFee = [...rows].sort((a, b) => Number(b.cost) - Number(a.cost))[0];
    const percent = (v) => toFixedText(multiply(decimal(v), decimal(100)), 2) + "%";
    const best = full[0], last = full[full.length - 1];
    const comparable = !partial && full.length === rows.length && full.length >= 2 && best.total !== last.total;
    const ranked = (r) => full.filter((a) => a.total === r.total);
    const rankLabel = (r) => `${title(r)} \xB7 ${r.total} \u5206${ranked(r).length > 1 ? "\uFF08\u4E26\u5217\u5171 " + ranked(r).length + " \u7B46\uFF09" : ""}`;
    summary.push(
      { key: "best", label: "\u6700\u7B26\u5408\u8A08\u5283", value: comparable ? rankLabel(best) : "\u8CC7\u6599\u4E0D\u5168\u3001\u5C11\u65BC\u5169\u7B46\u6216\u540C\u5206\uFF0C\u4E0D\u6392\u540D" },
      { key: "review", label: "\u6700\u503C\u5F97\u53CD\u601D", value: comparable ? rankLabel(last) : "\u9010\u7B46\u67E5\u770B\u4E0B\u65B9\u8986\u6838\u554F\u984C", ...comparable ? { note: focus(last) } : {} },
      ...biggest ? [{ key: "size", label: "\u76F8\u5C0D\u671F\u521D\u6DE8\u8CC7\u7522\u6700\u5927\u4E00\u7B46", value: title(biggest), note: "\u6210\u4EA4\u984D\u4F54 " + percent(biggest.size) + "\uFF0C\u53EF\u6BD4\u8F03\u5206\u6279\u64CD\u4F5C\u5C0D\u55AE\u6B21\u98A8\u96AA\u7684\u5F71\u97FF\u3002" }] : [],
      { key: "cost", label: "\u6700\u9AD8\u55AE\u7B46\u8CBB\u7387", value: percent(largestFee.cost), note: Number(largestFee.cost) > 0 ? title(largestFee) : "\u6309\u5DF2\u767B\u8A18\u8CBB\u7528\u8A08\u7B97\uFF0C\u96F6\u503C\u53EF\u80FD\u5305\u62EC\u6F0F\u586B\u3002" },
      { key: "turnover", label: "\u4EA4\u6613\u983B\u7387", value: `\u4E03\u65E5\u5167\u53CD\u5411\u64CD\u4F5C ${reversals.length} \u7B46`, note: "\u53EA\u6BD4\u8F03\u672C\u6708\u540C\u4E00\u8CC7\u7522\u7684\u8DE8\u65E5\u8CB7\u8CE3\u3002\u5206\u6279\u8ABF\u5009\u4E5F\u53EF\u80FD\u51FA\u73FE\uFF0C\u4E0D\u80FD\u55AE\u6191\u6B21\u6578\u5224\u5B9A\u904E\u5EA6\u4EA4\u6613\u3002" },
      { key: "limits", label: "\u8FFD\u9AD8\u6216\u6025\u552E\u7DDA\u7D22", value: `\u504F\u96E2\u8A08\u5283\u50F9\u4F4D ${breaks.length} \u7B46\uFF0C\u6B20\u50F9\u4F4D ${rows.filter((r) => r.parts[4].points === null).length} \u7B46`, note: "\u53EA\u6838\u5C0D\u8CB7\u9AD8\u65BC\u4E0A\u9650\u6216\u8CE3\u4F4E\u65BC\u4E0B\u9650\uFF0C\u4E0D\u63A8\u65B7\u52D5\u6A5F\u6216\u60C5\u7DD2\u3002" },
      {
        key: "horizon",
        label: "\u9577\u671F\u7B56\u7565",
        value: `${long.length} \u7B46\u53EF\u6838\u5C0D\uFF0C\u5176\u4E2D ${long.filter((r) => !r.parts[2].points).length} \u7B46\u65B9\u5411\u8207\u9577\u671F\u8981\u6C42\u4E0D\u7B26`,
        note: "\u8CB7\u5165\u9808\u9054\u5230\u6700\u4F4E\u5E74\u56DE\u5831\uFF0C\u8CE3\u51FA\u5247\u6AA2\u67E5\u7E7C\u7E8C\u6301\u6709\u7684\u60C5\u5883\u56DE\u5831\u662F\u5426\u4E0D\u9AD8\u65BC\u8A72\u8981\u6C42\u3002\u6E1B\u5009\u907F\u96AA\u53EF\u6709\u5176\u4ED6\u8003\u616E\u3002"
      },
      {
        key: "rules",
        label: "\u8A55\u5206\u6E96\u5247",
        value: "\u53EA\u8861\u91CF\u4E8B\u524D\u5047\u8A2D\u8207\u57F7\u884C\u662F\u5426\u4E00\u81F4\uFF0C\u8207\u5F8C\u4F86\u5347\u8DCC\u5206\u958B\u3002",
        note: "\u516D\u9805\u6309\u6240\u5217\u6B0A\u91CD\u9054\u6A19\u5F97\u5206\u3002\u7D00\u5F8B\u6309\u7406\u7531\u53CA\u5931\u6548\u689D\u4EF6\u5404\u4F54\u4E94\u5206\u3002\u4F30\u503C\u8207\u60C5\u5883\u70BA\u500B\u4EBA\u5047\u8A2D\uFF0C\u4E0D\u8A08\u672A\u4F86\u80A1\u606F\u3001\u532F\u7387\u6216\u9000\u51FA\u8CBB\u7528\u3002\u98A8\u96AA\u50C5\u8861\u91CF\u55AE\u7B46\u898F\u6A21\uFF0C\u7D44\u5408\u7E3D\u98A8\u96AA\u898B\u7B2C\u516D\u5340\u3002"
      }
    );
  }
  const details = rows.map((r) => ({
    key: "decisionItem-" + r.index,
    title: title(r),
    lines: [{
      key: "score",
      label: "\u6C7A\u7B56\u8CEA\u7D20",
      value: r.total === null ? `\u8CC7\u6599\u4E0D\u8DB3\uFF08\u53EF\u8A55 ${r.parts.filter((p) => p.points !== null).length}\uFF0F6 \u9805\uFF09` : `${r.total}\uFF0F100 \u5206`,
      note: (r.reversal ? "\u4E03\u65E5\u5167\u66FE\u4F5C\u53CD\u5411\u4EA4\u6613\u3002" : "") + focus(r)
    }, ...r.parts.map((p, i) => ({ key: "part-" + i, label: criteria[i], value: p.points === null ? "\u672A\u80FD\u8A55\u5206" : `${p.points}\uFF0F${weights[i]} \u5206`, note: p.note }))]
  }));
  return [{ key: "decisionQuality", title: "\u7576\u6708\u4EA4\u6613\u6C7A\u7B56\u8CEA\u7D20\u8A55\u4F30", lines: summary }, ...details];
}
export {
  decisionSections
};
