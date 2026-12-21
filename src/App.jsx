import { prepareCustomerReorder } from '@/lib/customerReorder';
import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import AppLayout from '@/components/layout/AppLayout';
import Toast from '@/components/ui/Toast';

import Dashboard from '@/pages/Dashboard';
import MainPOS from '@/pages/MainPOS';
import TextAnalyze from '@/pages/TextAnalyze';
import OrderHistory from '@/pages/OrderHistory';
import MemosPage from '@/pages/MemosPage';
import OrderDetail from '@/pages/OrderDetail';
import SavedCarts from '@/pages/SavedCarts';
import SaveCartModal from '@/pages/SaveCartModal';
import QuickCalculator from '@/pages/QuickCalculator';
import NotificationSettings from '@/pages/NotificationSettings';
import CommandBar from '@/components/CommandBar';
import StoreOrderAlerts, { playAlertSound, prepareAlertSound } from '@/components/StoreOrderAlerts';
import StoreSyncAlert from '@/components/StoreSyncAlert';
import SystemDiagnostics from '@/pages/SystemDiagnostics';
import ReservationAlertBar from '@/components/ReservationAlertBar';

import ChunkErrorBoundary from '@/components/ChunkErrorBoundary';
// 결제 관련 페이지는 lazy load (exceljs + html-to-image 포함된 무거운 chunk)
const AdminPage = lazy(() => import('@/pages/AdminPage'));
const ShippingLabel = lazy(() => import('@/pages/ShippingLabel'));
const CustomerList = lazy(() => import('@/pages/CustomerList'));
const BurnwayStock = lazy(() => import('@/pages/BurnwayStock'));
const StockOverview = lazy(() => import('@/pages/StockOverview'));
const PaymentsContainer = lazy(() => import('@/pages/PaymentsContainer'));
const InvoicesContainer = lazy(() => import('@/pages/InvoicesContainer'));
const AIAnalytics = lazy(() => import('@/pages/AIAnalytics'));
const SmartStoreOrders = lazy(() => import('@/pages/SmartStoreOrders'));
const PurchaseOrders = lazy(() => import('@/pages/PurchaseOrders'));
const SupplierPrices = lazy(() => import('@/pages/SupplierPrices'));
const SupplierLedger = lazy(() => import('@/pages/SupplierLedger'));

import { supabase, supabaseClient } from '@/lib/supabase';
import { validateCoreData, POS_CONNECTION_EVENT } from '@/lib/posConnection';
import { cacheEmergencyCatalog, prepareEmergencyCart, readEmergencyDrafts, removeEmergencyDraft } from '@/lib/posEmergency';
import { storeShareAddress, storeShareSetupHost } from '@/lib/posStoreShare';
import EmergencyOrdersModal from '@/components/EmergencyOrdersModal';
import OrderBackupModal from '@/components/OrderBackupModal';
import SupabaseRestartModal from '@/components/SupabaseRestartModal';
import ServerConnectionFeedback from '@/components/ServerConnectionFeedback';
import usePosOrderBackup from '@/hooks/usePosOrderBackup';
import StoreShareModal from '@/components/StoreShareModal';
import usePosStoreShare from '@/hooks/usePosStoreShare';
import { subscribePosChanges, mergePosChange } from '@/lib/posRealtime';
import { realtimeDiagnostic, recordDiagnostic } from '@/lib/systemDiagnostics.mjs';
import { exchangeOrderOrigins } from '@/lib/orderReturns';
import { createOrderArrivalTracker } from '@/lib/orderArrival';
import { priceData } from '@/lib/priceData';
import { formatPrice, getTodayKST, toDateKST } from '@/lib/utils';
import { isOrderPending } from '@/lib/orderStatus';
import { mergeOrderMemos, loadedCustomerMemo, confirmSavedCart } from '@/lib/cartOrderContext';

// 자체 레이아웃(h-full 루트)을 쓰는 페이지 — AppLayout.jsx의 fullScreenPages와 동일하게 유지.
// 이 페이지들만 flex-1 래퍼로 감싸 알림바 위 겹침을 방지한다 (2026-07-24).
const FULLSCREEN_PAGES = new Set(['pos', 'orders', 'customers', 'saved-carts', 'stock', 'shipping', 'burnway-stock', 'ai-order', 'ai-analytics', 'smartstore']);

export default function App() {
  // ─── Navigation ───────────────────────────────────────────────
  // 현재 페이지를 세션에 보존 → lazy 청크 404로 ChunkErrorBoundary가 자동 새로고침해도
  // 대시보드로 튕기지 않고 보던 페이지(스토어/MOVIS 등)로 복귀. (2026-06-11 fix)
  const [currentPage, setCurrentPageRaw] = useState(() => {
    if (!navigator.onLine) return 'pos';
    try { return sessionStorage.getItem('pos_current_page') || 'dashboard'; } catch { return 'dashboard'; }
  });
  const setCurrentPage = useCallback((page) => {
    setCurrentPageRaw((prev) => {
      const next = typeof page === 'function' ? page(prev) : page;
      try { sessionStorage.setItem('pos_current_page', next); } catch { /* noop */ }
      return next;
    });
  }, []);
  const [movisVisited, setMovisVisited] = useState(currentPage === 'ai-analytics');
  useEffect(() => { if (currentPage === 'ai-analytics') setMovisVisited(true); }, [currentPage]);
  const [jsrTab, setJsrTab] = useState('lent');
  const [aiOrderText, setAiOrderText] = useState('');
  // 명세서 페이지로 점프 시 자동 선택할 업체 ID (페이먼트/업체관리 → 명세서 cross-navigation)
  const [invoicesInitialCustomerId, setInvoicesInitialCustomerId] = useState(null);
  const goToInvoices = useCallback((customerId = null) => {
    setInvoicesInitialCustomerId(customerId);
    setCurrentPage('invoices');
  }, []);

  // ─── Core data ────────────────────────────────────────────────
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [orderReadAt, setOrderReadAt] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [savedCarts, setSavedCarts] = useState([]);
  const [aiLearningData, setAiLearningData] = useState([]);
  const [supabaseConnected, setSupabaseConnected] = useState(false);
  const [connectionProblem, setConnectionProblem] = useState(() => navigator.onLine ? 'checking' : 'offline');
  useEffect(() => {
    if (connectionProblem !== 'checking') window.dispatchEvent(new Event('pos-initial-read-settled'));
  }, [connectionProblem]);
  const [completedReads, setCompletedReads] = useState(0);
  const [connectionRetrying, setConnectionRetrying] = useState(false);
  const [emergencyOrdersOpen, setEmergencyOrdersOpen] = useState(false);
  const [orderBackupOpen, setOrderBackupOpen] = useState(false);
  const [restartHelpOpen, setRestartHelpOpen] = useState(false);
  const orderBackup = usePosOrderBackup();
  const captureOrderBackup = orderBackup.capture;
  const [emergencyOrderCount, setEmergencyOrderCount] = useState(() => readEmergencyDrafts().length);
  const [storeShareHost, setStoreShareHost] = useState(() => {
    try { return localStorage.getItem('move-pos-store-share-host') || ''; } catch { return ''; }
  });
  const [storeShareOpen, setStoreShareOpen] = useState(false);
  useEffect(() => {
    function openStoreShareSetup() {
      const host = storeShareSetupHost(window.location.hash);
      if (!host) return;
      setStoreShareHost(host);
      setStoreShareOpen(true);
      try { localStorage.setItem('move-pos-store-share-host', host); } catch { /* optional hint */ }
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', pathname + search);
    }
    openStoreShareSetup();
    window.addEventListener('hashchange', openStoreShareSetup);
    return () => window.removeEventListener('hashchange', openStoreShareSetup);
  }, []);
  const storeShare = usePosStoreShare({
    orders, orderReadAt, online: supabaseConnected && !connectionProblem, draftCount: emergencyOrderCount,
  });
  const refreshEmergencyOrderCount = useCallback(() => setEmergencyOrderCount(readEmergencyDrafts().length), []);
  useEffect(() => {
    window.addEventListener('storage', refreshEmergencyOrderCount);
    return () => window.removeEventListener('storage', refreshEmergencyOrderCount);
  }, [refreshEmergencyOrderCount]);
  useEffect(() => {
    if (supabaseConnected && !connectionProblem && products !== priceData) cacheEmergencyCatalog(products);
  }, [supabaseConnected, connectionProblem, products]);
  const connectionRecovery = useRef({ active: true, retry: null });
  const coreData = useRef(null);
  coreData.current = { orders, products, customers, savedCarts };
  const orderArrivals = useRef(createOrderArrivalTracker());
  const customersRef = useRef(customers);
  useEffect(() => { customersRef.current = customers; }, [customers]);
  useEffect(() => {
    const unlock = () => prepareAlertSound();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  }, []);

  // ─── POS state ────────────────────────────────────────────────
  const [cart, setCart] = useState([]);

  // ─── Global Undo System ──────────────────────────────────────
  // Each undo entry: { type, undo: async () => void, label: string, toast?: boolean }
  const undoStackRef = useRef([]);
  const MAX_UNDO = 20;
  // 보이는 실행취소 스낵바 (데스크탑 Ctrl+Z + 태블릿/폰 터치 공용) { id, label }
  const [undoHint, setUndoHint] = useState(null);
  const undoHintTimerRef = useRef(null);
  const undoSeqRef = useRef(0);

  const pushUndo = useCallback((entry) => {
    undoStackRef.current = [
      ...undoStackRef.current.slice(-(MAX_UNDO - 1)),
      entry,
    ];
    // 스낵바는 삭제류 작업에만 노출 (제품 추가/수정·재고·단가 등 비삭제 작업은 Ctrl+Z만 가능, 노이즈 방지).
    // toast:true면 강제 노출, toast:false면 강제 숨김.
    const showHint = entry?.toast === true
      || (entry?.toast !== false && /delete/i.test(String(entry?.type || '')));
    if (showHint) {
      const id = ++undoSeqRef.current;
      setUndoHint({ id, label: entry?.label || '작업' });
      if (undoHintTimerRef.current) clearTimeout(undoHintTimerRef.current);
      undoHintTimerRef.current = setTimeout(() => {
        setUndoHint((cur) => (cur && cur.id === id ? null : cur));
      }, 10000);
    }
  }, []);

  // Cart wrapper that auto-pushes undo (스낵바는 띄우지 않음 — Ctrl+Z만 가능)
  const setCartWithHistory = useCallback((newCartOrUpdater) => {
    setCart((prev) => {
      const next = typeof newCartOrUpdater === 'function'
        ? newCartOrUpdater(prev)
        : newCartOrUpdater;
      const snapshot = prev;
      pushUndo({
        type: 'cart',
        label: '장바구니 변경',
        toast: false,
        undo: () => setCart(snapshot),
      });
      return next;
    });
  }, [pushUndo]);

  const [priceType, setPriceType] = useState('wholesale');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('전체');
  const [loadedCustomer, setLoadedCustomer] = useState(null);

  // ─── Modal / overlay state ────────────────────────────────────
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [detailOrderList, setDetailOrderList] = useState([]);
  const [detailDirection, setDetailDirection] = useState(0);
  const [showSaveCartModal, setShowSaveCartModal] = useState(false);
  const [saveCartCustomerOverride, setSaveCartCustomerOverride] = useState(null);
  const [showQuickCalc, setShowQuickCalc] = useState(false);
  const [showCommandBar, setShowCommandBar] = useState(false);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [savingStep, setSavingStep] = useState('');

  // ─── Toast ────────────────────────────────────────────────────
  const [toast, setToast] = useState({ message: '', type: 'info' });

  // ─── Notification settings (persisted to localStorage) ────────
  const [notificationSettings, setNotificationSettings] = useState(() => {
    try {
      const saved = localStorage.getItem('notificationSettings');
      return saved
        ? JSON.parse(saved)
        : { enabled: false, schedule: [], defaultMessage: '', daysBeforeReminder: [] };
    } catch {
      return { enabled: false, schedule: [], defaultMessage: '', daysBeforeReminder: [] };
    }
  });

  // ─── Helpers ──────────────────────────────────────────────────
  const showToast = useCallback((message, type = 'info') => {
    setToast({ message, type });
  }, []);

  // 실행취소 실행 (Ctrl+Z 키 + 스낵바 버튼 공용)
  const performUndo = useCallback(async () => {
    if (undoHintTimerRef.current) clearTimeout(undoHintTimerRef.current);
    setUndoHint(null);
    if (undoStackRef.current.length === 0) {
      showToast('되돌릴 작업이 없습니다', 'info');
      return;
    }
    const entry = undoStackRef.current.pop();
    try {
      await entry.undo();
      showToast(`복원됨: ${entry.label}`, 'success');
    } catch (err) {
      console.error('Undo failed:', err);
      showToast('복원에 실패했습니다', 'error');
    }
  }, [showToast]);

  // ─── Persist notification settings ───────────────────────────
  useEffect(() => {
    localStorage.setItem('notificationSettings', JSON.stringify(notificationSettings));
  }, [notificationSettings]);

  // ─── Ctrl+K Command Bar + Ctrl+Z Global Undo ────────────────
  useEffect(() => {
    const handleKeyDown = async (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setShowCommandBar(prev => !prev);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
          return;
        }
        e.preventDefault();
        await performUndo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [performUndo]);

  // ─── Format order: snake_case → camelCase (이전 버전과 동일) ──
  const formatOrder = useCallback((o) => ({
    ...o,
    orderNumber: o.id,
    createdAt: o.created_at,
    customerName: o.customer_name,
    customerPhone: o.customer_phone,
    customerAddress: o.customer_address || '',
    priceType: o.price_type,
    totalAmount: o.total || o.total_amount || 0,
    totalReturned: o.total_returned || 0,
    returns: o.returns || [],
    memoChecked: o.memo_checked || false,
    items: o.items || [],
  }), []);

  // ─── Core data and automatic reconnection ───────────────────
  useEffect(() => {
    const recovery = connectionRecovery.current;
    const failures = new Map();
    let disposed = false;
    let pending = null;
    let lastAttemptAt = 0;
    const invalidateReads = () => {
      pending?.abort();
      pending = null;
      recovery.reads?.abort();
    };
    let hadSnapshot = false;
    let hadFailure = false;
    let retryTimer;
    let retryDelay = 5000;
    let nextAttemptAt = 0;

    const cancelRetry = () => clearTimeout(retryTimer);
    function scheduleRetry() {
      cancelRetry();
      if (disposed || !navigator.onLine) return;
      // 여러 단말의 재접속 요청이 한 시점에 몰리지 않도록 한다.
      const delay = Math.min(300000, retryDelay * (1 + Math.random() * 0.2));
      nextAttemptAt = Date.now() + delay;
      retryTimer = setTimeout(loadData, delay);
      retryDelay = Math.min(300000, retryDelay * (retryDelay === 5000 ? 3 : 2));
    }

    async function loadData() {
      if (disposed || pending || !recovery.active || !navigator.onLine) return;
      cancelRetry();
      const attempt = new AbortController();
      const { signal } = attempt;
      pending = attempt;
      lastAttemptAt = Date.now();
      setConnectionRetrying(true);
      setCompletedReads(0);
      const track = async request => {
        const rows = await request;
        if (!signal.aborted && Array.isArray(rows)) setCompletedReads(count => count + 1);
        return rows;
      };
      try {
        if (hadFailure && !await supabase.probePOSConnection({ signal })) throw new Error('데이터 서버 미응답');
        if (disposed || signal.aborted || !navigator.onLine) return;
        const previous = coreData.current;
        const [nextOrders, nextProducts, nextCustomers, nextCarts] = await Promise.all([
          track(supabase.getOrders({ signal })), track(supabase.getProducts({ signal })),
          track(supabase.getCustomers({ signal })), track(supabase.getSavedCarts({ signal })),
        ]);
        if (disposed || signal.aborted || !navigator.onLine) return;
        if (nextOrders && coreData.current.orders === previous.orders) captureOrderBackup(nextOrders);
        validateCoreData(nextOrders, nextProducts, nextCustomers, nextCarts);

        const formattedOrders = nextOrders.map(formatOrder);
        if (nextProducts.length === 0) cacheEmergencyCatalog(nextProducts);
        // 조회 중 다른 작업에서 갱신한 화면 데이터는 이전 응답으로 덮어쓰지 않는다.
        setOrders(current => current === previous.orders ? formattedOrders : current);
        setOrderReadAt(Date.now());
        setProducts(current => current === previous.products ? (nextProducts.length ? nextProducts : priceData) : current);
        setCustomers(current => current === previous.customers ? nextCustomers : current);
        setSavedCarts(current => current === previous.savedCarts ? nextCarts : current);
        if (!hadSnapshot) {
          orderArrivals.current.baseline(nextOrders);
          supabase.getAiLearning().then(data => { if (!disposed && data) setAiLearningData(data); });
        }
        hadSnapshot = true;
        hadFailure = false;
        failures.clear();
        retryDelay = 5000;
        recovery.reads = new AbortController();
        recovery.active = false;
        setSupabaseConnected(true);
        setConnectionProblem(null);
      } catch (error) {
        if (disposed || signal.aborted) return;
        hadFailure = true;
        setConnectionProblem(navigator.onLine ? 'server' : 'offline');
        if (!hadSnapshot) setProducts(current => current.length ? current : priceData);
        scheduleRetry();
      } finally {
        if (pending === attempt) {
          pending = null;
          if (!disposed) setConnectionRetrying(false);
        }
      }
    }

    function onResult(event) {
      if (disposed || recovery.active) return;
      const { result, resource } = event.detail || {};
      if (result === 'success') failures.delete(resource);
      if (result !== 'failure') return;
      // 오래 전 한 번 실패한 조회가 다음 장애 판단에 계속 남지 않게 한다.
      const now = Date.now();
      for (const [key, value] of failures) if (now - value.at > 150_000) failures.delete(key);
      const repeated = failures.has(resource);
      failures.set(resource, { at: now });
      if (!repeated && failures.size < 2) return;
      invalidateReads();
      setCompletedReads(0);
      hadFailure = true;
      recovery.active = true;
      setConnectionProblem(navigator.onLine ? 'server' : 'offline');
      scheduleRetry();
    }

    function onOffline() {
      cancelRetry();
      invalidateReads();
      setConnectionRetrying(false);
      recovery.active = true;
      hadFailure = true;
      setConnectionProblem('offline');
    }

    function onOnline() {
      if (!navigator.onLine || pending) return;
      invalidateReads();
      recovery.active = true;
      setConnectionProblem('checking');
      void loadData();
    }

    const onVisible = (event) => {
      if (document.hidden || !navigator.onLine || !recovery.active ||
          (event.type === 'pageshow' && !event.persisted)) return;
      // 모바일 잠금 중 정지된 타이머와 이전 통신망의 오래된 요청을 기다리지 않는다.
      const now = Date.now();
      if (pending && now - lastAttemptAt >= 15_000) {
        invalidateReads();
        hadFailure = true;
      }
      if (now >= nextAttemptAt || now - lastAttemptAt >= 15_000) void loadData();
    };
    recovery.retry = loadData;
    window.addEventListener(POS_CONNECTION_EVENT, onResult);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    if (navigator.onLine) void loadData();
    else onOffline();

    return () => {
      disposed = true;
      cancelRetry();
      recovery.retry = null;
      recovery.active = true;
      window.removeEventListener(POS_CONNECTION_EVENT, onResult);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      invalidateReads();
    };
  }, [formatOrder, captureOrderBackup]);

  // ─── 스마트스토어 메뉴 배지 ────────────────────────────────────
  // 처리 대기(배송 전 미처리) 주문 건수, 날짜 무관.
  // 갱신 경로 3개: 마운트 / 60초 폴링 / 탭 복귀.
  // 탭 복귀가 핵심 — 크롬이 백그라운드 탭 타이머를 얼려서 폴링만 믿으면
  // 안 보는 사이 들어온 주문이 배지에 안 잡힌다 (2026-07-22 사고).
  const [smartstoreCount, setSmartstoreCount] = useState(0);
  const smartstoreCheck = useRef({ pending: false, nextAt: 0 });
  const refreshSmartstoreCount = useCallback(async () => {
    const check = smartstoreCheck.current;
    if (!navigator.onLine || check.pending || Date.now() < check.nextAt) return;
    check.pending = true;
    try {
      // 배지 카운트는 isOrderPending 판정만 하므로 필요한 컬럼만 (raw_payload 제외 → 폴링 가볍게)
      const list = await supabase.getExternalOrders({ limit: 200, select: 'id,order_status,internal_order_id,naver_dispatch_succeeded_at', strict: true });
      // 결제완료/발주확인 등 아직 처리 안 한 주문 (배송중/종결 제외). 옛 미처리 주문도 포함.
      setSmartstoreCount((list || []).filter((o) => isOrderPending(o)).length);
      check.nextAt = Date.now() + 15_000;
    } catch (e) {
      // 조용히 삼키면 배지가 0인 게 "주문 없음"인지 "조회 실패"인지 구분이 안 된다
      console.warn('스마트스토어 배지 갱신 실패:', e);
      check.nextAt = Date.now() + 120_000;
    } finally {
      check.pending = false;
    }
  }, []);

  useEffect(() => {
    refreshSmartstoreCount();
    const interval = setInterval(refreshSmartstoreCount, 60000);
    const onOnline = () => { smartstoreCheck.current.nextAt = 0; void refreshSmartstoreCount(); };
    window.addEventListener('online', onOnline);
    return () => { clearInterval(interval); window.removeEventListener('online', onOnline); };
  }, [refreshSmartstoreCount]);

  // ─── Supabase real-time WebSocket ─────────────────────────────
  useEffect(() => {
    if (!supabaseConnected) return;
    let orderRevision = 0, cartsRevision = 0;
    let lastHistoryRefreshAt = Date.now();
    let lastCartsRefreshAt = Date.now();
    let lastDirectoryAttemptAt = Date.now();
    let lastSnapshotAttemptAt = 0;
    let snapshotInFlight = false;
    let historyInFlight = false;
    let disposed = false;
    let realtimeReady = false;
    let latestOrdersCheckAt = 0;
    let ordersCheckInFlight = false;

    // The SDK registers postgres_changes and handles heartbeat/reconnection.
    const stopRealtime = subscribePosChanges(supabaseClient, (table, payload) => {
      if (table === 'orders') {
        orderRevision++;
        setOrderReadAt(Date.now());
        if (orderArrivals.current.event(payload, customersRef.current)) {
          playAlertSound('order');
          showToast(`새 업체 주문 · ${payload.new?.customer_name || '일반고객'}`, 'success');
        }
        setOrders(rows => mergePosChange(rows, payload, formatOrder, true));
      }
      else if (table === 'products') setProducts(rows => mergePosChange(rows, payload));
      else if (table === 'customers') setCustomers(rows => mergePosChange(rows, payload));
      else if (table === 'saved_carts') { cartsRevision++; setSavedCarts(rows => mergePosChange(rows, payload, undefined, true)); }
      else if (table === 'ai_learning') setAiLearningData(rows => mergePosChange(rows, payload));
    }, status => {
      if (disposed) return;
      realtimeReady = status === 'SUBSCRIBED';
      if (realtimeReady) recordDiagnostic(realtimeDiagnostic, null);
      if (status === 'CHANNEL_ERROR') recordDiagnostic(realtimeDiagnostic, 'REALTIME_ERROR');
      if (status === 'TIMED_OUT') recordDiagnostic(realtimeDiagnostic, 'REALTIME_TIMEOUT');
    });

    // 실시간 연결이 끊긴 동안의 주문도 확인한다.
    const refreshOrdersSafely = (woke = false) => {
      if (disposed || connectionRecovery.current.active || !navigator.onLine || historyInFlight || ordersCheckInFlight ||
        Date.now() - latestOrdersCheckAt < (woke ? 15_000 : realtimeReady ? 120_000 : 30_000)) return;
      latestOrdersCheckAt = Date.now();
      ordersCheckInFlight = true;
      const revisionAtStart = orderRevision;
      const startOfToday = new Date(`${getTodayKST()}T00:00:00+09:00`).toISOString();
      const { signal } = connectionRecovery.current.reads;
      supabase.getOrdersSince(startOfToday, { signal }).then((d) => {
        if (!d || signal.aborted || disposed || connectionRecovery.current.active || revisionAtStart !== orderRevision) return;
        captureOrderBackup(d, startOfToday);
        setOrderReadAt(Date.now());
        const arrivals = orderArrivals.current.scan(d, customersRef.current);
        if (arrivals.length) {
          playAlertSound('order');
          showToast(arrivals.length === 1 ? `새 업체 주문 · ${arrivals[0].customer_name || '일반고객'}` : `새 업체 주문 ${arrivals.length}건`, 'success');
        }
        setOrders(rows => d.reduce((current, row) => mergePosChange(current, { eventType: 'UPDATE', new: row }, formatOrder, true), rows));
      }).finally(() => { ordersCheckInFlight = false; });
    };
    const refreshSnapshots = async (woke = false) => {
      const now = Date.now();
      if (disposed || snapshotInFlight || connectionRecovery.current.active || !navigator.onLine ||
        now - lastSnapshotAttemptAt < 30_000) return;
      const readHistory = !ordersCheckInFlight && now - lastHistoryRefreshAt >= (realtimeReady ? 30 * 60_000 : 5 * 60_000);
      const readCarts = now - lastCartsRefreshAt >= (woke && !realtimeReady ? 60_000 : 5 * 60_000);
      if (!readHistory && !readCarts) return;
      lastSnapshotAttemptAt = now;
      snapshotInFlight = true;
      historyInFlight = readHistory;
      const revisionAtStart = orderRevision;
      const cartsRevisionAtStart = cartsRevision;
      const previous = coreData.current;
      try {
        const { signal } = connectionRecovery.current.reads;
        const [ordersSnapshot, cartsSnapshot] = await Promise.all([
          readHistory ? supabase.getOrders({ signal }) : null,
          readCarts ? supabase.getSavedCarts({ signal }) : null,
        ]);
        if (disposed || signal.aborted || connectionRecovery.current.active) return;
        if (ordersSnapshot) {
          lastHistoryRefreshAt = Date.now();
          if (revisionAtStart === orderRevision && coreData.current.orders === previous.orders) {
            captureOrderBackup(ordersSnapshot);
            setOrders(ordersSnapshot.map(formatOrder));
            setOrderReadAt(Date.now());
          }
        }
        if (cartsSnapshot) {
          lastCartsRefreshAt = Date.now();
          if (cartsRevisionAtStart === cartsRevision && coreData.current.savedCarts === previous.savedCarts) setSavedCarts(cartsSnapshot);
        }
      } finally {
        snapshotInFlight = false;
        historyInFlight = false;
      }
    };
    const pollInterval = setInterval(() => {
      if (!document.hidden) void refreshSnapshots();
      refreshOrdersSafely();
    }, 30_000);

    // 탭 복귀 시에도 데이터 종류별 갱신 주기를 적용한다.
    const handleVisibility = event => {
      if (document.hidden || !navigator.onLine || (event.type === 'pageshow' && !event.persisted)) return;
      void refreshSmartstoreCount();
      if (connectionRecovery.current.active) return;
      void refreshSnapshots(true);
      refreshOrdersSafely(true);
      const now = Date.now();
      if (now - lastDirectoryAttemptAt < (realtimeReady ? 5 * 60_000 : 60_000)) return;
      lastDirectoryAttemptAt = now;
      const previous = coreData.current;
      const { signal } = connectionRecovery.current.reads;
      supabase.getProducts({ signal }).then(d => {
        if (!signal.aborted && !disposed && !connectionRecovery.current.active && d?.length && coreData.current.products === previous.products) setProducts(d);
      });
      supabase.getCustomers({ signal }).then(d => {
        if (!signal.aborted && !disposed && !connectionRecovery.current.active && d && coreData.current.customers === previous.customers) setCustomers(d);
      });
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pageshow', handleVisibility);

    return () => {
      disposed = true;
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pageshow', handleVisibility);
      stopRealtime();
    };
  }, [supabaseConnected, refreshSmartstoreCount, formatOrder, showToast, captureOrderBackup]);

  // ─── Derived: badge counts ──────────────────────────────────
  const todayOrderCount = useMemo(() => {
    const today = getTodayKST();
    return orders.filter((o) => {
      if (!o.createdAt) return false;
      return toDateKST(o.createdAt) === today;
    }).length;
  }, [orders]);

  const savedCartCount = useMemo(() => savedCarts.length, [savedCarts]);

  const shippingCount = useMemo(() => {
    const today = getTodayKST();
    return orders.filter((o) => {
      if (!o.createdAt) return false;
      return toDateKST(o.createdAt) === today;
    }).length;
  }, [orders]);

  // ─── Derived: product categories ──────────────────────────────
  const productCategories = useMemo(
    () => ['전체', ...new Set(products.map((p) => p.category).filter(Boolean))],
    [products]
  );

  // ─── Refresh helpers ──────────────────────────────────────────
  const refreshOrders = useCallback(async () => {
    const previous = coreData.current.orders;
    const data = await supabase.getOrders();
    if (data) {
      if (coreData.current.orders === previous) captureOrderBackup(data);
      setOrders(data.map(formatOrder));
    }
  }, [formatOrder, captureOrderBackup]);

  const refreshCustomers = useCallback(async () => {
    const data = await supabase.getCustomers();
    if (data) setCustomers(data);
  }, []);

  const refreshSavedCarts = useCallback(async () => {
    const data = await supabase.getSavedCarts();
    if (data) setSavedCarts(data);
  }, []);

  // ─── 재고 차감 (병렬 처리) ───────────────────
  const deductStock = useCallback(async (items) => {
    const updates = items.map(item => {
      const product = products.find(p => p.id === item.id);
      if (!product || product.stock === undefined || product.stock === null) return null;
      const newStock = Math.max(0, product.stock - (item.quantity || 1));
      return { productId: product.id, newStock };
    }).filter(Boolean);

    if (updates.length === 0) return;

    // 로컬 state 즉시 반영 (UI 빠른 업데이트)
    setProducts(prev => prev.map(p => {
      const u = updates.find(x => x.productId === p.id);
      return u ? { ...p, stock: u.newStock } : p;
    }));

    // API 호출은 병렬로 (백그라운드)
    await Promise.all(
      updates.map(u => supabase.updateProduct(u.productId, { stock: u.newStock }))
    );
  }, [products]);

  // ─── Restore stock (주문 삭제/취소 시 재고 복원) ──────────────
  const restoreStock = useCallback(async (items) => {
    if (!items || items.length === 0) return;
    // 동일 제품 수량 합산 (다건 삭제 시 같은 제품이 여러 주문에 포함될 수 있음)
    const merged = items.reduce((acc, item) => {
      const id = item.id;
      acc[id] = (acc[id] || 0) + (item.quantity || 1);
      return acc;
    }, {});
    const updates = Object.entries(merged).map(([id, qty]) => {
      const product = products.find(p => p.id === Number(id));
      if (!product || product.stock == null) return null;
      return { productId: product.id, newStock: product.stock + qty };
    }).filter(Boolean);

    if (updates.length === 0) return;

    setProducts(prev => prev.map(p => {
      const u = updates.find(x => x.productId === p.id);
      return u ? { ...p, stock: u.newStock } : p;
    }));

    await Promise.all(
      updates.map(u => supabase.updateProduct(u.productId, { stock: u.newStock }))
    );
  }, [products]);

  // ─── Save order (with same-day merge logic) ───────────────────
  const saveOrder = useCallback(
    async (orderData) => {
      if (connectionRecovery.current.active || !navigator.onLine) {
        showToast('데이터 연결을 확인하는 중입니다. 비상 주문으로 임시 저장할 수 있습니다.', 'error');
        return null;
      }
      setIsSaving(true);
      setSavingStep('주문 정보 확인 중...');
      try {
        const customer_name = orderData.customer_name || orderData.customerName || '일반고객';
        const items = orderData.items || [];
        const price_type = orderData.price_type || orderData.priceType || 'wholesale';
        const totalVal = orderData.total_amount || orderData.totalAmount || 0;

        // 🛡️ 가격 검증 — price가 undefined/null/0인 item이 있으면 저장 차단
        const invalidItems = items.filter((it) => !Number.isFinite(Number(it.price)) || Number(it.price) <= 0);
        if (invalidItems.length > 0) {
          const names = invalidItems.map((it) => it.name || `#${it.id}`).join(', ');
          const ok = confirm(`⚠️ 다음 품목의 가격이 0원 또는 비어있습니다:\n\n${names}\n\n이대로 저장하면 명세서에 0원으로 표시됩니다. 그래도 진행할까요?\n\n[취소] 눌러 가격 먼저 확인하시길 권장합니다.`);
          if (!ok) { setIsSaving(false); setSavingStep(''); return null; }
        }

        // Auto-register unknown customers (skip 일반고객)
        const existingCustomer = customer_name && customer_name !== '일반고객'
          ? customers.find((c) => c.name?.toLowerCase() === customer_name?.toLowerCase())
          : null;
        if (customer_name && customer_name !== '일반고객' && !existingCustomer) {
          setSavingStep('신규 거래처 등록 중...');
          const customerData = { name: customer_name };
          if (orderData.customer_phone) customerData.phone = orderData.customer_phone;
          if (orderData.customer_address) customerData.address = orderData.customer_address;
          // 사용자 정책: 외부 마켓 주문(엠파츠/네이버 등) 신규 거래처는 category 태그
          if (orderData.customer_category) customerData.category = orderData.customer_category;
          const newCustomer = await supabase.addCustomer(customerData);
          if (newCustomer) {
            setCustomers((prev) => [...prev, newCustomer]);
          }
        } else if (existingCustomer && orderData.customer_category && !existingCustomer.category) {
          // 기존 거래처가 채널 주문(엠파츠 등)으로 첫 매칭 → category 태그 업데이트
          // (Codex 버그 fix: 기존 거래처 매칭 시 카테고리 누락되어 필터에서 보이지 않던 문제)
          const updated = await supabase.updateCustomer(existingCustomer.id, { category: orderData.customer_category });
          if (updated) {
            setCustomers((prev) => prev.map((c) => c.id === existingCustomer.id ? { ...c, category: orderData.customer_category } : c));
          }
        }

        const today = getTodayKST();

        // Check for same-customer same-day order to merge (skip for 일반고객)
        if (customer_name && customer_name !== '일반고객') {
          const exchangeOrigins = exchangeOrderOrigins(orders);
          const existingOrder = orders.find((o) => {
            const orderDate = o.createdAt ? toDateKST(o.createdAt) : '';
            return (
              o.customerName?.toLowerCase() === customer_name?.toLowerCase() &&
              orderDate === today && !exchangeOrigins.has(o.id || o.orderNumber)
            );
          });

          if (existingOrder) {
            setSavingStep('기존 주문에 합산 중...');
            // Merge items: match by id + price + 할인메타. 할인 조건이 다르면 별도 라인 유지 [bug-hunt 5]
            const mergedItems = [...(existingOrder.items || [])];
            for (const newItem of items) {
              const idx = mergedItems.findIndex(
                (i) => i.id === newItem.id
                  && i.price === newItem.price
                  && (i.discountType ?? null) === (newItem.discountType ?? null)
                  && (i.discountValue ?? null) === (newItem.discountValue ?? null)
              );
              if (idx >= 0) {
                mergedItems[idx] = {
                  ...mergedItems[idx],
                  quantity: mergedItems[idx].quantity + newItem.quantity,
                };
              } else {
                mergedItems.push(newItem);
              }
            }
            // price 없는 항목은 wholesale/retail 폴백 (병합 후 0/과소계산 방지) [bug-hunt 4]
            const mergedTotal = mergedItems.reduce(
              (sum, i) => sum + Number(i.price ?? i.wholesale ?? i.retail ?? 0) * (i.quantity || 1),
              0
            );
            const mergeData = {
              items: mergedItems,
              total: mergedTotal,
              subtotal: Math.round(mergedTotal / 1.1),
              vat: mergedTotal - Math.round(mergedTotal / 1.1),
            };
            // 네이버 전환 등 추적정보 보존 — 기존에 없으면 채움(기존값 덮어쓰기 X) [bug-hunt 3]
            // memo: 송장 발송인=엠파츠·착불/선불·네이버 식별이 memo 마커에 의존하므로 병합 시 유실 방지
            const incomingMemo = (orderData.memo || '').trim();
            if (incomingMemo && !(existingOrder.memo || '').includes(incomingMemo)) {
              mergeData.memo = existingOrder.memo ? `${existingOrder.memo}\n${incomingMemo}` : incomingMemo;
            }
            const incomingPhone = orderData.customer_phone || orderData.customerPhone || '';
            const incomingAddr = orderData.customer_address || orderData.customerAddress || '';
            if (!existingOrder.customerPhone && incomingPhone) mergeData.customer_phone = incomingPhone;
            if (!existingOrder.customerAddress && incomingAddr) mergeData.customer_address = incomingAddr;
            orderArrivals.current.markLocal(existingOrder.id, mergedItems);
            const updated = await supabase.updateOrder(existingOrder.id, mergeData);
            if (updated) {
              // 로컬 state 직접 업데이트 (refreshOrders 제거)
              setOrders(prev => prev.map(o =>
                o.id === existingOrder.id
                  ? { ...o, ...mergeData, items: mergedItems, totalAmount: mergedTotal }
                  : o
              ));
              // 재고 차감 (병렬) + 장바구니 초기화 동시
              setSavingStep('재고 반영 중...');
              await deductStock(items);
              setCartWithHistory([]);
              showToast('기존 주문에 합산되었습니다', 'success');
              return { ...updated, merged: true };
            }
            orderArrivals.current.cancelLocal(existingOrder.id);
            showToast('기존 주문에 합산하지 못했습니다. 연결과 포장 상태를 확인한 뒤 다시 시도해주세요.', 'error');
            return null;
          }
        }

        // New order
        setSavingStep('주문 저장 중...');
        const orderId = orderData.orderNumber || orderData.id || `ORD-${getTodayKST().replace(/-/g,'')}-${String(Math.floor(Math.random()*10000)).padStart(4,'0')}`;
        const orderPayload = {
          id: orderId,
          customer_name,
          customer_phone: orderData.customer_phone || orderData.customerPhone || '',
          customer_address: orderData.customer_address || orderData.customerAddress || '',
          price_type: price_type || 'wholesale',
          items,
          total: totalVal,
          subtotal: Math.round(totalVal / 1.1),
          vat: totalVal - Math.round(totalVal / 1.1),
          memo: orderData.memo || null,
        };
        orderArrivals.current.markLocal(orderId, items);
        const created = await supabase.saveOrder(orderPayload);

        if (created) {
          // 로컬 state 직접 업데이트 (refreshOrders 제거)
          const newOrder = Array.isArray(created) ? created[0] : created;
          if (newOrder) {
            setOrders(prev => mergePosChange(prev, { eventType: 'INSERT', new: newOrder }, formatOrder, true));
          }
          // 재고 차감 (병렬)
          setSavingStep('재고 반영 중...');
          await deductStock(items);
          setCartWithHistory([]);
          showToast('주문이 저장되었습니다', 'success');
        } else {
          showToast('주문 저장에 실패했습니다', 'error');
        }
        return created;
      } finally {
        setIsSaving(false);
        setSavingStep('');
      }
    },
    [customers, orders, formatOrder, showToast, deductStock]
  );

  // ─── Order handlers ───────────────────────────────────────────
  const handleDeleteOrder = useCallback(
    async (id) => {
      const deletedOrder = await supabase.deleteOrder(id);
      if (deletedOrder) {
        setOrders((prev) => prev.filter((o) => o.id !== id));
        // 재고 복원
        if (deletedOrder?.items) await restoreStock(deletedOrder.items);
        showToast('주문이 삭제되었습니다 (재고 복원됨)', 'success');
        pushUndo({
          type: 'order-delete',
          label: `주문 삭제 (${deletedOrder.customer_name || '주문'})`,
          undo: async () => {
            const restored = await supabase.saveOrder(deletedOrder, { auditSource: 'order-delete-undo' });
            if (!restored?.length) throw new Error('원래 주문을 복원하지 못했습니다.');
            await refreshOrders();
          },
        });
      } else {
        showToast('삭제에 실패했습니다', 'error');
      }
    },
    [showToast, pushUndo, refreshOrders, restoreStock]
  );

  const handleDeleteMultipleOrders = useCallback(
    async (ids) => {
      let successOrders = []; // 실제 삭제 성공분 (undo 복원 대상 — 부분실패 시 안 지워진 건 제외)
      try {
        const results = await Promise.allSettled(ids.map((id) => supabase.deleteOrder(id)));
        successOrders = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
        const successIds = successOrders.map(order => order.id);
        const failCount = ids.length - successIds.length;
        setOrders((prev) => prev.filter((o) => !successIds.includes(o.id)));
        // 성공 건만 재고 복원
        const allItems = successOrders.flatMap(o => o.items || []);
        if (allItems.length > 0) await restoreStock(allItems);
        if (failCount > 0) {
          showToast(`${successIds.length}건 삭제 (${failCount}건 실패, 재고 복원됨)`, 'warning');
        } else {
          showToast(`${ids.length}건 삭제되었습니다 (재고 복원됨)`, 'success');
        }
      } catch (err) {
        showToast('삭제 중 오류: ' + err.message, 'error');
        return;
      }
      if (successOrders.length > 0) {
        pushUndo({
          type: 'orders-delete-multiple',
          label: `주문 ${successOrders.length}건 삭제`,
          undo: async () => {
            const restored = await Promise.all(successOrders.map(order => supabase.saveOrder(order, { auditSource: 'order-delete-undo' })));
            await refreshOrders();
            if (restored.some(result => !result?.length)) throw new Error('일부 주문을 복원하지 못했습니다.');
          },
        });
      }
    },
    [showToast, pushUndo, refreshOrders, restoreStock]
  );

  // opts.syncCustomer — 거래처 테이블까지 같이 고칠지.
  //   true  = 고친다 / false = 이 주문만 (일회성 배송지 등)
  //   생략  = 기존 자동 동기화 (주문상세 외 호출부 동작 유지)
  const handleUpdateOrder = useCallback(
    async (id, data, opts = {}) => {
      const result = await supabase.updateOrder(id, data);
      if (result) {
        // customerName을 setOrders 외부에서 미리 추출
        const existingOrder = orders.find(o => o.id === id);
        const customerName = existingOrder?.customerName || data.customer_name;
        setOrders((prev) =>
          prev.map((o) => {
            if (o.id !== id) return o;
            const merged = { ...o, ...data };
            if (data.total != null) merged.totalAmount = data.total;
            if (data.customer_name != null) merged.customerName = data.customer_name;
            if (data.customer_phone != null) merged.customerPhone = data.customer_phone;
            if (data.customer_address != null) merged.customerAddress = data.customer_address;
            if (data.total_returned != null) merged.totalReturned = data.total_returned;
            if (data.returns != null) merged.returns = data.returns;
            if (data.memo_checked != null) merged.memoChecked = data.memo_checked;
            return merged;
          })
        );

        // 거래처 테이블 동기화 (전화번호/주소 변경 시).
        // 주문상세에서는 모달로 동의를 받고 opts.syncCustomer를 넘긴다 —
        // 일회성 배송지를 거래처 기본 주소로 덮어쓰는 사고를 막기 위함 (2026-07-22).
        const wantSync = opts.syncCustomer !== false;
        if (wantSync && customerName && (data.customer_phone != null || data.customer_address != null)) {
          const customer = customers.find(c => c.name?.toLowerCase() === customerName?.toLowerCase());
          if (customer) {
            const customerUpdate = {};
            if (data.customer_phone != null) customerUpdate.phone = data.customer_phone;
            if (data.customer_address != null) customerUpdate.address = data.customer_address;
            const saved = await supabase.updateCustomer(customer.id, customerUpdate);
            if (saved) {
              setCustomers(prev => prev.map(c =>
                c.id === customer.id ? { ...c, ...customerUpdate } : c
              ));
              if (opts.syncCustomer === true) showToast(`거래처 「${customer.name}」 정보도 변경했습니다`, 'success');
            } else if (opts.syncCustomer === true) {
              // 조용히 실패하면 "바꿨는데 왜 그대로지"가 된다
              showToast('거래처 정보 변경에 실패했습니다', 'error');
            }
          }
        }
      }
      return result;
    },
    [orders, customers, showToast]
  );

  // ─── Cart save modal helpers ──────────────────────────────────
  const handleSaveCart = useCallback(
    async (cartData) => {
      const result = await supabase.addSavedCart(cartData);
      if (result) {
        await refreshSavedCarts();
        showToast('장바구니가 저장되었습니다', 'success');
      } else {
        showToast('저장에 실패했습니다', 'error');
      }
      return result;
    },
    [refreshSavedCarts, showToast]
  );

  const handleUpdateSavedCart = useCallback(
    async (id, data) => {
      const result = await supabase.updateSavedCart(id, data);
      if (result) {
        await refreshSavedCarts();
      }
      return result;
    },
    [refreshSavedCarts]
  );

  const handleDeleteSavedCart = useCallback(
    async (id) => {
      if (!id && id !== 0) {
        showToast('삭제 실패: ID가 없습니다', 'error');
        return;
      }
      try {
        const deletedCart = savedCarts.find((c) => String(c.id) === String(id));
        const ok = await supabase.deleteSavedCart(id);
        if (ok) {
          setSavedCarts((prev) => prev.filter((c) => String(c.id) !== String(id)));
          showToast('삭제되었습니다', 'success');
          if (deletedCart) {
            pushUndo({
              type: 'saved-cart-delete',
              label: `장바구니 삭제 (${deletedCart.name || '장바구니'})`,
              undo: async () => {
                const { id: _id, ...cartWithoutId } = deletedCart;
                const restored = await supabase.addSavedCart(cartWithoutId);
                if (restored) await refreshSavedCarts();
              },
            });
          }
        } else {
          showToast('삭제에 실패했습니다', 'error');
        }
      } catch (err) {
        console.error('[handleDeleteSavedCart] error:', err);
        showToast('삭제 중 오류가 발생했습니다', 'error');
      }
    },
    [savedCarts, showToast, pushUndo, refreshSavedCarts]
  );

  const handleDeleteAllSavedCarts = useCallback(async () => {
    const snapshot = [...savedCarts];
    const ok = await supabase.deleteAllSavedCarts();
    if (ok) {
      setSavedCarts([]);
      showToast('전체 삭제되었습니다', 'success');
      if (snapshot.length > 0) {
        pushUndo({
          type: 'saved-carts-delete-all',
          label: `장바구니 전체 삭제 (${snapshot.length}건)`,
          undo: async () => {
            await Promise.all(snapshot.map((c) => {
              const { id: _id, ...cartWithoutId } = c;
              return supabase.addSavedCart(cartWithoutId);
            }));
            await refreshSavedCarts();
          },
        });
      }
    } else {
      showToast('삭제에 실패했습니다', 'error');
    }
  }, [savedCarts, showToast, pushUndo, refreshSavedCarts]);

  // ─── Customer add handler ──────────────────────────────────
  const handleAddCustomer = useCallback(async (customerData) => {
    const result = await supabase.addCustomer(customerData);
    if (result) {
      const data = await supabase.getCustomers();
      if (data) setCustomers(data);
      showToast('거래처가 등록되었습니다', 'success');
      return result;
    } else {
      showToast('거래처 등록에 실패했습니다', 'error');
      return null;
    }
  }, [showToast]);

  // ─── Customer return handlers ──────────────────────────────────
  const handleSaveOrderReturn = useCallback(async (order, operation) => {
    const result = await supabase.saveOrderReturn(order, operation);
    if (!Array.isArray(result?.returns) || result.total_returned == null) {
      throw new Error('저장 결과를 확인하지 못했습니다. 주문 내역을 다시 열어 확인해주세요.');
    }
    const id = String(order.id || order.orderNumber);
    const apply = current => String(current?.id || current?.orderNumber) === id
      ? { ...current, returns: result.returns, totalReturned: Number(result.total_returned), total_returned: result.total_returned }
      : current;
    setOrders(previous => {
      const updated = previous.map(apply);
      return result.exchange_order ? mergePosChange(updated, { eventType: 'INSERT', new: result.exchange_order }, formatOrder, true) : updated;
    });
    if (result.stock_updates?.length) {
      const stock = new Map(result.stock_updates.map(product => [String(product.id), product.stock]));
      setProducts(previous => previous.map(product => stock.has(String(product.id))
        ? { ...product, stock: stock.get(String(product.id)) } : product));
    }
    setSelectedOrder(apply);
    const message = result.exchange_order ? `교체 주문 ${result.exchange_order.id} 접수 완료`
      : operation.action === 'add' ? '반품을 기록했습니다' : operation.action === 'edit' ? '반품 기록을 수정했습니다' : '반품을 취소했습니다';
    showToast(message, 'success');
    return apply(order);
  }, [formatOrder, showToast]);

  // ─── Load saved cart into POS ─────────────────────────────────
  const handleLoadSavedCart = useCallback(
    (cartData) => {
      setCartWithHistory(cartData.items || []);
      setPriceType(cartData.price_type || 'wholesale');
      setLoadedCustomer({
        name: cartData.name || '',
        phone: cartData.phone || '',
        address: cartData.address || '',
        memo: cartData.memo || '',
      });
      setCurrentPage('pos');
      showToast('장바구니를 불러왔습니다', 'success');
    },
    [showToast]
  );

  // ─── AI 학습 데이터 저장 (Codex PII 마스킹 적용) ─────────────
  const handleSaveLearning = useCallback(async (learningItems) => {
    // PII 마스킹 (전화/주민/사업자/이메일/카드/차량)
    const PII = [
      { re: /\b(?:01[016789]|0[2-6][1-5]?)-?\d{3,4}-?\d{4}\b/g, label: '[전화]' },
      { re: /\b\d{6}-?[1-4]\d{6}\b/g, label: '[주민번호]' },
      { re: /\b\d{3}-?\d{2}-?\d{5}\b/g, label: '[사업자번호]' },
      { re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, label: '[이메일]' },
      { re: /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/g, label: '[카드번호]' },
      { re: /\d{2,3}[가-힣]\s?\d{4}/g, label: '[차량]' },
    ];
    const mask = (t) => PII.reduce((s, { re, label }) => s.replace(re, label), String(t || '')).slice(0, 200);
    let successCount = 0;
    for (const item of learningItems) {
      const result = await supabase.upsertAiLearning(
        mask(item.originalText), mask(item.normalizedText), item.productId, item.productName, item.quantity, item.reason || ''
      );
      if (result) {
        successCount++;
        setAiLearningData(prev => {
          const idx = prev.findIndex(l => l.normalized_text === item.normalizedText && l.product_id === item.productId);
          if (idx >= 0) {
            const updated = [...prev];
            updated[idx] = result;
            return updated;
          }
          return [...prev, result];
        });
      }
    }
    if (successCount > 0) {
      showToast(`${successCount}건 학습 완료`, 'success');
    } else if (learningItems.length > 0) {
      showToast('학습 저장 실패', 'error');
    }
  }, [showToast]);

  // ─── Add items from TextAnalyze to cart ───────────────────────
  // 절차 간소화: AI 인식 → 담기 → 메인 안 거치고 곧바로 주문서(OrderPage) 자동 오픈
  const [autoOpenOrderConfirmNonce, setAutoOpenOrderConfirmNonce] = useState(0);

  const reorderCustomerItem = (order, item, customer) => {
    const result = prepareCustomerReorder(order, item, products === priceData ? [] : products, customer);
    if (result.error) return result.error;
    if (cart.length && !window.confirm('현재 장바구니에 담긴 상품이 있습니다. 비우고 이 상품으로 새 주문서를 열까요?')) {
      return null;
    }
    setCartWithHistory([result.item]);
    setPriceType(result.priceType);
    setLoadedCustomer(result.customer);
    setCurrentPage('pos');
    setAutoOpenOrderConfirmNonce(value => value + 1);
    return null;
  };

  const reviewEmergencyOrder = (draft) => {
    if (connectionRecovery.current.active || !navigator.onLine) return '데이터가 다시 연결되면 불러올 수 있습니다.';
    if (cart.length) return '현재 장바구니를 비운 뒤 불러올 수 있습니다.';
    const { items, missing } = prepareEmergencyCart(draft, products === priceData ? [] : products);
    if (missing.length) return `현재 상품 목록에서 찾을 수 없는 품목이 있습니다. ${missing.join(', ')}`;
    if (!items.length) return '불러올 품목이 없습니다.';
    setCartWithHistory(items);
    setPriceType(draft.priceType);
    setLoadedCustomer({
      name: draft.customerLabel,
      memo: `비상 주문 작성 ${new Date(draft.savedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`,
      emergencyDraftId: draft.id,
    });
    setEmergencyOrdersOpen(false);
    setCurrentPage('pos');
    setAutoOpenOrderConfirmNonce(value => value + 1);
    showToast('비상 주문을 불러왔습니다. 단가와 재고를 확인하고 주문을 확정해 주세요.', 'info');
    return null;
  };

  const completeEmergencyOrder = (id) => {
    try {
      removeEmergencyDraft(id);
      refreshEmergencyOrderCount();
    } catch {
      showToast('주문은 저장됐습니다. 이 기기의 임시 주문을 다시 접수하기 전에 내역을 확인해 주세요.', 'warning');
    }
  };
  const handleAddToCart = useCallback(
    (newItems) => {
      setCartWithHistory((prev) => {
        const merged = [...prev];
        for (const newItem of newItems) {
          const idx = merged.findIndex(
            (i) => i.id === newItem.id && i.price === newItem.price
          );
          if (idx >= 0) {
            merged[idx] = {
              ...merged[idx],
              quantity: merged[idx].quantity + newItem.quantity,
            };
          } else {
            merged.push(newItem);
          }
        }
        return merged;
      });
      setCurrentPage('pos');
      // MainPOS가 mount된 후 OrderPage(주문서)를 자동으로 띄우도록 신호
      setAutoOpenOrderConfirmNonce(Date.now());
      showToast('주문 확인 — 주문서를 띄웠습니다', 'success');
    },
    [showToast]
  );

  // ─── Page renderer ────────────────────────────────────────────
  const renderPage = () => {
    switch (currentPage) {
      case 'dashboard':
        return (
          <Dashboard
            orders={orders}
            products={products}
            savedCarts={savedCarts}
            customers={customers}
            supabaseConnected={supabaseConnected && !connectionProblem}
            connectionProblem={connectionProblem}
            lastOrderReadAt={orderReadAt}
            onOpenOrderBackup={() => setOrderBackupOpen(true)}
            onOpenRestart={() => setRestartHelpOpen(true)}
            setCurrentPage={setCurrentPage}
            onViewOrder={(order, list) => { setDetailDirection(0); setDetailOrderList(list || []); setSelectedOrder(order); }}
            onUpdateOrder={handleUpdateOrder}
            onAiOrder={(text) => { setAiOrderText(text); setCurrentPage('ai-order'); }}
          />
        );

      case 'memos':
        return (
          <MemosPage
            orders={orders}
            products={products}
            onViewOrder={(order) => setSelectedOrder(order)}
            onUpdateOrder={handleUpdateOrder}
            setCurrentPage={setCurrentPage}
          />
        );

      case 'pos':
        return (
          <MainPOS
            loadingCatalog={!supabaseConnected && connectionProblem === 'checking'}
            products={products}
            cart={cart}
            setCart={setCartWithHistory}
            priceType={priceType}
            setPriceType={setPriceType}
            onOpenOrder={() => setCurrentPage('orders')}
            onOpenTextAnalyze={() => setCurrentPage('ai-order')}
            onOpenQuickCalculator={() => setShowQuickCalc(true)}
            showToast={showToast}
            saveOrder={saveOrder}
            onOpenEmergencyOrders={() => setEmergencyOrdersOpen(true)}
            onOpenStoreShare={() => setStoreShareOpen(true)}
            emergencyOrderCount={emergencyOrderCount}
            onEmergencyOrderSaved={completeEmergencyOrder}
            isSaving={isSaving}
            savingStep={savingStep}
            customers={customers}
            orders={orders}
            onSaveCartModal={(customerInfo) => {
              if (customerInfo) setSaveCartCustomerOverride(customerInfo);
              setShowSaveCartModal(true);
            }}
            onBack={() => setCurrentPage('dashboard')}
            loadedCustomer={loadedCustomer}
            onClearLoadedCustomer={() => setLoadedCustomer(null)}
            autoOpenOrderConfirmNonce={autoOpenOrderConfirmNonce}
          />
        );

      case 'orders':
        return (
          <OrderHistory
            orders={orders}
            showToast={showToast}
            onBack={() => setCurrentPage('pos')}
            onDeleteOrder={handleDeleteOrder}
            onDeleteMultiple={handleDeleteMultipleOrders}
            onViewOrder={(order, list) => { setDetailDirection(0); setDetailOrderList(list || []); setSelectedOrder(order); }}
            onRefresh={refreshOrders}
            isLoading={!supabaseConnected && connectionProblem === 'checking'}
            onReorder={(order) => {
              const items = (order.items || []).map(it => ({
                ...it,
                quantity: it.quantity || 1,
                wholesale: it.wholesale || it.price || 0,
                retail: it.retail || it.price || 0,
              }));
              setCartWithHistory(items);
              setPriceType(order.priceType || 'wholesale');
              setLoadedCustomer({
                name: order.customerName || '',
                phone: order.customerPhone || '',
                address: order.customerAddress || '',
              });
              setCurrentPage('pos');
              showToast('재주문 — POS에 담았습니다', 'success');
            }}
            onSaveToCart={async (order) => {
              const customerName = order.customerName || order.customer_name || '';
              const normalizedName = customerName ? customerName.toLowerCase().replace(/\s/g, '') : '';

              // 등록된 업체인 경우 업체 데이터(전화번호, 주소) 가져오기
              let customerPhone = order.customerPhone || order.customer_phone || '';
              let customerAddress = order.customerAddress || order.customer_address || '';
              if (customerName && customers.length > 0) {
                const matched = customers.find(
                  c => c?.name?.toLowerCase().replace(/\s/g, '') === normalizedName
                );
                if (matched) {
                  if (!customerPhone && matched.phone) customerPhone = matched.phone;
                  if (!customerAddress && matched.address) customerAddress = matched.address;
                }
              }

              // 같은 업체의 기존 저장된 장바구니가 있으면 병합 제안
              if (normalizedName) {
                const existingCart = savedCarts.find(
                  c => c.name && c.name.toLowerCase().replace(/\s/g, '') === normalizedName
                );
                if (existingCart) {
                  const confirmed = window.confirm(
                    `"${customerName}"의 저장된 장바구니가 이미 있습니다.\n\n기존 장바구니에 제품을 병합하시겠습니까?\n\n[확인] 기존 장바구니에 추가\n[취소] 별도 장바구니로 생성`
                  );
                  if (confirmed) {
                    // 기존 아이템과 새 아이템 병합
                    const existingItems = existingCart.items || [];
                    const newItems = order.items || [];
                    const mergedMap = new Map();
                    existingItems.forEach(item => {
                      const key = item.name || item.id;
                      mergedMap.set(key, { ...item });
                    });
                    newItems.forEach(item => {
                      const key = item.name || item.id;
                      if (mergedMap.has(key)) {
                        mergedMap.get(key).quantity += item.quantity || 1;
                      } else {
                        mergedMap.set(key, { ...item });
                      }
                    });
                    const mergedItems = Array.from(mergedMap.values());
                    const mergedTotal = mergedItems.reduce(
                      (sum, item) => sum + ((item.price || item.wholesale || 0) * (item.quantity || 1)), 0
                    );
                    const mergedMemo = mergeOrderMemos(existingCart.memo, order.memo, `주문이력에서 병합 (${order.orderNumber})`);
                    const result = await handleUpdateSavedCart(existingCart.id, {
                      items: mergedItems,
                      total: mergedTotal,
                      memo: mergedMemo,
                    });
                    if (result) {
                      showToast('기존 장바구니에 병합 완료!', 'success');
                      setCurrentPage('saved-carts');
                    }
                    return;
                  }
                }
              }

              // 신규 장바구니 생성
              const now = new Date();
              await handleSaveCart({
                name: customerName || '주문',
                phone: customerPhone,
                address: customerAddress,
                items: order.items,
                total: order.totalAmount || order.total || order.total_amount || 0,
                price_type: order.priceType || priceType,
                date: now.toLocaleDateString('ko-KR'),
                time: now.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }),
                created_at: now.toISOString(),
                memo: mergeOrderMemos(order.memo, `주문이력에서 복사 (${order.orderNumber})`),
              });
              showToast('장바구니에 저장되었습니다', 'success');
              setCurrentPage('saved-carts');
            }}
            customers={customers}
            onUpdateOrder={handleUpdateOrder}
          />
        );

      case 'saved-carts':
        return (
          <SavedCarts
            savedCarts={savedCarts}
            onLoad={handleLoadSavedCart}
            onDelete={handleDeleteSavedCart}
            onDeleteAll={handleDeleteAllSavedCarts}
            onUpdate={handleUpdateSavedCart}
            onOrder={(cartData) => confirmSavedCart(cartData, saveOrder, handleDeleteSavedCart)}
            products={products}
            customers={customers}
            onBack={() => setCurrentPage('pos')}
            onRefresh={refreshSavedCarts}
            isLoading={!supabaseConnected && connectionProblem === 'checking'}
            showToast={showToast}
          />
        );

      case 'customers':
        return (
          <CustomerList
            customers={customers}
            orders={orders}
            products={products}
            onBack={() => setCurrentPage('pos')}
            onAddCustomer={handleAddCustomer}
            onSaveOrderReturn={handleSaveOrderReturn}
            onReorderItem={reorderCustomerItem}
            onRefreshOrders={refreshOrders}
            onUpdateOrder={handleUpdateOrder}
            onGoToInvoices={goToInvoices}
            onCustomerUpdated={(updated) => setCustomers((current) => current.map((customer) => String(customer.id) === String(updated.id) ? { ...customer, ...updated } : customer))}
            showToast={showToast}
          />
        );

      case 'invoices':
        return (
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>명세서 로드 중...</div>}>
            <InvoicesContainer customers={customers} initialCustomerId={invoicesInitialCustomerId} />
          </Suspense>
        );

      case 'stock':
        return (
          <StockOverview
            products={products}
            categories={productCategories}
            formatPrice={formatPrice}
            onBack={() => setCurrentPage('pos')}
          />
        );

      case 'burnway-stock':
        return (
          <BurnwayStock
            products={products}
            formatPrice={formatPrice}
            onBack={() => setCurrentPage('dashboard')}
          />
        );

      case 'shipping':
        return (
          <ShippingLabel
            orders={orders}
            customers={customers}
            savedCarts={savedCarts}
            onBack={() => setCurrentPage('pos')}
            refreshCustomers={refreshCustomers}
            showToast={showToast}
          />
        );

      case 'ai-order':
        return (
          <TextAnalyze
            products={products}
            onAddToCart={handleAddToCart}
            formatPrice={formatPrice}
            priceType={priceType}
            onBack={() => setCurrentPage('pos')}
            aiLearningData={aiLearningData}
            onSaveLearning={handleSaveLearning}
            initialText={aiOrderText}
          />
        );

      case 'ai-analytics':
        return null; // AppLayout의 고정 세션 영역에서 렌더링한다.

      case 'smartstore':
        return (
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>스마트스토어 주문 로드 중...</div>}>
            <SmartStoreOrders
              products={products}
              customers={customers}
              internalOrders={orders}
              showToast={showToast}
              saveOrder={saveOrder}
              setCurrentPage={setCurrentPage}
              refreshCustomers={refreshCustomers}
              onPendingCountChange={setSmartstoreCount}
              serverConnected={supabaseConnected && !connectionProblem}
            />
          </Suspense>
        );

      case 'purchase-orders':
        return (
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>매입 발주 로드 중...</div>}>
            <PurchaseOrders
              showToast={showToast}
              setCurrentPage={setCurrentPage}
              products={products}
              orders={orders}
            />
          </Suspense>
        );

      case 'supplier-prices':
        return (
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>매입 단가표 로드 중...</div>}>
            <SupplierPrices
              showToast={showToast}
              setCurrentPage={setCurrentPage}
            />
          </Suspense>
        );

      case 'supplier-ledger':
        return (
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>JSR 관리 로드 중...</div>}>
            <SupplierLedger
              tab={jsrTab}
              onTabChange={setJsrTab}
              showToast={showToast}
              setCurrentPage={setCurrentPage}
            />
          </Suspense>
        );

      case 'system-diagnostics':
        return <SystemDiagnostics />;

      case 'admin':
        return (
          <AdminPage
            products={products}
            setProducts={setProducts}
            customers={customers}
            setCustomers={setCustomers}
            supabaseConnected={supabaseConnected}
            showToast={showToast}
            supabase={supabase}
            pushUndo={pushUndo}
            aiLearningData={aiLearningData}
            setAiLearningData={setAiLearningData}
          />
        );

      default:
        return (
          <Dashboard
            orders={orders}
            products={products}
            savedCarts={savedCarts}
            customers={customers}
            supabaseConnected={supabaseConnected && !connectionProblem}
            connectionProblem={connectionProblem}
            lastOrderReadAt={orderReadAt}
            onOpenOrderBackup={() => setOrderBackupOpen(true)}
            onOpenRestart={() => setRestartHelpOpen(true)}
            setCurrentPage={setCurrentPage}
            onViewOrder={(order) => setSelectedOrder(order)}
            onUpdateOrder={handleUpdateOrder}
          />
        );
    }
  };

  // ─── Derive current cart customer for SaveCartModal ───────────
  const cartCustomerName = useMemo(() => {
    return loadedCustomer?.name || '';
  }, [loadedCustomer]);

  // ─── Render ───────────────────────────────────────────────────
  return (
    <>
      <ServerConnectionFeedback problem={connectionProblem} completed={completedReads} hasCartPanel={currentPage === 'pos'}
        suppressed={currentPage === 'system-diagnostics' || emergencyOrdersOpen || storeShareOpen || orderBackupOpen || restartHelpOpen}>
        <div role="alert" aria-live="assertive" className="fixed top-3 left-1/2 z-[9999] w-[min(94vw,560px)] -translate-x-1/2 rounded-xl border px-4 py-3 shadow-lg" style={{ background:'var(--card)', color:'var(--foreground)', borderColor:'var(--warning)' }}>
          <div className="font-bold">{connectionProblem === 'offline' ? '인터넷 연결이 끊겼습니다' : '서버 연결이 원활하지 않습니다'}</div>
          <p className="mt-1 text-sm leading-relaxed">{connectionProblem === 'offline' ? '인터넷이 다시 연결되면 주문과 재고를 자동으로 갱신합니다.' : supabaseConnected ? '최근에 불러온 데이터를 표시하고 있습니다. 서버가 응답하면 자동으로 갱신합니다.' : '서버가 응답하면 주문과 재고를 자동으로 불러옵니다.'}</p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs">저장 결과가 불확실한 작업은 중복 처리하기 전에 내역을 확인해 주세요.</p>
            <button type="button" onClick={() => setCurrentPage('system-diagnostics')}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)]">
              오류 내역
            </button>
            <button type="button" onClick={() => setEmergencyOrdersOpen(true)}
              className="min-h-11 rounded-lg border border-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary)]">
              비상 주문
            </button>
            <button type="button" onClick={() => setStoreShareOpen(true)}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)]">
              매장 공유
            </button>
            <button type="button" onClick={() => setOrderBackupOpen(true)}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)]">
              로컬 주문 백업
            </button>
            {connectionProblem !== 'offline' && (
              <>
              <button type="button" onClick={() => connectionRecovery.current.retry?.()} disabled={connectionRetrying}
                className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)] disabled:opacity-60">
                {connectionRetrying ? '연결 확인 중…' : '지금 다시 확인'}
              </button>
              {connectionProblem === 'server' && <button type="button" onClick={() => setRestartHelpOpen(true)}
                className="min-h-11 rounded-lg border border-[var(--border)] px-3 text-sm font-semibold text-[var(--primary)]">
                Supabase 재시작
              </button>}
              </>
            )}
          </div>
        </div>
      </ServerConnectionFeedback>
      {storeShareOpen && <StoreShareModal share={storeShare} address={storeShareAddress(storeShareHost)} onClose={() => setStoreShareOpen(false)} />}
      {orderBackupOpen && <OrderBackupModal backup={orderBackup} onClose={() => setOrderBackupOpen(false)} />}
      {restartHelpOpen && <SupabaseRestartModal onClose={() => setRestartHelpOpen(false)} />}
      {emergencyOrdersOpen && (
        <EmergencyOrdersModal online={supabaseConnected && !connectionProblem} cartInUse={cart.length > 0}
          onReview={reviewEmergencyOrder} onChange={refreshEmergencyOrderCount} onClose={() => setEmergencyOrdersOpen(false)} />
      )}
      {/* 전역 스토어 주문 알림 — 어느 페이지에서든 신규주문/취소 시 알림음+팝업+OS알림 */}
      <StoreOrderAlerts />
      <StoreSyncAlert connected={supabaseConnected && !connectionProblem}
        hidden={currentPage === 'system-diagnostics'} onOpenDiagnostics={() => setCurrentPage('system-diagnostics')} />
      <AppLayout
        currentPage={currentPage}
        onNavigate={setCurrentPage}
        isOnline={supabaseConnected && !connectionProblem}
        connectionChecking={connectionProblem === 'checking'}
        orderCount={todayOrderCount}
        savedCartCount={savedCartCount}
        shippingCount={shippingCount}
        smartstoreCount={smartstoreCount}
        persistentContent={(movisVisited || currentPage === 'ai-analytics') && (
          <ChunkErrorBoundary>
          <Suspense fallback={<div className="p-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>AI 분석 로드 중...</div>}>
            <AIAnalytics
              isActive={currentPage === 'ai-analytics'}
              setSavedCarts={setSavedCarts}
              setOrders={setOrders}
              orders={orders}
              customers={customers}
              products={products}
              savedCarts={savedCarts}
              aiLearningData={aiLearningData}
              setProducts={setProducts}
              setCustomers={setCustomers}
              setCurrentPage={setCurrentPage}
              showToast={showToast}
              saveOrder={saveOrder}
            />
          </Suspense>
          </ChunkErrorBoundary>
        )}
      >
        {/* 예약일 알림 띠 — 예약일이 됐는데 아직 주문 안 넘긴 저장 장바구니를 상기.
            팝업이 아니라 띠라서 작업을 막지 않고, [30분 뒤에]로 스누즈 가능.
            ⚠️ 제품주문(pos) 화면은 우측 장바구니가 fixed w-[400px]로 떠 있어서(MainPOS:886)
               띠가 그 아래로 깔려 버튼이 가린다 → MainPOS 본문과 동일하게 pr 보정 */}
        <ReservationAlertBar
          carts={savedCarts}
          onGoToCarts={() => setCurrentPage('saved-carts')}
          reserveRightGutter={currentPage === 'pos'}
        />
        {/* fullScreen 페이지만 flex-1 min-h-0 flex-col 래퍼로 감싼다.
            animate-page-in이 flex-col이라 이 래퍼가 알림바(위 형제)를 뺀 남은 높이를 차지 →
            안쪽 h-full 페이지 루트가 모바일 하단 네비 밑으로 안 넘침 (2026-07-24 전수수정).
            비 fullScreen 페이지는 기존 block 흐름 그대로 두어 포매팅 컨텍스트 변화 없음. */}
        {/* key={currentPage} → 페이지 이동 시 바운더리 리셋 (한 페이지 청크 실패가 다른 페이지로 안 번지게) */}
        {FULLSCREEN_PAGES.has(currentPage) ? (
          <div className="flex-1 min-h-0 flex flex-col">
            <ChunkErrorBoundary key={currentPage}>
              <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--muted-foreground)]" role="status">화면 불러오는 중…</div>}>{renderPage()}</Suspense>
            </ChunkErrorBoundary>
          </div>
        ) : (
          <ChunkErrorBoundary key={currentPage}>
            <Suspense fallback={<div className="p-8 text-center text-sm text-[var(--muted-foreground)]" role="status">화면 불러오는 중…</div>}>{renderPage()}</Suspense>
          </ChunkErrorBoundary>
        )}
      </AppLayout>

      {/* Order detail modal */}
      {selectedOrder && (
        <OrderDetail
          isOpen={!!selectedOrder}
          onClose={() => { setSelectedOrder(null); setDetailOrderList([]); }}
          order={selectedOrder}
          navigation={(() => {
            const index = detailOrderList.findIndex(item => (item.id || item.orderNumber) === (selectedOrder.id || selectedOrder.orderNumber));
            if (index < 0) return null;
            const currentOrder = (item) => item ? (orders.find(order => (order.id || order.orderNumber) === (item.id || item.orderNumber)) || item) : null;
            return { index, total: detailOrderList.length, direction: detailDirection, previous: currentOrder(detailOrderList[index - 1]), next: currentOrder(detailOrderList[index + 1]), go: (step) => {
              const next = detailOrderList[index + step];
              if (!next) return;
              setDetailDirection(step);
              setSelectedOrder(currentOrder(next));
            } };
          })()}
          customers={customers}
          onUpdateOrder={async (id, data, opts) => {
            const result = await handleUpdateOrder(id, data, opts);
            if (result) {
              setSelectedOrder((prev) =>
                prev ? {
                  ...prev,
                  ...data,
                  customerName: data.customer_name ?? prev.customerName,
                  customerPhone: data.customer_phone ?? prev.customerPhone,
                  customerAddress: data.customer_address ?? prev.customerAddress,
                  totalAmount: data.total ?? prev.totalAmount,
                  totalReturned: data.total_returned ?? prev.totalReturned,
                  returns: data.returns ?? prev.returns,
                } : prev
              );
            }
            return result;
          }}
          products={products}
          onSaveOrderReturn={handleSaveOrderReturn}
          orders={orders}
          showToast={showToast}
        />
      )}

      {/* Save cart modal */}
      {showSaveCartModal && (
        <SaveCartModal
          isOpen={showSaveCartModal}
          onSave={async (data) => {
            const now = new Date();
            const totalAmount = cart.reduce((sum, item) => {
              const price = priceType === 'wholesale' ? (item.wholesale || item.price || item.retail || 0) : (item.retail || item.price || item.wholesale || 0);
              return sum + price * item.quantity;
            }, 0);
            await handleSaveCart({
              name: data.name,
              phone: data.phone,
              address: data.address,
              delivery_date: data.deliveryDate,
              status: data.status,
              priority: data.priority,
              memo: loadedCustomerMemo(loadedCustomer, data.name, data.memo),
              items: cart.map(item => ({
                id: item.id,
                name: item.name,
                category: item.category,
                wholesale: item.wholesale,
                retail: item.retail,
                quantity: item.quantity,
                // 🚨 비과세 플래그 보존 — 빠뜨리면 저장 카트를 불러왔을 때 택배비가 과세로 돌아감
                ...(item.taxFree === true ? { taxFree: true } : {}),
              })),
              total: totalAmount,
              price_type: priceType,
              date: now.toLocaleDateString('ko-KR'),
              time: now.toLocaleTimeString('ko-KR'),
              created_at: now.toISOString(),
            });
            setShowSaveCartModal(false);
            setSaveCartCustomerOverride(null);
            // 장바구니 초기화 + 메인화면(POS)으로 복귀
            setCart([]);
            setLoadedCustomer(null);
            setSearchTerm('');
            setSelectedCategory('전체');
          }}
          cart={cart}
          priceType={priceType}
          formatPrice={formatPrice}
          customerName={saveCartCustomerOverride?.name || cartCustomerName}
          initialPhone={saveCartCustomerOverride?.phone || loadedCustomer?.phone || ''}
          initialAddress={saveCartCustomerOverride?.address || loadedCustomer?.address || ''}
          customers={customers}
          onBack={() => { setShowSaveCartModal(false); setSaveCartCustomerOverride(null); }}
          onCloseAll={() => { setShowSaveCartModal(false); setSaveCartCustomerOverride(null); setCart([]); setLoadedCustomer(null); setSearchTerm(''); setSelectedCategory('전체'); }}
        />
      )}

      {/* Quick calculator */}
      {showQuickCalc && (
        <QuickCalculator onClose={() => setShowQuickCalc(false)} />
      )}

      {/* ⌘K 스마트 커맨드바 */}
      <CommandBar
        open={showCommandBar}
        onClose={() => setShowCommandBar(false)}
        products={products}
        customers={customers}
        orders={orders}
        onNavigate={(page) => { setCurrentPage(page); setShowCommandBar(false); }}
        onAddToCart={(product) => {
          setCartWithHistory(prev => {
            const existing = prev.find(it => it.id === product.id);
            if (existing) return prev.map(it => it.id === product.id ? { ...it, quantity: it.quantity + 1 } : it);
            return [...prev, { ...product, quantity: 1 }];
          });
          setCurrentPage('pos');
        }}
        onViewOrder={(order) => { setSelectedOrder(order); setShowCommandBar(false); }}
        onViewCustomer={(customer) => { setCurrentPage('customers'); setShowCommandBar(false); }}
        showToast={showToast}
      />

      {/* Notification settings */}
      {showNotificationSettings && (
        <NotificationSettings
          isOpen={showNotificationSettings}
          onClose={() => setShowNotificationSettings(false)}
          settings={notificationSettings}
          onSave={(updated) => {
            setNotificationSettings(updated);
            showToast('알림 설정이 저장되었습니다', 'success');
          }}
        />
      )}

      {/* 주문 저장 로딩 오버레이 (POS 외 페이지용) */}
      {isSaving && currentPage !== 'pos' && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(6px)' }}
        >
          <div
            className="flex flex-col items-center gap-4 p-8 rounded-2xl shadow-2xl mx-4 animate-pulse"
            style={{ background: 'var(--card)', minWidth: '240px' }}
          >
            <div className="relative w-16 h-16">
              <div
                className="absolute inset-0 rounded-full border-4 animate-spin"
                style={{ borderColor: 'var(--muted)', borderTopColor: 'var(--primary)' }}
              />
              <div
                className="absolute inset-2 rounded-full border-4 animate-spin"
                style={{ borderColor: 'transparent', borderBottomColor: 'var(--primary)', animationDirection: 'reverse', animationDuration: '0.8s' }}
              />
            </div>
            <p className="text-lg font-bold" style={{ color: 'var(--foreground)' }}>
              {savingStep || '처리 중...'}
            </p>
            <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>
              잠시만 기다려주세요
            </p>
          </div>
        </div>
      )}

      {/* Toast notifications */}
      {toast.message && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast({ message: '', type: 'info' })}
        />
      )}

      {/* ↩️ 실행취소 스낵바 — 삭제 등 되돌릴 수 있는 작업 후 노출 (데스크탑 Ctrl+Z + 태블릿/폰 터치 공용) */}
      {undoHint && (
        <div
          className="fixed left-1/2 z-[120] bottom-20 md:bottom-6 w-[calc(100%-2rem)] max-w-sm"
          style={{ transform: 'translateX(-50%)' }}
          role="status"
        >
          <div
            className="flex items-center gap-3 rounded-xl px-4 py-3 shadow-2xl border"
            style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
          >
            <span className="text-lg flex-shrink-0" aria-hidden>🗑️</span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold break-words leading-snug" style={{ color: 'var(--foreground)' }}>
                {undoHint.label}
              </p>
              <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                되돌리려면 실행취소 (Ctrl+Z)
              </p>
            </div>
            <button
              onClick={performUndo}
              className="flex-shrink-0 flex items-center gap-1 px-3 py-2 rounded-lg text-sm font-bold transition-all active:scale-95"
              style={{ background: 'var(--primary)', color: 'white' }}
            >
              ↩️ 실행취소
            </button>
            <button
              onClick={() => setUndoHint(null)}
              className="flex-shrink-0 p-1.5 rounded-full hover:bg-[var(--muted)] text-xs"
              style={{ color: 'var(--muted-foreground)' }}
              aria-label="닫기"
            >
              ✕
            </button>
          </div>
        </div>
      )}

    </>
  );
}
