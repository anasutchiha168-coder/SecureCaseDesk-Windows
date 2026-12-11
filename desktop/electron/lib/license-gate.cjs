'use strict';
// الجزء 3.2.7 — ربط التفعيل بتشغيل النظام (بوابة الترخيص). منطق نقي: لا Electron ولا قرص مباشرة.
// القواعد الثابتة:
//   1) القرار يُحسب في العملية الرئيسية فقط عند الإقلاع (restore 3.2.6 + evaluatePeriod 3.2.4) ولا تملكه الواجهة.
//   2) مسموح = سجل سليم + ضمن الفترة + الحالة ACTIVE. غير ذلك (لم يُفعَّل/منتهٍ/موقوف/تالف/تعذّر القراءة) = مرفوض.
//   3) الرفض يُطبَّق في ثلاث طبقات: البروتوكول يخدم شاشة التفعيل بدل الواجهة لأي مسار، والقنوات التشغيلية
//      (db/fs/print/share/secure/auth) ترجع LICENSE_REQUIRED، والتنقل إلى مصدر التطوير ممنوع. لا «واجهة أخرى» تتجاوزه.
//   4) حماية البيانات: البوابة لا تحذف ولا تعدّل أي بيانات؛ scd:db:close مسموح دائماً لإغلاق القاعدة بسلام،
//      وعند الانتهاء أثناء الجلسة تُغلق الاتصالات بشكل نظيف (SQLite يحفظ ما اكتمل ويتراجع عن غير المكتمل).
//   5) فشل مغلق: أي استثناء أثناء التقييم = رفض (STORE_ERROR)، ولا تُمنح صلاحية افتراضياً.
//   6) أسماء التخزين الآمن المحجوزة للترخيص لا تصل إليها الواجهة (LICENSE_RESERVED) حتى وهي مفعّلة.
const { ScdError } = require('./errors.cjs');
const periodApi = require('./license-period.cjs');
const { STATE: RS } = require('./license-restore.cjs');
const BM = require('./license-binding-verify.cjs').MESSAGES; // الجزء 3.7.3.4.3

const REASON = Object.freeze({
  OK: 'OK', NOT_ACTIVATED: 'NOT_ACTIVATED', EXPIRED: 'EXPIRED', SUSPENDED: 'SUSPENDED', REVOKED: 'REVOKED',
  PERIOD_INVALID: 'PERIOD_INVALID', RECOVERY_REQUIRED: 'RECOVERY_REQUIRED', STORE_ERROR: 'STORE_ERROR',
  CLOCK_ROLLBACK: 'CLOCK_ROLLBACK',
  VERSION_NOT_ALLOWED: 'VERSION_NOT_ALLOWED',
  BINDING_MISMATCH: 'BINDING_MISMATCH', BINDING_TAMPERED: 'BINDING_TAMPERED', BINDING_ORPHAN: 'BINDING_ORPHAN', BINDING_CHECK_FAILED: 'BINDING_CHECK_FAILED', // 3.7.3.4.3
});
const MESSAGES = Object.freeze({
  CLOCK_ROLLBACK: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. اضبط التاريخ والوقت ثم اضغط إعادة المحاولة. بياناتك محفوظة.',
  OK: 'الترخيص صالح.',
  VERSION_NOT_ALLOWED: 'إصدار البرنامج هذا غير مشمول بالترخيص. بياناتك محفوظة؛ استورد ترخيصاً يشمل هذا الإصدار أو شغّل إصداراً مصرحاً به.',
  NOT_ACTIVATED: 'البرنامج غير مُفعَّل بعد. أكمل التفعيل الأول للدخول.',
  EXPIRED: 'انتهت صلاحية الترخيص. بياناتك محفوظة ولم تُحذف؛ تواصل مع مالك البرنامج للتجديد.',
  SUSPENDED: 'الترخيص موقوف. بياناتك محفوظة؛ تواصل مع مالك البرنامج.',
  REVOKED: 'الترخيص ملغى. بياناتك محفوظة؛ تواصل مع مالك البرنامج.',
  PERIOD_INVALID: 'بيانات مدة الترخيص غير متسقة (عبث محتمل). لا يُمنح تشغيل ولا فترة جديدة؛ يلزم استرداد إداري.',
  RECOVERY_REQUIRED: 'بيانات التفعيل محذوفة أو تالفة. لا تُمنح فترة جديدة؛ أنشئ طلب استرداد وأرسله لمالك البرنامج.',
  STORE_ERROR: 'تعذّر التحقق من الترخيص على هذا الجهاز. لم يُحذف شيء من بياناتك؛ راجع مالك البرنامج.',
  BINDING_MISMATCH: BM.LICENSE_BINDING_MISMATCH,
  BINDING_TAMPERED: BM.LICENSE_BINDING_TAMPERED,
  BINDING_ORPHAN: BM.LICENSE_BINDING_ORPHAN,
  BINDING_CHECK_FAILED: BM.BINDING_CHECK_FAILED,
});
// 3.7.3.4.3: حالة المُتحقِّق ← سبب الرفض في البوابة (أي حالة غير معروفة = BINDING_CHECK_FAILED، فشل مغلق)
const BINDING_REASON = Object.freeze({
  LICENSE_BINDING_MISMATCH: REASON.BINDING_MISMATCH, LICENSE_BINDING_ORPHAN: REASON.BINDING_ORPHAN,
  LICENSE_BINDING_TAMPERED: REASON.BINDING_TAMPERED, LICENSE_BINDING_DELETED: REASON.BINDING_TAMPERED,
  LICENSE_BINDING_ROLLBACK: REASON.BINDING_TAMPERED, LICENSE_BINDING_INVALID: REASON.BINDING_TAMPERED,
});

// قنوات لا علاقة لها بالبيانات: متاحة دائماً (شاشة التفعيل تحتاجها).
const OPEN_CHANNELS = Object.freeze([
  'scd:app:info', 'scd:app:reload', 'scd:app:relaunch',
  'scd:window:minimize', 'scd:window:toggle-maximize', 'scd:window:close', 'scd:window:state',
]);
// وظائف قاعدة البيانات الضرورية لحماية البيانات: لا تُعطَّل أبداً.
const DATA_PROTECTION_CHANNELS = Object.freeze(['scd:db:close']);
const LICENSE_PREFIX = 'scd:license:';
const SECURE_CHANNELS = Object.freeze(['scd:secure:get', 'scd:secure:set', 'scd:secure:remove']);
const isReservedSecureName = (n) => typeof n === 'string' && (n === 'scd_installation_id' || n.startsWith('scd_license'));
const MAX_TIMER = 2147483647; // حد setTimeout (~24.8 يوماً)؛ يُعاد التسليح بعده

const deny = (reason, extra = {}) => Object.freeze({ allowed: false, reason, until: null, record: null, period: null, canActivate: false, canRequestRecovery: false, code: null, ...extra });

function createLicenseGate(opts = {}) {
  const { restore, activation, logger, clock } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const getDisplayCode = typeof opts.getDisplayCode === 'function' ? opts.getDisplayCode : () => null;
  const timers = opts.timers || { set: setTimeout, clear: clearTimeout };
  if (!restore || typeof restore.restore !== 'function') throw new ScdError('INVALID_PAYLOAD', 'restore مطلوب (3.2.6)');
  if (!activation || typeof activation.activate !== 'function') throw new ScdError('INVALID_PAYLOAD', 'activation مطلوب (3.2.1)');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const listeners = new Set(typeof opts.onChange === 'function' ? [opts.onChange] : []);
  let decision = null;
  let timer = null;
  let watching = false;

  function compute() {
    let r;
    try { r = restore.restore(); } catch (e) { return deny(REASON.STORE_ERROR, { code: e && e.code ? e.code : 'STORE_UNREADABLE' }); }
    if (!r || typeof r !== 'object') return deny(REASON.STORE_ERROR, { code: 'STORE_UNREADABLE' });
    if (r.state === RS.NOT_ACTIVATED) return deny(REASON.NOT_ACTIVATED, { canActivate: r.canActivate === true });
    if (r.state === RS.RECOVERY_REQUIRED) return deny(REASON.RECOVERY_REQUIRED, { code: r.code, canRequestRecovery: true });
    if (r.state !== RS.RESTORED && r.state !== RS.RESTORED_REPAIRED) return deny(REASON.STORE_ERROR, { code: r.code || 'STORE_UNREADABLE' });
    const record = r.record;
    if (typeof opts.bindingCheck === 'function') { // 3.7.3.4.3: الترخيص يجب أن يطابق معرّف هذا التثبيت وسجل الربط
      let bc; try { bc = opts.bindingCheck(record); } catch (e) { bc = { ok: false, status: 'BINDING_CHECK_FAILED', code: (e && e.code) || 'BINDING_CHECK_FAILED' }; }
      if (!bc || bc.ok !== true) return deny(BINDING_REASON[bc && bc.status] || REASON.BINDING_CHECK_FAILED, { code: (bc && bc.code) || 'BINDING_CHECK_FAILED', record, canRequestRecovery: true });
    }
    let time = Number(now());
    if (clock) {
      const c = clock.check(Date.parse(record.activatedAt));
      if (!c.ok) return deny(REASON.CLOCK_ROLLBACK, { code: c.code, record });
      time = c.time;
    }
    let p;
    try { p = periodApi.evaluatePeriod(record, time); } catch (e) {
      return deny(REASON.PERIOD_INVALID, { code: e && e.code ? e.code : 'PERIOD_TAMPERED', record, canRequestRecovery: true });
    }
    if (record.status === 'REVOKED') return deny(REASON.REVOKED, { record, period: p });
    if (record.status === 'SUSPENDED') return deny(REASON.SUSPENDED, { record, period: p });
    if (p.state !== periodApi.STATE.ACTIVE || record.status !== 'ACTIVE' || p.usable !== true) return deny(REASON.EXPIRED, { record, period: p });
    // 3.6.7: رفض التشغيل بإصدار خارج الترخيص (الحقل موقَّع من المالك ومحفوظ في الخزنة)
    if (opts.appVersion && !require('./license-versions.cjs').allows(record.allowedVersion, opts.appVersion)) return deny(REASON.VERSION_NOT_ALLOWED, { record, period: p });
    return Object.freeze({ allowed: true, reason: REASON.OK, until: Date.parse(p.validUntil), record, period: p, canActivate: false, canRequestRecovery: false, code: null, repaired: r.state === RS.RESTORED_REPAIRED });
  }

  function emit(prev, next) {
    for (const fn of listeners) { try { fn(next, prev); } catch (e) { log('error', 'license-gate: onChange failed: ' + (e && e.message)); } }
  }

  // يعيد الحساب من القرص. يُبلغ المستمعين فقط إذا تغيّر «مسموح/مرفوض».
  function refresh() {
    const prev = decision;
    let next;
    try { next = compute(); } catch (e) { next = deny(REASON.STORE_ERROR, { code: e && e.code ? e.code : 'INTERNAL' }); }
    decision = next;
    if (!prev || prev.allowed !== next.allowed || prev.reason !== next.reason) log(next.allowed ? 'info' : 'warn', `license-gate: ${next.reason}${next.code ? ' (' + next.code + ')' : ''}`);
    if (prev && prev.allowed !== next.allowed) emit(prev, next);
    if (watching) arm();
    return next;
  }

  // فحص رخيص في كل طلب: لا قرص، فقط مقارنة الوقت بنهاية الفترة المحسوبة عند الإقلاع.
  function isAllowed() {
    if (!decision) refresh();
    if (decision.allowed && !(Number(now()) < decision.until)) refresh(); // انتهت الفترة أثناء الجلسة
    if (decision.allowed && clock && !clock.tick()) refresh();
    return decision.allowed === true;
  }

  function arm() {
    if (timer) { timers.clear(timer); timer = null; }
    if (!decision || !decision.allowed) return;
    const ms = Math.max(1000, Math.min(clock ? 300000 : MAX_TIMER, decision.until - Number(now()) + 500));
    timer = timers.set(() => { timer = null; refresh(); }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function watch() { watching = true; arm(); }
  function stop() { watching = false; if (timer) { timers.clear(timer); timer = null; } }

  function guardChannel(channel) {
    if (typeof channel !== 'string') throw new ScdError('LICENSE_REQUIRED', MESSAGES.STORE_ERROR);
    if (channel.startsWith(LICENSE_PREFIX) || OPEN_CHANNELS.includes(channel) || DATA_PROTECTION_CHANNELS.includes(channel)) return;
    if (isAllowed()) return;
    throw new ScdError('LICENSE_REQUIRED', MESSAGES[decision.reason] || MESSAGES.STORE_ERROR);
  }
  function guardPayload(channel, payload) {
    if (SECURE_CHANNELS.includes(channel) && payload && typeof payload === 'object' && isReservedSecureName(payload.name)) {
      log('warn', 'license-gate: blocked renderer access to reserved secure name');
      throw new ScdError('LICENSE_RESERVED', 'هذا العنصر محجوز لنظام الترخيص');
    }
  }

  // 3.3: الأيام المتبقية تُحسب عند كل طلب من السجل المعتمد (بلا قرص)، لا من لحظة الإقلاع فتبقى صحيحة في الجلسات الطويلة.
  function livePeriod(d) {
    if (!d.allowed || !d.record) return d.period;
    try { return periodApi.evaluatePeriod(d.record, Number(now())); } catch { return d.period; }
  }

  // ما تراه الواجهة: لا مفاتيح ولا مسارات ولا معرّف تثبيت خام.
  function status() {
    if (!decision || decision.reason === REASON.CLOCK_ROLLBACK) refresh();
    isAllowed();
    const d = decision;
    let displayCode = null; try { displayCode = getDisplayCode(); } catch { displayCode = null; }
    const p = livePeriod(d);
    return Object.freeze({
      allowed: d.allowed, reason: d.reason, message: MESSAGES[d.reason] || MESSAGES.STORE_ERROR, code: d.code,
      canActivate: d.canActivate, canRequestRecovery: d.canRequestRecovery, displayCode,
      canExportData: !d.allowed && d.reason !== REASON.NOT_ACTIVATED, // 3.3: التصدير لا يُمنع بسبب الترخيص
      licenseId: d.record ? d.record.licenseId : null, ownerName: d.record ? d.record.ownerName : null,
      activatedAt: d.record ? d.record.activatedAt : null, validUntil: p ? p.validUntil : (d.record ? d.record.validUntil : null),
      durationDays: d.record ? d.record.durationDays : null, remainingDays: p ? p.remainingDays : null, remainingMs: p ? p.remainingMs : null,
    });
  }

  // التفعيل الأول من شاشة البوابة. activate() في 3.2.1 يمنع التكرار ويرفض أي سجل تالف.
  async function activate(request) {
    const before = refresh();
    if (before.allowed) return Object.freeze({ outcome: 'ALREADY_ACTIVATED', status: status() });
    if (before.reason !== REASON.NOT_ACTIVATED || before.canActivate !== true) {
      throw new ScdError('ACTIVATION_NOT_ALLOWED', MESSAGES[before.reason] || MESSAGES.STORE_ERROR);
    }
    const out = await activation.activate(request);
    refresh();
    return Object.freeze({ outcome: out.outcome, status: status() });
  }

  function observe(event) { try { activation.observe && activation.observe(event); } catch { /* قراءة فقط */ } }
  const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  return { refresh, isAllowed, guardChannel, guardPayload, status, activate, observe, watch, stop, onChange, current: () => decision, renewalId: () => (decision && decision.record ? decision.record.installationId : null) };
}

// بوابة مغلقة دائماً (عند تعذّر بناء خدمة الترخيص نفسها): فشل مغلق دون كسر الإقلاع.
function createLockedGate(code = 'LICENSE_INIT_FAILED') {
  const d = deny(REASON.STORE_ERROR, { code });
  return {
    refresh: () => d, isAllowed: () => false, current: () => d, watch() {}, stop() {}, observe() {}, onChange: () => () => {},
    guardChannel(channel) {
      if (typeof channel === 'string' && (channel.startsWith(LICENSE_PREFIX) || OPEN_CHANNELS.includes(channel) || DATA_PROTECTION_CHANNELS.includes(channel))) return;
      throw new ScdError('LICENSE_REQUIRED', MESSAGES.STORE_ERROR);
    },
    guardPayload() {},
    status: () => Object.freeze({ allowed: false, reason: d.reason, message: MESSAGES.STORE_ERROR, code, canActivate: false, canRequestRecovery: false, displayCode: null, licenseId: null, ownerName: null, activatedAt: null, validUntil: null, durationDays: null, remainingDays: null, remainingMs: null, canExportData: true }),
    activate: async () => { throw new ScdError('ACTIVATION_NOT_ALLOWED', MESSAGES.STORE_ERROR); },
  };
}

module.exports = {
  createLicenseGate, createLockedGate, isReservedSecureName,
  REASON, MESSAGES, OPEN_CHANNELS, DATA_PROTECTION_CHANNELS, LICENSE_PREFIX,
};
