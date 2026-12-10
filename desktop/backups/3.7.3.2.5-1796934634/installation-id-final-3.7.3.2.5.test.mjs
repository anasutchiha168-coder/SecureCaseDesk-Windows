// 3.7.3.2.5 — الاختبارات النهائية لمعرّف التثبيت (اختبارات فقط: لا تعدّل أي كود إنتاجي).
// البنود: تشغيل متعدد | إعادة تشغيل Windows | ملف مفقود | ملف تالف | استبدال المعرّف دون اكتشاف | سلامة القاعدة والمرفقات.
// ملاحظة صريحة: DPAPI الحقيقي وإعادة تشغيل Windows الفعلية لا يُثبتان إلا على Windows
// (اختبار DPAPI أدناه يُتخطّى على غير Windows، وإعادة التشغيل الفعلية بالأداة scripts/installation-id-reboot-check.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.resolve(HERE, '../../electron/lib');
const SCRIPTS = path.resolve(HERE, '../../scripts');
const L = (n) => require(path.join(LIB, n));
const ID = L('installation-id.cjs'); const RD = L('installation-id-reader.cjs'); const V = L('installation-id-verifier.cjs');
const S = L('installation-id-stability.cjs'); const RC = L('installation-id-recovery.cjs');
const { createDbService, loadSqlcipherDriver } = L('db-service.cjs'); const { createFsService } = L('fs-service.cjs');

const GUID = 'final-test-machine-guid-1';
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37325f-'));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const keyPair = () => { const k = crypto.generateKeyPairSync('ed25519'); return { pub: k.publicKey.export({ type: 'spki', format: 'pem' }), priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) }; };
const OWNER = keyPair();
const ALLOWED = new Set(['install.anchor', 'install.approved', 'installation-id-quarantine', 'installation-id-recovery.log', 'installation-id-recovery-request.json', 'license.rec']);
const anchor = (d) => path.join(d, 'install.anchor');
const pinOf = (d) => path.join(d, 'install.approved');
const licOf = (d) => path.join(d, 'license.rec');
const identity = (d, guid = GUID, protector = fake) => ID.createInstallationIdentity({ anchors: [ID.fileAnchor(d, fs, { protector })], getMachineGuid: () => guid });
const guard = (d, protector = fake) => S.createStabilityGuard({ dir: d, getMachineGuid: () => GUID, protector });
const rec = (d, protector = fake, extra = {}) => RC.createInstallationIdRecovery({ dir: d, getMachineGuid: () => GUID, protector, ownerKeys: () => [{ publicKeyPem: OWNER.pub }], ...extra });
const mk = (guid = GUID) => { const d = tmp(); const r = identity(d, guid).resolve(); return { d, id: r.installationId, r }; };
const approved = () => { const f = mk(); fs.writeFileSync(licOf(f.d), 'LICENSE-RECORD-' + f.id); assert.equal(guard(f.d).checkFile().status, 'APPROVED_FIRST'); return f; };
const recordOf = (d) => JSON.parse(fake.unprotect(fs.readFileSync(anchor(d), 'utf8').slice(7)));
const writeRecord = (d, o) => fs.writeFileSync(anchor(d), 'dpapi1:' + fake.protect(JSON.stringify(o)));
const walk = (dir, base = dir, out = {}) => { for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); if (fs.statSync(p).isDirectory()) walk(p, base, out); else out[path.relative(base, p)] = sha(p); } return out; };
const ownerRecover = (f) => { const r = rec(f.d); const { request } = r.createRecoveryRequest(); return r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: f.id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' }, OWNER.priv)); };

// بيانات المشروع (قاعدة + مرفقات) تُنشأ مرة واحدة وتُقارَن بصماتها في الاختبار الأخير بعد كل السيناريوهات
const data = tmp();
fs.mkdirSync(path.join(data, 'documents', 'SQLite'), { recursive: true }); fs.mkdirSync(path.join(data, 'documents', 'Attachments'), { recursive: true });
fs.writeFileSync(path.join(data, 'documents', 'SQLite', 'securecase.db'), crypto.randomBytes(8192));
for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(data, 'documents', 'Attachments', `att-${i}.bin`), crypto.randomBytes(2048 + i));
const DATA_BEFORE = walk(data);

// ───────────────────────── 1) تشغيل البرنامج عدة مرات ─────────────────────────
test('[تشغيل متعدد] 8 عمليات node منفصلة بالمسار الكامل (توليد/استرجاع + ثبات): معرّف واحد، FRESH ثم EXISTING، والملف لا يُعاد كتابته', () => {
  const d = tmp();
  const code = `const path=require('node:path'),fs=require('node:fs');const L=(n)=>require(path.join(${JSON.stringify(LIB)},n));
const ID=L('installation-id.cjs'),S=L('installation-id-stability.cjs');
const fake={protect:(t)=>Buffer.from(t).reverse().toString('base64'),unprotect:(b)=>Buffer.from(b,'base64').reverse().toString()};
const g=()=>${JSON.stringify(GUID)};const d=process.argv[1];
const r=ID.createInstallationIdentity({anchors:[ID.fileAnchor(d,fs,{protector:fake})],getMachineGuid:g}).resolve();
const c=S.createStabilityGuard({dir:d,getMachineGuid:g,protector:fake}).checkFile();
process.stdout.write(JSON.stringify({id:r.installationId,state:r.state,status:c.status}));`;
  const runs = []; const hashes = [];
  for (let i = 0; i < 8; i++) {
    const p = spawnSync(process.execPath, ['-e', code, d], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr);
    runs.push(JSON.parse(p.stdout)); hashes.push(sha(anchor(d)));
  }
  assert.equal(new Set(runs.map((r) => r.id)).size, 1, 'معرّف واحد عبر كل التشغيلات');
  assert.deepEqual(runs.map((r) => r.state), ['FRESH', ...Array(7).fill('EXISTING')]);
  assert.deepEqual(runs.map((r) => r.status), ['APPROVED_FIRST', ...Array(7).fill('STABLE')]);
  assert.equal(new Set(hashes).size, 1, 'ملف install.anchor لم يتغيّر بايتاً بعد أول تشغيل');
  assert.ok(ID.isValidInstallationId(runs[0].id));
});

test('[تشغيل متعدد] 25 استدعاء resolve داخل العملية + 25 مثيل جديد على الملف نفسه: المعرّف نفسه دائماً', () => {
  const f = mk(); const one = identity(f.d);
  for (let i = 0; i < 25; i++) assert.equal(one.getInstallationId(), f.id);
  for (let i = 0; i < 25; i++) { const r = identity(f.d).resolve(); assert.deepEqual([r.installationId, r.state], [f.id, 'EXISTING']); }
});

// ───────────────────────── 2) إعادة تشغيل Windows ─────────────────────────
test('[إعادة تشغيل — محاكاة] نسخة باردة بمسار جديد وأزمنة ملفات مختلفة وعملية جديدة: المعرّف ثابت والاستعراض HEALTHY', () => {
  const f = approved(); const cold = tmp(); fs.cpSync(f.d, cold, { recursive: true });
  const old = new Date('2020-01-01T00:00:00Z'); for (const n of fs.readdirSync(cold)) fs.utimesSync(path.join(cold, n), old, old);
  const v = V.readVerifiedInstallationId({ programDataDir: cold, protector: fake, getMachineGuid: () => GUID });
  assert.deepEqual([v.ok, v.installationId], [true, f.id]);
  assert.equal(guard(cold).checkFile().status, 'STABLE');
  assert.deepEqual([rec(cold).inspect().state, rec(cold).inspect().installationId], ['HEALTHY', f.id]);
});

test('[إعادة تشغيل — أداة التحقق] reboot-check: save ثم verify بلا إقلاع = رمز 4؛ مع تغيّر وقت الإقلاع = 0؛ مع تغيّر المعرّف = 3', (t) => {
  const win = process.platform === 'win32'; let gm; try { gm = ID.defaultMachineGuid(execFileSync); } catch { gm = null; }
  if (!gm) return t.skip('تعذّر تحديد بصمة الجهاز في هذه البيئة');
  const protector = win ? ID.dpapiProtector(execFileSync) : undefined;
  const d = tmp(); const stateFile = path.join(tmp(), 'state.json'); const script = path.join(SCRIPTS, 'installation-id-reboot-check.mjs');
  const r0 = ID.createInstallationIdentity({ anchors: [ID.fileAnchor(d, fs, { protector })], getMachineGuid: () => gm }).resolve();
  const run = (m) => spawnSync(process.execPath, [script, m, '--dir', d, '--state', stateFile], { encoding: 'utf8' });
  assert.equal(run('save').status, 0);
  assert.equal(run('verify').status, 4, 'لم يحدث إقلاع: لا يُحتسب اختبار إعادة تشغيل');
  const st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); st.bootMs -= 3600000; fs.writeFileSync(stateFile, JSON.stringify(st));
  assert.equal(run('verify').status, 0, 'إقلاع جديد + معرّف ثابت = نجاح');
  st.fp = '0'.repeat(16); fs.writeFileSync(stateFile, JSON.stringify(st));
  assert.equal(run('verify').status, 3, 'بصمة مختلفة = المعرّف تغيّر');
  assert.ok(r0.installationId);
});

// ───────────────────────── 3) عدم وجود ملف المعرّف ─────────────────────────
test('[ملف مفقود] مع أثر استخدام سابق: MISSING ← لا معرّف جديد ← لا كتابة في install.anchor ← استرداد المالك يعيد الأصل', () => {
  const f = approved(); fs.unlinkSync(anchor(f.d)); const lic = sha(licOf(f.d));
  const s = rec(f.d).inspect();
  assert.deepEqual([s.state, s.recoveryRequired, s.blocksNewTrial, s.canGenerateNewId], ['MISSING', true, true, false]);
  assert.equal(fs.existsSync(anchor(f.d)), false); assert.equal(guard(f.d).checkFile().status, 'UNVERIFIED');
  assert.equal(sha(licOf(f.d)), lic);
  const out = ownerRecover(f); assert.deepEqual([out.ok, out.installationId], [true, f.id]); assert.equal(guard(f.d).checkFile().status, 'STABLE');
});

test('[ملف مفقود] مجلد فارغ تماماً (تثبيت أول فعلي): FRESH_INSTALL ثم يُولَّد معرّف واحد صحيح ويثبت', () => {
  const d = tmp(); const s = rec(d).inspect(); assert.deepEqual([s.state, s.blocksNewTrial], ['FRESH_INSTALL', false]);
  const a = identity(d).resolve(); const b = identity(d).resolve();
  assert.deepEqual([a.state, b.state, b.installationId === a.installationId], ['FRESH', 'EXISTING', true]);
});

test('[ملف مفقود] حذف install.anchor وinstall.approved معاً: مع ربط hasLicenseData بسجل الترخيص يبقى MISSING؛ وبدونه يُعامَل كتثبيت جديد (حد معلن)', () => {
  const f = approved(); fs.unlinkSync(anchor(f.d)); fs.unlinkSync(pinOf(f.d));
  const wired = rec(f.d, fake, { hasLicenseData: () => fs.existsSync(licOf(f.d)) }).inspect();
  assert.deepEqual([wired.state, wired.blocksNewTrial, wired.canGenerateNewId], ['MISSING', true, false]);
  const unwired = rec(f.d).inspect(); assert.equal(unwired.state, 'FRESH_INSTALL', 'حد معلن: بلا hasLicenseData لا يوجد أثر يُعتمد عليه');
});

// ───────────────────────── 4) تلف ملف المعرّف ─────────────────────────
const BAD = [
  ['بايتات ثنائية عشوائية', (f) => fs.writeFileSync(anchor(f.d), crypto.randomBytes(300)), 'CORRUPT'],
  ['JSON سليم بحقول ناقصة', (f) => writeRecord(f.d, { v: 1, id: f.id }), 'CORRUPT'],
  ['إصدار مخطط مختلف', (f) => { const o = recordOf(f.d); o.v = 99; writeRecord(f.d, o); }, 'CORRUPT'],
  ['معرّف بصيغة غير صالحة', (f) => { const o = recordOf(f.d); o.id = 'scd1-XYZ'; writeRecord(f.d, o); }, 'CORRUPT'],
  ['حجم يتجاوز الحد (>8KB)', (f) => fs.writeFileSync(anchor(f.d), 'dpapi1:' + 'A'.repeat(9000)), 'UNREADABLE'],
  ['بادئة الحماية فقط', (f) => fs.writeFileSync(anchor(f.d), 'dpapi1:'), 'UNPROTECT_FAILED'],
];
for (const [name, mutate, expected] of BAD) {
  test(`[ملف تالف] ${name}: ${expected} ← الملف لا يُمَس ← لا معرّف جديد ← الترخيص سليم`, () => {
    const f = approved(); const lic = sha(licOf(f.d)); const pin = fs.readFileSync(pinOf(f.d), 'utf8');
    mutate(f); const bad = fs.readFileSync(anchor(f.d), 'utf8');
    const s = rec(f.d).inspect(); assert.equal(s.state, expected); assert.equal(s.canGenerateNewId, false); assert.equal(s.blocksNewTrial, true);
    assert.equal(guard(f.d).checkFile().status, 'UNVERIFIED'); assert.equal(fs.readFileSync(anchor(f.d), 'utf8'), bad);
    assert.equal(fs.readFileSync(pinOf(f.d), 'utf8'), pin); assert.equal(sha(licOf(f.d)), lic);
    assert.ok(fs.readdirSync(f.d).every((n) => ALLOWED.has(n)), 'ملفات غير متوقعة: ' + fs.readdirSync(f.d));
    if (expected !== 'UNREADABLE') { const out = ownerRecover(f); assert.deepEqual([out.ok, out.installationId], [true, f.id]); assert.equal(rec(f.d).inspect().state, 'HEALTHY'); }
  });
}

test('[ملف تالف] install.anchor مجلد بدل ملف: UNREADABLE بلا رمي ولا كتابة', () => {
  const f = approved(); fs.unlinkSync(anchor(f.d)); fs.mkdirSync(anchor(f.d));
  const s = rec(f.d).inspect(); assert.deepEqual([s.state, s.canGenerateNewId], ['UNREADABLE', false]); assert.equal(fs.statSync(anchor(f.d)).isDirectory(), true);
});

// ───────────────────────── 5) استبدال المعرّف لا يمرّ دون اكتشاف ─────────────────────────
test('[استبدال] سجل صحيح الختم لمعرّف آخر على الجهاز نفسه (مهاجم يعرف الشيفرة): التحقق يمرّ لكن حارس الثبات يكشف MISMATCH', () => {
  const f = approved(); const other = mk(); const o = recordOf(other.d); o.id = other.id; // معرّف آخر بختم صالح على الجهاز نفسه
  fs.copyFileSync(anchor(other.d), anchor(f.d));
  assert.equal(V.readVerifiedInstallationId({ programDataDir: f.d, protector: fake, getMachineGuid: () => GUID }).ok, true);
  const c = guard(f.d).checkFile(); assert.deepEqual([c.status, c.stable, c.code], ['MISMATCH', false, 'INSTALLATION_ID_CHANGED']);
  assert.equal(S.mask(f.id).length, 10);
});

test('[استبدال] حذف install.anchor ثم إعادة التشغيل العادية (resolve يولّد معرّفاً جديداً): الحارس يكشف MISMATCH ولا يُعتمد المعرّف الجديد', () => {
  const f = approved(); const pin = fs.readFileSync(pinOf(f.d), 'utf8'); fs.unlinkSync(anchor(f.d));
  const fresh = identity(f.d).resolve(); assert.notEqual(fresh.installationId, f.id);
  const c = guard(f.d).checkFile(); assert.equal(c.status, 'MISMATCH'); assert.equal(fs.readFileSync(pinOf(f.d), 'utf8'), pin, 'المعتمد لم يُستبدل بصمت');
});

test('[استبدال] تعديل ملف المعتمد install.approved: PIN_INVALID عند التلف، MISMATCH عند استبداله بمعرّف مختوم آخر', () => {
  const f = approved(); const good = fs.readFileSync(pinOf(f.d), 'utf8');
  fs.writeFileSync(pinOf(f.d), good.replace(/"id":"scd1-./, '"id":"scd1-z')); assert.equal(guard(f.d).checkFile().status, 'PIN_INVALID');
  const other = mk(); assert.equal(guard(other.d).checkFile().status, 'APPROVED_FIRST'); // معتمد صالح الختم لمعرّف آخر على الجهاز نفسه
  fs.copyFileSync(pinOf(other.d), pinOf(f.d)); assert.equal(guard(f.d).checkFile().status, 'MISMATCH');
});

test('[استبدال] سجل الترخيص يحمل معرّفاً مختلفاً: REFERENCE_MISMATCH', () => {
  const f = approved(); const c = guard(f.d).checkFile({ references: [{ name: 'license-record', id: ID.generateInstallationId() }] });
  assert.deepEqual([c.status, c.stable, c.sources], ['REFERENCE_MISMATCH', false, ['license-record']]);
  assert.equal(guard(f.d).checkFile({ references: [{ name: 'license-record', id: f.id }, { name: 'empty', id: null }] }).status, 'STABLE');
});

test('[استبدال] replaceApproved مرفوضة دون تفويض إداري صريح (true حرفياً)، ولا تغيّر الملف المعتمد', () => {
  const f = approved(); const pin = fs.readFileSync(pinOf(f.d), 'utf8'); const g = guard(f.d); const newId = ID.generateInstallationId();
  for (const authorize of [undefined, () => false, () => 'yes', () => 1, () => { throw new Error('x'); }]) {
    const r = g.replaceApproved(newId, { authorize, reason: 't' }); assert.deepEqual([r.ok, r.code], [false, 'ADMIN_APPROVAL_REQUIRED']);
  }
  assert.equal(g.replaceApproved('not-an-id', { authorize: () => true }).code, 'INSTALLATION_ID_INVALID');
  assert.equal(fs.readFileSync(pinOf(f.d), 'utf8'), pin); assert.equal(guard(f.d).checkFile().status, 'STABLE');
});

test('[استبدال] سجل صحيح من جهاز آخر: MACHINE_MISMATCH ولا يُقبل', () => {
  const f = approved(); fs.copyFileSync(anchor(mk('another-machine-guid-9').d), anchor(f.d));
  assert.equal(rec(f.d).inspect().state, 'MACHINE_MISMATCH'); assert.equal(guard(f.d).checkFile().status, 'UNVERIFIED');
});

test('[استبدال] حزمة استرداد موقّعة بمفتاح غير المالك أو لمعرّف مختلف أو بلا طلب: مرفوضة ولا يتغيّر المعرّف', () => {
  const f = approved(); fs.unlinkSync(anchor(f.d)); const r = rec(f.d); const { request } = r.createRecoveryRequest(); const fields = { nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' };
  const stranger = keyPair();
  assert.equal(r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: f.id, ...fields }, stranger.priv)).ok, false);
  assert.equal(r.applyRecoveryPackage('not json').ok, false);
  assert.equal(fs.existsSync(anchor(f.d)), false, 'لم يُكتب شيء بعد المحاولات المرفوضة');
  assert.equal(r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: f.id, ...fields }, OWNER.priv)).ok, true);
  assert.equal(rec(f.d).inspect().installationId, f.id);
});

// ───────────────────────── 6) عدم التأثير على القاعدة والمرفقات ─────────────────────────
test('[سلامة البيانات] بصمات قاعدة القضايا والمرفقات لم تتغير بعد كل سيناريوهات هذا الملف (تشغيل متعدد/فقد/تلف/استبدال/استرداد)', () => {
  // دورة كاملة صريحة بجوار البيانات ثم مقارنة البصمات بما قبل بدء الملف
  const f = approved(); fs.unlinkSync(anchor(f.d)); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  fs.writeFileSync(anchor(f.d), 'garbage'); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  assert.deepEqual(walk(data), DATA_BEFORE); assert.equal(Object.keys(DATA_BEFORE).length, 5);
});

test('[سلامة البيانات] لا يكتب أي جزء من معرّف التثبيت داخل مجلد documents (الكود لا يملك مسار القاعدة أصلاً)', () => {
  for (const n of ['installation-id.cjs', 'installation-id-reader.cjs', 'installation-id-verifier.cjs', 'installation-id-stability.cjs', 'installation-id-recovery.cjs']) {
    const src = fs.readFileSync(path.join(LIB, n), 'utf8');
    assert.ok(!/db-service|fs-service|securecase\.db|Attachments|SQLite/.test(src), n + ' يشير إلى القاعدة/المرفقات');
  }
});

const driver = loadSqlcipherDriver();
if (!driver.available && process.env.SCD_REQUIRE_SQLCIPHER === '1') test('محرك SQLCipher مثبّت (مطلوب في CI)', () => assert.fail('غير متوفر: ' + driver.reason));
test('[سلامة البيانات] SQLCipher حقيقية: 20 صفاً + cipher_integrity_check سليم + البصمة ثابتة بعد فقد/تلف/استرداد المعرّف', { skip: !driver.available && 'better-sqlite3-multiple-ciphers غير مثبّتة' }, () => {
  const KEY = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'; const base = tmp();
  const files = createFsService({ documentRoot: path.join(base, 'documents'), cacheRoot: path.join(base, 'cache') }); files.ensureRoots();
  const s = createDbService({ files, driver });
  const open = () => { const { handle } = s.open({ name: 'securecase.db' }); s.exec({ handle, sql: `PRAGMA key = '${KEY}';` }); return handle; };
  let h = open(); s.exec({ handle: h, sql: 'CREATE TABLE cases (id TEXT PRIMARY KEY, title TEXT NOT NULL);' });
  for (let i = 0; i < 20; i++) s.run({ handle: h, sql: 'INSERT INTO cases VALUES (?,?)', params: [String(i), 'قضية ' + i] });
  s.close({ handle: h }); const db = path.join(base, 'documents', 'SQLite', 'securecase.db'); const before = sha(db);
  const f = approved(); fs.unlinkSync(anchor(f.d)); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  fs.writeFileSync(anchor(f.d), 'x'); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  assert.equal(sha(db), before); h = open();
  assert.equal(s.first({ handle: h, sql: 'SELECT COUNT(*) c FROM cases', params: [] }).c, 20);
  assert.deepEqual(s.all({ handle: h, sql: 'PRAGMA cipher_integrity_check;', params: [] }), []); s.close({ handle: h });
});

// ───────────────────────── 7) Windows الحقيقي ─────────────────────────
test('[Windows فقط] DPAPI الحقيقي: 3 عمليات منفصلة تعطي المعرّف نفسه، وتلف blob يُكتشف ويُسترد', { skip: process.platform !== 'win32' && 'يتطلب Windows' }, () => {
  const d = tmp(); const real = ID.dpapiProtector(execFileSync); const gm = () => ID.defaultMachineGuid(execFileSync);
  const id = ID.createInstallationIdentity({ anchors: [ID.fileAnchor(d, fs, { protector: real })], getMachineGuid: gm }).resolve().installationId;
  const code = `const path=require('node:path'),{execFileSync}=require('node:child_process');const L=(n)=>require(path.join(${JSON.stringify(LIB)},n));
const ID=L('installation-id.cjs'),V=L('installation-id-verifier.cjs');
const v=V.readVerifiedInstallationId({programDataDir:process.argv[1],protector:ID.dpapiProtector(execFileSync),getMachineGuid:()=>ID.defaultMachineGuid(execFileSync)});
process.stdout.write(JSON.stringify({ok:v.ok,id:v.installationId}));`;
  for (let i = 0; i < 3; i++) { const p = spawnSync(process.execPath, ['-e', code, d], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr); assert.deepEqual(JSON.parse(p.stdout), { ok: true, id }); }
  fs.writeFileSync(anchor(d), 'dpapi1:AAAA');
  const r = RC.createInstallationIdRecovery({ dir: d, getMachineGuid: gm, protector: real, ownerKeys: () => [{ publicKeyPem: OWNER.pub }] });
  assert.equal(r.inspect().state, 'UNPROTECT_FAILED'); const { request } = r.createRecoveryRequest();
  assert.equal(r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' }, OWNER.priv)).ok, true);
  assert.equal(r.inspect().installationId, id);
});
