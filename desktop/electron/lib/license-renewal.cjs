'use strict';
// الجزء 3.6.4 — تطبيق التجديد المبكر (قبل انتهاء الصلاحية).
// الجزء 3.6.5 — تطبيق التجديد بعد انتهاء الصلاحية (المسار المستقل الذي كان مُعطَّلاً في 3.6.4).
// سياستان، يختار بينهما المدير تلقائياً حسب حالة الترخيص الحالي لحظة التطبيق (لا يختارها المستخدم):
//   EARLY        (STACK_ON_CURRENT_EXPIRY): الترخيص ساري ← المدة الجديدة تُضاف إلى تاريخ الانتهاء الحالي فلا تضيع الأيام المتبقية.
//                newUntil = activatedAt + (durationDays الحالية + durationDays الترخيص الجديد) × 24 ساعة.
//   AFTER_EXPIRY (RESTART_FROM_RENEWAL): الترخيص منتهٍ ← المدة الجديدة تبدأ من لحظة التجديد؛ الأيام بين الانتهاء والتجديد لا تُحتسب.
//                elapsed = floor((الوقت الموثوق − activatedAt) ÷ يوم) ؛ newUntil = activatedAt + (elapsed + durationDays الجديدة) × 24 ساعة
//                ← المدة الممنوحة من لحظة التجديد لا تتجاوز أبداً المدة الموقَّعة في الترخيص (التقريب لحدّ اليوم في دورة التفعيل).
//   في الحالتين تبقى معادلة 3.2.4 الوحيدة صحيحة (activatedAt ثابت، durationDays عدد صحيح)، ولا تُقبل أي قيمة من المستخدم:
//   لا يُقرأ من الترخيص إلا مدته (الموقَّعة) وإصداره المسموح ومعرّفه.
// الترتيب الإلزامي (لا يُستبدل السجل إلا بعد نجاح كل ما قبله): تحقق كامل ← حالة الترخيص الحالي ← منع التكرار (سلامة الدفتر) ←
//   حساب السجل الجديد ← نسخة احتياطية ← استبدال ذرّي في الخزنة ← تسجيل في الدفتر. أي فشل قبل الاستبدال لا يغيّر شيئاً.
// 3.6.5: لا يمسّ هذا الملف قاعدة البيانات ولا المرفقات ولا السجلات؛ يكتب فقط في الخزنة والدفتر ومجلد license-backups.
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const P = require('./license-period.cjs');
const R = require('./license-record.cjs');

const POLICY = 'STACK_ON_CURRENT_EXPIRY';
const POLICY_AFTER_EXPIRY = 'RESTART_FROM_RENEWAL';
const MODE = Object.freeze({ EARLY: 'EARLY', AFTER_EXPIRY: 'AFTER_EXPIRY' });
const LEDGER_KIND = Object.freeze({ EARLY: 'RENEWAL', AFTER_EXPIRY: 'RENEWAL_AFTER_EXPIRY' });
const KEEP_BACKUPS = 20;
// 3.6.9: الاسترداد الإداري لدفتر التجديدات = ترخيص موقَّع من المالك، معرّفه يبدأ بـ RECOVERY- وتاريخ بدايته خلال 7 أيام.
const RECOVERABLE_LEDGER = Object.freeze(['LEDGER_TAMPERED', 'LEDGER_DELETED', 'LEDGER_ROLLBACK']);
const RECOVERY_RE = /^RECOVERY-/;
const RECOVERY_WINDOW_DAYS = 7;
const err = (code, msg) => new ScdError(code, msg);

function createRenewalManager(opts = {}) {
  const { vault, ledger, verify, logger, records, backupDir } = opts;
  const clock = opts.clock || null;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const fsImpl = opts.fsImpl || fs;
  if (!vault || typeof vault.inspect !== 'function' || typeof vault.replace !== 'function') throw err('INVALID_PAYLOAD', 'vault مطلوب');
  if (!ledger || typeof ledger.inspect !== 'function') throw err('INVALID_PAYLOAD', 'ledger مطلوب');
  if (typeof verify !== 'function') throw err('INVALID_PAYLOAD', 'verify مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };

  // نسخة احتياطية خام (مشفّرة كما هي في الخزنة) قبل أي استبدال. فشلها يوقف التجديد.
  function backup(rev, atMs) {
    if (!backupDir) throw err('RENEWAL_BACKUP_FAILED', 'مسار النسخ الاحتياطية للترخيص غير مُعدّ');
    try {
      const slots = {};
      for (const s of records || []) { try { if (s.available()) { const t = s.read(); if (t) slots[s.name] = String(t); } } catch { /* موضع تالف لا يوقف النسخ */ } }
      if (!Object.keys(slots).length) throw new Error('no-slots');
      fsImpl.mkdirSync(backupDir, { recursive: true });
      const name = `pre-renewal-${new Date(atMs).toISOString().replace(/[:.]/g, '-')}-rev${rev}.json`;
      const file = path.join(backupDir, name); const tmp = `${file}.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify({ v: 1, at: new Date(atMs).toISOString(), rev, slots }), 'utf8');
      fsImpl.renameSync(tmp, file);
      const all = fsImpl.readdirSync(backupDir).filter((n) => /^pre-renewal-.*\.json$/.test(n)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) { try { fsImpl.unlinkSync(path.join(backupDir, old)); } catch { /* لا يوقف */ } }
      return name;
    } catch (e) {
      if (e instanceof ScdError) throw e;
      throw err('RENEWAL_BACKUP_FAILED', 'تعذّر أخذ نسخة احتياطية من بيانات الترخيص؛ لم يُغيَّر شيء');
    }
  }

  // الخطة: كل الفحوص والحساب دون أي كتابة على الخزنة أو الدفتر. يرمي ScdError عند أي رفض.
  function plan(text) {
    // 1) التحقق الكامل (توقيع/مفتاح مدمج/تثبيت/تواريخ/إصدار) — يُعاد وقت التطبيق ولا يُعتمد على تحقق سابق
    const v = verify(text);
    const lic = v.record;
    // 2) حالة الترخيص الحالي
    const cur = vault.inspect(); // يرمي عند التلف/الحذف/التراجع
    if (cur.state === 'NONE' || !cur.record) throw err('RENEWAL_NOT_ACTIVATED', 'لا يوجد ترخيص مُفعَّل لتجديده؛ أكمل التفعيل أولاً.');
    const rec = cur.record;
    if (rec.status !== R.STATUS.ACTIVE) throw err('RENEWAL_NOT_ALLOWED', 'حالة الترخيص الحالي لا تسمح بالتجديد؛ تواصل مع مالك البرنامج.');
    // الوقت الموثوق: لا يُعتمد على ساعة الجهاز وحدها (حارس الساعة يرفض التراجع ويأخذ أعلى وقت شوهد)
    let t = Number(now());
    if (clock) { const c = clock.check(Date.parse(rec.activatedAt)); if (!c.ok) throw err('CLOCK_ROLLBACK', 'تاريخ الجهاز أقدم من آخر استخدام؛ اضبط التاريخ والوقت.'); t = c.time; }
    const ev = P.evaluatePeriod(rec, t); // يرمي PERIOD_TAMPERED
    // 3) منع التكرار: الدفتر المحمي + الترخيص الحالي (يرمي LEDGER_* عند العبث فيُوقف التجديد)
    let led; let recovering = false;
    try { led = ledger.inspect(); } catch (e) {
      const fresh = Math.abs(t - Date.parse(lic.activatedAt)) <= RECOVERY_WINDOW_DAYS * P.DAY_MS;
      if (!RECOVERABLE_LEDGER.includes(e && e.code) || !RECOVERY_RE.test(lic.licenseId) || !fresh) throw e;
      recovering = true; led = { entries: [] };
    }
    // بعد الاسترداد: كل ترخيص أقدم من ترخيص الاسترداد مرفوض (لأن تاريخ استخدامه ضاع)
    if (led.entries.some((e) => e.kind === 'LEDGER_RECOVERY' && Date.parse(lic.activatedAt) < Date.parse(e.previousUntil))) throw err('LICENSE_SUPERSEDED', 'هذا الترخيص أقدم من آخر استرداد إداري؛ اطلب ترخيصاً جديداً من مالك البرنامج.');
    if (lic.licenseId === rec.licenseId || led.entries.some((e) => e.licenseId === lic.licenseId)) throw err('LICENSE_ALREADY_APPLIED', 'هذا الترخيص طُبِّق مسبقاً ولا يمكن تطبيقه مرة أخرى.');
    // 4) حساب السجل الجديد حسب الحالة
    const start = Date.parse(rec.activatedAt);
    let mode; let totalDays; let lapsedDays = 0;
    if (ev.state === P.STATE.ACTIVE) {
      mode = MODE.EARLY;
      totalDays = rec.durationDays + lic.durationDays;
    } else {
      mode = MODE.AFTER_EXPIRY;
      const elapsedDays = Math.floor((t - start) / P.DAY_MS);
      if (!Number.isInteger(elapsedDays) || elapsedDays < rec.durationDays) throw err('PERIOD_TAMPERED', 'بيانات مدة الترخيص غير متسقة مع الوقت الحالي');
      lapsedDays = elapsedDays - rec.durationDays;
      totalDays = elapsedDays + lic.durationDays;
    }
    if (totalDays > R.MAX_DAYS) throw err('RENEWAL_TOTAL_TOO_LONG', `مجموع المدة (${totalDays} يوماً) يتجاوز الحد الأقصى ${R.MAX_DAYS} يوماً.`);
    const p = P.computePeriod(rec.activatedAt, totalDays);
    const next = R.createRecord({ ...rec, licenseId: lic.licenseId, validUntil: p.validUntil, durationDays: totalDays, allowedVersion: lic.allowedVersion });
    P.verifyPeriod(next);
    if (mode === MODE.AFTER_EXPIRY) {
      // حارس إضافي: الترخيص الجديد يجب أن يكون سارياً الآن، ولا يمنح أكثر من مدته الموقَّعة بدءاً من لحظة التجديد.
      const left = Date.parse(next.validUntil) - t;
      if (!(left > 0) || left > lic.durationDays * P.DAY_MS) throw err('RENEWAL_PERIOD_INVALID', 'تعذّر حساب فترة التجديد بصورة صحيحة؛ لم يُغيَّر شيء');
    }
    return { cur, rec, lic, next, mode, totalDays, lapsedDays, t, recovering };
  }

  const policyOf = (mode) => (mode === MODE.AFTER_EXPIRY ? POLICY_AFTER_EXPIRY : POLICY);

  // 3.6.5: معاينة ما سيحدث عند التطبيق (للواجهة) دون أي كتابة على الخزنة أو الدفتر.
  function preview(text) {
    const x = plan(text);
    return Object.freeze({
      mode: x.mode, policy: policyOf(x.mode), licenseId: x.lic.licenseId, addedDays: x.lic.durationDays, lapsedDays: x.lapsedDays,
      totalDays: x.totalDays, previousUntil: x.rec.validUntil, newUntil: x.next.validUntil,
      remainingDays: P.evaluatePeriod(x.next, x.t).remainingDays,
    });
  }

  // text: نص ملف الترخيص كما اختاره المستخدم. meta.fileSha256: بصمة الملف (للتدقيق فقط).
  function apply(text, meta = {}) {
    const x = plan(text);
    const { cur, rec, lic, next, mode, totalDays, lapsedDays } = x;
    // 5) نسخة احتياطية ثم 6) الاستبدال الذرّي (الخزنة تزيد rev وتحدّث المراسي)
    const backupName = backup(cur.rev, Number(now()));
    // 3.6.9: previousUntil في قيد الاسترداد = تاريخ بداية ترخيص الاسترداد (الحد الأدنى للتراخيص المقبولة بعده)
    if (x.recovering) ledger.reset({ kind: 'LEDGER_RECOVERY', licenseId: 'LEDGER-RESET', previousUntil: lic.activatedAt });
    // 3.6.9: لا يُستبدل الترخيص الحالي قبل التأكد من تسجيل معرّفه، وإلا أمكن إعادة تطبيقه لاحقاً
    if (!/^TRIAL-/.test(rec.licenseId) && !ledger.has(rec.licenseId)) ledger.append({ kind: 'BACKFILL', licenseId: rec.licenseId, newUntil: rec.validUntil });
    vault.replace(next, { renewal: true });
    const after = vault.inspect();
    // 7) تسجيل في الدفتر. فشله بعد نجاح الاستبدال لا يُلغي التجديد؛ الترخيص الحالي يمنع التكرار الفوري ويُسجَّل لاحقاً.
    let entry = null; let ledgerWarning = null;
    try {
      entry = ledger.append({ kind: LEDGER_KIND[mode], licenseId: lic.licenseId, fileSha256: meta.fileSha256 || null, previousUntil: rec.validUntil, newUntil: next.validUntil, addedDays: lic.durationDays, totalDays, vaultRev: after.rev });
    } catch (e) { ledgerWarning = e && e.code ? e.code : 'LEDGER_WRITE_FAILED'; log('error', 'license-renewal: ledger append failed after apply (' + ledgerWarning + ')'); }
    log('info', 'license-renewal: applied (' + mode + ')');
    return Object.freeze({
      policy: policyOf(mode), mode, licenseId: lic.licenseId, addedDays: lic.durationDays, lapsedDays, totalDays,
      previousUntil: rec.validUntil, newUntil: next.validUntil, appliedAt: new Date(Number(now())).toISOString(), vaultRev: after.rev, backup: backupName, ledgerWarning,
      ledgerSeq: entry ? entry.seq : null,
    });
  }
  // 3.6.9: آخر عملية تجديد ناجحة (من الدفتر المحمي)
  const lastSuccess = () => ledger.entries().filter((e) => Object.values(LEDGER_KIND).includes(e.kind)).pop() || null;
  return { apply, preview, lastSuccess, POLICY, POLICY_AFTER_EXPIRY, MODE };
}

module.exports = { createRenewalManager, POLICY, POLICY_AFTER_EXPIRY, MODE, LEDGER_KIND, KEEP_BACKUPS };
