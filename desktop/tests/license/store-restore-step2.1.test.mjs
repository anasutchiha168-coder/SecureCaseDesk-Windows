import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الخطوة 2.1 — قبول الترخيص من التخزين الدائم بالشروط الأربعة فقط (قرار الخطوة 1)، وإلا استرداد إداري.
// خدمة الترخيص الحقيقية على قرص مؤقت؛ DPAPI فقط يُحاكى بحامٍ عكسي (Linux).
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
const { createLicenseService } = lib('license-service.cjs');
const { createStoreRestore } = lib('license-store-restore.cjs');
const S = lib('license-storage.cjs'); const M = lib('license-migration.cjs'); const OS = lib('license-owner-signature.cjs'); const R = lib('license-record.cjs');
const L = require(path.join(desktop, 'scripts/lib/license-issuer.cjs'));

const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); const iso = (ms) => new Date(ms).toISOString();
const K1 = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const K2 = generateOwnerKeyPair(); const OTHER = [{ kid: 'k2', publicKeyPem: K2.publicKeyPem }];
const fake = { protect: (t) => 'P:' + Buffer.from(t, 'utf8').toString('base64'), unprotect: (b) => Buffer.from(b.slice(2), 'base64').toString('utf8') };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const gens = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.gen')).sort() : []);
const made = []; test.after(() => { for (const r of made) { try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* لا شيء */ } } });

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-s21-')); made.push(root);
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  const docs = path.join(ud, 'documents'); fs.mkdirSync(docs, { recursive: true }); fs.writeFileSync(path.join(docs, 'cases.db'), 'DB'); fs.writeFileSync(path.join(docs, 'a.pdf'), 'ATT');
  const mem = {}; const secure = { info: () => ({ available: true, backend: 't' }), get: (k) => (k in mem ? mem[k] : null), set: (k, v) => { mem[k] = v; } };
  const sd = path.join(pd, 'license-store');
  let t = T0; const m = { root, ud, pd, sd, docs, mem, get t() { return t; }, setNow: (v) => { t = v; }, advance: (d) => { t += d; } };
  m.store = () => S.createProtectedStore({ dir: sd, name: M.STORE_NAME, protector: fake, verify: M.verifyPayloadText });
  m.boot = (o = {}) => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, secure, platform: 'linux', appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-s21-AAAAAAAA', ownerKeys: () => KEYS, licenseStore: m.store(), ...o }); return m.svc; };
  m.boot(); return m;
}
const activate = (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.svc.identity.getInstallationId(), version: '2.2.6', issuedAt: iso(m.t), ...o });
const wipeVault = (m) => { for (const f of ['pd/license.dat', 'ud/license.dat', 'pd/license.mark']) fs.rmSync(path.join(m.root, f), { force: true }); for (const k of Object.keys(m.mem)) delete m.mem[k]; };
const docsSnap = (m) => Object.fromEntries(fs.readdirSync(m.docs).map((f) => [f, sha(path.join(m.docs, f))]));
async function signedMachine() { const m = machine(); await activate(m); m.svc.gate.refresh(); m.advance(5 * DAY); assert.ok(m.svc.renewal.apply(issue(m, { licenseId: 'SCD-S21-1' }).text)); return m; }

// ── تكامل: خدمة حقيقية ──
test('ترخيص موقَّع سليم + الخزنة محذوفة: يُستعاد تلقائياً بنفس السجل حرفياً (لا تمديد ولا ثلاثين يوماً جديدة)', async () => {
  const m = await signedMachine(); const orig = m.svc.vault.read(); const before = docsSnap(m);
  wipeVault(m); m.advance(DAY); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, true, JSON.stringify(s));
  const now = m.svc.vault.read(); for (const k of Object.keys(orig)) assert.equal(now[k], orig[k], k);
  assert.equal(m.svc.storeRestoreRefusal(), null); assert.deepEqual(docsSnap(m), before);
});
test('ترخيص تجريبي بلا توقيع المالك: يُرفض (شرط 1) ⇒ LICENSE_DELETED ⇒ استرداد إداري، ولا تفعيل جديد', async () => {
  const m = machine(); await activate(m); const g = gens(m.sd).map((f) => sha(path.join(m.sd, f))); const before = docsSnap(m);
  wipeVault(m); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, false); assert.equal(s.reason, 'RECOVERY_REQUIRED'); assert.equal(s.code, 'LICENSE_DELETED');
  assert.equal(m.svc.storeRestoreRefusal().condition, 1); assert.equal(m.svc.storeRestoreRefusal().code, 'SIGNATURE_MISSING');
  m.advance(40 * DAY); await assert.rejects(() => activate(m));
  assert.deepEqual(gens(m.sd).map((f) => sha(path.join(m.sd, f))), g, 'التخزين الدائم لم يُمسّ'); assert.deepEqual(docsSnap(m), before);
});
test('التجديد يحفظ ملف الترخيص الموقَّع كإثبات في نسختين (ProgramData + userData)', async () => {
  const m = await signedMachine(); const id = m.svc.vault.read().licenseId;
  for (const d of [m.pd, m.ud]) assert.ok(fs.existsSync(path.join(d, 'license-proofs', `${id}.lic`)), d);
});
test('حذف الإثبات الموقَّع: يُرفض (شرط 1 SIGNATURE_MISSING) ⇒ استرداد إداري', async () => {
  const m = await signedMachine(); wipeVault(m); for (const d of [m.pd, m.ud]) fs.rmSync(path.join(d, 'license-proofs'), { recursive: true, force: true });
  m.boot(); assert.equal(m.svc.gate.refresh().allowed, false); assert.equal(m.svc.storeRestoreRefusal().code, 'SIGNATURE_MISSING');
});
test('إثبات معدَّل (تمديد مزوَّر داخل الملف): يُرفض (شرط 1 SIGNATURE_INVALID)', async () => {
  const m = await signedMachine(); const id = m.svc.vault.read().licenseId; wipeVault(m);
  for (const d of [m.pd, m.ud]) { const f = path.join(d, 'license-proofs', `${id}.lic`); const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.record = o.record.replace(/"durationDays":\d+/, '"durationDays":999'); fs.writeFileSync(f, JSON.stringify(o)); }
  m.boot(); assert.equal(m.svc.gate.refresh().allowed, false); assert.equal(m.svc.storeRestoreRefusal().code, 'SIGNATURE_INVALID');
});
test('توقيع لا يطابق مفاتيح البرنامج: يُرفض (شرط 1)', async () => {
  const m = await signedMachine(); wipeVault(m); m.boot({ ownerKeys: () => OTHER }); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, false); assert.equal(m.svc.storeRestoreRefusal().condition, 1); assert.equal(m.svc.storeRestoreRefusal().code, 'SIGNATURE_INVALID');
});
test('ترخيص موقَّع لكنه منتهٍ: يُرفض (شرط 2) ويُطلب استرداد إداري؛ البيانات محفوظة', async () => {
  const m = await signedMachine(); const until = Date.parse(m.svc.vault.read().validUntil); const before = docsSnap(m);
  wipeVault(m); m.setNow(until + DAY); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, false); assert.equal(s.code, 'LICENSE_DELETED'); assert.equal(m.svc.storeRestoreRefusal().condition, 2); assert.equal(m.svc.storeRestoreRefusal().code, 'EXPIRED');
  assert.deepEqual(docsSnap(m), before);
});
test('الإصدار الحالي غير مسموح في الترخيص: يُرفض (شرط 2)', async () => {
  const m = await signedMachine(); wipeVault(m); m.boot({ appVersion: '9.0.0' }); m.svc.gate.refresh();
  assert.equal(m.svc.storeRestoreRefusal().condition, 2); assert.equal(m.svc.storeRestoreRefusal().code, 'VERSION_NOT_ALLOWED');
});
test('التخزين الدائم تالف بالكامل: فشل مغلق (شرط 4) ولا يُكتب فوقه', async () => {
  const m = await signedMachine(); for (const f of gens(m.sd)) fs.writeFileSync(path.join(m.sd, f), 'xx'); const g = gens(m.sd).map((f) => sha(path.join(m.sd, f)));
  wipeVault(m); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, false); assert.equal(s.code, 'LICENSE_DELETED'); assert.equal(m.svc.storeRestoreRefusal().condition, 4);
  assert.deepEqual(gens(m.sd).map((f) => sha(path.join(m.sd, f))), g);
});
test('تثبيت أول حقيقي (لا تخزين ولا آثار): التفعيل الأول يعمل كما كان', async () => {
  const m = machine(); const r = await activate(m); assert.ok(r.outcome); assert.equal(m.svc.gate.refresh().allowed, true);
});

// ── وحدة: كل شرط على حدة بمصادر مصطنعة وسجل موقَّع حقيقي ──
async function signedSample() { const m = await signedMachine(); const st = m.svc.storage.readStored(); assert.ok(st.ok); const texts = m.svc.proofs.read(st.record.licenseId); assert.equal(texts.length, 2); return { m, st, texts }; }
function mk(st, id, over = {}, texts = mk.texts) {
  const rec = st.record; const sha256 = crypto.createHash('sha256').update(R.serialize(rec), 'utf8').digest('hex');
  const base = {
    storage: { enabled: true, readStored: () => st }, proofs: { read: () => texts }, getInstallationId: () => id, ownerKeys: () => KEYS, appVersion: '2.2.6',
    binding: { inspect: () => ({ state: 'OK', binding: { installationId: id, licenseId: rec.licenseId, recordSha256: sha256, firstActivatedAt: rec.activatedAt, boundAt: rec.validFrom } }) },
    ledger: { inspect: () => ({}), last: () => ({ licenseId: rec.licenseId, at: rec.validFrom, newUntil: rec.validUntil }) },
    clock: { peek: () => ({ ok: true, state: 'PRESENT', time: Date.parse(rec.validFrom) }) },
    now: () => Date.parse(rec.validFrom) + DAY,
  };
  return createStoreRestore({ ...base, ...over }).evaluate();
}
test('وحدة: كل الشروط سليمة ⇒ قبول', async () => { const { m, st, texts } = await signedSample(); mk.texts = texts; const r = mk(st, m.svc.identity.getInstallationId()); assert.equal(r.ok, true); });
test('وحدة: رفض كل شرط على حدة (لا قبول عند تعذّر أي فحص)', async () => {
  const { m, st, texts } = await signedSample(); mk.texts = texts; const id = m.svc.identity.getInstallationId(); const rec = st.record; const throws = (c) => () => { const e = new Error(c); e.code = c; throw e; };
  const cases = [
    [1, 'SIGNATURE_MISSING', { proofs: { read: () => [] } }],
    [1, 'SIGNATURE_INVALID', { ownerKeys: () => OTHER }],
    [3, 'INSTALLATION_MISMATCH', { getInstallationId: () => 'other-install' }],
    [3, 'LICENSE_BINDING_TAMPERED', { binding: { inspect: throws('LICENSE_BINDING_TAMPERED') } }],
    [4, 'FIRST_ACTIVATION_MISMATCH', { binding: { inspect: () => ({ binding: { installationId: id, licenseId: rec.licenseId, recordSha256: 'x', firstActivatedAt: '2020-01-01T00:00:00.000Z', boundAt: rec.validFrom } }) } }],
    [4, 'BINDING_RECORD_MISMATCH', { binding: { inspect: () => ({ binding: { installationId: id, licenseId: 'OLD', recordSha256: 'x', firstActivatedAt: rec.activatedAt, boundAt: rec.validFrom } }) } }],
    [4, 'OLDER_THAN_LAST_RENEWAL', { ledger: { inspect: () => ({}), last: () => ({ licenseId: 'NEWER', at: rec.validFrom, newUntil: rec.validUntil }) } }],
    [4, 'OLDER_THAN_LAST_RENEWAL', { ledger: { inspect: () => ({}), last: () => ({ licenseId: rec.licenseId, at: rec.validFrom, newUntil: '2099-01-01T00:00:00.000Z' }) } }],
    [4, 'LEDGER_TAMPERED', { ledger: { inspect: throws('LEDGER_TAMPERED'), last: () => null } }],
    [4, 'STORE_UNREADABLE', { storage: { enabled: true, readStored: () => ({ ok: false }) } }],
    [2, 'CLOCK_MARK_TAMPERED', { clock: { peek: () => ({ ok: false, code: 'CLOCK_MARK_TAMPERED' }) } }],
    [2, 'CLOCK_ROLLBACK', { now: () => Date.parse(rec.validFrom) - 2 * DAY }],
    [2, 'NO_TRUSTED_TIME', { binding: { inspect: () => ({ state: 'NONE', binding: null }) }, ledger: { inspect: () => ({}), last: () => null }, clock: { peek: () => ({ ok: true, state: 'ABSENT', time: 0 }) } }],
    [2, 'EXPIRED', { now: () => Date.parse(rec.validUntil) + 1 }],
    [2, 'VERSION_NOT_ALLOWED', { appVersion: '9.0.0' }],
  ];
  for (const [cond, code, over] of cases) { const r = mk(st, id, over); assert.equal(r.ok, false, code); assert.equal(r.condition, cond, code); assert.equal(r.code, code); }
});
