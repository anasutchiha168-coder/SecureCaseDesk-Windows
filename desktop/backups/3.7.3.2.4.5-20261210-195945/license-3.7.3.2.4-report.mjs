// 3.7.3.2.4.5 — يشغّل الاختبارات فعلياً ويكتب التقرير النهائي بالنتائج الحقيقية: desktop/docs/license-3.7.3.2.4-report.md
// الاستخدام (من مجلد desktop):  node scripts/license-3.7.3.2.4-report.mjs      — يخرج برمز 1 إن فشل أي اختبار.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(desktop, 'docs', 'license-3.7.3.2.4-report.md');

function runTap(args) {
  const p = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...args], { cwd: desktop, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const txt = (p.stdout || '') + (p.stderr || '');
  const n = (k) => { const m = new RegExp('^# ' + k + ' (\\d+)', 'm').exec(txt); return m ? Number(m[1]) : 0; };
  const tests = []; const re = /^(not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b ?(.*))?$/;
  for (const line of txt.split('\n')) { const m = re.exec(line); if (m) tests.push({ name: m[2], status: m[1] ? 'FAIL' : (m[3] === 'SKIP' ? 'SKIP' : 'PASS'), why: (m[4] || '').trim() }); }
  return { total: n('tests'), pass: n('pass'), fail: n('fail'), skipped: n('skipped'), cancelled: n('cancelled'), tests, exit: p.status, raw: txt };
}
const T = 'tests/license/';
const GROUPS = [
  ['3.2.2 — توليد/تخزين المعرّف الأصلي', 'installation-id-3.2.2.test.mjs'], ['3.7.3.2.2 — التوليد والصيغة', 'installation-id-gen-3.7.3.2.2.test.mjs'],
  ['3.7.3.2.3 — حماية الملف (DPAPI/ACL)', 'installation-id-store-3.7.3.2.3.test.mjs'], ['3.7.3.2.4.1 — القراءة', 'installation-id-read-3.7.3.2.4.1.test.mjs'],
  ['3.7.3.2.4.2 — فك الحماية والتحقق', 'installation-id-verify-3.7.3.2.4.2.test.mjs'], ['3.7.3.2.4.3 — الثبات', 'installation-id-stability-3.7.3.2.4.3.test.mjs'],
  ['3.7.3.2.4.4 — الفقدان والتلف والاسترداد', 'installation-id-recovery-3.7.3.2.4.4.test.mjs'], ['3.7.3.2.4.5 — الاختبارات الشاملة', 'installation-id-final-3.7.3.2.4.5.test.mjs'],
];
const finalName = 'installation-id-final-3.7.3.2.4.5.test.mjs';
const results = GROUPS.map(([title, f]) => ({ title, f, exists: fs.existsSync(path.join(desktop, T, f)), r: fs.existsSync(path.join(desktop, T, f)) ? runTap([T + f]) : null }));
const batches = [['كل اختبارات الترخيص', [T + '*.test.mjs']], ['قاعدة البيانات (الخدمة + SQLCipher إن توفّر)', ['tests/electron/db*.test.mjs']], ['الملفات والمرفقات', ['tests/electron/fs*.test.mjs']]]
  .map(([title, a]) => ({ title, r: runTap(a) }));

const FILES = [
  ['3.7.3.2.4.1', 'electron/lib/installation-id-reader.cjs'], ['3.7.3.2.4.1', T + 'installation-id-read-3.7.3.2.4.1.test.mjs'],
  ['3.7.3.2.4.2', 'electron/lib/installation-id-verifier.cjs'], ['3.7.3.2.4.2', T + 'installation-id-verify-3.7.3.2.4.2.test.mjs'],
  ['3.7.3.2.4.3', 'electron/lib/installation-id-stability.cjs'], ['3.7.3.2.4.3', T + 'installation-id-stability-3.7.3.2.4.3.test.mjs'],
  ['3.7.3.2.4.4', 'electron/lib/installation-id-recovery.cjs'], ['3.7.3.2.4.4', T + 'installation-id-recovery-3.7.3.2.4.4.test.mjs'],
  ['3.7.3.2.4.5', T + finalName], ['3.7.3.2.4.5', 'scripts/installation-id-reboot-check.mjs'], ['3.7.3.2.4.5', 'scripts/license-3.7.3.2.4-report.mjs'],
];
const PROTECTED = ['electron/lib/installation-id.cjs', 'electron/lib/license-service.cjs', 'electron/lib/license-vault.cjs', 'electron/lib/db-service.cjs', 'electron/lib/fs-service.cjs'];
const info = (f) => { const p = path.join(desktop, f); if (!fs.existsSync(p)) return null; const b = fs.readFileSync(p); return { lines: b.toString('utf8').split('\n').length, sha: crypto.createHash('sha256').update(b).digest('hex').slice(0, 16) }; };
const g = spawnSync('git', ['status', '--short', '--', 'desktop'], { cwd: path.resolve(desktop, '..'), encoding: 'utf8' });
const gitOut = g.status === 0 ? g.stdout.trim().split('\n').filter(Boolean).slice(0, 80) : null;

const fin = results.find((x) => x.f === finalName).r;
const all = [...results.map((x) => x.r), ...batches.map((x) => x.r)].filter(Boolean);
const anyFail = all.some((r) => r.fail > 0 || r.cancelled > 0 || (r.exit !== 0 && r.fail === 0 && r.total === 0));
const accepted = !anyFail && !!fin && fin.total > 0 && fin.pass > 0 && results.every((x) => x.exists);
const mark = { PASS: '✅ نجح', FAIL: '❌ فشل', SKIP: '⏭ تُخطّي' };
const L = [];
L.push('# تقرير المهمة 3.7.3.2.4 — استرجاع معرّف التثبيت وثباته ومعالجة فقدانه', '');
L.push(`> أُنشئ آلياً من تشغيل فعلي للاختبارات — ${new Date().toISOString()}`, `> Node ${process.version} | ${process.platform} ${os.release()} | ${os.arch()}`, '');
L.push(`## الحكم النهائي: ${accepted ? '✅ اجتياز اختبار القبول' : '❌ لم يُجتَز اختبار القبول'}`, '');
L.push('اختبار القبول (3.7.3.2.4.5): اجتياز الاختبارات وتقديم تقرير بالنتائج الفعلية — الأرقام أدناه من تشغيل حقيقي لا من تقدير.', '');
L.push('## 1) نتائج الاختبارات حسب المهمة', '', '| المهمة | ملف الاختبار | الإجمالي | نجح | فشل | تُخطّي |', '|---|---|---|---|---|---|');
for (const x of results) L.push(x.r ? `| ${x.title} | \`${x.f}\` | ${x.r.total} | ${x.r.pass} | ${x.r.fail} | ${x.r.skipped} |` : `| ${x.title} | \`${x.f}\` | — | — | — | ملف غير موجود |`);
L.push('', '## 2) الانحدار على بقية النظام (سلامة قاعدة البيانات والمرفقات والترخيص)', '', '| المجموعة | الإجمالي | نجح | فشل | تُخطّي |', '|---|---|---|---|---|');
for (const b of batches) L.push(`| ${b.title} | ${b.r.total} | ${b.r.pass} | ${b.r.fail} | ${b.r.skipped} |`);
L.push('', '## 3) تفصيل اختبارات 3.7.3.2.4.5 (متطلبات المهمة)', '', '| الاختبار | النتيجة |', '|---|---|');
for (const t of (fin ? fin.tests : [])) L.push(`| ${t.name.replace(/\|/g, '/')} | ${mark[t.status]}${t.why ? ' — ' + t.why : ''} |`);
const skips = results.flatMap((x) => (x.r ? x.r.tests.filter((t) => t.status === 'SKIP').map((t) => ({ f: x.f, ...t })) : []));
L.push('', '## 4) ما لم يُنفَّذ في هذه البيئة (بصراحة)', '');
if (skips.length) for (const s of skips) L.push(`- \`${s.f}\` — ${s.name} — السبب: ${s.why || 'غير مذكور'}`);
else L.push('- لا توجد اختبارات متخطّاة.');
if (process.platform !== 'win32') L.push('', '**لم يُشغَّل على Windows:** اختبارات DPAPI الحقيقي وACL وإعادة تشغيل Windows الفعلية لا تُثبت إلا على Windows. إعادة التشغيل أعلاه «محاكاة» (عمليات node منفصلة وحالة ذاكرة فارغة) وليست إقلاعاً فعلياً.');
L.push('', '**إعادة تشغيل Windows الفعلية (يدوياً على جهاز Windows):**', '```', 'node scripts/installation-id-reboot-check.mjs save', '# أعد تشغيل Windows', 'node scripts/installation-id-reboot-check.mjs verify', '```', 'النتيجة المقبولة: `✓ المعرّف ثابت بعد إعادة تشغيل Windows الفعلية` (الأداة ترفض احتساب النتيجة إن لم يتغيّر وقت الإقلاع).');
L.push('', '## 5) الملفات المُنشأة ضمن 3.7.3.2.4', '', '| المهمة | الملف | الأسطر | SHA-256 (أول 16) |', '|---|---|---|---|');
for (const [t, f] of FILES) { const i = info(f); L.push(i ? `| ${t} | \`desktop/${f}\` | ${i.lines} | \`${i.sha}\` |` : `| ${t} | \`desktop/${f}\` | — | غير موجود |`); }
L.push('', 'ملفات لم تُعدَّل عمداً في هذه المهام (بصماتها الحالية للمقارنة مستقبلاً):', '', '| الملف | SHA-256 (أول 16) |', '|---|---|');
for (const f of PROTECTED) { const i = info(f); L.push(`| \`desktop/${f}\` | ${i ? '`' + i.sha + '`' : 'غير موجود'} |`); }
L.push('', '## 6) حالة git الفعلية لمجلد desktop', '');
L.push(gitOut ? (gitOut.length ? '```\n' + gitOut.join('\n') + '\n```' : 'لا تغييرات غير مُلتزَم بها.') : 'git غير متاح في هذه البيئة.');
L.push('', '## 7) ملخص ما يضمنه هذا الجزء', '',
  '- لا يُولَّد معرّف جديد ولا تبدأ فترة تفعيل جديدة عند فقدان الملف أو تلفه أو فشل فك حمايته: يُكتشف ويُحجب ويُعرض سبب واضح.',
  '- الملف التالف يُنسخ للحجر ولا يُحذف، وبيانات الترخيص وقاعدة القضايا والمرفقات لا تتغير بايتاً (اختبار بصمات).',
  '- الاسترداد الإداري فقط بحزمة موقَّعة من المالك مرتبطة بطلب (nonce) من الجهاز نفسه، ويعيد المعرّف الأصلي ويتحقق بقراءته من جديد.',
  '- حدود معلنة: الوحدات الأربع (قراءة/تحقق/ثبات/استرداد) مستقلة وغير مربوطة بإقلاع البرنامج وواجهته بعد؛ الربط وتوقيع الحزمة بأداة طرفية للمالك خارج نطاق هذه المهمة.');
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) fs.copyFileSync(out, out + '.prev');
fs.writeFileSync(out, L.join('\n') + '\n', 'utf8');
console.log(`${accepted ? '✓ اجتياز' : '✗ فشل'} — 4.5: ${fin ? `${fin.pass}/${fin.total} نجح، ${fin.fail} فشل، ${fin.skipped} تُخطّي` : 'لا نتيجة'}`);
for (const b of batches) console.log(`  ${b.title}: ${b.r.pass}/${b.r.total} نجح، ${b.r.fail} فشل، ${b.r.skipped} تُخطّي`);
console.log('التقرير: ' + out);
process.exit(accepted ? 0 : 1);
