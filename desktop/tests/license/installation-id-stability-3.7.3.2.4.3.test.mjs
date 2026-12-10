// 3.7.3.2.4.3 — ثبات معرّف التثبيت
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/installation-id-stability.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const GUID = 'test-machine-guid-1';
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37324c-'));
const mkInstall = () => { const d = tmp(); const a = ID.fileAnchor(d, fs, { protector: fake }); const r = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: () => GUID }).resolve(); return { d, id: r.installationId }; };
const mkLogger = () => { const logs = []; const l = {}; for (const k of ['info', 'warn', 'error']) l[k] = (m) => logs.push(k + ': ' + m); return { logger: l, logs }; };
const guard = (d, extra = {}) => S.createStabilityGuard({ dir: d, getMachineGuid: () => GUID, protector: fake, ...extra });
const pinPath = (d) => path.join(d, 'install.approved');
const OK = (id) => ({ ok: true, installationId: id });

test('أول تحقق ناجح يعتمد المعرّف؛ التشغيلات التالية STABLE بلا إعادة كتابة', () => {
  const f = mkInstall();
  assert.equal(guard(f.d).checkFile().status, 'APPROVED_FIRST');
  const before = fs.readFileSync(pinPath(f.d), 'utf8'); const m = fs.statSync(pinPath(f.d)).mtimeMs;
  for (let i = 0; i < 5; i++) { const r = guard(f.d).checkFile(); assert.deepEqual([r.status, r.stable, r.installationId], ['STABLE', true, f.id]); }
  assert.equal(fs.readFileSync(pinPath(f.d), 'utf8'), before); assert.equal(fs.statSync(pinPath(f.d)).mtimeMs, m);
});
test('معرّف مختلف (صالح) عن المعتمد = MISMATCH ومسجَّل والمعتمد لا يتغيّر', () => {
  const f = mkInstall(); const other = mkInstall(); const { logger, logs } = mkLogger(); const events = [];
  const g = guard(f.d, { logger, onEvent: (e) => events.push(e) }); g.check(OK(f.id));
  const before = fs.readFileSync(pinPath(f.d), 'utf8');
  const r = g.check(OK(other.id));
  assert.deepEqual([r.status, r.stable, r.code], ['MISMATCH', false, 'INSTALLATION_ID_CHANGED']);
  assert.equal(fs.readFileSync(pinPath(f.d), 'utf8'), before);
  assert.ok(logs.some((l) => l.startsWith('error:') && l.includes('ID_MISMATCH')));
  assert.equal(events.at(-1).kind, 'ID_MISMATCH');
  assert.ok(!logs.join('\n').includes(f.id) && !logs.join('\n').includes(other.id), 'المعرّف لا يظهر كاملاً في السجل');
});
test('استبدال ملف المعرّف بآخر صالح على القرص يُكتشف', () => {
  const f = mkInstall(); const other = mkInstall(); guard(f.d).checkFile();
  fs.copyFileSync(path.join(other.d, 'install.anchor'), path.join(f.d, 'install.anchor'));
  assert.equal(guard(f.d).checkFile().status, 'MISMATCH');
});
test('فشل القراءة/التحقق = UNVERIFIED بلا أي كتابة ولا معرّف جديد', () => {
  const f = mkInstall(); const g = guard(f.d); g.checkFile();
  const snap = () => fs.readdirSync(f.d).sort().join(',') + '|' + fs.readFileSync(pinPath(f.d), 'utf8');
  const before = snap(); const anchor = path.join(f.d, 'install.anchor'); const good = fs.readFileSync(anchor, 'utf8');
  fs.writeFileSync(anchor, 'dpapi1:' + Buffer.from('junk').toString('base64'));
  assert.equal(g.checkFile().status, 'UNVERIFIED');
  fs.writeFileSync(anchor, '');
  assert.equal(g.checkFile().status, 'UNVERIFIED');
  fs.unlinkSync(anchor);
  const r = g.checkFile(); assert.deepEqual([r.status, r.stable, r.reason], ['UNVERIFIED', false, 'absent']);
  assert.ok(!fs.existsSync(anchor), 'لم يُنشأ معرّف بديل');
  fs.writeFileSync(anchor, good);
  assert.equal(snap(), before); assert.equal(g.checkFile().status, 'STABLE');
});
test('غياب كل شيء: UNVERIFIED ولا يُنشأ مجلد ولا ملف', () => {
  const d = path.join(tmp(), 'none');
  assert.equal(guard(d).checkFile().status, 'UNVERIFIED'); assert.ok(!fs.existsSync(d));
});
test('ملف معتمد تالف أو معدَّل أو من جهاز آخر = PIN_INVALID ولا يُستبدل', () => {
  const f = mkInstall(); guard(f.d).check(OK(f.id));
  const good = fs.readFileSync(pinPath(f.d), 'utf8');
  for (const bad of ['garbage', '', JSON.stringify({ ...JSON.parse(good), id: 'scd1-' + 'a'.repeat(32) }), JSON.stringify({ ...JSON.parse(good), tag: '0'.repeat(64) })]) {
    fs.writeFileSync(pinPath(f.d), bad);
    const r = guard(f.d).check(OK(f.id)); assert.deepEqual([r.status, r.stable], ['PIN_INVALID', false]);
    assert.equal(fs.readFileSync(pinPath(f.d), 'utf8'), bad);
  }
  fs.writeFileSync(pinPath(f.d), good);
  const r = S.createStabilityGuard({ dir: f.d, getMachineGuid: () => 'another-machine-9' }).check(OK(f.id));
  assert.equal(r.status, 'PIN_INVALID');
});
test('مصادر مرجعية أخرى: التطابق يمر والاختلاف يُسجَّل', () => {
  const f = mkInstall(); const { logger, logs } = mkLogger(); const g = guard(f.d, { logger }); g.check(OK(f.id));
  assert.equal(g.check(OK(f.id), { references: [{ name: 'license', id: f.id }, { name: 'ledger', id: null }] }).status, 'STABLE');
  const r = g.check(OK(f.id), { references: [{ name: 'license', id: 'scd1-' + 'b'.repeat(32) }] });
  assert.deepEqual([r.status, r.sources], ['REFERENCE_MISMATCH', ['license']]);
  assert.ok(logs.some((l) => l.includes('REFERENCE_MISMATCH') && l.includes('license')));
});
test('الاستبدال مرفوض افتراضياً وعند authorize غير true', () => {
  const f = mkInstall(); const other = mkInstall(); const { logger, logs } = mkLogger(); const g = guard(f.d, { logger }); g.check(OK(f.id));
  const before = fs.readFileSync(pinPath(f.d), 'utf8');
  assert.equal(g.replaceApproved(other.id).code, 'ADMIN_APPROVAL_REQUIRED');
  assert.equal(g.replaceApproved(other.id, { authorize: () => false }).code, 'ADMIN_APPROVAL_REQUIRED');
  assert.equal(g.replaceApproved(other.id, { authorize: () => 'yes' }).code, 'ADMIN_APPROVAL_REQUIRED');
  assert.equal(g.replaceApproved(other.id, { authorize: () => { throw new Error('x'); } }).code, 'ADMIN_APPROVAL_REQUIRED');
  assert.equal(g.replaceApproved('bad-id', { authorize: () => true }).code, 'INSTALLATION_ID_INVALID');
  assert.equal(fs.readFileSync(pinPath(f.d), 'utf8'), before);
  assert.ok(logs.filter((l) => l.includes('REPLACE_REFUSED')).length >= 5);
});
test('استبدال بإجراء إداري معتمد: ينجح مع نسخة سابقة وتسجيل', () => {
  const f = mkInstall(); const other = mkInstall(); const { logger, logs } = mkLogger(); const g = guard(f.d, { logger, now: () => 1700000000000 }); g.check(OK(f.id));
  const r = g.replaceApproved(other.id, { authorize: (ctx) => ctx.reason === 'ticket-1', reason: 'ticket-1' });
  assert.equal(r.ok, true);
  assert.ok(fs.readdirSync(f.d).some((n) => n.startsWith('install.approved.prev-')));
  assert.equal(g.check(OK(other.id)).status, 'STABLE'); assert.equal(g.check(OK(f.id)).status, 'MISMATCH');
  assert.ok(logs.some((l) => l.includes('ID_REPLACED_BY_ADMIN')));
});
test('تعذّر حفظ المعتمد: BASELINE_UNSAVED بلا ملف مؤقت متروك', () => {
  const f = mkInstall(); const { logger, logs } = mkLogger();
  const bad = new Proxy(fs, { get: (t, k) => (k === 'writeFileSync' ? () => { throw new Error('disk'); } : t[k]) });
  const r = guard(f.d, { fsImpl: bad, logger }).check(OK(f.id));
  assert.deepEqual([r.status, r.pinSaved], ['BASELINE_UNSAVED', false]);
  assert.ok(!fs.existsSync(pinPath(f.d)) && !fs.readdirSync(f.d).some((n) => n.endsWith('.tmp')));
  assert.ok(logs.some((l) => l.includes('BASELINE_UNSAVED')));
});
test('استدعاءات خاطئة ترمي خطأً صريحاً', () => {
  assert.throws(() => S.createStabilityGuard({ getMachineGuid: () => GUID }), { code: 'INVALID_PAYLOAD' });
  assert.throws(() => S.createStabilityGuard({ dir: tmp() }), { code: 'INVALID_PAYLOAD' });
  assert.throws(() => guard(tmp()).check(null), { code: 'INVALID_PAYLOAD' });
});
