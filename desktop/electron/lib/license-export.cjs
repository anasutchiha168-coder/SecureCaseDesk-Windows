'use strict';
// الجزء 3.3 — تصدير نسخة احتياطية خام من البيانات حتى بعد انتهاء الترخيص.
// القواعد: (1) لا يحذف ولا يعدّل أي ملف في مجلد البيانات؛ يقرأ فقط وينسخ إلى مجلد جديد يصنعه هو.
// (2) كل ملف يُنسخ ثم تُتحقق بصمته SHA-256 من النسخة؛ أي فشل ← يُزال مجلد النسخة الناقص فقط (لا بياناتك).
// (3) الوجهة يجب أن تكون خارج مجلد بيانات البرنامج. (4) النسخة مشفّرة كما هي (SQLCipher) ومفتاحها في DPAPI ولا يُصدَّر.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { ScdError } = require('./errors.cjs');

const FORMAT = 'SCD-RAW-BACKUP-1';
const MAX_FILES = 200000;
const README = [
  'نسخة احتياطية من بيانات SecureCaseDesk (أُنشئت بعد انتهاء الترخيص أو تعطّله).',
  '',
  '• المجلد data يحوي نسخة طبق الأصل من مجلد بيانات البرنامج (قاعدة البيانات المشفّرة والمرفقات).',
  '• الملف MANIFEST.json يحوي حجم كل ملف وبصمته SHA-256 للتحقق من سلامة النسخة.',
  '• قاعدة البيانات مشفّرة بـ SQLCipher، ومفتاحها محمي بحساب Windows على الجهاز الأصلي ولا يُصدَّر.',
  '  لذلك تُفتح النسخة بالبرنامج على هذا الجهاز وبحساب Windows نفسه بعد تجديد الترخيص.',
  '• لم يُحذف أو يُعدَّل أي شيء في بياناتك الأصلية.',
].join('\r\n');

const err = (c, m) => new ScdError(c, m);
const within = (base, p) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const pad = (n) => String(n).padStart(2, '0');
const stamp = (t) => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };

function walk(root) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? path.join(rel, ent.name) : ent.name;
      if (ent.isSymbolicLink()) continue; // لا نتبع الروابط خارج المجلد
      if (ent.isDirectory()) stack.push(r);
      else if (ent.isFile()) { out.push(r); if (out.length > MAX_FILES) throw err('EXPORT_FAILED', 'عدد الملفات كبير جداً'); }
    }
  }
  return out.sort();
}

async function copyHash(src, dst) {
  const h = crypto.createHash('sha256');
  let size = 0;
  await pipeline(
    fs.createReadStream(src),
    async function* (source) { for await (const c of source) { h.update(c); size += c.length; yield c; } },
    fs.createWriteStream(dst, { flags: 'wx' }),
  );
  return { sha256: h.digest('hex'), size };
}
async function hashFile(file) {
  const h = crypto.createHash('sha256');
  let size = 0;
  for await (const c of fs.createReadStream(file)) { h.update(c); size += c.length; }
  return { sha256: h.digest('hex'), size };
}

function createDataExporter(opts = {}) {
  const { documentsDir, userDataDir, closeDb, logger, getState } = opts;
  const appVersion = opts.appVersion || '';
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (typeof documentsDir !== 'string' || !documentsDir || typeof userDataDir !== 'string' || !userDataDir) throw err('INVALID_PAYLOAD', 'documentsDir و userDataDir مطلوبان');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* */ } };
  let busy = false;

  async function exportTo(destRoot) {
    if (busy) throw err('EXPORT_BUSY', 'عملية تصدير جارية بالفعل');
    if (typeof destRoot !== 'string' || !path.isAbsolute(destRoot)) throw err('EXPORT_DEST_INVALID', 'مجلد الحفظ غير صالح');
    let dest;
    try { dest = fs.realpathSync(destRoot); if (!fs.statSync(dest).isDirectory()) throw new Error('x'); } catch { throw err('EXPORT_DEST_INVALID', 'مجلد الحفظ غير موجود'); }
    let src; let ud;
    try { src = fs.realpathSync(documentsDir); ud = fs.realpathSync(userDataDir); } catch { throw err('EXPORT_NO_DATA', 'لا توجد بيانات لتصديرها'); }
    if (within(ud, dest) || within(src, dest)) throw err('EXPORT_DEST_INVALID', 'اختر مجلداً خارج مجلد بيانات البرنامج');
    busy = true;
    let folder = null;
    try {
      try { closeDb && closeDb(); } catch { /* إغلاق نظيف للقاعدة قبل النسخ */ }
      const files = walk(src);
      if (!files.length) throw err('EXPORT_NO_DATA', 'لا توجد بيانات لتصديرها');
      for (let i = 0; i < 100 && !folder; i++) {
        const p = path.join(dest, 'SecureCaseDesk-Backup-' + stamp(now()) + (i ? '-' + (i + 1) : ''));
        try { fs.mkdirSync(p); folder = p; } catch (e) { if (e.code !== 'EEXIST') throw err('EXPORT_DEST_INVALID', 'تعذّر الإنشاء في المجلد المختار'); }
      }
      if (!folder) throw err('EXPORT_DEST_INVALID', 'تعذّر إنشاء مجلد النسخة');
      const entries = [];
      for (const rel of files) {
        const to = path.join(folder, 'data', rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        const r = await copyHash(path.join(src, rel), to);
        const v = await hashFile(to);
        if (v.sha256 !== r.sha256 || v.size !== r.size) throw err('EXPORT_FAILED', 'فشل التحقق من سلامة النسخة');
        entries.push({ path: rel.split(path.sep).join('/'), size: r.size, sha256: r.sha256 });
      }
      const totalBytes = entries.reduce((a, e) => a + e.size, 0);
      const manifest = { format: FORMAT, createdAt: new Date(now()).toISOString(), appVersion, licenseState: typeof getState === 'function' ? getState() : null, fileCount: entries.length, totalBytes, files: entries };
      fs.writeFileSync(path.join(folder, 'MANIFEST.json'), JSON.stringify(manifest, null, 2), 'utf8');
      fs.writeFileSync(path.join(folder, 'README-AR.txt'), '\ufeff' + README, 'utf8');
      log('info', `license-export: ${entries.length} ملف / ${totalBytes} بايت`);
      return { folder, fileCount: entries.length, totalBytes };
    } catch (e) {
      if (folder) { try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* مجلد النسخة الناقص فقط */ } }
      log('warn', 'license-export: فشل ' + (e && e.code ? e.code : e && e.message));
      throw e instanceof ScdError ? e : err('EXPORT_FAILED', 'تعذّر إكمال التصدير؛ لم تتأثر بياناتك الأصلية');
    } finally { busy = false; }
  }
  return { exportTo };
}

module.exports = { createDataExporter, FORMAT };
