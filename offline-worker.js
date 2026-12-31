const { version, files } = {"version":"fabea7e76c4b4c56","files":["index.html","move-logo.png","assets/AdminPage-legacy-EEcBF7QF.js","assets/index-legacy-CFV7sNNc.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-BHIA0Fc7.js","assets/user-plus-legacy-CBlck2iE.js","assets/upload-legacy-5FfrssiL.js","assets/database-legacy-piUVYBm2.js","assets/car-legacy-CHS8-WgW.js","assets/trending-down-legacy-CQfjp4cs.js","assets/file-down-legacy-CEiSx4-F.js","assets/ShippingLabel-legacy-bsUrq_0r.js","assets/layout-grid-legacy-C0OGlgiA.js","assets/CustomerList-legacy-szQv3AHH.js","assets/BulkPaymentModal-legacy-D0Vm3Hub.js","assets/file-spreadsheet-legacy-KFre_vbc.js","assets/wallet-legacy-CFlG0fLk.js","assets/file-image-legacy-lR7m34YQ.js","assets/PaymentEditModal-legacy-EWNKwQk0.js","assets/BurnwayStock-legacy-iF36j-9Q.js","assets/StockOverview-legacy-B2LBEoxA.js","assets/AdminPage-DhbtXM_2.js","assets/index--e0xpHOL.js","assets/index-RpZXov3I.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-zkli2lBK.js","assets/user-plus-0nJIjd4v.js","assets/upload-Dr0HkflS.js","assets/database-BRIfVBZE.js","assets/car-Di7tdL7a.js","assets/trending-down-CNuU1PHB.js","assets/file-down-DoU60JxU.js","assets/ShippingLabel-vY254fqL.js","assets/layout-grid-DNa7f32E.js","assets/CustomerList-Bc8FJmff.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-ChrlpHyN.js","assets/file-spreadsheet-C-Je8Veo.js","assets/wallet-BS8FeVJD.js","assets/file-image-D_Xbipn6.js","assets/PaymentEditModal-B3flthxI.js","assets/BurnwayStock-i0hWbY5-.js","assets/StockOverview-CFIfUAxv.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
