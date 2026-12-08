import { useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, X } from 'lucide-react';
import { getStoreSyncIssue } from '@/lib/storeSyncHealth';
import { supabase } from '@/lib/supabase';
import { invalidNaverApp, naverDiagnostic, recordDiagnostic, storeSyncCodes } from '@/lib/systemDiagnostics.mjs';

const checkInterval = 120_000;
const messages = {
  auth: '네이버 API 인증이 중단되어 새 주문을 가져오지 못하고 있습니다.',
  failed: '주문 동기화가 연속으로 실패했습니다. 새 주문은 스마트스토어 판매자센터에서 확인해 주세요.',
  stale: '15분 이상 정상 동기화 기록이 없습니다. 매장 PC의 연동 프로그램을 확인해 주세요.',
};
const appCenter = 'https://apicenter.commerce.naver.com/ko/member/application/manage/list';

export default function StoreSyncAlert({ connected, hidden, onOpenDiagnostics }) {
  const [issue, setIssue] = useState(null);
  const [dismissed, setDismissed] = useState(null);

  useEffect(() => {
    if (!connected) return;
    let disposed = false;
    let active = false;
    let nextCheck = 0;
    let authFailure;
    let incident;

    const check = async () => {
      if (document.hidden || !navigator.onLine || active || Date.now() < nextCheck) return;
      active = true;
      nextCheck = Date.now() + checkInterval;
      try {
        const summary = await supabase.getNaverSyncHealth();
        const latest = summary.lastCompleted;
        if (disposed) return;
        if (latest?.status === 'failed' && latest.id && authFailure?.id !== latest.id) {
          try {
            authFailure = { id: latest.id, invalid: await supabase.hasNaverInvalidAppStatus(latest.id) };
          } catch {
            authFailure = null;
          }
        }
        if (disposed) return;
        const invalidApp = latest?.id === authFailure?.id && authFailure?.invalid;
        const kind = getStoreSyncIssue(summary, invalidApp);
        if (kind) {
          const code = invalidApp ? invalidNaverApp : storeSyncCodes[kind];
          const stamp = `${latest?.id}:${code}`;
          if (incident !== stamp) {
            recordDiagnostic(naverDiagnostic, code);
            incident = stamp;
          }
        } else if (latest?.status === 'success' || latest?.status === 'no-changes') {
          recordDiagnostic(naverDiagnostic, null);
          incident = undefined;
        }
        setIssue(kind);
        if (!kind) {
          authFailure = null;
          setDismissed(null);
        }
      } catch {
        // POS 서버 연결 경고는 App에서 처리한다.
      } finally {
        active = false;
      }
    };

    void check();
    const timer = setInterval(check, checkInterval);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
    };
  }, [connected]);

  if (hidden || !connected || !issue || dismissed === issue) return null;

  return (
    <section aria-label="스마트스토어 연동 알림"
      className="no-print fixed inset-x-3 top-16 z-[70] max-w-[420px] rounded-xl border bg-[var(--card)] p-3 shadow-xl md:left-auto md:right-5 md:top-5">
      <div className="flex items-start gap-2.5">
        <AlertTriangle size={19} className="mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
        <div role="alert" className="min-w-0 flex-1 text-[var(--foreground)]">
          <p className="font-bold">스마트스토어 주문 연동 확인 필요</p>
          <p className="mt-1 break-keep text-sm leading-relaxed">{messages[issue]}</p>
        </div>
        <button type="button" aria-label="스마트스토어 연동 알림 닫기"
          className="-mr-1 -mt-1 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-[var(--accent)]"
          onClick={() => setDismissed(issue)}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="ml-7 mt-1 flex flex-wrap items-center gap-x-4">
        {onOpenDiagnostics && (
          <button type="button" onClick={onOpenDiagnostics}
            className="min-h-11 text-sm font-semibold text-[var(--primary)] hover:underline">
            오류 내역
          </button>
        )}
        {issue === 'auth' && (
          <a href={appCenter} target="_blank" rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-semibold text-[var(--primary)] hover:underline">
            네이버 앱 상태 확인 <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
      </div>
    </section>
  );
}
