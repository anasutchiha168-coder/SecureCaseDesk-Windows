// الجزء 3.7.3.3.3 — اختبارات نقل بيانات التفعيل القديمة إلى التخزين الدائم الجديد.
// وظائف حقيقية: خدمة الترخيص الفعلية تُفعَّل على قرص مؤقت (الخزنة القديمة الحقيقية)، ثم يُنقل منها إلى المتجر الحقيقي من 3.7.3.3.2.
// DPAPI فقط يُحاكى بحامٍ عكسي لأن الاختبار على Linux؛ DPAPI/icacls الفعليان على Windows يُختبران في 3.7.3.3.5.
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
const lib = (n) => require(path.join(here, '../../electron/lib', n));
const { createLicenseService } = lib('license-service.cjs');
const S = lib('license-storage.cjs');
const M = lib('license-migration.cjs');
const R = lib('license-record.cjs');

const T0 = Date.parse('2026-12-10T08:00:00.000Z');
const DAY = 86400000;
const fakeProtector = { protect: (t) => 'P:' + Buffer.from(t, 'utf8').toString('base64'), unprotect: (b) => { if (!b.startsWith('P:')) throw new Error('bad'); return Buffer.from(b.slice(2), 'base64').toString('utf8'); } };
const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-mig-'));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const gens = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.gen')).sort() : []);
const tmps = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.tmp')) : []);

// بيئة كاملة: خزنة قديمة حقيقية (ud + pd) + متجر جديد (store). secure يبقى بين "إعادة التشغيل".
function env() {
  const root = mkTmp(); const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); const sd = path.join(root, 'store');
  fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  const docs = path.join(ud, 'documents'); fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(docs, 'cases.db'), 'DB-BYTES'); fs.writeFileSync(path.join(docs, 'att1.pdf'), 'ATTACHMENT');
  const mem = {};
  const secure = { info: () => ({ available: true, backend: 'test' }), get: (k) => (k in mem ? mem[k] : null), set: (k, v) => { mem[k] = v; } };
  let t = T0;
  const svc = () => createLicenseService({ userDataDir: ud, programDataDir: pd, secure, platform: 'linux', appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-3733-AAAAAAAA', ownerKeys: () => [] });
  const store = (extra = {}) => S.createProtectedStore({ dir: sd, name: M.STORE_NAME, protector: fakeProtector, verify: M.verifyPayloadText, ...extra });
  const mig = (s, st, extra = {}) => M.createLicenseMigration({ vault: s.vault, store: st, getInstallationId: () => s.identity.getInstallationId(), now: () => t, ...extra });
  return { root, ud, pd, sd, docs, svc, store, mig, advance: (d) => { t += d * DAY; } };
}
async function activated() {
  const e = env(); const s = e.svc();
  const r = await s.gate.activate({ ownerName: 'أنس', confirmed: true });
  assert.ok(r && r.outcome, 'التفعيل الأول يجب أن ينجح');
  return { ...e, s, legacy: s.vault.read() };
}
const legacyFiles = (e) => ['pd/license.dat', 'ud/license.dat', 'pd/license.mark'].map((f) => path.join(e.root, f));
const snap = (e) => Object.fromEntries(legacyFiles(e).filter((f) => fs.existsSync(f)).map((f) => [f, sha(f)]));
const docsSnap = (e) => Object.fromEntries(fs.readdirSync(e.docs).map((f) => [f, sha(path.join(e.docs, f))]));

test('نقل حقيقي: كل حقول السجل تنتقل كما هي (activatedAt، validUntil، licenseId، installationId...)', async () => {
  const e = await activated(); const r = e.mig(e.s, e.store()).migrate();
  assert.equal(r.ok, true); assert.equal(r.status, 'MIGRATED'); assert.equal(r.wrote, true); assert.equal(r.generation, 1);
  const got = e.mig(e.s, e.store()).readTarget();
  assert.equal(got.kind, 'OK');
  for (const k of R.FIELDS) assert.equal(got.payload.record[k], e.legacy[k], `الحقل ${k}`);
  assert.equal(r.preserved.activatedAt, e.legacy.activatedAt); assert.equal(r.preserved.validUntil, e.legacy.validUntil);
  assert.equal(Date.parse(e.legacy.validUntil) - Date.parse(e.legacy.activatedAt), 30 * DAY); // ثلاثون يوماً أصلية
});
test('الملف الجديد محمي: لا يظهر فيه معرّف الترخيص ولا اسم المالك كنص عادي', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  const raw = fs.readFileSync(path.join(e.sd, gens(e.sd)[0]), 'utf8');
  assert.ok(!raw.includes(e.legacy.licenseId)); assert.ok(!raw.includes(e.legacy.installationId)); assert.ok(!raw.includes('أنس'));
});
test('المصدر القديم لا يُعدَّل: بصمة كل ملفات الخزنة القديمة مطابقة قبل/بعد', async () => {
  const e = await activated(); const before = snap(e); assert.ok(Object.keys(before).length >= 3);
  const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, true);
  assert.deepEqual(snap(e), before); assert.ok(fs.existsSync(path.join(e.pd, 'license.dat')));
});
test('قاعدة البيانات والمرفقات لا تتأثر', async () => {
  const e = await activated(); const before = docsSnap(e);
  e.mig(e.s, e.store()).migrate(); e.mig(e.s, e.store()).migrate();
  assert.deepEqual(docsSnap(e), before);
});
test('تكرار النقل آمن: ALREADY_MIGRATED بلا جيل جديد ولا تغيير في الملفات', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  const g = gens(e.sd); const h = sha(path.join(e.sd, g[0]));
  for (let i = 0; i < 3; i++) { const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, true); assert.equal(r.status, 'ALREADY_MIGRATED'); assert.equal(r.wrote, false); }
  assert.deepEqual(gens(e.sd), g); assert.equal(sha(path.join(e.sd, g[0])), h);
});
test('إعادة تشغيل البرنامج: خدمة ومتجر جديدان يقرآن السجل المنقول نفسه', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  e.advance(2); const s2 = e.svc(); const m2 = e.mig(s2, e.store());
  assert.equal(m2.verify().ok, true); assert.equal(m2.readTarget().payload.record.activatedAt, e.legacy.activatedAt);
  assert.equal(m2.migrate().status, 'ALREADY_MIGRATED');
});
test('لا بيانات قديمة (تثبيت لم يُفعَّل): NO_LEGACY_DATA ولا ينشئ شيئاً ولا يُفعّل', () => {
  const e = env(); const s = e.svc(); const r = e.mig(s, e.store()).migrate();
  assert.equal(r.ok, true); assert.equal(r.status, 'NO_LEGACY_DATA'); assert.equal(r.wrote, false);
  assert.equal(fs.existsSync(e.sd), false); assert.equal(s.vault.inspect().state, 'NONE');
});
test('الخزنة القديمة تالفة: LEGACY_UNREADABLE، لا كتابة، والملف التالف يبقى كما هو', async () => {
  const e = await activated();
  for (const f of [path.join(e.pd, 'license.dat'), path.join(e.ud, 'license.dat')]) fs.writeFileSync(f, '{"v":1,"rev":1,"iv":"AA","tag":"AA","ct":"AA"}');
  const before = snap(e); const s2 = e.svc(); const r = e.mig(s2, e.store()).migrate();
  assert.equal(r.ok, false); assert.equal(r.status, 'LEGACY_UNREADABLE'); assert.equal(r.code, 'LICENSE_TAMPERED'); assert.equal(r.wrote, false);
  assert.equal(fs.existsSync(e.sd), false); assert.deepEqual(snap(e), before);
});
test('السجلات القديمة محذوفة مع بقاء المراسي: يُرفض (LICENSE_DELETED) ولا يُعتبر تفعيلاً جديداً', async () => {
  const e = await activated();
  fs.unlinkSync(path.join(e.pd, 'license.dat')); fs.unlinkSync(path.join(e.ud, 'license.dat'));
  const r = e.mig(e.svc(), e.store()).migrate();
  assert.equal(r.ok, false); assert.equal(r.code, 'LICENSE_DELETED'); assert.equal(r.wrote, false); assert.equal(gens(e.sd).length, 0);
});
test('فشل الكتابة في التخزين الجديد: WRITE_FAILED، القديم سليم، فترة الثلاثين يوماً لا تُعاد، لا ملفات يتيمة', async () => {
  const e = await activated(); const before = snap(e);
  const io = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
  const bad = e.store({ fsImpl: { ...fs, linkSync: io, renameSync: io } });
  e.advance(10);
  const r = e.mig(e.s, bad).migrate();
  assert.equal(r.ok, false); assert.equal(r.status, 'WRITE_FAILED'); assert.equal(r.code, 'STORAGE_WRITE_FAILED'); assert.equal(r.wrote, false);
  assert.deepEqual(snap(e), before); assert.equal(gens(e.sd).length, 0); assert.deepEqual(tmps(e.sd), []);
  const again = e.svc().vault.read(); assert.equal(again.activatedAt, e.legacy.activatedAt); assert.equal(again.validUntil, e.legacy.validUntil);
  // وبعد زوال العطل ينجح النقل ويحفظ التواريخ الأصلية لا تواريخ اليوم
  const ok = e.mig(e.svc(), e.store()).migrate(); assert.equal(ok.status, 'MIGRATED'); assert.equal(ok.preserved.activatedAt, e.legacy.activatedAt);
});
test('فشل الحماية (DPAPI) أثناء الحفظ: WRITE_FAILED بلا أثر', async () => {
  const e = await activated();
  const st = e.store({ protector: { protect: () => { throw new Error('dpapi'); }, unprotect: fakeProtector.unprotect } });
  const r = e.mig(e.s, st).migrate(); assert.equal(r.ok, false); assert.equal(r.code, 'STORAGE_PROTECT_FAILED'); assert.equal(gens(e.sd).length, 0);
});
test('التخزين الجديد تالف بالكامل: TARGET_UNREADABLE ولا كتابة فوقه (فشل مغلق)', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  for (const f of gens(e.sd)) fs.writeFileSync(path.join(e.sd, f), 'xx');
  const before = gens(e.sd).map((f) => sha(path.join(e.sd, f)));
  const r = e.mig(e.s, e.store()).migrate();
  assert.equal(r.ok, false); assert.equal(r.status, 'TARGET_UNREADABLE'); assert.equal(r.wrote, false);
  assert.deepEqual(gens(e.sd).map((f) => sha(path.join(e.sd, f))), before);
});
test('أحدث جيل تالف وفيه جيل أقدم سليم: يُستعمل الأقدم ولا يُحذف التالف', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  e.store().write(M.buildPayload({ record: e.legacy, legacyRev: 1, ownerSig: null, migratedAt: new Date(T0).toISOString() })); // جيل 2 مطابق
  const g = gens(e.sd); fs.writeFileSync(path.join(e.sd, g[g.length - 1]), '{"v":1,garbage');
  const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, true); assert.equal(r.status, 'ALREADY_MIGRATED');
  assert.equal(gens(e.sd).length, g.length);
});
test('تجديد في الخزنة القديمة بعد النقل: REFRESHED بجيل جديد، الجيل الأول لا يتغير، وactivatedAt ثابت', async () => {
  const e = await activated(); e.mig(e.s, e.store()).migrate();
  const g1 = path.join(e.sd, gens(e.sd)[0]); const h1 = sha(g1);
  const until = new Date(Date.parse(e.legacy.validUntil) + 30 * DAY).toISOString();
  const next = R.createRecord({ ...e.legacy, validUntil: until, durationDays: 60 });
  e.s.vault.replace(next, { renewal: true });
  assert.equal(e.mig(e.s, e.store()).verify().ok, false); // الجديد متأخر عن القديم قبل التحديث
  const r = e.mig(e.svc(), e.store()).migrate();
  assert.equal(r.ok, true); assert.equal(r.status, 'REFRESHED'); assert.equal(r.generation, 2);
  assert.equal(r.preserved.validUntil, until); assert.equal(r.preserved.activatedAt, e.legacy.activatedAt);
  assert.equal(sha(g1), h1); assert.equal(e.mig(e.svc(), e.store()).verify().ok, true);
});
test('الخزنة القديمة أقدم من المنقول: LEGACY_OLDER ولا تراجع', async () => {
  const e = await activated();
  e.store().write(M.buildPayload({ record: e.legacy, legacyRev: 99, ownerSig: null, migratedAt: new Date(T0).toISOString() }));
  const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, false); assert.equal(r.status, 'LEGACY_OLDER'); assert.equal(r.code, 'LICENSE_ROLLBACK'); assert.equal(gens(e.sd).length, 1);
});
test('تعارض الحقول الثابتة (activatedAt مختلف في المنقول): CONFLICT_IMMUTABLE ولا كتابة', async () => {
  const e = await activated();
  const other = R.createRecord({ ...e.legacy, activatedAt: new Date(T0 + 5 * DAY).toISOString(), validFrom: new Date(T0 + 5 * DAY).toISOString(), validUntil: new Date(T0 + 35 * DAY).toISOString() });
  e.store().write(M.buildPayload({ record: other, legacyRev: 1, ownerSig: null, migratedAt: new Date(T0).toISOString() }));
  const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, false); assert.equal(r.status, 'CONFLICT_IMMUTABLE'); assert.equal(r.field, 'activatedAt'); assert.equal(gens(e.sd).length, 1);
});
test('المراجعة نفسها ببصمة مختلفة: CONFLICT ولا كتابة', async () => {
  const e = await activated();
  const other = R.createRecord({ ...e.legacy, ownerName: 'اسم آخر' });
  e.store().write(M.buildPayload({ record: other, legacyRev: 1, ownerSig: null, migratedAt: new Date(T0).toISOString() }));
  const r = e.mig(e.s, e.store()).migrate(); assert.equal(r.ok, false); assert.equal(r.status, 'CONFLICT'); assert.equal(gens(e.sd).length, 1);
});
test('معرّف التثبيت الحالي لا يطابق القديم: LEGACY_MISMATCH ولا كتابة', async () => {
  const e = await activated();
  const r = e.mig(e.s, e.store(), { getInstallationId: () => 'SCD-OTHER-INSTALL' }).migrate();
  assert.equal(r.ok, false); assert.equal(r.status, 'LEGACY_MISMATCH'); assert.equal(gens(e.sd).length, 0);
});
test('plan() قراءة فقط: لا يكتب شيئاً ويصف ما سيحدث', async () => {
  const e = await activated(); const p = e.mig(e.s, e.store()).plan();
  assert.equal(p.ok, true); assert.equal(p.action, 'WRITE'); assert.equal(fs.existsSync(e.sd), false);
});
test('migrate لا يرمي أبداً حتى لو انفجرت الخزنة أو المتجر بأخطاء غير متوقعة', () => {
  const boom = () => { throw new Error('boom'); };
  const a = M.createLicenseMigration({ vault: { inspect: boom }, store: { read: boom, write: boom }, getInstallationId: boom }).migrate();
  assert.equal(a.ok, false); assert.equal(a.wrote, false);
  const rec1 = { state: 'OK', rev: 1, record: { installationId: 'x' }, ownerSig: null };
  const b = M.createLicenseMigration({ vault: { inspect: () => rec1 }, store: { read: boom, write: boom }, getInstallationId: () => 'x' }).migrate();
  assert.equal(b.ok, false); assert.equal(b.wrote, false);
});
test('الحمولة: ownerSig يُحفظ كما هو، وأي تعديل في السجل أو البصمة يجعلها غير صالحة', async () => {
  const e = await activated();
  const txt = M.buildPayload({ record: e.legacy, legacyRev: 3, ownerSig: 'QUJD', migratedAt: new Date(T0).toISOString() });
  const p = M.parsePayload(txt); assert.equal(p.ownerSig, 'QUJD'); assert.equal(p.legacyRev, 3);
  const o = JSON.parse(txt); o.record = o.record.replace(e.legacy.licenseId, 'TRIAL-HACKED'); assert.equal(M.parsePayload(JSON.stringify(o)), null);
  const o2 = JSON.parse(txt); o2.legacyHash = '0'.repeat(64); assert.equal(M.parsePayload(JSON.stringify(o2)), null);
  assert.equal(M.parsePayload('garbage'), null);
});
test('مكان التخزين الجديد داخل مجلد التثبيت مرفوض', () => {
  const d = mkTmp(); assert.throws(() => M.createMigrationStore({ dir: path.join(d, 'app', 'store'), installDir: path.join(d, 'app'), platform: 'linux' }), (x) => x.code === 'STORAGE_PATH_INSIDE_INSTALL');
  assert.equal(M.defaultStoreDir('/pd', '/ud'), path.join('/pd', 'license-store')); assert.equal(M.defaultStoreDir(null, '/ud'), path.join('/ud', 'license-store'));
});
test('حارس ثابت: وحدة النقل لا تحتوي أي حذف أو كتابة مباشرة على القرص', () => {
  const src = fs.readFileSync(path.join(here, '../../electron/lib/license-migration.cjs'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const bad of ['unlink', 'rmSync', 'rmdir', 'writeFileSync', 'renameSync', 'appendFile', 'truncate']) assert.ok(!src.includes(bad), `يجب ألا تحتوي الوحدة ${bad}`);
  assert.ok(!/require\(['"]node:fs['"]\)/.test(src));
});
