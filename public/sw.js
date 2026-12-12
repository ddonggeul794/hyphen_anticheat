// 설치형 웹앱용 서비스 워커. 앱 파일(화면 코드·모델·wasm·아이콘)만 이 기기에 저장해 두 번째 실행부터 빨리 뜨게 한다.
// 영상·좌표·로그는 다루지 않는다. 중계 서버 연결(wss)과 다른 주소 요청은 건드리지 않는다.
const CACHE = 'anticheat-v2'; // 아이콘을 바꿔서 올림

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // 이름에 해시가 붙은 빌드 파일, 버전이 고정된 모델·wasm, 아이콘: 저장본 먼저
  if (/\/assets\/|\/models\/|\/icons\//.test(path)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  // 화면(html)·manifest: 새 버전을 먼저 받고, 안 되면 저장본
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      return (await cache.match(req)) ?? Response.error();
    }
  })());
});
