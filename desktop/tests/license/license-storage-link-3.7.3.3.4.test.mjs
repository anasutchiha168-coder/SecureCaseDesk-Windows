import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.7.3.3.4 — ربط نظام الترخيص بالتخزين الدائم الجديد. خدمة الترخيص الحقيقية كاملة (تفعيل، إقلاع، تجديد حقيقي بملف موقَّع) على قرص مؤقت.
// DPAPI فقط يُحاكى بحامٍ عكسي لأن الاختبار على Linux (الفعلي = 3.7.3.3.5).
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
const S = lib('license-storage.cjs'); const M = lib('license-migration.cjs'); const OS = lib('license-owner-signature.cjs');
const L = require(path.join(desktop, 'scripts/lib/license-issuer.cjs'));

const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8, 0, 0); const iso = (ms) => new Date(ms).toISOString();
const K1 = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const fake = { protect: (t) => 'P:' + Buffer.from(t, 'utf8').toString('base64'), unprotect: (b) => Buffer.from(b.slice(2), 'base64').toString('utf8') };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const gens = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.gen')).sort() : []);
const tmps = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.tmp')) : []);

function machine(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-334-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  const docs = path.join(ud, 'documents'); fs.mkdirSync(docs, { recursive: true }); fs.writeFileSync(path.join(docs, 'cases.db'), 'DB'); fs.writeFileSync(path.join(docs, 'a.pdf'), 'ATT');
  const mem = {}; const secure = { info: () => ({ available: true, backend: 't' }), get: (k) => (k in mem ? mem[k] : null), set: (k, v) => { mem[k] = v; } };
  const sd = path.join(pd, 'license-store');
  let t = T0; const m = { root, ud, pd, sd, docs, mem, setNow: (v) => { t = v; }, advance: (d) => { t += d; } };
  m.fakeStore = (extra = {}) => S.createProtectedStore({ dir: sd, name: M.STORE_NAME, protector: fake, verify: M.verifyPayloadText, ...extra });
  m.boot = (o = {}) => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, secure, platform: 'linux', appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-3334-AAAAAAAA', ownerKeys: () => KEYS, licenseStore: m.fakeStore(), ...over, ...o }); return m.svc; };
  m.boot(); return m;
}
const activate = (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
const stored = (m) => { const r = m.fakeStore().read(); return r ? M.parsePayload(r.text) : null; };
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.svc.identity.getInstallationId(), version: '2.2.6', issuedAt: iso(m.now || T0), ...o });
const docsSnap = (m) => Object.fromEntries(fs.readdirSync(m.docs).map((f) => [f, sha(path.join(m.docs, f))]));
// نظام ملفات يفشل عند النشر عندما يُطلب، ويُصلَّح بتبديل علم
const flaky = () => { const st = { broken: true, writes: 0 }; const io = () => { st.writes++; throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
  return { st, fsImpl: new Proxy(fs, { get: (t, k) => ((k === 'linkSync' || k === 'renameSync') && st.broken ? io : t[k]) }) }; };

test('التفعيل يكتب في التخزين الجديد فوراً: السجل مطابق حقلاً بحقل لما في الخزنة', async () => {
  const m = machine(); const r = await activate(m); assert.ok(r.outcome);
  const p = stored(m); assert.ok(p, 'يوجد جيل في التخزين الجديد'); const rec = m.svc.vault.read();
  for (const k of Object.keys(rec)) assert.equal(p.record[k], rec[k], k);
  assert.equal(gens(m.sd).length, 1); assert.equal(m.svc.storage.status().ok, true); assert.equal(m.svc.storage.status().status, 'MIGRATED');
  assert.equal(m.svc.storage.verify().ok, true);
});
test('الملف على القرص محمي ولا يحوي معرّف الترخيص نصاً', async () => {
  const m = machine(); await activate(m); const raw = fs.readFileSync(path.join(m.sd, gens(m.sd)[0]), 'utf8');
  assert.ok(!raw.includes(m.svc.vault.read().licenseId)); assert.ok(!raw.includes('أنس'));
});
test('المكان الافتراضي: <programData>/license-store خارج مجلد التثبيت، وبلا مجلد تثبيت يُرفض داخله', async () => {
  const m = machine({}); m.boot({ licenseStore: undefined }); await activate(m);
  assert.equal(m.svc.storage.dir, m.sd); assert.ok(gens(m.sd).length === 1);
  const inside = machine(); inside.boot({ licenseStore: undefined, licenseStoreDir: path.join(inside.root, 'app', 'store'), installDir: path.join(inside.root, 'app') });
  assert.equal(inside.svc.storage.status().code, 'STORAGE_INIT_FAILED'); assert.equal(inside.svc.storage.enabled, false);
});
test('إعادة التشغيل: خدمة جديدة تقرأ الترخيص نفسه ولا تضيف أجيالاً ولا تغيّر الملفات', async () => {
  const m = machine(); await activate(m); const before = gens(m.sd).map((f) => sha(path.join(m.sd, f)));
  m.advance(2 * DAY); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, true); assert.equal(m.svc.storage.status().status, 'ALREADY_MIGRATED');
  assert.deepEqual(gens(m.sd).map((f) => sha(path.join(m.sd, f))), before);
});
test('تثبيت سابق بخزنة قديمة فقط: أول إقلاع بعد الربط يرحّله بتاريخ التفعيل الأصلي ولا تُعاد الثلاثون يوماً', async () => {
  const m = machine(); m.boot({ licenseStorage: false, licenseStore: undefined }); await activate(m);
  const orig = m.svc.vault.read(); assert.equal(gens(m.sd).length, 0); assert.equal(m.svc.storage.status().status, 'DISABLED');
  m.advance(5 * DAY); m.boot(); m.svc.gate.refresh(); const s = m.svc.gate.status();
  assert.equal(s.allowed, true); assert.equal(s.activatedAt, orig.activatedAt); assert.equal(s.validUntil, orig.validUntil); assert.equal(s.remainingDays, 25);
  const p = stored(m); assert.equal(p.record.activatedAt, orig.activatedAt); assert.equal(p.record.validUntil, orig.validUntil); assert.equal(m.svc.storage.status().status, 'MIGRATED');
});
test('تجديد حقيقي بملف موقَّع: يُحفظ في التخزين الجديد بجيل جديد وتاريخ التفعيل ثابت', async () => {
  const m = machine(); await activate(m); const g1 = path.join(m.sd, gens(m.sd)[0]); const h1 = sha(g1);
  m.setNow(T0 + 10 * DAY); m.now = T0 + 10 * DAY;
  const r = m.svc.renewal.apply(issue(m, { licenseId: 'SCD-R-1' }).text); assert.ok(r);
  const rec = m.svc.vault.read(); const p = stored(m);
  assert.equal(rec.validUntil, iso(T0 + 60 * DAY)); assert.equal(p.record.validUntil, rec.validUntil); assert.equal(p.record.licenseId, 'SCD-R-1');
  assert.equal(p.record.activatedAt, iso(T0)); assert.equal(m.svc.storage.status().status, 'REFRESHED'); assert.equal(gens(m.sd).length, 2); assert.equal(sha(g1), h1);
  m.boot(); m.svc.gate.refresh(); assert.equal(m.svc.gate.status().validUntil, iso(T0 + 60 * DAY)); // بعد إعادة التشغيل
});
test('فشل التخزين الجديد أثناء التفعيل: التفعيل ينجح، الخزنة سليمة، لا ملفات يتيمة، ثم يلتئم بعد زوال العطل', async () => {
  const f = flaky(); const m = machine(); m.boot({ licenseStore: m.fakeStore({ fsImpl: f.fsImpl }) });
  const r = await activate(m); assert.ok(r.outcome); const rec = m.svc.vault.read(); assert.ok(rec);
  assert.equal(m.svc.gate.status().allowed, true); assert.equal(gens(m.sd).length, 0); assert.deepEqual(tmps(m.sd), []);
  assert.equal(m.svc.storage.status().ok, false); assert.equal(m.svc.storage.status().code, 'STORAGE_WRITE_FAILED');
  f.st.broken = false; m.advance(31000); m.svc.gate.refresh(); // بعد المهلة
  const p = stored(m); assert.ok(p); assert.equal(p.record.activatedAt, rec.activatedAt); assert.equal(m.svc.storage.status().ok, true);
});
test('المهلة: لا يُعاد المحاولة مع كل قراءة أثناء العطل، وتُعاد بعد 30 ثانية', async () => {
  const f = flaky(); const m = machine(); m.boot({ licenseStore: m.fakeStore({ fsImpl: f.fsImpl }) }); await activate(m);
  const w = f.st.writes; for (let i = 0; i < 5; i++) m.svc.vault.inspect(); assert.equal(f.st.writes, w, 'لا محاولات داخل المهلة');
  m.advance(31000); m.svc.vault.inspect(); assert.ok(f.st.writes > w, 'محاولة بعد المهلة');
});
test('فشل التخزين أثناء التجديد: التجديد يُطبَّق في الخزنة والتخزين يبقى على جيله السابق دون إتلاف، ثم يلتئم', async () => {
  const f = flaky(); f.st.broken = false; const m = machine(); m.boot({ licenseStore: m.fakeStore({ fsImpl: f.fsImpl }) }); await activate(m);
  const g1 = gens(m.sd); const h1 = sha(path.join(m.sd, g1[0])); f.st.broken = true; m.setNow(T0 + 10 * DAY); m.now = T0 + 10 * DAY;
  assert.ok(m.svc.renewal.apply(issue(m, { licenseId: 'SCD-R-2' }).text));
  assert.equal(m.svc.vault.read().validUntil, iso(T0 + 60 * DAY)); assert.deepEqual(gens(m.sd), g1); assert.equal(sha(path.join(m.sd, g1[0])), h1); assert.equal(stored(m).record.validUntil, iso(T0 + 30 * DAY));
  f.st.broken = false; m.advance(31000); m.svc.vault.inspect(); assert.equal(stored(m).record.validUntil, iso(T0 + 60 * DAY)); assert.equal(stored(m).record.activatedAt, iso(T0));
});
test('التخزين الجديد تالف بالكامل: الترخيص يعمل من الخزنة ولا يُكتب فوق التالف', async () => {
  const m = machine(); await activate(m); for (const f of gens(m.sd)) fs.writeFileSync(path.join(m.sd, f), 'xx');
  const before = gens(m.sd).map((f) => sha(path.join(m.sd, f))); m.boot(); const s = m.svc.gate.refresh();
  assert.equal(s.allowed, true); assert.equal(m.svc.storage.status().status, 'TARGET_UNREADABLE'); assert.deepEqual(gens(m.sd).map((f) => sha(path.join(m.sd, f))), before);
});
test('الخزنة القديمة فارغة والتخزين الجديد باقٍ: يُسجَّل LEGACY_MISSING_STORE_PRESENT ولا يُكتب فوق التخزين (حد معلن)', async () => {
  const m = machine(); await activate(m); const orig = stored(m).record;
  for (const f of ['pd/license.dat', 'ud/license.dat', 'pd/license.mark']) fs.rmSync(path.join(m.root, f), { force: true }); for (const k of Object.keys(m.mem)) delete m.mem[k];
  m.boot(); m.svc.gate.refresh(); assert.equal(m.svc.storage.status().status, 'LEGACY_MISSING_STORE_PRESENT'); assert.equal(m.svc.storage.status().ok, false);
  assert.equal(stored(m).record.activatedAt, orig.activatedAt); assert.equal(gens(m.sd).length, 1);
  m.advance(40 * DAY); await assert.rejects(() => activate(m)); // 3.7.3.4.4: لم يعد التفعيل الجديد مسموحاً بعد الحذف (أثر الربط باقٍ)
  assert.equal(stored(m).record.activatedAt, orig.activatedAt); assert.equal(gens(m.sd).length, 1);
});
test('Windows بلا execFileSync (لا DPAPI): يُعطَّل التخزين ولا يُكتب الترخيص نصاً عادياً أبداً، والترخيص يعمل', async () => {
  const m = machine(); m.boot({ licenseStore: undefined, platform: 'win32' }); const r = await activate(m);
  assert.ok(r.outcome); assert.equal(m.svc.storage.enabled, false); assert.equal(m.svc.storage.status().code, 'DPAPI_UNAVAILABLE'); assert.equal(fs.existsSync(m.sd), false);
});
test('خطأ غير متوقع من التخزين لا يكسر القراءة', async () => {
  const m = machine(); await activate(m); const boom = () => { throw new Error('boom'); };
  m.boot({ licenseStore: { read: boom, write: boom, list: boom, dir: m.sd, mode: 'x' } }); assert.equal(m.svc.gate.refresh().allowed, true);
  assert.equal(m.svc.storage.status().ok, false);
});
test('قاعدة البيانات والمرفقات لا تتأثر بالتفعيل والتجديد والإقلاع', async () => {
  const m = machine(); const before = docsSnap(m); await activate(m); m.boot(); m.svc.gate.refresh(); m.setNow(T0 + 10 * DAY); m.now = T0 + 10 * DAY; m.svc.renewal.apply(issue(m, { licenseId: 'SCD-R-3' }).text);
  assert.deepEqual(docsSnap(m), before);
});
test('واجهة الخزنة محفوظة (التفعيل/الاستعادة/التجديد/التدقيق) وlicenseStorage:false يعيد السلوك السابق حرفياً', async () => {
  const m = machine(); for (const k of ['read', 'inspect', 'createExclusive', 'replace', 'recover']) assert.equal(typeof m.svc.vault[k], 'function', k);
  m.boot({ licenseStorage: false, licenseStore: undefined }); assert.equal(typeof m.svc.vault.recover, 'function'); await activate(m); assert.equal(fs.existsSync(m.sd), false); assert.equal(m.svc.gate.status().allowed, true);
});
test('لا تغيير في قواعد المطابقة (3.7.3.4): ترخيص بمعرّف تثبيت آخر ما زال يُرفض كما كان', async () => {
  const m = machine(); await activate(m); m.setNow(T0 + DAY); m.now = T0 + DAY;
  const bad = L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: 'scd1-' + 'a'.repeat(32), version: '2.2.6', issuedAt: iso(T0 + DAY), licenseId: 'SCD-BAD' });
  assert.throws(() => m.svc.renewal.apply(bad.text)); assert.equal(m.svc.vault.read().licenseId.startsWith('TRIAL-'), true); assert.equal(gens(m.sd).length, 1);
});
test('حراس ثابتة: الخدمة تستعمل الغلاف، main يسجّل حالة التخزين، والخزنة والصيغة بلا تغيير', () => {
  const svc = fs.readFileSync(path.join(desktop, 'electron/lib/license-service.cjs'), 'utf8'); const main = fs.readFileSync(path.join(desktop, 'electron/main.cjs'), 'utf8');
  assert.ok(svc.includes('createStorageBackedVault(')); assert.ok(svc.includes('storage: licenseStorage')); assert.ok(main.includes('licenseSvc.storage.status()'));
  assert.ok(main.indexOf('createLicenseService(') < main.indexOf('licenseSvc.storage.status()'));
  const br = fs.readFileSync(path.join(desktop, 'electron/lib/license-storage-bridge.cjs'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  for (const bad of ['unlink', 'rmSync', 'writeFileSync', 'installationId ===']) assert.ok(!br.includes(bad), bad);
});
