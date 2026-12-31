import MotionBackdrop from '@/components/ui/MotionBackdrop';
import { useState, useRef, useEffect } from 'react';
import { Package, Users, Settings, X, Check, AlertTriangle, Trash2, DollarSign, Wallet, PackageX, Truck, Undo2 } from 'lucide-react';
import ChatPanel from '@/components/analytics/ChatPanel';
import JarvisHeader from '@/components/analytics/JarvisHeader';
import RegistrationDialog from '@/components/analytics/RegistrationDialog';
import '@/components/analytics/ai-analytics.css';
import '@/components/analytics/movis-v2.css';
import '@/components/analytics/movis-work.css';
import MovisConnection from '@/components/analytics/MovisConnection';
import MovisBoot from '@/components/analytics/MovisBoot';
import { capturePreconditions, checkActionBeforeCommit } from '@/lib/movisActionGuard';
import useAIAnalystChat from '@/hooks/useAIAnalystChat';

// 🧠 AI 학습 저장 전 개인정보 마스킹 + 길이 제한 (Codex 확장)
const LEARNING_MASK_PATTERNS = [{
  re: /\b(?:01[016789]|0[2-6][1-5]?)-?\d{3,4}-?\d{4}\b/g,
  label: '[전화]'
}, {
  re: /\b\d{6}-?[1-4]\d{6}\b/g,
  label: '[주민번호]'
}, {
  re: /\b\d{3}-?\d{2}-?\d{5}\b/g,
  label: '[사업자번호]'
}, {
  re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  label: '[이메일]'
}, {
  re: /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g,
  label: '[카드번호]'
}, {
  re: /\d{2,3}[가-힣]\s?\d{4}/g,
  label: '[차량]'
}];
function sanitizeForLearning(text) {
  if (!text || typeof text !== 'string') return '';
  let result = text;
  LEARNING_MASK_PATTERNS.forEach(({
    re,
    label
  }) => {
    result = result.replace(re, label);
  });
  return result.replace(/\s+/g, ' ').trim().slice(0, 200);
}

// 동일 원문 매칭은 학습 가치 없음 (DB 비대 방지) — Codex 권장
function shouldLearn(originalInput, matchedName) {
  if (!originalInput || !matchedName) return false;
  const a = String(originalInput).trim().toLowerCase().replace(/\s+/g, '');
  const b = String(matchedName).trim().toLowerCase().replace(/\s+/g, '');
  return a !== b; // 다른 경우만 학습 (별칭/오타/줄임말 → 정답 매핑)
}
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { commitOrderMemo, isPersistedResult, verifyOrderPaid } from '@/lib/movisReliability';
import { commitPosWorkflow, POS_WORKFLOWS } from '@/lib/movisPosWorkflows';
import { commitOrderContact } from '@/lib/movisOrderContact';
import { commitStoreReorder } from '@/lib/movisStoreTools';
import { supabase, supabaseClient } from '@/lib/supabase';
import { uploadCertToLibrary } from '@/lib/imageUpload';
export default function AIAnalytics({
  isActive = true,
  orders = [],
  customers = [],
  products = [],
  savedCarts = [],
  aiLearningData = [],
  setProducts,
  setCustomers,
  setOrders,
  setSavedCarts,
  setCurrentPage,
  showToast,
  saveOrder: saveOrderProp
}) {
  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  // payment_records / payment_history / customer_returns 는 AIAnalytics 진입 시 lazy load (App state 미보유)
  const chat = useAIAnalystChat({
    orders,
    customers,
    products,
    savedCarts,
    aiLearningData,
    onNavigate: page => {
      // 다른 업무로 이동한 사용자의 화면을 응답 완료 시 빼앗지 않는다.
      if (!activeRef.current) return;
      try {
        setCurrentPage?.(page);
        showToast?.(`${page} 페이지로 이동`, 'success');
      } catch {/* noop */}
    }
  });
  const [draft, setDraft] = useState(null);
  const registration = draft || chat.pendingActions[0];
  const startRegistration = action => setDraft({
    id: 'manual-' + Date.now(), action, warnings: [],
    params: action === 'saveOrder' ? {items: [], customerName: '', needsConfirmation: true} : {name: '', category: '', wholesale: '', retail: '', stock: 0}
  });
  const [executing, setExecuting] = useState(false);
  const wasLoading = useRef(false);
  useEffect(() => {
    if (wasLoading.current && !chat.isLoading && !isActive) {
      const failed = chat.messages.at(-1)?.role === 'error';
      showToast?.(failed ? '무비스 요청을 확인해주세요. 대화창에 오류 내용을 남겼습니다.'
        : chat.pendingActions.length ? '무비스 주문·변경안이 준비됐습니다. 무비스에서 확인해주세요.'
        : '무비스 응답이 도착했습니다. 대화창에서 이어서 확인할 수 있습니다.', failed ? 'error' : 'success');
    }
    wasLoading.current = chat.isLoading;
  }, [chat.isLoading, chat.pendingActions.length, chat.messages, isActive, showToast]);

  // 📄 사업자등록증 인식 결과 → 거래처 등록 + 등록증 보관함 저장 (CertRegisterCard 콜백)
  const handleCertRegister = async ({
    mode,
    customerId,
    data,
    dataUrl
  }) => {
    try {
      // 1) 먼저 이미지 업로드 (가장 실패 가능성 높은 단계를 앞에 → 실패 시 거래처 안 만듦)
      const [head, b64] = String(dataUrl).split(',');
      const mime = (head.match(/data:([^;]+)/) || [, 'image/jpeg'])[1];
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const file = new File([arr], `${(data.name || 'cert').replace(/[^\w가-힣]/g, '_')}.jpg`, {
        type: mime
      });
      const up = await uploadCertToLibrary(file);

      // 2) 거래처 결정(기존) 또는 생성(신규)
      let cust;
      let createdNew = false;
      if (mode === 'existing') {
        cust = customers.find(c => String(c.id) === String(customerId));
        if (!cust) throw new Error('거래처를 찾을 수 없어요');
      } else {
        const memo = [data.bizNo && `사업자등록번호: ${data.bizNo}`, data.owner && `대표: ${data.owner}`, data.bizType && `업태: ${data.bizType}`, data.bizItem && `종목: ${data.bizItem}`].filter(Boolean).join(' / ');
        const created = await supabase.addCustomer({
          name: data.name,
          phone: data.phone || '',
          address: data.address || '',
          memo
        });
        if (!created?.id) throw new Error('거래처 등록 실패');
        cust = created;
        createdNew = true;
      }

      // 3) 1거래처=1등록증 — 같은 거래처를 가리키던 기존 등록증 행 연결 해제
      await supabase.clearCustomerCertLinks(cust.id);
      // 4) business_certs 행 생성(연결)
      const added = await supabase.addBusinessCert({
        name: data.name,
        storagePath: up.path,
        url: up.url,
        customerId: cust.id
      });
      if (!added.ok) throw new Error(added.error || '보관함 저장 실패');
      // 5) 거래처 상세 링크
      const setRes = await supabase.setCustomerCert(cust.id, up.url, up.path);
      if (!setRes.ok && !setRes.needsMigration) throw new Error(setRes.error || '거래처 링크 실패');

      // 성공 후에야 화면 반영(불완전 상태 노출 방지)
      if (createdNew) setCustomers?.(prev => prev.some(c => c.id === cust.id) ? prev : [...prev, cust]);
      const msg = `✅ ${createdNew ? '신규 거래처 등록 + ' : ''}사업자등록증 저장 완료: ${cust.name}`;
      chat.addSystemMessage(msg);
      showToast?.(msg, 'success');
      return {
        ok: true,
        name: cust.name,
        createdNew
      };
    } catch (e) {
      // 응답이 끊겨도 고객/등록증 연결은 이미 저장됐을 수 있다.
      // 사업자 이력이 참조하는 원본과 고객을 삭제하는 보상 작업은 하지 않는다.
      const m = e?.message || '등록 실패';
      showToast?.(m, 'error');
      return {
        ok: false,
        error: m
      };
    }
  };
  const [connection, setConnection] = useState(null);
  const executingRef = useRef(false);
  const committedActions = useRef(new Set());
  // 쓰기 액션 실행
  const handleExecuteAction = async pending => {
    if (executingRef.current || committedActions.current.has(pending.id)) return;
    executingRef.current = true;
    setExecuting(true);
    try {
      if (pending.action === 'saveOrder') {
        const original = pending.preconditions || [];
        const checks = capturePreconditions(pending, {products, customers});
        pending = {...pending, preconditions: [...original, ...checks.filter(c => !original.some(o => o.table === c.table && String(o.id) === String(c.id)))]};
      }
      await checkActionBeforeCommit(pending);
      committedActions.current.add(pending.id);
      if (pending.action === 'storeReorder') {
        commitStoreReorder(pending.params);
        chat.addSystemMessage('✅ 스토어 재주문 목록 저장 완료. 실제 발주와 네이버 재고는 변경하지 않았습니다.');
        showToast?.('스토어 재주문 목록 저장 완료', 'success');
      } else if (pending.action === 'posWorkflow') {
        const result = await commitPosWorkflow(pending.params, supabaseClient);
        const setter = { products: setProducts, savedCarts: setSavedCarts }[result.library];
        if (setter && result.row) setter(prev => prev.map(row => String(row.id) === String(result.row.id) ? { ...row, ...result.row } : row));
        chat.addSystemMessage(`✅ ${result.title}: 저장 및 재조회 확인 완료${result.deleted ? ' (삭제 확인)' : ''}`);
        showToast?.(`${result.title} 완료`, 'success');
      } else if (pending.action === 'addProduct') {
        const payload = {
          ...pending.params
        };
        const created = await supabase.addProduct(payload);
        if (isPersistedResult(created)) {
          setProducts?.(prev => [...prev, created]);
          chat.addSystemMessage(`✅ 제품 "${pending.params.name}" 등록 완료 (id: ${created.id})`);
          showToast?.(`제품 "${pending.params.name}" 추가됨`, 'success');
        } else {
          chat.addSystemMessage(`❌ 제품 "${pending.params.name}" 등록 실패`);
          showToast?.('제품 등록 실패', 'error');
        }
      } else if (pending.action === 'bulkAddProduct') {
        const {
          products: productRows
        } = pending.params;
        const results = await Promise.all(productRows.map(product => supabase.addProduct(product).then(created => ({
          ok: isPersistedResult(created),
          created,
          product
        })).catch(() => ({
          ok: false,
          created: null,
          product
        }))));
        const okList = results.filter(r => r.ok);
        const failList = results.filter(r => !r.ok);
        if (okList.length > 0) {
          setProducts?.(prev => [...prev, ...okList.map(r => r.created)]);
        }
        const summary = `✅ 제품 ${okList.length}건 등록 완료${failList.length > 0 ? ` (실패 ${failList.length}건)` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else if (pending.action === 'addCustomer') {
        const created = await supabase.addCustomer(pending.params);
        if (isPersistedResult(created)) {
          setCustomers?.(prev => [...prev, created]);
          chat.addSystemMessage(`✅ 거래처 "${pending.params.name}" 등록 완료 (id: ${created.id})`);
          showToast?.(`거래처 "${pending.params.name}" 추가됨`, 'success');
        } else {
          chat.addSystemMessage(`❌ 거래처 "${pending.params.name}" 등록 실패`);
          showToast?.('거래처 등록 실패', 'error');
        }
      } else if (pending.action === 'bulkAddCustomer') {
        const {
          customers: customerRows
        } = pending.params;
        const results = await Promise.all(customerRows.map(customer => supabase.addCustomer(customer).then(created => ({
          ok: isPersistedResult(created),
          created,
          customer
        })).catch(() => ({
          ok: false,
          created: null,
          customer
        }))));
        const okList = results.filter(r => r.ok);
        const failList = results.filter(r => !r.ok);
        if (okList.length > 0) {
          setCustomers?.(prev => [...prev, ...okList.map(r => r.created)]);
        }
        const summary = `✅ 거래처 ${okList.length}건 등록 완료${failList.length > 0 ? ` (실패 ${failList.length}건)` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else if (pending.action === 'updateProductStock') {
        const {
          productId,
          productName,
          newStock
        } = pending.params;
        const updated = await supabase.updateProduct(productId, {
          stock: newStock
        });
        if (updated) {
          setProducts?.(prev => prev.map(p => p.id === productId ? {
            ...p,
            stock: newStock
          } : p));
          chat.addSystemMessage(`✅ "${productName}" 재고 ${newStock}개로 변경 완료`);
          showToast?.(`재고 변경됨: ${productName} → ${newStock}개`, 'success');
        } else {
          chat.addSystemMessage(`❌ "${productName}" 재고 변경 실패`);
          showToast?.('재고 변경 실패', 'error');
        }
      } else if (pending.action === 'bulkUpdateProductStock') {
        const {
          updates
        } = pending.params;
        // Promise.all로 일괄 호출
        const results = await Promise.all(updates.map(u => supabase.updateProduct(u.productId, {
          stock: u.newStock
        }).then(r => ({
          ok: Boolean(r),
          update: u
        })).catch(() => ({
          ok: false,
          update: u
        }))));
        const okList = results.filter(r => r.ok);
        const failList = results.filter(r => !r.ok);
        if (okList.length > 0) {
          // setProducts 일괄 반영
          setProducts?.(prev => {
            const map = new Map(okList.map(r => [r.update.productId, r.update.newStock]));
            return prev.map(p => map.has(p.id) ? {
              ...p,
              stock: map.get(p.id)
            } : p);
          });
          // 🧠 AI 자가 학습 (bulk = 30+ 라인 한번에) — ROI 최고
          // 가드: exact match 스킵
          okList.forEach(({
            update: u
          }) => {
            if (!u?.inputName || !u?.productId) return;
            const matchedProduct = products.find(p => p.id === u.productId);
            if (!matchedProduct) return;
            if (!shouldLearn(u.inputName, matchedProduct.name)) return; // exact match 스킵
            const original = sanitizeForLearning(u.inputName);
            if (!original) return;
            const normalized = original.toLowerCase().replace(/\s+/g, '').replace(/ㅡ/g, '-');
            supabase.upsertAiLearning(original, normalized, u.productId, matchedProduct.name, u.newStock || 1, 'bulkUpdateProductStock confirm 학습').catch(e => console.warn('AI 학습 저장 실패:', e));
          });
        }
        const summary = `✅ 재고 ${okList.length}건 변경 완료${failList.length > 0 ? ` (실패 ${failList.length}건)` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else if (pending.action === 'saveOrder') {
        if (!saveOrderProp) {
          chat.addSystemMessage(`❌ 주문 저장 함수가 전달되지 않았습니다.`);
        } else {
          const {
            customerName,
            customerPhone,
            customerAddress,
            priceType,
            items,
            total,
            memo
          } = pending.params;
          // 추가 가드: 0원 단가 항목 차단 (Codex 위험 분석) — surcharge 라인은 제외
          const zeroItems = (items || []).filter(it => !it.isSurcharge && Number(it.price || 0) <= 0);
          if (zeroItems.length > 0) {
            chat.addSystemMessage(`❌ 단가 0원 항목이 있어 저장 차단됨: ${zeroItems.map(i => i.name).join(', ')}`);
            showToast?.('단가 0원 항목 차단', 'error');
            chat.resolvePendingAction(pending.id);
            setExecuting(false);
            return;
          }
          const result = await saveOrderProp({
            customer_name: customerName,
            customer_phone: customerPhone,
            customer_address: customerAddress,
            price_type: priceType,
            items,
            total_amount: total,
            memo
          });
          if (result) {
            chat.addSystemMessage(`✅ 주문 등록 완료 — "${customerName}" / ${items.length}건 / ${total.toLocaleString('ko-KR')}원${result.merged ? ' (당일 기존 주문에 병합)' : ''}`);
            showToast?.(`주문 저장: ${customerName} ${total.toLocaleString('ko-KR')}원`, 'success');
            // 🧠 AI 자가 학습: 매칭된 제품들을 ai_learning에 자동 저장
            // → 다음 번 같은 입력 시 1단계 학습 매칭으로 즉시 정확
            // 가드: autoMatched + 원문≠매칭명 (별칭/오타만 학습)
            items.forEach(it => {
              if (!it?.originalInput || !it?.id) return;
              if (!shouldLearn(it.originalInput, it.name)) return; // exact match 스킵
              const original = sanitizeForLearning(it.originalInput);
              if (!original) return;
              const normalized = original.toLowerCase().replace(/\s+/g, '').replace(/ㅡ/g, '-');
              supabase.upsertAiLearning(original, normalized, it.id, it.name, it.quantity || 1, 'saveOrder confirm 자동 학습').catch(e => console.warn('AI 학습 저장 실패:', e));
            });
          } else {
            chat.addSystemMessage(`❌ 주문 등록 실패`);
            showToast?.('주문 저장 실패', 'error');
          }
        }
      } else if (pending.action === 'updateCustomer') {
        const {
          customerId,
          customerName,
          phone,
          address,
          name: newName,
          is_blacklist
        } = pending.params;
        const patch = {};
        if (phone !== undefined) patch.phone = phone;
        if (address !== undefined) patch.address = address;
        if (newName !== undefined) patch.name = newName;
        if (is_blacklist !== undefined) patch.is_blacklist = is_blacklist;
        const updated = await supabase.updateCustomer(customerId, patch);
        if (updated) {
          // 상호 변경 시 과거 주문/저장카트/반품 이력도 새 상호로 자동 이전 (안 하면 이력 끊김)
          let movedNote = '';
          if (newName !== undefined && newName !== customerName && supabase.renameCustomerCascade) {
            const moved = await supabase.renameCustomerCascade(customerName, newName);
            const parts = [moved.orders > 0 ? `주문 ${moved.orders}건` : null, moved.carts > 0 ? `카트 ${moved.carts}건` : null, moved.returns > 0 ? `반품 ${moved.returns}건` : null].filter(Boolean);
            if (parts.length > 0) movedNote = ` (${parts.join('/')} 이력 이전)`;
          }
          setCustomers?.(prev => prev.map(c => c.id === customerId ? {
            ...c,
            ...patch
          } : c));
          chat.addSystemMessage(`✅ "${customerName}" 정보 변경 완료${movedNote}`);
          showToast?.(`거래처 수정: ${customerName}${movedNote}`, 'success');
        } else {
          chat.addSystemMessage(`❌ "${customerName}" 정보 변경 실패`);
          showToast?.('거래처 수정 실패', 'error');
        }
      } else if (pending.action === 'bulkUpdateCustomer') {
        const {
          updates
        } = pending.params;
        const results = await Promise.all(updates.map(async u => {
          const patch = {};
          if (u.phone !== undefined) patch.phone = u.phone;
          if (u.address !== undefined) patch.address = u.address;
          if (u.newName !== undefined) patch.name = u.newName;
          if (u.isBlacklist !== undefined) patch.is_blacklist = u.isBlacklist;
          try {
            const updated = await supabase.updateCustomer(u.customerId, patch);
            // 상호 변경 시 과거 주문/카트/반품 이력도 새 상호로 이전
            if (updated && u.newName !== undefined && u.newName !== u.customerName && supabase.renameCustomerCascade) {
              await supabase.renameCustomerCascade(u.customerName, u.newName);
            }
            return {
              ok: Boolean(updated),
              update: u,
              patch
            };
          } catch {
            return {
              ok: false,
              update: u,
              patch
            };
          }
        }));
        const okList = results.filter(r => r.ok);
        const failList = results.filter(r => !r.ok);
        if (okList.length > 0) {
          setCustomers?.(prev => {
            const map = new Map(okList.map(r => [r.update.customerId, r.patch]));
            return prev.map(c => map.has(c.id) ? {
              ...c,
              ...map.get(c.id)
            } : c);
          });
        }
        const blackCount = okList.filter(r => r.patch.is_blacklist === true).length;
        const renameCount = okList.filter(r => r.patch.name !== undefined).length;
        const extra = [blackCount > 0 ? `블랙 ${blackCount}` : null, renameCount > 0 ? `상호 ${renameCount}` : null].filter(Boolean).join('·');
        const summary = `✅ 거래처 ${okList.length}건 변경 완료${extra ? ` (${extra})` : ''}${failList.length > 0 ? ` · 실패 ${failList.length}건` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else if (pending.action === 'updateProductPrice') {
        const {
          productId,
          productName,
          wholesale,
          retail
        } = pending.params;
        const patch = {};
        if (wholesale != null) patch.wholesale = wholesale;
        if (retail != null) patch.retail = retail;
        const updated = await supabase.updateProduct(productId, patch);
        if (updated) {
          setProducts?.(prev => prev.map(p => p.id === productId ? {
            ...p,
            ...patch
          } : p));
          const changes = [wholesale != null ? `도매 ${wholesale.toLocaleString('ko-KR')}원` : null, retail != null ? `소비자 ${retail.toLocaleString('ko-KR')}원` : null].filter(Boolean).join(' / ');
          chat.addSystemMessage(`✅ "${productName}" 가격 변경 완료 (${changes})`);
          showToast?.(`가격 변경됨: ${productName}`, 'success');
        } else {
          chat.addSystemMessage(`❌ "${productName}" 가격 변경 실패`);
          showToast?.('가격 변경 실패', 'error');
        }
      } else if (pending.action === 'bulkUpdateProductPrice') {
        const {
          updates
        } = pending.params;
        const results = await Promise.all(updates.map(u => {
          const patch = {};
          if (u.wholesale != null) patch.wholesale = u.wholesale;
          if (u.retail != null) patch.retail = u.retail;
          return supabase.updateProduct(u.productId, patch).then(updated => ({
            ok: Boolean(updated),
            update: u,
            patch
          })).catch(() => ({
            ok: false,
            update: u,
            patch
          }));
        }));
        const okList = results.filter(r => r.ok);
        const failList = results.filter(r => !r.ok);
        if (okList.length > 0) {
          setProducts?.(prev => {
            const map = new Map(okList.map(r => [r.update.productId, r.patch]));
            return prev.map(p => map.has(p.id) ? {
              ...p,
              ...map.get(p.id)
            } : p);
          });
        }
        const summary = `✅ 가격 ${okList.length}건 변경 완료${failList.length > 0 ? ` (실패 ${failList.length}건)` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else if (pending.action === 'updateProductName') {
        const {
          productId,
          oldName,
          name
        } = pending.params;
        const updated = await supabase.updateProduct(productId, {
          name
        });
        if (updated) {
          setProducts?.(prev => prev.map(p => p.id === productId ? {
            ...p,
            name
          } : p));
          chat.addSystemMessage(`✅ 제품명 변경: "${oldName}" → "${name}"`);
          showToast?.('제품명 변경됨', 'success');
        } else {
          chat.addSystemMessage(`❌ "${oldName}" 제품명 변경 실패`);
          showToast?.('제품명 변경 실패', 'error');
        }
      } else if (pending.action === 'updateOrderContact') {
        const row = await commitOrderContact(pending.params, supabase, supabaseClient);
        setOrders?.(prev => prev.map(o => String(o.id) === String(row.id) ? {
          ...o, ...row, customerPhone: row.customer_phone, customerAddress: row.customer_address
        } : o));
        chat.addSystemMessage(`✅ 주문 ${row.id} 연락처·배송주소 저장 및 재조회 확인 완료. 거래처 기본정보와 다른 주문은 변경하지 않았습니다.`);
        showToast?.('주문 배송정보 저장 확인 완료', 'success');
      } else if (pending.action === 'updateOrderMemo') {
        const {
          orderId,
          customerName,
          memo
        } = pending.params;
        const updated = await commitOrderMemo({ orderId, memo }, supabase, supabaseClient);
        setOrders?.(prev => prev.map(o => String(o.id) === String(orderId) ? { ...o, memo: updated.memo } : o));
        chat.addSystemMessage(`✅ 주문 ${orderId} (${customerName}) 메모 저장·재조회 확인 완료`);
        showToast?.('주문 메모 저장 확인됨', 'success');
      } else if (pending.action === 'markOrderPaid') {
        const {
          orderId,
          customerName,
          method,
          amount
        } = pending.params;
        const order = orders.find(o => String(o.orderNumber || o.id) === String(orderId)) || null;
        const res = await supabase.syncOrderPaidRecord(orderId, method, order, customers);
        if (res?.success === true) {
          await verifyOrderPaid(orderId, supabaseClient);
          const label = {
            card: '카드',
            cash: '현금',
            transfer: '계좌이체',
            other: '기타'
          }[method] || method;
          chat.addSystemMessage(`✅ "${customerName}" 주문(${orderId}) 완불 처리 완료 — ${Number(amount || 0).toLocaleString('ko-KR')}원 (${label})`);
          showToast?.('완불 처리됨', 'success');
        } else {
          const reason = res?.reason === 'no_customer' ? '거래처 매핑 실패 (완불 기록 안 됨)' : res?.reason === 'partial_payment' ? '입금 이력은 저장됐지만 정산 반영이 실패했습니다. 재실행 전에 정산 내역을 확인하세요.' : '완불 처리 실패 — 정산 내역을 확인하세요.';
          chat.addSystemMessage(`❌ ${reason}`);
          showToast?.(reason, 'error');
        }
      } else if (pending.action === 'createReturn') {
        const {
          customerName,
          itemName,
          quantity,
          row
        } = pending.params;
        const saved = await supabase.addCustomerReturn(row);
        if (isPersistedResult(saved)) {
          chat.addSystemMessage(`✅ "${customerName}" ${itemName} ${quantity}개 반품 처리 완료 (주문 ${row.order_number})`);
          showToast?.('반품 처리됨', 'success');
        } else {
          chat.addSystemMessage(`❌ ${itemName} 반품 처리 실패`);
          showToast?.('반품 처리 실패', 'error');
        }
      } else if (pending.action === 'bulkUpdateProductName') {
        const {
          updates
        } = pending.params;
        const results = await Promise.all(updates.map(u => supabase.updateProduct(u.productId, {
          name: u.name
        }).then(r => ({
          ok: Boolean(r),
          u
        })).catch(() => ({
          ok: false,
          u
        }))));
        const okList = results.filter(r => r.ok);
        const failCount = results.length - okList.length;
        if (okList.length > 0) {
          setProducts?.(prev => {
            const map = new Map(okList.map(r => [r.u.productId, r.u.name]));
            return prev.map(p => map.has(p.id) ? {
              ...p,
              name: map.get(p.id)
            } : p);
          });
        }
        const summary = `✅ 제품명 ${okList.length}건 변경 완료${failCount > 0 ? ` (실패 ${failCount}건)` : ''}`;
        chat.addSystemMessage(summary);
        showToast?.(summary, okList.length > 0 ? 'success' : 'error');
      } else {
        throw new Error('지원되지 않는 작업입니다. 실행하지 않았습니다.');
      }
    } catch (e) {
      chat.addSystemMessage(`❌ 오류: ${e.message || e}`);
      showToast?.(`실행 중 오류: ${e.message || e}`, 'error');
    } finally {
      executingRef.current = false;
      setExecuting(false);
      if (draft) setDraft(null);
      else chat.resolvePendingAction(pending.id);
    }
  };
  const handleCancelAction = pending => {
    const labelMap = {
      addProduct: `제품 "${pending.params.name}" 등록`,
      addCustomer: `거래처 "${pending.params.name}" 등록`,
      bulkAddProduct: `제품 ${pending.params.products?.length || 0}건 일괄 등록`,
      bulkAddCustomer: `거래처 ${pending.params.customers?.length || 0}건 일괄 등록`,
      updateProductStock: `"${pending.params.productName}" 재고 변경`,
      updateProductPrice: `"${pending.params.productName}" 가격 변경`,
      bulkUpdateProductPrice: `가격 ${pending.params.updates?.length || 0}건 일괄 변경`,
      updateProductName: `"${pending.params.oldName}" 제품명 변경`,
      bulkUpdateProductName: `제품명 ${pending.params.updates?.length || 0}건 일괄 변경`,
      updateOrderContact: `주문 ${pending.params.orderId} 배송정보`,
      updateOrderMemo: `주문 ${pending.params.orderId} 메모`,
      saveOrder: `"${pending.params.customerName}" 주문 등록`,
      updateCustomer: `"${pending.params.customerName}" 정보 수정`,
      bulkUpdateCustomer: `거래처 ${pending.params.updates?.length || 0}건 정보 일괄 변경`
    };
    const extra = chat.pendingActions.length > 1 ? ` 외 ${chat.pendingActions.length - 1}건` : '';
    chat.addSystemMessage(`↩️ ${labelMap[pending.action] || pending.action}${extra} 취소됨`);
    // 잘못 인식돼 여러 건이 큐에 쌓였어도 한 번에 닫는다 (1개씩 제거 시 다음 모달이 떠서 "안 닫힘" 현상 방지)
    chat.clearPendingActions();
  };
  const [showSettings, setShowSettings] = useState(false);
  // 전체 AI 데이터 초기화 (대화 + 캐시 + 사용 빈도 + RFM 임계값)
  // Codex 로그인과 선택 모델은 유지
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const handleResetAll = () => {
    try {
      // 대화 히스토리
      chat.clear();
      // 답변 캐시
      chat.clearCache();
      // 사용 빈도
      localStorage.removeItem('pos_ai_quick_prompts_usage_v1');
      // RFM 임계값
      localStorage.removeItem('pos_ai_rfm_thresholds_v1');
      // 저장된 인사이트 (Phase 5 예약 키)
      localStorage.removeItem('pos_ai_insights_v1');
      showToast?.('AI 데이터를 모두 초기화했습니다', 'success');
    } catch (e) {
      showToast?.(`초기화 실패: ${e.message}`, 'error');
    } finally {
      setShowResetConfirm(false);
      setShowSettings(false);
    }
  };

  // 헤더 우측 액션 버튼 묶음
  const rightActions = <>
      <MovisConnection onChange={setConnection} busy={chat.isLoading} active={isActive} />
      <button type="button" onClick={() => setShowSettings(true)} className="p-2 rounded hover:bg-cyan-500/10 transition-colors" aria-label="AI 설정" title="AI 설정" style={{
      color: 'var(--jarvis-text-muted)'
    }}>
        <Settings className="w-4 h-4" />
      </button>
    </>;
  return <div className="ai-analytics-root movis-v2 flex flex-col h-full min-h-0 overflow-hidden relative" style={{
    perspective: 'var(--jarvis-perspective)',
    opacity: 1,
    transition: 'opacity 1100ms cubic-bezier(0.4, 0, 0.2, 1)'
  }}>
      <MovisBoot />
      <div className="flex flex-col h-full overflow-hidden">

      {/* 우주 배경 제거 — 사용자 요청: 스페이스 블랙 + 양자 sphere만 */}

      {/* JARVIS 헤더 */}
      <JarvisHeader counts={{
        orders: orders.length,
        customers: customers.length,
        products: products.length
      }} rightActions={rightActions} onBack={() => setCurrentPage?.('dashboard')} onSidebarToggle={() => window.dispatchEvent(new CustomEvent('toggle-sidebar'))} />

      {/* 설정 모달 */}
      {showSettings && <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setShowSettings(false)}>
          <div className="motion-modal-panel movis-glass-card max-w-md w-full p-4 sm:p-6 min-w-0 modal-card-safe" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold flex items-center gap-2 movis-text-primary min-w-0">
                <Settings className="w-5 h-5" />
                AI 설정
              </h3>
              <button onClick={() => setShowSettings(false)} className="p-2 rounded hover:bg-cyan-500/10 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="닫기">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="movis-settings-note">ChatGPT 구독으로 동작하는 MOVIS Intelligence입니다. 모델과 사용량은 상단의 Codex 연결에서 확인하세요. 기본 음성 합성과 자동 음성 전송은 제거했습니다.</div>
            {/* 데이터 관리 섹션 */}
            <div className="border-t border-cyan-400/20 pt-4 mb-4">
              <label className="block text-sm font-semibold mb-2 flex items-center gap-2 movis-text-primary">
                <Trash2 className="w-4 h-4" />
                데이터 관리
              </label>
              <div className="space-y-2">
                <button onClick={() => {
                chat.clear();
                showToast?.('대화 히스토리 삭제됨', 'success');
                setShowSettings(false);
              }} className="w-full text-left px-3 py-2 rounded-lg border border-cyan-400/20 hover:bg-cyan-500/10 text-sm flex items-center justify-between gap-2">
                  <span>💬 대화 히스토리만 지우기</span>
                  <span className="text-[10px] text-[var(--jarvis-text-muted)]">{chat.messages.length}개</span>
                </button>
                <button onClick={() => {
                chat.clearCache();
                showToast?.('답변 캐시 비움', 'success');
                setShowSettings(false);
              }} className="w-full text-left px-3 py-2 rounded-lg border border-cyan-400/20 hover:bg-cyan-500/10 text-sm">
                  새 엔진 대화 시작
                </button>
                <button onClick={() => setShowResetConfirm(true)} className="w-full text-left px-3 py-2 rounded-lg border border-cyan-400/20 bg-red-500/10 text-rose-400 hover:bg-red-500/15 text-sm font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                  🗑️ 전체 AI 데이터 초기화
                </button>
              </div>
              <div className="text-[10px] text-[var(--jarvis-text-muted)] mt-2 break-words leading-snug">
                ⚠️ 전체 초기화: 대화 + 캐시 + 사용 빈도 + RFM 임계값 + 인사이트 모두 삭제 (Codex 로그인과 선택 모델은 유지)
              </div>
            </div>

            <div className="text-[11px] text-[var(--jarvis-text-muted)] border-t border-cyan-400/20 pt-4 break-words leading-snug">
              연결 자격 증명은 PC 연결 프로그램에서 관리합니다. 무비스 화면에는 OpenAI API 키를 저장하지 않습니다.
            </div>
          </div>
        </MotionBackdrop>}

      {/* 전체 초기화 확인 다이얼로그 */}
      <ConfirmDialog isOpen={showResetConfirm} title="모든 AI 데이터를 초기화할까요?" message={`다음 항목이 모두 삭제됩니다:\n\n• 대화 히스토리 ${chat.messages.length}개\n• 답변 캐시\n• 추천 질문 사용 빈도\n• RFM 임계값 설정\n• 저장된 인사이트\n\n(Codex 로그인과 선택 모델은 유지됩니다)\n\n되돌릴 수 없습니다.`} confirmText="🗑️ 전체 초기화" cancelText="취소" destructive onConfirm={handleResetAll} onCancel={() => setShowResetConfirm(false)} />

      {/* 메인 채팅 — z축 0 중경 */}
      <div className="flex-1 min-h-0 relative" style={{
        zIndex: 5
      }}>
        <ChatPanel onRegister={startRegistration} active={isActive} messages={chat.messages} onSend={chat.send} isLoading={chat.isLoading} loadingStep={chat.loadingStep} loadingSteps={chat.loadingSteps} onClear={chat.clear} onCancel={chat.cancel} onSendImage={chat.sendImage} onCertRegister={handleCertRegister} customers={customers} disabled={chat.pendingActions.length > 0} streamingText={chat.streamingText} connection={connection} dataState={chat.dataState} awaitingConfirmation={chat.pendingActions.length > 0} />
      </div>

      {isActive && registration && ['addProduct','saveOrder'].includes(registration.action) && <RegistrationDialog
        key={registration.id} pending={registration} products={products} customers={customers}
        executing={executing} onConfirm={handleExecuteAction}
        onCancel={() => draft ? setDraft(null) : handleCancelAction(registration)}
        remaining={draft ? 1 : chat.pendingActions.length}
        onSkip={() => chat.resolvePendingAction(registration.id)} />}
      {chat.pendingActions.length > 0 && !['saveOrder','addProduct'].includes(chat.pendingActions[0].action) && (() => {
        const pending = chat.pendingActions[0];
        const titleMap = {
          storeReorder: { title: '스토어 재주문 목록 확인', Icon: Package },
          addProduct: {
            title: '제품 등록 확인',
            Icon: Package
          },
          addCustomer: {
            title: '거래처 등록 확인',
            Icon: Users
          },
          bulkAddProduct: {
            title: '제품 일괄 등록 확인',
            Icon: Package
          },
          bulkAddCustomer: {
            title: '거래처 일괄 등록 확인',
            Icon: Users
          },
          updateProductStock: {
            title: '재고 변경 확인',
            Icon: Package
          },
          updateProductPrice: {
            title: '가격 변경 확인',
            Icon: DollarSign
          },
          bulkUpdateProductPrice: {
            title: '가격 일괄 변경 확인',
            Icon: DollarSign
          },
          saveOrder: {
            title: '주문 등록 확인',
            Icon: Truck
          },
          updateOrderContact: { title: '주문 연락처·배송지 수정 확인', Icon: Truck },
          updateCustomer: {
            title: '거래처 정보 수정 확인',
            Icon: Users
          },
          bulkUpdateCustomer: {
            title: '거래처 정보 일괄 변경 확인',
            Icon: Users
          },
          bulkUpdateProductStock: {
            title: '재고 일괄 변경 확인',
            Icon: PackageX
          },
          revertProductPrice: {
            title: '가격 원복 확인',
            Icon: DollarSign
          },
          bulkUpdateProductName: {
            title: '제품명 일괄 변경 확인',
            Icon: Package
          },
          markOrderPaid: {
            title: '완불(입금) 처리 확인',
            Icon: Wallet
          },
          createReturn: {
            title: '반품 처리 확인',
            Icon: Undo2
          }
        };
        const meta = (pending.action === 'posWorkflow' ? { title: `${POS_WORKFLOWS[pending.params.tool]?.title || '업무'} 확인`, Icon: Truck } : titleMap[pending.action]) || {
          title: '작업 확인',
          Icon: AlertTriangle
        };
        const Icon = meta.Icon;
        return <MotionBackdrop className="motion-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={() => {
          if (!executing) handleCancelAction(pending);
        }}>
            <div className="mv-review motion-modal-panel movis-glass-card max-w-lg sm:max-w-xl w-full p-5 sm:p-7 min-w-0 modal-card-safe" onClick={e => e.stopPropagation()}>
              <div className="flex items-center gap-3 mb-5 movis-text-primary">
                <Icon className="w-6 h-6 sm:w-7 sm:h-7 text-[var(--jarvis-cyan)] flex-shrink-0" />
                <h3 className="text-xl sm:text-2xl font-bold flex-1 min-w-0">{meta.title}</h3>
                {chat.pendingActions.length > 1 && <span className="flex-shrink-0 px-2.5 py-1 rounded-full text-xs font-bold" style={{
                background: 'rgba(0,212,255,0.15)',
                color: 'var(--jarvis-cyan)',
                border: '1px solid rgba(0,212,255,0.3)'
              }}>
                    확인 대기 {chat.pendingActions.length}건 · 1번째
                  </span>}
              </div>
              <div className="bg-[#0f1a2d]/70 border border-cyan-400/20 rounded-xl p-4 sm:p-5 mb-5 text-base sm:text-lg whitespace-pre-line break-words leading-relaxed max-h-[40vh] overflow-y-auto">
                {pending.preview}
              </div>
              {pending.warnings.length > 0 && <div className="bg-amber-500/10 border border-amber-400/25 rounded-xl p-4 mb-5">
                  {pending.warnings.map((w, i) => <div key={i} className="flex items-start gap-2 text-sm text-amber-300 break-words leading-relaxed">
                      <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>)}
                </div>}
              <div className="text-xs sm:text-sm text-[var(--jarvis-text-muted)] mb-5 break-words leading-snug">
                {pending.action === 'storeReorder' ? '💡 [실행] 누르면 이 브라우저의 재주문 목록에 저장됩니다.' : '💡 [실행] 누르면 Supabase에 즉시 저장됩니다. 잘못된 경우 관리자 페이지에서 수정/삭제 가능합니다.'}
              </div>
              <div className="flex gap-3">
                <button onClick={() => handleExecuteAction(pending)} disabled={executing} className="flex-1 flex items-center justify-center gap-2 py-3 sm:py-3.5 rounded-xl bg-[var(--jarvis-cyan)] text-[#050b18] font-bold text-base sm:text-lg hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50">
                  <Check className="w-5 h-5" />
                  {executing ? '실행 중...' : '✅ 실행'}
                </button>
                {chat.pendingActions.length > 1 && <button onClick={() => chat.resolvePendingAction(pending.id)} disabled={executing} className="px-4 py-3 sm:py-3.5 rounded-xl border border-cyan-400/25 text-sm sm:text-base font-medium hover:bg-cyan-500/10 active:scale-[0.98] transition-all disabled:opacity-50 whitespace-nowrap" title="이 건만 건너뛰고 다음 건으로">
                    건너뛰기
                  </button>}
                <button onClick={() => handleCancelAction(pending)} disabled={executing} className="px-5 py-3 sm:py-3.5 rounded-xl border border-cyan-400/25 text-base sm:text-lg font-medium hover:bg-cyan-500/10 active:scale-[0.98] transition-all disabled:opacity-50 whitespace-nowrap">
                  {chat.pendingActions.length > 1 ? '전체 취소' : '취소'}
                </button>
              </div>
            </div>
          </MotionBackdrop>;
      })()}
      </div>
    </div>;
}
