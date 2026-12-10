import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.4: تجديد الترخيص قبل انتهائه — إضافة المدة إلى النهاية الحالية، منع التكرار، نسخة احتياطية، دفتر محمي.
import test from 'node:test';
import assert from 'node:assert/strict';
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
const iso = (ms) => new Date(ms).toISOString();
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-364-'));
let seq = 0;
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

function machine(nowMs = T0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-364m-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(ud, { recursive: true });
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  const slots = {
    records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
    markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')],
    ledger: { records: [V.fileSlot(path.join(pd, 'license.ledger'), 'ledger-pd'), V.fileSlot(path.join(ud, 'license.ledger'), 'ledger-ud')], markers: [V.fileSlot(path.join(pd, 'ledger.mark'), 'ledger-markfile'), memSlot('lsecure'), memSlot('lreg')] },
  };
  let t = nowMs;
  const m = { ud, pd, mem, setNow: (v) => { t = v; }, files: { rec: [path.join(pd, 'license.dat'), path.join(ud, 'license.dat')], led: [path.join(pd, 'license.ledger'), path.join(ud, 'license.ledger')], ledMark: path.join(pd, 'ledger.mark') }, backupDir: path.join(ud, 'license-backups') };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, appVersion: '2.2.6', now: () => t, programDataDir: pd, getMachineGuid: () => 'guid-3333-AAAA', ownerKeys: () => KEYS, anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')], slots }); m.id = m.svc.identity.getInstallationId(); return m; };
  return m.boot();
}
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.id, version: '2.2.6', issuedAt: iso(T0), ...o });
const bytes = (m) => m.files.rec.map((f) => fs.readFileSync(f, 'utf8'));
const activate = async (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });

// الواجهة كاملة: اختيار ← تحقق ← تطبيق
function ui(m, text) {
  const f = path.join(tmp, `r${++seq}.scdlic.json`); fs.writeFileSync(f, text);
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [f] }) };
  const importer = createLicenseImporter({ now: () => T0 });
  const h = buildHandlers({ app: { getVersion: () => '2.2.6' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog,
    license: { gate: m.svc.gate, restore: m.svc.restore, importer, verify: m.svc.verifyLicense, renewal: m.svc.renewal } });
  const call = (ch) => h.get(ch).run({});
  return { h, importer, select: () => call('scd:license:renewal-select'), verify: () => call('scd:license:renewal-verify'), apply: () => call('scd:license:renewal-apply'),
    all: async () => { await call('scd:license:renewal-select'); const v = await call('scd:license:renewal-verify'); return v.outcome === 'VERIFIED' ? call('scd:license:renewal-apply') : v; } };
}
const nowIssue = (m, t, o = {}) => issue(m, { issuedAt: iso(t), ...o });

test('تجديد مبكر: تُضاف المدة إلى النهاية الحالية فلا تضيع الأيام المتبقية، ويُسجَّل تاريخ التجديد', async () => {
  const m = machine(); await activate(m);
  const t1 = T0 + 10 * DAY; m.setNow(t1);
  const before = m.svc.gate.status(); assert.equal(before.remainingDays, 20);
  const r = await ui(m, nowIssue(m, t1, { licenseId: 'SCD-R-1' }).text).all();
  assert.equal(r.outcome, 'APPLIED');
  assert.equal(r.renewal.policy, 'STACK_ON_CURRENT_EXPIRY'); assert.equal(r.renewal.addedDays, 30); assert.equal(r.renewal.totalDays, 60);
  assert.equal(r.renewal.previousUntil, iso(T0 + 30 * DAY)); assert.equal(r.renewal.newUntil, iso(T0 + 60 * DAY)); assert.equal(r.renewal.appliedAt, iso(t1));
  const s = m.svc.gate.status();
  assert.equal(s.allowed, true); assert.equal(s.validUntil, iso(T0 + 60 * DAY)); assert.equal(s.durationDays, 60);
  assert.equal(s.remainingDays, 50, '20 المتبقية + 30 الجديدة'); assert.equal(s.licenseId, 'SCD-R-1'); assert.equal(s.activatedAt, iso(T0), 'تاريخ التفعيل الأول ثابت');
  const e = m.svc.ledger.last();
  assert.equal(e.at, iso(t1)); assert.equal(e.licenseId, 'SCD-R-1'); assert.equal(e.addedDays, 30); assert.equal(e.newUntil, iso(T0 + 60 * DAY)); assert.equal(e.seq, 1);
});

test('تجديد في آخر ساعة قبل الانتهاء ما زال مبكراً، وتجديدان متتاليان يتراكمان', async () => {
  const m = machine(); await activate(m);
  const t1 = T0 + 30 * DAY - 3600000; m.setNow(t1);
  assert.equal((await ui(m, nowIssue(m, T0 + 29 * DAY, { licenseId: 'A1' }).text).all()).outcome, 'APPLIED');
  assert.equal(m.svc.gate.status().validUntil, iso(T0 + 60 * DAY));
  assert.equal((await ui(m, nowIssue(m, t1, { licenseId: 'A2', days: 60 }).text).all()).outcome, 'APPLIED');
  const s = m.svc.gate.status(); assert.equal(s.validUntil, iso(T0 + 120 * DAY)); assert.equal(s.durationDays, 120);
  assert.equal(m.svc.ledger.entries().length, 2); assert.equal(m.svc.vault.inspect().rev, 3, 'rev: تفعيل + تجديدان');
});

test('منع التكرار: نفس الملف لا يُحتسب مرتين (فوراً، وبعد إعادة التشغيل، وبعد تجديد لاحق)', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + DAY);
  const a = nowIssue(m, T0 + DAY, { licenseId: 'SCD-A' }).text; const b = nowIssue(m, T0 + DAY, { licenseId: 'SCD-B' }).text;
  assert.equal((await ui(m, a).all()).outcome, 'APPLIED'); const until = m.svc.gate.status().validUntil;
  const again = await ui(m, a).all(); assert.equal(again.outcome, 'REJECTED'); assert.equal(again.code, 'LICENSE_ALREADY_APPLIED');
  assert.equal(m.svc.gate.status().validUntil, until, 'لا تمديد إضافي');
  m.boot(); const afterRestart = await ui(m, a).all(); assert.equal(afterRestart.code, 'LICENSE_ALREADY_APPLIED', 'بعد إعادة التشغيل');
  assert.equal((await ui(m, b).all()).outcome, 'APPLIED'); const until2 = m.svc.gate.status().validUntil;
  assert.equal((await ui(m, a).all()).code, 'LICENSE_ALREADY_APPLIED', 'ترخيص قديم بعد تجديد أحدث');
  assert.equal(m.svc.gate.status().validUntil, until2); assert.equal(m.svc.gate.status().durationDays, 90);
});

test('السقف: تجاوز مجموع المدة 3660 يوماً مرفوض ولا يغيّر شيئاً', async () => {
  const m = machine(); await activate(m);
  const before = bytes(m);
  const r = await ui(m, issue(m, { days: 3660, licenseId: 'BIG' }).text).all();
  assert.equal(r.outcome, 'REJECTED'); assert.equal(r.code, 'RENEWAL_TOTAL_TOO_LONG');
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.ledger.entries().length, 0);
});

test('أي ترخيص مرفوض (مزوَّر/معدَّل/تثبيت آخر/إصدار/منتهٍ) لا يغيّر الخزنة ولا الدفتر', async () => {
  const m = machine(); await activate(m);
  const before = bytes(m); const rev = m.svc.vault.inspect().rev;
  const good = issue(m, { licenseId: 'OK1' });
  const forged = L.issueLicense({ privateKeyPem: K2.privateKeyPem, keys: [{ kid: 'k1', publicKeyPem: K2.publicKeyPem }], installationId: m.id, version: '2.2.6', issuedAt: iso(T0) });
  const o = JSON.parse(good.text);
  const cases = {
    LICENSE_SIGNATURE_INVALID: [forged.text, JSON.stringify({ ...o, record: o.record.replace('"durationDays":30', '"durationDays":3000') })],
    LICENSE_INSTALLATION_MISMATCH: [issue(m, { installationId: 'scd1-fedcba9876543210fedcba9876543210' }).text],
    LICENSE_VERSION_NOT_ALLOWED: [issue(m, { version: '2.0.0' }).text],
    LICENSE_EXPIRED: [issue(m, { issuedAt: iso(T0 - 40 * DAY) }).text],
  };
  for (const [c, list] of Object.entries(cases)) for (const text of list) assert.equal(await code(Promise.resolve().then(() => m.svc.renewal.apply(text))), c, c);
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.vault.inspect().rev, rev); assert.equal(m.svc.ledger.entries().length, 0);
  assert.ok(!fs.existsSync(m.backupDir) || fs.readdirSync(m.backupDir).length === 0, 'لا نسخة احتياطية لتجديد مرفوض');
});

test('الترخيص المنتهي: يُحال إلى مسار 3.6.5 (AFTER_EXPIRY) وليس إلى التجديد المبكر', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + 45 * DAY); m.svc.gate.refresh();
  assert.equal(m.svc.gate.status().reason, 'EXPIRED'); const before = bytes(m);
  const r = await ui(m, nowIssue(m, T0 + 45 * DAY).text).all();
  assert.equal(r.outcome, 'APPLIED'); assert.equal(r.renewal.mode, 'AFTER_EXPIRY'); assert.equal(r.renewal.policy, 'RESTART_FROM_RENEWAL');
  assert.notDeepEqual(bytes(m), before); assert.equal(m.svc.gate.status().reason, 'OK');
});

test('لا تجديد قبل التفعيل الأول', async () => {
  const m = machine();
  assert.equal(await code(Promise.resolve().then(() => m.svc.renewal.apply(issue(m).text))), 'RENEWAL_NOT_ACTIVATED');
});

test('الإصدار المسموح يُحدَّث من الترخيص الجديد، واسم المالك والتفعيل الأول ثابتان', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + DAY);
  assert.equal(m.svc.gate.current().record.allowedVersion, '2.2.6');
  await ui(m, nowIssue(m, T0 + DAY, { version: '3.0.0', licenseId: 'V3' }).text).all();
  const rec = m.svc.gate.current().record;
  assert.equal(rec.allowedVersion, '3.0.0'); assert.equal(rec.ownerName, 'أنس'); assert.equal(rec.activatedAt, iso(T0)); assert.equal(rec.validFrom, iso(T0));
});

test('نسخة احتياطية قبل كل تجديد (تحوي السجل السابق)، وتُقلَّم إلى 20، وفشلها يوقف التجديد دون تغيير', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + DAY);
  const pre = fs.readFileSync(m.files.rec[1], 'utf8');
  const r = await ui(m, nowIssue(m, T0 + DAY, { licenseId: 'B0', days: 1 }).text).all();
  const names = fs.readdirSync(m.backupDir); assert.equal(names.length, 1); assert.equal(r.renewal.backup, names[0]);
  const b = JSON.parse(fs.readFileSync(path.join(m.backupDir, names[0]), 'utf8'));
  assert.equal(b.rev, 1); assert.equal(b.slots.userdata, pre, 'محتوى ما قبل التجديد كما هو (مشفّر)');
  for (let i = 1; i <= 24; i++) { m.setNow(T0 + DAY + i * 60000); assert.equal((await ui(m, nowIssue(m, T0 + DAY + i * 60000, { licenseId: 'B' + i, days: 1 }).text).all()).outcome, 'APPLIED'); }
  assert.equal(fs.readdirSync(m.backupDir).length, 20, 'تقليم إلى آخر 20');
  // فشل النسخ الاحتياطي ← لا تجديد
  fs.rmSync(m.backupDir, { recursive: true, force: true }); fs.writeFileSync(m.backupDir, 'ملف يسدّ المسار');
  const before = bytes(m); const n = m.svc.ledger.entries().length;
  const bad = await ui(m, nowIssue(m, T0 + DAY + 30 * 60000, { licenseId: 'BFAIL', days: 1 }).text).all();
  assert.equal(bad.outcome, 'REJECTED'); assert.equal(bad.code, 'RENEWAL_BACKUP_FAILED');
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.ledger.entries().length, n);
});

test('الدفتر المحمي: عبث/حذف/تراجع ← يُوقف التجديد (فشل مغلق) والترخيص والبوابة سليمان', async () => {
  const attempt = async (m, id) => ui(m, nowIssue(m, T0 + DAY, { licenseId: id }).text).all();
  // عبث بكل النسخ
  let m = machine(); await activate(m); m.setNow(T0 + DAY);
  await attempt(m, 'L1');
  for (const f of m.files.led) { const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.ct = Buffer.from('xx' + o.ct).toString('base64'); fs.writeFileSync(f, JSON.stringify(o)); }
  let before = bytes(m); let r = await attempt(m, 'L2');
  assert.equal(r.outcome, 'REJECTED'); assert.equal(r.code, 'LEDGER_TAMPERED'); assert.deepEqual(bytes(m), before); assert.equal(m.svc.gate.status().allowed, true);
  // حذف النسختين مع بقاء المرساة
  m = machine(); await activate(m); m.setNow(T0 + DAY); await attempt(m, 'D1');
  for (const f of m.files.led) fs.unlinkSync(f);
  before = bytes(m); r = await attempt(m, 'D2'); assert.equal(r.code, 'LEDGER_DELETED'); assert.deepEqual(bytes(m), before);
  // تراجع: استعادة نسخة أقدم من الدفتر
  m = machine(); await activate(m); m.setNow(T0 + DAY); await attempt(m, 'R1');
  const old = m.files.led.map((f) => fs.readFileSync(f, 'utf8'));
  await attempt(m, 'R2');
  m.files.led.forEach((f, i) => fs.writeFileSync(f, old[i]));
  before = bytes(m); r = await attempt(m, 'R3'); assert.equal(r.code, 'LEDGER_ROLLBACK'); assert.deepEqual(bytes(m), before);
  // تلف نسخة واحدة فقط يُرمَّم من السليمة ولا يوقف شيئاً
  m = machine(); await activate(m); m.setNow(T0 + DAY); await attempt(m, 'H1');
  fs.writeFileSync(m.files.led[0], 'عبث'); assert.equal((await attempt(m, 'H2')).outcome, 'APPLIED');
  assert.equal(m.svc.ledger.entries().length, 2);
});

test('سلسلة الدفتر: كل سجل مرتبط بتجزئة السابق، والحقول المسجَّلة كاملة', async () => {
  const { entryHash } = require('../../electron/lib/license-ledger.cjs');
  const m = machine(); await activate(m); m.setNow(T0 + DAY);
  await ui(m, nowIssue(m, T0 + DAY, { licenseId: 'C1', days: 5 }).text).all(); await ui(m, nowIssue(m, T0 + DAY, { licenseId: 'C2', days: 7 }).text).all();
  const [e1, e2] = m.svc.ledger.entries();
  assert.equal(e1.prev, '0'.repeat(64)); assert.equal(e2.prev, e1.hash); assert.equal(entryHash(e2), e2.hash);
  for (const k of ['seq', 'at', 'kind', 'licenseId', 'fileSha256', 'previousUntil', 'newUntil', 'addedDays', 'totalDays', 'vaultRev']) assert.ok(k in e2, k);
  assert.match(e2.fileSha256, /^[0-9a-f]{64}$/); assert.equal(e2.totalDays, 42);
});

test('الاستمرار: بعد إعادة التشغيل تبقى المدة الجديدة، وحالة السجل الحالي تتبع الخزنة', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + 5 * DAY);
  await ui(m, nowIssue(m, T0 + 5 * DAY, { licenseId: 'P1' }).text).all();
  const until = m.svc.gate.status().validUntil; m.boot();
  const s = m.svc.gate.status(); assert.equal(s.allowed, true); assert.equal(s.validUntil, until); assert.equal(s.durationDays, 60); assert.equal(s.licenseId, 'P1');
  m.setNow(T0 + 59 * DAY); assert.equal(m.svc.gate.status().allowed, true, 'ما زال ساري بعد 59 يوماً (كان سينتهي يوم 30)');
});

test('القناة: لا حمولة، لا تطبيق دون تحقق، لا ملف، خدمة غائبة، وتُمسح العينة بعد النجاح', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + DAY);
  const x = ui(m, nowIssue(m, T0 + DAY, { licenseId: 'H1' }).text);
  assert.equal(await code(Promise.resolve().then(() => x.h.get('scd:license:renewal-apply').validate({ durationDays: 999 }))), 'INVALID_PAYLOAD');
  assert.equal(await code(Promise.resolve().then(() => x.apply())), 'RENEWAL_NO_FILE');
  await x.select(); assert.equal(await code(Promise.resolve().then(() => x.apply())), 'RENEWAL_NOT_VERIFIED', 'لم يُتحقق منه');
  await x.verify(); const r = await x.apply(); assert.equal(r.outcome, 'APPLIED'); assert.equal(x.importer.hasPending(), false);
  assert.equal(await code(Promise.resolve().then(() => x.apply())), 'RENEWAL_NO_FILE');
  const bare = buildHandlers({ app: { getVersion: () => '2' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, license: { gate: m.svc.gate, restore: m.svc.restore, importer: createLicenseImporter() } });
  assert.equal(await code(Promise.resolve().then(() => bare.get('scd:license:renewal-apply').run({}))), 'RENEWAL_UNAVAILABLE');
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:license:renewal-apply'));
});

test('الربط والواجهة', () => {
  const { CHANNELS } = require('../../electron/channels.cjs');
  assert.equal(CHANNELS['scd:license:renewal-apply'], 3);
  for (const f of ['electron/preload.cjs', 'shims/bridge-contract.ts', 'electron/license-gate/banner.js']) assert.ok(read(f).includes("'scd:license:renewal-apply'"), f);
  assert.ok(read('electron/main.cjs').includes('renewal: licenseSvc ? licenseSvc.renewal : null'));
  assert.ok(read('electron/license-gate/banner.js').includes('تطبيق التجديد'));
  assert.ok(read('electron/lib/license-vault.cjs').includes("'scd_license_ledger'"), 'اسم محجوز لا تصل إليه الواجهة');
  assert.ok(!/PRIVATE KEY/.test(read('electron/lib/license-renewal.cjs') + read('electron/lib/license-ledger.cjs')));
});
