// 3.7.3.2.4.5 — التحقق من ثبات معرّف التثبيت عبر إعادة تشغيل Windows الفعلية (قراءة فقط، لا يكتب في ملف المعرّف).
// 1) قبل إعادة التشغيل:  node scripts/installation-id-reboot-check.mjs save
// 2) أعد تشغيل Windows.
// 3) بعد إعادة التشغيل:   node scripts/installation-id-reboot-check.mjs verify
// يحفظ بصمة مقتطعة للمعرّف (لا المعرّف نفسه) + وقت إقلاع النظام في ~/.scd-id-reboot-check.json ويقارن بعد الإقلاع.
// خيارات للاختبار: --dir <مجلد> --state <ملف>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const lib = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../electron/lib');
const ID = require(path.join(lib, 'installation-id.cjs'));
const V = require(path.join(lib, 'installation-id-verifier.cjs'));
const argv = process.argv.slice(2); const mode = argv[0];
const opt = (n) => { const i = argv.indexOf('--' + n); return i > 0 ? argv[i + 1] : undefined; };
const die = (m, c = 1) => { console.error('✗ ' + m); process.exit(c); };
if (mode !== 'save' && mode !== 'verify') die('الاستخدام: save | verify [--dir <مجلد المعرّف>] [--state <ملف الحالة>]', 2);
const win = process.platform === 'win32';
const dir = opt('dir') || (win && process.env.ProgramData ? path.join(process.env.ProgramData, 'SecureCaseDesk') : null);
if (!dir) die('حدّد --dir (على غير Windows)', 2);
const stateFile = opt('state') || path.join(os.homedir(), '.scd-id-reboot-check.json');
const v = V.readVerifiedInstallationId({ programDataDir: dir, protector: win ? ID.dpapiProtector(execFileSync) : undefined, getMachineGuid: () => ID.defaultMachineGuid(execFileSync) });
if (!v.ok) die(`تعذّر التحقق من المعرّف: ${v.code} (${v.reason}) — لم يُغيَّر شيء`, 2);
const fp = crypto.createHash('sha256').update('SCD-FP|' + v.installationId).digest('hex').slice(0, 16);
const bootMs = Math.round(Date.now() - os.uptime() * 1000);
if (mode === 'save') {
  fs.writeFileSync(stateFile, JSON.stringify({ fp, bootMs, savedAt: new Date().toISOString(), platform: process.platform }, null, 2), 'utf8');
  console.log(`✓ حُفظت البصمة ${fp} (وقت الإقلاع الحالي ${new Date(bootMs).toISOString()})\n  الآن أعد تشغيل Windows ثم شغّل: node scripts/installation-id-reboot-check.mjs verify`);
} else {
  let s; try { s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { die('لا توجد حالة محفوظة: شغّل save قبل إعادة التشغيل', 2); }
  const rebooted = Math.abs(bootMs - s.bootMs) > 60000;
  console.log(`البصمة قبل: ${s.fp} | بعد: ${fp} | إعادة تشغيل فعلية بين المرحلتين: ${rebooted ? 'نعم' : 'لا (وقت الإقلاع لم يتغيّر)'}`);
  if (s.fp !== fp) die('✗ المعرّف تغيّر بعد إعادة التشغيل!', 3);
  if (!rebooted) die('المعرّف ثابت لكن لم يحدث إقلاع جديد بين المرحلتين؛ النتيجة لا تُحسب كاختبار إعادة تشغيل', 4);
  console.log('✓ المعرّف ثابت بعد إعادة تشغيل Windows الفعلية');
}
