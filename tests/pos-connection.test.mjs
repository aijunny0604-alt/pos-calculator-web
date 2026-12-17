import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCoreData, fetchPosJSON, fetchPosRows } from '../src/lib/posConnection.js';

test('empty successful lists are valid; null failed reads are not online', () => {
  assert.doesNotThrow(() => validateCoreData([], [], [], []));
  for (let i = 0; i < 4; i++) {
    const lists = [[], [], [], []]; lists[i] = null;
    assert.throws(() => validateCoreData(...lists));
  }
});
test('GET has a deadline and failed reads are not silently retried', async () => {
  let calls = 0;
  await assert.rejects(fetchPosJSON('https://example.test', {}, async (_, options) => {
    calls++; assert.ok(options.signal instanceof AbortSignal);
    return new Response('unavailable', {status: 503});
  }), /503/);
  assert.equal(calls, 1);
});

test('조회기간을 바꾸면 진행 중이던 이전 조회와 후속 페이지 요청을 중단한다', async () => {
  const controller = new AbortController();
  let calls = 0;
  const request = fetchPosRows('https://example.test/rest/v1/external_orders', {
    signal: controller.signal,
  }, async (_, { signal }) => {
    calls++;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('pagination without an exact count crosses shorter PostgREST pages', async () => {
  const offsets = [];
  const rows = await fetchPosRows('https://example.test/rest/v1/external_products?order=id.asc', {
    confirmEndWithoutCount: true,
  }, async (url, options) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    offsets.push(offset);
    assert.equal(options.confirmEndWithoutCount, undefined);
    assert.equal(options.headers?.Prefer, undefined);
    const pages = { 0: ['A', 'B'], 2: ['C'], 3: [] };
    const ranges = { 0: '0-1/*', 2: '2-2/*', 3: '*/*' };
    return new Response(JSON.stringify(pages[offset]), { headers: { 'Content-Range': ranges[offset] } });
  });
  assert.deepEqual(offsets, [0, 2, 3]);
  assert.deepEqual(rows, ['A', 'B', 'C']);
});
test('writes preserve caller options and are never retried on network failure', async () => {
  const options = {method: 'POST', body: '{}'}; let calls = 0;
  await assert.rejects(fetchPosJSON('https://example.test', options, async (_, received) => {
    calls++; assert.equal(received, options); throw new TypeError('network');
  }), /network/);
  assert.equal(calls, 1);
});

test('core read failures and recovery report the specific resource without retrying writes', async () => {
  const originalWindow = globalThis.window;
  const events = [];
  globalThis.window = { dispatchEvent: event => events.push(event.detail) };
  try {
    await assert.rejects(fetchPosJSON('https://example.test/rest/v1/orders?limit=1', {}, async () => new Response('down', { status: 503 })));
    await fetchPosJSON('https://example.test/rest/v1/products?limit=1', {}, async () => new Response('[]', { status: 200 }));
    await assert.rejects(fetchPosJSON('https://example.test/rest/v1/orders', { method:'POST' }, async () => { throw new TypeError('network'); }));
    assert.deepEqual(events, [{ result:'failure', resource:'orders' }, { result:'success', resource:'products' }]);
  } finally { globalThis.window = originalWindow; }
});

test('주문 두 번째 페이지가 실패하면 중간 성공으로 연결 상태를 초기화하지 않는다', async () => {
  const before = globalThis.window;
  const events = [];
  globalThis.window = {dispatchEvent: e => events.push(e.detail)};
  try {
    const url = 'https://example.test/rest/v1/orders';
    await assert.rejects(fetchPosRows(url, {}, async target => {
      const offset = Number(new URL(target).searchParams.get('offset'));
      return offset ? new Response('busy', {status:503}) :
        new Response('[{}]', {headers:{'Content-Range':'0-0/2'}});
    }), /503/);
    assert.deepEqual(events, [{result:'failure',resource:'orders'}]);
    await fetchPosRows(url, {}, async () => new Response('[]'));
    assert.deepEqual(events.at(-1), {result:'success',resource:'orders'});
  } finally {globalThis.window = before;}
});

test('통신 전환으로 취소된 응답은 정상이나 장애로 기록하지 않고 다음 페이지도 읽지 않는다', async () => {
  const before = globalThis.window;
  const controller = new AbortController();
  const events = [];
  globalThis.window = {dispatchEvent:e => events.push(e.detail)};
  let reads = 0;
  try {
    await assert.rejects(fetchPosRows('https://example.test/rest/v1/orders', {signal:controller.signal}, async () => {
      reads++;
      controller.abort();
      return new Response('[{}]', {headers:{'Content-Range':'0-0/2'}});
    }), {name:'AbortError'});
    assert.equal(reads,1);
    assert.deepEqual(events,[]);
  } finally {globalThis.window = before;}
});
