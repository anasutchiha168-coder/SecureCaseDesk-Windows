import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-s23-'));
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
const kinds = (m) => m.svc.history.entries().map((e) => e.kind);

test('التفعيل يسجّل BIND وACCEPT دون تكرار عند إعادة التشغيل', async () => {
  const m = await activate(); m.svc.gate.refresh(); const n = kinds(m).length;
  assert.ok(kinds(m).includes('BIND') && kinds(m).includes('ACCEPT'));
  allowedAfterReboot(m); allowedAfterReboot(m); assert.equal(kinds(m).length, n);
});
test('الرفض يُسجَّل، وإعادة الربط تُبقي التاريخ القديم وتدوّر سجل التدقيق', async () => {
  const m = await activate(); const before = m.svc.history.entries(); newId(m);
  assert.throws(() => m.svc.restore.applyRecoveryPackage(pack(m)), { code: 'LICENSE_REBIND_REQUIRED' });
  m.svc.restore.applyRecoveryPackage(pack(m, { rebind: true })); allowedAfterReboot(m);
  const after = m.svc.history.entries();
  assert.deepEqual(after.slice(0, before.length).map((e) => e.hash), before.map((e) => e.hash));
  for (const k of ['REJECT', 'REBIND']) assert.ok(kinds(m).includes(k), k);
  assert.doesNotThrow(() => m.svc.audit.entries());
});
test('العبث بالسجل يُكشف، ولا يُكتب فوقه، ولا يوقف الترخيص', async () => {
  const m = await activate(); const files = [m.ud, m.pd].map((d) => path.join(d, 'license.history'));
  for (const f of files) fs.writeFileSync(f, 'xx');
  allowedAfterReboot(m);
  assert.throws(() => m.svc.history.entries(), { code: 'LEDGER_TAMPERED' });
  for (const f of files) assert.equal(fs.readFileSync(f, 'utf8'), 'xx');
});
