import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClockGuard, TOLERANCE } = require('../../electron/lib/license-clock.cjs');

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const mem = () => { let text = null; return { available: () => true, read: () => text, write: (v) => { text = v; }, get: () => text }; };
const make = (slots, getTime) => createClockGuard({ slots, getKeyMaterial: () => 'test-key-material', now: getTime });

test('flush بعد check يحفظ الوقت الحالي', () => {
  const slot = mem(); let time = T0;
  const g = make([slot], () => time);
  assert.equal(g.check(0).ok, true);
  time = T0 + 60 * 60 * 1000;
  const r = g.flush();
  assert.equal(r.ok, true); assert.equal(r.time, time); assert.equal(r.written, 1);
  assert.equal(JSON.parse(slot.get()).t, time);
});

test('flush قبل check لا يكتب شيئاً', () => {
  const slot = mem();
  const r = make([slot], () => T0).flush();
  assert.equal(r.ok, false); assert.equal(r.code, 'CLOCK_NOT_INITIALIZED');
  assert.equal(slot.get(), null);
});

test('flush أثناء رجوع الساعة لا يكتب ويُبلغ CLOCK_ROLLBACK', () => {
  const slot = mem(); let time = T0 + 24 * 60 * 60 * 1000;
  const g = make([slot], () => time);
  g.check(0);
  const before = slot.get();
  time = T0;
  const r = g.flush();
  assert.equal(r.ok, false); assert.equal(r.code, 'CLOCK_ROLLBACK');
  assert.equal(slot.get(), before);
});

test('flush بلا أي مكان قابل للكتابة = CLOCK_UNWRITABLE', () => {
  const slot = mem(); const g = make([slot], () => T0);
  g.check(0);
  slot.available = () => false;
  const r = g.flush();
  assert.equal(r.ok, false); assert.equal(r.code, 'CLOCK_UNWRITABLE');
});

test('الوقت المحفوظ بـ flush يُسترجع بعد إعادة التشغيل ويكشف الرجوع', () => {
  const slot = mem(); let time = T0;
  const g1 = make([slot], () => time);
  g1.check(0);
  time = T0 + 3 * 24 * 60 * 60 * 1000;
  assert.equal(g1.flush().ok, true);
  time = T0 + 24 * 60 * 60 * 1000; // إعادة تشغيل مع ساعة مرجوعة
  const g2 = make([slot], () => time);
  assert.equal(g2.check(0).code, 'CLOCK_ROLLBACK');
  time = T0 + 3 * 24 * 60 * 60 * 1000 + 1000;
  assert.equal(make([slot], () => time).check(0).ok, true);
});

test('TOLERANCE مُصدَّرة وما زالت 10 دقائق', () => {
  assert.equal(TOLERANCE, 10 * 60 * 1000);
});
