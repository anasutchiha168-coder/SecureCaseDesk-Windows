'use strict';
// الجزء 3.5 — التحقق من ملف الترخيص داخل البرنامج. المفاتيح العامة فقط؛ لا مفتاح خاص ولا أداة إصدار هنا.
// نقي: لا قرص ولا Electron ولا تعديل لأي حالة. لا «يطبّق» الترخيص (الاستيراد والتجديد = 3.6)؛ يحكم فقط: مقبول أم مرفوض ولماذا.
// صيغة الملف v1 هي ما تُصدره أداة المالك (3.4): { v, kind, kid, record, recordSig }.
// ترتيب الفحوص (أول فشل يوقف، ولا يُفسَّر السجل قبل نجاح التوقيع):
//   1 البنية  2 توفر المفاتيح العامة  3 توقيع Ed25519  4 سجل 3.2.3 صالح وقانوني  5 اتساق الفترة (3.2.4)
//   6 الحالة ACTIVE  7 مطابقة التثبيت  8 الإصدار المسموح  9 تراجع الساعة  10 لم تبدأ بعد  11 منتهي
// فشل مغلق: لا مفاتيح عامة = رفض كل شيء. أي ملف لا يمر بكل الفحوص = مرفوض.
const { ScdError } = require('./errors.cjs');
const S = require('./license-owner-signature.cjs');
const R = require('./license-record.cjs');
const P = require('./license-period.cjs');
const { ID_RE } = require('./installation-id.cjs');
const { TOLERANCE } = require('./license-clock.cjs');

const { isSpec, allows } = require('./license-versions.cjs');
const FILE_KIND = 'SCD-LICENSE';
const FILE_V = 1;
const MAX_FILE_BYTES = 16 * 1024;
const FILE_FIELDS = Object.freeze(['v', 'kind', 'kid', 'record', 'recordSig']);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const VERSION_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
// فرق ساعة مقبول بين جهاز المالك وجهاز العميل عند الإصدار (الترخيص يبدأ لحظة إصداره).
const ISSUE_SKEW_MS = 24 * 3600 * 1000;
const POLICY = Object.freeze({ MAX: 'max', EXACT: 'exact' });

const err = (code, msg) => new ScdError(code, msg);
const parseVersion = (v) => { const m = typeof v === 'string' ? VERSION_RE.exec(v) : null; return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
function compareVersions(a, b) {
  const x = parseVersion(a); const y = parseVersion(b);
  if (!x || !y) throw err('VERSION_INVALID', 'رقم إصدار غير صالح');
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

function parseLicenseFile(text) {
  if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw err('LICENSE_FILE_INVALID', 'ملف الترخيص فارغ أو أكبر من الحد');
  let o; try { o = JSON.parse(text); } catch { throw err('LICENSE_FILE_INVALID', 'ملف الترخيص ليس JSON صالحاً'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw err('LICENSE_FILE_INVALID', 'بنية ملف الترخيص غير صحيحة');
  for (const k of Object.keys(o)) if (!FILE_FIELDS.includes(k)) throw err('LICENSE_FILE_INVALID', `حقل غير معروف في ملف الترخيص: ${k}`);
  if (o.v !== FILE_V || o.kind !== FILE_KIND) throw err('LICENSE_FILE_INVALID', 'نوع أو إصدار ملف الترخيص غير مدعوم');
  if (typeof o.kid !== 'string' || o.kid.length === 0 || o.kid.length > 100) throw err('LICENSE_FILE_INVALID', 'kid غير صالح');
  if (typeof o.record !== 'string' || o.record.length === 0) throw err('LICENSE_FILE_INVALID', 'record غير صالح');
  if (typeof o.recordSig !== 'string' || !B64.test(o.recordSig)) throw err('LICENSE_FILE_INVALID', 'recordSig غير صالح');
  return o;
}

// ctx: { keys, installationId, appVersion, nowMs, lastTrustedMs?, versionPolicy? }
// يرجع كائناً مجمّداً عند القبول، ويرمي ScdError بكود محدد عند الرفض.
function verifyLicenseFile(text, ctx = {}) {
  const { keys, installationId, appVersion } = ctx;
  const policy = ctx.versionPolicy === undefined ? POLICY.MAX : ctx.versionPolicy;
  if (!Object.values(POLICY).includes(policy)) throw err('INVALID_PAYLOAD', 'سياسة الإصدار غير معروفة');
  if (typeof installationId !== 'string' || !ID_RE.test(installationId)) throw err('INSTALLATION_ID_INVALID', 'معرّف التثبيت المحلي غير صالح');
  if (!parseVersion(appVersion)) throw err('INVALID_PAYLOAD', 'appVersion غير صالح');
  const now = Number(ctx.nowMs);
  if (!Number.isFinite(now) || now <= 0) throw err('CLOCK_INVALID', 'الساعة غير صالحة');

  const o = parseLicenseFile(text);
  if (!Array.isArray(keys) || keys.length === 0) throw err('LICENSE_KEYS_UNAVAILABLE', 'لا توجد مفاتيح عامة للتحقق — يُرفض كل ترخيص');
  if (!S.verifyOwnerSignature(o.record, o.recordSig, keys)) throw err('LICENSE_SIGNATURE_INVALID', 'توقيع الترخيص غير صالح (معدَّل أو مزوَّر أو بمفتاح غير معتمد)');

  const record = R.parse(o.record); // RECORD_INVALID / RECORD_SCHEMA_UNSUPPORTED
  if (R.serialize(record) !== o.record) throw err('LICENSE_FILE_INVALID', 'نص السجل غير قانوني');
  P.verifyPeriod(record); // PERIOD_TAMPERED
  if (record.status !== R.STATUS.ACTIVE) throw err('LICENSE_NOT_ACTIVE', 'حالة الترخيص ليست فعّالة');
  if (record.installationId !== installationId) throw err('LICENSE_INSTALLATION_MISMATCH', 'الترخيص صادر لتثبيت آخر ولا يصلح لهذا الجهاز');
  // 3.6.7: الصيغة المفردة x.y.z تبقى بسياسة versionPolicy؛ القوائم والنطاقات عبر allows
  const single = parseVersion(record.allowedVersion);
  const cmp = single ? compareVersions(appVersion, record.allowedVersion) : (allows(record.allowedVersion, appVersion) ? 0 : 1);
  if ((!single && cmp !== 0) || (policy === POLICY.MAX && cmp > 0) || (policy === POLICY.EXACT && cmp !== 0)) throw err('LICENSE_VERSION_NOT_ALLOWED', `إصدار البرنامج ${appVersion} غير مشمول بالترخيص (المسموح ${record.allowedVersion})`);
  const last = ctx.lastTrustedMs;
  if (last !== undefined && last !== null && Number.isFinite(Number(last)) && now < Number(last) - TOLERANCE) throw err('LICENSE_CLOCK_ROLLBACK', 'ساعة الجهاز أقدم من آخر وقت موثوق — اضبط التاريخ والوقت');
  if (now < Date.parse(record.validFrom) - ISSUE_SKEW_MS) throw err('LICENSE_NOT_YET_VALID', 'الترخيص لم تبدأ صلاحيته بعد (راجع تاريخ الجهاز)');
  const ev = P.evaluatePeriod(record, now);
  if (ev.state !== P.STATE.ACTIVE) throw err('LICENSE_EXPIRED', 'الترخيص منتهي');
  return Object.freeze({ record, kid: o.kid, text, remainingDays: ev.remainingDays, validUntil: record.validUntil });
}

// نسخة لا ترمي: للواجهة والسجلات.
function checkLicenseFile(text, ctx) {
  try { return Object.freeze({ ok: true, ...verifyLicenseFile(text, ctx) }); } catch (e) {
    if (e instanceof ScdError) return Object.freeze({ ok: false, code: e.code, message: e.message });
    return Object.freeze({ ok: false, code: 'INTERNAL', message: 'خطأ داخلي أثناء التحقق' });
  }
}

module.exports = { FILE_KIND, FILE_V, FILE_FIELDS, MAX_FILE_BYTES, ISSUE_SKEW_MS, POLICY, parseVersion, compareVersions, parseLicenseFile, verifyLicenseFile, checkLicenseFile };
