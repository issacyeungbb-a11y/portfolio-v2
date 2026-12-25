/**
 * 上線前 13 項隔離驗證：真實前端、真實接口、登入及資料庫模擬器、現行資料庫規則及虛構資料。
 * 用法：node acceptance.mjs [組別…]；組別為 desktop、tablet、phone、access、switches。每組使用獨立的模擬環境，可同時執行。
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ACCESS_CODE, PROJECT, repo, startStack } from './stack.mjs';
import { connect, eachDay, holdings, PRIVATE, seedAssets, seedSnapshot, Timestamp } from './fixtures.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const { ISOLATED_BUILDS, ISOLATED_FIREBASE_TOOLS, ISOLATED_DIR, ISOLATED_OLD_ROOT } = process.env;
const wanted = process.argv.slice(2);
const evidence = join(ISOLATED_DIR, 'evidence');
mkdirSync(evidence, { recursive: true });
const results = [];
const V2 = { REPORT_V2_ENABLED: 'true', REPORT_V2_DATA_CAPTURE: 'true' };
const MODEL = { REPORT_V2_MODEL_NARRATIVE: 'true', ANTHROPIC_API_KEY: 'isolated-not-a-key' };
const MONTH = '2026-11';
const HOUR = 3_600_000;

async function session(name, ports, viewport, run) {
  if (wanted.length && !wanted.includes(name)) return;
  const stack = await startStack({ name, firebaseTools: ISOLATED_FIREBASE_TOOLS, ports });
  const store = connect(stack, name);
  const browser = await chromium.launch();
  const problems = [];
  const outside = [];
  const newPage = async (options = {}) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: 'zh-HK', timezoneId: 'Asia/Hong_Kong', permissions: ['clipboard-read', 'clipboard-write'], ...options });
    await context.route('**/*', (route) => { const host = new URL(route.request().url()).hostname; if (host === '127.0.0.1') return route.continue(); outside.push(route.request().url()); return route.abort(); });
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('dialog', (dialog) => (current.dismiss ? dialog.dismiss() : dialog.accept()));
    page.setDefaultTimeout(15_000);
    return page;
  };
  const step = async (id, title, check) => {
    const started = Date.now();
    let entry;
    try { entry = { group: name, id, title, status: '通過', detail: (await check()) ?? null }; } catch (error) { entry = { group: name, id, title, status: '失敗', error: String(error.stack).slice(0, 1200) }; await current.page?.screenshot({ path: join(evidence, `${name}-${id}-failure.png`), fullPage: true }).catch(() => {}); }
    entry.ms = Date.now() - started; results.push(entry); console.log(`[${name}] ${entry.status} ${id} ${title}${entry.error ? `\n${entry.error}` : ''}`);
  };
  const current = { page: null, dismiss: false };
  const tools = {
    name, stack, ...store, step, newPage, current, problems, outside,
    serve: (build, env = {}, root = repo) => stack.serve({ root, build: join(ISOLATED_BUILDS, build), env }),
    login: async (page, code = ACCESS_CODE) => { await page.goto(`${stack.origin}/analysis`); await page.getByLabel('共享存取碼').fill(code); await page.getByRole('button', { name: '進入投資組合' }).click(); },
    shot: (page, label, fullPage = false) => page.screenshot({ path: join(evidence, `${name}-${label}.png`), fullPage }),
    sessions: async () => (await store.docs('analysisSessions')).sort((left, right) => left.id.localeCompare(right.id)),
    fits: async (page) => { const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); assert.ok(extra <= 1, `畫面橫向溢出 ${extra} 像素`); },
  };
  try {
    await run(tools);
    await step('外連', '瀏覽器及伺服器沒有任何未受控的外連，外送內容沒有私隱標記', async () => {
      // 舊程式（正式版本）的外送內容分開列出，不與新版混為一談。
      const all = stack.outgoing(); const sent = all.filter((entry) => entry.build !== '.isolated-old'); const text = JSON.stringify(sent);
      assert.deepEqual(outside, []); assert.equal(all.filter((entry) => entry.kind === 'socket').length, 0);
      const leaked = PRIVATE.filter((mark) => text.includes(mark) || text.includes(encodeURIComponent(mark))); assert.deepEqual(leaked, []);
      assert.deepEqual(problems, [], '頁面有執行錯誤');
      const oldText = JSON.stringify(all.filter((entry) => entry.build === '.isolated-old'));
      return { 舊程式外送的私隱標記: PRIVATE.filter((mark) => oldText.includes(mark)), 模擬外部請求: Object.entries(Object.groupBy(sent, (entry) => entry.host)).map(([host, list]) => `${host} ${list.length} 次`) };
    });
  } catch (error) { results.push({ group: name, id: '環境', title: '環境中斷', status: '失敗', error: String(error.stack).slice(0, 1200) }); console.log(error); } finally { await browser.close(); await store.close(); await stack.close(); }
}

const seed = async ({ app, clear, stack }) => {
  await clear(); stack.clearOutgoing();
  stack.setState({ model: 'good', quotes: { '*': { price: 104 }, BTC: { price: 92_000 } } });
  await seedAssets(app, Date.now() - 24 * HOUR);
  const rise = new Map(eachDay('2026-10-01', '2026-12-01').map((date, index) => [date, 100 + index / 10]));
  const deposit = (date) => (date > '2026-11-10' ? 10_000 : 0);
  await Promise.all([...rise].map(([date, value]) => seedSnapshot(app, date, { price: (row) => (row.assetType === 'cash' ? 50_000 + deposit(date) : row.assetType === 'crypto' ? row.price : value) })));
  await Promise.all(['2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30'].map((date, index) => seedSnapshot(app, date, { price: (row) => (['cash', 'crypto'].includes(row.assetType) ? row.price : 90 + index * 2) })));
  await app.collection('accountCashFlows').doc('flow-1').set({ accountSource: 'Other', type: 'deposit', amount: 10_000, currency: 'HKD', date: '2026-11-10', note: '私隱標記乙 PRIVATEMARK', createdAt: Timestamp.now() });
  await app.collection('assetTransactions').doc('trade-1').set({ assetId: 's0', assetName: '示範股票1', symbol: 'AAPL', assetType: 'stock', accountSource: 'IB', transactionType: 'sell', quantity: 5, price: 103, fees: 1, currency: 'USD', date: '2026-11-20', realizedPnlHKD: 900, note: '私隱標記丙 7654321', recordType: 'trade', createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
};
const generateButton = (page) => page.locator('.analysis-generate-strip button');
const waitSaved = (page, text = /已完成並儲存|已儲存|已沿用|沒有改變|沿用/) => page.getByText(text).first().waitFor();
const chooseMonth = (page, month = MONTH) => page.locator('.report-v2-controls select').selectOption(month);
const currency = (page, value) => page.evaluate((code) => { localStorage.setItem('portfolio.displayCurrency', code); localStorage.setItem('portfolio.displayCurrency.version', 'usd-default-v1'); }, value);

async function journey(t) {
  const { step, app, current, shot, stack } = t;
  await seed(t);
  await t.serve('new', { ...V2, ...MODEL });
  const page = current.page = await t.newPage();
  await step('01', '以正確存取碼登入，讀取資料庫', async () => { await t.login(page); await generateButton(page).waitFor(); await t.fits(page); });
  if (results.some((entry) => entry.group === t.name && entry.status !== '通過')) return;
  await step('02', '每日更新後，畫面顯示新價格及當日快照', async () => {
    const { body } = await t.api('/api/cron-daily-update', { cron: true }); assert.equal(body.ok, true); assert.equal(body.appliedCount, 11);
    await page.goto(`${stack.origin}/assets`); await page.getByText('AAPL').first().waitFor();
    assert.equal((await t.doc('assets/s0')).currentPrice, 104); await shot(page, '02-assets'); await t.fits(page);
    return body.message;
  });
  await step('03', '資金流水逐帳戶核對：補註、確認，原始流水不變', async () => {
    const before = JSON.stringify(await t.docs('accountCashFlows'));
    await page.goto(`${stack.origin}/analysis`); await chooseMonth(page); await page.getByRole('button', { name: '核對資金流水' }).click();
    const panel = page.locator('.flow-review-panel'); await panel.locator('.flow-review-accounts li').first().waitFor();
    await shot(page, '03-flow-before', true);
    const count = await panel.locator('.flow-review-accounts li').count();
    for (let index = 0; index < count; index += 1) { await panel.locator('.flow-review-accounts .button-primary').first().click(); await assert.doesNotReject(page.waitForFunction((left) => document.querySelectorAll('.flow-review-accounts .button-primary').length === left && document.querySelector('.flow-review-panel').getAttribute('aria-busy') === 'false', count - index - 1)); }
    assert.match(await panel.locator('.chip').first().innerText(), /已核實/); await t.fits(page); await shot(page, '03-flow-after', true);
    assert.equal(JSON.stringify(await t.docs('accountCashFlows')), before);
    await page.getByRole('button', { name: '收起流水核對' }).click();
    return `${count} 個帳戶`;
  });
  await step('04', '首次生成月報，重新載入後仍可閱讀；三種幣別', async () => {
    await generateButton(page).click(); await waitSaved(page, /月報已完成並儲存/);
    const [saved] = await t.sessions(); assert.equal(saved.id, `monthly-${MONTH}-r0001`); assert.equal(saved.isTimeoutFallback ?? false, false, saved.result?.slice(0, 200));
    assert.equal(saved.reportFactsPayload.v2.flows.status, 'verified'); assert.notEqual(saved.reportFactsPayload.v2.performance.investmentResultHKD, null);
    const closing = Number(saved.reportFactsPayload.v2.balances.closing.netAssetsHKD); const rate = { HKD: 1, USD: 7.8, JPY: 0.05 }; const shown = {};
    for (const code of ['HKD', 'USD', 'JPY']) {
      await currency(page, code); await page.reload(); await page.getByTestId('report-home').waitFor(); 
      const amount = new RegExp(`期末淨資產[\\s\\S]*?${code}\\s*([\\d,.]+)`).exec(await page.getByTestId('report-home').innerText())?.[1]; shown[code] = amount; assert.ok(Math.abs(Number(amount?.replaceAll(',', '')) - closing / rate[code]) <= (code === 'JPY' ? 1 : 0.01), `${code} 顯示 ${amount}，應為 ${closing / rate[code]}`);
      await page.getByRole('button', { name: '展開全部' }).click(); assert.equal(await page.locator('.report-v2-block').count(), 12); await t.fits(page);
      assert.match(await page.locator('#stored-reports').innerText(), new RegExp(code)); await shot(page, `04-report-${code}`, true);
    }
    await page.getByRole('button', { name: '複製內容' }).click(); const copied = await page.evaluate(() => navigator.clipboard.readText()); assert.match(copied, /2026年11月/); assert.ok(copied.includes(shown.JPY), '複製文字的金額須與畫面相同');
    return { 期末淨資產: shown, 正文: saved.result.slice(0, 200) };
  });
  await step('05', '資料相同時不重複生成，亦不再呼叫模型', async () => {
    const calls = stack.outgoing().filter((entry) => entry.host === 'api.anthropic.com').length;
    await chooseMonth(page); await generateButton(page).click(); const preview = page.getByTestId('regeneration-preview');
    await preview.getByText('沒有數字差異').waitFor(); await preview.getByRole('button', { name: '確認並另存新版本' }).click(); await preview.waitFor({ state: 'detached' });
    await page.waitForFunction(() => !document.querySelector('.analysis-generate-strip button').disabled); await page.waitForTimeout(800);
    assert.equal((await t.sessions()).length, 1); assert.equal(stack.outgoing().filter((entry) => entry.host === 'api.anthropic.com').length, calls);
  });
  await step('06', '補錄流水令確認失效；先看差異，確認後另存第 2 版，第 1 版逐字不變', async () => {
    const first = JSON.stringify((await t.sessions())[0]);
    await app.collection('accountCashFlows').doc('flow-late').set({ accountSource: 'Other', type: 'deposit', amount: 2_000, currency: 'HKD', date: '2026-11-18', note: '補錄', createdAt: Timestamp.now() });
    await page.reload(); await chooseMonth(page); await generateButton(page).click(); const preview = page.getByTestId('regeneration-preview');
    await preview.locator('tbody tr').first().waitFor(); const shown = await preview.innerText(); await shot(page, '06-differences', true); await t.fits(page);
    await preview.getByRole('button', { name: '確認並另存新版本' }).click(); await waitSaved(page, /月報已完成並儲存|已儲存簡化月報/);
    const saved = await t.sessions(); assert.deepEqual(saved.map((entry) => entry.id), [`monthly-${MONTH}-r0001`, `monthly-${MONTH}-r0002`]); assert.equal(JSON.stringify(saved[0]), first);
    assert.equal(saved[1].reportFactsPayload.v2.flows.status, 'stale'); assert.equal(saved[1].reportFactsPayload.v2.performance.investmentResultHKD, null, '未重新核對前不可列出損益');
    return shown.slice(0, 500);
  });
  await step('07', '設定政策組合及警戒線，另立版本；不改寫已保存月報', async () => {
    const before = JSON.stringify(await t.sessions());
    await page.getByRole('button', { name: '基準及交易檢討設定' }).click(); const policy = page.locator('[data-settings="policy"]'); await policy.waitFor();
    const inputs = policy.locator('input[type="number"]'); await inputs.nth(0).fill('60'); await inputs.nth(1).fill('40');
    await policy.locator('select').selectOption({ index: 1 }); const today = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
    await policy.locator('input[type="date"]').fill(today); await policy.getByRole('button', { name: '確認並儲存新版本' }).click(); await policy.getByText(/第 1 版/).waitFor();
    const rule = page.locator('[data-settings="risk-rule"]'); const add = async (threshold, reason, existing) => {
      if (existing) await rule.locator('select').first().selectOption({ index: 1 });
      else { await rule.getByLabel('監察項目').selectOption('largest_holding'); const denominator = rule.getByLabel('分母'); if (await denominator.count()) await denominator.selectOption({ index: 1 }); }
      await rule.getByLabel('比較方式').selectOption({ index: 1 }); await rule.getByLabel(/^門檻/).fill(threshold); await rule.getByLabel('警戒線生效日期').fill(today);
      await rule.getByLabel('設定理由').fill(reason); await rule.getByLabel('解除條件').fill('回落至門檻以下'); await rule.getByLabel('是否採用').selectOption('yes'); await rule.getByRole('button', { name: '儲存警戒線' }).click();
    };
    await add('40', '首次設定'); await rule.getByText(/第 1 版/).waitFor(); await add('45', '調整', true); await rule.getByText(/第 2 版/).waitFor();
    assert.match(await rule.innerText(), /第 1 版[\s\S]*首次設定/); await shot(page, '07-settings', true); await t.fits(page);
    assert.equal(JSON.stringify(await t.sessions()), before); await page.getByRole('button', { name: '收起設定' }).click();
  });
  await step('08', '兩個分頁同時生成，只建立一份', async () => {
    await app.collection('accountCashFlows').doc('flow-late').update({ amount: 3_000 });
    const second = await page.context().newPage(); second.on('dialog', (dialog) => dialog.accept());
    const open = async (target) => { await target.goto(`${stack.origin}/analysis`); await chooseMonth(target); await generateButton(target).click(); const confirm = target.getByTestId('regeneration-preview').getByRole('button', { name: '確認並另存新版本' }); await target.getByTestId('regeneration-preview').locator('tbody tr').first().waitFor(); return confirm; };
    const buttons = await Promise.all([page, second].map(open)); await Promise.all(buttons.map((button) => button.click()));
    await Promise.all([page, second].map((target) => waitSaved(target, /月報已完成並儲存|已沿用|沒有改變/)));
    // 兩個分頁均須完成，資料庫亦不可再有執行中的工作，才核對份數。
    await Promise.all([page, second].map((target) => target.waitForFunction(() => !document.querySelector('.analysis-generate-strip button').disabled)));
    assert.equal((await app.collection('monthlyAnalysisJobs').where('status', '==', 'running').get()).size, 0);
    assert.deepEqual((await t.sessions()).map((entry) => entry.id.slice(-5)), ['r0001', 'r0002', 'r0003']); await second.close();
  });
  await step('09', '模型超額時存數據版並標明原因；其後恢復可重新生成', async () => {
    const regenerate = async () => { await page.reload(); await chooseMonth(page); await generateButton(page).click(); const preview = page.getByTestId('regeneration-preview'); const confirm = preview.getByRole('button', { name: '確認並另存新版本' }); await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="regeneration-preview"] button')].some((button) => button.textContent === '確認並另存新版本' && !button.disabled)); await confirm.click(); };
    await app.collection('accountCashFlows').doc('flow-late').update({ amount: 4_000 }); stack.setState({ model: 'quota' });
    await regenerate(); await waitSaved(page, /已儲存/); let saved = await t.sessions();
    assert.equal(saved.at(-1).isTimeoutFallback, true); assert.match(saved.at(-1).result, /超出|用量|額度/); await page.getByTestId('narrative-status').first().waitFor(); const notice = await page.getByTestId('narrative-status').first().innerText(); await shot(page, '09-data-only', true); await t.fits(page);
    stack.setState({ model: 'good' }); await regenerate(); await waitSaved(page, /月報已完成並儲存/); saved = await t.sessions(); assert.equal(saved.at(-1).id.slice(-5), 'r0005'); assert.equal(saved.at(-1).isTimeoutFallback ?? false, false);
    return notice;
  });
  await step('09', '伺服器在生成途中中斷：重新開機後畫面如實顯示，並可重新生成', async () => {
    await app.collection('accountCashFlows').doc('flow-late').update({ amount: 5_000 }); stack.setState({ model: 'good', modelDelayMs: 20_000 });
    await page.reload(); await chooseMonth(page); await generateButton(page).click(); const preview = page.getByTestId('regeneration-preview'); await preview.locator('tbody tr').first().waitFor(); await preview.getByRole('button', { name: '確認並另存新版本' }).click();
    await page.getByRole('button', { name: '生成中...' }).waitFor(); await page.waitForTimeout(1_500);
    stack.setState({ model: 'good' }); await t.serve('new', { ...V2, ...MODEL });
    assert.equal((await t.sessions()).length, 5, '中斷時不可留下半份月報');
    // 模擬租約到期（正式環境為五分半鐘），畫面應把該工作列為失敗並可重試。
    const jobs = await app.collection('monthlyAnalysisJobs').where('status', '==', 'running').get(); assert.equal(jobs.size, 1);
    await jobs.docs[0].ref.update({ startedAt: Date.now() - 10 * 60_000 });
    await page.waitForFunction(() => !document.querySelector('.analysis-generate-strip button').disabled, null, { timeout: 30_000 }); await shot(page, '09-interrupted');
    const message = await page.locator('.status-message').allInnerTexts();
    await generateButton(page).click(); await preview.locator('tbody tr').first().waitFor(); await preview.getByRole('button', { name: '確認並另存新版本' }).click(); await waitSaved(page, /月報已完成並儲存/);
    assert.equal((await t.sessions()).at(-1).id.slice(-5), 'r0006'); return message.filter((line) => /失敗|中斷|逾時|未能/.test(line));
  });
  await step('10', '刪除中間版、最新版及全部版本；其後版本編號不重用', async () => {
    const remove = async (row) => { const before = (await t.sessions()).length; await page.locator('.quarterly-report-row-main').nth(row).click(); await page.locator('.report-v2-menu summary').click(); await page.getByRole('button', { name: '刪除這份月報' }).click(); await page.waitForFunction((left) => document.querySelectorAll('.quarterly-report-row-main').length === left, before - 1); for (let turn = 0; (await t.sessions()).length !== before - 1; turn += 1) { assert.ok(turn < 50, '資料庫沒有刪除'); await page.waitForTimeout(100); } };
    await page.reload(); await page.locator('.quarterly-report-row-main').first().waitFor();
    current.dismiss = true; const all = (await t.sessions()).length; await page.locator('.quarterly-report-row-main').first().click(); await page.locator('.report-v2-menu summary').click(); await page.getByRole('button', { name: '刪除這份月報' }).click(); await page.waitForTimeout(500); assert.equal((await t.sessions()).length, all, '取消時不可刪除'); current.dismiss = false; await page.reload(); await page.locator('.quarterly-report-row-main').first().waitFor();
    await remove(2); await remove(0); const left = (await t.sessions()).map((entry) => entry.id.slice(-5)); assert.equal(left.length, 4); assert.ok(!left.includes('r0006'));
    await app.collection('accountCashFlows').doc('flow-late').update({ amount: 6_000 }); await page.reload(); await chooseMonth(page); await generateButton(page).click(); const preview = page.getByTestId('regeneration-preview'); await preview.locator('tbody tr').first().waitFor(); await preview.getByRole('button', { name: '確認並另存新版本' }).click(); await waitSaved(page, /月報已完成並儲存/);
    assert.equal((await t.sessions()).at(-1).id.slice(-5), 'r0007', '刪除最新版後編號不可重用');
    for (let count = (await t.sessions()).length; count > 0; count -= 1) await remove(0);
    await page.getByText('尚未生成每月分析').waitFor(); await shot(page, '10-empty');
    await chooseMonth(page); await generateButton(page).click(); await waitSaved(page, /月報已完成並儲存/); assert.deepEqual((await t.sessions()).map((entry) => entry.id.slice(-5)), ['r0008'], '刪除全部後編號不可重用');
    return { 刪除中間及最新版後: left };
  });
}

async function access(t) {
  const { step, current, stack, app } = t;
  await seed(t); await t.serve('new', { ...V2, PORTFOLIO_NEXT_ACCESS_CODE: 'isolated-next-code' });
  const direct = async (token, path = 'portfolio/app/assets') => (await fetch(`http://${stack.hosts.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })).status;
  const signIn = async (custom) => (await (await fetch(`http://${stack.hosts.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: custom, returnSecureToken: true }) })).json()).idToken;
  const page = current.page = await t.newPage();
  await step('01', '錯誤存取碼、沒有存取碼及未登入均不可讀取', async () => {
    await t.login(page, 'wrong-code'); await page.getByText('存取碼不正確').waitFor(); await t.shot(page, '01-denied');
    assert.equal(await direct(), 403);
    for (const [path, method] of [['/api/cron-monthly-analysis', 'GET'], [`/api/cron-monthly-analysis?review=${MONTH}`, 'GET'], [`/api/cron-monthly-analysis?settings=${MONTH}`, 'GET'], ['/api/manual-quarterly-report', 'GET'], ['/api/analyze', 'POST'], ['/api/update-prices', 'POST'], ['/api/manual-capture-snapshot', 'POST']]) for (const code of ['', 'wrong-code']) assert.equal((await t.api(path, { method, code })).status, 401, `${path} 應拒絕`);
    const anonymous = await (await fetch(`http://${stack.hosts.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"returnSecureToken":true}' })).json();
    assert.equal(await direct(anonymous.idToken), 403, '沒有存取權的登入者不可讀取');
  });
  let oldToken;
  await step('01', '正確存取碼可讀取；瀏覽器不可寫入伺服器專用紀錄', async () => {
    await t.login(page); await generateButton(page).waitFor(); oldToken = await signIn((await t.api('/api/health?mode=unlock', { method: 'POST' })).body.token);
    assert.equal(await direct(oldToken), 200); assert.equal(await direct(oldToken, 'portfolio/app/monthlyAnalysisJobs'), 403); assert.equal(await direct(oldToken, 'portfolioSecurity/access'), 403);
  });
  await step('01', '撤銷舊存取碼：舊憑證、舊分頁及舊存取碼即時失效，新存取碼可登入', async () => {
    // 正式的撤銷動作只接受正式網址來源；此處核實該限制，然後寫入相同紀錄。
    const refused = await t.api('/oauth/manage', { method: 'POST', code: 'isolated-next-code', headers: { authorization: `Bearer ${oldToken}`, origin: 'https://example.invalid' }, body: { action: 'retire_legacy', confirmation: 'revoke-legacy-access' } }); assert.equal(refused.status, 403);
    await app.firestore.doc('portfolioSecurity/access').set({ version: 1, revokedCodeHashes: [createHash('sha256').update(ACCESS_CODE).digest('hex')], legacyPublicDisabled: true });
    assert.equal(await direct(oldToken), 403); assert.equal((await t.api('/api/cron-monthly-analysis')).status, 401); assert.equal((await t.api('/api/health?mode=unlock', { method: 'POST' })).status, 401);
    await page.reload(); await page.getByRole('button', { name: '進入投資組合' }).waitFor(); await t.shot(page, '01-revoked');
    await t.login(page, 'isolated-next-code'); await generateButton(page).waitFor(); assert.equal((await t.api('/api/cron-monthly-analysis', { code: 'isolated-next-code' })).status, 200);
  });
}

async function switches(t) {
  const { step, current, stack, api } = t;
  await seed(t);
  const wait = async (path, body) => { const started = await api(path, { method: 'POST', body: { jobId: randomUUID(), ...body } }); if (started.status !== 202) return { refused: started.status, message: started.body?.message ?? started.text.slice(0, 200) }; for (let turn = 0; turn < 120; turn += 1) { const { body: reply } = await api(`${path}?jobId=${started.body.job.id}`); if (reply?.job && reply.job.status !== 'running') return reply.job; await new Promise((done) => setTimeout(done, 100)); } throw new Error('工作沒有完成'); };
  const monthly = (body = {}) => wait('/api/cron-monthly-analysis', body);
  const quarterly = () => wait('/api/manual-quarterly-report', {});
  const oldRoot = ISOLATED_OLD_ROOT;
  const protectedData = async () => JSON.stringify(await Promise.all(['assets', 'portfolioSnapshots', 'accountCashFlows', 'assetTransactions'].map(t.docs)));
  let before; let legacy; let legacyQuarter;
  await step('11', '以正式版本（8412459）生成舊月報及季報，作為比較基準', async () => {
    before = await protectedData();
    await t.serve('old', { ANTHROPIC_API_KEY: 'isolated-not-a-key' }, oldRoot); const job = await monthly(); assert.equal(job.status, 'succeeded', job.error ?? job.message);
    const quarter = await quarterly(); assert.equal(quarter.status, 'succeeded', quarter.error ?? quarter.message);
    legacy = { id: job.sessionDocId, ...(await t.doc(`analysisSessions/${job.sessionDocId}`)) }; [legacyQuarter] = await t.docs('quarterlyReports'); assert.ok(legacy.reportFactsPayload && legacyQuarter); return { 月報: legacy.id, 季報: legacyQuarter.id };
  });
  await step('11', '同一批資料：新舊月報逐項數字比較；差異只限出入金及由此引起的損益', async () => {
    await t.serve('new', { ...V2, ...MODEL });
    let view = (await api(`/api/cron-monthly-analysis?review=${MONTH}`)).body.view;
    for (const accountSource of view.facts.flows.requiredAccounts) view = (await api('/api/cron-monthly-analysis', { method: 'POST', body: { reportVersion: 2, month: MONTH, expectedVersion: view.review.version, action: 'confirm', accountSource, digest: view.facts.flows.digestByAccount[accountSource] } })).body.view;
    assert.equal(view.facts.flows.status, 'verified');
    const job = await monthly({ reportVersion: 2, month: MONTH }); assert.equal(job.status, 'succeeded');
    const [old, next] = [legacy.reportFactsPayload, (await t.doc(`analysisSessions/${job.sessionDocId}`)).reportFactsPayload.v2];
    const { opening, closing } = next.balances; const rows = [];
    const add = (項目, 舊版, 新版, same = true) => { const equal = Math.abs(Number(舊版) - Number(新版)) < 0.01; rows.push({ 項目, 舊版: String(舊版), 新版: String(新版), 相同: equal }); assert.equal(equal, same, `${項目}：舊 ${舊版}，新 ${新版}`); };
    add('期末淨資產（港元）', old.totalValueHKD, closing.netAssetsHKD); add('期初淨資產（港元）', old.totalValueHKD - old.investmentGainHKD - old.netExternalFlowHKD, opening.netAssetsHKD);
    add('美元匯率', old.fxRatesUsed.USD, closing.fxRates.USD); add('日圓匯率', old.fxRatesUsed.JPY, closing.fxRates.JPY);
    for (const row of old.currentHoldings) { const found = next.holdings.filter((entry) => entry.ticker === row.ticker); assert.equal(found.length, 1, row.ticker); add(`${row.ticker} 市值（港元）`, row.marketValueHKD, found[0].valueHKD); add(`${row.ticker} 數量`, row.quantity, found[0].quantity); }
    for (const row of old.allocationByType) add(`${row.label}比重（%）`, row.percentage, Number(next.allocation.find((entry) => entry.assetType === row.key).share) * 100);
    // 舊版只讀快照所記的出入金，而每日快照一向寫入零；新版逐筆核對流水。
    add('淨出入金（港元）', old.netExternalFlowHKD, next.flows.calendarNetExternalHKD, false); add('投資損益（港元）', old.investmentGainHKD, next.performance.investmentResultHKD, false);
    assert.equal(Number(next.performance.investmentResultHKD), Number((old.investmentGainHKD - 10_000).toFixed(2)));
    // 獨立重算：直接由原始快照及流水計算，不經任何報告程式。
    const total = async (date) => (await t.doc(`portfolioSnapshots/daily-${date}`)).holdings.reduce((sum, row) => sum + row.quantity * row.currentPrice * (row.currency === 'USD' ? 7.8 : 1), 0);
    assert.ok(Math.abs((await total('2026-12-01')) - (await total('2026-11-01')) - 10_000 - Number(next.performance.investmentResultHKD)) < 0.01);
    writeFileSync(join(evidence, 'comparison.json'), JSON.stringify(rows, null, 2));
    return { 項目數: rows.length, 相同: rows.filter((row) => row.相同).length, 差異: rows.filter((row) => !row.相同) };
  });
  await step('12', '開關組合：每個組合均符合預期', async () => {
    const outcomes = [];
    for (const [label, env, expected] of [
      ['全部關閉', {}, { refuses: true, calls: 0 }],
      ['只開資料擷取', { REPORT_V2_DATA_CAPTURE: 'true' }, { refuses: true, calls: 0 }],
      ['開啟新版，模型關閉', { ...V2, ANTHROPIC_API_KEY: 'isolated-not-a-key' }, { reason: /未啟用|沒有啟用|關閉/, calls: 0 }],
      ['開啟模型但沒有憑證', { ...V2, REPORT_V2_MODEL_NARRATIVE: 'true' }, { reason: /未設定|沒有設定|憑證/, calls: 0 }],
      ['開關寫成 1 或 TRUE 均不啟用', { REPORT_V2_ENABLED: '1', REPORT_V2_MODEL_NARRATIVE: 'TRUE', ANTHROPIC_API_KEY: 'isolated-not-a-key' }, { refuses: true, calls: 0 }],
      ['有搜尋憑證但收費搜尋關閉', { ...V2, REPORT_V2_MACRO_EVIDENCE: 'true', GEMINI_API_KEY: 'isolated-not-a-key', GOOGLE_API_KEY: 'isolated-not-a-key' }, { reason: /./, calls: 0 }],
      ['模型開啟', { ...V2, ...MODEL }, { complete: true }],
    ]) {
      await t.serve('new', env); const from = stack.outgoing().length; await t.app.collection('accountCashFlows').doc('switch').set({ accountSource: 'Other', type: 'deposit', amount: 100 + outcomes.length, currency: 'HKD', date: '2026-11-22' });
      const job = await monthly({ reportVersion: 2, month: MONTH }); const calls = stack.outgoing().slice(from).filter((entry) => /anthropic|generativelanguage/.test(entry.host)).length;
      if (expected.refuses) assert.equal(job.refused, 400, label); else {
        const saved = await t.doc(`analysisSessions/${job.sessionDocId}`); assert.equal(job.status, 'succeeded', label);
        if (expected.complete) assert.equal(saved.isTimeoutFallback ?? false, false); else { assert.equal(saved.isTimeoutFallback, true); assert.match(saved.result, expected.reason, label); assert.equal(Object.keys(saved.reportFactsPayload.v2).length > 10, true); }
      }
      if (expected.calls !== undefined) assert.equal(calls, expected.calls, `${label}不應呼叫模型`); outcomes.push({ 組合: label, 結果: job.refused ? job.message : job.message ?? job.status, 模型呼叫: calls });
    }
    await t.app.collection('accountCashFlows').doc('switch').delete(); return outcomes;
  });
  await step('12', '前端新版關閉時，畫面及生成流程與現行月報一致', async () => {
    await t.serve('newoff', { ANTHROPIC_API_KEY: 'isolated-not-a-key' }); const page = current.page = await t.newPage(); await t.login(page); await generateButton(page).waitFor();
    assert.equal(await page.locator('.report-v2-controls').count(), 0); await page.getByRole('button', { name: '重新生成月報' }).waitFor(); await t.shot(page, '12-switch-off', true);
    const job = await monthly(); assert.equal(job.status, 'succeeded'); assert.equal(job.sessionDocId, legacy.id, '關閉新版時仍按現行方式更新同一份月報');
    const quarter = await quarterly(); assert.equal(quarter.status, 'succeeded');
    // 新版程式在開關關閉時，舊格式月報及季報的全部數字須與正式版本相同。
    const numbers = (value, path = '') => (typeof value === 'number' ? [[path, value]] : value && typeof value === 'object' && !value.toDate ? Object.entries(value).filter(([key]) => !/generatedAt|updatedAt|createdAt/.test(key)).flatMap(([key, entry]) => numbers(entry, `${path}.${key}`)) : []);
    const compare = (left, right, label) => { const [one, two] = [numbers(left), numbers(right)]; assert.ok(one.length > 20, label); assert.deepEqual(two, one, `${label}數字不同`); return one.length; };
    const fresh = (await t.docs('quarterlyReports')).find((entry) => entry.id === legacyQuarter.id);
    return { 月報相同數字: compare(legacy.reportFactsPayload, (await t.doc(`analysisSessions/${legacy.id}`)).reportFactsPayload, '月報'), 季報相同數字: compare(legacyQuarter.reportFactsPayload ?? legacyQuarter, fresh.reportFactsPayload ?? fresh, '季報') };
  });
  await step('13', '還原至正式版本：新版紀錄保留、舊程式可讀取及生成；再切回新版資料無損', async () => {
    const saved = JSON.stringify((await t.sessions()).filter((entry) => /-r\d{4}$/.test(entry.id))); assert.ok(JSON.parse(saved).length >= 4);
    await t.serve('old', { ANTHROPIC_API_KEY: 'isolated-not-a-key' }, oldRoot); const page = current.page = await t.newPage(); await t.login(page); await generateButton(page).waitFor(); await page.locator('.quarterly-report-row').first().waitFor(); await t.shot(page, '13-old-program', true);
    await page.locator('.quarterly-report-row').nth(1).locator('button').first().click(); await page.getByText('本月一句總結').first().waitFor(); await t.shot(page, '13-old-program-new-report', true);
    const daily = await api('/api/cron-daily-update', { cron: true }); assert.equal(daily.body.ok, true); const job = await monthly(); assert.equal(job.status, 'succeeded'); assert.equal(job.sessionDocId, legacy.id);
    assert.equal(JSON.stringify((await t.sessions()).filter((entry) => /-r\d{4}$/.test(entry.id))), saved, '舊程式不可改動新版月報');
    await t.serve('new', { ...V2, ...MODEL }); const back = current.page = await t.newPage(); await t.login(back); await back.locator('.quarterly-report-row-main').filter({ hasText: /第 \d+ 版/ }).first().click(); await back.getByTestId('report-home').waitFor(); await t.shot(back, '13-new-again', true);
    assert.equal(JSON.stringify((await t.sessions()).filter((entry) => /-r\d{4}$/.test(entry.id))), saved); const again = await monthly({ reportVersion: 2, month: MONTH }); assert.equal(again.status, 'succeeded');
    const highest = Math.max(...JSON.parse(saved).map((entry) => Number(entry.id.slice(-4)))); assert.equal(Number(again.sessionDocId.slice(-4)), highest + 1, '切回新版後編號繼續遞增');
    return { 新版紀錄: JSON.parse(saved).map((entry) => entry.id), 切回後: again.sessionDocId };
  });
  await step('13', '全程沒有改動持倉以外的原始紀錄', async () => { const [, , flows, trades] = JSON.parse(await protectedData()); const [, , oldFlows, oldTrades] = JSON.parse(before); assert.deepEqual([flows, trades], [oldFlows, oldTrades]); });
}

await Promise.all([
  session('desktop', 8700, { width: 1440, height: 900 }, journey),
  session('tablet', 8720, { width: 820, height: 1180 }, journey),
  session('phone', 8740, { width: 390, height: 844 }, journey),
  session('access', 8760, { width: 1280, height: 800 }, access),
  session('switches', 8780, { width: 1280, height: 800 }, switches),
]);
writeFileSync(join(ISOLATED_DIR, `acceptance${wanted.length ? `-${wanted.join('-')}` : ''}.json`), JSON.stringify(results, null, 2));
const failed = results.filter((entry) => entry.status !== '通過').length;
console.log(`共 ${results.length} 項，失敗 ${failed} 項`);
process.exit(failed ? 1 : 0);
