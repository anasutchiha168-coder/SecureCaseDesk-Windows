import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.2.5: حماية بيانات التفعيل — تعديل/حذف/تراجع/نسخ من جهاز آخر لا تمنح صلاحية جديدة، ولا مفتاح خاص في المشروع.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const V = require('../../electron/lib/license-vault.cjs');
const P = require('../../electron/lib/license-period.cjs');
const R = require('../../electron/lib/license-record.cjs');
const S = require('../../electron/lib/license-owner-signature.cjs');
const { createActivationManager, PHASE } = require('../../electron/lib/license-activation.cjs');

const DAY = 86400000;
const ID = 'scd1-0123456789abcdef0123456789abcdef';
const MATERIAL = 'machine-guid-AAAA-1111|' + ID;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

// بيئة: مجلدات حقيقية مؤقتة + مراسٍ في الذاكرة تحاكي DPAPI والسجل
function env(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-vault-'));
  const dirs = { pd: path.join(root, 'ProgramData', 'SecureCaseDesk'), ud: path.join(root, 'userData') };
  const mem = { secure: null, registry: null };
  const memSlot = (name) => ({ name, available: () => true, read: () => mem[name], write: (t) => { mem[name] = t; } });
  const files = { A: path.join(dirs.pd, 'license.dat'), B: path.join(dirs.ud, 'license.dat'), M: path.join(dirs.pd, 'license.mark') };
  const slots = () => ({
    records: [V.fileSlot(files.A, 'programdata'), V.fileSlot(files.B, 'userdata')],
    markers: [V.fileSlot(files.M, 'markfile'), memSlot('secure'), memSlot('registry')],
  });
  const open = (o = {}) => V.createVaultStore({ ...slots(), getKeyMaterial: () => o.material || MATERIAL, getExpectedInstallationId: () => ID, ...over, ...o });
  return { root, dirs, mem, files, open, slots };
}
const rec = (over = {}) => {
  const p = P.computePeriod(new Date(T0).toISOString(), 30);
  return R.createRecord({ installationId: ID, licenseId: 'TRIAL-0123ABCD', ownerName: 'أنس العبلاي', activatedAt: p.validFrom, validFrom: p.validFrom, validUntil: p.validUntil, durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...over });
};
const flip = (file) => { const b = fs.readFileSync(file); b[Math.floor(b.length / 2)] ^= 0x01; fs.writeFileSync(file, b); };
const mgr = (store, t = T0) => createActivationManager({
  store, getInstallationId: () => ID, now: () => t, validateActivation: async () => true,
  buildRecord: P.createRecordBuilder({ appVersion: '2.2.6' }),
});

test('الحفظ مغلَّف ومشفّر: لا اسم مالك ولا معرّف تثبيت ولا JSON سجل في الملف', () => {
  const e = env(); const s = e.open();
  assert.equal(s.createExclusive(rec()), true);
  for (const f of [e.files.A, e.files.B]) {
    const raw = fs.readFileSync(f, 'utf8');
    assert.ok(!raw.includes('العبلاي') && !raw.includes('installationId') && !raw.includes(ID) && !raw.includes('TRIAL-'), 'نص صريح في ' + f);
    assert.notEqual(code(() => R.parse(raw)), null, 'يجب ألا يُقرأ كسجل');
  }
  assert.deepEqual({ ...e.open().read() }, { ...rec() });
});

test('النسخ خارج مجلد التثبيت: مسار داخله يُرفض', () => {
  assert.equal(code(() => V.assertOutsideInstall('C:\\x\\app\\data'.replace(/\\/g, '/'), 'C:/x/app')), 'LICENSE_PATH_INSIDE_INSTALL');
  assert.equal(code(() => V.assertOutsideInstall('/opt/scd', '/opt/scd')), 'LICENSE_PATH_INSIDE_INSTALL');
  assert.equal(code(() => V.assertOutsideInstall('/var/data/scd', '/opt/scd')), null);
  assert.equal(code(() => V.createDefaultSlots({ userDataDir: '/opt/scd/ud', installDir: '/opt/scd' })), 'LICENSE_PATH_INSIDE_INSTALL');
  const d = V.createDefaultSlots({ userDataDir: '/home/u/ud', programDataDir: '/pd/SCD', installDir: '/opt/scd', platform: 'linux', secure: { info: () => ({ available: true }), get: () => null, set() {} } });
  assert.equal(d.records.length, 2); assert.ok(d.markers.length >= 2);
});

test('الدورة: إنشاء حصري، وعدم استبدال، واسترجاع بعد «إعادة التشغيل»', () => {
  const e = env(); const s = e.open();
  assert.equal(s.read(), null);
  assert.equal(s.createExclusive(rec()), true);
  assert.equal(s.createExclusive(rec({ licenseId: 'OTHER-1' })), false);
  const again = e.open().read();
  assert.equal(again.licenseId, 'TRIAL-0123ABCD');
  assert.equal(e.open().inspect().state, 'OK');
});

test('تعديل بايت في نسخة: يُكتشف ويُرمَّم من السليمة ولا يتغير الترخيص', () => {
  const e = env(); e.open().createExclusive(rec());
  const good = fs.readFileSync(e.files.B, 'utf8');
  flip(e.files.A);
  const i = e.open().inspect();
  assert.equal(i.state, 'RECOVERED');
  assert.ok(i.events.includes('tampered:programdata'));
  assert.equal(fs.readFileSync(e.files.A, 'utf8'), good);
  assert.equal(i.record.validUntil, rec().validUntil);
});

test('تعديل/تلف كل النسخ: LICENSE_TAMPERED (لا null) والمدير لا ينشئ تفعيلاً جديداً', async () => {
  for (const damage of [(f) => flip(f), (f) => fs.writeFileSync(f, ''), (f) => fs.writeFileSync(f, 'garbage'), (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 40)), (f) => fs.writeFileSync(f, '{"v":1}')]) {
    const e = env(); await mgr(e.open()).activate({ ownerName: 'أنس' });
    const before = fs.readFileSync(e.files.A, 'utf8');
    damage(e.files.A); damage(e.files.B);
    const s = e.open();
    assert.equal(code(() => s.read()), 'LICENSE_TAMPERED');
    const m = mgr(s, T0 + 100 * DAY);
    assert.equal(m.getStatus().phase, PHASE.UNREADABLE);
    assert.equal(m.getStatus().countdownStarted, false);
    assert.equal(await acode(m.activate({ ownerName: 'أنس' })), 'STORE_UNREADABLE');
    assert.notEqual(fs.readFileSync(e.files.A, 'utf8'), before);
  }
});

test('تعديل رقم المراجعة أو إضافة توقيع داخل الغلاف يفشل (AAD)', () => {
  const e = env(); e.open().createExclusive(rec());
  for (const f of [e.files.A, e.files.B]) { const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.rev = 9; fs.writeFileSync(f, JSON.stringify(o)); }
  assert.equal(code(() => e.open().read()), 'LICENSE_TAMPERED');
  const e2 = env(); e2.open().createExclusive(rec());
  for (const f of [e2.files.A, e2.files.B]) { const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.ownerSig = Buffer.alloc(64).toString('base64'); fs.writeFileSync(f, JSON.stringify(o)); }
  assert.ok(['LICENSE_TAMPERED', 'LICENSE_SIGNATURE_INVALID'].includes(code(() => e2.open().read())));
});

test('حذف نسخة واحدة: يُرمَّم؛ حذف كل النسخ مع بقاء مرساة: LICENSE_DELETED ولا فترة جديدة', async () => {
  const e = env(); await mgr(e.open()).activate({ ownerName: 'أنس' });
  fs.unlinkSync(e.files.B);
  const i = e.open().inspect(); assert.equal(i.state, 'RECOVERED'); assert.ok(fs.existsSync(e.files.B));
  fs.unlinkSync(e.files.A); fs.unlinkSync(e.files.B);
  const s = e.open();
  assert.equal(code(() => s.read()), 'LICENSE_DELETED');
  assert.equal(code(() => s.createExclusive(rec())), 'LICENSE_DELETED');
  const m = mgr(s, T0 + 60 * DAY);
  assert.equal(m.getStatus().phase, PHASE.UNREADABLE);
  assert.equal(await acode(m.activate({ ownerName: 'أنس' })), 'STORE_UNREADABLE');
  assert.ok(!fs.existsSync(e.files.A) && !fs.existsSync(e.files.B));
});

test('كل مرساة وحدها تكفي لكشف الحذف (ملف / DPAPI / سجل)', () => {
  for (const keep of ['M', 'secure', 'registry']) {
    const e = env(); e.open().createExclusive(rec());
    fs.unlinkSync(e.files.A); fs.unlinkSync(e.files.B);
    if (keep !== 'M') fs.unlinkSync(e.files.M);
    for (const n of ['secure', 'registry']) if (n !== keep) e.mem[n] = null;
    assert.equal(code(() => e.open().read()), 'LICENSE_DELETED', keep);
  }
});

test('حد معلن: حذف كل النسخ والمراسي الخمس معاً يبدو كتثبيت غير مُفعَّل (NONE)', () => {
  const e = env(); e.open().createExclusive(rec());
  fs.unlinkSync(e.files.A); fs.unlinkSync(e.files.B); fs.unlinkSync(e.files.M); e.mem.secure = null; e.mem.registry = null;
  assert.equal(e.open().read(), null);
});

test('التراجع: إعادة نسخة قديمة صالحة بعد تحديث ← LICENSE_ROLLBACK', () => {
  const e = env(); const s = e.open(); s.createExclusive(rec());
  const old = fs.readFileSync(e.files.A, 'utf8');
  assert.equal(s.replace(rec({ status: 'SUSPENDED' })).status, 'SUSPENDED');
  assert.equal(e.open().inspect().rev, 2);
  fs.writeFileSync(e.files.A, old); fs.writeFileSync(e.files.B, old);
  assert.equal(code(() => e.open().read()), 'LICENSE_ROLLBACK');
});

test('ملف مأخوذ من جهاز/تثبيت آخر (مفتاح مختلف) يُرفض', () => {
  const a = env(); a.open().createExclusive(rec());
  const b = env();
  fs.mkdirSync(b.dirs.pd, { recursive: true }); fs.mkdirSync(b.dirs.ud, { recursive: true });
  fs.copyFileSync(a.files.A, b.files.A); fs.copyFileSync(a.files.B, b.files.B);
  assert.equal(code(() => b.open({ material: 'machine-guid-BBBB-2222|' + ID }).read()), 'LICENSE_TAMPERED');
  assert.equal(code(() => a.open({ material: 'machine-guid-AAAA-1111|scd1-ffffffffffffffffffffffffffffffff' }).read()), 'LICENSE_TAMPERED');
});

test('سجل سليم لتثبيت آخر بنفس المفتاح: LICENSE_MISMATCH', () => {
  const e = env(); e.open().createExclusive(rec({ installationId: 'scd1-ffffffffffffffffffffffffffffffff' }));
  assert.equal(code(() => e.open().read()), 'LICENSE_MISMATCH');
});

test('بديل مُشفَّر صالح بنفس المراجعة لكن بمحتوى مختلف يُكشف بالمرساة', () => {
  const e = env(); e.open().createExclusive(rec());
  const e2 = env(); e2.open().createExclusive(rec({ licenseId: 'FORGED-1' })); // نفس المفتاح، rev=1، محتوى مختلف
  fs.copyFileSync(e2.files.A, e.files.A); fs.copyFileSync(e2.files.B, e.files.B);
  assert.equal(code(() => e.open().read()), 'LICENSE_TAMPERED');
});

test('replace: الحقول الثابتة والفترة محميتان، والتجديد صريح، والمراجعة تزيد', () => {
  const e = env(); const s = e.open(); s.createExclusive(rec());
  assert.equal(code(() => s.replace(rec({ activatedAt: '2027-02-01T00:00:00.000Z' }))), 'RECORD_IMMUTABLE_VIOLATION');
  assert.equal(code(() => s.replace(rec({ durationDays: 60, validUntil: '2027-02-08T08:00:00.000Z' }))), 'PERIOD_CHANGE_FORBIDDEN');
  assert.equal(code(() => s.replace(rec({}), { }) && null), null);
  assert.equal(s.replace(rec({ durationDays: 60, validUntil: '2027-02-08T08:00:00.000Z' }), { renewal: true }).durationDays, 60);
  assert.equal(e.open().inspect().rev, 3);
  assert.equal(code(() => e.open().replace(rec({ status: 'SUSPENDED' }))), 'PERIOD_CHANGE_FORBIDDEN'); // الفترة الآن 60 والمدخل 30
});

test('فشل كتابة نسخة لا يمنع الحفظ؛ فشل كل النسخ لا يكتب مرساة (لا قفل ذاتي)', () => {
  const e = env(); const sl = e.slots();
  const failing = { ...sl.records[1], write: () => { throw new Error('disk'); } };
  const s = V.createVaultStore({ records: [sl.records[0], failing], markers: sl.markers, getKeyMaterial: () => MATERIAL });
  assert.equal(s.createExclusive(rec()), true);
  const e2 = env(); const sl2 = e2.slots();
  const bad = (x) => ({ ...x, write: () => { throw new Error('disk'); } });
  const s2 = V.createVaultStore({ records: sl2.records.map(bad), markers: sl2.markers, getKeyMaterial: () => MATERIAL });
  assert.equal(code(() => s2.createExclusive(rec())), 'LICENSE_UNWRITABLE');
  assert.equal(e2.open().read(), null);
  assert.equal(fs.existsSync(e2.files.M), false);
});

test('فشل مغلق: لا مفتاح ولا مواضع متاحة ← خطأ لا null', () => {
  const e = env();
  assert.equal(code(() => e.open({ getKeyMaterial: () => { throw new Error('x'); } }).read()), 'LICENSE_KEY_UNAVAILABLE');
  assert.equal(code(() => e.open({ getKeyMaterial: () => 'short' }).read()), 'LICENSE_KEY_UNAVAILABLE');
  const dead = V.createVaultStore({ records: [{ name: 'x', available: () => false }], markers: e.slots().markers, getKeyMaterial: () => MATERIAL });
  assert.equal(code(() => dead.read()), 'LICENSE_UNWRITABLE');
});

test('توقيع المالك Ed25519: يُقبل الصحيح فقط، والمفتاح العام وحده في البرنامج', () => {
  const k1 = generateOwnerKeyPair(); const k2 = generateOwnerKeyPair();
  const keys = [{ kid: 'k1', publicKeyPem: k1.publicKeyPem }];
  const e = env(); const plain = R.serialize(rec());
  const good = S.signPlaintext(plain, k1.privateKeyPem);
  const bad = S.signPlaintext(plain, k2.privateKeyPem);
  const s = e.open({ ownerKeys: keys });
  assert.equal(code(() => s.createExclusive(rec(), { ownerSig: bad })), 'LICENSE_SIGNATURE_INVALID');
  assert.equal(e.open().read(), null);
  assert.equal(s.createExclusive(rec(), { ownerSig: good }), true);
  assert.equal(e.open({ ownerKeys: keys }).read().licenseId, 'TRIAL-0123ABCD');
  assert.equal(code(() => e.open({ ownerKeys: [] }).read()), 'LICENSE_SIGNATURE_INVALID'); // توقيع بلا مفتاح عام = رفض
  assert.equal(code(() => e.open({ ownerKeys: [{ kid: 'k2', publicKeyPem: k2.publicKeyPem }] }).read()), 'LICENSE_SIGNATURE_INVALID');
  assert.equal(S.verifyOwnerSignature(plain + ' ', good, keys), false);
  assert.equal(code(() => s.replace(rec({ status: 'SUSPENDED' }))), 'LICENSE_SIGNATURE_INVALID'); // تعديل موقَّع بلا توقيع جديد
  const next = R.serialize(rec({ status: 'SUSPENDED' }));
  assert.equal(s.replace(rec({ status: 'SUSPENDED' }), { ownerSig: S.signPlaintext(next, k1.privateKeyPem) }).status, 'SUSPENDED');
});

test('requireOwnerSignature: سجل التجربة المحلية غير الموقَّع يُرفض عندما يُشترط التوقيع', () => {
  const e = env(); const s = e.open({ requireOwnerSignature: true });
  assert.equal(code(() => s.createExclusive(rec())), 'LICENSE_SIGNATURE_INVALID');
  assert.equal(e.open().read(), null);
});

test('لا مفتاح خاص في المشروع: لا ماركر خاص داخل electron/ ولا scripts/ وملف المفاتيح العامة نظيف', () => {
  const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const hits = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) { if (n !== 'node_modules') walk(p); } else if (/\.(cjs|mjs|js|json|md|txt|pem|key)$/.test(n)) {
    const t = fs.readFileSync(p, 'utf8'); if (S.PRIVATE_MARKERS.some((re) => re.test(t))) hits.push(p); } } };
  walk(path.join(desktop, 'electron')); walk(path.join(desktop, 'scripts')); walk(path.join(desktop, 'build'));
  assert.deepEqual(hits, []);
  assert.deepEqual(S.loadPublicKeys().filter((k) => /PRIVATE/.test(k.publicKeyPem)), []);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scd-k-')), 'k.json');
  fs.writeFileSync(tmp, JSON.stringify({ keys: [{ kid: 'x', publicKeyPem: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' }] }));
  assert.equal(code(() => S.loadPublicKeys(tmp)), 'OWNER_KEYS_INVALID');
  assert.deepEqual(S.loadPublicKeys(path.join(os.tmpdir(), 'nope-' + Date.now() + '.json')), []);
});

test('أداة المالك ترفض حفظ المفتاح الخاص داخل المشروع', () => {
  assert.equal(code(() => S.assertOutsideProject('/proj/desktop/key.pem', '/proj')), 'OWNER_KEY_INSIDE_PROJECT');
  assert.equal(code(() => S.assertOutsideProject('/home/u/key.pem', '/proj')), null);
  const k = generateOwnerKeyPair();
  assert.match(k.privateKeyPem, /PRIVATE KEY/); assert.ok(!/PRIVATE/.test(k.publicKeyPem));
});

test('تكامل كامل مع المدير (3.2.1/3.2.4): تفعيل، إعادة تشغيل، وتواريخ ثابتة من الخزنة المشفّرة', async () => {
  const e = env();
  const out = await mgr(e.open()).activate({ ownerName: 'أنس العبلاي' });
  assert.equal(out.outcome, 'ACTIVATED');
  const first = e.open().read();
  for (const day of [1, 10, 29]) {
    const m = mgr(e.open(), T0 + day * DAY + 1000);
    const st = m.getStatus();
    assert.equal(st.phase, PHASE.ACTIVE);
    assert.equal(st.period.validUntil, first.validUntil);
    assert.equal(st.period.remainingDays, 30 - day);
    assert.equal((await m.activate({ ownerName: 'أنس العبلاي' })).outcome, 'ALREADY_ACTIVATED');
  }
  assert.equal(e.open().inspect().rev, 1);
  assert.equal(e.open().inspect().state, 'OK');
});
