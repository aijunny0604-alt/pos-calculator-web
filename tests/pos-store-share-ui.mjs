import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch({headless:true});
const folderFiles = new Map();
let cloudWrites = 0;
const localUrl = process.env.POS_TEST_URL || 'http://127.0.0.1:5213/pos-calculator-web/';
async function openPC(viewport, nativeFolder = false) {
  const context = await browser.newContext({viewport, hasTouch:viewport.width<400, isMobile:viewport.width<400});
  await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, route => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split('/').at(-1);
    let rows = [];
    if (url.hostname.endsWith('.supabase.co') && !['OPTIONS','GET','HEAD'].includes(request.method())) cloudWrites++;
    if (table === 'products') rows = [{id:501,name:'공유 레조',category:'검증용',wholesale:9000,stock:5}];
    if (table === 'orders') rows = [{id:'TEST-ORDER-1',created_at:new Date().toISOString(),customer_name:'공유 테스트 업체',
      customer_phone:'PRIVATE_PHONE',customer_address:'PRIVATE_ADDRESS',total:18000,items:[{id:501,name:'공유 레조',quantity:2}]}];
    return route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(rows)});
  });
  await context.routeWebSocket('**/*', socket=>socket.close());
  await context.exposeFunction('simulatedLanFolder', (operation, name, content) => {
    if (operation === 'list') return [...folderFiles.keys()];
    if (operation === 'read') return folderFiles.get(name);
    if (operation === 'write') folderFiles.set(name, content);
  });
  await context.addInitScript(useNativeFolder => {
    sessionStorage.setItem('pos_current_page','pos');
    if (useNativeFolder) {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('공유 검증 폴더', {create:true});
      return;
    }
    const fileHandle = name => ({
      name, kind:'file',
      getFile: async () => new Blob([await window.simulatedLanFolder('read',name)]),
      createWritable: async () => {
        let content;
        return {
          write: async next => { content = next; },
          close: async () => { await window.simulatedLanFolder('write',name,content); },
          abort: async () => {},
        };
      },
    });
    window.showDirectoryPicker = async () => ({
      name:'모의 매장 폴더',
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      isSameEntry: async other => other.name === '모의 매장 폴더',
      getFileHandle: async name => fileHandle(name),
      async *values() { for (const name of await window.simulatedLanFolder('list')) yield fileHandle(name); },
    });
  }, nativeFolder);
  const page = await context.newPage();
  await page.goto(localUrl);
  await page.getByText('공유 레조',{exact:true}).first().waitFor();
  return { context, page };
}

async function connectPC(page, name, publisher) {
  await page.getByRole('button',{name:'매장 공유',exact:true}).filter({visible:true}).first().click();
  const share = page.getByRole('dialog',{name:'매장 주문 공유',exact:true});
  await share.getByRole('textbox',{name:'이 PC 이름'}).fill(name);
  if (publisher) await share.getByRole('checkbox',{name:'이 PC에서 오늘 접수 주문 보내기'}).check();
  await share.getByRole('button',{name:'공유 폴더 연결'}).click();
  await share.getByRole('button',{name:'지금 동기화'}).waitFor();
  return share;
}

try {
  const a = await openPC({width:1536,height:864});
  const b = await openPC({width:360,height:800});
  const aShare = await connectPC(a.page,'카운터',true);
  await aShare.getByText('공유 테스트 업체',{exact:true}).waitFor();
  const bShare = await connectPC(b.page,'창고',false);
  await bShare.getByText('공유 테스트 업체',{exact:true}).waitFor();
  assert.match(await bShare.getByText(/마지막 주문 동기화/).innerText(), /카운터/);
  const sizing = await bShare.evaluate(el => {
    const r=el.getBoundingClientRect();
    return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight;
  });
  assert.equal(sizing,true);
  await a.context.setOffline(true);
  await b.context.setOffline(true);
  await bShare.getByRole('button',{name:'매장 주문 공유 닫기'}).click();
  await b.page.getByRole('button',{name:'비상 주문',exact:true}).filter({visible:true}).first().click();
  const emergency=b.page.getByRole('dialog',{name:'비상 주문'});
  await emergency.getByRole('textbox',{name:'거래처명 또는 구분 이름'}).fill('공유 비상 업체');
  await emergency.getByRole('textbox',{name:'저장된 상품 검색'}).fill('공유 레조');
  await emergency.getByRole('button',{name:/공유 레조/}).click();
  await emergency.getByRole('button',{name:'이 기기에 임시 저장'}).click();
  await emergency.getByText('임시 주문 1건',{exact:true}).waitFor();
  await aShare.getByRole('button',{name:/비상 임시/}).click();
  await aShare.getByRole('button',{name:'지금 동기화'}).click();
  await aShare.getByText(/공유 비상 업체/).waitFor();

  await aShare.getByRole('button',{name:/오늘 접수/}).click();
  await aShare.getByText('공유 테스트 업체',{exact:true}).waitFor();
  assert.equal(folderFiles.size,2);
  assert.doesNotMatch([...folderFiles.values()].join(''), /PRIVATE_PHONE|PRIVATE_ADDRESS/);
  assert.equal(cloudWrites,0);
  console.log('두 브라우저: 오늘 주문 조회, 인터넷 차단 뒤 임시 주문 전파, 좁은 모바일 레이아웃, 서버 쓰기 없음 검증');

  const native = await openPC({width:1366,height:768},true);
  const nativeShare = await connectPC(native.page,'매장 PC',true);
  await nativeShare.getByText('공유 테스트 업체',{exact:true}).waitFor();
  await native.page.reload();
  await native.page.getByRole('button',{name:'매장 공유',exact:true}).filter({visible:true}).first().click();
  const reopened = native.page.getByRole('dialog',{name:'매장 주문 공유'});
  await reopened.getByText('공유 검증 폴더',{exact:true}).waitFor();
  await reopened.getByText('공유 테스트 업체',{exact:true}).waitFor();
  console.log('브라우저 실제 폴더 핸들: 저장 후 새로고침해도 폴더와 오늘 주문이 복원됨');
} finally { await browser.close(); }
