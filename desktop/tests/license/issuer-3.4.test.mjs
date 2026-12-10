import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.4: أداة المالك لإصدار التراخيص — فريدة، موقَّعة، بمدد وإصدارات مختلفة، والمفتاح الخاص لا يدخل المشروع ولا EXE.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const R = require('../../electron/lib/license-record.cjs');
const P = require('../../electron/lib/license-period.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY = 86400000;
const T0 = '2026-12-10T08:00:00.000Z';
const ID1 = 'scd1-0123456789abcdef0123456789abcdef';
const ID2 = 'scd1-fedcba9876543210fedcba9876543210';
const ID3 = 'scd1-aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb';
const K1 = generateOwnerKeyPair(); const K2 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const issue = (o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: ID1, version: '2.2.6', issuedAt: T0, ...o });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-34-'));

test('إصدار أساسي: بنية الملف، الاسم الافتراضي Anas oblai، الحالة ACTIVE، والفترة بمعادلة 3.2.4', () => {
  const i = issue();
  assert.deepEqual(Object.keys(i.file), ['v', 'kind', 'kid', 'record', 'recordSig']);
  assert.equal(i.file.kind, 'SCD-LICENSE'); assert.equal(i.file.v, 1); assert.equal(i.kid, 'k1');
  const r = i.record;
  assert.equal(r.ownerName, 'Anas oblai'); assert.equal(r.status, 'ACTIVE'); assert.equal(r.installationId, ID1);
  assert.equal(r.durationDays, 30); assert.equal(r.allowedVersion, '2.2.6');
  assert.equal(r.validFrom, T0); assert.equal(r.activatedAt, T0);
  assert.equal(Date.parse(r.validUntil), Date.parse(T0) + 30 * DAY);
  assert.doesNotThrow(() => P.verifyPeriod(r));
  assert.equal(i.file.record, R.serialize(r));
  assert.equal(S.verifyOwnerSignature(i.file.record, i.file.recordSig, KEYS), true);
  assert.equal(L.checkLicenseFile(i.text, KEYS).record.licenseId, r.licenseId);
});

test('قبول: تراخيص متعددة بمعرّفات ومدد وإصدارات وتثبيتات مختلفة، وكلها تجتاز الفحص ببياناتها', () => {
  const specs = [
    { installationId: ID1, days: 30, version: '2.2.6' }, { installationId: ID2, days: 365, version: '2.3.0', ownerName: 'مديرية الأمن' },
    { installationId: ID3, days: 7, version: '3.0.0' }, { installationId: ID1, days: 90, version: '2.2.7' },
  ];
  const seen = new Set();
  for (const s of specs) {
    const i = issue(s); const c = L.checkLicenseFile(i.text, KEYS).record;
    assert.equal(c.installationId, s.installationId); assert.equal(c.durationDays, s.days); assert.equal(c.allowedVersion, s.version);
    assert.equal(Date.parse(c.validUntil) - Date.parse(c.validFrom), s.days * DAY);
    assert.equal(c.ownerName, s.ownerName || 'Anas oblai');
    assert.equal(seen.has(c.licenseId), false); seen.add(c.licenseId);
  }
  assert.equal(seen.size, specs.length);
});

test('معرّف الترخيص: صيغة صالحة وفريد عملياً', () => {
  const ids = new Set();
  for (let n = 0; n < 2000; n++) { const id = L.newLicenseId(Date.parse(T0)); assert.match(id, /^SCD-20261210-[0-9A-F]{8}$/); ids.add(id); }
  assert.equal(ids.size, 2000);
  assert.doesNotThrow(() => issue({ licenseId: 'MY-LIC.01' }));
});

test('مدخلات غير صالحة تُرفض قبل أي توقيع', () => {
  const bad = [
    [{ installationId: 'x' }, 'ISSUE_INPUT_INVALID'], [{ installationId: ID1.toUpperCase() }, 'ISSUE_INPUT_INVALID'], [{ installationId: undefined }, 'ISSUE_INPUT_INVALID'],
    [{ days: 0 }, 'ISSUE_INPUT_INVALID'], [{ days: 3661 }, 'ISSUE_INPUT_INVALID'], [{ days: 1.5 }, 'ISSUE_INPUT_INVALID'], [{ days: '30' }, 'ISSUE_INPUT_INVALID'], [{ days: NaN }, 'ISSUE_INPUT_INVALID'],
    [{ version: '2.2' }, 'ISSUE_INPUT_INVALID'], [{ version: undefined }, 'ISSUE_INPUT_INVALID'], [{ version: '2.2.6-beta' }, 'ISSUE_INPUT_INVALID'],
    [{ ownerName: '' }, 'ISSUE_INPUT_INVALID'], [{ ownerName: 'a\u0000b' }, 'ISSUE_INPUT_INVALID'], [{ ownerName: 'x'.repeat(201) }, 'ISSUE_INPUT_INVALID'],
    [{ licenseId: '../x' }, 'ISSUE_INPUT_INVALID'], [{ licenseId: '' }, 'ISSUE_INPUT_INVALID'],
    [{ issuedAt: '2026-12-10' }, 'ISSUE_INPUT_INVALID'], [{ issuedAt: 'garbage' }, 'ISSUE_INPUT_INVALID'],
  ];
  for (const [o, c] of bad) assert.equal(code(() => issue(o)), c, JSON.stringify(o));
});

test('المفتاح: غير معتمد / غير Ed25519 / تالف يُرفض ولا يُصدَر ترخيص لن يقبله البرنامج', () => {
  assert.equal(code(() => issue({ privateKeyPem: K2.privateKeyPem })), 'ISSUER_KEY_UNKNOWN');
  assert.equal(code(() => issue({ keys: [] })), 'ISSUER_KEY_UNKNOWN');
  assert.equal(code(() => issue({ privateKeyPem: 'garbage' })), 'ISSUER_KEY_INVALID');
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.equal(code(() => issue({ privateKeyPem: rsa })), 'ISSUER_KEY_INVALID');
  const two = [{ kid: 'old', publicKeyPem: K2.publicKeyPem }, ...KEYS];
  assert.equal(issue({ keys: two }).kid, 'k1'); // يختار kid المطابق للمفتاح الخاص
});

test('رفض الترخيص المعدَّل/المزوَّر/الغريب بنيةً', () => {
  const i = issue(); const o = JSON.parse(i.text);
  const rec = JSON.parse(o.record);
  const variants = {
    'مدة معدَّلة': { ...o, record: JSON.stringify({ ...rec, durationDays: 3000, validUntil: new Date(Date.parse(rec.validFrom) + 3000 * DAY).toISOString() }) },
    'تثبيت آخر': { ...o, record: JSON.stringify({ ...rec, installationId: ID2 }) },
    'حالة معدَّلة': { ...o, record: JSON.stringify({ ...rec, status: 'REVOKED' }) },
    'فراغ إضافي': { ...o, record: o.record + ' ' },
    'توقيع تالف': { ...o, recordSig: Buffer.alloc(64).toString('base64') },
    'توقيع مفتاح آخر': { ...o, recordSig: S.signPlaintext(o.record, K2.privateKeyPem) },
  };
  for (const [name, v] of Object.entries(variants)) assert.equal(code(() => L.checkLicenseFile(JSON.stringify(v), KEYS)), 'LICENSE_SIGNATURE_INVALID', name);
  const structural = {
    'حقل زائد': { ...o, extra: 1 }, 'نوع آخر': { ...o, kind: 'X' }, 'إصدار ملف': { ...o, v: 2 },
    'بلا توقيع': { v: o.v, kind: o.kind, kid: o.kid, record: o.record }, 'توقيع غير base64': { ...o, recordSig: '***' },
  };
  for (const [name, v] of Object.entries(structural)) assert.equal(code(() => L.checkLicenseFile(JSON.stringify(v), KEYS)), 'LICENSE_FILE_INVALID', name);
  for (const t of ['', '{', '[]', 'null', 'x'.repeat(20000)]) assert.equal(code(() => L.checkLicenseFile(t, KEYS)), 'LICENSE_FILE_INVALID');
  // فترة غير مطابقة للمعادلة حتى لو وُقّعت بالمفتاح الصحيح: تُرفض (PERIOD_TAMPERED)
  const skew = JSON.stringify({ ...rec, validUntil: new Date(Date.parse(rec.validUntil) + DAY).toISOString() });
  const signedSkew = { ...o, record: skew, recordSig: S.signPlaintext(skew, K1.privateKeyPem) };
  assert.equal(code(() => L.checkLicenseFile(JSON.stringify(signedSkew), KEYS)), 'PERIOD_TAMPERED');
});

test('الدفتر: تسجيل، منع تكرار المعرّف، تاريخ التجديدات لنفس التثبيت، ورفض الدفتر التالف', () => {
  const d = tmp(); const f = path.join(d, 'reg.jsonl'); const reg = L.openRegistry(f);
  assert.deepEqual(reg.read(), []);
  const a = issue({ licenseId: 'A-1' }); const b = issue({ licenseId: 'B-2', days: 90 });
  reg.append(L.registryEntry(a, 'عميل أ')); reg.append(L.registryEntry(b, null));
  assert.equal(reg.read().length, 2); assert.equal(reg.has('A-1'), true); assert.equal(reg.forInstallation(ID1).length, 2);
  assert.equal(reg.read()[0].customer, 'عميل أ'); assert.equal(reg.read()[0].fileSha256, a.fileSha256);
  assert.equal(code(() => reg.append(L.registryEntry(issue({ licenseId: 'A-1' }), null))), 'ISSUER_LICENSE_ID_DUP');
  fs.appendFileSync(f, '{broken\n');
  assert.equal(code(() => reg.read()), 'REGISTRY_CORRUPT');
  assert.equal(code(() => reg.append(L.registryEntry(issue({ licenseId: 'C-3' }), null))), 'REGISTRY_CORRUPT');
  assert.equal(code(() => L.cleanCustomer('a\u0000b')), 'ISSUE_INPUT_INVALID');
  assert.equal(L.cleanCustomer('  شركة   س '), 'شركة س');
});

test('ملف الترخيص والدفتر لا يحويان أي مادة من المفتاح الخاص', () => {
  const i = issue(); const d = tmp(); const reg = L.openRegistry(path.join(d, 'r.jsonl')); reg.append(L.registryEntry(i, 'x'));
  const privB64 = crypto.createPrivateKey(K1.privateKeyPem).export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const seed = privB64.slice(-32);
  for (const t of [i.text, fs.readFileSync(path.join(d, 'r.jsonl'), 'utf8')]) {
    assert.equal(S.PRIVATE_MARKERS.some((re) => re.test(t)), false); assert.equal(t.includes(seed), false);
  }
});

test('CLI من البداية للنهاية: إصدار + verify + list + رفض الكتابة فوق ملف + رفض المسارات داخل المشروع', () => {
  const d = tmp(); const keyF = path.join(d, 'owner.pem'); const keysF = path.join(d, 'pub.json');
  fs.writeFileSync(keyF, K1.privateKeyPem, { mode: 0o600 });
  fs.writeFileSync(keysF, JSON.stringify({ keys: KEYS }));
  const run = (...a) => spawnSync(process.execPath, [path.join(desktop, 'scripts', 'license-issue.mjs'), ...a, ...(a[0] === 'list' ? [] : ['--keys', keysF])], { encoding: 'utf8' });
  const out = path.join(d, 'lic', 'one.scdlic.json');
  const r1 = run('issue', '--key', keyF, '--installation-id', ID1, '--days', '45', '--version', '2.2.6', '--customer', 'تجربة', '--out', out);
  assert.equal(r1.status, 0, r1.stderr + r1.stdout);
  assert.match(r1.stdout, /45 يوماً/); assert.equal(fs.existsSync(path.join(d, 'SCD-license-registry.jsonl')), true);
  assert.equal(run('verify', '--file', out).status, 0);
  const r2 = run('issue', '--key', keyF, '--installation-id', ID1, '--days', '30', '--out', path.join(d, 'lic', 'two.scdlic.json'));
  assert.equal(r2.status, 0, r2.stderr); assert.match(r2.stdout, /إصدار رقم 2/);
  const l = run('list', '--registry', path.join(d, 'SCD-license-registry.jsonl'), '--installation-id', ID1);
  assert.equal(l.status, 0); assert.equal(l.stdout.trim().split('\n').length, 2);
  assert.notEqual(run('issue', '--key', keyF, '--installation-id', ID1, '--out', out).status, 0); // لا استبدال
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).kind, 'SCD-LICENSE');
  const o = JSON.parse(fs.readFileSync(out, 'utf8')); o.record = o.record.replace('"durationDays":45', '"durationDays":99');
  const forged = path.join(d, 'forged.json'); fs.writeFileSync(forged, JSON.stringify(o));
  const v = run('verify', '--file', forged); assert.notEqual(v.status, 0); assert.match(v.stderr, /LICENSE_SIGNATURE_INVALID/);
  for (const args of [['--key', path.join(desktop, '..', 'inside.pem'), '--out', path.join(d, 'x.json')], ['--key', keyF, '--out', path.join(desktop, 'inside-license.json')], ['--key', keyF, '--registry', path.join(desktop, 'reg.jsonl'), '--out', path.join(d, 'y.json')]]) {
    const r = run('issue', '--installation-id', ID1, ...args); assert.notEqual(r.status, 0); assert.match(r.stderr, /OWNER_KEY_INSIDE_PROJECT|خارج مجلد المشروع/);
  }
  assert.equal(fs.existsSync(path.join(desktop, 'inside-license.json')), false);
  assert.notEqual(run('issue', '--key', keyF, '--installation-id', ID1, '--days', 'abc', '--out', path.join(d, 'z.json')).status, 0);
  assert.equal(fs.existsSync(path.join(d, 'z.json')), false);
  const k2 = path.join(d, 'k2.pem'); fs.writeFileSync(k2, K2.privateKeyPem);
  const bad = run('issue', '--key', k2, '--installation-id', ID1, '--out', path.join(d, 'w.json')); assert.notEqual(bad.status, 0); assert.match(bad.stderr, /ISSUER_KEY_UNKNOWN/);
});

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'release' || e.name === 'web-dist' || e.name === '.stage') continue;
    const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
}

test('العزل: أداة الإصدار خارج حزمة EXE، ولا شيء في electron يستدعيها، ولا مفتاح خاص في المشروع', () => {
  const cfg = require('../../electron-builder.config.cjs');
  assert.deepEqual(cfg.files.filter((p) => !p.startsWith('!')).sort(), ['electron/**/*', 'package.json', 'web-dist/**/*']);
  for (const f of walk(path.join(desktop, 'electron'))) {
    const t = fs.readFileSync(f, 'utf8');
    assert.equal(/license-issue/.test(t), false, f);
  }
  const hits = [];
  for (const dir of ['electron', 'scripts', 'docs']) for (const f of walk(path.join(desktop, dir))) {
    if (!/\.(c?js|mjs|json|md|html|css|txt)$/.test(f)) continue;
    const t = fs.readFileSync(f, 'utf8'); if (S.PRIVATE_MARKERS.some((re) => re.test(t))) hits.push(f);
  }
  assert.deepEqual(hits, []);
  assert.equal(S.loadPublicKeys().length >= 1, true);
});
