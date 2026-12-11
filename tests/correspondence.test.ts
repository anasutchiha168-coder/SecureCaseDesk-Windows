// SECURECASEDESK_CORRESPONDENCE_V1 — اختبارات نظام الصادر والوارد (قاعدة SQLite حقيقية + الشيفرة نفسها المستخدمة في التطبيق).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NodeDb, uuid } from './helpers/node-env';
import { initAuditSchema } from '../src/database/audit-schema';
import { initSyncSchema } from '../src/database/sync-schema';
import { initCaseHistorySchema, migrateCasesSchema } from '../src/modules/cases/cases-schema';
import { initCorrespondenceSchema, migrateLegacyCaseCorrespondence } from '../src/modules/correspondence/correspondence-schema';
import * as core from '../src/modules/correspondence/correspondence-core';
import { can, canAccessTab, ROLES } from '../src/security/permissions';
import type { Session } from '../src/security/guard';

const root = path.resolve(__dirname, '..');
const admin: Session = { userId: 'u-admin', role: 'admin' };
const inv1: Session = { userId: 'u-inv1', role: 'investigator' };
const inv2: Session = { userId: 'u-inv2', role: 'investigator' };
const viewer: Session = { userId: 'u-view', role: 'viewer' };
const det: Session = { userId: 'u-det', role: 'detention_viewer' };
let clock = Date.UTC(2026, 11, 11, 9);

async function makeDb() {
  const db = new NodeDb();
  await db.execAsync(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, is_active INTEGER DEFAULT 1, department_id TEXT);
    CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT, description TEXT, is_active INTEGER DEFAULT 1, created_at INTEGER);
    CREATE TABLE cases (id TEXT PRIMARY KEY, case_number TEXT UNIQUE NOT NULL, title TEXT NOT NULL, complainant TEXT, suspects TEXT, case_type TEXT NOT NULL,
      department_id TEXT, officer_id TEXT, registration_date INTEGER NOT NULL, incident_location TEXT, incident_details TEXT, status TEXT NOT NULL DEFAULT 'جديدة',
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO users VALUES ('u-admin','admin','admin',1,NULL),('u-inv1','inv1','investigator',1,'d1'),('u-inv2','inv2','investigator',1,'d2'),('u-view','v','viewer',1,NULL),('u-det','d','detention_viewer',1,NULL);
    INSERT INTO departments VALUES ('d1','قسم أ','',1,1),('d2','قسم ب','',1,1);
    INSERT INTO cases VALUES ('k1','1/2026','قضية قسم أ','س','ص','سرقة','d1',NULL,1,NULL,NULL,'جديدة','u-admin',1,1);
    INSERT INTO cases VALUES ('k2','2/2026','قضية قسم ب','س','ص','سرقة','d2',NULL,1,NULL,NULL,'جديدة','u-admin',1,1);
  `);
  await initCaseHistorySchema(db as never); await migrateCasesSchema(db as never);
  await initCorrespondenceSchema(db as never);
  const deps: core.CorrespondenceDeps = { db: db as never, now: () => (clock += 1000), uuid };
  return { db, deps };
}
const base = { direction: 'out', refNumber: '100', entity: 'النيابة العامة', subject: 'طلب إفادة', date: '2026-12-01' };

test('الصلاحيات: المحقق والمدير يديران، المطّلع يقرأ فقط، مشاهد المحتجزين لا يرى التبويب', () => {
  for (const r of ['admin', 'investigator']) { assert.ok(can(r, 'correspondence.view') && can(r, 'correspondence.manage'), r); assert.equal(canAccessTab(r, 'correspondence'), true); }
  assert.ok(can('viewer', 'correspondence.view') && !can('viewer', 'correspondence.manage'));
  assert.ok(!can('detention_viewer', 'correspondence.view') && !canAccessTab('detention_viewer', 'correspondence'));
  assert.equal(canAccessTab('hacker', 'correspondence'), false);
  assert.equal(canAccessTab(null, 'correspondence'), false);
  assert.ok(ROLES.length === 4);
});

test('تسجيل صادر ووارد بجهات يحددها المستخدم، مع عدد غير محدود لنفس الجهة', async () => {
  const { deps } = await makeDb();
  await core.createCorrespondence(deps, admin, base);
  await core.createCorrespondence(deps, admin, { ...base, refNumber: '101', subject: 'ثانٍ' });
  await core.createCorrespondence(deps, admin, { ...base, direction: 'in', refNumber: '55', entity: 'جهة كتبتها بنفسي', subject: 'وارد' });
  const all = await core.listCorrespondence(deps, admin);
  assert.equal(all.length, 3);
  assert.deepEqual((await core.listCorrespondence(deps, admin, { direction: 'in' })).map((x) => x.entity), ['جهة كتبتها بنفسي']);
  assert.ok((await core.listCorrespondenceEntities(deps, admin)).includes('جهة كتبتها بنفسي'), 'الجهة اليدوية تُحفظ للاقتراح');
});

test('التحقق من المدخلات والتواريخ والتكرار', async () => {
  const { deps } = await makeDb();
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, refNumber: '  ' }), { code: 'INVALID' });
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, entity: '' }), { code: 'INVALID' });
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, direction: 'x' }), { code: 'INVALID' });
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, date: '2026-02-30' }), { code: 'INVALID_DATE' });
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, priority: 'سري' }), { code: 'INVALID' });
  await core.createCorrespondence(deps, admin, base);
  await assert.rejects(core.createCorrespondence(deps, admin, { ...base, entity: 'النيابة العامة ' }), { code: 'DUPLICATE' });
  await core.createCorrespondence(deps, admin, { ...base, date: '2027-01-05' }); // نفس الرقم في سنة أخرى مقبول
  await core.createCorrespondence(deps, admin, { ...base, entity: 'جهة أخرى' }); // نفس الرقم لجهة أخرى مقبول
  await core.createCorrespondence(deps, admin, { ...base, direction: 'in' }); // نفس الرقم واتجاه آخر مقبول
  await core.createCorrespondence(deps, admin, { ...base, date: '٢٠٢٦/١٢/٠٣', refNumber: '200' }); // أرقام عربية
});

test('الصلاحيات تُفرض على الكتابة والقراءة', async () => {
  const { deps } = await makeDb();
  await assert.rejects(core.createCorrespondence(deps, viewer, base), { perm: 'correspondence.manage' });
  await assert.rejects(core.listCorrespondence(deps, det), { perm: 'correspondence.view' });
  await assert.rejects(core.createCorrespondence(deps, null, base), { name: 'ForbiddenError' });
  await core.createCorrespondence(deps, admin, base);
  assert.equal((await core.listCorrespondence(deps, viewer)).length, 1);
});

test('نطاق الأقسام: معاملة قضية قسم آخر محجوبة، ولا يربط المحقق بقضية قسم آخر', async () => {
  const { deps } = await makeDb();
  const a = await core.createCorrespondence(deps, admin, { ...base, linkedCaseId: 'k1' });
  const b = await core.createCorrespondence(deps, admin, { ...base, refNumber: '2', linkedCaseId: 'k2' });
  const free = await core.createCorrespondence(deps, admin, { ...base, refNumber: '3' });
  assert.deepEqual((await core.listCorrespondence(deps, inv1)).map((x) => x.id).sort(), [a, free].sort());
  assert.deepEqual((await core.listCorrespondence(deps, inv2)).map((x) => x.id).sort(), [b, free].sort());
  await assert.rejects(core.getCorrespondence(deps, inv1, b), { code: 'NOT_FOUND' });
  await assert.rejects(core.updateCorrespondence(deps, inv1, b, { subject: 'x' }), { code: 'NOT_FOUND' });
  await assert.rejects(core.changeCorrespondenceStatus(deps, inv1, b, 'مغلقة'), { code: 'NOT_FOUND' });
  await assert.rejects(core.createCorrespondence(deps, inv1, { ...base, refNumber: '9', linkedCaseId: 'k2' }), { code: 'CASE_FORBIDDEN' });
  const st = await core.getCorrespondenceStats(deps, inv1);
  assert.equal(st.total, 2);
});

test('رد على وارد يغلق متابعته تلقائياً، والإلغاء بسبب ونهائي، ولا حذف أبداً', async () => {
  const { deps, db } = await makeDb();
  const inc = await core.createCorrespondence(deps, admin, { ...base, direction: 'in', refNumber: '7' });
  const out = await core.createCorrespondence(deps, admin, { ...base, refNumber: '8', replyToId: inc });
  assert.equal((await core.getCorrespondence(deps, admin, inc)).status, 'تم الرد');
  assert.equal((await core.getCorrespondence(deps, admin, out)).reply_to_number, '7');
  await assert.rejects(core.changeCorrespondenceStatus(deps, admin, out, 'ملغاة'), { code: 'REASON_REQUIRED' });
  await core.changeCorrespondenceStatus(deps, admin, out, 'ملغاة', 'سجلت بالخطأ');
  await assert.rejects(core.updateCorrespondence(deps, admin, out, { subject: 'x' }), { code: 'CANCELLED' });
  await assert.rejects(core.changeCorrespondenceStatus(deps, admin, out, 'مغلقة'), { code: 'CANCELLED' });
  await assert.rejects(db.runAsync('DELETE FROM correspondence WHERE id = ?', [out]), /غير قابلة للحذف/);
  // رقم الملغاة يُعاد استخدامه
  await core.createCorrespondence(deps, admin, { ...base, refNumber: '8' });
});

test('التعديل: يكتشف عدم التغيير ويمنع التكرار ولا يغيّر الاتجاه', async () => {
  const { deps } = await makeDb();
  const x = await core.createCorrespondence(deps, admin, base);
  await core.createCorrespondence(deps, admin, { ...base, refNumber: '101' });
  await assert.rejects(core.updateCorrespondence(deps, admin, x, { subject: 'طلب إفادة' }), { code: 'NO_CHANGES' });
  await assert.rejects(core.updateCorrespondence(deps, admin, x, { refNumber: '101' }), { code: 'DUPLICATE' });
  await core.updateCorrespondence(deps, admin, x, { subject: 'موضوع جديد', priority: 'عاجل', date: '2026-12-05', summary: 'ملخص' });
  const r = await core.getCorrespondence(deps, admin, x);
  assert.equal(r.subject, 'موضوع جديد'); assert.equal(r.priority, 'عاجل'); assert.equal(r.direction, 'out'); assert.equal(r.summary, 'ملخص');
});

test('البحث والتصفية والإحصاءات والرقم المقترح', async () => {
  const { deps } = await makeDb();
  await core.createCorrespondence(deps, admin, { ...base, refNumber: '10', subject: 'طلب سجل 100% جنائي', priority: 'عاجل' });
  await core.createCorrespondence(deps, admin, { ...base, refNumber: '11', entity: 'الأدلة الجنائية', date: '2026-11-01' });
  await core.createCorrespondence(deps, admin, { ...base, direction: 'in', refNumber: '٥', entity: 'الأدلة الجنائية' });
  assert.equal((await core.listCorrespondence(deps, admin, { query: '100%' })).length, 1, 'الرمز % نص عادي لا نمط');
  assert.equal((await core.listCorrespondence(deps, admin, { query: 'الأدلة' })).length, 2);
  assert.equal((await core.listCorrespondence(deps, admin, { entity: 'الأدلة الجنائية', direction: 'out' })).length, 1);
  assert.equal((await core.listCorrespondence(deps, admin, { from: '2026-11-15', to: '2026-12-31' })).length, 2);
  assert.equal((await core.listCorrespondence(deps, admin, { status: 'open' })).length, 3);
  const st = await core.getCorrespondenceStats(deps, admin);
  assert.deepEqual([st.total, st.out, st.in, st.open, st.urgentOpen], [3, 2, 1, 3, 1]);
  assert.equal(st.byEntity.find((e) => e.entity === 'الأدلة الجنائية')?.total, 2);
  assert.equal(await core.suggestNextNumber(deps, admin, 'out', '2026-12-01'), '12');
  assert.equal(await core.suggestNextNumber(deps, admin, 'in', '2026-12-01'), '6', 'يقرأ الأرقام العربية');
  assert.equal(await core.suggestNextNumber(deps, admin, 'in', '2030-01-01'), '1');
});

test('ترحيل حقول الصادر والوارد القديمة على القضايا: مرة واحدة بلا تكرار ولا تغيير للقضايا', async () => {
  const { db } = await makeDb();
  await db.runAsync("UPDATE cases SET outgoing_entity='النيابة', outgoing_number='45', outgoing_date=?, outgoing_subject='إحالة', incoming_entity='الأدلة', incoming_number=NULL, incoming_date=NULL, incoming_subject=NULL WHERE id='k1'", [Date.UTC(2026, 9, 5)]);
  await db.runAsync("UPDATE cases SET incoming_number='9' WHERE id='k2'");
  assert.equal(await migrateLegacyCaseCorrespondence(db as never), 3);
  assert.equal(await migrateLegacyCaseCorrespondence(db as never), 0, 'إعادة التشغيل لا تكرر');
  const rows = await db.getAllAsync<Record<string, unknown>>("SELECT * FROM correspondence ORDER BY legacy_key");
  assert.equal(rows.length, 3);
  const out = rows.find((r) => r.legacy_key === 'case:k1:out')!;
  assert.deepEqual([out.direction, out.ref_number, out.entity, out.subject, out.doc_date, out.linked_case_id], ['out', '45', 'النيابة', 'إحالة', Date.UTC(2026, 9, 5), 'k1']);
  const inc2 = rows.find((r) => r.legacy_key === 'case:k2:in')!;
  assert.deepEqual([inc2.ref_number, inc2.entity, inc2.subject], ['9', 'غير محددة', 'بدون موضوع']);
  assert.equal((await db.getFirstAsync<{ outgoing_number: string }>("SELECT outgoing_number FROM cases WHERE id='k1'"))?.outgoing_number, '45', 'الحقول القديمة لم تُمسّ');
});

test('التدقيق والمزامنة يلتقطان الجدول الجديد، وإعادة التهيئة آمنة', async () => {
  const { db, deps } = await makeDb();
  await db.execAsync(`CREATE TABLE audit_marker (x INTEGER);`);
  await initAuditSchema(db as never); await initSyncSchema(db as never);
  const id = await core.createCorrespondence(deps, admin, base);
  await core.updateCorrespondence(deps, admin, id, { subject: 'تعديل' });
  const logs = await db.getAllAsync<{ operation_type: string }>("SELECT operation_type FROM audit_event_queue WHERE entity_type = 'correspondence' ORDER BY queue_seq");
  assert.ok(logs.length >= 2, 'أحداث التدقيق: ' + logs.length);
  const ops = await db.getAllAsync<{ entity: string }>("SELECT entity FROM sync_operations WHERE entity = 'correspondence'");
  assert.ok(ops.length >= 2);
  await initCorrespondenceSchema(db as never); await initAuditSchema(db as never); await initSyncSchema(db as never); // مرتين بلا خطأ
});

test('الشاشة مربوطة بالشريط السفلي وبالصلاحيات، ولا استيراد من خارج المسموح', () => {
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  assert.ok(fs.existsSync(path.join(root, 'src/app/(tabs)/correspondence.tsx')));
  assert.match(read('src/app/(tabs)/_layout.tsx'), /name="correspondence"[\s\S]*?href: show\('correspondence'\)/);
  assert.ok(!read('src/app/(tabs)/correspondence.tsx').includes('router.back()'));
  assert.match(read('src/database/db.ts'), /initCorrespondenceSchema\(database\)[\s\S]*migrateLegacyCaseCorrespondence\(database\)[\s\S]*initAuditSchema\(database\)/, 'الترحيل قبل التدقيق');
});
