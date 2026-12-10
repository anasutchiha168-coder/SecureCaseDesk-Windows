'use strict';
// Clock rollback guard: keeps the latest time ever seen, HMAC-sealed, in several places.
const crypto = require('node:crypto');
const TOLERANCE = 10 * 60 * 1000;
const WRITE_EVERY = 5 * 60 * 1000;

function createClockGuard({ slots, getKeyMaterial, now = Date.now }) {
  let high = 0;
  let written = 0;
  const key = () => crypto.createHash('sha256').update('SCD-CLOCK|' + getKeyMaterial()).digest();
  const tag = (t) => crypto.createHmac('sha256', key()).update(String(t)).digest('hex');
  const usable = () => slots.filter((s) => { try { return s.available(); } catch { return false; } });
  function save(t) {
    const text = JSON.stringify({ t, tag: tag(t) });
    let n = 0;
    for (const s of usable()) { try { s.write(text); n++; } catch { /* next slot */ } }
    if (n) written = t;
    return n;
  }
  function check(floor) {
    let present = 0;
    let best = 0;
    for (const s of usable()) {
      let text;
      try { text = s.read(); } catch { continue; }
      if (text === null || text === undefined) continue;
      present++;
      try {
        const m = JSON.parse(text);
        if (Number.isFinite(m.t) && m.tag === tag(m.t)) best = Math.max(best, m.t);
      } catch { /* damaged mark */ }
    }
    if (present && !best) return { ok: false, code: 'CLOCK_MARK_TAMPERED' };
    const t = Number(now());
    high = Math.max(high, best, floor);
    if (t < high - TOLERANCE) return { ok: false, code: 'CLOCK_ROLLBACK' };
    high = Math.max(high, t);
    if (!save(high)) return { ok: false, code: 'CLOCK_UNWRITABLE' };
    return { ok: true, time: high };
  }
  function tick() {
    const t = Number(now());
    if (t < high - TOLERANCE) return false;
    high = Math.max(high, t);
    if (high - written >= WRITE_EVERY) save(high);
    return true;
  }
  // 3.7.2.3: حفظ صريح لآخر وقت موثوق (يُستدعى عند الإغلاق). لا يكتب قبل check() كي لا يمحو وقتاً أعلى محفوظاً.
  function flush() {
    if (!high) return { ok: false, code: 'CLOCK_NOT_INITIALIZED' };
    const t = Number(now());
    if (t < high - TOLERANCE) return { ok: false, code: 'CLOCK_ROLLBACK' };
    high = Math.max(high, t);
    const n = save(high);
    if (!n) return { ok: false, code: 'CLOCK_UNWRITABLE' };
    return { ok: true, time: high, written: n };
  }
  // 3.7.2.4: قراءة الوقت المحفوظ والتحقق من توقيعه فقط. لا تكتب ولا تغيّر الحالة الداخلية ولا تقارن بالساعة.
  function peek() {
    const list = usable();
    if (!list.length) return { ok: false, code: 'CLOCK_NO_SLOTS' };
    let present = 0;
    let valid = 0;
    let best = 0;
    for (const s of list) {
      let text;
      try { text = s.read(); } catch { continue; }
      if (text === null || text === undefined) continue;
      present++;
      try {
        const m = JSON.parse(text);
        if (Number.isFinite(m.t) && m.tag === tag(m.t)) { valid++; best = Math.max(best, m.t); }
      } catch { /* damaged mark */ }
    }
    if (present && !best) return { ok: false, code: 'CLOCK_MARK_TAMPERED', present, valid, usable: list.length };
    return { ok: true, state: present ? 'PRESENT' : 'ABSENT', time: best, present, valid, usable: list.length };
  }
  const reset = (t) => { high = t; return save(t); }; // بعد إعادة ربط موقَّعة فقط
  return { check, tick, flush, peek, reset };
}

module.exports = { createClockGuard, TOLERANCE, WRITE_EVERY };
