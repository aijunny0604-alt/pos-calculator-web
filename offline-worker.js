const { version, files } = {"version":"4c65ff0d4fc58931","files":["index.html","move-logo.png","assets/AdminPage-legacy-CP3rx5iX.js","assets/index-legacy-Be0lfCXV.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-K0p4T2PJ.js","assets/user-plus-legacy-CgHNs3ym.js","assets/upload-legacy-CbtRr3Sj.js","assets/database-legacy-CGaAx-AS.js","assets/car-legacy-9uygoMzg.js","assets/trending-down-legacy-Bblsp8hc.js","assets/file-down-legacy-BrZfWx5Y.js","assets/ShippingLabel-legacy-Pw0fzv6a.js","assets/layout-grid-legacy-D6pcMKAt.js","assets/CustomerList-legacy-CrkoMqH0.js","assets/BulkPaymentModal-legacy-Bzr8a7wB.js","assets/file-spreadsheet-legacy-RZtsmIaB.js","assets/wallet-legacy-t_efVwo_.js","assets/file-image-legacy-C7ULSSb9.js","assets/PaymentEditModal-legacy-OqfIbWcy.js","assets/BurnwayStock-legacy-CBhvm38S.js","assets/StockOverview-legacy-B7zZvhPW.js","assets/AdminPage-CiemQIOW.js","assets/index-GZbzCv5X.js","assets/index-Bxfdglv6.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-BAqJoCE8.js","assets/user-plus-DHpwGRDN.js","assets/upload-C_UKco7Y.js","assets/database-CTtZT5-z.js","assets/car-D4C3l_7n.js","assets/trending-down-B5JFQkfK.js","assets/file-down-B-N9IbNX.js","assets/ShippingLabel-CdS65L6_.js","assets/layout-grid-CMLaC63D.js","assets/CustomerList-BLjd-UhP.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-BDfjfsLn.js","assets/file-spreadsheet-f7UsSxmw.js","assets/wallet-BUQ4Zura.js","assets/file-image-Cv_66oCx.js","assets/PaymentEditModal-CdnsrtRA.js","assets/BurnwayStock-sDHocQTv.js","assets/StockOverview-B7owCWMx.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
