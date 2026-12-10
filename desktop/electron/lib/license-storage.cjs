'use strict';
// الجزء 3.7.3.3.2 — التخزين الدائم المحمي (آلية فقط؛ الربط بنظام الترخيص = 3.7.3.3.4).
// التصميم المعتمد (3.7.3.3.1 النهائي، الخيار أ): ملفات أجيال بالإضافة فقط.
//  - كل حفظ ينشئ ملفاً جديداً <name>.<gen 10 خانات>.gen ولا يستبدل ولا يعدّل أي ملف قائم أبداً.
//  - النشر بـ link حصري (أو rename بعد فحص الوجود): تنازع حسابين على الرقم نفسه ← يعيد المحاولة برقم أعلى.
//  - الصلاحيات تُضبط على الملف النهائي بعد النشر: SYSTEM + Administrators كاملة، Users قراءة فقط. فشلها تحذير ولا يوقف البرنامج، وreharden() يعيد المحاولة.
//  - الغلاف {v,p,g,h,d}: p نمط الحماية، g رقم الجيل (يجب أن يطابق اسم الملف فلا تنفع إعادة تسمية نسخة قديمة)،
//    h = SHA-256(v|g|النص) يُتحقق منه بعد فك الحماية، d = النص بعد DPAPI(LocalMachine).
//  - القراءة: أعلى جيل سليم؛ التالف يُتخطّى ويُسجَّل ولا يُحذف. لا شيء إطلاقاً = null. وجود ملفات كلها تالفة = خطأ صريح (فشل مغلق).
//  - المجلد الحالي لا تُغيَّر صلاحياته. حد معلن: مالك الملف يستطيع إعادة ضبط صلاحيات ملفه، فالحماية الفعلية هي الأجيال والبصمة وDPAPI.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');

const V = 1;
const MAX_BYTES = 64 * 1024;
const GEN_DIGITS = 10;
const GEN_MAX = 9999999999;
const KEEP_DEFAULT = 3;
const PUBLISH_TRIES = 6;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const err = (c, m) => new ScdError(c, m);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// SYSTEM/Administrators كاملة، Users قراءة فقط. بالـ SID ليعمل على Windows العربي.
function storageAcl(execFileSync) {
  const sys32 = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe');
  return (file) => execFileSync(sys32, [file, '/inheritance:r', '/grant:r', '*S-1-5-18:F', '*S-1-5-32-544:F', '*S-1-5-32-545:R'], { windowsHide: true, timeout: 15000 });
}

function assertOutside(dir, installDir) {
  if (!installDir) return;
  const rel = path.relative(path.resolve(installDir), path.resolve(dir));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw err('STORAGE_PATH_INSIDE_INSTALL', 'مجلد التخزين داخل مجلد تثبيت البرنامج');
}

function createProtectedStore({ dir, name, protector = null, harden = null, installDir, verify = null, logger, keep = KEEP_DEFAULT, fsImpl = fs } = {}) {
  if (typeof dir !== 'string' || !dir) throw err('INVALID_PAYLOAD', 'dir مطلوب');
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw err('INVALID_PAYLOAD', 'name غير صالح');
  if (!Number.isInteger(keep) || keep < 2) throw err('INVALID_PAYLOAD', 'keep يجب أن يكون 2 على الأقل');
  assertOutside(dir, installDir);
  const GEN_RE = new RegExp(`^${esc(name)}\\.(\\d{${GEN_DIGITS}})\\.gen$`);
  const genFile = (g) => path.join(dir, `${name}.${String(g).padStart(GEN_DIGITS, '0')}.gen`);
  const tmpFile = () => path.join(dir, `${name}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const rm = (p) => { try { fsImpl.unlinkSync(p); } catch { /* لا شيء */ } };
  const mode = protector ? 'dpapi-machine' : 'none';
  const hashOf = (g, text) => sha256hex(`SCD-STORE|${V}|${g}|${text}`);

  function encode(text, g) {
    let d; try { d = protector ? protector.protect(text) : text; } catch { throw err('STORAGE_PROTECT_FAILED', 'فشلت حماية البيانات (DPAPI)'); }
    return JSON.stringify({ v: V, p: mode, g, h: hashOf(g, text), d });
  }
  function decode(raw, g) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BYTES * 4) throw err('STORAGE_CORRUPT', 'ملف التخزين فارغ أو كبير بصورة غير طبيعية');
    let e; try { e = JSON.parse(raw); } catch { throw err('STORAGE_CORRUPT', 'ملف التخزين غير مقروء'); }
    if (!e || e.v !== V || typeof e.d !== 'string' || typeof e.h !== 'string' || !Number.isInteger(e.g) || (e.p !== 'dpapi-machine' && e.p !== 'none')) throw err('STORAGE_CORRUPT', 'صيغة ملف التخزين غير صحيحة');
    if (e.g !== g) throw err('STORAGE_GENERATION_MISMATCH', 'رقم الجيل داخل الملف لا يطابق اسمه');
    if (e.p !== mode) throw err('STORAGE_MODE_MISMATCH', 'ملف التخزين محمي بنمط مختلف عن النمط الحالي');
    let text; try { text = protector ? protector.unprotect(e.d) : e.d; } catch { throw err('STORAGE_UNPROTECT_FAILED', 'تعذّر فك حماية البيانات'); }
    if (hashOf(g, text) !== e.h) throw err('STORAGE_INTEGRITY', 'فشل التحقق من سلامة البيانات بعد فك الحماية');
    if (verify && verify(text) !== true) throw err('STORAGE_INTEGRITY', 'البيانات لم تجتز التحقق بعد القراءة');
    return text;
  }
  const readRaw = (p) => { try { return fsImpl.readFileSync(p, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw err('STORAGE_READ_FAILED', 'تعذّرت قراءة ملف التخزين'); } };

  // الأجيال الموجودة (تنازلياً)، بما فيها التالف
  function list() {
    let names; try { names = fsImpl.readdirSync(dir); } catch (e) { if (e && e.code === 'ENOENT') return []; throw err('STORAGE_READ_FAILED', 'تعذّرت قراءة مجلد التخزين'); }
    return names.map((f) => { const m = GEN_RE.exec(f); return m ? { gen: Number(m[1]), file: path.join(dir, f) } : null; }).filter(Boolean).sort((a, b) => b.gen - a.gen);
  }

  // ── القراءة ──
  function read() {
    const gens = list(); if (gens.length === 0) return null;
    const skipped = []; let first = null;
    for (const { gen, file } of gens) {
      try {
        const text = decode(readRaw(file), gen);
        if (skipped.length) log('warn', `[storage:${name}] استُعمل الجيل ${gen} بعد تخطّي ${skipped.length} جيل تالف`);
        return { text, generation: gen, source: skipped.length ? 'fallback' : 'latest', skipped };
      } catch (e) { if (!first) first = e; skipped.push({ generation: gen, code: e.code }); log('warn', `[storage:${name}] الجيل ${gen} غير صالح: ${e.code}`); }
    }
    throw first; // ملفات موجودة وكلها غير صالحة = ليس غياباً
  }

  // ── الحفظ: جيل جديد دائماً، لا استبدال ──
  function write(text) {
    if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw err('STORAGE_INVALID_DATA', 'بيانات غير صالحة للحفظ');
    if (verify && verify(text) !== true) throw err('STORAGE_INVALID_DATA', 'البيانات لم تجتز التحقق قبل الحفظ');
    try { fsImpl.mkdirSync(dir, { recursive: true }); } catch { throw err('STORAGE_WRITE_FAILED', 'تعذّر إنشاء مجلد التخزين'); }
    for (let attempt = 0; attempt < PUBLISH_TRIES; attempt++) {
      const top = list()[0]; const g = (top ? top.gen : 0) + 1;
      if (g > GEN_MAX) throw err('STORAGE_WRITE_FAILED', 'تجاوز رقم الجيل الحد الأقصى');
      const body = encode(text, g); const t = tmpFile(); const dest = genFile(g);
      try {
        const fd = fsImpl.openSync(t, 'w');
        try { fsImpl.writeSync(fd, body, 0, 'utf8'); try { fsImpl.fsyncSync(fd); } catch { /* بعض الأنظمة */ } } finally { fsImpl.closeSync(fd); }
        if (decode(readRaw(t), g) !== text) throw err('STORAGE_INTEGRITY', 'القراءة العكسية لا تطابق ما كُتب'); // قبل النشر
        let taken = false;
        try { fsImpl.linkSync(t, dest); } catch (e) {
          if (e && e.code === 'EEXIST') taken = true;
          else if (fsImpl.existsSync(dest)) taken = true; // نظام ملفات بلا روابط صلبة: لا نستبدل أبداً
          else fsImpl.renameSync(t, dest);
        }
        rm(t);
        if (taken) continue; // كاتب آخر سبقنا إلى الرقم ← نعيد برقم أعلى
        if (harden) { try { harden(dest); } catch { log('warn', `[storage:${name}] تعذّر ضبط صلاحيات الجيل ${g} (تحذير؛ يُعاد بـ reharden)`); } }
        prune();
        return { ok: true, generation: g, file: dest };
      } catch (e) {
        rm(t);
        if (e instanceof ScdError) throw e;
        throw err('STORAGE_WRITE_FAILED', 'فشل حفظ بيانات التخزين؛ الأجيال السابقة دون تغيير');
      }
    }
    throw err('STORAGE_WRITE_FAILED', 'تعذّر الحصول على رقم جيل حرّ بعد عدة محاولات');
  }

  // يُبقي أحدث keep جيلاً (ولا يحذف إلا ما كان أقدم من آخر جيل سليم). الفشل لا يكسر الحفظ.
  function prune() {
    try {
      const gens = list(); if (gens.length <= keep) return 0;
      let okAt = -1;
      for (let i = 0; i < gens.length; i++) { try { decode(readRaw(gens[i].file), gens[i].gen); okAt = i; break; } catch { /* تالف */ } }
      if (okAt < 0) return 0; // لا نحذف شيئاً إن لم يوجد جيل سليم
      let n = 0;
      for (const g of gens.slice(Math.max(keep, okAt + 1))) { try { fsImpl.unlinkSync(g.file); n++; } catch { /* قد لا نملك صلاحية حذف جيل حساب آخر */ } }
      return n;
    } catch { return 0; }
  }

  // إعادة ضبط الصلاحيات على كل الأجيال (بعد فشل سابق). تعيد {done, failed}.
  function reharden() {
    let done = 0, failed = 0; if (!harden) return { done, failed };
    for (const { file } of list()) { try { harden(file); done++; } catch { failed++; } }
    return { done, failed };
  }

  // حذف مؤقتات يتيمة من انقطاع سابق (لا يلمس الأجيال)
  function cleanStale() {
    try { for (const f of fsImpl.readdirSync(dir)) if (f.startsWith(`${name}.`) && f.endsWith('.tmp')) rm(path.join(dir, f)); } catch { /* لا شيء */ }
  }
  return { read, write, list, prune, reharden, cleanStale, mode, dir, name };
}

// تركيب افتراضي: على Windows = DPAPI(LocalMachine) + ACL؛ وإلا بلا حماية (تطوير/اختبار) وبنمط 'none' صريح في الغلاف.
function createDefaultProtectedStore({ dir, name, installDir, execFileSync, platform = process.platform, logger, verify, keep } = {}) {
  const ID = require('./installation-id.cjs');
  const win = platform === 'win32' && typeof execFileSync === 'function';
  return createProtectedStore({ dir, name, installDir, logger, verify, keep,
    protector: win ? ID.dpapiProtector(execFileSync) : null, harden: win ? storageAcl(execFileSync) : null });
}

module.exports = { createProtectedStore, createDefaultProtectedStore, storageAcl, assertOutside };
