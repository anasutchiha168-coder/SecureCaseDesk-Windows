'use strict';
// 3.7.3.2.4.2 — فك حماية معرّف التثبيت والتحقق من سلامته (قراءة فقط).
// - يفك DPAPI عبر protector (dpapiProtector من installation-id.cjs) ثم يتحقق: صيغة السجل + المعرّف + ختم HMAC + بصمة الجهاز.
// - لا يكتب ولا يولّد ولا يرمّم ولا يختار معرّفاً بديلاً: عند أي فشل يرجع { ok:false, reason, code } فقط.
// - لا يرمي على بيانات تالفة؛ يرمي فقط على استدعاء خاطئ (وسائط غير صالحة).
// تنبيه: SALT وطريقة الختم نسخة مطابقة لما في installation-id.cjs (غير مُصدَّرة هناك)؛ الاختبارات تضمن بقاءهما متطابقتين.
const crypto = require('node:crypto');
const { ScdError } = require('./errors.cjs');
const { isValidInstallationId, SCHEMA } = require('./installation-id.cjs');
const { readInstallationId, PROTECTED_PREFIX } = require('./installation-id-reader.cjs');

const SALT = 'SCD-INSTALL-ANCHOR-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const sealKey = (guid) => crypto.createHash('sha256').update(SALT + '|' + guid, 'utf8').digest();
const tagOf = (guid, id, mh, ts) => crypto.createHmac('sha256', sealKey(guid)).update(`${id}|${mh}|${ts}`, 'utf8').digest('hex');

const FAILS = {
  absent:               ['INSTALLATION_ID_MISSING', 'ملف معرّف التثبيت غير موجود'],
  empty:                ['INSTALLATION_ID_TAMPERED', 'ملف معرّف التثبيت فارغ'],
  unreadable:           ['INSTALLATION_ID_UNREADABLE', 'تعذّرت قراءة ملف معرّف التثبيت'],
  protector_unavailable:['INSTALLATION_ID_PROTECTOR_UNAVAILABLE', 'أداة فك الحماية غير متاحة'],
  unprotect_failed:     ['INSTALLATION_ID_UNPROTECT_FAILED', 'تعذّر فك حماية معرّف التثبيت'],
  format:               ['INSTALLATION_ID_TAMPERED', 'بيانات معرّف التثبيت تالفة أو غير مطابقة للصيغة'],
  tag:                  ['INSTALLATION_ID_TAMPERED', 'بيانات معرّف التثبيت معدَّلة (فشل ختم التحقق)'],
  machine:              ['INSTALLATION_ID_MACHINE_MISMATCH', 'بيانات التثبيت تخص جهازاً آخر'],
  machine_id_unavailable:['MACHINE_ID_UNAVAILABLE', 'تعذّر تحديد بصمة الجهاز'],
};
const fail = (reason, extra = {}) => ({ ok: false, reason, code: FAILS[reason][0], message: FAILS[reason][1], ...extra });

// فك الحماية: نتيجة قراءة 4.1 → نص السجل. { ok, text, wasProtected } | { ok:false, reason }
function unprotectInstallationIdText(readResult, protector) {
  if (!readResult || typeof readResult.status !== 'string') throw new ScdError('INVALID_PAYLOAD', 'نتيجة القراءة مطلوبة');
  if (readResult.status === 'ABSENT') return fail('absent');
  if (readResult.status === 'EMPTY') return fail('empty');
  if (readResult.status !== 'FOUND' || typeof readResult.raw !== 'string') return fail('unreadable', { detail: readResult.code });
  const raw = readResult.raw;
  if (!raw.startsWith(PROTECTED_PREFIX)) return { ok: true, text: raw, wasProtected: false }; // ملف قديم غير محمي
  if (!protector || typeof protector.unprotect !== 'function') return fail('protector_unavailable');
  try {
    const text = protector.unprotect(raw.slice(PROTECTED_PREFIX.length));
    if (typeof text !== 'string' || text === '') return fail('unprotect_failed');
    return { ok: true, text, wasProtected: true };
  } catch { return fail('unprotect_failed'); }
}

// التحقق: نص السجل + بصمة الجهاز الخام. { ok, record:{ installationId, createdAt, machineHash } } | { ok:false, reason }
function verifyInstallationIdRecord(text, guid) {
  if (typeof guid !== 'string' || guid.length < 8) return fail('machine_id_unavailable');
  const mh = sha256('SCD-MACHINE|' + guid.toLowerCase());
  let o;
  try { o = JSON.parse(text); } catch { return fail('format'); }
  if (!o || typeof o !== 'object' || o.v !== SCHEMA || !isValidInstallationId(o.id)
    || typeof o.mh !== 'string' || !HEX64.test(o.mh)
    || typeof o.ts !== 'string' || !Number.isFinite(Date.parse(o.ts))
    || typeof o.tag !== 'string' || !HEX64.test(o.tag)) return fail('format');
  const good = Buffer.from(tagOf(guid, o.id, o.mh, o.ts), 'hex');
  if (!crypto.timingSafeEqual(good, Buffer.from(o.tag, 'hex'))) return fail(o.mh !== mh ? 'machine' : 'tag');
  if (o.mh !== mh) return fail('machine');
  return { ok: true, record: { installationId: o.id, createdAt: o.ts, machineHash: o.mh } };
}

// نتيجة قراءة 4.1 → فك الحماية → التحقق
function verifyInstallationIdFile(readResult, { protector, getMachineGuid } = {}) {
  if (typeof getMachineGuid !== 'function') throw new ScdError('INVALID_PAYLOAD', 'getMachineGuid مطلوب');
  const u = unprotectInstallationIdText(readResult, protector);
  if (!u.ok) return u;
  let guid; try { guid = getMachineGuid(); } catch { guid = null; }
  const v = verifyInstallationIdRecord(u.text, guid);
  return v.ok ? { ok: true, ...v.record, wasProtected: u.wasProtected, file: readResult.file } : v;
}

// الواجهة الكاملة: قراءة (4.1) + فك حماية + تحقق. opts: نفس خيارات readInstallationId + protector + getMachineGuid
function readVerifiedInstallationId(opts = {}) {
  return verifyInstallationIdFile(readInstallationId(opts), opts);
}

module.exports = { unprotectInstallationIdText, verifyInstallationIdRecord, verifyInstallationIdFile, readVerifiedInstallationId, FAILS };
