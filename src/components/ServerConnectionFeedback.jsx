import { useEffect, useState } from 'react';
import './ServerConnectionFeedback.css';

const showLoadingAfter = 450;
const showWarningAfter = 2200;
const exitDuration = 620;

export default function ServerConnectionFeedback({ problem, suppressed, children, completed = 0, hasCartPanel = false }) {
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

  const done = !problem;
  return (
    <>
      {loaderMounted && !suppressed && !warning && (
        <div className="server-feedback-position no-print" data-cart={hasCartPanel || undefined}>
          <div
            className="server-feedback"
            data-exiting={done || undefined}
            role={loading ? 'status' : undefined}
            aria-hidden={!loading || undefined}
          >
            <svg viewBox="0 0 64 64" className="server-feedback-dial" fill="none" aria-hidden="true">
              <circle cx="32" cy="32" r="29" stroke="#87d9eb" strokeOpacity=".52" strokeWidth="3" strokeDasharray="1 4.06" />
              <circle cx="32" cy="32" r="23" stroke="#87d9eb" strokeOpacity=".22" />
              <g className="server-feedback-orbit">
                <path d="M9 32a23 23 0 0 1 23-23" stroke="#60ffe1" strokeWidth="2" strokeLinecap="round" />
                <circle cx="32" cy="9" r="2.5" fill="#defffb" />
                <path d="M55 32a23 23 0 0 1-23 23" stroke="#68b6fa" strokeWidth="1.5" strokeLinecap="round" />
              </g>
              {done ? <path d="m21.5 32 7 7 14-15" stroke="#89ffdf" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round" /> :
                <path d="M17 40 27 24h6l-1 8 7-8h7l-6 16h-5l4-10-9 10h-4l1-9-5 9Z" fill="#e9fffc" />}
            </svg>
            <div className="server-feedback-body">
              <div className="server-feedback-meta" aria-hidden="true">
                <span>MOVE MOTORS</span>
                <span><b>0{done ? 4 : completed}</b> / 04</span>
              </div>
              <div className="server-feedback-message">{done ? '동기화 완료' : '서버 데이터 불러오는 중'}</div>
              <div className="server-feedback-track" aria-hidden="true">
                {[0, 1, 2, 3].map(index => <i key={index} data-lit={done || index < completed || undefined} />)}
              </div>
            </div>
          </div>
        </div>
      )}
      {warning && !suppressed && children}
    </>
  );
}
