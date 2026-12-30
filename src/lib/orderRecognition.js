import { catalogNearbyDiameterMatch, catalogDimensionsMatch } from './catalogSearch.js';

export function parseOrderResponse(text) {
  const first = text.indexOf('[');
  const last = text.lastIndexOf(']');
  if (first < 0 || last < first) throw new Error('주문 목록 누락');
  const json = text.slice(first, last + 1);
  let rows;
  try {
    rows = JSON.parse(json);
  } catch {
    rows = JSON.parse(json.replace(/,\s*([}\]])/g, '$1').replace(/[\x00-\x1f]/g, ' '));
  }
  if (!rows.length || rows.some(row => typeof row?.originalText !== 'string' || !row.originalText.trim())) {
    throw new Error('주문 원문 누락');
  }
  return rows.map(row => ({
    ...row,
    matchedProduct: typeof row.matchedProduct === 'string' ? row.matchedProduct : null,
    alternatives: Array.isArray(row.alternatives) ? row.alternatives.filter(v => typeof v === 'string') : [],
  }));
}

const compact = text => String(text ?? '').toLowerCase().replace(/[\s_-]/g, '');
const numbers = text => text.match(/\d+(?:\.\d+)?/g) || [];
const family = text => String(text ?? '').match(/레조|(?<![a-z])(?:snpk|npk|dsq|ch)(?![a-z])/i)?.[0].toLowerCase();

export function readOrderLine(source, products) {
  const line = source.normalize('NFKC').trim();
  const explicit = line.match(/(\d+)\s*(?:개|세트|set|ea|pcs|본|장|박스|box)(?:\s*(?:주세요|부탁합니다))?[.!]?$|(?:[×*]|(?:^|\s)x)\s*(\d+)$/i);
  if (explicit && !products.some(p => compact(p.name) === compact(line))) {
    return { query: line.slice(0, explicit.index).trim(), quantity: Number(explicit[1] || explicit[2]) };
  }
  const tail = line.match(/^(.+?)\s+(\d+)$/);
  // 단위 없는 수량은 앞부분 전체가 카탈로그의 완전한 상품명일 때만 인정한다.
  if (tail && !products.some(p => compact(p.name) === compact(line)) &&
      products.some(p => compact(p.name) === compact(tail[1])) &&
      !products.some(p => compact(p.name).startsWith(compact(line)))) {
    return {query: tail[1], quantity: Number(tail[2])};
  }
  return {query: line};
}

export function checkOrderMatch(item, products) {
  const {query, quantity} = readOrderLine(item.originalText, products);
  const key = compact(query);
  const kind = family(query);
  const specs = numbers(query);
  const dimensions = (kind === '레조' && specs.length === 3) || (kind === 'ch' && specs.length === 2);
  const sku = key.match(/(?:snpk|npk)\d+[ds][sbtg]|dsq\d+[sbtg]/)?.[0];
  const exact = products.filter(p => compact(p.name) === key);
  let candidates = exact;
  let nearby = false;
  if (!exact.length && sku) {
    candidates = products.filter(p => family(p.name) === kind && compact(p.name).endsWith(sku));
  }
  if (!exact.length && dimensions && !/직관/.test(query)) {
    const group = products.filter(p => family(p.name) === kind && numbers(p.name).length === specs.length);
    candidates = group.filter(p => numbers(p.name).join('/') === specs.join('/'));
    if (!candidates.length) {
      candidates = group.filter(p => catalogNearbyDiameterMatch(query, p.name));
      nearby = candidates.length > 0;
    }
  }
  const product = candidates[0] || item.matchedProduct;
  const converted = /좌우|좌[, ]+우|양쪽|세트|한쌍|가변|tvb/i.test(query + ' ' + (product?.name || '')) || /세트|set/i.test(item.originalText);
  const qty = Number(converted && item.aiMatched ? item.quantity : quantity ?? item.quantity ?? 1);
  const validQty = Number.isInteger(qty) && qty > 0 && qty <= 9999;
  const verified = candidates.length === 1 && !nearby;
  let reason = '';
  if (!validQty) reason = '수량 확인 필요';
  else if (!product) reason = '상품 확인 필요';
  else if (nearby) reason = '구경 ±1 대체 후보';
  else if (candidates.length > 1) reason = '동일 규격 후보 여러 개';
  else if (!verified && (sku || dimensions || (kind && family(product.name) !== kind) ||
    !catalogDimensionsMatch(query, product.name))) reason = '품번·규격 확인 필요';
  else if (!verified && !item.learnedMatch && (!item.aiMatched || item.confidence !== 'high' || !item.catalogExact)) reason = '추천 후보 확인 필요';
  const alternatives = [...candidates, item.matchedProduct, ...(item.alternatives || [])]
    .filter((p,i,all) => p && p.id !== product?.id && all.findIndex(other => other?.id === p.id) === i);
  return {...item, matchedProduct: product, quantity: validQty ? qty : 1, selected: !!product && !reason,
    confidence: reason ? 'medium' : 'high', reviewReason: reason, alternatives: alternatives.slice(0,3)};
}


export function expandOrderLines(text) {
  const rows = [];
  let section = '';
  for (const raw of text.normalize('NFKC').split(/[\n\\]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.replace(/[\s:：]+/g, '');
    if (/^(플[랜렌]지|후렌지|FL)$/i.test(heading)) { section = '플랜지'; continue; }
    if (/^(스덴|스텐)?[밴벤]딩(파이프)?$/.test(heading)) { section = '밴딩파이프'; continue; }
    if (/^(레조[레네]이[너터]|레조|CH)$/i.test(heading)) { section = '레조레이너'; continue; }
    const parts = line.split(/\s*\/\s*/);
    const expanded = [];
    let diameter;
    for (const part of parts) {
      const match = part.match(/^(.+?)\s+(\d+)\s*(ea|개|pcs|본|장)$/i);
      if (!match) break;
      const spec = match[1].trim();
      const ch = spec.match(/^CH\s*(\d{3})\s*L?\s+(\d{2,3})$/i);
      const flange = spec.match(/^(?:(?:플[랜렌]지|후렌지)\s*)?(?:FL\s*)?(\d{2,3})(?:파이|mm)?$/i);
      const bend = spec.match(/^(?:(?:스덴|스텐)?\s*[밴벤]딩(?:\s*파이프)?\s*)?(?:(\d{2,3})(?:파이|mm)?\s+)?(\d{1,3})\s*도$/i);
      let name;
      if (ch) name = 'CH ' + ch[1] + ' ' + ch[2];
      else if (flange && (section === '플랜지' || /플|후렌지|FL/i.test(spec))) name = '플랜지 FL ' + flange[1];
      else if (bend && (section === '밴딩파이프' || /[밴벤]딩/.test(spec) || diameter)) {
        diameter = bend[1] || diameter;
        if (!diameter) break;
        name = '스덴 밴딩 파이프 ' + diameter + ' - ' + bend[2];
      } else break;
      expanded.push({originalText: name + ' ' + match[2] + match[3], query: name, quantity: Number(match[2])});
    }
    if (expanded.length === parts.length) rows.push(...expanded);
    else {
      rows.push({originalText: section ? section + ' ' + line : line});
      section = '';
    }
  }
  return rows;
}

