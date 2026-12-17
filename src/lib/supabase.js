import { fetchStoreMonitorOrders, fetchStoreDispatchStates, fetchStoreHistory } from './storeMonitorData.js';
import { summarizeStoreSync } from './storeSyncHealth.js';
import { storeSalesOrdersUrl } from './storeSales.js';
import { positiveMoney, paymentRows } from './paymentSafety';
import { isPersistedResult } from './movisReliability';
import { fetchPosJSON as fetchJSON, fetchPosRows } from './posConnection';
import { kstDate, signedPaymentAmount, customerBalanceSummary, orderPaymentPayload } from './invoiceLedger';
import { resolvePaymentCustomer } from './paymentIdentity';
import { createClient } from '@supabase/supabase-js';
import { packingItemsChanged } from './orderPacking.js';

export const SUPABASE_URL = 'https://jubzppndcclhnvgbvrxr.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_td4p48nPHKjXByMngvyjZQ_AJttp5KU';

// Supabase 클라이언트 (실시간 구독용)
export const supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// 공통 헤더
const headers = {
  'apikey': SUPABASE_ANON_KEY,
  'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
  'Content-Type': 'application/json'
};

const headersWithReturn = { ...headers, 'Prefer': 'return=representation' };
const headersNoContent = { 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` };


// 마이그레이션 006(제품 메모/색상/초기금액/단가이력) 컬럼 미적용 대비 — 컬럼없음 에러 감지 + 필드 제거
const PRODUCT_006_RE = /PGRST204|column .* does not exist|could not find/i;
// order_packing 테이블 미생성(마이그011 미실행) 감지 플래그 — 한 번 실패하면 이후 네트워크 스킵하고 localStorage만
let _orderPackingTableMissing = false;
const _packingWrites = new Map();
const PRODUCT_006_FIELDS = ['note', 'flag_color', 'initial_wholesale', 'initial_retail', 'initial_set_at', 'price_history'];
function stripProduct006(product) {
  const out = { ...product };
  for (const f of PRODUCT_006_FIELDS) delete out[f];
  return out;
}

// ===== 주문 감사 로그 (order_audit_log) — 혹시 모를 사고 대비, 누가·언제·뭘 바꿨는지 =====
// 단일 매장 앱이라 "누가"는 기기 식별자(localStorage). 마이그007 미적용/실패해도 주문 흐름은 절대 막지 않음(조용히 무시).
function getAuditActor() {
  try {
    let name = localStorage.getItem('pos_device_name');
    if (name) return name;
    let id = localStorage.getItem('pos_device_id');
    if (!id) { id = 'dev-' + Math.random().toString(36).slice(2, 8); localStorage.setItem('pos_device_id', id); }
    return id;
  } catch { return 'pos-web'; }
}
// 두 주문 객체의 바뀐 필드만 추출 → { field: { from, to } }
function diffOrderFields(before, after) {
  const changes = {};
  const keys = new Set([...Object.keys(after || {})]);
  for (const k of keys) {
    if (k === 'created_at' || k === 'id') continue;
    const a = before ? before[k] : undefined;
    const b = after[k];
    const norm = (v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v);
    if (norm(a) !== norm(b)) changes[k] = { from: a ?? null, to: b ?? null };
  }
  return changes;
}
async function postAudit(entry) {
  // fire-and-forget — 주문 작업 지연/실패에 영향 X
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/order_audit_log`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        order_id: entry.orderId ?? null,
        action: entry.action,
        changes: entry.changes ?? null,
        actor: entry.actor ?? getAuditActor(),
        source: entry.source ?? null,
      }),
    });
  } catch { /* 테이블 미생성 등 — 무시 */ }
}

// Supabase API
let storeCatalogRequest = null;
let naverSyncHealthRequest = null;
let naverSyncHealthCache = null;

export const supabase = {
  // 주문 변경 이력 조회 (최신순) — 특정 주문 또는 전체
  async getOrderAuditLog(orderId, limit = 100) {
    try {
      const q = orderId ? `order_id=eq.${encodeURIComponent(orderId)}&` : '';
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/order_audit_log?${q}order=created_at.desc&limit=${limit}`, { headers });
    } catch (e) { return []; }
  },
  logOrderAudit: postAudit,
  // ===== 주문 =====
  async getOrders({ signal } = {}) {
    try {
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/orders?order=created_at.desc,id.desc`, { headers, signal });
    } catch (e) { if (!signal?.aborted) console.error('getOrders:', e); return null; }
  },
  async getOrdersSince(since, { signal } = {}) {
    try {
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/orders?created_at=gte.${encodeURIComponent(since)}&order=created_at.desc,id.desc`, { headers, signal });
    } catch (e) { if (!signal?.aborted) console.error('getOrdersSince:', e); return null; }
  },
  // 단건 주문 조회 — CustomerDetailModal에서 payment_record.order_id가 캐시에 없을 때 호출.
  // 이전엔 미정의 상태로 호출 → 런타임 크래시 위험. 2026-05-11 code-review Critical #1 fix.
  async getOrderById(orderId) {
    if (!orderId) return null;
    try {
      const result = await fetchJSON(
        `${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&limit=1`,
        { headers }
      );
      return Array.isArray(result) && result.length > 0 ? result[0] : null;
    } catch (e) { console.error('getOrderById:', e); return null; }
  },

  // ===== 주문 포장 체크리스트 (order_packing, 마이그011) =====
  // 🎯 작업자 피킹 체크. 테이블 없으면 localStorage 폴백(pos_packing_v1)으로 동작 → SQL 미실행에도 무중단.
  // ⚡ 테이블 미존재를 한 번 감지하면 이후엔 네트워크 건너뛰고 바로 로컬 (매 토글마다 실패요청 쌓이는 것 방지).
  _packingLocal(key, patch) {
    try {
      const all = JSON.parse(localStorage.getItem('pos_packing_v1') || '{}');
      if (patch) { all[key] = patch; localStorage.setItem('pos_packing_v1', JSON.stringify(all)); return { ok: true, source: 'local' }; }
      const v = all[key];
      return v ? { ...v, source: 'local' } : { checked: [], itemCount: 0, done: false, source: 'local' };
    } catch { return patch ? { ok: false } : { checked: [], itemCount: 0, done: false, source: 'local' }; }
  },
  async getOrderPacking(orderId) {
    const key = String(orderId || '');
    if (!key) return null;
    if (_orderPackingTableMissing) return this._packingLocal(key);
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/order_packing?order_id=eq.${encodeURIComponent(key)}&limit=1`, { headers });
      const row = Array.isArray(r) && r[0] ? r[0] : null;
      return row ? { checked: Array.isArray(row.checked) ? row.checked : [], itemCount: row.item_count || 0, done: !!row.done, source: 'db' } : { checked: [], itemCount: 0, done: false, source: 'db' };
    } catch (e) {
      if (/42P01|PGRST205|Could not find the table|relation .* does not exist/i.test(String(e?.message || e))) _orderPackingTableMissing = true;
      return this._packingLocal(key);
    }
  },
  // 카드 배지용 — 여러 주문의 포장 상태 일괄 조회. localStorage(이 기기, 즉시) + DB(다기기, 있으면) 병합.
  async getOrderPackingBulk(orderIds = []) {
    const ids = [...new Set((orderIds || []).map((x) => String(x || '')).filter(Boolean))];
    const out = {};
    // 1) localStorage 먼저(항상, 즉시)
    try {
      const all = JSON.parse(localStorage.getItem('pos_packing_v1') || '{}');
      for (const id of ids) if (all[id]) out[id] = { checked: all[id].checked || [], itemCount: all[id].itemCount || 0, done: !!all[id].done };
    } catch {}
    // 2) DB 병합(테이블 있을 때만, URL 폭주 방지 위해 300개까지)
    if (!_orderPackingTableMissing && ids.length) {
      try {
        const slice = ids.slice(0, 300).map((x) => encodeURIComponent(x)).join(',');
        const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/order_packing?order_id=in.(${slice})&select=order_id,checked,item_count,done`, { headers });
        for (const row of (Array.isArray(r) ? r : [])) {
          out[String(row.order_id)] = { checked: Array.isArray(row.checked) ? row.checked : [], itemCount: row.item_count || 0, done: !!row.done };
        }
      } catch (e) {
        if (/42P01|PGRST205|Could not find the table|relation .* does not exist/i.test(String(e?.message || e))) _orderPackingTableMissing = true;
      }
    }
    return out;
  },
  async setOrderPacking(orderId, { checked = [], itemCount = 0, done = false } = {}) {
    const key = String(orderId || '');
    if (!key) return { ok: false };
    const patch = { checked, itemCount, done };
    // 같은 주문의 늦게 끝난 체크 저장이 이후의 초기화를 덮어쓰지 않도록 순서를 지킨다.
    const previous = _packingWrites.get(key) || Promise.resolve();
    const write = previous.catch(() => {}).then(async () => {
      if (_orderPackingTableMissing) return this._packingLocal(key, patch);
      const deviceId = (() => { try { return localStorage.getItem('pos_device_id') || null; } catch { return null; } })();
      try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/order_packing?on_conflict=order_id`, {
          method: 'POST',
          headers: { ...headersNoContent, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ order_id: key, checked, item_count: itemCount, done, updated_at: new Date().toISOString(), updated_by: deviceId }),
        });
        if (!r.ok) {
          const errorText = await r.text();
          if (/42P01|PGRST205|Could not find the table|relation .* does not exist/i.test(errorText)) _orderPackingTableMissing = true;
          throw new Error(`${r.status}`);
        }
        return { ok: true, source: 'db' };
      } catch { return this._packingLocal(key, patch); }
    });
    _packingWrites.set(key, write);
    try { return await write; } finally { if (_packingWrites.get(key) === write) _packingWrites.delete(key); }
  },

  async saveOrder(order, { auditSource } = {}) {
    const _audit = (res) => {
      const row = Array.isArray(res) ? res[0] : res;
      if (row?.id) postAudit({ orderId: row.id, action: 'create', changes: { 거래처: order.customer_name, 금액: order.total ?? order.total_amount, 품목수: (order.items || []).length }, source: auditSource });
    };
    try {
      const res = await fetchJSON(`${SUPABASE_URL}/rest/v1/orders`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(order)
      });
      _audit(res); return res;
    } catch (e) {
      // customer_address 컬럼 없을 경우 재시도
      try {
        const { customer_address, ...rest } = order;
        const res = await fetchJSON(`${SUPABASE_URL}/rest/v1/orders`, {
          method: 'POST', headers: headersWithReturn, body: JSON.stringify(rest)
        });
        _audit(res); return res;
      } catch (e) { console.error('saveOrder:', e); return null; }
    }
  },
  async updateOrder(id, order) {
    try {
      // 감사 로그용 변경 전 스냅샷 (PATCH에 포함된 필드만 비교)
      let before = null;
      try {
        const sel = Object.keys(order).filter((k) => k !== 'id').join(',');
        const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(id)}&select=${sel || '*'}&limit=1`, { headers });
        before = Array.isArray(rows) ? rows[0] : rows;
      } catch { /* 조회 실패해도 PATCH는 진행 */ }
      if (packingItemsChanged(before?.items, order.items)) {
        // 주문보다 먼저 완료 상태를 해제한다. 주문 저장이 실패해도 허위 포장완료는 남지 않는다.
        const oldPacking = await this.getOrderPacking(id);
        if (!oldPacking || (oldPacking.source === 'local' && !_orderPackingTableMissing)) throw new Error('포장 상태를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도해주세요.');
        const cleared = await this.setOrderPacking(id, { checked: [], itemCount: order.items.length, done: false });
        if (!cleared?.ok || (oldPacking.source === 'db' && cleared.source !== 'db')) throw new Error('공유 포장 상태를 해제하지 못했습니다. 연결을 확인한 뒤 다시 시도해주세요.');
        try { window.dispatchEvent(new CustomEvent('order-packing-changed', { detail: { orderId: String(id), checkedCount: 0, itemCount: order.items.length, done: false } })); } catch {}
      }
      const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/orders?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(order)
      });
      const changes = diffOrderFields(before, order);
      if (Object.keys(changes).length > 0) postAudit({ orderId: id, action: 'update', changes, source: order.__auditSource });
      return result.length > 0 ? result : true;
    } catch (e) { console.error('updateOrder:', e); return null; }
  },
  async deleteOrder(id) {
    try {
      const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: headersWithReturn,
      });
      const snapshot = rows?.[0];
      if (!snapshot?.id) return null;
      postAudit({ orderId: id, action: 'delete', changes: { snapshot } });
      return snapshot;
    } catch (e) { console.error('deleteOrder:', e); return null; }
  },

  async probePOSConnection({ signal } = {}) {
    const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/products?select=id&limit=1`, { headers, signal });
    return Array.isArray(rows);
  },

  // ===== 제품 =====
  async getProducts({ signal } = {}) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/products?order=category,name`, { headers, signal });
    } catch (e) { if (!signal?.aborted) console.error('getProducts:', e); return null; }
  },
  async addProduct(product) {
    // 신규 등록 시 초기 설정 금액 기준선 기록 (마이그레이션 006). 단가 변경 모니터링 기준점.
    const enriched = {
      ...product,
      initial_wholesale: product.initial_wholesale ?? (product.wholesale ?? null),
      initial_retail: product.initial_retail ?? (product.retail ?? null),
      initial_set_at: new Date().toISOString(),
      price_history: product.price_history ?? [],
    };
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/products`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(enriched)
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) {
      // 마이그레이션 006 미적용(컬럼 없음) → 006 필드 제거하고 재시도 (편집 무중단)
      if (PRODUCT_006_RE.test(String(e?.message || ''))) {
        try {
          const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/products`, {
            method: 'POST', headers: headersWithReturn, body: JSON.stringify(stripProduct006(product))
          });
          return Array.isArray(data) ? data[0] : data;
        } catch (e2) { console.error('addProduct(fallback):', e2); return null; }
      }
      console.error('addProduct:', e); return null;
    }
  },
  async updateProduct(id, product) {
    // 단가(도매/소매) 변경 시 price_history에 기록 + 초기금액 미설정이면 백필
    let payload = { ...product };
    try {
      const hasPriceField = product.wholesale !== undefined || product.retail !== undefined;
      if (hasPriceField) {
        const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}&select=wholesale,retail,price_history,initial_wholesale,initial_retail`, { headers });
        const old = Array.isArray(rows) ? rows[0] : rows;
        if (old) {
          const now = new Date().toISOString();
          const entries = [];
          if (product.wholesale !== undefined && Number(product.wholesale) !== Number(old.wholesale ?? 0)) {
            entries.push({ field: 'wholesale', old: Number(old.wholesale ?? 0), new: Number(product.wholesale), at: now });
          }
          if (product.retail !== undefined && Number(product.retail) !== Number(old.retail ?? 0)) {
            entries.push({ field: 'retail', old: Number(old.retail ?? 0), new: Number(product.retail), at: now });
          }
          if (entries.length > 0) {
            const prevHist = Array.isArray(old.price_history) ? old.price_history : [];
            payload.price_history = [...prevHist, ...entries].slice(-50); // 최근 50건 유지
          }
          // 초기금액 미설정 제품이면 변경 직전 값으로 기준선 백필
          if (old.initial_wholesale == null && old.wholesale != null) payload.initial_wholesale = Number(old.wholesale);
          if (old.initial_retail == null && old.retail != null) payload.initial_retail = Number(old.retail);
        }
      }
    } catch (e) { /* 조회 실패해도 본 업데이트는 진행 */ console.warn('updateProduct price-history skip:', e?.message); }
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(payload)
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) {
      // 마이그레이션 006 미적용 → 006 필드 제거 후 재시도 (편집 무중단)
      if (PRODUCT_006_RE.test(String(e?.message || ''))) {
        try {
          const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, {
            method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(stripProduct006(product))
          });
          return Array.isArray(data) ? data[0] : data;
        } catch (e2) { console.error('updateProduct(fallback):', e2); return null; }
      }
      console.error('updateProduct:', e); return null;
    }
  },
  async deleteProduct(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteProduct:', e); return false; }
  },

  // ===== 🧠 pgvector 의미 검색 (제품) =====
  async updateProductEmbedding(id, embedding) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/products?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn,
        body: JSON.stringify({ embedding, embedding_updated_at: new Date().toISOString() }),
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) { console.error('updateProductEmbedding:', e); return null; }
  },
  async getProductsWithoutEmbedding() {
    try {
      // embedding_updated_at이 NULL이거나 updated_at보다 오래된 제품
      return await fetchJSON(
        `${SUPABASE_URL}/rest/v1/products?embedding_updated_at=is.null&select=id,name,category&limit=5000`,
        { headers }
      );
    } catch (e) { console.error('getProductsWithoutEmbedding:', e); return []; }
  },
  async searchProductsByVector(queryEmbedding, { threshold = 0.5, limit = 10 } = {}) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/rpc/search_products_by_vector`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query_embedding: queryEmbedding,
          match_threshold: threshold,
          match_limit: limit,
        }),
      });
      return Array.isArray(data) ? data : [];
    } catch (e) { console.error('searchProductsByVector:', e); return []; }
  },
  async updateCustomerEmbedding(id, embedding) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/customers?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn,
        body: JSON.stringify({ embedding, embedding_updated_at: new Date().toISOString() }),
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) { console.error('updateCustomerEmbedding:', e); return null; }
  },
  async getCustomersWithoutEmbedding() {
    try {
      return await fetchJSON(
        `${SUPABASE_URL}/rest/v1/customers?embedding_updated_at=is.null&select=id,name,address&limit=5000`,
        { headers }
      );
    } catch (e) { console.error('getCustomersWithoutEmbedding:', e); return []; }
  },
  async searchCustomersByVector(queryEmbedding, { threshold = 0.5, limit = 10 } = {}) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/rpc/search_customers_by_vector`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query_embedding: queryEmbedding,
          match_threshold: threshold,
          match_limit: limit,
        }),
      });
      return Array.isArray(data) ? data : [];
    } catch (e) { console.error('searchCustomersByVector:', e); return []; }
  },

  // ===== 거래처 =====
  async getCustomers({ strict = false, signal } = {}) {
    try {
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/customers?order=name.asc,id.asc`, { headers, signal });
    } catch (e) { if (strict) throw e; if (!signal?.aborted) console.error('getCustomers:', e); return null; }
  },
  async addCustomer(customer) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/customers`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(customer)
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) { console.error('addCustomer:', e); return null; }
  },
  async updateCustomer(id, customer) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/customers?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(customer)
      });
      return Array.isArray(data) ? data[0] : data;
    } catch (e) { console.error('updateCustomer:', e); return null; }
  },
  // 사업자등록증 URL/경로 저장 (business_cert_url, business_cert_path 컬럼). 컬럼 미존재 시 needsMigration=true
  async setCustomerCert(id, url, path) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/customers?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn,
        body: JSON.stringify({ business_cert_url: url ?? null, business_cert_path: path ?? null }),
      });
      return { ok: true, data: Array.isArray(data) ? data[0] : data };
    } catch (e) {
      const msg = String(e?.message || e);
      if (/business_cert|PGRST204|42703|column .* does not exist|schema cache/i.test(msg)) {
        return { ok: false, needsMigration: true, error: msg };
      }
      console.error('setCustomerCert:', e);
      return { ok: false, error: msg };
    }
  },
  // 상세 화면에서만 읽는다. 변경 이력은 DB 트리거가 현재 정보와 원자적으로 보존한다.
  async getCustomerBusiness(id) {
    const key = encodeURIComponent(id);
    const [current, history] = await Promise.all([
      fetchJSON(`${SUPABASE_URL}/rest/v1/customers?id=eq.${key}&select=id,name,business_profile,business_profile_changed_at,business_change_count,business_cert_url,business_cert_path&limit=1`, { headers }),
      fetchPosRows(`${SUPABASE_URL}/rest/v1/customer_business_history?customer_id=eq.${key}&order=changed_at.desc,id.desc`, { headers }),
    ]);
    if (!current?.[0] || !Array.isArray(history)) throw new Error('사업자 정보를 확인하지 못했습니다.');
    return { current: current[0], history };
  },
  async saveCustomerBusiness(id, profile, expectedAt) {
    const guard = expectedAt ? `eq.${encodeURIComponent(expectedAt)}` : 'is.null';
    const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/customers?id=eq.${encodeURIComponent(id)}&business_profile_changed_at=${guard}`, {
      method:'PATCH', headers:headersWithReturn, body:JSON.stringify({ business_profile:profile }),
    });
    if (!rows?.[0]) throw new Error('다른 화면에서 사업자 정보가 변경되었습니다. 다시 불러온 후 확인해주세요.');
    return rows[0];
  },
  // ===== 사업자등록증 보관함 (business_certs) =====
  // 전체 조회(최신순) + 매칭 거래처명 임베드. 테이블 미생성 시 needsMigration 힌트 포함해 빈 배열.
  async getBusinessCerts() {
    // 테이블 자체가 없을 때만 needsMigration. 관계(임베드) 실패는 임베드 없이 재시도.
    const isTableMissing = (msg) => /PGRST205|42P01|Could not find the table|relation .* does not exist/i.test(msg);
    try {
      const data = await fetchJSON(
        `${SUPABASE_URL}/rest/v1/business_certs?select=*,customers(name)&order=name.asc`,
        { headers }
      );
      return Array.isArray(data) ? data : [];
    } catch (e1) {
      const msg1 = String(e1?.message || e1);
      if (isTableMissing(msg1)) return { needsMigration: true, error: msg1, certs: [] };
      // 임베드(customers 관계) 실패 → 임베드 없이 재조회 (거래처명은 프론트에서 customers prop으로 해결)
      try {
        const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/business_certs?select=*&order=name.asc`, { headers });
        return Array.isArray(data) ? data : [];
      } catch (e2) {
        const msg2 = String(e2?.message || e2);
        if (isTableMissing(msg2)) return { needsMigration: true, error: msg2, certs: [] };
        console.error('getBusinessCerts:', e2);
        return [];
      }
    }
  },
  async addBusinessCert({ name, storagePath, url, customerId = null }) {
    try {
      const data = await fetchJSON(`${SUPABASE_URL}/rest/v1/business_certs`, {
        method: 'POST', headers: headersWithReturn,
        body: JSON.stringify({ name, storage_path: storagePath, url, customer_id: customerId }),
      });
      return { ok: true, data: Array.isArray(data) ? data[0] : data };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  },
  async updateBusinessCert(id, patch) {
    const buildBody = (withExtra) => {
      const body = {};
      if ('customerId' in patch) body.customer_id = patch.customerId ?? null;
      if ('name' in patch) body.name = patch.name;
      if ('url' in patch) body.url = patch.url;
      if ('storagePath' in patch) body.storage_path = patch.storagePath;
      if (withExtra) {
        if ('email' in patch) body.email = patch.email ?? null;
        if ('company_info' in patch) body.company_info = patch.company_info ?? null;
      }
      return body;
    };
    const doPatch = (withExtra) => fetchJSON(`${SUPABASE_URL}/rest/v1/business_certs?id=eq.${id}`, {
      method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(buildBody(withExtra)),
    });
    try {
      const data = await doPatch(true);
      return { ok: true, data: Array.isArray(data) ? data[0] : data };
    } catch (e) {
      // email/company_info 컬럼 미존재(마이그013 전) → 그 필드 빼고 재시도해 이름만이라도 저장
      const msg = String(e?.message || e);
      if (/PGRST204|column|schema cache/i.test(msg) && ('email' in patch || 'company_info' in patch)) {
        try {
          const data = await doPatch(false);
          return { ok: true, data: Array.isArray(data) ? data[0] : data, note: 'no-extra-columns' };
        } catch (e2) { return { ok: false, error: String(e2?.message || e2) }; }
      }
      return { ok: false, error: msg };
    }
  },
  // 특정 거래처에 연결된 모든 사업자등록증 행의 연결 해제(1거래처=1등록증 유지용).
  async clearCustomerCertLinks(customerId, exceptId = null) {
    try {
      let q = `customer_id=eq.${encodeURIComponent(customerId)}`;
      if (exceptId != null) q += `&id=neq.${exceptId}`;
      await fetch(`${SUPABASE_URL}/rest/v1/business_certs?${q}`, {
        method: 'PATCH', headers: { ...headersNoContent, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ customer_id: null }),
      });
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  },
  async deleteBusinessCert(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/business_certs?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      if (!r.ok) { const body = await r.text().catch(() => ''); return { ok: false, error: `${r.status} ${body.slice(0, 120)}` }; }
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  },
  // storage_path로 보관함 행 삭제 — 거래처 등록증을 교체/삭제하면 원본 파일이 지워지므로
  // 같은 파일을 가리키던 보관함 행도 함께 정리해야 깨진 썸네일이 남지 않는다. (2026-07-21)
  async deleteBusinessCertsByPath(storagePath) {
    if (!storagePath) return { ok: true };
    try {
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/business_certs?storage_path=eq.${encodeURIComponent(storagePath)}`,
        { method: 'DELETE', headers: headersNoContent }
      );
      if (!r.ok) { const body = await r.text().catch(() => ''); return { ok: false, error: `${r.status} ${body.slice(0, 120)}` }; }
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  },
  // 상호(거래처명) 변경 시 과거 이력 이전 — orders/saved_carts/customer_returns의 customer_name을 새 이름으로 일괄 PATCH.
  // ⚠️ 주문·이력이 customer_name '텍스트'로 연결돼 있어서, 이걸 안 하면 이름 변경 즉시 과거 주문이 거래처에서 끊긴다.
  // payment_records는 customer_id(UUID) 연결이라 이름 변경 무관. 반환: { orders, carts, returns } 이전 건수.
  async renameCustomerCascade(oldName, newName) {
    const out = { orders: 0, carts: 0, returns: 0 };
    const from = String(oldName || '').trim();
    const to = String(newName || '').trim();
    if (!from || !to || from === to) return out;
    const enc = encodeURIComponent(from);
    const patch = async (table, col) => {
      try {
        const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/${table}?${col}=eq.${enc}`, {
          method: 'PATCH', headers: headersWithReturn, body: JSON.stringify({ [col]: to })
        });
        return Array.isArray(rows) ? rows.length : 0;
      } catch (e) { console.error(`renameCascade ${table}:`, e); return 0; }
    };
    out.orders = await patch('orders', 'customer_name');
    out.carts = await patch('saved_carts', 'name'); // ⚠️ saved_carts는 거래처명이 name 컬럼
    out.returns = await patch('customer_returns', 'customer_name');
    return out;
  },
  async deleteCustomer(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/customers?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteCustomer:', e); return false; }
  },

  // ===== 고객 반품 =====
  async saveOrderReturn(order, { action, returnId, selections = [], details = {}, exchange }) {
    try {
      const rpc = exchange ? 'save_return_with_exchange_order' : 'save_order_return';
      const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/rpc/${rpc}`, {
        method: 'POST', headers, body: JSON.stringify({
          p_order_id: String(order.id || order.orderNumber),
          p_action: action, p_return_id: returnId, p_expected_items: order.items || [],
          p_expected_returns: order.returns || [], p_expected_total: Number(order.totalReturned || 0),
          p_selections: selections, p_details: details,
          ...(exchange && { p_request_id: exchange.requestId, p_exchange_items: exchange.items, p_delivery_method: exchange.delivery }),
        }),
      });
      if (result?.exchange_order?.id && !result.reused) {
        postAudit({ orderId: result.exchange_order.id, action: 'create', changes: {
          원주문: String(order.id || order.orderNumber), 반품기록: returnId, 금액: result.exchange_order.total,
        }, source: 'exchange' });
      }
      return result;
    } catch (error) {
      const message = error?.message || '';
      if (message.includes('return_order_changed')) throw new Error('다른 화면에서 주문 또는 반품 기록을 변경했습니다. 이 창을 닫고 최신 주문 내역을 확인해주세요.');
      if (message.includes('return_exchange_order_invalid')) throw new Error('같은 거래처의 교체 주문을 다시 선택해주세요.');
      if (message.includes('exchange_already_created')) throw new Error('이미 교체 주문이 연결돼 있습니다. 주문 상세를 다시 열어 확인해주세요.');
      if (message.includes('exchange_stock_unavailable')) throw new Error('교체 상품의 재고가 바뀌었습니다. 재고와 수량을 확인해주세요.');
      if (message.includes('exchange_price_changed')) throw new Error('교체 상품의 단가가 바뀌었습니다. 주문 상세를 다시 열어 확인해주세요.');
      if (message.includes('exchange_product_missing') || message.includes('invalid_exchange_items')) throw new Error('교체 상품이 없거나 수량이 올바르지 않습니다. 품목을 다시 확인해주세요.');
      if (message.includes('invalid_return_quantity') || message.includes('return_amount_exceeded')) {
        throw new Error('반품 수량이나 금액이 남은 주문 범위를 초과했습니다.');
      }
      if (message.includes('PGRST202')) throw new Error('반품·교체 기록 기능의 데이터베이스 업데이트가 필요합니다.');
      throw new Error('저장 결과를 확인하지 못했습니다. 연결을 확인하고 다시 시도하거나 주문 내역을 다시 열어 확인해주세요.');
    }
  },
  async getCustomerReturns(customerId = null) {
    try {
      let url = `${SUPABASE_URL}/rest/v1/customer_returns?order=returned_at.desc`;
      if (customerId) url += `&customer_id=eq.${customerId}`;
      return await fetchJSON(url, { headers });
    } catch (e) { console.warn('getCustomerReturns:', e); return []; }
  },
  async addCustomerReturn(returnData) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/customer_returns`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(returnData)
      });
    } catch (e) { console.error('addCustomerReturn:', e); return null; }
  },
  async deleteCustomerReturn(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/customer_returns?return_id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteCustomerReturn:', e); return false; }
  },

  // ===== 매입 발주 (purchase_orders) =====
  // ⚠️ 판매 측 "발주확인"(네이버 주문상태)과 다른 개념 — 이건 매입처(JSR 등)에 발주한 건.
  // 마이그008 미적용 시 조회는 null 반환 → 페이지가 "마이그레이션 필요" 안내를 띄운다(빈 목록과 구분).
  async getPurchaseOrders() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_orders?order=order_date.desc`, { headers });
    } catch (e) { console.error('getPurchaseOrders:', e); return null; }
  },
  async addPurchaseOrder(po) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_orders`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(po)
      });
    } catch (e) { console.error('addPurchaseOrder:', e); return null; }
  },
  async updatePurchaseOrder(id, patch) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_orders?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch)
      });
    } catch (e) { console.error('updatePurchaseOrder:', e); return null; }
  },
  async deletePurchaseOrder(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/purchase_orders?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deletePurchaseOrder:', e); return false; }
  },

  // ===== 매입 단가표 (supplier_prices) =====
  // 매입처 견적서에서 뽑은 규격별 단가 이력. 최신단가 = 같은 spec 중 quoted_at 가장 큰 행.
  // 마이그009 미적용 시 null 반환 → 페이지가 안내 표시(빈 목록과 구분)
  async getSupplierPrices() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/supplier_prices?order=spec,quoted_at.desc`, { headers });
    } catch (e) { console.error('getSupplierPrices:', e); return null; }
  },
  async addSupplierPrice(row) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/supplier_prices`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(row)
      });
    } catch (e) { console.error('addSupplierPrice:', e); return null; }
  },
  async deleteSupplierPrice(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/supplier_prices?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteSupplierPrice:', e); return false; }
  },

  // ===== 명세서 대조 기록 (statement_recon_logs) — 거래명세서↔주문내역 대조 '확인 완료' 이력. 마이그016 =====
  async getStatementReconLogs(limit = 200) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/statement_recon_logs?order=checked_at.desc&limit=${limit}`, { headers });
    } catch (e) { console.error('getStatementReconLogs:', e); return null; }
  },
  async addStatementReconLog(row) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/statement_recon_logs`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(row)
      });
    } catch (e) { console.error('addStatementReconLog:', e); return null; }
  },
  async deleteStatementReconLog(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/statement_recon_logs?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteStatementReconLog:', e); return false; }
  },

  // ===== 매입 증빙 보관 (purchase_docs) — 견적서/명세서 사진 서랍(증거물). 마이그015 =====
  async getPurchaseDocs() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_docs?order=doc_date.desc,created_at.desc`, { headers });
    } catch (e) { console.error('getPurchaseDocs:', e); return null; }
  },
  async addPurchaseDoc(row) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_docs`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(row)
      });
    } catch (e) { console.error('addPurchaseDoc:', e); return null; }
  },
  async updatePurchaseDoc(id, patch) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/purchase_docs?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch)
      });
    } catch (e) { console.error('updatePurchaseDoc:', e); return null; }
  },
  async deletePurchaseDoc(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/purchase_docs?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deletePurchaseDoc:', e); return false; }
  },

  // ===== 불량품 반품 (defect_returns) — 매입처(JSR)로 되돌려 보낸 불량품 + 교환 회수 추적 =====
  // ⚠️ 판매 반품(고객→우리)과 다름. 마이그014 미적용 시 null 반환 → 페이지가 안내 표시.
  async getDefectReturns() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/defect_returns?order=return_date.desc,created_at.desc`, { headers });
    } catch (e) { console.error('getDefectReturns:', e); return null; }
  },
  async addDefectReturn(row) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/defect_returns`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(row)
      });
    } catch (e) { console.error('addDefectReturn:', e); return null; }
  },
  async updateDefectReturn(id, patch) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/defect_returns?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch)
      });
    } catch (e) { console.error('updateDefectReturn:', e); return null; }
  },
  async deleteDefectReturn(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/defect_returns?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteDefectReturn:', e); return false; }
  },

  // ===== 매입처 수불 장부 (supplier_ledger) — 빌려준 것 / 예전 미입고 / 불량품 =====
  // ⚠️ 발주서 기반 미입고(purchase_orders)와 별개. 발주서 없이 오간 것들을 추적.
  async getSupplierLedger() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/supplier_ledger?order=occurred_on.desc.nullslast,id.asc`, { headers });
    } catch (e) { console.error('getSupplierLedger:', e); return null; }
  },
  async addSupplierLedger(row) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/supplier_ledger`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(row)
      });
    } catch (e) { console.error('addSupplierLedger:', e); return null; }
  },
  async updateSupplierLedger(id, patch) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/supplier_ledger?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch)
      });
    } catch (e) { console.error('updateSupplierLedger:', e); return null; }
  },
  async deleteSupplierLedger(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/supplier_ledger?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteSupplierLedger:', e); return false; }
  },

  // ===== 저장된 장바구니 =====
  async getSavedCarts({ signal } = {}) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/saved_carts?order=created_at.desc`, { headers, signal });
    } catch (e) { if (!signal?.aborted) console.error('getSavedCarts:', e); return null; }
  },
  async addSavedCart(cart) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/saved_carts`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(cart)
      });
    } catch (e) {
      // 컬럼 없을 경우 기본 필드만 저장
      try {
        const basic = { name: cart.name, items: cart.items, total: cart.total, price_type: cart.price_type, date: cart.date, time: cart.time, created_at: cart.created_at };
        const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/saved_carts`, {
          method: 'POST', headers: headersWithReturn, body: JSON.stringify(basic)
        });
        return [{ ...result[0], delivery_date: cart.delivery_date, status: cart.status, priority: cart.priority, memo: cart.memo, reminded: cart.reminded, _localOnly: true }];
      } catch (e) { console.error('addSavedCart:', e); return null; }
    }
  },
  async updateSavedCart(id, cart) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/saved_carts?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(cart)
      });
    } catch (e) {
      try {
        const basic = { name: cart.name, items: cart.items, total: cart.total, price_type: cart.price_type };
        const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/saved_carts?id=eq.${id}`, {
          method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(basic)
        });
        return [{ ...result[0], delivery_date: cart.delivery_date, status: cart.status, priority: cart.priority, memo: cart.memo, reminded: cart.reminded, _localOnly: true }];
      } catch (e) { console.error('updateSavedCart:', e); return null; }
    }
  },
  async deleteSavedCart(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/saved_carts?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteSavedCart:', e); return false; }
  },
  async deleteAllSavedCarts() {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/saved_carts?id=gt.0`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteAllSavedCarts:', e); return false; }
  },

  // ===== AI 학습 =====
  async getAiLearning() {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/ai_learning?order=hit_count.desc,updated_at.desc`, { headers });
    } catch (e) { console.error('getAiLearning:', e); return []; }
  },
  async addAiLearning(data) {
    try {
      const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/ai_learning`, { method: 'POST', headers: headersWithReturn, body: JSON.stringify(data) });
      return Array.isArray(result) ? result[0] : result;
    } catch (e) { console.error('addAiLearning:', e); return null; }
  },
  async updateAiLearning(id, data) {
    try {
      const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/ai_learning?id=eq.${id}`, { method: 'PATCH', headers: headersWithReturn, body: JSON.stringify({ ...data, updated_at: new Date().toISOString() }) });
      return Array.isArray(result) ? result[0] : result;
    } catch (e) { console.error('updateAiLearning:', e); return null; }
  },
  async deleteAiLearning(id) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/ai_learning?id=eq.${id}`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteAiLearning:', e); return false; }
  },
  async deleteAllAiLearning() {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/ai_learning?id=gt.0`, { method: 'DELETE', headers: headersNoContent });
      return r.ok;
    } catch (e) { console.error('deleteAllAiLearning:', e); return false; }
  },
  async upsertAiLearning(originalText, normalizedText, productId, productName, quantity, reason = '') {
    try {
      const existing = await fetchJSON(`${SUPABASE_URL}/rest/v1/ai_learning?normalized_text=eq.${encodeURIComponent(normalizedText)}&product_id=eq.${productId}`, { headers });
      if (existing && existing.length > 0) {
        const update = { hit_count: existing[0].hit_count + 1, quantity };
        if (reason) update.reason = reason;
        return await this.updateAiLearning(existing[0].id, update);
      }
      return await this.addAiLearning({ original_text: originalText, normalized_text: normalizedText, product_id: productId, product_name: productName, quantity, reason });
    } catch (e) { console.error('upsertAiLearning:', e); return null; }
  },

  // ===== payment_records (pos-payments 통합) =====
  async getPaymentRecords(filters = {}) {
    try {
      const params = new URLSearchParams({ order: 'created_at.desc,id.desc' });
      if (filters.customerId) params.append('customer_id', `eq.${filters.customerId}`);
      if (filters.orderId) params.append('order_id', `eq.${filters.orderId}`);
      if (filters.status) params.append('payment_status', `eq.${filters.status}`);
      if (filters.hasBalance) params.append('balance', 'gt.0');
      if (filters.invoiceIssued === true) params.append('invoice_issued', 'eq.true');
      if (filters.invoiceIssued === false) params.append('invoice_issued', 'eq.false');
      if (filters.invoiceDate) params.append('invoice_date', `eq.${filters.invoiceDate}`);
      if (filters.invoiceDateFrom) params.append('invoice_date', `gte.${filters.invoiceDateFrom}`);
      if (filters.invoiceDateTo) params.append('invoice_date', `lte.${filters.invoiceDateTo}`);
      if (filters.limit) params.append('limit', String(filters.limit));
      if (filters.summary) params.append('select', 'id,customer_id,balance,due_date');
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/payment_records?${params.toString()}`, { headers });
    } catch (e) { console.error('getPaymentRecords:', e); if (filters.strict) throw e; return []; }
  },
  async getPaymentRecord(id) {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records?id=eq.${id}`, { headers });
      return r[0] || null;
    } catch (e) { console.error('getPaymentRecord:', e); return null; }
  },
  async addPaymentRecord(record) {
    try {
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(record),
      });
    } catch (e) { console.error('addPaymentRecord:', e); return null; }
  },
  async updatePaymentRecord(id, patch) {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch),
      });
      return r[0] || null;
    } catch (e) { console.error('updatePaymentRecord:', e); return null; }
  },
  async deletePaymentRecord(id) {
    try {
      const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: headersWithReturn });
      return Array.isArray(rows) && rows.some(row => String(row.id) === String(id));
    } catch (e) { console.error('deletePaymentRecord:', e); return false; }
  },

  // ===== payment_history (pos-payments 통합) =====
  async getPaymentHistory(filters = {}) {
    try {
      const params = new URLSearchParams({ order: 'paid_at.desc,id.desc' });
      if (filters.recordId) params.append('payment_record_id', `eq.${filters.recordId}`);
      if (filters.paidFrom) params.append('paid_at', `gte.${filters.paidFrom}`);
      if (filters.paidTo) params.append('paid_at', `lte.${filters.paidTo}`);
      if (filters.limit) params.append('limit', String(filters.limit));
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/payment_history?${params.toString()}`, { headers });
    } catch (e) { console.error('getPaymentHistory:', e); if (filters.strict) throw e; return []; }
  },
  async addPaymentHistory(entry) {
    try {
      positiveMoney(entry.amount);
      return await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_history`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify(entry),
      });
    } catch (e) { console.error('addPaymentHistory:', e); return null; }
  },
  async addPaymentHistoryBatch(entries) {
    if (!Array.isArray(entries) || !entries.length) throw new Error('저장할 입금 내역이 없습니다.');
    for (const entry of entries) positiveMoney(entry.amount);
    const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_history`, {
      method: 'POST', headers: headersWithReturn, body: JSON.stringify(entries),
    });
    return paymentRows(result, entries.length);
  },
  async updatePaymentHistory(id, patch) {
    try {
      if ('amount' in patch) positiveMoney(patch.amount);
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_history?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch),
      });
      return r[0] || null;
    } catch (e) { console.error('updatePaymentHistory:', e); return null; }
  },
  async deletePaymentHistory(id) {
    try {
      const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_history?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: headersWithReturn });
      return Array.isArray(rows) && rows.some(row => String(row.id) === String(id));
    } catch (e) { console.error('deletePaymentHistory:', e); return false; }
  },

  // ===== 대시보드 집계 (pos-payments 통합) =====
  async getTodayPaidTotal({ strict = false } = {}) {
    try {
      const today = kstDate();
      const rows = await fetchPosRows(
        `${SUPABASE_URL}/rest/v1/payment_history?paid_at=gte.${today}T00:00:00%2B09:00&paid_at=lt.${today}T24:00:00%2B09:00&select=id,amount,type&order=id.asc`,
        { headers }
      );
      return rows.reduce((s, r) => s + signedPaymentAmount(r), 0);
    } catch (e) { console.error('getTodayPaidTotal:', e); if (strict) throw e; return 0; }
  },
  async getOutstandingTotal() {
    try {
      const rows = await this.getPaymentRecords({ strict: true });
      return customerBalanceSummary(rows).receivable;
    } catch (e) { console.error('getOutstandingTotal:', e); return 0; }
  },
  async getOverdueRecords(limit = 10) {
    try {
      const today = kstDate();
      return await fetchJSON(
        `${SUPABASE_URL}/rest/v1/payment_records?due_date=lt.${today}&balance=gt.0&order=due_date.asc&limit=${limit}`,
        { headers }
      );
    } catch (e) { console.error('getOverdueRecords:', e); return []; }
  },
  async getRecentPayments(limit = 10) {
    try {
      return await fetchJSON(
        `${SUPABASE_URL}/rest/v1/payment_history?order=paid_at.desc&limit=${limit}`,
        { headers }
      );
    } catch (e) { console.error('getRecentPayments:', e); return []; }
  },

  // ===== 앱 설정 (회사 정보) =====
  async getAppSettings() {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/app_settings?id=eq.1`, { headers });
      return r[0] || null;
    } catch (e) { console.error('getAppSettings:', e); return null; }
  },
  async updateAppSettings(patch) {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/app_settings?id=eq.1`, {
        method: 'PATCH', headers: headersWithReturn,
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      });
      return r[0] || null;
    } catch (e) { console.error('updateAppSettings:', e); return null; }
  },
  // sandbox 호환 별칭 (pos-payments 파일 이식 시 호환 유지)
  async getSettings() { return this.getAppSettings(); },
  async updateSettings(patch) { return this.updateAppSettings(patch); },
  async nextInvoiceNumber() {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/next_invoice_number`, {
        method: 'POST', headers: headersWithReturn, body: JSON.stringify({}),
      });
      if (!r.ok) return null;
      const text = await r.text();
      return text.replace(/^"|"$/g, '');
    } catch (e) { console.error('nextInvoiceNumber:', e); return null; }
  },

  // ===== 주문 → 결제 레코드 동기화 =====
  async syncOrdersToPaymentRecords() {
    const [orders, customers, existingRecords, markers] = await Promise.all([
      this.getOrders(), this.getCustomers({ strict: true }),
      this.getPaymentRecords({ strict: true }), this.getManualPaidAll({ strict: true }),
    ]);
    if (!Array.isArray(orders)) throw new Error('주문 조회 실패');
    const linked = new Set(existingRecords.map(r => String(r.order_id)));
    const paid = new Set(markers.map(m => String(m.order_id)));
    const result = {total:orders.length,inserted:0,skippedNoCustomer:0,skippedAlreadySynced:0,skippedNeedsReview:0};
    const toInsert = [];
    for (const order of orders) {
      if (linked.has(String(order.id))) { result.skippedAlreadySynced++; continue; }
      // 과거 완불·반품은 단순 미수로 재생성하지 않는다.
      if (paid.has(String(order.id)) || Number(order.total_returned || 0) > 0) { result.skippedNeedsReview++; continue; }
      const customer = resolvePaymentCustomer(order, customers);
      if (!customer) { result.skippedNoCustomer++; continue; }
      if (Number(order.total) === 0) continue;
      toInsert.push(orderPaymentPayload(order, customer.id));
    }
    for (let i=0; i<toInsert.length; i+=500) {
      const batch = toInsert.slice(i,i+500);
      paymentRows(await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records`, {
        method:'POST',headers:headersWithReturn,body:JSON.stringify(batch),
      }), batch.length);
      result.inserted += batch.length;
    }
    return result;
  },

  // ===== 저장된 장바구니 → 결제 레코드 동기화 =====
  async syncSavedCartsToPaymentRecords() {
    try {
      const [carts, customers, existingRecords] = await Promise.all([
        this.getSavedCarts().then((r) => r || []),
        this.getCustomers(),
        this.getPaymentRecords({ strict: true }),
      ]);

      const existingCartKeys = new Set(
        existingRecords.map((r) => r.order_id).filter((id) => id && String(id).startsWith('CART-'))
      );

      const toInsert = [];
      let skippedNoCustomer = 0;
      let skippedAlreadySynced = 0;

      for (const cart of carts) {
        const cartKey = `CART-${cart.id}`;
        if (existingCartKeys.has(cartKey)) { skippedAlreadySynced++; continue; }

        const cust = resolvePaymentCustomer({customer_id:cart.customer_id,customer_name:cart.name,customer_phone:cart.phone}, customers);
        if (!cust) { skippedNoCustomer++; continue; }

        const total = Number(cart.total || 0);
        if (total <= 0) continue;

        const supply = Math.round(total / 1.1);
        toInsert.push({
          order_id: cartKey,
          customer_id: cust.id,
          total_amount: total,
          supply_amount: supply,
          vat_amount: total - supply,
          is_vat_exempt: false,
          category: 'sales',
          invoice_date: cart.date || kstDate(cart.created_at) || null,
          due_date: cart.delivery_date || null,
          memo: cart.memo ? `[예약] ${cart.memo}` : '[예약 장바구니]',
        });
      }

      let inserted = 0;
      for (let i = 0; i < toInsert.length; i += 500) {
        const batch = toInsert.slice(i, i + 500);
        const result = await fetchJSON(`${SUPABASE_URL}/rest/v1/payment_records`, {
          method: 'POST', headers: headersWithReturn, body: JSON.stringify(batch),
        });
        inserted += (result?.length || 0);
      }

      return { total: carts.length, inserted, skippedAlreadySynced, skippedNoCustomer };
    } catch (e) { console.error('syncSavedCartsToPaymentRecords:', e); throw e; }
  },

  async syncAllToPaymentRecords() {
    const orderResult = await this.syncOrdersToPaymentRecords();
    // 저장된 장바구니는 청구 확정 거래가 아니다. 주문 전환 후에만 원장에 반영한다.
    const cartResult = { inserted: 0, excludedDrafts: true };
    return {
      orders: orderResult,
      carts: cartResult,
      totalInserted: orderResult.inserted + cartResult.inserted,
    };
  },

  // ===== 단일 주문 → payment_records + payment_history 동기화 =====
  // 완불 체크 (수동) 시 호출. 거래처 관리/명세서/미수 통계 일관성 확보.
  // 반환: { success, reason?, record? } — 호출부에서 결과 검사 가능
  // 기존 호출 시그니처를 유지하되, 금액 저장에는 최신 주문/전체 거래처를 재조회한다.
  async syncOrderPaidRecord(orderId, methodKey, orderHint = null, customersHint = null) {
    if (!orderId || !methodKey) return { success: false, reason: 'invalid_args' };
    try {
      if (!['card','cash','transfer','other'].includes(methodKey)) return { success: false, reason: 'invalid_args' };
      // 화면의 오래된 주문/일부 거래처 캐시로 금액을 저장하지 않는다.
      const order = await this.getOrderById(orderId);
      if (!order) return { success: false, reason: 'no_order' };
      const total = Number(order.total ?? order.totalAmount ?? 0) - Number(order.total_returned ?? order.totalReturned ?? 0);
      if (total <= 0) return { success: false, reason: 'zero_total' };
      positiveMoney(total);

      // 2. 명시 ID 또는 이름/연락처로 유일하게 확인되는 거래처만 연결
      const customers = await this.getCustomers({ strict: true });
      const name = (order.customer_name || order.customerName || '').trim();
      const phone = (order.customer_phone || order.customerPhone || '').trim();
      const cust = resolvePaymentCustomer(order, customers);
      if (!cust) return { success: false, reason: 'no_customer', customerName: name, customerPhone: phone };

      // 3. payment_records 있는지 확인
      const existing = await this.getPaymentRecords({ orderId, strict: true });
      if (existing.length > 1) return { success: false, reason: 'duplicate_records' };
      let record = (existing && existing[0]) || null;
      const consistent = r => r?.id && String(r.order_id) === String(orderId)
        && String(r.customer_id) === String(cust.id) && Number(r.total_amount) === total
        && Number.isSafeInteger(Number(r.paid_amount)) && Number.isSafeInteger(Number(r.balance))
        && Number(r.balance) === total - Number(r.paid_amount);
      if (record && !consistent(record)) return { success: false, reason: 'order_ledger_mismatch' };

      if (!record) {
        if (Number(order.total_returned ?? order.totalReturned ?? 0) > 0) return {success:false,reason:'return_review_required'};
        const created = await this.addPaymentRecord(orderPaymentPayload(order, cust.id));
        record = Array.isArray(created) ? created[0] : created;
        if (!consistent(record)) return { success: false, reason: 'create_failed' };
      }

      // 4. 자동 입금 history (memo로 식별)
      const methodLabel = ({ card: '카드', cash: '현금', transfer: '계좌이체', other: '기타' }[methodKey] || methodKey);
      const remaining = Math.max(0, Number(record.balance));
      if (remaining > 0) {
        const historySaved = await this.addPaymentHistory({
          payment_record_id: record.id,
          amount: remaining,
          method: methodKey,
          paid_at: new Date().toISOString(),
          memo: `[자동] 완불체크 (${methodLabel})`,
        });
        if (!isPersistedResult(historySaved)) return { success: false, reason: 'history_save_failed' };
        // DB 트리거가 집계한 값을 재조회한다. 오래된 브라우저 합계로 덮어쓰지 않는다.
        const refreshed = await this.getPaymentRecord(record.id);
        if (!consistent(refreshed) || Number(refreshed.balance) > 0) return { success: false, reason: 'partial_payment' };
        record = refreshed;
      }
      // 결제수단 변경은 자동 생성한 입금 이력에만 반영한다. 수기 입금은 보존한다.
      const histories = await this.getPaymentHistory({ recordId: record.id, strict: true });
      for (const h of histories.filter(h => String(h.memo || '').startsWith('[자동] 완불체크') && h.method !== methodKey)) {
        const saved = await this.updatePaymentHistory(h.id, { method: methodKey, memo: `[자동] 완불체크 (${methodLabel})` });
        if (String(saved?.id) !== String(h.id) || saved?.method !== methodKey) return { success: false, reason: 'history_save_failed' };
      }
      return { success: true, record };
    } catch (e) {
      console.error('syncOrderPaidRecord:', e);
      return { success: false, reason: 'exception', error: e?.message || String(e) };
    }
  },

  // 자동 완불체크 history만 회수 (다른 입금은 보존)
  async revokeAutoPaidHistory(orderId) {
    if (!orderId) return false;
    try {
      const records = await this.getPaymentRecords({ orderId, strict: true });
      if (records.length > 1) return false;
      const record = (records && records[0]) || null;
      if (!record) return true; // 과거 표시만 있고 자동 입금이 없는 건도 취소 가능
      const histories = await this.getPaymentHistory({ recordId: record.id, strict: true });
      const autoEntries = (histories || []).filter((h) => (h.memo || '').startsWith('[자동] 완불체크'));
      let revokedAmount = 0;
      for (const h of autoEntries) {
        if (!await this.deletePaymentHistory(h.id)) return false;
        revokedAmount += Number(h.amount || 0);
      }
      if (revokedAmount > 0) {
        // 잔액 집계는 트리거에 맡긴다. 동시 입금이 생길 수 있으므로 부모 명세서를 삭제하지 않는다.
        const refreshed = await this.getPaymentRecord(record.id);
        if (!refreshed) return false;
      }
      return true;
    } catch (e) {
      console.error('revokeAutoPaidHistory:', e);
      return false;
    }
  },

  // ===== 수동 완불 체크 (멀티 기기 동기화) =====
  async getManualPaidAll({ strict = false } = {}) {
    try {
      return await fetchPosRows(`${SUPABASE_URL}/rest/v1/manual_paid_orders?order=order_id.asc`, { headers });
    } catch (e) { if (strict) throw e; console.error('getManualPaidAll:', e); return []; }
  },
  async upsertManualPaid(orderId, method) {
    if (!orderId || !method) return null;
    try {
      const now = new Date().toISOString();
      const payload = {
        order_id: String(orderId),
        method,
        paid_at: now,
        updated_at: now,
        updated_by_device: (typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '').slice(0, 200),
      };
      const r = await fetch(`${SUPABASE_URL}/rest/v1/manual_paid_orders`, {
        method: 'POST',
        headers: {
          ...headersWithReturn,
          'Prefer': 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify(payload),
      });
      if (!r.ok) { const body = await r.text(); throw new Error(`upsertManualPaid ${r.status}: ${body}`); }
      const data = await r.json();
      return Array.isArray(data) ? (data[0] || null) : data;
    } catch (e) { console.error('upsertManualPaid:', e); return null; }
  },
  async deleteManualPaid(orderId) {
    if (!orderId) return false;
    try {
      const r = await fetch(
        `${SUPABASE_URL}/rest/v1/manual_paid_orders?order_id=eq.${encodeURIComponent(String(orderId))}`,
        { method: 'DELETE', headers: headersNoContent }
      );
      return r.ok;
    } catch (e) { console.error('deleteManualPaid:', e); return false; }
  },

  // ===== 편의 래퍼 =====
  async saveProduct(product) {
    if (product.id) return await this.updateProduct(product.id, product);
    return await this.addProduct(product);
  },
  async saveCustomer(customer) {
    if (customer.id) return await this.updateCustomer(customer.id, customer);
    return await this.addCustomer(customer);
  },

  // ===== 외부 마켓플레이스 주문 (네이버 스마트스토어 등) =====
  // select 옵션 — 배지 카운트 등 가벼운 용도는 필요한 컬럼만 받아 raw_payload(큰 JSONB) 전송 회피.
  async getExternalOrders({ provider, status, limit = 100, select, strict = false } = {}) {
    try {
      let url = `${SUPABASE_URL}/rest/v1/external_orders?order=received_at.desc&limit=${limit}`;
      if (select) url += `&select=${select}`;
      if (provider) url += `&provider=eq.${provider}`;
      if (status) url += `&order_status=eq.${status}`;
      return await fetchJSON(url, { headers });
    } catch (e) { if (strict) throw e; console.error('getExternalOrders:', e); return []; }
  },
  // 조회 실패를 빈 목록으로 바꾸지 않는다. 화면에서 기존 목록을 유지하며 재시도를 안내한다.
  async getStoreMonitorOrders(summaryOnly = false) {
    return fetchStoreMonitorOrders(SUPABASE_URL, headers, fetch, summaryOnly);
  },
  async getStoreHistory(range, signal) {
    return fetchStoreHistory(SUPABASE_URL, headers, range, fetch, signal);
  },
  async getNaverSyncHealth() {
    if (naverSyncHealthCache && Date.now() < naverSyncHealthCache.until) return naverSyncHealthCache.summary;
    if (!naverSyncHealthRequest) {
      naverSyncHealthRequest = fetchJSON(`${SUPABASE_URL}/rest/v1/external_sync_logs?provider=eq.naver&status=in.(success,no-changes,failed,no-token)&select=id,started_at,finished_at,status&order=started_at.desc,id.desc&limit=20`, { headers })
        .then(rows => {
          if (!Array.isArray(rows)) throw new Error('Invalid sync history');
          const summary = summarizeStoreSync(rows);
          naverSyncHealthCache = { summary, until: Date.now() + 30_000 };
          return summary;
        }).finally(() => { naverSyncHealthRequest = null; });
    }
    return naverSyncHealthRequest;
  },
  async hasNaverInvalidAppStatus(logId) {
    const query = new URLSearchParams({
      id: `eq.${logId}`,
      provider: 'eq.naver',
      error_message: 'like.*auth.eapp-application.status.invalid*',
      select: 'id',
      limit: '1',
    });
    const rows = await fetchJSON(`${SUPABASE_URL}/rest/v1/external_sync_logs?${query}`, { headers });
    return Array.isArray(rows) && rows.length > 0;
  },
  async getNaverSyncDailyStats() {
    const checkedAt = Date.now();
    const since = new Date(checkedAt - 24 * 60 * 60 * 1000).toISOString();
    const options = { headers, confirmEndWithoutCount: true };
    const orderParams = new URLSearchParams({
      select: 'received_at,naver_confirm_succeeded_at,naver_confirm_attempted_at,naver_confirm_error',
      or: `(received_at.gte.${since},naver_confirm_succeeded_at.gte.${since},naver_confirm_attempted_at.gte.${since})`,
      order: 'id.asc',
    });
    const [logs, orders, items] = await Promise.all([
      fetchPosRows(`${SUPABASE_URL}/rest/v1/external_sync_logs?provider=eq.naver&started_at=gte.${since}&select=status&order=id.asc`, options),
      fetchPosRows(`${SUPABASE_URL}/rest/v1/external_orders?${orderParams}`, options),
      fetchPosRows(`${SUPABASE_URL}/rest/v1/external_order_items?created_at=gte.${since}&select=match_status&order=id.asc`, options),
    ]);
    const success = logs.filter(row => ['success', 'no-changes'].includes(row.status)).length;
    const last24hTotal = success + logs.filter(row => ['failed', 'no-token'].includes(row.status)).length;
    const inRange = timestamp => Date.parse(timestamp) >= checkedAt - 24 * 60 * 60 * 1000;
    const matchedItems24h = items.filter(item => item.match_status === 'matched').length;
    return {
      checkedAt,
      last24hTotal,
      successRate: last24hTotal ? Math.round(100 * success / last24hTotal) : null,
      newOrders24h: orders.filter(order => inRange(order.received_at)).length,
      confirmOk24h: orders.filter(order => inRange(order.naver_confirm_succeeded_at)).length,
      confirmFail24h: orders.filter(order => inRange(order.naver_confirm_attempted_at) && /max-retry|permanent-4xx/i.test(order.naver_confirm_error || '')).length,
      totalItems24h: items.length,
      matchedItems24h,
      matchRate24h: items.length ? Math.round(100 * matchedItems24h / items.length) : null,
    };
  },
  // 기간 매출은 최근 200건 모니터링과 별도로 전체 페이지를 조회한다.
  async getStoreSalesOrders(start, end) {
    return fetchPosRows(storeSalesOrdersUrl(SUPABASE_URL, start, end), { headers, confirmEndWithoutCount: true });
  },
  async getStoreDispatchStates(ids) {
    return fetchStoreDispatchStates(SUPABASE_URL, headers, ids);
  },
  // 네이버 스토어(엠파츠) 상품 카탈로그 — sync.js가 채운 external_products (MOVIS 검색용)
  async getStoreCatalog() {
    // 관리 화면은 일부 페이지나 조회 실패를 정상 빈 목록으로 표시하지 않는다.
    if (!storeCatalogRequest) {
      storeCatalogRequest = fetchPosRows(`${SUPABASE_URL}/rest/v1/external_products?select=channel_product_no,origin_product_no,name,status_type,sale_price,seller_management_code,category_name,options,option_count,synced_at&order=channel_product_no.asc`, { headers, confirmEndWithoutCount: true })
        .finally(() => { storeCatalogRequest = null; });
    }
    return storeCatalogRequest;
  },
  async getExternalProducts({ limit = 5000 } = {}) {
    try {
      const url = `${SUPABASE_URL}/rest/v1/external_products?select=channel_product_no,name,status_type,sale_price,seller_management_code,category_name,options,option_count,product_url&order=name.asc&limit=${limit}`;
      return await fetchJSON(url, { headers });
    } catch (e) { console.error('getExternalProducts:', e); return []; }
  },
  // 상품 대문 이미지 조회 — 주문의 네이버 productId(=channel_product_no)로 representative_image만.
  // sync.js가 채운 external_products 캐시에서 가져오므로 네이버 API 호출·CORS 없음.
  // 반환: { [channel_product_no(string)]: imageUrl }
  async getProductImages(productIds) {
    const ids = [...new Set((productIds || []).map(String).filter(Boolean))];
    if (ids.length === 0) return {};
    try {
      const rows = await fetchJSON(
        `${SUPABASE_URL}/rest/v1/external_products?channel_product_no=in.(${ids.join(',')})&select=channel_product_no,representative_image`,
        { headers }
      );
      const map = {};
      for (const r of rows || []) if (r.representative_image) map[String(r.channel_product_no)] = r.representative_image;
      return map;
    } catch (e) { console.error('getProductImages:', e); return {}; }
  },
  async getExternalOrderItems(externalOrderId) {
    try {
      return await fetchJSON(
        `${SUPABASE_URL}/rest/v1/external_order_items?external_order_id=eq.${externalOrderId}&order=created_at.asc`,
        { headers }
      );
    } catch (e) { console.error('getExternalOrderItems:', e); return []; }
  },
  // 여러 주문의 items를 한 번에 — N+1 제거(주문마다 따로 요청하던 것 → 단일 in.() 쿼리). 반환: { [external_order_id]: items[] }
  async getExternalOrderItemsByOrders(orderIds, { strict = false, signal } = {}) {
    const ids = (orderIds || []).filter(Boolean);
    if (ids.length === 0) return {};
    const map = {};
    try {
      // URL 길이 한도 대비 100개씩 청크 (49건 규모면 1번이지만 안전하게)
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const rows = await (strict ? fetchPosRows : fetchJSON)(
          `${SUPABASE_URL}/rest/v1/external_order_items?external_order_id=in.(${chunk.map(encodeURIComponent).join(',')})&order=created_at.asc,id.asc`,
          { headers, signal }
        );
        for (const r of (rows || [])) {
          (map[r.external_order_id] ||= []).push(r);
        }
      }
      return map;
    } catch (e) { if (!signal?.aborted) console.error('getExternalOrderItemsByOrders:', e); if (strict) throw e; return map; }
  },
  // provider_order_id 로 외부주문 단건 조회 (택배 송장 페이지 → 네이버 발송 연동용)
  async getExternalOrderByProviderOrderId(providerOrderId) {
    try {
      const rows = await fetchJSON(
        `${SUPABASE_URL}/rest/v1/external_orders?provider_order_id=eq.${encodeURIComponent(providerOrderId)}&limit=1`,
        { headers }
      );
      return Array.isArray(rows) ? (rows[0] || null) : (rows || null);
    } catch (e) { console.error('getExternalOrderByProviderOrderId:', e); return null; }
  },
  async updateExternalOrder(id, patch) {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/external_orders?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch),
      });
      return Array.isArray(r) ? r[0] : r;
    } catch (e) { console.error('updateExternalOrder:', e); return null; }
  },
  async updateExternalOrderItem(id, patch) {
    try {
      const r = await fetchJSON(`${SUPABASE_URL}/rest/v1/external_order_items?id=eq.${id}`, {
        method: 'PATCH', headers: headersWithReturn, body: JSON.stringify(patch),
      });
      return Array.isArray(r) ? r[0] : r;
    } catch (e) { console.error('updateExternalOrderItem:', e); return null; }
  },
  async deleteExternalOrder(id) {
    try {
      await fetch(`${SUPABASE_URL}/rest/v1/external_orders?id=eq.${id}`, {
        method: 'DELETE', headers: headersNoContent,
      });
      return true;
    } catch (e) { console.error('deleteExternalOrder:', e); return false; }
  },
};
