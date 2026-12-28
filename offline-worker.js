const { version, files } = {"version":"cdfbe32bb774f039","files":["index.html","move-logo.png","assets/AdminPage-legacy-B3Uff11E.js","assets/index-legacy-BaucL-KP.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-BmKeGw1i.js","assets/user-plus-legacy-f8msreLv.js","assets/upload-legacy-gCrnaA1p.js","assets/database-legacy-USBDGum8.js","assets/car-legacy-Y46QZc_c.js","assets/trending-down-legacy-TbkPsNcV.js","assets/file-down-legacy-xE0-hWRZ.js","assets/ShippingLabel-legacy-DwR3woIe.js","assets/layout-grid-legacy-S2KFRC-C.js","assets/CustomerList-legacy-BL6Gr3hD.js","assets/BulkPaymentModal-legacy-PPSZEHtb.js","assets/file-spreadsheet-legacy-DlcatDNv.js","assets/wallet-legacy-1ObZ4VFi.js","assets/file-image-legacy-C8u2toBP.js","assets/PaymentEditModal-legacy-CMg1P-Cm.js","assets/BurnwayStock-legacy-CFhYTFBr.js","assets/StockOverview-legacy-BtQ2ZyXK.js","assets/AdminPage-DzDi6hn5.js","assets/index-Ckmh2jmJ.js","assets/index-14x_V-LX.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-C5UMxlHE.js","assets/user-plus-CBjNyJDg.js","assets/upload-C8zEZ2lu.js","assets/database--q2yNNVa.js","assets/car-DPjhN-WY.js","assets/trending-down-DX7tYGwm.js","assets/file-down-DtBDXvEl.js","assets/ShippingLabel-DrkdN14X.js","assets/layout-grid-D9sH54FA.js","assets/CustomerList-rFYp8RFC.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-CDtsheHj.js","assets/file-spreadsheet-BcMldFm9.js","assets/wallet-RPLh3vtR.js","assets/file-image-BfGeHCcO.js","assets/PaymentEditModal-BS4NjQIh.js","assets/BurnwayStock-DIG5vk5p.js","assets/StockOverview-DsI3Q-gY.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
