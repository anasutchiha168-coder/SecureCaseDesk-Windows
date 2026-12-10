// 3.7.3.2.4.1 — قراءة معرّف التثبيت (قراءة فقط)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../../electron/lib/installation-id-reader.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37324-'));
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const snap = (d) => fs.readdirSync(d).sort().map((n) => n + ':' + fs.readFileSync(path.join(d, n), 'utf8')).join('|');

test('المسار: ProgramData على Windows', () => {
  const f = R.installationIdFilePath({ platform: 'win32', env: { ProgramData: 'C:\\ProgramData' }, userDataDir: '/u' });
  assert.ok(f.endsWith('install.anchor') && f.includes('SecureCaseDesk'));
});
test('المسار: بديل userData/anchor بدون ProgramData', () => {
  assert.equal(R.installationIdFilePath({ platform: 'linux', env: {}, userDataDir: '/u' }), path.join('/u', 'anchor', 'install.anchor'));
  assert.equal(R.installationIdFilePath({ programDataDir: '/pd' }), path.join('/pd', 'install.anchor'));
});
test('المسار: لا مجلد = خطأ صريح', () => {
  assert.throws(() => R.installationIdFilePath({ platform: 'linux', env: {} }), { code: 'INVALID_PAYLOAD' });
});
test('قراءة ملف حفظته fileAnchor (نفس ما تقرؤه fileAnchor)', () => {
  const d = tmp(); const a = ID.fileAnchor(d); a.write('record-text');
  const r = R.readInstallationId({ programDataDir: d });
  assert.equal(r.status, 'FOUND'); assert.equal(r.raw, 'record-text'); assert.equal(r.protected, false);
  assert.equal(r.raw, a.read());
});
test('ملف محمي: يُرجَع كما هو مع علامة protected (دون فك)', () => {
  const d = tmp(); ID.fileAnchor(d, fs, { protector: fake }).write('secret');
  const r = R.readInstallationId({ programDataDir: d });
  assert.equal(r.status, 'FOUND'); assert.equal(r.protected, true);
  assert.ok(r.raw.startsWith('dpapi1:') && !r.raw.includes('secret'));
});
test('بعد «إعادة التشغيل» (استدعاء جديد) يعطي نفس النتيجة', () => {
  const d = tmp(); ID.fileAnchor(d).write('same');
  assert.deepEqual(R.readInstallationId({ programDataDir: d }), R.readInstallationId({ programDataDir: d }));
});
test('غياب الملف = ABSENT ولا يُنشأ شيء', () => {
  const d = tmp();
  assert.equal(R.readInstallationId({ programDataDir: d }).status, 'ABSENT');
  assert.equal(R.readInstallationId({ programDataDir: path.join(d, 'nope') }).status, 'ABSENT');
  assert.deepEqual(fs.readdirSync(d), []);
});
test('ملف فارغ أو مسافات = EMPTY', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'install.anchor'), '');
  assert.equal(R.readInstallationId({ programDataDir: d }).status, 'EMPTY');
  fs.writeFileSync(path.join(d, 'install.anchor'), '  \n ');
  assert.equal(R.readInstallationId({ programDataDir: d }).status, 'EMPTY');
});
test('المسار مجلد أو ملف ضخم = UNREADABLE', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, 'install.anchor'));
  assert.deepEqual([R.readInstallationId({ programDataDir: d }).status, R.readInstallationId({ programDataDir: d }).code], ['UNREADABLE', 'NOT_A_FILE']);
  const d2 = tmp(); fs.writeFileSync(path.join(d2, 'install.anchor'), 'x'.repeat(R.MAX_BYTES + 1));
  assert.equal(R.readInstallationId({ programDataDir: d2 }).code, 'TOO_LARGE');
});
test('رفض الصلاحيات: UNREADABLE ولا رمي ولا معرّف بديل', () => {
  const d = tmp(); ID.fileAnchor(d).write('x');
  const deny = { ...fs, readFileSync: () => { const e = new Error('no'); e.code = 'EACCES'; throw e; } };
  const r = R.readInstallationId({ programDataDir: d, fsImpl: deny });
  assert.equal(r.status, 'UNREADABLE'); assert.equal(r.code, 'EACCES'); assert.equal(r.raw, undefined);
});
test('قراءة فقط: لا أي كتابة/حذف/إنشاء', () => {
  const d = tmp(); ID.fileAnchor(d).write('keep'); const before = snap(d);
  const calls = [];
  const spy = new Proxy(fs, { get: (t, k) => (/^(write|append|rename|unlink|mkdir|rm|copy|chmod|truncate|open)/.test(String(k)) ? (() => { calls.push(k); throw new Error('write!'); }) : t[k]) });
  R.readInstallationId({ programDataDir: d, fsImpl: spy });
  R.readInstallationId({ programDataDir: path.join(d, 'none'), fsImpl: spy });
  assert.deepEqual(calls, []); assert.equal(snap(d), before);
});
test('لا ترقية للملف القديم (على عكس fileAnchor.read مع protector)', () => {
  const d = tmp(); ID.fileAnchor(d).write('legacy'); const before = snap(d);
  assert.equal(R.readInstallationId({ programDataDir: d }).raw, 'legacy');
  assert.equal(snap(d), before);
});
