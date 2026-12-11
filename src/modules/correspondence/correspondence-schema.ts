// SECURECASEDESK_CORRESPONDENCE_V1
// نظام الصادر والوارد: جدول مراسلات مستقل (عدد غير محدود من المعاملات لكل قضية أو بدون قضية)،
// بدل الحقول الثمانية المسطّحة على جدول cases. الحقول القديمة تبقى كما هي (لا حذف) وتُرحَّل مرة واحدة هنا.
export interface CorrespondenceSchemaDb {
  execAsync(sql: string): Promise<void>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getFirstAsync<T>(sql: string, params?: any): Promise<T | null>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  runAsync(sql: string, params?: any): Promise<unknown>;
}

export const CORRESPONDENCE_DIRECTIONS = ['out', 'in'] as const;
export type CorrespondenceDirection = (typeof CORRESPONDENCE_DIRECTIONS)[number];
export const DIRECTION_LABEL: Record<CorrespondenceDirection, string> = { out: 'صادر', in: 'وارد' };

export const CORRESPONDENCE_STATUSES = ['مسجلة', 'قيد المتابعة', 'تم الرد', 'مغلقة', 'ملغاة'] as const;
export type CorrespondenceStatus = (typeof CORRESPONDENCE_STATUSES)[number];
export const CANCELLED_STATUS: CorrespondenceStatus = 'ملغاة';

export const CORRESPONDENCE_PRIORITIES = ['عادي', 'عاجل', 'عاجل جداً'] as const;
export type CorrespondencePriority = (typeof CORRESPONDENCE_PRIORITIES)[number];

// الجدول لا يُحذف منه أبداً (الإلغاء حالة «ملغاة» بسبب)، والتدقيق يلتقط كل تغيير عبر المشغلات.
export async function initCorrespondenceSchema(db: CorrespondenceSchemaDb): Promise<void> {
  const dirs = CORRESPONDENCE_DIRECTIONS.map((d) => "'" + d + "'").join(',');
  const sts = CORRESPONDENCE_STATUSES.map((d) => "'" + d + "'").join(',');
  const prs = CORRESPONDENCE_PRIORITIES.map((d) => "'" + d + "'").join(',');
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS correspondence (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN (${dirs})),
      ref_number TEXT NOT NULL,
      entity TEXT NOT NULL,
      subject TEXT NOT NULL,
      doc_date INTEGER NOT NULL,
      summary TEXT,
      linked_case_id TEXT,
      reply_to_id TEXT,
      priority TEXT NOT NULL DEFAULT 'عادي' CHECK (priority IN (${prs})),
      status TEXT NOT NULL DEFAULT 'مسجلة' CHECK (status IN (${sts})),
      cancel_reason TEXT,
      legacy_key TEXT UNIQUE,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_by TEXT,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (linked_case_id) REFERENCES cases(id),
      FOREIGN KEY (reply_to_id) REFERENCES correspondence(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_corr_dir_date ON correspondence(direction, doc_date DESC);
    CREATE INDEX IF NOT EXISTS idx_corr_case ON correspondence(linked_case_id);
    CREATE INDEX IF NOT EXISTS idx_corr_entity ON correspondence(entity COLLATE NOCASE);
    CREATE TRIGGER IF NOT EXISTS trg_corr_no_delete
    BEFORE DELETE ON correspondence
    BEGIN SELECT RAISE(ABORT, 'المراسلات غير قابلة للحذف (استخدم الإلغاء بسبب)'); END;
  `);
}

interface LegacyCaseRow {
  id: string; created_by: string; registration_date: number | null; created_at: number;
  outgoing_entity: string | null; outgoing_number: string | null; outgoing_date: number | null; outgoing_subject: string | null;
  incoming_entity: string | null; incoming_number: string | null; incoming_date: number | null; incoming_subject: string | null;
}

// ترحيل آمن ومتكرر: كل حقول الصادر/الوارد القديمة على القضايا تتحول إلى معاملة واحدة لكل اتجاه.
// legacy_key الفريد يمنع التكرار عند إعادة التشغيل. لا يعدّل جدول cases ولا يحذف منه شيئاً.
export async function migrateLegacyCaseCorrespondence(db: CorrespondenceSchemaDb): Promise<number> {
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cases)');
  const have = new Set(cols.map((c) => c.name));
  if (!have.has('outgoing_entity') || !have.has('incoming_entity')) return 0;
  const rows = await db.getAllAsync<LegacyCaseRow>(
    `SELECT id, created_by, registration_date, created_at,
            outgoing_entity, outgoing_number, outgoing_date, outgoing_subject,
            incoming_entity, incoming_number, incoming_date, incoming_subject
       FROM cases
      WHERE COALESCE(outgoing_entity, outgoing_number, outgoing_subject, incoming_entity, incoming_number, incoming_subject) IS NOT NULL
         OR outgoing_date IS NOT NULL OR incoming_date IS NOT NULL`);
  let added = 0;
  const t = (v: string | null) => { const s = String(v ?? '').trim(); return s === '' ? null : s; };
  for (const c of rows) {
    for (const dir of CORRESPONDENCE_DIRECTIONS) {
      const p = dir === 'out' ? 'outgoing' : 'incoming';
      const r = c as unknown as Record<string, string | number | null>;
      const entity = t(r[p + '_entity'] as string | null);
      const num = t(r[p + '_number'] as string | null);
      const subj = t(r[p + '_subject'] as string | null);
      const date = (r[p + '_date'] as number | null) ?? null;
      if (!entity && !num && !subj && date == null) continue;
      const res = (await db.runAsync(
        `INSERT OR IGNORE INTO correspondence
           (id, direction, ref_number, entity, subject, doc_date, linked_case_id, status, legacy_key, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'مسجلة', ?, ?, ?, ?)`,
        [
          'legacy-' + dir + '-' + c.id, dir, num ?? 'بدون رقم', entity ?? 'غير محددة', subj ?? 'بدون موضوع',
          date ?? c.registration_date ?? c.created_at, c.id, 'case:' + c.id + ':' + dir, c.created_by, c.created_at, c.created_at,
        ])) as { changes?: number } | undefined;
      if (res && Number(res.changes) > 0) added++;
    }
  }
  return added;
}
