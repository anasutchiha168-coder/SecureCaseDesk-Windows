// 3.7.3.2.4.4 — معالجة فقدان معرّف التثبيت أو تلفه (اختبار الوظيفة الأساسية فقط؛ الشامل في 3.7.3.2.4.5)
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const RC = require('../../electron/lib/installation-id-recovery.cjs');
const S = require('../../electron/lib/installation-id-stability.cjs');
const V = require('../../electron/lib/installation-id-verifier.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const GUID = 'test-machine-guid-1';
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37324d-'));
const keys = () => { const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); return { pub: publicKey.export({ type: 'spki', format: 'pem' }), priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) }; };
const OWNER = keys();
const mkInstall = () => { const d = tmp(); const a = ID.fileAnchor(d, fs, { protector: fake }); const r = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: () => GUID }).resolve(); return { d, id: r.installationId }; };
const rec = (d, extra = {}) => RC.createInstallationIdRecovery({ dir: d, getMachineGuid: () => GUID, protector: fake, ownerKeys: () => [{ publicKeyPem: OWNER.pub }], ...extra });
const anchor = (d) => path.join(d, 'install.anchor');
// سجل التدقيق يُستثنى لأنه يتزايد عمداً
const snap = (d) => fs.readdirSync(d).filter((n) => n !== 'installation-id-recovery.log').sort().map((n) => n + ':' + (fs.statSync(path.join(d, n)).isFile() ? fs.readFileSync(path.join(d, n), 'utf8') : 'dir')).join('|');
const withPin = () => { const f = mkInstall(); S.createStabilityGuard({ dir: f.d, getMachineGuid: () => GUID, protector: fake }).checkFile(); return f; };

test('معرّف سليم: HEALTHY بلا أي كتابة ولا حجر', () => {
  const f = mkInstall(); const before = snap(f.d);
  const r = rec(f.d).inspect();
  assert.deepEqual([r.state, r.recoveryRequired, r.blocksNewTrial, r.installationId], ['HEALTHY', false, false, f.id]);
  assert.equal(snap(f.d), before);
});

test('فقدان الملف مع أثر سابق (install.approved أو بيانات ترخيص): RECOVERY_REQUIRED بلا معرّف بديل ولا فترة جديدة', () => {
  const f = withPin(); fs.unlinkSync(anchor(f.d)); const pin = fs.readFileSync(path.join(f.d, 'install.approved'), 'utf8');
  const r = rec(f.d).inspect();
  assert.deepEqual([r.state, r.recoveryRequired, r.blocksNewTrial, r.canGenerateNewId], ['MISSING', true, true, false]);
  assert.match(r.message, /لم يُنشأ معرّف جديد ولم تبدأ فترة تفعيل جديدة/);
  assert.ok(!fs.existsSync(anchor(f.d)), 'لم يُنشأ ملف معرّف');
  assert.equal(fs.readFileSync(path.join(f.d, 'install.approved'), 'utf8'), pin, 'المعتمد سليم');
  const g = mkInstall(); fs.unlinkSync(anchor(g.d)); // أثر ترخيص فقط
  assert.equal(rec(g.d, { hasLicenseData: () => true }).inspect().state, 'MISSING');
  assert.equal(rec(g.d, { hasLicenseData: () => { throw new Error('x'); } }).inspect().state, 'MISSING', 'الشك = أثر (فشل مغلق)');
});

test('لا ملف ولا أي أثر: FRESH_INSTALL ولا يُنشأ شيء', () => {
  const d = path.join(tmp(), 'none'); const r = rec(d).inspect();
  assert.deepEqual([r.state, r.recoveryRequired, r.blocksNewTrial, r.canGenerateNewId], ['FRESH_INSTALL', false, false, false]);
  assert.ok(!fs.existsSync(d));
});

test('تلف الملف وفشل فك الحماية: يُكتشف، الأصل لا يتغيّر، ونسخة الحجر لا تتكرر', () => {
  const f = mkInstall(); const events = [];
  fs.writeFileSync(anchor(f.d), 'dpapi1:' + Buffer.from('junk').toString('base64')); // blob لا يُفك إلى JSON صالح
  const bad = fs.readFileSync(anchor(f.d), 'utf8'); const r1 = rec(f.d, { onEvent: (e) => events.push(e) }).inspect();
  assert.deepEqual([r1.state, r1.recoveryRequired, r1.blocksNewTrial], ['CORRUPT', true, true]);
  assert.equal(fs.readFileSync(anchor(f.d), 'utf8'), bad, 'الأصل لم يُمَس');
  const q = fs.readdirSync(path.join(f.d, 'installation-id-quarantine')); assert.equal(q.length, 1);
  assert.equal(fs.readFileSync(path.join(f.d, 'installation-id-quarantine', q[0]), 'utf8'), bad);
  rec(f.d).inspect(); assert.equal(fs.readdirSync(path.join(f.d, 'installation-id-quarantine')).length, 1);
  assert.equal(events.at(-1).kind, 'ID_RECOVERY_REQUIRED');
  const throwing = { protect: fake.protect, unprotect: () => { throw new Error('dpapi'); } };
  assert.equal(rec(f.d, { protector: throwing }).inspect().state, 'UNPROTECT_FAILED');
  const m = mkInstall(); const rm = rec(m.d, { getMachineGuid: () => 'another-machine-guid' }).inspect(); // سجل سليم من جهاز آخر
  assert.deepEqual([rm.state, rm.recoveryRequired, rm.blocksNewTrial], ['MACHINE_MISMATCH', true, true]);
});

test('طلب الاسترداد: يرفض إن كان المعرّف سليماً، ثابت nonce، ولا يكشف بصمة الجهاز الخام', () => {
  const ok = mkInstall(); assert.throws(() => rec(ok.d).createRecoveryRequest(), { code: 'RECOVERY_NOT_NEEDED' });
  const f = withPin(); fs.unlinkSync(anchor(f.d)); const r = rec(f.d);
  const a = r.createRecoveryRequest(); const b = r.createRecoveryRequest();
  assert.equal(a.request.nonce, b.request.nonce); assert.equal(a.request.reason, 'MISSING');
  assert.ok(!a.text.includes(GUID) && !('tag' in a.request));
  fs.writeFileSync(r.requestFile, fs.readFileSync(r.requestFile, 'utf8').replace(a.request.nonce, 'a'.repeat(32))); // عبث بالطلب المعلَّق
  assert.notEqual(r.createRecoveryRequest().request.nonce, a.request.nonce);
});

test('حزمة المالك الموقَّعة تعيد المعرّف الأصلي، وتُتحقَّق بالقراءة، وتُحدّث المعتمد، وتحتفظ بالحجر', () => {
  const f = withPin(); const guard = S.createStabilityGuard({ dir: f.d, getMachineGuid: () => GUID, protector: fake });
  fs.writeFileSync(anchor(f.d), 'dpapi1:' + Buffer.from('junk').toString('base64'));
  const r = rec(f.d, { guard }); const { request } = r.createRecoveryRequest();
  const sign = (o = {}) => RC.signIdRecoveryPackage({ installationId: f.id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z', ...o }, OWNER.priv);
  const before = snap(f.d);
  const other = keys(); // رفض: توقيع مفتاح غير المالك / nonce مختلف / حزمة معدَّلة / سليم لا يحتاج
  for (const [pkg, code] of [
    [RC.signIdRecoveryPackage({ installationId: f.id, nonce: request.nonce, machineHash: request.machineHash, issuedAt: '2026-12-10T08:00:00.000Z' }, other.priv), 'RECOVERY_SIGNATURE_INVALID'],
    [sign({ nonce: 'b'.repeat(32) }), 'RECOVERY_REQUEST_MISMATCH'],
    [sign().replace(f.id, 'scd1-' + '0'.repeat(32)), 'RECOVERY_SIGNATURE_INVALID'],
    ['{not json', 'RECOVERY_PACKAGE_INVALID'],
  ]) { assert.deepEqual(r.applyRecoveryPackage(pkg), { ok: false, code }); assert.equal(snap(f.d), before, 'الرفض لا يغيّر شيئاً'); }
  const out = r.applyRecoveryPackage(sign());
  assert.deepEqual([out.ok, out.installationId, out.previousState, out.pinReplaced], [true, f.id, 'CORRUPT', true]);
  const v = V.readVerifiedInstallationId({ programDataDir: f.d, protector: fake, getMachineGuid: () => GUID });
  assert.deepEqual([v.ok, v.installationId], [true, f.id]); // يطابق صيغة وختم 3.7.3.2.2/4.2
  assert.equal(rec(f.d).inspect().state, 'HEALTHY'); assert.equal(guard.checkFile().status, 'STABLE');
  assert.ok(!fs.existsSync(r.requestFile) && fs.readdirSync(r.quarantineDir).length === 1);
  assert.deepEqual(r.applyRecoveryPackage(sign()), { ok: false, code: 'RECOVERY_NOT_NEEDED' }, 'لا تُقبل حزمة لمعرّف سليم');
});
