/**
 * 把指定版本的真實前端及接口建置成隔離版本。用法：node build.mjs <程式根目錄> <輸出目錄> [前端新版開關 true/false]
 * 前端唯一的改動是連接本機模擬器；接口沒有改動。不讀取任何環境檔。
 */
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import react from '@vitejs/plugin-react';

const [root, out, reportV2 = 'false'] = [resolve(process.argv[2]), resolve(process.argv[3]), process.argv[4]];
const demo = { API_KEY: 'demo-key', AUTH_DOMAIN: 'demo.invalid', PROJECT_ID: 'demo-portfolio', STORAGE_BUCKET: 'demo.invalid', MESSAGING_SENDER_ID: '0', APP_ID: 'demo' };
const routes = (await readdir(join(root, 'api'))).filter((name) => name.endsWith('.ts'));
await Promise.all([
  build({ entryPoints: routes.map((name) => join(root, 'api', name)), outdir: join(root, 'node_modules', `.isolated-${out.split('/').at(-1)}`), outExtension: { '.js': '.mjs' }, bundle: true, splitting: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'error' }),
  viteBuild({
    root, configFile: false, envDir: join(out, 'no-environment-files'), logLevel: 'error',
    define: { ...Object.fromEntries(Object.entries(demo).map(([name, value]) => [`import.meta.env.VITE_FIREBASE_${name}`, JSON.stringify(value)])), 'import.meta.env.VITE_REPORT_V2': JSON.stringify(reportV2) },
    plugins: [react(), {
      name: 'use-local-emulators', enforce: 'pre',
      transform(code, id) {
        if (!id.split('?')[0].endsWith('/src/lib/firebase/client.ts')) return null;
        return `${code}\nimport { connectAuthEmulator } from 'firebase/auth';\nimport { connectFirestoreEmulator } from 'firebase/firestore';\n// 模擬器埠號與網站埠號相連（見 stack.mjs），同一份建置可供多組環境同時使用。\nconst base = Number(location.port) - 4;\nconnectAuthEmulator(firebaseAuth!, 'http://127.0.0.1:' + (base + 1), { disableWarnings: true });\nconnectFirestoreEmulator(firebaseDb!, '127.0.0.1', base);\n`;
      },
    }],
    build: { outDir: join(out, 'dist'), emptyOutDir: true },
  }),
]);
console.log(join(root, 'node_modules', `.isolated-${out.split('/').at(-1)}`));
