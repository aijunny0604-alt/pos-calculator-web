import { useId, useState } from 'react';
import { FolderOpen, RefreshCw, X } from 'lucide-react';
import ViewportModal from '@/components/ui/ViewportModal';
import { formatPrice } from '@/lib/utils';

const action = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold hover:bg-[var(--accent)] disabled:opacity-50';
const stamp = value => new Date(value).toLocaleString('ko-KR', { timeZone:'Asia/Seoul' });

export default function StoreShareModal({ share, address, onClose }) {
  const titleId = useId();
  const [tab, setTab] = useState('orders');
  const [name, setName] = useState(share.settings?.name || '');
  const [publish, setPublish] = useState(share.settings?.publishingOrders || false);
  const [query, setQuery] = useState('');
  const [disconnecting, setDisconnecting] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const { view, settings, status, notice, busy, supported } = share;
  const data = tab === 'orders' ? view.snapshot?.orders ?? [] : view.drafts;
  const search = query.trim().normalize('NFKC').toLowerCase();
  const shown = search ? data.filter(row =>
    [row.customerName || row.customerLabel, row.id, ...row.items.map(item => item.name)]
      .join(' ').normalize('NFKC').toLowerCase().includes(search)) : data;

  function connectFolder() {
    if (address && !settings) {
      setCopyFailed(false);
      // Start both requests in the click handler so the folder picker keeps user activation.
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(address).catch(() => setCopyFailed(true));
      } else {
        setCopyFailed(true);
      }
    }
    void share.choose(name.trim() || '매장 PC', publish);
  }

  return (
    <ViewportModal className="store-dispatch-backdrop move-dialog-backdrop" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="store-dispatch-dialog move-dialog motion-modal-panel flex w-full max-w-2xl flex-col border bg-[var(--card)] text-[var(--foreground)]"
        onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border)] p-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-bold">매장 주문 공유</h2>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">처음 한 번 공유 폴더를 선택하면 다음부터 자동으로 연결합니다.</p>
          </div>
          <button type="button" className={action} aria-label="매장 주문 공유 닫기" onClick={onClose}><X size={17} /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {!supported ? <p role="status" className="rounded-lg bg-[var(--background)] p-3 text-sm">공유 폴더 선택을 지원하는 Windows Chrome 또는 Edge에서 열어 주세요.</p> : (
            <div className="space-y-2 rounded-xl border border-[var(--border)] p-3">
              {settings ? <p className="break-words text-sm">선택한 폴더 <strong>{settings.folder.name}</strong>
                {status === 'ready' && <span role="status" className="ml-2 text-xs font-semibold text-[var(--primary)]">자동 동기화 켜짐</span>}
              </p> : address && <div className="space-y-1.5">
                <label className="block text-sm font-semibold" htmlFor={`${titleId}-address`}>매장 공유 주소</label>
                <input id={`${titleId}-address`} className="min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-sm"
                  value={address} readOnly onFocus={event => event.currentTarget.select()} />
                <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                  폴더 선택창의 주소줄에 주소를 붙여넣고 Enter를 누른 뒤 폴더를 선택하세요.
                </p>
                {copyFailed && <p role="status" className="text-xs text-[var(--destructive)]">자동 복사가 되지 않았습니다. 위 주소를 직접 복사해 주세요.</p>}
              </div>}
              <div className="flex flex-wrap items-center gap-2">
                <input aria-label="이 PC 이름" placeholder="이 PC 이름 (예: 카운터)" maxLength={32}
                  className="min-h-11 min-w-0 flex-1 basis-40 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm"
                  value={name} onChange={event => setName(event.target.value)} />
                <button type="button" className={action} disabled={busy} onClick={connectFolder}>
                  <FolderOpen size={16} aria-hidden="true" /> {settings ? '폴더 변경' : address ? '주소 복사하고 폴더 선택' : '공유 폴더 연결'}
                </button>
              </div>
              <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={publish} onChange={event => setPublish(event.target.checked)} />
                이 PC에서 오늘 접수 주문 보내기
              </label>
              <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">평소 POS를 켜 두는 기준 PC 한 대에서 이 옵션을 선택하세요. 다른 PC에서 작성한 비상 주문도 같은 폴더에 공유됩니다.</p>
              {settings && <div className="flex flex-wrap gap-2">
                {(name.trim() || '매장 PC') !== settings.name || publish !== settings.publishingOrders ? (
                  <button type="button" className={action} disabled={busy} onClick={() => share.update(name.trim() || '매장 PC', publish)}>공유 설정 저장</button>
                ) : null}
                {status === 'permission' ? (
                  <button type="button" className={action} onClick={share.reconnect}>폴더 권한 다시 허용</button>
                ) : (
                  <button type="button" className={action} disabled={busy} onClick={share.synchronize}><RefreshCw size={16} aria-hidden="true" />{busy ? '확인 중…' : '지금 동기화'}</button>
                )}
                {disconnecting
                  ? <><button type="button" className={action} onClick={() => { setDisconnecting(false); void share.disconnect(); }}>연결 해제 확인</button><button type="button" className={action} onClick={() => setDisconnecting(false)}>취소</button></>
                  : <button type="button" className={action} onClick={() => setDisconnecting(true)}>연결 해제</button>}
              </div>}
              {notice && <p role="status" className="text-xs text-[var(--destructive)]">{notice}</p>}
              {status === 'error' && <p role="status" className="text-xs text-[var(--destructive)]">공유 폴더에 연결할 수 없습니다. 공유 PC 전원과 폴더 권한을 확인해 주세요.</p>}
              {status === 'permission' && <p className="text-xs text-[var(--muted-foreground)]">브라우저에서 폴더 접근을 다시 허용해 주세요.</p>}
              {view.unreadableDevices.length > 0 && <p className="text-xs text-[var(--destructive)]">일부 PC의 공유 파일을 읽지 못했습니다.</p>}
            </div>
          )}

          {settings && <>
            <div role="group" aria-label="공유 주문 종류" className="flex flex-wrap gap-2">
              <button type="button" className={action} aria-pressed={tab === 'orders'} onClick={() => { setTab('orders'); setQuery(''); }}>오늘 접수 {view.snapshot?.orders.length ?? 0}건</button>
              <button type="button" className={action} aria-pressed={tab === 'drafts'} onClick={() => { setTab('drafts'); setQuery(''); }}>비상 임시 {view.drafts.length}건</button>
            </div>
            {tab === 'orders' && view.snapshot && <p className="text-xs text-[var(--muted-foreground)]">마지막 주문 동기화 {stamp(view.snapshot.syncedAt)} · {view.publisher}</p>}
            {tab === 'drafts' && <p className="text-xs text-[var(--muted-foreground)]">임시 주문은 작성한 PC의 비상 주문 화면에서 확인 후 접수합니다.</p>}
            {data.length ? <>
              <input aria-label="공유 주문 검색" placeholder="거래처명·품목·주문번호 검색" value={query} onChange={event => setQuery(event.target.value)}
                className="min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm" />
              <ul className="space-y-2" aria-label={tab === 'orders' ? '오늘 공유 주문 목록' : '공유된 비상 주문 목록'}>
                {shown.map(row => (
                  <li key={row.deviceId ? `${row.deviceId}:${row.id}` : row.id} className="rounded-xl border border-[var(--border)] p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <strong className="min-w-0 break-words text-sm">{row.customerName || row.customerLabel}</strong>
                      {tab === 'orders'
                        ? <strong className="text-sm tabular-nums">{formatPrice(row.totalAmount)}원</strong>
                        : <span className="rounded-lg bg-[var(--background)] px-2 py-1 text-xs font-semibold">임시 주문</span>}
                    </div>
                    <p className="mt-1 break-words text-xs text-[var(--muted-foreground)]">{stamp(row.createdAt || row.savedAt)} · {row.source || row.id}</p>
                    <ul className="mt-2 divide-y divide-[var(--border)]">
                      {row.items.map((item, index) => <li key={index} className="flex min-w-0 gap-2 py-1.5 text-sm"><span className="min-w-0 grow break-words">{item.name}</span><span className="shrink-0 tabular-nums">{item.quantity}개</span></li>)}
                    </ul>
                  </li>
                ))}
              </ul>
              {!shown.length && <p className="text-sm text-[var(--muted-foreground)]">일치하는 공유 주문이 없습니다.</p>}
            </> : <p className="rounded-lg bg-[var(--background)] p-3 text-sm text-[var(--muted-foreground)]">
              {tab === 'drafts' ? '공유된 비상 주문이 없습니다.' : view.snapshot ? '오늘 접수된 주문이 없습니다.' : '오늘 주문 목록이 아직 공유되지 않았습니다.'}
            </p>}
          </>}
        </div>
      </section>
    </ViewportModal>
  );
}
