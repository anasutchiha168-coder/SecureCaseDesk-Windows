'use strict';
// الجزء 3.7.3.3.3 — نقل بيانات التفعيل القديمة (الخزنة license.dat من 3.2.5) إلى التخزين الدائم المحمي الجديد (3.7.3.3.2).
// آلية فقط: غير مربوطة بإقلاع البرنامج ولا بقراءة الترخيص (الربط = 3.7.3.3.4).
// القواعد:
//  1) المصدر القديم للقراءة فقط: لا كتابة ولا حذف ولا إعادة تسمية له أبداً (الوحدة لا تستورد unlink أصلاً).
//     ملاحظة: vault.inspect() هو نفس الفحص الذي يجريه البرنامج عند كل إقلاع، وقد يرمّم نسخة ناقصة؛ هذا سلوك قائم من 3.2.5 وليس جزءاً من النقل.
//  2) النقل نسخ حرفي للسجل (rec.serialize) مع بصمة SHA-256 ورقم مراجعة الخزنة القديمة، فلا يتغير activatedAt ولا validUntil ولا licenseId ولا installationId.
//  3) فشل أي خطوة ← لا استثناء يصل للبرنامج؛ تُرجع النتيجة {ok:false,status,code} وتبقى البيانات القديمة هي المعتمدة،
//     ولا يُنشأ سجل تفعيل جديد أبداً (فلا تُعاد فترة الثلاثين يوماً).
//  4) تكرار النقل آمن: السجل نفسه ← ALREADY_MIGRATED بلا كتابة. المراجعة الأقدم لا تحل محل الأحدث. تعارض الحقول الثابتة ← CONFLICT بلا كتابة.
//     المراجعة الأحدث فقط (تجديد حدث في الخزنة القديمة بعد نقل سابق) تُضاف كجيل جديد، والأجيال السابقة لا تُعدَّل (التخزين بالإضافة فقط).
//  5) بعد الكتابة تُقرأ البيانات من التخزين الجديد وتُقارن حقلاً بحقل مع الأصل؛ أي اختلاف ← VERIFY_FAILED.
const crypto = require('node:crypto');
const path = require('node:path');
const rec = require('./license-record.cjs');

const KIND = 'scd-license-migrated';
const PAYLOAD_V = 1;
const STORE_NAME = 'license-migrated';
const SOURCE = 'vault-3.2.5';
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

// مكان التخزين الجديد المقترح (يُعتمد نهائياً عند الربط 3.7.3.3.4): مجلد فرعي بجوار الخزنة، خارج مجلد التثبيت وخارج documents.
const defaultStoreDir = (programDataDir, userDataDir) => path.join(programDataDir || userDataDir, 'license-store');

function buildPayload({ record, legacyRev, ownerSig, migratedAt }) {
  const text = rec.serialize(record);
  return JSON.stringify({
    kind: KIND, m: PAYLOAD_V, source: SOURCE, legacyRev, legacyHash: sha256hex(text),
    ownerSig: ownerSig || null, migratedAt, record: text,
  });
}

// يُرجع {record, legacyRev, legacyHash, ownerSig, migratedAt} أو null إن لم يكن صالحاً (لا يرمي)
function parsePayload(text) {
  try {
    const o = JSON.parse(text);
    if (!o || o.kind !== KIND || o.m !== PAYLOAD_V || typeof o.record !== 'string') return null;
    if (!Number.isInteger(o.legacyRev) || o.legacyRev < 1 || typeof o.legacyHash !== 'string' || !HEX64.test(o.legacyHash)) return null;
    if (o.ownerSig !== null && (typeof o.ownerSig !== 'string' || !B64.test(o.ownerSig))) return null;
    if (typeof o.migratedAt !== 'string' || !Number.isFinite(Date.parse(o.migratedAt))) return null;
    if (sha256hex(o.record) !== o.legacyHash) return null;
    const record = rec.parse(o.record);
    return { record, legacyRev: o.legacyRev, legacyHash: o.legacyHash, ownerSig: o.ownerSig, migratedAt: o.migratedAt };
  } catch { return null; }
}
const verifyPayloadText = (text) => parsePayload(text) !== null; // يُمرَّر كـ verify للمتجر: قبل الحفظ وبعد القراءة

// متجر النقل الافتراضي: DPAPI(LocalMachine) + ACL على Windows (من 3.7.3.3.2) مع verify الخاص بهذه الحمولة
function createMigrationStore({ dir, installDir, execFileSync, platform, logger, keep } = {}) {
  const { createDefaultProtectedStore } = require('./license-storage.cjs');
  return createDefaultProtectedStore({ dir, name: STORE_NAME, installDir, execFileSync, platform, logger, keep, verify: verifyPayloadText });
}

const fieldsDiff = (a, b) => rec.FIELDS.filter((k) => a[k] !== b[k]);

function createLicenseMigration({ vault, store, getInstallationId, now = Date.now, logger } = {}) {
  if (!vault || typeof vault.inspect !== 'function') throw new TypeError('vault.inspect مطلوب');
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function') throw new TypeError('store.read/write مطلوبان');
  if (typeof getInstallationId !== 'function') throw new TypeError('getInstallationId مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const fail = (status, code, extra = {}) => ({ ok: false, status, code: code || status, wrote: false, ...extra });

  // قراءة فقط من المصدر القديم. {kind:'NONE'|'OK'|'ERROR', ...}
  function readLegacy() {
    let ins;
    try { ins = vault.inspect(); } catch (e) { return { kind: 'ERROR', code: (e && e.code) || 'LEGACY_READ_FAILED' }; }
    if (!ins || ins.state === 'NONE' || !ins.record) return { kind: 'NONE' };
    return { kind: 'OK', record: ins.record, rev: ins.rev, ownerSig: ins.ownerSig || null };
  }
  // قراءة فقط من الهدف. {kind:'NONE'|'OK'|'ERROR', ...}
  function readTarget() {
    let r;
    try { r = store.read(); } catch (e) { return { kind: 'ERROR', code: (e && e.code) || 'STORAGE_READ_FAILED' }; }
    if (!r) return { kind: 'NONE' };
    const p = parsePayload(r.text);
    if (!p) return { kind: 'ERROR', code: 'MIGRATED_PAYLOAD_INVALID' };
    return { kind: 'OK', payload: p, generation: r.generation, source: r.source };
  }

  // يحدّد ماذا سيحدث دون أي كتابة. يُستعمل في migrate() وللفحص المسبق.
  function plan(authorized = false) {
    const L = readLegacy();
    if (L.kind === 'ERROR') return fail('LEGACY_UNREADABLE', L.code);
    if (L.kind === 'NONE') return { ok: true, action: 'NONE', status: 'NO_LEGACY_DATA', wrote: false };
    let id; try { id = getInstallationId(); } catch { id = null; }
    if (L.record.installationId !== id) return fail('LEGACY_MISMATCH', 'LICENSE_MISMATCH');
    const T = readTarget();
    if (authorized) return { ok: true, action: 'WRITE', status: 'RECOVERED', L, T, wrote: false }; // استرداد موقَّع: جيل جديد
    if (T.kind === 'ERROR') return fail('TARGET_UNREADABLE', T.code); // لا نكتب فوق تخزين تالف: فشل مغلق
    if (T.kind === 'NONE') return { ok: true, action: 'WRITE', status: 'MIGRATED', L, T, wrote: false };
    const p = T.payload; const legacyHash = sha256hex(rec.serialize(L.record));
    for (const k of rec.IMMUTABLE) if (p.record[k] !== L.record[k]) return fail('CONFLICT_IMMUTABLE', 'RECORD_IMMUTABLE_VIOLATION', { field: k });
    if (p.legacyRev === L.rev && p.legacyHash === legacyHash) return { ok: true, action: 'NONE', status: 'ALREADY_MIGRATED', L, T, wrote: false };
    if (L.rev < p.legacyRev) return fail('LEGACY_OLDER', 'LICENSE_ROLLBACK');
    if (L.rev === p.legacyRev) return fail('CONFLICT', 'LICENSE_TAMPERED'); // المراجعة نفسها ببصمة مختلفة
    return { ok: true, action: 'WRITE', status: 'REFRESHED', L, T, wrote: false };
  }

  function migrate(o = {}) {
    let pl;
    try { pl = plan(o.authorized === true); } catch (e) { return fail('MIGRATION_ERROR', (e && e.code) || 'INTERNAL'); }
    if (!pl.ok) { log('warn', `license-migration: ${pl.status} (${pl.code}) — تبقى البيانات القديمة هي المعتمدة`); return pl; }
    if (pl.action !== 'WRITE') return { ok: true, status: pl.status, wrote: false, legacyUntouched: true };
    const { L } = pl;
    let w;
    try {
      const text = buildPayload({ record: L.record, legacyRev: L.rev, ownerSig: L.ownerSig, migratedAt: new Date(Number(now())).toISOString() });
      w = store.write(text);
    } catch (e) { log('warn', `license-migration: فشل الحفظ (${(e && e.code) || 'ERR'}) — القديم محفوظ`); return fail('WRITE_FAILED', (e && e.code) || 'STORAGE_WRITE_FAILED'); }
    const v = verifyAgainstLegacy(L);
    if (!v.ok) { log('error', `license-migration: ${v.status}`); return { ...v, generation: w && w.generation }; }
    log('info', `license-migration: ${pl.status} gen=${w.generation} rev=${L.rev}`);
    return {
      ok: true, status: pl.status, wrote: true, legacyUntouched: true, generation: w.generation, legacyRev: L.rev,
      preserved: { licenseId: L.record.licenseId, installationId: L.record.installationId, activatedAt: L.record.activatedAt, validFrom: L.record.validFrom, validUntil: L.record.validUntil, status: L.record.status },
    };
  }

  // مقارنة ما في التخزين الجديد بما في القديم حقلاً بحقل (قراءة فقط)
  function verifyAgainstLegacy(L) {
    const T = readTarget();
    if (T.kind !== 'OK') return fail('VERIFY_FAILED', T.code || 'TARGET_MISSING');
    const p = T.payload;
    const diff = fieldsDiff(p.record, L.record);
    if (diff.length || p.legacyRev !== L.rev || p.legacyHash !== sha256hex(rec.serialize(L.record)) || (p.ownerSig || null) !== (L.ownerSig || null)) {
      return fail('VERIFY_FAILED', 'MIGRATION_MISMATCH', { fields: diff });
    }
    return { ok: true, status: 'VERIFIED', generation: T.generation };
  }

  // فحص مستقل (قراءة فقط): هل الجديد يطابق القديم الآن؟
  function verify() {
    const L = readLegacy();
    if (L.kind === 'ERROR') return fail('LEGACY_UNREADABLE', L.code);
    if (L.kind === 'NONE') return fail('NO_LEGACY_DATA');
    return verifyAgainstLegacy(L);
  }
  return { plan: () => { const r = plan(); const { L, T, ...rest } = r; return rest; }, migrate, verify, readTarget, readLegacy };
}

module.exports = { createLicenseMigration, createMigrationStore, buildPayload, parsePayload, verifyPayloadText, defaultStoreDir, STORE_NAME, KIND, PAYLOAD_V, SOURCE };
