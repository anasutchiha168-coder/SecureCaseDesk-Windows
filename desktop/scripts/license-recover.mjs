// الجزء 3.2.6 — أداة المالك لإصدار حزمة استرداد إداري (تُشغَّل عندك أنت فقط، لا داخل البرنامج).
// 1) العميل يولّد «طلب استرداد» من البرنامج ويرسله لك (ملف JSON).
// 2) أنت تراجع الطلب ثم تصدر الحزمة بمفتاحك الخاص (خارج المشروع):
//    node scripts/license-recover.mjs show  --request request.json
//    node scripts/license-recover.mjs issue --key "C:\Users\<أنت>\SCD-owner-private.pem" --request request.json \
//         --license-id TRIAL-AB12CD34 --owner "اسم المالك" --activated-at 2026-12-10T08:00:00.000Z [--days 30] [--version 2.2.6] \
//         [--status ACTIVE] [--rebind] [--no-sign-record] --out recovery-package.json
// مهم: --activated-at هو تاريخ التفعيل الأصلي من سجلك أنت (لا فترة جديدة). حقل lastKnown في الطلب غير موثوق (من جهاز العميل).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../electron/lib/license-owner-signature.cjs');
const RS = require('../electron/lib/license-restore.cjs');
const P = require('../electron/lib/license-period.cjs');
const R = require('../electron/lib/license-record.cjs');
const { ID_RE } = require('../electron/lib/installation-id.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (n) => { const i = argv.indexOf('--' + n); return i > 0 ? argv[i + 1] : undefined; };
const has = (n) => argv.includes('--' + n);
const die = (m, c = 1) => { console.error('✗ ' + m); process.exit(c); };

function loadRequest(f) {
  if (!f) die('حدّد --request <ملف الطلب>', 2);
  let q; try { q = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { die('تعذّرت قراءة ملف الطلب أو أنه ليس JSON'); }
  if (!q || q.kind !== RS.REQ_KIND || q.v !== 1 || !ID_RE.test(q.installationId) || !/^[0-9a-f]{32}$/.test(q.nonce)) die('ملف الطلب غير صالح');
  return q;
}

if (cmd === 'show') {
  const q = loadRequest(opt('request'));
  console.log(`معرّف التثبيت : ${q.installationId}\nسبب الطلب     : ${q.reason}\nتاريخ الطلب    : ${q.createdAt}`);
  console.log(q.lastKnown ? `آخر حالة معروفة (غير موثوقة، من جهاز العميل): ${JSON.stringify(q.lastKnown)}` : 'لا توجد حالة معروفة مرفقة — اعتمد سجلك الخاص.');
} else if (cmd === 'issue') {
  const q = loadRequest(opt('request'));
  const key = opt('key'); const out = opt('out');
  if (!key || !out) die('حدّد --key و --out', 2);
  try { S.assertOutsideProject(key, path.resolve(desktop, '..')); S.assertOutsideProject(out, path.resolve(desktop, '..')); } catch (e) { die(e.message); }
  const activatedAt = opt('activated-at'); const licenseId = opt('license-id'); const owner = opt('owner');
  if (!activatedAt || !licenseId || !owner) die('حدّد --activated-at و --license-id و --owner (من سجلك الأصلي)', 2);
  const days = opt('days') ? Number(opt('days')) : P.TRIAL_DAYS;
  let record; let recordText;
  try {
    const p = P.computePeriod(activatedAt, days);
    record = R.createRecord({ installationId: q.installationId, licenseId, ownerName: owner, activatedAt, validFrom: p.validFrom, validUntil: p.validUntil, durationDays: p.durationDays, status: opt('status') || 'ACTIVE', allowedVersion: opt('version') || '2.2.6' });
    recordText = R.serialize(record);
  } catch (e) { die('بيانات السجل غير صالحة: ' + e.message); }
  let pem; try { pem = fs.readFileSync(key, 'utf8'); } catch { die('تعذّرت قراءة المفتاح الخاص'); }
  let text;
  try {
    text = RS.signRecoveryPackage({ installationId: q.installationId, nonce: q.nonce, issuedAt: new Date().toISOString(), record: recordText, rebind: has('rebind'), recordSig: has('no-sign-record') ? null : S.signPlaintext(recordText, pem) }, pem);
  } catch { die('فشل التوقيع: تأكد أن الملف مفتاح Ed25519 خاص صالح'); }
  if (fs.existsSync(out)) die('ملف الخرج موجود مسبقاً: ' + out);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, text + '\n', { encoding: 'utf8', flag: 'wx' });
  console.log(`✓ حزمة الاسترداد: ${path.resolve(out)}\n  التثبيت ${q.installationId} | التفعيل الأصلي ${record.activatedAt} | الانتهاء ${record.validUntil}`);
} else {
  die('الأوامر: show | issue (راجع رأس الملف)', 2);
}
