// الجزء 3.2.7 — تعديل الملفات القائمة بإدراجات محددة. كل تعديل يتحقق من نقطة الإرساء ويتوقف عند غيابها،
// ويُتخطّى إن كان مطبَّقاً سابقاً (آمن لإعادة التشغيل).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const pending = []; // كتابة على مرحلتين: لا يُكتب أي ملف إن فشل أي تعديل

function patch(rel, marker, edits) {
  const f = path.join(desktop, rel);
  let s = fs.readFileSync(f, 'utf8');
  if (s.includes(marker)) { console.log('• مطبَّق سابقاً: ' + rel); return; }
  for (const [from, to, all] of edits) {
    if (!s.includes(from)) { console.error('✗ نقطة الإرساء غير موجودة في ' + rel + ':\n   ' + from.split('\n')[0]); failed++; return; }
    s = all ? s.split(from).join(to) : s.replace(from, to);
  }
  if (!s.includes(marker)) { console.error('✗ لم يظهر الوسم بعد التعديل: ' + rel); failed++; return; }
  pending.push([f, s, rel]);
}

patch('electron/channels.cjs', "'scd:license:status'", [[
  "  'scd:share:reveal': 5, 'scd:share:available': 5,\n",
  "  'scd:share:reveal': 5, 'scd:share:available': 5,\n  // الجزء 3.2.7: الترخيص (متاحة دائماً؛ بقية القنوات يحرسها license-gate)\n  'scd:license:status': 3, 'scd:license:activate': 3, 'scd:license:recovery-request': 3, 'scd:license:recovery-apply': 3,\n",
]]);

patch('electron/preload.cjs', "'scd:license:status'", [[
  "  'scd:share:reveal', 'scd:share:available',\n  // </CHANNELS>",
  "  'scd:share:reveal', 'scd:share:available',\n  'scd:license:status', 'scd:license:activate', 'scd:license:recovery-request', 'scd:license:recovery-apply',\n  // </CHANNELS>",
]]);

patch('shims/bridge-contract.ts', "'scd:license:status'", [
  ["  share:  { reveal: 'scd:share:reveal', available: 'scd:share:available' },\n",
    "  share:  { reveal: 'scd:share:reveal', available: 'scd:share:available' },\n  license: { status: 'scd:license:status', activate: 'scd:license:activate', recoveryRequest: 'scd:license:recovery-request', recoveryApply: 'scd:license:recovery-apply' },\n"],
  ["| 'SECURE_FULL';", "| 'SECURE_FULL'\n  | 'LICENSE_REQUIRED' | 'LICENSE_RESERVED' | 'ACTIVATION_NOT_ALLOWED';"],
]);

patch('electron/ipc/handlers.cjs', 'license-handlers.cjs', [[
  "  if (ctx.secure || ctx.auth) require('./secure-handlers.cjs').registerSecure(add, ctx);\n",
  "  if (ctx.secure || ctx.auth) require('./secure-handlers.cjs').registerSecure(add, ctx);\n  // الجزء 3.2.7: قنوات الترخيص (تُحقن من main.cjs).\n  if (ctx.license) require('./license-handlers.cjs').registerLicense(add, ctx);\n",
]]);

patch('electron/ipc/register.cjs', 'gated(channel, payload)', [
  ['function registerIpc({ ipcMain, handlers, getWindow, devOrigin, logger }) {',
    "function registerIpc({ ipcMain, handlers, getWindow, devOrigin, logger, gate }) {\n  // الجزء 3.2.7: البوابة الرابعة — الترخيص. القنوات التشغيلية ترجع LICENSE_REQUIRED دون تنفيذ المعالج.\n  const gated = (channel, payload) => { if (gate) { gate.guardChannel(channel); gate.guardPayload(channel, payload); } };"],
  ['guard(channel, event);\n', 'guard(channel, event);\n        gated(channel, payload);\n', true],
]);

patch('electron/main.cjs', 'createLicenseService', [
  ["const { createSecureService, createAuthService, sessionTtlMs } = require('./lib/secure-service.cjs');\n",
    "const { createSecureService, createAuthService, sessionTtlMs } = require('./lib/secure-service.cjs');\nconst { execFileSync } = require('node:child_process');\nconst { createLicenseService } = require('./lib/license-service.cjs'); // الجزء 3.2.7\nconst { createLockedGate } = require('./lib/license-gate.cjs');\n"],
  ['let crashTimes = [];\n',
    "let crashTimes = [];\n// الجزء 3.2.7: بوابة الترخيص. وضع الفحص (smoke) لا يخدم إلا صفحة الفحص ومجلد بيانات مؤقت، فلا يُطبَّق فيه.\nconst LICENSE_ENFORCED = !SMOKE;\nconst GATE_ROOT = path.join(__dirname, 'license-gate');\nlet licenseGate = null;\nconst licenseLocked = () => LICENSE_ENFORCED && (!licenseGate || !licenseGate.isAllowed()); // قبل التهيئة = مقفل\nconst entryUrl = () => (licenseLocked() ? sec.APP_ENTRY : (DEV_ORIGIN || sec.APP_ENTRY));\n"],
  ['  if ((SMOKE || DEV) && process.env.SCD_WEB_ROOT) return path.resolve(process.env.SCD_WEB_ROOT);',
    '  if (!app.isPackaged && (SMOKE || DEV) && process.env.SCD_WEB_ROOT) return path.resolve(process.env.SCD_WEB_ROOT); // 3.2.7: لا جذر مخصص في EXE'],
  ['  const root = webRoot();\n  protocol.handle(', '  const appRoot = webRoot();\n  protocol.handle('],
  ['    const r = sec.resolveRequest(root, url.pathname);',
    '    // 3.2.7: ما دام الترخيص غير صالح تُخدم شاشة التفعيل لكل مسار؛ ملفات الواجهة لا تُقدَّم إطلاقاً.\n    const r = sec.resolveRequest(licenseLocked() ? GATE_ROOT : appRoot, url.pathname);'],
  ['      if (sec.isTrustedUrl(url, DEV_ORIGIN)) return;', '      if (sec.isTrustedUrl(url, licenseLocked() ? null : DEV_ORIGIN)) return; // 3.2.7: لا تنقّل لمصدر التطوير قبل التفعيل'],
  ['  win.loadURL(DEV_ORIGIN || sec.APP_ENTRY);', '  win.loadURL(entryUrl());'],
  ['    const auth = createAuthService();\n',
    `    const auth = createAuthService();
    // الجزء 3.2.7: التحقق من التفعيل عند الإقلاع، قبل تسجيل القنوات وفتح النافذة. أي فشل = مقفل (فشل مغلق).
    let licenseSvc = null;
    if (LICENSE_ENFORCED) {
      try {
        licenseSvc = createLicenseService({
          userDataDir: app.getPath('userData'), secure, execFileSync, appVersion: app.getVersion(), logger,
          installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : undefined,
        });
        licenseGate = licenseSvc.gate;
      } catch (e) {
        logger.error('license: تعذّرت تهيئة خدمة الترخيص (' + (e && e.code ? e.code : 'INIT') + ')');
        licenseGate = createLockedGate(e && e.code ? e.code : 'LICENSE_INIT_FAILED');
      }
      licenseGate.observe('launch'); // قراءة فقط: الإقلاع لا يبدأ العدّاد
      const ld = licenseGate.refresh();
      logger.info('license: ' + (ld.allowed ? 'مسموح' : 'مرفوض') + ' (' + ld.reason + ')');
      licenseGate.onChange((next) => {
        if (!next.allowed && dbService) dbService.closeAll(); // إغلاق نظيف للقاعدة قبل عرض شاشة الترخيص
        setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(entryUrl()); }, 400);
      });
      licenseGate.watch(); // انتهاء الفترة أثناء الجلسة ← شاشة الترخيص
      app.on('will-quit', () => licenseGate.stop());
    } else logger.warn('license: وضع الفحص — لا تُخدم الواجهة الحقيقية ولا يُطبَّق الترخيص');
`],
  ['      devOrigin: DEV_ORIGIN,\n      getWindow: () => mainWindow,\n',
    '      devOrigin: DEV_ORIGIN,\n      getWindow: () => mainWindow,\n      gate: LICENSE_ENFORCED ? licenseGate : null,\n'],
  ['        files, printer, dialog, shell, db: dbService, secure, auth,\n',
    '        files, printer, dialog, shell, db: dbService, secure, auth,\n        license: licenseGate ? { gate: licenseGate, restore: licenseSvc ? licenseSvc.restore : null } : null,\n'],
]);

patch('package.json', 'test:license-gate', [[
  '"test:license": "node --test \\"tests/license/*.test.mjs\\""',
  '"test:license": "node --test \\"tests/license/*.test.mjs\\"",\n    "test:license-gate": "node --test \\"tests/license/gate-3.2.7.test.mjs\\""',
]]);

if (failed) { console.error(`\n✗ فشل ${failed} تعديل/تعديلات — لم يُكمَل التطبيق.`); process.exit(1); }
for (const [f, s, rel] of pending) { fs.writeFileSync(f, s, 'utf8'); console.log('✓ عُدِّل: ' + rel); }
console.log('\n✓ كل التعديلات طُبِّقت.');
