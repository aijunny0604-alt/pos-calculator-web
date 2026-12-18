const { version, files } = {"version":"270d2f087a8f27a2","files":["index.html","move-logo.png","assets/AdminPage-legacy-BT8lKqAg.js","assets/index-legacy-BY_QNl8x.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-DEXWWlSt.js","assets/user-plus-legacy-A0BOMD0X.js","assets/upload-legacy-CtC3HZTO.js","assets/database-legacy-C0A4RdN0.js","assets/car-legacy-pTucF6oG.js","assets/trending-down-legacy-CP0t50dq.js","assets/file-down-legacy-5E0_SCMm.js","assets/ShippingLabel-legacy-BiEvsnDc.js","assets/layout-grid-legacy-bUk-6jrG.js","assets/CustomerList-legacy-CqJa2F7U.js","assets/BulkPaymentModal-legacy-VzeSl8QU.js","assets/file-spreadsheet-legacy-BSYl6EEr.js","assets/wallet-legacy-BfL-bzCD.js","assets/file-image-legacy-CS4Ktdjv.js","assets/PaymentEditModal-legacy-BrTZoc89.js","assets/BurnwayStock-legacy-HMYXlBKi.js","assets/StockOverview-legacy-S3saId1y.js","assets/AdminPage-DiinlFbm.js","assets/index-UGn-O-sb.js","assets/index-Vvf_6O9R.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-BfievmAg.js","assets/user-plus-CHq1Rmfz.js","assets/upload-DfoHPL8o.js","assets/database-CEci9qDO.js","assets/car-BhRNfQo3.js","assets/trending-down-P8XkvDHE.js","assets/file-down-sTF2TDj0.js","assets/ShippingLabel-DXhUQLvc.js","assets/layout-grid-NtOvyrfD.js","assets/CustomerList-BInOL6OY.js","assets/BulkPaymentModal-B_npBYNB.js","assets/file-spreadsheet-SNeZ0VWg.js","assets/wallet-HNXih_v7.js","assets/file-image-DuX9yAYI.js","assets/PaymentEditModal-ozTsZuTk.js","assets/BurnwayStock-BEIfK7E0.js","assets/StockOverview-CwOJgKHI.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
