import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.2: التحقق من الترخيص الجديد قبل أي تطبيق — قبول الصحيح ورفض المزوَّر/المعدَّل/غير المطابق/المنتهي/غير المصرح بالإصدار.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { createLicenseImporter } = require('../../electron/lib/license-import.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const OTHER_ID = 'scd1-fedcba9876543210fedcba9876543210';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-362-'));
let seq = 0;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function machine(ownerKeys = () => KEYS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-362m-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(ud, { recursive: true });
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  let t = T0;
  const svc = createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: () => t, programDataDir: pd, getMachineGuid: () => 'guid-3333-AAAA', ownerKeys,
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
      markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
  });
  const files = () => { const o = {}; for (const d of [ud, pd]) { if (!fs.existsSync(d)) continue; for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isFile()) o[f] = sha(f); } } return o; };
  return { svc, files, setNow: (v) => { t = v; }, id: svc.identity.getInstallationId() };
}
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.id, version: '2.2.6', issuedAt: new Date(T0).toISOString(), ...o });

// تدفق كامل كما تراه الواجهة: اختيار (3.6.1) ثم تحقق (3.6.2)
function flow(m, text) {
  const f = path.join(tmp, `l${++seq}.scdlic.json`); fs.writeFileSync(f, text);
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [f] }) };
  const importer = createLicenseImporter({ now: () => T0 });
  const h = buildHandlers({ app: { getVersion: () => '2.2.6' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog, license: { gate: m.svc.gate, restore: m.svc.restore, importer, verify: m.svc.verifyLicense } });
  return { importer, h, select: () => h.get('scd:license:renewal-select').run({}), verify: () => h.get('scd:license:renewal-verify').run({}) };
}
const run = async (m, text) => { const x = flow(m, text); await x.select(); return { ...x, res: await x.verify() }; };
const tamper = (text, fn) => { const o = JSON.parse(text); fn(o); return JSON.stringify(o, null, 2); };

test('قبول ترخيص صحيح صادر عن المالك: بيانات آمنة بلا معرّف تثبيت، ولا تطبيق', async () => {
  const m = machine(); await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  const before = m.files(); const st = JSON.stringify(m.svc.gate.status());
  const { res, importer } = await run(m, issue(m, { licenseId: 'SCD-TEST-0001' }).text);
  assert.equal(res.outcome, 'VERIFIED'); assert.equal(res.applied, false);
  assert.equal(res.license.licenseId, 'SCD-TEST-0001'); assert.equal(res.license.durationDays, 30); assert.equal(res.license.allowedVersion, '2.2.6'); assert.equal(res.license.kid, 'k1');
  assert.equal(res.license.validUntil, new Date(T0 + 30 * DAY).toISOString());
  assert.ok(!JSON.stringify(res).includes(m.id), 'لا تسريب لمعرّف التثبيت الخام');
  assert.equal(importer.getVerified().licenseId, 'SCD-TEST-0001');
  assert.equal(JSON.stringify(m.svc.gate.status()), st, 'الترخيص الحالي لم يتغيّر');
  assert.deepEqual(m.files(), before, 'لا كتابة على ملفات الترخيص');
});

test('رفض الترخيص المزوَّر (مفتاح غير معتمد) والمعدَّل (سجل أو توقيع)', async () => {
  const m = machine();
  const forged = L.issueLicense({ privateKeyPem: K2.privateKeyPem, keys: [{ kid: 'k1', publicKeyPem: K2.publicKeyPem }], installationId: m.id, version: '2.2.6', issuedAt: new Date(T0).toISOString() });
  const good = issue(m).text;
  const cases = {
    'مزوَّر بمفتاح آخر': forged.text,
    'تعديل معرّف الترخيص': tamper(good, (o) => { o.record = o.record.replace(/"licenseId":"[^"]+"/, '"licenseId":"SCD-HACKED"'); }),
    'تعديل المدة': tamper(good, (o) => { o.record = o.record.replace('"durationDays":30', '"durationDays":3000'); }),
    'تعديل الإصدار المسموح': tamper(good, (o) => { o.record = o.record.replace('"allowedVersion":"2.2.6"', '"allowedVersion":"9.9.9"'); }),
    'تعديل التوقيع': tamper(good, (o) => { const b = Buffer.from(o.recordSig, 'base64'); b[0] ^= 1; o.recordSig = b.toString('base64'); }),
    'توقيع من سجل آخر': tamper(good, (o) => { o.recordSig = issue(m, { licenseId: 'SCD-OTHER' }).file.recordSig; }),
  };
  for (const [name, text] of Object.entries(cases)) {
    const { res, importer } = await run(m, text);
    assert.equal(res.outcome, 'REJECTED', name); assert.equal(res.code, 'LICENSE_SIGNATURE_INVALID', name);
    assert.equal(importer.hasPending(), false, 'يُمسح الملف المرفوض: ' + name); assert.equal(importer.getVerified(), null, name);
  }
});

test('رفض الترخيص المرتبط بتثبيت آخر', async () => {
  const m = machine();
  const { res } = await run(m, issue(m, { installationId: OTHER_ID }).text);
  assert.equal(res.outcome, 'REJECTED'); assert.equal(res.code, 'LICENSE_INSTALLATION_MISMATCH');
});

test('التواريخ: منتهٍ مرفوض، لم يبدأ بعد مرفوض، وبداية اليوم مقبولة', async () => {
  const m = machine();
  assert.equal((await run(m, issue(m, { issuedAt: new Date(T0 - 40 * DAY).toISOString() }).text)).res.code, 'LICENSE_EXPIRED');
  assert.equal((await run(m, issue(m, { issuedAt: new Date(T0 + 3 * DAY).toISOString() }).text)).res.code, 'LICENSE_NOT_YET_VALID');
  assert.equal((await run(m, issue(m, { issuedAt: new Date(T0 - 29 * DAY).toISOString() }).text)).res.outcome, 'VERIFIED');
  for (const days of [7, 30, 90]) { // مدد مختلفة تُقبل وتُحسب نهايتها من الملف الموقّع
    const r = (await run(m, issue(m, { days }).text)).res;
    assert.equal(r.outcome, 'VERIFIED'); assert.equal(r.license.durationDays, days); assert.equal(r.license.validUntil, new Date(T0 + days * DAY).toISOString());
  }
});

test('الإصدار: غير المشمول مرفوض والمشمول مقبول', async () => {
  const m = machine();
  const low = (await run(m, issue(m, { version: '2.0.0' }).text)).res;
  assert.equal(low.outcome, 'REJECTED'); assert.equal(low.code, 'LICENSE_VERSION_NOT_ALLOWED');
  for (const v of ['2.2.6', '3.0.0', '9.9.9']) assert.equal((await run(m, issue(m, { version: v }).text)).res.outcome, 'VERIFIED', v);
});

test('بلا مفاتيح عامة: كل شيء مرفوض (فشل مغلق)', async () => {
  const m = machine(() => []);
  const { res } = await run(m, issue(m).text);
  assert.equal(res.outcome, 'REJECTED'); assert.equal(res.code, 'LICENSE_KEYS_UNAVAILABLE');
});

test('القناة: بلا ملف مختار، وبلا خدمة تحقق، والقناة مفتوحة قبل التفعيل وبعد الانتهاء', async () => {
  const m = machine();
  const mk = (extra) => buildHandlers({ app: { getVersion: () => '2' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, license: { gate: m.svc.gate, restore: m.svc.restore, ...extra } });
  const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
  assert.equal(await acode(Promise.resolve().then(() => mk({ importer: createLicenseImporter(), verify: m.svc.verifyLicense }).get('scd:license:renewal-verify').run({}))), 'RENEWAL_NO_FILE');
  assert.equal(await acode(Promise.resolve().then(() => mk({}).get('scd:license:renewal-verify').run({}))), 'RENEWAL_UNAVAILABLE');
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:license:renewal-verify'), 'قبل التفعيل');
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true }); m.setNow(T0 + 45 * DAY); m.svc.gate.refresh();
  assert.equal(m.svc.gate.status().reason, 'EXPIRED');
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:license:renewal-verify'), 'بعد الانتهاء');
  // ترخيص جديد صالح يُقبل تحقّقاً والبرنامج ما زال منتهياً (التطبيق = 3.6.5)
  const { res } = await run(m, issue(m, { issuedAt: new Date(T0 + 45 * DAY).toISOString() }).text);
  assert.equal(res.outcome, 'VERIFIED'); assert.equal(m.svc.gate.status().reason, 'EXPIRED');
});

test('الربط: القناة في channels/preload/bridge-contract والواجهتان والتركيب في main', () => {
  const { CHANNELS } = require('../../electron/channels.cjs');
  assert.equal(CHANNELS['scd:license:renewal-verify'], 3);
  for (const f of ['electron/preload.cjs', 'shims/bridge-contract.ts', 'electron/license-gate/gate.js', 'electron/license-gate/banner.js']) assert.ok(read(f).includes("'scd:license:renewal-verify'"), f);
  assert.ok(read('electron/main.cjs').includes('verify: licenseSvc ? licenseSvc.verifyLicense : null'));
  assert.ok(!/PRIVATE KEY/.test(read('electron/ipc/license-handlers.cjs')));
});
