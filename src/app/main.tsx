import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { EnvCheck } from '../shared/EnvCheck';

// 앱 빌드 (감독관 화면). 화면은 단계 6에서 만든다.
function App() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 16, maxWidth: 640 }}>
      <h1>시험 감독 보조</h1>
      <p>감독관 화면은 단계 6에서 만들 예정입니다.</p>
      <h2>환경 점검</h2>
      <EnvCheck />
      <p>
        <a href="./dev.html">개발 빌드로 이동</a>
      </p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
