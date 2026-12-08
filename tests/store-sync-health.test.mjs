import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStoreSyncIssue, summarizeStoreSync } from '../src/lib/storeSyncHealth.js';

const now = Date.parse('2026-12-08T04:45:00Z');
const record = (status, minutesAgo = 0) => ({
  status,
  finished_at: new Date(now - minutesAgo * 60_000).toISOString(),
});

test('reports app authentication errors and consecutive failures', () => {
  const failed = record('failed');
  const ok = record('no-changes', 5);
  const summary = summarizeStoreSync([failed, ok]);
  assert.equal(getStoreSyncIssue(summary, true, now), 'auth');
  assert.equal(getStoreSyncIssue(summary, false, now), null);
  assert.equal(getStoreSyncIssue(summarizeStoreSync([failed, record('failed', 1), ok]), false, now), 'failed');
  assert.equal(getStoreSyncIssue(summarizeStoreSync([record('no-token')]), false, now), 'auth');
});

test('recovers with a newer success and distinguishes absent data from stale success', () => {
  assert.equal(getStoreSyncIssue(summarizeStoreSync([record('no-changes'), record('failed', 5)]), true, now), null);
  assert.equal(getStoreSyncIssue(summarizeStoreSync([record('success', 14)]), false, now), null);
  assert.equal(getStoreSyncIssue(summarizeStoreSync([record('success', 15)]), false, now), 'stale');
  assert.equal(getStoreSyncIssue(summarizeStoreSync([record('failed'), record('success', 15)]), false, now), 'stale');
  assert.equal(getStoreSyncIssue(summarizeStoreSync([]), false, now), null);
});
