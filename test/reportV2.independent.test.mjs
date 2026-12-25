/*
投資月報第一階段第二次獨立驗收　2026 年 12 月 25 日（香港）
本檔包含修正要求、可執行的 20 項測試及上次驗收原文。模擬資料，沒有真實持倉。
如你是開發代理，請先回覆已讀到最末行的識別字。整份文字原樣另存為 test/reportV2.independent.test.mjs。
請先重現再改動。僅在原隔離分支工作，暫緩第二階段、合併、正式部署、正式資料或設定修改和付費服務。

基準提交 0997fccaf89a0168a85ce9be194b7521024451bc
使用 Node.js 24，在專案根目錄執行
node --test test/reportV2.independent.test.mjs
現有月報五組測試另跑
node --test test/reportV2.*.test.ts
修正後執行 npm run gen:shared-js，再重跑上面兩項、npm run check:server-runtime 和 npm run ci。
請把 .mjs 也納入日後自動測試，避免只匹配 .ts 的指令漏跑。提交逐項前後值及完整測試結果，列明哪些未驗證。

本次實測
- 專案月報 56 項通過。原 15 項中 10 項通過、3 項未達要求、2 項因新版讀取相鄰月份而欠缺模擬讀取方法。
- 僅補上模擬文件的 get()，回傳該月沒有核對紀錄，未改任何原驗收斷言。第 14、15 項均通過，第 15 項實得入金 100、損益 0。
- 原 15 項合共 12 項通過，05、06、08 未通過。新增 16 至 20 均未通過。預期本版本重跑 20 項有 12 項通過、8 項失敗。
- 未重跑全站 441 項、完整建置、瀏覽器及資料庫模擬器。沒有連線至真實投資資料庫或發出股票搜尋。

本輪修正要求（以下優先，檔尾上輪文件作歷史參考）
05　captureFields.ts 的 buildFlowCapture 收到入帳匯率 7.75 及日匯率 7.80 時，100 美元記成 780 港元。應採用有憑證的入帳匯率得 775，資料不足則待核對。補測提款、無效匯率、匯率來源變更，以及快照與月報核對一致。注意每日讀取上一日流水所用的匯率日期。
06　valuation.ts 判定 snapshot_date_conflict 為阻斷，buildFacts.ts 仍輸出快照回報約 +0.19249%。停止受衝突影響的計算，保留可查的資產數字和原因。正常同日六時估值仍可計期間回報。
08　valuation.ts 對全天候資產及交易中的市場採用時間差絕對值，跨過截止時刻的報價仍然有效。12 月 1 日 00:30 的加密價格令 11 月正式回報為 +10%，應留空。先排除截止後資料，再檢查過舊。另測前後一秒、分鐘線涵蓋區間、休市及匯率，避免未完成的分鐘線帶入未來價格。
16　searchPrivacy.ts 以全部資產一半及證券四分之三計上限。新舊月報及季報在混有現金時，3 隻證券均選了 2，4 隻均選了 3。統一改為 min(8, floor(N/2))，N 只計去重且已核實的公開股票和基金代號。1、2、3、4 隻的上限為 0、1、1、2。只有一隻時只搜尋市場或行業。
17　自訂別名「青松教育儲備」不含敏感詞，仍出現在搜尋文字。只用核實過的代號，格式正確不等於已核實，禁止直接傳出自訂名稱。沒有資料來源時只查大市。
18　scheduledAnalysis.ts 先按市值篩選才把結果按代號排序。只顛倒市值，入選名單從 ALFA、BETA 變成 GAMA、DELT。選取前按固定代號順序，所有入口不依賴市值或上游排序，另測調換輸入次序。
19　analyzePortfolio.ts 在季報追問仍保留模擬家人稱呼。建議用固定的公開主題、季度及允許的證券代號重建查詢，避免照搬使用者原句。不能可靠抽取時退回一般市場背景。
20　問題內直接提及四個代號時，追問搜尋仍出現全部四個。合併檢查問題與附加清單內的全部代號，遵守同一上限。另測重複帳戶、大小寫、空名單及單一證券。以模擬請求攔截最終內容，無需實際發送。
現有 test/reportV2.revalidation.test.ts 的「私隱二」明確要求 3 隻選 2、4 隻選 3，與上述規則衝突。保留修正前結果，明確記錄變更理由，將該預期收緊，保留測試覆蓋。若其他測試要求原句照傳，改驗證相同公開意圖仍被保留。禁止以停止全部搜尋或刪除斷言取得通過，須補正向對照。

零時估值只屬建議，另依用戶確認範圍執行。以香港零時為月界，開市採截止前最後有效成交，休市採最後有效收市，重建當刻數量、現金、負債及匯率。記錄成交時間、時區及來源，與入帳時間分開；無法歸月時不可猜測。先做隔離模擬，未批准前不要使用真實持倉或更動正式排程。

以下是本輪可執行測試。第 01 至 15 項由原測試適配，第 16 至 20 項為本輪新增。
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {cash,stock,monthInput,snapshot,flow,confirmAll,MONTH_START as start,MONTH_END as end}
  from '../preview/report-v2/scenarios.ts';
import {buildMonthlyFactsV2 as calc} from '../src/lib/reportV2/buildFacts.ts';
import {buildFlowCapture} from '../src/lib/reportV2/captureFields.ts';
import {buildSearchTargets} from '../server/monthlyReportV2Generate.ts';
import {getSearchSummaryPrompt} from '../server/scheduledAnalysis.ts';
import {toSnapshotInput} from '../server/monthlyReportV2.ts';

const sample = (extra={}) => monthInput({
  opening:snapshot(start,[cash(10000)]),closing:snapshot(end,[cash(10800)]),
  cashFlows:[flow('f','deposit',100,'2026-11-15',{currency:'USD'})],
  fxRatesByDate:{'2026-11-15':{USD:7.8}},...extra
});
const confirmed = (extra={}) => calc(confirmAll(sample(extra)));
const stockMonth = (before,after,extras={}) => confirmed({
  opening:snapshot(start,[stock(1,before)]),
  closing:snapshot(end,[stock(1,after,extras)]),cashFlows:[]
});
test('01 對照｜未知流水不報損益',()=>{
  assert.equal(calc(sample()).performance.investmentResultHKD,null);
});
test('02 對照｜美元換算後扣除入金',()=>{
  assert.equal(confirmed().performance.investmentResultHKD,'20');
});
test('03 對照｜遲到入金令舊確認失效',()=>{
  const input=confirmAll(sample());
  input.cashFlows.push(flow('g','deposit',25,'2026-11-22'));
  assert.equal(calc(input).performance.investmentResultHKD,null);
});
test('04 同一入金由 780 改成 790 港元後，舊確認不得支持新損益',()=>{
  const input=confirmAll(sample());
  input.fxRatesByDate['2026-11-15'].USD=7.9;
  const r=calc(input);
  assert.equal(r.performance.investmentResultHKD,null,
    '應先重新確認。現時狀態 '+r.flows.status+'，損益 '+r.performance.investmentResultHKD);
});
test('05 日快照須採用流水明載的歷史匯率，缺證據時不可記作另一個已知金額',()=>{
  const r=buildFlowCapture('2026-11-15',[{id:'f',type:'deposit',currency:'USD',amount:100,fxRateToHKD:7.75}],{USD:7.80});
  assert.ok(r.netExternalFlowHKD===775 || (r.status==='unavailable' && r.netExternalFlowHKD===null),
    '應為 775 或待核對，實得 '+r.netExternalFlowHKD);
});
test('06 估值日期與快照日期矛盾，阻斷警告須實際停算相關回報',()=>{
  const r=confirmed({closing:snapshot(end,[cash(10800)],{date:'2026-11-30'})});
  assert.equal(r.performance.snapshotPeriod.value,null,'日期矛盾時快照期間回報仍為 '+r.performance.snapshotPeriod.value);
});
test('07 跨越多個交易日的舊股票報價不可直接當正式月末收市價',()=>{
  const r=stockMonth(100,110,{priceAsOf:'2026-11-20T16:00:00+08:00'});
  assert.equal(r.performance.formalMonth.value,null);
});
test('08 月界後 30 分鐘的加密報價不得回填正式自然月回報',()=>{
  const r=confirmed({opening:snapshot(start,[stock(1,100,{assetType:'crypto'})]),
    closing:snapshot(end,[stock(1,110,{assetType:'crypto',priceAsOf:'2026-12-01T00:30:00+08:00'})]),cashFlows:[]});
  assert.equal(r.performance.formalMonth.value,null);
});
test('09 報價時間缺失時不可用最後抓取時間冒充市場報價時間',()=>{
  const s=toSnapshotInput({id:'daily-2026-12-01',date:'2026-12-01',capturedAt:end,
    holdings:[{symbol:'DEMO',assetType:'stock',currency:'HKD',quantity:1,currentPrice:10,quoteAsOf:null,priceAsOf:end}]});
  assert.ok(s.holdings[0].priceAsOf==null,'市場報價時間應為未知，實得 '+s.holdings[0].priceAsOf);
});
test('10 缺乏停牌或全額減值證據的零報價不可直接報正式全損',()=>{
  assert.equal(stockMonth(100,0).performance.formalMonth.value,null);
});
test('11 只有一隻股票時，外部搜尋不應收到整份股票清單',()=>{
  const r=stockMonth(10,11,{ticker:'SINGLE99',name:'模擬企業'});
  const prompt=getSearchSummaryPrompt({assets:buildSearchTargets(r),mode:'monthly'});
  assert.equal(prompt.includes('SINGLE99'),false);
});
test('12 兩隻股票配兩項非股票資產時，外部搜尋仍不可收到全部股票',()=>{
  const rows=[stock(1,110,{ticker:'ALPHA99'}),stock(1,120,{ticker:'BETA99'}),cash(200),stock(1,60,{assetType:'crypto',ticker:'COIN99'})];
  const r=confirmed({opening:snapshot(start,rows),closing:snapshot(end,rows),cashFlows:[]});
  const prompt=getSearchSummaryPrompt({assets:buildSearchTargets(r),mode:'monthly'});
  assert.ok(!(prompt.includes('ALPHA99') && prompt.includes('BETA99')),'兩隻股票代號均出現在搜尋文字');
});
test('13 搜尋文字不可直接使用未核實的用戶自訂資產名稱',()=>{
  const rows=['AAA','BBB','CCC','DDD'].map((ticker,i)=>stock(1,100+i,{ticker,name:'模擬私人別名'+i}));
  const r=confirmed({opening:snapshot(start,rows),closing:snapshot(end,rows),cashFlows:[]});
  const prompt=getSearchSummaryPrompt({assets:buildSearchTargets(r),mode:'monthly'});
  assert.equal(prompt.includes('模擬私人別名'),false);
});

import {loadMonthlyFactsInput} from '../server/monthlyReportV2.ts';
// 只模擬傳入的查詢，沒有網絡、資料庫讀寫或正式帳戶。
function offlineStore(ledger) {
  const daily=(when,amount)=>({date:when.slice(0,10),capturedAt:when,fxRatesUsed:{HKD:1},
    holdings:[{symbol:'MOCK',quantity:1,currentPrice:amount,currency:'HKD',accountSource:'Other',assetType:'cash'}]});
  const rows={portfolioSnapshots:{'daily-2026-11-01':daily(start,1000),'daily-2026-12-01':daily(end,1100)},
    accountCashFlows:ledger,cryptoMovements:{}};
  const col=(name,filters=[])=>({
    doc:()=>({collection:col,get:async()=>({exists:false,data:()=>undefined})}),
    where:(field,op,value)=>col(name,[...filters,[field,op,value]]),
    get:async()=>({docs:Object.entries(rows[name]??{}).filter(([,v])=>filters.every(([f,op,x])=>
      op==='>='?v[f]>=x:op==='<='?v[f]<=x:v[f]===x)).map(([id,x])=>({id,data:()=>x}))}),
  });
  return {collection:col};
}
async function delayedFlow(date) {
  const db=offlineStore({late:{date,accountSource:'Other',type:'deposit',currency:'HKD',amount:100,
    effectiveAt:'2026-11-29T10:00:00+08:00'}});
  const {input}=await loadMonthlyFactsInput('2026-11',{db,review:{monthKey:'2026-11',version:0,annotations:{},confirmations:[]},
    now:()=>Date.parse('2026-12-10T06:00:00+08:00')});
  return calc(confirmAll(input));
}
test('14 對照｜日期一致時，期末增加 100 全屬外部入金',async()=>{
  const r=await delayedFlow('2026-11-29');
  assert.equal(r.performance.investmentResultHKD,'0');
});
test('15 登記日期跨月但生效日仍在本月，不能漏算入金並宣稱獲利',async()=>{
  const r=await delayedFlow('2026-12-03');
  assert.ok(r.performance.investmentResultHKD===null ||
    (r.flows.calendarNetExternalHKD==='100' && r.performance.investmentResultHKD==='0'),
    '應正確歸月或暫停損益，實得外部入金 '+r.flows.calendarNetExternalHKD+'，損益 '+r.performance.investmentResultHKD);
});

/* 16 至 20 是第二次複驗新增條件。只檢查程式組裝的文字，沒有呼叫外部搜尋。 */
import { buildGeneralQuestionSearchPrompt } from '../server/analyzePortfolio.js';
const codes = ['ALFA','BETA','GAMA','DELT'];
function mockAssets(count=4,reverse=false) {
  const rows=codes.slice(0,count).map((symbol,i)=>({
    id:symbol,symbol,ticker:symbol,assetType:'stock',name:'青松教育儲備',currency:'HKD',
    quantity:1,currentPrice:reverse?i+1:10-i,marketValueHKD:reverse?i+1:10-i
  }));
  return [...rows, ...['CASHX','CASHY','CASHZ'].map(symbol=>({
    symbol,id:symbol,ticker:symbol,assetType:'cash',currency:'HKD',quantity:1,currentPrice:1,marketValueHKD:1
  }))];
}
const seen=(prompt)=>codes.filter(code=>prompt.includes(code));
const summary=(assets,mode='monthly')=>getSearchSummaryPrompt({assets,mode});
const followup=analysisQuestion=>buildGeneralQuestionSearchPrompt({
  holdings:mockAssets(),analysisQuestion,conversationContext:'季度報告：2026年Q3'
},'earnings_analysis');
test('16 混合持倉｜三隻最多一隻，四隻最多兩隻，其他資產不可提高上限',()=>{
  const counts=[];
  for(const n of [3,4]) {
    const assets=mockAssets(n);
    const rows=assets.map(a=>a.assetType==='cash'?cash(10,{ticker:a.symbol,assetId:a.id}):stock(1,a.currentPrice,{ticker:a.symbol,assetId:a.id}));
    const facts=confirmed({opening:snapshot(start,rows),closing:snapshot(end,rows),cashFlows:[]});
    for(const prompt of [summary(assets),summary(assets,'quarterly'),summary(buildSearchTargets(facts))])
      counts.push(seen(prompt).length);
  }
  assert.ok(counts.every((c,i)=>c<=(i<3?1:2)),'舊月、季、新月各自包含代號數 '+counts.join(','));
});
test('17 自訂別名即使沒有敏感關鍵字也不可傳出',()=>{
  assert.ok(!summary(mockAssets()).includes('青松教育儲備'),'搜尋文字保留自訂別名');
});
test('18 僅顛倒持倉市值，入選的代號集合不應隨之改變',()=>{
  const a=mockAssets(4).slice(0,4), b=mockAssets(4,true).slice(0,4);
  assert.deepEqual(seen(summary(a)),seen(summary(b)));
});
test('19 季報追問不可把私人分句直接放入搜尋文字',()=>{
  const prompt=followup('我個仔叫小松。ALFA 最新業績點睇？');
  assert.ok(!prompt.includes('小松'),'追問仍保留模擬家人稱呼');
});
test('20 季報追問同時寫齊代號，整段搜尋文字也要遵守上限',()=>{
  const out=seen(followup('ALFA、BETA、GAMA、DELT 最新業績點睇？'));
  assert.ok(out.length<=2,'搜尋文字包含 '+out.join(','));
});

/*
附錄　上次修正要求全文（舊版結果及提交編號只供對照，執行方式以檔首為準）
# 投資月報第一階段獨立驗收及修正要求

2026 年 12 月 25 日（香港）　｜　只含模擬情境，可交開發代理

**結論　先修正第一階段，暫緩第二階段及正式發布。** 沿用獨立分支及隔離測試。請保留既有測試及行為正確的功能，修正下列問題後提交新版本供獨立複驗。未授權更改正式資料、設定、排程、主分支、付費服務或啟用功能。

- 驗收版本為 [ca7fb1b](https://github.com/issacyeungbb-a11y/portfolio-v2/commit/ca7fb1b87f098cb9890b8fb092cc7e415cb022c1)，分支為 `claude/happy-rubin-n6clk2`。核對時主分支與正式部署仍為 `8412459`。
- 以指定版本的程式、已提交執行檔及本機依賴重跑四組月報測試，共 33 項通過。獨立補測 15 項中，4 項對照通過，11 項未達額外驗收條件。每項失敗代表一個情境，多個情境可屬同一根因。
- 此次未重跑全站 418 項、完整建置、資料庫模擬器或三種瀏覽器寬度。預覽專案獨立，環境變數查詢為零，線上首頁可讀且連線政策限制外部請求。未核實所有部署檔案與本機檔案完全相同。

## 一、先處理可直接改變損益的問題

| 補測 | 重現結果 | 修正及驗收 |
|---|---|---|
| 15 | 模擬期初 1,000、期末 1,100。流水日期欄為 12 月 3 日，明載生效時間為 11 月 29 日，金額 100。伺服器先依日期欄篩選，確認所有可見帳戶後，十一月入金為零，損益變成 +100 | 在 server/monthlyReportV2.ts 的 loadMonthlyFactsInput 先解析有效時間及核對註明，再按香港月份選取。兩個月份合計只可入帳一次。此例應顯示十一月入金 100、損益 0。無法核實則暫停損益。另補跨月修改註明的雙月測試，令受影響月份的確認失效。單純遲建立但日期欄正確的記錄不屬這項錯誤 |
| 04 | 帳面入金 100 美元，取價日匯率由 7.80 修訂為 7.90，確認仍有效，投資損益由 20 變 10 港元 | src/lib/reportV2/flows.ts 的確認資料應鎖定實際採用的換算率、來源、入帳港元及有效日期。重算改變已核實金額時使舊確認失效，保留歷史版本 |
| 05 | 明載入帳匯率 7.75，日快照按傳入匯率 7.80 把 775 記為 780 港元 | captureFields.ts 與流水核對共用匯率優先規則。優先採用已核實的入帳匯率，其次有來源的同日匯率。缺失時不可直接用翌日匯率。核對面板應能補充匯率、來源及日期 |

## 二、正式回報與估值品質

| 補測 | 重現結果 | 修正及驗收 |
|---|---|---|
| 06 | 快照日期與實際估值時間矛盾，產生阻斷警告後仍計快照期間回報 | buildFacts.ts 應按問題影響範圍停算。受影響的回報留空並顯示原因，已知金額仍可查 |
| 07、08 | 11 月 20 日股票報價、12 月 1 日零時半加密報價均可支持十一月正式回報 +10% | valuation.ts 不可只看固定日數或對稱時間容差。股票應有截至月界的最後有效收市證據，全天候資產不得採用月界之後的價格。未證實時保留可用的估算並列明偏差 |
| 09 | 市場報價時間缺失時以抓取時間補上 | toSnapshotInput 要按資料版本區分 quoteAsOf 與舊 priceAsOf 的語義。未知報價時間保持未知，另存抓取時間 |
| 10 | 有數量而單價為零，單一股票模擬組合仍顯示正式回報 −100% | 未核實零價須停算相關正式績效，不能只提示。另加入有確實全額減值證據的對照組，避免錯誤拒絕合法零值 |

現有早上六時快照可繼續作期間比較。自然月估算與正式回報分開。請先提出零時歷史估值方案、來源、資料費用及重試方式，不要新增正式排程。即使月界估值完整，資金流發生時缺少必要估值，仍不可將近似結果標成精確時間加權回報。

## 三、外部搜尋資料最少化

補測 11 至 13 僅離線組裝搜尋文字，沒有發送搜尋。新版單一股票可全數入選，兩隻股票加兩項其他資產亦可傳齊兩個代號。未核實的自訂名稱也會進入文字。不能據此推斷正式環境已發生外洩。

1. 在 server/monthlyReportV2Generate.ts 及 server/scheduledAnalysis.ts 共用同一套限制，套用於新舊月報及季報。只計去重後可公開搜尋的股票及基金代號。建議上限為 8 與合資格代號數一半向下取整兩者較小值。只有一隻時只搜大市或行業。
2. 選取前先移除持倉價值排序。公開名稱只取已驗證的公開來源，預設只使用經核實代號。不可直接傳送自訂名稱、金額、數量、帳戶、成本或備註。
3. 測試最終搜尋文字，包括零隻、一隻、兩隻、跨帳戶重複及混合資產。不要傳送私人資料進行測試。修正先留在隔離分支，現行正式系統的變更另行批准。

## 四、重現及提交要求

將附件放入專案 test 目錄，使用 Node.js 24 及專案鎖定依賴。先保留驗收版本結果，再生成共用執行檔，重跑新舊測試。

```sh
node --test test/reportV2.independent.test.mjs
npm run gen:shared-js
node --test test/reportV2.independent.test.mjs
node --test test/reportV2.*.test.ts
npm run check:server-runtime
npm run ci
```

補測沿用原版本的匯出函數。若有合理重構，請調整匯入或輸入格式，保留案例原意及預期結果。若採用不同的安全處理方式，附上行為對照與證據。不可刪除失敗項或放寬預期以取得通過。

交付新提交編號、逐項修改前後實測值、端到端核對及舊版回歸結果。另列未測項目及原因。維持原有隔離安排，暫不開始第二階段。此文件不包含任何真實投資組合金額。

*/
// 末行識別字　月界複驗二十項
