// الجزء 3.7.3.3.2 — اختبارات التخزين الدائم المحمي بالأجيال (وظيفة حقيقية على قرص مؤقت؛ DPAPI يُحاكى بحامٍ عكسي لأن الاختبار على Linux).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const S = require(path.join(here, '../../electron/lib/license-storage.cjs'));

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-store-'));
const fakeProtector = { protect: (t) => 'P:' + Buffer.from(t, 'utf8').toString('base64'), unprotect: (b) => { if (!b.startsWith('P:')) throw new Error('bad'); return Buffer.from(b.slice(2), 'base64').toString('utf8'); } };
const rec = (n) => JSON.stringify({ licenseId: `L-${n}`, activatedAt: '2026-12-10T00:00:00.000Z', validUntil: '2027-01-09T00:00:00.000Z' });
const mk = (dir, extra = {}) => S.createProtectedStore({ dir, name: 'license', protector: fakeProtector, ...extra });
const gens = (d) => fs.readdirSync(d).filter((f) => f.endsWith('.gen')).sort();
const tmps = (d) => fs.readdirSync(d).filter((f) => f.endsWith('.tmp'));

test('إنشاء مجلد التخزين لأول مرة + لا بيانات = null', () => {
  const d = path.join(tmpDir(), 'a', 'b'); const st = mk(d);
  assert.equal(st.read(), null);
  const w = st.write(rec(1)); assert.equal(w.generation, 1); assert.ok(fs.existsSync(w.file));
});
test('حفظ واسترجاع + إعادة التشغيل (نسخة جديدة من المتجر) + ترقيم الأجيال', () => {
  const d = tmpDir(); mk(d).write(rec(1)); mk(d).write(rec(2));
  const r = mk(d).read(); assert.equal(r.text, rec(2)); assert.equal(r.generation, 2); assert.equal(r.source, 'latest');
});
test('الملف على القرص محمي: لا نص عادي للبيانات', () => {
  const d = tmpDir(); const st = mk(d); const w = st.write(rec(1));
  assert.ok(!fs.readFileSync(w.file, 'utf8').includes('L-1'));
});
test('لا استبدال أبداً: محتوى الجيل القديم لا يتغير بعد حفظ جديد', () => {
  const d = tmpDir(); const st = mk(d); const w1 = st.write(rec(1)); const before = fs.readFileSync(w1.file, 'utf8');
  st.write(rec(2)); st.write(rec(3));
  assert.equal(fs.readFileSync(w1.file, 'utf8'), before);
});
test('prune: يبقي أحدث 3 فقط، ولا يعاد استعمال الأرقام', () => {
  const d = tmpDir(); const st = mk(d); for (let i = 1; i <= 5; i++) st.write(rec(i));
  assert.equal(gens(d).length, 3); assert.ok(gens(d)[0].endsWith('0000000003.gen'));
  assert.equal(st.write(rec(6)).generation, 6);
});
test('الجيل الأحدث تالف ← الرجوع للأسبق مع source=fallback وتسجيل المتخطّى (لا حذف)', () => {
  const d = tmpDir(); const st = mk(d); st.write(rec(1)); const w2 = st.write(rec(2));
  fs.writeFileSync(w2.file, '{"v":1,garbage');
  const r = mk(d).read(); assert.equal(r.source, 'fallback'); assert.equal(r.text, rec(1)); assert.equal(r.skipped[0].generation, 2);
  assert.ok(fs.existsSync(w2.file)); // التالف يبقى للتحليل
});
test('كل الأجيال تالفة ← خطأ صريح وليس null', () => {
  const d = tmpDir(); const st = mk(d); st.write(rec(1)); st.write(rec(2));
  for (const f of gens(d)) fs.writeFileSync(path.join(d, f), 'xx');
  assert.throws(() => mk(d).read(), (e) => e.code === 'STORAGE_CORRUPT');
});
test('تعديل البيانات داخل الغلاف ← فشل سلامة', () => {
  const d = tmpDir(); const st = mk(d); const w = st.write(rec(1));
  const e = JSON.parse(fs.readFileSync(w.file, 'utf8')); e.d = fakeProtector.protect(rec(9)); fs.writeFileSync(w.file, JSON.stringify(e));
  assert.throws(() => mk(d).read(), (x) => x.code === 'STORAGE_INTEGRITY');
});
test('التراجع بإعادة تسمية جيل قديم باسم أحدث ← يُرفض (رقم الجيل داخل الملف) ويُستعمل السليم', () => {
  const d = tmpDir(); const st = mk(d); const w1 = st.write(rec(1)); st.write(rec(2));
  fs.copyFileSync(w1.file, path.join(d, 'license.0000000003.gen'));
  const r = mk(d).read(); assert.equal(r.text, rec(2)); assert.equal(r.skipped[0].code, 'STORAGE_GENERATION_MISMATCH');
});
test('انقطاع النشر (فشل link وrename) ← الأجيال السابقة سليمة ولا مؤقتات', () => {
  const d = tmpDir(); const st = mk(d); st.write(rec(1));
  const io = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
  const bad = { ...fs, linkSync: io, renameSync: io };
  assert.throws(() => mk(d, { fsImpl: bad }).write(rec(2)), (e) => e.code === 'STORAGE_WRITE_FAILED');
  assert.equal(mk(d).read().text, rec(1)); assert.deepEqual(tmps(d), []); assert.equal(gens(d).length, 1);
});
test('فشل الكتابة نفسها (ENOSPC) ← السابق سليم', () => {
  const d = tmpDir(); mk(d).write(rec(1));
  const bad = { ...fs, writeSync: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } };
  assert.throws(() => mk(d, { fsImpl: bad }).write(rec(2)), (e) => e.code === 'STORAGE_WRITE_FAILED');
  assert.equal(mk(d).read().text, rec(1)); assert.deepEqual(tmps(d), []);
});
test('فشل حماية DPAPI عند الحفظ ← لا جيل جديد', () => {
  const d = tmpDir(); mk(d).write(rec(1));
  const st = mk(d, { protector: { protect: () => { throw new Error('dpapi down'); }, unprotect: fakeProtector.unprotect } });
  assert.throws(() => st.write(rec(2)), (e) => e.code === 'STORAGE_PROTECT_FAILED');
  assert.equal(gens(d).length, 1);
});
test('حامٍ ينتج ملفاً لا يُقرأ ← يُرفض قبل النشر', () => {
  const d = tmpDir(); mk(d).write(rec(1));
  const st = mk(d, { protector: { protect: fakeProtector.protect, unprotect: () => 'other' } });
  assert.throws(() => st.write(rec(2)), (e) => e.code === 'STORAGE_INTEGRITY');
  assert.equal(gens(d).length, 1); assert.deepEqual(tmps(d), []);
});
test('تنازع حسابين على الرقم نفسه ← إعادة المحاولة برقم أعلى دون استبدال ملف الآخر', () => {
  const d = tmpDir(); const st0 = mk(d); st0.write(rec(1)); let first = true;
  const racy = { ...fs, linkSync: (a, b) => { if (first) { first = false; fs.writeFileSync(b, 'OTHER-WRITER'); } return fs.linkSync(a, b); } };
  const w = mk(d, { fsImpl: racy }).write(rec(2));
  assert.equal(w.generation, 3); assert.equal(fs.readFileSync(path.join(d, 'license.0000000002.gen'), 'utf8'), 'OTHER-WRITER');
  assert.equal(mk(d).read().text, rec(2));
});
test('الصلاحيات تُضبط على الملف النهائي (.gen) بعد النشر وليس على المؤقت', () => {
  const d = tmpDir(); const seen = [];
  mk(d, { harden: (f) => seen.push([f, fs.existsSync(f)]) }).write(rec(1));
  assert.equal(seen.length, 1); assert.ok(seen[0][0].endsWith('.gen')); assert.equal(seen[0][1], true);
});
test('فشل ضبط الصلاحيات تحذير فقط، والحفظ يبقى، وreharden تعيد المحاولة', () => {
  const d = tmpDir(); const warns = []; let ok = false;
  const st = mk(d, { harden: () => { if (!ok) throw new Error('icacls failed'); }, logger: { warn: (m) => warns.push(m) } });
  st.write(rec(1)); assert.equal(st.read().text, rec(1)); assert.ok(warns.length >= 1);
  assert.deepEqual(st.reharden(), { done: 0, failed: 1 }); ok = true; assert.deepEqual(st.reharden(), { done: 1, failed: 0 });
});
test('storageAcl: SYSTEM/Admins كاملة، Users قراءة فقط، بلا تعديل ولا CREATOR OWNER', () => {
  let args; S.storageAcl((exe, a) => { args = a; })('C:\\x\\f');
  assert.ok(args.includes('*S-1-5-18:F') && args.includes('*S-1-5-32-544:F') && args.includes('*S-1-5-32-545:R') && args.includes('/inheritance:r'));
  assert.ok(!args.some((a) => /S-1-5-32-545:(M|F|W)/.test(a)) && !args.some((a) => a.includes('S-1-3-4')));
});
test('مجلد داخل مجلد التثبيت مرفوض', () => {
  const inst = tmpDir();
  assert.throws(() => mk(path.join(inst, 'data'), { installDir: inst }), (e) => e.code === 'STORAGE_PATH_INSIDE_INSTALL');
  mk(tmpDir(), { installDir: inst });
});
test('بيانات غير صالحة أو لا تجتاز verify لا تُحفظ', () => {
  const d = tmpDir(); const st = mk(d, { verify: (t) => { try { return !!JSON.parse(t).licenseId; } catch { return false; } } });
  assert.throws(() => st.write('not json'), (e) => e.code === 'STORAGE_INVALID_DATA');
  assert.throws(() => st.write(''), (e) => e.code === 'STORAGE_INVALID_DATA');
  assert.equal(st.read(), null);
});
test('نمط حماية مختلف (none مقابل dpapi) ← رفض صريح', () => {
  const d = tmpDir(); mk(d).write(rec(1));
  assert.throws(() => S.createProtectedStore({ dir: d, name: 'license' }).read(), (e) => e.code === 'STORAGE_MODE_MISMATCH');
});
test('مؤقتات يتيمة من انقطاع سابق تُنظَّف ولا تمس الأجيال', () => {
  const d = tmpDir(); const st = mk(d); st.write(rec(1));
  fs.writeFileSync(path.join(d, 'license.999.dead.tmp'), 'junk'); st.cleanStale();
  assert.deepEqual(tmps(d), []); assert.equal(st.read().text, rec(1));
});
test('التركيب الافتراضي خارج Windows = بلا حماية بنمط none', () => {
  const d = tmpDir(); const st = S.createDefaultProtectedStore({ dir: d, name: 'license', platform: 'linux' });
  assert.equal(st.mode, 'none'); st.write(rec(1)); assert.equal(st.read().text, rec(1));
});
test('التركيب الافتراضي على Windows: DPAPI(LocalMachine) + icacls (محاكاة execFileSync)', () => {
  const calls = []; const d = tmpDir();
  const exec = (exe, args, opts) => { calls.push(path.win32.basename(String(exe)).toLowerCase()); if (/powershell/i.test(String(exe))) return String(opts.input); return ''; };
  const st = S.createDefaultProtectedStore({ dir: d, name: 'license', platform: 'win32', execFileSync: exec });
  assert.equal(st.mode, 'dpapi-machine'); st.write(rec(1)); assert.equal(st.read().text, rec(1));
  assert.ok(calls.includes('icacls.exe') && calls.some((c) => c.includes('powershell')));
});
test('البيانات لا تؤثر على ملفات أخرى في المجلد (قاعدة/مرفقات/ملفات ترخيص حالية)', () => {
  const d = tmpDir(); fs.writeFileSync(path.join(d, 'other.db'), 'DB'); fs.writeFileSync(path.join(d, 'license.dat'), 'OLD');
  const st = mk(d); for (let i = 1; i <= 5; i++) st.write(rec(i)); st.cleanStale();
  assert.equal(fs.readFileSync(path.join(d, 'other.db'), 'utf8'), 'DB'); assert.equal(fs.readFileSync(path.join(d, 'license.dat'), 'utf8'), 'OLD');
});
