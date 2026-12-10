import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.10: الاختبار الشامل للتجديد والتحكم بالإصدارات
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8);
const K = generateOwnerKeyPair(); const FAKE = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];

async function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3610-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud);
  const mem = {}; const slot = (n) => ({ name: n, available: () => true, read: () => mem[n] ?? null, write: (t) => { mem[n] = t; } });
  const f = (d, n) => V.fileSlot(path.join(d, n), n + d.slice(-2));
  const slots = { records: [f(pd, 'license.dat'), f(ud, 'license.dat')], markers: [slot('m1'), slot('m2')],
    ledger: { records: [f(pd, 'license.ledger'), f(ud, 'license.ledger')], markers: [slot('l1'), slot('l2')] }, clock: [slot('c1'), slot('c2')] };
  let t = T0;
  const m = { ud, setNow: (v) => { t = v; } };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-3610-AAAA', ownerKeys: () => KEYS, anchors: [slot('i1'), ID.fileAnchor(pd), slot('i2')], slots }); };
  m.boot();
  m.lic = (id, o = {}) => L.issueLicense({ privateKeyPem: K.privateKeyPem, keys: KEYS, installationId: m.svc.identity.getInstallationId(), version: '2.2.6', licenseId: id, issuedAt: new Date(t).toISOString(), days: 30, ...o }).text;
  m.apply = (text) => m.svc.renewal.apply(text);
  m.status = () => { m.svc.gate.refresh(); return m.svc.gate.status(); };
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  return m;
}
const until = (days) => new Date(T0 + days * DAY).toISOString();
// الرفض يجب أن يكون للسبب الصحيح وألا يغيّر الترخيص الحالي
const rejects = (m, text, code) => { const before = m.status().validUntil; assert.throws(() => m.apply(text), (e) => e.code === code); assert.equal(m.status().validUntil, before); };

test('01 تجديد ترخيص صالح قبل انتهاء مدته', async () => {
  const m = await machine(); m.setNow(T0 + 10 * DAY); m.apply(m.lic('A'));
  assert.equal(m.status().validUntil, until(60));
});
test('02 تجديد ترخيص منتهٍ', async () => {
  const m = await machine(); m.setNow(T0 + 45 * DAY); assert.equal(m.status().allowed, false);
  m.apply(m.lic('A')); assert.equal(m.status().allowed, true); assert.equal(m.status().validUntil, until(75));
});
test('03 قبول ملف ترخيص صحيح صادر عن المالك', async () => {
  const m = await machine(); m.apply(m.lic('A')); assert.equal(m.status().licenseId, 'A');
});
test('04 رفض ملف ترخيص مزور', async () => {
  const m = await machine();
  rejects(m, m.lic('A', { privateKeyPem: FAKE.privateKeyPem, keys: [{ kid: 'k1', publicKeyPem: FAKE.publicKeyPem }] }), 'LICENSE_SIGNATURE_INVALID');
});
test('05 رفض ملف ترخيص معدل', async () => {
  const m = await machine(); const good = m.lic('A'); const bad = good.replace('2.2.6', '9.9.9');
  assert.notEqual(bad, good); rejects(m, bad, 'LICENSE_SIGNATURE_INVALID');
});
test('06 رفض ترخيص مرتبط بتثبيت آخر', async () => {
  const m = await machine(); const other = await machine();
  const o = JSON.parse(JSON.parse(other.lic('X')).record).installationId;
  const mine = JSON.parse(JSON.parse(m.lic('Y')).record).installationId;
  const foreign = o === mine ? 'scd1-' + mine.slice(5).split('').reverse().join('') : o;
  rejects(m, m.lic('A', { installationId: foreign }), 'LICENSE_INSTALLATION_MISMATCH');
});
test('07 رفض ترخيص منتهٍ', async () => {
  const m = await machine(); rejects(m, m.lic('A', { issuedAt: until(-40) }), 'LICENSE_EXPIRED');
});
test('08 رفض إصدار غير مصرح به', async () => {
  const m = await machine(); rejects(m, m.lic('A', { version: '=3.0.0' }), 'LICENSE_VERSION_NOT_ALLOWED');
});
test('09 قبول إصدار مصرح به ضمن نطاق', async () => {
  const m = await machine(); m.apply(m.lic('A', { version: '2.0.0-2.5.0' })); assert.equal(m.status().allowed, true);
});
test('10 منع تكرار تطبيق الترخيص نفسه', async () => {
  const m = await machine(); const a = m.lic('A'); m.apply(a); rejects(m, a, 'LICENSE_ALREADY_APPLIED'); assert.equal(m.status().validUntil, until(60));
});
test('11 إعادة تشغيل البرنامج بعد التجديد', async () => {
  const m = await machine(); const a = m.lic('A'); m.apply(a); m.boot();
  assert.equal(m.status().allowed, true); assert.equal(m.status().validUntil, until(60)); rejects(m, a, 'LICENSE_ALREADY_APPLIED');
});
test('12 الاحتفاظ بجميع البيانات بعد التجديد', async () => {
  const m = await machine();
  const files = ['db/securecasedesk.db', 'documents/attachments/case-1/scan.pdf', 'logs/main.log'].map((r) => path.join(m.ud, r));
  for (const f of files) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, crypto.randomBytes(2048)); }
  const hash = () => files.map((f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'));
  const before = hash(); m.setNow(T0 + 45 * DAY); m.status(); m.apply(m.lic('A')); m.boot();
  assert.equal(m.status().allowed, true); assert.deepEqual(hash(), before);
});
