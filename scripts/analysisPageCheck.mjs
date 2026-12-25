/**
 * 真實分析頁的重新生成流程檢查（隔離）。
 * 執行：npm run check:analysis-page
 * 使用正式的分析頁、讀取工具及接口呼叫程式碼；Firebase 換成本頁記憶體，接口全部由瀏覽器攔截，不會連線。
 * 每一情況均核對實際送出的生成要求數目，而不只看按鈕外觀。
 */
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.argv[2];
const root = new URL('../dist-analysis-page-check/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((request, response) => {
  const path = join(root, normalize(new URL(request.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
  if (!path.startsWith(root) || !existsSync(path)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
  createReadStream(path).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const problems = [];
const results = [];

/** review 為每次讀取差異時的回應：'fail'、'ok'、'broken'（內容不完整），或等候放行的 Promise。最後一項會一直沿用。 */
async function open({ hash = '', review = ['ok'], width = 1440 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(6_000);
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => { if (!request.url().startsWith(origin) && !request.url().startsWith('data:')) problems.push(`對外連線：${request.url()}`); });
  const state = { generated: [], reads: [], job: null };
  await page.clock.setFixedTime(new Date('2026-12-21T04:00:00Z'));
  await page.addInitScript(() => localStorage.setItem('portfolio_access_code_v2', 'demo'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => undefined);
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      if (body.action) return json({ view: await page.evaluate(() => window.__check.view) });
      state.generated.push(body);
      state.job = { id: body.jobId, status: 'running' };
      return json({ job: state.job });
    }
    if (url.searchParams.has('review')) {
      const month = url.searchParams.get('review');
      const answer = await review[Math.min(state.reads.push(month) - 1, review.length - 1)];
      if (answer === 'fail') return json({ message: '模擬：未能讀取最新資料' }, 503);
      const view = await page.evaluate(() => window.__check.view);
      return json({ view: answer === 'broken' ? { ...view, facts: {} } : { ...view, monthKey: month } });
    }
    if (url.searchParams.has('settings')) return json({ message: '模擬：沒有設定' }, 503);
    return json({ job: url.searchParams.has('jobId') ? state.job : null });
  });
  await page.goto(`${origin}/#${hash}`);
  await page.getByRole('heading', { name: /./ }).first().waitFor();
  const preview = page.getByTestId('regeneration-preview');
  return {
    page, state, preview,
    entry: page.locator('.analysis-generate-strip button'),
    confirm: preview.getByRole('button', { name: '確認並另存新版本' }),
    retry: preview.getByRole('button', { name: '重新讀取差異' }),
    close: () => context.close(),
  };
}
const settle = (page) => page.waitForTimeout(150);
/** 繞過停用狀態，直接呼叫按鈕的處理函式，以核對生成入口本身有把關。 */
const force = (locator) => locator.evaluate((element) => {
  const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'));
  element[key].onClick?.({ preventDefault() {}, stopPropagation() {} });
});

const cases = {
  async '讀取失敗：確認按鈕停用，直接觸發生成入口亦不會送出要求；重試成功後才可確認，並只送出一次'() {
    const { page, state, entry, preview, confirm, retry, close } = await open({ review: ['fail', 'fail', 'ok'] });
    await entry.click();
    await preview.getByRole('alert').waitFor();
    assert.match(await preview.innerText(), /模擬：未能讀取最新資料/);
    assert.equal(await confirm.isDisabled(), true, '讀取失敗時仍可確認');
    await force(confirm);
    await settle(page);
    assert.equal(state.generated.length, 0, '讀取失敗時仍送出生成要求');
    if (shots) await page.screenshot({ path: `${shots}/1440-regenerate-failed.png` });
    await retry.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="regeneration-preview"] [role="alert"]'));
    assert.equal(await confirm.isDisabled(), true, '重試再失敗時仍可確認');
    await retry.click();
    await preview.locator('tbody tr').first().waitFor();
    assert.match(await preview.innerText(), /與已保存的第 1 版有 \d+ 項差異/);
    assert.match(await preview.locator('tbody tr').first().innerText(), /第 1 版：人工智能曝險高於 40\.00%[\s\S]*第 2 版：人工智能曝險高於 45\.00%/, '門檻改變沒有列出');
    assert.deepEqual([await preview.getByRole('alert').count(), await retry.count(), await confirm.isDisabled()], [0, 0, false]);
    assert.equal(state.generated.length, 0, '重試本身不可觸發生成');
    await confirm.click();
    await settle(page);
    assert.deepEqual(state.generated.map(({ reportVersion, month }) => [reportVersion, month]), [[2, '2026-11']]);
    assert.equal(await preview.count(), 0);
    await close();
  },
  async '讀取期間：確認按鈕及生成入口同樣停用；完成後才開放'() {
    let release;
    const { page, state, entry, preview, confirm, close } = await open({ review: [new Promise((resolve) => { release = resolve; })] });
    await entry.click();
    await preview.waitFor();
    assert.equal(await confirm.isDisabled(), true);
    await force(confirm);
    await settle(page);
    assert.equal(state.generated.length, 0, '讀取未完成仍送出生成要求');
    release('ok');
    await preview.locator('tbody tr').first().waitFor();
    assert.equal(await confirm.isDisabled(), false);
    await close();
  },
  async '回應內容不完整：未能算出差異即當作讀取失敗，頁面不會中斷，亦不可生成'() {
    const { page, state, entry, preview, confirm, retry, close } = await open({ review: ['broken', 'ok'] });
    await entry.click();
    await preview.getByRole('alert').waitFor();
    await force(confirm);
    await settle(page);
    assert.deepEqual([await confirm.isDisabled(), state.generated.length], [true, 0]);
    await retry.click();
    await preview.locator('tbody tr').first().waitFor();
    assert.equal(await confirm.isDisabled(), false);
    await close();
  },
  async '曾成功讀取、其後重讀失敗：不可沿用較早的差異確認生成'() {
    const { page, state, entry, preview, confirm, close } = await open({ review: ['ok', 'ok', 'fail'] });
    await page.getByRole('button', { name: '核對資金流水' }).click();
    await page.getByRole('button', { name: '收起流水核對' }).waitFor();
    await settle(page);
    await entry.click();
    await preview.locator('tbody tr').first().waitFor();
    assert.equal(await confirm.isDisabled(), false);
    await entry.click();
    await preview.getByRole('alert').waitFor();
    assert.equal(await preview.locator('tbody tr').count(), 0, '讀取失敗後仍顯示舊差異');
    await force(confirm);
    await settle(page);
    assert.deepEqual([await confirm.isDisabled(), state.generated.length], [true, 0]);
    await close();
  },
  async '較早的要求較遲返回：不可覆蓋較新的失敗結果'() {
    let release;
    const { page, state, entry, preview, confirm, close } = await open({ review: ['ok', new Promise((resolve) => { release = resolve; }), 'fail'] });
    await page.getByRole('button', { name: '核對資金流水' }).click();
    await settle(page);
    await entry.click();
    await preview.waitFor();
    await force(entry);
    await preview.getByRole('alert').waitFor();
    release('ok');
    await settle(page);
    await force(confirm);
    await settle(page);
    assert.deepEqual([state.reads.length, await preview.getByRole('alert').count(), await confirm.isDisabled(), state.generated.length], [3, 1, true, 0]);
    await close();
  },
  async '未能讀取已保存的月報：不能確定有沒有舊版，不可略過差異直接生成；重試後恢復'() {
    const { page, state, entry, preview, close } = await open({ hash: 'fail' });
    await page.getByRole('button', { name: '重新讀取已保存月報' }).waitFor();
    assert.equal(await entry.isDisabled(), true, '未能讀取舊月報時仍可直接生成');
    await force(entry);
    await settle(page);
    assert.equal(state.generated.length, 0, '未能讀取舊月報時仍送出生成要求');
    await page.evaluate(() => window.__check.fail('analysisSessions', false));
    await page.getByRole('button', { name: '重新讀取已保存月報' }).click();
    await page.getByRole('button', { name: '重新生成（先看差異）' }).click();
    await preview.locator('tbody tr').first().waitFor();
    assert.equal(state.generated.length, 0);
    await close();
  },
  async '已保存的月報仍在讀取：不可搶先直接生成'() {
    const { page, state, entry, close } = await open({ hash: 'hold' });
    await settle(page);
    assert.equal(await entry.isDisabled(), true);
    await force(entry);
    await settle(page);
    assert.equal(state.generated.length, 0, '月報仍在讀取時已送出生成要求');
    await page.evaluate(() => window.__check.hold('analysisSessions', false));
    await page.getByRole('button', { name: '重新生成（先看差異）' }).waitFor();
    await close();
  },
  async '確認沒有舊版：可直接生成第一份，不受差異把關影響'() {
    const { page, state, entry, preview, close } = await open({ hash: 'empty' });
    await page.getByRole('button', { name: '生成月報', exact: true }).waitFor();
    await entry.click();
    await settle(page);
    assert.deepEqual([state.generated.length, state.reads.length, await preview.count()], [1, 0, 0]);
    await close();
  },
  async '取消及轉換月份：不會生成，差異預覽亦會關閉'() {
    const { page, state, entry, preview, close } = await open();
    await entry.click();
    await preview.locator('tbody tr').first().waitFor();
    await preview.getByRole('button', { name: '取消' }).click();
    assert.equal(await preview.count(), 0);
    await entry.click();
    await preview.waitFor();
    await page.locator('.report-v2-controls select').selectOption('2026-10');
    assert.deepEqual([await preview.count(), state.generated.length], [0, 0]);
    await close();
  },
  async '完整流程：確認後另存第 2 版並自動選取，第 1 版仍保留'() {
    const { page, state, entry, preview, confirm, close } = await open();
    await entry.click();
    await preview.locator('tbody tr').first().waitFor();
    await confirm.click();
    await settle(page);
    assert.equal(state.generated.length, 1);
    await page.evaluate((jobId) => window.__check.set('analysisSessions', { 'monthly-2026-11-r0001': window.__check.first, 'monthly-2026-11-r0002': window.__check.second(jobId) }), state.generated[0].jobId);
    const header = page.locator('#stored-reports .analysis-report-header').first();
    await header.getByText('第 2 版').waitFor();
    assert.equal(await page.locator('.quarterly-report-row-main').count(), 2);
    assert.match(await page.locator('#stored-reports').innerText(), /第 1 版/);
    await close();
  },
  async '手機 390 像素：失敗提示、重試及停用按鈕均在畫面之內'() {
    const { page, entry, preview, confirm, retry, close } = await open({ review: ['fail'], width: 390 });
    await entry.click();
    await preview.getByRole('alert').waitFor();
    for (const target of [confirm, retry]) {
      const box = await target.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.height >= 40, JSON.stringify(box));
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await preview.scrollIntoViewIfNeeded();
    if (shots) await preview.screenshot({ path: `${shots}/390-regenerate-failed.png` });
    await close();
  },
};

const outcome = await Promise.allSettled(Object.entries(cases).map(async ([name, run]) => {
  try { await run(); results.push(name); console.log(`通過：${name}`); } catch (error) { console.log(`失敗：${name}\n  ${String(error.message).split('\n').slice(0, 8).join('\n  ')}`); throw error; }
}));
assert.deepEqual(problems, [], '出現頁面錯誤或對外連線');
await browser.close();
server.close();
const failed = outcome.filter((entry) => entry.status === 'rejected').length;
console.log(failed ? `分析頁檢查有 ${failed} 項失敗。` : `分析頁檢查全部通過，共 ${results.length} 項。`);
process.exitCode = failed ? 1 : 0;
