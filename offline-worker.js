const { version, files } = {"version":"f016825b19294eee","files":["index.html","move-logo.png","assets/AdminPage-legacy-B3GeS-Vf.js","assets/index-legacy-aUpglOn7.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-JQVKcZmi.js","assets/user-plus-legacy-yV56uW2-.js","assets/upload-legacy-5zkLCXBM.js","assets/database-legacy-DVUgg7YD.js","assets/car-legacy-Oa2vNKDk.js","assets/trending-down-legacy-BCgAURM9.js","assets/file-down-legacy-CW6CAzoP.js","assets/ShippingLabel-legacy-3R4DBh0m.js","assets/layout-grid-legacy-RzzJdk85.js","assets/CustomerList-legacy-CBUWrY9d.js","assets/BulkPaymentModal-legacy-CETfmaCe.js","assets/file-spreadsheet-legacy-C6vHqrU6.js","assets/wallet-legacy-B5eov2KJ.js","assets/file-image-legacy-CAlOdFC3.js","assets/PaymentEditModal-legacy-BMsj4ltR.js","assets/BurnwayStock-legacy-BMaxCj0G.js","assets/StockOverview-legacy-D1Vswhuq.js","assets/AdminPage-DBrXXC5c.js","assets/index-BshWBtap.js","assets/index-RpZXov3I.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-DSke4Kz4.js","assets/user-plus-D8qD73Nj.js","assets/upload-CS__Uwlv.js","assets/database-D23T2R8Y.js","assets/car-D38Y5Vp0.js","assets/trending-down-D7qp39As.js","assets/file-down-BzsOxbEE.js","assets/ShippingLabel-B7A7nhOc.js","assets/layout-grid-CBoCh4yZ.js","assets/CustomerList-Rr821hUy.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-nzkHgvD4.js","assets/file-spreadsheet-Cdh17eBr.js","assets/wallet-iThrohHQ.js","assets/file-image-B4YCNf6b.js","assets/PaymentEditModal-BPN3ocE7.js","assets/BurnwayStock-BPKsTfM7.js","assets/StockOverview-D5wutj7H.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
