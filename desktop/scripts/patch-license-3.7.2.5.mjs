// الجزء 3.7.2.5 — ربط حفظ الوقت (flush) وقراءته (peek) بدورة تشغيل البرنامج.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0; const pending = [];
function patch(rel, marker, edits) {
  const f = path.join(desktop, rel); let s = fs.readFileSync(f, 'utf8');
  if (s.includes(marker)) { console.log('• مطبَّق سابقاً: ' + rel); return; }
  for (const [from, to] of edits) {
    if (!s.includes(from)) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ':\n   ' + from.split('\n')[0]); failed++; return; }
    s = s.replace(from, () => to);
  }
  if (!s.includes(marker)) { console.error('✗ لم يظهر الوسم بعد التعديل: ' + rel); failed++; return; }
  pending.push([f, s, rel]);
}
for (const need of ['electron/lib/license-clock.cjs', 'electron/lib/license-service.cjs', 'electron/main.cjs']) {
  if (!fs.existsSync(path.join(desktop, need))) { console.error('✗ ملف مفقود: ' + need); failed++; }
}
if (failed) process.exit(1);
if (!/function flush\(/.test(fs.readFileSync(path.join(desktop, 'electron/lib/license-clock.cjs'), 'utf8'))) { console.error('✗ flush() غير موجودة (3.7.2.3 غير منفّذة)'); process.exit(1); }

patch('electron/lib/license-service.cjs', 'flushClock', [
  ["  return { audit, identity, vault, activation, restore, gate, programDataDir, verifyLicense, ledger, renewal };",
`  // 3.7.2.5: واجهتان آمنتان لدورة التشغيل (لا ترميان استثناءً). flush = حفظ عند الإغلاق، peek = قراءة فقط عند الإقلاع.
  const flushClock = () => { if (!clock) return { ok: false, code: 'CLOCK_DISABLED' }; try { return clock.flush(); } catch { return { ok: false, code: 'CLOCK_FLUSH_FAILED' }; } };
  const peekClock = () => { if (!clock) return { ok: false, code: 'CLOCK_DISABLED' }; try { return clock.peek(); } catch { return { ok: false, code: 'CLOCK_PEEK_FAILED' }; } };
  return { audit, identity, vault, activation, restore, gate, programDataDir, verifyLicense, ledger, renewal, flushClock, peekClock };`],
]);

patch('electron/main.cjs', '3.7.2.5', [
  ["      licenseGate.observe('launch'); // قراءة فقط: الإقلاع لا يبدأ العدّاد",
`      if (licenseSvc) { const pk = licenseSvc.peekClock(); logger.info('license: الساعة المحفوظة (3.7.2.5) — ' + (pk.ok ? pk.state : pk.code)); } // قراءة فقط، للسجل
      licenseGate.observe('launch'); // قراءة فقط: الإقلاع لا يبدأ العدّاد`],
  ["      app.on('will-quit', () => licenseGate.stop());",
`      app.on('will-quit', () => { // 3.7.2.5: حفظ آخر وقت موثوق عند الإغلاق
        if (licenseSvc) { const fr = licenseSvc.flushClock(); logger.info('license: حفظ الساعة عند الإغلاق — ' + (fr.ok ? 'تم' : fr.code)); }
        licenseGate.stop();
      });`],
]);

const TEST = String.raw`// الجزء 3.7.2.5: ربط flush/peek في خدمة الترخيص
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const T0 = Date.UTC(2026, 11, 10, 8); const HOUR = 3600000; const DAY = 86400000;
const K = S.generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3725-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud);
  const mem = {}; const slot = (n) => ({ name: n, available: () => true, read: () => mem[n] ?? null, write: (t) => { mem[n] = t; } });
  const f = (d, n) => V.fileSlot(path.join(d, n), n + d.slice(-2));
  const slots = { records: [f(pd, 'license.dat'), f(ud, 'license.dat')], markers: [slot('m1'), slot('m2')],
    ledger: { records: [f(pd, 'license.ledger'), f(ud, 'license.ledger')], markers: [slot('l1'), slot('l2')] }, clock: [slot('c1'), slot('c2')] };
  let t = T0; const m = { setNow: (v) => { t = v; } };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-3725-AAAA', ownerKeys: () => KEYS, anchors: [slot('i1'), ID.fileAnchor(pd), slot('i2')], slots }); return m.svc; };
  m.boot();
  return m;
}

test('الخدمة تكشف flushClock و peekClock', () => {
  const m = machine();
  assert.equal(typeof m.svc.flushClock, 'function'); assert.equal(typeof m.svc.peekClock, 'function');
});

test('الإغلاق يحفظ آخر وقت، وإعادة التشغيل تسترجعه، والترخيص سليم', async () => {
  const m = machine();
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  m.setNow(T0 + 2 * HOUR); m.svc.gate.refresh();
  const before = m.svc.gate.status();
  const fr = m.svc.flushClock();
  assert.equal(fr.ok, true); assert.equal(fr.time, T0 + 2 * HOUR); assert.ok(fr.written >= 1);
  m.boot();
  const pk = m.svc.peekClock();
  assert.equal(pk.ok, true); assert.equal(pk.state, 'PRESENT'); assert.equal(pk.time, T0 + 2 * HOUR);
  m.svc.gate.refresh();
  const after = m.svc.gate.status();
  assert.equal(after.allowed, true);
  assert.equal(after.licenseId, before.licenseId); assert.equal(after.validUntil, before.validUntil);
});

test('بعد إعادة التشغيل رجوع الساعة للخلف يُرفض والبيانات لا تتلف', async () => {
  const m = machine();
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  m.setNow(T0 + DAY); m.svc.gate.refresh(); m.svc.flushClock();
  const licenseId = m.svc.gate.status().licenseId;
  m.boot(); m.setNow(T0 + HOUR);
  m.svc.gate.refresh();
  assert.equal(m.svc.gate.status().allowed, false); assert.equal(m.svc.gate.status().reason, 'CLOCK_ROLLBACK');
  m.setNow(T0 + DAY + HOUR); m.svc.gate.refresh();
  assert.equal(m.svc.gate.status().allowed, true); assert.equal(m.svc.gate.status().licenseId, licenseId);
});

test('flushClock قبل أي check لا يكتب ولا يرمي', () => {
  const m = machine();
  const r = m.svc.flushClock();
  assert.equal(r.ok, false); assert.equal(r.code, 'CLOCK_NOT_INITIALIZED');
  assert.equal(m.svc.peekClock().state, 'ABSENT');
});

test('peekClock لا يغيّر الحالة (لا يكتب)', () => {
  const m = machine();
  m.svc.peekClock(); m.svc.peekClock();
  assert.equal(m.svc.peekClock().state, 'ABSENT');
});
`;
const testRel = 'tests/license/clock-wire-3.7.2.5.test.mjs';
const testPath = path.join(desktop, testRel);
if (fs.existsSync(testPath)) console.log('• مطبَّق سابقاً: ' + testRel);
if (failed) { console.error('\n✗ لم يُكتب أي ملف.'); process.exit(1); }

if (pending.length) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');
  const bdir = path.join(desktop, 'backup', 'pre-3.7.2.5-' + stamp);
  for (const [f, , rel] of pending) { const d = path.join(bdir, rel); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(f, d); }
  for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
  console.log('✓ نسخة احتياطية: ' + path.relative(desktop, bdir));
}
if (!fs.existsSync(testPath)) { fs.writeFileSync(testPath, TEST, 'utf8'); console.log('✓ أُنشئ: ' + testRel); }

console.log('\n— تشغيل اختبارات الساعة والترخيص المرتبطة فقط —');
try {
  execFileSync(process.execPath, ['--test', 'tests/license/clock.test.mjs', 'tests/license/clock-peek.test.mjs', 'tests/license/clock-flush.test.mjs', testRel, 'tests/license/final-3.6.10.test.mjs', 'tests/license/gate-3.2.7.test.mjs'], { cwd: desktop, stdio: 'inherit' });
  execFileSync(process.execPath, ['--check', 'electron/main.cjs'], { cwd: desktop, stdio: 'inherit' });
  console.log('\n✓ 3.7.2.5 اكتملت وكل الاختبارات نجحت.');
} catch { console.error('\n✗ فشل اختبار. استرجع الملفين من backup/pre-3.7.2.5-* ثم أرسل لي المخرجات.'); process.exit(1); }
