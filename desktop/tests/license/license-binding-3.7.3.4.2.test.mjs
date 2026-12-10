// الجزء 3.7.3.4.2 — اختبارات ربط الترخيص بمعرّف التثبيت (حفظ العلاقة واسترجاعها، التطابق، فشل الحفظ، الحفاظ على البيانات السابقة).
// وظائف حقيقية: خدمة الترخيص الفعلية + أقراص مؤقتة حقيقية. المحاكى الوحيد: التخزين الآمن (ملف JSON).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..', '..');
const lib = (n) => require(path.join(desktop, 'electron/lib', n));
const B = lib('license-binding.cjs'); const R = lib('license-record.cjs'); const V = lib('license-vault.cjs');
const { createLicenseService } = lib('license-service.cjs');

const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); const DAY = 86400000;
const ID_A = 'scd1-' + 'a'.repeat(32); const ID_B = 'scd1-' + 'b'.repeat(32);
const KM = 'machine-guid-0001|' + ID_A;
const made = [];
test.after(() => { for (const r of made) { try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* لا شيء */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3742-')); made.push(d); return d; };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function mkRecord(over = {}) {
  const from = new Date(T0).toISOString(); const until = new Date(T0 + 30 * DAY).toISOString();
  return R.createRecord({ installationId: ID_A, licenseId: 'TRIAL-AB12CD34', ownerName: 'Test Owner', activatedAt: from, validFrom: from, validUntil: until, durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...over });
}
function mkStore(root, over = {}) {
  const a = path.join(root, 'a'); const b = path.join(root, 'b');
  const marks = new Map();
  const mem = (name) => ({ name, available: () => true, read: () => (marks.has(name) ? marks.get(name) : null), write: (t) => { marks.set(name, t); } });
  const records = [V.fileSlot(path.join(a, 'license.bind'), 'bind-a'), V.fileSlot(path.join(b, 'license.bind'), 'bind-b')];
  const markers = [mem('m1'), mem('m2')];
  let id = ID_A; let t = T0;
  const store = B.createBindingStore({ records, markers, getKeyMaterial: () => KM, getInstallationId: () => id, now: () => t, history: [path.join(a, 'hist'), path.join(b, 'hist')], ...over });
  return { store, a, b, marks, setId: (x) => { id = x; }, setNow: (x) => { t = x; } };
}

test('حفظ العلاقة واسترجاعها: CREATED ثم read يطابق', () => {
  const m = mkStore(tmp()); const rec = mkRecord();
  const r = m.store.bind(rec, { reason: 'activation' });
  assert.equal(r.outcome, 'CREATED'); assert.equal(r.rev, 1);
  const b = m.store.read();
  assert.equal(b.installationId, ID_A); assert.equal(b.licenseId, rec.licenseId);
  assert.equal(b.firstActivatedAt, rec.activatedAt); assert.equal(b.bindRev, 1);
  assert.equal(b.recordSha256, crypto.createHash('sha256').update(R.serialize(rec), 'utf8').digest('hex'));
  assert.ok(fs.existsSync(path.join(m.a, 'license.bind')) && fs.existsSync(path.join(m.b, 'license.bind')));
});

test('إعادة الربط بنفس السجل = UNCHANGED بلا كتابة', () => {
  const m = mkStore(tmp()); const rec = mkRecord(); m.store.bind(rec);
  const before = sha(path.join(m.a, 'license.bind'));
  assert.equal(m.store.bind(rec).outcome, 'UNCHANGED');
  assert.equal(sha(path.join(m.a, 'license.bind')), before);
});

test('رفض سجل لتثبيت آخر: LICENSE_BINDING_MISMATCH ولا شيء يُكتب', () => {
  const m = mkStore(tmp());
  assert.throws(() => m.store.bind(mkRecord({ installationId: ID_B })), (e) => e.code === 'LICENSE_BINDING_MISMATCH');
  assert.equal(m.store.read(), null);
  assert.equal(fs.existsSync(path.join(m.a, 'license.bind')), false);
});

test('ربط قائم لتثبيت آخر لا يُستبدل (إعادة الربط = استرداد إداري لاحقاً)', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  m.setId(ID_B);
  assert.throws(() => m.store.bind(mkRecord({ installationId: ID_B })), (e) => e.code === 'LICENSE_BINDING_MISMATCH');
  m.setId(ID_A); assert.equal(m.store.read().installationId, ID_A);
});

test('firstActivatedAt ثابت: سجل بتاريخ تفعيل مختلف = LICENSE_BINDING_TAMPERED', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  const later = new Date(T0 + DAY).toISOString();
  const other = mkRecord({ activatedAt: later, validFrom: later, validUntil: new Date(T0 + 31 * DAY).toISOString() });
  assert.throws(() => m.store.bind(other), (e) => e.code === 'LICENSE_BINDING_TAMPERED');
  assert.equal(m.store.read().bindRev, 1);
});

test('تجديد: تتغير licenseId والبصمة وbindRev، ويبقى firstActivatedAt، والنسخة السابقة تُؤرشف', () => {
  const m = mkStore(tmp()); const rec = mkRecord(); m.store.bind(rec);
  const prev = fs.readFileSync(path.join(m.a, 'license.bind'), 'utf8');
  const renewed = mkRecord({ licenseId: 'LIC-RENEW-0002', validUntil: new Date(T0 + 60 * DAY).toISOString(), durationDays: 60 });
  m.setNow(T0 + 5 * DAY);
  const r = m.store.bind(renewed, { reason: 'renewal' });
  assert.equal(r.outcome, 'UPDATED'); assert.equal(r.rev, 2);
  const b = m.store.read();
  assert.equal(b.licenseId, 'LIC-RENEW-0002'); assert.equal(b.firstActivatedAt, rec.activatedAt); assert.equal(b.bindRev, 2);
  assert.equal(fs.readFileSync(path.join(m.a, 'hist', 'rev-1.bind'), 'utf8'), prev);
});

test('تلف نسخة: تُرمَّم من السليمة (RECOVERED) والعلاقة كما هي', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  fs.writeFileSync(path.join(m.a, 'license.bind'), 'garbage');
  const ins = m.store.inspect();
  assert.equal(ins.state, 'RECOVERED'); assert.equal(ins.binding.installationId, ID_A);
  assert.equal(m.store.inspect().state, 'OK');
});

test('حذف نسخة: تُعاد من الأخرى', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  fs.unlinkSync(path.join(m.b, 'license.bind'));
  assert.equal(m.store.inspect().state, 'RECOVERED');
  assert.ok(fs.existsSync(path.join(m.b, 'license.bind')));
});

test('تلف كل النسخ = LICENSE_BINDING_TAMPERED (فشل مغلق) وليس NONE', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  fs.writeFileSync(path.join(m.a, 'license.bind'), 'x'); fs.writeFileSync(path.join(m.b, 'license.bind'), 'y');
  assert.throws(() => m.store.read(), (e) => e.code === 'LICENSE_BINDING_TAMPERED');
});

test('حذف كل النسخ مع بقاء مرساة = LICENSE_BINDING_DELETED', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  fs.unlinkSync(path.join(m.a, 'license.bind')); fs.unlinkSync(path.join(m.b, 'license.bind'));
  assert.throws(() => m.store.read(), (e) => e.code === 'LICENSE_BINDING_DELETED');
});

test('استعادة نسخة أقدم = LICENSE_BINDING_ROLLBACK', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  const old = fs.readFileSync(path.join(m.a, 'license.bind'), 'utf8');
  m.store.bind(mkRecord({ licenseId: 'LIC-RENEW-0002', validUntil: new Date(T0 + 60 * DAY).toISOString(), durationDays: 60 }));
  fs.writeFileSync(path.join(m.a, 'license.bind'), old); fs.writeFileSync(path.join(m.b, 'license.bind'), old);
  assert.throws(() => m.store.read(), (e) => e.code === 'LICENSE_BINDING_ROLLBACK');
});

test('تعديل بايت في النسخة (تلاعب بالمحتوى المختوم) يُكتشف', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  for (const d of [m.a, m.b]) { const f = path.join(d, 'license.bind'); const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.ct = Buffer.from('AAAA' + Buffer.from(o.ct, 'base64').toString('latin1').slice(4), 'latin1').toString('base64'); fs.writeFileSync(f, JSON.stringify(o)); }
  assert.throws(() => m.store.read(), (e) => e.code === 'LICENSE_BINDING_TAMPERED');
});

test('فشل الحفظ لا يتلف الموجود: كتابة فاشلة في كل النسخ ← LICENSE_BINDING_UNWRITABLE والقديم سليم', () => {
  const root = tmp(); const m = mkStore(root); m.store.bind(mkRecord());
  const beforeA = sha(path.join(m.a, 'license.bind'));
  const failing = (s) => ({ ...s, write: () => { throw new Error('disk full'); } });
  const a = path.join(root, 'a'); const b = path.join(root, 'b');
  const bad = B.createBindingStore({ records: [failing(V.fileSlot(path.join(a, 'license.bind'), 'x')), failing(V.fileSlot(path.join(b, 'license.bind'), 'y'))],
    markers: [{ name: 'm', available: () => true, read: () => null, write: () => {} }], getKeyMaterial: () => KM, getInstallationId: () => ID_A, now: () => T0 });
  assert.throws(() => bad.bind(mkRecord({ licenseId: 'LIC-RENEW-0002', validUntil: new Date(T0 + 60 * DAY).toISOString(), durationDays: 60 })));
  assert.equal(sha(path.join(m.a, 'license.bind')), beforeA);
  assert.equal(m.store.read().licenseId, 'TRIAL-AB12CD34');
});

test('نجاح نسخة واحدة يكفي، والأخرى تُرمَّم لاحقاً', () => {
  const root = tmp(); const a = path.join(root, 'a'); const b = path.join(root, 'b'); const marks = new Map();
  const mem = (n) => ({ name: n, available: () => true, read: () => marks.get(n) ?? null, write: (t) => { marks.set(n, t); } });
  let failB = true;
  const slotB = V.fileSlot(path.join(b, 'license.bind'), 'bb'); const wb = slotB.write;
  slotB.write = (t) => { if (failB) throw new Error('locked'); return wb(t); };
  const st = B.createBindingStore({ records: [V.fileSlot(path.join(a, 'license.bind'), 'aa'), slotB], markers: [mem('m1')], getKeyMaterial: () => KM, getInstallationId: () => ID_A, now: () => T0 });
  assert.equal(st.bind(mkRecord()).outcome, 'CREATED');
  assert.equal(fs.existsSync(path.join(b, 'license.bind')), false);
  failB = false;
  assert.equal(st.inspect().state, 'RECOVERED');
  assert.ok(fs.existsSync(path.join(b, 'license.bind')));
});

test('لا مواضع متاحة: LICENSE_BINDING_UNWRITABLE', () => {
  const st = B.createBindingStore({ records: [{ name: 'r', available: () => false, read: () => null, write: () => {} }], markers: [{ name: 'm', available: () => true, read: () => null, write: () => {} }], getKeyMaterial: () => KM, getInstallationId: () => ID_A });
  assert.throws(() => st.bind(mkRecord()), (e) => e.code === 'LICENSE_BINDING_UNWRITABLE');
});

test('مفتاح غير متاح: LICENSE_KEY_UNAVAILABLE', () => {
  const m = mkStore(tmp(), { getKeyMaterial: () => 'short' });
  assert.throws(() => m.store.bind(mkRecord()), (e) => e.code === 'LICENSE_KEY_UNAVAILABLE');
});

test('مفتاح الربط منفصل عن مفتاح الخزنة (ملف الربط لا يُفكّ بمفتاح الخزنة)', () => {
  const m = mkStore(tmp()); m.store.bind(mkRecord());
  const env = JSON.parse(fs.readFileSync(path.join(m.a, 'license.bind'), 'utf8'));
  const vaultKey = Buffer.from(crypto.hkdfSync('sha256', KM, 'SCD-LICENSE-VAULT-v1', 'aes-256-gcm', 32));
  const d = crypto.createDecipheriv('aes-256-gcm', vaultKey, Buffer.from(env.iv, 'base64')); d.setAAD(Buffer.from(`SCD-LIC|1|${env.rev}|`, 'utf8')); d.setAuthTag(Buffer.from(env.tag, 'base64'));
  assert.throws(() => Buffer.concat([d.update(Buffer.from(env.ct, 'base64')), d.final()]));
});

test('بنية الحقول: ستة حقول + schema ولا حقول إضافية', () => {
  assert.deepEqual([...B.FIELDS], ['schema', 'installationId', 'licenseId', 'recordSha256', 'firstActivatedAt', 'bindRev', 'boundAt']);
  assert.throws(() => B.parseBinding(JSON.stringify({ schema: 1, extra: 1 })), (e) => e.code === 'LICENSE_BINDING_INVALID');
});

// ── تكامل حقيقي مع خدمة الترخيص ──
const fileSecure = (file) => ({ info: () => ({ available: true, backend: 'file' }),
  get: (k) => { try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return k in o ? o[k] : null; } catch { return null; } },
  set: (k, v) => { let o = {}; try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* جديد */ } o[k] = v; fs.writeFileSync(file, JSON.stringify(o)); } });
function svc(root, extra = {}) {
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  return createLicenseService({ userDataDir: ud, programDataDir: pd, secure: fileSecure(path.join(root, 'secure.json')), appVersion: '2.2.6', platform: 'linux',
    getMachineGuid: () => 'test-machine-guid-0001', now: () => T0, ...extra });
}

test('تكامل: التفعيل الأول يكتب سجل الربط تلقائياً بعد نجاح الخزنة', async () => {
  const root = tmp(); const s = svc(root);
  assert.equal(s.binding.read(), null);
  const out = await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  assert.equal(out.outcome, 'ACTIVATED');
  const rec = s.vault.read(); const b = s.binding.read();
  assert.equal(b.installationId, s.identity.getInstallationId()); assert.equal(b.licenseId, rec.licenseId); assert.equal(b.firstActivatedAt, rec.activatedAt);
  assert.ok(fs.existsSync(path.join(root, 'pd', 'license.bind')) && fs.existsSync(path.join(root, 'ud', 'license.bind')));
});

test('تكامل: التفعيل مرة ثانية لا يغيّر الربط ولا السجل', async () => {
  const root = tmp(); const s = svc(root);
  await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  const b1 = s.binding.read(); const dat = sha(path.join(root, 'pd', 'license.dat'));
  const again = await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  assert.equal(again.outcome, 'ALREADY_ACTIVATED');
  assert.deepEqual(s.binding.read(), b1); assert.equal(sha(path.join(root, 'pd', 'license.dat')), dat);
});

test('تكامل: فشل سجل الربط لا يوقف التفعيل ولا يتلف الخزنة', async () => {
  const root = tmp(); const logs = [];
  const dead = { records: [{ name: 'r', available: () => true, read: () => null, write: () => { throw new Error('boom'); } }], markers: [{ name: 'm', available: () => true, read: () => null, write: () => {} }] };
  const s = svc(root, { bindingSlots: dead, logger: { warn: (m) => logs.push(m), info() {}, error() {} } });
  const out = await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  assert.equal(out.outcome, 'ACTIVATED');
  assert.ok(s.vault.read()); assert.ok(logs.some((m) => /license-binding: LICENSE_BINDING_UNWRITABLE/.test(m)));
});

test('تكامل: بيانات الترخيص السابقة لا تتغير بسبب الربط (نفس license.dat قبل/بعد bind)', async () => {
  const root = tmp(); const s = svc(root);
  await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  const files = ['pd/license.dat', 'ud/license.dat', 'pd/license.mark'].map((f) => path.join(root, f));
  const before = files.map(sha);
  s.binding.bind(s.vault.read(), { reason: 'manual' });
  assert.deepEqual(files.map(sha), before);
});
