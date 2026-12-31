const { version, files } = {"version":"4e74a3c8e3300d6f","files":["index.html","move-logo.png","assets/AdminPage-legacy-u5K4aO7k.js","assets/index-legacy-nC6UxNKB.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-C-WfBN23.js","assets/user-plus-legacy-DLDcwMBa.js","assets/upload-legacy-CyaOQEum.js","assets/database-legacy-Hdf5h-_P.js","assets/car-legacy-CSH3vPE0.js","assets/trending-down-legacy-DkCacT4S.js","assets/file-down-legacy-CsdR3xfB.js","assets/ShippingLabel-legacy-FOazgIoS.js","assets/layout-grid-legacy-yItjbyPR.js","assets/CustomerList-legacy-DN8eRBM_.js","assets/BulkPaymentModal-legacy-q9tP3iIR.js","assets/file-spreadsheet-legacy-BLwwmdA5.js","assets/wallet-legacy-BraqKY74.js","assets/file-image-legacy-DoLBmk2f.js","assets/PaymentEditModal-legacy-CxCi93Yu.js","assets/BurnwayStock-legacy-D-A2Na1H.js","assets/StockOverview-legacy-aK-fU8_P.js","assets/AdminPage-Cy82r80d.js","assets/index-BBDBy636.js","assets/index-RpZXov3I.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-dw0if_BA.js","assets/user-plus-BvXW-116.js","assets/upload-DUXSzYKJ.js","assets/database-CVPUtkpS.js","assets/car-Da9URtKN.js","assets/trending-down-DCMMeNy4.js","assets/file-down-Ccw9buhj.js","assets/ShippingLabel-CzQR7dsG.js","assets/layout-grid-urCI22yd.js","assets/CustomerList-DYqaXlBW.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-BJI_-M_F.js","assets/file-spreadsheet-7iULd1AC.js","assets/wallet-BxA1Ey8A.js","assets/file-image-DzCj52n4.js","assets/PaymentEditModal-he_kOC9C.js","assets/BurnwayStock-CdolR98L.js","assets/StockOverview-CowrfwQb.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
