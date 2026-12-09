// الجزء 3.6.1 — تعديل الملفات القائمة بإدراجات محددة (نمط 3.2.7): تتحقق من نقطة الإرساء، وتُتخطّى إن طُبِّقت سابقاً،
// ولا تكتب أي ملف إن فشل أي تعديل.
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
const CH = 'scd:license:renewal-select';

patch('electron/channels.cjs', CH, [[
  "  'scd:license:export-backup': 3, // 3.3\n",
  "  'scd:license:export-backup': 3, // 3.3\n  'scd:license:renewal-select': 3, // 3.6.1: اختيار ملف ترخيص جديد (قراءة وفحص بنية فقط)\n",
]]);
patch('electron/preload.cjs', CH, [[
  "  'scd:license:export-backup',\n  // </CHANNELS>",
  "  'scd:license:export-backup', 'scd:license:renewal-select',\n  // </CHANNELS>",
]]);
patch('shims/bridge-contract.ts', CH, [
  ["exportBackup: 'scd:license:export-backup' }", "exportBackup: 'scd:license:export-backup', renewalSelect: 'scd:license:renewal-select' }"],
  ["| 'EXPORT_FAILED';", "| 'EXPORT_FAILED'\n  | 'RENEWAL_UNAVAILABLE' | 'RENEWAL_FILE_INVALID' | 'RENEWAL_FILE_EXTENSION' | 'RENEWAL_FILE_SIZE' | 'RENEWAL_FILE_UNREADABLE' | 'LICENSE_FILE_INVALID';"],
]);
patch('electron/ipc/license-handlers.cjs', CH, [[
  "  add('scd:license:activate',",
  `  // 3.6.1: اختيار ملف ترخيص جديد. قراءة وفحص بنية فقط؛ لا تحقق من التوقيع (3.6.2) ولا تطبيق ولا كتابة.
  // القناة مفتوحة (بادئة scd:license:) فتعمل أثناء سريان الترخيص (تجديد مبكر) وبعد انتهائه.
  add('scd:license:renewal-select', none, async () => {
    if (!L.importer || !ctx.dialog) throw new ScdError('RENEWAL_UNAVAILABLE', 'خدمة استيراد الترخيص غير متاحة على هذا الجهاز.');
    const res = await ctx.dialog.showOpenDialog(win(), {
      title: 'اختر ملف الترخيص الجديد', properties: ['openFile'],
      filters: [{ name: 'ملف ترخيص SecureCaseDesk (*.scdlic.json)', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { outcome: 'CANCELED', applied: false, status: L.gate.status() };
    const file = L.importer.select(res.filePaths[0]);
    return { outcome: 'SELECTED', applied: false, file, status: L.gate.status() };
  });

  add('scd:license:activate',`,
]]);
patch('electron/main.cjs', 'createLicenseImporter', [
  ["const { createDataExporter } = require('./lib/license-export.cjs'); // الجزء 3.3\n",
    "const { createDataExporter } = require('./lib/license-export.cjs'); // الجزء 3.3\nconst { createLicenseImporter } = require('./lib/license-import.cjs'); // الجزء 3.6.1\n"],
  ["          gate: licenseGate, restore: licenseSvc ? licenseSvc.restore : null,\n",
    "          gate: licenseGate, restore: licenseSvc ? licenseSvc.restore : null,\n          importer: createLicenseImporter({ logger }),\n"],
]);
patch('electron/license-gate/index.html', 'btnRenewal', [[
  "  </section>\n\n  <section id=\"export\" hidden>",
  `    <button id="btnRenewal" type="button">تجديد الترخيص — استيراد ملف الترخيص الجديد</button>
    <p id="renewalResult" class="ok" role="status" hidden></p>
  </section>

  <section id="export" hidden>`,
]]);
patch('electron/license-gate/gate.js', 'btnRenewal', [
  ["['btnActivate', 'btnRequest', 'btnApply', 'btnRetry', 'btnExport']", "['btnActivate', 'btnRequest', 'btnApply', 'btnRetry', 'btnExport', 'btnRenewal']"],
  ["  $('btnRetry').addEventListener('click', load);",
    `  // 3.6.1: اختيار ملف الترخيص الجديد وفحص بنيته فقط؛ لا يتغيّر الترخيص الحالي.
  $('btnRenewal').addEventListener('click', function () {
    showError(null); busy(true);
    var res = $('renewalResult'); res.hidden = true;
    window.scd.invoke('scd:license:renewal-select')
      .then(function (r) {
        if (!r || r.outcome !== 'SELECTED') return;
        res.textContent = 'تم اختيار الملف (' + r.file.fileName + ') وبنيته سليمة. لم يُطبَّق بعد ولم يتغيّر الترخيص الحالي.';
        res.hidden = false;
      })
      .catch(showError)
      .then(function () { busy(false); });
  });
  $('btnRetry').addEventListener('click', load);`],
]);
patch('electron/license-gate/banner.js', 'scd:license:renewal-select', [
  ["  var st = null, note = null,", "  var renewMsg = '';\n  var st = null, note = null,"],
  ["      var hide = mk('button',",
    `      // 3.6.1: خيار «تجديد الترخيص» (اختيار ملف + فحص بنية فقط؛ لا يغيّر الترخيص الحالي).
      var rn = mk('button', { marginTop: '10px', marginLeft: '8px', background: c[1], color: '#111', border: '0', borderRadius: '8px', padding: '5px 14px', cursor: 'pointer', fontFamily: FONT, fontWeight: '700' }, 'تجديد الترخيص');
      var rr = mk('div', { color: '#9a9aa3', fontSize: '12px', marginTop: '6px', lineHeight: '1.7' }, renewMsg);
      rn.addEventListener('click', function () {
        rn.disabled = true;
        Promise.resolve(bridge.invoke('scd:license:renewal-select'))
          .then(function (r) { renewMsg = r && r.outcome === 'SELECTED' ? 'تم اختيار الملف (' + r.file.fileName + ') وبنيته سليمة. لم يتغيّر ترخيصك الحالي.' : 'أُلغي الاختيار.'; })
          .catch(function (e) { renewMsg = String((e && e.message) || 'فشل').replace(/^\\[[A-Z_]+\\]\\s*/, ''); })
          .then(function () { rn.disabled = false; rr.textContent = renewMsg; });
      });
      p.appendChild(rn);
      p.appendChild(rr);
      var hide = mk('button',`],
]);

patch('tests/license/gate-3.2.7.test.mjs', CH, [[
  "'scd:license:recovery-request', 'scd:license:status'].sort());",
  "'scd:license:recovery-request', 'scd:license:renewal-select', 'scd:license:status'].sort());",
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.6.1' : '\n• لا شيء لتطبيقه');
