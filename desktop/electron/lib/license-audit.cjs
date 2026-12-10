'use strict';
// الجزء 3.6.8 — سجل التراخيص داخل البرنامج: تفعيل، تجديد، رفض. مشفّر ومتسلسل التجزئة (نفس حماية دفتر 3.6.4).
// التسجيل لا يعطّل الترخيص أبداً: أي فشل في الكتابة يُدوَّن في سجل الأخطاء فقط.
const crypto = require('node:crypto');
const path = require('node:path');
const { createLedger } = require('./license-ledger.cjs');
const V = require('./license-vault.cjs');

const REJECT_CAP = 1900;
const text64 = (v) => (typeof v === 'string' ? v.slice(0, 200) : null);

function attachAudit({ userDataDir, programDataDir, getKeyMaterial, getInstallationId, vault, gate, renewal, logger, now }) {
  const dirs = [userDataDir, programDataDir].filter(Boolean);
  const ledger = createLedger({
    records: dirs.map((d, i) => V.fileSlot(path.join(d, 'license.audit'), 'audit-' + i)),
    markers: dirs.map((d, i) => V.fileSlot(path.join(d, 'audit.mark'), 'audit-mark-' + i)),
    getKeyMaterial, logger, now, salt: 'SCD-LICENSE-AUDIT-v1', maxFile: 4 * 1024 * 1024,
    extraFields: ['installationId', 'issuedAt', 'allowedVersion', 'reason'],
  });

  function write(kind, info) {
    try {
      const { entries } = ledger.inspect();
      const last = entries[entries.length - 1];
      if (kind === 'REJECTED') {
        if (entries.length >= REJECT_CAP) return;
        if (last && last.kind === kind && last.fileSha256 === info.fileSha256 && last.reason === info.reason) return; // لا تكرار متتالٍ
      }
      ledger.append({ ...info, kind, installationId: info.installationId || getInstallationId() });
    } catch (e) { try { logger && logger.error && logger.error('license-audit: ' + (e && e.code ? e.code : 'WRITE_FAILED')); } catch { /* لا شيء */ } }
  }

  // بيانات الملف المرفوض «كما يدّعيها» (غير موثوقة)
  function claimed(fileText) {
    try {
      const r = JSON.parse(JSON.parse(fileText).record);
      return { licenseId: text64(r.licenseId), installationId: text64(r.installationId), issuedAt: text64(r.activatedAt), newUntil: text64(r.validUntil), addedDays: Number.isInteger(r.durationDays) ? r.durationDays : null, allowedVersion: text64(r.allowedVersion) };
    } catch { return { licenseId: null }; }
  }
  const sha = (t) => (typeof t === 'string' ? crypto.createHash('sha256').update(t, 'utf8').digest('hex') : null);
  const reject = (fileText, e) => write('REJECTED', { ...claimed(fileText), fileSha256: sha(fileText), reason: text64(`${(e && e.code) || 'ERROR'}: ${(e && e.message) || ''}`) });

  function applied(kind, extra = {}) {
    let r = null; try { r = vault.inspect().record; } catch { /* يُسجَّل دون تفاصيل */ }
    write(kind, { licenseId: r ? r.licenseId : null, issuedAt: r ? r.activatedAt : null, newUntil: r ? r.validUntil : null, totalDays: r ? r.durationDays : null, allowedVersion: r ? r.allowedVersion : null, ...extra });
  }

  const activate = gate.activate;
  gate.activate = async (req) => { const out = await activate(req); if (out.outcome !== 'ALREADY_ACTIVATED') applied('ACTIVATION'); return out; };

  for (const name of ['preview', 'apply']) {
    const fn = renewal[name];
    renewal[name] = (fileText, meta) => {
      let out;
      try { out = fn(fileText, meta); } catch (e) { reject(fileText, e); throw e; }
      if (name === 'apply') applied('RENEWAL', { fileSha256: sha(fileText), previousUntil: out.previousUntil, addedDays: out.addedDays });
      return out;
    };
  }

  // التحقق نفسه يبقى بلا كتابة (3.5)؛ التسجيل في مسار الواجهة فقط
  const watchVerify = (verify) => (fileText) => { try { return verify(fileText); } catch (e) { reject(fileText, e); throw e; } };
  function watchImporter(importer) {
    const select = importer.select;
    return { ...importer, select: (file) => { try { return select(file); } catch (e) { reject(null, e); throw e; } } };
  }
  const entries = () => ledger.entries().map(({ prev, hash, vaultRev, ...e }) => e);
  const exportText = () => JSON.stringify({ exportedAt: new Date().toISOString(), entries: entries() }, null, 2);
  // بعد إعادة ربط موقَّعة: السجل القديم لا يُقرأ بالمعرّف الجديد، فيُنسخ ثم تبدأ سلسلة جديدة
  function rotate(dir) {
    try { ledger.inspect(); return; } catch { /* يُدوَّر */ }
    try {
      const fs = require('node:fs');
      fs.mkdirSync(dir, { recursive: true });
      dirs.forEach((d, i) => { const f = path.join(d, 'license.audit'); if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dir, `license-${i}.audit`)); });
      ledger.reset({ kind: 'RECOVERY', licenseId: null, installationId: getInstallationId() });
    } catch (e) { try { logger && logger.error && logger.error('license-audit: ' + (e.code || 'ROTATE_FAILED')); } catch { /* لا شيء */ } }
  }
  return { rotate, reject, entries, exportText, watchImporter, watchVerify };
}

module.exports = { attachAudit };
