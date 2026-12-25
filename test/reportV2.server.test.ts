/** 伺服器部分的離線測試：開關、提示詞界線、外部搜尋內容、版本及資料收集。資料庫為記憶體替身。 */
import { withoutQueryTime } from '../scripts/reportV2TestClock.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import { caseA, caseAUnverified, incompleteScenario, listed, normalScenario } from '../preview/report-v2/scenarios.ts';
import { getMonthlyFlowReviewView, isReportV2Enabled, parseMonth, toSnapshotInput, updateMonthlyReview } from '../server/monthlyReportV2.ts';
import { buildDataOnlyReport, buildMonthlyQuestionV2, buildSearchTargets, runMonthlyReportV2 } from '../server/monthlyReportV2Generate.ts';
import { getSearchSummaryPrompt } from '../server/scheduledAnalysis.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { buildFlowCapture, buildHoldingCaptureFields } from '../src/lib/reportV2/captureFields.ts';

type Row = Record<string, unknown>;
type Filter = [field: string | null, operator: string, value: string];

function memoryDb(seed: Record<string, Row>) {
  const data = new Map(Object.entries(seed));
  const document = (path: string): any => ({
    path, id: path.split('/').at(-1), collection: (name: string) => collection(`${path}/${name}`),
    get: async () => ({ exists: data.has(path), id: path.split('/').at(-1), data: () => data.get(path) }),
  });
  const collection = (path: string, filters: Filter[] = []): any => ({
    doc: (id: string) => document(`${path}/${id}`),
    where: (field: unknown, operator: string, value: string) => collection(path, [...filters, [typeof field === 'string' ? field : null, operator, value]]),
    get: async () => ({
      docs: [...data.entries()].filter(([key]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes('/'))
        .map(([key, value]) => ({ id: key.slice(path.length + 1), data: () => value }))
        .filter((entry) => filters.every(([field, operator, value]) => {
          const actual = String(field === null ? entry.id : entry.data()[field]);
          return operator === '>=' ? actual >= value : operator === '<=' ? actual <= value : operator === '<' ? actual < value : actual === value;
        })),
    }),
  });
  const db = {
    collection,
    runTransaction: async (run: (transaction: unknown) => Promise<unknown>) => run({
      get: (reference: { get: () => Promise<unknown> }) => reference.get(),
      set: (reference: { path: string }, value: Row) => { data.set(reference.path, value); },
      create: (reference: { path: string }, value: Row) => { assert.equal(data.has(reference.path), false, '不可覆蓋既有文件'); data.set(reference.path, value); },
    }),
  };
  return { db: db as unknown as Firestore, data };
}

const APP = 'portfolio/app';
const now = () => Date.parse('2026-12-02T02:00:00Z');
const row = (symbol: string, accountSource: string, quantity: number, currentPrice: number, averageCost: number) =>
  ({ assetId: symbol, symbol, name: `示範${symbol}`, assetType: 'stock', accountSource, currency: 'HKD', quantity, currentPrice, averageCost, marketValueHKD: quantity * currentPrice });
const daily = (date: string, price: number) => ({
  date, capturedAt: `${date}T06:00:05+08:00`, totalValueHKD: 777 * price, netExternalFlowHKD: 0, coveragePct: 100, fxRatesUsed: { HKD: 1, USD: 7.8, JPY: 0.052 },
  holdings: [row('DEMO-SECRET', 'Futu', 777, price, 54.321)],
});
const seed = (): Record<string, Row> => ({
  [`${APP}/portfolioSnapshots/daily-2026-11-01`]: daily('2026-11-01', 100),
  [`${APP}/portfolioSnapshots/daily-2026-12-01`]: daily('2026-12-01', 110),
  [`${APP}/accountCashFlows/private-ledger-id`]: { accountSource: 'Futu', type: 'deposit', amount: 1_234.56, currency: 'HKD', date: '2026-11-15', note: '私人備註內容' },
  [`${APP}/analysisSessions/monthly-2026-11`]: { result: '舊版月報' },
});

test('開關預設關閉，只有明確設定為 true 才啟用', () => {
  const old = process.env.REPORT_V2_ENABLED;
  try {
    for (const [value, expected] of [[undefined, false], ['', false], ['false', false], ['1', false], ['true', true]] as const) {
      if (value === undefined) delete process.env.REPORT_V2_ENABLED; else process.env.REPORT_V2_ENABLED = value;
      assert.equal(isReportV2Enabled(), expected);
    }
  } finally {
    if (old === undefined) delete process.env.REPORT_V2_ENABLED; else process.env.REPORT_V2_ENABLED = old;
  }
});

test('沒有指定月份時取上一完整自然月；只接受已完結月份', () => {
  for (const value of ['2026-11', undefined, null, '']) assert.equal(parseMonth(value, now()), '2026-11');
  for (const value of ['2026-12', '2027-01', '2026-13', '2026-1', 202611, '2026-11/../x']) assert.throws(() => parseMonth(value, now()), undefined, String(value));
});

test('原始快照：缺價、缺數量及缺匯率保留為空值，不補零、不補今天數字', () => {
  const input = toSnapshotInput({ id: 'daily-2026-11-01', date: '2026-11-01', holdings: [{ symbol: 'X', assetType: 'stock', currency: 'USD', currentPrice: null }] });
  assert.deepEqual([input.valuationAt, input.fxRates, input.holdings[0].quantity, input.holdings[0].price, input.holdings[0].marketValueHKD], [null, null, null, null, null]);
});

test('提示詞：未核實時禁止損益，已核實時要求標明口徑，沒有外部資料時停用歸因', () => {
  const none = { summary: '', available: false };
  const unverified = buildMonthlyQuestionV2(buildMonthlyFactsV2(caseAUnverified()), none);
  assert.match(unverified, /不可寫出任何損益金額或回報率/);
  assert.match(unverified, /不可作宏觀或市場歸因/);
  const verified = buildMonthlyQuestionV2(buildMonthlyFactsV2(caseA()), { summary: '示範背景', available: true });
  assert.match(verified, /投資損益只可引用系統列出的數字/);
  assert.match(verified, /示範背景/);
  for (const text of [unverified, verified]) {
    for (const heading of ['本月一句總結', '本月資產變化摘要', '組合健康檢查', '三個重點觀察', '下月行動建議']) assert.ok(text.includes(`【${heading}】`));
  }
});

test('只有數據的月報包含五段標題，不含判讀', () => {
  for (const input of [normalScenario(), incompleteScenario()]) {
    const text = buildDataOnlyReport(buildMonthlyFactsV2(input));
    assert.equal(text.match(/^【/gm)?.length, 5);
    assert.match(text, /只列出系統計算結果/);
  }
});

test('外部搜尋：實際送出的文字只有部分已核實的公開代號，不含名稱、數量、價格、帳戶、現金及加密貨幣', () => {
  const facts = buildMonthlyFactsV2(normalScenario());
  const listings = facts.holdings.map((holding) => ({ symbol: holding.ticker, assetType: holding.assetType, currency: holding.currency, ...listed(holding.ticker) }));
  const targets = buildSearchTargets(facts, listings);
  assert.ok(targets.every((entry) => entry.quantity === 0 && entry.currentPrice === 0 && !('accountSource' in entry)));
  const prompt = getSearchSummaryPrompt({ assets: targets, mode: 'monthly' });
  const names = facts.holdings.map((holding) => holding.ticker);
  const sent = names.filter((name) => prompt.includes(name));
  // 第二次驗收收緊：上限只按四隻證券的一半計算，由三隻改為兩隻；現金及加密貨幣不可提高上限。
  assert.deepEqual(sent.sort(), ['DEMO-ETF', 'DEMO-HK']);
  assert.ok(sent.every((name) => !['DEMO-COIN', 'CASH-HKD'].includes(name)));
  // 除代號及名稱一行外，其餘文字與沒有任何持倉時完全相同，因此不可能帶有數量、價格或金額。
  const codes = targets.map((entry) => entry.symbol).join('、');
  const blank = getSearchSummaryPrompt({ assets: [], mode: 'monthly' });
  assert.equal(getSearchSummaryPrompt({ assets: buildSearchTargets(facts), mode: 'monthly' }), blank, '沒有核實證據時只查大市');
  const lines = (text: string) => text.split('\n').filter((line) => !/^(主要股票|組合資產類別)/.test(line));
  assert.deepEqual(lines(prompt), lines(blank));
  assert.ok(prompt.includes(`主要股票 / ETF 代碼：${codes}\n`));
  assert.doesNotMatch(prompt, /Futu|IB|Other|借貸|透支/);
});

test('生成流程：外部搜尋不收流水、帳戶、成本及備註；舊版保留；相同資料不重複生成', async () => {
  const { db, data } = memoryDb(seed());
  const legacy = structuredClone(data.get(`${APP}/analysisSessions/monthly-2026-11`));
  let searched = '';
  let deadline: unknown;
  let calls = 0;
  const dependencies = {
    db, now, readPromptSettings: async () => ({ asset_analysis: '', general_question: '', asset_report: '' }),
    // 截止時間是毫秒整數，其中的數字可能與私人數量相同，須另行逐值核對。
    search: async (params: Row) => { const { deadline: until, ...rest } = params; deadline = until; searched = JSON.stringify(rest); return { summary: '示範背景' }; },
    analyze: async (input: Row) => { calls += 1; return { ...input, provider: 'anthropic', model: 'demo', answer: '【本月一句總結】示範', generatedAt: '2026-12-02T02:01:00.000Z' }; },
  } as unknown as Parameters<typeof runMonthlyReportV2>[2];
  const first = await runMonthlyReportV2('2026-11', 'job-1', dependencies);
  assert.equal(first.sessionDocId, 'monthly-2026-11-r0001');
  assert.deepEqual([deadline, searched], [undefined, '']);
  for (const secret of ['1234.56', 'private-ledger-id', '私人備註內容', 'Futu', '54.321', '777', '110']) assert.ok(!searched.includes(secret), `搜尋參數含有 ${secret}`);
  assert.equal((await runMonthlyReportV2('2026-11', 'job-2', dependencies)).created, false);
  assert.equal(calls, 1);
  assert.deepEqual(data.get(`${APP}/analysisSessions/monthly-2026-11`), legacy);

  // 逐一確認帳戶後，資料版本改變，另建新版本。
  const view = await getMonthlyFlowReviewView('2026-11', { db, now });
  await updateMonthlyReview('2026-11', { action: 'confirm', accountSource: 'Futu', digest: view.facts.flows.digestByAccount.Futu }, 0, { db, now });
  const second = await runMonthlyReportV2('2026-11', 'job-3', dependencies);
  assert.equal(second.sessionDocId, 'monthly-2026-11-r0002');
  const saved = data.get(`${APP}/analysisSessions/${second.sessionDocId}`) as any;
  assert.equal(saved.reportFactsPayload.v2.performance.investmentResultHKD, '6535.44');
  assert.match((data.get(`${APP}/analysisSessions/${first.sessionDocId}`) as any).result, /投資損益未能核實/);
});

test('向前改善：已知為零與未能取得分開記錄，未分類或缺匯率不當作零', () => {
  const rates = { HKD: 1, USD: 7.8 };
  const capture = (records: Parameters<typeof buildFlowCapture>[1]) => {
    const { status, netExternalFlowHKD, recordCount } = buildFlowCapture('2026-11-15', records, rates);
    return [status, netExternalFlowHKD, recordCount];
  };
  assert.deepEqual(capture([]), ['ledger_recorded', 0, 0]);
  assert.deepEqual(capture(null), ['unavailable', null, 0]);
  assert.deepEqual(capture([{ id: 'a', type: 'deposit', amount: 100, currency: 'USD' }, { id: 'b', type: 'withdrawal', amount: 80, currency: 'HKD' }]), ['ledger_recorded', 700, 2]);
  assert.deepEqual(capture([{ id: 'a', type: 'deposit', amount: 100, currency: 'JPY' }]), ['unavailable', null, 1]);
  assert.deepEqual(capture([{ id: 'a', type: 'adjustment', amount: 100, currency: 'HKD' }]), ['unavailable', null, 1]);
  assert.deepEqual(capture([{ id: 'a', type: 'deposit', amount: 100, currency: 'HKD', classification: 'internal_transfer' }]), ['ledger_recorded', 0, 1]);
  assert.deepEqual(buildHoldingCaptureFields({ symbol: 'CRYPTO-DEBT' }), { quoteAsOf: null, isLiability: true });
});

test('私隱比對：只略過本次查詢的時間戳；同樣的數字在其他位置、其他時間仍會被發現', () => {
  const startedAt = Date.now();
  const stamp = new Date().toISOString();
  assert.equal(withoutQueryTime(`時間 ${stamp}`, startedAt), '時間 （查詢時間）');
  for (const text of ['持有 321 股', '2020-01-01T00:00:00.321Z', '2099-01-01T00:00:00.321Z', '1796177070321']) assert.equal(withoutQueryTime(text, startedAt), text);
});
