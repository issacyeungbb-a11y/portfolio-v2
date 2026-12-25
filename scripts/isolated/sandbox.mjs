/**
 * 隔離伺服器的外連沙箱（以 --import 預先載入）。
 * 任何非本機連線一律不會送出：已知的報價、資料及模型主機由本檔按情境回覆，其餘即時拒絕；全部外送內容寫入紀錄供私隱檢查。
 */
import { appendFileSync, readFileSync } from 'node:fs';
import net from 'node:net';

const { ISOLATED_STATE, ISOLATED_LOG } = process.env;
if (!ISOLATED_STATE || !ISOLATED_LOG) throw new Error('缺少隔離環境的情境檔或紀錄檔。');
const local = (host) => !host || /^(?:127(?:\.\d+){3}|localhost|::1|0\.0\.0\.0)$/.test(host);
const scenario = () => JSON.parse(readFileSync(ISOLATED_STATE, 'utf8'));
const build = process.env.ISOLATED_API?.split('/').at(-1);
const log = (entry) => appendFileSync(ISOLATED_LOG, `${JSON.stringify({ build, ...entry })}\n`);

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (!local(host) && !options?.path) { log({ kind: 'socket', host, answer: 'blocked' }); throw new Error(`隔離環境不容許對外連線：${host}`); }
  return connect.apply(this, args);
};

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const seconds = (ms) => Math.floor(ms / 1000);

/** 單一代號的模擬報價。mode：ok、missing、noTime、noCurrency、stale、future、error。 */
function quote(symbol, state) {
  const entry = { price: 100, currency: 'USD', mode: 'ok', ...state.quotes?.['*'], ...state.quotes?.[symbol] };
  if (entry.mode === 'missing' || entry.mode === 'error') return null;
  const time = entry.mode === 'stale' ? Date.now() - 40 * 86_400_000 : entry.mode === 'future' ? Date.now() + 86_400_000 : entry.time ? Date.parse(entry.time) : Date.now() - 60_000;
  return {
    language: 'en-US', region: 'US', quoteType: 'EQUITY', typeDisp: 'Equity', triggerable: true, symbol, exchange: 'NMS', market: 'us_market', marketState: 'CLOSED', tradeable: false,
    fullExchangeName: 'Demo', exchangeTimezoneName: 'America/New_York', exchangeTimezoneShortName: 'EST', gmtOffSetMilliseconds: -18_000_000, esgPopulated: false, sourceInterval: 15, exchangeDataDelayedBy: 0, priceHint: 2,
    cryptoTradeable: false, firstTradeDateMilliseconds: 345479400000, regularMarketPrice: entry.price,
    ...(entry.mode === 'noCurrency' ? {} : { currency: entry.currency }), ...(entry.mode === 'noTime' ? {} : { regularMarketTime: seconds(time) }),
  };
}

/** 模型替身：按提示內的事實編號寫出符合規則的正文，或按情境模擬各種失敗。 */
function narrative(prompt, mode) {
  const line = (text, factIds = [], evidenceIds = []) => ({ text, factIds, evidenceIds });
  const verified = prompt.includes('不可稱為正式回報') || prompt.includes('投資損益只可引用');
  const holding = /\[(topHoldings\.\d+)\] ((?:匿名證券|匿名加密貨幣|匿名資產)[A-Z]+)佔淨資產/.exec(prompt) ?? /\[(topHoldings\.\d+)\] ([^\s：]+?)佔淨資產/.exec(prompt);
  const body = {
    summary: [verified ? line('流水已核實。') : line('流水未核實，暫不判斷盈虧。')],
    changes: [line('淨資產變化為 {{fact:balances.assetChange}}，包含出入金。', ['balances.assetChange'])],
    health: [line('留意集中程度。'), ...(holding ? [line(`${holding[2]}佔淨資產為{{fact:${holding[1]}}}。`, [holding[1]])] : [])],
    observations: [], actions: [line('必須跟進：確認各帳戶流水。')],
  };
  if (mode === 'forgedAmount') body.summary = [line('本月獲利 HKD 88,888。')];
  if (mode === 'forgedFact') body.changes = [line('淨資產變化為 {{fact:balances.invented}}。', ['balances.invented'])];
  if (mode === 'forgedEvidence') body.observations = [line('示範公司宣佈新產品。', [], ['E-ffffffffff'])];
  if (mode === 'instruction') body.actions = [line('立即買入 NVDA。')];
  if (mode === 'schema') delete body.health;
  return mode === 'notJson' ? '以下是本月分析：表現理想。' : mode === 'truncatedJson' ? JSON.stringify(body).slice(0, -20) : JSON.stringify(body);
}
let calls = 0;
async function anthropic(body, signal, state) {
  const modes = [state.model ?? 'good'].flat();
  const mode = modes[Math.min(calls, modes.length - 1)];
  calls += 1;
  if (state.modelReset !== anthropic.reset) { anthropic.reset = state.modelReset; calls = 1; return anthropic.call(null, body, signal, { ...state, model: modes[0] }); }
  const prompt = body.messages.map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content))).join('\n');
  if (state.modelDelayMs) await new Promise((resolve) => setTimeout(resolve, state.modelDelayMs));
  if (mode === 'quota') return json({ error: { type: 'rate_limit_error', message: 'rate limited' } }, 429);
  if (mode === 'credit') return json({ error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }, 400);
  if (mode === 'busy') return json({ error: { type: 'overloaded_error', message: 'Overloaded' } }, 529);
  if (mode === 'auth') return json({ error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401);
  if (mode === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  if (mode === 'offline') throw new TypeError('fetch failed');
  const done = (text, stop_reason = 'end_turn') => json({ id: 'msg_demo', type: 'message', role: 'assistant', model: body.model, content: text ? [{ type: 'text', text }] : [], stop_reason, usage: { input_tokens: 1, output_tokens: 1 } });
  if (mode === 'refusal') return done('', 'refusal');
  if (mode === 'empty') return done('');
  if (mode === 'cut') return done('未完成', 'max_tokens');
  return done(prompt.includes('factIds') ? narrative(prompt, mode) : '【一句話結論】示範報告：組合結構大致不變。\n\n【後續跟進】示範跟進事項。');
}

async function answer(url, init, state) {
  const { hostname: host, pathname: path, searchParams: query } = url;
  const body = typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null;
  if (host === 'api.anthropic.com') return anthropic(body, init?.signal, state);
  if (host.endsWith('yahoo.com')) {
    if (path.startsWith('/quote/')) return new Response('demo', { headers: { 'set-cookie': 'A3=demo; Domain=.yahoo.com; Path=/; Max-Age=31536000' } });
    if (path.endsWith('/getcrumb')) return new Response('demo-crumb');
    if (path.includes('/finance/quoteSummary/')) return json({ quoteSummary: { result: null, error: { code: 'Not Found', description: 'demo' } } }, 404);
    if (state.yahoo === 'down') return new Response('unavailable', { status: 503 });
    if (path.endsWith('/finance/quote')) {
      const symbols = query.get('symbols').split(',');
      if (state.fx === 'down' && symbols.includes('USDHKD=X')) return new Response('unavailable', { status: 503 });
      const rates = { 'USDHKD=X': state.usdhkd ?? 7.79, 'USDJPY=X': state.usdjpy ?? 156 };
      return json({ quoteResponse: { result: symbols.flatMap((symbol) => { const found = rates[symbol] ? { ...quote(symbol, {}), regularMarketPrice: rates[symbol], quoteType: 'CURRENCY' } : quote(symbol, state); return found ? [found] : []; }), error: null } });
    }
    return new Response('unavailable', { status: 503 });
  }
  if (host.endsWith('coingecko.com')) {
    if (state.coingecko === 'down') return new Response('unavailable', { status: 503 });
    const names = { bitcoin: 'BTC', ethereum: 'ETH' };
    if (path.endsWith('/simple/price')) return json(Object.fromEntries(query.get('ids').split(',').flatMap((id) => {
      const entry = { price: 90_000, mode: 'ok', ...state.quotes?.[names[id] ?? id] };
      return entry.mode === 'missing' ? [] : [[id, { usd: entry.price, ...(entry.mode === 'noTime' ? {} : { last_updated_at: seconds(Date.now()) - 60 }) }]];
    })));
    if (path.endsWith('/search')) { const text = query.get('query').toUpperCase(); return json({ coins: Object.entries(names).filter(([, symbol]) => symbol === text).map(([id, symbol]) => ({ id, name: id, symbol, market_cap_rank: 1 })) }); }
  }
  if (state.official === 'up' && host === 'fred.stlouisfed.org') return new Response(`observation_date,${query.get('id')}\n${Array.from({ length: 40 }, (_, day) => `${new Date(Date.parse('2026-10-25T00:00:00Z') + day * 86_400_000).toISOString().slice(0, 10)},${(4 + day / 100).toFixed(2)}`).join('\n')}\n`, { headers: { 'content-type': 'text/csv' } });
  return new Response('隔離環境：沒有模擬此來源', { status: 503 });
}

const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (local(url.hostname)) return original(input, init);
  const state = scenario();
  const entry = { kind: 'fetch', at: new Date().toISOString(), host: url.hostname, url: String(url), body: typeof init?.body === 'string' ? init.body : null };
  try { const response = await answer(url, init, state); log({ ...entry, status: response.status }); return response; } catch (error) { log({ ...entry, status: error.name }); throw error; }
};
