'use strict';
// 3.7.3.4.5 — سجل الربط التاريخي: إضافة فقط (لا reset ولا حذف)، ومفتاحه من بصمة الجهاز وحدها كي يبقى بعد إعادة الربط.
const path = require('node:path');
const V = require('./license-vault.cjs');
const { createLedger } = require('./license-ledger.cjs');
const CAP = 1900; // حد الدفتر 2000؛ الباقي محجوز لعمليات الربط

function createHistory({ dirs, getMachineGuid, getInstallationId, logger, now }) {
  const ledger = createLedger({
    records: dirs.map((d, i) => V.fileSlot(path.join(d, 'license.history'), 'history-' + i)),
    markers: dirs.map((d, i) => V.fileSlot(path.join(d, 'history.mark'), 'history-mark-' + i)),
    getKeyMaterial: () => `${getMachineGuid()}|SCD-HISTORY`, logger, now,
    salt: 'SCD-LICENSE-HISTORY-v1', maxFile: 4 * 1024 * 1024, extraFields: ['installationId', 'reason'],
  });
  function add(kind, { licenseId = null, reason = null } = {}) {
    try {
      let installationId = null; try { installationId = getInstallationId(); } catch { /* يُسجَّل بدونه */ }
      const list = ledger.entries(); const last = list[list.length - 1];
      if (last && last.kind === kind && last.licenseId === licenseId && last.reason === reason && last.installationId === installationId) return;
      if (list.length >= (kind === 'BIND' || kind === 'REBIND' ? 2000 : CAP)) return;
      ledger.append({ kind, licenseId, reason, installationId });
    } catch (e) { try { logger && logger.error && logger.error('license-history: ' + ((e && e.code) || 'WRITE_FAILED')); } catch { /* لا شيء */ } }
  }
  return { add, entries: () => ledger.entries() };
}
module.exports = { createHistory };
