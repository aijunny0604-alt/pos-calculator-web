const { version, files } = {"version":"a1f5d98c7da3d86b","files":["index.html","move-logo.png","assets/AdminPage-legacy-7HL6fU-i.js","assets/index-legacy--uPs0esU.js","assets/sentry-legacy-CqbxPmKv.js","assets/react-core-legacy-BnOFE0Sr.js","assets/supabase-js-legacy-D3pG1eZi.js","assets/imageUpload-legacy-CSu3ng7R.js","assets/user-plus-legacy-_3doRhUI.js","assets/upload-legacy-CCDfwU9F.js","assets/database-legacy-B51xXaib.js","assets/car-legacy-BaTCBWuK.js","assets/trending-down-legacy-26tiguJU.js","assets/file-down-legacy-CmNmQNrq.js","assets/ShippingLabel-legacy-DJnv7hd2.js","assets/layout-grid-legacy-CfawwXE_.js","assets/CustomerList-legacy-DZAMqnbz.js","assets/BulkPaymentModal-legacy-DvdAymPY.js","assets/file-spreadsheet-legacy-CX9tdSxG.js","assets/wallet-legacy-C_q0gk8j.js","assets/file-image-legacy-C5OQlO4u.js","assets/PaymentEditModal-legacy-CWrbgNTc.js","assets/BurnwayStock-legacy-mTOZxjoE.js","assets/StockOverview-legacy-X7x2CCkz.js","assets/AdminPage-CkPc5D5y.js","assets/index-D5IdMLCk.js","assets/index-DNRMLJV8.css","assets/sentry-CUBsElZn.js","assets/react-core-DNOvtCZq.js","assets/supabase-js-DJlw-8UZ.js","assets/imageUpload-CT0h__ci.js","assets/user-plus-C1JAG7uk.js","assets/upload-B0ZpmX1-.js","assets/database-DzG4VsTn.js","assets/car-BfsRHUtW.js","assets/trending-down-BUFbJtay.js","assets/file-down-DcHAvWhB.js","assets/ShippingLabel-Bxqn2XVg.js","assets/layout-grid-Cn-vYiQf.js","assets/CustomerList-D57cFS5c.js","assets/CustomerList-BQtlMC4v.css","assets/BulkPaymentModal-Bp2NBJf9.js","assets/file-spreadsheet-BzIzMupU.js","assets/wallet-BKSdWrjk.js","assets/file-image-Di2qtjnD.js","assets/PaymentEditModal-BAYx__uH.js","assets/BurnwayStock-DgE0ocYB.js","assets/StockOverview-uUYMalS2.js","assets/polyfills-CtV0rmAl.js","favicon-32.png","apple-touch-icon.png","manifest.json","assets/polyfills-legacy-Ce_GIZB1.js"]};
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
