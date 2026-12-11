import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

// 앱 빌드 (감독관 화면)
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
