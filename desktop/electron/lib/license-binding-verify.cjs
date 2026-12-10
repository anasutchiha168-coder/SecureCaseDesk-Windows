'use strict';
// الجزء 3.7.3.4.3 — التحقق من تطابق الترخيص مع معرّف التثبيت (مصفوفة البند 5 في تصميم 3.7.3.4.1).
// يقارن ثلاثة معرّفات: الحالي، والمرتبط بسجل الترخيص، والمرتبط بسجل الربط (3.7.3.4.2).
//  - لا يغيّر صيغة السجل ولا التوقيع، ولا يكتب في الخزنة إطلاقاً. الكتابة الوحيدة المسموحة: إنشاء/مزامنة سجل الربط (ترقية قديمة أو تجديد مسجَّل).
//  - فشل مغلق: أي تعارض أو تلف أو استثناء ينتج رفضاً واضحاً برمز ثابت ورسالة عربية، ولا يُحذف شيء.
//  - لا يسرّب معرّف التثبيت ولا المسارات في النتيجة أو السجل (أعلام منطقية فقط).
// خارج النطاق (مهام لاحقة): منع التفعيل الجديد عند ORPHAN وتطبيقه في مسار التفعيل (3.7.3.4.4)، إعادة الربط الإداري (3.7.3.4.5).
const { ID_RE } = require('./installation-id.cjs');
const rec = require('./license-record.cjs');
const crypto = require('node:crypto');

const STATUS = Object.freeze({
  MATCH: 'MATCH', // سجل سليم + ربط مطابق
  LEGACY_BIND_CREATED: 'LEGACY_BIND_CREATED', // سجل سليم بلا ربط (ترقية): أُنشئ الربط
  RENEWAL_SYNCED: 'RENEWAL_SYNCED', // الربط متأخر عن تجديد مسجَّل في الدفتر: زُوِّد
  FIRST_INSTALL: 'FIRST_INSTALL', // لا سجل ولا ربط ولا مرساة: تثبيت أول فعلي
  LICENSE_BINDING_MISMATCH: 'LICENSE_BINDING_MISMATCH',
  LICENSE_BINDING_TAMPERED: 'LICENSE_BINDING_TAMPERED',
  LICENSE_BINDING_ORPHAN: 'LICENSE_BINDING_ORPHAN',
  LICENSE_BINDING_DELETED: 'LICENSE_BINDING_DELETED',
  LICENSE_BINDING_ROLLBACK: 'LICENSE_BINDING_ROLLBACK',
  LICENSE_BINDING_INVALID: 'LICENSE_BINDING_INVALID',
  BINDING_CHECK_FAILED: 'BINDING_CHECK_FAILED', // أي خطأ آخر (فشل مغلق)
  INSTALLATION_ID_INVALID: 'INSTALLATION_ID_INVALID',
  VAULT_ERROR: 'VAULT_ERROR', // تعذّرت قراءة الخزنة: يعالجها مسار الاستعادة 3.2.6، لا يُحجب سببها هنا
});
const ACCEPTED = Object.freeze([STATUS.MATCH, STATUS.LEGACY_BIND_CREATED, STATUS.RENEWAL_SYNCED, STATUS.FIRST_INSTALL]);
const MESSAGES = Object.freeze({
  MATCH: 'الترخيص مطابق لهذا التثبيت.',
  LEGACY_BIND_CREATED: 'الترخيص مطابق لهذا التثبيت، وأُنشئ سجل الربط له (ترقية من إصدار سابق).',
  RENEWAL_SYNCED: 'الترخيص مطابق لهذا التثبيت، وحُدِّث سجل الربط ليوافق آخر تجديد مسجَّل.',
  FIRST_INSTALL: 'لا يوجد ترخيص سابق على هذا الجهاز؛ يمكن إجراء التفعيل الأول.',
  LICENSE_BINDING_MISMATCH: 'هذا الترخيص مرتبط بتثبيت آخر ولا يعمل على هذا التثبيت. بياناتك محفوظة؛ لنقل الترخيص تواصل مع مالك البرنامج لإجراء استرداد إداري.',
  LICENSE_BINDING_TAMPERED: 'بيانات ربط الترخيص بالتثبيت غير متسقة (عبث أو تلف محتمل). لم يُحذف شيء من بياناتك؛ يلزم استرداد إداري من مالك البرنامج.',
  LICENSE_BINDING_ORPHAN: 'وُجد أثر لترخيص سابق على هذا الجهاز بينما سجل الترخيص مفقود. لا يُمنح تفعيل جديد ولا فترة مجانية؛ أنشئ طلب استرداد وأرسله لمالك البرنامج.',
  LICENSE_BINDING_DELETED: 'سجل ربط الترخيص محذوف مع بقاء أثره. لا يُمنح تفعيل جديد؛ يلزم استرداد إداري من مالك البرنامج.',
  LICENSE_BINDING_ROLLBACK: 'سجل ربط الترخيص أقدم من المسجَّل سابقاً (استعادة نسخة قديمة). يلزم استرداد إداري من مالك البرنامج.',
  LICENSE_BINDING_INVALID: 'سجل ربط الترخيص تالف أو بصيغة غير صالحة. بياناتك محفوظة؛ يلزم استرداد إداري من مالك البرنامج.',
  BINDING_CHECK_FAILED: 'تعذّر التحقق من ربط الترخيص بهذا التثبيت. لم يُحذف شيء من بياناتك؛ راجع مالك البرنامج.',
  INSTALLATION_ID_INVALID: 'تعذّرت قراءة معرّف هذا التثبيت أو أنه غير صالح. لم يُحذف شيء من بياناتك؛ راجع مالك البرنامج.',
  VAULT_ERROR: 'تعذّرت قراءة سجل الترخيص، فلم يكتمل التحقق من الربط. بياناتك محفوظة.',
});
const BINDING_ERRORS = Object.freeze({
  LICENSE_BINDING_TAMPERED: STATUS.LICENSE_BINDING_TAMPERED,
  LICENSE_BINDING_DELETED: STATUS.LICENSE_BINDING_DELETED,
  LICENSE_BINDING_ROLLBACK: STATUS.LICENSE_BINDING_ROLLBACK,
  LICENSE_BINDING_INVALID: STATUS.LICENSE_BINDING_INVALID,
  LICENSE_BINDING_MISMATCH: STATUS.LICENSE_BINDING_MISMATCH,
});
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function createBindingVerifier(opts = {}) {
  const { getInstallationId, vault, binding, ledger, logger } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof getInstallationId !== 'function') throw new TypeError('getInstallationId مطلوب');
  if (!binding || typeof binding.inspect !== 'function' || typeof binding.bind !== 'function') throw new TypeError('binding مطلوب (3.7.3.4.2)');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  let lastStatus = null; let lastResult = null;

  function result(status, code, flags, extra = {}) {
    const ok = ACCEPTED.includes(status);
    const r = Object.freeze({
      ok, status, code: code || (ok ? null : status), message: MESSAGES[status] || MESSAGES.BINDING_CHECK_FAILED,
      checkedAt: new Date(Number(now())).toISOString(), checks: Object.freeze({ ...flags }),
      canActivate: status === STATUS.FIRST_INSTALL, // يُمنح فقط عند غياب كل أثر سابق (التطبيق الفعلي للمنع في مسار التفعيل = 3.7.3.4.4)
      ...extra,
    });
    // تسجيل النتيجة: الرفض دائماً، والقبول عند تغيّر الحالة فقط (لا ازدحام في السجل). بلا معرّفات ولا مسارات.
    if (!ok || lastStatus !== status) log(ok ? 'info' : 'warn', `license-binding-verify: ${status}${code && code !== status ? ' (' + code + ')' : ''}`);
    lastStatus = status; lastResult = r;
    return r;
  }

  function hasRenewal(licenseId) {
    if (!ledger || typeof ledger.has !== 'function') return { ok: true, found: false };
    try { return { ok: true, found: ledger.has(licenseId) === true }; } catch { return { ok: false, found: false }; }
  }

  // verify({ record }): record = سجل سليم من الخزنة | null = لا سجل | undefined = تُقرأ الخزنة هنا (vault.inspect).
  function verify(o = {}) {
    const flags = { installationIdValid: false, recordMatchesInstallation: null, bindingPresent: false, bindingMatchesInstallation: null, firstActivationMatches: null, recordHashMatches: null, renewalRecorded: null };
    try {
      let current; try { current = getInstallationId(); } catch { current = null; }
      if (typeof current !== 'string' || !ID_RE.test(current)) return result(STATUS.INSTALLATION_ID_INVALID, 'INSTALLATION_ID_INVALID', flags);
      flags.installationIdValid = true;

      let record = o.record;
      if (record === undefined) {
        if (!vault || typeof vault.inspect !== 'function') return result(STATUS.VAULT_ERROR, 'VAULT_UNAVAILABLE', flags);
        try { record = vault.inspect().record || null; } catch (e) { return result(STATUS.VAULT_ERROR, (e && e.code) || 'VAULT_UNREADABLE', flags); }
      }
      if (record !== null) { try { record = rec.parse(rec.serialize(record)); } catch { return result(STATUS.VAULT_ERROR, 'RECORD_INVALID', flags); } }

      let b; // يرمّم النسخ الناقصة من السليمة داخلياً، ويرمي عند التلف/الحذف/التراجع (فشل مغلق)
      try { b = binding.inspect(); } catch (e) {
        const st = BINDING_ERRORS[e && e.code] || STATUS.BINDING_CHECK_FAILED;
        return result(st, (e && e.code) || 'BINDING_CHECK_FAILED', flags);
      }
      const bound = b.binding || null; flags.bindingPresent = !!bound;

      if (record === null) { // الخزنة فارغة
        if (bound) return result(STATUS.LICENSE_BINDING_ORPHAN, 'LICENSE_BINDING_ORPHAN', flags);
        return result(STATUS.FIRST_INSTALL, null, flags);
      }

      flags.recordMatchesInstallation = record.installationId === current;
      if (!flags.recordMatchesInstallation) return result(STATUS.LICENSE_BINDING_MISMATCH, 'LICENSE_BINDING_MISMATCH', flags);

      if (!bound) { // ترقية: سجل سليم تحقق من توقيعه ومطابقته للمعرّف الحالي، فيُنشأ الربط منه فقط
        try { binding.bind(record, { reason: 'legacy-upgrade' }); } catch (e) {
          log('warn', `license-binding-verify: تعذّر إنشاء الربط (${(e && e.code) || 'ERROR'}) — الترخيص مقبول، وتُعاد المحاولة لاحقاً`);
          return result(STATUS.LEGACY_BIND_CREATED, null, flags, { bindPending: true });
        }
        return result(STATUS.LEGACY_BIND_CREATED, null, flags);
      }

      flags.bindingMatchesInstallation = bound.installationId === current;
      if (!flags.bindingMatchesInstallation) return result(STATUS.LICENSE_BINDING_MISMATCH, 'LICENSE_BINDING_MISMATCH', flags);
      flags.firstActivationMatches = bound.firstActivatedAt === record.activatedAt;
      if (!flags.firstActivationMatches) return result(STATUS.LICENSE_BINDING_TAMPERED, 'LICENSE_BINDING_TAMPERED', flags);
      flags.recordHashMatches = bound.licenseId === record.licenseId && bound.recordSha256 === sha256hex(rec.serialize(record));
      if (flags.recordHashMatches) return result(STATUS.MATCH, null, flags);

      // اختلاف البصمة: مشروع فقط إذا تغيّر licenseId بتجديد مسجَّل في الدفتر. نفس licenseId ببيانات مختلفة = عبث.
      if (bound.licenseId === record.licenseId) return result(STATUS.LICENSE_BINDING_TAMPERED, 'LICENSE_BINDING_TAMPERED', flags);
      const ren = hasRenewal(record.licenseId); flags.renewalRecorded = ren.found;
      if (!ren.ok || !ren.found) return result(STATUS.LICENSE_BINDING_TAMPERED, ren.ok ? 'LICENSE_BINDING_TAMPERED' : 'LEDGER_UNREADABLE', flags);
      try { binding.bind(record, { reason: 'renewal-sync' }); } catch (e) {
        log('warn', `license-binding-verify: تعذّرت مزامنة الربط (${(e && e.code) || 'ERROR'}) — الترخيص مقبول، وتُعاد المحاولة لاحقاً`);
        return result(STATUS.RENEWAL_SYNCED, null, flags, { bindPending: true });
      }
      return result(STATUS.RENEWAL_SYNCED, null, flags);
    } catch (e) {
      return result(STATUS.BINDING_CHECK_FAILED, (e && e.code) || 'BINDING_CHECK_FAILED', flags); // فشل مغلق
    }
  }

  return { verify, last: () => lastResult };
}

module.exports = { createBindingVerifier, STATUS, MESSAGES, ACCEPTED };
