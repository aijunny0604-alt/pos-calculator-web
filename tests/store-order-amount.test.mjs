import test from 'node:test';
import assert from 'node:assert/strict';
import { orderPaymentTotal } from '../src/lib/storeOrderAmount.js';

const order = { provider: 'naver', total_amount: 621400, raw_payload: { order: { generalPaymentAmount: 621400 } } };
const item = (paid, fields = {}) => ({
  unit_price: 300000, quantity: 1,
  raw_payload: { order: order.raw_payload.order, productOrder: { totalPaymentAmount: paid, ...fields } },
});

test('다른 스토어가 포함된 주문서 카드결제액 대신 해당 판매자의 상품 결제액만 합산한다', () => {
  assert.equal(orderPaymentTotal(order, [item(190000), item(220000)]), 410000);
  assert.equal(orderPaymentTotal({ ...order, raw_payload: { order: { chargeAmountPaymentAmount: 410000 } } },
    [item(190000), item(220000)]), 410000);
  assert.equal(orderPaymentTotal(order, [item(0)]), 0);
});

test('묶음 배송비는 그룹별로 한 번 합산하고 할인과 도서산간 비용 및 착불을 반영한다', () => {
  const shipping = { packageNumber: 'a', deliveryFeeAmount: 3000, sectionDeliveryFee: 1000, deliveryDiscountAmount: 500 };
  assert.equal(orderPaymentTotal(order, [item(10000, shipping), item(10000, shipping),
    item(5000, { packageNumber: 'b', deliveryFeeAmount: 4000, deliveryDiscountAmount: 2000 })]), 30500);
  assert.equal(orderPaymentTotal(order, [item(10000, { shippingFeeType: '착불', deliveryFeeAmount: 3000 })]), 10000);
  assert.equal(orderPaymentTotal(order, [item(10000, { deliveryFeeAmount: 3000 }), item(10000, { deliveryFeeAmount: 3000 })]), 26000);
});

test('상품 자료가 불완전하면 다른 스토어 포함 금액이나 할인 전 단가로 대체하지 않는다', () => {
  assert.equal(orderPaymentTotal(order, []), null);
  assert.equal(orderPaymentTotal(order, [item(190000), item(undefined)]), null);
  assert.equal(orderPaymentTotal(order, [item(190000), { unit_price: 300000, quantity: 1 }]), null);
  assert.equal(orderPaymentTotal(order, [item(undefined, { initialPaymentAmount: 9000 })]), 9000);
  assert.equal(orderPaymentTotal({ total_amount: 5000 }, []), 5000);
  assert.equal(orderPaymentTotal({}, [{ unit_price: 10000, quantity: 2 }]), 20000);
});
