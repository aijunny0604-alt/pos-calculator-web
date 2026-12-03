import { useId, useMemo, useState } from 'react';
import { Archive, Download, FolderOpen, X } from 'lucide-react';
import ViewportModal from '@/components/ui/ViewportModal';
import { orderBackupBlob, orderBackupFileName } from '@/lib/posOrderBackup';
import { formatPrice, getTodayKST, toDateKST } from '@/lib/utils';

const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold hover:bg-[var(--accent)] disabled:opacity-50';
const field = 'min-h-11 min-w-0 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm';
const pageSize = 40;
const stamp = value => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

const folderStatus = {
  idle: '주문을 백업하면 파일을 저장합니다.',
  saving: '백업 파일 저장 중…',
  saved: '백업 파일 저장 완료',
  permission: '폴더 접근 권한을 다시 허용해 주세요.',
  error: '파일 저장 또는 폴더 설정에 실패했습니다. 이 PC의 폴더·권한을 확인해 주세요.',
};

function downloadBackup(snapshot) {
  const url = URL.createObjectURL(orderBackupBlob(snapshot));
  const link = document.createElement('a');
  link.href = url;
  link.download = orderBackupFileName(snapshot);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function OrderBackupModal({ backup, onClose }) {
  const titleId = useId();
  const [date, setDate] = useState(getTodayKST);
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const { snapshot, localError, folder, fileStatus, folderBusy } = backup;
  const search = query.trim().normalize('NFKC').toLowerCase();
  const results = useMemo(() => (snapshot?.orders ?? []).filter(order => {
    if (date && toDateKST(order.created_at) !== date) return false;
    if (!search) return true;
    const items = Array.isArray(order.items) ? order.items : [];
    return [order.id, order.customer_name, ...items.map(item => item?.name)]
      .join(' ').normalize('NFKC').toLowerCase().includes(search);
  }), [snapshot, date, search]);

  return (
    <ViewportModal className="store-dispatch-backdrop move-dialog-backdrop" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="store-dispatch-dialog move-dialog motion-modal-panel flex w-full max-w-3xl flex-col border bg-[var(--card)] text-[var(--foreground)]"
        onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border)] p-4">
          <div className="min-w-0">
            <h2 id={titleId} className="flex items-center gap-2 text-lg font-bold">
              <Archive size={18} className="text-[var(--primary)]" aria-hidden="true" /> 로컬 주문 백업
            </h2>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              {snapshot ? `마지막 백업 ${stamp(snapshot.savedAt)} · ${snapshot.orders.length}건 · 조회 전용` : '서버에서 주문을 가져오면 이 PC에 자동 저장됩니다.'}
            </p>
          </div>
          <button type="button" className={button} aria-label="로컬 주문 백업 닫기" onClick={onClose}><X size={17} /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {localError && <p role="status" className="text-sm text-[var(--destructive)]">브라우저에 주문 백업을 저장하거나 읽을 수 없습니다.</p>}
          {backup.supportsFolders && <div className="space-y-2 rounded-xl border border-[var(--border)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all text-sm font-semibold">{folder ? `백업 폴더 ${folder.name}` : 'PC 폴더에 JSON 파일 추가 저장'}</span>
              <button type="button" className={button} disabled={folderBusy} onClick={backup.chooseFolder}>
                <FolderOpen size={16} aria-hidden="true" /> {folder ? '폴더 변경' : '로컬 폴더 연결'}
              </button>
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">주문 정보가 포함되므로 이 PC의 개인 폴더를 선택하세요.</p>
            {folder && <div className="flex flex-wrap gap-2">
              {(fileStatus === 'permission' || fileStatus === 'error') && <button type="button" className={button} onClick={backup.reconnectFolder}>파일 저장 다시 확인</button>}
              <button type="button" className={button} onClick={backup.disconnectFolder}>폴더 연결 해제</button>
            </div>}
            {(folder || fileStatus === 'error') && <p role="status" className="text-xs text-[var(--muted-foreground)]">{folderStatus[fileStatus]}</p>}
          </div>}
          {snapshot && <>
            {!snapshot.fullHistory && <p className="text-sm text-[var(--muted-foreground)]">최근에 조회된 날짜의 주문만 저장되어 있습니다.</p>}
            <div className="flex flex-wrap gap-2">
              <input aria-label="백업 주문 날짜" type="date" className={field} value={date} onChange={event => { setDate(event.target.value); setVisibleCount(pageSize); }} />
              <button type="button" className={button} onClick={() => { setDate(''); setVisibleCount(pageSize); }}>전체 날짜</button>
              <input aria-label="백업 주문 검색" placeholder="거래처·상품·주문번호 검색" className={`${field} flex-1 basis-48`}
                value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(pageSize); }} />
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">백업에서 {results.length}건 조회</p>
            <ul aria-label="백업 주문 목록" className="space-y-2">
              {results.slice(0, visibleCount).map(order => (
                <li key={order.id} className="rounded-xl border border-[var(--border)] p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <strong className="break-words text-sm">{order.customer_name || '일반고객'}</strong>
                    <strong className="text-sm tabular-nums">{formatPrice(order.total || order.total_amount || 0)}원</strong>
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted-foreground)]">{stamp(order.created_at)} · {order.id}</p>
                  {Array.isArray(order.items) && <ul className="mt-2 divide-y divide-[var(--border)]">
                    {order.items.map((item, index) => <li key={index} className="flex justify-between gap-2 py-1 text-sm">
                      <span className="min-w-0 break-words">{item?.name}</span>
                      <span className="shrink-0 tabular-nums">{item?.quantity}개</span>
                    </li>)}
                  </ul>}
                </li>
              ))}
            </ul>
            {visibleCount < results.length && <button type="button" className={button} onClick={() => setVisibleCount(count => count + pageSize)}>더 보기</button>}
          </>}
        </div>
        {snapshot && <footer className="shrink-0 border-t border-[var(--border)] p-3 text-right">
          <button type="button" className={button} onClick={() => downloadBackup(snapshot)}><Download size={16} aria-hidden="true" /> 전체 백업 파일 다운로드</button>
        </footer>}
      </section>
    </ViewportModal>
  );
}
