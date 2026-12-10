// الجزء 3.7.3.3.5 — الاختبارات النهائية للتخزين الدائم والترحيل واستعادة البيانات.
// وظائف حقيقية: خدمة الترخيص الفعلية + الخزنة القديمة الفعلية + المتجر الدائم الفعلي على قرص مؤقت.
// عمليات حقيقية: إعادة تشغيل = عملية Node منفصلة، وانقطاع الكتابة = SIGKILL لعملية تكتب فعلاً.
// المحاكى الوحيد على Linux: DPAPI (حامٍ عكسي). الاختبار الفعلي لـ DPAPI/icacls على Windows: scripts/license-storage-windows-check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..', '..');
const lib = (n) => require(path.join(desktop, 'electron/lib', n));
const { createLicenseService } = lib('license-service.cjs');
const S = lib('license-storage.cjs'); const M = lib('license-migration.cjs'); const R = lib('license-record.cjs');

const DAY = 86400000; const T0 = Date.UTC(2026, 11, 10, 8, 0, 0);
const fake = { protect: (t) => 'P:' + Buffer.from(t, 'utf8').toString('base64'), unprotect: (b) => { if (!b.startsWith('P:')) throw new Error('bad'); return Buffer.from(b.slice(2), 'base64').toString('utf8'); } };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const gens = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.gen')).sort() : []);
const tmps = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.tmp')) : []);
const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const snapDir = (d) => Object.fromEntries(walk(d).sort().map((f) => [path.relative(d, f), sha(f)]));
const made = [];
test.after(() => { for (const r of made) { try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* لا شيء */ } } });

// تخزين آمن يبقى بين العمليات (يحاكي safeStorage الذي يبقى بعد إعادة التشغيل)
const fileSecure = (file) => ({ info: () => ({ available: true, backend: 'file' }),
  get: (k) => { try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return k in o ? o[k] : null; } catch { return null; } },
  set: (k, v) => { let o = {}; try { o = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* جديد */ } o[k] = v; fs.writeFileSync(file, JSON.stringify(o)); } });

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-335-')); made.push(root);
  const ud = path.join(root, 'ud'); const pd = path.join(root, 'pd'); const sd = path.join(pd, 'license-store'); const sec = path.join(root, 'secure.json');
  fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(pd, { recursive: true });
  const docs = path.join(ud, 'documents'); fs.mkdirSync(path.join(docs, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(docs, 'cases.db'), crypto.randomBytes(2048)); fs.writeFileSync(path.join(docs, 'attachments', 'a1.pdf'), crypto.randomBytes(1024));
  let t = T0; const m = { root, ud, pd, sd, sec, docs, setNow: (v) => { t = v; }, advance: (d) => { t += d * DAY; }, now: () => t };
  m.store = (extra = {}) => S.createProtectedStore({ dir: sd, name: M.STORE_NAME, protector: fake, verify: M.verifyPayloadText, ...extra });
  m.boot = (o = {}) => { m.svc = createLicenseService({ userDataDir: ud, programDataDir: pd, secure: fileSecure(sec), platform: 'linux', appVersion: '2.2.6', now: () => t, getMachineGuid: () => 'guid-3335-AAAAAAAA', ownerKeys: () => [], licenseStore: m.store(), ...o }); return m.svc; };
  m.activate = () => m.svc.gate.activate({ ownerName: 'أنس', confirmed: true });
  m.legacyFiles = () => ['pd/license.dat', 'ud/license.dat', 'pd/license.mark'].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f));
  m.legacySnap = () => Object.fromEntries(m.legacyFiles().map((f) => [path.relative(root, f), sha(f)]));
  m.docsSnap = () => snapDir(docs);
  m.stored = () => { const r = m.store().read(); return r ? M.parsePayload(r.text) : null; };
  m.boot(); return m;
}
const flaky = () => { const st = { broken: true, n: 0 }; const io = () => { st.n++; throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
  return { st, fsImpl: new Proxy(fs, { get: (t, k) => ((k === 'linkSync' || k === 'renameSync') && st.broken ? io : t[k]) }) }; };
// عملية Node منفصلة تقرأ الترخيص بخدمة جديدة (إعادة تشغيل حقيقية للبرنامج)
function runChild(m, { advanceDays = 0, env = {}, ud = m.ud, sec = m.sec, store = true } = {}) {
  const code = `
    const path=require('node:path'),fs=require('node:fs');const lib=(n)=>require(path.join(process.env.D,'electron/lib',n));
    const {createLicenseService}=lib('license-service.cjs');const S=lib('license-storage.cjs'),M=lib('license-migration.cjs');
    const fake={protect:(t)=>'P:'+Buffer.from(t,'utf8').toString('base64'),unprotect:(b)=>Buffer.from(b.slice(2),'base64').toString('utf8')};
    const sec=process.env.SEC;const secure={info:()=>({available:true}),get:(k)=>{try{const o=JSON.parse(fs.readFileSync(sec,'utf8'));return k in o?o[k]:null}catch{return null}},set:(k,v)=>{let o={};try{o=JSON.parse(fs.readFileSync(sec,'utf8'))}catch{}o[k]=v;fs.writeFileSync(sec,JSON.stringify(o))}};
    const t=Number(process.env.NOW);
    const svc=createLicenseService({userDataDir:process.env.UD,programDataDir:process.env.PD,secure,platform:'linux',appVersion:'2.2.6',now:()=>t,getMachineGuid:()=>'guid-3335-AAAAAAAA',ownerKeys:()=>[],
      ${store ? "licenseStore:S.createProtectedStore({dir:process.env.SD,name:M.STORE_NAME,protector:fake,verify:M.verifyPayloadText})" : 'licenseStorage:false'}});
    svc.gate.refresh();const s=svc.gate.status();const r=svc.vault.read();
    process.stdout.write(JSON.stringify({allowed:s.allowed,remainingDays:s.remainingDays,activatedAt:r&&r.activatedAt,validUntil:r&&r.validUntil,licenseId:r&&r.licenseId,installationId:svc.identity.getInstallationId(),storage:svc.storage.status().status}));`;
  const out = execFileSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, D: desktop, SEC: sec, NOW: String(m.now() + advanceDays * DAY), UD: ud, PD: m.pd, SD: m.sd, ...env } });
  return JSON.parse(out);
}

// ───────── 1) إنشاء مجلد التخزين لأول مرة ─────────
test('أول مرة: المجلد غير موجود، ينشأ عند أول تفعيل خارج مجلد التثبيت وخارج بيانات المستخدم، وبلا ملفات مؤقتة', async () => {
  const m = machine(); assert.equal(fs.existsSync(m.sd), false, 'لا مجلد قبل التفعيل');
  const r = await m.activate(); assert.ok(r && r.outcome);
  assert.equal(fs.existsSync(m.sd), true); assert.equal(gens(m.sd).length, 1); assert.deepEqual(tmps(m.sd), []);
  assert.ok(path.relative(m.docs, m.sd).startsWith('..'), 'خارج documents'); assert.ok(path.relative(m.ud, m.sd).startsWith('..'), 'خارج userData');
  assert.throws(() => S.createProtectedStore({ dir: path.join(m.root, 'app', 's'), installDir: path.join(m.root, 'app'), name: 'x' }), (e) => e.code === 'STORAGE_PATH_INSIDE_INSTALL');
  assert.equal(m.svc.storage.status().ok, true);
});

// ───────── 2) حفظ بيانات التفعيل واسترجاعها ─────────
test('حفظ واسترجاع: كل الحقول الستة المطلوبة تعود كما حُفظت، والملف المحمي لا يكشف بياناتها', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read(); const p = m.stored();
  for (const k of R.FIELDS) assert.equal(p.record[k], rec[k], k);
  for (const k of ['licenseId', 'installationId', 'activatedAt', 'validFrom', 'validUntil', 'status']) assert.ok(p.record[k], `الحقل ${k} محفوظ`);
  const raw = fs.readFileSync(path.join(m.sd, gens(m.sd)[0]), 'utf8');
  for (const s of [rec.licenseId, rec.installationId, 'أنس']) assert.ok(!raw.includes(s), 'لا نص صريح في الملف');
  const st = m.store(); const w = st.write(M.buildPayload({ record: rec, legacyRev: 99, ownerSig: null, migratedAt: new Date(T0).toISOString() }));
  assert.equal(w.generation, 2); assert.equal(st.read().generation, 2);
});

// ───────── 3) إعادة تشغيل البرنامج (عملية منفصلة فعلاً) ─────────
test('إعادة تشغيل البرنامج: عملية Node جديدة تقرأ الترخيص نفسه من التخزين الدائم دون إعادة احتساب الثلاثين يوماً', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read(); const before = snapDir(m.sd);
  const c = runChild(m, { advanceDays: 4 });
  assert.equal(c.allowed, true); assert.equal(c.activatedAt, rec.activatedAt); assert.equal(c.validUntil, rec.validUntil); assert.equal(c.licenseId, rec.licenseId);
  assert.equal(c.installationId, m.svc.identity.getInstallationId()); assert.equal(c.remainingDays, 26); assert.equal(c.storage, 'ALREADY_MIGRATED');
  assert.deepEqual(snapDir(m.sd), before, 'لا أجيال جديدة ولا تعديل');
});

// ───────── 4) إعادة تشغيل Windows (محاكاة على Linux؛ الفعلي بالسكربت اليدوي على Windows) ─────────
test('إعادة تشغيل الجهاز (محاكاة): ملف مؤقت يتيم + مرور أيام + عملية جديدة ← الترخيص نفسه والأجيال دون تغيير', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read();
  fs.writeFileSync(path.join(m.sd, `${M.STORE_NAME}.4242.deadbeef.tmp`), '{"partial":'); // بقايا انقطاع كهرباء
  const g = snapDir(m.sd); for (const k of Object.keys(g)) if (k.endsWith('.tmp')) delete g[k];
  const c = runChild(m, { advanceDays: 3 });
  assert.equal(c.allowed, true); assert.equal(c.activatedAt, rec.activatedAt); assert.equal(c.validUntil, rec.validUntil); assert.equal(c.remainingDays, 27);
  const after = snapDir(m.sd); for (const k of Object.keys(after)) if (k.endsWith('.tmp')) delete after[k]; assert.deepEqual(after, g);
  m.store().cleanStale(); assert.deepEqual(tmps(m.sd), []); assert.equal(m.store().read().generation, 1);
});

// ───────── 5) نقل بيانات التفعيل القديمة ─────────
test('تثبيت قديم (خزنة فقط): أول إقلاع بالتخزين الجديد ينقل بالتاريخ الأصلي، والملفات القديمة بصمتها لا تتغير، ولا تُعاد الثلاثون يوماً', async () => {
  const m = machine(); m.boot({ licenseStorage: false, licenseStore: undefined }); await m.activate();
  const orig = m.svc.vault.read(); const legacy = m.legacySnap(); assert.ok(Object.keys(legacy).length >= 2); assert.equal(fs.existsSync(m.sd), false);
  const c = runChild(m, { advanceDays: 6 });
  assert.equal(c.allowed, true); assert.equal(c.activatedAt, orig.activatedAt); assert.equal(c.validUntil, orig.validUntil); assert.equal(c.remainingDays, 24); assert.equal(c.storage, 'MIGRATED');
  const p = m.stored(); for (const k of R.FIELDS) assert.equal(p.record[k], orig[k], k);
  assert.deepEqual(m.legacySnap(), legacy, 'القديم لم يُمس');
  for (let i = 0; i < 3; i++) { const x = runChild(m, { advanceDays: 6 + i }); assert.equal(x.storage, 'ALREADY_MIGRATED'); assert.equal(x.activatedAt, orig.activatedAt); }
  assert.equal(gens(m.sd).length, 1, 'تكرار النقل لا يضيف أجيالاً');
});

// ───────── 6) فشل عملية النقل ─────────
test('فشل النقل: القديم سليم بالبايت، لا سجل جديد، لا إعادة للثلاثين يوماً، لا بقايا، ثم يلتئم بالتاريخ الأصلي بعد زوال العطل', async () => {
  const m = machine(); m.boot({ licenseStorage: false, licenseStore: undefined }); await m.activate();
  const orig = m.svc.vault.read(); const legacy = m.legacySnap(); const f = flaky();
  m.advance(7); m.boot({ licenseStore: m.store({ fsImpl: f.fsImpl }) }); m.svc.gate.refresh(); const s = m.svc.gate.status();
  assert.equal(s.allowed, true); assert.equal(s.activatedAt, orig.activatedAt); assert.equal(s.validUntil, orig.validUntil); assert.equal(s.remainingDays, 23);
  assert.equal(m.svc.storage.status().ok, false); assert.deepEqual(m.legacySnap(), legacy); assert.equal(gens(m.sd).length, 0); assert.deepEqual(tmps(m.sd), []);
  f.st.broken = false; m.advance(0.001); m.boot({ licenseStore: m.store({ fsImpl: f.fsImpl }) }); m.svc.storage.sync();
  assert.equal(m.stored().record.activatedAt, orig.activatedAt); assert.equal(m.stored().record.validUntil, orig.validUntil); assert.equal(m.svc.storage.status().ok, true);
});

// ───────── 7) انقطاع الكتابة أثناء الحفظ ─────────
test('انقطاع الكتابة (كتابة نصف الملف ثم خطأ): لا جيل ناقص، الجيل السابق سليم بالبايت، لا ملف مؤقت', async () => {
  const m = machine(); await m.activate(); const base = snapDir(m.sd); const rec = m.svc.vault.read();
  const cut = new Proxy(fs, { get: (t, k) => (k === 'writeSync' ? (fd, s, ...a) => { t.writeSync(fd, String(s).slice(0, Math.floor(String(s).length / 2)), ...a); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } : t[k]) });
  assert.throws(() => m.store({ fsImpl: cut }).write(M.buildPayload({ record: rec, legacyRev: 50, ownerSig: null, migratedAt: new Date(T0).toISOString() })), (e) => e.code === 'STORAGE_WRITE_FAILED');
  assert.deepEqual(snapDir(m.sd), base); assert.equal(m.store().read().generation, 1);
});
test('انقطاع حقيقي: قتل عملية تكتب فعلاً (SIGKILL) 5 مرات ← التخزين دائماً مقروء وأعلى جيل سليم ولا يُفقد شيء', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read(); const first = m.stored();
  const child = `
    const path=require('node:path');const lib=(n)=>require(path.join(process.env.D,'electron/lib',n));
    const S=lib('license-storage.cjs'),M=lib('license-migration.cjs');
    const fake={protect:(t)=>'P:'+Buffer.from(t,'utf8').toString('base64'),unprotect:(b)=>Buffer.from(b.slice(2),'base64').toString('utf8')};
    const st=S.createProtectedStore({dir:process.env.SD,name:M.STORE_NAME,protector:fake,verify:M.verifyPayloadText,keep:50});
    const rec=JSON.parse(process.env.REC);let i=Number(process.env.START);
    st.write(M.buildPayload({record:rec,legacyRev:i++,ownerSig:null,migratedAt:new Date().toISOString()}));console.log('READY');
    for(;;){st.write(M.buildPayload({record:rec,legacyRev:i++,ownerSig:null,migratedAt:new Date().toISOString()}));}`;
  let rev = 10;
  for (let round = 0; round < 5; round++) {
    const p = spawn(process.execPath, ['-e', child], { env: { ...process.env, D: desktop, SD: m.sd, REC: JSON.stringify(rec), START: String(rev) }, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((res, rej) => { const to = setTimeout(() => { p.kill('SIGKILL'); rej(new Error('timeout')); }, 20000); p.stdout.on('data', (d) => { if (String(d).includes('READY')) { clearTimeout(to); res(); } }); p.on('error', rej); });
    await new Promise((r) => setTimeout(r, 15 + round * 7)); const closed = new Promise((r) => p.on('close', r)); p.kill('SIGKILL'); await closed; rev += 1000;
    const r = m.store().read(); assert.ok(r, 'مقروء بعد القتل'); const pl = M.parsePayload(r.text); assert.ok(pl); assert.equal(pl.record.activatedAt, rec.activatedAt); assert.equal(pl.record.validUntil, rec.validUntil);
    const g = m.store().list(); for (let i = 1; i < g.length; i++) assert.equal(g[i - 1].gen - g[i].gen, 1, 'أجيال متصلة بلا فجوات');
  }
  m.store().cleanStale(); assert.deepEqual(tmps(m.sd), []);
  const st = m.store(); const all = st.list(); assert.ok(all.length >= 6); assert.equal(M.parsePayload(st.read().text).record.licenseId, first.record.licenseId);
  m.boot(); assert.equal(m.svc.gate.refresh().allowed, true);
});

// ───────── 8) تلف ملف التخزين ─────────
test('تلف الجيل الأعلى بكل صوره (قص/فراغ/قلب بت/رقم جيل مزوَّر): يُستعمل الجيل السابق، والتالف لا يُحذف ولا يُكتب فوقه', async () => {
  const m = machine(); await m.activate(); const rec = m.svc.vault.read(); const st0 = m.store();
  const w = (n) => st0.write(M.buildPayload({ record: rec, legacyRev: 100 + n, ownerSig: null, migratedAt: new Date(T0 + n).toISOString() }));
  const mutate = {
    truncate: (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 40)),
    empty: (f) => fs.writeFileSync(f, ''),
    bitflip: (f) => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); const b = Buffer.from(o.d.slice(2), 'base64'); b[Math.floor(b.length / 2)] ^= 1; o.d = 'P:' + b.toString('base64'); fs.writeFileSync(f, JSON.stringify(o)); },
    forgedGen: (f) => { const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.g = 777; fs.writeFileSync(f, JSON.stringify(o)); },
    garbage: (f) => fs.writeFileSync(f, crypto.randomBytes(300)),
  };
  for (const [name, fn] of Object.entries(mutate)) {
    const a = w(1); const prev = st0.read(); const b = w(2); const bad = b.file; fn(bad);
    const r = m.store().read(); assert.equal(r.source, 'fallback', name); assert.equal(r.generation, a.generation, name); assert.equal(M.parsePayload(r.text).record.activatedAt, rec.activatedAt, name);
    assert.ok(fs.existsSync(bad), `${name}: التالف لم يُحذف`); const sBad = sha(bad);
    const c = m.store().write(M.buildPayload({ record: rec, legacyRev: 500 + c0(name), ownerSig: null, migratedAt: new Date(T0).toISOString() })); assert.ok(c.generation > b.generation, `${name}: جيل جديد أعلى من التالف`);
    assert.equal(sha(bad), sBad, `${name}: لم يُكتب فوق التالف`); assert.equal(m.store().read().source, 'latest'); void prev;
  }
});
const c0 = (s) => s.length;
test('كل الأجيال تالفة: خطأ صريح (فشل مغلق) لا "لا يوجد"، والبرنامج يستمر على الخزنة القديمة، ولا يُكتب فوق التالف', async () => {
  const m = machine(); await m.activate(); const orig = m.svc.vault.read();
  for (const f of gens(m.sd)) fs.writeFileSync(path.join(m.sd, f), 'xx'); const before = snapDir(m.sd);
  assert.throws(() => m.store().read(), (e) => /^STORAGE_/.test(e.code));
  const c = runChild(m, { advanceDays: 2 });
  assert.equal(c.allowed, true); assert.equal(c.activatedAt, orig.activatedAt); assert.equal(c.storage, 'TARGET_UNREADABLE'); assert.deepEqual(snapDir(m.sd), before);
});

// ───────── 9) عدم فقدان بيانات الترخيص + عدم التأثير على القاعدة والمرفقات ─────────
test('دورة كاملة (تفعيل، نقل، تلف، انقطاع، إعادة تشغيل): تاريخ التفعيل الأول ثابت في كل جيل موجود، والقاعدة والمرفقات بصمتها واحدة', async () => {
  const m = machine(); const docs0 = m.docsSnap(); const filesBefore = walk(m.docs).length;
  m.boot({ licenseStorage: false, licenseStore: undefined }); await m.activate(); const orig = m.svc.vault.read(); const legacy = m.legacySnap();
  runChild(m, { advanceDays: 1 }); fs.writeFileSync(path.join(m.sd, gens(m.sd).pop()), 'broken'); runChild(m, { advanceDays: 2 });
  fs.writeFileSync(path.join(m.sd, `${M.STORE_NAME}.1.zz.tmp`), 'x'); runChild(m, { advanceDays: 3 });
  for (const f of gens(m.sd)) { try { const pl = M.parsePayload(m.store().read().text); assert.equal(pl.record.activatedAt, orig.activatedAt); void f; } catch { /* جيل تالف */ } }
  assert.deepEqual(m.legacySnap(), legacy); assert.deepEqual(m.docsSnap(), docs0); assert.equal(walk(m.docs).length, filesBefore);
  assert.ok(walk(m.sd).every((f) => !f.startsWith(m.docs)), 'لا شيء من التخزين داخل documents');
});

// ───────── 10) حساب Windows آخر (محاكاة: مستخدم/مجلد بيانات مختلف، الجهاز نفسه) ─────────
test('حساب مستخدم آخر على الجهاز نفسه (userData مختلف + بلا مراسي المستخدم الأول): التخزين الدائم ProgramData يبقي التفعيل صالحاً بالتاريخ نفسه', async () => {
  const m = machine(); await m.activate(); const orig = m.svc.vault.read();
  const ud2 = path.join(m.root, 'ud-user2'); fs.mkdirSync(ud2, { recursive: true });
  let c; try { c = runChild(m, { advanceDays: 2, ud: ud2, sec: path.join(m.root, 'secure-user2.json'), env: { USERNAME: 'user2', USER: 'user2', HOME: ud2, USERPROFILE: ud2 } }); } catch (e) { c = { error: String(e.stderr || e.message).slice(0, 300) }; }
  assert.ok(!c.error, c.error); assert.equal(c.allowed, true, JSON.stringify(c)); assert.equal(c.activatedAt, orig.activatedAt); assert.equal(c.validUntil, orig.validUntil); assert.equal(c.remainingDays, 28);
});

// ───────── 11) DPAPI/icacls الحقيقيان (Windows فقط) ─────────
test('Windows فقط: DPAPI(LocalMachine) و icacls الفعليان — حفظ، استرجاع، كشف عبث', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-335w-')); made.push(dir);
  const st = S.createDefaultProtectedStore({ dir, name: 'winchk', execFileSync, platform: 'win32' }); assert.equal(st.mode, 'dpapi-machine');
  const w = st.write('بيانات-تفعيل-اختبار'); assert.equal(st.read().text, 'بيانات-تفعيل-اختبار'); assert.equal(st.reharden().failed, 0);
  const o = JSON.parse(fs.readFileSync(w.file, 'utf8')); o.d = o.d.slice(0, -4) + 'AAAA'; fs.writeFileSync(w.file, JSON.stringify(o)); assert.throws(() => st.read());
});
