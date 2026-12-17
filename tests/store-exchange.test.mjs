import test from 'node:test';
import assert from 'node:assert/strict';
import { storeAlert, getClaimInfo, exchangeProgress, validateStoreConversion, storeItemClaims } from '../src/lib/storeOrderSafety.js';
import { storeOrderStatus, isStoreOrderTerminal, matchesStoreWidget, getStoreOrderView, orderStage, isStoreAwaitingDispatch } from '../src/lib/storeOrderView.js';
import { storeShippingDetails } from '../src/lib/storeShippingDetails.js';

const make = (claimStatus, id = 'A', order_status = 'DELIVERED', claimType = 'EXCHANGE') => ({
  id, order_status, received_at:'2026-12-08T04:00:00Z',
  raw_payload: {productOrder:{productOrderId:id, claimType, claimStatus, productOrderStatus:order_status}},
});
const request = make('EXCHANGE_REQUEST');
const shipping = make('EXCHANGE_REDELIVERING');
const done = make('EXCHANGE_DONE','A','EXCHANGED');

test('요청 및 수거 완료는 확인 대상, 재배송은 처리 경고를 해제하고 교환 완료와 구분한다',()=>{
  for(const row of [request,make('COLLECTING'),make('COLLECT_DONE')]){
    assert.ok(storeAlert(row));
    assert.equal(matchesStoreWidget(row, [], 'cancel'),true);
  }
  for(const row of [shipping,done]){
    assert.equal(storeAlert(row),null);
    assert.equal(getClaimInfo(row,[request]),null);
    assert.equal(getClaimInfo(request,[row]),null);
    assert.equal(matchesStoreWidget(row, [], 'cancel'),false);
    assert.equal(isStoreAwaitingDispatch(row),false);
    assert.equal(orderStage(row).canceled,false);
    assert.throws(()=>validateStoreConversion(row,[request]));
  }
  assert.equal(orderStage(shipping).stage,3);
  assert.equal(isStoreOrderTerminal(shipping),false);
  assert.equal(storeOrderStatus(shipping),'EXCHANGE_REDELIVERING');
  assert.equal(storeOrderStatus(make('EXCHANGE_DONE')),'EXCHANGED');
  assert.equal(storeOrderStatus({raw_payload:{exchange:{claimStatus:'EXCHANGE_DONE'}}}),'EXCHANGED');
  assert.equal(isStoreOrderTerminal(done),true);
  assert.equal(orderStage(done).stage,4);
  assert.equal(storeAlert({order_status:'EXCHANGED'}),null);
  assert.equal(storeAlert(make('EXCHANGE_REJECT')),null);
});

test('별도 품목의 미처리 요청은 유지하고 교환 완료를 다른 품목에 적용하지 않는다',()=>{
  const second = make('EXCHANGE_REQUEST','B');
  const items = [request, second];
  assert.equal(getClaimInfo(done,items).type,'EXCHANGE');
  assert.equal(exchangeProgress(done,items).label,'일부 교환 완료');
  assert.notEqual(storeOrderStatus(done,items),'EXCHANGED');
  assert.equal(storeItemClaims(done,items)[0].item.id,'B');
  assert.deepEqual(storeShippingDetails(done, items).map(i=>i.status),['교환 완료','배송완료']);
  assert.equal(getClaimInfo(done,[done,make('RETURN_REQUEST','B','DELIVERED','RETURN')]).type,'RETURN');
  const newer = make('EXCHANGE_REQUEST');
  newer.raw_payload.productOrder.claimRequestDate='2026-12-15';
  const older = make('EXCHANGE_DONE');
  older.raw_payload.productOrder.claimRequestDate='2026-12-10';
  assert.equal(getClaimInfo(newer,[older]).type,'EXCHANGE');
  assert.equal(getClaimInfo(older,[newer]).type,'EXCHANGE');
});

test('교환 내역 필터에 요청·재배송·완료가 남으며 조회기간과 경고 수를 구분한다',()=>{
  const rows = [request,shipping,done,{id:'OTHER',order_status:'DELIVERED'}];
  const view=getStoreOrderView(rows,{activityMode:true,statusFilter:'exchange'});
  assert.deepEqual(view.filtered,[request,shipping,done]);
  assert.equal(view.widgets.cancel,1);
  assert.deepEqual(getStoreOrderView(rows,{statusFilter:'exchange',dateRange:{from:new Date('2026-12-09'),to:new Date('2026-12-10')}}).filtered,[]);
});
