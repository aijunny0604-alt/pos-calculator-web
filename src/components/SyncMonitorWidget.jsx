// 스마트스토어 sync 모니터링 위젯 (Codex B 권장)
// 마지막 sync 시각 / 24h 성공률 / LIVE/STALE 상태 / [지금 동기화] 수동 트리거

import { useEffect, useId, useRef, useState, useCallback } from 'react';
import { RefreshCw, AlertTriangle, CheckCircle2, Clock, Package, ClipboardCheck, Target, AlertCircle } from 'lucide-react';
import { supabase, supabaseClient } from '@/lib/supabase';

const REFRESH_INTERVAL_MS = 60_000;
const LIVE_WINDOW_MS = 6 * 60 * 1000; // 6분 안에 sync 있으면 LIVE (5분 cron + 1분 여유)

export default function SyncMonitorWidget({ showToast, connected = true, compact = false }) {
  const detailsId = useId();
  const [stats, setStats] = useState(null);
  const [summary, setSummary] = useState(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsError, setDetailsError] = useState(false);
  const [failed, setFailed] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const running = useRef(false);
  const nextCheck = useRef(0);

  const reload = useCallback(async () => {
    if (!connected || !navigator.onLine || running.current || Date.now() < nextCheck.current) return;
    running.current = true;
    try {
      setSummary(await supabase.getNaverSyncHealth());
      nextCheck.current = Date.now() + 30_000;
      setFailed(false);
    } catch {
      nextCheck.current = Date.now() + 120_000;
      setFailed(true);
    } finally {
      running.current = false;
    }
  }, [connected]);

  useEffect(() => {
    if (!connected) return;
    nextCheck.current = 0;
    const checkVisible = () => { if (!document.hidden) void reload(); };
    checkVisible();
    const id = setInterval(checkVisible, REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', checkVisible);
    };
  }, [connected, reload]);

  const readDetails = async () => {
    if (!connected || detailsLoading) return;
    setDetailsOpen(true);
    setDetailsLoading(true);
    setDetailsError(false);
    try {
      setStats(await supabase.getNaverSyncDailyStats());
    } catch {
      setDetailsError(true);
    } finally {
      setDetailsLoading(false);
    }
  };

  const handleManualSync = async () => {
    setTriggering(true);
    try {
      // RPC 호출 → 매장 PC가 다음 사이클(최대 5분)에 즉시 처리
      const { error } = await supabaseClient.rpc('request_naver_sync_now');
      if (error) throw error;
      showToast?.('동기화 요청됨 — 매장 PC가 다음 사이클에 처리 (최대 5분)', 'success');
    } catch (e) {
      showToast?.(`동기화 요청 실패: ${e.message}`, 'error');
    } finally {
      setTriggering(false);
    }
  };

  const fmtRelative = (iso) => {
    if (!iso) return '-';
    const diff = Date.now() - new Date(iso).getTime();
    if (diff < 60_000) return '방금 전';
    if (diff < 3600_000) return `${Math.floor(diff / 60_000)}분 전`;
    if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}시간 전`;
    return `${Math.floor(diff / 86400_000)}일 전`;
  };

  const lastCompleted = summary?.lastCompleted;
  const lastSuccessAt = summary?.lastSuccessAt;
  const isLive = connected && !failed && lastCompleted &&
    ['success', 'no-changes'].includes(lastCompleted.status) &&
    Date.now() - Date.parse(lastSuccessAt) < LIVE_WINDOW_MS;
  const statusInfo = isLive
    ? { label: 'LIVE', color: '#00ff88', bg: 'rgba(0,255,136,0.12)', icon: CheckCircle2 }
    : { label: !connected || failed ? '연결 확인 필요' : summary ? '동기화 확인 필요' : '확인 중', color: '#ffaa00', bg: 'rgba(255,170,0,0.12)', icon: AlertTriangle };
  const StatusIcon = statusInfo.icon;

  return (
    <div className={compact ? "rounded-lg border px-2.5 py-1" : "rounded-lg border p-3 mb-3"}
      style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>

      {/* === 상단 라인: LIVE/STALE + 마지막 sync + 24h 성공률 + 수동버튼 === */}
      <div className={compact ? "flex flex-wrap items-center gap-x-2 gap-y-1" : "flex flex-wrap items-center gap-3"}>
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold"
          style={{ background: statusInfo.bg, color: statusInfo.color }}>
          <StatusIcon className="w-3.5 h-3.5" />
          {statusInfo.label}
        </div>

        <div className="flex items-center gap-1.5 text-sm" style={{ color: 'var(--foreground)' }}>
          <Clock className="w-3.5 h-3.5 opacity-60" />
          <span className="opacity-70">마지막 성공</span>
          <span className="font-medium">{fmtRelative(lastSuccessAt)}</span>
        </div>

        <button type="button" className="min-h-9 rounded-lg border px-2 text-xs font-semibold"
          aria-expanded={detailsOpen} aria-controls={detailsId} disabled={!connected || detailsLoading}
          onClick={() => detailsOpen ? setDetailsOpen(false) : void readDetails()}>
          {detailsLoading ? '통계 조회 중…' : detailsOpen ? '통계 닫기' : '24시간 통계 조회'}
        </button>

        <button
          onClick={handleManualSync}
          disabled={!connected || triggering}
          className="ml-auto px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          style={{ background: 'var(--primary)', color: 'white' }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${triggering ? 'animate-spin' : ''}`} />
          <span>{triggering ? '요청 중…' : '지금 동기화'}</span>
        </button>
      </div>

      {/* === 24시간 상세 통계 그리드 === */}
      {detailsOpen && <div id={detailsId} className="mt-3 border-t pt-3">
        {detailsError && <p role="status" className="text-xs text-[var(--warning)]">통계를 불러오지 못했습니다. 기존 조회값이 있으면 아래에 표시합니다.</p>}
        {stats && <>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--muted-foreground)]">
            <span>기록된 동기화 성공률 {stats.successRate == null ? '기록 없음' : `${stats.successRate}% · ${stats.last24hTotal}회`}</span>
            <span>조회 {new Date(stats.checkedAt).toLocaleTimeString('ko-KR')}</span>
            <button type="button" onClick={readDetails} disabled={!connected || detailsLoading} className="underline">다시 조회</button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <StatBox
          icon={Package}
          label="24h 신규 주문"
          value={`${stats?.newOrders24h ?? 0}건`}
          color="#4dffff"
        />
        <StatBox
          icon={ClipboardCheck}
          label="발주확인 자동"
          value={`${stats?.confirmOk24h ?? 0}건`}
          color="#00ff88"
          sub={stats?.confirmFail24h > 0 ? `실패 ${stats.confirmFail24h}` : null}
          subColor="#ff4d6d"
        />
        <StatBox
          icon={Target}
          label="매칭률"
          value={stats?.matchRate24h !== null && stats?.matchRate24h !== undefined ? `${stats.matchRate24h}%` : '-'}
          sub={stats?.totalItems24h > 0 ? `${stats.matchedItems24h}/${stats.totalItems24h}` : null}
          color={stats?.matchRate24h >= 80 ? '#00ff88' : stats?.matchRate24h >= 50 ? '#ffaa00' : '#a78bfa'}
        />
        <StatBox
          icon={AlertCircle}
          label="확인 영구실패"
          value={`${stats?.confirmFail24h ?? 0}건`}
          color={stats?.confirmFail24h > 0 ? '#ff4d6d' : '#7e9cb8'}
          sub={stats?.confirmFail24h > 0 ? '수동 확인 필요' : 'OK'}
          subColor={stats?.confirmFail24h > 0 ? '#ff4d6d' : '#7e9cb8'}
        />
          </div>
        </>}
      </div>}
    </div>
  );
}

function StatBox({ icon: Icon, label, value, sub, color, subColor }) {
  return (
    <div className="rounded-lg p-2 border" style={{ background: 'var(--background)', borderColor: 'var(--border)' }}>
      <div className="text-[10px] opacity-60 flex items-center gap-1 truncate">
        <Icon className="w-3 h-3 flex-shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <div className="text-base sm:text-lg font-bold mt-0.5" style={{ color: color || 'var(--foreground)' }}>
        {value}
      </div>
      {sub && (
        <div className="text-[10px] mt-0.5" style={{ color: subColor || 'var(--muted-foreground)', opacity: 0.8 }}>
          {sub}
        </div>
      )}
    </div>
  );
}
