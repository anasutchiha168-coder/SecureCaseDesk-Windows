'use strict';
// الجزء 3.2.7 — قنوات الترخيص (متاحة دائماً، حتى قبل التفعيل، لأن شاشة التفعيل تحتاجها).
// لا تكشف مفاتيح ولا مسارات ولا معرّف التثبيت الخام؛ فقط الحالة العامة ورمز العرض SCD-XXXX-….
const fs = require('node:fs');
const { ScdError } = require('../lib/errors.cjs');
const { object, none } = require('../lib/validate.cjs');
const { cleanOwnerName } = require('../lib/license-service.cjs');

const MAX_PKG = 16 * 1024;
const bad = (m) => new ScdError('INVALID_PAYLOAD', m);
const exact = (o, keys) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw bad('حقل غير متوقع: ' + k); };

function registerLicense(add, ctx) {
  const L = ctx.license;
  const rst = () => { if (!L.restore) throw new ScdError('RECOVERY_UNAVAILABLE', 'خدمة الاسترداد غير متاحة على هذا الجهاز'); return L.restore; };
  const win = () => { const w = ctx.getWindow && ctx.getWindow(); return w && !w.isDestroyed() ? w : undefined; };

  add('scd:license:status', none, () => { const s = L.gate.status(); const id = L.gate.renewalId ? L.gate.renewalId() : null; return id ? { ...s, renewalId: id } : s; });

  // 3.3: تصدير نسخة احتياطية خام بعد انتهاء الترخيص. القناة مفتوحة (بادئة scd:license:) وتُرفض أثناء سريان الترخيص.
  add('scd:license:export-backup', none, async () => {
    if (L.gate.isAllowed()) throw new ScdError('EXPORT_NOT_NEEDED', 'الترخيص ساري؛ استخدم النسخ الاحتياطي من داخل البرنامج.');
    if (!L.gate.status().canExportData) throw new ScdError('EXPORT_NOT_ALLOWED', 'لا توجد بيانات لتصديرها قبل التفعيل الأول.');
    if (!L.exporter || !ctx.dialog) throw new ScdError('EXPORT_NOT_ALLOWED', 'خدمة التصدير غير متاحة على هذا الجهاز.');
    const res = await ctx.dialog.showOpenDialog(win(), { title: 'اختر مجلد حفظ النسخة الاحتياطية', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { outcome: 'CANCELED' };
    const out = await L.exporter.exportTo(res.filePaths[0]);
    return { outcome: 'EXPORTED', folder: out.folder, fileCount: out.fileCount, totalBytes: out.totalBytes };
  });

  // 3.6.1: اختيار ملف ترخيص جديد. قراءة وفحص بنية فقط؛ لا تحقق من التوقيع (3.6.2) ولا تطبيق ولا كتابة.
  // القناة مفتوحة (بادئة scd:license:) فتعمل أثناء سريان الترخيص (تجديد مبكر) وبعد انتهائه.
  add('scd:license:renewal-select', none, async () => {
    if (!L.importer || !ctx.dialog) throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة استيراد الترخيص غير متاحة على هذا الجهاز.');
    const res = await ctx.dialog.showOpenDialog(win(), {
      title: 'اختر ملف الترخيص الجديد', properties: ['openFile'],
      filters: [{ name: 'ملف ترخيص SecureCaseDesk (*.scdlic.json)', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { outcome: 'CANCELED', applied: false, status: L.gate.status() };
    const file = L.importer.select(res.filePaths[0]);
    return { outcome: 'SELECTED', applied: false, file, status: L.gate.status() };
  });

  // 3.6.2: التحقق من الملف المختار بالمفاتيح العامة المدمجة (توقيع، معرّف الترخيص، التثبيت، التواريخ، الإصدار).
  // لا يكتب ولا يطبّق ولا يغيّر الترخيص الحالي. الرفض يُرجَع نتيجةً (REJECTED) مع السبب، ويُمسح الملف المعلّق.
  add('scd:license:renewal-verify', none, () => {
    if (!L.importer || typeof L.verify !== 'function') throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة التحقق من الترخيص غير متاحة على هذا الجهاز.');
    const pend = L.importer.getPending();
    if (!pend) throw new ScdError('RENEWAL_NO_FILE', 'اختر ملف الترخيص الجديد أولاً.');
    try {
      const v = L.verify(pend.text);
      const r = v.record;
      L.importer.markVerified({ licenseId: r.licenseId, validUntil: r.validUntil });
      // 3.6.5: معاينة نتيجة التطبيق (مبكر/بعد الانتهاء) دون أي كتابة. تعذّرها لا يُسقط التحقق بل يُعرض سببه للمستخدم.
      let preview = null; let previewNote = null;
      if (L.renewal && typeof L.renewal.preview === 'function') {
        try { preview = L.renewal.preview(pend.text); } catch (pe) { if (!(pe instanceof ScdError)) throw pe; previewNote = { code: pe.code, message: pe.message }; }
      }
      return {
        outcome: 'VERIFIED', applied: false, preview, previewNote,
        license: { licenseId: r.licenseId, ownerName: r.ownerName, validFrom: r.validFrom, validUntil: r.validUntil, durationDays: r.durationDays, allowedVersion: r.allowedVersion, remainingDays: v.remainingDays, kid: v.kid },
        status: L.gate.status(),
      };
    } catch (e) {
      if (!(e instanceof ScdError)) throw e;
      L.importer.clear();
      return { outcome: 'REJECTED', applied: false, code: e.code, message: e.message, status: L.gate.status() };
    }
  });

  // 3.6.4: تطبيق التجديد المبكر على الترخيص الساري. بلا حمولة؛ يتطلب ملفاً مختاراً ومتحققاً منه، ويعيد التحقق الكامل وقت التطبيق.
  // الرفض يُرجَع نتيجةً (REJECTED) مع السبب ولا يغيّر الترخيص. الدفتر المحمي يمنع تكرار الملف نفسه.
  add('scd:license:renewal-apply', none, () => {
    if (!L.importer || !L.renewal) throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة تجديد الترخيص غير متاحة على هذا الجهاز.');
    const pend = L.importer.getPending();
    if (!pend) throw new ScdError('RENEWAL_NO_FILE', 'اختر ملف الترخيص الجديد أولاً.');
    const ver = L.importer.getVerified();
    if (!ver || ver.sha256 !== pend.summary.sha256) throw new ScdError('RENEWAL_NOT_VERIFIED', 'تحقق من ملف الترخيص أولاً قبل تطبيقه.');
    try {
      const out = L.renewal.apply(pend.text, { fileSha256: pend.summary.sha256 });
      L.importer.clear();
      L.gate.refresh();
      return { outcome: 'APPLIED', renewal: out, status: L.gate.status() };
    } catch (e) {
      if (!(e instanceof ScdError)) throw e;
      L.importer.clear();
      L.gate.refresh();
      return { outcome: 'REJECTED', code: e.code, message: e.message, status: L.gate.status() };
    }
  });

  add('scd:license:activate', (p) => {
    const o = object(p); exact(o, ['ownerName', 'confirmed']);
    if (o.confirmed !== true) throw bad('يجب تأكيد التفعيل صراحةً');
    const ownerName = cleanOwnerName(o.ownerName);
    if (!ownerName) throw bad('اسم المالك مطلوب (2 إلى 120 حرفاً)');
    return { ownerName, confirmed: true };
  }, (p) => L.gate.activate(p));

  add('scd:license:recovery-request', (p) => {
    if (p === undefined || p === null) return { save: false };
    const o = object(p); exact(o, ['save']);
    if (o.save !== undefined && typeof o.save !== 'boolean') throw bad('save يجب أن يكون منطقياً');
    return { save: o.save === true };
  }, async (p) => {
    const r = rst().createRecoveryRequest(); // RECOVERY_NOT_NEEDED لترخيص سليم أو غير مُفعَّل
    let saved = false;
    if (p.save && ctx.dialog) {
      const res = await ctx.dialog.showSaveDialog(win(), {
        title: 'حفظ طلب الاسترداد', defaultPath: 'scd-recovery-request.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (!res.canceled && res.filePath) { fs.writeFileSync(res.filePath, r.text, 'utf8'); saved = true; }
    }
    return { text: r.text, saved };
  });

  add('scd:license:recovery-apply', (p) => {
    const o = p === undefined || p === null ? {} : object(p); exact(o, ['text']);
    if (o.text !== undefined && (typeof o.text !== 'string' || Buffer.byteLength(o.text, 'utf8') > MAX_PKG)) throw bad('نص الحزمة غير صالح أو كبير');
    return { text: o.text };
  }, async (p) => {
    let text = p.text;
    if (!text) {
      if (!ctx.dialog) throw bad('نص الحزمة مطلوب');
      const res = await ctx.dialog.showOpenDialog(win(), {
        title: 'اختر حزمة الاسترداد', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { outcome: 'CANCELED', status: L.gate.status() };
      const st = fs.statSync(res.filePaths[0]);
      if (!st.isFile() || st.size > MAX_PKG) throw new ScdError('RECOVERY_PACKAGE_INVALID', 'ملف الحزمة غير صالح أو كبير');
      text = fs.readFileSync(res.filePaths[0], 'utf8');
    }
    const out = rst().applyRecoveryPackage(text);
    L.gate.refresh(); // إن صار الترخيص صالحاً تنتقل النافذة للواجهة (onChange في main)
    return { outcome: out.outcome, status: L.gate.status() };
  });
}

module.exports = { registerLicense };
