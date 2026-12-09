'use strict';
const { CHANNELS, SYNC } = require('../channels.cjs');
const { ScdError, toEnvelopeError } = require('../lib/errors.cjs');
const { isTrustedUrl } = require('../lib/security.cjs');

// يسجّل كل قناة بغلاف موحّد { ok, data | error }. ثلاث بوابات قبل أي تنفيذ:
// 1) القناة في القائمة البيضاء  2) المُرسل هو الإطار الرئيسي لنافذتنا وبمصدر موثوق  3) الحمولة صالحة.
// قنوات SYNC (ملفات القسم 5) تُسجَّل أيضاً لـ ipcRenderer.sendSync، ومعالجاتها متزامنة حتماً.
const DIAG = process.env.SCD_DIAG === '1';
function registerIpc({ ipcMain, handlers, getWindow, devOrigin, logger, gate }) {
  // الجزء 3.2.7: البوابة الرابعة — الترخيص. القنوات التشغيلية ترجع LICENSE_REQUIRED دون تنفيذ المعالج.
  const gated = (channel, payload) => { if (gate) { gate.guardChannel(channel); gate.guardPayload(channel, payload); } };
  const trusted = (event) => {
    const w = getWindow();
    if (!w || w.isDestroyed() || event.sender !== w.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame !== w.webContents.mainFrame) return false;
    return isTrustedUrl(frame.url, devOrigin);
  };
  const guard = (channel, event) => {
    if (!trusted(event)) {
      logger.warn(`رُفض طلب IPC من مصدر غير موثوق على ${channel}`);
      throw new ScdError('UNTRUSTED_SENDER', 'مصدر الطلب غير موثوق');
    }
  };
  const fail = (channel, e) => {
    if (!(e instanceof ScdError)) logger.error(`فشل ${channel}: ${e && e.message}`);
    return { ok: false, error: toEnvelopeError(e) };
  };

  for (const channel of Object.keys(CHANNELS)) {
    const entry = handlers.get(channel);
    if (!entry) throw new Error(`لا معالج للقناة ${channel}`);
    ipcMain.handle(channel, async (event, payload) => {
      const t0 = Date.now();
      if (DIAG) logger.info('IPC start ' + channel);
      try {
        guard(channel, event);
        gated(channel, payload);
        const data = await entry.run(entry.validate(payload), event);
        if (DIAG) logger.info('IPC done ' + channel + ' ok ' + (Date.now() - t0) + 'ms');
        return { ok: true, data: data === undefined ? null : data };
      } catch (e) { if (DIAG) logger.info('IPC done ' + channel + ' ERR ' + (e && e.code ? e.code : '') + ' ' + (Date.now() - t0) + 'ms'); return fail(channel, e); }
    });
  }

  for (const channel of SYNC) {
    const entry = handlers.get(channel);
    if (!entry) throw new Error(`لا معالج للقناة ${channel}`);
    ipcMain.on(channel, (event, payload) => {
      try {
        guard(channel, event);
        gated(channel, payload);
        const data = entry.run(entry.validate(payload), event);
        if (data && typeof data.then === 'function') throw new Error('معالج غير متزامن على قناة متزامنة');
        event.returnValue = { ok: true, data: data === undefined ? null : data };
      } catch (e) { event.returnValue = fail(channel, e); }
    });
  }
}
module.exports = { registerIpc };
