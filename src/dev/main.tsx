import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { axisCount, landmarkIndices } from '../engine/config';
import { EnvCheck } from '../shared/EnvCheck';

// 개발 빌드 (정확도 확인, 기준값 조정). 카메라와 관절 표시는 단계 1에서 만든다.
function Dev() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 16, maxWidth: 640 }}>
      <h1>개발 빌드</h1>
      <p>
        관절 {landmarkIndices().length}개 ({landmarkIndices().join(', ')}), 축 {axisCount()}개
      </p>
      <h2>환경 점검</h2>
      <EnvCheck />
      <p>
        <a href="./index.html">앱 빌드로 이동</a>
      </p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Dev />
  </StrictMode>,
);
