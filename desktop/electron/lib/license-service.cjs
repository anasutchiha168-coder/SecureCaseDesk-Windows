'use strict';
const fs = require('node:fs');
// الجزء 3.2.7 — تركيب أجزاء الترخيص (3.2.1–3.2.6) في خدمة واحدة تُنشأ مرة عند الإقلاع من main.cjs.
// كل الاعتماديات تُحقن (secure, execFileSync, المسارات، الساعة) فيُختبر التركيب كاملاً دون Electron.
//   المعرّف 3.2.2  ← مراسي: التخزين الآمن + %PROGRAMDATA%\SecureCaseDesk\install.anchor + HKCU
//   الخزنة 3.2.5   ← نسخ: ProgramData + userData، مراسي: ملف + DPAPI + HKCU، مفتاح = MachineGuid|InstallationId
//   التفعيل 3.2.1  ← buildRecord من 3.2.4 (30 يوماً ثابتة، لا تُقرأ من الطلب)
//   الاستعادة 3.2.6 ← restore() عند الإقلاع
//   البوابة 3.2.7  ← القرار + حارس القنوات
// المُتحقِّق في هذا الجزء = تفعيل أول محلي (اسم المالك + تأكيد صريح). التحقق بملف ترخيص موقَّع من المالك = 3.4–3.5.
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const ID = require('./installation-id.cjs');
const V = require('./license-vault.cjs');
const P = require('./license-period.cjs');
const { createActivationManager } = require('./license-activation.cjs');
const { createRestoreManager } = require('./license-restore.cjs');
const { loadPublicKeys } = require('./license-owner-signature.cjs');
const { createLicenseGate } = require('./license-gate.cjs');
const { verifyLicenseFile } = require('./license-verifier.cjs'); // الجزء 3.5
const { createLedger } = require('./license-ledger.cjs'); // الجزء 3.6.4
const { createRenewalManager } = require('./license-renewal.cjs'); // الجزء 3.6.4
const { createStorageBackedVault } = require('./license-storage-bridge.cjs'); // الجزء 3.7.3.3.4
const { createMigrationStore, defaultStoreDir } = require('./license-migration.cjs'); // الجزء 3.7.3.3.3
const { createBindingStore, createDefaultBindingSlots } = require('./license-binding.cjs'); // الجزء 3.7.3.4.2
const { createBindingVerifier } = require('./license-binding-verify.cjs'); // الجزء 3.7.3.4.3
const { createActivationGuard } = require('./license-activation-guard.cjs'); // الجزء 3.7.3.4.4
const { createStoreRestore } = require('./license-store-restore.cjs'); // الخطوة 2.1 (قرار الخطوة 1)
const { createProofStore, DIR_NAME: PROOF_DIR } = require('./license-proof.cjs'); // الخطوة 2.1 (الإثبات الموقَّع)

const { createHistory } = require('./license-history.cjs'); // 3.7.3.4.5

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const OWNER_MIN = 2;
const OWNER_MAX = 120;

function cleanOwnerName(v) {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (s.length < OWNER_MIN || s.length > OWNER_MAX || CONTROL_RE.test(s)) return null;
  return s;
}

// مُتحقِّق التفعيل الأول (3.2): يرفض أي طلب ناقص. لا يقبل مدة أو تواريخ من الطلب (تُتجاهل في buildRecord أصلاً).
async function trialValidator({ installationId, request } = {}) {
  if (typeof installationId !== 'string' || !ID.ID_RE.test(installationId)) return false;
  if (!request || typeof request !== 'object' || request.confirmed !== true) return false;
  return cleanOwnerName(request.ownerName) === request.ownerName;
}

function defaultProgramDataDir(env = process.env, platform = process.platform) {
  return platform === 'win32' && env.ProgramData ? path.join(env.ProgramData, 'SecureCaseDesk') : null;
}

// 3.7.3.3.4: تحديد التخزين الدائم. opts.licenseStorage === false يعطّله (اختبارات/تهيئة بسيطة)، opts.licenseStore يحقن متجراً جاهزاً.
// على Windows بلا execFileSync لا يمكن DPAPI: لا نكتب الترخيص نصاً عادياً أبداً، فيُعطَّل التخزين (الخزنة القديمة تعمل كما هي).
function resolveLicenseStore({ opts, platform, programDataDir, userDataDir, execFileSync, logger }) {
  if (opts.licenseStorage === false) return { store: null, mode: 'STORAGE_DISABLED' };
  if (opts.licenseStore) return { store: opts.licenseStore, mode: null };
  if (platform === 'win32' && typeof execFileSync !== 'function') return { store: null, mode: 'DPAPI_UNAVAILABLE' };
  try {
    const dir = opts.licenseStoreDir || defaultStoreDir(programDataDir, userDataDir);
    return { store: createMigrationStore({ dir, installDir: opts.installDir, execFileSync, platform, logger }), mode: null };
  } catch (e) {
    try { logger && logger.error && logger.error('license-storage: تعذّرت تهيئة التخزين الدائم (' + ((e && e.code) || 'INIT') + ') — تستمر الخزنة الحالية'); } catch { /* لا شيء */ }
    return { store: null, mode: 'STORAGE_INIT_FAILED' };
  }
}

function createLicenseService(opts = {}) {
  const { userDataDir, secure, execFileSync, appVersion, logger } = opts;
  const platform = opts.platform || process.platform;
  const programDataDir = opts.programDataDir === undefined ? defaultProgramDataDir(opts.env, platform) : opts.programDataDir;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof userDataDir !== 'string' || !userDataDir) throw new ScdError('INVALID_PAYLOAD', 'userDataDir مطلوب');
  if (typeof appVersion !== 'string' || !appVersion) throw new ScdError('INVALID_PAYLOAD', 'appVersion مطلوب');

  let guidCache = null;
  const getMachineGuid = () => {
    if (guidCache) return guidCache;
    const g = typeof opts.getMachineGuid === 'function' ? opts.getMachineGuid() : ID.defaultMachineGuid(execFileSync, platform);
    if (typeof g === 'string' && g.length >= 8) guidCache = g;
    return g;
  };

  const anchors = opts.anchors || [
    ID.secureAnchor(secure),
    ID.fileAnchor(programDataDir || path.join(userDataDir, 'anchor'), fs, platform === 'win32' && typeof execFileSync === 'function'
      ? { protector: ID.dpapiProtector(execFileSync), harden: ID.restrictFileAcl(execFileSync), logger } : {}), // 3.7.3.2.3
    ID.registryAnchor(execFileSync, platform),
  ];
  const identity = ID.createInstallationIdentity({ anchors, getMachineGuid, logger, now });
  const getInstallationId = () => identity.getInstallationId();
  const getKeyMaterial = () => `${getMachineGuid()}|${getInstallationId()}`;
  const ownerKeys = typeof opts.ownerKeys === 'function' ? opts.ownerKeys : () => { try { return loadPublicKeys(); } catch { return []; } }; // ملف مفاتيح تالف = لا توقيع صالح (فشل مغلق)؛ opts.ownerKeys للاختبارات فقط (main لا يمرّره)

  const slots = opts.slots || V.createDefaultSlots({ userDataDir, programDataDir, installDir: opts.installDir, secure, execFileSync, platform });
  const rawVault = V.createVaultStore({ records: slots.records, markers: slots.markers, getKeyMaterial, getExpectedInstallationId: getInstallationId, ownerKeys, logger });
  // 3.7.3.3.4: ربط الترخيص بالتخزين الدائم المحمي. الخزنة تبقى مرجع السلامة؛ كل كتابة/قراءة تُزامَن مع التخزين الجديد دون أن يكسره فشله.
  const { vault: bridgedVault, storage: licenseStorage } = createStorageBackedVault({
    vault: rawVault, getInstallationId, now, logger, ...resolveLicenseStore({ opts, platform, programDataDir, userDataDir, execFileSync, logger }),
  });
  // 3.7.3.4.2: سجل ربط الترخيص بمعرّف التثبيت. يُكتب بعد نجاح الخزنة فقط؛ فشله يُسجَّل ولا يغيّر نتيجة التفعيل/التجديد/الاسترداد ولا يمسّ الخزنة.
  const bindingSlots = opts.bindingSlots || createDefaultBindingSlots({ userDataDir, programDataDir, secure, execFileSync, platform });
  const rawBinding = createBindingStore({ ...bindingSlots, getKeyMaterial, getInstallationId, now, logger });
  const history = createHistory({ dirs: [userDataDir, programDataDir].filter(Boolean), getMachineGuid, getInstallationId, logger, now });
  const binding = {
    ...rawBinding,
    bind(record, o) {
      try {
        const out = rawBinding.bind(record, o);
        if (out.outcome !== 'UNCHANGED') history.add('BIND', { licenseId: record.licenseId, reason: (o && o.reason) || null });
        return out;
      } catch (e) { history.add('REJECT', { licenseId: record && record.licenseId, reason: e.code || 'BIND_FAILED' }); throw e; }
    },
    reset(record) { rawBinding.reset(record); history.add('REBIND', { licenseId: record.licenseId, reason: 'owner-signed' }); },
  };
  const safeBind = (record, reason) => {
    try { if (record) binding.bind(record, { reason }); } catch (e) { try { logger && logger.warn && logger.warn(`license-binding: ${(e && e.code) || 'ERROR'} (${reason})`); } catch { /* لا يكسر التدفق */ } }
  };
  // 3.7.3.4.4: خزنة فارغة + أثر تفعيل سابق = «محذوفة» (LICENSE_DELETED) ← استرداد إداري فقط، لا تفعيل جديد ولا فترة مجانية جديدة. قراءة فقط؛ لا حذف.
  const activationGuard = createActivationGuard({ binding, ledger: { inspect: () => ledger.inspect() }, dirs: [userDataDir, programDataDir], now, logger });
  // الخطوة 2.1: خزنة فارغة + ترخيص في التخزين الدائم ⇒ يُستعاد فقط إن اجتاز الشروط الأربعة (توقيع، صلاحية، معرّف تثبيت، سلامة)،
  // وإلا LICENSE_DELETED ⇒ استرداد إداري. وجود التخزين الدائم وحده أثر تفعيل سابق يمنع أي تفعيل جديد. الرفض يبقى حتى إعادة الإقلاع.
  const proofs = createProofStore({ dirs: [...(programDataDir ? [path.join(programDataDir, PROOF_DIR)] : []), path.join(userDataDir, PROOF_DIR)], logger });
  const storeRestore = createStoreRestore({
    storage: licenseStorage, getInstallationId, ownerKeys, appVersion, binding, proofs, now, logger,
    ledger: { inspect: () => ledger.inspect(), last: () => ledger.last() },
    clock: { peek: () => (clock ? clock.peek() : { ok: false, code: 'CLOCK_DISABLED' }) },
  });
  let storeRefusal = null;
  const storeHasLicense = () => { if (!licenseStorage || licenseStorage.enabled !== true) return false; try { return licenseStorage.present() === true; } catch { return true; } };
  const refuseOrphan = (r) => {
    if (!r || r.state !== 'NONE') return r;
    if (storeHasLicense()) {
      if (!storeRefusal) {
        const a = storeRestore.attempt();
        history.add(a.ok ? 'ACCEPT' : 'REJECT', { licenseId: a.ok ? a.record.licenseId : null, reason: a.ok ? 'STORE_RESTORE' : a.code });
        if (a.ok) {
          try {
            if (bridgedVault.createExclusive(a.record, { ownerSig: a.ownerSig })) safeBind(a.record, 'store-restore');
            const again = bridgedVault.inspect();
            if (again && again.state !== 'NONE') return again;
            storeRefusal = { condition: 4, code: 'RESTORE_NOT_PERSISTED' };
          } catch (e) { storeRefusal = { condition: 4, code: (e && e.code) || 'RESTORE_WRITE_FAILED' }; }
        } else storeRefusal = a;
      }
      throw new ScdError('LICENSE_DELETED', 'سجل الترخيص مفقود ولم يجتز ترخيص التخزين الدائم شروط القبول؛ يلزم استرداد إداري');
    }
    if (activationGuard.check().blocked) throw new ScdError('LICENSE_DELETED', 'بيانات الترخيص محذوفة مع بقاء أثر تفعيل سابق؛ لا يُمنح تفعيل جديد');
    return r;
  };
  const vault = {
    ...bridgedVault,
    inspect() { return refuseOrphan(bridgedVault.inspect()); },
    read() { return refuseOrphan(bridgedVault.inspect()).record; },
    createExclusive(record, o) { refuseOrphan(bridgedVault.inspect()); const created = bridgedVault.createExclusive(record, o); if (created) safeBind(record, 'activation'); return created; },
    replace(next, o) { const out = bridgedVault.replace(next, o); safeBind(out, 'renewal'); return out; },
    recover(next, o = {}) {
      let orphan = false;
      try { vault.inspect(); } catch (e) { orphan = e.code === 'LICENSE_DELETED'; }
      // كل الفحوص قبل أي كتابة
      const rebind = o.rebind === true;
      let b = null; let unreadable = false;
      try { b = binding.inspect().binding; } catch { unreadable = true; }
      if (!rebind && (unreadable || (b && b.installationId !== next.installationId))) throw new ScdError('LICENSE_REBIND_REQUIRED', 'سجل الربط لا يخص هذا التثبيت؛ تلزم حزمة إعادة ربط موقَّعة من المالك');
      if (b && b.installationId === next.installationId && b.firstActivatedAt !== next.activatedAt) throw new ScdError('LICENSE_BINDING_TAMPERED', 'تاريخ التفعيل الأول لا يطابق سجل الربط');
      const issued = Date.parse(o.issuedAt) || 0;
      if (rebind && Number(now()) < issued - 10 * 60 * 1000) throw new ScdError('CLOCK_ROLLBACK', 'تاريخ الجهاز أقدم من تاريخ إصدار الحزمة');
      const out = bridgedVault.recover(next, { ...o, orphan });
      if (!rebind) { safeBind(out.record, 'recovery'); return out; }
      binding.reset(out.record);
      try { ledger.inspect(); } catch {
        const dir = path.join(userDataDir, 'license-quarantine', 'ledger-' + Number(now()));
        fs.mkdirSync(dir, { recursive: true });
        for (const s of ledgerSlots.records) { const t = s.read(); if (t) fs.writeFileSync(path.join(dir, s.name + '.txt'), t, 'utf8'); }
        ledger.reset({ kind: 'RECOVERY', licenseId: out.record.licenseId, newUntil: out.record.validUntil });
      }
      audit.rotate(path.join(userDataDir, 'license-quarantine', 'audit-' + Number(now())));
      if (clock) { const p = clock.peek(); if (!p.ok && p.code === 'CLOCK_MARK_TAMPERED') clock.reset(Math.max(Number(now()), issued)); }
      return out;
    },
  };
  // 3.7.3.4.3: التحقق من تطابق الترخيص والتثبيت (مصفوفة التصميم). الدفتر يُقرأ كسولاً لأنه يُنشأ لاحقاً في هذه الدالة.
  const bindingVerifier = createBindingVerifier({ getInstallationId, vault, binding, ledger: { has: (id) => ledger.has(id) }, now, logger });
  const activation = createActivationManager({
    store: vault, getInstallationId, validateActivation: trialValidator, logger, now,
    buildRecord: P.createRecordBuilder({ appVersion }),
  });
  const restoreBase = createRestoreManager({ store: vault, getInstallationId, dir: userDataDir, ownerKeys, getKeyMaterial, logger, now });
  const restore = {
    ...restoreBase,
    applyRecoveryPackage(text) {
      try {
        const out = restoreBase.applyRecoveryPackage(text);
        history.add('ACCEPT', { licenseId: out.state.record && out.state.record.licenseId, reason: 'RECOVERY' });
        return out;
      } catch (e) { history.add('REJECT', { reason: e.code || 'RECOVERY_FAILED' }); throw e; }
    },
  };
  const baseClock = slots.clock ? require('./license-clock.cjs').createClockGuard({ slots: slots.clock, getKeyMaterial, now }) : null;
  // 3.6.9: لا نعتمد على ساعة الجهاز وحدها؛ وقت آخر تجديد في الدفتر حدّ أدنى حتى لو حُذفت علامات الساعة
  const lastRenewalAt = () => { try { const e = ledger.last(); return e ? Date.parse(e.at) || 0 : 0; } catch { return 0; } };
  const clock = baseClock && { ...baseClock, check: (floor) => baseClock.check(Math.max(floor, lastRenewalAt())) };
  const gate = createLicenseGate({
    appVersion, // 3.6.7
    clock,
    restore, activation, logger, now, timers: opts.timers, onChange: opts.onChange,
    bindingCheck: (record) => { // 3.7.3.4.3 + 3.7.3.4.5
      const v = bindingVerifier.verify({ record });
      history.add(v.ok ? 'ACCEPT' : 'REJECT', { licenseId: record.licenseId, reason: v.status });
      return v;
    },
    getDisplayCode: () => identity.resolve().displayCode,
  });
  // 3.5: تحقق فقط (لا يكتب ولا يطبّق). الاستيراد والتجديد = 3.6.
  const verifyLicense = (text, extra = {}) => verifyLicenseFile(text, {
    keys: ownerKeys(), installationId: getInstallationId(), appVersion, nowMs: Number(now()), lastTrustedMs: extra.lastTrustedMs,
  });
  // 3.6.4: دفتر التجديدات + مدير التطبيق. عند غياب slots.ledger (اختبارات/تهيئة بسيطة) يُستعمل ملف في userData.
  const ledgerSlots = slots.ledger || { records: [V.fileSlot(path.join(userDataDir, 'license.ledger'), 'ledger-userdata')], markers: [V.fileSlot(path.join(userDataDir, 'ledger.mark'), 'ledger-markfile')] };
  const ledger = createLedger({ records: ledgerSlots.records, markers: ledgerSlots.markers, getKeyMaterial, logger, now });
  const renewalBase = createRenewalManager({
    vault, ledger, verify: (text) => verifyLicense(text), records: slots.records, backupDir: path.join(userDataDir, 'license-backups'), clock, logger, now,
  });
  // الخطوة 2.1: بعد كل تجديد ناجح يُحفظ ملف الترخيص الموقَّع كإثبات (فشل الحفظ لا يلغي التجديد).
  const renewal = { ...renewalBase, apply(text, meta) { const out = renewalBase.apply(text, meta); try { proofs.save(text); } catch { /* يُسجَّل داخلياً */ } return out; } };
  const audit = require('./license-audit.cjs').attachAudit({ userDataDir, programDataDir, getKeyMaterial, getInstallationId, vault, gate, renewal, logger, now });
  // 3.7.2.5: واجهتان آمنتان لدورة التشغيل (لا ترميان استثناءً). flush = حفظ عند الإغلاق، peek = قراءة فقط عند الإقلاع.
  const flushClock = () => { if (!clock) return { ok: false, code: 'CLOCK_DISABLED' }; try { return clock.flush(); } catch { return { ok: false, code: 'CLOCK_FLUSH_FAILED' }; } };
  const peekClock = () => { if (!clock) return { ok: false, code: 'CLOCK_DISABLED' }; try { return clock.peek(); } catch { return { ok: false, code: 'CLOCK_PEEK_FAILED' }; } };
  return { history, audit, identity, vault, binding, bindingVerifier, activationGuard, storeRestore, storeRestoreRefusal: () => storeRefusal, proofs, verifyBinding: (o) => bindingVerifier.verify(o), activation, restore, gate, programDataDir, verifyLicense, ledger, renewal, flushClock, peekClock, storage: licenseStorage };
}

module.exports = { createLicenseService, trialValidator, cleanOwnerName, defaultProgramDataDir, OWNER_MIN, OWNER_MAX };
