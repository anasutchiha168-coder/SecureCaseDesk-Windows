import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.6 — إصدار حقيقي عبر الأداة ثم قبوله بمحقِّق البرنامج.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createManager, createServer } from '../../scripts/license-manager.mjs';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-verifier.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-366-'));
const K = generateOwnerKeyPair();
const keys = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];
const key = path.join(dir, 'k.pem'); fs.writeFileSync(key, K.privateKeyPem);
const id = 'scd1-' + 'a'.repeat(32);
const T = Date.UTC(2026, 11, 10, 8);
const m = createManager({ keys, version: '2.2.6', now: () => T });
const base = { key, installationId: id, days: '30', mode: 'new' };
const make = (i) => m.issue({ draftId: m.preview(i).draftId, outDir: path.join(dir, 'out') });

test('إصدار جديد يقبله البرنامج، ثم تجديد بمعرّف فريد', () => {
  const a = make(base);
  const r = V.verifyLicenseFile(fs.readFileSync(a.file, 'utf8'), { keys, installationId: id, appVersion: '2.2.6', nowMs: T });
  assert.equal(r.record.durationDays, 30);
  assert.throws(() => m.preview(base), /تجديد/);
  const p = m.preview({ ...base, mode: 'renew' });
  assert.equal(p.estimatedUntil, new Date(T + 60 * 86400000).toISOString());
  assert.notEqual(make({ ...base, mode: 'renew' }).licenseId, a.licenseId);
  assert.equal(m.list(base).length, 2);
});

test('تاريخ الانتهاء يحسب المدة، ولا إصدار دون معاينة', () => {
  const p = m.preview({ ...base, installationId: 'scd1-' + 'b'.repeat(32), end: new Date(T + 10 * 86400000).toISOString() });
  assert.equal(p.durationDays, 10);
  assert.throws(() => m.issue({ draftId: 'x', outDir: dir }));
});

test('الخادم يرفض الطلب دون الرمز', async () => {
  const { server } = createServer(m);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/list`, { method: 'POST', body: '{}' });
  assert.equal(res.status, 403);
  server.close();
});
