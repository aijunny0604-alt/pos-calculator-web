const prefix = 'move-pos-share-v1-';
const devicePattern = /^[0-9a-f-]{36}$/i;
const setupHostPattern = /^[a-z\d](?:[a-z\d-]{0,13}[a-z\d])?$/i;
const maxShareFileBytes = 5 * 1024 * 1024;

export function storeShareSetupHost(hash) {
  if (!hash.startsWith('#store-share=')) return '';
  const host = hash.slice('#store-share='.length);
  return setupHostPattern.test(host) ? host.toUpperCase() : '';
}

export function storeShareAddress(host) {
  return typeof host === 'string' && setupHostPattern.test(host) ? String.raw`\\${host}\MOVE-POS` : '';
}

const koreaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
const dayOf = value => {
  const time = new Date(value);
  return value && Number.isFinite(time.getTime()) ? koreaDate.format(time) : '';
};

function sharedItems(items) {
  return (Array.isArray(items) ? items : []).filter(item => item?.name).map(item => ({
    name: String(item.name).slice(0, 200),
    quantity: Math.max(0, Number(item.quantity) || 0),
  }));
}

export function buildStoreOrdersSnapshot(orders, syncedAt, today = dayOf(Date.now())) {
  if (!syncedAt || dayOf(syncedAt) !== today) return null;
  return {
    date: today,
    syncedAt: new Date(syncedAt).toISOString(),
    orders: orders.filter(order => (order.id ?? order.orderNumber) != null && dayOf(order.createdAt) === today).map(order => ({
      id: String(order.id ?? order.orderNumber),
      createdAt: order.createdAt,
      customerName: String(order.customerName || '일반고객').slice(0, 100),
      totalAmount: Number(order.totalAmount) || 0,
      items: sharedItems(order.items),
    })),
  };
}

function snapshotFrom(value) {
  if (!value || !Array.isArray(value.orders) || dayOf(value.syncedAt) !== value.date || !value.date) return null;
  return buildStoreOrdersSnapshot(value.orders, value.syncedAt, value.date);
}

function sharedDrafts(drafts) {
  return (Array.isArray(drafts) ? drafts : []).filter(draft => typeof draft?.id === 'string' && dayOf(draft.savedAt)).map(draft => ({
    id: draft.id,
    savedAt: draft.savedAt,
    customerLabel: String(draft.customerLabel || '일반고객').slice(0, 60),
    items: sharedItems(draft.items),
  }));
}

export async function readStoreShare(folder, today = dayOf(Date.now())) {
  const sources = [];
  const unreadableDevices = [];
  for await (const entry of folder.values()) {
    if (entry.kind !== 'file' || !entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
    const deviceId = entry.name.slice(prefix.length, -5);
    if (!devicePattern.test(deviceId)) continue;
    try {
      const file = await entry.getFile();
      if (file.size > maxShareFileBytes) throw new Error('Share file too large');
      const payload = JSON.parse(await file.text());
      if (payload.version !== 1 || payload.deviceId !== deviceId) throw new Error('Invalid share file');
      sources.push({
        deviceId,
        name: String(payload.name || '매장 PC').slice(0, 32),
        publishingOrders: payload.publishingOrders === true,
        snapshot: snapshotFrom(payload.snapshot),
        drafts: sharedDrafts(payload.drafts),
      });
    } catch {
      unreadableDevices.push(deviceId);
    }
  }
  const snapshot = sources.filter(source => source.snapshot?.date === today)
    .sort((a, b) => Date.parse(b.snapshot.syncedAt) - Date.parse(a.snapshot.syncedAt))[0];
  const drafts = sources.flatMap(source => source.drafts.map(draft => ({ ...draft, source: source.name, deviceId: source.deviceId })))
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
  return { sources, snapshot: snapshot?.snapshot ?? null, publisher: snapshot?.name ?? '', drafts, unreadableDevices };
}

export async function writeStoreShare(folder, settings, previous, snapshot, drafts) {
  if (!devicePattern.test(settings.deviceId)) throw new Error('Invalid device id');
  const normalizedDrafts = sharedDrafts(drafts);
  const currentSnapshot = snapshot && (!previous?.snapshot || Date.parse(snapshot.syncedAt) >= Date.parse(previous.snapshot.syncedAt))
    ? snapshot
    : previous?.snapshot ?? null;
  const next = {
    version: 1, deviceId: settings.deviceId, name: settings.name,
    publishingOrders: settings.publishingOrders, snapshot: currentSnapshot, drafts: normalizedDrafts,
  };
  if (previous && previous.name === next.name && previous.publishingOrders === next.publishingOrders &&
      JSON.stringify(previous.snapshot) === JSON.stringify(next.snapshot) &&
      JSON.stringify(previous.drafts) === JSON.stringify(normalizedDrafts)) return false;
  const data = JSON.stringify(next);
  if (new Blob([data]).size > maxShareFileBytes) throw new Error('Share file too large');
  const handle = await folder.getFileHandle(prefix + settings.deviceId + '.json', { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(data);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
  return true;
}

function openStoreShareDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('move-pos-store-share', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getStoreShareSettings() {
  const db = await openStoreShareDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('settings').objectStore('settings').get('active');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function storeShareSettings(settings) {
  const db = await openStoreShareDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('settings', 'readwrite');
      const store = transaction.objectStore('settings');
      if (settings) store.put(settings, 'active');
      else store.delete('active');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
