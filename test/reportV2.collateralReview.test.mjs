// 第三階段獨立驗收，基準 79e36442bf5dc51dd2d05512cc7a492adbc0cbe8。只用模擬資料。
// 整份另存為 test/reportV2.collateralReview.test.mjs，在專案根目錄使用 Node.js 24 執行
// node --test test/reportV2.collateralReview.test.mjs
// 修正前應為 5 項通過，第 04 至 06 項失敗。原因是總體未能評估時仍輸出帳戶健康因子。
// 修正後所有項目須通過。保留來源、缺口及矛盾原因，舊版本讀取及重建提示亦須守同一規則。
// 不改動原驗收檔。先跑補測，再跑全套測試、建置、模擬資料庫及瀏覽器檢查。
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMonthlyFactsV2 } from '../src/lib/reportV2/buildFacts.js';
import { EMPTY_RISK_SETTINGS } from '../src/lib/reportV2/risk.js';
import { runStress } from '../src/lib/reportV2/stress.js';
import { buildCopyTextV2, buildReportSections, toolsFor } from '../src/lib/reportV2/present.js';
import { buildRiskDetailSections } from '../src/lib/reportV2/presentPhase3.js';
import { buildMonthlyQuestionV2, buildDataOnlyReport } from '../server/monthlyReportV2Generate.js';
import { cash, MONTH_END, MONTH_START, monthInput, snapshot, stock } from '../preview/report-v2/scenarios.ts';

const factsFor = (holdings, risk) => buildMonthlyFactsV2(monthInput({
  opening: snapshot(MONTH_START, [cash(1)]), closing: snapshot(MONTH_END, holdings),
  risk: { ...EMPTY_RISK_SETTINGS, aiLayers: [], ...risk }
}));
const asset = (ticker, assetType='stock') => ({ticker, assetType, currency:'HKD'});
const holding = (ticker, value, type) => stock(1, value, {...asset(ticker,type), assetId:ticker, name:ticker});
const fund = (ticker, constituents) => ({...asset(ticker,'etf'),id:ticker,asOf:'2026-10-31',
  publishedAt:'2026-11-10',source:'模擬基金公司',constituents});
const part = (ticker,weight,type) => ({...asset(ticker,type),weight});
for (const [index,label,rest] of [
  ['01','多層及多途徑持股',[part('Z','0.4')]],
  ['02','未披露部分',[]],
  ['03','循環持有',[part('FONE','0.4','etf')]]
]) test(index+' '+label, () => {
  const {risk} = factsFor([holding('FONE',1000,'etf'),holding('FTWO',400,'etf'),holding('X',100)],{
    funds:[fund('FONE',[part('SUB','0.5','etf'),part('Y','0.5')]),
      fund('SUB',[part('X','0.6'),...rest]),fund('FTWO',[part('X','0.5'),part('W','0.5')])]
  });
  const result = runStress(risk,{id:'s',name:'單項下跌',origin:'user',
    shocks:[{target:{kind:'asset',...asset('X')},change:'-0.2'}]});
  assert.equal(risk.underlyings.reduce((n,row)=>n+Number(row.valueHKD),0),1500);
  assert.deepEqual(risk.underlyings.filter(x=>x.ticker==='X').map(x=>x.valueHKD),['600']);
  assert.equal(result.lossHKD,'120');
  assert.deepEqual(result.uncovered.map(x=>x.valueHKD),index==='01'?[]:['200']);
});

for (const [name,loan,qty,threshold,reason] of [
  ['04 只涵蓋一半借貸',15600,'2','0.8','borrowing_partly_uncovered'],
  ['05 抵押三枚但只有兩枚',7800,'3','0.8','aave_collateral_conflict'],
  ['06 快照沒有借貸但帳戶有欠款',0,'2','0.8','borrowing_conflict'],
  ['07 缺少門檻',7800,'2',null,'aave_threshold_missing'],
  ['08 資料齊全',7800,'2','0.8',null]
]) test(name, () => {
  const eth = {...holding('ETH',15600,'crypto'),accountSource:'Crypto',quantity:2};
  const debt = cash(-loan,{assetId:'crypto_liabilities',ticker:'CRYPTO-DEBT',name:'加密借貸',accountSource:'Crypto'});
  const facts = factsFor(loan?[eth,debt]:[eth],{aave:[{
    id:'x',market:'模擬市場',mode:'標準模式',asOf:'2026-11-30T23:30:00+08:00',source:'模擬',
    collaterals:[{ticker:'ETH',quantity:qty,price:'2000',liquidationThreshold:threshold}],
    debts:[{ticker:'USDC',quantity:'1000',price:'1'}]
  }]});
  const c = facts.risk.collateral;
  assert.equal(c.status,reason?'unavailable':'assessed');
  if(reason) assert.ok(c.reasons.includes(reason));
  else assert.equal(c.positions[0].healthFactor,'3.2');
  if(loan===15600) assert.equal(c.uncoveredHKD,'7800');
  const sections = buildReportSections(facts,'HKD');
  const details = buildRiskDetailSections(facts,toolsFor(facts,'HKD'));
  const values = (sections,key) => sections.filter(s=>s.key===key).flatMap(s=>s.lines.map(x=>x.value)).join(' ');
  const outputs = {
    主表:values(sections,'collateral'),帳戶明細:values(details,'riskAave'),
    複製文字:buildCopyTextV2(facts,'','HKD'),數據版:buildDataOnlyReport(facts),
    模型輸入:buildMonthlyQuestionV2(facts,{summary:'',available:false})
  };
  assert.match(outputs.主表,reason?/未能評估/:/已評估/);
  const wrong = Object.entries(outputs).filter(([,text])=>reason
    ? /(?:^|[^0-9])(?:3\.20*|4\.80*)(?![0-9])/.test(text)
    : !/3\.200/.test(text));
  assert.deepEqual(wrong.map(([label])=>label),[],reason?'不應輸出健康因子':'應保留 3.200');
});
// 末行識別字　抵押與穿透八項
