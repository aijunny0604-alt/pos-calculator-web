const { version, files } = {"version":"ef341d83bbbdda3c","files":["index.html","move-logo.png","assets/AdminPage-legacy-By3AL4ns.js","assets/index-legacy-BUsvJfHm.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-DXNPSRHn.js","assets/user-plus-legacy-Cef0dYe3.js","assets/upload-legacy-BI1paaeJ.js","assets/database-legacy-D_0UrWRV.js","assets/car-legacy-AHrPlyYx.js","assets/trending-down-legacy-CUFYsTa-.js","assets/file-down-legacy-DE6kQGKT.js","assets/ShippingLabel-legacy-DhccSkcF.js","assets/layout-grid-legacy-B5Da-Ojj.js","assets/CustomerList-legacy-W3OgpIxL.js","assets/BulkPaymentModal-legacy-5qO5tG8z.js","assets/file-spreadsheet-legacy-DGsOyFus.js","assets/wallet-legacy-CK-BCCzs.js","assets/file-image-legacy-C6NBk28B.js","assets/PaymentEditModal-legacy-BlLaPste.js","assets/BurnwayStock-legacy-xH1dzekP.js","assets/StockOverview-legacy-PSv3JEQe.js","assets/AdminPage-B7DI1jvy.js","assets/index-BU83VkF5.js","assets/index-BnSEBBVn.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-C_vgSIsl.js","assets/user-plus-BYQXyjpT.js","assets/upload-CDB72lST.js","assets/database-CqQLfhjV.js","assets/car-277mADLr.js","assets/trending-down-BCAqyjJV.js","assets/file-down-B6rXWmoY.js","assets/ShippingLabel-DK4dDQpw.js","assets/layout-grid-DHuQ0l9m.js","assets/CustomerList-ByZxStHk.js","assets/BulkPaymentModal-CgdX_nuA.js","assets/file-spreadsheet-BcyQXAV7.js","assets/wallet-BN8--QV4.js","assets/file-image-YOCt-hFa.js","assets/PaymentEditModal-BqFg_pBD.js","assets/BurnwayStock-BvAfq1Ua.js","assets/StockOverview-DBs5Mrkr.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
