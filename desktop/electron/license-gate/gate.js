// الجزء 3.2.7 — شاشة البوابة (تُخدم بدل الواجهة لأي مسار ما دام الترخيص غير صالح). تحت CSP الإنتاج: لا inline.
// كل القرار في العملية الرئيسية؛ هذه الصفحة تعرض الحالة وتطلب التفعيل/الاسترداد فقط.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var TITLES = {
    NOT_ACTIVATED: 'التفعيل الأول', VERSION_NOT_ALLOWED: 'إصدار غير مصرح به', EXPIRED: 'انتهت صلاحية الترخيص', SUSPENDED: 'الترخيص موقوف', REVOKED: 'الترخيص ملغى',
    PERIOD_INVALID: 'بيانات الترخيص غير متسقة', RECOVERY_REQUIRED: 'يلزم استرداد إداري', STORE_ERROR: 'تعذّر التحقق من الترخيص', CLOCK_ROLLBACK: 'تاريخ الجهاز غير صحيح', OK: 'الترخيص صالح',
  };
  var fmt = function (iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return iso; }
  };
  var clean = function (m) { return String(m || '').replace(/^\[[A-Z_]+\]\s*/, ''); };
  function showError(e) { var el = $('error'); el.textContent = e ? clean(e.message || e) : ''; el.hidden = !e; }
  function busy(on) { ['btnActivate', 'btnRequest', 'btnApply', 'btnRetry', 'btnExport', 'btnRenewal', 'btnRenewalApply'].forEach(function (id) { $(id).disabled = on; }); }

  function showId(id) {
    if (id === undefined) return;
    var box = $('renewalIdBox');
    if (!box) {
      box = document.createElement('div'); box.id = 'renewalIdBox';
      var t = document.createElement('p'); t.textContent = '\u0645\u0639\u0631\u0651\u0641 \u0627\u0644\u062a\u062c\u062f\u064a\u062f (\u0623\u0631\u0633\u0644\u0647 \u0644\u0644\u0645\u0627\u0644\u0643)';
      var i = document.createElement('input'); i.type = 'text'; i.readOnly = true; i.dir = 'ltr'; i.style.width = '100%';
      var b = document.createElement('button'); b.type = 'button'; b.textContent = '\u0646\u0633\u062e';
      b.addEventListener('click', function () { i.select(); if (document.execCommand('copy')) b.textContent = '\u062a\u0645 \u0627\u0644\u0646\u0633\u062e'; });
      box.appendChild(t); box.appendChild(i); box.appendChild(b);
      $('info').parentNode.insertBefore(box, $('info').nextSibling);
    }
    box.hidden = !id; box.querySelector('input').value = id || '';
  }

  function render(s) {
    $('title').textContent = TITLES[s.reason] || TITLES.STORE_ERROR;
    $('message').textContent = s.message || '';
    $('displayCode').textContent = s.displayCode || '—';
    showId(s.renewalId);
    $('ownerName').textContent = s.ownerName || '—';
    $('activatedAt').textContent = fmt(s.activatedAt);
    $('validUntil').textContent = fmt(s.validUntil);
    var n = window.SCDNotice ? window.SCDNotice.compute(s) : null;
    $('remaining').textContent = n && n.level !== 'none' ? n.remaining : '—';
    var renewable = s.reason === 'EXPIRED' || s.reason === 'VERSION_NOT_ALLOWED';
    $('renewal').hidden = !renewable;
    if (!renewable) $('btnRenewalApply').hidden = true; // 3.6.5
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
  // 3.6.1: اختيار ملف الترخيص الجديد وفحص بنيته؛ 3.6.2: التحقق؛ 3.6.5: معاينة ثم «تطبيق التجديد» بعد الانتهاء.
  // لا يتغيّر الترخيص الحالي إلا بضغط زر التطبيق، والعملية الرئيسية تعيد التحقق الكامل وقت التطبيق.
  function renewalApplyVisible(on) { var b = $('btnRenewalApply'); b.hidden = !on; }
  $('btnRenewal').addEventListener('click', function () {
    showError(null); busy(true); renewalApplyVisible(false);
    var res = $('renewalResult'); res.hidden = true;
    window.scd.invoke('scd:license:renewal-select')
      .then(function (r) {
        if (!r || r.outcome !== 'SELECTED') return;
        return window.scd.invoke('scd:license:renewal-verify').then(function (v) {
          if (v && v.outcome === 'VERIFIED') {
            var head = 'الترخيص صحيح ومطابق لهذا الجهاز (' + r.file.fileName + ') ومدته ' + v.license.durationDays + ' يوماً (من ' + fmt(v.license.validFrom) + ') وينتهي في ' + fmt(v.license.validUntil) + '.';
            if (v.preview) {
              res.className = 'ok';
              res.textContent = head + (v.preview.mode === 'EARLY' ? ' عند التطبيق تُضاف المدة إلى المتبقي وينتهي الترخيص في ' : ' عند التطبيق تبدأ المدة من لحظة التجديد وينتهي الترخيص في ') + fmt(v.preview.newUntil)
                + (v.preview.lapsedDays > 0 ? ' (الأيام ' + v.preview.lapsedDays + ' بين الانتهاء والتجديد لا تُحتسب)' : '')
                + '. لم يُطبَّق بعد؛ اضغط «تطبيق التجديد» لإعادة تشغيل البرنامج.';
              renewalApplyVisible(true);
            } else if (v.previewNote) {
              res.className = 'error';
              res.textContent = head + ' لكن لا يمكن تطبيقه: ' + clean(v.previewNote.message);
            } else {
              res.className = 'ok';
              res.textContent = head + ' لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';
              renewalApplyVisible(true);
            }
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
  // 3.6.5: تطبيق التجديد بعد انتهاء الصلاحية. عند النجاح تنتقل العملية الرئيسية إلى البرنامج تلقائياً، وكل البيانات كما هي.
  $('btnRenewalApply').addEventListener('click', function () {
    showError(null); busy(true);
    var res = $('renewalResult');
    window.scd.invoke('scd:license:renewal-apply')
      .then(function (r) {
        renewalApplyVisible(false);
        if (r && r.outcome === 'APPLIED') {
          res.className = 'ok';
          res.textContent = 'تم تجديد الترخيص: ' + r.renewal.addedDays + ' يوماً، وينتهي الآن في ' + fmt(r.renewal.newUntil) + '. بياناتك ومرفقاتك وسجلاتك كما هي. جارٍ فتح البرنامج…';
        } else {
          res.className = 'error';
          res.textContent = 'تعذّر التجديد: ' + clean((r && r.message) || 'سبب غير معروف') + ' — لم يتغيّر الترخيص الحالي.';
        }
        res.hidden = false;
        if (r && r.status) render(r.status);
      })
      .catch(function (e) { renewalApplyVisible(false); showError(e); })
      .then(function () { busy(false); });
  });
  $('btnRetry').addEventListener('click', load);
  $('btnClose').addEventListener('click', function () { window.scd.invoke('scd:window:close').catch(function () {}); });

  if (!window.scd || typeof window.scd.invoke !== 'function') { showError('واجهة النظام غير متاحة.'); return; }
  load();
})();
