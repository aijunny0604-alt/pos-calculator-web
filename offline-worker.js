const { version, files } = {"version":"16898f7ff0f6f6eb","files":["index.html","move-logo.png","assets/AdminPage-legacy-B5Fnwf3q.js","assets/index-legacy-i6tRdKol.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-BSB7XnUu.js","assets/user-plus-legacy-Ccwj_ymH.js","assets/upload-legacy-Bsr04lku.js","assets/database-legacy-CgEmOTXd.js","assets/car-legacy-CzHoRPXw.js","assets/trending-down-legacy-BhHGv5Xw.js","assets/file-down-legacy-CwAjYmGm.js","assets/ShippingLabel-legacy-DcbGZDlC.js","assets/layout-grid-legacy-kvkWuMyw.js","assets/CustomerList-legacy-B4S8ZyYW.js","assets/BulkPaymentModal-legacy-BvDQgbUO.js","assets/file-spreadsheet-legacy-DYIgsw5a.js","assets/wallet-legacy-DWx3NS32.js","assets/file-image-legacy-CTHmnV7h.js","assets/PaymentEditModal-legacy-CEAUvxC2.js","assets/BurnwayStock-legacy-B6AfEisx.js","assets/StockOverview-legacy-U8mMZgLt.js","assets/AdminPage-CkBzO32B.js","assets/index-CqIVCZIt.js","assets/index-14x_V-LX.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-CUJ2BQnz.js","assets/user-plus-CrUEkPLe.js","assets/upload-B7-CrLVM.js","assets/database-DNn8DkWr.js","assets/car-mNpOsz46.js","assets/trending-down-BkzomwxI.js","assets/file-down-CtGRQ9gB.js","assets/ShippingLabel-F4Dl0-75.js","assets/layout-grid-DXrDyttC.js","assets/CustomerList-BP3ggLZ_.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-iKgEBt07.js","assets/file-spreadsheet-Bn88kBdJ.js","assets/wallet-Ds78hjJ4.js","assets/file-image-zB69sES5.js","assets/PaymentEditModal-DvOZ4csi.js","assets/BurnwayStock-BwMjMssa.js","assets/StockOverview-BwfbqSSg.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
