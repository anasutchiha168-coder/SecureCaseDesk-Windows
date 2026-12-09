'use strict';
// الجزء 3.2.5 — التوقيع الرقمي للمالك (Ed25519): التحقق بالمفتاح العام فقط داخل البرنامج.
// المفتاح الخاص لا يوجد في أي ملف من المشروع ولا في EXE؛ يُولَّد خارج المشروع بـ scripts/license-keygen.mjs.
// صيغة الرسالة الموقَّعة: "SCD-LICENSE-OWNER-v1\n" + نص السجل القانوني (serialize من 3.2.3).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');

const DOMAIN = 'SCD-LICENSE-OWNER-v1\n';
const KEYS_FILE = path.join(__dirname, 'owner-public-keys.json');
// تُبنى من أجزاء كي لا يحوي المصدر نفسه نصاً يطابق الماركر (فحص «لا مفتاح خاص في المشروع» يمسح هذا المجلد).
const PRIVATE_MARKERS = [new RegExp('-----BEGIN (?:[A-Z]+ )?PRIV' + 'ATE KEY-----'), new RegExp('-----BEGIN OPENSSH PRIV' + 'ATE KEY-----')];

const messageOf = (plaintext) => Buffer.from(DOMAIN + plaintext, 'utf8');

// keys: [{ kid, publicKeyPem }]. يرجع true فقط لتوقيع صحيح من أحد المفاتيح العامة.
function verifyOwnerSignature(plaintext, sigB64, keys) {
  if (typeof plaintext !== 'string' || typeof sigB64 !== 'string' || !Array.isArray(keys) || keys.length === 0) return false;
  let sig;
  try { sig = Buffer.from(sigB64, 'base64'); } catch { return false; }
  if (sig.length !== 64) return false;
  for (const k of keys) {
    try {
      const pub = crypto.createPublicKey(k.publicKeyPem);
      if (pub.asymmetricKeyType === 'ed25519' && crypto.verify(null, messageOf(plaintext), pub, sig)) return true;
    } catch { /* مفتاح غير صالح: يُتجاهل */ }
  }
  return false;
}

// يحمّل المفاتيح العامة فقط. أي ملف يحوي مادة مفتاح خاص يُرفض بالكامل (فشل مغلق).
function loadPublicKeys(file = KEYS_FILE, fsImpl = fs) {
  let text;
  try { text = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return [];
    throw new ScdError('OWNER_KEYS_INVALID', 'تعذّرت قراءة المفاتيح العامة');
  }
  if (PRIVATE_MARKERS.some((re) => re.test(text))) throw new ScdError('OWNER_KEYS_INVALID', 'الملف يحوي مفتاحاً خاصاً — مرفوض');
  let o;
  try { o = JSON.parse(text); } catch { throw new ScdError('OWNER_KEYS_INVALID', 'ملف المفاتيح العامة تالف'); }
  if (!o || !Array.isArray(o.keys)) throw new ScdError('OWNER_KEYS_INVALID', 'بنية ملف المفاتيح غير صحيحة');
  return o.keys.map((k) => {
    if (!k || typeof k.kid !== 'string' || typeof k.publicKeyPem !== 'string') throw new ScdError('OWNER_KEYS_INVALID', 'مفتاح عام غير صالح');
    const pub = crypto.createPublicKey(k.publicKeyPem);
    if (pub.asymmetricKeyType !== 'ed25519') throw new ScdError('OWNER_KEYS_INVALID', 'يجب أن يكون المفتاح Ed25519');
    return Object.freeze({ kid: k.kid, publicKeyPem: k.publicKeyPem });
  });
}

// أدوات المالك (لا تُستدعى من البرنامج): توليد زوج مفاتيح، توقيع، وتأكيد أن مسار المفتاح الخاص خارج المشروع.
function generateOwnerKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
function signPlaintext(plaintext, privateKeyPem) {
  return crypto.sign(null, messageOf(plaintext), crypto.createPrivateKey(privateKeyPem)).toString('base64');
}
function assertOutsideProject(file, projectRoot) {
  const rel = path.relative(path.resolve(projectRoot), path.resolve(file));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new ScdError('OWNER_KEY_INSIDE_PROJECT', 'المفتاح الخاص يجب أن يُحفظ خارج مجلد المشروع');
  }
}

module.exports = {
  DOMAIN, KEYS_FILE, PRIVATE_MARKERS,
  verifyOwnerSignature, loadPublicKeys, generateOwnerKeyPair, signPlaintext, assertOutsideProject,
};
