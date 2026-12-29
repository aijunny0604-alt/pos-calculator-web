const { version, files } = {"version":"de9ac7eab6452925","files":["index.html","move-logo.png","assets/AdminPage-legacy-DhPjoD47.js","assets/index-legacy-Cy_zXFJr.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-5NNyIBzs.js","assets/user-plus-legacy-Bq9wYrpI.js","assets/upload-legacy-BJ3GKp2D.js","assets/database-legacy-jV2Q7g8z.js","assets/car-legacy-D4eGsBuv.js","assets/trending-down-legacy-Dsbu-IlF.js","assets/file-down-legacy-GzpZQ7R_.js","assets/ShippingLabel-legacy-x_Mh8wtS.js","assets/layout-grid-legacy-B53X83Fi.js","assets/CustomerList-legacy-DdrRhrKP.js","assets/BulkPaymentModal-legacy-CjlpvkUv.js","assets/file-spreadsheet-legacy-D_dZUgtx.js","assets/wallet-legacy-C6ZoiLKP.js","assets/file-image-legacy-C1h4bjlH.js","assets/PaymentEditModal-legacy-BAp8ySJN.js","assets/BurnwayStock-legacy-BF978FOy.js","assets/StockOverview-legacy-YkRXXRWi.js","assets/AdminPage-DdoYmyVU.js","assets/index-2AR21oKs.js","assets/index-Dbte_MqN.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-CiUSimQr.js","assets/user-plus-Cs-faG4m.js","assets/upload-CEHmomlB.js","assets/database-V1D2Sj9r.js","assets/car-BRVdfYxp.js","assets/trending-down-B5lPu5Sc.js","assets/file-down-DyADeGMz.js","assets/ShippingLabel-D00GTKna.js","assets/layout-grid-7xH_J7dz.js","assets/CustomerList-l-DUZiGO.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-BQUqzJG-.js","assets/file-spreadsheet-DT1Qda2p.js","assets/wallet-DPafjCIr.js","assets/file-image-fss39v75.js","assets/PaymentEditModal-DxDH1jYy.js","assets/BurnwayStock-C5zQAVWe.js","assets/StockOverview-DqxPOKjT.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
