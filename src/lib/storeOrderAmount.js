const num = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 ? null : Number(value);

// 네이버 주문서 결제수단별 금액에는 다른 스토어의 상품도 포함될 수 있다.
export function orderPaymentTotal(order, items = []) {
  if (!items.length) return order?.provider === 'naver' || order?.raw_payload?.order ? null : num(order?.total_amount);
  let total = 0;
  const shippingGroups = new Set();
  for (const item of items) {
    const product = item.raw_payload?.productOrder;
    if (!product) {
      if (order?.provider === 'naver' || item.raw_payload?.order) return null;
      const price = num(item.unit_price);
      const quantity = num(item.quantity);
      if (price === null || quantity === null) return null;
      total += price * quantity;
      continue;
    }
    const paid = num(product.totalPaymentAmount) ?? num(product.initialPaymentAmount);
    if (paid === null) return null;
    total += paid;
    if (product.shippingFeeType === '착불') continue;
    const group = product.packageNumber;
    if (group && shippingGroups.has(String(group))) continue;
    if (group) shippingGroups.add(String(group));
    total += Math.max(0, (num(product.deliveryFeeAmount) ?? 0) +
      (num(product.sectionDeliveryFee) ?? 0) - (num(product.deliveryDiscountAmount) ?? 0));
  }
  return total;
}
