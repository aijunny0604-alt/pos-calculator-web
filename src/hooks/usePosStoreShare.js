import { useCallback, useEffect, useRef, useState } from 'react';
import { readEmergencyDrafts } from '@/lib/posEmergency';
import { buildStoreOrdersSnapshot, getStoreShareSettings, readStoreShare, storeShareSettings, writeStoreShare } from '@/lib/posStoreShare';

const accessMode = { mode: 'readwrite' };
const emptyView = { sources: [], snapshot: null, publisher: '', drafts: [], unreadableDevices: [] };

export default function usePosStoreShare({ orders, orderReadAt, online, draftCount }) {
  const [settings, setSettings] = useState(null);
  const [view, setView] = useState(emptyView);
  const [status, setStatus] = useState('idle');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const current = useRef(null);
  const settingsRef = useRef(null);
  const inFlight = useRef(false);
  current.current = { orders, orderReadAt, online };

  const useSettings = useCallback(next => {
    settingsRef.current = next;
    setSettings(next);
  }, []);

  useEffect(() => {
    let disposed = false;
    getStoreShareSettings().then(stored => {
      if (!disposed && !settingsRef.current && stored?.folder) useSettings(stored);
    }).catch(() => {});
    return () => { disposed = true; };
  }, [useSettings]);

  const synchronize = useCallback(async () => {
    const config = settingsRef.current;
    if (!config || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const run = async () => {
      const folder = config.folder;
      if (await folder.queryPermission(accessMode) !== 'granted') {
        if (settingsRef.current === config) setStatus('permission');
        return;
      }
      const existing = await readStoreShare(folder);
      if (settingsRef.current !== config) return;
      const { orders: recentOrders, orderReadAt: syncedAt, online: connected } = current.current;
      const snapshot = config.publishingOrders && connected ? buildStoreOrdersSnapshot(recentOrders, syncedAt) : null;
      if (existing.unreadableDevices.includes(config.deviceId)) {
        setView(existing);
        setStatus('error');
        return;
      }
      const changed = await writeStoreShare(folder, config, existing.sources.find(source => source.deviceId === config.deviceId),
        snapshot, readEmergencyDrafts());
      const refreshed = changed ? await readStoreShare(folder) : existing;
      if (settingsRef.current === config) {
        setView(refreshed);
        setStatus('ready');
      }
    };
    try {
      if (navigator.locks) {
        await navigator.locks.request(`move-pos-share:${config.deviceId}`, { ifAvailable:true }, lock => lock ? run() : undefined);
      } else {
        await run();
      }
    } catch {
      if (settingsRef.current === config) setStatus('error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!settings) return;
    void synchronize();
    const interval = setInterval(synchronize, 15000);
    const onVisible = () => { if (!document.hidden) void synchronize(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', synchronize);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', synchronize);
    };
  }, [settings, synchronize]);

  useEffect(() => { void synchronize(); }, [orders, orderReadAt, online, draftCount, synchronize]);

  async function applySettings(next) {
    useSettings(next);
    setNotice('');
    try { await storeShareSettings(next); }
    catch { setNotice('폴더 설정을 기억하지 못했습니다. POS를 다시 열면 폴더를 선택해 주세요.'); }
  }

  async function choose(name, publishingOrders) {
    if (typeof window.showDirectoryPicker !== 'function') return;
    try {
      const folder = await window.showDirectoryPicker({ id:'move-pos-share', mode:'readwrite' });
      const old = settingsRef.current;
      const same = old && (old.folder === folder || await old.folder.isSameEntry(folder));
      if (!same) setView(emptyView);
      await applySettings({ folder, deviceId: same ? old.deviceId : crypto.randomUUID(), name, publishingOrders });
    } catch (error) {
      if (error.name !== 'AbortError') setNotice('공유 폴더를 열 수 없습니다. Windows에서 폴더에 접근할 수 있는지 확인해 주세요.');
    }
  }

  async function reconnect() {
    const config = settingsRef.current;
    if (!config) return;
    try {
      if (await config.folder.requestPermission(accessMode) === 'granted') void synchronize();
      else setStatus('permission');
    } catch { setStatus('error'); }
  }

  async function update(name, publishingOrders) {
    if (settingsRef.current) await applySettings({ ...settingsRef.current, name, publishingOrders });
  }

  async function disconnect() {
    await applySettings(null);
    setView(emptyView);
    setStatus('idle');
  }

  return {
    settings, view, status, busy, notice,
    supported: typeof window.showDirectoryPicker === 'function',
    choose, reconnect, update, disconnect, synchronize,
  };
}
