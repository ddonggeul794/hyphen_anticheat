import { resolve } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const RELAY_PORT = 8787;

// 개발 서버를 켜면 중계 서버(단계 7)도 함께 켠다. 휴대폰은 https://<PC 주소>:5173 의 /relay 로 붙는다 (같은 인증서).
function devRelay(): Plugin {
  return {
    name: 'dev-relay',
    apply: 'serve',
    async configureServer() {
      if (process.env.VITEST) return;
      try {
        // @ts-ignore 서버는 순수 JS
        const { startRelay } = await import('./server/relay.js');
        await startRelay({ port: RELAY_PORT });
        console.log(`  중계 서버: wss://<이 주소>/relay → 포트 ${RELAY_PORT}`);
      } catch {
        console.log(`  중계 서버: 포트 ${RELAY_PORT}가 이미 쓰는 중 (npm run server로 따로 켠 것을 씀)`);
      }
    },
  };
}

// base: GitHub Pages 배포 시 `npm run build:pages`가 --base=/hyphen_anticheat/ 로 덮어쓴다.
export default defineConfig({
  base: './',
  // 휴대폰에서 카메라(getUserMedia)를 쓰려면 HTTPS가 필요하다. 개발용 자체 서명 인증서를 쓴다.
  plugins: [react(), basicSsl(), devRelay()],
  server: {
    host: true,
    port: 5173,
    proxy: { '/relay': { target: `ws://localhost:${RELAY_PORT}`, ws: true } },
  },
  preview: { host: true, port: 4173 },
  build: {
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'), // 앱 빌드 (감독관 화면)
        dev: resolve(import.meta.dirname, 'dev.html'), // 개발 빌드 (정확도 확인)
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
  },
});
