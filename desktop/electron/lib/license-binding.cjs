'use strict';
// الجزء 3.7.3.4.2 — سجل ربط الترخيص بمعرّف التثبيت (الطبقة 3 في تصميم 3.7.3.4.1).
// يحفظ العلاقة (installationId ↔ licenseId ↔ بصمة السجل ↔ تاريخ التفعيل الأول) في تخزين مستقل ومحمي:
//  - ختم AES-256-GCM بمفتاح HKDF منفصل (SCD-LICENSE-BINDING-v1)، نسختان على الأقل + مراسٍ HMAC.
//  - لا يغيّر صيغة السجل ولا التوقيع الرقمي، ولا يكتب في الخزنة إطلاقاً (قراءة فقط من السجل الممرَّر إليه).
//  - bind() لا يقبل سجلاً لتثبيت آخر (LICENSE_BINDING_MISMATCH)، ولا يغيّر firstActivatedAt أبداً (LICENSE_BINDING_TAMPERED).
//  - فشل الحفظ لا يُتلف النسخ القديمة (كتابة ذرّية)، والنسخة السابقة تُؤرشف ولا تُحذف.
// خارج النطاق (مهام لاحقة): مصفوفة التحقق الكاملة 3.7.3.4.3، منع التفعيل عند ORPHAN 3.7.3.4.4، إعادة الربط الإداري 3.7.3.4.5.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const rec = require('./license-record.cjs');
const { ID_RE } = require('./installation-id.cjs');

const VERSION = 1;
const SCHEMA = 1;
const SALT = 'SCD-LICENSE-BINDING-v1';
const MAX_FILE = 8 * 1024;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const LICENSE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FIELDS = Object.freeze(['schema', 'installationId', 'licenseId', 'recordSha256', 'firstActivatedAt', 'bindRev', 'boundAt']);
const BIND_FILE = 'license.bind';
const MARK_FILE = 'bind.mark';
const SECURE_BIND_KEY = 'scd_license_bind';
const REG_BIND_VALUE = 'LicenseBind';

const err = (code, msg) => new ScdError(code, msg);
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const isIso = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;

function validateBinding(o) {
  const bad = (f, why) => err('LICENSE_BINDING_INVALID', `سجل الربط غير صالح: ${f} — ${why}`);
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('السجل', 'ليس كائناً');
  if (o.schema !== SCHEMA) throw bad('schema', 'إصدار غير مدعوم');
  for (const k of Object.keys(o)) if (!FIELDS.includes(k)) throw bad(k, 'حقل غير معروف');
  for (const k of FIELDS) if (!(k in o)) throw bad(k, 'حقل مفقود');
  if (typeof o.installationId !== 'string' || !ID_RE.test(o.installationId)) throw bad('installationId', 'صيغة غير صحيحة');
  if (typeof o.licenseId !== 'string' || !LICENSE_ID_RE.test(o.licenseId)) throw bad('licenseId', 'صيغة غير صحيحة');
  if (typeof o.recordSha256 !== 'string' || !HEX64.test(o.recordSha256)) throw bad('recordSha256', 'بصمة غير صالحة');
  if (!isIso(o.firstActivatedAt)) throw bad('firstActivatedAt', 'تاريخ غير صالح');
  if (!isIso(o.boundAt)) throw bad('boundAt', 'تاريخ غير صالح');
  if (!Number.isInteger(o.bindRev) || o.bindRev < 1) throw bad('bindRev', 'رقم مراجعة غير صالح');
  return o;
}
function serializeBinding(b) { validateBinding(b); const o = {}; for (const k of FIELDS) o[k] = b[k]; return JSON.stringify(o); }
function parseBinding(text) {
  let o; try { o = JSON.parse(text); } catch { throw err('LICENSE_BINDING_INVALID', 'سجل الربط: JSON تالف'); }
  return Object.freeze(validateBinding(o));
}

function createBindingStore(opts = {}) {
  const { records, markers, getKeyMaterial, getInstallationId, logger, history } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const fsImpl = opts.fsImpl || fs;
  if (!Array.isArray(records) || records.length === 0) throw err('INVALID_PAYLOAD', 'records مطلوبة');
  if (!Array.isArray(markers) || markers.length === 0) throw err('INVALID_PAYLOAD', 'markers مطلوبة');
  if (typeof getKeyMaterial !== 'function') throw err('INVALID_PAYLOAD', 'getKeyMaterial مطلوب');
  if (typeof getInstallationId !== 'function') throw err('INVALID_PAYLOAD', 'getInstallationId مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const avail = (s) => { try { return s.available(); } catch { return false; } };

  function key() {
    let m; try { m = getKeyMaterial(); } catch { m = null; }
    if (typeof m !== 'string' || m.length < 16) throw err('LICENSE_KEY_UNAVAILABLE', 'تعذّر اشتقاق مفتاح حماية سجل الربط');
    return Buffer.from(crypto.hkdfSync('sha256', m, SALT, 'aes-256-gcm', 32));
  }
  const aad = (rev) => Buffer.from(`SCD-BIND|${VERSION}|${rev}`, 'utf8');
  function seal(plaintext, rev, k) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(aad(rev));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return JSON.stringify({ v: VERSION, rev, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') });
  }
  function unseal(text, k) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_FILE) return { ok: false, reason: 'format' };
    let e; try { e = JSON.parse(text); } catch { return { ok: false, reason: 'format' }; }
    if (!e || e.v !== VERSION || !Number.isInteger(e.rev) || e.rev < 1 || ![e.iv, e.tag, e.ct].every((x) => typeof x === 'string' && B64.test(x))) return { ok: false, reason: 'format' };
    let plaintext;
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(e.iv, 'base64')); d.setAAD(aad(e.rev)); d.setAuthTag(Buffer.from(e.tag, 'base64'));
      plaintext = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
    } catch { return { ok: false, reason: 'auth' }; }
    let binding; try { binding = parseBinding(plaintext); } catch { return { ok: false, reason: 'record' }; }
    if (binding.bindRev !== e.rev) return { ok: false, reason: 'record' };
    return { ok: true, rev: e.rev, plaintext, binding, text, hash: sha256hex(plaintext) };
  }
  const markTag = (k, rev, hash) => crypto.createHmac('sha256', k).update(`bindmark|${rev}|${hash}`, 'utf8').digest('hex');
  const markText = (k, rev, hash) => JSON.stringify({ v: VERSION, rev, rh: hash, tag: markTag(k, rev, hash) });
  function parseMark(text, k) {
    let o; try { o = JSON.parse(text); } catch { return null; }
    if (!o || o.v !== VERSION || !Number.isInteger(o.rev) || o.rev < 1 || typeof o.rh !== 'string' || !HEX64.test(o.rh) || typeof o.tag !== 'string' || !HEX64.test(o.tag)) return null;
    const good = Buffer.from(markTag(k, o.rev, o.rh), 'hex'); const got = Buffer.from(o.tag, 'hex');
    return good.length === got.length && crypto.timingSafeEqual(good, got) ? { rev: o.rev, hash: o.rh } : null;
  }
  const readSlot = (s) => { try { const t = s.read(); return t === null || t === undefined ? { st: 'absent' } : { st: 'present', text: String(t) }; } catch { return { st: 'unreadable' }; } };

  // قراءة وفحص سلامة: { state:'NONE'|'OK'|'RECOVERED', binding, rev } أو يرمي. يرمّم النسخ الناقصة من السليمة.
  function inspect() {
    const k = key();
    const rSlots = records.filter(avail); const mSlots = markers.filter(avail);
    if (rSlots.length === 0 || mSlots.length === 0) throw err('LICENSE_BINDING_UNWRITABLE', 'لا توجد مواضع متاحة لحفظ سجل الربط');
    const rs = rSlots.map((s) => { const r = readSlot(s); return { s, r, u: r.st === 'present' ? unseal(r.text, k) : null }; });
    const ms = mSlots.map((s) => { const r = readSlot(s); return { s, r, m: r.st === 'present' ? parseMark(r.text, k) : null }; });
    const good = rs.filter((x) => x.u && x.u.ok);
    if (good.length === 0) {
      if (rs.some((x) => x.r.st !== 'absent')) { log('error', 'license-binding: tampered/unreadable'); throw err('LICENSE_BINDING_TAMPERED', 'سجل الربط تالف أو معدَّل'); }
      if (ms.some((x) => x.r.st !== 'absent')) { log('error', 'license-binding: deleted but marker remains'); throw err('LICENSE_BINDING_DELETED', 'سجل الربط محذوف'); }
      return Object.freeze({ state: 'NONE', binding: null, rev: 0, repaired: Object.freeze([]) });
    }
    good.sort((a, b) => b.u.rev - a.u.rev);
    const best = good[0].u;
    if (good.some((x) => x.u.rev === best.rev && x.u.hash !== best.hash)) throw err('LICENSE_BINDING_TAMPERED', 'نسخ سجل الربط متعارضة');
    const marks = ms.filter((x) => x.m).map((x) => x.m);
    const top = marks.reduce((a, m) => Math.max(a, m.rev), 0);
    if (top > best.rev) throw err('LICENSE_BINDING_ROLLBACK', 'سجل الربط أقدم من المسجَّل (تراجع)');
    if (marks.some((m) => m.rev === best.rev && m.hash !== best.hash)) throw err('LICENSE_BINDING_TAMPERED', 'سجل الربط لا يطابق المرساة');
    const repaired = [];
    for (const x of rs) {
      if (x.u && x.u.ok && x.u.rev === best.rev) continue;
      try { x.s.write(best.text); repaired.push(x.s.name); } catch { log('warn', `license-binding: تعذّر ترميم ${x.s.name}`); }
    }
    const mt = markText(k, best.rev, best.hash);
    for (const x of ms) {
      if (x.m && x.m.rev === best.rev && x.m.hash === best.hash) continue;
      try { x.s.write(mt); repaired.push(x.s.name); } catch { log('warn', `license-binding: تعذّر ترميم ${x.s.name}`); }
    }
    return Object.freeze({ state: repaired.length ? 'RECOVERED' : 'OK', binding: best.binding, rev: best.rev, repaired: Object.freeze(repaired) });
  }

  // أرشفة النسخة السابقة (لا حذف): ملف لكل مراجعة، فشله لا يوقف الربط.
  function archive(prevText, prevRev) {
    if (!Array.isArray(history)) return;
    for (const dir of history) {
      try {
        fsImpl.mkdirSync(dir, { recursive: true });
        const f = path.join(dir, `rev-${prevRev}.bind`);
        if (!fsImpl.existsSync(f)) fsImpl.writeFileSync(f, prevText, 'utf8');
      } catch { log('warn', 'license-binding: تعذّرت أرشفة النسخة السابقة'); }
    }
  }

  function writeAll(binding, rev) {
    const k = key();
    const plaintext = serializeBinding(binding);
    const text = seal(plaintext, rev, k);
    let n = 0;
    for (const s of records.filter(avail)) { try { s.write(text); n++; } catch { log('warn', `license-binding: تعذّرت الكتابة في ${s.name}`); } }
    if (n === 0) throw err('LICENSE_BINDING_UNWRITABLE', 'تعذّر حفظ سجل الربط'); // لا مرساة قبل نجاح السجل
    const mt = markText(k, rev, sha256hex(plaintext)); let m = 0;
    for (const s of markers.filter(avail)) { try { s.write(mt); m++; } catch { log('warn', `license-binding: تعذّرت كتابة المرساة ${s.name}`); } }
    if (m === 0) throw err('LICENSE_BINDING_UNWRITABLE', 'تعذّر حفظ مرساة سجل الربط');
    return { copies: n, markers: m };
  }

  // يربط سجل ترخيص سليماً بمعرّف هذا التثبيت. record = سجل 3.2.3 (كائن). لا يغيّر السجل ولا الخزنة.
  function bind(record, o = {}) {
    let r;
    try { r = rec.parse(rec.serialize(record)); } catch { throw err('LICENSE_BINDING_INVALID', 'سجل الترخيص المراد ربطه غير صالح'); }
    let id; try { id = getInstallationId(); } catch { id = null; }
    if (typeof id !== 'string' || !ID_RE.test(id)) throw err('INSTALLATION_ID_INVALID', 'معرّف التثبيت الحالي غير صالح');
    if (r.installationId !== id) throw err('LICENSE_BINDING_MISMATCH', 'الترخيص يخص تثبيتاً آخر؛ لا يُربط بهذا التثبيت');
    const cur = inspect();
    const recordSha256 = sha256hex(rec.serialize(r));
    if (cur.binding) {
      const b = cur.binding;
      if (b.installationId !== id) throw err('LICENSE_BINDING_MISMATCH', 'سجل الربط القائم يخص تثبيتاً آخر؛ إعادة الربط بالاسترداد الإداري فقط');
      if (b.firstActivatedAt !== r.activatedAt) throw err('LICENSE_BINDING_TAMPERED', 'تاريخ التفعيل الأول لا يطابق سجل الربط');
      if (b.licenseId === r.licenseId && b.recordSha256 === recordSha256) return Object.freeze({ outcome: 'UNCHANGED', binding: b, rev: cur.rev });
    }
    const rev = cur.rev + 1;
    const next = { schema: SCHEMA, installationId: id, licenseId: r.licenseId, recordSha256, firstActivatedAt: r.activatedAt, bindRev: rev, boundAt: new Date(Number(now())).toISOString() };
    let prevText = null;
    if (cur.binding) { for (const s of records.filter(avail)) { const x = readSlot(s); if (x.st === 'present') { prevText = x.text; break; } } }
    writeAll(next, rev);
    if (prevText) archive(prevText, cur.rev);
    log('info', `license-binding: ${cur.binding ? 'updated' : 'created'} rev ${rev}${o && o.reason ? ` (${o.reason})` : ''}`);
    return Object.freeze({ outcome: cur.binding ? 'UPDATED' : 'CREATED', binding: Object.freeze(next), rev });
  }

  const read = () => inspect().binding;
  // إعادة ربط بحزمة موقَّعة فقط: تؤرشف القديم ثم تكتب ربطاً جديداً
  function reset(record) {
    const r = rec.parse(rec.serialize(record));
    const id = getInstallationId();
    if (r.installationId !== id) throw err('LICENSE_BINDING_MISMATCH', 'الترخيص يخص تثبيتاً آخر');
    const k = key(); let top = 0;
    for (const s of records.filter(avail)) {
      const x = readSlot(s); if (x.st !== 'present') continue;
      const u = unseal(x.text, k); if (u.ok) top = Math.max(top, u.rev);
      for (const d of history || []) { try { fsImpl.mkdirSync(d, { recursive: true }); fsImpl.writeFileSync(path.join(d, 'replaced-' + sha256hex(x.text).slice(0, 16) + '.bind'), x.text, 'utf8'); } catch { log('warn', 'license-binding: تعذّرت الأرشفة'); } }
    }
    for (const s of markers.filter(avail)) { const x = readSlot(s); const m = x.st === 'present' ? parseMark(x.text, k) : null; if (m) top = Math.max(top, m.rev); }
    writeAll({ schema: SCHEMA, installationId: id, licenseId: r.licenseId, recordSha256: sha256hex(rec.serialize(r)), firstActivatedAt: r.activatedAt, bindRev: top + 1, boundAt: new Date(Number(now())).toISOString() }, top + 1);
  }
  return { bind, read, inspect, reset };
}

function createDefaultBindingSlots({ userDataDir, programDataDir, secure, execFileSync, platform = process.platform, fsImpl = fs } = {}) {
  const V = require('./license-vault.cjs');
  if (!userDataDir) throw err('INVALID_PAYLOAD', 'userDataDir مطلوب');
  const dirs = [userDataDir]; if (programDataDir) dirs.unshift(programDataDir);
  const records = dirs.map((d, i) => V.fileSlot(path.join(d, BIND_FILE), i === 0 && programDataDir ? 'bind-programdata' : 'bind-userdata', fsImpl));
  const markers = [V.fileSlot(path.join(programDataDir || userDataDir, MARK_FILE), 'bind-markfile', fsImpl),
    V.secureSlot(secure, SECURE_BIND_KEY, 'bind-secure'), V.registrySlot(execFileSync, REG_BIND_VALUE, 'bind-registry', platform)];
  const history = dirs.map((d) => path.join(d, 'license-binding-history'));
  return { records, markers, history };
}

module.exports = { createBindingStore, createDefaultBindingSlots, validateBinding, serializeBinding, parseBinding, FIELDS, SCHEMA, BIND_FILE, MARK_FILE };
