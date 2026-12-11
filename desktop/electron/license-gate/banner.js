// الجزء 3.3 / 3.8 — بطاقة الترخيص داخل تبويب «الإعدادات» (تُحقن من العملية الرئيسية بعد notice-core.js وفقط عند سريان الترخيص).
// 3.8/3.8.1: لا شارة عائمة دائمة؛ البطاقة تظهر داخل صفحة الإعدادات فقط: كلما كان زر «تسجيل الخروج» ظاهراً (لا يعتمد على المسار)، وتُزال عند إخفائه. نافذة التنبيه اليومية عند اقتراب الانتهاء (3 أيام فأقل) باقية.
// بلا HTML خام ولا تقييم نصوص: النصوص عبر textContent والأنماط عبر CSSOM (متوافقة مع CSP الإنتاج). للقراءة فقط: لا تغيّر أي حالة ولا تمسّ src.
(function () {
  'use strict';
  if (window.__scdLicenseNotice) return;
  var N = window.SCDNotice, bridge = window.scd;
  if (!N || !bridge || typeof bridge.invoke !== 'function') return;
  var POLL_MS = 60000, PLACE_MS = 700, STORE = 'scd_license_notice_v1', Z = 2147483000;
  var SETTINGS_RE = /\/settings\/?$/, LOGOUT_LABEL = 'تسجيل الخروج', SETTINGS_ID = 'scd-settings-logout'; // 3.8.2: معرّف زر الخروج في صفحة الإعدادات فقط
  var COLORS = { ok: ['#0d0d0f', '#c9a24a'], info: ['#3a2f0b', '#e0b84c'], warn: ['#55280a', '#ff9f43'], urgent: ['#5c1111', '#ff6b6b'], expired: ['#5c1111', '#ff6b6b'] };
  var FONT = 'Cairo, "Segoe UI", Tahoma, Arial, sans-serif';
  var renewMsg = '', renewReady = false;
  var st = null, note = null, holder = null, hasContent = false, lastRef = null, lastContent = null, lastEl = null, modal = null;

  function mk(tag, css, text) {
    var e = document.createElement(tag);
    if (css) for (var k in css) e.style[k] = css[k];
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function store(v) {
    try { if (v === undefined) return window.localStorage.getItem(STORE); window.localStorage.setItem(STORE, v); } catch (e) { return null; }
    return null;
  }
  function ensureHolder() {
    if (holder) return;
    holder = mk('div', { direction: 'rtl', marginTop: '20px', marginBottom: '4px', fontFamily: FONT, fontSize: '13px' });
    holder.setAttribute('id', 'scd-license-notice');
  }
  function detach() { if (holder && holder.parentNode && holder.remove) holder.remove(); lastRef = null; lastContent = null; lastEl = null; }
  function clear() { hasContent = false; if (holder) holder.textContent = ''; detach(); if (modal && modal.remove) modal.remove(); modal = null; }
  function row(label, value) {
    var r = mk('div', { display: 'flex', justifyContent: 'space-between', gap: '16px', padding: '3px 0' });
    r.appendChild(mk('span', { color: '#9a9aa3' }, label));
    r.appendChild(mk('span', { color: '#f2f2f2', direction: 'ltr', unicodeBidi: 'plaintext' }, value || '—'));
    return r;
  }

  // ───────── تحديد موضع البطاقة داخل صفحة الإعدادات (بلا لمس src: المرجع هو زر «تسجيل الخروج») ─────────
  function onSettings() {
    try { var l = window.location; return !!(l && SETTINGS_RE.test(String(l.pathname || ''))); } catch (e) { return false; }
  }
  function shown(e) {
    try {
      if (!(e && e.getClientRects && e.getClientRects().length > 0)) return false;
      var cs = window.getComputedStyle ? window.getComputedStyle(e) : null;
      return !(cs && cs.visibility === 'hidden');
    } catch (x) { return false; }
  }
  function findLogout() {
    if (typeof document.querySelectorAll !== 'function') return null;
    var i, list;
    // 3.8.2: الرئيسية فيها زر خروج أيقونة فقط بنفس الوصف؛ لذا: (1) المعرّف الخاص بزر الإعدادات أولاً،
    // (2) ثم زر بالوصف نفسه بشرط أن يحمل نص «تسجيل الخروج» ظاهراً (زر الرئيسية أيقونة بلا نص فيُستبعد).
    try {
      var byId = typeof document.getElementById === 'function' ? document.getElementById(SETTINGS_ID) : null;
      if (byId && shown(byId)) return byId;
    } catch (x) { /* */ }
    list = document.querySelectorAll('[aria-label="' + LOGOUT_LABEL + '"]');
    for (i = 0; i < list.length; i++) {
      if (String(list[i].textContent || '').indexOf(LOGOUT_LABEL) === -1) continue; // زر أيقونة فقط (رأس الرئيسية)
      if (shown(list[i])) return list[i];
    }
    if (!onSettings()) return null; // الاحتياط النصي مقيَّد بمسار /settings
    list = document.querySelectorAll('div,span'); // احتياط: نص الزر نفسه
    for (i = 0; i < list.length; i++) {
      var t = list[i]; if (t.children && t.children.length) continue;
      if (String(t.textContent || '').trim() === LOGOUT_LABEL && shown(t)) return t;
    }
    return null;
  }
  function place() {
    try {
      if (!hasContent || !holder) { detach(); return; }
      if (holder.parentNode && lastContent && holder.parentNode === lastContent && lastRef && lastRef.parentNode === lastContent) { if (lastEl && shown(lastEl)) return; detach(); return; } // مستقرة؛ إن اختفى زر الخروج (تبويب مخفي) تُزال
      var el = findLogout(); if (!el) { detach(); return; }
      var scroller = null, n, cs;
      for (n = el.parentElement; n; n = n.parentElement) {
        cs = window.getComputedStyle ? window.getComputedStyle(n) : null;
        if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) { scroller = n; break; }
      }
      var content, ref = el;
      if (scroller) {
        content = scroller.firstElementChild || scroller;
        while (ref && ref.parentElement !== content) ref = ref.parentElement;
      } else { content = el.parentElement; }
      if (!content) { detach(); return; }
      if (!ref) ref = null;
      if (ref) content.insertBefore(holder, ref); else content.appendChild(holder);
      lastContent = content; lastRef = ref; lastEl = el;
    } catch (e) { /* لا يكسر الواجهة */ }
  }

  function render() {
    if (!st || st.allowed !== true) { clear(); return; }
    note = N.compute(st);
    if (note.level === 'none') { clear(); return; }
    ensureHolder();
    holder.textContent = '';
    var c = COLORS[note.level] || COLORS.ok;
    var p = mk('div', { background: 'rgba(148,163,255,0.06)', color: '#f2f2f2', border: '1px solid ' + c[1], borderRadius: '18px', padding: '14px 16px', textAlign: 'right' });
    p.setAttribute('role', 'status');
    var head = mk('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '8px' });
    head.appendChild(mk('span', { color: c[1], fontWeight: '700', fontSize: '15px' }, 'الترخيص'));
    head.appendChild(mk('span', { background: c[0], color: '#f2f2f2', border: '1px solid ' + c[1], borderRadius: '999px', padding: '3px 12px', fontSize: '12px' }, note.chip));
    p.appendChild(head);
    p.appendChild(mk('div', { color: c[1], fontWeight: '700', marginBottom: '4px' }, note.title));
    p.appendChild(mk('div', { lineHeight: '1.8', marginBottom: '8px' }, note.message));
    p.appendChild(row('المالك', st.ownerName));
    p.appendChild(row('رقم الترخيص', st.licenseId));
    p.appendChild(row('تاريخ التفعيل', N.formatDate(st.activatedAt)));
    p.appendChild(row('ينتهي في', note.expiry));
    p.appendChild(row('المتبقي', note.remaining));
    // 3.6.1: خيار «تجديد الترخيص» (اختيار ملف + فحص بنية فقط؛ لا يغيّر الترخيص الحالي).
    var rn = mk('button', { marginTop: '10px', marginLeft: '8px', background: c[1], color: '#111', border: '0', borderRadius: '8px', padding: '5px 14px', cursor: 'pointer', fontFamily: FONT, fontWeight: '700' }, 'تجديد الترخيص');
    var rr = mk('div', { color: '#9a9aa3', fontSize: '12px', marginTop: '6px', lineHeight: '1.7' }, renewMsg);
    rn.addEventListener('click', function () {
      rn.disabled = true;
      Promise.resolve(bridge.invoke('scd:license:renewal-select'))
        .then(function (r) {
          if (!r || r.outcome !== 'SELECTED') { renewReady = false; renewMsg = 'أُلغي الاختيار.'; return; }
          return Promise.resolve(bridge.invoke('scd:license:renewal-verify')).then(function (v) {
            renewReady = !!(v && v.outcome === 'VERIFIED');
            renewMsg = v && v.outcome === 'VERIFIED'
              ? 'الترخيص الجديد صحيح ومطابق لهذا الجهاز ومدته ' + v.license.durationDays + ' يوماً وينتهي في ' + N.formatDate(v.license.validUntil) + '. لم يُطبَّق بعد ولم يتغيّر ترخيصك الحالي.'
              : 'رُفض ملف الترخيص: ' + String((v && v.message) || 'سبب غير معروف');
          });
        })
        .catch(function (e) { renewReady = false; renewMsg = String((e && e.message) || 'فشل').replace(/^\[[A-Z_]+\]\s*/, ''); })
        .then(function () { rn.disabled = false; rr.textContent = renewMsg; });
    });
    if (st.renewalId) {
      var idBox = mk('input', { width: '100%', boxSizing: 'border-box', marginTop: '8px', background: '#17171a', color: '#f2f2f2', border: '1px solid #26262b', borderRadius: '8px', padding: '5px', fontSize: '11px', direction: 'ltr' });
      idBox.readOnly = true; idBox.value = st.renewalId;
      var cp = mk('button', { marginTop: '6px', background: 'transparent', color: '#f2f2f2', border: '1px solid #26262b', borderRadius: '8px', padding: '5px 14px', cursor: 'pointer', fontFamily: FONT }, '\u0646\u0633\u062e');
      cp.addEventListener('click', function () { idBox.select(); if (document.execCommand('copy')) cp.textContent = '\u062a\u0645 \u0627\u0644\u0646\u0633\u062e'; });
      p.appendChild(mk('div', { marginTop: '8px' }, '\u0645\u0639\u0631\u0651\u0641 \u0627\u0644\u062a\u062c\u062f\u064a\u062f (\u0623\u0631\u0633\u0644\u0647 \u0644\u0644\u0645\u0627\u0644\u0643)'));
      p.appendChild(idBox); p.appendChild(cp);
    }
    p.appendChild(rn);
    // 3.6.4: زر «تطبيق التجديد» يظهر فقط بعد تحقق ناجح؛ المدة تُضاف إلى تاريخ الانتهاء الحالي.
    if (renewReady) {
      var ap = mk('button', { marginTop: '10px', background: 'transparent', color: c[1], border: '1px solid ' + c[1], borderRadius: '8px', padding: '5px 14px', cursor: 'pointer', fontFamily: FONT, fontWeight: '700' }, 'تطبيق التجديد');
      ap.addEventListener('click', function () {
        ap.disabled = true;
        Promise.resolve(bridge.invoke('scd:license:renewal-apply'))
          .then(function (r) {
            renewMsg = r && r.outcome === 'APPLIED'
              ? 'تم التجديد: أُضيف ' + r.renewal.addedDays + ' يوماً إلى ترخيصك، وينتهي الآن في ' + N.formatDate(r.renewal.newUntil) + '.'
              : 'تعذّر التجديد: ' + String((r && r.message) || 'سبب غير معروف');
          })
          .catch(function (e) { renewMsg = String((e && e.message) || 'فشل').replace(/^\[[A-Z_]+\]\s*/, ''); })
          .then(function () { renewReady = false; refresh(); });
      });
      p.appendChild(ap);
    }
    p.appendChild(rr);
    holder.appendChild(p);
    hasContent = true;
    place();
  }

  // نافذة تنبيه مرة واحدة يومياً لكل مستوى عند اقتراب الانتهاء (3 أيام فأقل).
  function maybeModal() {
    if (modal || !note || (note.level !== 'warn' && note.level !== 'urgent')) return;
    var key = note.level + ':' + N.dayKey(Date.now());
    if (store() === key) return;
    var c = COLORS[note.level];
    modal = mk('div', { position: 'fixed', left: '0', top: '0', right: '0', bottom: '0', background: 'rgba(0,0,0,.72)', zIndex: String(Z + 1), display: 'flex', alignItems: 'center', justifyContent: 'center', direction: 'rtl', fontFamily: FONT });
    var card = mk('div', { background: '#0d0d0f', color: '#f2f2f2', border: '1px solid ' + c[1], borderRadius: '16px', padding: '24px 28px', maxWidth: '460px', width: '90vw', textAlign: 'right', lineHeight: '1.9' });
    card.setAttribute('role', 'alertdialog');
    card.appendChild(mk('div', { color: c[1], fontWeight: '700', fontSize: '18px', marginBottom: '8px' }, note.title));
    card.appendChild(mk('div', { fontSize: '26px', fontWeight: '700', margin: '4px 0 10px' }, 'المتبقي: ' + note.remaining));
    card.appendChild(mk('div', null, note.message));
    var ok = mk('button', { marginTop: '16px', background: c[1], color: '#111', border: '0', borderRadius: '10px', padding: '9px 22px', cursor: 'pointer', fontFamily: FONT, fontWeight: '700' }, 'حسناً، فهمت');
    var close = function () { store(key); if (modal && modal.remove) modal.remove(); modal = null; };
    ok.addEventListener('click', close);
    card.appendChild(ok);
    modal.appendChild(card);
    document.body.appendChild(modal);
    if (ok.focus) ok.focus();
  }

  function refresh() {
    try {
      return Promise.resolve(bridge.invoke('scd:license:status'))
        .then(function (s) { st = s; render(); maybeModal(); })
        .catch(function () { /* لا يكسر الواجهة */ });
    } catch (e) { return Promise.resolve(); }
  }
  window.__scdLicenseNotice = { refresh: refresh, place: place, version: '3.8.2' };
  document.addEventListener('keydown', function (e) { if (e && e.key === 'Escape' && modal && modal.remove) { modal.remove(); modal = null; } });
  window.addEventListener('focus', refresh);
  setInterval(refresh, POLL_MS);
  setInterval(place, PLACE_MS); // يتتبّع التنقل بين التبويبات (لا حدث تنقّل متاح بلا لمس src)
  refresh();
})();
