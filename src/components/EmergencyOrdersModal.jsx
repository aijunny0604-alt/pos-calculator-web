import { useId, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import ViewportModal from '@/components/ui/ViewportModal';
import { readEmergencyCatalog, readEmergencyDrafts, removeEmergencyDraft, saveEmergencyDraft } from '@/lib/posEmergency';
import { searchProductsRanked } from '@/lib/productMatch';
import { formatPrice } from '@/lib/utils';

const field = 'w-full min-h-11 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-sm text-[var(--foreground)]';
const button = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold hover:bg-[var(--accent)] disabled:opacity-50';

function formatTime(value) {
  return new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
}

export default function EmergencyOrdersModal({ online, cartInUse, onReview, onChange, onClose }) {
  const titleId = useId();
  const [catalog] = useState(readEmergencyCatalog);
  const [drafts, setDrafts] = useState(readEmergencyDrafts);
  const [customerLabel, setCustomerLabel] = useState('');
  const [priceType, setPriceType] = useState('wholesale');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [deleteId, setDeleteId] = useState(null);
  const [closePrompt, setClosePrompt] = useState(false);
  const results = query.trim() ? searchProductsRanked(query, catalog.products, { limit: 20 }) : [];

  function close() {
    if (items.length || customerLabel.trim()) setClosePrompt(true);
    else onClose();
  }

  function refreshDrafts() {
    setDrafts(readEmergencyDrafts());
    onChange();
  }

  function add(product) {
    setItems(current => current.some(item => item.id === product.id)
      ? current.map(item => item.id === product.id ? { ...item, quantity: (Number(item.quantity) || 0) + 1 } : item)
      : [...current, { ...product, quantity: 1 }]);
    setMessage('');
  }

  function save() {
    setError('');
    try {
      saveEmergencyDraft({
        customerLabel, priceType,
        items: items.map(item => ({ ...item, quantity: Number(item.quantity) })),
      });
      refreshDrafts();
      setItems([]);
      setCustomerLabel('');
      setQuery('');
      setMessage('이 기기에 비상 주문을 저장했습니다.');
    } catch {
      setError('임시 저장에 실패했습니다. 수량과 브라우저 저장 공간을 확인해 주세요.');
    }
  }

  function discardDraft(id) {
    setError('');
    try {
      removeEmergencyDraft(id);
      setDeleteId(null);
      refreshDrafts();
      setMessage('임시 주문을 삭제했습니다.');
    } catch {
      setError('임시 주문을 삭제하지 못했습니다.');
    }
  }

  const formatUnit = (product) => formatPrice(priceType === 'retail' ? (product.retail || product.wholesale || 0) : (product.wholesale || 0));
  const quantitiesValid = items.length > 0 && items.every(item => Number.isSafeInteger(Number(item.quantity)) && Number(item.quantity) > 0);

  return (
    <ViewportModal className="store-dispatch-backdrop move-dialog-backdrop" onClick={close}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="store-dispatch-dialog move-dialog motion-modal-panel flex w-full max-w-2xl flex-col border bg-[var(--card)] text-[var(--foreground)]"
        onClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); if (closePrompt) setClosePrompt(false); else close(); } }}>
        <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--border)] p-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-bold">비상 주문</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--muted-foreground)]">
              이 기기에 주문을 임시 저장합니다. 연결이 돌아오면 최신 상품·재고를 확인하고 주문서를 확정하세요.
            </p>
          </div>
          <button type="button" className={button} aria-label="비상 주문 닫기" onClick={close}><X size={17} /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {catalog.savedAt
            ? <p className="text-xs text-[var(--muted-foreground)]">상품 목록 저장 시각 {formatTime(catalog.savedAt)} · 마지막 확인 단가</p>
            : <p className="rounded-lg bg-[var(--background)] p-3 text-sm">저장된 상품 목록이 없습니다. 서버에 연결해 상품을 한 번 불러오면 비상 주문을 작성할 수 있습니다.</p>}
          {catalog.products.length > 0 && (
            <div className="space-y-2">
              <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
                <input className={field} aria-label="거래처명 또는 구분 이름" placeholder="거래처명 또는 구분 이름" maxLength={60} value={customerLabel} onChange={e => setCustomerLabel(e.target.value)} />
                <select className={field} aria-label="비상 주문 단가 기준" value={priceType} onChange={e => setPriceType(e.target.value)}>
                  <option value="wholesale">도매가</option><option value="retail">소비자가</option>
                </select>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-3.5 text-[var(--muted-foreground)]" size={16} />
                <input autoFocus className={`${field} pl-9`} placeholder="저장된 상품 검색" aria-label="저장된 상품 검색" value={query} onChange={e => setQuery(e.target.value)} />
              </div>
              {query.trim() && (
                <ul className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
                  {results.length === 0 && <li className="p-3 text-sm text-[var(--muted-foreground)]">일치하는 상품이 없습니다.</li>}
                  {results.map(product => <li key={product.id}>
                    <button type="button" onClick={() => add(product)}
                      className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--accent)]">
                      <Plus size={16} className="shrink-0 text-[var(--primary)]" />
                      <span className="min-w-0 flex-1 break-words">{product.name}</span>
                      <span className="shrink-0 tabular-nums">{formatUnit(product)}원</span>
                    </button>
                  </li>)}
                </ul>
              )}
              {items.length > 0 && <ul aria-label="비상 주문 품목" className="space-y-1">
                {items.map(item => <li key={item.id} className="flex min-w-0 items-center gap-2 rounded-lg bg-[var(--background)] p-2">
                  <span className="min-w-0 flex-1 break-words text-sm font-semibold">{item.name}</span>
                  <input className={`${field} !w-20 shrink-0 tabular-nums`} type="number" inputMode="numeric" min="1" step="1"
                    aria-label={`${item.name} 수량`} value={item.quantity} onChange={e => setItems(current => current.map(row => row.id === item.id ? { ...row, quantity: e.target.value } : row))} />
                  <button type="button" className={button} onClick={() => setItems(current => current.filter(row => row.id !== item.id))} aria-label={`${item.name} 빼기`}><X size={16} /></button>
                </li>)}
              </ul>}
            </div>
          )}
          <section className="border-t border-[var(--border)] pt-3" aria-label="이 기기에 저장된 비상 주문">
            <h3 className="text-sm font-bold">임시 주문 {drafts.length}건</h3>
            {drafts.length === 0 && <p className="mt-2 text-sm text-[var(--muted-foreground)]">저장된 임시 주문이 없습니다.</p>}
            <ul className="mt-2 space-y-2">
              {drafts.map(draft => (
                <li key={draft.id} className="rounded-lg border border-[var(--border)] p-3">
                  <p className="break-words text-sm font-bold">{draft.customerLabel || '일반고객'} · {draft.priceType === 'retail' ? '소비자가' : '도매가'}</p>
                  <p className="mt-1 text-xs text-[var(--muted-foreground)]">{formatTime(draft.savedAt)}</p>
                  <p className="mt-1 break-words text-sm">{draft.items.map(item => `${item.name} × ${item.quantity}`).join(', ')}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={`${button} text-[var(--primary)]`} disabled={!online || cartInUse}
                      onClick={() => { const failure = onReview(draft); if (failure) setError(failure); }}>
                      주문서로 불러오기
                    </button>
                    {deleteId === draft.id
                      ? <><button type="button" className={`${button} text-[var(--destructive)]`} onClick={() => discardDraft(draft.id)}>삭제 확인</button><button type="button" className={button} onClick={() => setDeleteId(null)}>취소</button></>
                      : <button type="button" className={button} onClick={() => setDeleteId(draft.id)}>삭제</button>}
                  </div>
                  {online && cartInUse && <p className="mt-1 text-xs text-[var(--muted-foreground)]">현재 장바구니를 비운 뒤 불러올 수 있습니다.</p>}
                  {!online && <p className="mt-1 text-xs text-[var(--muted-foreground)]">연결이 복구되면 주문서로 불러올 수 있습니다.</p>}
                </li>
              ))}
            </ul>
          </section>
        </div>
        <footer className="move-dialog-footer shrink-0 border-t border-[var(--border)] bg-[var(--card)] px-4 py-3">
          {closePrompt && <div className="mb-2 flex flex-wrap items-center gap-2" role="status">
            <span className="grow text-xs">작성 중인 내용이 저장되지 않았습니다.</span>
            <button type="button" className={button} onClick={() => setClosePrompt(false)}>계속 작성</button>
            <button type="button" className={button} onClick={onClose}>저장 없이 닫기</button>
          </div>}
          {message && <p role="status" className="mb-2 text-sm text-[var(--primary)]">{message}</p>}
          {error && <p role="alert" className="mb-2 text-sm text-[var(--destructive)]">{error}</p>}
          <button type="button" className={`${button} w-full bg-[var(--primary)] text-white hover:brightness-95 disabled:bg-[var(--muted)] disabled:text-[var(--muted-foreground)]`}
            disabled={!quantitiesValid} onClick={save}>이 기기에 임시 저장</button>
        </footer>
      </section>
    </ViewportModal>
  );
}
