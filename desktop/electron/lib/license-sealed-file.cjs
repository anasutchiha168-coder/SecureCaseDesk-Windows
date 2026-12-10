'use strict';
// الجزء 3.7.1 — تغليف الملفات المساعدة الصغيرة (AES-256-GCM): سرية + كشف أي تعديل.
// المفتاح مشتق HKDF من مادة مفتاح الترخيص نفسها (بصمة الجهاز + معرّف التثبيت) مع ملح خاص بكل ملف.
// الفشل مغلق: أي خلل (مفتاح غير متاح/تعديل/صيغة) يرجع null ولا يرجع نصاً جزئياً أبداً.
const crypto = require('node:crypto');

const V = 1;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const keyOf = (material, salt) => (typeof material === 'string' && material.length >= 16 && typeof salt === 'string' && salt
  ? Buffer.from(crypto.hkdfSync('sha256', material, salt, 'aes-256-gcm', 32)) : null);
const aad = (salt) => Buffer.from(`SCD-SEALED|${V}|${salt}`, 'utf8');

function seal(plain, material, salt) {
  const k = keyOf(material, salt);
  if (!k || typeof plain !== 'string') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(aad(salt));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return JSON.stringify({ v: V, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') });
}

function open(text, material, salt) {
  const k = keyOf(material, salt);
  if (!k || typeof text !== 'string' || text.length === 0 || text.length > 65536) return null;
  let e; try { e = JSON.parse(text); } catch { return null; }
  if (!e || e.v !== V || ![e.iv, e.tag, e.ct].every((x) => typeof x === 'string' && B64.test(x))) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(e.iv, 'base64')); d.setAAD(aad(salt)); d.setAuthTag(Buffer.from(e.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
  } catch { return null; }
}

// شكل المغلَّف فقط (دون مفتاح): يستعمله فاحص أماكن التخزين.
function looksSealed(text) {
  let e; try { e = JSON.parse(text); } catch { return false; }
  return !!e && typeof e === 'object' && [e.iv, e.tag, e.ct].every((x) => typeof x === 'string' && B64.test(x));
}

module.exports = { seal, open, looksSealed };
