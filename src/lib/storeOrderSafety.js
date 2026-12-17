// 네이버의 최초 배송 상태와 교환 건의 재배송 상태는 별개다.
// 같은 상품주문에 남은 요청 사본이 이미 처리된 교환을 다시 열지 않도록 한다.
function claimSource(row) {
  const raw = row?.raw_payload;
  const po = raw?.productOrder;
  const type = po?.claimType || (raw?.exchange?.claimStatus ? 'EXCHANGE' : '');
  const status = po?.claimStatus || (type === 'EXCHANGE' && raw?.exchange?.claimStatus) || '';
  const completed = status === 'EXCHANGE_DONE' || row?.order_status === 'EXCHANGED' || po?.productOrderStatus === 'EXCHANGED';
  const progress = completed ? 'EXCHANGED' : status === 'EXCHANGE_REDELIVERING' ? status : null;
  return { id: po?.productOrderId || row?.provider_product_order_id, type, status, progress,
    date: po?.claimRequestDate || raw?.exchange?.claimRequestDate };
}

export function claimSources(order, items) {
  const primary = claimSource(order);
  if (!items.length) return [primary];
  const sources = items.map(claimSource);
  const index = sources.findIndex(s => primary.id && s.id ? String(primary.id) === String(s.id) : sources.length === 1);
  if (index < 0) return [...sources, primary];
  const item = sources[index];
  // 대표 상품과 품목의 수신 순서가 다를 때도 다른 상품·새 접수의 요청은 보존한다.
  const differentRequest = primary.date && item.date && Date.parse(primary.date) !== Date.parse(item.date);
  if (differentRequest) {
    if (Date.parse(primary.date) > Date.parse(item.date)) sources[index] = primary;
  } else if (!item.status && !item.type && !item.progress) {
    sources[index] = primary;
  } else if (primary.progress && /EXCHANGE/.test(item.type + item.status) &&
      !/REJECT|WITHDRAW/.test(item.status) && item.progress !== 'EXCHANGED') {
    sources[index] = primary;
  } else if (primary.status && !/EXCHANGE/.test(primary.type + primary.status) && primary.status !== item.status) {
    sources.push(primary);
  }
  return sources;
}

export function exchangeProgress(order, items = []) {
  const sources = claimSources(order, items);
  const active = sources.filter(s => s.progress);
  if (!active.length) return null;
  const status = active.some(s => s.progress === 'EXCHANGE_REDELIVERING') ? 'EXCHANGE_REDELIVERING' : 'EXCHANGED';
  const partial = sources.slice(0, items.length).some(s => !s.progress);
  return { status, partial, label: (partial ? '일부 ' : '') + (status === 'EXCHANGED' ? '교환 완료' : '교환 재배송 중') };
}

function activeClaim(source) {
  const { status: cs, type: ct } = source;
  if (!cs && !ct) return null;
  if (cs !== 'COLLECT_DONE' && /DONE|REJECT|WITHDRAW|COMPLET|CANCEL_NOT|NOT_REQUEST/i.test(cs)) return null;
  const type = /RETURN/i.test(ct + cs) ? 'RETURN' : /EXCHANGE/i.test(ct + cs) ? 'EXCHANGE' : 'CANCEL';
  if (type === 'EXCHANGE' && source.progress) return null;
  const labels = { COLLECT_DONE: '교환 수거 완료', COLLECTING: '교환 수거 중' };
  const label = type === 'EXCHANGE' ? (labels[cs] || '교환요청') : type === 'RETURN' ? '반품요청' : '취소요청';
  return { type, label, claimStatus: cs, claimType: ct };
}

export function getClaimInfo(order, items = []) {
  for (const source of claimSources(order, items)) {
    const claim = activeClaim(source);
    if (claim) return claim;
  }
  return null;
}

export function storeItemClaims(order, items) {
  return claimSources(order, items).map((source, i) => ({ item: items[i] || null, claim: activeClaim(source) }))
    .filter(entry => entry.claim);
}
export function storeAlert(order) {
  const claim=getClaimInfo(order);
  const labels={CANCEL_REQUEST:'취소 요청',CANCELED:'취소',CANCEL:'취소',RETURNED:'반품'};
  const label=claim?.label||labels[order?.order_status];
  return label?{label,claimType:claim?.type,key:`${order.id}:${claim?.claimStatus||order.order_status}:${claim?.type||''}`} : null;
}
export async function saveStoreQueue(update,id,patch){
  const result=await update(id,patch);
  if(!result?.id) throw new Error('처리 요청을 저장하지 못했습니다. 주문은 처리되지 않았습니다. 새로고침 후 다시 시도하세요.');
  return result;
}
import { isOrderDone, PAYMENT_PENDING_STATUSES } from './orderStatus.js';
export function validateStoreConversion(order,items){
  if(order.internal_order_id)throw new Error('이미 내부 주문으로 전환된 주문입니다. 새로고침해주세요.');
  if(isOrderDone(order)||exchangeProgress(order,items)||PAYMENT_PENDING_STATUSES.has(order.order_status)||getClaimInfo(order,items))throw new Error('미결제·취소/반품 요청·종결 주문은 전환할 수 없습니다. 네이버 상태를 확인해주세요.');
  if(!items.length||items.some(it=>!it.provider_product_name||it.provider_product_name.includes('⏳')||it.provider_product_name==='확인 필요'))throw new Error('주문 항목이 모두 준비되지 않아 전환을 중단했습니다.');
  if(items.some(it=>!Number.isSafeInteger(Number(it.quantity))||Number(it.quantity)<=0||it.unit_price==null||!Number.isFinite(Number(it.unit_price))||Number(it.unit_price)<0))throw new Error('수량 또는 금액이 올바르지 않아 전환을 중단했습니다.');
}
