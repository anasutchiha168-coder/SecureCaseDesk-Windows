'use strict';
// الجزء 3.2.3 — حفظ واسترجاع سجل التفعيل على القرص (واجهة store الخاصة بـ 3.2.1: read / createExclusive).
// كتابة ذرّية: ملف مؤقت كامل ثم ربط/إعادة تسمية، فلا يبقى ملف نصف مكتوب عند انقطاع التيار.
// ملاحظة: هذا حفظ منظَّم فقط. المكان الآمن خارج مجلد التثبيت والتوقيع والحماية من العبث = 3.2.5.
const fs = require('node:fs');
const path = require('node:path');
const { ScdError } = require('./errors.cjs');
const rec = require('./license-record.cjs');
const period = require('./license-period.cjs'); // 3.2.4

function createFileRecordStore({ file, fsImpl = fs } = {}) {
  if (typeof file !== 'string' || !file) throw new ScdError('INVALID_PAYLOAD', 'file مطلوب');
  const dir = path.dirname(file);
  const tmpPath = () => `${file}.${process.pid}.tmp`;
  const cleanup = (p) => { try { fsImpl.unlinkSync(p); } catch { /* لا شيء */ } };

  function writeTmp(text) {
    fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = tmpPath();
    const fd = fsImpl.openSync(tmp, 'w');
    try { fsImpl.writeSync(fd, text, 0, 'utf8'); try { fsImpl.fsyncSync(fd); } catch { /* بعض الأنظمة */ } } finally { fsImpl.closeSync(fd); }
    return tmp;
  }

  // null = لا سجل. يرمي RECORD_* إن كان الملف موجوداً لكنه تالف (ولا يعتبره غياب سجل).
  function read() {
    let text;
    try { text = fsImpl.readFileSync(file, 'utf8'); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
    return rec.parse(text);
  }

  // true = أُنشئ الآن، false = يوجد سجل مسبقاً (لا يُستبدل أبداً)
  function createExclusive(record) {
    const text = rec.serialize(record);
    const tmp = writeTmp(text);
    try {
      try { fsImpl.linkSync(tmp, file); return true; } catch (e) {
        if (e && e.code === 'EEXIST') return false;
        // نظام ملفات بلا روابط صلبة: بديل بفحص الوجود ثم إعادة تسمية
        if (fsImpl.existsSync(file)) return false;
        fsImpl.renameSync(tmp, file); return true;
      }
    } finally { cleanup(tmp); }
  }

  // استبدال ذرّي لسجل موجود (تجديد/تغيير حالة). الحقول الثابتة لا تتغير.
  function replace(next, opts = {}) {
    const cur = read();
    if (!cur) throw new ScdError('RECORD_NOT_FOUND', 'لا يوجد سجل تفعيل لاستبداله');
    const text = rec.serialize(next);
    for (const k of rec.IMMUTABLE) {
      if (next[k] !== cur[k]) throw new ScdError('RECORD_IMMUTABLE_VIOLATION', `لا يجوز تغيير ${k} بعد التفعيل الأول`);
    }
    if (!opts || opts.renewal !== true) period.assertPeriodUnchanged(cur, next); // 3.2.4: لا تمديد بتعديل عادي (بعد فحص الهوية الثابتة)
    const tmp = writeTmp(text);
    try { fsImpl.renameSync(tmp, file); } finally { cleanup(tmp); }
    return rec.parse(text);
  }

  return { read, createExclusive, replace, file };
}

module.exports = { createFileRecordStore };
