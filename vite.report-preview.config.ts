import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 投資月報 2.0 的獨立模擬預覽。
 * 刻意不讀取任何環境檔或環境變數，亦不包含接口，確保輸出只有靜態檔案。
 */
export default defineConfig({
  root: 'preview/report-v2',
  base: './',
  publicDir: false,
  // 指向不存在的資料夾，令根目錄的環境檔不會被讀取。
  envDir: 'no-environment-files',
  envPrefix: 'REPORT_V2_PREVIEW_ONLY_',
  plugins: [react()],
  resolve: { alias: { jspdf: fileURLToPath(new URL('./preview/report-v2/pdfStub.ts', import.meta.url)) } },
  build: { outDir: '../../dist-report-preview', emptyOutDir: true, modulePreload: { polyfill: false } },
});
