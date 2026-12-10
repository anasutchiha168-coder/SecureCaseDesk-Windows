import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.7.2.5: ربط flush/peek في خدمة الترخيص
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
const K = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];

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
