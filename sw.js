/* ============================================================
 *  강제보충·MGR PWA — 서비스 워커 v2.0.2 (GitHub Pages 정적 배포 전용 · D-flat v2 UI)
 * ------------------------------------------------------------
 *  · 앱 껍데기(HTML)     : Network-First — 열 때마다 새 HTML을 먼저 받고, 오프라인일 때만 캐시로 폴백
 *  · 정적 파일(아이콘·manifest): Cache-First + 백그라운드 갱신
 *  · Apps Script API(체크·PLT·AI·저장) : 절대 캐시하지 않음 (같은 출처가 아니면 손대지 않고 네트워크로 통과)
 *  · POST 요청(쓰기)      : 절대 개입·캐시하지 않음
 *  · SW_VERSION을 올리면 activate 단계에서 이전 버전 캐시를 자동으로 삭제
 * ============================================================ */
const SW_VERSION = 'gangjebocung-pwa-v2.0.2';
const CACHE_PREFIX = 'gangjebocung-shell-';
const CACHE_NAME = CACHE_PREFIX + SW_VERSION;

// 첫 설치 때 미리 받아 둘 앱 껍데기 (오프라인에서도 화면이 뜨도록)
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

// 절대 캐시하면 안 되는 API 호스트 (방어용 — 원래 같은 출처가 아니라서 아래 fetch 핸들러에서 바로 통과됨)
const API_HOSTS = [
  'script.google.com',
  'script.googleusercontent.com',
  'generativelanguage.googleapis.com'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(APP_SHELL.map(function (u) {
        return new Request(u, { cache: 'reload' });
      }));
    }).then(function () {
      return self.skipWaiting(); // 새 버전이 대기하지 않고 바로 적용
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        // 같은 앱의 이전 버전 캐시만 정리 (다른 캐시는 건드리지 않음)
        if (k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE_NAME) return caches.delete(k);
        return Promise.resolve(false);
      }));
    }).then(function () {
      return self.clients.claim(); // 열려 있는 탭도 바로 새 워커가 제어
    })
  );
});

function isApiRequest(url) {
  if (url.pathname.indexOf('/macros/s/') !== -1) return true;
  for (var i = 0; i < API_HOSTS.length; i++) {
    var h = API_HOSTS[i];
    if (url.hostname === h || url.hostname.slice(-(h.length + 1)) === ('.' + h)) return true;
  }
  return false;
}

function putInCache(request, response) {
  if (!response || !response.ok) return;
  var copy = response.clone();
  caches.open(CACHE_NAME).then(function (cache) { cache.put(request, copy); }).catch(function () {});
}

/** HTML: 네트워크 우선 → 실패(오프라인) 시 캐시 폴백 */
function networkFirst(request, fallbackUrl) {
  return fetch(request, { cache: 'no-store' }).then(function (response) {
    putInCache(request, response);
    return response;
  }).catch(function () {
    return caches.match(request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return caches.match(fallbackUrl).then(function (hit2) {
        return hit2 || caches.match('./');
      });
    });
  });
}

/** 아이콘·manifest 같은 정적 파일: 캐시 우선 + 백그라운드에서 최신본으로 갱신 */
function cacheFirst(request) {
  return caches.match(request, { ignoreSearch: true }).then(function (hit) {
    var refresh = fetch(request, { cache: 'no-store' }).then(function (response) {
      putInCache(request, response);
      return response;
    }).catch(function () { return null; });
    if (hit) return hit; // 캐시는 바로 응답하고, 갱신은 백그라운드에서
    return refresh.then(function (response) {
      if (response) return response;
      return new Response('', { status: 504, statusText: 'Offline' });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  // 1) 쓰기(POST 등)는 절대 가로채지 않는다 — 체크·PLT·AI·저장 요청은 항상 실제 네트워크로
  if (request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (err) { return; }

  // 2) 다른 출처(Apps Script API 등)는 절대 캐시하지 않고 그대로 통과
  if (url.origin !== self.location.origin) return;
  if (isApiRequest(url)) return;

  var scopePath = new URL(self.registration.scope).pathname;
  var path = url.pathname;

  // 3) 서비스 워커 스크립트 자체는 브라우저가 직접 갱신하도록 통과
  if (path === scopePath + 'sw.js') return;

  // 4) 앱 껍데기(HTML) → Network-First
  if (request.mode === 'navigate' || path === scopePath || path === scopePath + 'index.html') {
    event.respondWith(networkFirst(request, './index.html'));
    return;
  }

  // 5) 같은 출처의 정적 파일(아이콘·manifest) → Cache-First (+ 백그라운드 갱신)
  event.respondWith(cacheFirst(request));
});
