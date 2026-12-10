// الجزء 3.6.4 — تجديد الترخيص قبل انتهاء الصلاحية: دفتر محمي + مدير تطبيق + قناة renewal-apply + زر «تطبيق التجديد».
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
const CH = 'scd:license:renewal-apply';
for (const rel of ['electron/lib/license-ledger.cjs', 'electron/lib/license-renewal.cjs']) {
  if (!fs.existsSync(path.join(desktop, rel))) { console.error('✗ ملف مطلوب غير موجود: ' + rel + ' (نفّذ الأجزاء السابقة بالترتيب)'); failed++; }
}

patch('electron/lib/license-vault.cjs', 'license.ledger', [[
  "  return { records, markers, clock };\n",
  `  // 3.6.4: دفتر التجديدات (نسختان + ثلاث مراسٍ) بأسماء محجوزة لا تصل إليها الواجهة (scd_license*).
  const ledger = {
    records: licDirs.map((d, i) => fileSlot(path.join(d, 'license.ledger'), i === 0 && programDataDir ? 'ledger-programdata' : 'ledger-userdata', fsImpl)),
    markers: [fileSlot(path.join(programDataDir || userDataDir, 'ledger.mark'), 'ledger-markfile', fsImpl),
      secureSlot(secure, 'scd_license_ledger', 'ledger-secure'), registrySlot(execFileSync, 'LedgerMark', 'ledger-registry', platform)],
  };
  return { records, markers, clock, ledger };
`,
]]);
patch('electron/lib/license-service.cjs', 'createRenewalManager', [
  ["const { verifyLicenseFile } = require('./license-verifier.cjs'); // الجزء 3.5\n",
    "const { verifyLicenseFile } = require('./license-verifier.cjs'); // الجزء 3.5\nconst { createLedger } = require('./license-ledger.cjs'); // الجزء 3.6.4\nconst { createRenewalManager } = require('./license-renewal.cjs'); // الجزء 3.6.4\n"],
  ["  return { identity, vault, activation, restore, gate, programDataDir, verifyLicense };",
    `  // 3.6.4: دفتر التجديدات + مدير التطبيق. عند غياب slots.ledger (اختبارات/تهيئة بسيطة) يُستعمل ملف في userData.
  const ledgerSlots = slots.ledger || { records: [V.fileSlot(path.join(userDataDir, 'license.ledger'), 'ledger-userdata')], markers: [V.fileSlot(path.join(userDataDir, 'ledger.mark'), 'ledger-markfile')] };
  const ledger = createLedger({ records: ledgerSlots.records, markers: ledgerSlots.markers, getKeyMaterial, logger, now });
  const renewal = createRenewalManager({
    vault, ledger, verify: (text) => verifyLicense(text), records: slots.records, backupDir: path.join(userDataDir, 'license-backups'), clock, logger, now,
  });
  return { identity, vault, activation, restore, gate, programDataDir, verifyLicense, ledger, renewal };`],
]);
patch('electron/channels.cjs', CH, [[
  "  'scd:license:renewal-verify': 3, // 3.6.2: التحقق من الملف المختار (توقيع/تثبيت/تواريخ/إصدار) دون تطبيق\n",
  "  'scd:license:renewal-verify': 3, // 3.6.2: التحقق من الملف المختار (توقيع/تثبيت/تواريخ/إصدار) دون تطبيق\n  'scd:license:renewal-apply': 3, // 3.6.4: تطبيق التجديد المبكر (يعيد التحقق الكامل؛ بلا حمولة)\n",
]]);
patch('electron/preload.cjs', CH, [[
  "'scd:license:renewal-verify',\n  // </CHANNELS>",
  "'scd:license:renewal-verify', 'scd:license:renewal-apply',\n  // </CHANNELS>",
]]);
patch('shims/bridge-contract.ts', CH, [
  ["renewalVerify: 'scd:license:renewal-verify' }", "renewalVerify: 'scd:license:renewal-verify', renewalApply: 'scd:license:renewal-apply' }"],
  ["| 'RENEWAL_NO_FILE' |", "| 'RENEWAL_NO_FILE' | 'RENEWAL_NOT_VERIFIED' |"],
]);
patch('electron/main.cjs', 'renewal: licenseSvc', [[
  "          verify: licenseSvc ? licenseSvc.verifyLicense : null,\n",
  "          verify: licenseSvc ? licenseSvc.verifyLicense : null,\n          renewal: licenseSvc ? licenseSvc.renewal : null,\n",
]]);
patch('electron/ipc/license-handlers.cjs', CH, [[
  "      L.importer.clear();\n      return { outcome: 'REJECTED', applied: false, code: e.code, message: e.message, status: L.gate.status() };\n    }\n  });\n",
  `      L.importer.clear();
      return { outcome: 'REJECTED', applied: false, code: e.code, message: e.message, status: L.gate.status() };
    }
  });

  // 3.6.4: تطبيق التجديد المبكر على الترخيص الساري. بلا حمولة؛ يتطلب ملفاً مختاراً ومتحققاً منه، ويعيد التحقق الكامل وقت التطبيق.
  // الرفض يُرجَع نتيجةً (REJECTED) مع السبب ولا يغيّر الترخيص. الدفتر المحمي يمنع تكرار الملف نفسه.
  add('scd:license:renewal-apply', none, () => {
    if (!L.importer || !L.renewal) throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة تجديد الترخيص غير متاحة على هذا الجهاز.');
    const pend = L.importer.getPending();
    if (!pend) throw new ScdError('RENEWAL_NO_FILE', 'اختر ملف الترخيص الجديد أولاً.');
    const ver = L.importer.getVerified();
    if (!ver || ver.sha256 !== pend.summary.sha256) throw new ScdError('RENEWAL_NOT_VERIFIED', 'تحقق من ملف الترخيص أولاً قبل تطبيقه.');
    try {
      const out = L.renewal.apply(pend.text, { fileSha256: pend.summary.sha256 });
      L.importer.clear();
      L.gate.refresh();
      return { outcome: 'APPLIED', renewal: out, status: L.gate.status() };
    } catch (e) {
      if (!(e instanceof ScdError)) throw e;
      L.importer.clear();
      L.gate.refresh();
      return { outcome: 'REJECTED', code: e.code, message: e.message, status: L.gate.status() };
    }
  });
`,
]]);
patch('electron/license-gate/banner.js', CH, [
  ["  var renewMsg = '';\n", "  var renewMsg = '', renewReady = false;\n"],
  ["if (!r || r.outcome !== 'SELECTED') { renewMsg = 'أُلغي الاختيار.'; return; }", "if (!r || r.outcome !== 'SELECTED') { renewReady = false; renewMsg = 'أُلغي الاختيار.'; return; }"],
  ["              renewMsg = v && v.outcome === 'VERIFIED'\n", "              renewReady = !!(v && v.outcome === 'VERIFIED');\n              renewMsg = v && v.outcome === 'VERIFIED'\n"],
  ["          .catch(function (e) { renewMsg = String((e && e.message) || 'فشل')", "          .catch(function (e) { renewReady = false; renewMsg = String((e && e.message) || 'فشل')"],
  ["      p.appendChild(rn);\n      p.appendChild(rr);\n",
    `      p.appendChild(rn);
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
            .catch(function (e) { renewMsg = String((e && e.message) || 'فشل').replace(/^\\[[A-Z_]+\\]\\s*/, ''); })
            .then(function () { renewReady = false; refresh(); });
        });
        p.appendChild(ap);
      }
      p.appendChild(rr);
`],
]);
patch('tests/license/gate-3.2.7.test.mjs', CH, [[
  "'scd:license:renewal-select', 'scd:license:renewal-verify', 'scd:license:status'].sort());",
  "'scd:license:renewal-apply', 'scd:license:renewal-select', 'scd:license:renewal-verify', 'scd:license:status'].sort());",
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.6.4' : '\n• لا شيء لتطبيقه');
