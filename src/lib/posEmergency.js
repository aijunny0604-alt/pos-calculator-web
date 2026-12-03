const catalogKey = 'move-pos-emergency-catalog-v1';
const draftPrefix = 'move-pos-emergency-draft-v1:';

export function readEmergencyCatalog() {
  try {
    const catalog = JSON.parse(localStorage.getItem(catalogKey));
    if (Array.isArray(catalog?.products) && catalog.savedAt) return catalog;
  } catch { /* Storage may be unavailable. */ }
  return { products: [], savedAt: null };
}

export function cacheEmergencyCatalog(products) {
  if (!Array.isArray(products)) return;
  const snapshot = products.filter(product => product?.id != null && product.name).map((product) => ({
    id: product.id, name: product.name, category: product.category,
    wholesale: product.wholesale, retail: product.retail,
  }));
  try {
    localStorage.setItem(catalogKey, JSON.stringify({ products: snapshot, savedAt: new Date().toISOString() }));
  } catch { /* The previous snapshot can still be used. */ }
}

export function readEmergencyDrafts() {
  try {
    const drafts = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(draftPrefix)) continue;
      try {
        const draft = JSON.parse(localStorage.getItem(key));
        if (draft?.id && draft.savedAt && Array.isArray(draft.items)) drafts.push(draft);
      } catch { /* Ignore an unreadable record. */ }
    }
    return drafts.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch { return []; }
}

export function saveEmergencyDraft({ customerLabel, priceType, items }) {
  const draft = {
    id: crypto.randomUUID(),
    savedAt: new Date().toISOString(),
    customerLabel: customerLabel.trim(),
    priceType: priceType === 'retail' ? 'retail' : 'wholesale',
    items: items.map(({ id, name, quantity }) => ({ id, name, quantity })),
  };
  if (!draft.items.length || draft.items.some(({ id, quantity }) => id == null || !Number.isSafeInteger(quantity) || quantity < 1)) {
    throw new Error('Invalid draft quantities');
  }
  localStorage.setItem(draftPrefix + draft.id, JSON.stringify(draft));
  return draft;
}

export function removeEmergencyDraft(id) {
  localStorage.removeItem(draftPrefix + id);
}

export function prepareEmergencyCart(draft, catalog) {
  const byId = new Map(catalog.map(product => [String(product.id), product]));
  const missing = [];
  const items = [];
  for (const item of draft.items) {
    const product = byId.get(String(item.id));
    if (!product || !Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      missing.push(item.name);
      continue;
    }
    items.push({ ...product, quantity: item.quantity });
  }
  return { items, missing };
}
