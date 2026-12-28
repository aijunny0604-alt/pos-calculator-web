const { version, files } = {"version":"b4bfdac66cd4b9ee","files":["index.html","move-logo.png","assets/AdminPage-legacy-DzOOnzfP.js","assets/index-legacy-e-FcH20T.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-B-THa24Y.js","assets/user-plus-legacy-CSt4SUL6.js","assets/upload-legacy-Bc4vBFko.js","assets/database-legacy-fHDuPe9k.js","assets/car-legacy-DZZgADTP.js","assets/trending-down-legacy-I0iugYal.js","assets/file-down-legacy-C45YZXh6.js","assets/ShippingLabel-legacy-CJ9Jj1ri.js","assets/layout-grid-legacy-C4XtKewp.js","assets/CustomerList-legacy-CrLZ5UaP.js","assets/BulkPaymentModal-legacy-D4XnQk3J.js","assets/file-spreadsheet-legacy-zF-rwsSY.js","assets/wallet-legacy-kghxJ5Td.js","assets/file-image-legacy-D48UkzyR.js","assets/PaymentEditModal-legacy-CEDEjQnT.js","assets/BurnwayStock-legacy-BycemThN.js","assets/StockOverview-legacy-J09S4bqx.js","assets/AdminPage-D6vpuuoR.js","assets/index-lFuBQ82m.js","assets/index-14x_V-LX.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-C5Gf_IRw.js","assets/user-plus-DV-TaGHJ.js","assets/upload-LTSAa6-r.js","assets/database-D5WZsovt.js","assets/car-B9_LUVE3.js","assets/trending-down-BUvePMGY.js","assets/file-down-DrrRlmy8.js","assets/ShippingLabel-C0LaRrLI.js","assets/layout-grid-X4C-2BnK.js","assets/CustomerList-BqcOmmsF.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-DJzMsdqE.js","assets/file-spreadsheet-BRBKb85b.js","assets/wallet-BLj3DZ52.js","assets/file-image-neoZON2C.js","assets/PaymentEditModal-BL7a8rTP.js","assets/BurnwayStock-DCwj63Ry.js","assets/StockOverview-BQ5WH1kA.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
