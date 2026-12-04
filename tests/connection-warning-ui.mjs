import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let serverDown = true;
  let productName = '연결 전 샘플 상품';
  let cartsDown = false;
  let probes = 0;
  let snapshots = 0;
  let writes = 0;
  await context.route('https://**/*', route => {
    const url = new URL(route.request().url());
    const core = /\/rest\/v1\/(orders|products|customers|saved_carts)$/.test(url.pathname);
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method());
    if (core && !read) writes++;
    if (core && read && route.request().method() !== 'OPTIONS') {
      if (url.searchParams.get('select') === 'id' && url.searchParams.get('limit') === '1' && url.pathname.endsWith('/products')) probes++;
      if (url.searchParams.has('offset') && url.pathname.endsWith('/orders') && !url.searchParams.has('created_at')) snapshots++;
    }
    const failing = core && route.request().method() !== 'OPTIONS' && (serverDown || cartsDown && url.pathname.endsWith('/saved_carts'));
    const rows = read && url.pathname.endsWith('/rest/v1/products') && route.request().method() === 'GET'
      ? [{ id:1, name:productName, category:'연결 테스트', wholesale:1000, retail:1200, stock:3 }] : [];
    return route.fulfill({ status: failing ? 503 : 200, contentType:'application/json', headers: { 'access-control-allow-origin':'*' }, body: failing ? '{}' : JSON.stringify(rows) });
  });
  await context.routeWebSocket('**/*', ws => ws.close());
  await context.addInitScript(() => sessionStorage.setItem('pos_current_page', 'pos'));
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(process.env.POS_TEST_URL || 'http://127.0.0.1:5191/pos-calculator-web/');
  const serverWarning = page.getByText('서버 연결이 원활하지 않습니다', { exact: true });
  const offlineWarning = page.getByText('인터넷 연결이 끊겼습니다', { exact: true });
  const retryButton = page.getByRole('button', { name: '지금 다시 확인', exact: true });
  const banner = page.getByText('저장 결과가 불확실한 작업은 중복 처리하기 전에 내역을 확인해 주세요.', { exact: true });
  await page.getByRole('status').filter({ hasText: '서버 데이터 불러오는 중' }).waitFor();
  assert.equal(await serverWarning.isVisible(), false, '장애 안내 전에는 로딩 상태만 표시한다');
  await serverWarning.waitFor();
  await retryButton.waitFor();
  assert.ok(snapshots >= 1);
  const firstSnapshots = snapshots;
  await page.clock.runFor(6200);
  await retryButton.waitFor();
  assert.equal(probes, 1);
  assert.equal(snapshots, firstSnapshots, '서버 미응답 중에는 전체 주문을 다시 읽지 않는다');

  serverDown = false;
  cartsDown = true;
  await page.clock.fastForward(19000);
  await retryButton.waitFor();
  assert.ok(probes >= 2);
  assert.ok(snapshots > firstSnapshots);
  assert.equal(await serverWarning.isVisible(), true, '상품 응답만으로 복구 처리하지 않는다');
  cartsDown = false;
  await page.clock.fastForward(38000);
  await banner.waitFor({ state: 'hidden' });

  await page.getByText(productName, { exact: true }).waitFor();
  serverDown = true;
  await page.evaluate(async () => {
    const { supabase } = await import('/pos-calculator-web/src/lib/supabase.js');
    await Promise.all([supabase.getProducts(), supabase.getCustomers()]);
  });
  await serverWarning.waitFor();
  const runtimeSnapshots = snapshots;
  await page.clock.fastForward(7000);
  await retryButton.waitFor();
  assert.equal(snapshots, runtimeSnapshots);
  productName = '재연결 후 샘플 상품';
  serverDown = false;
  await page.clock.fastForward(19000);
  await banner.waitFor({ state: 'hidden' });
  await page.getByText(productName, { exact: true }).waitFor();
  assert.ok(snapshots > runtimeSnapshots, '사용 중 장애가 끝나면 화면을 새로 고치지 않아도 전체 주문을 갱신한다');

  await context.setOffline(true);
  await offlineWarning.waitFor();
  const offlineProbes = probes;
  await page.clock.fastForward(8000);
  assert.equal(probes, offlineProbes, '브라우저가 오프라인일 때는 재시도하지 않는다');
  await context.setOffline(false);
  await banner.waitFor({ state: 'hidden' });
  assert.equal(probes, offlineProbes + 1, '인터넷 재연결 시 타이머를 기다리지 않는다');

  await page.getByText(productName, { exact: true }).waitFor();
  serverDown = true;
  await page.evaluate(async () => {
    const { supabase } = await import('/pos-calculator-web/src/lib/supabase.js');
    await Promise.all([supabase.getProducts(), supabase.getCustomers()]);
  });
  await serverWarning.waitFor();
  serverDown = false;
  await retryButton.click();
  await banner.waitFor({ state: 'hidden' });
  assert.equal(writes, 0);
  console.log('초기 장애, 일부 조회만 복구, 사용 중 장애, 인터넷 재연결, 수동 재시도와 쓰기 재전송 없음 확인');
} finally { await browser.close(); }
