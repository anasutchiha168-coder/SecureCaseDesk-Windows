import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الخطوة 2.2 — الاسترداد بخزنة فارغة، وإعادة الربط بمعرّف جديد
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const lib = (n) => require('../../electron/lib/' + n);
const { createLicenseService } = lib('license-service.cjs');
const RS = lib('license-restore.cjs'); const OS = lib('license-owner-signature.cjs'); const R = lib('license-record.cjs');
const S = lib('license-storage.cjs'); const M = lib('license-migration.cjs');
const K = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];
const fake = { protect: (t) => 'P:' + Buffer.from(t).toString('base64'), unprotect: (b) => Buffer.from(b.slice(2), 'base64').toString() };

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-s22-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud); fs.mkdirSync(pd);
  const mem = {}; const secure = { info: () => ({ available: true }), get: (k) => mem[k] ?? null, set: (k, v) => { mem[k] = v; } };
  const m = { ud, pd, mem, t: Date.UTC(2026, 11, 10) };
  m.boot = () => (m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, secure, platform: 'linux', appVersion: '2.2.6', now: () => m.t, getMachineGuid: () => 'guid-s22-AAAAAAAA', ownerKeys: () => KEYS,
    licenseStore: S.createProtectedStore({ dir: path.join(pd, 'license-store'), name: M.STORE_NAME, protector: fake, verify: M.verifyPayloadText }) }));
  m.boot(); return m;
}
const activate = async () => { const m = machine(); await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true }); m.orig = m.svc.vault.read(); m.t += 86400000; return m; };
const wipeVault = (m) => { for (const f of ['pd/license.dat', 'ud/license.dat', 'pd/license.mark']) fs.rmSync(path.join(m.ud, '..', f), { force: true }); delete m.mem.scd_license_marker; };
const newId = (m) => { delete m.mem.scd_installation_id; fs.rmSync(path.join(m.pd, 'install.anchor'), { force: true }); m.boot(); assert.notEqual(m.svc.identity.getInstallationId(), m.orig.installationId); };
function pack(m, o = {}) {
  const { request: q } = m.svc.restore.createRecoveryRequest();
  const record = R.serialize({ ...m.orig, installationId: q.installationId, ...o.record });
  return RS.signRecoveryPackage({ installationId: q.installationId, nonce: q.nonce, issuedAt: new Date(m.t).toISOString(), record, recordSig: OS.signPlaintext(record, K.privateKeyPem), rebind: o.rebind }, K.privateKeyPem);
}
const allowedAfterReboot = (m) => { m.boot(); const s = m.svc.gate.refresh(); assert.equal(s.allowed, true, JSON.stringify([s.reason, s.code])); };

test('خزنة فارغة: الاسترداد يُطبَّق بالتواريخ الأصلية', async () => {
  const m = await activate(); wipeVault(m); m.boot();
  assert.equal(m.svc.restore.applyRecoveryPackage(pack(m)).outcome, 'RECOVERED');
  allowedAfterReboot(m); assert.equal(m.svc.vault.read().validUntil, m.orig.validUntil);
});
test('معرّف جديد بلا إعادة ربط: رفض دون أي كتابة', async () => {
  const m = await activate(); newId(m); const f = path.join(m.pd, 'license.dat'); const before = fs.readFileSync(f, 'utf8');
  assert.throws(() => m.svc.restore.applyRecoveryPackage(pack(m)), { code: 'LICENSE_REBIND_REQUIRED' });
  assert.equal(fs.readFileSync(f, 'utf8'), before);
});
for (const wiped of [false, true]) test('معرّف جديد + إعادة ربط موقَّعة' + (wiped ? ' + خزنة فارغة' : ''), async () => {
  const m = await activate(); if (wiped) wipeVault(m); newId(m);
  assert.equal(m.svc.restore.applyRecoveryPackage(pack(m, { rebind: true })).outcome, 'RECOVERED');
  allowedAfterReboot(m);
  assert.equal(m.svc.vault.read().activatedAt, m.orig.activatedAt);
  assert.equal(m.svc.storage.readStored().record.installationId, m.svc.identity.getInstallationId());
  assert.equal(m.svc.binding.read().installationId, m.svc.identity.getInstallationId());
});
test('إضافة rebind يدوياً إلى حزمة موقَّعة: توقيع غير صالح', async () => {
  const m = await activate(); newId(m); const p = JSON.parse(pack(m)); p.rebind = true;
  assert.throws(() => m.svc.restore.applyRecoveryPackage(JSON.stringify(p)), { code: 'RECOVERY_SIGNATURE_INVALID' });
});
test('خزنة فارغة وتاريخ تفعيل مختلف: رفض', async () => {
  const m = await activate(); wipeVault(m); m.boot(); const later = lib('license-period.cjs').computePeriod(new Date(m.t).toISOString(), 30);
  assert.throws(() => m.svc.restore.applyRecoveryPackage(pack(m, { record: { activatedAt: new Date(m.t).toISOString(), validFrom: later.validFrom, validUntil: later.validUntil } })), { code: 'LICENSE_BINDING_TAMPERED' });
});
