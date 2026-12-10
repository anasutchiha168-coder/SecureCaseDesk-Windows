import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.5: التحقق من التراخيص بالتوقيع الرقمي داخل البرنامج — قبول الصحيح ورفض المزوَّر/المعدَّل/المنتهي/غير المطابق للجهاز/الإصدار.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const R = require('../../electron/lib/license-record.cjs');
const P = require('../../electron/lib/license-period.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const VF = require('../../electron/lib/license-verifier.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const T0ISO = new Date(T0).toISOString();
const ID1 = 'scd1-0123456789abcdef0123456789abcdef';
const ID2 = 'scd1-fedcba9876543210fedcba9876543210';
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const issue = (o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: ID1, version: '2.2.6', issuedAt: T0ISO, ...o });
const ctx = (o = {}) => ({ keys: KEYS, installationId: ID1, appVersion: '2.2.6', nowMs: T0, ...o });
const ver = (text, o) => VF.verifyLicenseFile(text, ctx(o));
const vcode = (text, o) => code(() => ver(text, o));
// ملف موقَّع بالمفتاح الصحيح من سجل مبني يدوياً (لاختبار فحوص ما بعد التوقيع)
const signedFile = (recordText, key = K1) => JSON.stringify({ v: 1, kind: 'SCD-LICENSE', kid: 'k1', record: recordText, recordSig: S.signPlaintext(recordText, key.privateKeyPem) });
const baseRec = (o = {}) => { const p = P.computePeriod(T0ISO, 30); return { installationId: ID1, licenseId: 'X-1', ownerName: 'Anas oblai', activatedAt: T0ISO, validFrom: p.validFrom, validUntil: p.validUntil, durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...o }; };

test('قبول الترخيص الصحيح الصادر من أداة المالك (3.4) على الجهاز المطابق', () => {
  const i = issue(); const r = ver(i.text);
  assert.equal(r.record.licenseId, i.record.licenseId); assert.equal(r.remainingDays, 30); assert.equal(r.kid, 'k1');
  const c = VF.checkLicenseFile(i.text, ctx()); assert.equal(c.ok, true); assert.equal(c.validUntil, i.record.validUntil);
  assert.equal(Object.isFrozen(r), true);
});

test('رفض الترخيص المعدَّل أو المزوَّر أو الموقَّع بمفتاح غير معتمد', () => {
  const i = issue(); const o = JSON.parse(i.text); const rec = JSON.parse(o.record);
  const edit = (patch) => JSON.stringify({ ...o, record: JSON.stringify({ ...rec, ...patch }) });
  for (const t of [
    edit({ durationDays: 3000, validUntil: new Date(Date.parse(rec.validFrom) + 3000 * DAY).toISOString() }), edit({ installationId: ID2 }),
    edit({ allowedVersion: '9.9.9' }), edit({ status: 'ACTIVE ' }), edit({ ownerName: 'غيري' }),
    JSON.stringify({ ...o, record: o.record + ' ' }), JSON.stringify({ ...o, recordSig: Buffer.alloc(64).toString('base64') }),
    JSON.stringify({ ...o, recordSig: S.signPlaintext(o.record, K2.privateKeyPem) }), signedFile(o.record, K2), // المستخدم يولّد مفتاحه ويوقّع بنفسه
  ]) assert.equal(vcode(t), 'LICENSE_SIGNATURE_INVALID');
  assert.equal(vcode(i.text, { keys: [{ kid: 'k2', publicKeyPem: K2.publicKeyPem }] }), 'LICENSE_SIGNATURE_INVALID');
});

test('رفض الملفات غير الصالحة بنيةً، وفشل مغلق عند غياب المفاتيح العامة', () => {
  const i = issue(); const o = JSON.parse(i.text);
  for (const t of ['', '{', '[]', 'null', '1', 'x'.repeat(20000), JSON.stringify({ ...o, extra: 1 }), JSON.stringify({ ...o, v: 2 }), JSON.stringify({ ...o, kind: 'X' }),
    JSON.stringify({ ...o, recordSig: '***' }), JSON.stringify({ v: 1, kind: 'SCD-LICENSE', kid: 'k1', record: o.record }), JSON.stringify({ ...o, kid: '' }), undefined, null, 42]) {
    assert.equal(vcode(t), 'LICENSE_FILE_INVALID', String(t).slice(0, 30));
  }
  for (const keys of [[], undefined, null, 'x']) assert.equal(vcode(i.text, { keys }), 'LICENSE_KEYS_UNAVAILABLE');
  assert.equal(vcode(i.text, { keys: [{ kid: 'bad', publicKeyPem: 'garbage' }] }), 'LICENSE_SIGNATURE_INVALID');
});

test('فحوص ما بعد التوقيع: سجل غير صالح/غير قانوني/فترة غير متسقة/حالة غير فعّالة', () => {
  assert.equal(vcode(signedFile(JSON.stringify({ schema: 2, ...baseRec(), extra: 1 }))), 'RECORD_INVALID');
  assert.equal(vcode(signedFile('{"not":"a record"}')), 'RECORD_SCHEMA_UNSUPPORTED');
  assert.equal(vcode(signedFile('garbage')), 'RECORD_INVALID');
  const canon = R.serialize(R.createRecord(baseRec()));
  assert.equal(vcode(signedFile(canon)), null);
  assert.equal(vcode(signedFile(JSON.stringify(JSON.parse(canon), null, 1))), 'LICENSE_FILE_INVALID'); // نص غير قانوني
  const skew = R.serialize(R.createRecord(baseRec({ validUntil: new Date(Date.parse(baseRec().validUntil) + DAY).toISOString() })));
  assert.equal(vcode(signedFile(skew)), 'PERIOD_TAMPERED');
  for (const status of ['SUSPENDED', 'REVOKED', 'EXPIRED']) assert.equal(vcode(signedFile(R.serialize(R.createRecord(baseRec({ status }))))), 'LICENSE_NOT_ACTIVE', status);
});

test('مطابقة الجهاز: ترخيص تثبيت آخر مرفوض ولو كان سليماً', () => {
  assert.equal(vcode(issue({ installationId: ID2 }).text), 'LICENSE_INSTALLATION_MISMATCH');
  assert.equal(vcode(issue().text, { installationId: ID2 }), 'LICENSE_INSTALLATION_MISMATCH');
  assert.equal(vcode(issue().text, { installationId: 'x' }), 'INSTALLATION_ID_INVALID');
});

test('التواريخ: الحدّان بالضبط، المنتهي، لم يبدأ بعد، وفرق ساعة الإصدار المسموح', () => {
  const t = issue().text;
  assert.equal(ver(t, { nowMs: T0 + 30 * DAY - 1 }).remainingDays, 1);
  assert.equal(vcode(t, { nowMs: T0 + 30 * DAY }), 'LICENSE_EXPIRED');
  assert.equal(vcode(t, { nowMs: T0 + 400 * DAY }), 'LICENSE_EXPIRED');
  assert.equal(vcode(t, { nowMs: T0 - 2 * DAY }), 'LICENSE_NOT_YET_VALID');
  assert.equal(vcode(t, { nowMs: T0 - 3600000 }), null);
  for (const nowMs of [NaN, 0, -5, 'x', undefined]) assert.equal(vcode(t, { nowMs }), 'CLOCK_INVALID');
});

test('الإصدار المسموح: سياسة max (الافتراضية) وexact، وترخيص الإصدارات الجديدة', () => {
  const t = issue({ version: '2.2.6' }).text;
  assert.equal(vcode(t, { appVersion: '2.2.6' }), null); assert.equal(vcode(t, { appVersion: '2.2.5' }), null); assert.equal(vcode(t, { appVersion: '2.1.99' }), null);
  assert.equal(vcode(t, { appVersion: '2.2.7' }), 'LICENSE_VERSION_NOT_ALLOWED'); assert.equal(vcode(t, { appVersion: '2.10.0' }), 'LICENSE_VERSION_NOT_ALLOWED'); assert.equal(vcode(t, { appVersion: '3.0.0' }), 'LICENSE_VERSION_NOT_ALLOWED');
  assert.equal(vcode(issue({ version: '3.0.0' }).text, { appVersion: '3.0.0' }), null); // ترخيص خاص بالإصدار الجديد
  assert.equal(vcode(t, { appVersion: '2.2.5', versionPolicy: 'exact' }), 'LICENSE_VERSION_NOT_ALLOWED'); assert.equal(vcode(t, { appVersion: '2.2.6', versionPolicy: 'exact' }), null);
  assert.equal(vcode(t, { versionPolicy: 'weird' }), 'INVALID_PAYLOAD'); assert.equal(vcode(t, { appVersion: 'abc' }), 'INVALID_PAYLOAD');
  assert.equal(VF.compareVersions('2.10.0', '2.9.9'), 1); assert.equal(VF.compareVersions('1.0.0', '1.0.0'), 0); assert.equal(VF.compareVersions('0.9.9', '1.0.0'), -1);
  assert.equal(code(() => VF.compareVersions('1.0', '1.0.0')), 'VERSION_INVALID');
});

test('تراجع الساعة: وقت موثوق أحدث من الساعة الحالية يُرفض خارج السماحية', () => {
  const t = issue().text;
  assert.equal(vcode(t, { nowMs: T0 + 5 * DAY, lastTrustedMs: T0 + 5 * DAY + 3600000 }), 'LICENSE_CLOCK_ROLLBACK');
  assert.equal(vcode(t, { nowMs: T0 + 5 * DAY, lastTrustedMs: T0 + 5 * DAY + 5 * 60000 }), null);
  assert.equal(vcode(t, { lastTrustedMs: null }), null);
});

test('checkLicenseFile لا يرمي ويعيد الكود نفسه؛ والمصدر لا يحوي أي قدرة توقيع', () => {
  const c = VF.checkLicenseFile('garbage', ctx()); assert.equal(c.ok, false); assert.equal(c.code, 'LICENSE_FILE_INVALID'); assert.ok(c.message);
  assert.equal(VF.checkLicenseFile(issue().text, ctx({ installationId: ID2 })).code, 'LICENSE_INSTALLATION_MISMATCH');
  const src = fs.readFileSync(path.join(desktop, 'electron', 'lib', 'license-verifier.cjs'), 'utf8');
  for (const bad of ['createPrivateKey', 'signPlaintext', 'generateOwnerKeyPair', 'crypto.sign(']) assert.equal(src.includes(bad), false, bad);
  assert.equal(S.PRIVATE_MARKERS.some((re) => re.test(src)), false);
});

test('تطابق قرارات المحقِّق مع فحص أداة المالك (3.4) على المعدَّل والمزوَّر والغريب', () => {
  const i = issue(); const o = JSON.parse(i.text); const rec = JSON.parse(o.record);
  const corpus = [i.text, JSON.stringify({ ...o, record: JSON.stringify({ ...rec, durationDays: 99 }) }), signedFile(o.record, K2), JSON.stringify({ ...o, extra: 1 }), 'garbage', '',
    signedFile(R.serialize(R.createRecord(baseRec({ validUntil: new Date(Date.parse(baseRec().validUntil) + DAY).toISOString() })))), JSON.stringify({ ...o, recordSig: '***' })];
  for (const t of corpus) assert.equal(vcode(t), code(() => L.checkLicenseFile(t, KEYS)), String(t).slice(0, 40));
});

// «جهاز» حقيقي مصغّر كما في اختبارات 3.2.7: خدمة الترخيص الكاملة بمفاتيح مُحقَنة للاختبار فقط.
function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-35-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(path.join(ud, 'documents', 'SQLite'), { recursive: true });
  const db = path.join(ud, 'documents', 'SQLite', 'securecase.db'); fs.writeFileSync(db, 'CASES ' + 'x'.repeat(2000));
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  const timers = { set() { return {}; }, clear() {} };
  const boot = (o = {}) => createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: () => T0, timers, programDataDir: pd, getMachineGuid: () => 'machine-guid-3535-AAAA',
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')], markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
    ...o,
  });
  return { root, db, boot, dbHash: crypto.createHash('sha256').update(fs.readFileSync(db)).digest('hex') };
}
const tree = (d) => fs.readdirSync(d, { recursive: true }).sort().join('|');

test('خدمة الترخيص: verifyLicense يقبل ترخيص هذا الجهاز ويرفض غيره دون أن يغيّر أي حالة أو بيانات', () => {
  const m = machine(); const svc = m.boot({ ownerKeys: () => KEYS });
  const myId = svc.identity.getInstallationId();
  const before = JSON.stringify(svc.gate.status()); const files = tree(m.root);
  const good = issue({ installationId: myId });
  assert.equal(svc.verifyLicense(good.text).record.installationId, myId);
  assert.equal(code(() => svc.verifyLicense(issue({ installationId: ID2 }).text)), 'LICENSE_INSTALLATION_MISMATCH');
  assert.equal(code(() => svc.verifyLicense(signedFile(good.file.record, K2))), 'LICENSE_SIGNATURE_INVALID');
  assert.equal(code(() => svc.verifyLicense(issue({ installationId: myId, version: '2.2.5' }).text)), 'LICENSE_VERSION_NOT_ALLOWED');
  assert.equal(code(() => svc.verifyLicense(good.text, { lastTrustedMs: T0 + DAY })), 'LICENSE_CLOCK_ROLLBACK');
  assert.equal(JSON.stringify(svc.gate.status()), before); assert.equal(tree(m.root), files);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(m.db)).digest('hex'), m.dbHash);
});

test('خدمة الترخيص بإعداد الإنتاج: ترخيص موقَّع بمفتاح غير موجود في owner-public-keys.json مرفوض', () => {
  const m = machine(); const svc = m.boot(); // بلا ownerKeys: المفاتيح العامة الحقيقية من المشروع
  const myId = svc.identity.getInstallationId();
  assert.equal(code(() => svc.verifyLicense(issue({ installationId: myId }).text)), 'LICENSE_SIGNATURE_INVALID');
  const main = fs.readFileSync(path.join(desktop, 'electron', 'main.cjs'), 'utf8');
  assert.equal(main.includes('ownerKeys'), false); // الإنتاج لا يمرّر مفاتيح بديلة
  assert.equal(S.loadPublicKeys().every((k) => !S.PRIVATE_MARKERS.some((re) => re.test(k.publicKeyPem))), true);
});
