// 3.7.3.5 — إلغاء التثبيت ثم إعادة التثبيت لا يمنح 30 يوماً جديدة
// الأقراص حقيقية (مؤقتة)، وسجل Windows وDPAPI محاكيان.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const lib = (n) => require('../../electron/lib/' + n);
const { createLicenseService } = lib('license-service.cjs');
const V = lib('license-vault.cjs'); const B = lib('license-binding.cjs'); const ID = lib('installation-id.cjs');
const S = lib('license-storage.cjs'); const M = lib('license-migration.cjs');
const fake = { protect: (t) => 'P:' + Buffer.from(t).toString('base64'), unprotect: (b) => Buffer.from(b.slice(2), 'base64').toString() };
const DAY = 86400000;

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-s4-'));
  const ud = path.join(root, 'appdata'); const pd = path.join(root, 'programdata'); const app = path.join(root, 'program-files');
  const registry = new Map();
  const reg = (cmd, args) => {
    assert.equal(cmd, 'reg');
    const name = args[args.indexOf('/v') + 1];
    if (args[0] === 'add') { registry.set(name, args[args.indexOf('/d') + 1]); return ''; }
    if (!registry.has(name)) throw Object.assign(new Error('absent'), { status: 1 });
    return `    ${name}    REG_SZ    ${registry.get(name)}\n`;
  };
  const m = { ud, pd, app, registry, t: Date.UTC(2026, 11, 11) };
  m.boot = () => { // تشغيل البرنامج بعد تثبيته
    for (const d of [ud, pd, app]) fs.mkdirSync(d, { recursive: true });
    const secureFile = path.join(ud, 'secure.json'); // التخزين الآمن يسكن داخل userData
    const load = () => (fs.existsSync(secureFile) ? JSON.parse(fs.readFileSync(secureFile, 'utf8')) : {});
    const secure = { info: () => ({ available: true }), get: (k) => load()[k] ?? null, set: (k, v) => fs.writeFileSync(secureFile, JSON.stringify({ ...load(), [k]: v })) };
    const base = { userDataDir: ud, programDataDir: pd, installDir: app, secure, execFileSync: reg, platform: 'win32' };
    m.svc = createLicenseService({ ...base, platform: 'linux', appVersion: '2.2.6', now: () => m.t, getMachineGuid: () => 'guid-s4-AAAAAAAA',
      anchors: [ID.secureAnchor(secure), ID.fileAnchor(pd), ID.registryAnchor(reg, 'win32')],
      slots: V.createDefaultSlots(base), bindingSlots: B.createDefaultBindingSlots(base),
      licenseStore: S.createProtectedStore({ dir: path.join(pd, 'license-store'), name: M.STORE_NAME, protector: fake, verify: M.verifyPayloadText }) });
    return m.svc.gate.refresh();
  };
  return m;
}
const activate = (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
async function installed() { const m = machine(); m.boot(); await activate(m); m.until = m.svc.vault.read().validUntil; m.t += 10 * DAY; return m; }
const rm = (...dirs) => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));

// ما يبقى أو يُحذف بعد إلغاء التثبيت
const CASES = {
  'إلغاء تثبيت عادي (البيانات تبقى)': (m) => rm(m.app),
  'حذف AppData أيضاً': (m) => rm(m.app, m.ud),
  'حذف ProgramData أيضاً': (m) => rm(m.app, m.pd),
  'حذف سجل Windows أيضاً': (m) => { rm(m.app); m.registry.clear(); },
  'حذف المجلدين وبقاء سجل Windows': (m) => rm(m.app, m.ud, m.pd),
};
for (const [name, uninstall] of Object.entries(CASES)) {
  test(name + ': لا فترة جديدة', async (t) => {
    const m = await installed(); uninstall(m);
    const s = m.boot();
    t.diagnostic(`allowed=${s.allowed} reason=${s.reason}`);
    if (s.allowed) assert.equal(m.svc.vault.read().validUntil, m.until);
    await activate(m).catch(() => {});
    const after = m.svc.gate.refresh();
    if (after.allowed) assert.equal(m.svc.vault.read().validUntil, m.until);
    else assert.notEqual(after.reason, 'NOT_ACTIVATED');
  });
}
test('إعادة التثبيت بعد انتهاء المدة تبقى منتهية', async () => {
  const m = await installed(); m.t += 25 * DAY; rm(m.app);
  assert.equal(m.boot().reason, 'EXPIRED'); await assert.rejects(() => activate(m));
});
test('حد معلن: حذف كل الآثار معاً يظهر كجهاز جديد', async () => {
  const m = await installed(); rm(m.app, m.ud, m.pd); m.registry.clear();
  assert.equal(m.boot().reason, 'NOT_ACTIVATED');
});
test('المثبّت لا يحذف البيانات عند إلغاء التثبيت', () => {
  const cfg = require('../../electron-builder.config.cjs');
  assert.equal(cfg.nsis.deleteAppDataOnUninstall, false);
  assert.equal(cfg.nsis.include, undefined); assert.equal(cfg.nsis.script, undefined);
});
