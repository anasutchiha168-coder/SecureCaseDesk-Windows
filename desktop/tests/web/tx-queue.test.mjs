// SECURECASEDESK_WIN_S1 - اختبار طابور معاملات shim قاعدة البيانات.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTxQueue } from '../../shims/tx-queue.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('المعاملات تُنفَّذ بالتسلسل ولا تتداخل أبداً', async () => {
  const q = createTxQueue();
  let active = 0, maxActive = 0;
  const order = [];
  const job = (name, ms) => q.run(async () => {
    active++; maxActive = Math.max(maxActive, active); order.push('start:' + name);
    await sleep(ms);
    order.push('end:' + name); active--;
    return name;
  });
  const res = await Promise.all([job('A', 30), job('B', 5), job('C', 1)]);
  assert.deepEqual(res, ['A', 'B', 'C']);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['start:A', 'end:A', 'start:B', 'end:B', 'start:C', 'end:C']);
});

test('فشل معاملة لا يوقف التي بعدها ويصل الخطأ لصاحبه فقط', async () => {
  const q = createTxQueue();
  const a = q.run(async () => { throw new Error('boom'); });
  const b = q.run(async () => 'ok');
  await assert.rejects(a, /boom/);
  assert.equal(await b, 'ok');
  assert.equal(q.waiting(), 0);
});

test('رمي متزامن من المهمة يُعامل كرفض عادي', async () => {
  const q = createTxQueue();
  await assert.rejects(q.run(() => { throw new Error('sync-boom'); }), /sync-boom/);
  assert.equal(await q.run(async () => 7), 7);
});

test('انتظار أطول من المهلة: رفض واضح DB_TX_BUSY ولا تُنفَّذ المهمة لاحقاً', async () => {
  const q = createTxQueue(20);
  let ran = false;
  const slow = q.run(async () => { await sleep(80); return 'slow'; });
  const late = q.run(async () => { ran = true; return 'late'; });
  await assert.rejects(late, /DB_TX_BUSY/);
  assert.equal(await slow, 'slow');
  await sleep(20);
  assert.equal(ran, false);
  assert.equal(await q.run(async () => 'after'), 'after');
});
