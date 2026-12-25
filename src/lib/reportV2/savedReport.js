import { decimal, toFixedText } from "./decimal.js";
import { withholdFactors } from "./defence.js";
import { settleSavedRules } from "./ruleStatus.js";
const eachLine = (texts, clean) => Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text.split("\n").map(clean).join("\n")]));
const escape = (text) => text.replace(/\./g, "\\.");
function writtenForms(factor) {
  const exact = toFixedText(factor, 12);
  const [whole, fraction] = exact.split(".");
  return [...new Set([1, 2, 3, 4].flatMap((places) => [`${whole}.${fraction.slice(0, places)}`, toFixedText(factor, places)]))];
}
function readSavedReport(saved, savedTexts) {
  const rules = saved && settleSavedRules(saved);
  const facts = rules?.facts;
  const texts = !rules || facts === saved ? savedTexts : eachLine(savedTexts, rules.clean);
  const collateral = facts?.risk?.collateral;
  if (!facts?.risk || !collateral || collateral.status === "assessed") return { facts, texts };
  const forms = collateral.positions.flatMap((entry) => entry.healthFactor === null ? [] : writtenForms(decimal(entry.healthFactor)));
  const safeFacts = { ...facts, risk: { ...facts.risk, collateral: { ...collateral, positions: withholdFactors(collateral.positions, collateral.reasons) } } };
  if (!forms.length) return { facts: safeFacts, texts };
  const number = new RegExp(`(?<![0-9.,])(?:${forms.sort((left, right) => right.length - left.length).map(escape).join("|")})0*(?![0-9]|\\.[0-9])`, "g");
  const clean = (line) => /健康因子|清算/.test(line) ? line.replace(number, "\u672A\u80FD\u8A55\u4F30").replace("\u4F4E\u65BC 1 \u5373\u53EF\u88AB\u6E05\u7B97\uFF1B\u50F9\u683C\u53CA\u9580\u6ABB\u5176\u5F8C\u53EF\u8B8A\uFF0C\u4E26\u975E\u5B89\u5168\u4FDD\u8B49", "\u62B5\u62BC\u8CC7\u6599\u4E0D\u8DB3") : line;
  return { facts: safeFacts, texts: eachLine(texts, clean) };
}
export {
  readSavedReport
};
