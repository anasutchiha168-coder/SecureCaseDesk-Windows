import { generateOwnerKeyPair } from '../../scripts/lib/owner-keygen.cjs';
// الجزء 3.6.1: استقبال ملف الترخيص — اختيار وقراءة وفحص بنية دون المساس بالترخيص الحالي.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../../electron/lib/license-owner-signature.cjs');
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const L = require('../../scripts/lib/license-issuer.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { createLicenseImporter, readLicenseFile, hasLicenseExtension, LICENSE_EXT } = require('../../electron/lib/license-import.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const ID1 = 'scd1-0123456789abcdef0123456789abcdef';
const K = generateOwnerKeyPair();
const KEYS = [{ kid: 'k1', publicKeyPem: K.publicKeyPem }];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-361-'));
const validText = () => L.issueLicense({ privateKeyPem: K.privateKeyPem, keys: KEYS, installationId: ID1, version: '2.2.6', issuedAt: new Date(T0).toISOString() }).text;
const put = (name, data) => { const f = path.join(tmp, name); fs.writeFileSync(f, data); return f; };

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-361m-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(ud, { recursive: true });
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  let t = T0; const svc = createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: () => t, programDataDir: pd, getMachineGuid: () => 'guid-3333-AAAA',
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
      markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
  });
  return { root, ud, pd, svc, setNow: (v) => { t = v; } };
}
const snapshot = (m) => { const out = {}; for (const d of [m.ud, m.pd]) { if (!fs.existsSync(d)) continue; for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isFile()) out[f] = sha(f); } } return out; };

test('الصيغة الموحدة: الامتداد .scdlic.json فقط (بلا حساسية لحالة الأحرف)', () => {
  assert.equal(LICENSE_EXT, '.scdlic.json');
  for (const ok of ['C:\\x\\a.scdlic.json', '/x/ترخيص.SCDLIC.JSON']) assert.equal(hasLicenseExtension(ok), true, ok);
  for (const bad of ['a.json', 'a.scdlic', 'a.scdlic.json.exe', 'a.txt', '/x/.scdlic.json', '', null, 5]) assert.equal(hasLicenseExtension(bad), false, String(bad));
});

test('قبول ملف سليم: ملخص بلا محتوى السجل، والنص لا يظهر للواجهة', () => {
  const f = put('ok.scdlic.json', validText());
  const imp = createLicenseImporter({ now: () => T0 });
  const s = imp.select(f);
  assert.deepEqual(Object.keys(s).sort(), ['fileName', 'kid', 'sha256', 'sizeBytes', 'structureOk', 'verified']);
  assert.equal(s.fileName, 'ok.scdlic.json'); assert.equal(s.kid, 'k1'); assert.equal(s.structureOk, true);
  assert.equal(s.verified, false, 'التوقيع لم يُتحقق منه في 3.6.1');
  assert.equal(s.sha256, sha(f));
  assert.equal(imp.hasPending(), true);
  assert.equal(imp.getPending().text, fs.readFileSync(f, 'utf8'));
  assert.ok(!JSON.stringify(s).includes('SCD1') && !JSON.stringify(s).includes(ID1), 'لا تسريب لمحتوى السجل');
});

test('رفض: امتداد خاطئ، بنية خاطئة، حجم، ترميز، مجلد، مسار نسبي، ملف غير موجود', () => {
  const imp = createLicenseImporter();
  assert.equal(code(() => imp.select(put('x.json', validText()))), 'RENEWAL_FILE_EXTENSION');
  assert.equal(code(() => imp.select(put('x.scdlic.txt', validText()))), 'RENEWAL_FILE_EXTENSION');
  assert.equal(code(() => imp.select(put('e.scdlic.json', ''))), 'RENEWAL_FILE_SIZE');
  assert.equal(code(() => imp.select(put('big.scdlic.json', 'x'.repeat(20000)))), 'RENEWAL_FILE_SIZE');
  assert.equal(code(() => imp.select(put('nj.scdlic.json', 'not json'))), 'LICENSE_FILE_INVALID');
  assert.equal(code(() => imp.select(put('arr.scdlic.json', '[]'))), 'LICENSE_FILE_INVALID');
  const o = JSON.parse(validText());
  assert.equal(code(() => imp.select(put('extra.scdlic.json', JSON.stringify({ ...o, extra: 1 })))), 'LICENSE_FILE_INVALID');
  assert.equal(code(() => imp.select(put('kind.scdlic.json', JSON.stringify({ ...o, kind: 'X' })))), 'LICENSE_FILE_INVALID');
  assert.equal(code(() => imp.select(put('nosig.scdlic.json', JSON.stringify({ ...o, recordSig: '!!' })))), 'LICENSE_FILE_INVALID');
  assert.equal(code(() => imp.select(put('bin.scdlic.json', Buffer.from([0xff, 0xfe, 0xfa, 0x80])))), 'LICENSE_FILE_INVALID');
  const dir = path.join(tmp, 'd.scdlic.json'); fs.mkdirSync(dir);
  assert.equal(code(() => imp.select(dir)), 'RENEWAL_FILE_INVALID');
  assert.equal(code(() => imp.select('rel.scdlic.json')), 'RENEWAL_FILE_INVALID');
  assert.equal(code(() => imp.select(path.join(tmp, 'missing.scdlic.json'))), 'RENEWAL_FILE_UNREADABLE');
  assert.equal(code(() => imp.select(undefined)), 'RENEWAL_FILE_INVALID');
});

test('الرابط الرمزي مرفوض (إن دعمه النظام)', (t) => {
  const real = put('real.scdlic.json', validText()); const link = path.join(tmp, 'link.scdlic.json');
  try { fs.symlinkSync(real, link); } catch { t.skip('الروابط الرمزية غير متاحة'); return; }
  assert.equal(code(() => createLicenseImporter().select(link)), 'RENEWAL_FILE_INVALID');
});

test('BOM في أول الملف يُقبل', () => {
  const f = put('bom.scdlic.json', '\ufeff' + validText());
  assert.equal(createLicenseImporter().select(f).structureOk, true);
});

test('الاختيار الفاشل لا يترك شيئاً معلّقاً، والاختيار الجديد يستبدل القديم', () => {
  const imp = createLicenseImporter();
  const a = put('a.scdlic.json', validText()); imp.select(a); assert.equal(imp.hasPending(), true);
  assert.throws(() => imp.select(put('bad.scdlic.json', '{}'))); assert.equal(imp.hasPending(), false);
  imp.select(a); imp.clear(); assert.equal(imp.hasPending(), false);
});

test('القبول: اختيار وقراءة ملف جديد دون تغيير حالة الترخيص الحالي (نشط ثم منتهٍ)', async () => {
  const m = machine();
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [put('new.scdlic.json', validText())] }) };
  const h = buildHandlers({ app: { getVersion: () => '2.2.6' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog, license: { gate: m.svc.gate, restore: m.svc.restore, importer: createLicenseImporter() } });
  const run = () => h.get('scd:license:renewal-select').run({});
  for (const day of [0, 10, 31, 60]) { // نشط ثم منتهٍ
    m.setNow(T0 + day * 86400000);
    const filesBefore = snapshot(m); const stBefore = JSON.stringify(m.svc.gate.status());
    const r = await run();
    assert.equal(r.outcome, 'SELECTED'); assert.equal(r.applied, false); assert.equal(r.file.structureOk, true);
    assert.equal(JSON.stringify(m.svc.gate.status()), stBefore, 'الحالة ثابتة يوم ' + day);
    assert.equal(JSON.stringify(r.status), stBefore);
    assert.deepEqual(snapshot(m), filesBefore, 'ملفات الترخيص ثابتة بايتاً يوم ' + day);
  }
  assert.equal(m.svc.gate.status().reason, 'EXPIRED');
});

test('القناة: مفتوحة في كل الحالات، إلغاء الحوار، وغياب الخدمة', async () => {
  const m = machine();
  for (const ch of ['scd:license:renewal-select']) assert.doesNotThrow(() => m.svc.gate.guardChannel(ch), 'قبل التفعيل');
  await m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  m.setNow(T0 + 40 * 86400000); m.svc.gate.refresh();
  assert.doesNotThrow(() => m.svc.gate.guardChannel('scd:license:renewal-select'), 'بعد الانتهاء');
  const mk = (dialog, importer) => buildHandlers({ app: { getVersion: () => '2' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog, license: { gate: m.svc.gate, restore: m.svc.restore, importer } });
  const cancel = mk({ showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, createLicenseImporter());
  assert.equal((await cancel.get('scd:license:renewal-select').run({})).outcome, 'CANCELED');
  assert.equal(await acode(mk({ showOpenDialog: async () => ({ canceled: false, filePaths: [] }) }, undefined).get('scd:license:renewal-select').run({})), 'RENEWAL_UNAVAILABLE');
  const badExt = mk({ showOpenDialog: async () => ({ canceled: false, filePaths: [put('w.json', validText())] }) }, createLicenseImporter());
  assert.equal(await acode(badExt.get('scd:license:renewal-select').run({})), 'RENEWAL_FILE_EXTENSION');
});

test('عزل: وحدة الاستيراد لا تستورد الخزنة/البوابة/التفعيل ولا تكتب على القرص', () => {
  const src = read('electron/lib/license-import.cjs');
  const reqs = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((x) => x[1]).sort();
  assert.deepEqual(reqs, ['./errors.cjs', './license-verifier.cjs', 'node:crypto', 'node:fs', 'node:path']);
  assert.ok(!/(writeFile|appendFile|unlink|rename|mkdir|copyFile|rmSync|openSync)/.test(src), 'لا عمليات كتابة');
  assert.ok(!/PRIVATE KEY|privateKey/i.test(src));
});

test('الربط: القناة في channels/preload/bridge-contract + الواجهتان تستدعيانها', () => {
  const { CHANNELS } = require('../../electron/channels.cjs');
  assert.equal(CHANNELS['scd:license:renewal-select'], 3);
  for (const f of ['electron/preload.cjs', 'shims/bridge-contract.ts', 'electron/license-gate/gate.js', 'electron/license-gate/banner.js']) assert.ok(read(f).includes("'scd:license:renewal-select'"), f);
  assert.ok(read('electron/license-gate/index.html').includes('id="btnRenewal"'));
  assert.ok(read('electron/main.cjs').includes('createLicenseImporter({ logger })'));
  assert.ok(read('electron/license-gate/banner.js').includes('تجديد الترخيص'));
});
