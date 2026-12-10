// 3.7.3.2.5 — يشغّل الاختبارات النهائية فعلياً ويكتب التقرير بالنتائج الحقيقية: desktop/docs/license-3.7.3.2.5-report.md
// الاستخدام (من مجلد desktop):  node scripts/license-3.7.3.2.5-report.mjs   — يخرج برمز 1 إن فشل أي اختبار.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(desktop, 'docs', 'license-3.7.3.2.5-report.md');
const T = 'tests/license/';
const FINAL = 'installation-id-final-3.7.3.2.5.test.mjs';

function runTap(args) {
  const p = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...args], { cwd: desktop, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const txt = (p.stdout || '') + (p.stderr || '');
  const n = (k) => { const m = new RegExp('^# ' + k + ' (\\d+)', 'm').exec(txt); return m ? Number(m[1]) : 0; };
  const tests = []; const re = /^(not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b ?(.*))?$/;
  for (const line of txt.split('\n')) { const m = re.exec(line); if (m) tests.push({ name: m[2], status: m[1] ? 'FAIL' : (m[3] === 'SKIP' ? 'SKIP' : 'PASS'), why: (m[4] || '').trim() }); }
  return { total: n('tests'), pass: n('pass'), fail: n('fail'), skipped: n('skipped'), cancelled: n('cancelled'), tests, exit: p.status };
}
const fin = fs.existsSync(path.join(desktop, T + FINAL)) ? runTap([T + FINAL]) : null;
const batches = [
  ['كل اختبارات معرّف التثبيت (3.2.2 → 3.7.3.2.5)', [T + 'installation-id-*.test.mjs']],
  ['كل اختبارات الترخيص (انحدار)', [T + '*.test.mjs']],
  ['قاعدة البيانات (الخدمة + SQLCipher إن توفّر)', ['tests/electron/db*.test.mjs']],
  ['الملفات والمرفقات', ['tests/electron/fs*.test.mjs']],
].map(([title, a]) => ({ title, r: runTap(a) }));

const info = (f) => { const p = path.join(desktop, f); if (!fs.existsSync(p)) return null; const b = fs.readFileSync(p); return { lines: b.toString('utf8').split('\n').length, sha: crypto.createHash('sha256').update(b).digest('hex').slice(0, 16) }; };
const PROTECTED = ['electron/lib/installation-id.cjs', 'electron/lib/installation-id-reader.cjs', 'electron/lib/installation-id-verifier.cjs', 'electron/lib/installation-id-stability.cjs', 'electron/lib/installation-id-recovery.cjs', 'electron/lib/license-service.cjs', 'electron/lib/license-vault.cjs', 'electron/lib/db-service.cjs', 'electron/lib/fs-service.cjs', 'package.json'];
// هل وحدات الثبات/الاسترداد/التحقق مربوطة بإقلاع البرنامج؟ (فحص نصي صادق لا افتراض)
const WIRING_FILES = ['electron/main.cjs', 'electron/lib/license-service.cjs', 'electron/ipc/license-handlers.cjs', 'electron/lib/license-gate.cjs'];
const MODS = ['installation-id-stability', 'installation-id-recovery', 'installation-id-verifier', 'installation-id-reader'];
const wired = MODS.map((m) => [m, WIRING_FILES.filter((f) => { const p = path.join(desktop, f); return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes(m); })]);
const hasLicDataWired = WIRING_FILES.some((f) => { const p = path.join(desktop, f); return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('hasLicenseData'); });

const all = [fin, ...batches.map((b) => b.r)].filter(Boolean);
const anyFail = all.some((r) => r.fail > 0 || r.cancelled > 0 || (r.exit !== 0 && r.total === 0));
const accepted = !anyFail && !!fin && fin.total > 0 && fin.pass > 0;
const mark = { PASS: '✅ نجح', FAIL: '❌ فشل', SKIP: '⏭ تُخطّي' };
const L = [];
L.push('# تقرير المهمة 3.7.3.2.5 — الاختبارات النهائية لمعرّف التثبيت', '');
L.push(`> أُنشئ آلياً من تشغيل فعلي للاختبارات — ${new Date().toISOString()}`, `> Node ${process.version} | ${process.platform} ${os.release()} | ${os.arch()}`, '');
L.push(`## الحكم النهائي: ${accepted ? '✅ اجتياز اختبار القبول' : '❌ لم يُجتَز اختبار القبول'}`, '');
L.push('اختبار القبول: اجتياز جميع الاختبارات مع الحفاظ على ثبات المعرّف وسلامة بيانات الترخيص. الأرقام أدناه من تشغيل حقيقي لا من تقدير.', '');
L.push('## 1) نتائج الاختبارات', '', '| المجموعة | الإجمالي | نجح | فشل | تُخطّي |', '|---|---|---|---|---|');
if (fin) L.push(`| **3.7.3.2.5 — \`${FINAL}\`** | ${fin.total} | ${fin.pass} | ${fin.fail} | ${fin.skipped} |`); else L.push(`| 3.7.3.2.5 | ملف الاختبار غير موجود | — | — | — |`);
for (const b of batches) L.push(`| ${b.title} | ${b.r.total} | ${b.r.pass} | ${b.r.fail} | ${b.r.skipped} |`);
L.push('', '## 2) تفصيل اختبارات 3.7.3.2.5', '', '| الاختبار | النتيجة |', '|---|---|');
for (const t of (fin ? fin.tests : [])) L.push(`| ${t.name.replace(/\|/g, '/')} | ${mark[t.status]}${t.why ? ' — ' + t.why : ''} |`);
const skips = [...(fin ? fin.tests : []), ...batches.flatMap((b) => b.r.tests)].filter((t) => t.status === 'SKIP');
L.push('', '## 3) ما لم يُنفَّذ في هذه البيئة (بصراحة)', '');
if (skips.length) for (const s of [...new Map(skips.map((s) => [s.name, s])).values()]) L.push(`- ${s.name} — السبب: ${s.why || 'غير مذكور'}`); else L.push('- لا توجد اختبارات متخطّاة.');
if (process.platform !== 'win32') L.push('', '**لم يُشغَّل على Windows:** DPAPI الحقيقي وإعادة التشغيل الفعلية لا تُثبتان إلا على Windows؛ إعادة التشغيل في الاختبارات «محاكاة» (عمليات node منفصلة + نسخة باردة + أداة reboot-check بإقلاع مُحاكى).');
L.push('', '**إعادة تشغيل Windows الفعلية (يدوياً على جهاز Windows):**', '```', 'node scripts/installation-id-reboot-check.mjs save', '# أعد تشغيل Windows', 'node scripts/installation-id-reboot-check.mjs verify', '```', 'النتيجة المقبولة: `✓ المعرّف ثابت بعد إعادة تشغيل Windows الفعلية`.');
L.push('', '## 4) حالة الربط بإقلاع البرنامج (فحص نصي فعلي)', '', '| الوحدة | مذكورة في |', '|---|---|');
for (const [m, fs_] of wired) L.push(`| \`${m}\` | ${fs_.length ? fs_.map((x) => '`' + x + '`').join('، ') : '**غير مربوطة**'} |`);
L.push(`| \`hasLicenseData\` (أثر الترخيص للاسترداد) | ${hasLicDataWired ? 'مربوط' : '**غير مربوط**'} |`, '');
if (wired.some(([, f]) => f.length === 0) || !hasLicDataWired) L.push('> **تنبيه:** الوحدات غير المربوطة أعلاه تعمل وتُختبَر مستقلة، لكنها لا تُنفَّذ بعد عند إقلاع البرنامج؛ فعملياً `createInstallationIdentity.resolve()` وحدها تولّد معرّفاً جديداً إذا فُقدت كل المراسي. الربط مهمة منفصلة ولم يُنفَّذ هنا (هذه المهمة اختبارات فقط).', '');
L.push('## 5) بصمات الملفات (لم يُعدَّل أيٌّ منها في هذه المهمة)', '', '| الملف | الأسطر | SHA-256 (أول 16) |', '|---|---|---|');
for (const f of PROTECTED) { const i = info(f); L.push(`| \`desktop/${f}\` | ${i ? i.lines : '—'} | ${i ? '`' + i.sha + '`' : 'غير موجود'} |`); }
L.push('', 'الملفات المضافة في هذه المهمة:', '', '| الملف | الأسطر | SHA-256 (أول 16) |', '|---|---|---|');
for (const f of ['tests/license/' + FINAL, 'scripts/license-3.7.3.2.5-report.mjs']) { const i = info(f); L.push(`| \`desktop/${f}\` | ${i ? i.lines : '—'} | ${i ? '`' + i.sha + '`' : 'غير موجود'} |`); }
L.push('', '## 6) ما يضمنه هذا الجزء', '',
  '- تشغيل البرنامج عدة مرات (عمليات منفصلة): المعرّف نفسه، وملف التخزين لا يُعاد كتابته بعد أول تشغيل.',
  '- فقدان الملف أو تلفه بأي شكل مختبَر: يُكشف، لا يُولَّد معرّف جديد، الأصل لا يُمَس، والاسترداد بحزمة موقَّعة من المالك فقط.',
  '- استبدال المعرّف (حتى بسجل صحيح الختم) يُكشف عبر ملف المعتمد install.approved ومقارنة سجل الترخيص، ولا يُستبدل المعتمد دون تفويض إداري صريح.',
  '- بصمات قاعدة القضايا والمرفقات لا تتغير عبر كل السيناريوهات.',
  '- حدّ معلن: من يحذف المراسي وinstall.approved معاً ولا يوجد أثر ترخيص مربوط عبر hasLicenseData يُعامَل كتثبيت جديد.');
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) fs.copyFileSync(out, out + '.prev');
fs.writeFileSync(out, L.join('\n') + '\n', 'utf8');
console.log(`${accepted ? '✓ اجتياز' : '✗ فشل'} — 3.7.3.2.5: ${fin ? `${fin.pass}/${fin.total} نجح، ${fin.fail} فشل، ${fin.skipped} تُخطّي` : 'لا نتيجة'}`);
for (const b of batches) console.log(`  ${b.title}: ${b.r.pass}/${b.r.total} نجح، ${b.r.fail} فشل، ${b.r.skipped} تُخطّي`);
console.log('التقرير: ' + out);
process.exit(accepted ? 0 : 1);
