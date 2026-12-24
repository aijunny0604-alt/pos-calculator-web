const { version, files } = {"version":"1f00fbe4577c8ccc","files":["index.html","move-logo.png","assets/AdminPage-legacy-DkpBlthD.js","assets/index-legacy-CWkg41-B.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-BjGVAEzD.js","assets/user-plus-legacy-CZhgHYvj.js","assets/upload-legacy-B8Z8VQJF.js","assets/database-legacy-BAupuo1E.js","assets/car-legacy-I5N-0wfx.js","assets/trending-down-legacy-NMYSEDBf.js","assets/file-down-legacy-CRMmH4WY.js","assets/ShippingLabel-legacy-Dwtn_TMO.js","assets/layout-grid-legacy-CI9XNVp-.js","assets/CustomerList-legacy-6YylbfH1.js","assets/BulkPaymentModal-legacy-BzcegPex.js","assets/file-spreadsheet-legacy-CTyA-azQ.js","assets/wallet-legacy-DC8K_h2J.js","assets/file-image-legacy-AgjjJc21.js","assets/PaymentEditModal-legacy-INvM0PO5.js","assets/BurnwayStock-legacy-BkKOfVbf.js","assets/StockOverview-legacy-DtI46GNY.js","assets/AdminPage-B6ajP-Zs.js","assets/index-BH_izYNP.js","assets/index-14x_V-LX.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-DE22CNna.js","assets/user-plus-CfFBjOLe.js","assets/upload-Cl2MRnht.js","assets/database-urnx7SgY.js","assets/car-DTS2n2rG.js","assets/trending-down-Da4Sz71m.js","assets/file-down-DqNGc34Z.js","assets/ShippingLabel-KTK2IRSM.js","assets/layout-grid-STkpHpRk.js","assets/CustomerList-DHmiS_8Q.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-CiyYig22.js","assets/file-spreadsheet-CYAojOnP.js","assets/wallet-mCqoTAQg.js","assets/file-image-DtYsGC2q.js","assets/PaymentEditModal-hubrIIIe.js","assets/BurnwayStock-DXkhTUpe.js","assets/StockOverview-DrTW2CJ2.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
