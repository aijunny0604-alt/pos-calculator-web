const { version, files } = {"version":"e985e31fdc5317ee","files":["index.html","move-logo.png","assets/AdminPage-legacy-BJ9m9YLU.js","assets/index-legacy-y9m-m4VU.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-B9spGfHx.js","assets/user-plus-legacy-FvPoOncV.js","assets/upload-legacy-_7dwNEBq.js","assets/database-legacy-6pykJASR.js","assets/car-legacy-DdT0etWQ.js","assets/trending-down-legacy-DZXVqjPO.js","assets/file-down-legacy-B2UjQUh9.js","assets/ShippingLabel-legacy-CpHGFgQR.js","assets/layout-grid-legacy-D8fq_kf3.js","assets/CustomerList-legacy-DnyuZZCv.js","assets/BulkPaymentModal-legacy-DsOfMIIS.js","assets/file-spreadsheet-legacy-BksMt-i5.js","assets/wallet-legacy-C1XBQECV.js","assets/file-image-legacy-BMqXQM1o.js","assets/PaymentEditModal-legacy-B4iTMcpq.js","assets/BurnwayStock-legacy-D25Kfsbr.js","assets/StockOverview-legacy-CG0MYsUs.js","assets/AdminPage-pkRtu5Bg.js","assets/index-CLwIaOkE.js","assets/index-DNRMLJV8.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-HU6pko6r.js","assets/user-plus-CYNuUjZc.js","assets/upload-Dk1JuUid.js","assets/database-QRWvtWjG.js","assets/car-Cg3yMySQ.js","assets/trending-down-yAWJdJor.js","assets/file-down-C470Q7Pf.js","assets/ShippingLabel-CAZ-xBko.js","assets/layout-grid-DSNnl1og.js","assets/CustomerList-Cok5Vbn8.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-B0-YyQZs.js","assets/file-spreadsheet-CnLb4rj4.js","assets/wallet-SctEQ-qc.js","assets/file-image-R7cn0Otr.js","assets/PaymentEditModal-CmKEYCV1.js","assets/BurnwayStock-CO8x9Z7i.js","assets/StockOverview-DLDa7bh0.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
