'use strict';
// الجزء 3.6.4 — دفتر التجديدات المحمي (سلسلة تجزئة + AES-256-GCM + نسخ متعددة + مراسٍ مستقلة).
// الغرض: منع تطبيق ملف الترخيص نفسه مرتين (حتى بعد إعادة التشغيل أو بعد تجديد لاحق)، وحفظ تاريخ كل تجديد ناجح.
// الحماية مماثلة للخزنة (3.2.5) بمفتاح مشتق منفصل: تعديل أي بايت = فشل، حذف كل النسخ مع بقاء مرساة = LEDGER_DELETED،
// استعادة نسخة أقدم = LEDGER_ROLLBACK، وكل ذلك يوقف التجديد (فشل مغلق) ولا يمسّ الترخيص ولا بيانات المستخدم.
// حدّ معلن: كالخزنة، يكشف العبث ولا يمنع من يملك الشيفرة وصلاحيات الجهاز؛ والاسترداد الإداري = 3.6.9.
const crypto = require('node:crypto');
const { ScdError } = require('./errors.cjs');

const VERSION = 1;
const SALT = 'SCD-LICENSE-LEDGER-v1';
const MAX_FILE = 256 * 1024;
const MAX_ENTRIES = 2000;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ENTRY_FIELDS = ['seq', 'at', 'kind', 'licenseId', 'fileSha256', 'previousUntil', 'newUntil', 'addedDays', 'totalDays', 'vaultRev', 'prev'];
const err = (code, msg) => new ScdError(code, msg);
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const GENESIS = '0'.repeat(64);

function entryHash(e, cols = ENTRY_FIELDS) {
  const o = {}; for (const k of cols) o[k] = e[k];
  return sha(JSON.stringify(o));
}

function createLedger(opts = {}) {
  const { records, markers, getKeyMaterial, logger } = opts;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  if (!Array.isArray(records) || !records.length) throw err('INVALID_PAYLOAD', 'ledger records مطلوبة');
  if (!Array.isArray(markers) || !markers.length) throw err('INVALID_PAYLOAD', 'ledger markers مطلوبة');
  if (typeof getKeyMaterial !== 'function') throw err('INVALID_PAYLOAD', 'getKeyMaterial مطلوب');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  // 3.6.8: الدفتر نفسه يخدم سجل التدقيق بحقول إضافية ومفتاح مستقل
  const extra = opts.extraFields || [];
  const cols = [...ENTRY_FIELDS, ...extra];
  const salt = opts.salt || SALT; const maxFile = opts.maxFile || MAX_FILE;
  const avail = (s) => { try { return s.available(); } catch { return false; } };

  function key() {
    let m; try { m = getKeyMaterial(); } catch { m = null; }
    if (typeof m !== 'string' || m.length < 16) throw err('LEDGER_KEY_UNAVAILABLE', 'تعذّر اشتقاق مفتاح دفتر التجديدات');
    return Buffer.from(crypto.hkdfSync('sha256', m, salt, 'aes-256-gcm', 32));
  }
  const aad = (rev) => Buffer.from(`SCD-LED|${VERSION}|${rev}`, 'utf8');

  function checkChain(entries) {
    if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) return false;
    let prev = GENESIS;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || typeof e !== 'object' || e.seq !== i + 1 || e.prev !== prev || typeof e.hash !== 'string' || entryHash(e, cols) !== e.hash) return false;
      prev = e.hash;
    }
    return true;
  }
  function seal(entries, rev, k) {
    const plaintext = JSON.stringify({ entries });
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(aad(rev));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return { text: JSON.stringify({ v: VERSION, rev, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') }), hash: sha(plaintext) };
  }
  function unseal(text, k) {
    if (typeof text !== 'string' || !text || text.length > maxFile) return { ok: false };
    let e; try { e = JSON.parse(text); } catch { return { ok: false }; }
    if (!e || e.v !== VERSION || !Number.isInteger(e.rev) || e.rev < 0 || ![e.iv, e.tag, e.ct].every((x) => typeof x === 'string' && B64.test(x))) return { ok: false };
    let plaintext;
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(e.iv, 'base64')); d.setAAD(aad(e.rev)); d.setAuthTag(Buffer.from(e.tag, 'base64'));
      plaintext = Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
    } catch { return { ok: false }; }
    let o; try { o = JSON.parse(plaintext); } catch { return { ok: false }; }
    if (!o || !checkChain(o.entries) || o.entries.length !== e.rev) return { ok: false };
    return { ok: true, rev: e.rev, entries: o.entries, text, hash: sha(plaintext) };
  }
  const tag = (k, rev, hash) => crypto.createHmac('sha256', k).update(`ledmark|${rev}|${hash}`, 'utf8').digest('hex');
  const markText = (k, rev, hash) => JSON.stringify({ v: VERSION, rev, rh: hash, tag: tag(k, rev, hash) });
  function parseMark(text, k) {
    let o; try { o = JSON.parse(text); } catch { return null; }
    if (!o || o.v !== VERSION || !Number.isInteger(o.rev) || o.rev < 0 || !/^[0-9a-f]{64}$/.test(o.rh || '') || !/^[0-9a-f]{64}$/.test(o.tag || '')) return null;
    const good = Buffer.from(tag(k, o.rev, o.rh), 'hex'); const got = Buffer.from(o.tag, 'hex');
    return good.length === got.length && crypto.timingSafeEqual(good, got) ? { rev: o.rev, hash: o.rh } : null;
  }
  const readSlot = (s) => { try { const t = s.read(); return t === null || t === undefined ? { st: 'absent' } : { st: 'present', text: String(t) }; } catch { return { st: 'unreadable' }; } };

  // يرجع { entries } أو يرمي LEDGER_TAMPERED / LEDGER_DELETED / LEDGER_ROLLBACK. دفتر غير موجود إطلاقاً = فارغ.
  function inspect() {
    const k = key();
    const rSlots = records.filter(avail); const mSlots = markers.filter(avail);
    if (!rSlots.length || !mSlots.length) throw err('LEDGER_UNWRITABLE', 'لا توجد مواضع متاحة لدفتر التجديدات');
    const rs = rSlots.map((s) => { const r = readSlot(s); return { s, r, u: r.st === 'present' ? unseal(r.text, k) : null }; });
    const ms = mSlots.map((s) => { const r = readSlot(s); return { s, r, m: r.st === 'present' ? parseMark(r.text, k) : null }; });
    const good = rs.filter((x) => x.u && x.u.ok);
    const marks = ms.filter((x) => x.m).map((x) => x.m);
    if (!good.length) {
      if (rs.some((x) => x.r.st !== 'absent')) { log('error', 'license-ledger: tampered/unreadable'); throw err('LEDGER_TAMPERED', 'دفتر التجديدات تالف أو معدَّل'); }
      if (ms.some((x) => x.r.st !== 'absent')) { log('error', 'license-ledger: deleted but marker remains'); throw err('LEDGER_DELETED', 'دفتر التجديدات محذوف'); }
      return Object.freeze({ entries: Object.freeze([]), rev: 0 });
    }
    good.sort((a, b) => b.u.rev - a.u.rev);
    const best = good[0].u;
    if (good.some((x) => x.u.rev === best.rev && x.u.hash !== best.hash)) throw err('LEDGER_TAMPERED', 'نسخ دفتر التجديدات متعارضة');
    const top = marks.reduce((a, m) => Math.max(a, m.rev), 0);
    if (top > best.rev) { log('error', 'license-ledger: rollback'); throw err('LEDGER_ROLLBACK', 'دفتر التجديدات أقدم من المسجَّل (تراجع)'); }
    if (marks.some((m) => m.rev === best.rev && m.hash !== best.hash)) throw err('LEDGER_TAMPERED', 'دفتر التجديدات لا يطابق المرساة');
    for (const x of rs) { if (!(x.u && x.u.ok && x.u.rev === best.rev)) { try { x.s.write(best.text); } catch { log('warn', 'license-ledger: تعذّر ترميم نسخة'); } } }
    const mt = markText(k, best.rev, best.hash);
    for (const x of ms) { if (!(x.m && x.m.rev === best.rev && x.m.hash === best.hash)) { try { x.s.write(mt); } catch { log('warn', 'license-ledger: تعذّر ترميم مرساة'); } } }
    return Object.freeze({ entries: Object.freeze(best.entries.map((e) => Object.freeze({ ...e }))), rev: best.rev });
  }

  function append(fields) { return write(inspect().entries, fields); }
  // 3.6.9: يبدأ سلسلة جديدة فوق كل المواضع؛ يُستدعى فقط من مسار الاسترداد الموقَّع
  function reset(fields) { return write([], fields); }
  function write(list, fields) {
    const cur = { entries: list };
    const prev = cur.entries.length ? cur.entries[cur.entries.length - 1].hash : GENESIS;
    const e = { seq: cur.entries.length + 1, at: new Date(Number(now())).toISOString(), kind: fields.kind || 'RENEWAL', licenseId: fields.licenseId, fileSha256: fields.fileSha256 || null,
      previousUntil: fields.previousUntil || null, newUntil: fields.newUntil || null, addedDays: fields.addedDays === undefined ? null : fields.addedDays,
      totalDays: fields.totalDays === undefined ? null : fields.totalDays, vaultRev: fields.vaultRev === undefined ? null : fields.vaultRev, prev };
    for (const k of extra) e[k] = fields[k] ?? null;
    e.hash = entryHash(e, cols);
    const k = key(); const sealed = seal([...cur.entries, e], cur.entries.length + 1, k);
    let n = 0;
    for (const s of records.filter(avail)) { try { s.write(sealed.text); n++; } catch { log('warn', 'license-ledger: تعذّرت الكتابة'); } }
    if (!n) throw err('LEDGER_UNWRITABLE', 'تعذّر حفظ دفتر التجديدات');
    const mt = markText(k, e.seq, sealed.hash); let m = 0;
    for (const s of markers.filter(avail)) { try { s.write(mt); m++; } catch { log('warn', 'license-ledger: تعذّرت كتابة المرساة'); } }
    if (!m) throw err('LEDGER_UNWRITABLE', 'تعذّر حفظ مرساة دفتر التجديدات');
    return Object.freeze(e);
  }
  const entries = () => inspect().entries;
  const has = (licenseId) => inspect().entries.some((e) => e.licenseId === licenseId);
  const last = () => { const a = inspect().entries; return a.length ? a[a.length - 1] : null; };
  return { inspect, append, reset, entries, has, last };
}

module.exports = { createLedger, entryHash, GENESIS };
