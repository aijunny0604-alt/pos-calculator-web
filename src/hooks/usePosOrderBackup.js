import { useCallback, useEffect, useRef, useState } from 'react';
import { loadOrderBackup, loadOrderBackupFolder, saveOrderBackup, saveOrderBackupFolder, writeOrderBackupFile } from '@/lib/posOrderBackup';

const readWrite = { mode: 'readwrite' };

export default function usePosOrderBackup() {
  const [snapshot, setSnapshot] = useState(null);
  const [localError, setLocalError] = useState(false);
  const [folder, setFolder] = useState(null);
  const [fileStatus, setFileStatus] = useState('idle');
  const [folderBusy, setFolderBusy] = useState(false);
  const [permissionRetry, setPermissionRetry] = useState(0);
  const activeFolder = useRef(null);
  const pending = useRef(Promise.resolve());

  const showSnapshot = useCallback(next => {
    if (next) setSnapshot(current => current && current.savedAt >= next.savedAt ? current : next);
  }, []);

  useEffect(() => {
    let active = true;
    loadOrderBackup().then(next => { if (active) showSnapshot(next); }).catch(() => { if (active) setLocalError(true); });
    loadOrderBackupFolder().then(saved => {
      if (active && !activeFolder.current) {
        activeFolder.current = saved;
        setFolder(saved);
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [showSnapshot]);

  const capture = useCallback((rows, since) => {
    void saveOrderBackup(rows, { since }).then(next => {
      showSnapshot(next);
      setLocalError(false);
    }).catch(() => setLocalError(true));
  }, [showSnapshot]);

  useEffect(() => {
    if (!folder || !snapshot) return;
    let active = true;
    setFileStatus('saving');
    const save = async () => {
      if (!active) return;
      if (await folder.queryPermission(readWrite) !== 'granted') {
        if (active) setFileStatus('permission');
        return;
      }
      const latest = await loadOrderBackup();
      if (!active || !latest) return;
      await writeOrderBackupFile(folder, latest);
      if (active) setFileStatus('saved');
    };
    pending.current = pending.current.then(async () => {
      if (navigator.locks) await navigator.locks.request('move-pos-order-backup-file', save);
      else await save();
    }).catch(() => { if (active) setFileStatus('error'); });
    return () => { active = false; };
  }, [folder, snapshot, permissionRetry]);

  async function chooseFolder() {
    setFolderBusy(true);
    try {
      const chosen = await window.showDirectoryPicker({ id: 'move-pos-order-backup', mode: 'readwrite' });
      await saveOrderBackupFolder(chosen);
      activeFolder.current = chosen;
      setFolder(chosen);
      setFileStatus('idle');
    } catch (error) {
      if (error.name !== 'AbortError') setFileStatus('error');
    } finally {
      setFolderBusy(false);
    }
  }

  async function reconnectFolder() {
    if (!folder) return;
    try {
      if (await folder.requestPermission(readWrite) === 'granted') setPermissionRetry(value => value + 1);
      else setFileStatus('permission');
    } catch { setFileStatus('error'); }
  }

  async function disconnectFolder() {
    try {
      await saveOrderBackupFolder(null);
      activeFolder.current = null;
      setFolder(null);
      setFileStatus('idle');
    } catch { setFileStatus('error'); }
  }

  return {
    snapshot, localError, folder, fileStatus, folderBusy, capture, chooseFolder, reconnectFolder, disconnectFolder,
    supportsFolders: typeof window.showDirectoryPicker === 'function',
  };
}
