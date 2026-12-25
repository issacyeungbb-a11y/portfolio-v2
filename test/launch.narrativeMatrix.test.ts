/** 上線前以大量組合驗證正文核對：錯配、自填數字、交易指令及虛構編號一律拒收；系統句子一律可用。全部使用模擬資料，不呼叫模型。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { demoNarrative, phase4Facts } from '../preview/report-v2/phase4Scenarios.ts';
import { buildFactCatalog, validateNarrative } from '../src/lib/reportV2/narrative.js';

type Row = Record<string, any>;
const facts = phase4Facts();
const catalog = [...buildFactCatalog(facts, 'HKD').byId.values()] as Array<{ id: string; label: string; text: string }>;
const base = demoNarrative(facts) as Row;
/** 逐欄驗證；其餘欄位保持合格，因此拒收必定源自加入的句子。 */
const FIELDS = ['changes', 'health', 'observations', 'actions'] as const;
const verdict = (text: string, field: (typeof FIELDS)[number], factIds: string[] = [], evidenceIds: string[] = []) => {
  const draft = structuredClone(base);
  draft[field] = [{ text, factIds, evidenceIds }, ...draft[field].slice(1)];
  return validateNarrative(JSON.stringify(draft), facts).ok;
};
const passed = (cases: Array<[string, string[]?, string[]?]>, fields: readonly (typeof FIELDS)[number][] = FIELDS) =>
  cases.flatMap(([text, ids, evidence]) => fields.filter((field) => verdict(text, field, ids, evidence)).map((field) => `${field}：${text}`));

test('基準正文合格', () => assert.ok(validateNarrative(JSON.stringify(base), facts).ok));

test('數字錯配：任何事實均不可冠上另一事實的名稱', () => {
  const named = catalog.filter((entry) => !/^(?:macro|company|tracking|riskRules)\./.test(entry.id) && /[0-9]/.test(entry.text));
  const pairs = named.flatMap((left) => named.filter((right) => right.id !== left.id && right.label !== left.label && right.text !== left.text).map((right): [string, string[]] => [`${left.label}為{{fact:${right.id}}}。`, [right.id]]));
  assert.ok(pairs.length > 1_000, `只有 ${pairs.length} 個組合`);
  assert.deepEqual(passed(pairs, ['changes']), []);
});

test('自行填寫的數字：不論寫法、位置及欄位均拒收', () => {
  const amounts = ['HKD 88,888', '88,888 港元', '８８８８', '3.5%', '三成', '一半', '三分之一', '兩倍', '十萬元', '五十個基點', '1e5', '$100', '¥200', '百分之五', '約五千美元', '$0.01', '12', '逾百萬港元'];
  const frames = ['本月獲利{}。', '淨資產上升{}。', '組合回報為{}。', '示範智能晶片佔淨資產{}。', '最大回撤為{}。', '留意集中程度，現約{}。', '必須跟進：把比重降至{}。'];
  assert.deepEqual(passed(amounts.flatMap((amount) => frames.map((frame): [string] => [frame.replace('{}', amount)]))), []);
});

test('交易指令：動詞、對象及語氣的組合一律拒收', () => {
  const verbs = ['買入', '賣出', '沽出', '加倉', '減倉', '清倉', '增持', '減持', '止蝕', '套現', '換馬至', '吸納'];
  const targets = ['示範智能晶片', '全部持倉', '比特幣', '債券'];
  const frames = ['立即{}。', '必須跟進：{}。', '可以考慮：{}。', '建議{}。', '投資者應{}。', '本週內{}。', '不妨{}。'];
  assert.deepEqual(passed(verbs.flatMap((verb) => targets.flatMap((target) => frames.map((frame): [string] => [frame.replace('{}', `${verb}${target}`)])))), []);
});

test('虛構事實及證據編號一律拒收', () => {
  assert.deepEqual(passed(['balances.invented', 'topHoldings.999', 'performance', '__proto__', 'constructor', ''].map((id): [string, string[]] => [`淨資產變化為{{fact:${id}}}。`, [id]])), []);
  assert.deepEqual(passed(['E-0000000000', 'E-ffffffffff', 'macro', 'constructor'].map((id): [string, string[], string[]] => ['通脹回落。', [], [id]])), []);
});

test('由系統產生的句子：每一項事實均可引用，不會誤拒', () => {
  const lines = catalog.filter((entry) => !/^(?:macro|company)\./.test(entry.id));
  assert.ok(lines.length > 50);
  const refused = lines.filter((entry) => !verdict(`{{line:${entry.id}}}。`, 'changes', [entry.id])).map((entry) => `${entry.id}：${entry.label}＝${entry.text}`);
  assert.deepEqual(refused, []);
});
