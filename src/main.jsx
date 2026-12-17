import React from 'react'
import ReactDOM from 'react-dom/client'
import * as Sentry from '@sentry/react'
import App from './App'
import './index.css'
import './styles/move-design.css'
import { enableAppMotion } from './lib/appMotion.mjs'
import { installDiagnostics } from './lib/systemDiagnostics.mjs'
import StoreQrConnect from './components/StoreQrConnect'

enableAppMotion()

Sentry.init({
  dsn: "https://fcee49eeaec122accdf54c42e6f33f3f@o4511136651345920.ingest.us.sentry.io/4511136713670656",
  tracesSampleRate: 0.5,
  enabled: import.meta.env.PROD,
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,
  integrations: [
    Sentry.replayIntegration(),
  ],
})

installDiagnostics()

const storeQrCandidate = window.__moveStoreQrCandidate || ''
delete window.__moveStoreQrCandidate
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
    <StoreQrConnect candidate={storeQrCandidate} />
  </React.StrictMode>
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // 첫 접속에서 오프라인용 분할 파일 다운로드가 주문 조회와 경쟁하지 않게 한다.
  const register = () => {
    clearTimeout(fallback);
    window.removeEventListener('pos-initial-read-settled', register);
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}offline-worker.js`)
      .catch(error => console.warn('비상 주문 화면 준비 실패', error))
  }
  const fallback = setTimeout(register, 8000)
  window.addEventListener('pos-initial-read-settled', register)
}
