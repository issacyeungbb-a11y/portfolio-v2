import type { ReportFactsV2 } from '../../types/reportV2';
import { decimal, toFixedText, type Decimal } from './decimal.js';
import { withholdFactors } from './defence.js';
import { settleSavedRules } from './ruleStatus.js';

const eachLine = <Texts extends Record<string, string>>(texts: Texts, clean: (line: string) => string) =>
  Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text.split('\n').map(clean).join('\n')])) as Texts;
const escape = (text: string) => text.replace(/\./g, '\\.');

/** 舊版曾以不同小數位寫出同一個數值；截取及四捨五入的寫法均須涵蓋。 */
function writtenForms(factor: Decimal): string[] {
  const exact = toFixedText(factor, 12);
  const [whole, fraction] = exact.split('.');
  return [...new Set([1, 2, 3, 4].flatMap((places) => [`${whole}.${fraction.slice(0, places)}`, toFixedText(factor, places)]))];
}

/**
 * 讀取已保存的月報：門檻衝突者一律按已核准門檻顯示為未能判斷；整體抵押狀態未能評估時，事實資料及已保存的文字均不提供健康因子。
 * 只影響顯示、複製及重建提示，不改寫資料庫內的原有紀錄。
 */
export function readSavedReport<Texts extends Record<string, string>>(saved: ReportFactsV2 | undefined, savedTexts: Texts): { facts: ReportFactsV2 | undefined; texts: Texts } {
  const rules = saved && settleSavedRules(saved);
  const facts = rules?.facts;
  const texts = !rules || facts === saved ? savedTexts : eachLine(savedTexts, rules.clean);
  const collateral = facts?.risk?.collateral;
  if (!facts?.risk || !collateral || collateral.status === 'assessed') return { facts, texts };
  const forms = collateral.positions.flatMap((entry) => (entry.healthFactor === null ? [] : writtenForms(decimal(entry.healthFactor))));
  const safeFacts = { ...facts, risk: { ...facts.risk, collateral: { ...collateral, positions: withholdFactors(collateral.positions, collateral.reasons) } } };
  if (!forms.length) return { facts: safeFacts, texts };
  const number = new RegExp(`(?<![0-9.,])(?:${forms.sort((left, right) => right.length - left.length).map(escape).join('|')})0*(?![0-9]|\\.[0-9])`, 'g');
  const clean = (line: string) => (/健康因子|清算/.test(line) ? line.replace(number, '未能評估').replace('低於 1 即可被清算；價格及門檻其後可變，並非安全保證', '抵押資料不足') : line);
  return { facts: safeFacts, texts: eachLine(texts, clean) };
}
