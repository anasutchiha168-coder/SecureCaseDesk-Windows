// الجزء 3.7.1 — أداة فحص أماكن تخزين الترخيص (قراءة فقط).
// الاستخدام:  node scripts/license-storage-scan.mjs [--dir <مجلد>]... [--project] [--json]
//   بلا --dir: يفحص %APPDATA%\SecureCaseDesk و %ProgramData%\SecureCaseDesk (أو SCD_DATA_DIR) إن وُجدت.
//   --project: يفحص أيضاً electron/ و web-dist/ بحثاً عن مفتاح خاص.
// رمز الخروج: 0 = سليم، 1 = وُجدت مشكلة (CRITICAL/HIGH/MEDIUM)، 2 = خطأ استخدام.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const A = require('../electron/lib/license-storage-audit.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dirs = []; let project = false; let json = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir') { if (!args[i + 1]) { console.error('✗ --dir يحتاج مساراً'); process.exit(2); } dirs.push(path.resolve(args[++i])); }
  else if (args[i] === '--project') project = true;
  else if (args[i] === '--json') json = true;
  else { console.error('✗ وسيط غير معروف: ' + args[i]); process.exit(2); }
}
if (!dirs.length) {
  const env = process.env;
  if (env.SCD_DATA_DIR) dirs.push(path.resolve(env.SCD_DATA_DIR));
  else if (env.APPDATA) dirs.push(path.join(env.APPDATA, 'SecureCaseDesk'));
  else dirs.push(path.join(os.homedir(), '.config', 'SecureCaseDesk'));
  if (env.ProgramData) dirs.push(path.join(env.ProgramData, 'SecureCaseDesk'));
}
const existing = dirs.filter((d) => fs.existsSync(d));
const res = A.scanDirs(existing);
const proj = project ? A.scanTreeForPrivateKeys([path.join(desktop, 'electron'), path.join(desktop, 'web-dist')]) : { ok: true, findings: [] };
const findings = [...res.findings, ...proj.findings];
const bad = findings.filter((f) => f.severity !== 'LOW');
if (json) console.log(JSON.stringify({ dirs: existing, scanned: res.scanned, findings, ok: bad.length === 0 }, null, 2));
else {
  console.log('مجلدات مفحوصة: ' + (existing.join(' | ') || '(لا يوجد مجلد بيانات بعد)'));
  for (const s of res.scanned.filter((x) => x.known)) console.log('  ✓ ' + path.basename(s.file).padEnd(32) + s.protection);
  for (const f of findings) console.log(`  ✗ [${f.severity}] ${f.code}: ${f.file} — ${f.message}`);
  console.log(bad.length ? `\n✗ ${bad.length} مشكلة تخزين` : '\n✓ لا نص عادي حساس ولا مفتاح خاص في أماكن تخزين الترخيص');
}
process.exit(bad.length ? 1 : 0);
