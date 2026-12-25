/**
 * 投資月報 2.0 模擬預覽的瀏覽器檢查。
 * 執行：node scripts/reportV2PreviewCheck.mjs [網址] [截圖資料夾] [部分]
 * 部分可填 layout（三種寬度的版面）、figures（第一至四階段的數字及流程）或 reading（第五階段閱讀及複製）；不填即全部依次執行，亦可分開同時執行。
 * 不提供網址時，會在本機以靜態檔案伺服器開啟 dist-report-preview。
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [, , givenUrl, shots, part = ''] = process.argv;
assert.ok(['', 'layout', 'figures', 'reading'].includes(part), '部分名稱無效');
const runs = (name) => !part || part === name;
const root = new URL('../dist-report-preview/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
let server;
let url = givenUrl;
if (!url) {
  server = createServer((request, response) => {
    const path = join(root, normalize(new URL(request.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
    if (!path.startsWith(root) || !existsSync(path)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
    createReadStream(path).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/`;
}
const origin = new URL(url).origin;
const browser = await chromium.launch();
const results = [];
const pass = (name) => { results.push(name); console.log(`通過：${name}`); };
const requests = new Set();
const problems = [];

async function open(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on('request', (request) => requests.add(request.url()));
  page.on('pageerror', (error) => problems.push(`頁面錯誤：${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`主控台錯誤：${message.text()}`); });
  await page.goto(url);
  await page.waitForSelector('[data-line="closingNet"]');
  return page;
}
const line = (page, key) => page.locator(`[data-line="${key}"] dd strong`).first().innerText();
const amount = (text) => Number(text.replace(/^[A-Z]{3} /, '').replaceAll(',', '').replace('−', '-').replace('+', ''));
const noOverflow = async (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
/** 按年月收合的歷史清單須先展開，才可選取較早月份。 */
const openReport = async (page, text) => {
  await page.locator('.report-v2-month').evaluateAll((all) => all.forEach((entry) => { entry.open = true; }));
  await page.locator('.quarterly-report-row-main', { hasText: text }).first().click();
};
const expandAll = async (page) => { const button = page.getByRole('button', { name: '展開全部' }); if (await button.count()) await button.click(); };
const selectReport = async (page, text) => { await openReport(page, text); await expandAll(page); };
const setCurrency = (page, currency) => page.locator('.currency-toggle-button', { hasText: currency }).click();
const tab = (page, text) => page.getByRole('tab', { name: text }).click();

/** 找出超出可見範圍（可局部橫向捲動的表格除外），或在數字中間換行的金額及百分比。 */
const brokenNumbers = (page) => page.evaluate(() => {
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const scrollable = (node) => { for (let at = node; at && at !== document.body; at = at.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(at).overflowX) && at.scrollWidth > at.clientWidth) return true; return false; };
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node.parentElement;
    if (!element?.checkVisibility() || element.closest('textarea, pre, script, style, thead')) continue;
    for (const match of node.data.matchAll(/E-[0-9a-f]{10}|\d{4}-\d{2}(?:-\d{2})?|[+\-−]?\d[\d,]*(?:\.\d+)?%?/g)) {
      const date = /^(?:E-|\d{4}-\d{2})/.test(match[0]); // 日期及證據編號可在連字號後換行，並非金額截斷。
      const range = document.createRange();
      range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
      if (!boxes.length) continue;
      if (!date && new Set(boxes.map((box) => Math.round(box.top))).size > 1) found.push(`換行：${match[0]}｜${node.data.slice(0, 60)}`);
      const right = Math.max(...boxes.map((box) => box.right));
      if ((right > innerWidth + 0.5 || boxes[0].left < -0.5) && !scrollable(element)) found.push(`超出畫面：${match[0]}｜${node.data.slice(0, 60)}`);
      for (let at = element; at && at !== document.body; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (['hidden', 'clip'].includes(style.overflowX) && right > at.getBoundingClientRect().right + 1) { found.push(`被遮蓋：${match[0]}｜${node.data.slice(0, 60)}`); break; }
      }
    }
  }
  return found.slice(0, 5);
});

if (runs('layout')) await Promise.all([[390, 844], [768, 1024], [1440, 900]].map(async ([width, height]) => {
  const page = await open(width, height);
  const views = [
    ['normal', () => openReport(page, '資料齊全')], ['incomplete', () => openReport(page, '資料不全')], ['legacy', () => openReport(page, '舊版月報')],
    ['decisions', () => openReport(page, '歸因、基準及交易檢討')], ['risk', () => openReport(page, '穿透風險綜合示範')], ['macro', () => openReport(page, '驗收19 宏觀證據')], ['macro-missing', () => openReport(page, '驗收20')], ['rejected', () => openReport(page, '驗收21、23')], ['revision', () => openReport(page, '驗收24')], ['regenerate', async () => { await tab(page, '重新生成預覽'); await page.getByRole('button', { name: '重新生成（先看差異）' }).click(); }], ['review', () => tab(page, '流水核對示範')], ['settings', () => tab(page, '基準、交易及風險設定')], ['quarterly', () => tab(page, '季報幣別修正')], ['privacy', () => tab(page, '外部搜尋私隱')], ['midnight', () => tab(page, '零時估值模擬')], ['custom', () => tab(page, '自訂驗收個案')],
  ];
  for (const [name, go] of views) {
    await go();
    assert.equal(await noOverflow(page), true, `${width} 像素「${name}」出現整頁橫向溢出`);
    assert.deepEqual(await brokenNumbers(page), [], `${width} 像素「${name}」有數字被截斷`);
    if (shots) await page.screenshot({ path: `${shots}/${width}-${name}.png`, fullPage: true, timeout: 40_000 });
  }
  // 全部月報、全部區塊展開及三種幣別，逐一檢查溢出及數字截斷。
  await tab(page, '月報畫面');
  await page.locator('.report-v2-month').evaluateAll((all) => all.forEach((entry) => { entry.open = true; }));
  const rows = page.locator('.quarterly-report-row-main');
  const total = await rows.count();
  for (let index = 0; index < total; index += 1) {
    await rows.nth(index).click();
    await expandAll(page);
    for (const currency of ['USD', 'JPY', 'HKD']) {
      await setCurrency(page, currency);
      const label = `${width} 像素「${await rows.nth(index).locator('strong').innerText()}」${currency}`;
      assert.equal(await noOverflow(page), true, `${label}出現整頁橫向溢出`);
      assert.deepEqual(await brokenNumbers(page), [], `${label}有數字被截斷`);
    }
  }
  pass(`${width} 像素：${total} 份月報全部展開，三種幣別均沒有整頁橫向溢出或數字截斷`);
  await page.context().close();
  pass(`${width} 像素：${views.length} 個畫面均沒有整頁橫向溢出`);
}));

async function figures() {
const page = await open(1440, 900);
await selectReport(page, '個案甲');
assert.deepEqual([await line(page, 'positiveAssets'), await line(page, 'liabilities'), await line(page, 'closingNet'), await line(page, 'assetChange'), await line(page, 'investmentResult')],
  ['HKD 110,000.00', 'HKD 5,000.00', 'HKD 105,000.00', 'HKD +5,000.00', 'HKD -5,000.00']);
pass('個案甲：正值資產、負債、淨資產、變化及投資損益與規格書一致');

await selectReport(page, '個案乙');
const holding = page.locator('[data-section="holdings"] tbody tr').first().locator('[data-cell="value"] strong');
const values = {};
for (const currency of ['HKD', 'USD', 'JPY', 'USD', 'HKD', 'JPY']) {
  await setCurrency(page, currency);
  const text = await holding.innerText();
  values[currency] ??= text;
  assert.equal(text, values[currency], '來回切換後金額不一致');
}
assert.deepEqual(values, { HKD: 'HKD 3,900.00', USD: 'USD 500.00', JPY: 'JPY 75,000' });
pass('個案乙：港元 3,900、美元 500、日圓 75,000，來回切換不漂移');

await setCurrency(page, 'JPY');
await selectReport(page, '資料齊全');
const [assets, liabilities, net] = [amount(await line(page, 'positiveAssets')), amount(await line(page, 'liabilities')), amount(await line(page, 'closingNet'))];
assert.ok(Math.abs(assets - liabilities - net) <= 1, `${assets}-${liabilities}≠${net}`);
pass('資料齊全個案：日圓檢視下，正值資產減負債等於淨資產');

await selectReport(page, '資料不全');
assert.match(await page.locator('.analysis-report-main-card').innerText(), /無法換算/);
assert.equal(await line(page, 'formalMonth'), '不提供');
assert.equal(await page.locator('[data-holding="DEMO-X"] [data-cell="local"]').innerText(), '未有資料', '缺價資產不可列為零');
await selectReport(page, '舊版月報');
for (const currency of ['USD', 'JPY']) {
  await setCurrency(page, currency);
  assert.match(await page.locator('.report-allocation-total').innerText(), /無法換算/);
}
await setCurrency(page, 'HKD');
assert.match(await page.locator('.report-allocation-total').innerText(), /HKD/);
pass('缺少匯率時標示「無法換算」，舊版月報仍可閱讀');

await selectReport(page, '資料齊全');
const shown = await page.locator('.report-v2-lines dd strong').allInnerTexts();
await page.getByRole('button', { name: '複製內容' }).click();
const copied = await page.getByTestId('copied').innerText();
for (const text of shown) assert.ok(copied.includes(text), `複製內容缺少「${text}」`);
for (const text of ['顯示幣別', '報告期間', '資金流水核對']) assert.ok(copied.includes(text));
pass(`複製內容包含畫面全部 ${shown.length} 項數值，並附日期、口徑及幣別`);

// 第二階段：個案丙、丁、綜合示範及缺少基準數據。
const money = (value) => `HKD ${value}`;
const copyText = async () => { await page.getByRole('button', { name: '複製內容' }).click(); return page.getByTestId('copied').innerText(); };
const everyLine = async () => page.locator('.report-v2-lines dd strong').allInnerTexts();
for (const [name, expected, detail] of [
  ['個案丙', { 'attribution-original': '-100.00', 'attribution-added': '+50.00', 'attribution-fees': '-2.00', 'attribution-total': '-52.00', investmentResult: '-52.00' }, /市值變化 HKD \+350\.00｜原有 HKD -100\.00、增持 HKD \+48\.00/],
  ['個案丁', { 'attribution-closed': '+100.00', 'attribution-fees': '-2.00', 'attribution-total': '+98.00', investmentResult: '+98.00', calendarFlow: '0.00' }, /已清倉｜市值變化 HKD -1,000\.00｜清倉 HKD \+98\.00/],
]) {
  await selectReport(page, name);
  for (const [key, value] of Object.entries(expected)) assert.equal(await line(page, key), money(value), `${name} ${key}`);
  assert.equal(await line(page, 'attribution-unallocated'), money('0.00'));
  assert.match(await page.locator('[data-section="attributionAssets"]').innerText(), detail);
}
pass('個案丙：原有 −100、增持 +48、合計 −52；個案丁：清倉 +98，未分配為零，清倉資產仍在明細');
await selectReport(page, '歸因、基準及交易檢討');
if (shots) await page.screenshot({ path: `${shots}/1440-decisions.png`, fullPage: true, timeout: 40_000 });
const review2 = await page.locator('.analysis-report-main-card').innerText();
for (const pattern of [/追蹤中/, /事後補記/, /基金代理/, /換倉追蹤/, /個百分點/]) assert.match(review2, pattern);
for (const currency of ['HKD', 'USD', 'JPY']) {
  await setCurrency(page, currency);
  const [values, copy] = [await everyLine(), await copyText()];
  for (const text of values) assert.ok(copy.includes(text), `複製內容缺少「${text}」`);
}
await setCurrency(page, 'HKD');
pass('交易檢討：未到期顯示追蹤中，事後理由有標示；三種貨幣下畫面與複製內容一致');
const benchmarkNote = (key) => page.locator(`[data-line="${key}"] dd span`).innerText();
for (const key of ['benchmark-sp500', 'benchmark-nasdaq100', 'benchmark-policy']) {
  const note = await benchmarkNote(key);
  assert.match(note, /不計算差距/);
  assert.match(note, /2026-11-27/);
  assert.doesNotMatch(note, /個百分點/);
}
await selectReport(page, '比較基準（收市日一致）');
for (const key of ['benchmark-sp500', 'benchmark-nasdaq100', 'benchmark-policy']) assert.match(await benchmarkNote(key), /個百分點/);
pass('時間錯配：零時即市價對上較早收市價，只分列回報及日期；兩邊同日收市才計算差距');
await selectReport(page, '有歸因但缺基準數據');
const absent = await page.locator('[data-section="benchmarks"]').innerText();
assert.match(absent, /不提供/);
assert.match(absent, /尚未設定政策組合權重/);
assert.doesNotMatch(absent, /個百分點/);
pass('缺少基準數據及政策權重：不提供基準回報，亦不顯示任何差距');

await tab(page, '基準、交易及風險設定');
const policyForm = page.locator('[data-settings="policy"]');
const savePolicy = policyForm.getByRole('button', { name: '確認並儲存新版本' });
await policyForm.locator('input[type="number"]').first().fill('60');
assert.equal(await savePolicy.isDisabled(), true);
await policyForm.locator('input[type="number"]').nth(1).fill('40');
await policyForm.locator('select').selectOption('quarterly');
await policyForm.locator('input[type="date"]').fill('2099-01-01');
await savePolicy.click();
assert.match(await policyForm.innerText(), /第 2 版｜2099-01-01 起生效[\s\S]*第 1 版/);
const switches = page.locator('[data-settings="switch"]');
await switches.getByRole('button', { name: '取消連結' }).click();
assert.equal(await page.locator('[data-section="switchReviews"]').count(), 0);
await switches.locator('li', { hasText: '賣出 示範舊持股' }).locator('input').check();
await switches.locator('li', { hasText: '2026-08-20 買入 示範港股' }).locator('input').check();
await switches.getByRole('button', { name: /^連結為一組換倉/ }).click();
assert.equal(await page.locator('[data-section="switchReviews"]').count(), 1);
pass('設定：權重未滿 100% 不可儲存，新政策另立版本；取消連結即不作換倉比較，重新連結後恢復');

// 第三階段：驗收16至18、可調整試算及風險設定。
await tab(page, '月報畫面');
const noteOf = (key) => page.locator(`[data-line="${key}"] dd span`).first().innerText();
await selectReport(page, '驗收16 主題重疊');
assert.deepEqual([await line(page, 'theme-ai'), await line(page, 'theme-semiconductor'), await line(page, 'overlap-ai-semiconductor')], [money('40.00'), money('35.00'), money('60.00')]);
assert.match(await noteOf('overlap-ai-semiconductor'), /佔淨資產 60\.00%[\s\S]*重疊 HKD 15\.00/);
assert.equal(await line(page, 'stress-demo-themes'), money('-6.00'));
pass('驗收16：主題 40 及 35，交集 15，聯合曝險 60%；同步跌一成損失 6，交集只計一次');
await selectReport(page, '驗收17 壓力測試');
assert.equal(await line(page, 'stress-demo-two'), money('-110.00'));
assert.match(await noteOf('stress-demo-two'), /壓力後淨資產 HKD 330\.00[\s\S]*未涵蓋 2 項/);
const trial = page.locator('[data-section="stressTrial"]');
await trial.getByLabel('示範甲股 跌幅%').fill('30');
await trial.getByLabel('示範乙股 跌幅%').fill('40');
assert.equal(await line(page, 'stress-trial'), money('-110.00'));
await trial.getByLabel('示範乙股 跌幅%').fill('50');
assert.equal(await line(page, 'stress-trial'), money('-130.00'));
await trial.getByLabel('示範乙股 跌幅%').fill('120');
assert.equal(await line(page, 'stress-trial'), '不提供');
pass('驗收17：損失 110，壓力後淨資產 330，未涵蓋兩項另列；試算可即時調整，無效跌幅不計算');
await selectReport(page, '驗收18 只有借款');
assert.equal(await line(page, 'collateral-status'), '未能評估');
const debtOnly = await page.locator('.analysis-report-main-card').innerText();
assert.match(await noteOf('collateral-status'), /不提供清算價/);
assert.doesNotMatch(debtOnly, /清算價(?:為|是|：|約)|(?<!並非)安全保證|借貸安全/);
pass('驗收18：只有借款金額時顯示未能評估，沒有清算價或安全保證');
await selectReport(page, '穿透風險綜合示範');
for (const currency of ['HKD', 'USD', 'JPY']) {
  await setCurrency(page, currency);
  const [values, copy] = [await page.locator('.report-v2-lines > div:not([data-line="stress-trial"]) dd strong').allInnerTexts(), await copyText()];
  for (const text of values) assert.ok(copy.includes(text), `複製內容缺少「${text}」`);
}
await setCurrency(page, 'HKD');
assert.equal(await line(page, 'rule-demo-overlap'), '已觸發');
assert.equal(await line(page, 'rule-demo-health'), '示例，未確認');
assert.match(await page.locator('[data-section="riskPolicies"]').innerText(), /舊值（第 1 版）高於 40\.00%/);
if (shots) await page.screenshot({ path: `${shots}/1440-risk.png`, fullPage: true, timeout: 40_000 });
pass('綜合示範：警戒線列明舊值及新值，未確認者只作示例；三種貨幣下畫面與複製內容一致');

const sectionText = (key) => page.locator(`[data-section="${key}"]`).first().innerText();
const everyCurrencyMatches = async () => {
  for (const currency of ['HKD', 'USD', 'JPY']) {
    await setCurrency(page, currency);
    const [values, copy] = [await page.locator('.report-v2-lines > div:not([data-line="stress-trial"]) dd strong').allInnerTexts(), await copyText()];
    for (const text of values) assert.ok(copy.includes(text), `複製內容缺少「${text}」`);
  }
  await setCurrency(page, 'HKD');
};
await selectReport(page, '驗收19 宏觀證據');
await everyCurrencyMatches();
const macroText = await sectionText('macro');
assert.match(macroText, /示範十月消費物價按年升幅[\s\S]*發佈 2026-11-12 21:30[\s\S]*對應持倉/);
assert.doesNotMatch(macroText, /示範十一月消費物價|下調展望/);
assert.match(await sectionText('supplements'), /截止後才公佈[\s\S]*示範十一月消費物價[\s\S]*2026-12-10/);
const sourceLink = page.locator('[data-section="macro"] a').first();
assert.deepEqual([(await sourceLink.getAttribute('href')).startsWith('https://example.com/'), await sourceLink.getAttribute('rel')], [true, 'noopener noreferrer']);
if (shots) await page.screenshot({ path: `${shots}/1440-phase4.png`, fullPage: true, timeout: 40_000 });
pass('驗收19：十一月報告只列十一月公佈的資料，十二月公佈者只在「事後補充」；三種貨幣下畫面與複製一致，來源可查閱');
const bodyIn = async (currency) => { await setCurrency(page, currency); return page.locator('main, body').first().innerText(); };
assert.match(await bodyIn('USD'), /本月投資損益為 USD \+1,800\.00/);
assert.match(await bodyIn('HKD'), /本月投資損益為 HKD \+14,040\.00/);
pass('已核對的正文按所選幣別填入同一事實，並附證據來源及日期');
const netBefore = await line(page, 'closingNet');
await selectReport(page, '驗收20');
assert.equal(await line(page, 'closingNet'), netBefore);
const missing = await sectionText('macro');
assert.match(missing, /資料缺失/);
assert.match(missing, /已達配額上限[\s\S]*第 2 次：暫時失敗/);
pass('驗收20：宏觀來源全部失敗時列出缺失及重試結果，估值不變');
await selectReport(page, '驗收21、23');
const rejectedText = await page.locator('body').innerText();
assert.match(await page.getByTestId('narrative-status').innerText(), /正文暫未生成/);
assert.doesNotMatch(rejectedText, /88,888|改為三成|E-0000000000/);
assert.match(await sectionText('tracking'), /高於 40\.00%[\s\S]*第 1 版/);
pass('驗收21、23：改寫門檻、虛構證據及錯誤金額均不採用；只列已核對數據，門檻維持 40% 第 1 版');
await selectReport(page, '已批准的門檻變更');
assert.match(await sectionText('tracking'), /已批准變更[\s\S]*40\.00%[\s\S]*30\.00%/);
assert.match(await sectionText('tracking'), /監察人工智能曝險：高於 30\.00%[\s\S]*已觸發/);
assert.doesNotMatch(await sectionText('tracking'), /監察人工智能曝險：高於 40/);
assert.match(await sectionText('trackingNotes'), /首次列出時原文：監察人工智能曝險：高於 40\.00%/);
await selectReport(page, '門檻衝突');
assert.match(await sectionText('riskRules'), /人工智能曝險[\s\S]*未能判斷[\s\S]*高於 40\.00%[\s\S]*門檻衝突/);
assert.match(await sectionText('riskPolicies'), /高於 40\.00%[\s\S]*門檻衝突/);
assert.match(await sectionText('tracking'), /監察人工智能曝險：高於 40\.00%[\s\S]*資料不足[\s\S]*門檻衝突/);
assert.doesNotMatch(await page.locator('body').innerText(), /人工智能曝險[^\n]*\n?[^\n]*(?:已觸發|未觸發|高於 30\.00%)/);
await everyCurrencyMatches();
pass('門檻衝突：主表、明細、跟進項目及複製均沿用已核准的四成，列為未能判斷並說明原因');
await selectReport(page, '驗收24');
assert.match(await sectionText('changes'), /投資損益[\s\S]*HKD \+14,040\.00/);
await everyCurrencyMatches();
pass('驗收24：補錄入金後的新版本列出與上一版的差異；已批准的門檻變更顯示現行門檻，並保留原文、舊值、理由及日期');

await tab(page, '基準、交易及風險設定');
const profileForm = page.locator('[data-settings="risk-profile"]');
const option = await profileForm.locator('select').first().locator('option', { hasText: '示範港股' }).first().getAttribute('value');
await profileForm.locator('select').first().selectOption(option);
await profileForm.getByLabel('中國科技').selectOption('yes');
await profileForm.getByRole('button', { name: '儲存分類' }).click();
assert.notEqual(await line(page, 'theme-china_tech'), money('0.00'));
const ruleForm = page.locator('[data-settings="risk-rule"]');
await ruleForm.getByLabel('監察項目').selectOption('theme');
await ruleForm.getByRole('checkbox', { name: '人工智能' }).check();
await ruleForm.locator('label', { hasText: /^分母/ }).locator('select').selectOption('net_assets');
await ruleForm.getByLabel('比較方式').selectOption('>');
await ruleForm.getByLabel('門檻（%）').fill('25');
await ruleForm.getByLabel('設定理由').fill('示範理由');
await ruleForm.getByLabel('解除條件').fill('示範條件');
await ruleForm.getByLabel('是否採用').selectOption('yes');
const saveRule = ruleForm.getByRole('button', { name: '儲存警戒線' });
assert.equal(await saveRule.isDisabled(), true, '沒有生效日期不可儲存');
await ruleForm.getByLabel('警戒線生效日期').fill('2099-01-01');
await saveRule.click();
assert.match(await ruleForm.innerText(), /第 1 版｜2099-01-01 起生效｜已確認/);
const fundForm = page.locator('[data-settings="risk-fund"]');
for (const [name, value] of [['基金代號', 'DEMO-ETF'], ['基金幣別', 'USD'], ['成分日期', '2026-10-31'], ['公佈日期', '2026-11-10'], ['資料來源', '模擬來源'], ['成分（每行', 'AAA, 60\nBBB, 50']]) await fundForm.getByLabel(name).fill(value);
await fundForm.getByRole('button', { name: '儲存成分' }).click();
assert.match(await page.getByRole('alert').innerText(), /合計超過百分之一百/);
await fundForm.getByLabel('成分（每行').fill('AAA, 60\nBBB, 30');
await fundForm.getByRole('button', { name: '儲存成分' }).click();
assert.match(await fundForm.innerText(), /DEMO-ETF｜截至 2026-10-31，2026-11-10 公佈｜2 項/);
if (shots) await page.screenshot({ path: `${shots}/1440-risk-settings.png`, fullPage: true, timeout: 40_000 });
pass('風險設定：改動分類即時反映；警戒線須有生效日期及理由；成分權重超過 100% 會被拒絕');

const researchForm = page.locator('[data-settings="research"]');
const target = await researchForm.getByLabel('研究對象').locator('option', { hasText: '示範美股' }).first().getAttribute('value').catch(() => '0');
await researchForm.getByLabel('研究對象').selectOption(target);
for (const [name, value] of [['財報所屬期', '2026年第三季'], ['財報公佈日期', '2026-11-05'], ['財報來源', '模擬公司'], ['核心營運指標', '收入,1200,1000,百萬美元'], ['估值基礎金額', '-5'], ['攤薄股數', '200'], ['催化因素', '示範催化'], ['反證', '示範反證']]) await researchForm.getByLabel(name).fill(value);
await researchForm.getByLabel('估值方法').selectOption('earnings');
for (const [name, growth, multiple] of [['悲觀', '-10', '10'], ['基準', '10', '18'], ['樂觀', '20', '24']]) {
  await researchForm.getByLabel(new RegExp(`${name}.*每年增長`)).fill(growth); await researchForm.getByLabel(new RegExp(`${name}.*倍數`)).fill(multiple); await researchForm.getByLabel(new RegExp(`${name}.*股數每年變動`)).fill('0');
}
await researchForm.getByRole('button', { name: '登記研究' }).click();
assert.match(await page.getByRole('alert').innerText(), /虧損/);
await researchForm.getByLabel('估值基礎金額').fill('2400');
await researchForm.getByRole('button', { name: '登記研究' }).click();
assert.match(await researchForm.innerText(), /值得深入研究[\s\S]*2026年第三季，2026-11-05 公佈/);
const actionForm = page.locator('[data-settings="actions"]');
await actionForm.getByLabel('跟進項目').selectOption('suggestion:2026-10:1');
await actionForm.getByLabel('結果說明').fill('示範：已覆核');
await actionForm.getByRole('button', { name: '儲存結果' }).click();
assert.match(await actionForm.innerText(), /2026-11｜已處理｜可以考慮：覆核示範新創企業的現金流假設｜示範：已覆核/);
if (shots) await page.screenshot({ path: `${shots}/1440-research-settings.png`, fullPage: true, timeout: 40_000 });
pass('研究及跟進設定：虧損企業不可套用盈利倍數；登記後列出財報日期；處理結果由使用者註明');

await tab(page, '流水核對示範');
assert.equal(await line(page, 'investmentResult'), '不提供');
while (await page.getByRole('button', { name: /^確認/ }).count()) await page.getByRole('button', { name: /^確認/ }).first().click();
assert.equal(await line(page, 'flowStatus'), '流水已核實');
assert.notEqual(await line(page, 'investmentResult'), '不提供');
const verified = await line(page, 'investmentResult');
await page.locator('[data-record="demo-n-1"] select').selectOption('income');
await page.locator('[data-record="demo-n-1"]').getByRole('button', { name: '儲存註明' }).click();
assert.equal(await line(page, 'investmentResult'), '不提供');
pass(`流水核對：未確認時不提供損益，確認後為 ${verified}，其後改動註明即須重新確認`);

// 重新載入後再試匯率更正：確認失效，改回原值亦不會自動恢復，歷史仍可查閱。
await tab(page, '月報畫面');
await tab(page, '流水核對示範');
const confirmEvery = async () => { while (await page.getByRole('button', { name: /^確認/ }).count()) await page.getByRole('button', { name: /^確認/ }).first().click(); };
await confirmEvery();
assert.equal(await line(page, 'flowStatus'), '流水已核實');
await page.getByRole('button', { name: /^把當日匯率改為/ }).click();
assert.equal(await line(page, 'flowStatus'), '確認後有改動，須重新核對');
assert.equal(await line(page, 'investmentResult'), '不提供');
await page.getByRole('button', { name: /^把當日匯率改為/ }).click();
assert.equal(await page.getByTestId('usd-rate').innerText(), '7.783');
assert.equal(await line(page, 'investmentResult'), '不提供');
await confirmEvery();
assert.equal(await line(page, 'flowStatus'), '流水已核實');
await page.locator('.flow-review-history summary').click();
const reviewHistory = await page.locator('.flow-review-history').innerText();
for (const text of ['的確認已失效', '匯率 7.783', '匯率 7.7']) assert.ok(reviewHistory.includes(text), `核對歷史缺少「${text}」`);
if (shots) await page.screenshot({ path: `${shots}/1440-review-history.png`, fullPage: true, timeout: 40_000 });
pass('匯率更正：確認即時失效，改回原值仍須重新確認，舊確認的匯率及金額可在核對歷史查閱');

await tab(page, '月報畫面');
await selectReport(page, '轉帳途中跨月');
assert.deepEqual([await line(page, 'assetChange'), await line(page, 'investmentResult')], ['HKD -3,005.00', 'HKD -5.00']);
pass('跨月轉帳：帳面變化 −3,005，投資損益只有手續費 −5');

await tab(page, '外部搜尋私隱');
const targets = await page.getByTestId('search-targets').innerText();
// 五隻中四隻已核實，上限為一半，按代號次序選出；自訂名稱及人手輸入的代號不可送出。
assert.equal(targets, 'DEMO-ETF、DEMO-HK');
const sent = await Promise.all(['search-question', 'search-period', 'search-question-codes'].map((id) => page.getByTestId(id).innerText()));
assert.doesNotMatch(sent.join('｜'), /小松|富途|八萬|321|12\.5|成本|我/);
assert.match(sent[0], /業績/);
assert.match(sent[0], /利率/);
assert.deepEqual(sent.slice(1), ['2026年Q3', 'DEMO-US']);
pass(`外部搜尋：只送出已核實代號「${targets}」；追問原句不送出，改為「${sent.join('｜')}」`);
await page.locator('textarea').fill('我個仔叫小松，佢想知點算？');
assert.deepEqual([await page.getByTestId('search-question').innerText(), await page.getByTestId('search-question-codes').innerText()], ['整體市場背景', '沒有']);
pass('外部搜尋：問題不能可靠分類時，只查整體市場背景，不送出任何代號');

await tab(page, '零時估值模擬');
const midnight = async () => Object.fromEntries(await Promise.all(['morning-net', 'midnight-net', 'morning-formal', 'midnight-formal'].map(async (id) => [id, await page.getByTestId(id).innerText()])));
assert.deepEqual(await midnight(), { 'morning-net': 'HKD 154,733.43', 'midnight-net': 'HKD 143,362.40', 'morning-formal': '留空', 'midnight-formal': '+4.1469%' });
assert.match(await page.getByTestId('execution-result').innerText(), /保存為 2026-11-30T10:59:59-05:00/);
if (shots) await page.screenshot({ path: `${shots}/1440-midnight.png`, fullPage: true, timeout: 40_000 });
const storedPositive = page.getByLabel('六時快照的融資以正數保存');
await storedPositive.check();
assert.deepEqual(await midnight(), { 'morning-net': 'HKD 154,733.43', 'midnight-net': 'HKD 143,362.40', 'morning-formal': '留空', 'midnight-formal': '+4.1469%' });
assert.match(await page.getByRole('row', { name: /示範融資/ }).innerText(), /1500\s+-1000/);
await storedPositive.uncheck();
pass('零時估值模擬：同一筆負債改以正數保存，零時欠款仍為 1,000 美元，淨資產及回報不變');
await page.getByLabel('凌晨買入已填寫成交時間').uncheck();
assert.deepEqual(await midnight(), { 'morning-net': 'HKD 154,733.43', 'midnight-net': '留空', 'morning-formal': '留空', 'midnight-formal': '留空' });
assert.match(await page.getByTestId('midnight-trace').innerText(), /m-t-late-buy）：未能判斷，留空｜只有日期/);
pass('零時估值模擬：還原數量、現金、負債、價格及匯率後得出 +4.1469%；缺少成交時間即留空');

await tab(page, '季報幣別修正');
await setCurrency(page, 'HKD');
const hkd = amount(await page.locator('.report-holdings-table tbody tr').first().locator('td').nth(4).locator('strong').innerText());
await setCurrency(page, 'USD');
const usd = await page.locator('.report-holdings-table tbody tr').first().locator('td').nth(4).locator('strong').innerText();
assert.notEqual(Number(usd.replace(/[^\d.]/g, '')), hkd);
await page.locator('.quarterly-report-row-main', { hasText: 'Q2' }).first().click();
assert.match(await page.locator('.report-holdings-table tbody').innerText(), /無法換算/);
pass('季報持倉表：外幣按報告匯率換算，沒有匯率時標示無法換算');

await tab(page, '自訂驗收個案');
await setCurrency(page, 'HKD');
await page.getByRole('button', { name: '計算', exact: true }).click();
assert.equal(await line(page, 'investmentResult'), 'HKD -5,000.00');
await page.locator('textarea').fill('{');
await page.getByRole('button', { name: '計算', exact: true }).click();
assert.match(await page.getByRole('alert').innerText(), /未能計算/);
pass('自訂個案：可即時計算，格式錯誤時有提示');
await page.context().close();
}

/** 第五階段：首頁、十二區塊、複製、舊月報、季報、版本差異及門檻衝突提示。 */
async function reading() {
  const money = /[A-Z]{3} [+\-]?[\d,]+(?:\.\d+)?/;
  const copyOf = async (page) => { await page.getByRole('button', { name: '複製內容' }).click(); return page.getByTestId('copied').innerText(); };
  const flat = (text) => text.replace(/\s+/g, '');
  await Promise.all([[390, 844, 1], [768, 1024, 2], [1440, 900, 4]].map(async ([width, height, columns]) => {
    const page = await open(width, height);
    await openReport(page, '個案甲');
    const home = page.getByTestId('report-home');
    const tile = (key) => page.locator(`[data-tile="${key}"] dd strong`).innerText();
    assert.deepEqual([await tile('net'), await tile('change'), await tile('flow'), await tile('result')], ['HKD 105,000.00', '▲ +5.00%', 'HKD +10,000.00', '▼ HKD -5,000.00']);
    assert.match(await page.getByTestId('home-summary').innerText(), /入金令結餘上升，投資虧損 HKD 5,000\.00[\s\S]*−?-?4\.76%/);
    const shown = await page.locator('.report-v2-tiles').evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length);
    assert.equal(shown, columns, `${width} 像素摘要應為 ${columns} 欄`);
    const start = await page.locator('.analysis-report-main-card').evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const bottom = async (selector) => page.locator(selector).first().evaluate((node, top) => Math.round(node.getBoundingClientRect().bottom + scrollY - top), start);
    const [result, follow, risks] = [await bottom('[data-tile="result"]'), await bottom('.report-v2-follow-ups li'), await bottom('.report-v2-risks')];
    assert.ok(result <= height, `投資損益須在月報首屏，現為 ${result}`);
    assert.ok(follow <= height, `首項跟進須在月報首屏，現為 ${follow}`);
    assert.ok(risks <= height * 2, `風險實況須在兩屏內，現為 ${risks}`);
    const length = flat(await home.innerText()).length;
    assert.ok(length <= 600, `首頁文字過長：${length} 字`);
    pass(`${width} 像素首頁：四格為 ${columns} 欄，由月報頂部起計損益至 ${result}、首項跟進至 ${follow}、風險至 ${risks} 像素（屏高 ${height}），共 ${length} 字`);

    const blocks = await page.locator('[data-block]').evaluateAll((all) => all.map((node) => [node.dataset.block, node.querySelector('details')?.open ?? null, node.querySelector('header h3').textContent]));
    assert.deepEqual(blocks.map(([number]) => number), Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0')));
    for (const [number, isOpen] of blocks) assert.notEqual(isOpen, Number(number) > 3, `第 ${number} 區的預設展開狀態不符`);
    for (const number of ['04', '05', '06', '07', '08', '09', '10', '11', '12']) assert.ok((await page.locator(`[data-block="${number}"] [data-testid="key-line"]`).innerText()).length > 5, `第 ${number} 區收合時須有關鍵一句`);
    await openReport(page, '驗收19');
    assert.match(await page.locator('[data-block="09"]').innerText(), /反證：/);
    await openReport(page, '個案甲');

    // 鍵盤：跟進項目跳至所屬區塊並展開；區塊可用鍵盤收合。
    const first = page.locator('.report-v2-follow-ups button').first();
    const target = (await first.locator('.report-v2-jump').innerText()).match(/\d+/)[0];
    await first.focus(); await page.keyboard.press('Enter');
    assert.ok((await page.locator(`[data-block="${target}"] details`).evaluateAll((all) => all.every((node) => node.open))));
    assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-block]')?.dataset.block), target);
    const summary = page.locator('[data-block="12"] summary');
    const before = await page.locator('[data-block="12"] details').evaluate((node) => node.open);
    await summary.focus(); await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-block="12"] details').evaluate((node) => node.open), !before);
    if (width === 390) {
      const small = await page.locator('.is-report-v2 button:visible, .is-report-v2 summary:visible, .is-report-v2 .analysis-report-actions a:visible').evaluateAll((all) => all.filter((node) => node.getBoundingClientRect().height < 43.5).map((node) => node.textContent));
      assert.deepEqual(small, [], '手機按鈕高度不足 44 像素');
    }
    pass(`${width} 像素：十二區塊次序正確，首三區展開；鍵盤可跳至第 ${target} 區及開合第12區`);

    // 風險設定的門檻衝突提示。
    await tab(page, '基準、交易及風險設定');
    const conflict = page.locator('[data-settings="risk-rule"] [data-conflict]');
    assert.equal(await conflict.count(), 1);
    assert.equal(await conflict.getAttribute('role'), 'status');
    const text = await conflict.innerText();
    assert.match(text, /月報現行有效：監察人工智能曝險：高於 40\.00%[\s\S]*門檻衝突[\s\S]*暫停/);
    assert.doesNotMatch(text, /已觸發|未觸發|30\.00%/);
    const box = await conflict.boundingBox();
    assert.ok(box.y < (await page.locator('[data-settings="risk-rule"] select').first().boundingBox()).y, '衝突提示須在表格之前');
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.height > 0);
    assert.equal(await noOverflow(page), true);
    if (shots) { await conflict.scrollIntoViewIfNeeded(); await page.locator('[data-settings="risk-rule"]').screenshot({ path: `${shots}/${width}-conflict.png` }); }
    pass(`${width} 像素風險設定：門檻衝突提示完整顯示，列明沿用四成及暫停判斷`);
    await page.context().close();
  }));

  const page = await open(1440, 900);
  const inCopy = async (name, currency, extra = '') => {
    const copied = flat(await copyOf(page));
    const texts = await page.locator(`.report-v2-tiles dd strong, .report-v2-risks strong, .report-v2-follow-ups strong, [data-testid="key-line"], [data-testid="home-summary"], .report-v2-chart li strong, .report-v2-lines > div:not([data-line="stress-trial"]) dd strong${extra}`).allInnerTexts();
    for (const text of texts) assert.ok(copied.includes(flat(text.replace(/^[▲▼] /, ''))), `${name}（${currency}）複製內容缺少「${text}」`);
    for (const text of [`顯示幣別：${currency}`, '估值', '資料限制']) assert.ok(copied.includes(flat(text)), `${name}（${currency}）複製內容缺少「${text}」`);
    return [copied, texts.length];
  };
  await openReport(page, '驗收19');
  await page.locator('[data-block="06"] summary').click();
  let checked = 0;
  for (const currency of ['USD', 'JPY', 'HKD', 'USD']) {
    await setCurrency(page, currency);
    assert.deepEqual(await page.locator('[data-block] details').evaluateAll((all) => all.filter((node) => node.open).map((node) => node.closest('[data-block]').dataset.block)), ['01', '02', '06'], '切換幣別不可改變展開狀態');
    assert.match(await page.locator('[data-tile="net"] dd strong').innerText(), new RegExp(`^${currency} `));
  }
  for (const name of ['資料齊全', '資料不全', '驗收19', '穿透風險綜合示範', '歸因、基準及交易檢討', '門檻衝突', '驗收24']) {
    await selectReport(page, name);
    for (const currency of ['USD', 'JPY', 'HKD']) { await setCurrency(page, currency); checked += (await inCopy(name, currency))[1]; }
  }
  pass(`切換幣別保留展開狀態；七份月報、三種幣別共 ${checked} 項畫面內容均見於複製文字，並附幣別、估值日期及限制`);

  // 未設定警戒線：只列實際佔比。
  await selectReport(page, '資料齊全');
  const plain = await page.locator('.analysis-report-main-card').innerText();
  assert.match(plain, /未設定警戒線/);
  assert.doesNotMatch(plain.replaceAll('不判定偏高或安全', ''), /偏高|偏低|過高|過度集中|安全/);
  pass('未設定警戒線：畫面只列實際佔比，沒有偏高、偏低或安全的判定');

  // 附錄搜尋只篩選顯示，不改變數字。
  await selectReport(page, '歸因、基準及交易檢討');
  const holdings = page.locator('[data-block="12"] [data-section="holdings"] tbody tr');
  const all = await holdings.allInnerTexts();
  const ticker = await holdings.nth(1).getAttribute('data-holding');
  const search = page.getByLabel('搜尋附錄');
  await search.fill(ticker.toLowerCase());
  const filtered = await holdings.allInnerTexts();
  assert.ok(filtered.length >= 1 && filtered.length < all.length && filtered.every((row) => all.includes(row)));
  await search.fill('沒有這個項目');
  assert.match(await page.locator('[data-block="12"]').innerText(), /沒有符合/);
  await search.fill('');
  assert.deepEqual(await holdings.allInnerTexts(), all);
  pass(`附錄搜尋：「${ticker}」由 ${all.length} 項篩選至 ${filtered.length} 項，金額不變，清除後復原`);

  // 頁首、更多選單及歷史月份。
  const header = page.locator('.analysis-report-header');
  assert.match(await header.innerText(), /2026年11月[\s\S]*估值截止[\s\S]*第 1 版/);
  assert.doesNotMatch(await header.innerText(), /刪除|模型|生成：|原始/);
  await header.getByText('更多', { exact: true }).click();
  assert.match(await header.innerText(), /生成：[\s\S]*模型：[\s\S]*原始[\s\S]*刪除這份月報/);
  const months = await page.locator('.report-v2-month').evaluateAll((entries) => entries.map((entry) => entry.dataset.month));
  assert.deepEqual(months, [...months].sort().reverse());
  assert.ok(months.length >= 2);
  const firstMonth = page.locator('.report-v2-month').first();
  await firstMonth.locator('summary').click();
  assert.equal(await firstMonth.locator('.quarterly-report-row-main').first().isVisible(), false);
  pass(`頁首只列月份、估值截止及版本；生成時間、模型及刪除移入「更多」；歷史月份倒序（${months.join('、')}）並可收合`);

  // 舊版月報。
  await openReport(page, '舊版月報');
  const legacy = page.getByTestId('legacy-report');
  assert.equal(await page.getByTestId('report-home').count(), 0);
  assert.equal(await page.locator('[data-block]').count(), 0);
  assert.match(await header.innerText(), /2026年10月[\s\S]*估值截止 2026-11-01/);
  const bodies = new Set();
  for (const currency of ['HKD', 'USD', 'JPY']) {
    await setCurrency(page, currency);
    const [view, copied] = [await legacy.innerText(), await copyOf(page)];
    assert.match(view, /沒有保存[\s\S]*不以現時資料補寫/);
    assert.doesNotMatch(view, /偏高|偏低|高集中/);
    assert.equal(/正文金額按生成當時的文字照錄/.test(view), currency !== 'HKD');
    if (currency !== 'HKD') assert.match(await page.locator('.report-allocation-total').innerText(), /無法換算/);
    else assert.match(await page.locator('.report-allocation-total').innerText(), money);
    for (const text of ['金額口徑：按生成當時的正文及幣別，未作換算', '資料限制', '2026']) assert.ok(copied.includes(text), `舊版月報複製內容缺少「${text}」`);
    bodies.add(await legacy.locator('.report-rich-body').innerText());
  }
  assert.equal(bodies.size, 1, '切換幣別不可改寫舊月報正文');
  if (shots) await page.screenshot({ path: `${shots}/1440-legacy-jpy.png`, fullPage: true });
  await setCurrency(page, 'HKD');
  pass('舊版月報：三種幣別均可閱讀及複製，正文不變；沒有匯率時列「無法換算」，不補值，亦不顯示偏高或偏低標籤');

  // 版本差異及重新生成。
  await selectReport(page, '驗收24');
  const difference = Number((await header.innerText()).match(/較第 1 版有 (\d+) 項差異/)[1]);
  assert.ok(difference > 0 && await page.locator('[data-section="changes"]').count() === 1);
  await tab(page, '重新生成預覽');
  const rows = page.locator('.quarterly-report-row-main');
  const regenerate = page.getByRole('button', { name: '重新生成（先看差異）' });
  const original = await page.locator('[data-tile="flow"] dd strong').innerText();
  await regenerate.click();
  const preview = page.getByTestId('regeneration-preview');
  const flowRow = await preview.locator('tbody tr', { hasText: '淨入金' }).first().locator('td').allInnerTexts();
  assert.match(await preview.innerText(), /與已保存的第 1 版有 \d+ 項差異[\s\S]*現有版本保留不變/);
  // 門檻由四成改為四成五，兩版均未觸發，仍須列出新舊值及版本。
  const raised = /人工智能曝險的警戒線設定[\s\S]*第 1 版：人工智能曝險高於 40\.00%[\s\S]*第 2 版：人工智能曝險高於 45\.00%/;
  assert.match(await preview.locator('tbody tr').first().innerText(), raised);
  assert.doesNotMatch(await preview.innerText(), /宏觀證據.*已刪除/);
  assert.equal(await rows.count(), 1);
  await preview.getByRole('button', { name: '取消' }).click();
  assert.deepEqual([await rows.count(), await preview.count()], [1, 0]);
  await regenerate.click();
  if (shots) await page.screenshot({ path: `${shots}/1440-regenerate.png`, fullPage: true });
  await page.getByRole('button', { name: '確認並另存新版本' }).click();
  assert.equal(await rows.count(), 2);
  const renewed = await page.locator('[data-tile="flow"] dd strong').innerText();
  assert.deepEqual(flowRow.slice(1), [original, renewed]);
  await rows.nth(1).click();
  assert.equal(await page.locator('[data-tile="flow"] dd strong').innerText(), original);
  pass(`版本差異：先列差異（淨入金 ${original} → ${renewed}），取消不作改動；確認後另存第2版，第1版數字不變`);

  // 已保存的新版本：附錄的差異同樣列出門檻的新舊值及版本。
  await rows.nth(0).click();
  const savedChange = page.locator('[data-line="settings.rule-demo-ai-limit"]');
  assert.match(await savedChange.first().textContent(), /第 2 版：人工智能曝險高於 45\.00%[\s\S]*上一版：第 1 版：人工智能曝險高於 40\.00%/);
  pass('門檻由四成改為四成五：生成前預覽及已保存的版本差異，均列出新舊值及版本');

  // 缺價仍屬持有；部分缺價時註明排名範圍。
  await tab(page, '月報畫面');
  const holdingRisk = page.locator('.report-v2-risks li').first();
  for (const [name, expected] of [['部分持倉缺價', /只限已估值項目[\s\S]*排名只包括 \d+ 項已估值持倉[\s\S]*未計入排名/], ['全部持倉缺價', /仍持有 4 項證券或加密資產，未能估值/]]) {
    await selectReport(page, name);
    const text = await holdingRisk.innerText();
    assert.match(text, expected);
    assert.match(text, /未能判斷/);
    assert.doesNotMatch(flat(await page.locator('[data-block="01"]').innerText()) + flat(await copyOf(page)), /沒有證券或加密資產持倉/);
    if (shots) await page.locator('.report-v2-risks').screenshot({ path: `${shots}/1440-${name}.png` });
  }
  pass('缺價：首頁及複製文字均不稱無持倉；部分缺價註明排名範圍');

  // 差異讀取失敗：不可確認，重試後恢復。
  await tab(page, '月報畫面');
  await tab(page, '重新生成預覽');
  const failure = page.getByRole('checkbox', { name: /模擬差異讀取失敗/ });
  await failure.check();
  await regenerate.click();
  const confirm = preview.getByRole('button', { name: '確認並另存新版本' });
  await preview.getByRole('alert').waitFor();
  assert.deepEqual([await confirm.isDisabled(), await rows.count()], [true, 1]);
  await preview.getByRole('button', { name: '重新讀取差異' }).click();
  assert.equal(await confirm.isDisabled(), true, '仍然失敗時不可確認');
  if (shots) await page.screenshot({ path: `${shots}/1440-regenerate-failed.png`, fullPage: true });
  await failure.uncheck();
  assert.equal(await confirm.isDisabled(), true, '未重新讀取前不可確認');
  await preview.getByRole('button', { name: '重新讀取差異' }).click();
  await preview.locator('tbody tr').first().waitFor();
  assert.deepEqual([await confirm.isDisabled(), await preview.getByRole('alert').count(), await rows.count()], [false, 0, 1]);
  await confirm.click();
  assert.equal(await rows.count(), 2);
  pass('差異讀取失敗：確認按鈕停用並提供重試；重試成功後才可另存新版本');

  // 季報。
  await tab(page, '季報幣別修正');
  const value = page.locator('.report-holdings-table tbody tr td:nth-child(5) strong');
  const table = {};
  for (const currency of ['HKD', 'USD', 'JPY', 'HKD']) {
    await setCurrency(page, currency);
    const values = await value.allInnerTexts();
    for (const text of values) assert.match(text, new RegExp(`^-?(?:${currency}|HK\\$|US\\$|\\$|¥|JP¥)`));
    if (table[currency]) assert.deepEqual(values, table[currency], '來回切換後季報金額不一致');
    table[currency] = values;
  }
  assert.notDeepEqual(table.HKD, table.USD);
  pass(`季報：三種幣別切換 ${table.HKD.length} 項持倉，換回港元後金額完全相同`);
  await page.context().close();
}

if (runs('figures')) await figures();
if (runs('reading')) await reading();

const external = [...requests].filter((entry) => new URL(entry).origin !== origin && !entry.startsWith('data:'));
assert.deepEqual(external, [], '出現對外連線');
assert.deepEqual(problems, [], '出現頁面錯誤');
assert.deepEqual([...requests].filter((entry) => new URL(entry).pathname.startsWith('/api/')), []);
pass(`全程 ${requests.size} 個不同網址均屬本站靜態檔案，沒有對外連線、接口請求或頁面錯誤`);
const last = await open(1440, 900);
const stored = await last.evaluate(() => ({ cookies: document.cookie, local: localStorage.length, session: sessionStorage.length }));
assert.deepEqual(stored, { cookies: '', local: 0, session: 0 });
pass('沒有寫入瀏覽器儲存空間或曲奇');
await browser.close();
server?.close();
console.log(`瀏覽器檢查全部通過，共 ${results.length} 項。`);
