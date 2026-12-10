import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ID = require('../../electron/lib/installation-id.cjs');

test('الصيغة صحيحة ولا تكرار', () => {
  const ids = Array.from({ length: 1000 }, () => ID.generateInstallationId());
  assert.ok(ids.every(ID.isValidInstallationId));
  assert.equal(new Set(ids).size, 1000);
});

test('رفض الصيغ الخاطئة', () => {
  const bad = [null, 1, '', 'scd1-', 'scd1-' + 'A'.repeat(32), 'scd1-' + 'a'.repeat(31), 'scd1-' + 'a'.repeat(33)];
  for (const v of bad) assert.equal(ID.isValidInstallationId(v), false);
});

test('مولد معطوب يُرفض', () => {
  assert.throws(() => ID.generateInstallationId(() => Buffer.alloc(4)), { code: 'INSTALLATION_ID_GENERATION_FAILED' });
});

test('لا معرّف جديد عند كل تشغيل', () => {
  let text = null;
  const anchor = { name: 'mem', available: () => true, read: () => text, write: (t) => { text = t; } };
  const run = () => ID.createInstallationIdentity({ anchors: [anchor], getMachineGuid: () => 'test-machine-guid' }).resolve();
  const first = run();
  const second = run();
  assert.equal(first.state, 'FRESH');
  assert.equal(second.state, 'EXISTING');
  assert.equal(second.installationId, first.installationId);
});
