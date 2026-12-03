import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const url = process.env.POS_TEST_URL || 'http://127.0.0.1:5209/pos-calculator-web/';
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ width:1536, height:864 }, { width:360, height:800 }]) {
    const mobile = viewport.width < 400;
    const context = await browser.newContext({ viewport, hasTouch:mobile, isMobile:mobile, deviceScaleFactor:mobile ? 3 : 1 });
    const orders = [];
    const writes = [];
    let wholesale = 11000;
    let serverDown = false;
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, async route => {
      const request = route.request();
      const target = new URL(request.url());
      const method = request.method();
      const table = target.pathname.split('/').at(-1);
      const realData = target.hostname.endsWith('.supabase.co');
      let rows = [];
      let status = 200;
      if (realData && method === 'GET' && table === 'products') {
        rows = [{ id:501, name:'비상 테스트 레조', category:'비상 테스트', wholesale, retail:16000, stock:40, phone:'CACHE_FILTER_SENTINEL' }];
      }
      if (realData && method === 'POST' && table === 'orders') {
        const row = request.postDataJSON();
        writes.push(row);
        orders.push({ ...row, created_at:new Date().toISOString() });
        rows = [orders.at(-1)];
        status = 201;
      }
      if (realData && method === 'GET' && table === 'orders') rows = orders;
      if (realData && method === 'POST' && table === 'customers') rows = [{ id:600, ...request.postDataJSON() }];
      if (realData && method === 'PATCH' && table === 'products') rows = [{ id:501, stock:38 }];
      if (serverDown && realData && method !== 'OPTIONS') status = 503;
      return route.fulfill({ status, contentType:'application/json', headers:{ 'Access-Control-Allow-Origin':'*' }, body:JSON.stringify(rows) });
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.addInitScript(() => sessionStorage.setItem('pos_current_page', 'pos'));
    const page = await context.newPage();
    await page.goto(url);
    await page.getByText('비상 테스트 레조', {exact:true}).first().waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
    const catalog = await page.evaluate(() => localStorage.getItem('move-pos-emergency-catalog-v1'));
    assert.match(catalog, /비상 테스트 레조/);
    assert.doesNotMatch(catalog, /CACHE_FILTER_SENTINEL/);

    if (mobile) {
      serverDown = true;
      await page.reload();
      await page.getByText('서버 연결이 원활하지 않습니다',{exact:true}).waitFor();
    } else {
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      await page.reload();
      await page.getByText('인터넷 연결이 끊겼습니다',{exact:true}).waitFor();
    }
    const open = () => page.getByRole('button', { name:'비상 주문',exact:true }).filter({ visible:true }).first().click();
    await open();
    const modal = page.getByRole('dialog', {name:'비상 주문',exact:true});
    await modal.getByRole('textbox', {name:'거래처명 또는 구분 이름'}).fill('비상 작성 업체');
    await modal.getByRole('textbox', {name:'저장된 상품 검색'}).fill('비상 테스트');
    await modal.getByRole('button', {name:/비상 테스트 레조/}).click();
    await modal.getByRole('spinbutton', {name:'비상 테스트 레조 수량'}).fill('2');
    const fits = await modal.evaluate(el => {
      const rect=el.getBoundingClientRect();
      const footer=el.querySelector('footer').getBoundingClientRect();
      return rect.left>=0 && rect.right<=innerWidth && footer.bottom<=innerHeight;
    });
    assert.equal(fits,true);
    await modal.getByRole('button', {name:'이 기기에 임시 저장',exact:true}).click();
    await modal.getByText('임시 주문 1건',{exact:true}).waitFor();
    assert.equal(await modal.getByRole('button', {name:'주문서로 불러오기'}).isDisabled(),true);
    assert.equal(writes.length,0);

    await page.reload();
    await page.getByText(mobile ? '서버 연결이 원활하지 않습니다' : '인터넷 연결이 끊겼습니다',{exact:true}).waitFor();
    await open();
    await modal.getByText('임시 주문 1건',{exact:true}).waitFor();
    await modal.getByText('비상 테스트 레조 × 2',{exact:true}).waitFor();

    wholesale = 14000;
    if (mobile) {
      serverDown = false;
      await modal.getByRole('button',{name:'비상 주문 닫기'}).click();
      await page.getByRole('button',{name:'지금 다시 확인',exact:true}).click();
      await page.getByText('서버 연결이 원활하지 않습니다',{exact:true}).waitFor({state:'hidden'});
      await page.getByRole('button',{name:'비상 주문 1건',exact:true}).click();
    } else await context.setOffline(false);
    await modal.getByRole('button',{name:'주문서로 불러오기'}).click();
    await page.getByRole('heading',{name:'주문서',exact:true}).waitFor();
    assert.equal(await page.getByPlaceholder('고객명 또는 업체명 검색...').inputValue(),'비상 작성 업체');
    assert.equal(writes.length,0);
    assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('move-pos-emergency-draft-v1:')).length),1);
    if (!mobile) {
      await page.getByRole('button',{name:'주문 완료',exact:true}).click();
      await page.waitForFunction(()=>!Object.keys(localStorage).some(key=>key.startsWith('move-pos-emergency-draft-v1:')));
      assert.equal(writes.length,1);
      assert.equal(writes[0].items[0].price,14000);
      assert.equal(writes[0].items[0].quantity,2);
    }
    console.log(`${viewport.width}px: ${mobile ? '서버 장애' : '인터넷 끊김'} 후 새로고침, 임시 주문 보존, 수동 접수 검증`);
    await context.close();
  }
} finally { await browser.close(); }
