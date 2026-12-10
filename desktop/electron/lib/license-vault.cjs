'use strict';
// الجزء 3.2.5 — تخزين بيانات التفعيل وحمايتها (خزنة الترخيص).
// يطابق واجهة store في 3.2.1: read() / createExclusive(record) / replace(next, opts) — فيُحقن في createActivationManager دون تغيير.
//  1) لا ملف نصي موثوق: السجل يُحفظ مغلّفاً AES-256-GCM (سرية + سلامة) بمفتاح مشتق HKDF من (بصمة الجهاز + معرّف التثبيت).
//     رقم المراجعة rev وتوقيع المالك الاختياري داخل AAD، فتعديل أي بايت = فشل التحقق.
//  2) نسختان على الأقل خارج مجلد التثبيت (ProgramData + userData). تلف نسخة ← تُرمَّم من السليمة وتُسجَّل واقعة.
//  3) مراسٍ (markers) مستقلة: ملف + DPAPI + سجل HKCU، تحمل rev وبصمة SHA-256 للسجل بختم HMAC.
//     سجل مفقود مع بقاء أي مرساة ← LICENSE_DELETED (لا فترة جديدة). سجل أقدم من المرساة ← LICENSE_ROLLBACK.
//  4) توقيع المالك Ed25519 (اختياري للتجربة المحلية، مطلوب للتراخيص المصدَّرة في 3.5): التحقق بمفتاح عام فقط.
//  5) فشل مغلق: أي شك يرمي ScdError ولا يُرجع null؛ null فقط إن لم يوجد سجل ولا مرساة إطلاقاً (تثبيت لم يُفعَّل).
// حدود معلنة: المفتاح مشتق من بيانات الجهاز فيكشف العبث ولا يمنع مهاجماً يملك الشيفرة وصلاحيات الجهاز؛
// ومن يحذف كل النسخ والمراسي الخمس معاً يبدو كتثبيت غير مُفعَّل (نفس حد 3.2.2). الاسترداد الإداري = 3.2.6.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const rec = require('./license-record.cjs');
const period = require('./license-period.cjs');

const VERSION = 1;
const SALT = 'SCD-LICENSE-VAULT-v1';
const SECURE_RECORD_KEY = 'scd_license_marker';
const REG_KEY = 'HKCU\\Software\\SecureCaseDesk';
const REG_MARK_VALUE = 'LicenseMark';
const MAX_FILE = 16 * 1024;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

const err = (code, msg) => new ScdError(code, msg);
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

// ── فتحات التخزين: name, available(), read()→نص|null (يرمي إن تعذّرت), write(نص) ──
function fileSlot(file, name, fsImpl = fs) {
  return {
    name, available: () => true,
    read: () => {
      try { return fsImpl.readFileSync(file, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
    },
    write: (text) => {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      const fd = fsImpl.openSync(tmp, 'w');
      try { fsImpl.writeSync(fd, text, 0, 'utf8'); try { fsImpl.fsyncSync(fd); } catch { /* بعض الأنظمة */ } } finally { fsImpl.closeSync(fd); }
      try { fsImpl.renameSync(tmp, file); } catch (e) { try { fsImpl.unlinkSync(tmp); } catch { /* لا شيء */ } throw e; }
    },
  };
}
function secureSlot(secure, key = SECURE_RECORD_KEY, name = 'secure') {
  return {
    name,
    available: () => { try { return !!secure && secure.info().available === true; } catch { return false; } },
    read: () => secure.get(key),
    write: (text) => secure.set(key, text),
  };
}
function registrySlot(execFileSync, valueName = REG_MARK_VALUE, name = 'registry', platform = process.platform) {
  return {
    name,
    available: () => platform === 'win32' && typeof execFileSync === 'function',
    read: () => {
      try {
        const out = String(execFileSync('reg', ['query', REG_KEY, '/v', valueName], { encoding: 'utf8', windowsHide: true }));
        const m = /REG_SZ\s+(\S+)/.exec(out);
        return m ? Buffer.from(m[1], 'base64').toString('utf8') : null;
      } catch (e) { if (e && e.status === 1) return null; throw e; }
    },
    write: (text) => { execFileSync('reg', ['add', REG_KEY, '/v', valueName, '/t', 'REG_SZ', '/d', Buffer.from(text, 'utf8').toString('base64'), '/f'], { windowsHide: true }); },
  };
}

// الخزنة يجب أن تكون خارج مجلد تثبيت البرنامج (الذي يُستبدل عند الترقية/إعادة التثبيت).
function assertOutsideInstall(dir, installDir) {
  if (!installDir) return dir;
  const rel = path.relative(path.resolve(installDir), path.resolve(dir));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw err('LICENSE_PATH_INSIDE_INSTALL', 'مسار بيانات الترخيص داخل مجلد التثبيت');
  return dir;
}

// تركيب الفتحات الافتراضية. programDataDir اختياري (غير Windows/تطوير): تبقى نسخة userData + المراسي المتاحة.
function createDefaultSlots({ userDataDir, programDataDir, installDir, secure, execFileSync, platform = process.platform, fsImpl = fs } = {}) {
  if (!userDataDir) throw err('INVALID_PAYLOAD', 'userDataDir مطلوب');
  const licDirs = [userDataDir]; if (programDataDir) licDirs.unshift(programDataDir);
  for (const d of licDirs) assertOutsideInstall(d, installDir);
  const records = licDirs.map((d, i) => fileSlot(path.join(d, 'license.dat'), i === 0 && programDataDir ? 'programdata' : 'userdata', fsImpl));
  const markers = [fileSlot(path.join(programDataDir || userDataDir, 'license.mark'), 'markfile', fsImpl),
    secureSlot(secure), registrySlot(execFileSync, REG_MARK_VALUE, 'registry', platform)];
  const clock = [fileSlot(path.join(programDataDir || userDataDir, 'clock.mark'), 'clockfile', fsImpl),
    secureSlot(secure, 'scd_license_clock', 'clocksecure'), registrySlot(execFileSync, 'ClockMark', 'clockreg', platform)];
  // 3.6.4: دفتر التجديدات (نسختان + ثلاث مراسٍ) بأسماء محجوزة لا تصل إليها الواجهة (scd_license*).
  const ledger = {
    records: licDirs.map((d, i) => fileSlot(path.join(d, 'license.ledger'), i === 0 && programDataDir ? 'ledger-programdata' : 'ledger-userdata', fsImpl)),
    markers: [fileSlot(path.join(programDataDir || userDataDir, 'ledger.mark'), 'ledger-markfile', fsImpl),
      secureSlot(secure, 'scd_license_ledger', 'ledger-secure'), registrySlot(execFileSync, 'LedgerMark', 'ledger-registry', platform)],
  };
  return { records, markers, clock, ledger };
}

function createVaultStore(opts = {}) {
  const { records, markers, getKeyMaterial, getExpectedInstallationId, ownerKeys, logger } = opts;
  const requireOwnerSignature = opts.requireOwnerSignature === true;
  if (!Array.isArray(records) || records.length === 0) throw err('INVALID_PAYLOAD', 'records مطلوبة');
  if (!Array.isArray(markers) || markers.length === 0) throw err('INVALID_PAYLOAD', 'markers مطلوبة');
  if (typeof getKeyMaterial !== 'function') throw err('INVALID_PAYLOAD', 'getKeyMaterial مطلوب');
  const owner = require('./license-owner-signature.cjs');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const avail = (s) => { try { return s.available(); } catch { return false; } };

  function key() {
    let m; try { m = getKeyMaterial(); } catch { m = null; }
    if (typeof m !== 'string' || m.length < 16) throw err('LICENSE_KEY_UNAVAILABLE', 'تعذّر اشتقاق مفتاح حماية الترخيص');
    return Buffer.from(crypto.hkdfSync('sha256', m, SALT, 'aes-256-gcm', 32));
  }
  const aad = (rev, sig) => Buffer.from(`SCD-LIC|${VERSION}|${rev}|${sig || ''}`, 'utf8');
  const keysOf = () => (typeof ownerKeys === 'function' ? ownerKeys() : (ownerKeys || []));

  function seal(plaintext, revN, k, ownerSig) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(aad(revN, ownerSig));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    const env = { v: VERSION, rev: revN, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
    if (ownerSig) env.ownerSig = ownerSig;
    return JSON.stringify(env);
  }
  function unseal(text, k) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_FILE) return { ok: false, reason: 'format' };
    let e; try { e = JSON.parse(text); } catch { return { ok: false, reason: 'format' }; }
    if (!e || e.v !== VERSION || !Number.isInteger(e.rev) || e.rev < 1 || ![e.iv, e.tag, e.ct].every((x) => typeof x === 'string' && B64.test(x))
      || (e.ownerSig !== undefined && (typeof e.ownerSig !== 'string' || !B64.test(e.ownerSig)))) return { ok: false, reason: 'format' };
    let plaintext;
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(e.iv, 'base64')); d.setAAD(aad(e.rev, e.ownerSig)); d.setAuthTag(Buffer.from(e.tag, 'base64'));
      plaintext = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
    } catch { return { ok: false, reason: 'auth' }; }
    let record; try { record = rec.parse(plaintext); } catch { return { ok: false, reason: 'record' }; }
    if (e.ownerSig) { if (!owner.verifyOwnerSignature(plaintext, e.ownerSig, keysOf())) return { ok: false, reason: 'signature' }; }
    else if (requireOwnerSignature) return { ok: false, reason: 'signature' };
    return { ok: true, rev: e.rev, plaintext, record, ownerSig: e.ownerSig || null, text, hash: sha256hex(plaintext) };
  }
  const markTag = (k, revN, hash) => crypto.createHmac('sha256', k).update(`mark|${revN}|${hash}`, 'utf8').digest('hex');
  const markText = (k, revN, hash) => JSON.stringify({ v: VERSION, rev: revN, rh: hash, tag: markTag(k, revN, hash) });
  function parseMark(text, k) {
    let o; try { o = JSON.parse(text); } catch { return null; }
    if (!o || o.v !== VERSION || !Number.isInteger(o.rev) || o.rev < 1 || typeof o.rh !== 'string' || !/^[0-9a-f]{64}$/.test(o.rh) || typeof o.tag !== 'string' || !/^[0-9a-f]{64}$/.test(o.tag)) return null;
    const good = Buffer.from(markTag(k, o.rev, o.rh), 'hex'); const got = Buffer.from(o.tag, 'hex');
    return good.length === got.length && crypto.timingSafeEqual(good, got) ? { rev: o.rev, hash: o.rh } : null;
  }
  const readSlot = (s) => { try { const t = s.read(); return t === null || t === undefined ? { st: 'absent' } : { st: 'present', text: String(t) }; } catch { return { st: 'unreadable' }; } };

  // الفحص الكامل: يرجع { state:'NONE'|'OK'|'RECOVERED', ... } أو يرمي. يرمّم النسخ/المراسي الناقصة عند وجود سجل سليم.
  function inspect() {
    const k = key();
    const rSlots = records.filter(avail); const mSlots = markers.filter(avail);
    if (rSlots.length === 0 || mSlots.length === 0) throw err('LICENSE_UNWRITABLE', 'لا توجد مواضع متاحة لحفظ الترخيص');
    const events = []; const repaired = [];
    const rs = rSlots.map((s) => { const r = readSlot(s); const u = r.st === 'present' ? unseal(r.text, k) : null; return { s, r, u }; });
    const ms = mSlots.map((s) => { const r = readSlot(s); return { s, r, m: r.st === 'present' ? parseMark(r.text, k) : null }; });
    const good = rs.filter((x) => x.u && x.u.ok);

    if (good.length === 0) {
      const broken = rs.filter((x) => x.r.st !== 'absent');
      if (broken.length > 0) {
        const reason = broken.map((x) => `${x.s.name}:${x.u ? x.u.reason : x.r.st}`).join(',');
        log('error', `license-vault: tampered/unreadable (${reason})`);
        if (broken.some((x) => x.u && x.u.reason === 'signature')) throw err('LICENSE_SIGNATURE_INVALID', 'توقيع الترخيص غير صالح');
        throw err('LICENSE_TAMPERED', 'بيانات الترخيص تالفة أو معدَّلة');
      }
      if (ms.some((x) => x.r.st !== 'absent')) { log('error', 'license-vault: records deleted but marker remains'); throw err('LICENSE_DELETED', 'بيانات الترخيص محذوفة'); }
      return Object.freeze({ state: 'NONE', record: null, rev: 0, events, repaired });
    }

    good.sort((a, b) => b.u.rev - a.u.rev);
    const best = good[0].u;
    if (good.some((x) => x.u.rev === best.rev && x.u.hash !== best.hash)) throw err('LICENSE_TAMPERED', 'نسخ الترخيص متعارضة');
    const validMarks = ms.filter((x) => x.m).map((x) => x.m);
    const top = validMarks.reduce((a, m) => Math.max(a, m.rev), 0);
    if (top > best.rev) { log('error', `license-vault: rollback rev ${best.rev} < marker ${top}`); throw err('LICENSE_ROLLBACK', 'نسخة الترخيص أقدم من المسجَّل (تراجع)'); }
    if (validMarks.some((m) => m.rev === best.rev && m.hash !== best.hash)) { log('error', 'license-vault: marker hash mismatch'); throw err('LICENSE_TAMPERED', 'بيانات الترخيص لا تطابق المرساة'); }
    if (typeof getExpectedInstallationId === 'function') {
      let id; try { id = getExpectedInstallationId(); } catch { id = null; }
      if (best.record.installationId !== id) throw err('LICENSE_MISMATCH', 'الترخيص يخص تثبيتاً آخر');
    }

    for (const x of rs) { // ترميم النسخ من السليمة
      if (x.u && x.u.ok && x.u.rev === best.rev) continue;
      events.push(`${x.r.st === 'absent' ? 'missing' : 'tampered'}:${x.s.name}`);
      try { x.s.write(best.text); repaired.push(x.s.name); } catch { log('warn', `license-vault: تعذّر ترميم ${x.s.name}`); }
    }
    const mt = markText(k, best.rev, best.hash);
    for (const x of ms) {
      if (x.m && x.m.rev === best.rev && x.m.hash === best.hash) continue;
      if (x.r.st !== 'absent' && !x.m) events.push(`tampered:${x.s.name}`); else if (x.r.st === 'absent') events.push(`missing:${x.s.name}`);
      try { x.s.write(mt); repaired.push(x.s.name); } catch { log('warn', `license-vault: تعذّر ترميم ${x.s.name}`); }
    }
    if (events.length) log('warn', `license-vault: ${events.join(' ')}`);
    return Object.freeze({ state: events.length ? 'RECOVERED' : 'OK', record: best.record, rev: best.rev, ownerSig: best.ownerSig, events: Object.freeze(events), repaired: Object.freeze(repaired) });
  }

  function writeAll(plaintext, revN, ownerSig) {
    const k = key();
    const text = seal(plaintext, revN, k, ownerSig);
    let n = 0;
    for (const s of records.filter(avail)) { try { s.write(text); n++; } catch { log('warn', `license-vault: تعذّرت الكتابة في ${s.name}`); } }
    if (n === 0) throw err('LICENSE_UNWRITABLE', 'تعذّر حفظ الترخيص'); // لا مرساة قبل نجاح السجل: لا قفل ذاتي
    const mt = markText(k, revN, sha256hex(plaintext)); let m = 0;
    for (const s of markers.filter(avail)) { try { s.write(mt); m++; } catch { log('warn', `license-vault: تعذّرت كتابة المرساة ${s.name}`); } }
    if (m === 0) throw err('LICENSE_UNWRITABLE', 'تعذّر حفظ مرساة الترخيص');
  }
  const checkSig = (plaintext, ownerSig) => {
    if (ownerSig) { if (!owner.verifyOwnerSignature(plaintext, ownerSig, keysOf())) throw err('LICENSE_SIGNATURE_INVALID', 'توقيع الترخيص غير صالح'); }
    else if (requireOwnerSignature) throw err('LICENSE_SIGNATURE_INVALID', 'الترخيص يتطلب توقيع المالك');
  };

  function read() { return inspect().record; } // null = لا سجل ولا مراسي؛ غير ذلك يرمي
  function createExclusive(record, o = {}) {
    const plaintext = rec.serialize(record); const ownerSig = (o && o.ownerSig) || null;
    checkSig(plaintext, ownerSig);
    if (inspect().state !== 'NONE') return false; // يرمي إن كان هناك تلف/حذف: لا إنشاء جديد فوق أثر قديم
    writeAll(plaintext, 1, ownerSig);
    return true;
  }
  function replace(next, o = {}) {
    const cur = inspect();
    if (cur.state === 'NONE') throw err('RECORD_NOT_FOUND', 'لا يوجد سجل تفعيل لاستبداله');
    const plaintext = rec.serialize(next);
    for (const f of rec.IMMUTABLE) if (next[f] !== cur.record[f]) throw err('RECORD_IMMUTABLE_VIOLATION', `لا يجوز تغيير ${f} بعد التفعيل الأول`);
    if (!o || o.renewal !== true) period.assertPeriodUnchanged(cur.record, next);
    const same = rec.serialize(cur.record) === plaintext;
    const sig = (o && o.ownerSig) || (same ? cur.ownerSig : null);
    if (cur.ownerSig && !sig) throw err('LICENSE_SIGNATURE_INVALID', 'تعديل ترخيص موقَّع يتطلب توقيعاً جديداً');
    checkSig(plaintext, sig);
    writeAll(plaintext, cur.rev + 1, sig);
    return rec.parse(plaintext);
  }

  // 3.2.6 — استرداد إداري: يُسمح به فقط حين يكون الفحص يرمي خطأً قابلاً للاسترداد (تلف/حذف/تراجع/جهاز آخر).
  // سجل سليم (OK/RECOVERED/NONE) ← RECOVERY_NOT_NEEDED. المتحقق من حزمة المالك يتم في license-restore.cjs؛ هنا حارس إضافي + كتابة آمنة.
  // قبل أي كتابة تُحجَر النسخ القائمة (quarantine) فلا يضيع أثر؛ فشل الحجر يوقف الاسترداد. المراجعة الجديدة أعلى من أي مرساة.
  const RECOVERABLE = Object.freeze(['LICENSE_TAMPERED', 'LICENSE_DELETED', 'LICENSE_ROLLBACK', 'LICENSE_SIGNATURE_INVALID', 'LICENSE_MISMATCH']);
  function recover(next, o = {}) {
    let broken = null;
    try { const i = inspect(); if (i.state === 'NONE' && o.orphan === true) broken = err('LICENSE_DELETED', 'بيانات الترخيص محذوفة'); } catch (e) { broken = e; }
    if (!broken) throw err('RECOVERY_NOT_NEEDED', 'الترخيص سليم؛ لا حاجة للاسترداد');
    if (!RECOVERABLE.includes(broken.code)) throw broken; // مفتاح غير متاح/مواضع غير قابلة للكتابة: مشكلة بيئة لا استرداد
    const plaintext = rec.serialize(next);
    if (typeof getExpectedInstallationId === 'function') {
      let id; try { id = getExpectedInstallationId(); } catch { id = null; }
      if (next.installationId !== id) throw err('LICENSE_MISMATCH', 'الترخيص المُسترد يخص تثبيتاً آخر');
    }
    period.verifyPeriod(next); // PERIOD_TAMPERED إن لم تطابق التواريخ معادلة 3.2.4
    const ownerSig = (o && o.ownerSig) || null;
    checkSig(plaintext, ownerSig);
    const k = key();
    let top = 0;
    for (const s of markers.filter(avail)) { const r = readSlot(s); const m = r.st === 'present' ? parseMark(r.text, k) : null; if (m && m.rev > top) top = m.rev; }
    for (const s of records.filter(avail)) { const r = readSlot(s); const u = r.st === 'present' ? unseal(r.text, k) : null; if (u && u.ok && u.rev > top) top = u.rev; }
    const snap = [];
    for (const s of [...records, ...markers].filter(avail)) { const r = readSlot(s); if (r.st === 'present') snap.push({ name: s.name, text: r.text }); }
    if (snap.length && typeof o.quarantine === 'function') {
      try { o.quarantine(snap, { rev: top + 1, reason: broken.code }); } catch { throw err('RECOVERY_QUARANTINE_FAILED', 'تعذّر حجر النسخ القديمة؛ أُوقف الاسترداد دون تغيير'); }
    } else if (snap.length && o.allowNoQuarantine !== true) throw err('RECOVERY_QUARANTINE_FAILED', 'لا آلية حجر للنسخ القديمة');
    writeAll(plaintext, top + 1, ownerSig);
    return Object.freeze({ record: rec.parse(plaintext), rev: top + 1, previous: broken.code });
  }
  return { read, createExclusive, replace, inspect, recover };
}

module.exports = {
  createVaultStore, createDefaultSlots, assertOutsideInstall, fileSlot, secureSlot, registrySlot,
  SECURE_RECORD_KEY, REG_MARK_VALUE, VERSION,
  RECOVERABLE_CODES: ['LICENSE_TAMPERED', 'LICENSE_DELETED', 'LICENSE_ROLLBACK', 'LICENSE_SIGNATURE_INVALID', 'LICENSE_MISMATCH'],
};
