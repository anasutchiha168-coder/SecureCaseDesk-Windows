'use strict';
// الجزء 3.2.4 — حساب مدة الثلاثين يوماً (طريقة موحّدة، نقية، بلا قرص ولا Electron).
// القاعدة الوحيدة المعتمدة:
//   validFrom  = activatedAt                       (لحظة نجاح التفعيل الأول، لا قبلها)
//   validUntil = validFrom + durationDays × 86 400 000 ms   (UTC، يوم ثابت 24 ساعة، بلا توقيت صيفي)
//   الفترة نصف مفتوحة: [validFrom, validUntil) — عند validUntil بالضبط تُعتبر منتهية.
//   الأيام المتبقية = سقف (المتبقي ÷ يوم): لحظة التفعيل = 30، وآخر لحظة قبل الانتهاء = 1، وبعد الانتهاء = 0.
// منع التمديد: أي سجل لا تطابق تواريخه هذه المعادلة يُرفض (PERIOD_TAMPERED)، والمدة لا تُقرأ من طلب التفعيل،
// و replace() في المخزن يرفض تغيير الفترة إلا بتجديد صريح (renewal) تُقيِّده لاحقاً أجزاء 3.4–3.5.
// لا يغيّر هذا الملف حقل status على القرص: الانتهاء حالة محسوبة وقت القراءة فقط.
const { ScdError } = require('./errors.cjs');
const { createRecord, STATUS, MAX_DAYS } = require('./license-record.cjs');

const DAY_MS = 86400000;
const TRIAL_DAYS = 30;
const STATE = Object.freeze({ ACTIVE: 'ACTIVE', EXPIRED: 'EXPIRED' });
const PERIOD_FIELDS = Object.freeze(['validFrom', 'validUntil', 'durationDays']);

const invalid = (why) => new ScdError('PERIOD_INVALID', `مدخلات حساب المدة غير صالحة: ${why}`);
const tampered = (why) => new ScdError('PERIOD_TAMPERED', `بيانات مدة الصلاحية غير متسقة: ${why}`);
const parseIso = (s) => {
  const ms = typeof s === 'string' ? Date.parse(s) : NaN;
  return Number.isFinite(ms) && new Date(ms).toISOString() === s ? ms : NaN;
};

// يحسب الفترة من تاريخ التفعيل الأول. هي الدالة الوحيدة التي تعرف معادلة الأيام.
function computePeriod(activatedAt, durationDays = TRIAL_DAYS) {
  const start = parseIso(activatedAt);
  if (!Number.isFinite(start)) throw invalid('activatedAt يجب أن يكون ISO-UTC بميلي ثانية');
  if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > MAX_DAYS) throw invalid('durationDays');
  return Object.freeze({
    validFrom: new Date(start).toISOString(),
    validUntil: new Date(start + durationDays * DAY_MS).toISOString(),
    durationDays,
  });
}

// يتأكد أن الفترة المخزنة هي بالضبط ما تُنتجه المعادلة. يرمي PERIOD_TAMPERED عند أي اختلاف.
function verifyPeriod(rec) {
  if (!rec || typeof rec !== 'object') throw tampered('لا سجل');
  let expected;
  try { expected = computePeriod(rec.activatedAt, rec.durationDays); } catch { throw tampered('activatedAt أو durationDays'); }
  if (rec.validFrom !== expected.validFrom) throw tampered('validFrom لا يساوي تاريخ التفعيل الأول');
  if (rec.validUntil !== expected.validUntil) throw tampered('validUntil لا يطابق المدة');
  return expected;
}

// تقييم الحالة عند لحظة nowMs. لا يكتب شيئاً.
function evaluatePeriod(rec, nowMs) {
  const p = verifyPeriod(rec);
  const now = Number(nowMs);
  if (!Number.isFinite(now) || now <= 0) throw new ScdError('CLOCK_INVALID', 'الساعة غير صالحة');
  const start = Date.parse(p.validFrom);
  const end = Date.parse(p.validUntil);
  const total = end - start;
  // ساعة خلف لحظة التفعيل: لا نمنح أكثر من المدة الأصلية (كشف التلاعب بالساعة تفصيله في 3.7).
  const clockBehindStart = now < start;
  const remainingMs = now >= end ? 0 : Math.min(end - now, total);
  const elapsedMs = clockBehindStart ? 0 : Math.min(now - start, total);
  const state = remainingMs > 0 ? STATE.ACTIVE : STATE.EXPIRED;
  return Object.freeze({
    validFrom: p.validFrom,
    validUntil: p.validUntil,
    durationDays: p.durationDays,
    state,
    remainingMs,
    remainingDays: Math.ceil(remainingMs / DAY_MS),
    elapsedDays: Math.floor(elapsedMs / DAY_MS),
    clockBehindStart,
    // صالح للتشغيل = ضمن الفترة وحالة السجل ACTIVE (SUSPENDED/REVOKED لا تُشغَّل ولو بقيت أيام)
    usable: state === STATE.ACTIVE && rec.status === STATUS.ACTIVE,
  });
}

// يبني سجل التفعيل الأول (schema 2). المدة ثابتة من الإعداد، وليست من طلب المستخدم.
function createRecordBuilder({ appVersion, durationDays = TRIAL_DAYS } = {}) {
  if (typeof appVersion !== 'string' || !appVersion) throw new ScdError('INVALID_PAYLOAD', 'appVersion مطلوب');
  computePeriod('2026-01-01T00:00:00.000Z', durationDays); // يتحقق من المدة مبكراً
  return function buildRecord({ installationId, activatedAt, request } = {}) {
    const p = computePeriod(activatedAt, durationDays);
    const req = request && typeof request === 'object' ? request : {};
    const licenseId = typeof req.licenseId === 'string' && req.licenseId
      ? req.licenseId
      : `TRIAL-${String(installationId).slice(5, 13).toUpperCase()}`;
    return createRecord({
      installationId, licenseId, ownerName: req.ownerName,
      activatedAt, validFrom: p.validFrom, validUntil: p.validUntil, durationDays: p.durationDays,
      status: STATUS.ACTIVE, allowedVersion: appVersion,
    });
  };
}

// يمنع أي استبدال عادي للسجل من تغيير الفترة. التجديد المشروع يمر عبر { renewal: true } فقط.
function assertPeriodUnchanged(cur, next) {
  for (const k of PERIOD_FIELDS) {
    if (cur[k] !== next[k]) throw new ScdError('PERIOD_CHANGE_FORBIDDEN', `لا يجوز تغيير ${k} بتعديل عادي للسجل`);
  }
}

module.exports = {
  DAY_MS, TRIAL_DAYS, STATE, PERIOD_FIELDS,
  computePeriod, verifyPeriod, evaluatePeriod, createRecordBuilder, assertPeriodUnchanged,
};
