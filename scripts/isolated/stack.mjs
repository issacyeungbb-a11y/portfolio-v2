/** 啟動及停止隔離環境：登入及資料庫模擬器、本機網站。可用 clock 為整個環境（包括模擬器）設定日期。 */
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const PROJECT = 'demo-portfolio';
export const ACCESS_CODE = 'isolated-access-code';
export const CRON_SECRET = 'isolated-cron-secret';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const until = async (check, label, ms = 40_000) => { const end = Date.now() + ms; for (;;) { try { if (await check()) return; } catch { /* 尚未就緒 */ } if (Date.now() > end) throw new Error(`${label}未能啟動`); await new Promise((done) => setTimeout(done, 200)); } };
const stop = (child) => new Promise((done) => { if (child.exitCode !== null || child.signalCode !== null) { done(); return; } child.once('exit', done); process.kill(-child.pid, 'SIGTERM'); setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* 已結束 */ } }, 8_000).unref(); });
/** 環境變數只取執行所需者；不會把本機其他憑證帶入。 */
const clean = Object.fromEntries(['PATH', 'HOME', 'LANG', 'TMPDIR'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));

export async function startStack({ name, firebaseTools, ports: base = 8400, clock }) {
  const dir = resolve(process.env.ISOLATED_DIR ?? join(repo, '.isolated'), name);
  mkdirSync(dir, { recursive: true });
  const ports = { firestore: base, auth: base + 1, hub: base + 2, logging: base + 3, web: base + 4, ws: base + 5 };
  copyFileSync(join(repo, 'firebase/firestore.rules'), join(dir, 'firestore.rules'));
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({ firestore: { rules: 'firestore.rules' }, emulators: { singleProjectMode: false, ui: { enabled: false }, hub: { port: ports.hub, host: '127.0.0.1' }, logging: { port: ports.logging, host: '127.0.0.1' }, firestore: { port: ports.firestore, host: '127.0.0.1', websocketPort: ports.ws }, auth: { port: ports.auth, host: '127.0.0.1' } } }));
  // clock 為相對現時的秒數；整個環境使用同一時鐘，伺服器時間戳亦一致。
  const library = join(dir, 'clock.so');
  if (clock) execFileSync('gcc', ['-O2', '-shared', '-fPIC', '-o', library, join(repo, 'scripts/isolated/clock.c')]);
  const time = clock ? { LD_PRELOAD: library, ISOLATED_CLOCK: String(clock) } : {};
  const out = openSync(join(dir, 'emulators.log'), 'w');
  const emulators = spawn(process.execPath, [firebaseTools, 'emulators:start', '--only', 'firestore,auth', '--project', PROJECT], { cwd: dir, detached: true, stdio: ['ignore', out, out], env: { ...clean, ...(process.env.ISOLATED_JAVA_HOME ? { JAVA_HOME: process.env.ISOLATED_JAVA_HOME, PATH: `${process.env.ISOLATED_JAVA_HOME}/bin:${process.env.PATH}` } : {}), ...time, CI: '1', FIREBASE_CLI_DISABLE_UPDATE_CHECK: '1' } });
  const hosts = { FIRESTORE_EMULATOR_HOST: `127.0.0.1:${ports.firestore}`, FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${ports.auth}` };
  const state = join(dir, 'state.json');
  const log = join(dir, 'outgoing.jsonl');
  const setState = (value) => writeFileSync(state, JSON.stringify(value));
  setState({}); writeFileSync(log, '');
  await until(async () => (await fetch(`http://${hosts.FIRESTORE_EMULATOR_HOST}/`)).ok && (await fetch(`http://${hosts.FIREBASE_AUTH_EMULATOR_HOST}/`)).ok, '模擬器');
  let server;
  let count = 0;
  const now = () => Date.now() + (clock ?? 0) * 1000;
  return {
    dir, hosts, setState, now, origin: `http://127.0.0.1:${ports.web}`,
    outgoing: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    clearOutgoing: () => writeFileSync(log, ''),
    serverLog: () => readFileSync(join(dir, `server-${count}.log`), 'utf8'),
    /** 切換程式版本或環境變數時，只重開網站；資料庫不變。 */
    async serve({ root, build, env = {} }) {
      if (server) await stop(server);
      count += 1;
      const file = openSync(join(dir, `server-${count}.log`), 'w');
      server = spawn(process.execPath, ['--import', join(repo, 'scripts/isolated/sandbox.mjs'), join(repo, 'scripts/isolated/server.mjs')], { cwd: dir, detached: true, stdio: ['ignore', file, file], env: {
        ...clean, ...time, ...hosts, ISOLATED_STATE: state, ISOLATED_LOG: log, ISOLATED_ROOT: root, ISOLATED_API: join(root, 'node_modules', `.isolated-${build.split('/').at(-1)}`), ISOLATED_DIST: join(build, 'dist'), ISOLATED_PORT: String(ports.web),
        FIREBASE_ADMIN_PROJECT_ID: PROJECT, FIREBASE_ADMIN_CLIENT_EMAIL: `demo@${PROJECT}.iam.gserviceaccount.com`, FIREBASE_ADMIN_PRIVATE_KEY: pem, GCLOUD_PROJECT: PROJECT, PORTFOLIO_ACCESS_CODE: ACCESS_CODE, CRON_SECRET, AI_PRICE_FALLBACK_ENABLED: '0', ...env,
      } });
      await until(async () => (await fetch(`http://127.0.0.1:${ports.web}/__ready`)).ok, '網站');
    },
    async close() { if (server) await stop(server); await stop(emulators); },
  };
}
