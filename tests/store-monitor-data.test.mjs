import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchStoreMonitorOrders, fetchStoreDispatchStates, fetchStoreHistory, storeHistoryWindow, missingStoreWindows, sameStoreSnapshot } from '../src/lib/storeMonitorData.js';

test('최근 자료 안의 조회는 추가 요청이 없고 넓힌 기간의 빈 구간만 읽는다', () => {
  const latest = Array.from({length:200}, (_,i)=>({id:i, received_at:new Date(3000-i).toISOString()}));
  const span = {from:new Date(1000),to:new Date(4000)};
  assert.equal(storeHistoryWindow(latest.slice(0,199),span),null);
  assert.equal(storeHistoryWindow(latest,{...span,from:new Date(2802)}),null);
  const window = storeHistoryWindow([{id:'old', received_at:new Date(1).toISOString()},...latest],span);
  assert.deepEqual(window,{from:1000,to:2802});
  assert.deepEqual(missingStoreWindows(window,[window]),[]);
  assert.deepEqual(missingStoreWindows(storeHistoryWindow(latest,null),[window]),[{from:-Infinity,to:1000}]);
  assert.deepEqual(missingStoreWindows(window,[{from:1500,to:2200}]),[{from:1000,to:1500},{from:2200,to:2802}]);
});

test('이전 접수 내역은 시작 포함·끝 제외 조건으로 500건을 넘어도 모두 조회한다', async () => {
  const rows=Array.from({length:501},(_,id)=>({id}));
  const calls=[];
  const result=await fetchStoreHistory('https://example.test',{}, {from:1000,to:2802},async url=>{
    const p=new URL(url).searchParams;
    assert.deepEqual(p.getAll('received_at'),['gte.1970-01-01T00:00:01.000Z','lt.1970-01-01T00:00:02.802Z']);
    assert.equal(p.get('order'),'received_at.desc,id.desc');
    const offset=Number(p.get('offset'));
    calls.push(offset);
    return new Response(JSON.stringify(rows.slice(offset,offset+Number(p.get('limit')))));
  });
  assert.deepEqual(calls,[0,500]);
  assert.deepEqual(result,rows);
});

test('자동 확인은 주문 원문과 연락처를 제외하고 변경·신규·삭제를 알아낸다', async () => {
  const full=[{id:'1',updated_at:'v1',raw_payload:{large:true}}];
  const next=await fetchStoreMonitorOrders('https://example.test',{},async url=>{
    const fields=new URL(url).searchParams.get('select');
    assert.ok(fields.includes('updated_at'));
    assert.doesNotMatch(fields,/raw_payload|buyer_phone/);
    return new Response(JSON.stringify([{id:'1',updated_at:'v1'}]));
  },true);
  assert.equal(sameStoreSnapshot(full,next),true);
  assert.equal(sameStoreSnapshot(full,[{...next[0],updated_at:'v2'}]),false);
  assert.equal(sameStoreSnapshot(full,[...next,{id:'2'}]),false);
  assert.equal(sameStoreSnapshot(full,[]),false);
});

test('발송 대기는 대상 ID의 상태만 조회하고 실패를 숨기지 않는다', async () => {
  let count = 0;
  const rows = await fetchStoreDispatchStates('https://example.test', {}, ['A','A','B'], async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('id'), 'in.("A","B")');
    assert.equal(params.get('select').includes('raw_payload'), false);
    count++;
    return new Response(JSON.stringify([{id:'A',naver_dispatch_succeeded_at:'2026-10-22T00:00:00Z'}]));
  });
  assert.equal(count, 1);
  assert.equal(rows.length, 1);
  assert.deepEqual(await fetchStoreDispatchStates('https://example.test', {}, [], () => { throw Error('호출 금지'); }), []);
  await assert.rejects(fetchStoreDispatchStates('https://example.test', {}, ['A'], async () => new Response('{}',{status:503})), /503/);
});

test('최신 200건 밖의 미발송을 페이지 끝까지 읽고 중복은 제거한다', async () => {
  const waiting = Array.from({length:503}, (_,i)=>({id:`W${i}`,order_status:'converted',internal_order_id:`POS${i}`}));
  const latest = Array.from({length:200}, (_,i)=>({id:i===0?'W0':`R${i}`,order_status:'shipped'}));
  const calls = [];
  const result = await fetchStoreMonitorOrders('https://example.test', {}, async url => {
    const q=new URL(url).searchParams;
    const outstanding=q.has('or');
    calls.push(q);
    if(outstanding) {
      assert.equal(q.get('naver_dispatch_succeeded_at'),'is.null');
      assert.equal(q.get('or').includes('converted'),false);
      assert.equal(q.has('internal_order_id'),false);
    }
    const data=outstanding?waiting:latest;
    const offset=Number(q.get('offset'));
    const page=data.slice(offset,offset+Number(q.get('limit')));
    return new Response(JSON.stringify(page),{headers:{'content-range':`${offset}-${offset+page.length-1}/${data.length}`}});
  });
  assert.equal(result.length,702);
  assert.ok(result.some(o=>o.id==='W502'));
  assert.equal(result.find(o=>o.id==='W0').order_status,'shipped');
  assert.equal(calls.filter(q=>q.has('or')).length,2);
});

test('오래된 미발송 조회 실패를 정상 빈 목록으로 처리하지 않는다', async () => {
  await assert.rejects(fetchStoreMonitorOrders('https://example.test', {}, async url =>
    new URL(url).searchParams.has('or') ? new Response('{}',{status:503}) : new Response('[]')
  ), /503/);
});
