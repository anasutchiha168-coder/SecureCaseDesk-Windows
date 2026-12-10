// الجزء 3.6.3 — تحديد مدة التجديد: بداية صريحة (validFrom) في أداة الإصدار + عرض المدة في الواجهة.
// المدة والنهاية تأتيان من السجل الموقَّع فقط (معادلة 3.2.4 الوحيدة)؛ لا تُقرأ من أي طلب من المستخدم.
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

patch('scripts/lib/license-issuer.cjs', 'startArg', [[
  "  const issuedAt = opts.issuedAt === undefined ? new Date(Number(now())).toISOString() : opts.issuedAt;\n",
  `  // 3.6.3: تاريخ بداية الصلاحية صراحةً (validFrom) أو مرادفه issuedAt؛ لا يجوز تحديدهما بقيمتين مختلفتين.
  if (opts.validFrom !== undefined && opts.issuedAt !== undefined && opts.validFrom !== opts.issuedAt) throw err('ISSUE_INPUT_INVALID', 'حدّد تاريخ البداية مرة واحدة (validFrom أو issuedAt) وليس بقيمتين مختلفتين');
  const startArg = opts.validFrom !== undefined ? opts.validFrom : opts.issuedAt;
  const issuedAt = startArg === undefined ? new Date(Number(now())).toISOString() : startArg;
`,
]]);
patch('scripts/license-issue.mjs', "opt('valid-from')", [
  ["ownerName: opt('owner'), licenseId, issuedAt: opt('issued-at'),", "ownerName: opt('owner'), licenseId, issuedAt: opt('issued-at'), validFrom: opt('valid-from'),"],
  ["[--issued-at 2026-12-10T08:00:00.000Z]", "[--valid-from 2026-12-10T08:00:00.000Z  (بداية الصلاحية؛ مرادف --issued-at؛ النهاية = البداية + days×24h تلقائياً)]"],
]);
patch('electron/license-gate/gate.js', 'v.license.durationDays', [[
  "') وينتهي في ' + fmt(v.license.validUntil) + '. لم يُطبَّق بعد",
  "') ومدته ' + v.license.durationDays + ' يوماً (من ' + fmt(v.license.validFrom) + ') وينتهي في ' + fmt(v.license.validUntil) + '. لم يُطبَّق بعد",
]]);
patch('electron/license-gate/banner.js', 'v.license.durationDays', [[
  "'الترخيص الجديد صحيح ومطابق لهذا الجهاز وينتهي في ' + N.formatDate(v.license.validUntil)",
  "'الترخيص الجديد صحيح ومطابق لهذا الجهاز ومدته ' + v.license.durationDays + ' يوماً وينتهي في ' + N.formatDate(v.license.validUntil)",
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.6.3' : '\n• لا شيء لتطبيقه');
