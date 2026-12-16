// 실제 DB·발송 API를 사용하지 않는 조회기간 및 촬영 창 회귀 검사.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const url = process.env.POS_TEST_URL || 'http://127.0.0.1:5261/pos-calculator-web/';
const now = Date.parse('2026-12-16T05:00:00Z');
const orders = Array.from({ length: 211 }, (_, i) => {
  const day = [0, 0, 1, 1, 6, 7][i] ?? (i < 199 ? 15 : i < 206 ? 31 : 100);
  const order_status = ['confirmed', 'DELIVERED', 'CANCELED', 'PURCHASE_DECIDED', 'DELIVERING'][i]
    ?? (i === 210 ? 'PAYED' : 'DELIVERED');
  return { id: i + 1, buyer_name: '검증고객' + (i + 1), provider: 'naver', provider_order_id: String(8000 + i),
    received_at: new Date(now - day * 86400000 - i * 1000).toISOString(), order_status };
});
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
try {
  for (const [width, height] of [[390, 700], [1366, 800]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers:'block',
      isMobile:width < 500, hasTouch:width < 500, timezoneId:'Asia/Seoul' });
    await ctx.addInitScript(() => sessionStorage.setItem('pos_current_page', 'smartstore'));
    const requests = { history: 0, items: 0, monitor: 0, summary: 0 };
    let failHistory = true;
    await ctx.route('https://**/*', route => {
      const api = new URL(route.request().url());
      const p = api.searchParams;
      let data = [];
      if (api.pathname.endsWith('/external_orders')) {
        if (p.has('received_at')) {
          requests.history++;
          if (failHistory) {
            failHistory = false;
            return route.fulfill({ status:503, json:{} });
          }
          data = orders.filter(o => p.getAll('received_at').every(test => test.startsWith('gte.')
            ? Date.parse(o.received_at) >= Date.parse(test.slice(4)) : Date.parse(o.received_at) < Date.parse(test.slice(3))));
        } else if (p.has('or') || p.get('limit') === '200') {
          data = p.has('or') ? [orders[0], orders[210]] : orders.slice(0,200);
          if (p.has('select')) {
            requests.summary++;
            data = data.map(row => Object.fromEntries(p.get('select').split(',').map(f => [f,row[f]])));
          } else requests.monitor++;
        }
      } else if (api.pathname.endsWith('/external_order_items') && p.has('external_order_id')) {
        requests.items++;
        data = p.get('external_order_id').slice(4,-1).split(',').map(Number).map(id => ({
          id, external_order_id:id, provider_product_name:'테스트상품'+id, quantity:1, unit_price:1000,
          raw_payload:{productOrder:{totalPaymentAmount:1000, productOrderStatus:orders[id-1].order_status}},
        }));
      }
      return route.fulfill({status:200, json:data});
    });
    await ctx.routeWebSocket('wss://**/*', socket => socket.close());
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror', e=>{ errors.push(e.message); console.error(e.message); });
    await page.clock.setFixedTime(new Date(now));
    await page.goto(url);
    const button = (name, root=page) => root.getByRole('button',{name,exact:true});
    const rows = page.locator('.order-row-premium');
    const count = async n => {
      await page.waitForFunction(n => document.querySelectorAll('.order-row-premium').length === n,n);
      assert.equal(await rows.count(),n);
    };
    await button('목록형').click();
    await rows.first().waitFor();
    await button('오늘').click();
    await count(2);
    const base = { ...requests };
    await button('어제').click();
    await count(2);
    assert.match(await rows.first().innerText(), /검증고객3/);
    await button('1주일').click();
    await count(5);
    await page.getByRole('button',{name:/날짜와 무관하게 미발송/}).click();
    await count(2);
    await page.getByRole('button',{name:/전체 기간 빠른 확인/}).click();
    await count(5);
    await button('상세형').click();
    assert.equal(await page.locator('.order-hover-premium[data-visit-receipt]').count(),5);
    await button('목록형').click();
    await button('1개월').click();
    await count(199);
    assert.deepEqual(requests,base);
    await button('3개월').click();
    await page.getByText(/선택한 기간의 주문을 모두/).waitFor();
    await button('다시 조회').click();
    await count(206);
    await button('전체').click();
    await count(211);
    await page.getByText('211,000원',{exact:true}).first().waitFor();
    const after = {...requests};
    await button('1주일').click();
    await count(5);
    await button('카드형').click();
    await count(5);
    await button('목록형').click();
    await page.getByLabel('조회 시작일').fill('2026-12-15');
    await count(2);
    await page.getByLabel('조회 종료일').fill('2026-12-16');
    await count(4);
    await button('전체').click();
    await count(211);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(500);
    assert.equal(requests.summary,after.summary+2);
    assert.equal(requests.monitor,after.monitor);
    assert.equal(requests.history,after.history);
    assert.equal(requests.items,after.items);
    await button('오늘').click();
    await count(2);
    console.log(width, '기간별 건수 및 재조회 확인', requests);

    for (const bulk of [true,false]) {
      if (bulk) await button('로젠 송장 일괄 인식').click();
      else await button('발송',rows.first()).click();
      const parent = page.getByRole('dialog',{name:bulk?'일괄 발송 처리':'발송 처리',exact:true});
      if (!bulk) await button('로젠 송장 사진 인식',parent).click();
      const open = button('카메라 열기',parent);
      await open.click();
      const camera = page.getByRole('dialog',{name:'로젠 송장 촬영'});
      const shutter = button('촬영',camera);
      await shutter.waitFor();
      await page.waitForTimeout(400);
      for (const elem of [shutter,camera.locator('video'),button('카메라 닫기',camera)]) {
        const rect = await elem.boundingBox();
        assert.ok(rect.y>=0 && rect.height>35 && rect.y+rect.height<=height+1 && rect.x>=0 && rect.x+rect.width<=width+1, JSON.stringify(rect));
      }
      await page.evaluate(()=>{window.cameraTrack=document.querySelector('video[aria-label="송장 촬영 미리보기"]').srcObject.getVideoTracks()[0];});
      if (bulk) {
        await page.keyboard.press('Tab');
        assert.ok(await shutter.evaluate(el=>el===document.activeElement));
        await shutter.click();
        await camera.getByText(/사진 1장/).waitFor();
        await page.keyboard.press('Escape');
      } else await shutter.click();
      await camera.waitFor({state:'hidden'});
      await parent.waitFor();
      assert.ok(await open.evaluate(el=>el===document.activeElement));
      assert.equal(await page.evaluate(()=>window.cameraTrack.readyState),'ended');
      await page.keyboard.press('Escape');
      await parent.waitFor({state:'hidden'});
    }
    assert.deepEqual(errors,[]);
    console.log(width,'단건·일괄 촬영, 포커스 복귀와 카메라 해제 확인');
    await ctx.close();
  }
} finally { await browser.close(); }
