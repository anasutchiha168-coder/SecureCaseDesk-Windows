'use strict';
const fs = require('node:fs');
const p = 'electron/lib/license-service.cjs';
let s = fs.readFileSync(p, 'utf8');
if (s.includes("require('./license-binding.cjs')")) { console.log('>> license-service.cjs: مُعدَّل مسبقاً — لا تغيير'); }
else {
  const one = (a, b) => { if (s.split(a).length !== 2) throw new Error('نص غير فريد/غير موجود: ' + a.slice(0, 60)); s = s.replace(a, () => b); };
  const imp = "const { createMigrationStore, defaultStoreDir } = require('./license-migration.cjs'); // الجزء 3.7.3.3.3\n";
  one(imp, imp + "const { createBindingStore, createDefaultBindingSlots } = require('./license-binding.cjs'); // الجزء 3.7.3.4.2\n");
  one('  const { vault, storage: licenseStorage } = createStorageBackedVault({', '  const { vault: bridgedVault, storage: licenseStorage } = createStorageBackedVault({');
  const blk = [
    '  // 3.7.3.4.2: سجل ربط الترخيص بمعرّف التثبيت. يُكتب بعد نجاح الخزنة فقط؛ فشله يُسجَّل ولا يغيّر نتيجة التفعيل/التجديد/الاسترداد ولا يمسّ الخزنة.',
    '  const bindingSlots = opts.bindingSlots || createDefaultBindingSlots({ userDataDir, programDataDir, secure, execFileSync, platform });',
    '  const binding = createBindingStore({ ...bindingSlots, getKeyMaterial, getInstallationId, now, logger });',
    '  const safeBind = (record, reason) => {',
    "    try { if (record) binding.bind(record, { reason }); } catch (e) { try { logger && logger.warn && logger.warn(`license-binding: ${(e && e.code) || 'ERROR'} (${reason})`); } catch { /* لا يكسر التدفق */ } }",
    '  };',
    '  const vault = {',
    '    ...bridgedVault,',
    "    createExclusive(record, o) { const created = bridgedVault.createExclusive(record, o); if (created) safeBind(record, 'activation'); return created; },",
    "    replace(next, o) { const out = bridgedVault.replace(next, o); safeBind(out, 'renewal'); return out; },",
    "    recover(next, o) { const out = bridgedVault.recover(next, o); safeBind(out && out.record, 'recovery'); return out; },",
    '  };',
    '',
  ].join('\n');
  one('  const activation = createActivationManager({', blk + '  const activation = createActivationManager({');
  one('return { audit, identity, vault, activation,', 'return { audit, identity, vault, binding, activation,');
  fs.writeFileSync(p, s);
  console.log('>> license-service.cjs: طُبّق التعديل (استيراد + غلاف الخزنة + binding في الإرجاع)');
}
const pj = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (!pj.scripts['test:license-binding']) {
  pj.scripts['test:license-binding'] = 'node --test "tests/license/license-binding-3.7.3.4.2.test.mjs"';
  fs.writeFileSync('package.json', JSON.stringify(pj, null, 2) + '\n');
  console.log('>> أُضيف سكربت npm: test:license-binding');
} else console.log('>> سكربت npm موجود');
