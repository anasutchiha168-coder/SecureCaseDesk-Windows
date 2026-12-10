'use strict';
// الجزء 3.7.1 — فاحص أماكن تخزين الترخيص (قراءة فقط؛ لا يكتب ولا يحذف ولا يعدّل أي ملف).
// يمسح مجلدات بيانات الترخيص ويبلّغ عن: نص عادي حساس (معرّف الترخيص/التواريخ/المالك/معرّف التثبيت)، ملف ترخيص غير مغلَّف،
// مفتاح خاص، أو خلفية تخزين آمن غير DPAPI. النطاق: ملفات المجلد الأعلى + license-quarantine/ license-backups/ logs/ secure/ فقط
// (لا يلمس documents ولا قاعدة البيانات ولا مجلدات Chromium).
const fs = require('node:fs');
const path = require('node:path');
const { PRIVATE_MARKERS } = require('./license-owner-signature.cjs');
const { looksSealed } = require('./license-sealed-file.cjs');

const MAX_BYTES = 8 * 1024 * 1024;
const SUBDIRS = Object.freeze(['license-quarantine', 'license-backups', 'logs', 'secure', 'anchor']);

// جرد الأماكن المعروفة: الحماية المتوقعة لكل ملف. idPlain = يُسمح بظهور معرّف التثبيت فيه (لازم للإقلاع/للإرسال للمالك).
const INVENTORY = Object.freeze({
  'license.dat': { protection: 'AES-256-GCM + rev', sealed: true },
  'license.ledger': { protection: 'AES-256-GCM + سلسلة تجزئة', sealed: true },
  'license.audit': { protection: 'AES-256-GCM + سلسلة تجزئة', sealed: true },
  'license-hint.json': { protection: 'AES-256-GCM (3.7.1)', sealed: true },
  'license.mark': { protection: 'HMAC-SHA256 (تجزئة فقط)', sealed: false },
  'ledger.mark': { protection: 'HMAC-SHA256 (تجزئة فقط)', sealed: false },
  'audit.mark': { protection: 'HMAC-SHA256 (تجزئة فقط)', sealed: false },
  'clock.mark': { protection: 'HMAC-SHA256 (آخر وقت موثوق فقط)', sealed: false },
  'install.anchor': { protection: 'HMAC بصمة الجهاز (معرّف التثبيت للإقلاع)', sealed: false, idPlain: true },
  'license-recovery-request.json': { protection: 'HMAC + مُعدّ للإرسال للمالك', sealed: false, idPlain: true },
  'license-recovery.log': { protection: 'سجل مساعد بلا بيانات ترخيص', sealed: false },
  'items.json': { protection: 'DPAPI (Electron safeStorage)', sealed: false },
});
const SENSITIVE_KEY = /\\?"(licenseId|ownerName|activatedAt|validFrom|validUntil|durationDays)\\?"\s*:/;
const SENSITIVE_VALUE = /\bSCD-\d{8}-[0-9A-F]{8}\b/;
const ID_KEY = /\\?"installationId\\?"\s*:/;
const ID_VALUE = /\bscd1-[0-9a-f]{32}\b/;

const isSecureBackendInsecure = (text) => { try { return Object.values(JSON.parse(text).items || {}).some((it) => it && it.b && it.b !== 'dpapi'); } catch { return false; } };

function classify(name, text) {
  const inv = INVENTORY[name] || null; const out = [];
  if (PRIVATE_MARKERS.some((re) => re.test(text))) out.push(['CRITICAL', 'PRIVATE_KEY_FOUND', 'يحوي مفتاحاً خاصاً']);
  if (inv && inv.sealed && !looksSealed(text)) out.push(['HIGH', 'NOT_SEALED', 'ملف ترخيص غير مغلَّف بالتشفير']);
  if (SENSITIVE_KEY.test(text) || SENSITIVE_VALUE.test(text)) out.push(['HIGH', 'PLAINTEXT_LICENSE_DATA', 'بيانات ترخيص (معرّف/تواريخ/مالك) بنص عادي']);
  if (!(inv && inv.idPlain) && (ID_KEY.test(text) || ID_VALUE.test(text))) out.push(['MEDIUM', 'PLAINTEXT_INSTALLATION_ID', 'معرّف التثبيت بنص عادي']);
  if (name === 'items.json' && isSecureBackendInsecure(text)) out.push(['MEDIUM', 'INSECURE_SECURE_BACKEND', 'التخزين الآمن بخلفية غير DPAPI (وضع الاختبار فقط)']);
  return { inv, issues: out };
}

function filesOf(dir, fsImpl) {
  const list = [];
  let ents; try { ents = fsImpl.readdirSync(dir, { withFileTypes: true }); } catch { return list; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isFile() && !e.isSymbolicLink()) { if (INVENTORY[e.name] || /^license|\.mark$|\.anchor$|^main\.log/.test(e.name)) list.push(p); } // ملفات الترخيص فقط (لا قاعدة البيانات)
    else if (e.isDirectory() && !e.isSymbolicLink() && SUBDIRS.includes(e.name)) {
      const st = [p];
      while (st.length) {
        const d = st.pop(); let sub; try { sub = fsImpl.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const s of sub) { const q = path.join(d, s.name); if (s.isFile() && !s.isSymbolicLink()) list.push(q); else if (s.isDirectory() && !s.isSymbolicLink()) st.push(q); }
      }
    }
  }
  return list;
}

// يفحص مجلداً أو أكثر. يرجع { ok, scanned:[{file,known,protection}], findings:[{severity,code,file,message}] }.
function scanDirs(dirs, { fsImpl = fs } = {}) {
  const scanned = []; const findings = [];
  for (const dir of [].concat(dirs).filter(Boolean)) {
    for (const f of filesOf(dir, fsImpl)) {
      const name = path.basename(f); const base = /^main\.log(\.1)?$/.test(name) ? 'main.log' : name;
      let text;
      try { const st = fsImpl.statSync(f); if (st.size > MAX_BYTES) { findings.push({ severity: 'LOW', code: 'SKIPPED_LARGE', file: f, message: 'ملف كبير لم يُفحص' }); continue; } text = fsImpl.readFileSync(f, 'utf8'); } catch { findings.push({ severity: 'LOW', code: 'UNREADABLE', file: f, message: 'تعذّرت قراءة الملف' }); continue; }
      const inRoot = path.dirname(f) === path.resolve(dir) || path.dirname(f) === dir;
      const known = INVENTORY[base] || null;
      const { issues } = classify(base, text);
      scanned.push({ file: f, known: !!known, protection: known ? known.protection : (inRoot ? 'غير مرتبط بالترخيص' : 'مجلد فرعي للترخيص') });
      for (const [severity, code, message] of issues) findings.push({ severity, code, file: f, message });
    }
  }
  return Object.freeze({ ok: findings.filter((x) => x.severity !== 'LOW').length === 0, scanned, findings });
}

// يفحص شيفرة المشروع الموزَّعة (electron/ وweb-dist/ …) بحثاً عن مفتاح خاص. يتجاوز node_modules.
function scanTreeForPrivateKeys(roots, { fsImpl = fs, exts = /\.(cjs|mjs|js|json|html|css|txt|pem|key|ts|tsx|map)$/i } = {}) {
  const findings = []; const stack = [].concat(roots).filter(Boolean);
  while (stack.length) {
    const d = stack.pop(); let ents; try { ents = fsImpl.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (e.name !== 'node_modules') stack.push(p); continue; }
      if (!e.isFile() || (!exts.test(e.name) && !/\.(pem|key)$/i.test(e.name))) continue;
      try { if (fsImpl.statSync(p).size > MAX_BYTES) continue; if (PRIVATE_MARKERS.some((re) => re.test(fsImpl.readFileSync(p, 'utf8')))) findings.push({ severity: 'CRITICAL', code: 'PRIVATE_KEY_FOUND', file: p, message: 'مفتاح خاص داخل ملفات المشروع' }); } catch { /* غير قابل للقراءة */ }
    }
  }
  return Object.freeze({ ok: findings.length === 0, findings });
}

module.exports = { scanDirs, scanTreeForPrivateKeys, INVENTORY, SUBDIRS };
