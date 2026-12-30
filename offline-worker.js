const { version, files } = {"version":"bf803180f0907f03","files":["index.html","move-logo.png","assets/AdminPage-legacy-BoN5MF9_.js","assets/index-legacy-BYoWM62y.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-B0ToWf3v.js","assets/user-plus-legacy-DZpCuBvZ.js","assets/upload-legacy-P1Js2Cwd.js","assets/database-legacy-BtmR4dcE.js","assets/car-legacy-CjiIzSLl.js","assets/trending-down-legacy-dD1femF8.js","assets/file-down-legacy-Dx__GEgT.js","assets/ShippingLabel-legacy-D5gA0qCw.js","assets/layout-grid-legacy-A-ddZqUb.js","assets/CustomerList-legacy-_xMG4_CA.js","assets/BulkPaymentModal-legacy-qYmAiPWq.js","assets/file-spreadsheet-legacy-D8gwRY7A.js","assets/wallet-legacy-D87Tc75Z.js","assets/file-image-legacy-BTAZWhHa.js","assets/PaymentEditModal-legacy-DrqSbWCH.js","assets/BurnwayStock-legacy-CyoRPYF1.js","assets/StockOverview-legacy-Cqp9TAYr.js","assets/AdminPage-D1Z8Z47j.js","assets/index-Dd2jdAz8.js","assets/index-CtRHoUx-.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-D32RK68p.js","assets/user-plus-DbmbldSU.js","assets/upload-BAp3_dEn.js","assets/database-D4piqosH.js","assets/car-IPSln71g.js","assets/trending-down-CaoWF-8k.js","assets/file-down-BI4F2Qbq.js","assets/ShippingLabel-sZKDxqfM.js","assets/layout-grid-7NBNf7NO.js","assets/CustomerList-DLq524p6.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-DSwBjArH.js","assets/file-spreadsheet-cDV5tNYc.js","assets/wallet-CyRc77a7.js","assets/file-image-cNyME93L.js","assets/PaymentEditModal-zKTasQsA.js","assets/BurnwayStock-BJFb2BBH.js","assets/StockOverview-DfM3fdvC.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
const prefix = 'move-pos-static-';
const cacheName = prefix + version;
const indexUrl = new URL('index.html', self.registration.scope).href;
const scopedFiles = new Set(files.map(file => new URL(file, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll([...scopedFiles].map(url => new Request(url, { cache: url.includes('/assets/') ? 'force-cache' : 'reload' })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function loadIndex(request) {
  const cache = await caches.open(cacheName);
  const fallback = await cache.match(indexUrl);
  const controller = fallback ? new AbortController() : null;
  const timer = controller && setTimeout(() => controller.abort(), 1200);
  try {
    const response = await fetch(request, controller ? { signal: controller.signal } : undefined);
    return response.ok ? response : (fallback || response);
  } catch (error) {
    if (fallback) return fallback;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin) return;
  if (event.request.mode === 'navigate' && (url.pathname === scope.pathname || url.pathname === new URL(indexUrl).pathname)) {
    event.respondWith(loadIndex(event.request));
  } else if (scopedFiles.has(url.href)) {
    event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(url.href, { ignoreVary: true })) || fetch(event.request)));
  }
});
