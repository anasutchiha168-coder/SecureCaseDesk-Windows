// 3.7.3.2.4.2 — فك حماية المعرّف والتحقق من سلامته
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const V = require('../../electron/lib/installation-id-verifier.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const R = require('../../electron/lib/installation-id-reader.cjs');
const GUID = 'test-machine-guid-1';
const fake = { protect: (t) => Buffer.from(t).reverse().toString('base64'), unprotect: (b) => Buffer.from(b, 'base64').reverse().toString() };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-37324b-'));
const mkPlain = (guid = GUID) => { // سجل حقيقي من الدالة الأصلية بلا حماية
  let text = null; const a = { name: 'mem', available: () => true, read: () => text, write: (t) => { text = t; } };
  const r = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: () => guid }).resolve();
  return { text, id: r.installationId };
};
const mkFile = (protector = fake) => { // ملف حقيقي محمي كما ينتجه البرنامج
  const d = tmp(); const a = ID.fileAnchor(d, fs, { protector });
  const r = ID.createInstallationIdentity({ anchors: [a], getMachineGuid: () => GUID }).resolve();
  return { d, id: r.installationId, createdAt: r.createdAt };
};
const verify = (d, extra = {}) => V.readVerifiedInstallationId({ programDataDir: d, protector: fake, getMachineGuid: () => GUID, ...extra });
const put = (d, s) => fs.writeFileSync(path.join(d, 'install.anchor'), s);
const asRaw = (obj) => JSON.stringify(obj);

test('معرّف صحيح محمي يُقبل ويطابق ما أنتجه البرنامج', () => {
  const f = mkFile(); const r = verify(f.d);
  assert.equal(r.ok, true); assert.equal(r.installationId, f.id); assert.equal(r.createdAt, f.createdAt); assert.equal(r.wasProtected, true);
});
test('تطابق الختم مع installation-id.cjs (لا انحراف في SALT)', () => {
  const p = mkPlain(); const r = V.verifyInstallationIdRecord(p.text, GUID);
  assert.equal(r.ok, true); assert.equal(r.record.installationId, p.id);
});
test('ملف قديم غير محمي يُقبل مع wasProtected=false', () => {
  const d = tmp(); put(d, mkPlain().text);
  const r = verify(d); assert.equal(r.ok, true); assert.equal(r.wasProtected, false);
});
test('تعديل حرف من المعرّف = مرفوض (tag)', () => {
  const o = JSON.parse(mkPlain().text); o.id = 'scd1-' + (o.id[5] === 'a' ? 'b' : 'a') + o.id.slice(6);
  const r = V.verifyInstallationIdRecord(asRaw(o), GUID);
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'tag', 'INSTALLATION_ID_TAMPERED']);
});
test('تعديل التاريخ أو الختم = مرفوض', () => {
  const o = JSON.parse(mkPlain().text);
  assert.equal(V.verifyInstallationIdRecord(asRaw({ ...o, ts: '2020-01-01T00:00:00.000Z' }), GUID).reason, 'tag');
  assert.equal(V.verifyInstallationIdRecord(asRaw({ ...o, tag: '0'.repeat(64) }), GUID).reason, 'tag');
  assert.equal(V.verifyInstallationIdRecord(asRaw({ ...o, tag: 'zz' }), GUID).reason, 'format');
});
test('صيغة المعرّف الخاطئة وإصدار السجل وحقول ناقصة = format', () => {
  const o = JSON.parse(mkPlain().text);
  for (const bad of [{ ...o, id: 'scd1-' + 'A'.repeat(32) }, { ...o, id: 'x' }, { ...o, v: 2 }, { ...o, ts: 'not-a-date' }, { ...o, mh: 'short' }, { v: 1 }, null, 5, []]) {
    assert.equal(V.verifyInstallationIdRecord(asRaw(bad), GUID).reason, 'format');
  }
  for (const txt of ['', '{', 'garbage', '{"v":1']) assert.equal(V.verifyInstallationIdRecord(txt, GUID).reason, 'format');
});
test('سجل من جهاز آخر = machine', () => {
  const p = mkPlain('other-machine-guid-9');
  const r = V.verifyInstallationIdRecord(p.text, GUID);
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'machine', 'INSTALLATION_ID_MACHINE_MISMATCH']);
});
test('بصمة الجهاز غير متاحة = فشل مغلق', () => {
  const f = mkFile();
  assert.equal(verify(f.d, { getMachineGuid: () => null }).reason, 'machine_id_unavailable');
  assert.equal(verify(f.d, { getMachineGuid: () => { throw new Error('x'); } }).reason, 'machine_id_unavailable');
});
test('فشل فك الحماية (رمي من DPAPI) = unprotect_failed', () => {
  const f = mkFile(); const broken = { unprotect: () => { throw new Error('dpapi'); } };
  const r = verify(f.d, { protector: broken });
  assert.deepEqual([r.ok, r.reason, r.code], [false, 'unprotect_failed', 'INSTALLATION_ID_UNPROTECT_FAILED']);
});
test('ناتج فك فارغ أو غير نصي = unprotect_failed', () => {
  const f = mkFile();
  assert.equal(verify(f.d, { protector: { unprotect: () => '' } }).reason, 'unprotect_failed');
  assert.equal(verify(f.d, { protector: { unprotect: () => 42 } }).reason, 'unprotect_failed');
});
test('ملف محمي بلا protector = protector_unavailable', () => {
  const f = mkFile(); assert.equal(verify(f.d, { protector: undefined }).reason, 'protector_unavailable');
});
test('ملف محمي تالف (محتوى مقطوع/عشوائي) مرفوض', () => {
  const f = mkFile(); const raw = fs.readFileSync(path.join(f.d, 'install.anchor'), 'utf8');
  put(f.d, raw.slice(0, raw.length - 10)); assert.equal(verify(f.d).ok, false);
  put(f.d, 'dpapi1:' + Buffer.from('random garbage').toString('base64')); assert.equal(verify(f.d).ok, false);
  put(f.d, 'dpapi1:'); assert.equal(verify(f.d).ok, false);
});
test('الغياب والفراغ يرجعان فشلاً مصنّفاً', () => {
  const d = tmp();
  assert.equal(verify(d).reason, 'absent');
  put(d, ''); assert.equal(verify(d).reason, 'empty');
});
test('لا كتابة ولا معرّف بديل: الملف والمجلد كما هما بعد كل الفشل', () => {
  const f = mkFile(); const p = path.join(f.d, 'install.anchor');
  const snap = () => fs.readdirSync(f.d).join(',') + fs.readFileSync(p, 'utf8');
  const before = snap(); const calls = [];
  const spy = new Proxy(fs, { get: (t, k) => (/^(write|append|rename|unlink|mkdir|rm|copy|chmod|truncate|open)/.test(String(k)) ? (() => { calls.push(k); throw new Error('write!'); }) : t[k]) });
  verify(f.d, { fsImpl: spy });
  verify(f.d, { fsImpl: spy, getMachineGuid: () => 'another-guid-123' });
  verify(f.d, { fsImpl: spy, protector: { unprotect: () => { throw new Error('x'); } } });
  assert.deepEqual(calls, []); assert.equal(snap(), before);
});
test('استدعاء خاطئ يرمي خطأً صريحاً', () => {
  assert.throws(() => V.verifyInstallationIdFile({ status: 'FOUND', raw: 'x' }, {}), { code: 'INVALID_PAYLOAD' });
  assert.throws(() => V.unprotectInstallationIdText(null), { code: 'INVALID_PAYLOAD' });
});
test('DPAPI الحقيقي على Windows', { skip: process.platform !== 'win32' }, () => {
  const p = ID.dpapiProtector(execFileSync); const f = mkFile(p);
  const r = verify(f.d, { protector: p }); assert.equal(r.ok, true); assert.equal(r.installationId, f.id);
});
