// الجزء 3.3 — التنبيهات وانتهاء الصلاحية: محاكاة الاقتراب والانتهاء، شارة الواجهة، التصدير بعد الانتهاء، وعدم فقدان البيانات.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const V = require('../../electron/lib/license-vault.cjs');
const ID = require('../../electron/lib/installation-id.cjs');
const { createLicenseService } = require('../../electron/lib/license-service.cjs');
const { createDataExporter } = require('../../electron/lib/license-export.cjs');
const { injectLicenseBanner, loadSource } = require('../../electron/lib/license-banner.cjs');
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');
const N = require('../../electron/license-gate/notice-core.js');

const DAY = 86400000;
const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => fs.readFileSync(path.join(desktop, p), 'utf8');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-33-'));
  const ud = path.join(root, 'userData'); const pd = path.join(root, 'ProgramData', 'SecureCaseDesk');
  const docs = path.join(ud, 'documents');
  fs.mkdirSync(path.join(docs, 'SQLite'), { recursive: true });
  fs.mkdirSync(path.join(docs, 'attachments', 'c1'), { recursive: true });
  const files = { db: path.join(docs, 'SQLite', 'securecase.db'), wal: path.join(docs, 'SQLite', 'securecase.db-wal'), pdf: path.join(docs, 'attachments', 'c1', 'مذكرة.pdf') };
  fs.writeFileSync(files.db, 'ENCRYPTED-CASES ' + 'x'.repeat(9000));
  fs.writeFileSync(files.wal, 'WAL ' + 'y'.repeat(500));
  fs.writeFileSync(files.pdf, Buffer.from('%PDF-1.4 ' + 'z'.repeat(3000)));
  const hashes = () => Object.fromEntries(Object.entries(files).map(([k, f]) => [k, sha(f)]));
  const mem = {}; const memSlot = (name) => ({ name, available: () => true, read: () => (name in mem ? mem[name] : null), write: (t) => { mem[name] = t; } });
  let t = T0; const clock = { set: (v) => { t = v; }, now: () => t };
  const svc = createLicenseService({
    userDataDir: ud, appVersion: '2.2.6', now: clock.now, programDataDir: pd, getMachineGuid: () => 'guid-3333-AAAA',
    anchors: [memSlot('id-secure'), ID.fileAnchor(pd), memSlot('id-registry')],
    slots: { records: [V.fileSlot(path.join(pd, 'license.dat'), 'programdata'), V.fileSlot(path.join(ud, 'license.dat'), 'userdata')],
      markers: [V.fileSlot(path.join(pd, 'license.mark'), 'markfile'), memSlot('secure'), memSlot('registry')] },
  });
  return { root, ud, docs, files, hashes, clock, svc };
}
const activate = (m) => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });

test('نص التنبيه: العتبات 7/3/1 والجموع العربية والساعات في آخر يوم', () => {
  const lv = (d) => N.compute({ remainingMs: d * DAY, validUntil: '2026-12-20T08:00:00.000Z' });
  assert.deepEqual([30, 8, 7, 4, 3, 2, 1, 0.5, 0].map((d) => lv(d).level), ['ok', 'ok', 'info', 'info', 'warn', 'warn', 'urgent', 'urgent', 'expired']);
  assert.equal(lv(30).chip, 'الترخيص: 30 يوماً'); assert.equal(lv(5).chip, 'الترخيص: 5 أيام'); assert.equal(lv(2).chip, 'الترخيص: يومان');
  assert.equal(lv(1).chip, 'الترخيص: يوم واحد'); assert.equal(lv(0.5).chip, 'الترخيص: 12 ساعة'); assert.equal(lv(0).chip, 'الترخيص منتهٍ');
  assert.match(lv(2).message, /ينتهي الترخيص في .*2026/); assert.match(lv(2).message, /المتبقي: يومان/);
  assert.match(lv(0).message, /بياناتك محفوظة ولم تُحذف/);
  assert.equal(N.compute({ remainingMs: null }).level, 'none', 'بلا فترة لا تنبيه');
});

test('محاكاة الأيام 0→30: الأيام المتبقية والمستوى والقيود، والبيانات لا تتغير بايتاً واحداً', async () => {
  const m = machine(); const before = m.hashes();
  await activate(m);
  const plan = [[0, 30, 'ok', true], [22, 8, 'ok', true], [23, 7, 'info', true], [27, 3, 'warn', true], [29, 1, 'urgent', true], [29.5, 1, 'urgent', true], [30, 0, 'expired', false], [45, 0, 'expired', false]];
  for (const [day, left, level, allowed] of plan) {
    m.clock.set(T0 + day * DAY);
    const s = m.svc.gate.status();
    assert.equal(s.allowed, allowed, 'day ' + day); assert.equal(s.remainingDays, left, 'day ' + day);
    assert.equal(N.compute(s).level, level, 'day ' + day);
    assert.equal(s.validUntil, new Date(T0 + 30 * DAY).toISOString(), 'تاريخ الانتهاء ثابت وواضح');
    if (!allowed) { assert.equal(s.reason, 'EXPIRED'); assert.equal(s.canExportData, true); assert.equal(s.canActivate, false, 'لا فترة جديدة'); }
    assert.deepEqual(m.hashes(), before, 'بيانات اليوم ' + day);
  }
  assert.throws(() => m.svc.gate.guardChannel('scd:db:run'), { code: 'LICENSE_REQUIRED' });
  for (const ch of ['scd:license:status', 'scd:license:export-backup', 'scd:db:close']) assert.doesNotThrow(() => m.svc.gate.guardChannel(ch), ch);
});

test('التصدير بعد الانتهاء: نسخة مطابقة بالبصمات، الأصل لا يُمس، ورفضه أثناء السريان وقبل التفعيل', async () => {
  const m = machine(); const before = m.hashes();
  const out = path.join(m.root, 'USB'); fs.mkdirSync(out);
  const closed = []; const exporter = createDataExporter({ documentsDir: m.docs, userDataDir: m.ud, appVersion: '2.2.6', closeDb: () => closed.push(1), getState: () => 'EXPIRED', now: () => T0 });
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [out] }) };
  const h = buildHandlers({ app: { getVersion: () => '2.2.6', isPackaged: true, getLocale: () => 'ar' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, platform: 'win32', arch: 'x64', dialog, license: { gate: m.svc.gate, restore: m.svc.restore, exporter } });
  const run = () => h.get('scd:license:export-backup').run({});
  assert.equal(await acode(run()), 'EXPORT_NOT_ALLOWED', 'قبل التفعيل لا بيانات تُصدَّر');
  await activate(m);
  assert.equal(await acode(run()), 'EXPORT_NOT_NEEDED', 'أثناء السريان تُستخدم نسخة البرنامج');
  m.clock.set(T0 + 31 * DAY);
  const r = await run();
  assert.equal(r.outcome, 'EXPORTED'); assert.equal(r.fileCount, 3); assert.ok(closed.length >= 1, 'إغلاق نظيف للقاعدة قبل النسخ');
  const man = JSON.parse(fs.readFileSync(path.join(r.folder, 'MANIFEST.json'), 'utf8'));
  assert.equal(man.format, 'SCD-RAW-BACKUP-1'); assert.equal(man.files.length, 3);
  for (const e of man.files) assert.equal(sha(path.join(r.folder, 'data', ...e.path.split('/'))), e.sha256, e.path);
  assert.equal(sha(path.join(r.folder, 'data', 'SQLite', 'securecase.db')), before.db);
  assert.ok(fs.existsSync(path.join(r.folder, 'README-AR.txt')));
  assert.deepEqual(m.hashes(), before, 'الأصل لم يتغير');
  const again = await run(); assert.notEqual(again.folder, r.folder, 'لا يُكتب فوق نسخة سابقة');
  const cancel = buildHandlers({ app: { getVersion: () => '2' }, getWindow: () => ({ isDestroyed: () => false }), versions: {}, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, license: { gate: m.svc.gate, restore: m.svc.restore, exporter } });
  assert.equal((await cancel.get('scd:license:export-backup').run({})).outcome, 'CANCELED');
});

test('التصدير: وجهة داخل بيانات البرنامج أو غير موجودة مرفوضة، ولا يبقى مجلد ناقص عند الفشل', async () => {
  const m = machine(); const before = m.hashes();
  const ex = createDataExporter({ documentsDir: m.docs, userDataDir: m.ud });
  assert.equal(await acode(ex.exportTo(m.docs)), 'EXPORT_DEST_INVALID');
  assert.equal(await acode(ex.exportTo(path.join(m.docs, 'attachments'))), 'EXPORT_DEST_INVALID');
  assert.equal(await acode(ex.exportTo(m.ud)), 'EXPORT_DEST_INVALID');
  assert.equal(await acode(ex.exportTo('relative/dir')), 'EXPORT_DEST_INVALID');
  assert.equal(await acode(ex.exportTo(path.join(m.root, 'nope'))), 'EXPORT_DEST_INVALID');
  const empty = createDataExporter({ documentsDir: path.join(m.root, 'none'), userDataDir: m.ud });
  const out = path.join(m.root, 'out'); fs.mkdirSync(out);
  assert.equal(await acode(empty.exportTo(out)), 'EXPORT_NO_DATA'); assert.deepEqual(fs.readdirSync(out), []);
  assert.deepEqual(m.hashes(), before);
});

// DOM مزيّف صغير يكفي لتشغيل banner.js كما هو (3.8: يدعم المسار وشجرة الإعدادات: scroller > content > [..., logoutWrap])
function fakeDom(statusFn, pathname = '/settings') {
  const mk = (tag) => ({ tag, children: [], style: {}, attrs: {}, _t: '', ls: {}, parentNode: null, visible: true,
    set textContent(v) { this._t = String(v); this.children.forEach((c) => { c.parentNode = null; }); this.children = []; }, get textContent() { return this._t + this.children.map((c) => c.textContent).join(' '); },
    get parentElement() { return this.parentNode; }, get firstElementChild() { return this.children[0] || null; },
    appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c, ref) { if (c.parentNode) c.remove(); const i = ref ? this.children.indexOf(ref) : -1; c.parentNode = this; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; },
    getClientRects() { return this.visible ? [{}] : []; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { (this.ls[t] ||= []).push(f); }, click() { (this.ls.click || []).forEach((f) => f({})); }, focus() {} });
  const body = mk('body'); const store = {}; const intervals = [];
  const all = (n, acc = []) => { acc.push(n); n.children.forEach((c) => all(c, acc)); return acc; };
  // شجرة الإعدادات: ScrollView (overflow auto) > المحتوى > [رأس، مجموعة، غلاف زر الخروج > زر]
  const scroller = mk('div'); scroller.style.overflowY = 'auto'; const content = mk('div'); const header = mk('div'); const group = mk('div');
  const logoutWrap = mk('div'); const logoutBtn = mk('div'); logoutBtn.attrs['aria-label'] = 'تسجيل الخروج'; logoutBtn._t = 'تسجيل الخروج'; logoutWrap.appendChild(logoutBtn); // 3.8.2: زر الإعدادات يحمل نصاً
  scroller.appendChild(content); [header, group, logoutWrap].forEach((x) => content.appendChild(x)); body.appendChild(scroller);
  const doc = { createElement: mk, body, addEventListener() {}, querySelectorAll: (sel) => all(body).filter((n) => sel === '[aria-label="تسجيل الخروج"]' ? n.attrs['aria-label'] === 'تسجيل الخروج' : sel === 'div,span' ? (n.tag === 'div' || n.tag === 'span') : false) };
  const sb = { document: doc, setInterval: (f, ms) => intervals.push([f, ms]), Promise,
    window: { location: { pathname }, getComputedStyle: (el) => ({ overflowY: el.style.overflowY || 'visible' }), scd: { invoke: async (ch) => { if (ch !== 'scd:license:status') throw new Error('unexpected ' + ch); return statusFn(); } }, addEventListener() {}, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } } } };
  sb.window.document = sb.document; sb.window.setInterval = sb.setInterval; sb.self = sb.window; sb.window.window = sb.window;
  const find = (n, pred, acc = []) => { if (pred(n)) acc.push(n); n.children.forEach((c) => find(c, pred, acc)); return acc; };
  return { sb, body, content, header, group, logoutWrap, store, intervals, find, text: () => body.textContent, setPath: (p) => { sb.window.location.pathname = p; } };
}
const run33 = (dom) => { vm.createContext(dom.sb); vm.runInContext(loadSource(), dom.sb); return new Promise((r) => setImmediate(r)); };
const tick = (dom) => dom.intervals.filter((i) => i[1] === 700).forEach((i) => i[0]()); // يحاكي مؤقّت التموضع

test('3.8 بطاقة الترخيص داخل الإعدادات فقط: تظهر قبل زر الخروج، وتختفي خارج /settings، ولا شارة عائمة', async () => {
  const m = machine(); await activate(m);
  const dom = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status())), '/settings'); await run33(dom);
  const root = dom.find(dom.body, (n) => n.attrs.id === 'scd-license-notice')[0];
  assert.ok(root, 'البطاقة مُنشأة'); assert.equal(root.parentNode, dom.content, 'داخل محتوى صفحة الإعدادات');
  assert.deepEqual(dom.content.children.map((c) => c), [dom.header, dom.group, root, dom.logoutWrap], 'قبل غلاف زر تسجيل الخروج مباشرة');
  assert.match(root.textContent, /الترخيص: 30 يوماً/); assert.match(root.textContent, /المالك/); assert.match(root.textContent, /رقم الترخيص/); assert.match(root.textContent, /ينتهي في/);
  assert.equal(dom.find(dom.body, (n) => n.tag === 'button' && n._t === 'تجديد الترخيص').length, 1, 'خيار التجديد داخل البطاقة');
  assert.equal(dom.find(root, (n) => n._t === 'إخفاء').length, 0, 'لا زر إخفاء (لم تعد شارة عائمة)');
  assert.equal(dom.find(dom.body, (n) => n.style.position === 'fixed').length, 0, 'لا عنصر عائم ثابت على الشاشة');
  // تنقّل إلى تبويب آخر ← تُزال؛ رجوع إلى الإعدادات ← تعود في الموضع نفسه
  dom.logoutWrap.children[0].visible = false; tick(dom); assert.equal(root.parentNode, null, 'تبويب الإعدادات مخفي: لا تظهر'); dom.logoutWrap.children[0].visible = true;
  assert.equal(dom.find(dom.body, (n) => n.attrs.id === 'scd-license-notice').length, 0);
  tick(dom); assert.equal(root.parentNode, dom.content); assert.equal(dom.content.children.indexOf(root), dom.content.children.indexOf(dom.logoutWrap) - 1);
  dom.setPath('/anything'); tick(dom); assert.equal(root.parentNode, dom.content, 'لا يعتمد على المسار');
  tick(dom); tick(dom); assert.equal(dom.content.children.filter((c) => c === root).length, 1, 'لا تكرار عند التموضع المتكرر');
  // تبويب الإعدادات مخفي (display:none) ← لا تُدرج؛ لا ينهار التطبيق
  const dom3 = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status())), '/settings');
  dom3.logoutWrap.children[0].visible = false; await run33(dom3);
  assert.equal(dom3.find(dom3.body, (n) => n.attrs.id === 'scd-license-notice').filter((n) => n.parentNode).length, 0, 'زر الخروج غير ظاهر ← لا إدراج');
  // الصفحة الرئيسية من البداية: لا شيء
  const dom4 = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status())), '/'); dom4.logoutWrap.children[0].visible = false; await run33(dom4);
  assert.equal(dom4.find(dom4.body, (n) => n.attrs.id === 'scd-license-notice').filter((n) => n.parentNode).length, 0, 'صفحة لا يظهر فيها زر الخروج: لا بطاقة');
  assert.deepEqual(dom.intervals.map((i) => i[1]).sort((a, b) => a - b), [700, 60000]);
});

test('3.8 اقتراب الانتهاء: النافذة اليومية باقية مرة واحدة، والبطاقة داخل الإعدادات تعرض التنبيه بلا إخفاء', async () => {
  const m = machine(); await activate(m);
  m.clock.set(T0 + 27.5 * DAY); // متبقٍ 3 أيام تقريباً ← warn
  const dom = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status())), '/settings');
  await run33(dom);
  const root = dom.find(dom.body, (n) => n.attrs.id === 'scd-license-notice')[0];
  assert.ok(root && root.parentNode === dom.content);
  assert.match(root.textContent, /الترخيص: 3 أيام/); assert.match(root.textContent, /ينتهي في/); assert.match(root.textContent, /2026/);
  assert.match(root.textContent, /تنبيه: الترخيص على وشك الانتهاء/);
  const dlg = dom.find(dom.body, (n) => n.attrs.role === 'alertdialog'); assert.equal(dlg.length, 1, 'نافذة التنبيه اليومية');
  const okBtn = dom.find(dlg[0], (n) => n.tag === 'button')[0]; okBtn.click();
  assert.equal(dom.find(dom.body, (n) => n.attrs.role === 'alertdialog').length, 0);
  assert.ok(Object.values(dom.store)[0].startsWith('warn:'), 'سُجّل أنها عُرضت اليوم');
  const dom2 = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status()))); dom2.store.scd_license_notice_v1 = Object.values(dom.store)[0];
  await run33(dom2); assert.equal(dom2.find(dom2.body, (n) => n.attrs.role === 'alertdialog').length, 0, 'لا تكرار في اليوم نفسه');
});

test('شارة الواجهة: ترخيص بعيد الانتهاء = بطاقة هادئة بلا نافذة، والحقن لا يتم دون سريان الترخيص', async () => {
  const m = machine(); await activate(m);
  const dom = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status()))); await run33(dom);
  assert.match(dom.text(), /الترخيص: 30 يوماً/); assert.equal(dom.find(dom.body, (n) => n.attrs.role === 'alertdialog').length, 0);
  assert.equal(dom.find(dom.body, (n) => n._t === 'إخفاء').length, 0);
  const calls = []; const wc = { isDestroyed: () => false, getURL: () => 'app://bundle/', executeJavaScript: async (s) => calls.push(s.length) };
  assert.equal(await injectLicenseBanner(wc, m.svc.gate, {}), true); assert.equal(calls.length, 1);
  m.clock.set(T0 + 31 * DAY);
  assert.equal(await injectLicenseBanner(wc, m.svc.gate, {}), false, 'منتهٍ: شاشة البوابة لها واجهتها');
  m.clock.set(T0 + DAY);
  assert.equal(await injectLicenseBanner({ ...wc, getURL: () => 'https://evil.example/' }, m.svc.gate, { isTrusted: (u) => u.startsWith('app://') }), false, 'صفحة غير موثوقة');
  assert.equal(await injectLicenseBanner({ ...wc, executeJavaScript: async () => { throw new Error('x'); } }, m.svc.gate, {}), false, 'فشل الحقن لا يكسر التطبيق');
});

test('ثوابت: القنوات متطابقة، السكربتات بلا innerHTML/eval/style inline، وشاشة الانتهاء فيها العدّاد والتجديد والتصدير', () => {
  assert.ok(read('electron/channels.cjs').includes("'scd:license:export-backup'")); assert.ok(read('electron/preload.cjs').includes("'scd:license:export-backup'"));
  assert.ok(read('shims/bridge-contract.ts').includes("'scd:license:export-backup'"));
  for (const f of ['electron/license-gate/banner.js', 'electron/license-gate/notice-core.js', 'electron/lib/license-banner.cjs', 'electron/lib/license-export.cjs']) {
    const s = read(f); for (const bad of ['innerHTML', 'outerHTML', 'eval(', 'new Function', "setAttribute('style'", 'document.write']) assert.ok(!s.includes(bad), f + ' ← ' + bad);
  }
  const html = read('electron/license-gate/index.html'); for (const id of ['id="remaining"', 'id="renewal"', 'id="btnExport"', '/notice-core.js']) assert.ok(html.includes(id), id);
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'لا سكربت inline (CSP)');
  assert.ok(read('electron/main.cjs').includes('injectLicenseBanner(win.webContents'));
});

// 3.8.2: رأس الصفحة الرئيسية فيه زر خروج «أيقونة فقط» بنفس الوصف؛ يجب ألا تظهر البطاقة هناك.
test('3.8.2 بطاقة الترخيص لا تظهر في الرئيسية بجوار زر الخروج الأيقوني، وتظهر في الإعدادات فقط', async () => {
  const m = machine(); await activate(m);
  const dom = fakeDom(() => JSON.parse(JSON.stringify(m.svc.gate.status())), '/');
  const homeHeader = dom.sb.document.createElement('div'); const homeLogout = dom.sb.document.createElement('div');
  homeLogout.attrs['aria-label'] = 'تسجيل الخروج'; homeHeader.appendChild(homeLogout); dom.body.children.unshift(homeHeader); homeHeader.parentNode = dom.body;
  dom.logoutWrap.children[0].visible = false; // تبويب الإعدادات مخفي، الرئيسية ظاهرة
  await run33(dom); tick(dom);
  const root = dom.find(dom.body, (n) => n.attrs.id === 'scd-license-notice');
  assert.equal(root.filter((n) => n.parentNode).length, 0, 'لا بطاقة في الرئيسية');
  assert.equal(homeHeader.children.length, 1, 'رأس الرئيسية لم يتغير');
  dom.logoutWrap.children[0].visible = true; tick(dom); // فتح الإعدادات
  const r = dom.find(dom.body, (n) => n.attrs.id === 'scd-license-notice')[0];
  assert.ok(r && r.parentNode === dom.content, 'البطاقة داخل الإعدادات');
  assert.equal(dom.content.children.indexOf(r), dom.content.children.indexOf(dom.logoutWrap) - 1);
});

test('3.8.2 زر خروج الإعدادات يحمل المعرّف scd-settings-logout وزر الرئيسية لا يحمله', () => {
  const st = fs.readFileSync(new URL('../../../src/app/(tabs)/settings.tsx', import.meta.url), 'utf8');
  const home = fs.readFileSync(new URL('../../../src/app/(tabs)/index.tsx', import.meta.url), 'utf8');
  assert.equal((st.match(/nativeID="scd-settings-logout"/g) || []).length, 1);
  assert.ok(!home.includes('scd-settings-logout'));
});
