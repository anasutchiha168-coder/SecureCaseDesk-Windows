import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { allows, isSpec } = require('../../electron/lib/license-versions.cjs');
const S = require('../../electron/lib/license-owner-signature.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const V = require('../../electron/lib/license-verifier.cjs');
const { createLicenseGate } = require('../../electron/lib/license-gate.cjs');

const K = generateOwnerKeyPair(); const keys = [{ kid: 'k', publicKeyPem: K.publicKeyPem }];
const id = 'scd1-' + 'a'.repeat(32); const T = Date.UTC(2026, 11, 10);
const issue = (version) => L.issueLicense({ privateKeyPem: K.privateKeyPem, keys, installationId: id, version, now: () => T });
const check = (text, appVersion) => V.checkLicenseFile(text, { keys, installationId: id, appVersion, nowMs: T });

test('المفرد والمحدد والمجموعة والنطاق', () => {
  for (const [spec, yes, no] of [['2.2.6', '2.0.0', '2.2.7'], ['=2.2.6', '2.2.6', '2.2.5'], ['=1.0.0,=2.0.0', '2.0.0', '1.5.0'], ['1.0.0-1.5.999', '1.5.3', '1.6.0'], ['3.0.0-3.999.999', '3.4.0', '4.0.0']]) {
    const { text } = issue(spec);
    assert.equal(check(text, yes).ok, true, spec);
    assert.equal(check(text, no).code, 'LICENSE_VERSION_NOT_ALLOWED', spec);
  }
});

test('صيغ مرفوضة، وتعديل القيود في الملف يكسر التوقيع', () => {
  for (const s of ['', '1.0', '=1.0.0,2.0.0', '2.0.0-1.0.0', '*']) assert.equal(isSpec(s), false, s);
  assert.equal(allows('bad', '1.0.0'), false);
  const text = issue('1.0.0-1.5.0').text.replace('1.0.0-1.5.0', '1.0.0-9.5.0');
  assert.equal(check(text, '2.0.0').code, 'LICENSE_SIGNATURE_INVALID');
});

test('بوابة التشغيل ترفض الإصدار غير المشمول', () => {
  const { record } = issue('1.0.0-1.5.0');
  const gate = (appVersion) => createLicenseGate({ appVersion, now: () => T, restore: { restore: () => ({ state: 'RESTORED', record }) }, activation: { activate() {} } }).refresh();
  assert.equal(gate('1.2.0').allowed, true);
  assert.equal(gate('2.2.6').reason, 'VERSION_NOT_ALLOWED');
});
