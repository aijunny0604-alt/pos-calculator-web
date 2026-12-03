const backupVersion = 1;
const storeName = 'backup';
const folderKey = 'folder';
const snapshotKey = 'latest';

function useDatabase(mode, action) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('move-pos-order-backup', backupVersion);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(storeName, mode);
      let result;
      transaction.oncomplete = () => { db.close(); resolve(result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
      action(transaction.objectStore(storeName), value => { result = value; });
    };
  });
}

export function loadOrderBackup() {
  return useDatabase('readonly', (store, complete) => {
    const read = store.get(snapshotKey);
    read.onsuccess = () => complete(read.result || null);
  });
}

export function loadOrderBackupFolder() {
  return useDatabase('readonly', (store, complete) => {
    const read = store.get(folderKey);
    read.onsuccess = () => complete(read.result || null);
  });
}

export function saveOrderBackupFolder(folder) {
  return useDatabase('readwrite', store => {
    if (folder) store.put(folder, folderKey);
    else store.delete(folderKey);
  });
}

export function saveOrderBackup(rows, { since, checkedAt = Date.now() } = {}) {
  if (!Array.isArray(rows)) return Promise.reject(new TypeError('Expected server order rows'));
  return useDatabase('readwrite', (store, complete) => {
    const read = store.get(snapshotKey);
    read.onsuccess = () => {
      const previous = read.result;
      if (previous && (previous.savedAt > checkedAt || (!since && !rows.length && previous.orders.length))) {
        complete(previous);
        return;
      }
      const sinceTime = Date.parse(since);
      const older = since && previous ? previous.orders.filter(row => Date.parse(row.created_at) < sinceTime) : [];
      const orders = rows.concat(older);
      const fullHistory = !since || previous?.fullHistory === true;
      if (previous && previous.fullHistory === fullHistory && JSON.stringify(previous.orders) === JSON.stringify(orders)) {
        complete(previous);
        return;
      }
      const snapshot = { version: backupVersion, savedAt: checkedAt, fullHistory, orders };
      store.put(snapshot, snapshotKey);
      complete(snapshot);
    };
  });
}

export function orderBackupFileName(snapshot) {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(snapshot.savedAt);
  return `MOVE-POS-orders-${date}.json`;
}

export function orderBackupBlob(snapshot) {
  return new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
}

export async function writeOrderBackupFile(folder, snapshot) {
  const handle = await folder.getFileHandle(orderBackupFileName(snapshot), { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(orderBackupBlob(snapshot));
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}
