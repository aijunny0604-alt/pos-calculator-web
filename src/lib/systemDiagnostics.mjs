const storageKey = 'move-pos-system-diagnostics-v1';
const retention = 60;
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const subscribers = new Set();
const monitoredBrowsers = new WeakSet();
const routeNames = {
  orders: '주문', products: '상품', customers: '거래처', saved_carts: '저장 장바구니',
  external_orders: '스마트스토어 주문', external_order_items: '스마트스토어 주문 상품',
  external_sync_logs: '스마트스토어 연동 기록', external_sync_cursors: '스마트스토어 동기화 위치',
  external_products: '스마트스토어 상품', order_packing: '포장 상태', order_returns: '반품',
  ai_learning: 'AI 학습 데이터', payments: '페이먼트', purchase_orders: '매입 발주',
};
const serviceNames = {
  network: '이 PC의 인터넷', supabase: 'Supabase', naver: '네이버 스마트스토어',
  movis: 'MOVIS', share: '매장 공유', gemini: 'Google Gemini', groq: 'Groq',
  openai: 'OpenAI', api: '외부 또는 앱 API',
};
export const storeSyncCodes = {
  auth: 'NAVER_TOKEN_FAILED', failed: 'NAVER_SYNC_FAILED', stale: 'NAVER_SYNC_STALE',
};
export const invalidNaverApp = 'auth.eapp-application.status.invalid';

const notes = {
  OFFLINE: '인터넷 연결이 끊겼습니다.',
  REQUEST_FAILED: '서버에 연결할 수 없거나 응답을 받지 못했습니다.',
  REQUEST_TIMEOUT: '요청에 대한 응답 시간이 초과되었습니다.',
  RESPONSE_INVALID: '서버 응답을 읽을 수 없습니다.',
  REALTIME_ERROR: '실시간 변경 알림 연결에 실패했습니다.',
  REALTIME_TIMEOUT: '실시간 변경 알림 연결 시간이 초과되었습니다.',
  NAVER_TOKEN_FAILED: '네이버에서 주문 연동에 필요한 인증 토큰을 발급하지 못했습니다.',
  [invalidNaverApp]: '네이버가 연동 앱의 상태를 이유로 인증을 거부했습니다. 커머스API센터에서 앱의 활성 상태를 확인하세요.',
  NAVER_SYNC_FAILED: '스마트스토어 주문 동기화가 연속으로 실패했습니다.',
  NAVER_SYNC_STALE: '15분 이상 정상 동기화 기록이 없습니다.',
  400: 'API가 요청 형식이나 내용을 거부했습니다.',
  401: 'API가 인증을 요구하거나 인증을 거부했습니다.',
  403: 'API가 요청에 필요한 접근 권한을 확인하지 못했습니다.',
  404: '요청한 API나 자료를 찾을 수 없습니다.',
  409: '기존 데이터와 요청이 충돌했습니다.',
  429: '요청 제한에 도달했습니다.',
};

export function diagnosticsDescription(code) {
  return notes[code] || (Number(code) >= 500 ? '서버 또는 연동 서비스에서 오류가 발생했습니다.' : 'API 요청이 실패했습니다.');
}

export const diagnosticsService = service => serviceNames[service] || serviceNames.api;

function readEntries() {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(storageKey) || '[]');
    return Array.isArray(saved) ? saved.filter(row =>
      typeof row?.id === 'string' && typeof row.operation === 'string' &&
      Number.isFinite(row.firstAt) && Number.isFinite(row.lastAt) &&
      (row.recoveredAt == null || Number.isFinite(row.recoveredAt))
    ).slice(0, retention) : [];
  } catch {
    return [];
  }
}

let entries = readEntries();
let sequence = 0;
export const getDiagnostics = () => entries;
export const subscribeDiagnostics = listener => {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
};

function publish(next) {
  entries = next.slice(0, retention);
  try { globalThis.localStorage?.setItem(storageKey, JSON.stringify(entries)); } catch { /* 비공개 브라우징에서도 현재 세션은 유지 */ }
  subscribers.forEach(listener => listener());
}

export function recordDiagnostic(target, code, now = Date.now()) {
  const key = [target.service, target.operation, target.method || ''].join('/');
  const active = entries.find(row => row.key === key && row.recoveredAt == null);
  if (code === null) {
    if (active) publish(entries.map(row => row === active ? { ...row, recoveredAt: now } : row));
    return;
  }
  if (active) {
    const next = { ...active, lastAt: now, count: active.count + 1, code };
    publish([next, ...entries.filter(row => row !== active)]);
    return;
  }
  publish([{
    ...target, key, id: `${now}-${++sequence}`, code, firstAt: now, lastAt: now,
    count: 1, recoveredAt: null,
  }, ...entries]);
}

function requestMethod(input, init) {
  const method = String(init?.method || input?.method || 'GET').toUpperCase();
  return methods.has(method) ? method : '기타';
}

export function diagnosticTarget(input, init, origin) {
  let url;
  try {
    url = new URL(input?.url || input, origin);
  } catch {
    return null;
  }
  const method = requestMethod(input, init);
  const [, area, version, resource] = url.pathname.split('/');
  let service = 'api';
  let operation = 'API 요청';

  if (url.hostname.endsWith('.supabase.co')) {
    service = 'supabase';
    if (area === 'rest' && version === 'v1') operation = Object.prototype.hasOwnProperty.call(routeNames, resource)
      ? routeNames[resource]
      : resource === 'rpc' ? 'DB 함수 실행' : 'DB 자료 조회·저장';
    else if (area === 'functions') operation = '서버 함수 실행';
    else if (area === 'storage') operation = '파일 저장소';
    else if (area === 'auth') operation = '사용자 인증';
    else return null;
  } else if (url.hostname === 'api.commerce.naver.com') {
    service = 'naver';
    operation = '커머스 API';
  } else if (url.port === '43127' && area === 'api') {
    service = 'movis';
    operation = '로컬 브리지';
  } else if (url.port === '43128') {
    service = 'share';
    operation = '매장 PC 연결';
  } else if (url.hostname === 'generativelanguage.googleapis.com') {
    service = 'gemini';
    operation = 'AI 요청';
  } else if (url.hostname === 'api.groq.com') {
    service = 'groq';
    operation = 'AI 요청';
  } else if (url.hostname === 'api.openai.com') {
    service = 'openai';
    operation = 'AI 요청';
  } else if (!['api', 'rest', 'graphql'].includes(area)) {
    return null;
  }
  return { service, operation, method };
}

const networkTarget = { service: 'network', operation: '인터넷 연결' };
export const naverDiagnostic = { service: 'naver', operation: '주문 동기화' };
export const realtimeDiagnostic = { service: 'supabase', operation: '주문·재고 실시간 알림' };

export function installDiagnostics(browser = window) {
  if (monitoredBrowsers.has(browser)) return;
  monitoredBrowsers.add(browser);
  const nativeFetch = browser.fetch.bind(browser);
  const offline = () => recordDiagnostic(networkTarget, 'OFFLINE');
  const online = () => recordDiagnostic(networkTarget, null);
  browser.addEventListener('offline', offline);
  browser.addEventListener('online', online);
  if (browser.navigator.onLine === false) offline();
  else online();

  browser.fetch = async (input, init) => {
    const target = diagnosticTarget(input, init, browser.location.href);
    if (!target) return nativeFetch(input, init);

    const started = Date.now();
    try {
      const response = await nativeFetch(input, init);
      if (response.ok || response.status === 304) recordDiagnostic(target, null);
      else if (response.status >= 400) recordDiagnostic(target, String(response.status));
      return response;
    } catch (error) {
      if (error?.name === 'TimeoutError' || (error?.name === 'AbortError' && Date.now() - started >= 14_500)) {
        recordDiagnostic(target, 'REQUEST_TIMEOUT');
      } else if (error?.name !== 'AbortError') {
        recordDiagnostic(target, browser.navigator.onLine === false ? 'OFFLINE' : 'REQUEST_FAILED');
      }
      throw error;
    }
  };
}
