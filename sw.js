// Service Worker for منصة القرآن الكريم
// Enables instant offline loading, asset caching, and resilience on poor connections.

const CACHE_NAME = 'quran-platform-v4.2';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './favicon.ico?v=4.0',
  './assets/logo.svg?v=4.0',
  './js/app.min.js?v=4.2',
  './js/secondary.min.js?v=4.2',
  './css/icons-extra.min.css?v=4.2',
  './assets/fonts/tajawal-400-ar.woff2',
  './assets/fonts/tajawal-700-ar.woff2',
  './assets/favicon-32.png?v=4.0',
  './assets/favicon-16.png?v=4.0',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png?v=4.0'
];

const MEDIA_HOST_MARKERS = [
  'archive.org',
  'mp3quran.net',
  'quranicaudio.com',
  'islamic.network',
  'everyayah.com',
  'qurango.net',
  'way2quran.com'
];

function fetchWithTimeout(request, timeoutMs = 4000) {
  if (typeof AbortController === 'undefined') return fetch(request);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

function isImmutableStaticRequest(url) {
  const path = url.pathname;
  if (url.search && /[?&]v=\d+\.\d+/i.test(url.search)) return true;
  if (/\.(woff2?|ttf|otf|png|jpg|jpeg|svg|ico|webp)$/i.test(path)) return true;
  if (path.endsWith('/manifest.json')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Cache each core asset independently so one slow/failed file on 2G doesn't drop the rest
      return Promise.allSettled(
        CORE_ASSETS.map((assetUrl) =>
          fetchWithTimeout(new Request(assetUrl, { cache: 'reload' }), 8000)
            .then((res) => (res && res.ok ? cache.put(assetUrl, res) : null))
            .catch(() => null)
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== 'quran-offline-audio') {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // NEVER intercept audio/video/streaming or Range requests:
  // Safari/WebKit/Android WebView break or stall Range streams and live Shoutcast radio when proxied through SW.
  const isMediaExt = /\.(mp3|m4a|aac|ogg|wav|mp4|webm)(\?.*)?$/i.test(url.pathname);
  const isMediaDest = request.destination === 'audio' || request.destination === 'video';
  const isRangeReq = request.headers.has('range');
  const isMediaHost = MEDIA_HOST_MARKERS.some((h) => url.hostname.includes(h));
  const isRadioPath = url.pathname.includes('/radio/');

  if (isMediaDest || isRangeReq || isMediaExt || isMediaHost || isRadioPath) {
    return;
  }

  // For Quranic text API (api.alquran.cloud): Cache-first (Quran text never changes)
  if (url.origin.includes('api.alquran.cloud')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          return fetchWithTimeout(request, 6500).then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          });
        })
      )
    );
    return;
  }

  // For external CDN font/icon assets: Stale-While-Revalidate with timeout protection
  if (url.origin.includes('cdnjs') || url.origin.includes('fonts.googleapis') || url.origin.includes('fonts.gstatic')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cachedResponse) => {
          const fetchPromise = fetchWithTimeout(request, 4500).then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          }).catch(() => cachedResponse);
          return cachedResponse || fetchPromise;
        })
      )
    );
    return;
  }

  // Only cache same-origin app shell resources
  if (url.origin !== self.location.origin) {
    return;
  }

  // Same-origin versioned static bundles, fonts & icons: Cache-First for instant weak-network boot
  if (isImmutableStaticRequest(url)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cachedResponse) => {
          if (cachedResponse) return cachedResponse;
          return fetchWithTimeout(request, 7000).then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(request, networkResponse.clone());
            }
            return networkResponse;
          });
        })
      )
    );
    return;
  }

  // Same-origin HTML navigation: 1.4s fast network timeout -> immediate cache fallback + background update
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = (await cache.match(request)) || (request.mode === 'navigate' ? await cache.match('./index.html') : null);
      const networkPromise = fetch(request).then((response) => {
        if (response && response.ok) {
          cache.put(request, response.clone());
          return response;
        }
        return cached || response;
      });
      event.waitUntil(networkPromise.catch(() => null));

      if (!cached) {
        return networkPromise;
      }

      return Promise.race([
        networkPromise.catch(() => cached),
        new Promise((resolve) => setTimeout(() => resolve(cached), 1400))
      ]);
    })
  );
});
