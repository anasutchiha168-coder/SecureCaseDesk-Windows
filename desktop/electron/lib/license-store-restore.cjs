'use strict';
// الخطوة 2.1 — تنفيذ قرار الخطوة 1 (docs/license-step1-decision.md):
// الخزنة القديمة فارغة (NONE) والتخزين الدائم يحوي ترخيصاً ⇒ يُقبل الترخيص منه فقط إذا اجتاز الشروط الأربعة كلها:
//   1) التوقيع الرقمي Ed25519 للمالك  2) صلاحية الترخيص (المدة، الحالة، الإصدار، عدم تراجع الوقت)
//   3) معرّف التثبيت  4) سلامة البيانات (قراءة سليمة لأعلى جيل، مطابقة سجل الربط والدفتر)
// أي شرط فاشل أو تعذّر فحصه ⇒ رفض الاستعادة التلقائية (LICENSE_DELETED ⇒ استرداد إداري). فشل مغلق.
// قراءة فقط: هذه الوحدة لا تكتب ولا تحذف شيئاً؛ الكتابة (إن قُبل) تتم في خدمة الترخيص عبر createExclusive بنفس السجل والتوقيع.
// لا تمديد ولا إعادة احتساب: السجل يُستعاد كما هو حرفياً (activatedAt وvalidUntil دون تغيير).
const crypto = require('node:crypto');
const rec = require('./license-record.cjs');
const owner = require('./license-owner-signature.cjs');
const versions = require('./license-versions.cjs');
const { parseLicenseFile } = require('./license-verifier.cjs');

const TOLERANCE_MS = 5 * 60 * 1000;
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const ms = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };

function createStoreRestore(opts = {}) {
  const { storage, getInstallationId, ownerKeys, appVersion, binding, ledger, clock, proofs, logger } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const fail = (condition, code) => Object.freeze({ ok: false, condition, code });

  function evaluate() {
    // الشرط 4 (أ): قراءة سليمة لأعلى جيل سليم في التخزين الدائم
    if (!storage || storage.enabled !== true || typeof storage.readStored !== 'function') return fail(4, 'STORE_UNAVAILABLE');
    let st; try { st = storage.readStored(); } catch { st = null; }
    if (!st || st.ok !== true || !st.record) return fail(4, (st && st.code) || 'STORE_UNREADABLE');
    let record; let plaintext;
    try { plaintext = rec.serialize(st.record); record = rec.parse(plaintext); } catch { return fail(4, 'STORE_RECORD_INVALID'); }

    // الشرط 1: التوقيع الرقمي للمالك — إما توقيع على السجل نفسه (استرداد إداري)، أو ملف ترخيص موقَّع محفوظ يطابق السجل (تجديد).
    let keys; try { keys = typeof ownerKeys === 'function' ? ownerKeys() : ownerKeys; } catch { keys = null; }
    if (!Array.isArray(keys) || keys.length === 0) return fail(1, 'KEYS_UNAVAILABLE');
    const sigOn = (text, sig) => { try { return owner.verifyOwnerSignature(text, sig, keys) === true; } catch { return false; } };
    let signed = false; let sawProof = false;
    if (typeof st.ownerSig === 'string' && st.ownerSig) signed = sigOn(plaintext, st.ownerSig);
    if (!signed) {
      let texts = []; try { texts = proofs && typeof proofs.read === 'function' ? proofs.read(record.licenseId) : []; } catch { texts = []; }
      for (const text of texts) {
        sawProof = true;
        try {
          const o = parseLicenseFile(text); if (!sigOn(o.record, o.recordSig)) continue;
          const f = rec.parse(o.record);
          if (f.licenseId === record.licenseId && f.installationId === record.installationId && f.allowedVersion === record.allowedVersion) { signed = true; break; }
        } catch { /* نسخة غير صالحة: تُتجاهل */ }
      }
    }
    if (!signed) return fail(1, sawProof || st.ownerSig ? 'SIGNATURE_INVALID' : 'SIGNATURE_MISSING');

    // الشرط 3: معرّف التثبيت
    let id; try { id = getInstallationId(); } catch { id = null; }
    if (typeof id !== 'string' || record.installationId !== id) return fail(3, 'INSTALLATION_MISMATCH');
    let b; try { b = binding.inspect(); } catch (e) { return fail(3, (e && e.code) || 'BINDING_UNVERIFIABLE'); }
    const bound = b && b.binding;
    if (bound && bound.installationId !== id) return fail(3, 'BINDING_INSTALLATION_MISMATCH');

    // الشرط 4 (ب): مطابقة سجل الربط والدفتر (لا نسخة أقدم ولا تاريخ تفعيل مختلف)
    if (bound) {
      if (bound.firstActivatedAt !== record.activatedAt) return fail(4, 'FIRST_ACTIVATION_MISMATCH');
      if (bound.licenseId !== record.licenseId || bound.recordSha256 !== sha256hex(plaintext)) return fail(4, 'BINDING_RECORD_MISMATCH');
    }
    let lastRenewal = null;
    try { ledger.inspect(); lastRenewal = ledger.last(); } catch (e) { return fail(4, (e && e.code) || 'LEDGER_UNVERIFIABLE'); }
    if (lastRenewal && (lastRenewal.licenseId !== record.licenseId || lastRenewal.newUntil !== record.validUntil)) return fail(4, 'OLDER_THAN_LAST_RENEWAL');

    // الشرط 2: صلاحية الترخيص + الوقت غير متراجع عن آخر وقت موثوق
    const t = Number(now());
    let floor = 0; let floorKnown = false;
    if (clock && typeof clock.peek === 'function') {
      let p; try { p = clock.peek(); } catch { p = null; }
      if (!p || p.ok !== true) return fail(2, (p && p.code) || 'CLOCK_UNVERIFIABLE');
      if (p.state === 'PRESENT' && p.time > 0) { floor = Math.max(floor, p.time); floorKnown = true; }
    }
    if (lastRenewal) { const a = ms(lastRenewal.at); if (Number.isFinite(a)) { floor = Math.max(floor, a); floorKnown = true; } }
    if (bound) { const a = ms(bound.boundAt); if (Number.isFinite(a)) { floor = Math.max(floor, a); floorKnown = true; } }
    if (!floorKnown) return fail(2, 'NO_TRUSTED_TIME');
    if (t < floor - TOLERANCE_MS) return fail(2, 'CLOCK_ROLLBACK');
    if (record.status !== rec.STATUS.ACTIVE) return fail(2, 'STATUS_NOT_ACTIVE');
    const from = ms(record.validFrom); const until = ms(record.validUntil);
    if (!(t >= from - TOLERANCE_MS)) return fail(2, 'NOT_YET_VALID');
    if (!(t < until)) return fail(2, 'EXPIRED');
    if (!versions.allows(record.allowedVersion, appVersion)) return fail(2, 'VERSION_NOT_ALLOWED');

    return Object.freeze({ ok: true, record, ownerSig: st.ownerSig || null, generation: st.generation ?? null });
  }

  function attempt() {
    let r; try { r = evaluate(); } catch { r = fail(0, 'INTERNAL'); }
    if (r.ok) log('info', 'license-store-restore: LEGACY_RESTORED_FROM_STORE (اجتاز الشروط الأربعة)');
    else log('error', `license-store-restore: STORE_RESTORE_REFUSED شرط=${r.condition} (${r.code}) ⇒ استرداد إداري`);
    return r;
  }
  return { evaluate, attempt };
}

module.exports = { createStoreRestore, TOLERANCE_MS };
