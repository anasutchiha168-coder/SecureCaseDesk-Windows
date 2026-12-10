// عقد قنوات IPC بين الواجهة (shims) وعملية Electron الرئيسية.
// الواجهة لا ترى Node.js أبداً: فقط window.scd المكشوف من preload (القسم 2).
// القسم 2 ثبّت هذا العقد: أي قناة جديدة يجب أن تُضاف هنا وفي electron/channels.cjs و electron/preload.cjs
// (يفرض التطابق tests/electron/parity.test.mjs). تنفيذ fs/print/share في 5، db في 6، secure/auth في 7.
export const SCD_CHANNELS = {
  app:    { relaunch: 'scd:app:relaunch', reload: 'scd:app:reload', info: 'scd:app:info' },
  window: { minimize: 'scd:window:minimize', toggleMaximize: 'scd:window:toggle-maximize', close: 'scd:window:close', state: 'scd:window:state' },
  fs:     { read: 'scd:fs:read', write: 'scd:fs:write', exists: 'scd:fs:exists', remove: 'scd:fs:remove', list: 'scd:fs:list', stat: 'scd:fs:stat', mkdir: 'scd:fs:mkdir', openDialog: 'scd:fs:open-dialog', saveDialog: 'scd:fs:save-dialog',
          roots: 'scd:fs:roots', copy: 'scd:fs:copy', move: 'scd:fs:move', readRange: 'scd:fs:read-range', writeAt: 'scd:fs:write-at' },
  db:     { open: 'scd:db:open', exec: 'scd:db:exec', run: 'scd:db:run', all: 'scd:db:all', first: 'scd:db:first', tx: 'scd:db:tx', close: 'scd:db:close' },
  secure: { get: 'scd:secure:get', set: 'scd:secure:set', remove: 'scd:secure:remove' },
  auth:   { available: 'scd:auth:available', prompt: 'scd:auth:prompt' },
  print:  { toPdf: 'scd:print:to-pdf', print: 'scd:print:print' },
  share:  { reveal: 'scd:share:reveal', available: 'scd:share:available' },
  license: { status: 'scd:license:status', activate: 'scd:license:activate', recoveryRequest: 'scd:license:recovery-request', recoveryApply: 'scd:license:recovery-apply', exportBackup: 'scd:license:export-backup', renewalSelect: 'scd:license:renewal-select', renewalVerify: 'scd:license:renewal-verify', renewalApply: 'scd:license:renewal-apply' },
} as const;

export const SCD_EVENTS = { windowState: 'scd:event:window-state' } as const;

export type ScdErrorCode =
  | 'CHANNEL_NOT_ALLOWED' | 'EVENT_NOT_ALLOWED' | 'UNTRUSTED_SENDER' | 'INVALID_PAYLOAD'
  | 'NOT_IMPLEMENTED' | 'NO_WINDOW' | 'INTERNAL'
  | 'FS_FORBIDDEN' | 'NOT_FOUND' | 'ALREADY_EXISTS' | 'ACCESS_DENIED' | 'BUSY' | 'DISK_FULL' | 'IO_ERROR' | 'FILE_TOO_LARGE' | 'PRINT_FAILED'
  | 'SECURE_UNAVAILABLE' | 'SECURE_BACKEND_MISMATCH' | 'SECURE_DECRYPT_FAILED' | 'SECURE_ENCRYPT_FAILED' | 'SECURE_STORE_CORRUPT' | 'SECURE_FULL'
  | 'LICENSE_REQUIRED' | 'LICENSE_RESERVED' | 'ACTIVATION_NOT_ALLOWED'
  | 'EXPORT_NOT_NEEDED' | 'EXPORT_NOT_ALLOWED' | 'EXPORT_DEST_INVALID' | 'EXPORT_NO_DATA' | 'EXPORT_BUSY' | 'EXPORT_FAILED'
  | 'RENEWAL_NO_FILE' | 'RENEWAL_NOT_VERIFIED' | 'RENEWAL_UNAVAILABLE' | 'RENEWAL_FILE_INVALID' | 'RENEWAL_FILE_EXTENSION' | 'RENEWAL_FILE_SIZE' | 'RENEWAL_FILE_UNREADABLE' | 'LICENSE_FILE_INVALID';

export interface ScdBridge {
  readonly isDesktop: true;
  readonly platform: string;
  // الأخطاء ترجع برسالة بالشكل: "[CODE] message" (contextBridge ينسخ الرسالة فقط). استخدم parseScdError.
  invoke<T = unknown>(channel: string, payload?: unknown): Promise<T>;
  // متزامن (قنوات الملفات فقط): واجهة File/Directory في expo-file-system متزامنة.
  invokeSync<T = unknown>(channel: string, payload?: unknown): T;
  on(event: string, callback: (data: unknown) => void): () => void;
}

export function parseScdError(e: unknown): { code: ScdErrorCode | 'UNKNOWN'; message: string } {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^\[([A-Z_]+)\]\s*(.*)$/s.exec(msg);
  return m ? { code: m[1] as ScdErrorCode, message: m[2] } : { code: 'UNKNOWN', message: msg };
}

declare global {
  interface Window { scd?: ScdBridge }
}

export function getBridge(): ScdBridge | undefined {
  return typeof window !== 'undefined' ? window.scd : undefined;
}
