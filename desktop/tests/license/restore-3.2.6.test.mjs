import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.2.6: استعادة حالة التفعيل + الاسترداد الإداري — لا فترة جديدة، لا فقدان لبيانات النظام، ولا قبول لحزمة غير موقَّعة.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const V = require('../../electron/lib/license-vault.cjs');
const P = require('../../electron/lib/license-period.cjs');
const R = require('../../electron/lib/license-record.cjs');
const S = require('../../electron/lib/license-owner-signature.cjs');
const RS = require('../../electron/lib/license-restore.cjs');
const { createActivationManager, PHASE } = require('../../electron/lib/license-activation.cjs');

const DAY = 86400000;
const ID = 'scd1-0123456789abcdef0123456789abcdef';
const MATERIAL = 'machine-guid-AAAA-1111|' + ID;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];

function env(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-restore-'));
  const dirs = { pd: path.join(root, 'ProgramData', 'SecureCaseDesk'), ud: path.join(root, 'userData') };
  const mem = { secure: null, registry: null };
  const memSlot = (name) => ({ name, available: () => true, read: () => mem[name], write: (t) => { mem[name] = t; } });
  const files = { A: path.join(dirs.pd, 'license.dat'), B: path.join(dirs.ud, 'license.dat'), M: path.join(dirs.pd, 'license.mark') };
  const store = (o = {}) => V.createVaultStore({
    records: [V.fileSlot(files.A, 'programdata'), V.fileSlot(files.B, 'userdata')],
    markers: [V.fileSlot(files.M, 'markfile'), memSlot('secure'), memSlot('registry')],
    getKeyMaterial: () => o.material || MATERIAL, getExpectedInstallationId: () => ID, ownerKeys: KEYS, ...o,
  });
  let t = T0;
  const clock = { set: (v) => { t = v; }, now: () => t };
  const manager = (o = {}) => RS.createRestoreManager({ store: o.store || store(), getInstallationId: () => ID, dir: dirs.ud, ownerKeys: KEYS, getKeyMaterial: () => MATERIAL, now: clock.now, ...o });
  const act = (st = store()) => createActivationManager({ store: st, getInstallationId: () => ID, now: clock.now, validateActivation: async () => true, buildRecord: P.createRecordBuilder({ appVersion: '2.2.6' }) });
  // بيانات «النظام» (قاعدة القضايا) يجب ألا تتغير أبداً
  const db = path.join(root, 'userData', 'cases.db'); fs.mkdirSync(dirs.ud, { recursive: true }); fs.writeFileSync(db, 'CASES+DETAINEES+MEMOS ' + 'x'.repeat(500));
  return { root, dirs, mem, files, store, manager, act, clock, db, dbHash: sha(db) };
}
const wreck = (e) => { for (const f of [e.files.A, e.files.B]) fs.writeFileSync(f, 'garbage'); };
const rec = (over = {}) => {
  const p = P.computePeriod(new Date(T0).toISOString(), 30);
  return R.createRecord({ installationId: ID, licenseId: 'TRIAL-0123ABCD', ownerName: 'أنس العبلاي', activatedAt: p.validFrom, validFrom: p.validFrom, validUntil: p.validUntil, durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...over });
};
function pkgFor(request, over = {}, key = K1.privateKeyPem) {
  const recordText = R.serialize(over.record || rec());
  return RS.signRecoveryPackage({
    installationId: over.installationId || request.installationId, nonce: over.nonce || request.nonce, issuedAt: new Date(T0 + DAY).toISOString(),
    record: recordText, recordSig: over.noRecordSig ? null : S.signPlaintext(recordText, K1.privateKeyPem),
  }, key);
}
async function activated() { const e = env(); await e.act().activate({ ownerName: 'أنس العبلاي' }); return e; }

test('إعادة التشغيل عدة مرات: التفعيل والصلاحية كما هما، لا كتابة، ولا إعادة بدء للثلاثين يوماً', async () => {
  const e = await activated();
  const snap = () => [e.files.A, e.files.B, e.files.M].map(sha).join('|');
  const before = snap();
  let first = null;
  for (let day = 0; day < 6; day++) {
    e.clock.set(T0 + day * 5 * DAY + 123456);
    const r = e.manager().restore(); // «تشغيل» جديد بمدير جديد كل مرة
    assert.equal(r.state, 'RESTORED'); assert.equal(r.canActivate, false);
    assert.equal(r.activatedAt, new Date(T0).toISOString());
    first = first || r.rev; assert.equal(r.rev, first);
    const st = e.act().getStatus();
    assert.equal(st.phase, PHASE.ACTIVE); assert.equal(st.period.validUntil, new Date(T0 + 30 * DAY).toISOString());
    assert.equal(st.period.remainingDays, Math.ceil((30 * DAY - (day * 5 * DAY + 123456)) / DAY) > 0 ? Math.ceil((30 * DAY - (day * 5 * DAY + 123456)) / DAY) : 0);
  }
  assert.equal(snap(), before, 'ملفات الترخيص لم تُكتب');
  assert.equal(sha(e.db), e.dbHash);
});

test('تثبيت لم يُفعَّل: NOT_ACTIVATED وcanActivate=true ولا كتابة ولا عدّاد', () => {
  const e = env(); const r = e.manager().restore();
  assert.equal(r.state, 'NOT_ACTIVATED'); assert.equal(r.canActivate, true); assert.equal(r.record, null);
  assert.ok(!fs.existsSync(e.files.A) && !fs.existsSync(e.files.B) && !fs.existsSync(e.files.M));
  assert.equal(e.act().getStatus().countdownStarted, false);
});

test('تلف/حذف جزئي: يُرمَّم تلقائياً مع بقاء تاريخ التفعيل الأصلي (RESTORED_REPAIRED)', async () => {
  const e = await activated(); const good = fs.readFileSync(e.files.B, 'utf8');
  fs.writeFileSync(e.files.A, 'garbage'); fs.unlinkSync(e.files.M); e.mem.registry = null;
  e.clock.set(T0 + 3 * DAY);
  const r = e.manager().restore();
  assert.equal(r.state, 'RESTORED_REPAIRED'); assert.equal(r.activatedAt, new Date(T0).toISOString());
  assert.ok(r.events.length >= 3); assert.equal(fs.readFileSync(e.files.A, 'utf8'), good);
  assert.equal(e.manager().restore().state, 'RESTORED'); // الثانية سليمة بلا ترميم
  assert.ok(fs.readFileSync(path.join(e.dirs.ud, RS.FILES.audit), 'utf8').includes('auto-repair'));
});

test('تلف كل النسخ: RECOVERY_REQUIRED ولا تفعيل جديد ولا فترة مجانية', async () => {
  const e = await activated(); wreck(e); e.clock.set(T0 + 50 * DAY);
  const m = e.manager(); const r = m.restore();
  assert.equal(r.state, 'RECOVERY_REQUIRED'); assert.equal(r.code, 'LICENSE_TAMPERED'); assert.equal(r.canActivate, false); assert.equal(r.recoveryRequired, true);
  const a = e.act(); assert.equal(a.getStatus().phase, PHASE.UNREADABLE);
  assert.equal(await acode(a.activate({ ownerName: 'أنس' })), 'STORE_UNREADABLE');
  assert.equal(sha(e.db), e.dbHash);
});

test('حذف ملفات السجل مع بقاء المراسي: RECOVERY_REQUIRED/LICENSE_DELETED وليس تثبيتاً جديداً', async () => {
  const e = await activated(); fs.unlinkSync(e.files.A); fs.unlinkSync(e.files.B); e.clock.set(T0 + 45 * DAY);
  const r = e.manager().restore();
  assert.equal(r.state, 'RECOVERY_REQUIRED'); assert.equal(r.code, 'LICENSE_DELETED'); assert.equal(r.canActivate, false);
  assert.equal(await acode(e.act().activate({ ownerName: 'أنس' })), 'STORE_UNREADABLE');
  assert.ok(!fs.existsSync(e.files.A));
});

test('أخطاء البيئة (مفتاح غير متاح) ليست استرداداً: STORE_ERROR ولا طلب استرداد ولا تفعيل', async () => {
  const e = await activated();
  const m = e.manager({ store: e.store({ getKeyMaterial: () => { throw new Error('x'); } }) });
  const r = m.restore();
  assert.equal(r.state, 'STORE_ERROR'); assert.equal(r.code, 'LICENSE_KEY_UNAVAILABLE'); assert.equal(r.recoveryRequired, false); assert.equal(r.canActivate, false);
  assert.equal(code(() => m.createRecoveryRequest()), 'RECOVERY_NOT_NEEDED');
});

test('طلب الاسترداد: مرفوض لترخيص سليم/غير مفعّل، ومتكرر الاستدعاء يعيد نفس الـ nonce ويُرفق آخر حالة معروفة', async () => {
  const e0 = env(); assert.equal(code(() => e0.manager().createRecoveryRequest()), 'RECOVERY_NOT_NEEDED');
  const e = await activated(); e.manager().restore(); // يحفظ التلميح
  assert.equal(code(() => e.manager().createRecoveryRequest()), 'RECOVERY_NOT_NEEDED');
  wreck(e);
  const a = e.manager().createRecoveryRequest(); const b = e.manager().createRecoveryRequest();
  assert.equal(a.request.nonce, b.request.nonce); assert.equal(a.request.installationId, ID); assert.equal(a.request.reason, 'LICENSE_TAMPERED');
  assert.equal(a.request.lastKnown.activatedAt, new Date(T0).toISOString());
  assert.equal(JSON.parse(a.text).kind, RS.REQ_KIND);
});

test('الاسترداد الكامل: السجل الأصلي بتواريخه الأصلية، حجر النسخ التالفة، تدقيق، استهلاك الطلب، ولا مساس بقاعدة البيانات', async () => {
  const e = await activated(); e.manager().restore(); wreck(e);
  const topBefore = Math.max(...[e.mem.secure, e.mem.registry].map((t) => JSON.parse(t).rev));
  const m = e.manager(); const { request } = m.createRecoveryRequest();
  e.clock.set(T0 + 12 * DAY);
  const out = m.applyRecoveryPackage(pkgFor(request));
  assert.equal(out.outcome, 'RECOVERED'); assert.equal(out.previous, 'LICENSE_TAMPERED');
  const s = out.state; assert.equal(s.state, 'RESTORED'); assert.equal(s.activatedAt, new Date(T0).toISOString()); assert.ok(s.rev > topBefore);
  const st = e.act().getStatus(); assert.equal(st.phase, PHASE.ACTIVE); assert.equal(st.period.remainingDays, 18); assert.equal(st.period.usable, true);
  assert.equal(await e.act().activate({ ownerName: 'x' }).then((r) => r.outcome), 'ALREADY_ACTIVATED');
  const qd = path.join(e.dirs.ud, RS.FILES.quarantine); const [d] = fs.readdirSync(qd);
  assert.ok(fs.readdirSync(path.join(qd, d)).includes('programdata.txt')); assert.equal(fs.readFileSync(path.join(qd, d, 'programdata.txt'), 'utf8'), 'garbage');
  assert.ok(!fs.existsSync(path.join(e.dirs.ud, RS.FILES.pending)));
  assert.ok(fs.readFileSync(path.join(e.dirs.ud, RS.FILES.audit), 'utf8').includes('"recovered"'));
  assert.equal(sha(e.db), e.dbHash);
  assert.equal(e.manager().restore().state, 'RESTORED'); // بعد «إعادة التشغيل»
});

test('الاسترداد بعد حذف السجل مع بقاء مراسٍ، وبعد انتهاء الفترة: يبقى منتهياً (لا فترة جديدة)', async () => {
  const e = await activated(); fs.unlinkSync(e.files.A); fs.unlinkSync(e.files.B);
  e.clock.set(T0 + 45 * DAY);
  const m = e.manager(); const { request } = m.createRecoveryRequest();
  assert.equal(m.applyRecoveryPackage(pkgFor(request)).state.state, 'RESTORED');
  const st = e.act().getStatus(); assert.equal(st.period.state, 'EXPIRED'); assert.equal(st.period.usable, false); assert.equal(st.period.remainingDays, 0);
  assert.equal(st.activatedAt, new Date(T0).toISOString());
});

test('رفض الحزم: توقيع مفتاح آخر، محتوى معدَّل، nonce مختلف، تثبيت آخر، بلا طلب معلَّق، وبنية فاسدة — والحالة لا تتغير', async () => {
  const e = await activated(); wreck(e);
  const m = e.manager(); const { request } = m.createRecoveryRequest();
  const filesBefore = [e.files.A, e.files.B].map(sha).join();
  const good = JSON.parse(pkgFor(request));
  const tamper = (f) => { const o = { ...good }; f(o); return JSON.stringify(o); };
  const other = R.serialize(rec({ licenseId: 'FORGED-9' }));
  const cases = [
    [pkgFor(request, {}, K2.privateKeyPem), 'RECOVERY_SIGNATURE_INVALID'],
    [tamper((o) => { o.record = other; }), 'RECOVERY_SIGNATURE_INVALID'],
    [tamper((o) => { o.issuedAt = new Date(T0 + 9 * DAY).toISOString(); }), 'RECOVERY_SIGNATURE_INVALID'],
    [tamper((o) => { delete o.recordSig; }), 'RECOVERY_SIGNATURE_INVALID'],
    [pkgFor(request, { nonce: 'a'.repeat(32) }), 'RECOVERY_REQUEST_MISMATCH'],
    [pkgFor(request, { installationId: 'scd1-ffffffffffffffffffffffffffffffff' }), 'RECOVERY_REQUEST_MISMATCH'],
    ['{"v":1}', 'RECOVERY_PACKAGE_INVALID'], ['not json', 'RECOVERY_PACKAGE_INVALID'], ['', 'RECOVERY_PACKAGE_INVALID'], ['x'.repeat(20000), 'RECOVERY_PACKAGE_INVALID'],
  ];
  for (const [text, want] of cases) assert.equal(code(() => m.applyRecoveryPackage(text)), want, want);
  // سجل في الحزمة لتثبيت آخر (موقَّع صحيحاً) ← مرفوض
  assert.equal(code(() => m.applyRecoveryPackage(pkgFor(request, { record: rec({ installationId: 'scd1-ffffffffffffffffffffffffffffffff' }) }))), 'RECOVERY_RECORD_MISMATCH');
  // تواريخ لا تطابق معادلة 3.2.4 ولو كانت موقَّعة
  const bad = R.createRecord({ ...rec(), validUntil: new Date(T0 + 90 * DAY).toISOString() });
  assert.equal(code(() => m.applyRecoveryPackage(pkgFor(request, { record: bad }))), 'PERIOD_TAMPERED');
  assert.equal([e.files.A, e.files.B].map(sha).join(), filesBefore);
  assert.equal(m.restore().state, 'RECOVERY_REQUIRED');
  // بلا طلب معلَّق
  fs.unlinkSync(path.join(e.dirs.ud, RS.FILES.pending));
  assert.equal(code(() => m.applyRecoveryPackage(JSON.stringify(good))), 'RECOVERY_REQUEST_MISMATCH');
  assert.equal(sha(e.db), e.dbHash);
});

test('الحزمة لا تُقبل لترخيص سليم أو غير مفعَّل (RECOVERY_NOT_NEEDED) ولا تعمل مرة ثانية بعد الاستهلاك', async () => {
  const e = await activated(); wreck(e);
  const m = e.manager(); const { request } = m.createRecoveryRequest(); const pkg = pkgFor(request);
  m.applyRecoveryPackage(pkg);
  assert.equal(code(() => m.applyRecoveryPackage(pkg)), 'RECOVERY_NOT_NEEDED'); // سليم الآن
  const fresh = env();
  assert.equal(code(() => fresh.manager().applyRecoveryPackage(pkg)), 'RECOVERY_NOT_NEEDED'); // غير مفعَّل
  wreck(e); // تلف جديد: الحزمة القديمة بلا طلب معلَّق
  assert.equal(code(() => e.manager().applyRecoveryPackage(pkg)), 'RECOVERY_REQUEST_MISMATCH');
});

test('تبديل nonce في الطلب المعلَّق يدوياً يُبطل الطلب (ختم HMAC) ويُنشأ طلب جديد', async () => {
  const e = await activated(); wreck(e); const m = e.manager(); const a = m.createRecoveryRequest();
  const f = path.join(e.dirs.ud, RS.FILES.pending); const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.nonce = 'b'.repeat(32); fs.writeFileSync(f, JSON.stringify(o));
  assert.equal(code(() => m.applyRecoveryPackage(pkgFor({ ...a.request, nonce: 'b'.repeat(32) }))), 'RECOVERY_REQUEST_MISMATCH');
  assert.notEqual(m.createRecoveryRequest().request.nonce, 'b'.repeat(32));
});

test('فشل الحجر يوقف الاسترداد دون أي تغيير', async () => {
  const e = await activated(); wreck(e);
  const failing = { ...fs, mkdirSync: (p, ...r) => { if (String(p).includes(RS.FILES.quarantine)) throw new Error('disk'); return fs.mkdirSync(p, ...r); } };
  const m = e.manager({ fsImpl: failing }); const { request } = m.createRecoveryRequest();
  const before = [e.files.A, e.files.B, e.files.M].map(sha).join();
  assert.equal(code(() => m.applyRecoveryPackage(pkgFor(request))), 'RECOVERY_QUARANTINE_FAILED');
  assert.equal([e.files.A, e.files.B, e.files.M].map(sha).join(), before);
  assert.equal(m.restore().state, 'RECOVERY_REQUIRED');
});

test('حالات قابلة للاسترداد: تراجع (نسخة قديمة) وسجل جهاز/تثبيت آخر', async () => {
  const e = env(); const s = e.store(); s.createExclusive(rec());
  const old = fs.readFileSync(e.files.A, 'utf8'); s.replace(rec({ status: 'SUSPENDED' }));
  fs.writeFileSync(e.files.A, old); fs.writeFileSync(e.files.B, old);
  let m = e.manager(); assert.equal(m.restore().code, 'LICENSE_ROLLBACK');
  const { request } = m.createRecoveryRequest(); m.applyRecoveryPackage(pkgFor(request));
  const r = e.manager().restore(); assert.equal(r.state, 'RESTORED'); assert.equal(r.rev, 3); assert.equal(r.record.status, 'ACTIVE');
  const e2 = env(); e2.store().createExclusive(rec({ installationId: 'scd1-ffffffffffffffffffffffffffffffff' }));
  m = e2.manager(); assert.equal(m.restore().code, 'LICENSE_MISMATCH');
  m.applyRecoveryPackage(pkgFor(m.createRecoveryRequest().request)); assert.equal(e2.manager().restore().state, 'RESTORED');
});

test('vault.recover: يُرفض لسجل سليم ولتثبيت غير مفعَّل، ولا يُسمح بتجاوز الحجر', async () => {
  const e = env(); assert.equal(code(() => e.store().recover(rec(), { allowNoQuarantine: true })), 'RECOVERY_NOT_NEEDED'); // NONE
  await e.act().activate({ ownerName: 'أنس' });
  assert.equal(code(() => e.store().recover(rec(), { allowNoQuarantine: true })), 'RECOVERY_NOT_NEEDED'); // سليم
  wreck(e);
  assert.equal(code(() => e.store().recover(rec())), 'RECOVERY_QUARANTINE_FAILED'); // بلا آلية حجر
  assert.equal(code(() => e.store().recover(rec(), { quarantine: () => {} , ownerSig: Buffer.alloc(64).toString('base64') })), 'LICENSE_SIGNATURE_INVALID');
});

test('أداة المالك license-recover.mjs: إصدار حزمة صالحة تُطبَّق، ورفض المفتاح داخل المشروع وملف الخرج الموجود', async () => {
  const e = await activated(); e.manager().restore(); wreck(e);
  const m = e.manager(); const { text } = m.createRecoveryRequest();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-owner-'));
  const reqF = path.join(tmp, 'req.json'); const keyF = path.join(tmp, 'owner.pem'); const out = path.join(tmp, 'pkg.json');
  fs.writeFileSync(reqF, text); fs.writeFileSync(keyF, K1.privateKeyPem);
  const run = (...a) => spawnSync(process.execPath, [path.join(desktop, 'scripts', 'license-recover.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(run('show', '--request', reqF).status, 0);
  const issue = (o) => run('issue', '--key', keyF, '--request', reqF, '--license-id', 'TRIAL-0123ABCD', '--owner', 'أنس العبلاي', '--activated-at', new Date(T0).toISOString(), '--out', o);
  const r1 = issue(out); assert.equal(r1.status, 0, r1.stderr);
  assert.notEqual(issue(out).status, 0); // لا استبدال
  assert.notEqual(run('issue', '--key', path.join(desktop, 'k.pem'), '--request', reqF, '--license-id', 'X-1', '--owner', 'a', '--activated-at', new Date(T0).toISOString(), '--out', out + '2').status, 0);
  assert.notEqual(run('issue', '--key', keyF, '--request', reqF, '--license-id', 'X-1', '--owner', 'a', '--activated-at', 'bad', '--out', out + '3').status, 0);
  e.clock.set(T0 + 2 * DAY);
  const o = m.applyRecoveryPackage(fs.readFileSync(out, 'utf8')); assert.equal(o.state.state, 'RESTORED'); assert.equal(o.state.activatedAt, new Date(T0).toISOString());
  assert.equal(sha(e.db), e.dbHash);
});

test('لا مفتاح خاص ولا ماركر خاص في electron/ و scripts/ بعد إضافة 3.2.6', () => {
  const marker = new RegExp('-----BEGIN (?:[A-Z]+ )?PRIV' + 'ATE KEY-----');
  for (const dir of ['electron', 'scripts']) {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
    for (const f of walk(path.join(desktop, dir))) if (/\.(c?js|mjs|json)$/.test(f)) assert.ok(!marker.test(fs.readFileSync(f, 'utf8')), f);
  }
});
