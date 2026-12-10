// يولّد docs/license-3.7.3.3.5-report.md من سجلات الاختبار الفعلية (لا أرقام مكتوبة يدوياً).
import fs from 'node:fs';
const [, , newLog, regLog, backupDir, changedList, outFile] = process.argv;
const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const num = (t, k) => { const m = new RegExp(`^# ${k} (\\d+)`, 'm').exec(t); return m ? Number(m[1]) : null; };
const sum = (t) => ({ tests: num(t, 'tests'), pass: num(t, 'pass'), fail: num(t, 'fail'), skipped: num(t, 'skipped'), cancelled: num(t, 'cancelled') });
const nt = rd(newLog); const rt = rd(regLog); const a = sum(nt); const b = sum(rt);
const rows = [...nt.matchAll(/^(not ok|ok) \d+ - (.+?)( # SKIP.*)?$/gm)].map((m) => `- ${m[1] === 'ok' ? (m[3] ? '⏭' : '✓') : '✗'} ${m[2]}${m[3] ? ' (تخطّي: Windows فقط)' : ''}`);
const verdict = (s) => (s.tests && s.fail === 0 && s.cancelled === 0 ? 'نجاح' : 'فشل/غير مكتمل');
const md = `# تقرير 3.7.3.3.5 — اختبارات التخزين والترحيل واستعادة البيانات

> مُولَّد آلياً من سجلات التشغيل الفعلية. لا تغيير في أي شيفرة إنتاجية في هذه المهمة (اختبارات وتوثيق فقط).

## الملفات
- جديد: tests/license/license-final-3.7.3.3.5.test.mjs
- جديد: scripts/license-storage-windows-check.mjs (فحص DPAPI/icacls الفعلي على Windows)
- جديد: scripts/license-final-report-3.7.3.3.5.mjs ، scripts/run-3.7.3.3.5.sh
- معدّل: package.json (إضافة سكربت test:license-storage-final فقط)
${changedList ? '\n' + rd(changedList) : ''}
## نتائج اختبارات 3.7.3.3.5 (تشغيل فعلي)
- النتيجة: ${verdict(a)} — إجمالي=${a.tests} نجح=${a.pass} فشل=${a.fail} متخطّى=${a.skipped}
${rows.join('\n')}

## انحدار كل اختبارات الترخيص
- النتيجة: ${verdict(b)} — إجمالي=${b.tests} نجح=${b.pass} فشل=${b.fail} متخطّى=${b.skipped}

## النسخة الاحتياطية والبصمات
- ${backupDir}

## ما لم يُختبر هنا (حدود معلنة)
1. DPAPI(LocalMachine) وicacls الفعليان، وإعادة تشغيل Windows الحقيقية، وحسابا Windows الحقيقيان: يحتاجان جهاز Windows. السكربت: node scripts/license-storage-windows-check.mjs write|read|clean
2. على Linux يُحاكى DPAPI بحامٍ عكسي فقط؛ كل ما عداه حقيقي (الخدمة، الخزنة، المتجر، الأقراص، عمليات منفصلة، SIGKILL).
3. حالة الحذف الكامل للخزنة القديمة مع بقاء التخزين الجديد (LEGACY_MISSING_STORE_PRESENT) ما زالت قراراً معلقاً من 3.7.3.3.4 ولم يُعدَّل شيء بشأنها.
`;
fs.writeFileSync(outFile, md, 'utf8'); console.log(md.split('\n').filter((l) => /النتيجة|^- [✓✗⏭]/.test(l)).join('\n'));
