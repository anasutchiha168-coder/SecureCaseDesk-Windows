import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { attachAudit } = require('../../electron/lib/license-audit.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-368-'));
const record = { licenseId: 'L1', activatedAt: '2026-12-10T00:00:00.000Z', validUntil: '2027-01-09T00:00:00.000Z', durationDays: 30, allowedVersion: '2.2.6' };
const make = () => {
  const renewal = { preview: () => ({}), apply: (t) => { if (t === 'dup') throw Object.assign(new Error('مكرر'), { code: 'LICENSE_ALREADY_APPLIED' }); return { previousUntil: record.validUntil, addedDays: 30 }; } };
  const gate = { activate: async () => ({ outcome: 'ACTIVATED' }) };
  const audit = attachAudit({ userDataDir: dir, programDataDir: null, getKeyMaterial: () => 'guid-368|scd1-test', getInstallationId: () => 'scd1-test', vault: { inspect: () => ({ record }) }, gate, renewal });
  return { audit, gate, renewal };
};

test('تفعيل وتجديد ورفض تُحفظ وتبقى بعد إعادة التشغيل دون تكرار الرفض', async () => {
  const m = make();
  await m.gate.activate({});
  m.renewal.apply('new');
  assert.throws(() => m.renewal.apply('dup'));
  assert.throws(() => m.renewal.apply('dup'));
  const rows = make().audit.entries();
  assert.deepEqual(rows.map((e) => e.kind), ['ACTIVATION', 'RENEWAL', 'REJECTED']);
  assert.equal(rows[1].installationId, 'scd1-test');
  assert.equal(rows[1].allowedVersion, '2.2.6');
  assert.match(rows[2].reason, /LICENSE_ALREADY_APPLIED/);
  const bad = make().audit.watchVerify(() => { throw Object.assign(new Error('توقيع'), { code: 'LICENSE_SIGNATURE_INVALID' }); });
  assert.throws(() => bad('forged'));
  assert.match(make().audit.entries().at(-1).reason, /SIGNATURE/);
});

test('التعديل اليدوي يُكتشف', () => {
  const f = path.join(dir, 'license.audit');
  const o = JSON.parse(fs.readFileSync(f, 'utf8'));
  o.ct = (o.ct[0] === 'A' ? 'B' : 'A') + o.ct.slice(1);
  fs.writeFileSync(f, JSON.stringify(o));
  assert.throws(() => make().audit.entries(), { code: 'LEDGER_TAMPERED' });
});
