const { version, files } = {"version":"283232f8bbaf6922","files":["index.html","move-logo.png","assets/AdminPage-legacy-OjOMHGE_.js","assets/index-legacy-BKZx2ok7.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-DqteUs7W.js","assets/user-plus-legacy-kgdFuU8s.js","assets/upload-legacy-D6z2WHbT.js","assets/database-legacy-7mm_Dwcf.js","assets/car-legacy-CnzIG76u.js","assets/trending-down-legacy-CLpNnCc5.js","assets/file-down-legacy-BIR09duk.js","assets/ShippingLabel-legacy-6sKLTStp.js","assets/layout-grid-legacy-D31aVtne.js","assets/CustomerList-legacy-DOifyA9w.js","assets/BulkPaymentModal-legacy-Dbhg_Dz5.js","assets/file-spreadsheet-legacy-X5PjXinp.js","assets/wallet-legacy-Dnuj0i6a.js","assets/file-image-legacy-B8y1bF9y.js","assets/PaymentEditModal-legacy-CnBTzDES.js","assets/BurnwayStock-legacy-Dnqo--EU.js","assets/StockOverview-legacy-Bbj1dySx.js","assets/AdminPage-B91rNaKK.js","assets/index-Ce2mvWuq.js","assets/index-BT0pIF7s.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-D8wYCXAJ.js","assets/user-plus-CnPyN-8y.js","assets/upload-BjRmPFE5.js","assets/database-DE0LQ2Dl.js","assets/car-CNTb8cgb.js","assets/trending-down-DbHdaPtN.js","assets/file-down-BFTNrQb2.js","assets/ShippingLabel-CSJHA84-.js","assets/layout-grid-jaWIjWdQ.js","assets/CustomerList-BLBfeQck.js","assets/BulkPaymentModal-B4XseEDl.js","assets/file-spreadsheet-Bq7E47t3.js","assets/wallet-6RMnnt_V.js","assets/file-image-I9dbZUM2.js","assets/PaymentEditModal-Da9rrYuC.js","assets/BurnwayStock-CTbPrPCf.js","assets/StockOverview-CSDYlOR3.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
