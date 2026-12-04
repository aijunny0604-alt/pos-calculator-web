import { useState, useEffect, useRef } from 'react';
import Sidebar from './Sidebar';
import Header from './Header';
import MobileNav from './MobileNav';

// 자체 레이아웃(sticky header, 패딩)을 관리하는 페이지
const fullScreenPages = ['pos', 'orders', 'customers', 'saved-carts', 'stock', 'shipping', 'burnway-stock', 'ai-order', 'ai-analytics', 'smartstore'];

export default function AppLayout({ children, persistentContent, currentPage, onNavigate, isOnline, connectionChecking, orderCount = 0, savedCartCount = 0, shippingCount = 0, smartstoreCount = 0 }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const isFullScreen = fullScreenPages.includes(currentPage);

  // 페이지 전환 페이드인 애니메이션
  const [fadeKey, setFadeKey] = useState(currentPage);
  const [fading, setFading] = useState(false);
  const prevPage = useRef(currentPage);
  const pageAnimationStyle = currentPage === 'ai-analytics'
    ? {
        animationDuration: '1100ms',
        animationTimingFunction: 'cubic-bezier(0.4,0,0.2,1)',
      }
    : { animationDuration: '280ms' };

  useEffect(() => {
    if (currentPage !== prevPage.current) {
      prevPage.current = currentPage;
      setFading(true);
      const t = requestAnimationFrame(() => {
        setFadeKey(currentPage);
        setFading(false);
      });
      return () => cancelAnimationFrame(t);
    }
  }, [currentPage]);

  // Listen for 'toggle-sidebar' custom events from fullscreen pages
  useEffect(() => {
    const toggleHandler = () => setSidebarOpen(prev => !prev);
    const openHandler = () => setSidebarOpen(true);
    window.addEventListener('toggle-sidebar', toggleHandler);
    window.addEventListener('open-sidebar', openHandler);
    return () => {
      window.removeEventListener('toggle-sidebar', toggleHandler);
      window.removeEventListener('open-sidebar', openHandler);
    };
  }, []);

  return (
    <div className={`move-app flex h-[100dvh] overflow-hidden bg-[var(--background)] ${currentPage === 'ai-analytics' ? 'movis-shell' : ''}`}>
      {/* Desktop Sidebar */}
      <aside className="move-sidebar hidden md:flex md:w-64 md:flex-col border-r border-[var(--border)] bg-[var(--card)]">
        <Sidebar currentPage={currentPage} onNavigate={onNavigate} isOnline={isOnline} connectionChecking={connectionChecking} orderCount={orderCount} savedCartCount={savedCartCount} shippingCount={shippingCount} smartstoreCount={smartstoreCount} />
      </aside>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-[45] md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSidebarOpen(false)} />
          <aside className="move-sidebar relative w-64 h-full bg-[var(--card)] shadow-xl">
            <Sidebar
              currentPage={currentPage}
              onNavigate={(page) => { onNavigate(page); setSidebarOpen(false); }}
              isOnline={isOnline}
              connectionChecking={connectionChecking}
              orderCount={orderCount}
              savedCartCount={savedCartCount}
              shippingCount={shippingCount}
              smartstoreCount={smartstoreCount}
            />
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex h-full flex-1 flex-col overflow-hidden">
        {!isFullScreen && (
          // 데스크탑에서 헤더 숨김 — 페이지 내부 큰 h1로 통일 (2026-05-12 사용자 요청)
          // 모바일은 햄버거 메뉴 위해 유지
          <div className="md:hidden">
            <Header onMenuClick={() => setSidebarOpen(prev => !prev)} currentPage={currentPage} isOnline={isOnline} connectionChecking={connectionChecking} />
          </div>
        )}
        <main className={`move-main flex-1 min-h-0 h-full overflow-y-auto scroll-smooth ${
          isFullScreen
            ? 'pb-16 md:pb-0'
            : 'p-2 sm:p-4 md:p-6 pb-20 md:pb-6'
        }`} style={{ WebkitOverflowScrolling: 'touch' }}>
          <div
            key={fadeKey}
            /* fullScreen 페이지는 flex-col로 → 위쪽 예약 알림 바(ReservationAlertBar)가 형제로
               쌓여도, 아래 페이지 래퍼(App.jsx의 flex-1 min-h-0)가 남은 높이만 차지해
               h-full 루트가 모바일 하단 네비 밑으로 넘치지 않는다 (2026-07-24 전수수정) */
            className={`animate-page-in ${isFullScreen ? 'h-full min-h-0 flex flex-col' : 'min-h-full h-full'}`}
            style={{ ...pageAnimationStyle, ...(persistentContent && currentPage === 'ai-analytics' ? { display: 'none' } : {}) }}
          >
            {children}
          </div>
          {/* 페이지 애니메이션 key 바깥에서 유지: 이동해도 무비스 요청·확인 대기를 보존한다. */}
          <div key="movis-session" data-movis-session hidden={currentPage !== 'ai-analytics'}
            className="h-full min-h-0 flex-col" style={{ display: currentPage === 'ai-analytics' ? 'flex' : 'none' }}>
            {persistentContent}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Nav - POS 페이지에서 숨김 */}
      {currentPage !== 'pos' && (
        <MobileNav currentPage={currentPage} onNavigate={onNavigate} orderCount={orderCount} savedCartCount={savedCartCount} shippingCount={shippingCount} smartstoreCount={smartstoreCount} />
      )}
    </div>
  );
}
