import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.9: حماية التجديد ومنع التحايل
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
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8);
const K = generateOwnerKeyPair(); const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];

async function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-369-'));
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); fs.mkdirSync(ud);
  const mem = {}; const slot = (n) => ({ name: n, available: () => true, read: () => mem[n] ?? null, write: (t) => { mem[n] = t; } });
  const f = (d, n) => V.fileSlot(path.join(d, n), n + d.slice(-2));
  const slots = { records: [f(pd, 'license.dat'), f(ud, 'license.dat')], markers: [slot('m1'), slot('m2')],
    ledger: { records: [f(pd, 'license.ledger'), f(ud, 'license.ledger')], markers: [slot('l1'), slot('l2')] }, clock: [slot('c1'), slot('c2')] };
  let t = T0;
  const m = { setNow: (v) => { t = v; } };
  m.boot = () => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-369-AAAA', ownerKeys: () => KEYS, anchors: [slot('i1'), ID.fileAnchor(pd), slot('i2')], slots }); };
  m.boot();
  m.lic = (id, at = t) => L.issueLicense({ privateKeyPem: K.privateKeyPem, keys: KEYS, installationId: m.svc.identity.getInstallationId(), version: '2.2.6', licenseId: id, issuedAt: new Date(at).toISOString(), days: 30 }).text;
  m.apply = (text) => m.svc.renewal.apply(text);
  m.breakLedger = () => { for (const d of [pd, ud]) fs.writeFileSync(path.join(d, 'license.ledger'), 'x'); };
  m.loseLedger = () => { for (const d of [pd, ud]) fs.rmSync(path.join(d, 'license.ledger'), { force: true }); delete mem.l1; delete mem.l2; };
  m.dropClock = () => { delete mem.c1; delete mem.c2; };
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  return m;
}
const throwsCode = (fn, code) => assert.throws(fn, (e) => e.code === code);

test('منع تطبيق الترخيص نفسه ورفض المعدَّل', async () => {
  const m = await machine(); const a = m.lic('A'); const b = m.lic('B');
  m.apply(a); m.apply(b); throwsCode(() => m.apply(a), 'LICENSE_ALREADY_APPLIED');
  assert.throws(() => m.apply(m.lic('C').replace(/durationDays(\\*":)30/, 'durationDays$1900')));
  assert.equal(m.svc.renewal.lastSuccess().licenseId, 'B');
});
test('ضياع قيد من الدفتر لا يسمح بإعادة الترخيص', async () => {
  const m = await machine(); const a = m.lic('A');
  m.apply(a); m.loseLedger(); m.apply(m.lic('B'));
  throwsCode(() => m.apply(a), 'LICENSE_ALREADY_APPLIED');
});
test('الاسترداد الإداري للدفتر', async () => {
  const m = await machine(); const old = m.lic('OLD', T0 - DAY); const stale = m.lic('RECOVERY-0', T0 - 20 * DAY);
  m.apply(m.lic('A')); m.breakLedger();
  throwsCode(() => m.apply(m.lic('B')), 'LEDGER_TAMPERED');
  throwsCode(() => m.apply(stale), 'LEDGER_TAMPERED');
  m.apply(m.lic('RECOVERY-1'));
  throwsCode(() => m.apply(old), 'LICENSE_SUPERSEDED');
  m.apply(m.lic('C'));
});
test('حذف علامات الساعة ثم إرجاع التاريخ يُكتشف', async () => {
  const m = await machine(); m.setNow(T0 + 10 * DAY); m.apply(m.lic('A'));
  m.dropClock(); m.setNow(T0 + 2 * DAY); m.boot();
  throwsCode(() => m.apply(m.lic('B')), 'CLOCK_ROLLBACK');
});
