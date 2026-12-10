// الجزء 3.7.3.4.4 — منع إعادة بدء الفترة المجانية ومعالجة فقدان بيانات التفعيل.
// وظائف حقيقية: خدمة الترخيص الفعلية (خزنة + ربط + دفتر + بوابة + استعادة) وأقراص مؤقتة. المحاكى الوحيد: التخزين الآمن (ملف JSON).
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
const Gd = lib('license-activation-guard.cjs'); const GATE = lib('license-gate.cjs');
const { createLicenseService } = lib('license-service.cjs');

const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); const DAY = 86400000;
const made = [];
test.after(() => { for (const r of made) { try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* لا شيء */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3744-')); made.push(d); return d; };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// ── وحدة الحارس (مصادر مصطنعة + أقراص حقيقية للبقايا) ──
const cleanBinding = { inspect: () => ({ state: 'NONE', binding: null }) };
const cleanLedger = { inspect: () => ({ entries: [] }) };
const mkGuard = (o = {}) => { const dirs = [tmp(), tmp()]; return { dirs, g: Gd.createActivationGuard({ binding: cleanBinding, ledger: cleanLedger, dirs, ...o }) }; };
const coded = (c) => () => { const e = new Error(c); e.code = c; throw e; };

test('لا أي أثر: غير محجوب ويُسمح بالتفعيل الأول', () => {
  const { g } = mkGuard(); const r = g.check();
  assert.equal(r.blocked, false); assert.equal(r.canActivate, true); assert.equal(r.code, null); assert.deepEqual([...r.evidence], []);
});
test('سجل ربط قائم: محجوب ويُرجع تاريخ التفعيل الأول المحفوظ', () => {
  const first = new Date(T0).toISOString();
  const { g } = mkGuard({ binding: { inspect: () => ({ binding: { firstActivatedAt: first } }) } }); const r = g.check();
  assert.equal(r.blocked, true); assert.equal(r.canActivate, false); assert.equal(r.code, 'LICENSE_DELETED'); assert.equal(r.firstActivatedAt, first);
  assert.ok(r.evidence.includes('BINDING_RECORD')); assert.match(r.message, /استرداد/);
});
test('ربط تالف/محذوف/متراجع أو تعذّر فحصه: أثر (فشل مغلق)', () => {
  for (const c of ['LICENSE_BINDING_TAMPERED', 'LICENSE_BINDING_DELETED', 'LICENSE_BINDING_ROLLBACK', 'LICENSE_KEY_UNAVAILABLE']) {
    const { g } = mkGuard({ binding: { inspect: coded(c) } }); const r = g.check(); assert.equal(r.blocked, true, c); assert.ok(r.evidence.includes(c));
  }
});
test('دفتر التجديدات: قيود أو تلف = أثر', () => {
  assert.equal(mkGuard({ ledger: { inspect: () => ({ entries: [{ seq: 1 }] }) } }).g.check().blocked, true);
  const r = mkGuard({ ledger: { inspect: coded('LEDGER_DELETED') } }).g.check(); assert.equal(r.blocked, true); assert.ok(r.evidence.includes('LEDGER_DELETED'));
});
test('بقايا لا تُنشأ إلا بعد تفعيل: كل واحدة وحدها تحجب، في أي من المجلدين', () => {
  for (const n of Gd.TRACE_NAMES) for (const i of [0, 1]) {
    const { g, dirs } = mkGuard(); const p = path.join(dirs[i], n);
    if (n.endsWith('.json')) fs.writeFileSync(p, '{}'); else fs.mkdirSync(p);
    assert.equal(g.check().blocked, true, n);
  }
});
test('النتيجة مجمَّدة ولا تحمل مسارات ولا معرّفات، وفحصها لا يكتب شيئاً', () => {
  const { g, dirs } = mkGuard(); fs.writeFileSync(path.join(dirs[0], 'license-hint.json'), '{}');
  const before = fs.readdirSync(dirs[0]).join(); const r = g.check();
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.evidence));
  assert.equal(JSON.stringify(r).includes(dirs[0]), false); assert.equal(fs.readdirSync(dirs[0]).join(), before);
});
test('التسجيل: تحذير عند تغيّر الأثر فقط، وبلا مسارات', () => {
  const logs = []; const { g, dirs } = mkGuard({ logger: { warn: (m) => logs.push(m) } });
  g.check(); assert.equal(logs.length, 0);
  fs.mkdirSync(path.join(dirs[0], 'license-backups')); g.check(); g.check();
  assert.equal(logs.length, 1); assert.match(logs[0], /BLOCKED/); assert.equal(logs[0].includes(dirs[0]), false);
});
test('البناء يرفض معطيات ناقصة', () => {
  assert.throws(() => Gd.createActivationGuard({ dirs: ['x'] }), TypeError);
  assert.throws(() => Gd.createActivationGuard({ binding: cleanBinding, dirs: [] }), TypeError);
});

// ── تكامل حقيقي ──
function machine() {
  const root = tmp(); const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud); fs.mkdirSync(pd);
  const sf = path.join(root, 'secure.json'); const st = { now: T0 };
  const secure = { info: () => ({ available: true, backend: 'file' }),
    get: (k) => { try { const o = JSON.parse(fs.readFileSync(sf, 'utf8')); return k in o ? o[k] : null; } catch { return null; } },
    set: (k, v) => { let o = {}; try { o = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch { /* جديد */ } o[k] = v; fs.writeFileSync(sf, JSON.stringify(o)); } };
  const logs = []; const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const m = { root, ud, pd, sf, logs, st, svc: null,
    boot: () => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, secure, appVersion: '2.2.6', platform: 'linux', getMachineGuid: () => 'test-machine-guid-0001', now: () => st.now, logger }); return m.svc; },
    activate: () => m.svc.gate.activate({ ownerName: 'Test Owner', confirmed: true }),
    rm: (...rel) => { for (const r of rel) fs.rmSync(path.join(root, r), { recursive: true, force: true }); },
    dropSecure: (...keys) => { const o = JSON.parse(fs.readFileSync(sf, 'utf8')); for (const k of keys) delete o[k]; fs.writeFileSync(sf, JSON.stringify(o)); },
  };
  m.boot(); return m;
}
const VAULT_FILES = ['pd/license.dat', 'ud/license.dat', 'pd/license.mark', 'pd/license-store'];
const wipeVault = (m) => { m.rm(...VAULT_FILES); m.dropSecure('scd_license_marker'); };

test('التفعيل الأول يعمل، ويُحفظ تاريخ التفعيل الأول في الربط', async () => {
  const m = machine(); assert.equal(m.svc.gate.refresh().reason, 'NOT_ACTIVATED'); assert.equal(m.svc.gate.current().canActivate, true);
  const out = await m.activate(); assert.equal(out.outcome, 'ACTIVATED');
  assert.equal(m.svc.binding.read().firstActivatedAt, new Date(T0).toISOString());
  assert.equal(m.svc.activationGuard.check().blocked, true); // بعد التفعيل يوجد أثر (والخزنة غير فارغة فلا يؤثر)
  assert.equal(m.svc.gate.refresh().allowed, true);
});

test('إعادة تثبيت البرنامج (إقلاع جديد على نفس البيانات بعد 10 أيام): لا فترة جديدة ولا تفعيل جديد', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read();
  m.st.now = T0 + 10 * DAY; m.boot();
  const d = m.svc.gate.refresh(); assert.equal(d.allowed, true);
  const again = await m.activate(); assert.equal(again.outcome, 'ALREADY_ACTIVATED');
  const r2 = m.svc.vault.read(); assert.equal(r2.activatedAt, rec.activatedAt); assert.equal(r2.validUntil, rec.validUntil);
  assert.equal(m.svc.gate.status().remainingDays, 20);
});

test('فقدان ملف الترخيص (الخزنة والمرساة والتخزين الدائم) مع بقاء الربط: لا تفعيل ولا فترة مجانية، ويُرفض كاسترداد مطلوب', async () => {
  const m = machine(); await m.activate(); const first = m.svc.binding.read().firstActivatedAt;
  const bindSha = sha(path.join(m.pd, 'license.bind')); const bindUd = sha(path.join(m.ud, 'license.bind'));
  wipeVault(m); m.st.now = T0 + 45 * DAY; m.boot();
  const d = m.svc.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'RECOVERY_REQUIRED'); assert.equal(d.code, 'LICENSE_DELETED');
  assert.equal(d.canActivate, false); assert.equal(d.canRequestRecovery, true);
  await assert.rejects(() => m.activate(), (e) => e.code === 'ACTIVATION_NOT_ALLOWED');
  await assert.rejects(() => m.svc.activation.activate({ ownerName: 'Test Owner', confirmed: true })); // حتى تجاوز البوابة
  assert.equal(fs.existsSync(path.join(m.pd, 'license.dat')), false); assert.equal(fs.existsSync(path.join(m.ud, 'license.dat')), false);
  assert.equal(sha(path.join(m.pd, 'license.bind')), bindSha); assert.equal(sha(path.join(m.ud, 'license.bind')), bindUd); // البيانات القديمة لم تُحذف ولم تتغيّر
  assert.equal(m.svc.activationGuard.check().firstActivatedAt, first); // تاريخ التفعيل الأول محفوظ
  assert.throws(() => m.svc.gate.guardChannel('scd:db:open'), (e) => e.code === 'LICENSE_REQUIRED');
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:db:close'));
});

test('حذف الخزنة فقط (مراسٍ باقية): LICENSE_DELETED كما كان، ولا تفعيل جديد', async () => {
  const m = machine(); await m.activate(); m.rm('pd/license.dat', 'ud/license.dat', 'pd/license-store'); m.boot();
  const d = m.svc.gate.refresh(); assert.equal(d.allowed, false); assert.equal(d.canActivate, false);
  await assert.rejects(() => m.activate());
});

test('فقدان معرّف التثبيت وملفات الخزنة معاً: لا تثبيت جديد ولا تفعيل (الربط يكشف الأثر)', async () => {
  const m = machine(); await m.activate();
  wipeVault(m); m.rm('pd/install.anchor'); m.dropSecure('scd_installation_id'); m.boot();
  const d = m.svc.gate.refresh(); assert.equal(d.allowed, false); assert.equal(d.canActivate, false);
  await assert.rejects(() => m.activate());
  assert.equal(fs.existsSync(path.join(m.pd, 'license.dat')), false);
});

test('فقدان الربط والخزنة معاً مع بقاء بقايا (التلميح): لا تفعيل', async () => {
  const m = machine(); await m.activate(); m.svc.gate.refresh(); // يكتب license-hint.json
  assert.ok(fs.existsSync(path.join(m.ud, 'license-hint.json')));
  wipeVault(m); m.rm('pd/license.bind', 'ud/license.bind', 'pd/bind.mark'); m.dropSecure('scd_license_bind'); m.boot();
  const g = m.svc.activationGuard.check(); assert.equal(g.blocked, true); assert.ok(g.evidence.includes('TRACE_LICENSE_HINT_JSON'));
  const d = m.svc.gate.refresh(); assert.equal(d.allowed, false); assert.equal(d.canActivate, false);
  await assert.rejects(() => m.activate());
});

test('بيانات متعارضة: ربط تالف مع خزنة فارغة = لا تفعيل تلقائي', async () => {
  const m = machine(); await m.activate(); wipeVault(m);
  fs.writeFileSync(path.join(m.pd, 'license.bind'), 'x'); fs.writeFileSync(path.join(m.ud, 'license.bind'), 'y'); m.boot();
  const d = m.svc.gate.refresh(); assert.equal(d.allowed, false); assert.equal(d.canActivate, false);
  await assert.rejects(() => m.activate());
});

test('طلب الاسترداد يُنشأ في حالة فقدان الترخيص (مسار 3.2.6 القائم) دون تفعيل', async () => {
  const m = machine(); await m.activate(); wipeVault(m); m.boot(); m.svc.gate.refresh();
  const r = m.svc.restore.createRecoveryRequest();
  assert.equal(r.request.reason, 'LICENSE_DELETED'); assert.match(r.request.nonce, /^[0-9a-f]{32}$/);
  assert.equal(fs.existsSync(path.join(m.pd, 'license.dat')), false);
});

test('الحماية لا تمسّ التثبيت السليم: ترخيص قائم يعمل ويتجدد دون أي تأثر بالحارس', async () => {
  const m = machine(); await m.activate(); const before = m.svc.vault.inspect();
  assert.equal(before.state, 'OK'); assert.equal(m.svc.vault.read().installationId, m.svc.identity.getInstallationId());
  m.boot(); assert.equal(m.svc.gate.refresh().allowed, true);
});

test('حد معلن موثَّق: حذف كل الآثار معاً يبدو كتثبيت جديد (لا يمنعه تصميم محلي)', async () => {
  const m = machine(); await m.activate();
  for (const e of fs.readdirSync(m.root)) fs.rmSync(path.join(m.root, e), { recursive: true, force: true });
  fs.mkdirSync(m.ud); fs.mkdirSync(m.pd); m.boot();
  assert.equal(m.svc.gate.refresh().reason, 'NOT_ACTIVATED'); assert.equal(m.svc.activationGuard.check().blocked, false);
});

test('واجهة الخزنة محفوظة والبوابة بلا حارس لا تتغيّر', async () => {
  const m = machine(); for (const k of ['read', 'inspect', 'createExclusive', 'replace', 'recover']) assert.equal(typeof m.svc.vault[k], 'function', k);
  assert.equal(typeof GATE.createLicenseGate, 'function');
});
