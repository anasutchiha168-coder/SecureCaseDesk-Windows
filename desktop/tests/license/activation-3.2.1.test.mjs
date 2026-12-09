// الجزء 3.2.1: العدّاد لا يبدأ قبل التفعيل الفعلي، ولا يتكرر التفعيل للتثبيت نفسه.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createActivationManager, PHASE, PASSIVE_EVENTS } = require('../../electron/lib/license-activation.cjs');

const memStore = (init = null) => {
  let rec = init; const s = { writes: 0, reads: 0, failRead: false };
  s.read = () => { s.reads++; if (s.failRead) throw new Error('boom'); return rec ? { ...rec } : null; };
  s.createExclusive = (r) => { if (rec) return false; rec = { ...r }; s.writes++; return true; };
  return s;
};
const ID = 'inst-0123456789abcdef';
const mk = (o = {}) => {
  const store = o.store || memStore();
  let t = o.t ?? Date.UTC(2026, 11, 10, 8, 0, 0);
  const m = createActivationManager({
    store, getInstallationId: () => ID, now: () => t,
    validateActivation: o.noValidator ? undefined : (o.validate || (async () => true)), ...o.extra,
  });
  return { m, store, setTime: (v) => { t = v; } };
};
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test('قبل التفعيل: الحالة NOT_ACTIVATED والعدّاد لم يبدأ', () => {
  const { m } = mk();
  const s = m.getStatus();
  assert.equal(s.phase, PHASE.NOT_ACTIVATED);
  assert.equal(s.countdownStarted, false);
  assert.equal(s.activatedAt, null);
});

test('التثبيت/الإقلاع/شاشة الدخول لا تكتب شيئاً ولا تبدأ العدّاد مهما تكررت', () => {
  const { m, store } = mk();
  for (let i = 0; i < 5; i++) for (const ev of PASSIVE_EVENTS) {
    const s = m.observe(ev);
    assert.equal(s.countdownStarted, false);
  }
  assert.equal(store.writes, 0);
  assert.equal(m.getStatus().phase, PHASE.NOT_ACTIVATED);
});

test('لا يمكن بدء العدّاد عبر observe بحدث نجاح مزيّف أو حدث مجهول', () => {
  const { m, store } = mk();
  assert.throws(() => m.observe('activation-success'), { code: 'INVALID_PAYLOAD' });
  assert.throws(() => m.observe('anything'), { code: 'INVALID_PAYLOAD' });
  assert.equal(store.writes, 0);
});

test('فشل مغلق: بلا مُتحقِّق لا يوجد تفعيل', async () => {
  const { m, store } = mk({ noValidator: true });
  assert.equal(await code(m.activate({})), 'ACTIVATION_UNAVAILABLE');
  assert.equal(store.writes, 0);
});

test('رفض التحقق أو رميه استثناءً = لا بدء للعدّاد', async () => {
  for (const validate of [async () => false, async () => 'yes', async () => { throw new Error('x'); }]) {
    const { m, store } = mk({ validate });
    assert.equal(await code(m.activate({})), 'ACTIVATION_REJECTED');
    assert.equal(store.writes, 0);
    assert.equal(m.getStatus().countdownStarted, false);
  }
});

test('نجاح التفعيل يبدأ العدّاد من لحظة التفعيل ويكتب مرة واحدة', async () => {
  const { m, store } = mk();
  const r = await m.activate({});
  assert.equal(r.outcome, 'ACTIVATED');
  assert.equal(r.status.phase, PHASE.ACTIVE);
  assert.equal(r.status.countdownStarted, true);
  assert.equal(r.status.activatedAt, '2026-12-10T08:00:00.000Z');
  assert.equal(r.status.periodDays, 30);
  assert.equal(store.writes, 1);
});

test('تفعيل ثانٍ لنفس التثبيت لا يغيّر التاريخ ولا يكتب (حتى لو تقدّمت الساعة)', async () => {
  const { m, store, setTime } = mk();
  const a = await m.activate({});
  setTime(Date.UTC(2027, 5, 1));
  const b = await m.activate({});
  assert.equal(b.outcome, 'ALREADY_ACTIVATED');
  assert.equal(b.status.activatedAt, a.status.activatedAt);
  assert.equal(store.writes, 1);
});

test('إعادة تشغيل البرنامج (مدير جديد بنفس المخزن) تُبقي تاريخ التفعيل الأصلي', async () => {
  const store = memStore();
  await mk({ store }).m.activate({});
  const first = mk({ store }).m.getStatus().activatedAt;
  const { m } = mk({ store, t: Date.UTC(2027, 0, 1) });
  assert.equal(m.getStatus().activatedAt, first);
  assert.equal((await m.activate({})).outcome, 'ALREADY_ACTIVATED');
});

test('سجل يخص تثبيتاً آخر يُرفض ولا يُستبدل', async () => {
  const store = memStore({ schema: 1, installationId: 'other-installation-id', activatedAt: '2026-01-01T00:00:00.000Z', periodDays: 30 });
  const { m } = mk({ store });
  assert.equal(await code(m.activate({})), 'ACTIVATION_MISMATCH');
  assert.equal(store.writes, 0);
});

test('طلبات متزامنة: كتابة واحدة فقط وكلها ترى نفس التاريخ', async () => {
  const { m, store } = mk();
  const rs = await Promise.all(Array.from({ length: 8 }, () => m.activate({})));
  assert.equal(store.writes, 1);
  assert.equal(rs.filter((r) => r.outcome === 'ACTIVATED').length, 1);
  assert.equal(new Set(rs.map((r) => r.status.activatedAt)).size, 1);
});

test('سبق تفعيلٌ خارجي أثناء التحقق: نُرجع الأصل ولا نستبدله', async () => {
  const store = memStore();
  const { m } = mk({
    store,
    validate: async () => { store.createExclusive({ schema: 1, installationId: ID, activatedAt: '2026-12-01T00:00:00.000Z', periodDays: 30 }); return true; },
  });
  const r = await m.activate({});
  assert.equal(r.outcome, 'ALREADY_ACTIVATED');
  assert.equal(r.status.activatedAt, '2026-12-01T00:00:00.000Z');
});

test('تعذّر قراءة السجل: لا يُمنح تفعيل جديد ولا تبدأ مدة جديدة', async () => {
  const store = memStore(); store.failRead = true;
  const { m } = mk({ store });
  assert.equal(m.getStatus().phase, PHASE.UNREADABLE);
  assert.equal(m.getStatus().countdownStarted, false);
  assert.equal(await code(m.activate({})), 'STORE_UNREADABLE');
  assert.equal(store.writes, 0);
});

test('سجل تالف الشكل يُعامل كغير قابل للقراءة لا كغياب سجل', async () => {
  const store = memStore({ installationId: 5, activatedAt: 'x' });
  const { m } = mk({ store });
  assert.equal(m.getStatus().phase, PHASE.UNREADABLE);
  assert.equal(await code(m.activate({})), 'STORE_UNREADABLE');
  assert.equal(store.writes, 0);
});

test('ساعة غير صالحة أو معرّف تثبيت غير صالح = لا تفعيل', async () => {
  const a = mk({ t: NaN });
  assert.equal(await code(a.m.activate({})), 'CLOCK_INVALID');
  assert.equal(a.store.writes, 0);
  const store = memStore();
  const m = createActivationManager({ store, getInstallationId: () => '', validateActivation: async () => true });
  assert.equal(await code(m.activate({})), 'INSTALLATION_ID_INVALID');
  assert.equal(store.writes, 0);
});

test('السجل المُرجَع مجمّد ولا يمكن تعديله من الخارج', async () => {
  const { m } = mk();
  const r = await m.activate({});
  assert.throws(() => { 'use strict'; r.status.activatedAt = 'x'; }, TypeError);
  assert.throws(() => { 'use strict'; m.getStatus().countdownStarted = false; }, TypeError);
});
