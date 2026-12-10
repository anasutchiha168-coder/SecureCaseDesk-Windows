'use strict';
// الجزء 3.6.4 — تطبيق التجديد المبكر (قبل انتهاء الصلاحية).
// سياسة التجديد المعتمدة (STACK_ON_CURRENT_EXPIRY): المدة الجديدة تُضاف إلى تاريخ الانتهاء الحالي، فلا تضيع الأيام المتبقية.
//   newUntil = activatedAt + (durationDays الحالية + durationDays الترخيص الجديد) × 24 ساعة  ← تبقى معادلة 3.2.4 صحيحة كما هي.
//   لا يُقرأ من الترخيص إلا مدته (الموقَّعة) وإصداره المسموح ومعرّفه؛ لا تُقبل أي قيمة من المستخدم.
// الترتيب الإلزامي (لا يُستبدل السجل إلا بعد نجاح كل ما قبله): تحقق كامل ← حالة الترخيص الحالي ← منع التكرار (سلامة الدفتر) ←
//   حساب السجل الجديد ← نسخة احتياطية ← استبدال ذرّي في الخزنة ← تسجيل في الدفتر. أي فشل قبل الاستبدال لا يغيّر شيئاً.
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const P = require('./license-period.cjs');
const R = require('./license-record.cjs');

const POLICY = 'STACK_ON_CURRENT_EXPIRY';
const KEEP_BACKUPS = 20;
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

  // text: نص ملف الترخيص كما اختاره المستخدم. meta.fileSha256: بصمة الملف (للتدقيق فقط).
  function apply(text, meta = {}) {
    // 1) التحقق الكامل (توقيع/مفتاح مدمج/تثبيت/تواريخ/إصدار) — يُعاد وقت التطبيق ولا يُعتمد على تحقق سابق
    const v = verify(text);
    const lic = v.record;
    // 2) حالة الترخيص الحالي
    const cur = vault.inspect(); // يرمي عند التلف/الحذف/التراجع
    if (cur.state === 'NONE' || !cur.record) throw err('RENEWAL_NOT_ACTIVATED', 'لا يوجد ترخيص مُفعَّل لتجديده؛ أكمل التفعيل أولاً.');
    const rec = cur.record;
    if (rec.status !== R.STATUS.ACTIVE) throw err('RENEWAL_NOT_ALLOWED', 'حالة الترخيص الحالي لا تسمح بالتجديد؛ تواصل مع مالك البرنامج.');
    let t = Number(now());
    if (clock) { const c = clock.check(Date.parse(rec.activatedAt)); if (!c.ok) throw err('CLOCK_ROLLBACK', 'تاريخ الجهاز أقدم من آخر استخدام؛ اضبط التاريخ والوقت.'); t = c.time; }
    const ev = P.evaluatePeriod(rec, t); // يرمي PERIOD_TAMPERED
    if (ev.state !== P.STATE.ACTIVE) throw err('RENEWAL_EXPIRED', 'الترخيص الحالي منتهٍ؛ تجديد المنتهي يُنفَّذ بمسار مستقل غير مفعَّل بعد.');
    // 3) منع التكرار: الدفتر المحمي + الترخيص الحالي (يرمي LEDGER_* عند العبث فيُوقف التجديد)
    const led = ledger.inspect();
    if (lic.licenseId === rec.licenseId || led.entries.some((e) => e.licenseId === lic.licenseId)) throw err('LICENSE_ALREADY_APPLIED', 'هذا الترخيص طُبِّق مسبقاً ولا يمكن تطبيقه مرة أخرى.');
    // 4) حساب السجل الجديد
    const totalDays = rec.durationDays + lic.durationDays;
    if (totalDays > R.MAX_DAYS) throw err('RENEWAL_TOTAL_TOO_LONG', `مجموع المدة (${totalDays} يوماً) يتجاوز الحد الأقصى ${R.MAX_DAYS} يوماً.`);
    const p = P.computePeriod(rec.activatedAt, totalDays);
    const next = R.createRecord({ ...rec, licenseId: lic.licenseId, validUntil: p.validUntil, durationDays: totalDays, allowedVersion: lic.allowedVersion });
    P.verifyPeriod(next);
    // 5) نسخة احتياطية ثم 6) الاستبدال الذرّي (الخزنة تزيد rev وتحدّث المراسي)
    const backupName = backup(cur.rev, Number(now()));
    vault.replace(next, { renewal: true });
    const after = vault.inspect();
    // 7) تسجيل في الدفتر. فشله بعد نجاح الاستبدال لا يُلغي التجديد؛ الترخيص الحالي يمنع التكرار الفوري ويُسجَّل لاحقاً.
    let entry = null; let ledgerWarning = null;
    try {
      entry = ledger.append({ kind: 'RENEWAL', licenseId: lic.licenseId, fileSha256: meta.fileSha256 || null, previousUntil: rec.validUntil, newUntil: next.validUntil, addedDays: lic.durationDays, totalDays, vaultRev: after.rev });
    } catch (e) { ledgerWarning = e && e.code ? e.code : 'LEDGER_WRITE_FAILED'; log('error', 'license-renewal: ledger append failed after apply (' + ledgerWarning + ')'); }
    log('info', 'license-renewal: applied');
    return Object.freeze({
      policy: POLICY, licenseId: lic.licenseId, addedDays: lic.durationDays, totalDays,
      previousUntil: rec.validUntil, newUntil: next.validUntil, appliedAt: new Date(Number(now())).toISOString(), vaultRev: after.rev, backup: backupName, ledgerWarning,
      ledgerSeq: entry ? entry.seq : null,
    });
  }
  return { apply, POLICY };
}

module.exports = { createRenewalManager, POLICY, KEEP_BACKUPS };
