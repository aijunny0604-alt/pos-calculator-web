// 모의 주문만으로 목록·카드·상세형에서 교환 요청과 처리된 교환을 구분한다.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const url = process.env.POS_TEST_URL || 'http://127.0.0.1:5263/pos-calculator-web/';
const now = new Date('2026-12-17T03:00:00Z');
const orders = ['EXCHANGE_REQUEST','EXCHANGE_REDELIVERING','EXCHANGE_DONE',null].map((claimStatus,i) => {
  const order_status = i===2 ? 'EXCHANGED' : 'DELIVERED';
  return { id:i+1, provider:'naver', provider_order_id:String(6000+i), buyer_name:'교환테스트'+i,
    received_at:now.toISOString(), order_status,
    raw_payload:{ productOrder:{ productOrderId:String(9000+i), productOrderStatus:order_status,
      totalPaymentAmount:10000, claimStatus, claimType:claimStatus ? 'EXCHANGE' : null } } };
});
const browser = await chromium.launch();
try {
  for (const [width,height] of [[390,844],[1366,800]]) {
    const ctx = await browser.newContext({viewport:{width,height},isMobile:width<500,hasTouch:width<500,
      serviceWorkers:'block', timezoneId:'Asia/Seoul'});
    await ctx.addInitScript(()=>sessionStorage.setItem('pos_current_page','smartstore'));
    await ctx.route('https://**/*', route=>{
      const api = new URL(route.request().url());
      const data = api.pathname.endsWith('/external_orders') && !api.searchParams.has('or') ? orders
        : api.pathname.endsWith('/external_order_items') ? orders.map(o=>({id:o.id, external_order_id:o.id,
          raw_payload:o.raw_payload, provider_product_order_id:o.raw_payload.productOrder.productOrderId,
          provider_product_name:'테스트 상품'+o.id, quantity:1, unit_price:10000})) : [];
      return route.fulfill({status:200,json:data});
    });
    await ctx.routeWebSocket('wss://**/*',socket=>socket.close());
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    await page.clock.setFixedTime(now);
    await page.goto(url);
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('목록형').click();
    await button('오늘').click();
    const rows = page.locator('.order-row-premium');
    await rows.nth(3).waitFor();
    await page.getByText('취소·반품·교환 요청 1건',{exact:true}).waitFor();
    await page.locator('select:has(option[value="exchange"])').selectOption('exchange');
    assert.equal(await rows.count(),3);
    assert.equal(await rows.filter({hasText:'🚨 교환요청'}).count(),1);
    assert.equal(await rows.filter({hasText:'교환 재배송 중'}).count(),1);
    assert.equal(await rows.filter({hasText:'교환 완료'}).count(),1);
    for(const mode of ['카드형','상세형']){
      await button(mode).click();
      const cards=page.locator('[data-visit-receipt][data-claim]');
      await cards.first().waitFor();
      assert.equal(await cards.count(),3);
      assert.equal(await cards.filter({hasText:'교환 재배송 중'}).count(),1);
      assert.equal(await cards.filter({hasText:'교환 완료'}).count(),1);
      assert.equal(await cards.filter({hasText:'🚨 교환요청'}).count(),1);
    }
    assert.deepEqual(errors,[]);
    console.log(width,'교환 내역 3건, 미처리 경고 1건, 목록·카드·상세형 통과');
    await ctx.close();
  }
} finally { await browser.close(); }
