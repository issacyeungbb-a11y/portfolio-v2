import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 分析頁的隔離瀏覽器檢查：使用正式的分析頁程式碼，只把 Firebase 套件換成本頁記憶體的假資料。
 * 不讀取任何環境檔；輸出只供本機檢查，不會部署。
 */
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const demo = Object.fromEntries(['API_KEY', 'AUTH_DOMAIN', 'PROJECT_ID', 'STORAGE_BUCKET', 'MESSAGING_SENDER_ID', 'APP_ID']
  .map((name) => [`import.meta.env.VITE_FIREBASE_${name}`, JSON.stringify('demo')]));

export default defineConfig({
  root: 'preview/analysis-page',
  base: './',
  publicDir: false,
  envDir: 'no-environment-files',
  envPrefix: 'ANALYSIS_PAGE_CHECK_ONLY_',
  define: { ...demo, 'import.meta.env.VITE_REPORT_V2': JSON.stringify('true') },
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^firebase\/(app|auth|firestore|storage)$/, replacement: local('./preview/analysis-page/fakeFirebase.ts') },
      { find: 'jspdf', replacement: local('./preview/report-v2/pdfStub.ts') },
    ],
  },
  build: { outDir: '../../dist-analysis-page-check', emptyOutDir: true, modulePreload: { polyfill: false } },
});
