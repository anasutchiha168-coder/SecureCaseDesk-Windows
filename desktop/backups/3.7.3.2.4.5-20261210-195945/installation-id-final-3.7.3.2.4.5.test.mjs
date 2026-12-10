#!/usr/bin/env bash
// 3.7.3.2.4.5 — الاختبارات النهائية والتوثيق
# شغّله من جذر المشروع (المجلد الذي يحوي desktop). لا يعدّل أي ملف موجود؛ يضيف ثلاثة ملفات ويولّد التقرير بنتائج فعلية.
set -e
[ -d desktop/electron/lib ] || { echo "✗ شغّل السكربت من جذر المشروع (المجلد الذي يحوي desktop)"; exit 1; }
for f in installation-id-reader.cjs installation-id-verifier.cjs installation-id-stability.cjs installation-id-recovery.cjs; do
  [ -f "desktop/electron/lib/$f" ] || { echo "✗ ملف مطلوب مفقود: $f (أكمل المهام 4.1–4.4 أولاً)"; exit 1; }
done
BK=desktop/backups/3.7.3.2.4.5-$(date +%Y%m%d-%H%M%S)
if [ -f "desktop/tests/license/installation-id-final-3.7.3.2.4.5.test.mjs" ]; then mkdir -p "$BK"; cp "desktop/tests/license/installation-id-final-3.7.3.2.4.5.test.mjs" "$BK/"; echo "نسخة احتياطية: $BK/installation-id-final-3.7.3.2.4.5.test.mjs"; fi
echo "1) كتابة installation-id-final-3.7.3.2.4.5.test.mjs..."
cat > "desktop/tests/license/installation-id-final-3.7.3.2.4.5.test.mjs" <<'SCD_EOF'
// 3.7.3.2.4.5 — الاختبارات الشاملة لمعرّف التثبيت: استرجاع، إعادة تشغيل، فقدان، تلف، فشل فك الحماية، سلامة القاعدة والمرفقات.
// ملاحظة صريحة: إعادة تشغيل Windows الفعلية وDPAPI الحقيقي لا يمكن اختبارهما إلا على Windows (انظر scripts/installation-id-reboot-check.mjs).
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
const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../electron/lib');
const L = (n) => require(path.join(LIB, n));
const ID = L('installation-id.cjs'); const RD = L('installation-id-reader.cjs'); const V = L('installation-id-verifier.cjs');
const S = L('installation-id-stability.cjs'); const RC = L('installation-id-recovery.cjs');
const { createDbService, loadSqlcipherDriver } = L('db-service.cjs'); const { createFsService } = L('fs-service.cjs');

const GUID = 'test-machine-guid-1';
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const throwing = { protect: fake.protect, unprotect: () => { throw new Error('dpapi'); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37325-'));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const keyPair = () => { const k = crypto.generateKeyPairSync('ed25519'); return { pub: k.publicKey.export({ type: 'spki', format: 'pem' }), priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }) }; };
const OWNER = keyPair();
const ALLOWED = new Set(['install.anchor', 'install.approved', 'installation-id-quarantine', 'installation-id-recovery.log', 'installation-id-recovery-request.json', 'license.rec']);

const mkInstall = (guid = GUID) => { const d = tmp(); const a = ID.fileAnchor(d, fs, { protector: fake }); const r = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: () => guid }).resolve(); return { d, id: r.installationId }; };
const guard = (d, protector = fake) => S.createStabilityGuard({ dir: d, getMachineGuid: () => GUID, protector });
const rec = (d, protector = fake, extra = {}) => RC.createInstallationIdRecovery({ dir: d, getMachineGuid: () => GUID, protector, ownerKeys: () => [{ publicKeyPem: OWNER.pub }], ...extra });
const anchor = (d) => path.join(d, 'install.anchor');
const pinOf = (d) => path.join(d, 'install.approved');
const approved = () => { const f = mkInstall(); fs.writeFileSync(path.join(f.d, 'license.rec'), 'LICENSE-RECORD-' + f.id); assert.equal(guard(f.d).checkFile().status, 'APPROVED_FIRST'); return f; };
const rewriteRecord = (d, fn) => { const raw = fs.readFileSync(anchor(d), 'utf8'); const o = JSON.parse(fake.unprotect(raw.slice(7))); fn(o); fs.writeFileSync(anchor(d), 'dpapi1:' + fake.protect(JSON.stringify(o))); };
const walk = (dir, base = dir, out = {}) => { for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); if (fs.statSync(p).isDirectory()) walk(p, base, out); else out[path.relative(base, p)] = sha(p); } return out; };
const ownerRecover = (f, protector = fake) => {
  const r = rec(f.d, protector); const { request } = r.createRecoveryRequest();
  return r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: f.id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' }, OWNER.priv));
};

test('[استرجاع] المعرّف الصحيح: قراءة ← فك حماية ← تحقق ← ثبات ← سلامة', () => {
  const f = mkInstall();
  const rd = RD.readInstallationId({ programDataDir: f.d }); assert.deepEqual([rd.status, rd.protected], ['FOUND', true]);
  const v = V.readVerifiedInstallationId({ programDataDir: f.d, protector: fake, getMachineGuid: () => GUID });
  assert.deepEqual([v.ok, v.installationId, v.wasProtected], [true, f.id, true]);
  assert.equal(guard(f.d).checkFile().status, 'APPROVED_FIRST'); assert.equal(guard(f.d).checkFile().status, 'STABLE');
  const h = rec(f.d).inspect(); assert.deepEqual([h.state, h.installationId, h.blocksNewTrial], ['HEALTHY', f.id, false]);
});

test('[إعادة تشغيل البرنامج] ثلاث عمليات node منفصلة: المعرّف نفسه والحالة APPROVED_FIRST ثم STABLE', () => {
  const f = mkInstall();
  const code = `const path=require('node:path');const L=(n)=>require(path.join(${JSON.stringify(LIB)},n));
const V=L('installation-id-verifier.cjs'),S=L('installation-id-stability.cjs');
const fake={protect:(t)=>Buffer.from(t).reverse().toString('base64'),unprotect:(b)=>Buffer.from(b,'base64').reverse().toString()};
const g=()=>${JSON.stringify(GUID)};const d=process.argv[1];
const v=V.readVerifiedInstallationId({programDataDir:d,protector:fake,getMachineGuid:g});
const c=S.createStabilityGuard({dir:d,getMachineGuid:g,protector:fake}).checkFile();
process.stdout.write(JSON.stringify({ok:v.ok,id:v.installationId,status:c.status}));`;
  const runs = [1, 2, 3].map(() => { const p = spawnSync(process.execPath, ['-e', code, f.d], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr); return JSON.parse(p.stdout); });
  assert.deepEqual(runs.map((r) => r.id), [f.id, f.id, f.id]); assert.deepEqual(runs.map((r) => r.status), ['APPROVED_FIRST', 'STABLE', 'STABLE']);
});

test('[إعادة تشغيل Windows — محاكاة] نسخ الملفات المحفوظة لمسار جديد بحالة ذاكرة فارغة: المعرّف ثابت', () => {
  const f = approved(); const cold = tmp(); fs.cpSync(f.d, cold, { recursive: true });
  const v = V.readVerifiedInstallationId({ programDataDir: cold, protector: fake, getMachineGuid: () => GUID });
  assert.deepEqual([v.ok, v.installationId], [true, f.id]); assert.equal(guard(cold).checkFile().status, 'STABLE');
});

const CASES = [
  ['فقدان الملف', (f) => fs.unlinkSync(anchor(f.d)), 'MISSING'],
  ['ملف فارغ', (f) => fs.writeFileSync(anchor(f.d), ''), 'CORRUPT'],
  ['نص عشوائي', (f) => fs.writeFileSync(anchor(f.d), 'not-an-installation-record'), 'CORRUPT'],
  ['ملف مبتور', (f) => { const r = fs.readFileSync(anchor(f.d), 'utf8'); fs.writeFileSync(anchor(f.d), r.slice(0, Math.floor(r.length / 2))); }, 'CORRUPT'],
  ['تعديل حرف في ختم HMAC', (f) => rewriteRecord(f.d, (o) => { o.tag = (o.tag[0] === 'a' ? 'b' : 'a') + o.tag.slice(1); }), 'CORRUPT'],
  ['استبدال المعرّف مع إبقاء الختم', (f) => rewriteRecord(f.d, (o) => { o.id = ID.generateInstallationId(); }), 'CORRUPT'],
  ['بيانات DPAPI لا تُفك', (f) => fs.writeFileSync(anchor(f.d), 'dpapi1:!!!!'), 'UNPROTECT_FAILED'],
  ['سجل سليم من جهاز آخر', (f) => fs.copyFileSync(anchor(mkInstall('other-machine-guid').d), anchor(f.d)), 'MACHINE_MISMATCH'],
];
for (const [name, mutate, expected] of CASES) {
  test(`[فقدان/تلف] ${name}: يُكتشف ← لا معرّف جديد ← الأصل محفوظ ← استرداد المالك يعيد المعرّف الأصلي`, () => {
    const f = approved(); const pin = fs.readFileSync(pinOf(f.d), 'utf8'); const lic = sha(path.join(f.d, 'license.rec'));
    mutate(f);
    const bad = fs.existsSync(anchor(f.d)) ? fs.readFileSync(anchor(f.d), 'utf8') : null;
    const s = rec(f.d).inspect();
    assert.deepEqual([s.state, s.recoveryRequired, s.blocksNewTrial, s.canGenerateNewId], [expected, true, true, false]); assert.ok(s.message.includes('لم يُنشأ معرّف جديد'));
    assert.equal(guard(f.d).checkFile().status, 'UNVERIFIED');
    assert.equal(fs.existsSync(anchor(f.d)) ? fs.readFileSync(anchor(f.d), 'utf8') : null, bad, 'الملف لم يُمَس ولم يُنشأ بديل');
    assert.equal(fs.readFileSync(pinOf(f.d), 'utf8'), pin); assert.equal(sha(path.join(f.d, 'license.rec')), lic, 'بيانات الترخيص سليمة');
    assert.ok(fs.readdirSync(f.d).every((n) => ALLOWED.has(n)), 'لا ملفات غير متوقعة: ' + fs.readdirSync(f.d));
    const out = ownerRecover(f); assert.deepEqual([out.ok, out.installationId], [true, f.id]);
    assert.equal(rec(f.d).inspect().state, 'HEALTHY'); assert.equal(guard(f.d).checkFile().status, 'STABLE');
    assert.equal(sha(path.join(f.d, 'license.rec')), lic);
  });
}

test('[فشل فك الحماية] عطل مؤقت في أداة الحماية: UNPROTECT_FAILED بلا أي تغيير، وعند عودتها يعود HEALTHY بالمعرّف نفسه', () => {
  const f = approved(); const before = fs.readFileSync(anchor(f.d), 'utf8');
  const s = rec(f.d, throwing).inspect(); assert.deepEqual([s.state, s.blocksNewTrial, s.canGenerateNewId], ['UNPROTECT_FAILED', true, false]);
  assert.equal(guard(f.d, throwing).checkFile().status, 'UNVERIFIED'); assert.equal(fs.readFileSync(anchor(f.d), 'utf8'), before);
  const ok = rec(f.d).inspect(); assert.deepEqual([ok.state, ok.installationId], ['HEALTHY', f.id]);
});

test('[فشل فك الحماية] غياب أداة الحماية لملف محمي = UNPROTECT_FAILED (لا قراءة خاطئة)', () => {
  const f = approved(); assert.equal(rec(f.d, null).inspect().state, 'UNPROTECT_FAILED');
});

test('[سلامة البيانات] قاعدة القضايا والمرفقات وسجل الترخيص: لا تتغير بايتاً واحداً عبر دورة الفقد والتلف والاسترداد كاملة', () => {
  const f = approved(); const data = tmp();
  fs.mkdirSync(path.join(data, 'documents', 'SQLite'), { recursive: true }); fs.mkdirSync(path.join(data, 'documents', 'Attachments'), { recursive: true });
  fs.writeFileSync(path.join(data, 'documents', 'SQLite', 'securecase.db'), crypto.randomBytes(8192));
  for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(data, 'documents', 'Attachments', `att-${i}.bin`), crypto.randomBytes(2048 + i));
  const before = walk(data); const lic = sha(path.join(f.d, 'license.rec'));
  fs.unlinkSync(anchor(f.d)); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  fs.writeFileSync(anchor(f.d), 'garbage'); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  assert.deepEqual(walk(data), before); assert.equal(sha(path.join(f.d, 'license.rec')), lic); assert.equal(Object.keys(before).length, 5);
});

const driver = loadSqlcipherDriver();
if (!driver.available && process.env.SCD_REQUIRE_SQLCIPHER === '1') test('محرك SQLCipher مثبّت (مطلوب في CI)', () => assert.fail('غير متوفر: ' + driver.reason));
test('[سلامة البيانات] قاعدة SQLCipher حقيقية: الملف ثابت بالبصمة، 20 صفاً، cipher_integrity_check سليم بعد دورة الاسترداد', { skip: !driver.available && 'better-sqlite3-multiple-ciphers غير مثبّتة' }, () => {
  const KEY = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'; const base = tmp();
  const files = createFsService({ documentRoot: path.join(base, 'documents'), cacheRoot: path.join(base, 'cache') }); files.ensureRoots();
  const s = createDbService({ files, driver });
  const open = () => { const { handle } = s.open({ name: 'securecase.db' }); s.exec({ handle, sql: `PRAGMA key = '${KEY}';` }); return handle; };
  let h = open(); s.exec({ handle: h, sql: 'CREATE TABLE cases (id TEXT PRIMARY KEY, title TEXT NOT NULL);' });
  for (let i = 0; i < 20; i++) s.run({ handle: h, sql: 'INSERT INTO cases VALUES (?,?)', params: [String(i), 'قضية ' + i] });
  s.close({ handle: h });
  const db = path.join(base, 'documents', 'SQLite', 'securecase.db'); const before = sha(db);
  const f = approved(); fs.unlinkSync(anchor(f.d)); rec(f.d).inspect(); assert.equal(ownerRecover(f).ok, true);
  assert.equal(sha(db), before); h = open();
  assert.equal(s.first({ handle: h, sql: 'SELECT COUNT(*) c FROM cases', params: [] }).c, 20);
  assert.deepEqual(s.all({ handle: h, sql: 'PRAGMA cipher_integrity_check;', params: [] }), []); s.close({ handle: h });
});

test('[Windows فقط] DPAPI الحقيقي: دورة استرجاع + تلف blob + استرداد', { skip: process.platform !== 'win32' && 'يتطلب Windows' }, () => {
  const real = ID.dpapiProtector(execFileSync); const d = tmp(); const gm = () => ID.defaultMachineGuid(execFileSync);
  const a = ID.fileAnchor(d, fs, { protector: real }); const id = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: gm }).resolve().installationId;
  assert.deepEqual([V.readVerifiedInstallationId({ programDataDir: d, protector: real, getMachineGuid: gm }).installationId], [id]);
  fs.writeFileSync(anchor(d), 'dpapi1:AAAA');
  const r = RC.createInstallationIdRecovery({ dir: d, getMachineGuid: gm, protector: real, ownerKeys: () => [{ publicKeyPem: OWNER.pub }] });
  assert.equal(r.inspect().state, 'UNPROTECT_FAILED');
  const { request } = r.createRecoveryRequest();
  assert.equal(r.applyRecoveryPackage(RC.signIdRecoveryPackage({ installationId: id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' }, OWNER.priv)).ok, true);
  assert.equal(r.inspect().installationId, id);
});
