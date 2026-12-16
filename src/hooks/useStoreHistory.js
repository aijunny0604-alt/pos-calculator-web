import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { missingStoreWindows, storeHistoryWindow } from '@/lib/storeMonitorData';

const empty = { covered: [], orders: [], items: {} };

// 기간 조회 캐시는 이 화면에서만 유지한다. 실시간 모니터링 결과가 항상 우선한다.
export default function useStoreHistory(live, liveItems, range, enabled) {
  const [cache, setCache] = useState(empty);
  const [failed, setFailed] = useState(null);
  const request = useMemo(() => enabled ? storeHistoryWindow(live, range) : null, [enabled, live, range]);
  const gaps = missingStoreWindows(request, cache.covered);
  const from = gaps[0]?.from, to = gaps[0]?.to;
  const key = from == null ? null : `${from}/${to}`;
  const error = !!key && key === failed;
  useEffect(() => {
    if (!key || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const rows = await supabase.getStoreHistory({ from, to }, signal);
        if (signal.aborted) return;
        const items = await supabase.getExternalOrderItemsByOrders(rows.map(row => row.id), { strict: true, signal });
        if (signal.aborted) return;
        setCache(prev => ({
          covered: [...prev.covered, { from, to }],
          orders: [...prev.orders, ...rows],
          items: { ...prev.items, ...items },
        }));
      } catch {
        if (!signal.aborted) setFailed(key);
      }
    };
    const timer = setTimeout(load, 180);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [from, to, key, error]);

  const orders = useMemo(() => request
    ? [...new Map([...cache.orders, ...live].map(order => [order.id, order])).values()]
    : live, [request, cache.orders, live]);
  const itemsByOrder = useMemo(() => request ? { ...cache.items, ...liveItems } : liveItems,
    [request, cache.items, liveItems]);
  return { orders, itemsByOrder, loading: !!key && !error, error,
    retry: () => setFailed(null),
    reset: () => { setFailed(null); setCache(empty); },
  };
}
