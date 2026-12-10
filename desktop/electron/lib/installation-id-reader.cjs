'use strict';
// 3.7.3.2.4.1 — قراءة معرّف التثبيت من موقع التخزين الدائم (قراءة فقط).
// - لا تكتب ولا تولّد ولا ترمّم ولا تفك الحماية: النص يُرجَع كما هو (فك DPAPI والتحقق = 3.7.3.2.4.2).
// - لا ترمي عند أخطاء الملف؛ ترجع حالة صريحة: FOUND | ABSENT | EMPTY | UNREADABLE.
// - مستقلة عن installation-id.cjs (لا تعدّل دوال التوليد/التخزين، وتتجنب «ترقية» الملف القديم التي تفعلها fileAnchor.read).
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');

const ANCHOR_FILE = 'install.anchor'; // نفس اسم الملف في fileAnchor
const PROTECTED_PREFIX = 'dpapi1:';   // نفس بادئة 3.7.3.2.3
const MAX_BYTES = 8192;               // السجل الحقيقي أقل من 500 بايت؛ أكبر من هذا = غير سليم

// نفس منطق license-service: %ProgramData%\SecureCaseDesk على Windows، وإلا userData\anchor
function installationIdFilePath(opts = {}) {
  const { userDataDir, env = process.env, platform = process.platform } = opts;
  let dir = opts.programDataDir;
  if (dir === undefined) dir = platform === 'win32' && env.ProgramData ? path.join(env.ProgramData, 'SecureCaseDesk') : null;
  if (!dir) {
    if (typeof userDataDir !== 'string' || !userDataDir) throw new ScdError('INVALID_PAYLOAD', 'تعذّر تحديد مسار ملف معرّف التثبيت');
    dir = path.join(userDataDir, 'anchor');
  }
  return path.join(dir, ANCHOR_FILE);
}

function readInstallationIdFile(file, fsImpl = fs) {
  if (typeof file !== 'string' || !file) throw new ScdError('INVALID_PAYLOAD', 'مسار الملف مطلوب');
  let st;
  try { st = fsImpl.statSync(file); } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { status: 'ABSENT', file };
    return { status: 'UNREADABLE', file, code: (e && e.code) || 'STAT_FAILED' };
  }
  if (!st.isFile()) return { status: 'UNREADABLE', file, code: 'NOT_A_FILE' };
  if (st.size === 0) return { status: 'EMPTY', file };
  if (st.size > MAX_BYTES) return { status: 'UNREADABLE', file, code: 'TOO_LARGE' };
  let raw;
  try { raw = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { status: 'ABSENT', file }; // حُذف بين stat والقراءة
    return { status: 'UNREADABLE', file, code: (e && e.code) || 'READ_FAILED' };
  }
  if (raw.trim() === '') return { status: 'EMPTY', file };
  return { status: 'FOUND', file, raw, protected: raw.startsWith(PROTECTED_PREFIX) };
}

// الواجهة المختصرة: تحديد المسار ثم القراءة
function readInstallationId(opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  return readInstallationIdFile(installationIdFilePath(opts), fsImpl);
}

module.exports = { installationIdFilePath, readInstallationIdFile, readInstallationId, ANCHOR_FILE, PROTECTED_PREFIX, MAX_BYTES };
