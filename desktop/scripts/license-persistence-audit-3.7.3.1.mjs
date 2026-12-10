// الجزء 3.7.3.1 — فحص آلية تخزين بيانات التفعيل (قراءة فقط).
// لا يعدّل أي ملف في المشروع ولا يلمس بيانات المستخدم. الكتابة الوحيدة: تقرير جديد في docs/license/.
// الاستخدام:  node scripts/license-persistence-audit-3.7.3.1.mjs [--no-write]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const noWrite = process.argv.includes('--no-write');
const isWin = process.platform === 'win32';
const rd = (rel) => { try { return fs.readFileSync(path.join(desktop, rel), 'utf8'); } catch { return null; } };
const has = (rel, re) => { const s = rd(rel); return s !== null && re.test(s); };
const rows = []; // {sev, title, detail}
const add = (sev, title, detail = '') => rows.push({ sev, title, detail });

// ── 1) الملفات الأساسية ──
const core = ['electron/main.cjs', 'electron/lib/installation-id.cjs', 'electron/lib/license-vault.cjs', 'electron/lib/license-service.cjs',
  'electron/lib/license-record.cjs', 'electron/lib/license-restore.cjs', 'electron/lib/license-ledger.cjs', 'electron/lib/license-clock.cjs',
  'electron/lib/license-audit.cjs', 'electron/lib/license-gate.cjs', 'electron-builder.config.cjs', 'identity.json', 'scripts/license-recover.mjs'];
const missing = core.filter((f) => !fs.existsSync(path.join(desktop, f)));
add(missing.length ? 'FAIL' : 'PASS', 'الملفات الأساسية للترخيص', missing.length ? 'مفقود: ' + missing.join(', ') : `كلها موجودة (${core.length})`);

// ── 2) إعدادات المثبّت (NSIS) وما يحذفه برنامج الإزالة ──
let cfg = null; try { cfg = require(path.join(desktop, 'electron-builder.config.cjs')); } catch (e) { add('FAIL', 'قراءة إعداد المثبّت', String(e.message)); }
const ident = JSON.parse(rd('identity.json') || '{}');
if (cfg) {
  const n = cfg.nsis || {};
  add(n.deleteAppDataOnUninstall === false ? 'PASS' : 'FAIL', 'deleteAppDataOnUninstall', `القيمة الحالية = ${n.deleteAppDataOnUninstall} (المطلوب false حتى لا تُحذف بيانات %APPDATA% عند الإزالة)`);
  const custom = ['installer.nsh', 'uninstaller.nsh', 'include.nsh'].filter((f) => fs.existsSync(path.join(desktop, 'build', f)));
  const inc = n.include || n.script || null;
  add(custom.length || inc ? 'WARN' : 'PASS', 'سكربت NSIS مخصّص', custom.length || inc ? `يوجد سكربت مخصّص (${[...custom, inc].filter(Boolean).join(', ')}) — راجع أوامر الحذف فيه يدوياً` : 'لا يوجد: المثبّت يستعمل قالب electron-builder القياسي دون أوامر حذف إضافية');
  add('INFO', 'نمط التثبيت', `perMachine=${n.perMachine} | oneClick=${n.oneClick} | appId=${ident.appId} | الهدف: nsis + portable`);
  const files = (cfg.files || []).join(' ');
  add(/web-dist|electron/.test(files) && !/userData|ProgramData|license\./i.test(files) ? 'PASS' : 'WARN', 'محتويات الحزمة (files)', 'تضم electron/ وweb-dist/ فقط؛ لا بيانات ترخيص ضمن الحزمة');
}
const tplDirs = [path.join(desktop, 'node_modules/app-builder-lib/templates/nsis'), path.join(root, 'node_modules/app-builder-lib/templates/nsis')];
const tpl = tplDirs.find((d) => fs.existsSync(path.join(d, 'uninstaller.nsh')));
if (tpl) {
  const lines = fs.readFileSync(path.join(tpl, 'uninstaller.nsh'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => /RMDir|DeleteRegKey|Delete |deleteAppData|APP_DATA|\$APPDATA|PROGRAMDATA/i.test(l)).slice(0, 14);
  add('INFO', 'أوامر الحذف في قالب برنامج الإزالة (من node_modules)', lines.join('\n'));
} else add('WARN', 'قالب برنامج الإزالة', 'node_modules غير موجود هنا؛ لتأكيد أوامر الحذف فعلياً نفّذ npm ci داخل desktop ثم أعد التشغيل (أو اختبر الإزالة الفعلية في 3.7.3.5)');

// ── 3) جرد أماكن التخزين (كل بند يُتحقَّق من وجوده في الشيفرة) ──
const PD = '%ProgramData%\\SecureCaseDesk', UD = '%APPDATA%\\SecureCaseDesk', HK = 'HKCU\\Software\\SecureCaseDesk';
const inv = [
  ['license.dat (سجل التفعيل: التواريخ + معرّف التثبيت)', `${PD} + ${UD} (نسختان)`, 'electron/lib/license-vault.cjs', /'license\.dat'/],
  ['license.mark / clock.mark / ledger.mark (مراسٍ)', PD, 'electron/lib/license-vault.cjs', /'license\.mark'[\s\S]*'clock\.mark'[\s\S]*'ledger\.mark'/],
  ['license.ledger (دفتر التجديدات)', `${PD} + ${UD}`, 'electron/lib/license-vault.cjs', /'license\.ledger'/],
  ['license.audit (سجل التدقيق)', `${PD} + ${UD}`, 'electron/lib/license-audit.cjs', /'license\.audit'/],
  ['install.anchor (معرّف التثبيت)', PD, 'electron/lib/installation-id.cjs', /install\.anchor/],
  ['DPAPI: scd_installation_id / scd_license_marker / scd_license_clock / scd_license_ledger', `${UD}\\secure\\items.json`, 'electron/lib/license-vault.cjs', /scd_license_marker[\s\S]*scd_license_clock[\s\S]*scd_license_ledger/],
  ['سجل HKCU: InstallAnchor / LicenseMark / ClockMark / LedgerMark', HK, 'electron/lib/license-vault.cjs', /LicenseMark[\s\S]*ClockMark[\s\S]*LedgerMark/],
  ['ملفات الاسترداد: license-hint.json / license-recovery-request.json / license-quarantine/ / license-backups/', UD, 'electron/lib/license-restore.cjs', /license-recovery-request\.json[\s\S]*license-hint\.json[\s\S]*license-quarantine/],
];
const invOut = inv.map(([item, where, src, re]) => ({ item, where, src, confirmed: has(src, re) }));
add(invOut.every((x) => x.confirmed) ? 'PASS' : 'WARN', 'جرد أماكن التخزين مقابل الشيفرة', `${invOut.filter((x) => x.confirmed).length}/${invOut.length} بنداً مؤكَّداً في الشيفرة`);
add(has('electron/lib/license-vault.cjs', /assertOutsideInstall/) && has('electron/main.cjs', /installDir:\s*app\.isPackaged/) ? 'PASS' : 'FAIL',
  'منع التخزين داخل مجلد التثبيت', 'assertOutsideInstall يرمي LICENSE_PATH_INSIDE_INSTALL، وmain.cjs يمرّر مجلد الـexe عند التشغيل المثبَّت (في وضع التطوير لا يُفرض لأن installDir غير معرّف)');

// ── 4) التعارض مع قاعدة البيانات والمرفقات ──
const docRoot = has('electron/main.cjs', /documentRoot:\s*path\.join\(app\.getPath\('userData'\),\s*'documents'\)/);
const cacheRoot = has('electron/main.cjs', /cacheRoot:\s*path\.join\(app\.getPath\('userData'\),\s*'cache'\)/);
const dbDir = has('electron/lib/db-service.cjs', /documentRoot,\s*'SQLite'/);
add(docRoot && cacheRoot && dbDir ? 'PASS' : 'WARN', 'فصل الترخيص عن القاعدة والمرفقات', `القاعدة: userData\\documents\\SQLite | المرفقات: userData\\documents | الكاش: userData\\cache (يُفرَّغ عند الإقلاع). ملفات الترخيص في جذر userData أو ProgramData أو مجلدات license-*، فلا تتقاطع (مؤكَّد: documents=${docRoot} cache=${cacheRoot} db=${dbDir})`);
add(has('electron/lib/license-gate.cjs', /isReservedSecureName[\s\S]{0,120}scd_license/) ? 'PASS' : 'FAIL', 'حجز أسماء التخزين الآمن للترخيص', 'الواجهة لا تستطيع قراءة/كتابة scd_installation_id ولا scd_license* (حارس القنوات في license-gate.cjs)');
add(has('electron/lib/fs-paths.cjs', /createPolicy/) && has('electron/main.cjs', /documentRoot[\s\S]*cacheRoot/) ? 'PASS' : 'WARN', 'سياسة الملفات', 'واجهة الملفات تصل إلى documents وcache فقط؛ ملفات الترخيص خارج نطاقها');

// ── 5) ما هو منفَّذ مسبقاً من مهام 3.7.3.2–3.7.3.4 ──
const impl = [
  ['3.7.3.2 معرّف تثبيت عشوائي 128 بت', has('electron/lib/installation-id.cjs', /randomBytes|rnd\(16\)/)],
  ['3.7.3.2 يُحفظ في ثلاث مراسٍ خارج التثبيت', has('electron/lib/license-service.cjs', /secureAnchor[\s\S]*fileAnchor[\s\S]*registryAnchor/)],
  ['3.7.3.2 لا معرّف جديد إلا إن غابت كل المراسي', has('electron/lib/installation-id.cjs', /FRESH/) && has('electron/lib/installation-id.cjs', /INSTALLATION_ID_TAMPERED/)],
  ['3.7.3.3 تاريخ التفعيل الأول ثابت (activatedAt immutable)', has('electron/lib/license-record.cjs', /IMMUTABLE\s*=\s*Object\.freeze\(\['installationId',\s*'activatedAt'\]\)/)],
  ['3.7.3.3 نسختان + ثلاث مراسٍ + AES-256-GCM', has('electron/lib/license-vault.cjs', /aes-256-gcm/) && has('electron/lib/license-vault.cjs', /registrySlot/)],
  ['3.7.3.4 ربط السجل بمعرّف التثبيت', has('electron/lib/license-vault.cjs', /getExpectedInstallationId/)],
  ['3.7.3.4 حذف السجل مع بقاء مرساة = رفض (LICENSE_DELETED)', has('electron/lib/license-vault.cjs', /LICENSE_DELETED/)],
  ['3.7.3.4 استرداد إداري (license-recover.mjs + restore)', has('electron/lib/license-restore.cjs', /administrative recovery/)],
  ['اختبارات سابقة تغطي ذلك', ['installation-id-3.2.2', 'vault-3.2.5', 'restore-3.2.6', 'restart-3.7.2.6'].every((t) => fs.existsSync(path.join(desktop, `tests/license/${t}.test.mjs`)))],
];

// ── 6) فحص حيّ للجهاز الحالي (قراءة فقط؛ لا محتوى ولا حذف) ──
const live = [];
const env = process.env;
const dirs = [['userData', env.SCD_DATA_DIR || (env.APPDATA ? path.join(env.APPDATA, 'SecureCaseDesk') : null)], ['ProgramData', env.ProgramData ? path.join(env.ProgramData, 'SecureCaseDesk') : null]];
const instCand = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'SecureCaseDesk'), env.ProgramFiles && path.join(env.ProgramFiles, 'SecureCaseDesk')].filter(Boolean);
if (!isWin) live.push('النظام الحالي ليس Windows: تُخطّى مسارات %APPDATA%/%ProgramData%/السجل. شغّل السكربت نفسه على جهاز Windows لتحصل على الجزء الحيّ.');
for (const [name, d] of dirs) {
  if (!d) continue;
  if (!fs.existsSync(d)) { live.push(`${name}: ${d} — غير موجود`); continue; }
  const names = fs.readdirSync(d).filter((f) => /^license|\.mark$|\.anchor$|^secure$|^documents$/.test(f));
  live.push(`${name}: ${d} — عناصر ذات صلة: ${names.map((f) => { try { const st = fs.statSync(path.join(d, f)); return st.isFile() ? `${f}(${st.size}B)` : `${f}/`; } catch { return f; } }).join(', ') || 'لا شيء'}`);
}
for (const d of instCand) {
  if (!fs.existsSync(d)) { live.push(`مجلد التثبيت: ${d} — غير موجود`); continue; }
  const stray = []; const st = [d];
  while (st.length) { const x = st.pop(); let es = []; try { es = fs.readdirSync(x, { withFileTypes: true }); } catch { continue; } for (const e of es) { const p = path.join(x, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') st.push(p); } else if (/^license\.(dat|mark|ledger|audit)$|^(clock|ledger)\.mark$|\.anchor$/.test(e.name)) stray.push(p); } }
  live.push(`مجلد التثبيت: ${d} — موجود، ملفات ترخيص بداخله: ${stray.length ? stray.join(', ') : 'لا يوجد (سليم)'}`);
  if (stray.length) add('FAIL', 'بيانات ترخيص داخل مجلد التثبيت', stray.join('\n'));
}
if (isWin) {
  try {
    const out = String(execFileSync('reg', ['query', 'HKCU\\Software\\SecureCaseDesk'], { encoding: 'utf8', windowsHide: true }));
    live.push('HKCU\\Software\\SecureCaseDesk — أسماء القيم: ' + (out.split(/\r?\n/).map((l) => /^\s+(\S+)\s+REG_/.exec(l)).filter(Boolean).map((m) => m[1]).join(', ') || 'لا شيء'));
  } catch { live.push('HKCU\\Software\\SecureCaseDesk — غير موجود'); }
  try {
    const A = require(path.join(desktop, 'electron/lib/license-storage-audit.cjs'));
    const r = A.scanDirs(dirs.map((x) => x[1]).filter((d) => d && fs.existsSync(d)));
    live.push(`فحص النص العادي الحساس (3.7.1): ${r.findings.filter((f) => f.severity !== 'LOW').length ? 'مشاكل: ' + r.findings.map((f) => f.code).join(',') : 'لا مشاكل'}`);
  } catch (e) { live.push('تعذّر تشغيل فاحص 3.7.1: ' + e.message); }
}

// ── 7) المخرجات ──
const icon = { PASS: '✓', WARN: '!', FAIL: '✗', INFO: '•' };
const fails = rows.filter((r) => r.sev === 'FAIL').length, warns = rows.filter((r) => r.sev === 'WARN').length;
const verdict = fails ? 'الفحص يحتاج معالجة قبل المتابعة' : 'نتيجة الفحص مقبولة: التخزين الحالي خارج مجلد التثبيت';
const md = [];
md.push('# تقرير 3.7.3.1 — فحص آلية تخزين بيانات التفعيل', '', `التاريخ: ${new Date().toISOString()} | الجهاز: ${os.platform()} | Node ${process.version}`, '', `**الخلاصة:** ${verdict}.`, '');
md.push('## 1. نتائج الفحص', '');
for (const r of rows) md.push(`- ${icon[r.sev]} **${r.title}** — ${r.sev}`, ...(r.detail ? ['  ```', ...r.detail.split('\n').map((l) => '  ' + l), '  ```'] : []));
md.push('', '## 2. جدول أماكن التخزين الحالية', '', '| البند | المكان | مؤكَّد في الشيفرة |', '|---|---|---|');
for (const x of invOut) md.push(`| ${x.item} | ${x.where} | ${x.confirmed ? 'نعم' : 'لا'} |`);
md.push('', '| مسار قاعدة البيانات والمرفقات (لا تتعارض) | %APPDATA%\\SecureCaseDesk\\documents\\SQLite و \\documents | — |', '');
md.push('## 3. ما هو منفَّذ مسبقاً من 3.7.3.2–3.7.3.4', '');
for (const [t, ok] of impl) md.push(`- ${ok ? '✓' : '✗'} ${t}`);
md.push('', '## 4. المكان الدائم المناسب', '',
  '- لا حاجة لمكان تخزين جديد: النموذج الحالي (ProgramData + userData + DPAPI + HKCU) خارج مجلد التثبيت أصلاً، وإعداد المثبّت لا يحذف بيانات المستخدم.',
  '- المكان الأساسي الموصى به: `%ProgramData%\\SecureCaseDesk` (مشترك بين مستخدمي الجهاز ويبقى بعد الإزالة)، مع بقاء `%APPDATA%\\SecureCaseDesk` وDPAPI وHKCU كمراسٍ احتياطية.',
  '', '## 5. نقاط تحتاج انتباهاً في المهام التالية (استنتاج من الشيفرة، تُحسم عملياً في 3.7.3.5)', '',
  '- ProgramData: المجلد الذي ينشئه مستخدم Windows لا يستطيع مستخدم عادي آخر الكتابة فيه افتراضياً؛ الشيفرة تتحمّل فشل الكتابة وتعتمد المراسي الأخرى، لكن يجب اختباره بحسابين.',
  '- DPAPI مرتبط بحساب Windows الحالي؛ حساب آخر على نفس الجهاز لن يرى هذه المرساة.',
  '- من يملك صلاحية إدارية ويحذف كل النسخ والمراسي معاً يبدو كتثبيت جديد (حد معلن في vault)؛ الحل = الاسترداد الإداري المتوفر (license-recover.mjs) وليس منعاً مطلقاً.',
  '- نسخة Portable لا تملك برنامج إزالة، وبياناتها في نفس المسارات أعلاه.', '');
md.push('## 6. الفحص الحي على هذا الجهاز', '', ...live.map((l) => '- ' + l), '');
console.log(`\n=== 3.7.3.1 — فحص تخزين التفعيل ===`);
for (const r of rows) console.log(`${icon[r.sev]} [${r.sev}] ${r.title}${r.detail ? '\n     ' + r.detail.split('\n').join('\n     ') : ''}`);
console.log('\n— أماكن التخزين —'); for (const x of invOut) console.log(`${x.confirmed ? '✓' : '✗'} ${x.item}\n     ← ${x.where}`);
console.log('\n— منفَّذ مسبقاً —'); for (const [t, ok] of impl) console.log(`${ok ? '✓' : '✗'} ${t}`);
console.log('\n— الفحص الحي —'); for (const l of live) console.log('• ' + l);
console.log(`\nالنتيجة: ${verdict} (فشل=${fails}، تحذير=${warns})`);
if (!noWrite) { const out = path.join(root, 'docs', 'license', '3.7.3.1-storage-report.md'); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, md.join('\n'), 'utf8'); console.log('التقرير: ' + out); }
process.exit(fails ? 1 : 0);
