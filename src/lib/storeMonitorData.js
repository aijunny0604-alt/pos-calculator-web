import { fetchPosRows } from './posConnection.js';

const RECENT_LIMIT = 200;
const monitorFields = ['id', 'received_at', 'updated_at', 'order_status', 'detail_fetched_at', 'internal_order_id',
  'needs_naver_dispatch', 'needs_naver_confirm', 'needs_naver_cancel', 'naver_dispatch_succeeded_at',
  'naver_confirm_succeeded_at', 'naver_cancel_succeeded_at'];

export function sameStoreSnapshot(previous, next) {
  if (previous.length !== next.length) return false;
  const byId = new Map(previous.map(row => [row.id, row]));
  return next.every(row => {
    const old = byId.get(row.id);
    return old && monitorFields.every(field => row[field] === old[field]);
  });
}

// 최근 200건 아래쪽만 보충한다. 경계 시각에 여러 주문이 있을 수 있어 같은 시각도 포함한다.
export function storeHistoryWindow(orders, range) {
  if (orders.length < RECENT_LIMIT) return null;
  const cutoff = orders.map(row => Date.parse(row.received_at)).filter(Number.isFinite)
    .sort((a, b) => b - a)[RECENT_LIMIT - 1];
  const from = range?.from.getTime() ?? -Infinity;
  const to = Math.min(range?.to.getTime() ?? Infinity, cutoff + 1);
  return from < to ? { from, to } : null;
}

// 조회 구간은 시작 포함, 끝 제외. 이미 불러온 구간은 다시 내려받지 않는다.
export function missingStoreWindows(request, covered) {
  if (!request) return [];
  return covered.reduce((gaps, span) => gaps.flatMap(gap => {
    if (span.to <= gap.from || gap.to <= span.from) return [gap];
    const result = [];
    if (gap.from < span.from) result.push({ from: gap.from, to: span.from });
    if (span.to < gap.to) result.push({ from: span.to, to: gap.to });
    return result;
  }), [request]);
}

export async function fetchStoreHistory(baseUrl, headers, { from, to }, fetcher = fetch, signal) {
  const url = new URL(`${baseUrl}/rest/v1/external_orders`);
  if (Number.isFinite(from)) url.searchParams.append('received_at', `gte.${new Date(from).toISOString()}`);
  url.searchParams.append('received_at', `lt.${new Date(to).toISOString()}`);
  url.searchParams.set('order', 'received_at.desc,id.desc');
  return fetchPosRows(url.toString(), { headers, signal }, fetcher);
}

// 큐 처리 중에는 큰 raw_payload와 상품/이미지를 매번 재조회하지 않는다.
export async function fetchStoreDispatchStates(baseUrl, headers, ids, fetcher = fetch) {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  const rows = [];
  for (let i = 0; i < unique.length; i += 50) {
    const url = new URL(`${baseUrl}/rest/v1/external_orders`);
    url.searchParams.set('id', `in.(${unique.slice(i, i + 50).map(id => `"${id.replace(/["\\]/g, '')}"`).join(',')})`);
    url.searchParams.set('select', 'id,order_status,needs_naver_dispatch,needs_naver_confirm,naver_dispatch_succeeded_at,naver_confirm_succeeded_at,naver_cancel_succeeded_at,naver_dispatch_error,naver_dispatch_attempted_at,naver_dispatch_next_retry_at');
    rows.push(...await fetchPosRows(url.toString(), { headers }, fetcher));
  }
  return rows;
}

// 최신 주문 상한 밖에 있는 오래된 미발송도 별도로 끝까지 조회한다.
// 내부 전환(converted/internal_order_id)은 제외 조건으로 사용하지 않는다.
export async function fetchStoreMonitorOrders(baseUrl, headers, fetcher = fetch, summaryOnly = false) {
  const recent = new URL(`${baseUrl}/rest/v1/external_orders`);
  recent.searchParams.set('order', 'received_at.desc.nullslast,id.desc');
  recent.searchParams.set('limit', String(RECENT_LIMIT));
  if (summaryOnly) recent.searchParams.set('select', monitorFields.join(','));
  const outstanding = new URL(recent);
  outstanding.searchParams.delete('limit');
  outstanding.searchParams.set('naver_dispatch_succeeded_at', 'is.null');
  outstanding.searchParams.set('naver_cancel_succeeded_at', 'is.null');
  outstanding.searchParams.set('or', '(order_status.is.null,order_status.not.in.(shipped,DISPATCHED,DELIVERING,DELIVERED,DELIVERED_COMPLETED,PURCHASE_DECIDED,cancelled,CANCELED,CANCELED_BY_NOPAYMENT,RETURNED,EXCHANGED,PAYMENT_WAITING,PAY_WAITING))');
  const [latest, waiting] = await Promise.all([
    fetchPosRows(recent.toString(), { headers }, fetcher),
    fetchPosRows(outstanding.toString(), { headers }, fetcher),
  ]);
  // 최근 조회의 발송 완료 상태를 우선하여 요청 사이 상태 변경 때 대기 상태로 되돌리지 않는다.
  return [...new Map([...waiting, ...latest].map(order => [order.id, order])).values()];
}
