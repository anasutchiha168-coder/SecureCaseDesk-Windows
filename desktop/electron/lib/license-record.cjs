'use strict';
// الجزء 3.2.3 — بنية سجل بيانات التفعيل (مخطط + تحقق + تسلسل قانوني).
// الحقول العشرة المطلوبة:
//   installationId  معرّف التثبيت (3.2.2)         licenseId       معرّف الترخيص
//   ownerName       اسم مالك الترخيص              activatedAt     تاريخ التفعيل الأول (نفس حقل 3.2.1)
//   validFrom       تاريخ بداية الصلاحية          validUntil      تاريخ انتهاء الصلاحية
//   durationDays    مدة الترخيص بالأيام           status          حالة الترخيص
//   allowedVersion  رقم إصدار البرنامج المسموح به (دلالته: أقصى/محدد تُحسم في 3.6)
// التسلسل قانوني (ترتيب مفاتيح ثابت، بلا فراغات) كي يصلح لاحقاً للتوقيع الرقمي (3.2.5).
// لا حساب للتواريخ هنا: validFrom/validUntil مدخلات؛ طريقة حساب الثلاثين يوماً تُحدَّد في 3.2.4.
const { ScdError } = require('./errors.cjs');
const { ID_RE } = require('./installation-id.cjs');

const SCHEMA = 2;
const MAX_TEXT_BYTES = 8 * 1024;
const MAX_DAYS = 3660;
const STATUS = Object.freeze({ ACTIVE: 'ACTIVE', EXPIRED: 'EXPIRED', SUSPENDED: 'SUSPENDED', REVOKED: 'REVOKED' });
const FIELDS = Object.freeze([
  'schema', 'installationId', 'licenseId', 'ownerName', 'activatedAt',
  'validFrom', 'validUntil', 'durationDays', 'status', 'allowedVersion',
]);
const IMMUTABLE = Object.freeze(['installationId', 'activatedAt']); // لا تتغير بعد أول تفعيل

const LICENSE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const { isSpec } = require('./license-versions.cjs');
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const bad = (field, why) => new ScdError('RECORD_INVALID', `سجل التفعيل غير صالح: ${field} — ${why}`);
const isIso = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const cleanName = (s) => (typeof s === 'string' ? s.normalize('NFC').trim() : s);

function validateRecord(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('السجل', 'ليس كائناً');
  if (o.schema !== SCHEMA) {
    throw new ScdError('RECORD_SCHEMA_UNSUPPORTED', `إصدار بنية السجل غير مدعوم: ${String(o.schema)}`);
  }
  for (const k of Object.keys(o)) if (!FIELDS.includes(k)) throw bad(k, 'حقل غير معروف');
  for (const k of FIELDS) if (!(k in o)) throw bad(k, 'حقل مفقود');

  if (typeof o.installationId !== 'string' || !ID_RE.test(o.installationId)) throw bad('installationId', 'صيغة غير صحيحة');
  if (typeof o.licenseId !== 'string' || !LICENSE_ID_RE.test(o.licenseId)) throw bad('licenseId', 'صيغة غير صحيحة');
  if (typeof o.ownerName !== 'string' || o.ownerName !== cleanName(o.ownerName) || o.ownerName.length < 1
    || o.ownerName.length > 200 || CONTROL_RE.test(o.ownerName)) throw bad('ownerName', 'اسم غير صالح');
  for (const k of ['activatedAt', 'validFrom', 'validUntil']) if (!isIso(o[k])) throw bad(k, 'تاريخ ISO-UTC غير صالح');
  if (Date.parse(o.validUntil) <= Date.parse(o.validFrom)) throw bad('validUntil', 'يجب أن يلي validFrom');
  if (!Number.isInteger(o.durationDays) || o.durationDays < 1 || o.durationDays > MAX_DAYS) throw bad('durationDays', 'عدد أيام غير صالح');
  if (!Object.values(STATUS).includes(o.status)) throw bad('status', 'حالة غير معروفة');
  if (typeof o.allowedVersion !== 'string' || !isSpec(o.allowedVersion)) throw bad('allowedVersion', 'رقم إصدار غير صالح');
  return o;
}

// يبني سجلاً مجمّداً من مدخلات (يطبّع اسم المالك ويرتّب الحقول)
function createRecord(input = {}) {
  const rec = {};
  for (const k of FIELDS) rec[k] = k === 'schema' ? SCHEMA : (k === 'ownerName' ? cleanName(input[k]) : input[k]);
  for (const k of Object.keys(input)) if (!FIELDS.includes(k)) throw bad(k, 'حقل غير معروف');
  return Object.freeze(validateRecord(rec));
}

function serialize(rec) {
  validateRecord(rec);
  const ordered = {}; for (const k of FIELDS) ordered[k] = rec[k];
  return JSON.stringify(ordered);
}

function parse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw bad('النص', 'فارغ أو أكبر من الحد');
  let o;
  try { o = JSON.parse(text); } catch { throw bad('النص', 'JSON تالف'); }
  return Object.freeze(validateRecord(o));
}

module.exports = { SCHEMA, STATUS, FIELDS, IMMUTABLE, MAX_DAYS, createRecord, validateRecord, serialize, parse };
