import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import legacy from '@vitejs/plugin-legacy'

function posOfflineShell() {
  let config;
  return {
    name: 'pos-offline-shell',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async closeBundle() {
      const output = resolve(config.root, config.build.outDir);
      const html = await readFile(resolve(output, 'index.html'), 'utf8');
      const worker = await readFile(resolve(config.root, 'src/lib/posOfflineWorker.js'), 'utf8');
      const files = ['index.html', 'move-logo.png', ...Array.from(html.matchAll(/\b(?:src|href)="([^"]+)"/g), match => match[1])
        .filter(url => url.startsWith(config.base))
        .map(url => url.slice(config.base.length))];
      const version = createHash('sha256').update(html).update(worker).digest('hex').slice(0, 16);
      await writeFile(resolve(output, 'offline-worker.js'), worker.replace('/*POS_OFFLINE_SHELL*/ null', JSON.stringify({ version, files: [...new Set(files)] })));
    },
  };
}

export default defineConfig({
  base: '/pos-calculator-web/',
  plugins: [
    react(),
    posOfflineShell(),
    // 구형 Samsung Internet / Android Chrome 호환 — 흰 화면 버그 fix
    // 모던 빌드는 그대로 + 레거시 빌드(SystemJS) 폴리필 자동 주입
    legacy({
      targets: ['defaults', 'Samsung >= 8', 'Android >= 7', 'iOS >= 11'],
      modernPolyfills: true, // 모던 브라우저도 동적 import 안정성 ↑
      renderLegacyChunks: true,
    }),
  ],
  resolve: {
    alias: { '@': '/src' }
  },
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      output: {
        // Tesseract의 모델 요청 파일명은 eng.traineddata.gz로 고정되어 있다.
        assetFileNames: (asset) => asset.names.includes('eng.traineddata.gz')
          ? 'assets/ocr-data-1.0.0/[name][extname]'
          : 'assets/[name]-[hash][extname]',
        manualChunks: {
          // 결제 관리 전용 (지연 로드 대상)
          'exceljs': ['exceljs'],
          'html-to-image': ['html-to-image'],
          // 모니터링 (결제와 무관하게 필요)
          'sentry': ['@sentry/react'],
          // Supabase 클라이언트
          'supabase-js': ['@supabase/supabase-js'],
          // React 생태계 (공통)
          'react-core': ['react', 'react-dom'],
        }
      }
    }
  }
})
