'use strict';
const fs = require('node:fs');
const p = 'electron/lib/license-service.cjs';
let s = fs.readFileSync(p, 'utf8');
if (s.includes('createActivationGuard')) console.log('>> ' + p + ': مُعدَّل مسبقاً — لا تغيير');
else {
  const one = (a, b) => { if (s.split(a).length !== 2) throw new Error('نص غير فريد/غير موجود: ' + a.slice(0, 70)); s = s.replace(a, () => b); };
  one("const { createBindingVerifier } = require('./license-binding-verify.cjs'); // الجزء 3.7.3.4.3\n",
    "const { createBindingVerifier } = require('./license-binding-verify.cjs'); // الجزء 3.7.3.4.3\nconst { createActivationGuard } = require('./license-activation-guard.cjs'); // الجزء 3.7.3.4.4\n");
  one("  const vault = {\n    ...bridgedVault,\n    createExclusive(record, o) { const created = bridgedVault.createExclusive(record, o);",
    [
      "  // 3.7.3.4.4: خزنة فارغة + أثر تفعيل سابق = «محذوفة» (LICENSE_DELETED) ← استرداد إداري فقط، لا تفعيل جديد ولا فترة مجانية جديدة. قراءة فقط؛ لا حذف.",
      "  const activationGuard = createActivationGuard({ binding, ledger: { inspect: () => ledger.inspect() }, dirs: [userDataDir, programDataDir], now, logger });",
      "  const refuseOrphan = (r) => { if (r && r.state === 'NONE' && activationGuard.check().blocked) throw new ScdError('LICENSE_DELETED', 'بيانات الترخيص محذوفة مع بقاء أثر تفعيل سابق؛ لا يُمنح تفعيل جديد'); return r; };",
      "  const vault = {",
      "    ...bridgedVault,",
      "    inspect() { return refuseOrphan(bridgedVault.inspect()); },",
      "    read() { return refuseOrphan(bridgedVault.inspect()).record; },",
      "    createExclusive(record, o) { refuseOrphan(bridgedVault.inspect()); const created = bridgedVault.createExclusive(record, o);",
    ].join('\n'));
  one("return { audit, identity, vault, binding, bindingVerifier,", "return { audit, identity, vault, binding, bindingVerifier, activationGuard,");
  fs.writeFileSync(p, s);
  console.log('>> ' + p + ': طُبّق التعديل (حارس التفعيل)');
}
const pj = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (!pj.scripts['test:license-activation-guard']) {
  pj.scripts['test:license-activation-guard'] = 'node --test "tests/license/license-activation-guard-3.7.3.4.4.test.mjs"';
  fs.writeFileSync('package.json', JSON.stringify(pj, null, 2) + '\n');
  console.log('>> أُضيف سكربت npm: test:license-activation-guard');
} else console.log('>> سكربت npm موجود');

// اختبار 3.7.3.3.4 كان يوثّق «حداً معلناً»: تفعيل جديد بعد الحذف الكامل. 3.7.3.4.4 يسدّ هذا الحد عمداً، فيُحدَّث توقعه.
const tp = 'tests/license/license-storage-link-3.7.3.3.4.test.mjs';
let t = fs.readFileSync(tp, 'utf8');
const oldA = "  m.advance(40 * DAY); await activate(m); // تفعيل جديد بعد الحذف الكامل: لا يستبدل ما في التخزين الدائم\n  assert.equal(stored(m).record.activatedAt, orig.activatedAt); assert.equal(m.svc.storage.status().status, 'CONFLICT_IMMUTABLE');\n";
const newA = "  m.advance(40 * DAY); await assert.rejects(() => activate(m)); // 3.7.3.4.4: لم يعد التفعيل الجديد مسموحاً بعد الحذف (أثر الربط باقٍ)\n  assert.equal(stored(m).record.activatedAt, orig.activatedAt); assert.equal(gens(m.sd).length, 1);\n";
if (t.includes('// 3.7.3.4.4: لم يعد التفعيل الجديد')) console.log('>> ' + tp + ': مُعدَّل مسبقاً — لا تغيير');
else if (t.split(oldA).length !== 2) console.log('>> تحذير: نص اختبار 3.7.3.3.4 غير موجود كما هو — لم يُعدَّل (قد يفشل ذلك الاختبار وحده)');
else { fs.writeFileSync(tp, t.replace(oldA, () => newA)); console.log('>> ' + tp + ': حُدِّث توقع «الحد المعلن» (أصبح التفعيل بعد الحذف مرفوضاً)'); }
