// الجزء 3.7.1 — حماية بيانات الترخيص المخزنة: تعديلان على license-restore.cjs + أوامر package.json.
//  1) license-hint.json (كان نصاً عادياً بمعرّف الترخيص والتواريخ) ← يُغلَّف AES-256-GCM؛ التلميح القديم يُرحَّل تلقائياً.
//  2) license-recovery.log لا يدوّن تاريخ التفعيل بعد الآن.
// نمط 3.6.5: كل تعديل يتحقق من نقطة الإرساء، ويُتخطّى إن طُبِّق سابقاً، ولا يُكتب أي ملف إن فشل أي تعديل.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0; const pending = [];
function patch(rel, marker, edits) {
  const f = path.join(desktop, rel); let s = fs.readFileSync(f, 'utf8');
  if (s.includes(marker)) { console.log('• مطبَّق سابقاً: ' + rel); return; }
  for (const [from, to] of edits) {
    if (typeof from === 'function') { const r = from(s); if (r === null) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ' (كتلة)'); failed++; return; } s = r; continue; }
    if (!s.includes(from)) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ':\n   ' + from.split('\n')[0]); failed++; return; }
    s = s.replace(from, () => to);
  }
  if (!s.includes(marker)) { console.error('✗ لم يظهر الوسم بعد التعديل: ' + rel); failed++; return; }
  pending.push([f, s, rel]);
}
const block = (start, end, text) => (s) => { const a = s.indexOf(start); if (a < 0) return null; const b = s.indexOf(end, a); if (b < 0) return null; return s.slice(0, a) + text + s.slice(b); };

for (const need of ['electron/lib/license-sealed-file.cjs', 'electron/lib/license-storage-audit.cjs']) {
  if (!fs.existsSync(path.join(desktop, need))) { console.error('✗ ملف مفقود (يُنشأ من سكربت التثبيت): ' + need); failed++; }
}

const HINT_BLOCK = `  // آخر حالة سليمة معروفة (غير موثوقة): تُرفق بطلب الاسترداد لمساعدة المالك فقط؛ المرجع هو سجله الخاص.
  // 3.7.1: لا تُكتب نصاً عادياً أبداً — AES-256-GCM بمفتاح مشتق من مادة الترخيص (ملح SCD-LICENSE-HINT-v1). تعذّر المفتاح = لا كتابة.
  const HINT_SALT = 'SCD-LICENSE-HINT-v1';
  const material = () => { try { return typeof getKeyMaterial === 'function' ? getKeyMaterial() : null; } catch { return null; } };
  const hintFields = (h, id) => (h && typeof h === 'object' && h.installationId === id ? h : null);
  function saveHint(r) {
    try {
      const m = material(); if (!m) return;
      const text = JSON.stringify({ v: 1, trusted: false, installationId: r.installationId, licenseId: r.licenseId, activatedAt: r.activatedAt, validUntil: r.validUntil, durationDays: r.durationDays });
      if (sealedFile.open(readText(file(F.hint)), m, HINT_SALT) === text) return; // لم يتغيّر
      writeAtomic(file(F.hint), sealedFile.seal(text, m, HINT_SALT));
    } catch { /* مساعد فقط */ }
  }
  function readHint(id) {
    const t = readText(file(F.hint)); if (!t) return null;
    const m = material(); if (!m) return null;
    const plain = sealedFile.open(t, m, HINT_SALT);
    if (plain !== null) { try { return hintFields(JSON.parse(plain), id); } catch { return null; } }
    // تلميح قديم (نص عادي من إصدار سابق): يُقرأ مرة ثم يُغلَّف فوراً. غير موثوق في كل الأحوال.
    let legacy; try { legacy = hintFields(JSON.parse(t), id); } catch { return null; }
    if (legacy) { try { writeAtomic(file(F.hint), sealedFile.seal(JSON.stringify(legacy), m, HINT_SALT)); } catch { /* يبقى القديم حتى أول إقلاع سليم */ } }
    return legacy;
  }

`;

patch('electron/lib/license-restore.cjs', 'SCD-LICENSE-HINT-v1', [
  ["const { ScdError } = require('./errors.cjs');", "const { ScdError } = require('./errors.cjs');\nconst sealedFile = require('./license-sealed-file.cjs'); // 3.7.1"],
  [block('  // آخر حالة سليمة معروفة (غير موثوقة)', '  const frozen = (o) => Object.freeze(o);', HINT_BLOCK)],
  ["audit('recovered', { rev: out.rev, previous: out.previous, activatedAt: record.activatedAt });", "audit('recovered', { rev: out.rev, previous: out.previous }); // 3.7.1: لا تواريخ ترخيص في سجل نصي"],
]);

patch('package.json', 'test:license-storage', [[
  '    "test:license-gate":',
  '    "test:license-storage": "node --test \\"tests/license/storage-3.7.1.test.mjs\\"",\n    "scan:license-storage": "node scripts/license-storage-scan.mjs --project",\n    "test:license-gate":',
]]);

if (failed) { console.error(`\n✗ توقّف: ${failed} تعديل فشل. لم يُكتب أي ملف.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log(pending.length ? '\n✓ اكتمل تطبيق 3.7.1' : '\n• لا شيء لتطبيقه');
