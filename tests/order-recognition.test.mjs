import test from 'node:test';
import assert from 'node:assert/strict';
import { expandOrderLines, checkOrderMatch, parseOrderResponse, readOrderLine } from '../src/lib/orderRecognition.js';

test('품목별 묶음 주문과 한 줄에 두 각도가 있는 밴딩 주문', () => {
  const input = `플랜지
61 20ea
63 20ea
70 10ea
76 10ea

레조레이너
CH 150L 54 3ea
CH 150L 63 3ea
CH 200L 77 2ea

밴딩파이프
51 45도 2ea / 30도 2ea
54 45도 2ea / 30도 2ea
60 75도 2ea / 45도 2ea
63 75도 2ea / 30도 1ea`;
  const expected = [
    '플랜지 FL 61', '플랜지 FL 63', '플랜지 FL 70', '플랜지 FL 76',
    'CH 150 54', 'CH 150 64', 'CH 200 77',
    ...['51 - 45','51 - 30','54 - 45','54 - 30','60 - 75','60 - 45','63 - 75','63 - 30']
      .map(size => '스덴 밴딩 파이프 ' + size),
  ];
  const products = ['플랜지 FL 63 BIG', '알루미늄 밴딩 파이프 60 - 45', ...expected].map((name,id) => ({name,id}));
  const rows = expandOrderLines(input).map(line => checkOrderMatch(line, products));
  assert.deepEqual(rows.map(row => row.matchedProduct?.name), expected);
  assert.deepEqual(rows.map(row => row.quantity), [20,20,10,10,3,3,2,2,2,2,2,2,2,2,1]);
  assert.deepEqual(rows.filter(row => !row.selected).map(row => row.matchedProduct.name), ['CH 150 64']);
});

test('규격 끝 숫자와 수량 구분 및 다른 길이 자동 선택 방지', () => {
  const products = [{id:1,name:'레조 100 250 76'}];
  assert.equal(readOrderLine(products[0].name, products).quantity, undefined);
  assert.equal(checkOrderMatch({originalText:'레조 100 200 76 2ea', matchedProduct:products[0]}, products).selected, false);
});

test('후보 배열이 중첩된 AI 응답도 마지막 품목까지 읽음', () => {
  const rows = [{originalText:'A', alternatives:['B','C']},{originalText:'D'}];
  assert.deepEqual(parseOrderResponse(JSON.stringify(rows)).map(row => row.originalText), ['A','D']);
  assert.throws(() => parseOrderResponse('[]'));
});

