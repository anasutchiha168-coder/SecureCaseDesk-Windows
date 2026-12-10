// الجزء 3.2.5 — أداة المالك: تولّد زوج مفاتيح Ed25519 للتراخيص.
// الاستخدام:  node scripts/license-keygen.mjs --out "C:\Users\<أنت>\SCD-owner-private.pem"
// المفتاح الخاص يُكتب في المسار الذي تحدده (يجب أن يكون خارج المشروع) ولا يُضاف لأي ملف داخله؛ احتفظ بنسخة احتياطية آمنة.
// المفتاح العام يُضاف إلى electron/lib/owner-public-keys.json (هو وحده الذي يدخل EXE).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../electron/lib/license-owner-signature.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--out');
const out = i > 0 ? process.argv[i + 1] : null;
if (!out) { console.error('✗ حدّد --out <مسار المفتاح الخاص خارج المشروع>'); process.exit(2); }
try { S.assertOutsideProject(out, path.resolve(desktop, '..')); } catch (e) { console.error('✗ ' + e.message); process.exit(1); }
if (fs.existsSync(out)) { console.error('✗ الملف موجود مسبقاً؛ لن يُستبدل مفتاح خاص قائم: ' + out); process.exit(1); }
const { publicKeyPem, privateKeyPem } = require('./lib/owner-keygen.cjs').generateOwnerKeyPair();
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, privateKeyPem, { mode: 0o600, flag: 'wx' });
const kf = S.KEYS_FILE;
const cur = fs.existsSync(kf) ? JSON.parse(fs.readFileSync(kf, 'utf8')) : { keys: [] };
const kid = 'owner-' + new Date().toISOString().slice(0, 10) + '-' + (cur.keys.length + 1);
cur.keys.push({ kid, publicKeyPem });
fs.writeFileSync(kf, JSON.stringify(cur, null, 2) + '\n', 'utf8');
console.log(`✓ المفتاح الخاص: ${path.resolve(out)}  (لا يُرفع إلى GitHub ولا يوضع في المشروع)`);
console.log(`✓ المفتاح العام أُضيف: ${kid}`);
