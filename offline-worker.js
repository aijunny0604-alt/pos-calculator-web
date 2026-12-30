const { version, files } = {"version":"74f0347720f95fd9","files":["index.html","move-logo.png","assets/AdminPage-legacy-BJlQEJI6.js","assets/index-legacy-CKyzCXnl.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-Cj3pX0Um.js","assets/user-plus-legacy-B0h4DXYV.js","assets/upload-legacy-C7MDF9_X.js","assets/database-legacy-CV8zY_Hs.js","assets/car-legacy-ClF1ZoO-.js","assets/trending-down-legacy-Do7tNRDn.js","assets/file-down-legacy-AAHH-0-N.js","assets/ShippingLabel-legacy-BX3rRftA.js","assets/layout-grid-legacy-CU85MvlV.js","assets/CustomerList-legacy-BZ1t2vEJ.js","assets/BulkPaymentModal-legacy-COUc-q_D.js","assets/file-spreadsheet-legacy-D1jCkfxG.js","assets/wallet-legacy-DURbHf_F.js","assets/file-image-legacy-_wzQuco-.js","assets/PaymentEditModal-legacy-LV9c28wo.js","assets/BurnwayStock-legacy-BZ0r4BIF.js","assets/StockOverview-legacy-cel_U3pH.js","assets/AdminPage-nrvB5ig5.js","assets/index-CUu1sIrx.js","assets/index-DNRMLJV8.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-C3ZIK8Sc.js","assets/user-plus-DvvQE1nX.js","assets/upload-DSAOcOdy.js","assets/database-0cbkKRSI.js","assets/car-CpbH9rx1.js","assets/trending-down-Bw03F5e5.js","assets/file-down-quulqeW6.js","assets/ShippingLabel-Bv1HHwOs.js","assets/layout-grid-B0D98dAD.js","assets/CustomerList-Cr0m2o93.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-qKktDgMC.js","assets/file-spreadsheet-DD0UGZf-.js","assets/wallet-GHEO8z_y.js","assets/file-image-CSQNK7Vg.js","assets/PaymentEditModal-COlCK-FH.js","assets/BurnwayStock-Z1DzmzpH.js","assets/StockOverview-CsOswo7U.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
