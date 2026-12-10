'use strict';
const fs = require('node:fs');
function patchFile(p, edits, marker) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.includes(marker)) { console.log('>> ' + p + ': مُعدَّل مسبقاً — لا تغيير'); return; }
  for (const [a, b] of edits) {
    if (s.split(a).length !== 2) throw new Error('نص غير فريد/غير موجود في ' + p + ': ' + a.slice(0, 70));
    s = s.replace(a, () => b);
  }
  fs.writeFileSync(p, s);
  console.log('>> ' + p + ': طُبّق التعديل');
}

// ── البوابة: رفض الترخيص غير المطابق لمعرّف التثبيت (يُحقن bindingCheck اختيارياً؛ غيابه = السلوك السابق حرفياً) ──
patchFile('electron/lib/license-gate.cjs', [
  ["const { STATE: RS } = require('./license-restore.cjs');\n",
   "const { STATE: RS } = require('./license-restore.cjs');\nconst BM = require('./license-binding-verify.cjs').MESSAGES; // الجزء 3.7.3.4.3\n"],
  ["  VERSION_NOT_ALLOWED: 'VERSION_NOT_ALLOWED',\n});",
   "  VERSION_NOT_ALLOWED: 'VERSION_NOT_ALLOWED',\n  BINDING_MISMATCH: 'BINDING_MISMATCH', BINDING_TAMPERED: 'BINDING_TAMPERED', BINDING_ORPHAN: 'BINDING_ORPHAN', BINDING_CHECK_FAILED: 'BINDING_CHECK_FAILED', // 3.7.3.4.3\n});"],
  ["  STORE_ERROR: 'تعذّر التحقق من الترخيص على هذا الجهاز. لم يُحذف شيء من بياناتك؛ راجع مالك البرنامج.',\n});",
   "  STORE_ERROR: 'تعذّر التحقق من الترخيص على هذا الجهاز. لم يُحذف شيء من بياناتك؛ راجع مالك البرنامج.',\n  BINDING_MISMATCH: BM.LICENSE_BINDING_MISMATCH,\n  BINDING_TAMPERED: BM.LICENSE_BINDING_TAMPERED,\n  BINDING_ORPHAN: BM.LICENSE_BINDING_ORPHAN,\n  BINDING_CHECK_FAILED: BM.BINDING_CHECK_FAILED,\n});\n// 3.7.3.4.3: حالة المُتحقِّق ← سبب الرفض في البوابة (أي حالة غير معروفة = BINDING_CHECK_FAILED، فشل مغلق)\nconst BINDING_REASON = Object.freeze({\n  LICENSE_BINDING_MISMATCH: REASON.BINDING_MISMATCH, LICENSE_BINDING_ORPHAN: REASON.BINDING_ORPHAN,\n  LICENSE_BINDING_TAMPERED: REASON.BINDING_TAMPERED, LICENSE_BINDING_DELETED: REASON.BINDING_TAMPERED,\n  LICENSE_BINDING_ROLLBACK: REASON.BINDING_TAMPERED, LICENSE_BINDING_INVALID: REASON.BINDING_TAMPERED,\n});"],
  ["    const record = r.record;\n    let time = Number(now());",
   "    const record = r.record;\n    if (typeof opts.bindingCheck === 'function') { // 3.7.3.4.3: الترخيص يجب أن يطابق معرّف هذا التثبيت وسجل الربط\n      let bc; try { bc = opts.bindingCheck(record); } catch (e) { bc = { ok: false, status: 'BINDING_CHECK_FAILED', code: (e && e.code) || 'BINDING_CHECK_FAILED' }; }\n      if (!bc || bc.ok !== true) return deny(BINDING_REASON[bc && bc.status] || REASON.BINDING_CHECK_FAILED, { code: (bc && bc.code) || 'BINDING_CHECK_FAILED', record, canRequestRecovery: true });\n    }\n    let time = Number(now());"],
], 'bindingCheck');

// ── الخدمة: تركيب المُتحقِّق وحقنه في البوابة وإتاحته للاستعمال ──
patchFile('electron/lib/license-service.cjs', [
  ["const { createBindingStore, createDefaultBindingSlots } = require('./license-binding.cjs'); // الجزء 3.7.3.4.2\n",
   "const { createBindingStore, createDefaultBindingSlots } = require('./license-binding.cjs'); // الجزء 3.7.3.4.2\nconst { createBindingVerifier } = require('./license-binding-verify.cjs'); // الجزء 3.7.3.4.3\n"],
  ["  const activation = createActivationManager({",
   "  // 3.7.3.4.3: التحقق من تطابق الترخيص والتثبيت (مصفوفة التصميم). الدفتر يُقرأ كسولاً لأنه يُنشأ لاحقاً في هذه الدالة.\n  const bindingVerifier = createBindingVerifier({ getInstallationId, vault, binding, ledger: { has: (id) => ledger.has(id) }, now, logger });\n  const activation = createActivationManager({"],
  ["    restore, activation, logger, now, timers: opts.timers, onChange: opts.onChange,",
   "    restore, activation, logger, now, timers: opts.timers, onChange: opts.onChange,\n    bindingCheck: (record) => bindingVerifier.verify({ record }), // 3.7.3.4.3"],
  ["return { audit, identity, vault, binding, activation,",
   "return { audit, identity, vault, binding, bindingVerifier, verifyBinding: (o) => bindingVerifier.verify(o), activation,"],
], 'createBindingVerifier');

const pj = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (!pj.scripts['test:license-binding-verify']) {
  pj.scripts['test:license-binding-verify'] = 'node --test "tests/license/license-binding-verify-3.7.3.4.3.test.mjs"';
  fs.writeFileSync('package.json', JSON.stringify(pj, null, 2) + '\n');
  console.log('>> أُضيف سكربت npm: test:license-binding-verify');
} else console.log('>> سكربت npm موجود');
