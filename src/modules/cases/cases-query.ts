// SECURECASEDESK_CASES_V2 — استعلامات القضايا (التصنيف/البحث/العدّادات) من قاعدة البيانات فعلياً وضمن نطاق القسم.
// تُحقن الاعتماديات (db) فتعمل في التطبيق وفي اختبارات Node بالشيفرة نفسها.
import { requirePerm, type Session } from '../../security/guard';
import { resolveCaseScope, caseScopeSql } from '../../security/case-scope';
import { ARCHIVED_STATUS, CLOSED_STATUSES } from './cases-actions';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface QueryDb {
  getFirstAsync<T>(sql: string, params?: any): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface CaseListOptions {
  query?: string;
  includeArchived?: boolean;
  // تصنيف: حالة واحدة بعينها، أو 'open' = كل القضايا غير المنتهية، أو 'closed_all' = كل المنتهية. فارغ/'all' = الكل.
  status?: string | null;
}

function statusClause(status: string | null | undefined): { sql: string; args: string[] } {
  if (!status || status === 'all') return { sql: '', args: [] };
  if (status === 'open') return { sql: ' AND status NOT IN (' + CLOSED_STATUSES.map(() => '?').join(',') + ')', args: [...CLOSED_STATUSES] };
  if (status === 'closed_all') return { sql: ' AND status IN (' + CLOSED_STATUSES.map(() => '?').join(',') + ')', args: [...CLOSED_STATUSES] };
  return { sql: ' AND status = ?', args: [status] };
}

export async function queryCases<T>(db: QueryDb, session: Session | null | undefined, opt: CaseListOptions = {}): Promise<T[]> {
  const s = requirePerm(session, 'cases.view');
  const scope = await resolveCaseScope(db, s);
  const f = caseScopeSql(scope, 'department_id');
  let sql = 'SELECT * FROM cases WHERE ' + f.sql;
  const args: string[] = [...f.args];
  if (!opt.includeArchived) { sql += ' AND status <> ?'; args.push(ARCHIVED_STATUS); }
  const st = statusClause(opt.status);
  sql += st.sql; args.push(...st.args);
  const q = (opt.query ?? '').trim();
  if (q) { sql += ' AND (case_number LIKE ? OR title LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
  return db.getAllAsync<T>(sql + ' ORDER BY created_at DESC', args);
}

export async function getCaseById<T>(db: QueryDb, session: Session | null | undefined, id: string): Promise<T | null> {
  const s = requirePerm(session, 'cases.view');
  const scope = await resolveCaseScope(db, s);
  const f = caseScopeSql(scope, 'department_id');
  return db.getFirstAsync<T>('SELECT * FROM cases WHERE id = ? AND ' + f.sql, [id, ...f.args]);
}

// عدّادات الحالات (للأزرار والإحصائيات): من القاعدة مباشرة ضمن النطاق، مع بحث اختياري.
export async function caseStatusCounts(db: QueryDb, session: Session | null | undefined, query = '', includeArchived = false): Promise<Record<string, number>> {
  const s = requirePerm(session, 'cases.view');
  const scope = await resolveCaseScope(db, s);
  const f = caseScopeSql(scope, 'department_id');
  let sql = 'SELECT status, COUNT(*) AS n FROM cases WHERE ' + f.sql;
  const args: string[] = [...f.args];
  if (!includeArchived) { sql += ' AND status <> ?'; args.push(ARCHIVED_STATUS); }
  const q = query.trim();
  if (q) { sql += ' AND (case_number LIKE ? OR title LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
  const rows = await db.getAllAsync<{ status: string; n: number }>(sql + ' GROUP BY status', args);
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = Number(r.n);
  return out;
}
