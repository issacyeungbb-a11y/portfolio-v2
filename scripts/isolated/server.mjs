/** 隔離環境的本機網站：真實前端檔案及真實接口處理函數，沿用 vercel.json 的改寫規則。只接受本機連線。 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const { ISOLATED_API, ISOLATED_DIST, ISOLATED_ROOT, ISOLATED_PORT } = process.env;
if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '') || !/^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '')) throw new Error('必須使用本機模擬器，已停止。');
if (!String(process.env.FIREBASE_ADMIN_PROJECT_ID).startsWith('demo-')) throw new Error('只可使用 demo- 專案，已停止。');
const rewrites = JSON.parse(readFileSync(join(ISOLATED_ROOT, 'vercel.json'), 'utf8')).rewrites;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const handlers = new Map();
const handler = async (name) => {
  if (!handlers.has(name)) handlers.set(name, (await import(pathToFileURL(join(ISOLATED_API, `${name}.mjs`)))).default);
  return handlers.get(name);
};
createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/__ready') { response.end('ok'); return; }
    const rule = rewrites.find((entry) => entry.source === url.pathname && entry.destination.startsWith('/api/'));
    if (rule) { const target = new URL(rule.destination, url); for (const [key, value] of url.searchParams) target.searchParams.append(key, value); request.url = target.pathname + target.search; }
    const name = /^\/api\/([a-z-]+)$/.exec(new URL(request.url, url).pathname)?.[1];
    if (name) {
      if (!existsSync(join(ISOLATED_API, `${name}.mjs`))) { response.writeHead(404).end(); return; }
      await (await handler(name))(request, response);
      return;
    }
    const path = join(ISOLATED_DIST, normalize(url.pathname));
    const file = path.startsWith(ISOLATED_DIST) && existsSync(path) && statSync(path).isFile() ? path : join(ISOLATED_DIST, 'index.html');
    response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(response);
  } catch (error) { console.error(error); if (!response.headersSent) response.writeHead(500); response.end(); }
}).listen(Number(ISOLATED_PORT), '127.0.0.1');
