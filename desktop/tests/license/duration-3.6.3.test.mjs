import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.3: مدة التجديد — مدد مختلفة، بداية صريحة، نهاية محسوبة تلقائياً، ولا سلطة للمستخدم على المدة.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const R = require('../../electron/lib/license-record.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { createLicenseImporter } = require('../../electron/lib/license-import.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const K1 = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K1.publicKeyPem }];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-363-'));
let seq = 0;

function machine(nowMs = T0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-363m-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(ud, { recursive: true });
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  let t = nowMs;
  const svc = createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: () => t, programDataDir: pd, getMachineGuid: () => 'guid-3333-AAAA', ownerKeys: () => KEYS,
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
      markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
  });
  return { svc, setNow: (v) => { t = v; }, id: svc.identity.getInstallationId() };
}
const issue = (m, o = {}) => L.issueLicense({ privateKeyPem: K1.privateKeyPem, keys: KEYS, installationId: m.id, version: '2.2.6', issuedAt: iso(T0), ...o });
function handlers(m, text) {
  const f = path.join(tmp, `d${++seq}.scdlic.json`); fs.writeFileSync(f, text);
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [f] }) };
  return buildHandlers({ app: { getVersion: () => '2.2.6' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog,
    license: { gate: m.svc.gate, restore: m.svc.restore, importer: createLicenseImporter({ now: () => T0 }), verify: m.svc.verifyLicense } });
}
const run = async (m, text) => { const h = handlers(m, text); await h.get('scd:license:renewal-select').run({}); return h.get('scd:license:renewal-verify').run({}); };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('مدد مختلفة: النهاية = البداية + المدة × 24 ساعة بالضبط، والأيام المتبقية = المدة عند البداية', async () => {
  const m = machine();
  for (const days of [1, 7, 14, 30, 45, 60, 90, 180, 365, 366, 730, 3660]) {
    const r = await run(m, issue(m, { days }).text);
    assert.equal(r.outcome, 'VERIFIED', 'days=' + days);
    assert.equal(r.license.durationDays, days);
    assert.equal(Date.parse(r.license.validUntil) - Date.parse(r.license.validFrom), days * DAY, 'فرق دقيق ' + days);
    assert.equal(r.license.validFrom, iso(T0)); assert.equal(r.license.validUntil, iso(T0 + days * DAY));
    assert.equal(r.license.remainingDays, days);
  }
});

test('المدة الافتراضية 30 يوماً، والمدد غير الصالحة مرفوضة عند الإصدار', () => {
  const m = machine();
  assert.equal(issue(m).record.durationDays, 30);
  for (const bad of [0, -1, -30, 1.5, '30', NaN, Infinity, null, 3661, 99999]) assert.equal(code(() => issue(m, { days: bad })), 'ISSUE_INPUT_INVALID', String(bad));
});

test('تاريخ البداية الصريح (validFrom): كبيسة، نهاية شهر، تغيير توقيت صيفي — كلها بمعادلة واحدة', async () => {
  const cases = ['2028-02-29T00:00:00.000Z', '2026-01-31T23:59:59.999Z', '2027-03-14T07:00:00.000Z', '2026-11-01T06:30:00.000Z', '2026-12-31T23:00:00.000Z'];
  for (const start of cases) {
    const s = Date.parse(start); const m = machine(s);
    for (const days of [30, 90]) {
      const lic = issue(m, { validFrom: start, issuedAt: undefined, days });
      assert.equal(lic.record.validFrom, start); assert.equal(lic.record.validUntil, iso(s + days * DAY), start + ' +' + days);
      assert.equal((await run(m, lic.text)).outcome, 'VERIFIED', start);
    }
  }
  assert.equal(issue(machine(), { validFrom: '2028-02-29T00:00:00.000Z', issuedAt: undefined }).record.validUntil, '2028-03-30T00:00:00.000Z');
});

test('validFrom مرادف issuedAt: يُقبلان متطابقين ويُرفضان مختلفين، والصيغة غير ISO مرفوضة', () => {
  const m = machine();
  assert.equal(issue(m, { validFrom: iso(T0), issuedAt: iso(T0) }).record.validFrom, iso(T0));
  assert.equal(code(() => issue(m, { validFrom: iso(T0), issuedAt: iso(T0 + 1000) })), 'ISSUE_INPUT_INVALID');
  for (const bad of ['2026-12-10', '2026-12-10T08:00:00Z', 'غد', 12345]) assert.equal(code(() => issue(m, { validFrom: bad, issuedAt: undefined })), 'ISSUE_INPUT_INVALID', String(bad));
});

test('بداية في المستقبل: لا تُقبل قبل يوم من بدايتها وتُقبل بعدها، والنهاية من البداية لا من وقت الاستيراد', async () => {
  const m = machine(); const start = T0 + 3 * DAY;
  const lic = issue(m, { validFrom: iso(start), issuedAt: undefined, days: 30 });
  assert.equal((await run(m, lic.text)).code, 'LICENSE_NOT_YET_VALID');
  m.setNow(start - 2 * 3600000);
  const r = await run(m, lic.text);
  assert.equal(r.outcome, 'VERIFIED'); assert.equal(r.license.validUntil, iso(start + 30 * DAY));
});

test('المدة من الملف الموقَّع فقط: تعديلها بلا إعادة توقيع مرفوض، وتعديلها مع النهاية مرفوض', async () => {
  const m = machine(); const good = issue(m);
  const o = JSON.parse(good.text);
  const t1 = { ...o, record: o.record.replace('"durationDays":30', '"durationDays":3000') };
  assert.equal((await run(m, JSON.stringify(t1))).code, 'LICENSE_SIGNATURE_INVALID');
  const rec = JSON.parse(o.record);
  const t2 = { ...o, record: JSON.stringify({ ...rec, durationDays: 90, validUntil: iso(T0 + 90 * DAY) }) };
  assert.equal((await run(m, JSON.stringify(t2))).code, 'LICENSE_SIGNATURE_INVALID', 'تعديل متسق بلا مفتاح المالك');
});

test('خطأ من المالك نفسه: سجل موقَّع لكن مدته لا تطابق نهايته أو بدايته ≠ تاريخ الإصدار ← مرفوض', async () => {
  const m = machine();
  const sign = (r) => { const text = R.serialize(R.createRecord(r)); return JSON.stringify({ v: 1, kind: 'SCD-LICENSE', kid: 'k1', record: text, recordSig: S.signPlaintext(text, K1.privateKeyPem) }); };
  const base = { installationId: m.id, licenseId: 'SCD-X-1', ownerName: 'Anas oblai', activatedAt: iso(T0), validFrom: iso(T0), validUntil: iso(T0 + 30 * DAY), durationDays: 30, status: 'ACTIVE', allowedVersion: '2.2.6' };
  assert.equal((await run(m, sign(base))).outcome, 'VERIFIED', 'المرجع سليم');
  const longer = await run(m, sign({ ...base, validUntil: iso(T0 + 90 * DAY) }));
  assert.equal(longer.code, 'PERIOD_TAMPERED');
  const shifted = await run(m, sign({ ...base, validFrom: iso(T0 - 5 * DAY), validUntil: iso(T0 + 25 * DAY) }));
  assert.equal(shifted.code, 'PERIOD_TAMPERED');
});

test('لا سلطة للمستخدم على المدة: القنوات ترفض أي حمولة، والتفعيل الأول يتجاهل المدة، والواجهة بلا حقل مدة', async () => {
  const m = machine(); const h = handlers(m, issue(m).text);
  for (const ch of ['scd:license:renewal-select', 'scd:license:renewal-verify']) {
    for (const p of [{ durationDays: 9999 }, { validUntil: '2099-01-01T00:00:00.000Z' }, { days: 365 }]) assert.equal(code(() => h.get(ch).validate(p)), 'INVALID_PAYLOAD', ch);
  }
  assert.equal(code(() => h.get('scd:license:activate').validate({ ownerName: 'أنس', confirmed: true, durationDays: 3650 })), 'INVALID_PAYLOAD');
  const out = await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true, durationDays: 3650, validUntil: '2099-01-01T00:00:00.000Z' });
  assert.equal(out.status.durationDays, 30); assert.equal(out.status.validUntil, iso(T0 + 30 * DAY));
  const html = read('electron/license-gate/index.html');
  const inputs = [...html.matchAll(/<(?:input|select|textarea)[^>]*>/g)].map((x) => (/id="([^"]+)"/.exec(x[0]) || [])[1]);
  assert.deepEqual(inputs.sort(), ['confirm', 'owner', 'requestText'], 'حقول الإدخال الوحيدة: اسم المالك والتأكيد وخانة نص الاسترداد (للقراءة فقط)');
  assert.ok(!/type="(number|date|datetime-local|range)"/.test(html));
});

test('الواجهة تعرض المدة، وأداة الإصدار تقبل --valid-from', () => {
  assert.ok(read('electron/license-gate/gate.js').includes('v.license.durationDays'));
  assert.ok(read('electron/license-gate/banner.js').includes('v.license.durationDays'));
  assert.ok(read('scripts/license-issue.mjs').includes("opt('valid-from')"));
  assert.ok(read('scripts/lib/license-issuer.cjs').includes('startArg'));
});
