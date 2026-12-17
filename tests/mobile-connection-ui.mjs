import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const url = process.env.POS_TEST_URL || 'http://127.0.0.1:5263/pos-calculator-web/';
const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ viewport: {width:390,height:844}, isMobile:true, hasTouch:true, serviceWorkers:'block' });
  const calls = [], errors = [], writes = [];
  const projections = [];
  let stall = false;
  let completeStall;
  const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
  await ctx.routeWebSocket('**/*', ws => ws.close());
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1:)/, async route => {
    const req = route.request();
    const dest = new URL(req.url());
    if (!dest.hostname.endsWith('.supabase.co')) return route.abort();
    if (req.method() !== 'GET') { if (!['HEAD','OPTIONS'].includes(req.method())) writes.push(req.method()); return route.fulfill({status:204}); }
    const resource = dest.pathname.split('/').at(-1);
    const query = dest.searchParams;
    const name = query.has('due_date') ? 'overdue' : query.get('select') === 'id' && query.get('limit') === '1' ? 'probe' : resource;
    calls.push(name);
    if (name === 'payment_records' || name === 'external_orders') projections.push(query.get('select'));
    let data = [];
    if (name === 'orders' && stall) {
      stall = false;
      await new Promise(resolve => {completeStall = resolve;});
    }
    if (name === 'customers') data = [{id:42,name:'모바일 테스트 거래처'}];
    if (name === 'products') data = [{id:3,name:'테스트 상품',category:'테스트',stock:5,wholesale:12000}];
    if (name === 'payment_records') data = [{id:1,customer_id:42,balance:12000},{id:2,customer_id:42,balance:-500}];
    if (name === 'orders' && !query.has('created_at') && !Number(query.get('offset'))) {
      data = Array.from({length:500},(_,i)=>({id:'ORD-'+i,created_at:new Date().toISOString(),customer_name:'테스트',total:1000,items:[]}));
    }
    await sleep(120);
    await route.fulfill({ status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(data) }).catch(()=>{});
  });
  const page = await ctx.newPage();
  page.on('pageerror',err=>errors.push(err.message));
  page.setDefaultTimeout(9000);
  await page.goto(url);
  const online = page.getByText('ONLINE',{exact:true});
  await online.waitFor();
  await page.getByText('11,500원',{exact:true}).first().waitFor();
  await sleep(650);
  console.log('첫 화면',calls.length, calls.join(', '));
  assert.deepEqual(errors,[]);
  if (!process.env.BASELINE) {
    assert.equal(calls.filter(x=>x==='payment_records').length,1);
    assert.ok(projections.includes('id,customer_id,balance,due_date'));
    assert.ok(projections.every(fields=>fields && !fields.split(',').includes('raw_payload')));
    assert.equal(calls.filter(x=>x==='external_orders').length,2);
    assert.ok(calls.indexOf('payment_records') > calls.lastIndexOf('orders'));
    assert.equal(calls.filter(x=>x==='overdue').length,0);
    assert.ok(calls.includes('external_orders'));
    calls.length=0;
    stall=true;
    await page.reload();
    for(let i=0;i<50 && !completeStall;i++) await sleep(100);
    assert.ok(completeStall);
    assert.equal(await page.getByText('OFFLINE',{exact:true}).count(),0);
    await ctx.setOffline(true);
    await page.getByText('인터넷 연결이 끊겼습니다',{exact:true}).waitFor();
    await ctx.setOffline(false);
    await online.waitFor({timeout:5000});
    completeStall();
    await sleep(500);
    assert.equal(calls.filter(x=>x==='probe').length,1);
    assert.equal(calls.filter(x=>x==='orders').length,3);
    assert.equal(await online.isVisible(),true);
    console.log('통신 전환 중 이전 응답 폐기 및 복구', calls.join(', '));
    calls.length=0;
    await page.evaluate(()=>{for(let i=0;i<4;i++){window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));document.dispatchEvent(new Event('visibilitychange'));}});
    await sleep(650);
    assert.equal(calls.filter(x=>x==='orders').length,1);
    assert.equal(calls.filter(x=>x==='products').length,0);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    console.log('화면 복귀 중복 조회 방지 및 쓰기 0건 확인');
  }
} finally { await browser.close(); }
