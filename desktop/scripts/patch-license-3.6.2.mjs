// الجزء 3.6.2 — التحقق من صحة الترخيص الجديد (توقيع + مفتاح عام مدمج + معرّف + تثبيت + تواريخ + إصدار) دون تطبيقه.
// نمط 3.2.7: كل تعديل يتحقق من نقطة الإرساء، ويُتخطّى إن طُبِّق سابقاً، ولا يُكتب أي ملف إن فشل أي تعديل.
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
    if (!s.includes(from)) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ':\n   ' + from.split('\n')[0]); failed++; return; }
    s = s.replace(from, () => to);
  }
  if (!s.includes(marker)) { console.error('✗ لم يظهر الوسم بعد التعديل: ' + rel); failed++; return; }
  pending.push([f, s, rel]);
}
const CH = 'scd:license:renewal-verify';

patch('electron/lib/license-import.cjs', 'markVerified', [
  ["  let pending = null;\n", "  let pending = null;\n  let verified = null; // 3.6.2: نتيجة التحقق من الملف المعلّق (ذاكرة فقط)\n"],
  ["    pending = null;\n    let r;", "    pending = null; verified = null;\n    let r;"],
  ["    clear() { pending = null; },",
    `    clear() { pending = null; verified = null; },
    // 3.6.2: يُستدعى فقط بعد نجاح verifyLicenseFile على نص الملف المعلّق نفسه. لا يطبّق شيئاً.
    markVerified(info) {
      if (!pending) return false;
      verified = Object.freeze({ sha256: pending.summary.sha256, licenseId: info.licenseId, validUntil: info.validUntil, verifiedAt: Number(now()) });
      return true;
    },
    getVerified: () => verified,`],
]);
patch('electron/channels.cjs', CH, [[
  "  'scd:license:renewal-select': 3, // 3.6.1: اختيار ملف ترخيص جديد (قراءة وفحص بنية فقط)\n",
  "  'scd:license:renewal-select': 3, // 3.6.1: اختيار ملف ترخيص جديد (قراءة وفحص بنية فقط)\n  'scd:license:renewal-verify': 3, // 3.6.2: التحقق من الملف المختار (توقيع/تثبيت/تواريخ/إصدار) دون تطبيق\n",
]]);
patch('electron/preload.cjs', CH, [[
  "'scd:license:export-backup', 'scd:license:renewal-select',\n  // </CHANNELS>",
  "'scd:license:export-backup', 'scd:license:renewal-select', 'scd:license:renewal-verify',\n  // </CHANNELS>",
]]);
patch('shims/bridge-contract.ts', CH, [
  ["renewalSelect: 'scd:license:renewal-select' }", "renewalSelect: 'scd:license:renewal-select', renewalVerify: 'scd:license:renewal-verify' }"],
  ["| 'RENEWAL_UNAVAILABLE' |", "| 'RENEWAL_NO_FILE' | 'RENEWAL_UNAVAILABLE' |"],
]);
patch('electron/ipc/license-handlers.cjs', CH, [[
  "    return { outcome: 'SELECTED', applied: false, file, status: L.gate.status() };\n  });\n",
  `    return { outcome: 'SELECTED', applied: false, file, status: L.gate.status() };
  });

  // 3.6.2: التحقق من الملف المختار بالمفاتيح العامة المدمجة (توقيع، معرّف الترخيص، التثبيت، التواريخ، الإصدار).
  // لا يكتب ولا يطبّق ولا يغيّر الترخيص الحالي. الرفض يُرجَع نتيجةً (REJECTED) مع السبب، ويُمسح الملف المعلّق.
  add('scd:license:renewal-verify', none, () => {
    if (!L.importer || typeof L.verify !== 'function') throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة التحقق من الترخيص غير متاحة على هذا الجهاز.');
    const pend = L.importer.getPending();
    if (!pend) throw new ScdError('RENEWAL_NO_FILE', 'اختر ملف الترخيص الجديد أولاً.');
    try {
      const v = L.verify(pend.text);
      const r = v.record;
      L.importer.markVerified({ licenseId: r.licenseId, validUntil: r.validUntil });
      return {
        outcome: 'VERIFIED', applied: false,
        license: { licenseId: r.licenseId, ownerName: r.ownerName, validFrom: r.validFrom, validUntil: r.validUntil, durationDays: r.durationDays, allowedVersion: r.allowedVersion, remainingDays: v.remainingDays, kid: v.kid },
        status: L.gate.status(),
      };
    } catch (e) {
      if (!(e instanceof ScdError)) throw e;
      L.importer.clear();
      return { outcome: 'REJECTED', applied: false, code: e.code, message: e.message, status: L.gate.status() };
    }
  });
`,
]]);
patch('electron/main.cjs', 'verify: licenseSvc', [[
  "          importer: createLicenseImporter({ logger }),\n",
  "          importer: createLicenseImporter({ logger }),\n          verify: licenseSvc ? licenseSvc.verifyLicense : null,\n",
]]);
patch('electron/license-gate/gate.js', CH, [[
  "        res.textContent = 'تم اختيار الملف (' + r.file.fileName + ') وبنيته سليمة. لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';\n        res.hidden = false;\n",
  `        return window.scd.invoke('scd:license:renewal-verify').then(function (v) {
          if (v && v.outcome === 'VERIFIED') {
            res.className = 'ok';
            res.textContent = 'الترخيص صحيح ومطابق لهذا الجهاز (' + r.file.fileName + ') وينتهي في ' + fmt(v.license.validUntil) + '. لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';
          } else {
            res.className = 'error';
            res.textContent = 'رُفض ملف الترخيص: ' + (v && v.message ? v.message : 'سبب غير معروف');
          }
          res.hidden = false;
        });
`,
]]);
patch('electron/license-gate/banner.js', CH, [[
  "          .then(function (r) { renewMsg = r && r.outcome === 'SELECTED' ? 'تم اختيار الملف (' + r.file.fileName + ') وبنيته سليمة. لم يتغيّر ترخيصك الحالي.' : 'أُلغي الاختيار.'; })\n",
  `          .then(function (r) {
            if (!r || r.outcome !== 'SELECTED') { renewMsg = 'أُلغي الاختيار.'; return; }
            return Promise.resolve(bridge.invoke('scd:license:renewal-verify')).then(function (v) {
              renewMsg = v && v.outcome === 'VERIFIED'
                ? 'الترخيص الجديد صحيح ومطابق لهذا الجهاز وينتهي في ' + N.formatDate(v.license.validUntil) + '. لم يُطبَّق بعد ولم يتغيّر ترخيصك الحالي.'
                : 'رُفض ملف الترخيص: ' + String((v && v.message) || 'سبب غير معروف');
            });
          })
`,
]]);
patch('tests/license/gate-3.2.7.test.mjs', CH, [[
  "'scd:license:renewal-select', 'scd:license:status'].sort());",
  "'scd:license:renewal-select', 'scd:license:renewal-verify', 'scd:license:status'].sort());",
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.6.2' : '\n• لا شيء لتطبيقه');
