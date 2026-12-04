import { useId } from 'react';
import { ExternalLink, RotateCcw, X } from 'lucide-react';
import ViewportModal from '@/components/ui/ViewportModal';

const projectSettings = 'https://supabase.com/dashboard/project/jubzppndcclhnvgbvrxr/settings/general';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold hover:bg-[var(--accent)]';

export default function SupabaseRestartModal({ onClose }) {
  const titleId = useId();
  return (
    <ViewportModal className="store-dispatch-backdrop move-dialog-backdrop" onClick={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="store-dispatch-dialog move-dialog motion-modal-panel flex w-full max-w-lg flex-col border bg-[var(--card)] text-[var(--foreground)]"
        onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] p-4">
          <h2 id={titleId} className="flex items-center gap-2 text-lg font-bold">
            <RotateCcw size={18} aria-hidden="true" /> Supabase 재시작
          </h2>
          <button type="button" className={button} onClick={onClose} aria-label="재시작 안내 닫기" autoFocus><X size={17} /></button>
        </header>
        <div className="min-h-0 space-y-2 overflow-y-auto p-4 text-sm leading-relaxed">
          <p><strong>MOVE WEP</strong> 관리자 설정에서 <strong>Restart project</strong>를 선택하세요.</p>
          <p className="text-[var(--muted-foreground)]">재시작하는 몇 분 동안 주문·재고 서버 연결이 끊깁니다. 서버가 돌아오면 POS가 자동으로 연결을 다시 확인합니다.</p>
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--border)] p-4">
          <button type="button" className={button} onClick={onClose}>닫기</button>
          <a href={projectSettings} target="_blank" rel="noopener noreferrer" className={`${button} text-[var(--primary)]`}>
            관리자 설정 열기 <ExternalLink size={15} aria-hidden="true" />
          </a>
        </footer>
      </section>
    </ViewportModal>
  );
}
