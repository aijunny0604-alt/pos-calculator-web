const { version, files } = {"version":"3eae33d135dd7a93","files":["index.html","move-logo.png","assets/AdminPage-legacy-BLzUdJ50.js","assets/index-legacy-DyQmA3Oo.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-DByUPxz9.js","assets/user-plus-legacy-RihVT6K-.js","assets/upload-legacy-BkrBO744.js","assets/database-legacy-C1QkwbOg.js","assets/car-legacy-D0TB-ijO.js","assets/trending-down-legacy-kMbUOeAM.js","assets/file-down-legacy-tB6i7-6a.js","assets/ShippingLabel-legacy-QfyKQAqu.js","assets/layout-grid-legacy-CP8rDD9o.js","assets/CustomerList-legacy-86Zqhcek.js","assets/BulkPaymentModal-legacy-rgsD09wa.js","assets/file-spreadsheet-legacy-Dyidk201.js","assets/wallet-legacy-OTSlUQzk.js","assets/file-image-legacy-BfHZH6sT.js","assets/PaymentEditModal-legacy-UO8Qu6Of.js","assets/BurnwayStock-legacy-BfhDGD2I.js","assets/StockOverview-legacy-C4iP53PG.js","assets/AdminPage-BPY1HPq2.js","assets/index-BEmRfw2U.js","assets/index-Vvf_6O9R.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-BrlCbNa3.js","assets/user-plus-ClBGFrqf.js","assets/upload-DkSDDMz5.js","assets/database-BITc5jvI.js","assets/car-CkIFU2KJ.js","assets/trending-down-gNBP4GOs.js","assets/file-down-C7okb9T-.js","assets/ShippingLabel-DFLAeWZp.js","assets/layout-grid-CIhDcj4m.js","assets/CustomerList-BRzNYFjm.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-74xIAlZ7.js","assets/file-spreadsheet-Bpd9U6bK.js","assets/wallet-Pa_cPQuv.js","assets/file-image-CaoNOYD7.js","assets/PaymentEditModal-BDa1q6GT.js","assets/BurnwayStock-B9y9rgy4.js","assets/StockOverview-M1-YSdHX.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
