// الجزء 3.4 — أداة المالك لإصدار التراخيص (تُشغَّل عندك أنت فقط، لا داخل البرنامج ولا في EXE).
// الأوامر:
//   node scripts/license-issue.mjs issue --key "C:\Users\<أنت>\SCD-owner-private.pem" --installation-id scd1-... \
//        [--days 30] [--version 2.2.6] [--owner "Anas oblai"] [--customer "وصف العميل (للدفتر فقط)"] \
//        [--license-id ID] [--registry <دفتر.jsonl>] [--valid-from 2026-12-10T08:00:00.000Z  (بداية الصلاحية؛ مرادف --issued-at؛ النهاية = البداية + days×24h تلقائياً)] --out "C:\Users\<أنت>\licenses\ترخيص.scdlic.json"
//   node scripts/license-issue.mjs verify --file ترخيص.scdlic.json
//   node scripts/license-issue.mjs list [--registry <دفتر.jsonl>] [--installation-id scd1-...]
// المفتاح الخاص والملف الناتج والدفتر يجب أن تكون كلها خارج مجلد المشروع. الدفتر الافتراضي بجوار المفتاح الخاص.
// --keys <ملف> اختياري لاستبدال owner-public-keys.json (للاختبارات فقط).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../electron/lib/license-owner-signature.cjs');
const P = require('../electron/lib/license-period.cjs');
const L = require('./lib/license-issuer.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectRoot = path.resolve(desktop, '..');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8')).version;

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (n) => { const i = argv.indexOf('--' + n); return i > 0 ? argv[i + 1] : undefined; };
const die = (m, c = 1) => { console.error('✗ ' + m); process.exit(c); };
const outside = (f, what) => { try { S.assertOutsideProject(f, projectRoot); } catch (e) { die(`${what}: ${e.message}`); } };
const loadKeys = () => { try { return S.loadPublicKeys(opt('keys') ? path.resolve(opt('keys')) : undefined); } catch (e) { return die(e.message); } };
const fmt = (e) => `${e.code || 'ERROR'} — ${e.message}`;

if (cmd === 'issue') {
  const key = opt('key'); const out = opt('out'); const id = opt('installation-id');
  if (!key || !out || !id) die('حدّد --key و --installation-id و --out', 2);
  outside(key, 'المفتاح الخاص'); outside(out, 'ملف الترخيص');
  const registryFile = path.resolve(opt('registry') || path.join(path.dirname(path.resolve(key)), 'SCD-license-registry.jsonl'));
  outside(registryFile, 'دفتر الإصدار');
  const daysArg = opt('days');
  const days = daysArg === undefined ? undefined : (/^\d+$/.test(daysArg) ? Number(daysArg) : NaN);
  let pem; try { pem = fs.readFileSync(key, 'utf8'); } catch { die('تعذّرت قراءة المفتاح الخاص'); }
  if (fs.existsSync(out)) die('ملف الخرج موجود مسبقاً ولن يُستبدل: ' + out);
  let issued; let customer; let reg; let prior;
  try {
    customer = L.cleanCustomer(opt('customer'));
    reg = L.openRegistry(registryFile);
    const licenseId = opt('license-id');
    if (licenseId !== undefined && reg.has(licenseId)) die(`معرّف الترخيص مستخدم من قبل: ${licenseId}`);
    prior = reg.forInstallation(id).length;
    issued = L.issueLicense({
      privateKeyPem: pem, keys: loadKeys(), installationId: id, days, version: opt('version') || pkgVersion,
      ownerName: opt('owner'), licenseId, issuedAt: opt('issued-at'), validFrom: opt('valid-from'),
    });
    if (reg.has(issued.record.licenseId)) die('تصادم نادر في معرّف الترخيص؛ أعد المحاولة');
  } catch (e) { die(fmt(e)); }
  try {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, issued.text, { encoding: 'utf8', flag: 'wx' });
  } catch (e) { die('تعذّرت كتابة ملف الترخيص: ' + (e && e.code ? e.code : 'IO')); }
  try { reg.append(L.registryEntry(issued, customer)); } catch (e) {
    try { fs.unlinkSync(out); } catch { /* لا شيء */ }
    die('تعذّر تسجيل الإصدار في الدفتر فأُلغي الملف: ' + fmt(e));
  }
  const r = issued.record;
  console.log(`✓ ملف الترخيص : ${path.resolve(out)}`);
  console.log(`  معرّف الترخيص : ${r.licenseId}${prior ? `   (إصدار رقم ${prior + 1} لهذا التثبيت — تجديد)` : ''}`);
  console.log(`  التثبيت       : ${r.installationId}`);
  console.log(`  المالك        : ${r.ownerName}`);
  console.log(`  الفترة        : ${r.validFrom} → ${r.validUntil}  (${r.durationDays} يوماً)`);
  console.log(`  الإصدار المسموح: ${r.allowedVersion}   | المفتاح: ${issued.kid}`);
  console.log(`  بصمة الملف    : ${issued.fileSha256}`);
  console.log(`  الدفتر        : ${registryFile}`);
} else if (cmd === 'verify') {
  const f = opt('file'); if (!f) die('حدّد --file', 2);
  let text; try { text = fs.readFileSync(f, 'utf8'); } catch { die('تعذّرت قراءة ملف الترخيص'); }
  try {
    const c = L.checkLicenseFile(text, loadKeys()); const r = c.record;
    const ev = P.evaluatePeriod(r, Date.now());
    console.log(`✓ الترخيص سليم (توقيع + بنية + فترة)\n  ${r.licenseId} | ${r.ownerName} | ${r.installationId}\n  ${r.validFrom} → ${r.validUntil} (${r.durationDays} يوماً) | الإصدار ${r.allowedVersion} | المفتاح ${c.kid}`);
    console.log(`  الآن: ${ev.state === 'ACTIVE' ? `سارٍ، المتبقي ${ev.remainingDays} يوماً` : 'منتهي'}`);
  } catch (e) { die(fmt(e)); }
} else if (cmd === 'list') {
  const reg = opt('registry'); if (!reg) die('حدّد --registry', 2);
  let rows; try { rows = L.openRegistry(path.resolve(reg)).read(); } catch (e) { die(fmt(e)); }
  const id = opt('installation-id'); if (id) rows = rows.filter((e) => e.installationId === id);
  if (!rows.length) console.log('لا توجد تراخيص مسجَّلة.');
  for (const e of rows) console.log(`${e.licenseId} | ${e.installationId} | ${e.customer || '-'} | ${e.issuedAt} → ${e.validUntil} (${e.durationDays} يوماً) | ${e.allowedVersion}`);
} else {
  die('الأوامر: issue | verify | list (راجع رأس الملف)', 2);
}
