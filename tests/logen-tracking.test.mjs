import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLogenTracking, formatLogenTracking, normalizeLogenTracking } from '../src/lib/logenTracking.js';

test('same Logen tracking number can be printed in two formats', () => {
  assert.deepEqual(extractLogenTracking('457-0001-2345\n[45700012345]'), ['45700012345', '45700012345']);
  assert.equal(normalizeLogenTracking('４５７ − ０００１ − ２３４５'), '45700012345');
  assert.equal(formatLogenTracking('45700012345'), '457-0001-2345');
});

test('phone numbers, routing codes and fragments of longer IDs are ignored', () => {
  assert.deepEqual(extractLogenTracking('010-0001-2345\n[05000012345]\nF8-630\n배송비 3,000\n1457000123456\nA45700012345Z'), []);
  assert.equal(normalizeLogenTracking('457-0001-234'), '');
  assert.equal(normalizeLogenTracking('A45700012345'), '');
});

test('different valid printed numbers remain separate candidates', () => {
  assert.deepEqual(extractLogenTracking('457-0001-2345\n[45800012345]'), ['45700012345', '45800012345']);
});
