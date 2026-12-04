// SECURECASEDESK_PHASE3_COMPLETION + SECURECASEDESK_CASES_V2
// سجل تعديل القضايا: للإلحاق فقط (لا تعديل ولا حذف) بمشغلات مثل correction_history.
// v2 (تطوير القضايا): أعمدة الصلح والصادر والوارد على cases، وجدول الجهات المحفوظة، وإجراء «إحالة» في السجل.
export interface CasesSchemaDb {
  execAsync(sql: string): Promise<void>;
  // اختياريان: يلزمان لـ migrateCasesSchema فقط (قاعدة التطبيق والاختبارات توفرهما).
  getAllAsync?<T>(sql: string, ...params: any[]): Promise<T[]>; // متوافق مع expo-sqlite
  getFirstAsync?<T>(sql: string, ...params: any[]): Promise<T | null>; // متوافق مع expo-sqlite
}

export const CASE_HISTORY_ACTIONS = ['update', 'status', 'archive', 'unarchive', 'assign', 'transfer', 'refer'] as const;

// أعمدة v2 على جدول cases (كلها اختيارية؛ القضايا القديمة تبقى بقيم NULL).
export const CASES_V2_COLUMNS: readonly (readonly [string, string])[] = [
  ['settlement_date', 'INTEGER'], ['settlement_parties', 'TEXT'], ['settlement_notes', 'TEXT'],
  ['outgoing_entity', 'TEXT'], ['outgoing_number', 'TEXT'], ['outgoing_date', 'INTEGER'], ['outgoing_subject', 'TEXT'],
  ['incoming_entity', 'TEXT'], ['incoming_number', 'TEXT'], ['incoming_date', 'INTEGER'], ['incoming_subject', 'TEXT'],
];

function historyTableSql(name: string): string {
  const actions = CASE_HISTORY_ACTIONS.map((a) => "'" + a + "'").join(',');
  return `CREATE TABLE IF NOT EXISTS ${name} (
      id TEXT PRIMARY KEY,
      case_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN (${actions})),
      field_name TEXT NOT NULL,
      previous_value TEXT,
      new_value TEXT,
      reason TEXT,
      executed_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (case_id) REFERENCES cases(id),
      FOREIGN KEY (executed_by) REFERENCES users(id)
    );`;
}

export async function initCaseHistorySchema(db: CasesSchemaDb): Promise<void> {
  await db.execAsync(`
    ${historyTableSql('case_history')}
    CREATE INDEX IF NOT EXISTS idx_case_history_case ON case_history(case_id, created_at);
    CREATE TRIGGER IF NOT EXISTS trg_case_history_no_update
    BEFORE UPDATE ON case_history
    BEGIN SELECT RAISE(ABORT, 'سجل تعديل القضايا غير قابل للتعديل'); END;
    CREATE TRIGGER IF NOT EXISTS trg_case_history_no_delete
    BEFORE DELETE ON case_history
    BEGIN SELECT RAISE(ABORT, 'سجل تعديل القضايا غير قابل للحذف'); END;
  `);
}

// ترحيل آمن وقابل للتكرار للقواعد القديمة. لا يحذف أي بيانات.
export async function migrateCasesSchema(db: CasesSchemaDb): Promise<void> {
  if (!db.getAllAsync || !db.getFirstAsync) throw new Error('migrateCasesSchema يتطلب getAllAsync و getFirstAsync');

  // 1) أعمدة cases الجديدة (ALTER فقط، البيانات القديمة كما هي).
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cases)');
  if (cols.length === 0) return; // الجدول غير موجود بعد
  const have = new Set(cols.map((c) => c.name));
  let added = 0;
  for (const [name, def] of CASES_V2_COLUMNS) {
    if (!have.has(name)) { await db.execAsync(`ALTER TABLE cases ADD COLUMN ${name} ${def};`); added++; }
  }
  // مشغلات التدقيق تُنشأ بـ IF NOT EXISTS بقائمة أعمدة ثابتة؛ تُحذف لتُعاد بالقائمة الجديدة في initAuditSchema.
  if (added > 0) {
    await db.execAsync(`
      DROP TRIGGER IF EXISTS audit_cases_insert;
      DROP TRIGGER IF EXISTS audit_cases_update;
      DROP TRIGGER IF EXISTS audit_cases_delete;
    `);
  }

  // 2) جدول الجهات (النيابة/مراكز الشرطة/أي جهة تُكتب يدوياً) لإعادة اقتراحها لاحقاً.
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS case_entities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  // 3) سجل التعديل: السماح بإجراء «refer». قيد CHECK لا يُعدَّل في SQLite، فيُعاد بناء الجدول بنسخ كل الصفوف بترتيبها.
  const h = await db.getFirstAsync<{ sql: string | null }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'case_history'");
  if (h && h.sql && !h.sql.includes("'refer'")) {
    try {
      await db.execAsync(`
        BEGIN IMMEDIATE;
        ${historyTableSql('case_history_v2')}
        INSERT INTO case_history_v2 (id, case_id, action, field_name, previous_value, new_value, reason, executed_by, created_at)
          SELECT id, case_id, action, field_name, previous_value, new_value, reason, executed_by, created_at FROM case_history ORDER BY rowid;
        DROP TABLE case_history;
        ALTER TABLE case_history_v2 RENAME TO case_history;
        COMMIT;
      `);
    } catch (e) {
      try { await db.execAsync('ROLLBACK;'); } catch { /* لا معاملة مفتوحة */ }
      throw e;
    }
    await initCaseHistorySchema(db); // الفهرس والمشغلات (حذف الجدول القديم أسقطها)
  }
}
