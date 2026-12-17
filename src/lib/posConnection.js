import { diagnosticTarget, recordDiagnostic } from './systemDiagnostics.mjs';

export function validateCoreData(orders, products, customers, carts) {
  if (![orders, products, customers, carts].every(Array.isArray)) {
    throw new Error('주문·상품·거래처·장바구니 자료를 모두 받지 못했습니다.');
  }
}

export const POS_CONNECTION_EVENT = 'pos-connection-result';
const coreRead = (url, isRead) => isRead ? String(url).match(/\/rest\/v1\/(orders|products|customers|saved_carts)(?:\?|$)/)?.[1] : null;
function reportConnectionResult(result, resource) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(POS_CONNECTION_EVENT, { detail: { result, resource } }));
}

// A read timeout is safe to retry. Never retry or time out writes here:
// a disconnected write can already have committed on the server.
export async function fetchPosJSON(url, options = {}, fetcher = fetch, reportSuccess = true) {
  const isRead = !options.method || options.method.toUpperCase() === 'GET';
  const controller = isRead ? new AbortController() : null;
  const cancel = () => controller?.abort();
  if (controller && options.signal) {
    if (options.signal.aborted) cancel();
    else options.signal.addEventListener('abort', cancel, { once: true });
  }
  const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
  const monitored = coreRead(url, isRead);
  const browserLocation = globalThis.window?.location?.href;
  try {
    const response = await fetcher(url, controller ? { ...options, signal: controller.signal } : options);
    if (controller?.signal.aborted) throw new DOMException('취소된 조회', 'AbortError');
    if (!response.ok) {
      const body = await response.text();
      if (monitored && !options.signal?.aborted && (response.status >= 500 || [401, 403, 429].includes(response.status))) reportConnectionResult('failure', monitored);
      throw new Error(`API error: ${response.status} - ${body}`);
    }
    let result;
    try {
      result = await response.json();
    } catch (error) {
      if (browserLocation && error?.name === 'SyntaxError') {
        const target = diagnosticTarget(url, options, browserLocation);
        if (target) recordDiagnostic({ ...target, operation: `${target.operation} 응답 형식` }, 'RESPONSE_INVALID');
      }
      throw error;
    }
    if (browserLocation) {
      const target = diagnosticTarget(url, options, browserLocation);
      if (target) recordDiagnostic({ ...target, operation: `${target.operation} 응답 형식` }, null);
    }
    if (controller?.signal.aborted) throw new DOMException('취소된 조회', 'AbortError');
    if (monitored && reportSuccess) reportConnectionResult('success', monitored);
    return result;
  } catch (error) {
    if (monitored && !options.signal?.aborted && (error.name === 'AbortError' || error instanceof TypeError)) reportConnectionResult('failure', monitored);
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (controller) options.signal?.removeEventListener('abort', cancel);
  }
}

// PostgREST 기본 응답 상한으로 오래된 거래/입금이 조용히 빠지지 않게 페이지를 끝까지 읽는다.
export async function fetchPosRows(url, options = {}, fetcher = fetch) {
  const { confirmEndWithoutCount = false, ...requestOptions } = options;
  const parsed = new URL(url);
  const requestedLimit = Number(parsed.searchParams.get('limit')) || Infinity;
  let offset = Number(parsed.searchParams.get('offset')) || 0;
  const rows = [];
  while (rows.length < requestedLimit) {
    const size = Math.min(500, requestedLimit - rows.length);
    parsed.searchParams.set('limit', String(size));
    parsed.searchParams.set('offset', String(offset));
    let total = null;
    let contentRange = null;
    const page = await fetchPosJSON(parsed.toString(), requestOptions, async (...args) => {
      const response = await fetcher(...args);
      contentRange = response.headers.get('content-range');
      const suffix = contentRange?.split('/')[1];
      if (suffix && suffix !== '*') total = Number(suffix);
      return response;
    }, false);
    if (!Array.isArray(page)) throw new Error('거래 자료 응답 형식이 올바르지 않습니다.');
    if (!page.length) {
      if (total != null && offset < total) throw new Error('거래 자료 일부를 받지 못했습니다. 다시 조회해주세요.');
      break;
    }
    rows.push(...page); offset += page.length;
    if (total != null ? offset >= total : (!confirmEndWithoutCount || !contentRange) && page.length < size) break;
  }
  // 첫 페이지 성공만으로 이전의 뒷페이지 실패를 지우지 않는다.
  const resource = coreRead(url, !options.method || options.method.toUpperCase() === 'GET');
  if (resource && !options.signal?.aborted) reportConnectionResult('success', resource);
  return rows;
}
