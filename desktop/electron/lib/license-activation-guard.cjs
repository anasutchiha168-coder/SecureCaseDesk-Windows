'use strict';
// الجزء 3.7.3.4.4 — منع إعادة بدء الفترة المجانية ومعالجة فقدان بيانات التفعيل.
// المبدأ: خزنة الترخيص الفارغة (NONE) لا تعني «تثبيتاً أول» إلا إذا غابت معها كل آثار تفعيل سابق.
// يفحص هذا الحارس آثاراً مستقلة عن الخزنة (قراءة فقط، لا يكتب ولا يحذف ولا يغيّر شيئاً):
//   - سجل الربط 3.7.3.4.2 (سجل سليم، أو تالف/محذوف/متراجع مع بقاء مرساته) — ويحمل تاريخ التفعيل الأول.
//   - دفتر التجديدات 3.6.4 (أي قيد، أو دفتر تالف/محذوف).
//   - بقايا ملفات لا تُنشأ إلا بعد تفعيل: license-hint.json وlicense-backups وlicense-quarantine وlicense-binding-history.
// أي أثر = الخزنة تُعامَل كمحذوفة (LICENSE_DELETED) فتدخل مسار الاسترداد الإداري الموجود (3.2.6): لا تفعيل ولا فترة جديدة.
// فشل مغلق: تعذّر فحص أحد المصادر يُحسب أثراً. النتيجة لا تحمل مسارات ولا معرّفات.
// حد معلن: من يحذف كل الآثار معاً (الخزنة والربط والدفتر والمراسي والتخزين الدائم ومعرّف التثبيت) يظهر كتثبيت جديد؛ لا يمنعه أي تصميم محلي.
// خارج النطاق: الاسترداد الإداري نفسه وإعادة الربط (3.7.3.4.5).
const fs = require('node:fs');
const path = require('node:path');

const TRACE_NAMES = Object.freeze(['license-hint.json', 'license-backups', 'license-quarantine', 'license-binding-history']);
const MESSAGE = 'وُجد أثر لتفعيل أو ترخيص سابق على هذا الجهاز بينما سجل الترخيص مفقود. لا يُمنح تفعيل جديد ولا فترة مجانية جديدة؛ بياناتك محفوظة ولم يُحذف شيء. أنشئ طلب استرداد وأرسله لمالك البرنامج.';

function createActivationGuard(opts = {}) {
  const { binding, ledger, logger } = opts;
  const dirs = Array.isArray(opts.dirs) ? opts.dirs.filter((d) => typeof d === 'string' && d) : [];
  const fsImpl = opts.fsImpl || fs;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (!binding || typeof binding.inspect !== 'function') throw new TypeError('binding مطلوب (3.7.3.4.2)');
  if (dirs.length === 0) throw new TypeError('dirs مطلوبة');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  let lastSig = null;

  function check() {
    const evidence = []; let firstActivatedAt = null;
    try {
      const b = binding.inspect();
      if (b && b.binding) { evidence.push('BINDING_RECORD'); firstActivatedAt = b.binding.firstActivatedAt || null; }
    } catch (e) { evidence.push((e && e.code) || 'BINDING_CHECK_FAILED'); }
    if (ledger && typeof ledger.inspect === 'function') {
      try { const l = ledger.inspect(); if (l && l.entries && l.entries.length > 0) evidence.push('LEDGER_ENTRIES'); } catch (e) { evidence.push((e && e.code) || 'LEDGER_CHECK_FAILED'); }
    }
    for (const d of dirs) {
      for (const n of TRACE_NAMES) {
        try { if (fsImpl.existsSync(path.join(d, n))) evidence.push('TRACE_' + n.toUpperCase().replace(/[^A-Z]+/g, '_')); } catch { evidence.push('TRACE_CHECK_FAILED'); }
      }
    }
    const uniq = [...new Set(evidence)];
    const blocked = uniq.length > 0;
    const sig = uniq.join(',');
    if (sig !== lastSig) { if (blocked) log('warn', `license-activation-guard: BLOCKED (${sig})`); lastSig = sig; }
    return Object.freeze({
      blocked, code: blocked ? 'LICENSE_DELETED' : null, message: blocked ? MESSAGE : null, evidence: Object.freeze(uniq),
      firstActivatedAt, canActivate: !blocked, checkedAt: new Date(Number(now())).toISOString(),
    });
  }
  return { check };
}

module.exports = { createActivationGuard, TRACE_NAMES, MESSAGE };
