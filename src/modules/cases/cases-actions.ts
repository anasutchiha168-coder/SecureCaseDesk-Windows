// SECURECASEDESK_PHASE3_COMPLETION
// عمليات القضايا: تعديل، حالة، أرشفة، إسناد، نقل بين الأقسام، وسجل التعديل. كل عملية بمعاملة واحدة
// وبحقن كامل للاعتماديات (يعمل في التطبيق وفي اختبارات Node بالشيفرة نفسها).
// الصلاحية والنطاق يُفحصان قبل أي كتابة. قضية خارج نطاق المستخدم تظهر له كأنها غير موجودة.
import { requirePerm, ForbiddenError, type Session } from '../../security/guard';
import { resolveCaseScope, caseDepartmentAllowed, type CaseScope } from '../../security/case-scope';

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface CaseDb {
  getFirstAsync<T>(sql: string, params?: any): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
  runAsync(sql: string, params?: any): Promise<unknown>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface CaseDeps {
  db: CaseDb;
  now(): number;
  uuid(): string;
  // اختياريان: يُستدعيان داخل المعاملة نفسها (ربط الأرشفة بطابور المزامنة).
  onArchive?(caseId: string, userId: string, now: number): Promise<void>;
  onUnarchive?(caseId: string, userId: string, now: number): Promise<void>;
}

export const ARCHIVED_STATUS = 'مؤرشفة';
export const SETTLED_STATUS = 'متصالح عليها';
// «مغلقة» = انتهاء الإجراءات، و«متصالح عليها» = انتهت بالصلح. حالتان منفصلتان حتى لا تضيع معلومة الصلح. المؤرشفة بالأرشفة فقط.
export const CASE_STATUSES = ['جديدة', 'قيد التحقيق', 'محالة', 'مغلقة', SETTLED_STATUS] as const;
export const CLOSED_STATUSES: readonly string[] = ['مغلقة', SETTLED_STATUS, ARCHIVED_STATUS]; // القضايا المنتهية

export type CaseErrorCode =
  | 'NOT_FOUND' | 'ARCHIVED' | 'NOT_ARCHIVED' | 'NO_CHANGES' | 'INVALID' | 'REASON_REQUIRED'
  | 'DEPARTMENT_INVALID' | 'OFFICER_INVALID' | 'DUPLICATE_NAME' | 'HAS_OPEN_CASES' | 'NOT_SETTLED' | 'DUPLICATE_NUMBER';

export class CaseActionError extends Error {
  constructor(public readonly code: CaseErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CaseActionError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

interface CaseRow {
  id: string; case_number: string; title: string; complainant: string | null; suspects: string | null; case_type: string;
  department_id: string | null; officer_id: string | null; incident_location: string | null;
  incident_details: string | null; status: string;
  settlement_date: number | null; settlement_parties: string | null; settlement_notes: string | null;
  outgoing_entity: string | null; outgoing_number: string | null; outgoing_date: number | null; outgoing_subject: string | null;
  incoming_entity: string | null; incoming_number: string | null; incoming_date: number | null; incoming_subject: string | null;
}

// حقول الصادر والوارد (التواريخ تُدخل نصاً YYYY-MM-DD وتُخزَّن أرقاماً بالميلي ثانية).
export const DOC_ENTITY_FIELDS = ['outgoing_entity', 'incoming_entity'] as const;
export const DATE_FIELDS: readonly string[] = ['outgoing_date', 'incoming_date', 'settlement_date'];
export const EDITABLE_FIELDS = [
  'title', 'complainant', 'suspects', 'case_type', 'incident_location', 'incident_details',
  'outgoing_entity', 'outgoing_number', 'outgoing_date', 'outgoing_subject',
  'incoming_entity', 'incoming_number', 'incoming_date', 'incoming_subject',
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
// case_number: للمدير فقط (نطاق كامل) وبفحص تفرّد الرقم.
export type CasePatch = Partial<Record<EditableField | 'case_number', string>>;

export const SETTLEMENT_FIELDS = ['settlement_date', 'settlement_parties', 'settlement_notes'] as const;
export type SettlementField = (typeof SETTLEMENT_FIELDS)[number];
export type SettlementPatch = Partial<Record<SettlementField, string>>;

export interface ReferralOfficer { id: string; username: string; role: string; department_name: string | null; is_current: boolean }

export interface CaseHistoryItem {
  id: string; case_id: string; action: string; field_name: string; previous_value: string | null;
  new_value: string | null; reason: string | null; executed_by: string; executed_by_name: string | null; created_at: number;
  previous_label?: string | null; new_label?: string | null; // اسم الضابط/القسم عندما يكون الحقل معرّفاً
}

const MAX_TITLE = 200;
const MAX_TEXT = 5000;

function clean(v: unknown): string | null {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
}
function needReason(reason: string | undefined | null): string {
  const r = clean(reason);
  if (!r) throw new CaseActionError('REASON_REQUIRED');
  return r;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
// التاريخ كنص ثابت للتخزين في السجل ولعرض النموذج (UTC لتفادي انزياح المنطقة الزمنية).
export function isoDate(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(Number(ms))) return null;
  const d = new Date(Number(ms));
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
// يقبل YYYY-MM-DD أو YYYY/MM/DD أو D/M/YYYY أو D-M-YYYY (وأرقاماً عربية). الفارغ = null. غير الصالح = INVALID.
export function parseDateInput(v: unknown): number | null {
  const raw = String(v ?? '').trim().replace(/[٠-٩]/g, (c) => String(AR_DIGITS.indexOf(c)));
  if (!raw) return null;
  let y: number; let m: number; let d: number;
  let mt = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw);
  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else {
    mt = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(raw);
    if (!mt) throw new CaseActionError('INVALID', 'تاريخ غير صالح: ' + raw);
    d = +mt[1]; m = +mt[2]; y = +mt[3];
  }
  const ms = Date.UTC(y, m - 1, d);
  const chk = new Date(ms);
  if (y < 1900 || y > 2200 || chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d)
    throw new CaseActionError('INVALID', 'تاريخ غير صالح: ' + raw);
  return ms;
}
// قيمة الحقل كنص للمقارنة والسجل (التواريخ ISO).
function textOf(field: string, v: unknown): string | null {
  if (DATE_FIELDS.includes(field)) return isoDate(v as number | null);
  return clean(v);
}
// قيمة الإدخال → (نص السجل، القيمة المخزنة)
function incoming(field: string, v: unknown): { text: string | null; stored: string | number | null } {
  if (DATE_FIELDS.includes(field)) { const ms = parseDateInput(v); return { text: isoDate(ms), stored: ms }; }
  const t = clean(v);
  return { text: t, stored: t };
}
async function rememberEntity(deps: CaseDeps, name: string | null, userId: string, now: number): Promise<void> {
  if (!name) return;
  await deps.db.runAsync('INSERT OR IGNORE INTO case_entities (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [deps.uuid(), name, userId, now]);
}

// يحمّل القضية داخل نطاق المستخدم. خارج النطاق = NOT_FOUND (لا تسريب لوجودها).
async function loadScoped(deps: CaseDeps, s: Session, caseId: string): Promise<{ row: CaseRow; scope: CaseScope }> {
  const scope = await resolveCaseScope(deps.db, s);
  const row = await deps.db.getFirstAsync<CaseRow>('SELECT * FROM cases WHERE id = ?', [caseId]);
  if (!row || !caseDepartmentAllowed(scope, row.department_id)) throw new CaseActionError('NOT_FOUND');
  return { row, scope };
}

function assertActive(row: CaseRow): void {
  if (row.status === ARCHIVED_STATUS) throw new CaseActionError('ARCHIVED');
}

async function addHistory(
  deps: CaseDeps, caseId: string, action: string, field: string,
  prev: string | null, next: string | null, reason: string | null, userId: string, now: number
): Promise<void> {
  await deps.db.runAsync(
    'INSERT INTO case_history (id, case_id, action, field_name, previous_value, new_value, reason, executed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [deps.uuid(), caseId, action, field, prev, next, reason, userId, now]
  );
}

async function touch(deps: CaseDeps, caseId: string, set: string, args: unknown[], now: number): Promise<void> {
  // set: نص ثابت من الشيفرة فقط (أسماء أعمدة)، لا مدخلات مستخدم.
  await deps.db.runAsync('UPDATE cases SET ' + set + ', updated_at = ? WHERE id = ?', [...args, now, caseId]);
}

export async function updateCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, patch: CasePatch, reason?: string): Promise<void> {
  const s = requirePerm(session, 'cases.edit');
  const allowed: readonly string[] = [...EDITABLE_FIELDS, 'case_number'];
  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw new CaseActionError('INVALID', 'حقل غير قابل للتعديل: ' + k);
  const why = clean(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row, scope } = await loadScoped(deps, s, caseId);
    assertActive(row);
    const now = deps.now();
    const changes: { field: string; prev: string | null; text: string | null; stored: string | number | null }[] = [];
    if ('case_number' in patch) {
      const next = clean(patch.case_number);
      if (!next) throw new CaseActionError('INVALID', 'الحقل مطلوب: case_number');
      if (next.length > 60) throw new CaseActionError('INVALID', 'النص أطول من المسموح: case_number');
      if (next !== clean(row.case_number)) {
        if (scope.kind !== 'all') throw new ForbiddenError('cases.edit_number'); // تغيير الرقم للمدير فقط
        const dup = await deps.db.getFirstAsync<{ id: string }>('SELECT id FROM cases WHERE case_number = ? AND id <> ?', [next, caseId]);
        if (dup) throw new CaseActionError('DUPLICATE_NUMBER');
        changes.push({ field: 'case_number', prev: clean(row.case_number), text: next, stored: next });
      }
    }
    for (const field of EDITABLE_FIELDS) {
      if (!(field in patch)) continue;
      const inc = incoming(field, patch[field]);
      if ((field === 'title' || field === 'case_type') && !inc.text) throw new CaseActionError('INVALID', 'الحقل مطلوب: ' + field);
      const max = field === 'title' ? MAX_TITLE : field.endsWith('_entity') || field.endsWith('_number') ? 200 : MAX_TEXT;
      if (inc.text && inc.text.length > max) throw new CaseActionError('INVALID', 'النص أطول من المسموح: ' + field);
      const prev = textOf(field, (row as unknown as Record<string, unknown>)[field]);
      if (prev !== inc.text) changes.push({ field, prev, text: inc.text, stored: inc.stored });
    }
    if (changes.length === 0) throw new CaseActionError('NO_CHANGES');
    await touch(deps, caseId, changes.map((c) => c.field + ' = ?').join(', '), changes.map((c) => c.stored), now);
    for (const c of changes) await addHistory(deps, caseId, 'update', c.field, c.prev, c.text, why, s.userId, now);
    for (const c of changes) if ((DOC_ENTITY_FIELDS as readonly string[]).includes(c.field)) await rememberEntity(deps, c.text, s.userId, now);
  });
}

export interface SettlementInput { date?: string; parties?: string; notes?: string }

// تُطبَّق بيانات الصلح داخل المعاملة نفسها: تُسجَّل في السجل كل حقل تغيّر (قيمته السابقة والجديدة).
async function applySettlement(
  deps: CaseDeps, caseId: string, row: CaseRow, input: SettlementInput, why: string | null, userId: string, now: number, defaultDate: boolean
): Promise<void> {
  const next: Record<SettlementField, { text: string | null; stored: string | number | null }> = {
    settlement_date: incoming('settlement_date', input.date),
    settlement_parties: incoming('settlement_parties', input.parties),
    settlement_notes: incoming('settlement_notes', input.notes),
  };
  if (!next.settlement_date.stored && defaultDate && !row.settlement_date) {
    const ms = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
    next.settlement_date = { text: isoDate(ms), stored: ms };
  }
  for (const f of SETTLEMENT_FIELDS) {
    if (f === 'settlement_date' && !next[f].stored && row.settlement_date) next[f] = { text: isoDate(row.settlement_date), stored: row.settlement_date }; // لا يُمسح التاريخ
    if (f !== 'settlement_date' && input[f === 'settlement_parties' ? 'parties' : 'notes'] === undefined) next[f] = { text: textOf(f, row[f]), stored: row[f] }; // غير المُرسَل يبقى
  }
  if (next.settlement_parties.text && next.settlement_parties.text.length > MAX_TEXT) throw new CaseActionError('INVALID', 'النص أطول من المسموح: settlement_parties');
  if (next.settlement_notes.text && next.settlement_notes.text.length > MAX_TEXT) throw new CaseActionError('INVALID', 'النص أطول من المسموح: settlement_notes');
  const changed = SETTLEMENT_FIELDS.filter((f) => textOf(f, row[f]) !== next[f].text);
  if (changed.length === 0) return;
  await touch(deps, caseId, changed.map((f) => f + ' = ?').join(', '), changed.map((f) => next[f].stored), now);
  for (const f of changed) await addHistory(deps, caseId, 'update', f, textOf(f, row[f]), next[f].text, why, userId, now);
}

export async function changeStatus(
  deps: CaseDeps, session: Session | null | undefined, caseId: string, status: string, reason?: string, settlement?: SettlementInput
): Promise<void> {
  const s = requirePerm(session, 'cases.status');
  if (!(CASE_STATUSES as readonly string[]).includes(status)) throw new CaseActionError('INVALID', 'حالة غير مسموحة');
  const why = clean(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row } = await loadScoped(deps, s, caseId);
    assertActive(row);
    if (row.status === status) throw new CaseActionError('NO_CHANGES');
    const now = deps.now();
    await touch(deps, caseId, 'status = ?', [status], now);
    await addHistory(deps, caseId, 'status', 'status', row.status, status, why, s.userId, now);
    // الصلح: تُحفظ تفاصيله وتبقى محفوظة حتى لو انتقلت القضية لاحقاً لحالة أخرى (لا فقدان معلومات).
    if (status === SETTLED_STATUS) await applySettlement(deps, caseId, row, settlement ?? {}, why, s.userId, now, true);
  });
}

// تعديل بيانات الصلح لقضية متصالَح عليها (يتطلب صلاحية التعديل).
export async function updateSettlement(deps: CaseDeps, session: Session | null | undefined, caseId: string, patch: SettlementInput, reason?: string): Promise<void> {
  const s = requirePerm(session, 'cases.edit');
  const why = clean(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row } = await loadScoped(deps, s, caseId);
    assertActive(row);
    if (row.status !== SETTLED_STATUS) throw new CaseActionError('NOT_SETTLED');
    if (patch.date !== undefined && !clean(patch.date)) throw new CaseActionError('INVALID', 'تاريخ الصلح مطلوب');
    const before = JSON.stringify([row.settlement_date, row.settlement_parties, row.settlement_notes]);
    await applySettlement(deps, caseId, row, patch, why, s.userId, deps.now(), false);
    const after = await deps.db.getFirstAsync<{ settlement_date: number | null; settlement_parties: string | null; settlement_notes: string | null }>(
      'SELECT settlement_date, settlement_parties, settlement_notes FROM cases WHERE id = ?', [caseId]);
    if (JSON.stringify([after?.settlement_date, after?.settlement_parties, after?.settlement_notes]) === before) throw new CaseActionError('NO_CHANGES');
  });
}

export async function archiveCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, reason: string): Promise<void> {
  const s = requirePerm(session, 'cases.manage');
  const why = needReason(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row } = await loadScoped(deps, s, caseId);
    assertActive(row);
    const now = deps.now();
    await touch(deps, caseId, 'status = ?', [ARCHIVED_STATUS], now);
    await addHistory(deps, caseId, 'archive', 'status', row.status, ARCHIVED_STATUS, why, s.userId, now);
    if (deps.onArchive) await deps.onArchive(caseId, s.userId, now);
  });
}

// فك الأرشفة للمدير (نطاق كامل) فقط. تُعاد الحالة السابقة من آخر سجل أرشفة.
export async function unarchiveCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, reason: string): Promise<void> {
  const s = requirePerm(session, 'cases.manage');
  const why = needReason(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row, scope } = await loadScoped(deps, s, caseId);
    if (scope.kind !== 'all') throw new ForbiddenError('cases.unarchive');
    if (row.status !== ARCHIVED_STATUS) throw new CaseActionError('NOT_ARCHIVED');
    const last = await deps.db.getFirstAsync<{ previous_value: string | null }>(
      "SELECT previous_value FROM case_history WHERE case_id = ? AND action = 'archive' ORDER BY created_at DESC, rowid DESC LIMIT 1", [caseId]);
    const restored = last?.previous_value && (CASE_STATUSES as readonly string[]).includes(last.previous_value) ? last.previous_value : 'جديدة';
    const now = deps.now();
    await touch(deps, caseId, 'status = ?', [restored], now);
    await addHistory(deps, caseId, 'unarchive', 'status', ARCHIVED_STATUS, restored, why, s.userId, now);
    if (deps.onUnarchive) await deps.onUnarchive(caseId, s.userId, now);
  });
}

export async function assignCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, officerId: string | null, reason?: string): Promise<void> {
  const s = requirePerm(session, 'cases.manage');
  const why = clean(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row } = await loadScoped(deps, s, caseId);
    assertActive(row);
    if ((row.officer_id ?? null) === (officerId ?? null)) throw new CaseActionError('NO_CHANGES');
    if (officerId) {
      const o = await deps.db.getFirstAsync<{ role: string; is_active: number; department_id: string | null }>(
        'SELECT role, is_active, department_id FROM users WHERE id = ?', [officerId]);
      if (!o || Number(o.is_active) !== 1) throw new CaseActionError('OFFICER_INVALID', 'المستخدم غير موجود أو معطّل');
      if (o.role !== 'investigator' && o.role !== 'admin') throw new CaseActionError('OFFICER_INVALID', 'الدور لا يسمح بالإسناد');
      if (o.role === 'investigator' && (!o.department_id || o.department_id !== row.department_id))
        throw new CaseActionError('OFFICER_INVALID', 'المحقق من قسم آخر');
    }
    const now = deps.now();
    await touch(deps, caseId, 'officer_id = ?', [officerId], now);
    await addHistory(deps, caseId, 'assign', 'officer_id', row.officer_id, officerId, why, s.userId, now);
  });
}

// النقل بين الأقسام للمدير (نطاق كامل) فقط، بسبب إلزامي. المحقق المسند من قسم آخر يُزال إسناده في المعاملة نفسها.
export async function transferCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, toDepartmentId: string, reason: string): Promise<void> {
  const s = requirePerm(session, 'cases.manage');
  const why = needReason(reason);
  await deps.db.withTransactionAsync(async () => {
    const { row, scope } = await loadScoped(deps, s, caseId);
    if (scope.kind !== 'all') throw new ForbiddenError('cases.transfer');
    assertActive(row);
    if (row.department_id === toDepartmentId) throw new CaseActionError('NO_CHANGES');
    const d = await deps.db.getFirstAsync<{ id: string; is_active: number }>('SELECT id, is_active FROM departments WHERE id = ?', [toDepartmentId]);
    if (!d || Number(d.is_active) !== 1) throw new CaseActionError('DEPARTMENT_INVALID');
    const now = deps.now();
    await touch(deps, caseId, 'department_id = ?', [toDepartmentId], now);
    await addHistory(deps, caseId, 'transfer', 'department_id', row.department_id, toDepartmentId, why, s.userId, now);
    if (row.officer_id) {
      const o = await deps.db.getFirstAsync<{ role: string; department_id: string | null }>('SELECT role, department_id FROM users WHERE id = ?', [row.officer_id]);
      if (o && o.role === 'investigator' && o.department_id !== toDepartmentId) {
        await touch(deps, caseId, 'officer_id = ?', [null], now);
        await addHistory(deps, caseId, 'assign', 'officer_id', row.officer_id, null, 'إزالة الإسناد تلقائياً بسبب نقل القضية', s.userId, now);
      }
    }
  });
}

async function checkOfficer(deps: CaseDeps, row: CaseRow, officerId: string): Promise<void> {
  const o = await deps.db.getFirstAsync<{ role: string; is_active: number; department_id: string | null }>(
    'SELECT role, is_active, department_id FROM users WHERE id = ?', [officerId]);
  if (!o || Number(o.is_active) !== 1) throw new CaseActionError('OFFICER_INVALID', 'المستخدم غير موجود أو معطّل');
  if (o.role !== 'investigator' && o.role !== 'admin') throw new CaseActionError('OFFICER_INVALID', 'الدور لا يسمح باستلام القضايا');
  if (o.role === 'investigator' && (!o.department_id || o.department_id !== row.department_id))
    throw new CaseActionError('OFFICER_INVALID', 'المحقق من قسم آخر');
}

// الضباط المسموح لهم باستلام القضية: مستخدمون فعّالون (محقق من قسم القضية أو مدير).
export async function listReferralOfficers(deps: CaseDeps, session: Session | null | undefined, caseId: string): Promise<ReferralOfficer[]> {
  const s = requirePerm(session, 'cases.refer');
  const { row } = await loadScoped(deps, s, caseId);
  const rows = await deps.db.getAllAsync<{ id: string; username: string; role: string; department_name: string | null }>(
    `SELECT u.id, u.username, u.role, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id
     WHERE COALESCE(u.is_active, 1) = 1 AND (u.role = 'admin' OR (u.role = 'investigator' AND u.department_id IS NOT NULL AND u.department_id = ?))
     ORDER BY u.username ASC`, [row.department_id]);
  return rows.map((r) => ({ ...r, is_current: r.id === row.officer_id }));
}

// إحالة القضية من ضابط إلى آخر: تنقل المسؤولية فعلياً (officer_id) وتُسجَّل في سجل القضية (السابق والجديد والسبب والمنفّذ والوقت).
export async function referCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, toOfficerId: string, reason?: string): Promise<void> {
  const s = requirePerm(session, 'cases.refer');
  const why = clean(reason);
  if (!clean(toOfficerId)) throw new CaseActionError('OFFICER_INVALID', 'اختر الضابط الجديد');
  await deps.db.withTransactionAsync(async () => {
    const { row } = await loadScoped(deps, s, caseId);
    assertActive(row);
    if ((row.officer_id ?? null) === toOfficerId) throw new CaseActionError('NO_CHANGES');
    await checkOfficer(deps, row, toOfficerId);
    const now = deps.now();
    await touch(deps, caseId, 'officer_id = ?', [toOfficerId], now);
    await addHistory(deps, caseId, 'refer', 'officer_id', row.officer_id, toOfficerId, why, s.userId, now);
  });
}

// الجهات المقترحة للصادر والوارد: النيابة + الأقسام + جهات الإيداع المعروفة + كل جهة كُتبت يدوياً وحُفظت. الكتابة اليدوية مسموحة دائماً.
export async function listCaseEntities(deps: CaseDeps, session: Session | null | undefined): Promise<string[]> {
  requirePerm(session, 'cases.view');
  const out = new Map<string, string>();
  const add = (n: unknown) => { const t = clean(n); if (t) { const k = t.toLowerCase(); if (!out.has(k)) out.set(k, t); } };
  add('النيابة');
  const sources = [
    'SELECT name AS n FROM case_entities',
    'SELECT name AS n FROM departments WHERE COALESCE(is_active, 1) = 1',
    'SELECT DISTINCT detaining_authority AS n FROM detainees WHERE detaining_authority IS NOT NULL',
  ];
  for (const q of sources) {
    try { for (const r of await deps.db.getAllAsync<{ n: string | null }>(q)) add(r.n); } catch { /* جدول غير متاح: يُتجاهل */ }
  }
  return [...out.values()].sort((a, b) => a.localeCompare(b, 'ar'));
}

export async function getCaseHistory(deps: CaseDeps, session: Session | null | undefined, caseId: string): Promise<CaseHistoryItem[]> {
  const s = requirePerm(session, 'cases.view');
  await loadScoped(deps, s, caseId);
  return deps.db.getAllAsync<CaseHistoryItem>(
    `SELECT h.id, h.case_id, h.action, h.field_name, h.previous_value, h.new_value, h.reason, h.executed_by,
            u.username AS executed_by_name, h.created_at,
            CASE h.field_name WHEN 'officer_id' THEN (SELECT username FROM users WHERE id = h.previous_value)
                              WHEN 'department_id' THEN (SELECT name FROM departments WHERE id = h.previous_value) END AS previous_label,
            CASE h.field_name WHEN 'officer_id' THEN (SELECT username FROM users WHERE id = h.new_value)
                              WHEN 'department_id' THEN (SELECT name FROM departments WHERE id = h.new_value) END AS new_label
     FROM case_history h LEFT JOIN users u ON u.id = h.executed_by
     WHERE h.case_id = ? ORDER BY h.created_at, h.rowid`, [caseId]);
}
