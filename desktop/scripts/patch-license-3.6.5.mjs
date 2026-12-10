// الجزء 3.6.5 — تجديد الترخيص بعد انتهاء الصلاحية: معاينة في renewal-verify + زر «تطبيق التجديد» في شاشة البوابة.
// نمط 3.2.7: كل تعديل يتحقق من نقطة الإرساء، ويُتخطّى إن طُبِّق سابقاً، ولا يُكتب أي ملف إن فشل أي تعديل.
// (ملف license-renewal.cjs يُستبدل كاملاً من سكربت التثبيت نفسه قبل تشغيل هذا الملف.)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const pending = [];

function patch(rel, marker, edits) {
  const f = path.join(desktop, rel);
  let s = fs.readFileSync(f, 'utf8');
  if (s.includes(marker)) { console.log('• مطبَّق سابقاً: ' + rel); return; }
  for (const [from, to] of edits) {
    if (typeof from === 'function') { const r = from(s); if (r === null) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ' (كتلة)'); failed++; return; } s = r; continue; }
    if (!s.includes(from)) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ':\n   ' + from.split('\n')[0]); failed++; return; }
    s = s.replace(from, () => to);
  }
  if (!s.includes(marker)) { console.error('✗ لم يظهر الوسم بعد التعديل: ' + rel); failed++; return; }
  pending.push([f, s, rel]);
}
// يستبدل كتلة كاملة بين بداية ونهاية (النهاية لا تُستبدل).
const block = (start, end, text) => (s) => {
  const a = s.indexOf(start); if (a < 0) return null;
  const b = s.indexOf(end, a); if (b < 0) return null;
  return s.slice(0, a) + text + s.slice(b);
};

const r = fs.readFileSync(path.join(desktop, 'electron/lib/license-renewal.cjs'), 'utf8');
if (!r.includes('AFTER_EXPIRY') || !r.includes('function preview')) { console.error('✗ license-renewal.cjs لم يُحدَّث إلى 3.6.5'); failed++; }

patch('electron/ipc/license-handlers.cjs', 'renewal.preview', [[
  "      L.importer.markVerified({ licenseId: r.licenseId, validUntil: r.validUntil });\n      return {\n        outcome: 'VERIFIED', applied: false,\n",
  `      L.importer.markVerified({ licenseId: r.licenseId, validUntil: r.validUntil });
      // 3.6.5: معاينة نتيجة التطبيق (مبكر/بعد الانتهاء) دون أي كتابة. تعذّرها لا يُسقط التحقق بل يُعرض سببه للمستخدم.
      let preview = null; let previewNote = null;
      if (L.renewal && typeof L.renewal.preview === 'function') {
        try { preview = L.renewal.preview(pend.text); } catch (pe) { if (!(pe instanceof ScdError)) throw pe; previewNote = { code: pe.code, message: pe.message }; }
      }
      return {
        outcome: 'VERIFIED', applied: false, preview, previewNote,
`,
]]);

patch('electron/license-gate/gate.js', 'btnRenewalApply', [
  ["'btnExport', 'btnRenewal'].forEach", "'btnExport', 'btnRenewal', 'btnRenewalApply'].forEach"],
  ["    $('renewal').hidden = s.reason !== 'EXPIRED';\n", "    $('renewal').hidden = s.reason !== 'EXPIRED';\n    if (s.reason !== 'EXPIRED') $('btnRenewalApply').hidden = true; // 3.6.5\n"],
  [block("  // 3.6.1: اختيار ملف الترخيص الجديد", "  $('btnRetry').addEventListener", "  // 3.6.1: اختيار ملف الترخيص الجديد وفحص بنيته؛ 3.6.2: التحقق؛ 3.6.5: معاينة ثم «تطبيق التجديد» بعد الانتهاء.\n  // لا يتغيّر الترخيص الحالي إلا بضغط زر التطبيق، والعملية الرئيسية تعيد التحقق الكامل وقت التطبيق.\n  function renewalApplyVisible(on) { var b = $('btnRenewalApply'); b.hidden = !on; }\n  $('btnRenewal').addEventListener('click', function () {\n    showError(null); busy(true); renewalApplyVisible(false);\n    var res = $('renewalResult'); res.hidden = true;\n    window.scd.invoke('scd:license:renewal-select')\n      .then(function (r) {\n        if (!r || r.outcome !== 'SELECTED') return;\n        return window.scd.invoke('scd:license:renewal-verify').then(function (v) {\n          if (v && v.outcome === 'VERIFIED') {\n            var head = 'الترخيص صحيح ومطابق لهذا الجهاز (' + r.file.fileName + ') ومدته ' + v.license.durationDays + ' يوماً (من ' + fmt(v.license.validFrom) + ') وينتهي في ' + fmt(v.license.validUntil) + '.';\n            if (v.preview) {\n              res.className = 'ok';\n              res.textContent = head + ' عند التطبيق تبدأ المدة من لحظة التجديد وينتهي الترخيص في ' + fmt(v.preview.newUntil)\n                + (v.preview.lapsedDays > 0 ? ' (الأيام ' + v.preview.lapsedDays + ' بين الانتهاء والتجديد لا تُحتسب)' : '')\n                + '. لم يُطبَّق بعد؛ اضغط «تطبيق التجديد» لإعادة تشغيل البرنامج.';\n              renewalApplyVisible(true);\n            } else if (v.previewNote) {\n              res.className = 'error';\n              res.textContent = head + ' لكن لا يمكن تطبيقه: ' + clean(v.previewNote.message);\n            } else {\n              res.className = 'ok';\n              res.textContent = head + ' لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';\n              renewalApplyVisible(true);\n            }\n          } else {\n            res.className = 'error';\n            res.textContent = 'رُفض ملف الترخيص: ' + (v && v.message ? v.message : 'سبب غير معروف');\n          }\n          res.hidden = false;\n        });\n      })\n      .catch(showError)\n      .then(function () { busy(false); });\n  });\n  // 3.6.5: تطبيق التجديد بعد انتهاء الصلاحية. عند النجاح تنتقل العملية الرئيسية إلى البرنامج تلقائياً، وكل البيانات كما هي.\n  $('btnRenewalApply').addEventListener('click', function () {\n    showError(null); busy(true);\n    var res = $('renewalResult');\n    window.scd.invoke('scd:license:renewal-apply')\n      .then(function (r) {\n        renewalApplyVisible(false);\n        if (r && r.outcome === 'APPLIED') {\n          res.className = 'ok';\n          res.textContent = 'تم تجديد الترخيص: ' + r.renewal.addedDays + ' يوماً، وينتهي الآن في ' + fmt(r.renewal.newUntil) + '. بياناتك ومرفقاتك وسجلاتك كما هي. جارٍ فتح البرنامج…';\n        } else {\n          res.className = 'error';\n          res.textContent = 'تعذّر التجديد: ' + clean((r && r.message) || 'سبب غير معروف') + ' — لم يتغيّر الترخيص الحالي.';\n        }\n        res.hidden = false;\n        if (r && r.status) render(r.status);\n      })\n      .catch(function (e) { renewalApplyVisible(false); showError(e); })\n      .then(function () { busy(false); });\n  });\n")],
]);

patch('electron/license-gate/index.html', 'id="btnRenewalApply"', [
  [block('  <section id="renewal" hidden>', '  <section id="export" hidden>', "  <section id=\"renewal\" hidden>\n    <h2>تجديد الترخيص</h2>\n    <p class=\"hint\">انتهت صلاحية الترخيص، ولا تعمل وظائف البرنامج حتى يُجدَّد. أرسل رمز التثبيت الظاهر أعلاه إلى مالك البرنامج ليصدر لك ملف ترخيص جديداً، ثم استورده هنا. لا حاجة لإعادة التثبيت، وقاعدة البيانات والمرفقات والسجلات محفوظة كما هي. تبدأ المدة الجديدة من لحظة التجديد.</p>\n    <button id=\"btnRenewal\" type=\"button\">تجديد الترخيص — استيراد ملف الترخيص الجديد</button>\n    <p id=\"renewalResult\" class=\"ok\" role=\"status\" hidden></p>\n    <button id=\"btnRenewalApply\" type=\"button\" hidden>تطبيق التجديد وفتح البرنامج</button>\n  </section>\n")],
]);

patch('tests/license/renewal-3.6.4.test.mjs', 'AFTER_EXPIRY', [[
  "test('الترخيص المنتهي: لا يُطبَّق هنا (مسار المنتهي منفصل) ولا يتغيّر شيء', async () => {",
  "test('الترخيص المنتهي: يُحال إلى مسار 3.6.5 (AFTER_EXPIRY) وليس إلى التجديد المبكر', async () => {",
], [
  "  assert.equal(r.outcome, 'REJECTED'); assert.equal(r.code, 'RENEWAL_EXPIRED');\n  assert.deepEqual(bytes(m), before); assert.equal(m.svc.gate.status().reason, 'EXPIRED');\n",
  "  assert.equal(r.outcome, 'APPLIED'); assert.equal(r.renewal.mode, 'AFTER_EXPIRY'); assert.equal(r.renewal.policy, 'RESTART_FROM_RENEWAL');\n  assert.notDeepEqual(bytes(m), before); assert.equal(m.svc.gate.status().reason, 'OK');\n",
]]);

patch('package.json', 'test:license-renewal', [[
  "    \"test:license-gate\": \"node --test \\\"tests/license/gate-3.2.7.test.mjs\\\"\"\n",
  "    \"test:license-gate\": \"node --test \\\"tests/license/gate-3.2.7.test.mjs\\\"\",\n    \"test:license-renewal\": \"node --test \\\"tests/license/renewal-3.6.4.test.mjs\\\" \\\"tests/license/renewal-3.6.5.test.mjs\\\"\"\n",
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.6.5' : '\n• لا شيء لتطبيقه');
