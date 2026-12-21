const itemLabel = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function prepareCustomerReorder(order, item, catalog, customer) {
  const quantity = Number(item.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    return { error: '이 상품의 주문 수량을 확인할 수 없습니다.' };
  }
  const catalogId = item.product_id ?? item.productId ?? item.id;
  const name = itemLabel(item.name);
  const matches = catalogId != null && catalogId !== ''
    ? catalog.filter(product => product.id != null && String(product.id) === String(catalogId))
    : catalog.filter(product => name && itemLabel(product.name) === name);
  if (matches.length !== 1) {
    return { error: '현재 상품 목록에서 동일 상품을 확인할 수 없습니다.' };
  }
  const product = matches[0];
  const priceType = order.priceType === 'retail' ? 'retail' : 'wholesale';
  return {
    item: { ...product, quantity },
    priceType,
    customer: {
      name: customer?.name || order.customerName || '',
      phone: customer?.phone || order.customerPhone || '',
      address: customer?.address || order.customerAddress || '',
    },
  };
}
