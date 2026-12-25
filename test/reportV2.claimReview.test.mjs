// 第四階段暫不通過。原樣存為 test/reportV2.claimReview.test.mjs，先在 ee910c7 重現 01 至 04 失敗，05 至 07 通過。
// 01 保留上月原文，當月顯示及模型引用須採用本月有效門檻。02 不可因多引用一個跟進編號便誤判沿用。
// 03 已處理只限同一事項。04 證據要對應具體指標。請修正共用邏輯，勿針對示範句特判或放寬斷言。
// 補測及全套檢查通過後，獨立提交、推送及更新模擬預覽。維持隔離，停下等候驗收，暫不進入第五階段。
import test from 'node:test';
import a from 'node:assert/strict';
import {phase4Demos,demoNarrative} from '../preview/report-v2/phase4Scenarios.ts';
import {validateNarrative,renderText} from '../src/lib/reportV2/narrative.js';
const f=phase4Demos()[3].facts,r='riskRules.rule-demo-ai-limit',t='tracking.rule:demo-ai-limit',s='tracking.suggestion:2026-10:1';
const e=f.evidence.items.find(x=>x.title.includes('十年期')).id;
const check=(name,text,factIds,evidenceIds,ok)=>test(name,()=>{
 const v={...demoNarrative(f),health:[{text,factIds,evidenceIds}]};
 a.equal(validateNarrative(JSON.stringify(v),f).ok,ok);
});
test('01 現行門檻',()=>{
 const x=f.actions.items.find(i=>i.id==='rule:demo-ai-limit');
 a.deepEqual([x.observed,x.threshold.value,x.status],['36.03%','0.3','triggered']);
 const str=renderText('{{line:'+t+'}}',f,'HKD');
 a.match(str,/30(?:\.0+)?%/);
 a.match(str,/已觸發/);
});
check('02 已變更','人工智能主題的警戒線為{{fact:'+r+'}}，沿用已核准的門檻。',[r,t],[],false);
check('03 錯用註明','人工智能警戒線已處理。',[s],[],false);
check('04 錯用證據','就業影響成長股估值。',[],[e],false);
check('05 正確註明','上月建議已處理。',[s],[],true);
check('06 正確方向','收益率較前值回落。',[],[e],true);
check('07 正確狀態','人工智能主題的警戒線已觸發。',[r],[],true);
