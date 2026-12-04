import { useEffect, useId, useState } from 'react';
import { Activity, ExternalLink } from 'lucide-react';

const storageKey = 'move-pos-disk-io-readings';
const observabilityUrl = 'https://supabase.com/dashboard/project/jubzppndcclhnvgbvrxr/observability';
const maxReadings = 20;
const timeFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false,
});
const statusText = {
  offline: '인터넷 연결 끊김',
  server: '서버 응답 지연',
  checking: '연결 확인 중',
};

function readHistory() {
  try {
    const records = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(records)) return [];
    return records.filter(record =>
      Number.isFinite(record?.value) && record.value >= 0 && record.value <= 100 &&
      Number.isFinite(record.checkedAt) && record.checkedAt > 0 && record.checkedAt <= Date.now()
    ).sort((a, b) => b.checkedAt - a.checkedAt).slice(0, maxReadings);
  } catch {
    return [];
  }
}

export default function ServerHealthCard({ connected, connectionProblem, lastOrderReadAt, onOpenOrderBackup, onOpenRestart }) {
  const inputId = useId();
  const [history, setHistory] = useState(readHistory);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const current = history[0];
  const value = Number(input);
  const valid = input.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 100;
  const balanceColor = current?.value === 0 ? 'var(--destructive)' : current?.value <= 20 ? 'var(--warning)' : 'var(--primary)';
  const connectionLabel = statusText[connectionProblem] || (connected ? '서버 연결됨' : '연결 확인 중');

  useEffect(() => {
    function onStorage(event) {
      if (event.key === storageKey || event.key === null) setHistory(readHistory());
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function saveReading(event) {
    event.preventDefault();
    if (!valid) return;
    const checkedAt = Date.now();
    const updated = [{ value, checkedAt }, ...readHistory().filter(record => record.checkedAt !== checkedAt)].slice(0, maxReadings);
    try {
      localStorage.setItem(storageKey, JSON.stringify(updated));
      setHistory(updated);
      setInput('');
      setError('');
    } catch {
      setError('이 브라우저에 기록을 저장할 수 없습니다.');
    }
  }

  return (
    <section aria-label="서버 모니터링" className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--foreground)]">
          <Activity size={17} className="shrink-0 text-[var(--primary)]" aria-hidden="true" /> 서버 모니터링
        </h2>
        <a href={observabilityUrl} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)] hover:bg-[var(--accent)]">
          Supabase에서 확인 <ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>

      <div className="mt-2 grid gap-4 sm:grid-cols-2">
        <div>
          <p className="text-sm font-semibold" style={{ color: connected ? 'var(--success)' : 'var(--warning)' }}>{connectionLabel}</p>
          {lastOrderReadAt && <p className="mt-1 text-xs text-[var(--muted-foreground)]">
            마지막 주문 조회 성공 {timeFormatter.format(lastOrderReadAt)}
          </p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={onOpenOrderBackup}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)] hover:bg-[var(--accent)]">로컬 주문 백업</button>
            <button type="button" onClick={onOpenRestart}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)] hover:bg-[var(--accent)]">Supabase 재시작</button>
          </div>
        </div>
        <div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3 className="text-sm font-semibold">디스크 I/O 잔량</h3>
            {current ? <strong className="text-lg tabular-nums" style={{ color: balanceColor }}>{current.value}%</strong>
              : <span className="text-sm text-[var(--muted-foreground)]">기록 없음</span>}
            {current?.value === 0 && <span className="text-xs font-bold text-[var(--destructive)]">소진</span>}
            {current?.value > 0 && current.value <= 20 && <span className="text-xs font-bold text-[var(--warning)]">잔량 낮음</span>}
          </div>
          {current && <>
            <div role="meter" aria-label="마지막으로 기록한 디스크 I/O 잔량" aria-valuemin={0} aria-valuemax={100} aria-valuenow={current.value}
              className="my-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--accent)]">
              <div className="h-full rounded-full" style={{ width: `${current.value}%`, backgroundColor: balanceColor }} />
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">마지막 기록 {timeFormatter.format(current.checkedAt)} (한국시간)</p>
          </>}
          <details className="mt-2 text-sm">
            <summary className="min-h-9 cursor-pointer py-2 font-semibold text-[var(--primary)]">잔량 기록 · 이력</summary>
            <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">Supabase에서 확인한 비율을 입력하면 이 브라우저에 저장됩니다.</p>
            <form onSubmit={saveReading} className="mt-2 flex flex-wrap items-end gap-2">
              <label htmlFor={inputId} className="flex flex-col gap-1 text-xs font-medium">
                확인한 잔량 (%)
                <input id={inputId} type="number" inputMode="decimal" min="0" max="100" step="any" value={input}
                  onChange={event => setInput(event.target.value)}
                  className="min-h-11 w-28 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-base" />
              </label>
              <button type="submit" disabled={!valid}
                className="min-h-11 rounded-lg border border-[var(--border)] px-3 font-semibold text-[var(--primary)] hover:bg-[var(--accent)] disabled:opacity-50">기록</button>
            </form>
            {error && <p role="status" className="mt-2 text-xs text-[var(--destructive)]">{error}</p>}
            {history.length > 0 && <ul aria-label="I/O 잔량 이력" className="mt-2 max-h-44 divide-y divide-[var(--border)] overflow-y-auto">
              {history.map(record => <li key={record.checkedAt} className="flex items-baseline justify-between gap-2 py-2 text-xs">
                <time dateTime={new Date(record.checkedAt).toISOString()}>{timeFormatter.format(record.checkedAt)}</time>
                <strong className="tabular-nums">{record.value}%</strong>
              </li>)}
            </ul>}
          </details>
        </div>
      </div>
    </section>
  );
}
