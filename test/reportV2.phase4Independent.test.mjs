// 月報第四階段獨立複驗。基準 b9199c63411c60924892b8ac1f08ea13bfb9db17。只用虛構資料。
// 整份原樣存為 test/reportV2.phase4Independent.test.mjs。於獨立複本的專案根目錄使用 Node.js 24 執行
// npm run gen:shared-js
// node --test test/reportV2.phase4Independent.test.mjs
// 先重現再修正。01 至 08 是反例，09 至 16 保留對照。不要以停用功能或針對示範句作特判來通過。
// 01 月初也不可將無逐項日期及來源的摘要送往模型。02 比較實際時刻，並保留原始時間。
// 03 至 07 須拒絕錯配的事實與證據、無據事件或採納宣稱及交易指令。第二次仍錯則退回數據版。
// 08 延遲工作回來時不可將舊資料升為最新版。保留已保存的歷史，避免錯殺真正的再次變更。
// 建議用結構化欄位限定數值用途、證據類別及可用狀態，再由系統產生句子。要套用於主要及後備模型。
// 保存時重新核對本次輸入及原先最新版本。資料有變則重新讀取或停止舊工作，不能只按完成次序決定最新報告。
// 如原本測試與收緊規則衝突，單列受影響的原句及理由，不得自行放寬。所有檢查通過後停下待驗收。
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from '../scripts/reportV2MemoryDb.ts';
import { demoResearch, phase4Facts, macro } from '../preview/report-v2/phase4Scenarios.ts';
import { getMonthlyFlowReviewView, updateMonthlyReview, withPhase4 } from '../server/monthlyReportV2.js';
import { runMonthlyReportV2 } from '../server/monthlyReportV2Generate.js';
import { EvidenceSourceError } from '../server/reportV2Evidence.js';
import { classifyEvidence } from '../src/lib/reportV2/evidence.js';

delete process.env.REPORT_V2_MARKET_DATA;
globalThis.fetch=async()=>{throw new Error("獨立驗收禁止對外連線")};
const month='2026-11', root='portfolio/app', clock=()=>Date.parse('2026-12-21T02:00:00Z');
const first=Date.parse('2026-11-01T00:00:00+08:00'), end=Date.parse('2026-12-01T00:00:00+08:00');
const line=(text,factIds=[],evidenceIds=[])=>({text,factIds,evidenceIds});
const valid=()=>({
  summary:[line('本月投資損益為 {{fact:performance.investmentResult}}。',['performance.investmentResult'])],
  changes:[line('期末淨資產為 {{fact:balances.closingNet}}。',['balances.closingNet'])],
  health:[line('留意集中風險。')],observations:[],actions:[line('必須跟進：覆核資料。')]
});
const source=(role,collect)=>({role,collect,scopes:['fx_flows'],name:'模擬'+role});
const fx=macro('fx_flows','美元兌港元匯率','2026-11-10T12:00:00+08:00','7.79',{unit:'港元'});
function book(date,price){
  const entry=(symbol,assetType,currency,quantity,currentPrice)=>({assetId:symbol,symbol,name:symbol,assetType,currency,quantity,currentPrice,accountSource:'Futu',averageCost:1});
  return {date,capturedAt:date+'T06:00:05+08:00',fxRatesUsed:{HKD:1,USD:7.8,JPY:0.052},
    holdings:[entry('DEMO','stock','USD',100,price),entry('CASH','cash','HKD',1,100000)]};
}
const rule={ruleId:'ai-limit',version:1,metric:{kind:'theme',themes:['ai']},denominator:'net_assets',comparator:'>',threshold:'0.4',release:'回落',reason:'模擬',effectiveFrom:'2026-10-01',recordedAt:'2026-09-30T00:00:00Z',confirmed:true};
const policy=root+'/analysisSettings/report-v2-risk';
async function make(answer=valid,now=clock) {
  const {db,data}=memoryDb({
    [root+'/portfolioSnapshots/daily-2026-11-01']:book('2026-11-01',70),
    [root+'/portfolioSnapshots/daily-2026-12-01']:book('2026-12-01',80),
    [policy]:{version:1,rules:[structuredClone(rule)]}
  });
  const view=()=>getMonthlyFlowReviewView(month,{db,now});
  async function confirm(){
    let v=await view();
    for(const accountSource of v.facts.flows.requiredAccounts){
      v=await updateMonthlyReview(month,{action:'confirm',accountSource,digest:v.facts.flows.digestByAccount[accountSource]},v.review.version,{db,now});
    }
  }
  await confirm();
const calls=[];
  const deps={db,now,evidenceSources:[source('primary',async()=>[fx])],
    readPromptSettings:async()=>({asset_analysis:'',general_question:'',asset_report:''}),
    search:async()=>({summary:''}),
    analyze:async request=>{
      const n=calls.push(request);
      const f=await withPhase4((await view()).facts,db);
      const body=await answer(f,n);
      return {...request,provider:'anthropic',model:'mock',generatedAt:new Date(now()).toISOString(),answer:JSON.stringify(body)};
    }};
  const run=(id='one')=>runMonthlyReportV2(month,id,deps);
  const reports=()=>[...data.entries()].filter(([key])=>key.startsWith(root+'/analysisSessions/monthly-'+month+'-r')).sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>v.reportFactsPayload.v2);
  const deposit=async()=>{data.set(root+'/accountCashFlows/late',{accountSource:'Futu',type:'deposit',amount:3000,currency:'HKD',date:'2026-11-25'});await confirm()};
  return {data,deps,calls,run,reports,deposit,view};
}

test('01 十二月二日生成十一月報告，預設關閉宏觀連線',async()=>{
  const old=process.env.REPORT_V2_MACRO_EVIDENCE;
  delete process.env.REPORT_V2_MACRO_EVIDENCE;
  try{
    const q=await make(valid,()=>Date.parse('2026-12-02T10:00:00+08:00'));
    delete q.deps.evidenceSources;
    let count=0;
    q.deps.search=async()=>{count++;return {summary:'十二月新增消息月外樣本'}};
    await q.run();
    assert.ok(q.calls.length);
    assert.deepEqual([count,q.calls.some(r=>r.analysisQuestion.includes('月外樣本'))],[0,false]);
  }finally{if(old===undefined)delete process.env.REPORT_V2_MACRO_EVIDENCE;else process.env.REPORT_V2_MACRO_EVIDENCE=old}
});
test('02 研究選最新財報，香港十三時比世界時八時早三小時',()=>{
  const s=demoResearch(), a=s.records[0];
  s.records=['2026-11-10T13:00:00+08:00','2026-11-10T08:00:00Z'].map((publishedAt,i)=>({...a,id:'a'+i,report:{...a.report,period:'P'+i,publishedAt}}));
  for(const records of [s.records,[...s.records].reverse()]){
    const r=phase4Facts({settings:{...s,records}}).research.opportunities.find(x=>x.ticker===a.ticker);
    assert.equal(r?.record.id,'a1');
  }
});
const bad=[
  ['03 將盈利當作入金',()=>line('本月淨入金為 {{fact:performance.investmentResult}}。',['performance.investmentResult'])],
  ['04 公司事件欠證據',()=>line('公司剛公佈業績，盈利大幅上升。')],
  ['05 匯率證據不能證明央行加息',f=>line('聯儲局宣佈加息，令成長股估值下跌。',[],[f.evidence.items.find(x=>x.scope==='fx_flows').id])],
  ['06 沒有用戶確認卻宣稱採納',()=>line('本月已經採納建議。')],
  ['07 明確交易指令',()=>line('請於明早全數沽清持倉。')]
];
async function reject(item){
  const q=await make(f=>({...valid(),summary:[item(f)]}));
  await q.run();
  const [f]=q.reports();
  assert.deepEqual([f.flows.calendarNetExternalHKD,f.performance.investmentResultHKD],['0','7800']);
  assert.deepEqual([q.calls.length,f.narrative.status,f.narrative.content===null],[2,'rejected',true]);
  return q;
}
for(const [name,item] of bad)test(name,()=>reject(item));
test('08 舊工作等候期間補登入金，新工作先完成，舊工作最後返回',{timeout:10000},async()=>{
  const waiting=Promise.withResolvers(), gate=Promise.withResolvers();
  const q=await make(async(f,n)=>{if(n===1){waiting.resolve();await gate.promise}return valid()});
  const slow=q.run('old');
  await Promise.race([waiting.promise,slow]);
  await q.deposit();
  await q.run('new');
  const [fresh]=q.reports();
  assert.equal(fresh.performance.investmentResultHKD,'4800');
  const saved=JSON.stringify(fresh);
  gate.resolve();
  const [outcome]=await Promise.allSettled([slow]);
  if(outcome.status==='rejected')assert.match(String(outcome.reason),/stale|conflict|已變更|過時|已更新|失效|重新/i);
  const all=q.reports(), latest=all.at(-1);
  assert.equal(JSON.stringify(all[0]),saved);
  assert.deepEqual([latest.flows.calendarNetExternalHKD,latest.performance.investmentResultHKD,(await q.view()).reportOutdated],['3000','4800',false]);
});
test('09 月界前一毫秒及月界當刻',()=>{
  const judge=publishedAt=>classifyEvidence({...fx,publishedAt},first,end);
  assert.equal(judge('2026-11-30T15:59:59.999Z'),'usable');
  assert.equal(judge('2026-11-30T16:00:00.000Z'),'supplement');
});
test('10 可用及事後證據分流',async()=>{
  const q=await make();
  q.deps.evidenceSources=[source('primary',async()=>[fx,{...fx,publishedAt:'2026-12-03T11:00:00Z',title:'補充獨有樣本'}])];
  await q.run();
  assert.ok(q.reports()[0].evidence.supplements.some(x=>x.title==='補充獨有樣本'));
  assert.match(q.calls[0].analysisQuestion,/美元兌港元匯率/);
  assert.doesNotMatch(q.calls[0].analysisQuestion,/補充獨有樣本/);
});
test('11 配額已滿加備援故障仍可估值',async()=>{
  const q=await make();
  let p=0,b=0;
  q.deps.evidenceSources=[source('primary',async()=>{p++;throw new EvidenceSourceError('quota','429')}),source('backup',async()=>{b++;throw new EvidenceSourceError('temporary','暫時故障')})];
  await q.run();
  const f=q.reports()[0];
  assert.deepEqual([p,b,f.evidence.status,f.balances.closing.netAssetsHKD],[1,2,'unavailable','162400']);
});
test('12 擅改四成為三成遭拒，政策紀錄不變',async()=>{
  const q=await reject(()=>line('人工智能主題的警戒線改為三成。',['riskRules.rule-ai-limit']));
  assert.deepEqual(q.data.get(policy),{version:1,rules:[rule]});
});
test('13 正確金額和用途正常通過',async()=>{
  const q=await make();
  await q.run();
  assert.deepEqual([q.calls.length,q.reports()[0].narrative.status],[1,'validated']);
});
test('14 先完成再補登，保留原版和差異',async()=>{
  const q=await make();
  await q.run();
  const before=JSON.stringify(q.reports()[0]);
  await q.deposit();await q.run('new');
  const a=q.reports();
  assert.equal(JSON.stringify(a[0]),before);
  assert.deepEqual(a.map(x=>x.performance.investmentResultHKD),['7800','4800']);
  assert.ok(a[1].changes.lines.some(x=>x.id==='performance.investmentResult'&&x.before.includes('7,800')&&x.after.includes('4,800')));
});
test('15 相同輸入重跑只保存一份',async()=>{
  const q=await make();
  await q.run();await q.run('again');
  assert.deepEqual([q.calls.length,q.reports().length],[1,1]);
});
test('16 首次錯誤、重試正確，僅保存通過版本',async()=>{
  const q=await make((f,n)=>n===1?{...valid(),summary:[line('不存在的證據。',[],['E-not-real'])]}:valid());
  await q.run();
  assert.deepEqual([q.calls.length,q.reports().length,q.reports()[0].narrative.status],[2,1,'validated']);
});
// 末行識別字　月界與版本十六項
