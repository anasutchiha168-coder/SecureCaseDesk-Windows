'use strict';
// الجزء 3.6.1 — استقبال ملف ترخيص جديد (اختيار + قراءة + فحص البنية فقط).
// قواعد ثابتة:
//   1) هذه الوحدة لا تعتمد على الخزنة ولا البوابة ولا التفعيل: لا تستطيع تعديل الترخيص الحالي حتى لو أرادت.
//   2) لا تفسّر سجل الترخيص ولا تعرض محتواه: التوقيع لم يُتحقَّق منه بعد (3.6.2). تُعرض فقط بيانات الملف نفسه.
//   3) الصيغة الموحدة: ملف JSON بامتداد .scdlic.json بالبنية v1 (SCD-LICENSE) التي تُصدرها أداة المالك.
//   4) النص الخام يبقى في ذاكرة العملية الرئيسية فقط (pending)؛ لا يصل للواجهة ولا يُكتب على القرص.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ScdError } = require('./errors.cjs');
const { parseLicenseFile, MAX_FILE_BYTES } = require('./license-verifier.cjs');

const LICENSE_EXT = '.scdlic.json';
const err = (code, msg) => new ScdError(code, msg);

function hasLicenseExtension(p) {
  if (typeof p !== 'string') return false;
  const base = path.basename(p).toLowerCase();
  return base.endsWith(LICENSE_EXT) && base.length > LICENSE_EXT.length;
}

// يقرأ الملف ويفحص: المسار، الامتداد، النوع (ملف عادي لا رابط رمزي)، الحجم، الترميز، البنية. لا يكتب شيئاً.
function readLicenseFile(filePath, fsImpl = fs) {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\u0000') || !path.isAbsolute(filePath)) {
    throw err('RENEWAL_FILE_INVALID', 'مسار ملف الترخيص غير صالح');
  }
  if (!hasLicenseExtension(filePath)) throw err('RENEWAL_FILE_EXTENSION', `امتداد الملف غير مدعوم؛ المطلوب ملف ترخيص بامتداد ${LICENSE_EXT}`);
  let st;
  try { st = fsImpl.lstatSync(filePath); } catch { throw err('RENEWAL_FILE_UNREADABLE', 'تعذّرت قراءة ملف الترخيص'); }
  if (st.isSymbolicLink() || !st.isFile()) throw err('RENEWAL_FILE_INVALID', 'المسار المختار ليس ملفاً عادياً');
  if (st.size === 0 || st.size > MAX_FILE_BYTES) throw err('RENEWAL_FILE_SIZE', 'حجم ملف الترخيص خارج الحد المسموح');
  let buf;
  try { buf = fsImpl.readFileSync(filePath); } catch { throw err('RENEWAL_FILE_UNREADABLE', 'تعذّرت قراءة ملف الترخيص'); }
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_FILE_BYTES) throw err('RENEWAL_FILE_SIZE', 'حجم ملف الترخيص خارج الحد المسموح');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { throw err('LICENSE_FILE_INVALID', 'ترميز الملف ليس UTF-8 صالحاً'); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = parseLicenseFile(text); // LICENSE_FILE_INVALID عند أي خلل في البنية (لا توقيع هنا)
  return {
    text,
    summary: Object.freeze({
      fileName: path.basename(filePath), sizeBytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      kid: parsed.kid, structureOk: true, verified: false,
    }),
  };
}

function createLicenseImporter(opts = {}) {
  const { logger, fsImpl = fs } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  let pending = null;
  let verified = null; // 3.6.2: نتيجة التحقق من الملف المعلّق (ذاكرة فقط)

  // اختيار جديد يستبدل السابق؛ والاختيار الفاشل لا يترك شيئاً معلّقاً.
  function select(filePath) {
    pending = null; verified = null;
    let r;
    try { r = readLicenseFile(filePath, fsImpl); } catch (e) {
      log('warn', 'license-import: رُفض الملف (' + (e && e.code ? e.code : 'INTERNAL') + ')');
      throw e;
    }
    pending = Object.freeze({ text: r.text, summary: r.summary, selectedAt: Number(now()) });
    log('info', 'license-import: اختيار ملف ترخيص (بنية سليمة، لم يُتحقق من التوقيع بعد)');
    return r.summary;
  }
  return {
    select,
    clear() { pending = null; verified = null; },
    // 3.6.2: يُستدعى فقط بعد نجاح verifyLicenseFile على نص الملف المعلّق نفسه. لا يطبّق شيئاً.
    markVerified(info) {
      if (!pending) return false;
      verified = Object.freeze({ sha256: pending.summary.sha256, licenseId: info.licenseId, validUntil: info.validUntil, verifiedAt: Number(now()) });
      return true;
    },
    getVerified: () => verified,
    hasPending: () => pending !== null,
    getPending: () => pending, // للعملية الرئيسية فقط (3.6.2)؛ لا تُمرَّر للواجهة
  };
}

module.exports = { LICENSE_EXT, hasLicenseExtension, readLicenseFile, createLicenseImporter };
