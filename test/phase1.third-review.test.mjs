/*
投資月報第三次獨立驗收及後備報價修正建議　2026 年 12 月 25 日（香港）
基準提交 8c1060ad8ce782c662d2ef3f8b354776370667ad
請原樣另存 test/phase1.third-review.test.mjs。使用 Node.js 24.24 及專案依賴。
node --test test/phase1.third-review.test.mjs
原測試另跑 node --test test/reportV2.independent.test.mjs test/reportV2.*.test.ts
本檔只用模擬資料。測試借用已提交的執行檔，執行時只在記憶體加上測試所需的匯出，不改寫檔案。所有模型請求由本機替身截取，不需連線、真實憑證、用戶持倉或資料庫。程式重構後可把測試接到正式的純函數或測試介面，保留行為要求。若後備功能整條移除，改驗證沒有請求、缺價維持待核對。

第三次複驗結論
- 原附件 20,206 位元組與提交逐字一致，20 項通過；另有 84 項月報測試通過。原有 8 項問題通過複驗。
- 未獨立重跑全站 489 項、建置、模擬資料庫、瀏覽器檢查或 65 項外部報價。下列為新增情境，不是原來 20 項再度失敗。
- 先留在隔離開發分支，分開提交零時估值與後備報價改動。此檔不授權合併、發布、讀取真實持倉、修改正式資料庫或環境設定，不開通付費服務。

一、零時估值模擬，未接入正式月報
1. 同一筆明確標為負債的 1,500 美元，在凌晨新借 500 後，月界應欠 1,000。六時存負數時算對，存正數時卻算成 2,000。兩者都被標為完整。將借款統一為負數後才倒推；不要將一般現金一律取負。負債辨認應與 valueSnapshot 一致。入帳方向不明就標記不完整。加測還款、未反映、正負兩種保存方式及過度沖回。不得以改動真實紀錄來修正。
2. selectListedPrice 在沒有日線收市價時，會把收市後、月界前沒有交易時段證明的最新報價標成收市價，並把時間改成收市時刻。只接受有明確證據的該日收市價，否則留空或另列估算。保存原報價與發佈時間。現有零時測試期待收市後一秒的無證明報價可用，請改為提供可驗證的收市證據並保留正向對照。此例只證明函數行為，不能推斷實際取得的報價有錯。

二、後備報價，主分支與開發分支均有此途徑
3. 建議預設關閉模型後備，主報價照常。必須明確啟用且在伺服器已有可信來源及代號配對證據才可查。只傳核實的標準公開代號與固定查價指令，禁止帶入自訂名稱、帳戶來源、內部代號、持倉及個人資料。沒有證據的證券或債券不送出。注意目前不是每一種資產都有核實機制。
4. 不要只靠模型自稱 matched。代號或幣別不同、缺失或未來時間、過期、來源不可核對、價格無效均不得自動採納。不要以請求時間補市場報價時間。後備估算與核實價格分開；不得把模型資料當作核實代號的依據。連下游 buildReviewResults 等處也要檢查。
5. 第 04 與 05 項驗證的是「未核實資產」不可外送。若保留可啟用模式，請額外提供伺服器已核實代號的正向對照，攔截最終送出的請求，核對只送標準代號與固定指令。檢查手動及排程入口。切勿使用正式憑證測試。
6. 請在新提交前後各重跑，另附完整測試、新舊行為對照、尚未驗證事項。主分支和正式設定維持不變。
*/
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {demoMorning,demoQuotes,demoSessions,closingEvents,midnightDemo} from '../preview/report-v2/midnightScenario.ts';
import {confirmAll} from '../preview/report-v2/scenarios.ts';
import {buildMonthlyFactsV2} from '../src/lib/reportV2/buildFacts.js';
import {buildMidnightValuation,selectListedPrice} from '../src/lib/reportV2/midnight.js';

function checkDebt(sign) {
  const morning=demoMorning.closing();
  morning.holdings.find(r=>r.assetId==='m-debt').price=sign*1500;
  const valuation=buildMidnightValuation({morning,cutoffDate:'2026-12-01',events:closingEvents(morning),...demoQuotes('closing')});
  const facts=buildMonthlyFactsV2(confirmAll({...midnightDemo().after,closing:valuation.snapshot}));
  return [valuation.complete, facts.balances.closing.borrowingHKD, facts.balances.closing.netAssetsHKD, facts.performance.investmentResultHKD];
}
const expected=[true,'7800','143362.4','5708.4'];
test('01 負數保存負債的基準對照',()=>assert.deepEqual(checkDebt(-1),expected));
test('02 已標為負債的正數必須還原成相同月界結果',()=>assert.deepEqual(checkDebt(1),expected));
test('03 收市後兩小時的無證明報價不可冒充當日正式收市價',()=>{
  const result=selectListedPrice({source:'模擬',currency:'USD',bars:[],closes:[],latestQuote:{
    price:111,at:Date.parse('2026-10-30T18:00:00-04:00')
  }},demoSessions.USD,Date.parse('2026-11-01T00:00:00+08:00'));
  assert.ok(!result.ok||result.evidence.basis!=='last_close',JSON.stringify(result));
});

// 只在本檔的測試程序中暴露原函數。沿用原本函數內容，沒有改動運算。
const file=new URL('../server/updatePrices.js',import.meta.url);
file.search='thirdReview';
const hooks=registerHooks({load(url,context,next){
  const result=next(url,context);
  if(url!==file.href)return result;
  return {...result,source:Buffer.from(result.source).toString('utf8')+
    '\nexport { applyAiPriceFallbackForMissingYahooResults as fallback, normalizeAiPriceFallback as normalize };\n'};
}});
const env=process.env;
const maxBefore=env.AI_PRICE_FALLBACK_MAX_ASSETS;
delete env.AI_PRICE_FALLBACK_MAX_ASSETS;
const {fallback,normalize}=await import(file.href);
hooks.deregister();
if(maxBefore!==undefined)env.AI_PRICE_FALLBACK_MAX_ASSETS=maxBefore;
const asset={assetId:'a',assetName:'青松測試儲備',ticker:'ALFA',assetType:'stock',accountSource:'Other',currency:'USD'};
const good={matched:true,price:88,confidence:0.92,currency:'USD',symbol:'ALFA',sourceUrl:'https://example.org/sample',asOf:new Date(Date.now()-60000).toISOString()};
async function captured(enabled){
  const prev=globalThis.fetch, sent=[];
  const names=['AI_PRICE_FALLBACK_ENABLED','GEMINI_API_KEY','GOOGLE_API_KEY'];
  const old=names.map(k=>env[k]);
  try{
    if(enabled)env.AI_PRICE_FALLBACK_ENABLED='1'; else delete env.AI_PRICE_FALLBACK_ENABLED;
    env.GEMINI_API_KEY='demo-only';env.GOOGLE_API_KEY='demo-only';
    globalThis.fetch=async(_url,init)=>{
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(good)}]}}]}),{status:200});
    };
    await fallback([asset],[{assetId:'a',price:null}]);
    return sent.length;
  }finally{
    globalThis.fetch=prev;
    names.forEach((k,i)=>{if(old[i]===undefined)delete env[k];else env[k]=old[i]});
  }
}
test('04 後備查詢未明確開啟時不可傳送',async()=>assert.equal(await captured(false),0));
test('05 即使明確開啟也不可傳送未核實代號',async()=>assert.equal(await captured(true),0));
for(const [name,change] of [
  ['06 回傳另一隻股票',{symbol:'BETA'}],
  ['07 回傳另一種貨幣',{currency:'JPY'}],
  ['08 缺少報價時間',{asOf:null}],
  ['09 未來報價時間',{asOf:'2099-01-01T00:00:00Z'}]
])test(name,()=>{
  const result=normalize(asset,'ALFA',JSON.stringify({...good,...change}),null);
  assert.ok(result==null||result.price==null,'錯誤回覆仍被列為可用報價候選');
});
// 末行識別字　負債與報價九項
