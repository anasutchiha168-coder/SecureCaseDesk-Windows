'use strict';
// الخطوة 2.1 — «الإثبات الموقَّع»: يحفظ ملف الترخيص الموقَّع من المالك كما استُورد، بجانب السجل.
// لماذا: السجل المحفوظ يُبنى محلياً عند التجديد فلا يحمل توقيع المالك؛ ملف الترخيص هو الدليل الموقَّع الوحيد.
// الملف لا يحوي أسراراً وسلامته يحميها توقيع Ed25519 نفسه، لذلك يُحفظ نصاً كما هو (لا تشفير) ويُتحقق منه عند القراءة دائماً.
// نسختان (ProgramData + userData)، كتابة ذرّية، لا حذف ولا كتابة فوق نسخة قائمة. الفشل يُسجَّل ولا يوقف التجديد.
const fs = require('node:fs');
const path = require('node:path');
const { parseLicenseFile } = require('./license-verifier.cjs');
const R = require('./license-record.cjs');

const DIR_NAME = 'license-proofs';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function createProofStore({ dirs, logger, fsImpl = fs } = {}) {
  const list = (Array.isArray(dirs) ? dirs : []).filter((d) => typeof d === 'string' && d);
  if (list.length === 0) throw new TypeError('dirs مطلوبة');
  const log = (l, m) => { try { logger && logger[l] && logger[l](m); } catch { /* لا يكسر التدفق */ } };
  const fileOf = (dir, id) => path.join(dir, `${id}.lic`);

  // يحفظ نص ملف ترخيص سليم البنية. يرجع عدد النسخ المكتوبة (0 = فشل، يُسجَّل فقط).
  function save(text) {
    let id;
    try { id = R.parse(parseLicenseFile(text).record).licenseId; } catch { log('warn', 'license-proof: ملف غير صالح البنية — لم يُحفظ'); return 0; }
    if (!SAFE_ID.test(id)) return 0;
    let n = 0;
    for (const dir of list) {
      try {
        fsImpl.mkdirSync(dir, { recursive: true });
        const f = fileOf(dir, id);
        if (fsImpl.existsSync(f)) { if (fsImpl.readFileSync(f, 'utf8') === text) { n++; continue; } log('warn', 'license-proof: نسخة مختلفة قائمة — لا كتابة فوقها'); continue; }
        const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
        fsImpl.writeFileSync(tmp, text, 'utf8'); fsImpl.renameSync(tmp, f); n++;
      } catch { log('warn', 'license-proof: تعذّر حفظ نسخة'); }
    }
    if (n) log('info', `license-proof: حُفظ إثبات ${id} (${n} نسخة)`);
    return n;
  }
  // كل النصوص الموجودة لهذا المعرّف (دون تحقق؛ المستدعي يتحقق من التوقيع).
  function read(id) {
    if (typeof id !== 'string' || !SAFE_ID.test(id)) return [];
    const out = [];
    for (const dir of list) { try { const t = fsImpl.readFileSync(fileOf(dir, id), 'utf8'); if (t) out.push(t); } catch { /* غير موجودة */ } }
    return out;
  }
  return { save, read, dirs: list };
}

module.exports = { createProofStore, DIR_NAME };
