import { useEffect, useState } from 'react';
import './ServerConnectionFeedback.css';

const showLoadingAfter = 450;
const showWarningAfter = 2200;
const exitDuration = 260;

export default function ServerConnectionFeedback({ problem, suppressed, children }) {
  const [serverWarningReady, setServerWarningReady] = useState(false);
  const [loaderMounted, setLoaderMounted] = useState(false);

  useEffect(() => {
    if (problem !== 'server') {
      setServerWarningReady(false);
      return;
    }
    const timer = setTimeout(() => setServerWarningReady(true), showWarningAfter);
    return () => clearTimeout(timer);
  }, [problem]);

  const warning = problem === 'offline' || (problem === 'server' && serverWarningReady);
  const loading = !suppressed && (problem === 'checking' || (problem === 'server' && !warning));

  useEffect(() => {
    const timer = setTimeout(() => setLoaderMounted(loading), loading ? showLoadingAfter : exitDuration);
    return () => clearTimeout(timer);
  }, [loading]);

  return (
    <>
      {loaderMounted && !suppressed && (
        <div className="server-feedback-position no-print">
          <div
            className="server-feedback"
            data-exiting={!loading || undefined}
            role={loading ? 'status' : undefined}
            aria-hidden={!loading || undefined}
          >
            <div className="server-feedback-portal" aria-hidden="true">
              <span /><span /><span /><span />
            </div>
            <div className="server-feedback-message">서버 데이터 불러오는 중</div>
            <div className="server-feedback-track" aria-hidden="true" />
          </div>
        </div>
      )}
      {warning && !suppressed && children}
    </>
  );
}
