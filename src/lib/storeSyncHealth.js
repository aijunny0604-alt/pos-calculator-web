const completedOk = status => status === 'success' || status === 'no-changes';
const failedRun = status => status === 'failed' || status === 'no-token';
const staleAfter = 15 * 60_000;

export function summarizeStoreSync(rows) {
  const lastCompleted = rows[0];
  const lastSuccess = rows.find(row => completedOk(row.status));
  return {
    lastCompleted,
    lastSuccessAt: lastSuccess?.finished_at || lastSuccess?.started_at,
    repeatedFailure: failedRun(lastCompleted?.status) && failedRun(rows[1]?.status),
  };
}

export function getStoreSyncIssue(summary, invalidApp = false, now = Date.now()) {
  const status = summary.lastCompleted?.status;
  if (status === 'no-token' || (status === 'failed' && invalidApp)) return 'auth';
  if (summary.repeatedFailure) return 'failed';
  const lastSuccess = Date.parse(summary.lastSuccessAt);
  if (completedOk(status) && Number.isFinite(lastSuccess) && now - lastSuccess >= staleAfter) return 'stale';
  return null;
}
