// الجزء 3.2.3: بنية سجل التفعيل — حفظ واسترجاع صحيحان بعد «إغلاق» البرنامج وإعادة تشغيله.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../../electron/lib/license-record.cjs');
const { createFileRecordStore } = require('../../electron/lib/license-record-store.cjs');
const { createActivationManager, PHASE } = require('../../electron/lib/license-activation.cjs');

const base = () => ({
  installationId: 'scd1-0123456789abcdef0123456789abcdef',
  licenseId: 'TRIAL-2026-0001',
  ownerName: '  أنس العبلاي  ',
  activatedAt: '2026-12-10T08:00:00.000Z',
  validFrom: '2026-12-10T08:00:00.000Z',
  validUntil: '2027-01-09T08:00:00.000Z',
  durationDays: 30,
  status: 'ACTIVE',
  allowedVersion: '2.2.6',
});
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scd-rec-')), 'sub', 'license.json');
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('createRecord: كل الحقول العشرة، مجمّد، واسم المالك مُطبَّع', () => {
  const r = R.createRecord(base());
  assert.deepEqual(Object.keys(r), [...R.FIELDS]);
  assert.equal(r.schema, 2);
  assert.equal(r.ownerName, 'أنس العبلاي');
  assert.throws(() => { 'use strict'; r.status = 'REVOKED'; }, TypeError);
});

test('التسلسل قانوني: نفس الناتج مهما كان ترتيب مفاتيح الإدخال، والدورة كاملة بلا فقد', () => {
  const a = base(); const b = Object.fromEntries(Object.entries(base()).reverse());
  assert.equal(R.serialize(R.createRecord(a)), R.serialize(R.createRecord(b)));
  const r = R.createRecord(a);
  assert.deepEqual({ ...R.parse(R.serialize(r)) }, { ...r });
  assert.ok(!R.serialize(r).includes(' ' + '"'), 'بلا فراغات زائدة');
});

test('رفض القيم الخاطئة لكل حقل', () => {
  const cases = {
    installationId: ['abc', 'scd1-XYZ', 5, null],
    licenseId: ['', '-x', 'a b', 'x'.repeat(65), 7],
    ownerName: ['', '   ', 'x'.repeat(201), 'a\u0000b', 'a\nb', 9],
    activatedAt: ['2026-12-10', '2026-12-10T08:00:00Z', 'x', 5],
    validFrom: ['', '2026-13-01T00:00:00.000Z'],
    validUntil: ['2026-12-10T08:00:00.000Z', '2026-12-09T08:00:00.000Z', 'bad'],
    durationDays: [0, -1, 30.5, '30', 3661, NaN],
    status: ['active', 'OK', '', null],
    allowedVersion: ['2.2', 'v2.2.6', '2.2.6-beta', '', 5],
  };
  for (const [k, vals] of Object.entries(cases)) for (const v of vals) {
    assert.equal(code(() => R.createRecord({ ...base(), [k]: v })), 'RECORD_INVALID', `${k}=${String(v)}`);
  }
  for (const k of Object.keys(base())) { const o = base(); delete o[k]; assert.equal(code(() => R.createRecord(o)), 'RECORD_INVALID', `missing ${k}`); }
});

test('حقل غير معروف أو بنية قديمة أو نص تالف أو ضخم', () => {
  assert.equal(code(() => R.createRecord({ ...base(), extra: 1 })), 'RECORD_INVALID');
  const good = JSON.parse(R.serialize(R.createRecord(base())));
  assert.equal(code(() => R.parse(JSON.stringify({ ...good, schema: 1 }))), 'RECORD_SCHEMA_UNSUPPORTED');
  assert.equal(code(() => R.parse(JSON.stringify({ ...good, extra: 1 }))), 'RECORD_INVALID');
  assert.equal(code(() => R.parse('{"schema":2')), 'RECORD_INVALID');
  assert.equal(code(() => R.parse('x'.repeat(9000))), 'RECORD_INVALID');
  assert.equal(code(() => R.parse(JSON.stringify({ ...good, ownerName: ' مسافة ' }))), 'RECORD_INVALID'); // غير مطبّع
});

test('حفظ ثم «إعادة تشغيل» (مخزن جديد) يسترجع السجل مطابقاً بما فيه الاسم العربي', () => {
  const file = tmpFile();
  const written = R.createRecord(base());
  assert.equal(createFileRecordStore({ file }).createExclusive(written), true);
  const after = createFileRecordStore({ file }).read();
  assert.deepEqual({ ...after }, { ...written });
  assert.equal(after.ownerName, 'أنس العبلاي');
  assert.equal(fs.readFileSync(file, 'utf8'), R.serialize(written));
});

test('لا سجل = null، وإنشاء ثانٍ لا يستبدل الأول ويرجع false', () => {
  const file = tmpFile(); const s = createFileRecordStore({ file });
  assert.equal(s.read(), null);
  assert.equal(s.createExclusive(R.createRecord(base())), true);
  const before = fs.readFileSync(file, 'utf8');
  const other = R.createRecord({ ...base(), licenseId: 'OTHER-1', validUntil: '2030-01-01T00:00:00.000Z' });
  assert.equal(createFileRecordStore({ file }).createExclusive(other), false);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('إنشاءان متزامنان من مخزنين: واحد فقط ينجح', () => {
  const file = tmpFile(); const r = R.createRecord(base());
  const results = [createFileRecordStore({ file }), createFileRecordStore({ file })].map((s) => s.createExclusive(r));
  assert.deepEqual(results.sort(), [false, true]);
});

test('ملف تالف أو مقتطع: read يرمي ولا يُعتبر غياب سجل، والمدير يرى UNREADABLE', () => {
  const file = tmpFile(); const s = createFileRecordStore({ file });
  s.createExclusive(R.createRecord(base()));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 40));
  assert.equal(code(() => s.read()), 'RECORD_INVALID');
  const m = createActivationManager({ store: s, getInstallationId: () => base().installationId });
  assert.equal(m.getStatus().phase, PHASE.UNREADABLE);
  assert.equal(m.getStatus().countdownStarted, false);
});

test('ملف مؤقت متبقٍّ من انقطاع سابق لا يُقرأ كسجل ولا يمنع الإنشاء، ولا يبقى مؤقت بعد النجاح', () => {
  const file = tmpFile(); fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}.tmp`, '{"half":');
  const s = createFileRecordStore({ file });
  assert.equal(s.read(), null);
  assert.equal(s.createExclusive(R.createRecord(base())), true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['license.json']);
});

test('نظام ملفات بلا روابط صلبة: البديل ينشئ ولا يستبدل', () => {
  const noLink = { ...fs, linkSync: () => { const e = new Error('perm'); e.code = 'EPERM'; throw e; } };
  const file = tmpFile(); const s = createFileRecordStore({ file, fsImpl: noLink });
  assert.equal(s.createExclusive(R.createRecord(base())), true);
  assert.equal(s.createExclusive(R.createRecord({ ...base(), licenseId: 'B-2' })), false);
  assert.equal(s.read().licenseId, 'TRIAL-2026-0001');
});

test('replace: يغيّر الحالة/الانتهاء ويثبّت الهوية وتاريخ التفعيل الأول', () => {
  const file = tmpFile(); const s = createFileRecordStore({ file });
  assert.equal(code(() => s.replace(R.createRecord(base()))), 'RECORD_NOT_FOUND');
  s.createExclusive(R.createRecord(base()));
  const renewed = R.createRecord({ ...base(), status: 'SUSPENDED', validUntil: '2027-03-01T00:00:00.000Z', durationDays: 80 });
  const out = s.replace(renewed, { renewal: true }); // 3.2.4: التجديد صريح؛ التعديل العادي لا يغيّر الفترة
  assert.equal(out.status, 'SUSPENDED');
  assert.equal(createFileRecordStore({ file }).read().validUntil, '2027-03-01T00:00:00.000Z');
  assert.equal(createFileRecordStore({ file }).read().activatedAt, '2026-12-10T08:00:00.000Z');
  assert.equal(code(() => s.replace(R.createRecord({ ...base(), activatedAt: '2027-02-01T00:00:00.000Z' }))), 'RECORD_IMMUTABLE_VIOLATION');
  assert.equal(code(() => s.replace(R.createRecord({ ...base(), installationId: 'scd1-ffffffffffffffffffffffffffffffff' }))), 'RECORD_IMMUTABLE_VIOLATION');
  assert.equal(createFileRecordStore({ file }).read().status, 'SUSPENDED'); // المحاولات المرفوضة لم تغيّر شيئاً
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['license.json']);
});

test('سجل غير صالح لا يُكتب أبداً', () => {
  const file = tmpFile(); const s = createFileRecordStore({ file });
  assert.equal(code(() => s.createExclusive({ ...base(), schema: 2, status: 'bad' })), 'RECORD_INVALID');
  assert.equal(fs.existsSync(file), false);
});

test('توافق مع 3.2.1: المدير يقرأ سجل 3.2.3 المحفوظ ويرى التفعيل وتاريخه الأصلي', async () => {
  const file = tmpFile(); const s = createFileRecordStore({ file });
  s.createExclusive(R.createRecord(base()));
  const m = createActivationManager({
    store: createFileRecordStore({ file }), getInstallationId: () => base().installationId,
    validateActivation: async () => true, now: () => Date.UTC(2027, 5, 1),
  });
  const st = m.getStatus();
  assert.equal(st.phase, PHASE.ACTIVE);
  assert.equal(st.activatedAt, '2026-12-10T08:00:00.000Z');
  assert.equal((await m.activate({})).outcome, 'ALREADY_ACTIVATED');
});
