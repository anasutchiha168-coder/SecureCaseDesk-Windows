'use strict';
// الخطوة 2.1 — ترقيع آمن: كل استبدال يجب أن يطابق مرة واحدة بالضبط، وإلا لا يُكتب أي ملف.
const fs = require('node:fs'); const path = require('node:path');
const D = process.argv[2]; const lib = (n) => path.join(D, 'electron/lib', n);
const edits = [
  [lib('license-storage-bridge.cjs'),
    "status: () => off, sync: () => off,",
    "status: () => off, present: () => false, sync: () => off,"],
  [lib('license-storage-bridge.cjs'),
    "    sync: () => syncFrom(safeInspect(), true), // يدوي (إقلاع/اختبار): لا يرمي\n",
    "    sync: () => syncFrom(safeInspect(), true), // يدوي (إقلاع/اختبار): لا يرمي\n    present: () => store.list().length > 0, // الخطوة 2.1: قراءة فقط بلا DPAPI؛ يرمي عند التعذّر (المستدعي يعامله كوجود = فشل مغلق)\n"],
  [lib('license-storage-bridge.cjs'),
    "{ ok: true, record: t.payload.record, legacyRev:",
    "{ ok: true, record: t.payload.record, ownerSig: t.payload.ownerSig || null, legacyRev:"],
  [lib('license-service.cjs'),
    "const { createActivationGuard } = require('./license-activation-guard.cjs'); // الجزء 3.7.3.4.4\n",
    "const { createActivationGuard } = require('./license-activation-guard.cjs'); // الجزء 3.7.3.4.4\nconst { createStoreRestore } = require('./license-store-restore.cjs'); // الخطوة 2.1 (قرار الخطوة 1)\nconst { createProofStore, DIR_NAME: PROOF_DIR } = require('./license-proof.cjs'); // الخطوة 2.1 (الإثبات الموقَّع)\n"],
  [lib('license-service.cjs'),
    "  const refuseOrphan = (r) => { if (r && r.state === 'NONE' && activationGuard.check().blocked) throw new ScdError('LICENSE_DELETED', 'بيانات الترخيص محذوفة مع بقاء أثر تفعيل سابق؛ لا يُمنح تفعيل جديد'); return r; };\n",
    `  // الخطوة 2.1: خزنة فارغة + ترخيص في التخزين الدائم ⇒ يُستعاد فقط إن اجتاز الشروط الأربعة (توقيع، صلاحية، معرّف تثبيت، سلامة)،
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
`],
  [lib('license-service.cjs'),
    "activationGuard, verifyBinding:",
    "activationGuard, storeRestore, storeRestoreRefusal: () => storeRefusal, proofs, verifyBinding:"],
  [lib('license-service.cjs'),
    "  const renewal = createRenewalManager({\n",
    "  const renewalBase = createRenewalManager({\n"],
  [lib('license-service.cjs'),
    "  });\n  const audit = require('./license-audit.cjs')",
    "  });\n  // الخطوة 2.1: بعد كل تجديد ناجح يُحفظ ملف الترخيص الموقَّع كإثبات (فشل الحفظ لا يلغي التجديد).\n  const renewal = { ...renewalBase, apply(text, meta) { const out = renewalBase.apply(text, meta); try { proofs.save(text); } catch { /* يُسجَّل داخلياً */ } return out; } };\n  const audit = require('./license-audit.cjs')"],
];
const files = {};
for (const [f, a] of edits) { if (!(f in files)) files[f] = fs.readFileSync(f, 'utf8'); const n = files[f].split(a).length - 1;
  if (n !== 1) { console.error(`✗ لا تطابق فريد (${n}) في ${path.basename(f)}: ${a.slice(0, 60)}`); process.exit(2); } }
for (const [f, a, b] of edits) files[f] = files[f].replace(a, () => b);
for (const [f, t] of Object.entries(files)) fs.writeFileSync(f, t, 'utf8');
console.log('✓ عُدِّل: ' + Object.keys(files).map((f) => path.basename(f)).join('، '));
