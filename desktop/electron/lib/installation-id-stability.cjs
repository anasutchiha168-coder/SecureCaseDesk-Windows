'use strict';
// 3.7.3.2.4.3 — التحقق من ثبات معرّف التثبيت.
// - «المعرّف المعتمد» يُحفظ مرة واحدة في ملف مختوم install.approved (بجانب install.anchor) عند أول تحقق ناجح.
// - كل تشغيل بعدها يقارن المعرّف المسترجع (نتيجة 4.2) بالمعتمد: STABLE | MISMATCH | REFERENCE_MISMATCH | PIN_INVALID | UNVERIFIED.
// - لا يولّد معرّفاً ولا يكتب install.anchor: فشل القراءة/التحقق = UNVERIFIED بلا أي كتابة.
// - لا يستبدل المعتمد بصمت: replaceApproved ترفض افتراضياً (ADMIN_APPROVAL_REQUIRED) ولا تنفّذ إلا إذا أرجعت authorize(...) القيمة true.
// - كل اختلاف يُسجَّل (logger و onEvent) والمعرّف مقنّع في السجل (لا يظهر كاملاً).
// حد معلن: من يحذف ملفي install.approved والمراسي كلها معاً يعود كتثبيت جديد؛ مسار الاسترداد الإداري = 3.7.3.2.4.4.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const { isValidInstallationId } = require('./installation-id.cjs');
const { readVerifiedInstallationId } = require('./installation-id-verifier.cjs');

const PIN_FILE = 'install.approved';
const PIN_SCHEMA = 1;
const SALT = 'SCD-INSTALL-PIN-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const mask = (id) => (typeof id === 'string' && id.length >= 9 ? id.slice(0, 9) + '…' : '؟');
const pinTag = (guid, id, at) => crypto.createHmac('sha256', crypto.createHash('sha256').update(SALT + '|' + guid, 'utf8').digest()).update(`${id}|${at}`, 'utf8').digest('hex');
const encodePin = (guid, id, at) => JSON.stringify({ v: PIN_SCHEMA, id, at, tag: pinTag(guid, id, at) });

function parsePin(text, guid) {
  let o; try { o = JSON.parse(text); } catch { return { ok: false, reason: 'format' }; }
  if (!o || typeof o !== 'object' || o.v !== PIN_SCHEMA || !isValidInstallationId(o.id) || typeof o.at !== 'string'
    || !Number.isFinite(Date.parse(o.at)) || typeof o.tag !== 'string' || !HEX64.test(o.tag)) return { ok: false, reason: 'format' };
  if (!crypto.timingSafeEqual(Buffer.from(pinTag(guid, o.id, o.at), 'hex'), Buffer.from(o.tag, 'hex'))) return { ok: false, reason: 'tag' };
  return { ok: true, pin: { id: o.id, at: o.at } };
}

function createStabilityGuard(opts = {}) {
  const { dir, getMachineGuid, protector, logger, onEvent } = opts;
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof dir !== 'string' || !dir) throw new ScdError('INVALID_PAYLOAD', 'dir مطلوب');
  if (typeof getMachineGuid !== 'function') throw new ScdError('INVALID_PAYLOAD', 'getMachineGuid مطلوب');
  const file = path.join(dir, PIN_FILE);
  const iso = () => new Date(Number(now())).toISOString();

  function emit(level, kind, data = {}) {
    const ev = { kind, at: iso(), ...data };
    try { logger && logger[level] && logger[level](`installation-id: ${kind} ${JSON.stringify(data)}`); } catch { /* لا يكسر التدفق */ }
    try { onEvent && onEvent(ev); } catch { /* لا يكسر التدفق */ }
    return ev;
  }
  const guidOrNull = () => { try { const g = getMachineGuid(); return typeof g === 'string' && g.length >= 8 ? g : null; } catch { return null; } };

  function readPin(guid) {
    let raw;
    try { raw = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return { state: 'absent' };
      return { state: 'invalid', reason: 'unreadable' };
    }
    const p = parsePin(raw, guid);
    return p.ok ? { state: 'valid', pin: p.pin } : { state: 'invalid', reason: p.reason };
  }
  function writePin(guid, id) { // ذرّي: المؤقت ثم إعادة التسمية؛ الفشل لا يمس الملف السابق
    fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    try { fsImpl.writeFileSync(tmp, encodePin(guid, id, iso()), 'utf8'); fsImpl.renameSync(tmp, file); }
    catch (e) { try { fsImpl.unlinkSync(tmp); } catch { /* لا يوجد */ } throw e; }
  }

  // verified = نتيجة readVerifiedInstallationId (4.2). extra.references: [{ name, id }] مصادر أخرى معتمدة (مثل سجل الترخيص)؛ id فارغ يُتجاهل.
  function check(verified, extra = {}) {
    if (!verified || typeof verified.ok !== 'boolean') throw new ScdError('INVALID_PAYLOAD', 'نتيجة التحقق (4.2) مطلوبة');
    if (!verified.ok) { // لا نلمس شيئاً: لا معرّف جديد ولا ملف معتمد
      emit('warn', 'ID_UNVERIFIED', { reason: verified.reason });
      return { status: 'UNVERIFIED', stable: false, reason: verified.reason, code: verified.code };
    }
    const guid = guidOrNull();
    if (!guid) { emit('warn', 'ID_UNVERIFIED', { reason: 'machine_id_unavailable' }); return { status: 'UNVERIFIED', stable: false, reason: 'machine_id_unavailable', code: 'MACHINE_ID_UNAVAILABLE' }; }
    const cur = verified.installationId;
    const pin = readPin(guid);
    if (pin.state === 'invalid') { // ملف معتمد تالف: لا نستبدله ولا نعتبره ثابتاً
      emit('error', 'PIN_INVALID', { reason: pin.reason, current: mask(cur) });
      return { status: 'PIN_INVALID', stable: false, reason: pin.reason, code: 'INSTALLATION_ID_APPROVAL_INVALID' };
    }
    if (pin.state === 'absent') { // أول تحقق ناجح = اعتماد المعرّف الحالي كمرجع
      try { writePin(guid, cur); emit('info', 'BASELINE_APPROVED', { current: mask(cur) }); return { status: 'APPROVED_FIRST', stable: true, installationId: cur, pinSaved: true }; }
      catch { emit('warn', 'BASELINE_UNSAVED', { current: mask(cur) }); return { status: 'BASELINE_UNSAVED', stable: true, installationId: cur, pinSaved: false }; }
    }
    if (pin.pin.id !== cur) {
      emit('error', 'ID_MISMATCH', { approved: mask(pin.pin.id), current: mask(cur) });
      return { status: 'MISMATCH', stable: false, code: 'INSTALLATION_ID_CHANGED' };
    }
    const refs = Array.isArray(extra.references) ? extra.references : [];
    const bad = refs.filter((r) => r && r.id !== null && r.id !== undefined && r.id !== cur);
    if (bad.length) {
      for (const r of bad) emit('error', 'REFERENCE_MISMATCH', { source: String(r.name || '?'), approved: mask(cur), reference: mask(r.id) });
      return { status: 'REFERENCE_MISMATCH', stable: false, sources: bad.map((r) => String(r.name || '?')), code: 'INSTALLATION_ID_REFERENCE_MISMATCH' };
    }
    return { status: 'STABLE', stable: true, installationId: cur };
  }

  // قراءة (4.1) + فك حماية وتحقق (4.2) + مقارنة الثبات
  const checkFile = (extra) => check(readVerifiedInstallationId({ programDataDir: dir, fsImpl, protector, getMachineGuid }), extra);

  // استبدال المعتمد: مرفوض افتراضياً. لا يُنفَّذ إلا إذا أرجعت authorize(ctx) القيمة true حرفياً (إجراء إداري معتمد يوفره 3.7.3.2.4.4).
  function replaceApproved(newId, { authorize, reason } = {}) {
    if (!isValidInstallationId(newId)) { emit('error', 'REPLACE_REFUSED', { why: 'invalid_id' }); return { ok: false, code: 'INSTALLATION_ID_INVALID' }; }
    let allowed = false;
    try { allowed = typeof authorize === 'function' && authorize({ newId: mask(newId), reason: String(reason || '') }) === true; } catch { allowed = false; }
    if (!allowed) { emit('error', 'REPLACE_REFUSED', { why: 'admin_approval_required', requested: mask(newId) }); return { ok: false, code: 'ADMIN_APPROVAL_REQUIRED' }; }
    const guid = guidOrNull();
    if (!guid) { emit('error', 'REPLACE_REFUSED', { why: 'machine_id_unavailable' }); return { ok: false, code: 'MACHINE_ID_UNAVAILABLE' }; }
    try {
      if (fsImpl.existsSync(file)) fsImpl.copyFileSync(file, `${file}.prev-${Number(now())}`); // نسخة من المعتمد السابق قبل أي تغيير
      writePin(guid, newId);
    } catch { emit('error', 'REPLACE_FAILED', { requested: mask(newId) }); return { ok: false, code: 'REPLACE_FAILED' }; }
    emit('warn', 'ID_REPLACED_BY_ADMIN', { requested: mask(newId), reason: String(reason || '') });
    return { ok: true, installationId: newId };
  }

  return { check, checkFile, replaceApproved, file };
}

module.exports = { createStabilityGuard, PIN_FILE, mask };
