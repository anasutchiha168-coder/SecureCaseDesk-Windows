// الجزء 3.7.3.3.5 — فحص DPAPI(LocalMachine) وicacls الفعليين على Windows الحقيقي (لا يعمل على Linux).
// لا يلمس بيانات الترخيص الحقيقية: يستعمل مجلداً مستقلاً %ProgramData%\SecureCaseDesk\license-store-check
// الاستعمال (PowerShell، دون صلاحيات مسؤول مطلوبة للقراءة؛ الكتابة في ProgramData قد تحتاج مسؤولاً):
//   node scripts/license-storage-windows-check.mjs write     ← حساب Windows الأول: يكتب جيلاً تجريبياً
//   (أعد تشغيل Windows ثم)  node scripts/license-storage-windows-check.mjs read
//   (سجّل الدخول بحساب Windows آخر ثم) node scripts/license-storage-windows-check.mjs read
//   node scripts/license-storage-windows-check.mjs clean     ← يحذف مجلد الفحص فقط
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const S = require(path.join(here, '..', 'electron/lib/license-storage.cjs'));
if (process.platform !== 'win32') { console.log('هذا الفحص لـ Windows فقط. الحالة: تخطّي'); process.exit(0); }
const cmd = process.argv[2] || 'help';
const dir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'SecureCaseDesk', 'license-store-check');
const MARK = 'SCD-3.7.3.3.5-CHECK';
const out = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) process.exitCode = 1; };
const st = () => S.createDefaultProtectedStore({ dir, name: 'wincheck', execFileSync, platform: 'win32' });
try {
  if (cmd === 'write') {
    const s = st(); out(s.mode === 'dpapi-machine', `نمط الحماية = ${s.mode}`);
    const w = s.write(`${MARK}|${new Date().toISOString()}|${process.env.USERNAME}`); out(w.ok, `كُتب الجيل ${w.generation}`);
    const r = s.read(); out(r.text.startsWith(MARK), 'قراءة فورية ناجحة');
    out(!fs.readFileSync(w.file, 'utf8').includes(MARK), 'الملف على القرص لا يحوي النص صريحاً (DPAPI يعمل)');
    const rh = s.reharden(); out(rh.failed === 0, `icacls: نجح=${rh.done} فشل=${rh.failed}`);
    try { console.log(String(execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [w.file], { encoding: 'utf8' })).trim()); } catch { /* عرض فقط */ }
    const o = JSON.parse(fs.readFileSync(w.file, 'utf8')); const bak = JSON.stringify(o); o.d = o.d.slice(0, -4) + 'AAAA';
    const tamper = S.createDefaultProtectedStore({ dir: path.join(dir, 'tamper'), name: 'wincheck', execFileSync, platform: 'win32' });
    const tw = tamper.write(MARK); const to = JSON.parse(fs.readFileSync(tw.file, 'utf8')); to.d = to.d.slice(0, -4) + 'AAAA'; fs.writeFileSync(tw.file, JSON.stringify(to));
    let threw = false; try { tamper.read(); } catch { threw = true; } out(threw, 'الملف المعبوث به يُرفض'); void bak;
  } else if (cmd === 'read') {
    const r = st().read(); out(!!r && r.text.startsWith(MARK), r ? `قراءة ناجحة من الجيل ${r.generation} — الحساب الحالي: ${process.env.USERNAME}` : 'لا بيانات (نفّذ write أولاً)');
    if (r) console.log('المحتوى:', r.text);
  } else if (cmd === 'clean') {
    fs.rmSync(dir, { recursive: true, force: true }); out(!fs.existsSync(dir), 'حُذف مجلد الفحص فقط');
  } else console.log('write | read | clean');
} catch (e) { out(false, `${e.code || 'ERR'}: ${e.message}`); }
