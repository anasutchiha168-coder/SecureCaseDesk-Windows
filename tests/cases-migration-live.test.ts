// CASES_V2: ترحيل قاعدة قديمة فيها مشغلات التدقيق والمزامنة فعلياً: المشغلات تُعاد بالأعمدة الجديدة، وسجل القضية يقبل «refer» ويُزامَن.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NodeDb } from './helpers/node-env';
import { initAuditSchema } from '../src/database/audit-schema';
import { initSyncSchema } from '../src/database/sync-schema';
import { initCaseHistorySchema, migrateCasesSchema } from '../src/modules/cases/cases-schema';

test('قاعدة قديمة كاملة (تدقيق + مزامنة) ← ترحيل ← إعادة تهيئة كما في initDatabase', async () => {
  const db = new NodeDb();
  await db.execAsync(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, is_active INTEGER DEFAULT 1, department_id TEXT);
    CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT, description TEXT, is_active INTEGER DEFAULT 1, created_at INTEGER);
    CREATE TABLE cases (id TEXT PRIMARY KEY, case_number TEXT UNIQUE NOT NULL, title TEXT NOT NULL, complainant TEXT, suspects TEXT, case_type TEXT NOT NULL,
      department_id TEXT, officer_id TEXT, registration_date INTEGER NOT NULL, incident_location TEXT, incident_details TEXT, status TEXT NOT NULL DEFAULT 'جديدة',
      created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO users VALUES ('u1','admin','admin',1,NULL);
    INSERT INTO cases VALUES ('k1','1/1','قديمة','س','ص','سرقة',NULL,NULL,1,NULL,NULL,'قيد التحقيق','u1',1,1);
  `);
  // الوضع القديم: جدول سجل بلا refer + مشغلات تدقيق/مزامنة بالقائمة القديمة
  await db.execAsync(`CREATE TABLE case_history (id TEXT PRIMARY KEY, case_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('update','status','archive','unarchive','assign','transfer')), field_name TEXT NOT NULL,
    previous_value TEXT, new_value TEXT, reason TEXT, executed_by TEXT NOT NULL, created_at INTEGER NOT NULL);`);
  await initAuditSchema(db as never); await initSyncSchema(db as never);
  const oldTrg = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name='audit_cases_update'");
  assert.ok(oldTrg && !oldTrg.sql.includes('settlement_date'));

  // تسلسل initDatabase الجديد
  await initCaseHistorySchema(db as never);
  await migrateCasesSchema(db as never);
  await initAuditSchema(db as never); await initSyncSchema(db as never);

  const newTrg = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name='audit_cases_update'");
  assert.ok(newTrg?.sql.includes('settlement_date') && newTrg?.sql.includes('incoming_subject'));
  const sync = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='case_history'");
  assert.ok(sync.some((t) => t.name === 'trg_sync_case_history_ai'), 'مشغل المزامنة أُعيد');
  assert.ok(sync.some((t) => t.name === 'trg_case_history_no_update') && sync.some((t) => t.name === 'trg_case_history_no_delete'));

  await db.runAsync("INSERT INTO case_history VALUES ('h1','k1','refer','officer_id','a','b','سبب','u1',9)");
  const ops = await db.getAllAsync<{ entity: string }>("SELECT entity FROM sync_operations WHERE entity='case_history'");
  assert.equal(ops.length, 1);

  await db.runAsync("UPDATE cases SET status='متصالح عليها', settlement_date=5, settlement_parties='أ' WHERE id='k1'");
  const ev = await db.getAllAsync<{ new_values: string }>("SELECT new_values FROM audit_event_queue WHERE entity_type='cases' AND operation_type='update'");
  assert.ok(ev.length === 1 && ev[0].new_values.includes('"settlement_parties":"أ"'));
  // التشغيل المتكرر (إعادة فتح التطبيق) لا يفعل شيئاً ولا يكسر
  await initCaseHistorySchema(db as never); await migrateCasesSchema(db as never);
  assert.equal((await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM case_history'))?.n, 1);
});
