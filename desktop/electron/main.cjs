'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, protocol, net, session, shell, dialog, ipcMain, screen, safeStorage } = require('electron');

const sec = require('./lib/security.cjs');
const { loadState, saveState, sanitizeState, MIN } = require('./lib/window-state.cjs');
const { createLogger } = require('./lib/logger.cjs');
const { buildHandlers, windowState } = require('./ipc/handlers.cjs');
const { registerIpc } = require('./ipc/register.cjs');
const { installMenu } = require('./menu.cjs');
const { createFsService } = require('./lib/fs-service.cjs');
const { createPrintService } = require('./lib/print-service.cjs');
const { createDbService, loadSqlcipherDriver } = require('./lib/db-service.cjs');
const { createSecureService, createAuthService, sessionTtlMs } = require('./lib/secure-service.cjs');
const { execFileSync } = require('node:child_process');
const { createLicenseService } = require('./lib/license-service.cjs'); // الجزء 3.2.7
const { createLockedGate } = require('./lib/license-gate.cjs');
const { createDataExporter } = require('./lib/license-export.cjs'); // الجزء 3.3
const { createLicenseImporter } = require('./lib/license-import.cjs'); // الجزء 3.6.1
const { injectLicenseBanner } = require('./lib/license-banner.cjs');

const SMOKE = process.env.SCD_SMOKE === '1';
const DEV_ORIGIN = sec.parseDevUrl(process.env.SCD_DEV_URL, app.isPackaged);
const DEV = !app.isPackaged;

// ── قبل ready ─────────────────────────────────────────────
app.setName('SecureCaseDesk');
app.setAppUserModelId('gov.moi.hajjah.securecasedesk');
if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'scd-smoke-')));
// القسم 9: مجلد بيانات مخصص اختيارياً (اختبار/Winlator). الافتراضي %APPDATA%\SecureCaseDesk (من productName).
if (!SMOKE && process.env.SCD_DATA_DIR) app.setPath('userData', path.resolve(process.env.SCD_DATA_DIR));
if (process.env.SCD_DISABLE_GPU === '1') app.disableHardwareAcceleration(); // مفيد على Winlator/Wine
app.commandLine.appendSwitch('lang', 'ar');
protocol.registerSchemesAsPrivileged([
  { scheme: sec.APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let mainWindow = null;
let dbService = null; // القسم 6
let logger = null;
let crashTimes = [];
// الجزء 3.2.7: بوابة الترخيص. وضع الفحص (smoke) لا يخدم إلا صفحة الفحص ومجلد بيانات مؤقت، فلا يُطبَّق فيه.
const LICENSE_ENFORCED = !SMOKE;
const GATE_ROOT = path.join(__dirname, 'license-gate');
let licenseGate = null;
const licenseLocked = () => LICENSE_ENFORCED && (!licenseGate || !licenseGate.isAllowed()); // قبل التهيئة = مقفل
const entryUrl = () => (licenseLocked() ? sec.APP_ENTRY : (DEV_ORIGIN || sec.APP_ENTRY));

const webRoot = () => {
  // جذر مخصص مسموح فقط في وضع الفحص أو غير المُحزَّم.
  if (!app.isPackaged && (SMOKE || DEV) && process.env.SCD_WEB_ROOT) return path.resolve(process.env.SCD_WEB_ROOT); // 3.2.7: لا جذر مخصص في EXE
  if (SMOKE) return path.join(__dirname, 'smoke');
  return path.join(app.getAppPath(), 'web-dist');
};

function installProtocol() {
  const appRoot = webRoot();
  protocol.handle(sec.APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== sec.APP_HOST) return new Response('Forbidden', { status: 403 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
    // 3.2.7: ما دام الترخيص غير صالح تُخدم شاشة التفعيل لكل مسار؛ ملفات الواجهة لا تُقدَّم إطلاقاً.
    const r = sec.resolveRequest(licenseLocked() ? GATE_ROOT : appRoot, url.pathname);
    if (r.status !== 200) return new Response(r.status === 400 ? 'Bad Request' : 'Not Found', { status: r.status });
    try {
      const res = await net.fetch(pathToFileURL(r.file).toString());
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(sec.SECURITY_HEADERS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    } catch (e) {
      logger.error(`تعذّر قراءة ${path.basename(r.file)}: ${e && e.message}`);
      return new Response('Internal Error', { status: 500 });
    }
  });
}

function lockDownSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));  // لا كاميرا/ميكروفون/موقع/إشعارات
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());               // الحفظ يمر عبر IPC (القسم 5) فقط
}

function guardWebContents() {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.on('will-navigate', (e, url) => {
      if (sec.isTrustedUrl(url, licenseLocked() ? null : DEV_ORIGIN)) return; // 3.2.7: لا تنقّل لمصدر التطوير قبل التفعيل
      e.preventDefault();
      if (sec.isSafeExternalUrl(url)) shell.openExternal(url);
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (sec.isSafeExternalUrl(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

function errorPage(detail) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = `<!doctype html><meta charset="utf-8"><title>SecureCaseDesk</title>
<body dir="rtl" style="background:#000;color:#fff;font-family:Segoe UI,Tahoma,sans-serif;padding:48px">
<h2>تعذّر تحميل واجهة التطبيق</h2><p>${esc(detail)}</p><p>أعد تثبيت التطبيق أو راجع ملف السجل في مجلد البيانات.</p></body>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function createWindow() {
  const stateFile = path.join(app.getPath('userData'), 'window-state.json');
  const areas = () => screen.getAllDisplays().map((d) => d.workArea);
  const st = loadState(stateFile, areas());
  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');

  const win = new BrowserWindow({
    title: 'SecureCaseDesk',
    width: st.width, height: st.height, x: st.x, y: st.y,
    minWidth: MIN.width, minHeight: MIN.height,
    show: false, backgroundColor: '#000000', autoHideMenuBar: true,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: DEV || process.env.SCD_DEVTOOLS === '1',
    },
  });
  mainWindow = win;
  if (process.env.SCD_DIAG === '1') {
    win.webContents.on('console-message', (e, lvl, msg, line, src) => {
      const d = (e && e.message !== undefined) ? e : { level: lvl, message: msg, lineNumber: line, sourceId: src };
      const level = typeof d.level === 'string' ? d.level : ['verbose', 'info', 'warning', 'error'][d.level] || String(d.level);
      if (level === 'warning' || level === 'error') logger.warn('UI[' + level + '] ' + String(d.message).slice(0, 400) + ' @' + String(d.sourceId).slice(-60) + ':' + d.lineNumber);
    });
    win.webContents.on('did-finish-load', () => logger.info('UI: load finished'));
    win.webContents.on('did-start-loading', () => logger.info('UI: start loading'));
    win.webContents.on('did-start-navigation', (e, url, inPlace, isMain) => {
      const d = (e && e.isMainFrame !== undefined) ? e : { url, isSameDocument: inPlace, isMainFrame: isMain };
      logger.info('UI: navigation main=' + d.isMainFrame + ' sameDoc=' + d.isSameDocument + ' ' + String(d.url).slice(0, 80));
    });
    win.on('unresponsive', () => logger.error('window unresponsive'));
  }
  // القسم 6: لا اتصالات/معاملات يتيمة عند إعادة تحميل الواجهة أو انهيارها أو إغلاق النافذة.
  const dropDb = (why) => {
    if (!dbService) return;
    const n = dbService.closeAll();
    if (n && logger) logger.info('db: closed ' + n + ' connection(s): ' + why);
  };
  win.webContents.on('did-start-navigation', (e, url, inPlace, isMain) => {
    const d = (e && e.isMainFrame !== undefined) ? e : { isSameDocument: inPlace, isMainFrame: isMain };
    if (d.isMainFrame && !d.isSameDocument) dropDb('main-frame navigation');
  });
  win.webContents.on('render-process-gone', () => dropDb('renderer gone'));
  win.on('closed', () => dropDb('window closed'));

  // 3.3: شارة الترخيص (الأيام المتبقية/تاريخ الانتهاء/التنبيهات) تُحقن بعد كل تحميل للواجهة وفقط عند سريان الترخيص.
  win.webContents.on('did-finish-load', () => {
    if (LICENSE_ENFORCED && licenseGate) injectLicenseBanner(win.webContents, licenseGate, { logger, isTrusted: (u) => sec.isTrustedUrl(u, DEV_ORIGIN) });
  });
  win.once('ready-to-show', () => { if (st.maximized) win.maximize(); win.show(); });

  const pushState = () => { if (!win.isDestroyed()) win.webContents.send('scd:event:window-state', windowState(win)); };
  ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur'].forEach((ev) => win.on(ev, pushState));

  let timer = null;
  const persist = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
    saveState(stateFile, sanitizeState({ ...b, maximized: win.isMaximized() }, areas()));
  };
  const debounced = () => { clearTimeout(timer); timer = setTimeout(persist, 400); };
  ['resize', 'move', 'maximize', 'unmaximize'].forEach((ev) => win.on(ev, debounced));
  win.on('close', persist);
  win.on('closed', () => { clearTimeout(timer); mainWindow = null; });

  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = ABORTED
    logger.error(`فشل تحميل الواجهة (${code} ${desc})`);
    win.loadURL(errorPage(`${desc} (${code})`));
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    logger.error(`انهارت عملية الواجهة: ${d.reason}`);
    if (d.reason === 'clean-exit') return;
    const now = Date.now();
    crashTimes = crashTimes.filter((t) => now - t < 60000).concat(now);
    if (crashTimes.length > 3) {
      dialog.showErrorBox('SecureCaseDesk', 'توقفت الواجهة مراراً. سيُغلق التطبيق.');
      app.exit(1);
    } else if (!win.isDestroyed()) win.webContents.reload();
  });

  win.loadURL(entryUrl());
  return win;
}

async function runSmoke(win) {
  const deadline = Date.now() + 20000;
  let result = null;
  while (Date.now() < deadline && !result) {
    await new Promise((r) => setTimeout(r, 300));
    try { result = await win.webContents.executeJavaScript('window.__smokeResult || null'); } catch { /* لم تُحمَّل بعد */ }
  }
  const out = result || { ok: false, error: 'انتهت المهلة دون نتيجة', checks: [] };
  process.stdout.write('SCD_SMOKE_RESULT ' + JSON.stringify(out) + '\n');
  app.exit(out.ok ? 0 : 1);
}

if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  guardWebContents();

  app.whenReady().then(() => {
    logger = createLogger(path.join(app.getPath('userData'), 'logs'));
    process.on('uncaughtException', (e) => logger.error('uncaughtException: ' + (e && e.message)));
    process.on('unhandledRejection', (e) => logger.error('unhandledRejection: ' + (e && e.message ? e.message : String(e))));
    logger.info(`بدء SecureCaseDesk ${app.getVersion()} (Electron ${process.versions.electron})${SMOKE ? ' [smoke]' : ''}`);
    // القسم 5: documents (دائم) وcache (يُفرَّغ عند الإقلاع والإغلاق لأنه قد يحوي مرفقات مفكوكة).
    const files = createFsService({
      documentRoot: path.join(app.getPath('userData'), 'documents'),
      cacheRoot: path.join(app.getPath('userData'), 'cache'),
      platform: process.platform,
    });
    files.ensureRoots();
    files.purgeCache();
    // القسم 6: SQLCipher داخل documents/SQLite. غياب المحرك = فشل مغلق عند الفتح وليس قاعدة غير مشفّرة.
    const driver = loadSqlcipherDriver();
    if (!driver.available) logger.error('محرك SQLCipher غير متوفر: ' + driver.reason);
    dbService = createDbService({ files, driver, logger });
    app.on('will-quit', () => { dbService.closeAll(); });
    // القسم 7: safeStorage/DPAPI. SCD_WINLATOR=1 يفعّل خلفية اختبار برمجية فقط (انظر secure-service.cjs).
    const secure = createSecureService({
      safeStorage, logger,
      dir: path.join(app.getPath('userData'), 'secure'),
      softwareTest: process.env.SCD_WINLATOR === '1',
      sessionTtl: sessionTtlMs(),
    });
    const secInfo = secure.info();
    logger.info(`التخزين الآمن: ${secInfo.backend}${secInfo.available ? '' : ' (غير متاح — سيفشل مغلقاً)'}`);
    const auth = createAuthService();
    // الجزء 3.2.7: التحقق من التفعيل عند الإقلاع، قبل تسجيل القنوات وفتح النافذة. أي فشل = مقفل (فشل مغلق).
    let licenseSvc = null;
    if (LICENSE_ENFORCED) {
      try {
        licenseSvc = createLicenseService({
          userDataDir: app.getPath('userData'), secure, execFileSync, appVersion: app.getVersion(), logger,
          installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : undefined,
        });
        licenseGate = licenseSvc.gate;
        licenseSvc.verifyLicense = licenseSvc.audit.watchVerify(licenseSvc.verifyLicense); // 3.6.8
      } catch (e) {
        logger.error('license: تعذّرت تهيئة خدمة الترخيص (' + (e && e.code ? e.code : 'INIT') + ')');
        licenseGate = createLockedGate(e && e.code ? e.code : 'LICENSE_INIT_FAILED');
      }
      if (licenseSvc) { const pk = licenseSvc.peekClock(); logger.info('license: الساعة المحفوظة (3.7.2.5) — ' + (pk.ok ? pk.state : pk.code)); } // قراءة فقط، للسجل
      licenseGate.observe('launch'); // قراءة فقط: الإقلاع لا يبدأ العدّاد
      const ld = licenseGate.refresh();
      logger.info('license: ' + (ld.allowed ? 'مسموح' : 'مرفوض') + ' (' + ld.reason + ')');
      if (licenseSvc && licenseSvc.storage) { const ss = licenseSvc.storage.status(); logger.info('license: التخزين الدائم (3.7.3.3.4) — ' + ss.status + (ss.code ? ' (' + ss.code + ')' : '')); }
      licenseGate.onChange((next) => {
        if (!next.allowed && dbService) dbService.closeAll(); // إغلاق نظيف للقاعدة قبل عرض شاشة الترخيص
        setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(entryUrl()); }, 400);
      });
      licenseGate.watch(); // انتهاء الفترة أثناء الجلسة ← شاشة الترخيص
      app.on('will-quit', () => { // 3.7.2.5: حفظ آخر وقت موثوق عند الإغلاق
        if (licenseSvc) { const fr = licenseSvc.flushClock(); logger.info('license: حفظ الساعة عند الإغلاق — ' + (fr.ok ? 'تم' : fr.code)); }
        licenseGate.stop();
      });
    } else logger.warn('license: وضع الفحص — لا تُخدم الواجهة الحقيقية ولا يُطبَّق الترخيص');
    const printer = createPrintService({ BrowserWindow, files, platform: process.platform });
    app.on('will-quit', () => { files.purgeCache(); });
    installProtocol();
    lockDownSession();
    installMenu({
      dev: DEV,
      onExportAudit: licenseSvc ? async () => { // 3.6.8: نسخة للقراءة؛ تعديلها لا يمسّ السجل المحمي
        try {
          const res = await dialog.showSaveDialog({ title: 'تصدير سجل التراخيص', defaultPath: 'scd-license-audit.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
          if (!res.canceled && res.filePath) require('node:fs').writeFileSync(res.filePath, licenseSvc.audit.exportText(), 'utf8');
        } catch (e) { dialog.showErrorBox('سجل التراخيص', e && e.message ? e.message : 'تعذّر التصدير'); }
      } : null,
    });
    registerIpc({
      ipcMain,
      logger,
      devOrigin: DEV_ORIGIN,
      getWindow: () => mainWindow,
      gate: LICENSE_ENFORCED ? licenseGate : null,
      handlers: buildHandlers({
        app, getWindow: () => mainWindow, versions: process.versions, platform: process.platform, arch: process.arch,
        files, printer, dialog, shell, db: dbService, secure, auth,
        license: licenseGate ? {
          gate: licenseGate, restore: licenseSvc ? licenseSvc.restore : null,
          importer: licenseSvc ? licenseSvc.audit.watchImporter(createLicenseImporter({ logger })) : createLicenseImporter({ logger }),
          verify: licenseSvc ? licenseSvc.verifyLicense : null,
          renewal: licenseSvc ? licenseSvc.renewal : null,
          exporter: createDataExporter({
            documentsDir: files.documentRoot, userDataDir: app.getPath('userData'), appVersion: app.getVersion(), logger,
            closeDb: () => { if (dbService) dbService.closeAll(); },
            getState: () => { const c = licenseGate.current && licenseGate.current(); return c ? c.reason : null; },
          }),
        } : null,
      }),
    });
    const win = createWindow();
    if (SMOKE) runSmoke(win);
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => app.quit());
}
