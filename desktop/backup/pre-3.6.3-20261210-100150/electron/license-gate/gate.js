// الجزء 3.2.7 — شاشة البوابة (تُخدم بدل الواجهة لأي مسار ما دام الترخيص غير صالح). تحت CSP الإنتاج: لا inline.
// كل القرار في العملية الرئيسية؛ هذه الصفحة تعرض الحالة وتطلب التفعيل/الاسترداد فقط.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var TITLES = {
    NOT_ACTIVATED: 'التفعيل الأول', EXPIRED: 'انتهت صلاحية الترخيص', SUSPENDED: 'الترخيص موقوف', REVOKED: 'الترخيص ملغى',
    PERIOD_INVALID: 'بيانات الترخيص غير متسقة', RECOVERY_REQUIRED: 'يلزم استرداد إداري', STORE_ERROR: 'تعذّر التحقق من الترخيص', CLOCK_ROLLBACK: 'تاريخ الجهاز غير صحيح', OK: 'الترخيص صالح',
  };
  var fmt = function (iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return iso; }
  };
  var clean = function (m) { return String(m || '').replace(/^\[[A-Z_]+\]\s*/, ''); };
  function showError(e) { var el = $('error'); el.textContent = e ? clean(e.message || e) : ''; el.hidden = !e; }
  function busy(on) { ['btnActivate', 'btnRequest', 'btnApply', 'btnRetry', 'btnExport', 'btnRenewal'].forEach(function (id) { $(id).disabled = on; }); }

  function render(s) {
    $('title').textContent = TITLES[s.reason] || TITLES.STORE_ERROR;
    $('message').textContent = s.message || '';
    $('displayCode').textContent = s.displayCode || '—';
    $('ownerName').textContent = s.ownerName || '—';
    $('activatedAt').textContent = fmt(s.activatedAt);
    $('validUntil').textContent = fmt(s.validUntil);
    var n = window.SCDNotice ? window.SCDNotice.compute(s) : null;
    $('remaining').textContent = n && n.level !== 'none' ? n.remaining : '—';
    $('renewal').hidden = s.reason !== 'EXPIRED';
    $('export').hidden = !s.canExportData;
    $('info').hidden = false;
    $('activate').hidden = !s.canActivate;
    $('recovery').hidden = !s.canRequestRecovery;
    if (s.allowed) $('message').textContent = 'تم التحقق. جارٍ فتح البرنامج…';
  }
  function load() {
    showError(null);
    return window.scd.invoke('scd:license:status').then(render).catch(showError);
  }

  $('btnActivate').addEventListener('click', function () {
    showError(null);
    var name = $('owner').value.trim();
    if (name.length < 2) return showError('أدخل اسم مالك الترخيص (حرفان على الأقل).');
    if (!$('confirm').checked) return showError('أكّد بدء مدة الصلاحية أولاً.');
    busy(true);
    window.scd.invoke('scd:license:activate', { ownerName: name, confirmed: true })
      .then(function (r) { render(r.status); })
      .catch(showError)
      .then(function () { busy(false); });
  });
  $('btnRequest').addEventListener('click', function () {
    showError(null); busy(true);
    window.scd.invoke('scd:license:recovery-request', { save: true })
      .then(function (r) { var t = $('requestText'); t.value = r.text; t.hidden = false; if (!r.saved) t.select(); })
      .catch(showError)
      .then(function () { busy(false); });
  });
  $('btnApply').addEventListener('click', function () {
    showError(null); busy(true);
    window.scd.invoke('scd:license:recovery-apply', {})
      .then(function (r) { render(r.status); })
      .catch(showError)
      .then(function () { busy(false); });
  });
  $('btnExport').addEventListener('click', function () {
    showError(null); busy(true);
    var res = $('exportResult'); res.hidden = true;
    window.scd.invoke('scd:license:export-backup')
      .then(function (r) {
        if (!r || r.outcome !== 'EXPORTED') return;
        res.textContent = 'تم حفظ النسخة بعد التحقق من سلامة كل ملف (' + r.fileCount + ' ملف، ' + (r.totalBytes / 1048576).toFixed(1) + ' ميغابايت) في: ' + r.folder;
        res.hidden = false;
      })
      .catch(showError)
      .then(function () { busy(false); });
  });
  // 3.6.1: اختيار ملف الترخيص الجديد وفحص بنيته فقط؛ لا يتغيّر الترخيص الحالي.
  $('btnRenewal').addEventListener('click', function () {
    showError(null); busy(true);
    var res = $('renewalResult'); res.hidden = true;
    window.scd.invoke('scd:license:renewal-select')
      .then(function (r) {
        if (!r || r.outcome !== 'SELECTED') return;
        return window.scd.invoke('scd:license:renewal-verify').then(function (v) {
          if (v && v.outcome === 'VERIFIED') {
            res.className = 'ok';
            res.textContent = 'الترخيص صحيح ومطابق لهذا الجهاز (' + r.file.fileName + ') ومدته ' + v.license.durationDays + ' يوماً (من ' + fmt(v.license.validFrom) + ') وينتهي في ' + fmt(v.license.validUntil) + '. لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';
          } else {
            res.className = 'error';
            res.textContent = 'رُفض ملف الترخيص: ' + (v && v.message ? v.message : 'سبب غير معروف');
          }
          res.hidden = false;
        });
      })
      .catch(showError)
      .then(function () { busy(false); });
  });
  $('btnRetry').addEventListener('click', load);
  $('btnClose').addEventListener('click', function () { window.scd.invoke('scd:window:close').catch(function () {}); });

  if (!window.scd || typeof window.scd.invoke !== 'function') { showError('واجهة النظام غير متاحة.'); return; }
  load();
})();
