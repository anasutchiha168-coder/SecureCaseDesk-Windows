// الجزء 3.2.4: صحة حساب البداية والنهاية والأيام المتبقية، وعدم إعادة الضبط أو التمديد.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../../electron/lib/license-period.cjs');
const R = require('../../electron/lib/license-record.cjs');
const { createFileRecordStore } = require('../../electron/lib/license-record-store.cjs');
const { createActivationManager, PHASE } = require('../../electron/lib/license-activation.cjs');

const DAY = 86400000;
const ID = 'scd1-0123456789abcdef0123456789abcdef';
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); // 2026-12-10T08:00:00.000Z
const ISO0 = new Date(T0).toISOString();
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

const goodRec = (over = {}) => {
  const p = P.computePeriod(ISO0, 30);
  return R.createRecord({
    installationId: ID, licenseId: 'TRIAL-0123ABCD', ownerName: 'أنس العبلاي', activatedAt: ISO0,
    validFrom: p.validFrom, validUntil: p.validUntil, durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...over,
  });
};
const memStore = () => {
  let rec = null; const s = { writes: 0 };
  s.read = () => (rec ? { ...rec } : null);
  s.createExclusive = (r) => { if (rec) return false; rec = { ...r }; s.writes++; return true; };
  s.poke = (o) => { rec = { ...rec, ...o }; };
  return s;
};
const mk = (o = {}) => {
  const store = o.store || memStore();
  let t = o.t ?? T0;
  const m = createActivationManager({
    store, getInstallationId: () => ID, now: () => t,
    validateActivation: o.validate || (async () => true),
    buildRecord: P.createRecordBuilder({ appVersion: '2.2.6' }),
  });
  return { m, store, setTime: (v) => { t = v; } };
};
const req = { ownerName: 'أنس العبلاي' };

test('المعادلة الموحّدة: validFrom = تاريخ التفعيل، validUntil = +30×24 ساعة بالضبط (UTC)', () => {
  const p = P.computePeriod(ISO0);
  assert.equal(p.validFrom, ISO0);
  assert.equal(Date.parse(p.validUntil) - Date.parse(p.validFrom), 30 * DAY);
  assert.equal(p.validUntil, '2027-01-09T08:00:00.000Z');
  assert.equal(p.durationDays, 30);
  assert.equal(P.TRIAL_DAYS, 30);
});

test('ثبات الحساب عبر نهاية الشهر والسنة الكبيسة وتغيّر التوقيت الصيفي', () => {
  assert.equal(P.computePeriod('2027-01-31T10:00:00.000Z').validUntil, '2027-03-02T10:00:00.000Z');
  assert.equal(P.computePeriod('2028-02-15T00:00:00.000Z').validUntil, '2028-03-16T00:00:00.000Z'); // سنة كبيسة
  for (const start of ['2027-03-01T00:00:00.000Z', '2027-10-15T12:34:56.789Z', '2026-12-31T23:59:59.999Z']) {
    const p = P.computePeriod(start);
    assert.equal(Date.parse(p.validUntil) - Date.parse(start), 30 * DAY, start);
  }
});

test('مدخلات غير صالحة ترفض الحساب', () => {
  for (const a of ['2026-12-10', '2026-12-10T08:00:00Z', 'x', '', null, 5]) assert.equal(code(() => P.computePeriod(a)), 'PERIOD_INVALID', String(a));
  for (const d of [0, -1, 30.5, '30', 3661, NaN, null]) assert.equal(code(() => P.computePeriod(ISO0, d)), 'PERIOD_INVALID', String(d));
});

test('الأيام المتبقية والحدود: 30 عند التفعيل، تنقص يوماً بيوم، وصفر عند الانتهاء بالضبط', () => {
  const r = goodRec();
  const at = (ms) => P.evaluatePeriod(r, T0 + ms);
  assert.equal(at(0).remainingDays, 30);
  assert.equal(at(1).remainingDays, 30);
  assert.equal(at(DAY - 1).remainingDays, 30);
  assert.equal(at(DAY).remainingDays, 29);
  assert.equal(at(29 * DAY + 23 * 3600000).remainingDays, 1);
  assert.equal(at(30 * DAY - 1).remainingDays, 1);
  assert.equal(at(30 * DAY - 1).state, 'ACTIVE');
  assert.equal(at(30 * DAY).remainingDays, 0);
  assert.equal(at(30 * DAY).state, 'EXPIRED');
  assert.equal(at(400 * DAY).remainingMs, 0);
  assert.equal(at(0).elapsedDays, 0);
  assert.equal(at(10 * DAY + 5).elapsedDays, 10);
  assert.equal(at(10 * DAY).validUntil, '2027-01-09T08:00:00.000Z');
});

test('مع مرور الوقت لا تزيد الأيام المتبقية أبداً', () => {
  const r = goodRec(); let prev = Infinity;
  for (let h = 0; h <= 31 * 24; h++) {
    const d = P.evaluatePeriod(r, T0 + h * 3600000).remainingDays;
    assert.ok(d <= prev, `h=${h}`); prev = d;
  }
  assert.equal(prev, 0);
});

test('ساعة خلف لحظة التفعيل: لا تُمنح أكثر من 30 يوماً', () => {
  const e = P.evaluatePeriod(goodRec(), T0 - 100 * DAY);
  assert.equal(e.remainingDays, 30);
  assert.equal(e.clockBehindStart, true);
  assert.equal(e.elapsedDays, 0);
  assert.equal(P.evaluatePeriod(goodRec(), T0).clockBehindStart, false);
  assert.equal(code(() => P.evaluatePeriod(goodRec(), NaN)), 'CLOCK_INVALID');
});

test('usable: يتطلب فترة سارية وحالة ACTIVE (الإيقاف/الإلغاء لا يُشغَّلان)', () => {
  assert.equal(P.evaluatePeriod(goodRec(), T0 + DAY).usable, true);
  assert.equal(P.evaluatePeriod(goodRec(), T0 + 31 * DAY).usable, false);
  assert.equal(P.evaluatePeriod(goodRec({ status: 'SUSPENDED' }), T0 + DAY).usable, false);
  assert.equal(P.evaluatePeriod(goodRec({ status: 'REVOKED' }), T0 + DAY).usable, false);
});

test('منع التمديد: أي تعديل لتواريخ/مدة السجل يخالف المعادلة ويُرفض PERIOD_TAMPERED', () => {
  const plus = (iso, d) => new Date(Date.parse(iso) + d * DAY).toISOString();
  const cases = [
    { validUntil: plus(goodRec().validUntil, 1) },                       // تمديد يوم
    { validUntil: plus(goodRec().validUntil, 365) },                     // تمديد سنة
    { durationDays: 60 },                                                // مدة أطول دون تعديل النهاية
  ];
  assert.equal(code(() => P.verifyPeriod(goodRec(cases[0]))), 'PERIOD_TAMPERED');
  assert.equal(code(() => P.verifyPeriod(goodRec(cases[1]))), 'PERIOD_TAMPERED');
  assert.equal(code(() => P.verifyPeriod(goodRec(cases[2]))), 'PERIOD_TAMPERED');
  assert.equal(code(() => P.verifyPeriod(goodRec({ validFrom: plus(ISO0, 5), validUntil: plus(ISO0, 35) }))), 'PERIOD_TAMPERED'); // تحريك البداية
  assert.equal(code(() => P.verifyPeriod(goodRec({ validFrom: plus(ISO0, -5), validUntil: plus(ISO0, 25) }))), 'PERIOD_TAMPERED');
  assert.equal(code(() => P.evaluatePeriod(goodRec(cases[0]), T0)), 'PERIOD_TAMPERED');
  assert.equal(P.verifyPeriod(goodRec()).validUntil, goodRec().validUntil);
});

test('المدة لا تُقرأ من طلب التفعيل: لا تمديد عبر request', async () => {
  const { m, store } = mk();
  const out = await m.activate({ ownerName: 'أنس العبلاي', durationDays: 3650, validUntil: '2099-01-01T00:00:00.000Z', periodDays: 999 });
  assert.equal(out.outcome, 'ACTIVATED');
  assert.equal(store.read().durationDays, 30);
  assert.equal(store.read().validUntil, '2027-01-09T08:00:00.000Z');
});

test('التفعيل الأول يكتب سجلاً كاملاً (10 حقول) بتواريخ محسوبة، مرة واحدة فقط', async () => {
  const { m, store } = mk();
  const out = await m.activate(req);
  assert.equal(out.outcome, 'ACTIVATED');
  assert.equal(store.writes, 1);
  const rec = store.read();
  assert.deepEqual(Object.keys(rec), [...R.FIELDS]);
  assert.equal(rec.activatedAt, ISO0);
  assert.equal(rec.validFrom, ISO0);
  assert.equal(rec.validUntil, '2027-01-09T08:00:00.000Z');
  assert.equal(rec.status, 'ACTIVE');
  assert.equal(rec.allowedVersion, '2.2.6');
  assert.match(rec.licenseId, /^TRIAL-[0-9A-F]{8}$/);
  assert.equal(out.status.phase, PHASE.ACTIVE);
  assert.equal(out.status.period.remainingDays, 30);
  assert.equal(out.status.periodDays, 30);
});

test('الفشل قبل الكتابة لا يبدأ العدّاد: اسم مالك ناقص أو رفض التحقق', async () => {
  const a = mk(); assert.equal(await acode(a.m.activate({})), 'RECORD_INVALID');
  assert.equal(a.store.writes, 0); assert.equal(a.m.getStatus().countdownStarted, false);
  const b = mk({ validate: async () => false }); assert.equal(await acode(b.m.activate(req)), 'ACTIVATION_REJECTED');
  assert.equal(b.store.writes, 0); assert.equal(b.m.getStatus().phase, PHASE.NOT_ACTIVATED);
  // بعد الفشل يمكن التفعيل لاحقاً والعدّاد يبدأ من لحظة النجاح لا من لحظة المحاولة الفاشلة
  const c = mk(); await acode(c.m.activate({})); c.setTime(T0 + 5 * DAY);
  const out = await c.m.activate(req);
  assert.equal(out.status.activatedAt, new Date(T0 + 5 * DAY).toISOString());
  assert.equal(out.status.period.remainingDays, 30);
});

test('إعادة تشغيل البرنامج عدة مرات: البداية والنهاية ثابتتان والمتبقي ينقص فقط', async () => {
  const store = memStore();
  await mk({ store }).m.activate(req);
  const first = store.read();
  let prev = 31;
  for (const day of [0, 1, 7, 15, 29]) {
    const { m } = mk({ store, t: T0 + day * DAY + 3600000 });
    const s = m.getStatus();
    assert.equal(s.activatedAt, first.activatedAt);
    assert.equal(s.period.validFrom, first.validFrom);
    assert.equal(s.period.validUntil, first.validUntil);
    assert.equal(s.period.remainingDays, 30 - day);
    assert.ok(s.period.remainingDays < prev); prev = s.period.remainingDays;
    const again = await m.activate(req);
    assert.equal(again.outcome, 'ALREADY_ACTIVATED');
    assert.equal(again.status.period.validUntil, first.validUntil);
  }
  assert.equal(store.writes, 1);
  assert.deepEqual(store.read(), first);
});

test('الانتهاء حالة محسوبة: لا كتابة على القرص ولا تفعيل جديد ولا فترة جديدة بعد الانتهاء', async () => {
  const store = memStore();
  await mk({ store }).m.activate(req);
  const first = store.read();
  const { m } = mk({ store, t: T0 + 45 * DAY });
  const s = m.getStatus();
  assert.equal(s.period.state, 'EXPIRED');
  assert.equal(s.period.remainingDays, 0);
  assert.equal(s.period.usable, false);
  const again = await m.activate(req);
  assert.equal(again.outcome, 'ALREADY_ACTIVATED');
  assert.equal(again.status.activatedAt, first.activatedAt);
  assert.equal(store.writes, 1);
  assert.deepEqual(store.read(), first);
  assert.equal(first.status, 'ACTIVE'); // لم يُعدَّل status على القرص (تحديثه شأن 3.2.5/3.4)
});

test('سجل مخزَّن مُمدَّد يدوياً: الحالة PERIOD_INVALID ولا صلاحية ولا كتابة', async () => {
  const store = memStore();
  await mk({ store }).m.activate(req);
  store.poke({ validUntil: '2030-01-01T00:00:00.000Z' });
  const { m } = mk({ store, t: T0 + 5 * DAY });
  const s = m.getStatus();
  assert.equal(s.phase, PHASE.PERIOD_INVALID);
  assert.equal(s.countdownStarted, true);
  assert.equal(s.period, null);
  assert.equal(s.activatedAt, ISO0); // التاريخ الأصلي محفوظ، ولا يُعاد بدء العدّاد
  assert.equal((await m.activate(req)).outcome, 'ALREADY_ACTIVATED');
  assert.equal(store.writes, 1);
});

test('المخزن: replace العادي لا يغيّر الفترة؛ التجديد الصريح وحده يفعل؛ والحالة تتغير عادياً', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scd-per-')), 'license.json');
  const s = createFileRecordStore({ file });
  s.createExclusive(goodRec());
  const orig = fs.readFileSync(file, 'utf8');
  const ext = goodRec({ validUntil: '2028-01-01T00:00:00.000Z', durationDays: 387 });
  assert.equal(code(() => s.replace(ext)), 'PERIOD_CHANGE_FORBIDDEN');
  assert.equal(code(() => s.replace(goodRec({ durationDays: 60 }))), 'PERIOD_CHANGE_FORBIDDEN');
  assert.equal(code(() => s.replace(goodRec({ activatedAt: '2027-01-01T00:00:00.000Z' }))), 'RECORD_IMMUTABLE_VIOLATION');
  assert.equal(fs.readFileSync(file, 'utf8'), orig, 'المحاولات المرفوضة لم تغيّر الملف');
  assert.equal(s.replace(goodRec({ status: 'SUSPENDED' })).status, 'SUSPENDED');
  assert.equal(s.replace(ext, { renewal: true }).validUntil, '2028-01-01T00:00:00.000Z');
});

test('الدورة الكاملة على القرص: تفعيل ثم «إغلاق» وإعادة فتح — التواريخ والأيام المتبقية صحيحة', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scd-per-')), 'lic', 'license.json');
  const open = (t) => createActivationManager({
    store: createFileRecordStore({ file }), getInstallationId: () => ID, now: () => t,
    validateActivation: async () => true, buildRecord: P.createRecordBuilder({ appVersion: '2.2.6' }),
  });
  const out = await open(T0).activate({ ownerName: 'أنس العبلاي', licenseId: 'LIC-2026-77' });
  assert.equal(out.outcome, 'ACTIVATED');
  const s = open(T0 + 12 * DAY + 1000).getStatus();
  assert.equal(s.phase, PHASE.ACTIVE);
  assert.equal(s.period.validFrom, ISO0);
  assert.equal(s.period.validUntil, '2027-01-09T08:00:00.000Z');
  assert.equal(s.period.remainingDays, 18);
  assert.equal(s.period.elapsedDays, 12);
  const saved = createFileRecordStore({ file }).read();
  assert.equal(saved.licenseId, 'LIC-2026-77');
  assert.equal(saved.ownerName, 'أنس العبلاي');
});

test('التوافق: بدون buildRecord يبقى سلوك 3.2.1 (سجل schema 1) كما هو', async () => {
  const store = memStore();
  const m = createActivationManager({ store, getInstallationId: () => ID, now: () => T0, validateActivation: async () => true });
  const out = await m.activate({});
  assert.equal(out.outcome, 'ACTIVATED');
  assert.equal(store.read().schema, 1);
  assert.equal(out.status.period, undefined);
  assert.equal(out.status.periodDays, 30);
});

test('الأحداث السلبية (تثبيت/إقلاع/شاشة دخول) لا تكتب ولا تحسب مدة', () => {
  const { m, store } = mk();
  for (const ev of ['install', 'launch', 'login-screen', 'launch', 'launch']) {
    const s = m.observe(ev);
    assert.equal(s.countdownStarted, false);
    assert.equal(s.period, undefined);
  }
  assert.equal(store.writes, 0);
});

test('createRecordBuilder: يرفض إعداداً خاطئاً ويضمن تطابق التثبيت واللحظة', () => {
  assert.equal(code(() => P.createRecordBuilder({})), 'INVALID_PAYLOAD');
  assert.equal(code(() => P.createRecordBuilder({ appVersion: '2.2.6', durationDays: 0 })), 'PERIOD_INVALID');
  assert.equal(code(() => P.createRecordBuilder({ appVersion: 'abc' })({ installationId: ID, activatedAt: ISO0, request: req })), 'RECORD_INVALID');
  const rec = P.createRecordBuilder({ appVersion: '2.2.6' })({ installationId: ID, activatedAt: ISO0, request: req });
  assert.equal(rec.validFrom, rec.activatedAt);
});
