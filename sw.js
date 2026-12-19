/* 링고포켓 AI 서비스 워커 — 한 번 열어 두면 인터넷 없이도 앱이 실행되게 합니다.
 * - 앱 화면(index.html): 인터넷이 되면 항상 최신, 안 되면 저장본
 * - 단어 데이터(data/*.json): 최신 우선, 끊기면 저장본 (앱은 IndexedDB에도 따로 보관)
 * - 디자인·엑셀·PDF 라이브러리(CDN): 저장본 우선 + 뒤에서 갱신
 * - AI(Gemini·OpenAI) 요청은 건드리지 않음
 * 새 버전을 올리면 make_webapp.py가 아래 VERSION을 바꿔 옛 저장본을 정리합니다. */
const VERSION = 'lingopocket-20261220013156';
const SHELL = ['./', './index.html', './app.css', './adaptive-it.js', './academy-tutor.js', './curriculum-guardrail.js', './graph-linker.js', './local-search.js', './offline-mode.js', './manifest.webmanifest'];
// 아이콘은 icons/ 폴더에 있을 수도, 폴더 없이 올렸을 수도 있어 둘 다 시도 (없는 쪽은 건너뜀)
const OPTIONAL = ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].flatMap(f => ['./icons/' + f, './' + f]);
const CDN = [
  'https://cdn.tailwindcss.com',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
];
const CDN_HOSTS = ['cdn.tailwindcss.com', 'cdn.sheetjs.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all([...SHELL, ...OPTIONAL].map(u => cache.add(u).catch(() => {})));
    await Promise.all(CDN.map(async (url) => {
      try {
        const res = await fetch(url, { mode: 'no-cors' });
        await cache.put(url, res);
      } catch (e) {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('lingopocket-') && k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

async function networkFirst(req, cacheKey, timeoutMs) {
  const cache = await caches.open(VERSION);
  try {
    const res = await withTimeout(fetch(req), timeoutMs);
    if (res && res.ok) cache.put(cacheKey || req, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(cacheKey || req, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  const update = fetch(req).then(res => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  return hit || (await update) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname.endsWith('/')) {
      event.respondWith(networkFirst(req, './index.html', 4000));
      return;
    }
    if (url.pathname.endsWith('.json')) { // 단어 데이터 (data/ 폴더 또는 같은 위치)
      event.respondWith(networkFirst(req, null, 15000));
      return;
    }
    event.respondWith(caches.match(req).then(hit => hit || fetch(req)));
    return;
  }
  if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req));
  }
  // 그 밖(Gemini·OpenAI API 등)은 브라우저가 직접 처리
});
