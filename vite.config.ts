import { resolve } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// base: GitHub Pages 배포 시 `npm run build:pages`가 --base=/hyphen_anticheat/ 로 덮어쓴다.
export default defineConfig({
  base: './',
  // 휴대폰에서 카메라(getUserMedia)를 쓰려면 HTTPS가 필요하다. 개발용 자체 서명 인증서를 쓴다.
  plugins: [react(), basicSsl()],
  server: { host: true, port: 5173 },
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
