import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.5: تجديد الترخيص بعد انتهاء الصلاحية — شاشة التجديد بدل الوظائف، قبول ترخيص المالك، إعادة التفعيل،
// الحفاظ على قاعدة البيانات والمرفقات والسجلات، وبلا إعادة تثبيت.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const RN = require('../../electron/lib/license-renewal.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { createLicenseImporter } = require('../../electron/lib/license-import.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const DAY = 86400000; const HOUR = 3600000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-365-'));
let seq = 0;
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

function machine({ withClock = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-365m-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(ud, { recursive: true });
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  const slots = {
    records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
    markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')],
    ledger: { records: [V.fileSlot(path.join(pd, 'license.ledger'), 'ledger-pd'), V.fileSlot(path.join(ud, 'license.ledger'), 'ledger-ud')], markers: [V.fileSlot(path.join(pd, 'ledger.mark'), 'ledger-markfile'), memSlot('lsecure'), memSlot('lreg')] },
  };
  if (withClock) slots.clock = [memSlot('clk1'), memSlot('clk2')];
  let t = T0;
  const m = { ud, pd, mem, setNow: (v) => { t = v; }, files: { rec: [path.join(pd, 'license.dat'), path.join(ud, 'license.dat')] }, backupDir: path.join(ud, 'license-backups') };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, appVersion: '2.2.6', now: () => t, programDataDir: pd, getMachineGuid: () => 'guid-3655-BBBB', ownerKeys: () => KEYS, anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')], slots }); m.id = m.svc.identity.getInstallationId(); return m; };
  return m.boot();
}
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.id, version: '2.2.6', issuedAt: iso(T0), ...o });
const at = (m, t, o = {}) => issue(m, { issuedAt: iso(t), ...o });
const bytes = (m) => m.files.rec.map((f) => fs.readFileSync(f, 'utf8'));
const activate = async (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
const expire = (m, t) => { m.setNow(t); m.svc.gate.refresh(); assert.equal(m.svc.gate.status().reason, 'EXPIRED'); };

function ui(m, text) {
  const f = path.join(tmp, `r${++seq}.scdlic.json`); fs.writeFileSync(f, text);
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [f] }) };
  const importer = createLicenseImporter({ now: () => T0 });
  const h = buildHandlers({ app: { getVersion: () => '2.2.6' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog,
    license: { gate: m.svc.gate, restore: m.svc.restore, importer, verify: m.svc.verifyLicense, renewal: m.svc.renewal } });
  const call = (ch) => h.get(ch).run({});
  return { importer, select: () => call('scd:license:renewal-select'), verify: () => call('scd:license:renewal-verify'), apply: () => call('scd:license:renewal-apply'),
    all: async () => { await call('scd:license:renewal-select'); const v = await call('scd:license:renewal-verify'); return v.outcome === 'VERIFIED' ? call('scd:license:renewal-apply') : v; } };
}

// بيانات مستخدم وهمية: قاعدة بيانات + مرفقات + سجلات (لا علاقة لها بالترخيص)
function seedUserData(m) {
  const files = {
    'db/securecasedesk.db': crypto.randomBytes(4096), 'db/securecasedesk.db-wal': crypto.randomBytes(512),
    'documents/attachments/case-12/scan.pdf': crypto.randomBytes(2048), 'documents/attachments/detainee-7/photo.jpg': crypto.randomBytes(1024),
    'logs/main.log': Buffer.from('سجل التشغيل\n'), 'secure/store.bin': crypto.randomBytes(256),
  };
  for (const [rel, b] of Object.entries(files)) { const f = path.join(m.ud, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); }
  return Object.keys(files);
}
const digest = (m, rels) => Object.fromEntries(rels.map((r) => [r, crypto.createHash('sha256').update(fs.readFileSync(path.join(m.ud, r))).digest('hex')]));

test('بعد الانتهاء: شاشة التجديد بدل وظائف النظام (القنوات التشغيلية مقفلة وقنوات التجديد مفتوحة)', async () => {
  const m = machine(); await activate(m); expire(m, T0 + 31 * DAY);
  const g = m.svc.gate;
  assert.equal(g.isAllowed(), false);
  for (const ch of ['scd:db:query', 'scd:fs:read', 'scd:print:html']) assert.throws(() => g.guardChannel(ch), (e) => e.code === 'LICENSE_REQUIRED', ch);
  for (const ch of ['scd:license:renewal-select', 'scd:license:renewal-verify', 'scd:license:renewal-apply', 'scd:license:status', 'scd:db:close']) assert.doesNotThrow(() => g.guardChannel(ch), ch);
});

test('تجديد منتهٍ: المدة تبدأ من لحظة التجديد، الأيام بين الانتهاء والتجديد لا تُحتسب، والبرنامج يعود للعمل', async () => {
  const m = machine(); await activate(m);
  const t = T0 + 45 * DAY + 5 * HOUR; expire(m, t);
  const changes = []; m.svc.gate.onChange((n, p) => changes.push([p.allowed, n.allowed]));
  const x = ui(m, at(m, t, { licenseId: 'SCD-EXP-1' }).text);
  await x.select(); const v = await x.verify();
  assert.equal(v.outcome, 'VERIFIED'); assert.equal(v.preview.mode, 'AFTER_EXPIRY'); assert.equal(v.preview.newUntil, iso(T0 + 75 * DAY));
  assert.equal(v.preview.lapsedDays, 15); assert.equal(v.status.reason, 'EXPIRED', 'التحقق والمعاينة لا يغيّران شيئاً');
  const r = await x.apply();
  assert.equal(r.outcome, 'APPLIED'); assert.equal(r.renewal.mode, 'AFTER_EXPIRY'); assert.equal(r.renewal.policy, 'RESTART_FROM_RENEWAL');
  assert.equal(r.renewal.previousUntil, iso(T0 + 30 * DAY)); assert.equal(r.renewal.newUntil, iso(T0 + 75 * DAY));
  assert.equal(r.renewal.addedDays, 30); assert.equal(r.renewal.lapsedDays, 15); assert.equal(r.renewal.totalDays, 75);
  const left = Date.parse(r.renewal.newUntil) - t; assert.ok(left > 29 * DAY && left <= 30 * DAY, 'لا يتجاوز المدة الموقَّعة من لحظة التجديد');
  const s = m.svc.gate.status();
  assert.equal(s.allowed, true); assert.equal(s.reason, 'OK'); assert.equal(s.remainingDays, 30); assert.equal(s.licenseId, 'SCD-EXP-1');
  assert.equal(s.activatedAt, iso(T0), 'تاريخ التفعيل الأول ثابت'); assert.equal(s.ownerName, 'أنس');
  assert.deepEqual(changes, [[false, true]], 'البوابة تُبلغ main فتنتقل النافذة إلى البرنامج دون إعادة تثبيت');
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:db:query'), 'وظائف البرنامج مفعّلة مجدداً');
  const e = m.svc.ledger.last(); assert.equal(e.kind, 'RENEWAL_AFTER_EXPIRY'); assert.equal(e.licenseId, 'SCD-EXP-1'); assert.equal(e.previousUntil, iso(T0 + 30 * DAY)); assert.equal(e.at, iso(t));
  assert.equal(fs.readdirSync(m.backupDir).filter((n) => n.startsWith('pre-renewal-')).length, 1, 'نسخة احتياطية قبل التجديد');
});

test('المعاينة تطابق التطبيق، ولا تكتب شيئاً على الخزنة أو الدفتر', async () => {
  const m = machine(); await activate(m); const t = T0 + 60 * DAY + 13 * HOUR; expire(m, t);
  const before = bytes(m); const text = at(m, t - HOUR, { licenseId: 'PV', days: 90 }).text;
  const p = m.svc.renewal.preview(text);
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.ledger.entries().length, 0);
  const r = m.svc.renewal.apply(text);
  for (const k of ['mode', 'policy', 'addedDays', 'lapsedDays', 'totalDays', 'previousUntil', 'newUntil']) assert.equal(r[k], p[k], k);
  m.svc.gate.refresh(); assert.equal(r.totalDays, 150); assert.equal(m.svc.gate.status().remainingDays, 90);
});

test('الحفاظ على البيانات: قاعدة البيانات والمرفقات والسجلات كما هي بعد الانتهاء والتجديد وإعادة التشغيل', async () => {
  const m = machine(); await activate(m); const rels = seedUserData(m); const h0 = digest(m, rels);
  expire(m, T0 + 40 * DAY); assert.deepEqual(digest(m, rels), h0, 'الانتهاء لا يمسّ البيانات');
  assert.equal((await ui(m, at(m, T0 + 40 * DAY, { licenseId: 'KEEP-1' }).text).all()).outcome, 'APPLIED');
  assert.deepEqual(digest(m, rels), h0, 'التجديد لا يمسّ البيانات');
  const id = m.id; m.boot();
  assert.equal(m.id, id, 'نفس التثبيت: لا إعادة تثبيت ولا معرّف جديد');
  assert.equal(m.svc.gate.status().allowed, true); assert.equal(m.svc.gate.status().licenseId, 'KEEP-1');
  assert.deepEqual(digest(m, rels), h0, 'إعادة التشغيل لا تمسّ البيانات');
  assert.ok(!/unlink|rmSync|rmdirSync/.test(read('electron/lib/license-renewal.cjs').replace(/fsImpl\.unlinkSync\(path\.join\(backupDir, old\)\)/, '')), 'لا حذف إلا تقليم النسخ الاحتياطية للترخيص');
});

test('إعادة التشغيل بعد التجديد: الحالة تبقى سارية، ثم تنتهي في موعدها الجديد', async () => {
  const m = machine(); await activate(m); const t = T0 + 50 * DAY; expire(m, t);
  await ui(m, at(m, t, { licenseId: 'RB-1' }).text).all();
  const until = m.svc.gate.status().validUntil; m.boot();
  assert.equal(m.svc.gate.status().validUntil, until); assert.equal(m.svc.gate.status().allowed, true);
  m.setNow(Date.parse(until) - 1); assert.equal(m.svc.gate.isAllowed(), true);
  m.setNow(Date.parse(until)); m.svc.gate.refresh(); assert.equal(m.svc.gate.status().reason, 'EXPIRED', 'ينتهي في موعده الجديد');
});

test('رفض أثناء الانتهاء (مزوَّر/معدَّل/تثبيت آخر/إصدار/منتهٍ/الترخيص الحالي نفسه): لا يتغيّر شيء ويبقى منتهياً', async () => {
  const m = machine(); await activate(m); const t = T0 + 35 * DAY; expire(m, t);
  const before = bytes(m); const rev = m.svc.vault.inspect().rev;
  const good = at(m, t, { licenseId: 'OK2' }); const o = JSON.parse(good.text);
  const forged = L.issueLicense({ privateKeyPem: K2.privateKeyPem, keys: [{ kid: 'k1', publicKeyPem: K2.publicKeyPem }], installationId: m.id, version: '2.2.6', issuedAt: iso(t) });
  const curId = m.svc.gate.status().licenseId;
  const cases = {
    LICENSE_SIGNATURE_INVALID: [forged.text, JSON.stringify({ ...o, record: o.record.replace('"durationDays":30', '"durationDays":300') })],
    LICENSE_INSTALLATION_MISMATCH: [at(m, t, { installationId: 'scd1-fedcba9876543210fedcba9876543210' }).text],
    LICENSE_VERSION_NOT_ALLOWED: [at(m, t, { version: '2.0.0' }).text],
    LICENSE_EXPIRED: [at(m, t - 40 * DAY).text],
    LICENSE_ALREADY_APPLIED: [at(m, t, { licenseId: curId }).text],
  };
  for (const [c, list] of Object.entries(cases)) for (const text of list) {
    const r = await ui(m, text).all();
    assert.equal(r.outcome, 'REJECTED', c); assert.equal(r.code, c, c);
  }
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.vault.inspect().rev, rev); assert.equal(m.svc.ledger.entries().length, 0);
  assert.equal(m.svc.gate.status().reason, 'EXPIRED');
  assert.ok(!fs.existsSync(m.backupDir) || fs.readdirSync(m.backupDir).length === 0, 'لا نسخة احتياطية لتجديد مرفوض');
});

test('منع التكرار بعد الانتهاء: نفس الملف لا يُطبَّق مرتين (فوراً، بعد إعادة التشغيل، وبعد انتهاء ثانٍ)', async () => {
  const m = machine(); await activate(m); const t1 = T0 + 32 * DAY; expire(m, t1);
  const a = at(m, t1, { licenseId: 'DUP-A' }).text;
  assert.equal((await ui(m, a).all()).outcome, 'APPLIED'); const until = m.svc.gate.status().validUntil;
  assert.equal((await ui(m, a).all()).code, 'LICENSE_ALREADY_APPLIED');
  m.boot(); assert.equal((await ui(m, a).all()).code, 'LICENSE_ALREADY_APPLIED');
  const t2 = Date.parse(until) + 2 * DAY; m.setNow(t2); m.svc.gate.refresh();
  const again = await ui(m, a).all(); assert.equal(again.outcome, 'REJECTED');
  assert.ok(['LICENSE_ALREADY_APPLIED', 'LICENSE_EXPIRED'].includes(again.code), again.code);
  assert.equal(m.svc.gate.status().reason, 'EXPIRED'); assert.equal(m.svc.ledger.entries().length, 1);
});

test('تسلسل: تجديد بعد الانتهاء ثم تجديد مبكر يتراكم عليه (3.6.4) ثم انتهاء وتجديد جديد', async () => {
  const m = machine(); await activate(m);
  const t1 = T0 + 40 * DAY; expire(m, t1);
  assert.equal((await ui(m, at(m, t1, { licenseId: 'S1' }).text).all()).renewal.mode, 'AFTER_EXPIRY');
  assert.equal(m.svc.gate.status().validUntil, iso(T0 + 70 * DAY));
  const t2 = T0 + 60 * DAY; m.setNow(t2);
  const r2 = await ui(m, at(m, t2, { licenseId: 'S2' }).text).all();
  assert.equal(r2.renewal.mode, 'EARLY'); assert.equal(r2.renewal.newUntil, iso(T0 + 100 * DAY));
  const t3 = T0 + 130 * DAY; expire(m, t3);
  const r3 = await ui(m, at(m, t3, { licenseId: 'S3', days: 60 }).text).all();
  assert.equal(r3.renewal.mode, 'AFTER_EXPIRY'); assert.equal(r3.renewal.newUntil, iso(T0 + 190 * DAY)); assert.equal(r3.renewal.lapsedDays, 30);
  assert.deepEqual(m.svc.ledger.entries().map((e) => e.kind), ['RENEWAL_AFTER_EXPIRY', 'RENEWAL', 'RENEWAL_AFTER_EXPIRY']);
});

test('عدم الاعتماد على ساعة الجهاز وحدها: إرجاع الساعة بعد الانتهاء يرفض التجديد دون تغيير', async () => {
  const m = machine({ withClock: true }); await activate(m);
  expire(m, T0 + 40 * DAY);
  m.setNow(T0 + 10 * DAY); m.svc.gate.refresh(); assert.equal(m.svc.gate.status().reason, 'CLOCK_ROLLBACK');
  const before = bytes(m);
  const r = await ui(m, at(m, T0 + 9 * DAY, { licenseId: 'CLK' }).text).all();
  assert.equal(r.outcome, 'REJECTED'); assert.equal(r.code, 'CLOCK_ROLLBACK');
  assert.deepEqual(bytes(m), before); assert.equal(m.svc.ledger.entries().length, 0);
  m.setNow(T0 + 40 * DAY); m.svc.gate.refresh(); assert.equal(m.svc.gate.status().reason, 'EXPIRED');
  const ok = await ui(m, at(m, T0 + 40 * DAY, { licenseId: 'CLK2' }).text).all();
  assert.equal(ok.outcome, 'APPLIED'); assert.equal(m.svc.gate.status().allowed, true);
});

test('الحدّ الأقصى الكلي ما زال مطبّقاً بعد الانتهاء', async () => {
  const m = machine(); await activate(m); const t = T0 + 40 * DAY; expire(m, t);
  const before = bytes(m);
  const r = await ui(m, at(m, t, { licenseId: 'BIG2', days: 3630 }).text).all();
  assert.equal(r.outcome, 'REJECTED'); assert.equal(r.code, 'RENEWAL_TOTAL_TOO_LONG'); assert.deepEqual(bytes(m), before);
});

test('الربط والواجهة', () => {
  assert.equal(RN.POLICY_AFTER_EXPIRY, 'RESTART_FROM_RENEWAL'); assert.equal(RN.MODE.AFTER_EXPIRY, 'AFTER_EXPIRY');
  const html = read('electron/license-gate/index.html'); const js = read('electron/license-gate/gate.js');
  assert.ok(html.includes('id="btnRenewalApply"') && html.includes('id="btnRenewal"'));
  assert.ok(!/<script>[^<]/.test(html) && !/\son[a-z]+="/i.test(html), 'CSP: لا سكربت مضمَّن');
  assert.ok(js.includes("'scd:license:renewal-apply'") && js.includes('v.preview') && js.includes('v.license.durationDays'));
  assert.ok(read('electron/ipc/license-handlers.cjs').includes('L.renewal.preview(pend.text)'));
  assert.ok(!read('electron/lib/license-renewal.cjs').includes('RENEWAL_EXPIRED'), 'مسار المنتهي لم يعد مقفلاً');
  assert.ok(!/PRIVATE KEY/.test(read('electron/lib/license-renewal.cjs') + js + html), 'لا مفتاح خاص داخل البرنامج');
});
