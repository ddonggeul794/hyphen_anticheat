// 단계 7 중계 서버 실행: `npm run server` (개발) 또는 Render 같은 호스팅 (render.yaml)
// 환경 변수: PORT (기본 8787), ALLOWED_ORIGINS (쉼표 구분, 기본 GitHub Pages 주소. localhost·사설망은 항상 허용)

import { startRelay } from './relay.js';

const port = Number(process.env.PORT) || 8787;
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : undefined;

const relay = await startRelay({ port, allowedOrigins });
console.log(`중계 서버 시작: 포트 ${relay.port} (메시지 내용은 기록하지 않음)`);

const stop = () => relay.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
