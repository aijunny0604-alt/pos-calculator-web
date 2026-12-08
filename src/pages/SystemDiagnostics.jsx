import { useState, useSyncExternalStore } from 'react';
import { Activity, AlertCircle, CheckCircle2, Clock3 } from 'lucide-react';
import {
  diagnosticsDescription, diagnosticsService, getDiagnostics, subscribeDiagnostics,
} from '@/lib/systemDiagnostics.mjs';

const timeFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'medium',
});
const formatTime = value => timeFormatter.format(new Date(value));

export default function SystemDiagnostics() {
  const rows = useSyncExternalStore(subscribeDiagnostics, getDiagnostics);
  const [filter, setFilter] = useState('all');
  const current = rows.filter(row => row.recoveredAt == null).length;
  const filtered = rows.filter(row => filter === 'all' || (filter === 'active' ? row.recoveredAt == null : row.recoveredAt != null));

  return (
    <section className="mx-auto max-w-5xl px-2 py-3 sm:px-4 md:py-4">
      <header className="mb-5 flex items-center gap-3">
        <div className="rounded-xl bg-[var(--accent)] p-3 text-[var(--primary)]">
          <Activity size={24} aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-xl font-bold md:text-2xl">서버·API 오류</h2>
          <p className="mt-1 break-keep text-sm text-[var(--muted-foreground)]">이 브라우저와 POS 연동에서 감지한 최근 오류를 최대 60건 보관합니다.</p>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap gap-2" aria-label="오류 상태 필터">
        {[
          ['all', '전체', rows.length], ['active', '현재 오류', current], ['recovered', '복구됨', rows.length - current],
        ].map(([id, label, count]) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
            className={`min-h-11 rounded-lg border px-3 text-sm font-semibold transition-colors ${
              filter === id ? 'border-[var(--primary)] bg-[var(--accent)] text-[var(--primary)]' : 'border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--accent)]'
            }`}>
            {label} {count}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-4 py-10 text-center text-sm text-[var(--muted-foreground)]">
          {filter === 'all' ? '기록된 오류가 없습니다.' : '선택한 상태의 오류가 없습니다.'}
        </div>
      ) : (
        <ul className="space-y-3">
          {filtered.map(row => {
            const recovered = row.recoveredAt != null;
            return (
              <li key={row.id} className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    {recovered ? <CheckCircle2 size={19} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--success)]" /> :
                      <AlertCircle size={19} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--warning)]" />}
                    <div>
                      <h3 className="break-keep font-bold">{diagnosticsService(row.service)} · {row.operation}</h3>
                      <p className="mt-1 break-keep text-sm text-[var(--muted-foreground)]">{diagnosticsDescription(row.code)}</p>
                    </div>
                  </div>
                  <span className={`rounded-md bg-[var(--accent)] px-2 py-1 text-xs font-semibold ${
                    recovered ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                  }`}>{recovered ? '복구됨' : '현재 오류'}</span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--border)] pt-3 text-sm">
                  <span className="break-all font-mono text-xs">{row.method && `${row.method} · `}{/^\d{3}$/.test(row.code) ? `HTTP ${row.code}` : row.code}</span>
                  <span className="inline-flex items-center gap-1.5 text-[var(--muted-foreground)]">
                    <Clock3 size={14} aria-hidden="true" /> 최근 발생 {formatTime(row.lastAt)}
                  </span>
                  {row.count > 1 && <span className="text-[var(--muted-foreground)]">{row.count}회 · 최초 {formatTime(row.firstAt)}</span>}
                  {recovered && <span className="text-[var(--muted-foreground)]">복구 {formatTime(row.recoveredAt)}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
