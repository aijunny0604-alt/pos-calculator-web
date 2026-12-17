import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { join } from 'node:path';

process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = '1';
const origin = process.env.POS_TEST_URL || 'http://127.0.0.1:5263/pos-calculator-web/';
const browser = await chromium.launch({headless:true});
try {
  for (const [width,height,dpr,routeName,reduce] of [
    [360,800,3,'dashboard',false], [390,844,3,'pos',true], [412,915,2.625,'dashboard',false],
    [768,1024,2,'dashboard',true], [1024,768,1.5,'pos',false], [1366,768,1,'dashboard',false],
    [1536,864,1.25,'dashboard',true], [1920,1080,1,'pos',false],
  ]) {
    const mobile = width <= 768;
    const ctx = await browser.newContext({viewport:{width,height}, deviceScaleFactor:dpr, isMobile:mobile, hasTouch:mobile, reducedMotion:reduce?'reduce':'no-preference', serviceWorkers:'block'});
    const errors = [];
    let finishOrders;
    const held = new Promise(resolve => {finishOrders = resolve;});
    await ctx.routeWebSocket('**/*', ws => ws.close());
    await ctx.addInitScript(route => sessionStorage.setItem('pos_current_page',route),routeName);
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1:)/, async route => {
      const dest = new URL(route.request().url());
      if (!dest.hostname.endsWith('.supabase.co')) return route.abort();
      if (dest.pathname.endsWith('/orders') && route.request().method()==='GET') await held;
      await route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'[]'}).catch(()=>{});
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(e.message));
    if (width===360) {
      let start;
      const bundle = new Promise(resolve=>{start=resolve;});
      await page.route('**/assets/index-*.js', async route => {await bundle;await route.continue();});
      await page.goto(origin,{waitUntil:'commit'});
      await page.locator('.move-boot').waitFor();
      await page.waitForTimeout(750);
      if (process.env.CAPTURE) await page.screenshot({path:join(process.env.CAPTURE,'boot-mobile.png'),scale:'css'});
      start();
      await page.waitForLoadState('load');
    } else await page.goto(origin);
    const loader = page.locator('.server-feedback');
    await loader.waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.server-feedback-track [data-lit]').length===3);
    await page.waitForTimeout(480);
    assert.ok(await page.locator('.move-loading-line').count());
    if(routeName==='pos') assert.equal(await page.getByText('검색 결과가 없습니다',{exact:true}).count(),0);
    else assert.equal(await page.getByText('0원',{exact:true}).count(),0);
    const result = await loader.evaluate(node=>{
      const rect = node.getBoundingClientRect();
      const nav = document.querySelector('.move-mobile-nav') || document.querySelector('main .fixed.bottom-0');
      const title = node.querySelector('.server-feedback-message');
      const center = [rect.left+rect.width/2,rect.top+rect.height/2];
      return {
        motion:getComputedStyle(node.querySelector('.server-feedback-orbit')).animationName,
        fits: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && node.scrollWidth<=node.clientWidth+1,
        navClear:!nav?.offsetHeight || innerWidth>=1024 || nav.getBoundingClientRect().top >= rect.bottom,
        passThrough:!node.contains(document.elementFromPoint(...center)),
        singleLine:title.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(title).lineHeight))+1,
        noOverflow:document.documentElement.scrollWidth<=innerWidth,
      };
    });
    console.log(width,routeName,JSON.stringify(result));
    assert.ok(Object.values(result).every(Boolean));
    assert.equal(result.motion,'server-feedback-turn');
    if (process.env.CAPTURE && (width===360 || width===1536 || width===390)) {
      await page.screenshot({path:join(process.env.CAPTURE,'loader-'+width+'.png'),scale:'css'});
      if(width===1536) await loader.screenshot({path:join(process.env.CAPTURE,'move-sync.png')});
    }
    if(reduce){
      await page.evaluate(()=>delete document.documentElement.dataset.moveMotion);
      assert.equal(await page.locator('.server-feedback-orbit').evaluate(el=>getComputedStyle(el).animationName),'none');
      await page.evaluate(()=>document.documentElement.dataset.moveMotion='always');
    }
    await page.locator('main').evaluate(el=>el.scrollTo({top:el.scrollHeight,behavior:'instant'}));
    await page.keyboard.press('Tab');
    assert.equal(await loader.evaluate(el=>el.contains(document.activeElement)),false);
    finishOrders();
    await page.getByText('동기화 완료',{exact:true}).waitFor();
    await loader.waitFor({state:'detached'});
    assert.deepEqual(errors,[]);
    await ctx.close();
  }
} finally { await browser.close(); }
