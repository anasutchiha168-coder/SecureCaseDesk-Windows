'use strict';
// الجزء 3.4 — منطق إصدار التراخيص (أداة المالك فقط). لا يُحمَّل من البرنامج ولا يدخل EXE (files في electron-builder = electron/** فقط).
// صيغة ملف الترخيص v1 (يقرؤها محقِّق 3.5 لاحقاً):
//   { v:1, kind:"SCD-LICENSE", kid, record, recordSig }
//   record    = النص القانوني لسجل 3.2.3 (serialize) — هو بالضبط ما يُوقَّع، فلا غموض في ترتيب الحقول أو الفراغات.
//   recordSig = توقيع Ed25519 للمالك على record (نفس نطاق توقيع 3.2.5 « SCD-LICENSE-OWNER-v1 ») ← يصلح كما هو ownerSig في الخزنة.
//   kid       = تلميح غير موقَّع لاسم المفتاح العام؛ المحقِّق يجرّب كل المفاتيح العامة ولا يثق به.
// القواعد:
//   1) المفتاح الخاص يُمرَّر نصاً من الأداة فقط، لا يُكتب في ملف الترخيص ولا السجل ولا أي مكان في المشروع.
//   2) لا يُصدَر ترخيص بمفتاح لا يقابله مفتاح عام في owner-public-keys.json (وإلا لرفضه البرنامج).
//   3) الفترة بمعادلة 3.2.4 الوحيدة: validFrom = issuedAt، validUntil = validFrom + days × 24h (verifyPeriod يمرّ بنجاح).
//   4) كل ترخيص يحمل licenseId فريداً؛ دفتر الإصدار (JSONL) خارج المشروع يمنع التكرار ويحفظ تاريخ التجديدات.
//   5) الحالة عند الإصدار ACTIVE دائماً؛ الإيقاف/الإلغاء ليسا من مهام هذا الجزء.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('../../electron/lib/errors.cjs');
const S = require('../../electron/lib/license-owner-signature.cjs');
const R = require('../../electron/lib/license-record.cjs');
const P = require('../../electron/lib/license-period.cjs');
const { ID_RE } = require('../../electron/lib/installation-id.cjs');

const { isSpec } = require('../../electron/lib/license-versions.cjs');
const ISSUER_NAME = 'Anas oblai';
const FILE_KIND = 'SCD-LICENSE';
const FILE_V = 1;
const DEFAULT_DAYS = P.TRIAL_DAYS;
const MAX_FILE_BYTES = 16 * 1024;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const LICENSE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const FILE_FIELDS = Object.freeze(['v', 'kind', 'kid', 'record', 'recordSig']);

const err = (code, msg) => new ScdError(code, msg);
const cleanName = (s) => (typeof s === 'string' ? s.normalize('NFC').trim().replace(/\s+/g, ' ') : s);
const sha256hex = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

// معرّف ترخيص فريد: SCD-YYYYMMDD-XXXXXXXX (8 خانات عشرية ست عشرية عشوائية). التفرّد النهائي يضمنه الدفتر.
function newLicenseId(nowMs = Date.now(), randomBytes = crypto.randomBytes) {
  const d = new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, '');
  return `SCD-${d}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

// يستخرج المفتاح العام من الخاص ويطابقه بالمفاتيح العامة المعتمدة. يرجع kid أو يرمي.
function resolveKid(privateKeyPem, keys) {
  let priv;
  try { priv = crypto.createPrivateKey(privateKeyPem); } catch { throw err('ISSUER_KEY_INVALID', 'ملف المفتاح الخاص غير صالح'); }
  if (priv.asymmetricKeyType !== 'ed25519') throw err('ISSUER_KEY_INVALID', 'يجب أن يكون المفتاح الخاص Ed25519');
  const mine = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  for (const k of Array.isArray(keys) ? keys : []) {
    try {
      const pub = crypto.createPublicKey(k.publicKeyPem).export({ type: 'spki', format: 'der' });
      if (pub.length === mine.length && crypto.timingSafeEqual(pub, mine)) return k.kid;
    } catch { /* مفتاح عام تالف: يُتجاهل */ }
  }
  throw err('ISSUER_KEY_UNKNOWN', 'المفتاح الخاص لا يقابله أي مفتاح عام في owner-public-keys.json — البرنامج سيرفض أي ترخيص يوقّعه');
}

// يصدر ملف ترخيص موقَّعاً. لا يكتب شيئاً على القرص.
function issueLicense(opts = {}) {
  const { privateKeyPem, keys, installationId } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof installationId !== 'string' || !ID_RE.test(installationId)) throw err('ISSUE_INPUT_INVALID', 'معرّف التثبيت غير صالح (المتوقع scd1- + 32 خانة ست عشرية)');
  const days = opts.days === undefined ? DEFAULT_DAYS : opts.days;
  if (!Number.isInteger(days) || days < 1 || days > R.MAX_DAYS) throw err('ISSUE_INPUT_INVALID', `مدة الترخيص يجب أن تكون عدداً صحيحاً بين 1 و ${R.MAX_DAYS}`);
  if (typeof opts.version !== 'string' || !isSpec(opts.version)) throw err('ISSUE_INPUT_INVALID', 'الإصدارات المسموحة غير صالحة: x.y.z أو =x.y.z,=x.y.z أو x.y.z-x.y.z');
  const ownerName = cleanName(opts.ownerName === undefined ? ISSUER_NAME : opts.ownerName);
  if (typeof ownerName !== 'string' || ownerName.length < 1 || ownerName.length > 200 || CONTROL_RE.test(ownerName)) throw err('ISSUE_INPUT_INVALID', 'اسم مالك الترخيص غير صالح');
  const licenseId = opts.licenseId === undefined ? newLicenseId(now()) : opts.licenseId;
  if (typeof licenseId !== 'string' || !LICENSE_ID_RE.test(licenseId)) throw err('ISSUE_INPUT_INVALID', 'معرّف الترخيص غير صالح');
  // 3.6.3: تاريخ بداية الصلاحية صراحةً (validFrom) أو مرادفه issuedAt؛ لا يجوز تحديدهما بقيمتين مختلفتين.
  if (opts.validFrom !== undefined && opts.issuedAt !== undefined && opts.validFrom !== opts.issuedAt) throw err('ISSUE_INPUT_INVALID', 'حدّد تاريخ البداية مرة واحدة (validFrom أو issuedAt) وليس بقيمتين مختلفتين');
  const startArg = opts.validFrom !== undefined ? opts.validFrom : opts.issuedAt;
  const issuedAt = startArg === undefined ? new Date(Number(now())).toISOString() : startArg;

  const kid = resolveKid(privateKeyPem, keys);
  let record; let recordText;
  try {
    const p = P.computePeriod(issuedAt, days);
    record = R.createRecord({
      installationId, licenseId, ownerName, activatedAt: issuedAt,
      validFrom: p.validFrom, validUntil: p.validUntil, durationDays: p.durationDays,
      status: R.STATUS.ACTIVE, allowedVersion: opts.version,
    });
    recordText = R.serialize(record);
  } catch (e) { throw err('ISSUE_INPUT_INVALID', 'بيانات الترخيص غير صالحة: ' + (e && e.message ? e.message : String(e))); }
  const recordSig = S.signPlaintext(recordText, privateKeyPem);
  if (!S.verifyOwnerSignature(recordText, recordSig, keys)) throw err('ISSUER_SELFCHECK_FAILED', 'فشل التحقق الذاتي من التوقيع بعد الإصدار');
  const file = { v: FILE_V, kind: FILE_KIND, kid, record: recordText, recordSig };
  const text = JSON.stringify(file, null, 2) + '\n';
  return Object.freeze({ file, text, record, kid, fileSha256: sha256hex(text) });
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

// فحص من جهة المالك (سلامة ما أصدره): بنية + توقيع + سجل + اتساق الفترة. التحقق داخل البرنامج (3.5) جزء مستقل لاحق.
function checkLicenseFile(text, keys) {
  const o = parseLicenseFile(text);
  if (!S.verifyOwnerSignature(o.record, o.recordSig, keys)) throw err('LICENSE_SIGNATURE_INVALID', 'توقيع الترخيص غير صالح (ترخيص معدَّل أو مزوَّر أو بمفتاح غير معتمد)');
  const record = R.parse(o.record);
  P.verifyPeriod(record);
  if (R.serialize(record) !== o.record) throw err('LICENSE_FILE_INVALID', 'نص السجل غير قانوني');
  return Object.freeze({ record, kid: o.kid });
}

// ── دفتر الإصدار (JSONL، يُحفظ خارج المشروع، للإلحاق فقط) ──
function openRegistry(file, fsImpl = fs) {
  const read = () => {
    let t;
    try { t = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw err('REGISTRY_UNREADABLE', 'تعذّرت قراءة دفتر الإصدار');
    }
    const out = [];
    for (const line of t.split('\n')) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { throw err('REGISTRY_CORRUPT', 'دفتر الإصدار فيه سطر تالف — لن يُكمَل الإصدار قبل إصلاحه'); }
      if (!e || e.v !== 1 || typeof e.licenseId !== 'string' || typeof e.installationId !== 'string') throw err('REGISTRY_CORRUPT', 'دفتر الإصدار فيه سجل غير صالح');
      out.push(e);
    }
    return out;
  };
  const has = (licenseId) => read().some((e) => e.licenseId === licenseId);
  const forInstallation = (id) => read().filter((e) => e.installationId === id);
  const append = (entry) => {
    if (read().some((e) => e.licenseId === entry.licenseId)) throw err('ISSUER_LICENSE_ID_DUP', `معرّف الترخيص مستخدم من قبل: ${entry.licenseId}`);
    fsImpl.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fsImpl.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
  };
  return { read, has, forInstallation, append };
}

function registryEntry(issued, customer, now = Date.now) {
  const r = issued.record;
  return {
    v: 1, licenseId: r.licenseId, installationId: r.installationId, customer: customer || null, ownerName: r.ownerName,
    issuedAt: r.activatedAt, validUntil: r.validUntil, durationDays: r.durationDays, allowedVersion: r.allowedVersion,
    kid: issued.kid, fileSha256: issued.fileSha256, loggedAt: new Date(Number(now())).toISOString(),
  };
}

function cleanCustomer(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = cleanName(v);
  if (typeof s !== 'string' || s.length > 200 || CONTROL_RE.test(s)) throw err('ISSUE_INPUT_INVALID', 'وصف العميل غير صالح');
  return s;
}

module.exports = {
  ISSUER_NAME, FILE_KIND, FILE_V, DEFAULT_DAYS, FILE_FIELDS,
  newLicenseId, resolveKid, issueLicense, parseLicenseFile, checkLicenseFile, openRegistry, registryEntry, cleanCustomer,
};
