'use strict';
// الجزء 3.2.2 — معرّف التثبيت الفريد (Installation ID).
// الفكرة: معرّف عشوائي (128 بت) يُحفظ في عدة «مراسٍ» مستقلة (التخزين الآمن DPAPI + ملف خارج مجلد البيانات + مفتاح HKCU).
//  - لا يعتمد على اسم المستخدم إطلاقاً؛ يرتبط ببصمة الجهاز (MachineGuid مُجزَّأ) داخل ختم تحقق (HMAC).
//  - الأقدم يفوز: عند تعارض مراسٍ صالحة يُعتمد الأقدم ويُصلَح الباقي، فلا يمكن «تبديل» المعرّف بتعديل مرساة واحدة.
//  - فقدان مرساة أو أكثر لا يغيّر المعرّف (يُستعاد من الباقي ويُرمَّم الناقص) ← إعادة التثبيت لا تمنح مدة جديدة.
//  - فشل مغلق: مراسٍ موجودة لكنها كلها تالفة/غير مطابقة = رفض (لا نصنع معرّفاً جديداً بصمت).
//  - لا يُنشأ معرّف جديد إلا إذا لم تُوجد أي مرساة إطلاقاً (تثبيت أول فعلي).
// تنبيه صريح: الختم يكشف العبث العرضي ولا يمنع مهاجماً يعرف الشيفرة؛ التوقيع الحقيقي بمفتاح المالك في 3.2.5/3.5.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');

const SCHEMA = 1;
const SALT = 'SCD-INSTALL-ANCHOR-v1';
const ID_RE = /^scd1-[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SECURE_KEY = 'scd_installation_id';
const REG_KEY = 'HKCU\\Software\\SecureCaseDesk';
const REG_VALUE = 'InstallAnchor';

const err = (code, msg) => new ScdError(code, msg);

// 3.7.3.2.2 — توليد معرّف التثبيت والتحقق من صيغته
const isValidInstallationId = (id) => typeof id === 'string' && ID_RE.test(id);

function generateInstallationId(randomBytes = crypto.randomBytes) {
  const bytes = randomBytes(16);
  const id = Buffer.isBuffer(bytes) ? 'scd1-' + bytes.toString('hex') : null;
  if (!isValidInstallationId(id)) throw err('INSTALLATION_ID_GENERATION_FAILED', 'تعذّر توليد معرّف التثبيت');
  return id;
}
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

// ── مراسٍ (كل مرساة: name, available(), read()→نص|null (يرمي إن تعذّرت), write(نص)) ──
function secureAnchor(secure) {
  return {
    name: 'secure',
    available: () => { try { return !!secure && secure.info().available === true; } catch { return false; } },
    read: () => secure.get(SECURE_KEY),
    write: (text) => secure.set(SECURE_KEY, text),
  };
}

// 3.7.3.2.3 — حماية ملف المعرّف: DPAPI على مستوى الجهاز (يقرؤه كل حسابات الجهاز) + صلاحيات NTFS
const PROTECTED_PREFIX = 'dpapi1:';
const winPath = (...p) => path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);

function dpapiProtector(execFileSync) {
  const run = (op, b64) => String(execFileSync(winPath('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" + op + "($b,$null,'LocalMachine')))"],
    { input: b64, encoding: 'utf8', windowsHide: true, timeout: 15000 })).trim();
  return {
    protect: (text) => run('Protect', Buffer.from(text, 'utf8').toString('base64')),
    unprotect: (blob) => Buffer.from(run('Unprotect', blob), 'base64').toString('utf8'),
  };
}

// SYSTEM والمسؤولون: كامل | مالك الملف: تعديل | بقية المستخدمين: قراءة فقط
function restrictFileAcl(execFileSync) {
  return (file) => execFileSync(winPath('icacls.exe'), [file, '/inheritance:r', '/grant:r',
    '*S-1-5-18:F', '*S-1-5-32-544:F', '*S-1-3-4:M', '*S-1-5-32-545:R'], { windowsHide: true, timeout: 15000 });
}

function fileAnchor(dir, fsImpl = fs, { protector, harden, logger } = {}) {
  const file = dir ? path.join(dir, 'install.anchor') : null;
  const write = (text) => {
    let data = text;
    if (protector) {
      const blob = protector.protect(text);
      if (protector.unprotect(blob) !== text) throw err('INSTALLATION_ID_PROTECT_FAILED', 'تعذّر التحقق من حماية المعرّف');
      data = PROTECTED_PREFIX + blob;
    }
    fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    try {
      fsImpl.writeFileSync(tmp, data, 'utf8');
      if (harden) { try { harden(tmp); } catch { try { logger && logger.warn('installation-id: تعذّر ضبط صلاحيات الملف'); } catch { /* سجل فقط */ } } }
      fsImpl.renameSync(tmp, file); // الملف السابق لا يُمسّ إلا بعد اكتمال الجديد
    } catch (e) { try { fsImpl.unlinkSync(tmp); } catch { /* لا يوجد */ } throw e; }
  };
  const read = () => {
    let raw;
    try { raw = fsImpl.readFileSync(file, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
    if (raw.startsWith(PROTECTED_PREFIX)) {
      if (!protector) return raw;
      return protector.unprotect(raw.slice(PROTECTED_PREFIX.length)); // تلف = رمي خطأ (مرساة غير صالحة)
    }
    if (protector) { try { write(raw); } catch { /* ملف قديم: يبقى كما هو ويُعاد المحاولة لاحقاً */ } }
    return raw;
  };
  return { name: 'file', available: () => !!dir, read, write };
}

function registryAnchor(execFileSync, platform = process.platform) {
  return {
    name: 'registry',
    available: () => platform === 'win32' && typeof execFileSync === 'function',
    read: () => {
      try {
        const out = String(execFileSync('reg', ['query', REG_KEY, '/v', REG_VALUE], { encoding: 'utf8', windowsHide: true }));
        const m = /REG_SZ\s+(\S+)/.exec(out);
        return m ? Buffer.from(m[1], 'base64').toString('utf8') : null;
      } catch (e) { if (e && e.status === 1) return null; throw e; } // 1 = المفتاح/القيمة غير موجودة
    },
    write: (text) => {
      execFileSync('reg', ['add', REG_KEY, '/v', REG_VALUE, '/t', 'REG_SZ', '/d', Buffer.from(text, 'utf8').toString('base64'), '/f'], { windowsHide: true });
    },
  };
}

// ── بصمة الجهاز: MachineGuid على Windows (يُحقن للاختبار) ──
function defaultMachineGuid(execFileSync, platform = process.platform) {
  if (platform === 'win32' && typeof execFileSync === 'function') {
    const out = String(execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true }));
    const m = /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(out);
    return m ? m[1] : null;
  }
  try { return fs.readFileSync('/etc/machine-id', 'utf8').trim() || null; } catch { return null; } // للتطوير على Linux فقط
}

// ── ختم السجل ──
const sealKey = (guid) => crypto.createHash('sha256').update(SALT + '|' + guid, 'utf8').digest();
const tagOf = (guid, id, mh, ts) => crypto.createHmac('sha256', sealKey(guid)).update(`${id}|${mh}|${ts}`, 'utf8').digest('hex');
const encode = (guid, id, mh, ts) => JSON.stringify({ v: SCHEMA, id, mh, ts, tag: tagOf(guid, id, mh, ts) });

// يرجع { ok, rec } أو { ok:false, reason: 'format'|'machine'|'tag' }
function parse(text, guid, mh) {
  let o;
  try { o = JSON.parse(text); } catch { return { ok: false, reason: 'format' }; }
  if (!o || o.v !== SCHEMA || !isValidInstallationId(o.id) || typeof o.mh !== 'string' || !HEX64.test(o.mh)
    || typeof o.ts !== 'string' || !Number.isFinite(Date.parse(o.ts)) || typeof o.tag !== 'string' || !HEX64.test(o.tag)) {
    return { ok: false, reason: 'format' };
  }
  const good = Buffer.from(tagOf(guid, o.id, o.mh, o.ts), 'hex');
  if (!crypto.timingSafeEqual(good, Buffer.from(o.tag, 'hex'))) return { ok: false, reason: o.mh !== mh ? 'machine' : 'tag' };
  if (o.mh !== mh) return { ok: false, reason: 'machine' };
  return { ok: true, rec: { id: o.id, ts: o.ts } };
}

const groups = (id) => 'SCD-' + id.slice(5, 21).toUpperCase().match(/.{4}/g).join('-'); // للعرض للمالك فقط

function createInstallationIdentity(opts = {}) {
  const { anchors, getMachineGuid, logger } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const rnd = typeof opts.randomBytes === 'function' ? opts.randomBytes : crypto.randomBytes;
  if (!Array.isArray(anchors) || anchors.length === 0) throw err('INVALID_PAYLOAD', 'anchors مطلوبة');
  if (typeof getMachineGuid !== 'function') throw err('INVALID_PAYLOAD', 'getMachineGuid مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  let cached = null;

  function resolve() {
    if (cached) return cached; // ثبات الهوية داخل العملية
    let guid;
    try { guid = getMachineGuid(); } catch { guid = null; }
    if (typeof guid !== 'string' || guid.length < 8) throw err('MACHINE_ID_UNAVAILABLE', 'تعذّر تحديد بصمة الجهاز');
    const mh = sha256('SCD-MACHINE|' + guid.toLowerCase());

    const active = anchors.filter((a) => { try { return a.available(); } catch { return false; } });
    if (active.length === 0) throw err('INSTALLATION_ID_UNWRITABLE', 'لا توجد أي مرساة متاحة لحفظ معرّف التثبيت');

    const seen = []; // {a, state:'absent'|'valid'|'invalid', rec?, reason?}
    for (const a of active) {
      let text;
      try { text = a.read(); } catch { seen.push({ a, state: 'invalid', reason: 'unreadable' }); continue; }
      if (text === null || text === undefined) { seen.push({ a, state: 'absent' }); continue; }
      const p = parse(String(text), guid, mh);
      seen.push(p.ok ? { a, state: 'valid', rec: p.rec } : { a, state: 'invalid', reason: p.reason });
    }

    const valid = seen.filter((s) => s.state === 'valid');
    const invalid = seen.filter((s) => s.state === 'invalid');
    let chosen; let state; let conflict = false;

    if (valid.length > 0) {
      valid.sort((x, y) => (Date.parse(x.rec.ts) - Date.parse(y.rec.ts)) || (x.rec.id < y.rec.id ? -1 : 1)); // الأقدم يفوز
      chosen = valid[0].rec;
      conflict = new Set(valid.map((v) => v.rec.id)).size > 1;
      state = seen.every((s) => s.state === 'valid' && s.rec.id === chosen.id) ? 'EXISTING' : 'RECOVERED';
    } else if (invalid.length > 0) {
      const onlyMachine = invalid.every((s) => s.reason === 'machine');
      log('error', `installation-id: ${onlyMachine ? 'machine mismatch' : 'tampered/unreadable'}`);
      throw err(onlyMachine ? 'INSTALLATION_ID_MACHINE_MISMATCH' : 'INSTALLATION_ID_TAMPERED',
        onlyMachine ? 'بيانات التثبيت تخص جهازاً آخر' : 'بيانات معرّف التثبيت تالفة أو معدَّلة');
    } else {
      chosen = { id: generateInstallationId(rnd), ts: new Date(Number(now())).toISOString() };
      state = 'FRESH';
    }

    const text = encode(guid, chosen.id, mh, chosen.ts);
    const repaired = []; let wrote = 0;
    for (const s of seen) {
      if (s.state === 'valid' && s.rec.id === chosen.id && s.rec.ts === chosen.ts) { wrote++; continue; }
      try { s.a.write(text); repaired.push(s.a.name); wrote++; } catch { log('warn', `installation-id: تعذّر الترميم في ${s.a.name}`); }
    }
    if (wrote === 0) throw err('INSTALLATION_ID_UNWRITABLE', 'تعذّر حفظ معرّف التثبيت');
    if (conflict) log('warn', 'installation-id: تعارض مراسٍ صالحة — اعتُمد الأقدم');
    if (state !== 'EXISTING') log('info', `installation-id: ${state}${repaired.length ? ' repaired=' + repaired.join(',') : ''}`);

    cached = Object.freeze({
      installationId: chosen.id, displayCode: groups(chosen.id), machineHash: mh, state,
      conflict, repaired: Object.freeze(repaired.slice()), createdAt: chosen.ts,
    });
    return cached;
  }

  return { resolve, getInstallationId: () => resolve().installationId };
}

module.exports = {
  createInstallationIdentity, secureAnchor, fileAnchor, registryAnchor, defaultMachineGuid,
  generateInstallationId, isValidInstallationId, dpapiProtector, restrictFileAcl,
  ID_RE, SECURE_KEY, REG_KEY, REG_VALUE, SCHEMA,
};
