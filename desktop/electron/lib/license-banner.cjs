'use strict';
// الجزء 3.3 — حقن شارة الترخيص في الواجهة من العملية الرئيسية (لا تعديل على src ولا على حزمة الويب).
// يُحقن فقط عند سريان الترخيص وفي صفحة موثوقة؛ شاشة البوابة لها واجهتها الخاصة.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'license-gate');
const FILES = Object.freeze(['notice-core.js', 'banner.js']);
let cache = null;

function loadSource(dir = DIR, fsImpl = fs) {
  const useCache = dir === DIR && fsImpl === fs;
  if (useCache && cache) return cache;
  const src = FILES.map((f) => fsImpl.readFileSync(path.join(dir, f), 'utf8')).join('\n;\n');
  if (useCache) cache = src;
  return src;
}

async function injectLicenseBanner(wc, gate, opts = {}) {
  const { logger, isTrusted = () => true, dir, fsImpl } = opts;
  try {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return false;
    if (!gate || !gate.isAllowed()) return false;
    if (!isTrusted(wc.getURL())) return false;
    await wc.executeJavaScript(loadSource(dir, fsImpl), false);
    return true;
  } catch (e) {
    try { logger && logger.warn('license-banner: ' + (e && e.message)); } catch { /* */ }
    return false;
  }
}

module.exports = { injectLicenseBanner, loadSource, FILES };
