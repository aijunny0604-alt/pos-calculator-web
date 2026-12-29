import './SmartStoreOrdersSummary.css';
import MotionBackdrop from '@/components/ui/MotionBackdrop';
// 네이버 스마트스토어 주문 페이지 (Phase 1 MVP)
// - Realtime 구독으로 새 주문 즉시 표시
// - 자동 매칭 후보 표시 + 수동 확정
// - 내부 주문으로 전환 (saveOrder)
// - Mock 데이터 주입 (Phase 1 — API 키 받기 전 테스트용)

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Camera, ShoppingBag, RefreshCw, Search, Check, X, AlertTriangle, Package, ArrowRight, Bell, BellOff, FlaskConical, ClipboardCheck, Truck, ExternalLink, Printer, Menu, Ban, Copy, Maximize2, Minimize2, Store, Clock, List, LayoutGrid, PanelsTopLeft, ChevronDown } from 'lucide-react';
import { supabase, supabaseClient } from '@/lib/supabase';
import { validPackingBadge } from '@/lib/orderPacking';
import { playAlertSound, isStoreAlertSoundOn, setStoreAlertSound } from '@/components/StoreOrderAlerts';
import { matchCustomer } from '@/lib/fuzzyMatch';
import { findProductCandidates, searchProductChoices } from '@/lib/productMatch';
import { isOrderDone, isOrderTerminal, isOrderPending, PAYMENT_PENDING_STATUSES } from '@/lib/orderStatus';
import { ORDER_STEPS, orderStage, storeOrderStatus, isStoreOrderTerminal, getStoreOrderView, matchesStoreWidget, isStoreAwaitingDispatch, storeOrderDateRange } from '@/lib/storeOrderView';
import { NAVER_COURIERS as DELIVERY_COMPANIES, DEFAULT_COURIER_CODE } from '@/lib/naverCouriers';
import { getClaimInfo, exchangeProgress, saveStoreQueue, validateStoreConversion } from '@/lib/storeOrderSafety';
import SyncMonitorWidget from '@/components/SyncMonitorWidget';
import StoreShippingDetails from '@/components/StoreShippingDetails';
import StoreCatalog from '@/components/StoreCatalog';
import StoreSoldOutAlerts, { useStoreSoldOutAlerts } from '@/components/StoreSoldOutAlerts';
import StoreFinance from '@/components/StoreFinance';
import StoreSales from '@/components/StoreSales';
import ViewportModal from '@/components/ui/ViewportModal';
import LogenScanControl from '@/components/LogenScanControl';
import { normalizeLogenTracking } from '@/lib/logenTracking';
import { storeRefreshInterval } from '@/lib/storeOrderView';
import { mergePosChange } from '@/lib/posRealtime';
import { sameStoreSnapshot } from '@/lib/storeMonitorData';
import useStoreHistory from '@/hooks/useStoreHistory';
import { orderPaymentTotal } from '@/lib/storeOrderAmount';
import { animateModalFullscreen } from '@/lib/modalFullscreenMotion';
import { getTodayKST } from '@/lib/utils';

const fmtNum = (n) => Number(n || 0).toLocaleString('ko-KR');
const fmtPayment = amount => amount === null ? '금액 확인 필요' : `${fmtNum(amount)}원`;
const sumPayments = (orders, itemsByOrder) => {
  const amounts = orders.map(order => orderPaymentTotal(order, itemsByOrder[order.id] || []));
  return amounts.some(amount => amount === null) ? null : amounts.reduce((sum, amount) => sum + amount, 0);
};
const storeDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const fmtDate = (s) => {
  if (!s) return '-';
  try {
    return storeDateFormatter.format(new Date(s)).replace(',', '');
  } catch { return s; }
};
// 송장번호 → 택배 배송조회 (네이버 통합검색 = 택배사 무관 범용, API 키 불필요)
const trackingUrl = (company, no) =>
  `https://search.naver.com/search.naver?query=${encodeURIComponent(`${company || ''} ${no} 택배조회`)}`;

// 네이버 스토어 상품페이지 직접 링크 — 주문 항목 raw_payload.productOrder.productId 사용.
// /main/products/{productId} 는 스토어 슬러그 몰라도 자동으로 해당 스토어(엠파츠=m_parts)로 리다이렉트.
// ⚠️ originalProductId 는 원본(다른 스토어)로 가니 쓰지 말 것. productId 가 엠파츠 판매 상품번호.
const itemProductId = (it) => it?.raw_payload?.productOrder?.productId || null;
const naverProductUrl = (it) => {
  const pid = itemProductId(it);
  return pid ? `https://smartstore.naver.com/main/products/${pid}` : null;
};

// 주문 1건 → 카톡에 바로 붙여넣기 좋은 평문. 이모지 라벨 + 상품 목록 + 합계.
const buildOrderCopyText = (order, items = [], isCash = false) => {
  const L = [];
  L.push('🧾 주문');
  if (order.buyer_name) L.push(`💳 입금자: ${order.buyer_name}`);
  if (order.receiver_name) L.push(`🎁 받는분: ${order.receiver_name}`);
  if (order.buyer_phone) L.push(`📞 ${order.buyer_phone}`);
  if (order.buyer_address) L.push(`📍 ${order.buyer_address}`);
  L.push(`🔖 주문번호 ${order.provider_order_id || '-'}`);
  L.push('');
  L.push('🛒 주문내역');
  if (items.length === 0) {
    L.push('· (상품 정보 없음)');
  } else {
    items.forEach((it) => {
      const lineTotal = Number(it.unit_price || 0) * Number(it.quantity || 0);
      let line = `· ${it.provider_product_name} ×${it.quantity || 1} — ${fmtNum(lineTotal)}원`;
      if (it.provider_product_option) line += `\n   (옵션: ${it.provider_product_option})`;
      L.push(line);
    });
  }
  L.push('');
  L.push(`💳 합계 ${fmtPayment(orderPaymentTotal(order, items))} (${isCash ? '🚚 착불' : '💰 선불'})`);
  return L.join('\n');
};

// 네이버 주문 수수료 집계 — 각 상품주문(raw_payload.productOrder)의 수수료 필드 합산.
// 결제수수료(paymentCommission) + 판매수수료(saleCommission) + 채널수수료(channelCommission)
// + 네이버쇼핑 연동수수료(knowledgeShoppingSellingInterlockCommission). 정산예정금액=expectedSettlementAmount.
const computeNaverFees = (items = []) => {
  let payment = 0, sale = 0, channel = 0, knowledge = 0, settlement = 0, paymentTotal = 0;
  let hasData = false;
  for (const it of items) {
    const po = it?.raw_payload?.productOrder;
    if (!po) continue;
    hasData = true;
    payment += Number(po.paymentCommission || 0);
    sale += Number(po.saleCommission || 0);
    channel += Number(po.channelCommission || 0);
    knowledge += Number(po.knowledgeShoppingSellingInterlockCommission || 0);
    settlement += Number(po.expectedSettlementAmount || 0);
    paymentTotal += Number(po.totalPaymentAmount || 0);
  }
  const totalFee = payment + sale + channel + knowledge;
  const rate = paymentTotal > 0 ? (totalFee / paymentTotal) * 100 : 0;
  return { hasData, payment, sale, channel, knowledge, settlement, paymentTotal, totalFee, rate };
};

// 고객정보만 따로 복사 (카톡/배송 라벨용)
const buildCustomerCopyText = (order) => {
  const L = [];
  if (order.buyer_name) L.push(`입금자: ${order.buyer_name}`);
  if (order.receiver_name) L.push(`받는분: ${order.receiver_name}`);
  if (order.buyer_phone) L.push(`연락처: ${order.buyer_phone}`);
  if (order.buyer_address) L.push(`주소: ${order.buyer_address}`);
  return L.join('\n');
};

// 클립보드 복사 (https 아닐 때 textarea 폴백)
const copyToClipboard = async (text) => {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 폴백으로 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
};

// 받는사람(배송지 수령인) 이름 — receiver_name 컬럼 우선, 없으면 raw_payload 배송지에서.
// 택배는 받는사람 기준으로 보내므로 입금자(buyer_name)와 구별해 표기.
const getReceiverName = (order, items = []) => {
  if (order?.receiver_name) return order.receiver_name;
  const po = order?.raw_payload?.productOrder
    || items.find((i) => i?.raw_payload?.productOrder?.shippingAddress)?.raw_payload?.productOrder;
  return po?.shippingAddress?.name || null;
};

// 배송수단 배지 — 방문수령 / 택배 / 직접배송 / 퀵 등 구분.
// 네이버 deliveryMethod(expectedDeliveryMethod) enum 기준.
const DELIVERY_METHOD = {
  DELIVERY: { label: '택배', icon: '📦', color: '#3b82f6', bg: 'rgba(59,130,246,0.14)' },
  GDFW_ISSUE_SVC: { label: '택배', icon: '📦', color: '#3b82f6', bg: 'rgba(59,130,246,0.14)' },
  VISIT_RECEIPT: { label: '방문수령', icon: '🏬', color: '#f59e0b', bg: 'rgba(245,158,11,0.18)' },
  DIRECT_DELIVERY: { label: '직접배송', icon: '🚚', color: '#a78bfa', bg: 'rgba(167,139,250,0.16)' },
  QUICK_SVC: { label: '퀵서비스', icon: '🛵', color: '#ef4444', bg: 'rgba(239,68,68,0.14)' },
  NOTHING: { label: '배송없음', icon: '🚫', color: '#7e9cb8', bg: 'rgba(126,156,184,0.14)' },
};
const getDeliveryMethod = (order, items = []) => {
  let code = order?.raw_payload?.productOrder?.expectedDeliveryMethod
    || order?.raw_payload?.delivery?.deliveryMethod || null;
  if (!code) {
    for (const it of items) {
      code = it?.raw_payload?.productOrder?.expectedDeliveryMethod
        || it?.raw_payload?.delivery?.deliveryMethod;
      if (code) break;
    }
  }
  if (!code) return null;
  return DELIVERY_METHOD[code] || { label: String(code), icon: '📦', color: '#7e9cb8', bg: 'rgba(126,156,184,0.14)' };
};
// 방문수령 주문 여부 (네이버 expectedDeliveryMethod === VISIT_RECEIPT) — 발송 버튼을 방문수령 처리로 스왑
const isVisitReceiptOrder = (order, items = []) => {
  let code = order?.raw_payload?.productOrder?.expectedDeliveryMethod
    || order?.raw_payload?.delivery?.deliveryMethod || null;
  if (!code) {
    for (const it of (items || [])) {
      code = it?.raw_payload?.productOrder?.expectedDeliveryMethod
        || it?.raw_payload?.delivery?.deliveryMethod;
      if (code) break;
    }
  }
  return code === 'VISIT_RECEIPT';
};

// 고객이 주문할 때 선택한 수령 방식을 주문자 옆에서도 바로 확인한다.
const VisitReceiptBadge = () => (
  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap"
    style={{ background: 'color-mix(in srgb, var(--warning) 16%, var(--card))', color: 'var(--warning)', border: '1px solid color-mix(in srgb, var(--warning) 45%, var(--border))' }}
    title="고객이 주문 시 방문수령을 선택했습니다">
    <Store className="w-3.5 h-3.5" aria-hidden="true" /> 방문수령
  </span>
);

// 상태별 색상 — 수명주기 단계가 한눈에 구분되도록 단계별로 고유 색 부여.
// 결제완료=시안(지금 처리!) → 발주확인=노랑(발송준비) → 발송=파랑 → 배송중=보라 → 완료=초록.
// 취소요청=주황(응답필요), 취소=빨강, 반품=핑크, 교환=마젠타. (2026-06-01 색 분리)
const STATUS_LABEL = {
  received: { label: '수신', color: '#7e9cb8', bg: 'rgba(126,156,184,0.15)' },
  // 입금대기 — 고객 미결제. 매장 액션은 없지만 "돈이 아직 안 들어온 건"이라 묻히면 안 된다.
  // (2026-07-22: 흐린 회색이라 결제완료 건과 구분이 안 된다는 지적 → 앰버로 승격)
  PAYMENT_WAITING: { label: '입금대기', color: '#b45309', bg: 'rgba(217,119,6,0.18)' },
  PAY_WAITING: { label: '입금대기', color: '#b45309', bg: 'rgba(217,119,6,0.18)' },
  // 결제완료/매칭 — 지금 처리해야 할 시작점 → 밝은 시안
  PAYED: { label: '결제완료', color: '#22d3ee', bg: 'rgba(34,211,238,0.16)' },
  matched: { label: '매칭됨', color: '#22d3ee', bg: 'rgba(34,211,238,0.16)' },
  // 발주확인 — 발송 준비 단계 → 노랑
  confirmed: { label: '발주확인', color: '#facc15', bg: 'rgba(250,204,21,0.16)' },
  // 내부주문 전환 — 내부 처리됨 → 틸
  converted: { label: '내부주문 전환', color: '#2dd4bf', bg: 'rgba(45,212,191,0.16)' },
  // 발송 — 발송 처리함 → 파랑
  shipped: { label: '발송완료', color: '#3b82f6', bg: 'rgba(59,130,246,0.18)' },
  DISPATCHED: { label: '발송중', color: '#3b82f6', bg: 'rgba(59,130,246,0.18)' },
  // 배송중 — 배송 진행 → 보라
  DELIVERING: { label: '배송중', color: '#a78bfa', bg: 'rgba(167,139,250,0.16)' },
  // 배송완료/구매확정 — 도착·최종 완료 → 초록 (진하기로 단계 구분)
  DELIVERED: { label: '배송완료', color: '#22c55e', bg: 'rgba(34,197,94,0.16)' },
  DELIVERED_COMPLETED: { label: '배송완료', color: '#22c55e', bg: 'rgba(34,197,94,0.16)' },
  PURCHASE_DECIDED: { label: '구매확정', color: '#16a34a', bg: 'rgba(22,163,74,0.2)' },
  // 취소/반품/교환 — 이상 흐름, 각각 다른 경고색
  CANCEL_REQUEST: { label: '취소요청', color: '#fb923c', bg: 'rgba(251,146,60,0.18)' },
  cancelled: { label: '취소', color: '#ff4d6d', bg: 'rgba(255,77,109,0.16)' },
  CANCELED: { label: '취소', color: '#ff4d6d', bg: 'rgba(255,77,109,0.16)' },
  CANCELED_BY_NOPAYMENT: { label: '미입금취소', color: '#ff4d6d', bg: 'rgba(255,77,109,0.16)' },
  RETURNED: { label: '반품', color: '#ec4899', bg: 'rgba(236,72,153,0.16)' },
  PARTIAL_EXCHANGE: { label: '상품별 상태 확인', color: 'var(--foreground)', bg: 'var(--muted)' },
  EXCHANGED: { label: '교환 완료', color: 'var(--primary)', bg: 'rgba(13,148,136,0.13)' },
  EXCHANGE_REDELIVERING: { label: '교환 재배송 중', color: '#3579d4', bg: 'rgba(59,130,246,0.13)' },
};

// 클레임 종류별 색 — 취소요청=주황 / 반품요청=핑크 / 교환요청=마젠타 (STATUS_LABEL 색과 통일)
const CLAIM_COLORS = { CANCEL: '#fb923c', RETURN: '#ec4899', EXCHANGE: '#d946ef' };

// 구매자 클레임(취소/반품/교환 요청) 감지 — ⚠️ 네이버는 취소요청을 productOrderStatus가 아니라
// productOrder.claimStatus(CANCEL_REQUEST 등)에 넣고 productOrderStatus는 PAYED/DELIVERED로 둔다.
// 그래서 order_status만 보면 취소요청이 안 보임 → raw_payload의 claimStatus/claimType을 직접 읽는다.
// 단건은 order.raw_payload.productOrder, 다건은 items[].raw_payload.productOrder에 있을 수 있어 둘 다 본다.
// 발주확인 가능 상태 (네이버 원본 + 내부 status 모두 포함)
const PENDING_CONFIRM_STATUSES = new Set(['received', 'PAYED', 'PAYMENT_WAITING', 'matched']);

// 기간 밖 미발송 안내도 위젯과 동일한 출고 판정을 사용한다.
function isPendingOutOfRange(o, items, dateRange) {
  if (!dateRange || !isStoreAwaitingDispatch(o, items) || !o.received_at) return false;
  const rec = new Date(o.received_at);
  return rec < dateRange.from || rec >= dateRange.to;
}

// 네이버 발송 실패 사유를 사장님이 이해할 메시지로 변환 (DB naver_dispatch_error 파싱).
// 예전엔 실패해도 화면에 안 떠서 "발송 안 됨"을 네이버에서야 발견했음 (2026-06-02 보강).
function dispatchErrorHint(err) {
  if (!err) return null;
  if (err.includes('104119')) return '택배사 코드를 네이버가 거부했어요 — 택배사를 다시 선택해 재시도하세요';
  if (err.includes('9999')) return '이미 발송/배송중이거나 클레임 상태라 발송처리가 안 돼요 (네이버에서 이미 처리된 주문)';
  const m = /"message":"([^"]+)"/.exec(err);
  return m ? `네이버 발송 실패: ${m[1]}` : `네이버 발송 실패: ${String(err).slice(0, 80)}`;
}

// 진행단계 스텝퍼 — 카드 상단에 가로로 표시. 지난 단계=초록 체크, 현재=강조, 이후=흐림.
function OrderStepper({ order, items = [] }) {
  const { stage, canceled, unpaid } = orderStage(order, items);
  const exchange = exchangeProgress(order, items);
  if (exchange && !exchange.partial && !canceled) {
    const meta = STATUS_LABEL[exchange.status];
    return <div className="px-4 py-2 text-sm font-bold" style={{ background: meta.bg, color: meta.color }}>
      {exchange.status === 'EXCHANGED' ? '✓ 교환 완료' : '교환품 발송 완료 · 재배송 중'}
    </div>;
  }
  // 입금대기 띠 — 단계와 무관하게 항상 위에 붙인다. 발주확인까지 갔어도 돈이 안 들어왔으면 알아야 한다.
  const unpaidBar = unpaid ? (
    <div className="px-4 py-1.5 flex items-center gap-1.5 border-b text-[11px] font-bold"
      style={{ borderColor: 'var(--border)', background: 'rgba(217,119,6,0.14)', color: '#b45309' }}>
      <Clock className="w-3.5 h-3.5" /> 입금대기 — 고객이 아직 결제하지 않았습니다
    </div>
  ) : null;
  // 결제 전 + 아무 진행 없음 = 퍼널 진입 전이라 스텝퍼를 그릴 게 없다
  if (unpaid && stage < 0) return unpaidBar;
  if (canceled) {
    const st = order.order_status;
    const label = st === 'RETURNED' ? '반품' : st === 'EXCHANGED' ? '교환'
      : st === 'CANCEL_REQUEST' ? '취소요청' : '취소';
    return (
      <div className="px-4 py-1.5 flex items-center gap-1.5 border-b text-[11px] font-bold"
        style={{ background: 'rgba(255,77,109,0.08)', borderColor: 'var(--border)', color: '#ff4d6d' }}>
        <Ban className="w-3.5 h-3.5" /> {label}된 주문 — 정상 배송 흐름에서 제외됨
      </div>
    );
  }
  return (
    <>
    {unpaidBar}
    <div className="px-3 sm:px-4 py-2 border-b flex items-center" style={{ borderColor: 'var(--border)' }}>
      {ORDER_STEPS.map((label, i) => {
        const done = i < stage;
        const active = i === stage;
        const color = done ? '#22c55e' : active ? '#ff3b3b' : 'var(--muted-foreground)';
        return (
          <div key={label} className="flex items-center" style={{ flex: i < ORDER_STEPS.length - 1 ? 1 : 'none' }}>
            <div className="flex flex-col items-center gap-0.5">
              <div className={`rounded-full flex items-center justify-center font-bold${active ? ' animate-pulse' : ''}`}
                style={{
                  width: active ? 24 : 20, height: active ? 24 : 20, fontSize: active ? 11 : 10,
                  background: done ? '#22c55e' : active ? '#ff3b3b' : 'var(--muted)',
                  color: done ? '#001a1a' : active ? '#fff' : color,
                  border: active ? '2px solid #ff6b6b' : done ? 'none' : '1px solid var(--border)',
                  boxShadow: active ? '0 0 0 4px rgba(255,59,59,0.2), 0 0 14px 2px rgba(255,59,59,0.85)' : 'none',
                }}>
                {done ? '✓' : i + 1}
              </div>
              <span className="text-[9px] sm:text-[10px] font-bold whitespace-nowrap"
                style={{ color, opacity: done || active ? 1 : 0.55, textShadow: active ? '0 0 8px rgba(255,59,59,0.6)' : 'none' }}>
                {label}
              </span>
            </div>
            {i < ORDER_STEPS.length - 1 && (
              <div className="flex-1 h-0.5 mx-1 rounded mb-3" style={{ background: i < stage ? '#22c55e' : 'var(--border)' }} />
            )}
          </div>
        );
      })}
    </div>
    </>
  );
}

// 처리 완료 상태 (카드 기본 숨김 대상)
// Codex C-3 fix: CANCEL_REQUEST 제거 — 구매자 취소 요청은 아직 미처리 상태 (사장님 응답 필요)
// 네이버 스토어 통합 거래처명 (실 buyer 는 memo 에 기록)
const NAVER_STORE_CUSTOMER_NAME = '엠파츠';

// 네이버 커머스 API 호환 택배사 코드는 공유 모듈(@/lib/naverCouriers)에서 import (상단)

const PROVIDER_LABEL = {
  naver: { label: '네이버', color: '#03c75a' },
  coupang: { label: '쿠팡', color: '#f37520' },
  gmarket: { label: 'G마켓', color: '#00a651' },
  mock: { label: '🧪 Mock', color: '#a78bfa' },
};

// 액션 버튼 고급 디자인 — 아이콘 + 테두리 + 호버 입체감(살짝 떠오름 + 그림자)
const ACTION_VARIANTS = {
  primary: { bg: 'var(--primary)', color: '#fff', border: 'transparent', shadow: '0 1px 2px rgba(0,0,0,0.12)' },
  purple: { bg: 'rgba(167,139,250,0.12)', color: '#7c5cf5', border: 'rgba(167,139,250,0.5)' },
  green: { bg: 'rgba(3,199,90,0.12)', color: '#06a850', border: 'rgba(3,199,90,0.45)' },
  blue: { bg: 'rgba(59,130,246,0.10)', color: '#2f7df0', border: 'rgba(59,130,246,0.45)' },
  red: { bg: 'rgba(255,77,109,0.10)', color: '#ea3a56', border: 'rgba(255,77,109,0.45)' },
  amber: { bg: 'rgba(245,158,11,0.14)', color: '#d97706', border: 'rgba(245,158,11,0.5)' },
};
// 카드 뷰 액션 버튼 공통 클래스 (전체폭 그리드 셀, 컴팩트 ActionBtn과 동일 호버 입체감)
const CARD_ACTION_CLASS = "py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-1.5 min-h-[44px] border transition-all duration-150 hover:-translate-y-px hover:shadow-md hover:brightness-[1.03] active:translate-y-0 active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1";

// 상세 모달 푸터 버튼 공통 클래스 (flex-1 균등 + 고급 호버, 항상 하단 고정)
const MODAL_FOOTER_CLASS = "flex-1 min-w-[84px] px-3 py-2.5 rounded-lg text-sm font-bold inline-flex items-center justify-center gap-1.5 border transition-all duration-150 hover:-translate-y-px hover:shadow-md hover:brightness-[1.03] active:translate-y-0 active:shadow-none";

function ActionBtn({ onClick, icon: Icon, label, variant = 'purple', title }) {
  const v = ACTION_VARIANTS[variant] || ACTION_VARIANTS.purple;
  return (
    <button
      onClick={onClick}
      title={title || label}
      className="px-3 py-2 lg:px-2.5 lg:py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap inline-flex items-center justify-center gap-1 min-h-[44px] lg:min-h-0 border transition-all duration-150 hover:-translate-y-px hover:shadow-md hover:brightness-[1.03] active:translate-y-0 active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1"
      style={{ background: v.bg, color: v.color, borderColor: v.border, boxShadow: v.shadow }}
    >
      {Icon && <Icon className="w-3.5 h-3.5 flex-shrink-0" />}
      {label}
    </button>
  );
}

// 상품 대문 이미지 썸네일 — 카탈로그 캐시의 representative_image를 productId로 찾아 표시.
// referrerpolicy=no-referrer 로 네이버 CDN 핫링크 로드(검증됨). 없거나 로드 실패면 아이콘 자리.
function ProductThumb({ productId, images, onZoom, size = 44 }) {
  const url = productId ? images[String(productId)] : null;
  const [broken, setBroken] = useState(false);
  // 좁은 화면(모달 폭)에서 이미지가 상품명을 밀지 않게 최대폭을 뷰포트 기준으로도 제한
  const box = {
    width: size, height: size, maxWidth: '34vw', maxHeight: '34vw',
    borderRadius: 10, flexShrink: 0,
    border: '1px solid var(--border)', background: 'var(--background)', overflow: 'hidden',
  };
  if (!url || broken) {
    return (
      <div style={{ ...box, display: 'grid', placeItems: 'center' }} title={url ? '이미지 로드 실패' : '카탈로그에 이미지 없음'}>
        <Package className="w-4 h-4" style={{ color: 'var(--muted-foreground)', opacity: 0.5 }} />
      </div>
    );
  }
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onZoom?.(url); }}
      style={{ ...box, cursor: 'zoom-in', padding: 0 }} title="크게 보기">
      <img src={url} alt="" referrerPolicy="no-referrer" loading="lazy"
        onError={() => setBroken(true)}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
    </button>
  );
}

function hasConfirmedShipment(order, items) {
  if (order.needs_naver_dispatch || order.naver_dispatch_error || order.naver_cancel_succeeded_at) return false;
  const status = storeOrderStatus(order, items);
  const synced = ['DISPATCHED', 'DELIVERING', 'DELIVERED', 'DELIVERED_COMPLETED', 'PURCHASE_DECIDED'].includes(status);
  if (!synced && !order.naver_dispatch_succeeded_at) return false;
  const state = orderStage(order, items);
  if (state.canceled || state.unpaid || status?.includes('EXCHANGE')) return false;
  return !!String(order.naver_dispatch_tracking ?? '').trim() ||
    (items.length > 0 && items.every(item => String(item.tracking_number ?? '').trim()));
}

function shipmentNumber(item, order) {
  return item.tracking_number || item.raw_payload?.delivery?.trackingNumber ||
    (order.naver_dispatch_succeeded_at ? order.naver_dispatch_tracking : '');
}

function courierName(code) {
  return DELIVERY_COMPANIES.find(company => company.code === code)?.name || code || '';
}

function TrackingEditor({ order, items }) {
  const dialog = useRef(null);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const changed = items.some(item => item.raw_payload?.trackingHistory?.length);
  const copy = async id => {
    try {
      await navigator.clipboard.writeText(String(id));
      setMessage('상품주문번호를 복사했습니다.');
    } catch {
      setMessage('상품주문번호를 직접 선택해 복사해 주세요.');
    }
  };
  if (order.provider !== 'naver') return null;
  return (
    <div onClick={event => event.stopPropagation()}>
      <button type="button" title="네이버 송장 수정 및 변경 이력" className="rounded-lg border px-2 py-2 text-xs font-bold whitespace-nowrap"
        style={{ color: 'var(--primary)', borderColor: 'var(--primary)' }}
        onClick={() => {
          setMessage('');
          setOpen(true);
          dialog.current.showModal();
        }}>
        {changed ? '송장 수정 · 이력' : '송장 수정'}
      </button>
      <dialog ref={dialog} onClose={() => setOpen(false)} className="m-auto w-[94vw] max-w-lg rounded-2xl p-0 shadow-xl backdrop:bg-black/50"
        style={{ background: 'var(--card)', color: 'var(--foreground)' }} aria-label="송장 수정 및 이력">
        {open && <div className="max-h-[85dvh] overflow-y-auto p-5 space-y-4 text-sm">
          <div className="flex justify-between items-center">
            <strong className="text-lg">송장 수정 및 이력</strong>
            <button type="button" className="border rounded-lg px-3 py-2" onClick={() => dialog.current.close()}>닫기</button>
          </div>
          <p>상품주문번호로 네이버 발주·발송관리에서 검색한 뒤 송장을 수정하세요. 매장 PC가 동기화하면 여기에 반영됩니다.</p>
          {items.map(item => {
            const id = item.provider_product_order_id;
            const number = shipmentNumber(item, order);
            const company = courierName(item.delivery_company_code || item.raw_payload?.delivery?.deliveryCompany) || item.delivery_company_name || order.naver_dispatch_company_name;
            const history = item.raw_payload?.trackingHistory || [];
            return <section key={item.id} className="rounded-xl border p-3 space-y-2 break-words">
              <strong>{item.provider_product_name}</strong>
              <div>상품주문번호 {id}</div>
              {number && <a className="block font-bold underline" style={{ color: 'var(--primary)' }} href={trackingUrl(company, number)} target="_blank" rel="noopener noreferrer">현재 송장 · {company} {number}</a>}
              {history.slice().reverse().map((entry,index) => <div key={index} className="border-t pt-2 text-xs">
                <div>변경 확인 · {fmtDate(entry.observedAt)}</div>
                <div className="font-semibold">{courierName(entry.previousCompany)} {entry.from} → {courierName(entry.company)} {entry.to}</div>
              </div>)}
              {id && <a className="inline-block rounded-lg px-3 py-2 font-bold text-white bg-emerald-700" href="https://sell.smartstore.naver.com/#/naverpay/sale/delivery" target="_blank" rel="noopener noreferrer" onClick={() => copy(id)}>번호 복사 후 네이버 열기 ↗</a>}
            </section>;
          })}
          {!items.length && <p>상품주문 정보를 불러온 뒤 다시 열어 주세요.</p>}
          <div role="status">{message}</div>
        </div>}
      </dialog>
    </div>
  );
}

function ShipmentBadge() {
  return (
    <span className="inline-flex items-center justify-center rounded-full px-2 py-1 text-xs font-bold whitespace-nowrap text-white"
      style={{ background: '#047857' }} title="송장 등록 및 발송 완료">
      ✓ 발송 완료
    </span>
  );
}

export default function SmartStoreOrders({
  products = [],
  customers = [],
  internalOrders = [],
  showToast,
  saveOrder: saveOrderProp,
  setCurrentPage,
  refreshCustomers,
  onPendingCountChange,
  serverConnected = true,
}) {
  // 착불/선불 정규화 (네이버 → ShippingLabel 형식)
  const normalizeDeliveryPayType = (policy) => {
    if (!policy) return '선불';
    if (typeof policy === 'string') {
      const p = policy.toLowerCase();
      if (p.includes('cash') || p.includes('착불')) return '착불';
    }
    return '선불';
  };

  // 택배 송장 생성 — ShippingLabel localStorage에 prefill
  const handleCreateShippingLabel = (order) => {
    const items = itemsByOrder[order.id] || [];
    const productNames = items.map((i) => i.matched_product_name || i.provider_product_name).filter(Boolean).join(', ');
    const totalAmount = items.reduce((s, i) => s + (Number(i.unit_price || 0) * Number(i.quantity || 0)), 0);

    // ⚠️ 택배 송장은 '받는사람(배송지)' 기준이어야 함 — 주문자(입금자)와 다를 수 있음.
    // 배송지(shippingAddress)에서 받는사람 이름·전화·주소를 우선 사용, 없으면 컬럼 폴백.
    const meta = parseNaverMeta(order, items);
    const recvName = meta.receiverName || order.receiver_name || order.buyer_name || '구매자';
    const recvPhone = meta.receiverTel || order.buyer_phone || '';
    const recvAddr = (meta.receiverAddr ? `${meta.receiverZip ? `(${meta.receiverZip}) ` : ''}${meta.receiverAddr}` : '') || order.buyer_address || '';

    const newEntry = {
      id: `naver-${order.provider_order_id}-${Date.now()}`,
      name: recvName,
      phone: recvPhone,
      address: recvAddr,
      product: productNames || '네이버 주문',
      amount: String(totalAmount),
      packaging: '박스1',
      paymentType: normalizeDeliveryPayType(order.delivery_policy_type),
      sender: '엠파츠', // 네이버 스마트스토어 주문은 엠파츠 명의로 발송 (무브모터스 X)
      note: `[네이버 ${order.provider_order_id}]`,
    };
    try {
      const existing = JSON.parse(localStorage.getItem('shippingCustomEntries') || '[]');
      // 중복 방지: 같은 provider_order_id 기존 항목 제거
      const filtered = existing.filter((e) => !e.id?.startsWith(`naver-${order.provider_order_id}`));
      filtered.unshift(newEntry);
      localStorage.setItem('shippingCustomEntries', JSON.stringify(filtered));
      showToast?.('택배 송장에 추가됨 (이동 중...)', 'success');
      if (setCurrentPage) {
        setTimeout(() => setCurrentPage('shipping'), 500);
      }
    } catch (e) {
      showToast?.(`택배 송장 추가 실패: ${e.message}`, 'error');
    }
  };
  const [monitorOrders, setOrders] = useState([]);
  const [monitorItems, setItemsByOrder] = useState({});
  const [productImages, setProductImages] = useState({}); // { productId: 대문 이미지 URL }
  const [imageZoom, setImageZoom] = useState(null); // 상품 이미지 확대 오버레이 URL
  const [monitorLoading, setLoading] = useState(true);
  const [monitorLoadError, setMonitorLoadError] = useState(false);
  const [soundOn, setSoundOn] = useState(isStoreAlertSoundOn());
  const [providerFilter, setProviderFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showCompleted, setShowCompleted] = useState(false); // 처리완료 카드 표시 토글
  // 위젯 클릭 → 위젯과 동일한 카운트 로직으로 필터링 (Codex Major: 카운트↔필터 일관성)
  // 'none' | 'overdue' | 'dueDday' | 'dueD1' | 'autoPending' | 'newAfterConfirm' | 'cancel'
  const [widgetFilter, setWidgetFilter] = useState('none');
  // 날짜 조회 (네이버 관리자 페이지 스타일)
  const [datePreset, setDatePreset] = useState('work');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const activityMode = datePreset === 'work';
  const today = getTodayKST();
  const dateRange = useMemo(() => storeOrderDateRange(activityMode ? 'today' : datePreset, dateFrom, dateTo, today),
    [activityMode, datePreset, dateFrom, dateTo, today]);
  const history = useStoreHistory(monitorOrders, monitorItems, dateRange, !activityMode && widgetFilter === 'none');
  const { orders, itemsByOrder } = history;
  const loading = monitorLoading || history.loading;
  // 주문 검색 (이름/전화/주문번호/상품) + 정렬
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('recent'); // recent | amount | status
  // 네이버 연동 로그 모니터 (발주확인/발송 API 성공·실패 내역)
  const [showLogModal, setShowLogModal] = useState(false);
  // 로그 "확인함" 시각 — 이후 새 실패만 뱃지에 표시 (로그는 주문 필드 파생이라 삭제 대신 확인 처리)
  const [logAckAt, setLogAckAt] = useState(() => Number(localStorage.getItem('pos_store_log_ack_at')) || 0);
  const ackLog = () => { const now = Date.now(); setLogAckAt(now); try { localStorage.setItem('pos_store_log_ack_at', String(now)); } catch { /* noop */ } };
  // 뷰 모드 — localStorage 영구 저장 (주문 많을 때 컴팩트로 한눈에)
  const [viewMode, setViewMode] = useState(() => {
    try { const saved = localStorage.getItem('smartstore_view_mode'); return ['compact', 'grid', 'card'].includes(saved) ? saved : 'card'; } catch { return 'card'; }
  });
  // 컴팩트 모드 row 클릭 펼침
  const [expandedCompactId, setExpandedCompactId] = useState(null);
  const changeViewMode = (next) => {
    setViewMode(next);
    try { localStorage.setItem('smartstore_view_mode', next); } catch {}
  };
  const [summaryPanel, setSummaryPanel] = useState(null);
  const toggleSummaryPanel = panel => setSummaryPanel(current => current === panel ? null : panel);
  // 네이버 상품 카탈로그 수동 동기화 — sync.js가 5분 내 감지해 전 상품·옵션 갱신 (MOVIS 검색용)
  const [catalogSyncing, setCatalogSyncing] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [financeOpen, setFinanceOpen] = useState(false);
  const [salesOpen, setSalesOpen] = useState(false);
  const soldOutMonitor = useStoreSoldOutAlerts(serverConnected);
  const requestCatalogSync = async () => {
    setCatalogSyncing(true);
    try {
      const { error } = await supabaseClient.rpc('request_naver_catalog_sync_now');
      if (error) throw error;
      showToast?.('🛒 네이버 상품 동기화 요청됨 — 매장 PC가 5분 내 전 상품·옵션을 갱신합니다 (MOVIS에서 검색 가능)', 'success');
      return true;
    } catch (e) {
      showToast?.(`상품 동기화 요청 실패: ${e.message || e}`, 'error');
      return false;
    } finally {
      setTimeout(() => setCatalogSyncing(false), 1500);
    }
  };

  // 매칭 직접 수정 (사용자 요청)
  const [editingItemId, setEditingItemId] = useState(null);
  const [matchSearch, setMatchSearch] = useState('');
  const [blacklistTarget, setBlacklistTarget] = useState(null); // 블랙리스트 확인 모달 대상 order
  const [blacklisting, setBlacklisting] = useState(false);

  // 🚫 블랙리스트 — 전화번호 우선 매칭 (동명이인 오차단 방지). buyer_phone 숫자만 비교
  const digitsOnly = (p) => String(p || '').replace(/\D/g, '');
  // 전화 숫자 → 블랙리스트 거래처 인덱스 (재주문 경고용, 재계산 최소화)
  const blacklistPhones = useMemo(() => {
    const s = new Set();
    (customers || []).forEach((c) => {
      if (c?.is_blacklist) { const d = digitsOnly(c.phone); if (d.length >= 8) s.add(d); }
    });
    return s;
  }, [customers]);
  // 이 주문 구매자가 블랙리스트인가 (전화 우선, 없으면 이름 폴백)
  const buyerBlacklisted = (order) => {
    const d = digitsOnly(order?.buyer_phone);
    if (d.length >= 8 && blacklistPhones.has(d)) return true;
    // 전화 없을 때만 이름 폴백 (약한 근거)
    if (!d && order?.buyer_name) {
      return (customers || []).some((c) => c?.is_blacklist && c?.name && c.name === order.buyer_name);
    }
    return false;
  };
  // 블랙리스트 지정/해제 실행 — 전화로 거래처 찾아 토글, 없으면 구매자 정보로 거래처 생성 후 블랙 지정
  const doBlacklist = async (order) => {
    if (!order || blacklisting) return;
    setBlacklisting(true);
    try {
      const phone = order.buyer_phone || '';
      const d = digitsOnly(phone);
      let target = null;
      if (d.length >= 8) target = (customers || []).find((c) => digitsOnly(c.phone) === d);
      if (!target && order.buyer_name) target = (customers || []).find((c) => c.name === order.buyer_name && !c.phone);
      const willBlacklist = !(target && target.is_blacklist);
      if (target) {
        const res = await supabase.updateCustomer(target.id, { is_blacklist: willBlacklist });
        if (!res) throw new Error('update-failed');
      } else {
        const res = await supabase.addCustomer({
          name: order.buyer_name || '구매자',
          phone,
          address: order.buyer_address || '',
          category: '엠파츠',
          is_blacklist: true,
        });
        if (!res) throw new Error('add-failed');
      }
      if (refreshCustomers) await refreshCustomers();
      showToast?.(willBlacklist ? `🚫 ${order.buyer_name || '구매자'} 블랙리스트 지정` : `✅ ${order.buyer_name || '구매자'} 블랙리스트 해제`, willBlacklist ? 'warning' : 'success');
      setBlacklistTarget(null);
    } catch (e) {
      console.error('doBlacklist:', e);
      showToast?.('블랙리스트 처리 실패', 'error');
    } finally {
      setBlacklisting(false);
    }
  };

  const matchSearchResults = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    if (!q || q.length < 1) return [];
    return searchProductChoices(q, products || [], { limit: 8 });
  }, [products, matchSearch]);

  const applyManualMatch = async (item, product) => {
    await supabase.updateExternalOrderItem(item.id, {
      matched_product_id: product.id,
      matched_product_name: product.name,
      match_status: 'matched',
      match_score: 1.0,
    });
    setEditingItemId(null);
    setMatchSearch('');
    showToast?.(`매칭 변경: ${product.name}`, 'success');
    reload();
  };

  const clearMatch = async (item) => {
    await supabase.updateExternalOrderItem(item.id, {
      matched_product_id: null,
      matched_product_name: null,
      match_status: 'pending',
      match_score: null,
    });
    setEditingItemId(null);
    setMatchSearch('');
    showToast?.('매칭 해제됨 — 다시 시도 가능', 'info');
    reload();
  };

  // 발송처리 모달
  const [dispatchModalOrder, setDispatchModalOrder] = useState(null);
  // 방문수령 처리 확인 모달 대상 order
  const [visitReceiptOrder, setVisitReceiptOrder] = useState(null);
  // 일괄 발송 multi-select (Task #109)
  const [selectedOrderIds, setSelectedOrderIds] = useState(() => new Set());
  const [modalFullscreen, setModalFullscreen] = useState(false); // 주문 상세 모달 전체화면 토글
  const [bulkDispatchOpen, setBulkDispatchOpen] = useState(false);
  const [bulkScanPending, setBulkScanPending] = useState(false);
  const [bulkPhotoShortcut, setBulkPhotoShortcut] = useState(false);
  const [bulkDispatching, setBulkDispatching] = useState(false);
  const bulkDispatchLock = useRef(false);
  const [bulkConvertOpen, setBulkConvertOpen] = useState(false); // 일괄 내부주문 전환 모달
  const [bulkDispatchCompany, setBulkDispatchCompany] = useState(DEFAULT_COURIER_CODE); // 기본(전체 적용용) — 로젠택배
  const [bulkTrackingMap, setBulkTrackingMap] = useState({}); // { orderId: 'tracking' }
  const [bulkCompanyMap, setBulkCompanyMap] = useState({}); // { orderId: companyCode } 주문별 개별 택배사 (네이버처럼)
  // 주문 취소 모달 (Task #108 → C1 fix: window.prompt → 모달 UI)
  const [cancelModalOrder, setCancelModalOrder] = useState(null);
  // 내부주문 전환 시 "네이버 발주확인도 보낼까요?" 선택 모달
  const [convertModalOrder, setConvertModalOrder] = useState(null);
  const [convertSubmitting, setConvertSubmitting] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  // 구매자 취소요청 승인(API 큐) — 비가역. 별도 확인 모달
  const [approveCancelOrder, setApproveCancelOrder] = useState(null);
  const [approveCancelSubmitting, setApproveCancelSubmitting] = useState(false);
  const CANCEL_PRESETS = ['상품 품절', '구매자 요청', '배송 지연', '가격 오류', '기타'];
  const [dispatchCompany, setDispatchCompany] = useState(DEFAULT_COURIER_CODE);
  const [dispatchTracking, setDispatchTracking] = useState('');
  const [dispatchScanPending, setDispatchScanPending] = useState(false);

  const reloadVersion = useRef(0);
  const reloadInFlight = useRef(0);
  const liveOrders = useRef(monitorOrders);
  liveOrders.current = monitorOrders;
  const lastFullRead = useRef(0);
  const reload = useCallback(async ({ silent = false, checkOnly = false } = {}) => {
    const version = ++reloadVersion.current;
    reloadInFlight.current++;
    if (!silent) setLoading(true);
    let list, itemsMap;
    try {
      // 정기 확인은 변경 여부부터 읽는다. 상품만 바뀐 경우를 위해 5분마다 원본을 대조한다.
      if (checkOnly && Date.now() - lastFullRead.current < 300000) {
        const summary = await supabase.getStoreMonitorOrders(true);
        if (version !== reloadVersion.current) return;
        if (sameStoreSnapshot(liveOrders.current, summary)) {
          setMonitorLoadError(false);
          setLoading(false);
          return;
        }
      }
      list = await supabase.getStoreMonitorOrders();
      if (version !== reloadVersion.current) return;
      itemsMap = await supabase.getExternalOrderItemsByOrders(list.map(o => o.id), { strict: true });
      if (version !== reloadVersion.current) return;
      lastFullRead.current = Date.now();
      setMonitorLoadError(false);
    } catch (error) {
      if (version !== reloadVersion.current) return;
      console.error('스토어 모니터링 조회 실패:', error);
      setMonitorLoadError(true);
      setLoading(false);
      return;
    } finally {
      reloadInFlight.current--;
    }
    setOrders(list || []);
    // 주문은 있는데 items 없는 경우도 빈 배열로 채워 일관성 유지
    for (const o of (list || [])) { if (!itemsMap[o.id]) itemsMap[o.id] = []; }
    setItemsByOrder(itemsMap);
    setLoading(false);

    // 상품 대문 이미지 — 주문의 네이버 productId를 모아 카탈로그 캐시에서 한 번에 조회.
    // 화면 렌더를 막지 않으려 items 세팅 뒤 별도로 채운다(도착하면 썸네일이 나타남).
    const pids = [];
    for (const o of (list || [])) {
      const pid = o?.raw_payload?.productOrder?.productId;
      if (pid) pids.push(pid);
    }
    for (const arr of Object.values(itemsMap)) for (const it of arr) { const pid = itemProductId(it); if (pid) pids.push(pid); }
    if (pids.length) supabase.getProductImages(pids).then((m) => setProductImages((prev) => ({ ...prev, ...m })));
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const saveQueue = async (id, patch) => {
    const saved = await saveStoreQueue((key, data) => supabase.updateExternalOrder(key, data), id, patch);
    window.dispatchEvent(new CustomEvent('external-orders-changed', { detail: { eventType: 'UPDATE', new: saved } }));
    return saved;
  };

  // 메뉴 배지 즉시 반영 — 메뉴의 기존 내부처리 대기 정책은 유지한다. 출고 모니터링은 별도 기준이며
  // 추가 요청 없이 이 목록으로 카운트를 넘긴다. 전환/발송 직후 배지가 60초 묵는 걸 막는다.
  useEffect(() => {
    if (!monitorLoading && onPendingCountChange) onPendingCountChange(monitorOrders.filter(isOrderPending).length);
  }, [monitorOrders, monitorLoading, onPendingCountChange]);

  // 실시간 구독은 전역 StoreOrderAlerts가 전담 → 변경 이벤트 받으면 목록만 갱신
  useEffect(() => {
    let timer;
    const onChange = (event) => {
      if (event.detail?.new?.id) setOrders(previous => mergePosChange(previous, event.detail));
      ++reloadVersion.current;
      clearTimeout(timer);
      timer = setTimeout(() => reload({ silent: true }), 300);
    };
    window.addEventListener('external-orders-changed', onChange);
    return () => { clearTimeout(timer); window.removeEventListener('external-orders-changed', onChange); };
  }, [reload]);

  // 실시간 누락 안전망: 발송/확인 큐 처리 중 5초, 평소 45초. 숨은 탭은 중지.
  //   external_orders가 realtime publication에 없어 StoreOrderAlerts 구독이 죽어있어도(새 주문 미반영)
  //   이 폴링이 안전망. silent=로딩 스피너 없이 조용히 갱신(스크롤·모달 방해 없음). 숨은 탭은 폴링 스킵.
  const refreshInterval = storeRefreshInterval(monitorOrders, monitorItems);
  useEffect(() => {
    const onWake = () => { if (!document.hidden && !reloadInFlight.current) reload({ silent: true, checkOnly: true }); };
    const iv = setInterval(onWake, 45000);
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => { clearInterval(iv); window.removeEventListener('focus', onWake); document.removeEventListener('visibilitychange', onWake); };
  }, [reload]);

  useEffect(() => {
    if (refreshInterval !== 5000) return;
    let alive = true, busy = false;
    const timer = setInterval(async () => {
      if (document.hidden || busy || reloadInFlight.current) return;
      busy = true;
      const version = reloadVersion.current;
      try {
        const ids = liveOrders.current.filter(order => !order.naver_dispatch_succeeded_at && (order.needs_naver_dispatch || order.needs_naver_confirm)).map(order => order.id);
        const rows = await supabase.getStoreDispatchStates(ids);
        if (alive && version === reloadVersion.current) setOrders(previous => previous.map(order => {
          const patch = rows.find(row => row.id === order.id);
          return patch ? { ...order, ...patch } : order;
        }));
      } catch (error) { console.warn('발송 상태 갱신 지연:', error); }
      finally { busy = false; }
    }, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [refreshInterval]);

  // 📦 포장 상태 — 스토어 카드 배지용. 포장은 내부주문(order_packing.order_id=ORD-…) 기준이라
  //   외부주문의 internal_order_id 로 매핑한다. { [internalOrderId]: {checkedCount, itemCount, done} }
  const [packingMap, setPackingMap] = useState({});
  const internalOrdersById = useMemo(() => new Map(internalOrders.map(order => [String(order.id || order.orderNumber || ''), order])), [internalOrders]);
  const packingIdsKey = JSON.stringify([...new Set(orders.map(order => order.internal_order_id).filter(Boolean).map(String))].sort());
  useEffect(() => {
    let alive = true;
    const ids = JSON.parse(packingIdsKey);
    if (ids.length === 0) { setPackingMap({}); return; }
    (async () => {
      const m = await supabase.getOrderPackingBulk(ids);
      if (!alive) return;
      const norm = {};
      for (const [id, v] of Object.entries(m || {})) norm[id] = { checkedCount: (v.checked || []).length, itemCount: v.itemCount || 0, done: !!v.done };
      setPackingMap(norm);
    })();
    return () => { alive = false; };
  }, [packingIdsKey]);
  // 같은 탭에서 포장 체크 시 즉시 반영
  useEffect(() => {
    const onChange = (e) => {
      const d = e.detail || {};
      if (!d.orderId) return;
      setPackingMap((prev) => ({ ...prev, [String(d.orderId)]: { checkedCount: d.checkedCount || 0, itemCount: d.itemCount || 0, done: !!d.done } }));
    };
    window.addEventListener('order-packing-changed', onChange);
    return () => window.removeEventListener('order-packing-changed', onChange);
  }, []);
  // 🔴 실시간 — 다른 기기/작업자가 포장 체크하면 스토어 카드 배지도 즉시 갱신
  useEffect(() => {
    const ch = supabaseClient
      .channel('order_packing_store_cards')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_packing' }, (p) => {
        const row = p.new || p.old || {};
        const id = String(row.order_id || '');
        if (!id) return;
        if (p.eventType === 'DELETE') { setPackingMap((prev) => { const n = { ...prev }; delete n[id]; return n; }); return; }
        setPackingMap((prev) => ({ ...prev, [id]: { checkedCount: (row.checked || []).length, itemCount: row.item_count || 0, done: !!row.done } }));
      })
      .subscribe();
    return () => { try { supabaseClient.removeChannel(ch); } catch {} };
  }, []);

  const orderView = useMemo(() => getStoreOrderView(orders, {
    itemsByOrder, providerFilter, searchQuery, dateRange, statusFilter, widgetFilter, showCompleted, activityMode,
  }), [orders, itemsByOrder, providerFilter, searchQuery, dateRange, statusFilter, widgetFilter, showCompleted, activityMode]);

  const filtered = useMemo(() => {
    if (history.loading || history.error) return [];
    const matched = orderView.filtered;
    // 정렬 — 최신순(기본) / 금액순(높은순) / 상태순(진행단계). 동순위는 최신순.
    const stageRank = (o) => { const { stage, canceled } = orderStage(o, itemsByOrder[o.id] || []); return canceled ? 99 : stage; };
    // 손상된 received_at(Invalid Date)도 NaN 없이 0으로 안전 처리 → 정렬 안정성 보장
    const ts = (o) => { const t = new Date(o.received_at || 0).getTime(); return Number.isFinite(t) ? t : 0; };
    const recentDesc = (a, b) => ts(b) - ts(a);
    const sorted = [...matched].sort((a, b) => {
      if (sortBy === 'amount') return (orderPaymentTotal(b, itemsByOrder[b.id] || []) ?? -1) - (orderPaymentTotal(a, itemsByOrder[a.id] || []) ?? -1) || recentDesc(a, b);
      if (sortBy === 'status') return stageRank(a) - stageRank(b) || recentDesc(a, b);
      return recentDesc(a, b);
    });
    return sorted;
  }, [orderView, sortBy, itemsByOrder, history.loading, history.error]);

  // 네이버 연동 로그 — orders(전 컬럼 로드됨)에서 발주확인/발송 API 결과를 이벤트로 추출.
  // 매장 PC sync.js가 external_orders에 기록한 succeeded_at/error/needs_* 필드 기반 (추가 쿼리 없음).
  const integrationLog = useMemo(() => {
    const ev = [];
    for (const o of orders) {
      const base = { id: o.id, name: o.buyer_name || '구매자', poid: o.provider_order_id };
      // 발주확인
      if (o.naver_confirm_succeeded_at) ev.push({ ...base, t: o.naver_confirm_succeeded_at, kind: '발주확인', result: 'success' });
      else if (o.needs_naver_confirm) ev.push({ ...base, t: o.naver_confirm_next_retry_at || o.received_at, kind: '발주확인', result: 'pending' });
      // 발송
      if (o.naver_dispatch_succeeded_at) ev.push({ ...base, t: o.naver_dispatch_succeeded_at, kind: '발송', result: 'success', tracking: o.naver_dispatch_tracking, company: o.naver_dispatch_company_name });
      else if (o.naver_dispatch_error) ev.push({ ...base, t: o.naver_dispatch_attempted_at || o.received_at, kind: '발송', result: 'fail', tracking: o.naver_dispatch_tracking, error: o.naver_dispatch_error });
      else if (o.needs_naver_dispatch) ev.push({ ...base, t: o.naver_dispatch_next_retry_at || o.received_at, kind: '발송', result: 'pending', tracking: o.naver_dispatch_tracking });
    }
    ev.sort((a, b) => new Date(b.t || 0) - new Date(a.t || 0));
    return ev.slice(0, 120);
  }, [orders]);
  const logCounts = useMemo(() => ({
    success: integrationLog.filter((e) => e.result === 'success').length,
    fail: integrationLog.filter((e) => e.result === 'fail').length,
    pending: integrationLog.filter((e) => e.result === 'pending').length,
  }), [integrationLog]);
  // 뱃지엔 "확인함" 이후 발생한 실패·대기만 — 확인하면 뱃지 사라짐
  const newAlertCount = useMemo(() => integrationLog.filter((e) => (e.result === 'fail' || e.result === 'pending') && new Date(e.t || 0).getTime() > logAckAt).length, [integrationLog, logAckAt]);

  // 조회 결과 요약 (현재 필터 적용 기준)
  const filteredSummary = useMemo(() => ({
    count: filtered.length,
    sum: sumPayments(filtered, itemsByOrder),
    pending: filtered.filter((o) => isStoreAwaitingDispatch(o, itemsByOrder[o.id] || [])).length,
    // 입금대기는 출고 모니터링에서 빠지므로(고객 미결제) 따로 세어 요약에 노출 — "2건인데 왜 1건?" 혼선 방지
    unpaid: filtered.filter((o) => PAYMENT_PENDING_STATUSES.has(o.order_status)).length,
  }), [filtered, itemsByOrder]);

  // CSV 내보내기 — 현재 필터에 표시된 주문만 포함하며 정산 확정 자료는 아니다.
  const exportCsv = () => {
    if (!filtered.length) { showToast?.('내보낼 주문이 없어요', 'error'); return; }
    const headers = ['주문일', '구매자', '전화', '주소', '주문번호', '상품', '금액', '상태', '배송', '송장'];
    // CSV 수식 인젝션 방지: 선두가 = + - @ TAB CR 이면 작은따옴표 prepend (Excel이 수식으로 실행하는 것 차단)
    const esc = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const rows = filtered.map((o) => {
      const its = itemsByOrder[o.id] || [];
      const prod = its.map((i) => i.provider_product_name).filter(Boolean).join(' / ');
      const track = its.map((i) => shipmentNumber(i, o)).filter(Boolean).join(' / ');
      const statusLabel = STATUS_LABEL[storeOrderStatus(o, its)]?.label || o.order_status || '';
      return [fmtDate(o.received_at), o.buyer_name, o.buyer_phone, o.buyer_address, o.provider_order_id,
        prod, orderPaymentTotal(o, its) ?? '금액 확인 필요', statusLabel, o.delivery_policy_type || '', track].map(esc).join(',');
    });
    const csv = '﻿' + [headers.map(esc).join(','), ...rows].join('\r\n'); // BOM = Excel 한글 깨짐 방지
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const a = document.createElement('a');
    a.href = url; a.download = `스마트스토어주문_${stamp}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast?.(`${filtered.length}건 CSV 내보내기 완료`, 'success');
  };

  // 숨겨진 종결 주문 개수 (토글 OFF 시 가려지는 것과 정확히 일치)
  const completedCount = useMemo(() => orderView.scoped.filter((o) =>
    isStoreOrderTerminal(o, itemsByOrder[o.id] || [])
  ).length, [orderView.scoped, itemsByOrder]);

  // 날짜 필터 밖이지만 미처리라 끌어올려 표시 중인 주문 수 (놓침 방지 안내용)
  const pendingOutOfRangeCount = useMemo(
    () => filtered.filter((o) => isPendingOutOfRange(o, itemsByOrder[o.id] || [], dateRange)).length,
    [filtered, itemsByOrder, dateRange]
  );

  // 업무 화면은 오늘 작업과 미처리를 포함하고 직접 선택한 기간은 접수일로만 집계한다.
  const stats = useMemo(() => {
    const todayRange = storeOrderDateRange('today');
    const todayOrders = orderView.matching.filter(o => o.received_at && new Date(o.received_at) >= todayRange.from && new Date(o.received_at) < todayRange.to);
    return {
      total: orderView.scoped.length,
      todayCount: todayOrders.length,
      todayRevenue: sumPayments(todayOrders, itemsByOrder),
      overdue: orderView.widgets.overdue,
      autoConfirmPending: orderView.widgets.autoPending,
      dispatchDueDday: orderView.widgets.dueDday,
      dispatchDueD1: orderView.widgets.dueD1,
      cancelRequest: orderView.widgets.cancel,
    };
  }, [orderView, itemsByOrder]);
  const stageCounts = orderView.stages;

  // 🚚 발송 대기 — 아직 발송 못한 미처리 주문 전부(결제완료·발주확인 단계). 재고 없어 발주확인만 해둔 것 포함.
  //   ⚠️ 검색·마켓 범위의 전체 기간 기준 — 네이버에서 직접 발주확인해 우리 시스템엔 '결제완료'로 남은 옛 주문도
  //      절대 놓치지 않도록. 내부 주문 등록 여부와 무관하게 실제 발송 상태로 판정.
  //   기한 초과(dispatch_due_date 지남)·가장 오래된 건을 함께 집계 — "발송해야 할 것" 리마인더.
  const shipWatch = useMemo(() => {
    const now = Date.now();
    let count = 0, overdue = 0, oldest = null;
    for (const o of orderView.matching) {
      if (!matchesStoreWidget(o, itemsByOrder[o.id] || [], 'needShip', now)) continue;
      count++;
      const dispatchDue = o.dispatch_due_date || o.raw_payload?.productOrder?.dispatchDueDate || o.raw_payload?.dispatchDueDate;
      if (dispatchDue && new Date(dispatchDue).getTime() < now) overdue++;
      const t = new Date(o.naver_confirm_succeeded_at || o.received_at || 0).getTime();
      if (t && (!oldest || t < oldest)) oldest = t;
    }
    return { count, overdue, oldestDays: oldest ? Math.floor((now - oldest) / 86400000) : 0 };
  }, [orderView.matching, itemsByOrder]);

  // 🚨 취소·반품·교환 요청 감시 — 구매자가 취소/반품/교환을 요청한 건(놓치면 큰일).
  //   order_status가 취소류이거나, PAYED여도 claimStatus 클레임이 걸린 건(getClaimInfo) 모두 포함.
  //   ⚠️ 검색·마켓 범위의 전체 기간 기준 — 어제 들어온 취소요청도 처리 전엔 계속 보이게.
  const claimWatch = useMemo(() => {
    const rows = [];
    for (const o of orderView.matching) {
      if (!matchesStoreWidget(o, itemsByOrder[o.id] || [], 'cancel')) continue;
      rows.push({ id: o.id, name: o.buyer_name || '구매자', at: o.received_at });
    }
    return { count: rows.length, names: rows.slice(0, 3).map((r) => r.name) };
  }, [orderView.matching, itemsByOrder]);

  // Mock 데이터 주입 (Phase 1 테스트용)
  const injectMockOrder = async () => {
    const productSamples = products.slice(0, 5);
    if (productSamples.length === 0) {
      showToast?.('제품이 없어서 mock 주문 생성 불가', 'error');
      return;
    }
    const pick = productSamples[Math.floor(Math.random() * productSamples.length)];
    const buyerNames = ['김민수', '이지영', '박철호', '최서연', '정태원', '홍길동'];
    const buyer = buyerNames[Math.floor(Math.random() * buyerNames.length)];
    const orderId = `MOCK-${Date.now()}`;
    const qty = Math.floor(Math.random() * 3) + 1;
    const price = Number(pick.retail || pick.wholesale || 10000);
    const payload = {
      provider: 'mock',
      orderId,
      buyer: { name: buyer, phone: `010-${String(Math.floor(Math.random() * 9000) + 1000)}-${String(Math.floor(Math.random() * 9000) + 1000)}`, address: '서울시 어딘가' },
      orderDate: new Date().toISOString(),
      totalAmount: price * qty,
      items: [{
        productOrderId: `${orderId}-1`,
        productName: pick.name,
        option: '기본',
        quantity: qty,
        unitPrice: price,
      }],
    };
    try {
      const r = await fetch(`https://jubzppndcclhnvgbvrxr.supabase.co/functions/v1/naver-webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-token': 'mock-secret-change-me',
        },
        body: JSON.stringify(payload),
      });
      const data = await r.json();
      if (r.ok) {
        showToast?.(`✓ Mock 주문 ${orderId} 전송 — Realtime 알림 대기`, 'success');
      } else {
        showToast?.(`Mock 전송 실패: ${data.error || r.status}`, 'error');
      }
    } catch (e) {
      showToast?.(`Mock 호출 오류: ${e.message}`, 'error');
    }
  };

  // 개별 item 매칭 (자동 + 수동)
  const autoMatchItem = async (item) => {
    const candidates = findProductCandidates(item.provider_product_name, products, 5);
    if (candidates.length === 0) {
      await supabase.updateExternalOrderItem(item.id, { match_status: 'no-candidate' });
      showToast?.(`매칭 후보 없음: ${item.provider_product_name}`, 'error');
      reload();
      return;
    }
    // top1 제안 (사용자 수동 확정 필요 - Codex 위험 분석 반영)
    const topName = candidates[0];
    const product = products.find((p) => p.name === topName);
    if (!product) return;
    await supabase.updateExternalOrderItem(item.id, {
      matched_product_id: product.id,
      matched_product_name: product.name,
      match_status: 'manual', // 자동 매칭됐지만 사용자 확인 필요
      match_score: 0.8,
    });
    showToast?.(`매칭 후보: ${product.name}`, 'success');
    reload();
  };

  const confirmMatch = async (item) => {
    await supabase.updateExternalOrderItem(item.id, { match_status: 'matched' });
    reload();
  };

  // === 발주확인 / 발송처리 (Codex 협업 설계) ===
  const callOrderAction = async (action, itemIds, extra = {}) => {
    try {
      const r = await fetch('https://jubzppndcclhnvgbvrxr.supabase.co/functions/v1/naver-order-action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-token': 'mock-secret-change-me',
        },
        body: JSON.stringify({ action, itemIds, ...extra }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      return data;
    } catch (e) {
      showToast?.(`API 호출 실패: ${e.message}`, 'error');
      return null;
    }
  };

  const confirmOrder = async (order) => {
    try {
    // 큐 방식 전환 — Edge Function (IP 차단 위험) 제거, sync.js 매장 PC bridge 가 처리
    if (order.naver_confirm_succeeded_at) {
      showToast?.('이미 발주확인 완료된 주문입니다', 'info');
      return;
    }
    await saveQueue(order.id, {
      needs_naver_confirm: true,
      naver_confirm_retry_count: 0,
      naver_confirm_next_retry_at: null,
    });
    showToast?.('발주확인 대기열 등록 — 매장 PC에서 자동 처리 · 완료 시 상태 갱신', 'success');
    reload();
    } catch (e) { showToast?.(e.message || '처리 요청 저장 실패', 'error'); }
  };

  const openDispatch = (order) => {
    setDispatchModalOrder(order);
    // 기본 택배사는 단일 소스(로젠)를 따른다 — 여기만 CJGLS로 박혀 있어서
    // 발송할 때마다 드롭다운을 매번 바꿔야 했다 (2026-07-22)
    setDispatchCompany(DEFAULT_COURIER_CODE);
    setDispatchTracking('');
    setDispatchScanPending(false);
  };

  // 🏬 방문수령 처리 — 송장번호 없이 네이버에 deliveryMethod=VISIT_RECEIPT 로 발송처리.
  // 큐/실패 안전망은 택배 발송과 동일 재사용. sync.js가 company_code==='VISIT_RECEIPT' 를 방문수령으로 인식.
  const submitVisitReceipt = async () => {
    try {
    if (!visitReceiptOrder) return;
    const order = visitReceiptOrder;
    const needsConfirm = !order.naver_confirm_succeeded_at;
    const patch = {
      needs_naver_dispatch: true,
      naver_dispatch_company_code: 'VISIT_RECEIPT', // 센티널 — sync.js가 방문수령 페이로드로 전송
      naver_dispatch_company_name: '방문수령',
      naver_dispatch_tracking: null,
      naver_dispatch_error: null,
      naver_dispatch_retry_count: 0,
      naver_dispatch_next_retry_at: null,
    };
    if (needsConfirm) {
      patch.needs_naver_confirm = true;
      patch.naver_confirm_retry_count = 0;
      patch.naver_confirm_next_retry_at = null;
    }
    await saveQueue(order.id, patch);
    showToast?.(
      needsConfirm
        ? '발주확인 + 방문수령 처리 대기열 등록 — 자동 처리 후 상태 갱신'
        : '방문수령 처리 대기열 등록 — 자동 처리 후 상태 갱신',
      'success'
    );
    setVisitReceiptOrder(null);
    reload();
    } catch (e) { showToast?.(e.message || '처리 요청 저장 실패', 'error'); }
  };

  const submitDispatch = async () => {
    try {
    // 큐 방식 전환 — 매장 PC sync.js 가 네이버 dispatch API 호출 (IP 화이트리스트 우회)
    if (!dispatchModalOrder || dispatchScanPending || !dispatchTracking.trim()) return;
    const company = DELIVERY_COMPANIES.find((c) => c.code === dispatchCompany);
    const order = dispatchModalOrder;
    // Codex Major E fix: 발주확인 안 되어 있으면 confirm 큐도 같이 등록
    // sync.js 가 confirm → dispatch 순서로 처리 (네이버는 발주확인 안 된 주문 dispatch 거부)
    const needsConfirm = !order.naver_confirm_succeeded_at;
    const patch = {
      needs_naver_dispatch: true,
      naver_dispatch_company_code: dispatchCompany,
      naver_dispatch_company_name: company?.name || dispatchCompany,
      naver_dispatch_tracking: dispatchTracking.trim(),
      naver_dispatch_error: null,
      naver_dispatch_retry_count: 0,
      naver_dispatch_next_retry_at: null,
    };
    if (needsConfirm) {
      patch.needs_naver_confirm = true;
      patch.naver_confirm_retry_count = 0;
      patch.naver_confirm_next_retry_at = null;
    }
    await saveQueue(order.id, patch);
    showToast?.(
      needsConfirm
        ? `발주확인 + 발송처리 대기열 등록 (${company?.name} · ${dispatchTracking.trim()}) — 자동 처리 후 상태 갱신`
        : `발송처리 대기열 등록 (${company?.name} · ${dispatchTracking.trim()}) — 자동 처리 후 상태 갱신`,
      'success'
    );
    setDispatchModalOrder(null);
    reload();
    } catch (e) { showToast?.(e.message || '처리 요청 저장 실패', 'error'); }
  };

  // 주문 취소 — needs_naver_cancel 큐 등록 + 로컬 상태 cancelled (Task #108)
  // C1 fix: window.prompt/confirm → 모달 UI (iOS Safari 안정성, CLAUDE.md 모달 정책 일관성)
  const cancelOrder = (order) => {
    setCancelReason('상품 품절');
    setCancelModalOrder(order);
  };
  const submitCancelOrder = async () => {
    if (!cancelModalOrder) return;
    const trimmed = (cancelReason || '').trim();
    if (!trimmed) { showToast?.('취소 사유는 필수예요', 'error'); return; }
    if (trimmed.length > 200) { showToast?.('취소 사유는 200자 이하로 작성해주세요', 'error'); return; }
    setCancelSubmitting(true);
    try {
      // ⚠️ 로컬 표시 전용 — sync.js에 네이버 취소 핸들러가 없어 실제 취소는 안 됨.
      // needs_naver_cancel 플래그는 처리되지 않아(미구현) 세우지 않음(오해/오작동 방지).
      const patch = {
        order_status: 'cancelled',
        naver_cancel_reason: trimmed,
      };
      const ok = await supabase.updateExternalOrder(cancelModalOrder.id, patch);
      if (ok) {
        showToast?.(`화면에서 '취소됨'으로 표시 — 네이버 실제 취소는 판매자센터에서 하세요`, 'success');
        setCancelModalOrder(null);
        setCancelReason('');
        reload();
      } else {
        showToast?.('취소 처리 실패 — 다시 시도해주세요', 'error');
      }
    } finally {
      setCancelSubmitting(false);
    }
  };

  // 구매자 취소요청 "승인" — needs_naver_cancel 큐 등록 → 매장PC sync.js가 네이버 취소승인 API 호출 (비가역)
  const doApproveCancel = async () => {
    window.open('https://sell.smartstore.naver.com/', '_blank', 'noopener,noreferrer');
    showToast?.('판매자센터에서 해당 주문의 취소요청을 확인하고 승인해주세요. 이 화면에서는 환불을 실행하지 않습니다.', 'info');
    setApproveCancelOrder(null);
  };

  // 일괄 발송 — 다수 주문 선택 후 한 번에 등록 (Task #109)
  const toggleOrderSelect = (id) => {
    setSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const clearSelection = () => { setSelectedOrderIds(new Set()); setBulkTrackingMap({}); setBulkCompanyMap({}); };
  const selectPeriod = (preset, from = '', to = '') => {
    setDatePreset(preset);
    setDateFrom(from);
    setDateTo(to);
    setStatusFilter('all');
    setWidgetFilter('none');
    setShowCompleted(preset !== 'work');
    clearSelection();
    history.retry();
  };
  // 일괄 내부주문 전환 — 대상: 선택 + 네이버 + 미전환 + 미종결
  const bulkConvertTargets = () => filtered.filter((o) => selectedOrderIds.has(o.id) && o.provider === 'naver' && !o.internal_order_id && !isOrderDone(o) && !exchangeProgress(o, itemsByOrder[o.id] || []));
  const openBulkConvert = () => {
    if (selectedOrderIds.size === 0) { showToast?.('선택된 주문이 없어요', 'error'); return; }
    if (bulkConvertTargets().length === 0) { showToast?.('전환할 주문이 없어요 (이미 전환됨/종결/비네이버)', 'error'); return; }
    setBulkConvertOpen(true);
  };
  const doBulkConvert = async (sendConfirm) => {
    const targets = bulkConvertTargets();
    setBulkConvertOpen(false);
    if (targets.length === 0) return;
    let ok = 0, fail = 0;
    for (const o of targets) {
      const r = await convertToInternalOrder(o, { sendConfirm, silent: true });
      if (r?.ok) ok++; else fail++;
    }
    clearSelection();
    reload();
    showToast?.(
      `일괄 내부주문 ${ok}건 완료${sendConfirm ? ' + 네이버 발주확인 대기열 등록(완료 시 상태 갱신)' : ''}${fail ? ` / ${fail}건 실패(항목 미준비 등)` : ''}`,
      fail ? 'error' : 'success'
    );
  };
  // 선택한 주문들(고객+주문내역) 한 번에 카톡용으로 복사
  const copySelectedOrders = async () => {
    const targets = filtered.filter((o) => selectedOrderIds.has(o.id));
    if (targets.length === 0) { showToast?.('선택된 주문이 없어요', 'error'); return; }
    const blocks = targets.map((o, i) => {
      const items = itemsByOrder[o.id] || [];
      const isCash = o.delivery_policy_type === '착불' || /cash/i.test(o.delivery_policy_type || '');
      return `[${i + 1}/${targets.length}]\n${buildOrderCopyText(o, items, isCash)}`;
    });
    const text = blocks.join('\n\n━━━━━━━━━━\n\n');
    const ok = await copyToClipboard(text);
    showToast?.(ok ? `📋 ${targets.length}건 전체 복사됨 — 카톡에 붙여넣기!` : '복사 실패', ok ? 'success' : 'error');
  };
  const canScanDispatch = (order) => {
    const items = itemsByOrder[order.id] || [];
    return order.provider === 'naver' && isStoreAwaitingDispatch(order, items)
      && !isVisitReceiptOrder(order, items)
      && (!order.needs_naver_dispatch || !!order.naver_dispatch_error);
  };
  const openBulkDispatch = (photoShortcut = false) => {
    const eligible = photoShortcut
      ? filtered.filter(canScanDispatch)
      : filtered.filter((order) => selectedOrderIds.has(order.id) && isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []));
    if (eligible.length === 0) {
      showToast?.(photoShortcut ? '조회된 주문 중 송장을 등록할 수 있는 택배 주문이 없습니다.' : '발송 가능한 주문이 없어요 (이미 발송완료/취소)', 'error');
      return;
    }
    if (photoShortcut) setSelectedOrderIds(new Set(eligible.map((order) => order.id)));
    setBulkTrackingMap(Object.fromEntries(eligible.filter((order) => bulkTrackingMap[order.id]).map((order) => [order.id, bulkTrackingMap[order.id]])));
    setBulkPhotoShortcut(photoShortcut);
    setBulkScanPending(false);
    setBulkDispatchOpen(true);
  };
  const submitBulkDispatch = async () => {
    if (bulkScanPending || bulkDispatchLock.current) return;
    const eligible = filtered.filter((o) => selectedOrderIds.has(o.id) && isStoreAwaitingDispatch(o, itemsByOrder[o.id] || []));
    const ready = eligible.filter((o) => (bulkTrackingMap[o.id] || '').trim().length > 0);
    if (ready.length === 0) {
      showToast?.('송장번호를 1건 이상 입력해주세요', 'error');
      return;
    }
    bulkDispatchLock.current = true;
    setBulkDispatching(true);
    try {
      // 부분 실패 시 입력을 보존해 재시도할 수 있게 한다.
      let success = 0;
      const failedOrders = [];
      for (const order of ready) {
        const tracking = bulkTrackingMap[order.id].trim();
        // 주문별 개별 택배사 (없으면 전체 기본)
        const code = bulkCompanyMap[order.id] || bulkDispatchCompany;
        const company = DELIVERY_COMPANIES.find((c) => c.code === code);
        const needsConfirm = !order.naver_confirm_succeeded_at;
        const patch = {
          needs_naver_dispatch: true,
          naver_dispatch_company_code: code,
          naver_dispatch_company_name: company?.name || code,
          naver_dispatch_tracking: tracking,
          naver_dispatch_error: null,
        naver_dispatch_retry_count: 0,
          naver_dispatch_next_retry_at: null,
        };
        if (needsConfirm) {
          patch.needs_naver_confirm = true;
          patch.naver_confirm_retry_count = 0;
          patch.naver_confirm_next_retry_at = null;
        }
        try {
          const updated = await supabase.updateExternalOrder(order.id, patch);
          if (!updated) { failedOrders.push(order); continue; }
          success++;
          window.dispatchEvent(new CustomEvent('external-orders-changed', { detail: { eventType: 'UPDATE', new: updated } }));
        } catch {
          failedOrders.push(order);
        }
      }
      if (failedOrders.length > 0) {
        // 실패 주문만 selection 유지 + tracking 보존, 모달은 열어둠 → 사용자가 즉시 재시도 가능
        setSelectedOrderIds(new Set(failedOrders.map((o) => o.id)));
        const failedIds = new Set(failedOrders.map((o) => o.id));
        setBulkTrackingMap((prev) => {
          const next = {};
          for (const o of failedOrders) if (prev[o.id]) next[o.id] = prev[o.id];
          return next;
        });
        // 개별 택배사도 실패분만 보존 (재시도 시 선택 유지)
        setBulkCompanyMap((prev) => {
          const next = {};
          for (const id of failedIds) if (prev[id]) next[id] = prev[id];
          return next;
        });
        const names = failedOrders.slice(0, 3).map((o) => o.buyer_name || `#${o.provider_order_id}`).join(', ');
        const suffix = failedOrders.length > 3 ? ` 외 ${failedOrders.length - 3}건` : '';
        showToast?.(
          `일괄 발송 ${success}건 성공 / ${failedOrders.length}건 실패: ${names}${suffix} — 모달 유지, 재시도 가능`,
          'error'
        );
      } else {
        showToast?.(`일괄 발송 ${success}건 대기열 등록 — 네이버 응답 후 상태 갱신`, 'success');
        setBulkDispatchOpen(false);
        clearSelection();
      }
      reload();
    } finally {
      bulkDispatchLock.current = false;
      setBulkDispatching(false);
    }
  };

  // 내부 주문으로 전환 — 네이버 스토어 주문은 "엠파츠" 거래처로 통합
  // 매칭 안 된 item 도 네이버 제품명·금액 그대로 freeform 으로 포함 (사용자 정책)
  const convertingOrders = useRef(new Set());
  const convertedOrders = useRef(new Set());
  const convertToInternalOrder = async (order, opts = {}) => {
    // sendConfirm: 네이버 발주확인 큐 등록 / silent: 일괄 처리 시 개별 토스트·reload 억제(끝에서 한 번만)
    const { sendConfirm = false, silent = false } = opts;
    if (convertingOrders.current.has(order.id)) return {ok:false};
    if (convertedOrders.current.has(order.id)) { showToast?.('이미 내부 주문이 저장되었습니다. 중복 전환하지 말고 주문 연결 상태를 확인해주세요.', 'error'); return {ok:false}; }
    convertingOrders.current.add(order.id);
    try {
    const {data:latestOrder,error:orderError}=await supabaseClient.from('external_orders').select('*').eq('id',order.id).single();
    if(orderError||!latestOrder) throw new Error('최신 주문을 확인하지 못해 전환을 중단했습니다.');
    if(latestOrder.internal_order_id) throw new Error('이미 내부 주문으로 전환된 주문입니다. 새로고침해주세요.');
    order=latestOrder;
    const {data:items,error:itemsError}=await supabaseClient.from('external_order_items').select('*').eq('external_order_id',order.id);
    if(itemsError||!items) throw new Error('주문 항목을 확인하지 못해 전환을 중단했습니다.');
    validateStoreConversion(order,items);
    if (items.length === 0) {
      if (!silent) showToast?.('주문 항목이 없어요', 'error');
      return { ok: false };
    }
    if (!saveOrderProp) return { ok: false };

    // 거래처 = 실제 구매자 (기존 매장 거래처와 자동 매칭, 재구매 시 합쳐짐)
    // 네이버 주문 식별은 memo prefix "[엠파츠]" + "[네이버 스마트스토어]" 태그로 처리 (DB 구분)
    const isNaverOrder = order.provider === 'naver';
    const buyerName = (order.buyer_name || '').trim();
    // 기존 거래처와 fuzzy 매칭 (전화번호 우선 + 이름)
    const cm = isNaverOrder
      ? matchCustomer(buyerName, customers, { maxCandidates: 1, threshold: 0.8 })
      : matchCustomer(buyerName, customers, { maxCandidates: 1, threshold: 0.7 });
    const customerName = cm?.status === 'exact'
      ? cm.exact.name
      : (buyerName || '온라인 구매자');
    // 배송 정책(착불/선불) 보존 — 내부주문엔 별도 필드가 없으므로 memo에 기록.
    // ShippingLabel이 이 마커를 읽어 발송인=엠파츠 + 착불/선불을 자동 세팅한다.
    const payLabel = normalizeDeliveryPayType(order.delivery_policy_type); // '착불' | '선불'
    // 받는분(수령인)·배송메모 — 발송은 주문자가 아니라 받는사람 기준이어야 함. memo에 마커로 보존해
    // ShippingLabel이 받는사람 이름/배송메모를 쓰도록 한다. (sa.name=수령인, shippingMemo=배송요청)
    // ⚠️ 단건은 order.raw_payload.productOrder, 다건은 productOrder가 items에만 있을 수 있어 둘 다 본다.
    const po = order.raw_payload?.productOrder
      || items.find((it) => it?.raw_payload?.productOrder)?.raw_payload?.productOrder
      || {};
    const sa = po.shippingAddress || {};
    const receiverName = (order.receiver_name || sa.name || '').trim();
    const receiverTel = (sa.tel1 || sa.tel2 || '').trim();
    const shippingMemo = (po.shippingMemo
      || items.find((it) => it?.raw_payload?.productOrder?.shippingMemo)?.raw_payload?.productOrder?.shippingMemo
      || '').trim();
    const memo = isNaverOrder
      ? [
          `[엠파츠] [네이버 스마트스토어] ${order.provider_order_id}`,
          `구매자: ${buyerName || '-'} / ${order.buyer_phone || '-'}`,
          receiverName ? `받는분: ${receiverName}${receiverTel ? ` / ${receiverTel}` : ''}` : null,
          order.buyer_address ? `주소: ${order.buyer_address}` : null,
          shippingMemo ? `배송메모: ${shippingMemo}` : null,
          `배송: ${payLabel}`,
        ].filter(Boolean).join('\n')
      : `[${PROVIDER_LABEL[order.provider]?.label || order.provider}] 주문번호: ${order.provider_order_id}`;

    // placeholder 제외 (detail 미도착 row 는 안전 차단)
    const usableItems = items.filter((it) =>
      it.provider_product_name && !it.provider_product_name.includes('⏳') && it.provider_product_name !== '확인 필요'
    );
    if (usableItems.length !== items.length || usableItems.length === 0) {
      if (!silent) showToast?.('주문 항목이 아직 준비 안 됐어요 — 잠시 후 다시 시도', 'error');
      return { ok: false };
    }
    // 🔗 0원 "필수 선택" 옵션 라인은 같은 상품(productId)의 유상 부모 라인에 흡수한다.
    //    네이버가 옵션을 별도 productOrder(0원)로 쪼개 보내서(예: 인테이크+알루미늄타입 0원)
    //    명세서에 "0원" 별도 줄로 뜨고 0원 경고까지 나던 문제 → 부모(25만원) 한 줄에 옵션만 합치고
    //    0원 줄은 제거한다(총액 불변). 유상 옵션(옵션가>0)은 그대로 별도 줄 유지. productId 없으면 흡수 안 함.
    const pidOf = (it) => it?.raw_payload?.productOrder?.productId || null;
    const pricedParentIdByPid = new Map(); // productId → 유상 부모 external_order_item.id
    for (const it of usableItems) {
      if (Number(it.unit_price) > 0) { const pid = pidOf(it); if (pid && !pricedParentIdByPid.has(pid)) pricedParentIdByPid.set(pid, it.id); }
    }
    const absorbedIds = new Set();
    const extraOptsByParentId = new Map(); // 부모 item.id → [흡수된 옵션 라벨…]
    for (const it of usableItems) {
      if (Number(it.unit_price) > 0) continue; // 유상 옵션/상품은 그대로 유지
      const pid = pidOf(it);
      const parentId = pid ? pricedParentIdByPid.get(pid) : null;
      if (parentId && parentId !== it.id) {
        absorbedIds.add(it.id);
        const lbl = (it.provider_product_option || it.provider_product_name || '').trim();
        if (lbl) { const a = extraOptsByParentId.get(parentId) || []; a.push(lbl); extraOptsByParentId.set(parentId, a); }
      }
    }
    // 매칭된 item 은 product DB 연결, 매칭 안 된 item 은 freeform (네이버 제품명·금액 그대로)
    const itemsForOrder = usableItems.filter((it) => !absorbedIds.has(it.id)).map((it) => {
      const isMatched = !!(it.matched_product_id && (it.match_status === 'matched' || it.match_status === 'manual'));
      const p = isMatched ? products.find((x) => x.id === it.matched_product_id) : null;
      const baseName = it.matched_product_name || it.provider_product_name;
      // 스토어 주문 옵션(예: "사이즈: 63-90")을 내부주문에도 보존 — 상세 모달이 name을 렌더하므로
      // 옵션을 제품명에 함께 붙여 한눈에 보이게 + option 필드도 별도 보존. 흡수된 0원 옵션도 함께 합친다.
      const opts = [];
      const selfOpt = (it.provider_product_option || '').trim();
      if (selfOpt) opts.push(selfOpt);
      const extra = extraOptsByParentId.get(it.id);
      if (extra) opts.push(...extra);
      const opt = opts.join(' / ');
      return {
        // freeform 의 id 는 productOrderId 기반 유니크 마커 (같은 주문 합산 안 되게)
        id: isMatched ? (p?.id || it.matched_product_id) : `naver-${it.provider_product_order_id || it.id}`,
        name: opt ? `${baseName} (${opt})` : baseName,
        option: opt || undefined,
        price: it.unit_price, // 네이버 unitPrice = 소비자가
        wholesale: isMatched ? (Number(p?.wholesale) || it.unit_price) : it.unit_price,
        retail: isMatched ? (Number(p?.retail) || it.unit_price) : it.unit_price,
        quantity: it.quantity,
      };
    });
    const total = itemsForOrder.reduce((s, it) => s + (it.price * it.quantity), 0);

    const result = await saveOrderProp({
      customer_name: customerName,
      customer_phone: order.buyer_phone || '',
      customer_address: order.buyer_address || '',
      // 신규 거래처 등록 시 카테고리 자동 태깅 (사용자 정책)
      customer_category: isNaverOrder ? NAVER_STORE_CUSTOMER_NAME : undefined,
      price_type: 'retail', // 네이버 = 소비자가 정책
      items: itemsForOrder,
      total_amount: total,
      memo,
    });
    if (result) {
      // ⚠️ saveOrderProp(App.saveOrder)는 신규주문 시 Supabase REST 배열을 반환할 수 있음 → result.id=undefined
      // 였던 버그(전환 백링크 미기록 → 중복전환 가능) 수정. merged 경로는 객체 반환이라 그대로 통과. (2026-06-16 bug-hunt)
      const savedOrder = Array.isArray(result) ? result[0] : result;
      const internalOrderId = savedOrder?.id ?? null;
      convertedOrders.current.add(order.id);
      if(!internalOrderId) throw new Error('내부 주문 저장 응답의 ID를 확인하지 못했습니다. 중복 전환하지 말고 주문 내역을 확인해주세요.');
      // 네이버 발주확인 큐 — 사용자가 전환 시 "보내기" 선택한 경우에만 등록 (2026-06-15: 자동→선택)
      // Codex 권장: order_status 로컬값 의존 X → 큐 복구 보장
      const alreadyConfirmed = !!order.naver_confirm_succeeded_at;
      const queueConfirm = sendConfirm && !alreadyConfirmed;
      // ⚠️ order_status 는 건드리지 않는다 — 'converted'로 덮으면 sync.js STATUS_RANK(99)에 막혀
      // 그 뒤 네이버 상태(발송/배송중/배송완료)가 영영 반영 안 됨. 전환 여부는 internal_order_id 로만 표시.
      // (2026-06-02: 메인 상태 칩 = 네이버 실시간 상태 유지가 핵심)
      const linked = await supabase.updateExternalOrder(order.id, {
        internal_order_id: internalOrderId,
        needs_naver_confirm: queueConfirm,
        // retry_count 도 초기화 — 새 시도이므로 backoff 도 처음부터
        naver_confirm_retry_count: queueConfirm ? 0 : undefined,
        naver_confirm_next_retry_at: queueConfirm ? null : undefined,
      });
      if(!linked?.internal_order_id) throw new Error(`내부 주문 ${internalOrderId}은 저장됐지만 스토어 연결에 실패했습니다. 다시 전환하지 말고 해당 주문을 확인해주세요.`);
      if (!silent) {
        showToast?.(
          queueConfirm
            ? '내부 주문 전환 + 네이버 발주확인 대기열 등록 (자동 처리 후 상태 갱신)'
            : (alreadyConfirmed
                ? '내부 주문으로 전환 완료 (네이버는 이미 확인됨)'
                : '내부 주문으로 전환 완료 (네이버 발주확인은 보내지 않음)'),
          'success'
        );
        reload();
      }
      return { ok: true };
    }
    return { ok: false };
    } catch(e) { showToast?.(e.message || '주문 전환 실패', 'error'); return {ok:false}; } finally {convertingOrders.current.delete(order.id);}
  };

  // 전환 버튼 진입점 — 네이버 미확인 주문이면 "발주확인도 보낼까요?" 모달, 그 외엔 바로 전환
  const requestConvert = (order) => {
    if (order?.provider === 'naver' && !order?.naver_confirm_succeeded_at) {
      setConvertModalOrder(order);
      return;
    }
    convertToInternalOrder(order, { sendConfirm: false });
  };

  // 전환 모달의 두 선택지 처리 (전환만 / 전환+발주확인)
  const doConvertChoice = async (sendConfirm) => {
    if (!convertModalOrder || convertSubmitting) return;
    setConvertSubmitting(true);
    try {
      await convertToInternalOrder(convertModalOrder, { sendConfirm });
    } finally {
      setConvertSubmitting(false);
      setConvertModalOrder(null);
    }
  };

  const soldOutNotice = <StoreSoldOutAlerts monitor={soldOutMonitor} onOpenCatalog={() => { setSalesOpen(false); setFinanceOpen(false); setCatalogOpen(true); }} />;
  if (catalogOpen) return <div className="h-full flex flex-col">{soldOutNotice}<div className="flex-1 min-h-0"><StoreCatalog onBack={() => setCatalogOpen(false)} onSync={requestCatalogSync} syncing={catalogSyncing} showToast={showToast} /></div></div>;
  if (salesOpen) return <div className="h-full flex flex-col">{soldOutNotice}<div className="flex-1 min-h-0"><StoreSales onBack={() => setSalesOpen(false)} /></div></div>;
  if (financeOpen) return <div className="h-full flex flex-col">{soldOutNotice}<div className="flex-1 min-h-0"><StoreFinance onBack={() => setFinanceOpen(false)} /></div></div>;
  return (
    <div className="flex flex-col h-full overflow-hidden" style={{ background: 'var(--background)' }}>
      {soldOutNotice}
      {/* 헤더 */}
      <div className="flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
        {/* 모바일 햄버거 메뉴 — 다른 페이지와 동일 패턴 (toggle-sidebar 이벤트) */}
        <button
          onClick={() => window.dispatchEvent(new CustomEvent('toggle-sidebar'))}
          className="md:hidden p-2 -ml-1 rounded-lg transition-colors hover:bg-[var(--accent)]"
          title="메뉴 열기"
        >
          <Menu className="w-5 h-5" style={{ color: 'var(--muted-foreground)' }} />
        </button>
        <ShoppingBag className="w-5 h-5 flex-shrink-0" style={{ color: 'var(--primary)' }} />
        <h1 className="text-base sm:text-xl font-bold flex-1 min-w-0 truncate whitespace-nowrap" style={{ color: 'var(--foreground)' }}>스마트스토어 주문</h1>
        <a
          href="https://sell.smartstore.naver.com/#/home/dashboard"
          target="_blank"
          rel="noopener noreferrer"
          className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5"
          style={{ background: 'rgba(3,199,90,0.15)', color: '#03c75a', border: '1px solid rgba(3,199,90,0.3)' }}
          title="네이버 스마트스토어 관리자 페이지 (새 탭)"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">네이버 관리자</span>
        </a>
        <button
          onClick={requestCatalogSync}
          disabled={catalogSyncing}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
          style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.3)' }}
          title="네이버 스토어 전 상품·옵션을 MOVIS 검색용으로 동기화 (하루 1회 자동 + 수동)"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${catalogSyncing ? 'animate-spin' : ''}`} />
          <span className="hidden sm:inline">상품 동기화</span>
        </button>
        <button
          onClick={() => setSoundOn((v) => { const next = !v; setStoreAlertSound(next); if (next) playAlertSound('order'); return next; })}
          className="p-2 rounded hover:bg-[var(--muted)]"
          title={soundOn ? '알림 사운드 끄기 (신규주문·취소, 전 페이지 공통)' : '알림 사운드 켜기 (신규주문·취소, 전 페이지 공통)'}
        >
          {soundOn ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4 opacity-50" />}
        </button>
        <button
          onClick={() => { history.reset(); reload(); }}
          className="p-2 rounded hover:bg-[var(--muted)]"
          title="새로고침"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          onClick={() => setShowLogModal(true)}
          className="px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 flex-shrink-0"
          style={{ background: 'rgba(0,212,255,0.12)', color: 'var(--primary)', border: '1px solid var(--border)' }}
          title="네이버 연동 로그 — 발주확인/발송 API 성공·실패 내역"
        >
          📋<span className="hidden sm:inline">로그</span>
          {newAlertCount > 0 && (
            <span className="px-1 rounded-full text-[10px] font-bold" style={{ background: '#ff4d6d', color: 'white' }}>{newAlertCount}</span>
          )}
        </button>
        <button
          onClick={injectMockOrder}
          className="px-2 sm:px-3 py-1.5 rounded-lg text-xs font-mono flex items-center gap-1.5 flex-shrink-0"
          style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.3)' }}
          title="테스트용 mock 주문 1건 생성"
        >
          <FlaskConical className="w-3.5 h-3.5" /><span className="hidden sm:inline">Mock 주문 테스트</span>
        </button>
      </div>

      <div className="store-order-nav shrink-0 px-3 sm:px-4 py-1.5 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
        <span className="text-sm font-semibold" style={{ color: 'var(--primary)' }}>주문 관리</span>
        <button onClick={() => setCatalogOpen(true)} className="min-h-11 px-4 rounded-xl border text-sm font-semibold flex items-center gap-2 hover:bg-[var(--accent)] transition-colors" style={{ borderColor: 'var(--border)' }}><Package size={17} />상품·품절 관리<ArrowRight size={16} /></button>
        <button onClick={() => setSalesOpen(true)} className="min-h-11 px-4 rounded-xl border text-sm font-semibold flex items-center gap-2 hover:bg-[var(--accent)] transition-colors" style={{ borderColor: 'var(--border)' }}>기간 매출<ArrowRight size={16} /></button>
        <button onClick={() => setFinanceOpen(true)} className="min-h-11 px-4 rounded-xl border text-sm font-semibold flex items-center gap-2 hover:bg-[var(--accent)] transition-colors" style={{ borderColor: 'var(--border)' }}>정산·부가세<ArrowRight size={16} /></button>
      </div>
      {/* 본문 스크롤 영역 — 헤더 외 모든 컨텐츠를 포함 (모바일 스크롤 보장) */}
      <div className="flex-1 min-h-0 overflow-y-auto pb-20 sm:pb-6" style={{ WebkitOverflowScrolling: 'touch' }}>

      {/* Sync 모니터링 위젯 */}
      <div className="px-3 sm:px-4 pt-2">
        <SyncMonitorWidget compact showToast={showToast} connected={serverConnected} />
      </div>

      <div className="store-summary-scroll" role="region" aria-label="스마트스토어 주문 요약" tabIndex={0}>
        <div className="store-summary-grid">
        <KpiCard label="조회 대상" value={stats.total}
          hint="현재 조회 범위의 모든 상태 보기 (배송완료·취소 포함)"
          onClick={() => { setWidgetFilter('none'); setStatusFilter('all'); setShowCompleted(true); }} />
        <KpiCard label="오늘" value={stats.todayCount} accent="var(--primary)"
          hint="오늘 들어온 주문만 보기"
          onClick={() => { selectPeriod('today'); }} />
        <KpiCard label="대기" value={stageCounts.stages[0]} accent="var(--warning)"
          hint="결제완료(발주확인 대기) 주문 보기"
          onClick={() => { setWidgetFilter('none'); setStatusFilter('s0'); }} />
        <KpiCard label="오늘 접수 금액" value={fmtPayment(stats.todayRevenue)} small
          hint="취소·미결제 포함 주문액 · 기간 매출에서 상품 결제금액 확인"
          onClick={() => { selectPeriod('today'); }} />
        <SummaryPanelButton label="빠른 확인" open={summaryPanel === 'quick'} controls="store-summary-quick" onClick={() => toggleSummaryPanel('quick')} />
        <SummaryPanelButton label="진행 단계" open={summaryPanel === 'stages'} controls="store-summary-stages" onClick={() => toggleSummaryPanel('stages')} />
        </div>
      </div>

      {summaryPanel === 'quick' && (
      <div id="store-summary-quick" className="px-3 sm:px-4 pb-2">
        <div className="rounded-xl border p-2.5" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between mb-2 sm:mb-2.5">
            <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-70">네이버 관리자 — 빠른 확인 · 전체 기간 (클릭=필터, 다시 클릭=해제)</div>
            {widgetFilter !== 'none' && (
              <button onClick={() => setWidgetFilter('none')}
                className="text-[10px] sm:text-xs px-2 py-0.5 rounded-full font-semibold"
                style={{ background: 'rgba(167,139,250,0.18)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}>
                필터 해제 ✕
              </button>
            )}
          </div>
          <div className="store-summary-detail-grid">
            <NaverStatBox icon="⏰" label="발송기한 초과" value={stats.overdue} alert={stats.overdue > 0}
              hint="발송 기한이 지난 미발송 주문"
              active={widgetFilter === 'overdue'}
              onClick={() => { setWidgetFilter((f) => f === 'overdue' ? 'none' : 'overdue'); setStatusFilter('all'); }} />
            <NaverStatBox icon="🤖" label="자동처리 예정" value={stats.autoConfirmPending} accent="#a78bfa"
              hint="자동 발주확인/발송 큐에 대기 중"
              active={widgetFilter === 'autoPending'}
              onClick={() => { setWidgetFilter((f) => f === 'autoPending' ? 'none' : 'autoPending'); setStatusFilter('all'); }} />
            <NaverStatBox icon="🚚" label="발송 대기" value={shipWatch.count} accent="#ffaa00" alert={shipWatch.overdue > 0}
              hint={`아직 발송 안 한 주문 전부 (결제완료·발주확인, 재고 대기 포함)${shipWatch.overdue > 0 ? ` · 기한 초과 ${shipWatch.overdue}건` : ''}`}
              active={widgetFilter === 'needShip'}
              onClick={() => { setStatusFilter('all'); setWidgetFilter((f) => f === 'needShip' ? 'none' : 'needShip'); }} />
            <NaverStatBox icon="🚨" label="취소·반품·교환 요청" value={stats.cancelRequest} alert={stats.cancelRequest > 0}
              hint="구매자가 취소·반품·교환을 요청한 주문 — 클릭하면 전체 기간에서 모아보기 (claimStatus 포함)"
              active={widgetFilter === 'cancel'}
              onClick={() => { setWidgetFilter((f) => f === 'cancel' ? 'none' : 'cancel'); setStatusFilter('all'); }} />
            <NaverStatBox icon="📅" label="발송마감 D-1" value={stats.dispatchDueD1} accent="#ffaa00" alert={stats.dispatchDueD1 > 0}
              hint="내일까지 발송해야 하는 주문"
              active={widgetFilter === 'dueD1'}
              onClick={() => { setWidgetFilter((f) => f === 'dueD1' ? 'none' : 'dueD1'); setStatusFilter('all'); }} />
            <NaverStatBox icon="🔥" label="발송마감 D-day" value={stats.dispatchDueDday} alert={stats.dispatchDueDday > 0} accent="#ff4d6d"
              hint="오늘이 발송 마감! 우선 처리 필요"
              active={widgetFilter === 'dueDday'}
              onClick={() => { setWidgetFilter((f) => f === 'dueDday' ? 'none' : 'dueDday'); setStatusFilter('all'); }} />
          </div>
        </div>
      </div>
      )}
      {summaryPanel === 'stages' && (
      <div id="store-summary-stages" className="px-3 sm:px-4 pb-2">
        <StageMonitorBar
          activityMode={activityMode}
          counts={stageCounts.stages}
          canceled={stageCounts.canceled}
          unpaid={stageCounts.unpaid}
          statusFilter={statusFilter}
          onSelect={(key) => { setWidgetFilter('none'); setStatusFilter(key || 'all'); }}
          onSelectCancel={() => { setWidgetFilter('none'); setStatusFilter(f => f === 'cancel' ? 'all' : 'cancel'); }}
        />
      </div>
      )}

      <div className="store-summary-alerts">
      {/* 🚨 취소·반품·교환 요청 — 위젯 접어도 항상 보이는 빨간 경고. 놓치면 안 되는 건이라 최상단. */}
      {claimWatch.count > 0 && (
        <div>
          <button
            onClick={() => { setWidgetFilter('cancel'); setStatusFilter('all'); }}
            className="store-summary-alert"
            style={{ background: 'rgba(255,77,109,0.14)', borderColor: '#ff4d6d', color: '#ff4d6d', boxShadow: '0 0 0 3px rgba(255,77,109,0.12)' }}>
            <span className="text-xl">🚨</span>
            <span className="text-base shrink-0">취소·반품·교환 요청 {claimWatch.count}건</span>
            <span className="store-summary-alert-description min-w-0 font-semibold opacity-90">— 구매자 요청 대기 중{claimWatch.names.length ? ` (${claimWatch.names.join(', ')}${claimWatch.count > claimWatch.names.length ? ' 외' : ''})` : ''}</span>
          </button>
        </div>
      )}

      {/* 🚚 발송 대기 리마인더 — 위젯 접어도 항상 보임. 발주확인만 하고 미발송(재고 대기 등) 기억용. */}
      {shipWatch.count > 0 && (
        <div>
          <button
            onClick={() => { setStatusFilter('all'); setWidgetFilter('needShip'); }}
            className="store-summary-alert"
            style={shipWatch.overdue > 0
              ? { background: 'rgba(255,77,109,0.10)', borderColor: '#ff4d6d', color: '#ff4d6d' }
              : { background: 'rgba(255,170,0,0.10)', borderColor: '#e6961b', color: '#e6961b' }}>
            <span className="text-base">🚚</span>
            <span className="shrink-0">발송 대기 {shipWatch.count}건</span>
            <span className="store-summary-alert-description min-w-0 font-normal opacity-80">— 날짜와 무관하게 미발송 주문 표시 (내부 등록 포함)</span>
            {shipWatch.overdue > 0 && <span className="px-1.5 py-0.5 rounded-full text-[11px] font-black" style={{ background: '#ff4d6d', color: '#fff' }}>🔥 기한 초과 {shipWatch.overdue}건</span>}
            {shipWatch.oldestDays > 0 && <span className="shrink-0 text-[11px] font-semibold opacity-80">가장 오래된 {shipWatch.oldestDays}일째</span>}
          </button>
        </div>
      )}

      </div>

      {/* 날짜 조회 (네이버 관리자 페이지 스타일) */}
      <div className="store-order-toolbar flex flex-wrap items-center gap-2 px-3 sm:px-4 pb-2" role="group" aria-label="조회기간">
        <span className="text-sm opacity-70 font-mono uppercase">조회기간</span>
        <div className="flex flex-wrap rounded-lg border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
          {[
            { v: 'work', label: '업무 현황' },
            { v: 'today', label: '오늘' },
            { v: 'yesterday', label: '어제' },
            { v: '1w', label: '1주일' },
            { v: '1m', label: '1개월' },
            { v: '3m', label: '3개월' },
            { v: 'all', label: '전체' },
          ].map((p) => (
            <button key={p.v} type="button" aria-pressed={widgetFilter === 'none' && datePreset === p.v}
              onClick={() => selectPeriod(p.v)}
              className="whitespace-nowrap text-sm px-2.5 sm:px-4 py-1.5 transition-colors"
              style={{
                background: widgetFilter === 'none' && datePreset === p.v ? 'var(--primary)' : 'var(--card)',
                color: widgetFilter === 'none' && datePreset === p.v ? 'white' : 'var(--foreground)',
                fontWeight: widgetFilter === 'none' && datePreset === p.v ? 700 : 400,
              }}>
              {p.label}
            </button>
          ))}
        </div>
        <input type="date" aria-label="조회 시작일" value={dateFrom}
          onChange={(e) => selectPeriod(e.target.value || dateTo ? 'custom' : 'work', e.target.value, dateTo)}
          className="text-sm px-2.5 py-1.5 rounded border"
          style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }} />
        <span className="text-sm opacity-50">~</span>
        <input type="date" aria-label="조회 종료일" value={dateTo}
          onChange={(e) => selectPeriod(e.target.value || dateFrom ? 'custom' : 'work', dateFrom, e.target.value)}
          className="text-sm px-2.5 py-1.5 rounded border"
          style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }} />
        {widgetFilter !== 'none' ? (
          <button type="button" className="text-sm font-semibold text-[var(--primary)]" onClick={() => setWidgetFilter('none')}>전체 기간 빠른 확인 · 해제 ×</button>
        ) : dateRange && (
          <span className="text-xs opacity-60 font-mono ml-auto">
            {activityMode ? '오늘 접수·작업 + 미처리' : `${fmtDate(dateRange.from)} ~ ${fmtDate(new Date(dateRange.to.getTime() - 1))}`}
            {!loading && !history.error && ` · ${filtered.length}건`}
          </span>
        )}
      </div>

      {/* 기간 밖 미처리 끌어올림 안내 — 어제·그제 주문도 발주확인/발송 전이면 항상 표시됨을 명시 */}
      {pendingOutOfRangeCount > 0 && (
        <div className="mx-3 sm:mx-4 mb-2 px-3 py-2 rounded-lg text-xs flex items-center gap-2"
          style={{ background: 'rgba(255,193,7,0.12)', border: '1px solid rgba(255,193,7,0.4)', color: 'var(--foreground)' }}>
          <span>⏳</span>
          <span><b>미발송 {pendingOutOfRangeCount}건</b>은 조회기간 밖이어도 계속 표시합니다. 발주확인·내부 주문 등록 후에도 발송 전까지 남습니다.</span>
        </div>
      )}

      {/* 주문 검색 — 구매자·전화·주문번호·상품명 즉시 검색 */}
      <div className="px-3 sm:px-4 pb-2">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 opacity-50 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="구매자 · 전화 · 주문번호 · 상품 검색"
            className="w-full text-sm pl-9 pr-9 py-2 rounded-lg border"
            style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
          />
          {searchQuery && (
            <button onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-[var(--accent)]"
              title="검색어 지우기">
              <X className="w-4 h-4 opacity-60" />
            </button>
          )}
        </div>
      </div>

      {/* 필터 */}
      <div className="store-order-toolbar flex flex-wrap gap-2 px-3 sm:px-4 pb-2" role="group" aria-label="주문 필터 및 보기 방식">
        <select value={providerFilter} onChange={(e) => { setWidgetFilter('none'); setProviderFilter(e.target.value); }}
          className="text-sm px-2.5 py-1.5 rounded border" style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}>
          <option value="all">전체 마켓</option>
          <option value="naver">네이버</option>
          <option value="mock">🧪 Mock</option>
        </select>
        <select value={statusFilter} onChange={(e) => { setWidgetFilter('none'); setStatusFilter(e.target.value); }}
          className="text-sm px-2.5 py-1.5 rounded border" style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}>
          <option value="all">전체 상태</option>
          <option value="s0">① 결제완료</option>
          <option value="s1">② 발주확인</option>
          <option value="s2">③ 발송</option>
          <option value="s3">④ 배송중</option>
          <option value="s4">⑤ 배송완료</option>
          <option value="unpaid">입금대기</option>
          <option value="cancel">취소·반품·교환 요청</option>
          <option value="exchange">교환 내역</option>
        </select>
        {/* 정렬 */}
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}
          className="text-sm px-2.5 py-1.5 rounded border" style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
          title="정렬 기준">
          <option value="recent">↕ 최신순</option>
          <option value="amount">💰 금액순</option>
          <option value="status">📊 상태순</option>
        </select>
        <div className="shipping-view-switch ml-auto" role="group" aria-label="스토어 주문 보기 방식">
          <button type="button" aria-pressed={viewMode === 'compact'} onClick={() => changeViewMode('compact')}><List aria-hidden="true" /> 목록형</button>
          <button type="button" aria-pressed={viewMode === 'grid'} onClick={() => changeViewMode('grid')}><LayoutGrid aria-hidden="true" /> 카드형</button>
          <button type="button" aria-pressed={viewMode === 'card'} onClick={() => changeViewMode('card')}><PanelsTopLeft aria-hidden="true" /> 상세형</button>
        </div>
        {/* 처리완료 카드 표시 토글 */}
        <label className="text-sm flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded border"
          style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
          <input type="checkbox" checked={showCompleted} onChange={(e) => setShowCompleted(e.target.checked)} className="accent-current w-4 h-4" />
          배송완료·취소 표시
          {completedCount > 0 && <span className="opacity-60">({completedCount})</span>}
        </label>
      </div>

      {/* 조회 결과 요약 바 — 현재 필터 기준 건수·합계·대기 한눈에 + CSV 내보내기 */}
      {history.error && (
        <div role="alert" className="mx-4 mb-2 rounded-xl border p-3 text-sm text-[var(--destructive)]">
          선택한 기간의 주문을 모두 불러오지 못했습니다.
          <button type="button" className="ml-3 min-h-11 font-semibold underline" onClick={history.retry}>다시 조회</button>
        </div>
      )}
      {monitorLoadError && (
        <div role="alert" className="mx-4 my-3 rounded-xl border px-4 py-3 text-sm" style={{ borderColor: 'var(--warning)', background: 'var(--muted)' }}>
          미발송 주문을 최신화하지 못했습니다. 기존 목록은 유지됩니다.
          <button className="ml-3 min-h-11 font-semibold underline" onClick={() => reload()}>다시 조회</button>
        </div>
      )}
      {!loading && filtered.length > 0 && (
        <div className="store-order-toolbar mx-3 sm:mx-4 mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1 rounded-lg text-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
          <span>조회 <b>{filteredSummary.count}</b>건</span>
          <span>합계 <b style={{ color: 'var(--primary)' }}>{fmtPayment(filteredSummary.sum)}</b></span>
          {filteredSummary.pending > 0 && (
            <span style={{ color: '#ffb020' }}>처리대기 <b>{filteredSummary.pending}</b>건</span>
          )}
          {filteredSummary.unpaid > 0 && (
            <span style={{ color: '#b45309' }}>입금대기 <b>{filteredSummary.unpaid}</b>건</span>
          )}
          {filtered.some(canScanDispatch) && (
            <button type="button" onClick={() => openBulkDispatch(true)}
              className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 text-xs font-bold text-[var(--primary)] hover:bg-[var(--accent)]">
              <Camera size={15} aria-hidden="true" /> 로젠 송장 일괄 인식
            </button>
          )}
          <button onClick={exportCsv}
            className="px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 hover:bg-[var(--accent)]"
            style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
            title="조회된 주문 CSV 내보내기">
            <span>📤</span> CSV
          </button>
        </div>
      )}

      {/* 주문 카드 목록 — 항상 풀 디스플레이, 모바일 우선 디자인 */}
      <div className="px-3 sm:px-4">
        {loading && <div className="text-center py-12 text-sm opacity-60">불러오는 중...</div>}
        {!loading && !monitorLoadError && !history.error && filtered.length === 0 && (
          <div className="text-center py-16 opacity-60">
            <ShoppingBag className="w-12 h-12 mx-auto mb-3 opacity-40" />
            {orders.length > 0 ? (
              <>
                <div className="text-sm">조건에 맞는 주문이 없어요</div>
                <div className="text-xs mt-1">검색어·필터·조회기간을 바꿔보세요</div>
                {(searchQuery || statusFilter !== 'all' || providerFilter !== 'all') && (
                  <button
                    onClick={() => { setSearchQuery(''); setStatusFilter('all'); setProviderFilter('all'); setWidgetFilter('none'); }}
                    className="mt-3 px-3 py-1.5 rounded-lg text-xs font-bold"
                    style={{ background: 'var(--primary)', color: 'white' }}>
                    필터 초기화
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="text-sm">아직 받은 주문이 없어요</div>
                <div className="text-xs mt-1">우측 상단 [Mock 주문 테스트]로 흐름 검증 가능</div>
              </>
            )}
          </div>
        )}
        {(viewMode === 'compact' || viewMode === 'grid') && (
          <div className={viewMode === 'grid' ? 'store-compact-grid' : 'rounded-xl border overflow-hidden'} style={viewMode === 'grid' ? undefined : { background: 'var(--card)', borderColor: 'var(--border)' }}>
            {/* 일괄 선택 액션 바 (선택된 게 있을 때만) */}
            {selectedOrderIds.size > 0 && (
              <div className="store-grid-bulk-actions flex items-center gap-2 px-3 py-2 border-b" style={{ background: 'rgba(0,212,255,0.10)', borderColor: 'var(--border)' }}>
                <span className="text-sm font-bold" style={{ color: '#4dffff' }}>{selectedOrderIds.size}건 선택</span>
                <button onClick={copySelectedOrders}
                  className="ml-auto px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1"
                  style={{ background: 'rgba(167,139,250,0.18)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.4)' }}
                  title="선택한 주문 전체를 고객정보+주문내역 카톡용으로 복사">
                  <Copy className="w-3.5 h-3.5" />전체 복사
                </button>
                <button onClick={openBulkConvert}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1"
                  style={{ background: 'var(--primary)', color: 'white' }}
                  title="선택한 네이버 주문을 한 번에 내부주문으로 전환 (+ 발주확인 선택)">
                  <ArrowRight className="w-3.5 h-3.5" />일괄 내부주문
                </button>
                <button onClick={() => openBulkDispatch()}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1"
                  style={{ background: '#00ff88', color: '#001a1a' }}>
                  <Truck className="w-3.5 h-3.5" />일괄 발송처리
                </button>
                <button onClick={clearSelection}
                  className="px-2 py-1.5 rounded-lg text-xs"
                  style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>해제</button>
              </div>
            )}
            {/* 컴팩트 헤더 (데스크탑만) — 체크박스 컬럼 추가. 헤더 정렬을 각 셀과 일치시킴 */}
            <div className="store-compact-header hidden lg:grid grid-cols-[34px_minmax(0,2.2fr)_88px_minmax(0,0.85fr)_minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.75fr)] gap-3 px-3 py-2.5 text-xs font-bold opacity-70 border-b uppercase tracking-wide items-center"
              style={{ borderColor: 'var(--border)' }}>
              <span className="text-center">
                <input type="checkbox" className="w-4 h-4"
                  checked={filtered.length > 0 && filtered.every((o) => selectedOrderIds.has(o.id))}
                  onChange={(e) => {
                    if (e.target.checked) setSelectedOrderIds(new Set(filtered.map((o) => o.id)));
                    else clearSelection();
                  }}
                  title="전체 선택/해제" />
              </span>
              <span>주문자 · 상품</span>
              <span className="text-center">배송</span>
              <span className="text-center">상태</span>
              <span className="text-right">금액</span>
              <span className="text-center">주문일</span>
              <span className="text-left">액션</span>
            </div>
            {filtered.map((order) => {
              const itemsForOrder = itemsByOrder[order.id] || [];
              const productSummary = itemsForOrder.length === 0 ? '-'
                : itemsForOrder.length === 1 ? itemsForOrder[0].provider_product_name
                : `${itemsForOrder[0].provider_product_name} 외 ${itemsForOrder.length - 1}건`;
              const statusMeta = STATUS_LABEL[storeOrderStatus(order, itemsForOrder)] || { label: order.order_status || '-', color: '#7e9cb8', bg: 'rgba(126,156,184,0.15)' };
              const isCash = order.delivery_policy_type === '착불' || /cash/i.test(order.delivery_policy_type || '');
              const dm = getDeliveryMethod(order, itemsForOrder);
              const recvName = getReceiverName(order, itemsForOrder);
              const diffRecv = recvName && recvName !== (order.buyer_name || '');
              const isExpanded = expandedCompactId === order.id;
              const meta = isExpanded ? parseNaverMeta(order, itemsForOrder) : null;
              // 클레임(취소/반품/교환 요청) 행은 좌측 색 액센트 + 배경 틴트로 차별화
              const rowExchange = exchangeProgress(order, itemsForOrder);
              const rowClaim = getClaimInfo(order, itemsForOrder);
              const rowClaimColor = rowClaim ? (CLAIM_COLORS[rowClaim.type] || '#ff4d6d') : null;
              const rowVisit = isVisitReceiptOrder(order, itemsForOrder);
              const shipmentDone = !rowVisit && !rowClaim && hasConfirmedShipment(order, itemsForOrder);
              const rowAccent = rowClaimColor || (rowVisit ? '#7656bc' : shipmentDone ? '#059669' : null);
              return (
                <div key={order.id} className="border-b" data-visit-receipt={rowVisit} data-claim={!!rowClaim} style={{ borderColor: 'var(--border)', borderLeft: rowAccent ? `4px solid ${rowAccent}` : undefined, background: rowAccent ? `color-mix(in srgb, ${rowAccent} ${rowClaimColor ? 10 : 12}%, var(--card))` : undefined }}>
                <div
                  className="order-row-premium flex flex-wrap items-center gap-x-2 gap-y-2 lg:grid lg:grid-cols-[34px_minmax(0,2.2fr)_88px_minmax(0,0.85fr)_minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.75fr)] lg:gap-3 px-3 py-3 text-sm lg:items-center hover:bg-[var(--accent)]/30 cursor-pointer"
                  onClick={(e) => {
                    if (e.target.closest('button[title]')) return;
                    if (e.target.closest('input[type="checkbox"]')) return;
                    setExpandedCompactId(order.id); // 큰 상세 모달 열기
                  }}
                >
                  <span className="text-center flex-shrink-0" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" className="w-4 h-4"
                      checked={selectedOrderIds.has(order.id)}
                      onChange={() => toggleOrderSelect(order.id)}
                      title="선택" />
                  </span>
                  <div className="min-w-[88px] flex-1 lg:min-w-0 lg:flex-none">
                    <div className="font-bold text-[15px] flex items-center gap-1.5 flex-wrap">
                      {order.provider === 'naver' && <span className="text-[11px] px-1 rounded" style={{ background: 'rgba(3,199,90,0.15)', color: '#03c75a' }}>N</span>}
                      <span className="truncate" title="구매자(입금자)">{order.buyer_name || '구매자'}</span>
                      {isVisitReceiptOrder(order, itemsForOrder) && <VisitReceiptBadge />}
                      {recvName && (
                        <span className="text-[12px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap inline-flex items-center gap-0.5"
                          style={{ background: diffRecv ? 'rgba(245,158,11,0.18)' : 'rgba(59,130,246,0.14)', color: diffRecv ? '#e69500' : '#3b82f6' }}
                          title={diffRecv ? '받는사람(주문자와 다름)' : '받는사람'}>
                          🎁 {recvName}
                        </span>
                      )}
                      {/* 📦 포장 상태 — 전환된 내부주문의 포장체크를 internal_order_id로 매핑해 표시 */}
                      {(() => {
                        const internalOrder = order.internal_order_id ? internalOrdersById.get(String(order.internal_order_id)) : null;
                        const pk = internalOrder ? validPackingBadge(packingMap[String(order.internal_order_id)], internalOrder.items) : null;
                        if (!pk || pk.itemCount === 0 || pk.checkedCount === 0) return null;
                        return pk.done ? (
                          <span className="text-[11px] font-black px-1.5 py-0.5 rounded-full whitespace-nowrap" style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', color: '#fff' }} title="포장 완료 — 제품 다 챙김">📦✅ 포장완료</span>
                        ) : (
                          <span className="text-[11px] font-black px-1.5 py-0.5 rounded-full whitespace-nowrap" style={{ background: 'color-mix(in srgb,#f97316 16%,transparent)', color: '#ea580c', border: '1px solid color-mix(in srgb,#f97316 40%,transparent)' }} title="포장 진행 중">📦 포장중 {pk.checkedCount}/{pk.itemCount}</span>
                        );
                      })()}
                      <span className="text-[11px] opacity-40" title="클릭하면 상세 보기">🔍</span>
                    </div>
                    <div className="text-xs opacity-70 truncate mt-0.5">{productSummary}</div>
                  </div>
                  {/* 배송 (수단 배지 + 착불/선불) — 별도 칸, 줄바꿈 제거 */}
                  <div className="flex flex-col items-center gap-1 flex-shrink-0">
                    {dm && (
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold whitespace-nowrap"
                        style={{ background: dm.bg, color: dm.color }} title={`배송수단: ${dm.label}`}>
                        {dm.icon} {dm.label}
                      </span>
                    )}
                    {order.delivery_policy_type && !isVisitReceiptOrder(order, itemsForOrder) ? (
                      <span className="px-2.5 py-1 rounded-md text-[13px] font-bold whitespace-nowrap"
                        style={{ background: isCash ? 'rgba(255,170,0,0.15)' : 'rgba(3,199,90,0.12)', color: isCash ? '#e69500' : '#03c75a' }}>
                        {isCash ? '🚚 착불' : '💰 선불'}
                      </span>
                    ) : (!dm && <span className="text-sm opacity-30">-</span>)}
                  </div>
                  {/* 상태 */}
                  <div className="flex flex-col items-center gap-1 flex-shrink-0">
                    <span className="px-2.5 py-1 rounded-md text-[13px] font-bold whitespace-nowrap text-center"
                      style={{ background: statusMeta.bg, color: statusMeta.color }}>
                      {statusMeta.label}
                    </span>
                    {rowExchange?.partial && <span className="text-xs font-bold" style={{color:STATUS_LABEL[rowExchange.status].color}}>{rowExchange.label}</span>}
                    {(() => {
                      const claim = getClaimInfo(order, itemsForOrder);
                      return claim ? (
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-extrabold whitespace-nowrap text-center animate-pulse"
                          style={{ background: 'rgba(255,77,109,0.2)', color: '#ff4d6d', border: '1px solid rgba(255,77,109,0.5)' }}
                          title={`구매자 ${claim.label} — 판매자센터에서 처리`}>🚨 {claim.label}</span>
                      ) : null;
                    })()}
                    {shipmentDone ? (
                      <ShipmentBadge />
                    ) : order.naver_confirm_succeeded_at && orderStage(order, itemsForOrder).stage < 2 ? (
                      <span className="text-[11px] font-bold text-center" style={{ color: '#a78bfa' }} title="네이버 발주확인">✓ 발주확인</span>
                    ) : null}
                    {isStoreAwaitingDispatch(order, itemsForOrder) && (order.needs_naver_dispatch || order.naver_dispatch_error) && (
                      <span className="text-[11px] font-semibold text-center" style={{ color: order.naver_dispatch_error ? 'var(--destructive)' : 'var(--primary)' }}
                        title={order.naver_dispatch_error ? dispatchErrorHint(order.naver_dispatch_error) : '매장 PC의 네이버 발송 성공 응답을 기다리고 있습니다'}>
                        {order.naver_dispatch_error ? '발송 확인 필요' : '발송 처리 중'}
                      </span>
                    )}
                  </div>
                  {/* 금액 + 네이버 수수료 (착불 표기는 배송 칸으로 이동) */}
                  <div className="text-right whitespace-nowrap flex-shrink-0">
                    <div className="font-bold text-base" style={{ color: 'var(--primary)' }}>{fmtPayment(orderPaymentTotal(order, itemsForOrder))}</div>
                    {(() => {
                      const fees = computeNaverFees(itemsForOrder);
                      if (!fees.hasData || fees.totalFee === 0) return null;
                      return <div className="text-[11px] font-semibold mt-0.5" style={{ color: '#e69500' }} title="네이버 수수료(결제+연동 등)">수수료 -{fmtNum(fees.totalFee)}원</div>;
                    })()}
                  </div>
                  {/* 주문일 (결제일=received_at) */}
                  <div className="text-base font-medium opacity-80 whitespace-nowrap text-center flex-shrink-0">{fmtDate(order.received_at)}</div>
                  {/* 액션 — 아이콘 배지. 모바일은 전체폭 한 줄, 데스크탑은 좌측 정렬(행마다 첫 버튼 세로 일치). 내부주문을 맨 앞에 배치 */}
                  <div className="flex gap-1.5 flex-wrap items-center basis-full w-full justify-start lg:basis-auto lg:w-auto lg:justify-start pt-1.5 lg:pt-0 border-t border-[var(--border)]/40 lg:border-0">
                    {!order.internal_order_id && !isOrderDone(order) && !rowExchange && (
                      <ActionBtn onClick={() => requestConvert(order)} icon={ArrowRight} label="내부주문" variant="primary" title="내부주문 전환" />
                    )}
                    {PENDING_CONFIRM_STATUSES.has(order.order_status) && !order.naver_confirm_succeeded_at && (
                      <ActionBtn onClick={() => confirmOrder(order)} icon={ClipboardCheck} label="발주확인" variant="purple" title="네이버 발주확인" />
                    )}
                    {/* 방문수령 주문이어도 발송 버튼을 같이 둔다 — 손님이 "그냥 택배로 보내달라"고 바꾸는
                        경우가 실제로 있는데, 예전엔 버튼이 스왑돼 송장 입력 자체가 불가능했다 (2026-07-22) */}
                    {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && isVisitReceiptOrder(order, itemsForOrder) && (
                      <ActionBtn onClick={() => setVisitReceiptOrder(order)} icon={Store} label="방문수령" variant="amber" title="방문수령 발송처리 (송장 불필요)" />
                    )}
                    {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && (
                      <ActionBtn onClick={() => openDispatch(order)} icon={Truck} label="발송" variant="green"
                        title={isVisitReceiptOrder(order, itemsForOrder) ? '택배로 발송처리 (송장번호 입력)' : '발송처리'} />
                    )}
                    {shipmentDone && <TrackingEditor order={order} items={itemsForOrder} />}
                    <ActionBtn onClick={() => handleCreateShippingLabel(order)} icon={Printer} label="송장" variant="blue" title="택배 송장" />
                    {!isOrderDone(order) && !rowExchange && (
                      <ActionBtn onClick={() => cancelOrder(order)} icon={Ban} label="취소" variant="red" title="주문 취소(로컬 표시)" />
                    )}
                    {/* 구매자 취소요청 승인 — 네이버 API 호출(환불 확정). CANCEL 클레임 있을 때만 */}
                    {(() => {
                      const claim = getClaimInfo(order, itemsForOrder);
                      if (claim?.type !== 'CANCEL') return null;
                      if (order.naver_cancel_succeeded_at) return <span className="text-[11px] font-bold px-2 py-1 rounded" style={{ color: '#22c55e', background: 'rgba(34,197,94,0.12)' }}>✓ 취소승인됨</span>;
                      if (order.needs_naver_cancel) return <span className="text-[11px] font-bold px-2 py-1 rounded animate-pulse" style={{ color: '#fb923c', background: 'rgba(251,146,60,0.12)' }}>취소승인 요청 기록 · 판매자센터 확인</span>;
                      return <ActionBtn onClick={() => setApproveCancelOrder(order)} icon={ClipboardCheck} label="취소 승인" variant="red" title="구매자 취소요청을 네이버에 승인 — 환불 확정(비가역)" />;
                    })()}
                  </div>
                </div>
                {/* 상세 모달 — 컴팩트 행 클릭 시 크게 표시 (폰트↑, 깔끔) */}
                {isExpanded && (
                  <MotionBackdrop className={`motion-modal-backdrop fixed inset-0 z-50 flex justify-center animate-modal-backdrop modal-backdrop-fs-transition ${modalFullscreen ? 'items-stretch p-0' : 'items-stretch sm:items-center p-0 sm:p-4'}`}
                    style={{ background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)' }}
                    onClick={() => setExpandedCompactId(null)}>
                    <div role="dialog" aria-modal="true" aria-label="주문 상세" className={`motion-modal-panel w-full flex flex-col border shadow-2xl animate-modal-up modal-fs-transition text-base sm:text-[17px] overflow-hidden ${modalFullscreen
                        ? 'max-w-none h-full max-h-none rounded-none'
                        : 'max-w-3xl h-full sm:h-auto max-h-[100dvh] sm:max-h-[94dvh] rounded-none sm:rounded-2xl'}`}
                      style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
                      onClick={(e) => e.stopPropagation()}>
                      {/* 모달 헤더 — 상태 + 전체화면 + 닫기 (이름은 아래 고객정보 카드로 통합) */}
                      <div className="flex items-center gap-2 px-4 sm:px-5 py-3 sm:py-3.5 border-b flex-shrink-0" style={{ borderColor: 'var(--border)' }}>
                        {order.provider === 'naver' && <span className="text-sm px-2 py-0.5 rounded font-bold" style={{ background: 'rgba(3,199,90,0.15)', color: '#03c75a' }}>N</span>}
                        <span className="font-bold text-base sm:text-lg flex-1">주문 상세</span>
                        <span className="px-2.5 sm:px-3 py-1 rounded-md text-sm sm:text-base font-bold whitespace-nowrap" style={{ background: statusMeta.bg, color: statusMeta.color }}>{statusMeta.label}</span>
                        <button onClick={(event) => animateModalFullscreen(event, () => setModalFullscreen((v) => !v))} className="hidden sm:flex p-2 rounded-lg hover:bg-[var(--accent)]" title={modalFullscreen ? '창 모드' : '전체화면'}>
                          {modalFullscreen ? <Minimize2 className="w-5 h-5 opacity-60" /> : <Maximize2 className="w-5 h-5 opacity-60" />}
                        </button>
                        <button onClick={() => setExpandedCompactId(null)}
                          className="flex items-center justify-center w-9 h-9 rounded-lg transition-colors hover:brightness-95"
                          style={{ background: 'rgba(255,77,109,0.12)', color: '#ea3a56', border: '1px solid rgba(255,77,109,0.35)' }}
                          title="닫기"><X className="w-6 h-6" /></button>
                      </div>
                      {/* 본문 스크롤 */}
                      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
                    {/* 👤 고객정보 카드 — 이름·전화·주소·주문번호 한 곳에 모음 + 복사 */}
                    <div className="rounded-xl border p-4 space-y-2.5" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                      <div className="flex items-start gap-2 flex-wrap">
                        <div className="flex-1 min-w-0">
                          <span className="text-[11px] font-bold px-1.5 py-0.5 rounded inline-block mb-1" style={{ background: 'rgba(167,139,250,0.18)', color: '#a78bfa' }}>💳 입금자</span>
                          <div className="text-2xl font-bold leading-tight flex items-center gap-2 flex-wrap">
                            {order.buyer_name || '구매자'}
                            {buyerBlacklisted(order) && (
                              <span className="px-2 py-0.5 rounded-full text-xs font-extrabold flex items-center gap-1"
                                style={{ background: 'color-mix(in srgb, var(--destructive) 18%, transparent)', color: 'var(--destructive)', border: '1px solid color-mix(in srgb, var(--destructive) 45%, transparent)' }}
                                title="블랙리스트 구매자">
                                <Ban className="w-3.5 h-3.5" /> 블랙리스트
                              </span>
                            )}
                          </div>
                        </div>
                        {dm && (
                          <span className="px-2.5 py-1 rounded-lg text-sm font-bold flex-shrink-0"
                            style={{ background: dm.bg, color: dm.color }} title={`배송수단: ${dm.label}`}>
                            {dm.icon} {dm.label}
                          </span>
                        )}
                        <button
                          onClick={async (e) => { e.stopPropagation(); const ok = await copyToClipboard(buildCustomerCopyText(order)); showToast?.(ok ? '👤 고객정보 복사됨' : '복사 실패', ok ? 'success' : 'error'); }}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold flex-shrink-0"
                          style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}
                          title="이름·전화·주소만 복사">
                          <Copy className="w-3.5 h-3.5" /> 고객
                        </button>
                        <button
                          onClick={(e) => { e.stopPropagation(); if (buyerBlacklisted(order)) { doBlacklist(order); } else { setBlacklistTarget(order); } }}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold flex-shrink-0"
                          style={buyerBlacklisted(order)
                            ? { background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 35%, transparent)' }
                            : { background: 'transparent', color: 'var(--muted-foreground)', border: '1px dashed var(--border)' }}
                          title={buyerBlacklisted(order) ? '블랙리스트 해제' : '이 구매자를 블랙리스트로 지정'}>
                          <Ban className="w-3.5 h-3.5" /> {buyerBlacklisted(order) ? '블랙 해제' : '블랙 지정'}
                        </button>
                      </div>
                      <div className="flex items-center gap-2.5 text-lg">
                        <span className="opacity-60 flex-shrink-0">📞</span>
                        <a href={`tel:${(order.buyer_phone || '').replace(/[^0-9+]/g, '')}`} className="font-mono font-bold tracking-wide hover:underline" onClick={(e) => e.stopPropagation()}>{order.buyer_phone || '-'}</a>
                      </div>
                      <div className="flex items-start gap-2.5 text-base leading-relaxed">
                        <span className="opacity-60 flex-shrink-0 mt-0.5">📍</span>
                        <span className="break-keep font-medium flex-1">{order.buyer_address || '주소 없음'}</span>
                      </div>
                      {/* 🎁 받는 사람 — 눈에 띄게 강조 (주문자와 다르면 경고색) */}
                      {meta?.receiverName && (
                        <div className="rounded-lg px-3 py-2.5 space-y-1"
                          style={{ background: meta.diffReceiver ? 'rgba(245,158,11,0.14)' : 'rgba(3,199,90,0.10)', border: `1px solid ${meta.diffReceiver ? 'rgba(245,158,11,0.4)' : 'rgba(3,199,90,0.3)'}` }}>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded" style={{ background: meta.diffReceiver ? 'rgba(245,158,11,0.25)' : 'rgba(3,199,90,0.2)', color: meta.diffReceiver ? '#e69500' : '#03c75a' }}>🎁 받는분</span>
                            <span className="text-lg font-bold">{meta.receiverName}</span>
                            {meta.receiverTel && (
                              <a href={`tel:${meta.receiverTel.replace(/[^0-9+]/g, '')}`} onClick={(e) => e.stopPropagation()} className="font-mono font-semibold text-base hover:underline ml-auto">{meta.receiverTel}</a>
                            )}
                          </div>
                          {meta.diffReceiver && (
                            <div className="text-[11px] font-semibold" style={{ color: '#e69500' }}>⚠️ 주문자({order.buyer_name})와 받는분이 다릅니다</div>
                          )}
                          {meta.receiverAddr && (
                            <div className="text-sm break-keep flex items-start gap-1.5"><span className="opacity-60">📍</span><span>{meta.receiverZip ? `(${meta.receiverZip}) ` : ''}{meta.receiverAddr}</span></div>
                          )}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
                        <span className="text-xs opacity-50 font-mono">주문번호 {order.provider_order_id}</span>
                        <button
                          onClick={async (e) => { e.stopPropagation(); const ok = await copyToClipboard(buildOrderCopyText(order, itemsForOrder, isCash)); showToast?.(ok ? '📋 주문내역 전체 복사됨 — 카톡에 붙여넣기!' : '복사 실패', ok ? 'success' : 'error'); }}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-bold flex-shrink-0"
                          style={{ background: 'var(--primary)', color: 'white' }}
                          title="고객정보+주문내역 전체를 카톡용으로 복사">
                          <Copy className="w-4 h-4" /> 주문내역 복사
                        </button>
                      </div>
                    </div>
                    {/* 진행 단계 스텝퍼 (배송 현황) */}
                    <div className="-mx-1">
                      <OrderStepper order={order} items={itemsByOrder[order.id] || []} />
                    </div>
                    {order.naver_confirm_succeeded_at && (
                      <div className="text-[11px] font-semibold" style={{ color: '#a78bfa' }}>
                        ✓ 네이버 발주확인 완료 — {fmtDate(order.naver_confirm_succeeded_at)}
                      </div>
                    )}
                    {order.naver_dispatch_succeeded_at && (
                      <div className="text-[11px] font-semibold" style={{ color: '#00ff88' }}>
                        ✓ 네이버 발송완료 — {fmtDate(order.naver_dispatch_succeeded_at)}
                      </div>
                    )}
                    {/* 네이버 주문 추가정보 (실수령액/주문자·받는분/유입경로 등) */}
                    {shipmentDone && <div className="flex flex-wrap gap-2 items-center">
                      {[...new Set(itemsForOrder.map(item => shipmentNumber(item, order)).filter(Boolean))].map(number =>
                        <a key={number} href={trackingUrl('', number)} target="_blank" rel="noopener noreferrer" className="font-bold underline">현재 송장 {number}</a>)}
                      <TrackingEditor order={order} items={itemsForOrder} />
                    </div>}
                    <StoreShippingDetails order={order} items={itemsForOrder} />
                    <NaverOrderMeta order={order} items={itemsForOrder} />
                    {/* 상품 리스트 */}
                    <div className="space-y-1.5">
                      {itemsForOrder.map((it) => {
                        const matched = it.match_status === 'matched';
                        const candidate = it.match_status === 'manual';
                        const lineTotal = Number(it.unit_price || 0) * Number(it.quantity || 0);
                        return (
                          <div key={it.id} className="p-2.5 rounded border text-sm"
                            style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
                            {/* [정보][대문 이미지][금액] — 상세 모달과 동일 배치 (2026-07-23) */}
                            <div className="flex gap-3 items-center">
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="font-bold text-[16px] break-keep">{it.provider_product_name}</div>
                                {it.provider_product_option && (
                                  <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[15px] font-bold break-keep" style={{ background: 'rgba(59,130,246,0.12)', color: '#2f7df0', border: '1px solid rgba(59,130,246,0.3)' }}>
                                    🎚️ {it.provider_product_option}
                                  </div>
                                )}
                                {naverProductUrl(it) && (
                                  <a href={naverProductUrl(it)} target="_blank" rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded"
                                    style={{ background: 'rgba(3,199,90,0.12)', color: '#03c75a', border: '1px solid rgba(3,199,90,0.3)' }}
                                    title="네이버 스토어 상품페이지 열기">
                                    <ExternalLink className="w-3 h-3" /> 상품페이지
                                  </a>
                                )}
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="px-2.5 py-1 rounded-lg text-[17px] font-extrabold leading-none" style={{ background: 'var(--primary)', color: '#fff' }} title="수량">×{it.quantity}</span>
                                  <span className="text-sm opacity-70 whitespace-nowrap">단가 {fmtNum(it.unit_price)}원</span>
                                </div>
                              </div>
                              <ProductThumb productId={itemProductId(it)} images={productImages} onZoom={setImageZoom} size={110} />
                              <span className="font-extrabold text-lg whitespace-nowrap self-center" style={{ color: 'var(--primary)' }}>{fmtNum(lineTotal)}원</span>
                            </div>
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              {matched && (
                                <span className="flex items-center gap-1 text-[10px]" style={{ color: '#00ff88' }}>
                                  <Check className="w-3 h-3" />{it.matched_product_name}
                                </span>
                              )}
                              {candidate && (
                                <span className="flex items-center gap-1 text-[10px]" style={{ color: '#ffaa00' }}>
                                  <AlertTriangle className="w-3 h-3" />후보: {it.matched_product_name}
                                </span>
                              )}
                              {it.match_status === 'no-candidate' && (
                                <span className="text-[10px]" style={{ color: '#ff4d6d' }}>매칭 후보 없음 (freeform 가능)</span>
                              )}
                              <button
                                onClick={() => { setEditingItemId(editingItemId === it.id ? null : it.id); setMatchSearch(''); }}
                                className="px-1.5 py-0.5 rounded text-[10px] ml-auto"
                                style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}
                              >
                                {editingItemId === it.id ? '닫기' : '매칭 변경'}
                              </button>
                            </div>
                            {editingItemId === it.id && (
                              <div className="mt-2 p-2 rounded space-y-1.5" style={{ background: 'var(--background)' }}>
                                <input type="text" value={matchSearch} onChange={(e) => setMatchSearch(e.target.value)}
                                  placeholder="제품명 검색" autoFocus
                                  className="w-full px-2 py-1 text-xs rounded border"
                                  style={{ background: 'var(--card)', borderColor: 'var(--border)' }} />
                                <div className="max-h-32 overflow-y-auto space-y-0.5">
                                  {matchSearchResults.map((p) => (
                                    <button key={p.id} onClick={() => applyManualMatch(it, p)}
                                      className="w-full text-left px-2 py-1 rounded text-[10px] hover:bg-[var(--accent)]">
                                      {p.name} {p.retail > 0 && <span className="opacity-60">({fmtNum(p.retail)}원)</span>}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {/* 합계 + 배송정보 */}
                    <div className="flex justify-between items-center pt-2 border-t text-base"
                      style={{ borderColor: 'var(--border)' }}>
                      <span className="opacity-70 flex items-center gap-1.5 flex-wrap">
                        합계
                        <span className="px-2 py-0.5 rounded text-xs font-bold"
                          style={{ background: isCash ? 'rgba(255,170,0,0.15)' : 'rgba(3,199,90,0.12)', color: isCash ? '#e69500' : '#03c75a' }}>
                          {isCash ? '🚚 착불' : '💰 선불'}
                        </span>
                      </span>
                      <span className="font-bold text-xl" style={{ color: 'var(--primary)' }}>{fmtPayment(orderPaymentTotal(order, itemsForOrder))}</span>
                    </div>
                    {/* 💸 네이버 수수료 / 정산예정금액 */}
                    {(() => {
                      const fees = computeNaverFees(itemsForOrder);
                      if (!fees.hasData || (fees.totalFee === 0 && fees.settlement === 0)) return null;
                      return (
                        <div className="rounded-xl border p-3 space-y-1.5 text-sm" style={{ background: 'rgba(255,170,0,0.06)', borderColor: 'rgba(255,170,0,0.25)' }}>
                          <div className="flex items-center justify-between">
                            <span className="font-bold flex items-center gap-1.5" style={{ color: '#e69500' }}>💸 네이버 수수료</span>
                            <span className="font-bold text-base" style={{ color: '#e69500' }}>
                              -{fmtNum(fees.totalFee)}원 {fees.rate > 0 && <span className="text-xs opacity-70">({fees.rate.toFixed(1)}%)</span>}
                            </span>
                          </div>
                          <div className="space-y-0.5 text-xs opacity-80 pl-0.5">
                            {fees.payment > 0 && <div className="flex justify-between"><span>· 결제수수료</span><span className="font-mono">-{fmtNum(fees.payment)}원</span></div>}
                            {fees.knowledge > 0 && <div className="flex justify-between"><span>· 네이버쇼핑 연동수수료</span><span className="font-mono">-{fmtNum(fees.knowledge)}원</span></div>}
                            {fees.sale > 0 && <div className="flex justify-between"><span>· 판매수수료</span><span className="font-mono">-{fmtNum(fees.sale)}원</span></div>}
                            {fees.channel > 0 && <div className="flex justify-between"><span>· 채널수수료</span><span className="font-mono">-{fmtNum(fees.channel)}원</span></div>}
                          </div>
                          {fees.settlement > 0 && (
                            <div className="flex items-center justify-between pt-1.5 border-t" style={{ borderColor: 'rgba(255,170,0,0.25)' }}>
                              <span className="font-bold" style={{ color: '#00ff88' }}>정산예정금액</span>
                              <span className="font-bold text-base" style={{ color: '#00ff88' }}>{fmtNum(fees.settlement)}원</span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                      </div>{/* 본문 스크롤 끝 */}
                      {/* 액션 푸터 — 항상 하단 고정(flex-shrink-0). 고급 버튼 + 닫기 명시 */}
                      <div className="flex gap-2 flex-wrap px-4 py-3 border-t flex-shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                        {!order.internal_order_id && !isOrderDone(order) && !rowExchange && (
                          <button onClick={() => { setExpandedCompactId(null); requestConvert(order); }} className={MODAL_FOOTER_CLASS}
                            style={{ background: ACTION_VARIANTS.primary.bg, color: ACTION_VARIANTS.primary.color, borderColor: ACTION_VARIANTS.primary.border, boxShadow: ACTION_VARIANTS.primary.shadow }}>
                            <ArrowRight className="w-4 h-4" />내부주문
                          </button>
                        )}
                        {PENDING_CONFIRM_STATUSES.has(order.order_status) && !order.naver_confirm_succeeded_at && (
                          <button onClick={() => { setExpandedCompactId(null); confirmOrder(order); }} className={MODAL_FOOTER_CLASS}
                            style={{ background: ACTION_VARIANTS.purple.bg, color: ACTION_VARIANTS.purple.color, borderColor: ACTION_VARIANTS.purple.border }}>
                            <ClipboardCheck className="w-4 h-4" />발주확인
                          </button>
                        )}
                        {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && isVisitReceiptOrder(order, itemsByOrder[order.id]) && (
                          <button onClick={() => { setExpandedCompactId(null); setVisitReceiptOrder(order); }} className={MODAL_FOOTER_CLASS}
                            style={{ background: ACTION_VARIANTS.amber.bg, color: ACTION_VARIANTS.amber.color, borderColor: ACTION_VARIANTS.amber.border }}>
                            <Store className="w-4 h-4" />방문수령
                          </button>
                        )}
                        {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && (
                          <button onClick={() => { setExpandedCompactId(null); openDispatch(order); }} className={MODAL_FOOTER_CLASS}
                            style={{ background: ACTION_VARIANTS.green.bg, color: ACTION_VARIANTS.green.color, borderColor: ACTION_VARIANTS.green.border }}>
                            <Truck className="w-4 h-4" />발송
                          </button>
                        )}
                        <button onClick={() => { setExpandedCompactId(null); handleCreateShippingLabel(order); }} className={MODAL_FOOTER_CLASS}
                          style={{ background: ACTION_VARIANTS.blue.bg, color: ACTION_VARIANTS.blue.color, borderColor: ACTION_VARIANTS.blue.border }}>
                          <Printer className="w-4 h-4" />송장
                        </button>
                        {!isOrderDone(order) && !rowExchange && (
                          <button onClick={() => { setExpandedCompactId(null); cancelOrder(order); }} className={MODAL_FOOTER_CLASS}
                            style={{ background: ACTION_VARIANTS.red.bg, color: ACTION_VARIANTS.red.color, borderColor: ACTION_VARIANTS.red.border }}>
                            <Ban className="w-4 h-4" />취소
                          </button>
                        )}
                        <button onClick={() => setExpandedCompactId(null)} className={MODAL_FOOTER_CLASS}
                          style={{ background: 'var(--muted)', color: 'var(--muted-foreground)', borderColor: 'var(--border)' }}>
                          <X className="w-4 h-4" />닫기
                        </button>
                      </div>
                    </div>
                  </MotionBackdrop>
                )}
                </div>
              );
            })}
          </div>
        )}
        {viewMode === 'card' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        {filtered.map((order) => {
          const items = itemsByOrder[order.id] || [];
          // Codex Minor G fix: 매핑 안 된 status 는 '수신' 으로 위장하지 않고 원본 그대로 표시
          const statusMeta = STATUS_LABEL[storeOrderStatus(order, items)] || {
            label: order.order_status || '알 수 없음',
            color: '#7e9cb8',
            bg: 'rgba(126,156,184,0.15)',
          };
          const providerMeta = PROVIDER_LABEL[order.provider] || { label: order.provider, color: '#7e9cb8' };
          const matchedCount = items.filter((i) => i.match_status === 'matched').length;
          const totalCount = items.length;
          const isCashOnDelivery = order.delivery_policy_type === '착불' || /cash/i.test(order.delivery_policy_type || '');
          const cardDm = getDeliveryMethod(order, items);
          // 조회기간 밖이지만 미처리라 끌어올려진 주문 → 카드에도 표시 (배너 카운트와 동일 헬퍼)
          const pendingOutOfRange = isPendingOutOfRange(order, itemsByOrder[order.id] || [], dateRange);
          // 구매자 클레임(취소/반품/교환 요청)이면 카드 전체를 종류별 색으로 차별화 (한눈에 구분)
          const cardExchange = exchangeProgress(order, items);
          const cardClaim = getClaimInfo(order, items);
          const claimColor = cardClaim ? (CLAIM_COLORS[cardClaim.type] || '#ff4d6d') : null;
          // 🚫 블랙리스트 구매자 — 카드 전체 진한 빨강 차별화 (클레임 색보다 우선. 즉시 눈에 띄게)
          const isBlackBuyer = buyerBlacklisted(order);
          const cardVisit = isVisitReceiptOrder(order, items);
          const shipmentDone = !cardVisit && !cardClaim && hasConfirmedShipment(order, items);
          const accentColor = isBlackBuyer ? '#dc2626' : claimColor || (cardVisit ? '#7656bc' : shipmentDone ? '#059669' : null);

          return (
            <div key={order.id} className="order-hover-premium rounded-xl border-2 overflow-hidden shadow-sm relative" data-visit-receipt={cardVisit} data-claim={!!cardClaim}
              style={accentColor ? {
                background: `color-mix(in srgb, ${accentColor} ${isBlackBuyer ? 14 : 12}%, var(--card))`,
                borderColor: accentColor,
                boxShadow: `0 0 0 1px ${accentColor}66, 0 6px 20px ${accentColor}44`,
              } : { background: 'var(--card)', borderColor: 'var(--border)', borderWidth: '1px' }}>
              {/* 블랙리스트/클레임 상단 강조 바 */}
              {accentColor && (
                <div className="h-1.5 w-full flex items-center" style={{ background: `linear-gradient(90deg, ${accentColor}, ${accentColor}88)` }} />
              )}
              {isBlackBuyer && (
                <div className="px-4 py-1.5 flex items-center gap-1.5 text-xs font-extrabold" style={{ background: 'color-mix(in srgb, #dc2626 22%, var(--card))', color: '#fca5a5' }}>
                  <Ban className="w-3.5 h-3.5" /> 블랙리스트 구매자 — 주의
                </div>
              )}

              {/* ① 상단 — 상태(크게) + provider + 발주확인/발송완료 마커 + 날짜 */}
              <div className="px-4 py-3 flex items-center gap-2 flex-wrap border-b"
                style={{ background: accentColor ? `color-mix(in srgb, ${accentColor} 18%, var(--card))` : statusMeta.bg, borderColor: 'var(--border)' }}>
                <span className="px-3 py-1 rounded-md text-sm font-bold tracking-wide flex items-center gap-1.5"
                  style={{ background: 'rgba(0,0,0,0.25)', color: statusMeta.color }}>
                  ● {statusMeta.label}
                </span>
                {cardExchange?.partial && <span className="text-sm font-bold" style={{color:STATUS_LABEL[cardExchange.status].color}}>{cardExchange.label}</span>}
                {/* 구매자 클레임(취소/반품/교환 요청) — order_status가 PAYED여도 claimStatus로 잡아 강조 */}
                {(() => {
                  const claim = getClaimInfo(order, items);
                  return claim ? (
                    <span className="px-2.5 py-1 rounded-md text-sm font-extrabold flex items-center gap-1 animate-pulse"
                      style={{ background: 'rgba(255,77,109,0.2)', color: '#ff4d6d', border: '1px solid rgba(255,77,109,0.5)' }}
                      title={`구매자 ${claim.label} (네이버 claimStatus=${claim.claimStatus || claim.claimType}) — 판매자센터에서 처리하세요`}>
                      🚨 {claim.label}
                    </span>
                  ) : null;
                })()}
                <span className="px-2 py-0.5 rounded text-[11px] font-bold"
                  style={{ background: `${providerMeta.color}20`, color: providerMeta.color }}>
                  {providerMeta.label}
                </span>
                {/* 내부주문 전환 마커 — 메인 상태(네이버)와 별개로 "우리 주문서에 등록됨" 표시 */}
                {order.internal_order_id && (
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-0.5"
                    style={{ background: 'rgba(45,212,191,0.18)', color: '#2dd4bf', border: '1px solid rgba(45,212,191,0.4)' }}
                    title="내부 주문서로 등록 완료 (네이버 상태와 별개)">
                    📥 내부주문 등록됨
                  </span>
                )}
                {/* 네이버 측 처리 마커 — DB의 succeeded_at 기준 */}
                {order.naver_confirm_succeeded_at && orderStage(order, items).stage < 2 && (
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-0.5"
                    style={{ background: 'rgba(167,139,250,0.18)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}
                    title={`네이버 발주확인 완료 ${fmtDate(order.naver_confirm_succeeded_at)}`}>
                    ✓ 발주확인
                  </span>
                )}
                {shipmentDone && <ShipmentBadge />}
                {isStoreAwaitingDispatch(order, items) && order.needs_naver_dispatch && !order.naver_dispatch_error && (
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold" style={{ color: 'var(--primary)', background: 'var(--accent)' }}>발송 처리 중</span>
                )}
                {pendingOutOfRange && (
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-0.5"
                    style={{ background: 'rgba(255,193,7,0.18)', color: '#ffc107', border: '1px solid rgba(255,193,7,0.45)' }}
                    title="조회기간 밖이어도 실제 발송 전까지 계속 표시합니다">
                    ⏳ 기간 외 미발송
                  </span>
                )}
                <span className="ml-auto text-sm opacity-80 font-mono">
                  {fmtDate(order.received_at)}
                </span>
              </div>

              {/* 진행 단계 스텝퍼 — 결제완료→발주확인→발송→배송중→배송완료 */}
              <OrderStepper order={order} items={itemsByOrder[order.id] || []} />

              <StoreShippingDetails order={order} items={items} />

              {/* 네이버 발송 실패 사유 — 발송 시도했으나 네이버가 거부한 경우만 (성공 시각 없을 때) */}
              {order.naver_dispatch_error && !order.naver_dispatch_succeeded_at && (
                <div className="px-4 py-2 border-b text-xs font-semibold flex items-start gap-1.5"
                  style={{ background: 'rgba(255,77,109,0.12)', borderColor: 'var(--border)', color: '#ff4d6d' }}>
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                  <span>{dispatchErrorHint(order.naver_dispatch_error)}</span>
                </div>
              )}

              {/* ② 구매자 블록 — 큰 글씨 우선 + 복사 */}
              <div className="px-4 py-3 space-y-1">
                <div className="flex items-start gap-2">
                  <div className="text-xl font-bold leading-snug flex-1 flex items-center gap-2 flex-wrap">
                    <span title="구매자(입금자)">{order.buyer_name || '구매자'}</span>
                    {isVisitReceiptOrder(order, items) && <VisitReceiptBadge />}
                    {buyerBlacklisted(order) && (
                      <span className="text-xs font-extrabold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                        style={{ background: 'color-mix(in srgb, var(--destructive) 18%, transparent)', color: 'var(--destructive)', border: '1px solid color-mix(in srgb, var(--destructive) 45%, transparent)' }}
                        title="블랙리스트 구매자">
                        <Ban className="w-3 h-3" /> 블랙리스트
                      </span>
                    )}
                    {(() => {
                      const recvName = getReceiverName(order, items);
                      const diffRecv = recvName && recvName !== (order.buyer_name || '');
                      return recvName ? (
                        <span className="text-sm font-extrabold px-2.5 py-1 rounded-lg whitespace-nowrap inline-flex items-center gap-1"
                          style={{ background: diffRecv ? 'rgba(245,158,11,0.2)' : 'rgba(59,130,246,0.16)', color: diffRecv ? '#e69500' : '#2f7df0', border: `1px solid ${diffRecv ? 'rgba(245,158,11,0.5)' : 'rgba(59,130,246,0.4)'}` }}
                          title={diffRecv ? '받는사람 (주문자와 다름)' : '받는사람'}>
                          🎁 받는분 {recvName}
                        </span>
                      ) : null;
                    })()}
                  </div>
                  <button
                    onClick={async (e) => { e.stopPropagation(); const ok = await copyToClipboard(buildCustomerCopyText(order)); showToast?.(ok ? '👤 고객정보 복사됨' : '복사 실패', ok ? 'success' : 'error'); }}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold flex-shrink-0"
                    style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}
                    title="이름·전화·주소만 복사">
                    <Copy className="w-3 h-3" /> 고객
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); if (buyerBlacklisted(order)) { doBlacklist(order); } else { setBlacklistTarget(order); } }}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold flex-shrink-0"
                    style={buyerBlacklisted(order)
                      ? { background: 'color-mix(in srgb, var(--success) 15%, transparent)', color: 'var(--success)', border: '1px solid color-mix(in srgb, var(--success) 35%, transparent)' }
                      : { background: 'transparent', color: 'var(--muted-foreground)', border: '1px dashed var(--border)' }}
                    title={buyerBlacklisted(order) ? '블랙리스트 해제' : '이 구매자를 블랙리스트로 지정'}>
                    <Ban className="w-3 h-3" /> {buyerBlacklisted(order) ? '해제' : '블랙 지정'}
                  </button>
                </div>
                <div className="text-base opacity-90 font-mono font-semibold">
                  {order.buyer_phone || '전화번호 없음'}
                </div>
                <div className="text-sm sm:text-base opacity-80 leading-snug break-keep">
                  📍 {order.buyer_address || '주소 없음'}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1.5">
                  <span className="text-[11px] opacity-50 font-mono">주문번호 {order.provider_order_id}</span>
                  <button
                    onClick={async (e) => { e.stopPropagation(); const ok = await copyToClipboard(buildOrderCopyText(order, items, isCashOnDelivery)); showToast?.(ok ? '📋 주문내역 전체 복사됨 — 카톡에 붙여넣기!' : '복사 실패', ok ? 'success' : 'error'); }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-bold flex-shrink-0"
                    style={{ background: 'var(--primary)', color: 'white' }}
                    title="고객정보+주문내역 전체를 카톡용으로 복사">
                    <Copy className="w-4 h-4" /> 주문내역 복사
                  </button>
                </div>
              </div>

              {/* ③ 상품/금액 블록 */}
              <div className="px-4 py-3 border-t space-y-3" style={{ borderColor: 'var(--border)' }}>
                {/* 네이버 주문 추가정보 (실수령액/주문자·받는분/유입경로 등) */}
                <NaverOrderMeta order={order} items={items} />
                {items.length === 0 && (
                  <div className="text-xs opacity-50">상품 정보 불러오는 중...</div>
                )}
                {items.map((it) => {
                  const matched = it.match_status === 'matched';
                  const candidate = it.match_status === 'manual';
                  const lineTotal = Number(it.unit_price || 0) * Number(it.quantity || 0);
                  return (
                    <div key={it.id} className="space-y-1">
                      {/* [정보][대문 이미지][금액] — 이미지를 금액 왼쪽 여백에 크게 (사장님 요청 2026-07-23) */}
                      <div className="flex gap-3 items-center">
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="text-[16px] font-bold leading-snug break-keep">
                            {it.provider_product_name}
                          </div>
                          {it.provider_product_option && (
                            <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[15px] font-bold break-keep" style={{ background: 'rgba(59,130,246,0.12)', color: '#2f7df0', border: '1px solid rgba(59,130,246,0.3)' }}>
                              🎚️ {it.provider_product_option}
                            </div>
                          )}
                          {naverProductUrl(it) && (
                            <a href={naverProductUrl(it)} target="_blank" rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded"
                              style={{ background: 'rgba(3,199,90,0.12)', color: '#03c75a', border: '1px solid rgba(3,199,90,0.3)' }}
                              title="네이버 스토어 상품페이지 열기">
                              <ExternalLink className="w-3 h-3" /> 상품페이지
                            </a>
                          )}
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2.5 py-1 rounded-lg text-[17px] font-extrabold leading-none" style={{ background: 'var(--primary)', color: '#fff' }} title="수량">×{it.quantity}</span>
                            <span className="text-sm opacity-70 whitespace-nowrap">단가 {fmtNum(it.unit_price)}원</span>
                          </div>
                        </div>
                        <ProductThumb productId={itemProductId(it)} images={productImages} onZoom={setImageZoom} size={110} />
                        <span className="font-extrabold text-lg whitespace-nowrap self-center" style={{ color: 'var(--primary)' }}>{fmtNum(lineTotal)}원</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                        {matched && (
                          <span className="flex items-center gap-1 font-medium" style={{ color: '#00ff88' }}>
                            <Check className="w-3.5 h-3.5" />{it.matched_product_name}
                          </span>
                        )}
                        {candidate && (
                          <>
                            <span className="flex items-center gap-1 font-medium" style={{ color: '#ffaa00' }}>
                              <AlertTriangle className="w-3.5 h-3.5" />후보: {it.matched_product_name}
                            </span>
                            <button onClick={() => confirmMatch(it)} className="px-2.5 py-1 rounded text-[11px] font-semibold"
                              style={{ background: 'rgba(0,255,136,0.2)', color: '#00ff88' }}>확정</button>
                          </>
                        )}
                        {(it.match_status === 'pending' || it.match_status === 'no-candidate') && (
                          <button onClick={() => autoMatchItem(it)} className="px-2.5 py-1 rounded text-[11px] font-semibold flex items-center gap-1"
                            style={{ background: 'rgba(0,212,255,0.15)', color: '#4dffff' }}>
                            <Search className="w-3.5 h-3.5" />매칭 시도
                          </button>
                        )}
                        {it.match_status === 'no-candidate' && (
                          <span className="text-[11px]" style={{ color: '#ff4d6d' }}>매칭 후보 없음</span>
                        )}
                        {/* 매칭 직접 수정 — 모든 상태에서 [변경] 버튼 */}
                        <button
                          onClick={() => { setEditingItemId(editingItemId === it.id ? null : it.id); setMatchSearch(''); }}
                          className="px-2.5 py-1 rounded text-[11px] font-semibold flex items-center gap-1 ml-auto"
                          style={{ background: 'rgba(167,139,250,0.15)', color: '#a78bfa', border: '1px solid rgba(167,139,250,0.35)' }}
                        >
                          {editingItemId === it.id ? '닫기' : (matched || candidate ? '변경' : '직접 선택')}
                        </button>
                        {matched && (
                          <button onClick={() => clearMatch(it)} className="px-2.5 py-1 rounded text-[11px] font-semibold"
                            style={{ background: 'rgba(255,77,109,0.15)', color: '#ff4d6d' }} title="매칭 해제 후 다시 시도">
                            해제
                          </button>
                        )}
                      </div>
                      {/* 인라인 검색 + 후보 선택 패널 */}
                      {editingItemId === it.id && (
                        <div className="ml-6 mt-1 p-2 rounded-lg border space-y-1.5"
                          style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                          <input
                            type="text"
                            value={matchSearch}
                            onChange={(e) => setMatchSearch(e.target.value)}
                            placeholder="제품명 검색 (1글자 이상)"
                            autoFocus
                            className="w-full px-2 py-1.5 text-xs rounded border"
                            style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                          />
                          {matchSearchResults.length === 0 && matchSearch.trim() && (
                            <div className="text-[11px] opacity-60 py-1">검색 결과 없음</div>
                          )}
                          {matchSearchResults.length === 0 && !matchSearch.trim() && (
                            <div className="text-[11px] opacity-60 py-1">제품명을 입력해주세요</div>
                          )}
                          <div className="max-h-40 overflow-y-auto space-y-1">
                            {matchSearchResults.map((p) => (
                              <button
                                key={p.id}
                                onClick={() => applyManualMatch(it, p)}
                                className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-[var(--accent)]"
                                style={{ background: it.matched_product_id === p.id ? 'rgba(0,255,136,0.12)' : 'transparent' }}
                              >
                                <div className="font-medium truncate">{p.name}</div>
                                {p.retail > 0 && (
                                  <div className="text-[10px] opacity-60">소비자가 {fmtNum(p.retail)}원</div>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* 배송 정보 (수단 배지 + 착불/선불 + 배송비) */}
                {(cardDm || order.delivery_policy_type || order.delivery_fee_amount > 0) && (
                  <div className="flex items-center gap-2 pt-2 border-t flex-wrap" style={{ borderColor: 'var(--border)' }}>
                    {cardDm && (
                      <span className="px-2 py-0.5 rounded text-xs font-bold"
                        style={{ background: cardDm.bg, color: cardDm.color }} title={`배송수단: ${cardDm.label}`}>
                        {cardDm.icon} {cardDm.label}
                      </span>
                    )}
                    {order.delivery_policy_type && !isVisitReceiptOrder(order, items) && (
                      <span className="px-2 py-0.5 rounded text-xs font-semibold"
                        style={{
                          background: isCashOnDelivery ? 'rgba(255,170,0,0.15)' : 'rgba(0,255,136,0.15)',
                          color: isCashOnDelivery ? '#ffaa00' : '#00ff88',
                        }}>
                        {isCashOnDelivery ? '🚚 착불' : '💰 선불'}
                      </span>
                    )}
                    {order.delivery_fee_amount > 0 && (
                      <span className="text-xs opacity-75">배송비 {fmtNum(order.delivery_fee_amount)}원</span>
                    )}
                  </div>
                )}

                {/* 합계 — 크게 강조 */}
                <div className="pt-2 border-t flex items-baseline justify-between" style={{ borderColor: 'var(--border)' }}>
                  <span className="text-sm opacity-70">합계</span>
                  <span className="text-2xl font-bold" style={{ color: 'var(--primary)' }}>
                    {fmtPayment(orderPaymentTotal(order, items))}
                  </span>
                </div>

                {/* 💸 네이버 수수료 / 정산예정금액 */}
                {(() => {
                  const fees = computeNaverFees(items);
                  if (!fees.hasData || (fees.totalFee === 0 && fees.settlement === 0)) return null;
                  return (
                    <div className="rounded-lg border p-2.5 space-y-1 text-xs" style={{ background: 'rgba(255,170,0,0.06)', borderColor: 'rgba(255,170,0,0.25)' }}>
                      <div className="flex items-center justify-between">
                        <span className="font-bold" style={{ color: '#e69500' }}>💸 네이버 수수료</span>
                        <span className="font-bold text-sm" style={{ color: '#e69500' }}>
                          -{fmtNum(fees.totalFee)}원 {fees.rate > 0 && <span className="opacity-70">({fees.rate.toFixed(1)}%)</span>}
                        </span>
                      </div>
                      <div className="space-y-0.5 opacity-80 pl-0.5">
                        {fees.payment > 0 && <div className="flex justify-between"><span>· 결제수수료</span><span className="font-mono">-{fmtNum(fees.payment)}원</span></div>}
                        {fees.knowledge > 0 && <div className="flex justify-between"><span>· 네이버쇼핑 연동수수료</span><span className="font-mono">-{fmtNum(fees.knowledge)}원</span></div>}
                        {fees.sale > 0 && <div className="flex justify-between"><span>· 판매수수료</span><span className="font-mono">-{fmtNum(fees.sale)}원</span></div>}
                        {fees.channel > 0 && <div className="flex justify-between"><span>· 채널수수료</span><span className="font-mono">-{fmtNum(fees.channel)}원</span></div>}
                      </div>
                      {fees.settlement > 0 && (
                        <div className="flex items-center justify-between pt-1 border-t" style={{ borderColor: 'rgba(255,170,0,0.25)' }}>
                          <span className="font-bold" style={{ color: '#00ff88' }}>정산예정금액</span>
                          <span className="font-bold text-sm" style={{ color: '#00ff88' }}>{fmtNum(fees.settlement)}원</span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {totalCount > 0 && (
                  <div className="text-[11px] opacity-60">
                    매칭 {matchedCount}/{totalCount}
                  </div>
                )}
              </div>

              {/* ④ 발송 정보 (있을 때만) */}
              {items.some((i) => i.dispatched_at) && (
                <div className="px-4 py-2 border-t text-xs space-y-0.5"
                  style={{ background: 'rgba(0,255,136,0.06)', borderColor: 'var(--border)', color: '#00ff88' }}>
                  {items.filter((i) => i.dispatched_at).map((i) => (
                    <div key={i.id} className="flex items-center gap-1.5">
                      <Truck className="w-3 h-3 flex-shrink-0" />
                      <span>{i.delivery_company_name} · </span>
                      {i.tracking_number ? (
                        <a
                          href={trackingUrl(courierName(i.delivery_company_code) || i.delivery_company_name, i.tracking_number)}
                          target="_blank" rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="underline font-semibold inline-flex items-center gap-0.5 hover:opacity-80"
                          title="택배 배송조회 (새 탭)">
                          {i.tracking_number}<Search className="w-3 h-3" />
                        </a>
                      ) : '-'}
                      <span className="opacity-60 ml-1">({fmtDate(i.dispatched_at)})</span>
                      {!i.sent_to_naver && <span className="ml-auto opacity-70 text-[10px]">🧪 Mock</span>}
                    </div>
                  ))}
                </div>
              )}

              {/* ⑤ 액션 버튼 — 모바일 2열, 데스크탑 4열. 컴팩트 행과 동일한 고급 팔레트(ACTION_VARIANTS)+호버 입체감 */}
              <div className="px-3 py-3 border-t grid grid-cols-2 sm:grid-cols-4 gap-2"
                style={{ borderColor: 'var(--border)' }}>
                {!order.internal_order_id && !isOrderDone(order) && !cardExchange && (
                  <button
                    onClick={() => requestConvert(order)}
                    className={CARD_ACTION_CLASS}
                    style={{ background: ACTION_VARIANTS.primary.bg, color: ACTION_VARIANTS.primary.color, borderColor: ACTION_VARIANTS.primary.border, boxShadow: ACTION_VARIANTS.primary.shadow }}
                  >
                    <ArrowRight className="w-4 h-4" />내부주문
                  </button>
                )}
                {PENDING_CONFIRM_STATUSES.has(order.order_status) && !order.naver_confirm_succeeded_at && (
                  <button
                    onClick={() => confirmOrder(order)}
                    className={CARD_ACTION_CLASS}
                    style={{ background: ACTION_VARIANTS.purple.bg, color: ACTION_VARIANTS.purple.color, borderColor: ACTION_VARIANTS.purple.border }}
                  >
                    <ClipboardCheck className="w-4 h-4" />발주확인
                  </button>
                )}
                {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && isVisitReceiptOrder(order, items) && (
                  <button
                    onClick={() => setVisitReceiptOrder(order)}
                    className={CARD_ACTION_CLASS}
                    style={{ background: ACTION_VARIANTS.amber.bg, color: ACTION_VARIANTS.amber.color, borderColor: ACTION_VARIANTS.amber.border }}
                  >
                    <Store className="w-4 h-4" />방문수령 처리
                  </button>
                )}
                {isStoreAwaitingDispatch(order, itemsByOrder[order.id] || []) && (
                  <button
                    onClick={() => openDispatch(order)}
                    className={CARD_ACTION_CLASS}
                    style={{ background: ACTION_VARIANTS.green.bg, color: ACTION_VARIANTS.green.color, borderColor: ACTION_VARIANTS.green.border }}
                    title={isVisitReceiptOrder(order, items) ? '택배로 발송처리 (송장번호 입력)' : '발송처리'}
                  >
                    <Truck className="w-4 h-4" />발송처리
                  </button>
                )}
                <button
                  onClick={() => handleCreateShippingLabel(order)}
                  className={CARD_ACTION_CLASS}
                  style={{ background: ACTION_VARIANTS.blue.bg, color: ACTION_VARIANTS.blue.color, borderColor: ACTION_VARIANTS.blue.border }}
                  title="택배 송장 페이지로 자동 이동 + 구매자 정보 prefill"
                >
                  <Printer className="w-4 h-4" />송장
                </button>
                {shipmentDone && <TrackingEditor order={order} items={items} />}
                {!isOrderDone(order) && !cardExchange && (
                  <button
                    onClick={() => cancelOrder(order)}
                    className={CARD_ACTION_CLASS}
                    style={{ background: ACTION_VARIANTS.red.bg, color: ACTION_VARIANTS.red.color, borderColor: ACTION_VARIANTS.red.border }}
                    title="POS 화면에만 취소 표시 (네이버 실제 취소는 판매자센터)"
                  >
                    <Ban className="w-4 h-4" />주문취소
                  </button>
                )}
                {/* 구매자 취소요청 승인 — 네이버 API(환불 확정). CANCEL 클레임 있을 때만 */}
                {(() => {
                  const claim = getClaimInfo(order, items);
                  if (claim?.type !== 'CANCEL') return null;
                  if (order.naver_cancel_succeeded_at) return (
                    <div className="col-span-2 sm:col-span-4 py-2 text-center text-sm font-bold" style={{ color: '#22c55e' }}>✓ 취소 승인 완료 (네이버 환불 확정)</div>
                  );
                  if (order.needs_naver_cancel) return (
                    <div className="col-span-2 sm:col-span-4 py-2 text-center text-sm font-bold animate-pulse" style={{ color: '#fb923c' }}>취소승인 요청 기록 — 판매자센터에서 처리 여부 확인</div>
                  );
                  return (
                    <button
                      onClick={() => setApproveCancelOrder(order)}
                      className={`${CARD_ACTION_CLASS} col-span-2 sm:col-span-4`}
                      style={{ background: 'rgba(255,77,109,0.16)', color: '#ff4d6d', borderColor: 'rgba(255,77,109,0.5)' }}
                      title="구매자 취소요청을 네이버에 승인 — 환불 확정(비가역)"
                    >
                      🚨 <ClipboardCheck className="w-4 h-4" />취소요청 승인 (환불 확정)
                    </button>
                  );
                })()}
                {order.order_status === 'shipped' && (
                  <div className="col-span-2 sm:col-span-4 py-2 text-center text-xs" style={{ color: '#00ff88' }}>
                    ✓ 발송 완료
                  </div>
                )}
              </div>
            </div>
          );
        })}
        </div>
        )}
      </div>

      </div>
      {/* 본문 스크롤 영역 끝 */}

      {/* 네이버 연동 로그 모달 — 발주확인/발송 API 성공·실패·대기 내역 */}
      {showLogModal && (
        <ViewportModal className="store-dispatch-backdrop bg-black/60 backdrop-blur-sm" onClick={() => setShowLogModal(false)}>
          <div role="dialog" aria-modal="true" aria-label="네이버 연동 로그" className="store-dispatch-dialog overflow-hidden rounded-t-2xl sm:rounded-xl w-full sm:max-w-lg border flex flex-col" style={{ background: 'var(--card)', borderColor: 'var(--border)' }} onClick={(e) => e.stopPropagation()}>
            {/* 헤더 */}
            <div className="flex items-center gap-2 px-4 py-3 border-b flex-shrink-0" style={{ borderColor: 'var(--border)' }}>
              <span className="text-lg">📋</span>
              <h3 className="text-base font-bold flex-1">네이버 연동 로그</h3>
              <button onClick={reload} className="p-1.5 rounded hover:bg-[var(--muted)]" title="새로고침">
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button aria-label="닫기" className="w-11 h-11 flex items-center justify-center" onClick={() => setShowLogModal(false)}><X className="w-5 h-5 opacity-60" /></button>
            </div>
            {/* 요약 카운트 */}
            <div className="flex items-center gap-2 px-4 py-2.5 border-b flex-shrink-0 text-xs" style={{ borderColor: 'var(--border)' }}>
              <span className="px-2 py-1 rounded-md font-bold" style={{ background: 'rgba(3,199,90,0.15)', color: '#03c75a' }}>✓ 성공 {logCounts.success}</span>
              <span className="px-2 py-1 rounded-md font-bold" style={{ background: 'rgba(255,77,109,0.15)', color: '#ff4d6d' }}>✗ 실패 {logCounts.fail}</span>
              <span className="px-2 py-1 rounded-md font-bold" style={{ background: 'rgba(255,176,32,0.15)', color: '#e6961b' }}>⏳ 대기 {logCounts.pending}</span>
              {newAlertCount > 0 ? (
                <button onClick={ackLog} className="ml-auto px-2 py-1 rounded-md font-bold" style={{ background: 'var(--primary)', color: '#00121a' }} title="현재까지의 실패·대기 알림을 확인 처리해 뱃지를 없앱니다">✓ 확인함 ({newAlertCount})</button>
              ) : (
                <span className="ml-auto opacity-50">최근 {integrationLog.length}건</span>
              )}
            </div>
            {/* 로그 리스트 */}
            <div className="min-h-0 overflow-y-auto px-2 py-2" style={{ WebkitOverflowScrolling: 'touch' }}>
              {integrationLog.length === 0 ? (
                <div className="text-center py-12 text-sm opacity-60">아직 연동 내역이 없어요</div>
              ) : integrationLog.map((e, i) => {
                const rc = e.result === 'success' ? { bg: 'rgba(3,199,90,0.12)', color: '#03c75a', icon: '✓', label: '성공' }
                  : e.result === 'fail' ? { bg: 'rgba(255,77,109,0.12)', color: '#ff4d6d', icon: '✗', label: '실패' }
                  : { bg: 'rgba(255,176,32,0.12)', color: '#e6961b', icon: '⏳', label: '대기' };
                return (
                  <div key={`${e.id}-${e.kind}-${i}`} className="flex items-start gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--accent)]/30">
                    <span className="px-1.5 py-0.5 rounded text-[11px] font-bold flex-shrink-0 mt-0.5" style={{ background: rc.bg, color: rc.color }}>{rc.icon} {rc.label}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-sm">
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-bold flex-shrink-0" style={{ background: e.kind === '발송' ? 'rgba(3,199,90,0.12)' : 'rgba(167,139,250,0.15)', color: e.kind === '발송' ? '#03c75a' : '#a78bfa' }}>{e.kind}</span>
                        <span className="font-semibold truncate">{e.name}</span>
                        <span className="text-[11px] opacity-50 flex-shrink-0">{fmtDate(e.t)}</span>
                      </div>
                      <div className="text-[11px] opacity-60 font-mono truncate">#{e.poid}{e.tracking ? ` · 📦 ${e.company || ''} ${e.tracking}` : ''}</div>
                      {e.result === 'fail' && e.error && (
                        <div className="text-[11px] mt-0.5 font-medium" style={{ color: '#ff4d6d' }}>⚠ {dispatchErrorHint(e.error)}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {/* 푸터 안내 */}
            <div className="px-4 py-2.5 border-t flex-shrink-0 text-[11px] opacity-60 safe-bottom" style={{ borderColor: 'var(--border)' }}>
              매장 PC가 송장 등록 요청을 순차 처리합니다. 네이버 응답과 재시도에 따라 시간이 걸릴 수 있으며, 성공 시 상태가 자동으로 바뀝니다. 상단 위젯에서 sync 가동 상태(LIVE/STALE)를 확인하세요.
            </div>
          </div>
        </ViewportModal>
      )}

      {/* 발송처리 모달 — 송장 입력이 주 작업이라 입력칸을 화면의 주인공으로 두고,
          주문 확인 정보는 위에, 연동 안내는 아래에 배치. 톤은 거래처 상세 모달과 통일. */}
      {/* 상품 대문 이미지 확대 — 썸네일 클릭 시 */}
      {imageZoom && (
        <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-modal-backdrop"
          onClick={() => setImageZoom(null)}>
          <img src={imageZoom} alt="상품 이미지" referrerPolicy="no-referrer"
            className="motion-modal-panel max-w-[92vw] max-h-[88dvh] rounded-xl shadow-2xl object-contain animate-modal-up"
            style={{ background: 'var(--card)' }} onClick={(e) => e.stopPropagation()} />
          <button onClick={() => setImageZoom(null)}
            className="absolute top-5 right-5 w-10 h-10 rounded-full flex items-center justify-center bg-black/50 text-white hover:bg-black/70 transition-colors"
            aria-label="닫기">
            <X className="w-5 h-5" />
          </button>
        </MotionBackdrop>
      )}

      {dispatchModalOrder && (() => {
        const dOrder = dispatchModalOrder;
        const dItems = itemsByOrder[dOrder.id] || [];
        const dVisit = isVisitReceiptOrder(dOrder, dItems);
        const dCompanyName = DELIVERY_COMPANIES.find((c) => c.code === dispatchCompany)?.name || '';
        const dReady = !dispatchScanPending && !!dispatchTracking.trim();
        const dItemLabel = dItems.length
          ? `${dItems[0].product_name || dItems[0].name || '상품'}${dItems.length > 1 ? ` 외 ${dItems.length - 1}건` : ''}`
          : null;
        return (
          <ViewportModal className="store-dispatch-backdrop bg-black/60 backdrop-blur-sm animate-modal-backdrop"
            onClick={() => setDispatchModalOrder(null)} onKeyDown={(event) => { if (event.key === 'Escape') setDispatchModalOrder(null); }}>
            <div
              role="dialog" aria-modal="true" aria-label="발송 처리"
              className="store-dispatch-dialog relative w-full sm:max-w-lg flex flex-col rounded-t-3xl sm:rounded-2xl border bg-[var(--card)] shadow-[0_25px_80px_-15px_rgba(0,0,0,0.6)] animate-modal-up overflow-hidden"
              style={{ borderColor: 'var(--border)' }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* 상단 액센트 — 네이버 그린 */}
              <div className="absolute top-0 left-0 right-0 h-1.5 pointer-events-none"
                style={{ background: 'linear-gradient(90deg, #03c75a 0%, #22c55e 55%, #03c75a 100%)' }} />

              {/* 헤더 */}
              <div className="shrink-0 px-5 pt-6 pb-4 border-b flex items-start gap-3.5"
                style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, #03c75a 9%, var(--card)) 0%, var(--card) 70%)' }}>
                <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 shadow-md"
                  style={{ background: 'linear-gradient(135deg, #03c75a, #16a34a)', color: 'white' }}>
                  <Truck className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-lg font-bold leading-tight" style={{ color: 'var(--foreground)' }}>발송 처리</h3>
                  <p className="text-xs mt-0.5 font-semibold" style={{ color: '#03c75a' }}>네이버 스마트스토어 연동</p>
                </div>
                <button onClick={() => setDispatchModalOrder(null)}
                  className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[var(--background)]"
                  aria-label="닫기">
                  <X className="w-4 h-4 opacity-60" />
                </button>
              </div>

              {/* 본문 */}
              <div className="px-5 py-4 overflow-y-auto flex-1 space-y-4" style={{ minHeight: 0 }}>
                {/* 어떤 주문을 보내는지 — 잘못된 주문에 송장 박는 사고 방지 */}
                <div className="rounded-xl border px-4 py-3" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                  <div className="flex items-baseline justify-between gap-3 mb-1">
                    {/* 발송은 받는사람 기준 — buyer_name 대신 수령인, 다르면 🎁 + 구매자 병기 */}
                    {(() => {
                      const recv = getReceiverName(dOrder, itemsByOrder[dOrder.id] || []);
                      const buyer = dOrder.buyer_name || '-';
                      const diff = recv && recv !== buyer;
                      return (
                        <span className="font-bold text-base break-keep leading-snug min-w-0" style={{ color: 'var(--foreground)' }}>
                          {diff && <span className="mr-0.5">🎁</span>}
                          {recv || buyer}
                          {diff && <span className="ml-1.5 text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>· 주문 {buyer}</span>}
                        </span>
                      );
                    })()}
                    <span className="font-extrabold text-base tabular-nums flex-shrink-0" style={{ color: 'var(--primary)' }}>
                      {fmtPayment(orderPaymentTotal(dOrder, itemsByOrder[dOrder.id] || []))}
                    </span>
                  </div>
                  {dItemLabel && (
                    <div className="text-xs truncate mb-1" style={{ color: 'var(--muted-foreground)' }}>{dItemLabel}</div>
                  )}
                  <div className="text-[11px] font-mono truncate" style={{ color: 'var(--muted-foreground)' }}>
                    #{dOrder.provider_order_id}
                  </div>
                </div>

                {/* 방문수령으로 들어온 주문을 택배로 돌리는 경우 — 실수로 누른 게 아닌지 알려준다 */}
                {dVisit && (
                  <div className="rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs leading-relaxed"
                    style={{ background: 'color-mix(in srgb, #f59e0b 12%, var(--card))', color: '#b45309', border: '1px solid color-mix(in srgb, #f59e0b 42%, transparent)' }}>
                    <Store className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    <span>원래 <b>방문수령</b>으로 들어온 주문입니다. 택배로 보내시려면 그대로 진행하시고,
                      매장에서 찾아가셨다면 창을 닫고 <b>방문수령</b> 버튼을 쓰세요.</span>
                  </div>
                )}

                {/* 택배사 — 자주 쓰는 두 곳은 한 번에, 나머지는 목록에서 */}
                <div>
                  <label className="block text-[11px] font-bold tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>택배사</label>
                  <div className="flex gap-2 mb-2">
                    {DELIVERY_COMPANIES.slice(0, 2).map((c) => {
                      const on = dispatchCompany === c.code;
                      return (
                        <button key={c.code} type="button" onClick={() => setDispatchCompany(c.code)}
                          className="flex-1 py-2.5 rounded-xl text-sm font-bold border transition-all active:scale-[0.98]"
                          style={on
                            ? { background: 'color-mix(in srgb, #03c75a 16%, var(--card))', borderColor: '#03c75a', color: '#03c75a', boxShadow: '0 0 0 3px color-mix(in srgb, #03c75a 14%, transparent)' }
                            : { background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                  <select value={dispatchCompany} onChange={(e) => setDispatchCompany(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border text-sm font-semibold outline-none focus:ring-2 focus:ring-[#03c75a]/35"
                    style={{ background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                    {DELIVERY_COMPANIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                </div>

                {/* 송장번호 — 이 모달의 주 작업. 크게, 숫자 읽기 쉽게. */}
                <div>
                  <label className="block text-[11px] font-bold tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>송장번호</label>
                  <input type="text" inputMode="numeric"
                    value={dispatchTracking}
                    onChange={(e) => setDispatchTracking(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229 && dReady) submitDispatch(); }}
                    placeholder="1234-5678-9012"
                    className="w-full px-4 py-3.5 rounded-xl border text-lg font-mono tracking-wide outline-none focus:ring-2 focus:ring-[#03c75a]/35 transition-shadow"
                    style={{
                      background: 'var(--background)', color: 'var(--foreground)',
                      borderColor: dReady ? '#03c75a' : 'var(--border)',
                      boxShadow: dReady ? '0 0 0 3px color-mix(in srgb, #03c75a 14%, transparent)' : 'none',
                    }} />
                  <div className="flex items-center justify-between gap-2 mt-2 min-h-[22px]">
                    <span className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                      복사해서 붙여넣으셔도 됩니다 · Enter로 바로 등록
                    </span>
                    {dReady && (
                      <a href={trackingUrl(dCompanyName, dispatchTracking.trim())}
                        target="_blank" rel="noopener noreferrer"
                        className="px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center gap-1 transition-opacity hover:opacity-80"
                        style={{ background: 'color-mix(in srgb, #3b82f6 15%, transparent)', color: '#3b82f6' }} title="배송조회">
                        <Search className="w-3 h-3" /> 배송조회
                      </a>
                    )}
                  </div>
                </div>

                <LogenScanControl
                  key={dOrder.id}
                  onPendingChange={setDispatchScanPending}
                  onAttach={(number) => {
                    setDispatchCompany(DEFAULT_COURIER_CODE);
                    setDispatchTracking(number);
                    return true;
                  }}
                />

                {/* 연동 안내 */}
                <div className="rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs leading-relaxed"
                  style={{ background: 'color-mix(in srgb, #03c75a 10%, var(--card))', color: 'var(--foreground)', border: '1px solid color-mix(in srgb, #03c75a 32%, transparent)' }}>
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 mt-1.5 animate-pulse" style={{ background: '#03c75a' }} />
                  <span style={{ color: 'var(--muted-foreground)' }}>
                    매장 PC에서 네이버로 발송 요청을 보냅니다. <b style={{ color: '#03c75a' }}>성공 확인 후</b> 배지가 자동으로 바뀝니다.
                    발주확인이 안 된 주문이면 발주확인까지 함께 처리됩니다.
                  </span>
                </div>
              </div>

              {/* 푸터 */}
              <div className="px-5 py-4 border-t flex gap-2.5 flex-shrink-0"
                style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <button onClick={() => setDispatchModalOrder(null)}
                  className="px-5 py-3 rounded-xl font-semibold text-sm border transition-colors hover:bg-[var(--background)]"
                  style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                  취소
                </button>
                <button onClick={submitDispatch} disabled={!dReady}
                  className="flex-1 py-3 rounded-xl font-bold text-sm text-white inline-flex items-center justify-center gap-1.5 transition-all enabled:hover:brightness-105 enabled:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ background: 'linear-gradient(90deg, #03c75a, #16a34a)', boxShadow: dReady ? '0 6px 18px -6px rgba(3,199,90,0.65)' : 'none' }}>
                  <Check className="w-4 h-4" />
                  {dispatchScanPending ? '사진 인식 결과를 확인하세요' : dReady ? '네이버 발송 등록' : '송장번호를 입력하세요'}
                </button>
              </div>
            </div>
          </ViewportModal>
        );
      })()}

      {/* 🏬 방문수령 처리 확인 모달 (송장 불필요) — 발송 모달과 같은 톤, 색만 앰버 */}
      {visitReceiptOrder && (() => {
        const vItems = itemsByOrder[visitReceiptOrder.id] || [];
        const vLabel = vItems.length
          ? `${vItems[0].product_name || vItems[0].name || '상품'}${vItems.length > 1 ? ` 외 ${vItems.length - 1}건` : ''}`
          : null;
        return (
          <ViewportModal className="store-dispatch-backdrop bg-black/60 backdrop-blur-sm animate-modal-backdrop"
            onClick={() => setVisitReceiptOrder(null)}>
            <div
              role="dialog" aria-modal="true" aria-label="방문수령 처리"
              className="store-dispatch-dialog relative w-full sm:max-w-lg flex flex-col rounded-t-3xl sm:rounded-2xl border bg-[var(--card)] shadow-[0_25px_80px_-15px_rgba(0,0,0,0.6)] animate-modal-up overflow-hidden"
              style={{ borderColor: 'var(--border)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="absolute top-0 left-0 right-0 h-1.5 pointer-events-none"
                style={{ background: 'linear-gradient(90deg, #d97706 0%, #f59e0b 55%, #d97706 100%)' }} />

              <div className="shrink-0 px-5 pt-6 pb-4 border-b flex items-start gap-3.5"
                style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, #f59e0b 10%, var(--card)) 0%, var(--card) 70%)' }}>
                <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 shadow-md"
                  style={{ background: 'linear-gradient(135deg, #f59e0b, #d97706)', color: 'white' }}>
                  <Store className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-lg font-bold leading-tight" style={{ color: 'var(--foreground)' }}>방문수령 처리</h3>
                  <p className="text-xs mt-0.5 font-semibold" style={{ color: '#b45309' }}>송장 없이 네이버 발송처리</p>
                </div>
                <button onClick={() => setVisitReceiptOrder(null)}
                  className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[var(--background)]"
                  aria-label="닫기">
                  <X className="w-4 h-4 opacity-60" />
                </button>
              </div>

              <div className="px-5 py-4 overflow-y-auto flex-1 space-y-4" style={{ minHeight: 0 }}>
                <div className="rounded-xl border px-4 py-3" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                  <div className="flex items-baseline justify-between gap-3 mb-1">
                    <span className="font-bold text-base truncate" style={{ color: 'var(--foreground)' }}>{visitReceiptOrder.buyer_name || '-'}</span>
                    <span className="font-extrabold text-base tabular-nums flex-shrink-0" style={{ color: 'var(--primary)' }}>
                      {fmtPayment(orderPaymentTotal(visitReceiptOrder, itemsByOrder[visitReceiptOrder.id] || []))}
                    </span>
                  </div>
                  {vLabel && <div className="text-xs truncate mb-1" style={{ color: 'var(--muted-foreground)' }}>{vLabel}</div>}
                  <div className="text-[11px] font-mono truncate" style={{ color: 'var(--muted-foreground)' }}>
                    #{visitReceiptOrder.provider_order_id}
                  </div>
                </div>

                <div className="rounded-xl px-4 py-3 text-xs leading-relaxed"
                  style={{ background: 'color-mix(in srgb, #f59e0b 11%, var(--card))', color: 'var(--muted-foreground)', border: '1px solid color-mix(in srgb, #f59e0b 38%, transparent)' }}>
                  <b style={{ color: '#b45309' }}>송장번호 없이</b> 네이버에 방문수령 발송처리로 전송됩니다.
                  매장 PC가 순차적으로 자동 연동하고, 발주확인이 안 된 주문이면 발주확인까지 함께 처리됩니다.
                </div>

                <div className="rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs leading-relaxed"
                  style={{ background: 'color-mix(in srgb, var(--destructive) 9%, var(--card))', border: '1px solid color-mix(in srgb, var(--destructive) 32%, transparent)' }}>
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: 'var(--destructive)' }} />
                  <span style={{ color: 'var(--muted-foreground)' }}>
                    네이버에 <b style={{ color: 'var(--destructive)' }}>실제로 반영</b>됩니다. 손님이 매장에서 물건을 받아 가신 게 맞을 때만 눌러주세요.
                  </span>
                </div>
              </div>

              <div className="px-5 py-4 border-t flex gap-2.5 flex-shrink-0"
                style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <button onClick={() => setVisitReceiptOrder(null)}
                  className="px-5 py-3 rounded-xl font-semibold text-sm border transition-colors hover:bg-[var(--background)]"
                  style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                  취소
                </button>
                <button onClick={submitVisitReceipt}
                  className="flex-1 py-3 rounded-xl font-bold text-sm text-white inline-flex items-center justify-center gap-1.5 transition-all hover:brightness-105 active:scale-[0.98]"
                  style={{ background: 'linear-gradient(90deg, #f59e0b, #d97706)', boxShadow: '0 6px 18px -6px rgba(217,119,6,0.65)' }}>
                  <Check className="w-4 h-4" />방문수령 처리
                </button>
              </div>
            </div>
          </ViewportModal>
        );
      })()}

      {/* 일괄 발송처리 모달 (Task #109) */}
      {bulkDispatchOpen && (() => {
        const eligible = filtered.filter((o) => selectedOrderIds.has(o.id) && isStoreAwaitingDispatch(o, itemsByOrder[o.id] || []));
        const readyCount = eligible.filter((o) => (bulkTrackingMap[o.id] || '').trim().length > 0).length;
        const scanOrders = eligible.filter(canScanDispatch).map((order) => ({
          id: String(order.id),
          label: `${getReceiverName(order, itemsByOrder[order.id] || []) || order.buyer_name || '수령인 미등록'} · #${order.provider_order_id}`,
          tracking: bulkTrackingMap[order.id],
        }));
        const attachBulkScan = (number, orderId) => {
          const target = scanOrders.find((order) => order.id === orderId);
          if (!target || target.tracking?.trim() || Object.values(bulkTrackingMap).some((value) => normalizeLogenTracking(value) === number)) return false;
          setBulkTrackingMap((current) => ({ ...current, [orderId]: number }));
          setBulkCompanyMap((current) => ({ ...current, [orderId]: DEFAULT_COURIER_CODE }));
          return true;
        };
        const closeBulkDispatch = () => { if (!bulkDispatchLock.current) setBulkDispatchOpen(false); };
        return (
          <ViewportModal className="store-dispatch-backdrop bg-black/60 backdrop-blur-sm animate-modal-backdrop"
            onClick={closeBulkDispatch}
            onKeyDown={(event) => { if (event.key === 'Escape') closeBulkDispatch(); }}>
            <div
              role="dialog" aria-modal="true" aria-label="일괄 발송 처리"
              className="store-dispatch-dialog relative w-full sm:max-w-2xl flex flex-col rounded-t-3xl sm:rounded-2xl border bg-[var(--card)] shadow-[0_25px_80px_-15px_rgba(0,0,0,0.6)] animate-modal-up overflow-hidden"
              style={{ borderColor: 'var(--border)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="absolute top-0 left-0 right-0 h-1.5 pointer-events-none"
                style={{ background: 'linear-gradient(90deg, #03c75a 0%, #22c55e 55%, #03c75a 100%)' }} />

              {/* 헤더 — 몇 건 중 몇 건이 준비됐는지를 제목 옆에 상시 노출 */}
              <div className="shrink-0 px-5 pt-6 pb-4 border-b flex items-start gap-3.5 flex-shrink-0"
                style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, #03c75a 9%, var(--card)) 0%, var(--card) 70%)' }}>
                <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 shadow-md"
                  style={{ background: 'linear-gradient(135deg, #03c75a, #16a34a)', color: 'white' }}>
                  <Truck className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-lg font-bold leading-tight" style={{ color: 'var(--foreground)' }}>일괄 발송 처리</h3>
                  <p className="text-xs mt-0.5 font-semibold" style={{ color: '#03c75a' }}>
                    선택 {eligible.length}건 · 송장 입력 {readyCount}건
                  </p>
                </div>
                <button onClick={closeBulkDispatch} disabled={bulkDispatching}
                  className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[var(--background)]"
                  aria-label="닫기">
                  <X className="w-4 h-4 opacity-60" />
                </button>
              </div>

              {/* 기본 택배사 일괄 지정 */}
              <div className="px-5 py-3.5 border-b flex-shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--background)' }}>
                <div className="text-[11px] font-bold tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>
                  기본 택배사 — 전체 적용 후 주문별로 다시 바꿀 수 있습니다
                </div>
                <div className="flex gap-2">
                  <select value={bulkDispatchCompany} disabled={bulkDispatching} onChange={(e) => setBulkDispatchCompany(e.target.value)}
                    className="flex-1 px-3.5 py-2.5 rounded-xl border text-sm font-semibold outline-none focus:ring-2 focus:ring-[#03c75a]/35"
                    style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                    {DELIVERY_COMPANIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                  </select>
                  <button
                    disabled={bulkDispatching}
                    onClick={() => setBulkCompanyMap(() => {
                      const next = {};
                      eligible.forEach((o) => { next[o.id] = bulkDispatchCompany; });
                      return next;
                    })}
                    className="px-4 py-2.5 rounded-xl text-sm font-bold whitespace-nowrap flex-shrink-0 transition-all active:scale-[0.98]"
                    style={{ background: 'color-mix(in srgb, #03c75a 15%, var(--card))', color: '#03c75a', border: '1px solid color-mix(in srgb, #03c75a 40%, transparent)' }}
                    title="선택한 택배사를 아래 모든 주문에 적용">
                    전체 적용
                  </button>
                </div>
              </div>

              {/* 주문별 입력 — 입력된 행은 좌측 그린 띠로 완료 표시 */}
              <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-2.5" style={{ minHeight: 0 }}>
                {(scanOrders.length > 0 || bulkPhotoShortcut) && <LogenScanControl
                  orders={scanOrders}
                  initiallyOpen={bulkPhotoShortcut}
                  onAttach={attachBulkScan}
                  onPendingChange={setBulkScanPending}
                  disabled={bulkDispatching}
                />}
                {eligible.map((o) => {
                  const filled = (bulkTrackingMap[o.id] || '').trim().length > 0;
                  return (
                    <div key={o.id} className="flex rounded-xl border overflow-hidden transition-colors"
                      style={{
                        borderColor: filled ? 'color-mix(in srgb, #03c75a 45%, transparent)' : 'var(--border)',
                        background: filled ? 'color-mix(in srgb, #03c75a 6%, var(--card))' : 'var(--card)',
                      }}>
                      <div className="w-1 flex-shrink-0 transition-colors" style={{ background: filled ? '#03c75a' : 'var(--border)' }} />
                      <div className="flex-1 min-w-0 px-3.5 py-3 space-y-2">
                        <div className="flex items-baseline justify-between gap-3 min-w-0">
                          {/* 🚨 발송은 '받는사람' 기준 — buyer_name(입금자) 대신 수령인 표시.
                              구매자와 다르면(선물/대리주문) 🎁 표시 + 구매자 병기해 헷갈리지 않게. */}
                          {(() => {
                            const recv = getReceiverName(o, itemsByOrder[o.id] || []);
                            const buyer = o.buyer_name || '구매자';
                            const diff = recv && recv !== buyer;
                            return (
                              <span className="text-sm font-bold break-keep leading-snug min-w-0" style={{ color: 'var(--foreground)' }}>
                                {diff && <span className="mr-0.5">🎁</span>}
                                {recv || buyer}
                                {diff && <span className="ml-1.5 text-[11px] font-medium" style={{ color: 'var(--muted-foreground)' }}>· 주문 {buyer}</span>}
                              </span>
                            );
                          })()}
                          <span className="text-sm font-extrabold tabular-nums flex-shrink-0" style={{ color: 'var(--primary)' }}>{fmtPayment(orderPaymentTotal(o, itemsByOrder[o.id] || []))}</span>
                        </div>
                        <div className="text-[11px] font-mono truncate" style={{ color: 'var(--muted-foreground)' }}>#{o.provider_order_id}</div>
                        <div className="flex gap-2">
                          {/* 주문별 개별 택배사 (네이버처럼) */}
                          <select
                            value={bulkCompanyMap[o.id] || bulkDispatchCompany}
                            disabled={bulkDispatching}
                            onChange={(e) => setBulkCompanyMap((prev) => ({ ...prev, [o.id]: e.target.value }))}
                            className="w-28 flex-shrink-0 px-2.5 py-2 rounded-lg border text-xs font-semibold outline-none focus:ring-2 focus:ring-[#03c75a]/35"
                            style={{ background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                            title="이 주문의 택배사">
                            {DELIVERY_COMPANIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                          </select>
                          <input
                            type="text"
                            inputMode="numeric"
                            placeholder="송장번호"
                            value={bulkTrackingMap[o.id] || ''}
                            disabled={bulkDispatching}
                            onChange={(e) => setBulkTrackingMap((prev) => ({ ...prev, [o.id]: e.target.value }))}
                            className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-sm font-mono tracking-wide outline-none focus:ring-2 focus:ring-[#03c75a]/35"
                            style={{
                              background: 'var(--background)', color: 'var(--foreground)',
                              borderColor: filled ? '#03c75a' : 'var(--border)',
                            }}
                          />
                          {filled && (
                            <a href={trackingUrl(DELIVERY_COMPANIES.find((c) => c.code === (bulkCompanyMap[o.id] || bulkDispatchCompany))?.name, bulkTrackingMap[o.id].trim())}
                              target="_blank" rel="noopener noreferrer"
                              className="flex-shrink-0 px-2.5 py-2 rounded-lg text-xs font-bold inline-flex items-center transition-opacity hover:opacity-80"
                              style={{ background: 'color-mix(in srgb, #3b82f6 15%, transparent)', color: '#3b82f6' }} title="배송조회">
                              <Search className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 푸터 */}
              <div className="px-5 py-4 border-t flex-shrink-0 space-y-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <div className="rounded-xl px-3.5 py-2.5 flex items-start gap-2.5 text-xs leading-relaxed"
                  style={{ background: 'color-mix(in srgb, #03c75a 10%, var(--card))', border: '1px solid color-mix(in srgb, #03c75a 32%, transparent)' }}>
                  <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 mt-1.5 animate-pulse" style={{ background: '#03c75a' }} />
                  <span style={{ color: 'var(--muted-foreground)' }}>
                    송장을 넣은 <b style={{ color: '#03c75a' }}>{readyCount}건</b>만 네이버로 전송됩니다. 처리 결과는 자동으로 갱신됩니다.
                    발주확인이 안 된 주문은 발주확인까지 함께 처리됩니다.
                  </span>
                </div>
                <div className="flex gap-2.5">
                  <button onClick={closeBulkDispatch} disabled={bulkDispatching}
                    className="px-5 py-3 rounded-xl font-semibold text-sm border transition-colors hover:bg-[var(--background)]"
                    style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                    취소
                  </button>
                  <button onClick={submitBulkDispatch} disabled={readyCount === 0 || bulkScanPending || bulkDispatching}
                    className="flex-1 py-3 rounded-xl font-bold text-sm text-white inline-flex items-center justify-center gap-1.5 transition-all enabled:hover:brightness-105 enabled:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ background: 'linear-gradient(90deg, #03c75a, #16a34a)', boxShadow: readyCount > 0 ? '0 6px 18px -6px rgba(3,199,90,0.65)' : 'none' }}>
                    <Check className="w-4 h-4" />
                    {bulkDispatching ? '발송 등록 중…' : bulkScanPending ? '사진 인식 중…' : readyCount > 0 ? `네이버 ${readyCount}건 발송` : '송장번호를 입력하세요'}
                  </button>
                </div>
              </div>
            </div>
          </ViewportModal>
        );
      })()}

      {/* 주문 취소 모달 (C1 fix: window.prompt → 모달 UI) */}
      {cancelModalOrder && (
        <ViewportModal className="store-dispatch-backdrop bg-black/60 backdrop-blur-sm animate-modal-backdrop"
          onClick={() => !cancelSubmitting && setCancelModalOrder(null)}>
          <div
            role="dialog" aria-modal="true" aria-label="주문 취소 표시"
            className="store-dispatch-dialog relative w-full sm:max-w-lg flex flex-col rounded-t-3xl sm:rounded-2xl border bg-[var(--card)] shadow-[0_25px_80px_-15px_rgba(0,0,0,0.6)] animate-modal-up overflow-hidden"
            style={{ borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="absolute top-0 left-0 right-0 h-1.5 pointer-events-none"
              style={{ background: 'linear-gradient(90deg, #ff4d6d 0%, #f97316 55%, #ff4d6d 100%)' }} />

            <div className="px-5 pt-6 pb-4 border-b flex items-start gap-3.5 flex-shrink-0"
              style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, #ff4d6d 10%, var(--card)) 0%, var(--card) 70%)' }}>
              <div className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 shadow-md"
                style={{ background: 'linear-gradient(135deg, #ff4d6d, #e11d48)', color: 'white' }}>
                <Ban className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-lg font-bold leading-tight" style={{ color: 'var(--foreground)' }}>주문 취소 표시</h3>
                <p className="text-xs mt-0.5 font-semibold" style={{ color: '#e11d48' }}>내 화면에서만 · 네이버 미반영</p>
              </div>
              <button onClick={() => !cancelSubmitting && setCancelModalOrder(null)} disabled={cancelSubmitting}
                className="w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 transition-colors hover:bg-[var(--background)] disabled:opacity-40"
                aria-label="닫기">
                <X className="w-4 h-4 opacity-60" />
              </button>
            </div>

            <div className="px-5 py-4 overflow-y-auto flex-1 space-y-4" style={{ minHeight: 0 }}>
              {/* 주문 요약 */}
              <div className="rounded-xl border px-4 py-3" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                <div className="flex items-baseline justify-between gap-3 mb-1">
                  <span className="font-bold text-base truncate" style={{ color: 'var(--foreground)' }}>{cancelModalOrder.buyer_name || '구매자'}</span>
                  <span className="font-extrabold text-base tabular-nums flex-shrink-0" style={{ color: 'var(--primary)' }}>
                    {fmtPayment(orderPaymentTotal(cancelModalOrder, itemsByOrder[cancelModalOrder.id] || []))}
                  </span>
                </div>
                <div className="text-[11px] font-mono truncate" style={{ color: 'var(--muted-foreground)' }}>#{cancelModalOrder.provider_order_id}</div>
              </div>

              {/* ⚠️ 실제 네이버 취소가 아님을 명확히 — 판매자센터 안내 */}
              <div className="rounded-xl px-4 py-3 text-xs leading-relaxed"
                style={{ background: 'color-mix(in srgb, #f59e0b 12%, var(--card))', border: '1px solid color-mix(in srgb, #f59e0b 42%, transparent)' }}>
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: '#b45309' }} />
                  <span style={{ color: 'var(--muted-foreground)' }}>
                    <b style={{ color: '#b45309' }}>네이버 실제 취소가 아닙니다.</b> 이 작업은 내 화면 목록에만 「취소됨」으로 표시합니다.
                    실제 주문 취소는 판매자센터에서 직접 처리하세요.
                  </span>
                </div>
                <a href="https://sell.smartstore.naver.com/" target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
                  className="mt-2.5 ml-6.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold text-[11px] transition-opacity hover:opacity-85"
                  style={{ background: 'color-mix(in srgb, #03c75a 16%, transparent)', color: '#03c75a', border: '1px solid color-mix(in srgb, #03c75a 40%, transparent)' }}>
                  <ExternalLink className="w-3 h-3" /> 네이버 판매자센터에서 취소하기
                </a>
              </div>

              {/* 취소 사유 */}
              <div>
                <label className="block text-[11px] font-bold tracking-wider mb-2" style={{ color: 'var(--muted-foreground)' }}>
                  취소 사유 — 아래에서 고르거나 직접 쓰세요
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 mb-2.5">
                  {CANCEL_PRESETS.map((p) => {
                    const on = cancelReason === p;
                    return (
                      <button key={p} onClick={() => setCancelReason(p)}
                        className="text-xs px-2.5 py-2 rounded-xl border font-semibold transition-all active:scale-[0.98]"
                        style={on
                          ? { background: 'color-mix(in srgb, #ff4d6d 15%, var(--card))', borderColor: '#ff4d6d', color: '#e11d48', boxShadow: '0 0 0 3px color-mix(in srgb, #ff4d6d 13%, transparent)' }
                          : { background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
                        {p}
                      </button>
                    );
                  })}
                </div>
                <textarea
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  maxLength={200}
                  rows={2}
                  placeholder="취소 사유 (200자 이내, 직접 수정 가능)"
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm resize-none outline-none focus:ring-2 focus:ring-[#ff4d6d]/30"
                  style={{ background: 'var(--background)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                />
                <div className="text-[10px] text-right mt-1 tabular-nums" style={{ color: 'var(--muted-foreground)' }}>{cancelReason.length} / 200</div>
              </div>
            </div>

            <div className="px-5 py-4 border-t flex gap-2.5 flex-shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
              <button onClick={() => setCancelModalOrder(null)} disabled={cancelSubmitting}
                className="px-5 py-3 rounded-xl font-semibold text-sm border transition-colors hover:bg-[var(--background)] disabled:opacity-40"
                style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                닫기
              </button>
              <button onClick={submitCancelOrder} disabled={!cancelReason.trim() || cancelSubmitting}
                className="flex-1 py-3 rounded-xl font-bold text-sm text-white inline-flex items-center justify-center gap-1.5 transition-all enabled:hover:brightness-105 enabled:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                style={{ background: 'linear-gradient(90deg, #ff4d6d, #e11d48)', boxShadow: cancelReason.trim() && !cancelSubmitting ? '0 6px 18px -6px rgba(225,29,72,0.6)' : 'none' }}>
                <Ban className="w-4 h-4" />
                {cancelSubmitting ? '처리 중...' : cancelReason.trim() ? '화면에 취소 표시' : '취소 사유를 입력하세요'}
              </button>
            </div>
          </div>
        </ViewportModal>
      )}

      {/* 내부주문 전환 — 네이버 발주확인 동반 여부 선택 모달 (2026-06-15) */}
      {convertModalOrder && (
        <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-modal-backdrop" onClick={() => !convertSubmitting && setConvertModalOrder(null)}>
          <div className="motion-modal-panel rounded-2xl w-full max-w-md border shadow-2xl overflow-y-auto overscroll-contain animate-modal-up" style={{ background: 'var(--card)', borderColor: 'var(--border)', maxHeight: 'calc(100dvh - 1.5rem)' }} onClick={(e) => e.stopPropagation()}>
            {/* 헤더 — 아이콘 칩 + 제목/부제 */}
            <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b" style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, var(--primary) 10%, var(--card)), var(--card))' }}>
              <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'color-mix(in srgb, var(--primary) 16%, transparent)', color: 'var(--primary)' }}>
                <ArrowRight className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-lg font-bold leading-tight">내부주문으로 전환</h3>
                <p className="text-[12px] opacity-60 mt-0.5">네이버 발주확인을 함께 보낼지 선택하세요</p>
              </div>
              <button onClick={() => !convertSubmitting && setConvertModalOrder(null)} disabled={convertSubmitting}
                className="w-8 h-8 -mr-1 -mt-1 rounded-lg flex items-center justify-center hover:bg-[var(--muted)] transition-colors disabled:opacity-40">
                <X className="w-4 h-4 opacity-60" />
              </button>
            </div>

            <div className="p-5">
              {/* 주문 정보 */}
              <div className="text-[13px] mb-3 p-3 rounded-xl border space-y-1" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
                <div className="flex justify-between gap-2"><span className="opacity-55">구매자</span> <span className="font-bold">{convertModalOrder.buyer_name || '구매자'}</span></div>
                <div className="flex justify-between gap-2"><span className="opacity-55">주문번호</span> <span className="font-semibold tabular-nums">#{convertModalOrder.provider_order_id}</span></div>
              </div>
              {/* 안내 */}
              <div className="mb-4 p-3 rounded-xl border text-[12px] leading-relaxed flex gap-2" style={{ background: 'rgba(167,139,250,0.1)', borderColor: 'rgba(167,139,250,0.4)' }}>
                <ClipboardCheck className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: '#7c5cf5' }} />
                <div>
                  이 주문은 <b>아직 네이버 발주확인 전</b>입니다. 전환하면서 <b>네이버에도 발주확인을 보낼까요?</b>
                  <div className="opacity-70 mt-1">보내면 매장 PC가 자동 처리 후 상태 갱신합니다. 나중에 [발주확인] 버튼으로도 가능해요.</div>
                </div>
              </div>
              {/* 선택 버튼 */}
              <div className="flex flex-col gap-2">
                <button onClick={() => doConvertChoice(true)} disabled={convertSubmitting}
                  className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border transition-all duration-150 hover:-translate-y-px hover:shadow-md hover:brightness-[1.03] active:translate-y-0 active:shadow-none disabled:opacity-40 disabled:hover:translate-y-0"
                  style={{ background: 'var(--primary)', color: '#fff', borderColor: 'transparent', boxShadow: '0 1px 2px rgba(0,0,0,0.12)' }}>
                  <ClipboardCheck className="w-4 h-4" />{convertSubmitting ? '처리 중…' : '전환 + 네이버 발주확인 보내기'}
                </button>
                <button onClick={() => doConvertChoice(false)} disabled={convertSubmitting}
                  className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border-2 transition-all duration-150 hover:-translate-y-px hover:shadow-sm active:translate-y-0 disabled:opacity-40 disabled:hover:translate-y-0"
                  style={{ borderColor: 'var(--primary)', color: 'var(--primary)', background: 'color-mix(in srgb, var(--primary) 6%, transparent)' }}>
                  <ArrowRight className="w-4 h-4" />전환만 (발주확인 안 보냄)
                </button>
                <button onClick={() => setConvertModalOrder(null)} disabled={convertSubmitting}
                  className="w-full py-2 rounded-lg text-sm opacity-60 hover:opacity-100 transition-opacity disabled:opacity-40">
                  취소
                </button>
              </div>
            </div>
          </div>
        </MotionBackdrop>
      )}

      {/* 일괄 내부주문 전환 — 발주확인 동반 여부 선택 모달 */}
      {bulkConvertOpen && (() => {
        const targets = bulkConvertTargets();
        return (
          <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-modal-backdrop" onClick={() => setBulkConvertOpen(false)}>
            <div className="motion-modal-panel rounded-2xl w-full max-w-md border shadow-2xl overflow-y-auto overscroll-contain animate-modal-up" style={{ background: 'var(--card)', borderColor: 'var(--border)', maxHeight: 'calc(100dvh - 1.5rem)' }} onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b" style={{ borderColor: 'var(--border)', background: 'linear-gradient(135deg, color-mix(in srgb, var(--primary) 10%, var(--card)), var(--card))' }}>
                <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'color-mix(in srgb, var(--primary) 16%, transparent)', color: 'var(--primary)' }}>
                  <ArrowRight className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-bold leading-tight">일괄 내부주문 전환</h3>
                  <p className="text-[12px] opacity-60 mt-0.5">선택한 <b style={{ color: 'var(--primary)' }}>{targets.length}건</b>을 내부주문으로 전환합니다</p>
                </div>
                <button onClick={() => setBulkConvertOpen(false)} className="w-8 h-8 -mr-1 -mt-1 rounded-lg flex items-center justify-center hover:bg-[var(--muted)] transition-colors">
                  <X className="w-4 h-4 opacity-60" />
                </button>
              </div>
              <div className="p-5">
                <div className="mb-4 p-3 rounded-xl border text-[12px] leading-relaxed flex gap-2" style={{ background: 'rgba(167,139,250,0.1)', borderColor: 'rgba(167,139,250,0.4)' }}>
                  <ClipboardCheck className="w-4 h-4 flex-shrink-0 mt-0.5" style={{ color: '#7c5cf5' }} />
                  <div>네이버에도 <b>발주확인</b>을 함께 보낼까요? (이미 확인된 주문은 자동 건너뜀)</div>
                </div>
                <div className="flex flex-col gap-2">
                  <button onClick={() => doBulkConvert(true)}
                    className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border transition-all duration-150 hover:-translate-y-px hover:shadow-md active:translate-y-0"
                    style={{ background: 'var(--primary)', color: '#fff', borderColor: 'transparent', boxShadow: '0 1px 2px rgba(0,0,0,0.12)' }}>
                    <ClipboardCheck className="w-4 h-4" />{targets.length}건 전환 + 발주확인 보내기
                  </button>
                  <button onClick={() => doBulkConvert(false)}
                    className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border-2 transition-all duration-150 hover:-translate-y-px hover:shadow-sm active:translate-y-0"
                    style={{ borderColor: 'var(--primary)', color: 'var(--primary)', background: 'color-mix(in srgb, var(--primary) 6%, transparent)' }}>
                    <ArrowRight className="w-4 h-4" />전환만 (발주확인 안 보냄)
                  </button>
                  <button onClick={() => setBulkConvertOpen(false)}
                    className="w-full py-2 rounded-lg text-sm opacity-60 hover:opacity-100 transition-opacity">
                    취소
                  </button>
                </div>
              </div>
            </div>
          </MotionBackdrop>
        );
      })()}

      {/* 구매자 취소요청 승인 확인 모달 — 비가역(환불 확정) */}
      {approveCancelOrder && (
        <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-modal-backdrop" onClick={() => !approveCancelSubmitting && setApproveCancelOrder(null)}>
          <div className="motion-modal-panel rounded-2xl w-full max-w-md border shadow-2xl overflow-y-auto overscroll-contain animate-modal-up" style={{ background: 'var(--card)', borderColor: 'var(--border)', maxHeight: 'calc(100dvh - 1.5rem)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b" style={{ borderColor: 'var(--border)', background: 'rgba(255,77,109,0.08)' }}>
              <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(255,77,109,0.18)', color: '#ff4d6d' }}>
                <Ban className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-lg font-bold leading-tight">취소요청 승인</h3>
                <p className="text-[12px] opacity-60 mt-0.5">{approveCancelOrder.buyer_name} · #{approveCancelOrder.provider_order_id}</p>
              </div>
            </div>
            <div className="p-5">
              <div className="mb-4 p-3 rounded-xl border text-[13px] leading-relaxed" style={{ background: 'rgba(255,77,109,0.08)', borderColor: 'rgba(255,77,109,0.35)' }}>
                현재 매장 연결 프로그램은 <b>취소승인 자동 처리를 지원하지 않습니다.</b> 네이버 판매자센터에서 해당 주문을 확인하고 처리해주세요.<br />
                <span className="opacity-70 text-[12px]">이 버튼은 판매자센터만 엽니다. POS에서 승인 완료나 환불 확정으로 표시하지 않습니다.</span>
              </div>
              <div className="flex flex-col gap-2">
                <button onClick={doApproveCancel} disabled={approveCancelSubmitting}
                  className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border transition-all duration-150 hover:-translate-y-px hover:shadow-md active:translate-y-0 disabled:opacity-50"
                  style={{ background: '#ff4d6d', color: '#fff', borderColor: 'transparent' }}>
                  <ClipboardCheck className="w-4 h-4" />{approveCancelSubmitting ? '등록 중…' : '판매자센터에서 취소 확인'}
                </button>
                <button onClick={() => setApproveCancelOrder(null)} disabled={approveCancelSubmitting}
                  className="w-full py-2 rounded-lg text-sm opacity-60 hover:opacity-100 transition-opacity disabled:opacity-40">
                  닫기
                </button>
              </div>
            </div>
          </div>
        </MotionBackdrop>
      )}

      {/* 🚫 블랙리스트 지정 확인 모달 (전화 우선 매칭 → 거래처 없으면 생성) */}
      {blacklistTarget && (
        <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-modal-backdrop" onClick={() => !blacklisting && setBlacklistTarget(null)}>
          <div className="motion-modal-panel rounded-2xl w-full max-w-md border shadow-2xl overflow-hidden animate-modal-up modal-card-safe" style={{ background: 'var(--card)', borderColor: 'var(--border)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3 px-5 pt-5 pb-4 border-b" style={{ borderColor: 'var(--border)', background: 'rgba(255,77,109,0.08)' }}>
              <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(255,77,109,0.18)', color: '#ff4d6d' }}>
                <Ban className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-lg font-bold leading-tight">블랙리스트 지정</h3>
                <p className="text-[12px] opacity-60 mt-0.5">{blacklistTarget.buyer_name || '구매자'}{blacklistTarget.buyer_phone ? ` · ${blacklistTarget.buyer_phone}` : ''}</p>
              </div>
            </div>
            <div className="p-5">
              <div className="mb-4 p-3 rounded-xl border text-[13px] leading-relaxed" style={{ background: 'rgba(255,77,109,0.08)', borderColor: 'rgba(255,77,109,0.35)' }}>
                이 구매자를 <b style={{ color: '#ff4d6d' }}>블랙리스트</b>로 지정합니다.<br />
                <span className="opacity-70 text-[12px]">
                  {digitsOnly(blacklistTarget.buyer_phone).length >= 8
                    ? '전화번호 기준으로 거래처를 찾아 표시하며, 미등록이면 이 구매자 정보로 거래처를 새로 만들어 지정합니다. 같은 번호로 재주문 시 자동 경고됩니다.'
                    : '⚠️ 이 주문엔 전화번호가 없어 이름으로만 처리됩니다(동명이인 주의). 거래처 관리에서 확인해 주세요.'}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <button onClick={() => doBlacklist(blacklistTarget)} disabled={blacklisting}
                  className="w-full py-3 rounded-xl font-bold inline-flex items-center justify-center gap-2 border transition-all duration-150 hover:-translate-y-px hover:shadow-md active:translate-y-0 disabled:opacity-50"
                  style={{ background: '#ff4d6d', color: '#fff', borderColor: 'transparent' }}>
                  <Ban className="w-4 h-4" />{blacklisting ? '처리 중…' : '블랙리스트 지정'}
                </button>
                <button onClick={() => setBlacklistTarget(null)} disabled={blacklisting}
                  className="w-full py-2 rounded-lg text-sm opacity-60 hover:opacity-100 transition-opacity disabled:opacity-40">
                  닫기
                </button>
              </div>
            </div>
          </div>
        </MotionBackdrop>
      )}
    </div>
  );
}

// 진행 단계 실시간 현황 바 — 5단계 건수 + 클릭 시 해당 단계만 필터 (네이버 관리자 단계별 모니터링 동등).
// 색은 STATUS_LABEL 단계색과 통일: 결제완료=시안 / 발주확인=노랑 / 발송=파랑 / 배송중=보라 / 배송완료=초록.
const STEP_COLORS = ['#22d3ee', '#facc15', '#3b82f6', '#a78bfa', '#22c55e'];
function StageMonitorBar({ counts, canceled, unpaid = 0, statusFilter, onSelect, onSelectCancel, activityMode }) {
  const stageActive = /^s[0-4]$/.test(statusFilter);
  return (
    <div className="rounded-xl border p-3 sm:p-3.5" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
      <div className="flex items-center justify-between mb-2 sm:mb-2.5">
        <div className="text-[11px] sm:text-xs font-bold uppercase tracking-wider opacity-70">진행 단계 현황 · 조회 범위 기준</div>
        {(stageActive || statusFilter === 'exchange' || statusFilter === 'cancel' || statusFilter === 'unpaid') && (
          <button onClick={() => onSelect(null)}
            className="text-[10px] sm:text-xs px-2 py-0.5 rounded-full font-semibold"
            style={{ background: 'rgba(0,212,255,0.14)', color: 'var(--primary)', border: '1px solid var(--border)' }}>
            전체 보기 ✕
          </button>
        )}
      </div>
      {/* 입금대기 — 결제 전이라 퍼널에 들어가지 않는다. 묻히지 않게 퍼널 위에 앰버로 따로 표시 (2026-07-22) */}
      {unpaid > 0 && (
        <button onClick={() => onSelect(statusFilter === 'unpaid' ? null : 'unpaid')}
          title={`입금대기 ${unpaid}건만 보기`}
          className="mb-2 w-full text-left text-xs px-2.5 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 transition-all hover:opacity-90 active:scale-[0.99]"
          style={{
            background: statusFilter === 'unpaid' ? 'rgba(217,119,6,0.22)' : 'rgba(217,119,6,0.10)',
            color: '#b45309',
            border: statusFilter === 'unpaid' ? '2px solid #d97706' : '1px solid rgba(217,119,6,0.35)',
          }}>
          <Clock className="w-3.5 h-3.5" /> 입금대기 {unpaid}건 — 고객 미결제 (진행 단계 밖)
          <span className="ml-auto opacity-80">{statusFilter === 'unpaid' ? '보는 중' : '클릭=따로 보기'}</span>
        </button>
      )}
      <p className="mb-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>{activityMode ? '오늘 접수·작업과 기간 밖 미처리 포함' : '선택 기간의 주문 접수일 기준'} · 클릭하면 해당 단계만 표시</p>
      <div className="grid grid-cols-5 gap-1 sm:gap-2" data-testid="store-stage-monitor">
        {ORDER_STEPS.map((label, i) => {
          const key = `s${i}`;
          const active = statusFilter === key;
          const color = STEP_COLORS[i];
          const val = counts[i] || 0;
          const on = val > 0;
          return (
            <button key={label} onClick={() => onSelect(active ? null : key)} aria-pressed={active}
              title={`${label} ${val}건만 보기`}
              className="rounded-lg px-1 py-2 flex flex-col items-center justify-between transition-all hover:-translate-y-0.5 active:scale-[0.98]"
              style={{
                minHeight: 64,
                background: active ? `color-mix(in srgb, ${color} 16%, var(--background))` : 'var(--background)',
                border: active ? `2px solid ${color}` : '1px solid var(--border)',
                boxShadow: active ? `0 0 0 4px color-mix(in srgb, ${color} 18%, transparent)` : undefined,
              }}>
              <span className="text-[10px] sm:text-xs font-semibold leading-tight text-center whitespace-nowrap"
                style={{ color: on ? color : 'var(--muted-foreground)' }}>{label}</span>
              <span className="text-2xl sm:text-3xl font-extrabold leading-none mt-1"
                style={{ color: on ? color : 'var(--foreground)', opacity: on ? 1 : 0.35 }}>{val}</span>
            </button>
          );
        })}
      </div>
      {canceled > 0 && (
        <button onClick={onSelectCancel}
          className="mt-2 w-full text-left text-xs px-2.5 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 transition-all hover:opacity-90 active:scale-[0.99]"
          style={{ background: statusFilter === 'cancel' ? 'rgba(255,77,109,0.18)' : 'rgba(255,77,109,0.08)', color: '#ff4d6d', border: statusFilter === 'cancel' ? '2px solid #ff4d6d' : '1px solid rgba(255,77,109,0.3)' }}>
          <Ban className="w-3.5 h-3.5" /> 취소·반품·교환 요청 {canceled}건 {statusFilter === 'cancel' ? '— 보는 중' : '(클릭=따로 보기)'}
        </button>
      )}
    </div>
  );
}

// 네이버 raw_payload 추가정보 파싱 — 실수령액(수수료)/주문자·받는사람/주소/유입경로/결제/할인.
// 항목별(productOrder) 값은 합산·첫값, 주문(order) 레벨은 공통. 단건 폴백(order.raw_payload.productOrder)도 처리.
function parseNaverMeta(order, items = []) {
  const ord = order?.raw_payload?.order
    || items.find((i) => i?.raw_payload?.order)?.raw_payload?.order
    || {};
  // 수수료는 결제수수료만이 아니라 전체(결제+매출연동+판매+채널)를 합산해야 실수령액이 정확.
  // 정산예정금액(expectedSettlementAmount)이 있으면 그게 네이버 공식 실수령액 → 우선 사용.
  let commission = 0, prodDiscount = 0, settlement = 0, hasSettlement = false;
  let shipAddr = null, inflow = null, sellerCode = null, shipMemo = null;
  const feeOf = (po) => Number(po.paymentCommission || 0) + Number(po.saleCommission || 0)
    + Number(po.channelCommission || 0) + Number(po.knowledgeShoppingSellingInterlockCommission || 0);
  for (const it of items) {
    const po = it?.raw_payload?.productOrder;
    if (!po) continue;
    commission += feeOf(po);
    if (po.expectedSettlementAmount != null) { settlement += Number(po.expectedSettlementAmount || 0); hasSettlement = true; }
    prodDiscount += Number(po.productDiscountAmount || 0);
    if (!shipAddr && po.shippingAddress) shipAddr = po.shippingAddress;
    if (!inflow && po.inflowPath && po.inflowPath !== 'null') inflow = po.inflowPath;
    if (!sellerCode && po.sellerProductCode) sellerCode = po.sellerProductCode;
    if (!shipMemo && po.shippingMemo) shipMemo = po.shippingMemo;
  }
  const po0 = order?.raw_payload?.productOrder;
  if (po0) {
    if (!commission) commission = feeOf(po0);
    if (!hasSettlement && po0.expectedSettlementAmount != null) { settlement = Number(po0.expectedSettlementAmount || 0); hasSettlement = true; }
    if (!prodDiscount) prodDiscount = Number(po0.productDiscountAmount || 0);
    if (!shipAddr) shipAddr = po0.shippingAddress;
    if (!shipMemo && po0.shippingMemo) shipMemo = po0.shippingMemo;
    if (!inflow && po0.inflowPath && po0.inflowPath !== 'null') inflow = po0.inflowPath;
    if (!sellerCode) sellerCode = po0.sellerProductCode;
  }
  const total = orderPaymentTotal(order, items);
  // 입금자/받는사람 비교 기준을 컴팩트 배지(getReceiverName/buyer_name)와 일치시키기 위해 컬럼 폴백.
  const ordererName = ord.ordererName || order?.buyer_name || null;
  const receiverName = shipAddr?.name || order?.receiver_name || null;
  // 실수령액 = 네이버 정산예정금액(공식) 우선, 없으면 주문금액 − 전체수수료
  const netAmount = hasSettlement ? settlement : (commission > 0 && total !== null ? total - commission : null);
  return {
    commission,
    netAmount,
    ordererName, receiverName,
    diffReceiver: !!(ordererName && receiverName && ordererName !== receiverName),
    receiverTel: shipAddr?.tel1 || null,
    receiverZip: shipAddr?.zipCode || null,
    receiverAddr: shipAddr ? [shipAddr.baseAddress, shipAddr.detailedAddress].filter(Boolean).join(' ') : null,
    inflow, sellerCode,
    shippingMemo: (shipMemo || '').trim() || null,
    paymentMeans: ord.paymentMeans || null,
    device: ord.payLocationType || null,
    discountTotal: Number(ord.orderDiscountAmount || 0) + prodDiscount + Number(ord.naverMileagePaymentAmount || 0),
  };
}

// 네이버 주문 추가정보 블록 (펼침/카드 공용) — 네이버 초록 톤, 실수령액 강조 카드 + 아이콘 행
function NaverOrderMeta({ order, items }) {
  const m = parseNaverMeta(order, items);
  if (m.netAmount == null && !m.ordererName && !m.inflow && !m.receiverName && !m.shippingMemo) return null;
  const Row = ({ icon, label, children }) => (
    <div className="flex items-start justify-between gap-2 py-1 border-t" style={{ borderColor: 'var(--border)' }}>
      <span className="opacity-60 flex-shrink-0 flex items-center gap-1.5"><span className="text-[13px] leading-none">{icon}</span>{label}</span>
      <span className="text-right break-keep font-medium">{children}</span>
    </div>
  );
  return (
    <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'rgba(3,199,90,0.3)' }}>
      <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5"
        style={{ background: 'rgba(3,199,90,0.1)', color: '#03c75a' }}>
        🛍️ 네이버 주문 상세
      </div>
      <div className="p-2.5 text-xs" style={{ background: 'var(--card)' }}>
        {/* 실수령액 강조 */}
        {m.netAmount != null && (
          <div className="flex items-center justify-between rounded-lg px-3 py-2 mb-2"
            style={{ background: 'rgba(3,199,90,0.1)', border: '1px solid rgba(3,199,90,0.25)' }}>
            <div className="flex flex-col leading-tight">
              <span className="text-[11px] font-semibold opacity-80">실수령액</span>
              <span className="text-[10px] opacity-50">네이버 수수료 -{fmtNum(m.commission)}원</span>
            </div>
            <span className="text-lg font-extrabold whitespace-nowrap" style={{ color: '#03c75a' }}>{fmtNum(m.netAmount)}원</span>
          </div>
        )}
        {/* 주문자 ≠ 받는분 경고 */}
        {m.diffReceiver && (
          <div className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 mb-2 text-[11px] leading-snug break-keep"
            style={{ background: 'rgba(255,170,0,0.1)', border: '1px solid rgba(255,170,0,0.3)', color: 'var(--foreground)' }}>
            <span className="flex-shrink-0">👤</span>
            <span><b>{m.ordererName}</b> 주문 → <b>{m.receiverName}</b> 받음 <span className="opacity-50">(주문자≠받는분)</span></span>
          </div>
        )}
        {/* 배송메모(주문자 배송요청사항) — 포장/발송 전 반드시 확인하도록 강조 박스 */}
        {m.shippingMemo && (
          <div className="flex items-start gap-1.5 rounded-lg px-2.5 py-2 mb-2 text-[12px] leading-snug break-keep"
            style={{ background: 'rgba(59,130,246,0.1)', border: '1px solid rgba(59,130,246,0.35)' }}>
            <span className="flex-shrink-0">📝</span>
            <span><span className="font-bold" style={{ color: '#2f7df0' }}>배송메모</span> <span className="font-medium">{m.shippingMemo}</span></span>
          </div>
        )}
        <div>
          {m.receiverAddr && <Row icon="📍" label="받는주소">{m.receiverZip ? `(${m.receiverZip}) ` : ''}{m.receiverAddr}</Row>}
          {m.receiverTel && <Row icon="📞" label="받는분">{m.receiverTel}</Row>}
          {m.inflow && <Row icon="🔍" label="유입">{m.inflow}</Row>}
          {(m.paymentMeans || m.device) && <Row icon="💳" label="결제">{[m.paymentMeans, m.device === 'MOBILE' ? '모바일' : m.device === 'PC' ? 'PC' : null].filter(Boolean).join(' · ')}</Row>}
          {m.discountTotal > 0 && <Row icon="🏷️" label="할인">-{fmtNum(m.discountTotal)}원</Row>}
          {m.sellerCode && <Row icon="🔖" label="판매코드">{m.sellerCode}</Row>}
        </div>
      </div>
    </div>
  );
}

function SummaryPanelButton({ label, open, controls, onClick }) {
  return (
    <button type="button" className="store-summary-tile store-summary-toggle" aria-expanded={open}
      aria-controls={open ? controls : undefined} onClick={onClick}>
      <span>{label}</span><ChevronDown size={15} aria-hidden="true" />
    </button>
  );
}

function KpiCard({ label, value, accent, small, onClick, hint }) {
  return (
    <button type="button" onClick={onClick} title={hint} className="store-summary-tile"
      style={{ '--store-tile-accent': accent }}>
      <span>{label}</span><strong className={small ? 'store-summary-money' : undefined}>{value}</strong>
    </button>
  );
}

function NaverStatBox({ icon, label, value, accent, alert, onClick, hint, active }) {
  return (
    <button type="button" onClick={onClick} title={hint} aria-pressed={active}
      className="store-summary-tile store-summary-detail-tile"
      style={{ '--store-tile-accent': alert ? 'var(--destructive)' : accent }}>
      <span><span aria-hidden="true">{icon} </span>{label}</span><strong>{value}</strong>
    </button>
  );
}
