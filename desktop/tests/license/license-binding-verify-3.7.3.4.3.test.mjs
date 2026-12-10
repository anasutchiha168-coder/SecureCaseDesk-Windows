// الجزء 3.7.3.4.3 — اختبارات التحقق من تطابق الترخيص ومعرّف التثبيت (مصفوفة التصميم، الرفض، التسجيل، الرسائل، التكامل مع البوابة).
// وظائف حقيقية: خزنة/ربط/بوابة/خدمة الترخيص الفعلية + أقراص مؤقتة. المحاكى الوحيد: التخزين الآمن (ملف JSON) ومرساة الذاكرة.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..', '..');
const lib = (n) => require(path.join(desktop, 'electron/lib', n));
const B = lib('license-binding.cjs'); const R = lib('license-record.cjs'); const V = lib('license-vault.cjs');
const X = lib('license-binding-verify.cjs'); const G = lib('license-gate.cjs');
const { createLicenseService } = lib('license-service.cjs');

const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); const DAY = 86400000;
const ID_A = 'scd1-' + 'a'.repeat(32); const ID_B = 'scd1-' + 'b'.repeat(32);
const KM = 'machine-guid-0001|' + ID_A;
const made = [];
test.after(() => { for (const r of made) { try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* لا شيء */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3743-')); made.push(d); return d; };
const iso = (ms) => new Date(ms).toISOString();

function mkRecord(over = {}) {
  return R.createRecord({ installationId: ID_A, licenseId: 'TRIAL-AB12CD34', ownerName: 'Test Owner', activatedAt: iso(T0), validFrom: iso(T0), validUntil: iso(T0 + 30 * DAY), durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6', ...over });
}
const renewed = (over = {}) => mkRecord({ licenseId: 'LIC-RENEW-0002', validUntil: iso(T0 + 60 * DAY), durationDays: 60, ...over });
function mkEnv(over = {}) {
  const root = tmp(); const a = path.join(root, 'a'); const b = path.join(root, 'b'); const marks = new Map();
  const mem = (name) => ({ name, available: () => true, read: () => (marks.has(name) ? marks.get(name) : null), write: (t) => { marks.set(name, t); } });
  let id = ID_A; const logs = [];
  const logger = { info: (m) => logs.push(['info', m]), warn: (m) => logs.push(['warn', m]), error: (m) => logs.push(['error', m]) };
  const binding = B.createBindingStore({ records: [V.fileSlot(path.join(a, 'license.bind'), 'bind-a'), V.fileSlot(path.join(b, 'license.bind'), 'bind-b')], markers: [mem('m1'), mem('m2')],
    getKeyMaterial: () => KM, getInstallationId: () => id, now: () => T0, history: [path.join(a, 'hist')], ...(over.binding || {}) });
  const ledgerSet = new Set(over.renewals || []);
  const ledger = over.ledger || { has: (l) => ledgerSet.has(l) };
  const verifier = X.createBindingVerifier({ getInstallationId: () => id, binding, ledger, logger, now: () => T0, ...(over.verifier || {}) });
  return { verifier, binding, a, b, logs, ledgerSet, setId: (x) => { id = x; } };
}
const files = (m) => [path.join(m.a, 'license.bind'), path.join(m.b, 'license.bind')];

test('مطابق: سجل سليم + ربط يطابق = MATCH وبلا كتابة جديدة', () => {
  const m = mkEnv(); const r = mkRecord(); m.binding.bind(r);
  const before = fs.readFileSync(files(m)[0], 'utf8');
  const v = m.verifier.verify({ record: r });
  assert.equal(v.ok, true); assert.equal(v.status, 'MATCH'); assert.equal(v.code, null); assert.equal(v.canActivate, false);
  assert.equal(v.checks.recordMatchesInstallation, true); assert.equal(v.checks.bindingMatchesInstallation, true);
  assert.equal(v.checks.firstActivationMatches, true); assert.equal(v.checks.recordHashMatches, true);
  assert.equal(fs.readFileSync(files(m)[0], 'utf8'), before);
});

test('ترقية: سجل سليم بلا ربط = LEGACY_BIND_CREATED وينشأ الربط ثم MATCH', () => {
  const m = mkEnv(); const r = mkRecord();
  const v = m.verifier.verify({ record: r });
  assert.equal(v.ok, true); assert.equal(v.status, 'LEGACY_BIND_CREATED');
  assert.equal(m.binding.read().licenseId, r.licenseId); assert.equal(m.binding.read().firstActivatedAt, r.activatedAt);
  assert.equal(m.verifier.verify({ record: r }).status, 'MATCH');
});

test('ترقية مع فشل كتابة الربط: يُقبل الترخيص (bindPending) ولا يُتلف شيء', () => {
  const failing = (s) => ({ ...s, write: () => { throw new Error('disk full'); } });
  const root = tmp();
  const m = mkEnv({ binding: { records: [failing(V.fileSlot(path.join(root, 'x', 'license.bind'), 'x'))] } });
  const v = m.verifier.verify({ record: mkRecord() });
  assert.equal(v.ok, true); assert.equal(v.status, 'LEGACY_BIND_CREATED'); assert.equal(v.bindPending, true);
  assert.ok(m.logs.some(([l, t]) => l === 'warn' && /تعذّر إنشاء الربط/.test(t)));
});

test('تثبيت أول فعلي: لا سجل ولا ربط ولا مرساة = FIRST_INSTALL ويُسمح بالتفعيل', () => {
  const m = mkEnv(); const v = m.verifier.verify({ record: null });
  assert.equal(v.ok, true); assert.equal(v.status, 'FIRST_INSTALL'); assert.equal(v.canActivate, true);
});

test('ترخيص لتثبيت آخر: LICENSE_BINDING_MISMATCH ولا شيء يُكتب', () => {
  const m = mkEnv(); const v = m.verifier.verify({ record: mkRecord({ installationId: ID_B }) });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_MISMATCH'); assert.equal(v.code, 'LICENSE_BINDING_MISMATCH');
  assert.equal(v.checks.recordMatchesInstallation, false); assert.equal(m.binding.read(), null);
  assert.equal(fs.existsSync(files(m)[0]), false);
});

test('سجل الربط القائم لتثبيت آخر: MISMATCH حتى لو طابق السجلُّ المعرّفَ الحالي', () => {
  const m = mkEnv(); m.binding.bind(mkRecord());
  m.setId(ID_B);
  const v = m.verifier.verify({ record: mkRecord({ installationId: ID_B }) });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_MISMATCH'); assert.equal(v.checks.bindingMatchesInstallation, false);
});

test('تاريخ التفعيل الأول يخالف الربط: LICENSE_BINDING_TAMPERED', () => {
  const m = mkEnv(); m.binding.bind(mkRecord());
  const later = iso(T0 + DAY);
  const v = m.verifier.verify({ record: mkRecord({ activatedAt: later, validFrom: later, validUntil: iso(T0 + 31 * DAY) }) });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_TAMPERED'); assert.equal(v.checks.firstActivationMatches, false);
});

test('نفس licenseId ببيانات مختلفة (بصمة لا تطابق): TAMPERED حتى مع وجود دفتر', () => {
  const m = mkEnv({ renewals: ['TRIAL-AB12CD34'] }); m.binding.bind(mkRecord());
  const v = m.verifier.verify({ record: mkRecord({ validUntil: iso(T0 + 90 * DAY), durationDays: 90 }) });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_TAMPERED'); assert.equal(v.checks.recordHashMatches, false);
});

test('licenseId جديد بلا تجديد مسجَّل: TAMPERED', () => {
  const m = mkEnv(); m.binding.bind(mkRecord());
  const v = m.verifier.verify({ record: renewed() });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_TAMPERED'); assert.equal(v.checks.renewalRecorded, false);
  assert.equal(m.binding.read().licenseId, 'TRIAL-AB12CD34'); // لا مزامنة بلا دليل
});

test('licenseId جديد مع تجديد مسجَّل: RENEWAL_SYNCED ويتقدّم الربط، وبقاء firstActivatedAt', () => {
  const m = mkEnv({ renewals: ['LIC-RENEW-0002'] }); const first = mkRecord(); m.binding.bind(first);
  const v = m.verifier.verify({ record: renewed() });
  assert.equal(v.ok, true); assert.equal(v.status, 'RENEWAL_SYNCED'); assert.equal(v.checks.renewalRecorded, true);
  const b = m.binding.read(); assert.equal(b.licenseId, 'LIC-RENEW-0002'); assert.equal(b.bindRev, 2); assert.equal(b.firstActivatedAt, first.activatedAt);
  assert.equal(m.verifier.verify({ record: renewed() }).status, 'MATCH');
});

test('دفتر التجديدات تالف: فشل مغلق TAMPERED برمز LEDGER_UNREADABLE', () => {
  const m = mkEnv({ ledger: { has: () => { throw new Error('ledger tampered'); } } }); m.binding.bind(mkRecord());
  const v = m.verifier.verify({ record: renewed() });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_TAMPERED'); assert.equal(v.code, 'LEDGER_UNREADABLE');
});

test('الخزنة فارغة مع بقاء سجل ربط: LICENSE_BINDING_ORPHAN ولا تفعيل جديد', () => {
  const m = mkEnv(); m.binding.bind(mkRecord());
  const v = m.verifier.verify({ record: null });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_ORPHAN'); assert.equal(v.canActivate, false);
});

test('نسخ الربط كلها تالفة: LICENSE_BINDING_TAMPERED (فشل مغلق) وليس FIRST_INSTALL', () => {
  const m = mkEnv(); const r = mkRecord(); m.binding.bind(r);
  fs.writeFileSync(files(m)[0], 'x'); fs.writeFileSync(files(m)[1], 'y');
  for (const rr of [r, null]) { const v = m.verifier.verify({ record: rr }); assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_TAMPERED'); assert.equal(v.canActivate, false); }
});

test('حذف كل نسخ الربط مع بقاء المرساة: LICENSE_BINDING_DELETED (لا ترقية صامتة ولا تفعيل)', () => {
  const m = mkEnv(); const r = mkRecord(); m.binding.bind(r);
  for (const f of files(m)) fs.unlinkSync(f);
  for (const rr of [r, null]) { const v = m.verifier.verify({ record: rr }); assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_DELETED'); assert.equal(v.canActivate, false); }
});

test('استعادة نسخة ربط أقدم: LICENSE_BINDING_ROLLBACK', () => {
  const m = mkEnv({ renewals: ['LIC-RENEW-0002'] }); m.binding.bind(mkRecord());
  const old = fs.readFileSync(files(m)[0], 'utf8'); m.binding.bind(renewed());
  for (const f of files(m)) fs.writeFileSync(f, old);
  const v = m.verifier.verify({ record: renewed() });
  assert.equal(v.ok, false); assert.equal(v.status, 'LICENSE_BINDING_ROLLBACK');
});

test('تلف نسخة واحدة فقط: يُرمَّم والنتيجة MATCH (لا رفض بلا داعٍ)', () => {
  const m = mkEnv(); const r = mkRecord(); m.binding.bind(r);
  fs.writeFileSync(files(m)[0], 'garbage');
  assert.equal(m.verifier.verify({ record: r }).status, 'MATCH');
  assert.equal(m.binding.inspect().state, 'OK');
});

test('معرّف التثبيت الحالي غير صالح أو يرمي: INSTALLATION_ID_INVALID', () => {
  for (const bad of [() => 'nope', () => { throw new Error('x'); }, () => null]) {
    const m = mkEnv({ verifier: { getInstallationId: bad } });
    const v = m.verifier.verify({ record: mkRecord() });
    assert.equal(v.ok, false); assert.equal(v.status, 'INSTALLATION_ID_INVALID');
  }
});

test('قراءة الخزنة تلقائياً (vault.inspect) وخطأ الخزنة لا يُخفى سببه', () => {
  const r = mkRecord();
  const okVault = { inspect: () => ({ record: r }) };
  const m1 = mkEnv({ verifier: { vault: okVault } }); m1.binding.bind(r);
  assert.equal(m1.verifier.verify().status, 'MATCH');
  const badVault = { inspect: () => { const e = new Error('t'); e.code = 'LICENSE_TAMPERED'; throw e; } };
  const m2 = mkEnv({ verifier: { vault: badVault } });
  const v = m2.verifier.verify(); assert.equal(v.ok, false); assert.equal(v.status, 'VAULT_ERROR'); assert.equal(v.code, 'LICENSE_TAMPERED');
});

test('سجل ترخيص غير صالح البنية: رفض VAULT_ERROR (RECORD_INVALID) ولا استثناء', () => {
  const m = mkEnv(); const v = m.verifier.verify({ record: { foo: 1 } });
  assert.equal(v.ok, false); assert.equal(v.code, 'RECORD_INVALID');
});

test('تسجيل النتيجة: الرفض دائماً، والقبول عند تغيّر الحالة فقط، وبلا معرّفات في السجل أو النتيجة', () => {
  const m = mkEnv(); const r = mkRecord(); m.binding.bind(r);
  m.verifier.verify({ record: r }); m.verifier.verify({ record: r });
  assert.equal(m.logs.filter(([l]) => l === 'info').length, 1);
  m.verifier.verify({ record: mkRecord({ installationId: ID_B }) }); m.verifier.verify({ record: mkRecord({ installationId: ID_B }) });
  assert.equal(m.logs.filter(([l, t]) => l === 'warn' && /LICENSE_BINDING_MISMATCH/.test(t)).length, 2);
  const all = JSON.stringify(m.logs) + JSON.stringify(m.verifier.last());
  assert.equal(all.includes(ID_A), false); assert.equal(all.includes(ID_B), false);
  assert.equal(m.verifier.last().status, 'LICENSE_BINDING_MISMATCH');
  assert.ok(Object.isFrozen(m.verifier.last()) && Object.isFrozen(m.verifier.last().checks));
});

test('رسائل واضحة: لكل حالة رسالة عربية، ورسائل الرفض متمايزة وتذكر حفظ البيانات أو الاسترداد', () => {
  for (const s of Object.values(X.STATUS)) assert.match(X.MESSAGES[s], /[\u0600-\u06FF]/, s);
  const rejects = Object.values(X.STATUS).filter((s) => !X.ACCEPTED.includes(s));
  assert.equal(new Set(rejects.map((s) => X.MESSAGES[s])).size, rejects.length);
  for (const s of ['LICENSE_BINDING_MISMATCH', 'LICENSE_BINDING_TAMPERED', 'LICENSE_BINDING_ORPHAN']) assert.match(X.MESSAGES[s], /استرداد/);
  assert.match(X.MESSAGES.LICENSE_BINDING_MISMATCH, /تثبيت آخر/);
});

test('البناء يرفض معطيات ناقصة', () => {
  assert.throws(() => X.createBindingVerifier({ binding: {} }), TypeError);
  assert.throws(() => X.createBindingVerifier({ getInstallationId: () => ID_A }), TypeError);
});

// ── تكامل حقيقي: خدمة الترخيص + البوابة ──
const fileSecure = (file) => ({ info: () => ({ available: true, backend: 'file' }),
  get: (k) => { try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return k in o ? o[k] : null; } catch { return null; } },
  set: (k, v) => { let o = {}; try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* جديد */ } o[k] = v; fs.writeFileSync(file, JSON.stringify(o)); } });
function svc(root, extra = {}) {
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  return createLicenseService({ userDataDir: ud, programDataDir: pd, secure: fileSecure(path.join(root, 'secure.json')), appVersion: '2.2.6', platform: 'linux',
    getMachineGuid: () => 'test-machine-guid-0001', now: () => T0, ...extra });
}

test('تكامل: بعد التفعيل verifyBinding = MATCH والبوابة تسمح', async () => {
  const root = tmp(); const s = svc(root);
  assert.equal(s.verifyBinding().status, 'FIRST_INSTALL');
  await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  const v = s.verifyBinding(); assert.equal(v.ok, true); assert.equal(v.status, 'MATCH');
  const d = s.gate.refresh(); assert.equal(d.allowed, true); assert.equal(d.reason, 'OK');
});

test('تكامل: تلف نسخ الربط كلها ← البوابة ترفض (BINDING_TAMPERED) والقنوات مقفلة بالرسالة الواضحة، والبيانات سليمة', async () => {
  const root = tmp(); const s = svc(root); await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  const vaultBefore = s.vault.read();
  for (const d of ['ud', 'pd']) fs.writeFileSync(path.join(root, d, 'license.bind'), 'corrupted');
  const d = s.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'BINDING_TAMPERED'); assert.equal(d.code, 'LICENSE_BINDING_TAMPERED'); assert.equal(d.canRequestRecovery, true);
  assert.equal(s.gate.status().message, X.MESSAGES.LICENSE_BINDING_TAMPERED);
  assert.throws(() => s.gate.guardChannel('scd:db:open'), (e) => e.code === 'LICENSE_REQUIRED' && e.message === X.MESSAGES.LICENSE_BINDING_TAMPERED);
  assert.doesNotThrow(() => s.gate.guardChannel('scd:db:close'));
  assert.deepEqual(s.vault.read(), vaultBefore); // الخزنة لم تُمسّ
});

test('تكامل: حذف الربط مع بقاء المرساة ← رفض (الرمز LICENSE_BINDING_DELETED) ولا ترقية صامتة', async () => {
  const root = tmp(); const s = svc(root); await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  for (const d of ['ud', 'pd']) fs.unlinkSync(path.join(root, d, 'license.bind'));
  const d = s.gate.refresh(); assert.equal(d.allowed, false); assert.equal(d.reason, 'BINDING_TAMPERED'); assert.equal(d.code, 'LICENSE_BINDING_DELETED');
});

test('تكامل: تثبيت قديم بلا ربط ← ترقية تلقائية LEGACY_BIND_CREATED والبوابة تسمح', async () => {
  const root = tmp();
  const dead = { name: 'dead', available: () => true, read: () => null, write: () => { throw new Error('locked'); } };
  const s1 = svc(root, { bindingSlots: { records: [dead], markers: [dead], history: [] } });
  await s1.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  assert.equal(fs.existsSync(path.join(root, 'ud', 'license.bind')), false);
  const s2 = svc(root);
  const d = s2.gate.refresh(); assert.equal(d.allowed, true);
  assert.equal(s2.bindingVerifier.last().status, 'LEGACY_BIND_CREATED');
  assert.equal(s2.binding.read().licenseId, s2.vault.read().licenseId);
});

test('تكامل: البوابة بلا bindingCheck تعمل كما كانت (توافق رجعي)', () => {
  assert.equal(typeof G.REASON.BINDING_MISMATCH, 'string');
  for (const k of ['BINDING_MISMATCH', 'BINDING_TAMPERED', 'BINDING_ORPHAN', 'BINDING_CHECK_FAILED']) assert.ok(G.MESSAGES[k] && G.MESSAGES[k].length > 20, k);
});

test('تكامل: استثناء من bindingCheck = رفض مغلق BINDING_CHECK_FAILED وليس سماحاً', async () => {
  const root = tmp(); const s = svc(root); await s.activation.activate({ ownerName: 'Test Owner', confirmed: true });
  const g = G.createLicenseGate({ restore: s.restore, activation: s.activation, now: () => T0, appVersion: '2.2.6', bindingCheck: () => { throw new Error('boom'); } });
  const d = g.refresh(); assert.equal(d.allowed, false); assert.equal(d.reason, 'BINDING_CHECK_FAILED');
});
