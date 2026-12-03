import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoreOrdersSnapshot, readStoreShare, storeShareAddress, storeShareSetupHost, writeStoreShare } from '../src/lib/posStoreShare.js';

const a = { deviceId:'54c275a9-5b40-43c7-8cc3-f73a1920b111', name:'카운터', publishingOrders:true };
const b = { deviceId:'54c275a9-5b40-43c7-8cc3-f73a1920b222', name:'정비실', publishingOrders:false };
const today = '2026-12-03';
const morning = '2026-12-03T10:05:00+09:00';

test('setup links prefill the fixed share on a single Windows computer name', () => {
  assert.equal(storeShareAddress(storeShareSetupHost('#store-share=counter-pc')), String.raw`\\COUNTER-PC\MOVE-POS`);
  for (const fragment of ['', '#orders', '#store-share=10.0.0.1', '#store-share=pc.example.com', '#store-share=pc%5cother', '#store-share=-pc']) {
    assert.equal(storeShareAddress(storeShareSetupHost(fragment)), '');
  }
  assert.equal(storeShareAddress(undefined), '');
});

function sharedDirectory() {
  const files = new Map();
  function entry(name) {
    return {
      name,
      kind:'file',
      async getFile() { return new Blob([files.get(name)]); },
      async createWritable() {
        let next;
        return {
          async write(content) { next = content; },
          async close() { files.set(name, next); },
          async abort() {},
        };
      },
    };
  }
  return {
    files,
    async *values() { for (const name of files.keys()) yield entry(name); },
    async getFileHandle(name) { return entry(name); },
  };
}

test('today means the Korean calendar day and only permitted order fields are shared', () => {
  const orders = [
    { id:'today', createdAt:'2026-12-02T15:00:00Z', customerName:'업체 A', customerPhone:'PRIVATE', memo:'PRIVATE', totalAmount:20000, items:[{ name:'레조', quantity:2 }] },
    { id:'yesterday', createdAt:'2026-12-02T14:59:59Z' },
  ];
  const snapshot = buildStoreOrdersSnapshot(orders, morning, today);
  assert.deepEqual(snapshot.orders.map(order => order.id), ['today']);
  assert.deepEqual(snapshot.orders[0].items, [{ name:'레조', quantity:2 }]);
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE'));
  assert.equal(buildStoreOrdersSnapshot(orders, '2026-12-02T23:59:59+09:00', today), null);
});

test('two PCs share cached orders and drafts independently without a cloud request', async () => {
  const directory = sharedDirectory();
  const snapshot = buildStoreOrdersSnapshot([{ id:'A', createdAt:morning, customerName:'업체 A' }], morning, today);
  const draft = { id:'draft', savedAt:morning, customerLabel:'업체 B', items:[{name:'품목',quantity:4}], phone:'PRIVATE' };
  await writeStoreShare(directory, a, null, snapshot, []);
  await writeStoreShare(directory, b, null, null, [draft]);
  let receipt = await readStoreShare(directory, today);
  assert.equal(receipt.snapshot.orders[0].id, 'A');
  assert.equal(receipt.publisher, '카운터');
  assert.equal(receipt.drafts[0].source, '정비실');
  assert.equal(receipt.drafts[0].items[0].quantity, 4);
  assert.ok(![...directory.files.values()].join('').includes('PRIVATE'));
  assert.equal(await writeStoreShare(directory, a, receipt.sources.find(source => source.deviceId === a.deviceId), null, []), false);
  assert.equal((await readStoreShare(directory, '2026-12-04')).snapshot, null);
  await writeStoreShare(directory, b, receipt.sources.find(source => source.deviceId === b.deviceId), null, []);
  receipt = await readStoreShare(directory, today);
  assert.deepEqual(receipt.drafts, []);
  assert.equal(receipt.snapshot.orders.length, 1);
});
