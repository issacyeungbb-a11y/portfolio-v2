import assert from 'node:assert/strict';
import test from 'node:test';
import { caseC, trade } from '../preview/report-v2/phase2Scenarios.ts';
import { researchRecord } from '../preview/report-v2/phase4Scenarios.ts';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.ts';
import { attachPhase4, EMPTY_RESEARCH_SETTINGS } from '../src/lib/reportV2/phase4.ts';
import { changeDecisions } from '../src/lib/reportV2/settings.ts';
import { parseDecisionPlan } from '../src/lib/reportV2/decisionPlan.ts';
import { assessDecisions, qualityPrompt, splitReview } from '../src/lib/reportV2/decisionQuality.ts';
import { buildReportLayout, buildCopyTextV2 } from '../src/lib/reportV2/layout.ts';
import { buildModelFacts } from '../server/modelFacts.js';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import type { ResearchRecord } from '../src/types/reportV2Phase4.ts';
import type { DecisionPlan, TradeInput } from '../src/types/reportV2Phase2.ts';

const plan: DecisionPlan = { currency: 'HKD', metric: '私人指標', actual: '20', required: '15', comparison: 'gte',
  fair: '90', years: '3', future: '140', hurdle: '12', maxPercent: '20', limit: '80' };
function make(t = caseC().trades![0], assessment = plan, time = '2026-11-09T09:00:00+08:00') {
  const s = changeDecisions({ version: 0, plans: [], rationales: [], switchLinks: [] }, { action: 'plan-add', ticker: t.ticker,
    side: t.side, reason: '私人理由', invalidation: '私人反證', assessment }, [], Date.parse(time));
  return changeDecisions(s, { action: 'rationale-set', tradeId: t.id, planId: s.plans[0].id }, [t], Date.parse('2026-12-01T00:00:00Z')).rationales[0];
}
function run(trades: TradeInput[] = caseC().trades!, rationales = [make()], records: ResearchRecord[] = []) {
  return attachPhase4(buildMonthlyFactsV2({ ...caseC(), trades, rationales }),
    { settings: { ...EMPTY_RESEARCH_SETTINGS, records }, previous: null, raw: [], attempts: [] });
}
const quality = (facts = run()) => facts.decisions!.quality!;

test('成交未滿三十日已有六項事前評分，後續升跌完全獨立', () => {
  const facts = run(), q = quality(facts), row = q.rows[0];
  assert.equal(row.total, 100);
  assert.deepEqual(row.parts.map(p => p.points), [25, 20, 20, 15, 10, 10]);
  assert.equal(row.size, '0.2');
  assert.equal(row.cost, '0.005');
  assert.match(row.parts[1].note, /80\.4/);
  assert.equal(facts.decisions!.trades[0].results[0].status, 'tracking');
  facts.decisions!.trades[0].results[0].effectHKD = '-100000';
  assert.deepEqual(assessDecisions(facts, []), q);
});
test('賣出按相反方向判斷長期情境、扣費所得及最低價位', () => {
  const t = trade('exit', 'sell', 2, 100, '2026-11-12', { fees: 2 });
  const ok = make(t, { ...plan, future: '105', fair: '99', limit: '100' });
  assert.equal(quality(run([t], [ok])).rows[0].total, 100);
  const bad = make(t, { ...plan, comparison: 'lte', future: '200', fair: '100', limit: '101', maxPercent: '9' });
  assert.deepEqual(quality(run([t], [bad])).rows[0].parts.map(p => p.points), [0, 0, 0, 0, 0, 10]);
});
test('事後補記、時間不明、幣別錯配及沒有計劃都不會補成滿分或零分', () => {
  const t = caseC().trades![0];
  for (const f of [run([t], []), run([t], [make(t, plan, t.executedAt!)]),
    run([{ ...t, executedAt: null }], [make(t, plan, t.executedAt!)]), run([t], [{ ...make(t), assessment:{...plan, currency:'USD'} }])]) {
    assert.equal(quality(f).rows[0].total, null);
    assert.equal(quality(f).rows[0].parts[2].points, null);
  }
});
test('無法核實的費用、重複成交、其他月份及截止後不參加評分', () => {
  const t = caseC().trades![0];
  const q = quality(run([t, { ...t, id: 'copy', eventId: 'copy' }, trade('old','buy',1,2,'2026-10-05'),
    trade('late','sell',1,2,'2026-12-02'), trade('missing','buy',1,2,'2026-11-20',{fees:null})], []));
  assert.equal(q.invalid, 3);
  assert.equal(q.rows.length, 0);
});
test('七日內的反向操作是提示，不推斷動機，不改變既有分數', () => {
  const q = quality(run([...caseC().trades!, trade('reverse','sell',1,3,'2026-11-17')]));
  assert.deepEqual(q.rows.map(r => [r.total,r.reversal]), [[null,true],[100,false]]);
});
test('研究必須在成交前已公布及登記，不能拿事後資料補足舊決策', () => {
  const prior = researchRecord('DEMO-A', { currency: 'HKD', recordedAt: '2026-11-07T00:00:00Z' });
  const parts = (r: ResearchRecord) => quality(run(undefined, [], [r])).rows[0].parts;
  assert.equal(parts(prior)[0].points,25);
  assert.equal(parts({ ...prior, recordedAt: '2026-11-20T00:00:00Z' })[0].points, null);
  assert.equal(parts({ ...prior, report: { ...prior.report, publishedAt:'2026-11-13' } })[0].points, null);
});
test('輸入檢查拒絕無效假設，能保留合法的零值及負增長', () => {
  for (const bad of [{limit:'-1'}, {maxPercent:'101'}, {metric:' '}, {actual:'NaN'}, {years:'2'}, {currency:''}, {hurdle:'-100'}])
    assert.throws(() => parseDecisionPlan({...plan,...bad}));
  assert.equal(parseDecisionPlan({ ...plan, actual:'0', hurdle:'-1' })?.actual,'0');
  assert.equal(parseDecisionPlan({currency:'', comparison:'gte', years:'3'}),null);
});
test('第八區及複製文字一致，歷史資料不被重寫', () => {
  const f = run();
  for (const c of ['HKD','USD','JPY'] as const) {
    const layout = buildReportLayout(f,'',c);
    assert.equal(layout.blocks.length,12);
    assert.deepEqual(layout.blocks.filter(b=>b.sections.some(s=>s.key.startsWith('decisionItem'))).map(b=>b.number),['08']);
    assert.match(buildCopyTextV2(f,'',c), /100／100 分/);
  }
  delete f.decisions!.quality;
  assert.doesNotMatch(buildCopyTextV2(f,'','HKD'),/當月交易決策質素/);
});
test('模型只見匿名選項，越界選項、交易指令及多餘結果一律不採用', () => {
  const f = run(), q=quality(f);
  const view = buildModelFacts(f,[]).facts;
  assert.equal(view.decisions?.quality,undefined);
  assert.equal(view.decisions?.trades[0].basis,undefined);
  assert.doesNotMatch(JSON.stringify(view)+qualityPrompt(q),/私人指標|私人理由|私人反證/);
  assert.doesNotMatch(qualityPrompt(q),/DEMO-A|HKD|demo-c-buy/);
  assert.deepEqual(splitReview('{"review":[2],"a":1}',q),{body:'{"a":1}',choices:[2]});
  for(const review of [[6],[-1],['買入'],[0,1],null]) assert.equal(splitReview(JSON.stringify({review}),q).choices,undefined);
});
test('隔離生成、正文核對、保存與重讀使用同一套評估，沒有額外模型請求', async () => {
  const path='portfolio/app/', date='2026-11-12';
  const daily = (day:string)=>({date:day,capturedAt:day+'T06:00:00+08:00',fxRatesUsed:{HKD:1,USD:7.8},holdings:[
    {assetId:'cash',assetType:'cash',symbol:'HKD',name:'示範現金',currency:'HKD',quantity:1,currentPrice:2000,accountSource:'Futu'}]});
  const db = memoryDb({
    [path+'portfolioSnapshots/daily-2026-11-01']:daily('2026-11-01'),
    [path+'portfolioSnapshots/daily-2026-12-01']:daily('2026-12-01'),
    [path+'portfolioSnapshots/daily-'+date]:daily(date),
    [path+'assetTransactions/demo-c-buy']:{date,symbol:'DEMO-A',assetName:'示範甲',assetType:'stock',accountSource:'Futu',transactionType:'buy',quantity:5,price:80,fees:2,currency:'HKD',recordType:'trade'},
    [path+'analysisSettings/report-v2-decisions']:{version:1,rationales:[make()]},
  });
  let calls=0;
  const item=(text:string,factIds:string[]=[])=>({text,factIds,evidenceIds:[]});
  const answer=JSON.stringify({summary:[item('流水未核實，暫不判斷盈虧。')],changes:[item('淨資產變化為 {{fact:balances.assetChange}}，包含出入金。',['balances.assetChange'])],
    health:[item('留意集中程度。')],observations:[],actions:[item('必須跟進：確認各帳戶流水。')],review:[2]});
  const result=await runMonthlyReportV2('2026-11','isolated-quality',{
    db:db.db,now:()=>Date.parse('2026-12-02T02:00:00Z'),readPromptSettings:async()=>({asset_analysis:'',general_question:'',asset_report:''}),
    analyze:async (request:any)=>{calls++;assert.match(request.analysisQuestion,/匿名次序/);assert.doesNotMatch(request.analysisQuestion,/私人指標|私人理由|私人反證/);
      return {...request,provider:'anthropic',model:'demo',answer,generatedAt:'2026-12-02T02:01:00Z'};},
  });
  const saved=(db.data.get(path+'analysisSessions/'+result.sessionDocId) as any).reportFactsPayload.v2;
  assert.equal(calls,1);
  assert.equal(saved.decisions.quality.rows[0].prompt,2);
  assert.match(buildCopyTextV2(saved,'','HKD'), /人工智能選出的覆核問題/);
});

test('兩筆可比較時列出最高與最低分，欠資料時取消排名', () => {
  const sale = trade('second', 'sell', 2, 100, '2026-11-19');
  const trades = [...caseC().trades!, sale];
  const facts = run(trades, [make(), make(sale, { ...plan, limit: '110', future: '200' })]);
  const lines = (f: typeof facts) => buildReportLayout(f, '', 'HKD').blocks[7].sections[0].lines;
  assert.match(lines(facts).find(l => l.key === 'best')!.value, /買入.*100 分/);
  assert.match(lines(facts).find(l => l.key === 'review')!.value, /賣出.*70 分/);
  assert.match(lines(run(trades)).find(l => l.key === 'best')!.value, /不排名/);
});

test('成交日期以香港時間計算，隔月成交不會誤算在本月', () => {
  const out = trade('out','buy',1,1,'2026-11-30',{executedAt:'2026-11-30T22:00:00Z'});
  const inside = trade('in','buy',1,1,'2026-10-31',{executedAt:'2026-10-31T17:00:00Z'});
  const f = run([inside, out], []);
  assert.deepEqual(quality(f).rows.map(row => f.decisions!.trades[row.index].basis!.day), ['2026-11-01']);
});

test('連結時拒絕幣別錯配，缺少事前失效條件只得一半紀律分', () => {
  const t = caseC().trades![0];
  assert.throws(()=>make(t, {...plan, currency:'USD'}), /幣別/);
  const r = make(t);
  delete r.invalidation;
  assert.equal(quality(run([t],[r])).rows[0].total,95);
});
