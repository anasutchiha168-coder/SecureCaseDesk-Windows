// 3.7.3.2.3 — تخزين المعرّف المحمي
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ID = require('../../electron/lib/installation-id.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37323-'));
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const raw = (d) => fs.readFileSync(path.join(d, 'install.anchor'), 'utf8');

test('يُحفظ محمياً ويُسترجع', () => {
  const d = tmp(); const a = ID.fileAnchor(d, fs, { protector: fake });
  a.write('secret-id');
  assert.ok(raw(d).startsWith('dpapi1:') && !raw(d).includes('secret-id'));
  assert.equal(a.read(), 'secret-id');
});
test('فشل الحماية لا يتلف الملف السابق', () => {
  const d = tmp(); ID.fileAnchor(d, fs, { protector: fake }).write('old');
  const before = raw(d);
  const broken = { ...fake, protect: () => { throw new Error('x'); } };
  assert.throws(() => ID.fileAnchor(d, fs, { protector: broken }).write('new'));
  assert.equal(raw(d), before);
});
test('فشل الاستبدال لا يترك ملفاً مؤقتاً', () => {
  const d = tmp(); ID.fileAnchor(d).write('old');
  const bad = { ...fs, renameSync: () => { throw new Error('x'); } };
  assert.throws(() => ID.fileAnchor(d, bad).write('new'));
  assert.deepEqual(fs.readdirSync(d), ['install.anchor']);
  assert.equal(raw(d), 'old');
});
test('ترقية الملف القديم غير المحمي', () => {
  const d = tmp(); ID.fileAnchor(d).write('legacy');
  assert.equal(ID.fileAnchor(d, fs, { protector: fake }).read(), 'legacy');
  assert.ok(raw(d).startsWith('dpapi1:'));
});
test('DPAPI و icacls الحقيقيان', { skip: process.platform !== 'win32' }, () => {
  const d = tmp(); const a = ID.fileAnchor(d, fs, { protector: ID.dpapiProtector(execFileSync), harden: ID.restrictFileAcl(execFileSync) });
  a.write('real'); a.write('real2');
  assert.equal(a.read(), 'real2');
});
