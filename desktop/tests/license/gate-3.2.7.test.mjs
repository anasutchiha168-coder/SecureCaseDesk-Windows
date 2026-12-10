// الجزء 3.2.7: ربط التفعيل بتشغيل النظام — قبل التفعيل، بعده، أثناء الفترة، بعد الانتهاء، ومنع التجاوز.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const G = require('../../electron/lib/license-gate.cjs');
const { createLicenseService, trialValidator } = require('../../electron/lib/license-service.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');
const { registerIpc } = require('../../electron/ipc/register.cjs');
const { CHANNELS } = require('../../electron/channels.cjs');

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const GUID = 'machine-guid-7777-AAAA';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

// «جهاز» دائم بين التشغيلات: ملفات حقيقية في مجلد مؤقت + DPAPI/سجل في الذاكرة.
function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-gate-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  fs.mkdirSync(path.join(ud, 'documents', 'SQLite'), { recursive: true });
  const db = path.join(ud, 'documents', 'SQLite', 'securecase.db');
  fs.writeFileSync(db, 'CASES+DETAINEES+MEMOS ' + 'x'.repeat(4000));
  const mem = {};
  const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  let t = T0;
  const clock = { set: (v) => { t = v; }, now: () => t };
  const timers = { list: [], set(fn, ms) { const h = { fn, ms }; this.list.push(h); return h; }, clear(h) { this.list = this.list.filter((x) => x !== h); } };
  // «تشغيل» = خدمة جديدة بالكامل كما يحدث في main.cjs عند كل إقلاع
  const boot = (o = {}) => createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: clock.now, timers, programDataDir: pd,
    getMachineGuid: () => GUID,
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
      markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
    ...o,
  });
  return { root, ud, pd, db, dbHash: sha(db), mem, clock, timers, boot };
}

// تسجيل IPC حقيقي (register.cjs + handlers.cjs) بنافذة مزيّفة، مع خدمات تشغيلية تسجّل كل استدعاء.
function ipc(svc) {
  const calls = [];
  const mainFrame = { url: 'app://bundle/' };
  const webContents = { mainFrame, reload: () => calls.push('reload') };
  const win = { webContents, isDestroyed: () => false, isMaximized: () => false, isFullScreen: () => false, isFocused: () => true, close: () => calls.push('close') };
  const app = { getVersion: () => '2.2.6', isPackaged: true, getLocale: () => 'ar' };
  const db = new Proxy({}, { get: (_t, k) => (...a) => { calls.push('db.' + String(k)); return k === 'closeAll' ? 0 : { ok: true, a }; } });
  const secure = { get: (n) => { calls.push('secure.get:' + n); return null; }, set: (n) => calls.push('secure.set:' + n), remove: (n) => calls.push('secure.remove:' + n), info: () => ({ available: true }) };
  const handlers = new Map(); const sync = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => sync.set(ch, fn) };
  const logs = [];
  const logger = { info() {}, warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const h = buildHandlers({ app, getWindow: () => win, versions: { electron: '37', chrome: '138' }, platform: 'win32', arch: 'x64', db, secure, auth: { available: async () => false, prompt: async () => false }, license: { gate: svc.gate, restore: svc.restore } });
  registerIpc({ ipcMain, logger, getWindow: () => win, devOrigin: null, gate: svc.gate, handlers: h });
  const ev = { sender: webContents, senderFrame: mainFrame };
  const call = (ch, p) => handlers.get(ch)(ev, p);
  const callSync = (ch, p) => { const e = { ...ev, returnValue: undefined }; sync.get(ch)(e, p); return e.returnValue; };
  return { call, callSync, calls, logs };
}

const OPERATIONAL = ['scd:db:open', 'scd:db:exec', 'scd:db:run', 'scd:db:all', 'scd:db:first', 'scd:db:tx', 'scd:fs:read', 'scd:fs:write', 'scd:fs:list',
  'scd:fs:open-dialog', 'scd:fs:save-dialog', 'scd:secure:get', 'scd:secure:set', 'scd:auth:prompt', 'scd:print:to-pdf', 'scd:share:reveal'];

test('قبل التفعيل: الدخول التشغيلي مرفوض، لا عدّاد، والقنوات التشغيلية لا تُنفَّذ إطلاقاً', async () => {
  const m = machine(); const svc = m.boot();
  svc.gate.observe('launch'); svc.gate.observe('login-screen');
  const d = svc.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'NOT_ACTIVATED'); assert.equal(d.canActivate, true);
  assert.equal(fs.existsSync(path.join(m.ud, 'license.dat')), false, 'الإقلاع وشاشة الدخول لا يكتبان سجلاً');
  const io = ipc(svc);
  for (const ch of OPERATIONAL) {
    const r = await io.call(ch, { name: 'securecase_session_uid', uri: 'x', sql: 'x' });
    assert.equal(r.ok, false, ch); assert.equal(r.error.code, 'LICENSE_REQUIRED', ch);
  }
  assert.equal(io.callSync('scd:fs:read', { uri: 'x' }).error.code, 'LICENSE_REQUIRED', 'القنوات المتزامنة محروسة أيضاً');
  assert.deepEqual(io.calls.filter((c) => c.startsWith('db.') || c.startsWith('secure.')), [], 'لم يُستدعَ أي معالج تشغيلي');
  const st = await io.call('scd:license:status');
  assert.equal(st.ok, true); assert.equal(st.data.allowed, false); assert.match(st.data.displayCode, /^SCD-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  assert.equal(JSON.stringify(st.data).includes('scd1-'), false, 'لا يُكشف معرّف التثبيت الخام للواجهة');
  assert.equal((await io.call('scd:app:info')).ok, true, 'معلومات التطبيق والنافذة متاحة لشاشة التفعيل');
  assert.equal((await io.call('scd:window:state')).ok, true);
});

test('حماية البيانات: scd:db:close مسموح دائماً، والقاعدة لا تُمس في كل الحالات', async () => {
  const m = machine(); const svc = m.boot(); const io = ipc(svc);
  const r = await io.call('scd:db:close', { handle: 1 });
  assert.notEqual(r.error && r.error.code, 'LICENSE_REQUIRED');
  assert.equal(G.DATA_PROTECTION_CHANNELS.includes('scd:db:close'), true);
  assert.equal(sha(m.db), m.dbHash);
});

test('التفعيل عبر القناة: طلب ناقص يُرفض دون بدء العدّاد، ثم نجاح يفتح التشغيل من لحظة التفعيل', async () => {
  const m = machine(); const svc = m.boot(); const io = ipc(svc);
  assert.equal((await io.call('scd:license:activate', { ownerName: 'أنس' })).error.code, 'INVALID_PAYLOAD', 'بلا تأكيد');
  assert.equal((await io.call('scd:license:activate', { ownerName: ' ', confirmed: true })).error.code, 'INVALID_PAYLOAD', 'اسم فارغ');
  assert.equal((await io.call('scd:license:activate', { ownerName: 'أنس', confirmed: true, durationDays: 999 })).error.code, 'INVALID_PAYLOAD', 'لا مدة من الطلب');
  assert.equal(fs.existsSync(path.join(m.ud, 'license.dat')), false);
  m.clock.set(T0 + 3 * DAY); // تثبيت قبل 3 أيام: العدّاد يبدأ الآن لا عند التثبيت
  const r = await io.call('scd:license:activate', { ownerName: '  أنس   العبلاي ', confirmed: true });
  assert.equal(r.ok, true); assert.equal(r.data.outcome, 'ACTIVATED');
  assert.equal(r.data.status.allowed, true); assert.equal(r.data.status.remainingDays, 30); assert.equal(r.data.status.ownerName, 'أنس العبلاي');
  assert.equal(r.data.status.activatedAt, new Date(T0 + 3 * DAY).toISOString());
  const ok = await io.call('scd:db:run', { handle: 1, sql: 'select 1' });
  assert.notEqual(ok.error && ok.error.code, 'LICENSE_REQUIRED');
  assert.ok(io.calls.includes('db.run'), 'بعد التفعيل تصل الطلبات للقاعدة');
  const again = await io.call('scd:license:activate', { ownerName: 'شخص آخر', confirmed: true });
  assert.equal(again.data.outcome, 'ALREADY_ACTIVATED'); assert.equal(again.data.status.activatedAt, new Date(T0 + 3 * DAY).toISOString());
});

test('بعد التفعيل وإعادة التشغيل عدة مرات: مسموح بنفس التاريخ، والأيام المتبقية تتناقص', async () => {
  const m = machine();
  await m.boot().gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  for (const [day, left] of [[0, 30], [1, 29], [15, 15], [29, 1]]) {
    m.clock.set(T0 + day * DAY + 60000);
    const s = m.boot().gate.status(); // تشغيل جديد
    assert.equal(s.allowed, true, 'يوم ' + day); assert.equal(s.remainingDays, left, 'يوم ' + day);
    assert.equal(s.activatedAt, new Date(T0).toISOString());
  }
  assert.equal(sha(m.db), m.dbHash);
});

test('بعد انتهاء الصلاحية: رفض عند الإقلاع، والقنوات مغلقة، ولا تفعيل جديد، والبيانات محفوظة', async () => {
  const m = machine();
  await m.boot().gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  m.clock.set(T0 + 30 * DAY); // الحد بالضبط = منتهٍ (فترة نصف مفتوحة)
  const svc = m.boot(); const d = svc.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'EXPIRED'); assert.equal(d.canActivate, false);
  const io = ipc(svc);
  assert.equal((await io.call('scd:db:all', { handle: 'h', sql: 'x' })).error.code, 'LICENSE_REQUIRED');
  assert.equal((await io.call('scd:license:activate', { ownerName: 'أنس', confirmed: true })).error.code, 'ACTIVATION_NOT_ALLOWED');
  assert.match(svc.gate.status().message, /بياناتك محفوظة/);
  assert.equal(sha(m.db), m.dbHash);
});

test('انتهاء الفترة أثناء الجلسة: الحارس يغلق فوراً ويُبلَّغ main مرة واحدة', async () => {
  const m = machine(); const svc = m.boot();
  const changes = []; svc.gate.onChange((n, p) => changes.push([p.allowed, n.allowed, n.reason]));
  svc.gate.refresh(); svc.gate.watch();
  await svc.gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  assert.deepEqual(changes, [[false, true, 'OK']]);
  assert.equal(m.timers.list.length, 1, 'مؤقت انتهاء مُسلَّح');
  const io = ipc(svc);
  m.clock.set(T0 + 30 * DAY - 1);
  assert.equal(svc.gate.isAllowed(), true);
  m.clock.set(T0 + 30 * DAY + 1);
  assert.equal((await io.call('scd:db:run', { handle: 'h', sql: 'x' })).error.code, 'LICENSE_REQUIRED', 'الحارس لا ينتظر المؤقت');
  assert.deepEqual(changes[1], [true, false, 'EXPIRED']);
  m.timers.list[0] && m.timers.list[0].fn(); // المؤقت لاحقاً لا يُكرر التبليغ
  assert.equal(changes.length, 2);
  svc.gate.stop(); assert.equal(m.timers.list.length, 0);
});

test('عبث أو حذف بيانات التفعيل: رفض واسترداد إداري فقط، دون تفعيل جديد ودون مساس بالقاعدة', async () => {
  const m = machine();
  await m.boot().gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  for (const f of [path.join(m.pd, 'license.dat'), path.join(m.ud, 'license.dat')]) fs.unlinkSync(f);
  const svc = m.boot(); const d = svc.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'RECOVERY_REQUIRED'); assert.equal(d.canActivate, false); assert.equal(d.canRequestRecovery, true);
  const io = ipc(svc);
  assert.equal((await io.call('scd:license:activate', { ownerName: 'أنس', confirmed: true })).error.code, 'ACTIVATION_NOT_ALLOWED');
  const req = await io.call('scd:license:recovery-request');
  assert.equal(req.ok, true); assert.match(req.data.text, /SCD-LICENSE-RECOVERY-REQUEST/);
  assert.equal((await io.call('scd:license:recovery-apply', { text: '{"v":1}' })).error.code, 'RECOVERY_PACKAGE_INVALID');
  assert.equal(sha(m.db), m.dbHash);
});

test('تعديل تواريخ السجل لتمديد المدة: رفض (تلف)، لا تشغيل', async () => {
  const m = machine();
  await m.boot().gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  for (const f of [path.join(m.pd, 'license.dat'), path.join(m.ud, 'license.dat')]) {
    const e = JSON.parse(fs.readFileSync(f, 'utf8')); e.ct = Buffer.from('x'.repeat(40)).toString('base64'); fs.writeFileSync(f, JSON.stringify(e));
  }
  m.clock.set(T0 + 40 * DAY);
  const d = m.boot().gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'RECOVERY_REQUIRED');
});

test('تعذّر التحقق (بصمة الجهاز غير متاحة): فشل مغلق STORE_ERROR', async () => {
  const m = machine(); const svc = m.boot({ getMachineGuid: () => null });
  const d = svc.gate.refresh();
  assert.equal(d.allowed, false); assert.equal(d.reason, 'STORE_ERROR');
  const io = ipc(svc);
  assert.equal((await io.call('scd:fs:list', { uri: 'x' })).error.code, 'LICENSE_REQUIRED');
  const locked = G.createLockedGate('X');
  assert.equal(locked.isAllowed(), false);
  assert.equal(code(() => locked.guardChannel('scd:db:run')), 'LICENSE_REQUIRED');
  assert.equal(code(() => locked.guardChannel('scd:db:close')), null);
  assert.equal(code(() => locked.guardChannel('scd:license:status')), null);
});

test('عناصر التخزين الآمن المحجوزة للترخيص لا تصل إليها الواجهة حتى بعد التفعيل', async () => {
  const m = machine(); const svc = m.boot();
  await svc.gate.activate({ ownerName: 'أنس العبلاي', confirmed: true });
  const io = ipc(svc);
  for (const name of ['scd_license_marker', 'scd_installation_id']) {
    assert.equal((await io.call('scd:secure:get', { name })).error.code, 'LICENSE_RESERVED', name);
    assert.equal((await io.call('scd:secure:remove', { name })).error.code, 'LICENSE_RESERVED', name);
    assert.equal((await io.call('scd:secure:set', { name, value: 'x' })).error.code, 'LICENSE_RESERVED', name);
  }
  assert.equal((await io.call('scd:secure:get', { name: 'securecase_session_uid' })).ok, true, 'بقية الأسرار تعمل');
});

test('المُتحقِّق: يرفض أي طلب بلا تأكيد أو باسم غير صالح أو بمعرّف غير صالح', async () => {
  const id = 'scd1-0123456789abcdef0123456789abcdef';
  assert.equal(await trialValidator({ installationId: id, request: { ownerName: 'أنس', confirmed: true } }), true);
  assert.equal(await trialValidator({ installationId: id, request: { ownerName: 'أنس' } }), false);
  assert.equal(await trialValidator({ installationId: id, request: { ownerName: 'a\u0000b', confirmed: true } }), false);
  assert.equal(await trialValidator({ installationId: 'bad', request: { ownerName: 'أنس', confirmed: true } }), false);
});

test('القنوات: كل قناة غير مفتوحة صراحةً محروسة (قائمة بيضاء للمفتوح لا قائمة سوداء)', () => {
  const svc = machine().boot();
  const open = Object.keys(CHANNELS).filter((ch) => code(() => svc.gate.guardChannel(ch)) === null).sort();
  assert.deepEqual(open, [...G.OPEN_CHANNELS, ...G.DATA_PROTECTION_CHANNELS,
    'scd:license:activate', 'scd:license:export-backup', 'scd:license:recovery-apply', 'scd:license:recovery-request', 'scd:license:renewal-apply', 'scd:license:renewal-select', 'scd:license:renewal-verify', 'scd:license:status'].sort());
  assert.equal(code(() => svc.gate.guardChannel('scd:db:new-future-channel')), 'LICENSE_REQUIRED', 'أي قناة مستقبلية محروسة افتراضياً');
});

test('main.cjs: البوابة مربوطة بالإقلاع والبروتوكول والتنقل والقنوات (لا تجاوز بواجهة أخرى)', () => {
  const s = read('electron/main.cjs');
  for (const must of ['createLicenseService(', "observe('launch')", 'licenseLocked() ? GATE_ROOT : appRoot', 'licenseLocked() ? null : DEV_ORIGIN',
    'win.loadURL(entryUrl())', 'gate: LICENSE_ENFORCED ? licenseGate : null', 'createLockedGate(', 'dbService.closeAll()', 'licenseGate.watch()',
    '!app.isPackaged && (SMOKE || DEV) && process.env.SCD_WEB_ROOT']) assert.ok(s.includes(must), must);
  assert.ok(!s.includes('win.loadURL(DEV_ORIGIN || sec.APP_ENTRY)'), 'لا تحميل مباشر للواجهة يتجاوز البوابة');
  // تهيئة الترخيص قبل تسجيل القنوات وقبل إنشاء النافذة
  assert.ok(s.indexOf('createLicenseService(') < s.indexOf('registerIpc('));
  assert.ok(s.indexOf('createLicenseService(') < s.indexOf('const win = createWindow()'));
});

test('شاشة البوابة: ملفات داخل electron/ (تدخل EXE)، RTL عربية، بلا سكربت مضمَّن، ولا تستدعي إلا قنوات مسموحة', () => {
  const html = read('electron/license-gate/index.html'); const js = read('electron/license-gate/gate.js');
  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.ok(!/<script>[^<]/.test(html) && !/\son[a-z]+="/i.test(html), 'لا inline script ولا معالجات مضمَّنة (CSP)');
  const used = [...js.matchAll(/'(scd:[a-z-]+:[a-z-]+)'/g)].map((x) => x[1]);
  for (const ch of used) assert.ok(ch.startsWith('scd:license:') || G.OPEN_CHANNELS.includes(ch), ch);
  const sec = require('../../electron/lib/security.cjs');
  const gateRoot = path.join(desktop, 'electron', 'license-gate');
  const r = sec.resolveRequest(gateRoot, '/cases/12'); // أي مسار للواجهة ← شاشة البوابة
  assert.equal(r.status, 200); assert.equal(path.basename(r.file), 'index.html');
  assert.equal(sec.resolveRequest(gateRoot, '/_expo/static/js/web/entry.js').status, 404, 'ملفات الواجهة لا تُخدم من جذر البوابة');
});
