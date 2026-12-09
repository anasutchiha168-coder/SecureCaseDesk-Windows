'use strict';
// الجزء 3.2.1 — آلية التفعيل الأول (تصميم + منطق نقي قابل للاختبار).
// القواعد الثابتة:
//   1) العدّاد لا يبدأ عند التثبيت، ولا عند الإقلاع، ولا عند عرض شاشة الدخول.
//   2) العدّاد يبدأ فقط عند نجاح activate() — وهي النقطة الوحيدة التي تكتب سجل التفعيل.
//   3) لا تفعيل ثانٍ لنفس التثبيت: الاستدعاء المتكرر يُرجع السجل الأصلي دون أي كتابة.
//   4) فشل مغلق: لا مُتحقِّق (validateActivation) = لا تفعيل. تعذّر قراءة السجل = لا تفعيل.
// لا يعتمد هذا الملف على Electron ولا على القرص: التخزين الفعلي (3.2.5) والمعرّف (3.2.2) يُحقنان لاحقاً.
const { ScdError } = require('./errors.cjs');
const periodApi = require('./license-period.cjs'); // 3.2.4

const SCHEMA = 1;
const DEFAULT_PERIOD_DAYS = 30;

const PHASE = Object.freeze({
  NOT_ACTIVATED: 'NOT_ACTIVATED', // لم يحدث تفعيل ناجح — العدّاد لم يبدأ
  ACTIVE: 'ACTIVE',               // تم التفعيل — العدّاد بدأ من activatedAt
  PERIOD_INVALID: 'PERIOD_INVALID', // 3.2.4: تواريخ السجل لا تطابق معادلة المدة (تلاعب) — لا صلاحية
  UNREADABLE: 'UNREADABLE',       // تعذّرت قراءة السجل — لا يُمنح تفعيل جديد (تعالجه 3.2.6)
});

// أحداث لا تبدأ العدّاد أبداً (للتوثيق والاختبار):
const PASSIVE_EVENTS = Object.freeze(['install', 'launch', 'login-screen']);

const err = (code, msg) => new ScdError(code, msg);

function createActivationManager(opts = {}) {
  const { store, getInstallationId, validateActivation, logger, buildRecord } = opts; // 3.2.4: buildRecord اختياري
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (!store || typeof store.read !== 'function' || typeof store.createExclusive !== 'function') {
    throw err('INVALID_PAYLOAD', 'store يجب أن يوفّر read() و createExclusive()');
  }
  if (typeof getInstallationId !== 'function') throw err('INVALID_PAYLOAD', 'getInstallationId مطلوب');
  const log = (lvl, m) => { try { logger && logger[lvl] && logger[lvl](m); } catch { /* السجل لا يكسر التدفق */ } };

  // قراءة آمنة: null = لا سجل، كائن = سجل، يرمي STORE_UNREADABLE عند الفشل
  function readRecord() {
    let rec;
    try { rec = store.read(); } catch { throw err('STORE_UNREADABLE', 'تعذّرت قراءة سجل التفعيل'); }
    if (rec === null || rec === undefined) return null;
    if (typeof rec !== 'object' || typeof rec.installationId !== 'string' || typeof rec.activatedAt !== 'string'
      || !Number.isFinite(Date.parse(rec.activatedAt))) {
      throw err('STORE_UNREADABLE', 'سجل التفعيل غير صالح');
    }
    return rec;
  }

  // 3.2.4: سجل schema 2 يُضاف إليه تقييم الفترة (تواريخ + أيام متبقية). السجل القديم schema 1 كما كان.
  function activeView(rec) {
    const base = { phase: PHASE.ACTIVE, countdownStarted: true, activatedAt: rec.activatedAt, installationId: rec.installationId, periodDays: rec.durationDays !== undefined ? rec.durationDays : rec.periodDays };
    if (rec.schema !== 2) return base;
    try { return { ...base, period: periodApi.evaluatePeriod(rec, Number(now())) }; } catch {
      log('warn', 'license: period inconsistent');
      return { ...base, phase: PHASE.PERIOD_INVALID, period: null };
    }
  }

  const view = (rec) => (rec
    ? activeView(rec)
    : { phase: PHASE.NOT_ACTIVATED, countdownStarted: false, activatedAt: null, installationId: null, periodDays: DEFAULT_PERIOD_DAYS });

  function getStatus() {
    try { return Object.freeze(view(readRecord())); } catch {
      return Object.freeze({ phase: PHASE.UNREADABLE, countdownStarted: false, activatedAt: null, installationId: null, periodDays: DEFAULT_PERIOD_DAYS });
    }
  }

  // تسجيل حدث سلبي (تثبيت/إقلاع/شاشة دخول): يقرأ الحالة فقط ولا يكتب شيئاً مهما تكرر.
  function observe(event) {
    if (!PASSIVE_EVENTS.includes(event)) throw err('INVALID_PAYLOAD', 'حدث غير معروف أو لا يجوز أن يبدأ العدّاد');
    log('info', `license: observe ${event}`);
    return getStatus();
  }

  // تسلسل الاستدعاءات داخل العملية كي لا ينشأ تفعيلان متزامنان لنفس التثبيت.
  let chain = Promise.resolve();
  function activate(request) {
    const run = chain.then(() => doActivate(request));
    chain = run.catch(() => {});
    return run;
  }

  async function doActivate(request) {
    if (typeof validateActivation !== 'function') throw err('ACTIVATION_UNAVAILABLE', 'التفعيل غير متاح: لا يوجد مُتحقِّق');
    const id = getInstallationId();
    if (typeof id !== 'string' || id.length < 8) throw err('INSTALLATION_ID_INVALID', 'معرّف التثبيت غير صالح');

    const existing = readRecord();
    if (existing) {
      if (existing.installationId !== id) throw err('ACTIVATION_MISMATCH', 'سجل التفعيل يخص تثبيتاً آخر');
      log('info', 'license: activation already exists — unchanged');
      return Object.freeze({ outcome: 'ALREADY_ACTIVATED', status: Object.freeze(view(existing)) });
    }

    let ok = false;
    try { ok = (await validateActivation({ installationId: id, request })) === true; } catch { ok = false; }
    if (!ok) throw err('ACTIVATION_REJECTED', 'رُفض التفعيل');

    const t = Number(now());
    if (!Number.isFinite(t) || t <= 0) throw err('CLOCK_INVALID', 'الساعة غير صالحة');
    const activatedAt = new Date(t).toISOString();
    let record;
    if (typeof buildRecord === 'function') { // 3.2.4: سجل كامل بتواريخ محسوبة بالمعادلة الموحّدة؛ أي فشل قبل الكتابة = لا عدّاد
      record = buildRecord({ installationId: id, activatedAt, request });
      if (!record || record.installationId !== id || record.activatedAt !== activatedAt) throw err('RECORD_INVALID', 'السجل المبني لا يطابق التثبيت أو لحظة التفعيل');
    } else {
      record = { schema: SCHEMA, installationId: id, activatedAt, periodDays: DEFAULT_PERIOD_DAYS };
    }

    let created;
    try { created = store.createExclusive(record); } catch { throw err('STORE_UNREADABLE', 'تعذّرت كتابة سجل التفعيل'); }
    if (created !== true) { // سبقنا تفعيل آخر: نُرجع الأصل ولا نستبدله
      const winner = readRecord();
      if (winner && winner.installationId === id) return Object.freeze({ outcome: 'ALREADY_ACTIVATED', status: Object.freeze(view(winner)) });
      throw err('ACTIVATION_MISMATCH', 'سجل التفعيل يخص تثبيتاً آخر');
    }
    log('info', 'license: first activation completed');
    return Object.freeze({ outcome: 'ACTIVATED', status: Object.freeze(view(record)) });
  }

  return { getStatus, observe, activate };
}

module.exports = { createActivationManager, PHASE, PASSIVE_EVENTS, DEFAULT_PERIOD_DAYS, SCHEMA };
