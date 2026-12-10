'use strict';
// الجزء 3.2.6 — استعادة حالة التفعيل + الاسترداد الإداري (نقي: لا Electron، التخزين يُحقن = خزنة 3.2.5).
// القواعد الثابتة:
//   1) restore() قراءة فقط عند السلامة: لا يكتب في سجل الترخيص ولا يعيد بدء الثلاثين يوماً ولا يغيّر activatedAt.
//   2) تلف جزئي (نسخة/مرساة) ← يُرمَّم تلقائياً من السليم (RESTORED_REPAIRED). لا تدخّل.
//   3) تلف كل النسخ / حذف السجل مع بقاء مرساة / تراجع / نسخة جهاز آخر ← RECOVERY_REQUIRED: لا تشغيل ولا تفعيل جديد.
//      فقدان الملف لا يمنح فترة مجانية: canActivate=false في كل حالة غير NOT_ACTIVATED.
//   4) الاسترداد الإداري = حزمة موقَّعة Ed25519 من المالك (المفتاح العام فقط في البرنامج) مرتبطة بطلب استرداد من هذا الجهاز (nonce):
//      تعيد السجل الأصلي بتواريخه الأصلية (لا فترة جديدة)، وتُحجَر النسخ التالفة قبل الكتابة، ولا تمس قاعدة بيانات القضايا إطلاقاً.
//   5) لا تُقبل الحزمة إلا عند الحاجة الفعلية (RECOVERY_NOT_NEEDED لترخيص سليم).
// حد معلن: إعادة حزمة قديمة مستهلكة لا تمنح إلا السجل الأصلي نفسه (توقيع المالك على بيانات الفترة الأصلية) — لا تمديد.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const sealedFile = require('./license-sealed-file.cjs'); // 3.7.1
const rec = require('./license-record.cjs');
const { ID_RE } = require('./installation-id.cjs');

const REQ_KIND = 'SCD-LICENSE-RECOVERY-REQUEST';
const PKG_KIND = 'SCD-LICENSE-RECOVERY';
const DOMAIN = 'SCD-LICENSE-RECOVERY-v1\n';
const RECOVERABLE = Object.freeze(['LICENSE_TAMPERED', 'LICENSE_DELETED', 'LICENSE_ROLLBACK', 'LICENSE_SIGNATURE_INVALID', 'LICENSE_MISMATCH']);
const STATE = Object.freeze({
  NOT_ACTIVATED: 'NOT_ACTIVATED', RESTORED: 'RESTORED', RESTORED_REPAIRED: 'RESTORED_REPAIRED',
  RECOVERY_REQUIRED: 'RECOVERY_REQUIRED', STORE_ERROR: 'STORE_ERROR',
});
const F = Object.freeze({ pending: 'license-recovery-request.json', hint: 'license-hint.json', audit: 'license-recovery.log', quarantine: 'license-quarantine' });
const MAX_PKG = 16 * 1024;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;

const err = (code, msg) => new ScdError(code, msg);
const isIso = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;

// ── توقيع حزمة الاسترداد (نطاق توقيع مستقل عن توقيع الترخيص كي لا يُعاد استخدام أحدهما مكان الآخر) ──
const recoveryMessage = (p) => Buffer.from(DOMAIN + JSON.stringify([p.installationId, p.nonce, p.issuedAt, p.record, p.recordSig || '', ...(p.rebind === true ? ['REBIND'] : [])]), 'utf8');
function signRecoveryPackage(fields, privateKeyPem) { // أداة المالك فقط
  const body = { v: 1, kind: PKG_KIND, installationId: fields.installationId, nonce: fields.nonce, issuedAt: fields.issuedAt, record: fields.record };
  if (fields.recordSig) body.recordSig = fields.recordSig;
  if (fields.rebind === true) body.rebind = true;
  body.sig = crypto.sign(null, recoveryMessage(body), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return JSON.stringify(body, null, 2);
}
function verifyRecoverySignature(pkg, keys) {
  if (!pkg || typeof pkg.sig !== 'string' || !B64.test(pkg.sig) || !Array.isArray(keys) || keys.length === 0) return false;
  const sig = Buffer.from(pkg.sig, 'base64'); if (sig.length !== 64) return false;
  for (const k of keys) {
    try {
      const pub = crypto.createPublicKey(k.publicKeyPem);
      if (pub.asymmetricKeyType === 'ed25519' && crypto.verify(null, recoveryMessage(pkg), pub, sig)) return true;
    } catch { /* مفتاح غير صالح: يُتجاهل */ }
  }
  return false;
}

function createRestoreManager(opts = {}) {
  const { store, getInstallationId, dir, ownerKeys, getKeyMaterial, logger } = opts;
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (!store || typeof store.inspect !== 'function' || typeof store.recover !== 'function') throw err('INVALID_PAYLOAD', 'store يجب أن يوفّر inspect() و recover() (خزنة 3.2.5)');
  if (typeof getInstallationId !== 'function') throw err('INVALID_PAYLOAD', 'getInstallationId مطلوب');
  if (typeof dir !== 'string' || !dir) throw err('INVALID_PAYLOAD', 'dir مطلوب (مجلد بيانات خارج مجلد التثبيت)');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const keysOf = () => { try { return typeof ownerKeys === 'function' ? ownerKeys() : (ownerKeys || []); } catch { return []; } };
  const file = (n) => path.join(dir, n);

  function writeAtomic(f, text) {
    fsImpl.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    fsImpl.writeFileSync(tmp, text, 'utf8');
    try { fsImpl.renameSync(tmp, f); } catch (e) { try { fsImpl.unlinkSync(tmp); } catch { /* لا شيء */ } throw e; }
  }
  const readText = (f) => { try { return fsImpl.readFileSync(f, 'utf8'); } catch { return null; } };
  const audit = (event, extra = {}) => {
    try { fsImpl.mkdirSync(dir, { recursive: true }); fsImpl.appendFileSync(file(F.audit), JSON.stringify({ t: new Date(Number(now())).toISOString(), event, ...extra }) + '\n', 'utf8'); } catch { /* سجل مساعد غير موثوق */ }
  };

  // ختم HMAC لطلب الاسترداد المعلَّق (يمنع تبديل nonce يدوياً). اختياري إن لم يُحقن getKeyMaterial.
  const pendTag = (p) => {
    if (typeof getKeyMaterial !== 'function') return '';
    let m; try { m = getKeyMaterial(); } catch { m = null; }
    if (typeof m !== 'string' || m.length < 16) return '';
    const k = Buffer.from(crypto.hkdfSync('sha256', m, 'SCD-RECOVERY-PENDING-v1', 'hmac', 32));
    return crypto.createHmac('sha256', k).update(`${p.nonce}|${p.installationId}|${p.createdAt}|${p.reason}`, 'utf8').digest('hex');
  };
  function readPending() {
    const t = readText(file(F.pending)); if (!t) return null;
    let p; try { p = JSON.parse(t); } catch { return null; }
    if (!p || p.kind !== REQ_KIND || !NONCE_RE.test(p.nonce) || !ID_RE.test(p.installationId) || !isIso(p.createdAt) || typeof p.reason !== 'string') return null;
    if (typeof getKeyMaterial === 'function' && p.tag !== pendTag(p)) return null;
    return p;
  }
  const clearPending = () => { try { fsImpl.unlinkSync(file(F.pending)); } catch { /* لا شيء */ } };

  // آخر حالة سليمة معروفة (غير موثوقة): تُرفق بطلب الاسترداد لمساعدة المالك فقط؛ المرجع هو سجله الخاص.
  // 3.7.1: لا تُكتب نصاً عادياً أبداً — AES-256-GCM بمفتاح مشتق من مادة الترخيص (ملح SCD-LICENSE-HINT-v1). تعذّر المفتاح = لا كتابة.
  const HINT_SALT = 'SCD-LICENSE-HINT-v1';
  const material = () => { try { return typeof getKeyMaterial === 'function' ? getKeyMaterial() : null; } catch { return null; } };
  const hintFields = (h, id) => (h && typeof h === 'object' && h.installationId === id ? h : null);
  function saveHint(r) {
    try {
      const m = material(); if (!m) return;
      const text = JSON.stringify({ v: 1, trusted: false, installationId: r.installationId, licenseId: r.licenseId, activatedAt: r.activatedAt, validUntil: r.validUntil, durationDays: r.durationDays });
      if (sealedFile.open(readText(file(F.hint)), m, HINT_SALT) === text) return; // لم يتغيّر
      writeAtomic(file(F.hint), sealedFile.seal(text, m, HINT_SALT));
    } catch { /* مساعد فقط */ }
  }
  function readHint(id) {
    const t = readText(file(F.hint)); if (!t) return null;
    const m = material(); if (!m) return null;
    const plain = sealedFile.open(t, m, HINT_SALT);
    if (plain !== null) { try { return hintFields(JSON.parse(plain), id); } catch { return null; } }
    // تلميح قديم (نص عادي من إصدار سابق): يُقرأ مرة ثم يُغلَّف فوراً. غير موثوق في كل الأحوال.
    let legacy; try { legacy = hintFields(JSON.parse(t), id); } catch { return null; }
    if (legacy) { try { writeAtomic(file(F.hint), sealedFile.seal(JSON.stringify(legacy), m, HINT_SALT)); } catch { /* يبقى القديم حتى أول إقلاع سليم */ } }
    return legacy;
  }

  const frozen = (o) => Object.freeze(o);
  function restore() {
    let i;
    try { i = store.inspect(); } catch (e) {
      const code = e instanceof ScdError ? e.code : 'STORE_UNREADABLE';
      const needs = RECOVERABLE.includes(code);
      log('error', `license-restore: ${needs ? 'recovery required' : 'store error'} (${code})`);
      return frozen({ state: needs ? STATE.RECOVERY_REQUIRED : STATE.STORE_ERROR, code, recoveryRequired: needs, canActivate: false, record: null, activatedAt: null, rev: 0, events: frozen([]), repaired: frozen([]) });
    }
    if (i.state === 'NONE') return frozen({ state: STATE.NOT_ACTIVATED, code: null, recoveryRequired: false, canActivate: true, record: null, activatedAt: null, rev: 0, events: frozen([]), repaired: frozen([]) });
    saveHint(i.record);
    const repaired = i.state === 'RECOVERED';
    if (repaired) { audit('auto-repair', { events: [...i.events] }); log('warn', 'license-restore: auto-repaired'); }
    return frozen({ state: repaired ? STATE.RESTORED_REPAIRED : STATE.RESTORED, code: null, recoveryRequired: false, canActivate: false, record: i.record, activatedAt: i.record.activatedAt, rev: i.rev, events: i.events, repaired: i.repaired });
  }

  function createRecoveryRequest() {
    const r = restore();
    if (r.state !== STATE.RECOVERY_REQUIRED) throw err('RECOVERY_NOT_NEEDED', 'لا حاجة لطلب استرداد: الترخيص سليم أو غير مُفعَّل أو المشكلة ليست قابلة للاسترداد');
    const id = getInstallationId();
    if (typeof id !== 'string' || !ID_RE.test(id)) throw err('INSTALLATION_ID_INVALID', 'معرّف التثبيت غير صالح');
    let p = readPending();
    if (!p || p.installationId !== id || p.reason !== r.code) {
      p = { v: 1, kind: REQ_KIND, installationId: id, nonce: crypto.randomBytes(16).toString('hex'), createdAt: new Date(Number(now())).toISOString(), reason: r.code };
      const tag = pendTag(p); if (tag) p.tag = tag;
      writeAtomic(file(F.pending), JSON.stringify(p));
      audit('request-created', { reason: r.code, nonce: p.nonce });
    }
    const request = { v: 1, kind: REQ_KIND, installationId: p.installationId, nonce: p.nonce, createdAt: p.createdAt, reason: p.reason, lastKnown: readHint(id) };
    return frozen({ request: frozen(request), text: JSON.stringify(request, null, 2) });
  }

  function quarantine(snap, meta) {
    const stamp = new Date(Number(now())).toISOString().replace(/[:.]/g, '-');
    const d = path.join(file(F.quarantine), `${stamp}-rev${meta.rev}`);
    fsImpl.mkdirSync(d, { recursive: true });
    for (const s of snap) fsImpl.writeFileSync(path.join(d, `${String(s.name).replace(/[^A-Za-z0-9_-]/g, '_')}.txt`), s.text, 'utf8');
    fsImpl.writeFileSync(path.join(d, 'reason.txt'), String(meta.reason), 'utf8');
  }

  function parsePackage(text) {
    if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > MAX_PKG) throw err('RECOVERY_PACKAGE_INVALID', 'حزمة الاسترداد فارغة أو كبيرة');
    let p; try { p = JSON.parse(text); } catch { throw err('RECOVERY_PACKAGE_INVALID', 'حزمة الاسترداد تالفة'); }
    const ok = p && typeof p === 'object' && p.v === 1 && p.kind === PKG_KIND && typeof p.installationId === 'string' && ID_RE.test(p.installationId)
      && typeof p.nonce === 'string' && NONCE_RE.test(p.nonce) && isIso(p.issuedAt) && typeof p.record === 'string' && p.record.length > 0
      && (p.recordSig === undefined || (typeof p.recordSig === 'string' && B64.test(p.recordSig))) && typeof p.sig === 'string' && (p.rebind === undefined || p.rebind === true);
    if (!ok) throw err('RECOVERY_PACKAGE_INVALID', 'بنية حزمة الاسترداد غير صحيحة');
    return p;
  }

  function applyRecoveryPackage(text) {
    const pkg = parsePackage(text);
    const r = restore();
    if (r.state !== STATE.RECOVERY_REQUIRED) throw err('RECOVERY_NOT_NEEDED', 'لا حاجة للاسترداد: الترخيص سليم أو غير مُفعَّل أو المشكلة ليست قابلة للاسترداد');
    const id = getInstallationId();
    const p = readPending();
    if (!p || p.nonce !== pkg.nonce || p.installationId !== id || pkg.installationId !== id) {
      audit('package-rejected', { why: 'request-mismatch' });
      throw err('RECOVERY_REQUEST_MISMATCH', 'الحزمة لا تطابق طلب استرداد معلَّقاً لهذا التثبيت');
    }
    if (!verifyRecoverySignature(pkg, keysOf())) { audit('package-rejected', { why: 'signature' }); throw err('RECOVERY_SIGNATURE_INVALID', 'توقيع حزمة الاسترداد غير صالح'); }
    const record = rec.parse(pkg.record); // RECORD_INVALID عند أي خلل
    if (record.installationId !== id) throw err('RECOVERY_RECORD_MISMATCH', 'السجل في الحزمة يخص تثبيتاً آخر');
    const out = store.recover(record, { ownerSig: pkg.recordSig || null, quarantine, rebind: pkg.rebind === true, issuedAt: pkg.issuedAt });
    clearPending();
    audit('recovered', { rev: out.rev, previous: out.previous }); // 3.7.1: لا تواريخ ترخيص في سجل نصي
    log('warn', `license-restore: administrative recovery applied (${out.previous})`);
    return frozen({ outcome: 'RECOVERED', previous: out.previous, state: restore() });
  }

  return { restore, createRecoveryRequest, applyRecoveryPackage };
}

module.exports = {
  createRestoreManager, signRecoveryPackage, verifyRecoverySignature,
  STATE, RECOVERABLE, REQ_KIND, PKG_KIND, DOMAIN, FILES: F,
};
