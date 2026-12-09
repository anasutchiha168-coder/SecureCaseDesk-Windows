// SECURECASEDESK_WIN_S1 - إفراج/نقل/تصحيح/إحالة مستقبلية عبر المسار الحقيقي لنسخة EXE
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register, createRequire } from 'node:module';
register('./_ts-resolve.mjs', import.meta.url);
const require = createRequire(import.meta.url);
const { buildHandlers } = require('../../electron/ipc/handlers.cjs');
const { createFsService } = require('../../electron/lib/fs-service.cjs');
const { createDbService } = require('../../electron/lib/db-service.cjs');
let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* غير متاح */ }
const opts = { skip: !DatabaseSync && 'node:sqlite غير متاح' };

let SQLite, core, K, form, persons, audit, sync, db;
const REPO = path.resolve(import.meta.dirname, '..', '..', '..');

if (DatabaseSync) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-s1-'));
  const files = createFsService({ documentRoot: path.join(base, 'documents'), cacheRoot: path.join(base, 'cache') });
  files.ensureRoots();
  const svc = createDbService({ files, driver: { available: false, allowPlaintextForTests: true, cipher: null, open: (f) => new DatabaseSync(f) } });
  const handlers = buildHandlers({ app: {}, getWindow: () => ({ isDestroyed: () => false }), versions: {}, platform: process.platform, arch: 'x64', files, db: svc });
  globalThis.window = { scd: {
    isDesktop: true, platform: process.platform,
    invokeSync: (ch, p) => { const e = handlers.get(ch); const d = e.run(e.validate(structuredClone(p))); return structuredClone(d === undefined ? null : d); },
    invoke: async (ch, p) => { const e = handlers.get(ch); try { return structuredClone(await e.run(e.validate(structuredClone(p)))); } catch (err) { throw new Error(`[${err.code || 'INTERNAL'}] ${err.message}`); } },
  } };
  SQLite = await import('../../shims/expo-sqlite.ts');
  core = await import('../../../src/modules/detainees/detainees-core.ts');
  K = await import('../../../src/modules/detainees/detainees-constants.ts');
  form = await import('../../../src/modules/detainees/detainees-form.ts');
  persons = await import('../../../src/database/persons-schema.ts');
  audit = await import('../../../src/database/audit-schema.ts');
  sync = await import('../../../src/database/sync-schema.ts');

  db = await SQLite.openDatabaseAsync('s1.db');
  const src = fs.readFileSync(path.join(REPO, 'src/database/db.ts'), 'utf8');
  const start = src.indexOf('export async function initDatabase()');
  const end = src.indexOf('await initCaseHistorySchema(database);');
  assert.ok(start > 0 && end > start, 'تعذر تحديد كتلة المخطط الأساسي في db.ts');
  for (const m of src.slice(start, end).matchAll(/execAsync\(`([\s\S]*?)`\)/g)) await db.execAsync(m[1]);
  await db.execAsync(`INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1','admin','x','admin',1)`);
  await db.execAsync(`INSERT INTO detainee_categories (id, name, created_at) VALUES ('catA','cat-a',1), ('catB','cat-b',1) ON CONFLICT DO NOTHING`);
  await db.execAsync(`UPDATE detainee_categories SET is_active = 1 WHERE id IN ('catA','catB')`);
  await persons.initPersonsSchema(db);
  await audit.initAuditSchema(db);
  await sync.initSyncSchema(db);
}

const D = (y, m, d) => new Date(y, m - 1, d).getTime();
const NOW = Date.now();
let n = 0;
const mk = async (over = {}) => {
  n++;
  return core.createDetention(db, 'u1', {
    fullName: 'محتجز ' + n, referenceNumber: 'S1-' + n, allegedOffense: 'تهمة ' + n,
    categoryId: 'catA', detainingAuthority: 'جهة-أ', admissionDate: D(2026, 1, 10), ...over,
  });
};
const first = (sql, ...p) => db.getFirstAsync(sql, p);
const all = (sql, ...p) => db.getAllAsync(sql, p);
const competingTx = (ms = 40) => db.withTransactionAsync(async () => {
  await db.runAsync(`INSERT OR IGNORE INTO audit_context (id, actor_user_id, actor_username, updated_at) VALUES (1,'u1','admin',1)`);
  await new Promise((r) => setTimeout(r, ms));
});

test('تاريخ إحالة مستقبلي: يُقبل في النموذج ويُحفظ فعلاً', opts, async () => {
  const future = new Date(NOW + 20 * 86400000);
  const r = form.buildDetentionInput({
    fullName: 'إحالة مستقبلية', refNumber: 'S1-FUT', offense: 'تهمة', authority: 'جهة', categoryId: 'catA',
    admission: { d: '10', m: '1', y: '2026' }, idType: null, idNumber: '', phone: '', age: '', governorate: '', district: '',
    subDistrict: '', residence: '', occupation: '', caseRole: null, reportNumber: '', legalStatus: null,
    referral: { d: String(future.getDate()), m: String(future.getMonth() + 1), y: String(future.getFullYear()) }, notes: '',
  }, NOW);
  assert.equal(r.ok, true, r.ok ? '' : r.error);
  const out = await core.createDetention(db, 'u1', r.input);
  const row = await first('SELECT prosecution_referral_date AS r FROM detainees WHERE id = ?', out.detaineeId);
  assert.equal(row.r, new Date(future.getFullYear(), future.getMonth(), future.getDate()).getTime());
  assert.ok(row.r > NOW);
});

test('الإحالة قبل تاريخ الدخول ما زالت مرفوضة', opts, async () => {
  const r = form.buildDetentionInput({
    fullName: 'س', refNumber: 'S1-BAD', offense: 'ت', authority: '', categoryId: 'catA',
    admission: { d: '10', m: '1', y: '2026' }, idType: null, idNumber: '', phone: '', age: '', governorate: '', district: '',
    subDistrict: '', residence: '', occupation: '', caseRole: null, reportNumber: '', legalStatus: null,
    referral: { d: '9', m: '1', y: '2026' }, notes: '',
  }, NOW);
  assert.equal(r.ok, false);
});

test('إفراج أثناء معاملة تدقيق متزامنة', opts, async () => {
  const { detaineeId } = await mk();
  const T = (await import('../../../src/modules/detainees/detainees-lists.ts')).EXIT_TYPES[0];
  const [, res] = await Promise.allSettled([competingTx(), core.exitPeriod(db, 'u1', {
    detaineeId, exitDate: D(2026, 2, 1), exitType: T, reason: 'قرار النيابة',
  })]);
  assert.equal(res.status, 'fulfilled', res.reason && res.reason.message);
  const d = await first('SELECT status, release_date FROM detainees WHERE id = ?', detaineeId);
  assert.equal(d.status, K.STATUS_RELEASED);
  assert.equal(d.release_date, D(2026, 2, 1));
  const mv = await all('SELECT movement_type FROM detainee_movements WHERE detainee_id = ? ORDER BY created_at', detaineeId);
  assert.deepEqual(mv.map((m) => m.movement_type), [K.MOVE_ADMISSION, K.MOVE_RELEASE]);
});

test('نقل أثناء معاملة تدقيق متزامنة', opts, async () => {
  const { detaineeId } = await mk();
  const [, res] = await Promise.allSettled([competingTx(), core.transferPeriod(db, 'u1', {
    detaineeId, targetCategoryId: 'catB', newAuthority: 'جهة-ب', transferDate: D(2026, 2, 2), reason: 'نقل إداري',
  })]);
  assert.equal(res.status, 'fulfilled', res.reason && res.reason.message);
  const d = await first('SELECT category_id, detaining_authority, status FROM detainees WHERE id = ?', detaineeId);
  assert.equal(d.category_id, 'catB');
  assert.equal(d.detaining_authority, 'جهة-ب');
  assert.equal(d.status, K.STATUS_HELD);
  const mv = await first('SELECT previous_authority AS p, new_authority AS n FROM detainee_movements WHERE detainee_id = ? AND movement_type = ?', detaineeId, K.MOVE_TRANSFER);
  assert.match(mv.p, /cat-a/); assert.match(mv.p, /جهة-أ/);
  assert.match(mv.n, /cat-b/); assert.match(mv.n, /جهة-ب/);
});

test('تصحيح أثناء معاملة تدقيق متزامنة: القيمة السابقة والجديدة والسبب', opts, async () => {
  const { detaineeId } = await mk();
  const before = await first('SELECT full_name FROM detainees WHERE id = ?', detaineeId);
  const [, res] = await Promise.allSettled([competingTx(), core.correctPeriodField(db, 'u1', {
    detaineeId, field: 'full_name', previous: before.full_name, next: 'اسم مصحَّح', reason: 'خطأ إملائي',
  })]);
  assert.equal(res.status, 'fulfilled', res.reason && res.reason.message);
  const d = await first('SELECT full_name FROM detainees WHERE id = ?', detaineeId);
  assert.equal(d.full_name, 'اسم مصحَّح');
  const h = await first('SELECT previous_value AS p, new_value AS n, reason, executed_by FROM correction_history WHERE detainee_id = ?', detaineeId);
  assert.deepEqual({ p: h.p, n: h.n, r: h.reason, by: h.executed_by }, { p: before.full_name, n: 'اسم مصحَّح', r: 'خطأ إملائي', by: 'u1' });
  const mv = await first('SELECT COUNT(*) AS c FROM detainee_movements WHERE detainee_id = ? AND movement_type = ?', detaineeId, K.MOVE_CORRECTION);
  assert.equal(mv.c, 1);
});

test('منع التكرار: إفراجان متزامنان => واحد ينجح فقط', opts, async () => {
  const { detaineeId } = await mk();
  const T = (await import('../../../src/modules/detainees/detainees-lists.ts')).EXIT_TYPES[0];
  const input = { detaineeId, exitDate: D(2026, 2, 3), exitType: T };
  const res = await Promise.allSettled([core.exitPeriod(db, 'u1', input), core.exitPeriod(db, 'u1', input)]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  const rej = res.find((r) => r.status === 'rejected');
  assert.match(rej.reason.message, /STATE_CHANGED/);
  const c = await first('SELECT COUNT(*) AS c FROM detainee_movements WHERE detainee_id = ? AND movement_type = ?', detaineeId, K.MOVE_RELEASE);
  assert.equal(c.c, 1);
});

test('فشل عملية يتراجع بالكامل ولا يُعلّق الطابور', opts, async () => {
  const { detaineeId } = await mk();
  const bad = core.transferPeriod(db, 'u1', { detaineeId, targetCategoryId: 'غير-موجودة', transferDate: D(2026, 2, 4) });
  const good = core.transferPeriod(db, 'u1', { detaineeId, targetCategoryId: 'catB', newAuthority: 'ب', transferDate: D(2026, 2, 5) });
  await assert.rejects(bad, /NO_TARGET/);
  await good;
  const d = await first('SELECT category_id FROM detainees WHERE id = ?', detaineeId);
  assert.equal(d.category_id, 'catB');
  const c = await first('SELECT COUNT(*) AS c FROM detainee_movements WHERE detainee_id = ? AND movement_type = ?', detaineeId, K.MOVE_TRANSFER);
  assert.equal(c.c, 1);
});
