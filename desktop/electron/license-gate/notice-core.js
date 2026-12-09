// الجزء 3.3 — منطق تنبيهات الترخيص (نقي: يعمل في Node وفي الصفحة، لا يلمس القرص ولا الشبكة).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SCDNotice = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var HOUR = 3600000, DAY = 86400000;
  var INFO_DAYS = 7, WARN_DAYS = 3; // أقل من يوم = عاجل
  var LEVEL = { NONE: 'none', OK: 'ok', INFO: 'info', WARN: 'warn', URGENT: 'urgent', EXPIRED: 'expired' };

  function plural(n, one, two, few, many) {
    if (n === 1) return one;
    if (n === 2) return two;
    return n + ' ' + (n >= 3 && n <= 10 ? few : many);
  }
  var daysText = function (n) { return plural(n, 'يوم واحد', 'يومان', 'أيام', 'يوماً'); };
  var hoursText = function (n) { return plural(n, 'ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة'); };

  function remainingText(ms) {
    if (!(ms > 0)) return 'منتهٍ';
    if (ms < DAY) return hoursText(Math.max(1, Math.ceil(ms / HOUR)));
    return daysText(Math.ceil(ms / DAY));
  }
  function levelOf(ms) {
    if (!(ms > 0)) return LEVEL.EXPIRED;
    if (ms <= DAY) return LEVEL.URGENT;
    if (ms <= WARN_DAYS * DAY) return LEVEL.WARN;
    if (ms <= INFO_DAYS * DAY) return LEVEL.INFO;
    return LEVEL.OK;
  }
  function formatDate(iso) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return '—';
    try { return new Date(t).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { dateStyle: 'long', timeStyle: 'short' }); } catch (e) { return new Date(t).toISOString(); }
  }
  function dayKey(ms) {
    var d = new Date(ms), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  var TITLES = {
    ok: 'الترخيص ساري', info: 'اقتراب انتهاء الترخيص', warn: 'تنبيه: الترخيص على وشك الانتهاء',
    urgent: 'تنبيه عاجل: ينتهي الترخيص خلال 24 ساعة', expired: 'انتهت صلاحية الترخيص',
  };

  // status = ناتج scd:license:status. الأيام المتبقية تأتي من العملية الرئيسية (remainingMs) ولا تُحسب من ساعة الواجهة.
  function compute(s) {
    s = s || {};
    var ms = typeof s.remainingMs === 'number' ? s.remainingMs : NaN;
    if (ms !== ms) return { level: LEVEL.NONE, remainingMs: null, remaining: '—', expiry: formatDate(s.validUntil), title: '', message: '', chip: '' };
    var level = levelOf(ms), expiry = formatDate(s.validUntil), remaining = remainingText(ms), message;
    if (level === LEVEL.EXPIRED) message = 'انتهى الترخيص في ' + expiry + '. بياناتك محفوظة ولم تُحذف، ويمكنك تصدير نسخة احتياطية منها.';
    else if (level === LEVEL.OK) message = 'ينتهي الترخيص في ' + expiry + '.';
    else message = 'ينتهي الترخيص في ' + expiry + '. المتبقي: ' + remaining + '. جدّد الترخيص قبل الانتهاء كي لا يتوقف الدخول إلى وظائف البرنامج؛ بياناتك محفوظة في كل الأحوال.';
    return {
      level: level, remainingMs: ms, remaining: remaining, expiry: expiry, title: TITLES[level], message: message,
      chip: level === LEVEL.EXPIRED ? 'الترخيص منتهٍ' : 'الترخيص: ' + remaining,
    };
  }

  return { compute: compute, levelOf: levelOf, remainingText: remainingText, daysText: daysText, hoursText: hoursText, formatDate: formatDate, dayKey: dayKey, LEVEL: LEVEL, INFO_DAYS: INFO_DAYS, WARN_DAYS: WARN_DAYS };
});
