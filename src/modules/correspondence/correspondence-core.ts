// SECURECASEDESK_CORRESPONDENCE_V1
// منطق الصادر والوارد. حقن كامل للاعتماديات (يعمل في التطبيق وفي اختبارات Node بالشيفرة نفسها).
// الصلاحية والنطاق يُفحصان قبل أي كتابة. معاملة مرتبطة بقضية خارج قسم المستخدم تظهر كأنها غير موجودة.
import { requirePerm, type Session } from '../../security/guard';
import { resolveCaseScope, caseDepartmentAllowed, memoScopeSql } from '../../security/case-scope';
import { parseDateInput, isoDate } from '../cases/cases-actions';
import {
  CANCELLED_STATUS, CORRESPONDENCE_DIRECTIONS, CORRESPONDENCE_PRIORITIES, CORRESPONDENCE_STATUSES,
  type CorrespondenceDirection, type CorrespondencePriority, type CorrespondenceStatus,
} from './correspondence-schema';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface CorrespondenceDb {
  getFirstAsync<T>(sql: string, params?: any): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
  runAsync(sql: string, params?: any): Promise<unknown>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
export interface CorrespondenceDeps { db: CorrespondenceDb; now(): number; uuid(): string }

export type CorrespondenceErrorCode =
  | 'NOT_FOUND' | 'INVALID' | 'INVALID_DATE' | 'DUPLICATE' | 'CANCELLED' | 'REASON_REQUIRED' | 'NO_CHANGES' | 'CASE_FORBIDDEN';
export class CorrespondenceError extends Error {
  constructor(public readonly code: CorrespondenceErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CorrespondenceError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CorrespondenceItem {
  id: string; direction: CorrespondenceDirection; ref_number: string; entity: string; subject: string; doc_date: number;
  summary: string | null; linked_case_id: string | null; reply_to_id: string | null; priority: CorrespondencePriority;
  status: CorrespondenceStatus; cancel_reason: string | null; created_by: string; created_at: number; updated_by: string | null; updated_at: number;
  case_number?: string | null; case_title?: string | null; created_by_name?: string | null; reply_to_number?: string | null;
}

export interface NewCorrespondenceInput {
  direction: string; refNumber: string; entity: string; subject: string; date: string | number;
  summary?: string; linkedCaseId?: string | null; replyToId?: string | null; priority?: string;
}
export type CorrespondencePatch = Partial<{ refNumber: string; entity: string; subject: string; date: string | number; summary: string; linkedCaseId: string | null; priority: string }>;

export interface CorrespondenceFilter {
  direction?: CorrespondenceDirection | 'all'; status?: CorrespondenceStatus | 'open' | 'all'; entity?: string; query?: string;
  from?: string; to?: string; caseId?: string; limit?: number;
}

export const OPEN_STATUSES: readonly string[] = ['مسجلة', 'قيد المتابعة'];
const MAX_REF = 60; const MAX_ENTITY = 150; const MAX_SUBJECT = 300; const MAX_TEXT = 5000;

function clean(v: unknown): string | null { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s === '' ? null : s; }
function cleanMultiline(v: unknown): string | null { const s = String(v ?? '').trim(); return s === '' ? null : s; }
function need(v: unknown, label: string, max: number): string {
  const s = clean(v);
  if (!s) throw new CorrespondenceError('INVALID', label + ' مطلوب');
  if (s.length > max) throw new CorrespondenceError('INVALID', label + ' أطول من ' + max + ' حرفاً');
  return s;
}
function direction(v: unknown): CorrespondenceDirection {
  if (!(CORRESPONDENCE_DIRECTIONS as readonly string[]).includes(String(v))) throw new CorrespondenceError('INVALID', 'نوع المعاملة يجب أن يكون صادراً أو وارداً');
  return v as CorrespondenceDirection;
}
function priority(v: unknown): CorrespondencePriority {
  const s = clean(v) ?? 'عادي';
  if (!(CORRESPONDENCE_PRIORITIES as readonly string[]).includes(s)) throw new CorrespondenceError('INVALID', 'أولوية غير معروفة');
  return s as CorrespondencePriority;
}
function dateMs(v: string | number | null | undefined): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  try {
    const ms = parseDateInput(v);
    if (ms == null) throw new CorrespondenceError('INVALID_DATE', 'تاريخ المعاملة مطلوب');
    return ms;
  } catch (e) {
    if (e instanceof CorrespondenceError) throw e;
    throw new CorrespondenceError('INVALID_DATE', 'تاريخ غير صالح: ' + String(v));
  }
}
const yearRange = (ms: number): [number, number] => { const y = new Date(ms).getUTCFullYear(); return [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1) - 1]; };
const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => '\\' + c);

async function checkCase(deps: CorrespondenceDeps, s: Session, caseId: string | null): Promise<void> {
  if (!caseId) return;
  requirePerm(s, 'cases.view');
  const scope = await resolveCaseScope(deps.db, s);
  const c = await deps.db.getFirstAsync<{ department_id: string | null }>('SELECT department_id FROM cases WHERE id = ?', [caseId]);
  if (!c || !caseDepartmentAllowed(scope, c.department_id)) throw new CorrespondenceError('CASE_FORBIDDEN');
}

async function remember(deps: CorrespondenceDeps, name: string, userId: string, now: number): Promise<void> {
  try { await deps.db.runAsync('INSERT OR IGNORE INTO case_entities (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [deps.uuid(), name, userId, now]); }
  catch { /* جدول الجهات غير متاح: لا يمنع التسجيل */ }
}

async function assertNoDuplicate(deps: CorrespondenceDeps, dir: string, entity: string, ref: string, docDate: number, exceptId: string | null): Promise<void> {
  const [a, b] = yearRange(docDate);
  const dup = await deps.db.getFirstAsync<{ id: string }>(
    `SELECT id FROM correspondence WHERE direction = ? AND entity = ? COLLATE NOCASE AND ref_number = ? COLLATE NOCASE
        AND doc_date BETWEEN ? AND ? AND status <> ? AND (? IS NULL OR id <> ?) LIMIT 1`,
    [dir, entity, ref, a, b, CANCELLED_STATUS, exceptId, exceptId]);
  if (dup) throw new CorrespondenceError('DUPLICATE', 'رقم ' + (dir === 'out' ? 'الصادر' : 'الوارد') + ' مسجل سابقاً لنفس الجهة في نفس السنة');
}

// يحمّل المعاملة داخل نطاق المستخدم. خارج النطاق = NOT_FOUND (لا تسريب لوجودها).
async function loadScoped(deps: CorrespondenceDeps, s: Session, id: string): Promise<CorrespondenceItem> {
  const scope = await resolveCaseScope(deps.db, s);
  const f = memoScopeSql(scope, 'c.linked_case_id');
  const row = await deps.db.getFirstAsync<CorrespondenceItem>('SELECT c.* FROM correspondence c WHERE c.id = ? AND ' + f.sql, [id, ...f.args]);
  if (!row) throw new CorrespondenceError('NOT_FOUND');
  return row;
}

export async function createCorrespondence(deps: CorrespondenceDeps, session: Session | null | undefined, input: NewCorrespondenceInput): Promise<string> {
  const s = requirePerm(session, 'correspondence.manage');
  const dir = direction(input.direction);
  const ref = need(input.refNumber, 'الرقم', MAX_REF);
  const entity = need(input.entity, 'الجهة', MAX_ENTITY);
  const subject = need(input.subject, 'الموضوع', MAX_SUBJECT);
  const docDate = dateMs(input.date);
  const summary = cleanMultiline(input.summary);
  if (summary && summary.length > MAX_TEXT) throw new CorrespondenceError('INVALID', 'الملخص أطول من ' + MAX_TEXT + ' حرف');
  const pr = priority(input.priority);
  const linked = clean(input.linkedCaseId);
  const replyTo = clean(input.replyToId);
  await checkCase(deps, s, linked);
  if (replyTo) await loadScoped(deps, s, replyTo);
  const id = deps.uuid(); const now = deps.now();
  await deps.db.withTransactionAsync(async () => {
    await assertNoDuplicate(deps, dir, entity, ref, docDate, null);
    await deps.db.runAsync(
      `INSERT INTO correspondence (id, direction, ref_number, entity, subject, doc_date, summary, linked_case_id, reply_to_id, priority, status, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'مسجلة', ?, ?, ?, ?)`,
      [id, dir, ref, entity, subject, docDate, summary, linked, replyTo, pr, s.userId, now, s.userId, now]);
    await remember(deps, entity, s.userId, now);
    // رد على وارد: يتحول الوارد إلى «تم الرد» تلقائياً إن كان مفتوحاً
    if (replyTo) await deps.db.runAsync(
      "UPDATE correspondence SET status = 'تم الرد', updated_by = ?, updated_at = ? WHERE id = ? AND direction = 'in' AND status IN ('مسجلة','قيد المتابعة')", [s.userId, now, replyTo]);
  });
  return id;
}

export async function updateCorrespondence(deps: CorrespondenceDeps, session: Session | null | undefined, id: string, patch: CorrespondencePatch): Promise<void> {
  const s = requirePerm(session, 'correspondence.manage');
  const cur = await loadScoped(deps, s, id);
  if (cur.status === CANCELLED_STATUS) throw new CorrespondenceError('CANCELLED');
  const next = {
    ref: patch.refNumber !== undefined ? need(patch.refNumber, 'الرقم', MAX_REF) : cur.ref_number,
    entity: patch.entity !== undefined ? need(patch.entity, 'الجهة', MAX_ENTITY) : cur.entity,
    subject: patch.subject !== undefined ? need(patch.subject, 'الموضوع', MAX_SUBJECT) : cur.subject,
    date: patch.date !== undefined ? dateMs(patch.date) : cur.doc_date,
    summary: patch.summary !== undefined ? cleanMultiline(patch.summary) : cur.summary,
    priority: patch.priority !== undefined ? priority(patch.priority) : cur.priority,
    linked: patch.linkedCaseId !== undefined ? clean(patch.linkedCaseId) : cur.linked_case_id,
  };
  if (next.summary && next.summary.length > MAX_TEXT) throw new CorrespondenceError('INVALID', 'الملخص أطول من ' + MAX_TEXT + ' حرف');
  const changed = next.ref !== cur.ref_number || next.entity !== cur.entity || next.subject !== cur.subject || next.date !== cur.doc_date
    || (next.summary ?? null) !== (cur.summary ?? null) || next.priority !== cur.priority || (next.linked ?? null) !== (cur.linked_case_id ?? null);
  if (!changed) throw new CorrespondenceError('NO_CHANGES');
  if (next.linked !== cur.linked_case_id) await checkCase(deps, s, next.linked);
  const now = deps.now();
  await deps.db.withTransactionAsync(async () => {
    if (next.ref !== cur.ref_number || next.entity !== cur.entity || next.date !== cur.doc_date) await assertNoDuplicate(deps, cur.direction, next.entity, next.ref, next.date, id);
    await deps.db.runAsync(
      'UPDATE correspondence SET ref_number = ?, entity = ?, subject = ?, doc_date = ?, summary = ?, priority = ?, linked_case_id = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      [next.ref, next.entity, next.subject, next.date, next.summary, next.priority, next.linked, s.userId, now, id]);
    await remember(deps, next.entity, s.userId, now);
  });
}

// تغيير الحالة. الإلغاء يتطلب سبباً ونهائي (لا حذف ولا تعديل بعده).
export async function changeCorrespondenceStatus(deps: CorrespondenceDeps, session: Session | null | undefined, id: string, status: string, reason?: string): Promise<void> {
  const s = requirePerm(session, 'correspondence.manage');
  if (!(CORRESPONDENCE_STATUSES as readonly string[]).includes(status)) throw new CorrespondenceError('INVALID', 'حالة غير معروفة');
  const cur = await loadScoped(deps, s, id);
  if (cur.status === CANCELLED_STATUS) throw new CorrespondenceError('CANCELLED');
  if (cur.status === status) throw new CorrespondenceError('NO_CHANGES');
  const why = clean(reason);
  if (status === CANCELLED_STATUS && !why) throw new CorrespondenceError('REASON_REQUIRED');
  await deps.db.runAsync('UPDATE correspondence SET status = ?, cancel_reason = ?, updated_by = ?, updated_at = ? WHERE id = ?',
    [status, status === CANCELLED_STATUS ? why : cur.cancel_reason, s.userId, deps.now(), id]);
}

const SELECT_ITEM = `SELECT c.*, k.case_number AS case_number, k.title AS case_title, u.username AS created_by_name, r.ref_number AS reply_to_number
  FROM correspondence c LEFT JOIN cases k ON k.id = c.linked_case_id LEFT JOIN users u ON u.id = c.created_by LEFT JOIN correspondence r ON r.id = c.reply_to_id`;

export async function listCorrespondence(deps: CorrespondenceDeps, session: Session | null | undefined, filter: CorrespondenceFilter = {}): Promise<CorrespondenceItem[]> {
  const s = requirePerm(session, 'correspondence.view');
  const scope = await resolveCaseScope(deps.db, s);
  const f = memoScopeSql(scope, 'c.linked_case_id');
  const where: string[] = [f.sql]; const args: (string | number)[] = [...f.args];
  if (filter.direction && filter.direction !== 'all') { where.push('c.direction = ?'); args.push(direction(filter.direction)); }
  if (filter.status && filter.status !== 'all') {
    if (filter.status === 'open') where.push("c.status IN ('مسجلة','قيد المتابعة')");
    else { where.push('c.status = ?'); args.push(filter.status); }
  }
  if (filter.entity) { where.push('c.entity = ? COLLATE NOCASE'); args.push(filter.entity.trim()); }
  if (filter.caseId) { where.push('c.linked_case_id = ?'); args.push(filter.caseId); }
  if (filter.from) { where.push('c.doc_date >= ?'); args.push(dateMs(filter.from)); }
  if (filter.to) { where.push('c.doc_date <= ?'); args.push(dateMs(filter.to) + 86399999); }
  const q = clean(filter.query);
  if (q) {
    const like = '%' + likeEsc(q) + '%';
    where.push("(c.ref_number LIKE ? ESCAPE '\\' OR c.entity LIKE ? ESCAPE '\\' OR c.subject LIKE ? ESCAPE '\\' OR c.summary LIKE ? ESCAPE '\\' OR k.case_number LIKE ? ESCAPE '\\')");
    args.push(like, like, like, like, like);
  }
  const limit = Math.min(Math.max(Number(filter.limit) || 500, 1), 2000);
  return deps.db.getAllAsync<CorrespondenceItem>(SELECT_ITEM + ' WHERE ' + where.join(' AND ') + ' ORDER BY c.doc_date DESC, c.created_at DESC LIMIT ' + limit, args);
}

export async function getCorrespondence(deps: CorrespondenceDeps, session: Session | null | undefined, id: string): Promise<CorrespondenceItem> {
  const s = requirePerm(session, 'correspondence.view');
  await loadScoped(deps, s, id);
  const row = await deps.db.getFirstAsync<CorrespondenceItem>(SELECT_ITEM + ' WHERE c.id = ?', [id]);
  if (!row) throw new CorrespondenceError('NOT_FOUND');
  return row;
}

export interface CorrespondenceStats {
  total: number; out: number; in: number; open: number; urgentOpen: number; answered: number;
  byEntity: { entity: string; out: number; in: number; total: number }[];
}
export async function getCorrespondenceStats(deps: CorrespondenceDeps, session: Session | null | undefined): Promise<CorrespondenceStats> {
  const s = requirePerm(session, 'correspondence.view');
  const scope = await resolveCaseScope(deps.db, s);
  const f = memoScopeSql(scope, 'c.linked_case_id');
  const base = " FROM correspondence c WHERE c.status <> 'ملغاة' AND " + f.sql;
  const one = await deps.db.getFirstAsync<{ total: number; out: number; inn: number; open: number; urgent: number; answered: number }>(
    `SELECT COUNT(*) AS total, COALESCE(SUM(c.direction = 'out'), 0) AS out, COALESCE(SUM(c.direction = 'in'), 0) AS inn,
            COALESCE(SUM(c.status IN ('مسجلة','قيد المتابعة')), 0) AS open,
            COALESCE(SUM(c.status IN ('مسجلة','قيد المتابعة') AND c.priority <> 'عادي'), 0) AS urgent,
            COALESCE(SUM(c.status = 'تم الرد'), 0) AS answered` + base, f.args);
  const ents = await deps.db.getAllAsync<{ entity: string; out: number; inn: number }>(
    `SELECT c.entity AS entity, SUM(c.direction = 'out') AS out, SUM(c.direction = 'in') AS inn` + base + ' GROUP BY c.entity COLLATE NOCASE ORDER BY COUNT(*) DESC, c.entity LIMIT 12', f.args);
  return {
    total: Number(one?.total ?? 0), out: Number(one?.out ?? 0), in: Number(one?.inn ?? 0), open: Number(one?.open ?? 0),
    urgentOpen: Number(one?.urgent ?? 0), answered: Number(one?.answered ?? 0),
    byEntity: ents.map((e) => ({ entity: e.entity, out: Number(e.out), in: Number(e.inn), total: Number(e.out) + Number(e.inn) })),
  };
}

// اقتراح الرقم التالي للاتجاه في سنة التاريخ: أكبر رقم صرف + 1 (يتجاهل ما ليس رقماً صرفاً). الاقتراح فقط، والمستخدم يكتب الرقم الذي يريد.
export async function suggestNextNumber(deps: CorrespondenceDeps, session: Session | null | undefined, dir: string, date?: string | number): Promise<string> {
  requirePerm(session, 'correspondence.view');
  const d = direction(dir);
  const [a, b] = yearRange(date == null || date === '' ? deps.now() : dateMs(date));
  const rows = await deps.db.getAllAsync<{ ref_number: string }>(
    "SELECT ref_number FROM correspondence WHERE direction = ? AND doc_date BETWEEN ? AND ? AND status <> 'ملغاة'", [d, a, b]);
  let max = 0;
  for (const r of rows) { const t = r.ref_number.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).trim(); if (/^\d{1,9}$/.test(t)) max = Math.max(max, Number(t)); }
  return String(max + 1);
}

// الجهات المقترحة: كل ما سُجّل سابقاً + النيابة + الأقسام + الجهات المحفوظة. الكتابة اليدوية مسموحة دائماً.
export async function listCorrespondenceEntities(deps: CorrespondenceDeps, session: Session | null | undefined): Promise<string[]> {
  const s = requirePerm(session, 'correspondence.view');
  const out = new Map<string, string>();
  const add = (n: unknown) => { const t = clean(n); if (t && !out.has(t.toLowerCase())) out.set(t.toLowerCase(), t); };
  add('النيابة');
  const f = memoScopeSql(await resolveCaseScope(deps.db, s), 'c.linked_case_id'); // لا تظهر جهات معاملات قضايا أقسام أخرى
  const sources: [string, (string | number)[]][] = [
    ['SELECT DISTINCT c.entity AS n FROM correspondence c WHERE ' + f.sql, f.args],
    ['SELECT name AS n FROM case_entities', []],
    ['SELECT name AS n FROM departments WHERE COALESCE(is_active, 1) = 1', []],
  ];
  for (const [q, a] of sources) { try { for (const r of await deps.db.getAllAsync<{ n: string | null }>(q, a)) add(r.n); } catch { /* جدول غير متاح */ } }
  return [...out.values()].sort((a, b) => a.localeCompare(b, 'ar'));
}

export { isoDate };
