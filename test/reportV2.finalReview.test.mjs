// 原樣存為 test/reportV2.finalReview.test.mjs，在 9c3736d 重現後才修正。
// 另測差異讀取失敗，按鈕及入口都須阻止生成。重試成功才允許確認，保留舊版。
// 預期01至03失敗，04至05通過。缺價不可稱無持倉，部分缺價須註明排名範圍。
// 已核准門檻40%改為45%，即使均未觸發，兩處差異也須列出新舊值和版本。
// 只用隔離模擬資料，補測、全套及瀏覽器測試通過後獨立提交，更新模擬預覽，停下待驗收。不得合併或上線。
import test from 'node:test';
import a from 'node:assert/strict';
import * as d from '../preview/report-v2/scenarios.ts';
import {phase4Facts,trackedInput,originalRule,approvedRule} from '../preview/report-v2/phase4Scenarios.ts';
import {buildMonthlyFactsV2 as calc} from '../src/lib/reportV2/buildFacts.js';
import {buildHome} from '../src/lib/reportV2/home.js';
import {previewChanges,buildChanges} from '../src/lib/reportV2/revisionDiff.js';
const holding=rows=>buildHome(calc(d.monthInput({
 risk:trackedInput().risk,opening:d.snapshot(d.MONTH_START,[d.cash(1000)]),
 closing:d.snapshot(d.MONTH_END,[d.cash(1000),...rows])
})),'HKD').risks.find(x=>x.key==='holding').value;
test('01 缺價仍持有',()=>a.doesNotMatch(holding([d.stock(15,null)]),/沒有.*持倉/));
const rules=[originalRule,{...approvedRule,threshold:'0.45'}],old={...phase4Facts(),revision:1};
const preview=previewChanges('x',old,calc(trackedInput(rules)));
const saved=buildChanges('x',old,phase4Facts({rules}));
for(const [name,x] of [['02 預覽',preview],['03 版本差異',saved]])
 test(name,()=>a.ok(x.lines.some(r=>r.before.includes('40')&&r.after.includes('45'))));
test('04 純現金',()=>a.match(holding([]),/沒有.*持倉/));
test('05 相同資料',()=>a.equal(previewChanges('x',old,calc(trackedInput())).lines.length,0));
// 首頁與差異五項
