'use strict';
// الجزء 3.7.3.3.4 — ربط نظام الترخيص بالتخزين الدائم الجديد (3.7.3.3.2) عبر نقل 3.7.3.3.3.
// التصميم (مصدر حقيقة واحد، دون تغيير واجهة الخزنة التي تستعملها التفعيل/الاستعادة/التجديد/التدقيق):
//  - الخزنة القديمة (3.2.5) تبقى مرجع السلامة: المراسي واكتشاف التراجع والحذف والعبث. لا يُغيَّر أي منها.
//  - هذا الغلاف يحقن نفس الواجهة {read, inspect, createExclusive, replace, recover}:
//      * أي كتابة (تفعيل/تجديد/استرداد) تنجح أولاً في الخزنة القديمة ثم تُحفظ فوراً في التخزين الجديد.
//      * أي قراءة تتحقق أن التخزين الجديد يطابق الخزنة (أول إقلاع، أو بعد تغيّر المراجعة) وتصلحه بنقل 3.7.3.3.3 إن تأخر.
//  - فشل التخزين الجديد لا يرمي ولا يغيّر نتيجة الخزنة ولا يتلف شيئاً؛ يُسجَّل ويُعاد بعد مهلة (cooldown).
//  - لا قاعدة جديدة لمطابقة الترخيص بمعرّف التثبيت (3.7.3.4)، ولا تغيير في الصيغة.
//  - حد معلن: إن حُذفت الخزنة القديمة كلها مع كل المراسي والتخزين الجديد باقٍ، تبقى النتيجة NONE كما كانت (لا تغيير في القواعد هنا)
//    لكن الحالة تُسجَّل LEGACY_MISSING_STORE_PRESENT ولا يُكتب فوق التخزين الجديد. معالجتها قرار مستقل.
const crypto = require('node:crypto');
const rec = require('./license-record.cjs');
const { createLicenseMigration } = require('./license-migration.cjs');

const COOLDOWN_MS = 30000;
const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function createStorageBackedVault({ vault, store, getInstallationId, now = Date.now, logger, cooldownMs = COOLDOWN_MS, mode = null } = {}) {
  if (!vault || typeof vault.inspect !== 'function') throw new TypeError('vault مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const clock = () => { try { return Number(now()); } catch { return Date.now(); } };

  if (!store) { // تخزين معطَّل/غير متاح: الخزنة القديمة كما هي تماماً
    const off = Object.freeze({ status: 'DISABLED', ok: false, code: mode || 'STORAGE_DISABLED' });
    return { vault, storage: { enabled: false, status: () => off, present: () => false, sync: () => off, verify: () => off, readStored: () => ({ ok: false, code: off.code }), dir: null } };
  }
  const migration = createLicenseMigration({ vault, store, getInstallationId, now, logger });

  let state = { status: 'NOT_SYNCED', ok: false, code: null, at: null, generation: null, legacyRev: null };
  let lastOk = null; let lastFailAt = 0; let lastLogged = null;
  const set = (s) => {
    state = { ...s, at: new Date(clock()).toISOString() };
    const key = `${s.status}|${s.code || ''}`;
    if (key !== lastLogged) { lastLogged = key; log(s.ok ? 'info' : 'warn', `license-storage: ${s.status}${s.code && s.code !== s.status ? ` (${s.code})` : ''}`); }
  };

  const safeInspect = () => { try { return vault.inspect(); } catch { return null; } };

  // يزامن التخزين الجديد مع ما تقرؤه الخزنة. لا يرمي أبداً.
  function syncFrom(ins, force) {
    try {
      if (!ins || ins.state === 'NONE' || !ins.record) {
        let present = false; try { present = store.list().length > 0; } catch { present = false; } // list() لا يستدعي DPAPI
        if (present) { set({ status: 'LEGACY_MISSING_STORE_PRESENT', ok: false, code: 'LICENSE_DELETED', generation: null, legacyRev: null }); log('error', 'license-storage: الخزنة القديمة فارغة لكن التخزين الدائم يحوي ترخيصاً — لم يُكتب فوقه'); }
        else set({ status: 'NO_LEGACY_DATA', ok: true, code: null, generation: null, legacyRev: null });
        return state;
      }
      const key = `${ins.rev}:${sha256hex(rec.serialize(ins.record))}`;
      if (!force && lastOk === key) return state;
      if (!force && lastFailAt && clock() - lastFailAt < cooldownMs) return state;
      const r = migration.migrate();
      if (r.ok) { lastOk = key; lastFailAt = 0; set({ status: r.status, ok: true, code: null, generation: r.generation ?? state.generation, legacyRev: ins.rev }); }
      else { lastOk = null; lastFailAt = clock(); set({ status: r.status, ok: false, code: r.code || r.status, generation: null, legacyRev: ins.rev }); }
    } catch (e) { lastFailAt = clock(); set({ status: 'SYNC_ERROR', ok: false, code: (e && e.code) || 'INTERNAL', generation: null, legacyRev: null }); }
    return state;
  }

  const afterWrite = () => { syncFrom(safeInspect(), true); }; // كتابة جديدة: مزامنة فورية بلا مهلة

  const bridged = {
    ...vault,
    inspect() { const r = vault.inspect(); syncFrom(r, false); return r; }, // يرمي كما كان (فشل مغلق)
    read() { return bridged.inspect().record; },
    createExclusive(record, o) { const created = vault.createExclusive(record, o); if (created) afterWrite(); return created; },
    replace(next, o) { const out = vault.replace(next, o); afterWrite(); return out; },
    recover(next, o) { const out = vault.recover(next, o); try { migration.migrate({ authorized: true }); } catch { /* يُعاد في المزامنة */ } afterWrite(); return out; },
  };

  const storage = {
    enabled: true, dir: store.dir, mode: store.mode,
    status: () => Object.freeze({ ...state }),
    sync: () => syncFrom(safeInspect(), true), // يدوي (إقلاع/اختبار): لا يرمي
    present: () => store.list().length > 0, // الخطوة 2.1: قراءة فقط بلا DPAPI؛ يرمي عند التعذّر (المستدعي يعامله كوجود = فشل مغلق)
    verify: () => migration.verify(),
    readStored: () => { const t = migration.readTarget(); return t.kind === 'OK' ? { ok: true, record: t.payload.record, ownerSig: t.payload.ownerSig || null, legacyRev: t.payload.legacyRev, generation: t.generation, source: t.source } : { ok: false, code: t.code || 'STORAGE_EMPTY' }; },
  };
  return { vault: bridged, storage };
}

module.exports = { createStorageBackedVault, COOLDOWN_MS };
