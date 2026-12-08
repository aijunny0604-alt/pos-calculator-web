import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnosticTarget, getDiagnostics, installDiagnostics } from '../src/lib/systemDiagnostics.mjs';

const origin = 'https://pos.example/pos/';
const orders = 'https://example.supabase.co/rest/v1/orders?customer=PRIVATE_PHONE';

test('diagnostic targets omit query values, account names, file paths and request contents', () => {
  assert.deepEqual(diagnosticTarget(orders, { method: 'post', body: 'SECRET' }, origin),
    { service: 'supabase', operation: '주문', method: 'POST' });
  assert.deepEqual(diagnosticTarget('https://example.supabase.co/storage/v1/private/phone.jpg', {}, origin),
    { service: 'supabase', operation: '파일 저장소', method: 'GET' });
  assert.equal(diagnosticTarget('/pos/assets/logo.png', {}, origin), null);
});

test('fetch records status and outages, preserves response handling, and tracks recovery by operation', async () => {
  let status = 503;
  let transportFailure = null;
  const browser = Object.assign(new EventTarget(), {
    location: { href: origin }, navigator: { onLine: true },
    fetch: async () => {
      if (transportFailure) throw transportFailure;
      return new Response('SECRET_RESPONSE', {status});
    },
  });
  installDiagnostics(browser);
  installDiagnostics(browser);

  assert.equal(await (await browser.fetch(orders)).text(), 'SECRET_RESPONSE');
  await browser.fetch(orders);
  assert.equal(getDiagnostics()[0].code, '503');
  assert.equal(getDiagnostics()[0].count, 2);
  assert.equal(getDiagnostics()[0].recoveredAt, null);
  status = 200;
  await browser.fetch(orders, { method: 'POST' });
  assert.equal(getDiagnostics()[0].recoveredAt, null);
  await browser.fetch(orders);
  assert.equal(typeof getDiagnostics()[0].recoveredAt, 'number');

  browser.navigator.onLine = false;
  browser.dispatchEvent(new Event('offline'));
  assert.equal(getDiagnostics()[0].code, 'OFFLINE');
  browser.navigator.onLine = true;
  browser.dispatchEvent(new Event('online'));
  assert.equal(typeof getDiagnostics()[0].recoveredAt, 'number');

  transportFailure = new DOMException('secret reason', 'AbortError');
  await assert.rejects(browser.fetch(orders), { name: 'AbortError' });
  assert.equal(getDiagnostics().length, 2);
  transportFailure = new DOMException('secret reason', 'TimeoutError');
  await assert.rejects(browser.fetch(orders), { name: 'TimeoutError' });
  assert.equal(getDiagnostics()[0].code, 'REQUEST_TIMEOUT');
  assert.doesNotMatch(JSON.stringify(getDiagnostics()), /PRIVATE_PHONE|SECRET|secret reason|example\.supabase/);
});
