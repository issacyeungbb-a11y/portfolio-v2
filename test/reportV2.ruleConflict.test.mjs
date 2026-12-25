// 第四階段複驗門檻衝突。存為 test/reportV2.ruleConflict.test.mjs，在 5f9e662 先重現。
// 同版改值須沿用舊門檻並暫停判斷。主表、明細、複製、數據版及模型共用同一有效狀態，保留衝突原因及舊紀錄。
// 不放寬斷言。全套檢查通過後，獨立提交推送及更新模擬預覽，維持隔離，停下待驗收。
import test from 'node:test';
import a from 'node:assert/strict';
import {phase4Facts,originalRule as o,approvedRule as n} from '../preview/report-v2/phase4Scenarios.ts';
import {renderText} from '../src/lib/reportV2/narrative.js';
import {buildCopyTextV2} from '../src/lib/reportV2/present.js';
import {buildMonthlyQuestionV2,buildDataOnlyReport} from '../server/monthlyReportV2Generate.js';
const make=(...rules)=>phase4Facts({rules});
const f=make({...o,threshold:'0.3'});
const line=x=>renderText('{{line:riskRules.rule-demo-ai-limit}}',x,'HKD');
const wrong=/人工智能曝險[^\n]*(?:已觸發|未觸發|高於 30\.00%)/;
test('01 同版改值',()=>a.match(line(f),/未能判斷|資料不足|暫停判斷|待核對/));
test('02 複製及數據版',()=>{for(const x of [buildCopyTextV2(f,'','HKD'),buildDataOnlyReport(f)])a.doesNotMatch(x,wrong)});
test('03 模型',()=>a.doesNotMatch(buildMonthlyQuestionV2(f,{summary:'',available:false}),wrong));
test('04 原有四成',()=>a.match(line(make(o)),/未觸發/));
test('05 批准三成',()=>a.match(line(make(o,n)),/已觸發/));
test('06 保留原值',()=>{
 const x=f.actions.items.find(v=>v.id==='rule:demo-ai-limit');
 a.deepEqual([x.threshold.value,x.status],['0.4','insufficient']);
});
