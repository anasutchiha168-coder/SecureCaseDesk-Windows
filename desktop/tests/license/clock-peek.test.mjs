import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createClockGuard } = require('../../electron/lib/license-clock.cjs');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const mem = () => { let text = null; return { available: () => true, read: () => text, write: (v) => { text = v; }, get: () => text, set: (v) => { text = v; } }; };
const make = (slots, getTime, key = 'test-key-material') => createClockGuard({ slots, getKeyMaterial: () => key, now: getTime });

test('غياب الملف: ABSENT بنجاح وبلا كتابة', () => {
  const slot = mem();
  const r = make([slot], () => T0).peek();
  assert.equal(r.ok, true); assert.equal(r.state, 'ABSENT'); assert.equal(r.time, 0);
  assert.equal(slot.get(), null);
});

test('قراءة الوقت المحفوظ بـ flush بعد إعادة التشغيل (استرجاع)', () => {
  const slot = mem(); let time = T0;
  const g1 = make([slot], () => time);
  g1.check(0); time = T0 + 2 * DAY; assert.equal(g1.flush().ok, true);
  const r = make([slot], () => T0).peek();
  assert.equal(r.ok, true); assert.equal(r.state, 'PRESENT'); assert.equal(r.time, T0 + 2 * DAY); assert.equal(r.valid, 1);
});

test('peek لا تكتب ولا تغيّر حالة الحارس', () => {
  const slot = mem(); let time = T0;
  const g1 = make([slot], () => time);
  g1.check(0); time = T0 + 3 * DAY; g1.flush();
  const before = slot.get();
  const g2 = make([slot], () => T0 + DAY);
  assert.equal(g2.peek().time, T0 + 3 * DAY);
  assert.equal(slot.get(), before);
  assert.equal(g2.flush().code, 'CLOCK_NOT_INITIALIZED');
  assert.equal(g2.check(0).code, 'CLOCK_ROLLBACK');
});

test('نص تالف أو توقيع خاطئ = CLOCK_MARK_TAMPERED', () => {
  const slot = mem();
  slot.set('{}');
  assert.equal(make([slot], () => T0).peek().code, 'CLOCK_MARK_TAMPERED');
  slot.set(JSON.stringify({ t: T0, tag: 'deadbeef' }));
  assert.equal(make([slot], () => T0).peek().code, 'CLOCK_MARK_TAMPERED');
  slot.set('not json');
  assert.equal(make([slot], () => T0).peek().code, 'CLOCK_MARK_TAMPERED');
  slot.set('null');
  assert.equal(make([slot], () => T0).peek().code, 'CLOCK_MARK_TAMPERED');
});

test('مفتاح مختلف (جهاز آخر) لا يفك التحقق', () => {
  const slot = mem(); let time = T0;
  const g = make([slot], () => time, 'key-A'); g.check(0); g.flush();
  assert.equal(make([slot], () => time, 'key-B').peek().code, 'CLOCK_MARK_TAMPERED');
});

test('عدة أماكن: تُؤخذ أعلى قيمة صالحة وتُتجاهل التالفة والمحذوفة', () => {
  const a = mem(); const b = mem(); const c = mem(); let time = T0 + DAY;
  const g = make([a, b, c], () => time); g.check(0);
  b.set('garbage'); c.set(null);
  const r = make([a, b, c], () => T0).peek();
  assert.equal(r.ok, true); assert.equal(r.time, T0 + DAY);
  assert.equal(r.present, 2); assert.equal(r.valid, 1); assert.equal(r.usable, 3);
});

test('مكان يرمي خطأ عند القراءة يُتجاهل', () => {
  const good = mem(); const bad = { available: () => true, read: () => { throw new Error('io'); }, write() {} };
  const g = make([good, bad], () => T0); g.check(0);
  assert.equal(make([good, bad], () => T0).peek().time, T0);
});

test('لا أماكن متاحة = CLOCK_NO_SLOTS', () => {
  const slot = mem(); slot.available = () => false;
  assert.equal(make([slot], () => T0).peek().code, 'CLOCK_NO_SLOTS');
});
