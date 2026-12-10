import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.7.1: حماية بيانات الترخيص المخزنة — فحص كل أماكن التخزين، لا نص عادي، كشف الحذف/التعديل، ولا صلاحية إضافية.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const R = require('../../electron/lib/license-record.cjs');
const RS = require('../../electron/lib/license-restore.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const SF = require('../../electron/lib/license-sealed-file.cjs');
const A = require('../../electron/lib/license-storage-audit.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { isReservedSecureName } = require('../../electron/lib/license-gate.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8);
const K = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];

// «جهاز» كامل: ملفات حقيقية في ProgramData/userData + مراسٍ في الذاكرة (DPAPI/السجل) كما في اختبارات 3.6.9.
async function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-371-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud); fs.mkdirSync(pd);
  const mem = {}; const slot = (n) => ({ name: n, available: () => true, read: () => mem[n] ?? null, write: (t) => { mem[n] = t; } });
  const f = (d, n) => V.fileSlot(path.join(d, n), n + d.slice(-2));
  const slots = { records: [f(pd, 'license.dat'), f(ud, 'license.dat')], markers: [f(pd, 'license.mark'), slot('m1'), slot('m2')],
    ledger: { records: [f(pd, 'license.ledger'), f(ud, 'license.ledger')], markers: [slot('l1'), slot('l2')] }, clock: [slot('c1'), slot('c2')] };
  let t = T0; const m = { root, ud, pd, mem, setNow: (v) => { t = v; } };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-371-AAAA', ownerKeys: () => KEYS, anchors: [slot('i1'), ID.fileAnchor(pd), slot('i2')], slots }); return m.svc; };
  m.boot();
  m.issue = (id, at = t) => L.issueLicense({ privateKeyPem: K.privateKeyPem, keys: KEYS, installationId: m.svc.identity.getInstallationId(), version: '2.2.6', licenseId: id, issuedAt: new Date(at).toISOString(), days: 30 }).text;
  m.files = (n) => [path.join(pd, n), path.join(ud, n)];
  m.state = () => { m.boot(); const g = m.svc.gate; g.refresh(); return { d: g.current(), s: g.status() }; };
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  return m;
}
const scan = (m) => A.scanDirs([m.pd, m.ud]);

test('كل أماكن التخزين بعد التفعيل والتجديد والإقلاع: لا نص عادي حساس ولا مفتاح خاص', async () => {
  const m = await machine(); m.boot(); m.svc.gate.refresh();
  m.svc.renewal.apply(m.issue('A')); m.boot(); m.svc.gate.refresh();
  const r = scan(m);
  assert.deepEqual(r.findings, []);
  const names = r.scanned.map((x) => path.basename(x.file));
  for (const n of ['license.dat', 'license.mark', 'license.ledger', 'license-hint.json']) assert.ok(names.includes(n), 'غير مفحوص: ' + n);
  for (const f of m.files('license.dat')) assert.ok(SF.looksSealed(fs.readFileSync(f, 'utf8')));
});

test('التلميح المحلي مغلَّف: لا معرّف ترخيص ولا تواريخ ولا اسم مالك في الملف، ولا يُفك بمفتاح آخر', async () => {
  const m = await machine(); m.boot(); m.svc.gate.refresh();
  const raw = fs.readFileSync(path.join(m.ud, 'license-hint.json'), 'utf8');
  const rec = m.svc.vault.inspect().record;
  for (const s of [rec.licenseId, rec.activatedAt, rec.validUntil, rec.installationId, 'licenseId', 'validUntil']) assert.equal(raw.includes(s), false, s);
  assert.equal(SF.open(raw, 'مفتاح-آخر-غير-صحيح-1234567890', 'SCD-LICENSE-HINT-v1'), null);
  assert.equal(SF.open(raw, 'guid-371-AAAA|' + rec.installationId, 'SCD-OTHER-SALT'), null); // ملح مختلف = رفض
});

test('تعديل التلميح المغلَّف يُتجاهل (لا lastKnown) ولا يؤثر في الترخيص', async () => {
  const m = await machine(); m.boot(); m.svc.gate.refresh();
  const f = path.join(m.ud, 'license-hint.json'); const e = JSON.parse(fs.readFileSync(f, 'utf8')); e.ct = Buffer.from('xx' + e.ct).toString('base64'); fs.writeFileSync(f, JSON.stringify(e));
  for (const x of m.files('license.dat')) fs.rmSync(x);
  const st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.canRequestRecovery, true);
  assert.equal(m.svc.restore.createRecoveryRequest().request.lastKnown, null);
});

test('ترحيل التلميح القديم (نص عادي) إلى مغلَّف مرة واحدة', async () => {
  const m = await machine(); m.boot(); m.svc.gate.refresh();
  const rec = m.svc.vault.inspect().record; const f = path.join(m.ud, 'license-hint.json');
  fs.writeFileSync(f, JSON.stringify({ v: 1, trusted: false, installationId: rec.installationId, licenseId: rec.licenseId, activatedAt: rec.activatedAt, validUntil: rec.validUntil, durationDays: 30 }));
  assert.equal(scan(m).findings.some((x) => x.code === 'PLAINTEXT_LICENSE_DATA'), true); // الفاحص يكتشفه
  m.boot(); m.svc.gate.refresh(); // إقلاع سليم
  assert.deepEqual(scan(m).findings, []);
  assert.equal(SF.looksSealed(fs.readFileSync(f, 'utf8')), true);
});

test('سلسلة الاسترداد كاملة (حذف ← طلب ← حزمة موقّعة): لا بيانات ترخيص نصية في أي ملف، والتواريخ الأصلية كما هي', async () => {
  const m = await machine(); m.boot(); m.svc.gate.refresh();
  const rec = m.svc.vault.inspect().record; const text = R.serialize(rec);
  for (const x of m.files('license.dat')) fs.rmSync(x);
  const st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.canActivate, false);
  const { request } = m.svc.restore.createRecoveryRequest();
  assert.equal(request.lastKnown.activatedAt, rec.activatedAt);
  const pkg = RS.signRecoveryPackage({ installationId: request.installationId, nonce: request.nonce, issuedAt: new Date(T0 + DAY).toISOString(), record: text, recordSig: S.signPlaintext(text, K.privateKeyPem) }, K.privateKeyPem);
  m.setNow(T0 + 2 * DAY); m.boot(); m.svc.restore.applyRecoveryPackage(pkg);
  assert.deepEqual(scan(m).findings, []);
  assert.equal(fs.readFileSync(path.join(m.ud, 'license-recovery.log'), 'utf8').includes('activatedAt'), false);
  assert.equal(m.state().d.record.activatedAt, rec.activatedAt); // لا فترة جديدة
});

// ── اختبار القبول: التلاعب بالملفات يُكتشف ولا تُمنح صلاحية إضافية ──
test('تعديل نسخة واحدة من license.dat: يُرمَّم من السليمة وتبقى التواريخ كما هي', async () => {
  const m = await machine(); const before = m.state().d.record;
  const [a] = m.files('license.dat'); const e = JSON.parse(fs.readFileSync(a, 'utf8')); e.ct = e.ct.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')); fs.writeFileSync(a, JSON.stringify(e));
  const st = m.state(); assert.equal(st.d.allowed, true);
  assert.equal(st.d.record.validUntil, before.validUntil); assert.equal(st.d.record.activatedAt, before.activatedAt);
  assert.ok(SF.looksSealed(fs.readFileSync(a, 'utf8')) && JSON.stringify(JSON.parse(fs.readFileSync(a, 'utf8'))) !== JSON.stringify(e)); // رُمِّمت
});

test('تعديل كل النسخ بايتاً أو كتابة سجل نصي مزوَّر بتمديد الصلاحية: رفض واسترداد مطلوب بلا تشغيل', async () => {
  const m = await machine(); const rec = m.state().d.record;
  for (const x of m.files('license.dat')) fs.writeFileSync(x, 'تالف');
  let st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.reason, 'RECOVERY_REQUIRED'); assert.equal(st.s.canActivate, false);
  const forged = R.serialize({ ...rec, validUntil: new Date(Date.parse(rec.validUntil) + 900 * DAY).toISOString(), durationDays: 930 });
  for (const x of m.files('license.dat')) fs.writeFileSync(x, forged);
  st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.canActivate, false);
});

test('حذف ملفات الترخيص (مع بقاء المراسي): LICENSE_DELETED ولا فترة جديدة ولا تفعيل', async () => {
  const m = await machine();
  for (const x of [...m.files('license.dat'), ...m.files('license.ledger')]) fs.rmSync(x, { force: true });
  const st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.canActivate, false); assert.equal(st.s.code, 'LICENSE_DELETED');
  await assert.rejects(m.svc.gate.activate({ ownerName: 'أنس', confirmed: true }), (e) => e.code === 'ACTIVATION_NOT_ALLOWED');
});

test('إرجاع license.dat إلى نسخة أقدم بعد التجديد: LICENSE_ROLLBACK', async () => {
  const m = await machine(); const old = m.files('license.dat').map((x) => fs.readFileSync(x, 'utf8'));
  m.setNow(T0 + DAY); m.boot(); m.svc.renewal.apply(m.issue('B', T0 + DAY));
  m.files('license.dat').forEach((x, i) => fs.writeFileSync(x, old[i]));
  const st = m.state(); assert.equal(st.s.allowed, false); assert.equal(st.s.code, 'LICENSE_ROLLBACK');
});

test('الواجهة لا تصل إلى أسماء التخزين الآمن المحجوزة للترخيص (قراءة/كتابة/حذف)', async () => {
  const m = await machine(); const g = m.svc.gate;
  for (const name of ['scd_license_marker', 'scd_license_clock', 'scd_license_ledger', 'scd_installation_id']) {
    assert.equal(isReservedSecureName(name), true);
    for (const ch of ['scd:secure:get', 'scd:secure:set', 'scd:secure:remove']) assert.throws(() => g.guardPayload(ch, { name, value: 'x' }), (e) => e.code === 'LICENSE_RESERVED');
  }
});

// ── الفاحص نفسه ──
test('الفاحص يكتشف نصاً عادياً ومفتاحاً خاصاً وملف ترخيص غير مغلَّف، ولا يعدّل شيئاً', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-371s-'));
  fs.writeFileSync(path.join(d, 'license.dat'), JSON.stringify({ licenseId: 'SCD-20261210-ABCDEF12', validUntil: '2027-01-09T08:00:00.000Z' }));
  fs.writeFileSync(path.join(d, 'license-hint.json'), '{"installationId":"scd1-0123456789abcdef0123456789abcdef"}');
  fs.mkdirSync(path.join(d, 'logs')); fs.writeFileSync(path.join(d, 'logs', 'main.log'), '-----BEGIN ' + 'PRIVATE KEY-----\nx');
  const before = fs.readdirSync(d).sort().join();
  const codes = A.scanDirs([d]).findings.map((x) => x.code);
  for (const c of ['NOT_SEALED', 'PLAINTEXT_LICENSE_DATA', 'PLAINTEXT_INSTALLATION_ID', 'PRIVATE_KEY_FOUND']) assert.ok(codes.includes(c), c);
  assert.equal(fs.readdirSync(d).sort().join(), before);
});

test('لا مفتاح خاص لإصدار التراخيص داخل شيفرة البرنامج الموزَّعة (electron/) ولا في ملف المفاتيح العامة', () => {
  assert.deepEqual(A.scanTreeForPrivateKeys([path.join(desktop, 'electron')]).findings, []);
  assert.equal(S.loadPublicKeys().length >= 1, true);
  const planted = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-371k-')); fs.writeFileSync(path.join(planted, 'a.js'), '/* -----BEGIN ' + 'PRIVATE KEY----- */');
  assert.equal(A.scanTreeForPrivateKeys([planted]).findings.length, 1);
});
