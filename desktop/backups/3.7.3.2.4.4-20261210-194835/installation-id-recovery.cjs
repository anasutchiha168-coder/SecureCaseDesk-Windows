'use strict';
// 3.7.3.2.4.4 — معالجة فقدان معرّف التثبيت أو تلفه.
// - inspect(): يكتشف الفقدان/التلف/فشل فك الحماية (عبر 4.1 + 4.2) ويصنّفه، ولا يولّد معرّفاً ولا يكتب شيئاً في ملف المعرّف.
// - فقدان الملف مع وجود أثر لاستخدام سابق (install.approved أو بيانات ترخيص) = RECOVERY_REQUIRED: لا تثبيت جديد ولا فترة مجانية جديدة.
//   غياب كل شيء (لا ملف ولا أثر) = FRESH_INSTALL فقط؛ والتوليد يبقى من مسار 3.7.3.2.2 المعتاد وليس من هنا.
// - الملف التالف يُنسَخ (لا يُحذف) إلى installation-id-quarantine قبل أي إجراء؛ بيانات الترخيص وقاعدة القضايا لا تُمَسّ إطلاقاً.
// - مسار الاسترداد الإداري: createRecoveryRequest() يكتب طلباً (nonce) يرسله العميل للمالك ← المالك يوقّع حزمة Ed25519 ←
//   applyRecoveryPackage() تتحقق من التوقيع + مطابقة الطلب + بصمة الجهاز ثم تعيد المعرّف الأصلي (لا معرّفاً جديداً) وتتحقق بقراءته من جديد.
// حد معلن: هذا الجزء وحدة مستقلة؛ ربطها بالإقلاع وواجهة المستخدم (IPC) خارج نطاقه. SALT نسخة مطابقة لما في installation-id.cjs (يحرسها اختبار).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const { isValidInstallationId, SCHEMA } = require('./installation-id.cjs');
const { readVerifiedInstallationId } = require('./installation-id-verifier.cjs');
const { ANCHOR_FILE, PROTECTED_PREFIX } = require('./installation-id-reader.cjs');
const { PIN_FILE } = require('./installation-id-stability.cjs');

const REQ_FILE = 'installation-id-recovery-request.json';
const QUARANTINE_DIR = 'installation-id-quarantine';
const AUDIT_FILE = 'installation-id-recovery.log';
const REQ_KIND = 'SCD-INSTALLATION-ID-RECOVERY-REQUEST';
const PKG_KIND = 'SCD-INSTALLATION-ID-RECOVERY';
const DOMAIN = 'SCD-INSTALLATION-ID-RECOVERY-v1\n';
const ANCHOR_SALT = 'SCD-INSTALL-ANCHOR-v1';
const PEND_SALT = 'SCD-IDREC-PENDING-v1';
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_PKG = 8 * 1024;
const MAX_QUARANTINE_BYTES = 16 * 1024;

const STATE = Object.freeze({
  HEALTHY: 'HEALTHY', FRESH_INSTALL: 'FRESH_INSTALL', MISSING: 'MISSING', CORRUPT: 'CORRUPT',
  UNPROTECT_FAILED: 'UNPROTECT_FAILED', UNREADABLE: 'UNREADABLE', MACHINE_MISMATCH: 'MACHINE_MISMATCH',
  MACHINE_ID_UNAVAILABLE: 'MACHINE_ID_UNAVAILABLE',
});
const REASON_TO_STATE = { absent: 'MISSING', empty: 'CORRUPT', format: 'CORRUPT', tag: 'CORRUPT', unprotect_failed: 'UNPROTECT_FAILED',
  protector_unavailable: 'UNPROTECT_FAILED', unreadable: 'UNREADABLE', machine: 'MACHINE_MISMATCH', machine_id_unavailable: 'MACHINE_ID_UNAVAILABLE' };
const TAIL = ' لم يُنشأ معرّف جديد ولم تبدأ فترة تفعيل جديدة، وبيانات الترخيص والقضايا محفوظة كما هي.';
const MESSAGES = {
  MISSING: 'ملف معرّف التثبيت مفقود رغم وجود أثر لاستخدام سابق.' + TAIL + ' أنشئ طلب استرداد وأرسله إلى المالك.',
  CORRUPT: 'ملف معرّف التثبيت تالف أو معدَّل.' + TAIL + ' أنشئ طلب استرداد وأرسله إلى المالك.',
  UNPROTECT_FAILED: 'تعذّر فك حماية ملف معرّف التثبيت.' + TAIL + ' أنشئ طلب استرداد وأرسله إلى المالك.',
  UNREADABLE: 'تعذّرت قراءة ملف معرّف التثبيت (صلاحيات أو قرص). تحقق من الصلاحيات ثم أعد التشغيل.' + TAIL,
  MACHINE_MISMATCH: 'بيانات معرّف التثبيت تخص جهازاً آخر.' + TAIL + ' أنشئ طلب استرداد وأرسله إلى المالك.',
  MACHINE_ID_UNAVAILABLE: 'تعذّر تحديد بصمة الجهاز، فلا يمكن التحقق من معرّف التثبيت.' + TAIL,
};
const RECOVERABLE = new Set(['MISSING', 'CORRUPT', 'UNPROTECT_FAILED', 'MACHINE_MISMATCH']);

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (salt, guid, data) => crypto.createHmac('sha256', crypto.createHash('sha256').update(salt + '|' + guid, 'utf8').digest()).update(data, 'utf8').digest('hex');
const machineHashOf = (guid) => sha256('SCD-MACHINE|' + guid.toLowerCase());
const isIso = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const eqHex = (a, b) => HEX64.test(a) && HEX64.test(b) && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

// ── أدوات المالك: توقيع حزمة استرداد المعرّف (تُشغَّل عندك فقط، المفتاح الخاص لا يدخل البرنامج) ──
const pkgMessage = (p) => Buffer.from(DOMAIN + JSON.stringify([p.installationId, p.nonce, p.machineHash, p.issuedAt]), 'utf8');
function signIdRecoveryPackage(fields, privateKeyPem) {
  const body = { v: 1, kind: PKG_KIND, installationId: fields.installationId, nonce: fields.nonce, machineHash: fields.machineHash, issuedAt: fields.issuedAt };
  body.sig = crypto.sign(null, pkgMessage(body), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return JSON.stringify(body, null, 2);
}
function verifyIdRecoverySignature(pkg, keys) {
  if (!pkg || typeof pkg.sig !== 'string' || !B64.test(pkg.sig) || !Array.isArray(keys) || keys.length === 0) return false;
  const sig = Buffer.from(pkg.sig, 'base64'); if (sig.length !== 64) return false;
  for (const k of keys) {
    try { const pub = crypto.createPublicKey(k.publicKeyPem); if (pub.asymmetricKeyType === 'ed25519' && crypto.verify(null, pkgMessage(pkg), pub, sig)) return true; } catch { /* مفتاح غير صالح: يُتجاهل */ }
  }
  return false;
}

function createInstallationIdRecovery(opts = {}) {
  const { dir, getMachineGuid, protector, ownerKeys, hasLicenseData, guard, extraAnchors, harden, logger, onEvent } = opts;
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof dir !== 'string' || !dir) throw new ScdError('INVALID_PAYLOAD', 'dir مطلوب');
  if (typeof getMachineGuid !== 'function') throw new ScdError('INVALID_PAYLOAD', 'getMachineGuid مطلوب');
  const iso = () => new Date(Number(now())).toISOString();
  const at = (n) => path.join(dir, n);
  const guidOrNull = () => { try { const g = getMachineGuid(); return typeof g === 'string' && g.length >= 8 ? g : null; } catch { return null; } };
  const keysOf = () => { try { return typeof ownerKeys === 'function' ? ownerKeys() : (ownerKeys || []); } catch { return []; } };
  const exists = (f) => { try { return fsImpl.existsSync(f); } catch { return false; } };

  function emit(level, kind, data = {}) {
    try { logger && logger[level] && logger[level](`installation-id-recovery: ${kind} ${JSON.stringify(data)}`); } catch { /* لا يكسر التدفق */ }
    try { onEvent && onEvent({ kind, at: iso(), ...data }); } catch { /* لا يكسر التدفق */ }
    try { fsImpl.appendFileSync(at(AUDIT_FILE), JSON.stringify({ t: iso(), kind, ...data }) + '\n', 'utf8'); } catch { /* سجل مساعد: لا ينشئ مجلداً */ }
  }
  function writeAtomic(f, text, hard) {
    fsImpl.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    try {
      fsImpl.writeFileSync(tmp, text, 'utf8');
      if (hard && typeof harden === 'function') { try { harden(tmp); } catch { try { logger && logger.warn && logger.warn('installation-id-recovery: تعذّر ضبط الصلاحيات'); } catch { /* سجل فقط */ } } }
      fsImpl.renameSync(tmp, f);
    } catch (e) { try { fsImpl.unlinkSync(tmp); } catch { /* لا يوجد */ } throw e; }
  }
  // نسخ (لا نقل) الملف التالف للحجر: الأصل يبقى كما هو. اسم النسخة = بصمة محتواها (لا تتكرر).
  function quarantineCopy(state) {
    try {
      const src = at(ANCHOR_FILE); const buf = fsImpl.readFileSync(src);
      if (buf.length === 0 || buf.length > MAX_QUARANTINE_BYTES) return false;
      const dest = path.join(at(QUARANTINE_DIR), `${ANCHOR_FILE}.${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)}.${state}.bak`);
      if (exists(dest)) return true;
      fsImpl.mkdirSync(at(QUARANTINE_DIR), { recursive: true });
      fsImpl.writeFileSync(dest, buf, { flag: 'wx' });
      return true;
    } catch { return false; }
  }

  function inspect() {
    let v;
    try { v = readVerifiedInstallationId({ programDataDir: dir, fsImpl, protector, getMachineGuid }); } catch { v = { ok: false, reason: 'unreadable' }; }
    if (v.ok) return Object.freeze({ state: STATE.HEALTHY, healthy: true, recoveryRequired: false, blocksNewTrial: false, canGenerateNewId: false, installationId: v.installationId, message: '' });
    const pinPresent = exists(at(PIN_FILE));
    let licensePresent; try { licensePresent = typeof hasLicenseData === 'function' ? hasLicenseData() === true : false; } catch { licensePresent = true; } // الشك = أثر موجود (فشل مغلق)
    const base = { healthy: false, canGenerateNewId: false, reason: v.reason, code: v.code, pinPresent, licenseDataPresent: licensePresent };
    if (v.reason === 'absent' && !pinPresent && !licensePresent) { // لا ملف ولا أي أثر: تثبيت أول فعلي، والتوليد من المسار المعتاد
      return Object.freeze({ ...base, state: STATE.FRESH_INSTALL, recoveryRequired: false, blocksNewTrial: false, message: '' });
    }
    const state = REASON_TO_STATE[v.reason] || STATE.UNREADABLE;
    const quarantined = (state === 'CORRUPT' || state === 'UNPROTECT_FAILED') ? quarantineCopy(state) : false;
    emit('error', 'ID_RECOVERY_REQUIRED', { state, reason: v.reason, pinPresent, licenseDataPresent: licensePresent, quarantined });
    return Object.freeze({ ...base, state, recoveryRequired: RECOVERABLE.has(state), blocksNewTrial: true, quarantined, message: MESSAGES[state] });
  }

  // ── طلب الاسترداد (يُرسل للمالك) ──
  const pendTag = (guid, p) => hmac(PEND_SALT, guid, `${p.nonce}|${p.machineHash}|${p.reason}|${p.createdAt}`);
  function readPending(guid) {
    let p; try { p = JSON.parse(fsImpl.readFileSync(at(REQ_FILE), 'utf8')); } catch { return null; }
    if (!p || p.kind !== REQ_KIND || p.v !== 1 || !HEX32.test(p.nonce) || !HEX64.test(p.machineHash) || !isIso(p.createdAt) || typeof p.reason !== 'string' || typeof p.tag !== 'string') return null;
    return eqHex(p.tag, pendTag(guid, p)) ? p : null;
  }
  function createRecoveryRequest() {
    const s = inspect();
    if (!s.recoveryRequired) throw new ScdError('RECOVERY_NOT_NEEDED', 'لا حاجة لطلب استرداد: معرّف التثبيت سليم أو لا يمكن استرداده بهذا المسار');
    const guid = guidOrNull(); if (!guid) throw new ScdError('MACHINE_ID_UNAVAILABLE', 'تعذّر تحديد بصمة الجهاز');
    const mh = machineHashOf(guid);
    let p = readPending(guid);
    if (!p || p.machineHash !== mh || p.reason !== s.state) {
      p = { v: 1, kind: REQ_KIND, nonce: crypto.randomBytes(16).toString('hex'), machineHash: mh, reason: s.state, createdAt: iso(), pinPresent: s.pinPresent, licenseDataPresent: s.licenseDataPresent };
      p.tag = pendTag(guid, p);
      writeAtomic(at(REQ_FILE), JSON.stringify(p), false);
      emit('info', 'RECOVERY_REQUEST_CREATED', { state: s.state });
    }
    const { tag, ...request } = p; // الختم محلي فقط
    return Object.freeze({ request: Object.freeze(request), text: JSON.stringify(request, null, 2) });
  }

  // ── تطبيق حزمة المالك الموقَّعة ──
  function parsePackage(text) {
    if (typeof text !== 'string' || !text || Buffer.byteLength(text, 'utf8') > MAX_PKG) return null;
    let p; try { p = JSON.parse(text); } catch { return null; }
    const ok = p && typeof p === 'object' && p.v === 1 && p.kind === PKG_KIND && isValidInstallationId(p.installationId) && HEX32.test(p.nonce)
      && HEX64.test(p.machineHash) && isIso(p.issuedAt) && typeof p.sig === 'string';
    return ok ? p : null;
  }
  const refuse = (code, why) => { emit('error', 'RECOVERY_REFUSED', { code, why }); return { ok: false, code }; };

  function applyRecoveryPackage(text) {
    const pkg = parsePackage(text); if (!pkg) return refuse('RECOVERY_PACKAGE_INVALID', 'structure');
    const s = inspect(); if (!s.recoveryRequired) return refuse('RECOVERY_NOT_NEEDED', s.state);
    const guid = guidOrNull(); if (!guid) return refuse('MACHINE_ID_UNAVAILABLE', 'guid');
    const mh = machineHashOf(guid); const p = readPending(guid);
    if (!p || p.nonce !== pkg.nonce || p.machineHash !== mh || pkg.machineHash !== mh) return refuse('RECOVERY_REQUEST_MISMATCH', 'nonce_or_machine');
    if (!verifyIdRecoverySignature(pkg, keysOf())) return refuse('RECOVERY_SIGNATURE_INVALID', 'signature');
    // السجل المُعاد = المعرّف الأصلي الذي وقّع عليه المالك (لا توليد): نفس صيغة 3.7.3.2.2 + ختم HMAC
    const record = { v: SCHEMA, id: pkg.installationId, mh, ts: pkg.issuedAt };
    const sealed = JSON.stringify({ ...record, tag: hmac(ANCHOR_SALT, guid, `${record.id}|${record.mh}|${record.ts}`) });
    try {
      if (s.state !== 'MISSING') quarantineCopy(s.state); // الملف التالف محفوظ قبل الاستبدال
      let data = sealed;
      if (protector) { const blob = protector.protect(sealed); if (protector.unprotect(blob) !== sealed) throw new Error('protect-verify'); data = PROTECTED_PREFIX + blob; }
      writeAtomic(at(ANCHOR_FILE), data, true);
    } catch { return refuse('RECOVERY_WRITE_FAILED', 'anchor_file'); }
    const after = readVerifiedInstallationId({ programDataDir: dir, fsImpl, protector, getMachineGuid });
    if (!after.ok || after.installationId !== pkg.installationId) return refuse('RECOVERY_VERIFY_FAILED', 'readback');
    for (const a of (Array.isArray(extraAnchors) ? extraAnchors : [])) { try { a.write(sealed); } catch { emit('warn', 'EXTRA_ANCHOR_FAILED', { anchor: String(a && a.name) }); } }
    let pinReplaced = false;
    if (guard && typeof guard.replaceApproved === 'function') {
      const r = guard.replaceApproved(pkg.installationId, { authorize: () => true, reason: 'owner-signed installation-id recovery' });
      if (!r.ok) return refuse('RECOVERY_PIN_FAILED', r.code);
      pinReplaced = true;
    }
    try { fsImpl.unlinkSync(at(REQ_FILE)); } catch { /* لا يوجد */ }
    emit('warn', 'ID_RECOVERED_BY_OWNER', { previousState: s.state, pinReplaced });
    return Object.freeze({ ok: true, installationId: pkg.installationId, previousState: s.state, pinReplaced });
  }

  return { inspect, createRecoveryRequest, applyRecoveryPackage, requestFile: at(REQ_FILE), quarantineDir: at(QUARANTINE_DIR) };
}

module.exports = {
  createInstallationIdRecovery, signIdRecoveryPackage, verifyIdRecoverySignature,
  STATE, REQ_FILE, QUARANTINE_DIR, AUDIT_FILE, REQ_KIND, PKG_KIND,
};
